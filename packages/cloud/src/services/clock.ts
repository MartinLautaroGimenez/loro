/** Hora de Argentina (UTC-3 fijo, sin horario de verano desde 2009). */
export const AR_OFFSET_MS = 3 * 3600_000;

export const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Fecha "local" de Argentina expresada en campos UTC. */
function local(now: Date) {
  return new Date(now.getTime() - AR_OFFSET_MS);
}

/** Instante UTC de un día local (año, mes, día) a la hora hh:mm de Argentina. */
function at(y: number, m: number, d: number, hhmm: string): Date {
  return new Date(Date.UTC(y, m, d) + toMin(hhmm) * 60_000 + AR_OFFSET_MS);
}

/** Próxima ejecución estrictamente después de `from`, o null si no hay días. */
export function nextRun(days: number[], time: string, from = new Date()): Date | null {
  if (!days.length) return null;
  const l = local(from);
  for (let i = 0; i <= 7; i++) {
    const d = new Date(Date.UTC(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate() + i));
    if (!days.includes(d.getUTCDay())) continue;
    const t = at(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), time);
    if (t > from) return t;
  }
  return null;
}

/**
 * Si `now` cae dentro de la franja start–end (puede cruzar la medianoche),
 * devuelve el instante en que termina; si no, null.
 */
export function quietUntil(start: string | null, end: string | null, now = new Date()): Date | null {
  if (!start || !end || start === end) return null;
  const l = local(now);
  const cur = l.getUTCHours() * 60 + l.getUTCMinutes();
  const s = toMin(start);
  const e = toMin(end);
  const inside = s < e ? cur >= s && cur < e : cur >= s || cur < e;
  if (!inside) return null;
  const y = l.getUTCFullYear(), m = l.getUTCMonth(), d = l.getUTCDate();
  // Termina hoy si end es más tarde que ahora; si no, mañana.
  return cur < e ? at(y, m, d, end) : at(y, m, d + 1, end);
}
