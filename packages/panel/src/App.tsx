import { useEffect, useState } from "react";
import { api } from "./api";
import { Link, navigate, usePath } from "./router";
import { Home } from "./pages/Home";
import { Speakers } from "./pages/Speakers";
import { Triggers } from "./pages/Triggers";
import { Flows } from "./pages/Flows";
import { FlowEditor } from "./pages/FlowEditor";
import { Tokens } from "./pages/Tokens";
import { Playground } from "./pages/Playground";
import { Log } from "./pages/Log";
import { Guide } from "./pages/Guide";

export interface Meta {
  voices: string[];
  handles: Record<string, string[]>;
  limits: { maxNodes: number; maxSteps: number };
}

const NAV: Array<[string, string]> = [
  ["/", "Inicio"], ["/speakers", "Speakers"], ["/triggers", "Routine Triggers"], ["/flows", "Flows"],
  ["/registro", "Registro"], ["/tokens", "Tokens"], ["/playground", "Playground"], ["/guia", "Guía de rutinas"],
];

export function App() {
  const [meta, setMeta] = useState<Meta | null | undefined>();
  const [open, setOpen] = useState(false);
  const path = usePath();

  useEffect(() => {
    api<Meta>("GET", "/admin/api/me").then(setMeta, () => setMeta(null));
  }, []);

  if (meta === undefined) return null;
  if (meta === null) return <Login onDone={() => api<Meta>("GET", "/admin/api/me").then(setMeta)} />;

  let page: React.ReactNode;
  const flowMatch = /^\/flows\/([^/]+)$/.exec(path);
  if (flowMatch) page = <FlowEditor slug={decodeURIComponent(flowMatch[1]!)} meta={meta} />;
  else
    page = ({
      "/": <Home />, "/speakers": <Speakers voices={meta.voices} />, "/triggers": <Triggers />, "/flows": <Flows />,
      "/registro": <Log />, "/tokens": <Tokens />, "/playground": <Playground />, "/guia": <Guide />,
    } as Record<string, React.ReactNode>)[path] ?? <p>Página inexistente. <Link to="/">Volver al inicio</Link></p>;

  const active = (to: string) => (to === "/" ? path === "/" : path.startsWith(to));
  return (
    <div className="shell">
      <div className="topbar">
        <span className="brand" style={{ margin: 0 }}><img src="/favicon.svg" alt="" /> Loro</span>
        <button className="btn small" onClick={() => setOpen(true)} aria-label="Abrir menú">Menú</button>
      </div>
      <aside className={`side ${open ? "open" : ""}`}>
        <div className="spread" style={{ marginBottom: 0 }}>
          <span className="brand"><img src="/favicon.svg" alt="" /> Loro</span>
          {open && <button className="btn small" onClick={() => setOpen(false)} aria-label="Cerrar menú">✕</button>}
        </div>
        <nav className="nav">
          {NAV.map(([to, label]) => (
            <Link key={to} to={to} className={active(to) ? "on" : ""} onClick={() => setOpen(false)}>{label}</Link>
          ))}
        </nav>
        <div className="foot">
          <button className="btn small" onClick={async () => { await api("POST", "/admin/logout", {}); setMeta(null); navigate("/"); }}>
            Cerrar sesión
          </button>
        </div>
      </aside>
      <main className="main">{page}</main>
    </div>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  return (
    <div className="login">
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api("POST", "/admin/login", { password });
            onDone();
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <img src="/favicon.svg" alt="" width={56} height={56} />
        <h1>Loro</h1>
        <p className="muted">Tu puente entre HTTP y Alexa</p>
        {error && <div className="notice err">{error}</div>}
        <label className="field" style={{ textAlign: "left" }}>
          Contraseña
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
        </label>
        <button className="btn primary" disabled={busy || !password} style={{ width: "100%" }}>Entrar</button>
      </form>
    </div>
  );
}
