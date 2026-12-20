import { fmtAgo } from "../api";
import { Link } from "../router";
import { BridgePill, useLoad } from "../ui";

interface Summary {
  counts: { speakers: number; triggers: number; flows: number; runs24h: number; failed24h: number; tokens: number };
  bridge: { connected: boolean; connectedAt: number | null; commissioned: boolean | null; endpoints: string[] };
  events: Array<{ id: number; at: string; level: string; kind: string; data: Record<string, unknown> }>;
}

export function Home() {
  const { data, error } = useLoad<Summary>("/admin/api/summary", 5000);
  if (error) return <div className="notice err">{error}</div>;
  if (!data) return <p className="muted">Cargando…</p>;
  const c = data.counts;
  return (
    <>
      <div className="spread">
        <div>
          <h1>Inicio</h1>
          <p className="lead" style={{ margin: 0 }}>Estado de Loro de un vistazo.</p>
        </div>
        <BridgePill connected={data.bridge.connected} commissioned={data.bridge.commissioned} />
      </div>
      {!data.bridge.connected && (
        <div className="notice err">
          loro-casa no está conectado: los anuncios y disparos devuelven error hasta que vuelva. Revisá el contenedor en Proxmox
          (<code>journalctl -u loro-casa</code>).
        </div>
      )}
      <div className="grid cols" style={{ marginBottom: 16 }}>
        {[
          ["Speakers", c.speakers, "/speakers"], ["Routine Triggers", c.triggers, "/triggers"], ["Flows", c.flows, "/flows"],
          ["Ejecuciones 24 h", c.runs24h, "/registro"], ["Fallidas 24 h", c.failed24h, "/registro"], ["Tokens activos", c.tokens, "/tokens"],
        ].map(([label, n, to]) => (
          <Link key={label as string} to={to as string} className="card" >
            <div className="stat">{n as number}</div>
            <div className="stat-label">{label as string}</div>
          </Link>
        ))}
      </div>
      <div className="grid two">
        <div className="card">
          <h2>Puente</h2>
          <p className="small">
            {data.bridge.connected ? `Conectado ${fmtAgo(data.bridge.connectedAt ? new Date(data.bridge.connectedAt).toISOString() : null)}` : "Desconectado"}
            {" · "}{data.bridge.endpoints.length} endpoints publicados en Matter
          </p>
          <div className="row">{data.bridge.endpoints.map((e) => <span key={e} className="pill mono">{e}</span>)}</div>
        </div>
        <div className="card">
          <div className="spread" style={{ marginBottom: 8 }}><h2 style={{ margin: 0 }}>Últimos eventos</h2><Link to="/registro">Ver todo</Link></div>
          <div className="table-wrap">
            <table>
              <tbody>
                {data.events.map((e) => (
                  <tr key={e.id}>
                    <td className="small muted" style={{ whiteSpace: "nowrap" }}>{fmtAgo(e.at)}</td>
                    <td><span className={`pill ${e.level === "error" ? "err" : e.level === "warn" ? "warn" : ""}`}>{e.kind}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
