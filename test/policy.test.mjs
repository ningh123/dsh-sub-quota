import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { nextFetchAt, freshSnapshot, requestDue } from '../lib/policy.js';

describe('quota cache and request gates', () => {
  const gate = { ttlMs: 300_000, minIntervalMs: 60_000 };

  it('treats only snapshots inside the TTL as fresh', () => {
    assert.equal(freshSnapshot(undefined, 1000, 300), false);
    assert.equal(freshSnapshot({ fetchedAt: 100 }, 399, 300), true);
    assert.equal(freshSnapshot({ fetchedAt: 100 }, 400, 300), false);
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
