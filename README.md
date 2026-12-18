# opencode-desktop-manager

Personal enhancements for OpenCode Desktop. Built for **OpenCode V2** / Desktop 2.6.x.

This branch (`feature/rune-gui`) replaces the legacy SolidJS GUI with a Rune GUI plugin
(`rune-gui/`, packaged as `dist/gui/`). The server bundle in `dist/index.js` remains
available for existing server modules.

## Features

### Rune GUI

- **Session Manager** — Browse, group by project, search, reopen, and manage sessions from
  the bottom of the sidebar. Favorites and recent sessions are shown in separate sections, with
  expand/collapse controls, per-session actions, and a confirmation flow for deleting
  unfavorited sessions.
- **Session Favorites** — Pin sessions from the session header, the Session Manager, or the
  command palette. Favorites are stored per server.
- **GitHub Copilot Usage** — Check plan, credits, and reset times from the sidebar.
- **WorkBuddy Usage & Check-in** — Track multiple WorkBuddy accounts, balances, credit
  packages, and daily rewards, and check in from the dialog.

### Server modules

- **GitHub Copilot Fusion** — Route Copilot turns through Fusion variants with the existing
  OAuth connection.
- **Provider Proxy** — Optional CONNECT proxy routing service and RPCs.
- **Request Diagnostics** — Per-session request diagnostics service and RPCs.
- **WorkBuddy** — Account auth/provider integration and usage RPCs.

The legacy GUIs for Dock Window, New Window, Model Availability Tester, Provider Proxy,
Right Phrase, and Request Diagnostics are not part of this Rune GUI yet.

## Installation

### Method 1: GitHub Package (Recommended)

Add the repository directly to your OpenCode configuration. In your global
`~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "github:OrekiYuta/opencode-desktop-manager#feature/rune-gui",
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
opencode plugin add github:OrekiYuta/opencode-desktop-manager#feature/rune-gui
```

Windows users who want the stable GUI should keep using
`github:OrekiYuta/opencode-desktop-manager` (without the branch suffix).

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

Favorites are stored per server. Rune keeps its own favorites across plugin updates. The
legacy Electron GUI's favorites are stored separately and aren't imported automatically.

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

# Build the Rune GUI bundle into dist/gui and the server bundle into dist/index.js
npm run compile

# Watch mode for the Rune GUI bundle
npm run dev
```

### Project layout

- `rune-gui/` — Rune GUI plugin source (`plugin.toml`, locale JSON, icons, TypeScript modules).
  `rune-gui/build.mjs` bundles it to CommonJS at `dist/gui/init.js` and copies
  `plugin.toml`, `locales/`, and `icons/` into `dist/gui/`.
- `src/` — Server modules and shared pure modules used by both the server and the Rune GUI
  (for example `src/session-manager/favorites.ts` and `src/session-manager/project-groups.ts`).
- `tests/` — Node unit tests.
- `dist/` — Tracked build output (`dist/index.js` and `dist/gui/`).

The Rune GUI runs in a restricted runtime: it uses CommonJS, has no JSX or global `Intl`,
and renders with synchronous `ui.*` builders. See `AGENTS.md` for details.

### Run Tests

```sh
# Typecheck server and Rune GUI sources
npm run typecheck

# Unit tests
npm test

# Rebuild both bundles
npm run compile
```

## License

[MIT](LICENSE) © 2026 OrekiYuta
