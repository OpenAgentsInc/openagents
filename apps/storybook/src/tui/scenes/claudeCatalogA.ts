import { CLAUDE_SPINNER_FRAMES, ClaudeInkBuffer } from "../claude/claudeCanvas.ts"
import { CLAUDE_THEME_NAMES, resolveClaudePalette } from "../claude/claudePalette.ts"
import type {
  TuiMountedScene,
  TuiSceneDefinition,
  TuiSceneKeyInput,
  TuiSceneMountContext
} from "../workerTypes.ts"

const clampInt = (v: unknown, def: number, min: number, max: number): number => {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : def
  return Math.max(min, Math.min(max, n))
}

interface ClaudeCatalogAState {
  cursorIdx: number
  tabIdx: number
  expanded: boolean
  vimNormal: boolean
  stepTick: number
}

const mountClaudeScene = (
  ctx: TuiSceneMountContext,
  paint: (buf: ClaudeInkBuffer, state: ClaudeCatalogAState) => void,
  options?: { readonly maxCursor?: number; readonly maxTabs?: number }
): TuiMountedScene => {
  const palette = resolveClaudePalette(
    ctx.args["claudeTheme"] ?? ctx.args["codexTheme"] ?? ctx.args["theme"] ?? "claude-dark"
  )
  const state: ClaudeCatalogAState = {
    cursorIdx: clampInt(ctx.args["selectedIndex"], 0, 0, Math.max(0, (options?.maxCursor ?? 6) - 1)),
    tabIdx: clampInt(ctx.args["activeTab"], 3, 0, Math.max(0, (options?.maxTabs ?? 5) - 1)),
    expanded: Boolean(ctx.args["expanded"] ?? false),
    vimNormal: Boolean(ctx.args["vimNormal"] ?? true),
    stepTick: 0
  }

  const first = new ClaudeInkBuffer(ctx.cols, ctx.rows, palette)
  paint(first, state)
  const mounted = first.mountToRenderer(ctx.renderer)

  const redraw = () => {
    const next = new ClaudeInkBuffer(ctx.cols, ctx.rows, palette)
    paint(next, state)
    mounted.updateFrom(next)
  }

  return {
    defaultBgHex: palette.canvasBg,
    defaultFgHex: palette.canvasFg,
    onKey: (input: TuiSceneKeyInput) => {
      const maxC = Math.max(1, options?.maxCursor ?? 6)
      const maxT = Math.max(1, options?.maxTabs ?? 5)
      state.stepTick += 1
      if (input.key === "ArrowDown" || input.key === "j") {
        state.cursorIdx = (state.cursorIdx + 1) % maxC
        redraw()
      } else if (input.key === "ArrowUp" || input.key === "k") {
        state.cursorIdx = (state.cursorIdx - 1 + maxC) % maxC
        redraw()
      } else if (input.key === "Tab" || input.key === "ArrowRight" || input.key === "l") {
        state.tabIdx = (state.tabIdx + (input.shift ? maxT - 1 : 1)) % maxT
        redraw()
      } else if (input.key === "ArrowLeft" || input.key === "h") {
        state.tabIdx = (state.tabIdx - 1 + maxT) % maxT
        redraw()
      } else if (input.key === "o" || input.key === "O" || input.key === "Enter" || input.key === " ") {
        state.expanded = !state.expanded
        redraw()
      } else if (input.key === "Escape" || input.key === "i" || input.key === "v") {
        state.vimNormal = !state.vimNormal
        redraw()
      }
    },
    onRowClick: (row: number) => {
      const maxC = Math.max(1, options?.maxCursor ?? 6)
      state.cursorIdx = Math.max(0, Math.min(maxC - 1, row - 4))
      state.stepTick += 1
      redraw()
    }
  }
}

const claudeWelcomeAndThemesScene: TuiSceneDefinition = {
  id: "claude-welcome-and-themes",
  title: "Claude Code TUI — LogoV2, Starry WelcomeV2, /theme Picker & 72-Token Palette",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: { claudeTheme: "claude-dark", cols: 104, rows: 24, variant: "logo-v2" },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 104, 60, 148),
    rows: clampInt(args["rows"], 24, 16, 42)
  }),
  mount: (ctx) =>
    mountClaudeScene(
      ctx,
      (buf, state) => {
        const p = buf.palette
        const w = buf.cols
        const h = buf.rows
        const variant = String(ctx.args["variant"] ?? "logo-v2")

        if (variant === "welcome-v2-starry") {
          const boxW = Math.min(w - 2, 58)
          const boxH = Math.min(h - 6, 16)
          const bx = Math.max(1, Math.floor((w - boxW) / 2))
          buf.drawBox(bx, 1, boxW, boxH, {
            borderColor: p.claude,
            bgHex: p.isLight ? "#15192b" : "#060814",
            title: "WelcomeV2 · Claude Code v2.1.352",
            titleColor: p.claudeShimmer
          })
          const stars: ReadonlyArray<readonly [number, number, string, string]> = [
            [4, 2, "✦", "#ffe082"], [13, 3, "·", "#87afff"], [22, 2, "✦", p.claudeShimmer],
            [31, 4, "·", "#b1b9f9"], [40, 2, "·", "#87afff"], [49, 3, "☽", "#ffe082"],
            [8, 5, "·", "#6e6e7a"], [19, 6, "✦", "#b1b9f9"], [36, 6, "·", "#ffe082"],
            [46, 5, "✦", p.claudeShimmer], [11, 8, "·", "#87afff"], [43, 8, "·", "#b1b9f9"]
          ]
          for (const [sx, sy, glyph, col] of stars) {
            if (sx < boxW - 2 && sy < boxH - 3) {
              buf.put(bx + sx, 1 + sy, glyph, { fg: col, bg: p.isLight ? "#15192b" : "#060814", bold: glyph !== "·" })
            }
          }
          const mascotX = bx + Math.floor((boxW - 9) / 2)
          const mascotY = 1 + Math.max(3, boxH - 8)
          buf.drawClawdMascot(mascotX, mascotY, state.stepTick % 2 === 0 ? "wave" : "idle")
          buf.put(bx + 3, mascotY + 4, "Welcome to Claude Code — agentic coding in your terminal", {
            fg: "#f4f4f6",
            bg: p.isLight ? "#15192b" : "#060814",
            bold: true
          }, boxW - 6)
          buf.put(bx + 3, mascotY + 5, "✦ Claude Max authenticated · Fable 5.2 (1M ctx) · Enter to continue", {
            fg: p.permission,
            bg: p.isLight ? "#15192b" : "#060814"
          }, boxW - 6)
          const steps = ["1. Dark/Light Theme", "2. Claude Max OAuth", "3. Workspace Trust", "4. /terminal-setup"]
          const activeStep = state.cursorIdx % steps.length
          buf.putSpans(
            Math.max(1, bx - 4),
            boxH + 2,
            steps.map((s, idx) => ({
              text: `${idx === activeStep ? "●" : "○"} ${s}   `,
              style: { fg: idx === activeStep ? p.claude : p.dimFg, bold: idx === activeStep }
            })),
            w - 2
          )
          buf.put(Math.max(1, bx - 4), boxH + 4, "↑/↓ cycle onboarding step · Clawd starry-night stage (58×16)", { fg: p.secondaryFg }, w - 2)
          return
        }

        if (variant === "theme-picker") {
          const selIdx = state.cursorIdx % CLAUDE_THEME_NAMES.length
          const previewThemeName = CLAUDE_THEME_NAMES[selIdx]!
          const previewPal = resolveClaudePalette(previewThemeName)
          buf.drawBox(1, 0, w - 2, h - 1, {
            borderColor: p.permission,
            title: "/theme · Choose the text style that looks best with your terminal",
            rightTitle: "Esc to cancel"
          })
          const leftW = Math.min(32, Math.floor((w - 6) * 0.42))
          buf.put(3, 2, "Theme preset (↑/↓ live preview):", { fg: p.secondaryFg, bold: true }, leftW)
          CLAUDE_THEME_NAMES.forEach((tName, idx) => {
            const active = idx === selIdx
            buf.putSpans(3, 4 + idx, [
              { text: active ? "❯ " : "  ", style: { fg: p.permission, bold: true } },
              { text: `${idx + 1}. ${tName}`, style: { fg: active ? p.permission : p.canvasFg, bold: active } }
            ], leftW)
          })
          buf.put(3, 12, "✓ Syntax highlighting (Monokai)", { fg: p.success }, leftW)
          buf.put(3, 13, `Daltonized: ${previewPal.isDaltonized ? "on (colorblind-safe)" : "off"}`, { fg: p.dimFg }, leftW)

          const px = 4 + leftW
          const pw = Math.max(24, w - px - 3)
          const previewBuf = new ClaudeInkBuffer(pw, 13, previewPal)
          previewBuf.drawBox(0, 0, pw, 12, {
            borderStyle: "dashed",
            borderColor: previewPal.borderStrong,
            bgHex: previewPal.canvasBg,
            title: `demo.js · ${previewThemeName}`,
            titleColor: previewPal.claude
          })
          previewBuf.drawDiffLine(1, 2, pw - 2, 1, "ctx", [{ text: "export function greet(name) {" }])
          previewBuf.drawDiffLine(1, 3, pw - 2, 2, "del", [
            { text: "  return " },
            { text: `"Hello, " + name`, wordHighlight: true },
            { text: ";" }
          ])
          previewBuf.drawDiffLine(1, 4, pw - 2, 2, "add", [
            { text: "  return " },
            { text: "`Hello, ${name}!`", wordHighlight: true },
            { text: ";" }
          ])
          previewBuf.drawDiffLine(1, 5, pw - 2, 3, "add", [
            { text: "  // ", wordHighlight: false },
            { text: "word-level diff highlight", wordHighlight: true }
          ])
          previewBuf.drawDiffLine(1, 6, pw - 2, 4, "ctx", [{ text: "}" }])
          previewBuf.putSpans(2, 8, [
            { text: "⏺ ", style: { fg: previewPal.claude, bold: true } },
            { text: "bashBorder ", style: { fg: previewPal.bashBorder, bold: true } },
            { text: "ultra ", style: { fg: previewPal.effortUltra, bold: true } },
            { text: "plan ", style: { fg: previewPal.planMode, bold: true } },
            { text: "stall", style: { fg: previewPal.stalledRed, bold: true } }
          ], pw - 4)
          previewBuf.put(2, 10, "╌ dashed preview border · live palette swap", { fg: previewPal.dimFg }, pw - 4)
          for (let ry = 0; ry < 12 && 2 + ry < h - 2; ry += 1) {
            for (let rx = 0; rx < pw && px + rx < w - 2; rx += 1) {
              const cell = (previewBuf as unknown as { grid: Array<Array<{ ch: string; fg?: string; bg?: string; attrs: number }>> }).grid[ry]![rx]!
              buf.put(px + rx, 2 + ry, cell.ch, { fg: cell.fg, bg: cell.bg, bold: Boolean(cell.attrs & 1) })
            }
          }
          buf.put(3, h - 3, "Enter to apply · T toggles syntax highlighting · /theme auto-syncs terminal", { fg: p.dimFg }, w - 6)
          return
        }

        if (variant === "condensed-logo") {
          buf.fillRect(0, 0, w, 1, p.composerSidebarBg)
          buf.putSpans(1, 0, [
            { text: "▐▛███▜▌", style: { fg: p.claude, bg: p.clawdBg, bold: true } },
            { text: " Claude Code ", style: { fg: p.canvasFg, bg: p.composerSidebarBg, bold: true } },
            { text: "v2.1.352 · Fable 5.2 · ~/work/openagents", style: { fg: p.secondaryFg, bg: p.composerSidebarBg } }
          ], w - 24)
          buf.putRight(w - 1, 0, " /tui fullscreen ", { fg: p.claude, bg: p.composerSidebarBg, bold: true })
          buf.hRule(0, 1, w, "─", { fg: p.borderSubtle })
          buf.putSpans(1, 3, [
            { text: "❯ ", style: { fg: p.claude, bold: true } },
            { text: "/tui fullscreen", style: { fg: p.canvasFg, bg: p.userMessageBg } }
          ], w - 2)
          buf.drawToolBullet(1, 5, {
            bulletColor: p.claude,
            toolName: "FullscreenViewport",
            argsPreview: "DECSET ?1049h · flicker-free alt-screen",
            resultLine: "Condensed single-line header active; mouse wheel scrollback & sticky composer pinned"
          })
          buf.drawToolBullet(1, 8, {
            bulletColor: p.success,
            toolName: "Read",
            argsPreview: "src/tui/claude/claudeCanvas.ts",
            resultLine: "Read 546 lines (0 flicker frames)"
          })
          buf.drawPromptInput(0, h - 4, w, {
            mode: "normal",
            promptText: "Ask anything in flicker-free alt-screen…",
            rightBadge: "ALT-SCREEN",
            footerLeft: "⏵⏵ accept edits on · wheel scroll active",
            footerRight: "14% ctx · Fable 5.2"
          })
          return
        }

        if (variant === "palette-swatches") {
          buf.drawBox(0, 0, w, h, {
            borderColor: p.claude,
            title: `72-Token Semantic Matrix · ${p.name} (6-Theme × ANSI/Truecolor)`,
            rightTitle: "↑/↓ inspect row"
          })
          const tokens: ReadonlyArray<readonly [string, string, string]> = [
            ["claude", p.claude, "Brand & LogoV2 border"],
            ["claudeShimmer", p.claudeShimmer, "✻ Cosine thinking sweep"],
            ["bashBorder", p.bashBorder, "! Bash composer rule"],
            ["permission", p.permission, "Tool approval & /theme"],
            ["effortUltra", p.effortUltra, "ultracode / ultrathink"],
            ["planMode", p.planMode, "Plan mode teal chrome"],
            ["fastMode", p.fastMode, "↯ Fast mode bolt"],
            ["stalledRed", p.stalledRed, ">3s→5s stalled stream"],
            ["remember", p.remember, "Retired # memory cell"],
            ["diffAddedWord", p.diffAddedWordBg, "Word-level + diff span"],
            ["diffRemovedWord", p.diffRemovedWordBg, "Word-level - diff span"],
            ["syntaxStorage", p.syntaxStorage, "Monokai storage/type"]
          ]
          const colW = Math.floor((w - 6) / 2)
          tokens.forEach(([name, hex, desc], idx) => {
            const col = idx % 2
            const row = 2 + Math.floor(idx / 2) * 2
            const x0 = 2 + col * colW
            const sel = state.cursorIdx % 6 === Math.floor(idx / 2)
            buf.putSpans(x0, row, [
              { text: "██ ", style: { fg: hex } },
              { text: name.padEnd(15, " "), style: { fg: sel ? p.claudeShimmer : p.canvasFg, bold: sel } },
              { text: `${hex} `, style: { fg: p.dimFg } },
              { text: desc, style: { fg: p.secondaryFg } }
            ], colW - 1)
          })
          const subY = Math.min(h - 5, 15)
          buf.put(2, subY, "8-Color *_FOR_SUBAGENTS_ONLY Cycle (cyan[7] pinned to team-lead):", { fg: p.secondaryFg, bold: true }, w - 4)
          const names = ["red", "blue", "green", "yellow", "purple", "orange", "pink", "lead-cyan"]
          let sx = 2
          p.subagentCycle.forEach((sc, i) => {
            sx = buf.putSpans(sx, subY + 1, [
              { text: "●", style: { fg: sc, bold: true } },
              { text: `${names[i]} `, style: { fg: sc } }
            ], w - sx - 2)
          })
          buf.drawDiffLine(2, subY + 3, w - 4, 42, "add", [
            { text: "diffAddedBg ", wordHighlight: false },
            { text: "+ diffAddedWordBg", wordHighlight: true },
            { text: ` (${p.diffAddedBg} / ${p.diffAddedWordBg})` }
          ])
          return
        }

        // Default: "logo-v2" — round claude-colored 2-column LogoV2 card
        const cardW = w - 2
        const splitOff = Math.max(28, Math.min(40, Math.floor(cardW * 0.44)))
        buf.drawSplitBox(1, 0, cardW, 11, splitOff, {
          borderColor: p.claude,
          leftTitle: "Claude Code v2.1.352",
          rightTitle: "Tips & Recent"
        })
        const leftMid = 1 + Math.max(2, Math.floor((splitOff - 20) / 2))
        buf.put(leftMid + 3, 2, "Welcome back!", { fg: p.canvasFg, bold: true })
        buf.drawClawdMascot(leftMid + 5, 4, state.stepTick % 2 === 0 ? "idle" : "wave")
        buf.put(3, 8, "Claude Fable 5.2 · Claude Max", { fg: p.secondaryFg }, splitOff - 3)
        buf.put(3, 9, "~/work/openagents", { fg: p.dimFg }, splitOff - 3)

        const rx = 1 + splitOff + 2
        const rw = cardW - splitOff - 3
        buf.put(rx, 2, "Tips for getting started", { fg: p.claude, bold: true }, rw)
        buf.put(rx, 3, "• Run /init to sync CLAUDE.md rules", { fg: p.secondaryFg }, rw)
        buf.put(rx, 4, "• Type @peer to query sibling sessions", { fg: p.secondaryFg }, rw)
        buf.hRule(rx, 5, Math.max(4, rw - 1), "─", { fg: p.borderSubtle })
        buf.put(rx, 6, "Recent activity", { fg: p.claude, bold: true }, rw)
        buf.put(rx, 7, "2m ago  WebRTC voice-call jitter fix", { fg: p.canvasFg }, rw)
        buf.put(rx, 8, "1h ago  72-token Ink palette audit", { fg: p.dimFg }, rw)
        buf.put(rx, 9, "/resume for more · /stats streak: 19d", { fg: p.permission }, rw)

        buf.putSpans(2, 12, [
          { text: "⚠ ", style: { fg: p.warning, bold: true } },
          { text: "Large CLAUDE.md (41.8k > 40k chars) · ", style: { fg: p.warning } },
          { text: "✓ 4 MCP servers online · /doctor clean", style: { fg: p.success } }
        ], w - 4)
        buf.drawPromptInput(0, h - 5, w, {
          mode: "normal",
          promptText: "Try \"audit 72-token daltonized contrast across all 6 themes\"",
          footerLeft: "⏵⏵ accept edits on (shift+tab to cycle)",
          footerRight: "Fable 5.2 · 0% ctx · $0.00"
        })
      },
      { maxCursor: 7, maxTabs: 5 }
    )
}

const claudeComposerAndModesScene: TuiSceneDefinition = {
  id: "claude-composer-and-modes",
  title: "Claude Code TUI — Side-Borderless PromptInput, ! Bash, @peer, /effort & Modal Vim",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: { claudeTheme: "claude-dark", cols: 104, rows: 24, variant: "normal-and-hud" },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 104, 60, 148),
    rows: clampInt(args["rows"], 24, 16, 42)
  }),
  mount: (ctx) =>
    mountClaudeScene(
      ctx,
      (buf, state) => {
        const p = buf.palette
        const w = buf.cols
        const h = buf.rows
        const variant = String(ctx.args["variant"] ?? "normal-and-hud")

        if (variant === "bash-mode") {
          buf.fillRect(1, 1, w - 2, 3, p.memoryBg)
          buf.putSpans(2, 1, [
            { text: "# ", style: { fg: p.remember, bg: p.memoryBg, bold: true } },
            { text: "Always invoke ./tools/rea.sh with Homebrew node v26.12.1", style: { fg: p.canvasFg, bg: p.memoryBg } }
          ], w - 4)
          buf.putSpans(2, 2, [
            { text: "  ⎿  ", style: { fg: p.dimFg, bg: p.memoryBg } },
            { text: "Historical <user-memory-input> cell (remember #85a2ff)", style: { fg: p.remember, bg: p.memoryBg } }
          ], w - 4)
          buf.put(7, 3, "Live `#` composer prefix retired in v2.1.x (collided with markdown/comments → use /memory)", {
            fg: p.secondaryFg,
            bg: p.memoryBg
          }, w - 9)

          buf.putSpans(1, 5, [
            { text: "! ", style: { fg: p.bashBorder, bold: true } },
            { text: "git diff --stat HEAD~1", style: { fg: p.canvasFg, bg: p.userMessageBg } }
          ], w - 2)
          buf.putSpans(1, 6, [
            { text: "  ⎿  ", style: { fg: p.dimFg } },
            { text: "src/tui/claude/claudePalette.ts | 72 +++++++++++++++++++++", style: { fg: p.secondaryFg } }
          ], w - 2)
          buf.put(6, 7, "1 file changed, 72 insertions(+), 0 deletions(-)", { fg: p.dimFg }, w - 8)

          const compY = Math.max(10, h - 6)
          buf.drawPromptInput(0, compY, w, {
            mode: "bash",
            promptText: "git status -sb && pnpm --filter storybook typecheck",
            rightBadge: "! BASH MODE",
            footerLeft: "! bash mode · runs in zsh & appends stdout to turn (Backspace on empty exits)",
            footerRight: `bashBorder ${p.bashBorder}`
          })
          return
        }

        if (variant === "autocomplete-at-peer") {
          const items: ReadonlyArray<readonly [string, string, string, string]> = [
            ["+", "src/tui/claude/claudePalette.ts", "file · 72 tokens", p.canvasFg],
            ["◇", "mcp:postgres://prod/public.sessions", "MCP resource", p.permission],
            ["*", "@explore-tui (running · 14 tools)", "subagent", p.subagentCycle[1]!],
            ["#", "#tui-parity-war-room", "channel", p.planMode],
            ["⇄", "@peer [backend-api] ~/work/api", "2.1.340+ peer session", p.claude],
            ["⇄", "@peer [desktop-shell] ~/work/app", "2.1.340+ peer session", p.claude]
          ]
          const sel = state.cursorIdx % items.length
          const compY = 2
          buf.drawPromptInput(0, compY, w, {
            mode: "normal",
            promptText: "Verify token parity with @peer ",
            rightBadge: "@ MENTION"
          })
          const popY = compY + 3
          const popW = Math.min(w - 2, 78)
          buf.drawBox(1, popY, popW, items.length + 4, {
            borderColor: p.permission,
            title: "@ Unified Mention Popup (+ file · ◇ MCP · * agent · # chan · ⇄ @peer)",
            rightTitle: "↑/↓ Tab"
          })
          items.forEach(([icon, label, kind, col], idx) => {
            const active = idx === sel
            if (active) buf.fillRect(2, popY + 1 + idx, popW - 2, 1, p.selectionBg)
            buf.putSpans(3, popY + 1 + idx, [
              { text: active ? "❯ " : "  ", style: { fg: p.permission, bg: active ? p.selectionBg : undefined, bold: true } },
              { text: `${icon} `, style: { fg: col, bg: active ? p.selectionBg : undefined, bold: true } },
              { text: label.padEnd(36, " "), style: { fg: active ? "#ffffff" : p.canvasFg, bg: active ? p.selectionBg : undefined, bold: active } },
              { text: kind, style: { fg: active ? p.claudeShimmer : p.dimFg, bg: active ? p.selectionBg : undefined } }
            ], popW - 4)
          })
          buf.put(3, popY + items.length + 2, "v2.1.340+: @peer routes live cross-session queries over local IPC socket", { fg: p.secondaryFg }, popW - 5)
          return
        }

        if (variant === "slash-and-effort") {
          const levels = ["low", "medium", "high", "xhigh", "ultracode"] as const
          const effIdx = state.tabIdx % levels.length
          const effName = levels[effIdx]!
          const isUltra = effIdx >= 3

          const sliderW = Math.min(w - 4, 56)
          buf.drawBox(1, 1, sliderW, 6, {
            borderColor: isUltra ? p.effortUltra : p.permission,
            title: "/effort · 42-col Reasoning Slider (←/→ or Tab)",
            titleColor: isUltra ? p.effortUltra : p.permission
          })
          const barFilled = Math.round(((effIdx + 1) / levels.length) * 42)
          buf.putSpans(3, 3, [
            { text: "━".repeat(barFilled), style: { fg: isUltra ? p.effortUltra : p.claude, bold: true } },
            { text: "─".repeat(Math.max(0, 42 - barFilled)), style: { fg: p.borderSubtle } },
            { text: ` ${effName}`, style: { fg: isUltra ? p.effortUltra : p.claude, bold: true } }
          ], sliderW - 5)
          buf.putSpans(3, 4, [
            { text: "○ low · ◐ medium · ◯ high · ", style: { fg: p.secondaryFg } },
            { text: "✦ xhigh · ✦ ultracode", style: { fg: p.effortUltra, bold: true } }
          ], sliderW - 5)

          const cmds: ReadonlyArray<readonly [string, string]> = [
            ["/effort", "Adjust model thinking & ultracode budget"],
            ["/tui", "Toggle flicker-free fullscreen alt-screen"],
            ["/ultraplan", "Launch cloud multi-agent architecture plan"],
            ["/context", "Inspect 10×10 ⛁/⛝/⛶ token grid"]
          ]
          const cmdSel = state.cursorIdx % cmds.length
          buf.drawBox(1, 8, Math.min(w - 2, 74), 6, {
            borderColor: p.borderStrong,
            title: "/ Slash Fuzzy Command Popup (↑/↓)"
          })
          cmds.forEach(([cmd, desc], idx) => {
            const active = idx === cmdSel
            buf.putSpans(3, 9 + idx, [
              { text: active ? "❯ " : "  ", style: { fg: p.claude, bold: true } },
              { text: cmd.padEnd(14, " "), style: { fg: active ? p.claude : p.canvasFg, bold: active } },
              { text: desc, style: { fg: p.secondaryFg } }
            ], Math.min(w - 6, 68))
          })

          const compY = Math.max(15, h - 5)
          buf.drawPromptInput(0, compY, w, {
            mode: isUltra ? "ultracode" : "normal",
            promptText: "Design zero-flicker Ink cell diffing with ",
            rightBadge: `✦ ${effName.toUpperCase()}`,
            footerLeft: "Keyword magic: `ultrathink` triggers cosine shimmer",
            footerRight: `effortUltra ${p.effortUltra}`
          })
          buf.putShimmerText(44, compY + 1, "ultrathink", p.effortUltra, "#ffffff", (state.stepTick * 2 + 4) % 10)
          return
        }

        if (variant === "vim-and-chords") {
          buf.drawBox(1, 1, w - 2, 11, {
            borderColor: p.borderStrong,
            title: "19-Context Keybinding Engine (~/.claude/keybindings.json)",
            rightTitle: "Esc / i toggles Vim"
          })
          const contexts = [
            "Global · Chat · Autocomplete · Confirmation · Permission · Transcript",
            "HistorySearch · Task · Workflow · ThemePicker · Help · Attachments",
            "Footer · MessageSelector · DiffDialog · ModelPicker · Select · Plugin · Settings"
          ]
          contexts.forEach((line, i) => buf.put(3, 3 + i, line, { fg: i === 0 ? p.canvasFg : p.secondaryFg }, w - 6))
          buf.hRule(3, 7, w - 6, "╌", { fg: p.borderSubtle })
          buf.putSpans(3, 8, [
            { text: "Chord state machine: ", style: { fg: p.dimFg } },
            { text: " ctrl+x … ", style: { fg: "#000000", bg: p.warning, bold: true } },
            { text: " awaiting 2nd key → ", style: { fg: p.secondaryFg } },
            { text: "[e] $EDITOR  [k] kill agents  [m] model", style: { fg: p.permission } }
          ], w - 6)
          buf.put(3, 10, "Vim motions: ciw / daw / gg / G / f{char} / yy / p · Esc enters NORMAL", { fg: p.dimFg }, w - 6)

          const compY = Math.max(13, h - 6)
          buf.drawPromptInput(0, compY, w, {
            mode: "normal",
            promptText: "Refactor keybinding chord timeout to 1500ms█",
            rightBadge: "ctrl+x …"
          })
          const vimBadge = state.vimNormal ? " -- NORMAL -- " : " -- INSERT -- "
          const vimColor = state.vimNormal ? p.claude : p.success
          buf.putSpans(1, compY + 3, [
            { text: vimBadge, style: { fg: "#000000", bg: vimColor, bold: true } },
            { text: "  ctrl+x … (chord pending) · shift+tab cycle mode", style: { fg: p.secondaryFg } }
          ], w - 2)
          return
        }

        // Default: "normal-and-hud" — Atomic pills, queued steer, accept-edits HUD
        const frame = CLAUDE_SPINNER_FRAMES[state.stepTick % CLAUDE_SPINNER_FRAMES.length]!
        buf.putSpans(1, 1, [
          { text: `${frame} `, style: { fg: p.claude, bold: true } },
          { text: "Patching ", style: { fg: p.claudeShimmer, bold: true } },
          { text: "src/tui/scenes/claudeCatalogA.ts… (12.4s · ↓ 1.8k tokens)", style: { fg: p.secondaryFg } }
        ], w - 2)
        buf.drawToolBullet(1, 3, {
          bulletColor: p.success,
          toolName: "Read",
          argsPreview: "src/tui/claude/claudeCanvas.ts",
          resultLine: "Read 546 lines"
        })

        const compY = Math.max(9, h - 7)
        buf.fillRect(1, compY - 2, w - 2, 1, p.composerSidebarBg)
        buf.putSpans(2, compY - 2, [
          { text: "❯ ", style: { fg: p.dimFg } },
          { text: "Keep cols: 80 side-by-side clean without wrapping", style: { fg: p.secondaryFg, italic: true } },
          { text: "  (queued steer · ↑ to edit)", style: { fg: p.permission } }
        ], w - 4)

        buf.drawPromptInput(0, compY, w, {
          mode: "normal",
          promptText: "",
          rightBadge: "2 ATTACHMENTS",
          footerLeft: "⏵⏵ accept edits on (shift+tab to cycle)",
          footerRight: "42% ctx · $0.18 · Fable 5.2"
        })
        buf.putSpans(2, compY + 1, [
          { text: "[Pasted text #1 +48 lines]", style: { fg: p.permission, bg: p.userMessageBg, bold: true } },
          { text: " ", style: {} },
          { text: "[Image #1]", style: { fg: p.claude, bg: p.userMessageBg, bold: true } },
          { text: " Compare layout density against screenshot█", style: { fg: p.canvasFg } }
        ], w - 4)
        buf.putSpans(2, compY + 4, [
          { text: "main* ", style: { fg: p.planMode, bold: true } },
          { text: "· 2 teammates active · ↯ fast off · Backspace deletes whole pill atomically", style: { fg: p.dimFg } }
        ], w - 4)
      },
      { maxCursor: 6, maxTabs: 5 }
    )
}

const claudeTranscriptDiffAndCodeModeScene: TuiSceneDefinition = {
  id: "claude-transcript-diff-and-codemode",
  title: "Claude Code TUI — ⏺ Gutter, 700ms Rollup, Unified Word Diff & Code Mode REPL",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: { claudeTheme: "claude-dark", cols: 106, rows: 25, variant: "exploration-rollup" },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 106, 60, 148),
    rows: clampInt(args["rows"], 25, 16, 42)
  }),
  mount: (ctx) =>
    mountClaudeScene(
      ctx,
      (buf, state) => {
        const p = buf.palette
        const w = buf.cols
        const h = buf.rows
        const variant = String(ctx.args["variant"] ?? "exploration-rollup")

        if (variant === "structured-diff") {
          buf.drawToolBullet(1, 1, {
            bulletColor: p.success,
            toolName: "Update",
            argsPreview: "src/tui/theme.ts",
            resultLine: "Added 4 lines, removed 2 lines"
          })
          const dw = w - 6
          buf.drawDiffLine(5, 3, dw, 38, "ctx", [{ text: "export const resolveSemanticDiff = (mode: ThemeMode) => ({" }])
          buf.drawDiffLine(5, 4, dw, 39, "del", [
            { text: "  addedBg: " },
            { text: `"#14331d"`, wordHighlight: true },
            { text: ", wordBg: " },
            { text: `"#1f542f"`, wordHighlight: true }
          ])
          buf.drawDiffLine(5, 5, dw, 40, "del", [
            { text: "  stalledColor: " },
            { text: "palette.warning", wordHighlight: true }
          ])
          buf.drawDiffLine(5, 6, dw, 39, "add", [
            { text: "  addedBg: " },
            { text: `"#1d4227"`, wordHighlight: true },
            { text: ", wordBg: " },
            { text: `"#2d7d4a"`, wordHighlight: true },
            { text: "," }
          ])
          buf.drawDiffLine(5, 7, dw, 40, "add", [
            { text: "  removedWordBg: " },
            { text: `"#8f3b4b"`, wordHighlight: true },
            { text: "," }
          ])
          buf.drawDiffLine(5, 8, dw, 41, "add", [
            { text: "  stalledColor: " },
            { text: `"#ab2b3f"`, wordHighlight: true },
            { text: " // >3s→5s stalledRed" }
          ])
          buf.drawDiffLine(5, 9, dw, 42, "add", [
            { text: "  daltonizedSafe: " },
            { text: "mode.includes(\"daltonized\")", wordHighlight: true }
          ])
          buf.drawDiffLine(5, 10, dw, 43, "ctx", [{ text: "})" }])
          buf.hRule(5, 12, dw, "╌", { fg: p.borderSubtle })
          buf.putSpans(1, 14, [
            { text: "⏺ ", style: { fg: p.claude, bold: true } },
            { text: "Unified single-column word diff (`diffAddedWordBg` / `diffRemovedWordBg` inline spans).", style: { fg: p.canvasFg } }
          ], w - 2)
          buf.drawPromptInput(0, h - 4, w, {
            mode: "normal",
            promptText: "Apply same word-level diff tokens to daltonized light…",
            footerLeft: "⏵⏵ accept edits on · 2-col <NoSelect> ⏺ gutter",
            footerRight: "Fable 5.2"
          })
          return
        }

        if (variant === "code-mode-repl") {
          buf.putSpans(1, 1, [
            { text: "⏺ ", style: { fg: p.effortUltra, bold: true } },
            { text: "Code", style: { fg: p.canvasFg, bold: true } },
            { text: "(Batch inspect & patch 6 MCP schemas)", style: { fg: p.secondaryFg } },
            { text: "  v2.1.323+ Code Mode", style: { fg: p.effortUltra, bold: true } }
          ], w - 2)
          buf.putSpans(1, 2, [
            { text: "  ⎿  ", style: { fg: p.dimFg } },
            { text: "REPL'ing 6 times ", style: { fg: p.effortUltra, bold: true } },
            { text: "(single model turn · press o/Enter to toggle virtual inner tools)", style: { fg: p.dimFg } }
          ], w - 2)

          const calls: ReadonlyArray<readonly [string, string, string]> = [
            ["mcp.github.getSchema(\"pulls\")", "200 OK · 14 fields", "4ms"],
            ["mcp.linear.getSchema(\"issues\")", "200 OK · 19 fields", "6ms"],
            ["mcp.postgres.describeTable(\"sessions\")", "11 cols · jsonb", "3ms"],
            ["mcp.sentry.getSchema(\"events\")", "patched nullable", "5ms"],
            ["mcp.slack.getSchema(\"channels\")", "cached ETag hit", "1ms"],
            ["tools.Write(\"schemas.lock.json\")", "wrote 184 lines", "2ms"]
          ]
          calls.forEach(([call, out, dur], idx) => {
            const active = state.cursorIdx % calls.length === idx
            buf.putSpans(5, 4 + idx, [
              { text: idx === calls.length - 1 ? "└─ " : "├─ ", style: { fg: p.borderStrong } },
              { text: "⏺ ", style: { fg: p.success } },
              { text: call.padEnd(36, " "), style: { fg: active ? p.effortUltra : p.canvasFg, bold: active } },
              { text: `${out} `, style: { fg: p.secondaryFg } },
              { text: `(${dur})`, style: { fg: p.dimFg } }
            ], w - 7)
          })
          buf.drawBox(5, 11, w - 7, 5, {
            borderStyle: "dashed",
            borderColor: p.effortUltra,
            title: "In-VM JS Orchestrator (Zero Intermediate LLM Round-Trips)"
          })
          buf.put(7, 13, "const schemas = await Promise.all(servers.map(s => tools.mcp.inspect(s)));", { fg: p.syntaxStorage }, w - 11)
          buf.put(7, 14, "return schemas.filter(s => s.drift > 0).length; // → 1 patched, 84% fewer tokens", { fg: p.syntaxComment }, w - 11)
          buf.drawPromptInput(0, h - 4, w, {
            mode: "ultracode",
            promptText: "Run Code Mode verification across remaining 12 MCP tools…",
            footerLeft: "✦ ultracode · transparent virtual tool tree",
            footerRight: "21ms total RPC"
          })
          return
        }

        if (variant === "thinking-and-stalled") {
          const peak = (14 - (state.stepTick * 2) % 15)
          const spin = CLAUDE_SPINNER_FRAMES[state.stepTick % CLAUDE_SPINNER_FRAMES.length]!
          buf.put(1, 1, `${spin} `, { fg: p.claude, bold: true })
          const endX = buf.putShimmerText(3, 1, "Thinking…", p.claude, p.claudeShimmer, peak)
          buf.put(endX + 1, 1, "(4.1s · ↓ 920 tokens · R→L cosine wave · o to expand)", { fg: p.dimFg }, w - endX - 2)
          buf.putSpans(1, 2, [
            { text: "  ⎿  ", style: { fg: p.dimFg } },
            { text: "Comparing Ink 2D cell-diff vs Yoga layout invalidation bounds…", style: { fg: p.secondaryFg, italic: true } }
          ], w - 2)

          buf.hRule(1, 5, w - 2, "╌", { fg: p.borderSubtle })
          buf.put(1, 6, "Stalled-Stream Detection (>3s → 5s linear RGB lerp to stalledRed #ab2b3f):", { fg: p.secondaryFg, bold: true }, w - 2)

          buf.putSpans(1, 8, [
            { text: "✻ Thinking… ", style: { fg: p.stalledRed, bold: true } },
            { text: "(6.8s since last SSE token · stream stalled → #ab2b3f)", style: { fg: p.stalledRed } }
          ], w - 2)
          buf.putSpans(1, 9, [
            { text: "  ⎿  ", style: { fg: p.stalledRed } },
            { text: "No modal interruption — spinner & verb shift crimson until next delta arrives", style: { fg: p.secondaryFg } }
          ], w - 2)

          buf.drawBox(1, 11, w - 2, 5, {
            borderColor: p.stalledRed,
            title: "Stall Lerp Timeline (0s → 3s normal · 3s → 5s ramp · >=5s stalledRed)"
          })
          buf.putSpans(3, 13, [
            { text: "0.0s–3.0s ", style: { fg: p.dimFg } },
            { text: "████ claude ", style: { fg: p.claude } },
            { text: "→ 3.0s–5.0s ", style: { fg: p.dimFg } },
            { text: "▒▒▒▒ lerp ", style: { fg: "#c2514b" } },
            { text: "→ >=5.0s ", style: { fg: p.dimFg } },
            { text: "████ stalledRed (#ab2b3f)", style: { fg: p.stalledRed, bold: true } }
          ], w - 6)
          buf.drawPromptInput(0, h - 4, w, {
            mode: "normal",
            promptText: "Press Up/Down to advance R→L shimmer frame…",
            footerLeft: "12-frame symmetric spinner (· ✢ ✳ ✶ ✻ ✽)",
            footerRight: `stalledRed ${p.stalledRed}`
          })
          return
        }

        if (variant === "markdown-and-bash-bg") {
          buf.drawToolBullet(1, 1, {
            bulletColor: p.claude,
            toolName: "Bash",
            argsPreview: "pnpm --filter storybook test:tui",
            suffix: "running · 4.2s",
            resultLine: "PASS src/tui/claude/claudePalette.test.ts (18 passed)"
          })
          buf.put(6, 3, "… +31 lines tailing live (ctrl+b to run in background · ctrl+o to expand)", { fg: p.permission }, w - 8)

          buf.putSpans(1, 5, [
            { text: "⏺ ", style: { fg: p.canvasFg, bold: true } },
            { text: "Token & latency benchmark across TUI renderers:", style: { fg: p.canvasFg, bold: true } }
          ], w - 2)
          const tbl = [
            "┌──────────────────────┬───────────┬────────────────────┐",
            "│ Surface              │ Frame p99 │ Highlighting       │",
            "├──────────────────────┼───────────┼────────────────────┤",
            "│ Claude Ink Screen    │   2.4 ms  │ Monokai STORAGE_KW │",
            "│ Psionic OpenTUI      │   0.9 ms  │ Tree-sitter + Math │",
            "└──────────────────────┴───────────┴────────────────────┘"
          ]
          tbl.forEach((row, i) => buf.put(3, 6 + i, row, { fg: i === 1 ? p.claude : p.secondaryFg, bold: i === 1 }, w - 5))

          buf.drawBox(3, 13, Math.min(w - 5, 72), 5, {
            borderColor: p.borderSubtle,
            title: "ts · Monokai STORAGE_KEYWORDS"
          })
          buf.putSpans(5, 14, [
            { text: "export const ", style: { fg: p.syntaxKeyword, bold: true } },
            { text: " PaletteMode", style: { fg: p.syntaxStorage } },
            { text: " = ", style: { fg: p.canvasFg } },
            { text: "\"claude-darklit\"", style: { fg: p.syntaxString } }
          ], w - 10)
          buf.putSpans(5, 15, [
            { text: "readonly ", style: { fg: p.syntaxStorage, italic: true } },
            { text: "mountScene", style: { fg: p.syntaxFn } },
            { text: ": () => ", style: { fg: p.canvasFg } },
            { text: "72", style: { fg: p.syntaxNumber } },
            { text: " // STORAGE_KEYWORDS", style: { fg: p.syntaxComment } }
          ], w - 10)
          buf.drawPromptInput(0, h - 4, w, {
            mode: "normal",
            promptText: "Promote Bash test watcher to background task…",
            footerLeft: "ctrl+b background bash · GFM box tables",
            footerRight: "Fable 5.2"
          })
          return
        }

        // Default: "exploration-rollup" — 700ms monotonic CollapsedReadSearchContent
        buf.putSpans(1, 1, [
          { text: "❯ ", style: { fg: p.claude, bold: true } },
          { text: "Audit how theme tokens & side-by-side stages wire up across storybook", style: { fg: p.canvasFg, bg: p.userMessageBg } }
        ], w - 2)

        buf.putSpans(1, 3, [
          { text: "⏺ ", style: { fg: p.success, bold: true } },
          { text: "Searched for 3 patterns, read 5 files ", style: { fg: p.canvasFg, bold: true } },
          { text: state.expanded ? "(ctrl+o / o to collapse)" : "(ctrl+o / o to expand)", style: { fg: p.dimFg } }
        ], w - 2)
        buf.putSpans(1, 4, [
          { text: "  ⎿  ", style: { fg: p.dimFg } },
          { text: "700ms monotonic latch (`CollapsedReadSearchContent`) prevents single-frame flicker", style: { fg: p.secondaryFg } }
        ], w - 2)

        if (state.expanded) {
          const steps = [
            "Grep(\"makeClaudeSideBySideComparisonTarget\") → 2 files",
            "Grep(\"CLAUDE_THEME_NAMES\") → 3 files",
            "Read(src/tui/claude/claudePalette.ts) → 433 lines",
            "Read(src/tui/claude/claudeCanvas.ts) → 546 lines",
            "Read(src/tui/TuiComparisonStage.ts) → 493 lines"
          ]
          steps.forEach((s, idx) => {
            buf.putSpans(5, 6 + idx, [
              { text: "⎿  ", style: { fg: p.dimFg } },
              { text: s, style: { fg: p.secondaryFg } }
            ], w - 7)
          })
        } else {
          buf.drawBox(3, 6, w - 5, 5, {
            borderStyle: "round",
            borderColor: p.borderSubtle,
            title: "Anti-Flicker Exploration Coalescer (700ms Hold)"
          })
          buf.put(5, 8, "• Consecutive Read / Grep / Glob calls merge into one monotonic summary row", { fg: p.secondaryFg }, w - 9)
          buf.put(5, 9, "• Press o / Enter / Space in this canvas to expand all 8 underlying calls", { fg: p.permission }, w - 9)
        }

        const spin = CLAUDE_SPINNER_FRAMES[state.stepTick % CLAUDE_SPINNER_FRAMES.length]!
        buf.putSpans(1, 13, [
          { text: `${spin} `, style: { fg: p.claude, bold: true } },
          { text: "Reading ", style: { fg: p.claudeShimmer, bold: true } },
          { text: "1 file, searching for 1 pattern… (held 700ms before swap)", style: { fg: p.secondaryFg } }
        ], w - 2)

        buf.drawPromptInput(0, h - 4, w, {
          mode: "normal",
          promptText: "Press o or Enter to toggle expanded exploration group…",
          footerLeft: "2-col <NoSelect> ⏺ gutter · 5-col '  ⎿  ' connector",
          footerRight: "Fable 5.2 · 18% ctx"
        })
      },
      { maxCursor: 6, maxTabs: 5 }
    )
}

export const claudeCatalogAScenes: ReadonlyArray<TuiSceneDefinition> = [
  claudeWelcomeAndThemesScene,
  claudeComposerAndModesScene,
  claudeTranscriptDiffAndCodeModeScene
]
