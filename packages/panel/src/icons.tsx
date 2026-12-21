/** Íconos propios del panel (trazos simples de 20×20). */
const P = { fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

const PATHS: Record<string, React.ReactNode> = {
  home: <><path {...P} d="M3 9l7-6 7 6v8H3z" /><path {...P} d="M8 17v-5h4v5" /></>,
  speaker: <><rect {...P} x="5" y="2.5" width="10" height="15" rx="2.5" /><circle {...P} cx="10" cy="11.5" r="3" /><path {...P} d="M10 6h0" /></>,
  trigger: <path {...P} d="M11 2L5 11h4l-1 7 6-9h-4z" />,
  flow: <><rect {...P} x="2.5" y="3" width="6" height="5" rx="1.5" /><rect {...P} x="11.5" y="12" width="6" height="5" rx="1.5" /><path {...P} d="M8.5 5.5H12a2 2 0 0 1 2 2V12" /></>,
  variable: <path {...P} d="M7 3c-2 0-2 2-2 3.5S4 10 3 10c1 0 2 2 2 3.5S5 17 7 17M13 3c2 0 2 2 2 3.5S16 10 17 10c-1 0-2 2-2 3.5S15 17 13 17" />,
  log: <><path {...P} d="M4 3h9l3 3v11H4z" /><path {...P} d="M7 9h6M7 12h6M7 15h3" /></>,
  token: <><circle {...P} cx="7" cy="13" r="3.5" /><path {...P} d="M9.5 10.5L16 4M13.5 6.5l2 2" /></>,
  play: <><rect {...P} x="2.5" y="4" width="15" height="12" rx="2" /><path {...P} d="M6 8l3 2-3 2M11 12h3" /></>,
  guide: <><path {...P} d="M10 5c-2-1.5-4.5-1.5-7-1v12c2.5-.5 5-.5 7 1 2-1.5 4.5-1.5 7-1V4c-2.5-.5-5-.5-7 1z" /><path {...P} d="M10 5v12" /></>,
  logout: <><path {...P} d="M8 3H4v14h4" /><path {...P} d="M12 6l4 4-4 4M16 10H8" /></>,
  assistant: <><path {...P} d="M4 4h12a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 16 14h-6l-4 3v-3H4a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 4 4z" /><path {...P} d="M7 9h0M10 9h0M13 9h0" /></>,
  clock: <><circle {...P} cx="10" cy="10" r="7.5" /><path {...P} d="M10 5.5V10l3 2" /></>,
  history: <><path {...P} d="M3.5 10a6.5 6.5 0 1 0 2-4.7" /><path {...P} d="M3 3.5v3h3M10 6.5V10l2.5 1.5" /></>,
  house: <><path {...P} d="M3 10l7-6 7 6M5 8.5V16h10V8.5" /><path {...P} d="M8.5 16v-4h3v4" /></>,
  link: <><path {...P} d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-1 1" /><path {...P} d="M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l1-1" /></>,
  menu: <path {...P} d="M3 5h14M3 10h14M3 15h14" />,
  close: <path {...P} d="M5 5l10 10M15 5L5 15" />,
};

export function NavIcon({ name, size = 18 }: { name: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">{PATHS[name] ?? null}</svg>;
}
