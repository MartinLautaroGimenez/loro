/**
 * Tokens de API: "loro_" + 32 bytes aleatorios en base64url. Se guarda solo el
 * SHA-256; el texto plano se muestra una única vez al crearlo.
 *
 * Permisos (scopes):
 *   "*"                 todo
 *   "read"              GET /v1/devices, /v1/flows, /v1/runs
 *   "announce:<slug>"   POST /v1/announce para ese speaker ("announce:*" = todos)
 *   "trigger:<slug>"    POST /v1/trigger
 *   "flow:<slug>"       POST /v1/flow y ver sus ejecuciones
 */
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { Db } from "../db/pool.ts";

export const Scope = z
  .string()
  .regex(/^(\*|read|(announce|trigger|flow):(\*|[a-z0-9][a-z0-9-]{1,40}))$/, "permiso inválido");

export interface TokenRow {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

export const hashToken = (t: string) => createHash("sha256").update(t).digest();

export async function createToken(db: Db, name: string, scopes: string[]) {
  const plain = `loro_${randomBytes(32).toString("base64url")}`;
  const { rows } = await db.query<TokenRow>(
    `INSERT INTO api_tokens (name, token_hash, prefix, scopes) VALUES ($1, $2, $3, $4)
     RETURNING id, name, prefix, scopes, created_at, last_used_at, revoked_at`,
    [name, hashToken(plain), plain.slice(0, 10), scopes],
  );
  return { token: plain, row: rows[0]! };
}

export async function findToken(db: Db, plain: string): Promise<TokenRow | undefined> {
  const { rows } = await db.query<TokenRow>(
    `UPDATE api_tokens SET last_used_at = now()
     WHERE token_hash = $1 AND revoked_at IS NULL
     RETURNING id, name, prefix, scopes, created_at, last_used_at, revoked_at`,
    [hashToken(plain)],
  );
  return rows[0];
}

export function allows(scopes: string[], needed: string): boolean {
  if (scopes.includes("*") || scopes.includes(needed)) return true;
  const [kind] = needed.split(":");
  return needed.includes(":") && scopes.includes(`${kind}:*`);
}
