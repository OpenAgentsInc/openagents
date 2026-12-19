/**
 * Layer 7 — Tabbed `/skills` Interactive Skills Browser, Enable/Disable Toggle & Sidecar Preview Modal.
 *
 * Built on `TabbedModalFrame` & `ModalOverlayDescriptor` from `modalPrimitives.ts`.
 * Groups discovered & bundled skills by source (`All | Workspace | Global | Bundled`),
 * supports interactive `[on]`/`[off]` toggling (`Space` / `t`), persistence scope switching
 * (`s` / `u` / `p` / `l` across Local, User, and Project settings), status filtering (`f`:
 * `all | enabled | disabled`), live trigger/name/path search (`/`), CS-06 `agents/openai.yaml`
 * sidecar metadata rendering, scrollable `SKILL.md` preview, and direct invoke.
 */
import fs from "node:fs"
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import {
  discoverSkills,
  getCuratedBundledSkillContent,
  resolveSkillEnabled,
  type DiscoverSkillsOptions,
  type DiscoveredSkillEntry,
  type SkillSidecarMetadata,
  type SkillSource,
  type SkillToolDependency
} from "../../skills/discovery.ts"
import { PSIONIC_GLYPHS } from "../layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalTabSpec,
  type TabbedModalFrame
} from "../modalPrimitives.ts"
import type { PsionicThemeTokens } from "../theme.ts"

export type SkillsModalTabId = "all" | "workspace" | "global" | "bundled"

export type SkillSourceCategory = "workspace" | "global" | "bundled"

export type SkillPersistScope = "local" | "user" | "project"

export type SkillStatusFilter = "all" | "enabled" | "disabled"

const PERSIST_SCOPE_ORDER: ReadonlyArray<SkillPersistScope> = ["local", "user", "project"]

const STATUS_FILTER_ORDER: ReadonlyArray<SkillStatusFilter> = ["all", "enabled", "disabled"]

export interface SkillModalItem {
  readonly name: string
  readonly description: string
  readonly skillPath: string
  readonly realPath?: string | undefined
  readonly source: SkillSourceCategory
  readonly sourceTier?: SkillSource | undefined
  readonly pluginId?: string | undefined
  readonly enabled?: boolean | undefined
  readonly disableModelInvocation?: boolean | undefined
  readonly sidecar?: SkillSidecarMetadata | undefined
  readonly displayName?: string | undefined
  readonly shortDescription?: string | undefined
  readonly defaultPrompt?: string | undefined
  readonly brandColor?: string | undefined
  readonly allowImplicitInvocation?: boolean | undefined
  readonly mcpDependencies?: ReadonlyArray<SkillToolDependency> | undefined
  readonly whenToUse?: string | undefined
  readonly paths?: ReadonlyArray<string> | undefined
  readonly argumentHint?: string | undefined
  readonly contextMode?: "inline" | "fork" | undefined
  readonly allowedTools?: ReadonlyArray<string> | undefined
  readonly content?: string | undefined
}

export interface ToggleSkillCallbackResult {
  readonly ok?: boolean | undefined
  readonly notice?: string | undefined
  readonly filePath?: string | undefined
  readonly skills?: ReadonlyArray<SkillModalItem> | undefined
}

export type SkillsModalResult =
  | { readonly action: "close" }
  | { readonly action: "invoke"; readonly skill: SkillModalItem; readonly args: string }

export interface SkillsModalState {
  readonly activeTabId: SkillsModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<SkillsModalTabId>>
  readonly skills: ReadonlyArray<SkillModalItem>
  readonly statusFilter: SkillStatusFilter
  readonly persistScope: SkillPersistScope
  readonly filterQuery: string
  readonly filterMode: boolean
  readonly argsInputMode: boolean
  readonly invokeArgs: string
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly previewScrollOffset: number
  readonly maxVisibleRows: number
  readonly previewViewportLines: number
  readonly previewContent: string
  readonly notice?: string | undefined
}

export interface CreateSkillsModalOptions {
  readonly skills?: ReadonlyArray<SkillModalItem> | undefined
  readonly discoveredSkills?: ReadonlyArray<DiscoveredSkillEntry> | undefined
  readonly bundledSkills?: ReadonlyArray<SkillModalItem> | undefined
  readonly initialTab?: SkillsModalTabId | undefined
  readonly initialFilter?: string | undefined
  readonly initialStatusFilter?: SkillStatusFilter | undefined
  readonly initialPersistScope?: SkillPersistScope | undefined
  readonly maxVisibleRows?: number | undefined
  readonly previewViewportLines?: number | undefined
  readonly loadSkillContent?: ((skill: SkillModalItem) => string | undefined) | undefined
  readonly onToggleSkill?:
    | ((
        skill: SkillModalItem,
        enabled: boolean,
        scope: SkillPersistScope
      ) =>
        | void
        | string
        | ToggleSkillCallbackResult
        | Promise<void | string | ToggleSkillCallbackResult>)
    | undefined
  readonly onChange?: (() => void) | undefined
  readonly onInvoke?: ((skill: SkillModalItem, args: string) => void) | undefined
  readonly onClose?: ((result: SkillsModalResult | undefined) => void) | undefined
}

export { resolveSkillEnabled }

/**
 * Discover all workspace, admin, global, plugin, and bundled skills including
 * disabled entries (`includeDisabled: true`) for interactive `/skills` modal display.
 */
export function discoverSkillsForModal(
  cwd: string,
  options: DiscoverSkillsOptions = {}
): ReadonlyArray<DiscoveredSkillEntry> {
  return discoverSkills(cwd, {
    includeBundled: true,
    includeDisabled: true,
    ...options
  })
}

export function formatPersistScopeTarget(scope: SkillPersistScope): string {
  switch (scope) {
    case "user":
      return "User (~/.openagents/psionic-code/settings.json)"
    case "project":
      return "Project (.openagents/settings.json)"
    case "local":
      return "Local (.openagents/settings.local.json)"
  }
}

export function formatPersistScopeShortBadge(scope: SkillPersistScope): string {
  switch (scope) {
    case "user":
      return "user (~/.openagents/psionic-code/settings.json)"
    case "project":
      return "project (.openagents/settings.json)"
    case "local":
      return "local (.openagents/settings.local.json)"
  }
}

function normalizeModalItem(item: SkillModalItem): SkillModalItem {
  const iface = item.sidecar?.interface
  const policy = item.sidecar?.policy
  const tools = item.sidecar?.dependencies?.tools
  const displayName = iface?.displayName ?? item.displayName
  const shortDescription = iface?.shortDescription ?? item.shortDescription
  const defaultPrompt = iface?.defaultPrompt ?? item.defaultPrompt
  const brandColor = iface?.brandColor ?? item.brandColor
  const allowImplicitInvocation =
    policy?.allowImplicitInvocation ?? item.allowImplicitInvocation
  const mcpDependencies = tools ?? item.mcpDependencies

  return {
    ...item,
    enabled: item.enabled !== false,
    ...(displayName !== undefined ? { displayName } : {}),
    ...(shortDescription !== undefined ? { shortDescription } : {}),
    ...(defaultPrompt !== undefined ? { defaultPrompt } : {}),
    ...(brandColor !== undefined ? { brandColor } : {}),
    ...(allowImplicitInvocation !== undefined ? { allowImplicitInvocation } : {}),
    ...(mcpDependencies !== undefined ? { mcpDependencies } : {})
  }
}

export function discoveredSkillToModalItem(entry: DiscoveredSkillEntry): SkillModalItem {
  const isBundled =
    entry.source === "bundled" ||
    entry.sourceDir === "<bundled>" ||
    entry.skillPath.startsWith("<bundled>:") ||
    entry.skillPath.startsWith("bundled://")
  const source: SkillSourceCategory = isBundled
    ? "bundled"
    : entry.source === "workspace" || (entry.source === undefined && entry.scope === "workspace")
      ? "workspace"
      : "global"
  const sourceTier: SkillSource = entry.source ?? source

  return normalizeModalItem({
    name: entry.name,
    description: entry.description,
    skillPath: entry.skillPath,
    ...(entry.realPath !== undefined ? { realPath: entry.realPath } : {}),
    source,
    sourceTier,
    ...(entry.pluginId !== undefined ? { pluginId: entry.pluginId } : {}),
    enabled: entry.enabled !== false,
    ...(entry.disableModelInvocation !== undefined
      ? { disableModelInvocation: entry.disableModelInvocation }
      : {}),
    ...(entry.sidecar !== undefined ? { sidecar: entry.sidecar } : {}),
    ...(entry.whenToUse ? { whenToUse: entry.whenToUse } : {}),
    ...(entry.paths ? { paths: entry.paths } : {}),
    ...(entry.argumentHint ? { argumentHint: entry.argumentHint } : {}),
    ...(entry.context ? { contextMode: entry.context } : {}),
    ...(entry.allowedTools ? { allowedTools: entry.allowedTools } : {})
  })
}

export function formatSkillSidecarMetadataLines(
  skill: SkillModalItem
): ReadonlyArray<string> {
  const iface = skill.sidecar?.interface
  const policy = skill.sidecar?.policy
  const tools = skill.sidecar?.dependencies?.tools ?? skill.mcpDependencies
  const displayName = iface?.displayName ?? skill.displayName
  const shortDescription = iface?.shortDescription ?? skill.shortDescription
  const brandColor = iface?.brandColor ?? skill.brandColor
  const defaultPrompt = iface?.defaultPrompt ?? skill.defaultPrompt
  const allowImplicit = policy?.allowImplicitInvocation ?? skill.allowImplicitInvocation
  const isManualOnly = allowImplicit === false || skill.disableModelInvocation === true
  const products = policy?.products

  const lines: Array<string> = []
  if (displayName) {
    lines.push(`Display Name: ${displayName}${brandColor ? ` (${brandColor})` : ""}`)
  } else if (brandColor) {
    lines.push(`Brand Color: ${brandColor}`)
  }
  if (shortDescription) {
    lines.push(`Short Description: ${shortDescription}`)
  }
  if (defaultPrompt) {
    lines.push(`Default Prompt: ${defaultPrompt}`)
  }

  const policyParts: Array<string> = []
  if (isManualOnly) {
    policyParts.push("manual-only")
  } else if (allowImplicit === true) {
    policyParts.push("implicit invocation allowed")
  }
  if (products && products.length > 0) {
    policyParts.push(`products: ${products.join(", ")}`)
  }
  if (policyParts.length > 0) {
    lines.push(`Policy: ${policyParts.join(" · ")}`)
  }

  if (tools && tools.length > 0) {
    lines.push(`MCP Dependencies (${tools.length}):`)
    for (const dep of tools) {
      const details: Array<string> = []
      if (dep.transport) details.push(dep.transport)
      if (dep.url) details.push(dep.url)
      if (dep.command) details.push(dep.command)
      const detailBadge = details.length > 0 ? ` [${details.join(" · ")}]` : ""
      const descSuffix = dep.description ? ` — ${dep.description}` : ""
      lines.push(`  • ${dep.value}${detailBadge}${descSuffix}`)
    }
  }

  return lines
}

function loadRawSkillBodyForPreview(
  skill: SkillModalItem,
  customLoader?: ((skill: SkillModalItem) => string | undefined) | undefined
): string {
  if (skill.content && skill.content.trim().length > 0) {
    return skill.content
  }
  if (customLoader) {
    const loaded = customLoader(skill)
    if (loaded !== undefined) return loaded
  }
  const bundledContent = getCuratedBundledSkillContent(skill.skillPath)
  if (bundledContent !== undefined && bundledContent.trim().length > 0) {
    return bundledContent
  }
  if (skill.skillPath && !skill.skillPath.startsWith("<") && fs.existsSync(skill.skillPath)) {
    try {
      return fs.readFileSync(skill.skillPath, "utf8")
    } catch {
      return `(Unable to read ${skill.skillPath})`
    }
  }
  const lines = [
    `# /${skill.name}`,
    "",
    skill.description || "(no description)",
    ...(skill.whenToUse ? ["", `When to use: ${skill.whenToUse}`] : []),
    ...(skill.paths && skill.paths.length > 0 ? ["", `Paths: ${skill.paths.join(", ")}`] : [])
  ]
  return lines.join("\n")
}

export function loadSkillPreviewContent(
  skill: SkillModalItem | undefined,
  customLoader?: ((skill: SkillModalItem) => string | undefined) | undefined
): string {
  if (!skill) return "No skill selected."
  const body = loadRawSkillBodyForPreview(skill, customLoader)
  const metadataLines = formatSkillSidecarMetadataLines(skill)
  if (metadataLines.length === 0) {
    return body
  }
  return [...metadataLines, "────────────────────────────────────────", body].join("\n")
}

export function buildSkillsModalTabs(
  skills: ReadonlyArray<SkillModalItem>
): ReadonlyArray<ModalTabSpec<SkillsModalTabId>> {
  const count = (src: SkillSourceCategory) => skills.filter((s) => s.source === src).length
  return [
    { id: "all", label: "All", badge: String(skills.length) },
    { id: "workspace", label: "Workspace", badge: String(count("workspace")) },
    { id: "global", label: "Global", badge: String(count("global")) },
    { id: "bundled", label: "Bundled", badge: String(count("bundled")) }
  ]
}

export function filterSkillsForView(state: SkillsModalState): ReadonlyArray<SkillModalItem> {
  const tabScoped =
    state.activeTabId === "all"
      ? state.skills
      : state.skills.filter((s) => s.source === state.activeTabId)

  const statusScoped =
    state.statusFilter === "all"
      ? tabScoped
      : state.statusFilter === "enabled"
        ? tabScoped.filter((s) => s.enabled !== false)
        : tabScoped.filter((s) => s.enabled === false)

  const q = state.filterQuery.trim().toLowerCase()
  if (q.length === 0) return statusScoped

  return statusScoped.filter((s) => {
    const displayName = (s.sidecar?.interface?.displayName ?? s.displayName ?? "").toLowerCase()
    const shortDesc = (
      s.sidecar?.interface?.shortDescription ??
      s.shortDescription ??
      ""
    ).toLowerCase()
    const sourceBadge = (s.sourceTier ?? s.source).toLowerCase()
    return (
      s.name.toLowerCase().includes(q) ||
      displayName.includes(q) ||
      shortDesc.includes(q) ||
      s.description.toLowerCase().includes(q) ||
      sourceBadge.includes(q) ||
      (s.whenToUse?.toLowerCase().includes(q) ?? false) ||
      (s.paths?.some((p) => p.toLowerCase().includes(q)) ?? false)
    )
  })
}

export function getSkillsModalHints(state: SkillsModalState): ReadonlyArray<ModalActionHint> {
  if (state.filterMode) {
    return [
      { key: "Enter", label: "apply trigger filter", emphasized: true },
      { key: "Esc", label: "clear" }
    ]
  }
  if (state.argsInputMode) {
    return [
      { key: "Enter", label: "invoke skill", emphasized: true },
      { key: "Esc", label: "cancel" }
    ]
  }
  return [
    { key: "Tab/←→", label: "source" },
    { key: "↑↓", label: "select" },
    { key: "Space/t", label: "toggle on/off", emphasized: true },
    { key: "s/u/p", label: `scope:${state.persistScope}` },
    { key: "f", label: `status:${state.statusFilter}` },
    { key: "/", label: "search" },
    { key: "PgUp/PgDn", label: "scroll preview" },
    { key: "a", label: "args" },
    { key: "Enter", label: "invoke", emphasized: true },
    { key: "Esc", label: "close" }
  ]
}

function computeSkillIdentityKey(item: SkillModalItem): string {
  return `${item.source}:${item.name}:${item.skillPath}`
}

function clampScrollOffset(selectedIndex: number, scrollOffset: number, maxVisibleRows: number): number {
  if (selectedIndex < scrollOffset) {
    return selectedIndex
  }
  if (selectedIndex >= scrollOffset + maxVisibleRows) {
    return selectedIndex - maxVisibleRows + 1
  }
  return Math.max(0, scrollOffset)
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { readonly then?: unknown }).then === "function"
  )
}

export class SkillsModalController {
  private state: SkillsModalState
  private readonly callbacks: CreateSkillsModalOptions

  constructor(options: CreateSkillsModalOptions = {}) {
    this.callbacks = options
    const combined: Array<SkillModalItem> = [
      ...(options.skills ?? []).map(normalizeModalItem),
      ...(options.discoveredSkills ?? []).map(discoveredSkillToModalItem),
      ...(options.bundledSkills ?? []).map(normalizeModalItem)
    ]
    const seen = new Set<string>()
    const deduped: Array<SkillModalItem> = []
    for (const item of combined) {
      const key = computeSkillIdentityKey(item)
      if (seen.has(key)) continue
      seen.add(key)
      deduped.push(item)
    }

    const baseState: SkillsModalState = {
      activeTabId: options.initialTab ?? "all",
      tabs: buildSkillsModalTabs(deduped),
      skills: deduped,
      statusFilter: options.initialStatusFilter ?? "all",
      persistScope: options.initialPersistScope ?? "local",
      filterQuery: options.initialFilter ?? "",
      filterMode: false,
      argsInputMode: false,
      invokeArgs: "",
      selectedIndex: 0,
      scrollOffset: 0,
      previewScrollOffset: 0,
      maxVisibleRows: Math.max(4, options.maxVisibleRows ?? 9),
      previewViewportLines: Math.max(4, options.previewViewportLines ?? 10),
      previewContent: ""
    }
    const visible = filterSkillsForView(baseState)
    this.state = {
      ...baseState,
      previewContent: loadSkillPreviewContent(visible[0], options.loadSkillContent)
    }
  }

  getState(): SkillsModalState {
    return this.state
  }

  setNotice(notice: string | undefined): void {
    this.state = { ...this.state, notice }
    this.callbacks.onChange?.()
  }

  setSkills(nextSkills: ReadonlyArray<SkillModalItem>, notice?: string | undefined): void {
    const normalized = nextSkills.map(normalizeModalItem)
    this.state = {
      ...this.state,
      skills: normalized,
      tabs: buildSkillsModalTabs(normalized),
      ...(notice !== undefined ? { notice } : {})
    }
    this.syncPreview(true)
    this.callbacks.onChange?.()
  }

  getFrame(): TabbedModalFrame<SkillsModalTabId> {
    const visible = filterSkillsForView(this.state)
    const enabledCount = this.state.skills.filter((s) => s.enabled !== false).length
    return {
      title: "Skills",
      subtitle: `${visible.length} matching · ${enabledCount}/${this.state.skills.length} enabled · status:${this.state.statusFilter} · save:${formatPersistScopeShortBadge(this.state.persistScope)}`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: getSkillsModalHints(this.state),
      scrollOffset: this.state.scrollOffset
    }
  }

  private syncPreview(preservePreviewScroll = false): void {
    const visible = filterSkillsForView(this.state)
    const idx =
      visible.length > 0 ? Math.max(0, Math.min(this.state.selectedIndex, visible.length - 1)) : 0
    const nextScroll =
      visible.length > 0
        ? clampScrollOffset(idx, this.state.scrollOffset, this.state.maxVisibleRows)
        : 0
    const selected = visible[idx]
    this.state = {
      ...this.state,
      selectedIndex: idx,
      scrollOffset: nextScroll,
      previewScrollOffset: preservePreviewScroll ? this.state.previewScrollOffset : 0,
      previewContent: loadSkillPreviewContent(selected, this.callbacks.loadSkillContent)
    }
  }

  private applyToggleCallbackOutcome(outcome: void | string | ToggleSkillCallbackResult): void {
    if (outcome === undefined) return
    if (typeof outcome === "string") {
      this.state = { ...this.state, notice: outcome }
      return
    }
    if (outcome.skills !== undefined) {
      const normalized = outcome.skills.map(normalizeModalItem)
      this.state = {
        ...this.state,
        skills: normalized,
        tabs: buildSkillsModalTabs(normalized),
        ...(outcome.notice !== undefined ? { notice: outcome.notice } : {})
      }
      this.syncPreview(true)
      return
    }
    if (outcome.notice !== undefined) {
      this.state = { ...this.state, notice: outcome.notice }
    }
  }

  private setPersistScope(nextScope: SkillPersistScope): ModalKeyResult<SkillsModalResult> {
    this.state = {
      ...this.state,
      persistScope: nextScope,
      notice: `Toggle persistence target: ${formatPersistScopeTarget(nextScope)}`
    }
    this.callbacks.onChange?.()
    return { handled: true, redraw: true }
  }

  private toggleSelectedSkill(selected: SkillModalItem): ModalKeyResult<SkillsModalResult> {
    const nextEnabled = selected.enabled === false
    const targetKey = computeSkillIdentityKey(selected)
    const updatedItem: SkillModalItem = { ...selected, enabled: nextEnabled }
    const updatedSkills = this.state.skills.map((item) =>
      computeSkillIdentityKey(item) === targetKey ? updatedItem : item
    )
    const defaultNotice = `/${updatedItem.name} ${nextEnabled ? "enabled [on]" : "disabled [off]"} → ${formatPersistScopeTarget(this.state.persistScope)}`

    this.state = {
      ...this.state,
      skills: updatedSkills,
      tabs: buildSkillsModalTabs(updatedSkills),
      notice: defaultNotice
    }
    this.syncPreview(true)

    if (this.callbacks.onToggleSkill) {
      try {
        const res = this.callbacks.onToggleSkill(
          updatedItem,
          nextEnabled,
          this.state.persistScope
        )
        if (isPromiseLike<void | string | ToggleSkillCallbackResult>(res)) {
          void res.then(
            (resolved) => {
              this.applyToggleCallbackOutcome(resolved)
              this.callbacks.onChange?.()
            },
            (err: unknown) => {
              const detail = err instanceof Error ? err.message : String(err)
              this.state = {
                ...this.state,
                notice: `Failed to persist rule for /${updatedItem.name}: ${detail}`
              }
              this.callbacks.onChange?.()
            }
          )
        } else {
          this.applyToggleCallbackOutcome(res)
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        this.state = {
          ...this.state,
          notice: `Failed to persist rule for /${updatedItem.name}: ${detail}`
        }
      }
    }

    this.callbacks.onChange?.()
    return { handled: true, redraw: true }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<SkillsModalResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    if (key.ctrl && name === "c") {
      return { handled: true, close: true, result: { action: "close" } }
    }

    if (this.state.filterMode) {
      if (name === "escape") {
        this.state = { ...this.state, filterMode: false, filterQuery: "", selectedIndex: 0 }
        this.syncPreview()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        this.state = { ...this.state, filterMode: false }
        return { handled: true, redraw: true }
      }
      if (name === "backspace") {
        this.state = {
          ...this.state,
          filterQuery: this.state.filterQuery.slice(0, -1),
          selectedIndex: 0
        }
        this.syncPreview()
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.state = {
          ...this.state,
          filterQuery: this.state.filterQuery + seq,
          selectedIndex: 0
        }
        this.syncPreview()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (this.state.argsInputMode) {
      if (name === "escape") {
        this.state = { ...this.state, argsInputMode: false, invokeArgs: "" }
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        const visible = filterSkillsForView(this.state)
        const selected = visible[this.state.selectedIndex]
        if (!selected) {
          this.state = { ...this.state, argsInputMode: false }
          return { handled: true, redraw: true }
        }
        if (selected.enabled === false) {
          this.state = {
            ...this.state,
            argsInputMode: false,
            invokeArgs: "",
            notice: `Skill '/${selected.name}' is [off] — press Space to enable first.`
          }
          return { handled: true, redraw: true }
        }
        const args = this.state.invokeArgs.trim()
        this.callbacks.onInvoke?.(selected, args)
        return { handled: true, close: true, result: { action: "invoke", skill: selected, args } }
      }
      if (name === "backspace") {
        this.state = { ...this.state, invokeArgs: this.state.invokeArgs.slice(0, -1) }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.state = { ...this.state, invokeArgs: this.state.invokeArgs + seq }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (name === "escape") {
      if (this.state.filterQuery.length > 0) {
        this.state = { ...this.state, filterQuery: "", selectedIndex: 0 }
        this.syncPreview()
        return { handled: true, redraw: true }
      }
      return { handled: true, close: true, result: { action: "close" } }
    }

    if (name === "tab" || name === "left" || name === "right") {
      const dir: 1 | -1 = name === "left" || (name === "tab" && key.shift) ? -1 : 1
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTabId, dir)
      this.state = { ...this.state, activeTabId: nextTab, selectedIndex: 0, scrollOffset: 0 }
      this.syncPreview()
      return { handled: true, redraw: true }
    }

    const isPlainChar = (ch: string): boolean =>
      !key.ctrl && !key.meta && (seq === ch || (seq === "" && name === ch))

    if (isPlainChar("/")) {
      this.state = { ...this.state, filterMode: true }
      return { handled: true, redraw: true }
    }

    // Status filter cycling (`all -> enabled -> disabled -> all`)
    if (isPlainChar("f")) {
      const curIdx = STATUS_FILTER_ORDER.indexOf(this.state.statusFilter)
      const nextStatus = STATUS_FILTER_ORDER[(curIdx + 1) % STATUS_FILTER_ORDER.length]!
      this.state = {
        ...this.state,
        statusFilter: nextStatus,
        selectedIndex: 0,
        scrollOffset: 0,
        notice: `Status filter: ${nextStatus}`
      }
      this.syncPreview()
      this.callbacks.onChange?.()
      return { handled: true, redraw: true }
    }

    // Persistence scope switching (`s` cycles, `u` -> user, `p` -> project, `l` -> local)
    if (isPlainChar("s")) {
      const curIdx = PERSIST_SCOPE_ORDER.indexOf(this.state.persistScope)
      const nextScope = PERSIST_SCOPE_ORDER[(curIdx + 1) % PERSIST_SCOPE_ORDER.length]!
      return this.setPersistScope(nextScope)
    }
    if (isPlainChar("u")) {
      return this.setPersistScope("user")
    }
    if (isPlainChar("p")) {
      return this.setPersistScope("project")
    }
    if (isPlainChar("l")) {
      return this.setPersistScope("local")
    }

    const visible = filterSkillsForView(this.state)
    if (name === "up" || isPlainChar("k")) {
      if (visible.length > 0) {
        const nextIdx = (this.state.selectedIndex - 1 + visible.length) % visible.length
        this.state = { ...this.state, selectedIndex: nextIdx }
        this.syncPreview()
      }
      return { handled: true, redraw: true }
    }
    if (name === "down" || isPlainChar("j")) {
      if (visible.length > 0) {
        const nextIdx = (this.state.selectedIndex + 1) % visible.length
        this.state = { ...this.state, selectedIndex: nextIdx }
        this.syncPreview()
      }
      return { handled: true, redraw: true }
    }

    const previewLines = this.state.previewContent.split("\n")
    const maxPreviewScroll = Math.max(0, previewLines.length - this.state.previewViewportLines)
    if (name === "pageup" && maxPreviewScroll > 0) {
      this.state = {
        ...this.state,
        previewScrollOffset: Math.max(
          0,
          this.state.previewScrollOffset -
            Math.max(1, Math.floor(this.state.previewViewportLines / 2))
        )
      }
      return { handled: true, redraw: true }
    }
    if (name === "pagedown" && maxPreviewScroll > 0) {
      this.state = {
        ...this.state,
        previewScrollOffset: Math.min(
          maxPreviewScroll,
          this.state.previewScrollOffset +
            Math.max(1, Math.floor(this.state.previewViewportLines / 2))
        )
      }
      return { handled: true, redraw: true }
    }

    const selected = visible[this.state.selectedIndex]
    const isToggleKey =
      !key.ctrl && !key.meta && (name === "space" || seq === " " || name === " " || isPlainChar("t"))
    if (isToggleKey) {
      if (!selected) {
        return { handled: true, redraw: false }
      }
      return this.toggleSelectedSkill(selected)
    }

    if (selected && isPlainChar("a")) {
      if (selected.enabled === false) {
        this.state = {
          ...this.state,
          notice: `Skill '/${selected.name}' is [off] — press Space to enable first.`
        }
        return { handled: true, redraw: true }
      }
      this.state = { ...this.state, argsInputMode: true, invokeArgs: "" }
      return { handled: true, redraw: true }
    }

    if (selected && (name === "return" || name === "kpenter")) {
      if (selected.enabled === false) {
        this.state = {
          ...this.state,
          notice: `Skill '/${selected.name}' is [off] — press Space to enable first.`
        }
        return { handled: true, redraw: true }
      }
      this.callbacks.onInvoke?.(selected, "")
      return { handled: true, close: true, result: { action: "invoke", skill: selected, args: "" } }
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "skills-modal"
  ): ModalOverlayDescriptor<SkillsModalState, SkillsModalResult> {
    return {
      id,
      kind: "skills-modal",
      title: "Skills",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => this.callbacks.onClose?.(result)
    }
  }
}

export function createSkillsModalDescriptor(
  options: CreateSkillsModalOptions & { readonly id?: string | undefined } = {}
): {
  readonly controller: SkillsModalController
  readonly descriptor: ModalOverlayDescriptor<SkillsModalState, SkillsModalResult>
} {
  const controller = new SkillsModalController(options)
  return {
    controller,
    descriptor: controller.toModalDescriptor(options.id)
  }
}

export function renderSkillsModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: SkillsModalState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.border.promptActive
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  const visible = filterSkillsForView(state)
  const enabledCount = state.skills.filter((s) => s.enabled !== false).length

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)("Skills"))}  ${fg(theme.text.muted)(`${visible.length} shown · ${enabledCount}/${state.skills.length} enabled · Filter [f]: ${state.statusFilter} · Save [s/u/p]: ${formatPersistScopeTarget(state.persistScope)}`)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  const tabBar = state.tabs
    .map((tab) => {
      const label = tab.badge ? `${tab.label} (${tab.badge})` : tab.label
      return tab.id === state.activeTabId ? `[${label}]` : ` ${label} `
    })
    .join("  ")
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(tabBar))}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  if (state.filterMode || state.filterQuery.length > 0) {
    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Trigger filter: ")}${fg(theme.text.primary)(state.filterQuery)}${state.filterMode ? fg(theme.text.accent)("▌") : ""}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  const listBox = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1
  })

  if (visible.length === 0) {
    listBox.add(
      new TextRenderable(renderer, {
        content: "No skills match the active source tab / status / search filter.",
        fg: theme.text.muted,
        width: "100%",
        height: 1
      })
    )
  } else {
    const slice = visible.slice(state.scrollOffset, state.scrollOffset + state.maxVisibleRows)
    for (let i = 0; i < slice.length; i += 1) {
      const skill = slice[i]!
      const selected = state.scrollOffset + i === state.selectedIndex
      const isEnabled = skill.enabled !== false
      const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const statusBadge = isEnabled ? "[on]" : "[off]"
      const statusColor = isEnabled ? theme.feedback.success : theme.feedback.warning
      const rawTier = skill.sourceTier ?? skill.source
      const sourceBadge =
        rawTier === "plugin" && skill.pluginId ? `plugin:${skill.pluginId}` : rawTier
      const displayName = skill.sidecar?.interface?.displayName ?? skill.displayName
      const titleSuffix =
        displayName && displayName.toLowerCase() !== skill.name.toLowerCase()
          ? ` (${displayName})`
          : ""
      const summary =
        skill.sidecar?.interface?.shortDescription ??
        skill.shortDescription ??
        skill.description
      const hint = skill.argumentHint ? ` ${skill.argumentHint}` : ""

      listBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${fg(statusColor)(statusBadge)} ${bold(fg(selected ? theme.text.primary : isEnabled ? theme.text.secondary : theme.text.muted)(`/${skill.name}${titleSuffix}`))} ${fg(theme.text.muted)(`[${sourceBadge}]${hint}`)}${fg(theme.text.subtle)(" — ")}${fg(isEnabled ? theme.text.secondary : theme.text.muted)(summary)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  }
  container.add(listBox)

  // SKILL.md & CS-06 Sidecar preview pane
  const previewBox = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1
  })
  const selectedSkill = visible[state.selectedIndex]
  const previewStatus = selectedSkill
    ? selectedSkill.enabled === false
      ? " [off]"
      : " [on]"
    : ""
  previewBox.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(`SKILL.md Preview${previewStatus}`))}  ${fg(theme.text.muted)(selectedSkill?.skillPath ?? "")}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
  const lines = state.previewContent.split("\n")
  const windowLines = lines.slice(
    state.previewScrollOffset,
    state.previewScrollOffset + state.previewViewportLines
  )
  for (const line of windowLines) {
    previewBox.add(
      new TextRenderable(renderer, {
        content: line.length > 0 ? line : " ",
        fg: theme.text.secondary,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }
  container.add(previewBox)

  if (state.argsInputMode && selectedSkill) {
    container.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.accent)(`Invoke /${selectedSkill.name} `)}${fg(theme.text.primary)(state.invokeArgs)}${fg(theme.text.accent)("▌")}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  } else if (state.notice && state.notice.trim().length > 0) {
    container.add(
      new TextRenderable(renderer, {
        content: state.notice,
        fg: theme.feedback.info,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(getSkillsModalHints(state)),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
