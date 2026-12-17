import { Option, Schema } from "effect"
import type { AgentRuntimeCapabilities } from "./agent-runtimes.ts"
import { recordNonFatalError } from "./error-format.ts"

export const WorkspaceModeKind = Schema.Literals(["code", "knowledge"])
export type WorkspaceModeKind = typeof WorkspaceModeKind.Type

export interface InferWorkspaceModeInput {
  readonly hasGitRepo?: boolean | null | undefined
  readonly repoCount?: number | null | undefined
  readonly workspacePath?: string | null | undefined
  readonly runtimeHasWorkspaceFs?: boolean | null | undefined
  readonly explicitMode?: WorkspaceModeKind | null | undefined
}

const NON_REPO_WORKSPACE_PATH_RE =
  /^(?:\/?(?:knowledge|briefings?|reader|notes|research|inbox|empty|scratch)(?:\/|$)|\/workspace\/(?:empty|knowledge|briefings?|reader|notes|research)(?:\/|$))/i

export const inferWorkspaceMode = (input: InferWorkspaceModeInput): WorkspaceModeKind => {
  if (input.explicitMode === "code" || input.explicitMode === "knowledge") {
    return input.explicitMode
  }
  if (input.runtimeHasWorkspaceFs === false) {
    return "knowledge"
  }
  if (input.hasGitRepo === true) {
    return "code"
  }
  if (typeof input.repoCount === "number" && Number.isFinite(input.repoCount)) {
    if (input.repoCount > 0) return "code"
    return "knowledge"
  }
  if (input.hasGitRepo === false) {
    return "knowledge"
  }
  const cleanPath = (input.workspacePath ?? "").trim()
  if (cleanPath.length === 0 || cleanPath === "/" || NON_REPO_WORKSPACE_PATH_RE.test(cleanPath)) {
    return "knowledge"
  }
  return "code"
}

export const KnowledgeSourceItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  url: Schema.String,
  kind: Schema.Literals(["url", "arxiv", "pdf", "briefing", "citation"]),
  domain: Schema.String,
  excerpt: Schema.optional(Schema.String)
})
export type KnowledgeSourceItem = typeof KnowledgeSourceItem.Type

export const KnowledgeCanvasItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  versionLabel: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
  html: Schema.optional(Schema.String),
  perspectives: Schema.optional(Schema.Array(Schema.String))
})
export type KnowledgeCanvasItem = typeof KnowledgeCanvasItem.Type

export const KnowledgeDraftItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  kind: Schema.Literals(["reply", "note", "brief", "outline"]),
  body: Schema.String,
  updatedAtLabel: Schema.optional(Schema.String)
})
export type KnowledgeDraftItem = typeof KnowledgeDraftItem.Type

/**
 * Per-thread resizable, maximizable, reorderable multi-tab right panel state model
 * and pure reducer. Hosts all workspace, remote-runtime, and knowledge/reader
 * right-panel tab kinds:
 *   1. `diff`
 *   2. `files`
 *   3. `file` (supports multiple open file tabs)
 *   4. `preview`
 *   5. `pull-request`
 *   6. `side-chat` (`/side` and `/btw` side conversations)
 *   7. `activity` (session telemetry & turn checkpoints)
 *   8. `remote-session` (hosted SaaS / remote daemon session overview)
 *   9. `artifacts` (synced remote artifacts & outputs)
 *  10. `sources` (Knowledge/Reader mode ingested URLs, PDFs, arXiv papers & citations)
 *  11. `canvas` (Knowledge/Reader mode `html_render` multi-perspective visual explainers)
 *  12. `drafts` (Knowledge/Reader mode pending replies, notes & write-ups)
 */

export const RIGHT_PANEL_TAB_KINDS = [
  "diff",
  "files",
  "file",
  "preview",
  "pull-request",
  "side-chat",
  "activity",
  "remote-session",
  "artifacts",
  "sources",
  "canvas",
  "drafts"
] as const

export const RightPanelTabKind = Schema.Literals(RIGHT_PANEL_TAB_KINDS)
export type RightPanelTabKind = typeof RightPanelTabKind.Type

export const RightPanelTab = Schema.Struct({
  id: Schema.String,
  kind: RightPanelTabKind,
  title: Schema.String,
  /** Relative workspace path for `file` tabs. */
  path: Schema.optional(Schema.String),
  revealLine: Schema.optional(Schema.NullOr(Schema.Number)),
  /** Side-chat conversation ID & parent session ID for `side-chat` tabs. */
  sideChatId: Schema.optional(Schema.String),
  parentSessionId: Schema.optional(Schema.String),
  initialPrompt: Schema.optional(Schema.String),
  /** PR metadata for `pull-request` tabs. */
  projectId: Schema.optional(Schema.String),
  repoSlug: Schema.optional(Schema.String),
  prNumber: Schema.optional(Schema.Number),
  prProvider: Schema.optional(Schema.Literals(["github", "gitlab"]))
})
export type RightPanelTab = typeof RightPanelTab.Type

export const RIGHT_PANEL_DEFAULT_WIDTH_PX = 420
export const RIGHT_PANEL_MIN_WIDTH_PX = 300
export const RIGHT_PANEL_MAX_WIDTH_PX = 920
export const MAX_CLOSED_TAB_HISTORY = 24

export const ThreadRightPanelState = Schema.Struct({
  isOpen: Schema.Boolean,
  activeTabId: Schema.NullOr(Schema.String),
  tabs: Schema.Array(RightPanelTab),
  closedTabs: Schema.Array(RightPanelTab),
  maximized: Schema.Boolean,
  widthPx: Schema.Number
})
export type ThreadRightPanelState = typeof ThreadRightPanelState.Type

export const RightPanelLayoutState = Schema.Struct({
  byThreadId: Schema.Record(Schema.String, ThreadRightPanelState)
})
export type RightPanelLayoutState = typeof RightPanelLayoutState.Type

export const clampRightPanelWidth = (widthPx: number): number => {
  if (!Number.isFinite(widthPx)) return RIGHT_PANEL_DEFAULT_WIDTH_PX
  return Math.max(RIGHT_PANEL_MIN_WIDTH_PX, Math.min(RIGHT_PANEL_MAX_WIDTH_PX, Math.round(widthPx)))
}

export const fileBasename = (relativePath: string): string => {
  const cleaned = relativePath.trim().replace(/\\/g, "/")
  const idx = cleaned.lastIndexOf("/")
  return idx >= 0 && idx + 1 < cleaned.length ? cleaned.slice(idx + 1) : cleaned || "File"
}

export const makeDefaultRightPanelTabs = (): ReadonlyArray<RightPanelTab> => [
  { id: "diff", kind: "diff", title: "Diff" },
  { id: "files", kind: "files", title: "Files" },
  { id: "preview", kind: "preview", title: "Preview" },
  { id: "activity", kind: "activity", title: "Activity" }
]

export const makeRemoteRightPanelTabs = (): ReadonlyArray<RightPanelTab> => [
  { id: "remote-session", kind: "remote-session", title: "Remote Session" },
  { id: "pull-request", kind: "pull-request", title: "Linked PR" },
  { id: "artifacts", kind: "artifacts", title: "Artifacts" },
  { id: "activity", kind: "activity", title: "Activity" },
  { id: "side-chat", kind: "side-chat", title: "Side Chat" }
]

export const makeKnowledgeRightPanelTabs = (): ReadonlyArray<RightPanelTab> => [
  { id: "sources", kind: "sources", title: "Sources" },
  { id: "canvas", kind: "canvas", title: "Canvas" },
  { id: "drafts", kind: "drafts", title: "Drafts" },
  { id: "side-chat", kind: "side-chat", title: "Side Chat" }
]

export type AdaptiveWorkbenchMode = "workspace" | "remote" | "knowledge"

export interface AdaptiveWorkbenchTabPlan {
  readonly mode: AdaptiveWorkbenchMode
  readonly defaultTabs: ReadonlyArray<RightPanelTab>
  readonly defaultActiveTabId: string
  readonly addableKinds: ReadonlyArray<RightPanelTabKind>
  readonly supportsLocalWorkspaceQueries: boolean
}

export interface ResolveAdaptiveWorkbenchOptions {
  readonly workspaceMode?: WorkspaceModeKind | null | undefined
}

/**
 * Resolves the right-panel workbench tabs truthfully from the active runtime's
 * declared `AgentRuntimeCapabilities` (#47 / ACP-6) and inferred `workspaceMode`
 * (#52 / ADE-4).
 *
 * - Non-repo Knowledge/Reader mode (`workspaceMode === "knowledge"`) adapts cleanly
 *   to `Sources`, `Canvas` (`html_render` "5 versions"), `Drafts`, and `Side Chat`
 *   with zero git/code chrome and zero broken local-disk queries.
 * - Full workspace runtimes (native, local ACP, Cloud Sandbox, or omitted
 *   capabilities in `"code"` mode) retain the complete workspace tabs (`Diff`,
 *   `Files`, `Preview`, `Activity` + addable `Pull Request` & `Side Chat`).
 * - Hosted SaaS loops & non-repo daemons (`hasWorkspaceFs === false` or
 *   `hasDiffs === false && hasTerminal === false`) adapt cleanly to `Remote Session`,
 *   `Linked PR`, `Artifacts`, `Activity`, and `Side Chat`.
 */
export const resolveAdaptiveWorkbenchTabs = (
  capabilities?: AgentRuntimeCapabilities | null | undefined,
  options?: ResolveAdaptiveWorkbenchOptions | undefined
): AdaptiveWorkbenchTabPlan => {
  if (options?.workspaceMode === "knowledge") {
    const defaultTabs = makeKnowledgeRightPanelTabs()
    return {
      mode: "knowledge",
      defaultTabs,
      defaultActiveTabId: "sources",
      addableKinds: ["sources", "canvas", "drafts", "side-chat", "activity"],
      supportsLocalWorkspaceQueries: false
    }
  }

  const isRemoteOnly =
    capabilities !== undefined &&
    capabilities !== null &&
    (capabilities.hasWorkspaceFs === false ||
      (capabilities.hasDiffs === false && capabilities.hasTerminal === false))

  if (isRemoteOnly) {
    const defaultTabs = makeRemoteRightPanelTabs()
    return {
      mode: "remote",
      defaultTabs,
      defaultActiveTabId: "remote-session",
      addableKinds: ["remote-session", "pull-request", "artifacts", "activity", "side-chat"],
      supportsLocalWorkspaceQueries: false
    }
  }

  const defaultTabs = makeDefaultRightPanelTabs()
  return {
    mode: "workspace",
    defaultTabs,
    defaultActiveTabId: "diff",
    addableKinds: ["diff", "files", "preview", "pull-request", "side-chat", "activity"],
    supportsLocalWorkspaceQueries: true
  }
}

export const createEmptyThreadRightPanelState = (
  initialTabId: string | null = "diff",
  capabilities?: AgentRuntimeCapabilities | null | undefined,
  options?: ResolveAdaptiveWorkbenchOptions | undefined
): ThreadRightPanelState => {
  const plan = resolveAdaptiveWorkbenchTabs(capabilities, options)
  const tabs = [...plan.defaultTabs]
  const resolvedInitial =
    plan.mode === "remote" || plan.mode === "knowledge"
      ? plan.defaultActiveTabId
      : (initialTabId ?? (tabs[0]?.id ?? null))
  return {
    isOpen: false,
    activeTabId: resolvedInitial,
    tabs,
    closedTabs: [],
    maximized: false,
    widthPx: RIGHT_PANEL_DEFAULT_WIDTH_PX
  }
}

export const makeSingletonTab = (
  kind:
    | "diff"
    | "files"
    | "preview"
    | "activity"
    | "remote-session"
    | "artifacts"
    | "sources"
    | "canvas"
    | "drafts"
): RightPanelTab => {
  switch (kind) {
    case "diff":
      return { id: "diff", kind: "diff", title: "Diff" }
    case "files":
      return { id: "files", kind: "files", title: "Files" }
    case "preview":
      return { id: "preview", kind: "preview", title: "Preview" }
    case "activity":
      return { id: "activity", kind: "activity", title: "Activity" }
    case "remote-session":
      return { id: "remote-session", kind: "remote-session", title: "Remote Session" }
    case "artifacts":
      return { id: "artifacts", kind: "artifacts", title: "Artifacts" }
    case "sources":
      return { id: "sources", kind: "sources", title: "Sources" }
    case "canvas":
      return { id: "canvas", kind: "canvas", title: "Canvas" }
    case "drafts":
      return { id: "drafts", kind: "drafts", title: "Drafts" }
  }
}

export const makeFileTab = (path: string, revealLine?: number | null): RightPanelTab => ({
  id: `file:${path}`,
  kind: "file",
  title: fileBasename(path),
  path,
  ...(revealLine !== undefined ? { revealLine } : {})
})

export const makePullRequestTab = (opts?: {
  readonly projectId?: string | undefined
  readonly repoSlug?: string | undefined
  readonly prNumber?: number | undefined
  readonly provider?: "github" | "gitlab" | undefined
}): RightPanelTab => {
  const hasSpecific = Boolean(opts?.repoSlug && opts?.prNumber !== undefined)
  const id = hasSpecific
    ? `pull-request:${opts!.repoSlug}#${opts!.prNumber}`
    : "pull-request"
  const title = hasSpecific ? `PR #${opts!.prNumber}` : "Pull Request"
  return {
    id,
    kind: "pull-request",
    title,
    ...(opts?.projectId ? { projectId: opts.projectId } : {}),
    ...(opts?.repoSlug ? { repoSlug: opts.repoSlug } : {}),
    ...(opts?.prNumber !== undefined ? { prNumber: opts.prNumber } : {}),
    ...(opts?.provider ? { prProvider: opts.provider } : {})
  }
}

export const makeSideChatTab = (opts: {
  readonly sideChatId: string
  readonly parentSessionId: string
  readonly title?: string | undefined
  readonly initialPrompt?: string | undefined
}): RightPanelTab => ({
  id: `side-chat:${opts.sideChatId}`,
  kind: "side-chat",
  title:
    opts.title && opts.title.trim().length > 0
      ? opts.title.trim().slice(0, 32)
      : "Side chat",
  sideChatId: opts.sideChatId,
  parentSessionId: opts.parentSessionId,
  ...(opts.initialPrompt && opts.initialPrompt.trim().length > 0
    ? { initialPrompt: opts.initialPrompt.trim() }
    : {})
})

// ---- Pure Per-Thread State Reducer ----

export const openOrFocusTab = (
  state: ThreadRightPanelState,
  tab: RightPanelTab,
  opts?: { readonly activate?: boolean | undefined }
): ThreadRightPanelState => {
  const activate = opts?.activate !== false
  const existingIdx = state.tabs.findIndex((t) => t.id === tab.id)
  const nextTabs =
    existingIdx >= 0
      ? state.tabs.map((t, i) => (i === existingIdx ? { ...t, ...tab } : t))
      : [...state.tabs, tab]
  const nextClosed = state.closedTabs.filter((t) => t.id !== tab.id)
  return {
    ...state,
    isOpen: true,
    tabs: nextTabs,
    closedTabs: nextClosed,
    activeTabId: activate ? tab.id : (state.activeTabId ?? tab.id)
  }
}

export const focusRightPanelTab = (
  state: ThreadRightPanelState,
  tabId: string
): ThreadRightPanelState => {
  if (!state.tabs.some((t) => t.id === tabId)) return state
  return {
    ...state,
    isOpen: true,
    activeTabId: tabId
  }
}

export const cycleRightPanelTab = (
  state: ThreadRightPanelState,
  delta: 1 | -1
): ThreadRightPanelState => {
  if (state.tabs.length === 0) return state
  const currentIdx = state.tabs.findIndex((t) => t.id === state.activeTabId)
  const baseIdx = currentIdx >= 0 ? currentIdx : 0
  const nextIdx = (baseIdx + delta + state.tabs.length) % state.tabs.length
  return {
    ...state,
    isOpen: true,
    activeTabId: state.tabs[nextIdx]!.id
  }
}

export const closeRightPanelTab = (
  state: ThreadRightPanelState,
  tabId: string
): ThreadRightPanelState => {
  const idx = state.tabs.findIndex((t) => t.id === tabId)
  if (idx === -1) return state
  const removed = state.tabs[idx]!
  const nextTabs = [...state.tabs.slice(0, idx), ...state.tabs.slice(idx + 1)]
  const nextClosed = [
    removed,
    ...state.closedTabs.filter((t) => t.id !== removed.id)
  ].slice(0, MAX_CLOSED_TAB_HISTORY)

  let nextActiveId = state.activeTabId
  if (state.activeTabId === tabId) {
    if (nextTabs.length === 0) {
      nextActiveId = null
    } else {
      const fallbackIdx = Math.min(idx, nextTabs.length - 1)
      nextActiveId = nextTabs[fallbackIdx]!.id
    }
  }
  return {
    ...state,
    tabs: nextTabs,
    closedTabs: nextClosed,
    activeTabId: nextActiveId
  }
}

export const closeOtherRightPanelTabs = (
  state: ThreadRightPanelState,
  keepTabId: string
): ThreadRightPanelState => {
  const kept = state.tabs.find((t) => t.id === keepTabId)
  if (!kept) return state
  const removed = state.tabs.filter((t) => t.id !== keepTabId)
  if (removed.length === 0) return state
  const removedIds = new Set(removed.map((t) => t.id))
  const nextClosed = [
    ...removed.reverse(),
    ...state.closedTabs.filter((t) => !removedIds.has(t.id))
  ].slice(0, MAX_CLOSED_TAB_HISTORY)
  return {
    ...state,
    tabs: [kept],
    closedTabs: nextClosed,
    activeTabId: kept.id
  }
}

export const closeRightPanelTabsToRight = (
  state: ThreadRightPanelState,
  anchorTabId: string
): ThreadRightPanelState => {
  const idx = state.tabs.findIndex((t) => t.id === anchorTabId)
  if (idx === -1 || idx === state.tabs.length - 1) return state
  const kept = state.tabs.slice(0, idx + 1)
  const removed = state.tabs.slice(idx + 1)
  const removedIds = new Set(removed.map((t) => t.id))
  const nextClosed = [
    ...removed.reverse(),
    ...state.closedTabs.filter((t) => !removedIds.has(t.id))
  ].slice(0, MAX_CLOSED_TAB_HISTORY)
  const activeStillKept = kept.some((t) => t.id === state.activeTabId)
  return {
    ...state,
    tabs: kept,
    closedTabs: nextClosed,
    activeTabId: activeStillKept ? state.activeTabId : anchorTabId
  }
}

export const reopenLastClosedRightPanelTab = (
  state: ThreadRightPanelState
): ThreadRightPanelState => {
  if (state.closedTabs.length === 0) return state
  const [restored, ...remainingClosed] = state.closedTabs
  if (!restored) return state
  const alreadyPresent = state.tabs.some((t) => t.id === restored.id)
  return {
    ...state,
    isOpen: true,
    tabs: alreadyPresent ? state.tabs : [...state.tabs, restored],
    closedTabs: remainingClosed,
    activeTabId: restored.id
  }
}

export const reorderRightPanelTabs = (
  state: ThreadRightPanelState,
  sourceTabId: string,
  targetTabId: string
): ThreadRightPanelState => {
  if (sourceTabId === targetTabId) return state
  const fromIdx = state.tabs.findIndex((t) => t.id === sourceTabId)
  const toIdx = state.tabs.findIndex((t) => t.id === targetTabId)
  if (fromIdx === -1 || toIdx === -1) return state
  const nextTabs = [...state.tabs]
  const [moved] = nextTabs.splice(fromIdx, 1)
  if (!moved) return state
  nextTabs.splice(toIdx, 0, moved)
  return {
    ...state,
    tabs: nextTabs
  }
}

export const moveRightPanelTabByDelta = (
  state: ThreadRightPanelState,
  tabId: string,
  delta: -1 | 1
): ThreadRightPanelState => {
  const idx = state.tabs.findIndex((t) => t.id === tabId)
  if (idx === -1) return state
  const nextIdx = Math.max(0, Math.min(state.tabs.length - 1, idx + delta))
  if (nextIdx === idx) return state
  const nextTabs = [...state.tabs]
  const [moved] = nextTabs.splice(idx, 1)
  if (!moved) return state
  nextTabs.splice(nextIdx, 0, moved)
  return {
    ...state,
    tabs: nextTabs
  }
}

export const toggleRightPanelMaximized = (
  state: ThreadRightPanelState,
  explicit?: boolean
): ThreadRightPanelState => ({
  ...state,
  isOpen: true,
  maximized: explicit !== undefined ? explicit : !state.maximized
})

export const resizeRightPanel = (
  state: ThreadRightPanelState,
  widthPx: number
): ThreadRightPanelState => ({
  ...state,
  widthPx: clampRightPanelWidth(widthPx)
})

// ---- Multi-Thread Store Helpers ----

export const getThreadRightPanelState = (
  layout: RightPanelLayoutState,
  threadId: string,
  fallbackTabId: string | null = "diff"
): ThreadRightPanelState =>
  layout.byThreadId[threadId] ?? createEmptyThreadRightPanelState(fallbackTabId)

export const updateThreadRightPanelState = (
  layout: RightPanelLayoutState,
  threadId: string,
  updater: (current: ThreadRightPanelState) => ThreadRightPanelState
): RightPanelLayoutState => {
  const current = getThreadRightPanelState(layout, threadId)
  const next = updater(current)
  if (next === current) return layout
  return {
    byThreadId: {
      ...layout.byThreadId,
      [threadId]: next
    }
  }
}

/** Maps legacy InspectorTab values (`diffs | files | preview | activity`) to RightPanelTab ids. */
export const legacyInspectorTabToRightPanelTab = (
  tab: "diffs" | "files" | "preview" | "activity"
): RightPanelTab => {
  switch (tab) {
    case "diffs":
      return makeSingletonTab("diff")
    case "files":
      return makeSingletonTab("files")
    case "preview":
      return makeSingletonTab("preview")
    case "activity":
      return makeSingletonTab("activity")
  }
}

export const rightPanelTabToLegacyInspectorTab = (
  tab: RightPanelTab | null
): "diffs" | "files" | "preview" | "activity" => {
  if (!tab) return "diffs"
  switch (tab.kind) {
    case "diff":
      return "diffs"
    case "files":
    case "file":
      return "files"
    case "preview":
      return "preview"
    case "activity":
    case "pull-request":
    case "side-chat":
    case "remote-session":
    case "artifacts":
    case "sources":
    case "canvas":
    case "drafts":
      return "activity"
  }
}

// ---- Local Persistence ----

const RIGHT_PANEL_STORAGE_KEY = "openagents:right-panel-layout:v1"
const RightPanelLayoutJsonSchema = Schema.fromJsonString(RightPanelLayoutState)
const decodeRightPanelLayoutJson = Schema.decodeUnknownOption(RightPanelLayoutJsonSchema)

export const readLocalRightPanelLayout = (): RightPanelLayoutState => {
  if (typeof window === "undefined") return { byThreadId: {} }
  try {
    const raw = window.localStorage.getItem(RIGHT_PANEL_STORAGE_KEY)
    if (!raw) return { byThreadId: {} }
    const decoded = decodeRightPanelLayoutJson(raw)
    if (Option.isSome(decoded)) return decoded.value
  } catch (err) {
    recordNonFatalError("right-panel.readLocalRightPanelLayout", err)
  }
  return { byThreadId: {} }
}

export const writeLocalRightPanelLayout = (layout: RightPanelLayoutState): void => {
  if (typeof window === "undefined") return
  try {
    // Keep at most 40 threads in localStorage so storage stays compact
    const entries = Object.entries(layout.byThreadId)
    const trimmed =
      entries.length > 40 ? Object.fromEntries(entries.slice(entries.length - 40)) : layout.byThreadId
    window.localStorage.setItem(
      RIGHT_PANEL_STORAGE_KEY,
      JSON.stringify({ byThreadId: trimmed })
    )
  } catch (err) {
    recordNonFatalError("right-panel.writeLocalRightPanelLayout", err)
  }
}

// ---- Cross-Thread Pinned Reference Tabs (#56 / ADE-8) ----

export const MAX_PINNED_REFERENCE_TABS = 12

export const PinnedReferenceTab = Schema.Struct({
  pinId: Schema.String,
  sourceSessionId: Schema.String,
  sourceThreadTitle: Schema.String,
  tab: RightPanelTab,
  pinnedAtMs: Schema.Number,
  sources: Schema.optional(Schema.Array(KnowledgeSourceItem)),
  canvases: Schema.optional(Schema.Array(KnowledgeCanvasItem)),
  drafts: Schema.optional(Schema.Array(KnowledgeDraftItem)),
  previewUrl: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String)
})
export type PinnedReferenceTab = typeof PinnedReferenceTab.Type

export const makePinnedReferenceTabId = (sourceSessionId: string, tabId: string): string =>
  `${sourceSessionId.trim()}::${tabId.trim()}`

export const isTabPinnedReference = (
  pinned: ReadonlyArray<PinnedReferenceTab>,
  sourceSessionId: string,
  tabId: string
): boolean => {
  const targetPinId = makePinnedReferenceTabId(sourceSessionId, tabId)
  return pinned.some((entry) => entry.pinId === targetPinId)
}

export const pinReferenceTab = (
  pinned: ReadonlyArray<PinnedReferenceTab>,
  entry: PinnedReferenceTab,
  maxCount: number = MAX_PINNED_REFERENCE_TABS
): Array<PinnedReferenceTab> => {
  const filtered = pinned.filter((item) => item.pinId !== entry.pinId)
  return [entry, ...filtered].slice(0, Math.max(1, maxCount))
}

export const unpinReferenceTab = (
  pinned: ReadonlyArray<PinnedReferenceTab>,
  pinId: string
): Array<PinnedReferenceTab> => pinned.filter((item) => item.pinId !== pinId)

const PINNED_REFERENCE_TABS_STORAGE_KEY = "openagents:pinned-reference-tabs:v1"
const PinnedReferenceTabsJsonSchema = Schema.fromJsonString(Schema.Array(PinnedReferenceTab))
const decodePinnedReferenceTabsJson = Schema.decodeUnknownOption(PinnedReferenceTabsJsonSchema)

export const readLocalPinnedReferenceTabs = (): Array<PinnedReferenceTab> => {
  if (typeof window === "undefined") return []
  try {
    const raw = window.localStorage.getItem(PINNED_REFERENCE_TABS_STORAGE_KEY)
    if (!raw) return []
    const decoded = decodePinnedReferenceTabsJson(raw)
    if (Option.isSome(decoded)) return [...decoded.value].slice(0, MAX_PINNED_REFERENCE_TABS)
  } catch (err) {
    recordNonFatalError("right-panel.readLocalPinnedReferenceTabs", err)
  }
  return []
}

export const writeLocalPinnedReferenceTabs = (tabs: ReadonlyArray<PinnedReferenceTab>): void => {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(
      PINNED_REFERENCE_TABS_STORAGE_KEY,
      JSON.stringify(tabs.slice(0, MAX_PINNED_REFERENCE_TABS))
    )
  } catch (err) {
    recordNonFatalError("right-panel.writeLocalPinnedReferenceTabs", err)
  }
}
