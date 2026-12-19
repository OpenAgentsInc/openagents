import { execFileSync } from "node:child_process"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  PSIONIC_DARK_THEME,
  DARK_ANSI_PSIONIC_THEME,
  DARK_DALTONIZED_PSIONIC_THEME,
  LIGHT_ANSI_PSIONIC_THEME,
  LIGHT_DALTONIZED_PSIONIC_THEME,
  LIGHT_PSIONIC_THEME,
  NARROW_FOOTER_COLUMNS,
  PSIONIC_GLYPHS,
  buildContextWindowMeterStyledText,
  buildFooterLeftStyledText,
  buildLinkedStyledChunks,
  buildLinkedStyledText,
  buildPermissionModePillStyledText,
  clampHexToAnsi256Hex,
  clampThemeToColorDepth,
  computeResponsiveFooterLayout,
  detectColorSchemeFromOsc11,
  detectComposerMode,
  detectTerminalColorDepth,
  estimateReasoningTokens,
  extractMarkdownTableData,
  formatCompactTokenCount,
  formatContextWindowMeter,
  formatDurationHuman,
  formatReasoningEffortLabel,
  formatFooterLeft,
  formatPermissionModePill,
  formatThinkingHeaderLabel,
  formatTurnDurationSummary,
  formatVerticalKeyValueTable,
  getComposerChromeStyle,
  getThemeSelectionColors,
  parseOsc11BackgroundLuminance,
  prepareMarkdownForDisplay,
  resolveThemePreset,
  shouldUseVerticalTableFallback,
  stripBashEscapePrefix,
  stripPromptXmlTags
} from "../src/index.ts"

describe("Wave 1F — HUD Mode Pills, Context Meter, Duration Formatter, Responsive Footer & !bash", () => {
  it("renders color-coded StyledText mode pills and NEVER hides bypassPermissions", () => {
    const bypass = formatPermissionModePill("bypassPermissions", PSIONIC_DARK_THEME)
    expect(bypass).toBeDefined()
    expect(bypass?.text).toBe("bypassing permissions")
    expect(bypass?.text).not.toContain("»»")
    expect(bypass?.color).not.toBe(PSIONIC_DARK_THEME.feedback.error)
    expect(bypass?.color).toBe("#b89b58")
    expect(bypass?.bold).toBe(false)

    const asking = formatPermissionModePill("ask", PSIONIC_DARK_THEME)
    expect(asking?.text).toBe("asking permissions")
    expect(asking?.bold).toBe(false)
    expect(formatPermissionModePill("manual", PSIONIC_DARK_THEME)?.text).toBe("asking permissions")

    const edits = formatPermissionModePill("acceptEdits", PSIONIC_DARK_THEME)
    expect(edits?.text).toBe("accepting edits")
    expect(edits?.color).toBe(PSIONIC_DARK_THEME.syntax.fn)

    const pillStyled = buildPermissionModePillStyledText(
      "bypassPermissions",
      PSIONIC_DARK_THEME,
      { includeHint: true }
    )
    expect(pillStyled?.chunks.map((c) => c.text).join("")).toBe(
      "bypassing permissions (/bypass to toggle)"
    )

    // Plain formatFooterLeft also surfaces bypassing permissions & asking permissions cleanly
    const plainLeft = formatFooterLeft({
      endpoint: {
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      },
      mode: "local",
      permissionMode: "bypassPermissions"
    })
    expect(plainLeft).toContain("bypassing permissions")
    expect(plainLeft).not.toContain("»»")
    expect(
      formatFooterLeft({
        endpoint: {
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "local/pq4a"
        },
        mode: "local",
        permissionMode: "ask"
      })
    ).toContain("asking permissions")

    // Full rich StyledText footer with all HUD badges
    const meter = formatContextWindowMeter({ usedTokens: 70_000, contextWindow: 100_000 })!
    const styledFooter = buildFooterLeftStyledText(
      {
        endpoint: {
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "local/pq4a"
        },
        mode: "local",
        permissionMode: "bypassPermissions",
        bashMode: true,
        coordinatorMode: true,
        untrustedWorkspace: true,
        gitBranch: "main",
        worktreeName: "wt-1",
        backgroundBashCount: 2,
        mcpFailedCount: 1,
        contextMeter: meter,
        reasoningEffort: "high"
      },
      PSIONIC_DARK_THEME
    )
    const rendered = styledFooter.chunks.map((c) => c.text).join("")
    expect(rendered).toContain("PQ4A (high)")
    expect(rendered).not.toMatch(/[○◐●◉]/)
    expect(rendered).toContain("! bash mode")
    expect(rendered).toContain("bypassing permissions")
    expect(rendered).not.toContain("»»")
    expect(rendered).toContain("◈ coordinator")
    expect(rendered).toContain("untrusted · /trust")
    expect(rendered).toContain("⎇ wt-1/main")
    expect(rendered).toContain("* 2 bg")
    expect(rendered).toContain("1 MCP server failed · /mcp")
    expect(rendered).toContain("10% until auto-compact")
  })

  it("computes live context-window meter transitions (ctx % -> until auto-compact -> Context low)", () => {
    const low = formatContextWindowMeter({ usedTokens: 32_000, contextWindow: 100_000 })
    expect(low?.severity).toBe("normal")
    expect(low?.colorRole).toBe("muted")
    expect(low?.label).toBe("ctx 32%")

    const warn = formatContextWindowMeter({ usedTokens: 68_000, contextWindow: 100_000 })
    expect(warn?.severity).toBe("warning")
    expect(warn?.colorRole).toBe("warning")
    expect(warn?.label).toBe("12% until auto-compact")

    const crit = formatContextWindowMeter({ usedTokens: 88_000, contextWindow: 100_000 })
    expect(crit?.severity).toBe("critical")
    expect(crit?.colorRole).toBe("error")
    expect(crit?.label).toBe("Context low (12% left) · /compact")

    const styledCrit = buildContextWindowMeterStyledText(crit!, PSIONIC_DARK_THEME)
    expect(styledCrit.chunks[0]?.text).toBe("Context low (12% left) · /compact")
    expect(formatContextWindowMeter({ usedTokens: 0, contextWindow: 0 })).toBeUndefined()
  })

  it("formats Xm Ys durations, compact tokens, turn summaries, responsive <80-col footers & !bash chrome", () => {
    expect(formatDurationHuman(0)).toBe("0.0s")
    expect(formatDurationHuman(1_900)).toBe("1.9s")
    expect(formatDurationHuman(42_500)).toBe("42s")
    expect(formatDurationHuman(125_000)).toBe("2m 5s")
    expect(formatDurationHuman(3_725_000)).toBe("1h 2m 5s")

    expect(formatCompactTokenCount(850)).toBe("850")
    expect(formatCompactTokenCount(1_240)).toBe("1.2k")
    expect(formatCompactTokenCount(42_000)).toBe("42k")

    expect(
      formatTurnDurationSummary({ elapsedMs: 83_000, verb: "Baked", activeBackgroundTasks: 2 })
    ).toBe("● Baked for 1m 23s · 2 background tasks still running")

    expect(formatReasoningEffortLabel("off")).toBe("off")
    expect(formatReasoningEffortLabel("low")).toBe("low")
    expect(formatReasoningEffortLabel("medium")).toBe("medium")
    expect(formatReasoningEffortLabel("high")).toBe("high")
    expect(formatReasoningEffortLabel("xhigh")).toBe("xhigh")
    expect(formatReasoningEffortLabel("auto")).toBe("auto")
    expect(formatReasoningEffortLabel(undefined)).toBe("")

    // Responsive footer: wide >= 80 stays single row; narrow < 80 stacks into 2-row column
    const wide = computeResponsiveFooterLayout({
      columns: NARROW_FOOTER_COLUMNS,
      rows: 30,
      leftText: "PQ4A (high) · local · ctx 40%",
      rightText: "ctrl+c ×2 exit"
    })
    expect(wide.flexDirection).toBe("row")
    expect(wide.height).toBe(1)
    expect(wide.hideOptionalStatusLine).toBe(false)

    const narrow = computeResponsiveFooterLayout({
      columns: 64,
      rows: 20,
      leftText: "PQ4A (high) · local · bypassing permissions · ctx 40%",
      rightText: "ctrl+c ×2 exit"
    })
    expect(narrow.flexDirection).toBe("column")
    expect(narrow.height).toBe(2)
    expect(narrow.hideOptionalStatusLine).toBe(true)
    expect(narrow.leftText.length).toBeLessThanOrEqual(64)

    // !bash escape mode helpers
    expect(detectComposerMode("!git status")).toBe("bash")
    expect(detectComposerMode("explain !git")).toBe("prompt")
    expect(stripBashEscapePrefix("! git status")).toBe("git status")
    expect(stripBashEscapePrefix("!ls -la")).toBe("ls -la")

    const bashChrome = getComposerChromeStyle("bash", PSIONIC_DARK_THEME)
    expect(bashChrome.promptGlyph).toBe("!")
    expect(bashChrome.borderColor).toBe(PSIONIC_DARK_THEME.feedback.warning)
    expect(bashChrome.badgeText).toBe("! bash mode")

    const promptChrome = getComposerChromeStyle("prompt", PSIONIC_DARK_THEME, { focused: true })
    expect(promptChrome.promptGlyph).toBe(PSIONIC_GLYPHS.pointer)
    expect(promptChrome.borderColor).toBe(PSIONIC_DARK_THEME.border.promptActive)
  })
})

describe("Wave 1F — Themes (Daltonized, ANSI, Selection, TMUX 256-Color Clamp & OSC 11)", () => {
  it("provides dark/light daltonized and ansi themes with selection colors", () => {
    expect(resolveThemePreset("dark-daltonized", {}).tokens).toBe(DARK_DALTONIZED_PSIONIC_THEME)
    expect(resolveThemePreset("light-daltonized", {}).tokens).toBe(LIGHT_DALTONIZED_PSIONIC_THEME)
    expect(resolveThemePreset("dark-ansi", {}).tokens).toBe(DARK_ANSI_PSIONIC_THEME)
    expect(resolveThemePreset("light-ansi", {}).tokens).toBe(LIGHT_ANSI_PSIONIC_THEME)

    // Selection colors are present on every theme
    for (const theme of [
      PSIONIC_DARK_THEME,
      LIGHT_PSIONIC_THEME,
      DARK_DALTONIZED_PSIONIC_THEME,
      LIGHT_DALTONIZED_PSIONIC_THEME,
      DARK_ANSI_PSIONIC_THEME,
      LIGHT_ANSI_PSIONIC_THEME
    ]) {
      const sel = getThemeSelectionColors(theme)
      expect(sel.selectionBg).toMatch(/^#[0-9a-f]{6}$/i)
      expect(sel.selectionFg).toMatch(/^#[0-9a-f]{6}$/i)
    }

    // Daltonized dark avoids red/green collision
    expect(DARK_DALTONIZED_PSIONIC_THEME.surface.ground).toBe("#000000")
    expect(DARK_DALTONIZED_PSIONIC_THEME.feedback.error).not.toBe(PSIONIC_DARK_THEME.feedback.error)
  })

  it("detects terminal color depth, clamps TMUX to 256-color, and parses OSC 11 background luminance", () => {
    expect(detectTerminalColorDepth({ TERM_PROGRAM: "vscode" })).toBe("truecolor")
    expect(detectTerminalColorDepth({ NO_COLOR: "1" })).toBe("none")
    expect(detectTerminalColorDepth({ TMUX: "/tmp/tmux-501/default,1,0" })).toBe("ansi256")
    expect(
      detectTerminalColorDepth({
        TMUX: "/tmp/tmux-501/default,1,0",
        PSIONIC_TMUX_TRUECOLOR: "1"
      })
    ).toBe("truecolor")

    expect(clampHexToAnsi256Hex("#000000")).toBe("#000000")
    expect(clampHexToAnsi256Hex("#ffffff")).toBe("#ffffff")
    const clamped = clampThemeToColorDepth(PSIONIC_DARK_THEME, "ansi256")
    expect(clamped.surface.ground).toBe("#000000")
    expect(clamped.text.accent).toMatch(/^#[0-9a-f]{6}$/)
    // Truecolor clamp preserves exact reference identity
    expect(clampThemeToColorDepth(PSIONIC_DARK_THEME, "truecolor")).toBe(PSIONIC_DARK_THEME)

    // TMUX auto-clamps resolved preset
    const tmuxPreset = resolveThemePreset("dark", { TMUX: "/tmp/tmux-501/default,1,0" })
    expect(tmuxPreset.colorDepth).toBe("ansi256")
    expect(tmuxPreset.tokens.surface.ground).toBe("#000000")

    // OSC 11 background luminance parsing
    const darkLuma = parseOsc11BackgroundLuminance("\x1b]11;rgb:0a0a/0a0a/0e0e\x1b\\")
    const lightLuma = parseOsc11BackgroundLuminance("\x1b]11;rgb:fafa/fafa/fafa\x1b\\")
    expect(darkLuma).toBeLessThan(0.1)
    expect(lightLuma).toBeGreaterThan(0.95)
    expect(detectColorSchemeFromOsc11("\x1b]11;rgb:0a0a/0a0a/0e0e\x1b\\")).toBe("dark")
    expect(detectColorSchemeFromOsc11("\x1b]11;rgb:fafa/fafa/fafa\x1b\\")).toBe("light")

    expect(
      resolveThemePreset("auto", {}, { osc11Response: "\x1b]11;rgb:fafa/fafa/fafa\x1b\\" }).name
    ).toBe("light")
    expect(
      resolveThemePreset("auto", {}, { osc11Response: "\x1b]11;rgb:0000/0000/0000\x1b\\" }).name
    ).toBe("dark")
  })
})

describe("Wave 1F — Markdown OSC 8 Links, Narrow Table Fallback, XML Strip & ThinkingBlock", () => {
  it("strips internal prompt XML wrapper tags while preserving code fences, inline code & JSX", () => {
    const raw = [
      "<system-reminder>Do not leak this internal reminder.</system-reminder>",
      "Hello <Button>Click</Button> and `<system-reminder>kept</system-reminder>`.",
      "```xml",
      "<system-reminder>kept inside code fence</system-reminder>",
      "```",
      "<invoked_skills>skill-a</invoked_skills>"
    ].join("\n")

    const stripped = stripPromptXmlTags(raw)
    expect(stripped).not.toContain("Do not leak")
    expect(stripped).not.toContain("skill-a")
    expect(stripped).toContain("<Button>Click</Button>")
    expect(stripped).toContain("`<system-reminder>kept</system-reminder>`")
    expect(stripped).toContain("<system-reminder>kept inside code fence</system-reminder>")
    expect(prepareMarkdownForDisplay(raw, { stripXmlTags: false })).toBe(raw)
  })

  it("attaches native OpenTUI TextChunk.link metadata for markdown links, URLs, files & PR refs", () => {
    const text =
      "See [Docs](https://example.com/docs), https://example.org/a. Also src/tui/layout.ts:12 and OpenAgentsInc/psionic#42 plus `https://code.example`."
    const chunks = buildLinkedStyledChunks(text, PSIONIC_DARK_THEME, {
      cwd: "/workspace/repo",
      enabled: true
    })

    const linkedChunks = chunks.filter((c) => c.link !== undefined)
    expect(linkedChunks).toHaveLength(4)
    expect(linkedChunks[0]?.text).toBe("Docs")
    expect(linkedChunks[0]?.link?.url).toBe("https://example.com/docs")
    expect(linkedChunks[1]?.text).toBe("https://example.org/a")
    expect(linkedChunks[1]?.link?.url).toBe("https://example.org/a")
    expect(linkedChunks[2]?.text).toBe("src/tui/layout.ts:12")
    expect(linkedChunks[2]?.link?.url).toBe("file:///workspace/repo/src/tui/layout.ts")
    expect(linkedChunks[3]?.text).toBe("OpenAgentsInc/psionic#42")
    expect(linkedChunks[3]?.link?.url).toBe("https://github.com/OpenAgentsInc/psionic/issues/42")

    // Inline code backtick URL is NOT linkified
    expect(linkedChunks.some((c) => c.text.includes("code.example"))).toBe(false)

    // Unsafe schemes / ESC injection rejected
    const evil = buildLinkedStyledText("[Click](javascript:alert(1))", PSIONIC_DARK_THEME, {
      enabled: true
    })
    expect(evil.chunks.every((c) => c.link === undefined)).toBe(true)
  })

  it("detects narrow / tall Markdown tables and formats stacked vertical key-value fallback cards", () => {
    const token = {
      type: "table" as const,
      header: [{ text: "File" }, { text: "Status" }, { text: "Summary" }],
      rows: [
        [
          { text: "src/tui/terminalProtocol.ts" },
          { text: "modified" },
          { text: "Added OSC 0 dynamic title controller, OSC 9/99/777 notifier, OSC 9;4 progress, and unified clipboard fallback." }
        ],
        [
          { text: "src/tui/theme.ts" },
          { text: "modified" },
          { text: "Added daltonized and ANSI themes plus TMUX 256-color clamping." }
        ]
      ]
    }

    const extracted = extractMarkdownTableData(token)!
    expect(extracted.headers).toEqual(["File", "Status", "Summary"])
    expect(extracted.rows).toHaveLength(2)

    // Narrow 52-column pane triggers vertical fallback
    expect(
      shouldUseVerticalTableFallback({
        headers: extracted.headers,
        rows: extracted.rows,
        terminalWidth: 52
      })
    ).toBe(true)

    // Wide 160-column pane keeps horizontal grid table
    expect(
      shouldUseVerticalTableFallback({
        headers: extracted.headers,
        rows: extracted.rows,
        terminalWidth: 160
      })
    ).toBe(false)

    const formatted = formatVerticalKeyValueTable(extracted.headers, extracted.rows)
    expect(formatted).toContain("File:")
    expect(formatted).toContain("src/tui/terminalProtocol.ts")
    expect(formatted).toContain("\n───\n")
    expect(formatted).toContain("src/tui/theme.ts")
  })

  it("supports live elapsed timer, reasoning token count, redacted thinking & narrow MD table in real OpenTUI createTestRenderer (Bun)", () => {
    expect(estimateReasoningTokens("abcd".repeat(50))).toBe(50)

    expect(
      formatThinkingHeaderLabel({
        finalized: false,
        open: true,
        elapsedMs: 3_200,
        reasoningTokens: 420
      })
    ).toBe("· Thinking… 3.2s · ~420 tok ▾")

    expect(
      formatThinkingHeaderLabel({
        finalized: true,
        open: false,
        elapsedMs: 125_000,
        reasoningTokens: 1_240
      })
    ).toBe("· Thought for 2m 5s · ~1.2k tok ▸")

    // Redacted thinking has zero chevron and indicates redacted state
    expect(
      formatThinkingHeaderLabel({
        finalized: false,
        open: false,
        redacted: true
      })
    ).toBe("· Thinking (redacted)")
    expect(
      formatThinkingHeaderLabel({
        finalized: true,
        open: false,
        elapsedMs: 1_900,
        redacted: true
      })
    ).toBe("· Thought (redacted · 1.9s)")

    // Real OpenTUI renderable verification in Bun
    const pkgDir = path.resolve(import.meta.dirname, "..")
    const smokeScript = `
      import { createTestRenderer } from "@opentui/core/testing"
      import {
        PSIONIC_DARK_THEME,
        DARK_DALTONIZED_PSIONIC_THEME,
        createPsionicMarkdownRenderable,
        createPsionicRedactedThinkingBlock,
        createPsionicSyntaxStyle,
        createPsionicThinkingBlock,
        createPsionicThinkingSyntaxStyle
      } from "./src/index.ts"

      const setup = await createTestRenderer({ width: 52, height: 24 })
      try {
        const { renderer } = setup
        const syntax = createPsionicSyntaxStyle(renderer.nativeScene, DARK_DALTONIZED_PSIONIC_THEME)
        const thinkingSyntax = createPsionicThinkingSyntaxStyle(renderer.nativeScene, PSIONIC_DARK_THEME)

        const textOf = (t) =>
          typeof t.content === "string"
            ? t.content
            : t.content.chunks.map((c) => c.text).join("")

        // 1. Live thinking block with clock + token accounting + blur pause
        let nowMs = 10_000
        const block = createPsionicThinkingBlock(renderer, thinkingSyntax, PSIONIC_DARK_THEME, {
          streaming: true,
          liveTimerIntervalMs: 30,
          startedAt: nowMs,
          now: () => nowMs,
          autoCollapseDelayMs: 0,
          animationFrameMs: 0,
          autoEstimateTokens: true
        })
        renderer.root.add(block.box)
        block.setContent("x".repeat(400))
        if (block.getReasoningTokens() !== 100) {
          throw new Error("expected estimated reasoningTokens=100, got " + block.getReasoningTokens())
        }
        nowMs = 11_500
        await new Promise((r) => setTimeout(r, 60))
        if (block.getElapsedMs() !== 1_500) {
          throw new Error("expected live elapsedMs=1500, got " + block.getElapsedMs())
        }
        const liveHeader = textOf(block.header)
        if (!liveHeader.includes("1.5s") || !liveHeader.includes("~100 tok")) {
          throw new Error("unexpected live header: " + liveHeader)
        }
        block.setFocused(false)
        nowMs = 16_000
        await new Promise((r) => setTimeout(r, 60))
        if (block.getElapsedMs() !== 1_500) {
          throw new Error("expected paused timer while blurred, got " + block.getElapsedMs())
        }
        block.finalize(4_200, "final thought", 512)
        if (!block.isFinalized() || block.getReasoningTokens() !== 512) {
          throw new Error("expected finalized with 512 tokens")
        }
        const finalHeader = textOf(block.header)
        if (!finalHeader.includes("Thought for 4.2s · ~512 tok")) {
          throw new Error("unexpected finalized header: " + finalHeader)
        }
        block.dispose()

        // 2. Redacted thinking placeholder stays strictly non-expandable
        const redacted = createPsionicRedactedThinkingBlock(renderer, thinkingSyntax, PSIONIC_DARK_THEME, {
          liveTimerIntervalMs: 0
        })
        renderer.root.add(redacted.box)
        if (!redacted.isRedacted() || redacted.isOpen() || redacted.bodyWrap.visible) {
          throw new Error("redacted thinking block must mount closed")
        }
        redacted.toggle()
        redacted.setOpen(true)
        if (redacted.isOpen() || redacted.bodyWrap.visible) {
          throw new Error("redacted thinking block must ignore toggle/setOpen")
        }
        redacted.finalize(2_400)
        const redactedHeader = textOf(redacted.header)
        if (redactedHeader !== "· Thought (redacted · 2.4s)") {
          throw new Error("unexpected redacted header: " + redactedHeader)
        }
        redacted.dispose()

        // 3. MarkdownRenderable: strips XML tags, attaches OSC 8 links, and uses narrow table fallback at 52 cols
        const md = createPsionicMarkdownRenderable(renderer, syntax, DARK_DALTONIZED_PSIONIC_THEME, {
          streaming: false,
          cwd: "/workspace/app",
          enableLinks: true,
          content: [
            "<system-reminder>hidden internal text</system-reminder>",
            "Inspect [guide](https://example.com/guide) and src/tui/layout.ts:10.",
            "",
            "| File | Status | Notes |",
            "| --- | --- | --- |",
            "| src/tui/theme.ts | updated | Added daltonized and ANSI themes with selection colors |"
          ].join("\\n")
        })
        renderer.root.add(md)
        await setup.renderOnce()
        const frame = setup.captureCharFrame()
        if (frame.includes("hidden internal text")) {
          throw new Error("XML system-reminder leaked into rendered frame")
        }
        if (!frame.includes("guide") || !frame.includes("File:") || !frame.includes("Notes:")) {
          throw new Error("Expected narrow vertical KV table and linked prose in frame:\\n" + frame)
        }
        console.log("W1F_OPENTUI_OK")
      } finally {
        setup.renderer.destroy()
      }
    `
    const out = execFileSync("bun", ["-e", smokeScript], {
      cwd: pkgDir,
      encoding: "utf8",
      timeout: 15_000
    })
    expect(out).toContain("W1F_OPENTUI_OK")
  })
})
