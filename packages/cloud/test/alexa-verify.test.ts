import { X509Certificate, sign } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { AlexaVerifyError, createAlexaVerifier, validateCertChainUrl } from "../src/alexa/verify.ts";
import { makePki, type TestPki } from "./certs.ts";

const SKILL = "amzn1.ask.skill.test-0000";
const URL_OK = "https://s3.amazonaws.com/echo.api/echo-api-cert.pem";
let pki: TestPki;
beforeAll(() => { pki = makePki(); });

function body(opts: { ts?: string; skill?: string } = {}) {
  return Buffer.from(JSON.stringify({
    version: "1.0",
    context: { System: { application: { applicationId: opts.skill ?? SKILL }, device: { deviceId: "amzn1.ask.device.X" } } },
    request: { type: "LaunchRequest", requestId: "r1", timestamp: opts.ts ?? new Date().toISOString(), locale: "es-US" },
  }));
}
const sig = (b: Buffer, key: string) => sign("sha256", b, key).toString("base64");

function verifier(pem = () => pki.leafPem) {
  return createAlexaVerifier({ skillId: SKILL, fetchCert: async () => pem(), trustedRoots: [new X509Certificate(pki.caPem)] });
}
async function reason(p: Promise<unknown>) {
  try { await p; return "ok"; } catch (e) { return e instanceof AlexaVerifyError ? e.reason : String(e); }
}

describe("validateCertChainUrl (ejemplos de la documentación de Amazon)", () => {
  it.each([
    "https://s3.amazonaws.com/echo.api/echo-api-cert.pem",
    "https://s3.amazonaws.com:443/echo.api/echo-api-cert.pem",
    "https://s3.amazonaws.com/echo.api/../echo.api/echo-api-cert.pem",
    "HTTPS://S3.AMAZONAWS.COM/echo.api/echo-api-cert.pem",
    "https://s3.amazonaws.com//echo.api//echo-api-cert.pem",
  ])("acepta %s", (u) => expect(validateCertChainUrl(u)).toBe(URL_OK));

  it.each([
    ["http://s3.amazonaws.com/echo.api/echo-api-cert.pem", "cert-url-protocol"],
    ["https://notamazon.com/echo.api/echo-api-cert.pem", "cert-url-host"],
    ["https://s3.amazonaws.com/EcHo.aPi/echo-api-cert.pem", "cert-url-path"],
    ["https://s3.amazonaws.com/invalid.path/echo-api-cert.pem", "cert-url-path"],
    ["https://s3.amazonaws.com:563/echo.api/echo-api-cert.pem", "cert-url-port"],
    ["https://s3.amazonaws.com/echo.api/../evil/cert.pem", "cert-url-path"],
  ])("rechaza %s", (u, r) => expect(() => validateCertChainUrl(u)).toThrow(r));
});

describe("verificación de firma", () => {
  const headers = (b: Buffer, key = pki.leafKeyPem) => ({ signaturecertchainurl: URL_OK, "signature-256": sig(b, key) });

  it("acepta un pedido bien firmado", async () => {
    const b = body();
    const env = await verifier()(headers(b), b);
    expect(env.request?.type).toBe("LaunchRequest");
  });
  it("rechaza si el cuerpo fue modificado", async () => {
    const b = body();
    const h = headers(b);
    const tampered = Buffer.from(b.toString().replace("LaunchRequest", "IntentRequest"));
    expect(await reason(verifier()(h, tampered))).toBe("bad-signature");
  });
  it("rechaza sin Signature-256", async () => {
    expect(await reason(verifier()({ signaturecertchainurl: URL_OK, signature: "x" }, body()))).toBe("missing-signature-256");
  });
  it("rechaza timestamps fuera de 150 segundos", async () => {
    const b = body({ ts: new Date(Date.now() - 151_000).toISOString() });
    expect(await reason(verifier()(headers(b), b))).toBe("stale-timestamp");
    const ok = body({ ts: new Date(Date.now() - 140_000).toISOString() });
    expect(await reason(verifier()(headers(ok), ok))).toBe("ok");
  });
  it("rechaza otro skill ID", async () => {
    const b = body({ skill: "amzn1.ask.skill.otra" });
    expect(await reason(verifier()(headers(b), b))).toBe("wrong-skill-id");
  });
  it("rechaza un certificado sin echo-api.amazon.com en el SAN", async () => {
    const b = body();
    expect(await reason(verifier(() => pki.noSanPem)(headers(b, pki.noSanKeyPem), b))).toBe("cert-san");
  });
  it("rechaza una cadena que no llega a una raíz confiable", async () => {
    const b = body();
    const v = createAlexaVerifier({ skillId: SKILL, fetchCert: async () => pki.leafPem, trustedRoots: [] });
    expect(await reason(v(headers(b), b))).toBe("cert-untrusted");
  });
  it("rechaza certificados vencidos", async () => {
    const b = body();
    const v = createAlexaVerifier({
      skillId: SKILL, fetchCert: async () => pki.leafPem, trustedRoots: [new X509Certificate(pki.caPem)],
      now: () => Date.now() + 10 * 86_400_000,
    });
    expect(await reason(v(headers(b), b))).toBe("cert-expired");
  });
});
