import { useState } from "react";
import { fmtDate } from "../api";
import { Link } from "../router";
import { StatusPill, useLoad } from "../ui";

export function Log() {
  const [tab, setTab] = useState<"runs" | "events">("runs");
  const runs = useLoad<{ runs: any[] }>(tab === "runs" ? "/admin/api/runs" : null, 5000);
  const events = useLoad<{ events: any[] }>(tab === "events" ? "/admin/api/events?limit=200" : null, 5000);
  const [open, setOpen] = useState<string | null>(null);
  const detail = useLoad<any>(open ? `/admin/api/runs/${open}` : null);
  return (
    <>
      <h1>Registro</h1>
      <p className="lead">Ejecuciones de Flows y eventos del sistema (anuncios, puente, Alexa, tokens).</p>
      <div className="row" style={{ marginBottom: 12 }}>
        <button className={`btn small ${tab === "runs" ? "primary" : ""}`} onClick={() => setTab("runs")}>Ejecuciones</button>
        <button className={`btn small ${tab === "events" ? "primary" : ""}`} onClick={() => setTab("events")}>Eventos</button>
      </div>
      {tab === "runs" && (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Cuándo</th><th>Flow</th><th>Estado</th><th>Origen</th><th>Pasos</th><th /></tr></thead>
            <tbody>
              {runs.data?.runs.map((r) => (
                <>
                  <tr key={r.id}>
                    <td className="small">{fmtDate(r.created_at)}</td>
                    <td><Link to={`/flows/${r.flow_slug}`}>{r.flow_name}</Link></td>
                    <td><StatusPill status={r.status} />{r.error && <div className="small" style={{ color: "var(--red)" }}>{r.error}</div>}</td>
                    <td className="small mono">{r.source}</td>
                    <td>{r.steps}</td>
                    <td><button className="btn small" onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? "Cerrar" : "Nodos"}</button></td>
                  </tr>
                  {open === r.id && detail.data && (
                    <tr key={`${r.id}-d`}><td colSpan={6}>
                      <table>
                        <tbody>
                          {Object.entries(detail.data.node_states ?? {}).map(([id, s]: [string, any]) => (
                            <tr key={id}><td className="mono small">{id}</td><td><StatusPill status={s.status} /></td>
                              <td className="small">{s.error ?? (s.detail ? JSON.stringify(s.detail) : "")}</td><td className="small muted">{fmtDate(s.at)}</td></tr>
                          ))}
                        </tbody>
                      </table>
                    </td></tr>
                  )}
                </>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {tab === "events" && (
        <div className="card table-wrap">
          <table>
            <thead><tr><th>Cuándo</th><th>Evento</th><th>Datos</th></tr></thead>
            <tbody>
              {events.data?.events.map((e) => (
                <tr key={e.id}>
                  <td className="small" style={{ whiteSpace: "nowrap" }}>{fmtDate(e.at)}</td>
                  <td><span className={`pill ${e.level === "error" ? "err" : e.level === "warn" ? "warn" : ""}`}>{e.kind}</span></td>
                  <td className="small mono">{JSON.stringify(e.data)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
