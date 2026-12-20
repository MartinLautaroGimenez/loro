import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background, BackgroundVariant, Controls, Handle, MiniMap, Position, ReactFlow, ReactFlowProvider, addEdge,
  useEdgesState, useNodesState, useReactFlow, type Connection, type Edge, type Node, type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { api, fmtAgo } from "../api";
import type { Meta } from "../App";
import { Link, navigate } from "../router";
import { StatusPill, useAction, useLoad } from "../ui";

type Data = Record<string, unknown> & { runStatus?: string; runError?: string };
type FNode = Node<Data>;

const TYPES: Array<{ type: string; label: string; defaults: Record<string, unknown> }> = [
  { type: "speech", label: "Speech", defaults: { speaker: "", text: "" } },
  { type: "audio", label: "Audio", defaults: { speaker: "", url: "https://" } },
  { type: "routine_trigger", label: "Routine Trigger", defaults: { trigger: "" } },
  { type: "wait", label: "Wait", defaults: { seconds: 5 } },
  { type: "set_variable", label: "Set Variable", defaults: { name: "", value: "", scope: "run" } },
  { type: "question", label: "Question", defaults: { speaker: "", text: "", timeoutSeconds: 60 } },
  { type: "condition", label: "Condition", defaults: { left: "", op: "eq", right: "" } },
  { type: "web_request", label: "Web Request", defaults: { method: "GET", url: "https://", headers: {}, timeoutSeconds: 10 } },
];
const LABEL: Record<string, string> = { start: "Start", ...Object.fromEntries(TYPES.map((t) => [t.type, t.label])) };
const HANDLE_LABEL: Record<string, string> = { next: "", si: "sí", no: "no", sin_respuesta: "sin resp.", true: "verdadero", false: "falso", ok: "ok", error: "error" };

function summary(type: string, d: Data): string {
  switch (type) {
    case "speech": return `${d.speaker || "?"}: “${d.text || ""}”`;
    case "audio": return `${d.speaker || "?"}: ${String(d.url ?? "").split("/").pop()}`;
    case "routine_trigger": return String(d.trigger || "?");
    case "wait": return `${d.seconds} s`;
    case "set_variable": return `${d.name || "?"} = ${d.value ?? ""}`;
    case "question": return `${d.speaker || "?"}: “${d.text || ""}”`;
    case "condition": return `${d.left} ${d.op} ${d.right ?? ""}`;
    case "web_request": return `${d.method} ${d.url}`;
    default: return "";
  }
}

function makeNodeComponent(handles: Record<string, string[]>) {
  return function FlowNodeView({ type, data, selected }: NodeProps<FNode>) {
    const outs = handles[type] ?? ["next"];
    return (
      <div className={`fnode ${type === "start" ? "start" : ""} ${selected ? "selected" : ""} ${data.runStatus ? `st-${data.runStatus}` : ""}`} title={data.runError}>
        {type !== "start" && <Handle type="target" position={Position.Left} />}
        <div className="t">{LABEL[type] ?? type}</div>
        {type !== "start" && <div className="s">{summary(type, data)}</div>}
        {outs.length > 1 && <div className="handles">{outs.map((h) => <span key={h}>{HANDLE_LABEL[h]}</span>)}</div>}
        {outs.map((h, i) => (
          <Handle key={h} id={h} type="source" position={outs.length > 1 ? Position.Bottom : Position.Right}
            style={outs.length > 1 ? { left: `${((i + 1) * 100) / (outs.length + 1)}%` } : undefined} />
        ))}
      </div>
    );
  };
}

export function FlowEditor(props: { slug: string; meta: Meta }) {
  return (
    <ReactFlowProvider>
      <Editor {...props} />
    </ReactFlowProvider>
  );
}

function Editor({ slug, meta }: { slug: string; meta: Meta }) {
  const flow = useLoad<{ id: string; slug: string; name: string; current_version: number; definition: { nodes: any[]; edges: any[] } }>(`/admin/api/flows/${slug}`);
  const speakers = useLoad<{ speakers: Array<{ slug: string; name: string }> }>("/admin/api/speakers");
  const triggers = useLoad<{ triggers: Array<{ slug: string; name: string }> }>("/admin/api/triggers");
  const [nodes, setNodes, onNodesChange] = useNodesState<FNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [runId, setRunId] = useState<string | null>(null);
  const [vars, setVars] = useState("{}");
  const loaded = useRef(false);
  const act = useAction();
  const rf = useReactFlow();
  const nodeTypes = useMemo(() => {
    const C = makeNodeComponent(meta.handles);
    return Object.fromEntries(["start", ...TYPES.map((t) => t.type)].map((t) => [t, C]));
  }, [meta.handles]);

  useEffect(() => {
    if (!flow.data || loaded.current) return;
    loaded.current = true;
    setName(flow.data.name);
    const def = flow.data.definition ?? { nodes: [], edges: [] };
    setNodes(def.nodes.map((n: any, i: number) => ({ id: n.id, type: n.type, data: n.data ?? {}, position: n.position ?? { x: 60 + i * 220, y: 120 } })));
    setEdges(def.edges.map((e: any, i: number) => ({ id: e.id ?? `e${i}-${e.source}-${e.target}`, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? "next" })));
  }, [flow.data, setNodes, setEdges]);

  // Estado de la última ejecución, por nodo.
  const run = useLoad<any>(runId ? `/admin/api/runs/${runId}` : null, runId ? 1000 : undefined);
  useEffect(() => {
    const states = run.data?.node_states ?? {};
    setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, runStatus: states[n.id]?.status, runError: states[n.id]?.error } })));
  }, [run.data, setNodes]);

  const onConnect = useCallback((c: Connection) => {
    setEdges((es) => addEdge({ ...c, sourceHandle: c.sourceHandle ?? "next", id: `e-${c.source}-${c.sourceHandle ?? "next"}-${c.target}` },
      // Una salida conecta con un solo nodo: reemplaza la anterior.
      es.filter((e) => !(e.source === c.source && (e.sourceHandle ?? "next") === (c.sourceHandle ?? "next")))));
  }, [setEdges]);

  const definition = () => ({
    version: 1,
    nodes: nodes.map((n) => {
      const { runStatus: _a, runError: _b, ...data } = n.data;
      return { id: n.id, type: n.type, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) }, data };
    }),
    edges: edges.map((e) => ({ id: e.id, source: e.source, target: e.target, sourceHandle: e.sourceHandle ?? "next" })),
  });

  const onDrop = (ev: React.DragEvent) => {
    ev.preventDefault();
    const type = ev.dataTransfer.getData("application/loro-node");
    const t = TYPES.find((x) => x.type === type);
    if (!t) return;
    const id = `${type}-${Math.random().toString(36).slice(2, 7)}`;
    const position = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { id, type, position, data: structuredClone(t.defaults), selected: true }]);
    setSelected(id);
  };
  const addAtCenter = (type: string) => {
    const t = TYPES.find((x) => x.type === type)!;
    const id = `${type}-${Math.random().toString(36).slice(2, 7)}`;
    // A la derecha del nodo seleccionado (o del último) y centrando la vista ahí.
    const anchor = nodes.find((n) => n.id === selected) ?? nodes.reduce<FNode | undefined>((a, n) => (!a || n.position.x > a.position.x ? n : a), undefined);
    const position = anchor ? { x: anchor.position.x + 240, y: anchor.position.y } : { x: 0, y: 0 };
    while (nodes.some((n) => Math.abs(n.position.x - position.x) < 180 && Math.abs(n.position.y - position.y) < 70)) position.y += 90;
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), { id, type, position, data: structuredClone(t.defaults), selected: true }]);
    setSelected(id);
    void rf.setCenter(position.x + 90, position.y + 30, { zoom: rf.getZoom(), duration: 200 });
  };

  const sel = nodes.find((n) => n.id === selected);
  const patch = (k: string, v: unknown) => setNodes((ns) => ns.map((n) => (n.id === selected ? { ...n, data: { ...n.data, [k]: v } } : n)));

  if (flow.error) return <div className="notice err">{flow.error} <Link to="/flows">Volver</Link></div>;
  if (!flow.data) return <p className="muted">Cargando…</p>;

  return (
    <>
      <div className="spread">
        <div>
          <div className="small"><Link to="/flows">← Flows</Link></div>
          <div className="row">
            <input value={name} onChange={(e) => setName(e.target.value)} style={{ fontSize: "1.3rem", fontWeight: 800, width: "auto" }} aria-label="Nombre del flow" />
            <span className="pill mono">{slug}</span><span className="pill">v{flow.data.current_version}</span>
          </div>
        </div>
        <div className="row">
          <button className="btn" disabled={act.busy} onClick={() => act.run(() => api("POST", "/admin/api/flows/validate", { definition: definition() }), "El flow es válido.")}>Validar</button>
          <button className="btn primary" disabled={act.busy} onClick={async () => {
            const r = await act.run(() => api<{ version: number }>("PUT", `/admin/api/flows/${slug}`, { name, definition: definition() }));
            if (r) { act.setMsg({ kind: "ok", text: `Guardado como versión ${(r as { version: number }).version}.` }); loaded.current = true; await flow.reload(); }
          }}>Guardar</button>
          <button className="btn sun" disabled={act.busy} onClick={async () => {
            let variables: unknown;
            try { variables = JSON.parse(vars || "{}"); } catch { act.setMsg({ kind: "err", text: "Las variables de prueba no son JSON válido." }); return; }
            const r = await act.run(() => api<{ runId: string }>("POST", `/admin/api/flows/${slug}/run`, { variables }));
            if (r) setRunId((r as { runId: string }).runId);
          }}>Probar (versión guardada)</button>
          <button className="btn danger" onClick={() => confirm("¿Borrar este flow y sus ejecuciones?") && act.run(async () => { await api("DELETE", `/admin/api/flows/${slug}`); navigate("/flows"); })}>Borrar</button>
        </div>
      </div>
      {act.banner}
      {run.data && (
        <div className={`notice ${run.data.status === "failed" ? "err" : run.data.status === "done" ? "ok" : ""}`}>
          Ejecución <code>{run.data.id.slice(0, 8)}</code>: <StatusPill status={run.data.status} /> {run.data.error && <> — {run.data.error}</>}
          <span className="small muted"> · {fmtAgo(run.data.created_at)}</span>
        </div>
      )}
      <div className="editor">
        <div className="palette" aria-label="Nodos disponibles">
          <div className="small muted" style={{ marginBottom: 8 }}>Arrastrá al lienzo (o tocá para agregar)</div>
          {TYPES.map((t) => (
            <div key={t.type} className="item" draggable onDragStart={(e) => e.dataTransfer.setData("application/loro-node", t.type)} onClick={() => addAtCenter(t.type)}>
              {t.label}
            </div>
          ))}
        </div>
        <div className="canvas" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
          <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
            onConnect={onConnect} onSelectionChange={({ nodes: s }) => setSelected(s[0]?.id ?? null)} fitView fitViewOptions={{ maxZoom: 1.1, padding: 0.3 }} deleteKeyCode={["Backspace", "Delete"]}>
            <Background variant={BackgroundVariant.Dots} gap={18} />
            <Controls />
            <MiniMap pannable zoomable />
          </ReactFlow>
        </div>
        <div className="inspector">
          {!sel && (
            <>
              <h3>Configuración</h3>
              <p className="small muted">Elegí un nodo para configurarlo. Para borrar, seleccioná y apretá Supr.</p>
              <p className="small muted">Usá <code>{"{{variable}}"}</code> o <code>{"{{global.nombre}}"}</code> en los textos. Máximo {meta.limits.maxNodes} nodos y {meta.limits.maxSteps} pasos por ejecución; no se permiten ciclos.</p>
              <label className="field">Variables de prueba (JSON)<textarea className="mono" value={vars} onChange={(e) => setVars(e.target.value)} /></label>
            </>
          )}
          {sel && (
            <NodeForm node={sel} patch={patch} voices={meta.voices}
              speakers={speakers.data?.speakers ?? []} triggers={triggers.data?.triggers ?? []}
              state={run.data?.node_states?.[sel.id]} />
          )}
        </div>
      </div>
    </>
  );
}

function NodeForm(props: {
  node: FNode; patch: (k: string, v: unknown) => void; voices: string[];
  speakers: Array<{ slug: string; name: string }>; triggers: Array<{ slug: string; name: string }>; state?: any;
}) {
  const { node, patch } = props;
  const d = node.data;
  const text = (k: string, label: string, hint?: string, area = false) => (
    <label className="field">{label}{hint && <small>{hint}</small>}
      {area ? <textarea value={String(d[k] ?? "")} onChange={(e) => patch(k, e.target.value)} />
        : <input value={String(d[k] ?? "")} onChange={(e) => patch(k, e.target.value)} />}
    </label>
  );
  const num = (k: string, label: string, min: number, max: number, step = 1) => (
    <label className="field">{label}<input type="number" min={min} max={max} step={step} value={Number(d[k] ?? 0)} onChange={(e) => patch(k, Number(e.target.value))} /></label>
  );
  const speaker = (
    <label className="field">Speaker
      <select value={String(d.speaker ?? "")} onChange={(e) => patch("speaker", e.target.value)}>
        <option value="">Elegí…</option>{props.speakers.map((s) => <option key={s.slug} value={s.slug}>{s.name}</option>)}
      </select></label>
  );
  const voice = (
    <label className="field">Voz<select value={String(d.voice ?? "")} onChange={(e) => patch("voice", e.target.value || null)}>
      <option value="">La del speaker</option>{props.voices.map((v) => <option key={v}>{v}</option>)}</select></label>
  );
  return (
    <>
      <h3>{LABEL[node.type ?? ""]} <span className="pill mono small">{node.id}</span></h3>
      {props.state && (
        <div className={`notice small ${props.state.status === "error" || props.state.status === "expired" ? "err" : "ok"}`}>
          <StatusPill status={props.state.status} /> {props.state.error}
          {props.state.detail && <pre className="small">{JSON.stringify(props.state.detail, null, 1)}</pre>}
        </div>
      )}
      {node.type === "start" && <p className="small muted">Punto de entrada. Recibe las variables de <code>POST /v1/flow</code>.</p>}
      {node.type === "speech" && <>{speaker}{text("text", "Texto", "Hasta ~8000 caracteres en total por respuesta.", true)}{voice}
        <p className="small muted">Audio y Speech seguidos del mismo speaker salen juntos en una sola respuesta.</p></>}
      {node.type === "audio" && <>{speaker}{text("url", "URL del MP3", "HTTPS, MP3 MPEG-2, 48 kbps, 16000/22050/24000 Hz. Hasta 5 audios y 240 s por respuesta.")}</>}
      {node.type === "routine_trigger" && (
        <label className="field">Trigger<select value={String(d.trigger ?? "")} onChange={(e) => patch("trigger", e.target.value)}>
          <option value="">Elegí…</option>{props.triggers.map((t) => <option key={t.slug} value={t.slug}>{t.name}</option>)}</select></label>
      )}
      {node.type === "wait" && num("seconds", "Segundos", 0.1, 3600, 0.1)}
      {node.type === "set_variable" && <>{text("name", "Nombre")}{text("value", "Valor", "Admite {{variables}}.")}
        <label className="field">Alcance<select value={String(d.scope ?? "run")} onChange={(e) => patch("scope", e.target.value)}>
          <option value="run">Esta ejecución</option><option value="global">Global (todas)</option></select></label></>}
      {node.type === "question" && <>{speaker}{text("text", "Pregunta", "Se responde con sí o no.", true)}{voice}
        {num("timeoutSeconds", "Espera máxima (s)", 15, 300)}
        <p className="small muted">Salidas: sí, no y sin respuesta.</p></>}
      {node.type === "condition" && <>{text("left", "Valor", "Por ejemplo {{resp.status}}")}
        <label className="field">Comparación<select value={String(d.op ?? "eq")} onChange={(e) => patch("op", e.target.value)}>
          {[["eq", "es igual a"], ["neq", "es distinto de"], ["contains", "contiene"], ["gt", "es mayor que"], ["lt", "es menor que"], ["empty", "está vacío"], ["not_empty", "no está vacío"]]
            .map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        {d.op !== "empty" && d.op !== "not_empty" && text("right", "Contra")}</>}
      {node.type === "web_request" && <>
        <label className="field">Método<select value={String(d.method ?? "GET")} onChange={(e) => patch("method", e.target.value)}>
          {["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => <option key={m}>{m}</option>)}</select></label>
        {text("url", "URL", "Solo destinos públicos: se bloquean IPs privadas y redirecciones hacia ellas.")}
        {d.method !== "GET" && text("body", "Cuerpo", undefined, true)}
        {text("saveAs", "Guardar respuesta en", "Ej. resp → {{resp.status}} y {{resp.body.campo}}")}
        {num("timeoutSeconds", "Tiempo límite (s)", 1, 15)}</>}
    </>
  );
}
