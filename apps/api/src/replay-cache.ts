/**
 * Remembers results by key for a fixed time. PlaceBid uses it as an idempotency store:
 * a retried request with the same `request_id` gets the original bid back.
 */
export class ReplayCache<V> {
  // Map keeps insertion order and the TTL is fixed, so the oldest entry expires first.
  private readonly entries = new Map<string, { value: V; expiresAt: number }>();

  constructor(
    private readonly ttlMs: number,
    private readonly clock: () => number = Date.now,
  ) {}

  get(key: string): V | undefined {
    this.prune();
    return this.entries.get(key)?.value;
  }

  set(key: string, value: V): void {
    this.prune();
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: this.clock() + this.ttlMs });
  }

  get size(): number {
    return this.entries.size;
  }

  private prune(): void {
    const now = this.clock();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt > now) break;
      this.entries.delete(key);
    }
  }
}
