/**
 * Idempotency-Key para los POST de /v1:
 *  - misma clave y mismo cuerpo: devuelve la respuesta guardada (Idempotent-Replayed: true);
 *  - misma clave y otro cuerpo: 422;
 *  - el primero todavía en curso: 409;
 *  - respuestas 5xx no se guardan (el cliente puede reintentar con la misma clave).
 * Las claves se borran a las 24 h.
 */
import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Db } from "../db/pool.ts";
import { HttpError } from "./errors.ts";

export async function idempotent(
  db: Db,
  req: FastifyRequest,
  reply: FastifyReply,
  tokenId: string,
  run: () => Promise<{ status: number; body: unknown }>,
): Promise<FastifyReply> {
  const key = req.headers["idempotency-key"];
  if (key === undefined) {
    const r = await run();
    return reply.code(r.status).send(r.body);
  }
  if (typeof key !== "string" || !/^[\x21-\x7e]{1,128}$/.test(key)) {
    throw new HttpError(400, "bad-idempotency-key", "Idempotency-Key: 1 a 128 caracteres ASCII visibles");
  }
  const raw = (req as FastifyRequest & { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0);
  const hash = createHash("sha256").update(`${req.method} ${req.url.split("?")[0]}\n`).update(raw).digest("hex");

  const ins = await db.query(
    `INSERT INTO idempotency_keys (token_id, key, request_hash) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING 1`,
    [tokenId, key, hash],
  );
  if (!ins.rowCount) {
    const { rows } = await db.query<{ request_hash: string; status: number | null; response: unknown }>(
      `SELECT request_hash, status, response FROM idempotency_keys WHERE token_id = $1 AND key = $2`,
      [tokenId, key],
    );
    const prev = rows[0];
    if (!prev) throw new HttpError(409, "idempotency-retry", "Reintentá el pedido");
    if (prev.request_hash !== hash) {
      throw new HttpError(422, "idempotency-mismatch", "Esa Idempotency-Key ya se usó con otro cuerpo");
    }
    if (prev.status === null) throw new HttpError(409, "idempotency-in-progress", "El pedido original todavía se está procesando");
    return reply.code(prev.status).header("idempotent-replayed", "true").send(prev.response);
  }

  try {
    const r = await run();
    if (r.status >= 500) {
      await db.query(`DELETE FROM idempotency_keys WHERE token_id = $1 AND key = $2`, [tokenId, key]);
    } else {
      await db.query(`UPDATE idempotency_keys SET status = $3, response = $4 WHERE token_id = $1 AND key = $2`, [
        tokenId, key, r.status, JSON.stringify(r.body),
      ]);
    }
    return reply.code(r.status).send(r.body);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500 || !(e instanceof HttpError)) {
      await db.query(`DELETE FROM idempotency_keys WHERE token_id = $1 AND key = $2`, [tokenId, key]);
    } else {
      await db.query(`UPDATE idempotency_keys SET status = $3, response = $4 WHERE token_id = $1 AND key = $2`, [
        tokenId, key, e.status, JSON.stringify({ error: e.code, message: e.message, ...e.extra }),
      ]);
    }
    throw e;
  }
}
