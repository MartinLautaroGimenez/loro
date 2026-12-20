/** Errores JSON con código estable: { error, message }. */
export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly extra?: Record<string, unknown>) {
    super(message);
  }
}
export const notFound = (what: string) => new HttpError(404, "not-found", `${what} no existe`);
export const forbidden = (needed: string) => new HttpError(403, "forbidden", `El token no tiene el permiso ${needed}`);
