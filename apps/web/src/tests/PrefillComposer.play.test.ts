// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import {
  applyComposerDomPrefill,
  placeComposerCaretAtEnd
} from "../client/commands/composerPrefillDom.ts"

describe("PrefillComposer DOM & ProseMirror compatibility", () => {
  it("does not throw TypeError: setSelectionRange is not a function on ProseMirror contenteditable divs", () => {
    const div = document.createElement("div")
    div.setAttribute("data-testid", "composer-input")
    div.setAttribute("contenteditable", "true")
    div.textContent = "/settings"
    document.body.append(div)

    try {
      expect(() => applyComposerDomPrefill(div, "/settings", false, true)).not.toThrow()
      expect(() => placeComposerCaretAtEnd(div)).not.toThrow()
      expect(div.textContent).toBe("/settings")

      // Fallback when event bus had no listener yet
      applyComposerDomPrefill(div, "/settings", false, false)
      expect(div.textContent).toBe("/settings")
    } finally {
      div.remove()
    }
  })

  it("still updates value and selection range cleanly on classic textarea inputs", () => {
    const textarea = document.createElement("textarea")
    textarea.setAttribute("data-testid", "composer-input")
    document.body.append(textarea)

    try {
      applyComposerDomPrefill(textarea, "/settings", false, false)
      expect(textarea.value).toBe("/settings")
      expect(textarea.selectionStart).toBe("/settings".length)
      expect(textarea.selectionEnd).toBe("/settings".length)

      applyComposerDomPrefill(textarea, "billing", true, false)
      expect(textarea.value).toBe("/settings billing")
    } finally {
      textarea.remove()
    }
  })
})
