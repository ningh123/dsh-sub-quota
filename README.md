# dsh-sub-quota · Subscription quota

English | [简体中文](README.zh-CN.md)

Shows the coding-plan usage and prepaid balances of the providers you have already set up in DSH below the message input in DSH Desktop — no extra keys needed. Supports 9 providers: OpenCode Go, Z.AI / GLM, Kimi, DeepSeek, Moonshot, MiniMax, Anthropic, OpenAI Codex and OpenRouter.

Requires **DSH Desktop** `>=0.3.0-rc.4 <1.0.0` (verified on 0.3.0-rc.4 and 0.4.0-rc.2). Current version **0.1.5** — see the [changelog](CHANGELOG.md).

## Install

1. Open the **Plugins** page in DSH Desktop and click **Add plugin**.
2. Type `dsh-sub-quota` and click **Install**.
3. When the installation finishes, click **Enable now**.

Open any conversation and the reading appears below the message box. There is nothing to configure: the plugin uses the providers, keys and sign-ins that already exist in DSH.

**No reading?** Make sure at least one supported provider is set up in DSH with a saved key or a completed sign-in; a new-session window shows it only after you pick a workspace. A red dot with an error means DSH's own quota service could not be reached.

**Update, turn off, uninstall**: click the **Sub quota** card — its **Versions** section updates to a newer release, the switch on the card turns it off, and **Uninstall** on its page removes it.

## Use

- **The reading** shows the usage windows of the provider the current conversation uses (a new session uses DSH's default model), usually a 5-hour and a 7-day window. With several providers configured, a trailing `+N` means N more are available in the panel. Green below 40% used, amber for 40%–79%, red from 80%; a countdown appears when a window is nearly used up (80% or more) or about to reset (within 30 minutes). When the window is too narrow for all of it, the reading gives its parts up in order — the `+N`, then the provider name (ellipsized first), then the chevron and the countdown — and keeps the percentages to the last; the parts come back as the window widens.
- **The Quota & balance panel** opens when you click the reading and lists every configured provider's windows, reset times, balances and granted amounts. The heading carries the last update time and a **refresh** button that updates at once (at most once a minute per provider); **Show percentages** switches between Used and Remaining, and the current browser remembers that choice. Press Esc or click outside to close.
- **Pace on the bar**: each window's bar carries its pace without extra text. The fill ends with a faint stretch for what gets consumed before the reset at the current pace, so a wider faint stretch means a faster pace; the solid part in front of it is what you have used so far (Used view) or what is left at the reset (Remaining view). Hover the row, or Tab to it, for a two-row card: usage, and the pace as what it leaves by the reset — or when it runs out, if that comes first. Pace is measured as of the last refresh, needs a known window length, and appears once 3% of it and at least 20 minutes have elapsed (1% for windows longer than a day), so Z.AI MCP quota shows a plain bar.
- **Automatic updates** about every 5 minutes while the page is visible, and again the moment a window's reset countdown ends; nothing refreshes while it is hidden.
- **Figures roll into place**: when a percentage changes, in the reading and in the panel, only the digits that differ roll — up when the number grows, down when it falls — while the rest stay put.
- **A `~` mark** means the numbers may be out of date: the last refresh failed, the previous numbers were kept, and the panel shows the reason.

## Supported providers

| Provider | What it shows |
| --- | --- |
| OpenCode Go | `5h` and `7d` windows (`30d` when returned) |
| Z.AI / GLM | `5h` and `7d` windows (`TOKENS_LIMIT` on legacy plans, `CREDIT_LIMIT` on V3 plans), MCP quota and tool-call counts, plan level |
| Kimi | the rolling `5h` window, plus the `30d` monthly pool on plans that report one (Kimi no longer has a weekly limit), membership tier, booster balance |
| DeepSeek | Account sign-in: account balance. API key: prepaid balance and granted amount. Shown separately, never merged |
| Moonshot | Prepaid balance and vouchers |
| MiniMax | `5h` and `7d` windows, subscription |
| Anthropic | Account sign-in only; `5h` and `7d` windows |
| OpenAI Codex | Account sign-in only; session / weekly windows, plan type, credits |
| OpenRouter | Available balance |

Custom routes are recognized by route ID or official domain; quota on third-party relays or self-hosted gateways cannot be read (Kimi is the exception — it uses the address you configured).

## Privacy

- Read-only: the plugin reuses the keys and sign-ins already saved in DSH, changes no settings, never signs you in or refreshes tokens, and sends no chat requests.
- Keys and tokens never appear in the reading, the panel, the data sent to the page, or error messages.
- No telemetry, ads or analytics. Readings live only in memory while DSH runs; nothing is written to disk or stored in the browser.
- Quota requests go only to each provider's official billing address (Kimi goes to the address you configured).

## Known limitations

- Verified on DSH Desktop 0.3.0-rc.4 and 0.4.0-rc.2. Later 0.x releases are allowed by the declared range, but may still need a plugin update if DSH changes the interfaces it uses.
- Anthropic and OpenAI Codex support account sign-in only, not API keys; sign in again in DSH when the login expires.
- Provider billing APIs may change or rate-limit; the numbers are for reference only — the official bill prevails.
- When every Moonshot or OpenRouter balance is 0, the panel says the provider returned no usage data instead of `0.00`.
- The reading may fail to load when DSH is reached through a reverse proxy with a path prefix.

## License

MIT © 2026 Ning
