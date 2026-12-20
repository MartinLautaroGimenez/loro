import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { CloudLink } from "../src/link.ts";
import { SerialPulser } from "../src/matter.ts";

const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); });

async function server() {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((r) => wss.once("listening", r));
  cleanup.push(() => { for (const c of wss.clients) c.terminate(); return new Promise((r) => wss.close(r)); });
  const conns: WebSocket[] = [];
  const msgs: any[] = [];
  const headers: Array<string | undefined> = [];
  wss.on("connection", (ws, req) => {
    conns.push(ws);
    headers.push(req.headers.authorization);
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
  });
  return { url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`, conns, msgs, headers };
}

const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

function link(url: string, activate = async () => Date.now(), extra: Partial<ConstructorParameters<typeof CloudLink>[0]> = {}) {
  const l = new CloudLink({
    url, token: "secreto-del-puente", endpoints: () => ["contacto", "boton"],
    activator: { activate }, isCommissioned: () => false,
    minBackoffMs: 20, maxBackoffMs: 100, log: () => {}, ...extra,
  });
  cleanup.push(() => l.stop());
  return l;
}

describe("CloudLink", () => {
  it("se autentica por header y manda hello", async () => {
    const s = await server();
    link(s.url).start();
    await until(() => s.msgs.length > 0);
    expect(s.headers[0]).toBe("Bearer secreto-del-puente");
    expect(s.msgs[0]).toMatchObject({ type: "hello", protocol: 2, endpoints: ["contacto", "boton"] });
  });

  it("confirma cada evento y no redispara duplicados", async () => {
    const s = await server();
    let n = 0;
    link(s.url, async () => { n++; return 123; }).start();
    await until(() => s.conns.length === 1 && s.msgs.length === 1);
    const ev = { type: "activate", id: "evento-0001", endpoint: "contacto", expiresAt: Date.now() + 5000, sentAt: Date.now() };
    s.conns[0]!.send(JSON.stringify(ev));
    s.conns[0]!.send(JSON.stringify(ev));
    await until(() => s.msgs.filter((m) => m.type === "ack").length === 2);
    expect(n).toBe(1);
    expect(s.msgs.filter((m) => m.type === "ack")).toEqual([
      { type: "ack", id: "evento-0001", ok: true, appliedAt: 123 },
      { type: "ack", id: "evento-0001", ok: true, appliedAt: 123 },
    ]);
  });

  it("descarta eventos vencidos", async () => {
    const s = await server();
    let n = 0;
    link(s.url, async () => { n++; return 1; }).start();
    await until(() => s.msgs.length === 1);
    s.conns[0]!.send(JSON.stringify({ type: "activate", id: "evento-vencido", endpoint: "boton", expiresAt: Date.now() - 1, sentAt: Date.now() - 31000 }));
    await until(() => s.msgs.length === 2);
    expect(s.msgs[1]).toMatchObject({ ok: false, error: "expired" });
    expect(n).toBe(0);
  });

  it("se reconecta si la conexión se corta", async () => {
    const s = await server();
    const l = link(s.url);
    l.start();
    await until(() => s.conns.length === 1);
    s.conns[0]!.terminate();
    await until(() => s.conns.length === 2 && l.connected);
  });

  it("el watchdog corta si la nube deja de mandar ping", async () => {
    const s = await server();
    const l = link(s.url, undefined, { watchdogMs: 100 });
    l.start();
    await until(() => s.conns.length >= 2, 2000); // sin pings: corta y vuelve a conectar
  });
});

describe("SerialPulser", () => {
  it("serializa disparos y vuelve a reposo", async () => {
    const trace: string[] = [];
    const p = new SerialPulser(async (e, a) => { trace.push(`${e}:${a ? "on" : "off"}`); }, () => 30);
    await Promise.all([p.activate("contacto"), p.activate("contacto")]);
    await new Promise((r) => setTimeout(r, 80));
    expect(trace).toEqual(["contacto:on", "contacto:off", "contacto:on", "contacto:off"]);
  });
});
