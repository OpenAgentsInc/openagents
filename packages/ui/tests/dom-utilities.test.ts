import { describe, expect, it } from "vitest"
import {
  computeScrollFadeEdges,
  markWindowBlurred,
  markWindowFocused,
  resetWindowRefocusGuardForTests,
  shouldSuppressOutsidePressOnWindowRefocus,
  tokenizeCodeLines
} from "../src/dom/index.ts"
import { DEFAULT_COLOR_THEME_ID, UI_COLOR_THEMES } from "../src/tokens/index.ts"

describe("@openagentsinc/ui DOM utilities & tokens", () => {
  it("suppresses outside-press dismissal immediately after Electron/browser window refocus", () => {
    resetWindowRefocusGuardForTests()
    expect(shouldSuppressOutsidePressOnWindowRefocus(1000)).toBe(false)

    markWindowBlurred()
    expect(shouldSuppressOutsidePressOnWindowRefocus(1010)).toBe(true)

    markWindowFocused(2000)
    expect(shouldSuppressOutsidePressOnWindowRefocus(2050)).toBe(true)
    expect(shouldSuppressOutsidePressOnWindowRefocus(2179)).toBe(true)
    expect(shouldSuppressOutsidePressOnWindowRefocus(2180)).toBe(false)
  })

  it("computes scroll fade edges accurately across vertical and horizontal overflow", () => {
    expect(
      computeScrollFadeEdges({
        scrollTop: 0,
        scrollHeight: 500,
        clientHeight: 200,
        scrollLeft: 0,
        scrollWidth: 200,
        clientWidth: 200
      })
    ).toEqual({ top: false, bottom: true, left: false, right: false })

    expect(
      computeScrollFadeEdges({
        scrollTop: 150,
        scrollHeight: 500,
        clientHeight: 200,
        scrollLeft: 40,
        scrollWidth: 400,
        clientWidth: 200
      })
    ).toEqual({ top: true, bottom: true, left: true, right: true })
  })

  it("tokenizes code lines with the zero-dependency fallback tokenizer", () => {
    const lines = tokenizeCodeLines('const count = 42 // answer\nexport type Name = "oa"')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toEqual([
      { kind: "keyword", text: "const" },
      { kind: "plain", text: " " },
      { kind: "plain", text: "count" },
      { kind: "plain", text: " = " },
      { kind: "number", text: "42" },
      { kind: "plain", text: " " },
      { kind: "comment", text: "// answer" }
    ])
    expect(lines[1]?.some((t) => t.kind === "type" && t.text === "Name")).toBe(true)
    expect(lines[1]?.some((t) => t.kind === "string" && t.text === '"oa"')).toBe(true)
  })

  it("exports Darklit, Arcade, and Psionic as the registered color themes", () => {
    expect(DEFAULT_COLOR_THEME_ID).toBe("darklit")
    expect(UI_COLOR_THEMES).toHaveLength(3)
    expect(UI_COLOR_THEMES[0]?.id).toBe("darklit")
    expect(UI_COLOR_THEMES[0]?.label).toBe("Darklit")
    expect(UI_COLOR_THEMES[0]?.polarity).toBe("dark")
    expect(UI_COLOR_THEMES[0]?.windowBackgroundHex).toBe("#000000")
    expect(UI_COLOR_THEMES[1]?.id).toBe("arcade")
    expect(UI_COLOR_THEMES[1]?.label).toBe("Arcade")
    expect(UI_COLOR_THEMES[1]?.polarity).toBe("dark")
    expect(UI_COLOR_THEMES[1]?.windowBackgroundHex).toBe("#030303")
    expect(UI_COLOR_THEMES[2]?.id).toBe("psionic")
    expect(UI_COLOR_THEMES[2]?.label).toBe("Psionic")
    expect(UI_COLOR_THEMES[2]?.polarity).toBe("dark")
    expect(UI_COLOR_THEMES[2]?.windowBackgroundHex).toBe("#000000")
  })
})
