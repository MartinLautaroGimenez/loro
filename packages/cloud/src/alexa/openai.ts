/**
 * Preguntas libres con la API de OpenAI (Responses API).
 * Documentación vigente (diciembre 2026): POST /v1/responses con "Authorization: Bearer";
 * la respuesta trae output[] con un ítem "message" cuyo content[] tiene bloques "output_text".
 * gpt-6-luna: el modelo más barato con la herramienta "web_search" en Responses;
 * reasoning.effort admite "none".
 */
import { forSpeech, GeminiError as AskError, systemInstruction, type Asker, type Turn } from "./gemini.ts";

export const OPENAI_URL = "https://api.openai.com/v1/responses";

export interface OpenAIOptions {
  apiKey: string;
  model?: string;
  effort?: string;
  search?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  memory?: string;
}

/** Texto de los ítems "message" de la respuesta. */
export function extractOutputText(body: unknown): string {
  const output = (body as { output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }> })?.output ?? [];
  return output
    .filter((o) => o.type === "message")
    .flatMap((o) => o.content ?? [])
    .filter((c) => c.type === "output_text" && typeof c.text === "string")
    .map((c) => c.text)
    .join(" ");
}

function buildInput(question: string, history: Turn[]) {
  return [
    ...history.flatMap((h) => [
      { role: "user", content: h.q },
      { role: "assistant", content: h.a },
    ]),
    { role: "user", content: question },
  ];
}

export function createOpenAI(opts: OpenAIOptions): Asker {
  const doFetch = opts.fetchImpl ?? fetch;
  const model = opts.model ?? "gpt-6-luna";
  const search = opts.search ?? true;
  const timeoutMs = opts.timeoutMs ?? 6500;
  return {
    async ask(question, history = []) {
      let res: Response;
      try {
        res = await doFetch(OPENAI_URL, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}` },
          body: JSON.stringify({
            model,
            instructions: systemInstruction(opts.now?.() ?? new Date(), search, opts.memory),
            input: buildInput(question, history),
            ...(search ? { tools: [{ type: "web_search", search_context_size: "low" }] } : {}),
            reasoning: { effort: opts.effort ?? "none" },
            max_output_tokens: 400,
            store: false,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (e) {
        const name = (e as Error).name;
        throw new AskError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "network", (e as Error).message);
      }
      if (!res.ok) {
        // Solo el estado y error.code / error.type (p. ej. credit_balance_exhausted); nunca el cuerpo completo.
        const body = (await res.json().catch(() => null)) as { error?: { code?: unknown; type?: unknown } } | null;
        const code = body?.error?.code ?? body?.error?.type;
        throw new AskError("http", typeof code === "string" ? `${res.status} ${code.slice(0, 40)}` : String(res.status));
      }
      const body = (await res.json().catch(() => null)) as {
        usage?: { input_tokens?: number; output_tokens?: number };
        output?: Array<{ type?: string }>;
      } | null;
      const text = forSpeech(extractOutputText(body));
      if (!text) throw new AskError("empty");
      return {
        text,
        usage: body?.usage
          ? {
              inputTokens: body.usage.input_tokens ?? 0,
              outputTokens: body.usage.output_tokens ?? 0,
              searches: (body.output ?? []).filter((o) => o.type === "web_search_call").length,
            }
          : undefined,
      };
    },
  };
}
