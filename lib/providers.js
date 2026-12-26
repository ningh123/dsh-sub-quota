/**
 * Quota providers. Each entry owns detection, display metadata and the fetch
 * for one billing surface. The module has no Cordis dependency so every
 * fetcher can run under node --test with an injected fetch and clock.
 */

import { clampPercent, fetchJson, hostMatchesApex, urlParts } from './http.js';

// ---------------------------------------------------------------------------
// OpenCode Go — a 5h window that starts at the first request (the API names
// it "rolling"), a calendar week that resets Monday 00:00 UTC, and a monthly
// window on the billing cycle, carried here as a flat 30 days.
// ---------------------------------------------------------------------------

const OPENCODE_USAGE_URL = 'https://opencode.ai/zen/go/v1/usage';
const OPENCODE_WINDOW_SOURCES = [
  { keys: ['rollingUsage', 'rolling', 'rolling_usage', 'rollingWindow', 'rolling_window'], label: '5h', durationMs: 5 * 3_600_000 },
  { keys: ['weeklyUsage', 'weekly', 'weekly_usage', 'weeklyWindow', 'weekly_window'], label: '7d', durationMs: 7 * 24 * 3_600_000 },
  { keys: ['monthlyUsage', 'monthly', 'monthly_usage', 'monthlyWindow', 'monthly_window'], label: '30d', durationMs: 30 * 24 * 3_600_000 },
];

function openCodeWindow(body, keys) {
  for (const scope of [body?.usage, body]) {
    for (const key of keys) {
      const raw = scope?.[key];
      if (typeof raw === 'object' && raw !== null) return raw;
    }
  }
  return undefined;
}

/**
 * The usage endpoint may report resets as seconds-from-now fields
 * (resetInSec / reset_in_sec) or as absolute timestamps (resetsAt). Accept
 * both, plus epoch seconds/milliseconds when a numeric absolute time appears.
 */
function openCodeResetAt(source, now) {
  const relative = source.resetInSec ?? source.reset_in_sec ?? source.resetsInSec ?? source.resets_in_sec;
  if (relative !== undefined && relative !== null && relative !== '') {
    const seconds = Number(relative);
    if (Number.isFinite(seconds) && seconds >= 0) return now + seconds * 1000;
  }
  const absolute = source.resetsAt ?? source.resetAt ?? source.reset_at ?? source.resetTime ?? source.reset_time;
  if (typeof absolute === 'string' && absolute.trim() !== '') {
    const parsed = Date.parse(absolute);
    if (Number.isFinite(parsed)) return parsed;
    const numeric = Number(absolute);
    if (Number.isFinite(numeric) && numeric >= 0) return numeric > 1e12 ? numeric : numeric * 1000;
  } else if (typeof absolute === 'number' && Number.isFinite(absolute) && absolute >= 0) {
    return absolute > 1e12 ? absolute : absolute * 1000;
  }
  return undefined;
}

export async function fetchOpenCodeUsage(apiKey, opts = {}) {
  const body = await fetchJson(OPENCODE_USAGE_URL, apiKey, opts, { Accept: 'application/json' });
  const now = (opts.now ?? Date.now)();
  const windows = [];
  for (const { keys, label, durationMs } of OPENCODE_WINDOW_SOURCES) {
    const source = openCodeWindow(body, keys);
    if (source === undefined) continue;
    const percent = Number(source.usagePercent ?? source.usedPercent ?? source.percent ?? source.usage_percent);
    if (!Number.isFinite(percent) || percent < 0) continue;
    windows.push({
      type: 'window',
      resource: 'tokens',
      label,
      usedPercent: clampPercent(percent),
      resetAt: openCodeResetAt(source, now),
      durationMs,
    });
  }
  if (windows.length === 0) throw new Error('OpenCode usage response had no usage windows');
  return { kind: 'opencode-go', fetchedAt: now, items: windows };
}

// ---------------------------------------------------------------------------
// Z.AI / GLM coding plans — usage windows and MCP tool-call quota. Legacy
// plans report their 5h / 7d windows as TOKENS_LIMIT entries; V3 plans report
// the same windows as CREDIT_LIMIT entries with the same unit, percentage and
// nextResetTime fields. Both kinds become token windows.
// ---------------------------------------------------------------------------

const ZAI_QUOTA_URL = 'https://bigmodel.cn/api/monitor/usage/quota/limit';
const ZAI_WINDOW_LABELS = { 3: '5h', 6: '7d' };
const ZAI_WINDOW_DURATIONS = { 3: 5 * 3_600_000, 6: 7 * 24 * 3_600_000 };
const ZAI_PROVIDER_IDS = new Set([
  'zai-coding-cn', 'zai-coding', 'zai', 'glm-coding', 'glm-coding-cn', 'bigmodel', 'bigmodel-coding', 'bigmodel-cn',
]);

export async function fetchZaiQuota(apiKey, opts = {}) {
  const body = await fetchJson(ZAI_QUOTA_URL, apiKey, opts);
  const limits = Array.isArray(body?.data?.limits) ? body.data.limits : [];
  const planLevel = typeof body?.data?.level === 'string' ? body.data.level : undefined;
  const toWindow = (limit, resource, label, durationMs) => ({
    type: 'window',
    resource,
    label,
    usedPercent: clampPercent(limit.percentage),
    resetAt: typeof limit.nextResetTime === 'number' && Number.isFinite(limit.nextResetTime) ? limit.nextResetTime : undefined,
    durationMs,
    tools:
      resource === 'mcp' && Array.isArray(limit.usageDetails)
        ? limit.usageDetails.flatMap((detail) =>
            typeof detail?.modelCode === 'string' && typeof detail?.usage === 'number' && Number.isFinite(detail.usage)
              ? [{ modelCode: detail.modelCode, usage: detail.usage }]
              : [],
          )
        : undefined,
  });
  const byDuration = (a, b) => (a.durationMs ?? Number.MAX_SAFE_INTEGER) - (b.durationMs ?? Number.MAX_SAFE_INTEGER);
  const tokenWindows = limits
    .filter((limit) => limit?.type === 'TOKENS_LIMIT' || limit?.type === 'CREDIT_LIMIT')
    .map((limit) =>
      toWindow(limit, 'tokens', ZAI_WINDOW_LABELS[limit.unit ?? -1] ?? `u${limit.unit ?? '?'}`, ZAI_WINDOW_DURATIONS[limit.unit ?? -1]),
    )
    .sort(byDuration);
  const mcpWindows = limits
    .filter((limit) => limit?.type === 'TIME_LIMIT')
    .map((limit) => toWindow(limit, 'mcp', 'mcp'))
    .sort(byDuration);
  return { kind: 'zai', fetchedAt: (opts.now ?? Date.now)(), items: [...tokenWindows, ...mcpWindows], planLevel };
}

// ---------------------------------------------------------------------------
// DeepSeek — prepaid balance per currency, topped-up + granted split.
// ---------------------------------------------------------------------------

const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance';
const CURRENCY_SYMBOLS = { CNY: '¥', USD: '$' };
const DEEPSEEK_PROVIDER_IDS = new Set(['deepseek', 'deepseek-cn', 'deepseek-official']);

function moneyAmount(value) {
  const n = typeof value === 'string' || typeof value === 'number' ? Number(value) : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export async function fetchDeepSeekBalance(apiKey, opts = {}) {
  const body = await fetchJson(DEEPSEEK_BALANCE_URL, apiKey, opts);
  const items = (Array.isArray(body?.balance_infos) ? body.balance_infos : [])
    .filter((info) => typeof info?.total_balance === 'string')
    .map((info) => ({
      type: 'balance',
      symbol: CURRENCY_SYMBOLS[info.currency ?? ''] ?? info.currency ?? '',
      total: moneyAmount(info.total_balance),
      granted: moneyAmount(info.granted_balance),
    }));
  if (items.length === 0) throw new Error('DeepSeek balance response had no balance_infos');
  return { kind: 'deepseek', fetchedAt: (opts.now ?? Date.now)(), items };
}

// ---------------------------------------------------------------------------
// Moonshot / Kimi Open Platform — prepaid wallet, distinct from Kimi Coding.
// ---------------------------------------------------------------------------

const MOONSHOT_BALANCE_URLS = {
  cn: 'https://api.moonshot.cn/v1/users/me/balance',
  global: 'https://api.moonshot.ai/v1/users/me/balance',
};
const MOONSHOT_SYMBOLS = { cn: '¥', global: '$' };
const MOONSHOT_PROVIDER_IDS = new Set(['moonshotai', 'moonshotai-cn', 'moonshot']);

function positiveAmount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function moonshotRegion(providerId, baseUrl) {
  if (providerId?.toLowerCase().endsWith('-cn')) return 'cn';
  const host = urlParts(baseUrl)?.host;
  return hostMatchesApex(host, ['moonshot.cn']) ? 'cn' : 'global';
}

export async function fetchMoonshotBalance(apiKey, opts = {}) {
  const region = moonshotRegion(opts.providerId, opts.baseUrl);
  const body = await fetchJson(MOONSHOT_BALANCE_URLS[region], apiKey, opts);
  const available = positiveAmount(body?.available_balance);
  if (available <= 0 && positiveAmount(body?.voucher_balance) <= 0 && positiveAmount(body?.cash_balance) <= 0) {
    throw new Error('Moonshot balance response had no balance');
  }
  return {
    kind: 'moonshot',
    fetchedAt: (opts.now ?? Date.now)(),
    items: [{ type: 'balance', symbol: MOONSHOT_SYMBOLS[region], total: available, granted: positiveAmount(body?.voucher_balance) }],
  };
}

// ---------------------------------------------------------------------------
// MiniMax Token Plan — the "general" coding lane's 5h and weekly windows.
// ---------------------------------------------------------------------------

const MINIMAX_REMAINS_URLS = {
  global: 'https://api.minimax.io/v1/token_plan/remains',
  cn: 'https://api.minimaxi.com/v1/token_plan/remains',
};
const MINIMAX_PROVIDER_IDS = new Set(['minimax', 'minimax-cn']);

function minimaxRegion(providerId, baseUrl) {
  if (providerId?.toLowerCase().endsWith('-cn')) return 'cn';
  const host = urlParts(baseUrl)?.host;
  return hostMatchesApex(host, ['minimaxi.com', 'minimax.cn']) ? 'cn' : 'global';
}

function minimaxUsedPercent(entry, prefix) {
  const used = Number(entry[`${prefix}_used_percent`]);
  if (Number.isFinite(used) && used >= 0) return clampPercent(used);
  const remaining = Number(entry[`${prefix}_remaining_percent`]);
  if (Number.isFinite(remaining) && remaining >= 0) return clampPercent(100 - remaining);
  return undefined;
}

function minimaxWindow(entry, prefix, label, durationMs, resetKey) {
  const usedPercent = minimaxUsedPercent(entry, prefix);
  if (usedPercent === undefined) return undefined;
  const resetAt = entry[resetKey];
  return {
    type: 'window',
    resource: 'tokens',
    label,
    usedPercent,
    resetAt: typeof resetAt === 'number' && Number.isFinite(resetAt) ? resetAt : undefined,
    durationMs,
  };
}

export async function fetchMiniMaxQuota(apiKey, opts = {}) {
  const url = MINIMAX_REMAINS_URLS[minimaxRegion(opts.providerId, opts.baseUrl)];
  const body = await fetchJson(url, apiKey, opts);
  const status = body?.base_resp?.status_code;
  if (typeof status === 'number' && status !== 0) {
    const reason = typeof body?.base_resp?.status_msg === 'string' ? `: ${body.base_resp.status_msg}` : '';
    throw new Error(`MiniMax API error ${status}${reason}`);
  }
  const data = body?.data;
  const lanes = Array.isArray(data?.model_remains) ? data.model_remains : [];
  const lane = lanes.find((candidate) => candidate?.model_name?.toLowerCase() === 'general');
  const windows = lane
    ? [
        minimaxWindow(lane, 'current_interval', '5h', 5 * 3_600_000, 'end_time'),
        minimaxWindow(lane, 'current_weekly', '7d', 7 * 24 * 3_600_000, 'weekly_end_time'),
      ].filter((window) => window !== undefined)
    : [];
  if (windows.length === 0) throw new Error('MiniMax remains response had no usage windows');
  return {
    kind: 'minimax',
    fetchedAt: (opts.now ?? Date.now)(),
    items: windows,
    planLevel: typeof data?.current_subscribe_title === 'string' ? data.current_subscribe_title : undefined,
  };
}

// ---------------------------------------------------------------------------
// Anthropic Claude Pro / Max — OAuth-only usage endpoint.
// ---------------------------------------------------------------------------

const ANTHROPIC_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const ANTHROPIC_BETA = 'oauth-2025-04-20';
const ANTHROPIC_PROVIDER_IDS = new Set(['anthropic', 'claude']);

function anthropicWindow(window, label, durationMs) {
  if (!window) return undefined;
  const utilization = Number(window.utilization);
  if (!Number.isFinite(utilization) || utilization < 0) return undefined;
  const resetMs = typeof window.resets_at === 'string' ? Date.parse(window.resets_at) : Number.NaN;
  return {
    type: 'window',
    resource: 'tokens',
    label,
    usedPercent: clampPercent(utilization),
    resetAt: Number.isFinite(resetMs) ? resetMs : undefined,
    durationMs,
  };
}

export async function fetchAnthropicUsage(accessToken, opts = {}) {
  const headers = { Accept: 'application/json', 'anthropic-beta': ANTHROPIC_BETA };
  let body;
  try {
    body = await fetchJson(`${ANTHROPIC_USAGE_URL}?cedar_ember=1`, accessToken, opts, headers);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/^HTTP (400|403) /.test(message)) throw error;
    body = await fetchJson(ANTHROPIC_USAGE_URL, accessToken, opts, headers);
  }
  const windows = [
    anthropicWindow(body?.five_hour, '5h', 5 * 3_600_000),
    anthropicWindow(body?.seven_day, '7d', 7 * 24 * 3_600_000),
  ].filter((window) => window !== undefined);
  if (windows.length === 0) throw new Error('Anthropic usage response had no usage windows');
  return { kind: 'anthropic', fetchedAt: (opts.now ?? Date.now)(), items: windows };
}

// ---------------------------------------------------------------------------
// OpenAI Codex — OAuth-only session / weekly windows and optional credits.
// ---------------------------------------------------------------------------

const CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';
const CODEX_PROVIDER_IDS = new Set(['openai-codex', 'codex']);

function codexWindowLabel(limitWindowSeconds) {
  if (limitWindowSeconds === undefined) return undefined;
  const minutes = Math.round(limitWindowSeconds / 60);
  if (minutes < 60) return `${minutes}m`;
  if (minutes % 1440 === 0) return `${Math.round(minutes / 1440)}d`;
  return `${Math.round(minutes / 60)}h`;
}

function codexWindow(window) {
  if (!window) return undefined;
  const used = Number(window.used_percent);
  if (!Number.isFinite(used) || used < 0) return undefined;
  const durationMs =
    typeof window.limit_window_seconds === 'number' && Number.isFinite(window.limit_window_seconds) && window.limit_window_seconds > 0
      ? window.limit_window_seconds * 1000
      : undefined;
  const label = durationMs !== undefined ? codexWindowLabel(window.limit_window_seconds) : undefined;
  if (label === undefined) return undefined;
  return {
    type: 'window',
    resource: 'tokens',
    label,
    usedPercent: clampPercent(used),
    resetAt: typeof window.reset_at === 'number' && Number.isFinite(window.reset_at) ? window.reset_at * 1000 : undefined,
    durationMs,
  };
}

function codexCredits(body) {
  const balance = Number(body?.credits?.balance);
  if (!Number.isFinite(balance) || balance <= 0) return undefined;
  return { type: 'balance', symbol: '$', total: balance, granted: 0, label: 'credits' };
}

export async function fetchCodexUsage(accessToken, opts = {}) {
  const headers = { Accept: 'application/json' };
  if (opts.accountId) headers['ChatGPT-Account-Id'] = opts.accountId;
  const body = await fetchJson(CODEX_USAGE_URL, accessToken, opts, headers);
  const windows = [codexWindow(body?.rate_limit?.primary_window), codexWindow(body?.rate_limit?.secondary_window)].filter(
    (window) => window !== undefined,
  );
  if (windows.length === 0) throw new Error('Codex usage response had no usage windows');
  const credits = codexCredits(body);
  return {
    kind: 'codex',
    fetchedAt: (opts.now ?? Date.now)(),
    items: credits ? [...windows, credits] : windows,
    planLevel: typeof body?.plan_type === 'string' ? body.plan_type : undefined,
  };
}

// ---------------------------------------------------------------------------
// OpenRouter — purchased credits minus usage.
// ---------------------------------------------------------------------------

const OPENROUTER_CREDITS_URL = 'https://openrouter.ai/api/v1/credits';
const OPENROUTER_PROVIDER_IDS = new Set(['openrouter']);

export async function fetchOpenRouterCredits(apiKey, opts = {}) {
  const body = await fetchJson(OPENROUTER_CREDITS_URL, apiKey, opts);
  const credits = moneyAmount(body?.data?.total_credits);
  const usage = moneyAmount(body?.data?.total_usage);
  if (credits <= 0 && usage <= 0) throw new Error('OpenRouter credits response had no credit data');
  return {
    kind: 'openrouter',
    fetchedAt: (opts.now ?? Date.now)(),
    items: [{ type: 'balance', symbol: '$', total: Math.max(0, credits - usage), granted: 0 }],
  };
}

// ---------------------------------------------------------------------------
// Kimi Coding — the rolling 5h window (count pool or ratio pool), the 30d
// monthly pool on plans that report one, membership tier and booster wallet.
// Kimi removed the weekly quota limit from its coding plans; the retired
// limit_7d ratio pool and top-level `usage` count are ignored whatever they
// report, and the membership tier comes from /me alone.
// ---------------------------------------------------------------------------

const KIMI_USAGE_URL = 'https://api.kimi.com/coding/v1/usages';
const KIMI_ME_URL = 'https://api.kimi.com/coding/v1/me';
const KIMI_PROVIDER_IDS = new Set(['kimi-coding', 'kimi']);
const KIMI_RATIO_POOLS = [
  { key: 'limit_5h', minutes: 300 },
  { key: 'limit_month_total', minutes: 43_200 },
];

function kimiUrl(baseUrl, suffix, fallback) {
  if (!baseUrl) return fallback;
  try {
    const url = new URL(baseUrl);
    url.search = '';
    url.hash = '';
    url.pathname = `${url.pathname.replace(/\/+$/, '')}${suffix}`;
    return url.toString();
  } catch {
    throw new Error('Kimi quota fetch failed: invalid baseUrl');
  }
}

function kimiPercent(pool) {
  const limit = Number(pool.limit);
  if (!Number.isFinite(limit) || limit <= 0) return 0;
  const used = pool.used !== undefined ? Number(pool.used) : limit - Number(pool.remaining);
  if (!Number.isFinite(used) || used < 0) return 0;
  return clampPercent((used / limit) * 100);
}

function kimiResetMs(pool) {
  if (typeof pool.resetTime !== 'string') return undefined;
  const ms = Date.parse(pool.resetTime);
  return Number.isFinite(ms) ? ms : undefined;
}

function kimiDurationMinutes(window) {
  const duration = window?.duration;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return undefined;
  const unit = (window?.timeUnit ?? 'TIME_UNIT_MINUTE').toUpperCase();
  if (unit.endsWith('MINUTE')) return duration;
  if (unit.endsWith('HOUR')) return duration * 60;
  if (unit.endsWith('DAY')) return duration * 1440;
  return undefined;
}

function kimiWindowLabel(minutes) {
  return minutes >= 1440 ? `${Math.round(minutes / 1440)}d` : `${Math.round(minutes / 60)}h`;
}

function kimiRatioWindow(pool, minutes) {
  if (!pool) return undefined;
  const ratio = Number(pool.used_ratio);
  if (!Number.isFinite(ratio) || ratio < 0) return undefined;
  const resetMs = typeof pool.reset_time === 'string' ? Date.parse(pool.reset_time) : Number.NaN;
  return {
    type: 'window',
    resource: 'tokens',
    label: kimiWindowLabel(minutes),
    usedPercent: clampPercent(ratio * 100),
    resetAt: Number.isFinite(resetMs) ? resetMs : undefined,
    durationMs: minutes * 60_000,
  };
}

function kimiPlanLevel(body) {
  const name = typeof body === 'object' && body !== null ? body.user_level_name : undefined;
  return typeof name === 'string' && name.trim() !== '' ? name : undefined;
}

function kimiBoosterCents(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n / 1_000_000) : undefined;
}

function kimiBoosterBalance(wallet) {
  const balance = wallet?.balance;
  if (balance?.type !== 'BOOSTER') return undefined;
  const toppedUpCents = kimiBoosterCents(balance.amount);
  if (toppedUpCents === undefined) return undefined;
  const currency = wallet?.monthlyChargeLimit?.currency ?? wallet?.monthlyUsed?.currency;
  const symbol = currency === 'USD' ? '$' : currency === 'CNY' || currency === undefined ? '¥' : currency;
  return {
    type: 'balance',
    symbol,
    total: (kimiBoosterCents(balance.amountLeft) ?? 0) / 100,
    granted: 0,
    toppedUp: toppedUpCents / 100,
    label: 'booster',
  };
}

export async function fetchKimiQuota(apiKey, opts = {}) {
  const url = kimiUrl(opts.baseUrl, '/usages', KIMI_USAGE_URL);
  const meBody = fetchJson(kimiUrl(opts.baseUrl, '/me', KIMI_ME_URL), apiKey, opts)
    .then(kimiPlanLevel)
    .catch(() => undefined);
  const body = await fetchJson(url, apiKey, opts);
  const toWindow = (pool, label, durationMs) => ({
    type: 'window',
    resource: 'tokens',
    label,
    usedPercent: kimiPercent(pool),
    resetAt: kimiResetMs(pool),
    durationMs,
  });
  const windows = [];
  for (const entry of Array.isArray(body?.limits) ? body.limits : []) {
    const minutes = kimiDurationMinutes(entry?.window);
    if (minutes === undefined || !entry?.detail) continue;
    windows.push(toWindow(entry.detail, kimiWindowLabel(minutes), minutes * 60_000));
  }
  for (const { key, minutes } of KIMI_RATIO_POOLS) {
    if (windows.some((window) => window.durationMs === minutes * 60_000)) continue;
    const window = kimiRatioWindow(body?.usages?.[key], minutes);
    if (window) windows.push(window);
  }
  if (windows.length === 0) throw new Error('Kimi usage response had no usage windows');
  windows.sort((a, b) => (a.durationMs ?? Number.MAX_SAFE_INTEGER) - (b.durationMs ?? Number.MAX_SAFE_INTEGER));
  const booster = kimiBoosterBalance(body?.booster_wallet);
  return {
    kind: 'kimi',
    fetchedAt: (opts.now ?? Date.now)(),
    items: booster ? [...windows, booster] : windows,
    planLevel: await meBody,
  };
}

// ---------------------------------------------------------------------------
// Detection registry. Ids are checked before base URLs so a known route is
// never claimed by another provider's URL match. Base URLs require both the
// right apex host and, where relevant, the billing path.
// ---------------------------------------------------------------------------

export const PROVIDERS = [
  {
    kind: 'zai',
    planLabel: 'coding plan',
    matches(providerId, baseUrl) {
      if (providerId && ZAI_PROVIDER_IDS.has(providerId.toLowerCase())) return true;
      const parts = urlParts(baseUrl);
      if (!parts) return false;
      return hostMatchesApex(parts.host, ['bigmodel.cn']) || (hostMatchesApex(parts.host, ['z.ai']) && parts.path.includes('coding'));
    },
    fetchQuota: fetchZaiQuota,
  },
  {
    kind: 'kimi',
    planLabel: 'coding plan',
    matches(providerId, baseUrl) {
      if (providerId && KIMI_PROVIDER_IDS.has(providerId.toLowerCase())) return true;
      const parts = urlParts(baseUrl);
      if (!parts) return false;
      return hostMatchesApex(parts.host, ['kimi.com', 'kimi.ai']) && parts.path.includes('coding');
    },
    fetchQuota: fetchKimiQuota,
  },
  {
    kind: 'deepseek',
    planLabel: 'pay as you go',
    matches(providerId, baseUrl) {
      if (providerId && DEEPSEEK_PROVIDER_IDS.has(providerId.toLowerCase())) return true;
      return hostMatchesApex(urlParts(baseUrl)?.host, ['deepseek.com']);
    },
    fetchQuota: fetchDeepSeekBalance,
  },
  {
    kind: 'moonshot',
    planLabel: 'pay as you go',
    matches(providerId, baseUrl) {
      if (providerId && MOONSHOT_PROVIDER_IDS.has(providerId.toLowerCase())) return true;
      return hostMatchesApex(urlParts(baseUrl)?.host, ['moonshot.cn', 'moonshot.ai']);
    },
    fetchQuota: fetchMoonshotBalance,
  },
  {
    kind: 'minimax',
    planLabel: 'coding plan',
    matches(providerId, baseUrl) {
      if (providerId && MINIMAX_PROVIDER_IDS.has(providerId.toLowerCase())) return true;
      return hostMatchesApex(urlParts(baseUrl)?.host, ['minimax.io', 'minimaxi.com', 'minimax.cn']);
    },
    fetchQuota: fetchMiniMaxQuota,
  },
  {
    kind: 'anthropic',
    planLabel: 'coding plan',
    requiresOAuthToken: true,
    matches(providerId, baseUrl) {
      if (providerId && ANTHROPIC_PROVIDER_IDS.has(providerId.toLowerCase())) return true;
      return hostMatchesApex(urlParts(baseUrl)?.host, ['anthropic.com']);
    },
    fetchQuota: fetchAnthropicUsage,
  },
  {
    kind: 'codex',
    planLabel: 'coding plan',
    requiresOAuthToken: true,
    matches(providerId, baseUrl) {
      if (providerId && CODEX_PROVIDER_IDS.has(providerId.toLowerCase())) return true;
      const parts = urlParts(baseUrl);
      return parts !== undefined && hostMatchesApex(parts.host, ['chatgpt.com']) && parts.path.includes('codex');
    },
    fetchQuota: fetchCodexUsage,
  },
  {
    kind: 'opencode-go',
    planLabel: 'coding plan',
    matches(providerId, baseUrl) {
      if (providerId && providerId.toLowerCase() === 'opencode-go') return true;
      const parts = urlParts(baseUrl);
      if (!parts) return false;
      return hostMatchesApex(parts.host, ['opencode.ai']) && parts.path.split('/').includes('go');
    },
    fetchQuota: fetchOpenCodeUsage,
  },
  {
    kind: 'openrouter',
    planLabel: 'pay as you go',
    matches(providerId, baseUrl) {
      if (providerId && OPENROUTER_PROVIDER_IDS.has(providerId.toLowerCase())) return true;
      return hostMatchesApex(urlParts(baseUrl)?.host, ['openrouter.ai']);
    },
    fetchQuota: fetchOpenRouterCredits,
  },
];

export const PROVIDER_KINDS = PROVIDERS.map((provider) => provider.kind);

/** The provider for one route id or base URL, id first. */
export function detectProvider(providerId, baseUrl) {
  return (
    PROVIDERS.find((provider) => provider.matches(providerId, undefined)) ??
    PROVIDERS.find((provider) => provider.matches(undefined, baseUrl))
  );
}

/** Label fallback for a route that did not configure displayName. */
export const PROVIDER_NAMES = {
  zai: 'Z.AI',
  kimi: 'Kimi',
  deepseek: 'DeepSeek',
  moonshot: 'Moonshot',
  minimax: 'MiniMax',
  anthropic: 'Anthropic',
  codex: 'OpenAI Codex',
  'opencode-go': 'OpenCode Go',
  openrouter: 'OpenRouter',
};
