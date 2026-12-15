/**
 * Layer 7 — Claude Code-style interactive `/resume` session picker (`LogSelector` +
 * `SearchBox` + `SessionPreview` parity) rendered natively on Darklit v2 (`#000000`)
 * with OpenTUI.
 *
 * Supports:
 * - Up/Down arrows (`↑`/`↓`, `Ctrl+P`/`Ctrl+N`), `PgUp`/`PgDn`, `Home`/`End`, and mouse click
 * - Instant live type-to-filter search across prompt, session ID, model, and project path
 * - `Ctrl+A` toggle between current directory and all projects
 * - `Ctrl+V` inline session transcript preview (`Enter` resumes from list or preview)
 * - `Esc` clears search / exits preview / cancels cleanly back to the chat transcript
 */
import os from "node:os"
import {
  BoxRenderable,
  ScrollBoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer,
  type KeyEvent
} from "@opentui/core"
import type { LoadedSession, SavedSessionSummary } from "../chat/transcript.ts"
import {
  PSIONIC_GLYPHS,
  formatDisplayPath,
  formatModelDisplayName
} from "./layout.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export const RESUME_SEARCH_GLYPH = "⌕"
export const RESUME_ROW_STRIDE = 3

export type ResumePickerMode = "list" | "preview"

export interface ResumePickerState {
  readonly sessions: ReadonlyArray<SavedSessionSummary>
  readonly currentSessionId?: string | undefined
  readonly showAllProjects: boolean
  readonly searchQuery: string
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly mode: ResumePickerMode
  readonly previewSession?: LoadedSession | undefined
}

export interface ResumePickerKeyInput {
  readonly name?: string | undefined
  readonly sequence?: string | undefined
  readonly ctrl?: boolean | undefined
  readonly meta?: boolean | undefined
  readonly shift?: boolean | undefined
}

export type ResumePickerAction =
  | { readonly type: "none" }
  | { readonly type: "cancel" }
  | { readonly type: "select"; readonly session: SavedSessionSummary }
  | { readonly type: "toggle-all-projects" }
  | { readonly type: "open-preview"; readonly session: SavedSessionSummary }

export function sortSessionsByUpdatedDesc(
  sessions: ReadonlyArray<SavedSessionSummary>
): ReadonlyArray<SavedSessionSummary> {
  return [...sessions].sort((a, b) => {
    const aMs = Date.parse(a.updatedAt) || Date.parse(a.startedAt) || 0
    const bMs = Date.parse(b.updatedAt) || Date.parse(b.startedAt) || 0
    return bMs - aMs
  })
}

export function createResumePickerState(options: {
  readonly sessions: ReadonlyArray<SavedSessionSummary>
  readonly currentSessionId?: string | undefined
  readonly showAllProjects?: boolean | undefined
  readonly searchQuery?: string | undefined
}): ResumePickerState {
  return {
    sessions: sortSessionsByUpdatedDesc(options.sessions),
    currentSessionId: options.currentSessionId,
    showAllProjects: options.showAllProjects ?? false,
    searchQuery: options.searchQuery ?? "",
    selectedIndex: 0,
    scrollOffset: 0,
    mode: "list",
    previewSession: undefined
  }
}

export function filterResumeSessions(
  sessions: ReadonlyArray<SavedSessionSummary>,
  searchQuery: string
): ReadonlyArray<SavedSessionSummary> {
  const trimmed = searchQuery.trim().toLowerCase()
  if (trimmed.length === 0) return sessions
  const tokens = trimmed.split(/\s+/).filter((token) => token.length > 0)
  if (tokens.length === 0) return sessions

  return sessions.filter((session) => {
    const haystack = [
      session.firstPrompt,
      session.sessionId,
      session.model,
      formatModelDisplayName({ model: session.model, provider: session.provider }),
      session.provider,
      session.cwd
    ]
      .join(" ")
      .toLowerCase()
    return tokens.every((token) => haystack.includes(token))
  })
}

export function computeResumeVisibleCount(viewportHeight: number): number {
  // Header (divider + title + search box + spacing + footer hint) ~= 8 rows;
  // each expanded session item occupies 3 rows (title + metadata + gap),
  // matching Claude Code's `LogSelector.tsx` visibleCount formula.
  return Math.max(1, Math.floor((Math.max(11, viewportHeight) - 8) / RESUME_ROW_STRIDE))
}

export function computeResumeWindow(
  totalCount: number,
  selectedIndex: number,
  scrollOffset: number,
  visibleCount: number
): { readonly selectedIndex: number; readonly scrollOffset: number } {
  if (totalCount <= 0) {
    return { selectedIndex: 0, scrollOffset: 0 }
  }
  const safeVisible = Math.max(1, visibleCount)
  const clampedSelected = Math.max(0, Math.min(totalCount - 1, selectedIndex))
  const maxOffset = Math.max(0, totalCount - safeVisible)
  let nextOffset = Math.max(0, Math.min(maxOffset, scrollOffset))
  if (clampedSelected < nextOffset) {
    nextOffset = clampedSelected
  } else if (clampedSelected >= nextOffset + safeVisible) {
    nextOffset = clampedSelected - safeVisible + 1
  }
  return {
    selectedIndex: clampedSelected,
    scrollOffset: Math.max(0, Math.min(maxOffset, nextOffset))
  }
}

export function formatRelativeTimeAgo(isoTimestamp: string, nowMs: number = Date.now()): string {
  const ts = Date.parse(isoTimestamp)
  if (!Number.isFinite(ts)) return isoTimestamp.slice(0, 16)
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000))
  if (diffSec < 45) return "just now"
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return `${diffHours}h ago`
  const diffDays = Math.floor(diffHours / 24)
  if (diffDays < 7) return `${diffDays}d ago`
  const diffWeeks = Math.floor(diffDays / 7)
  if (diffWeeks < 5) return `${diffWeeks}w ago`
  const date = new Date(ts)
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  const monthLabel = months[date.getMonth()] ?? "Jan"
  return `${monthLabel} ${date.getDate()}`
}

export function formatResumeSessionMetadata(
  session: SavedSessionSummary,
  options: {
    readonly showProjectPath?: boolean | undefined
    readonly isCurrent?: boolean | undefined
    readonly homeDir?: string | undefined
    readonly nowMs?: number | undefined
  } = {}
): string {
  const timePart = formatRelativeTimeAgo(session.updatedAt || session.startedAt, options.nowMs)
  const turnsPart = session.turns === 1 ? "1 turn" : `${session.turns} turns`
  const modelPart = formatModelDisplayName({
    model: session.model,
    provider: session.provider
  })
  const parts: Array<string> = [timePart, turnsPart, modelPart]
  if (session.totalTokens > 0) {
    parts.push(`${session.totalTokens.toLocaleString("en-US")} tok`)
  }
  parts.push(session.sessionId.slice(-8))
  if (options.showProjectPath && session.cwd.length > 0) {
    parts.push(formatDisplayPath(session.cwd, options.homeDir ?? os.homedir(), 32))
  }
  if (options.isCurrent) {
    parts.push("current")
  }
  return parts.join(" · ")
}

function extractPrintableChar(key: ResumePickerKeyInput): string | undefined {
  if (key.ctrl || key.meta) return undefined
  if (key.name === "space") return " "
  if (typeof key.sequence === "string" && key.sequence.length === 1) {
    const code = key.sequence.charCodeAt(0)
    if (code >= 0x20 && code !== 0x7f) {
      return key.sequence
    }
  }
  if (typeof key.name === "string" && key.name.length === 1) {
    const code = key.name.charCodeAt(0)
    if (code >= 0x20 && code !== 0x7f) {
      return key.shift ? key.name.toUpperCase() : key.name
    }
  }
  return undefined
}

export function reduceResumePickerKey(
  state: ResumePickerState,
  key: ResumePickerKeyInput,
  visibleCount: number
): { readonly state: ResumePickerState; readonly action: ResumePickerAction } {
  const filtered = filterResumeSessions(state.sessions, state.searchQuery)
  const currentWindow = computeResumeWindow(
    filtered.length,
    state.selectedIndex,
    state.scrollOffset,
    visibleCount
  )
  const focused = filtered[currentWindow.selectedIndex]

  if (key.ctrl && key.name === "c") {
    return { state, action: { type: "cancel" } }
  }

  if (key.name === "escape") {
    if (state.mode === "preview") {
      return {
        state: { ...state, mode: "list", previewSession: undefined },
        action: { type: "none" }
      }
    }
    if (state.searchQuery.length > 0) {
      return {
        state: { ...state, searchQuery: "", selectedIndex: 0, scrollOffset: 0 },
        action: { type: "none" }
      }
    }
    return { state, action: { type: "cancel" } }
  }

  if (key.name === "return" || key.name === "kpenter") {
    if (!focused) {
      return { state, action: { type: "none" } }
    }
    return {
      state,
      action: { type: "select", session: focused }
    }
  }

  if (key.ctrl && key.name === "v") {
    if (state.mode === "preview") {
      return {
        state: { ...state, mode: "list", previewSession: undefined },
        action: { type: "none" }
      }
    }
    if (!focused) {
      return { state, action: { type: "none" } }
    }
    return {
      state: { ...state, mode: "preview" },
      action: { type: "open-preview", session: focused }
    }
  }

  if (key.ctrl && key.name === "a") {
    return {
      state: {
        ...state,
        mode: "list",
        previewSession: undefined,
        selectedIndex: 0,
        scrollOffset: 0
      },
      action: { type: "toggle-all-projects" }
    }
  }

  // While in preview mode, ignore list-navigation/search typing except Esc/Enter/Ctrl+V/Ctrl+A.
  if (state.mode === "preview") {
    return { state, action: { type: "none" } }
  }

  const moveSelection = (targetIndex: number): ResumePickerState => {
    const nextWindow = computeResumeWindow(
      filtered.length,
      targetIndex,
      currentWindow.scrollOffset,
      visibleCount
    )
    return {
      ...state,
      selectedIndex: nextWindow.selectedIndex,
      scrollOffset: nextWindow.scrollOffset
    }
  }

  if (key.name === "down" || (key.ctrl && key.name === "n")) {
    return {
      state: moveSelection(currentWindow.selectedIndex + 1),
      action: { type: "none" }
    }
  }

  if (key.name === "up" || (key.ctrl && key.name === "p")) {
    return {
      state: moveSelection(currentWindow.selectedIndex - 1),
      action: { type: "none" }
    }
  }

  if (key.name === "pagedown") {
    return {
      state: moveSelection(currentWindow.selectedIndex + Math.max(1, visibleCount)),
      action: { type: "none" }
    }
  }

  if (key.name === "pageup") {
    return {
      state: moveSelection(currentWindow.selectedIndex - Math.max(1, visibleCount)),
      action: { type: "none" }
    }
  }

  if (key.name === "home") {
    return {
      state: moveSelection(0),
      action: { type: "none" }
    }
  }

  if (key.name === "end") {
    return {
      state: moveSelection(Math.max(0, filtered.length - 1)),
      action: { type: "none" }
    }
  }

  if (key.name === "backspace" || key.name === "delete") {
    if (state.searchQuery.length === 0) {
      return { state, action: { type: "none" } }
    }
    return {
      state: {
        ...state,
        searchQuery: state.searchQuery.slice(0, -1),
        selectedIndex: 0,
        scrollOffset: 0
      },
      action: { type: "none" }
    }
  }

  if (key.ctrl && key.name === "u") {
    if (state.searchQuery.length === 0) {
      return { state, action: { type: "none" } }
    }
    return {
      state: {
        ...state,
        searchQuery: "",
        selectedIndex: 0,
        scrollOffset: 0
      },
      action: { type: "none" }
    }
  }

  const ch = extractPrintableChar(key)
  if (ch !== undefined) {
    return {
      state: {
        ...state,
        searchQuery: state.searchQuery + ch,
        selectedIndex: 0,
        scrollOffset: 0
      },
      action: { type: "none" }
    }
  }

  return { state, action: { type: "none" } }
}

export function keyEventToResumeInput(key: KeyEvent): ResumePickerKeyInput {
  return {
    name: key.name,
    sequence: key.sequence,
    ctrl: key.ctrl,
    meta: key.meta,
    shift: key.shift
  }
}

export interface RenderResumePickerOptions {
  readonly state: ResumePickerState
  readonly cwd: string
  readonly viewportWidth: number
  readonly viewportHeight: number
  readonly homeDir?: string | undefined
  readonly nowMs?: number | undefined
  readonly onSelectSession: (session: SavedSessionSummary) => void
  readonly onFocusIndex?: ((index: number) => void) | undefined
}

function clearBoxChildren(box: BoxRenderable): void {
  for (const child of [...box.getChildren()]) {
    box.remove(child)
  }
}

function truncateToCols(text: string, maxCols: number): string {
  const normalized = text.replace(/\s+/g, " ").trim()
  if (maxCols <= 0) return ""
  if (normalized.length <= maxCols) return normalized
  if (maxCols === 1) return "…"
  return `${normalized.slice(0, maxCols - 1)}…`
}

export function renderResumePicker(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  options: RenderResumePickerOptions
): void {
  clearBoxChildren(container)

  const { state, viewportWidth, viewportHeight } = options
  const homeDir = options.homeDir ?? os.homedir()
  const filtered = filterResumeSessions(state.sessions, state.searchQuery)
  const visibleCount = computeResumeVisibleCount(viewportHeight)
  const win = computeResumeWindow(
    filtered.length,
    state.selectedIndex,
    state.scrollOffset,
    visibleCount
  )
  const contentWidth = Math.max(24, viewportWidth - 2)

  // 1. Top hairline divider (Claude Code LogSelector `<Divider />`)
  container.add(
    new BoxRenderable(renderer, {
      width: "100%",
      height: 1,
      flexShrink: 0,
      border: ["top"],
      borderStyle: "single",
      borderColor: theme.border.subtle
    })
  )

  // 2. Title bar: `Resume Session (1 of 12)` + scope on the right
  const countLabel =
    filtered.length > 0 ? ` (${win.selectedIndex + 1} of ${filtered.length})` : " (0)"
  const scopeLabel = state.showAllProjects
    ? "All projects"
    : formatDisplayPath(options.cwd, homeDir, Math.max(16, Math.floor(contentWidth * 0.45)))

  const headerRow = new BoxRenderable(renderer, {
    width: "100%",
    height: 1,
    flexShrink: 0,
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 2
  })
  headerRow.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(state.mode === "preview" ? "Session Preview" : "Resume Session"))}${fg(theme.text.muted)(countLabel)}${fg(theme.text.secondary)(state.showAllProjects ? " · all projects" : "")}`,
      flexGrow: 1,
      flexShrink: 1,
      height: 1,
      truncate: true
    })
  )
  headerRow.add(
    new TextRenderable(renderer, {
      content: scopeLabel,
      fg: theme.text.muted,
      flexShrink: 0,
      height: 1
    })
  )
  container.add(headerRow)

  // 3. Preview mode (Claude Code `SessionPreview.tsx` parity)
  if (state.mode === "preview") {
    const focused = filtered[win.selectedIndex]
    const loaded = state.previewSession
    const previewScroll = new ScrollBoxRenderable(renderer, {
      width: "100%",
      flexGrow: 1,
      scrollY: true,
      flexDirection: "column",
      marginTop: 1,
      paddingLeft: 1,
      paddingRight: 1
    })

    if (focused) {
      const titleText = focused.firstPrompt.replace(/\s+/g, " ").trim() || "(empty session)"
      previewScroll.add(
        new TextRenderable(renderer, {
          content: t`${bold(fg(theme.text.primary)(titleText))}`,
          width: "100%",
          wrapMode: "word"
        })
      )
      previewScroll.add(
        new TextRenderable(renderer, {
          content: formatResumeSessionMetadata(focused, {
            showProjectPath: true,
            isCurrent: focused.sessionId === state.currentSessionId,
            homeDir,
            nowMs: options.nowMs
          }),
          fg: theme.text.muted,
          width: "100%",
          marginBottom: 1,
          wrapMode: "word"
        })
      )
    }

    if (loaded && loaded.restoredTurns.length > 0) {
      const recentTurns = loaded.restoredTurns.slice(-8)
      for (const turn of recentTurns) {
        const promptPreview = truncateToCols(turn.prompt, Math.max(24, contentWidth - 6))
        previewScroll.add(
          new TextRenderable(renderer, {
            content: t`${fg(theme.text.accent)(`${PSIONIC_GLYPHS.pointer} `)}${fg(theme.text.primary)(promptPreview)}`,
            width: "100%",
            marginTop: 1,
            wrapMode: "word"
          })
        )
        if (turn.tools.length > 0) {
          const toolNames = turn.tools.slice(0, 4).map((tool) => tool.name).join(", ")
          const moreTools = turn.tools.length > 4 ? ` +${turn.tools.length - 4}` : ""
          previewScroll.add(
            new TextRenderable(renderer, {
              content: `  ${turn.tools.length} ${turn.tools.length === 1 ? "tool" : "tools"} (${toolNames}${moreTools})`,
              fg: theme.text.subtle,
              width: "100%",
              truncate: true
            })
          )
        }
        if (turn.reply.trim().length > 0) {
          const replyPreview = truncateToCols(turn.reply, Math.max(40, (contentWidth - 6) * 2))
          previewScroll.add(
            new TextRenderable(renderer, {
              content: t`${fg(theme.text.muted)(`${PSIONIC_GLYPHS.bullet} `)}${fg(theme.text.secondary)(replyPreview)}`,
              width: "100%",
              wrapMode: "word"
            })
          )
        }
      }
    } else {
      previewScroll.add(
        new TextRenderable(renderer, {
          content: "No turns available to preview.",
          fg: theme.text.muted,
          width: "100%",
          marginTop: 1
        })
      )
    }

    container.add(previewScroll)

    container.add(
      new TextRenderable(renderer, {
        content: "Enter resume · Ctrl+V or Esc back to list",
        fg: theme.text.muted,
        width: "100%",
        height: 1,
        flexShrink: 0,
        marginTop: 1,
        truncate: true
      })
    )
    return
  }

  // 4. Rounded SearchBox (Claude Code `SearchBox.tsx` parity)
  const hasQuery = state.searchQuery.length > 0
  const searchBox = new BoxRenderable(renderer, {
    width: "100%",
    height: 3,
    flexShrink: 0,
    marginTop: 1,
    border: true,
    borderStyle: "rounded",
    borderColor: hasQuery ? theme.text.accent : theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1,
    flexDirection: "row",
    alignItems: "center"
  })
  searchBox.add(
    new TextRenderable(renderer, {
      content: hasQuery
        ? t`${fg(theme.text.accent)(`${RESUME_SEARCH_GLYPH} `)}${fg(theme.text.primary)(state.searchQuery)}${fg(theme.text.accent)("▏")}`
        : t`${fg(theme.text.muted)(`${RESUME_SEARCH_GLYPH} Search…`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  container.add(searchBox)

  // 5. Scrollable session list body
  const listBox = new BoxRenderable(renderer, {
    width: "100%",
    flexGrow: 1,
    flexDirection: "column",
    marginTop: 1
  })

  if (filtered.length === 0) {
    const emptyText = hasQuery
      ? `No sessions match "${state.searchQuery}". Press Esc to clear search${state.showAllProjects ? "." : " or Ctrl+A to show all projects."}`
      : state.showAllProjects
        ? "No saved sessions found."
        : "No saved sessions found for this directory. Press Ctrl+A to show all projects."
    listBox.add(
      new TextRenderable(renderer, {
        content: `  ${emptyText}`,
        fg: theme.text.muted,
        width: "100%",
        wrapMode: "word"
      })
    )
  } else {
    const endIndex = Math.min(filtered.length, win.scrollOffset + visibleCount)
    for (let i = win.scrollOffset; i < endIndex; i += 1) {
      const session = filtered[i]
      if (!session) continue
      const isSelected = i === win.selectedIndex
      const isCurrent = session.sessionId === state.currentSessionId
      const rowNum = `${i + 1}. `
      const prefix = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const titleBudget = Math.max(12, contentWidth - prefix.length - rowNum.length - 1)
      const rawTitle = session.firstPrompt.replace(/\s+/g, " ").trim() || "(empty session)"
      const displayTitle = truncateToCols(rawTitle, titleBudget)
      const metadata = formatResumeSessionMetadata(session, {
        showProjectPath: state.showAllProjects,
        isCurrent,
        homeDir,
        nowMs: options.nowMs
      })
      const metaIndent = " ".repeat(prefix.length + rowNum.length)

      const itemBox = new BoxRenderable(renderer, {
        width: "100%",
        flexDirection: "column",
        marginBottom: i < endIndex - 1 ? 1 : 0,
        onMouseDown: () => {
          options.onFocusIndex?.(i)
          options.onSelectSession(session)
        }
      })

      const prefixColor = isSelected ? theme.text.accent : theme.text.muted
      const numColor = isSelected ? theme.text.accent : theme.text.subtle
      const titleStyled = isSelected
        ? bold(fg(theme.text.primary)(displayTitle))
        : fg(theme.text.secondary)(displayTitle)

      itemBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(prefixColor)(prefix)}${fg(numColor)(rowNum)}${titleStyled}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
      itemBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.muted)(`${metaIndent}${metadata}`)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
      listBox.add(itemBox)
    }
  }

  container.add(listBox)

  // 6. Footer shortcut bar (Claude Code `LogSelector` bottom hints)
  const toggleScopeHint = state.showAllProjects ? "^A current dir" : "^A all projects"
  const footerHint = hasQuery
    ? `↑/↓ move · Enter resume · ${toggleScopeHint} · ^V preview · Backspace edit · Esc clear`
    : `↑/↓ move · Enter resume · ${toggleScopeHint} · ^V preview · Type to search · Esc cancel`

  container.add(
    new TextRenderable(renderer, {
      content: `  ${footerHint}`,
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      flexShrink: 0,
      truncate: true
    })
  )
}
