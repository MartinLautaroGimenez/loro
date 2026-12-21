import { useState } from "react";
import { api, fmtDate } from "../api";
import { Link } from "../router";
import { Modal, useAction, useLoad } from "../ui";

interface Schedule {
  id: string; name: string; flow_slug: string; days: number[]; time: string; variables: Record<string, unknown>;
  enabled: boolean; next_run_at: string | null; last_run_at: string | null; last_error: string | null;
}
const DAYS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const ORDER = [1, 2, 3, 4, 5, 6, 0];

export function daysLabel(days: number[]) {
  const set = new Set(days);
  if (set.size === 7) return "Todos los días";
  if (set.size === 5 && [1, 2, 3, 4, 5].every((d) => set.has(d))) return "Lunes a viernes";
  if (set.size === 2 && set.has(0) && set.has(6)) return "Fines de semana";
  return ORDER.filter((d) => set.has(d)).map((d) => DAYS[d]).join(", ");
}

export function Schedules() {
  const { data, reload } = useLoad<{ schedules: Schedule[] }>("/admin/api/schedules", 15000);
  const flows = useLoad<{ flows: Array<{ slug: string; name: string }> }>("/admin/api/flows");
  const [edit, setEdit] = useState<Schedule | "new" | null>(null);
  const act = useAction();
  const list = data?.schedules ?? [];
  const flowName = (slug: string) => flows.data?.flows.find((f) => f.slug === slug)?.name ?? slug;
  return (
    <>
      <div className="spread">
        <div>
          <h1>Horarios</h1>
          <p className="lead" style={{ margin: 0 }}>Corren un Flow ciertos días a cierta hora (hora de Argentina).</p>
        </div>
        <button className="btn primary" onClick={() => setEdit("new")}>Nuevo horario</button>
      </div>
      {act.banner}
      {data && list.length === 0 ? (
        <div className="card empty">
          <b>Todavía no hay horarios</b>
          <p className="muted small">Por ejemplo: de lunes a viernes a las 21:30, el Flow "Recordatorio" para sacar la basura.</p>
        </div>
      ) : (
        <div className="card table-wrap flush">
          <table>
            <thead><tr><th>Nombre</th><th>Cuándo</th><th>Flow</th><th>Próxima</th><th>Última</th><th /></tr></thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id} style={s.enabled ? undefined : { opacity: 0.55 }}>
                  <td><b>{s.name}</b>{!s.enabled && <span className="pill" style={{ marginLeft: 6 }}>Pausado</span>}</td>
                  <td className="small">{daysLabel(s.days)} · <b>{s.time}</b></td>
                  <td><Link to={`/flows/${s.flow_slug}`}>{flowName(s.flow_slug)}</Link></td>
                  <td className="small">{s.enabled && s.next_run_at ? fmtDate(s.next_run_at) : "—"}</td>
                  <td className="small">{s.last_run_at ? fmtDate(s.last_run_at) : "—"}
                    {s.last_error && <div style={{ color: "var(--red)" }}>{s.last_error}</div>}</td>
                  <td className="actions">
                    <button className="btn small sun" onClick={() => act.run(() => api("POST", `/admin/api/schedules/${s.id}/run`, {}), "Flow iniciado. Mirá el Registro.")}>Correr ahora</button>
                    <button className="btn small" onClick={() => setEdit(s)}>Editar</button>
                    <button className="btn small danger" onClick={() => confirm(`¿Borrar "${s.name}"?`) &&
                      act.run(async () => { await api("DELETE", `/admin/api/schedules/${s.id}`); await reload(); }, "Horario borrado.")}>Borrar</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edit && (
        <ScheduleForm schedule={edit === "new" ? undefined : edit} flows={flows.data?.flows ?? []}
          onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await reload(); }} />
      )}
    </>
  );
}

function ScheduleForm({ schedule, flows, onClose, onSaved }: {
  schedule?: Schedule; flows: Array<{ slug: string; name: string }>; onClose: () => void; onSaved: () => void;
}) {
  const [name, setName] = useState(schedule?.name ?? "");
  const [flow, setFlow] = useState(schedule?.flow_slug ?? flows[0]?.slug ?? "");
  const [days, setDays] = useState<number[]>(schedule?.days ?? [1, 2, 3, 4, 5]);
  const [time, setTime] = useState(schedule?.time ?? "08:00");
  const [enabled, setEnabled] = useState(schedule?.enabled ?? true);
  const [vars, setVars] = useState(schedule ? JSON.stringify(schedule.variables) === "{}" ? "" : JSON.stringify(schedule.variables, null, 2) : "");
  const act = useAction();
  const toggle = (d: number) => setDays(days.includes(d) ? days.filter((x) => x !== d) : [...days, d]);
  return (
    <Modal title={schedule ? `Editar ${schedule.name}` : "Nuevo horario"} onClose={onClose}>
      {act.banner}
      <form onSubmit={async (e) => {
        e.preventDefault();
        const ok = await act.run(async () => {
          let variables = {};
          if (vars.trim()) {
            try { variables = JSON.parse(vars); } catch { throw new Error("Las variables tienen que ser un JSON válido"); }
          }
          const body = { name, flow, days, time, variables, enabled };
          return schedule ? api("PUT", `/admin/api/schedules/${schedule.id}`, body) : api("POST", "/admin/api/schedules", body);
        });
        if (ok) onSaved();
      }}>
        <label className="field">Nombre<input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} required placeholder="Sacar la basura" /></label>
        <label className="field">Flow
          <select value={flow} onChange={(e) => setFlow(e.target.value)} required>
            {flows.map((f) => <option key={f.slug} value={f.slug}>{f.name}</option>)}
          </select>
          {flows.length === 0 && <small>Primero creá un Flow (hay una plantilla "Recordatorio").</small>}
        </label>
        <div className="field">Días
          <div className="days">
            {ORDER.map((d) => (
              <button type="button" key={d} className={days.includes(d) ? "on" : ""} onClick={() => toggle(d)} aria-pressed={days.includes(d)}>{DAYS[d]}</button>
            ))}
          </div>
          <small>{days.length ? daysLabel(days) : "Elegí al menos un día"}</small>
        </div>
        <label className="field">Hora (Argentina)<input type="time" value={time} onChange={(e) => setTime(e.target.value)} required /></label>
        <label className="field">Variables (opcional)<small>JSON, por ejemplo {"{ \"mensaje\": \"Sacá la basura\" }"} → {"{{mensaje}}"} en el Flow.</small>
          <textarea className="mono" rows={3} value={vars} onChange={(e) => setVars(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Activo</label>
        <button className="btn primary" disabled={act.busy || !days.length || !flow}>Guardar</button>
      </form>
    </Modal>
  );
}
