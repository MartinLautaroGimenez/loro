/** Home Assistant en el panel: entidades, servicios por dominio y un selector de entidad. */
import { useId } from "react";
import { useLoad } from "./ui";

export interface HaEntity { entity_id: string; state: string; name?: string }

export const DOMAIN_LABEL: Record<string, string> = {
  light: "Luces", switch: "Enchufes e interruptores", fan: "Ventiladores", cover: "Persianas y portones", scene: "Escenas",
  script: "Scripts", input_boolean: "Interruptores virtuales", input_button: "Botones virtuales", button: "Botones",
  media_player: "Reproductores", climate: "Climatización", humidifier: "Humidificadores", vacuum: "Aspiradoras",
  automation: "Automatizaciones", valve: "Válvulas", lock: "Cerraduras", alarm_control_panel: "Alarmas",
  sensor: "Sensores", binary_sensor: "Sensores sí/no", person: "Personas", device_tracker: "Ubicación",
  weather: "Clima", sun: "Sol", zone: "Zonas", input_number: "Números", input_select: "Listas", input_text: "Textos",
};

/** Servicios habituales por dominio (los de la integración oficial de cada uno). */
export const SERVICES: Record<string, Array<[string, string]>> = {
  light: [["toggle", "Alternar"], ["turn_on", "Prender"], ["turn_off", "Apagar"]],
  switch: [["toggle", "Alternar"], ["turn_on", "Prender"], ["turn_off", "Apagar"]],
  fan: [["toggle", "Alternar"], ["turn_on", "Prender"], ["turn_off", "Apagar"]],
  input_boolean: [["toggle", "Alternar"], ["turn_on", "Prender"], ["turn_off", "Apagar"]],
  media_player: [["toggle", "Alternar"], ["turn_on", "Prender"], ["turn_off", "Apagar"], ["media_play_pause", "Play/pausa"]],
  humidifier: [["toggle", "Alternar"], ["turn_on", "Prender"], ["turn_off", "Apagar"]],
  climate: [["turn_on", "Prender"], ["turn_off", "Apagar"]],
  automation: [["trigger", "Ejecutar ahora"], ["turn_on", "Habilitar"], ["turn_off", "Deshabilitar"]],
  cover: [["toggle", "Alternar"], ["open_cover", "Abrir"], ["close_cover", "Cerrar"], ["stop_cover", "Detener"]],
  valve: [["toggle", "Alternar"], ["open_valve", "Abrir"], ["close_valve", "Cerrar"]],
  scene: [["turn_on", "Activar"]],
  script: [["turn_on", "Ejecutar"], ["turn_off", "Detener"]],
  button: [["press", "Apretar"]],
  input_button: [["press", "Apretar"]],
  vacuum: [["start", "Empezar"], ["stop", "Detener"], ["return_to_base", "Volver a la base"]],
};

export const domainOf = (id: string) => id.split(".")[0] ?? "";
export const STATE_LABEL: Record<string, string> = {
  on: "prendido", off: "apagado", open: "abierto", closed: "cerrado", opening: "abriendo", closing: "cerrando",
  unavailable: "no disponible", unknown: "desconocido", locked: "trabado", unlocked: "destrabado", home: "en casa", not_home: "fuera",
  playing: "reproduciendo", paused: "en pausa", idle: "inactivo", scening: "escena",
};
export const stateLabel = (s: string) => STATE_LABEL[s] ?? s;

export function useHaEntities() {
  return useLoad<{ entities: HaEntity[] }>("/admin/api/ha/entities");
}

/** Campo de texto con autocompletado de entidades. Acepta plantillas ({{…}}) si `templates`. */
export function EntityPicker({ value, onChange, domains, label = "Entidad", hint }: {
  value: string; onChange: (v: string) => void; domains?: string[]; label?: string; hint?: string;
}) {
  const id = useId();
  const { data, error } = useHaEntities();
  const list = (data?.entities ?? []).filter((e) => !domains || domains.includes(domainOf(e.entity_id)));
  const cur = data?.entities.find((e) => e.entity_id === value);
  return (
    <label className="field">{label}
      {hint && <small>{hint}</small>}
      <input list={id} value={value} placeholder="light.living" spellCheck={false} onChange={(e) => onChange(e.target.value.trim())} />
      <datalist id={id}>
        {list.map((e) => <option key={e.entity_id} value={e.entity_id}>{e.name ?? e.entity_id}</option>)}
      </datalist>
      {cur ? <small>{cur.name ?? cur.entity_id}: <b>{stateLabel(cur.state)}</b></small>
        : error ? <small style={{ color: "var(--red)" }}>No pude leer las entidades: {error}</small> : null}
    </label>
  );
}
