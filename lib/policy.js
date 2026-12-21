/**
 * Pure cache and request-gate policy. A snapshot is fresh for the TTL; an
 * attempt (successful or not) opens the next-request floor only after the
 * minimum interval. Both gates apply to automatic refreshes, and a snapshot
 * stops being fresh the moment one of its windows resets, whatever its age.
 */

/**
 * True when a usage window in the snapshot had its reset still ahead when
 * the numbers were taken and that reset has since passed: the percentages
 * then describe the previous cycle, so the snapshot is out of date however
 * recently it was fetched. A reset already behind at fetch time is the
 * provider's own reading (clock skew, a late reset) and does not count, or
 * such a snapshot would never be fresh and be refetched every floor.
 */
export function resetPassedSince(snapshot, now) {
  if (snapshot === undefined || snapshot === null || !Array.isArray(snapshot.items)) return false;
  return snapshot.items.some((item) =>
    item?.type === 'window' &&
    typeof item.resetAt === 'number' &&
    item.resetAt > snapshot.fetchedAt &&
    item.resetAt <= now
  );
}

export const CACHE_TTL_MS = 5 * 60_000;
export const MIN_REQUEST_INTERVAL_MS = 60_000;
export const FETCH_TIMEOUT_MS = 8000;
export const REFRESH_GATES = Object.freeze({ ttlMs: CACHE_TTL_MS, minIntervalMs: MIN_REQUEST_INTERVAL_MS });

/** True when the snapshot was fetched within the TTL window and no window of its has reset since. */
export function freshSnapshot(snapshot, now, ttlMs) {
  return snapshot !== undefined && snapshot !== null && now - snapshot.fetchedAt < ttlMs && !resetPassedSince(snapshot, now);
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
