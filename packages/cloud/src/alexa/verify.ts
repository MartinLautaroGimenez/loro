/**
 * Verificación de pedidos de Alexa según
 * https://developer.amazon.com/en-US/docs/alexa/custom-skills/host-a-custom-skill-as-a-web-service.html
 *
 * 1. Validar el formato de SignatureCertChainUrl (https, s3.amazonaws.com, /echo.api/, puerto 443).
 * 2. Descargar la cadena PEM, verificar vigencia, que echo-api.amazon.com esté en el SAN
 *    y que la cadena llegue a una CA raíz confiable.
 * 3. Verificar Signature-256 (RSA + SHA-256 sobre el cuerpo completo).
 * 4. Timestamp dentro de 150 segundos.
 * 5. applicationId igual al skill ID configurado.
 */
import { X509Certificate, verify as cryptoVerify } from "node:crypto";
import { rootCertificates } from "node:tls";

export const TIMESTAMP_TOLERANCE_MS = 150_000;
const SIGNING_SAN = "echo-api.amazon.com";

export class AlexaVerifyError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/** Devuelve la URL normalizada o lanza AlexaVerifyError. */
export function validateCertChainUrl(raw: string | undefined): string {
  if (!raw) throw new AlexaVerifyError("missing-cert-url");
  // Quitar barras duplicadas en el path antes de que URL resuelva los "..".
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*)([^?#]*)(.*)$/.exec(raw.trim());
  if (!m) throw new AlexaVerifyError("bad-cert-url");
  let url: URL;
  try {
    url = new URL(m[1]! + m[2]!.replace(/\/{2,}/g, "/"));
  } catch {
    throw new AlexaVerifyError("bad-cert-url");
  }
  if (url.protocol !== "https:") throw new AlexaVerifyError("cert-url-protocol");
  if (url.hostname.toLowerCase() !== "s3.amazonaws.com") throw new AlexaVerifyError("cert-url-host");
  if (url.port !== "" && url.port !== "443") throw new AlexaVerifyError("cert-url-port");
  if (!url.pathname.startsWith("/echo.api/")) throw new AlexaVerifyError("cert-url-path");
  return `https://s3.amazonaws.com${url.pathname}`;
}

export type CertFetcher = (url: string) => Promise<string>;

export const defaultCertFetcher: CertFetcher = async (url) => {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new AlexaVerifyError(`cert-download-${res.status}`);
  return res.text();
};

function splitPem(pem: string): X509Certificate[] {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  return blocks.map((b) => new X509Certificate(b));
}

function sanHasDns(cert: X509Certificate, name: string): boolean {
  return (cert.subjectAltName ?? "")
    .split(",")
    .map((s) => s.trim())
    .some((s) => s.toLowerCase() === `dns:${name}`);
}

/** Verifica la cadena y devuelve el certificado de firma (hoja). */
export function verifyChain(pem: string, trustedRoots: X509Certificate[], now: Date): X509Certificate {
  const chain = splitPem(pem);
  const leaf = chain[0];
  if (!leaf) throw new AlexaVerifyError("cert-empty");
  for (const c of chain) {
    if (new Date(c.validFrom) > now || new Date(c.validTo) < now) throw new AlexaVerifyError("cert-expired");
  }
  if (!sanHasDns(leaf, SIGNING_SAN)) throw new AlexaVerifyError("cert-san");
  // Cada certificado tiene que estar firmado por el siguiente de la cadena.
  for (let i = 0; i < chain.length - 1; i++) {
    const c = chain[i]!;
    const issuer = chain[i + 1]!;
    if (!c.checkIssued(issuer) || !c.verify(issuer.publicKey)) throw new AlexaVerifyError("cert-chain");
  }
  // El último tiene que ser una raíz confiable o estar emitido por una.
  const last = chain[chain.length - 1]!;
  const anchored = trustedRoots.some(
    (root) =>
      root.fingerprint256 === last.fingerprint256 || (last.checkIssued(root) && last.verify(root.publicKey)),
  );
  if (!anchored) throw new AlexaVerifyError("cert-untrusted");
  return leaf;
}

let systemRoots: X509Certificate[] | undefined;
export function systemTrustedRoots(): X509Certificate[] {
  systemRoots ??= rootCertificates.map((p) => new X509Certificate(p));
  return systemRoots;
}

export interface VerifyOptions {
  skillId: string;
  fetchCert?: CertFetcher;
  trustedRoots?: X509Certificate[];
  now?: () => number;
}

export interface AlexaEnvelope {
  version?: string;
  context?: {
    System?: {
      application?: { applicationId?: string };
      device?: { deviceId?: string };
      user?: { userId?: string };
    };
  };
  session?: { application?: { applicationId?: string }; attributes?: Record<string, unknown> };
  request?: {
    type?: string;
    requestId?: string;
    timestamp?: string;
    locale?: string;
    intent?: { name?: string; slots?: Record<string, { name?: string; value?: string }> };
  };
}

/** Verificador con caché de certificados por URL (se re-valida la vigencia en cada uso). */
export function createAlexaVerifier(opts: VerifyOptions) {
  const fetchCert = opts.fetchCert ?? defaultCertFetcher;
  const now = opts.now ?? Date.now;
  const cache = new Map<string, string>();

  return async function verifyAlexaRequest(
    headers: Record<string, string | string[] | undefined>,
    rawBody: Buffer,
  ): Promise<AlexaEnvelope> {
    const h = (name: string) => {
      const v = headers[name.toLowerCase()];
      return Array.isArray(v) ? v[0] : v;
    };
    const certUrl = validateCertChainUrl(h("SignatureCertChainUrl"));
    const sigB64 = h("Signature-256");
    if (!sigB64) throw new AlexaVerifyError("missing-signature-256");

    let pem = cache.get(certUrl);
    if (!pem) {
      pem = await fetchCert(certUrl);
      cache.set(certUrl, pem);
    }
    const nowDate = new Date(now());
    let leaf: X509Certificate;
    try {
      leaf = verifyChain(pem, opts.trustedRoots ?? systemTrustedRoots(), nowDate);
    } catch (e) {
      cache.delete(certUrl);
      throw e;
    }

    const ok = cryptoVerify("sha256", rawBody, leaf.publicKey, Buffer.from(sigB64, "base64"));
    if (!ok) throw new AlexaVerifyError("bad-signature");

    let body: AlexaEnvelope;
    try {
      body = JSON.parse(rawBody.toString("utf8")) as AlexaEnvelope;
    } catch {
      throw new AlexaVerifyError("bad-json");
    }

    const ts = Date.parse(body.request?.timestamp ?? "");
    if (!Number.isFinite(ts) || Math.abs(nowDate.getTime() - ts) > TIMESTAMP_TOLERANCE_MS) {
      throw new AlexaVerifyError("stale-timestamp");
    }

    const appId = body.context?.System?.application?.applicationId ?? body.session?.application?.applicationId;
    if (appId !== opts.skillId) throw new AlexaVerifyError("wrong-skill-id");
    return body;
  };
}
