import { afterEach, describe, expect, it } from "vitest";
import { validateFlow } from "../src/flows/schema.ts";
import { FlowEngine } from "../src/flows/engine.ts";
import { ssmlOf, startEnv, until, type Env } from "./harness.ts";

let env: Env | undefined;
afterEach(async () => { await env?.close(); env = undefined; });

const n = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, data });
const e = (source: string, target: string, sourceHandle?: string) => ({ source, target, sourceHandle });

const TIMBRE = {
  version: 1,
  nodes: [
    n("s", "start"),
    n("a", "audio", { speaker: "puerta", url: "https://x.test/campana.mp3" }),
    n("v", "speech", { speaker: "puerta", text: "Hay una persona en la puerta" }),
  ],
  edges: [e("s", "a"), e("a", "v")],
};

async function setup(schema: string, opts: Parameters<typeof startEnv>[1] = {}) {
  env = await startEnv(schema, opts);
  await env.admin("POST", "/admin/api/speakers", { slug: "puerta", name: "Puerta" });
  await until(() => env!.specs().length === 1);
  return env;
}

async function saveFlow(slug: string, definition: unknown) {
  const r = await env!.admin("POST", "/admin/api/flows", { slug, name: slug, definition });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
}

const runOf = async (id: string) => (await env!.admin("GET", `/admin/api/runs/${id}`)).json;
const waitStatus = async (id: string, status: string, ms = 5000) => {
  await until(async () => (await runOf(id)).status === status, ms);
  return runOf(id);
};

describe("validación de flows", () => {
  it("rechaza ciclos, varios Start, salidas inválidas y conexiones repetidas", () => {
    expect(() => validateFlow({ nodes: [n("s", "start"), n("w", "wait", { seconds: 1 }), n("x", "wait", { seconds: 1 })], edges: [e("s", "w"), e("w", "x"), e("x", "w")] })).toThrow(/ciclo/);
    expect(() => validateFlow({ nodes: [n("s", "start"), n("t", "start")], edges: [] })).toThrow(/exactamente un nodo Start/);
    expect(() => validateFlow({ nodes: [n("s", "start"), n("w", "wait", { seconds: 1 })], edges: [e("s", "w", "si")] })).toThrow(/no tiene la salida/);
    expect(() => validateFlow({ nodes: [n("s", "start"), n("w", "wait", { seconds: 1 }), n("x", "wait", { seconds: 1 })], edges: [e("s", "w"), e("s", "x")] })).toThrow(/más de una vez/);
    expect(() => validateFlow({ nodes: [n("s", "start"), n("a", "audio", { speaker: "p", url: "http://x/a.mp3" })], edges: [] })).toThrow(/https/);
    expect(() => validateFlow({ nodes: Array.from({ length: 101 }, (_, i) => n(`n${i}`, i ? "wait" : "start", i ? { seconds: 1 } : {})), edges: [] })).toThrow();
    expect(validateFlow(TIMBRE).start).toBe("s");
  });

  it("al guardar exige que existan los speakers y triggers referenciados", async () => {
    await setup("t_flow_refs");
    const r = await env!.admin("POST", "/admin/api/flows", { slug: "malo", name: "malo", definition: {
      nodes: [n("s", "start"), n("t", "routine_trigger", { trigger: "nada" })], edges: [e("s", "t")] } });
    expect(r.status).toBe(422);
    expect(r.json.message).toContain('trigger "nada"');
  });

  it("guarda versiones", async () => {
    await setup("t_flow_versions");
    await saveFlow("timbre", TIMBRE);
    const put = await env!.admin("PUT", "/admin/api/flows/timbre", { name: "Timbre v2", definition: TIMBRE });
    expect(put.json.version).toBe(2);
    expect((await env!.db.query("SELECT count(*)::int AS n FROM flow_versions")).rows[0].n).toBe(2);
  });
});

describe("motor de flows", () => {
  it("timbre: Audio + Speech del mismo Speaker salen en una sola respuesta", async () => {
    await setup("t_flow_timbre");
    await saveFlow("timbre", TIMBRE);
    const tok = await env!.token(["flow:timbre"]);
    const r = await env!.api(tok, "POST", "/v1/flow", { flow: "timbre" }, { "idempotency-key": "press-1" });
    expect(r.status).toBe(202);
    const run = await waitStatus(r.json.runId, "done");
    expect(env!.activations).toEqual(["spk-puerta"]); // una sola activación
    expect(run.node_states.a.status).toBe("sent");
    expect(run.node_states.v.detail.merged).toBe(2);
    const say = await env!.launch("amzn1.ask.device.P");
    expect(ssmlOf(say)).toBe('<speak><audio src="https://x.test/campana.mp3"/> Hay una persona en la puerta</speak>');
    await until(async () => (await runOf(r.json.runId)).node_states.v.status === "delivered");
    // Reintento del ESP32 con la misma clave: no vuelve a ejecutar.
    const again = await env!.api(tok, "POST", "/v1/flow", { flow: "timbre" }, { "idempotency-key": "press-1" });
    expect(again.json.runId).toBe(r.json.runId);
    expect((await env!.db.query("SELECT count(*)::int AS n FROM flow_runs")).rows[0].n).toBe(1);
  });

  it("Audio con sonido de la biblioteca de Alexa", async () => {
    await setup("t_flow_sound");
    const def = {
      version: 1,
      nodes: [n("s", "start"), n("a", "audio", { speaker: "puerta", sound: "home/amzn_sfx_doorbell_01" }), n("v", "speech", { speaker: "puerta", text: "Hola" })],
      edges: [e("s", "a"), e("a", "v")],
    };
    await saveFlow("son", def);
    const both = { ...def, nodes: [def.nodes[0], n("a", "audio", { speaker: "puerta", sound: "home/amzn_sfx_doorbell_01", url: "https://x.test/a.mp3" }), def.nodes[2]] };
    expect((await env!.admin("PUT", "/admin/api/flows/son", { name: "x", definition: both })).status).toBe(422);
    const unknown = { ...def, nodes: [def.nodes[0], n("a", "audio", { speaker: "puerta", sound: "nada/x" }), def.nodes[2]] };
    expect((await env!.admin("PUT", "/admin/api/flows/son", { name: "x", definition: unknown })).status).toBe(422);
    const tok = await env!.token(["flow:son"]);
    const r = await env!.api(tok, "POST", "/v1/flow", { flow: "son" });
    await waitStatus(r.json.runId, "done");
    expect(ssmlOf(await env!.launch("amzn1.ask.device.P"))).toBe('<speak><audio src="soundbank://soundlibrary/home/amzn_sfx_doorbell_01"/> Hola</speak>');
  });

  it("variables, Set Variable, Condition y Wait", async () => {
    await setup("t_flow_vars");
    await saveFlow("vars", {
      nodes: [
        n("s", "start"),
        n("set", "set_variable", { name: "saludo", value: "Hola {{nombre}}" }),
        n("g", "set_variable", { name: "visitas", value: "3", scope: "global" }),
        n("c", "condition", { left: "{{global.visitas}}", op: "gt", right: "2" }),
        n("w", "wait", { seconds: 0.2 }),
        n("si", "speech", { speaker: "puerta", text: "{{saludo}}, muchas visitas" }),
        n("no", "speech", { speaker: "puerta", text: "pocas" }),
      ],
      edges: [e("s", "set"), e("set", "g"), e("g", "c"), e("c", "w", "true"), e("c", "no", "false"), e("w", "si")],
    });
    const r = await env!.admin("POST", "/admin/api/flows/vars/run", { variables: { nombre: "Ana" } });
    const run = await waitStatus(r.json.runId, "done");
    expect(run.node_states.c.detail.result).toBe(true);
    expect(run.node_states.no).toBeUndefined();
    expect(ssmlOf(await env!.launch("amzn1.ask.device.P"))).toBe("<speak>Hola Ana, muchas visitas</speak>");
  });

  it("Question: rama sí, y rama sin respuesta por timeout", async () => {
    await setup("t_flow_question");
    await env!.admin("POST", "/admin/api/triggers", { slug: "luces", name: "Luces" });
    await saveFlow("pregunta", {
      nodes: [
        n("s", "start"),
        n("q", "question", { speaker: "puerta", text: "¿Abro?", timeoutSeconds: 15 }),
        n("si", "routine_trigger", { trigger: "luces" }),
        n("no", "set_variable", { name: "r", value: "no" }),
        n("nada", "set_variable", { name: "r", value: "nada" }),
      ],
      edges: [e("s", "q"), e("q", "si", "si"), e("q", "no", "no"), e("q", "nada", "sin_respuesta")],
    });
    const a = await env!.admin("POST", "/admin/api/flows/pregunta/run", {});
    await waitStatus(a.json.runId, "waiting");
    const launch = await env!.launch("amzn1.ask.device.P");
    expect(launch.response.shouldEndSession).toBe(false);
    expect(launch.sessionAttributes).toEqual({ loroRunId: a.json.runId, loroNodeId: "q" });
    const yes = await env!.alexa({ type: "IntentRequest", intent: { name: "AMAZON.YesIntent" } }, "amzn1.ask.device.P", launch.sessionAttributes);
    expect(ssmlOf(yes)).toBe("<speak>Listo.</speak>");
    const done = await waitStatus(a.json.runId, "done");
    expect(done.node_states.q.detail.answer).toBe("si");
    expect(env!.activations).toContain("trg-luces");

    const b = await env!.admin("POST", "/admin/api/flows/pregunta/run", {});
    await waitStatus(b.json.runId, "waiting");
    await env!.db.query("UPDATE flow_runs SET wake_at = now() WHERE id = $1", [b.json.runId]);
    const timeout = await waitStatus(b.json.runId, "done");
    expect(timeout.variables.r).toBe("nada");
  });

  it("una ejecución sobrevive a un reinicio del servicio", async () => {
    await setup("t_flow_restart");
    await saveFlow("largo", {
      nodes: [n("s", "start"), n("w", "wait", { seconds: 0.3 }), n("v", "speech", { speaker: "puerta", text: "después" })],
      edges: [e("s", "w"), e("w", "v")],
    });
    const r = await env!.admin("POST", "/admin/api/flows/largo/run", {});
    await waitStatus(r.json.runId, "waiting");
    await env!.ctx.flows.stop(); // "se cae" el proceso con la ejecución en espera
    // Un motor nuevo (otro proceso) la retoma desde la base.
    const engine2 = new FlowEngine(env!.db, env!.ctx.messages, env!.ctx.bridge, env!.ctx.registry, env!.ctx.log, { pollMs: 50 });
    engine2.start();
    try {
      await waitStatus(r.json.runId, "done");
    } finally {
      await engine2.stop();
    }
  });

  it("también retoma una ejecución que quedó 'running' con el lease vencido", async () => {
    await setup("t_flow_lease");
    await saveFlow("lease", { nodes: [n("s", "start"), n("x", "set_variable", { name: "a", value: "1" })], edges: [e("s", "x")] });
    await env!.ctx.flows.stop();
    const f = await env!.db.query("SELECT id FROM flows");
    const ins = await env!.db.query(
      `INSERT INTO flow_runs (flow_id, version, status, cursor, lease_until) VALUES ($1, 1, 'running', 's', now() - interval '1 second') RETURNING id`,
      [f.rows[0].id],
    );
    const engine2 = new FlowEngine(env!.db, env!.ctx.messages, env!.ctx.bridge, env!.ctx.registry, env!.ctx.log, { pollMs: 50 });
    engine2.start();
    try {
      const run = await waitStatus(ins.rows[0].id, "done");
      expect(run.variables.a).toBe("1");
    } finally {
      await engine2.stop();
    }
  });

  it("muestra el error por nodo si el puente está caído", async () => {
    await setup("t_flow_err");
    await saveFlow("timbre", TIMBRE);
    env!.link.stop();
    await until(() => !env!.ctx.bridge.status().connected);
    const r = await env!.admin("POST", "/admin/api/flows/timbre/run", {});
    const run = await waitStatus(r.json.runId, "failed");
    expect(run.node_states.a.status).toBe("error");
    expect(run.error).toContain("bridge-offline");
  });

  it("Web Request bloquea destinos privados y sigue por la salida error", async () => {
    await setup("t_flow_ssrf");
    await saveFlow("web", {
      nodes: [
        n("s", "start"),
        n("w", "web_request", { url: "http://127.0.0.1:5432/", saveAs: "resp" }),
        n("err", "set_variable", { name: "fallo", value: "{{resp.error}}" }),
      ],
      edges: [e("s", "w"), e("w", "err", "error")],
    });
    const r = await env!.admin("POST", "/admin/api/flows/web/run", {});
    const run = await waitStatus(r.json.runId, "done");
    expect(run.variables.fallo).toContain("bloqueado");
  });
});
