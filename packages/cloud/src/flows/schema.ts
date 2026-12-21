/**
 * Definición de un Flow (JSON versionado). Formato compatible con React Flow:
 *   { version: 1, nodes: [{ id, type, position?, data }], edges: [{ id?, source, sourceHandle?, target }] }
 *
 * Reglas:
 *  - exactamente un nodo "start";
 *  - cada salida (nodo + handle) conecta como máximo con un nodo;
 *  - sin ciclos (evita bucles infinitos) y como máximo MAX_NODES nodos;
 *  - además, el motor corta cualquier ejecución que supere MAX_STEPS pasos.
 */
import { z } from "zod";
import { Slug, Voice } from "../services/registry.ts";
import { SOUNDS } from "@loro/protocol/sounds";

/** Sonido de la biblioteca de Alexa: solo ids del catálogo. */
export const SoundId = z.string().refine((id) => SOUNDS.has(id), { message: "sonido desconocido" });

export const MAX_NODES = 100;
export const MAX_STEPS = 200;

const Template = z.string().max(2000);
const Pos = z.object({ x: z.number(), y: z.number() }).optional();
const Id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const base = { id: Id, position: Pos };

export const StartNode = z.object({ ...base, type: z.literal("start"), data: z.object({}).passthrough().default({}) });
export const SpeechNode = z.object({
  ...base,
  type: z.literal("speech"),
  data: z.object({ speaker: Slug, text: Template.min(1), voice: Voice.nullish() }),
});
export const AudioNode = z.object({
  ...base,
  type: z.literal("audio"),
  data: z
    .object({
      speaker: Slug,
      // Un MP3 propio por HTTPS o un sonido de la biblioteca de Alexa.
      url: z.string().max(2000).regex(/^https:\/\//, "la URL de audio tiene que ser https").optional(),
      sound: SoundId.optional(),
    })
    .refine((d) => !!d.url !== !!d.sound, { message: "elegí un sonido de la biblioteca o una URL de audio (uno de los dos)" }),
});
export const RoutineTriggerNode = z.object({ ...base, type: z.literal("routine_trigger"), data: z.object({ trigger: Slug }) });
export const WaitNode = z.object({ ...base, type: z.literal("wait"), data: z.object({ seconds: z.number().min(0.1).max(3600) }) });
export const SetVariableNode = z.object({
  ...base,
  type: z.literal("set_variable"),
  data: z.object({
    name: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,40}$/),
    value: Template,
    scope: z.enum(["run", "global"]).default("run"),
  }),
});
export const QuestionNode = z.object({
  ...base,
  type: z.literal("question"),
  data: z.object({
    speaker: Slug,
    text: Template.min(1),
    voice: Voice.nullish(),
    /** Espera total por la respuesta, contada desde que se activa el Speaker. */
    timeoutSeconds: z.number().int().min(15).max(300).default(60),
  }),
});
export const ConditionNode = z.object({
  ...base,
  type: z.literal("condition"),
  data: z.object({
    left: Template,
    op: z.enum(["eq", "neq", "contains", "gt", "lt", "empty", "not_empty"]),
    right: Template.default(""),
  }),
});
export const WebRequestNode = z.object({
  ...base,
  type: z.literal("web_request"),
  data: z.object({
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
    url: Template.min(1),
    headers: z.record(z.string().regex(/^[A-Za-z0-9-]{1,64}$/), Template).default({}),
    body: Template.optional(),
    saveAs: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,40}$/).optional(),
    timeoutSeconds: z.number().min(1).max(15).default(10),
  }),
});

const VarName = z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,40}$/);
/** Controlar una entidad de Home Assistant (vía loro-casa). Sin servicio: alterna. */
export const HaCallNode = z.object({
  ...base,
  type: z.literal("ha_call"),
  data: z.object({
    /** "light.living" o una plantilla que dé eso. */
    entity: Template.min(1).max(200),
    service: z.string().regex(/^[a-z0-9_]{1,64}$/).optional(),
    /** Datos extra en JSON (plantilla), por ejemplo {"brightness_pct": 40}. */
    data: Template.optional(),
  }),
});
/** Leer el estado de una entidad y guardarlo en una variable: {{var.state}}, {{var.attributes.x}}. */
export const HaStateNode = z.object({
  ...base,
  type: z.literal("ha_state"),
  data: z.object({ entity: Template.min(1).max(200), saveAs: VarName }),
});

export const FlowNode = z.discriminatedUnion("type", [
  StartNode, SpeechNode, AudioNode, RoutineTriggerNode, WaitNode, SetVariableNode, QuestionNode, ConditionNode, WebRequestNode,
  HaCallNode, HaStateNode,
]);
export type FlowNode = z.infer<typeof FlowNode>;
export type NodeType = FlowNode["type"];

/** Salidas (handles) de cada tipo. "next" es la salida única por defecto. */
export const HANDLES: Record<NodeType, string[]> = {
  start: ["next"],
  speech: ["next"],
  audio: ["next"],
  routine_trigger: ["next"],
  wait: ["next"],
  set_variable: ["next"],
  question: ["si", "no", "sin_respuesta"],
  condition: ["true", "false"],
  web_request: ["ok", "error"],
  ha_call: ["ok", "error"],
  ha_state: ["ok", "error"],
};

export const FlowEdge = z.object({
  id: z.string().max(128).optional(),
  source: Id,
  sourceHandle: z.string().max(32).nullish(),
  target: Id,
});

export const FlowDefinition = z.object({
  version: z.literal(1).default(1),
  nodes: z.array(FlowNode).min(1).max(MAX_NODES),
  edges: z.array(FlowEdge).max(MAX_NODES * 3),
});
export type FlowDefinition = z.infer<typeof FlowDefinition>;

export interface Graph {
  def: FlowDefinition;
  nodes: Map<string, FlowNode>;
  /** `${source}:${handle}` -> target */
  next: Map<string, string>;
  start: string;
}

export class FlowValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(issues.join("; "));
  }
}

/** Valida estructura y semántica. Devuelve el grafo listo para ejecutar. */
export function validateFlow(input: unknown): Graph {
  const parsed = FlowDefinition.safeParse(input);
  if (!parsed.success) throw new FlowValidationError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  const def = parsed.data;
  const issues: string[] = [];
  const nodes = new Map<string, FlowNode>();
  for (const n of def.nodes) {
    if (nodes.has(n.id)) issues.push(`nodo repetido: ${n.id}`);
    nodes.set(n.id, n);
  }
  const starts = def.nodes.filter((n) => n.type === "start");
  if (starts.length !== 1) issues.push("tiene que haber exactamente un nodo Start");

  const next = new Map<string, string>();
  for (const e of def.edges) {
    const src = nodes.get(e.source);
    if (!src) { issues.push(`conexión desde un nodo inexistente: ${e.source}`); continue; }
    if (!nodes.has(e.target)) { issues.push(`conexión hacia un nodo inexistente: ${e.target}`); continue; }
    const handle = e.sourceHandle ?? "next";
    if (!HANDLES[src.type].includes(handle)) { issues.push(`el nodo ${src.id} no tiene la salida "${handle}"`); continue; }
    const key = `${e.source}:${handle}`;
    if (next.has(key)) issues.push(`la salida "${handle}" de ${src.id} está conectada más de una vez`);
    next.set(key, e.target);
    if (nodes.get(e.target)!.type === "start") issues.push("no se puede conectar hacia Start");
  }

  // Ciclos: DFS con colores.
  const color = new Map<string, 0 | 1 | 2>();
  const visit = (id: string): boolean => {
    color.set(id, 1);
    for (const h of HANDLES[nodes.get(id)!.type]) {
      const t = next.get(`${id}:${h}`);
      if (!t) continue;
      const c = color.get(t) ?? 0;
      if (c === 1) return true;
      if (c === 0 && visit(t)) return true;
    }
    color.set(id, 2);
    return false;
  };
  for (const id of nodes.keys()) {
    if ((color.get(id) ?? 0) === 0 && visit(id)) {
      issues.push("el Flow tiene un ciclo");
      break;
    }
  }

  if (issues.length) throw new FlowValidationError(issues);
  return { def, nodes, next, start: starts[0]!.id };
}

/** Speakers, triggers referenciados (para validar que existan al guardar). */
export function references(g: Graph): { speakers: Set<string>; triggers: Set<string> } {
  const speakers = new Set<string>();
  const triggers = new Set<string>();
  for (const n of g.nodes.values()) {
    if (n.type === "speech" || n.type === "audio" || n.type === "question") speakers.add(n.data.speaker);
    if (n.type === "routine_trigger") triggers.add(n.data.trigger);
  }
  return { speakers, triggers };
}
