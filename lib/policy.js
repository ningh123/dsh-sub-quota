/**
 * Pure cache and request-gate policy. A snapshot is fresh for the TTL; an
 * attempt (successful or not) opens the next-request floor only after the
 * minimum interval. Both gates apply to automatic refreshes.
 */

export const CACHE_TTL_MS = 5 * 60_000;
export const MIN_REQUEST_INTERVAL_MS = 60_000;
export const FETCH_TIMEOUT_MS = 8000;
export const REFRESH_GATES = Object.freeze({ ttlMs: CACHE_TTL_MS, minIntervalMs: MIN_REQUEST_INTERVAL_MS });

/** True when the snapshot was fetched within the TTL window. */
export function freshSnapshot(snapshot, now, ttlMs) {
  return snapshot !== undefined && snapshot !== null && now - snapshot.fetchedAt < ttlMs;
}

/** True when a new request may be sent: no attempt yet, or the floor has opened. */
export function requestDue(lastAttemptAt, now, minIntervalMs) {
  return lastAttemptAt === undefined || now - lastAttemptAt >= minIntervalMs;
}

/**
 * First moment a fetch may start from currently closed gates. The later of
 * the TTL boundary and the per-provider request floor wins; undefined means
 * a fetch may start now.
 */
export function nextFetchAt(snapshot, lastAttemptAt, now, gate) {
  let dueAt;
  if (snapshot !== undefined && snapshot !== null && now - snapshot.fetchedAt < gate.ttlMs) {
    dueAt = snapshot.fetchedAt + gate.ttlMs;
  }
  if (lastAttemptAt !== undefined && now - lastAttemptAt < gate.minIntervalMs) {
    const intervalDue = lastAttemptAt + gate.minIntervalMs;
    dueAt = dueAt === undefined ? intervalDue : Math.max(dueAt, intervalDue);
  }
  return dueAt;
}
