import { execFileSync } from "node:child_process"
import { mkdirSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// Copies the legacy Electron GUI's favorites into the Rune plugin's data folder, where the
// "Import legacy favorites" command reads them once. Nothing else is read or written.
const support = join(homedir(), "Library", "Application Support")
const defaultLegacy = join(support, "ai.opencode.desktop", "drafts.sqlite")
const defaultData = join(support, "rune-opencode.stable", "plugin-data", "opencode-desktop-manager")
const args = process.argv.slice(2)
if (args.includes("--help") || args.length > 2 || (process.platform !== "darwin" && args.length !== 2)) {
  console.log("Usage: node scripts/stage-legacy-favorites.mjs [legacy-drafts.sqlite [plugin-data-directory]]")
  console.log("The defaults are the macOS legacy Desktop database and the stable Rune plugin data folder.")
  process.exit(args.includes("--help") ? 0 : 2)
}

try {
  const database = realpathSync(args[0] ?? defaultLegacy)
  const outputDir = args[1] ?? defaultData
  if (!statSync(database).isFile()) throw new Error("The legacy database is not a file")
  // Only the two known favorite rows are read; the database is opened read-only.
  const rows = JSON.parse(execFileSync("sqlite3", ["-batch", "-readonly", "-json", database, `
    SELECT value FROM state WHERE name = 'opencode.global.dat'
    AND key IN ('plugin.opencode-desktop-manager.state', 'plugin.opencode-ui-manager.state')
    ORDER BY (key = 'plugin.opencode-desktop-manager.state') DESC;
  `], { encoding: "utf8", timeout: 5_000, maxBuffer: 2 * 1024 * 1024 }).trim() || "[]")
  const favorites = rows.flatMap(({ value }) => {
    const stored = JSON.parse(value)
    if (!Array.isArray(stored?.pinned)) throw new Error("Unrecognized legacy favorites format")
    return stored.pinned.filter((entry) => entry && typeof entry === "object")
      .map(({ id, title, server, projectID, directory }) => ({ id, title, server, projectID, directory }))
  })
  if (!favorites.length) {
    console.log("No legacy favorites found.")
  } else {
    mkdirSync(outputDir, { recursive: true, mode: 0o700 })
    const output = join(outputDir, "legacy-favorites.json")
    writeFileSync(output, JSON.stringify(favorites), { mode: 0o600, flag: "wx" })
    console.log(`Staged ${favorites.length} legacy favorite(s) in ${output}.`)
    console.log("Run \"Import legacy favorites\" from the OpenCode Desktop command palette to finish.")
  }
} catch (error) {
  console.error(error?.code === "EEXIST"
    ? "An export is already staged. Import it in OpenCode Desktop before staging another."
    : "Could not stage legacy favorites. Check the database and plugin data paths.")
  process.exitCode = 1
}
