/** Construcción de respuestas de la skill. Límites en docs/fase0.md. */
export const MAX_SPEECH_CHARS = 8000;

export function escapeSsml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export interface SpeechParts {
  text?: string;
  audioUrl?: string;
}

export function buildSsml(parts: SpeechParts): string {
  let inner = "";
  if (parts.audioUrl) inner += `<audio src="${escapeSsml(parts.audioUrl)}"/>`;
  if (parts.text) inner += escapeSsml(parts.text);
  const ssml = `<speak>${inner}</speak>`;
  if (ssml.length > MAX_SPEECH_CHARS) throw new Error("ssml-too-long");
  return ssml;
}

export function speakAndClose(parts: SpeechParts) {
  return {
    version: "1.0",
    response: {
      outputSpeech: { type: "SSML", ssml: buildSsml(parts) },
      shouldEndSession: true,
    },
  };
}

export function emptyResponse() {
  return { version: "1.0", response: { shouldEndSession: true } };
}
