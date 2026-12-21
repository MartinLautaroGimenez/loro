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
import { Variables } from "./pages/Variables";
import { Assistant } from "./pages/Assistant";
import { Schedules } from "./pages/Schedules";
import { History } from "./pages/History";
import { Connect } from "./pages/Connect";
import { HomeAssistant } from "./pages/HomeAssistant";
import { NavIcon } from "./icons";
import { BridgeDot } from "./ui";

export interface Meta {
  voices: string[];
  handles: Record<string, string[]>;
  limits: { maxNodes: number; maxSteps: number };
}

const NAV: Array<{ section?: string; items: Array<[string, string, string]> }> = [
  { items: [["/", "Inicio", "home"]] },
  { section: "Dispositivos", items: [["/speakers", "Speakers", "speaker"], ["/triggers", "Routine Triggers", "trigger"], ["/asistente", "Asistente", "assistant"], ["/home-assistant", "Home Assistant", "house"]] },
  { section: "Automatización", items: [["/flows", "Flows", "flow"], ["/horarios", "Horarios", "clock"], ["/variables", "Variables", "variable"], ["/historial", "Historial", "history"], ["/registro", "Registro", "log"]] },
  { section: "Conexión", items: [["/conectar", "Conectar", "link"], ["/tokens", "Tokens", "token"], ["/playground", "Playground", "play"], ["/guia", "Guía de rutinas", "guide"]] },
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
      "/registro": <Log />, "/variables": <Variables />, "/tokens": <Tokens />, "/playground": <Playground />, "/guia": <Guide />, "/asistente": <Assistant />, "/horarios": <Schedules />, "/historial": <History />, "/conectar": <Connect />, "/home-assistant": <HomeAssistant />,
    } as Record<string, React.ReactNode>)[path] ?? <p>Página inexistente. <Link to="/">Volver al inicio</Link></p>;

  const active = (to: string) => (to === "/" ? path === "/" : path.startsWith(to));
  return (
    <div className={`shell ${flowMatch ? "wide" : ""}`}>
      <div className="topbar">
        <span className="brand"><img src="/favicon.svg" alt="" /> Loro</span>
        <button className="iconbtn dark" onClick={() => setOpen(true)} aria-label="Abrir menú"><NavIcon name="menu" /></button>
      </div>
      <aside className={`side ${open ? "open" : ""}`}>
        <div className="side-head">
          <span className="brand"><img src="/favicon.svg" alt="" /> Loro</span>
          {open && <button className="iconbtn dark" onClick={() => setOpen(false)} aria-label="Cerrar menú"><NavIcon name="close" /></button>}
        </div>
        <nav className="nav">
          {NAV.map((g, i) => (
            <div key={i} className="nav-group">
              {g.section && <div className="nav-title">{g.section}</div>}
              {g.items.map(([to, label, icon]) => (
                <Link key={to} to={to} className={active(to) ? "on" : ""} onClick={() => setOpen(false)}>
                  <NavIcon name={icon} /> {label}
                </Link>
              ))}
            </div>
          ))}
        </nav>
        <div className="foot">
          <BridgeDot />
          <button className="navbtn" onClick={async () => { await api("POST", "/admin/logout", {}); setMeta(null); navigate("/"); }}>
            <NavIcon name="logout" /> Cerrar sesión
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
