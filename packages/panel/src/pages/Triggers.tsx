import { useState } from "react";
import { api } from "../api";
import { KIND_LABEL, Modal, useAction, useLoad } from "../ui";

interface Trigger { id: string; slug: string; name: string; endpoint_kind: string; endpoint: string }

export function Triggers() {
  const { data, reload } = useLoad<{ triggers: Trigger[] }>("/admin/api/triggers");
  const act = useAction();
  const [edit, setEdit] = useState<Trigger | "new" | null>(null);
  return (
    <>
      <div className="spread">
        <div>
          <h1>Routine Triggers</h1>
          <p className="lead" style={{ margin: 0 }}>Endpoints que disparan una rutina de Alexa. Loro no habla.</p>
        </div>
        <button className="btn primary" onClick={() => setEdit("new")}>Nuevo trigger</button>
      </div>
      {act.banner}
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Nombre</th><th>Slug</th><th>Endpoint</th><th /></tr></thead>
          <tbody>
            {data?.triggers.map((t) => (
              <tr key={t.id}>
                <td><b>{t.name}</b></td>
                <td className="mono">{t.slug}</td>
                <td className="small">{KIND_LABEL[t.endpoint_kind]} <code>{t.endpoint}</code></td>
                <td>
                  <div className="row" style={{ justifyContent: "flex-end" }}>
                    <button className="btn sun small" disabled={act.busy} onClick={() => act.run(() => api("POST", `/admin/api/triggers/${t.id}/test`, {}), `"${t.name}" disparado.`)}>Probar</button>
                    <button className="btn small" onClick={() => setEdit(t)}>Editar</button>
                    <button className="btn small danger" onClick={() => confirm(`¿Borrar ${t.name}?`) && act.run(async () => { await api("DELETE", `/admin/api/triggers/${t.id}`); await reload(); }, "Trigger borrado.")}>Borrar</button>
                  </div>
                </td>
              </tr>
            ))}
            {data?.triggers.length === 0 && <tr><td colSpan={4} className="muted">Todavía no hay triggers.</td></tr>}
          </tbody>
        </table>
      </div>
      {edit && <TriggerForm trigger={edit === "new" ? undefined : edit} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await reload(); }} />}
    </>
  );
}

function TriggerForm({ trigger, onClose, onSaved }: { trigger?: Trigger; onClose: () => void; onSaved: () => void }) {
  const [slug, setSlug] = useState(trigger?.slug ?? "");
  const [name, setName] = useState(trigger?.name ?? "");
  const [kind, setKind] = useState(trigger?.endpoint_kind ?? "contact");
  const act = useAction();
  return (
    <Modal title={trigger ? `Editar ${trigger.name}` : "Nuevo trigger"} onClose={onClose}>
      {act.banner}
      <form onSubmit={async (e) => {
        e.preventDefault();
        const ok = await act.run(() => trigger
          ? api("PATCH", `/admin/api/triggers/${trigger.id}`, { name })
          : api("POST", "/admin/api/triggers", { slug, name, endpointKind: kind }));
        if (ok) onSaved();
      }}>
        <label className="field">Nombre<input value={name} maxLength={26} onChange={(e) => setName(e.target.value)} required /></label>
        <label className="field">Slug<small>No se puede cambiar después.</small>
          <input value={slug} disabled={!!trigger} onChange={(e) => setSlug(e.target.value.toLowerCase())} pattern="[a-z0-9][a-z0-9\-]{1,30}" required /></label>
        <label className="field">Tipo de endpoint
          <select value={kind} disabled={!!trigger} onChange={(e) => setKind(e.target.value)}>
            <option value="contact">Sensor de contacto</option><option value="button">Botón</option>
          </select></label>
        <button className="btn primary" disabled={act.busy}>Guardar</button>
      </form>
    </Modal>
  );
}
