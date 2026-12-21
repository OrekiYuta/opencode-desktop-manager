import assert from "node:assert/strict"
import { test } from "node:test"
import { appendSessions, readPage, summarize } from "../../../src/session-manager/gui/session-pages.ts"

const raw = (id, extra = {}) => ({
  id,
  title: `Title ${id}`,
  projectID: "project",
  location: { directory: "C:\\work\\app" },
  time: { created: 1, updated: 2 },
  tokens: { input: 1, output: 2 },
  permissions: [{ action: "browser" }],
  ...extra,
})

test("summaries keep only the fields the manager shows", () => {
  assert.deepEqual(summarize(raw("a")), {
    id: "a",
    title: "Title a",
    projectID: "project",
    directory: "C:\\work\\app",
    updated: 2,
  })
  assert.deepEqual(summarize({ data: raw("b") })?.id, "b")
  assert.equal(summarize({ title: "no id" }), undefined)
  assert.equal(summarize(null), undefined)
  assert.deepEqual(summarize({ id: "c" }), { id: "c", title: "" })
})

test("a page reports its next cursor until the list ends or repeats", () => {
  const page = readPage({ data: [raw("a"), { bad: true }, raw("b")], cursor: { next: "n1" } })
  assert.deepEqual(page.sessions.map((s) => s.id), ["a", "b"])
  assert.equal(page.next, "n1")
  assert.equal(readPage({ data: [raw("a")], cursor: { next: "n1" } }, new Set(["n1"])).next, undefined)
  assert.equal(readPage({ data: [], cursor: { next: "n2" } }).next, undefined)
  assert.equal(readPage({ data: [raw("a")], cursor: {} }).next, undefined)
  assert.deepEqual(readPage(undefined), { sessions: [], next: undefined })
})

test("appending a page skips sessions already listed", () => {
  const first = readPage({ data: [raw("a"), raw("b")] }).sessions
  const merged = appendSessions(first, readPage({ data: [raw("b"), raw("c")] }).sessions)
  assert.deepEqual(merged.map((s) => s.id), ["a", "b", "c"])
  assert.equal(first.length, 2)
})
