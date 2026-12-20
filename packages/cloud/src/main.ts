import { buildApp } from "./app.ts";

function required(name: string): string {
  const v = process.env[name];
  if (!v || v.length < 16) {
    console.error(`Falta la variable ${name} (mínimo 16 caracteres).`);
    process.exit(1);
  }
  return v;
}

const { app } = buildApp({
  apiToken: required("API_TOKEN"),
  bridgeToken: required("BRIDGE_TOKEN"),
  skillId: required("ALEXA_SKILL_ID"),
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
  process.on(sig, () => void app.close().then(() => process.exit(0)));
}
