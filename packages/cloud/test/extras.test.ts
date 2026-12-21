import { afterEach, describe, expect, it } from "vitest";
import { matchAction, tokens, type Action } from "../src/services/actions.ts";
import { nextRun, quietUntil } from "../src/services/clock.ts";
import { estimateCost, periodStarts } from "../src/alexa/assistant.ts";
import { createOpenAI } from "../src/alexa/openai.ts";
import type { Asker } from "../src/alexa/gemini.ts";
import { ssmlOf, startEnv, until, type Env } from "./harness.ts";

let env: Env | undefined;
afterEach(async () => { await env?.close(); env = undefined; });

const n = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, data });
const e = (source: string, target: string) => ({ source, target });
const runOf = async (id: string) => (await env!.admin("GET", `/admin/api/runs/${id}`)).json;

const act = (p: Partial<Action>): Action => ({ id: "1", name: "x", phrases: [], kind: "trigger", target: "t", confirm: true, enabled: true, ...p });

describe("acciones: coincidencia por palabras", () => {
  it("lleva verbos a una forma común y elige la frase más específica", () => {
    expect(tokens("¡Prendé la luz del patio!")).toEqual(["prender", "luz", "patio"]);
    const luz = act({ id: "a", phrases: ["prender luz"] });
    const patio = act({ id: "b", phrases: ["prender luz patio", "encender luces del fondo"] });
    expect(matchAction("enciende la luz del patio por favor", [luz, patio])?.id).toBe("b");
    expect(matchAction("prender la luz de la cocina", [luz, patio])?.id).toBe("a");
    expect(matchAction("apagá la luz", [luz, patio])).toBeUndefined();
    expect(matchAction("prender luz", [act({ phrases: ["prender luz"], enabled: false })])).toBeUndefined();
  });
});

describe("hora de Argentina", () => {
  it("próximo horario y franja de no molestar que cruza la medianoche", () => {
    // Sábado 19/12/2026 22:00 en Argentina = domingo 01:00 UTC.
    const sat22 = new Date("2026-12-20T01:00:00Z");
    expect(nextRun([0], "08:00", sat22)?.toISOString()).toBe("2026-12-20T11:00:00.000Z");
    expect(nextRun([6], "21:00", sat22)?.toISOString()).toBe("2026-12-27T00:00:00.000Z");
    expect(quietUntil("21:00", "07:30", sat22)?.toISOString()).toBe("2026-12-20T10:30:00.000Z");
    expect(quietUntil("09:00", "18:00", sat22)).toBeNull();
    expect(periodStarts(sat22).day.toISOString()).toBe("2026-12-19T03:00:00.000Z");
  });

  it("costo estimado de gpt-6-luna", () => {
    expect(estimateCost("openai", "gpt-6-luna", { inputTokens: 1_000_000, outputTokens: 1_000_000, searches: 2 })).toBeCloseTo(0.62);
    expect(estimateCost("gemini", "gemini-helium", { inputTokens: 1, outputTokens: 1, searches: 0 })).toBeNull();
  });

  it("la memoria de la casa va en las instrucciones", async () => {
    let body: any;
    const g = createOpenAI({ apiKey: "k", memory: "El wifi de invitados es loro123.", fetchImpl: (async (_u: string, i: RequestInit) => {
      body = JSON.parse(String(i.body));
      return new Response(JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }], usage: { input_tokens: 10, output_tokens: 2 } }));
    }) as typeof fetch });
    expect(await g.ask("x")).toEqual({ text: "ok", usage: { inputTokens: 10, outputTokens: 2, searches: 0 } });
    expect(body.instructions).toContain("loro123");
  });
});

async function base(schema: string, opts: Parameters<typeof startEnv>[1] = {}) {
  env = await startEnv(schema, opts);
  await env.admin("POST", "/admin/api/speakers", { slug: "living", name: "Living" });
  await env.admin("POST", "/admin/api/triggers", { slug: "patio", name: "Patio" });
  await until(() => env!.specs().length === 2);
  return env;
}

const intent = (name: string, consulta?: string, session?: Record<string, unknown>) =>
  env!.alexa({ type: "IntentRequest", intent: { name, ...(consulta ? { slots: { consulta: { name: "consulta", value: consulta } } } : {}) } }, "amzn1.ask.device.X", session);

describe("acciones por voz en la skill", () => {
  it("con confirmación, sin confirmación y sin acción", async () => {
    const fake: Asker = { async ask() { return "respuesta"; } };
    await base("t_actions", { gemini: fake });
    const a = await env!.admin("POST", "/admin/api/actions", { name: "prender la luz del patio", phrases: ["prender luz patio"], kind: "trigger", target: "patio" });
    expect(a.status, JSON.stringify(a.json)).toBe(200);
    expect((await env!.admin("POST", "/admin/api/actions", { name: "x", phrases: ["yy"], kind: "trigger", target: "nada" })).status).toBe(404);

    const ask = await intent("PrenderIntent", "la luz del patio");
    expect(ssmlOf(ask)).toBe("<speak>¿Prender la luz del patio?</speak>");
    expect(ask.sessionAttributes.loroAction).toBe(a.json.id);
    expect(env!.activations).not.toContain("trg-patio");
    const yes = await intent("AMAZON.YesIntent", undefined, ask.sessionAttributes);
    expect(ssmlOf(yes)).toBe("<speak>Listo. ¿Algo más?</speak>");
    expect(env!.activations).toContain("trg-patio");

    await env!.admin("PUT", `/admin/api/actions/${a.json.id}`, { name: "luz", phrases: ["prender luz patio"], kind: "trigger", target: "patio", confirm: false });
    const before = env!.activations.length;
    const direct = await intent("QueIntent", "prendas la luz del patio");
    expect(ssmlOf(direct)).toContain("Listo.");
    expect(env!.activations.length).toBe(before + 1);

    const none = await intent("ApagarIntent", "la heladera");
    expect(ssmlOf(none)).toContain("No tengo ninguna acción");
  });
});

describe("tope de gasto", () => {
  it("corta al llegar al máximo de preguntas del día", async () => {
    const fake: Asker = { async ask() { return { text: "hola", usage: { inputTokens: 5, outputTokens: 5, searches: 0 } }; } };
    await base("t_limits", { gemini: fake });
    await env!.admin("PUT", "/admin/api/assistant", { dailyMaxQuestions: 1, memory: "nada" });
    expect(ssmlOf(await intent("QueIntent", "hora es"))).toContain("hola");
    await until(async () => (await env!.admin("GET", "/admin/api/assistant")).json.usage.today === 1);
    const r = await intent("QueIntent", "hora es");
    expect(ssmlOf(r)).toContain("límite de preguntas de hoy");
    expect((await env!.admin("POST", "/admin/api/assistant/ask", { question: "hola" })).status).toBe(429);
  });
});

describe("horarios, no molestar, historial y webhooks", () => {
  it("un horario vencido corre su Flow", async () => {
    await base("t_sched");
    await env!.admin("POST", "/admin/api/flows", { slug: "noche", name: "noche", definition: { nodes: [n("s", "start"), n("v", "set_variable", { name: "x", value: "{{quien}}" })], edges: [e("s", "v")] } });
    const s = await env!.admin("POST", "/admin/api/schedules", { name: "Basura", flow: "noche", days: [0, 1, 2, 3, 4, 5, 6], time: "22:00", variables: { quien: "yo" } });
    expect(s.status, JSON.stringify(s.json)).toBe(200);
    expect(new Date(s.json.next_run_at).getTime()).toBeGreaterThan(Date.now());
    await env!.db.query("UPDATE schedules SET next_run_at = now() - interval '1 second'");
    await env!.ctx.scheduler.tick();
    const { rows } = await env!.db.query("SELECT id, source FROM flow_runs");
    expect(rows[0].source).toBe("horario:Basura");
    await until(async () => (await runOf(rows[0].id)).status === "done");
    const after = (await env!.admin("GET", "/admin/api/schedules")).json.schedules[0];
    expect(new Date(after.next_run_at).getTime()).toBeGreaterThan(Date.now());
    expect((await env!.admin("POST", "/admin/api/schedules", { name: "x", flow: "nada", days: [1], time: "08:00" })).status).toBe(404);
  });

  it("no molestar guarda el anuncio y lo dice al terminar; historial y repetir", async () => {
    await base("t_quiet");
    const sp = (await env!.admin("GET", "/admin/api/speakers")).json.speakers[0];
    // Franja que incluye "ahora" en Argentina.
    const ar = new Date(Date.now() - 3 * 3600_000);
    const hh = (h: number) => String((h + 24) % 24).padStart(2, "0") + ":00";
    const up = await env!.admin("PATCH", `/admin/api/speakers/${sp.id}`, { quietStart: hh(ar.getUTCHours() - 1), quietEnd: hh(ar.getUTCHours() + 2) });
    expect(up.status, JSON.stringify(up.json)).toBe(200);
    expect((await env!.admin("PATCH", `/admin/api/speakers/${sp.id}`, { quietStart: "22:00" })).status).toBe(400);

    const tok = await env!.token(["*"]);
    const before = env!.activations.length;
    const r = await env!.api(tok, "POST", "/v1/announce", { speaker: "living", text: "Llegó un paquete" });
    expect(r.json.status).toBe("held");
    expect(env!.activations.length).toBe(before);

    await env!.db.query("UPDATE deferred_messages SET deliver_at = now() - interval '1 second'");
    await env!.ctx.scheduler.tick();
    expect(env!.activations).toContain("spk-living");
    expect(ssmlOf(await env!.launch("amzn1.ask.device.Q"))).toContain("Llegó un paquete");

    const h = (await env!.admin("GET", "/admin/api/history")).json.items;
    expect(h.map((i: any) => i.status).sort()).toEqual(["delivered", "released"]);
    const rep = await env!.admin("POST", `/admin/api/history/${h[0].id}/repeat`, {});
    expect(rep.status, JSON.stringify(rep.json)).toBe(200);

    await env!.admin("PATCH", `/admin/api/speakers/${sp.id}`, { quietMode: "drop" });
    expect((await env!.api(tok, "POST", "/v1/announce", { speaker: "living", text: "otro" })).json.status).toBe("dropped");
  });

  it("webhook: el JSON llega al Flow como hook", async () => {
    await base("t_hook");
    await env!.admin("POST", "/admin/api/flows", { slug: "aviso", name: "aviso", definition: { nodes: [n("s", "start"), n("v", "set_variable", { name: "msg", value: "{{hook.sensor.estado}}" })], edges: [e("s", "v")] } });
    const tok = await env!.token(["flow:aviso"]);
    const r = await env!.api(tok, "POST", "/v1/hook/aviso", { sensor: { estado: "abierto" } });
    expect(r.status, JSON.stringify(r.json)).toBe(202);
    await until(async () => (await runOf(r.json.runId)).status === "done");
    expect((await runOf(r.json.runId)).variables.msg).toBe("abierto");
    expect((await env!.api(tok, "POST", "/v1/hook/otro", {})).status).toBe(403);
    expect((await env!.api(tok, "POST", "/v1/hook/aviso", [1])).status).toBe(400);
  });
});
