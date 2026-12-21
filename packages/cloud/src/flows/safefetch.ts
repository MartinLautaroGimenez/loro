/**
 * HTTP saliente para el nodo Web Request, con protección SSRF:
 *  - solo http/https;
 *  - la IP se valida en el momento de conectar (lookup propio del Agent), así
 *    un DNS que cambia entre la validación y la conexión no la evita;
 *  - redirecciones manuales (máx. 3), cada una vuelve a pasar por el mismo filtro;
 *  - tiempo límite y cuerpo de respuesta limitado.
 */
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { BlockList, isIP } from "node:net";
import { Agent, fetch as ufetch } from "undici";

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["100::", 64], ["2001:db8::", 32], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) blocked.addSubnet(net, bits, "ipv6");

export function isBlockedIp(ip: string): boolean {
  const fam = isIP(ip);
  if (fam === 0) return true;
  if (fam === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mapped) return blocked.check(mapped[1]!, "ipv4");
    return blocked.check(ip, "ipv6");
  }
  return blocked.check(ip, "ipv4");
}

export class SsrfError extends Error {}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

function safeLookup(hostname: string, options: { all?: boolean }, cb: LookupCb): void {
  dnsLookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err, []);
    const list = addrs as LookupAddress[];
    const bad = list.find((a) => isBlockedIp(a.address));
    if (bad || list.length === 0) {
      return cb(Object.assign(new SsrfError(`destino bloqueado: ${hostname} resuelve a una IP privada`), { code: "ESSRF" }), []);
    }
    if (options.all) cb(null, list);
    else cb(null, list[0]!.address, list[0]!.family);
  });
}

const agent = new Agent({ connect: { lookup: safeLookup as never }, connectTimeout: 5000 });

export interface SafeResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

export const MAX_BODY = 64 * 1024;

function checkUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SsrfError("URL inválida");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new SsrfError("solo http o https");
  if (u.username || u.password) throw new SsrfError("no se permiten credenciales en la URL");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isBlockedIp(host)) throw new SsrfError(`destino bloqueado: ${host}`);
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.railway\.internal)$/i.test(host)) {
    throw new SsrfError(`destino bloqueado: ${host}`);
  }
  return u;
}

export async function safeFetch(
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string; timeoutMs: number; maxBytes?: number; raw?: boolean },
): Promise<SafeResponse> {
  let current = checkUrl(url);
  let method = init.method;
  let body = init.body;
  const signal = AbortSignal.timeout(init.timeoutMs);
  for (let hop = 0; hop <= 3; hop++) {
    const res = await ufetch(current, {
      method,
      headers: { "user-agent": "loro/1", ...init.headers },
      body: method === "GET" || method === "HEAD" ? undefined : body,
      redirect: "manual",
      dispatcher: agent,
      signal,
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      await res.body?.cancel();
      current = checkUrl(new URL(res.headers.get("location")!, current).toString());
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      continue;
    }
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        const max = init.maxBytes ?? MAX_BODY;
        if (size > max) {
          await reader.cancel();
          throw new SsrfError(`respuesta demasiado grande (máx. ${Math.round(max / 1024)} KB)`);
        }
        chunks.push(value);
      }
    }
    const headers0: Record<string, string> = {};
    res.headers.forEach((v, k) => (headers0[k] = v));
    if (init.raw) return { status: res.status, headers: headers0, body: Buffer.concat(chunks) };
    const text = Buffer.concat(chunks).toString("utf8");
    let parsed: unknown = text;
    if ((res.headers.get("content-type") ?? "").includes("json")) {
      try { parsed = JSON.parse(text); } catch { /* queda como texto */ }
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => (headers[k] = v));
    return { status: res.status, headers, body: parsed };
  }
  throw new SsrfError("demasiadas redirecciones");
}
