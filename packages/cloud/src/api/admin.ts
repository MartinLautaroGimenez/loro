/**
 * API del panel (/admin/api). Sesión por cookie HttpOnly + SameSite=Strict y,
 * para cualquier cambio, header "x-loro-csrf: 1" (fuerza preflight entre orígenes).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { SESSION_COOKIE, SESSION_DAYS, createSession, deleteSession, validSession, verifyPassword } from "../auth/admin.ts";
import { Scope, createToken } from "../auth/tokens.ts";
import { HttpError } from "../http/errors.ts";
import type { RateLimiter } from "../http/ratelimit.ts";
import type { Ctx } from "../context.ts";
import { SpeakerCreate, SpeakerUpdate, TriggerCreate, TriggerUpdate, VOICES, speakerEndpoint, triggerEndpoint } from "../services/registry.ts";
import { HANDLES, MAX_NODES, MAX_STEPS } from "../flows/schema.ts";
import { RunVariables } from "../flows/engine.ts";
import { readFile } from "node:fs/promises";
import { AssistantSettings, LimitError } from "../alexa/assistant.ts";
import { ActionInput } from "../services/actions.ts";
import { ScheduleInput } from "../services/scheduler.ts";
import { nextRun } from "../services/clock.ts";
import { GeminiError } from "../alexa/gemini.ts";
import { HaEntityId } from "@loro/protocol";
import { serviceFor } from "../services/homeassistant.ts";

const MODEL_FILE = new URL("../../../../docs/alexa-modelo-interaccion.json", import.meta.url);

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new HttpError(400, "invalid-body", z.prettifyError(r.error));
  return r.data;
}

const FlowSave = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/),
  name: z.string().trim().min(1).max(60),
  definition: z.unknown(),
}).strict();

export function registerAdmin(
  app: FastifyInstance,
  ctx: Ctx,
  cfg: { adminPasswordHash?: string; secureCookies: boolean },
  loginLimit: RateLimiter,
) {
  const cookieOpts = {
    httpOnly: true, secure: cfg.secureCookies, sameSite: "strict" as const, path: "/", maxAge: SESSION_DAYS * 86400,
  };

  const session = async (req: FastifyRequest) => {
    if (!(await validSession(ctx.db, req.cookies[SESSION_COOKIE]))) throw new HttpError(401, "unauthorized", "Iniciá sesión");
    if (req.method !== "GET" && req.headers["x-loro-csrf"] !== "1") throw new HttpError(403, "csrf", "Falta el header x-loro-csrf");
  };
  const ok = (reply: FastifyReply, body: unknown = { ok: true }) => reply.send(body);

  app.post("/admin/login", async (req, reply) => {
    const wait = loginLimit.take(`login:${req.ip}`);
    if (wait !== true) throw new HttpError(429, "rate-limited", "Demasiados intentos. Esperá un minuto.", { retryAfter: wait });
    if (req.headers["x-loro-csrf"] !== "1") throw new HttpError(403, "csrf", "Falta el header x-loro-csrf");
    if (!cfg.adminPasswordHash) throw new HttpError(503, "no-admin", "ADMIN_PASSWORD_HASH no está configurado");
    const { password } = parse(z.object({ password: z.string().min(1).max(200) }), req.body);
    if (!(await verifyPassword(password, cfg.adminPasswordHash))) {
      ctx.log.add("admin.login-failed", { ip: req.ip }, "warn");
      throw new HttpError(401, "bad-password", "Contraseña incorrecta");
    }
    const id = await createSession(ctx.db);
    ctx.log.add("admin.login", {});
    return reply.setCookie(SESSION_COOKIE, id, cookieOpts).send({ ok: true });
  });

  app.post("/admin/logout", async (req, reply) => {
    await deleteSession(ctx.db, req.cookies[SESSION_COOKIE]);
    return reply.clearCookie(SESSION_COOKIE, { path: "/" }).send({ ok: true });
  });

  app.register(async (r) => {
    r.addHook("preHandler", session);

    r.get("/admin/api/me", async () => ({ ok: true, voices: VOICES, handles: HANDLES, limits: { maxNodes: MAX_NODES, maxSteps: MAX_STEPS } }));

    r.get("/admin/api/summary", async () => {
      const counts = (await ctx.db.query(
        `SELECT (SELECT count(*) FROM speakers)::int AS speakers, (SELECT count(*) FROM triggers)::int AS triggers,
                (SELECT count(*) FROM flows)::int AS flows,
                (SELECT count(*) FROM flow_runs WHERE created_at > now() - interval '24 hours')::int AS runs24h,
                (SELECT count(*) FROM flow_runs WHERE status = 'failed' AND created_at > now() - interval '24 hours')::int AS failed24h,
                (SELECT count(*) FROM api_tokens WHERE revoked_at IS NULL)::int AS tokens`,
      )).rows[0];
      return { counts, bridge: ctx.bridge.status(), events: await ctx.log.list(15) };
    });

    // ---- speakers
    r.get("/admin/api/speakers", async () => ({
      speakers: (await ctx.registry.listSpeakers()).map((s) => ({ ...s, endpoint: speakerEndpoint(s.slug) })),
    }));
    r.post("/admin/api/speakers", async (req) => ctx.registry.createSpeaker(parse(SpeakerCreate, req.body)));
    r.patch<{ Params: { id: string } }>("/admin/api/speakers/:id", async (req) =>
      ctx.registry.updateSpeaker(req.params.id, parse(SpeakerUpdate, req.body)));
    r.delete<{ Params: { id: string } }>("/admin/api/speakers/:id", async (req, reply) => {
      await ctx.registry.deleteSpeaker(req.params.id);
      return ok(reply);
    });
    r.post<{ Params: { id: string } }>("/admin/api/speakers/:id/test", async (req) => {
      const { text } = parse(z.object({ text: z.string().trim().min(1).max(500).default("Prueba de Loro.") }), req.body);
      const s = await ctx.registry.speaker(req.params.id);
      return ctx.messages.announce(s.slug, [{ text }], { force: true });
    });
    r.post<{ Params: { id: string } }>("/admin/api/speakers/:id/pair", async (req) => {
      const s = await ctx.registry.startPairing(req.params.id);
      // Activa el endpoint: la rutina abre la skill en el Echo y este queda asociado.
      const msg = await ctx.messages.announce(s.slug, [{ text: `Este parlante quedó asociado a ${s.name}.` }], { force: true });
      return { ok: true, messageId: msg.id };
    });
    r.delete<{ Params: { deviceId: string } }>("/admin/api/devices/:deviceId", async (req, reply) => {
      await ctx.registry.unpairDevice(req.params.deviceId);
      return ok(reply);
    });

    // ---- triggers
    r.get("/admin/api/triggers", async () => ({
      triggers: (await ctx.registry.listTriggers()).map((t) => ({ ...t, endpoint: triggerEndpoint(t.slug) })),
    }));
    r.post("/admin/api/triggers", async (req) => ctx.registry.createTrigger(parse(TriggerCreate, req.body)));
    r.patch<{ Params: { id: string } }>("/admin/api/triggers/:id", async (req) =>
      ctx.registry.updateTrigger(req.params.id, parse(TriggerUpdate, req.body)));
    r.delete<{ Params: { id: string } }>("/admin/api/triggers/:id", async (req, reply) => {
      await ctx.registry.deleteTrigger(req.params.id);
      return ok(reply);
    });
    r.post<{ Params: { id: string } }>("/admin/api/triggers/:id/test", async (req) => {
      const t = await ctx.registry.trigger(req.params.id);
      const ack = await ctx.bridge.activate(triggerEndpoint(t.slug), 10_000);
      return { ok: true, appliedAt: ack.appliedAt ?? null };
    });

    // ---- flows
    r.get("/admin/api/flows", async () => ({ flows: await ctx.flows.listFlows() }));
    r.get<{ Params: { id: string } }>("/admin/api/flows/:id", async (req) => ctx.flows.getFlow(req.params.id));
    r.post("/admin/api/flows", async (req) => ctx.flows.saveFlow(parse(FlowSave, req.body)));
    r.put<{ Params: { id: string } }>("/admin/api/flows/:id", async (req) => {
      const f = await ctx.flows.getFlow(req.params.id);
      const b = parse(FlowSave.partial({ slug: true }), req.body);
      return ctx.flows.saveFlow({ slug: f.slug, name: b.name, definition: b.definition }, f.id);
    });
    r.post("/admin/api/flows/validate", async (req) => {
      ctx.flows.validate((req.body as { definition?: unknown })?.definition);
      return { ok: true };
    });
    r.delete<{ Params: { id: string } }>("/admin/api/flows/:id", async (req, reply) => {
      await ctx.flows.deleteFlow(req.params.id);
      return ok(reply);
    });
    r.post<{ Params: { id: string } }>("/admin/api/flows/:id/run", async (req) => {
      const f = await ctx.flows.getFlow(req.params.id);
      const { variables } = parse(z.object({ variables: RunVariables.default({}) }), req.body);
      const run = await ctx.flows.startRun(f.slug, variables, "panel");
      return { runId: run.id };
    });
    r.get<{ Querystring: { flow?: string } }>("/admin/api/runs", async (req) => ({ runs: await ctx.flows.listRuns({ flow: req.query.flow }) }));
    r.get<{ Params: { id: string } }>("/admin/api/runs/:id", async (req) => ctx.flows.getRun(req.params.id));
    r.post<{ Params: { id: string } }>("/admin/api/runs/:id/cancel", async (req, reply) => {
      await ctx.flows.cancelRun(req.params.id);
      return ok(reply);
    });

    // ---- tokens
    r.get("/admin/api/tokens", async () => ({
      tokens: (await ctx.db.query(
        `SELECT id, name, prefix, scopes, created_at, last_used_at, revoked_at FROM api_tokens ORDER BY created_at DESC`,
      )).rows,
    }));
    r.post("/admin/api/tokens", async (req) => {
      const b = parse(z.object({ name: z.string().trim().min(1).max(60), scopes: z.array(Scope).min(1).max(20) }).strict(), req.body);
      const { token, row } = await createToken(ctx.db, b.name, b.scopes);
      ctx.log.add("token.created", { name: row.name, prefix: row.prefix, scopes: row.scopes });
      return { token, ...row };
    });
    r.post<{ Params: { id: string } }>("/admin/api/tokens/:id/revoke", async (req, reply) => {
      await ctx.db.query(`UPDATE api_tokens SET revoked_at = now() WHERE id::text = $1 AND revoked_at IS NULL`, [req.params.id]);
      ctx.log.add("token.revoked", { id: req.params.id });
      return ok(reply);
    });

    // ---- variables globales
    r.get("/admin/api/variables", async () => ({ variables: (await ctx.db.query(`SELECT * FROM variables ORDER BY key`)).rows }));
    r.put<{ Params: { key: string } }>("/admin/api/variables/:key", async (req) => {
      const key = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,40}$/).parse(req.params.key);
      const { value } = parse(z.object({ value: z.union([z.string().max(1000), z.number(), z.boolean()]) }), req.body);
      await ctx.db.query(
        `INSERT INTO variables (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()`,
        [key, JSON.stringify(value)],
      );
      return { ok: true };
    });
    r.delete<{ Params: { key: string } }>("/admin/api/variables/:key", async (req, reply) => {
      await ctx.db.query(`DELETE FROM variables WHERE key = $1`, [req.params.key]);
      return ok(reply);
    });

    // ---- asistente (preguntas libres)
    r.get("/admin/api/assistant", async () => {
      const a = ctx.assistant;
      const settings = await a.settings();
      const active = await a.active();
      const stats = (await ctx.db.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE data->>'ok' = 'true')::int AS ok,
                round(avg((data->>'ms')::numeric) FILTER (WHERE data->>'ok' = 'true'))::int AS avg_ms,
                round(percentile_cont(0.9) WITHIN GROUP (ORDER BY (data->>'ms')::numeric))::int AS p90_ms,
                max((data->>'ms')::int) AS max_ms
           FROM event_log WHERE kind = 'alexa.ask' AND at > now() - interval '7 days'`,
      )).rows[0];
      const recent = (await ctx.db.query(
        `SELECT id, at, level, kind, data FROM event_log
          WHERE kind IN ('alexa.ask', 'alexa.session-ended', 'assistant.test', 'alexa.action') ORDER BY id DESC LIMIT 20`,
      )).rows;
      return {
        settings,
        keys: a.keysConfigured(),
        wouldUse: a.pick(settings),
        active: active ? { provider: active.provider, model: active.model } : null,
        stats,
        usage: await a.usage(),
        recent,
      };
    });
    r.put("/admin/api/assistant", async (req) => ({ settings: await ctx.assistant.save(parse(AssistantSettings.partial().strict(), req.body)) }));
    r.post("/admin/api/assistant/ask", async (req) => {
      const { question } = parse(z.object({ question: z.string().trim().min(2).max(300) }), req.body);
      const active = await ctx.assistant.active();
      if (!active) throw new HttpError(409, "assistant-off", "El asistente está apagado o falta la clave del proveedor elegido");
      const started = Date.now();
      try {
        const r = await ctx.assistant.answer(active, question);
        ctx.log.add("assistant.test", {
          provider: r.provider, ok: true, ms: r.ms, chars: r.text.length,
          ...(r.usage ? { tokensIn: r.usage.inputTokens, tokensOut: r.usage.outputTokens, searches: r.usage.searches } : {}),
          ...(r.costUsd != null ? { costUsd: Number(r.costUsd.toFixed(6)) } : {}),
        });
        return { answer: r.text, ms: r.ms, provider: r.provider, model: r.model, usage: r.usage ?? null, costUsd: r.costUsd };
      } catch (e) {
        if (e instanceof LimitError) throw new HttpError(429, "assistant-limit", e.message);
        const ms = Date.now() - started;
        const detail = (e as Error).message.slice(0, 120);
        ctx.log.add("assistant.test", { provider: active.provider, ok: false, ms, error: e instanceof GeminiError ? e.kind : "error", detail }, "warn");
        throw new HttpError(502, "assistant-failed", `No respondió (${detail}) en ${ms} ms`);
      }
    });

    // ---- acciones por voz
    r.get("/admin/api/actions", async () => ({ actions: await ctx.actions.list() }));
    r.post("/admin/api/actions", async (req) => ctx.actions.save(parse(ActionInput, req.body)));
    r.put<{ Params: { id: string } }>("/admin/api/actions/:id", async (req) => {
      await ctx.actions.get(req.params.id);
      return ctx.actions.save(parse(ActionInput, req.body), req.params.id);
    });
    r.delete<{ Params: { id: string } }>("/admin/api/actions/:id", async (req, reply) => {
      await ctx.actions.remove(req.params.id);
      return ok(reply);
    });
    r.post("/admin/api/actions/match", async (req) => {
      const { text } = parse(z.object({ text: z.string().trim().min(1).max(300) }), req.body);
      const a = await ctx.actions.match(text);
      return { action: a ? { id: a.id, name: a.name } : null };
    });
    r.get("/admin/api/assistant/interaction-model", async () => JSON.parse(await readFile(MODEL_FILE, "utf8")));

    // ---- horarios
    r.get("/admin/api/schedules", async () => ({ schedules: await ctx.scheduler.list() }));
    r.post("/admin/api/schedules", async (req) => ctx.scheduler.save(parse(ScheduleInput, req.body)));
    r.put<{ Params: { id: string } }>("/admin/api/schedules/:id", async (req) => ctx.scheduler.save(parse(ScheduleInput, req.body), req.params.id));
    r.delete<{ Params: { id: string } }>("/admin/api/schedules/:id", async (req, reply) => {
      await ctx.scheduler.remove(req.params.id);
      return ok(reply);
    });
    r.post<{ Params: { id: string } }>("/admin/api/schedules/:id/run", async (req) => {
      const run = await ctx.scheduler.runNow(req.params.id);
      return { runId: run.id };
    });
    r.post("/admin/api/schedules/preview", async (req) => {
      const b = parse(z.object({ days: z.array(z.number().int().min(0).max(6)), time: z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/) }), req.body);
      return { next: nextRun(b.days, b.time) };
    });

    // ---- historial de anuncios
    r.get<{ Querystring: { limit?: string } }>("/admin/api/history", async (req) => {
      const limit = Math.min(Math.max(Number(req.query.limit ?? 100) || 100, 1), 300);
      const { rows } = await ctx.db.query(
        `SELECT * FROM (
           SELECT p.id, 'message' AS source, s.slug AS speaker, s.name AS speaker_name, p.parts, p.question, p.run_id,
                  p.created_at, p.delivered_at AS done_at,
                  CASE WHEN p.delivered_at IS NOT NULL THEN 'delivered' WHEN p.expires_at > now() THEN 'pending' ELSE 'expired' END AS status,
                  NULL::text AS error, NULL::timestamptz AS deliver_at
             FROM pending_messages p JOIN speakers s ON s.id = p.speaker_id
           UNION ALL
           SELECT d.id, 'quiet', s.slug, s.name, d.parts, false, NULL, d.created_at, d.sent_at,
                  CASE WHEN d.sent_at IS NOT NULL THEN 'released' WHEN d.error IS NOT NULL THEN 'failed' ELSE 'held' END,
                  d.error, d.deliver_at
             FROM deferred_messages d JOIN speakers s ON s.id = d.speaker_id
         ) h ORDER BY created_at DESC LIMIT $1`,
        [limit],
      );
      return { items: rows };
    });
    r.post<{ Params: { id: string } }>("/admin/api/history/:id/repeat", async (req) => {
      const id = z.string().uuid().parse(req.params.id);
      const { rows } = await ctx.db.query<{ slug: string; parts: Array<{ text?: string; audioUrl?: string; voice?: string | null }> }>(
        `SELECT s.slug, p.parts FROM pending_messages p JOIN speakers s ON s.id = p.speaker_id WHERE p.id = $1
         UNION ALL SELECT s.slug, d.parts FROM deferred_messages d JOIN speakers s ON s.id = d.speaker_id WHERE d.id = $1`,
        [id],
      );
      if (!rows[0]) throw new HttpError(404, "not-found", "El anuncio no existe");
      const m = await ctx.messages.announce(rows[0].slug, rows[0].parts, { force: true });
      return { ok: true, messageId: m.id };
    });

    // ---- Home Assistant (vía loro-casa)
    r.get("/admin/api/ha", async () => ctx.ha.status());
    r.get<{ Querystring: { refresh?: string } }>("/admin/api/ha/entities", async (req) => ({
      entities: await ctx.ha.entities(req.query.refresh === "1"),
    }));
    r.get<{ Params: { entity: string } }>("/admin/api/ha/state/:entity", async (req) => {
      const entity = parse(HaEntityId, req.params.entity);
      return ctx.ha.state(entity);
    });
    r.post("/admin/api/ha/call", async (req) => {
      const b = parse(z.object({
        entity: HaEntityId,
        service: z.string().regex(/^[a-z0-9_]{1,64}$/).optional(),
        data: z.record(z.string(), z.unknown()).optional(),
      }).strict(), req.body);
      const domain = b.entity.split(".")[0]!;
      const service = b.service ?? serviceFor(domain);
      const res = await ctx.ha.call(domain, service, { ...(b.data ?? {}), entity_id: b.entity });
      ctx.log.add("ha.call", { entity: b.entity, service: `${domain}.${service}`, source: "panel" });
      return { ok: true, service: `${domain}.${service}`, ...res };
    });

    // ---- audios propios (convertidos al formato de Alexa)
    r.get("/admin/api/media", async () => ({ media: await ctx.media.list() }));
    r.post<{ Querystring: { name?: string } }>("/admin/api/media", async (req) => {
      if (!Buffer.isBuffer(req.body)) throw new HttpError(415, "bad-type", "Mandá el archivo como application/octet-stream");
      const m = await ctx.media.add(String(req.query.name ?? "audio"), req.body);
      ctx.log.add("media.added", { id: m.id, seconds: m.seconds, bytes: m.bytes });
      return m;
    });
    r.post("/admin/api/media/from-url", async (req) => {
      const b = parse(z.object({ url: z.url({ protocol: /^https?$/ }).max(2000), name: z.string().trim().max(80).optional() }), req.body);
      const m = await ctx.media.addFromUrl(b.url, b.name);
      ctx.log.add("media.added", { id: m.id, seconds: m.seconds, bytes: m.bytes, fromUrl: true });
      return m;
    });
    r.post("/admin/api/media/check", async (req) => {
      const b = parse(z.object({ url: z.url({ protocol: /^https$/ }).max(2000) }), req.body);
      return ctx.media.check(b.url);
    });
    r.delete<{ Params: { id: string } }>("/admin/api/media/:id", async (req, reply) => {
      await ctx.media.remove(req.params.id);
      return ok(reply);
    });

    // ---- log
    r.get<{ Querystring: { before?: string; limit?: string } }>("/admin/api/events", async (req) => ({
      events: await ctx.log.list(Number(req.query.limit ?? 100), req.query.before ? Number(req.query.before) : undefined),
    }));
  });
}
