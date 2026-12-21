/**
 * Anuncios: guardar el mensaje pendiente, activar el endpoint del Speaker y,
 * cuando Alexa manda el LaunchRequest, consumirlo una sola vez.
 */
import type { Db } from "../db/pool.ts";
import { tx } from "../db/pool.ts";
import { BridgeError, type BridgeHub } from "../bridge.ts";
import type { EventLog } from "../eventlog.ts";
import { speakerEndpoint, type Registry, type Speaker } from "./registry.ts";
import { quietUntil } from "./clock.ts";

export const MESSAGE_TTL_MS = 30_000;
/** Límite de la referencia SSML: hasta 5 audios por respuesta. */
export const MAX_AUDIOS = 5;

export interface Part {
  text?: string;
  audioUrl?: string;
  voice?: string | null;
}

export interface PendingRow {
  id: string;
  speaker_id: string;
  parts: Part[];
  question: boolean;
  run_id: string | null;
  node_id: string | null;
  created_at: Date;
  expires_at: Date;
}

export class Messages {
  constructor(
    private db: Db,
    private bridge: BridgeHub,
    private registry: Registry,
    private log: EventLog,
  ) {}

  /**
   * Crea el mensaje y activa el endpoint. Si el puente no está o no confirma,
   * borra el mensaje y lanza BridgeError: nunca finge que el anuncio salió.
   */
  async announce(
    speakerSlug: string,
    parts: Part[],
    opts: { question?: boolean; runId?: string; nodeId?: string; force?: boolean } = {},
  ): Promise<{ id: string; speaker: Speaker; expiresAt: Date; appliedAt: number | null; quiet?: "held" | "dropped" }> {
    const speaker = await this.registry.speaker(speakerSlug);
    const until = opts.force ? null : quietUntil(speaker.quiet_start, speaker.quiet_end);
    if (until) {
      // No molestar: las preguntas no se hacen (el Flow sigue por "sin respuesta");
      // el resto se guarda para cuando termine la franja, o se descarta.
      if (speaker.quiet_mode === "hold" && !opts.question) {
        const { rows } = await this.db.query<{ id: string }>(
          `INSERT INTO deferred_messages (speaker_id, parts, deliver_at) VALUES ($1, $2, $3) RETURNING id`,
          [speaker.id, JSON.stringify(parts.map((p) => ({ ...p, voice: p.voice ?? speaker.voice }))), until],
        );
        this.log.add("quiet.held", { speaker: speaker.slug, until: until.toISOString() });
        return { id: rows[0]!.id, speaker, expiresAt: until, appliedAt: null, quiet: "held" };
      }
      this.log.add("quiet.dropped", { speaker: speaker.slug, question: !!opts.question });
      return { id: "", speaker, expiresAt: new Date(), appliedAt: null, quiet: "dropped" };
    }
    if (!this.bridge.status().connected) {
      throw new BridgeError("bridge-offline", "loro-casa no está conectado; el anuncio no se envió");
    }
    const withVoice = parts.map((p) => ({ ...p, voice: p.voice ?? speaker.voice }));
    const { rows } = await this.db.query<PendingRow>(
      `INSERT INTO pending_messages (speaker_id, parts, question, run_id, node_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6)) RETURNING *`,
      [speaker.id, JSON.stringify(withVoice), !!opts.question, opts.runId ?? null, opts.nodeId ?? null, MESSAGE_TTL_MS / 1000],
    );
    const msg = rows[0]!;
    try {
      const ack = await this.bridge.activate(speakerEndpoint(speaker.slug), MESSAGE_TTL_MS);
      this.log.add("announce.activated", { speaker: speaker.slug, msgId: msg.id, ackMs: Date.now() - ack.sentAt });
      return { id: msg.id, speaker, expiresAt: msg.expires_at, appliedAt: ack.appliedAt ?? null };
    } catch (e) {
      await this.db.query(`DELETE FROM pending_messages WHERE id = $1 AND delivered_at IS NULL`, [msg.id]);
      throw e;
    }
  }

  /**
   * Resuelve el Speaker de un Echo. Si el Echo es nuevo:
   *  1. si hay un Speaker en modo emparejamiento, lo asocia;
   *  2. si no, y hay mensajes vigentes de exactamente un Speaker sin Echo, lo asocia;
   *  3. si no, no adivina (evita cruzar anuncios).
   */
  async resolveSpeaker(deviceId: string, locale?: string): Promise<{ speakerId?: string; pairedNow?: string }> {
    return tx(this.db, async (c) => {
      const known = await c.query<{ speaker_id: string }>(
        `UPDATE speaker_devices SET last_seen_at = now(), locale = COALESCE($2, locale) WHERE device_id = $1 RETURNING speaker_id`,
        [deviceId, locale ?? null],
      );
      if (known.rows[0]) return { speakerId: known.rows[0].speaker_id };

      await c.query("LOCK TABLE speaker_devices IN SHARE ROW EXCLUSIVE MODE");
      const pairing = await c.query<{ id: string; slug: string }>(
        `UPDATE speakers SET pairing_until = NULL WHERE pairing_until > now() RETURNING id, slug`,
      );
      let target = pairing.rows[0];
      if (!target) {
        const cands = await c.query<{ id: string; slug: string }>(
          `SELECT DISTINCT s.id, s.slug FROM pending_messages p JOIN speakers s ON s.id = p.speaker_id
           WHERE p.delivered_at IS NULL AND p.expires_at > now()
             AND NOT EXISTS (SELECT 1 FROM speaker_devices d WHERE d.speaker_id = s.id)`,
        );
        if (cands.rows.length === 1) target = cands.rows[0];
      }
      if (!target) return {};
      await c.query(`INSERT INTO speaker_devices (device_id, speaker_id, locale, last_seen_at) VALUES ($1, $2, $3, now())`, [
        deviceId, target.id, locale ?? null,
      ]);
      this.log.add("pairing.paired", { speaker: target.slug, device: deviceId.slice(-8) });
      return { speakerId: target.id, pairedNow: target.slug };
    });
  }

  /** Consume de forma atómica todos los mensajes vigentes del Speaker (una sola vez). */
  async takeForSpeaker(speakerId: string, deviceId: string): Promise<PendingRow[]> {
    const { rows } = await this.db.query<PendingRow>(
      `UPDATE pending_messages SET delivered_at = now(), device_id = $2
       WHERE id IN (
         SELECT id FROM pending_messages
         WHERE speaker_id = $1 AND delivered_at IS NULL AND expires_at > now()
         ORDER BY created_at FOR UPDATE SKIP LOCKED)
       RETURNING *`,
      [speakerId, deviceId],
    );
    return rows.sort((a, b) => +a.created_at - +b.created_at);
  }

  /** Mensajes que vencieron sin entregarse y pertenecen a un Flow (para marcar el nodo). */
  async collectExpired(): Promise<PendingRow[]> {
    const { rows } = await this.db.query<PendingRow>(
      `UPDATE pending_messages SET outcome_noted = true
       WHERE delivered_at IS NULL AND expires_at <= now() AND outcome_noted = false
       RETURNING *`,
    );
    return rows;
  }
}

export { BridgeError };
