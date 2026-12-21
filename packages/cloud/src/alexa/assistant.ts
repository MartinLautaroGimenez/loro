/**
 * Asistente de preguntas libres: elige proveedor (OpenAI o Gemini) y aplica los
 * ajustes guardados desde el panel. Las claves vienen solo de variables de entorno.
 */
import { z } from "zod";
import { SOUNDS } from "@loro/protocol/sounds";
import type { Db } from "../db/pool.ts";
import { createGemini, GeminiError, type Asker, type Turn, type Usage } from "./gemini.ts";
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
  /** Datos fijos de la casa (se mandan al proveedor en cada pregunta). */
  memory: z.string().max(2000),
  /** Máximo de preguntas por día (hora de Argentina). null = sin límite. */
  dailyMaxQuestions: z.number().int().min(1).max(10000).nullable(),
  /** Gasto estimado máximo por mes, en dólares. null = sin límite. */
  monthlyBudgetUsd: z.number().min(0.01).max(1000).nullable(),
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

/**
 * Precios en USD según las páginas oficiales (diciembre 2026). Solo se estima el costo de
 * los modelos de esta tabla; para otros queda null y solo aplica el límite de preguntas.
 * OpenAI: gpt-6-luna USD 0,10 / 1M de entrada y 0,50 / 1M de salida; web search USD 10 / 1.000.
 */
const PRICES: Record<string, { input: number; output: number; search: number }> = {
  "openai:gpt-6-luna": { input: 0.1, output: 0.5, search: 0.01 },
};

export function estimateCost(provider: string, model: string, u?: Usage): number | null {
  const p = PRICES[`${provider}:${model}`];
  if (!p || !u) return null;
  return (u.inputTokens * p.input + u.outputTokens * p.output) / 1e6 + u.searches * p.search;
}

export class LimitError extends Error {
  constructor(readonly limit: "daily" | "monthly") {
    super(limit === "daily" ? "Se alcanzó el límite de preguntas de hoy" : "Se alcanzó el gasto máximo del mes");
  }
}

export interface Answered {
  text: string;
  ms: number;
  provider: string;
  model: string;
  usage?: Usage;
  costUsd: number | null;
}

/** Inicio del día y del mes en Argentina (UTC-3, sin horario de verano). */
const AR_OFFSET_MS = 3 * 3600_000;
export function periodStarts(now = new Date()) {
  const local = new Date(now.getTime() - AR_OFFSET_MS);
  const day = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + AR_OFFSET_MS;
  const month = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) + AR_OFFSET_MS;
  return { day: new Date(day), month: new Date(month) };
}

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
      memory: "",
      dailyMaxQuestions: null,
      monthlyBudgetUsd: null,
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
    const sig = JSON.stringify([provider, model, s.search, s.timeoutMs, s.memory]);
    if (this.built?.sig === sig) return { ...this.built.active, settings: s };
    const asker =
      provider === "openai"
        ? createOpenAI({ apiKey: this.keys.openai!, model, search: s.search, timeoutMs: s.timeoutMs, memory: s.memory, effort: process.env.OPENAI_REASONING_EFFORT || undefined })
        : createGemini({ apiKey: this.keys.gemini!, model, search: s.search, timeoutMs: s.timeoutMs, memory: s.memory, thinkingLevel: process.env.GEMINI_THINKING_LEVEL || undefined });
    const active: ActiveAssistant = { asker, provider, model, settings: s };
    this.built = { sig, active };
    return active;
  }

  /** Uso del día y del mes, contando las preguntas del Echo y las pruebas del panel. */
  async usage(now = new Date()) {
    const { day, month } = periodStarts(now);
    const { rows } = await this.db.query<{ today: number; month_count: number; month_cost: string | null; unpriced: number }>(
      `SELECT count(*) FILTER (WHERE at >= $1)::int AS today,
              count(*)::int AS month_count,
              sum((data->>'costUsd')::numeric) AS month_cost,
              count(*) FILTER (WHERE data->>'ok' = 'true' AND data->'costUsd' IS NULL)::int AS unpriced
         FROM event_log WHERE kind IN ('alexa.ask', 'assistant.test') AND at >= $2`,
      [day, month],
    );
    const r = rows[0]!;
    return { today: r.today, month: r.month_count, monthCostUsd: Number(r.month_cost ?? 0), unpriced: r.unpriced };
  }

  /** Pregunta con los límites aplicados. Lanza LimitError o GeminiError. */
  async answer(active: ActiveAssistant, question: string, history: Turn[] = []): Promise<Answered> {
    const s = active.settings;
    if (s.dailyMaxQuestions != null || s.monthlyBudgetUsd != null) {
      const u = await this.usage();
      if (s.dailyMaxQuestions != null && u.today >= s.dailyMaxQuestions) throw new LimitError("daily");
      if (s.monthlyBudgetUsd != null && u.monthCostUsd >= s.monthlyBudgetUsd) throw new LimitError("monthly");
    }
    const started = Date.now();
    const r = await active.asker.ask(question, history);
    const res = typeof r === "string" ? { text: r } : r;
    return {
      text: res.text,
      ms: Date.now() - started,
      provider: active.provider,
      model: active.model,
      usage: res.usage,
      costUsd: estimateCost(active.provider, active.model, res.usage),
    };
  }
}

export { GeminiError };
