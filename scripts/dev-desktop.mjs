// Launch OpenCode Desktop with dist/gui as a dev plugin folder, so changes skip the trust
// prompt and hot reload, while src/**/gui is copied into dist/gui on save.
import { spawn, spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const gui = fileURLToPath(new URL("../dist/gui/", import.meta.url))
const defaults = {
  darwin: "/Applications/OpenCode.app/Contents/MacOS/OpenCode",
}
const desktop = process.env.OPENCODE_DESKTOP ?? defaults[process.platform]

if (!desktop || !existsSync(desktop)) {
  console.error("OpenCode Desktop not found. Set OPENCODE_DESKTOP to its executable path.")
  process.exit(1)
}

const initial = spawnSync(process.execPath, ["scripts/build-gui.mjs"], { cwd: root, stdio: "inherit" })
if (initial.status !== 0) process.exit(initial.status ?? 1)

const watcher = spawn(process.execPath, ["scripts/build-gui.mjs", "--watch"], { cwd: root, stdio: "inherit" })
const app = spawn(desktop, ["--plugin-dir", gui, "--plugin-hot"], { cwd: root, stdio: "inherit" })

const stop = () => {
  watcher.kill()
  app.kill()
}
process.on("SIGINT", stop)
process.on("SIGTERM", stop)
app.on("exit", (code) => {
  watcher.kill()
  process.exit(code ?? 0)
})
watcher.on("exit", (code) => {
  if (code) app.kill()
})
