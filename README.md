# opencode-desktop-manager

Personal enhancements for OpenCode Desktop. The Rune GUI targets **OpenCode Desktop 2.6.4 or
later** (GUI contract 1.22).

The GUI is a Rune GUI plugin (`rune-gui/`, packaged as `dist/gui/`). The server bundle in
`dist/index.js` remains available for existing server modules.

## Features

### Rune GUI

- **Session Manager** — Browse, group by project, search, reopen, and manage sessions from
  the bottom of the sidebar. Favorites and recent sessions are shown in separate sections, with
  expand/collapse controls, per-session actions, and a confirmation flow for deleting
  unfavorited sessions.
- **Session Favorites** — Pin sessions from the session header, the Session Manager, or the
  command palette. Favorites are stored per server, and favorites from the legacy GUI can be
  imported once.
- **GitHub Copilot Usage** — Check plan, credits, and reset times from the sidebar.
- **WorkBuddy Usage & Check-in** — Track multiple WorkBuddy accounts, balances, credit
  packages, and daily rewards, and check in from the dialog.
- **Provider Proxy** — Choose which model providers use an HTTP CONNECT proxy on the current
  server, test the proxy, and test a provider's models through it.
- **Request Diagnostics** — Review a session's model requests, retries, and failures in a
  session panel.
- **Right Phrase** — Find natural English phrasing, or translate a message and draft
  replies, with the current composer model.
- **Model Availability Tester** — Test enabled chat models and show their latency or failure
  in the model picker for 24 hours.
- **ICA Usage** — Track the weekly spend of each ICA API key from the sidebar.
- **Dock Window** — Move the window to the top-left corner of the main display (macOS and Windows).
- **New Window** — Open another blank window from the bottom of the sidebar.
- **Open session in a new window** — Open the current session in a new window. On macOS one
  click opens the window; elsewhere, open it with File → New Window.

### Server modules

- **GitHub Copilot Fusion** — Route Copilot turns through Fusion variants with the existing
  OAuth connection.
- **Right Phrase** and **Model Availability Tester** — Generation RPCs with cancellation.
- **ICA Usage** — Per-key spend tracking and usage RPCs.
- **Provider Proxy** — CONNECT proxy routing service and RPCs.
- **Request Diagnostics** — Per-session request diagnostics service and RPCs.
- **WorkBuddy** — Account auth/provider integration and usage RPCs.

## Installation

### Method 1: GitHub Package (Recommended)

Add the repository directly to your OpenCode configuration. In your global
`~/.config/opencode/opencode.jsonc`:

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

Clone the repository and reference its local directory in
`~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "/path/to/opencode-desktop-manager"
  ]
}
```

## Use Session Manager

Open **Session Manager** from the bottom of the sidebar or the command palette, or run
`/sessions`. The centered dialog uses 90% of the OpenCode window's width and height.
Favorites and recent sessions are grouped by project. Use the search field to filter by
project, directory, session title, or session ID.

- Use **Open** to switch to a session.
- Use **Favorite** / **Unfavorite** on a card, or the star button in the session header, to
  add or remove a favorite. The header star is outlined when unsaved and solid gold when saved.
- Use **Delete** on a recent session card to delete that session and its children after
  confirming the target server.
- Use **Clear unfavorited** to permanently delete unfavorited, non-archived root sessions
  and their child sessions from the built-in service after confirmation. Session trees that
  contain a favorite are kept. This action is disabled while viewing a remote server.

Favorites are stored per server. Rune keeps its own favorites across plugin updates.

### Import legacy favorites

The legacy Electron GUI stored favorites in its own database. To copy them into the Rune
GUI once on macOS:

1. Run `node scripts/stage-legacy-favorites.mjs` from this repository. It reads only the
   legacy favorites from `~/Library/Application Support/ai.opencode.desktop/drafts.sqlite`
   (read-only) and writes `legacy-favorites.json` to the plugin's data folder. Pass the
   database and folder paths as arguments on other platforms.
2. In OpenCode Desktop, run **Import legacy favorites** from the command palette (or
   `/import-legacy-favorites`). Existing favorites are kept, legacy favorites without a
   server are added to the built-in server, and the staged file is removed afterwards.

## Configure Provider Proxy

Open **Provider Proxy** from the sidebar or the command palette (or run `/provider-proxy`).
Enter an HTTP proxy address without credentials, add the providers whose requests should use
it, and choose **Save changes**. Selections apply to new requests on the current server.

- **Test connection** saves the draft and checks CONNECT and TLS through the proxy for that
  provider without sending a model request.
- **Test selected models** sends real requests for up to 10 models of a saved provider.
- If the saved settings can't be read, routing stays guarded until you confirm a reset.

## View Request Diagnostics

In a session, open **Request Diagnostics** from the **Request diagnostics** button in the
session header, the side panel's **+** (Add tab) menu, or the command palette (or run
`/request-diagnostics`). The panel lists the session's model requests with their retries,
delays and failures, filtered by status. **Clear records** removes the diagnostics without
changing the conversation.

## Use Right Phrase

Open **Right Phrase** from the sidebar or the command palette, or run `/right-phrase` with
optional text to prefill. **Say it** turns Chinese into natural English options in different
tones; **Reply** translates an English message and suggests replies. Copy an option or insert
it into the composer.

Right Phrase uses the composer's current model (or the server default) without creating a
session, so it can't use free models that require sessions or providers routed through
Provider Proxy. It doesn't save a history; your model provider receives the text.

## Test model availability

Open **Model Tester** from the sidebar or the command palette (or run `/test-models`). It
lists the enabled chat models on the current server in collapsed provider groups; expand a
group to see its models in two columns, or search to show every match. The sidebar shows the
number of distinct enabled models. Test one model, the models matching a search, or all of
them; up to three run at a time, and **Cancel tests** stops the run. Tests send a short prompt
and may use provider credits.

Results are kept for 24 hours and shown in the tester. The tester also sends them to the
model picker as badges, but OpenCode Desktop 2.6.4 shows plugin badges only in its full model
dialog. The compact model menu (wide windows with a paid provider connected) and the
narrow-window drawer don't show them. WorkBuddy and proxied providers, and free models that
require a session, are tested in a temporary session that is removed afterwards.

## View ICA Usage

Add each ICA gateway as an OpenCode provider with an HTTPS `baseURL` and connect its API
key. Open **ICA Usage** from the sidebar or the command palette (or run `/ica-usage`). Each
provider has its own column; the sidebar shows each provider's current value.

Usage is the gateway's cumulative `x-litellm-key-spend` for the key (1 credit = 1 USD), read
from OpenCode's own responses. When no recent value is known, the plugin sends one free probe
with `max_tokens: 1`: once if nothing was ever observed, when the dialog opens and the value
is older than 30 minutes, or on **Refresh** (at most once every 30 seconds per provider). If
a probe ever reports a cost, that model is not used again. Keys are sent only to their own
provider's base URL and are never stored; only a key fingerprint and spend values are kept.

The weekly reset is estimated as Monday 00:00 UTC. Weekly usage is the spend since the last
value seen before the reset; it is unknown until a value from the previous week is available,
and marked approximate (≈) when that value is old.

Options (in the plugin's `options` object):

```jsonc
"icaUsage": {
  // Personal weekly limit, for all providers or per provider ID. Without it, no percentage is shown.
  "weeklyLimit": 500,
  // Optional: which providers to show, in order. Detected automatically by default.
  "providers": ["<provider-id>"]
}
```

## Dock a window

On macOS and Windows, click **Dock Window** at the bottom of the sidebar, or run the **Dock
Window** command, to move the window to the top-left corner of the main display without
resizing it. OpenCode Desktop doesn't let plugins move its windows, so on macOS the plugin asks
System Events (the first time, macOS asks to let OpenCode control System Events), and on Windows
it runs a short PowerShell script that moves the window with the Win32 API. A maximized window
is restored first.

## Open a session in a new window

Click **New Window** at the bottom of the sidebar, or run the **New Window** command, to open
another blank window.

Use the **Open session in a new window** button in the session header, or the command of the
same name. On macOS the plugin chooses **File → New Window** for you through System Events and
the new window opens the session; the first time, macOS asks to let OpenCode control System
Events. If that isn't allowed, or on Windows and Linux, a notification asks you to choose
**File → New Window** (⇧⌘N, or Ctrl+Shift+N) yourself. The request expires after 60 seconds
and can be cancelled from its notification.

## View Copilot Usage

1. Connect GitHub Copilot in OpenCode and make the intended connection active.
2. In OpenCode Desktop, click **GitHub Copilot Usage** at the bottom of the sidebar, or search for
   **Open GitHub Copilot Usage** in the command palette (or run `/copilot-usage`).
3. The dialog checks for updated data every five minutes while the plugin is loaded and
   offers **Refresh**. Successful responses are cached for 60 seconds; requests are limited
   to one every 15 seconds per active connection, with longer backoff when GitHub requests
   it. A snapshot older than one hour, or retained after an unsuccessful refresh, is marked
   stale.

The GitHub username is fetched separately and may be unavailable even when usage is
available. Credit values and percentages are shown only when the response establishes a
token-billed, finite quota. Unlimited, non-token-billed, missing or unrecognized fields are
not treated as AI credits. Dates are displayed with the plugin's locale formatters in the
local time zone.

The GUI plugin API is experimental; button placement and compatibility depend on the
Desktop release. Usage is for the active account, not the current conversation. The
endpoint and field meanings are based on observed responses and may differ by plan; they are
not a stable GitHub public API.

## View WorkBuddy Usage

Open **WorkBuddy Usage** from the bottom of the sidebar or the command palette (or run
`/workbuddy`). The dialog uses the same sizing as Session Manager and shows the connected
accounts side by side when they fit. It shows total remaining credits, plan base and
platform reward credit summaries, reward package details with valid/expired tabs, and
daily check-in status. Use **Check In All Accounts** to claim available daily rewards for
all eligible accounts. Data refreshes every five minutes and can be refreshed manually.

## Development & Build

Requires Node.js (v20+) and an OpenCode Desktop 2.6.x release supporting the Rune GUI
plugin API.

```sh
# Install dependencies
npm install

# Copy the Rune GUI sources into dist/gui and build the server bundle into dist/index.js
npm run compile

# Copy Rune GUI changes on save
npm run dev
```

### Project layout

- `rune-gui/` — GUI source, including the manifest, Rune TSX views, pure TypeScript modules
  (`rune-gui/src/shared/`), locales, and icons. `rune-gui/build.mjs` copies them into
  `dist/gui/` unchanged; OpenCode loads `src/init.tsx` and its local modules from that
  package.
- `src/` — Server modules.
- `scripts/` — One-time maintenance scripts, such as the legacy favorites export.
- `tests/` — Node unit tests.
- `dist/` — Tracked build output (`dist/index.js` and `dist/gui/`).

Rune TSX renders native OpenCode nodes and has no DOM or global `Intl`. View callbacks
are synchronous. Use `I18n` for localized formatting and host services for async work.

### Run Tests

```sh
# Typecheck server and Rune GUI sources
npm run typecheck

# Unit tests
npm test

# Refresh the GUI package and server bundle
npm run compile
```

## License

[MIT](LICENSE) © 2026 OrekiYuta
