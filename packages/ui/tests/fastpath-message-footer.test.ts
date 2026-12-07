import { describe, expect, it } from "vitest"
import { formatTurnInfoText } from "../src/ai/Message.ts"

describe("formatTurnInfoText fast-path honesty (#14448)", () => {
  it("renders Instant and Fast Lookup footers with zero fake tok/s", () => {
    const instant = formatTurnInfoText({
      modelLabel: "Agent Q",
      stats: {
        ttftMs: 2,
        decodeMs: 0,
        outputTokens: 0,
        fastPath: {
          ruleId: "builtin.phatic.presence",
          tier: "reflex_canned",
          elapsedMs: 1.4,
          prewarmTriggered: true
        }
      }
    })
    expect(instant).toBe("Agent Q · Instant · 1ms")
    expect(instant).not.toContain("tok/s")

    const lookup = formatTurnInfoText({
      modelLabel: "Agent Q",
      stats: {
        ttftMs: 18,
        decodeMs: 0,
        outputTokens: 0,
        fastPath: {
          ruleId: "builtin.lookup.git_branch",
          tier: "lookup_template",
          lookupProvider: "git_readonly",
          elapsedMs: 18.2,
          prewarmTriggered: true
        }
      }
    })
    expect(lookup).toBe("Agent Q · Fast Lookup (git) · 18ms")
    expect(lookup).not.toContain("tok/s")

    const r2 = formatTurnInfoText({
      modelLabel: "Agent Q",
      stats: {
        ttftMs: 94,
        decodeMs: 0,
        outputTokens: 0,
        fastPath: {
          ruleId: "builtin.phatic.presence",
          tier: "micro_classified",
          elapsedMs: 94,
          prewarmTriggered: false
        }
      }
    })
    expect(r2).toBe("Agent Q · Fast Route · 94ms")
  })
})
