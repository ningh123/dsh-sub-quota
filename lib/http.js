/**
 * Shared HTTP helpers for quota fetchers: bearer-auth JSON GET, bounded
 * timeouts, defensive percent clamping, and host comparison that cannot be
 * fooled by lookalike domains.
 */

function formatTimeoutSeconds(ms) {
  const seconds = ms / 1000;
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
}

function networkFailure(error, timeoutMs) {
  if (error?.name === 'AbortError') return new Error(`request timed out after ${formatTimeoutSeconds(timeoutMs)}`);
  // Fetch failures can carry a URL or a low-level cause. Keep only a safe
  // machine code; never echo headers or request options that held a key.
  const code = error?.cause?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]+$/.test(code)) return new Error(`network request failed (${code})`);
  return new Error('network request failed');
}

/**
 * Fetch one JSON document with a bearer credential and an abort-based timeout.
 * @param {string} url
 * @param {string} token
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number}} opts
 * @param {Record<string, string>} headers
 */
export async function fetchJson(url, token, opts = {}, headers = {}) {
  const doFetch = opts.fetchImpl ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res;
    try {
      res = await doFetch(url, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, ...headers },
        signal: controller.signal,
      });
    } catch (error) {
      throw networkFailure(error, timeoutMs);
    }
    if (!res.ok) {
      let host = 'quota endpoint';
      try {
        host = new URL(url).host;
      } catch {
        // Keep the generic label for an invalid URL.
      }
      throw new Error(`HTTP ${res.status} from ${host}`);
    }
    try {
      return await res.json();
    } catch {
      throw new Error('invalid JSON response from quota endpoint');
    }
  } finally {
    clearTimeout(timeout);
  }
}

/** Round into 0-100, treating non-finite input as 0. */
export function clampPercent(value) {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return Math.min(100, Math.max(0, Math.round(n)));
}

/** Lowercased host and path of a base URL, or undefined when it does not parse. */
export function urlParts(baseUrl) {
  if (!baseUrl || typeof baseUrl !== 'string') return undefined;
  try {
    const url = new URL(baseUrl);
    return { host: url.hostname.toLowerCase(), path: url.pathname.toLowerCase() };
  } catch {
    return undefined;
  }
}

/** True when the host is exactly one of the apex domains or a subdomain of one. */
export function hostMatchesApex(host, apexes) {
  return host !== undefined && apexes.some((apex) => host === apex || host.endsWith(`.${apex}`));
}
