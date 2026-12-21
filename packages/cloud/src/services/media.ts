/**
 * Conversión de audios al formato de Alexa (referencia SSML, etiqueta <audio>):
 * MP3 MPEG versión 2, 48 kbps, 16000/22050/24000 Hz, hasta 240 s.
 * Usa el comando que recomienda Amazon: -ac 2 -codec:a libmp3lame -b:a 48k -ar 24000 -write_xing 0.
 */
import { spawn } from "node:child_process";
import ffmpegPath from "ffmpeg-static";
import { existsSync } from "node:fs";

/** ¿Está el binario de ffmpeg? (lo descarga el script de instalación de ffmpeg-static) */
export const ffmpegReady = (): boolean => !!ffmpegPath && existsSync(ffmpegPath as unknown as string);
import type { Db } from "../db/pool.ts";
import { HttpError, notFound } from "../http/errors.ts";
import { safeFetch, SsrfError } from "../flows/safefetch.ts";

export const MAX_UPLOAD = 15 * 1024 * 1024;
export const MAX_SECONDS = 240;
const BITRATE = 48_000;

export interface MediaRow { id: string; name: string; bytes: number; seconds: number; created_at: Date }

export function convert(input: Buffer, timeoutMs = 60_000): Promise<Buffer> {
  if (!ffmpegReady()) return Promise.reject(new HttpError(500, "no-ffmpeg", "ffmpeg no está disponible en el servidor"));
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath as unknown as string, [
      "-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-t", String(MAX_SECONDS), "-vn",
      "-ac", "2", "-codec:a", "libmp3lame", "-b:a", "48k", "-ar", "24000", "-write_xing", "0", "-f", "mp3", "pipe:1",
    ], { stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.stderr.on("data", (d: Buffer) => { if (err.length < 2000) err += d.toString(); });
    p.on("error", (e) => { clearTimeout(timer); reject(e); });
    p.on("close", (code) => {
      clearTimeout(timer);
      const buf = Buffer.concat(out);
      if (code === 0 && buf.length > 0) resolve(buf);
      else reject(new HttpError(422, "audio-invalid", `No se pudo convertir el audio${err ? `: ${err.trim().split("\n").pop()!.slice(0, 160)}` : ""}`));
    });
    p.stdin.on("error", () => { /* ffmpeg puede cerrar la entrada antes de tiempo */ });
    p.stdin.end(input);
  });
}

/**
 * Lee el encabezado del primer frame MP3 (salteando un tag ID3v2) y dice si cumple lo que pide Alexa.
 * Sirve para avisar en el panel cuando una URL de MP3 propio no va a funcionar.
 */
export function inspectMp3(buf: Buffer): { ok: boolean; mpeg?: string; kbps?: number; hz?: number; reason?: string } {
  let i = 0;
  if (buf.subarray(0, 3).toString("latin1") === "ID3" && buf.length > 10) {
    i = 10 + ((buf[6]! & 0x7f) << 21 | (buf[7]! & 0x7f) << 14 | (buf[8]! & 0x7f) << 7 | (buf[9]! & 0x7f));
  }
  for (; i + 4 <= buf.length; i++) {
    if (buf[i] !== 0xff || (buf[i + 1]! & 0xe0) !== 0xe0) continue;
    const ver = (buf[i + 1]! >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
    const layer = (buf[i + 1]! >> 1) & 3; // 1 = Layer III
    const brIdx = buf[i + 2]! >> 4;
    const srIdx = (buf[i + 2]! >> 2) & 3;
    if (ver === 1 || layer !== 1 || brIdx === 0 || brIdx === 15 || srIdx === 3) continue;
    const mpeg = ver === 3 ? "MPEG-1" : ver === 2 ? "MPEG-2" : "MPEG-2.5";
    const br1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
    const br2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    const sr = ver === 3 ? [44100, 48000, 32000] : ver === 2 ? [22050, 24000, 16000] : [11025, 12000, 8000];
    const kbps = (ver === 3 ? br1 : br2)[brIdx]!;
    const hz = sr[srIdx]!;
    const ok = ver === 2 && kbps === 48 && [16000, 22050, 24000].includes(hz);
    return { ok, mpeg, kbps, hz, reason: ok ? undefined : `es ${mpeg} a ${kbps} kbps y ${hz} Hz; Alexa pide MPEG-2 a 48 kbps y 16000, 22050 o 24000 Hz` };
  }
  return { ok: false, reason: "no parece un MP3" };
}

export class Media {
  constructor(private db: Db) {}

  async list(): Promise<MediaRow[]> {
    return (await this.db.query<MediaRow>(`SELECT id, name, bytes, seconds, created_at FROM media ORDER BY created_at DESC`)).rows;
  }

  async add(name: string, input: Buffer): Promise<MediaRow> {
    if (input.length === 0) throw new HttpError(400, "empty", "El archivo está vacío");
    if (input.length > MAX_UPLOAD) throw new HttpError(413, "too-large", "Máximo 15 MB");
    const mp3 = await convert(input);
    const seconds = Math.round(((mp3.length * 8) / BITRATE) * 10) / 10;
    const { rows } = await this.db.query<MediaRow>(
      `INSERT INTO media (name, data, bytes, seconds) VALUES ($1, $2, $3, $4) RETURNING id, name, bytes, seconds, created_at`,
      [name.trim().slice(0, 80) || "audio", mp3, mp3.length, seconds],
    );
    return rows[0]!;
  }

  async addFromUrl(url: string, name?: string): Promise<MediaRow> {
    try {
      const r = await safeFetch(url, { method: "GET", timeoutMs: 20_000, maxBytes: MAX_UPLOAD, raw: true });
      if (r.status >= 400) throw new HttpError(422, "fetch-failed", `La URL respondió ${r.status}`);
      return await this.add(name || decodeURIComponent(new URL(url).pathname.split("/").pop() || "audio"), r.body as Buffer);
    } catch (e) {
      if (e instanceof SsrfError) throw new HttpError(422, "fetch-blocked", e.message);
      throw e;
    }
  }

  async check(url: string) {
    try {
      const r = await safeFetch(url, { method: "GET", timeoutMs: 10_000, maxBytes: MAX_UPLOAD, raw: true });
      if (r.status >= 400) return { ok: false, reason: `la URL respondió ${r.status}` };
      return inspectMp3(r.body as Buffer);
    } catch (e) {
      return { ok: false, reason: (e as Error).message.slice(0, 160) };
    }
  }

  async data(id: string): Promise<Buffer> {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound("El audio");
    const { rows } = await this.db.query<{ data: Buffer }>(`SELECT data FROM media WHERE id = $1`, [id]);
    if (!rows[0]) throw notFound("El audio");
    return rows[0].data;
  }

  async remove(id: string) {
    const { rowCount } = await this.db.query(`DELETE FROM media WHERE id::text = $1`, [id]);
    if (!rowCount) throw notFound("El audio");
  }
}
