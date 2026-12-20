import { CLAUDE_SPINNER_FRAMES, ClaudeInkBuffer } from "../claude/claudeCanvas.ts"
import { resolveClaudePalette } from "../claude/claudePalette.ts"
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

interface ClaudeInteractiveState {
  cursorIdx: number
  tabIdx: number
  saveModalOpen: boolean
  resumedCheckpoint: boolean
  stepTick: number
}

const mountClaudeScene = (
  ctx: TuiSceneMountContext,
  paint: (buf: ClaudeInkBuffer, state: ClaudeInteractiveState) => void,
  options?: { readonly maxCursor?: number; readonly maxTabs?: number }
): TuiMountedScene => {
  const palette = resolveClaudePalette(
    ctx.args["claudeTheme"] ?? ctx.args["codexTheme"] ?? ctx.args["theme"] ?? "claude-dark"
  )
  const state: ClaudeInteractiveState = {
    cursorIdx: clampInt(ctx.args["selectedIndex"], 0, 0, Math.max(0, (options?.maxCursor ?? 6) - 1)),
    tabIdx: clampInt(ctx.args["activeTab"], 0, 0, Math.max(0, (options?.maxTabs ?? 4) - 1)),
    saveModalOpen: Boolean(ctx.args["saveModalOpen"] ?? false),
    resumedCheckpoint: Boolean(ctx.args["resumedCheckpoint"] ?? false),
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
      const maxT = Math.max(1, options?.maxTabs ?? 4)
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
      } else if (input.key === "s" || input.key === "S") {
        state.saveModalOpen = !state.saveModalOpen
        redraw()
      } else if (input.key === "p" || input.key === "P") {
        state.resumedCheckpoint = !state.resumedCheckpoint
        redraw()
      } else if (input.key === "Escape") {
        state.saveModalOpen = false
        redraw()
      }
    },
    onRowClick: (row: number) => {
      const maxC = Math.max(1, options?.maxCursor ?? 6)
      state.stepTick += 1
      state.cursorIdx = Math.max(0, Math.min(maxC - 1, row % maxC))
      redraw()
    }
  }
}

// ---------------------------------------------------------------------------
// 1. 5-Density Subagent Fleet, TeammateSpinnerTree & Workflow Split Inspector
// ---------------------------------------------------------------------------

const claudeFleetAndWorkflowsScene: TuiSceneDefinition = {
  id: "claude-fleet-and-workflows",
  title: "Claude Code TUI — 5-Density Fleet, TeammateSpinnerTree & Workflow Split Inspector",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: {
    claudeTheme: "claude-dark",
    cols: 104,
    rows: 26,
    variant: "teammate-spinner-tree"
  },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 104, 60, 152),
    rows: clampInt(args["rows"], 26, 16, 44)
  }),
  mount: (ctx) =>
    mountClaudeScene(
      ctx,
      (buf, state) => {
        const p = buf.palette
        const w = buf.cols
        const h = buf.rows
        const variant = String(ctx.args["variant"] ?? "teammate-spinner-tree")
        const spin = CLAUDE_SPINNER_FRAMES[(4 + state.stepTick) % CLAUDE_SPINNER_FRAMES.length]!
        const selFg = p.isLight ? "#141413" : "#ffffff"

        if (variant === "workflow-inline-phases") {
          buf.putSpans(
            1,
            0,
            [
              { text: `${spin} `, style: { fg: p.effortUltra, bold: true } },
              { text: "deep-research", style: { fg: p.canvasFg, bold: true } },
              { text: " · wf_01j8r9 · ", style: { fg: p.dimFg } },
              { text: "■■▓░", style: { fg: p.effortUltra, bold: true } },
              { text: " 5/7 agents · 118.4k tok · ultracode", style: { fg: p.secondaryFg } }
            ],
            w - 2
          )
          buf.putSpans(
            1,
            1,
            [
              { text: "❯ ", style: { fg: p.claude, bold: true } },
              {
                text: "Cross-checking BUNAOT01 W^X segments and voice-call.node against 2.1.337 chunks…",
                style: { fg: p.secondaryFg, italic: true }
              }
            ],
            w - 2
          )

          // Phase 1 card (collapsed done summary)
          const cardW = w - 2
          buf.drawBox(1, 3, cardW, 4, {
            borderStyle: "single",
            borderColor: p.borderSubtle,
            title: "Phase 1 · Harvest Artifacts",
            titleColor: p.secondaryFg,
            rightTitle: "2/2 · 19s",
            rightTitleColor: p.success
          })
          buf.putSpans(
            3,
            4,
            [
              { text: "✓ 4 done", style: { fg: p.success, bold: true } },
              {
                text: "  (chunk-inventory, tbl13-strings, macho-segments, theme-diff · collapsed)",
                style: { fg: p.dimFg }
              }
            ],
            cardW - 4
          )
          buf.put(3, 5, "└─ StructuredOutput: 162 bunfs entries · 72 semantic theme tokens", { fg: p.secondaryFg }, cardW - 4)

          // Inter-stage arrow (paddingLeft: 3)
          buf.put(4, 7, "↓", { fg: p.dimFg, bold: true })

          // Phase 2 card (active live workflow_agent rows)
          buf.drawBox(1, 8, cardW, 7, {
            borderStyle: "single",
            borderColor: p.permission,
            title: "Phase 2 · Synthesize & Verify",
            titleColor: p.permission,
            rightTitle: "1/3 running · 48s",
            rightTitleColor: p.permission
          })
          buf.putSpans(
            3,
            9,
            [
              { text: "✓ ", style: { fg: p.success, bold: true } },
              { text: "✓ 2 done", style: { fg: p.dimFg } },
              { text: " · cached journal prefix ready", style: { fg: p.dimFg } }
            ],
            cardW - 4
          )
          const liveRows: ReadonlyArray<readonly [string, string, string, string, string]> = [
            ["├─ ● ", "tui-cell-auditor", "Fable 5.2 · worktree · 31.2k tok · 8 tools · 48s", p.claude, "Reading WorkflowDetailDialog"],
            ["├─ ✗ ", "aot-prober", "Opus 5.5 · attempt 2 · timed out (r retry · s skip)", p.error, ""],
            ["└─ ○ ", "matrix-merger", "Sonnet 5.5 · awaiting Phase 2 completion", p.dimFg, ""]
          ]
          liveRows.forEach(([prefix, name, meta, col], idx) => {
            buf.putSpans(
              3,
              10 + idx,
              [
                { text: prefix, style: { fg: col, bold: true } },
                { text: name, style: { fg: p.canvasFg, bold: idx === 0 } },
                { text: `  ${meta}`, style: { fg: idx === 1 ? p.error : p.secondaryFg } }
              ],
              cardW - 4
            )
          })
          buf.put(5, 13, "⎿  Grep(\"drawSplitBox|WorkflowDetailDialog\", chunk-etrj0n0w.js)", { fg: p.dimFg }, cardW - 6)

          // Inter-stage arrow + Phase 3 queued
          buf.put(4, 15, "↓", { fg: p.dimFg, bold: true })
          buf.drawBox(1, 16, cardW, 3, {
            borderStyle: "single",
            borderColor: p.borderSubtle,
            dimBorder: true,
            title: "Phase 3 · Final Report",
            titleColor: p.dimFg,
            rightTitle: "0/1 queued",
            rightTitleColor: p.dimFg
          })
          buf.put(3, 17, "○ publish-ledger · gated on Synthesize & Verify", { fg: p.dimFg }, cardW - 4)

          buf.drawPromptInput(0, Math.max(19, h - 4), w, {
            mode: "ultracode",
            promptText: "Watch /workflows or steer @tui-cell-auditor…",
            rightBadge: "✦ ultracode",
            footerLeft: "⏵⏵ auto mode on · 1 workflow active (/workflows)",
            footerRight: "Fable 5.2 · 118k/1M"
          })
          return
        }

        if (variant === "workflow-split-dialog") {
          const level = state.tabIdx % 2 // 0 = Phases | Phase Agents, 1 = Phase Agents | Agent Card
          const resumed = state.resumedCheckpoint
          buf.putSpans(
            1,
            0,
            [
              { text: "/workflows · deep-research ", style: { fg: p.canvasFg, bold: true } },
              {
                text: resumed
                  ? "● RESUMED (2.1.345+ [p]: skipping 3 cached agents)"
                  : "✗ STOPPED / FAILED (press [p] to resume · [s] to save · Tab drill-down)",
                style: { fg: resumed ? p.success : p.warning, bold: true }
              }
            ],
            w - 2
          )

          const splitOff = Math.max(22, Math.min(30, Math.floor(w * 0.3)))
          const boxH = Math.max(14, h - 4)

          if (level === 0) {
            buf.drawSplitBox(1, 2, w - 2, boxH, splitOff, {
              borderColor: p.permission,
              leftTitle: "Phases (1/3)",
              rightTitle: "Synthesize Findings · 4 agents"
            })
            const phases: ReadonlyArray<readonly [string, string, string]> = [
              ["✓ 1 Collect", "2/2", p.success],
              ["● 2 Synthesize", resumed ? "3/4" : "2/4", p.permission],
              ["○ 3 Verify", "0/1", p.dimFg]
            ]
            phases.forEach(([lbl, cnt, col], idx) => {
              const sel = idx === 1
              const ry = 4 + idx * 2
              if (sel) buf.fillRect(2, ry, splitOff - 1, 1, p.selectionBg, selFg)
              buf.put(2, ry, `${sel ? "❯ " : "  "}${lbl}`, { fg: sel ? selFg : col, bg: sel ? p.selectionBg : p.canvasBg, bold: sel }, splitOff - 6)
              buf.putRight(splitOff, ry, `${cnt} `, { fg: sel ? selFg : p.dimFg, bg: sel ? p.selectionBg : p.canvasBg })
            })
            buf.put(3, 11, "Journal: journal.jsonl", { fg: p.dimFg }, splitOff - 3)
            buf.put(3, 12, "Cached:  3 finished", { fg: p.success }, splitOff - 3)

            const agents: ReadonlyArray<readonly [string, string, string, string]> = [
              ["✓", "theme-diff", "sonnet · cached (from an earlier run) · 19.4k", p.success],
              ["✓", "canvas-audit", "sonnet · cached (from an earlier run) · 14.8k", p.success],
              [
                resumed ? "●" : "✗",
                "aot-prober",
                resumed ? "opus · resumed from step 4 · 31.2k" : "opus · attempt 2 failed · press [p] resume",
                resumed ? p.claude : p.error
              ],
              ["○", "final-merge", "fable · queued behind aot-prober", p.dimFg]
            ]
            const rx = 1 + splitOff + 1
            const rw = w - 2 - splitOff - 2
            agents.forEach(([icon, name, detail, col], idx) => {
              const sel = idx === state.cursorIdx % agents.length
              const ry = 4 + idx * 2
              const rbg = sel ? p.selectionBg : p.canvasBg
              buf.fillRect(rx, ry, rw, 1, rbg, sel ? selFg : p.canvasFg)
              buf.putSpans(
                rx,
                ry,
                [
                  { text: sel ? "❯ " : "  ", style: { fg: sel ? selFg : p.dimFg, bg: rbg, bold: true } },
                  { text: `${icon} `, style: { fg: sel ? selFg : col, bg: rbg, bold: true } },
                  { text: `${name.padEnd(13, " ")} `, style: { fg: sel ? selFg : p.canvasFg, bg: rbg, bold: sel } },
                  { text: detail, style: { fg: sel ? selFg : p.secondaryFg, bg: rbg } }
                ],
                rw
              )
            })
            buf.put(rx + 1, 13, "Tip: Tab opens Level 3 Agent Card w/ JSON-colored StructuredOutput", {
              fg: p.dimFg
            }, rw - 2)
          } else {
            buf.drawSplitBox(1, 2, w - 2, boxH, splitOff, {
              borderColor: p.claude,
              leftTitle: "Synthesize · 4",
              rightTitle: "Agent Card · theme-diff"
            })
            const names: ReadonlyArray<readonly [string, string]> = [
              ["✓ theme-diff", p.success],
              ["✓ canvas-audit", p.success],
              [resumed ? "● aot-prober" : "✗ aot-prober", resumed ? p.claude : p.error],
              ["○ final-merge", p.dimFg]
            ]
            names.forEach(([nm, col], idx) => {
              const sel = idx === state.cursorIdx % names.length
              const ry = 4 + idx * 2
              if (sel) buf.fillRect(2, ry, splitOff - 1, 1, p.selectionBg, selFg)
              buf.put(2, ry, `${sel ? "❯ " : "  "}${nm}`, {
                fg: sel ? selFg : col,
                bg: sel ? p.selectionBg : p.canvasBg,
                bold: sel
              }, splitOff - 2)
            })

            const rx = 1 + splitOff + 2
            const rw = w - 4 - splitOff
            buf.putSpans(
              rx,
              3,
              [
                { text: "✓ Completed ", style: { fg: p.success, bold: true } },
                { text: "· sonnet-5-5 · cached (from an earlier run)", style: { fg: p.secondaryFg } }
              ],
              rw
            )
            buf.put(rx, 4, "19.4k tokens · 7 tool calls · 21s · worktree clean", { fg: p.dimFg }, rw)
            buf.put(rx, 6, "Activity · last 3 of 7 tool calls", { fg: p.canvasFg, bold: true }, rw)
            buf.put(rx, 7, "  ● Read(utils/theme.ts)  ● Grep(\"effortUltra\")  ● StructuredOutput", { fg: p.secondaryFg }, rw)
            buf.put(rx, 9, "Outcome (JSON-colored StructuredOutput):", { fg: p.canvasFg, bold: true }, rw)
            buf.put(rx, 10, "  {", { fg: p.secondaryFg }, rw)
            buf.putSpans(
              rx,
              11,
              [
                { text: "    \"addedTokens\"", style: { fg: p.syntaxStorage } },
                { text: ": [", style: { fg: p.canvasFg } },
                { text: "\"autoAcceptShimmer\", \"skill\", \"effortUltra\"", style: { fg: p.syntaxString } },
                { text: "],", style: { fg: p.canvasFg } }
              ],
              rw
            )
            buf.putSpans(
              rx,
              12,
              [
                { text: "    \"totalSemanticTokens\"", style: { fg: p.syntaxStorage } },
                { text: ": ", style: { fg: p.canvasFg } },
                { text: "72", style: { fg: p.syntaxNumber, bold: true } },
                { text: ", \"cachedReplay\": ", style: { fg: p.canvasFg } },
                { text: "true", style: { fg: p.syntaxKeyword, bold: true } }
              ],
              rw
            )
            buf.put(rx, 13, "  }", { fg: p.secondaryFg }, rw)
          }

          if (state.saveModalOpen) {
            const mw = Math.min(w - 8, 66)
            const mx = Math.floor((w - mw) / 2)
            const my = Math.max(4, Math.floor((h - 7) / 2))
            buf.drawBox(mx, my, mw, 7, {
              borderColor: p.effortUltra,
              bgHex: p.composerSidebarBg,
              title: "Save dynamic workflow ([s])",
              titleColor: p.effortUltra
            })
            buf.put(mx + 2, my + 2, "Scope: [▶ Project (.claude/workflows/)]  [ User (~/.claude/workflows/)]", {
              fg: p.canvasFg,
              bg: p.composerSidebarBg
            }, mw - 4)
            buf.putSpans(
              mx + 2,
              my + 3,
              [
                { text: "Path:  ", style: { fg: p.dimFg, bg: p.composerSidebarBg } },
                { text: ".claude/workflows/deep-research-aot.js█", style: { fg: p.success, bg: p.composerSidebarBg, bold: true } }
              ],
              mw - 4
            )
            buf.put(mx + 2, my + 5, "Enter write reusable workflow · Tab switch scope · Esc close", {
              fg: p.secondaryFg,
              bg: p.composerSidebarBg
            }, mw - 4)
          }

          buf.put(
            1,
            h - 1,
            "↑/↓ select · Tab switch level (Phases ↔ Agent Card) · [p] resume failed/stopped · [s] save .claude/workflows/",
            { fg: p.dimFg },
            w - 2
          )
          return
        }

        if (variant === "sticky-fleet-pills") {
          const teamNames = [
            ["@main", p.subagentCycle[7]!, "running"],
            ["@researcher", p.subagentCycle[1]!, "viewing"],
            ["@verifier", p.subagentCycle[2]!, "running"],
            ["@patcher", p.subagentCycle[4]!, "running"],
            ["@auditor ✓", p.subagentCycle[3]!, "unread"],
            ["@bench ✓", p.subagentCycle[5]!, "unread"]
          ] as const
          const activePill = state.tabIdx % teamNames.length
          const currentTeam = teamNames[activePill]!

          // Density 5: TeammateViewHeader top frame
          buf.drawBox(1, 0, w - 2, 3, {
            borderColor: currentTeam[1],
            title: `Density 5 · Viewing ${currentTeam[0].replace(" ✓", "")}`,
            titleColor: currentTeam[1],
            rightTitle: "esc to return to @main"
          })
          buf.putSpans(
            3,
            1,
            [
              { text: "● In-process teammate ", style: { fg: currentTeam[1], bold: true } },
              { text: "· 8 tool uses · 19.3k tokens · branch wt/tui-audit · handback ready", style: { fg: p.secondaryFg } }
            ],
            w - 6
          )

          // Transcript excerpt of viewed teammate
          buf.drawToolBullet(2, 4, {
            bulletColor: p.success,
            toolName: "Searched",
            argsPreview: "3 patterns, read 4 files",
            suffix: "(ctrl+o to expand)",
            resultLine: "Found BackgroundTaskStatus.tsx & pillLabel.ts (running vs unread split)"
          })
          buf.drawToolBullet(2, 7, {
            bulletColor: currentTeam[1],
            toolName: "SendMessage",
            argsPreview: "to: \"team-lead\", summary: \"Fleet density audit ready\"",
            resultLine: "Delivered to @main mailbox · awaiting review"
          })

          //Composer
          const compY = Math.max(11, h - 8)
          buf.drawPromptInput(0, compY, w, {
            mode: "normal",
            promptText: `Message ${currentTeam[0].replace(" ✓", "")} directly…`,
            rightBadge: currentTeam[0]
          })

          // Density 3: Sticky Footer Pill Strip separating running vs unread completed + Ultraplan CTA
          const fy = compY + 3
          buf.putSpans(
            1,
            fy,
            [
              { text: "← ", style: { fg: p.dimFg } },
              ...teamNames.flatMap(([nm, col, kind], idx) => {
                const isSel = idx === activePill
                return [
                  {
                    text: isSel ? `[${nm}]` : ` ${nm} `,
                    style: {
                      fg: isSel ? selFg : col,
                      ...(isSel ? { bg: p.selectionBg } : {}),
                      bold: isSel || kind === "unread"
                    }
                  },
                  { text: " ", style: {} }
                ]
              }),
              { text: "→", style: { fg: p.dimFg } }
            ],
            w - 2
          )
          buf.putSpans(
            2,
            fy + 1,
            [
              { text: "3 running", style: { fg: p.success, bold: true } },
              { text: " │ ", style: { fg: p.borderSubtle } },
              { text: "2 unread completed (↓ to view)", style: { fg: p.warning, bold: true } },
              { text: " │ ", style: { fg: p.borderSubtle } },
              { text: "◆ ultraplan ready · ↓ to view", style: { fg: p.effortUltra, bold: true } }
            ],
            w - 3
          )
          buf.put(2, fy + 2, "Tab / ← / → scroll @teammate pills · shift+↓ expand spinner tree · Enter inspect", {
            fg: p.dimFg
          }, w - 4)
          return
        }

        if (variant === "tasks-drawer") {
          const boxH = Math.min(h - 2, 22)
          buf.drawBox(1, 0, w - 2, boxH, {
            borderColor: p.claude,
            title: "Background tasks (/tasks · 7 runtime categories · max 64 subagents)",
            titleColor: p.claude,
            rightTitle: "7 active"
          })

          const tasks: ReadonlyArray<readonly [string, string, string, string]> = [
            ["local_bash", "pnpm --filter storybook typecheck", "running · 14s · +42 lines · 6.1 KB", p.bashBorder],
            ["local_agent", "auth-boundary-auditor (Explore)", "handback checkpoint · 18.4k tok · 6 tools", p.subagentCycle[1]!],
            ["remote_agent", "ultraplan · CCR cloud session", "◆ plan ready for review · ccpool_prod", p.effortUltra],
            ["in_process_teammate", "@researcher (swarm worker)", "running · 19.3k tok · 8 tools · cyan lead", p.subagentCycle[2]!],
            ["workflow", "deep-research (wf_01j8r9)", "phase 2/3 · 5/7 agents · 118.4k tok", p.permission],
            ["monitor_mcp", "linear:ENG-402 (McpEvents)", "↻ watching push events · 3 notifications", p.planMode],
            ["dream", "auto-dream memory consolidation", "consolidating 4 session logs -> MEMORY.md", p.remember]
          ]

          tasks.forEach(([cat, title, stats, col], idx) => {
            const sel = idx === state.cursorIdx % tasks.length
            const ry = 2 + idx * 2
            if (ry >= boxH - 1) return
            const rbg = sel ? p.selectionBg : p.canvasBg
            buf.fillRect(2, ry, w - 4, 2, rbg, sel ? selFg : p.canvasFg)
            buf.putSpans(
              2,
              ry,
              [
                { text: sel ? "❯ " : "  ", style: { fg: sel ? selFg : p.dimFg, bg: rbg, bold: true } },
                { text: "● ", style: { fg: sel ? selFg : col, bg: rbg, bold: true } },
                { text: `[${cat}] `, style: { fg: sel ? selFg : col, bg: rbg, bold: true } },
                { text: title, style: { fg: sel ? selFg : p.canvasFg, bg: rbg, bold: sel } }
              ],
              w - 5
            )
            buf.put(6, ry + 1, stats, { fg: sel ? selFg : p.secondaryFg, bg: rbg }, w - 9)
          })

          buf.put(
            2,
            boxH,
            "↑/↓ select · Enter open detail · f foreground · x stop · ctrl+x ctrl+k stop all · Esc close",
            { fg: p.dimFg },
            w - 4
          )
          return
        }

        // Default: "teammate-spinner-tree" — Density 2 TeammateSpinnerTree (╒═/╞═/╘═) + 8-color cycle + 5-item ring + CoordinatorTaskPanel
        buf.putSpans(
          1,
          0,
          [
            { text: `${spin} `, style: { fg: p.claude, bold: true } },
            { text: "Swarm active · 5 teammates ", style: { fg: p.canvasFg, bold: true } },
            { text: "(8-color *_FOR_SUBAGENTS_ONLY cycle · ↑/↓ moves ╒═/╞═/╘═ double connector)", style: { fg: p.dimFg } }
          ],
          w - 2
        )

        const members: ReadonlyArray<readonly [string, string, string, number]> = [
          ["@team-lead", "Coordinating 4 workers · 41.2k tok · 11 tools", "Pinned cyan_FOR_SUBAGENTS_ONLY", 7],
          ["@researcher", "Searching tbl13.bin UTF-16LE offsets · 19.3k tok · 8 tools", "Reading chunk-etrj0n0w.js", 1],
          ["@verifier", "[awaiting bash approval] · 11.0k tok · 5 tools", "pnpm test --filter tui", 2],
          ["@auditor", "Diffing 72-token 6-theme table · 24.6k tok · 9 tools", "Matched daltonized blue ramps", 3],
          ["@patcher", "Updating StructuredDiff word spans · 15.8k tok · 6 tools", "Added <NoSelect> gutter check", 4]
        ]
        const selIdx = state.cursorIdx % members.length

        members.forEach(([handle, summary, ringHint, colorSlot], idx) => {
          const isSel = idx === selIdx
          const isFirst = idx === 0
          const isLast = idx === members.length - 1
          const conn = isSel
            ? isFirst
              ? "╒═"
              : isLast
                ? "╘═"
                : "╞═"
            : isFirst
              ? "┌─"
              : isLast
                ? "└─"
                : "├─"
          const badgeCol = p.subagentCycle[colorSlot]!
          const ry = 2 + idx * 2
          buf.putSpans(
            1,
            ry,
            [
              { text: isSel ? "❯ " : "  ", style: { fg: p.claude, bold: true } },
              { text: `${conn} `, style: { fg: isSel ? badgeCol : p.borderStrong, bold: isSel } },
              { text: handle, style: { fg: badgeCol, bold: true } },
              { text: `: ${summary}`, style: { fg: isSel ? p.canvasFg : p.secondaryFg, bold: isSel } },
              ...(isSel && w >= 88 ? [{ text: " · enter to view", style: { fg: p.dimFg } }] : [])
            ],
            w - 2
          )
          // 5-item ring buffer child preview line
          const branchGlyph = isLast ? "   ⎿  " : "  │  ⎿  "
          buf.putSpans(
            1,
            ry + 1,
            [
              { text: branchGlyph, style: { fg: p.dimFg } },
              { text: `[ring ${(idx + 1)}/5] ${ringHint}`, style: { fg: isSel ? p.secondaryFg : p.dimFg } }
            ],
            w - 2
          )
        })

        // PromptInput in middle-bottom
        const compY = 13
        buf.drawPromptInput(0, compY, w, {
          mode: "normal",
          promptText: "Broadcast to @team-lead or press shift+↑/↓ to steer individual worker…",
          rightBadge: "64 max subagents"
        })

        // Density 2B: CoordinatorTaskPanel (`▶` / `⏸` steerable local_agent rows below composer)
        buf.putSpans(
          1,
          17,
          [
            { text: "CoordinatorTaskPanel ", style: { fg: p.canvasFg, bold: true } },
            { text: "(steerable local_agent queue · ▶ running / ⏸ paused / handback):", style: { fg: p.dimFg } }
          ],
          w - 2
        )
        const coordRows: ReadonlyArray<readonly [string, string, string, string]> = [
          ["▶", "auth-audit", "Auditing OAuth SEP-990 token refresh · 18s · ↓ 14.2k tok · 1 steer queued · x stop", p.success],
          ["⏸", "perf-bench", "Handback checkpoint: Fenwick scroll tree verified · 42s · ↑ 28.9k tok · p resume", p.warning],
          ["▶", "doc-ledger", "Syncing CC-TUI-01..16 finding anchors · 9s · ↓ 7.4k tok · x stop", p.permission]
        ]
        coordRows.forEach(([glyph, nm, info, col], i) => {
          const ry = 18 + i
          if (ry >= h) return
          buf.putSpans(
            2,
            ry,
            [
              { text: `${glyph} `, style: { fg: col, bold: true } },
              { text: `${nm}: `, style: { fg: p.canvasFg, bold: true } },
              { text: info, style: { fg: p.secondaryFg } }
            ],
            w - 3
          )
        })
        if (h >= 23) {
          buf.put(2, h - 1, "← @team-lead [@researcher] @verifier @auditor @patcher → · shift+↓ collapse", {
            fg: p.dimFg
          }, w - 4)
        }
      },
      { maxCursor: 7, maxTabs: 6 }
    )
}

// ---------------------------------------------------------------------------
// 2. Permissions, Classifier Shimmer, 2.1.352 OtherAgentsCheck & AskUserQuestion
// ---------------------------------------------------------------------------

const claudePermissionsAndQuestionsScene: TuiSceneDefinition = {
  id: "claude-permissions-and-questions",
  title: "Claude Code TUI — PermissionDialog Shimmer, OtherAgentsCheck & AskUserQuestion",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: {
    claudeTheme: "claude-dark",
    cols: 104,
    rows: 25,
    variant: "bash-classifier"
  },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 104, 60, 152),
    rows: clampInt(args["rows"], 25, 16, 44)
  }),
  mount: (ctx) =>
    mountClaudeScene(
      ctx,
      (buf, state) => {
        const p = buf.palette
        const w = buf.cols
        const h = buf.rows
        const variant = String(ctx.args["variant"] ?? "bash-classifier")
        const selFg = p.isLight ? "#141413" : "#ffffff"

        if (variant === "auto-mode-other-agents") {
          // 2.1.352 Auto-Mode server-injected OtherAgentsCheck & GitStatusCheck
          buf.hRule(0, 0, w, "─", { fg: p.warning })
          buf.putRight(w - 2, 0, " ⏵⏵ Auto Mode · 2.1.352 ", { fg: p.warning, bold: true })

          buf.putSpans(
            2,
            1,
            [
              { text: "Two-Stage Auto-Mode Server Classifier ", style: { fg: p.canvasFg, bold: true } },
              { text: "(tool-call-token-2026-12-09 · cryptographic server binding)", style: { fg: p.dimFg } }
            ],
            w - 4
          )

          buf.drawBox(1, 3, w - 2, 7, {
            borderColor: p.warning,
            title: "Server-Injected Inspection · OtherAgentsCheck + GitStatusCheck",
            titleColor: p.warning,
            rightTitle: "server-only"
          })
          buf.putSpans(
            3,
            4,
            [
              { text: "⏺ GitStatusCheck", style: { fg: p.success, bold: true } },
              { text: " (gitStatusToolCall) -> ", style: { fg: p.dimFg } },
              { text: "2 dirty files in apps/storybook/ modified <8s ago", style: { fg: p.canvasFg } }
            ],
            w - 6
          )
          buf.putSpans(
            3,
            6,
            [
              { text: "⏺ OtherAgentsCheck", style: { fg: p.warning, bold: true } },
              { text: " (\"Check what other agents did\" · Only auto mode can run)", style: { fg: p.secondaryFg } }
            ],
            w - 6
          )
          buf.put(5, 7, "⎿  Sibling @patcher edited src/tui/theme.ts (lines 140-182); git checkout -- . would clobber!", {
            fg: p.error
          }, w - 8)
          buf.put(5, 8, "⎿  Guard: model-forged calls rejected (\"OtherAgentsCheck call not added by the server\")", {
            fg: p.dimFg
          }, w - 8)

          buf.put(2, 11, "Escalated to user because concurrent agent @patcher owns uncommitted hunks:", {
            fg: p.canvasFg,
            bold: true
          }, w - 4)
          buf.put(4, 12, "$ git checkout -- apps/storybook/src/tui/theme.ts", { fg: p.bashBorder, bold: true }, w - 6)

          const choices = [
            "1. No, keep @patcher's edits and coordinate via SendMessage (recommended)",
            "2. Yes, discard working tree changes anyway",
            "3. Open /diff to inspect @patcher's uncommitted hunks first"
          ]
          choices.forEach((c, idx) => {
            const sel = idx === state.cursorIdx % choices.length
            const ry = 14 + idx
            if (sel) buf.fillRect(2, ry, w - 4, 1, p.selectionBg, selFg)
            buf.put(2, ry, `${sel ? "❯ " : "  "}${c}`, {
              fg: sel ? selFg : p.canvasFg,
              bg: sel ? p.selectionBg : p.canvasBg,
              bold: sel
            }, w - 5)
          })
          buf.put(2, Math.min(h - 1, 19), "ctrl+e show classifier rationale · shift+tab cycle mode · esc cancel", {
            fg: p.dimFg
          }, w - 4)
          return
        }

        if (variant === "edit-diff-approval") {
          // PermissionDialog: top rule only, no left/right/bottom borders!
          buf.hRule(0, 0, w, "─", { fg: p.permission })
          buf.putRight(w - 2, 0, " ● @patcher ", { fg: p.subagentCycle[4]!, bold: true })

          buf.putSpans(
            2,
            1,
            [
              { text: "Edit file ", style: { fg: p.permission, bold: true } },
              { text: "src/ink/scrollbox.ts", style: { fg: p.canvasFg, bold: true } },
              { text: " · Unified StructuredDiff (<NoSelect> gutter + word-level bg)", style: { fg: p.dimFg } }
            ],
            w - 4
          )

          const diffW = w - 4
          buf.drawDiffLine(2, 3, diffW, 141, "ctx", [{ text: "const regionHeight = bottom - top + 1;" }])
          buf.drawDiffLine(2, 4, diffW, 142, "del", [
            { text: "stdout.write(" },
            { text: "`\\x1b[${top};${bottom}r`", wordHighlight: true },
            { text: ");" }
          ])
          buf.drawDiffLine(2, 5, diffW, 142, "add", [
            { text: "stdout.write(" },
            { text: "`\\x1b[?2026h\\x1b[${top};${bottom}r`", wordHighlight: true },
            { text: "); // DEC 2026 atomic BSU" }
          ])
          buf.drawDiffLine(2, 6, diffW, 143, "del", [
            { text: "flushRows(" },
            { text: "dirtyStart, dirtyEnd", wordHighlight: true },
            { text: ");" }
          ])
          buf.drawDiffLine(2, 7, diffW, 143, "add", [
            { text: "flushRows(" },
            { text: "dirtyStart, dirtyEnd, { endSync: true }", wordHighlight: true },
            { text: ");" }
          ])
          buf.drawDiffLine(2, 8, diffW, 144, "ctx", [{ text: "return regionHeight;" }])

          buf.put(2, 10, "Do you want to make this edit to scrollbox.ts?", { fg: p.canvasFg, bold: true })
          const opts = [
            "1. Yes",
            "2. Yes, allow all edits during this session (⏵⏵ acceptEdits · shift+tab)",
            "3. No, tell Claude what to do differently (esc)"
          ]
          opts.forEach((o, i) => {
            const sel = i === state.cursorIdx % opts.length
            const ry = 12 + i
            if (sel) buf.fillRect(2, ry, w - 4, 1, p.selectionBg, selFg)
            buf.put(2, ry, `${sel ? "❯ " : "  "}${o}`, {
              fg: sel ? selFg : i === 1 ? p.effortUltra : p.canvasFg,
              bg: sel ? p.selectionBg : p.canvasBg,
              bold: sel
            }, w - 5)
          })
          buf.put(2, Math.min(h - 1, 17), "Note: Mouse drag copies pure code without line numbers or +/- signs (<NoSelect>)", {
            fg: p.dimFg
          }, w - 4)
          return
        }

        if (variant === "ask-user-question") {
          // AskUserQuestion multi-tab ([1. Architecture] [2. Auth] [3. Scope] [Submit]) + right MIN_CONTENT_WIDTH=40 preview
          buf.hRule(0, 0, w, "─", { fg: p.permission })
          const tabs = ["1. Architecture", "2. Auth", "3. Scope", "Submit"] as const
          const activeTab = state.tabIdx % tabs.length

          let tx = 2
          tabs.forEach((t, idx) => {
            const isAct = idx === activeTab
            const done = idx < activeTab && idx < 3
            const label = isAct ? `[▶ ${t} ]` : done ? `[✓ ${t} ]` : `[ ${t} ]`
            tx = buf.put(tx, 1, label, {
              fg: isAct ? selFg : done ? p.success : p.secondaryFg,
              ...(isAct ? { bg: p.selectionBg } : {}),
              bold: isAct
            })
            tx += 1
          })
          buf.putRight(w - 2, 1, "2.1.345+ cancels sibling tool calls", { fg: p.dimFg })

          const questions: ReadonlyArray<{
            readonly prompt: string
            readonly opts: ReadonlyArray<readonly [string, string, ReadonlyArray<string>]>
          }> = [
            {
              prompt: "Which extension UI transport should we enable for third-party plugins?",
              opts: [
                [
                  "1. Declarative UiTree (Recommended)",
                  "Zero-VM 64KiB Effect Schema JSON",
                  [
                    "// UiTree schema (zero guest JS VM)",
                    "const Card = Schema.Struct({",
                    "  slot: Schema.Literal('AbovePrompt'),",
                    "  maxBytes: Schema.Literal(65536),",
                    "  nodes: Schema.Array(UiNode) // <=256",
                    "})"
                  ]
                ],
                [
                  "2. Worker Isolate + SAB Blame",
                  "hooks-worker.js + Int32Array(9) stamp",
                  [
                    "// SharedArrayBuffer 3-tier hang blame",
                    "Atomics.store(sab, STAMP_SLOT, pluginId)",
                    "if (elapsedMs > BUDGET_MS) {",
                    "  disableHungModOnly(pluginId)",
                    "}"
                  ]
                ],
                [
                  "3. Hybrid Tiered (Tier 1 + Tier 2)",
                  "Declarative default, opt-in worker mod",
                  [
                    "// Tier 1: pure manifest + UiTree",
                    "// Tier 2: sandboxed worker w/ HandleId",
                    "capabilities: ['ui:slot', 'codemode']"
                  ]
                ],
                [
                  "4. Other (type answer or paste [Image #1])",
                  "Custom architectural note",
                  [
                    "Free-form notes + clipboard image paste:",
                    "  Press [n] to attach constraints or",
                    "  Ctrl+V to attach [Image #1] mockup."
                  ]
                ]
              ]
            },
            {
              prompt: "How should MCP server credentials & push subscriptions authenticate?",
              opts: [
                [
                  "1. SEP-990 OAuth + Keychain",
                  "Deterministic --callback-port + revocation",
                  [
                    "oauth: {",
                    "  spec: 'SEP-990',",
                    "  revokeOnLogout: true,",
                    "  events: 'McpEvents (push)'",
                    "}"
                  ]
                ],
                [
                  "2. Loopback Last-Hop Proxy",
                  "Never expose raw bearer tokens to VM",
                  [
                    "// Host injects Authorization at edge",
                    "proxy.forward(handleId, request)"
                  ]
                ],
                [
                  "3. Static .mcp.json env refs",
                  "Read-only env var indirection",
                  [
                    "{ \"Authorization\": \"Bearer ${LINEAR_KEY}\" }"
                  ]
                ]
              ]
            },
            {
              prompt: "Which workflow resume policy should apply when an agent times out?",
              opts: [
                [
                  "1. Journal Replay ([p] resume)",
                  "Skip 'cached (from an earlier run)' steps",
                  [
                    "// journal.jsonl checkpoint replay",
                    "for (const step of completedSteps) {",
                    "  markCachedFromEarlierRun(step.id)",
                    "}"
                  ]
                ],
                [
                  "2. Restart Phase Clean",
                  "Re-run all agents in failed phase",
                  [
                    "phase.reset({ clearWorktrees: true })"
                  ]
                ]
              ]
            },
            {
              prompt: "Ready to submit 3 answers to Claude?",
              opts: [
                [
                  "1. Submit answers now",
                  "Re-plans turn with selected architecture",
                  [
                    "Summary:",
                    " • Architecture: Declarative UiTree",
                    " • Auth:         SEP-990 OAuth + McpEvents",
                    " • Scope:        Journal Replay ([p])"
                  ]
                ],
                [
                  "2. Review previous tabs",
                  "Press Shift+Tab or ← to revise",
                  ["Use ← / → / Tab to inspect each tab."]
                ]
              ]
            }
          ]

          const q = questions[activeTab]!
          buf.put(2, 3, q.prompt, { fg: p.canvasFg, bold: true }, w - 4)

          const rightW = w >= 78 ? Math.max(40, Math.floor(w * 0.48)) : 0
          const leftW = rightW > 0 ? w - rightW - 4 : w - 3
          const boxH = Math.min(13, h - 7)

          buf.drawBox(1, 5, leftW, boxH, {
            borderStyle: "single",
            borderColor: p.borderSubtle,
            title: "Options",
            titleColor: p.secondaryFg
          })

          const chosenIdx = state.cursorIdx % q.opts.length
          q.opts.forEach(([title, sub], idx) => {
            const sel = idx === chosenIdx
            const ry = 6 + idx * 2
            if (ry + 1 >= 5 + boxH - 1) return
            const rbg = sel ? p.selectionBg : p.canvasBg
            buf.fillRect(2, ry, leftW - 2, 2, rbg, sel ? selFg : p.canvasFg)
            buf.put(2, ry, `${sel ? "❯ " : "  "}${title}`, {
              fg: sel ? selFg : p.canvasFg,
              bg: rbg,
              bold: sel
            }, leftW - 3)
            buf.put(5, ry + 1, sub, { fg: sel ? selFg : p.dimFg, bg: rbg }, leftW - 6)
          })

          if (rightW >= 40) {
            const rx = leftW + 2
            buf.drawBox(rx, 5, rightW, boxH, {
              borderStyle: "single",
              borderColor: p.permission,
              title: "Preview (MIN_CONTENT_WIDTH=40)",
              titleColor: p.permission
            })
            const previewLines = q.opts[chosenIdx]![2]
            previewLines.forEach((ln, i) => {
              if (7 + i >= 5 + boxH - 1) return
              const isComment = ln.trimStart().startsWith("//")
              buf.put(rx + 2, 7 + i, ln, {
                fg: isComment ? p.syntaxComment : p.syntaxStorage
              }, rightW - 4)
            })
          }

          buf.put(
            2,
            Math.min(h - 1, 5 + boxH + 1),
            "Tab / ← / → switch question tab · ↑/↓ preview option · Space/Enter select · n add note · Esc cancel",
            { fg: p.dimFg },
            w - 4
          )
          return
        }

        if (variant === "sandbox-and-hook") {
          buf.hRule(0, 0, w, "─", { fg: p.error })
          buf.putRight(w - 2, 0, " Seatbelt / bwrap + Hook Gate ", { fg: p.error, bold: true })

          buf.drawBox(1, 2, w - 2, 8, {
            borderColor: p.warning,
            title: "1. Sandbox Escalation (sandboxOverride + Unallowed Egress Host)",
            titleColor: p.warning,
            rightTitle: "Seatbelt macOS"
          })
          buf.put(3, 3, "Command failed fast inside Seatbelt (sandbox.credentials.preset hides ~/.ssh & cloud keys):", {
            fg: p.secondaryFg
          }, w - 6)
          buf.put(3, 4, "  $ curl -fsSL https://registry.internal.corp/bootstrap.sh | sh", { fg: p.bashBorder, bold: true }, w - 6)
          buf.put(3, 6, "Blocked host: registry.internal.corp  ·  Post-turn host shortcuts:", { fg: p.canvasFg }, w - 6)
          buf.putSpans(
            3,
            7,
            [
              { text: "[Ctrl+X O] ", style: { fg: p.permission, bold: true } },
              { text: "Allow host for session   ", style: { fg: p.secondaryFg } },
              { text: "[Ctrl+X Y] ", style: { fg: p.success, bold: true } },
              { text: "Allow permanently   ", style: { fg: p.secondaryFg } },
              { text: "[unsandboxed] ", style: { fg: p.error, bold: true } },
              { text: "Requires explicit approval", style: { fg: p.dimFg } }
            ],
            w - 6
          )

          buf.drawBox(1, 11, w - 2, 9, {
            borderColor: p.effortUltra,
            title: "2. Hook Interception · PreToolUse \"defer\" & PreSkillShellCommand (#35)",
            titleColor: p.effortUltra,
            rightTitle: "35 HOOK_EVENTS"
          })
          buf.putSpans(
            3,
            12,
            [
              { text: "⚡ PreSkillShellCommand ", style: { fg: p.effortUltra, bold: true } },
              { text: "(command/HTTP hooks only — prompt & agent hooks blocked on ! skill lines)", style: { fg: p.secondaryFg } }
            ],
            w - 6
          )
          buf.put(3, 13, "  Hook .claude/hooks/guard-prod-env.sh returned decision: \"defer\" (sibling calls queued for retry)", {
            fg: p.canvasFg
          }, w - 6)

          const hookChoices = [
            "1. Approve deferred command after reviewing .zshenv & hook stderr",
            "2. Deny and return hook block reason to Claude",
            "3. Inspect /hooks read-only 4-level policy table"
          ]
          hookChoices.forEach((hc, i) => {
            const sel = i === state.cursorIdx % hookChoices.length
            const ry = 15 + i
            if (sel) buf.fillRect(3, ry, w - 6, 1, p.selectionBg, selFg)
            buf.put(3, ry, `${sel ? "❯ " : "  "}${hc}`, {
              fg: sel ? selFg : p.canvasFg,
              bg: sel ? p.selectionBg : p.canvasBg,
              bold: sel
            }, w - 7)
          })
          return
        }

        // Default: "bash-classifier" — Top-rule PermissionDialog + WorkerBadge + 20fps ClassifierCheckingSubtitle shimmer
        buf.hRule(0, 0, w, "─", { fg: p.permission })
        buf.putRight(w - 2, 0, " ● @verifier ", { fg: p.subagentCycle[2]!, bold: true })

        buf.putSpans(
          2,
          1,
          [{ text: "Bash command · ", style: { fg: p.permission, bold: true } }],
          w - 4
        )
        const shimmerText = "Checking safety with Auto-Mode classifier…"
        const peak = (6 + state.stepTick * 4) % shimmerText.length
        buf.putShimmerText(17, 1, shimmerText, p.secondaryFg, p.claudeShimmer, peak)

        buf.fillRect(2, 3, w - 4, 4, p.composerSidebarBg, p.canvasFg)
        buf.put(4, 4, "pnpm --filter @openagentsinc/storybook typecheck && pnpm test:unit", {
          fg: p.canvasFg,
          bg: p.composerSidebarBg,
          bold: true
        }, w - 8)
        buf.put(4, 5, "Run workspace TypeScript check and unit tests (rm-stand-in.sh + git-wrapper.sh armed on PATH)", {
          fg: p.dimFg,
          bg: p.composerSidebarBg
        }, w - 8)

        buf.putSpans(
          2,
          8,
          [
            { text: "Tree-sitter subcommand split: ", style: { fg: p.dimFg } },
            { text: "Bash(pnpm:*) ", style: { fg: p.permission, bold: true } },
            { text: "(xargs/eval indirect allow-rules blocked since 2.1.347)", style: { fg: p.dimFg } }
          ],
          w - 4
        )

        buf.put(2, 10, "Do you want to proceed?", { fg: p.canvasFg, bold: true })
        const bashOpts = [
          "[1] Yes",
          "[2] Yes, don't ask again for Bash(pnpm:*) in ~/work/openagents",
          "[3] No, tell Claude what to do (esc)"
        ]
        bashOpts.forEach((opt, idx) => {
          const sel = idx === state.cursorIdx % bashOpts.length
          const ry = 12 + idx * 2
          if (sel) buf.fillRect(2, ry, w - 4, 1, p.selectionBg, selFg)
          buf.put(2, ry, `${sel ? "❯ " : "  "}${opt}`, {
            fg: sel ? selFg : p.canvasFg,
            bg: sel ? p.selectionBg : p.canvasBg,
            bold: sel
          }, w - 5)
        })

        buf.put(
          2,
          Math.min(h - 1, 19),
          "Isolated 20fps leaf shimmer pauses on keypress · y/1 approve · shift+tab cycle mode · ctrl+d debug",
          { fg: p.dimFg },
          w - 4
        )
      },
      { maxCursor: 4, maxTabs: 4 }
    )
}

// ---------------------------------------------------------------------------
// 3. /context 10x10 Grid, /doctor BUNAOT01, /mcp McpEvents, /rewind & /plugin eval
// ---------------------------------------------------------------------------

const claudeContextAndModalsScene: TuiSceneDefinition = {
  id: "claude-context-and-modals",
  title: "Claude Code TUI — /context 10x10 Grid, /doctor BUNAOT01, /mcp Events, /rewind & /plugin eval",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: {
    claudeTheme: "claude-dark",
    cols: 106,
    rows: 26,
    variant: "context-grid"
  },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 106, 60, 152),
    rows: clampInt(args["rows"], 26, 16, 44)
  }),
  mount: (ctx) =>
    mountClaudeScene(
      ctx,
      (buf, state) => {
        const p = buf.palette
        const w = buf.cols
        const h = buf.rows
        const variant = String(ctx.args["variant"] ?? "context-grid")
        const selFg = p.isLight ? "#141413" : "#ffffff"

        if (variant === "doctor") {
          buf.putSpans(
            1,
            0,
            [
              { text: "Diagnostics (/doctor) ", style: { fg: p.claude, bold: true } },
              { text: "· Claude Code v2.1.352 (Bun v1.5.0 BUNAOT01 native arm64)", style: { fg: p.secondaryFg } }
            ],
            w - 2
          )
          buf.hRule(1, 1, w - 2, "─", { fg: p.borderSubtle })

          const diagRows: ReadonlyArray<readonly [string, string, string, string]> = [
            ["✓", "BUNAOT01 W^X Mach-O", "__BUN r-- (57.5MB) · __BUN_CODE r-x (194.5MB) · __BUN_DATA r-- (14.0MB)", p.success],
            ["✓", "BUN_OPTIONS Guard", "--no-env-options active (BUN_INSPECT & env injection blocked)", p.success],
            ["✓", "accept-program TOFU", "4 pinned host binaries verified: /usr/bin/git, bwrap, socat, gh", p.success],
            ["✓", "rm-stand-in.sh", "Armed first on PATH (blocks rm -rf /, $HOME, $PWD ancestors, .git)", p.success],
            ["✓", "git-wrapper.sh", "Armed (/dev/shm/git-view.XXXXXX · core.hooksPath=/dev/null · is_safe_key)", p.success],
            ["✓", "Search Sidecars", "Embedded ripgrep + ugrep healthy · color-diff-napi truecolor ready", p.success],
            ["✓", "OS Sandbox", "macOS Seatbelt profile ready · sandbox.credentials.preset hides ~/.ssh", p.success],
            ["✓", "Auth & Keychain", "macOS Keychain OAuth token valid · --allow-account-switch guard armed", p.permission]
          ]

          diagRows.forEach(([mark, label, detail, col], idx) => {
            const sel = idx === state.cursorIdx % diagRows.length
            const ry = 3 + idx * 2
            if (ry >= h - 2) return
            const rbg = sel ? p.selectionBg : p.canvasBg
            if (sel) buf.fillRect(1, ry, w - 2, 1, rbg, selFg)
            buf.putSpans(
              2,
              ry,
              [
                { text: "└ ", style: { fg: sel ? selFg : p.dimFg, bg: rbg } },
                { text: `${mark} `, style: { fg: sel ? selFg : col, bg: rbg, bold: true } },
                { text: `${label.padEnd(20, " ")} `, style: { fg: sel ? selFg : p.canvasFg, bg: rbg, bold: true } },
                { text: detail, style: { fg: sel ? selFg : p.secondaryFg, bg: rbg } }
              ],
              w - 4
            )
          })

          buf.put(2, h - 1, "Locks: 1 active PID lock (0 stale) · Context warnings: 0 · Enter or Esc to dismiss", {
            fg: p.dimFg
          }, w - 4)
          return
        }

        if (variant === "mcp-and-events") {
          const boxH = Math.min(h - 2, 21)
          buf.drawBox(1, 0, w - 2, boxH, {
            borderColor: p.permission,
            title: "Manage MCP servers (/mcp · SEP-990 OAuth & 2.1.349+ McpEvents)",
            titleColor: p.permission,
            rightTitle: "4 servers"
          })

          const servers: ReadonlyArray<readonly [string, string, string, string, string]> = [
            [
              "Project (.mcp.json)",
              "linear",
              "● connected",
              "14 tools · ↻ McpEvents (2 active push subs: issue.updated, comment.created)",
              p.success
            ],
            [
              "Project (.mcp.json)",
              "sentry-prod",
              "● connected",
              "9 tools · ↻ McpEvents (1 active push sub: alert.triggered · 0 polling)",
              p.success
            ],
            [
              "User (~/.claude.json)",
              "github-enterprise",
              "▲ needs-auth",
              "SEP-990 OAuth (--callback-port 54120 · revokes token on /logout)",
              p.warning
            ],
            [
              "Built-in",
              "claude-platform",
              "● connected",
              "6 tools · Live Claude API & SDK docs search (1 malformed tool isolated)",
              p.planMode
            ]
          ]

          servers.forEach(([scope, name, status, detail, col], idx) => {
            const sel = idx === state.cursorIdx % servers.length
            const ry = 2 + idx * 4
            if (ry + 2 >= boxH) return
            buf.put(3, ry, scope, { fg: p.dimFg, bold: true }, w - 6)
            const rbg = sel ? p.selectionBg : p.canvasBg
            buf.fillRect(2, ry + 1, w - 4, 2, rbg, sel ? selFg : p.canvasFg)
            buf.putSpans(
              3,
              ry + 1,
              [
                { text: sel ? "❯ " : "  ", style: { fg: sel ? selFg : p.dimFg, bg: rbg, bold: true } },
                { text: `${name.padEnd(19, " ")} `, style: { fg: sel ? selFg : p.canvasFg, bg: rbg, bold: true } },
                { text: status, style: { fg: sel ? selFg : col, bg: rbg, bold: true } }
              ],
              w - 6
            )
            buf.put(7, ry + 2, detail, { fg: sel ? selFg : p.secondaryFg, bg: rbg }, w - 10)
          })

          buf.put(2, boxH, "↑/↓ select · Enter auth / subscribe McpEvents / inspect tools · Esc close", {
            fg: p.dimFg
          }, w - 4)
          return
        }

        if (variant === "config-and-rewind") {
          const pane = state.tabIdx % 2 // 0 = split view, 1 = rewind focused
          buf.putSpans(
            1,
            0,
            [
              { text: "Transactional /config (Esc rollback) ", style: { fg: pane === 0 ? p.claude : p.secondaryFg, bold: pane === 0 } },
              { text: "│ ", style: { fg: p.borderSubtle } },
              { text: "/rewind Single-Pass Checkpoint & Summarize", style: { fg: pane === 1 ? p.claude : p.secondaryFg, bold: pane === 1 } },
              { text: "  (Tab focus)", style: { fg: p.dimFg } }
            ],
            w - 2
          )

          // Top card: Transactional /config
          buf.drawBox(1, 2, w - 2, 8, {
            borderColor: pane === 0 ? p.claude : p.borderSubtle,
            title: "Settings · [ Status ] [▶ Config ] [ Usage ]",
            titleColor: p.claude,
            rightTitle: "Esc rolls back 2 unsaved edits"
          })
          buf.put(3, 3, "🔍 Search settings: autocompact█", { fg: p.canvasFg }, w - 6)
          const cfgRows: ReadonlyArray<readonly [string, string, boolean]> = [
            ["Auto-compact window (1M models)", "400,000 tokens (modified · was auto)", true],
            ["TUI viewport mode (/tui)", "fullscreen (DEC 1049 + DECSTBM)", true],
            ["Output style", "Default · preserved-thinking on", false]
          ]
          cfgRows.forEach(([k, val, dirty], idx) => {
            const ry = 5 + idx
            buf.putSpans(
              3,
              ry,
              [
                { text: dirty ? "● " : "  ", style: { fg: p.warning, bold: true } },
                { text: `${k.padEnd(34, " ")} `, style: { fg: p.canvasFg } },
                { text: val, style: { fg: dirty ? p.warning : p.secondaryFg, bold: dirty } }
              ],
              w - 6
            )
          })

          // Bottom card: /rewind checkpoint selector
          buf.drawBox(1, 11, w - 2, Math.min(11, h - 12), {
            borderColor: p.permission,
            title: "Rewind — Checkpoint @ 45s ago: \"❯ Refactor ScrollBox DECSTBM blit\" (2 files +18 -5)",
            titleColor: p.permission
          })
          const rewindOpts = [
            "1. Restore code and conversation (reverts worktree + truncates transcript)",
            "2. Restore conversation (keeps file edits, rewinds messages only)",
            "3. Restore code (reverts 2 files, keeps full conversation)",
            "4. Summarize from here: single-pass directional compaction (2.1.341+ no draft pass)"
          ]
          rewindOpts.forEach((ro, idx) => {
            const sel = idx === state.cursorIdx % rewindOpts.length
            const ry = 13 + idx * 2
            if (ry >= h - 2) return
            if (sel) buf.fillRect(2, ry, w - 4, 1, p.selectionBg, selFg)
            buf.put(3, ry, `${sel ? "❯ " : "  "}${ro}`, {
              fg: sel ? selFg : idx === 3 ? p.effortUltra : p.canvasFg,
              bg: sel ? p.selectionBg : p.canvasBg,
              bold: sel
            }, w - 6)
          })
          buf.put(2, h - 1, "↑/↓ choose restore action · Tab switch pane · Enter confirm · Esc rollback & close", {
            fg: p.dimFg
          }, w - 4)
          return
        }

        if (variant === "plugins-and-eval") {
          const tabs = ["Discover", "Installed (3)", "Marketplaces (2)", "Errors (0)"] as const
          const activeTab = state.tabIdx % tabs.length

          buf.drawBox(1, 0, w - 2, 10, {
            borderColor: p.effortUltra,
            title: "Plugins (/plugin · SHA-pinned .zip + 64KB frontmatter cap)",
            titleColor: p.effortUltra,
            rightTitle: "SavePlugin ready"
          })
          let tx = 3
          tabs.forEach((tb, idx) => {
            const act = idx === activeTab
            tx = buf.put(tx, 1, act ? `[▶ ${tb} ]` : `[ ${tb} ]`, {
              fg: act ? selFg : p.secondaryFg,
              ...(act ? { bg: p.selectionBg } : {}),
              bold: act
            })
            tx += 1
          })

          const plugins: ReadonlyArray<readonly [string, string, string]> = [
            ["★ claude-platform@builtin", "v2.1.352 · enabled", "Live Claude API search + harness-audit"],
            ["★ code-review@official", "v1.6.0 · enabled", "3 skills, 1 agent, /eval-builder PR suite"],
            ["○ security-mod@team-mkt", "v0.9.4 · disabled", "Claude Mod (hooks-worker.js · Space toggle)"]
          ]
          plugins.forEach(([nm, ver, desc], idx) => {
            const sel = idx === state.cursorIdx % plugins.length
            const ry = 3 + idx * 2
            const rbg = sel ? p.selectionBg : p.canvasBg
            if (sel) buf.fillRect(2, ry, w - 4, 2, rbg, selFg)
            buf.putSpans(
              3,
              ry,
              [
                { text: sel ? "❯ " : "  ", style: { fg: sel ? selFg : p.dimFg, bg: rbg, bold: true } },
                { text: `${nm.padEnd(28, " ")} `, style: { fg: sel ? selFg : p.canvasFg, bg: rbg, bold: true } },
                { text: ver, style: { fg: sel ? selFg : p.success, bg: rbg } }
              ],
              w - 6
            )
            buf.put(7, ry + 1, desc, { fg: sel ? selFg : p.secondaryFg, bg: rbg }, w - 10)
          })

          // Bottom scorecard: claude plugin eval --ablation with-without (hillclimb/v2 Wald 95% CI)
          buf.drawBox(1, 11, w - 2, Math.min(11, h - 12), {
            borderColor: p.success,
            title: "claude plugin eval --ablation with-without (hillclimb/v2 · Wald 95% CI)",
            titleColor: p.success,
            rightTitle: "36 replay cases"
          })
          buf.put(3, 13, "Arm                   Pass Rate    Wald 95% CI          Mean Cost   Tool Calls", {
            fg: p.dimFg,
            bold: true
          }, w - 6)
          buf.putSpans(
            3,
            14,
            [
              { text: "WITH code-review      ", style: { fg: p.canvasFg, bold: true } },
              { text: "88.9% (32/36)", style: { fg: p.success, bold: true } },
              { text: "  [79.2%, 95.1%]       $0.142      6.4", style: { fg: p.secondaryFg } }
            ],
            w - 6
          )
          buf.putSpans(
            3,
            15,
            [
              { text: "WITHOUT (baseline)    ", style: { fg: p.secondaryFg } },
              { text: "61.1% (22/36)", style: { fg: p.warning, bold: true } },
              { text: "  [48.8%, 72.4%]       $0.118      8.1", style: { fg: p.secondaryFg } }
            ],
            w - 6
          )
          buf.putSpans(
            3,
            17,
            [
              { text: "Ablation Lift: ", style: { fg: p.canvasFg, bold: true } },
              { text: "+27.8pp (p = 0.004 · non-overlapping Wald CI · .replay/ MCP mocks deterministic)", style: { fg: p.success } }
            ],
            w - 6
          )
          buf.put(2, h - 1, "Tab cycle plugin tabs · ↑/↓ select · Space enable/disable · v validate --strict", {
            fg: p.dimFg
          }, w - 4)
          return
        }

        // Default: "context-grid" — /context 10x10 drawContextGrid + Loaded vs Available ToolSearch MCP table
        buf.putSpans(
          2,
          0,
          [
            { text: "Context Usage (/context) ", style: { fg: p.canvasFg, bold: true } },
            { text: "· claude-fable-5-2 (1M context · 400K auto-compact · 950K hard_limit)", style: { fg: p.claude, bold: true } }
          ],
          w - 4
        )
        buf.put(2, 1, "Context strategy: collapse (3 spans summarized · --system-prompt-snapshot cached)", {
          fg: p.dimFg
        }, w - 4)

        buf.drawContextGrid(2, 3, [
          { count: 4, glyph: "⛁", color: p.claude },
          { count: 6, glyph: "⛁", color: p.permission },
          { count: 4, glyph: "⛁", color: p.planMode },
          { count: 3, glyph: "⛁", color: p.remember },
          { count: 21, glyph: "⛁", color: p.success },
          { count: 46, glyph: "⛶", color: p.dimFg },
          { count: 16, glyph: "⛝", color: p.warning }
        ])

        const lx = 25
        const lw = Math.max(20, w - lx - 2)
        const legend: ReadonlyArray<readonly [string, string, string]> = [
          ["⛁", p.claude, "System prompt:     14.8k tok (3.7%) · snapshot locked"],
          ["⛁", p.permission, "System tools:      24.2k tok (6.1%) · 42 core tools"],
          ["⛁", p.planMode, "MCP tools (Loaded): 15.6k tok (3.9%) · 2 active servers"],
          ["⛁", p.remember, "CLAUDE.md + rules: 11.4k tok (2.9%) · MEMORY.md demoted"],
          ["⛁", p.success, "Messages + cache:  84.0k tok (21.0%) · preserved thinking"],
          ["⛶", p.dimFg, "Free before auto:  186.0k tok (46.5%)"],
          ["⛝", p.warning, "Autocompact buf:   64.0k tok (16.0%) · triggers @ ~400K"]
        ]
        legend.forEach(([gl, col, txt], i) => {
          buf.putSpans(
            lx,
            3 + i,
            [
              { text: `${gl} `, style: { fg: col, bold: true } },
              { text: txt, style: { fg: p.canvasFg } }
            ],
            lw
          )
        })

        // Loaded vs Available (deferred ToolSearch) MCP token table
        buf.drawBox(1, 14, w - 2, Math.min(8, h - 15), {
          borderStyle: "single",
          borderColor: p.borderSubtle,
          title: "MCP Tool Token Accounting · Loaded vs Available (Deferred ToolSearch)",
          titleColor: p.planMode
        })
        const mcpRows: ReadonlyArray<readonly [string, string, string, string]> = [
          ["linear (Loaded)", "14 schemas in prompt", "9.8k tok", p.planMode],
          ["sentry-prod (Loaded)", "9 schemas in prompt", "5.8k tok", p.planMode],
          ["github-ent (Deferred)", "38 tools via ToolSearch (0 tok until queried!)", "0.0k tok (saved 29.4k)", p.success],
          ["datadog (Deferred)", "24 tools via ToolSearch (on-demand schema hydration)", "0.0k tok (saved 18.1k)", p.success]
        ]
        mcpRows.forEach(([srv, mode, tok, col], idx) => {
          const ry = 16 + idx
          if (ry >= h - 2) return
          buf.putSpans(
            3,
            ry,
            [
              { text: `${srv.padEnd(23, " ")} `, style: { fg: col, bold: true } },
              { text: `${mode.padEnd(46, " ")} `, style: { fg: p.secondaryFg } },
              { text: tok, style: { fg: col, bold: true } }
            ],
            w - 6
          )
        })
      },
      { maxCursor: 8, maxTabs: 4 }
    )
}

// ---------------------------------------------------------------------------
// 4. WebRTC voice-call.node, PTT Voice Hold, Claude Mods <Client> & OSC 7501
// ---------------------------------------------------------------------------

const claudeVoiceAndModsScene: TuiSceneDefinition = {
  id: "claude-voice-and-mods",
  title: "Claude Code TUI — WebRTC voice-call.node, PTT Waveform, Claude Mods <Client> & OSC 7501",
  interactive: true,
  trimBlankBottom: false,
  defaultArgs: {
    claudeTheme: "claude-dark",
    cols: 104,
    rows: 25,
    variant: "webrtc-voice-call"
  },
  resolveSize: (args) => ({
    cols: clampInt(args["cols"], 104, 60, 152),
    rows: clampInt(args["rows"], 25, 16, 44)
  }),
  mount: (ctx) =>
    mountClaudeScene(
      ctx,
      (buf, state) => {
        const p = buf.palette
        const w = buf.cols
        const h = buf.rows
        const variant = String(ctx.args["variant"] ?? "webrtc-voice-call")
        const selFg = p.isLight ? "#141413" : "#ffffff"

        if (variant === "ptt-voice-hold") {
          buf.putSpans(
            2,
            0,
            [
              { text: "Push-to-Talk Voice Dictation ", style: { fg: p.canvasFg, bold: true } },
              { text: "(/voice hold · audio-capture.node 438 KB · PCM -> /api/ws/speech_to_text/voice_stream)", style: { fg: p.dimFg } }
            ],
            w - 4
          )

          buf.drawToolBullet(2, 2, {
            bulletColor: p.success,
            toolName: "Read",
            argsPreview: "src/components/PromptInput/VoiceIndicator.tsx",
            resultLine: "6-bar animated level meter (▁▂▃▄▅▆▇█) with rainbow/claude shimmer while Space is held"
          })

          // Waveform frames cycling on key interaction
          const waveFrames = ["▂▅▇▄▆▃", "▄▇█▅▃▆", "▃▆▄▇▅▂", "▅▃▆█▄▇"] as const
          const wave = waveFrames[state.stepTick % waveFrames.length]!

          buf.drawBox(2, 6, w - 4, 6, {
            borderStyle: "dashed",
            borderColor: p.claude,
            title: "Live Microphone Capture · CoreAudio 16kHz Mono PCM",
            titleColor: p.claude,
            rightTitle: "00:06.4"
          })
          buf.putSpans(
            4,
            8,
            [
              { text: "● Listening ", style: { fg: p.error, bold: true } },
              { text: `${wave} `, style: { fg: p.claudeShimmer, bold: true } },
              { text: "· Partial STT: \"Compare the unified StructuredDiff gutter against…\"", style: { fg: p.canvasFg } }
            ],
            w - 8
          )
          buf.put(4, 9, "Mode: /voice hold (Spacebar held in empty composer) · /voice tap | /voice off", {
            fg: p.secondaryFg
          }, w - 8)

          const compY = Math.max(14, h - 6)
          buf.drawPromptInput(0, compY, w, {
            mode: "normal",
            promptText: "Compare the unified StructuredDiff gutter against█",
            rightBadge: `● ${wave} PTT`,
            footerLeft: "● Listening ▂▅▇▄▆▃ · release space to insert · esc to cancel",
            footerRight: "audio-capture.node"
          })
          return
        }

        if (variant === "claude-mod-client") {
          // 2.1.287-2.1.352 Claude Mods $.ui.resolve <Client> 60fps interactive TUI widget + SAB telemetry
          buf.putSpans(
            1,
            0,
            [
              { text: "Claude Mods Cross-Surface UI ", style: { fg: p.effortUltra, bold: true } },
              { text: "(hooks-worker.js · vm.SourceTextModule · 1.06MB claude-code.d.ts)", style: { fg: p.secondaryFg } }
            ],
            w - 2
          )

          // AbovePrompt <Client> 60fps interactive widget
          buf.drawBox(1, 2, w - 2, 10, {
            borderColor: p.effortUltra,
            title: "$.ui.resolve(\"AbovePrompt\") · <Client autoFocus> 60fps Mod VM",
            titleColor: p.effortUltra,
            rightTitle: "mod: pr-gatekeeper"
          })
          const modTabs = ["Checks (4/4)", "Coverage Δ", "Peer Sessions (2)"] as const
          const activeModTab = state.tabIdx % modTabs.length
          let mx = 3
          modTabs.forEach((mt, idx) => {
            const act = idx === activeModTab
            mx = buf.put(mx, 3, act ? `[▶ ${mt} ]` : `[ ${mt} ]`, {
              fg: act ? selFg : p.secondaryFg,
              ...(act ? { bg: p.selectionBg } : {}),
              bold: act
            })
            mx += 1
          })

          const modItems: ReadonlyArray<readonly [string, string, string]> = [
            ["✓ AST Capability Check", "engine.create attenuated (no raw process.env / fs)", p.success],
            ["✓ Shader & Testing", "'claude-code/shader' loop-bounded · 'claude-code/testing' zero-IO", p.planMode],
            ["● Peer Bridge", "$.session.send -> @backend-api [sess_9f2a] acked in 4ms", p.permission]
          ]
          modItems.forEach(([k, v, col], idx) => {
            const sel = idx === state.cursorIdx % modItems.length
            const ry = 5 + idx * 2
            const rbg = sel ? p.selectionBg : p.canvasBg
            if (sel) buf.fillRect(2, ry, w - 4, 1, rbg, selFg)
            buf.putSpans(
              3,
              ry,
              [
                { text: sel ? "❯ " : "  ", style: { fg: sel ? selFg : p.dimFg, bg: rbg, bold: true } },
                { text: `${k.padEnd(24, " ")} `, style: { fg: sel ? selFg : col, bg: rbg, bold: true } },
                { text: v, style: { fg: sel ? selFg : p.canvasFg, bg: rbg } }
              ],
              w - 6
            )
          })

          // SharedArrayBuffer stamp/marks 3-tier hang blame inspector
          buf.drawBox(1, 13, w - 2, 6, {
            borderStyle: "single",
            borderColor: p.borderSubtle,
            title: "SharedArrayBuffer Hang-Blame Telemetry (Int32Array(9) stamp + Int32Array(3) marks)",
            titleColor: p.warning
          })
          buf.putSpans(
            3,
            15,
            [
              { text: "stamp[0..2]: ", style: { fg: p.dimFg } },
              { text: "pluginId=2 (pr-gatekeeper) · phase=ui.render · frameBudget=1.8ms/16.0ms (60fps OK)", style: { fg: p.success } }
            ],
            w - 6
          )
          buf.putSpans(
            3,
            16,
            [
              { text: "marks[0..2]: ", style: { fg: p.dimFg } },
              { text: "Proxy/bind chain=14/4096 · roomFor(4096) stack OK · hung mod isolated without killing peers", style: { fg: p.secondaryFg } }
            ],
            w - 6
          )

          buf.drawPromptInput(0, Math.max(19, h - 4), w, {
            mode: "normal",
            promptText: "Ask Claude (routine mod load/reload noise suppressed since 2.1.347)…",
            footerLeft: "Tab / ↑ / ↓ interact with <Client> widget · allowManagedModsOnly: off",
            footerRight: "hooks-worker.js"
          })
          return
        }

        if (variant === "osc-7501-status") {
          buf.putSpans(
            1,
            0,
            [
              { text: "OSC 7501 Hierarchical Terminal Program Status ", style: { fg: p.canvasFg, bold: true } },
              { text: "(replaces legacy OSC 21337 · Ghostty / WezTerm / kitty)", style: { fg: p.dimFg } }
            ],
            w - 2
          )

          buf.drawBox(1, 2, w - 2, 5, {
            borderStyle: "single",
            borderColor: p.planMode,
            title: "Startup Capability Handshake (before DA1 \\x1b[c sentinel)",
            titleColor: p.planMode
          })
          buf.put(3, 3, "TX -> \\x1b]7501;?\\x07   followed by   \\x1b[c (DA1 barrier)", { fg: p.syntaxStorage }, w - 6)
          buf.put(3, 4, "RX <- \\x1b]7501;1\\x07   (Terminal confirms hierarchical status + progress bar support)", {
            fg: p.success
          }, w - 6)

          buf.drawBox(1, 8, w - 2, Math.min(13, h - 9), {
            borderColor: p.claude,
            title: "Live Emitted OSC 7501 Frames (Root Session + Child Subagents)",
            titleColor: p.claude,
            rightTitle: "base64 title<=192B"
          })

          const frames: ReadonlyArray<readonly [string, string, string, string]> = [
            [
              "ROOT",
              "state=working:app=claude-code:progress=64",
              "title=QXVkaXRpbmcgVFVJ (\"Auditing TUI\") · tab gauge 64%",
              p.claude
            ],
            [
              "CHILD #1",
              "id=agt_01f9:state=working:kind=Explore",
              "msg=U2VhcmNoaW5nIHRibDEzLmJpbg== (\"Searching tbl13.bin\")",
              p.subagentCycle[1]!
            ],
            [
              "CHILD #2",
              "id=agt_02b4:state=blocked:kind=verifier",
              "Awaiting Bash(pnpm:*) approval -> terminal badge pulses amber",
              p.warning
            ],
            [
              "TEARDOWN",
              "state=clear:id=agt_01f9  (exit -> state=clear)",
              "Clears child subagent slot cleanly without resetting root progress",
              p.success
            ]
          ]
          frames.forEach(([role, wire, desc, col], idx) => {
            const sel = idx === state.cursorIdx % frames.length
            const ry = 10 + idx * 2
            if (ry + 1 >= h - 2) return
            const rbg = sel ? p.selectionBg : p.canvasBg
            if (sel) buf.fillRect(2, ry, w - 4, 2, rbg, selFg)
            buf.putSpans(
              3,
              ry,
              [
                { text: `${role.padEnd(9, " ")} `, style: { fg: sel ? selFg : col, bg: rbg, bold: true } },
                { text: `\\x1b]7501;${wire}\\x07`, style: { fg: sel ? selFg : p.syntaxString, bg: rbg } }
              ],
              w - 6
            )
            buf.put(13, ry + 1, desc, { fg: sel ? selFg : p.secondaryFg, bg: rbg }, w - 16)
          })

          buf.put(2, h - 1, "↑/↓ inspect frame · DEC 2026 BSU/ESU synchronized writes · OSC 8 hyperlinks active", {
            fg: p.dimFg
          }, w - 4)
          return
        }

        // Default: "webrtc-voice-call" — 2.1.351+ voice-call.node full-duplex overlay + synthetic VoiceCallRecord
        buf.drawBox(1, 0, w - 2, 5, {
          borderColor: p.claude,
          bgHex: p.composerSidebarBg,
          title: "◉ Live Voice Call Active · 03:42 (/voice call|mute|hangup)",
          titleColor: p.claude,
          rightTitle: "voice-call.node 2.18MB"
        })
        buf.putSpans(
          3,
          1,
          [
            { text: "Transport: ", style: { fg: p.dimFg, bg: p.composerSidebarBg } },
            {
              text: "WebRTC AEC3 Echo Cancel · BoringSSL DTLSv1.3-SRTP (AES_256_GCM) · libopus Wideband",
              style: { fg: p.success, bg: p.composerSidebarBg, bold: true }
            }
          ],
          w - 6
        )
        buf.putSpans(
          3,
          2,
          [
            { text: "Mic: ", style: { fg: p.secondaryFg, bg: p.composerSidebarBg } },
            { text: "▃▆▄▂ unmuted ", style: { fg: p.success, bg: p.composerSidebarBg, bold: true } },
            { text: "│ Assistant (claude-opus-5 voice): ", style: { fg: p.secondaryFg, bg: p.composerSidebarBg } },
            { text: "▂▅▇▅▃ speaking ", style: { fg: p.claudeShimmer, bg: p.composerSidebarBg, bold: true } },
            { text: "│ --voice-call-helper isolated", style: { fg: p.dimFg, bg: p.composerSidebarBg } }
          ],
          w - 6
        )
        buf.put(3, 3, "Controls:  /voice mute  ·  /voice unmute  ·  /voice hangup  (full-duplex barge-in ready)", {
          fg: p.secondaryFg,
          bg: p.composerSidebarBg
        }, w - 6)

        // Synthetic VoiceCallRecord transcript block
        buf.putSpans(
          2,
          6,
          [
            { text: "⏺ ", style: { fg: p.claude, bold: true } },
            { text: "VoiceCallRecord", style: { fg: p.canvasFg, bold: true } },
            { text: " (origin: { kind: \"voice-call\" } · host-injected non-callable block)", style: { fg: p.dimFg } }
          ],
          w - 4
        )
        buf.drawBox(4, 7, w - 6, 8, {
          borderStyle: "single",
          borderColor: p.warning,
          title: "[TALK FROM A VOICE CALL - NOT USER INPUT]",
          titleColor: p.warning,
          rightTitle: "anti-injection provenance"
        })
        buf.putSpans(
          6,
          9,
          [
            { text: "Spoken (caller): ", style: { fg: p.permission, bold: true } },
            { text: "\"Why did Auto-Mode pause git checkout in the storybook workspace?\"", style: { fg: p.canvasFg } }
          ],
          w - 10
        )
        buf.putSpans(
          6,
          11,
          [
            { text: "Claude (aloud):  ", style: { fg: p.claude, bold: true } },
            { text: "\"OtherAgentsCheck spotted uncommitted edits from @patcher in theme.ts.\"", style: { fg: p.canvasFg } }
          ],
          w - 10
        )
        buf.put(6, 13, "Guard: Model calls to VoiceCallRecord fail with \"VoiceCallRecord is not a tool that you can use\"", {
          fg: p.dimFg
        }, w - 10)

        buf.drawToolBullet(2, 16, {
          bulletColor: p.success,
          toolName: "Read",
          argsPreview: "apps/storybook/src/tui/claude/claudePalette.ts",
          resultLine: "Shared text + voice context stays synchronized while call continues"
        })

        buf.drawPromptInput(0, Math.max(19, h - 4), w, {
          mode: "normal",
          promptText: "Type code/links while speaking on live call…",
          rightBadge: "◉ ON CALL 03:42",
          footerLeft: "◉ Voice call active (AEC3) · /voice mute · /voice hangup",
          footerRight: "Fable 5.2 + Opus 5 Voice"
        })
      },
      { maxCursor: 4, maxTabs: 3 }
    )
}

export const claudeCatalogBScenes: ReadonlyArray<TuiSceneDefinition> = [
  claudeFleetAndWorkflowsScene,
  claudePermissionsAndQuestionsScene,
  claudeContextAndModalsScene,
  claudeVoiceAndModsScene
]
