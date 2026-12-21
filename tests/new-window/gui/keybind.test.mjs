import test from "node:test"
import assert from "node:assert/strict"
import { shortcutLabel, toSendKeys, windowsKeysScript } from "../../../src/new-window/gui/keybind.ts"

test("turns keybinds into SendKeys strings", () => {
  assert.equal(toSendKeys("ctrl+shift+n"), "^+n")
  assert.equal(toSendKeys("mod+shift+N"), "^+n")
  assert.equal(toSendKeys("alt+1"), "%1")
})

test("refuses keybinds SendKeys can't press safely", () => {
  assert.equal(toSendKeys(""), null)
  assert.equal(toSendKeys("ctrl+shift+f5"), null)
  assert.equal(toSendKeys("meta+n"), null)
})

test("labels the shortcut the way each platform writes it", () => {
  assert.equal(shortcutLabel("ctrl+shift+n", "windows"), "Ctrl+Shift+N")
  assert.equal(shortcutLabel(null, "windows"), "Ctrl+Shift+N")
  assert.equal(shortcutLabel("mod+shift+n", "macos"), "⌘⇧N")
})

test("only presses keys in an OpenCode window", () => {
  const script = windowsKeysScript("^+n")
  assert.match(script, /notmatch '\^opencode'/)
  assert.match(script, /SendWait\('\^\+n'\)/)
})
