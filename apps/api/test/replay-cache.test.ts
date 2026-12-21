import { describe, expect, it } from 'vitest';
import { ReplayCache } from '../src/replay-cache.js';

describe('ReplayCache', () => {
  it('returns a stored value until its TTL passes, then forgets it', () => {
    const clock = { now: 0 };
    const cache = new ReplayCache<string>(1000, () => clock.now);
    cache.set('a', 'first');
    clock.now = 500;
    cache.set('b', 'second');

    clock.now = 999;
    expect(cache.get('a')).toBe('first');
    clock.now = 1000;
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBe('second');
    clock.now = 1500;
    expect(cache.get('b')).toBeUndefined();
    expect(cache.size).toBe(0);
  });
});
