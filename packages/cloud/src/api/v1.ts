/** API pública v1 (Bearer token, permisos por recurso, rate limit e idempotencia). */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { allows, findToken, type TokenRow } from "../auth/tokens.ts";
import { HttpError, forbidden } from "../http/errors.ts";
import { idempotent } from "../http/idempotency.ts";
import type { RateLimiter } from "../http/ratelimit.ts";
import type { Ctx } from "../context.ts";
import { Slug, Voice, speakerEndpoint, triggerEndpoint } from "../services/registry.ts";
import { RunVariables } from "../flows/engine.ts";
import { SoundId } from "../flows/schema.ts";
import { soundbankUrl } from "@loro/protocol/sounds";

const AnnounceBody = z
  .object({
    speaker: Slug,
    text: z.string().trim().min(1).max(2000).optional(),
    audioUrl: z.url({ protocol: /^https$/ }).max(2000).optional(),
    sound: SoundId.optional(),
    voice: Voice.optional(),
  })
  .strict()
  .refine((b) => b.text || b.audioUrl || b.sound, { message: "text, audioUrl o sound es obligatorio" })
  .refine((b) => !(b.audioUrl && b.sound), { message: "usá audioUrl o sound, no los dos" });
const TriggerBody = z.object({ trigger: Slug }).strict();
const FlowBody = z.object({ flow: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/), variables: RunVariables.optional() }).strict();

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new HttpError(400, "invalid-body", z.prettifyError(r.error));
  return r.data;
}

declare module "fastify" {
  interface FastifyRequest {
    apiToken?: TokenRow;
  }
}

export function registerV1(app: FastifyInstance, ctx: Ctx, limits: { perToken: RateLimiter; authFail: RateLimiter }) {
  const auth = async (req: FastifyRequest) => {
    const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "");
    const token = m ? await findToken(ctx.db, m[1]!) : undefined;
    if (!token) {
      const wait = limits.authFail.take(`ip:${req.ip}`);
      if (wait !== true) throw new HttpError(429, "rate-limited", "Demasiados intentos fallidos", { retryAfter: wait });
      throw new HttpError(401, "unauthorized", "Falta el token Bearer o no es válido");
    }
    const wait = limits.perToken.take(`tok:${token.id}`);
    if (wait !== true) throw new HttpError(429, "rate-limited", "Demasiados pedidos con este token", { retryAfter: wait });
    req.apiToken = token;
  };
  const need = (req: FastifyRequest, scope: string) => {
    if (!allows(req.apiToken!.scopes, scope)) throw forbidden(scope);
  };

  app.post("/v1/announce", { preHandler: auth }, async (req, reply) => {
    const b = parse(AnnounceBody, req.body);
    need(req, `announce:${b.speaker}`);
    return idempotent(ctx.db, req, reply, req.apiToken!.id, async () => {
      const r = await ctx.messages.announce(b.speaker, [
        ...(b.sound ? [{ audioUrl: soundbankUrl(b.sound) }] : []),
        ...(b.audioUrl ? [{ audioUrl: b.audioUrl }] : []),
        ...(b.text ? [{ text: b.text, voice: b.voice }] : []),
      ]);
      return { status: 202, body: { id: r.id || null, speaker: r.speaker.slug, expiresAt: r.expiresAt, status: r.quiet ?? "activated" } };
    });
  });

  app.post("/v1/trigger", { preHandler: auth }, async (req, reply) => {
    const b = parse(TriggerBody, req.body);
    need(req, `trigger:${b.trigger}`);
    return idempotent(ctx.db, req, reply, req.apiToken!.id, async () => {
      const t = await ctx.registry.trigger(b.trigger);
      const ack = await ctx.bridge.activate(triggerEndpoint(t.slug), 10_000);
      ctx.log.add("trigger.activated", { trigger: t.slug, ackMs: Date.now() - ack.sentAt });
      return { status: 202, body: { trigger: t.slug, status: "activated", appliedAt: ack.appliedAt ?? null } };
    });
  });

  app.post("/v1/flow", { preHandler: auth }, async (req, reply) => {
    const b = parse(FlowBody, req.body);
    need(req, `flow:${b.flow}`);
    return idempotent(ctx.db, req, reply, req.apiToken!.id, async () => {
      const run = await ctx.flows.startRun(b.flow, b.variables ?? {}, `token:${req.apiToken!.prefix}`);
      return { status: 202, body: { runId: run.id, flow: b.flow, status: run.status } };
    });
  });

  // Webhook: cualquier JSON (objeto) llega al Flow como {{hook.campo}}.
  app.post<{ Params: { flow: string } }>("/v1/hook/:flow", { preHandler: auth, bodyLimit: 32 * 1024 }, async (req, reply) => {
    const flow = z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/).safeParse(req.params.flow);
    if (!flow.success) throw new HttpError(404, "not-found", "El flow no existe");
    need(req, `flow:${flow.data}`);
    const body = req.body ?? {};
    if (typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "invalid-body", "El cuerpo tiene que ser un objeto JSON");
    return idempotent(ctx.db, req, reply, req.apiToken!.id, async () => {
      const run = await ctx.flows.startRun(flow.data, { hook: body } as never, `webhook:${req.apiToken!.prefix}`);
      return { status: 202, body: { runId: run.id, flow: flow.data, status: run.status } };
    });
  });

  app.get("/v1/devices", { preHandler: auth }, async (req) => {
    need(req, "read");
    const bridge = ctx.bridge.status();
    const live = new Set(bridge.endpoints);
    const speakers = (await ctx.registry.listSpeakers()).map((s) => ({
      slug: s.slug, name: s.name, voice: s.voice, endpoint: speakerEndpoint(s.slug), endpointKind: s.endpoint_kind,
      onBridge: live.has(speakerEndpoint(s.slug)), echoDevices: (s.devices as unknown[]).length,
    }));
    const triggers = (await ctx.registry.listTriggers()).map((t) => ({
      slug: t.slug, name: t.name, endpoint: triggerEndpoint(t.slug), endpointKind: t.endpoint_kind, onBridge: live.has(triggerEndpoint(t.slug)),
    }));
    return { bridge: { connected: bridge.connected, commissioned: bridge.commissioned }, speakers, triggers };
  });

  app.get("/v1/flows", { preHandler: auth }, async (req) => {
    need(req, "read");
    return { flows: await ctx.flows.listFlows() };
  });

  app.get<{ Params: { id: string } }>("/v1/runs/:id", { preHandler: auth }, async (req) => {
    if (!/^[0-9a-f-]{36}$/.test(req.params.id)) throw new HttpError(404, "not-found", "La ejecución no existe");
    const run = await ctx.flows.getRun(req.params.id);
    if (!allows(req.apiToken!.scopes, "read")) need(req, `flow:${run.flow_slug}`);
    return {
      id: run.id, flow: run.flow_slug, status: run.status, error: run.error, nodes: run.node_states,
      createdAt: run.created_at, finishedAt: run.finished_at,
    };
  });
}
