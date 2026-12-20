import { useState } from "react";
import { api, fmtAgo } from "../api";
import { Modal, useAction, useLoad } from "../ui";

interface Token { id: string; name: string; prefix: string; scopes: string[]; created_at: string; last_used_at: string | null; revoked_at: string | null }

export function Tokens() {
  const { data, reload } = useLoad<{ tokens: Token[] }>("/admin/api/tokens");
  const [creating, setCreating] = useState(false);
  const act = useAction();
  return (
    <>
      <div className="spread">
        <div>
          <h1>Tokens</h1>
          <p className="lead" style={{ margin: 0 }}>Para la API. Van en el header <code>Authorization: Bearer …</code>, nunca en la URL.</p>
        </div>
        <button className="btn primary" onClick={() => setCreating(true)}>Nuevo token</button>
      </div>
      {act.banner}
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Nombre</th><th>Prefijo</th><th>Permisos</th><th>Último uso</th><th /></tr></thead>
          <tbody>
            {data?.tokens.map((t) => (
              <tr key={t.id} style={t.revoked_at ? { opacity: 0.5 } : undefined}>
                <td><b>{t.name}</b>{t.revoked_at && <> <span className="pill err">revocado</span></>}</td>
                <td className="mono">{t.prefix}…</td>
                <td>{t.scopes.map((s) => <span key={s} className="pill mono" style={{ marginRight: 4 }}>{s}</span>)}</td>
                <td className="small">{fmtAgo(t.last_used_at)}</td>
                <td>{!t.revoked_at && <button className="btn small danger" onClick={() => confirm(`¿Revocar "${t.name}"? Deja de funcionar al instante.`) &&
                  act.run(async () => { await api("POST", `/admin/api/tokens/${t.id}/revoke`, {}); await reload(); }, "Token revocado.")}>Revocar</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {creating && <NewToken onClose={() => { setCreating(false); void reload(); }} />}
    </>
  );
}

function NewToken({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState("flow:timbre");
  const [token, setToken] = useState<string>();
  const act = useAction();
  return (
    <Modal title="Nuevo token" onClose={onClose}>
      {act.banner}
      {token ? (
        <>
          <div className="notice">Copialo ahora: no se vuelve a mostrar. Guardalo en tu gestor de contraseñas o en el firmware, nunca en el repo.</div>
          <pre>{token}</pre>
          <div className="row">
            <button className="btn primary" onClick={() => navigator.clipboard.writeText(token)}>Copiar</button>
            <button className="btn" onClick={onClose}>Listo</button>
          </div>
        </>
      ) : (
        <form onSubmit={async (e) => {
          e.preventDefault();
          const r = await act.run(() => api<{ token: string }>("POST", "/admin/api/tokens", {
            name, scopes: scopes.split(/[\s,]+/).filter(Boolean),
          }));
          if (r) setToken((r as { token: string }).token);
        }}>
          <label className="field">Nombre<input value={name} onChange={(e) => setName(e.target.value)} required placeholder="Timbre ESP32" /></label>
          <label className="field">Permisos<small>
            Separados por espacio. <code>flow:timbre</code> solo ejecuta ese flow · <code>announce:cocina</code> · <code>trigger:luces</code> ·
            <code>announce:*</code> · <code>read</code> (consultas) · <code>*</code> (todo).
          </small><input className="mono" value={scopes} onChange={(e) => setScopes(e.target.value)} required /></label>
          <button className="btn primary" disabled={act.busy}>Crear</button>
        </form>
      )}
    </Modal>
  );
}
