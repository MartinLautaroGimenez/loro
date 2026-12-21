import { afterEach, describe, expect, it } from "vitest";
import { ssmlOf, startEnv, until, type Env } from "./harness.ts";

let env: Env | undefined;
afterEach(async () => { await env?.close(); env = undefined; });

async function withSpeakers(e: Env, ...slugs: string[]) {
  for (const slug of slugs) expect((await e.admin("POST", "/admin/api/speakers", { slug, name: slug })).status).toBe(200);
  await until(() => slugs.every((s) => e.specs().some((x) => x.id === `spk-${s}`)));
}

describe("API v1", () => {
  it("crear un speaker lo agrega al puente sin reemparejar", async () => {
    env = await startEnv("t_api_sync");
    await withSpeakers(env, "cocina");
    expect(env.specs()).toEqual([{ id: "spk-cocina", kind: "contact", name: "Loro cocina" }]);
    await env.admin("DELETE", "/admin/api/speakers/cocina");
    await until(() => env!.specs().length === 0);
  });

  it("curl -> el Echo dice el texto, una sola vez", async () => {
    env = await startEnv("t_api_say");
    await withSpeakers(env, "cocina");
    const tok = await env.token(["announce:cocina"]);
    const r = await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "Hola <mundo>", audioUrl: "https://x.test/a.mp3", voice: "Lupe" });
    expect(r.status).toBe(202);
    expect(env.activations).toEqual(["spk-cocina"]);
    const first = await env.launch("amzn1.ask.device.A");
    expect(ssmlOf(first)).toBe('<speak><audio src="https://x.test/a.mp3"/> <voice name="Lupe">Hola &lt;mundo&gt;</voice></speak>');
    expect(ssmlOf(await env.launch("amzn1.ask.device.A"))).toBe("<speak>No hay mensajes.</speak>");
  });

  it("503 claro si loro-casa está desconectado (no finge el envío)", async () => {
    env = await startEnv("t_api_off", { connect: false });
    await env.admin("POST", "/admin/api/speakers", { slug: "cocina", name: "Cocina" });
    const tok = await env.token(["*"]);
    const r = await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "x" });
    expect(r.status).toBe(503);
    expect(r.json.error).toBe("bridge-offline");
    const n = await env.db.query("SELECT count(*)::int AS n FROM pending_messages");
    expect(n.rows[0].n).toBe(0);
  });

  it("504 si el puente no confirma, y no deja el mensaje", async () => {
    env = await startEnv("t_api_timeout", { activate: () => new Promise(() => {}), ackTimeoutMs: 200 });
    await withSpeakers(env, "cocina");
    const tok = await env.token(["*"]);
    expect((await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "x" })).status).toBe(504);
    expect((await env.db.query("SELECT count(*)::int AS n FROM pending_messages")).rows[0].n).toBe(0);
  });

  it("permisos por recurso: el token del timbre solo ejecuta su flow", async () => {
    env = await startEnv("t_api_scopes");
    await withSpeakers(env, "cocina");
    const tok = await env.token(["flow:timbre"]);
    expect((await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "x" })).status).toBe(403);
    expect((await env.api(tok, "POST", "/v1/flow", { flow: "otro" })).status).toBe(403);
    expect((await env.api(tok, "GET", "/v1/devices")).status).toBe(403);
    expect((await env.api(tok, "POST", "/v1/flow", { flow: "timbre" })).status).toBe(404); // permitido, pero no existe
    expect((await env.api("loro_invalido", "GET", "/v1/devices")).status).toBe(401);
  });

  it("token revocado deja de funcionar", async () => {
    env = await startEnv("t_api_revoke");
    const created = await env.admin("POST", "/admin/api/tokens", { name: "x", scopes: ["read"] });
    expect(created.json.token).toMatch(/^loro_/);
    expect((await env.api(created.json.token, "GET", "/v1/devices")).status).toBe(200);
    await env.admin("POST", `/admin/api/tokens/${created.json.id}/revoke`, {});
    expect((await env.api(created.json.token, "GET", "/v1/devices")).status).toBe(401);
    const list = await env.admin("GET", "/admin/api/tokens");
    expect(JSON.stringify(list.json)).not.toContain(created.json.token);
  });

  it("sonidos de la biblioteca de Alexa (solo del catálogo)", async () => {
    env = await startEnv("t_api_sound");
    await withSpeakers(env, "cocina");
    const tok = await env.token(["*"]);
    const ok = await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", sound: "home/amzn_sfx_doorbell_chime_01", text: "Hola" });
    expect(ok.status).toBe(202);
    expect(ssmlOf(await env.launch("amzn1.ask.device.A"))).toBe(
      '<speak><audio src="soundbank://soundlibrary/home/amzn_sfx_doorbell_chime_01"/> Hola</speak>',
    );
    expect((await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", sound: "../../x" })).status).toBe(400);
    expect((await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", sound: "home/amzn_sfx_doorbell_01", audioUrl: "https://x.test/a.mp3" })).status).toBe(400);
  });

  it("valida entradas con errores JSON claros", async () => {
    env = await startEnv("t_api_valid");
    const tok = await env.token(["*"]);
    const bad = await env.api(tok, "POST", "/v1/announce", { speaker: "Cocina!", text: "x" });
    expect(bad.status).toBe(400);
    expect(bad.json).toMatchObject({ error: "invalid-body" });
    expect((await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "x", audioUrl: "http://x/a.mp3" })).status).toBe(400);
    expect((await env.api(tok, "POST", "/v1/announce", { speaker: "cocina" })).status).toBe(400);
    expect((await env.api(tok, "POST", "/v1/announce", { speaker: "noexiste", text: "x" })).status).toBe(404);
    const r = await fetch(env.base + "/v1/announce", { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: "{" });
    expect(r.status).toBe(400);
  });

  it("rate limit por token", async () => {
    env = await startEnv("t_api_rate", { rate: { perTokenPerMin: 1, burst: 3 } });
    const tok = await env.token(["read"]);
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await env.api(tok, "GET", "/v1/flows")).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
  });

  it("idempotencia: reintento devuelve lo mismo sin volver a disparar", async () => {
    env = await startEnv("t_api_idem");
    await withSpeakers(env, "cocina");
    const tok = await env.token(["*"]);
    const h = { "idempotency-key": "boton-1234" };
    const a = await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "x" }, h);
    const b = await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "x" }, h);
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(b.json).toEqual(a.json);
    expect(b.headers.get("idempotent-replayed")).toBe("true");
    expect(env.activations).toHaveLength(1);
    expect((await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "otro" }, h)).status).toBe(422);
  });

  it("idempotencia: un 503 no se guarda y el reintento puede salir bien", async () => {
    env = await startEnv("t_api_idem503", { connect: false });
    await env.admin("POST", "/admin/api/speakers", { slug: "cocina", name: "Cocina" });
    const tok = await env.token(["*"]);
    const h = { "idempotency-key": "k-503" };
    expect((await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "x" }, h)).status).toBe(503);
    env.link.start();
    await until(() => env!.ctx.bridge.status().connected && env!.specs().length === 1);
    expect((await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "x" }, h)).status).toBe(202);
  });
});

describe("mensajes: vencimiento, consumo único y emparejamiento", () => {
  it("vencen a los 30 segundos", async () => {
    env = await startEnv("t_msg_exp");
    await withSpeakers(env, "cocina");
    const tok = await env.token(["*"]);
    await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "viejo" });
    await env.db.query("UPDATE pending_messages SET expires_at = now() - interval '1 second'");
    expect(ssmlOf(await env.launch("amzn1.ask.device.A"))).not.toContain("viejo");
  });

  it("consumo atómico: diez lecturas en paralelo, una sola entrega", async () => {
    env = await startEnv("t_msg_atomic");
    await withSpeakers(env, "cocina");
    const tok = await env.token(["*"]);
    await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "una vez" });
    await env.launch("amzn1.ask.device.A"); // empareja y consume
    await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "una vez" });
    const res = await Promise.all(Array.from({ length: 10 }, () => env!.launch("amzn1.ask.device.A")));
    expect(res.filter((r) => ssmlOf(r).includes("una vez"))).toHaveLength(1);
  });

  it("dos anuncios simultáneos en Echos distintos no se cruzan", async () => {
    env = await startEnv("t_msg_cross");
    await withSpeakers(env, "cocina", "living");
    const tok = await env.token(["*"]);
    // Emparejamiento inicial con la ventana del panel.
    await env.admin("POST", "/admin/api/speakers/cocina/pair", {});
    expect(ssmlOf(await env.launch("amzn1.ask.device.COCINA"))).toContain("cocina");
    await env.admin("POST", "/admin/api/speakers/living/pair", {});
    expect(ssmlOf(await env.launch("amzn1.ask.device.LIVING"))).toContain("living");

    await Promise.all([
      env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "para la cocina" }),
      env.api(tok, "POST", "/v1/announce", { speaker: "living", text: "para el living" }),
    ]);
    const [l, c] = await Promise.all([env.launch("amzn1.ask.device.LIVING"), env.launch("amzn1.ask.device.COCINA")]);
    expect(ssmlOf(l)).toBe("<speak>para el living</speak>");
    expect(ssmlOf(c)).toBe("<speak>para la cocina</speak>");
  });

  it("un Echo desconocido con mensajes de dos speakers sin Echo no adivina", async () => {
    env = await startEnv("t_msg_guess");
    await withSpeakers(env, "cocina", "living");
    const tok = await env.token(["*"]);
    await env.api(tok, "POST", "/v1/announce", { speaker: "cocina", text: "a" });
    await env.api(tok, "POST", "/v1/announce", { speaker: "living", text: "b" });
    expect(ssmlOf(await env.launch("amzn1.ask.device.NUEVO"))).toContain("no está asociado");
  });

  it("sin mensajes responde corto y cierra", async () => {
    env = await startEnv("t_msg_empty");
    await withSpeakers(env, "cocina");
    await env.admin("POST", "/admin/api/speakers/cocina/pair", {});
    await env.launch("amzn1.ask.device.A");
    const r = await env.launch("amzn1.ask.device.A");
    expect(ssmlOf(r)).toBe("<speak>No hay mensajes.</speak>");
    expect(r.response.shouldEndSession).toBe(true);
  });
});

describe("panel", () => {
  it("login, CSRF y contraseña incorrecta", async () => {
    env = await startEnv("t_admin_login", { connect: false });
    const bad = await fetch(env.base + "/admin/login", { method: "POST", headers: { "content-type": "application/json", "x-loro-csrf": "1" }, body: JSON.stringify({ password: "mala" }) });
    expect(bad.status).toBe(401);
    const noCsrf = await fetch(env.base + "/admin/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "x" }) });
    expect(noCsrf.status).toBe(403);
    expect((await fetch(env.base + "/admin/api/summary")).status).toBe(401);
    expect((await env.admin("GET", "/admin/api/summary")).status).toBe(200);
  });

  it("/health informa base y puente", async () => {
    env = await startEnv("t_health");
    const r = await (await fetch(env.base + "/health")).json();
    expect(r).toEqual({ ok: true, db: true, bridge: { connected: true, commissioned: true }, ffmpeg: true });
  });
});
