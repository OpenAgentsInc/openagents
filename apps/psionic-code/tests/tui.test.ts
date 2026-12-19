import { describe, expect, it } from "vitest"
import {
  COMPOSER_KEY_BINDINGS,
  PSIONIC_DARK_THEME,
  LiveThroughputTracker,
  MAX_COMPOSER_LINES,
  MIN_COMPOSER_LINES,
  PSIONIC_BLUE_SPECTRUM,
  PSIONIC_EMBLEM_LINES,
  PSIONIC_GLYPHS,
  PSIONIC_INLINE_WARP_FRAMES,
  PSIONIC_PYLON_FRAMES,
  formatDisplayPath,
  formatFooterLeft,
  formatFooterRight,
  formatTurnMetrics,
  formatUserMessageForDisplay,
  formatWelcomeSubtitle,
  renderPsionicConduitBar,
  renderPsionicInlineSegments,
  renderPsionicPylonAnsi
} from "../src/index.ts"

describe("Psionic Code TUI layout & hierarchy", () => {
  it("keeps Psionic Dark pure black ground with distinct 5-tier text intensity", () => {
    expect(PSIONIC_DARK_THEME.surface.ground).toBe("#000000")
    expect(PSIONIC_DARK_THEME.surface.input).toBe("#000000")
    expect(PSIONIC_DARK_THEME.surface.userMessage).not.toBe("#000000")

    // Verify monotonically decreasing luminance from primary -> secondary -> muted -> subtle
    const hexLuma = (hex: string): number => {
      const r = Number.parseInt(hex.slice(1, 3), 16)
      const g = Number.parseInt(hex.slice(3, 5), 16)
      const b = Number.parseInt(hex.slice(5, 7), 16)
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }

    const userPrompt = hexLuma(PSIONIC_DARK_THEME.text.userPrompt)
    const primary = hexLuma(PSIONIC_DARK_THEME.text.primary)
    const secondary = hexLuma(PSIONIC_DARK_THEME.text.secondary)
    const muted = hexLuma(PSIONIC_DARK_THEME.text.muted)
    const subtle = hexLuma(PSIONIC_DARK_THEME.text.subtle)

    expect(userPrompt).toBeGreaterThanOrEqual(primary)
    expect(primary).toBeGreaterThan(secondary)
    expect(secondary).toBeGreaterThan(muted)
    expect(muted).toBeGreaterThan(subtle)
    expect(subtle).toBeGreaterThan(0)
  })

  it("matches Claude Code glyph vocabulary and 3-line emblem geometry", () => {
    expect(PSIONIC_GLYPHS.pointer).toBe("❯")
    expect(PSIONIC_GLYPHS.bullet).toBe("●")
    expect(PSIONIC_GLYPHS.thinking).toBe("·")
    expect(PSIONIC_GLYPHS.resultConnector).toBe("  └  ")
    expect(PSIONIC_GLYPHS.spinnerFrames.length).toBeGreaterThanOrEqual(6)
    expect(PSIONIC_EMBLEM_LINES).toHaveLength(3)
    for (const line of PSIONIC_EMBLEM_LINES) {
      expect(line).toHaveLength(7)
    }
  })

  it("formats cwd paths with home tilde substitution and left-truncation", () => {
    expect(formatDisplayPath("/Users/alice/work/openagents", "/Users/alice")).toBe(
      "~/work/openagents"
    )
    expect(formatDisplayPath("/Users/alice", "/Users/alice")).toBe("~")
    expect(formatDisplayPath("/Users/alice2/work", "/Users/alice")).toBe("/Users/alice2/work")

    const longPath = formatDisplayPath(
      "/Users/alice/work/very/deep/nested/directory/structure/project",
      "/Users/alice",
      24
    )
    expect(longPath.startsWith("…")).toBe(true)
    expect(longPath.length).toBeLessThanOrEqual(24)
  })

  it("formats welcome subtitle, split footer, and turn metrics concisely", () => {
    expect(formatWelcomeSubtitle({ mode: "auto" })).toBe("Connecting…")
    expect(
      formatWelcomeSubtitle({
        endpoint: {
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "local/pq4a"
        },
        mode: "auto",
        cloudCount: 0,
        localCount: 4,
        cloudSignedIn: false
      })
    ).toBe("PQ4A · Local Metal")

    expect(
      formatWelcomeSubtitle({
        endpoint: {
          provider: "openagents",
          protocol: "openai",
          baseUrl: "https://openagents.com/api/v1",
          model: "google/gemini-4-neon"
        },
        mode: "cloud",
        cloudSignedIn: true
      })
    ).toBe("Gemini 4 Neon · OpenAgents Cloud")

    expect(
      formatFooterLeft({
        endpoint: {
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "local/pq4a"
        },
        mode: "auto",
        cloudSignedIn: true
      })
    ).toBe("PQ4A")

    expect(
      formatFooterLeft({
        endpoint: {
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "local/pq4a"
        },
        mode: "auto",
        cloudSignedIn: true,
        reasoningEffort: "xhigh"
      })
    ).toBe("PQ4A (xhigh)")

    expect(formatFooterRight(false)).toBe("ctrl+c ×2 exit")
    expect(formatFooterRight(false)).not.toContain("shift+enter")
    expect(formatFooterRight(false)).not.toContain("/help")
    expect(formatFooterRight(false, { hasSubagents: true })).not.toContain("/help")
    expect(formatFooterRight(false, { hasSubagents: true })).not.toContain("shift+enter")
    expect(formatFooterRight(false, { viewingSubagent: true })).not.toContain("shift+enter")
    expect(formatFooterRight(true)).toContain("esc interrupt")

    expect(
      formatTurnMetrics({
        outputTokens: 211,
        elapsedMs: 3600,
        tokensPerSecond: 81.4,
        estimated: false
      })
    ).toBe("81.4 tok/s · 211 tok · 3.6s")
  })

  it("binds Enter to submit and Shift+Enter / Ctrl+Enter / LF to newline (reserving Option+Enter for queue)", () => {
    expect(MIN_COMPOSER_LINES).toBe(1)
    expect(MAX_COMPOSER_LINES).toBeGreaterThanOrEqual(6)

    const plainEnter = COMPOSER_KEY_BINDINGS.find(
      (b) => b.name === "return" && !b.shift && !b.meta && !b.ctrl
    )
    const shiftEnter = COMPOSER_KEY_BINDINGS.find((b) => b.name === "return" && b.shift === true)
    const ctrlEnter = COMPOSER_KEY_BINDINGS.find((b) => b.name === "return" && b.ctrl === true)
    const metaEnter = COMPOSER_KEY_BINDINGS.find((b) => b.name === "return" && b.meta === true)
    const linefeed = COMPOSER_KEY_BINDINGS.find((b) => b.name === "linefeed")

    expect(plainEnter?.action).toBe("submit")
    expect(shiftEnter?.action).toBe("newline")
    expect(ctrlEnter?.action).toBe("newline")
    expect(metaEnter).toBeUndefined()
    expect(linefeed?.action).toBe("newline")
  })

  it("renders Psionic Blue pylon warp-in frames, conduit bar, and inline shimmer segments cleanly", () => {
    expect(PSIONIC_PYLON_FRAMES).toHaveLength(8)
    expect(PSIONIC_INLINE_WARP_FRAMES).toHaveLength(8)
    for (const frame of PSIONIC_PYLON_FRAMES) {
      expect(frame).toHaveLength(5)
      for (const row of frame) {
        // Strictly 29 narrow columns on every row (zero East Asian Wide jitter)
        expect(Array.from(row)).toHaveLength(29)
        expect(row).not.toMatch(/[《》〈〉]/)
      }
    }

    const ansiFrame = renderPsionicPylonAnsi(3, {
      color: true,
      statusLines: ["", "Warping in PQ4A…"]
    })
    expect(ansiFrame).toContain("\x1b[")
    expect(ansiFrame).toContain("Ψ")
    expect(ansiFrame).toContain("Warping in PQ4A…")

    const plainFrame = renderPsionicPylonAnsi(3, { color: false })
    expect(plainFrame).not.toContain("\x1b[")
    expect(plainFrame).toContain("Ψ")

    const barAnsi = renderPsionicConduitBar(50, 2, 20, true)
    expect(barAnsi).toContain("\x1b[")
    expect(barAnsi).toContain("‹")
    expect(barAnsi).toContain("›")

    const barPlain = renderPsionicConduitBar(50, 2, 20, false)
    expect(barPlain).toBe("‹━━━━━━━━━━··········›")

    // Every inline spinner frame must be strictly 1 narrow column wide (zero horizontal jitter)
    for (const f of PSIONIC_INLINE_WARP_FRAMES) {
      expect(Array.from(f)).toHaveLength(1)
      expect(f).not.toMatch(/[《》〈〉]/)
    }

    const segs = renderPsionicInlineSegments(4, "Booting PQ4A…", " (1.2s)")
    expect(segs[0]?.text).toBe(PSIONIC_INLINE_WARP_FRAMES[4])
    expect(segs[0]?.color).toBe(PSIONIC_BLUE_SPECTRUM.core)
    expect(segs.map((s) => s.text).join("")).toBe(
      `${PSIONIC_INLINE_WARP_FRAMES[4]} Booting PQ4A… (1.2s)`
    )
  })

  it("collapses Terminal-Bench Step-0 snapshot prompts out of visible user transcript bands", () => {
    const rawBenchPrompt = [
      "[Terminal-Bench Practice Environment]",
      "- Task: `session-window-debug` (TB 4.1 · software · medium)",
      "- Container: `oa-tb-session-window-debug-1` (`oa-tbench/session-window-debug`)",
      "",
      "Task Instruction:",
      "Fix the bugs in /app/app/.",
      "",
      "[Step-0 Container Snapshot]",
      "```",
      "--- FILE: /app/app/types.py ---",
      "class Event:",
      "    pass",
      "```"
    ].join("\n")

    expect(formatUserMessageForDisplay(rawBenchPrompt)).toBe(
      "/bench session-window-debug (TB 4.1 · software · medium)"
    )
    expect(formatUserMessageForDisplay("explain this codebase")).toBe("explain this codebase")
  })

  it("measures live tok/s strictly over active streaming bursts without counting tool wait time", () => {
    const tracker = new LiveThroughputTracker()

    // Round 1: stream 720 chars (~180 tokens) over 1.0s => ~180.0 tok/s
    for (let i = 0; i <= 10; i += 1) {
      tracker.recordChunk(i === 0 ? 40 : 68, 1_000 + i * 100)
    }
    const round1Tps = tracker.getLiveTokensPerSecond()
    expect(round1Tps).toBeDefined()
    expect(round1Tps!).toBeGreaterThan(170)
    expect(round1Tps!).toBeLessThan(190)

    // Tool execution runs for 25 seconds — live tok/s MUST pause and hide while tools run
    tracker.pauseForTools()
    expect(tracker.formatLive()).toBeUndefined()

    // Round 2 (25s later): stream another ~180 tokens over 1.0s => MUST report ~180 tok/s, NOT ~14 tok/s!
    for (let i = 0; i <= 10; i += 1) {
      tracker.recordChunk(i === 0 ? 40 : 68, 27_000 + i * 100)
    }
    const round2Tps = tracker.getLiveTokensPerSecond()
    expect(round2Tps).toBeDefined()
    expect(round2Tps!).toBeGreaterThan(170)
    expect(round2Tps!).toBeLessThan(190)
    expect(tracker.formatLive()).toMatch(/^~180\.0 tok\/s$/)

    // Inter-round prefill pause (> 1.5s) automatically resets burst cleanly
    tracker.recordChunk(40, 35_000)
    expect(tracker.formatLive()).toBeUndefined()
    tracker.recordChunk(320, 35_500)
    expect(tracker.getLiveTokensPerSecond()!).toBeGreaterThan(170)
  })
})
