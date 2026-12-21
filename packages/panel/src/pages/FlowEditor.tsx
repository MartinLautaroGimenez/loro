import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Background, BackgroundVariant, Controls, Handle, MiniMap, Position, ReactFlow, ReactFlowProvider, addEdge,
  useEdgesState, useNodesState, useReactFlow, type Connection, type Edge, type Node, type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { SOUND_CATEGORIES, SOUNDS, soundPreviewUrl } from "@loro/protocol/sounds";
import { api, fmtAgo } from "../api";
import type { Meta } from "../App";
import { Link, navigate } from "../router";
import { StatusPill, useAction, useLoad } from "../ui";
import { EntityPicker, SERVICES, domainOf } from "../ha";

type Data = Record<string, unknown> & { runStatus?: string; runError?: string };
type FNode = Node<Data>;

interface NodeType {
  type: string;
  label: string;
  hint: string;
  group: string;
  color: string;
  defaults: Record<string, unknown>;
}

const DEFAULT_SOUND = "home/amzn_sfx_doorbell_chime_01";

const TYPES: NodeType[] = [
  { type: "speech", label: "Hablar", hint: "Decir un texto", group: "Parlante", color: "#2f9e6a", defaults: { speaker: "", text: "" } },
  { type: "audio", label: "Sonido", hint: "Timbre, campana o MP3", group: "Parlante", color: "#7a5cc7", defaults: { speaker: "", sound: DEFAULT_SOUND } },
  { type: "question", label: "Preguntar", hint: "Respuesta sí o no", group: "Parlante", color: "#2c6e9b", defaults: { speaker: "", text: "", timeoutSeconds: 60 } },
  { type: "routine_trigger", label: "Rutina", hint: "Ejecutar una rutina de Alexa", group: "Casa", color: "#d9a933", defaults: { trigger: "" } },
  { type: "ha_call", label: "Home Assistant", hint: "Prender, apagar, abrir…", group: "Casa", color: "#2b8fb3", defaults: { entity: "", service: "turn_on" } },
  { type: "ha_state", label: "Estado de HA", hint: "Leer una entidad", group: "Casa", color: "#4f7fa8", defaults: { entity: "", saveAs: "estado" } },
  { type: "wait", label: "Esperar", hint: "Pausa de unos segundos", group: "Lógica", color: "#6b7d72", defaults: { seconds: 5 } },
  { type: "condition", label: "Condición", hint: "Seguir por un camino u otro", group: "Lógica", color: "#c8443f", defaults: { left: "", op: "eq", right: "" } },
  { type: "set_variable", label: "Variable", hint: "Guardar un valor", group: "Lógica", color: "#3d5246", defaults: { name: "", value: "", scope: "run" } },
  { type: "web_request", label: "Pedido web", hint: "Llamar a una URL pública", group: "Internet", color: "#1f6f4a", defaults: { method: "GET", url: "https://", headers: {}, timeoutSeconds: 10 } },
];
const BY_TYPE: Record<string, NodeType> = Object.fromEntries(TYPES.map((t) => [t.type, t]));
const LABEL: Record<string, string> = { start: "Inicio", ...Object.fromEntries(TYPES.map((t) => [t.type, t.label])) };
const HANDLE_LABEL: Record<string, string> = { next: "", si: "sí", no: "no", sin_respuesta: "sin resp.", true: "verdadero", false: "falso", ok: "ok", error: "error" };
const GROUPS = [...new Set(TYPES.map((t) => t.group))];

/** Íconos propios, trazos simples de 20×20. */
function Icon({ type, size = 18 }: { type: string; size?: number }) {
  const p = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const paths: Record<string, React.ReactNode> = {
    start: <path {...p} d="M7 5l8 5-8 5z" />,
    speech: <><path {...p} d="M4 5h12v8H9l-4 3v-3H4z" /><path {...p} d="M7 9h6" /></>,
    audio: <><path {...p} d="M8 14V5l8-2v9" /><circle {...p} cx="6" cy="14" r="2" /><circle {...p} cx="14" cy="12" r="2" /></>,
    question: <><circle {...p} cx="10" cy="10" r="7" /><path {...p} d="M8 8a2 2 0 1 1 3 1.7c-.7.4-1 .8-1 1.6M10 14h0" /></>,
    routine_trigger: <path {...p} d="M11 2L5 11h4l-1 7 6-9h-4z" />,
    wait: <><circle {...p} cx="10" cy="10" r="7" /><path {...p} d="M10 6v4l3 2" /></>,
    condition: <><path {...p} d="M4 10h5l3-4h4M12 14h4M9 10l3 4" /></>,
    set_variable: <><path {...p} d="M7 4c-2 0-2 2-2 3s-1 3-2 3c1 0 2 2 2 3s0 3 2 3M13 4c2 0 2 2 2 3s1 3 2 3c-1 0-2 2-2 3s0 3-2 3" /></>,
    ha_call: <><path {...p} d="M3 10l7-6 7 6M5 8.5V16h10V8.5" /><path {...p} d="M10 9v3.5" /><path {...p} d="M8 10.2a2.6 2.6 0 1 0 4 0" /></>,
    ha_state: <><path {...p} d="M3 10l7-6 7 6M5 8.5V16h10V8.5" /><circle {...p} cx="10" cy="12" r="1.6" /></>,
    web_request: <><circle {...p} cx="10" cy="10" r="7" /><path {...p} d="M3 10h14M10 3c2.5 2.5 2.5 11.5 0 14M10 3c-2.5 2.5-2.5 11.5 0 14" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">{paths[type] ?? null}</svg>;
}

const SpeakerNames = createContext<Record<string, string>>({});

function summary(type: string, d: Data, names: Record<string, string>): { title: string; sub?: string } {
  const spk = d.speaker ? names[String(d.speaker)] ?? String(d.speaker) : "Sin parlante";
  switch (type) {
    case "speech": return { title: d.text ? `“${d.text}”` : "Sin texto", sub: spk };
    case "audio": {
      const s = d.sound ? SOUNDS.get(String(d.sound)) : undefined;
      return { title: s ? s.name : d.url ? (/\/media\/[0-9a-f-]{36}\.mp3$/.test(String(d.url)) ? "Audio propio" : String(d.url).split("/").pop() || "MP3") : "Sin sonido", sub: spk };
    }
    case "question": return { title: d.text ? `“${d.text}”` : "Sin pregunta", sub: spk };
    case "routine_trigger": return { title: String(d.trigger || "Elegí una rutina") };
    case "wait": return { title: `${d.seconds} s` };
    case "set_variable": return { title: `${d.name || "?"} = ${d.value ?? ""}` };
    case "condition": return { title: `${d.left || "?"} ${d.op} ${d.right ?? ""}` };
    case "ha_call": {
      const sv = SERVICES[domainOf(String(d.entity ?? ""))]?.find(([k]) => k === d.service)?.[1] ?? (d.service ? String(d.service) : "Alternar");
      return { title: d.entity ? String(d.entity) : "Elegí una entidad", sub: sv };
    }
    case "ha_state": return { title: d.entity ? String(d.entity) : "Elegí una entidad", sub: `→ {{${d.saveAs || "?"}.state}}` };
    case "web_request": return { title: `${d.method} ${String(d.url ?? "").replace(/^https?:\/\//, "")}` };
    default: return { title: "" };
  }
}

function makeNodeComponent(handles: Record<string, string[]>) {
  return function FlowNodeView({ type, data, selected }: NodeProps<FNode>) {
    const names = useContext(SpeakerNames);
    const outs = handles[type] ?? ["next"];
    const meta = BY_TYPE[type];
    if (type === "start") {
      return (
        <div className={`fnode start ${selected ? "selected" : ""} ${data.runStatus ? `st-${data.runStatus}` : ""}`}>
          <span className="ic"><Icon type="start" size={16} /></span> Inicio
          <Handle id="next" type="source" position={Position.Right} />
        </div>
      );
    }
    const { title, sub } = summary(type, data, names);
    return (
      <div className={`fnode ${selected ? "selected" : ""} ${data.runStatus ? `st-${data.runStatus}` : ""}`} title={data.runError}>
        <Handle type="target" position={Position.Left} />
        <div className="fhead">
          <span className="ic" style={{ background: meta?.color }}><Icon type={type} size={15} /></span>
          <span className="t">{LABEL[type] ?? type}</span>
          {data.runStatus && <span className="dot" />}
        </div>
        <div className="s">{title}</div>
        {sub && <div className="sub">{sub}</div>}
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
    // Encuadra el nodo nuevo junto con el anterior, para ver cómo se conectan.
    setTimeout(() => void rf.fitView({ nodes: anchor ? [{ id: anchor.id }, { id }] : [{ id }], padding: 0.5, maxZoom: 1.1, duration: 200 }), 30);
  };

  const sel = nodes.find((n) => n.id === selected);
  const speakerNames = useMemo(() => Object.fromEntries((speakers.data?.speakers ?? []).map((x) => [x.slug, x.name])), [speakers.data]);
  const removeSelected = () => {
    if (!sel || sel.type === "start") return;
    setNodes((ns) => ns.filter((n) => n.id !== sel.id));
    setEdges((es) => es.filter((e) => e.source !== sel.id && e.target !== sel.id));
    setSelected(null);
  };
  const patch = (k: string, v: unknown) =>
    setNodes((ns) => ns.map((n) => {
      if (n.id !== selected) return n;
      const data = { ...n.data, [k]: v };
      if (v === undefined) delete data[k];
      return { ...n, data };
    }));

  if (flow.error) return <div className="notice err">{flow.error} <Link to="/flows">Volver</Link></div>;
  if (!flow.data) return <p className="muted">Cargando…</p>;

  return (
    <SpeakerNames.Provider value={speakerNames}>
      <div className="ebar">
        <Link to="/flows" className="back">← Flows</Link>
        <input className="ename" value={name} onChange={(e) => setName(e.target.value)} aria-label="Nombre del flow" />
        <span className="pill mono">{slug}</span><span className="pill">v{flow.data.current_version}</span>
        <div className="grow" />
        <button className="btn" disabled={act.busy} onClick={() => act.run(() => api("POST", "/admin/api/flows/validate", { definition: definition() }), "El flow es válido.")}>Validar</button>
        <button className="btn sun" disabled={act.busy} title="Ejecuta la última versión guardada" onClick={async () => {
          let variables: unknown;
          try { variables = JSON.parse(vars || "{}"); } catch { act.setMsg({ kind: "err", text: "Las variables de prueba no son JSON válido." }); return; }
          const r = await act.run(() => api<{ runId: string }>("POST", `/admin/api/flows/${slug}/run`, { variables }));
          if (r) setRunId((r as { runId: string }).runId);
        }}>▶ Probar</button>
        <button className="btn primary" disabled={act.busy} onClick={async () => {
          const r = await act.run(() => api<{ version: number }>("PUT", `/admin/api/flows/${slug}`, { name, definition: definition() }));
          if (r) { act.setMsg({ kind: "ok", text: `Guardado como versión ${(r as { version: number }).version}.` }); loaded.current = true; await flow.reload(); }
        }}>Guardar</button>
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
          <div className="phead">Nodos <span className="small muted">arrastrá o tocá</span></div>
          {GROUPS.map((g) => (
            <div key={g} className="pgroup">
              <div className="gl">{g}</div>
              {TYPES.filter((t) => t.group === g).map((t) => (
                <div key={t.type} className="item" draggable onDragStart={(e) => e.dataTransfer.setData("application/loro-node", t.type)} onClick={() => addAtCenter(t.type)}>
                  <span className="ic" style={{ background: t.color }}><Icon type={t.type} size={15} /></span>
                  <span><b>{t.label}</b><small>{t.hint}</small></span>
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="canvas" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
          <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange}
            onConnect={onConnect} onSelectionChange={({ nodes: s }) => setSelected(s[0]?.id ?? null)} fitView fitViewOptions={{ maxZoom: 1.1, padding: 0.3 }} deleteKeyCode={["Backspace", "Delete"]}
            defaultEdgeOptions={{ type: "smoothstep" }}>
            <Background variant={BackgroundVariant.Dots} gap={18} />
            <Controls />
            <MiniMap pannable zoomable />
          </ReactFlow>
        </div>
        <div className="inspector">
          {!sel && (
            <>
              <h3>Configuración</h3>
              <p className="small muted">Elegí un nodo para configurarlo.</p>
              <p className="small muted">Usá <code>{"{{variable}}"}</code> o <code>{"{{global.nombre}}"}</code> en los textos. Máximo {meta.limits.maxNodes} nodos y {meta.limits.maxSteps} pasos por ejecución; no se permiten ciclos.</p>
              <label className="field">Variables de prueba (JSON)<textarea className="mono" value={vars} onChange={(e) => setVars(e.target.value)} /></label>
              <hr />
              <button className="btn danger small" onClick={() => confirm("¿Borrar este flow y sus ejecuciones?") && act.run(async () => { await api("DELETE", `/admin/api/flows/${slug}`); navigate("/flows"); })}>Borrar flow</button>
            </>
          )}
          {sel && (
            <NodeForm node={sel} patch={patch} voices={meta.voices} onDelete={removeSelected}
              speakers={speakers.data?.speakers ?? []} triggers={triggers.data?.triggers ?? []}
              state={run.data?.node_states?.[sel.id]} />
          )}
        </div>
      </div>
    </SpeakerNames.Provider>
  );
}

function NodeForm(props: {
  node: FNode; patch: (k: string, v: unknown) => void; voices: string[]; onDelete: () => void;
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
    <label className="field">Parlante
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
      <div className="ihead">
        <span className="ic" style={{ background: BY_TYPE[node.type ?? ""]?.color ?? "var(--green)" }}><Icon type={node.type ?? "start"} size={16} /></span>
        <div className="grow"><b>{LABEL[node.type ?? ""]}</b><div className="small muted mono">{node.id}</div></div>
        {node.type !== "start" && <button className="iconbtn" title="Borrar nodo" aria-label="Borrar nodo" onClick={props.onDelete}>
          <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true"><path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" d="M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11" /></svg>
        </button>}
      </div>
      {props.state && (
        <div className={`notice small ${props.state.status === "error" || props.state.status === "expired" ? "err" : "ok"}`}>
          <StatusPill status={props.state.status} /> {props.state.error}
          {props.state.detail && <StateDetail detail={props.state.detail} />}
        </div>
      )}
      {node.type === "start" && <p className="small muted">Punto de entrada. Recibe las variables de <code>POST /v1/flow</code>.</p>}
      {node.type === "speech" && <>{speaker}{text("text", "Texto", "Hasta ~8000 caracteres en total por respuesta.", true)}{voice}
        <p className="small muted">Sonido y Hablar seguidos en el mismo parlante salen juntos, en una sola activación.</p></>}
      {node.type === "audio" && <>{speaker}<SoundPicker d={d} patch={patch} text={text} /></>}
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
      {node.type === "ha_call" && <HaCallForm d={d} patch={patch} text={text} />}
      {node.type === "ha_state" && <>
        <EntityPicker value={String(d.entity ?? "")} onChange={(v) => patch("entity", v)} hint="Cualquier entidad: sensores, puertas, personas, clima…" />
        {text("saveAs", "Guardar en", "Ej. puerta → {{puerta.state}}, {{puerta.name}}, {{puerta.attributes.temperature}}")}
        <p className="small muted">Después usá una Condición, por ejemplo «{`{{${d.saveAs || "puerta"}.state}}`}» es igual a «on». Si HA no responde, sale por «error».</p></>}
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

/** Controlar una entidad de HA: servicio según el dominio y datos extra opcionales. */
function HaCallForm({ d, patch, text }: { d: Data; patch: (k: string, v: unknown) => void; text: (k: string, label: string, hint?: string, area?: boolean) => React.ReactNode }) {
  const entity = String(d.entity ?? "");
  const opts = SERVICES[domainOf(entity)] ?? [];
  const svc = String(d.service ?? "");
  const custom = !!svc && !opts.some(([k]) => k === svc);
  return (
    <>
      <EntityPicker value={entity} onChange={(v) => patch("entity", v)} domains={Object.keys(SERVICES)} hint="También acepta {{variables}}." />
      <label className="field">Qué hace
        <select value={custom ? "__otro" : svc} onChange={(e) => patch("service", e.target.value === "__otro" ? "" : e.target.value)}>
          {opts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          <option value="__otro">Otro servicio…</option>
        </select></label>
      {(custom || !opts.length) && text("service", "Servicio", "El nombre del servicio de HA, ej. set_percentage")}
      {text("data", "Datos extra (JSON, opcional)", 'Ej. {"brightness_pct": 40} o {"temperature": 24}', true)}
      <p className="small muted">Salidas: ok y error. Si no conectás «error» y HA falla, el Flow se corta.</p>
    </>
  );
}

/** Elegir un sonido de la biblioteca de Alexa (con vista previa) o un MP3 propio. */
function SoundPicker({ d, patch, text }: { d: Data; patch: (k: string, v: unknown) => void; text: (k: string, label: string, hint?: string) => React.ReactNode }) {
  const mode = d.url !== undefined && d.sound === undefined ? "mp3" : "lib";
  const current = d.sound ? String(d.sound) : "";
  const initialCat = SOUND_CATEGORIES.find((c) => c.sounds.some((s) => s.id === current))?.id ?? SOUND_CATEGORIES[0]!.id;
  const [cat, setCat] = useState(initialCat);
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => audio.current?.pause(), []);

  const play = (id: string) => {
    audio.current?.pause();
    if (playing === id) { setPlaying(null); return; }
    const a = new Audio(soundPreviewUrl(id));
    a.onended = () => setPlaying(null);
    audio.current = a;
    setPlaying(id);
    void a.play().catch(() => setPlaying(null));
  };
  const setMode = (m: "lib" | "mp3") => {
    if (m === mode) return;
    if (m === "mp3") { patch("sound", undefined); patch("url", "https://"); }
    else { patch("url", undefined); patch("sound", DEFAULT_SOUND); }
  };
  const list = SOUND_CATEGORIES.find((c) => c.id === cat)?.sounds ?? [];
  return (
    <>
      <div className="seg" role="tablist">
        <button role="tab" aria-selected={mode === "lib"} className={mode === "lib" ? "on" : ""} onClick={() => setMode("lib")}>Biblioteca de Alexa</button>
        <button role="tab" aria-selected={mode === "mp3"} className={mode === "mp3" ? "on" : ""} onClick={() => setMode("mp3")}>MP3 propio</button>
      </div>
      {mode === "lib" ? (
        <>
          <label className="field">Categoría
            <select value={cat} onChange={(e) => setCat(e.target.value)}>
              {SOUND_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label} ({c.sounds.length})</option>)}
            </select>
          </label>
          <div className="sounds" role="listbox" aria-label="Sonidos">
            {list.map((s) => (
              <div key={s.id} role="option" aria-selected={s.id === current} className={`snd ${s.id === current ? "on" : ""}`} onClick={() => patch("sound", s.id)}>
                <button className="play" aria-label={playing === s.id ? "Detener" : `Escuchar ${s.name}`} onClick={(e) => { e.stopPropagation(); play(s.id); }}>
                  {playing === s.id ? "■" : "▶"}
                </button>
                <span className="grow">{s.name}</span>
                <span className="small muted">{s.seconds.toFixed(1)} s</span>
              </div>
            ))}
          </div>
          <p className="small muted">Sonidos oficiales de Alexa: no hace falta alojar nada. Tocá ▶ para escucharlos.</p>
        </>
      ) : (
        <OwnAudio url={String(d.url ?? "")} setUrl={(u) => patch("url", u)} text={text} />
      )}
    </>
  );
}

interface MediaItem { id: string; name: string; bytes: number; seconds: number; created_at: string }
const mediaUrl = (id: string) => `${location.origin}/media/${id}.mp3`;

/** Audios propios: Loro los convierte al formato que acepta Alexa y los sirve desde /media. */
function OwnAudio({ url, setUrl, text }: { url: string; setUrl: (u: string) => void; text: (k: string, label: string, hint?: string) => React.ReactNode }) {
  const [items, setItems] = useState<MediaItem[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [check, setCheck] = useState<{ ok: boolean; reason?: string } | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const file = useRef<HTMLInputElement | null>(null);
  const reload = useCallback(() => api<{ media: MediaItem[] }>("GET", "/admin/api/media").then((r) => setItems(r.media)).catch((e) => setErr(e.message)), []);
  useEffect(() => { void reload(); return () => audio.current?.pause(); }, [reload]);

  const own = url.startsWith(location.origin + "/media/");
  useEffect(() => {
    setCheck(null);
    if (own || !/^https:\/\/[^/]+\/.+/.test(url)) return;
    const t = setTimeout(() => {
      api<{ ok: boolean; reason?: string }>("POST", "/admin/api/media/check", { url }).then(setCheck).catch(() => {});
    }, 700);
    return () => clearTimeout(t);
  }, [url, own]);

  const done = (m: MediaItem) => { setUrl(mediaUrl(m.id)); void reload(); };
  const upload = async (f: File) => {
    setErr(null); setBusy("Convirtiendo…");
    try {
      const res = await fetch(`/admin/api/media?name=${encodeURIComponent(f.name.replace(/\.[^.]+$/, ""))}`, {
        method: "POST", credentials: "same-origin",
        headers: { "x-loro-csrf": "1", "content-type": "application/octet-stream" }, body: f,
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.message ?? `Error ${res.status}`);
      done(j as MediaItem);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(null); if (file.current) file.current.value = ""; }
  };
  const convertUrl = async () => {
    setErr(null); setBusy("Descargando y convirtiendo…");
    try { done(await api<MediaItem>("POST", "/admin/api/media/from-url", { url })); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(null); }
  };
  const remove = async (m: MediaItem) => {
    if (!confirm(`¿Borrar "${m.name}"? Los Flows que lo usen van a fallar.`)) return;
    await api("DELETE", `/admin/api/media/${m.id}`).catch((e) => setErr(e.message));
    void reload();
  };
  const play = (id: string) => {
    audio.current?.pause();
    if (playing === id) { setPlaying(null); return; }
    const a = new Audio(mediaUrl(id));
    a.onended = () => setPlaying(null);
    audio.current = a; setPlaying(id);
    void a.play().catch(() => setPlaying(null));
  };

  return (
    <>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <input ref={file} type="file" accept="audio/*,video/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
        <button className="btn primary" disabled={!!busy} onClick={() => file.current?.click()}>Subir audio</button>
        {busy && <span className="small muted">{busy}</span>}
      </div>
      <p className="small muted">Cualquier formato (MP3, WAV, M4A, OGG…), hasta 15 MB. Loro lo pasa a MP3 MPEG-2 de 48 kbps y 24000 Hz, y corta a 240 s.</p>
      {items && items.length > 0 && (
        <div className="sounds" role="listbox" aria-label="Audios subidos">
          {items.map((m) => {
            const on = url === mediaUrl(m.id);
            return (
              <div key={m.id} role="option" aria-selected={on} className={`snd ${on ? "on" : ""}`} onClick={() => setUrl(mediaUrl(m.id))}>
                <button className="play" aria-label={playing === m.id ? "Detener" : `Escuchar ${m.name}`} onClick={(e) => { e.stopPropagation(); play(m.id); }}>
                  {playing === m.id ? "■" : "▶"}
                </button>
                <span className="grow">{m.name}</span>
                <span className="small muted">{Number(m.seconds).toFixed(1)} s</span>
                <button className="play" aria-label={`Borrar ${m.name}`} title="Borrar" onClick={(e) => { e.stopPropagation(); void remove(m); }}>✕</button>
              </div>
            );
          })}
        </div>
      )}
      {text("url", "URL del MP3", own ? "Audio convertido por Loro: listo para Alexa." : "O pegá un link HTTPS. Si no está en el formato de Alexa, tocá «Convertir».")}
      {!own && check && (check.ok
        ? <p className="small" style={{ color: "var(--green)" }}>✓ El formato es compatible con Alexa.</p>
        : <p className="small" style={{ color: "#a35a00" }}>⚠ Alexa no lo va a reproducir: {check.reason}.</p>)}
      {!own && /^https?:\/\/[^/]+\/.+/.test(url) && (
        <button className="btn" disabled={!!busy} onClick={() => void convertUrl()}>Convertir este link</button>
      )}
      {err && <p className="small" style={{ color: "var(--red)" }}>{err}</p>}
    </>
  );
}

/** Detalle del estado de un nodo en palabras; lo que no tenga traducción se muestra crudo. */
function StateDetail({ detail }: { detail: Record<string, unknown> }) {
  const { merged, messageId, ...rest } = detail;
  return (
    <div className="small" style={{ marginTop: 6 }}>
      {typeof merged === "number" && merged > 1 && <div>Salió junto con {merged - 1} nodo{merged > 2 ? "s" : ""} más, en una sola activación.</div>}
      {typeof messageId === "string" && <div className="muted">Mensaje <code>{messageId.slice(0, 8)}</code></div>}
      {Object.keys(rest).length > 0 && <pre className="small">{JSON.stringify(rest, null, 1)}</pre>}
    </div>
  );
}
