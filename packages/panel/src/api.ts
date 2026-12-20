/** Cliente del panel: cookie de sesión + header anti-CSRF en cada cambio. */
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly issues?: string[]) {
    super(message);
  }
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { "x-loro-csrf": "1", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json.error ?? "error", json.message ?? `Error ${res.status}`, json.issues);
  return json as T;
}

export const fmtDate = (d?: string | null) =>
  d ? new Date(d).toLocaleString("es-AR", { dateStyle: "short", timeStyle: "medium" }) : "—";
export const fmtAgo = (d?: string | null) => {
  if (!d) return "nunca";
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return `hace ${s} s`;
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return fmtDate(d);
};
