import { describe, expect, it } from "vitest"
import {
  DARKLIT,
  DARKLIT_FIXED_VIEWPORT_CSS,
  DARKLIT_FRAME_BACKDROP_CSS
} from "@openagentsinc/shared/darklit"
import { DARKLIT_TOKENS } from "../src/tokens/index.ts"

/**
 * `@openagentsinc/shared` can't import this package, so it keeps its own copy of
 * the Darklit values for the HTML documents it builds. This keeps the copy
 * equal to `DARKLIT_TOKENS`, which `darklit-tokens.test.ts` checks against
 * `docs/design/tokens.limit.css`.
 */
describe("Darklit values in @openagentsinc/shared", () => {
  it("equal DARKLIT_TOKENS", () => {
    const { radiusControl, radiusCard, ...shared } = DARKLIT
    const tokens: Record<string, unknown> = DARKLIT_TOKENS
    for (const [name, value] of Object.entries(shared)) {
      expect(value, name).toBe(tokens[name])
    }
    expect(Object.keys(shared).length).toBeGreaterThanOrEqual(19)
    expect(radiusControl).toBe("8px")
    expect(radiusCard).toBe("12px")
  })

  it("never scrolls or bounces the page in a document we write in full", () => {
    expect(DARKLIT_FIXED_VIEWPORT_CSS).toContain("html{height:100%;overflow:hidden;overscroll-behavior:none;")
    expect(DARKLIT_FIXED_VIEWPORT_CSS).toContain("body{position:fixed;inset:0;overflow-y:auto;")
    expect(DARKLIT_FIXED_VIEWPORT_CSS).toContain(DARKLIT_TOKENS.void)
    expect(DARKLIT_FRAME_BACKDROP_CSS).toBe(`html{overscroll-behavior:none;background:${DARKLIT_TOKENS.void};}`)
  })
})
