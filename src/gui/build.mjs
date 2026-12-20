import { mkdir, readdir, copyFile, rm } from "node:fs/promises"
import { watch } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const source = fileURLToPath(new URL("./", import.meta.url))
const output = fileURLToPath(new URL("../../dist/gui/", import.meta.url))
const roots = ["src", "locales", "icons", "plugin.toml"]

async function collect(path, files) {
  const entries = await readdir(join(source, path), { withFileTypes: true })
  for (const entry of entries) {
    const relative = join(path, entry.name)
    if (entry.isDirectory()) await collect(relative, files)
    else if (entry.isFile()) files.add(relative)
  }
}

async function copyGui() {
  const files = new Set(["plugin.toml"])
  for (const path of ["src", "locales", "icons"]) await collect(path, files)
  // Copy source as-is. The GUI host resolves modules inside this directory and lowers JSX.
  const outputFiles = await readdir(output, { recursive: true, withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return []
    throw error
  })
  for (const entry of outputFiles) {
    if (entry.isDirectory()) continue
    const path = join(entry.parentPath, entry.name)
    if (!files.has(relative(output, path))) await rm(path)
  }
  for (const file of files) {
    const path = join(output, file)
    await mkdir(dirname(path), { recursive: true })
    await copyFile(join(source, file), path)
  }
}

await copyGui()
if (process.argv.includes("--watch")) {
  let timer
  let pending = Promise.resolve()
  watch(source, { recursive: true }, (_, path) => {
    if (path && !roots.includes(path.split(/[\\/]/)[0])) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      pending = pending.then(copyGui).catch((error) => console.error(error))
    }, 100)
  })
  console.log("watching src/gui")
}
