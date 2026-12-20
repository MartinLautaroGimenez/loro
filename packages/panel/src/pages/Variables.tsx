import { useState } from "react";
import { api, fmtAgo } from "../api";
import { Modal, useAction, useLoad } from "../ui";

interface Variable { key: string; value: unknown; updated_at: string }

export function Variables() {
  const { data, reload } = useLoad<{ variables: Variable[] }>("/admin/api/variables");
  const [editing, setEditing] = useState<{ key: string; value: string; isNew: boolean } | null>(null);
  const act = useAction();
  const list = data?.variables ?? [];
  return (
    <>
      <div className="spread">
        <div>
          <h1>Variables</h1>
          <p className="lead" style={{ margin: 0 }}>Valores globales para tus Flows. Se usan como <code>{"{{global.nombre}}"}</code> y los cambia el nodo Variable con alcance global.</p>
        </div>
        <button className="btn primary" onClick={() => setEditing({ key: "", value: "", isNew: true })}>Nueva variable</button>
      </div>
      {act.banner}
      {data && list.length === 0 ? (
        <div className="card empty">
          <b>Todavía no hay variables</b>
          <p className="muted small">Por ejemplo, <code>visitas</code> para contar cuántas veces sonó el timbre.</p>
        </div>
      ) : (
        <div className="card table-wrap flush">
          <table>
            <thead><tr><th>Nombre</th><th>Valor</th><th>Actualizada</th><th /></tr></thead>
            <tbody>
              {list.map((v) => (
                <tr key={v.key}>
                  <td className="mono"><b>{v.key}</b></td>
                  <td className="mono">{JSON.stringify(v.value)}</td>
                  <td className="small muted">{fmtAgo(v.updated_at)}</td>
                  <td className="actions">
                    <button className="btn small" onClick={() => setEditing({ key: v.key, value: typeof v.value === "string" ? v.value : JSON.stringify(v.value), isNew: false })}>Editar</button>
                    <button className="btn small danger" onClick={() => confirm(`¿Borrar "${v.key}"?`) &&
                      act.run(async () => { await api("DELETE", `/admin/api/variables/${encodeURIComponent(v.key)}`); await reload(); }, "Variable borrada.")}>Borrar</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <Modal title={editing.isNew ? "Nueva variable" : `Editar ${editing.key}`} onClose={() => setEditing(null)}>
          {act.banner}
          <form onSubmit={async (e) => {
            e.preventDefault();
            // Números y true/false se guardan con su tipo; el resto como texto.
            const raw = editing.value.trim();
            const value: unknown = /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw === "true" ? true : raw === "false" ? false : editing.value;
            const ok = await act.run(() => api("PUT", `/admin/api/variables/${encodeURIComponent(editing.key)}`, { value }));
            if (ok !== undefined) { setEditing(null); await reload(); }
          }}>
            <label className="field">Nombre<small>Letras, números y _ (empieza con letra o _).</small>
              <input className="mono" value={editing.key} disabled={!editing.isNew} pattern="[a-zA-Z_][a-zA-Z0-9_]{0,40}" required
                onChange={(e) => setEditing({ ...editing, key: e.target.value })} /></label>
            <label className="field">Valor<small>Texto, número o true/false.</small>
              <input value={editing.value} onChange={(e) => setEditing({ ...editing, value: e.target.value })} /></label>
            <button className="btn primary" disabled={act.busy}>Guardar</button>
          </form>
        </Modal>
      )}
    </>
  );
}
