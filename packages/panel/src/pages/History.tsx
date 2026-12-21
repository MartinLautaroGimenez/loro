import { api, fmtDate } from "../api";
import { Link } from "../router";
import { useAction, useLoad } from "../ui";

interface Item {
  id: string; source: "message" | "quiet"; speaker: string; speaker_name: string;
  parts: Array<{ text?: string; audioUrl?: string }>; question: boolean; run_id: string | null;
  created_at: string; done_at: string | null; deliver_at: string | null; error: string | null;
  status: "delivered" | "pending" | "expired" | "held" | "released" | "failed";
}

const STATUS: Record<Item["status"], [string, string]> = {
  delivered: ["Dicho", "ok"],
  pending: ["Esperando al Echo", "info"],
  expired: ["No llegó", "err"],
  held: ["Guardado (no molestar)", "warn"],
  released: ["Dicho al terminar no molestar", "ok"],
  failed: ["Falló", "err"],
};

function describe(parts: Item["parts"]) {
  return parts.map((p, i) => p.text
    ? <span key={i}>{p.text} </span>
    : <span key={i} className="pill" style={{ marginRight: 4 }}>{p.audioUrl?.startsWith("soundbank://") ? "♪ " + p.audioUrl.split("/").pop() : "♪ audio"}</span>);
}

export function History() {
  const { data, reload } = useLoad<{ items: Item[] }>("/admin/api/history?limit=150", 10000);
  const act = useAction();
  const items = data?.items ?? [];
  return (
    <>
      <h1>Historial de anuncios</h1>
      <p className="lead">Qué se dijo, en qué Speaker y cuándo (últimos 30 días). <b>Repetir</b> lo vuelve a decir ahora, aunque esté en no molestar.</p>
      {act.banner}
      {data && items.length === 0 ? (
        <div className="card empty"><b>Todavía no hay anuncios</b></div>
      ) : (
        <div className="card table-wrap flush">
          <table>
            <thead><tr><th>Cuándo</th><th>Speaker</th><th>Mensaje</th><th>Estado</th><th /></tr></thead>
            <tbody>
              {items.map((m) => {
                const [label, kind] = STATUS[m.status];
                return (
                  <tr key={m.id}>
                    <td className="small" style={{ whiteSpace: "nowrap" }}>{fmtDate(m.created_at)}</td>
                    <td>{m.speaker_name}</td>
                    <td className="small">
                      {m.question && <span className="pill info" style={{ marginRight: 4 }}>Pregunta</span>}
                      {describe(m.parts)}
                      {m.run_id && <Link to="/registro" className="small muted"> · de un Flow</Link>}
                    </td>
                    <td className="small">
                      <span className={`pill ${kind}`}>{label}</span>
                      {m.status === "held" && m.deliver_at && <div className="muted">sale {fmtDate(m.deliver_at)}</div>}
                      {m.done_at && m.status !== "pending" && <div className="muted">{fmtDate(m.done_at)}</div>}
                      {m.error && <div style={{ color: "var(--red)" }}>{m.error}</div>}
                    </td>
                    <td className="actions">
                      <button className="btn small" disabled={act.busy}
                        onClick={() => act.run(async () => { await api("POST", `/admin/api/history/${m.id}/repeat`, {}); await reload(); }, "Repetido. El Echo debería hablar en unos segundos.")}>
                        Repetir
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
