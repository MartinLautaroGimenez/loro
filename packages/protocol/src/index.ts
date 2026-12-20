/**
 * Mensajes entre loro-cloud y loro-casa por el WebSocket /bridge.
 * La nube manda "activate"; la casa contesta "ack" una sola vez por id.
 */
import { z } from "zod";

export const PROTOCOL_VERSION = 1;

/** Endpoints Matter fijos de la Fase 0. */
export const PHASE0_ENDPOINTS = ["contacto", "boton"] as const;
export const EndpointName = z.enum(PHASE0_ENDPOINTS);
export type EndpointName = z.infer<typeof EndpointName>;

export const ActivateMsg = z.object({
  type: z.literal("activate"),
  id: z.string().min(8).max(64),
  endpoint: EndpointName,
  /** Epoch ms. La casa descarta el evento si llega vencido. */
  expiresAt: z.number().int().positive(),
  sentAt: z.number().int().positive(),
});
export type ActivateMsg = z.infer<typeof ActivateMsg>;

export const CloudToCasa = z.discriminatedUnion("type", [ActivateMsg]);
export type CloudToCasa = z.infer<typeof CloudToCasa>;

export const HelloMsg = z.object({
  type: z.literal("hello"),
  protocol: z.literal(PROTOCOL_VERSION),
  endpoints: z.array(EndpointName),
  commissioned: z.boolean(),
});
export type HelloMsg = z.infer<typeof HelloMsg>;

export const AckMsg = z.object({
  type: z.literal("ack"),
  id: z.string(),
  ok: z.boolean(),
  /** "expired" | "duplicate" | "unknown-endpoint" | mensaje de error */
  error: z.string().optional(),
  /** Epoch ms en que el atributo Matter cambió (para medir demora). */
  appliedAt: z.number().int().optional(),
});
export type AckMsg = z.infer<typeof AckMsg>;

export const CasaToCloud = z.discriminatedUnion("type", [HelloMsg, AckMsg]);
export type CasaToCloud = z.infer<typeof CasaToCloud>;

export function parseJson<T>(schema: z.ZodType<T>, raw: string): T | undefined {
  try {
    const r = schema.safeParse(JSON.parse(raw));
    return r.success ? r.data : undefined;
  } catch {
    return undefined;
  }
}
