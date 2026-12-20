/** Genera una CA y certificados de prueba con openssl (solo para tests). */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TestPki {
  caPem: string;
  leafPem: string;
  leafKeyPem: string;
  noSanPem: string;
  noSanKeyPem: string;
}

export function makePki(): TestPki {
  const d = mkdtempSync(join(tmpdir(), "loro-pki-"));
  const ssl = (...args: string[]) => execFileSync("openssl", args, { cwd: d, stdio: "pipe" });
  ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2",
    "-subj", "/CN=Loro Test Root", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign");
  const leaf = (name: string, san?: string) => {
    ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${name}.key`, "-out", `${name}.csr`, "-subj", `/CN=${name}`);
    const ext = join(d, `${name}.ext`);
    writeFileSync(ext, san ? `subjectAltName=${san}\n` : "basicConstraints=CA:FALSE\n");
    ssl("x509", "-req", "-in", `${name}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
      "-out", `${name}.pem`, "-days", "1", "-extfile", ext);
  };
  leaf("leaf", "DNS:echo-api.amazon.com");
  leaf("nosan");
  const r = (f: string) => readFileSync(join(d, f), "utf8");
  return {
    caPem: r("ca.pem"),
    leafPem: r("leaf.pem") + r("ca.pem"),
    leafKeyPem: r("leaf.key"),
    noSanPem: r("nosan.pem") + r("ca.pem"),
    noSanKeyPem: r("nosan.key"),
  };
}
