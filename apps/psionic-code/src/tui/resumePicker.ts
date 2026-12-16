/**
 * Layer 7 — Claude Code-style interactive `/resume` session picker (`LogSelector` +
 * `SearchBox` + `SessionPreview` parity) rendered natively on Psionic Dark (`#000000`)
 * with OpenTUI.
 *
 * Supports:
 * - Up/Down arrows (`↑`/`↓`, `Ctrl+P`/`Ctrl+N`), `PgUp`/`PgDn`, `Home`/`End`, and mouse click
 * - Instant live type-to-filter search across prompt, session ID, model, and project path
 * - `Ctrl+A` toggle between current directory and all projects
 * - `Ctrl+V` inline session transcript preview (`Enter` resumes from list or preview)
 * - `Esc` clears search / exits preview / cancels cleanly back to the chat transcript
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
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
import type {
  ModalKeyInput,
  ModalKeyResult,
  ModalOverlayDescriptor
} from "./modalPrimitives.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export const RESUME_SEARCH_GLYPH = "/"
export const RESUME_ROW_STRIDE = 3

export type ResumePickerMode = "list" | "preview" | "rename"

export type ResumeProjectScope = "cwd" | "worktree" | "all"

export interface ResumeFilterOptions {
  readonly sessionBodies?: Readonly<Record<string, string>> | undefined
  readonly sessionTitles?: Readonly<Record<string, string>> | undefined
  readonly sessionBranches?: Readonly<Record<string, string>> | undefined
  readonly sessionWorktrees?: Readonly<Record<string, string>> | undefined
  readonly filterByBranch?: boolean | undefined
  readonly currentBranch?: string | undefined
  readonly projectScope?: ResumeProjectScope | undefined
  readonly currentCwd?: string | undefined
  readonly currentWorktreeRoot?: string | undefined
}

export interface ResumePickerState {
  readonly sessions: ReadonlyArray<SavedSessionSummary>
  readonly currentSessionId?: string | undefined
  readonly showAllProjects: boolean
  readonly projectScope?: ResumeProjectScope | undefined
  readonly filterByBranch?: boolean | undefined
  readonly currentBranch?: string | undefined
  readonly currentCwd?: string | undefined
  readonly currentWorktreeRoot?: string | undefined
  readonly sessionBodies?: Readonly<Record<string, string>> | undefined
  readonly sessionTitles?: Readonly<Record<string, string>> | undefined
  readonly sessionBranches?: Readonly<Record<string, string>> | undefined
  readonly sessionWorktrees?: Readonly<Record<string, string>> | undefined
  readonly searchQuery: string
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly mode: ResumePickerMode
  readonly previewSession?: LoadedSession | undefined
  readonly renameTargetSessionId?: string | undefined
  readonly renameBuffer?: string | undefined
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
  | { readonly type: "toggle-branch-filter"; readonly enabled: boolean }
  | { readonly type: "toggle-worktree-scope"; readonly scope: ResumeProjectScope }
  | { readonly type: "rename"; readonly session: SavedSessionSummary; readonly newTitle: string }
  | { readonly type: "open-preview"; readonly session: SavedSessionSummary }

export interface SessionSearchIndex {
  readonly bodies: Readonly<Record<string, string>>
  readonly titles: Readonly<Record<string, string>>
  readonly branches: Readonly<Record<string, string>>
}

const DEFAULT_MAX_BODY_SCAN_BYTES = 256 * 1024
const DEFAULT_MAX_BODY_CHARS = 32_000

/**
 * Scan saved JSONL session transcript files (bounded per file) to build deep-body
 * searchable text, latest custom rename titles, and recorded git branch metadata.
 */
export function loadSessionSearchIndex(
  sessions: ReadonlyArray<SavedSessionSummary>,
  options: {
    readonly maxBytesPerFile?: number | undefined
    readonly maxBodyCharsPerSession?: number | undefined
  } = {}
): SessionSearchIndex {
  const maxBytes = Math.max(4096, options.maxBytesPerFile ?? DEFAULT_MAX_BODY_SCAN_BYTES)
  const maxChars = Math.max(512, options.maxBodyCharsPerSession ?? DEFAULT_MAX_BODY_CHARS)
  const bodies: Record<string, string> = {}
  const titles: Record<string, string> = {}
  const branches: Record<string, string> = {}

  for (const session of sessions) {
    if (!session.filePath || !fs.existsSync(session.filePath)) continue
    try {
      const stat = fs.statSync(session.filePath)
      if (!stat.isFile() || stat.size === 0) continue
      const readLen = Math.min(stat.size, maxBytes)
      const fd = fs.openSync(session.filePath, "r")
      let raw: string
      try {
        const buf = Buffer.alloc(readLen)
        const bytesRead = fs.readSync(fd, buf, 0, readLen, 0)
        raw = buf.subarray(0, bytesRead).toString("utf8")
      } finally {
        fs.closeSync(fd)
      }

      const chunks: Array<string> = []
      let totalLen = 0
      for (const line of raw.split("\n")) {
        const trimmed = line.trim()
        if (trimmed.length === 0) continue
        try {
          const parsed = JSON.parse(trimmed) as Record<string, unknown>
          const type = parsed["type"]
          if (type === "session_start") {
            const br = parsed["gitBranch"] ?? parsed["branch"]
            if (typeof br === "string" && br.trim().length > 0) {
              branches[session.sessionId] = br.trim()
            }
          } else if (type === "session_rename") {
            const title = parsed["title"]
            if (typeof title === "string" && title.trim().length > 0) {
              titles[session.sessionId] = title.trim()
            }
          } else if (type === "user_prompt" && typeof parsed["prompt"] === "string") {
            const text = parsed["prompt"].trim()
            if (text.length > 0 && totalLen < maxChars) {
              chunks.push(text)
              totalLen += text.length
            }
          } else if (type === "assistant_turn" && typeof parsed["text"] === "string") {
            const text = parsed["text"].trim()
            if (text.length > 0 && totalLen < maxChars) {
              chunks.push(text)
              totalLen += text.length
            }
          }
        } catch {
          // Ignore partial trailing line when file is truncated at maxBytes
        }
      }

      if (chunks.length > 0) {
        bodies[session.sessionId] = chunks.join("\n").slice(0, maxChars)
      }
    } catch {
      // Skip unreadable transcript files
    }
  }

  return { bodies, titles, branches }
}

/**
 * Append a `session_rename` record to an existing JSONL transcript file so inline
 * `Ctrl+R` session renames persist cleanly across `/resume` invocations.
 */
export function persistSessionRename(
  filePath: string,
  newTitle: string
): boolean {
  const cleanTitle = newTitle.replace(/\s+/g, " ").trim()
  if (cleanTitle.length === 0 || !filePath || !fs.existsSync(filePath)) {
    return false
  }
  try {
    const record = JSON.stringify({
      type: "session_rename",
      ts: new Date().toISOString(),
      title: cleanTitle
    })
    fs.appendFileSync(filePath, `${record}\n`, "utf8")
    return true
  } catch {
    return false
  }
}

export function findSessionBodyMatchSnippet(
  body: string | undefined,
  searchQuery: string,
  maxChars: number = 72
): string | undefined {
  if (!body || body.length === 0) return undefined
  const tokens = searchQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((tok) => tok.length > 0)
  if (tokens.length === 0) return undefined
  const lower = body.toLowerCase()
  const idx = lower.indexOf(tokens[0]!)
  if (idx < 0) return undefined
  const start = Math.max(0, idx - 20)
  const end = Math.min(body.length, start + maxChars)
  const raw = body.slice(start, end).replace(/\s+/g, " ").trim()
  const prefix = start > 0 ? "…" : ""
  const suffix = end < body.length ? "…" : ""
  return `${prefix}${raw}${suffix}`
}

export function getResumeSessionDisplayTitle(
  session: SavedSessionSummary,
  sessionTitles?: Readonly<Record<string, string>>
): string {
  const custom = sessionTitles?.[session.sessionId]?.trim()
  if (custom && custom.length > 0) return custom
  return session.firstPrompt.replace(/\s+/g, " ").trim() || "(empty session)"
}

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
  readonly projectScope?: ResumeProjectScope | undefined
  readonly filterByBranch?: boolean | undefined
  readonly currentBranch?: string | undefined
  readonly currentCwd?: string | undefined
  readonly currentWorktreeRoot?: string | undefined
  readonly sessionBodies?: Readonly<Record<string, string>> | undefined
  readonly sessionTitles?: Readonly<Record<string, string>> | undefined
  readonly sessionBranches?: Readonly<Record<string, string>> | undefined
  readonly sessionWorktrees?: Readonly<Record<string, string>> | undefined
  readonly searchQuery?: string | undefined
}): ResumePickerState {
  const showAll = options.showAllProjects ?? options.projectScope === "all"
  const projectScope: ResumeProjectScope =
    options.projectScope ?? (showAll ? "all" : "cwd")
  return {
    sessions: sortSessionsByUpdatedDesc(options.sessions),
    currentSessionId: options.currentSessionId,
    showAllProjects: showAll,
    projectScope,
    filterByBranch: options.filterByBranch ?? false,
    ...(options.currentBranch !== undefined ? { currentBranch: options.currentBranch } : {}),
    ...(options.currentCwd !== undefined ? { currentCwd: options.currentCwd } : {}),
    ...(options.currentWorktreeRoot !== undefined
      ? { currentWorktreeRoot: options.currentWorktreeRoot }
      : {}),
    ...(options.sessionBodies !== undefined ? { sessionBodies: options.sessionBodies } : {}),
    ...(options.sessionTitles !== undefined ? { sessionTitles: options.sessionTitles } : {}),
    ...(options.sessionBranches !== undefined ? { sessionBranches: options.sessionBranches } : {}),
    ...(options.sessionWorktrees !== undefined
      ? { sessionWorktrees: options.sessionWorktrees }
      : {}),
    searchQuery: options.searchQuery ?? "",
    selectedIndex: 0,
    scrollOffset: 0,
    mode: "list",
    previewSession: undefined
  }
}

function isSameOrChildPath(candidate: string, root: string): boolean {
  const normCandidate = path.resolve(candidate)
  const normRoot = path.resolve(root)
  if (normCandidate === normRoot) return true
  const rel = path.relative(normRoot, normCandidate)
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel)
}

export function filterResumeSessions(
  sessions: ReadonlyArray<SavedSessionSummary>,
  searchQuery: string,
  options?: ResumeFilterOptions
): ReadonlyArray<SavedSessionSummary> {
  let result = sessions

  // Branch filter (`Ctrl+B`)
  if (options?.filterByBranch && options.currentBranch && options.currentBranch.trim().length > 0) {
    const targetBranch = options.currentBranch.trim().toLowerCase()
    result = result.filter((session) => {
      const br = options.sessionBranches?.[session.sessionId]?.trim().toLowerCase()
      return br === targetBranch
    })
  }

  // Project / Worktree scope filter (`Ctrl+W`)
  if (options?.projectScope === "cwd" && options.currentCwd) {
    const targetCwd = path.resolve(options.currentCwd)
    result = result.filter((session) => path.resolve(session.cwd) === targetCwd)
  } else if (options?.projectScope === "worktree" && options.currentWorktreeRoot) {
    const targetRoot = path.resolve(options.currentWorktreeRoot)
    result = result.filter((session) => {
      const recordedWt = options.sessionWorktrees?.[session.sessionId]
      if (recordedWt && path.resolve(recordedWt) === targetRoot) return true
      return isSameOrChildPath(session.cwd, targetRoot)
    })
  }

  const trimmed = searchQuery.trim().toLowerCase()
  if (trimmed.length === 0) return result
  const tokens = trimmed.split(/\s+/).filter((token) => token.length > 0)
  if (tokens.length === 0) return result

  return result.filter((session) => {
    const customTitle = options?.sessionTitles?.[session.sessionId] ?? ""
    const bodyText = options?.sessionBodies?.[session.sessionId] ?? ""
    const branchText = options?.sessionBranches?.[session.sessionId] ?? ""
    const haystack = [
      customTitle,
      session.firstPrompt,
      bodyText,
      branchText,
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

export function getFilteredResumeSessions(
  state: ResumePickerState
): ReadonlyArray<SavedSessionSummary> {
  return filterResumeSessions(state.sessions, state.searchQuery, {
    sessionBodies: state.sessionBodies,
    sessionTitles: state.sessionTitles,
    sessionBranches: state.sessionBranches,
    sessionWorktrees: state.sessionWorktrees,
    filterByBranch: state.filterByBranch,
    currentBranch: state.currentBranch,
    projectScope: state.projectScope,
    currentCwd: state.currentCwd,
    currentWorktreeRoot: state.currentWorktreeRoot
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
  const filtered = getFilteredResumeSessions(state)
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

  // Inline session rename mode (`Ctrl+R`)
  if (state.mode === "rename") {
    if (key.name === "escape") {
      return {
        state: {
          ...state,
          mode: "list",
          renameTargetSessionId: undefined,
          renameBuffer: undefined
        },
        action: { type: "none" }
      }
    }
    if (key.name === "return" || key.name === "kpenter") {
      const target =
        state.sessions.find((s) => s.sessionId === state.renameTargetSessionId) ?? focused
      const newTitle = (state.renameBuffer ?? "").replace(/\s+/g, " ").trim()
      if (!target || newTitle.length === 0) {
        return {
          state: {
            ...state,
            mode: "list",
            renameTargetSessionId: undefined,
            renameBuffer: undefined
          },
          action: { type: "none" }
        }
      }
      const nextTitles: Record<string, string> = {
        ...(state.sessionTitles ?? {}),
        [target.sessionId]: newTitle
      }
      return {
        state: {
          ...state,
          mode: "list",
          sessionTitles: nextTitles,
          renameTargetSessionId: undefined,
          renameBuffer: undefined
        },
        action: { type: "rename", session: target, newTitle }
      }
    }
    if (key.name === "backspace" || key.name === "delete") {
      return {
        state: {
          ...state,
          renameBuffer: (state.renameBuffer ?? "").slice(0, -1)
        },
        action: { type: "none" }
      }
    }
    if (key.ctrl && key.name === "u") {
      return {
        state: { ...state, renameBuffer: "" },
        action: { type: "none" }
      }
    }
    const ch = extractPrintableChar(key)
    if (ch !== undefined) {
      return {
        state: { ...state, renameBuffer: (state.renameBuffer ?? "") + ch },
        action: { type: "none" }
      }
    }
    return { state, action: { type: "none" } }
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

  // `Ctrl+B`: toggle current git branch filter
  if (key.ctrl && key.name === "b") {
    const nextEnabled = !Boolean(state.filterByBranch)
    return {
      state: {
        ...state,
        mode: "list",
        previewSession: undefined,
        filterByBranch: nextEnabled,
        selectedIndex: 0,
        scrollOffset: 0
      },
      action: { type: "toggle-branch-filter", enabled: nextEnabled }
    }
  }

  // `Ctrl+W`: cycle worktree / all-projects / current-dir scope
  if (key.ctrl && key.name === "w") {
    const currentScope: ResumeProjectScope =
      state.projectScope ?? (state.showAllProjects ? "all" : "cwd")
    const nextScope: ResumeProjectScope =
      currentScope === "cwd"
        ? "worktree"
        : currentScope === "worktree"
          ? "all"
          : "cwd"
    return {
      state: {
        ...state,
        mode: "list",
        previewSession: undefined,
        projectScope: nextScope,
        showAllProjects: nextScope === "all",
        selectedIndex: 0,
        scrollOffset: 0
      },
      action: { type: "toggle-worktree-scope", scope: nextScope }
    }
  }

  // `Ctrl+R`: start inline session rename for the highlighted session
  if (key.ctrl && key.name === "r") {
    if (!focused) return { state, action: { type: "none" } }
    const initialTitle = getResumeSessionDisplayTitle(focused, state.sessionTitles)
    return {
      state: {
        ...state,
        mode: "rename",
        previewSession: undefined,
        renameTargetSessionId: focused.sessionId,
        renameBuffer: initialTitle
      },
      action: { type: "none" }
    }
  }

  // While in preview mode, ignore list-navigation/search typing except Esc/Enter/Ctrl+V/Ctrl+A/Ctrl+B/Ctrl+W/Ctrl+R.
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
  const filtered = getFilteredResumeSessions(state)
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

  // 2. Title bar: `Resume Session (1 of 12)` + scope & branch filters on the right
  const countLabel =
    filtered.length > 0 ? ` (${win.selectedIndex + 1} of ${filtered.length})` : " (0)"
  const activeScope: ResumeProjectScope =
    state.projectScope ?? (state.showAllProjects ? "all" : "cwd")
  const scopeLabel =
    activeScope === "all"
      ? "All projects"
      : activeScope === "worktree"
        ? "Worktree"
        : formatDisplayPath(options.cwd, homeDir, Math.max(16, Math.floor(contentWidth * 0.45)))
  const branchBadge =
    state.filterByBranch && state.currentBranch ? ` · branch:${state.currentBranch}` : ""
  const scopeBadge =
    activeScope === "all"
      ? " · all projects"
      : activeScope === "worktree"
        ? " · worktree"
        : ""
  const titleText =
    state.mode === "preview"
      ? "Session Preview"
      : state.mode === "rename"
        ? "Rename Session"
        : "Resume Session"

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
      content: t`${bold(fg(theme.text.accent)(titleText))}${fg(theme.text.muted)(countLabel)}${fg(theme.text.secondary)(`${scopeBadge}${branchBadge}`)}`,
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

  // 4. Rounded SearchBox or Inline Rename Box
  const hasQuery = state.searchQuery.length > 0
  const searchBox = new BoxRenderable(renderer, {
    width: "100%",
    height: 3,
    flexShrink: 0,
    marginTop: 1,
    border: true,
    borderStyle: "rounded",
    borderColor:
      state.mode === "rename" || hasQuery ? theme.text.accent : theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1,
    flexDirection: "row",
    alignItems: "center"
  })
  searchBox.add(
    new TextRenderable(renderer, {
      content:
        state.mode === "rename"
          ? t`${fg(theme.text.accent)("Rename: ")}${fg(theme.text.primary)(state.renameBuffer ?? "")}${fg(theme.text.accent)("▏")}`
          : hasQuery
            ? t`${fg(theme.text.accent)(`${RESUME_SEARCH_GLYPH} `)}${fg(theme.text.primary)(state.searchQuery)}${fg(theme.text.accent)("▏")}`
            : t`${fg(theme.text.muted)(`${RESUME_SEARCH_GLYPH} Search titles & transcript bodies…`)}`,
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
      const rawTitle = getResumeSessionDisplayTitle(session, state.sessionTitles)
      const displayTitle = truncateToCols(rawTitle, titleBudget)
      const sessionBranch = state.sessionBranches?.[session.sessionId]
      const baseMetadata = formatResumeSessionMetadata(session, {
        showProjectPath: state.showAllProjects || activeScope === "worktree",
        isCurrent,
        homeDir,
        nowMs: options.nowMs
      })
      const bodySnippet =
        hasQuery && !rawTitle.toLowerCase().includes(state.searchQuery.trim().toLowerCase())
          ? findSessionBodyMatchSnippet(state.sessionBodies?.[session.sessionId], state.searchQuery, 48)
          : undefined
      const metadata = [
        baseMetadata,
        ...(sessionBranch ? [sessionBranch] : []),
        ...(bodySnippet ? [`match: "${bodySnippet}"`] : [])
      ].join(" · ")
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
  const footerHint =
    state.mode === "rename"
      ? "Enter save title · ^U clear · Esc cancel rename"
      : hasQuery
        ? `↑/↓ move · Enter resume · ^B branch · ^W scope · ^R rename · ^V preview · Esc clear`
        : `↑/↓ move · Enter resume · ^B branch · ^W scope · ^R rename · ${toggleScopeHint} · ^V preview · Esc cancel`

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

export interface ResumePickerModalResult {
  readonly cancelled: boolean
  readonly selectedSession?: SavedSessionSummary | undefined
  readonly renamedSessions: Readonly<Record<string, string>>
}

export interface CreateResumePickerModalOptions {
  readonly initialState: ResumePickerState
  readonly visibleCount?: number | undefined
  readonly onAction?: ((action: ResumePickerAction, nextState: ResumePickerState) => void) | undefined
  readonly onRenamePersist?: ((session: SavedSessionSummary, newTitle: string) => void) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onResolve?: ((result: ResumePickerModalResult) => void) | undefined
}

/**
 * Wrap the upgraded `/resume` picker in a `ModalOverlayDescriptor` so Wave 4A
 * can mount it directly onto `ModalStackController`.
 */
export function createResumePickerModalDescriptor(
  options: CreateResumePickerModalOptions
): {
  readonly getState: () => ResumePickerState
  readonly setState: (next: ResumePickerState) => void
  readonly descriptor: ModalOverlayDescriptor<ResumePickerState, ResumePickerModalResult>
} {
  let state = options.initialState
  let visibleCount = Math.max(1, options.visibleCount ?? 6)
  const renamed: Record<string, string> = {}

  const handleKey = (key: ModalKeyInput): ModalKeyResult<ResumePickerModalResult> => {
    const reduced = reduceResumePickerKey(state, key, visibleCount)
    state = reduced.state
    options.onAction?.(reduced.action, state)

    if (reduced.action.type === "rename") {
      renamed[reduced.action.session.sessionId] = reduced.action.newTitle
      if (options.onRenamePersist) {
        options.onRenamePersist(reduced.action.session, reduced.action.newTitle)
      } else if (reduced.action.session.filePath) {
        persistSessionRename(reduced.action.session.filePath, reduced.action.newTitle)
      }
      options.onChange?.()
      return { handled: true, redraw: true }
    }

    if (reduced.action.type === "select") {
      const result: ResumePickerModalResult = {
        cancelled: false,
        selectedSession: reduced.action.session,
        renamedSessions: { ...renamed }
      }
      options.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    if (reduced.action.type === "cancel") {
      const result: ResumePickerModalResult = {
        cancelled: true,
        renamedSessions: { ...renamed }
      }
      options.onResolve?.(result)
      return { handled: true, close: true, result }
    }

    options.onChange?.()
    return { handled: true, redraw: true }
  }

  const descriptor: ModalOverlayDescriptor<ResumePickerState, ResumePickerModalResult> = {
    id: "resume-picker-modal",
    kind: "resume-picker",
    title: "Resume Session",
    priority: "modal",
    dismissible: true,
    getState: () => state,
    handleKey,
    onResize: (_cols, rows) => {
      visibleCount = computeResumeVisibleCount(rows)
    }
  }

  return {
    getState: () => state,
    setState: (next) => {
      state = next
    },
    descriptor
  }
}
