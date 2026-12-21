/** Speakers y Routine Triggers. El slug es inmutable: define el id del endpoint Matter. */
import { z } from "zod";
import type { EndpointSpec } from "@loro/protocol";
import type { Db } from "../db/pool.ts";
import { HttpError, notFound } from "../http/errors.ts";

/** Voces SSML en español según la referencia SSML de Alexa. */
export const VOICES = ["Penelope", "Lupe", "Miguel", "Conchita", "Enrique", "Lucia", "Mia"] as const;
export const Voice = z.enum(VOICES);

export const Slug = z.string().regex(/^[a-z0-9][a-z0-9-]{1,30}$/, "slug: minúsculas, números y guiones (2 a 31)");
export const Kind = z.enum(["contact", "button"]);
const Name = z.string().trim().min(1).max(32);

export const SpeakerCreate = z.object({ slug: Slug, name: Name, endpointKind: Kind.default("contact"), voice: Voice.nullish() }).strict();
const Hhmm = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, "hora en formato HH:MM");
export const SpeakerUpdate = z.object({
  name: Name.optional(),
  voice: Voice.nullish(),
  quietStart: Hhmm.nullish(),
  quietEnd: Hhmm.nullish(),
  quietMode: z.enum(["hold", "drop"]).optional(),
}).strict().refine(
  (b) => (b.quietStart === undefined) === (b.quietEnd === undefined) && (b.quietStart === null) === (b.quietEnd === null),
  "No molestar: indicá inicio y fin juntos (o los dos vacíos)",
);
export const TriggerCreate = z.object({ slug: Slug, name: Name, endpointKind: Kind.default("contact") }).strict();
export const TriggerUpdate = z.object({ name: Name.optional() }).strict();

export interface Speaker {
  id: string;
  slug: string;
  name: string;
  endpoint_kind: "contact" | "button";
  voice: string | null;
  pairing_until: Date | null;
  quiet_start: string | null;
  quiet_end: string | null;
  quiet_mode: "hold" | "drop";
}
export interface Trigger {
  id: string;
  slug: string;
  name: string;
  endpoint_kind: "contact" | "button";
}

export const speakerEndpoint = (slug: string) => `spk-${slug}`;
export const triggerEndpoint = (slug: string) => `trg-${slug}`;

function uniqueViolation(e: unknown): boolean {
  return (e as { code?: string }).code === "23505";
}

export class Registry {
  constructor(private db: Db, private onChange: () => void = () => {}) {}

  async endpointSpecs(): Promise<EndpointSpec[]> {
    const { rows } = await this.db.query<{ id: string; kind: "contact" | "button"; name: string }>(
      `SELECT 'spk-' || slug AS id, endpoint_kind AS kind, 'Loro ' || name AS name FROM speakers
       UNION ALL
       SELECT 'trg-' || slug, endpoint_kind, 'Loro ' || name FROM triggers ORDER BY 1`,
    );
    return rows.map((r) => ({ ...r, name: r.name.slice(0, 32) }));
  }

  // ---- speakers
  async listSpeakers() {
    const { rows } = await this.db.query(
      `SELECT s.*, COALESCE(json_agg(json_build_object('deviceId', d.device_id, 'pairedAt', d.paired_at,
                'lastSeenAt', d.last_seen_at, 'locale', d.locale)) FILTER (WHERE d.device_id IS NOT NULL), '[]') AS devices
       FROM speakers s LEFT JOIN speaker_devices d ON d.speaker_id = s.id GROUP BY s.id ORDER BY s.name`,
    );
    return rows;
  }

  async speaker(slugOrId: string): Promise<Speaker> {
    const { rows } = await this.db.query<Speaker>(
      `SELECT * FROM speakers WHERE slug = $1 OR id::text = $1`,
      [slugOrId],
    );
    if (!rows[0]) throw notFound(`El speaker "${slugOrId}"`);
    return rows[0];
  }

  async createSpeaker(input: z.infer<typeof SpeakerCreate>) {
    try {
      const { rows } = await this.db.query<Speaker>(
        `INSERT INTO speakers (slug, name, endpoint_kind, voice) VALUES ($1, $2, $3, $4) RETURNING *`,
        [input.slug, input.name, input.endpointKind, input.voice ?? null],
      );
      this.onChange();
      return rows[0]!;
    } catch (e) {
      if (uniqueViolation(e)) throw new HttpError(409, "conflict", "Ya existe un speaker con ese slug");
      throw e;
    }
  }

  async updateSpeaker(id: string, input: z.infer<typeof SpeakerUpdate>) {
    const s = await this.speaker(id);
    const { rows } = await this.db.query<Speaker>(
      `UPDATE speakers SET name = $2, voice = $3, quiet_start = $4, quiet_end = $5, quiet_mode = $6, updated_at = now() WHERE id = $1 RETURNING *`,
      [
        s.id, input.name ?? s.name, input.voice === undefined ? s.voice : input.voice,
        input.quietStart === undefined ? s.quiet_start : input.quietStart,
        input.quietEnd === undefined ? s.quiet_end : input.quietEnd,
        input.quietMode ?? s.quiet_mode,
      ],
    );
    this.onChange();
    return rows[0]!;
  }

  async deleteSpeaker(id: string) {
    const s = await this.speaker(id);
    await this.db.query(`DELETE FROM speakers WHERE id = $1`, [s.id]);
    this.onChange();
  }

  /** Abre una ventana de 2 minutos: el próximo Echo desconocido que abra la skill queda asociado. */
  async startPairing(id: string) {
    const s = await this.speaker(id);
    await this.db.query(`UPDATE speakers SET pairing_until = NULL WHERE id <> $1`, [s.id]);
    await this.db.query(`UPDATE speakers SET pairing_until = now() + interval '2 minutes' WHERE id = $1`, [s.id]);
    return s;
  }

  async unpairDevice(deviceId: string) {
    const { rowCount } = await this.db.query(`DELETE FROM speaker_devices WHERE device_id = $1`, [deviceId]);
    if (!rowCount) throw notFound("El dispositivo");
  }

  // ---- triggers
  async listTriggers() {
    return (await this.db.query<Trigger>(`SELECT * FROM triggers ORDER BY name`)).rows;
  }

  async trigger(slugOrId: string): Promise<Trigger> {
    const { rows } = await this.db.query<Trigger>(`SELECT * FROM triggers WHERE slug = $1 OR id::text = $1`, [slugOrId]);
    if (!rows[0]) throw notFound(`El trigger "${slugOrId}"`);
    return rows[0];
  }

  async createTrigger(input: z.infer<typeof TriggerCreate>) {
    try {
      const { rows } = await this.db.query<Trigger>(
        `INSERT INTO triggers (slug, name, endpoint_kind) VALUES ($1, $2, $3) RETURNING *`,
        [input.slug, input.name, input.endpointKind],
      );
      this.onChange();
      return rows[0]!;
    } catch (e) {
      if (uniqueViolation(e)) throw new HttpError(409, "conflict", "Ya existe un trigger con ese slug");
      throw e;
    }
  }

  async updateTrigger(id: string, input: z.infer<typeof TriggerUpdate>) {
    const t = await this.trigger(id);
    const { rows } = await this.db.query<Trigger>(
      `UPDATE triggers SET name = $2, updated_at = now() WHERE id = $1 RETURNING *`,
      [t.id, input.name ?? t.name],
    );
    this.onChange();
    return rows[0]!;
  }

  async deleteTrigger(id: string) {
    const t = await this.trigger(id);
    await this.db.query(`DELETE FROM triggers WHERE id = $1`, [t.id]);
    this.onChange();
  }
}
