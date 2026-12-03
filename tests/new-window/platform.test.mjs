import { test } from "node:test"
import assert from "node:assert/strict"
import { openNewWindowForPlatform } from "../../src/new-window/platform.ts"

test("macOS uses only the native action and propagates errors", async () => {
  const calls = []
  await openNewWindowForPlatform("macos", async () => calls.push("native"), () => calls.push("shortcut"))
  assert.deepEqual(calls, ["native"])

  await assert.rejects(openNewWindowForPlatform("macos", async () => { throw new Error("unavailable") }, () => calls.push("shortcut")))
  assert.deepEqual(calls, ["native"])
})

test("Windows, Linux and web retain the in-window shortcut", async () => {
  for (const os of ["windows", "linux", undefined]) {
    const calls = []
    await openNewWindowForPlatform(os, async () => calls.push("native"), () => calls.push("shortcut"))
    assert.deepEqual(calls, ["shortcut"])
  }
})
