/**
 * Home Assistant a través de loro-casa (la nube nunca habla con HA directo).
 * Estado, lista de entidades (con caché corta), leer una entidad y llamar servicios.
 */
import type { HaState } from "@loro/protocol";
import { BridgeError, type BridgeHub } from "../bridge.ts";
import { HttpError } from "../http/errors.ts";

export type Verb = "prender" | "apagar" | "activar" | "abrir" | "cerrar";
const VERBS: Verb[] = ["prender", "apagar", "activar", "abrir", "cerrar"];

/** Servicio de HA para un verbo dicho y el dominio de la entidad. Sin verbo: alternar. */
export function serviceFor(domain: string, verb?: Verb): string {
  const on = verb === "prender" || verb === "activar" || verb === "abrir";
  const off = verb === "apagar" || verb === "cerrar";
  switch (domain) {
    case "button":
    case "input_button":
      if (off) throw new HttpError(422, "ha-verb", "Un botón solo se puede apretar");
      return "press";
    case "scene":
      if (off) throw new HttpError(422, "ha-verb", "Una escena no se apaga: se activa otra");
      return "turn_on";
    case "script":
      return off ? "turn_off" : "turn_on";
    case "cover":
      return on ? "open_cover" : off ? "close_cover" : "toggle";
    case "valve":
      return on ? "open_valve" : off ? "close_valve" : "toggle";
    case "vacuum":
      return off ? "return_to_base" : "start";
    default:
      return on ? "turn_on" : off ? "turn_off" : "toggle";
  }
}

/** El primer verbo (ya canonizado por tokens()) que aparece en lo dicho. */
export function verbIn(words: string[]): Verb | undefined {
  return words.find((w): w is Verb => (VERBS as string[]).includes(w));
}

const CACHE_MS = 30_000;

function toHttp(e: unknown): never {
  if (e instanceof BridgeError) {
    if (e.code === "bridge-offline") throw new HttpError(503, "bridge-offline", "loro-casa no está conectado");
    if (e.code === "ha-not-configured") throw new HttpError(409, "ha-not-configured", e.message);
    if (e.code === "ack-timeout") throw new HttpError(504, "ha-timeout", e.message);
    throw new HttpError(502, "ha-error", e.message);
  }
  throw e;
}

export class HomeAssistant {
  private cache?: { at: number; list: HaState[] };

  constructor(private bridge: BridgeHub) {}

  /** Estado de la integración. No falla: devuelve el problema en palabras. */
  async status(): Promise<{ connected: boolean; configured: boolean; ok: boolean; message?: string; allowDomains?: string[]; error?: string }> {
    const b = this.bridge.status();
    if (!b.connected) return { connected: false, configured: false, ok: false, error: "loro-casa no está conectado" };
    if (!b.ha) return { connected: true, configured: false, ok: false, error: "loro-casa no tiene Home Assistant configurado" };
    try {
      const r = (await this.bridge.ha({ op: "status" }, 8_000)) as { message: string; allowDomains: string[] };
      return { connected: true, configured: true, ok: true, message: r.message, allowDomains: r.allowDomains };
    } catch (e) {
      return { connected: true, configured: true, ok: false, error: (e as Error).message };
    }
  }

  async entities(force = false): Promise<HaState[]> {
    if (!force && this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.list;
    const list = (await this.bridge.ha({ op: "states" }).catch(toHttp)) as HaState[];
    list.sort((a, b) => a.entity_id.localeCompare(b.entity_id));
    this.cache = { at: Date.now(), list };
    return list;
  }

  async state(entity: string): Promise<HaState> {
    return (await this.bridge.ha({ op: "state", entity }).catch(toHttp)) as HaState;
  }

  async call(domain: string, service: string, data: Record<string, unknown> = {}): Promise<{ changed: number }> {
    const r = (await this.bridge.ha({ op: "call", domain, service, data }).catch(toHttp)) as { changed: number };
    this.cache = undefined;
    return r;
  }

  /** Prender/apagar/etc. una entidad según el verbo. */
  async turn(entity: string, verb?: Verb): Promise<{ service: string; changed: number }> {
    const domain = entity.split(".")[0]!;
    const service = serviceFor(domain, verb);
    const r = await this.call(domain, service, { entity_id: entity });
    return { service, ...r };
  }
}
