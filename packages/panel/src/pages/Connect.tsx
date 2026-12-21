import { useState } from "react";
import { Link } from "../router";
import { useLoad } from "../ui";

/** Avisos desde el celular (atajos) y webhooks de otros servicios. Nunca muestra tokens: se crean en Tokens. */
export function Connect() {
  const sp = useLoad<{ speakers: Array<{ slug: string; name: string }> }>("/admin/api/speakers");
  const fl = useLoad<{ flows: Array<{ slug: string; name: string }> }>("/admin/api/flows");
  const [speaker, setSpeaker] = useState("");
  const [flow, setFlow] = useState("");
  const base = location.origin;
  const spk = speaker || sp.data?.speakers[0]?.slug || "living";
  const flw = flow || fl.data?.flows[0]?.slug || "aviso";
  const body = JSON.stringify({ speaker: spk, text: "Llego en 10 minutos" }, null, 2);

  return (
    <>
      <h1>Conectar</h1>
      <p className="lead">
        Mandá avisos al Echo desde el celular o desde otros servicios. Todo usa un token en el header
        <code> Authorization: Bearer …</code>, nunca en la URL. Creá uno en <Link to="/tokens">Tokens</Link> con el permiso justo
        (por ejemplo <code>announce:{spk}</code> o <code>flow:{flw}</code>).
      </p>

      <div className="grid two">
        <div className="card">
          <h2>Avisos desde el celular</h2>
          <label className="field">Speaker
            <select value={spk} onChange={(e) => setSpeaker(e.target.value)}>
              {sp.data?.speakers.map((s) => <option key={s.slug} value={s.slug}>{s.name}</option>)}
            </select></label>

          <h3>iPhone: app Atajos</h3>
          <ol className="steps small">
            <li>Atajos → <b>+</b> → <b>Agregar acción</b> → <b>Pedir entrada</b> (Texto), con la pregunta "¿Qué digo?".</li>
            <li>Agregar acción → <b>Obtener contenido de URL</b>. URL: <code>{base}/v1/announce</code>.</li>
            <li>Tocá la flecha de esa acción: <b>Método</b> POST. <b>Encabezados</b>: <code>Authorization</code> = <code>Bearer {"<tu token>"}</code>.</li>
            <li><b>Cuerpo de la solicitud</b>: JSON. Agregá <code>speaker</code> = <code>{spk}</code> y <code>text</code> = la variable <i>Entrada proporcionada</i>.</li>
            <li>Ponele nombre (por ejemplo "Avisar en casa") y usalo con Siri: "Oye Siri, avisar en casa".</li>
          </ol>

          <h3>Android: app HTTP Shortcuts</h3>
          <ol className="steps small">
            <li>Instalá <b>HTTP Shortcuts</b> desde Google Play → <b>+</b> → <b>Regular Shortcut</b>.</li>
            <li><b>Basic Request Settings</b>: método POST, URL <code>{base}/v1/announce</code>.</li>
            <li><b>Request Headers</b>: <code>Authorization</code> = <code>Bearer {"<tu token>"}</code>.</li>
            <li><b>Request Body</b> → Custom Text, tipo <code>application/json</code>, con el JSON de abajo. Para preguntar el texto cada vez, creá una variable de tipo <i>Text Input</i> y usala en <code>text</code>.</li>
            <li>Agregalo a la pantalla de inicio.</li>
          </ol>
          <pre className="code">{body}</pre>
          <p className="small muted">Los nombres de menús de estas apps pueden variar según la versión.</p>
        </div>

        <div className="card">
          <h2>Webhooks de otros servicios</h2>
          <p className="small">
            <code>POST {base}/v1/hook/{"<flow>"}</code> con cualquier JSON (objeto, hasta 32 KB). Dentro del Flow, los campos se leen como
            <code> {"{{hook.campo}}"}</code> (y <code>{"{{hook.a.b}}"}</code> para anidados). Hay una plantilla "Aviso por webhook".
          </p>
          <label className="field">Flow
            <select value={flw} onChange={(e) => setFlow(e.target.value)}>
              {fl.data?.flows.map((f) => <option key={f.slug} value={f.slug}>{f.name}</option>)}
            </select></label>

          <h3>curl</h3>
          <pre className="code">{`curl -X POST ${base}/v1/hook/${flw} \\
  -H "Authorization: Bearer $LORO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"mensaje": "Se abrió el portón"}'`}</pre>

          <h3>Home Assistant</h3>
          <p className="small">En <code>configuration.yaml</code> (el token va en <code>secrets.yaml</code>):</p>
          <pre className="code">{`rest_command:
  loro_${flw.replace(/-/g, "_")}:
    url: "${base}/v1/hook/${flw}"
    method: POST
    headers:
      Authorization: !secret loro_token
    content_type: "application/json"
    payload: '{"mensaje": "{{ mensaje }}"}'`}</pre>
          <p className="small muted">En <code>secrets.yaml</code>: <code>loro_token: "Bearer …"</code>. Después, en una automatización: acción <b>rest_command.loro_{flw.replace(/-/g, "_")}</b> con <code>mensaje</code>.</p>

          <p className="small muted">
            Funciona con servicios que permiten agregar un header <code>Authorization</code> (por ejemplo Home Assistant, n8n, Node-RED o Tasker).
            GitHub y otros que solo firman el cuerpo no se pueden usar directo.
          </p>
        </div>
      </div>
    </>
  );
}
