/** Plantillas para crear un Flow en un clic. Se completan con el Speaker (y el Trigger) elegidos. */
export interface TemplateCtx { speaker: string; trigger?: string }
export interface FlowTemplate {
  id: string;
  name: string;
  description: string;
  needsTrigger?: boolean;
  build: (c: TemplateCtx) => { version: 1; nodes: unknown[]; edges: unknown[] };
}

const node = (id: string, type: string, x: number, y: number, data: Record<string, unknown> = {}) => ({ id, type, position: { x, y }, data });
const edge = (source: string, target: string, sourceHandle?: string) => ({ id: `${source}-${sourceHandle ?? "next"}-${target}`, source, target, ...(sourceHandle ? { sourceHandle } : {}) });

export const TEMPLATES: FlowTemplate[] = [
  {
    id: "vacio", name: "En blanco", description: "Solo el nodo Start.",
    build: () => ({ version: 1, nodes: [node("start", "start", 40, 120)], edges: [] }),
  },
  {
    id: "timbre", name: "Timbre", description: "Suena un timbre y avisa que hay alguien en la puerta.",
    build: ({ speaker }) => ({
      version: 1,
      nodes: [
        node("start", "start", 40, 120),
        node("sonido", "audio", 300, 120, { speaker, sound: "home/amzn_sfx_doorbell_chime_01" }),
        node("aviso", "speech", 560, 120, { speaker, text: "Hay una persona en la puerta." }),
      ],
      edges: [edge("start", "sonido"), edge("sonido", "aviso")],
    }),
  },
  {
    id: "recordatorio", name: "Recordatorio", description: "Un bip y un mensaje. Ideal para un Horario (por ejemplo, sacar la basura).",
    build: ({ speaker }) => ({
      version: 1,
      nodes: [
        node("start", "start", 40, 120),
        node("bip", "audio", 300, 120, { speaker, sound: "alarms/beeps_and_bloops/bell_01" }),
        node("mensaje", "speech", 560, 120, { speaker, text: "Recordatorio: hoy hay que sacar la basura." }),
      ],
      edges: [edge("start", "bip"), edge("bip", "mensaje")],
    }),
  },
  {
    id: "pregunta", name: "Pregunta sí o no", description: "Pregunta por el Echo y, si decís que sí, dispara un Routine Trigger.",
    needsTrigger: true,
    build: ({ speaker, trigger }) => ({
      version: 1,
      nodes: [
        node("start", "start", 40, 160),
        node("pregunta", "question", 300, 160, { speaker, text: "¿Querés que prenda la luz?", timeoutSeconds: 60 }),
        node("si", "routine_trigger", 580, 40, { trigger }),
        node("no", "speech", 580, 200, { speaker, text: "Bueno, no hago nada." }),
      ],
      edges: [edge("start", "pregunta"), edge("pregunta", "si", "si"), edge("pregunta", "no", "no")],
    }),
  },
  {
    id: "webhook", name: "Aviso por webhook", description: "Dice el campo \"mensaje\" del JSON que llega por /v1/hook.",
    build: ({ speaker }) => ({
      version: 1,
      nodes: [
        node("start", "start", 40, 120),
        node("aviso", "speech", 300, 120, { speaker, text: "{{hook.mensaje}}" }),
      ],
      edges: [edge("start", "aviso")],
    }),
  },
];
