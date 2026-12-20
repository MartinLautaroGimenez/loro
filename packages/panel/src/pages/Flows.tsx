import { useState } from "react";
import { api, fmtAgo } from "../api";
import { Link, navigate } from "../router";
import { Modal, StatusPill, useAction, useLoad } from "../ui";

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
  const act = useAction();
  return (
    <Modal title="Nuevo flow" onClose={onClose}>
      {act.banner}
      <form onSubmit={async (e) => {
        e.preventDefault();
        const ok = await act.run(() => api("POST", "/admin/api/flows", {
          slug, name, definition: { version: 1, nodes: [{ id: "start", type: "start", position: { x: 40, y: 120 }, data: {} }], edges: [] },
        }));
        if (ok) navigate(`/flows/${slug}`);
      }}>
        <label className="field">Nombre<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} /></label>
        <label className="field">Slug<small>Se usa en la API: {"{ \"flow\": \""}{slug || "timbre"}{"\" }"}</small>
          <input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} pattern="[a-z0-9][a-z0-9\-]{1,40}" required /></label>
        <button className="btn primary" disabled={act.busy}>Crear</button>
      </form>
    </Modal>
  );
}
