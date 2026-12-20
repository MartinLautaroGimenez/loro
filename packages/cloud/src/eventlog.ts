/** Log de eventos: consola (JSON, sin secretos) + tabla event_log para el panel. */
import type { Db } from "./db/pool.ts";

export type Level = "info" | "warn" | "error";

export class EventLog {
  constructor(private db?: Db, private quiet = false) {}

  add(kind: string, data: Record<string, unknown> = {}, level: Level = "info"): void {
    if (!this.quiet) console.log(JSON.stringify({ at: new Date().toISOString(), level, kind, ...data }));
    this.db?.query("INSERT INTO event_log (level, kind, data) VALUES ($1, $2, $3)", [level, kind, data]).catch((e) => {
      if (!this.quiet) console.error(JSON.stringify({ kind: "eventlog.failed", message: (e as Error).message }));
    });
  }

  async list(limit = 100, before?: number) {
    if (!this.db) return [];
    const { rows } = await this.db.query(
      `SELECT id, at, level, kind, data FROM event_log WHERE ($2::bigint IS NULL OR id < $2) ORDER BY id DESC LIMIT $1`,
      [Math.min(limit, 500), before ?? null],
    );
    return rows;
  }
}
