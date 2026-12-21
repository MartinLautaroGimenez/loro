import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import ffmpegPath from "ffmpeg-static";
import { inspectMp3 } from "../src/services/media.ts";
import { PASSWORD, startEnv, type Env } from "./harness.ts";

let env: Env | undefined;
afterEach(async () => { await env?.close(); env = undefined; });

/** MP3 "común": MPEG-1, 128 kbps, 44100 Hz (el que Alexa rechaza). */
const commonMp3 = () => execFileSync(ffmpegPath as unknown as string, [
  "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
  "-codec:a", "libmp3lame", "-b:a", "128k", "-ar", "44100", "-f", "mp3", "pipe:1",
]);

describe("audios propios", () => {
  it("detecta el formato y convierte al que pide Alexa", async () => {
    const src = commonMp3();
    expect(inspectMp3(src)).toMatchObject({ ok: false, mpeg: "MPEG-1", kbps: 128, hz: 44100 });

    env = await startEnv("t_media");
    const login = await fetch(env.base + "/admin/login", {
      method: "POST", headers: { "content-type": "application/json", "x-loro-csrf": "1" }, body: JSON.stringify({ password: PASSWORD }),
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
    const up = await fetch(env.base + "/admin/api/media?name=campana", {
      method: "POST", headers: { cookie, "x-loro-csrf": "1", "content-type": "application/octet-stream" }, body: src,
    });
    const m = await up.json();
    expect(up.status, JSON.stringify(m)).toBe(200);
    expect(m.name).toBe("campana");
    expect(m.seconds).toBeGreaterThan(2.5);

    const get = await fetch(`${env.base}/media/${m.id}.mp3`);
    expect(get.headers.get("content-type")).toBe("audio/mpeg");
    expect(inspectMp3(Buffer.from(await get.arrayBuffer()))).toMatchObject({ ok: true, mpeg: "MPEG-2", kbps: 48, hz: 24000 });

    const bad = await fetch(env.base + "/admin/api/media?name=x", {
      method: "POST", headers: { cookie, "x-loro-csrf": "1", "content-type": "application/octet-stream" }, body: Buffer.from("no es audio"),
    });
    expect(bad.status).toBe(422);
    expect((await fetch(`${env.base}/media/${m.id}.wav`)).status).toBe(404);
    expect((await env.admin("GET", "/admin/api/media")).json.media).toHaveLength(1);
    expect((await env.admin("POST", "/admin/api/media/from-url", { url: "http://127.0.0.1/x.mp3" })).status).toBe(422);
  });
});
