# Agent Guide

Instructions for agents working on this repository. Follow them for every feature or fix.

## Branch and release policy

This branch is `feature/rune-gui`, which rewrites the GUI in the Rune Psychoscript
`plugin.toml` format for OpenCode Desktop 2.6.x. Do not merge it into `main` as part of
normal work on this branch; push to `feature/rune-gui`.

- On this branch, the installed macOS plugin config uses
  `github:OrekiYuta/opencode-desktop-manager#feature/rune-gui`.
- Windows and `main` stay on the published package
  `github:OrekiYuta/opencode-desktop-manager`.
- When this branch is later merged into `main`, update this guide and the README back to the
  main-only workflow.

## Development Workflow

### 1. Preview from the local checkout

Before changing code, point the plugin entry in your global OpenCode config
(`~/.config/opencode/opencode.jsonc`) at this repository's local directory instead of
the GitHub package. This makes every rebuild show up in the desktop app without a
release, which is required for previewing GUI changes.

```jsonc
{
  "plugins": [
    {
      "package": "<path-to-local-checkout>",
      "options": {
        "timeoutMs": 40000,
        "route": "conversation"
      }
    }
  ]
}
```

Use a relative or placeholder path in documentation and commits. Never commit a
machine-specific absolute path, and never add credentials to the config or to
`.git/config` remote URLs.

Restart OpenCode after switching the plugin source so the new bundle is loaded. If the
plugin files changed, accept the desktop trust prompt again before testing the GUI.

### 2. Implement and verify

- Read the surrounding code and follow its existing structure, naming, and style.
- Keep GUI styles scoped to plugin-contributed UI.
- Rune GUI source lives in `rune-gui/src/` and is bundled by `rune-gui/build.mjs` to
  `dist/gui/`. The Rune runtime uses CommonJS (`module.exports`), has no JSX, and has no
  global `Intl`; use the provided `I18n.Number` / `I18n.Date` helpers and `ui.*` builders.
- Reuse pure shared modules from `src/` where appropriate, but do not import SolidJS or
  browser-only modules into the Rune GUI.
- Titlebar items call `show()` again after any plugin signal fires. Use `view.Memo(key,
  version, fn)` for reactive dialogs/slots and include every reactive dependency in the
  version string.
- Rebuild before previewing: `npm run compile`.
- For visual checks, run the desktop app from the local checkout and verify the relevant
  dialog, including narrow/wide layouts when changing responsive styles.
- Before committing, all of these must pass:
  - `npm run typecheck`
  - `npm test`
  - `npm run compile`

`dist/` is tracked, so always commit the rebuilt `dist/gui/` files and `dist/index.js`
together with the source.

### 3. Commit and push

Use Conventional Commits, matching the existing history:

```
feat(session-manager): add session cards and open actions
fix(gui): add padding-top to toolbar row to prevent top border clipping
style(session-manager): clarify project and session hierarchy
```

- Format: `type(scope): summary`.
- Common types: `feat`, `fix`, `style`, `refactor`, `docs`, `test`, `chore`.
- Use the affected area as the scope, for example `session-manager`, `gui`,
  `right-phrase`, or `copilot-usage`.
- Write the summary in the imperative mood, lowercase, with no trailing period.
- Keep the subject short; put details in the body when needed.
- Stage only the files that belong to the change.
- Push to `origin/feature/rune-gui` with the repository's existing credentials. Do not
  rewrite the remote URL to embed a token.

### 4. Finish the release

Pushing is not the end of the task. After the push succeeds:

1. Restore the plugin entry in `~/.config/opencode/opencode.jsonc` to the branch package:
   `github:OrekiYuta/opencode-desktop-manager#feature/rune-gui`.
2. Refresh the installed plugin (use the OpenCode Desktop bundled CLI if `opencode` on
   PATH is older than the app):

   ```sh
   opencode plugin update "github:OrekiYuta/opencode-desktop-manager#feature/rune-gui"
   ```

3. Confirm the working tree is clean and the local config no longer points at a
   development path.

Only then is the feature complete. If the push fails, stop and report it instead of
restoring the config, so the local preview keeps working.
