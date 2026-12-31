# Changelog

English | [简体中文](CHANGELOG.zh-CN.md)

This project follows [Semantic Versioning 2.0.0](https://semver.org/).

## 0.1.5 - 2027-01-01

### Fixed

- **Accept DSH versions below 1.0**: the declared requirement is widened from `^0.3.0-rc.4` to `>=0.3.0-rc.4 <1.0.0`, so upgrading to DSH `0.4.0-rc.2` no longer skips the whole bundle on its version declaration.
- **Read the DSH version at runtime**: DeepSeek official account balance requests no longer send a hardcoded `0.3.0-rc.4` client version. They use the running version supplied by the launcher and fall back to the installation manifest on older launchers without that field. When neither can be read, only the account balance provider shows a localized error instead of inventing a version.

## 0.1.4 - 2026-12-26

### Fixed

- **GLM V3 plans show their quota**: V3 plans report their 5-hour and 7-day windows as `CREDIT_LIMIT` entries, while the Z.AI / GLM adapter only read legacy `TOKENS_LIMIT` entries, so V3 users saw no usage windows. Both types now map to token windows using the same `unit`, `percentage` and `nextResetTime` fields; `TIME_LIMIT` entries remain the separate MCP quota with its tool-call breakdown.
- **Kimi no longer shows its retired weekly limit**: Kimi removed the weekly quota from its coding plans (newer plans never had one), but the usage response still carries the `limit_7d` ratio pool reading zero, and the old top-level `usage` count was also mapped as a `7d` window, leaving a permanent `7d 0%` in the panel and reading. Both weekly fields are now ignored whatever they report. The rolling `5h` window, the `30d` monthly pool on plans that report one, and the booster wallet remain. The membership tier now comes from `/me` alone: when that call fails the tier is simply omitted instead of being inferred from the retired weekly request count.

## 0.1.3 - 2026-12-22

### Added

- **Figures roll digit by digit**: when a window's percentage changes, in the panel and in the reading below the input, only the digits that differ roll — up when the number grows, down when it falls, while the rest stay put, like an odometer; an added digit rolls up into view as its place opens and the place of a removed one closes over it, in the same beat, so the text around the figure glides rather than jumps when the count of digits changes. So a reset's 95% to 2% drops the tens digit and rolls the units, and 42% to 43% moves one digit. Every character, moving or not, is drawn the same way, and a digit giving way to one of another width (the system font's digits are not tabular) has its column glide between the two measured widths in step with the roll, so the figure's width and spacing change smoothly and never jump. Every value changes the same way, whatever caused the refresh. Another provider, the other percentage or a phrase that changes is replaced at once, since nothing moved. The moving digits stay out of the accessibility tree, which gets the final value, and reduced motion shows the value at once.

### Fixed

- **The figures refresh when a window's countdown ends**: a reset used to leave the previous cycle's percentages on screen for up to the five-minute cache. A snapshot whose window has reset is no longer treated as fresh by the Host, so the next poll fetches again and the reading wears the stale mark meanwhile; the page also asks for fresh numbers right as the countdown reaches zero instead of waiting for the next poll. The one-minute per-provider request floor still applies.

## 0.1.2 - 2026-12-19

### Fixed

- **The reading keeps its figures as the window narrows**: the dock used to clip the reading from the right, so a narrow window left only the icon and the `+N` count. The reading now measures itself after every render and gives its parts up in order instead — the `+N` first, then the provider name (ellipsized like the native pills' labels before it goes), then the chevron and the reset countdown — and only ever cuts the percentages as a last resort. The parts come back when the window or the composer widens (window resize or the dock's box resizing) and the order is recomputed whenever fresh numbers arrive.

## 0.1.1 - 2026-12-18

### Added

- **Pace on the bar**: each window's bar ends its fill with a faint stretch for what gets consumed before the reset at the current pace; the solid part in front of it is used so far (Used view) or what is left at the reset (Remaining view). Hovering or tabbing to the row shows a two-row card with usage and what the pace means for the reset: what it leaves by then, or when the quota runs out if that comes first. Pace is measured as of the last refresh, so an aging snapshot does not read as a slowing pace; it needs a window with a known length and appears once 3% of it and at least 20 minutes have elapsed (1% for windows longer than a day). The card drops below the row when the panel's top edge would clip it.

### Changed

- **Matching the dock's own look**: the reading uses the same tertiary text, hover, icon size and one-pixel glyphs as the Token usage and turn pills beside it, and its mark is a square usage card instead of a short wide one. The panel heading follows DSH's stat dialogs — glyph and title at the left, the last update time and an icon-only refresh button at the right, then a hairline rule — and drops the close button (Esc or clicking outside still closes). The provider in use wears DSH's inverted "current" tag, plan and level tags are outlined capsules, and a stale reading shows a bare amber `~` in the dock and a warning capsule in the panel.
- **Reset times**: a calendar date and clock time ("Dec 20, 01:38") instead of a weekday for resets within the week; resets later today still show the clock time alone.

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
