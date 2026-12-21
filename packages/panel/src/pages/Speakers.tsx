import { useState } from "react";
import { api, fmtAgo } from "../api";
import { Link } from "../router";
import { KIND_LABEL, Modal, useAction, useLoad } from "../ui";

interface Speaker {
  id: string; slug: string; name: string; endpoint_kind: string; voice: string | null; endpoint: string;
  quiet_start: string | null; quiet_end: string | null; quiet_mode: "hold" | "drop";
  devices: Array<{ deviceId: string; pairedAt: string; lastSeenAt: string | null; locale: string | null }>;
}

export function Speakers({ voices }: { voices: string[] }) {
  const { data, reload } = useLoad<{ speakers: Speaker[] }>("/admin/api/speakers", 10000);
  const act = useAction();
  const [edit, setEdit] = useState<Speaker | "new" | null>(null);
  const [test, setTest] = useState<Speaker | null>(null);

  return (
    <>
      <div className="spread">
        <div>
          <h1>Speakers</h1>
          <p className="lead" style={{ margin: 0 }}>Cada Speaker es un Echo que habla. Loro publica un endpoint Matter por cada uno.</p>
        </div>
        <button className="btn primary" onClick={() => setEdit("new")}>Nuevo speaker</button>
      </div>
      {act.banner}
      <div className="grid two">
        {data?.speakers.map((s) => (
          <div key={s.id} className="card">
            <div className="spread" style={{ marginBottom: 6 }}>
              <h2 style={{ margin: 0 }}>{s.name}</h2>
              <span className="pill mono">{s.slug}</span>
            </div>
            <p className="small muted" style={{ marginTop: 0 }}>
              {KIND_LABEL[s.endpoint_kind]} <code>{s.endpoint}</code> · voz {s.voice ?? "predeterminada"}
            </p>
            {s.quiet_start && s.quiet_end && (
              <p className="small" style={{ marginTop: 0 }}>
                <span className="pill info">No molestar {s.quiet_start}–{s.quiet_end}</span>{" "}
                <span className="muted">{s.quiet_mode === "hold" ? "guarda los avisos y los dice al terminar" : "descarta los avisos"}</span>
              </p>
            )}
            {s.devices.length === 0 ? (
              <div className="notice small">
                Sin Echo asociado. Creá la rutina (ver <Link to="/guia">guía</Link>) y tocá <b>Emparejar</b>: el Echo que abra la skill en los
                próximos 2 minutos queda asociado.
              </div>
            ) : (
              <ul className="small" style={{ paddingLeft: 18 }}>
                {s.devices.map((d) => (
                  <li key={d.deviceId}>
                    Echo <code>…{d.deviceId.slice(-8)}</code> · {d.locale ?? "—"} · visto {fmtAgo(d.lastSeenAt)}{" "}
                    <button className="btn small danger" onClick={() => act.run(async () => { await api("DELETE", `/admin/api/devices/${encodeURIComponent(d.deviceId)}`); await reload(); }, "Echo desasociado.")}>
                      Quitar
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="row">
              <button className="btn sun small" onClick={() => setTest(s)}>Probar</button>
              <button className="btn small" disabled={act.busy} onClick={() => act.run(() => api("POST", `/admin/api/speakers/${s.id}/pair`, {}), "Emparejamiento iniciado: el Echo va a confirmar en voz alta.")}>Emparejar</button>
              <button className="btn small" onClick={() => setEdit(s)}>Editar</button>
              <button className="btn small danger" onClick={() => confirm(`¿Borrar ${s.name}? El endpoint desaparece de Alexa y sus rutinas dejan de funcionar.`) &&
                act.run(async () => { await api("DELETE", `/admin/api/speakers/${s.id}`); await reload(); }, "Speaker borrado.")}>Borrar</button>
            </div>
          </div>
        ))}
        {data?.speakers.length === 0 && <div className="card muted">Todavía no hay speakers.</div>}
      </div>
      {edit && <SpeakerForm speaker={edit === "new" ? undefined : edit} voices={voices} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await reload(); }} />}
      {test && <TestModal speaker={test} onClose={() => setTest(null)} />}
    </>
  );
}

function SpeakerForm({ speaker, voices, onClose, onSaved }: { speaker?: Speaker; voices: string[]; onClose: () => void; onSaved: () => void }) {
  const [slug, setSlug] = useState(speaker?.slug ?? "");
  const [name, setName] = useState(speaker?.name ?? "");
  const [kind, setKind] = useState(speaker?.endpoint_kind ?? "contact");
  const [voice, setVoice] = useState(speaker?.voice ?? "");
  const [quiet, setQuiet] = useState(!!speaker?.quiet_start);
  const [qStart, setQStart] = useState(speaker?.quiet_start ?? "23:00");
  const [qEnd, setQEnd] = useState(speaker?.quiet_end ?? "07:00");
  const [qMode, setQMode] = useState(speaker?.quiet_mode ?? "hold");
  const act = useAction();
  return (
    <Modal title={speaker ? `Editar ${speaker.name}` : "Nuevo speaker"} onClose={onClose}>
      {act.banner}
      <form onSubmit={async (e) => {
        e.preventDefault();
        const ok = await act.run(() => speaker
          ? api("PATCH", `/admin/api/speakers/${speaker.id}`, {
              name, voice: voice || null,
              quietStart: quiet ? qStart : null, quietEnd: quiet ? qEnd : null, quietMode: qMode,
            })
          : api("POST", "/admin/api/speakers", { slug, name, endpointKind: kind, voice: voice || null }));
        if (ok) onSaved();
      }}>
        <label className="field">Nombre<small>Lo ve Alexa como "Loro {name || "…"}". Máx. 26 caracteres.</small>
          <input value={name} maxLength={26} onChange={(e) => setName(e.target.value)} required /></label>
        <label className="field">Slug<small>Para la API (minúsculas, números, guiones). No se puede cambiar después.</small>
          <input value={slug} disabled={!!speaker} onChange={(e) => setSlug(e.target.value.toLowerCase())} pattern="[a-z0-9][a-z0-9\-]{1,30}" required /></label>
        <label className="field">Tipo de endpoint<small>El que mejor funcionó en la Fase 0. No se puede cambiar después.</small>
          <select value={kind} disabled={!!speaker} onChange={(e) => setKind(e.target.value)}>
            <option value="contact">Sensor de contacto</option><option value="button">Botón</option>
          </select></label>
        <label className="field">Voz
          <select value={voice} onChange={(e) => setVoice(e.target.value)}>
            <option value="">Predeterminada de Alexa</option>
            {voices.map((v) => <option key={v}>{v}</option>)}
          </select></label>
        {speaker && (
          <>
            <label className="check">
              <input type="checkbox" checked={quiet} onChange={(e) => setQuiet(e.target.checked)} />
              No molestar
              <small className="muted">Hora de Argentina. Puede cruzar la medianoche (por ejemplo 23:00 a 07:00). Probar y Emparejar no se bloquean.</small>
            </label>
            {quiet && (
              <div className="grid two">
                <label className="field">Desde<input type="time" value={qStart} onChange={(e) => setQStart(e.target.value)} required /></label>
                <label className="field">Hasta<input type="time" value={qEnd} onChange={(e) => setQEnd(e.target.value)} required /></label>
                <label className="field" style={{ gridColumn: "1 / -1" }}>Avisos durante esa franja
                  <select value={qMode} onChange={(e) => setQMode(e.target.value as "hold" | "drop")}>
                    <option value="hold">Guardarlos y decirlos juntos al terminar</option>
                    <option value="drop">Descartarlos</option>
                  </select>
                  <small>Las preguntas de un Flow no se hacen: el Flow sigue por "sin respuesta".</small>
                </label>
              </div>
            )}
          </>
        )}
        <button className="btn primary" disabled={act.busy}>Guardar</button>
      </form>
    </Modal>
  );
}

function TestModal({ speaker, onClose }: { speaker: Speaker; onClose: () => void }) {
  const [text, setText] = useState("Prueba de Loro.");
  const act = useAction();
  return (
    <Modal title={`Probar ${speaker.name}`} onClose={onClose}>
      {act.banner}
      <label className="field">Texto<textarea value={text} maxLength={500} onChange={(e) => setText(e.target.value)} /></label>
      <button className="btn primary" disabled={act.busy} onClick={() => act.run(() => api("POST", `/admin/api/speakers/${speaker.id}/test`, { text }), "Endpoint activado. El Echo debería hablar en unos segundos.")}>Enviar</button>
    </Modal>
  );
}
