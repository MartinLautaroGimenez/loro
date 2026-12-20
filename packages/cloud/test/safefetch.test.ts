import { describe, expect, it } from "vitest";
import { isBlockedIp, safeFetch } from "../src/flows/safefetch.ts";

describe("SSRF", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.10", "169.254.169.254", "100.64.0.1", "0.0.0.0",
    "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "224.0.0.1",
  ])("bloquea %s", (ip) => expect(isBlockedIp(ip)).toBe(true));

  it.each(["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"])("permite %s", (ip) => expect(isBlockedIp(ip)).toBe(false));

  it.each([
    "http://127.0.0.1/", "http://[::1]/", "http://localhost:8080/", "http://algo.railway.internal/",
    "file:///etc/passwd", "ftp://x.test/", "http://user:pw@example.com/", "http://169.254.169.254/latest/meta-data",
  ])("rechaza %s antes de conectar", async (url) => {
    await expect(safeFetch(url, { method: "GET", timeoutMs: 2000 })).rejects.toThrow();
  });

  it("bloquea nombres que resuelven a IPs privadas (validación al conectar)", async () => {
    // "localtest" no está en la lista de nombres; el lookup propio ve 127.0.0.1 y corta.
    await expect(safeFetch("http://localhost.:9/", { method: "GET", timeoutMs: 2000 })).rejects.toThrow();
  });
});
