/**
 * Layer 7 — Unified Fuzzy `GlobalSearchModal` Palette (`Ctrl+P` / Command Palette, `R2-27`).
 *
 * Built on `src/tui/modalPrimitives.ts` (`TabbedModalFrame`, `ModalOverlayDescriptor`).
 * Searches across commands, workspace files, recent sessions, skills, and MCP prompts
 * with category filter tabs, power-user query prefixes (`>`, `@`, `#`, `/`, `:`),
 * subsequence fuzzy scoring with matched character indices, live preview pane,
 * and keyboard dispatch.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type { DiscoveredSkillEntry } from "../skills/discovery.ts"
import type { SlashCommandDescriptor } from "./autocomplete.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalTabSpec,
  type TabbedModalFrame
} from "./modalPrimitives.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export type GlobalSearchCategory =
  | "all"
  | "commands"
  | "files"
  | "sessions"
  | "skills"
  | "mcp"

export type GlobalSearchItemCategory = Exclude<GlobalSearchCategory, "all">

export interface GlobalSearchItem {
  readonly id: string
  readonly category: GlobalSearchItemCategory
  readonly title: string
  readonly subtitle?: string | undefined
  readonly keywords?: ReadonlyArray<string> | undefined
  readonly badge?: string | undefined
  readonly preview?: string | undefined
  readonly payload?: unknown
}

export interface FuzzyMatchScore {
  readonly matched: boolean
  readonly score: number
  readonly matchedIndices: ReadonlyArray<number>
}

export interface GlobalSearchMatch {
  readonly item: GlobalSearchItem
  readonly score: number
  readonly titleMatchedIndices: ReadonlyArray<number>
}

export interface GlobalSearchSessionInput {
  readonly id: string
  readonly title: string
  readonly summary?: string | undefined
  readonly updatedAt?: string | number | undefined
  readonly branch?: string | undefined
  readonly turnCount?: number | undefined
}

export interface GlobalSearchMcpPromptInput {
  readonly server: string
  readonly name: string
  readonly description?: string | undefined
  readonly arguments?: ReadonlyArray<{ readonly name: string; readonly required?: boolean | undefined }> | undefined
}

export interface GlobalSearchModalState {
  readonly activeTabId: GlobalSearchCategory
  readonly tabs: ReadonlyArray<ModalTabSpec<GlobalSearchCategory>>
  readonly query: string
  readonly effectiveCategory: GlobalSearchCategory
  readonly effectiveQuery: string
  readonly totalItems: number
  readonly matches: ReadonlyArray<GlobalSearchMatch>
  readonly selectedIndex: number
  readonly listScrollOffset: number
  readonly maxVisibleRows: number
  readonly previewScrollOffset: number
  readonly previewViewportLines: number
  readonly previewContent: string
  readonly notice?: string | undefined
}

export type GlobalSearchModalResult =
  | { readonly action: "close" }
  | { readonly action: "select"; readonly item: GlobalSearchItem }

export interface CreateGlobalSearchModalOptions {
  readonly items?: ReadonlyArray<GlobalSearchItem> | undefined
  readonly commands?: ReadonlyArray<SlashCommandDescriptor> | undefined
  readonly files?: ReadonlyArray<string> | undefined
  readonly sessions?: ReadonlyArray<GlobalSearchSessionInput> | undefined
  readonly skills?: ReadonlyArray<DiscoveredSkillEntry> | undefined
  readonly mcpPrompts?: ReadonlyArray<GlobalSearchMcpPromptInput> | undefined
  readonly initialCategory?: GlobalSearchCategory | undefined
  readonly initialQuery?: string | undefined
  readonly maxVisibleRows?: number | undefined
  readonly previewViewportLines?: number | undefined
  readonly maxResults?: number | undefined
  readonly loadPreview?: ((item: GlobalSearchItem) => string | undefined) | undefined
  readonly onSelect?: ((item: GlobalSearchItem) => void) | undefined
  readonly onClose?: ((result: GlobalSearchModalResult | undefined) => void) | undefined
  readonly onChange?: (() => void) | undefined
}

const CATEGORY_LABELS: Readonly<Record<GlobalSearchItemCategory, string>> = {
  commands: "cmd",
  files: "file",
  sessions: "session",
  skills: "skill",
  mcp: "mcp"
}

const QUERY_PREFIX_TO_CATEGORY: Readonly<Record<string, GlobalSearchItemCategory>> = {
  ">": "commands",
  "@": "files",
  "#": "sessions",
  "/": "skills",
  ":": "mcp"
}

// ---------------------------------------------------------------------------
// Subsequence Fuzzy Matcher (reusable across palettes)
// ---------------------------------------------------------------------------

function isBoundaryChar(prev: string | undefined, curr: string): boolean {
  if (prev === undefined) return true
  if (
    prev === "/" ||
    prev === "\\" ||
    prev === "-" ||
    prev === "_" ||
    prev === "." ||
    prev === " " ||
    prev === ":"
  ) {
    return true
  }
  // camelCase boundary
  if (prev >= "a" && prev <= "z" && curr >= "A" && curr <= "Z") return true
  return false
}

/**
 * Deterministic subsequence fuzzy scorer awarding bonuses for prefix matches,
 * contiguous runs, word/path boundaries, and shorter target strings.
 */
export function fuzzyScoreMatch(rawQuery: string, rawTarget: string): FuzzyMatchScore {
  const query = rawQuery.trim().toLowerCase()
  if (query.length === 0) {
    return { matched: true, score: 1, matchedIndices: [] }
  }
  if (rawTarget.length === 0) {
    return { matched: false, score: 0, matchedIndices: [] }
  }

  const targetLower = rawTarget.toLowerCase()
  if (targetLower === query) {
    const indices = Array.from({ length: rawTarget.length }, (_, i) => i)
    return { matched: true, score: 10_000 + query.length * 20, matchedIndices: indices }
  }

  // Fast substring check for bonus scoring, while still computing best subsequence indices
  const indices: Array<number> = []
  let qIdx = 0
  let score = 0
  let consecutive = 0

  for (let tIdx = 0; tIdx < targetLower.length && qIdx < query.length; tIdx += 1) {
    if (targetLower[tIdx] === query[qIdx]) {
      indices.push(tIdx)
      consecutive += 1
      score += 10
      if (consecutive > 1) {
        score += 12 * Math.min(consecutive, 6)
      }
      if (tIdx === 0) {
        score += 25
      } else if (isBoundaryChar(rawTarget[tIdx - 1], rawTarget[tIdx]!)) {
        score += 18
      }
      qIdx += 1
    } else {
      consecutive = 0
      score -= 1
    }
  }

  if (qIdx < query.length) {
    return { matched: false, score: 0, matchedIndices: [] }
  }

  if (targetLower.startsWith(query)) {
    score += 150
  } else if (targetLower.includes(query)) {
    score += 60
  }

  // Prefer tighter/shorter targets when match quality is otherwise equal
  score += Math.max(0, 40 - Math.min(40, rawTarget.length - query.length))

  return {
    matched: true,
    score: Math.max(1, score),
    matchedIndices: indices
  }
}

// ---------------------------------------------------------------------------
// Source Converters
// ---------------------------------------------------------------------------

export function commandsToGlobalSearchItems(
  commands: ReadonlyArray<SlashCommandDescriptor>
): ReadonlyArray<GlobalSearchItem> {
  return commands.map((cmd) => {
    const aliasText =
      cmd.aliases && cmd.aliases.length > 0
        ? `Aliases: ${cmd.aliases.map((a) => `/${a}`).join(", ")}`
        : undefined
    const usage = cmd.argsHint ? `/${cmd.name} ${cmd.argsHint}` : `/${cmd.name}`
    return {
      id: `cmd:${cmd.name}`,
      category: "commands" as const,
      title: `/${cmd.name}`,
      subtitle: cmd.description,
      keywords: [...(cmd.aliases ?? []), ...(cmd.category ? [cmd.category] : [])],
      badge: cmd.argsHint ? cmd.argsHint : "cmd",
      preview: [
        `Command: ${usage}`,
        cmd.description,
        ...(aliasText ? ["", aliasText] : []),
        ...(cmd.submitImmediately ? ["", "Executes immediately on selection."] : [])
      ].join("\n"),
      payload: cmd
    }
  })
}

export function filesToGlobalSearchItems(
  files: ReadonlyArray<string>
): ReadonlyArray<GlobalSearchItem> {
  return files.map((filePath) => {
    const normalized = filePath.replace(/\\/g, "/")
    const slashIdx = normalized.lastIndexOf("/")
    const baseName = slashIdx === -1 ? normalized : normalized.slice(slashIdx + 1)
    const dirName = slashIdx === -1 ? "." : normalized.slice(0, slashIdx)
    return {
      id: `file:${normalized}`,
      category: "files" as const,
      title: normalized,
      subtitle: dirName,
      keywords: [baseName],
      badge: "file",
      preview: `Workspace file: ${normalized}\nDirectory: ${dirName}`,
      payload: { path: normalized }
    }
  })
}

export function sessionsToGlobalSearchItems(
  sessions: ReadonlyArray<GlobalSearchSessionInput>
): ReadonlyArray<GlobalSearchItem> {
  return sessions.map((session) => {
    const details: Array<string> = []
    if (session.branch) details.push(`branch:${session.branch}`)
    if (session.turnCount !== undefined) details.push(`${session.turnCount} turns`)
    if (session.updatedAt !== undefined) details.push(String(session.updatedAt))
    return {
      id: `session:${session.id}`,
      category: "sessions" as const,
      title: session.title || session.id,
      subtitle: session.summary ?? details.join(" · "),
      keywords: [session.id, ...(session.branch ? [session.branch] : [])],
      badge: session.branch ?? "session",
      preview: [
        `Session: ${session.title || session.id}`,
        `ID: ${session.id}`,
        ...(details.length > 0 ? [`Details: ${details.join(" · ")}`] : []),
        ...(session.summary ? ["", session.summary] : [])
      ].join("\n"),
      payload: session
    }
  })
}

export function skillsToGlobalSearchItems(
  skills: ReadonlyArray<DiscoveredSkillEntry>
): ReadonlyArray<GlobalSearchItem> {
  return skills.map((skill) => {
    const source = skill.source ?? skill.scope
    return {
      id: `skill:${source}:${skill.name}`,
      category: "skills" as const,
      title: `/${skill.name}`,
      subtitle: skill.description || skill.whenToUse || skill.skillPath,
      keywords: [
        skill.name,
        source,
        ...(skill.paths ?? []),
        ...(skill.pluginName ? [skill.pluginName] : [])
      ],
      badge: source,
      preview: [
        `Skill: /${skill.name} [${source}]`,
        skill.description || "(no description)",
        ...(skill.whenToUse ? ["", `When to use: ${skill.whenToUse}`] : []),
        ...(skill.argumentHint ? [`Arguments: ${skill.argumentHint}`] : []),
        ...(skill.paths && skill.paths.length > 0 ? [`Paths: ${skill.paths.join(", ")}`] : []),
        `Path: ${skill.skillPath}`
      ].join("\n"),
      payload: skill
    }
  })
}

export function mcpPromptsToGlobalSearchItems(
  prompts: ReadonlyArray<GlobalSearchMcpPromptInput>
): ReadonlyArray<GlobalSearchItem> {
  return prompts.map((prompt) => {
    const argNames = (prompt.arguments ?? []).map((a) => (a.required ? `<${a.name}>` : `[${a.name}]`))
    return {
      id: `mcp:${prompt.server}:${prompt.name}`,
      category: "mcp" as const,
      title: `${prompt.server}:${prompt.name}`,
      subtitle: prompt.description ?? `MCP prompt on ${prompt.server}`,
      keywords: [prompt.server, prompt.name, ...(prompt.arguments ?? []).map((a) => a.name)],
      badge: prompt.server,
      preview: [
        `MCP Prompt: ${prompt.name}`,
        `Server: ${prompt.server}`,
        ...(prompt.description ? ["", prompt.description] : []),
        ...(argNames.length > 0 ? ["", `Arguments: ${argNames.join(" ")}`] : [])
      ].join("\n"),
      payload: prompt
    }
  })
}

// ---------------------------------------------------------------------------
// Query Parsing & Filtering
// ---------------------------------------------------------------------------

export function parseGlobalSearchQuery(
  rawQuery: string,
  activeTab: GlobalSearchCategory
): { readonly effectiveCategory: GlobalSearchCategory; readonly effectiveQuery: string } {
  if (activeTab !== "all") {
    return { effectiveCategory: activeTab, effectiveQuery: rawQuery.trim() }
  }
  const trimmedStart = rawQuery.trimStart()
  if (trimmedStart.length >= 1) {
    const mapped = QUERY_PREFIX_TO_CATEGORY[trimmedStart[0]!]
    if (mapped) {
      return {
        effectiveCategory: mapped,
        effectiveQuery: trimmedStart.slice(1).trim()
      }
    }
  }
  return { effectiveCategory: "all", effectiveQuery: rawQuery.trim() }
}

export function buildGlobalSearchTabs(
  items: ReadonlyArray<GlobalSearchItem>
): ReadonlyArray<ModalTabSpec<GlobalSearchCategory>> {
  const count = (cat: GlobalSearchItemCategory) =>
    items.filter((item) => item.category === cat).length
  return [
    { id: "all", label: "All", badge: String(items.length) },
    { id: "commands", label: "Commands", badge: String(count("commands")) },
    { id: "files", label: "Files", badge: String(count("files")) },
    { id: "sessions", label: "Sessions", badge: String(count("sessions")) },
    { id: "skills", label: "Skills", badge: String(count("skills")) },
    { id: "mcp", label: "MCP", badge: String(count("mcp")) }
  ]
}

export function searchGlobalItems(
  items: ReadonlyArray<GlobalSearchItem>,
  query: string,
  category: GlobalSearchCategory,
  maxResults: number = 100
): ReadonlyArray<GlobalSearchMatch> {
  const scoped =
    category === "all" ? items : items.filter((item) => item.category === category)
  const trimmed = query.trim()

  if (trimmed.length === 0) {
    return scoped.slice(0, maxResults).map((item, idx) => ({
      item,
      score: scoped.length - idx,
      titleMatchedIndices: []
    }))
  }

  const scored: Array<GlobalSearchMatch> = []
  for (const item of scoped) {
    const titleScore = fuzzyScoreMatch(trimmed, item.title)
    const subtitleScore = item.subtitle ? fuzzyScoreMatch(trimmed, item.subtitle) : undefined
    let bestKeywordScore = 0
    if (item.keywords) {
      for (const kw of item.keywords) {
        const ks = fuzzyScoreMatch(trimmed, kw)
        if (ks.matched && ks.score > bestKeywordScore) {
          bestKeywordScore = ks.score
        }
      }
    }

    const combinedBest = Math.max(
      titleScore.matched ? titleScore.score * 2 : 0,
      subtitleScore?.matched ? Math.round(subtitleScore.score * 1.1) : 0,
      Math.round(bestKeywordScore * 1.4)
    )

    if (combinedBest > 0) {
      scored.push({
        item,
        score: combinedBest,
        titleMatchedIndices: titleScore.matched ? titleScore.matchedIndices : []
      })
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.item.title.length - b.item.title.length ||
      a.item.title.localeCompare(b.item.title)
  )
  return scored.slice(0, maxResults)
}

function computeScrollWindow(
  selectedIndex: number,
  currentOffset: number,
  total: number,
  maxVisible: number
): number {
  if (total <= maxVisible) return 0
  let offset = Math.max(0, Math.min(currentOffset, total - maxVisible))
  if (selectedIndex < offset) offset = selectedIndex
  if (selectedIndex >= offset + maxVisible) offset = selectedIndex - maxVisible + 1
  return Math.max(0, Math.min(offset, total - maxVisible))
}

export function getGlobalSearchModalHints(): ReadonlyArray<ModalActionHint> {
  return [
    { key: "Tab", label: "category" },
    { key: "↑↓", label: "select" },
    { key: "PgUp/PgDn", label: "preview" },
    { key: "Enter", label: "open", emphasized: true },
    { key: "Esc", label: "close" }
  ]
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

export class GlobalSearchModalController {
  private readonly allItems: ReadonlyArray<GlobalSearchItem>
  private readonly maxResults: number
  private readonly options: CreateGlobalSearchModalOptions
  private state: GlobalSearchModalState

  constructor(options: CreateGlobalSearchModalOptions = {}) {
    this.options = options
    this.maxResults = Math.max(10, Math.floor(options.maxResults ?? 120))

    const combined: Array<GlobalSearchItem> = [
      ...(options.items ?? []),
      ...(options.commands ? commandsToGlobalSearchItems(options.commands) : []),
      ...(options.files ? filesToGlobalSearchItems(options.files) : []),
      ...(options.sessions ? sessionsToGlobalSearchItems(options.sessions) : []),
      ...(options.skills ? skillsToGlobalSearchItems(options.skills) : []),
      ...(options.mcpPrompts ? mcpPromptsToGlobalSearchItems(options.mcpPrompts) : [])
    ]
    const seen = new Set<string>()
    const deduped: Array<GlobalSearchItem> = []
    for (const item of combined) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      deduped.push(item)
    }
    this.allItems = deduped

    const activeTabId = options.initialCategory ?? "all"
    const query = options.initialQuery ?? ""
    const maxVisibleRows = Math.max(3, Math.floor(options.maxVisibleRows ?? 10))
    const previewViewportLines = Math.max(3, Math.floor(options.previewViewportLines ?? 8))
    const tabs = buildGlobalSearchTabs(this.allItems)

    this.state = this.recompute({
      activeTabId,
      tabs,
      query,
      effectiveCategory: activeTabId,
      effectiveQuery: query.trim(),
      totalItems: this.allItems.length,
      matches: [],
      selectedIndex: 0,
      listScrollOffset: 0,
      maxVisibleRows,
      previewScrollOffset: 0,
      previewViewportLines,
      previewContent: ""
    })
  }

  private resolvePreview(item: GlobalSearchItem | undefined): string {
    if (!item) return "No matching items."
    if (this.options.loadPreview) {
      const custom = this.options.loadPreview(item)
      if (custom !== undefined) return custom
    }
    return item.preview ?? `${item.title}${item.subtitle ? `\n${item.subtitle}` : ""}`
  }

  private recompute(draft: GlobalSearchModalState): GlobalSearchModalState {
    const { effectiveCategory, effectiveQuery } = parseGlobalSearchQuery(
      draft.query,
      draft.activeTabId
    )
    const matches = searchGlobalItems(
      this.allItems,
      effectiveQuery,
      effectiveCategory,
      this.maxResults
    )
    const selectedIndex =
      matches.length === 0 ? 0 : Math.max(0, Math.min(draft.selectedIndex, matches.length - 1))
    const listScrollOffset = computeScrollWindow(
      selectedIndex,
      draft.listScrollOffset,
      matches.length,
      draft.maxVisibleRows
    )
    const selectedItem = matches[selectedIndex]?.item
    const previewContent = this.resolvePreview(selectedItem)
    const totalPreviewLines = previewContent.split("\n").length
    const maxPreviewScroll = Math.max(0, totalPreviewLines - draft.previewViewportLines)
    const previewScrollOffset = Math.max(0, Math.min(draft.previewScrollOffset, maxPreviewScroll))

    return {
      ...draft,
      effectiveCategory,
      effectiveQuery,
      matches,
      selectedIndex,
      listScrollOffset,
      previewScrollOffset,
      previewContent
    }
  }

  private update(patch: Partial<GlobalSearchModalState>): void {
    this.state = this.recompute({ ...this.state, ...patch })
    this.options.onChange?.()
  }

  getState(): GlobalSearchModalState {
    return this.state
  }

  getSelectedMatch(): GlobalSearchMatch | undefined {
    return this.state.matches[this.state.selectedIndex]
  }

  getTabbedFrame(): TabbedModalFrame<GlobalSearchCategory> {
    return {
      title: "Global Search Palette",
      subtitle: `${this.state.matches.length} of ${this.state.totalItems} items (prefixes: > cmd, @ file, # session, / skill, : mcp)`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: getGlobalSearchModalHints(),
      scrollOffset: this.state.listScrollOffset
    }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<GlobalSearchModalResult> {
    const name = key.name ?? ""

    if (name === "escape") {
      return { handled: true, close: true, result: { action: "close" } }
    }

    if (name === "tab") {
      const dir = key.shift ? -1 : 1
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTabId, dir)
      this.update({ activeTabId: nextTab, selectedIndex: 0, listScrollOffset: 0, previewScrollOffset: 0 })
      return { handled: true, redraw: true }
    }

    if ((key.ctrl || key.meta) && (name === "left" || name === "right")) {
      const dir = name === "left" ? -1 : 1
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTabId, dir)
      this.update({ activeTabId: nextTab, selectedIndex: 0, listScrollOffset: 0, previewScrollOffset: 0 })
      return { handled: true, redraw: true }
    }

    if (name === "up" || (key.ctrl && name === "p")) {
      if (this.state.matches.length > 0) {
        const nextIdx =
          (this.state.selectedIndex - 1 + this.state.matches.length) % this.state.matches.length
        this.update({ selectedIndex: nextIdx, previewScrollOffset: 0 })
      }
      return { handled: true, redraw: true }
    }

    if (name === "down" || (key.ctrl && name === "n")) {
      if (this.state.matches.length > 0) {
        const nextIdx = (this.state.selectedIndex + 1) % this.state.matches.length
        this.update({ selectedIndex: nextIdx, previewScrollOffset: 0 })
      }
      return { handled: true, redraw: true }
    }

    if (name === "pageup") {
      this.update({
        previewScrollOffset: Math.max(0, this.state.previewScrollOffset - this.state.previewViewportLines)
      })
      return { handled: true, redraw: true }
    }

    if (name === "pagedown") {
      this.update({
        previewScrollOffset: this.state.previewScrollOffset + this.state.previewViewportLines
      })
      return { handled: true, redraw: true }
    }

    if (name === "return" || name === "enter") {
      const selected = this.getSelectedMatch()
      if (!selected) {
        return { handled: true, redraw: false }
      }
      this.options.onSelect?.(selected.item)
      return { handled: true, close: true, result: { action: "select", item: selected.item } }
    }

    if (name === "backspace") {
      if (this.state.query.length > 0) {
        this.update({
          query: this.state.query.slice(0, -1),
          selectedIndex: 0,
          listScrollOffset: 0,
          previewScrollOffset: 0
        })
      }
      return { handled: true, redraw: true }
    }

    if (key.ctrl && name === "u") {
      this.update({ query: "", selectedIndex: 0, listScrollOffset: 0, previewScrollOffset: 0 })
      return { handled: true, redraw: true }
    }

    if (key.ctrl && name === "w") {
      const nextQuery = this.state.query.replace(/\S+\s*$/, "")
      this.update({ query: nextQuery, selectedIndex: 0, listScrollOffset: 0, previewScrollOffset: 0 })
      return { handled: true, redraw: true }
    }

    const ch = key.sequence ?? key.raw ?? (name.length === 1 ? name : "")
    if (!key.ctrl && !key.meta && ch.length === 1 && ch >= " " && ch !== "\x7f") {
      this.update({
        query: this.state.query + ch,
        selectedIndex: 0,
        listScrollOffset: 0,
        previewScrollOffset: 0
      })
      return { handled: true, redraw: true }
    }

    return { handled: false }
  }

  onResize(cols: number, rows: number): void {
    const nextRows = Math.max(4, Math.min(16, Math.floor((rows - 12) * 0.55)))
    const nextPreview = Math.max(3, Math.min(12, Math.floor((rows - 12) * 0.35)))
    if (
      cols > 0 &&
      (nextRows !== this.state.maxVisibleRows || nextPreview !== this.state.previewViewportLines)
    ) {
      this.update({ maxVisibleRows: nextRows, previewViewportLines: nextPreview })
    }
  }

  toOverlayDescriptor(): ModalOverlayDescriptor<GlobalSearchModalState, GlobalSearchModalResult> {
    return {
      id: "global-search-modal",
      kind: "global-search",
      title: "Global Search Palette",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => this.options.onClose?.(result),
      onResize: (cols, rows) => this.onResize(cols, rows)
    }
  }
}

export function createGlobalSearchModal(
  options: CreateGlobalSearchModalOptions = {}
): GlobalSearchModalController {
  return new GlobalSearchModalController(options)
}

// ---------------------------------------------------------------------------
// OpenTUI Renderer
// ---------------------------------------------------------------------------

export function renderGlobalSearchModal(
  renderer: CliRenderer,
  state: GlobalSearchModalState,
  theme: PsionicThemeTokens
): BoxRenderable {
  const root = new BoxRenderable(renderer, {
    id: "global-search-modal-root",
    border: true,
    borderStyle: "rounded",
    borderColor: theme.border.promptActive,
    backgroundColor: theme.surface.ground,
    paddingLeft: 1,
    paddingRight: 1,
    paddingTop: 1,
    paddingBottom: 1,
    flexDirection: "column",
    gap: 1
  })

  // Header & Category Tabs
  const tabLine = state.tabs
    .map((tab) => {
      const active = tab.id === state.activeTabId
      const label = tab.badge ? `${tab.label} (${tab.badge})` : tab.label
      return active ? `[${label}]` : ` ${label} `
    })
    .join(" ")

  root.add(
    new TextRenderable(renderer, {
      id: "global-search-title",
      content: t`${bold(fg(theme.text.accent)("Global Search"))} ${fg(theme.text.muted)(tabLine)}`
    })
  )

  // Query Box
  const promptDisplay =
    state.query.length > 0 ? state.query : "Type to fuzzy search (> cmd, @ file, # session, / skill, : mcp)…"
  const promptColor = state.query.length > 0 ? theme.text.primary : theme.text.muted
  root.add(
    new TextRenderable(renderer, {
      id: "global-search-query",
      content: t`${fg(theme.text.accent)(PSIONIC_GLYPHS.pointer)} ${fg(promptColor)(promptDisplay)}`
    })
  )

  // Match list
  const listBox = new BoxRenderable(renderer, {
    id: "global-search-list",
    flexDirection: "column"
  })

  const visible = state.matches.slice(
    state.listScrollOffset,
    state.listScrollOffset + state.maxVisibleRows
  )

  if (visible.length === 0) {
    listBox.add(
      new TextRenderable(renderer, {
        id: "global-search-empty",
        content: t`${fg(theme.text.muted)("No matching commands, files, sessions, skills, or MCP prompts.")}`
      })
    )
  } else {
    visible.forEach((match, idx) => {
      const absIdx = state.listScrollOffset + idx
      const selected = absIdx === state.selectedIndex
      const marker = selected ? PSIONIC_GLYPHS.pointer : " "
      const catBadge = `[${CATEGORY_LABELS[match.item.category]}]`
      const subtitle = match.item.subtitle ? ` — ${match.item.subtitle.slice(0, 56)}` : ""
      const lineText = `${marker} ${catBadge} ${match.item.title}${subtitle}`
      listBox.add(
        new TextRenderable(renderer, {
          id: `global-search-row-${absIdx}`,
          content: selected
            ? t`${bold(fg(theme.text.accent)(lineText))}`
            : t`${fg(theme.text.primary)(lineText)}`
        })
      )
    })
  }
  root.add(listBox)

  // Preview pane
  const previewLines = state.previewContent
    .split("\n")
    .slice(state.previewScrollOffset, state.previewScrollOffset + state.previewViewportLines)
  const previewBox = new BoxRenderable(renderer, {
    id: "global-search-preview",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1,
    flexDirection: "column"
  })
  previewBox.add(
    new TextRenderable(renderer, {
      id: "global-search-preview-body",
      content: t`${fg(theme.text.secondary)(previewLines.join("\n"))}`
    })
  )
  root.add(previewBox)

  // Footer hints
  root.add(
    new TextRenderable(renderer, {
      id: "global-search-hints",
      content: t`${fg(theme.text.muted)(formatModalActionHints(getGlobalSearchModalHints()))}`
    })
  )

  return root
}
