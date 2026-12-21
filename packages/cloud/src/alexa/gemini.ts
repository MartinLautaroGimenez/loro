/**
 * Preguntas libres a Gemini (API de Google, no AWS).
 * Documentación vigente (diciembre 2026): POST /v1beta/interactions con el header
 * x-goog-api-key; la respuesta trae steps[] de tipo "model_output" con bloques de texto.
 * gemini-helium admite thinking_level "minimal", el de menor latencia.
 */

export const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
export const GEMINI_API_REVISION = "2026-05-20";

export interface Turn {
  q: string;
  a: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  searches: number;
}
export interface AskResult {
  text: string;
  usage?: Usage;
}

export interface Asker {
  ask(question: string, history?: Turn[]): Promise<string | AskResult>;
  /** Último rechazo de la búsqueda de Google, si lo hubo (para el registro). */
  readonly searchRejected?: string;
}

export class GeminiError extends Error {
  constructor(public readonly kind: "timeout" | "http" | "empty" | "network", detail?: string) {
    super(detail ? `${kind}: ${detail}` : kind);
  }
}

export interface GeminiOptions {
  apiKey: string;
  model?: string;
  thinkingLevel?: string;
  /** Búsqueda de Google (grounding) para datos actuales. Por defecto, activada. */
  search?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  /** Datos fijos de la casa que el asistente puede usar. */
  memory?: string;
}

const MAX_ANSWER_CHARS = 1200;

export function systemInstruction(now: Date, search: boolean, memory?: string): string {
  const fecha = now.toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", dateStyle: "full", timeStyle: "short" });
  return [
    "Sos Loro, un asistente de voz en un parlante Echo de una casa en Argentina.",
    "Respondé en español, de forma cálida y directa, en una a tres oraciones cortas.",
    "Tu respuesta se lee en voz alta: no uses markdown, listas, emojis, tablas ni enlaces.",
    "Escribí los números y las unidades como se dicen en voz alta.",
    search
      ? "Para datos actuales (programas de TV, resultados, noticias, clima) buscá en internet y respondé con lo que encuentres, sin leer enlaces ni nombres de páginas."
      : "Si te piden algo en tiempo real que no podés saber (clima de hoy, resultados, noticias recientes), decilo en una oración.",
    `Fecha y hora actuales: ${fecha}.`,
    ...(memory?.trim()
      ? [`Datos de la casa que te dio el dueño (usalos solo si vienen al caso, no los repitas sin que te pregunten): ${memory.trim()}`]
      : []),
  ].join(" ");
}

/** Quita marcas de formato que la voz leería literalmente. */
export function forSpeech(text: string): string {
  let t = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\s*\(\[[^\]]*\]\([^)]*\)\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\*\*|__|\*|_/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length > MAX_ANSWER_CHARS) {
    const cut = t.slice(0, MAX_ANSWER_CHARS);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
    t = end > 200 ? cut.slice(0, end + 1) : `${cut}…`;
  }
  return t;
}

function buildInput(question: string, history: Turn[]): string {
  if (!history.length) return question;
  const prev = history.map((h) => `Pregunta: ${h.q}\nRespuesta: ${h.a}`).join("\n");
  return `Conversación previa:\n${prev}\n\nPregunta nueva: ${question}`;
}

/** Texto del último paso "model_output" de una interacción. */
export function extractText(body: unknown): string {
  const steps = (body as { steps?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }> })?.steps ?? [];
  const outputs = steps.filter((s) => s.type === "model_output");
  const last = outputs[outputs.length - 1];
  return (last?.content ?? []).filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text).join("");
}

/** Tras un rechazo de la búsqueda (p. ej. 429: no disponible en el nivel gratuito), se pausa este tiempo. */
const SEARCH_PAUSE_MS = 30 * 60_000;

export function createGemini(opts: GeminiOptions): Asker {
  const doFetch = opts.fetchImpl ?? fetch;
  const model = opts.model ?? "gemini-helium";
  const timeoutMs = opts.timeoutMs ?? 6500;
  const clock = () => opts.now?.() ?? new Date();
  let searchPausedUntil = 0;
  let searchRejected: string | undefined;

  const call = async (question: string, history: Turn[], search: boolean, signal: AbortSignal) => {
    try {
      return await doFetch(GEMINI_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": opts.apiKey,
          "api-revision": GEMINI_API_REVISION,
        },
        body: JSON.stringify({
          model,
          system_instruction: systemInstruction(clock(), search, opts.memory),
          input: buildInput(question, history),
          ...(search ? { tools: [{ type: "google_search" }] } : {}),
          generation_config: { thinking_level: opts.thinkingLevel ?? "minimal", max_output_tokens: 400 },
          store: false,
        }),
        signal,
      });
    } catch (e) {
      const name = (e as Error).name;
      throw new GeminiError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "network", (e as Error).message);
    }
  };

  /** Solo el estado y el código de error de Google (p. ej. quota_exceeded); nunca el cuerpo completo. */
  const failure = async (res: Response) => {
    const body = (await res.json().catch(() => null)) as { error?: { code?: unknown; status?: unknown } } | null;
    const code = body?.error?.status ?? body?.error?.code;
    return new GeminiError("http", typeof code === "string" || typeof code === "number" ? `${res.status} ${String(code).slice(0, 40)}` : String(res.status));
  };

  return {
    async ask(question, history = []) {
      // Un solo plazo para todo, incluido el reintento sin búsqueda.
      const signal = AbortSignal.timeout(timeoutMs);
      const wantSearch = (opts.search ?? true) && Date.now() >= searchPausedUntil;
      let res = await call(question, history, wantSearch, signal);
      if (!res.ok && wantSearch && [400, 403, 429].includes(res.status)) {
        searchRejected = (await failure(res)).message;
        searchPausedUntil = Date.now() + SEARCH_PAUSE_MS;
        res = await call(question, history, false, signal);
      }
      if (!res.ok) throw await failure(res);
      const body = (await res.json().catch(() => null)) as {
        usage?: { total_input_tokens?: number; total_output_tokens?: number; total_thought_tokens?: number };
        steps?: Array<{ type?: string }>;
      } | null;
      const text = forSpeech(extractText(body));
      if (!text) throw new GeminiError("empty");
      const u = body?.usage;
      return {
        text,
        usage: u
          ? {
              inputTokens: u.total_input_tokens ?? 0,
              outputTokens: (u.total_output_tokens ?? 0) + (u.total_thought_tokens ?? 0),
              searches: (body?.steps ?? []).filter((st) => st.type === "google_search_call").length,
            }
          : undefined,
      };
    },
    get searchRejected() {
      return searchRejected;
    },
  };
}
