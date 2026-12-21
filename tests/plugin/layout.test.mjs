import test from "node:test"
import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const src = fileURLToPath(new URL("../../src/", import.meta.url))
const IMPORT = /^\s*(import|export)\s+(type\s+)?[^"']*?from\s+["'](\.{1,2}\/[^"']+)["']/gm

async function imports() {
  const found = []
  for (const entry of await readdir(src, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue
    const file = path.join(entry.parentPath, entry.name)
    const text = await readFile(file, "utf8")
    for (const match of text.matchAll(IMPORT)) {
      const target = path.relative(src, path.resolve(path.dirname(file), match[3]))
      found.push({ from: path.relative(src, file), target, typeOnly: Boolean(match[2]) })
    }
  }
  return found
}

const parts = (file) => {
  const [feature, side] = file.split(path.sep)
  return { feature, side }
}

test("every source file sits in a feature's gui or server folder", async () => {
  for (const entry of await readdir(src, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const { side } = parts(path.relative(src, path.join(entry.parentPath, entry.name)))
    assert.ok(side === "gui" || side === "server", path.join(entry.parentPath, entry.name))
  }
})

test("features depend only on themselves, shared code and, from plugin, any feature", async () => {
  for (const { from, target } of await imports()) {
    const a = parts(from)
    const b = parts(target)
    if (a.feature === "plugin" || b.feature === a.feature) continue
    assert.equal(b.feature, "shared", `${from} imports ${target}`)
  }
})

test("gui code imports server code only for types, and server code never imports gui code", async () => {
  for (const { from, target, typeOnly } of await imports()) {
    const a = parts(from)
    const b = parts(target)
    if (a.side === "gui" && b.side === "server") assert.ok(typeOnly, `${from} imports ${target} at runtime`)
    if (a.side === "server") assert.notEqual(b.side, "gui", `${from} imports ${target}`)
  }
})
