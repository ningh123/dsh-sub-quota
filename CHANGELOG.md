# Changelog

English | [简体中文](CHANGELOG.zh-CN.md)

This project follows [Semantic Versioning 2.0.0](https://semver.org/).

## 0.1.0 - 2026-12-18

The first release, built for DSH Desktop 0.3.0-rc.4.

### Added

- **Reading below the input**: Shown in the bottom statistics area in existing conversations and directly below the centered input in a new session before any message is sent. The supported provider selected by the current conversation is shown first; other providers are available through `+N` and the panel.
- **Quota & balance panel**: Summarizes plan windows, reset times, balances, and granted amounts for 9 provider types (OpenCode Go, Z.AI / GLM, Kimi, DeepSeek, Moonshot, MiniMax, Anthropic, OpenAI Codex, and OpenRouter). DeepSeek supports both official account balance and API-key prepaid balance.
- **Refresh and display preferences**: Supports manual refresh, switching between Used and Remaining percentages (saved in the current browser and synced across tabs), stale markers, keeping old readings on failure, and retry countdowns.
- **Reuse DSH configuration**: Read-only reuse of API keys and sign-in states already saved in DSH, with no need to enter another key in the plugin; readings stay inside DSH and the page receives sanitized data only.
- **Update cadence**: Automatic updates about every 5 minutes while the page is visible, with at most one request per provider per minute; activity can trigger one due catch-up check, and that floor still applies while the page is hidden.
- **Bilingual Chinese and English**: The interface detects the client language: Chinese (including regional variants) uses Chinese, and every other language uses English. Interface copy, dates, numbers, and duration units follow the same rule. Documentation is available in both Chinese and English.
- **Installable from the Plugins page**: the npm package `dsh-sub-quota`, listed with a bilingual title, description, and an original icon.

### Compatibility

- DSH: `^0.3.0-rc.4` (verified only on DSH Desktop 0.3.0-rc.4).
- No runtime dependencies and no build step.

For fuller usage instructions, privacy details, and known limitations, see [README](README.md).
