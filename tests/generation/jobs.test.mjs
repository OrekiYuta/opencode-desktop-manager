import test from "node:test"
import assert from "node:assert/strict"
import { generationJobs } from "../../src/server/generation/jobs.ts"
import { safeGenerationError, withAbort } from "../../src/server/generation/abort.ts"

const JOB = "0b8f3a52-7f3e-4b7b-9a0e-2a4f7ed0c111"
const OTHER = "0b8f3a52-7f3e-4b7b-9a0e-2a4f7ed0c222"
const never = () => new Promise(() => {})
const live = () => new AbortController().signal

test("a cancel that arrives first stops the job before it starts", async () => {
  const jobs = generationJobs(2)
  let started = false
  assert.equal(jobs.cancel(JOB), true)
  const result = await jobs.run(JOB, live(), async () => { started = true })
  assert.deepEqual(result, { status: "cancelled" })
  assert.equal(started, false)
})

test("a cancel aborts a running job even if the operation ignores its signal", async () => {
  const jobs = generationJobs(2)
  let seen
  const pending = jobs.run(JOB, live(), (signal) => withAbort(() => { seen = signal; return never() }, signal))
  await new Promise(setImmediate)
  jobs.cancel(JOB)
  assert.deepEqual(await pending, { status: "cancelled" })
  assert.equal(seen.aborted, true)
})

test("jobs reject invalid or duplicate ids and respect the concurrency limit", async () => {
  const jobs = generationJobs(1)
  assert.deepEqual(await jobs.run("not-a-uuid", live(), async () => 1), { status: "busy" })
  assert.equal(jobs.cancel("not-a-uuid"), false)
  const first = jobs.run(JOB, live(), (signal) => withAbort(never, signal))
  assert.deepEqual(await jobs.run(JOB, live(), async () => 1), { status: "busy" })
  assert.deepEqual(await jobs.run(OTHER, live(), async () => 1), { status: "busy" })
  jobs.cancel(JOB)
  await first
  assert.deepEqual(await jobs.run(OTHER, live(), async () => 2), { status: "ok", value: 2 })
})

test("an aborted request signal and disposal both cancel", async () => {
  const jobs = generationJobs(2)
  const request = new AbortController()
  request.abort()
  assert.deepEqual(await jobs.run(JOB, request.signal, async () => 1), { status: "cancelled" })
  const pending = jobs.run(OTHER, live(), (signal) => withAbort(never, signal))
  await new Promise(setImmediate)
  jobs.dispose()
  assert.deepEqual(await pending, { status: "cancelled" })
  assert.deepEqual(await jobs.run(JOB, live(), async () => 1), { status: "busy" })
})

test("operation errors propagate unless the job was cancelled", async () => {
  const jobs = generationJobs(2)
  await assert.rejects(jobs.run(JOB, live(), async () => { throw new Error("boom") }), /boom/)
})

test("generation errors are redacted and bounded", () => {
  const message = safeGenerationError(new Error("401 Bearer abc.def token=secret-value https://example.com/x?key=1 sk-abcdefghijkl"))
  assert.doesNotMatch(message, /abc\.def|secret-value|example\.com|sk-abcdefghijkl/)
  assert.match(message, /\[redacted\]/)
  assert.equal(safeGenerationError(new Error("x".repeat(900))).length, 500)
  assert.equal(safeGenerationError(undefined), "Model request failed")
})
