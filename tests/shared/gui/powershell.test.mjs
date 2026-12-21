import test from "node:test"
import assert from "node:assert/strict"
import { encodePowerShell } from "../../../src/shared/gui/native-window/powershell.ts"

const reference = (script) => Buffer.from(script, "utf16le").toString("base64")

test("encodes scripts as UTF-16LE base64, as -EncodedCommand expects", () => {
  for (const script of ["", "a", "ab", "abc", "'ok'", "$x = 1\r\nWrite-Output \"é→\"", "x".repeat(1001)]) {
    assert.equal(encodePowerShell(script), reference(script))
  }
})
