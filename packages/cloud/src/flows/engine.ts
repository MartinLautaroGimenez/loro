/**
 * Motor de Flows con estado en Postgres.
 *
 * - Cada ejecución (flow_runs) guarda cursor, variables y estado por nodo
 *   después de cada paso: si Railway reinicia, el worker retoma desde ahí
 *   (lease vencido => se vuelve a reclamar).
 * - Audio y Speech consecutivos del mismo Speaker se unen en un solo anuncio,
 *   así la skill se abre una sola vez.
 * - Question deja la ejecución en espera de AMAZON.YesIntent / NoIntent; si no
 *   llega respuesta antes del timeout sigue por "sin_respuesta".
 * - Máximo MAX_STEPS pasos por ejecución (además, la validación prohíbe ciclos).
 */
import { z } from "zod";
import type { Db } from "../db/pool.ts";
import { tx } from "../db/pool.ts";
import { BridgeError, type BridgeHub } from "../bridge.ts";
import type { EventLog } from "../eventlog.ts";
import { HttpError, notFound } from "../http/errors.ts";
import type { Messages, Part } from "../services/messages.ts";
import { triggerEndpoint, type Registry } from "../services/registry.ts";
import type { Answer } from "../alexa/skill.ts";
import { MAX_STEPS, references, validateFlow, type FlowNode, type Graph } from "./schema.ts";
import { render, type Vars } from "./template.ts";
import { safeFetch } from "./safefetch.ts";
import { soundbankUrl } from "@loro/protocol/sounds";
import { HaEntityId } from "@loro/protocol";
import { HomeAssistant, serviceFor } from "../services/homeassistant.ts";

export const RunVariables = z
  .record(z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,40}$/), z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]))
  .refine((v) => Object.keys(v).length <= 50, "máximo 50 variables");

export interface NodeState {
  status: "ok" | "sent" | "delivered" | "expired" | "waiting" | "error" | "skipped";
  at: string;
  error?: string;
  detail?: unknown;
}

export interface RunRow {
  id: string;
  flow_id: string;
  version: number;
  status: "queued" | "running" | "waiting" | "done" | "failed" | "cancelled";
  wait_kind: "timer" | "answer" | null;
  cursor: string | null;
  variables: Vars;
  node_states: Record<string, NodeState>;
  steps: number;
  wake_at: Date | null;
  error: string | null;
  created_at: Date;
  finished_at: Date | null;
}

const LEASE_SECONDS = 60;
const MAX_PARALLEL = 4;

export class FlowEngine {
  private graphs = new Map<string, Graph>();
  private timer?: NodeJS.Timeout;
  private active = 0;
  private polling = false;
  private stopped = true;
  private ha: HomeAssistant;

  constructor(
    private db: Db,
    private messages: Messages,
    private bridge: BridgeHub,
    private registry: Registry,
    private log: EventLog,
    private opts = { pollMs: 500 },
  ) {
    this.ha = new HomeAssistant(bridge);
  }

  // ------------------------------------------------------------ definición

  async listFlows() {
    const { rows } = await this.db.query(
      `SELECT f.id, f.slug, f.name, f.current_version, f.updated_at,
              (SELECT json_build_object('id', r.id, 'status', r.status, 'createdAt', r.created_at)
                 FROM flow_runs r WHERE r.flow_id = f.id ORDER BY r.created_at DESC LIMIT 1) AS last_run
       FROM flows f ORDER BY f.name`,
    );
    return rows;
  }

  async getFlow(slugOrId: string) {
    const { rows } = await this.db.query(
      `SELECT f.*, v.definition FROM flows f
       LEFT JOIN flow_versions v ON v.flow_id = f.id AND v.version = f.current_version
       WHERE f.slug = $1 OR f.id::text = $1`,
      [slugOrId],
    );
    if (!rows[0]) throw notFound(`El flow "${slugOrId}"`);
    return rows[0] as { id: string; slug: string; name: string; current_version: number; definition: unknown };
  }

  /** Valida (estructura + referencias existentes) y guarda como nueva versión. */
  async saveFlow(input: { slug: string; name: string; definition: unknown }, existingId?: string) {
    const graph = this.validate(input.definition);
    await this.checkReferences(graph);
    return tx(this.db, async (c) => {
      let id = existingId;
      if (!id) {
        try {
          id = (await c.query<{ id: string }>(`INSERT INTO flows (slug, name) VALUES ($1, $2) RETURNING id`, [input.slug, input.name]))
            .rows[0]!.id;
        } catch (e) {
          if ((e as { code?: string }).code === "23505") throw new HttpError(409, "conflict", "Ya existe un flow con ese slug");
          throw e;
        }
      }
      const { rows } = await c.query<{ current_version: number }>(
        `UPDATE flows SET current_version = current_version + 1, name = $2, updated_at = now() WHERE id = $1 RETURNING current_version`,
        [id, input.name],
      );
      if (!rows[0]) throw notFound("El flow");
      await c.query(`INSERT INTO flow_versions (flow_id, version, definition) VALUES ($1, $2, $3)`, [
        id, rows[0].current_version, JSON.stringify(graph.def),
      ]);
      return { id, version: rows[0].current_version };
    });
  }

  async deleteFlow(slugOrId: string) {
    const f = await this.getFlow(slugOrId);
    await this.db.query(`DELETE FROM flows WHERE id = $1`, [f.id]);
  }

  validate(definition: unknown): Graph {
    try {
      return validateFlow(definition);
    } catch (e) {
      if (e instanceof Error && "issues" in e) {
        throw new HttpError(422, "invalid-flow", e.message, { issues: (e as { issues: string[] }).issues });
      }
      throw e;
    }
  }

  private async checkReferences(g: Graph) {
    const { speakers, triggers } = references(g);
    const missing: string[] = [];
    for (const s of speakers) await this.registry.speaker(s).catch(() => missing.push(`speaker "${s}"`));
    for (const t of triggers) await this.registry.trigger(t).catch(() => missing.push(`trigger "${t}"`));
    if (missing.length) throw new HttpError(422, "invalid-flow", `No existen: ${missing.join(", ")}`, { issues: missing });
  }

  private async graph(flowId: string, version: number): Promise<Graph> {
    const key = `${flowId}:${version}`;
    let g = this.graphs.get(key);
    if (!g) {
      const { rows } = await this.db.query<{ definition: unknown }>(
        `SELECT definition FROM flow_versions WHERE flow_id = $1 AND version = $2`,
        [flowId, version],
      );
      if (!rows[0]) throw new Error("versión de flow inexistente");
      g = validateFlow(rows[0].definition);
      this.graphs.set(key, g);
    }
    return g;
  }

  // ------------------------------------------------------------ ejecuciones

  async startRun(slug: string, variables: Vars = {}, source = "api"): Promise<RunRow> {
    const f = await this.getFlow(slug);
    if (!f.current_version) throw new HttpError(409, "flow-empty", "El flow todavía no tiene una versión guardada");
    const g = await this.graph(f.id, f.current_version);
    const { rows } = await this.db.query<RunRow>(
      `INSERT INTO flow_runs (flow_id, version, status, cursor, variables, source) VALUES ($1, $2, 'queued', $3, $4, $5) RETURNING *`,
      [f.id, f.current_version, g.start, JSON.stringify(variables), source],
    );
    this.log.add("flow.queued", { flow: f.slug, runId: rows[0]!.id, source });
    this.kick();
    return rows[0]!;
  }

  async getRun(id: string) {
    const { rows } = await this.db.query(
      `SELECT r.*, f.slug AS flow_slug, f.name AS flow_name FROM flow_runs r JOIN flows f ON f.id = r.flow_id WHERE r.id::text = $1`,
      [id],
    );
    if (!rows[0]) throw notFound("La ejecución");
    return rows[0] as RunRow & { flow_slug: string; flow_name: string };
  }

  async listRuns(opts: { flow?: string; limit?: number } = {}) {
    const { rows } = await this.db.query(
      `SELECT r.id, r.status, r.error, r.steps, r.source, r.created_at, r.finished_at, f.slug AS flow_slug, f.name AS flow_name
       FROM flow_runs r JOIN flows f ON f.id = r.flow_id
       WHERE ($1::text IS NULL OR f.slug = $1) ORDER BY r.created_at DESC LIMIT $2`,
      [opts.flow ?? null, Math.min(opts.limit ?? 50, 200)],
    );
    return rows;
  }

  async cancelRun(id: string) {
    await this.db.query(
      `UPDATE flow_runs SET status = 'cancelled', finished_at = now(), updated_at = now()
       WHERE id::text = $1 AND status IN ('queued', 'waiting')`,
      [id],
    );
  }

  /** Respuesta de la skill a un nodo Question. Solo la primera cuenta. */
  async answer(runId: string, nodeId: string, answer: Answer): Promise<void> {
    const run = await this.getRun(runId).catch(() => undefined);
    if (!run || run.status !== "waiting" || run.wait_kind !== "answer" || run.cursor !== nodeId) return;
    const g = await this.graph(run.flow_id, run.version);
    const target = g.next.get(`${nodeId}:${answer}`) ?? null;
    const state: NodeState = { status: "ok", at: new Date().toISOString(), detail: { answer } };
    const { rowCount } = await this.db.query(
      `UPDATE flow_runs SET status = 'queued', wait_kind = NULL, wake_at = NULL, cursor = $3,
         node_states = node_states || jsonb_build_object($2::text, $4::jsonb), updated_at = now()
       WHERE id = $1 AND status = 'waiting' AND wait_kind = 'answer' AND cursor = $2`,
      [runId, nodeId, target, JSON.stringify(state)],
    );
    if (rowCount) {
      this.log.add("flow.answer", { runId, nodeId, answer });
      this.kick();
    }
  }

  /** La skill entregó mensajes que venían de Flows: marca esos nodos. */
  async noteDelivered(rows: Array<{ run_id: string | null; node_id: string | null; question: boolean }>, deviceId: string) {
    for (const r of rows) {
      if (!r.run_id || !r.node_id || r.question) continue;
      await this.patchNodeState(r.run_id, r.node_id, { status: "delivered", at: new Date().toISOString(), detail: { device: deviceId.slice(-8) } });
    }
  }

  private async patchNodeState(runId: string, nodeId: string, state: NodeState) {
    await this.db.query(
      `UPDATE flow_runs SET node_states = node_states || jsonb_build_object($2::text, $3::jsonb), updated_at = now() WHERE id = $1`,
      [runId, nodeId, JSON.stringify(state)],
    );
  }

  // ------------------------------------------------------------ worker

  start(): void {
    this.stopped = false;
    this.timer = setInterval(() => this.kick(), this.opts.pollMs);
    this.timer.unref();
    this.kick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    while (this.active > 0) await new Promise((r) => setTimeout(r, 20));
  }

  /** Busca trabajo ya (por ejemplo, al recibir POST /v1/flow). */
  kick(): void {
    if (this.stopped || this.polling) return;
    this.polling = true;
    void this.poll().finally(() => (this.polling = false));
  }

  private async poll(): Promise<void> {
    try {
      // Mensajes de Flows que vencieron sin que Alexa abriera la skill.
      for (const m of await this.messages.collectExpired()) {
        if (m.run_id && m.node_id && !m.question) {
          await this.patchNodeState(m.run_id, m.node_id, { status: "expired", at: new Date().toISOString() });
        }
      }
      while (!this.stopped && this.active < MAX_PARALLEL) {
        const run = await this.claim();
        if (!run) break;
        this.active++;
        void this.execute(run)
          .catch((e) => this.log.add("flow.crash", { runId: run.id, message: (e as Error).message }, "error"))
          .finally(() => {
            this.active--;
          });
      }
    } catch (e) {
      this.log.add("flow.poll-failed", { message: (e as Error).message }, "error");
    }
  }

  private async claim(): Promise<RunRow | undefined> {
    const { rows } = await this.db.query<RunRow>(
      `UPDATE flow_runs SET status = 'running', lease_until = now() + make_interval(secs => $1), updated_at = now()
       WHERE id = (
         SELECT id FROM flow_runs
         WHERE status = 'queued'
            OR (status = 'waiting' AND wake_at <= now())
            OR (status = 'running' AND lease_until < now())
         ORDER BY COALESCE(wake_at, created_at)
         LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING *`,
      [LEASE_SECONDS],
    );
    return rows[0];
  }

  private async save(run: RunRow, patch: Partial<Pick<RunRow, "status" | "wait_kind" | "wake_at" | "error">> = {}) {
    Object.assign(run, patch);
    const final = run.status === "done" || run.status === "failed";
    await this.db.query(
      `UPDATE flow_runs SET status = $2, wait_kind = $3, wake_at = $4, cursor = $5, variables = $6, node_states = $7,
         steps = $8, error = $9, lease_until = CASE WHEN $2 = 'running' THEN now() + make_interval(secs => $10) ELSE NULL END,
         finished_at = CASE WHEN $11 THEN now() ELSE finished_at END, updated_at = now()
       WHERE id = $1`,
      [run.id, run.status, run.wait_kind, run.wake_at, run.cursor, JSON.stringify(run.variables),
        JSON.stringify(run.node_states), run.steps, run.error, LEASE_SECONDS, final],
    );
  }

  private async globals(): Promise<Vars> {
    const { rows } = await this.db.query<{ key: string; value: unknown }>(`SELECT key, value FROM variables`);
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }

  private async execute(run: RunRow): Promise<void> {
    const g = await this.graph(run.flow_id, run.version);
    const now = () => new Date().toISOString();
    const set = (id: string, s: Omit<NodeState, "at">) => (run.node_states[id] = { ...s, at: now() });
    const follow = (id: string, handle = "next") => g.next.get(`${id}:${handle}`) ?? null;

    // Reanudación tras una espera.
    if (run.wait_kind === "timer") {
      run.wait_kind = null;
    } else if (run.wait_kind === "answer" && run.cursor) {
      set(run.cursor, { status: "ok", detail: { answer: "sin_respuesta" } });
      run.cursor = follow(run.cursor, "sin_respuesta");
      run.wait_kind = null;
      this.log.add("flow.answer", { runId: run.id, answer: "sin_respuesta" });
    }
    run.wake_at = null;

    while (run.cursor) {
      if (this.stopped) return; // el lease vence y otro proceso retoma
      if (run.steps >= MAX_STEPS) {
        await this.save(run, { status: "failed", error: `se superó el máximo de ${MAX_STEPS} pasos` });
        return;
      }
      const node = g.nodes.get(run.cursor)!;
      run.steps++;
      try {
        const result = await this.step(run, g, node, set, follow);
        if (result === "wait") return;
      } catch (e) {
        const msg = e instanceof BridgeError ? `${e.code}: ${e.message}` : (e as Error).message;
        set(node.id, { status: "error", error: msg });
        this.log.add("flow.failed", { runId: run.id, node: node.id, message: msg }, "error");
        await this.save(run, { status: "failed", error: `Nodo ${node.id}: ${msg}` });
        return;
      }
      await this.save(run);
    }
    await this.save(run, { status: "done" });
    this.log.add("flow.done", { runId: run.id, steps: run.steps });
  }

  /** Ejecuta un nodo. Devuelve "wait" si la ejecución quedó en espera (ya guardada). */
  private async step(
    run: RunRow,
    g: Graph,
    node: FlowNode,
    set: (id: string, s: Omit<NodeState, "at">) => void,
    follow: (id: string, handle?: string) => string | null,
  ): Promise<"wait" | void> {
    const vars = run.variables;
    switch (node.type) {
      case "start":
        set(node.id, { status: "ok" });
        run.cursor = follow(node.id);
        return;

      case "speech":
      case "audio": {
        const globals = await this.globals();
        const speaker = node.data.speaker;
        const parts: Part[] = [];
        const ids: string[] = [];
        let cur: FlowNode | undefined = node;
        while (cur && (cur.type === "speech" || cur.type === "audio") && cur.data.speaker === speaker) {
          parts.push(cur.type === "speech" ? { text: render(cur.data.text, vars, globals), voice: cur.data.voice } : { audioUrl: cur.data.sound ? soundbankUrl(cur.data.sound) : cur.data.url! });
          ids.push(cur.id);
          const nxt = follow(cur.id);
          cur = nxt ? g.nodes.get(nxt) : undefined;
        }
        const r = await this.messages.announce(speaker, parts, { runId: run.id, nodeId: ids[ids.length - 1] });
        for (const id of ids) set(id, { status: "sent", detail: { messageId: r.id || null, merged: ids.length, ...(r.quiet ? { quiet: r.quiet } : {}) } });
        run.cursor = follow(ids[ids.length - 1]!);
        return;
      }

      case "routine_trigger": {
        const t = await this.registry.trigger(node.data.trigger);
        await this.bridge.activate(triggerEndpoint(t.slug), 10_000);
        set(node.id, { status: "ok" });
        run.cursor = follow(node.id);
        return;
      }

      case "wait":
        set(node.id, { status: "ok", detail: { seconds: node.data.seconds } });
        run.cursor = follow(node.id);
        if (!run.cursor) return;
        await this.save(run, { status: "waiting", wait_kind: "timer", wake_at: new Date(Date.now() + node.data.seconds * 1000) });
        return "wait";

      case "set_variable": {
        const value = render(node.data.value, vars, await this.globals());
        if (node.data.scope === "global") {
          await this.db.query(
            `INSERT INTO variables (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()`,
            [node.data.name, JSON.stringify(value)],
          );
        } else vars[node.data.name] = value;
        set(node.id, { status: "ok", detail: { [node.data.name]: value } });
        run.cursor = follow(node.id);
        return;
      }

      case "question": {
        const text = render(node.data.text, vars, await this.globals());
        await this.messages.announce(node.data.speaker, [{ text, voice: node.data.voice }], {
          question: true, runId: run.id, nodeId: node.id,
        });
        set(node.id, { status: "waiting" });
        await this.save(run, { status: "waiting", wait_kind: "answer", wake_at: new Date(Date.now() + node.data.timeoutSeconds * 1000) });
        return "wait";
      }

      case "condition": {
        const globals = await this.globals();
        const l = render(node.data.left, vars, globals);
        const r = render(node.data.right, vars, globals);
        const num = (s: string) => (s.trim() === "" ? NaN : Number(s));
        const ok = {
          eq: () => l === r,
          neq: () => l !== r,
          contains: () => l.includes(r),
          gt: () => num(l) > num(r),
          lt: () => num(l) < num(r),
          empty: () => l.trim() === "",
          not_empty: () => l.trim() !== "",
        }[node.data.op]();
        set(node.id, { status: "ok", detail: { result: ok } });
        run.cursor = follow(node.id, ok ? "true" : "false");
        return;
      }

      case "ha_call":
      case "ha_state": {
        const globals = await this.globals();
        const d = node.data;
        try {
          const entity = render(d.entity, vars, globals).trim();
          if (!HaEntityId.safeParse(entity).success) throw new Error(`"${entity}" no es una entidad de Home Assistant (dominio.nombre)`);
          if (node.type === "ha_state") {
            const st = await this.ha.state(entity);
            vars[node.data.saveAs] = { state: st.state, name: st.name ?? entity, attributes: st.attributes ?? {} };
            set(node.id, { status: "ok", detail: { entity, state: st.state } });
          } else {
            const domain = entity.split(".")[0]!;
            const service = node.data.service || serviceFor(domain);
            let extra: Record<string, unknown> = {};
            if (node.data.data?.trim()) {
              const raw = render(node.data.data, vars, globals);
              try { extra = JSON.parse(raw); } catch { throw new Error("los datos extra no son JSON válido"); }
              if (!extra || typeof extra !== "object" || Array.isArray(extra)) throw new Error("los datos extra tienen que ser un objeto JSON");
            }
            const r = await this.ha.call(domain, service, { ...extra, entity_id: entity });
            set(node.id, { status: "ok", detail: { entity, service: `${domain}.${service}`, changed: r.changed } });
          }
          run.cursor = follow(node.id, "ok");
        } catch (e) {
          const nxt = follow(node.id, "error");
          if (!nxt) throw e;
          set(node.id, { status: "error", error: (e as Error).message });
          if (node.type === "ha_state") vars[node.data.saveAs] = { state: "", error: (e as Error).message };
          run.cursor = nxt;
        }
        return;
      }

      case "web_request": {
        const globals = await this.globals();
        const d = node.data;
        const headers = Object.fromEntries(Object.entries(d.headers).map(([k, v]) => [k, render(v, vars, globals)]));
        try {
          const res = await safeFetch(render(d.url, vars, globals), {
            method: d.method,
            headers,
            body: d.body !== undefined ? render(d.body, vars, globals) : undefined,
            timeoutMs: d.timeoutSeconds * 1000,
          });
          if (d.saveAs) vars[d.saveAs] = { status: res.status, body: res.body };
          const okStatus = res.status >= 200 && res.status < 300;
          set(node.id, { status: okStatus ? "ok" : "error", detail: { status: res.status }, ...(okStatus ? {} : { error: `HTTP ${res.status}` }) });
          const nxt = follow(node.id, okStatus ? "ok" : "error");
          if (!okStatus && !nxt) throw new Error(`HTTP ${res.status} y la salida "error" no está conectada`);
          run.cursor = nxt;
        } catch (e) {
          const nxt = follow(node.id, "error");
          if (!nxt) throw e;
          set(node.id, { status: "error", error: (e as Error).message });
          if (d.saveAs) vars[d.saveAs] = { status: 0, error: (e as Error).message };
          run.cursor = nxt;
        }
        return;
      }
    }
  }
}
