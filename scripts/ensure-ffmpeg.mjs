// Asegura el binario de ffmpeg-static. npm 11 puede saltear los scripts de instalación
// de dependencias ("not yet covered by allowScripts"); acá corremos el instalador del
// propio paquete solo si el binario falta. No hace nada si ya está.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";

const require = createRequire(import.meta.url);
const bin = require("ffmpeg-static");
if (bin && existsSync(bin)) {
  console.log(`ffmpeg listo: ${bin}`);
} else {
  const dir = dirname(require.resolve("ffmpeg-static/package.json"));
  console.log("ffmpeg falta: corriendo el instalador de ffmpeg-static");
  execFileSync(process.execPath, [join(dir, "install.js")], { cwd: dir, stdio: "inherit" });
  if (!bin || !existsSync(bin)) { console.error("ffmpeg sigue sin estar"); process.exit(1); }
  console.log(`ffmpeg listo: ${bin}`);
}
