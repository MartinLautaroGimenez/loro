/** Punta a punta: API -> WSS -> loro-casa (activador falso) -> LaunchRequest firmado -> SSML. */
import { X509Certificate, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { CloudLink } from "../../casa/src/link.ts";
import type { EndpointName } from "@loro/protocol";
import { buildApp } from "../src/app.ts";
import { makePki, type TestPki } from "./certs.ts";

const API = "api-token-de-prueba-123456";
const BRIDGE = "bridge-token-de-prueba-123456";
const SKILL = "amzn1.ask.skill.test-0000";
let pki: TestPki;
beforeAll(() => { pki = makePki(); });

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });

async function setup(opts: { activate?: (e: EndpointName) => Promise<number>; token?: string; ackTimeoutMs?: number } = {}) {
  const { app, wss } = buildApp({
    apiToken: API, bridgeToken: BRIDGE, skillId: SKILL,
    verify: { fetchCert: async () => pki.leafPem, trustedRoots: [new X509Certificate(pki.caPem)] },
    bridgeOpts: { heartbeatMs: 200, ackTimeoutMs: opts.ackTimeoutMs ?? 1000 },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  cleanup.push(() => app.close());
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const activations: EndpointName[] = [];
  const link = new CloudLink({
    url: base.replace("http", "ws") + "/bridge",
    token: opts.token ?? BRIDGE,
    endpoints: ["contacto", "boton"],
    activator: { activate: opts.activate ?? (async (e) => { activations.push(e); return Date.now(); }) },
    isCommissioned: () => true,
    minBackoffMs: 50, maxBackoffMs: 200, log: () => {},
  });
  cleanup.push(() => link.stop());
  return { app, base, link, activations, wss };
}

const until = async (cond: () => boolean | Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("timeout esperando condición");
    await new Promise((r) => setTimeout(r, 20));
  }
};

const api = (base: string, path: string, body?: unknown, token = API) =>
  fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function launch(base: string, deviceId: string) {
  const raw = Buffer.from(JSON.stringify({
    version: "1.0",
    context: { System: { application: { applicationId: SKILL }, device: { deviceId } } },
    request: { type: "LaunchRequest", requestId: "r", timestamp: new Date().toISOString(), locale: "es-US" },
  }));
  const res = await fetch(base + "/alexa", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      signaturecertchainurl: "https://s3.amazonaws.com/echo.api/echo-api-cert.pem",
      "signature-256": sign("sha256", raw, pki.leafKeyPem).toString("base64"),
    },
    body: raw,
  });
  return { status: res.status, json: (await res.json()) as any };
}

const bridgeUp = (base: string) => async () =>
  ((await (await fetch(base + "/health")).json()) as any).bridge.connected === true;

describe("loro-cloud + loro-casa", () => {
  it("devuelve error claro si el puente está desconectado", async () => {
    const { base } = await setup();
    const r = await api(base, "/v0/say", { text: "hola" });
    expect(r.status).toBe(503);
    expect(((await r.json()) as any).error).toBe("bridge-offline");
  });

  it("exige token Bearer", async () => {
    const { base } = await setup();
    expect((await api(base, "/v0/say", { text: "x" }, "malo")).status).toBe(401);
  });

  it("valida el cuerpo", async () => {
    const { base, link } = await setup();
    link.start();
    await until(bridgeUp(base));
    expect((await api(base, "/v0/say", {})).status).toBe(400);
    expect((await api(base, "/v0/say", { text: "x", audioUrl: "http://inseguro/a.mp3" })).status).toBe(400);
    expect((await api(base, "/v0/say", { text: "x", extra: 1 })).status).toBe(400);
  });

  it("curl -> activa endpoint -> la skill dice el texto una sola vez", async () => {
    const { base, link, activations } = await setup();
    link.start();
    await until(bridgeUp(base));
    const r = await api(base, "/v0/say", { text: "Hay una persona <en> la puerta", audioUrl: "https://x.test/campana.mp3" });
    expect(r.status).toBe(202);
    expect(activations).toEqual(["contacto"]);
    const first = await launch(base, "amzn1.ask.device.ECHO1");
    expect(first.json.response.outputSpeech.ssml).toBe(
      '<speak><audio src="https://x.test/campana.mp3"/>Hay una persona &lt;en&gt; la puerta</speak>',
    );
    expect(first.json.response.shouldEndSession).toBe(true);
    const second = await launch(base, "amzn1.ask.device.ECHO1");
    expect(second.json.response.outputSpeech.ssml).toBe("<speak>No hay mensajes.</speak>");
  });

  it("rechaza LaunchRequest sin firma válida", async () => {
    const { base } = await setup();
    const res = await fetch(base + "/alexa", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(400);
  });

  it("si el puente no confirma a tiempo, responde 504 y no deja el mensaje", async () => {
    const { base, link } = await setup({ activate: () => new Promise(() => {}), ackTimeoutMs: 200 });
    link.start();
    await until(bridgeUp(base));
    const r = await api(base, "/v0/say", { text: "hola" });
    expect(r.status).toBe(504);
    const l = await launch(base, "amzn1.ask.device.ECHO1");
    expect(l.json.response.outputSpeech.ssml).toBe("<speak>No hay mensajes.</speak>");
  });

  it("el puente con token incorrecto no se conecta", async () => {
    const { base, link } = await setup({ token: "token-incorrecto-1234567" });
    link.start();
    await new Promise((r) => setTimeout(r, 300));
    expect(await bridgeUp(base)()).toBe(false);
  });

  it("el puente se reconecta solo si la nube se reinicia", async () => {
    const { base, link, wss } = await setup();
    link.start();
    await until(bridgeUp(base));
    // La nube corta la conexión del puente sin aviso.
    for (const c of wss.clients) c.terminate();
    await until(() => !link.connected, 2000);
    await until(() => link.connected, 3000);
    await until(bridgeUp(base));
    expect((await api(base, "/v0/trigger", { endpoint: "boton" })).status).toBe(202);
  });
});
