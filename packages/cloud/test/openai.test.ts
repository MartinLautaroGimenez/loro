import { describe, expect, it } from "vitest";
import { createOpenAI, extractOutputText, OPENAI_URL } from "../src/alexa/openai.ts";

const okBody = (text: string) => ({
  output: [
    { type: "web_search_call", status: "completed" },
    { type: "message", content: [{ type: "output_text", text, annotations: [{ type: "url_citation" }] }] },
  ],
});

describe("cliente de OpenAI", () => {
  it("arma el pedido según la documentación y lee el texto", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const g = createOpenAI({
      apiKey: "sk-test",
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen = { url, init };
        return new Response(JSON.stringify(okBody("Ganó Ana ([lanacion.com.ar](https://x.test/a)).")), { status: 200 });
      }) as typeof fetch,
    });
    expect(((await g.ask("quién ganó", [{ q: "hola", a: "hola" }])) as any).text).toBe("Ganó Ana.");
    expect(seen!.url).toBe(OPENAI_URL);
    expect((seen!.init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
    const body = JSON.parse(String(seen!.init.body));
    expect(body.model).toBe("gpt-6-luna");
    expect(body.reasoning).toEqual({ effort: "none" });
    expect(body.tools).toEqual([{ type: "web_search", search_context_size: "low" }]);
    expect(body.store).toBe(false);
    expect(body.input).toEqual([
      { role: "user", content: "hola" },
      { role: "assistant", content: "hola" },
      { role: "user", content: "quién ganó" },
    ]);
  });

  it("errores con el código de OpenAI, sin el cuerpo", async () => {
    const g = createOpenAI({
      apiKey: "k",
      fetchImpl: (async () => new Response(JSON.stringify({ error: { code: "credit_balance_exhausted", message: "secreto" } }), { status: 429 })) as typeof fetch,
    });
    const err = await g.ask("x").catch((e) => e);
    expect(err.kind).toBe("http");
    expect(err.message).toBe("http: 429 credit_balance_exhausted");
    expect(extractOutputText({ output: [] })).toBe("");
  });
});
