import { describe, expect, it } from "vitest"
import { cleanStatusText, plainStatusLine, STATUS_LINE_WORDS, statusLineDetail } from "../src/ai/statusLine.ts"

describe("status lines", () => {
  it("turns model server phases into plain words", () => {
    expect(plainStatusLine("Preparing GPU weights…")).toBe("Loading model")
    expect(plainStatusLine("Loading Qwen4 35B-A3B…")).toBe("Loading model")
    expect(plainStatusLine("Prefilling prompt…")).toBe("Starting")
    expect(plainStatusLine("Preparing Qwen4 35B-A3B…")).toBe("Starting")
    expect(plainStatusLine("Starting Ergo 1.1T…")).toBe("Starting")
  })

  it("keeps a short plain phase and drops its ellipsis", () => {
    expect(plainStatusLine("Starting sandbox…")).toBe("Starting sandbox")
    expect(plainStatusLine("Waiting for model...")).toBe("Waiting for model")
    expect(plainStatusLine("Thinking")).toBe("Thinking")
  })

  it("cuts a long or internal phase to its verb", () => {
    expect(plainStatusLine("Starting sandbox & Mac Studio…")).toBe("Starting")
    expect(plainStatusLine("Scanning Terminal-Bench catalog…")).toBe("Scanning")
    expect(plainStatusLine("Loading /tbench reference…")).toBe("Loading")
    expect(plainStatusLine("Delegating to the office Mac Studio…")).toBe("Delegating")
    expect(plainStatusLine("rg -n inFlight packages/sync")).toBe("Working")
    expect(plainStatusLine("")).toBe("Working")
    expect(plainStatusLine(undefined)).toBe("Working")
  })

  it("never shows more than three words, an ellipsis or a digit", () => {
    for (const phase of [
      "Preparing GPU weights…",
      "Packing Q8S Hyper-Connections & 40 layers",
      "Running official Terminal-Bench verifier…",
      "Recalling recent chats…",
      "Sending queued follow-up…"
    ]) {
      const line = plainStatusLine(phase)
      expect(line.split(" ").length).toBeLessThanOrEqual(STATUS_LINE_WORDS)
      expect(line).not.toMatch(/…|\.\.\.|\d/)
    }
  })

  it("keeps the full text for the tooltip only when it adds something", () => {
    expect(statusLineDetail("Preparing GPU weights…", "Packing Q8S HC")).toBe(
      "Preparing GPU weights · Packing Q8S HC"
    )
    expect(statusLineDetail("Thinking", "Gemini 4 Neon")).toBe("Gemini 4 Neon")
    expect(statusLineDetail("Thinking…")).toBeUndefined()
    expect(cleanStatusText("  Loading   model… ")).toBe("Loading model")
  })
})
