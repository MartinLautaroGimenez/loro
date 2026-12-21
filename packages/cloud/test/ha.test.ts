import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { HomeAssistant as HaClient } from "../../casa/src/ha.ts";
import { serviceFor, verbIn } from "../src/services/homeassistant.ts";
import { tokens } from "../src/services/actions.ts";
import { ssmlOf, startEnv, until, type Env } from "./harness.ts";

const TOKEN = "token-de-prueba-ha";
let env: Env | undefined;
let server: Server | undefined;
afterEach(async () => {
  await env?.close(); env = undefined;
  await new Promise((r) => (server ? server.close(r) : r(null))); server = undefined;
});

/** Home Assistant falso: misma forma que la API REST oficial. */
async function fakeHa() {
  const calls: Array<{ path: string; body: any }> = [];
  const states: Record<string, any> = {
    "light.living": { entity_id: "light.living", state: "off", attributes: { friendly_name: "Luz del living", brightness: null }, last_changed: "2026-12-21T10:00:00+00:00" },
    "binary_sensor.puerta": { entity_id: "binary_sensor.puerta", state: "on", attributes: { friendly_name: "Puerta" } },
    "cover.persiana": { entity_id: "cover.persiana", state: "closed", attributes: { friendly_name: "Persiana" } },
    "lock.entrada": { entity_id: "lock.entrada", state: "locked", attributes: { friendly_name: "Cerradura" } },
  };
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const send = (code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: "401: Unauthorized" });
      const url = req.url ?? "";
      if (req.method === "GET" && url === "/api/") return send(200, { message: "API running." });
      if (req.method === "GET" && url === "/api/states") return send(200, Object.values(states));
      const st = url.match(/^\/api\/states\/(.+)$/);
      if (req.method === "GET" && st) return states[st[1]!] ? send(200, states[st[1]!]) : send(404, { message: "Entity not found." });
      const sv = url.match(/^\/api\/services\/([a-z_]+)\/([a-z_]+)$/);
      if (req.method === "POST" && sv) {
        const body = JSON.parse(raw || "{}");
        calls.push({ path: `${sv[1]}.${sv[2]}`, body });
        const s = states[body.entity_id];
        if (s && sv[2] === "turn_on") s.state = "on";
        if (s && sv[2] === "turn_off") s.state = "off";
        return send(200, s ? [s] : []);
      }
      send(404, {});
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  return { url, calls, states };
}

describe("Home Assistant: verbos", () => {
  it("elige el servicio según verbo y dominio", () => {
    expect(serviceFor("light", "prender")).toBe("turn_on");
    expect(serviceFor("light", "apagar")).toBe("turn_off");
    expect(serviceFor("light")).toBe("toggle");
    expect(serviceFor("cover", "abrir")).toBe("open_cover");
    expect(serviceFor("cover", "cerrar")).toBe("close_cover");
    expect(serviceFor("scene", "activar")).toBe("turn_on");
    expect(serviceFor("button")).toBe("press");
    expect(() => serviceFor("scene", "apagar")).toThrow();
    expect(verbIn(tokens("que apagues la luz del living"))).toBe("apagar");
    expect(verbIn(tokens("luz del living"))).toBeUndefined();
  });
});

describe("Home Assistant: cliente de loro-casa", () => {
  it("lee estados reducidos, llama servicios y respeta los dominios permitidos", async () => {
    const ha = await fakeHa();
    const c = new HaClient({ url: ha.url + "/", token: TOKEN });
    expect((await c.status()).message).toBe("API running.");
    const list = await c.states();
    expect(list.find((s) => s.entity_id === "light.living")).toEqual({ entity_id: "light.living", state: "off", name: "Luz del living" });
    expect((await c.state("light.living")).attributes).toMatchObject({ friendly_name: "Luz del living" });
    expect(await c.call("light", "turn_on", { entity_id: "light.living" })).toEqual({ changed: 1 });
    await expect(c.call("lock", "unlock", { entity_id: "lock.entrada" })).rejects.toThrow(/no tiene permitido/);
    await expect(c.call("light", "turn_on", { entity_id: ["light.living", "lock.entrada"] })).rejects.toThrow(/no tiene permitido/);
    await expect(c.state("light.nada")).rejects.toThrow(/404/);
    await expect(new HaClient({ url: ha.url, token: "otro" }).status()).rejects.toThrow(/401/);
    await expect(new HaClient({ url: "http://127.0.0.1:1", token: TOKEN, timeoutMs: 1000 }).status()).rejects.toThrow(/No pude conectar/);
    expect(ha.calls).toEqual([{ path: "light.turn_on", body: { entity_id: "light.living" } }]);
  });
});

describe("Home Assistant: de punta a punta", () => {
  it("sin HA configurado en loro-casa avisa claro", async () => {
    env = await startEnv("t_ha_off");
    expect((await env.admin("GET", "/admin/api/ha")).json).toMatchObject({ connected: true, configured: false, ok: false });
    expect((await env.admin("GET", "/admin/api/ha/entities")).status).toBe(409);
  });

  it("panel, Flows y voz controlan HA a través de loro-casa", async () => {
    const ha = await fakeHa();
    env = await startEnv("t_ha", { ha: new HaClient({ url: ha.url, token: TOKEN }) });
    expect((await env.admin("GET", "/admin/api/ha")).json).toMatchObject({ ok: true, message: "API running." });
    const ents = (await env.admin("GET", "/admin/api/ha/entities")).json.entities;
    expect(ents.map((e: any) => e.entity_id)).toContain("binary_sensor.puerta");

    const call = await env.admin("POST", "/admin/api/ha/call", { entity: "light.living", service: "turn_on" });
    expect(call.json).toMatchObject({ ok: true, service: "light.turn_on", changed: 1 });
    expect((await env.admin("POST", "/admin/api/ha/call", { entity: "lock.entrada", service: "unlock" })).status).toBe(502);

    // Flow: leer la puerta; si está abierta ("on"), apagar la luz con datos extra; si no, nada.
    await env.admin("POST", "/admin/api/speakers", { slug: "living", name: "Living" });
    const def = {
      version: 1,
      nodes: [
        { id: "s", type: "start", data: {} },
        { id: "p", type: "ha_state", data: { entity: "binary_sensor.puerta", saveAs: "puerta" } },
        { id: "c", type: "condition", data: { left: "{{puerta.state}}", op: "eq", right: "on" } },
        { id: "l", type: "ha_call", data: { entity: "light.living", service: "turn_on", data: '{"brightness_pct": 40}' } },
        { id: "x", type: "ha_state", data: { entity: "light.no_existe", saveAs: "nada" } },
        { id: "h", type: "speech", data: { speaker: "living", text: "La puerta de {{puerta.name}} está abierta y {{nada.state}}falló" } },
      ],
      edges: [
        { source: "s", target: "p" }, { source: "p", sourceHandle: "ok", target: "c" },
        { source: "c", sourceHandle: "true", target: "l" }, { source: "l", sourceHandle: "ok", target: "x" },
        { source: "x", sourceHandle: "error", target: "h" },
      ],
    };
    const saved = await env.admin("POST", "/admin/api/flows", { slug: "puerta", name: "Puerta", definition: def });
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    const r = await env.admin("POST", "/admin/api/flows/puerta/run", {});
    await until(async () => (await env!.admin("GET", `/admin/api/runs/${r.json.runId}`)).json.status === "done");
    const run = (await env.admin("GET", `/admin/api/runs/${r.json.runId}`)).json;
    expect(run.node_states.p.detail).toEqual({ entity: "binary_sensor.puerta", state: "on" });
    expect(run.node_states.l.detail).toMatchObject({ service: "light.turn_on", changed: 1 });
    expect(run.node_states.x.status).toBe("error");
    expect(ha.calls.at(-1)).toEqual({ path: "light.turn_on", body: { brightness_pct: 40, entity_id: "light.living" } });
    expect(ssmlOf(await env.launch("amzn1.ask.device.H"))).toBe("<speak>La puerta de Puerta está abierta y falló</speak>");

    // Voz: una acción "luz del living" → el verbo decide.
    const a = await env.admin("POST", "/admin/api/actions", { name: "luz del living", phrases: ["luz living"], kind: "ha", target: "light.living", confirm: false });
    expect(a.status, JSON.stringify(a.json)).toBe(200);
    expect((await env.admin("POST", "/admin/api/actions", { name: "x", phrases: ["xx"], kind: "ha", target: "living" })).status).toBe(400);
    const say = (name: string, consulta: string, session?: Record<string, unknown>) =>
      env!.alexa({ type: "IntentRequest", intent: { name, slots: { consulta: { name: "consulta", value: consulta } } } }, "amzn1.ask.device.H", session);
    expect(ssmlOf(await say("ApagarIntent", "la luz del living"))).toContain("Listo.");
    expect(ha.calls.at(-1)).toEqual({ path: "light.turn_off", body: { entity_id: "light.living" } });

    // Con confirmación: el verbo se guarda en la sesión y se usa al decir "sí".
    await env.admin("PUT", `/admin/api/actions/${a.json.id}`, { name: "luz del living", phrases: ["luz living"], kind: "ha", target: "light.living", confirm: true });
    const ask = await say("PrenderIntent", "la luz del living");
    expect(ssmlOf(ask)).toBe("<speak>¿Luz del living?</speak>");
    const yes = await env.alexa({ type: "IntentRequest", intent: { name: "AMAZON.YesIntent" } }, "amzn1.ask.device.H", ask.sessionAttributes);
    expect(ssmlOf(yes)).toContain("Listo.");
    expect(ha.calls.at(-1)).toEqual({ path: "light.turn_on", body: { entity_id: "light.living" } });
  });
});
