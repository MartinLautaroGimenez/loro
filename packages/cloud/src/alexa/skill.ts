/**
 * Lógica de la skill "mi loro".
 *  - LaunchRequest: identifica el Echo, consume sus mensajes y los dice juntos.
 *    Si alguno es una pregunta de un Flow, deja la sesión abierta.
 *  - AMAZON.YesIntent / AMAZON.NoIntent: respuesta a la pregunta.
 *  - SessionEndedRequest con pregunta abierta: rama "sin respuesta".
 *  - Preguntas libres (si hay GEMINI_API_KEY): intents con un slot AMAZON.SearchQuery
 *    "consulta"; se responden con un modelo de IA (OpenAI o Gemini) y la sesión sigue abierta.
 *  - AMAZON.StopIntent / CancelIntent y el resto: cierran.
 */
import type { EventLog } from "../eventlog.ts";
import type { Messages } from "../services/messages.ts";
import type { AlexaEnvelope } from "./verify.ts";
import { emptyResponse, speak, speakAndClose, buildSsml } from "./response.ts";
import { soundbankUrl } from "@loro/protocol/sounds";
import { GeminiError, type Turn } from "./gemini.ts";
import type { ActiveAssistant } from "./assistant.ts";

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
  /** Modo conversación con Gemini: últimas preguntas y respuestas. */
  loroChat?: Turn[];
}

/**
 * Intents de pregunta libre y la palabra con la que empiezan sus frases de ejemplo.
 * AMAZON.SearchQuery exige una frase fija antes del slot; esa palabra no llega en
 * el slot, así que se vuelve a anteponer ("por qué" + "el cielo es azul").
 */
export const ASK_INTENTS: Record<string, string> = {
  PreguntaIntent: "",
  PorQueIntent: "por qué",
  QueIntent: "qué",
  QuienIntent: "quién",
  ComoIntent: "cómo",
  CualIntent: "cuál",
  CuandoIntent: "cuándo",
  DondeIntent: "dónde",
  CuantoIntent: "cuánto",
};
export const ASK_SLOT = "consulta";
const MAX_HISTORY = 3;

export const GREETING = "Hola. ¿Qué querés saber?";
const REPROMPT = "Preguntame lo que quieras, o decí listo para terminar.";

export interface AssistantSource {
  active(): Promise<ActiveAssistant | undefined>;
}

export function createSkillHandler(messages: Messages, flows: AnswerSink, log: EventLog, assistant?: AssistantSource) {
  const chat = (history: Turn[]) => ({ loroChat: history.slice(-MAX_HISTORY) });
  const listen = (text: string, history: Turn[] = []) => speak([{ text }], { keepOpen: true, reprompt: [{ text: REPROMPT }], session: chat(history) });

  return async function handle(env: AlexaEnvelope & { session?: { attributes?: QuestionSession } }) {
    const type = env.request?.type;
    const deviceId = env.context?.System?.device?.deviceId;
    const locale = env.request?.locale;
    const tag = deviceId?.slice(-8) ?? null;
    const attrs = env.session?.attributes ?? {};
    const ai = await assistant?.active().catch(() => undefined);
    const gemini = ai?.asker;

    if (type === "LaunchRequest") {
      if (!deviceId) return speakAndClose({ text: NO_MESSAGE_TEXT });
      const { speakerId, pairedNow } = await messages.resolveSpeaker(deviceId, locale);
      if (!speakerId) {
        log.add("alexa.launch", { device: tag, locale, delivered: 0, paired: false });
        // Las preguntas a Gemini no necesitan un parlante asociado.
        return gemini ? listen(GREETING) : speakAndClose({ text: NOT_PAIRED_TEXT });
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
        if (pairedNow) return speakAndClose({ text: "Listo, este dispositivo quedó asociado." });
        return gemini ? listen(GREETING) : speakAndClose({ text: NO_MESSAGE_TEXT });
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
      const history = Array.isArray(attrs.loroChat) ? attrs.loroChat.filter((t) => typeof t?.q === "string" && typeof t?.a === "string") : [];

      if (gemini && intent && intent in ASK_INTENTS) {
        const value = env.request?.intent?.slots?.[ASK_SLOT]?.value?.trim() ?? "";
        if (!value) return listen("No escuché la pregunta. ¿Qué querés saber?", history);
        const question = `${ASK_INTENTS[intent]} ${value}`.trim();
        const started = Date.now();
        try {
          const answer = await gemini.ask(question, history);
          log.add("alexa.ask", { device: tag, provider: ai!.provider, ok: true, ms: Date.now() - started, chars: answer.length, ...(gemini.searchRejected ? { searchRejected: gemini.searchRejected } : {}) });
          const cue = ai!.settings.cue;
          return speak([{ text: answer }, { text: ai!.settings.followUp }, ...(cue ? [{ audioUrl: soundbankUrl(cue) }] : [])], {
            keepOpen: true,
            reprompt: [{ text: REPROMPT }],
            session: chat([...history, { q: question, a: answer.slice(0, 600) }]),
          });
        } catch (e) {
          const kind = e instanceof GeminiError ? e.kind : "error";
          log.add("alexa.ask", { device: tag, provider: ai!.provider, ok: false, ms: Date.now() - started, error: kind, detail: (e as Error).message.slice(0, 120) }, "warn");
          const text = kind === "timeout" ? "La respuesta tardó demasiado. Probá de nuevo." : "No pude buscar la respuesta en este momento. Probá de nuevo en un rato.";
          return listen(text, history);
        }
      }
      if (gemini && (intent === "AMAZON.HelpIntent")) {
        return listen("Podés preguntarme cosas como: qué es la fotosíntesis, o por qué el cielo es azul. Para terminar, decí listo.", history);
      }
      if (gemini && intent === "AMAZON.FallbackIntent") {
        log.add("alexa.intent", { device: tag, intent, chat: history.length });
        return listen("No entendí. Probá empezando con qué, cómo, por qué o quiero saber.", history);
      }
      if (gemini && intent === "AMAZON.YesIntent" && !attrs.loroRunId) return listen("Dale, ¿qué querés saber?", history);
      log.add("alexa.intent", { device: tag, intent });
      if (intent === "AMAZON.StopIntent" || intent === "AMAZON.CancelIntent" || intent === "AMAZON.NoIntent") {
        return history.length ? speakAndClose({ text: "Chau." }) : emptyResponse();
      }
      return emptyResponse();
    }

    if (type === "SessionEndedRequest") {
      // Alexa explica por qué cerró: USER_INITIATED, EXCEEDED_MAX_REPROMPTS o ERROR (con error.type/message).
      const req = env.request as { reason?: unknown; error?: { type?: unknown; message?: unknown } } | undefined;
      log.add("alexa.session-ended", {
        device: tag,
        reason: String(req?.reason ?? ""),
        ...(req?.error ? { errorType: String(req.error.type ?? ""), errorMessage: String(req.error.message ?? "").slice(0, 200) } : {}),
      }, req?.reason === "ERROR" ? "warn" : "info");
      if (attrs.loroRunId && attrs.loroNodeId) await flows.answer(attrs.loroRunId, attrs.loroNodeId, "sin_respuesta");
      return emptyResponse();
    }

    log.add("alexa.request", { type, device: tag });
    return emptyResponse();
  };
}
