/**
 * dsh-sub-quota browser half.
 *
 * Adds one compact, interactive reading below the composer: in the composer
 * dock for an existing conversation, and below the centered input in a blank
 * new Session. It prioritises the provider selected by the current Session.
 * Clicking opens a portaled panel with per-window quota, reset durations,
 * stale/error states, a rate-gated refresh action, and a persisted
 * Used / Remaining preference. Copy is registered with the Client locale
 * service.
 */
window.__ModuleLoader__.load({
  id: 'dsh-sub-quota',
  factory(require) {
    const React = require('react');
    const { createPortal } = require('react-dom');
    const h = React.createElement;
    const { useCallback, useEffect, useLayoutEffect, useRef, useState } = React;

    const NS = 'dsh-sub-quota';
    const STATE_URL = '/dsh-sub-quota/state';
    const REFRESH_URL = '/dsh-sub-quota/refresh';
    const USAGE_ALERT_PERCENT = 80;
    const RESET_ALERT_MS = 30 * 60_000;
    const POLL_MS = 10_000;
    const BUSY_POLL_MS = 1_000;
    const PREF_KEY = 'dsh-sub-quota.preferences.v1';
    const DEFAULT_PREFERENCES = Object.freeze({ metric: 'used' });

    const EN = {
      'panel.title': 'Quota & balance',
      'panel.active': 'Active',
      'panel.refresh': 'Refresh',
      'panel.refreshing': 'Refreshing…',
      'panel.close': 'Close quota panel',
      'panel.updated': 'Updated {time}',
      'panel.checking': 'Checking usage…',
      'panel.noSnapshot': 'No usage data yet',
      'panel.unavailable': 'Unavailable',
      'panel.stale': 'Numbers may be out of date',
      'panel.retry': 'can retry in {time}',
      'panel.percentUsed': '{percent}% used',
      'panel.percentRemaining': '{percent}% left',
      'panel.granted': '+ {amount} granted',
      'panel.credits': '{amount} credits',
      'panel.booster': '{label} {remaining}/{toppedUp}',
      'panel.hint': 'Kept fresh while this page is visible (about every 5 minutes). Manual refresh is limited to once a minute per provider.',
      'panel.limited': 'Refresh is limited to once a minute per provider — try again shortly.',
      'settings.percentages': 'Show percentages',
      'settings.used': 'Used',
      'settings.remaining': 'Remaining',
      'trigger.label': 'Open quota details',
      'trigger.checking': 'Checking…',
      'trigger.unavailable': 'Unavailable',
      'trigger.noData': 'No usage data',
      'error.network': 'Can’t reach the quota service.',
      'error.unauthorized': 'Quota access was refused. Reload the page and try again.',
      'error.http': 'Quota service returned HTTP {status}.',
      'error.server': '{message}',
      'error.unknown': 'Couldn’t load quota.',
      'providerError.auth': 'Credential was rejected (HTTP {status}).',
      'providerError.timeout': 'Request timed out.',
      'providerError.network': 'Network request failed.',
      'providerError.rateLimited': 'Rate limited — try again later.',
      'providerError.signedOut': 'DeepSeek account is signed out.',
      'providerError.balanceFailed': 'Couldn’t read the DeepSeek account balance.',
      'providerError.invalidJson': 'The provider returned an unreadable response.',
      'providerError.noData': 'The provider returned no usage data.',
      'providerError.invalidBaseUrl': 'The Kimi base URL is invalid.',
      'state.staleSuffix': ' (stale)',
      'state.activeSuffix': ' (active)',
      'plan.coding': 'Coding plan',
      'plan.payg': 'Pay as you go',
      'plan.balance': 'Account balance',
      'unit.used': 'used {percent}%',
      'unit.remaining': '{percent}% remaining',
      'title.windowUsed': '{label} {percent}% used',
      'title.windowRemaining': '{label} {percent}% remaining',
      'balance.remaining': '{amount} left',
      'balance.total': '{amount}',
    };

    const ZH = {
      'panel.title': '额度与余额',
      'panel.active': '当前使用',
      'panel.refresh': '刷新',
      'panel.refreshing': '刷新中…',
      'panel.close': '关闭额度面板',
      'panel.updated': '更新于 {time}',
      'panel.checking': '正在查询用量…',
      'panel.noSnapshot': '暂无用量数据',
      'panel.unavailable': '暂不可用',
      'panel.stale': '数据可能已过期',
      'panel.retry': '{time}后可重试',
      'panel.percentUsed': '已用 {percent}%',
      'panel.percentRemaining': '剩余 {percent}%',
      'panel.granted': '+ {amount} 赠送',
      'panel.credits': '{amount} 余额',
      'panel.booster': '{label} {remaining}/{toppedUp}',
      'panel.hint': '页面可见时约每 5 分钟自动更新；每个提供商每分钟最多手动刷新一次。',
      'panel.limited': '每个提供商每分钟最多刷新一次，请稍后再试。',
      'settings.percentages': '百分比显示',
      'settings.used': '已用',
      'settings.remaining': '剩余',
      'trigger.label': '查看额度详情',
      'trigger.checking': '查询中…',
      'trigger.unavailable': '暂不可用',
      'trigger.noData': '暂无数据',
      'error.network': '无法连接额度服务。',
      'error.unauthorized': '无法访问额度服务，请刷新页面后重试。',
      'error.http': '额度服务返回 HTTP {status}。',
      'error.server': '{message}',
      'error.unknown': '加载额度失败。',
      'providerError.auth': '凭据被拒绝（HTTP {status}）。',
      'providerError.timeout': '请求超时。',
      'providerError.network': '网络请求失败。',
      'providerError.rateLimited': '请求过于频繁，请稍后再试。',
      'providerError.signedOut': 'DeepSeek 账号已退出登录。',
      'providerError.balanceFailed': '无法读取 DeepSeek 账号余额。',
      'providerError.invalidJson': '提供商返回了无法解析的响应。',
      'providerError.noData': '提供商没有返回用量数据。',
      'providerError.invalidBaseUrl': 'Kimi 的 base URL 无效。',
      'state.staleSuffix': '（已过期）',
      'state.activeSuffix': '（当前使用）',
      'plan.coding': '编程套餐',
      'plan.payg': '按量付费',
      'plan.balance': '账户余额',
      'unit.used': '已用 {percent}%',
      'unit.remaining': '剩余 {percent}%',
      'title.windowUsed': '{label} 已用 {percent}%',
      'title.windowRemaining': '{label} 剩余 {percent}%',
      'balance.remaining': '剩余 {amount}',
      'balance.total': '{amount}',
    };

    // ---------------------------------------------------------------------
    // Pure display formatting
    // ---------------------------------------------------------------------

    function clampPercent(value) {
      return Math.min(100, Math.max(0, Number.isFinite(value) ? value : 0));
    }

    function usageTone(usedPercent) {
      if (usedPercent >= USAGE_ALERT_PERCENT) return 'error';
      if (usedPercent >= 40) return 'warn';
      return 'ok';
    }

    function isWindowAlerting(window, now) {
      if (window.usedPercent >= USAGE_ALERT_PERCENT) return true;
      return window.resetAt !== undefined && window.resetAt - now <= RESET_ALERT_MS;
    }

    /** The displayed percentage for a window under the active preference. */
    function displayPercent(usedPercent, metric) {
      const used = clampPercent(usedPercent);
      return metric === 'remaining' ? clampPercent(100 - used) : used;
    }

    const UNIT_FORMATTERS = new Map();

    /**
     * The plugin's language contract: any Chinese locale uses Chinese, and
     * every other client locale uses English. DSH's locale service already
     * falls back to English for its other built-in languages; normalising the
     * tag here keeps dates, numbers, and units aligned with that choice.
     */
    function uiLocale(locale) {
      return typeof locale === 'string' && /^zh(?:[-_]|$)/i.test(locale.trim()) ? 'zh-CN' : 'en';
    }

    function formatUnit(value, unit, locale) {
      const tag = uiLocale(locale);
      if (tag === 'zh-CN') {
        const names = { day: '天', hour: '小时', minute: '分钟', second: '秒' };
        return `${value} ${names[unit]}`;
      }
      const key = `${tag}|${unit}`;
      let formatter = UNIT_FORMATTERS.get(key);
      if (formatter === undefined) {
        try {
          formatter = new Intl.NumberFormat(tag, { style: 'unit', unit, unitDisplay: 'long' });
        } catch {
          formatter = null;
        }
        UNIT_FORMATTERS.set(key, formatter);
      }
      if (formatter) {
        try {
          return formatter.format(value);
        } catch {
          // Fall through to the English plural fallback.
        }
      }
      const names = { day: ['day', 'days'], hour: ['hour', 'hours'], minute: ['minute', 'minutes'], second: ['second', 'seconds'] };
      return `${value} ${names[unit][value === 1 ? 0 : 1]}`;
    }

    /**
     * Localized, human-readable duration, such as "1 day 22 hours" in English
     * or the equivalent Chinese units, rather than "1d22h". Days keep hour
     * precision; hours keep minute precision; a sub-minute reset counts down in
     * seconds. Zero trailing units are omitted.
     */
    function formatCountdown(remainingMs, locale) {
      if (!Number.isFinite(remainingMs) || remainingMs <= 0) return undefined;
      if (remainingMs < 60_000) {
        return formatUnit(Math.max(1, Math.ceil(remainingMs / 1000)), 'second', locale);
      }
      const totalMinutes = Math.floor(remainingMs / 60_000);
      const days = Math.floor(totalMinutes / 1440);
      const hours = Math.floor((totalMinutes % 1440) / 60);
      const minutes = totalMinutes % 60;
      if (days >= 1) {
        return hours > 0
          ? `${formatUnit(days, 'day', locale)} ${formatUnit(hours, 'hour', locale)}`
          : formatUnit(days, 'day', locale);
      }
      if (hours >= 1) {
        return minutes > 0
          ? `${formatUnit(hours, 'hour', locale)} ${formatUnit(minutes, 'minute', locale)}`
          : formatUnit(hours, 'hour', locale);
      }
      return formatUnit(Math.max(1, minutes), 'minute', locale);
    }

    function formatRetry(remainingMs, locale) {
      if (remainingMs < 60_000) return formatUnit(Math.max(1, Math.ceil(remainingMs / 1000)), 'second', locale);
      return formatCountdown(remainingMs, locale) ?? formatUnit(1, 'minute', locale);
    }

    // ---------------------------------------------------------------------
    // Browser-wide display preferences (localStorage + live cross-tab sync)
    // ---------------------------------------------------------------------

    function readPreferences() {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return { ...DEFAULT_PREFERENCES };
        const raw = window.localStorage.getItem(PREF_KEY);
        if (!raw) return { ...DEFAULT_PREFERENCES };
        const parsed = JSON.parse(raw);
        return { metric: parsed?.metric === 'remaining' ? 'remaining' : 'used' };
      } catch {
        return { ...DEFAULT_PREFERENCES };
      }
    }

    let currentPreferences = readPreferences();
    const preferenceListeners = new Set();

    function updatePreferences(patch) {
      currentPreferences = { metric: patch?.metric === 'remaining' ? 'remaining' : 'used' };
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(PREF_KEY, JSON.stringify(currentPreferences));
        }
      } catch {
        // Storage can be unavailable (private mode/quota); the in-memory choice still applies.
      }
      for (const listener of preferenceListeners) listener();
    }

    function usePreferences() {
      const [preferences, setPreferences] = useState(currentPreferences);
      useEffect(() => {
        const adopt = () => setPreferences({ ...currentPreferences });
        preferenceListeners.add(adopt);
        const onStorage = (event) => {
          if (event.key !== null && event.key !== PREF_KEY) return;
          currentPreferences = readPreferences();
          for (const listener of preferenceListeners) listener();
        };
        window.addEventListener('storage', onStorage);
        adopt();
        return () => {
          preferenceListeners.delete(adopt);
          window.removeEventListener('storage', onStorage);
        };
      }, []);
      return preferences;
    }

    function displayPlanLevel(level) {
      if (typeof level !== 'string' || level.trim() === '') return undefined;
      return level.charAt(0).toUpperCase() + level.slice(1);
    }

    function planLabelText(t, planLabel) {
      if (planLabel === 'coding plan') return t('plan.coding');
      if (planLabel === 'pay as you go') return t('plan.payg');
      if (planLabel === 'account balance') return t('plan.balance');
      return planLabel;
    }

    function balanceCompact(balance, detail) {
      const cents = (value) => Math.max(0, value).toFixed(2);
      if (balance.toppedUp !== undefined && balance.toppedUp > 0) {
        return `${balance.symbol}${cents(balance.total)}/${balance.symbol}${cents(balance.toppedUp)}`;
      }
      if (!detail || !(balance.granted >= 0.01)) return `${balance.symbol}${cents(balance.total)}`;
      return `${balance.symbol}${cents(balance.total - balance.granted)}+${balance.symbol}${cents(balance.granted)}`;
    }

    function formatUpdatedTime(timestamp, locale) {
      const tag = uiLocale(locale);
      const date = new Date(timestamp);
      const now = new Date();
      const sameDay = date.toDateString() === now.toDateString();
      try {
        if (sameDay) {
          return new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
        }
        return new Intl.DateTimeFormat(tag, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
      } catch {
        return date.toLocaleString(tag);
      }
    }

    function formatResetTime(resetAt, nowMs, locale) {
      const tag = uiLocale(locale);
      const reset = new Date(resetAt);
      const now = new Date(nowMs);
      try {
        if (reset.toDateString() === now.toDateString()) {
          return new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit', hour12: false }).format(reset);
        }
        const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        const daysAhead = Math.round((startOfDay(reset) - startOfDay(now)) / 86_400_000);
        if (daysAhead <= 6) {
          return new Intl.DateTimeFormat(tag, { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(reset);
        }
        return new Intl.DateTimeFormat(tag, { month: 'short', day: 'numeric' }).format(reset);
      } catch {
        return reset.toLocaleString(tag);
      }
    }

    function humanError(error, t) {
      if (!error) return undefined;
      if (error.kind === 'network') return t('error.network');
      if (error.kind === 'unauthorized') return t('error.unauthorized');
      if (error.kind === 'http') return t('error.http', { status: error.status });
      if (error.kind === 'server') return t('error.server', { message: error.message ?? t('error.unknown') });
      return t('error.unknown');
    }

    function humanProviderError(message, t) {
      if (typeof message !== 'string' || message === '') return t('panel.unavailable');
      const auth = /^HTTP (401|403) /.exec(message);
      if (auth) return t('providerError.auth', { status: auth[1] });
      if (/^HTTP 429 /.test(message)) return t('providerError.rateLimited');
      if (/timed out/.test(message)) return t('providerError.timeout');
      if (/^network request failed/.test(message)) return t('providerError.network');
      if (message === 'DeepSeek account is signed out') return t('providerError.signedOut');
      if (message === 'DeepSeek account balance request failed') return t('providerError.balanceFailed');
      if (message === 'invalid JSON response from quota endpoint') return t('providerError.invalidJson');
      if (message === 'Kimi quota fetch failed: invalid baseUrl') return t('providerError.invalidBaseUrl');
      if (/had no (usage windows|balance|balance_infos|credit data|wallets)|returned no (wallets|usage data)/.test(message)) return t('providerError.noData');
      return message;
    }

    function QuotaCardIcon(props) {
      return h(
        'svg',
        {
          viewBox: '0 0 20 20', width: props?.size ?? 14, height: props?.size ?? 14,
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.6,
          strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
          className: props?.className,
        },
        h('rect', { x: 2.8, y: 4.4, width: 14.4, height: 11.2, rx: 3.1 }),
        h('path', { d: 'M6.8 12V10.2' }),
        h('path', { d: 'M10 12V7.6' }),
        h('path', { d: 'M13.2 12V9' }),
      );
    }

    function RefreshIcon(props) {
      return h(
        'svg',
        {
          viewBox: '0 0 20 20', width: 13, height: 13, fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
          className: props?.className,
        },
        h('path', { d: 'M16 10a6 6 0 1 1-1.8-4.3' }),
        h('path', { d: 'M16 4v3.8h-3.8' }),
      );
    }

    function ChevronIcon(props) {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16', width: 12, height: 12, fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
          className: props?.className,
          style: { transform: props?.open ? 'rotate(180deg)' : 'none', transition: 'transform 140ms ease' },
        },
        h('path', { d: 'M4 6l4 4 4-4' }),
      );
    }

    const CSS = `
.dsq-root { display:inline-flex; min-width:0; max-width:100%; font-size:calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height:calc(20px + var(--dsh-content-font-delta-secondary, 0px)); }
.dsq-trigger { display:inline-flex; align-items:center; gap:6px; min-width:0; max-width:min(620px, 60vw); padding:1px 8px; border:0; border-radius:6px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-variant-numeric:tabular-nums; line-height:inherit; white-space:nowrap; cursor:pointer; }
.dsq-trigger:hover, .dsq-trigger[aria-expanded="true"] { background:var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); }
.dsq-trigger:focus-visible, .dsq-refresh:focus-visible, .dsq-close:focus-visible, .dsq-segBtn:focus-visible { outline:1.5px solid var(--dsw-alias-brand-primary); outline-offset:2px; }
.dsq-mark { color:var(--dsw-alias-brand-primary); flex:none; }
.dsq-chevron { flex:none; opacity:.78; }
.dsq-readings { display:inline-flex; align-items:center; min-width:0; overflow:hidden; gap:10px; }
.dsq-providerReading { display:inline-flex; align-items:center; gap:6px; min-width:0; overflow:hidden; }
.dsq-providerReading + .dsq-providerReading { padding-left:10px; border-left:1px solid var(--dsw-alias-border-l1); }
.dsq-providerName { color:var(--dsw-alias-label-primary); font-weight:500; overflow:hidden; text-overflow:ellipsis; }
.dsq-values { display:inline-flex; align-items:center; gap:5px; flex:none; }
.dsq-val { color:var(--dsw-alias-label-primary); font-variant-numeric:tabular-nums; white-space:nowrap; }
.dsq-dot { display:inline-block; width:6px; height:6px; flex:none; border-radius:999px; }
.dsq-bg-ok { background-color:var(--dsw-alias-state-success-primary); }
.dsq-bg-warn { background-color:var(--dsw-alias-state-warn-primary); }
.dsq-bg-error { background-color:var(--dsw-alias-state-error-primary); }
.dsq-more { flex:none; padding-left:8px; border-left:1px solid var(--dsw-alias-border-l1); color:var(--dsw-alias-label-secondary); font-weight:500; }
.dsq-muted { color:var(--dsw-alias-label-secondary); }
.dsq-dotsep { color:var(--dsw-alias-border-l2); }
.dsq-panel { box-sizing:border-box; position:fixed; z-index:1100; padding:16px; border:0; border-radius:14px; background:var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1)); color:var(--dsw-alias-label-secondary); backdrop-filter:var(--dsw-menu-backdrop-filter); box-shadow:var(--dsw-elevation-prominent, 0 12px 32px color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent)); font-size:12px; line-height:18px; font-variant-numeric:tabular-nums; cursor:default; overflow-x:hidden; overflow-y:auto; overscroll-behavior:contain; }
.dsq-panel:focus { outline:none; }
.dsq-header { display:flex; align-items:center; justify-content:space-between; gap:12px; }
.dsq-title { display:inline-flex; align-items:center; gap:7px; margin:0; color:var(--dsw-alias-label-primary); font-size:13px; font-weight:500; line-height:20px; }
.dsq-close { display:inline-flex; align-items:center; justify-content:center; width:26px; height:26px; padding:0; border:0; border-radius:7px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:19px; line-height:1; cursor:pointer; }
.dsq-close:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); }
.dsq-toolbar { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:8px; }
.dsq-updated { color:var(--dsw-alias-label-secondary); }
.dsq-refresh { display:inline-flex; align-items:center; gap:6px; flex:none; padding:4px 10px; border:1px solid var(--dsw-alias-border-l2); border-radius:7px; background:transparent; color:var(--dsw-alias-label-primary); font:inherit; font-size:12px; line-height:18px; cursor:pointer; }
.dsq-refresh:hover:not(:disabled) { background:var(--dsw-alias-bg-layer-2); }
.dsq-refresh:disabled { opacity:.6; cursor:default; }
.dsq-settings { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:10px; }
.dsq-settingsLabel { color:var(--dsw-alias-label-secondary); }
.dsq-segmented { display:inline-flex; align-items:center; gap:2px; padding:2px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-layer-2); }
.dsq-segBtn { padding:2px 10px; border:0; border-radius:6px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:12px; line-height:18px; cursor:pointer; }
.dsq-segBtn:hover { color:var(--dsw-alias-label-primary); }
.dsq-segBtn[aria-pressed="true"] { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font-weight:500; box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l2); }
.dsq-notice { margin-top:8px; color:var(--dsw-alias-label-secondary); }
.dsq-rule { margin:12px 0; border-top:1px solid var(--dsw-alias-border-l1); }
.dsq-provider { display:flex; flex-direction:column; gap:9px; }
.dsq-provider + .dsq-provider { margin-top:14px; padding-top:14px; border-top:1px solid var(--dsw-alias-border-l1); }
.dsq-providerHead { display:flex; align-items:center; flex-wrap:wrap; gap:6px 7px; }
.dsq-providerHead .dsq-providerName { font-size:13px; line-height:20px; overflow:visible; }
.dsq-tag { padding:0 6px; border:1px solid var(--dsw-alias-border-l1); border-radius:5px; color:var(--dsw-alias-label-secondary); font-size:11px; line-height:17px; white-space:nowrap; }
.dsq-tagActive { border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, var(--dsw-alias-border-l1)); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); color:var(--dsw-alias-label-primary); font-weight:500; }
.dsq-stale { padding:0 5px; border-radius:5px; background:var(--dsw-alias-state-warn-tertiary); color:var(--dsw-alias-label-primary); font-size:11px; line-height:17px; font-weight:500; }
.dsq-balance { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 10px; }
.dsq-amount { color:var(--dsw-alias-label-primary); font-size:14px; font-weight:500; line-height:20px; }
.dsq-granted { color:var(--dsw-alias-label-secondary); }
.dsq-window { display:flex; flex-direction:column; gap:4px; }
.dsq-windowTop { display:flex; align-items:center; gap:10px; }
.dsq-windowLabel { flex:none; min-width:24px; color:var(--dsw-alias-label-primary); font-weight:500; }
.dsq-meter { flex:1; min-width:48px; height:5px; overflow:hidden; border-radius:999px; background:var(--dsw-alias-bg-layer-2); }
.dsq-meterFill { height:100%; border-radius:inherit; transition:width 220ms ease; }
.dsq-fill-ok { background-color:var(--dsw-alias-state-success-primary); }
.dsq-fill-warn { background-color:var(--dsw-alias-state-warn-primary); }
.dsq-fill-error { background-color:var(--dsw-alias-state-error-primary); }
.dsq-left { flex:none; min-width:62px; text-align:right; color:var(--dsw-alias-label-primary); font-weight:500; }
.dsq-reset { padding-left:34px; color:var(--dsw-alias-label-secondary); }
.dsq-tools { padding-left:34px; display:flex; flex-wrap:wrap; gap:4px 10px; color:var(--dsw-alias-label-secondary); }
.dsq-tool { white-space:nowrap; }
.dsq-statusLine { display:flex; align-items:center; gap:6px; color:var(--dsw-alias-label-secondary); }
.dsq-inlineError { padding-left:8px; border-left:2px solid var(--dsw-alias-state-error-primary); color:var(--dsw-alias-label-primary); overflow-wrap:anywhere; }
.dsq-hint { color:var(--dsw-alias-label-secondary); }
.dsq-spin { animation:dsq-rotate .9s linear infinite; }
@keyframes dsq-rotate { to { transform:rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .dsq-spin { animation:none; } .dsq-meterFill, .dsq-chevron { transition:none !important; } }
`;

    // ---------------------------------------------------------------------
    // Components
    // ---------------------------------------------------------------------

    function WindowRow({ window: item, metric, now, locale, t }) {
      const used = clampPercent(item.usedPercent);
      const tone = usageTone(used);
      const shown = displayPercent(used, metric);
      const ariaUnit = metric === 'remaining' ? t('unit.remaining', { percent: shown }) : t('unit.used', { percent: shown });
      const hasReset = item.resetAt !== undefined && item.resetAt > now;
      const countdown = hasReset ? formatCountdown(item.resetAt - now, locale) : undefined;
      const resetText = hasReset
        ? `${formatResetTime(item.resetAt, now, locale)}${countdown ? ` (${countdown})` : ''}`
        : undefined;
      return h(
        'div',
        { className: 'dsq-window' },
        h(
          'div',
          { className: 'dsq-windowTop' },
          h('span', { className: 'dsq-windowLabel' }, item.resource === 'mcp' ? item.label.toUpperCase() : item.label),
          h(
            'div',
            { className: 'dsq-meter', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': shown, 'aria-label': ariaUnit },
            h('div', { className: `dsq-meterFill dsq-fill-${tone}`, style: { width: `${shown === 0 ? 0 : Math.max(2, shown)}%` } }),
          ),
          h('span', { className: 'dsq-left' }, metric === 'remaining'
            ? t('panel.percentRemaining', { percent: shown })
            : t('panel.percentUsed', { percent: shown })),
        ),
        resetText ? h('div', { className: 'dsq-reset' }, resetText) : null,
        item.tools && item.tools.length
          ? h(
              'div',
              { className: 'dsq-tools' },
              item.tools.map((tool) => h('span', { key: tool.modelCode, className: 'dsq-tool' }, `${tool.modelCode} ${tool.usage}`)),
            )
          : null,
      );
    }

    function BalanceLine({ items, t }) {
      if (!items.length) return null;
      return h(
        'div',
        { className: 'dsq-balance' },
        items.map((item, index) => {
          if (item.toppedUp !== undefined && item.toppedUp > 0) {
            return h(
              'span',
              { key: index, className: 'dsq-amount' },
              t('panel.booster', {
                label: item.label ?? '',
                remaining: `${item.symbol}${item.total.toFixed(2)}`,
                toppedUp: `${item.symbol}${item.toppedUp.toFixed(2)}`,
              }),
            );
          }
          const hasGranted = item.granted >= 0.01;
          const total = item.total - (hasGranted ? (item.label === 'credits' ? 0 : item.granted) : 0);
          const main = item.label === 'credits'
            ? t('panel.credits', { amount: `${item.symbol}${item.total.toFixed(2)}` })
            : t('balance.total', { amount: `${item.symbol}${total.toFixed(2)}` });
          return h(
            'span',
            { key: index, style: { display: 'inline-flex', alignItems: 'baseline', gap: 5, flexWrap: 'wrap' } },
            h('span', { className: 'dsq-amount' }, main),
            hasGranted && item.label !== 'credits'
              ? h('span', { className: 'dsq-granted' }, t('panel.granted', { amount: `${item.symbol}${item.granted.toFixed(2)}` }))
              : null,
          );
        }),
      );
    }

    function ProviderSection({ provider, active, metric, now, locale, t }) {
      const snapshot = provider.snapshot;
      const items = Array.isArray(snapshot?.items) ? snapshot.items : [];
      const windows = items.filter((item) => item?.type === 'window');
      const balances = items.filter((item) => item?.type === 'balance');
      const level = displayPlanLevel(snapshot?.planLevel);
      const errorText = provider.error ? humanProviderError(provider.error, t) : undefined;
      const retryText = provider.retryAt !== undefined && provider.retryAt > now ? formatRetry(provider.retryAt - now, locale) : undefined;
      return h(
        'section',
        { className: 'dsq-provider', 'aria-label': provider.name },
        h(
          'div',
          { className: 'dsq-providerHead' },
          h('span', { className: 'dsq-providerName' }, provider.name),
          active ? h('span', { className: 'dsq-tag dsq-tagActive' }, t('panel.active')) : null,
          provider.planLabel ? h('span', { className: 'dsq-tag' }, planLabelText(t, provider.planLabel)) : null,
          level ? h('span', { className: 'dsq-tag' }, level) : null,
          provider.stale && snapshot
            ? h('span', { className: 'dsq-stale', title: t('panel.stale'), 'aria-label': t('panel.stale') }, '~')
            : null,
        ),
        !snapshot && provider.loading
          ? h('div', { className: 'dsq-statusLine', role: 'status' }, h(RefreshIcon, { className: 'dsq-spin' }), t('panel.checking'))
          : null,
        !snapshot && !provider.loading && !provider.error
          ? h('div', { className: 'dsq-statusLine' }, t('panel.noSnapshot'))
          : null,
        errorText
          ? h(
              'div',
              { className: 'dsq-inlineError', role: 'status' },
              errorText,
              retryText ? h('span', { className: 'dsq-muted' }, ` · ${t('panel.retry', { time: retryText })}`) : null,
            )
          : null,
        snapshot
          ? h(
              React.Fragment,
              null,
              windows.length ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 9 } }, windows.map((item, index) => h(WindowRow, {
                key: `${item.resource}:${item.label}:${index}`, window: item, metric, now, locale, t,
              }))) : null,
              h(BalanceLine, { items: balances, t }),
            )
          : null,
      );
    }

    function readErrorMessage(payload) {
      return typeof payload?.error === 'string' ? payload.error : undefined;
    }

    function SubQuota(props) {
      const t = props.t;
      const preferences = usePreferences();
      const metric = preferences.metric === 'remaining' ? 'remaining' : 'used';
      // The Session's durable selection projection updates on every model
      // switch. `next` is the route chosen for the next step (or the last used
      // one); a blank Session falls back to Host's configured default provider.
      const modelProjection = typeof props.useProjection === 'function' ? props.useProjection('modelSelection') : undefined;
      const [data, setData] = useState(null);
      const [error, setError] = useState(null);
      const [open, setOpen] = useState(false);
      const [now, setNow] = useState(() => Date.now());
      const [manualBusy, setManualBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      const [position, setPosition] = useState(null);
      const panelId = React.useId();
      const rootRef = useRef(null);
      const triggerRef = useRef(null);
      const panelRef = useRef(null);
      const inFlightRef = useRef(false);
      const aliveRef = useRef(true);
      const abortRef = useRef(null);

      const load = useCallback(async () => {
        if (inFlightRef.current) return;
        inFlightRef.current = true;
        const controller = new AbortController();
        abortRef.current = controller;
        try {
          const res = await fetch(STATE_URL, {
            method: 'GET', credentials: 'same-origin', cache: 'no-store',
            headers: { Accept: 'application/json' }, signal: controller.signal,
          });
          let payload = null;
          try {
            payload = await res.json();
          } catch {
            payload = null;
          }
          if (!aliveRef.current) return;
          if (!res.ok || payload?.ok !== true) {
            setError(res.status === 401 || res.status === 403
              ? { kind: 'unauthorized' }
              : { kind: 'http', status: res.status, message: readErrorMessage(payload) });
            setNow(Date.now());
            return;
          }
          setData(payload);
          setError(null);
          setNow(Date.now());
        } catch (cause) {
          if (controller.signal.aborted || !aliveRef.current) return;
          setError({ kind: 'network' });
          setNow(Date.now());
        } finally {
          inFlightRef.current = false;
          if (abortRef.current === controller) abortRef.current = null;
        }
      }, []);

      useEffect(() => {
        aliveRef.current = true;
        if (document.visibilityState !== 'hidden') void load();
        const idle = setInterval(() => {
          if (document.visibilityState !== 'hidden') void load();
        }, POLL_MS);
        const onVisible = () => {
          if (document.visibilityState === 'visible') void load();
        };
        const onFocus = () => {
          if (document.visibilityState !== 'hidden') void load();
        };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', onFocus);
        return () => {
          aliveRef.current = false;
          clearInterval(idle);
          document.removeEventListener('visibilitychange', onVisible);
          window.removeEventListener('focus', onFocus);
          abortRef.current?.abort();
          abortRef.current = null;
          inFlightRef.current = false;
        };
      }, [load]);

      // While any provider is fetching, surface its result promptly.
      const refreshing = data?.refreshing === true;
      useEffect(() => {
        if (!refreshing) return undefined;
        const busy = setInterval(() => {
          if (document.visibilityState !== 'hidden') void load();
        }, BUSY_POLL_MS);
        return () => clearInterval(busy);
      }, [refreshing, load]);

      // Keep relative countdowns current without any network work.
      useEffect(() => {
        const wall = Date.now();
        const imminentReset = Array.isArray(data?.providers) && data.providers.some((provider) =>
          Array.isArray(provider?.snapshot?.items) && provider.snapshot.items.some((item) =>
            item?.type === 'window' && typeof item.resetAt === 'number' && item.resetAt > wall && item.resetAt - wall < 60_000));
        const clock = setInterval(() => { setNow(Date.now()); }, open || imminentReset ? 1000 : 30_000);
        return () => clearInterval(clock);
      }, [open, data]);

      // Move the portaled panel with its trigger; close on Escape/outside.
      const updatePosition = useCallback(() => {
        const trigger = triggerRef.current;
        if (!trigger) return;
        const rect = trigger.getBoundingClientRect();
        const width = Math.min(440, window.innerWidth - 24);
        const left = Math.min(Math.max(12, rect.left + rect.width / 2 - width / 2), Math.max(12, window.innerWidth - width - 12));
        const gap = 8;
        const spaceAbove = rect.top - gap - 12;
        const spaceBelow = window.innerHeight - rect.bottom - gap - 12;
        const placeBelow = spaceAbove < 240 && spaceBelow > spaceAbove;
        const maxHeight = Math.max(160, Math.min(window.innerHeight - 24, placeBelow ? spaceBelow : spaceAbove));
        setPosition(placeBelow
          ? { left, width, top: rect.bottom + gap, bottom: 'auto', maxHeight }
          : { left, width, top: 'auto', bottom: window.innerHeight - rect.top + gap, maxHeight });
      }, []);

      useLayoutEffect(() => {
        if (!open) {
          setPosition(null);
          return undefined;
        }
        updatePosition();
        const onPointerDown = (event) => {
          const target = event.target;
          if (!(target instanceof Node)) return;
          if (rootRef.current?.contains(target) || panelRef.current?.contains(target)) return;
          setOpen(false);
        };
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return;
          setOpen(false);
          triggerRef.current?.focus();
        };
        const onViewportChange = () => updatePosition();
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown);
        window.addEventListener('resize', onViewportChange);
        window.addEventListener('scroll', onViewportChange, true);
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true);
          document.removeEventListener('keydown', onKeyDown);
          window.removeEventListener('resize', onViewportChange);
          window.removeEventListener('scroll', onViewportChange, true);
        };
      }, [open, updatePosition]);

      useEffect(() => {
        if (!open) setNotice(null);
      }, [open]);

      // The portaled panel mounts only after `position` exists, so focus it
      // once it is actually in the document rather than in the opening pass.
      const panelVisible = open && position !== null;
      useEffect(() => {
        if (panelVisible) panelRef.current?.focus({ preventScroll: true });
      }, [panelVisible]);

      // A cooldown hint is transient feedback, not a permanent status.
      useEffect(() => {
        if (notice !== 'limited') return undefined;
        const timer = setTimeout(() => { setNotice(null); }, 8_000);
        return () => clearTimeout(timer);
      }, [notice]);

      // If the last provider disappeared, drop an open empty panel.
      useEffect(() => {
        if (open && data && (!Array.isArray(data.providers) || data.providers.length === 0)) setOpen(false);
      }, [open, data]);

      const manualRefresh = useCallback(async () => {
        if (manualBusy || refreshing) return;
        setManualBusy(true);
        setNotice(null);
        try {
          const res = await fetch(REFRESH_URL, {
            method: 'POST', credentials: 'same-origin', cache: 'no-store',
            headers: { Accept: 'application/json' },
          });
          let payload = null;
          try {
            payload = await res.json();
          } catch {
            payload = null;
          }
          if (!res.ok || payload?.ok !== true) {
            setError(res.status === 401 || res.status === 403
              ? { kind: 'unauthorized' }
              : { kind: 'http', status: res.status, message: readErrorMessage(payload) });
            return;
          }
          setData(payload);
          setError(null);
          setNow(Date.now());
          if (payload.limited === true) setNotice('limited');
        } catch {
          setError({ kind: 'network' });
        } finally {
          setManualBusy(false);
        }
      }, [manualBusy, refreshing]);

      const providers = Array.isArray(data?.providers) ? data.providers : [];
      const locale = uiLocale(typeof document !== 'undefined' ? document.documentElement.lang : undefined);
      const errorText = humanError(error, t);
      const projectedSelection = modelProjection?.next ?? modelProjection?.lastUsed ?? modelProjection?.pending ?? null;
      const activeProviderId =
        typeof projectedSelection?.provider === 'string' && projectedSelection.provider !== ''
          ? projectedSelection.provider
          : typeof data?.defaultProvider === 'string'
            ? data.defaultProvider
            : null;
      const activeProvider = activeProviderId ? providers.find((provider) => provider.providerId === activeProviderId) : undefined;
      // Keep the current subscription first; other configured providers stay
      // one click away in the panel and behind the compact +N marker.
      const orderedProviders = activeProvider
        ? [activeProvider, ...providers.filter((provider) => provider !== activeProvider)]
        : providers;

      if (!data && !error) return null;
      if (data && providers.length === 0 && !error) return null;

      const busy = manualBusy || refreshing;
      const toggle = () => setOpen((value) => !value);
      let latestSnapshotAt = 0;
      for (const provider of providers) {
        if (typeof provider?.snapshot?.fetchedAt === 'number' && provider.snapshot.fetchedAt > latestSnapshotAt) {
          latestSnapshotAt = provider.snapshot.fetchedAt;
        }
      }
      const updatedText = latestSnapshotAt > 0
        ? t('panel.updated', { time: formatUpdatedTime(latestSnapshotAt, locale) })
        : providers.some((provider) => provider.loading)
          ? t('panel.checking')
          : errorText
            ? t('panel.unavailable')
            : t('panel.noSnapshot');
      const fullTextParts = [];
      if (providers.length === 0) fullTextParts.push(errorText ?? t('error.unknown'));
      for (const provider of orderedProviders) {
        if (provider.snapshot) {
          const items = Array.isArray(provider.snapshot.items) ? provider.snapshot.items : [];
          const values = items.map((item) => {
            if (item.type === 'window') {
              const shown = displayPercent(item.usedPercent, metric);
              return metric === 'remaining'
                ? t('title.windowRemaining', { label: item.label, percent: shown })
                : t('title.windowUsed', { label: item.label, percent: shown });
            }
            if (item.type === 'balance') return balanceCompact(item, true);
            return '';
          }).filter(Boolean);
          fullTextParts.push(`${provider.name}: ${values.join(' · ')}${provider.stale ? t('state.staleSuffix') : ''}${provider === activeProvider ? t('state.activeSuffix') : ''}`);
        } else {
          fullTextParts.push(`${provider.name}: ${provider.loading ? t('trigger.checking') : t('trigger.unavailable')}`);
        }
      }
      if (errorText && providers.length > 0) fullTextParts.push(errorText);
      const ariaLabel = fullTextParts.length > 0
        ? `${t('trigger.label')}: ${fullTextParts.join('; ')}`
        : t('trigger.label');
      const primaryProvider = activeProvider ?? orderedProviders.find((provider) => provider.snapshot) ?? orderedProviders[0];
      const extraProviders = Math.max(0, orderedProviders.length - 1);

      function renderSummary(provider) {
        const snapshot = provider.snapshot;
        if (!snapshot) {
          if (provider.loading) return h('span', { className: 'dsq-values' }, h('span', { className: 'dsq-val dsq-muted' }, t('trigger.checking')));
          return h(
            'span',
            { className: 'dsq-values' },
            h('span', { className: 'dsq-dot dsq-bg-error', 'aria-hidden': true }),
            h('span', { className: 'dsq-val' }, t('trigger.unavailable')),
          );
        }
        const items = Array.isArray(snapshot.items) ? snapshot.items : [];
        const parts = [];
        let key = 0;
        if (provider.stale) parts.push(h('span', { key: key++, className: 'dsq-val dsq-stale', 'aria-hidden': true }, '~'));
        for (const item of items) {
          if (item?.type === 'balance') {
            parts.push(h('span', { key: key++, className: 'dsq-dot dsq-bg-ok', 'aria-hidden': true }));
            parts.push(h('span', { key: key++, className: 'dsq-val' }, balanceCompact(item, true)));
            continue;
          }
          if (item?.type !== 'window') continue;
          const alerting = isWindowAlerting(item, now);
          if (item.resource === 'mcp' && !alerting) continue;
          const tone = usageTone(item.usedPercent);
          if (item.resource === 'mcp') parts.push(h('span', { key: key++, className: 'dsq-val dsq-muted' }, item.label.toUpperCase()));
          parts.push(h('span', { key: key++, className: `dsq-dot dsq-bg-${tone}`, 'aria-hidden': true }));
          parts.push(h('span', { key: key++, className: 'dsq-val' }, `${displayPercent(item.usedPercent, metric)}%`));
          if (alerting && item.resetAt !== undefined) {
            const countdown = formatCountdown(item.resetAt - now, locale);
            if (countdown) parts.push(h('span', { key: key++, className: 'dsq-val dsq-muted' }, countdown));
          }
        }
        if (parts.length === 0) parts.push(h('span', { key: key++, className: 'dsq-val dsq-muted' }, t('trigger.noData')));
        return h('span', { className: 'dsq-values' }, parts);
      }

      const trigger = h(
        'div',
        { className: 'dsq-root', ref: rootRef },
        h('style', null, CSS),
        h(
          'button',
          {
            type: 'button', ref: triggerRef, className: 'dsq-trigger', title: fullTextParts.join('\n'),
            'aria-label': ariaLabel, 'aria-haspopup': 'dialog', 'aria-expanded': open,
            'aria-controls': open ? panelId : undefined,
            onClick: toggle,
          },
          h(QuotaCardIcon, { className: 'dsq-mark' }),
          h(
            'span',
            { className: 'dsq-readings' },
            error && providers.length > 0
              ? h('span', { className: 'dsq-dot dsq-bg-warn', title: errorText, 'aria-hidden': true })
              : null,
            providers.length === 0
              ? h(
                  React.Fragment,
                  null,
                  h('span', { className: 'dsq-dot dsq-bg-error', 'aria-hidden': true }),
                  h('span', { className: 'dsq-val' }, errorText ?? t('trigger.unavailable')),
                )
              : h(
                  'span',
                  { className: 'dsq-providerReading' },
                  h('span', { className: 'dsq-providerName' }, primaryProvider.name),
                  renderSummary(primaryProvider),
                ),
            providers.length > 1
              ? h('span', { className: 'dsq-more', 'aria-hidden': true }, `+${extraProviders}`)
              : null,
          ),
          h(ChevronIcon, { className: 'dsq-chevron', open }),
        ),
      );

      const panel = open && position && typeof document !== 'undefined'
        ? createPortal(
            h(
              'div',
              {
                className: 'dsq-panel', ref: panelRef, id: panelId, role: 'dialog', 'aria-modal': false, tabIndex: -1,
                'aria-label': t('panel.title'),
                style: {
                  left: position.left, width: position.width, top: position.top, bottom: position.bottom,
                  maxHeight: position.maxHeight,
                },
              },
              h(
                'div',
                { className: 'dsq-header' },
                h('div', { className: 'dsq-title' }, h(QuotaCardIcon, { className: 'dsq-mark' }), t('panel.title')),
                h('button', { type: 'button', className: 'dsq-close', 'aria-label': t('panel.close'), onClick: () => { setOpen(false); triggerRef.current?.focus(); } }, '×'),
              ),
              h(
                'div',
                { className: 'dsq-toolbar' },
                h('span', { className: 'dsq-updated', role: 'status' }, updatedText),
                h(
                  'button',
                  { type: 'button', className: 'dsq-refresh', disabled: busy, onClick: () => { void manualRefresh(); } },
                  h(RefreshIcon, { className: busy ? 'dsq-spin' : undefined }),
                  busy ? t('panel.refreshing') : t('panel.refresh'),
                ),
              ),
              h(
                'div',
                { className: 'dsq-settings' },
                h('span', { className: 'dsq-settingsLabel', id: `${panelId}-metric` }, t('settings.percentages')),
                h(
                  'div',
                  { className: 'dsq-segmented', role: 'group', 'aria-labelledby': `${panelId}-metric` },
                  [['used', t('settings.used')], ['remaining', t('settings.remaining')]].map(([value, label]) => h(
                    'button',
                    {
                      key: value, type: 'button', className: 'dsq-segBtn', 'aria-pressed': metric === value,
                      onClick: () => updatePreferences({ metric: value }),
                    },
                    label,
                  )),
                ),
              ),
              notice === 'limited' ? h('div', { className: 'dsq-notice', role: 'status' }, t('panel.limited')) : null,
              errorText && providers.length > 0
                ? h('div', { className: 'dsq-inlineError', role: 'alert', style: { marginTop: 8 } }, errorText)
                : null,
              h('div', { className: 'dsq-rule', 'aria-hidden': true }),
              providers.length === 0
                ? h('div', { className: 'dsq-statusLine' }, errorText ?? t('panel.unavailable'))
                : orderedProviders.map((provider) => h(ProviderSection, {
                    key: provider.id, provider, active: provider === activeProvider, metric, now, locale, t,
                  })),
              h('div', { className: 'dsq-rule', 'aria-hidden': true }),
              h('div', { className: 'dsq-hint' }, t('panel.hint')),
            ),
            document.body,
          )
        : null;

      return h(React.Fragment, null, trigger, panel);
    }

    // Lives on the hero wrapper itself (not only in SubQuota's style tag) so an
    // empty wrapper stays out of layout while the first reading is loading.
    const HERO_SLOT_CSS = '.dsq-heroSlot{display:none}[data-phase="hero"] .dsq-heroSlot:has(.dsq-root){order:1;display:flex;justify-content:center;max-width:100%;margin-top:-4px}';

    /**
     * New-session hero: mount the same reading below the centered composer.
     * DSH only renders `conversation.composer.dock` on the docked composer,
     * so the blank Session uses `conversation.input.dock`; CSS moves this
     * wrapper after the composer card and hides it in every other phase.
     */
    function HeroQuotaDock(props) {
      const blank = typeof props.useSession === 'function' ? props.useSession(snapshot => snapshot.blank) : false;
      if (!blank) return null;
      return h('div', { className: 'dsq-heroSlot' }, h('style', null, HERO_SLOT_CSS), h(SubQuota, props));
    }

    if (globalThis.__DSH_SUB_QUOTA_TEST__) {
      Object.assign(globalThis.__DSH_SUB_QUOTA_TEST__, {
        uiLocale,
        formatCountdown,
        formatRetry,
        formatUpdatedTime,
        formatResetTime,
        displayPercent,
        readPreferences,
        updatePreferences,
        getPreferences: () => ({ ...currentPreferences }),
        DEFAULT_PREFERENCES,
      });
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en: EN, zh: ZH }), 'dsh-sub-quota: dictionaries');
        const t = ctx.locale.bind(NS);
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'sub-quota',
          order: 10,
          locale: NS,
          label: () => t('trigger.label'),
        }, SubQuota));
        // The blank New Session uses the centered hero composer, which does not
        // mount the docked composer's own dock; this entry renders below the
        // hero input until the first message moves the reading to the dock.
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'sub-quota',
          order: 20,
          locale: NS,
          label: () => t('trigger.label'),
        }, HeroQuotaDock));
      },
    };
  },
});
