/** Log en memoria para medir demoras en la Fase 0 (GET /v0/log). */
export interface LogEntry {
  at: number;
  kind: string;
  [k: string]: unknown;
}

export class EventLog {
  private items: LogEntry[] = [];
  constructor(private max = 500) {}
  add(kind: string, data: Record<string, unknown> = {}): void {
    const entry = { at: Date.now(), kind, ...data };
    this.items.push(entry);
    if (this.items.length > this.max) this.items.shift();
    console.log(JSON.stringify(entry));
  }
  list(): LogEntry[] {
    return [...this.items];
  }
}
