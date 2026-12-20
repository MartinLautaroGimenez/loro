/** Migraciones SQL en orden, con advisory lock para que dos instancias no migren a la vez. */
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tx, type Db } from "./pool.ts";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");
const LOCK_ID = 0x10f0;

export async function migrate(db: Db, log: (m: string) => void = () => {}): Promise<string[]> {
  const files = (await readdir(DIR)).filter((f) => f.endsWith(".sql")).sort();
  const applied: string[] = [];
  await tx(db, async (c) => {
    await c.query("SELECT pg_advisory_xact_lock($1)", [LOCK_ID]);
    await c.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const done = new Set((await c.query<{ version: string }>("SELECT version FROM schema_migrations")).rows.map((r) => r.version));
    for (const f of files) {
      if (done.has(f)) continue;
      await c.query(await readFile(join(DIR, f), "utf8"));
      await c.query("INSERT INTO schema_migrations (version) VALUES ($1)", [f]);
      applied.push(f);
      log(`migración aplicada: ${f}`);
    }
  });
  return applied;
}
