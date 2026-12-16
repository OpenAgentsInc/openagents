/**
 * Layer 7 — Responsive 2-Column `WelcomeCard` & Startup `StatusNotices`.
 *
 * Adapts cleanly between:
 * - Wide terminals (`cols >= 80`): 2-column bordered welcome card with Psionic `Ψ`
 *   emblem, local Psionic model + loopback endpoint, workspace + git branch on the left,
 *   and recent project sessions + quick tips on the right.
 * - Narrow terminals (`cols < 80`): clean single-column stacked layout with zero clipping.
 * - Startup `StatusNotices`: actionable local health notices (`$HOME` workspace warning,
 *   large instruction files, malformed settings, untrusted workspace, MCP failures,
 *   opt-in sandbox status). Strictly local diagnostics only.
 */
import path from "node:path"
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import { LARGE_INSTRUCTION_ADVISORY_CHARS } from "../chat/instructions.ts"
import type { SavedSessionSummary } from "../chat/transcript.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"
import {
  PSIONIC_EMBLEM_LINES,
  PSIONIC_GLYPHS,
  formatCompactTokenCount,
  formatDisplayPath
} from "./layout.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export const WELCOME_CARD_WIDE_MIN_COLS = 80

export type WelcomeCardLayoutMode = "wide" | "narrow"

export type WelcomeNoticeSeverity = "info" | "warning" | "error"

export interface WelcomeStatusNotice {
  readonly code:
    | "home_dir_workspace"
    | "large_instructions"
    | "invalid_settings"
    | "untrusted_workspace"
    | "mcp_failures"
    | "sandbox_active"
    | "custom"
  readonly severity: WelcomeNoticeSeverity
  readonly message: string
  readonly hint?: string | undefined
}

export interface WelcomeRecentSession {
  readonly sessionId: string
  readonly updatedAt: string
  readonly firstPrompt: string
  readonly turns: number
  readonly model?: string | undefined
}

export interface WelcomeCardInput {
  readonly version?: string | undefined
  readonly modelName: string
  readonly endpointUrl: string
  readonly reasoningEffort?: string | undefined
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly gitBranch?: string | undefined
  readonly worktreeName?: string | undefined
  readonly recentSessions?: ReadonlyArray<WelcomeRecentSession | SavedSessionSummary> | undefined
  readonly tips?: ReadonlyArray<string> | undefined
  readonly statusNotices?: ReadonlyArray<WelcomeStatusNotice> | undefined
  readonly nowMs?: number | undefined
}

export interface WelcomeCardComputedLayout {
  readonly mode: WelcomeCardLayoutMode
  readonly cols: number
  readonly titleLine: string
  readonly modelLine: string
  readonly endpointLine: string
  readonly workspaceLine: string
  readonly branchLine?: string | undefined
  readonly recentLines: ReadonlyArray<string>
  readonly tipLines: ReadonlyArray<string>
  readonly notices: ReadonlyArray<WelcomeStatusNotice>
}

export const DEFAULT_WELCOME_TIPS: ReadonlyArray<string> = [
  "Type /help or ? for keyboard shortcuts & slash commands",
  "Use !cmd to run an inline bash command into context",
  "Press Shift+Tab to cycle permission modes · Ctrl+O for full tool output"
] as const

export function formatRelativeTime(isoTimestamp: string, nowMs: number = Date.now()): string {
  const parsed = Date.parse(isoTimestamp)
  if (!Number.isFinite(parsed)) return ""
  const deltaSec = Math.max(0, Math.floor((nowMs - parsed) / 1000))
  if (deltaSec < 45) return "just now"
  if (deltaSec < 3600) return `${Math.floor(deltaSec / 60)}m ago`
  if (deltaSec < 86_400) return `${Math.floor(deltaSec / 3600)}h ago`
  return `${Math.floor(deltaSec / 86_400)}d ago`
}

function truncateLine(text: string, maxLen: number): string {
  if (maxLen <= 1) return ""
  if (text.length <= maxLen) return text
  return `${text.slice(0, maxLen - 1)}…`
}

/**
 * Build local startup `StatusNotices` (strictly local diagnostics only).
 */
export function buildStartupStatusNotices(options: {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly totalInstructionChars?: number | undefined
  readonly invalidSettingsCount?: number | undefined
  readonly untrustedWorkspaceWarning?: string | undefined
  readonly failedMcpServers?: number | undefined
  readonly hostShellSandboxEnabled?: boolean | undefined
}): ReadonlyArray<WelcomeStatusNotice> {
  const notices: Array<WelcomeStatusNotice> = []

  if (options.homeDir && path.resolve(options.cwd) === path.resolve(options.homeDir)) {
    notices.push({
      code: "home_dir_workspace",
      severity: "warning",
      message: "Running in your home directory ($HOME).",
      hint: "Open a project folder so file searches and AGENTS.md stay scoped."
    })
  }

  if (
    options.totalInstructionChars !== undefined &&
    options.totalInstructionChars >= LARGE_INSTRUCTION_ADVISORY_CHARS
  ) {
    const estTokens = Math.ceil(options.totalInstructionChars / 4)
    notices.push({
      code: "large_instructions",
      severity: "warning",
      message: `Large instruction files loaded (~${formatCompactTokenCount(estTokens)} tok).`,
      hint: "Run /memory to inspect or trim AGENTS.md / CLAUDE.md."
    })
  }

  if ((options.invalidSettingsCount ?? 0) > 0) {
    const n = options.invalidSettingsCount!
    notices.push({
      code: "invalid_settings",
      severity: "error",
      message: `${n} settings ${n === 1 ? "file has" : "files have"} JSON/schema errors.`,
      hint: "Run /doctor or edit your settings file to resolve."
    })
  }

  if (options.untrustedWorkspaceWarning) {
    notices.push({
      code: "untrusted_workspace",
      severity: "warning",
      message: options.untrustedWorkspaceWarning,
      hint: "Run /trust grant to enable repo .mcp.json and project hooks."
    })
  }

  if ((options.failedMcpServers ?? 0) > 0) {
    const n = options.failedMcpServers!
    notices.push({
      code: "mcp_failures",
      severity: "warning",
      message: `${n} MCP ${n === 1 ? "server" : "servers"} failed to connect.`,
      hint: "Run /mcp to inspect or reconnect."
    })
  }

  if (options.hostShellSandboxEnabled) {
    notices.push({
      code: "sandbox_active",
      severity: "info",
      message: "Opt-in host shell sandbox is active.",
      hint: "Run /sandbox to view or toggle."
    })
  }

  return notices
}

export function computeWelcomeCardLayout(
  input: WelcomeCardInput,
  cols: number
): WelcomeCardComputedLayout {
  const safeCols = Math.max(36, Math.floor(cols))
  const mode: WelcomeCardLayoutMode = safeCols >= WELCOME_CARD_WIDE_MIN_COLS ? "wide" : "narrow"
  const version = input.version?.trim() || PSIONIC_CODE_VERSION
  const effortSuffix = input.reasoningEffort ? ` · effort:${input.reasoningEffort}` : ""
  const titleLine = `${PSIONIC_CODE_NAME} v${version}`
  const modelLine = `${input.modelName} · local Psionic${effortSuffix}`
  const endpointLine = input.endpointUrl
  const pathBudget = mode === "wide" ? Math.max(24, Math.floor(safeCols * 0.44) - 4) : safeCols - 6
  const workspaceLine = formatDisplayPath(input.cwd, input.homeDir, pathBudget)
  const branchParts: Array<string> = []
  if (input.gitBranch) branchParts.push(`${PSIONIC_GLYPHS.branch} ${input.gitBranch}`)
  if (input.worktreeName) branchParts.push(`worktree:${input.worktreeName}`)
  const branchLine = branchParts.length > 0 ? branchParts.join(" · ") : undefined

  const nowMs = input.nowMs ?? Date.now()
  const rightBudget = mode === "wide" ? Math.max(28, Math.floor(safeCols * 0.5) - 4) : safeCols - 6
  const sessions = (input.recentSessions ?? []).slice(0, mode === "wide" ? 3 : 2)
  const recentLines: Array<string> =
    sessions.length === 0
      ? ["No recent sessions for this workspace"]
      : sessions.map((s) => {
          const rel = formatRelativeTime(s.updatedAt, nowMs)
          const prompt = s.firstPrompt.replace(/\s+/g, " ").trim() || "(empty prompt)"
          const suffix = rel ? ` (${rel})` : ""
          const maxPrompt = Math.max(10, rightBudget - suffix.length - 4)
          return `${PSIONIC_GLYPHS.bullet} ${truncateLine(prompt, maxPrompt)}${suffix}`
        })
  if (sessions.length > 0) {
    recentLines.push("/resume for more")
  }

  const rawTips = input.tips ?? DEFAULT_WELCOME_TIPS
  const tipLines = rawTips
    .slice(0, mode === "wide" ? 3 : 2)
    .map((tip) => truncateLine(`${PSIONIC_GLYPHS.pointer} ${tip}`, rightBudget))

  return {
    mode,
    cols: safeCols,
    titleLine: truncateLine(titleLine, pathBudget + 8),
    modelLine: truncateLine(modelLine, pathBudget + 8),
    endpointLine: truncateLine(endpointLine, pathBudget + 8),
    workspaceLine,
    ...(branchLine ? { branchLine: truncateLine(branchLine, pathBudget + 8) } : {}),
    recentLines,
    tipLines,
    notices: input.statusNotices ?? []
  }
}

/**
 * Pure plain-text formatter for the responsive `WelcomeCard` (handy for snapshot tests & CLI).
 */
export function formatWelcomeCardLines(
  input: WelcomeCardInput,
  cols: number
): ReadonlyArray<string> {
  const layout = computeWelcomeCardLayout(input, cols)
  const lines: Array<string> = []

  if (layout.mode === "wide") {
    const leftWidth = Math.max(30, Math.floor((layout.cols - 5) / 2))
    const rightWidth = Math.max(30, layout.cols - leftWidth - 5)
    const leftRows: Array<string> = [
      layout.titleLine,
      ...PSIONIC_EMBLEM_LINES.map((l) => `  ${l}`),
      layout.modelLine,
      layout.endpointLine,
      layout.workspaceLine,
      ...(layout.branchLine ? [layout.branchLine] : [])
    ]
    const rightRows: Array<string> = [
      "Recent sessions",
      ...layout.recentLines,
      "",
      "Quick tips",
      ...layout.tipLines
    ]
    const rowCount = Math.max(leftRows.length, rightRows.length)
    lines.push(`┌${"─".repeat(leftWidth + 1)}┬${"─".repeat(rightWidth + 1)}┐`)
    for (let i = 0; i < rowCount; i += 1) {
      const l = truncateLine(leftRows[i] ?? "", leftWidth).padEnd(leftWidth, " ")
      const r = truncateLine(rightRows[i] ?? "", rightWidth).padEnd(rightWidth, " ")
      lines.push(`│ ${l}│ ${r}│`)
    }
    lines.push(`└${"─".repeat(leftWidth + 1)}┴${"─".repeat(rightWidth + 1)}┘`)
  } else {
    const inner = Math.max(20, layout.cols - 4)
    lines.push(`┌${"─".repeat(inner + 2)}┐`)
    const stackRows: Array<string> = [
      layout.titleLine,
      layout.modelLine,
      layout.endpointLine,
      layout.workspaceLine,
      ...(layout.branchLine ? [layout.branchLine] : []),
      "─".repeat(Math.min(inner, 24)),
      "Recent sessions",
      ...layout.recentLines,
      "Quick tips",
      ...layout.tipLines
    ]
    for (const row of stackRows) {
      lines.push(`│ ${truncateLine(row, inner).padEnd(inner, " ")} │`)
    }
    lines.push(`└${"─".repeat(inner + 2)}┘`)
  }

  for (const notice of layout.notices) {
    const tag = notice.severity === "error" ? "[!]" : notice.severity === "warning" ? "[warn]" : "[info]"
    const suffix = notice.hint ? ` — ${notice.hint}` : ""
    lines.push(truncateLine(`${tag} ${notice.message}${suffix}`, layout.cols))
  }

  return lines
}

function getNoticeColor(severity: WelcomeNoticeSeverity, theme: PsionicThemeTokens): string {
  switch (severity) {
    case "error":
      return theme.feedback.error
    case "warning":
      return theme.feedback.warning
    case "info":
      return theme.feedback.info
  }
}

export interface WelcomeCardRenderedResult extends WelcomeCardComputedLayout {
  readonly modelText: TextRenderable
  readonly endpointText: TextRenderable
}

/**
 * Render the responsive OpenTUI `<WelcomeCard>` inside `container`.
 */
export function renderWelcomeCard(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  input: WelcomeCardInput,
  cols: number = renderer.width || 100
): WelcomeCardRenderedResult {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  const layout = computeWelcomeCardLayout(input, cols)

  container.flexDirection = "column"
  container.width = "100%"

  const cardBox = new BoxRenderable(renderer, {
    width: "100%",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1,
    flexDirection: layout.mode === "wide" ? "row" : "column"
  })

  // Left (or top) identity column
  const leftCol = new BoxRenderable(renderer, {
    width: layout.mode === "wide" ? "48%" : "100%",
    flexDirection: "column",
    paddingRight: layout.mode === "wide" ? 1 : 0
  })

  leftCol.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)(layout.titleLine))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  if (layout.mode === "wide") {
    for (const emblemLine of PSIONIC_EMBLEM_LINES) {
      leftCol.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.accent)(`  ${emblemLine}`)}`,
          width: "100%",
          height: 1
        })
      )
    }
  }

  const modelText = new TextRenderable(renderer, {
    content: t`${bold(fg(theme.text.accent)(layout.modelLine))}`,
    width: "100%",
    height: 1,
    truncate: true
  })
  leftCol.add(modelText)
  const endpointText = new TextRenderable(renderer, {
    content: layout.endpointLine,
    fg: theme.text.muted,
    width: "100%",
    height: 1,
    truncate: true
  })
  leftCol.add(endpointText)
  leftCol.add(
    new TextRenderable(renderer, {
      content: layout.workspaceLine,
      fg: theme.text.secondary,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  if (layout.branchLine) {
    leftCol.add(
      new TextRenderable(renderer, {
        content: layout.branchLine,
        fg: theme.text.muted,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  // Right (or bottom) activity & tips column
  const rightCol = new BoxRenderable(renderer, {
    width: layout.mode === "wide" ? "52%" : "100%",
    flexDirection: "column",
    border: layout.mode === "wide",
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: layout.mode === "wide" ? 1 : 0
  })

  rightCol.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)("Recent sessions"))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  for (const line of layout.recentLines) {
    rightCol.add(
      new TextRenderable(renderer, {
        content: line,
        fg: line === "/resume for more" ? theme.text.muted : theme.text.secondary,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  rightCol.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)("Quick tips"))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  for (const tip of layout.tipLines) {
    rightCol.add(
      new TextRenderable(renderer, {
        content: tip,
        fg: theme.text.muted,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  cardBox.add(leftCol)
  cardBox.add(rightCol)
  container.add(cardBox)

  // Startup StatusNotices
  if (layout.notices.length > 0) {
    const noticeBox = new BoxRenderable(renderer, {
      width: "100%",
      flexDirection: "column",
      paddingLeft: 1,
      paddingRight: 1
    })
    for (const notice of layout.notices) {
      const color = getNoticeColor(notice.severity, theme)
      const tag =
        notice.severity === "error"
          ? "[error]"
          : notice.severity === "warning"
            ? "[warn]"
            : "[info]"
      const hintSuffix = notice.hint ? ` · ${notice.hint}` : ""
      noticeBox.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(color)(tag))} ${fg(theme.text.primary)(notice.message)}${fg(theme.text.muted)(hintSuffix)}`,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
    container.add(noticeBox)
  }

  return Object.assign(layout, { modelText, endpointText })
}
