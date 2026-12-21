import { useEffect, useRef, useState } from "react";
import { SOUND_CATEGORIES, soundPreviewUrl } from "@loro/protocol/sounds";
import { api, fmtAgo } from "../api";
import { Modal, useAction, useLoad } from "../ui";
import { EntityPicker, SERVICES } from "../ha";

interface Settings {
  enabled: boolean;
  provider: "auto" | "openai" | "gemini";
  openaiModel: string;
  geminiModel: string;
  search: boolean;
  timeoutMs: number;
  followUp: string;
  cue: string | null;
  memory: string;
  dailyMaxQuestions: number | null;
  monthlyBudgetUsd: number | null;
}
interface Data {
  settings: Settings;
  keys: { openai: boolean; gemini: boolean };
  wouldUse: "openai" | "gemini" | null;
  active: { provider: string; model: string } | null;
  stats: { total: number; ok: number; avg_ms: number | null; p90_ms: number | null; max_ms: number | null };
  usage: { today: number; month: number; monthCostUsd: number; unpriced: number };
  recent: Array<{ id: number; at: string; level: string; kind: string; data: Record<string, unknown> }>;
}

const PROVIDER = { openai: "OpenAI", gemini: "Gemini", test: "Prueba" } as Record<string, string>;
const CUES = SOUND_CATEGORIES.find((c) => c.id === "bips")?.sounds.filter((s) => s.seconds <= 1.5) ?? [];
const END_REASON: Record<string, string> = {
  USER_INITIATED: "La cerraste vos",
  EXCEEDED_MAX_REPROMPTS: "Nadie respondió y se cerró sola",
  ERROR: "Error de Alexa",
};

export function Assistant() {
  const { data, error, reload } = useLoad<Data>("/admin/api/assistant", 15000);
  const [form, setForm] = useState<Settings | null>(null);
  const save = useAction();
  useEffect(() => { if (data && !form) setForm(data.settings); }, [data, form]);

  if (error) return <div className="notice err">{error}</div>;
  if (!data || !form) return <p className="muted">Cargando…</p>;

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setForm({ ...form, [k]: v });
  const dirty = JSON.stringify(form) !== JSON.stringify(data.settings);
  const noKeys = !data.keys.openai && !data.keys.gemini;

  return (
    <>
      <div className="spread">
        <div>
          <h1>Asistente</h1>
          <p className="lead" style={{ margin: 0 }}>Preguntas libres a "mi loro", respondidas con OpenAI o Gemini.</p>
        </div>
        {data.active
          ? <span className="pill ok">Activo · {PROVIDER[data.active.provider]} · <span className="mono">{data.active.model}</span></span>
          : <span className="pill warn">{!data.settings.enabled ? "Apagado" : "Falta la clave"}</span>}
      </div>

      {noKeys && (
        <div className="notice err">
          No hay ninguna clave cargada. Agregá <code>OPENAI_API_KEY</code> o <code>GEMINI_API_KEY</code> en Railway → servicio <b>loro</b> → <b>Variables</b>. Las claves nunca se cargan en este panel.
        </div>
      )}

      <div className="grid two">
        <AskBox enabled={!!data.active} onDone={reload} />

        <div className="card">
          <h2>Últimos 7 días</h2>
          <div className="grid cols" style={{ gridTemplateColumns: "repeat(3, 1fr)", marginBottom: 10 }}>
            <div><div className="stat">{data.stats.total}</div><div className="stat-label">Preguntas</div></div>
            <div><div className="stat">{data.stats.total ? Math.round((data.stats.ok / data.stats.total) * 100) : 0}%</div><div className="stat-label">Respondidas</div></div>
            <div><div className="stat">{data.stats.avg_ms != null ? `${(data.stats.avg_ms / 1000).toFixed(1)} s` : "—"}</div><div className="stat-label">Demora promedio</div></div>
          </div>
          <p className="small" style={{ marginTop: 0 }}>
            Hoy: <b>{data.usage.today}</b>{data.settings.dailyMaxQuestions ? ` de ${data.settings.dailyMaxQuestions}` : ""} preguntas ·
            Este mes: <b>{data.usage.month}</b> · gasto estimado <b>US$ {data.usage.monthCostUsd.toFixed(3)}</b>
            {data.settings.monthlyBudgetUsd ? ` de ${data.settings.monthlyBudgetUsd.toFixed(2)}` : ""}
            {data.usage.unpriced > 0 && <span className="muted"> ({data.usage.unpriced} sin precio conocido)</span>}
          </p>
          {data.stats.p90_ms != null && (
            <p className="small muted">El 90% respondió en menos de {(data.stats.p90_ms / 1000).toFixed(1)} s (máximo {((data.stats.max_ms ?? 0) / 1000).toFixed(1)} s). Límite actual: {(data.settings.timeoutMs / 1000).toFixed(1)} s.</p>
          )}
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <h2>Ajustes</h2>
        {save.banner}
        <form onSubmit={async (e) => {
          e.preventDefault();
          const r = (await save.run(() => api<{ settings: Settings }>("PUT", "/admin/api/assistant", form), "Ajustes guardados.")) as { settings: Settings } | undefined;
          if (r) { setForm(r.settings); await reload(); }
        }}>
          <label className="check">
            <input type="checkbox" checked={form.enabled} onChange={(e) => set("enabled", e.target.checked)} />
            Responder preguntas libres
            <small className="muted"> Apagado, "mi loro" solo entrega mensajes y se cierra.</small>
          </label>

          <div className="grid two">
            <label className="field">Proveedor
              <select value={form.provider} onChange={(e) => set("provider", e.target.value as Settings["provider"])}>
                <option value="auto">Automático (OpenAI si hay clave; si no, Gemini)</option>
                <option value="openai">OpenAI {data.keys.openai ? "" : "— sin clave"}</option>
                <option value="gemini">Gemini {data.keys.gemini ? "" : "— sin clave"}</option>
              </select>
              <small>Claves cargadas: OpenAI {data.keys.openai ? "✓" : "✗"} · Gemini {data.keys.gemini ? "✓" : "✗"}</small>
            </label>
            <label className="field">Tiempo máximo de respuesta: {(form.timeoutMs / 1000).toFixed(1)} s
              <input type="range" min={2000} max={7500} step={250} value={form.timeoutMs} onChange={(e) => set("timeoutMs", Number(e.target.value))} />
              <small>Si tarda más, Loro avisa y vuelve a escuchar. Alexa no espera mucho más de 8 s.</small>
            </label>
            <label className="field">Modelo de OpenAI
              <input className="mono" value={form.openaiModel} onChange={(e) => set("openaiModel", e.target.value)} />
              <small><code>gpt-6-luna</code> es el más barato con búsqueda web.</small>
            </label>
            <label className="field">Modelo de Gemini
              <input className="mono" value={form.geminiModel} onChange={(e) => set("geminiModel", e.target.value)} />
              <small><code>gemini-helium</code> es el más rápido.</small>
            </label>
          </div>

          <label className="check">
            <input type="checkbox" checked={form.search} onChange={(e) => set("search", e.target.checked)} />
            Buscar en internet para datos actuales
            <small className="muted"> OpenAI cobra 1 centavo de dólar por búsqueda; en Gemini requiere facturación activada.</small>
          </label>

          <label className="field">Memoria de la casa
            <small>Datos fijos que el asistente puede usar para responder: "la clave del wifi de invitados es…", "el cumple de mamá es el 3 de mayo".
              Se mandan a {data.wouldUse === "gemini" ? "Gemini" : "OpenAI"} en cada pregunta: no pongas contraseñas importantes ni datos bancarios.</small>
            <textarea rows={4} maxLength={2000} value={form.memory} onChange={(e) => set("memory", e.target.value)} />
            <small>{form.memory.length} / 2000</small>
          </label>

          <div className="grid two">
            <label className="field">Máximo de preguntas por día
              <input type="number" min={1} max={10000} placeholder="Sin límite" value={form.dailyMaxQuestions ?? ""}
                onChange={(e) => set("dailyMaxQuestions", e.target.value ? Math.max(1, Math.round(Number(e.target.value))) : null)} />
              <small>Cuenta las del Echo y las pruebas del panel. Se reinicia a la medianoche de Argentina.</small>
            </label>
            <label className="field">Gasto máximo por mes (US$)
              <input type="number" min={0.01} max={1000} step={0.01} placeholder="Sin límite" value={form.monthlyBudgetUsd ?? ""}
                onChange={(e) => set("monthlyBudgetUsd", e.target.value ? Number(e.target.value) : null)} />
              <small>Estimado con los precios publicados de <code>gpt-6-luna</code> (Gemini no se estima). No reemplaza el límite de tu cuenta de OpenAI.</small>
            </label>
          </div>

          <div className="grid two">
            <label className="field">Frase después de cada respuesta
              <input value={form.followUp} maxLength={120} onChange={(e) => set("followUp", e.target.value)} />
            </label>
            <CuePicker value={form.cue} onChange={(v) => set("cue", v)} />
          </div>

          <div className="row">
            <button className="btn primary" disabled={!dirty || save.busy}>Guardar</button>
            {dirty && <button type="button" className="btn" onClick={() => setForm(data.settings)}>Descartar</button>}
          </div>
        </form>
      </div>

      <ActionsCard />

      <div className="grid two" style={{ marginTop: 16 }}>
        <UsageCard />
        <div className="card">
          <h2>Actividad reciente</h2>
          {data.recent.length === 0 ? <p className="muted small">Todavía no hay preguntas.</p> : (
            <div className="table-wrap">
              <table>
                <tbody>
                  {data.recent.map((e) => (
                    <tr key={e.id}>
                      <td className="small muted" style={{ whiteSpace: "nowrap" }}>{fmtAgo(e.at)}</td>
                      <td className="small">{describe(e)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function describe(e: Data["recent"][number]) {
  const d = e.data;
  if (e.kind === "alexa.session-ended") {
    const r = String(d.reason ?? "");
    return <>Fin de la conversación: {END_REASON[r] ?? r}{d.errorType ? <span className="muted"> ({String(d.errorType)})</span> : null}</>;
  }
  if (e.kind === "alexa.action") {
    if (d.asked) return <>Acción "{String(d.action)}": preguntó si confirmar</>;
    return d.ok
      ? <>Acción "{String(d.action)}" hecha</>
      : <span style={{ color: "var(--red)" }}>Acción{d.action ? ` "${String(d.action)}"` : ""}: {String(d.detail ?? "falló")}</span>;
  }
  const where = e.kind === "assistant.test" ? "Prueba del panel" : "Pregunta en el Echo";
  const secs = typeof d.ms === "number" ? `${(d.ms / 1000).toFixed(1)} s` : "";
  return d.ok
    ? <>{where} · respondida en {secs}{typeof d.costUsd === "number" ? ` · US$ ${d.costUsd.toFixed(4)}` : ""}{d.searchRejected ? <span className="muted"> · sin búsqueda ({String(d.searchRejected)})</span> : null}</>
    : <span style={{ color: "var(--red)" }}>{where} · {d.error === "limit" ? `cortada por el límite ${d.detail === "daily" ? "diario" : "mensual"}` : `falló en ${secs}: ${String(d.detail ?? d.error ?? "")}`}</span>;
}

function AskBox({ enabled, onDone }: { enabled: boolean; onDone: () => void }) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<{ answer: string; ms: number; provider: string; model: string } | null>(null);
  const act = useAction();
  return (
    <div className="card">
      <h2>Probar</h2>
      <p className="small muted">Pregunta lo mismo que respondería el Echo, sin usar Alexa.</p>
      <form className="row" onSubmit={async (e) => {
        e.preventDefault();
        setRes(null);
        const r = (await act.run(() => api("POST", "/admin/api/assistant/ask", { question: q }))) as { answer: string; ms: number; provider: string; model: string } | undefined;
        if (r) setRes(r);
        onDone();
      }}>
        <input style={{ flex: 1 }} value={q} placeholder="¿Quién ganó el último Mundial?" maxLength={300} onChange={(e) => setQ(e.target.value)} disabled={!enabled} />
        <button className="btn primary" disabled={!enabled || act.busy || q.trim().length < 2}>{act.busy ? "Pensando…" : "Preguntar"}</button>
      </form>
      {act.banner}
      {res && (
        <div className="notice ok" style={{ marginTop: 10 }}>
          {res.answer}
          <div className="small muted" style={{ marginTop: 6 }}>{PROVIDER[res.provider]} · <span className="mono">{res.model}</span> · {(res.ms / 1000).toFixed(1)} s</div>
        </div>
      )}
    </div>
  );
}

function CuePicker({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => audio.current?.pause(), []);
  const play = () => {
    if (!value) return;
    audio.current?.pause();
    audio.current = new Audio(soundPreviewUrl(value));
    void audio.current.play().catch(() => {});
  };
  return (
    <label className="field">Sonido de "sigo escuchando"
      <div className="row">
        <select style={{ flex: 1 }} value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">Ninguno</option>
          {CUES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <button type="button" className="btn small" onClick={play} disabled={!value}>▶</button>
      </div>
      <small>Suena al final de cada respuesta, cuando el micrófono queda abierto.</small>
    </label>
  );
}

function UsageCard() {
  const act = useAction();
  const copy = () => act.run(async () => {
    const model = await api("GET", "/admin/api/assistant/interaction-model");
    await navigator.clipboard.writeText(JSON.stringify(model, null, 2));
  }, "Copiado. Pegalo en la consola de Alexa.");
  return (
    <div className="card">
      <h2>Cómo usarlo con Alexa</h2>
      <ul className="small" style={{ paddingLeft: 18, lineHeight: 1.7 }}>
        <li><b>"Alexa, pregúntale a mi loro</b> quién ganó Masterchef<b>"</b></li>
        <li><b>"Alexa, abre mi loro"</b> y después preguntá directo. Al terminar cada respuesta, el micrófono queda abierto unos 8 segundos para la siguiente.</li>
        <li>La pregunta tiene que empezar con <i>qué, quién, cómo, cuál, cuándo, dónde, cuánto, por qué, quiero saber, dime</i> o <i>cuéntame</i>.</li>
        <li>Acciones: <b>"Alexa, pídele a mi loro que prenda</b> la luz del patio<b>"</b>. Sirven <i>prende, enciende, apaga, activa, ejecuta, abre</i> y <i>cierra</i>.</li>
        <li>Para terminar: <i>listo, nada más, gracias, chau</i> o <i>eso es todo</i>.</li>
      </ul>
      <p className="small muted">
        Alexa no deja que una skill escuche todo el tiempo ni le pasa preguntas sin que digas "mi loro": esa función de Amazon es solo para skills publicadas en inglés.
      </p>
      <h3 style={{ marginBottom: 4 }}>Modelo de interacción</h3>
      <p className="small muted" style={{ marginTop: 0 }}>
        Si cambia, copialo y pegalo en la consola de Alexa → <b>Build</b> → <b>Interaction Model</b> → <b>JSON Editor</b> → <b>Save</b> → <b>Build skill</b>.
      </p>
      {act.banner}
      <button className="btn" onClick={copy} disabled={act.busy}>Copiar JSON</button>
    </div>
  );
}

export interface ActionRow { id: string; name: string; phrases: string[]; kind: "trigger" | "flow" | "ha"; target: string; confirm: boolean; enabled: boolean }

function ActionsCard() {
  const { data, reload } = useLoad<{ actions: ActionRow[] }>("/admin/api/actions");
  const trig = useLoad<{ triggers: Array<{ slug: string; name: string }> }>("/admin/api/triggers");
  const flows = useLoad<{ flows: Array<{ slug: string; name: string }> }>("/admin/api/flows");
  const [edit, setEdit] = useState<ActionRow | "new" | null>(null);
  const [probe, setProbe] = useState("");
  const [probeRes, setProbeRes] = useState<string | null>(null);
  const act = useAction();
  const list = data?.actions ?? [];
  const targetName = (a: ActionRow) =>
    a.kind === "ha" ? a.target : (a.kind === "trigger" ? trig.data?.triggers : flows.data?.flows)?.find((x) => x.slug === a.target)?.name ?? a.target;
  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div className="spread">
        <div>
          <h2 style={{ margin: 0 }}>Acciones por voz</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>Frases que disparan un Routine Trigger o un Flow. No usan IA ni gastan créditos.</p>
        </div>
        <button className="btn primary small" onClick={() => setEdit("new")}>Nueva acción</button>
      </div>
      {act.banner}
      {list.length === 0 ? (
        <p className="small muted">Todavía no hay acciones. Ejemplo: "Prender la luz del patio", frase <i>prender luz patio</i>, Trigger "Luz patio".</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Acción</th><th>Frases</th><th>Hace</th><th /></tr></thead>
            <tbody>
              {list.map((a) => (
                <tr key={a.id} style={a.enabled ? undefined : { opacity: 0.55 }}>
                  <td><b>{a.name}</b>{a.confirm && <div className="small muted">pide confirmación</div>}</td>
                  <td className="small">{a.phrases.map((p) => <span key={p} className="pill" style={{ margin: "0 4px 4px 0" }}>{p}</span>)}</td>
                  <td className="small">{a.kind === "trigger" ? "Trigger" : a.kind === "ha" ? "Home Assistant" : "Flow"} <b className={a.kind === "ha" ? "mono" : ""}>{targetName(a)}</b></td>
                  <td className="actions">
                    <button className="btn small" onClick={() => setEdit(a)}>Editar</button>
                    <button className="btn small danger" onClick={() => confirm(`¿Borrar "${a.name}"?`) &&
                      act.run(async () => { await api("DELETE", `/admin/api/actions/${a.id}`); await reload(); }, "Acción borrada.")}>Borrar</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form className="row" style={{ marginTop: 10 }} onSubmit={async (e) => {
        e.preventDefault();
        const r = (await act.run(() => api("POST", "/admin/api/actions/match", { text: probe }))) as { action: { name: string } | null } | undefined;
        if (r) setProbeRes(r.action ? `→ ${r.action.name}` : "→ ninguna acción");
      }}>
        <input style={{ flex: 1 }} placeholder='Probar una frase: "enciende la luz del patio"' value={probe} onChange={(e) => { setProbe(e.target.value); setProbeRes(null); }} />
        <button className="btn small" disabled={!probe.trim()}>Probar</button>
        {probeRes && <span className="small"><b>{probeRes}</b></span>}
      </form>
      {edit && (
        <ActionForm action={edit === "new" ? undefined : edit} triggers={trig.data?.triggers ?? []} flows={flows.data?.flows ?? []}
          onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await reload(); }} />
      )}
    </div>
  );
}

export function ActionForm({ action, initial, triggers, flows, onClose, onSaved }: {
  action?: ActionRow; initial?: Partial<ActionRow>; triggers: Array<{ slug: string; name: string }>; flows: Array<{ slug: string; name: string }>;
  onClose: () => void; onSaved: () => void;
}) {
  const init = action ?? initial;
  const [name, setName] = useState(init?.name ?? "");
  const [phrases, setPhrases] = useState(init?.phrases?.join("\n") ?? "");
  const [kind, setKind] = useState<ActionRow["kind"]>(init?.kind ?? "trigger");
  const [target, setTarget] = useState(init?.target ?? "");
  const [confirmIt, setConfirmIt] = useState(init?.confirm ?? true);
  const [enabled, setEnabled] = useState(action?.enabled ?? true);
  const act = useAction();
  const options = kind === "trigger" ? triggers : flows;
  const sel = kind === "ha" ? target : target && options.some((o) => o.slug === target) ? target : options[0]?.slug ?? "";
  return (
    <Modal title={action ? `Editar ${action.name}` : "Nueva acción"} onClose={onClose}>
      {act.banner}
      <form onSubmit={async (e) => {
        e.preventDefault();
        const body = { name, phrases: phrases.split("\n").map((p) => p.trim()).filter(Boolean), kind, target: sel, confirm: confirmIt, enabled };
        const ok = await act.run(() => action ? api("PUT", `/admin/api/actions/${action.id}`, body) : api("POST", "/admin/api/actions", body));
        if (ok) onSaved();
      }}>
        <label className="field">Nombre<small>Así lo pregunta Alexa al confirmar: "¿{name || "Prender la luz del patio"}?"</small>
          <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} required placeholder="prender la luz del patio" /></label>
        <label className="field">Frases (una por línea)
          <small>Basta con las palabras clave: todas tienen que aparecer en lo que digas. Los verbos se igualan solos
            (prende = enciende = prender), y "el", "la", "de", "por favor" se ignoran.</small>
          <textarea rows={3} value={phrases} onChange={(e) => setPhrases(e.target.value)} required placeholder={"prender luz patio\nencender luces del fondo"} /></label>
        <div className="grid two">
          <label className="field">Hace
            <select value={kind} onChange={(e) => { setKind(e.target.value as ActionRow["kind"]); setTarget(""); }}>
              <option value="trigger">Routine Trigger</option><option value="flow">Flow</option><option value="ha">Home Assistant</option>
            </select></label>
          {kind === "ha" ? <EntityPicker value={target} onChange={setTarget} domains={Object.keys(SERVICES)} />
            : <label className="field">{kind === "trigger" ? "Trigger" : "Flow"}
            <select value={sel} onChange={(e) => setTarget(e.target.value)} required>
              {options.map((o) => <option key={o.slug} value={o.slug}>{o.name}</option>)}
            </select></label>}
        </div>
        {kind === "ha" && <p className="small muted" style={{ marginTop: 0 }}>
          El verbo que digas decide qué hace: «prendé» / «activá» / «abrí» la prenden o abren, «apagá» / «cerrá» la apagan o cierran.
          Sin verbo, alterna. Ej.: «Alexa, pedile a mi loro que apague {name || "la luz del living"}».</p>}
        <label className="check"><input type="checkbox" checked={confirmIt} onChange={(e) => setConfirmIt(e.target.checked)} /> Pedir confirmación antes ("¿…?" → sí / no)
          <small className="muted">Recomendado para cosas que no querés que pasen por error (portón, alarma).</small></label>
        <label className="check"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Activa</label>
        <button className="btn primary" disabled={act.busy || !sel}>Guardar</button>
      </form>
    </Modal>
  );
}
