// Firm reason: 1 (Unit tests for Wave 5 platform API version header negotiation and token estimation).
import { describe, expect, it } from "vitest"
import {
  CANONICAL_PLATFORM_API_VERSION,
  estimatePayloadTokens,
  validatePlatformVersionHeader
} from "../src/platform-v1.ts"

describe("platform-v1 (Wave 5)", () => {
  it("defaults omitted version headers to 2026-10-21 and rejects unknown versions", () => {
    expect(validatePlatformVersionHeader(undefined)).toEqual({
      ok: true,
      effectiveVersion: CANONICAL_PLATFORM_API_VERSION
    })
    expect(validatePlatformVersionHeader("2026-10-21")).toEqual({
      ok: true,
      effectiveVersion: "2026-10-21"
    })
    expect(validatePlatformVersionHeader("1999-01-01").ok).toBe(false)
  })

  it("estimates positive token counts deterministically", () => {
    expect(estimatePayloadTokens([{ role: "user", content: "Summarize open project tasks" }])).toBeGreaterThan(5)
  })
})
