import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  detectProvider,
  fetchAnthropicUsage,
  fetchCodexUsage,
  fetchDeepSeekBalance,
  fetchKimiQuota,
  fetchMiniMaxQuota,
  fetchMoonshotBalance,
  fetchOpenCodeUsage,
  fetchOpenRouterCredits,
  fetchZaiQuota,
} from '../lib/providers.js';

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function stubFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  fn.calls = calls;
  return fn;
}

describe('OpenCode Go', () => {
  it('maps rolling, weekly, and monthly windows with seconds-from-now resets', async () => {
    const fetchImpl = stubFetch(() => jsonResponse({
      usage: {
        rollingUsage: { usagePercent: 42.5, resetInSec: 3600 },
        weeklyUsage: { usagePercent: 12, resetInSec: 500_000 },
        monthlyUsage: { usagePercent: 5, resetInSec: 1_200_000 },
      },
    }));
    const now = 1_000_000;
    const snapshot = await fetchOpenCodeUsage('secret-key', { fetchImpl, now: () => now });
    assert.equal(snapshot.kind, 'opencode-go');
    assert.equal(snapshot.fetchedAt, now);
    assert.deepEqual(snapshot.items.map((item) => [item.label, item.usedPercent, item.resetAt, item.durationMs]), [
      ['5h', 43, now + 3_600_000, 18_000_000],
      ['7d', 12, now + 500_000_000, 604_800_000],
      ['30d', 5, now + 1_200_000_000, 2_592_000_000],
    ]);
    assert.equal(fetchImpl.calls[0].init.headers.Authorization, 'Bearer secret-key');
  });

  it('reads top-level aliases and keeps 0.5 as half a percent', async () => {
    const fetchImpl = stubFetch(() => jsonResponse({
      rollingUsage: { percent: 0.5, reset_in_sec: 60 },
      weekly: { usedPercent: '3' },
    }));
    const snapshot = await fetchOpenCodeUsage('k', { fetchImpl, now: () => 10 });
    assert.deepEqual(snapshot.items.map((item) => [item.label, item.usedPercent, item.resetAt]), [
      ['5h', 1, 60_010],
      ['7d', 3, undefined],
    ]);
  });

  it('reads absolute ISO resetsAt timestamps', async () => {
    const reset5h = '2026-12-18T07:00:00.000Z';
    const reset7d = '2026-12-23T00:00:00.000Z';
    const fetchImpl = stubFetch(() => jsonResponse({
      usage: {
        rolling: { status: 'ok', percent: 1, resetsAt: reset5h },
        weekly: { status: 'ok', percent: 23, resetsAt: reset7d },
        monthly: { status: 'ok', percent: 32, resetsAt: '2027-01-10T00:00:00Z' },
      },
    }));
    const snapshot = await fetchOpenCodeUsage('k', { fetchImpl, now: () => 123 });
    assert.deepEqual(snapshot.items.map((item) => [item.label, item.usedPercent, item.resetAt]), [
      ['5h', 1, Date.parse(reset5h)],
      ['7d', 23, Date.parse(reset7d)],
      ['30d', 32, Date.parse('2027-01-10T00:00:00Z')],
    ]);
  });

  it('fails clearly on empty or unauthorized responses without leaking the key', async () => {
    await assert.rejects(() => fetchOpenCodeUsage('k', { fetchImpl: stubFetch(() => jsonResponse({ usage: {} })) }), /no usage windows/);
    const error = await fetchOpenCodeUsage('super-secret-value', {
      fetchImpl: stubFetch(() => jsonResponse({ type: 'error' }, 401)),
    }).catch((cause) => cause);
    assert.match(error.message, /HTTP 401/);
    assert.doesNotMatch(error.message, /super-secret-value/);
  });
});

describe('Z.AI / GLM', () => {
  it('orders legacy TOKENS_LIMIT windows by duration and keeps MCP tool usage separate', async () => {
    const fetchImpl = stubFetch(() => jsonResponse({
      data: {
        level: 'max',
        limits: [
          { type: 'TOKENS_LIMIT', unit: 6, percentage: 58, nextResetTime: 2_000 },
          { type: 'TIME_LIMIT', unit: 5, percentage: 92, usageDetails: [{ modelCode: 'search-prime', usage: 22 }, { modelCode: 'bad' }] },
          { type: 'TOKENS_LIMIT', unit: 3, percentage: 96.4, nextResetTime: 1_000 },
        ],
      },
    }));
    const snapshot = await fetchZaiQuota('k', { fetchImpl, now: () => 500 });
    assert.equal(snapshot.planLevel, 'max');
    assert.deepEqual(snapshot.items.map((item) => [item.type, item.resource, item.label, item.usedPercent]), [
      ['window', 'tokens', '5h', 96],
      ['window', 'tokens', '7d', 58],
      ['window', 'mcp', 'mcp', 92],
    ]);
    assert.deepEqual(snapshot.items[2].tools, [{ modelCode: 'search-prime', usage: 22 }]);
  });

  it('maps the CREDIT_LIMIT windows reported by V3 plans', async () => {
    const fetchImpl = stubFetch(() => jsonResponse({
      data: {
        level: 'pro',
        limits: [
          { type: 'CREDIT_LIMIT', unit: 6, number: 1, percentage: 30, nextResetTime: 1_700_800_000_000 },
          { type: 'CREDIT_LIMIT', unit: 3, number: 5, percentage: 12, nextResetTime: 1_700_020_000_000 },
        ],
      },
    }));
    const snapshot = await fetchZaiQuota('key', { fetchImpl, now: () => 500 });
    assert.equal(snapshot.planLevel, 'pro');
    assert.deepEqual(snapshot.items, [
      {
        type: 'window', resource: 'tokens', label: '5h', usedPercent: 12,
        resetAt: 1_700_020_000_000, durationMs: 5 * 3_600_000, tools: undefined,
      },
      {
        type: 'window', resource: 'tokens', label: '7d', usedPercent: 30,
        resetAt: 1_700_800_000_000, durationMs: 7 * 24 * 3_600_000, tools: undefined,
      },
    ]);
  });
});

describe('prepaid balances', () => {
  it('keeps DeepSeek currencies and exact cent values', async () => {
    const fetchImpl = stubFetch(() => jsonResponse({
      balance_infos: [
        { currency: 'CNY', total_balance: '19.67', granted_balance: '1.00' },
        { currency: 'USD', total_balance: '2.50', granted_balance: '0' },
      ],
    }));
    const snapshot = await fetchDeepSeekBalance('k', { fetchImpl, now: () => 7 });
    assert.deepEqual(snapshot.items, [
      { type: 'balance', symbol: '¥', total: 19.67, granted: 1 },
      { type: 'balance', symbol: '$', total: 2.5, granted: 0 },
    ]);
  });

  it('selects Moonshot region and currency from provider id or base URL', async () => {
    const cnFetch = stubFetch(() => jsonResponse({ available_balance: '18.67', voucher_balance: '1.00' }));
    const cn = await fetchMoonshotBalance('k', { fetchImpl: cnFetch, providerId: 'moonshotai-cn' });
    assert.equal(cnFetch.calls[0].url, 'https://api.moonshot.cn/v1/users/me/balance');
    assert.deepEqual(cn.items, [{ type: 'balance', symbol: '¥', total: 18.67, granted: 1 }]);

    const globalFetch = stubFetch(() => jsonResponse({ available_balance: 4.2, voucher_balance: 0 }));
    const global = await fetchMoonshotBalance('k', { fetchImpl: globalFetch, providerId: 'custom', baseUrl: 'https://api.moonshot.ai/v1' });
    assert.equal(globalFetch.calls[0].url, 'https://api.moonshot.ai/v1/users/me/balance');
    assert.deepEqual(global.items, [{ type: 'balance', symbol: '$', total: 4.2, granted: 0 }]);
  });

  it('computes OpenRouter spendable credits as credits minus usage', async () => {
    const fetchImpl = stubFetch(() => jsonResponse({ data: { total_credits: 10, total_usage: 3.5 } }));
    const snapshot = await fetchOpenRouterCredits('k', { fetchImpl });
    assert.deepEqual(snapshot.items, [{ type: 'balance', symbol: '$', total: 6.5, granted: 0 }]);
  });
});

describe('MiniMax Token Plan', () => {
  it('reads the general coding lane and supports remaining-percent fallback', async () => {
    const fetchImpl = stubFetch(() => jsonResponse({
      base_resp: { status_code: 0 },
      data: {
        current_subscribe_title: 'Token Plan Plus',
        model_remains: [
          { model_name: 'video', current_interval_used_percent: '99' },
          {
            model_name: 'general', current_interval_used_percent: '30', end_time: 5000,
            current_weekly_remaining_percent: '89', weekly_end_time: 9000,
          },
        ],
      },
    }));
    const snapshot = await fetchMiniMaxQuota('k', { fetchImpl, providerId: 'minimax-cn', now: () => 10 });
    assert.equal(fetchImpl.calls[0].url, 'https://api.minimaxi.com/v1/token_plan/remains');
    assert.equal(snapshot.planLevel, 'Token Plan Plus');
    assert.deepEqual(snapshot.items.map((item) => [item.label, item.usedPercent, item.resetAt]), [
      ['5h', 30, 5000],
      ['7d', 11, 9000],
    ]);
  });

  it('surfaces a non-zero business status inside HTTP 200', async () => {
    const fetchImpl = stubFetch(() => jsonResponse({ base_resp: { status_code: 1004, status_msg: 'invalid key' } }));
    await assert.rejects(() => fetchMiniMaxQuota('k', { fetchImpl }), /MiniMax API error 1004: invalid key/);
  });
});

describe('OAuth subscription providers', () => {
  it('retries Anthropic without cedar_ember after a 400', async () => {
    const fetchImpl = stubFetch((url) => {
      if (url.includes('cedar_ember=1')) return jsonResponse({ error: 'bad query' }, 400);
      return jsonResponse({
        five_hour: { utilization: 41, resets_at: '2026-12-18T05:00:00Z' },
        seven_day: { utilization: 70.6, resets_at: '2026-12-24T00:00:00Z' },
      });
    });
    const snapshot = await fetchAnthropicUsage('oauth-token', { fetchImpl, now: () => 1000 });
    assert.equal(fetchImpl.calls.length, 2);
    assert.equal(fetchImpl.calls[0].init.headers['anthropic-beta'], 'oauth-2025-04-20');
    assert.deepEqual(snapshot.items.map((item) => [item.label, item.usedPercent]), [['5h', 41], ['7d', 71]]);
    assert.equal(snapshot.items[0].resetAt, Date.parse('2026-12-18T05:00:00Z'));
  });

  it('maps Codex session/weekly windows, plan, account header, and positive credits', async () => {
    const fetchImpl = stubFetch(() => jsonResponse({
      plan_type: 'plus',
      rate_limit: {
        primary_window: { used_percent: 25, reset_at: 1_800_000_000, limit_window_seconds: 18_000 },
        secondary_window: { used_percent: 61, reset_at: 1_800_500_000, limit_window_seconds: 604_800 },
      },
      credits: { balance: '3.40' },
    }));
    const snapshot = await fetchCodexUsage('oauth-token', { fetchImpl, accountId: 'acct-42', now: () => 500 });
    assert.equal(fetchImpl.calls[0].init.headers['ChatGPT-Account-Id'], 'acct-42');
    assert.equal(snapshot.planLevel, 'plus');
    assert.deepEqual(snapshot.items.map((item) => item.type === 'window' ? [item.label, item.usedPercent, item.resetAt] : item), [
      ['5h', 25, 1_800_000_000_000],
      ['7d', 61, 1_800_500_000_000],
      { type: 'balance', symbol: '$', total: 3.4, granted: 0, label: 'credits' },
    ]);
  });
});

describe('Kimi Coding', () => {
  it('keeps 5h, the monthly pool, the tier and booster while ignoring retired weekly fields', async () => {
    const fetchImpl = stubFetch((url) => {
      if (url.endsWith('/me')) return jsonResponse({ user_level_name: 'Allegretto' });
      return jsonResponse({
        // Legacy weekly request count: no longer a quota or a tier source.
        usage: { limit: '1024', used: '409', resetTime: '2026-12-24T00:00:00Z' },
        limits: [
          { window: { duration: 5, timeUnit: 'TIME_UNIT_HOUR' }, detail: { limit: '100', used: '30', resetTime: '2026-12-18T08:00:00Z' } },
        ],
        usages: {
          // Kimi still returns the retired weekly pool, now reading zero; the 5h ratio repeats the richer counts.
          limit_5h: { used_ratio: 0.99, reset_time: '2026-12-18T08:00:00Z' },
          limit_7d: { used_ratio: 0, reset_time: '2026-12-24T00:00:00Z' },
          limit_month_total: { used_ratio: 0.05, reset_time: '2027-01-01T00:00:00Z' },
        },
        booster_wallet: {
          balance: { type: 'BOOSTER', amount: '2000000000', amountLeft: '500000000' },
          monthlyChargeLimit: { currency: 'CNY' },
        },
      });
    });
    const snapshot = await fetchKimiQuota('k', { fetchImpl, now: () => 42 });
    assert.equal(snapshot.planLevel, 'Allegretto');
    assert.deepEqual(snapshot.items.map((item) => item.type === 'window' ? [item.label, item.usedPercent] : item), [
      ['5h', 30],
      ['30d', 5],
      { type: 'balance', symbol: '¥', total: 5, granted: 0, toppedUp: 20, label: 'booster' },
    ]);
    assert.equal(snapshot.items[0].resetAt, Date.parse('2026-12-18T08:00:00Z'));
    assert.equal(snapshot.items[1].resetAt, Date.parse('2027-01-01T00:00:00Z'));
  });

  it('ignores the retired weekly ratio pool whatever ratio it reports', async () => {
    const fetchImpl = stubFetch((url) => {
      if (url.endsWith('/me')) return jsonResponse({});
      return jsonResponse({
        usages: {
          limit_5h: { used_ratio: 0.12, reset_time: '2026-12-18T08:00:00Z' },
          // A stale non-zero weekly ratio must not resurface as a 7d window either.
          limit_7d: { used_ratio: 0.98, reset_time: '2026-12-24T00:00:00Z' },
          limit_month_total: { used_ratio: 0.4, reset_time: '2027-01-01T00:00:00Z' },
        },
      });
    });
    const snapshot = await fetchKimiQuota('k', { fetchImpl, now: () => 42 });
    assert.deepEqual(snapshot.items, [
      {
        type: 'window', resource: 'tokens', label: '5h', usedPercent: 12,
        resetAt: Date.parse('2026-12-18T08:00:00Z'), durationMs: 5 * 3_600_000,
      },
      {
        type: 'window', resource: 'tokens', label: '30d', usedPercent: 40,
        resetAt: Date.parse('2027-01-01T00:00:00Z'), durationMs: 30 * 24 * 3_600_000,
      },
    ]);
  });

  it('uses a custom Kimi base URL only for Kimi usage paths', async () => {
    const fetchImpl = stubFetch((url) => {
      if (url.endsWith('/me')) return jsonResponse({});
      return jsonResponse({
        usage: { limit: '1024', used: '409' },
        limits: [{ window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }, detail: { limit: '100', used: '25' } }],
      });
    });
    const snapshot = await fetchKimiQuota('k', { fetchImpl, baseUrl: 'https://api.kimi.ai/coding/v1/' });
    assert.deepEqual(fetchImpl.calls.map((call) => call.url).sort(), [
      'https://api.kimi.ai/coding/v1/me',
      'https://api.kimi.ai/coding/v1/usages',
    ]);
    assert.equal(snapshot.planLevel, undefined, 'the retired weekly count no longer stands in for /me');
    assert.deepEqual(snapshot.items.map((item) => [item.label, item.usedPercent, item.durationMs]), [['5h', 25, 18_000_000]]);
  });

  it('leaves the tier unset when /me fails or is unnamed while keeping the usage windows', async () => {
    const usages = { limits: [{ window: { duration: 300 }, detail: { limit: '100', used: '10' } }] };
    for (const me of [jsonResponse({}, 500), jsonResponse({ user_level_name: '' })]) {
      const fetchImpl = stubFetch((url) => (url.endsWith('/me') ? me : jsonResponse(usages)));
      const snapshot = await fetchKimiQuota('k', { fetchImpl, now: () => 1 });
      assert.equal(snapshot.planLevel, undefined);
      assert.deepEqual(snapshot.items.map((item) => [item.label, item.usedPercent]), [['5h', 10]]);
    }
  });

  it('reports no usage windows when only retired weekly fields are present', async () => {
    const fetchImpl = stubFetch((url) => {
      if (url.endsWith('/me')) return jsonResponse({});
      return jsonResponse({
        usage: { limit: '1024', used: '409' },
        usages: { limit_7d: { used_ratio: 0, reset_time: '2026-12-24T00:00:00Z' } },
      });
    });
    await assert.rejects(() => fetchKimiQuota('k', { fetchImpl, now: () => 1 }), /no usage windows/);
  });
});

describe('provider detection', () => {
  it('maps known ids before custom base URLs', () => {
    assert.equal(detectProvider('opencode-go')?.kind, 'opencode-go');
    assert.equal(detectProvider('kimi-coding', 'https://bigmodel.cn/api/coding/paas/v4')?.kind, 'kimi');
    assert.equal(detectProvider('custom', 'https://api.deepseek.com/v1')?.kind, 'deepseek');
    assert.equal(detectProvider('custom', 'https://api.z.ai/api/coding/paas/v4')?.kind, 'zai');
  });

  it('leaves pay-as-you-go OpenCode and lookalike hosts out', () => {
    assert.equal(detectProvider('opencode', 'https://opencode.ai/zen/v1'), undefined);
    assert.equal(detectProvider('custom', 'https://opencode.ai/inference/google/v1beta'), undefined);
    assert.equal(detectProvider('custom', 'https://opencode.company.com/v1'), undefined);
    assert.equal(detectProvider('custom', 'https://api.z.ai.evil.example/coding'), undefined);
  });
});
