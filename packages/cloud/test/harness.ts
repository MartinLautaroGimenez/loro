/** Arranca loro-cloud real contra Postgres (esquema aislado) + un loro-casa simulado. */
import { X509Certificate, sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import pg from "pg";
import type { EndpointSpec } from "@loro/protocol";
import { CloudLink } from "../../casa/src/link.ts";
import { buildApp } from "../src/app.ts";
import { hashPassword } from "../src/auth/admin.ts";
import { createToken } from "../src/auth/tokens.ts";
import { migrate } from "../src/db/migrate.ts";
import { createPool, type Db } from "../src/db/pool.ts";
import { makePki, type TestPki } from "./certs.ts";
import type { Asker } from "../src/alexa/gemini.ts";
import type { HaRequestMsg } from "@loro/protocol";

export const DB_URL = process.env.TEST_DATABASE_URL ?? "postgres://loro:loro@127.0.0.1:5432/loro_test";
export const SKILL = "amzn1.ask.skill.test-0000";
export const BRIDGE = "bridge-token-de-prueba-123456";
export const PASSWORD = "contraseña-de-prueba-123";

let pki: TestPki | undefined;
let pwHash: string | undefined;

export async function freshDb(schema: string): Promise<Db> {
  const admin = new pg.Client({ connectionString: DB_URL });
  await admin.connect();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE; CREATE SCHEMA ${schema}`);
  await admin.end();
  const db = createPool(DB_URL, schema);
  await migrate(db);
  return db;
}

export const until = async (cond: () => boolean | Promise<boolean>, ms = 4000) => {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("timeout esperando condición");
    await new Promise((r) => setTimeout(r, 15));
  }
};

export interface Env {
  base: string;
  db: Db;
  app: Awaited<ReturnType<typeof buildApp>>["app"];
  ctx: Awaited<ReturnType<typeof buildApp>>["ctx"];
  wss: Awaited<ReturnType<typeof buildApp>>["wss"];
  link: CloudLink;
  activations: string[];
  specs: () => EndpointSpec[];
  admin: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>;
  api: (token: string, method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; json: any; headers: Headers }>;
  token: (scopes: string[], name?: string) => Promise<string>;
  launch: (deviceId: string) => Promise<any>;
  alexa: (request: Record<string, unknown>, deviceId: string, session?: Record<string, unknown>) => Promise<any>;
  close: () => Promise<void>;
}

export async function startEnv(
  schema: string,
  opts: { activate?: (id: string) => Promise<number>; connect?: boolean; ackTimeoutMs?: number; rate?: { perTokenPerMin: number; burst: number }; gemini?: Asker; ha?: { handle(msg: HaRequestMsg): Promise<unknown> } } = {},
): Promise<Env> {
  pki ??= makePki();
  pwHash ??= await hashPassword(PASSWORD);
  const db = await freshDb(schema);
  const { app, ctx, wss } = buildApp({
    db, bridgeToken: BRIDGE, skillId: SKILL, adminPasswordHash: pwHash, secureCookies: false, quietLog: true,
    verify: { fetchCert: async () => pki!.leafPem, trustedRoots: [new X509Certificate(pki!.caPem)] },
    bridgeOpts: { heartbeatMs: 300, ackTimeoutMs: opts.ackTimeoutMs ?? 1500 },
    flowPollMs: 50,
    rate: opts.rate,
    gemini: opts.gemini,
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  const activations: string[] = [];
  let current: EndpointSpec[] = [];
  const link = new CloudLink({
    url: base.replace("http", "ws") + "/bridge",
    token: BRIDGE,
    endpoints: () => current.map((s) => s.id),
    activator: { activate: opts.activate ?? (async (id) => { activations.push(id); return Date.now(); }) },
    sync: async (specs) => { current = specs; return specs.map((s) => s.id); },
    isCommissioned: () => true,
    ha: opts.ha,
    minBackoffMs: 30, maxBackoffMs: 100, log: () => {},
  });
  if (opts.connect !== false) {
    link.start();
    await until(() => ctx.bridge.status().connected);
  }

  let cookie = "";
  const admin = async (method: string, path: string, body?: unknown) => {
    if (!cookie) {
      const r = await fetch(base + "/admin/login", {
        method: "POST", headers: { "content-type": "application/json", "x-loro-csrf": "1" }, body: JSON.stringify({ password: PASSWORD }),
      });
      cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]!;
    }
    const r = await fetch(base + path, {
      method,
      headers: { cookie, "x-loro-csrf": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };

  const api = async (token: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, json: await r.json().catch(() => null), headers: r.headers };
  };

  const alexa = async (request: Record<string, unknown>, deviceId: string, session?: Record<string, unknown>) => {
    const raw = Buffer.from(JSON.stringify({
      version: "1.0",
      session: session ? { new: false, attributes: session, application: { applicationId: SKILL } } : undefined,
      context: { System: { application: { applicationId: SKILL }, device: { deviceId } } },
      request: { requestId: "r", timestamp: new Date().toISOString(), locale: "es-US", ...request },
    }));
    const r = await fetch(base + "/alexa", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        signaturecertchainurl: "https://s3.amazonaws.com/echo.api/echo-api-cert.pem",
        "signature-256": sign("sha256", raw, pki!.leafKeyPem).toString("base64"),
      },
      body: raw,
    });
    return r.json();
  };

  return {
    base, db, app, ctx, wss, link, activations, specs: () => current, admin, api,
    token: async (scopes, name = "test") => (await createToken(db, name, scopes)).token,
    launch: (deviceId) => alexa({ type: "LaunchRequest" }, deviceId),
    alexa,
    close: async () => {
      link.stop();
      await app.close();
      await db.end();
    },
  };
}

export const ssmlOf = (r: any): string => r?.response?.outputSpeech?.ssml ?? "";
