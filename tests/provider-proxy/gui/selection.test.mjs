import test from "node:test"
import assert from "node:assert/strict"
import { addableProviders, displayedProviders, updateSelection } from "../../../src/provider-proxy/gui/selection.ts"

test("only active unselected providers are addable; removing unavailable and missing selections stays visible until saved", () => {
  const saved = {
    selectedProviders: ["disabled", "missing"],
    providers: [
      { id: "live", name: "Live", available: true },
      { id: "disabled", name: "Disabled", available: false },
    ],
  }
  let draft = [...saved.selectedProviders]
  assert.deepEqual(addableProviders(saved, draft).map((provider) => provider.id), ["live"])
  assert.deepEqual(displayedProviders(saved, draft).map((provider) => [provider.id, provider.available]), [["disabled", false], ["missing", false]])
  draft = updateSelection(draft, "missing", false)
  draft = updateSelection(draft, "disabled", false)
  draft = updateSelection(draft, "live", true)
  assert.deepEqual(saved.selectedProviders, ["disabled", "missing"], "editing does not mutate active selection")
  assert.deepEqual(draft, ["live"])
  assert.deepEqual(displayedProviders(saved, draft).map((provider) => provider.id), ["live", "disabled", "missing"])
  assert.deepEqual(addableProviders(saved, draft), [])
  assert.deepEqual(updateSelection(draft, "disabled", true), ["live", "disabled"], "undo remains possible")
})
