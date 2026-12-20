/**
 * Login del panel: una sola contraseña (hash scrypt en ADMIN_PASSWORD_HASH).
 * Sesión: cookie HttpOnly + Secure + SameSite=Strict con 32 bytes aleatorios;
 * en la base se guarda solo su SHA-256.
 */
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";
import type { Db } from "../db/pool.ts";

const scrypt = (pw: string, salt: Buffer, len: number, opts: ScryptOptions) =>
  new Promise<Buffer>((res, rej) => scryptCb(pw, salt, len, opts, (e, k) => (e ? rej(e) : res(k))));

const N = 16384, R = 8, P = 1, LEN = 32;
export const SESSION_COOKIE = "loro_session";
export const SESSION_DAYS = 7;

/** Formato: scrypt$N$r$p$saltB64$hashB64 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, LEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, hashB64] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hashB64, "base64");
  const key = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024,
  });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

const sha = (s: string) => createHash("sha256").update(s).digest();

export async function createSession(db: Db): Promise<string> {
  const id = randomBytes(32).toString("base64url");
  await db.query(
    `INSERT INTO admin_sessions (id_hash, expires_at) VALUES ($1, now() + make_interval(days => $2))`,
    [sha(id), SESSION_DAYS],
  );
  return id;
}

export async function validSession(db: Db, id: string | undefined): Promise<boolean> {
  if (!id) return false;
  const { rowCount } = await db.query(`SELECT 1 FROM admin_sessions WHERE id_hash = $1 AND expires_at > now()`, [sha(id)]);
  return (rowCount ?? 0) > 0;
}

export async function deleteSession(db: Db, id: string | undefined): Promise<void> {
  if (id) await db.query(`DELETE FROM admin_sessions WHERE id_hash = $1`, [sha(id)]);
}
