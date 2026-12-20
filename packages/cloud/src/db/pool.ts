import pg from "pg";

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

/** Pool de Postgres. `schema` aísla los tests (cada archivo usa el suyo). */
export function createPool(url: string, schema?: string): Db {
  return new pg.Pool({
    connectionString: url,
    max: Number(process.env.DB_POOL_MAX ?? 5),
    options: schema ? `-c search_path=${schema}` : undefined,
  });
}

export async function tx<T>(db: Db, fn: (c: Tx) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
