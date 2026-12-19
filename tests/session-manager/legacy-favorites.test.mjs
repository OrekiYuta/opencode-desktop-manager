import { test } from "node:test"
import assert from "node:assert/strict"
import { mergeLegacyFavorites, parseLegacyFavorites } from "../../rune-gui/src/shared/legacy-favorites.ts"

test("legacy entries without a server stay on the built-in server", () => {
  const raw = JSON.stringify([
    { id: "ses_local", title: "Saved", projectID: "project", directory: "/repo" },
    { id: "ses_remote", title: "Remote", server: "https://remote.example" },
    { id: "ses_builtin", title: "Built-in", server: "local" },
  ])
  assert.deepEqual(parseLegacyFavorites(raw), [
    { id: "ses_local", title: "Saved", projectID: "project", directory: "/repo" },
    { id: "ses_remote", title: "Remote", server: "https://remote.example" },
    { id: "ses_builtin", title: "Built-in" },
  ])
})

test("malformed entries are skipped and a malformed export is rejected", () => {
  assert.deepEqual(parseLegacyFavorites(JSON.stringify([null, 1, { title: "no id" }, { id: " " }, { id: "x".repeat(300) }, { id: "ok", title: 3 }])), [
    { id: "ok", title: "" },
  ])
  assert.throws(() => parseLegacyFavorites("{}"))
  assert.throws(() => parseLegacyFavorites("not json"))
  assert.throws(() => parseLegacyFavorites(JSON.stringify(Array.from({ length: 5_001 }, (_, id) => ({ id: `${id}` })))))
})

test("merging keeps current favorites first and skips duplicates per server", () => {
  const existing = [{ id: "a", title: "Current" }, { id: "b", title: "Remote", server: "https://remote.example" }]
  const imported = [
    { id: "a", title: "Legacy duplicate" },
    { id: "b", title: "Same ID on the built-in server" },
    { id: "b", title: "Remote duplicate", server: "https://remote.example" },
    { id: "c", title: "New" },
    { id: "c", title: "Repeated" },
  ]
  assert.deepEqual(mergeLegacyFavorites(existing, imported), [
    ...existing,
    { id: "b", title: "Same ID on the built-in server" },
    { id: "c", title: "New" },
  ])
})
