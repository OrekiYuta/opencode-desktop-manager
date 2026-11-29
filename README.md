# opencode-desktop-manager

A session management, favorites, Copilot Fusion router, and bilingual writing plugin for **OpenCode V2**.

## Features

- **GitHub Copilot Fusion Support (Server Plugin):**
  - Registers the `github-copilot/fusion` model with variants (`#standard`, `#high`, `#max`).
  - Seamlessly routes conversation turns via GitHub Copilot's `/auto` routing endpoint using your existing Copilot OAuth connection.
  - Automatically manages sticky sessions, anchor model degradation, and session token caching.
- **GitHub Copilot Usage (Desktop + Server Plugin):**
  - Opens an account-wide usage dialog from the titlebar next to Session Manager or from the command palette.
  - Shows the GitHub username when available, Copilot plan, AI credits, reset and snapshot times, and a manual refresh button. Values that cannot be verified are shown as unavailable.
  - Uses the active OpenCode GitHub Copilot OAuth connection on the server. It queries GitHub's internal `copilot_internal/user` endpoint and the authenticated GitHub user endpoint; no model request is made. Credentials and raw responses are never sent to the GUI.
  - GitHub's internal endpoint is undocumented and may change; its credit fields have not been verified for every Copilot plan. Data may be delayed or temporarily unavailable. The dialog labels stale data and authorization or network failures.
- **Model Tester (GUI Plugin):**
  - Instant latency and functional testing for all enabled models directly inside OpenCode's Model Settings dialog.
  - Visual badges with latency metrics, status tooltips, and re-test capabilities.
- **Right Phrase (GUI Plugin):**
  - **Say it:** Turns Chinese into five natural English expressions ordered from casual to formal, each with a short tone note.
  - **Reply:** Translates a received English message into Chinese and suggests five English replies with their Chinese meanings.
  - Opens from the titlebar or the command palette (`/right-phrase`). Uses the model and variant currently selected in the session composer; without an open session it uses the OpenCode service default.
  - Generates only on request, supports cancellation and a timeout, and never sends anything automatically. Results can be copied or inserted into the composer for review.
  - Does not save history and does not read the current conversation, project files, or clipboard.
- **New Window (GUI Plugin):**
  - Adds a **New Window** button in the titlebar beside **Session Manager**, plus a **New Window** command in the command palette.
  - Triggers the desktop app's built-in `Ctrl+Shift+N` (`Cmd+Shift+N` on macOS) action, so several sessions can run side by side, one per window.
  - Replays the app's own shortcut instead of using private window APIs.
- **Session Manager (GUI Plugin):**
  - **Session Header (☆ / ★):** Click **☆ Favorite this session** in the timeline header to save the session. The button toggles to **★ Favorited**; click again to unfavorite. Compact headers show only the star. Each session tracks its own state.
  - **Titlebar Entry:** A persistent **Session Manager** button in the window titlebar opens the floating manager dialog directly, without navigating to Settings.
  - **Collapsible Project Groups:** Favorites and recent sessions are grouped by their detected repository or workspace directory. Each group shows the project name, root directory, and session count.
    - Recent sessions start **collapsed** by default to reduce clutter.
    - Favorite sessions start **expanded** by default.
    - **Expand all projects** and **Collapse all projects** buttons allow fast bulk toggling.
  - **Quick Search:** Live search filters by project name, directory path, session title, and session ID. Matching groups automatically expand. Clearing the search restores previous fold states.
  - **Split-Pane Layout:** Favorites appear in a left pane and recent sessions in a wider right pane. Both panes scroll independently, and the layout falls back to stacked sections on narrower dialogs or windows.
  - **Open Recent Sessions:** Each recent session card has an **Open** button beside **Favorite** and **Delete**. It switches the desktop app to that session and closes the manager, using the same availability check as opening a favorite.
  - **Session Cards:** Cards adapt to the available pane width. Favorite cards offer **Open** and **Unfavorite**; recent cards offer **Open**, **Favorite**, and **Delete**. **Unfavorite only removes the entry—it never deletes actual chat history**.
  - **Cross-Project Cleanup with Confirmation:** Bulk delete unpinned, non-archived root sessions and their child sessions across projects with safety confirmation. Favorites are strictly protected.
  - **Seamless Migration:** Automatically imports past bookmarks and pins from legacy `opencode-ui-manager` stores if present.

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
to verify the model tester against the OpenCode 2.3 dialog/settings DOM structure.
The fixture uses a mock model service and covers centered/responsive sizing, scoped
badges and controls, search updates, cancellation, and plugin cleanup.

## License

[MIT](LICENSE) © 2026 OrekiYuta
