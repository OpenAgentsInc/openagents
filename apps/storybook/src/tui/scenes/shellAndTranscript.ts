import {
  BoxRenderable,
  ScrollBoxRenderable,
  StyledText,
  TextRenderable,
  bg,
  bold,
  dim,
  fg,
  italic,
  link,
  t,
  underline,
  type CliRenderer,
  type TextChunk
} from "@opentui/core"
import type { ChatEndpoint, ExecutionMode } from "../../../../psionic-code/src/chat/provider.ts"
import { makeAgentId, makeTaskId, makeToolCallId } from "../../../../psionic-code/src/contracts/ids.ts"
import type { SubagentRecordView } from "../../../../psionic-code/src/contracts/sessionView.ts"
import {
  buildHudFooterSnapshot,
  buildSpinnerRowSegments,
  buildWelcomeHeaderRenderable,
  createTuiShellLayout,
  formatJumpToBottomLabel,
  formatStickyPromptText,
  parseRetryCountdownNotice
} from "../../../../psionic-code/src/tui/chromeHelpers.ts"
import {
  PasteRegistry,
  findComposerPillSpans
} from "../../../../psionic-code/src/tui/composerHelpers.ts"
import {
  buildStructuredInlineDiffFromToolArgs,
  createDiffBlockRenderable,
  createPatchDiffRenderable,
  createReadCodePreviewRenderable,
  parseUnifiedGitDiffLines,
  type DiffViewMode
} from "../../../../psionic-code/src/tui/diff.ts"
import {
  computeGhostRenderMetadata,
  predictNextPromptHeuristic
} from "../../../../psionic-code/src/tui/ghostSuggestions.ts"
import {
  LiveThroughputTracker,
  PSIONIC_EMBLEM_LINES,
  PSIONIC_GLYPHS,
  buildContextWindowMeterStyledText,
  buildPermissionModePillStyledText,
  formatContextWindowMeter
} from "../../../../psionic-code/src/tui/layout.ts"
import {
  PSIONIC_CODE_COPY_LABEL,
  createPsionicMarkdownRenderable,
  shouldUseVerticalTableFallback
} from "../../../../psionic-code/src/tui/markdown.ts"
import {
  PromptQueue,
  renderPromptQueueBar
} from "../../../../psionic-code/src/tui/promptQueue.ts"
import {
  renderPsionicConduitBar,
  renderPsionicPylonAnsi
} from "../../../../psionic-code/src/tui/psionicLoader.ts"
import {
  renderAgentTool,
  renderCronTool,
  renderSkillTool,
  renderWorktreeTool
} from "../../../../psionic-code/src/tui/renderers/agentAndTaskRenderers.ts"
import { parseAnsiSgrToStyledText } from "../../../../psionic-code/src/tui/renderers/ansiSgr.ts"
import {
  CollapsedReadSearchGroup,
  createCollapsedReadSearchGroupRenderable,
  createToolCallRenderable
} from "../../../../psionic-code/src/tui/renderers/burstAndRenderables.ts"
import {
  coalesceAdjacentFileEdits,
  renderCoalescedEditGroup,
  renderEditTool,
  renderWriteTool
} from "../../../../psionic-code/src/tui/renderers/fileDiffRenderers.ts"
import {
  createLatexCodeBlockRenderer,
  type LatexOptions
} from "../../../../psionic-code/src/tui/renderers/latex/markdown.ts"
import {
  renderLatex,
  renderLatexToString
} from "../../../../psionic-code/src/tui/renderers/latex/render.ts"
import { detectMermaidDiagram } from "../../../../psionic-code/src/tui/renderers/merman/detect.ts"
import { createMermaidCodeBlockRenderer } from "../../../../psionic-code/src/tui/renderers/merman/markdown.ts"
import { renderAskUserQuestionTool } from "../../../../psionic-code/src/tui/renderers/planAndQuestionRenderers.ts"
import type {
  ToolExpansionMode,
  ToolRenderContext,
  ToolRenderInput
} from "../../../../psionic-code/src/tui/renderers/renderShared.ts"
import {
  renderBashTool,
  renderSearchTool
} from "../../../../psionic-code/src/tui/renderers/shellRenderers.ts"
import {
  renderLspTool,
  renderMcpTool,
  renderWebFetchTool,
  renderWebSearchTool
} from "../../../../psionic-code/src/tui/renderers/webAndMcpRenderers.ts"
import { StickyFooterController } from "../../../../psionic-code/src/tui/splitFooter/stickyFooter.ts"
import {
  renderStatusLineSlot,
  sanitizeStatusLineOutput
} from "../../../../psionic-code/src/tui/statusLine.ts"
import {
  renderSubagentChat,
  renderSubagentPanel
} from "../../../../psionic-code/src/tui/subagentView.ts"
import { formatOsc8Link } from "../../../../psionic-code/src/tui/terminalProtocol.ts"
import {
  clampThemeToColorDepth,
  contrast,
  createPsionicSyntaxStyle,
  createPsionicThinkingSyntaxStyle,
  hexToOklch,
  isLightTheme,
  isMonoTheme,
  resolveThemePreset,
  type PsionicThemeTokens,
  type ResolvedThemePreset,
  type TerminalColorDepth
} from "../../../../psionic-code/src/tui/theme.ts"
import {
  createPsionicRedactedThinkingBlock,
  createPsionicThinkingBlock
} from "../../../../psionic-code/src/tui/thinkingBlock.ts"
import {
  createToastRenderable,
  type ActiveToast,
  type ToastTier
} from "../../../../psionic-code/src/tui/toastQueue.ts"
import {
  buildTodoItemStyledText,
  computeSplitFooterTodoStripModel
} from "../../../../psionic-code/src/tui/todoOverlay.ts"
import {
  buildStartupStatusNotices,
  renderWelcomeCard,
  type WelcomeRecentSession
} from "../../../../psionic-code/src/tui/welcomeCard.ts"
import type { TuiSceneDefinition } from "../workerTypes.ts"

// ---------------------------------------------------------------------------
// Shared Scene Helpers
// ---------------------------------------------------------------------------

const clampNum = (raw: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

const resolveTokensFromContext = (
  ctxTheme: PsionicThemeTokens | ResolvedThemePreset | undefined,
  themeName: string
): PsionicThemeTokens => {
  if (ctxTheme && "surface" in ctxTheme && ctxTheme.surface) {
    return ctxTheme
  }
  if (ctxTheme && "tokens" in ctxTheme && ctxTheme.tokens) {
    return ctxTheme.tokens
  }
  return resolveThemePreset(themeName, { COLORTERM: "truecolor" }).tokens
}

const makeRootStageBox = (
  renderer: CliRenderer,
  theme: PsionicThemeTokens,
  id: string,
  padding = 1
): BoxRenderable =>
  new BoxRenderable(renderer, {
    id,
    width: "100%",
    height: "100%",
    flexDirection: "column",
    backgroundColor: theme.surface.ground,
    paddingLeft: padding,
    paddingRight: padding,
    paddingTop: padding > 0 ? 1 : 0,
    gap: 1
  })

const makeSectionDivider = (
  renderer: CliRenderer,
  theme: PsionicThemeTokens,
  label: string,
  rightHint?: string
): BoxRenderable => {
  const row = new BoxRenderable(renderer, {
    width: "100%",
    height: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    flexShrink: 0
  })
  row.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(`${PSIONIC_GLYPHS.coordinator} ${label}`))}`,
      height: 1,
      truncate: true
    })
  )
  if (rightHint) {
    row.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)(rightHint)}`,
        height: 1,
        flexShrink: 0
      })
    )
  }
  return row
}

const buildStyledPromptWithMentions = (
  rawText: string,
  theme: PsionicThemeTokens
): StyledText => {
  const tokenRe =
    /(\[Pasted text #\d+(?: \(\d+ lines?\)| \+\d+ lines?)?\]|\[Image #\d+\]|\$[A-Za-z0-9_/-]+|@[A-Za-z0-9_./-]+)/g
  const chunks: Array<TextChunk> = []
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(rawText)) !== null) {
    if (match.index > cursor) {
      chunks.push(fg(theme.text.userPrompt)(rawText.slice(cursor, match.index)))
    }
    const token = match[0]
    if (token.startsWith("$")) {
      chunks.push(bold(bg(theme.surface.inlineCode)(fg(theme.syntax.fn)(` ${token} `))))
    } else if (token.startsWith("@")) {
      chunks.push(bold(bg(theme.surface.inlineCode)(fg(theme.text.accent)(` ${token} `))))
    } else {
      chunks.push(bold(bg(theme.surface.inlineCode)(fg(theme.feedback.warning)(` ${token} `))))
    }
    cursor = match.index + token.length
  }
  if (cursor < rawText.length) {
    chunks.push(fg(theme.text.userPrompt)(rawText.slice(cursor)))
  }
  return new StyledText(chunks)
}

const DEMO_CLOUD_ENDPOINT: ChatEndpoint = {
  provider: "openagents-cloud",
  protocol: "anthropic",
  baseUrl: "https://api.openagents.com/v1",
  model: "deepseek-v4",
  contextLimit: 200_000
}

// ---------------------------------------------------------------------------
// 1. Foundations: Themes, Glyphs, Pylon Loader, ANSI SGR & OSC-8
// ---------------------------------------------------------------------------

interface FoundationsSceneArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly colorDepth: TerminalColorDepth
  readonly frameIndex: number
  readonly conduitPercent: number
}

const foundationsThemesScene: TuiSceneDefinition<FoundationsSceneArgs> = {
  id: "tui-foundations-themes",
  title: "Psionic TUI Foundations & OKLCH Palettes",
  defaultArgs: {
    theme: "darklit",
    cols: 104,
    rows: 29,
    colorDepth: "truecolor",
    frameIndex: 4,
    conduitPercent: 68
  },
  resolveSize: (args) => ({
    cols: clampNum(args.cols, 104, 60, 140),
    rows: clampNum(args.rows, 29, 18, 46)
  }),
  mount: (ctx) => {
    const depthRaw = ctx.args.colorDepth
    const depth: TerminalColorDepth =
      depthRaw === "ansi16" || depthRaw === "ansi256" || depthRaw === "none"
        ? depthRaw
        : "truecolor"
    const baseTheme = resolveTokensFromContext(ctx.theme, ctx.themeName)
    const activeTheme = clampThemeToColorDepth(baseTheme, depth)
    const frameIdx = clampNum(ctx.args.frameIndex, 4, 0, 60)
    const conduitPct = clampNum(ctx.args.conduitPercent, 68, 0, 100)

    const root = makeRootStageBox(ctx.renderer, activeTheme, "scene-foundations")
    const modeBadges = [
      `preset=${ctx.themeName}`,
      `depth=${depth}`,
      isLightTheme(activeTheme) ? "light" : "dark",
      isMonoTheme(activeTheme) ? "no-color" : "chromatic"
    ].join(" · ")
    root.add(makeSectionDivider(ctx.renderer, activeTheme, "OKLCH Semantic Token Swatches", modeBadges))

    const swatchEntries: ReadonlyArray<readonly [string, string]> = [
      ["ground", activeTheme.surface.ground],
      ["userMsg", activeTheme.surface.userMessage],
      ["primary", activeTheme.text.primary],
      ["accent", activeTheme.text.accent],
      ["info", activeTheme.feedback.info],
      ["success", activeTheme.feedback.success],
      ["warning", activeTheme.feedback.warning],
      ["error", activeTheme.feedback.error],
      ["diffAdd", activeTheme.diff.highlightAdded],
      ["diffDel", activeTheme.diff.highlightRemoved]
    ]

    const swatchGrid = new BoxRenderable(ctx.renderer, {
      width: "100%",
      flexDirection: "column"
    })
    for (let i = 0; i < swatchEntries.length; i += 2) {
      const rowChunks: Array<TextChunk> = []
      for (const item of swatchEntries.slice(i, i + 2)) {
        const [name, hex] = item
        const lch = hexToOklch(hex)
        const cr = contrast(hex, activeTheme.surface.ground).toFixed(1)
        const block = isMonoTheme(activeTheme) ? "▓▓" : "██"
        rowChunks.push(fg(hex)(block))
        rowChunks.push(fg(activeTheme.text.primary)(` ${name.padEnd(8)} `))
        rowChunks.push(
          fg(activeTheme.text.muted)(
            `${hex} L=${(lch.l * 100).toFixed(0)} C=${lch.c.toFixed(2)} (${cr}:1)   `
          )
        )
      }
      swatchGrid.add(
        new TextRenderable(ctx.renderer, {
          content: new StyledText(rowChunks),
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    root.add(swatchGrid)

    // Emblem + Glyphs row
    root.add(
      makeSectionDivider(
        ctx.renderer,
        activeTheme,
        "Psionic Emblem, Glyphs & Animated Pylon",
        `frame #${frameIdx}`
      )
    )
    const emblemAndPylonRow = new BoxRenderable(ctx.renderer, {
      width: "100%",
      flexDirection: "row",
      gap: 3
    })

    const emblemCol = new BoxRenderable(ctx.renderer, {
      width: 34,
      flexShrink: 0,
      flexDirection: "column"
    })
    for (let idx = 0; idx < PSIONIC_EMBLEM_LINES.length; idx += 1) {
      const line = PSIONIC_EMBLEM_LINES[idx]!
      const label =
        idx === 0
          ? `  ${PSIONIC_GLYPHS.pointer} pointer  ${PSIONIC_GLYPHS.bullet} bullet  ${PSIONIC_GLYPHS.coordinator} coord`
          : idx === 1
            ? `  ${PSIONIC_GLYPHS.branch} branch   ${PSIONIC_GLYPHS.fastForward} bypass  ${PSIONIC_GLYPHS.pause} plan`
            : `  spinner: ${PSIONIC_GLYPHS.spinnerFrames.join(" ")}`
      emblemCol.add(
        new TextRenderable(ctx.renderer, {
          content: t`${bold(fg(activeTheme.text.accent)(line))}${fg(activeTheme.text.secondary)(label)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    emblemAndPylonRow.add(emblemCol)

    const pylonCol = new BoxRenderable(ctx.renderer, {
      flexGrow: 1,
      flexDirection: "column"
    })
    const conduitAnsi = renderPsionicConduitBar(conduitPct, frameIdx, 22, !isMonoTheme(activeTheme))
    const pylonAnsi = renderPsionicPylonAnsi(frameIdx, {
      color: !isMonoTheme(activeTheme),
      indent: "",
      statusLines: [
        "Psionic Conduit Matrix Online",
        `${conduitAnsi} ${conduitPct}%`,
        "Quantized OKLCH + SGR parser",
        "Zero-flicker synchronized DEC 2026",
        "Hardware cursor suppression active"
      ],
      maxColumns: Math.max(36, ctx.cols - 40)
    })
    for (const rawLine of pylonAnsi.split("\n")) {
      pylonCol.add(
        new TextRenderable(ctx.renderer, {
          content: parseAnsiSgrToStyledText(rawLine, activeTheme.text.primary, activeTheme),
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    emblemAndPylonRow.add(pylonCol)
    root.add(emblemAndPylonRow)

    // ANSI SGR + OSC-8 hyperlink section
    root.add(
      makeSectionDivider(
        ctx.renderer,
        activeTheme,
        "ANSI SGR Parser & OSC-8 Hyperlink Protocol",
        "truecolor + SGR + OSC-8"
      )
    )
    const sgrSample =
      "\x1b[1;38;2;96;165;250mBOLD RGB\x1b[0m · \x1b[3;32mitalic ok\x1b[0m · \x1b[4;33munderline warn\x1b[0m · \x1b[7;36m inverse tag \x1b[0m · \x1b[9;90mstrikethrough\x1b[0m"
    root.add(
      new TextRenderable(ctx.renderer, {
        content: parseAnsiSgrToStyledText(sgrSample, activeTheme.text.primary, activeTheme),
        width: "100%",
        height: 1,
        truncate: true
      })
    )

    const targetUrl = "https://openagents.com/docs/psionic-tui"
    const osc8Raw = formatOsc8Link(targetUrl, "Psionic TUI Architecture Spec", {
      enabled: true,
      id: "spec-link-1"
    })
    const osc8EscapedPreview = osc8Raw.replace(/\x1b/g, "ESC")
    root.add(
      new TextRenderable(ctx.renderer, {
        content: new StyledText([
          fg(activeTheme.text.muted)("OSC-8 link: "),
          link(targetUrl)(underline(fg(activeTheme.syntax.link)("Psionic TUI Architecture Spec ↗"))),
          fg(activeTheme.text.subtle)(`  wire=${osc8EscapedPreview}`)
        ]),
        width: "100%",
        height: 1,
        truncate: true
      })
    )

    ctx.renderer.root.add(root)
  }
}

// ---------------------------------------------------------------------------
// 2. Welcome Card (Responsive 2-Col >= 80 vs Stacked < 80 + Status Notices)
// ---------------------------------------------------------------------------

type WelcomeNoticeMode = "none" | "warnings" | "all"

interface WelcomeCardSceneArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly noticeMode: WelcomeNoticeMode
  readonly gitBranch: string
  readonly worktreeName: string
}

const RECENT_DEMO_SESSIONS: ReadonlyArray<WelcomeRecentSession> = [
  {
    sessionId: "ses_91f2a0",
    updatedAt: "2026-12-20T06:52:00.000Z",
    firstPrompt: "Audit Myers word-level diff gutter alignment in narrow terminals",
    turns: 7,
    model: "deepseek-v4"
  },
  {
    sessionId: "ses_84c11b",
    updatedAt: "2026-12-20T04:15:00.000Z",
    firstPrompt: "Implement 2D Unicode LaTeX matrix & definite integral layout",
    turns: 12,
    model: "deepseek-v4"
  },
  {
    sessionId: "ses_70d88e",
    updatedAt: "2026-12-19T19:30:00.000Z",
    firstPrompt: "Verify sticky split-footer height clamping during tool approval",
    turns: 5,
    model: "pq4a-local"
  }
]

const welcomeCardScene: TuiSceneDefinition<WelcomeCardSceneArgs> = {
  id: "tui-welcome-card",
  title: "Welcome Card & Startup Diagnostics",
  defaultArgs: {
    theme: "darklit",
    cols: 100,
    rows: 22,
    noticeMode: "warnings",
    gitBranch: "feat/tui-workbench",
    worktreeName: ""
  },
  resolveSize: (args) => ({
    cols: clampNum(args.cols, 100, 52, 136),
    rows: clampNum(args.rows, 22, 14, 34)
  }),
  mount: (ctx) => {
    const mode: WelcomeNoticeMode =
      ctx.args.noticeMode === "none" || ctx.args.noticeMode === "all"
        ? ctx.args.noticeMode
        : "warnings"
    const demoHome = "/Users/dev"
    const demoCwd = mode === "all" ? demoHome : "/Users/dev/work/openagents/apps/psionic-code"

    const notices =
      mode === "none"
        ? buildStartupStatusNotices({ cwd: demoCwd, homeDir: demoHome })
        : mode === "warnings"
          ? buildStartupStatusNotices({
              cwd: demoCwd,
              homeDir: demoHome,
              totalInstructionChars: 54_000,
              failedMcpServers: 1,
              untrustedWorkspaceWarning: "Workspace trust pending — project .mcp.json paused."
            })
          : buildStartupStatusNotices({
              cwd: demoCwd,
              homeDir: demoHome,
              totalInstructionChars: 68_000,
              invalidSettingsCount: 2,
              failedMcpServers: 2,
              untrustedWorkspaceWarning: "Untrusted workspace — hooks & repo MCP disabled."
            })

    const theme = resolveTokensFromContext(ctx.theme, ctx.themeName)
    const root = makeRootStageBox(ctx.renderer, theme, "scene-welcome-card")
    const layoutTag = ctx.cols >= 80 ? `wide 2-column (${ctx.cols} cols)` : `narrow stacked (${ctx.cols} cols)`
    root.add(
      makeSectionDivider(
        ctx.renderer,
        theme,
        "Psionic Startup WelcomeCard",
        `${layoutTag} · notices=${mode}`
      )
    )

    const cardHost = new BoxRenderable(ctx.renderer, {
      width: "100%",
      flexDirection: "column"
    })
    renderWelcomeCard(
      ctx.renderer,
      cardHost,
      theme,
      {
        version: "0.9.4",
        modelName: "DeepSeek V4 (1M ctx)",
        endpointUrl: "OpenAgents Cloud · high effort",
        reasoningEffort: "high",
        cwd: demoCwd,
        homeDir: demoHome,
        gitBranch: typeof ctx.args.gitBranch === "string" ? ctx.args.gitBranch : "feat/tui-workbench",
        worktreeName:
          typeof ctx.args.worktreeName === "string" && ctx.args.worktreeName.trim().length > 0
            ? ctx.args.worktreeName.trim()
            : undefined,
        recentSessions: RECENT_DEMO_SESSIONS,
        statusNotices: notices,
        nowMs: Date.parse("2026-12-20T07:05:00.000Z")
      },
      ctx.cols - 2
    )
    root.add(cardHost)
    ctx.renderer.root.add(root)
  }
}

// ---------------------------------------------------------------------------
// 3. HUD & Chrome (Shell Layout, Permission Pills, Context Meter, Retry & tok/s)
// ---------------------------------------------------------------------------

interface HudChromeSceneArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly permissionMode: "default" | "plan" | "acceptEdits" | "bypassPermissions"
  readonly contextPercent: number
  readonly streaming: boolean
  readonly showRetryNotice: boolean
  readonly bashMode: boolean
  readonly coordinatorMode: boolean
}

const hudChromeScene: TuiSceneDefinition<HudChromeSceneArgs> = {
  id: "tui-hud-chrome",
  title: "HUD Footer, Permission Pills & Live Chrome",
  defaultArgs: {
    theme: "darklit",
    cols: 108,
    rows: 25,
    permissionMode: "acceptEdits",
    contextPercent: 68,
    streaming: true,
    showRetryNotice: false,
    bashMode: false,
    coordinatorMode: true
  },
  resolveSize: (args) => ({
    cols: clampNum(args.cols, 108, 56, 140),
    rows: clampNum(args.rows, 25, 18, 36)
  }),
  mount: (ctx) => {
    const permMode =
      ctx.args.permissionMode === "default" ||
      ctx.args.permissionMode === "plan" ||
      ctx.args.permissionMode === "bypassPermissions"
        ? ctx.args.permissionMode
        : "acceptEdits"
    const ctxPct = clampNum(ctx.args.contextPercent, 68, 4, 98)
    const isStreaming = ctx.args.streaming !== false
    const showRetry = ctx.args.showRetryNotice === true
    const bashMode = ctx.args.bashMode === true
    const coordinatorMode = ctx.args.coordinatorMode !== false

    const shell = createTuiShellLayout(
      ctx.renderer,
      ctx.theme,
      "cloud" as ExecutionMode,
      "Ask Psionic Code anything… (@file, $skill, !cmd, /help)"
    )

    // Sticky top prompt bar + jump-to-bottom indicator
    shell.stickyPromptBar.visible = true
    shell.stickyPromptBar.height = 1
    shell.stickyPromptText.content = `${PSIONIC_GLYPHS.pointer} ${formatStickyPromptText(
      "Refactor HUD context-window transitions and verify permission mode pills across narrow viewports",
      Math.max(30, ctx.cols - 6)
    )}`

    // Compact bare welcome header inside transcript + pill matrix + context meter comparison
    const bareHeader = buildWelcomeHeaderRenderable({
      renderer: ctx.renderer,
      theme: ctx.theme,
      cwd: "/Users/dev/work/openagents/apps/psionic-code",
      displayCwd: "~/work/openagents/apps/psionic-code",
      bare: true,
      turnCounter: 1,
      endpoint: DEMO_CLOUD_ENDPOINT,
      activeEffort: "high",
      gitBranch: "main",
      invalidSettingsCount: 0,
      failedMcpServers: 0,
      recentSessions: []
    })
    shell.scrollBox.add(bareHeader.node)

    // Permission mode pill gallery across all 4 modes
    const galleryBox = new BoxRenderable(ctx.renderer, {
      width: "100%",
      flexDirection: "column",
      paddingLeft: 1,
      paddingRight: 1,
      gap: 0
    })
    galleryBox.add(
      makeSectionDivider(
        ctx.renderer,
        ctx.theme,
        "Permission Mode Pills & Context Window Thresholds",
        `active=${permMode}`
      )
    )
    for (const modeName of ["default", "plan", "acceptEdits", "bypassPermissions"] as const) {
      const styled = buildPermissionModePillStyledText(modeName, ctx.theme, { includeHint: true })
      const prefix = modeName === permMode ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const chunks: Array<TextChunk> = [
        fg(modeName === permMode ? ctx.theme.text.accent : ctx.theme.text.muted)(prefix),
        fg(ctx.theme.text.secondary)(`${modeName.padEnd(19)} → `)
      ]
      if (styled) {
        chunks.push(...styled.chunks)
      } else {
        chunks.push(dim(fg(ctx.theme.text.muted)("(auto — quiet default, no pill shown)")))
      }
      galleryBox.add(
        new TextRenderable(ctx.renderer, {
          content: new StyledText(chunks),
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }

    // Context meter 3-tier preview (<60% normal, 60-79% warning, >=80% critical)
    const meterRowChunks: Array<TextChunk> = [fg(ctx.theme.text.secondary)("  Context tiers:  ")]
    for (const samplePct of [34, 68, 89]) {
      const meter = formatContextWindowMeter({
        usedTokens: samplePct * 2_000,
        contextWindow: 200_000
      })
      if (meter) {
        const meterStyled = buildContextWindowMeterStyledText(meter, ctx.theme)
        meterRowChunks.push(...meterStyled.chunks)
        meterRowChunks.push(fg(ctx.theme.text.subtle)("   "))
      }
    }
    galleryBox.add(
      new TextRenderable(ctx.renderer, {
        content: new StyledText(meterRowChunks),
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    shell.scrollBox.add(galleryBox)

    shell.jumpToBottomBar.visible = true
    shell.jumpToBottomBar.height = 1
    shell.jumpToBottomText.content = formatJumpToBottomLabel(3)

    // Throughput tracker + retry countdown in live spinner row
    const throughput = new LiveThroughputTracker()
    throughput.recordChunk(64, 1_000)
    throughput.recordChunk(480, 2_400)
    const liveTps = throughput.formatLive() ?? "~97.1 tok/s"

    const retryParsed = parseRetryCountdownNotice("Retrying in 6s (2/5)")
    const stallLabel = showRetry && retryParsed
      ? `retrying in ${Math.ceil(retryParsed.delayMs / 1000)}s (attempt ${retryParsed.attempt}/${retryParsed.maxAttempts})`
      : liveTps

    const spinnerSegments = buildSpinnerRowSegments({
      frameIndex: 2,
      verb: showRetry ? "Backing off" : "Synthesizing",
      elapsed: "12.4s",
      streamTokens: 1_840,
      stallLabel,
      showInterrupt: isStreaming,
      monochrome: isMonoTheme(ctx.theme),
      theme: ctx.theme
    })
    shell.activityText.content = new StyledText(
      spinnerSegments.map((seg) =>
        seg.bold ? bold(fg(seg.color)(seg.text)) : fg(seg.color)(seg.text)
      )
    )

    if (bashMode) {
      shell.promptGlyph.content = PSIONIC_GLYPHS.bash
      shell.promptGlyph.fg = ctx.theme.feedback.warning
      shell.inputBox.borderColor = ctx.theme.feedback.warning
      shell.input.setText("git status --short && bun test src/tui/layout.test.ts")
    } else {
      shell.input.setText("Verify HUD responsive layout when cols < 80")
    }

    const hud = buildHudFooterSnapshot({
      endpoint: DEMO_CLOUD_ENDPOINT,
      mode: "cloud",
      cloudSignedIn: true,
      permissionMode: permMode,
      bashMode,
      coordinatorMode,
      gitBranch: "feat/hud-chrome",
      worktreeName: "wt-chrome",
      backgroundBashCount: 2,
      mcpConnectedCount: 3,
      estimatedContextTokens: Math.round((ctxPct / 100) * 200_000),
      contextWindowTokens: 200_000,
      reasoningEffort: "high",
      todoSummary: "2/4",
      rightText: isStreaming ? "esc interrupt · ctrl+o verbose" : "? shortcuts · shift+tab model",
      columns: ctx.cols,
      rows: ctx.rows,
      theme: ctx.theme
    })
    shell.footerLeftText.content = hud.leftStyled
    shell.footerRightText.content = hud.rightText
    shell.footerBar.flexDirection = hud.responsive.flexDirection
    shell.footerBar.height = hud.responsive.height

    const cleanStatus = sanitizeStatusLineOutput(
      "workspace: psionic-code · rustc 1.86 · bun 1.2 · 0 errors · branch clean",
      ctx.cols - 4
    )
    renderStatusLineSlot(ctx.renderer, shell.statusLineBox, ctx.theme, {
      status: "ok",
      line: cleanStatus.line,
      plainText: cleanStatus.plainText,
      visibleWidth: cleanStatus.visibleWidth,
      updatedAtMs: 1_700_000_000_000,
      durationMs: 12,
      exitCode: 0
    })
  }
}

// ---------------------------------------------------------------------------
// 4. Split Footer, Prompt Queue, Ghost Suggestions, Pills, Toasts & Todo Strip
// ---------------------------------------------------------------------------

interface SplitFooterSceneArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly activeToastTier: ToastTier
  readonly todoDisplayMode: "auto" | "compact" | "completed"
  readonly queuedCount: number
}

const splitFooterOverlaysScene: TuiSceneDefinition<SplitFooterSceneArgs> = {
  id: "tui-split-footer-overlays",
  title: "Split Footer, Prompt Queue, Pills, Toasts & Todo Strip",
  defaultArgs: {
    theme: "darklit",
    cols: 106,
    rows: 28,
    activeToastTier: "warning",
    todoDisplayMode: "auto",
    queuedCount: 2
  },
  resolveSize: (args) => ({
    cols: clampNum(args.cols, 106, 60, 140),
    rows: clampNum(args.rows, 28, 20, 42)
  }),
  mount: (ctx) => {
    const activeTier: ToastTier =
      ctx.args.activeToastTier === "info" ||
      ctx.args.activeToastTier === "success" ||
      ctx.args.activeToastTier === "error"
        ? ctx.args.activeToastTier
        : "warning"
    const todoMode =
      ctx.args.todoDisplayMode === "compact" || ctx.args.todoDisplayMode === "completed"
        ? ctx.args.todoDisplayMode
        : "auto"
    const queuedCount = clampNum(ctx.args.queuedCount, 2, 0, 4)

    // Create real shell layout and detach from root so we can pair scrollback preview + sticky dock
    const shell = createTuiShellLayout(
      ctx.renderer,
      ctx.theme,
      "cloud" as ExecutionMode,
      "Type follow-up prompt…"
    )
    ctx.renderer.root.remove(shell.shell)

    // Populate PromptQueue
    const queue = new PromptQueue({ now: () => 1_700_000_000_000 })
    const samplePrompts: ReadonlyArray<readonly [string, "now" | "next" | "later"]> = [
      ["Run bun test on splitFooter/stickyFooter.test.ts", "now"],
      ["Update @src/tui/todoOverlay.ts compact summary pill", "next"],
      ["Export markdown session summary with /export", "later"],
      ["Check git diff stat before committing", "later"]
    ]
    for (let i = 0; i < queuedCount; i += 1) {
      const [txt, prio] = samplePrompts[i]!
      queue.enqueue(txt, prio)
    }
    renderPromptQueueBar(ctx.renderer, shell.queueBarBox, ctx.theme, queue, {
      maxWidth: ctx.cols - 4
    })

    // Populate Split-Footer Todo Strip
    const todoItems =
      todoMode === "completed"
        ? [
            { id: makeTaskId("t1"), content: "Wire StickyFooterController geometry sync", status: "completed" as const, priority: "high" as const },
            { id: makeTaskId("t2"), content: "Collapse multi-line paste into atomic chip", status: "completed" as const, priority: "medium" as const },
            { id: makeTaskId("t3"), content: "Verify toast cursor-bleed suppression", status: "completed" as const, priority: "medium" as const }
          ]
        : [
            { id: makeTaskId("t1"), content: "Wire StickyFooterController geometry sync", status: "completed" as const, priority: "high" as const },
            { id: makeTaskId("t2"), content: "Render @file, $skill & collapsed paste pills", status: "in_progress" as const, priority: "high" as const },
            { id: makeTaskId("t3"), content: "Verify 4-tier non-blocking toast stack", status: "pending" as const, priority: "medium" as const },
            { id: makeTaskId("t4"), content: "Predict contextual ghost Tab completion", status: "pending" as const, priority: "low" as const }
          ]

    const stripModel = computeSplitFooterTodoStripModel({
      items: todoItems,
      displayMode: todoMode === "compact" ? "compact" : "auto",
      terminalHeight: ctx.rows,
      terminalWidth: ctx.cols
    })
    if (stripModel.visible) {
      shell.todoStripBox.visible = true
      shell.todoStripBox.height = stripModel.rows
      if (stripModel.singleLineSummary) {
        shell.todoStripBox.add(
          new TextRenderable(ctx.renderer, {
            content: t`${bold(fg(ctx.theme.feedback.success)(stripModel.singleLineSummary))}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      } else {
        const rightOverflow = stripModel.overflowSummary ? ` · ${stripModel.overflowSummary}` : ""
        shell.todoStripBox.add(
          new TextRenderable(ctx.renderer, {
            content: t`${bold(fg(ctx.theme.text.primary)(`Todos ${stripModel.counts.completed}/${stripModel.counts.total}`))}${fg(ctx.theme.text.muted)(rightOverflow)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
        for (const item of stripModel.visibleItems) {
          shell.todoStripBox.add(
            new TextRenderable(ctx.renderer, {
              content: buildTodoItemStyledText(item, ctx.theme, ctx.cols - 6, {
                turnActive: true,
                spinnerFrame: 2
              }),
              width: "100%",
              height: 1,
              truncate: true
            })
          )
        }
      }
    }

    // Active toast in dock slot
    const activeToastObj: ActiveToast = {
      id: "dock-active",
      message:
        activeTier === "error"
          ? "MCP server 'postgres-local' disconnected unexpectedly"
          : activeTier === "success"
            ? "Saved session checkpoint & copied path via OSC-52"
            : activeTier === "info"
              ? "Auto-compacted 42.1k transcript tokens into summary"
              : "Context window at 74% — auto-compact triggers at 80%",
      tier: activeTier,
      priority: "high",
      count: activeTier === "warning" ? 2 : 1,
      durationMs: 4_000,
      remainingMs: 2_800,
      persistent: false,
      actionHint: activeTier === "error" ? "/mcp" : "/compact",
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_500
    }
    shell.toastSlotBox.visible = true
    shell.toastSlotBox.height = 1
    shell.toastSlotBox.add(createToastRenderable(ctx.renderer, ctx.theme, activeToastObj, 1))

    // Collapse an 18-line paste via real PasteRegistry + detect atomic pills
    const pasteRegistry = new PasteRegistry({ persistToDisk: false })
    const multiLineLog = Array.from(
      { length: 18 },
      (_, idx) => `[trace ${idx + 1}] frame_sync delta_ms=${(idx * 0.4 + 1.1).toFixed(1)}`
    ).join("\n")
    const registeredPaste = pasteRegistry.registerPaste(multiLineLog)
    const composerDraft = `Apply $systematic-debugging to @src/tui/splitFooter/stickyFooter.ts with ${registeredPaste.textToInsert} and [Image #1]`
    const detectedPills = findComposerPillSpans(composerDraft)
    shell.input.setText(composerDraft)

    // Ghost suggestion computation
    const predictedNext =
      predictNextPromptHeuristic({
        lastUserPrompt: "Implement sticky split-footer height clamping",
        lastAssistantResponse: "Updated StickyFooterController.sync() in src/tui/splitFooter/stickyFooter.ts.",
        editedFiles: ["src/tui/splitFooter/stickyFooter.ts"],
        toolNames: ["Edit"]
      }) ?? "Run the test suite to verify the changes"
    const ghostMeta = computeGhostRenderMetadata("❯ ", predictedNext, "next-prompt", {
      theme: ctx.theme,
      maxWidth: ctx.cols - 8
    })

    shell.activityText.content = t`${fg(ctx.theme.text.accent)("◈ Streaming to native scrollback")} ${fg(ctx.theme.text.muted)(`(atomic pills: ${detectedPills.length} · ctrl+s stash)`)}`
    const splitHud = buildHudFooterSnapshot({
      endpoint: DEMO_CLOUD_ENDPOINT,
      mode: "cloud",
      cloudSignedIn: true,
      permissionMode: "acceptEdits",
      gitBranch: "main",
      estimatedContextTokens: 76_000,
      contextWindowTokens: 200_000,
      reasoningEffort: "high",
      todoSummary: `${stripModel.counts.completed}/${stripModel.counts.total}`,
      rightText: "alt+enter queue · tab accept",
      columns: ctx.cols,
      rows: ctx.rows,
      theme: ctx.theme
    })
    shell.footerLeftText.content = splitHud.leftStyled
    shell.footerRightText.content = splitHud.rightText

    const stickyController = new StickyFooterController({
      renderer: ctx.renderer,
      refs: shell,
      probes: {
        isClosing: () => false,
        hasModalOpen: () => false,
        hasPickerOpen: () => false,
        isViewingSubagent: () => false,
        hasPendingApproval: () => false,
        getQueuedPromptCount: () => queue.size,
        getVisibleSubagentCount: () => 0
      },
      initialMode: "split-footer"
    })
    const geometry = stickyController.sync()
    shell.shell.height = geometry.footerHeight
    shell.shell.flexShrink = 0

    // Outer container: top = native scrollback + toast tiers + pill & ghost showcase, bottom = StickyFooterController dock
    const stage = new BoxRenderable(ctx.renderer, {
      id: "scene-split-footer-stage",
      width: "100%",
      height: "100%",
      flexDirection: "column",
      backgroundColor: ctx.theme.surface.ground
    })

    const topShowcase = new BoxRenderable(ctx.renderer, {
      width: "100%",
      flexGrow: 1,
      flexDirection: "column",
      paddingLeft: 1,
      paddingRight: 1,
      paddingTop: 1,
      gap: 1
    })
    topShowcase.add(
      makeSectionDivider(
        ctx.renderer,
        ctx.theme,
        "Toast Tiers (info / success / warning / error)",
        `split-footer=${geometry.footerHeight} rows (${geometry.activeView})`
      )
    )

    const toastMatrix = new BoxRenderable(ctx.renderer, {
      width: "100%",
      flexDirection: "column"
    })
    const sampleToasts: ReadonlyArray<ActiveToast> = [
      {
        id: "t-info",
        message: "Indexed 1,420 workspace files for @mention fuzzy search",
        tier: "info",
        priority: "low",
        count: 1,
        durationMs: 3000,
        remainingMs: 2200,
        persistent: false,
        actionHint: "ctrl+p",
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: "t-success",
        message: "All 48 OpenTUI snapshot assertions passed in 310ms",
        tier: "success",
        priority: "medium",
        count: 1,
        durationMs: 3000,
        remainingMs: 2500,
        persistent: false,
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: "t-warn",
        message: "Rate limit backoff on primary model — retrying cleanly",
        tier: "warning",
        priority: "high",
        count: 3,
        durationMs: 5000,
        remainingMs: 3400,
        persistent: false,
        actionHint: "shift+tab",
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: "t-err",
        message: "Sandbox denied write outside workspace root (/etc/hosts)",
        tier: "error",
        priority: "immediate",
        count: 1,
        durationMs: 6000,
        remainingMs: 5000,
        persistent: false,
        actionHint: "/permissions",
        createdAt: 1,
        updatedAt: 1
      }
    ]
    for (const toastItem of sampleToasts) {
      toastMatrix.add(createToastRenderable(ctx.renderer, ctx.theme, toastItem, 0))
    }
    topShowcase.add(toastMatrix)

    // Pill-highlighted composer token breakdown + ghost Tab completion preview
    const pillBox = new BoxRenderable(ctx.renderer, {
      width: "100%",
      flexDirection: "column"
    })
    pillBox.add(
      makeSectionDivider(
        ctx.renderer,
        ctx.theme,
        "Composer Pills (@file, $skill, Collapsed Paste) & Ghost Suggestion",
        `[${ ghostMeta.badge } to accept]`
      )
    )
    pillBox.add(
      new TextRenderable(ctx.renderer, {
        content: buildStyledPromptWithMentions(`  ${composerDraft}`, ctx.theme),
        width: "100%",
        wrapMode: "word"
      })
    )
    pillBox.add(
      new TextRenderable(ctx.renderer, {
        content: new StyledText([
          fg(ctx.theme.text.muted)("  Ghost next-prompt: "),
          fg(ctx.theme.text.primary)(`${PSIONIC_GLYPHS.pointer} `),
          italic(fg(ghostMeta.dimColor)(ghostMeta.visibleSuffix)),
          fg(ctx.theme.text.accent)(`  [${ghostMeta.badge}]`)
        ]),
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    topShowcase.add(pillBox)

    stage.add(topShowcase)
    stage.add(shell.shell)
    ctx.renderer.root.add(stage)

    return {
      dispose: () => {
        stickyController.dispose()
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Full Session (Assembled Viewport Turn: Welcome + Prompt + Thinking + Diff + Markdown + Dock)
// ---------------------------------------------------------------------------

interface FullSessionSceneArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly thinkingExpanded: boolean
  readonly permissionMode: "default" | "plan" | "acceptEdits" | "bypassPermissions"
}

const fullSessionScene: TuiSceneDefinition<FullSessionSceneArgs> = {
  id: "tui-full-session",
  title: "Full Psionic Code Session Turn",
  trimBlankBottom: false,
  defaultArgs: {
    theme: "darklit",
    cols: 110,
    rows: 30,
    thinkingExpanded: false,
    permissionMode: "acceptEdits"
  },
  resolveSize: (args) => ({
    cols: clampNum(args.cols, 110, 68, 144),
    rows: clampNum(args.rows, 30, 24, 60)
  }),
  mount: (ctx) => {
    const syntaxStyle = createPsionicSyntaxStyle(ctx.renderer.nativeScene, ctx.theme)
    const thinkingSyntaxStyle = createPsionicThinkingSyntaxStyle(ctx.renderer.nativeScene, ctx.theme)
    const permMode =
      ctx.args.permissionMode === "default" ||
      ctx.args.permissionMode === "plan" ||
      ctx.args.permissionMode === "bypassPermissions"
        ? ctx.args.permissionMode
        : "acceptEdits"

    const shell = createTuiShellLayout(
      ctx.renderer,
      ctx.theme,
      "cloud" as ExecutionMode,
      "Ask a follow-up or press Tab to accept suggestion…"
    )
    shell.scrollBox.stickyStart = "top"
    shell.scrollBox.gap = 1

    // 1. WelcomeCard header
    const welcomeContainer = new BoxRenderable(ctx.renderer, {
      width: "100%",
      paddingLeft: 1,
      paddingRight: 1,
      flexDirection: "column"
    })
    renderWelcomeCard(
      ctx.renderer,
      welcomeContainer,
      ctx.theme,
      {
        version: "0.9.4",
        modelName: "DeepSeek V4",
        endpointUrl: "OpenAgents Cloud · 200k",
        cwd: "/Users/dev/work/openagents/apps/psionic-code",
        homeDir: "/Users/dev",
        gitBranch: "feat/tui-storybook",
        recentSessions: RECENT_DEMO_SESSIONS.slice(0, 2),
        nowMs: Date.parse("2026-12-20T07:05:00.000Z")
      },
      ctx.cols - 4
    )
    shell.scrollBox.add(welcomeContainer)

    // 2. User message with $skill & @file pills
    const userPromptBox = new BoxRenderable(ctx.renderer, {
      width: "100%",
      backgroundColor: ctx.theme.surface.userMessage,
      paddingLeft: 1,
      paddingRight: 1,
      flexDirection: "row"
    })
    userPromptBox.add(
      new TextRenderable(ctx.renderer, {
        content: buildStyledPromptWithMentions(
          `${PSIONIC_GLYPHS.pointer} Use $tdd-workflow to add clamping to @src/tui/frameCodec.ts so blank rows preserve full-session viewport height.`,
          ctx.theme
        ),
        width: "100%",
        wrapMode: "word"
      })
    )
    shell.scrollBox.add(userPromptBox)

    // 3. ThinkingBlock
    const thinkingHandle = createPsionicThinkingBlock(
      ctx.renderer,
      thinkingSyntaxStyle,
      ctx.theme,
      {
        content:
          "## Inspecting Frame Trim Options\nChecking `encodeCapturedFrame` in `frameCodec.ts` to verify `trimBlankBottom: false` keeps full terminal height.\n\n## Verifying Scene Contract\nEnsuring `tui-full-session` mounts `WelcomeCard`, `$tdd-workflow` user message, `Edit` diff, and Markdown summary.",
        finalized: true,
        streaming: false,
        elapsedMs: 3_400,
        reasoningTokens: 186,
        initialOpen: ctx.args.thinkingExpanded === true,
        liveTimerIntervalMs: 0
      }
    )
    const thinkingWrap = new BoxRenderable(ctx.renderer, {
      width: "100%",
      paddingLeft: 1,
      paddingRight: 1,
      flexDirection: "column"
    })
    thinkingWrap.add(thinkingHandle.box)
    shell.scrollBox.add(thinkingWrap)

    // 4. Edit tool call with inline word-level diff
    const editInput: ToolRenderInput = {
      id: "call_edit_1",
      name: "Edit",
      state: "success",
      outcome: "ok",
      durationMs: 42,
      rawArgs: JSON.stringify({
        file_path: "src/tui/frameCodec.ts",
        old_string:
          "  if (options?.trimBlankBottom) {\n    trimTrailingRows(encodedLines)\n  }",
        new_string:
          "  if (options?.trimBlankBottom !== false) {\n    trimTrailingRows(encodedLines, defaultBg)\n  }"
      })
    }
    const toolCtx: ToolRenderContext = {
      theme: ctx.theme,
      verbose: false,
      expansionMode: "preview",
      cwd: "/Users/dev/work/openagents/apps/psionic-code",
      maxWidth: ctx.cols - 4
    }
    const editPlan = renderEditTool(editInput, toolCtx)
    const editNode = createToolCallRenderable(ctx.renderer, editPlan, ctx.theme, {
      expansionMode: "preview"
    })
    if (editNode) {
      shell.scrollBox.add(editNode)
    }

    // 5. Assistant Markdown response
    const mdWrap = new BoxRenderable(ctx.renderer, {
      width: "100%",
      paddingLeft: 2,
      paddingRight: 2,
      flexDirection: "column"
    })
    const mdNode = createPsionicMarkdownRenderable(ctx.renderer, syntaxStyle, ctx.theme, {
      content:
        "Updated `encodeCapturedFrame` in `src/tui/frameCodec.ts` so `trimBlankBottom: false` preserves full-viewport rows while trimming trailing blank lines by default (`+2 / -2` lines, $O(R)$ scan).",
      streaming: false,
      enableLatex: true,
      enableMermaid: false
    })
    mdWrap.add(mdNode)
    shell.scrollBox.add(mdWrap)

    // 6. Settled turn summary in spinner row + Composer + HUD footer
    shell.activityText.content = t`${fg(ctx.theme.feedback.success)(`${PSIONIC_GLYPHS.bullet} Worked for 3.8s`)} ${fg(ctx.theme.text.muted)("· 1 tool · +2 / -2 lines · 612 tok")}`
    shell.input.setText("Run vitest on frameCodec.test.ts")

    const hud = buildHudFooterSnapshot({
      endpoint: DEMO_CLOUD_ENDPOINT,
      mode: "cloud",
      cloudSignedIn: true,
      permissionMode: permMode,
      coordinatorMode: true,
      gitBranch: "feat/tui-storybook",
      estimatedContextTokens: 28_400,
      contextWindowTokens: 200_000,
      reasoningEffort: "high",
      todoSummary: "3/3",
      rightText: "tab accept · ? shortcuts",
      columns: ctx.cols,
      rows: ctx.rows,
      theme: ctx.theme
    })
    shell.footerLeftText.content = hud.leftStyled
    shell.footerRightText.content = hud.rightText

    return {
      dispose: () => {
        thinkingHandle.dispose()
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 6. Thinking Block (Expanded, Collapsed w/ Section Headlines, Streaming & Redacted)
// ---------------------------------------------------------------------------

interface ThinkingBlockSceneArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly primaryExpanded: boolean
  readonly showStreaming: boolean
  readonly showRedacted: boolean
}

const SAMPLE_THINKING_MARKDOWN = `## Analyzing Myers Diff Complexity
Evaluating $O((N+M)D)$ edit-graph traversal for inline TUI patches so large files switch cleanly to chunked virtual rendering above 3,000 lines.

## Checking OKLCH Contrast Invariants
- Ground surface stays pure \`#000000\` on Darklit v2
- Word-level highlight spans preserve >= 4.5:1 foreground contrast
- Monochrome \`NO_COLOR\` mode suppresses decorative backgrounds

## Finalizing Patch Plan
Routing \`createPatchDiffRenderable\` through \`DiffRenderable\` with gutter line numbers.`

const thinkingBlockScene: TuiSceneDefinition<ThinkingBlockSceneArgs> = {
  id: "tui-thinking-block",
  title: "Thinking Block & Redacted Reasoning",
  interactive: true,
  defaultArgs: {
    theme: "darklit",
    cols: 96,
    rows: 26,
    primaryExpanded: true,
    showStreaming: true,
    showRedacted: true
  },
  resolveSize: (args) => ({
    cols: clampNum(args.cols, 96, 56, 136),
    rows: clampNum(args.rows, 26, 14, 42)
  }),
  mount: (ctx) => {
    const thinkingStyle = createPsionicThinkingSyntaxStyle(ctx.renderer.nativeScene, ctx.theme)
    const handles: Array<{ dispose: () => void; toggle?: () => void }> = []

    const root = makeRootStageBox(ctx.renderer, ctx.theme, "scene-thinking-blocks")
    root.add(
      makeSectionDivider(
        ctx.renderer,
        ctx.theme,
        "Reasoning Trace Blocks (Expanded, Collapsed Headlines & Redacted)",
        "Enter/Space toggles primary"
      )
    )

    // 1. Primary finalized thinking block (expanded by default, interactive toggle)
    const primary = createPsionicThinkingBlock(ctx.renderer, thinkingStyle, ctx.theme, {
      idPrefix: "think-primary",
      content: SAMPLE_THINKING_MARKDOWN,
      finalized: true,
      streaming: false,
      elapsedMs: 6_800,
      reasoningTokens: 412,
      initialOpen: ctx.args.primaryExpanded !== false,
      liveTimerIntervalMs: 0
    })
    handles.push(primary)
    root.add(primary.box)

    // 2. Collapsed finalized thinking block showcasing extracted section headlines in header
    const collapsedWithHeadlines = createPsionicThinkingBlock(
      ctx.renderer,
      thinkingStyle,
      ctx.theme,
      {
        idPrefix: "think-collapsed",
        content: SAMPLE_THINKING_MARKDOWN,
        finalized: true,
        streaming: false,
        elapsedMs: 4_200,
        reasoningTokens: 295,
        initialOpen: false,
        liveTimerIntervalMs: 0
      }
    )
    collapsedWithHeadlines.refreshHeader(ctx.cols - 6)
    handles.push(collapsedWithHeadlines)
    root.add(collapsedWithHeadlines.box)

    // 3. Active live-streaming thinking block
    if (ctx.args.showStreaming !== false) {
      const streamingBlock = createPsionicThinkingBlock(ctx.renderer, thinkingStyle, ctx.theme, {
        idPrefix: "think-streaming",
        content:
          "## Probing Terminal Capabilities\nChecking `XTVERSION` + `DEC 2026` synchronized output support before mounting split-footer...",
        finalized: false,
        streaming: true,
        startedAt: 1_700_000_000_000,
        now: () => 1_700_000_002_300,
        reasoningTokens: 94,
        initialOpen: true,
        liveTimerIntervalMs: 0
      })
      handles.push(streamingBlock)
      root.add(streamingBlock.box)
    }

    // 4. Safety-redacted non-expandable thinking placeholder
    if (ctx.args.showRedacted !== false) {
      const redactedBlock = createPsionicRedactedThinkingBlock(
        ctx.renderer,
        thinkingStyle,
        ctx.theme,
        {
          idPrefix: "think-redacted",
          elapsedMs: 1_500,
          liveTimerIntervalMs: 0
        }
      )
      handles.push(redactedBlock)
      root.add(redactedBlock.box)
    }

    ctx.renderer.root.add(root)

    return {
      onKey: (key) => {
        if (key.key === "Enter" || key.key === " ") {
          primary.toggle()
        }
      },
      onRowClick: () => {
        primary.toggle()
      },
      dispose: () => {
        for (const h of handles) h.dispose()
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 7. Diff & Code Preview (Unified & Split Word-Level Diff + Read Preview + File Tools)
// ---------------------------------------------------------------------------

interface DiffAndCodeSceneArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly viewMode: DiffViewMode
  readonly showcaseSection: "all" | "patch-diff" | "code-preview" | "file-tools"
}

const SAMPLE_UNIFIED_PATCH = `--- a/src/tui/theme.ts
+++ b/src/tui/theme.ts
@@ -48,7 +48,8 @@ export function resolveThemePreset(
-  const fallback = PSIONIC_DARK_THEME
-  return clampThemeToColorDepth(fallback, "ansi256")
+  const resolved = preset === "light" ? LIGHT_PSIONIC_THEME : PSIONIC_DARK_THEME
+  const depth = detectTerminalColorDepth()
+  return clampThemeToColorDepth(resolved, depth)
 }`

const SAMPLE_READ_PREVIEW_CODE = `export function computeContextBudget(usedTokens: number, limitTokens: number): {
  readonly ratio: number
  readonly shouldCompact: boolean
} {
  const ratio = limitTokens > 0 ? Math.min(1, usedTokens / limitTokens) : 0
  return { ratio, shouldCompact: ratio >= 0.8 }
}`

const diffAndCodeScene: TuiSceneDefinition<DiffAndCodeSceneArgs> = {
  id: "tui-diff-and-code",
  title: "Myers Word-Level Diff, Code Preview & File Tool Renderers",
  defaultArgs: {
    theme: "darklit",
    cols: 112,
    rows: 36,
    viewMode: "unified",
    showcaseSection: "all"
  },
  resolveSize: (args) => ({
    cols: clampNum(args.cols, 112, 64, 148),
    rows: clampNum(args.rows, 36, 18, 56)
  }),
  mount: (ctx) => {
    const view: DiffViewMode = ctx.args.viewMode === "split" ? "split" : "unified"
    const section =
      ctx.args.showcaseSection === "patch-diff" ||
      ctx.args.showcaseSection === "code-preview" ||
      ctx.args.showcaseSection === "file-tools"
        ? ctx.args.showcaseSection
        : "all"

    const disposers: Array<() => void> = []
    const root = makeRootStageBox(ctx.renderer, ctx.theme, "scene-diff-and-code")

    if (section === "all" || section === "patch-diff") {
      root.add(
        makeSectionDivider(
          ctx.renderer,
          ctx.theme,
          "Patch & Word-Level Myers Diff",
          `view=${view} · cols=${ctx.cols}`
        )
      )
      const patchNode = createPatchDiffRenderable(ctx.renderer, ctx.theme, SAMPLE_UNIFIED_PATCH, {
        view,
        filePath: "src/tui/theme.ts",
        language: "typescript",
        showLineNumbers: true,
        viewportWidth: ctx.cols - 4
      })
      if (patchNode.virtualDiff) {
        const vd = patchNode.virtualDiff
        disposers.push(() => vd.dispose())
      }
      root.add(patchNode)

      // Classified word-level diff block with summary header
      const classified = parseUnifiedGitDiffLines(SAMPLE_UNIFIED_PATCH.split("\n"))
      if (section === "patch-diff") {
        const blockNode = createDiffBlockRenderable(ctx.renderer, ctx.theme, classified, {
          view,
          filePath: "src/tui/theme.ts",
          language: "typescript",
          showSummary: true,
          viewportWidth: ctx.cols - 6
        })
        root.add(blockNode)
      }
    }

    if (section === "all" || section === "code-preview") {
      root.add(
        makeSectionDivider(
          ctx.renderer,
          ctx.theme,
          "Line-Numbered Code Preview (createReadCodePreviewRenderable)",
          "src/chat/compaction.ts:42"
        )
      )
      const previewNode = createReadCodePreviewRenderable(
        ctx.renderer,
        ctx.theme,
        {
          content: SAMPLE_READ_PREVIEW_CODE,
          filePath: "src/chat/compaction.ts",
          filetype: "typescript",
          startLine: 42
        },
        { indentLeft: 2 }
      )
      if (previewNode) {
        root.add(previewNode)
      }
    }

    if (section === "all" || section === "file-tools") {
      root.add(
        makeSectionDivider(
          ctx.renderer,
          ctx.theme,
          "File Mutation Tool Renderers (Edit, Write & Coalesced Group)",
          "3-state cards"
        )
      )
      const toolCtx: ToolRenderContext = {
        theme: ctx.theme,
        verbose: false,
        expansionMode: "preview",
        cwd: "/Users/dev/work/openagents/apps/psionic-code",
        maxWidth: ctx.cols - 4
      }

      // Coalesced multi-hunk Edit group on same file
      const adjacentEdits: ReadonlyArray<ToolRenderInput> = [
        {
          id: "edit_a",
          name: "Edit",
          state: "success",
          outcome: "ok",
          durationMs: 19,
          rawArgs: JSON.stringify({
            file_path: "src/tui/layout.ts",
            old_string: "export const NARROW_FOOTER_COLUMNS = 76",
            new_string: "export const NARROW_FOOTER_COLUMNS = 80"
          })
        },
        {
          id: "edit_b",
          name: "Edit",
          state: "success",
          outcome: "ok",
          durationMs: 23,
          rawArgs: JSON.stringify({
            file_path: "src/tui/layout.ts",
            old_string: "export const SHORT_TERMINAL_ROWS = 20",
            new_string: "export const SHORT_TERMINAL_ROWS = 24"
          })
        }
      ]
      const coalesced = coalesceAdjacentFileEdits(
        adjacentEdits,
        "/Users/dev/work/openagents/apps/psionic-code",
        "turn_1"
      )
      for (const item of coalesced) {
        const plan =
          item.kind === "coalesced-edit"
            ? renderCoalescedEditGroup(item.group, toolCtx)
            : renderEditTool(item.call, toolCtx)
        const card = createToolCallRenderable(ctx.renderer, plan, ctx.theme, {
          expansionMode: "preview"
        })
        if (card) root.add(card)
      }

      // Standalone Write tool + structured inline diff verification
      const structured = buildStructuredInlineDiffFromToolArgs(
        "Edit",
        adjacentEdits[0]!.rawArgs ?? "{}"
      )
      const writePlan = renderWriteTool(
        {
          id: "write_1",
          name: "Write",
          state: "success",
          outcome: "ok",
          durationMs: 31,
          rawArgs: JSON.stringify({
            file_path: "src/tui/virtualSnapshots.d.ts",
            content:
              'import type { TuiCapturedFrame } from "@openagentsinc/ui"\ndeclare module "virtual:oa-tui-snapshots" {\n  export const tuiSnapshots: Record<string, TuiCapturedFrame>\n}\n'
          }),
          summary: structured ? `verified (${structured.addedLines} add)` : undefined
        },
        { ...toolCtx, expansionMode: section === "file-tools" ? "preview" : "collapsed" }
      )
      const writeCard = createToolCallRenderable(ctx.renderer, writePlan, ctx.theme, {
        expansionMode: section === "file-tools" ? "preview" : "collapsed"
      })
      if (writeCard) root.add(writeCard)
    }

    ctx.renderer.root.add(root)
    return {
      dispose: () => {
        for (const fn of disposers) fn()
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 8. Markdown & 2D Unicode LaTeX Math (Headings, Lists, [Copy] Code, Responsive Tables & Math)
// ---------------------------------------------------------------------------

interface MarkdownAndMathSceneArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly focusMode: "all" | "markdown-and-tables" | "latex-math"
}

const MarkdownSample = `## Psionic Markdown & Responsive Tables
- Semantic **headings**, *emphasis*, inline \`CodeSpan\`, and math: $E = \\hbar\\omega$, $\\nabla \\cdot \\mathbf{B} = 0$, $\\alpha_k \\in \\mathbb{R}^n$.
- Code blocks include a clickable \`[${PSIONIC_CODE_COPY_LABEL.trim()}]\` badge in the top-right border:

\`\`\`ts
export const scoreCandidate = (latencyMs: number, passRate: number): number =>
  Math.round((passRate * 1000) / Math.max(1, Math.sqrt(latencyMs)))
\`\`\`

| Subsystem | Render Target | Complexity | Fallback Behavior |
| :--- | :--- | :--- | :--- |
| Markdown Tables | Unicode Box Grid | O(R * C) | Vertical key-value cards < 68 cols |
| LaTeX Display | 2D Cell Matrix | O(N) AST | Source code card on parse error |`

const LatexFencedSample = `### Display Equations (\`createLatexCodeBlockRenderer\` + \`renderLatex\`)
\`\`\`latex
\\int_{0}^{\\infty} \\frac{\\sin(x)}{x}\\,dx = \\frac{\\pi}{2}, \\quad A = \\begin{pmatrix} \\lambda_1 & -\\omega \\\\ \\omega & \\lambda_2 \\end{pmatrix}, \\quad \\sum_{k=1}^{n} k^2 = \\frac{n(n+1)(2n+1)}{6}
\`\`\``

const markdownAndMathScene: TuiSceneDefinition<MarkdownAndMathSceneArgs> = {
  id: "tui-markdown-and-math",
  title: "Psionic Markdown, Responsive Tables & 2D Unicode LaTeX",
  defaultArgs: {
    theme: "darklit",
    cols: 104,
    rows: 36,
    focusMode: "all"
  },
  resolveSize: (args) => ({
    cols: clampNum(args.cols, 104, 52, 140),
    rows: clampNum(args.rows, 36, 18, 54)
  }),
  mount: (ctx) => {
    const syntaxStyle = createPsionicSyntaxStyle(ctx.renderer.nativeScene, ctx.theme)
    const mode =
      ctx.args.focusMode === "markdown-and-tables" || ctx.args.focusMode === "latex-math"
        ? ctx.args.focusMode
        : "all"

    const tableUsesVertical = shouldUseVerticalTableFallback({
      headers: ["Subsystem", "Render Target", "Complexity", "Fallback Behavior"],
      rows: [["Markdown Tables", "Unicode Box Grid", "O(R * C)", "Vertical key-value cards < 68 cols"]],
      terminalWidth: ctx.cols - 4
    })

    const root = makeRootStageBox(ctx.renderer, ctx.theme, "scene-markdown-math")
    root.add(
      makeSectionDivider(
        ctx.renderer,
        ctx.theme,
        "Psionic Markdown & 2D Unicode Math",
        `cols=${ctx.cols} · table=${tableUsesVertical ? "vertical-kv" : "wide-grid"}`
      )
    )

    if (mode === "all" || mode === "markdown-and-tables") {
      const md = createPsionicMarkdownRenderable(ctx.renderer, syntaxStyle, ctx.theme, {
        content: MarkdownSample,
        streaming: false,
        enableLatex: true,
        enableCodeCopyButton: true
      })
      root.add(md)
    }

    if (mode === "all" || mode === "latex-math") {
      const latexPalette = (): LatexOptions => ({
        text: ctx.theme.text.primary,
        subdued: ctx.theme.text.muted
      })
      const latexRenderer = createLatexCodeBlockRenderer(ctx.renderer, latexPalette)
      const mathMd = createPsionicMarkdownRenderable(ctx.renderer, syntaxStyle, ctx.theme, {
        content: LatexFencedSample,
        streaming: false,
        enableLatex: true,
        codeBlockRenderers: { latex: latexRenderer }
      })
      root.add(mathMd)

      // Direct renderLatex() 2D layout inspection (Gaussian + Cauchy-Schwarz)
      const directFormula = "\\mathcal{Z} = \\int_{-\\infty}^{\\infty} e^{-\\frac{x^2}{2\\sigma^2}}\\,dx = \\sqrt{2\\pi}\\,\\sigma"
      const layout = renderLatex(directFormula)
      const renderedText = renderLatexToString(directFormula)
      const directBox = new BoxRenderable(ctx.renderer, {
        width: "100%",
        border: true,
        borderStyle: "rounded",
        borderColor: ctx.theme.border.subtle,
        paddingLeft: 2,
        paddingRight: 2,
        flexDirection: "column"
      })
      directBox.add(
        new TextRenderable(ctx.renderer, {
          content: t`${fg(ctx.theme.text.muted)(`Direct renderLatex() grid (${layout.width}×${layout.height} cells, baseline=${layout.baseline}):`)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
      directBox.add(
        new TextRenderable(ctx.renderer, {
          content: renderedText,
          fg: ctx.theme.syntax.type,
          width: "100%",
          height: layout.height,
          wrapMode: "none"
        })
      )
      root.add(directBox)
    }

    ctx.renderer.root.add(root)
  }
}

// ---------------------------------------------------------------------------
// 9. Merman Terminal Diagrams (8 Selectable Mermaid Diagram Kinds)
// ---------------------------------------------------------------------------

export type MermanDiagramSceneKind =
  | "flowchart"
  | "sequence"
  | "state"
  | "gantt"
  | "gitgraph"
  | "pie"
  | "timeline"
  | "xychart"

interface MermanDiagramSceneArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly diagramType: MermanDiagramSceneKind
  readonly compact: boolean
}

const MERMAN_DIAGRAM_SOURCES: Readonly<Record<MermanDiagramSceneKind, { readonly label: string; readonly source: string }>> = {
  flowchart: {
    label: "Flowchart (Orthogonal Box & Edge Routing)",
    source: `flowchart LR
  Prompt([User Prompt]) --> Gate{Policy Gate}
  Gate -->|allow| Runner[Tool Runner]
  Gate -->|ask| Modal[[Approval Modal]]
  Modal --> Runner
  Runner --> Frame[(OpenTUI Frame)]`
  },
  sequence: {
    label: "Sequence Diagram (Actor Lifelines & Activations)",
    source: `sequenceDiagram
  autonumber
  participant U as Operator
  participant T as PsionicTUI
  participant E as TurnEngine
  U->>T: Submit prompt ($skill + @file)
  activate T
  T->>E: dispatchTurn(generation=1)
  E-->>T: thinking + tool_call(Edit)
  T-->>U: Live Myers diff + HUD tok/s
  deactivate T`
  },
  state: {
    label: "State Machine (Turn Lifecycle Guard)",
    source: `stateDiagram-v2
  direction LR
  [*] --> Idle
  Idle --> Dispatching : beginDispatch()
  Dispatching --> Running : markRunning()
  Running --> AwaitingApproval : requiresApproval
  AwaitingApproval --> Running : allow
  Running --> Idle : completeTurn()`
  },
  gantt: {
    label: "Gantt Schedule (Parallel Wave Execution)",
    source: `gantt
  title Psionic Turn Execution Timeline
  dateFormat YYYY-MM-DD
  section Context
  Load AGENTS.md & Skills :done, c1, 2026-12-01, 2d
  Fuzzy @file Indexing :done, c2, after c1, 2d
  section Execution
  Parallel Read Burst :active, e1, 2026-12-05, 3d
  Myers Patch & Verify :crit, e2, after e1, 2d`
  },
  gitgraph: {
    label: "GitGraph (Worktree Branch & Merge Topology)",
    source: `gitGraph
  commit id: "base-01"
  branch feat/tui-scenes
  checkout feat/tui-scenes
  commit id: "merman-grid"
  commit id: "latex-2d"
  checkout main
  commit id: "hud-meter"
  merge feat/tui-scenes id: "release-v0.9"`
  },
  timeline: {
    label: "Timeline (Session Milestone Spine)",
    source: `timeline
  title Psionic TUI Evolution
  section Foundation
    Phase 1 : OKLCH Palettes : DEC 2026 Sync
  section Renderers
    Phase 2 : Myers Diff : 2D LaTeX : Merman Grids
  section Runtime
    Phase 3 : Sticky Split-Footer : Subagent Tree`
  },
  pie: {
    label: "Pie Chart (Context Window Token Breakdown — Fenced Fallback)",
    source: `pie title Context Window Allocation (64k tok)
  "System & Skills" : 18
  "File Read Cache" : 42
  "Tool Outputs" : 25
  "Conversation Turns" : 15`
  },
  xychart: {
    label: "XY Chart (Decode Throughput tok/s — Fenced Fallback)",
    source: `xychart-beta
  title "Streaming Decode Throughput (tok/s)"
  x-axis [R1, R2, R3, R4, R5]
  y-axis "Tokens/sec" 0 --> 140
  bar [82, 96, 118, 112, 129]`
  }
}

const mermanDiagramsScene: TuiSceneDefinition<MermanDiagramSceneArgs> = {
  id: "tui-merman-diagrams",
  title: "Merman Terminal Mermaid Diagrams",
  defaultArgs: {
    theme: "darklit",
    cols: 112,
    rows: 28,
    diagramType: "flowchart",
    compact: true
  },
  resolveSize: (args) => ({
    cols: clampNum(args.cols, 112, 68, 148),
    rows: clampNum(args.rows, 28, 16, 48)
  }),
  mount: (ctx) => {
    const syntaxStyle = createPsionicSyntaxStyle(ctx.renderer.nativeScene, ctx.theme)
    const rawKind = ctx.args.diagramType
    const diagramType: MermanDiagramSceneKind =
      rawKind === "sequence" ||
      rawKind === "state" ||
      rawKind === "gantt" ||
      rawKind === "gitgraph" ||
      rawKind === "pie" ||
      rawKind === "timeline" ||
      rawKind === "xychart"
        ? rawKind
        : "flowchart"

    const spec = MERMAN_DIAGRAM_SOURCES[diagramType]
    const detected = detectMermaidDiagram(spec.source)
    const compact = ctx.args.compact !== false

    const root = makeRootStageBox(ctx.renderer, ctx.theme, "scene-merman-diagrams")
    root.add(
      makeSectionDivider(
        ctx.renderer,
        ctx.theme,
        spec.label,
        detected ? `merman=${detected} (2D unicode grid)` : "merman=code-card fallback"
      )
    )

    const mermaidCodeRenderer = createMermaidCodeBlockRenderer(ctx.renderer, () => ({
      compact,
      layoutMaxWidth: Math.max(48, ctx.cols - 6)
    }))

    const md = createPsionicMarkdownRenderable(ctx.renderer, syntaxStyle, ctx.theme, {
      content: `\`\`\`mermaid\n${spec.source}\n\`\`\``,
      streaming: false,
      enableMermaid: true,
      mermaidOptions: {
        compact,
        layoutMaxWidth: Math.max(48, ctx.cols - 6)
      },
      codeBlockRenderers: detected ? undefined : { mermaid: mermaidCodeRenderer }
    })
    root.add(md)
    ctx.renderer.root.add(root)
  }
}

// ---------------------------------------------------------------------------
// 10. Tool & Subagent Renderers (Burst Group, Shell, Agent/Tasks, Web/MCP/LSP, Question & SubagentView)
// ---------------------------------------------------------------------------

type ToolShowcaseCategory =
  | "all"
  | "burst-and-shell"
  | "agent-and-tasks"
  | "web-mcp-lsp"
  | "question-and-subagent"

interface ToolAndSubagentSceneArgs extends Record<string, unknown> {
  readonly theme: string
  readonly cols: number
  readonly rows: number
  readonly category: ToolShowcaseCategory
  readonly expansionMode: ToolExpansionMode
}

const toolAndSubagentRenderersScene: TuiSceneDefinition<ToolAndSubagentSceneArgs> = {
  id: "tui-tool-and-subagent-renderers",
  title: "Tool Call Cards, Burst Grouping & Subagent Transcript",
  defaultArgs: {
    theme: "darklit",
    cols: 112,
    rows: 42,
    category: "all",
    expansionMode: "preview"
  },
  resolveSize: (args) => ({
    cols: clampNum(args.cols, 112, 64, 148),
    rows: clampNum(args.rows, 42, 22, 62)
  }),
  mount: (ctx) => {
    const syntaxStyle = createPsionicSyntaxStyle(ctx.renderer.nativeScene, ctx.theme)
    const thinkingStyle = createPsionicThinkingSyntaxStyle(ctx.renderer.nativeScene, ctx.theme)
    const category: ToolShowcaseCategory =
      ctx.args.category === "burst-and-shell" ||
      ctx.args.category === "agent-and-tasks" ||
      ctx.args.category === "web-mcp-lsp" ||
      ctx.args.category === "question-and-subagent"
        ? ctx.args.category
        : "all"
    const expansionMode: ToolExpansionMode =
      ctx.args.expansionMode === "collapsed" || ctx.args.expansionMode === "expanded"
        ? ctx.args.expansionMode
        : "preview"

    const toolCtx: ToolRenderContext = {
      theme: ctx.theme,
      verbose: expansionMode === "expanded",
      expansionMode,
      cwd: "/Users/dev/work/openagents/apps/psionic-code",
      maxWidth: ctx.cols - 4
    }

    const root = makeRootStageBox(ctx.renderer, ctx.theme, "scene-tool-renderers")
    root.add(
      makeSectionDivider(
        ctx.renderer,
        ctx.theme,
        "Tool & Subagent Renderer Suite",
        `category=${category} · mode=${expansionMode}`
      )
    )

    // A. Collapsed Read/Search Burst + Bash + Search
    if (category === "all" || category === "burst-and-shell") {
      const burst = new CollapsedReadSearchGroup({ id: "demo-burst-1", debounceMs: 0 })
      burst.addCall({
        id: "r1",
        name: "Read",
        state: "success",
        outcome: "ok",
        durationMs: 12,
        rawArgs: JSON.stringify({ file_path: "src/tui/workerTypes.ts" }),
        readInfo: { filePath: "src/tui/workerTypes.ts", linesRead: 116, totalLines: 116 }
      })
      burst.addCall({
        id: "r2",
        name: "Read",
        state: "success",
        outcome: "ok",
        durationMs: 15,
        rawArgs: JSON.stringify({ file_path: "src/tui/frameCodec.ts" }),
        readInfo: { filePath: "src/tui/frameCodec.ts", linesRead: 90, totalLines: 90 }
      })
      burst.addCall({
        id: "g1",
        name: "Grep",
        state: "success",
        outcome: "ok",
        durationMs: 28,
        rawArgs: JSON.stringify({ pattern: "createToolCallRenderable", path: "src/tui" }),
        preview: "4 matches across 2 files"
      })
      root.add(
        createCollapsedReadSearchGroupRenderable(ctx.renderer, burst, toolCtx, {
          expansionMode: category === "all" ? "collapsed" : expansionMode
        })
      )

      const bashPlan = renderBashTool(
        {
          id: "bash_1",
          name: "Bash",
          state: "success",
          outcome: "ok",
          exitCode: 0,
          durationMs: 410,
          rawArgs: JSON.stringify({
            command: "bun test src/tui/renderers/burstAndRenderables.test.ts",
            description: "Run burst renderer unit tests"
          }),
          stdout: "✓ burstAndRenderables > collapses consecutive Read + Grep calls [14ms]\n✓ 18 pass, 0 fail"
        },
        toolCtx
      )
      const bashCard = createToolCallRenderable(ctx.renderer, bashPlan, ctx.theme, { expansionMode })
      if (bashCard) root.add(bashCard)

      if (category === "burst-and-shell") {
        const searchPlan = renderSearchTool(
          {
            id: "grep_standalone",
            name: "Grep",
            state: "success",
            outcome: "ok",
            durationMs: 34,
            rawArgs: JSON.stringify({ pattern: "StickyFooterController", path: "src/tui" }),
            output: "src/tui/splitFooter/stickyFooter.ts:81: export class StickyFooterController\nsrc/tui/chatApp.ts:612: const sticky = new StickyFooterController(...)"
          },
          toolCtx
        )
        const searchCard = createToolCallRenderable(ctx.renderer, searchPlan, ctx.theme, { expansionMode })
        if (searchCard) root.add(searchCard)
      }
    }

    // B. Agent inline tree + Skill + Cron + Worktree
    if (category === "all" || category === "agent-and-tasks") {
      const agentPlan = renderAgentTool(
        {
          id: "agent_1",
          name: "Agent",
          state: "running",
          elapsedMs: 4_800,
          rawArgs: JSON.stringify({
            subagent_type: "explore",
            description: "Audit TUI modal keybindings & focus restoration"
          }),
          agentTree: {
            agentType: "explore",
            label: "Audit TUI modal keybindings & focus restoration",
            model: "deepseek-v4",
            toolUses: 5,
            tokens: 8_420,
            recentTools: [
              { id: "nt1", name: "Grep", summary: "ModalKeyInput in src/tui", state: "success", durationMs: 22 },
              { id: "nt2", name: "Read", summary: "src/tui/modalPrimitives.ts", state: "running" }
            ]
          }
        },
        toolCtx
      )
      const agentCard = createToolCallRenderable(ctx.renderer, agentPlan, ctx.theme, { expansionMode })
      if (agentCard) root.add(agentCard)

      if (category === "agent-and-tasks") {
        for (const plan of [
          renderSkillTool(
            {
              id: "skill_1",
              name: "Skill",
              state: "success",
              outcome: "ok",
              durationMs: 8,
              rawArgs: JSON.stringify({ skill: "tdd-workflow" }),
              output: "Loaded skill 'tdd-workflow' (1,840 chars)"
            },
            toolCtx
          ),
          renderCronTool(
            {
              id: "cron_1",
              name: "CronCreate",
              state: "success",
              outcome: "ok",
              rawArgs: JSON.stringify({ cron: "*/15 * * * *", prompt: "Check CI build health" }),
              output: JSON.stringify({ id: "cron_ci_15m", schedule: "*/15 * * * *", status: "scheduled" })
            },
            toolCtx
          ),
          renderWorktreeTool(
            {
              id: "wt_1",
              name: "EnterWorktree",
              state: "success",
              outcome: "ok",
              rawArgs: JSON.stringify({ name: "wt-tui-verify" }),
              output: JSON.stringify({ worktreePath: "/tmp/wt-tui-verify", branch: "wt/tui-verify" })
            },
            toolCtx
          )
        ]) {
          const node = createToolCallRenderable(ctx.renderer, plan, ctx.theme, { expansionMode })
          if (node) root.add(node)
        }
      }
    }

    // C. WebSearch, WebFetch, MCP & LSP
    if (category === "all" || category === "web-mcp-lsp") {
      const mcpPlan = renderMcpTool(
        {
          id: "mcp_1",
          name: "mcp__linear__list_issues",
          state: "success",
          outcome: "ok",
          durationMs: 185,
          rawArgs: JSON.stringify({ team: "TUI", state: "In Progress" }),
          mcpInfo: {
            serverName: "linear",
            toolName: "list_issues",
            estimatedTokens: 320
          },
          output: "OA-412 Wire real Psionic TUI scenes into Storybook\nOA-415 Snapshot regression harness"
        },
        toolCtx
      )
      const mcpCard = createToolCallRenderable(ctx.renderer, mcpPlan, ctx.theme, { expansionMode })
      if (mcpCard) root.add(mcpCard)

      if (category === "web-mcp-lsp") {
        for (const plan of [
          renderWebSearchTool(
            {
              id: "ws_1",
              name: "WebSearch",
              state: "success",
              outcome: "ok",
              durationMs: 620,
              webSearchInfo: {
                query: "DEC private mode 2026 synchronized terminal output",
                resultCount: 2,
                results: [
                  { title: "Synchronized Output Specification", url: "https://contour-terminal.org/vt-extensions/synchronized-output/" },
                  { title: "Terminal Capability Probing Notes", url: "https://openagents.com/docs/terminal-sync" }
                ]
              }
            },
            toolCtx
          ),
          renderWebFetchTool(
            {
              id: "wf_1",
              name: "WebFetch",
              state: "success",
              outcome: "ok",
              durationMs: 310,
              webFetchInfo: {
                url: "https://openagents.com/docs/terminal-sync",
                statusCode: 200,
                statusText: "OK",
                byteSize: 14_820
              }
            },
            toolCtx
          ),
          renderLspTool(
            {
              id: "lsp_1",
              name: "LSP",
              state: "success",
              outcome: "ok",
              durationMs: 19,
              lspInfo: {
                operation: "references",
                symbol: "TuiSceneDefinition",
                filePath: "apps/storybook/src/tui/workerTypes.ts",
                line: 36,
                matchCount: 14,
                fileCount: 4
              }
            },
            toolCtx
          )
        ]) {
          const node = createToolCallRenderable(ctx.renderer, plan, ctx.theme, { expansionMode })
          if (node) root.add(node)
        }
      }
    }

    // D. AskUserQuestion + Subagent Coordinator Panel & SubagentChat View
    if (category === "all" || category === "question-and-subagent") {
      const questionPlan = renderAskUserQuestionTool(
        {
          id: "ask_1",
          name: "AskUserQuestion",
          state: "success",
          outcome: "ok",
          questionInfo: {
            answers: [
              { question: "Diff layout", answer: "Unified Myers word-level diff" },
              { question: "Theme preset", answer: "Darklit (#000000 pure black)" }
            ]
          }
        },
        toolCtx
      )
      const qCard = createToolCallRenderable(ctx.renderer, questionPlan, ctx.theme, { expansionMode })
      if (qCard) root.add(qCard)

      const subRecord: SubagentRecordView = {
        id: makeAgentId("sub_explore_01"),
        taskId: makeTaskId("task_01"),
        subagentType: "explore",
        description: "Verify TUI renderer exports",
        purposeSummary: "Verify TUI renderer exports",
        activitySummary: "Checked 6 renderer modules",
        prompt: "Inspect src/tui/renderers/ and confirm every tool renderer returns a deterministic ToolRenderPlan.",
        model: "deepseek-v4",
        startTime: 1_700_000_000_000,
        endTime: 1_700_000_004_200,
        status: "completed",
        progressSummary: "Verified 14 tool renderers",
        toolCount: 6,
        tokenCount: 5_240,
        dismissed: false,
        entries: [
          {
            kind: "prompt",
            text: "Inspect src/tui/renderers/ and confirm every tool renderer returns a ToolRenderPlan."
          },
          {
            kind: "thinking",
            text: "## Scanning Renderer Registry\nChecking `defaultToolRendererRegistry` mappings.",
            startedAt: 1_700_000_000_100,
            elapsedMs: 1_100,
            finalized: true
          },
          {
            kind: "tool",
            id: makeToolCallId("sub_tc_1"),
            name: "Read",
            summary: "src/tui/renderers/registry.ts",
            status: "ok",
            preview: "212 lines · 14 registered tool handlers",
            durationMs: 14
          },
          {
            kind: "reply",
            text: "Confirmed all **14 tool handlers** in `registry.ts` produce deterministic `ToolRenderPlan` trees.",
            streaming: false
          }
        ]
      }

      const subPanelBox = new BoxRenderable(ctx.renderer, {
        width: "100%",
        border: ["top"],
        borderStyle: "single",
        borderColor: ctx.theme.border.subtle,
        flexDirection: "column"
      })
      renderSubagentPanel(ctx.renderer, subPanelBox, ctx.theme, {
        records: [subRecord],
        selectedIndex: 1,
        viewingSubagentId: subRecord.id,
        maxWidth: ctx.cols - 4,
        nowMs: 1_700_000_004_500,
        onSelectMain: () => {},
        onSelectSubagent: () => {}
      })
      root.add(subPanelBox)

      const subChatScroll = new ScrollBoxRenderable(ctx.renderer, {
        width: "100%",
        flexGrow: 1,
        minHeight: 8,
        border: true,
        borderStyle: "rounded",
        borderColor: ctx.theme.border.subtle,
        paddingLeft: 1,
        paddingRight: 1,
        flexDirection: "column"
      })
      renderSubagentChat(
        ctx.renderer,
        subChatScroll,
        syntaxStyle,
        ctx.theme,
        subRecord,
        thinkingStyle
      )
      root.add(subChatScroll)
    }

    ctx.renderer.root.add(root)
  }
}

// ---------------------------------------------------------------------------
// Exported Slice 1 Scene Catalog
// ---------------------------------------------------------------------------

const normalizeScene = <TArgs extends Record<string, unknown>>(
  scene: TuiSceneDefinition<TArgs>
): TuiSceneDefinition<TArgs> => ({
  ...scene,
  mount: (ctx) =>
    scene.mount({
      ...ctx,
      theme: resolveTokensFromContext(ctx.theme, ctx.themeName)
    })
})

export const shellAndTranscriptScenes: ReadonlyArray<TuiSceneDefinition<any>> = [
  normalizeScene(foundationsThemesScene),
  normalizeScene(welcomeCardScene),
  normalizeScene(hudChromeScene),
  normalizeScene(splitFooterOverlaysScene),
  normalizeScene(fullSessionScene),
  normalizeScene(thinkingBlockScene),
  normalizeScene(diffAndCodeScene),
  normalizeScene(markdownAndMathScene),
  normalizeScene(mermanDiagramsScene),
  normalizeScene(toolAndSubagentRenderersScene)
]
