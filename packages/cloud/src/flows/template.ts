/** Plantillas "{{nombre}}" / "{{global.nombre}}" / "{{resp.body.campo}}". Sin código ejecutable. */
export type Vars = Record<string, unknown>;

function lookup(path: string, run: Vars, globals: Vars): unknown {
  const [head, ...rest] = path.split(".");
  let cur: unknown = head === "global" ? globals : run[head!];
  const keys = head === "global" ? rest : rest;
  for (const k of keys) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

export function render(tpl: string, run: Vars, globals: Vars): string {
  return tpl.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_.]{0,100})\s*\}\}/g, (_m, path: string) => {
    const v = lookup(path, run, globals);
    if (v === undefined || v === null) return "";
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  });
}
