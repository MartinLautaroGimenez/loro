import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGemini, extractText, forSpeech, GEMINI_URL, GeminiError, type Asker, type Turn } from "../src/alexa/gemini.ts";
import { type Env, ssmlOf, startEnv } from "./harness.ts";

const okBody = (text: string) => ({ steps: [{ type: "thought" }, { type: "google_search_call" }, { type: "google_search_result" }, { type: "model_output", content: [{ type: "text", text }] }] });

describe("cliente de Gemini", () => {
  it("arma el pedido según la documentación y lee el texto", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const g = createGemini({
      apiKey: "k-test",
      now: () => new Date("2026-12-20T15:00:00Z"),
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen = { url, init };
        return new Response(JSON.stringify(okBody("**Buenos Aires** es la capital.")), { status: 200 });
      }) as typeof fetch,
    });
    const answer = ((await g.ask("cuál es la capital", [{ q: "hola", a: "hola" }])) as any).text;
    expect(answer).toBe("Buenos Aires es la capital.");
    expect(seen!.url).toBe(GEMINI_URL);
    const h = seen!.init.headers as Record<string, string>;
    expect(h["x-goog-api-key"]).toBe("k-test");
    expect(seen!.url).not.toContain("k-test");
    const body = JSON.parse(String(seen!.init.body));
    expect(body.model).toBe("gemini-helium");
    expect(body.store).toBe(false);
    expect(body.tools).toEqual([{ type: "google_search" }]);
    expect(body.generation_config.thinking_level).toBe("minimal");
    expect(body.input).toContain("Pregunta nueva: cuál es la capital");
    expect(body.system_instruction).toContain("2026");
  });

  it("errores: http, vacío y timeout", async () => {
    const http = createGemini({ apiKey: "k", fetchImpl: (async () => new Response("{}", { status: 429 })) as typeof fetch });
    await expect(http.ask("x")).rejects.toMatchObject({ kind: "http" });
    let off: any;
    await createGemini({ apiKey: "k", search: false, fetchImpl: (async (_u: string, i: RequestInit) => { off = JSON.parse(String(i.body)); return new Response(JSON.stringify(okBody("x"))); }) as typeof fetch }).ask("x");
    expect(off.tools).toBeUndefined();
    const empty = createGemini({ apiKey: "k", fetchImpl: (async () => new Response(JSON.stringify({ steps: [] }))) as typeof fetch });
    await expect(empty.ask("x")).rejects.toMatchObject({ kind: "empty" });
    const slow = createGemini({
      apiKey: "k", timeoutMs: 50,
      fetchImpl: ((_u: string, init: RequestInit) => new Promise((_r, rej) => init.signal!.addEventListener("abort", () => rej(init.signal!.reason)))) as typeof fetch,
    });
    const err = await slow.ask("x").catch((e) => e);
    expect(err).toBeInstanceOf(GeminiError);
    expect(err.kind).toBe("timeout");
  });

  it("si Google rechaza la búsqueda, responde sin ella y la pausa", async () => {
    const bodies: any[] = [];
    const g = createGemini({
      apiKey: "k",
      fetchImpl: (async (_u: string, i: RequestInit) => {
        const b = JSON.parse(String(i.body));
        bodies.push(b);
        return b.tools
          ? new Response(JSON.stringify({ error: { code: "quota_exceeded", message: "x" } }), { status: 429 })
          : new Response(JSON.stringify(okBody("sin búsqueda")));
      }) as typeof fetch,
    });
    expect(((await g.ask("a")) as any).text).toBe("sin búsqueda");
    expect(g.searchRejected).toBe("http: 429 quota_exceeded");
    expect(((await g.ask("b")) as any).text).toBe("sin búsqueda");
    expect(bodies.map((b) => !!b.tools)).toEqual([true, false, false]);
  });

  it("forSpeech y extractText", () => {
    expect(forSpeech("# Título\n- uno\n- [dos](http://x)\n`tres`")).toBe("Título uno dos tres");
    expect(forSpeech("a. ".repeat(1000)).length).toBeLessThanOrEqual(1201);
    expect(extractText(okBody("hola"))).toBe("hola");
    expect(extractText(null)).toBe("");
  });
});

describe("skill con Gemini", () => {
  let env: Env | undefined;
  const asked: Array<{ q: string; history: Turn[] }> = [];
  let mode: "ok" | "timeout" = "ok";
  const fake: Asker = {
    async ask(q, history = []) {
      asked.push({ q, history });
      if (mode === "timeout") throw new GeminiError("timeout");
      return `Respuesta ${asked.length}`;
    },
  };

  beforeAll(async () => { env = await startEnv("t_gemini", { gemini: fake }); });
  afterAll(async () => { await env?.close(); });

  const ask = (intent: string, consulta: string | undefined, session?: Record<string, unknown>) =>
    env!.alexa({ type: "IntentRequest", intent: { name: intent, slots: { consulta: { name: "consulta", value: consulta } } } }, "amzn1.ask.device.G", session);

  it("abrir la skill saluda y deja el micrófono abierto", async () => {
    const r = await env!.launch("amzn1.ask.device.G");
    expect(ssmlOf(r)).toContain("¿Qué querés saber?");
    expect(r.response.shouldEndSession).toBe(false);
  });

  it("pregunta, repregunta con historial, y timeout", async () => {
    const a = await ask("PorQueIntent", "el cielo es azul");
    expect(asked[0]!.q).toBe("por qué el cielo es azul");
    expect(ssmlOf(a)).toBe("<speak>Respuesta 1 ¿Algo más?</speak>");
    expect(a.response.shouldEndSession).toBe(false);
    expect(a.sessionAttributes.loroChat).toEqual([{ q: "por qué el cielo es azul", a: "Respuesta 1" }]);

    const b = await ask("PreguntaIntent", "y de noche", a.sessionAttributes);
    expect(asked[1]!.history).toHaveLength(1);
    expect(b.sessionAttributes.loroChat).toHaveLength(2);

    mode = "timeout";
    const c = await ask("QueIntent", "hora es", b.sessionAttributes);
    expect(c.response.shouldEndSession).toBe(false);
    expect(ssmlOf(c)).not.toContain("Respuesta");
    mode = "ok";

    const stop = await env!.alexa({ type: "IntentRequest", intent: { name: "AMAZON.StopIntent" } }, "amzn1.ask.device.G", b.sessionAttributes);
    expect(ssmlOf(stop)).toBe("<speak>Chau.</speak>");
  });

  it("slot vacío vuelve a preguntar sin llamar a Gemini", async () => {
    const before = asked.length;
    const r = await ask("PreguntaIntent", undefined);
    expect(asked.length).toBe(before);
    expect(r.response.shouldEndSession).toBe(false);
  });
});

describe("panel: asistente", () => {
  let env: Env | undefined;
  const fake: Asker = { async ask(q) { return `eco ${q}`; } };
  beforeAll(async () => { env = await startEnv("t_assistant_admin", { gemini: fake }); });
  afterAll(async () => { await env?.close(); });

  it("ajustes, prueba, sonido de aviso y apagado", async () => {
    const g = await env!.admin("GET", "/admin/api/assistant");
    expect(g.status).toBe(200);
    expect(g.json.settings.enabled).toBe(true);
    expect(g.json.active).toEqual({ provider: "test", model: "test" });

    expect((await env!.admin("PUT", "/admin/api/assistant", { timeoutMs: 100 })).status).toBe(400);
    expect((await env!.admin("PUT", "/admin/api/assistant", { cue: "no/existe" })).status).toBe(400);
    const put = await env!.admin("PUT", "/admin/api/assistant", { followUp: "¿Otra?", cue: "alarms/beeps_and_bloops/bell_01" });
    expect(put.json.settings.followUp).toBe("¿Otra?");

    const t = await env!.admin("POST", "/admin/api/assistant/ask", { question: "hola" });
    expect(t.json.answer).toBe("eco hola");

    const r = await env!.alexa({ type: "IntentRequest", intent: { name: "QueIntent", slots: { consulta: { name: "consulta", value: "hora es" } } } }, "amzn1.ask.device.H");
    expect(ssmlOf(r)).toBe('<speak>eco qué hora es ¿Otra? <audio src="soundbank://soundlibrary/alarms/beeps_and_bloops/bell_01"/></speak>');

    await env!.admin("PUT", "/admin/api/assistant", { enabled: false });
    const off = await env!.launch("amzn1.ask.device.H");
    expect(off.response.shouldEndSession).toBe(true);
    expect((await env!.admin("POST", "/admin/api/assistant/ask", { question: "hola" })).status).toBe(409);

    const model = await env!.admin("GET", "/admin/api/assistant/interaction-model");
    expect(model.json.interactionModel.languageModel.invocationName).toBe("mi loro");
  });
});
