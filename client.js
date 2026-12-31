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
    const { createPortal, flushSync } = require('react-dom');
    const h = React.createElement;
    const { useCallback, useEffect, useLayoutEffect, useRef, useState } = React;

    const NS = 'dsh-sub-quota';
    const STATE_URL = '/dsh-sub-quota/state';
    const REFRESH_URL = '/dsh-sub-quota/refresh';
    const USAGE_ALERT_PERCENT = 80;
    const RESET_ALERT_MS = 30 * 60_000;
    const PACE_MIN_ELAPSED_PERCENT = 3;
    const PACE_MIN_ELAPSED_PERCENT_LONG = 1;
    const PACE_LONG_WINDOW_MS = 24 * 3_600_000;
    const PACE_MIN_ELAPSED_MS = 20 * 60_000;
    const POLL_MS = 10_000;
    const BUSY_POLL_MS = 1_000;
    const PREF_KEY = 'dsh-sub-quota.preferences.v1';
    const DEFAULT_PREFERENCES = Object.freeze({ metric: 'used' });

    const EN = {
      'panel.title': 'Quota & balance',
      'panel.active': 'Active',
      'panel.refresh': 'Refresh',
      'panel.refreshing': 'Refreshing…',
      'panel.updated': 'Updated {time}',
      'panel.checking': 'Checking usage…',
      'panel.noSnapshot': 'No usage data yet',
      'panel.unavailable': 'Unavailable',
      'panel.stale': 'Numbers may be out of date',
      'panel.retry': 'can retry in {time}',
      'panel.percentUsed': '{percent}% used',
      'panel.percentRemaining': '{percent}% left',
      'hover.usage': 'Usage',
      'hover.pace': 'Pace',
      'hover.left': 'about {percent} left by reset',
      'hover.runsOut': 'runs out in about {time}',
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
      'providerError.runtimeVersion': 'Couldn’t read the running DSH version.',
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
      'panel.updated': '更新于 {time}',
      'panel.checking': '正在查询用量…',
      'panel.noSnapshot': '暂无用量数据',
      'panel.unavailable': '暂不可用',
      'panel.stale': '数据可能已过期',
      'panel.retry': '{time}后可重试',
      'panel.percentUsed': '已用 {percent}%',
      'panel.percentRemaining': '剩余 {percent}%',
      'hover.usage': '用量',
      'hover.pace': '节奏',
      'hover.left': '预计剩余 {percent}',
      'hover.runsOut': '约 {time}后用完',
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
      'providerError.runtimeVersion': '无法读取当前 DSH 的版本。',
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

    /**
     * The earliest reset still ahead across every provider's windows, or
     * undefined when none is known. When it passes, the numbers on screen
     * describe the previous cycle whatever their age, and the Host no longer
     * counts the snapshot fresh, so a poll right then fetches again.
     */
    function nextResetAt(providers, now) {
      let next;
      for (const provider of Array.isArray(providers) ? providers : []) {
        const items = Array.isArray(provider?.snapshot?.items) ? provider.snapshot.items : [];
        for (const item of items) {
          if (item?.type !== 'window' || typeof item.resetAt !== 'number' || !(item.resetAt > now)) continue;
          if (next === undefined || item.resetAt < next) next = item.resetAt;
        }
      }
      return next;
    }

    /** The displayed percentage for a window under the active preference. */
    function displayPercent(usedPercent, metric) {
      const used = clampPercent(usedPercent);
      return metric === 'remaining' ? clampPercent(100 - used) : used;
    }

    /**
     * How far the current cycle is through its window, as a percentage of the
     * window's length: 0 when the window has just opened, 100 at the reset.
     * Needs both the reset time and the window length. A reset that has
     * already passed (a snapshot awaiting its next refresh) or a start in the
     * future (clock skew) clamps to the end or the start.
     */
    function elapsedPercent(resetAt, durationMs, now) {
      if (typeof resetAt !== 'number' || !Number.isFinite(resetAt)) return undefined;
      if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) return undefined;
      return clampPercent((1 - (resetAt - now) / durationMs) * 100);
    }

    /**
     * Pace geometry for a window: `elapsed` is how far the cycle is through
     * its time (the on-pace position of the fill edge) and `projected` is
     * where the fill edge of used percent will land at the reset if usage
     * keeps its current rate, clamped to the window. When that overruns the
     * window, `exhaustsInMs` is how long the rest of the quota lasts at that
     * rate (a minute at least, since the numbers are that old). Undefined
     * without a live reset and a window length, or until a small share of the
     * window has passed (3%, or 1% for windows longer than a day) and at
     * least 20 minutes, so a few early requests or one long turn do not read
     * as a trend.
     */
    function paceProjection(usedPercent, resetAt, durationMs, now) {
      if (typeof resetAt !== 'number' || !(resetAt > now)) return undefined;
      const elapsed = elapsedPercent(resetAt, durationMs, now);
      if (elapsed === undefined) return undefined;
      const elapsedMs = Math.max(0, durationMs - (resetAt - now));
      const minElapsedPercent = durationMs > PACE_LONG_WINDOW_MS ? PACE_MIN_ELAPSED_PERCENT_LONG : PACE_MIN_ELAPSED_PERCENT;
      if (elapsed < minElapsedPercent || elapsedMs < PACE_MIN_ELAPSED_MS) return undefined;
      const projected = (usedPercent / elapsed) * 100;
      return {
        elapsed,
        projected: clampPercent(projected),
        exhaustsInMs: projected > 100 && usedPercent > 0 && usedPercent < 100
          ? Math.max(60_000, ((100 - usedPercent) / usedPercent) * elapsedMs)
          : undefined,
      };
    }

    /**
     * How the fill splits under the active preference, given a projection of
     * `projected` percent used by the reset: `faint` is the width consumed
     * on the way at the current pace and `solid` is the fill in front of it,
     * used so far in the Used view or what is left at the reset in the
     * Remaining view.
     */
    function fillSegments(used, projected, metric) {
      return {
        solid: metric === 'remaining' ? clampPercent(100 - projected) : used,
        faint: Math.max(0, projected - used),
      };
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


    // ---------------------------------------------------------------------
    // Rolling figures
    // ---------------------------------------------------------------------

    function reducedMotion() {
      return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    const NUMBER_TOKEN = /\d+(?:\.\d+)?|\D+/g;

    /**
     * Character cells for one number moving from `previous` to `current`
     * (strings of digits with an optional fraction). Integer parts align
     * from the right and fractions from the left of the decimal point, so
     * each cell pairs the digit that gives way with the one that takes its
     * place; a cell with one side only is a digit arriving or leaving.
     * `prevAt` is where the giving-way character stood in the previous
     * text, so its column keeps its place in the DOM.
     */
    function numberCells(previous, current) {
      const [pi, pf] = previous.split('.');
      const [ci, cf] = current.split('.');
      const ints = [];
      for (let k = 0; k < Math.max(pi.length, ci.length); k += 1) {
        ints.unshift({ prev: pi[pi.length - 1 - k], curr: ci[ci.length - 1 - k], prevAt: pi.length - 1 - k });
      }
      const cells = [...ints];
      if (pf !== undefined || cf !== undefined) {
        cells.push({ prev: pf !== undefined ? '.' : undefined, curr: cf !== undefined ? '.' : undefined, prevAt: pi.length });
      }
      for (let k = 0; k < Math.max(pf?.length ?? 0, cf?.length ?? 0); k += 1) {
        cells.push({ prev: pf?.[k], curr: cf?.[k], prevAt: pi.length + 1 + k });
      }
      return cells;
    }

    /**
     * How `current` takes `previous`'s place, text for text: the two must
     * share every run of non-numeric characters in the same order (so
     * "已用 95%" gives way to "已用 2%", but not to "剩余 98%"), and then
     * each number is split into cells. A cell whose character changes
     * rolls; the rest stay put. `up` is whether the first number grows.
     * Undefined when the text cannot roll into the other and is simply
     * replaced.
     */
    function rollPlan(previous, current) {
      if (typeof previous !== 'string' || typeof current !== 'string' || previous === current) return undefined;
      const before = previous.match(NUMBER_TOKEN) ?? [];
      const after = current.match(NUMBER_TOKEN) ?? [];
      if (before.length !== after.length) return undefined;
      const cells = [];
      let up;
      let offset = 0;
      for (let i = 0; i < before.length; i += 1) {
        const isNumber = /^\d/.test(before[i]);
        if (isNumber !== /^\d/.test(after[i])) return undefined;
        if (!isNumber) {
          if (before[i] !== after[i]) return undefined;
          for (let j = 0; j < after[i].length; j += 1) {
            cells.push({ prev: before[i][j], curr: after[i][j], roll: false, prevAt: offset + j });
          }
        } else {
          if (up === undefined) up = Number(before[i]) <= Number(after[i]);
          for (const cell of numberCells(before[i], after[i])) {
            cells.push({
              ...cell,
              prevAt: cell.prev !== undefined ? offset + cell.prevAt : undefined,
              roll: cell.prev !== cell.curr,
            });
          }
        }
        offset += before[i].length;
      }
      return { up: up !== false, cells };
    }

    // ---------------------------------------------------------------------
    // Glyph widths
    // ---------------------------------------------------------------------

    const GLYPH_WIDTHS = new Map();

    /**
     * Advance width of each figure character in the font of `host`,
     * measured with a hidden probe inside it (so the probe inherits
     * exactly that font: the `font` shorthand does not serialize once
     * `font-variant-numeric` is set, and a copied string would measure
     * another font). Digits cannot be assumed to share a width:
     * `tabular-nums` only takes effect where the font has the feature, and
     * with -apple-system falling back to a font without it a `1` is
     * visibly narrower than a `5`. Cached per font. Undefined outside a
     * document.
     */
    function glyphWidths(host) {
      if (typeof document === 'undefined' || !host) return undefined;
      const style = getComputedStyle(host);
      const key = [style.fontFamily, style.fontSize, style.fontWeight, style.fontStyle, style.fontStretch, style.fontVariantNumeric, style.fontFeatureSettings, style.letterSpacing].join('|');
      const cached = GLYPH_WIDTHS.get(key);
      if (cached) return cached;
      const probe = document.createElement('span');
      probe.className = 'dsq-probe';
      host.appendChild(probe);
      const widths = new Map();
      for (const character of '0123456789.%,:') {
        probe.textContent = character;
        widths.set(character, probe.getBoundingClientRect().width);
      }
      probe.remove();
      GLYPH_WIDTHS.set(key, widths);
      return widths;
    }

    /**
     * Text whose digits roll into place when it changes, in the panel and
     * in the reading below the input.
     *
     * Every character is always a column of its own — a box clipped to one
     * line, as wide as the character in it — whether it is moving or not.
     * A roll only adds the new digit beneath or above the old one in its
     * column and slides the strip, then leaves the new digit there. So the
     * figure's geometry is identical before, during and after a roll: the
     * text never jumps as a roll starts or ends, which it would if a text
     * node gave way to boxes (shaping and kerning differ between the two).
     * A digit that arrives gets a column of its own that widens from
     * nothing as the digit rolls up into it; the column of one that goes
     * narrows over it to nothing. Both take the roll's 420ms, so the text
     * around the figure glides instead of jumping when the count of digits
     * changes.
     *
     * A new `identity` (another provider, the other percentage) or text of
     * another shape is replaced at once, since nothing moved; so is any
     * change under reduced motion. The element is not a live region and
     * attributes for assistive technology carry the text, so the moving
     * digits are never announced. `onSettled` runs once the roll ends.
     */
    function RollingText({ text, identity, onSettled }) {
      const [state, setState] = useState({ text, identity, plan: undefined });
      // Every strip of the figure ends together; the first to report ends
      // the roll, and a late report from a strip already gone changes nothing.
      const settledText = useRef(undefined);
      // The first column doubles as the font probe: its computed font is
      // the figure's, measured once per font.
      const probeRef = useRef(null);
      const [widths, setWidths] = useState(undefined);
      useLayoutEffect(() => {
        const probe = probeRef.current;
        if (probe) setWidths(glyphWidths(probe));
      }, []);
      // Derived during render: the frame that shows the change is already
      // the first frame of the roll, with the old digit still in view.
      if (state.text !== text || state.identity !== identity) {
        const plan = state.identity === identity && !reducedMotion() ? rollPlan(state.text, text) : undefined;
        setState({ text, identity, plan });
      }
      const plan = state.plan;
      const settle = () => {
        if (plan === undefined || settledText.current === state.text) return;
        settledText.current = state.text;
        setState((current) => (current.plan ? { text: current.text, identity: current.identity, plan: undefined } : current));
        onSettled?.();
      };
      // A column keeps its DOM node while it shows the same character, by
      // the key of where that character stood before; an arriving digit's
      // column is new, and mounts with its width animation.
      const items = plan
        ? plan.cells
        : [...text].map((character, index) => ({ curr: character, roll: false, prevAt: index }));
      const rollKey = plan ? state.text : 'settled';
      return items.map((cell, index) => {
        let className = 'dsq-roll';
        let stripClass = 'dsq-rollStrip';
        let stack;
        let style;
        if (!cell.roll) {
          stack = [cell.curr];
        } else if (cell.curr === undefined) {
          className += ' dsq-rollLeave';
          stack = [cell.prev];
        } else if (cell.prev === undefined) {
          className += ' dsq-rollArrive';
          stack = [cell.curr];
        } else {
          stripClass += plan.up ? ' dsq-rollUp' : ' dsq-rollDown';
          stack = plan.up ? [cell.prev, cell.curr] : [cell.curr, cell.prev];
          // Digits need not share a width, so the column glides from the
          // old digit's to the new one's in step with the roll; left to
          // its content it would keep the wider one until the roll ends
          // and then snap to the narrower.
          const from = widths?.get(cell.prev);
          const to = widths?.get(cell.curr);
          if (from !== undefined && to !== undefined && from !== to) {
            className += ' dsq-rollResize';
            style = { '--dsq-from': `${from}px`, '--dsq-to': `${to}px` };
          }
        }
        return h(
          'span',
          { key: cell.prevAt ?? `new${index}`, className, style, ref: index === 0 ? probeRef : undefined, onAnimationEnd: cell.roll ? settle : undefined },
          // The strip is keyed by the roll so a second roll in the same
          // direction restarts the animation.
          h(
            'span',
            { key: rollKey, className: stripClass, onAnimationEnd: cell.roll ? settle : undefined },
            stack.map((character, at) => h('span', { key: at, className: 'dsq-rollCell' }, character)),
          ),
        );
      });
    }

    /** The dock's percentage. The reading's label carries the value, so its digits stay out of the accessibility tree. */
    function PercentText({ value, identity, onSettled }) {
      return h('span', { className: 'dsq-val', 'aria-hidden': true }, h(RollingText, { text: `${value}%`, identity, onSettled }));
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

    /**
     * A clock time for a moment later today, otherwise a calendar date and
     * clock time. The calendar date rather than the weekday: "Sunday 01:38"
     * makes the reader work out which Sunday, and the countdown beside it
     * already carries the relative sense.
     */
    function formatStamp(timestamp, nowMs, locale) {
      const tag = uiLocale(locale);
      const date = new Date(timestamp);
      const now = new Date(nowMs);
      try {
        if (date.toDateString() === now.toDateString()) {
          return new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
        }
        return new Intl.DateTimeFormat(tag, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
      } catch {
        return date.toLocaleString(tag);
      }
    }

    function formatUpdatedTime(timestamp, locale) {
      return formatStamp(timestamp, Date.now(), locale);
    }

    function formatResetTime(resetAt, nowMs, locale) {
      return formatStamp(resetAt, nowMs, locale);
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
      if (message === 'DSH runtime version is unavailable') return t('providerError.runtimeVersion');
      if (/had no (usage windows|balance|balance_infos|credit data|wallets)|returned no (wallets|usage data)/.test(message)) return t('providerError.noData');
      return message;
    }

    // ---------------------------------------------------------------------
    // Narrow docks
    // ---------------------------------------------------------------------

    /**
     * The parts of the reading the dock gives up as it narrows, first to
     * last: the count of other providers, the provider's name, the chevron,
     * then the reset countdown. The figures themselves are never dropped.
     */
    const COMPACT_ORDER = Object.freeze(['more', 'name', 'chevron', 'countdown']);
    // Below this the ellipsized name shows too little to read ("…"), so it goes entirely.
    const NAME_MIN_PX = 24;

    /** Which parts are hidden at a compaction level: a count along COMPACT_ORDER. */
    function hiddenParts(level) {
      const count = Math.min(COMPACT_ORDER.length, Math.max(0, Math.floor(Number(level) || 0)));
      return Object.fromEntries(COMPACT_ORDER.map((part, index) => [part, index < count]));
    }

    /**
     * Whether the laid-out reading fits at a compaction level. `clipped`
     * means the dock cut something off at the right edge; `nameCut` that the
     * provider name was ellipsized and `nameWidth` how much of it is still
     * visible (undefined once the name is hidden). The name may shrink only
     * once the count of other providers is gone; with no count to drop it
     * goes first. An ellipsized name with too little left to read is dropped
     * as well; a short name that fits whole is fine.
     */
    function readingFits(level, { hasMore, clipped, nameCut, nameWidth }) {
      if (clipped) return false;
      if (nameCut && level === 0 && hasMore) return false;
      return !nameCut || nameWidth >= NAME_MIN_PX;
    }

    /**
     * The box that sizes the reading's container, for watching room come and
     * go without a window resize. The slot renderer wraps every entry in
     * `display: contents` anchors, which have no box, so the first ancestor
     * with a width is the container the reading sits in (the composer's dock,
     * which shrink-wraps its pills); the next one up is what sizes it.
     */
    function sizingBox(element) {
      let container = null;
      for (let node = element?.parentElement ?? null; node; node = node.parentElement) {
        if (node.clientWidth === 0) continue;
        if (container === null) {
          container = node;
          continue;
        }
        return node;
      }
      return null;
    }

    // Glyphs share the dock's icon grammar: a 16-unit box, a one-pixel stroke
    // that does not scale with the rendered size, and artwork spanning about
    // 1.5–14.5 so the mark sits the same size as the neighbouring readings.
    const GLYPH = {
      viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1,
      strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false,
    };
    const ink = { vectorEffect: 'non-scaling-stroke' };

    /** A usage card: a rounded square framing three bars. */
    function QuotaCardIcon(props) {
      return h(
        'svg',
        { ...GLYPH, className: props?.className },
        h('rect', { x: 1.5, y: 1.5, width: 13, height: 13, rx: 3.75, ...ink }),
        h('path', { d: 'M5.3 11V8.3', ...ink }),
        h('path', { d: 'M8 11V5.3', ...ink }),
        h('path', { d: 'M10.7 11V6.8', ...ink }),
      );
    }

    function RefreshIcon(props) {
      return h(
        'svg',
        { ...GLYPH, className: props?.className },
        h('path', {
          d: 'M14.5 8C14.5 9.2855 14.1188 10.5422 13.4045 11.611C12.6903 12.6799 11.6752 13.5129 10.4875 14.0049C9.29982 14.4968 7.99295 14.6255 6.73212 14.3747C5.4713 14.124 4.31314 13.505 3.4041 12.596C2.49514 11.687 1.87614 10.5288 1.62537 9.26798C1.37459 8.00716 1.50331 6.70028 1.99525 5.51261C2.48719 4.32494 3.32025 3.30981 4.3891 2.59557C5.45795 1.88134 6.71458 1.50008 8.0001 1.5C9.9001 1.5 11.7001 2.3 13.0001 3.6L14.5001 5.1',
          ...ink,
        }),
        h('path', { d: 'M14.5 1.5V5.1H10.9', ...ink }),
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

    // The reading borrows the dock's own pill skin (ui-chat StatsPills): the
    // same box, a tertiary reading that darkens one step on hover or while
    // open, and an icon that rides the text colour. Only the status dots
    // carry colour of their own. The panel borrows the stat-dialog skin:
    // a 16px-padded menu surface whose heading is the glyph and name at the
    // primary weight, a value or actions at the right, then a hairline rule.
    const CSS = `
.dsq-root { display:inline-flex; min-width:0; max-width:100%; font-size:calc(var(--dsh-content-font-size-secondary, 13px) - 1px); line-height:calc(20px + var(--dsh-content-font-delta-secondary, 0px)); }
.dsq-trigger { display:inline-flex; align-items:center; gap:6px; min-width:0; max-width:min(620px, 60vw); padding:1px 8px; border:0; border-radius:var(--dsw-radius-sm, 8px); background:transparent; color:var(--dsw-alias-label-tertiary); font:inherit; font-variant-numeric:tabular-nums; line-height:inherit; white-space:nowrap; cursor:pointer; }
.dsq-trigger[aria-expanded="true"] { background:var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); color:var(--dsw-alias-label-secondary); }
@media (hover: hover) { .dsq-trigger:hover { background:var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); color:var(--dsw-alias-label-secondary); } }
.dsq-trigger:focus-visible, .dsq-iconButton:focus-visible, .dsq-segBtn:focus-visible, .dsq-windowTop:focus-visible { outline:var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset:2px; }
.dsq-segBtn:focus-visible { outline-offset:-2px; }
.dsq-mark { display:inline-flex; flex:none; }
.dsq-mark svg { display:block; }
.dsq-chevron { flex:none; opacity:.78; }
/* As the dock narrows the reading gives its parts up in order (COMPACT_ORDER) rather than letting the dock clip whatever sits at the right edge. Only the name shrinks on its own, ellipsizing like the host pills' labels; the figures never shrink, so a reading with no room for them is cut off at the edge as a last resort. */
.dsq-readings { display:inline-flex; align-items:center; min-width:0; overflow:hidden; gap:6px; }
.dsq-providerName { font-weight:500; overflow:hidden; text-overflow:ellipsis; }
.dsq-readings > .dsq-providerName { flex:0 1 auto; min-width:0; }
.dsq-values { display:inline-flex; align-items:center; gap:5px; flex:none; }
.dsq-val { font-variant-numeric:tabular-nums; white-space:nowrap; }
/* Rolling figures: each digit that changes sits in a column clipped to one line and as wide as its own digit (never a fixed 1ch: the unit measures the font's default zero, not the tabular digit, and the figure would change width as a roll starts and ends), with the old digit and the new one stacked; the strip slides up when the number grows and down when it falls. A digit being added rolls up into view while its column widens from nothing to its own width, and the column of one that goes narrows over it to nothing, in the same 420ms, so the text around the figure glides instead of jumping when the count of digits changes. interpolate-size lets width animate to auto. Digits that stay put are plain text. */
.dsq-roll { display:inline-block; overflow:hidden; height:1lh; vertical-align:bottom; interpolate-size:allow-keywords; }
/* No compositor layer: on one, text snaps to whole pixels as it moves and reads as drifting. The strips are tiny; repainting them is nothing. */
.dsq-rollStrip { display:flex; flex-direction:column; }
.dsq-rollCell { display:block; }
/* The measuring probe: absolutely positioned inside a column so it inherits the figure's font, and never seen. */
.dsq-probe { position:absolute; visibility:hidden; white-space:pre; pointer-events:none; }
.dsq-rollUp { animation:dsq-rollUp 420ms cubic-bezier(.2,.7,.2,1) both; }
/* A strip rolling down starts at -50% (the old digit is its second cell); the base transform holds that position too, so a frame painted before the animation applies still shows the old digit rather than flashing the new one. */
.dsq-rollDown { transform:translateY(-50%); animation:dsq-rollDown 420ms cubic-bezier(.2,.7,.2,1) both; }
.dsq-rollArrive { animation:dsq-arriveW 420ms cubic-bezier(.2,.7,.2,1) both; }
.dsq-rollArrive .dsq-rollStrip { animation:dsq-arriveY 420ms cubic-bezier(.2,.7,.2,1) both; }
.dsq-rollLeave { animation:dsq-leaveW 420ms cubic-bezier(.2,.7,.2,1) both; }
/* A digit giving way to one of another width: the column glides between the two measured widths, in step with the roll. */
.dsq-rollResize { animation:dsq-resize 420ms cubic-bezier(.2,.7,.2,1) both; }
@keyframes dsq-resize { from { width:var(--dsq-from); } to { width:var(--dsq-to); } }
@keyframes dsq-rollUp { from { transform:translateY(0); } to { transform:translateY(-50%); } }
@keyframes dsq-rollDown { from { transform:translateY(-50%); } to { transform:translateY(0); } }
@keyframes dsq-arriveW { from { width:0; } to { width:auto; } }
@keyframes dsq-arriveY { from { transform:translateY(100%); } to { transform:translateY(0); } }
@keyframes dsq-leaveW { from { width:auto; } to { width:0; } }
.dsq-dot { display:inline-block; width:6px; height:6px; flex:none; border-radius:999px; }
.dsq-bg-ok { background-color:var(--dsw-alias-state-success-primary); }
.dsq-bg-warn { background-color:var(--dsw-alias-state-warn-primary); }
.dsq-bg-error { background-color:var(--dsw-alias-state-error-primary); }
.dsq-more { flex:none; margin-left:4px; padding-left:8px; border-left:1px solid var(--dsw-alias-border-l1); font-weight:500; }
.dsq-muted { color:var(--dsw-alias-label-secondary); }
/* Inside the tertiary reading a secondary would be the darker text, so its muted parts share the reading's own step, as the host pills do. */
.dsq-trigger .dsq-muted { color:inherit; }
.dsq-panel { box-sizing:border-box; position:fixed; z-index:1100; padding:16px; border:0; border-radius:var(--dsw-radius-lg, 16px); background:var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1)); color:var(--dsw-alias-label-secondary); backdrop-filter:var(--dsw-menu-backdrop-filter); --dsw-elevation-stroke-color:var(--dsw-alias-border-l1); box-shadow:var(--dsw-elevation-prominent, 0 12px 32px color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent)); font-size:12px; line-height:18px; font-variant-numeric:tabular-nums; cursor:default; overflow-x:hidden; overflow-y:auto; overscroll-behavior:contain; --dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2); --dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2); }
.dsq-panel:focus { outline:none; }
/* Heading row: the glyph and name at the primary weight on the left; the last update and a refresh action on the right. The action group overhangs the 18px line by 5px top and bottom so its 28px button, the host's icon-button size, leaves the heading one line tall. */
.dsq-title { display:flex; align-items:center; justify-content:space-between; gap:16px; margin-bottom:8px; color:var(--dsw-alias-label-primary); font-weight:500; }
.dsq-titleLabel { display:inline-flex; align-items:center; gap:6px; min-width:0; white-space:nowrap; }
.dsq-titleText { min-width:0; overflow:hidden; text-overflow:ellipsis; }
.dsq-titleActions { display:inline-flex; align-items:center; gap:4px; flex:none; margin:-5px -8px -5px 0; }
.dsq-updated { color:var(--dsw-alias-label-tertiary); font-weight:400; white-space:nowrap; }
.dsq-iconButton { display:inline-flex; align-items:center; justify-content:center; flex:none; width:28px; height:28px; padding:0; border:0; border-radius:var(--dsw-radius-sm, 8px); background:transparent; color:var(--dsw-alias-label-tertiary); cursor:pointer; }
.dsq-iconButton svg { display:block; }
@media (hover: hover) { .dsq-iconButton:hover:not([aria-disabled="true"]) { background:var(--dsw-alias-interactive-bg-hover); color:var(--dsw-alias-label-secondary); } }
.dsq-iconButton:active:not([aria-disabled="true"]) { background:var(--dsw-alias-interactive-bg-active); }
/* aria-disabled rather than disabled: a button that loses enablement while focused is blurred, and keyboard focus would never come back. */
.dsq-iconButton[aria-disabled="true"] { opacity:.5; cursor:default; }
.dsq-titleRule { margin-bottom:10px; border-top:0.5px solid var(--dsw-alias-border-l2); }
.dsq-settings { display:flex; align-items:center; justify-content:space-between; gap:12px; }
.dsq-settingsLabel { color:var(--dsw-alias-label-secondary); }
.dsq-segmented { display:inline-flex; align-items:center; gap:2px; padding:2px; border:0; border-radius:var(--dsw-radius-md, 12px); background:var(--dsw-alias-interactive-bg-hover); }
.dsq-segBtn { padding:2px 10px; border:0; border-radius:var(--dsw-radius-sm, 8px); background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:12px; line-height:18px; cursor:pointer; }
@media (hover: hover) { .dsq-segBtn:hover { color:var(--dsw-alias-label-primary); } }
.dsq-segBtn[aria-pressed="true"] { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font-weight:500; box-shadow:var(--dsw-elevation-soft, inset 0 0 0 1px var(--dsw-alias-border-l2)); }
.dsq-notice { margin-top:8px; color:var(--dsw-alias-label-secondary); }
.dsq-rule { margin:12px 0; border-top:0.5px solid var(--dsw-alias-border-l2); }
.dsq-provider { display:flex; flex-direction:column; gap:9px; }
.dsq-provider + .dsq-provider { margin-top:14px; padding-top:14px; border-top:0.5px solid var(--dsw-alias-border-l2); }
.dsq-providerHead { display:flex; align-items:center; flex-wrap:wrap; gap:6px 7px; }
.dsq-providerHead .dsq-providerName { color:var(--dsw-alias-label-primary); font-size:13px; line-height:20px; overflow:visible; }
.dsq-tag { display:inline-flex; align-items:center; padding:1px 8px; border:0.5px solid var(--dsw-alias-border-l4); border-radius:999px; corner-shape:round; color:var(--dsw-alias-label-tertiary); font-size:11px; line-height:17px; font-weight:500; white-space:nowrap; }
/* The one provider in use takes the inverted fill DSH reserves for a current selection; plan and level stay outlined. */
.dsq-tagActive { border:0; background:var(--dsw-alias-label-primary); color:var(--dsw-alias-bg-layer-3); }
/* In the reading the stale mark is a bare amber tilde at the text's own size, so no glyph stands darker than the neighbouring pills; the panel's heading carries the filled capsule. */
.dsq-stale { color:var(--dsw-alias-state-warn-primary); font-weight:500; }
.dsq-staleTag { padding:1px 6px; border-radius:999px; corner-shape:round; background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent); color:var(--dsw-alias-state-warn-primary); font-size:11px; line-height:17px; font-weight:500; }
.dsq-balance { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px 10px; }
.dsq-amount { color:var(--dsw-alias-label-primary); font-size:14px; font-weight:500; line-height:20px; }
.dsq-granted { color:var(--dsw-alias-label-secondary); }
/* Window row: label | meter | percentage, then one muted caption with the reset. The row takes focus when it has a pace to reveal. */
.dsq-window { position:relative; display:flex; flex-direction:column; gap:4px; }
.dsq-windowTop { display:flex; align-items:center; gap:10px; border-radius:6px; }
.dsq-windowLabel { flex:none; min-width:24px; color:var(--dsw-alias-label-primary); font-weight:500; }
.dsq-meter { position:relative; flex:1; min-width:48px; height:6px; overflow:hidden; border-radius:999px; background:var(--dsw-alias-bg-layer-2); }
.dsq-meterFill { height:100%; border-radius:inherit; transition:width 220ms ease, left 220ms ease; }
.dsq-fill-ok { background-color:var(--dsw-alias-state-success-primary); }
.dsq-fill-warn { background-color:var(--dsw-alias-state-warn-primary); }
.dsq-fill-error { background-color:var(--dsw-alias-state-error-primary); }
/* Projection: the fill continues past the solid part as a faint segment, the part that gets consumed before the reset at the current pace. */
.dsq-fillLead { border-radius:999px 0 0 999px; }
.dsq-fillFaint { position:absolute; top:0; border-radius:0 999px 999px 0; opacity:.42; transition:opacity 160ms ease, width 220ms ease, left 220ms ease; }
@media (hover: hover) { .dsq-windowTop:hover .dsq-fillFaint { opacity:.6; } }
.dsq-windowUsed { flex:none; min-width:62px; text-align:right; color:var(--dsw-alias-label-primary); font-weight:500; white-space:nowrap; }
.dsq-reset { padding-left:34px; color:var(--dsw-alias-label-secondary); }
.dsq-tools { padding-left:34px; display:flex; flex-wrap:wrap; gap:4px 10px; color:var(--dsw-alias-label-secondary); }
.dsq-tool { white-space:nowrap; }
/* Pace card, shown while the row is hovered or focused. It sits above the row unless the panel's top edge is too close: the panel scrolls and would clip it there. */
.dsq-hover { position:absolute; z-index:3; left:34px; min-width:184px; padding:6px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1)); box-shadow:0 6px 18px color-mix(in srgb, var(--dsw-alias-label-primary) 16%, transparent); font-size:11px; line-height:16px; white-space:nowrap; pointer-events:none; animation:dsq-fade 120ms ease; }
.dsq-hover-above { bottom:calc(100% + 4px); }
.dsq-hover-below { top:calc(100% + 4px); }
.dsq-hoverRow { display:flex; align-items:baseline; justify-content:space-between; gap:16px; }
.dsq-hoverRow + .dsq-hoverRow { margin-top:1px; }
.dsq-hoverKey { color:var(--dsw-alias-label-secondary); }
.dsq-hoverVal { color:var(--dsw-alias-label-primary); font-weight:500; font-variant-numeric:tabular-nums; }
@keyframes dsq-fade { from { opacity:0; } to { opacity:1; } }
.dsq-statusLine { display:flex; align-items:center; gap:6px; color:var(--dsw-alias-label-secondary); }
.dsq-inlineError { padding-left:8px; border-left:2px solid var(--dsw-alias-state-error-primary); color:var(--dsw-alias-label-primary); overflow-wrap:anywhere; }
.dsq-hint { color:var(--dsw-alias-label-secondary); }
.dsq-spin { animation:dsq-rotate .9s linear infinite; }
@keyframes dsq-rotate { to { transform:rotate(360deg); } }
/* Should motion be reduced while a roll is under way, the strips stop animating: show the digit each was rolling to, an arriving digit's place at full width, a leaving digit's closed. */
@media (prefers-reduced-motion: reduce) { .dsq-spin, .dsq-hover { animation:none; } .dsq-rollStrip, .dsq-rollArrive, .dsq-rollLeave, .dsq-rollResize { animation:none; } .dsq-rollDown { transform:none; } .dsq-rollLeave { width:0; } .dsq-rollUp > :first-child, .dsq-rollDown > :last-child { display:none; } .dsq-meterFill, .dsq-chevron { transition:none !important; } }
`;

    // ---------------------------------------------------------------------
    // Components
    // ---------------------------------------------------------------------

    // Room the pace card needs above a row: its height plus the gap.
    const HOVER_CARD_SPACE = 64;

    function WindowRow({ window: item, metric, now, measuredAt, locale, t }) {
      const [hovered, setHovered] = useState(false);
      const [focused, setFocused] = useState(false);
      const [cardBelow, setCardBelow] = useState(false);
      const topRef = useRef(null);
      const label = item.resource === 'mcp' ? item.label.toUpperCase() : item.label;
      const used = clampPercent(item.usedPercent);
      const tone = usageTone(used);
      const shown = displayPercent(used, metric);
      // The figures roll digit by digit to a new value (a reset's 95% to
      // 2%, or a few points between refreshes) while every attribute for
      // assistive technology carries the value they land on.
      const figureText = metric === 'remaining'
        ? t('panel.percentRemaining', { percent: shown })
        : t('panel.percentUsed', { percent: shown });
      const ariaUnit = metric === 'remaining' ? t('unit.remaining', { percent: shown }) : t('unit.used', { percent: shown });
      const hasReset = item.resetAt !== undefined && item.resetAt > now;
      const countdown = hasReset ? formatCountdown(item.resetAt - now, locale) : undefined;
      const resetText = hasReset
        ? `${formatResetTime(item.resetAt, now, locale)}${countdown ? ` (${countdown})` : ''}`
        : undefined;
      // The fill carries the projection on its own: the faint stretch at its
      // end is what gets consumed before the reset at the current pace, and
      // the solid part in front of it is used so far in the Used view or what
      // is left at the reset in the Remaining view. No marker is needed for
      // either edge. The pace is measured as of the snapshot rather than the
      // clock: the numbers were taken then, and an aging snapshot must not
      // read as a slowing pace.
      const pace = hasReset ? paceProjection(used, item.resetAt, item.durationMs, measuredAt) : undefined;
      const segments = pace === undefined ? undefined : fillSegments(used, pace.projected, metric);
      const fillWidth = segments
        ? (segments.solid > 0 ? Math.max(2, segments.solid) : 0)
        : shown === 0 ? 0 : Math.max(2, shown);
      // The figures live in a two-row card shown on hover or focus rather
      // than on the panel itself: usage, and what the pace means for the
      // reset — what it leaves by then, or when the quota runs out if that
      // comes first.
      const runsOut = pace?.exhaustsInMs === undefined ? undefined : formatCountdown(pace.exhaustsInMs, locale);
      const paceText = pace === undefined
        ? undefined
        : runsOut
          ? t('hover.runsOut', { time: runsOut })
          : t('hover.left', { percent: `${Math.round(100 - pace.projected)}%` });
      const hoverRows = [
        [t('hover.usage'), ariaUnit],
        paceText === undefined ? null : [t('hover.pace'), paceText],
      ].filter(Boolean);
      const revealCard = () => {
        const row = topRef.current;
        const panel = row?.closest?.('.dsq-panel');
        // The panel scrolls, so a row near its top edge has no room above.
        const roomAbove = row && panel ? row.getBoundingClientRect().top - panel.getBoundingClientRect().top : Infinity;
        setCardBelow(roomAbove < HOVER_CARD_SPACE);
      };
      // Only a row with a pace to reveal joins the Tab order.
      const hasCard = hoverRows.length > 1;
      return h(
        'div',
        { className: 'dsq-window' },
        (hovered || focused) && hasCard
          ? h(
              'div',
              { className: `dsq-hover ${cardBelow ? 'dsq-hover-below' : 'dsq-hover-above'}`, 'aria-hidden': true },
              hoverRows.map(([key, value]) => h(
                'div',
                { className: 'dsq-hoverRow', key },
                h('span', { className: 'dsq-hoverKey' }, key),
                h('span', { className: 'dsq-hoverVal' }, value),
              )),
            )
          : null,
        h(
          'div',
          {
            className: 'dsq-windowTop', ref: topRef,
            role: hasCard ? 'group' : undefined, 'aria-label': hasCard ? label : undefined,
            tabIndex: hasCard ? 0 : undefined,
            onMouseEnter: () => { revealCard(); setHovered(true); },
            onMouseLeave: () => setHovered(false),
            onFocus: () => { revealCard(); setFocused(true); },
            onBlur: () => setFocused(false),
          },
          h('span', { className: 'dsq-windowLabel' }, label),
          h(
            'div',
            {
              className: 'dsq-meter', role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': shown,
              'aria-label': ariaUnit,
              'aria-valuetext': paceText ? `${ariaUnit} · ${paceText}` : undefined,
            },
            fillWidth > 0
              ? h('div', {
                  className: `dsq-meterFill dsq-fill-${tone}${segments && segments.faint > 0 ? ' dsq-fillLead' : ''}`,
                  style: { width: `${fillWidth}%` },
                })
              : null,
            segments && segments.faint > 0
              ? h('div', {
                  className: `dsq-meterFill dsq-fill-${tone} dsq-fillFaint`,
                  style: { left: `${fillWidth}%`, width: `${segments.faint}%` },
                })
              : null,
          ),
          h('span', { className: 'dsq-windowUsed' }, h(RollingText, { text: figureText, identity: metric })),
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
      // The window numbers date from the snapshot, so the pace is measured then too.
      const measuredAt = typeof snapshot?.fetchedAt === 'number' && Number.isFinite(snapshot.fetchedAt) ? snapshot.fetchedAt : now;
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
            ? h('span', { className: 'dsq-staleTag', title: t('panel.stale'), 'aria-label': t('panel.stale') }, '~')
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
                key: `${item.resource}:${item.label}:${index}`, window: item, metric, now, measuredAt, locale, t,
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
      const providers = Array.isArray(data?.providers) ? data.providers : [];
      const projectedSelection = modelProjection?.next ?? modelProjection?.lastUsed ?? modelProjection?.pending ?? null;
      const activeProviderId =
        typeof projectedSelection?.provider === 'string' && projectedSelection.provider !== ''
          ? projectedSelection.provider
          : typeof data?.defaultProvider === 'string'
            ? data.defaultProvider
            : null;

      // The reading gives its parts up in priority order (COMPACT_ORDER) as
      // the dock narrows, instead of letting the dock clip whatever sits at
      // its right edge. The trigger is measured after every render that may
      // have changed its width, and a part is dropped when the one before it
      // would be cut. Levels only go up between measurements; room coming
      // back starts over from the full reading.
      const [compact, setCompact] = useState(0);
      const [relayout, setRelayout] = useState(0);
      const readingsRef = useRef(null);
      const nameRef = useRef(null);
      const measuredContentRef = useRef(null);
      const hidden = hiddenParts(compact);
      const hasMore = providers.length > 1;
      // The root, and with it the box that sizes the dock, exists under the same condition the render shows it.
      const rootShown = error !== null || (data !== null && providers.length > 0);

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

      // A window's countdown reaching zero makes the figures beside it wrong
      // at once, so fetch again right then rather than at the next poll; the
      // Host treats a snapshot whose window has reset as no longer fresh and
      // honours the per-provider request floor as usual. The margin puts the
      // request past the reset so the Host agrees it has passed. Measured
      // against the clock rather than the `now` state: a reset just passed
      // must drop out at once, or a floor still closed would re-arm this
      // every time the same numbers came back.
      const upcomingReset = nextResetAt(providers, Date.now());
      useEffect(() => {
        if (upcomingReset === undefined || document.visibilityState === 'hidden') return undefined;
        const timer = setTimeout(() => { void load(); }, Math.max(0, upcomingReset - Date.now()) + 100);
        return () => clearTimeout(timer);
      }, [upcomingReset, load]);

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

      useLayoutEffect(() => {
        // Fresh numbers, another provider or the other percentage may need
        // more or less room: start over from the full reading.
        const last = measuredContentRef.current;
        if (last?.data !== data || last.activeProviderId !== activeProviderId || last.metric !== metric) {
          measuredContentRef.current = { data, activeProviderId, metric };
          if (compact !== 0) {
            setCompact(0);
            return;
          }
        }
        const readings = readingsRef.current;
        if (!readings || compact >= COMPACT_ORDER.length) return;
        const name = nameRef.current;
        if (!readingFits(compact, {
          hasMore,
          clipped: readings.scrollWidth > readings.clientWidth,
          nameCut: name !== null && name.scrollWidth > name.clientWidth,
          nameWidth: name?.clientWidth,
        })) {
          setCompact(compact + 1);
        }
      }, [compact, relayout, data, metric, now, error, activeProviderId, hasMore]);

      useEffect(() => {
        if (!rootShown) return undefined;
        // These run outside React's event system, so the re-render would wait
        // for a later task and a frame could paint with the reading clipped;
        // flushSync settles it before the browser paints.
        const settle = (update) => {
          if (typeof flushSync === 'function') flushSync(update);
          else update();
        };
        const restart = () => settle(() => {
          setCompact(0);
          setRelayout((value) => value + 1);
        });
        const remeasure = () => settle(() => setRelayout((value) => value + 1));
        let frame = 0;
        const onResize = () => {
          if (frame) return;
          frame = requestAnimationFrame(() => {
            frame = 0;
            restart();
          });
        };
        window.addEventListener('resize', onResize);
        // A sidebar opening narrows the composer without resizing the window:
        // watch the box that sizes the dock. Room appearing brings the hidden
        // parts back; room leaving only re-measures.
        const host = sizingBox(rootRef.current);
        let observer = null;
        let lastWidth = 0;
        if (host && typeof ResizeObserver !== 'undefined') {
          lastWidth = host.clientWidth;
          observer = new ResizeObserver(() => {
            const width = host.clientWidth;
            if (width === lastWidth) return;
            const grew = width > lastWidth;
            lastWidth = width;
            if (grew) restart();
            else remeasure();
          });
          observer.observe(host);
        }
        return () => {
          window.removeEventListener('resize', onResize);
          if (frame) cancelAnimationFrame(frame);
          observer?.disconnect();
        };
      }, [rootShown]);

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

      const locale = uiLocale(typeof document !== 'undefined' ? document.documentElement.lang : undefined);
      const errorText = humanError(error, t);
      const activeProvider = activeProviderId ? providers.find((provider) => provider.providerId === activeProviderId) : undefined;
      // Keep the current subscription first; other configured providers stay
      // one click away in the panel and behind the +N marker, the first part
      // of the reading to go when the dock narrows.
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
      // The heading's status reads the refresh in progress before the age of
      // the numbers; the action beside it spins for the same interval.
      const refreshLabel = busy ? t('panel.refreshing') : t('panel.refresh');
      const updatedText = busy
        ? t('panel.refreshing')
        : latestSnapshotAt > 0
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
          // Figures roll to a new value; a roll that changed their width re-measures the reading.
          parts.push(h(PercentText, {
            key: key++, value: displayPercent(item.usedPercent, metric), identity: `${provider.id}|${metric}`,
            onSettled: () => setRelayout((value) => value + 1),
          }));
          if (alerting && !hidden.countdown && item.resetAt !== undefined) {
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
            type: 'button', ref: triggerRef, className: 'dsq-trigger', title: open ? undefined : fullTextParts.join('\n'),
            'aria-label': ariaLabel, 'aria-haspopup': 'dialog', 'aria-expanded': open,
            'aria-controls': open ? panelId : undefined,
            onClick: toggle,
          },
          h(QuotaCardIcon, { className: 'dsq-mark' }),
          h(
            'span',
            { className: 'dsq-readings', ref: readingsRef },
            error && providers.length > 0
              ? h('span', { className: 'dsq-dot dsq-bg-warn', title: errorText, 'aria-hidden': true })
              : null,
            providers.length === 0
              ? h(
                  'span',
                  { className: 'dsq-values' },
                  h('span', { className: 'dsq-dot dsq-bg-error', 'aria-hidden': true }),
                  h('span', { className: 'dsq-val' }, errorText ?? t('trigger.unavailable')),
                )
              : h(
                  React.Fragment,
                  null,
                  hidden.name ? null : h('span', { className: 'dsq-providerName', ref: nameRef }, primaryProvider.name),
                  renderSummary(primaryProvider),
                ),
            !hidden.more && providers.length > 1
              ? h('span', { className: 'dsq-more', 'aria-hidden': true }, `+${extraProviders}`)
              : null,
          ),
          hidden.chevron ? null : h(ChevronIcon, { className: 'dsq-chevron', open }),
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
                { className: 'dsq-title' },
                h('span', { className: 'dsq-titleLabel' }, h(QuotaCardIcon, { className: 'dsq-mark' }), h('span', { className: 'dsq-titleText' }, t('panel.title'))),
                h(
                  'span',
                  { className: 'dsq-titleActions' },
                  h('span', { className: 'dsq-updated', role: 'status' }, updatedText),
                  h(
                    'button',
                    {
                      type: 'button', className: 'dsq-iconButton', 'aria-disabled': busy, title: refreshLabel, 'aria-label': refreshLabel,
                      onClick: () => { void manualRefresh(); },
                    },
                    h(RefreshIcon, { className: busy ? 'dsq-spin' : undefined }),
                  ),
                ),
              ),
              h('div', { className: 'dsq-titleRule', 'aria-hidden': true }),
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
        elapsedPercent,
        paceProjection,
        fillSegments,
        nextResetAt,
        rollPlan,
        RollingText,
        PercentText,
        WindowRow,
        ProviderSection,
        COMPACT_ORDER,
        hiddenParts,
        readingFits,
        sizingBox,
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
