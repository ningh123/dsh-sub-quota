import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { nextFetchAt, freshSnapshot, requestDue, resetPassedSince } from '../lib/policy.js';

describe('quota cache and request gates', () => {
  const gate = { ttlMs: 300_000, minIntervalMs: 60_000 };

  it('treats only snapshots inside the TTL as fresh', () => {
    assert.equal(freshSnapshot(undefined, 1000, 300), false);
    assert.equal(freshSnapshot({ fetchedAt: 100 }, 399, 300), true);
    assert.equal(freshSnapshot({ fetchedAt: 100 }, 400, 300), false);
  });

  it('stops treating a snapshot as fresh once one of its windows has reset', () => {
    const window = (resetAt) => ({ type: 'window', resource: 'tokens', label: '5h', usedPercent: 80, resetAt, durationMs: 300_000 });
    const snapshot = { fetchedAt: 1000, items: [{ type: 'balance', symbol: '¥', total: 5, granted: 0 }, window(1500), window(9000)] };
    assert.equal(resetPassedSince(snapshot, 1499), false, 'the reset is still ahead');
    assert.equal(freshSnapshot(snapshot, 1499, 1000), true);
    assert.equal(resetPassedSince(snapshot, 1500), true, 'the reset has passed: the figures describe the previous cycle');
    assert.equal(freshSnapshot(snapshot, 1500, 1000), false, 'however recently the numbers were taken');
    // A reset already behind at fetch time is the provider's own reading and does not count.
    assert.equal(resetPassedSince({ fetchedAt: 1000, items: [window(900)] }, 1200), false);
    assert.equal(freshSnapshot({ fetchedAt: 1000, items: [window(900)] }, 1100, 1000), true);
    assert.equal(resetPassedSince(undefined, 1000), false);
    assert.equal(resetPassedSince({ fetchedAt: 1000 }, 1000), false);
    assert.equal(resetPassedSince({ fetchedAt: 1000, items: [{ type: 'window', resetAt: 'soon' }] }, 1000), false);
    // A balance-only snapshot never goes stale this way.
    assert.equal(resetPassedSince({ fetchedAt: 1000, items: [{ type: 'balance' }] }, 5000), false);
  });

  it('opens the per-provider request floor after one minute', () => {
    assert.equal(requestDue(undefined, 1000, 60_000), true);
    assert.equal(requestDue(1000, 60_999, 60_000), false);
    assert.equal(requestDue(1000, 61_000, 60_000), true);
  });

  it('returns the later of the TTL and interval boundaries', () => {
    assert.equal(nextFetchAt(undefined, undefined, 1000, gate), undefined);
    assert.equal(nextFetchAt({ fetchedAt: 100_000 }, undefined, 200_000, gate), 400_000);
    // Fresh snapshot but failed attempt while its gate is still closed: wait for the interval.
    assert.equal(nextFetchAt({ fetchedAt: 100_000 }, 390_000, 400_000, gate), 450_000);
    // TTL opens later than the interval, so it wins.
    assert.equal(nextFetchAt({ fetchedAt: 380_000 }, 390_000, 400_000, gate), 680_000);
    assert.equal(nextFetchAt({ fetchedAt: 0 }, undefined, 300_000, gate), undefined);
  });
});
