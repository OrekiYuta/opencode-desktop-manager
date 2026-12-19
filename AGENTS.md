# Agent Guide

Instructions for agents working on this repository. Follow them for every feature or fix.

## Branch and release policy

This branch is `feature/rune-gui`, which rewrites the GUI in the Rune Psychoscript
`plugin.toml` format for OpenCode Desktop 2.6.4+ (contract 1.22). Do not merge it into `main` as part of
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

After switching the plugin source, let OpenCode reload it. If the plugin files changed,
accept the desktop trust prompt again before testing the GUI.

### 2. Implement and verify

- Read the surrounding code and follow its existing structure, naming, and style.
- Keep GUI styles scoped to plugin-contributed UI.
- Rune GUI source lives in `rune-gui/src/`. `rune-gui/build.mjs` copies it to `dist/gui/`
  so Desktop loads `src/init.tsx` and local modules directly. Use Rune TSX for views,
  plain `.ts` for logic, and the host's `I18n.Number` / `I18n.Date` helpers for formatting.
- Runtime imports must stay within the GUI package (besides host-provided modules like
  `@opencode/ui`); type-only server imports are fine. Do not import SolidJS or browser APIs.
  Put logic shared with tests in `rune-gui/src/shared/`.
- Titlebar items call `show()` again after any plugin signal fires. Use `view.Memo(key,
  version, fn)` for reactive dialogs/slots and include every reactive dependency in the
  version string.
- A hot reload keeps a memoized node, and the old script's handlers, when its version is
  unchanged. Include a per-load `System.RandomId()` in the version of memos whose other
  inputs can stay the same across reloads.
- For overlay search inputs, request focus with `Layout.Focus(key)`; do not focus an editor
  before the overlay is mounted in Desktop 2.6.4.
- Opening a plugin dialog replaces any other one without calling its `onDismiss`. Register
  cleanup with `hub.onReplaced(id, cleanup)` and record the active dialog with `hub.set(id)`.
- Rune RPC calls have no abort signal. Long server work takes a `System.RandomId()` job ID
  and offers a separate `cancel` method (see `src/generation/jobs.ts`).
- Live checks must never confirm destructive actions such as deleting sessions; open the
  confirmation and cancel it.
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
