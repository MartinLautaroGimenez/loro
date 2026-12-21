/**
 * Mensajes entre loro-cloud y loro-casa por el WebSocket /bridge.
 *
 *   casa -> nube: hello (al conectar), ack (uno por activate), ha-result (uno por ha)
 *   nube -> casa: sync (lista completa de endpoints), activate, ha (pedido a Home Assistant)
 *
 * Los endpoints se identifican con un id estable ("spk-…" / "trg-…") que
 * loro-casa usa como id del endpoint Matter, así Alexa los conserva entre
 * reinicios y al agregar uno nuevo no hace falta volver a emparejar.
 */
import { z } from "zod";

export const PROTOCOL_VERSION = 2;

export const EndpointKind = z.enum(["contact", "button"]);
export type EndpointKind = z.infer<typeof EndpointKind>;

/** Id de endpoint: minúsculas, dígitos y guiones (se usa como id Matter). */
export const EndpointId = z.string().regex(/^[a-z][a-z0-9-]{2,40}$/);

export const EndpointSpec = z.object({
  id: EndpointId,
  kind: EndpointKind,
  /** Nombre que ve Alexa (máx. 32 por el atributo NodeLabel de Matter). */
  name: z.string().min(1).max(32),
});
export type EndpointSpec = z.infer<typeof EndpointSpec>;

export const SyncMsg = z.object({
  type: z.literal("sync"),
  endpoints: z.array(EndpointSpec).max(50),
});
export type SyncMsg = z.infer<typeof SyncMsg>;

export const ActivateMsg = z.object({
  type: z.literal("activate"),
  id: z.string().min(8).max(64),
  endpoint: EndpointId,
  /** Epoch ms. La casa descarta el evento si llega vencido. */
  expiresAt: z.number().int().positive(),
  sentAt: z.number().int().positive(),
});
export type ActivateMsg = z.infer<typeof ActivateMsg>;

/** Id de entidad de Home Assistant: "dominio.objeto". */
export const HaEntityId = z.string().regex(/^[a-z0-9_]+\.[a-z0-9_]+$/).max(120);
export const HaName = z.string().regex(/^[a-z0-9_]{1,64}$/);

/**
 * Pedido a Home Assistant: loro-casa lo hace contra la API REST local de HA.
 * Solo estas operaciones; la casa además limita los dominios que se pueden controlar.
 */
export const HaRequestMsg = z.object({
  type: z.literal("ha"),
  id: z.string().min(8).max(64),
  expiresAt: z.number().int().positive(),
  op: z.enum(["status", "states", "state", "call"]),
  entity: HaEntityId.optional(),
  domain: HaName.optional(),
  service: HaName.optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});
export type HaRequestMsg = z.infer<typeof HaRequestMsg>;

/** Estado reducido de una entidad (lo que la nube necesita). */
export const HaState = z.object({
  entity_id: z.string(),
  state: z.string(),
  name: z.string().optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
  last_changed: z.string().optional(),
});
export type HaState = z.infer<typeof HaState>;

export const CloudToCasa = z.discriminatedUnion("type", [SyncMsg, ActivateMsg, HaRequestMsg]);
export type CloudToCasa = z.infer<typeof CloudToCasa>;

export const HelloMsg = z.object({
  type: z.literal("hello"),
  protocol: z.literal(PROTOCOL_VERSION),
  endpoints: z.array(EndpointId),
  commissioned: z.boolean(),
  /** La casa tiene Home Assistant configurado (versiones viejas no lo mandan). */
  ha: z.boolean().optional(),
});
export type HelloMsg = z.infer<typeof HelloMsg>;

export const SyncedMsg = z.object({
  type: z.literal("synced"),
  endpoints: z.array(EndpointId),
});
export type SyncedMsg = z.infer<typeof SyncedMsg>;

export const AckMsg = z.object({
  type: z.literal("ack"),
  id: z.string(),
  ok: z.boolean(),
  /** "expired" | "unknown-endpoint" | mensaje de error */
  error: z.string().optional(),
  /** Epoch ms en que el atributo Matter cambió. */
  appliedAt: z.number().int().optional(),
});
export type AckMsg = z.infer<typeof AckMsg>;

export const HaResultMsg = z.object({
  type: z.literal("ha-result"),
  id: z.string(),
  ok: z.boolean(),
  /** Código corto: "not-configured" | "expired" | "domain-not-allowed" | "http-401" | "unreachable" … */
  error: z.string().max(300).optional(),
  result: z.unknown().optional(),
});
export type HaResultMsg = z.infer<typeof HaResultMsg>;

export const CasaToCloud = z.discriminatedUnion("type", [HelloMsg, SyncedMsg, AckMsg, HaResultMsg]);
export type CasaToCloud = z.infer<typeof CasaToCloud>;

export function parseJson<T>(schema: z.ZodType<T>, raw: string): T | undefined {
  try {
    const r = schema.safeParse(JSON.parse(raw));
    return r.success ? r.data : undefined;
  } catch {
    return undefined;
  }
}
