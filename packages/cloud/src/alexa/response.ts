/**
 * Respuestas de la skill. Límites de la referencia de Alexa:
 * outputSpeech hasta 8000 caracteres, hasta 5 <audio> por respuesta y
 * respuesta total hasta 120 KB.
 */
export const MAX_SPEECH_CHARS = 8000;
export const MAX_AUDIO_TAGS = 5;

export function escapeSsml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export interface SpeechPart {
  text?: string;
  audioUrl?: string;
  voice?: string | null;
}

/** Une partes en un solo <speak>. Descarta audios por encima del límite y recorta texto si hace falta. */
export function buildSsml(parts: SpeechPart[]): { ssml: string; droppedAudios: number; truncated: boolean } {
  let audios = 0;
  let dropped = 0;
  const chunks: string[] = [];
  for (const p of parts) {
    if (p.audioUrl) {
      if (audios < MAX_AUDIO_TAGS) {
        chunks.push(`<audio src="${escapeSsml(p.audioUrl)}"/>`);
        audios++;
      } else dropped++;
    }
    if (p.text) {
      const t = escapeSsml(p.text);
      chunks.push(p.voice ? `<voice name="${escapeSsml(p.voice)}">${t}</voice>` : t);
    }
  }
  let inner = chunks.join(" ");
  let truncated = false;
  const max = MAX_SPEECH_CHARS - "<speak></speak>".length;
  if (inner.length > max) {
    // Recorta por partes completas para no romper etiquetas.
    while (chunks.length && chunks.join(" ").length > max) chunks.pop();
    inner = chunks.join(" ");
    truncated = true;
  }
  return { ssml: `<speak>${inner}</speak>`, droppedAudios: dropped, truncated };
}

export function speak(parts: SpeechPart[], opts: { keepOpen?: boolean; reprompt?: SpeechPart[]; session?: Record<string, unknown> } = {}) {
  const res: Record<string, unknown> = {
    outputSpeech: { type: "SSML", ssml: buildSsml(parts).ssml },
    shouldEndSession: !opts.keepOpen,
  };
  if (opts.keepOpen && opts.reprompt) res.reprompt = { outputSpeech: { type: "SSML", ssml: buildSsml(opts.reprompt).ssml } };
  return { version: "1.0", ...(opts.session ? { sessionAttributes: opts.session } : {}), response: res };
}

export function speakAndClose(part: SpeechPart) {
  return speak([part]);
}

export function emptyResponse() {
  return { version: "1.0", response: { shouldEndSession: true } };
}
