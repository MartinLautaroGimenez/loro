import { useLoad } from "../ui";

/** Guía para crear las rutinas en la app Alexa. Los nombres de menú pueden variar según la versión de la app. */
export function Guide() {
  const sp = useLoad<{ speakers: Array<{ slug: string; name: string; endpoint_kind: string }> }>("/admin/api/speakers");
  const tr = useLoad<{ triggers: Array<{ slug: string; name: string; endpoint_kind: string }> }>("/admin/api/triggers");
  const when = (kind: string) => (kind === "contact" ? "se abre" : "se presiona");
  return (
    <>
      <h1>Guía de rutinas</h1>
      <p className="lead">Cómo conectar cada endpoint de Loro con Alexa. Los nombres de los menús pueden cambiar un poco según la versión de la app.</p>

      <div className="card" style={{ marginBottom: 16 }}>
        <h2>Una sola vez: emparejar el puente</h2>
        <ol className="steps">
          <li>En el contenedor de Proxmox, mirá el log: <code>journalctl -u loro-casa -n 50</code>. Ahí está el QR y el código manual.</li>
          <li>App Alexa → <b>Dispositivos</b> → <b>+</b> → <b>Agregar dispositivo</b> → <b>Matter</b> (o “Otro” → Matter).</li>
          <li>Escaneá el QR o ingresá el código manual. Aparecen todos los endpoints “Loro …”.</li>
          <li>Los speakers y triggers que crees después aparecen solos, sin volver a emparejar.</li>
        </ol>
      </div>

      <div className="grid two">
        <div className="card">
          <h2>Speaker (que el Echo hable)</h2>
          <ol className="steps">
            <li>App Alexa → <b>Más</b> → <b>Rutinas</b> → <b>+</b>.</li>
            <li><b>Cuando esto ocurra</b> → <b>Dispositivo inteligente</b> → elegí <b>Loro {"<nombre>"}</b> → <b>{when("contact")}</b> (o <b>{when("button")}</b> si es botón).</li>
            <li><b>Agregar acción</b> → <b>Skills</b> → <b>Loro</b>. Si no aparece: <b>Personalizada</b> → escribí <code>abre mi loro</code>.</li>
            <li><b>Desde</b>: el Echo físico que tiene que hablar.</li>
            <li>Guardá. Volvé a <b>Speakers</b> en este panel y tocá <b>Emparejar</b>: el Echo dice “Este parlante quedó asociado…”.</li>
          </ol>
          {sp.data && sp.data.speakers.length > 0 && (
            <table className="small"><tbody>
              {sp.data.speakers.map((s) => <tr key={s.slug}><td><b>Loro {s.name}</b></td><td>Cuando {when(s.endpoint_kind)} → Skill Loro</td></tr>)}
            </tbody></table>
          )}
        </div>
        <div className="card">
          <h2>Routine Trigger (otra rutina)</h2>
          <ol className="steps">
            <li>App Alexa → <b>Más</b> → <b>Rutinas</b> → <b>+</b>.</li>
            <li><b>Cuando esto ocurra</b> → <b>Dispositivo inteligente</b> → <b>Loro {"<nombre>"}</b> → <b>{when("contact")}</b> / <b>{when("button")}</b>.</li>
            <li>Agregá las acciones que quieras (luces, música, anuncios de Alexa…).</li>
            <li>Guardá y probalo desde <b>Routine Triggers</b> → <b>Probar</b>.</li>
          </ol>
          {tr.data && tr.data.triggers.length > 0 && (
            <table className="small"><tbody>
              {tr.data.triggers.map((t) => <tr key={t.slug}><td><b>Loro {t.name}</b></td><td>Cuando {when(t.endpoint_kind)} → tus acciones</td></tr>)}
            </tbody></table>
          )}
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <h2>Si algo no anda</h2>
        <ul>
          <li><b>El Echo dice “no está asociado”</b>: tocá Emparejar en el speaker y volvé a dispararlo.</li>
          <li><b>El Echo dice “No hay mensajes”</b>: el mensaje venció (30 s) o lo consumió otra apertura de la skill. Revisá el Registro.</li>
          <li><b>La API devuelve bridge-offline</b>: loro-casa está desconectado. Revisá el contenedor.</li>
          <li><b>Disparos muy seguidos se pierden</b>: respetá el intervalo mínimo medido en la Fase 0.</li>
        </ul>
      </div>
    </>
  );
}
