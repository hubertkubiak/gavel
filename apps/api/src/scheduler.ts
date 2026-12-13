import { timestampMs } from '@bufbuild/protobuf/wkt';
import { ItemStatus } from '@gavel/proto';
import type { AuctionEvents } from './auction.events.js';
import type { AuctionStore } from './auction.store.js';

/** Largest delay `setTimeout` accepts (2^31 − 1 ms, ~24.8 days). */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * Closes every auction at its `ends_at` and broadcasts `auction_ended`.
 * With `relistAfterMs > 0` an ended seed auction starts over after that delay,
 * so a long-running public demo never runs out of active items.
 */
export class AuctionScheduler {
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly store: AuctionStore,
    private readonly events: AuctionEvents,
    private readonly relistAfterMs = 0,
  ) {}

  start(): void {
    for (const item of this.store.items.values()) this.schedule(item.id);
  }

  schedule(itemId: string): void {
    const item = this.store.get(itemId);
    if (!item?.endsAt || item.status !== ItemStatus.ACTIVE) return;
    clearTimeout(this.timers.get(itemId));
    const delay = Math.max(0, timestampMs(item.endsAt) - this.store.now());
    // Node fires an overflowing delay after 1 ms — wait in chunks and re-check instead.
    const timer =
      delay > MAX_TIMEOUT_MS
        ? setTimeout(() => this.schedule(itemId), MAX_TIMEOUT_MS)
        : setTimeout(() => this.close(itemId), delay);
    this.timers.set(itemId, timer);
  }

  close(itemId: string): void {
    this.timers.delete(itemId);
    const item = this.store.get(itemId);
    if (!item || item.status === ItemStatus.ENDED) return;
    this.store.end(item);
    this.events.emitEnded(item);
    if (this.relistAfterMs > 0) {
      this.timers.set(
        itemId,
        setTimeout(() => this.relist(itemId), this.relistAfterMs),
      );
    }
  }

  private relist(itemId: string): void {
    this.timers.delete(itemId);
    if (this.store.relist(itemId)) this.schedule(itemId);
  }

  stop(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}
