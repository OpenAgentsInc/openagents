import { CodexRatatuiBuffer } from "../codex/codexCanvas.ts"
import { resolveCodexPalette } from "../codex/codexPalette.ts"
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
    tabIdx: clampInt(ctx.args["activeTab"], 0, 0, Math.max(0, (options?.maxTabs ?? 5) - 1))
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
      const maxT = Math.max(1, options?.maxTabs ?? 5)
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
// 5. Codex BottomPane Stack, Composer Vim, Attachments & Shell/Search Modes
// ---------------------------------------------------------------------------

const codexBottomPaneAndComposerScene: TuiSceneDefinition = {
  id: "codex-bottom-pane-and-composer",
  title: "Codex TUI — BottomPane Stack, ActionableBanner, Composer Vim & Attachments",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: {
    codexTheme: "codex-dark",
    cols: 100,
    rows: 26,
    variant: "full-stack"
  },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 100, 52, 148),
    rows: clampInt(args["rows"], 26, 16, 42)
  }),
  mount: (ctx) =>
    mountBufferScene(
      ctx,
      (buf, state) => {
        const p = buf.palette
        const w = buf.cols
        const h = buf.rows
        const variant = String(ctx.args["variant"] ?? "full-stack")

        if (variant === "vim-and-attachments") {
          buf.put(2, 1, "ChatComposer + TextArea Vim (`NORMAL` / `INSERT` / `REPLACE`, counts <= 999, 10s expiry)", {
            fg: p.canvasFg,
            bold: true
          })
          buf.put(2, 3, "1. Remote rehydrated image rows + inline [Pasted Content N chars] + REPLACE mode:", {
            fg: p.secondaryFg
          })
          const modes = [
            { text: "NORMAL", color: p.magenta },
            { text: "INSERT", color: p.green },
            { text: "REPLACE", color: p.cyan }
          ]
          const activeMode = modes[state.tabIdx % modes.length]!
          buf.drawCodexComposer({
            x: 2,
            y: 5,
            w: w - 4,
            remoteImageRows: ["[Image #1]", "[Image #2]"],
            text: "Compare these mocks with [Pasted Content 1001 chars] and @src/tui/style.rs",
            leftHint: "← for agents · ? for shortcuts · 2d3w=6 · . semantic replay",
            rightHint: "94% context left",
            modeBadge: activeMode
          })

          buf.put(2, 13, "2. Async Clipboard `PasteAnchor` (user keeps typing while WSL/OS image decodes):", {
            fg: p.secondaryFg
          })
          buf.drawCodexComposer({
            x: 2,
            y: 15,
            w: w - 4,
            text: "Inspect [Reading clipboard image…] while I finish typing this sentence",
            leftHint: "guard_pending_image blocks Enter until anchor resolves",
            rightHint: "8ms PasteBurst active"
          })
          buf.cursor = [6, 8]
          return
        }

        if (variant === "shell-and-search") {
          buf.put(2, 1, "Shell Mode (`!` Absorbed Prefix), `Ctrl+R` History Search & Vim `?` Draft Search", {
            fg: p.canvasFg,
            bold: true
          })
          buf.put(2, 3, "1. Shell Mode (`footer_mode_shell_command_absorbs_bang.snap`):", { fg: p.secondaryFg })
          buf.drawCodexComposer({
            x: 2,
            y: 5,
            w: w - 4,
            promptGlyph: "!",
            promptColor: p.red,
            text: "cargo nextest run -p codex-tui bottom_pane",
            leftHint: "gpt-5.4 high fast · ~/code/codex · Context 12% used",
            modeBadge: { text: "Shell mode", color: p.red }
          })

          buf.put(2, 11, "2. Grapheme-Safe Vim Composer Search (`vim_composer_search.snap`) & `Ctrl+R`:", {
            fg: p.secondaryFg
          })
          buf.fillRect(2, 13, w - 4, 3, p.surfaceTintBg, p.canvasFg)
          buf.put(2, 14, "›", { fg: p.canvasFg, bg: p.surfaceTintBg, bold: true })
          buf.putSpans(4, 14, [
            { text: "a ǵg b ", style: { fg: p.canvasFg, bg: p.surfaceTintBg } },
            { text: "हि", style: { fg: p.canvasFg, bg: p.surfaceTintBg, inverse: true, bold: true } },
            { text: " gg", style: { fg: p.canvasFg, bg: p.surfaceTintBg } }
          ])
          buf.putSpans(4, 16, [
            { text: "?", style: { fg: p.cyan, bold: true } },
            { text: "ह", style: { fg: p.canvasFg } },
            { text: "   (or Ctrl+R → ", style: { fg: p.dimFg } },
            { text: "reverse-i-search: ", style: { fg: p.secondaryFg } },
            { text: "nextest", style: { fg: p.cyan } },
            { text: " · enter accept · esc cancel)", style: { fg: p.dimFg } }
          ], w - 6)
          return
        }

        // Default: "full-stack" — Priority FlexRenderable BottomPane stack
        buf.fillRect(2, 0, w - 4, 4, p.surfaceTintBg, p.canvasFg)
        buf.put(4, 0, "Usage limit reached (ActionableBanner — non-modal: type to continue!)", {
          fg: p.canvasFg,
          bg: p.surfaceTintBg,
          bold: true
        })
        buf.put(2, 1, "› 1. View usage   2. Switch to local/API key", {
          fg: p.selectionFg,
          bg: p.selectionBg,
          bold: true
        }, w - 4)
        buf.put(4, 3, "Press a number to choose · esc to dismiss · type to continue", {
          fg: p.secondaryFg,
          bg: p.surfaceTintBg
        })

        // StatusIndicatorWidget + UnifiedExecFooter + PendingThreadApprovals
        buf.putSpans(2, 5, [
          { text: "• ", style: { fg: p.accent, bold: true } },
          { text: "Working", style: { fg: p.canvasFg, bold: true } },
          { text: " · Synthesizing streaming patch hunks (14s · esc to interrupt)", style: { fg: p.secondaryFg } }
        ], w - 4)
        buf.put(2, 6, "  1 background terminal running · /ps to view · /stop", { fg: p.dimFg })
        buf.putSpans(2, 8, [
          { text: "  ! ", style: { fg: p.red, bold: true } },
          { text: "Approval needed in Robie [explorer]", style: { fg: p.canvasFg } },
          { text: "  (/subagents to review requests)", style: { fg: p.dimFg } }
        ], w - 4)

        // 3-tier PendingInputPreview (`render_pending_steers_above_queued_messages.snap`)
        buf.put(2, 10, "• Messages to be submitted after next tool call (esc to interrupt & send now)", {
          fg: p.secondaryFg
        }, w - 4)
        buf.put(2, 11, "  ↳ Check the snapshot diff before running full suite.", { fg: p.canvasFg }, w - 4)
        buf.put(2, 13, "• Messages to be submitted at end of turn", { fg: p.secondaryFg })
        buf.put(2, 14, "  ↳ Rejected mid-wait steer that will retry on turn boundary.", { fg: p.dimFg }, w - 4)
        buf.put(2, 16, "• Queued follow-up inputs", { fg: p.secondaryFg })
        buf.put(2, 17, "  ↳ Summarize remaining warnings", { fg: p.dimFg, italic: true })
        buf.put(2, 18, "    ⇧← edit last queued message", { fg: p.dimFg })

        buf.drawCodexComposer({
          x: 2,
          y: h - 5,
          w: w - 4,
          text: "Ask Codex to do anything",
          isPlaceholder: true,
          leftHint: "esc esc to edit previous message",
          rightHint: "⚠ 2 warnings · ctrl+x w"
        })
      },
      { maxCursor: 3, maxTabs: 3 }
    )
}

// ---------------------------------------------------------------------------
// 6. Codex Popups (`mentions_v2`, Slash Flags), Approvals, Async Questions & Statusline
// ---------------------------------------------------------------------------

const codexPopupsAndApprovalsScene: TuiSceneDefinition = {
  id: "codex-popups-and-approvals",
  title: "Codex TUI — Mentions v2, shlex Flags, Approvals, Collapsed AsyncQuestions & /statusline",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: {
    codexTheme: "codex-dark",
    cols: 100,
    rows: 26,
    variant: "questions-sync-async"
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
        const h = buf.rows
        const variant = String(ctx.args["variant"] ?? "questions-sync-async")

        if (variant === "mentions-v2") {
          buf.fillRect(2, 1, w - 4, 17, p.surfaceTintBg, p.canvasFg)
          buf.put(4, 2, "Mentions", { fg: p.canvasFg, bg: p.surfaceTintBg, bold: true })
          buf.put(4, 3, "Files, directories, plugins, skills and tasks", { fg: p.dimFg, bg: p.surfaceTintBg })
          buf.drawFilledTabBar(4, 5, w - 8, ["All Results", "Filesystem Only", "Plugins"], state.tabIdx % 3, p.surfaceTintBg)
          buf.put(4, 7, "Type to search mentions", { fg: p.dimFg, bg: p.surfaceTintBg })

          const items: ReadonlyArray<readonly [string, string, string, string]> = [
            ["github-pr", "Tools and PR review workflows", "Plugin", p.accent],
            ["linear-sync", "Issue & cycle context connector", "Plugin", p.accent],
            ["$verify-tui", "Run headless Storybook & tear gates", "Skill", p.secondaryFg],
            ["Investigate retry", "Active background subagent task", "Task", p.cyan],
            ["side_pane.rs", "codex-rs/tui/src/app/", "File", p.cyan],
            ["view_stack.rs", "codex-rs/tui/src/bottom_pane/", "File", p.cyan]
          ]
          items.forEach(([name, desc, tag, tagCol], idx) => {
            const sel = idx === state.cursorIdx % items.length
            const ry = 9 + idx
            const rbg = sel ? p.selectionBg : p.surfaceTintBg
            const rfg = sel ? p.selectionFg : p.canvasFg
            buf.fillRect(2, ry, w - 4, 1, rbg, rfg)
            buf.put(2, ry, `${sel ? "› " : "  "}${name}`, { fg: rfg, bg: rbg, bold: sel }, 24)
            buf.put(26, ry, desc, { fg: sel ? rfg : p.secondaryFg, bg: rbg }, Math.max(12, w - 38))
            buf.putRight(w - 4, ry, tag, { fg: sel ? rfg : tagCol, bg: rbg, bold: sel })
          })
          buf.put(2, 15, "↓", { fg: p.accent, bg: p.surfaceTintBg, bold: true })
          buf.put(4, 16, "enter/tab insert · esc close · ↑/↓ select · ←/→ filter", {
            fg: p.secondaryFg,
            bg: p.surfaceTintBg
          })
          buf.drawCodexComposer({ x: 2, y: 20, w: w - 4, text: "Check @", rightHint: "100% context left" })
          return
        }

        if (variant === "slash-flags-mcp") {
          buf.put(2, 1, "Shell-Tokenized (`shlex`) Named Slash Flags & Streaming `/mcp login` Picker", {
            fg: p.canvasFg,
            bold: true
          })
          buf.fillRect(2, 3, w - 4, 5, p.surfaceTintBg, p.canvasFg)
          const flags = [
            ["--reasoning", "Set effort (low | medium | high | max | ultra | persistent)"],
            ["--speed", "Select latency tier (standard | fast)"],
            ["--no-web-search", "Paired boolean flag (hides --web-search once used)"]
          ]
          flags.forEach(([fl, d], i) => {
            const sel = i === state.cursorIdx % flags.length
            const rbg = sel ? p.selectionBg : p.surfaceTintBg
            const rfg = sel ? p.selectionFg : p.canvasFg
            buf.fillRect(2, 4 + i, w - 4, 1, rbg, rfg)
            buf.put(2, 4 + i, `${sel ? "› " : "  "}${fl}`, { fg: rfg, bg: rbg, bold: sel })
            buf.put(22, 4 + i, d, { fg: sel ? rfg : p.secondaryFg, bg: rbg }, w - 26)
          })
          buf.drawCodexComposer({
            x: 2,
            y: 9,
            w: w - 4,
            text: "/model gpt-6.3-astra --",
            leftHint: "__codex_completion_probe__ rejects completions inside quotes/comments"
          })

          buf.fillRect(2, 15, w - 4, 4, p.surfaceTintBg, p.canvasFg)
          buf.put(2, 16, "  sample-db", { fg: p.canvasFg, bg: p.surfaceTintBg })
          buf.put(2, 17, "› sample-files", { fg: p.selectionFg, bg: p.selectionBg, bold: true })
          buf.drawCodexComposer({
            x: 2,
            y: 20,
            w: w - 4,
            text: "/mcp login --environment=staging sam",
            rightHint: "100% context left"
          })
          return
        }

        if (variant === "approval-and-verification") {
          buf.fillRect(2, 1, w - 4, 11, p.surfaceTintBg, p.canvasFg)
          buf.put(4, 2, 'Do you want to approve network access to "api.staging.internal"?', {
            fg: p.canvasFg,
            bg: p.surfaceTintBg,
            bold: true
          }, w - 8)
          buf.put(4, 3, "Thread: Robie [explorer] · Reason: network request blocked (held 1.0s while typing)", {
            fg: p.secondaryFg,
            bg: p.surfaceTintBg
          }, w - 8)
          const opts = [
            "1. Yes, just this once (y)",
            "2. Yes, and allow this host for this conversation (a)",
            "3. Yes, and allow this host in the future (p)",
            "4. No, and tell Codex what to do differently (esc)"
          ]
          opts.forEach((o, i) => {
            const sel = i === state.cursorIdx % opts.length
            const rbg = sel ? p.selectionBg : p.surfaceTintBg
            const rfg = sel ? p.selectionFg : p.canvasFg
            buf.fillRect(2, 5 + i, w - 4, 1, rbg, rfg)
            buf.put(2, 5 + i, `${sel ? "› " : "  "}${o}`, { fg: rfg, bg: rbg, bold: sel }, w - 6)
          })
          buf.put(4, 10, "Press enter to confirm · esc to cancel · ctrl+o open thread", {
            fg: p.secondaryFg,
            bg: p.surfaceTintBg
          })

          // MCP Elicitation secret / param summary (`mcp_server_elicitation.rs`)
          buf.fillRect(2, 14, w - 4, 9, p.surfaceTintBg, p.canvasFg)
          buf.put(4, 15, "Field 1/2 · MCP Server Elicitation (deployments · secret masked with '*')", {
            fg: p.canvasFg,
            bg: p.surfaceTintBg,
            bold: true
          }, w - 8)
          buf.put(4, 17, "Signing token: ********************", { fg: p.cyan, bg: p.surfaceTintBg })
          buf.put(4, 19, "› 1. Submit field (enter)   2. Decline form (F6)", {
            fg: p.selectionFg,
            bg: p.selectionBg,
            bold: true
          }, w - 8)
          return
        }

        if (variant === "statusline-hooks-warnings") {
          // MultiSelectPicker `/statusline` reorderable + ShortcutOverlay ANSI Keyboard
          buf.fillRect(2, 1, w - 4, 11, p.surfaceTintBg, p.canvasFg)
          buf.put(4, 2, "Status line (/statusline — space toggle · ←/→ reorder)", {
            fg: p.canvasFg,
            bg: p.surfaceTintBg,
            bold: true
          })
          const fields = [
            ["[x] model_with_effort", "gpt-6.3-astra high"],
            ["[x] git_branch", "main"],
            ["[x] context_remaining", "84% context left"],
            ["───────────────────────", ""],
            ["[ ] session_id", "019b2f8e-..."]
          ]
          fields.forEach(([f, det], i) => {
            const sel = i === state.cursorIdx % fields.length
            const rbg = sel ? p.selectionBg : p.surfaceTintBg
            const rfg = sel ? p.selectionFg : p.canvasFg
            buf.fillRect(2, 4 + i, w - 4, 1, rbg, rfg)
            buf.put(2, 4 + i, `${sel ? "› " : "  "}${f}`, { fg: rfg, bg: rbg, bold: sel })
            if (det) buf.put(32, 4 + i, det, { fg: sel ? rfg : p.secondaryFg, bg: rbg })
          })
          buf.put(4, 10, "Preview: gpt-6.3-astra high · main · 84% context left", {
            fg: p.accent,
            bg: p.surfaceTintBg,
            bold: true
          })

          // ShortcutOverlay ANSI Keyboard Visualizer (`shortcut_overlay/keyboard.rs`)
          buf.put(2, 13, "ShortcutOverlay ANSI Keyboard Visualizer (`ModifierLayers`: Ctrl held):", {
            fg: p.secondaryFg,
            bold: true
          })
          const kbd = [
            "┌───┬───┬───┬───┬───┬───┬───┬───┬───┬───┬─────┐",
            "│ Q │ W │ E │ R*│ T │ Y*│ U*│ I │ O │ P*│ Bksp│",
            "└───┴───┴───┴───┴───┴───┴───┴───┴───┴───┴─────┘",
            " *R history  *Y yank  *U kill-bol  *P presets  *X leader"
          ]
          kbd.forEach((ln, i) => {
            buf.put(2, 15 + i, ln, { fg: i === 1 ? p.accent : p.secondaryFg, bold: i === 1 })
          })
          buf.put(2, 20, "Warnings · 1 of 2 · MCP · linear  [k keep & next (repeat-guarded!) · esc dismiss]", {
            fg: p.amberWarning
          }, w - 4)
          return
        }

        // Default: "questions-sync-async" — Collapsed 15%-accent AsyncQuestions + Expanded + Unanswered guard
        buf.put(2, 0, "1. Collapsed Non-Blocking `QuestionSummary` (15% accent surface above composer):", {
          fg: p.secondaryFg,
          bold: true
        })
        buf.put(2, 1, "• Queued follow-up inputs", { fg: p.secondaryFg })
        buf.put(2, 2, "  ↳ Run the snapshot verification suite", { fg: p.dimFg, italic: true })

        buf.fillRect(2, 4, w - 4, 5, p.questionTintBg, p.canvasFg)
        buf.put(4, 5, "Questions · 1 of 3 (from background agent /root/architect)", {
          fg: p.accent,
          bg: p.questionTintBg,
          bold: true
        })
        buf.put(4, 6, "Which release target should we cut for the TUI workbench?", {
          fg: p.canvasFg,
          bg: p.questionTintBg
        })
        buf.put(4, 7, "⇧← to answer (keeps composer live until you choose to expand!)", {
          fg: p.secondaryFg,
          bg: p.questionTintBg
        })
        buf.drawCodexComposer({
          x: 2,
          y: 10,
          w: w - 4,
          text: "Look at [Image #1] while subagent waits",
          rightHint: "89% context left"
        })

        buf.put(2, 15, "2. Expanded `AsyncQuestions` (`option_fully_seen` guard + literal 'Other' disambiguation):", {
          fg: p.secondaryFg,
          bold: true
        })
        buf.fillRect(2, 16, w - 4, 8, p.questionTintBg, p.canvasFg)
        buf.put(4, 17, "Questions · 2 of 3 · auto-resolves in 1m 00s · page 1/1 (Alt+PgUp/PgDn)", {
          fg: p.accent,
          bg: p.questionTintBg,
          bold: true
        }, w - 8)
        const qOpts = [
          "1. Canary channel  Validate with internal workspaces first",
          "2. Other           (literal model option named 'Other')",
          "3. Other (write an answer)  Opens inline notes composer"
        ]
        qOpts.forEach((qo, idx) => {
          const sel = idx === state.cursorIdx % qOpts.length
          const rbg = sel ? p.selectionBg : p.questionTintBg
          const rfg = sel ? p.selectionFg : p.canvasFg
          buf.fillRect(2, 19 + idx, w - 4, 1, rbg, rfg)
          buf.put(2, 19 + idx, `${sel ? "› " : "  "}${qo}`, { fg: rfg, bg: rbg, bold: sel }, w - 6)
        })
        buf.put(4, 23, "tab to add notes · enter send · ⌃] skip · ⇧→ prev question", {
          fg: p.secondaryFg,
          bg: p.questionTintBg
        })
      },
      { maxCursor: 6, maxTabs: 3 }
    )
}

// ---------------------------------------------------------------------------
// 7. Codex Multi-Agent Command Center & `Dots` Live Multiplayer IRC / Replies
// ---------------------------------------------------------------------------

const codexAgentsAndDotsScene: TuiSceneDefinition = {
  id: "codex-agents-and-dots",
  title: "Codex TUI — 2-Pane Agent Command Center, Subagent Fast-Switch & Dots IRC Rooms",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: {
    codexTheme: "codex-dark",
    cols: 112,
    rows: 26,
    variant: "command-center"
  },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 112, 60, 152),
    rows: clampInt(args["rows"], 26, 16, 44)
  }),
  mount: (ctx) =>
    mountBufferScene(
      ctx,
      (buf, state) => {
        const p = buf.palette
        const w = buf.cols
        const h = buf.rows
        const variant = String(ctx.args["variant"] ?? "command-center")

        if (variant === "subagent-cells") {
          buf.put(0, 0, "Multi-Agent v2 Transcript Cells & Path-Backed Picker (`multi_agents.rs`):", {
            fg: p.canvasFg,
            bold: true
          })
          const lines: ReadonlyArray<readonly [string, string, string]> = [
            ["• ", "Spawned Robie [explorer] (gpt-6.3-astra high)", p.green],
            ["  └ ", "Compute 11! and audit retry loop bounds.", p.secondaryFg],
            ["• ", "Sent input to Robie [explorer]", p.accent],
            ["  └ ", "Please return the exact line anchors too.", p.secondaryFg],
            ["• ", "Finished waiting", p.green],
            ["  └ ", "Robie [explorer]: Completed - 39916800", p.canvasFg],
            ["    ", "Bob [worker]: Error - tool timeout", p.red]
          ]
          lines.forEach(([pre, txt, col], i) => {
            buf.putSpans(0, 2 + i, [
              { text: pre, style: { fg: col, bold: pre === "• " } },
              { text: txt, style: { fg: col } }
            ])
          })

          buf.fillRect(0, 11, w - 2, 9, p.surfaceTintBg, p.canvasFg)
          buf.put(2, 12, "Subagents — Select an agent to watch. ⌥← previous, ⌥→ next (or empty-composer ⌥b/⌥f).", {
            fg: p.canvasFg,
            bg: p.surfaceTintBg,
            bold: true
          }, w - 6)
          const agents = [
            ["1. • /root/review (needs approval)", "00000000-0000-0000-0000-00000002", p.red],
            ["2. • /root/worker (working)", "00000000-0000-0000-0000-00000123", p.green],
            ["3. • Main [default] (current)", "00000000-0000-0000-0000-00000001", p.cyan]
          ] as const
          agents.forEach(([lbl, id, dot], i) => {
            const sel = i === state.cursorIdx % agents.length
            const rbg = sel ? p.selectionBg : p.surfaceTintBg
            const rfg = sel ? p.selectionFg : p.canvasFg
            buf.fillRect(0, 14 + i, w - 2, 1, rbg, rfg)
            buf.put(0, 14 + i, `${sel ? "› " : "  "}${lbl}`, { fg: sel ? rfg : dot, bg: rbg, bold: sel })
            buf.putRight(w - 4, 14 + i, id, { fg: sel ? rfg : p.dimFg, bg: rbg })
          })
          return
        }

        if (variant === "dots-irc-and-reactions") {
          buf.putSpans(2, 0, [
            { text: "● ", style: { fg: p.cyan, bold: true } },
            { text: "My Dot · working", style: { fg: p.canvasFg, bold: true } },
            { text: "   (Feature::TuiDots · responsive clock | nick | │ IRC gutter)", style: { fg: p.dimFg } }
          ], w - 4)
          buf.hline(2, 1, w - 4, "─", { fg: p.dimFg })

          buf.putSpans(2, 3, [
            { text: "👍  08:15 ", style: { fg: p.secondaryFg } },
            { text: "you ", style: { fg: p.accent, bold: true } },
            { text: "│ ", style: { fg: p.dimFg } },
            { text: "Check the latest build and report whether macOS passed.", style: { fg: p.canvasFg } }
          ], w - 4)
          buf.put(16, 4, "│ Read 08:15 · 2 replies ›", { fg: p.dimFg })

          buf.putSpans(2, 6, [
            { text: "🫡  08:16 ", style: { fg: p.secondaryFg } },
            { text: "dot ", style: { fg: p.green, bold: true } },
            { text: "› ", style: { fg: p.accent, bold: true } },
            { text: "Linux & macOS passed. Attached live task and morning brief:", style: { fg: p.canvasFg } }
          ], w - 4)
          // Session & Automation chips (`session_chip.rs`, `app/dots/links.rs`)
          buf.putSpans(16, 7, [
            { text: "│ ", style: { fg: p.dimFg } },
            { text: " ›_ Verify TUI Storybook  Running ", style: { fg: p.canvasFg, bg: p.surfaceTintBg, bold: true } },
            { text: "  ", style: {} },
            { text: " ◷ Morning brief  Monitoring ", style: { fg: p.cyan, bg: p.surfaceTintBg } }
          ], w - 18)
          buf.put(16, 8, "│ • ● •  (14-frame × 50ms staggered typing ripple)", { fg: p.secondaryFg })

          // Reaction picker (`dot_reaction_picker.snap`)
          buf.fillRect(4, 10, Math.min(w - 8, 56), 11, p.surfaceTintBg, p.canvasFg)
          buf.put(6, 11, "React to message (: or + on empty composer)", {
            fg: p.canvasFg,
            bg: p.surfaceTintBg,
            bold: true
          })
          const reacts = [
            "👍   Thumbs up",
            "❤️   Heart (current)  Remove",
            "🙌   Raised hands",
            "😂   Laugh",
            "🫡   Salute",
            "Remove my reaction"
          ]
          reacts.forEach((rc, i) => {
            const sel = i === state.cursorIdx % reacts.length
            const rbg = sel ? p.selectionBg : p.surfaceTintBg
            const rfg = sel ? p.selectionFg : p.canvasFg
            buf.fillRect(4, 13 + i, Math.min(w - 8, 56), 1, rbg, rfg)
            buf.put(4, 13 + i, `${sel ? "› " : "  "}${rc}`, { fg: rfg, bg: rbg, bold: sel })
          })
          buf.put(6, 20, "enter select · esc back (restores '+' if opened from +)", {
            fg: p.secondaryFg,
            bg: p.surfaceTintBg
          })
          return
        }

        if (variant === "dots-split-replies") {
          buf.put(2, 0, "Dots Split-Screen Reply Reader (`app/dots/panel.rs` — parent room above, thread below):", {
            fg: p.canvasFg,
            bold: true
          })
          buf.put(4, 2, "08:15 you │ Did the tests pass?", { fg: p.canvasFg })
          buf.put(14, 3, "│ 2 replies ›", { fg: p.accent, bold: true })
          buf.put(4, 5, "08:16 dot │ Linux passed. Still waiting on macOS.", { fg: p.secondaryFg })
          buf.put(4, 7, "08:17 you │ Can you update the README too?", { fg: p.canvasFg })

          buf.hline(0, 9, w, "─", { fg: p.dimFg })

          buf.put(4, 11, "08:15 you │ Did the tests pass?", { fg: p.secondaryFg })
          buf.put(4, 13, "08:16 dot │ Linux passed. Still waiting on macOS.", { fg: p.secondaryFg })
          buf.putSpans(4, 15, [
            { text: "08:18 dot ", style: { fg: p.green, bold: true } },
            { text: "› ", style: { fg: p.accent, bold: true } },
            { text: "macOS passed too — all 827 Storybook entries green.", style: { fg: p.canvasFg } }
          ], w - 6)
          buf.put(2, 17, "Replies · Tab edit · Esc back · r reply · : react · ? help", { fg: p.dimFg })
          buf.drawCodexComposer({
            x: 0,
            y: h - 5,
            w,
            text: "Please include the setup steps in the reply thread",
            leftHint: "Juniper",
            rightHint: "Parked room draft preserved"
          })
          return
        }

        // Default: "command-center" — 2-Pane Responsive Agent Command Center
        const groups = ["Project", "Directory", "Status", "Model"]
        const grp = groups[state.tabIdx % groups.length]!
        buf.putSpans(2, 0, [
          { text: "Agent command center  ", style: { fg: p.canvasFg, bold: true } },
          { text: `Group: ${grp}  ⌃g`, style: { fg: p.secondaryFg } }
        ])
        buf.drawFilledTabBar(2, 1, w - 22, ["All 6", "Needs you 2", "Working 1", "Ready 2", "Inactive 1"], state.tabIdx % 5)
        buf.putRight(w - 2, 1, "tab/⇧tab filter", { fg: p.dimFg })
        buf.hline(2, 2, w - 4, "─", { fg: p.dimFg })

        const detailW = w >= 90 ? 38 : 0
        const listW = detailW > 0 ? w - detailW - 5 : w - 4
        buf.put(4, 3, "Name / Tasks", { fg: p.secondaryFg, bold: true })
        buf.putRight(listW - 10, 3, "Status", { fg: p.secondaryFg, bold: true })
        buf.putRight(listW, 3, "Updated", { fg: p.secondaryFg, bold: true })

        const rows: ReadonlyArray<readonly [string, string, string, string, boolean]> = [
          ["◈ Review Dot  /dot", "Working", "now", p.cyan, false],
          ["○ ☁️  Current task", "Ready", "now", p.cyan, true],
          ["● Needs an answer", "Needs input", "2h ago", p.red, true],
          ["○ ☁️  Voice design review      voice", "Ready", "5m ago", p.cyan, false],
          ["! ☁️  Failed migration task", "Error", "1h ago", p.red, false],
          ["● Refactoring side_pane.rs", "Working", "14m ago", p.green, false]
        ]
        buf.put(2, 4, "Personal Dots & Pinned  3", { fg: p.dimFg, bold: true })
        rows.forEach(([title, st, age, col, pinned], idx) => {
          const ry = (idx >= 3 ? 6 : 5) + idx
          if (idx === 3) buf.put(2, 8, "~/work/codex  3", { fg: p.dimFg, bold: true })
          const sel = idx === state.cursorIdx % rows.length
          const rbg = sel ? p.selectionBg : p.canvasBg
          const rfg = sel ? p.selectionFg : p.canvasFg
          if (sel) buf.fillRect(2, ry, listW - 1, 1, rbg, rfg)
          const pinMark = pinned && grp === "Status" ? "📌 " : ""
          buf.put(2, ry, `${sel ? "› " : "  "}${pinMark}${title}`, { fg: sel ? rfg : col, bg: rbg, bold: sel }, listW - 22)
          buf.putRight(listW - 10, ry, st, { fg: sel ? rfg : col, bg: rbg })
          buf.putRight(listW, ry, age, { fg: sel ? rfg : p.dimFg, bg: rbg })
        })

        if (detailW > 0) {
          const dx = listW + 2
          buf.vline(dx, 3, h - 5, "│", { fg: p.dimFg })
          const ix = dx + 2
          buf.put(ix, 3, "Task details", { fg: p.canvasFg, bold: true })
          buf.put(ix, 5, "● Needs an answer", { fg: p.red, bold: true })
          buf.put(ix, 6, "Model: gpt-6.3-astra · Effort: high", { fg: p.secondaryFg }, detailW - 3)
          buf.put(ix, 8, "Project: ~/work/codex", { fg: p.secondaryFg }, detailW - 3)
          buf.put(ix, 9, "Tokens: 13K in · 4K out (60s poll)", { fg: p.cyan }, detailW - 3)
          buf.put(ix, 10, "Est. usage: 5 credits · ~$0.20", { fg: p.secondaryFg }, detailW - 3)
          buf.put(ix, 12, "Needs attention", { fg: p.amberWarning, bold: true })
          buf.put(ix, 13, "Which dependency version should I use?", { fg: p.canvasFg }, detailW - 3)
        }
        buf.put(2, h - 2, "? help · esc back · ↑/↓ move · enter open · n new · w worktree · r rename · p pin · a archive", {
          fg: p.dimFg
        }, w - 4)
      },
      { maxCursor: 6, maxTabs: 5 }
    )
}

// ---------------------------------------------------------------------------
// 8. Codex `analytics/*`, `ui_tree/*` Web-Parity Clamp & `/keymap` / Migration
// ---------------------------------------------------------------------------

const codexAnalyticsUiTreeAndSetupScene: TuiSceneDefinition = {
  id: "codex-analytics-uitree-and-setup",
  title: "Codex TUI — Analytics Plots, Declarative UiTree Clamp, /keymap Inspector & Migration",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: {
    codexTheme: "codex-dark",
    cols: 112,
    rows: 26,
    variant: "analytics-cards",
    subview: "keymap"
  },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 112, 60, 152),
    rows: clampInt(args["rows"], 26, 16, 44)
  }),
  mount: (ctx) =>
    mountBufferScene(
      ctx,
      (buf, state) => {
        const p = buf.palette
        const w = buf.cols
        const h = buf.rows
        const variant = String(ctx.args["variant"] ?? "analytics-cards")

        if (variant === "analytics-heatmap") {
          buf.put(2, 0, "Usage · Plus  (52×7 Uniform-`■` 5-Stop RGB Alpha Heatmap — zero ░▒▓ stipple noise!)", {
            fg: p.canvasFg,
            bold: true
          }, w - 4)
          const kpis = [
            ["142.3B", "Lifetime tokens"],
            ["7.0B", "Peak tokens"],
            ["44h 7m", "Longest chat"],
            ["158 days", "Current streak"],
            ["160 days", "Longest streak"]
          ]
          const colStep = Math.max(14, Math.floor((w - 6) / kpis.length))
          kpis.forEach(([val, lbl], i) => {
            buf.put(4 + i * colStep, 2, val!, { fg: p.canvasFg, bold: true })
            buf.put(4 + i * colStep, 3, lbl!, { fg: p.dimFg })
          })
          buf.put(4, 5, "Token activity · Last 12 months (`g` toggles Daily / Weekly / Cumulative)", {
            fg: p.secondaryFg
          })
          const weeks = Math.min(48, Math.floor((w - 10) / 2))
          buf.drawUniformAlphaHeatmap(4, 7, weeks, 11)
          buf.putSpans(4, 16, [
            { text: "Less ", style: { fg: p.dimFg } },
            { text: "□ ", style: { fg: p.dimFg } },
            { text: "■ ", style: { fg: p.green, dim: true } },
            { text: "■ ", style: { fg: p.green } },
            { text: "■ ", style: { fg: p.green, bold: true } },
            { text: "More", style: { fg: p.dimFg } }
          ])
          return
        }

        if (variant === "analytics-signed-plot") {
          buf.put(2, 0, "Signed Bidirectional `1/8`-Block Stacked Plot (`plot/painting.rs` — Negative Refund Bands!)", {
            fg: p.canvasFg,
            bold: true
          }, w - 4)
          buf.put(2, 2, "Net Credits · 7d (`Band::Negative` inverts `8 - level` with `.reversed()` below `0 ────`):", {
            fg: p.secondaryFg
          }, w - 4)

          // Positive + Negative bars (`signed_chart_dark.snap`)
          buf.put(4, 4, " 15    +8.00               ┊ +11.40 (shifted callout w/ dotted ┊ guide)", { fg: p.canvasFg })
          buf.put(4, 5, "       ▅▅▅▅▅▅              ┊ ██████", { fg: p.accent })
          buf.put(4, 6, "7.5    ██████    0.00      ┊ ██████     +4.20", { fg: p.accent })
          buf.put(4, 7, "       ██████    ————        ██████     ▄▄▄▄▄▄", { fg: p.series[1] })
          buf.put(4, 8, "  0 ──────────────────────────────────────────────────────", { fg: p.dimFg })
          // Negative band below 0 baseline using inverse!
          buf.putSpans(4, 9, [
            { text: "                 ", style: { fg: p.dimFg } },
            { text: "▄▄▄▄▄▄", style: { fg: p.red, inverse: true } },
            { text: "                 ", style: { fg: p.dimFg } },
            { text: "▂▂▂▂▂▂", style: { fg: p.amberWarning, inverse: true } }
          ])
          buf.put(4, 10, "                 -3.00                  -1.25", { fg: p.red })
          buf.put(4, 11, "-15", { fg: p.dimFg })
          const cursorCols = [13, 22, 34, 45]
          const selX = cursorCols[state.cursorIdx % cursorCols.length]!
          buf.put(selX, 12, "▲", { fg: p.accent, bold: true })
          buf.put(4, 13, "       Jan 13    Jan 14      Jan 15     Jan 16   (— = missing history, 0 = zero usage)", {
            fg: p.secondaryFg
          })
          buf.put(4, 16, "←/→ move day cursor · r 7d/30d · g group dimension · z dashboard/zoom (no mouse-move hover)", {
            fg: p.dimFg
          }, w - 6)
          return
        }

        if (variant === "uitree-clamp") {
          buf.put(2, 0, "Declarative `ui_tree/*` Engine (`<=64 KiB`, `<=256` nodes, Chromium 156 Unifont Web Parity)", {
            fg: p.canvasFg,
            bold: true
          }, w - 4)
          buf.put(2, 2, "1. Atomic `breakable_minimum` Clamp (`tests/fixtures/ui_tree/clamp-keeps-badge.md`):", {
            fg: p.secondaryFg
          })
          const widths = [28, 16, 13, 12, 8]
          widths.forEach((cw, idx) => {
            const y = 4 + idx * 2
            buf.put(4, y, `width=${String(cw).padStart(2, " ")} │`, { fg: p.dimFg })
            const badge = " ✓ ok "
            const textRoom = Math.max(1, cw - badge.length - 1)
            const raw = "abcdefghijklmno"
            const clamped = raw.length <= textRoom ? raw.padEnd(textRoom, " ") : `${raw.slice(0, Math.max(0, textRoom - 1))}…`
            buf.put(15, y, clamped, { fg: p.canvasFg })
            buf.put(15 + textRoom + 1, y, badge, { fg: "#000000", bg: p.green, bold: true })
            buf.put(15 + cw, y, "│", { fg: p.dimFg })
          })

          buf.put(2, 15, "2. Live MCP `StatusLine::Extension(PreparedUiTree)` (`row` + `badge` + `spacer` + `link` + `code`):", {
            fg: p.secondaryFg
          })
          buf.fillRect(2, 17, w - 4, 3, p.surfaceTintBg, p.canvasFg)
          buf.putSpans(4, 18, [
            { text: " ⑂ main ", style: { fg: p.canvasFg, bg: p.activeTabBg, bold: true } },
            { text: "  ", style: { bg: p.surfaceTintBg } },
            { text: " ✓ CI green ", style: { fg: "#000000", bg: p.green, bold: true } },
            { text: "  ", style: { bg: p.surfaceTintBg } },
            { text: "cargo test", style: { fg: p.syntaxCodeFg, bg: p.syntaxCodeBg } },
            { text: "   ", style: { bg: p.surfaceTintBg } },
            { text: "PR #69303 ↗", style: { fg: p.accent, bg: p.surfaceTintBg, underline: true } }
          ])
          buf.putRight(w - 4, 18, "⏱ 1.4s", { fg: p.secondaryFg, bg: p.surfaceTintBg })
          return
        }

        if (variant === "keymap-worktrees-migration") {
          const views = ["keymap", "worktrees", "quick-dials", "migration", "status-card"] as const
          const argSub = String(ctx.args["subview"] ?? "keymap")
          const sub = state.tabIdx > 0 ? views[state.tabIdx % views.length]! : (argSub as (typeof views)[number])
          buf.drawFilledTabBar(2, 0, w - 4, ["/keymap Inspector", "/worktrees", "Quick Dials", "Config Migration", "/status Card"], Math.max(0, views.indexOf(sub as any)))

          if (sub === "worktrees") {
            buf.fillRect(2, 2, w - 4, 14, p.surfaceTintBg, p.canvasFg)
            buf.put(4, 3, "Managed Git Worktrees (`/worktrees` — PendingWorktree auto-cleans unclaimed checkouts)", {
              fg: p.canvasFg,
              bg: p.surfaceTintBg,
              bold: true
            }, w - 8)
            const wts = [
              ["wt-sidebar-split", "Resumable", "Investigate sidebar watch · 4m ago", p.green],
              ["wt-noise-relay", "Archived", "Post-quantum Noise framing · 2d ago", p.secondaryFg],
              ["wt-orphan-exp", "None", "Unowned checkout (safe to delete)", p.amberWarning]
            ] as const
            wts.forEach(([nm, st, desc, col], i) => {
              const sel = i === state.cursorIdx % wts.length
              const rbg = sel ? p.selectionBg : p.surfaceTintBg
              const rfg = sel ? p.selectionFg : p.canvasFg
              buf.fillRect(2, 5 + i * 2, w - 4, 1, rbg, rfg)
              buf.put(2, 5 + i * 2, `${sel ? "› " : "  "}${nm}  [${st}]`, { fg: sel ? rfg : col, bg: rbg, bold: sel })
              buf.put(36, 5 + i * 2, desc, { fg: sel ? rfg : p.secondaryFg, bg: rbg }, w - 40)
            })
            buf.put(4, 13, "enter resume · c copy path · backspace delete · w create new worktree", {
              fg: p.secondaryFg,
              bg: p.surfaceTintBg
            })
            return
          }

          if (sub === "quick-dials") {
            buf.fillRect(2, 3, w - 4, 11, p.hudTintBg, p.canvasFg)
            buf.put(4, 4, "Presets (`ctrl-x p` ShortcutHud — `[tui.presets.<slot>]` w/ layer-shadowing guard)", {
              fg: p.canvasFg,
              bg: p.hudTintBg,
              bold: true
            }, w - 8)
            const dials = [
              "1. coding      /model gpt-6.3-astra --reasoning=high --speed=fast",
              "2. deep-audit  /model gpt-6.2-sol --reasoning=ultra",
              "3. review-pr   Review staged diff for security & race regressions",
              "0. save-slot   Save current model/effort or prompt into a preset slot"
            ]
            dials.forEach((d, i) => {
              buf.put(4, 6 + i, d, { fg: i === 0 ? p.accent : p.canvasFg, bg: p.hudTintBg, bold: i === 0 }, w - 8)
            })
            return
          }

          if (sub === "migration") {
            buf.fillRect(2, 2, w - 4, 15, p.surfaceTintBg, p.canvasFg)
            buf.put(4, 3, "Import external agent configuration (`external_agent_config_migration/*`)", {
              fg: p.canvasFg,
              bg: p.surfaceTintBg,
              bold: true
            })
            buf.put(4, 4, "Detected setups: 1. Claude Code (~/.claude) · 2. Cursor (~/.cursor)", {
              fg: p.accent,
              bg: p.surfaceTintBg
            })
            const checks = [
              "[x] Home: ~/.claude/settings.json        -> ~/.codex/config.toml",
              "[x] Home: ~/.claude/projects/* memories  -> Codex 2-phase memories",
              "[x] Home: Recent Claude Code sessions    -> Resumable rollout history",
              "[x] Repo: CLAUDE.md                      -> AGENTS.md",
              "[ ] Repo: .claude/settings.json plugins  -> Plugin marketplace refs"
            ]
            checks.forEach((ch, i) => {
              const sel = i === state.cursorIdx % checks.length
              const rbg = sel ? p.selectionBg : p.surfaceTintBg
              const rfg = sel ? p.selectionFg : p.canvasFg
              buf.fillRect(2, 6 + i, w - 4, 1, rbg, rfg)
              buf.put(2, 6 + i, `${sel ? "› " : "  "}${ch}`, { fg: rfg, bg: rbg, bold: sel }, w - 6)
            })
            buf.put(4, 13, "space toggle · enter import selected · esc skip", {
              fg: p.secondaryFg,
              bg: p.surfaceTintBg
            })
            return
          }

          if (sub === "status-card") {
            buf.drawRoundedCard(2, 2, w - 4, 16, { text: ">_ OpenAI Codex Status", active: true })
            buf.drawFilledTabBar(4, 4, w - 8, ["Overview", "Configuration", "Session"], 0)
            const kv = [
              ["Server:       ", "unix:///tmp/codex-app-server.sock (daemon v0.179.0)"],
              ["Model:        ", "gpt-6.3-astra (reasoning: persistent, summaries: auto)"],
              ["Permissions:  ", "Workspace Write + Guardian V3 Auto-Review"],
              ["5h limit:     ", "[██████░░░░░░░░░░░░░░] 28% left (resets 3:14 AM)"],
              ["Weekly limit: ", "[██████████████░░░░░░] 71% left (resets Mon 9:00 AM)"],
              ["Screen reader:", "450ms OS probe complete (VoiceOver: off)"]
            ]
            kv.forEach(([k, v], i) => {
              buf.putSpans(4, 6 + i * 2 > 16 ? 6 + i : 6 + i, [
                { text: k!, style: { fg: p.secondaryFg } },
                { text: v!, style: { fg: i === 3 ? p.amberWarning : p.canvasFg, bold: i === 1 } }
              ], w - 8)
            })
            return
          }

          // Default subview: `/keymap` 163-action browser + Chord Capture + Keypress Inspector
          buf.fillRect(2, 2, w - 4, 12, p.surfaceTintBg, p.canvasFg)
          buf.put(4, 3, "Keyboard Shortcuts (`/keymap` · 163 actions across 11 tabs)", {
            fg: p.canvasFg,
            bg: p.surfaceTintBg,
            bold: true
          })
          buf.drawFilledTabBar(4, 4, w - 8, ["All", "Common", "Customized (2)", "Unbound (4)", "Vim", "Agents"], 0, p.surfaceTintBg)
          const acts = [
            ["app.toggle_sidebar", "ctrl+x s", "Customized"],
            ["agents.switch_next", "alt+right / alt+f", "Default"],
            ["transcript.table_mark", "m", "Default"],
            ["composer.quick_dials", "ctrl+x p", "Default"]
          ]
          acts.forEach(([act, key, tag], i) => {
            const sel = i === state.cursorIdx % acts.length
            const rbg = sel ? p.selectionBg : p.surfaceTintBg
            const rfg = sel ? p.selectionFg : p.canvasFg
            buf.fillRect(2, 6 + i, w - 4, 1, rbg, rfg)
            buf.put(2, 6 + i, `${sel ? "› " : "  "}${act}`, { fg: rfg, bg: rbg, bold: sel })
            buf.put(34, 6 + i, key!, { fg: sel ? rfg : p.cyan, bg: rbg })
            buf.putRight(w - 4, 6 + i, tag!, { fg: sel ? rfg : p.dimFg, bg: rbg })
          })

          // Keypress Inspector (`keymap_setup/debug.rs`)
          buf.drawRoundedCard(2, 15, w - 4, 8, { text: "Keypress Inspector (3s swallowed-key detector)", active: true })
          buf.put(4, 17, "Detected: shift+enter  ·  Config key: shift+return  ·  Assigned: composer.newline", {
            fg: p.green
          }, w - 8)
          buf.put(4, 19, "Hint (after 3s silence): Terminal swallowed chord? Enable Kitty CSI-u or modifyOtherKeys.", {
            fg: p.amberWarning
          }, w - 8)
          return
        }

        // Default: "analytics-cards" — 2-Column Rounded Dashboard Card Grid (`dashboard.rs`)
        buf.put(2, 0, "Usage · Plus", { fg: p.canvasFg, bold: true })
        buf.drawFilledTabBar(2, 1, w - 4, ["1 Overview", "2 Usage", "3 Plan", "4 Messages", "5 Plugins", "6 Skills", "7 Chats"], 1)
        buf.hline(2, 2, w - 4, "─", { fg: p.dimFg })
        buf.put(2, 3, "Dashboard · enter/z focus · r 7d/30d · Aug 27–Sep 2, 2026 · g Feature", {
          fg: p.secondaryFg
        }, w - 4)

        const cardW = Math.floor((w - 6) / 2)
        buf.drawRoundedCard(2, 5, cardW, 16, { text: "1 Overview", active: false })
        buf.put(4, 7, "5-hour limit        72% used  *active", { fg: p.canvasFg }, cardW - 4)
        buf.put(4, 8, "[██████████████░░░░░░] resets 3:14 AM", { fg: p.accent }, cardW - 4)
        buf.put(4, 10, "Weekly limit        29% used", { fg: p.canvasFg }, cardW - 4)
        buf.put(4, 11, "[██████░░░░░░░░░░░░░░] resets Mon", { fg: p.green }, cardW - 4)
        buf.put(4, 14, "Top Skills: $verify (18) · $review (11)", { fg: p.secondaryFg }, cardW - 4)

        const rx = 4 + cardW
        buf.drawRoundedCard(rx, 5, cardW, 16, { text: "2 Usage", active: true }, { fg: p.accent })
        buf.put(rx + 2, 7, "7d · By feature · relative units", { fg: p.secondaryFg }, cardW - 4)
        buf.put(rx + 2, 9, "     20    73    64    91   100    86", { fg: p.canvasFg }, cardW - 4)
        buf.put(rx + 2, 10, "100  ▁▁▁   ▅▅▅   ▅▅▅   ▇▇▇  ███   ▆▆▆", { fg: p.accent }, cardW - 4)
        buf.put(rx + 2, 11, "  0 ──────────────────────────────────", { fg: p.dimFg }, cardW - 4)
        buf.put(rx + 2, 12, "                                   ▲", { fg: p.accent, bold: true }, cardW - 4)
        buf.put(rx + 2, 13, "    Aug28 Aug29 Aug30 Aug31 Sep1  Sep2", { fg: p.dimFg }, cardW - 4)
        buf.put(rx + 2, 15, "Sep 2 · 86 units: ● Tasks 64% · ● Review 22%", { fg: p.canvasFg }, cardW - 4)
      },
      { maxCursor: 6, maxTabs: 5 }
    )
}

export const codexCatalogBScenes: ReadonlyArray<TuiSceneDefinition> = [
  codexBottomPaneAndComposerScene,
  codexPopupsAndApprovalsScene,
  codexAgentsAndDotsScene,
  codexAnalyticsUiTreeAndSetupScene
]
