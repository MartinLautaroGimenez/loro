/**
 * Asistente de preguntas libres: elige proveedor (OpenAI o Gemini) y aplica los
 * ajustes guardados desde el panel. Las claves vienen solo de variables de entorno.
 */
import { z } from "zod";
import { SOUNDS } from "@loro/protocol/sounds";
import type { Db } from "../db/pool.ts";
import { createGemini, type Asker } from "./gemini.ts";
import { createOpenAI } from "./openai.ts";

export const DEFAULT_OPENAI_MODEL = "gpt-6-luna";
export const DEFAULT_GEMINI_MODEL = "gemini-helium";
export const DEFAULT_FOLLOW_UP = "¿Algo más?";

const Model = z.string().trim().regex(/^[a-zA-Z0-9._-]{1,64}$/, "Nombre de modelo inválido");

export const AssistantSettings = z.object({
  enabled: z.boolean(),
  provider: z.enum(["auto", "openai", "gemini"]),
  openaiModel: Model,
  geminiModel: Model,
  search: z.boolean(),
  timeoutMs: z.number().int().min(2000).max(7500),
  followUp: z.string().trim().min(1).max(120),
  /** Sonido corto después de cada respuesta, para saber que sigue escuchando. */
  cue: z.string().refine((s) => SOUNDS.has(s), "Sonido desconocido").nullable(),
});
export type AssistantSettings = z.infer<typeof AssistantSettings>;

export interface AssistantKeys {
  openai?: string;
  gemini?: string;
}

export interface ActiveAssistant {
  asker: Asker;
  provider: "openai" | "gemini" | "test";
  model: string;
  settings: AssistantSettings;
}

const SETTINGS_KEY = "assistant";

export class Assistant {
  private cached?: AssistantSettings;
  private built?: { sig: string; active: ActiveAssistant };

  constructor(
    private db: Db,
    private keys: AssistantKeys,
    private defaults: AssistantSettings,
    /** Solo para pruebas: reemplaza al proveedor real. */
    private override?: Asker,
  ) {}

  static defaultsFromEnv(env: NodeJS.ProcessEnv): AssistantSettings {
    const timeout = Number(env.AI_TIMEOUT_MS || env.GEMINI_TIMEOUT_MS || 6500);
    return {
      enabled: true,
      provider: "auto",
      openaiModel: env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
      geminiModel: env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL,
      search: env.OPENAI_SEARCH !== "off" && env.GEMINI_SEARCH !== "off",
      timeoutMs: Number.isFinite(timeout) ? Math.min(7500, Math.max(2000, timeout)) : 6500,
      followUp: DEFAULT_FOLLOW_UP,
      cue: null,
    };
  }

  keysConfigured() {
    return { openai: !!this.keys.openai, gemini: !!this.keys.gemini };
  }

  async settings(): Promise<AssistantSettings> {
    if (this.cached) return this.cached;
    const { rows } = await this.db.query<{ value: unknown }>("SELECT value FROM settings WHERE key = $1", [SETTINGS_KEY]);
    const saved = AssistantSettings.partial().safeParse(rows[0]?.value ?? {});
    this.cached = { ...this.defaults, ...(saved.success ? saved.data : {}) };
    return this.cached;
  }

  async save(patch: Partial<AssistantSettings>): Promise<AssistantSettings> {
    const next = AssistantSettings.parse({ ...(await this.settings()), ...patch });
    await this.db.query(
      `INSERT INTO settings (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [SETTINGS_KEY, next],
    );
    this.cached = next;
    return next;
  }

  /** Proveedor que se usaría con estos ajustes, o null si falta la clave. */
  pick(s: AssistantSettings): "openai" | "gemini" | null {
    if (s.provider === "openai") return this.keys.openai ? "openai" : null;
    if (s.provider === "gemini") return this.keys.gemini ? "gemini" : null;
    return this.keys.openai ? "openai" : this.keys.gemini ? "gemini" : null;
  }

  /** El asistente activo, o undefined si está apagado o no hay clave. */
  async active(): Promise<ActiveAssistant | undefined> {
    const s = await this.settings();
    if (!s.enabled) return undefined;
    if (this.override) return { asker: this.override, provider: "test", model: "test", settings: s };
    const provider = this.pick(s);
    if (!provider) return undefined;
    const model = provider === "openai" ? s.openaiModel : s.geminiModel;
    const sig = JSON.stringify([provider, model, s.search, s.timeoutMs]);
    if (this.built?.sig === sig) return { ...this.built.active, settings: s };
    const asker =
      provider === "openai"
        ? createOpenAI({ apiKey: this.keys.openai!, model, search: s.search, timeoutMs: s.timeoutMs, effort: process.env.OPENAI_REASONING_EFFORT || undefined })
        : createGemini({ apiKey: this.keys.gemini!, model, search: s.search, timeoutMs: s.timeoutMs, thinkingLevel: process.env.GEMINI_THINKING_LEVEL || undefined });
    const active: ActiveAssistant = { asker, provider, model, settings: s };
    this.built = { sig, active };
    return active;
  }
}
