import { Code, ConnectError } from '@connectrpc/connect';
import { BidRejectedDetailSchema, ItemStatus } from '@gavel/proto';
import { describe, expect, it } from 'vitest';
import { pln } from '../src/auction.store.js';
import { fixture } from './helpers.js';

async function codeOf(p: Promise<unknown>): Promise<Code | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return ConnectError.from(e).code;
  }
}

describe('PlaceBid', () => {
  it('accepts a valid bid and updates the item', async () => {
    const { client, as } = fixture();
    const res = await client.placeBid({ itemId: 'lamp', amount: pln(150) }, as('alice'));
    expect(res.bid?.bidder).toBe('alice');
    expect(res.item?.currentPrice?.amountMinor).toBe(15_000n);
    expect(res.item?.bidCount).toBe(1);
    expect(res.item?.leadingBidder).toBe('alice');
  });

  it.each([
    ['empty item_id', { itemId: '', amount: pln(150) }],
    ['zero amount', { itemId: 'lamp', amount: pln(0) }],
    ['negative amount', { itemId: 'lamp', amount: pln(-5) }],
    ['missing amount', { itemId: 'lamp' }],
    ['wrong currency', { itemId: 'lamp', amount: { amountMinor: 15_000n, currency: 'EUR' } }],
    ['oversized request_id', { itemId: 'lamp', amount: pln(150), requestId: 'x'.repeat(129) }],
  ])('rejects %s with INVALID_ARGUMENT', async (_, req) => {
    const { client, as } = fixture();
    expect(await codeOf(client.placeBid(req, as('alice')))).toBe(Code.InvalidArgument);
  });

  it('answers a retried request with the original bid instead of placing a second one', async () => {
    const { client, store, as } = fixture();
    const first = await client.placeBid(
      { itemId: 'lamp', amount: pln(150), requestId: 'r1' },
      as('alice'),
    );
    // The response got lost; the form has since moved on to the new minimum (160 zł).
    const retry = await client.placeBid(
      { itemId: 'lamp', amount: pln(160), requestId: 'r1' },
      as('alice'),
    );
    expect(retry.bid?.id).toBe(first.bid?.id);
    expect(retry.bid?.amount?.amountMinor).toBe(15_000n);
    expect(store.get('lamp')?.bidCount).toBe(1);

    // A new request id is a new bid.
    const next = await client.placeBid(
      { itemId: 'lamp', amount: pln(160), requestId: 'r2' },
      as('alice'),
    );
    expect(next.bid?.id).not.toBe(first.bid?.id);
    expect(store.get('lamp')?.bidCount).toBe(2);
  });

  it('scopes request ids to the bidder', async () => {
    const { client, store, as } = fixture();
    await client.placeBid({ itemId: 'lamp', amount: pln(150), requestId: 'same' }, as('alice'));
    const bob = await client.placeBid(
      { itemId: 'lamp', amount: pln(160), requestId: 'same' },
      as('bob'),
    );
    expect(bob.bid?.bidder).toBe('bob');
    expect(store.get('lamp')?.bidCount).toBe(2);
  });

  it('rejects unknown items with NOT_FOUND', async () => {
    const { client, as } = fixture();
    expect(await codeOf(client.placeBid({ itemId: 'nope', amount: pln(150) }, as('alice')))).toBe(
      Code.NotFound,
    );
  });

  it('rejects low bids with FAILED_PRECONDITION and a typed minimum', async () => {
    const { client, as } = fixture();
    await client.placeBid({ itemId: 'lamp', amount: pln(150) }, as('alice'));
    const err = await client
      .placeBid({ itemId: 'lamp', amount: pln(140) }, as('bob'))
      .catch((e: unknown) => ConnectError.from(e));
    expect(err).toBeInstanceOf(ConnectError);
    const e = err as ConnectError;
    expect(e.code).toBe(Code.FailedPrecondition);
    const [detail] = e.findDetails(BidRejectedDetailSchema);
    expect(detail?.minimumBid?.amountMinor).toBe(16_000n);
  });

  it('rejects bids on ended auctions with FAILED_PRECONDITION', async () => {
    const { client, store, as } = fixture();
    store.end(store.get('lamp')!);
    expect(await codeOf(client.placeBid({ itemId: 'lamp', amount: pln(500) }, as('alice')))).toBe(
      Code.FailedPrecondition,
    );
  });

  it('rejects bids after ends_at even before the scheduler closes the item', async () => {
    const { client, clock, store, as } = fixture();
    clock.now += 60_000;
    expect(store.get('lamp')?.status).toBe(ItemStatus.ACTIVE);
    expect(await codeOf(client.placeBid({ itemId: 'lamp', amount: pln(500) }, as('alice')))).toBe(
      Code.FailedPrecondition,
    );
  });

  it('treats a malformed percent-encoded nick as UNAUTHENTICATED, not INTERNAL', async () => {
    const { client } = fixture();
    const headers = { Authorization: 'Bearer abc%' };
    expect(await codeOf(client.placeBid({ itemId: 'lamp', amount: pln(150) }, { headers }))).toBe(
      Code.Unauthenticated,
    );
  });

  it('requires an Authorization header (UNAUTHENTICATED)', async () => {
    const { client } = fixture();
    expect(await codeOf(client.placeBid({ itemId: 'lamp', amount: pln(150) }))).toBe(
      Code.Unauthenticated,
    );
  });

  it('allows anonymous reads', async () => {
    const { client } = fixture();
    const res = await client.listItems({ status: ItemStatus.UNSPECIFIED });
    expect(res.items).toHaveLength(1);
  });

  it('rate limits more than 5 bids per second per user (RESOURCE_EXHAUSTED)', async () => {
    const { client, clock, as } = fixture();
    for (let i = 1; i <= 5; i++) {
      await client.placeBid({ itemId: 'lamp', amount: pln(100 + i * 10) }, as('alice'));
    }
    expect(await codeOf(client.placeBid({ itemId: 'lamp', amount: pln(200) }, as('alice')))).toBe(
      Code.ResourceExhausted,
    );
    // Other users are unaffected…
    await client.placeBid({ itemId: 'lamp', amount: pln(200) }, as('bob'));
    // …and the window slides.
    clock.now += 1001;
    await client.placeBid({ itemId: 'lamp', amount: pln(300) }, as('alice'));
  });

  it('only one of two concurrent bids at the same price wins', async () => {
    const { client, as } = fixture();
    const results = await Promise.allSettled([
      client.placeBid({ itemId: 'lamp', amount: pln(150) }, as('alice')),
      client.placeBid({ itemId: 'lamp', amount: pln(150) }, as('bob')),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
});

describe('GetItem', () => {
  it('returns the 20 most recent bids, newest first', async () => {
    const { client, clock, as } = fixture();
    for (let i = 1; i <= 25; i++) {
      clock.now += 1000;
      await client.placeBid({ itemId: 'lamp', amount: pln(100 + i * 10) }, as(`user${i}`));
    }
    const res = await client.getItem({ itemId: 'lamp' });
    expect(res.recentBids).toHaveLength(20);
    expect(res.recentBids[0]?.bidder).toBe('user25');
  });

  it('returns NOT_FOUND for unknown ids', async () => {
    const { client } = fixture();
    expect(await codeOf(client.getItem({ itemId: 'ghost' }))).toBe(Code.NotFound);
  });
});
