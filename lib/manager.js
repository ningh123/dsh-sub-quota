/**
 * Host-side quota collector shared by every Session and browser tab.
 *
 * Provider routes are discovered from DSH's own configuration and credential
 * seams. Snapshots and attempt timestamps stay in this process (one Host
 * composition), so tabs share both the numbers and the request floor.
 */

import { readFileSync } from 'node:fs';

import { detectProvider, PROVIDER_NAMES } from './providers.js';
import {
  CACHE_TTL_MS,
  FETCH_TIMEOUT_MS,
  MIN_REQUEST_INTERVAL_MS,
  REFRESH_GATES,
  freshSnapshot,
  nextFetchAt,
  requestDue,
} from './policy.js';

const PI_AI_PACKAGE = '@deepseek-ai/dsh-llm-pi-ai';
const CURRENCY_SYMBOLS = { CNY: '¥', USD: '$' };
const BALANCE_LABEL = 'account balance';

function withTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Running DSH version for client-identity metadata. Launchers since 0.4 report
 * it directly; older ones only expose the installation manifest anchor.
 */
export function readDshRuntimeVersion(profileContext) {
  const reported = profileContext?.runtimeVersion;
  if (typeof reported === 'string' && reported.trim() !== '') return reported.trim();
  const anchor = profileContext?.installAnchor;
  if (typeof anchor !== 'string' || anchor.trim() === '') return undefined;
  try {
    const manifest = JSON.parse(readFileSync(anchor, 'utf8'));
    return typeof manifest?.version === 'string' && manifest.version.trim() !== '' ? manifest.version.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Read the raw providers dictionary from DSH's synced provider-adapter config. */
export function readPiAiProviders(configService) {
  if (!configService || typeof configService.resolveConfigByPackage !== 'function') return {};
  let synced;
  try {
    synced = configService.resolveConfigByPackage(PI_AI_PACKAGE);
  } catch {
    return {};
  }
  if (!synced) return {};
  try {
    let providers = synced.providers;
    if (providers && typeof providers.get === 'function') providers = providers.get();
    if (providers === undefined && typeof synced.get === 'function') {
      const value = synced.get();
      if (value?.providers) {
        providers = typeof value.providers.get === 'function' ? value.providers.get() : value.providers;
      }
    }
    if (typeof providers !== 'object' || providers === null || Array.isArray(providers)) return {};
    return { ...providers };
  } catch {
    return {};
  }
}

/**
 * Effective provider-adapter routes: the adapter's own providers dictionary
 * plus any standalone provider rows. The read-only Config editor is the
 * fallback when the optional-service scope does not expose the config service.
 * Only provider route ids and profiles are retained from those rows.
 * @returns {Map<string, Record<string, unknown>>}
 */
export function readPiAiRoutes(ctx, configService) {
  const routes = new Map();
  for (const [routeId, profile] of Object.entries(readPiAiProviders(configService))) {
    if (profile && typeof profile === 'object' && !Array.isArray(profile)) routes.set(routeId, profile);
  }
  let rows = [];
  try {
    const editor = typeof ctx?.get === 'function' ? ctx.get('configEditor') : undefined;
    rows = editor?.configuration?.() ?? [];
  } catch {
    rows = [];
  }
  for (const row of Array.isArray(rows) ? rows : []) {
    const rawName = row?.entry?.options?.name ?? row?.name;
    if (typeof rawName !== 'string') continue;
    const merged = { ...(row.inherited ?? {}), ...(row.override ?? {}) };
    if (rawName === PI_AI_PACKAGE) {
      const providers = merged.providers;
      if (!providers || typeof providers !== 'object' || Array.isArray(providers)) continue;
      for (const [routeId, profile] of Object.entries(providers)) {
        if (routes.has(routeId) || !profile || typeof profile !== 'object' || Array.isArray(profile)) continue;
        routes.set(routeId, profile);
      }
    } else if (rawName === `${PI_AI_PACKAGE}/provider` && typeof merged.provider === 'string' && merged.provider.trim()) {
      routes.set(merged.provider.trim(), merged);
    }
  }
  return routes;
}

/** Map a stored provider credential record or API-key reference to one token. */
export async function resolveRouteCredential(credentials, routeId, profile) {
  if (credentials && typeof credentials.readRecord === 'function' && /^[a-z0-9-]+$/.test(routeId)) {
    let record;
    try {
      record = await credentials.readRecord(`llm-pi-ai/${routeId}`);
    } catch {
      record = undefined;
    }
    if (record?.kind === 'api-key') {
      const key = typeof record.key === 'string' ? record.key.trim() : undefined;
      if (key) return { type: 'api_key', token: key };
    } else if (record?.kind === 'grant' && record.payload && typeof record.payload === 'object') {
      const payload = record.payload;
      if (payload.type === 'oauth') {
        const raw = typeof payload.access === 'string' ? payload.access : payload.access_token;
        if (typeof raw === 'string' && raw.trim()) {
          return {
            type: 'oauth',
            token: raw.trim(),
            expires: typeof payload.expires === 'number' ? payload.expires : typeof payload.expires_at === 'number' ? payload.expires_at : undefined,
            accountId: payload.accountId ?? payload.account_id ?? payload.account?.id,
          };
        }
      } else if (payload.type === 'api_key') {
        const raw = typeof payload.key === 'string' ? payload.key : payload.access_token;
        if (typeof raw === 'string' && raw.trim()) return { type: 'api_key', token: raw.trim() };
      }
    }
  }
  const ref = typeof profile?.apiKeyEnv === 'string' ? profile.apiKeyEnv.trim() : '';
  if (ref && credentials && typeof credentials.resolve === 'function') {
    try {
      const hit = await credentials.resolve(ref);
      if (typeof hit?.value === 'string' && hit.value.trim()) return { type: 'api_key', token: hit.value.trim() };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** The official DeepSeek account's recharge and bonus wallets. */
export function accountBalanceSnapshot(balances, now) {
  const byCurrency = new Map();
  const add = (wallets, field) => {
    if (!Array.isArray(wallets)) return;
    for (const wallet of wallets) {
      if (typeof wallet?.currency !== 'string') continue;
      const amount = Number(wallet.balance);
      if (!Number.isFinite(amount) || amount < 0) continue;
      let row = byCurrency.get(wallet.currency);
      if (!row) {
        row = { normal: 0, bonus: 0 };
        byCurrency.set(wallet.currency, row);
      }
      row[field] += amount;
    }
  };
  add(balances?.value, 'normal');
  add(balances?.bonusWallets, 'bonus');
  const items = [...byCurrency.entries()].map(([currency, row]) => ({
    type: 'balance',
    symbol: CURRENCY_SYMBOLS[currency] ?? currency,
    total: row.normal + row.bonus,
    granted: row.bonus,
  }));
  if (items.length === 0) throw new Error('DeepSeek account balance returned no wallets');
  return { kind: 'deepseek', fetchedAt: now, items };
}

function errorMessage(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > 240 ? `${message.slice(0, 239)}…` : message;
}

export class QuotaManager {
  constructor(ctx, options = {}) {
    this.ctx = ctx;
    this.configService = options.configService;
    this.now = options.now ?? Date.now;
    this.fetchImpl = options.fetchImpl;
    this.ttlMs = options.ttlMs ?? CACHE_TTL_MS;
    this.minIntervalMs = options.minIntervalMs ?? MIN_REQUEST_INTERVAL_MS;
    this.timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
    this.gates = { ttlMs: this.ttlMs, minIntervalMs: this.minIntervalMs };
    this.entries = new Map();
    this.timer = undefined;
    this.disposed = false;
    this.demanded = false;
    this.activityEpoch = 0;
    this.syncChain = Promise.resolve();
  }

  get(name) {
    try {
      return typeof this.ctx.get === 'function' ? this.ctx.get(name) : this.ctx[name];
    } catch {
      return undefined;
    }
  }

  async sync() {
    const run = this.syncChain.then(() => this.#discoverAndReconcile());
    this.syncChain = run.catch(() => undefined);
    return run;
  }

  async #discoverAndReconcile() {
    const descriptors = await this.#discoverDescriptors();
    if (this.disposed) return;
    const seen = new Set();
    for (const descriptor of descriptors) {
      seen.add(descriptor.key);
      const existing = this.entries.get(descriptor.key);
      if (existing) {
        existing.id = descriptor.id;
        existing.kind = descriptor.kind;
        existing.displayName = descriptor.displayName;
        existing.planLabel = descriptor.planLabel;
        existing.mode = descriptor.mode;
        existing.provider = descriptor.provider;
        existing.routeId = descriptor.routeId;
        existing.baseUrl = descriptor.baseUrl;
        existing.credential = descriptor.credential;
      } else {
        this.entries.set(descriptor.key, {
          ...descriptor,
          snapshot: undefined,
          lastAttemptAt: undefined,
          error: undefined,
          errorAt: undefined,
          loading: false,
          fetchEpoch: undefined,
          pendingEpoch: undefined,
        });
      }
    }
    for (const key of [...this.entries.keys()]) {
      if (!seen.has(key)) this.entries.delete(key);
    }
    if (this.entries.size === 0) this.#clearTimer();
  }

  async #discoverDescriptors() {
    const out = [];
    const credentials = this.get('credentials');

    // 1. Official DeepSeek account sign-in. The account service handles its
    // own token validation; this plugin never sees that token.
    const account = this.get('deepseekAccount');
    if (account && typeof account.getBalance === 'function' && typeof account.getState === 'function') {
      try {
        const state = await account.getState();
        if (state?.status === 'credential-stored') {
          out.push({
            key: 'account:deepseek-account',
            id: 'deepseek-account',
            kind: 'deepseek',
            displayName: 'DeepSeek Account',
            planLabel: BALANCE_LABEL,
            mode: 'account',
            routeId: 'deepseek-account',
          });
        }
      } catch {
        // An unavailable account service simply contributes no provider.
      }
    }

    // 2. The native DeepSeek API-key route. Its key lives under the
    // well-known reference and is never read from another provider's slot.
    let nativeDeepseek = false;
    if (credentials && typeof credentials.resolve === 'function') {
      const llm = this.get('llm');
      let nativeRoute = false;
      try {
        nativeRoute = (llm?.listProviders?.() ?? []).some((route) => route?.id === 'deepseek-official');
      } catch {
        nativeRoute = false;
      }
      if (nativeRoute) {
        try {
          const hit = await credentials.resolve('DEEPSEEK_API_KEY');
          const key = typeof hit?.value === 'string' ? hit.value.trim() : '';
          if (key) {
            nativeDeepseek = true;
            const provider = detectProvider('deepseek-official');
            out.push({
              key: 'native:deepseek-official',
              id: 'deepseek-official',
              kind: 'deepseek',
              displayName: 'DeepSeek API',
              planLabel: provider.planLabel,
              mode: 'route',
              provider,
              routeId: 'deepseek-official',
              baseUrl: undefined,
              credential: { type: 'api_key', token: key },
            });
          }
        } catch {
          // Missing or unreadable key: the native route contributes nothing.
        }
      }
    }

    // 3. Routes declared in the provider adapter's providers dictionary and provider rows.
    const routes = readPiAiRoutes(this.ctx, this.configService ?? this.get('config'));
    for (const [routeId, rawProfile] of routes) {
      if (!rawProfile || typeof rawProfile !== 'object' || Array.isArray(rawProfile)) continue;
      const profile = rawProfile;
      const baseUrl = typeof profile.baseURL === 'string' ? profile.baseURL : undefined;
      const provider = detectProvider(routeId, baseUrl);
      if (!provider) continue;
      if (
        nativeDeepseek &&
        provider.kind === 'deepseek' &&
        routeId.toLowerCase() === 'deepseek' &&
        profile.apiKeyEnv === 'DEEPSEEK_API_KEY'
      ) {
        continue;
      }
      const credential = await resolveRouteCredential(credentials, routeId, profile);
      if (!credential) continue;
      if (provider.requiresOAuthToken && credential.type !== 'oauth') continue;
      const displayName =
        typeof profile.displayName === 'string' && profile.displayName.trim()
          ? profile.displayName.trim()
          : (PROVIDER_NAMES[provider.kind] ?? routeId);
      out.push({
        key: `route:${routeId}`,
        id: routeId,
        kind: provider.kind,
        displayName,
        planLabel: provider.planLabel,
        mode: 'route',
        provider,
        routeId,
        baseUrl,
        credential,
      });
    }
    return out;
  }

  /**
   * A viewer asked for the current state. Discover routes, start only due
   * refreshes, and return immediately with cached numbers and fetch flags.
   */
  async poll() {
    if (this.disposed) return this.publicState();
    this.demanded = true;
    await this.sync();
    const now = this.now();
    this.#kick({ force: false, now });
    return this.publicState(now);
  }

  /** Manual refresh: bypasses the freshness TTL, never the one-minute floor. */
  async refresh() {
    if (this.disposed) return { ...this.publicState(), limited: false };
    this.demanded = true;
    await this.sync();
    const now = this.now();
    const { limited } = this.#kick({ force: true, now });
    return { ...this.publicState(now), limited };
  }

  /**
   * Durable agent/tool/subagent activity hints that quota may have moved.
   * A fresh snapshot stays on screen; a one-shot timer catches up when its
   * TTL or the request floor opens.
   */
  markActivity() {
    if (this.disposed || !this.demanded || this.entries.size === 0) return;
    const epoch = ++this.activityEpoch;
    for (const entry of this.entries.values()) entry.pendingEpoch = epoch;
    const now = this.now();
    this.#kick({ force: false, now, activity: true });
  }

  #kick({ force, now, activity = false }) {
    let limited = false;
    for (const entry of this.entries.values()) {
      if (entry.loading) continue;
      const canRequest = requestDue(entry.lastAttemptAt, now, this.minIntervalMs);
      if (force) {
        if (canRequest) this.#startFetch(entry, now);
        else limited = true;
        continue;
      }
      const fresh = freshSnapshot(entry.snapshot, now, this.ttlMs);
      if (!fresh && canRequest) this.#startFetch(entry, now);
    }
    this.#scheduleTrailing(now);
    return { limited };
  }

  #startFetch(entry, now) {
    entry.loading = true;
    entry.lastAttemptAt = now;
    entry.fetchEpoch = this.activityEpoch;
    const promise = this.#fetchEntry(entry, now);
    // #fetchEntry handles its own errors; keep the rejection path swallowed
    // defensively so an unexpected bug can never become an unhandled rejection.
    Promise.resolve(promise).catch(() => undefined);
  }

  async #fetchEntry(entry, requestedAt) {
    try {
      let snapshot;
      if (entry.mode === 'account') {
        const account = this.get('deepseekAccount');
        if (!account) throw new Error('DeepSeek account service is unavailable');
        const version = readDshRuntimeVersion(this.get('profileContext'));
        if (!version) throw new Error('DSH runtime version is unavailable');
        const client = {
          version,
          locale: 'en',
          timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
        };
        const balances = await withTimeout(Promise.resolve(account.getBalance(client)), this.timeoutMs, 'balance request timed out');
        if (balances === null || balances === undefined) throw new Error('DeepSeek account is signed out');
        if (balances.status === 'failed') throw new Error('DeepSeek account balance request failed');
        snapshot = accountBalanceSnapshot(balances, requestedAt);
      } else {
        const opts = {
          providerId: entry.routeId,
          baseUrl: entry.baseUrl,
          accountId: entry.credential.accountId,
          timeoutMs: this.timeoutMs,
          now: this.now,
          fetchImpl: this.fetchImpl,
        };
        snapshot = await entry.provider.fetchQuota(entry.credential.token, opts);
      }
      if (this.disposed || !this.entries.has(entry.key)) return;
      entry.snapshot = snapshot;
      entry.error = undefined;
      entry.errorAt = undefined;
    } catch (error) {
      if (this.disposed || !this.entries.has(entry.key)) return;
      entry.error = errorMessage(error);
      entry.errorAt = this.now();
    } finally {
      if (this.entries.get(entry.key) === entry) {
        entry.loading = false;
        if (entry.pendingEpoch !== undefined && entry.fetchEpoch >= entry.pendingEpoch) {
          entry.pendingEpoch = undefined;
        }
        if (!this.disposed) this.#scheduleTrailing(this.now());
      }
    }
  }

  #scheduleTrailing(now) {
    if (this.disposed) return;
    let earliest;
    const gates = this.gates;
    for (const entry of this.entries.values()) {
      if (entry.loading) continue;
      if (entry.pendingEpoch === undefined) {
        // An unobserved error is not polled: it is retried only on the next
        // viewer poll, activity, or manual refresh.
        continue;
      }
      // Pending activity waits for a fresh snapshot's TTL (if it is fresh)
      // and the per-provider floor. Once both are open the next kick fetches.
      const snapshot = freshSnapshot(entry.snapshot, now, this.ttlMs) ? entry.snapshot : undefined;
      const dueAt = nextFetchAt(snapshot, entry.lastAttemptAt, now, gates);
      if (dueAt === undefined) continue;
      if (earliest === undefined || dueAt < earliest) earliest = dueAt;
    }
    if (earliest === undefined) {
      if (![...this.entries.values()].some((entry) => entry.loading)) this.#clearTimer();
      return;
    }
    this.#scheduleAt(earliest);
  }

  #scheduleAt(dueAt) {
    this.#clearTimer();
    const delay = Math.max(1, dueAt - this.now());
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.disposed) return;
      const now = this.now();
      for (const entry of this.entries.values()) {
        if (entry.pendingEpoch === undefined || entry.loading) continue;
        const snapshot = freshSnapshot(entry.snapshot, now, this.ttlMs) ? entry.snapshot : undefined;
        if (nextFetchAt(snapshot, entry.lastAttemptAt, now, this.gates) === undefined) {
          this.#startFetch(entry, now);
        }
      }
      this.#scheduleTrailing(now);
    }, delay);
    this.timer.unref?.();
  }

  #clearTimer() {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  publicState(now = this.now()) {
    const providers = [];
    for (const entry of this.entries.values()) {
      const hasSnapshot = entry.snapshot !== undefined;
      const fresh = freshSnapshot(entry.snapshot, now, this.ttlMs);
      const retryAt =
        entry.error !== undefined && !entry.loading && entry.lastAttemptAt !== undefined
          ? entry.lastAttemptAt + this.minIntervalMs
          : undefined;
      providers.push({
        id: entry.key,
        providerId: entry.id,
        name: entry.displayName,
        kind: entry.kind,
        planLabel: entry.planLabel,
        status: entry.loading ? 'refreshing' : entry.error !== undefined ? 'error' : hasSnapshot ? 'ready' : 'pending',
        loading: entry.loading,
        stale: hasSnapshot && (!fresh || entry.error !== undefined),
        snapshot: entry.snapshot,
        error: entry.error,
        errorAt: entry.errorAt,
        retryAt: retryAt !== undefined && retryAt > now ? retryAt : undefined,
      });
    }
    let defaultProvider = null;
    let defaultModel = null;
    try {
      const selection = this.get('agentDefaultModel')?.currentSelection?.();
      if (typeof selection?.provider === 'string') defaultProvider = selection.provider;
      if (typeof selection?.model === 'string') defaultModel = selection.model;
    } catch {
      // A composition without the default-model service still shows configured providers.
    }
    return {
      ok: true,
      generatedAt: now,
      refreshing: providers.some((provider) => provider.loading),
      providers,
      defaultProvider,
      defaultModel,
    };
  }

  dispose() {
    this.disposed = true;
    this.#clearTimer();
    this.entries.clear();
  }
}
