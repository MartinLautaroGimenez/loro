import { useEffect, useRef, useState } from "react";
import { SOUND_CATEGORIES, soundPreviewUrl } from "@loro/protocol/sounds";
import { api, fmtAgo } from "../api";
import { useAction, useLoad } from "../ui";

interface Settings {
  enabled: boolean;
  provider: "auto" | "openai" | "gemini";
  openaiModel: string;
  geminiModel: string;
  search: boolean;
  timeoutMs: number;
  followUp: string;
  cue: string | null;
}
interface Data {
  settings: Settings;
  keys: { openai: boolean; gemini: boolean };
  wouldUse: "openai" | "gemini" | null;
  active: { provider: string; model: string } | null;
  stats: { total: number; ok: number; avg_ms: number | null; p90_ms: number | null; max_ms: number | null };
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
  const where = e.kind === "assistant.test" ? "Prueba del panel" : "Pregunta en el Echo";
  const secs = typeof d.ms === "number" ? `${(d.ms / 1000).toFixed(1)} s` : "";
  return d.ok
    ? <>{where} · respondida en {secs}{d.searchRejected ? <span className="muted"> · sin búsqueda ({String(d.searchRejected)})</span> : null}</>
    : <span style={{ color: "var(--red)" }}>{where} · falló en {secs}: {String(d.detail ?? d.error ?? "")}</span>;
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
