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

export interface Asker {
  ask(question: string, history?: Turn[]): Promise<string>;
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
}

const MAX_ANSWER_CHARS = 1200;

function systemInstruction(now: Date, search: boolean): string {
  const fecha = now.toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", dateStyle: "full", timeStyle: "short" });
  return [
    "Sos Loro, un asistente de voz en un parlante Echo de una casa en Argentina.",
    "Respondé en español, de forma cálida y directa, en una a tres oraciones cortas.",
    "Tu respuesta se lee en voz alta: no uses markdown, listas, emojis, tablas ni enlaces.",
    "Escribí los números y las unidades como se dicen en voz alta.",
    search
      ? "Para datos actuales (programas de TV, resultados, noticias, clima) buscá en Google y respondé con lo que encuentres, sin leer enlaces ni nombres de páginas."
      : "Si te piden algo en tiempo real que no podés saber (clima de hoy, resultados, noticias recientes), decilo en una oración.",
    `Fecha y hora actuales: ${fecha}.`,
  ].join(" ");
}

/** Quita marcas de formato que la voz leería literalmente. */
export function forSpeech(text: string): string {
  let t = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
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

export function createGemini(opts: GeminiOptions): Asker {
  const doFetch = opts.fetchImpl ?? fetch;
  const model = opts.model ?? "gemini-helium";
  const timeoutMs = opts.timeoutMs ?? 6500;
  const search = opts.search ?? true;
  return {
    async ask(question, history = []) {
      let res: Response;
      try {
        res = await doFetch(GEMINI_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-goog-api-key": opts.apiKey,
            "api-revision": GEMINI_API_REVISION,
          },
          body: JSON.stringify({
            model,
            system_instruction: systemInstruction(opts.now?.() ?? new Date(), search),
            input: buildInput(question, history),
            ...(search ? { tools: [{ type: "google_search" }] } : {}),
            generation_config: { thinking_level: opts.thinkingLevel ?? "minimal", max_output_tokens: 400 },
            store: false,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        const name = (e as Error).name;
        throw new GeminiError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "network", (e as Error).message);
      }
      if (!res.ok) {
        // Solo el código: el cuerpo puede repetir datos del pedido.
        throw new GeminiError("http", String(res.status));
      }
      const text = forSpeech(extractText(await res.json().catch(() => null)));
      if (!text) throw new GeminiError("empty");
      return text;
    },
  };
}
