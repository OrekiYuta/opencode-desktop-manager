import { mkdir, readdir, copyFile, rm } from "node:fs/promises"
import { watch } from "node:fs"
import { dirname, join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const source = join(root, "src")
const manifest = join(source, "plugin", "gui")
const output = join(root, "dist", "gui")

// Every `gui/` folder under src/ is copied to dist/gui/src/ with its relative path, so imports
// between them keep working. The manifest, locales and icons sit at the package root.
async function collect() {
  const files = new Map()
  for (const entry of await readdir(source, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    if (!relative(source, path).split(sep).includes("gui")) continue
    const fromManifest = relative(manifest, path)
    const asset = fromManifest === "plugin.toml" || /^(locales|icons)[\\/]/.test(fromManifest)
    if (asset) files.set(fromManifest, path)
    else if (/\.tsx?$/.test(entry.name)) files.set(join("src", relative(source, path)), path)
  }
  return files
}

async function copyGui() {
  const files = await collect()
  const outputFiles = await readdir(output, { recursive: true, withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return []
    throw error
  })
  for (const entry of outputFiles) {
    if (entry.isDirectory()) continue
    const path = join(entry.parentPath, entry.name)
    if (!files.has(relative(output, path))) await rm(path)
  }
  for (const [file, from] of files) {
    const path = join(output, file)
    await mkdir(dirname(path), { recursive: true })
    await copyFile(from, path)
  }
}

await copyGui()
if (process.argv.includes("--watch")) {
  let timer
  let pending = Promise.resolve()
  watch(source, { recursive: true }, (_, path) => {
    if (path && !path.split(/[\\/]/).includes("gui")) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      pending = pending.then(copyGui).catch((error) => console.error(error))
    }, 100)
  })
  console.log("watching src/**/gui")
}
