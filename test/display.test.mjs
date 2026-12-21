import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { describe, it } from 'node:test';

/**
 * Load the browser module's pure display/preference helpers without rendering
 * React or emulating a DOM. The module loader registration is captured and its
 * factory is called once with minimal React stubs; only pure functions are
 * exercised afterwards.
 */
function loadClient(storage = new Map(), options = {}) {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  let registration;
  const localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => { storage.set(key, String(value)); },
  };
  const ReactStub = options.react ?? {
    createElement: () => undefined,
    Fragment: {},
    useCallback: (fn) => fn,
    useEffect: () => undefined,
    useLayoutEffect: () => undefined,
    useRef: (value) => ({ current: value }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => undefined],
    useId: () => 'test-id',
  };
  const context = {
    __DSH_SUB_QUOTA_TEST__: {},
    window: { __ModuleLoader__: { load(definition) { registration = definition; } }, localStorage, ...options.window },
    ...options.globals,
    require: (name) => (name === 'react' ? ReactStub : { createPortal: () => undefined }),
  };
  vm.createContext(context);
  // Make the context's own globalThis the sandbox object used by the module.
  vm.runInContext(source, context, { filename: 'client.js' });
  assert.equal(registration.id, 'dsh-sub-quota');
  const plugin = registration.factory(context.require);
  assert.deepEqual([...plugin.inject], ['slots', 'locale']);
  return { helpers: context.__DSH_SUB_QUOTA_TEST__, storage, plugin };
}

describe('percentage display preference', () => {
  it('switches between used and remaining while clamping bounds', () => {
    const { helpers } = loadClient();
    assert.equal(helpers.displayPercent(42, 'used'), 42);
    assert.equal(helpers.displayPercent(42, 'remaining'), 58);
    assert.equal(helpers.displayPercent(0, 'remaining'), 100);
    assert.equal(helpers.displayPercent(100, 'remaining'), 0);
    assert.equal(helpers.displayPercent(-5, 'used'), 0);
    assert.equal(helpers.displayPercent(120, 'used'), 100);
    assert.equal(helpers.displayPercent(Number.NaN, 'used'), 0);
  });

  it('defaults to used and persists a normalized remaining choice across reloads', () => {
    const storage = new Map();
    const first = loadClient(storage);
    assert.equal(first.helpers.DEFAULT_PREFERENCES.metric, 'used');
    assert.equal(first.helpers.readPreferences().metric, 'used');
    first.helpers.updatePreferences({ metric: 'remaining' });
    assert.equal(first.helpers.getPreferences().metric, 'remaining');
    assert.deepEqual(JSON.parse(storage.get('dsh-sub-quota.preferences.v1')), { metric: 'remaining' });

    const reloaded = loadClient(storage);
    assert.equal(reloaded.helpers.readPreferences().metric, 'remaining');
    assert.equal(reloaded.helpers.getPreferences().metric, 'remaining');

    reloaded.helpers.updatePreferences({ metric: 'unknown' });
    assert.equal(reloaded.helpers.getPreferences().metric, 'used');
  });

  it('falls back to defaults for corrupt stored JSON', () => {
    const storage = new Map([['dsh-sub-quota.preferences.v1', '{broken']]);
    const { helpers } = loadClient(storage);
    assert.equal(helpers.readPreferences().metric, 'used');
  });
});

describe('window elapsed time and pace', () => {
  it('measures how far the cycle is through its window and clamps both ends', () => {
    const { helpers } = loadClient();
    const hour = 3_600_000;
    const now = 1_700_000_000_000;
    assert.equal(helpers.elapsedPercent(now + 2 * hour, 5 * hour, now), 60);
    assert.equal(helpers.elapsedPercent(now + 5 * hour, 5 * hour, now), 0, 'a window that just opened');
    assert.equal(helpers.elapsedPercent(now, 5 * hour, now), 100, 'a window about to reset');
    assert.equal(helpers.elapsedPercent(now - hour, 5 * hour, now), 100, 'a reset that passed before the snapshot refreshed');
    assert.equal(helpers.elapsedPercent(now + 6 * hour, 5 * hour, now), 0, 'a start in the future (clock skew)');
    assert.equal(helpers.elapsedPercent(now + 3.5 * 86_400_000, 7 * 86_400_000, now), 50, 'a weekly window halfway through');
  });

  it('has no elapsed time without a reset time or a window length', () => {
    const { helpers } = loadClient();
    const now = 1_700_000_000_000;
    const hour = 3_600_000;
    assert.equal(helpers.elapsedPercent(now + 2 * hour, undefined, now), undefined, 'Z.AI MCP pools carry no duration');
    assert.equal(helpers.elapsedPercent(undefined, 5 * hour, now), undefined, 'a provider without a reset time');
    assert.equal(helpers.elapsedPercent(now + 2 * hour, 0, now), undefined);
    assert.equal(helpers.elapsedPercent(now + 2 * hour, -hour, now), undefined);
    assert.equal(helpers.elapsedPercent(now + 2 * hour, Number.NaN, now), undefined);
    assert.equal(helpers.elapsedPercent('soon', 5 * hour, now), undefined);
  });

  it('projects the fill edge to the reset at the current pace', () => {
    const { helpers } = loadClient();
    const hour = 3_600_000;
    const now = 1_700_000_000_000;
    // A 5h window with `elapsed` percent of its time gone.
    const resetIn = (elapsed) => 5 * hour * (1 - elapsed / 100);
    // The helper builds its objects inside the vm realm, so compare fields rather than prototypes.
    const pace = (...args) => JSON.parse(JSON.stringify(helpers.paceProjection(...args) ?? null));
    assert.deepEqual(pace(30, now + resetIn(60), 5 * hour, now), { elapsed: 60, projected: 50 }, '30% used at 60% of the time: half the window will be left over at the reset');
    assert.deepEqual(pace(60, now + resetIn(60), 5 * hour, now), { elapsed: 60, projected: 100 }, 'on pace: the whole window is used up exactly at the reset');
    const overrun = pace(80, now + resetIn(60), 5 * hour, now);
    assert.deepEqual({ elapsed: overrun.elapsed, projected: overrun.projected }, { elapsed: 60, projected: 100 }, '80% used at 60%: the projection overruns the window and pins to its end');
    assert.equal(overrun.exhaustsInMs, 45 * 60_000, 'at 80% an hour the last 20% lasts 45 minutes of the 3 hours left');
    assert.deepEqual(pace(0, now + resetIn(60), 5 * hour, now), { elapsed: 60, projected: 0 }, 'nothing used, nothing projected');
    assert.deepEqual(pace(100, now + resetIn(60), 5 * hour, now), { elapsed: 60, projected: 100 }, 'an exhausted window has no time left to report');
  });

  it('times the overrun only when the pace does not reach the reset', () => {
    const { helpers } = loadClient();
    const hour = 3_600_000;
    const minute = 60_000;
    const now = 1_700_000_000_000;
    const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-3, message ?? `${actual} ≈ ${expected}`);
    const week = 7 * 24 * hour;
    assert.equal(helpers.paceProjection(30, now + week * 0.4, week, now).exhaustsInMs, undefined, 'a pace that leaves room by the reset');
    // 60% used 1h into a 5h window is 60% an hour, so the remaining 40% lasts 40 minutes of the 4 hours left.
    near(helpers.paceProjection(60, now + 4 * hour, 5 * hour, now).exhaustsInMs, 40 * minute);
    assert.equal(helpers.paceProjection(99.9, now + 2.5 * hour, 5 * hour, now).exhaustsInMs, minute, 'never shorter than a minute: the numbers are that old');
  });

  it('withholds a pace until 3% of a live window and 20 minutes have elapsed, or 1% for windows longer than a day', () => {
    const { helpers } = loadClient();
    const hour = 3_600_000;
    const minute = 60_000;
    const now = 1_700_000_000_000;
    const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-6, message ?? `${actual} ≈ ${expected}`);
    // A 20h window is under a day, so 3% applies and is 36 minutes: the share alone decides.
    const h20 = 20 * hour;
    assert.equal(helpers.paceProjection(10, now + h20 * (1 - 0.025), h20, now), undefined, 'too early to be a trend');
    near(helpers.paceProjection(1, now + h20 * (1 - 0.035), h20, now).elapsed, 3.5);
    // A 5h window: 3% is 9 minutes, so the 20-minute floor decides.
    assert.equal(helpers.paceProjection(10, now + 5 * hour - 19 * minute, 5 * hour, now), undefined, 'one long turn does not read as a trend');
    near(helpers.paceProjection(1, now + 5 * hour - 20 * minute, 5 * hour, now).elapsed, 20 / 3);
    const week = 7 * 24 * hour;
    near(helpers.paceProjection(0, now + week * (1 - 0.02), week, now).elapsed, 2, 'a weekly window speaks up after 1%');
    assert.equal(helpers.paceProjection(1, now + week * (1 - 0.009), week, now), undefined, 'but not before that');
    assert.equal(helpers.paceProjection(50, now, 5 * hour, now), undefined, 'a reset that already passed');
    assert.equal(helpers.paceProjection(50, now + 2 * hour, undefined, now), undefined, 'Z.AI MCP pools carry no duration');
    assert.equal(helpers.paceProjection(50, undefined, 5 * hour, now), undefined, 'no reset time');
  });

  it('splits the fill into what stays until the reset and what gets consumed on the way', () => {
    const { helpers } = loadClient();
    const segments = (...args) => JSON.parse(JSON.stringify(helpers.fillSegments(...args)));
    assert.deepEqual(segments(30, 50, 'used'), { solid: 30, faint: 20 }, 'used view: used so far, then the stretch to the projection');
    assert.deepEqual(segments(30, 50, 'remaining'), { solid: 50, faint: 20 }, 'remaining view: what is left at the reset, then what gets consumed');
    assert.deepEqual(segments(80, 100, 'used'), { solid: 80, faint: 20 }, 'a projection that overruns the window consumes the rest of the bar');
    assert.deepEqual(segments(80, 100, 'remaining'), { solid: 0, faint: 20 }, 'nothing stays solid when usage runs out early');
    assert.deepEqual(segments(60, 100, 'remaining'), { solid: 0, faint: 40 }, 'exactly on pace still consumes everything left');
    assert.deepEqual(segments(0, 0, 'used'), { solid: 0, faint: 0 }, 'nothing used at a zero pace: no projection to draw');
  });

  it('finds the earliest reset still ahead across providers, for the fetch at the countdown’s end', () => {
    const { helpers } = loadClient();
    const now = 1_700_000_000_000;
    const window = (label, resetAt) => ({ type: 'window', resource: 'tokens', label, usedPercent: 50, resetAt, durationMs: 1 });
    const providers = [
      { id: 'p1', snapshot: { fetchedAt: now - 1000, items: [{ type: 'balance', symbol: '¥', total: 1, granted: 0 }, window('7d', now + 86_400_000)] } },
      { id: 'p2', snapshot: { fetchedAt: now - 1000, items: [window('5h', now + 600_000), window('30d', now + 3 * 86_400_000)] } },
      { id: 'p3', snapshot: { fetchedAt: now - 1000, items: [window('5h', now - 5)] } },
      { id: 'p4' },
    ];
    assert.equal(helpers.nextResetAt(providers, now), now + 600_000, 'the nearest ahead, across providers');
    assert.equal(helpers.nextResetAt(providers, now + 600_000), now + 86_400_000, 'a reset that just passed drops out');
    assert.equal(helpers.nextResetAt([{ id: 'p3' }, { id: 'p4' }], now), undefined, 'nothing ahead: no fetch to arm');
    assert.equal(helpers.nextResetAt([], now), undefined);
    assert.equal(helpers.nextResetAt(undefined, now), undefined);
  });
});

describe('desktop-friendly localized durations', () => {
  it('uses Chinese only for Chinese locales and English for every other locale', () => {
    const { helpers } = loadClient();
    for (const tag of ['zh', 'zh-CN', 'zh-TW', 'zh-Hans', 'zh-Hant', 'zh-SG', 'ZH_cn', ' zh-HK ']) {
      assert.equal(helpers.uiLocale(tag), 'zh-CN', tag);
    }
    for (const tag of ['en', 'en-US', 'en-GB', 'ja', 'ja-JP', 'es-ES', 'fr-FR', 'de-DE', 'ru-RU', 'pt-BR', 'ko-KR', 'ar', '', '   ', 'zhx', undefined, null]) {
      assert.equal(helpers.uiLocale(tag), 'en', String(tag));
    }
  });

  it('keeps units in English when the client uses a non-Chinese language', () => {
    const { helpers } = loadClient();
    const hour = 3_600_000;
    const englishCountdown = helpers.formatCountdown((24 + 22) * hour, 'en');
    const englishRetry = helpers.formatRetry(42_000, 'en');
    for (const tag of ['ja-JP', 'es-ES', 'fr-FR', 'de-DE', 'ru-RU', 'pt-BR', 'ko-KR']) {
      assert.equal(helpers.formatCountdown((24 + 22) * hour, tag), englishCountdown, tag);
      assert.equal(helpers.formatRetry(42_000, tag), englishRetry, tag);
    }
    for (const tag of ['zh', 'zh-CN', 'zh-TW', 'zh-Hans']) {
      assert.equal(helpers.formatCountdown(45_000, tag), '45 秒', tag);
      assert.equal(helpers.formatRetry(42_000, tag), '42 秒', tag);
    }
  });

  it('keeps updated and reset times in the same language as the interface', () => {
    const { helpers } = loadClient();
    const stamp = Date.UTC(2000, 0, 2, 3, 4);
    const now = Date.UTC(2000, 0, 1, 0, 0);
    for (const tag of ['ja-JP', 'es-ES', 'fr-FR', 'de-DE', 'ru-RU', 'pt-BR', 'en-GB']) {
      assert.equal(helpers.formatUpdatedTime(stamp, tag), helpers.formatUpdatedTime(stamp, 'en'), tag);
      assert.equal(helpers.formatResetTime(stamp, now, tag), helpers.formatResetTime(stamp, now, 'en'), tag);
    }
    for (const tag of ['zh', 'zh-CN', 'zh-TW', 'zh-Hans']) {
      assert.equal(helpers.formatUpdatedTime(stamp, tag), helpers.formatUpdatedTime(stamp, 'zh-CN'), tag);
      assert.equal(helpers.formatResetTime(stamp, now, tag), helpers.formatResetTime(stamp, now, 'zh-CN'), tag);
    }
    assert.notEqual(helpers.formatUpdatedTime(stamp, 'zh-CN'), helpers.formatUpdatedTime(stamp, 'en'));
    assert.notEqual(helpers.formatResetTime(stamp, now, 'zh-CN'), helpers.formatResetTime(stamp, now, 'en'));
  });

  it('gives reset times as a clock time today and a calendar date otherwise, never a weekday', () => {
    const { helpers } = loadClient();
    const local = (...parts) => new Date(...parts).getTime();
    const now = local(2026, 11, 18, 8, 0);
    assert.equal(helpers.formatResetTime(local(2026, 11, 18, 9, 13), now, 'en'), '09:13', 'same day: clock time only');
    assert.equal(helpers.formatResetTime(local(2026, 11, 18, 9, 13), now, 'zh-CN'), '09:13', 'same day in Chinese');
    assert.equal(helpers.formatResetTime(local(2026, 11, 20, 1, 38), now, 'en'), 'Dec 20, 01:38', 'another day: date and clock time');
    assert.equal(helpers.formatResetTime(local(2026, 11, 20, 1, 38), now, 'zh-CN'), '12月20日 01:38', 'another day in Chinese');
  });

  it('formats Chinese days and hours instead of compact 1d22h', () => {
    const { helpers } = loadClient();
    const hour = 3_600_000;
    assert.equal(helpers.formatCountdown((24 + 22) * hour, 'zh-CN'), '1 天 22 小时');
    assert.equal(helpers.formatCountdown(48 * hour, 'zh'), '2 天');
    assert.equal(helpers.formatCountdown((2 * 60 + 58) * 60_000, 'zh-CN'), '2 小时 58 分钟');
    assert.equal(helpers.formatCountdown(2 * hour, 'zh-CN'), '2 小时');
    assert.equal(helpers.formatCountdown(45 * 60_000, 'zh-CN'), '45 分钟');
    assert.equal(helpers.formatCountdown(45_000, 'zh-CN'), '45 秒');
    assert.equal(helpers.formatCountdown(400, 'zh-CN'), '1 秒');
    assert.equal(helpers.formatCountdown(0, 'zh-CN'), undefined);
    assert.equal(helpers.formatCountdown(-1, 'zh-CN'), undefined);
  });

  it('uses proper English plurals and long unit names', () => {
    const { helpers } = loadClient();
    const hour = 3_600_000;
    assert.equal(helpers.formatCountdown((24 + 22) * hour, 'en'), '1 day 22 hours');
    assert.equal(helpers.formatCountdown(48 * hour, 'en'), '2 days');
    assert.equal(helpers.formatCountdown(hour + 60_000, 'en'), '1 hour 1 minute');
    assert.equal(helpers.formatCountdown(2 * hour + 30 * 60_000, 'en'), '2 hours 30 minutes');
    assert.equal(helpers.formatCountdown(45 * 60_000, 'en'), '45 minutes');
    assert.equal(helpers.formatCountdown(45_000, 'en'), '45 seconds');
    assert.equal(helpers.formatCountdown(1000, 'en'), '1 second');
  });

  it('formats retry cooldowns in seconds and minutes verbosely', () => {
    const { helpers } = loadClient();
    assert.equal(helpers.formatRetry(42_000, 'zh-CN'), '42 秒');
    assert.equal(helpers.formatRetry(42_000, 'en'), '42 seconds');
    assert.equal(helpers.formatRetry(90_000, 'zh-CN'), '1 分钟');
    assert.equal(helpers.formatRetry(3 * 3_600_000, 'en'), '3 hours');
  });
});

// A React that builds a plain tree in one render, calling function
// components eagerly; hooks keep their initial values.
const virtualReact = () => ({
    createElement: (type, props, ...children) => (typeof type === 'function'
      ? type(props ?? {})
      : { type, props: props ?? {}, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false) }),
    Fragment: 'Fragment',
    useCallback: (fn) => fn,
    useEffect: () => undefined,
    useLayoutEffect: () => undefined,
    useRef: (value) => ({ current: value }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => undefined],
    useId: () => 'test-id',
  });

describe('window row', () => {
  const hour = 3_600_000;
  const minute = 60_000;
  const now = 1_700_000_000_000;
  const t = (key, params) => `${key}${params ? ` ${JSON.stringify(params)}` : ''}`;
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const hit = find(child, predicate);
      if (hit) return hit;
    }
    return undefined;
  };
  const meter = (tree) => find(tree, (node) => node.props?.role === 'meter');
  const row = (tree) => find(tree, (node) => node.props?.className === 'dsq-windowTop');
  const fiveHourWindow = (usedPercent, resetAt) => ({ type: 'window', resource: 'tokens', label: '5h', usedPercent, resetAt, durationMs: 5 * hour });

  it('reads the pace as what is left by the reset, or as when the quota runs out first', () => {
    const { helpers } = loadClient(new Map(), { react: virtualReact() });
    const render = (item) => helpers.WindowRow({ window: item, metric: 'used', now, measuredAt: now, locale: 'en', t });
    // 60% used 1h into a 5h window is 60% an hour: the last 40% lasts 40 minutes of the 4 hours left.
    assert.equal(meter(render(fiveHourWindow(60, now + 4 * hour))).props['aria-valuetext'], 'unit.used {"percent":60} · hover.runsOut {"time":"40 minutes"}');
    // 30% used 3h in is on pace for 50%: half the window is left by the reset.
    assert.equal(meter(render(fiveHourWindow(30, now + 2 * hour))).props['aria-valuetext'], 'unit.used {"percent":30} · hover.left {"percent":"50%"}');
  });

  it('keeps a row without a pace out of the Tab order and lets one with a pace be focused to show the card', () => {
    const { helpers } = loadClient(new Map(), { react: virtualReact() });
    const render = (item) => helpers.WindowRow({ window: item, metric: 'used', now, measuredAt: now, locale: 'en', t });
    const early = render(fiveHourWindow(30, now + 5 * hour - 10 * minute));
    assert.equal(meter(early).props['aria-valuetext'], undefined, '10 minutes into the window is no trend yet');
    assert.equal(row(early).props.tabIndex, undefined);
    assert.equal(row(early).props.role, undefined);
    const paced = render(fiveHourWindow(30, now + 2 * hour));
    assert.equal(row(paced).props.tabIndex, 0);
    assert.equal(row(paced).props.role, 'group');
    assert.equal(row(paced).props['aria-label'], '5h');
  });

  it('measures the pace at the snapshot, so numbers that age without changing do not look like a slowing pace', () => {
    const { helpers } = loadClient(new Map(), { react: virtualReact() });
    // A snapshot taken 1h into the window with 40% used is 40% an hour and runs out 1.5 hours later.
    const snapshot = { fetchedAt: now - hour, items: [fiveHourWindow(40, now + 3 * hour)] };
    const section = (provider) => helpers.ProviderSection({ provider, active: false, metric: 'used', now, locale: 'en', t });
    assert.equal(meter(section({ name: 'Z.AI', snapshot })).props['aria-valuetext'], 'unit.used {"percent":40} · hover.runsOut {"time":"1 hour 30 minutes"}');
    // Evaluated at the clock instead, 2h in, the same numbers would read as exactly on pace.
    assert.equal(meter(section({ name: 'Z.AI', snapshot: { items: snapshot.items } })).props['aria-valuetext'], 'unit.used {"percent":40} · hover.left {"percent":"0%"}', 'without a fetch time the clock is all there is');
  });
});

describe('figures rolling digit by digit', () => {
  const hour = 3_600_000;
  const now = 1_700_000_000_000;
  const t = (key, params) => `${key}${params ? ` ${JSON.stringify(params)}` : ''}`;
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const hit = find(child, predicate);
      if (hit) return hit;
    }
    return undefined;
  };
  const plain = (plan) => JSON.parse(JSON.stringify(plan ?? null));
  const cells = (plan) => plain(plan.cells.map((cell) => [cell.prev ?? null, cell.curr ?? null, cell.roll]));
  // What a RollingText renders: the text on screen, plus how each column moves.
  // What is on screen in the first frame of a roll: the old digit (the strip starts on it), the new one otherwise.
  const shown = (out) => (typeof out === 'string' ? out : [...out].map((column) => {
    const strip = column.children[0];
    const stack = [...strip.children].map((cell) => cell.children[0]);
    return (/dsq-rollDown/.test(strip.props.className) ? stack.at(-1) : stack[0]) ?? '';
  }).join(''));
  const landed = (out) => (typeof out === 'string' ? out : [...out].map((column) => {
    const strip = column.children[0];
    const stack = [...strip.children].map((cell) => cell.children[0]);
    if (/dsq-rollLeave/.test(column.props.className)) return '';
    return (/dsq-rollUp/.test(strip.props.className) ? stack.at(-1) : stack[0]) ?? '';
  }).join(''));
  const columns = (out) => (typeof out === 'string' ? out : [...out].map((column) => {
    const strip = column.children[0];
    return column.props.className.replace('dsq-roll', '').trim() + '|' + strip.props.className.replace('dsq-rollStrip', '').trim() + '|' + [...strip.children].map((cell) => cell.children[0]).join('/');
  }));

  it('rolls only the digits that change, aligned from the right of the integer part', () => {
    const { helpers } = loadClient();
    const reset = helpers.rollPlan('95%', '2%');
    assert.equal(reset.up, false, 'the number falls');
    assert.deepEqual(cells(reset), [['9', null, true], ['5', '2', true], ['%', '%', false]], 'the tens digit leaves, the units digit rolls, the sign stays');
    assert.deepEqual(plain(reset.cells.map((cell) => cell.prevAt)), [0, 1, 2], 'each column knows where its old character stood');
    const few = helpers.rollPlan('42%', '43%');
    assert.equal(few.up, true);
    assert.deepEqual(cells(few), [['4', '4', false], ['2', '3', true], ['%', '%', false]], 'only the last digit moves');
    const grow = helpers.rollPlan('9%', '12%');
    assert.equal(grow.up, true, 'the number grows');
    assert.deepEqual(cells(grow), [[null, '1', true], ['9', '2', true], ['%', '%', false]], 'a new tens digit arrives');
    assert.deepEqual(plain(grow.cells.map((cell) => cell.prevAt ?? null)), [null, 0, 1]);
    const decimal = helpers.rollPlan('96.4%', '100%');
    assert.deepEqual(cells(decimal), [[null, '1', true], ['9', '0', true], ['6', '0', true], ['.', null, true], ['4', null, true], ['%', '%', false]], 'a hundreds digit arrives, fractions align from the decimal point, which leaves with its digit');
    assert.deepEqual(plain(decimal.cells.map((cell) => cell.prevAt ?? null)), [null, 0, 1, 2, 3, 4]);
    const tenth = helpers.rollPlan('96.4%', '96.5%');
    assert.deepEqual(cells(tenth), [['9', '9', false], ['6', '6', false], ['.', '.', false], ['4', '5', true], ['%', '%', false]]);
  });

  it('replaces text outright when the words around the number differ or nothing is known', () => {
    const { helpers } = loadClient();
    assert.equal(helpers.rollPlan('已用 95%', '已用 2%').up, false, 'the same words let the number roll');
    assert.equal(helpers.rollPlan('95% used', '5% remaining'), undefined, 'another phrase is a replacement, not a roll');
    assert.equal(helpers.rollPlan('95% · 2h', '95%'), undefined);
    assert.equal(helpers.rollPlan('95%', 'n/a'), undefined);
    assert.equal(helpers.rollPlan(undefined, '95%'), undefined, 'the first value has nothing to roll from');
    assert.equal(helpers.rollPlan('95%', '95%'), undefined, 'no change, no roll');
    assert.equal(helpers.rollPlan('a1', 'b1'), undefined, 'words before the number count too');
  });

  // A React whose state persists across renders of one component, so a
  // change derived during render can be seen in the output that follows.
  function rerendering(react) {
    const store = [];
    let index = 0;
    let dirty = false;
    return {
      createElement: (type, props, ...children) => {
        if (typeof type !== 'function') return { type, props: props ?? {}, key: props?.key, children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false) };
        for (let attempt = 0; attempt < 6; attempt += 1) {
          index = 0;
          dirty = false;
          const output = type(props ?? {});
          if (!dirty) return output;
        }
        throw new Error('render did not settle');
      },
      useState: (initial) => {
        const i = index++;
        if (!(i in store)) store[i] = typeof initial === 'function' ? initial() : initial;
        return [store[i], (next) => { store[i] = typeof next === 'function' ? next(store[i]) : next; dirty = true; }];
      },
    };
  }

  it('shows every character as a column of its own, still or rolling, and settles without changing the geometry', () => {
    const react = { ...virtualReact(), ...rerendering() };
    const { helpers } = loadClient(new Map(), { react });
    const settled = [];
    const props = (text, identity = 'a') => ({ text, identity, onSettled: () => settled.push(text) });
    // Through createElement, as React would, so each call is a fresh render with its own hook order.
    const render = (p) => react.createElement(helpers.RollingText, p);
    const still = render(props('95%'));
    assert.equal(shown(still), '95%', 'the first value shows as it is');
    assert.equal(JSON.stringify(columns(still)), JSON.stringify(['||9', '||5', '||%']), 'one column per character, nothing moving');
    assert.equal(JSON.stringify(still.map((column) => column.key)), JSON.stringify([0, 1, 2]));

    const rolling = render(props('2%'));
    assert.equal(shown(rolling), '95%', 'the old digit is still what the first frame shows');
    assert.equal(landed(rolling), '2%', 'and the roll ends on the new one');
    assert.equal(JSON.stringify(columns(rolling)), JSON.stringify(['dsq-rollLeave||9', '|dsq-rollDown|2/5', '||%']), 'the tens digit leaves, the units digit rolls down, the sign stays');
    assert.equal(JSON.stringify(rolling.map((column) => column.key)), JSON.stringify([0, 1, 2]), 'every column keeps its node');
    assert.equal(settled.length, 0);
    // The first strip to finish ends the roll for the whole figure.
    rolling[1].children[0].props.onAnimationEnd();
    assert.deepEqual(settled, ['2%']);
    rolling[0].props.onAnimationEnd();
    assert.deepEqual(settled, ['2%'], 'once only');
    const settledNow = render(props('2%'));
    assert.equal(shown(settledNow), '2%');
    assert.equal(JSON.stringify(columns(settledNow)), JSON.stringify(['||2', '||%']), 'settled: the same columns, each with one cell');
    assert.equal(JSON.stringify(settledNow.map((column) => column.key)), JSON.stringify([0, 1]), 'and the same keys');

    const up = render(props('30%'));
    assert.equal(JSON.stringify(columns(up)), JSON.stringify(['dsq-rollArrive||3', '|dsq-rollUp|2/0', '||%']), 'a tens digit arrives in a new column, the units roll up, the sign stays');
    assert.equal(JSON.stringify(up.map((column) => column.key)), JSON.stringify(['new0', 0, 1]), "the old units column is the one that rolls; the tens column is new");
    up[1].children[0].props.onAnimationEnd();
    assert.deepEqual(settled, ['2%', '30%']);
    // A hundreds digit arrives before two columns that stay or roll in place.
    const hundred = render(props('100%'));
    assert.equal(JSON.stringify(columns(hundred)), JSON.stringify(['dsq-rollArrive||1', '|dsq-rollUp|3/0', '||0', '||%']));
    assert.equal(JSON.stringify(hundred.map((column) => column.key)), JSON.stringify(['new0', 0, 1, 2]));
  });

  it('replaces the text at once for another identity or under reduced motion', () => {
    const still = { ...virtualReact(), ...rerendering() };
    const { helpers } = loadClient(new Map(), { react: still, window: { matchMedia: () => ({ matches: false }) } });
    assert.equal(shown(still.createElement(helpers.RollingText, { text: '95%', identity: 'zai|used' })), '95%');
    assert.equal(shown(still.createElement(helpers.RollingText, { text: '40%', identity: 'kimi|used' })), '40%', "another provider's figure is not a roll");
    assert.equal(JSON.stringify(columns(still.createElement(helpers.RollingText, { text: '40%', identity: 'kimi|used' }))), JSON.stringify(['||4', '||0', '||%']));
    assert.equal(shown(still.createElement(helpers.RollingText, { text: '60%', identity: 'kimi|remaining' })), '60%', 'nor is the other percentage');
    const reducedReact = { ...virtualReact(), ...rerendering() };
    const { helpers: reduced } = loadClient(new Map(), { react: reducedReact, window: { matchMedia: () => ({ matches: true }) } });
    assert.equal(shown(reducedReact.createElement(reduced.RollingText, { text: '95%', identity: 'a' })), '95%');
    assert.equal(shown(reducedReact.createElement(reduced.RollingText, { text: '2%', identity: 'a' })), '2%', 'prefers-reduced-motion shows the new value at once');
    assert.equal(JSON.stringify(columns(reducedReact.createElement(reduced.RollingText, { text: '2%', identity: 'a' }))), JSON.stringify(['||2', '||%']), 'nothing left rolling');
  });

  it('keeps the moving digits out of the reading for assistive technology, which gets the landed value', () => {
    const { helpers } = loadClient(new Map(), { react: virtualReact() });
    const text = helpers.PercentText({ value: 95, identity: 'zai|used' });
    assert.equal(text.type, 'span');
    assert.equal(text.props['aria-hidden'], true);
    assert.equal(shown(text.children), '95%');

    const render = (item) => helpers.WindowRow({ window: item, metric: 'used', now, measuredAt: now, locale: 'en', t });
    const tree = render({ type: 'window', resource: 'tokens', label: '5h', usedPercent: 96.4, resetAt: now + 2 * hour, durationMs: 5 * hour });
    const meter = find(tree, (node) => node.props?.role === 'meter');
    assert.equal(meter.props['aria-valuenow'], 96.4);
    // 96.4% three hours in: the last 3.6% lasts under seven minutes of the two hours left.
    assert.equal(meter.props['aria-valuetext'], 'unit.used {"percent":96.4} · hover.runsOut {"time":"6 minutes"}');
    const figures = find(tree, (node) => node.props?.className === 'dsq-windowUsed');
    assert.equal(shown(figures.children), 'panel.percentUsed {"percent":96.4}', "the row shows the provider's own figure");
  });
});

describe('narrow dock compaction', () => {
  const plain = (value) => JSON.parse(JSON.stringify(value));

  it('gives the parts of the reading up in priority order and never the figures', () => {
    const { helpers } = loadClient();
    assert.deepEqual([...helpers.COMPACT_ORDER], ['more', 'name', 'chevron', 'countdown']);
    const none = { more: false, name: false, chevron: false, countdown: false };
    assert.deepEqual(plain(helpers.hiddenParts(0)), none);
    assert.deepEqual(plain(helpers.hiddenParts(1)), { ...none, more: true }, 'the count of other providers goes first');
    assert.deepEqual(plain(helpers.hiddenParts(2)), { ...none, more: true, name: true }, 'then the provider name');
    assert.deepEqual(plain(helpers.hiddenParts(3)), { ...none, more: true, name: true, chevron: true }, 'then the chevron');
    assert.deepEqual(plain(helpers.hiddenParts(4)), { more: true, name: true, chevron: true, countdown: true }, 'then the countdown');
    assert.deepEqual(plain(helpers.hiddenParts(9)), plain(helpers.hiddenParts(4)), 'levels past the last part clamp');
    assert.deepEqual(plain(helpers.hiddenParts(-1)), none);
    assert.deepEqual(plain(helpers.hiddenParts(Number.NaN)), none);
  });

  it('drops the +N count before the name may ellipsize, then a name with nothing left to read, and never accepts a clipped reading', () => {
    const { helpers } = loadClient();
    assert.equal(helpers.readingFits(0, { hasMore: true, clipped: false, nameCut: false, nameWidth: 70 }), true, 'the full reading');
    assert.equal(helpers.readingFits(0, { hasMore: true, clipped: false, nameCut: true, nameWidth: 60 }), false, 'a name starting to ellipsize means the count has to go first');
    assert.equal(helpers.readingFits(0, { hasMore: false, clipped: false, nameCut: true, nameWidth: 60 }), true, 'with no count to drop, the name may ellipsize');
    assert.equal(helpers.readingFits(1, { hasMore: true, clipped: false, nameCut: true, nameWidth: 60 }), true, 'once the count is gone the name may ellipsize');
    assert.equal(helpers.readingFits(1, { hasMore: true, clipped: false, nameCut: true, nameWidth: 10 }), false, 'a name shrunk to a bare ellipsis is dropped instead');
    assert.equal(helpers.readingFits(1, { hasMore: false, clipped: false, nameCut: true, nameWidth: 24 }), true, 'the smallest readable name still fits');
    assert.equal(helpers.readingFits(0, { hasMore: true, clipped: false, nameCut: false, nameWidth: 15 }), true, 'a short name that fits whole stays at every width');
    assert.equal(helpers.readingFits(2, { hasMore: true, clipped: false, nameCut: false }), true, 'nothing to check about a hidden name');
    for (const level of [0, 1, 2, 3]) {
      assert.equal(helpers.readingFits(level, { hasMore: true, clipped: true, nameCut: false }), false, `level ${level}: something cut off at the edge never fits`);
    }
  });

  it('finds the box that sizes the dock past the slot renderer\'s display: contents anchors', () => {
    const { helpers } = loadClient();
    const el = (clientWidth, parentElement) => ({ clientWidth, parentElement });
    const composer = el(900, null);
    const dock = el(420, composer);
    const root = el(197, el(0, el(0, dock)));
    assert.equal(helpers.sizingBox(root), composer, 'the dock shrink-wraps its pills; the composer root above it is what sizes it');
    const heroColumn = el(700, null);
    const heroSlot = el(197, el(0, el(0, heroColumn)));
    assert.equal(helpers.sizingBox(el(197, heroSlot)), heroColumn);
    assert.equal(helpers.sizingBox(el(197, null)), null, 'nothing to watch without ancestors');
    assert.equal(helpers.sizingBox(el(197, el(0, null))), null, 'a hidden ancestor chain has no box to watch');
    assert.equal(helpers.sizingBox(el(197, el(300, null))), null, 'a lone container has no sizer above it');
  });

  it('renders the reading without its dropped parts, keeping the figures to the last', () => {
    const hour = 3_600_000;
    const minute = 60_000;
    const now = 1_700_000_000_000;
    const windowItem = (label, usedPercent, resetAt, durationMs) => ({ type: 'window', resource: 'tokens', label, usedPercent, resetAt, durationMs });
    const payload = {
      ok: true, defaultProvider: 'zai', refreshing: false,
      providers: [
        { id: 'p1', providerId: 'zai', name: 'Z.AI', loading: false, stale: false, snapshot: { fetchedAt: now, items: [
          windowItem('5h', 85, now + 40 * minute, 5 * hour),
          windowItem('7d', 12, now + 48 * hour, 7 * 24 * hour),
        ] } },
        { id: 'p2', providerId: 'deepseek', name: 'DeepSeek', loading: false, stale: false, snapshot: { fetchedAt: now, items: [] } },
        { id: 'p3', providerId: 'opencode', name: 'OpenCode Go', loading: false, stale: false, snapshot: { fetchedAt: now, items: [] } },
      ],
    };
    const t = (key, params) => `${key}${params ? ` ${JSON.stringify(params)}` : ''}`;
    const text = (node) => typeof node === 'string' || typeof node === 'number'
      ? String(node)
      : (node?.children ?? []).map(text).join('');
    const byClass = (node, className) => {
      if (!node || typeof node !== 'object') return undefined;
      if (node.props?.className === className) return node;
      for (const child of node.children ?? []) {
        const hit = byClass(child, className);
        if (hit) return hit;
      }
      return undefined;
    };
    const render = (compact) => {
      // SubQuota's useState calls in order: preference metric, data, error,
      // open, now, manualBusy, notice, position, compact, relayout.
      const states = [{ metric: 'used' }, payload, null, false, now, false, null, null, compact, 0];
      const react = {
        ...virtualReact(),
        useState: (initial) => [states.length > 0 ? states.shift() : (typeof initial === 'function' ? initial() : initial), () => undefined],
      };
      const { plugin } = loadClient(new Map(), { react });
      let component;
      plugin.apply({
        effect(run) { return run(); },
        locale: { register: () => () => undefined, bind: () => t },
        slots: { inject: (name, register) => register(), register: (options, comp) => { component ??= comp; return () => undefined; } },
      });
      return component({ t, useProjection: () => undefined });
    };

    const full = byClass(render(0), 'dsq-trigger');
    assert.equal(text(byClass(full, 'dsq-providerName')), 'Z.AI');
    assert.equal(text(byClass(full, 'dsq-values')), '85%40 minutes12%', 'an exhausted window shows its percentage and countdown');
    assert.equal(text(byClass(full, 'dsq-more')), '+2');
    assert.ok(byClass(full, 'dsq-chevron'), 'the chevron marks the reading as a control');

    const noCount = byClass(render(1), 'dsq-trigger');
    assert.equal(byClass(noCount, 'dsq-more'), undefined, 'the +N count is the first to go');
    assert.equal(text(byClass(noCount, 'dsq-providerName')), 'Z.AI', 'the name stays while there is room for it');
    assert.ok(byClass(noCount, 'dsq-chevron'));

    const figuresOnly = byClass(render(2), 'dsq-trigger');
    assert.equal(byClass(figuresOnly, 'dsq-providerName'), undefined, 'the name goes before the figures');
    assert.equal(text(byClass(figuresOnly, 'dsq-values')), '85%40 minutes12%', 'every figure is still there');
    assert.ok(byClass(figuresOnly, 'dsq-chevron'));

    assert.equal(byClass(byClass(render(3), 'dsq-trigger'), 'dsq-chevron'), undefined, 'the chevron goes next');
    const last = byClass(byClass(render(4), 'dsq-trigger'), 'dsq-values');
    assert.equal(text(last), '85%12%', 'the countdown goes last; the percentages never do');
  });
});

describe('slot registrations', () => {
  it('shows the reading in the docked composer and below the blank New Session input', () => {
    const { plugin } = loadClient();
    const registrations = [];
    const injections = [];
    const localeRegistrations = [];
    const ctx = {
      effect(run) {
        return run();
      },
      locale: {
        register(namespace, dictionaries) {
          localeRegistrations.push({ namespace, dictionaries });
          return () => undefined;
        },
        bind() {
          return (key) => key;
        },
      },
      slots: {
        inject(name, register) {
          injections.push(name);
          return register();
        },
        register(options, component) {
          registrations.push({ options, component });
          return () => undefined;
        },
      },
    };
    plugin.apply(ctx);
    assert.deepEqual(injections, ['conversation.composer.dock', 'conversation.input.dock']);
    assert.deepEqual(registrations.map(({ options }) => options.name), injections);
    assert.deepEqual(registrations.map(({ options }) => options.id), ['sub-quota', 'sub-quota']);
    assert.equal(typeof registrations[0].component, 'function');
    assert.equal(typeof registrations[1].component, 'function');
    assert.equal(registrations[1].component.name, 'HeroQuotaDock');
    assert.equal(localeRegistrations.length, 1);
    assert.equal(localeRegistrations[0].namespace, 'dsh-sub-quota');
    assert.deepEqual(Object.keys(localeRegistrations[0].dictionaries).sort(), ['en', 'zh']);
    const english = localeRegistrations[0].dictionaries.en;
    const chinese = localeRegistrations[0].dictionaries.zh;
    assert.deepEqual(Object.keys(english).sort(), Object.keys(chinese).sort());
    for (const key of Object.keys(english)) {
      assert.equal(typeof english[key], 'string', key);
      assert.ok(english[key].length > 0, key);
      assert.equal(typeof chinese[key], 'string', key);
      assert.ok(chinese[key].length > 0, key);
      assert.deepEqual(english[key].match(/\{\w+\}/g) ?? [], chinese[key].match(/\{\w+\}/g) ?? [], key);
    }
    assert.equal(registrations[0].options.locale, 'dsh-sub-quota');
    assert.equal(registrations[1].options.locale, 'dsh-sub-quota');
  });
});
