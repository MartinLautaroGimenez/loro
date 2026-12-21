import { useMemo, useState } from "react";
import { api } from "../api";
import { DOMAIN_LABEL, SERVICES, domainOf, stateLabel, type HaEntity } from "../ha";
import { useAction, useLoad } from "../ui";
import { ActionForm } from "./Assistant";

interface HaStatus { connected: boolean; configured: boolean; ok: boolean; message?: string; allowDomains?: string[]; error?: string }

export function HomeAssistant() {
  const status = useLoad<HaStatus>("/admin/api/ha");
  const s = status.data;
  return (
    <>
      <div className="spread">
        <div>
          <h1>Home Assistant</h1>
          <p className="lead" style={{ margin: 0 }}>
            Loro controla y lee tu Home Assistant a través de loro-casa, dentro de tu red. No se abre ningún puerto.
          </p>
        </div>
        <button className="btn" onClick={() => void status.reload()}>Revisar conexión</button>
      </div>
      <div className="grid" style={{ marginTop: 16 }}>
      <div className="card">
        <div className="row" style={{ gap: 10, alignItems: "center" }}>
          <span className={`pill ${s?.ok ? "ok" : "err"}`}>{!s ? "Revisando…" : s.ok ? "Conectado" : "Sin conexión"}</span>
          <span className="small muted">{s?.ok ? `Home Assistant responde: "${s.message}"` : s?.error ?? status.error}</span>
        </div>
        {s?.ok && s.allowDomains && (
          <p className="small muted" style={{ marginBottom: 0 }}>
            Loro puede controlar: {s.allowDomains.map((d) => DOMAIN_LABEL[d] ?? d).join(", ")}. Leer, puede todo.
            Para cambiar la lista, editá <code>LORO_HA_DOMAINS</code> en loro-casa.
          </p>
        )}
      </div>
      {s && !s.ok && <Setup status={s} />}
      {s?.ok && <Entities allow={s.allowDomains ?? []} />}
      </div>
    </>
  );
}

function Setup({ status }: { status: HaStatus }) {
  return (
    <div className="card">
      <h3>Cómo conectarlo</h3>
      {!status.connected ? <p>Primero tiene que estar conectado loro-casa (mirá el punto de abajo a la izquierda).</p> : (
        <ol className="steps">
          <li>En Home Assistant, abrí tu <b>perfil</b> (abajo a la izquierda) → pestaña <b>Seguridad</b> → <b>Tokens de acceso de larga duración</b> → <b>Crear token</b>. Ponele de nombre <i>loro</i> y copialo (HA lo muestra una sola vez).</li>
          <li>En el contenedor de loro-casa, actualizá Loro:
            <pre className="code">{"cd /opt/loro && git pull && npm ci --omit=dev && chown -R loro:loro /opt/loro"}</pre>
          </li>
          <li>Editá <code>/etc/loro/casa.env</code> (con <code>nano</code>) y agregá:
            <pre className="code">{"LORO_HA_URL=http://172.16.20.105:8123\nLORO_HA_TOKEN=<pegá el token acá>"}</pre>
          </li>
          <li>Reiniciá loro-casa: <code>systemctl restart loro-casa</code>, y tocá <b>Revisar conexión</b>.
            En el log (<code>journalctl -u loro-casa -n 20</code>) tiene que aparecer <code>"configured":true</code>.</li>
        </ol>
      )}
      <p className="small muted">El token queda solo en loro-casa: la nube nunca lo ve. No lo pegues en el chat ni en el panel.</p>
    </div>
  );
}

function Entities({ allow }: { allow: string[] }) {
  const { data, error, reload } = useLoad<{ entities: HaEntity[] }>("/admin/api/ha/entities");
  const [q, setQ] = useState("");
  const [dom, setDom] = useState("controlables");
  const [voice, setVoice] = useState<HaEntity | null>(null);
  const act = useAction();
  const all = data?.entities ?? [];
  const domains = useMemo(() => [...new Set(all.map((e) => domainOf(e.entity_id)))].sort(), [all]);
  const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const list = all.filter((e) => {
    const d = domainOf(e.entity_id);
    if (dom === "controlables" ? !allow.includes(d) : dom !== "todas" && d !== dom) return false;
    return !q || norm(`${e.name ?? ""} ${e.entity_id}`).includes(norm(q));
  });
  const call = (e: HaEntity, service: string, label: string) =>
    act.run(async () => { await api("POST", "/admin/api/ha/call", { entity: e.entity_id, service }); await reload(); }, `${e.name ?? e.entity_id}: ${label.toLowerCase()}.`);

  return (
    <div className="card">
      <div className="spread" style={{ gap: 8, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>Entidades {data && <span className="muted small">({list.length} de {all.length})</span>}</h3>
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          <input placeholder="Buscar…" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 180 }} />
          <select value={dom} onChange={(e) => setDom(e.target.value)} style={{ width: "auto" }}>
            <option value="controlables">Las que puede controlar</option>
            <option value="todas">Todas</option>
            {domains.map((d) => <option key={d} value={d}>{DOMAIN_LABEL[d] ?? d}</option>)}
          </select>
          <button className="btn small" onClick={() => void api("GET", "/admin/api/ha/entities?refresh=1").then(reload)}>Actualizar</button>
        </div>
      </div>
      {act.banner}
      {error && <p className="small" style={{ color: "var(--red)" }}>{error}</p>}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Nombre</th><th>Estado</th><th /></tr></thead>
          <tbody>
            {list.slice(0, 300).map((e) => {
              const d = domainOf(e.entity_id);
              const can = allow.includes(d);
              return (
                <tr key={e.entity_id}>
                  <td><b>{e.name ?? e.entity_id}</b><div className="small muted mono">{e.entity_id}</div></td>
                  <td className="small">{stateLabel(e.state)}</td>
                  <td>
                    <div className="row" style={{ justifyContent: "flex-end", gap: 6, flexWrap: "wrap" }}>
                      {can && (SERVICES[d] ?? []).filter(([sv]) => sv !== "toggle").slice(0, 3).map(([sv, label]) => (
                        <button key={sv} className="btn small" disabled={act.busy} onClick={() => void call(e, sv, label)}>{label}</button>
                      ))}
                      {can && <button className="btn small sun" onClick={() => setVoice(e)} title="Crear una acción de voz para esta entidad">Voz</button>}
                    </div>
                  </td>
                </tr>
              );
            })}
            {data && list.length === 0 && <tr><td colSpan={3} className="muted">No hay entidades con ese filtro.</td></tr>}
            {list.length > 300 && <tr><td colSpan={3} className="muted small">Mostrando 300. Buscá para achicar la lista.</td></tr>}
          </tbody>
        </table>
      </div>
      {voice && (
        <ActionForm
          initial={{ name: (voice.name ?? voice.entity_id).toLowerCase(), phrases: [(voice.name ?? voice.entity_id).toLowerCase()], kind: "ha", target: voice.entity_id, confirm: domainOf(voice.entity_id) === "cover" }}
          triggers={[]} flows={[]}
          onClose={() => setVoice(null)}
          onSaved={() => { setVoice(null); act.run(async () => {}, "Acción creada. Probala: «Alexa, pedile a mi loro que prenda …»."); }}
        />
      )}
    </div>
  );
}
