/**
 * Lógica de la skill "mi loro".
 *  - LaunchRequest: identifica el Echo, consume sus mensajes y los dice juntos.
 *    Si alguno es una pregunta de un Flow, deja la sesión abierta.
 *  - AMAZON.YesIntent / AMAZON.NoIntent: respuesta a la pregunta.
 *  - SessionEndedRequest con pregunta abierta: rama "sin respuesta".
 *  - AMAZON.StopIntent / CancelIntent y el resto: cierran.
 */
import type { EventLog } from "../eventlog.ts";
import type { Messages } from "../services/messages.ts";
import type { AlexaEnvelope } from "./verify.ts";
import { emptyResponse, speak, speakAndClose, buildSsml } from "./response.ts";

export const NO_MESSAGE_TEXT = "No hay mensajes.";
const NOT_PAIRED_TEXT = "Este dispositivo todavía no está asociado a ningún parlante de Loro.";

export type Answer = "si" | "no" | "sin_respuesta";
export interface AnswerSink {
  answer(runId: string, nodeId: string, answer: Answer): Promise<void>;
  noteDelivered(rows: Array<{ run_id: string | null; node_id: string | null; question: boolean }>, deviceId: string): Promise<void>;
}

interface QuestionSession {
  loroRunId?: string;
  loroNodeId?: string;
}

export function createSkillHandler(messages: Messages, flows: AnswerSink, log: EventLog) {
  return async function handle(env: AlexaEnvelope & { session?: { attributes?: QuestionSession } }) {
    const type = env.request?.type;
    const deviceId = env.context?.System?.device?.deviceId;
    const locale = env.request?.locale;
    const tag = deviceId?.slice(-8) ?? null;
    const attrs = env.session?.attributes ?? {};

    if (type === "LaunchRequest") {
      if (!deviceId) return speakAndClose({ text: NO_MESSAGE_TEXT });
      const { speakerId, pairedNow } = await messages.resolveSpeaker(deviceId, locale);
      if (!speakerId) {
        log.add("alexa.launch", { device: tag, locale, delivered: 0, paired: false });
        return speakAndClose({ text: NOT_PAIRED_TEXT });
      }
      const rows = await messages.takeForSpeaker(speakerId, deviceId);
      log.add("alexa.launch", {
        device: tag,
        locale,
        delivered: rows.length,
        pairedNow: pairedNow ?? null,
        // Demora total desde que se creó el mensaje hasta que Alexa abrió la skill.
        sinceCreatedMs: rows[0] ? Date.now() - +rows[0].created_at : null,
      });
      if (rows.length === 0) {
        return speakAndClose({ text: pairedNow ? "Listo, este dispositivo quedó asociado." : NO_MESSAGE_TEXT });
      }
      await flows.noteDelivered(rows, deviceId);
      // Las preguntas van al final; solo una puede quedar abierta.
      const question = rows.find((r) => r.question && r.run_id && r.node_id);
      const ordered = [...rows.filter((r) => r !== question), ...(question ? [question] : [])];
      const parts = ordered.flatMap((r) => r.parts);
      const built = buildSsml(parts);
      if (built.droppedAudios || built.truncated) {
        log.add("alexa.limits", { droppedAudios: built.droppedAudios, truncated: built.truncated }, "warn");
      }
      if (question) {
        return speak(parts, {
          keepOpen: true,
          reprompt: question.parts.filter((p) => p.text),
          session: { loroRunId: question.run_id ?? undefined, loroNodeId: question.node_id ?? undefined } satisfies QuestionSession,
        });
      }
      return speak(parts);
    }

    if (type === "IntentRequest") {
      const intent = env.request?.intent?.name;
      if (attrs.loroRunId && attrs.loroNodeId && (intent === "AMAZON.YesIntent" || intent === "AMAZON.NoIntent")) {
        const answer: Answer = intent === "AMAZON.YesIntent" ? "si" : "no";
        await flows.answer(attrs.loroRunId, attrs.loroNodeId, answer);
        log.add("alexa.answer", { device: tag, answer });
        return speakAndClose({ text: "Listo." });
      }
      if (attrs.loroRunId && attrs.loroNodeId) {
        // Cualquier otra cosa durante una pregunta cuenta como "sin respuesta".
        await flows.answer(attrs.loroRunId, attrs.loroNodeId, "sin_respuesta");
      }
      log.add("alexa.intent", { device: tag, intent });
      return emptyResponse();
    }

    if (type === "SessionEndedRequest") {
      if (attrs.loroRunId && attrs.loroNodeId) await flows.answer(attrs.loroRunId, attrs.loroNodeId, "sin_respuesta");
      return emptyResponse();
    }

    log.add("alexa.request", { type, device: tag });
    return emptyResponse();
  };
}
