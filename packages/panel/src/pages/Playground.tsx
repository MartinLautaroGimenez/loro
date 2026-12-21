import { useState } from "react";

const EXAMPLES: Record<string, { method: string; path: string; body?: string }> = {
  announce: { method: "POST", path: "/v1/announce", body: '{\n  "speaker": "cocina",\n  "text": "La comida está lista"\n}' },
  trigger: { method: "POST", path: "/v1/trigger", body: '{\n  "trigger": "luces"\n}' },
  flow: { method: "POST", path: "/v1/flow", body: '{\n  "flow": "timbre",\n  "variables": { "quien": "el cartero" }\n}' },
  hook: { method: "POST", path: "/v1/hook/aviso", body: '{\n  "mensaje": "Se abrió el portón"\n}' },
  devices: { method: "GET", path: "/v1/devices" },
  flows: { method: "GET", path: "/v1/flows" },
};

/** Prueba la API pública con un token. El token queda solo en la memoria de esta pestaña. */
export function Playground() {
  const [token, setToken] = useState("");
  const [ex, setEx] = useState("announce");
  const [method, setMethod] = useState(EXAMPLES.announce!.method);
  const [path, setPath] = useState(EXAMPLES.announce!.path);
  const [body, setBody] = useState(EXAMPLES.announce!.body ?? "");
  const [idem, setIdem] = useState("");
  const [result, setResult] = useState<{ status: number; ms: number; text: string }>();
  const [busy, setBusy] = useState(false);

  const pick = (k: string) => {
    const e = EXAMPLES[k]!;
    setEx(k); setMethod(e.method); setPath(e.path); setBody(e.body ?? "");
  };
  const send = async () => {
    setBusy(true);
    const t0 = performance.now();
    try {
      const r = await fetch(path, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(idem ? { "idempotency-key": idem } : {}) },
        body: method !== "GET" ? body : undefined,
        credentials: "omit",
      });
      const text = await r.text();
      let pretty = text;
      try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch { /* texto */ }
      setResult({ status: r.status, ms: Math.round(performance.now() - t0), text: pretty });
    } finally {
      setBusy(false);
    }
  };
  const curl = `curl -s -X ${method} ${location.origin}${path} \\\n  -H "Authorization: Bearer $LORO_TOKEN"${method !== "GET" ? ` \\\n  -H "Content-Type: application/json"` : ""}${idem ? ` \\\n  -H "Idempotency-Key: ${idem}"` : ""}${method !== "GET" ? ` \\\n  -d '${body.replace(/\s*\n\s*/g, " ")}'` : ""}`;

  return (
    <>
      <h1>Playground</h1>
      <p className="lead">Probá la API pública como lo haría un script o el ESP32.</p>
      <div className="grid two">
        <div className="card">
          <label className="field">Token<small>No se guarda: vive solo en esta pestaña.</small>
            <input type="password" className="mono" value={token} onChange={(e) => setToken(e.target.value)} placeholder="loro_…" autoComplete="off" /></label>
          <div className="row" style={{ marginBottom: 12 }}>
            {Object.keys(EXAMPLES).map((k) => <button key={k} className={`btn small ${ex === k ? "primary" : ""}`} onClick={() => pick(k)}>{k}</button>)}
          </div>
          <div className="row" style={{ marginBottom: 12 }}>
            <select value={method} onChange={(e) => setMethod(e.target.value)} style={{ width: 100 }}><option>GET</option><option>POST</option></select>
            <input className="mono" value={path} onChange={(e) => setPath(e.target.value)} style={{ flex: 1, width: "auto" }} />
          </div>
          {method !== "GET" && <label className="field">Cuerpo JSON<textarea className="mono" rows={7} value={body} onChange={(e) => setBody(e.target.value)} /></label>}
          <label className="field">Idempotency-Key (opcional)<input className="mono" value={idem} onChange={(e) => setIdem(e.target.value)} /></label>
          <button className="btn primary" disabled={busy || !token} onClick={send}>Enviar</button>
        </div>
        <div className="card">
          <h3>Respuesta {result && <span className={`pill ${result.status < 300 ? "ok" : "err"}`}>{result.status} · {result.ms} ms</span>}</h3>
          <pre style={{ minHeight: 120 }}>{result?.text ?? "—"}</pre>
          <h3>Equivalente con curl</h3>
          <pre>{curl}</pre>
        </div>
      </div>
    </>
  );
}
