/**
 * Conexión con loro-casa. Hay un solo puente: si se conecta otro, reemplaza al anterior.
 * - Heartbeat: ping cada HEARTBEAT_MS; si no hubo pong desde el ping anterior, se corta.
 * - Cada activate espera su ack; si no llega en ACK_TIMEOUT_MS falla con error claro.
 */
import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import { AckMsg, CasaToCloud, parseJson, type EndpointSpec, type HaRequestMsg, type HaResultMsg, type HelloMsg } from "@loro/protocol";
import type { Db } from "./db/pool.ts";
import type { EventLog } from "./eventlog.ts";

export const HEARTBEAT_MS = 15_000;
export const ACK_TIMEOUT_MS = 5_000;

export class BridgeError extends Error {
  constructor(readonly code: "bridge-offline" | "ack-timeout" | "bridge-rejected" | "ha-not-configured" | "ha-error", detail?: string) {
    super(detail ?? code);
  }
}

interface Waiter {
  resolve: (a: AckMsg) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export class BridgeHub {
  private socket?: WebSocket;
  private hello?: HelloMsg;
  private alive = false;
  private heartbeat?: NodeJS.Timeout;
  private waiters = new Map<string, Waiter>();
  private haWaiters = new Map<string, { resolve: (r: HaResultMsg) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  connectedAt?: number;

  private endpoints: string[] = [];
  /** Lista deseada de endpoints (la define la base). */
  private specsProvider: () => Promise<EndpointSpec[]> = async () => [];

  constructor(
    private log: EventLog,
    private opts = { heartbeatMs: HEARTBEAT_MS, ackTimeoutMs: ACK_TIMEOUT_MS },
    private db?: Db,
  ) {}

  setSpecsProvider(fn: () => Promise<EndpointSpec[]>): void {
    this.specsProvider = fn;
  }

  status() {
    return {
      connected: !!this.socket && !!this.hello,
      connectedAt: this.connectedAt ?? null,
      commissioned: this.hello?.commissioned ?? null,
      endpoints: this.endpoints,
      ha: this.hello?.ha ?? false,
    };
  }

  private persist(): void {
    const s = this.status();
    this.db
      ?.query(
        `UPDATE bridge_status SET connected = $1, connected_at = to_timestamp($2::double precision / 1000),
           last_seen_at = now(), commissioned = $3, endpoints = $4, updated_at = now() WHERE id = 1`,
        [s.connected, s.connectedAt, s.commissioned, JSON.stringify(s.endpoints)],
      )
      .catch(() => {});
  }

  /** Manda al puente la lista completa de endpoints (al conectar y tras cada cambio). */
  async sync(): Promise<void> {
    const ws = this.socket;
    if (!ws || !this.hello || ws.readyState !== ws.OPEN) return;
    const endpoints = await this.specsProvider();
    ws.send(JSON.stringify({ type: "sync", endpoints }));
  }

  attach(ws: WebSocket): void {
    if (this.socket) {
      this.log.add("bridge.replaced");
      this.socket.close(4000, "replaced");
    }
    this.socket = ws;
    this.hello = undefined;
    this.alive = true;
    this.connectedAt = Date.now();
    this.log.add("bridge.connected");

    ws.on("pong", () => {
      this.alive = true;
      this.persist();
    });
    ws.on("message", (data) => this.onMessage(ws, data.toString()));
    ws.on("close", (code) => {
      if (this.socket !== ws) return;
      this.socket = undefined;
      this.hello = undefined;
      clearInterval(this.heartbeat);
      this.log.add("bridge.disconnected", { code }, "warn");
      this.persist();
      for (const [id, w] of this.waiters) {
        clearTimeout(w.timer);
        w.reject(new BridgeError("bridge-offline", "el puente se desconectó antes de confirmar"));
        this.waiters.delete(id);
      }
      for (const [id, w] of this.haWaiters) {
        clearTimeout(w.timer);
        w.reject(new BridgeError("bridge-offline", "el puente se desconectó antes de responder"));
        this.haWaiters.delete(id);
      }
    });

    clearInterval(this.heartbeat);
    this.heartbeat = setInterval(() => {
      if (this.socket !== ws) return;
      if (!this.alive) {
        this.log.add("bridge.heartbeat-timeout");
        ws.terminate();
        return;
      }
      this.alive = false;
      ws.ping();
    }, this.opts.heartbeatMs);
    this.heartbeat.unref();
  }

  private onMessage(ws: WebSocket, raw: string): void {
    if (ws !== this.socket) return;
    const msg = parseJson(CasaToCloud, raw);
    if (!msg) {
      this.log.add("bridge.bad-message");
      return;
    }
    if (msg.type === "hello") {
      this.hello = msg;
      this.endpoints = msg.endpoints;
      this.log.add("bridge.hello", { endpoints: msg.endpoints.length, commissioned: msg.commissioned });
      this.persist();
      void this.sync().catch((e) => this.log.add("bridge.sync-failed", { message: (e as Error).message }, "error"));
      return;
    }
    if (msg.type === "synced") {
      this.endpoints = msg.endpoints;
      this.log.add("bridge.synced", { endpoints: msg.endpoints.length });
      this.persist();
      return;
    }
    if (msg.type === "ha-result") {
      const h = this.haWaiters.get(msg.id);
      if (!h) return;
      this.haWaiters.delete(msg.id);
      clearTimeout(h.timer);
      h.resolve(msg);
      return;
    }
    const w = this.waiters.get(msg.id);
    if (!w) return; // ack tardío o duplicado: se ignora
    this.waiters.delete(msg.id);
    clearTimeout(w.timer);
    w.resolve(msg);
  }

  /** Activa un endpoint y espera el ack. Nunca finge éxito. */
  activate(endpoint: string, ttlMs: number): Promise<AckMsg & { id: string; sentAt: number }> {
    const ws = this.socket;
    if (!ws || !this.hello || ws.readyState !== ws.OPEN) {
      return Promise.reject(new BridgeError("bridge-offline", "loro-casa no está conectado"));
    }
    const id = randomUUID();
    const sentAt = Date.now();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        reject(new BridgeError("ack-timeout", "loro-casa no confirmó el evento a tiempo"));
        this.log.add("bridge.ack-timeout", { endpoint }, "warn");
      }, this.opts.ackTimeoutMs);
      this.waiters.set(id, {
        resolve: (a) =>
          a.ok ? resolve({ ...a, id, sentAt }) : reject(new BridgeError("bridge-rejected", a.error ?? "rechazado")),
        reject,
        timer,
      });
      ws.send(JSON.stringify({ type: "activate", id, endpoint, expiresAt: sentAt + ttlMs, sentAt }));
    });
  }

  /** Pedido a Home Assistant a través de loro-casa. Devuelve el resultado o falla con un error claro. */
  ha(req: Omit<HaRequestMsg, "type" | "id" | "expiresAt">, timeoutMs = 10_000): Promise<unknown> {
    const ws = this.socket;
    if (!ws || !this.hello || ws.readyState !== ws.OPEN) {
      return Promise.reject(new BridgeError("bridge-offline", "loro-casa no está conectado"));
    }
    if (!this.hello.ha) {
      return Promise.reject(new BridgeError("ha-not-configured", "loro-casa no tiene Home Assistant configurado (LORO_HA_URL y LORO_HA_TOKEN)"));
    }
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.haWaiters.delete(id);
        reject(new BridgeError("ack-timeout", "loro-casa no respondió a tiempo el pedido a Home Assistant"));
      }, timeoutMs);
      this.haWaiters.set(id, {
        resolve: (r) => {
          if (r.ok) return resolve(r.result);
          reject(r.error === "not-configured"
            ? new BridgeError("ha-not-configured", "loro-casa no tiene Home Assistant configurado")
            : new BridgeError("ha-error", r.error ?? "error de Home Assistant"));
        },
        reject,
        timer,
      });
      ws.send(JSON.stringify({ type: "ha", id, expiresAt: Date.now() + timeoutMs, ...req }));
    });
  }

  close(): void {
    clearInterval(this.heartbeat);
    this.socket?.close(1001, "shutdown");
  }
}
