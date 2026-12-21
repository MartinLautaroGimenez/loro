/**
 * loro-cloud: API v1, panel, skill de Alexa, WSS del puente y motor de Flows
 * en un solo servicio (ver README: estimación de costo en Railway).
 *
 *   GET  /health                       estado (sin auth)
 *   POST /v1/announce | /v1/trigger | /v1/flow
 *   GET  /v1/devices | /v1/flows | /v1/runs/:id
 *   POST /alexa                        endpoint HTTPS de la skill
 *   WS   /bridge                       loro-casa (Bearer BRIDGE_TOKEN)
 *   /admin/*                           panel
 */
import { existsSync } from "node:fs";
import Fastify, { type FastifyRequest } from "fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { WebSocketServer } from "ws";
import { bearerMatches } from "./auth.ts";
import { BridgeError, BridgeHub } from "./bridge.ts";
import { EventLog } from "./eventlog.ts";
import type { Db } from "./db/pool.ts";
import { HttpError } from "./http/errors.ts";
import { RateLimiter } from "./http/ratelimit.ts";
import { Messages } from "./services/messages.ts";
import { Registry } from "./services/registry.ts";
import { FlowEngine } from "./flows/engine.ts";
import { AlexaVerifyError, createAlexaVerifier, type VerifyOptions } from "./alexa/verify.ts";
import { createSkillHandler } from "./alexa/skill.ts";
import type { Asker } from "./alexa/gemini.ts";
import { Actions } from "./services/actions.ts";
import { Scheduler } from "./services/scheduler.ts";
import { Media, MAX_UPLOAD, ffmpegReady } from "./services/media.ts";
import { Assistant, type AssistantKeys, type AssistantSettings } from "./alexa/assistant.ts";
import { registerV1 } from "./api/v1.ts";
import { registerAdmin } from "./api/admin.ts";
import type { Ctx } from "./context.ts";
import { HomeAssistant } from "./services/homeassistant.ts";

export interface AppConfig {
  db: Db;
  bridgeToken: string;
  skillId: string;
  /** Claves de IA (de variables de entorno) para las preguntas libres en la skill. */
  aiKeys?: AssistantKeys;
  aiDefaults?: AssistantSettings;
  /** Solo pruebas: proveedor falso para las preguntas libres. */
  gemini?: Asker;
  adminPasswordHash?: string;
  panelDir?: string;
  secureCookies?: boolean;
  verify?: Omit<VerifyOptions, "skillId">;
  bridgeOpts?: { heartbeatMs: number; ackTimeoutMs: number };
  flowPollMs?: number;
  schedulerMs?: number;
  quietLog?: boolean;
  rate?: { perTokenPerMin: number; burst: number };
}

export function buildApp(cfg: AppConfig) {
  const app = Fastify({ logger: false, bodyLimit: 256 * 1024, trustProxy: true });
  const log = new EventLog(cfg.db, cfg.quietLog);
  const bridge = new BridgeHub(log, cfg.bridgeOpts, cfg.db);
  const registry = new Registry(cfg.db, () => void bridge.sync().catch(() => {}));
  bridge.setSpecsProvider(() => registry.endpointSpecs());
  const messages = new Messages(cfg.db, bridge, registry, log);
  const flows = new FlowEngine(cfg.db, messages, bridge, registry, log, { pollMs: cfg.flowPollMs ?? 500 });
  const assistant = new Assistant(cfg.db, cfg.aiKeys ?? {}, cfg.aiDefaults ?? Assistant.defaultsFromEnv({}), cfg.gemini);
  const actions = new Actions(cfg.db, registry, bridge, flows);
  const scheduler = new Scheduler(cfg.db, flows, messages, log, cfg.schedulerMs ?? 15_000);
  const media = new Media(cfg.db);
  const ctx: Ctx = { db: cfg.db, log, bridge, registry, messages, flows, assistant, actions, scheduler, media, ha: new HomeAssistant(bridge) };
  const verifyAlexa = createAlexaVerifier({ skillId: cfg.skillId, ...cfg.verify });
  const skill = createSkillHandler(messages, flows, log, cfg.gemini || cfg.aiKeys?.openai || cfg.aiKeys?.gemini ? assistant : undefined, actions);

  app.register(fastifyCookie);

  // Cuerpo crudo: la firma de Alexa y la idempotencia usan los bytes exactos.
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (req, body, done) => {
    (req as FastifyRequest & { rawBody?: Buffer }).rawBody = body as Buffer;
    if ((body as Buffer).length === 0) return done(null, undefined);
    try {
      done(null, JSON.parse((body as Buffer).toString("utf8")));
    } catch {
      done(Object.assign(new Error("JSON inválido"), { statusCode: 400 }), undefined);
    }
  });

  // Subida de audios (panel): bytes crudos.
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_UPLOAD }, (_req, body, done) => done(null, body));

  // Audios propios convertidos: públicos (Alexa los descarga sin autenticación).
  app.get<{ Params: { file: string } }>("/media/:file", async (req, reply) => {
    const m = /^([0-9a-f-]{36})\.mp3$/.exec(req.params.file);
    if (!m) throw new HttpError(404, "not-found", "El audio no existe");
    const data = await media.data(m[1]!);
    return reply.header("content-type", "audio/mpeg").header("cache-control", "public, max-age=31536000, immutable").send(data);
  });

  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    if (!req.url.startsWith("/alexa") && !req.url.startsWith("/v1")) {
      reply.header("x-frame-options", "DENY");
      reply.header(
        "content-security-policy",
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' https://d3qhmae9zx9eb.cloudfront.net; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
    }
    return payload;
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof HttpError) {
      if (err.status === 429 && err.extra?.retryAfter) reply.header("retry-after", String(err.extra.retryAfter));
      return reply.code(err.status).send({ error: err.code, message: err.message, ...err.extra });
    }
    if (err instanceof BridgeError) {
      return reply.code(err.code === "ack-timeout" ? 504 : 503).send({ error: err.code, message: err.message });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send({ error: "bad-request", message: err.message });
    }
    log.add("http.error", { message: err.message }, "error");
    return reply.code(500).send({ error: "internal", message: "Error interno" });
  });

  app.get("/health", async (_req, reply) => {
    const db = await cfg.db.query("SELECT 1").then(() => true, () => false);
    const b = bridge.status();
    return reply.code(db ? 200 : 503).send({ ok: db, db, bridge: { connected: b.connected, commissioned: b.commissioned }, ffmpeg: ffmpegReady() });
  });

  const rate = cfg.rate ?? { perTokenPerMin: 60, burst: 20 };
  registerV1(app, ctx, {
    perToken: new RateLimiter(rate.burst, rate.perTokenPerMin),
    authFail: new RateLimiter(20, 20),
  });
  registerAdmin(app, ctx, { adminPasswordHash: cfg.adminPasswordHash, secureCookies: cfg.secureCookies ?? true }, new RateLimiter(5, 5));

  app.post("/alexa", async (req, reply) => {
    const raw = (req as FastifyRequest & { rawBody?: Buffer }).rawBody;
    if (!raw) throw new HttpError(400, "bad-request", "Cuerpo vacío");
    let env;
    try {
      env = await verifyAlexa(req.headers, raw);
    } catch (e) {
      const reason = e instanceof AlexaVerifyError ? e.reason : "verify-error";
      log.add("alexa.rejected", { reason }, "warn");
      return reply.code(400).send({ error: "alexa-verification-failed", message: reason });
    }
    return skill(env);
  });

  // Panel (SPA). Si no está compilado, el resto de la API funciona igual.
  if (cfg.panelDir && existsSync(cfg.panelDir)) {
    app.register(fastifyStatic, { root: cfg.panelDir, prefix: "/", wildcard: false, index: ["index.html"] });
  }
  app.setNotFoundHandler((req, reply) => {
    const isApi = /^\/(v1|admin\/api|alexa|bridge|health|media)/.test(req.url);
    if (req.method === "GET" && !isApi && cfg.panelDir && existsSync(cfg.panelDir)) {
      return reply.sendFile("index.html");
    }
    return reply.code(404).send({ error: "not-found", message: "Ruta inexistente" });
  });

  // WebSocket del puente, autenticado en el upgrade (header, nunca en la URL).
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  app.server.on("upgrade", (req, socket, head) => {
    const path = (req.url ?? "").split("?")[0];
    if (path !== "/bridge" || !bearerMatches(req.headers.authorization, cfg.bridgeToken)) {
      log.add("bridge.upgrade-rejected", { path }, "warn");
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => bridge.attach(ws));
  });

  // Limpieza periódica.
  const cleanup = setInterval(() => {
    void cfg.db
      .query(
        `DELETE FROM pending_messages WHERE created_at < now() - interval '30 days';
         DELETE FROM deferred_messages WHERE created_at < now() - interval '30 days';
         DELETE FROM idempotency_keys WHERE created_at < now() - interval '24 hours';
         DELETE FROM admin_sessions WHERE expires_at < now();
         DELETE FROM event_log WHERE id < (SELECT max(id) - 20000 FROM event_log);
         DELETE FROM flow_runs WHERE finished_at < now() - interval '30 days';`,
      )
      .catch((e) => log.add("cleanup.failed", { message: (e as Error).message }, "error"));
  }, 10 * 60_000);
  cleanup.unref();

  app.addHook("onReady", async () => {
    flows.start();
    scheduler.start();
  });
  app.addHook("preClose", async () => {
    clearInterval(cleanup);
    scheduler.stop();
    await flows.stop();
    bridge.close();
    for (const c of wss.clients) c.terminate();
    wss.close();
  });

  return { app, ctx, wss };
}
