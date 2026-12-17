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
function loadClient(storage = new Map()) {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  let registration;
  const localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => { storage.set(key, String(value)); },
  };
  const ReactStub = {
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
    window: { __ModuleLoader__: { load(definition) { registration = definition; } }, localStorage },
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
