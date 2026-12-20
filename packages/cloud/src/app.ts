/**
 * loro-cloud, Fase 0: valores fijos, todo en memoria.
 *   GET  /health
 *   POST /v0/say       { text?, audioUrl?, via? }   (Bearer API_TOKEN)
 *   POST /v0/trigger   { endpoint }                 (Bearer API_TOKEN)
 *   GET  /v0/log | /v0/pairing ; DELETE /v0/pairing/:deviceId
 *   POST /alexa        endpoint HTTPS de la skill (firma verificada)
 *   WS   /bridge       loro-casa (Bearer BRIDGE_TOKEN)
 */
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { WebSocketServer } from "ws";
import { z } from "zod";
import { EndpointName } from "@loro/protocol";
import { bearerMatches } from "./auth.ts";
import { BridgeError, BridgeHub } from "./bridge.ts";
import { EventLog } from "./eventlog.ts";
import { MESSAGE_TTL_MS, PendingStore } from "./pending.ts";
import { AlexaVerifyError, createAlexaVerifier, type VerifyOptions } from "./alexa/verify.ts";
import { emptyResponse, speakAndClose } from "./alexa/response.ts";

/** En la Fase 0 hay un único Speaker fijo. */
export const PHASE0_SPEAKER = "prueba";
const NO_MESSAGE_TEXT = "No hay mensajes.";

export interface AppConfig {
  apiToken: string;
  bridgeToken: string;
  skillId: string;
  verify?: Omit<VerifyOptions, "skillId">;
  bridgeOpts?: ConstructorParameters<typeof BridgeHub>[1];
  now?: () => number;
}

const SayBody = z
  .object({
    text: z.string().trim().min(1).max(1000).optional(),
    audioUrl: z.url({ protocol: /^https$/ }).max(2000).optional(),
    via: EndpointName.default("contacto"),
  })
  .strict()
  .refine((b) => b.text || b.audioUrl, { message: "text o audioUrl es obligatorio" });

const TriggerBody = z.object({ endpoint: EndpointName }).strict();

function fail(reply: FastifyReply, status: number, error: string, message: string) {
  return reply.code(status).send({ error, message });
}

export function buildApp(cfg: AppConfig) {
  const app = Fastify({ logger: false, bodyLimit: 128 * 1024 });
  const log = new EventLog();
  const pending = new PendingStore(cfg.now, MESSAGE_TTL_MS);
  const bridge = new BridgeHub(log, cfg.bridgeOpts);
  const verifyAlexa = createAlexaVerifier({ skillId: cfg.skillId, ...cfg.verify });
  let lastActivation: { at: number; endpoint: string } | undefined;

  // Guardamos el cuerpo crudo: la firma de Alexa se calcula sobre los bytes exactos.
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (req, body, done) => {
    (req as FastifyRequest & { rawBody?: Buffer }).rawBody = body as Buffer;
    if ((body as Buffer).length === 0) return done(null, undefined);
    try {
      done(null, JSON.parse((body as Buffer).toString("utf8")));
    } catch {
      const err = new Error("JSON inválido") as Error & { statusCode: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) log.add("http.error", { message: err.message });
    return fail(reply, status, status === 500 ? "internal" : "bad-request", status === 500 ? "Error interno" : err.message);
  });
  app.setNotFoundHandler((_req, reply) => fail(reply, 404, "not-found", "Ruta inexistente"));

  const requireApi = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!bearerMatches(req.headers.authorization, cfg.apiToken)) {
      return fail(reply, 401, "unauthorized", "Falta el token Bearer o no es válido");
    }
  };

  app.get("/health", async () => ({ ok: true, bridge: bridge.status() }));

  app.post("/v0/say", { preHandler: requireApi }, async (req, reply) => {
    const parsed = SayBody.safeParse(req.body ?? {});
    if (!parsed.success) return fail(reply, 400, "invalid-body", z.prettifyError(parsed.error));
    const { text, audioUrl, via } = parsed.data;
    if (!bridge.status().connected) {
      return fail(reply, 503, "bridge-offline", "loro-casa no está conectado; el anuncio no se envió");
    }
    const msg = pending.put(PHASE0_SPEAKER, { text, audioUrl });
    try {
      const ack = await bridge.activate(via, MESSAGE_TTL_MS);
      lastActivation = { at: ack.sentAt, endpoint: via };
      log.add("say.activated", { msgId: msg.id, via, ackMs: Date.now() - ack.sentAt });
      return reply.code(202).send({ id: msg.id, via, expiresAt: msg.expiresAt, appliedAt: ack.appliedAt ?? null });
    } catch (e) {
      pending.cancel(msg);
      return bridgeFailure(reply, e);
    }
  });

  app.post("/v0/trigger", { preHandler: requireApi }, async (req, reply) => {
    const parsed = TriggerBody.safeParse(req.body ?? {});
    if (!parsed.success) return fail(reply, 400, "invalid-body", z.prettifyError(parsed.error));
    try {
      const ack = await bridge.activate(parsed.data.endpoint, 10_000);
      lastActivation = { at: ack.sentAt, endpoint: parsed.data.endpoint };
      log.add("trigger.activated", { endpoint: parsed.data.endpoint, ackMs: Date.now() - ack.sentAt });
      return reply.code(202).send({ id: ack.id, appliedAt: ack.appliedAt ?? null });
    } catch (e) {
      return bridgeFailure(reply, e);
    }
  });

  function bridgeFailure(reply: FastifyReply, e: unknown) {
    if (e instanceof BridgeError) {
      log.add("bridge.failure", { code: e.code, message: e.message });
      return fail(reply, e.code === "ack-timeout" ? 504 : 503, e.code, e.message);
    }
    throw e;
  }

  app.get("/v0/log", { preHandler: requireApi }, async () => ({ items: log.list() }));
  app.get("/v0/pairing", { preHandler: requireApi }, async () => ({ items: pending.pairedDevices() }));
  app.delete<{ Params: { deviceId: string } }>("/v0/pairing/:deviceId", { preHandler: requireApi }, async (req) => ({
    removed: pending.unpair(req.params.deviceId),
  }));

  app.post("/alexa", async (req, reply) => {
    const raw = (req as FastifyRequest & { rawBody?: Buffer }).rawBody;
    if (!raw) return fail(reply, 400, "bad-request", "Cuerpo vacío");
    let env;
    try {
      env = await verifyAlexa(req.headers, raw);
    } catch (e) {
      const reason = e instanceof AlexaVerifyError ? e.reason : "verify-error";
      log.add("alexa.rejected", { reason });
      return fail(reply, 400, "alexa-verification-failed", reason);
    }
    const type = env.request?.type;
    const deviceId = env.context?.System?.device?.deviceId;
    const deviceTag = deviceId ? deviceId.slice(-8) : null;

    if (type === "LaunchRequest") {
      const { msg, pairedNow } = pending.takeForDevice(deviceId);
      log.add("alexa.launch", {
        device: deviceTag,
        locale: env.request?.locale,
        delivered: !!msg,
        pairedNow: pairedNow ?? null,
        sinceActivationMs: lastActivation ? Date.now() - lastActivation.at : null,
        lastEndpoint: lastActivation?.endpoint ?? null,
      });
      return msg ? speakAndClose({ text: msg.text, audioUrl: msg.audioUrl }) : speakAndClose({ text: NO_MESSAGE_TEXT });
    }
    log.add("alexa.request", { type, intent: env.request?.intent?.name, device: deviceTag });
    return emptyResponse();
  });

  // WebSocket del puente, autenticado en el upgrade (header, nunca en la URL).
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  app.server.on("upgrade", (req, socket, head) => {
    const path = (req.url ?? "").split("?")[0];
    if (path !== "/bridge" || !bearerMatches(req.headers.authorization, cfg.bridgeToken)) {
      log.add("bridge.upgrade-rejected", { path });
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => bridge.attach(ws));
  });
  app.addHook("preClose", async () => {
    bridge.close();
    // Sin esto, el cierre (deploy en Railway) queda esperando al WebSocket del puente.
    for (const c of wss.clients) c.terminate();
    wss.close();
  });

  return { app, bridge, pending, log, wss };
}
