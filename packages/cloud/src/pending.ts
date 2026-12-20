/**
 * Mensajes pendientes en memoria (Fase 0). Node ejecuta take() de forma
 * síncrona, así que leer y borrar es atómico: un mensaje se entrega una sola vez.
 * En la Fase 1 esto pasa a Postgres con DELETE ... RETURNING.
 */
import { randomUUID } from "node:crypto";

export const MESSAGE_TTL_MS = 30_000;

export interface PendingMessage {
  id: string;
  speaker: string;
  text?: string;
  audioUrl?: string;
  createdAt: number;
  expiresAt: number;
}

export class PendingStore {
  /** Un mensaje por speaker: si llega otro, reemplaza al anterior. */
  private bySpeaker = new Map<string, PendingMessage>();
  /** deviceId de Echo -> speaker (emparejamiento). */
  private pairing = new Map<string, string>();

  constructor(private now: () => number = Date.now, private ttlMs = MESSAGE_TTL_MS) {}

  put(speaker: string, content: { text?: string; audioUrl?: string }): PendingMessage {
    const t = this.now();
    const msg: PendingMessage = { id: randomUUID(), speaker, ...content, createdAt: t, expiresAt: t + this.ttlMs };
    this.bySpeaker.set(speaker, msg);
    return msg;
  }

  /** Quita el mensaje solo si sigue siendo el mismo (para deshacer si el puente no confirma). */
  cancel(msg: PendingMessage): void {
    if (this.bySpeaker.get(msg.speaker)?.id === msg.id) this.bySpeaker.delete(msg.speaker);
  }

  private takeSpeaker(speaker: string): PendingMessage | undefined {
    const msg = this.bySpeaker.get(speaker);
    if (!msg) return undefined;
    this.bySpeaker.delete(speaker);
    return msg.expiresAt > this.now() ? msg : undefined;
  }

  speakerFor(deviceId: string): string | undefined {
    return this.pairing.get(deviceId);
  }

  pairedDevices(): Array<{ deviceId: string; speaker: string }> {
    return [...this.pairing].map(([deviceId, speaker]) => ({ deviceId, speaker }));
  }

  /**
   * Entrega el mensaje para el Echo que abrió la skill.
   * - Echo emparejado: solo recibe mensajes de su speaker.
   * - Echo nuevo: si hay exactamente un mensaje vigente de un speaker sin Echo,
   *   se empareja con ese speaker (emparejamiento inicial). Si hay más de uno,
   *   no adivina: no entrega nada para no cruzar anuncios.
   */
  takeForDevice(deviceId: string | undefined): { msg?: PendingMessage; pairedNow?: string } {
    if (!deviceId) return {};
    const speaker = this.pairing.get(deviceId);
    if (speaker) return { msg: this.takeSpeaker(speaker) };

    const pairedSpeakers = new Set(this.pairing.values());
    const t = this.now();
    const candidates = [...this.bySpeaker.values()].filter(
      (m) => m.expiresAt > t && !pairedSpeakers.has(m.speaker),
    );
    if (candidates.length !== 1) return {};
    const target = candidates[0]!.speaker;
    this.pairing.set(deviceId, target);
    return { msg: this.takeSpeaker(target), pairedNow: target };
  }

  unpair(deviceId: string): boolean {
    return this.pairing.delete(deviceId);
  }
}
