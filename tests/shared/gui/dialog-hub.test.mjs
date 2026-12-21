import { test } from "node:test"
import assert from "node:assert/strict"
import { createDialogHub } from "../../../src/shared/gui/dialog-hub.ts"

function context() {
  let version = 0
  return { CreateSignal: () => ({ Version: () => version, Fire: () => { version++ } }) }
}

test("a dialog replaced by another one runs its cleanup; closing it normally does not", () => {
  const hub = createDialogHub(context())
  const cleaned = []
  hub.onReplaced("right-phrase", () => cleaned.push("right-phrase"))
  hub.onReplaced("session-manager", () => cleaned.push("session-manager"))

  hub.set("right-phrase")
  hub.set("session-manager")
  assert.deepEqual(cleaned, ["right-phrase"])
  assert.equal(hub.active(), "session-manager")

  hub.set(null)
  hub.set("session-manager")
  hub.set("session-manager")
  assert.deepEqual(cleaned, ["right-phrase"])
})
