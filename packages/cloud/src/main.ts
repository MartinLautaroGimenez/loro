import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.ts";
import { migrate } from "./db/migrate.ts";
import { createPool } from "./db/pool.ts";
import { createGemini } from "./alexa/gemini.ts";

function required(name: string, min = 16): string {
  const v = process.env[name];
  if (!v || v.length < min) {
    console.error(`Falta la variable ${name} (mínimo ${min} caracteres).`);
    process.exit(1);
  }
  return v;
}

const db = createPool(required("DATABASE_URL", 10));
await migrate(db, (m) => console.log(JSON.stringify({ kind: "migrate", message: m })));

if (!process.env.ADMIN_PASSWORD_HASH) console.warn(JSON.stringify({ kind: "warn", message: "ADMIN_PASSWORD_HASH no está configurado: el panel no permite iniciar sesión" }));

const gemini = process.env.GEMINI_API_KEY
  ? createGemini({
      apiKey: process.env.GEMINI_API_KEY,
      model: process.env.GEMINI_MODEL || undefined,
      thinkingLevel: process.env.GEMINI_THINKING_LEVEL || undefined,
      search: process.env.GEMINI_SEARCH !== "off",
      timeoutMs: process.env.GEMINI_TIMEOUT_MS ? Number(process.env.GEMINI_TIMEOUT_MS) : undefined,
    })
  : undefined;
console.log(JSON.stringify({ kind: "gemini", enabled: !!gemini, model: gemini ? process.env.GEMINI_MODEL || "gemini-helium" : null, search: !!gemini && process.env.GEMINI_SEARCH !== "off" }));

const here = dirname(fileURLToPath(import.meta.url));
const { app } = buildApp({
  db,
  bridgeToken: required("BRIDGE_TOKEN"),
  skillId: required("ALEXA_SKILL_ID"),
  gemini,
  adminPasswordHash: process.env.ADMIN_PASSWORD_HASH,
  panelDir: process.env.PANEL_DIR ?? resolve(here, "../../panel/dist"),
  secureCookies: process.env.INSECURE_COOKIES !== "1",
});

const port = Number(process.env.PORT ?? 3000);
try {
  await app.listen({ port, host: process.env.HOST ?? "::" });
} catch (e) {
  // Sin IPv6 en el host: escuchar solo en IPv4.
  if ((e as NodeJS.ErrnoException).code !== "EAFNOSUPPORT" || process.env.HOST) throw e;
  await app.listen({ port, host: "0.0.0.0" });
}
console.log(JSON.stringify({ kind: "listening", port }));

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => void app.close().then(() => db.end()).then(() => process.exit(0)));
}
