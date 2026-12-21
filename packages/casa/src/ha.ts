/**
 * Cliente de la API REST local de Home Assistant. Corre en loro-casa (misma red que HA):
 * la nube nunca habla con HA directo y no se abre ningún puerto.
 *
 * API oficial (contributors.home-assistant.io/core/internals/rest-api):
 *   GET  /api/                          → {"message": "API running."}
 *   GET  /api/states                    → lista de estados
 *   GET  /api/states/<entity_id>        → un estado (404 si no existe)
 *   POST /api/services/<domain>/<srv>   → lista de estados que cambiaron
 *   Header: Authorization: Bearer <token de larga duración>
 *
 * Seguridad: leer se puede cualquier entidad; controlar, solo los dominios permitidos
 * (por defecto sin cerraduras ni alarmas). El token vive solo en el env de loro-casa.
 */
import type { HaRequestMsg, HaState } from "@loro/protocol";

export const DEFAULT_DOMAINS = [
  "light", "switch", "fan", "cover", "scene", "script", "input_boolean", "input_button", "button",
  "media_player", "climate", "humidifier", "vacuum", "automation", "valve",
];

export interface HaOptions {
  url: string;
  token: string;
  allowDomains?: string[];
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export class HaError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const MAX_ATTR_BYTES = 8_000;
const MAX_STATES = 3_000;

function slim(s: Record<string, unknown>, withAttrs: boolean): HaState {
  const attrs = (s.attributes ?? {}) as Record<string, unknown>;
  const out: HaState = {
    entity_id: String(s.entity_id),
    state: String(s.state),
    ...(typeof attrs.friendly_name === "string" ? { name: attrs.friendly_name } : {}),
  };
  if (withAttrs) {
    const a: Record<string, unknown> = {};
    let size = 0;
    for (const [k, v] of Object.entries(attrs)) {
      const n = JSON.stringify(v ?? null).length + k.length;
      if (size + n > MAX_ATTR_BYTES) continue;
      a[k] = v;
      size += n;
    }
    out.attributes = a;
    if (typeof s.last_changed === "string") out.last_changed = s.last_changed;
  }
  return out;
}

export class HomeAssistant {
  readonly allow: Set<string>;
  private base: string;
  private f: typeof fetch;

  constructor(private opts: HaOptions) {
    this.base = opts.url.replace(/\/+$/, "");
    this.allow = new Set(opts.allowDomains ?? DEFAULT_DOMAINS);
    this.f = opts.fetch ?? fetch;
  }

  private async req(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await this.f(this.base + path, {
        method,
        headers: { Authorization: `Bearer ${this.opts.token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 8_000),
        redirect: "error",
      });
    } catch (e) {
      const timeout = (e as Error).name === "TimeoutError";
      throw new HaError(timeout ? "timeout" : "unreachable", timeout ? "Home Assistant no respondió a tiempo" : `No pude conectar con Home Assistant en ${this.base}`);
    }
    if (res.status === 401) throw new HaError("http-401", "Home Assistant rechazó el token (401): revisá LORO_HA_TOKEN");
    if (res.status === 404) throw new HaError("http-404", "Home Assistant no encontró eso (404)");
    if (res.status === 400) throw new HaError("http-400", `Home Assistant rechazó el pedido (400): ${(await res.text()).slice(0, 200)}`);
    if (!res.ok) throw new HaError(`http-${res.status}`, `Home Assistant respondió ${res.status}`);
    return res.json();
  }

  async status(): Promise<{ message: string; allowDomains: string[] }> {
    const r = (await this.req("GET", "/api/")) as { message?: unknown };
    return { message: String(r?.message ?? ""), allowDomains: [...this.allow] };
  }

  async states(): Promise<HaState[]> {
    const r = await this.req("GET", "/api/states");
    if (!Array.isArray(r)) throw new HaError("bad-response", "Respuesta inesperada de /api/states");
    return r.slice(0, MAX_STATES).map((s) => slim(s as Record<string, unknown>, false));
  }

  async state(entity: string): Promise<HaState> {
    return slim((await this.req("GET", `/api/states/${entity}`)) as Record<string, unknown>, true);
  }

  async call(domain: string, service: string, data: Record<string, unknown> = {}): Promise<{ changed: number }> {
    if (!this.allow.has(domain)) throw new HaError("domain-not-allowed", `Loro no tiene permitido controlar "${domain}" (LORO_HA_DOMAINS)`);
    const ids = data.entity_id === undefined ? [] : Array.isArray(data.entity_id) ? data.entity_id : [data.entity_id];
    for (const id of ids) {
      const d = typeof id === "string" ? id.split(".")[0]! : "";
      if (!this.allow.has(d)) throw new HaError("domain-not-allowed", `Loro no tiene permitido controlar "${String(id)}"`);
    }
    const r = await this.req("POST", `/api/services/${domain}/${service}`, data);
    const changed = Array.isArray(r) ? r.length : Array.isArray((r as { changed_states?: unknown })?.changed_states) ? (r as { changed_states: unknown[] }).changed_states.length : 0;
    return { changed };
  }

  /** Atiende un pedido de la nube. */
  async handle(msg: HaRequestMsg): Promise<unknown> {
    switch (msg.op) {
      case "status": return this.status();
      case "states": return this.states();
      case "state":
        if (!msg.entity) throw new HaError("bad-request", "falta la entidad");
        return this.state(msg.entity);
      case "call":
        if (!msg.domain || !msg.service) throw new HaError("bad-request", "falta dominio o servicio");
        return this.call(msg.domain, msg.service, msg.data);
    }
  }
}
