import { useState } from "react";
import { api, fmtAgo } from "../api";
import { Link, navigate } from "../router";
import { Modal, StatusPill, useAction, useLoad } from "../ui";
import { TEMPLATES } from "../templates";

interface FlowRow { id: string; slug: string; name: string; current_version: number; updated_at: string; last_run: { id: string; status: string; createdAt: string } | null }

export function Flows() {
  const { data } = useLoad<{ flows: FlowRow[] }>("/admin/api/flows", 10000);
  const [creating, setCreating] = useState(false);
  return (
    <>
      <div className="spread">
        <div>
          <h1>Flows</h1>
          <p className="lead" style={{ margin: 0 }}>Pasos encadenados que se ejecutan con <code>POST /v1/flow</code>.</p>
        </div>
        <button className="btn primary" onClick={() => setCreating(true)}>Nuevo flow</button>
      </div>
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Nombre</th><th>Slug</th><th>Versión</th><th>Última ejecución</th></tr></thead>
          <tbody>
            {data?.flows.map((f) => (
              <tr key={f.id}>
                <td><Link to={`/flows/${f.slug}`}><b>{f.name}</b></Link></td>
                <td className="mono">{f.slug}</td>
                <td>v{f.current_version}</td>
                <td>{f.last_run ? <><StatusPill status={f.last_run.status} /> <span className="small muted">{fmtAgo(f.last_run.createdAt)}</span></> : <span className="muted">—</span>}</td>
              </tr>
            ))}
            {data?.flows.length === 0 && <tr><td colSpan={4} className="muted">Todavía no hay flows.</td></tr>}
          </tbody>
        </table>
      </div>
      {creating && <NewFlow onClose={() => setCreating(false)} />}
    </>
  );
}

function NewFlow({ onClose }: { onClose: () => void }) {
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [tpl, setTpl] = useState("vacio");
  const [speaker, setSpeaker] = useState("");
  const [trigger, setTrigger] = useState("");
  const sp = useLoad<{ speakers: Array<{ slug: string; name: string }> }>("/admin/api/speakers");
  const tr = useLoad<{ triggers: Array<{ slug: string; name: string }> }>("/admin/api/triggers");
  const act = useAction();
  const t = TEMPLATES.find((x) => x.id === tpl)!;
  const speakers = sp.data?.speakers ?? [];
  const triggers = tr.data?.triggers ?? [];
  const sel = speaker || speakers[0]?.slug || "";
  const selT = trigger || triggers[0]?.slug || "";
  const missing = tpl !== "vacio" && (!sel || (t.needsTrigger && !selT));
  return (
    <Modal title="Nuevo flow" onClose={onClose}>
      {act.banner}
      <form onSubmit={async (e) => {
        e.preventDefault();
        const ok = await act.run(() => api("POST", "/admin/api/flows", { slug, name, definition: t.build({ speaker: sel, trigger: selT }) }));
        if (ok) navigate(`/flows/${slug}`);
      }}>
        <div className="field">Plantilla
          <div className="tpls">
            {TEMPLATES.map((x) => (
              <button type="button" key={x.id} className={`tpl ${tpl === x.id ? "on" : ""}`} onClick={() => { setTpl(x.id); if (!name) setName(x.id === "vacio" ? "" : x.name); if (!slug && x.id !== "vacio") setSlug(x.id); }}>
                <b>{x.name}</b><span>{x.description}</span>
              </button>
            ))}
          </div>
        </div>
        {tpl !== "vacio" && (
          <div className="grid two">
            <label className="field">Speaker
              <select value={sel} onChange={(e) => setSpeaker(e.target.value)}>
                {speakers.map((s) => <option key={s.slug} value={s.slug}>{s.name}</option>)}
              </select></label>
            {t.needsTrigger && (
              <label className="field">Routine Trigger si decís que sí
                <select value={selT} onChange={(e) => setTrigger(e.target.value)}>
                  {triggers.map((s) => <option key={s.slug} value={s.slug}>{s.name}</option>)}
                </select></label>
            )}
          </div>
        )}
        {missing && <div className="notice err small">Esta plantilla necesita al menos un Speaker{t.needsTrigger ? " y un Routine Trigger" : ""}.</div>}
        <label className="field">Nombre<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} /></label>
        <label className="field">Slug<small>Se usa en la API: {"{ \"flow\": \""}{slug || "timbre"}{"\" }"}</small>
          <input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} pattern="[a-z0-9][a-z0-9\-]{1,40}" required /></label>
        <button className="btn primary" disabled={act.busy || missing}>Crear</button>
      </form>
    </Modal>
  );
}
