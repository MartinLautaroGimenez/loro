import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildApp } from "./app.ts";
import { migrate } from "./db/migrate.ts";
import { createPool } from "./db/pool.ts";
import { createGemini } from "./alexa/gemini.ts";
import { createOpenAI } from "./alexa/openai.ts";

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

// Preguntas libres: OpenAI si hay OPENAI_API_KEY; si no, Gemini si hay GEMINI_API_KEY.
const env = process.env;
const gemini = env.OPENAI_API_KEY
  ? createOpenAI({
      apiKey: env.OPENAI_API_KEY,
      model: env.OPENAI_MODEL || undefined,
      effort: env.OPENAI_REASONING_EFFORT || undefined,
      search: env.OPENAI_SEARCH !== "off",
      timeoutMs: env.AI_TIMEOUT_MS ? Number(env.AI_TIMEOUT_MS) : undefined,
    })
  : env.GEMINI_API_KEY
    ? createGemini({
        apiKey: env.GEMINI_API_KEY,
        model: env.GEMINI_MODEL || undefined,
        thinkingLevel: env.GEMINI_THINKING_LEVEL || undefined,
        search: env.GEMINI_SEARCH !== "off",
        timeoutMs: (env.AI_TIMEOUT_MS || env.GEMINI_TIMEOUT_MS) ? Number(env.AI_TIMEOUT_MS || env.GEMINI_TIMEOUT_MS) : undefined,
      })
    : undefined;
console.log(JSON.stringify({
  kind: "ai",
  provider: env.OPENAI_API_KEY ? "openai" : env.GEMINI_API_KEY ? "gemini" : null,
  model: env.OPENAI_API_KEY ? env.OPENAI_MODEL || "gpt-6-luna" : env.GEMINI_API_KEY ? env.GEMINI_MODEL || "gemini-helium" : null,
}));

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
