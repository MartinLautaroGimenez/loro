/** Uso: npm run -w @loro/cloud hash-password  (pide la contraseña por stdin, no por argumento) */
import { createInterface } from "node:readline/promises";
import { hashPassword } from "./auth/admin.ts";

const rl = createInterface({ input: process.stdin, output: process.stderr });
const pw = await rl.question("Contraseña del panel (mín. 12 caracteres): ");
rl.close();
if (pw.length < 12) {
  console.error("Muy corta.");
  process.exit(1);
}
console.log(await hashPassword(pw));
