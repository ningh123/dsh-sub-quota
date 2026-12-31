import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  QuotaManager,
  accountBalanceSnapshot,
  readDshRuntimeVersion,
  readPiAiProviders,
  readPiAiRoutes,
  resolveRouteCredential,
} from '../lib/manager.js';

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 1_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition was not reached in time');
    await sleep(2);
  }
}

function routeContext({ fetchImpl, account } = {}) {
  const config = {
    resolveConfigByPackage(name) {
      assert.equal(name, '@deepseek-ai/dsh-llm-pi-ai');
      return { providers: { get: () => ({ 'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY' } }) } };
    },
  };
  const credentials = {
    async resolve(ref) {
      return ref === 'OPENCODE_GO_API_KEY' ? { value: 'test-key' } : undefined;
    },
    async readRecord() {
      return undefined;
    },
  };
  const services = { config, credentials, llm: { listProviders: () => [{ id: 'opencode-go' }] } };
  if (account) services.deepseekAccount = account;
  return { get: (name) => services[name] };
}

describe('host discovery helpers', () => {
  it('reads both supported config service shapes', () => {
    const raw = { opencode: { apiKeyEnv: 'OPENCODE_KEY' } };
    assert.deepEqual(readPiAiProviders({ resolveConfigByPackage: () => ({ providers: { get: () => raw } }) }), raw);
    assert.deepEqual(readPiAiProviders({ resolveConfigByPackage: () => ({ get: () => ({ providers: raw }) }) }), raw);
    assert.deepEqual(readPiAiProviders(undefined), {});
    assert.deepEqual(readPiAiProviders({ resolveConfigByPackage: () => { throw new Error('not mounted'); } }), {});
  });

  it('discovers the providers dictionary and standalone provider rows through the config editor fallback', () => {
    const ctx = {
      get(name) {
        if (name !== 'configEditor') return undefined;
        return {
          configuration: () => [
            {
              entry: { options: { name: '@deepseek-ai/dsh-llm-pi-ai' } },
              inherited: {},
              override: { providers: { 'opencode-go': { apiKeyEnv: 'OPENCODE_GO_API_KEY' } } },
            },
            {
              entry: { options: { name: '@deepseek-ai/dsh-llm-pi-ai/provider' } },
              inherited: {},
              override: { provider: 'team-gateway', displayName: 'Team', baseURL: 'https://gateway.team.example/v1', apiKeyEnv: 'TEAM_KEY' },
            },
            {
              entry: { options: { name: '@deepseek-ai/dsh-unrelated' } },
              inherited: {},
              override: { provider: 'not-a-route' },
            },
          ],
        };
      },
    };
    const routes = readPiAiRoutes(ctx, undefined);
    assert.deepEqual([...routes.keys()], ['opencode-go', 'team-gateway']);
    assert.equal(routes.get('team-gateway').displayName, 'Team');
    assert.equal(routes.has('not-a-route'), false);
  });

  it('prefers a stored OAuth grant over an API-key reference and keeps only known fields', async () => {
    const credentials = {
      async readRecord(key) {
        assert.equal(key, 'llm-pi-ai/openai-codex');
        return { kind: 'grant', payload: { type: 'oauth', access: 'access-1', refresh: 'r', expires: 99, accountId: 'acct-1' } };
      },
      async resolve() {
        throw new Error('should not resolve a reference under a stored grant');
      },
    };
    const credential = await resolveRouteCredential(credentials, 'openai-codex', { apiKeyEnv: 'OPENAI_API_KEY' });
    assert.deepEqual(credential, { type: 'oauth', token: 'access-1', expires: 99, accountId: 'acct-1' });
  });

  it('falls back to an apiKeyEnv credential reference', async () => {
    const credentials = {
      async readRecord() { return undefined; },
      async resolve(ref) { return ref === 'OPENCODE_GO_API_KEY' ? { value: '  resolved-key  ' } : undefined; },
    };
    const credential = await resolveRouteCredential(credentials, 'opencode-go', { apiKeyEnv: 'OPENCODE_GO_API_KEY' });
    assert.deepEqual(credential, { type: 'api_key', token: 'resolved-key' });
    assert.equal(await resolveRouteCredential(credentials, 'opencode-go', { apiKeyEnv: 'OTHER_KEY' }), undefined);
  });

  it('combines DeepSeek recharge and bonus wallets per currency', () => {
    const snapshot = accountBalanceSnapshot({
      status: 'ready',
      value: [{ currency: 'CNY', balance: '18.67' }],
      bonusWallets: [{ currency: 'CNY', balance: '1.00' }, { currency: 'USD', balance: '2.50' }],
    }, 1234);
    assert.equal(snapshot.fetchedAt, 1234);
    assert.deepEqual(snapshot.items, [
      { type: 'balance', symbol: '¥', total: 19.67, granted: 1 },
      { type: 'balance', symbol: '$', total: 2.5, granted: 2.5 },
    ]);
  });

  it('reads the DSH version from the launcher and falls back to the install manifest', () => {
    assert.equal(readDshRuntimeVersion({ runtimeVersion: '0.4.0-rc.2' }), '0.4.0-rc.2');
    assert.equal(readDshRuntimeVersion(undefined), undefined);
    const dir = mkdtempSync(join(tmpdir(), 'dsh-sub-quota-'));
    try {
      const anchor = join(dir, 'package.json');
      writeFileSync(anchor, JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.3.0-rc.4' }));
      assert.equal(readDshRuntimeVersion({ installAnchor: anchor }), '0.3.0-rc.4');
      writeFileSync(anchor, '{}');
      assert.equal(readDshRuntimeVersion({ installAnchor: anchor }), undefined);
      assert.equal(readDshRuntimeVersion({ installAnchor: join(dir, 'missing.json') }), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('QuotaManager collection and gates', () => {
  it('discovers a configured route, refreshes in the background, caches, and never exposes the key', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return jsonResponse({ usage: { rollingUsage: { usagePercent: 42, resetInSec: 3600 }, weeklyUsage: { usagePercent: 12, resetInSec: 86_400 } } });
    };
    let now = 1_000_000;
    const manager = new QuotaManager(routeContext({ fetchImpl }), { fetchImpl, now: () => now, ttlMs: 500, minIntervalMs: 100 });
    const first = await manager.poll();
    assert.equal(first.providers.length, 1);
    assert.equal(first.providers[0].name, 'OpenCode Go');
    assert.equal(first.providers[0].providerId, 'opencode-go');
    assert.equal(first.defaultProvider, null);
    assert.equal(first.refreshing, true);
    assert.equal(first.providers[0].status, 'refreshing');
    assert.deepEqual(first.providers[0].snapshot, undefined);
    assert.doesNotMatch(JSON.stringify(first), /test-key/);
    await waitFor(() => manager.publicState().refreshing === false);
    assert.equal(calls, 1);
    const ready = manager.publicState();
    assert.equal(ready.providers[0].status, 'ready');
    assert.equal(ready.providers[0].stale, false);
    assert.deepEqual(ready.providers[0].snapshot.items.map((item) => item.usedPercent), [42, 12]);

    // Still inside the TTL: a viewer poll does not send another request.
    now += 400;
    await manager.poll();
    await sleep(10);
    assert.equal(calls, 1);

    // Past the TTL: the next poll refreshes.
    now += 200;
    await manager.poll();
    await waitFor(() => manager.publicState().refreshing === false);
    assert.equal(calls, 2);
    manager.dispose();
  });

  it('refreshes a snapshot whose window has reset even inside the TTL, marked stale until then', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      // The first reading's 5h window resets 200ms after it was taken; the next one starts a fresh cycle.
      return jsonResponse({ usage: { rollingUsage: { usagePercent: calls === 1 ? 95 : 2, resetInSec: calls === 1 ? 0.2 : 3600 } } });
    };
    let now = 10_000_000;
    const manager = new QuotaManager(routeContext({ fetchImpl }), { fetchImpl, now: () => now, ttlMs: 5000, minIntervalMs: 100 });
    await manager.poll();
    await waitFor(() => manager.publicState().refreshing === false);
    assert.equal(calls, 1);
    assert.equal(manager.publicState().providers[0].stale, false);

    // Well inside the TTL, but the window has reset: the next poll fetches and the old figures read stale meanwhile.
    now += 250;
    const reset = await manager.poll();
    assert.equal(reset.providers[0].stale, true);
    assert.equal(reset.providers[0].status, 'refreshing');
    await waitFor(() => manager.publicState().refreshing === false);
    assert.equal(calls, 2);
    const fresh = manager.publicState();
    assert.equal(fresh.providers[0].stale, false);
    assert.equal(fresh.providers[0].snapshot.items[0].usedPercent, 2);

    // A fresh cycle is cached as usual.
    now += 250;
    await manager.poll();
    await sleep(10);
    assert.equal(calls, 2);
    manager.dispose();
  });

  it('honors the per-provider request floor on manual refresh until it opens', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return jsonResponse({ usage: { rollingUsage: { usagePercent: calls, resetInSec: 60 } } });
    };
    let now = 5_000_000;
    const manager = new QuotaManager(routeContext({ fetchImpl }), { fetchImpl, now: () => now, ttlMs: 300, minIntervalMs: 200 });
    await manager.poll();
    await waitFor(() => manager.publicState().refreshing === false);
    assert.equal(calls, 1);
    now += 50;
    const limited = await manager.refresh();
    assert.equal(limited.limited, true);
    assert.equal(calls, 1);
    now += 160;
    const forced = await manager.refresh();
    assert.equal(forced.limited, false);
    await waitFor(() => manager.publicState().refreshing === false);
    assert.equal(calls, 2);
    manager.dispose();
  });

  it('keeps the last numbers marked stale when a refresh fails', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return calls === 1
        ? jsonResponse({ balance_infos: [{ currency: 'CNY', total_balance: '19.67', granted_balance: '1.00' }] })
        : jsonResponse({ error: 'unauthorized' }, 401);
    };
    let now = 100_000;
    const ctx = routeContext({ fetchImpl });
    // Alias the route as DeepSeek so the prepaid fetcher handles both calls.
    ctx.get = ((original) => (name) => {
      const services = { config: {
        resolveConfigByPackage: () => ({ providers: { get: () => ({ deepseek: { apiKeyEnv: 'OPENCODE_GO_API_KEY' } }) } }),
      }, credentials: original('credentials'), llm: { listProviders: () => [] } };
      return services[name];
    })(ctx.get);
    const manager = new QuotaManager(ctx, { fetchImpl, now: () => now, ttlMs: 100, minIntervalMs: 50 });
    await manager.poll();
    await waitFor(() => manager.publicState().refreshing === false);
    assert.equal(manager.publicState().providers[0].snapshot.items[0].total, 19.67);
    now += 200;
    await manager.poll();
    await waitFor(() => manager.publicState().refreshing === false);
    const failed = manager.publicState().providers[0];
    assert.equal(failed.status, 'error');
    assert.equal(failed.stale, true);
    assert.equal(failed.snapshot.items[0].total, 19.67);
    assert.match(failed.error, /HTTP 401/);
    manager.dispose();
  });

  it('does not fetch before a viewer asks, and catches a fresh window up once after activity', async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return jsonResponse({ usage: { rollingUsage: { usagePercent: 10 * calls, resetInSec: 60 } } });
    };
    const manager = new QuotaManager(routeContext({ fetchImpl }), { fetchImpl, ttlMs: 70, minIntervalMs: 20 });
    manager.markActivity();
    await sleep(25);
    assert.equal(calls, 0);
    await manager.poll();
    await waitFor(() => manager.publicState().refreshing === false);
    assert.equal(calls, 1);
    // Activity while the snapshot is still fresh only arms one trailing refresh.
    manager.markActivity();
    await sleep(20);
    assert.equal(calls, 1);
    await waitFor(() => calls === 2, 800);
    await waitFor(() => manager.publicState().refreshing === false);
    // One catch-up only: no polling once idle.
    await sleep(110);
    assert.equal(calls, 2);
    manager.dispose();
  });

  it('exposes official account balances through the account seam', async () => {
    const account = {
      async getState() { return { status: 'credential-stored' }; },
      async getBalance(client) {
        assert.equal(client.version, '0.4.0-rc.2');
        assert.equal(typeof client.timezoneOffsetSeconds, 'number');
        return { status: 'ready', value: [{ currency: 'CNY', balance: '8.00' }], bonusWallets: [{ currency: 'CNY', balance: '2.00' }] };
      },
    };
    const services = { deepseekAccount: account, profileContext: { runtimeVersion: '0.4.0-rc.2' } };
    const manager = new QuotaManager({ get: (name) => services[name] }, { ttlMs: 1_000, minIntervalMs: 100 });
    await manager.poll();
    await waitFor(() => manager.publicState().refreshing === false);
    const state = manager.publicState();
    assert.equal(state.providers.length, 1);
    assert.equal(state.providers[0].id, 'account:deepseek-account');
    assert.equal(state.providers[0].providerId, 'deepseek-account');
    assert.equal(state.providers[0].planLabel, 'account balance');
    assert.deepEqual(state.providers[0].snapshot.items, [{ type: 'balance', symbol: '¥', total: 10, granted: 2 }]);
    manager.dispose();
  });

  it('does not query account balances without a readable DSH version', async () => {
    let called = false;
    const account = {
      async getState() { return { status: 'credential-stored' }; },
      async getBalance() {
        called = true;
        return { status: 'ready', value: [{ currency: 'CNY', balance: '8.00' }], bonusWallets: [] };
      },
    };
    const manager = new QuotaManager({ get: (name) => (name === 'deepseekAccount' ? account : undefined) }, { ttlMs: 1_000, minIntervalMs: 100 });
    await manager.poll();
    await waitFor(() => manager.publicState().refreshing === false);
    const state = manager.publicState();
    assert.equal(called, false);
    assert.equal(state.providers[0].status, 'error');
    assert.equal(state.providers[0].error, 'DSH runtime version is unavailable');
    manager.dispose();
  });

  it('publishes the configured default selection for blank-session active-subscription fallback', () => {
    const ctx = {
      get: (name) => (name === 'agentDefaultModel'
        ? { currentSelection: () => ({ provider: 'zai-coding-cn', model: 'glm-5.3', reasoningEffort: 'max' }) }
        : undefined),
    };
    const manager = new QuotaManager(ctx, { ttlMs: 1_000, minIntervalMs: 100 });
    const state = manager.publicState();
    assert.equal(state.defaultProvider, 'zai-coding-cn');
    assert.equal(state.defaultModel, 'glm-5.3');
    assert.deepEqual(state.providers, []);
    manager.dispose();
  });
});
