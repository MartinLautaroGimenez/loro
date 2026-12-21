/**
 * Acciones por voz: "prendé la luz del patio" → Routine Trigger o Flow.
 * La coincidencia es por palabras (sin IA): todas las palabras de una frase de la acción
 * tienen que estar en lo que se dijo. Los verbos se llevan a una forma común.
 */
import { z } from "zod";
import type { Db } from "../db/pool.ts";
import { HttpError, notFound } from "../http/errors.ts";
import type { BridgeHub } from "../bridge.ts";
import type { FlowEngine } from "../flows/engine.ts";
import type { Registry } from "./registry.ts";
import { triggerEndpoint } from "./registry.ts";
import { HaEntityId } from "@loro/protocol";
import { HomeAssistant, verbIn } from "./homeassistant.ts";

export const ActionInput = z.object({
  name: z.string().trim().min(1).max(60),
  phrases: z.array(z.string().trim().min(2).max(80)).min(1).max(10),
  kind: z.enum(["trigger", "flow", "ha"]),
  /** Slug del Trigger/Flow, o entidad de Home Assistant ("light.living"). */
  target: z.string().max(120),
  confirm: z.boolean().default(true),
  enabled: z.boolean().default(true),
}).strict().superRefine((a, c) => {
  const ok = a.kind === "ha" ? HaEntityId.safeParse(a.target).success : /^[a-z0-9][a-z0-9-]{1,40}$/.test(a.target);
  if (!ok) c.addIssue({ code: "custom", path: ["target"], message: a.kind === "ha" ? "entidad de Home Assistant inválida (dominio.nombre)" : "slug inválido" });
});

export interface Action {
  id: string;
  name: string;
  phrases: string[];
  kind: "trigger" | "flow" | "ha";
  target: string;
  confirm: boolean;
  enabled: boolean;
}

const VERBS: Array<[string, string[]]> = [
  ["prender", ["prende", "prendé", "prender", "prendo", "prendas", "prendan", "enciende", "encendé", "encender", "enciendo", "enciendas", "encienda", "prenda"]],
  ["apagar", ["apaga", "apagá", "apagar", "apago", "apagues", "apague"]],
  ["activar", ["activa", "activá", "activar", "activo", "actives", "active", "ejecuta", "ejecutá", "ejecutar", "ejecutes", "ejecute", "corre", "corré", "correr", "inicia", "iniciá", "iniciar"]],
  ["abrir", ["abre", "abrí", "abrir", "abro", "abras", "abra"]],
  ["cerrar", ["cierra", "cerrá", "cerrar", "cierro", "cierres", "cierre"]],
];
const CANON = new Map<string, string>();
for (const [canon, forms] of VERBS) for (const f of forms) CANON.set(strip(f), canon);
const STOP = new Set(["el", "la", "los", "las", "de", "del", "que", "si", "por", "favor", "a", "al", "un", "una", "mi", "me", "lo", "le", "y", "en", "porfa", "puedes", "podes", "podrias"]);

function strip(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export function tokens(s: string): string[] {
  return strip(s)
    .replace(/[^a-z0-9ñ\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w))
    .map((w) => CANON.get(w) ?? w);
}

/** La acción cuya frase más larga está entera en el texto, o undefined. */
export function matchAction(text: string, actions: Action[]): Action | undefined {
  const said = new Set(tokens(text));
  let best: { a: Action; n: number } | undefined;
  for (const a of actions) {
    if (!a.enabled) continue;
    for (const p of a.phrases) {
      const need = tokens(p);
      if (need.length && need.every((w) => said.has(w)) && (!best || need.length > best.n)) best = { a, n: need.length };
    }
  }
  return best?.a;
}

export class Actions {
  private ha: HomeAssistant;

  constructor(private db: Db, private registry: Registry, private bridge: BridgeHub, private flows: FlowEngine) {
    this.ha = new HomeAssistant(bridge);
  }

  async list(): Promise<Action[]> {
    return (await this.db.query<Action>(`SELECT * FROM actions ORDER BY name`)).rows;
  }

  async get(id: string): Promise<Action> {
    const { rows } = await this.db.query<Action>(`SELECT * FROM actions WHERE id::text = $1`, [id]);
    if (!rows[0]) throw notFound("La acción");
    return rows[0];
  }

  private async checkTarget(kind: string, target: string) {
    if (kind === "trigger") await this.registry.trigger(target);
    else if (kind === "flow") await this.flows.getFlow(target);
    // "ha": la entidad se valida al ejecutar (loro-casa puede estar desconectado al guardar).
  }

  async save(input: z.infer<typeof ActionInput>, id?: string): Promise<Action> {
    await this.checkTarget(input.kind, input.target);
    const vals = [input.name, input.phrases, input.kind, input.target, input.confirm, input.enabled];
    const { rows } = id
      ? await this.db.query<Action>(
          `UPDATE actions SET name=$1, phrases=$2, kind=$3, target=$4, confirm=$5, enabled=$6, updated_at=now() WHERE id::text=$7 RETURNING *`,
          [...vals, id],
        )
      : await this.db.query<Action>(
          `INSERT INTO actions (name, phrases, kind, target, confirm, enabled) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
          vals,
        );
    if (!rows[0]) throw notFound("La acción");
    return rows[0];
  }

  async remove(id: string) {
    const { rowCount } = await this.db.query(`DELETE FROM actions WHERE id::text = $1`, [id]);
    if (!rowCount) throw notFound("La acción");
  }

  async match(text: string): Promise<Action | undefined> {
    return matchAction(text, await this.list());
  }

  /** Ejecuta la acción. `said` es lo que se dijo: para HA, el verbo elige el servicio. */
  async run(a: Action, source: string, said?: string): Promise<void> {
    if (a.kind === "ha") {
      await this.ha.turn(a.target, said ? verbIn(tokens(said)) : undefined);
      return;
    }
    if (a.kind === "trigger") {
      const t = await this.registry.trigger(a.target);
      await this.bridge.activate(triggerEndpoint(t.slug), 10_000);
    } else {
      await this.flows.startRun(a.target, {}, source);
    }
  }
}

export { HttpError };
