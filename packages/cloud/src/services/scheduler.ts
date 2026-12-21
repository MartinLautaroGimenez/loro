/**
 * Tareas con hora: Horarios (corren Flows) y anuncios guardados durante "no molestar".
 * Usa la base como cola (FOR UPDATE SKIP LOCKED): seguro con más de una instancia.
 */
import { z } from "zod";
import { tx, type Db } from "../db/pool.ts";
import type { EventLog } from "../eventlog.ts";
import type { FlowEngine } from "../flows/engine.ts";
import { RunVariables } from "../flows/engine.ts";
import { notFound } from "../http/errors.ts";
import { HHMM, nextRun } from "./clock.ts";
import type { Messages, Part } from "./messages.ts";

export const ScheduleInput = z.object({
  name: z.string().trim().min(1).max(60),
  flow: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/),
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  time: z.string().regex(HHMM, "hora en formato HH:MM"),
  variables: RunVariables.default({}),
  enabled: z.boolean().default(true),
}).strict();

/** Un anuncio guardado se reintenta hasta 2 horas después de su hora. */
const DEFERRED_GIVE_UP_MS = 2 * 3600_000;

export class Scheduler {
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private db: Db,
    private flows: FlowEngine,
    private messages: Messages,
    private log: EventLog,
    private everyMs = 15_000,
  ) {}

  // ---- horarios (CRUD)
  async list() {
    return (await this.db.query(`SELECT * FROM schedules ORDER BY time, name`)).rows;
  }

  async save(input: z.infer<typeof ScheduleInput>, id?: string) {
    await this.flows.getFlow(input.flow);
    const days = [...new Set(input.days)].sort();
    const next = input.enabled ? nextRun(days, input.time) : null;
    const vals = [input.name, input.flow, days, input.time, JSON.stringify(input.variables), input.enabled, next];
    const { rows } = id
      ? await this.db.query(
          `UPDATE schedules SET name=$1, flow_slug=$2, days=$3, time=$4, variables=$5, enabled=$6, next_run_at=$7, updated_at=now()
           WHERE id::text=$8 RETURNING *`,
          [...vals, id],
        )
      : await this.db.query(
          `INSERT INTO schedules (name, flow_slug, days, time, variables, enabled, next_run_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
          vals,
        );
    if (!rows[0]) throw notFound("El horario");
    return rows[0];
  }

  async remove(id: string) {
    const { rowCount } = await this.db.query(`DELETE FROM schedules WHERE id::text = $1`, [id]);
    if (!rowCount) throw notFound("El horario");
  }

  async runNow(id: string) {
    const { rows } = await this.db.query<{ name: string; flow_slug: string; variables: Record<string, unknown> }>(
      `SELECT * FROM schedules WHERE id::text = $1`, [id],
    );
    if (!rows[0]) throw notFound("El horario");
    return this.flows.startRun(rows[0].flow_slug, rows[0].variables as never, `horario:${rows[0].name}`);
  }

  // ---- bucle
  start(): void {
    this.timer = setInterval(() => void this.tick(), this.everyMs);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  async tick(now = new Date()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.runSchedules(now);
      await this.sendDeferred(now);
    } catch (e) {
      this.log.add("scheduler.failed", { message: (e as Error).message }, "error");
    } finally {
      this.busy = false;
    }
  }

  private async runSchedules(now: Date) {
    for (;;) {
      const done = await tx(this.db, async (c) => {
        const { rows } = await c.query<{ id: string; name: string; flow_slug: string; days: number[]; time: string; variables: Record<string, unknown> }>(
          `SELECT * FROM schedules WHERE enabled AND next_run_at <= $1 ORDER BY next_run_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
          [now],
        );
        const s = rows[0];
        if (!s) return true;
        let error: string | null = null;
        try {
          await this.flows.startRun(s.flow_slug, s.variables as never, `horario:${s.name}`);
        } catch (e) {
          error = (e as Error).message.slice(0, 200);
        }
        await c.query(
          `UPDATE schedules SET last_run_at = $2, last_error = $3, next_run_at = $4 WHERE id = $1`,
          [s.id, now, error, nextRun(s.days, s.time, now)],
        );
        this.log.add("schedule.fired", { name: s.name, flow: s.flow_slug, ...(error ? { error } : {}) }, error ? "warn" : "info");
        return false;
      });
      if (done) return;
    }
  }

  private async sendDeferred(now: Date) {
    const { rows } = await this.db.query<{ speaker_id: string; slug: string; ids: string[]; parts: Part[][]; first: Date }>(
      `SELECT d.speaker_id, s.slug, array_agg(d.id ORDER BY d.created_at) AS ids,
              array_agg(d.parts ORDER BY d.created_at) AS parts, min(d.deliver_at) AS first
         FROM deferred_messages d JOIN speakers s ON s.id = d.speaker_id
        WHERE d.sent_at IS NULL AND d.error IS NULL AND d.deliver_at <= $1
        GROUP BY d.speaker_id, s.slug`,
      [now],
    );
    for (const g of rows) {
      const parts = g.parts.flat();
      try {
        // Todo lo guardado de un Speaker sale junto, en orden.
        await this.messages.announce(g.slug, parts, { force: true });
        await this.db.query(`UPDATE deferred_messages SET sent_at = now() WHERE id = ANY($1)`, [g.ids]);
        this.log.add("quiet.delivered", { speaker: g.slug, count: g.ids.length });
      } catch (e) {
        const msg = (e as Error).message.slice(0, 200);
        if (now.getTime() - new Date(g.first).getTime() > DEFERRED_GIVE_UP_MS) {
          await this.db.query(`UPDATE deferred_messages SET error = $2 WHERE id = ANY($1)`, [g.ids, msg]);
          this.log.add("quiet.failed", { speaker: g.slug, count: g.ids.length, message: msg }, "error");
        }
        // Si no, se reintenta en el próximo ciclo.
      }
    }
  }
}
