/**
 * Conexión saliente y autenticada de loro-casa hacia loro-cloud.
 * - Reconexión con backoff exponencial y jitter (1 s .. 30 s).
 * - Watchdog: si la nube no manda ping en WATCHDOG_MS, se corta y se reconecta.
 * - Cada activate recibe un ack. Los vencidos se rechazan y los duplicados
 *   repiten el ack original sin volver a disparar.
 */
import WebSocket from "ws";
import { CloudToCasa, PROTOCOL_VERSION, parseJson, type AckMsg, type ActivateMsg, type EndpointSpec, type HaRequestMsg, type HaResultMsg } from "@loro/protocol";
import type { Activator } from "./matter.ts";

export interface LinkOptions {
  url: string;
  token: string;
  /** Ids de endpoints que existen ahora en el puente. */
  endpoints: () => string[];
  activator: Activator;
  /** Aplica la lista completa de endpoints que manda la nube. */
  sync?: (specs: EndpointSpec[]) => Promise<string[]>;
  isCommissioned: () => boolean;
  /** Home Assistant local (opcional). */
  ha?: { handle(msg: HaRequestMsg): Promise<unknown> };
  watchdogMs?: number;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
  log?: (kind: string, data?: Record<string, unknown>) => void;
}

const SEEN_MAX = 1000;

export class CloudLink {
  private ws?: WebSocket;
  private attempt = 0;
  private stopped = false;
  private watchdog?: NodeJS.Timeout;
  private retryTimer?: NodeJS.Timeout;
  /** id -> ack ya enviado (o en curso), para responder duplicados sin redisparar. */
  private seen = new Map<string, Promise<AckMsg>>();
  readonly opts: Required<Omit<LinkOptions, "log" | "sync" | "ha">> & Pick<LinkOptions, "log" | "sync" | "ha">;

  constructor(opts: LinkOptions) {
    this.opts = { watchdogMs: 45_000, minBackoffMs: 1_000, maxBackoffMs: 30_000, now: Date.now, ...opts };
  }

  private log(kind: string, data: Record<string, unknown> = {}) {
    (this.opts.log ?? ((k, d) => console.log(JSON.stringify({ at: Date.now(), kind: k, ...d }))))(kind, data);
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearTimeout(this.watchdog);
    this.ws?.close(1000, "stop");
  }

  /** Reenvía el estado (por ejemplo, al emparejarse con Alexa). */
  refresh(): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.sendHello(this.ws);
  }

  private sendHello(ws: WebSocket): void {
    ws.send(
      JSON.stringify({
        type: "hello",
        protocol: PROTOCOL_VERSION,
        endpoints: this.opts.endpoints(),
        commissioned: this.opts.isCommissioned(),
        ha: !!this.opts.ha,
      }),
    );
  }

  private connect(): void {
    if (this.stopped) return;
    const ws = new WebSocket(this.opts.url, {
      headers: { Authorization: `Bearer ${this.opts.token}` },
      handshakeTimeout: 10_000,
    });
    this.ws = ws;

    ws.on("open", () => {
      this.attempt = 0;
      this.log("link.open");
      this.armWatchdog(ws);
      this.sendHello(ws);
    });
    ws.on("ping", () => this.armWatchdog(ws));
    ws.on("message", (data) => void this.onMessage(ws, data.toString()));
    ws.on("unexpected-response", (_req, res) => this.log("link.rejected", { status: res.statusCode }));
    ws.on("error", (err) => this.log("link.error", { message: err.message }));
    ws.on("close", (code) => {
      clearTimeout(this.watchdog);
      if (this.ws !== ws) return;
      this.ws = undefined;
      this.log("link.closed", { code });
      this.scheduleReconnect();
    });
  }

  private armWatchdog(ws: WebSocket): void {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      this.log("link.watchdog");
      ws.terminate();
    }, this.opts.watchdogMs);
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const base = Math.min(this.opts.maxBackoffMs, this.opts.minBackoffMs * 2 ** this.attempt);
    const delay = Math.round(base / 2 + Math.random() * (base / 2));
    this.attempt++;
    this.log("link.retry", { inMs: delay, attempt: this.attempt });
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  private async onMessage(ws: WebSocket, raw: string): Promise<void> {
    const msg = parseJson(CloudToCasa, raw);
    if (!msg) {
      this.log("link.bad-message");
      return;
    }
    if (msg.type === "sync") {
      try {
        const ids = this.opts.sync ? await this.opts.sync(msg.endpoints) : this.opts.endpoints();
        this.log("link.synced", { count: ids.length });
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "synced", endpoints: ids }));
      } catch (e) {
        this.log("link.sync-failed", { message: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    if (msg.type === "ha") {
      const res = await this.handleHa(msg);
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(res));
      return;
    }
    const existing = this.seen.get(msg.id);
    if (existing) {
      this.log("event.duplicate", { id: msg.id });
      const ack = await existing;
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(ack));
      return;
    }
    const result = this.handle(msg);
    this.seen.set(msg.id, result);
    if (this.seen.size > SEEN_MAX) this.seen.delete(this.seen.keys().next().value!);
    const ack = await result;
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(ack));
  }

  private async handleHa(msg: HaRequestMsg): Promise<HaResultMsg> {
    if (!this.opts.ha) return { type: "ha-result", id: msg.id, ok: false, error: "not-configured" };
    if (msg.expiresAt <= this.opts.now()) return { type: "ha-result", id: msg.id, ok: false, error: "expired" };
    try {
      const result = await this.opts.ha.handle(msg);
      if (msg.op === "call") this.log("ha.call", { domain: msg.domain, service: msg.service, entity: msg.data?.entity_id });
      return { type: "ha-result", id: msg.id, ok: true, result };
    } catch (e) {
      const err = e as Error & { code?: string };
      this.log("ha.failed", { op: msg.op, code: err.code, message: err.message });
      return { type: "ha-result", id: msg.id, ok: false, error: err.message.slice(0, 300) };
    }
  }

  private async handle(msg: ActivateMsg): Promise<AckMsg> {
    const now = this.opts.now();
    if (msg.expiresAt <= now) {
      this.log("event.expired", { id: msg.id, lateMs: now - msg.expiresAt });
      return { type: "ack", id: msg.id, ok: false, error: "expired" };
    }
    if (!this.opts.endpoints().includes(msg.endpoint)) {
      return { type: "ack", id: msg.id, ok: false, error: "unknown-endpoint" };
    }
    try {
      const appliedAt = await this.opts.activator.activate(msg.endpoint);
      this.log("event.applied", { id: msg.id, endpoint: msg.endpoint, transitMs: appliedAt - msg.sentAt });
      return { type: "ack", id: msg.id, ok: true, appliedAt };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.log("event.failed", { id: msg.id, message });
      return { type: "ack", id: msg.id, ok: false, error: message };
    }
  }
}
