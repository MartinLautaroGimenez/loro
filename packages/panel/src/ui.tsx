import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "./api";

/** Carga datos y permite recargar. `every` refresca solo (ms). */
export function useLoad<T>(path: string | null, every?: number) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<string | undefined>();
  const load = useCallback(async () => {
    if (!path) return;
    try {
      setData(await api<T>("GET", path));
      setError(undefined);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [path]);
  useEffect(() => {
    void load();
    if (!every) return;
    const t = setInterval(() => void load(), every);
    return () => clearInterval(t);
  }, [load, every]);
  return { data, error, reload: load };
}

/** Ejecuta una acción mostrando error/ok. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string; issues?: string[] } | undefined>();
  const run = async (fn: () => Promise<unknown>, okText?: string) => {
    setBusy(true);
    setMsg(undefined);
    try {
      const r = await fn();
      if (okText) setMsg({ kind: "ok", text: okText });
      return r;
    } catch (e) {
      setMsg({ kind: "err", text: (e as Error).message, issues: e instanceof ApiError ? e.issues : undefined });
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  const banner = msg ? (
    <div className={`notice ${msg.kind}`} role="status">
      {msg.text}
      {msg.issues && msg.issues.length > 1 && (
        <ul className="small">{msg.issues.map((i) => <li key={i}>{i}</li>)}</ul>
      )}
    </div>
  ) : null;
  return { busy, run, banner, setMsg };
}

export function Modal(props: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [props]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={props.title}>
        <div className="spread" style={{ marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>{props.title}</h2>
          <button className="btn small" onClick={props.onClose} aria-label="Cerrar">✕</button>
        </div>
        {props.children}
      </div>
    </div>
  );
}

export function BridgePill({ connected, commissioned }: { connected: boolean; commissioned: boolean | null }) {
  if (!connected) return <span className="pill err"><span className="dot" /> Puente desconectado</span>;
  if (commissioned === false) return <span className="pill warn"><span className="dot" /> Puente sin emparejar</span>;
  return <span className="pill ok"><span className="dot" /> Puente conectado</span>;
}

const STATUS: Record<string, [string, string]> = {
  queued: ["En cola", "info"], running: ["Ejecutando", "info"], waiting: ["Esperando", "warn"],
  done: ["Terminado", "ok"], failed: ["Falló", "err"], cancelled: ["Cancelado", ""],
  ok: ["OK", "ok"], sent: ["Enviado", "warn"], delivered: ["Entregado", "ok"], expired: ["Venció", "err"], error: ["Error", "err"],
};
export function StatusPill({ status }: { status: string }) {
  const [label, cls] = STATUS[status] ?? [status, ""];
  return <span className={`pill ${cls}`}>{label}</span>;
}

export const KIND_LABEL: Record<string, string> = { contact: "Sensor de contacto", button: "Botón" };

/** Estado del puente, chico, para el pie del menú. */
export function BridgeDot() {
  const { data } = useLoad<{ bridge: { connected: boolean; commissioned: boolean | null } }>("/admin/api/summary", 10000);
  if (!data) return null;
  const b = data.bridge;
  const [cls, label] = !b.connected ? ["err", "Puente desconectado"] : b.commissioned === false ? ["warn", "Puente sin emparejar"] : ["ok", "Puente conectado"];
  return <div className={`bridge-dot ${cls}`}><span className="dot" /> {label}</div>;
}
