# opencode-desktop-manager

Personal enhancements for OpenCode Desktop that make everyday use smoother. Built for **OpenCode V2**.

## Features

- **Session Manager** — Browse, group, search, and reopen sessions from a titlebar dialog.
- **Session Favorites** — Pin important sessions and migrate earlier bookmarks.
- **GitHub Copilot Fusion** — Route Copilot turns through Fusion variants with the existing OAuth connection.
- **GitHub Copilot Usage** — Check plan, credits, and reset times from the titlebar.
- **ICA Usage** — Track weekly spend of each IBM ICA API key from the titlebar.
- **WorkBuddy Usage & Check-in** — Track multiple WorkBuddy accounts, credits, and daily rewards.
- **Model Availability Tester** — Measure latency and availability of enabled models in Model Settings.
- **Right Phrase** — Generate English phrasing and reply drafts from the titlebar.
- **New Window** — Open another desktop window using the app's native menu action on macOS and shortcut on Windows/Linux.
- **Dock Window** — Move the current window to the top-left corner of the primary display.
- **Provider Proxy** — Select providers whose model requests should use an HTTP CONNECT proxy.

## Installation

### Method 1: GitHub Package (Recommended)

Add the repository directly to your OpenCode configuration. In your global `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "github:OrekiYuta/opencode-desktop-manager",
      "options": {
        "timeoutMs": 40000,
        "route": "conversation"
      }
    }
  ]
}
```

Or install via OpenCode CLI:

```sh
opencode plugin add github:OrekiYuta/opencode-desktop-manager
```

### Method 2: Local Directory

Clone the repository and reference its local directory in `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/path/to/opencode-desktop-manager"
  ]
}
```

## View Copilot Usage

1. Connect GitHub Copilot in OpenCode and make the intended connection active.
2. In OpenCode Desktop, click **GitHub Copilot Usage** beside **Session Manager**, or search for **Open GitHub Copilot Usage** in the command palette.
3. The dialog checks for updated data every five minutes while open and offers **Refresh**. Successful responses are cached for 60 seconds; requests are limited to one every 15 seconds per active connection, with longer backoff when GitHub requests it. A snapshot older than one hour, or retained after an unsuccessful refresh, is marked stale.

The GitHub username is fetched separately and may be unavailable even when usage is available. Credit values and percentages are shown only when the response establishes a token-billed, finite quota. Unlimited, non-token-billed, missing or unrecognized fields are not treated as AI credits. Dates are displayed in the local time zone.

The GUI plugin API is experimental; button placement and compatibility depend on the Desktop release. Usage is for the active account, not the current conversation. The endpoint and field meanings are based on observed responses and may differ by plan; they are not a stable GitHub public API.

## View ICA Usage

1. Add each IBM ICA gateway as an OpenCode provider with an HTTPS `baseURL` on `api.servicesessentials.ibm.com` (Global) or `api.<region>.ica.ibm.com`, and connect its API key.
2. Click **ICA Usage** in the titlebar, or search for **Open ICA Usage** in the command palette. Each provider has its own column.

Usage is the gateway's cumulative `x-litellm-key-spend` for the key (1 credit = 1 USD), read from OpenCode's own ICA responses. When no recent value is known, the plugin sends one free probe (`ibm/granite-4-h-small`, `max_tokens: 1`, or another zero-cost chat model): once if nothing was ever observed, when the dialog opens and the value is older than 30 minutes, or on **Refresh** (at most once every 30 seconds per provider). If a probe ever reports a cost, that model is not used again. Keys are sent only to their own provider's base URL and are never stored; only a key fingerprint and spend values are kept.

The weekly reset is estimated as Monday 00:00 UTC. Weekly usage is the spend since the last value seen before the reset; it is unknown until a value from the previous week is available, and marked approximate (≈) when that value is old. Only spend through these keys is counted, from any machine or tool; other keys, web chat and team usage are excluded.

Options (in the plugin's `options` object):

```jsonc
"icaUsage": {
  // Personal weekly limit, for all providers or per provider ID. Without it, no percentage is shown.
  "weeklyLimit": 500,
  // Optional: which providers to show, in order. Detected automatically by default.
  "providers": ["ibm-ica-cpa-ctl", "IBM-ICA 2.0"]
}
```

## Use Provider Proxy

Open **Provider Proxy** from the titlebar or command palette, enter an HTTP proxy origin, add configured providers from the dropdown, and save. Unselected providers use their normal route. Selected model requests are sent through a local relay and the configured HTTP CONNECT proxy; a proxy failure does not trigger a direct retry. Remove a provider and save to restore the normal route for future requests. Google Gemini's direct route may be unavailable in some regions; the dialog links to Google's region list.

Only HTTP proxy URLs without credentials, paths, or query strings are supported. After saving, test the provider connection, then select up to ten models to test individually. The connection test performs CONNECT and TLS only; it sends no prompt or API key. It uses configured HTTPS endpoints or the known Google endpoint and reports unresolved endpoints rather than guessing. A successful connection does not verify credentials, model access, or regional availability. Model tests send a fixed prompt in temporary sessions, may incur charges, and attempt to remove those sessions afterward; cleanup failures are reported. WebSocket model requests for selected providers are blocked. Providers with incompatible request signing, non-HTTPS endpoints, or plugins that change network requests may not work with this mechanism. This setting is not a system-wide proxy and does not route unrelated traffic, tools, authentication, or provider metadata.

The dropdown shows providers with enabled chat models in OpenCode's current inventory; a provider without such a model will not appear, and inclusion does not guarantee its credentials or network connection work. The inventory can change during startup; reopen the dialog if a newly configured provider is missing. Previously selected providers that disappear can still be removed. If saved settings cannot be read, the dialog offers an explicit reset; confirming it erases the selection and restores normal routing, which can be direct.

Copilot Fusion is unavailable while GitHub Copilot is selected for proxying: its separate routing service does not use the model request hook. Choose another Copilot model or remove GitHub Copilot from the selection. Third-party plugins that send requests outside OpenCode's model hooks can bypass this setting; do not rely on it as a system-wide network isolation guarantee.

## Use Right Phrase

1. Open a session, then click **Right Phrase** in the titlebar or search for **Open Right Phrase** in the command palette. You can also run `/right-phrase <text>`.
2. Choose **Say it** to rewrite Chinese into English, or **Reply** to translate received English and draft replies.
3. Select **Generate phrases** or **Generate replies**. To change models, use the session composer before generating. Free models cannot be used for this feature, so switch to another model first.
4. Copy any result, or select **Insert** to place it in the composer. Nothing is sent automatically.

The selected provider receives the text you submit. The plugin keeps no history and does not read the session, files, or clipboard on its own. Generation is cancelled when the dialog closes, and a 45-second timeout prevents a stuck request.

## Development & Build

Requires Node.js (v20+) and an OpenCode Desktop release supporting the V2 GUI plugin API.

```sh
# Install dependencies
npm install

# Build CommonJS bundle for OpenCode Desktop
npm run compile

# Watch mode for local development
npm run dev
```

### Run Tests

```sh
# Typecheck
npm run typecheck

# Unit tests
npm test

# Launch browser UI fixture
npm run test:ui
```

Open `http://127.0.0.1:5188/tests/model-availability-tester/model-tester.html` and click **Run regression checks**
to verify the model availability tester against the OpenCode 2.3 dialog/settings DOM structure.
The fixture uses a mock model service and covers centered/responsive sizing, scoped
badges and controls, search updates, cancellation, and plugin cleanup.

## License

[MIT](LICENSE) © 2026 OrekiYuta
