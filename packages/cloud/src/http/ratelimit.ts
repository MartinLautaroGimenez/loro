/** Token bucket en memoria (un solo servicio en Railway). */
export class RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  constructor(private capacity: number, private perMinute: number, private now: () => number = Date.now) {}

  /** true si se permite; si no, devuelve los segundos a esperar. */
  take(key: string): true | number {
    const t = this.now();
    const b = this.buckets.get(key) ?? { tokens: this.capacity, at: t };
    b.tokens = Math.min(this.capacity, b.tokens + ((t - b.at) / 60_000) * this.perMinute);
    b.at = t;
    this.buckets.set(key, b);
    if (this.buckets.size > 10_000) this.buckets.delete(this.buckets.keys().next().value!);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return true;
    }
    return Math.ceil(((1 - b.tokens) * 60) / this.perMinute);
  }
}
