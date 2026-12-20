import { CodexRatatuiBuffer } from "../codex/codexCanvas.ts"
import { blendHex, resolveCodexPalette } from "../codex/codexPalette.ts"
import type { TuiMountedScene, TuiSceneDefinition, TuiSceneKeyInput } from "../workerTypes.ts"

const clampInt = (v: unknown, def: number, min: number, max: number): number => {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : def
  return Math.max(min, Math.min(max, n))
}

const mountBufferScene = (
  ctx: { readonly renderer: any; readonly cols: number; readonly rows: number; readonly args: Record<string, unknown> },
  paint: (buf: CodexRatatuiBuffer, state: { cursorIdx: number; tabIdx: number }) => void,
  options?: { readonly maxCursor?: number; readonly maxTabs?: number }
): TuiMountedScene => {
  const palette = resolveCodexPalette(ctx.args["codexTheme"] ?? ctx.args["theme"])
  const state = {
    cursorIdx: clampInt(ctx.args["selectedIndex"], 0, 0, Math.max(0, (options?.maxCursor ?? 6) - 1)),
    tabIdx: clampInt(ctx.args["activeTab"], 0, 0, Math.max(0, (options?.maxTabs ?? 4) - 1))
  }

  const first = new CodexRatatuiBuffer(ctx.cols, ctx.rows, palette)
  paint(first, state)
  const mounted = first.mountToRenderer(ctx.renderer)

  const redraw = () => {
    const next = new CodexRatatuiBuffer(ctx.cols, ctx.rows, palette)
    paint(next, state)
    mounted.updateFrom(next)
  }

  return {
    defaultBgHex: palette.canvasBg,
    defaultFgHex: palette.canvasFg,
    onKey: (input: TuiSceneKeyInput) => {
      const maxC = Math.max(1, options?.maxCursor ?? 6)
      const maxT = Math.max(1, options?.maxTabs ?? 4)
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
      }
    },
    onRowClick: (row: number) => {
      const maxC = Math.max(1, options?.maxCursor ?? 6)
      state.cursorIdx = Math.max(0, Math.min(maxC - 1, row % maxC))
      redraw()
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Codex Foundations, Palettes, Session Header & Ambient Motion
// ---------------------------------------------------------------------------

const codexFoundationsAndMotionScene: TuiSceneDefinition = {
  id: "codex-foundations-and-motion",
  title: "Codex TUI — Palettes, 3D Blossom, Effort Ignition, Voice Split-Flap & Pets",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: {
    codexTheme: "codex-dark",
    cols: 100,
    rows: 26,
    variant: "palettes"
  },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 100, 52, 148),
    rows: clampInt(args["rows"], 26, 16, 44)
  }),
  mount: (ctx) =>
    mountBufferScene(
      ctx,
      (buf, state) => {
        const p = buf.palette
        const w = buf.cols
        const variant = String(ctx.args["variant"] ?? "palettes")

        if (variant === "blossom-header") {
          // SessionHeaderHistoryCell (borderless) + getting_started + 3D Braille Blossom
          buf.putSpans(2, 1, [
            { text: ">_ ", style: { fg: p.accent, bold: true } },
            { text: "OpenAI Codex", style: { fg: p.canvasFg, bold: true } },
            { text: " (v0.179.0-alpha.5.1)", style: { fg: p.dimFg } }
          ])
          buf.put(5, 2, "~/work/projects/repos/codex", { fg: p.dimFg })
          buf.putSpans(2, 3, [
            { text: "permissions: ", style: { fg: p.dimFg } },
            { text: "YOLO mode", style: { fg: p.magenta, bold: true } }
          ])

          // 3D-lit Braille Blossom stage (`empty_state_animation/*`: 5-light studio SDF morph)
          const blossomArt = [
            "            ⢀⣠⣤⣶⣶⣦⣄⡀     ⢀⣠⣤⣶⣶⣦⣄⡀            ",
            "          ⣠⣾⣿⣿⣿⣿⣿⣿⣿⣷⣄ ⣠⣾⣿⣿⣿⣿⣿⣿⣿⣷⣄          ",
            "         ⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿         ",
            "      ⢀⣠⣾⣿⣿⣿⣿⣿⣿⣿⣿⠟⠋⠉⠙⠻⣿⣿⣿⣿⣿⣿⣿⣿⣷⣄⡀      ",
            "    ⣠⣾⣿⣿⣿⣿⣿⣿⣿⣿⡿⠋  ⢀⣀⡀  ⠙⢿⣿⣿⣿⣿⣿⣿⣿⣿⣷⣄    ",
            "   ⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⠃  ⣰⣿⣿⣿⣆  ⠘⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿   ",
            "   ⠻⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⡄  ⠹⣿⣿⣿⠏  ⢠⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⠟   ",
            "     ⠙⠻⣿⣿⣿⣿⣿⣿⣿⣿⣷⣄  ⠈⠉⠁  ⣠⣾⣿⣿⣿⣿⣿⣿⣿⣿⠟⠋     ",
            "         ⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿         ",
            "          ⠙⢿⣿⣿⣿⣿⣿⣿⣿⡿⠋ ⠙⢿⣿⣿⣿⣿⣿⣿⣿⡿⠋          "
          ]
          const bx = Math.max(2, Math.floor((w - 50) / 2))
          for (let i = 0; i < blossomArt.length; i += 1) {
            const shade = blendHex(p.accent, p.canvasFg, (i % 4) * 0.24)
            buf.put(bx, 5 + i, blossomArt[i]!, { fg: shade, bold: i >= 3 && i <= 6 })
          }

          buf.put(2, 16, "To get started, describe a task or try one of these commands:", { fg: p.dimFg })
          const cmds: ReadonlyArray<readonly [string, string]> = [
            ["/init", " - create an AGENTS.md file with instructions for Codex"],
            ["/status", " - show current session configuration"],
            ["/permissions", " - choose what Codex is allowed to do"],
            ["/model", " - choose what model and reasoning effort to use"]
          ]
          cmds.forEach(([cmd, desc], idx) => {
            buf.putSpans(2, 18 + idx, [
              { text: cmd, style: { fg: p.canvasFg } },
              { text: desc, style: { fg: p.dimFg } }
            ])
          })
          buf.drawCodexComposer({
            x: 0,
            y: buf.rows - 4,
            w,
            text: "Ask Codex to do anything",
            isPlaceholder: true,
            leftHint: "← for agents · ? for shortcuts",
            rightHint: "gpt-6.3-astra high · 100% context left"
          })
          return
        }

        if (variant === "ignition-starfield") {
          buf.put(2, 1, "Motion & Micro-Physics: Astra Starfield + Max/Ultra Effort Ignition + Statusline Kerning", {
            fg: p.canvasFg,
            bold: true
          })
          buf.put(2, 3, "1. EffortStatusLineTransition (`effort_status_line_transition_frames.snap`):", {
            fg: p.secondaryFg
          })
          const frames: ReadonlyArray<readonly [string, string, string]> = [
            ["MAX    0ms", "gpt-5.4 high · main            ", p.secondaryFg],
            ["MAX  520ms", "                  gpt-5.4 high ", p.dimFg],
            ["MAX  680ms", "  M           A           X    ", p.goldLuna],
            ["MAX 1050ms", "           M  A  X             ", p.goldLuna],
            ["MAX 1320ms", "            M A X              ", p.goldLuna],
            ["MAX 2020ms", "gpt-5.4 max · main             ", p.canvasFg]
          ]
          frames.forEach(([ts, cell, col], i) => {
            buf.putSpans(4, 4 + i, [
              { text: `${ts} │`, style: { fg: p.dimFg } },
              { text: cell, style: { fg: col, bold: i >= 2 && i <= 4 } },
              { text: "│", style: { fg: p.dimFg } }
            ])
          })

          buf.put(2, 11, "2. Astra Composer Braille Starfield (`sparkle_field.rs`: 20% density, sin^12 twinkle):", {
            fg: p.secondaryFg
          })
          buf.fillRect(2, 12, w - 4, 3, p.surfaceTintBg, p.canvasFg)
          const stars = ["⠁", "⠂", "⠄", "⠈", "⠐", "⠠", "⡀", "⢀"]
          for (let r = 0; r < 3; r += 1) {
            for (let c = 4; c < w - 4; c += 5) {
              const st = stars[(c + r * 3) % stars.length]!
              buf.put(c, 12 + r, st, { fg: blendHex(p.accent, p.surfaceTintBg, 0.55), bg: p.surfaceTintBg })
            }
          }
          buf.put(2, 13, "›", { fg: p.goldLuna, bg: p.surfaceTintBg, bold: true })
          buf.put(4, 13, "Ask GPT-6.3 Astra…", { fg: p.dimFg, bg: p.surfaceTintBg })

          buf.put(2, 16, "3. Ultra Effort Ignition Wave (`effort_ignition.rs`: 33ms wave + · ✦ ✧ sparks):", {
            fg: p.secondaryFg
          })
          for (let r = 0; r < 3; r += 1) {
            for (let c = 2; c < w - 2; c += 1) {
              const wave = Math.max(0, Math.sin(((c - 2) / Math.max(12, w - 4)) * Math.PI))
              const cellBg = blendHex(p.violetUltra, p.surfaceTintBg, wave * 0.42)
              buf.put(c, 17 + r, " ", { bg: cellBg })
              if ((c + r * 7) % 11 === 0 && c > 28) {
                const spark = ["·", "✦", "✧"][(c + r) % 3]!
                buf.put(c, 17 + r, spark, { fg: p.violetUltra, bg: cellBg, bold: true })
              }
            }
          }
          buf.put(2, 18, "»", {
            fg: p.violetUltra,
            bg: blendHex(p.violetUltra, p.surfaceTintBg, 0.12),
            bold: true
          })
          buf.put(4, 18, "Verify lock-free ringbuffer invariants", {
            fg: p.canvasFg,
            bg: blendHex(p.violetUltra, p.surfaceTintBg, 0.25),
            bold: true
          })
          buf.putRight(w - 3, 21, "gpt-6.3-astra ultra · 98% context left", { fg: p.violetUltra })
          return
        }

        if (variant === "voice-splitflap") {
          buf.put(2, 1, "Realtime WebRTC Voice: Solari Split-Flap Transcript + Composer VoiceStrip", {
            fg: p.canvasFg,
            bold: true
          })
          buf.put(2, 3, "Solari Mechanical Split-Flap Board (`realtime_split_flap.rs`: 45ms tick, role afterglow):", {
            fg: p.secondaryFg
          })
          buf.fillRect(2, 4, w - 4, 8, "#07080b", "#d4d4d8")
          buf.putSpans(4, 5, [
            { text: "YOU   ", style: { fg: p.cyan, bg: "#07080b", bold: true } },
            { text: "CHECK WHY THE WEBSOCKET PUMP DROPPED FRAME ", style: { fg: "#e4e4e7", bg: "#07080b" } },
            { text: "17", style: { fg: p.cyan, bg: "#132a38", bold: true } }
          ])
          buf.putSpans(4, 7, [
            { text: "CODEX ", style: { fg: p.magenta, bg: "#07080b", bold: true } },
            { text: "WS_PUMP SPLIT THE 1.4MB PAYLOAD AT 1MB BOUND", style: { fg: "#e4e4e7", bg: "#07080b" } },
            { text: "ARY", style: { fg: p.magenta, bg: "#2d1636", bold: true } },
            { text: " ▒#", style: { fg: "#71717a", bg: "#18181b" } }
          ])
          buf.put(4, 10, "• Spoken Artifact: codex-api/src/endpoint/responses_websocket.rs:79-142", {
            fg: p.secondaryFg,
            bg: "#07080b"
          })

          buf.put(2, 14, "Active VoiceStrip inside ChatComposer (`voice_strip.rs` — press Tab to toggle mute):", {
            fg: p.secondaryFg
          })
          buf.drawCodexComposer({
            x: 2,
            y: 15,
            w: w - 4,
            voiceStrip: { muted: state.tabIdx % 2 === 1, keyHint: "f8" },
            promptGlyph: "›",
            promptColor: p.red,
            text: "Type while on live voice call or speak to interrupt…",
            isPlaceholder: true,
            leftHint: "f8 mute/unmute · /voice stop",
            rightHint: "Juniper · Live WebRTC"
          })
          return
        }

        if (variant === "ocean-and-pets") {
          buf.putSpans(2, 1, [
            { text: "Seasonal 2026 Deep Ocean Film (`recap/ocean/*`) & Sixel `/pets` ", style: { fg: p.canvasFg, bold: true } },
            { text: "[SKIP IN PSIONIC]", style: { fg: p.red, bold: true } }
          ])
          // Ocean film (`320x144` software canvas projected via Kitty z=-1 / 2x2 quadrants)
          const oceanW = Math.min(w - 4, 54)
          buf.drawHalfBlockGraphic(2, 3, oceanW, 9, (px, py, tw, th) => {
            const dx = (px - tw * 0.5) / 10
            const dy = (py - th * 0.38) / 5
            const bell = dx * dx + dy * dy
            if (bell < 1.0 && py < th * 0.45) return "#7dd3fc"
            if (Math.abs(dx) < 0.45 && py >= th * 0.45 && py < th * 0.85 && (px + py) % 3 === 0) {
              return "#c084fc"
            }
            const depth = py / Math.max(1, th)
            return blendHex("#041024", "#0c2d4d", 1 - depth)
          })
          buf.put(4, 4, "2026 RECAP · Bargmannia & Phacellophora", { fg: "#e0f2fe", bg: "#0b2847", bold: true })
          buf.put(4, 10, "40s 4-voice synth (Floor · Wash · Silk · Mallet)", { fg: "#bae6fd", bg: "#05152c" })

          // Pets catalog on right or below
          const px = oceanW + 6 < w - 24 ? oceanW + 5 : 2
          const py = oceanW + 6 < w - 24 ? 3 : 13
          buf.put(px, py, "/pets Sixel/Kitty Sprite Strip (`pets/*`):", { fg: p.secondaryFg, bold: true })
          const pets = ["codex (Waiting)", "dewey (Running)", "fireball (Failed)", "stacky (Review)"]
          pets.forEach((pet, i) => {
            const sel = i === state.cursorIdx % pets.length
            buf.put(px, py + 2 + i, `${sel ? "› " : "  "}${pet}`, {
              fg: sel ? p.selectionFg : p.canvasFg,
              bg: sel ? p.selectionBg : p.canvasBg,
              bold: sel
            })
          })
          buf.drawHalfBlockGraphic(px + 2, py + 7, 10, 4, (x, y) => {
            if (x >= 2 && x <= 7 && y >= 1 && y <= 6) {
              if ((x === 3 || x === 6) && y === 3) return "#11111b"
              return state.cursorIdx % 2 === 0 ? "#63a8f8" : "#f97316"
            }
            return p.canvasBg
          })
          buf.drawCodexComposer({
            x: 2,
            y: buf.rows - 4,
            w: w - 4,
            text: "/pets select",
            leftHint: "PET_TARGET_HEIGHT_PX = 75 (10px above composer)",
            rightHint: "Kitty U+10EEEE / Sixel RGB332"
          })
          return
        }

        // Default: "palettes" — Model `.tmTheme` + WCAG 4.5:1 Surface Tints + `/theme` live diff preview
        buf.put(2, 1, "Codex Color Engine: OSC 10/11 + DECSET ?2031 + WCAG 4.5:1 + 6 Model .tmTheme Palettes", {
          fg: p.canvasFg,
          bold: true
        })
        const swatches: ReadonlyArray<readonly [string, string, string]> = [
          ["canvasBg", p.canvasBg, "Probed OSC 11 terminal canvas"],
          ["user_message_bg", p.surfaceTintBg, p.isLight ? "4% black shade" : "12% white shade (composer/menus/plan)"],
          ["history_prompt", p.historyPromptBg, p.isLight ? "2% black shade" : "16% white shade (submitted prompt)"],
          ["question_surface", p.questionTintBg, "15% accent blend (collapsed async questions)"],
          ["selection_style", p.selectionBg, "CHATGPT_BLUE + contrast-verified fg"]
        ]
        swatches.forEach(([name, hex, note], idx) => {
          const y = 3 + idx
          buf.fillRect(2, y, 22, 1, hex, p.canvasFg)
          buf.put(3, y, `${name}`, { fg: idx === 4 ? p.selectionFg : p.canvasFg, bg: hex, bold: true })
          buf.put(26, y, `${hex} · ${note}`, { fg: p.secondaryFg })
        })

        // `/theme` picker with side-by-side Rust diff preview (`theme_picker.rs`)
        buf.fillRect(2, 10, w - 4, 13, p.surfaceTintBg, p.canvasFg)
        buf.put(4, 11, "Select syntax theme (/theme)", { fg: p.canvasFg, bg: p.surfaceTintBg, bold: true })
        const themes = [
          ["catppuccin-mocha (adaptive dark)", "#63a8f8"],
          ["ada (model dark · #5FAFFF)", "#5fafff"],
          ["curie (model dark · #D7AF00)", "#d7af00"],
          ["babbage (model light · #008700)", "#4ade80"],
          ["cushman (model light · #0087FF)", "#38bdf8"],
          ["davinci (model light · #D75F00)", "#fb923c"]
        ] as const
        const listW = Math.min(38, Math.floor((w - 8) * 0.46))
        themes.forEach(([label, acc], idx) => {
          const sel = idx === state.cursorIdx % themes.length
          const ry = 13 + idx
          if (sel) buf.fillRect(4, ry, listW, 1, p.selectionBg, p.selectionFg)
          buf.put(4, ry, `${sel ? "› " : "  "}${label}`, {
            fg: sel ? p.selectionFg : p.canvasFg,
            bg: sel ? p.selectionBg : p.surfaceTintBg,
            bold: sel
          }, listW)
          buf.put(4 + listW - 3, ry, "●", {
            fg: acc,
            bg: sel ? p.selectionBg : p.surfaceTintBg
          })
        })

        if (w >= 76) {
          const dx = 6 + listW
          const dw = w - dx - 4
          buf.put(dx, 12, "src/lib.rs (+2 -1)", { fg: p.secondaryFg, bg: p.surfaceTintBg, bold: true }, dw)
          const diffRows: ReadonlyArray<readonly [string, string, string, string]> = [
            [" 14  ", "pub fn clamping_ratio(fg: Rgb) -> f32 {", p.surfaceTintBg, p.syntaxFn],
            [" 15 -", "    contrast(fg, BG).max(3.0)", p.diffDelBg, p.diffDelFg],
            [" 15 +", "    let min = MIN_TEXT_CONTRAST; // 4.5", p.diffAddBg, p.diffAddFg],
            [" 16 +", "    contrast(fg, BG).max(min)", p.diffAddBg, p.diffAddFg],
            [" 17  ", "}", p.surfaceTintBg, p.canvasFg]
          ]
          diffRows.forEach(([ln, code, rbg, rfg], i) => {
            buf.fillRect(dx, 14 + i, dw, 1, rbg, rfg)
            buf.put(dx, 14 + i, ln, { fg: p.dimFg, bg: rbg })
            buf.put(dx + 5, 14 + i, code, { fg: rfg, bg: rbg }, dw - 6)
          })
        }
        buf.put(4, 21, "↑/↓ preview live THEME_REVISION · enter save · esc cancel", {
          fg: p.secondaryFg,
          bg: p.surfaceTintBg
        })
      },
      { maxCursor: 6, maxTabs: 2 }
    )
}

// ---------------------------------------------------------------------------
// 2. Codex 3-Zone Workspace, Split Sidebar & Vim Transcript Select Mode
// ---------------------------------------------------------------------------

const codexWorkspaceAndSidebarScene: TuiSceneDefinition = {
  id: "codex-workspace-and-sidebar",
  title: "Codex TUI — 3-Zone Workspace, Resizable Split Sidebar & Vim Table/Block Yank",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: {
    codexTheme: "codex-dark",
    cols: 116,
    rows: 26,
    variant: "three-zone"
  },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 116, 68, 160),
    rows: clampInt(args["rows"], 26, 16, 44)
  }),
  mount: (ctx) =>
    mountBufferScene(
      ctx,
      (buf, state) => {
        const p = buf.palette
        const w = buf.cols
        const h = buf.rows
        const variant = String(ctx.args["variant"] ?? "three-zone")

        if (variant === "vim-transcript") {
          // 1-row sticky prompt_header at row 0 + AST block / 2D table rectangular mark
          buf.fillRect(0, 0, w, 1, p.historyPromptBg, p.canvasFg)
          buf.putSpans(0, 0, [
            { text: "› ", style: { fg: p.accent, bg: p.historyPromptBg, bold: true } },
            {
              text: "Compare transport latency and mark the p99 regression cells (scrolled-past sticky prompt_header)",
              style: { fg: p.canvasFg, bg: p.historyPromptBg }
            }
          ], w - 1)

          buf.putSpans(0, 2, [
            { text: "• ", style: { fg: p.dimFg } },
            { text: "Transport Benchmark Matrix", style: { fg: p.canvasFg, bold: true } },
            { text: "  [Vim Select Mode: press m for 2D Table Cell Mark, Tab for AST Block]", style: { fg: p.accent } }
          ])

          const headers = ["Transport    ", "Median ", "p99     ", "Drop % "]
          const rows = [
            ["SSE HTTP/2   ", "18.4ms ", "142.0ms ", "0.41%  "],
            ["WsPump 1MiB  ", " 6.2ms ", " 21.8ms ", "0.00%  "],
            ["Noise Relay  ", " 9.1ms ", " 29.4ms ", "0.02%  "],
            ["Cloud gRPC   ", "11.0ms ", " 34.2ms ", "0.00%  "]
          ]
          let cx = 2
          headers.forEach((hd) => {
            buf.put(cx, 4, hd, { fg: p.amberWarning, bold: true })
            cx += hd.length + 2
          })
          buf.put(2, 5, "━━━━━━━━━━━━━  ━━━━━━━  ━━━━━━━━  ━━━━━━━", { fg: p.dimFg })

          // Rectangular 2D table mark across cols [1..2], rows [1..2] (`select_mode/table.rs`)
          const rStart = state.cursorIdx % 2
          rows.forEach((rCells, rIdx) => {
            let rx = 2
            rCells.forEach((cellText, cIdx) => {
              const marked = rIdx >= rStart && rIdx <= rStart + 1 && cIdx >= 1 && cIdx <= 2
              buf.put(rx, 6 + rIdx, cellText, {
                fg: marked ? p.selectionFg : p.canvasFg,
                bg: marked ? p.selectionBg : p.canvasBg,
                bold: marked
              })
              rx += cellText.length + 2
            })
          })

          // AST Block mark preview (`select_mode/blocks.rs`)
          const blockHighlight = state.tabIdx % 2 === 1
          const blockBg = blockHighlight ? p.selectionBg : p.syntaxCodeBg
          const blockFg = blockHighlight ? p.selectionFg : p.canvasFg
          buf.fillRect(2, 12, w - 6, 4, blockBg, blockFg)
          buf.put(3, 12, "// Tab / Shift+Tab expands selection up/down Markdown AST block hierarchy", {
            fg: blockHighlight ? p.selectionFg : p.syntaxComment,
            bg: blockBg
          })
          buf.put(3, 13, "const WS_FRAME_SPLIT_BYTES: usize = 1024 * 1024;", { fg: blockFg, bg: blockBg })
          buf.put(3, 14, "const WS_POLL_BATCH_LIMIT: usize = 32;", { fg: blockFg, bg: blockBg })

          buf.put(2, h - 5, "SELECT · 2x2 table cells marked · y yank (plain + text/html) · yg yank from start · m toggle cell/text", {
            fg: p.accent,
            bold: true
          })
          buf.drawCodexComposer({
            x: 0,
            y: h - 4,
            w,
            text: "Ask Codex to do anything",
            isPlaceholder: true,
            leftHint: "esc exit select mode · / search transcript",
            rightHint: "Owned Fullscreen · Anchor byte-pinned"
          })
          return
        }

        if (variant === "subagents-and-image") {
          const sideW = Math.max(38, Math.floor(w * 0.46))
          const chatW = w - sideW - 2
          buf.putSpans(0, 1, [
            { text: "• ", style: { fg: p.green, bold: true } },
            { text: "Generated architecture preview and spawned 2 verification agents.", style: { fg: p.canvasFg } }
          ], chatW)
          buf.put(2, 2, "└ Saved to: /tmp/re-plot.png (click link or Ctrl+X S to inspect in sidebar)", {
            fg: p.secondaryFg
          }, chatW - 2)
          buf.drawCodexComposer({
            x: 0,
            y: h - 4,
            w: chatW,
            text: "Keep watching Builder in sidebar",
            leftHint: "⌃x s focus sidebar · ⌃x - hide pane",
            rightHint: "82% context left"
          })

          buf.vline(chatW + 1, 0, h, "│", { fg: p.dimFg })
          const sx = chatW + 3
          const sw = sideW - 2
          buf.drawFilledTabBar(sx, 0, sw - 6, ["Chooser", "re-plot.png", "Subagents"], state.tabIdx % 3)
          buf.putRight(w - 1, 0, "+  ›", { fg: p.secondaryFg })

          if (state.tabIdx % 3 === 1) {
            buf.put(sx, 2, "PNG · 1280 × 720 · Kitty Virtual Placement (U+10EEEE)", { fg: p.secondaryFg }, sw)
            buf.drawHalfBlockGraphic(sx, 4, Math.min(sw - 2, 36), 8, (px, py, tw, th) => {
              const barH = Math.floor((Math.sin(px * 0.35) * 0.4 + 0.55) * th)
              if (py >= th - barH) return px % 6 === 0 ? p.canvasBg : p.accent
              return "#181a24"
            })
            buf.put(sx, 13, "o open external · c copy path · esc back", { fg: p.dimFg }, sw)
          } else {
            buf.put(sx, 2, "Open in sidebar", { fg: p.canvasFg, bold: true })
            buf.put(sx, 3, "› + New side chat          Available", {
              fg: p.selectionFg,
              bg: p.selectionBg,
              bold: true
            }, sw)
            buf.put(sx, 5, "Subagents  2", { fg: p.secondaryFg, bold: true })
            buf.putSpans(sx, 6, [
              { text: "  ● ", style: { fg: p.green, bold: true } },
              { text: "Source nav reviewer      Starting", style: { fg: p.canvasFg } }
            ], sw)
            buf.putSpans(sx, 7, [
              { text: "  ○ ", style: { fg: p.dimFg } },
              { text: "Builder                 Completed", style: { fg: p.secondaryFg } }
            ], sw)
            buf.put(sx, h - 2, "esc back · ↑/↓ move · ⌃x - hide pane", { fg: p.dimFg }, sw)
          }
          return
        }

        if (variant === "diff-and-watch") {
          const sideW = Math.max(42, Math.floor(w * 0.48))
          const chatW = w - sideW - 2
          buf.putSpans(0, 1, [
            { text: "• ", style: { fg: p.green, bold: true } },
            { text: "Edited src/fees.rs (+2 -1)", style: { fg: p.canvasFg, bold: true } }
          ], chatW)
          buf.put(2, 3, "Parent-directory fs watcher (`sidebar_document/watch.rs`)", { fg: p.secondaryFg }, chatW - 2)
          buf.put(2, 4, "survives atomic vim/sed rename() saves without losing tab state.", { fg: p.dimFg }, chatW - 2)
          buf.drawCodexComposer({
            x: 0,
            y: h - 4,
            w: chatW,
            text: "/diff",
            leftHint: "Resize · ←/h →/l · Shift+←/→ 10 cols · Enter/Esc done",
            rightHint: "OSC-22 ew-resize"
          })

          buf.vline(chatW + 1, 0, h, "┃", { fg: p.accent })
          const sx = chatW + 3
          const sw = sideW - 2
          buf.drawFilledTabBar(sx, 0, sw - 6, ["Diff ×", "fees.rs ×", "Files"], state.tabIdx % 3)
          buf.putRight(w - 1, 0, "+  ›", { fg: p.secondaryFg })
          buf.put(sx, 2, "Staged · chunk 1/1 (LINES_PER_CHUNK = 128)", { fg: p.secondaryFg, bold: true }, sw)
          buf.put(sx, 3, "diff --git a/src/fees.rs b/src/fees.rs", { fg: p.dimFg }, sw)
          buf.put(sx, 4, "@@ -12,4 +12,5 @@ pub fn compute_fee()", { fg: p.cyan }, sw)
          buf.fillRect(sx, 5, sw, 1, p.diffDelBg, p.diffDelFg)
          buf.put(sx, 5, " 12 -const BASE_FEE_SATS: u64 = 5;", { fg: p.diffDelFg, bg: p.diffDelBg }, sw)
          buf.fillRect(sx, 6, sw, 1, p.diffAddBg, p.diffAddFg)
          buf.put(sx, 6, " 12 +const BASE_FEE_SATS: u64 = 7;", { fg: p.diffAddFg, bg: p.diffAddBg }, sw)
          buf.fillRect(sx, 7, sw, 1, p.diffAddBg, p.diffAddFg)
          buf.put(sx, 7, " 13 +const MAX_RELAY_HOPS: usize = 4;", { fg: p.diffAddFg, bg: p.diffAddBg }, sw)
          buf.put(sx, h - 2, "⌃x s focus sidebar · [ / ] hunk · w watched live", { fg: p.dimFg }, sw)
          return
        }

        // Default: "three-zone" — Left Docked Command Center + Main Chat + Right Split Sidebar
        const leftW = w >= 84 ? (w >= 108 ? 32 : 24) : 0
        const rightW = Math.max(26, Math.floor((w - leftW) * 0.34))
        const midX = leftW > 0 ? leftW + 2 : 0
        const midW = w - midX - rightW - 2

        if (leftW > 0) {
          buf.put(1, 0, "Command Center  Project ⌃g", { fg: p.canvasFg, bold: true }, leftW)
          buf.put(1, 1, "All 4  Needs 1  Working 1 ›", { fg: p.accent }, leftW)
          buf.hline(1, 2, leftW - 1, "─", { fg: p.dimFg })
          buf.put(1, 3, "Pinned  1", { fg: p.secondaryFg, bold: true })
          const tasks = [
            ["› ○ Investigate retry", "Ready · retry-fix", true, p.cyan],
            ["  ● Needs sandbox grant", "Needs input · main", false, p.red],
            ["  ● Sidebar watch test", "Working · tui-pane", false, p.green],
            ["  ◈ Review Dot  /dot", "Idle · personal", false, p.magenta]
          ] as const
          tasks.forEach(([title, sub, isSel, dotCol], idx) => {
            const sel = idx === state.cursorIdx % tasks.length
            const ry = 4 + idx * 2
            if (sel) buf.fillRect(1, ry, leftW - 1, 1, p.selectionBg, p.selectionFg)
            buf.put(1, ry, title, {
              fg: sel ? p.selectionFg : isSel ? p.canvasFg : p.secondaryFg,
              bg: sel ? p.selectionBg : p.canvasBg,
              bold: sel
            }, leftW - 1)
            buf.put(5, ry + 1, sub, { fg: sel ? p.accent : dotCol }, leftW - 5)
          })
          buf.put(1, h - 1, "? help · ↑/↓ · enter open", { fg: p.dimFg }, leftW - 1)
          buf.vline(leftW + 1, 0, h, "│", { fg: p.dimFg })
        }

        // Center Main Conversation
        buf.fillRect(midX, 0, midW, 1, p.historyPromptBg, p.canvasFg)
        buf.put(midX, 0, "› Audit retry backoff and open diff in sidebar", {
          fg: p.canvasFg,
          bg: p.historyPromptBg,
          bold: true
        }, midW)
        buf.putSpans(midX, 2, [
          { text: "• ", style: { fg: p.dimFg } },
          { text: "Explored", style: { fg: p.canvasFg, bold: true } }
        ], midW)
        buf.put(midX + 2, 3, "└ Read retry.rs, fees.rs · Searched 'MAX_BACKOFF'", { fg: p.secondaryFg }, midW - 2)
        buf.putSpans(midX, 5, [
          { text: "• ", style: { fg: p.green, bold: true } },
          { text: "Updated backoff jitter cap and staged fees.rs in right pane.", style: { fg: p.canvasFg } }
        ], midW)
        buf.putRight(midX + midW - 1, h - 6, "↓ Back to bottom · esc", { fg: p.accent })
        buf.drawCodexComposer({
          x: midX,
          y: h - 4,
          w: midW,
          text: "Keep this draft across thread switches",
          leftHint: "gpt-6.3-astra high · ~/work/codex",
          rightHint: "88% ctx"
        })

        // Right Split Sidebar (`side_pane.rs`, 180ms smoothstep)
        const rx = midX + midW + 1
        buf.vline(rx, 0, h, "│", { fg: p.dimFg })
        const sx = rx + 2
        const sw = rightW - 1
        buf.drawFilledTabBar(sx, 0, sw - 5, ["Files", "Diff ×", "Agents"], state.tabIdx % 3)
        buf.putRight(w - 1, 0, "+ ›", { fg: p.secondaryFg })
        buf.put(sx, 2, "Conversation files (4)", { fg: p.canvasFg, bold: true }, sw)
        const files = [
          "src/retry.rs          +14 -3",
          "src/fees.rs            +2 -1",
          "src/ws_pump.rs          read",
          "docs/protocol.md        read"
        ]
        files.forEach((f, idx) => {
          const sel = idx === state.cursorIdx % files.length
          if (sel) buf.fillRect(sx, 4 + idx, sw, 1, p.selectionBg, p.selectionFg)
          buf.put(sx, 4 + idx, `${sel ? "› " : "  "}${f}`, {
            fg: sel ? p.selectionFg : p.secondaryFg,
            bg: sel ? p.selectionBg : p.canvasBg
          }, sw)
        })
        buf.put(sx, h - 1, "enter open tab · ⌃x - hide", { fg: p.dimFg }, sw)
      },
      { maxCursor: 4, maxTabs: 3 }
    )
}

// ---------------------------------------------------------------------------
// 3. Codex History Cells (All Key Variants), Unified Diff, Mermaid 5-Family & Sixel
// ---------------------------------------------------------------------------

const codexHistoryCellsAndMermaidScene: TuiSceneDefinition = {
  id: "codex-history-cells-and-mermaid",
  title: "Codex TUI — History Cells (28 Modules), ExecCell 3-Modes, 5-Family Mermaid & Sixel",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: {
    codexTheme: "codex-dark",
    cols: 104,
    rows: 26,
    variant: "exec-three-modes",
    diagramFamily: "classDiagram"
  },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 104, 56, 148),
    rows: clampInt(args["rows"], 26, 16, 44)
  }),
  mount: (ctx) =>
    mountBufferScene(
      ctx,
      (buf, state) => {
        const p = buf.palette
        const w = buf.cols
        const variant = String(ctx.args["variant"] ?? "exec-three-modes")

        if (variant === "diff-and-cua") {
          buf.putSpans(0, 0, [
            { text: "• ", style: { fg: p.green, bold: true } },
            { text: "Edited codex-rs/apply-patch/src/seek_sequence.rs (+3 -1)", style: { fg: p.canvasFg, bold: true } },
            { text: "  (Unified-only diff_render.rs)", style: { fg: p.dimFg } }
          ])
          const dl: ReadonlyArray<readonly [string, string, string, string]> = [
            ["  41  ", "fn seek_sequence(lines: &[String], pat: &[String]) -> Option<usize> {", p.canvasBg, p.canvasFg],
            ["  42 -", "    exact_match(lines, pat)", p.diffDelBg, p.diffDelFg],
            ["  42 +", "    exact_match(lines, pat)", p.diffAddBg, p.diffAddFg],
            ["  43 +", "        .or_else(|| trim_end_match(lines, pat))", p.diffAddBg, p.diffAddFg],
            ["  44 +", "        .or_else(|| unicode_punct_normalized_match(lines, pat))", p.diffAddBg, p.diffAddFg]
          ]
          dl.forEach(([ln, src, rbg, rfg], i) => {
            buf.fillRect(2, 1 + i, w - 4, 1, rbg, rfg)
            buf.put(2, 1 + i, ln, { fg: p.dimFg, bg: rbg })
            buf.put(8, 1 + i, src, { fg: rfg, bg: rbg }, w - 10)
          })

          // ComputerActivityCell (`computer_activity_expanded.snap`)
          buf.putSpans(0, 8, [
            { text: "• ", style: { fg: p.cyan, bold: true } },
            { text: 'Called cua_repl.js({"title":"Verify checkout flow","code":"await cua.click(...)"} )', style: { fg: p.canvasFg } }
          ], w)
          buf.put(2, 9, "├ Clicked button 'Continue' at (612, 418)", { fg: p.secondaryFg })
          buf.put(2, 10, "└ Captured screenshot (1440×900 · Returned image)", { fg: p.secondaryFg })

          // HookCell + Guardian V3 Denial Cell (`history_cell/hook_cell.rs`, `approvals.rs`)
          buf.putSpans(0, 12, [
            { text: "• ", style: { fg: p.green, bold: true } },
            { text: "Hook pre_tool_use (cargo-fmt-check) succeeded · 42ms", style: { fg: p.secondaryFg } }
          ])
          buf.putSpans(0, 14, [
            { text: "• ", style: { fg: p.red, bold: true } },
            { text: "Denied by Guardian V3", style: { fg: p.red, bold: true } },
            { text: " · rm -rf ~/Downloads/archive", style: { fg: p.canvasFg } }
          ])
          buf.put(2, 15, "└ Subagent request exceeded original user instruction scope (verified against root turn #1).", {
            fg: p.secondaryFg
          }, w - 4)
          buf.putSpans(0, 17, [
            { text: "• ", style: { fg: p.accent, bold: true } },
            { text: "Sent by Codex from task ", style: { fg: p.secondaryFg } },
            { text: "security-audit", style: { fg: p.canvasFg, bold: true } },
            { text: " (`DeliveredPromptCell`)", style: { fg: p.dimFg } }
          ])
          return
        }

        if (variant === "plan-and-directives") {
          // ProposedPlanCell (`proposed_plan_cell_renders_markdown_table.snap`)
          buf.putSpans(0, 0, [
            { text: "• ", style: { fg: p.dimFg } },
            { text: "Proposed Plan", style: { fg: p.canvasFg, bold: true } }
          ])
          buf.fillRect(0, 2, w - 2, 7, p.surfaceTintBg, p.canvasFg)
          buf.put(2, 3, "## Migration Plan", { fg: p.amberWarning, bg: p.surfaceTintBg, bold: true })
          buf.put(3, 5, "Step                      Owner        Gate", {
            fg: p.amberWarning,
            bg: p.surfaceTintBg,
            bold: true
          })
          buf.put(2, 6, "━━━━━━━━━━━━━━━━━━━━━━━━  ━━━━━━━━━━━  ━━━━━━━━━━━━━━", {
            fg: p.dimFg,
            bg: p.surfaceTintBg
          })
          buf.put(3, 7, "1. Add side_pane.rs       psionic-tui  storybook e2e", {
            fg: p.canvasFg,
            bg: p.surfaceTintBg
          })

          // Inline directives (`:codex-file-citation` + `:codex-followup`)
          buf.putSpans(0, 11, [
            { text: "• ", style: { fg: p.canvasFg } },
            { text: "See contrast clamping in ", style: { fg: p.canvasFg } },
            { text: "contrast.rs:331-348", style: { fg: p.accent, underline: true } },
            { text: " (`:codex-file-citation`). Suggested follow-ups:", style: { fg: p.canvasFg } }
          ], w)
          const chips = [" › Port 1s typing-idle guard ", " › Add classDiagram to merman "]
          let cx = 2
          chips.forEach((chip, i) => {
            const active = i === state.cursorIdx % chips.length
            buf.put(cx, 13, chip, {
              fg: active ? p.selectionFg : p.accent,
              bg: active ? p.selectionBg : p.surfaceTintBg,
              bold: active
            })
            cx += chip.length + 2
          })

          // Rounded UpdateAvailableHistoryCell (`notices.rs`)
          buf.drawRoundedCard(0, 16, Math.min(w - 2, 86), 5)
          buf.putSpans(2, 17, [
            { text: "✨ Update available! ", style: { fg: p.goldLuna, bold: true } },
            { text: "0.178.0 -> 0.179.0", style: { fg: p.canvasFg, bold: true } }
          ])
          buf.put(2, 18, "See full release notes: https://github.com/openai/codex/releases/latest", {
            fg: p.secondaryFg
          })
          return
        }

        if (variant === "mermaid-five") {
          const families = ["classDiagram", "erDiagram", "flowchart-lr", "sequence", "state"] as const
          const argFam = String(ctx.args["diagramFamily"] ?? "classDiagram")
          const fam = state.tabIdx > 0 ? families[state.tabIdx % families.length]! : (argFam as (typeof families)[number])
          buf.putSpans(0, 0, [
            { text: "• ", style: { fg: p.accent, bold: true } },
            { text: "codex-rs/mermaid (5 Families — Tab/←/→ cycles; ", style: { fg: p.canvasFg, bold: true } },
            { text: "classDiagram & erDiagram are unique vs merman!", style: { fg: p.goldLuna, bold: true } },
            { text: ")", style: { fg: p.canvasFg, bold: true } }
          ], w)
          buf.drawFilledTabBar(2, 2, w - 4, ["classDiagram", "erDiagram", "Flowchart LR", "Sequence", "State"], families.indexOf(fam as any) >= 0 ? families.indexOf(fam as any) : 0)

          const artByFamily: Record<string, ReadonlyArray<string>> = {
            classDiagram: [
              "┌──────────────────────────┐        ┌───────────────────────────┐",
              "│      BottomPaneView      │◁──────│      ApprovalOverlay      │",
              "├──────────────────────────┤        ├───────────────────────────┤",
              "│ +presentation()          │        │ -queue: Vec<ApprovalReq>  │",
              "│ +desired_height(w: u16)  │        │ +enqueue_request(req)     │",
              "└──────────────────────────┘        └───────────────────────────┘",
              "  (Rendered by codex-rs/mermaid/src/relations.rs — missing in Psionic merman)"
            ],
            erDiagram: [
              "┌──────────────┐          ┌───────────────────┐          ┌────────────────┐",
              "│   THREADS    │1       0+│    TURN_ITEMS     │1       0+│ ROLLOUT_IMAGES │",
              "├──────────────┤──────────├───────────────────┤──────────├────────────────┤",
              "│ uuid id PK   │          │ uuid thread_id FK │          │ blob bytes     │",
              "│ text cwd     │          │ json payload      │          │ text mime      │",
              "└──────────────┘          └───────────────────┘          └────────────────┘",
              "  (Rendered by codex-rs/mermaid/src/relations.rs — missing in Psionic merman)"
            ],
            "flowchart-lr": [
              "┌──────────────┐  ┌─────────────────────┐  ┌─────────┐",
              "│ 请求         │  │ ◇ Réponse?          │  │ Ship 🚀 │",
              "└┬──────┬──────┘  └┬──────┬──────┬──────┘  └┬────────┘",
              " │      ▲          ▲      │      │          ▲         ",
              " │准备  │          │      │retry │          │         ",
              " └──────╪──────────┘      │      │          │         ",
              "        └─────────────────┘      └──────────┘         "
            ],
            sequence: [
              "┌──────────┐                ┌────────────┐                ┌────────────┐",
              "│ codex-tui│                │ app-server │                │ WsPump     │",
              "└────┬─────┘                └─────┬──────┘                └─────┬──────┘",
              "     │─── turn/start (JSON-RPC) ─▶│                             │       ",
              "     │                            │─── /responses (1MiB WS) ───▶│       ",
              "     │◀┄┄ TranscriptUpdate ┄┄┄┄┄┄┄│◀┄┄ SSE/WS delta ┄┄┄┄┄┄┄┄┄┄┄┄│       "
            ],
            state: [
              "┌───────────┐    select     ┌───────────┐   health_ok   ┌───────────┐",
              "│ Unselected│──────────────▶│ Starting  │──────────────▶│ Available │",
              "└───────────┘               └─────┬─────┘               └───────────┘",
              "                                  │ err (preserves permissions!)     ",
              "                                  ▼                                  ",
              "                            ┌───────────┐                            ",
              "                            │  Failed   │                            ",
              "                            └───────────┘                            "
            ]
          }
          const lines = artByFamily[fam] ?? artByFamily["classDiagram"]!
          lines.forEach((ln, idx) => {
            buf.put(2, 4 + idx, ln, {
              fg: idx === lines.length - 1 && (fam === "classDiagram" || fam === "erDiagram") ? p.goldLuna : p.cyan
            }, w - 4)
          })
          return
        }

        if (variant === "sixel-viz") {
          buf.putSpans(0, 0, [
            { text: "• ", style: { fg: p.green, bold: true } },
            { text: "Inline Raster Image & Visualization Cells (`transcript_image.rs`, `inline_visualization/viewer.rs`)", style: { fg: p.canvasFg, bold: true } }
          ], w)
          buf.put(2, 2, "AgentMarkdownCell rewrites local chart/image artifacts into Sixel / Kitty (ID >= 0xC100) cells:", {
            fg: p.secondaryFg
          }, w - 4)
          buf.drawHalfBlockGraphic(4, 4, Math.min(w - 10, 64), 10, (px, py, tw, th) => {
            if (py === th - 2 || px === 2) return "#64748b"
            const curveA = Math.round(th - 3 - Math.pow(px / tw, 0.65) * (th - 6))
            const curveB = Math.round(th - 3 - (px / tw) * (th - 10))
            if (Math.abs(py - curveA) <= 0) return "#38bdf8"
            if (Math.abs(py - curveB) <= 0) return "#f472b6"
            return (px + py) % 8 === 0 ? "#161925" : "#0f111a"
          })
          buf.put(4, 15, "throughput_curve.png · 1024×512 · TIOCGWINSZ clamped (<= 65,536 px/cell) · enter fullscreen viewer", {
            fg: p.accent
          }, w - 6)
          return
        }

        // Default: "exec-three-modes" (`truncated_live_output_preview_and_transcript.snap`)
        buf.put(0, 0, "ExecCell Three Projections (`exec_cell/{render,compact,transcript}.rs`):", {
          fg: p.canvasFg,
          bold: true
        })
        buf.put(0, 2, "1. Live Inline Preview (`preview` — rolling head + omitted byte count + tail):", {
          fg: p.accent,
          bold: true
        })
        buf.putSpans(0, 3, [
          { text: "• ", style: { fg: p.dimFg } },
          { text: "Running ", style: { fg: p.canvasFg, bold: true } },
          { text: "cargo", style: { fg: p.syntaxFn } },
          { text: " test -p codex-tui --lib", style: { fg: p.canvasFg } }
        ])
        buf.putSpans(0, 4, [
          { text: "  └ ", style: { fg: p.dimFg } },
          { text: "head stderr warning...", style: { fg: p.red, dim: true } },
          { text: " ... 1,189,804 bytes omitted ... ", style: { fg: p.dimFg } },
          { text: "test result: ok. 412 passed", style: { fg: p.green, dim: true } }
        ], w)

        buf.put(0, 7, "2. Settled Compact Scrollback (`compact.rs` — coalesced exploration & 1-line exit):", {
          fg: p.accent,
          bold: true
        })
        buf.putSpans(0, 8, [
          { text: "• ", style: { fg: p.dimFg } },
          { text: "Explored", style: { fg: p.canvasFg, bold: true } }
        ])
        buf.put(0, 9, "  └ Read tui/src/lib.rs, Searched 'SynchronizedUpdate' in tui/src/", { fg: p.secondaryFg }, w)
        buf.putSpans(0, 10, [
          { text: "• ", style: { fg: p.canvasFg, bold: true } },
          { text: "Exited (status 1) ", style: { fg: p.canvasFg, bold: true } },
          { text: "echo output", style: { fg: p.syntaxFn } }
        ])

        buf.put(0, 13, "3. Full Rich Transcript / Pager (`transcript.rs` — `$` prompt + status footer + PTY stdin):", {
          fg: p.accent,
          bold: true
        })
        buf.putSpans(0, 14, [
          { text: "$ ", style: { fg: p.magenta, bold: true } },
          { text: "cat first.txt", style: { fg: p.syntaxFn } }
        ])
        buf.put(0, 15, "first output", { fg: p.canvasFg })
        buf.putSpans(0, 16, [
          { text: "✓", style: { fg: p.green, bold: true } },
          { text: " • 5ms", style: { fg: p.dimFg } }
        ])
        buf.putSpans(0, 18, [
          { text: "↳ ", style: { fg: p.accent } },
          { text: "Interacted with background terminal · python3 -i", style: { fg: p.secondaryFg } }
        ])
        buf.put(0, 19, "  └ print(len(snapshots))", { fg: p.canvasFg })
      },
      { maxCursor: 4, maxTabs: 5 }
    )
}

// ---------------------------------------------------------------------------
// 4. Psionic Gap Diagnostic Card (for Side-by-Side when showing missing gaps)
// ---------------------------------------------------------------------------

const psionicGapDiagnosticScene: TuiSceneDefinition = {
  id: "psionic-gap-diagnostic-card",
  title: "Psionic Code TUI — Gap & Roadmap Diagnostic",
  interactive: false,
  trimBlankBottom: false,
  defaultArgs: {
    theme: "darklit",
    cols: 88,
    rows: 22,
    priority: "P0",
    componentName: "Resizable Split Workspace Sidebar",
    codexSource: "codex-rs/tui/src/app/side_pane.rs",
    psionicTarget: "apps/psionic-code/src/tui/splitSidebar/sidePane.ts",
    currentPsionic: "Modal /diff viewer (diffModal.ts) & SubagentView",
    summary: "Mount a >=100-col Yoga right pane (Files, parent-watched CodeRenderable, VirtualPatchDiff, Subagents) on #000000 Darklit v2 ground."
  },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 88, 48, 140),
    rows: clampInt(args["rows"], 22, 12, 40)
  }),
  mount: (ctx) =>
    mountBufferScene(ctx, (buf) => {
      const p = resolveCodexPalette("darklit")
      const w = buf.cols
      const h = buf.rows
      buf.fillRect(0, 0, w, h, "#000000", "#f4f4f6")
      const prio = String(ctx.args["priority"] ?? "P0")
      const prioColor =
        prio === "P0" ? "#f87171" : prio === "P1" ? "#fbbf24" : prio === "P2" ? "#60a5fa" : "#7a7a88"

      buf.put(1, 1, `┌${"─".repeat(Math.max(4, w - 4))}┐`, { fg: "#34343e" })
      for (let r = 2; r < h - 2; r += 1) {
        buf.put(1, r, "│", { fg: "#34343e" })
        buf.put(w - 2, r, "│", { fg: "#34343e" })
      }
      buf.put(1, h - 2, `└${"─".repeat(Math.max(4, w - 4))}┘`, { fg: "#34343e" })

      buf.putSpans(3, 2, [
        { text: ` ${prio} GAP `, style: { fg: "#000000", bg: prioColor, bold: true } },
        { text: `  Not Yet in Psionic Code TUI`, style: { fg: "#f4f4f6", bold: true } }
      ], w - 6)
      buf.put(3, 4, String(ctx.args["componentName"] ?? ""), { fg: "#60a5fa", bold: true }, w - 6)
      buf.hline(3, 5, w - 6, "─", { fg: "#22222a" })

      const rawSource = String(ctx.args["codexSource"] ?? "")
      const sourceLabel =
        typeof ctx.args["vendorLabel"] === "string"
          ? `${ctx.args["vendorLabel"]} Source:`.padEnd(16, " ")
          : /^claude/i.test(rawSource)
            ? "Claude Source:  "
            : "Codex Source:   "
      buf.putSpans(3, 7, [
        { text: sourceLabel, style: { fg: "#7a7a88" } },
        { text: rawSource, style: { fg: "#e2e8f0" } }
      ], w - 6)
      buf.putSpans(3, 8, [
        { text: "Psionic Target: ", style: { fg: "#7a7a88" } },
        { text: String(ctx.args["psionicTarget"] ?? ""), style: { fg: "#34d399" } }
      ], w - 6)
      buf.putSpans(3, 9, [
        { text: "Today in Psi:   ", style: { fg: "#7a7a88" } },
        { text: String(ctx.args["currentPsionic"] ?? ""), style: { fg: "#fbbf24" } }
      ], w - 6)

      // Word-wrap summary cleanly inside card
      const words = String(ctx.args["summary"] ?? "").split(/\s+/)
      const maxLine = Math.max(20, w - 8)
      let line = ""
      let row = 11
      for (const word of words) {
        if (line.length + word.length + 1 > maxLine && line.length > 0) {
          if (row < h - 4) buf.put(3, row, line, { fg: "#a4a4b2" })
          row += 1
          line = word
        } else {
          line = line.length > 0 ? `${line} ${word}` : word
        }
      }
      if (line.length > 0 && row < h - 3) {
        buf.put(3, row, line, { fg: "#a4a4b2" })
      }
      buf.put(3, h - 3, "Tip: Toggle 'psionicFallback' in Controls to view closest live Psionic surface.", {
        fg: p.dimFg
      }, w - 6)
    })
}

export const codexCatalogAScenes: ReadonlyArray<TuiSceneDefinition> = [
  codexFoundationsAndMotionScene,
  codexWorkspaceAndSidebarScene,
  codexHistoryCellsAndMermaidScene,
  psionicGapDiagnosticScene
]
