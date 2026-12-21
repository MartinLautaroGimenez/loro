import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.ts";
import { migrate } from "./db/migrate.ts";
import { createPool } from "./db/pool.ts";
import { Assistant } from "./alexa/assistant.ts";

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

// Preguntas libres: las claves solo vienen de variables de entorno; el resto se ajusta en el panel.
const aiKeys = { openai: process.env.OPENAI_API_KEY || undefined, gemini: process.env.GEMINI_API_KEY || undefined };
console.log(JSON.stringify({ kind: "ai", keys: { openai: !!aiKeys.openai, gemini: !!aiKeys.gemini } }));

const here = dirname(fileURLToPath(import.meta.url));
const { app } = buildApp({
  db,
  bridgeToken: required("BRIDGE_TOKEN"),
  skillId: required("ALEXA_SKILL_ID"),
  aiKeys,
  aiDefaults: Assistant.defaultsFromEnv(process.env),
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
