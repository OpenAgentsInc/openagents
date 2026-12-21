/**
 * Stage 1 (`PLG-01`, `#14928`) — Interactive `@opentui/core` `/plugins` Extension Control Center.
 *
 * Strictly obeys Darklit v2 & USD-Only v1 UI Chrome (`SPEC.md` §1.4 & §2.2):
 *   - `#000000` pure black ground (`theme.surface.ground`)
 *   - Zero ALL-CAPS badges or headings; zero square `■` bullets (`PSIONIC_GLYPHS.pointer` / `●` / `○`)
 *   - Concise labels (`<= 3` words for actions, `<= 4` words for headings/tabs)
 *   - USD-only pricing display (`formatUsdMicrosExact` -> `$0.00` / `$0.004`; zero crypto/unit strings)
 *   - Displays `trustTier`, `startupEstimatedTokens` badges, `.psionic-pending-hook-trust-<sha256>`
 *     quarantine items, and live approve / enable / disable / remove controls.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import {
  buildUninstalledDefaultCatalogEntries,
  installDefaultFirstPartyPlugin,
  resolveDefaultFirstPartyPluginDir
} from "../plugins/defaultCatalog.ts"
import { formatUsdMicrosExact, type QuarantineItem } from "../plugins/manifest.ts"
import {
  approvePluginCapability,
  reconcilePlugins,
  uninstallPlugin,
  type ReconcilePluginsOptions,
  type ReconciledPluginCatalog,
  type ReconciledPluginEntry
} from "../plugins/reconciler.ts"
import {
  disableAllPlugins,
  resetDefaultPluginEnablement,
  setHostPluginEnablement
} from "../plugins/trustStore.ts"
import { PSIONIC_GLYPHS } from "./layout.ts"
import {
  cycleModalTab,
  formatModalActionHints,
  type ModalActionHint,
  type ModalKeyInput,
  type ModalKeyResult,
  type ModalOverlayDescriptor,
  type ModalTabSpec
} from "./modalPrimitives.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export type PluginsControlCenterView = "plugins" | "plugin-detail"
export type PluginsDetailTabId = "overview" | "capabilities" | "quarantine"

export type PluginsControlCenterResult = {
  readonly action: "close"
  readonly mutated: boolean
}

export interface PluginsControlCenterState {
  readonly view: PluginsControlCenterView
  readonly entries: ReadonlyArray<ReconciledPluginEntry>
  readonly defaultCatalogEntries: ReadonlyArray<ReconciledPluginEntry>
  readonly showDefaultCatalog: boolean
  readonly filteredEntries: ReadonlyArray<ReconciledPluginEntry>
  readonly searchQuery: string
  readonly searchMode: boolean
  readonly selectedPluginIndex: number
  readonly listScrollOffset: number
  readonly activePluginId?: string | undefined
  readonly detailTab: PluginsDetailTabId
  readonly detailTabs: ReadonlyArray<ModalTabSpec<PluginsDetailTabId>>
  readonly selectedItemIndex: number
  readonly itemScrollOffset: number
  readonly maxVisibleRows: number
  readonly mutated: boolean
  readonly notice?: string | undefined
  readonly error?: string | undefined
}

export interface CreatePluginsControlCenterOptions extends ReconcilePluginsOptions {
  readonly initialPluginId?: string | undefined
  readonly includeDefaultCatalog?: boolean | undefined
  readonly maxVisibleRows?: number | undefined
  readonly loadCatalog?: (() => ReconciledPluginCatalog) | undefined
  readonly onToggleEnabled?: ((pluginId: string, enabled: boolean) => void) | undefined
  readonly onDisableAll?: (() => void) | undefined
  readonly onResetDefaults?: (() => void) | undefined
  readonly onApproveCapability?: ((capabilityKey: string) => void) | undefined
  readonly onRemovePlugin?: ((pluginId: string) => void) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onClose?: ((result: PluginsControlCenterResult) => void) | undefined
}

const LIST_VIEW_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "↑↓/jk", label: "move" },
  { key: "Enter", label: "inspect", emphasized: true },
  { key: "/", label: "filter" },
  { key: "e", label: "toggle" },
  { key: "x", label: "disable all" },
  { key: "D", label: "defaults" },
  { key: "c", label: "catalog" },
  { key: "a", label: "approve" },
  { key: "r", label: "refresh" },
  { key: "Esc", label: "close" }
]

const DETAIL_VIEW_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "Tab", label: "switch tab" },
  { key: "↑↓/jk", label: "move" },
  { key: "e", label: "toggle" },
  { key: "a", label: "approve item", emphasized: true },
  { key: "x", label: "remove" },
  { key: "Esc", label: "back" }
]

function countTotalCapabilities(entry: ReconciledPluginEntry | undefined): number {
  if (!entry) return 0
  const c = entry.snapshot.capabilities
  return (
    c.skills.length +
    c.commands.length +
    c.agents.length +
    c.hooks.length +
    c.mcpServers.length +
    c.lspServers.length +
    c.cliShims.length +
    c.mods.length +
    c.uiApps.length +
    c.evalSuites.length
  )
}

function buildDetailTabs(
  entry: ReconciledPluginEntry | undefined
): ReadonlyArray<ModalTabSpec<PluginsDetailTabId>> {
  const pendingCount = entry?.snapshot.quarantineState.pendingItems.length ?? 0
  return [
    { id: "overview", label: "Overview" },
    {
      id: "capabilities",
      label: "Capabilities",
      badge: String(countTotalCapabilities(entry))
    },
    {
      id: "quarantine",
      label: "Quarantine",
      badge: String(pendingCount)
    }
  ]
}

function flattenCapabilityRows(
  entry: ReconciledPluginEntry
): ReadonlyArray<{ readonly kind: string; readonly id: string; readonly detail: string }> {
  const c = entry.snapshot.capabilities
  const rows: Array<{ readonly kind: string; readonly id: string; readonly detail: string }> = []
  for (const s of c.skills) {
    rows.push({ kind: "skill", id: s.id, detail: `${s.path} · ~${s.estimatedTokens} tok` })
  }
  for (const cmd of c.commands) {
    rows.push({ kind: "command", id: cmd.id, detail: cmd.path })
  }
  for (const ag of c.agents) {
    rows.push({ kind: "agent", id: ag.id, detail: ag.path })
  }
  for (const h of c.hooks) {
    rows.push({ kind: "hook", id: h.id, detail: `${h.event} · ${h.sha256.slice(0, 12)}` })
  }
  for (const m of c.mcpServers) {
    rows.push({ kind: "mcp", id: m.id, detail: `${m.transport} · ${m.sha256.slice(0, 12)}` })
  }
  for (const l of c.lspServers) {
    rows.push({
      kind: "lsp",
      id: l.id,
      detail: `${l.command} (${l.languages.join(", ")}) · ${l.sha256.slice(0, 12)}`
    })
  }
  for (const mod of c.mods) {
    rows.push({ kind: "mod", id: mod.id, detail: `${mod.entry} · ${mod.sha256.slice(0, 12)}` })
  }
  for (const sh of c.cliShims) {
    rows.push({
      kind: "cli-shim",
      id: sh.id,
      detail: `${sh.binaryName} · ${sh.sha256.slice(0, 12)}`
    })
  }
  for (const ui of c.uiApps) {
    rows.push({
      kind: "ui-app",
      id: ui.id,
      detail: `${ui.resourceUri} (${ui.surfaces.join(", ")})`
    })
  }
  for (const ev of c.evalSuites) {
    rows.push({
      kind: "eval-suite",
      id: ev.id,
      detail: `${ev.path} · ${ev.suiteDigest.slice(0, 12)}`
    })
  }
  return rows
}

function sortModalPluginEntries(
  entries: ReadonlyArray<ReconciledPluginEntry>
): ReadonlyArray<ReconciledPluginEntry> {
  return [...entries].sort((a, b) => {
    const aBundled = a.snapshot.pluginId.startsWith("psionic/") ? 1 : 0
    const bBundled = b.snapshot.pluginId.startsWith("psionic/") ? 1 : 0
    if (aBundled !== bBundled) return aBundled - bBundled
    return 0
  })
}

function filterEntries(
  entries: ReadonlyArray<ReconciledPluginEntry>,
  query: string
): ReadonlyArray<ReconciledPluginEntry> {
  const clean = query.trim().toLowerCase()
  if (!clean) return entries
  return entries.filter(
    (e) =>
      e.snapshot.pluginId.toLowerCase().includes(clean) ||
      e.snapshot.trustTier.toLowerCase().includes(clean) ||
      e.snapshot.sourceFormat.toLowerCase().includes(clean)
  )
}

export class PluginsControlCenterController {
  private readonly options: CreatePluginsControlCenterOptions
  private state: PluginsControlCenterState

  constructor(options: CreatePluginsControlCenterOptions = {}) {
    this.options = options
    const catalog = this.readCatalog()
    const sortedEntries = sortModalPluginEntries(catalog.entries)
    const defaultCatalogEntries = buildUninstalledDefaultCatalogEntries(
      new Set(sortedEntries.map((e) => e.snapshot.pluginId))
    )
    const showDefaultCatalog = options.includeDefaultCatalog !== false
    const visiblePool = showDefaultCatalog
      ? [...sortedEntries, ...defaultCatalogEntries]
      : sortedEntries
    const maxVisibleRows = Math.max(4, options.maxVisibleRows ?? 10)
    const initialEntry = options.initialPluginId
      ? visiblePool.find((e) => e.snapshot.pluginId === options.initialPluginId)
      : undefined

    this.state = {
      view: initialEntry ? "plugin-detail" : "plugins",
      entries: sortedEntries,
      defaultCatalogEntries,
      showDefaultCatalog,
      filteredEntries: visiblePool,
      searchQuery: "",
      searchMode: false,
      selectedPluginIndex: 0,
      listScrollOffset: 0,
      ...(initialEntry ? { activePluginId: initialEntry.snapshot.pluginId } : {}),
      detailTab: "overview",
      detailTabs: buildDetailTabs(initialEntry),
      selectedItemIndex: 0,
      itemScrollOffset: 0,
      maxVisibleRows,
      mutated: false
    }
  }

  private readCatalog(): ReconciledPluginCatalog {
    if (this.options.loadCatalog) {
      return this.options.loadCatalog()
    }
    return reconcilePlugins({
      cwd: this.options.cwd,
      homeDir: this.options.homeDir,
      pluginsRootDir: this.options.pluginsRootDir,
      profileRules: this.options.profileRules,
      adminPluginDirs: this.options.adminPluginDirs,
      workspaceSettingsJson: this.options.workspaceSettingsJson,
      reservedBuiltinNames: this.options.reservedBuiltinNames,
      inheritedParentMcpServers: this.options.inheritedParentMcpServers,
      includeBundledCoreCatalog: this.options.includeBundledCoreCatalog ?? true
    })
  }

  getState(): PluginsControlCenterState {
    return this.state
  }

  refresh(notice?: string): void {
    const catalog = this.readCatalog()
    const sortedEntries = sortModalPluginEntries(catalog.entries)
    const defaultCatalogEntries = buildUninstalledDefaultCatalogEntries(
      new Set(sortedEntries.map((e) => e.snapshot.pluginId))
    )
    const visiblePool = this.state.showDefaultCatalog
      ? [...sortedEntries, ...defaultCatalogEntries]
      : sortedEntries
    const filtered = filterEntries(visiblePool, this.state.searchQuery)
    const clampedIdx = Math.max(
      0,
      Math.min(this.state.selectedPluginIndex, Math.max(0, filtered.length - 1))
    )
    const activeEntry = this.state.activePluginId
      ? visiblePool.find((e) => e.snapshot.pluginId === this.state.activePluginId)
      : undefined

    this.state = {
      ...this.state,
      entries: sortedEntries,
      defaultCatalogEntries,
      filteredEntries: filtered,
      selectedPluginIndex: clampedIdx,
      ...(this.state.view === "plugin-detail" && !activeEntry
        ? { view: "plugins", activePluginId: undefined }
        : {}),
      detailTabs: buildDetailTabs(activeEntry),
      error: undefined,
      ...(notice !== undefined ? { notice } : {})
    }
    this.options.onChange?.()
  }

  private clampScroll(
    nextIndex: number,
    currentOffset: number,
    totalCount: number
  ): { readonly index: number; readonly offset: number } {
    if (totalCount <= 0) return { index: 0, offset: 0 }
    const index = Math.max(0, Math.min(nextIndex, totalCount - 1))
    let offset = currentOffset
    if (index < offset) offset = index
    if (index >= offset + this.state.maxVisibleRows) {
      offset = index - this.state.maxVisibleRows + 1
    }
    return { index, offset: Math.max(0, offset) }
  }

  private getActiveEntry(): ReconciledPluginEntry | undefined {
    if (this.state.view === "plugin-detail" && this.state.activePluginId) {
      return (
        this.state.entries.find((e) => e.snapshot.pluginId === this.state.activePluginId) ??
        this.state.defaultCatalogEntries.find(
          (e) => e.snapshot.pluginId === this.state.activePluginId
        )
      )
    }
    return this.state.filteredEntries[this.state.selectedPluginIndex]
  }

  installDefaultCatalogPlugin(pluginId: string): void {
    try {
      const installed = installDefaultFirstPartyPlugin(pluginId, {
        homeDir: this.options.homeDir,
        pluginsRootDir: this.options.pluginsRootDir,
        enable: true,
        approveCapabilities: true
      })
      this.state = { ...this.state, mutated: true }
      this.refresh(`Installed and enabled ${installed.snapshot.pluginId}.`)
    } catch (err) {
      this.state = {
        ...this.state,
        error: err instanceof Error ? err.message : String(err)
      }
      this.options.onChange?.()
    }
  }

  private toggleEntryEnabled(entry: ReconciledPluginEntry | undefined): void {
    if (!entry) return
    if (!entry.installed) {
      if (resolveDefaultFirstPartyPluginDir(entry.snapshot.pluginId)) {
        this.installDefaultCatalogPlugin(entry.snapshot.pluginId)
        return
      }
      this.state = {
        ...this.state,
        error: `Install '${entry.snapshot.pluginId}' before enabling it.`
      }
      this.options.onChange?.()
      return
    }
    const nextEnabled = !entry.enabled
    try {
      if (this.options.onToggleEnabled) {
        this.options.onToggleEnabled(entry.snapshot.pluginId, nextEnabled)
      } else {
        const targetScope =
          entry.decidingScope === "admin" || entry.decidingScope === "profile"
            ? entry.decidingScope
            : entry.discoveryScope === "admin"
              ? "admin"
              : "user"
        setHostPluginEnablement(
          {
            pluginId: entry.snapshot.pluginId,
            scope: targetScope,
            enabled: nextEnabled
          },
          {
            homeDir: this.options.homeDir,
            pluginsRootDir: this.options.pluginsRootDir
          }
        )
      }
      this.state = { ...this.state, mutated: true }
      this.refresh(
        `${nextEnabled ? "Enabled" : "Disabled"} ${entry.snapshot.pluginId}.`
      )
    } catch (err) {
      this.state = {
        ...this.state,
        error: err instanceof Error ? err.message : String(err)
      }
      this.options.onChange?.()
    }
  }

  disableAll(): void {
    try {
      if (this.options.onDisableAll) {
        this.options.onDisableAll()
      } else {
        disableAllPlugins({
          homeDir: this.options.homeDir,
          pluginsRootDir: this.options.pluginsRootDir,
          extraPluginIds: this.state.entries.map((e) => e.snapshot.pluginId)
        })
      }
      this.state = { ...this.state, mutated: true }
      this.refresh("Disabled all extensions (bare model mode).")
    } catch (err) {
      this.state = {
        ...this.state,
        error: err instanceof Error ? err.message : String(err)
      }
      this.options.onChange?.()
    }
  }

  resetDefaults(): void {
    try {
      if (this.options.onResetDefaults) {
        this.options.onResetDefaults()
      } else {
        resetDefaultPluginEnablement({
          homeDir: this.options.homeDir,
          pluginsRootDir: this.options.pluginsRootDir
        })
      }
      this.state = { ...this.state, mutated: true }
      this.refresh("Restored default extensions.")
    } catch (err) {
      this.state = {
        ...this.state,
        error: err instanceof Error ? err.message : String(err)
      }
      this.options.onChange?.()
    }
  }

  private approvePendingItem(item: QuarantineItem | undefined): void {
    if (!item) return
    try {
      if (this.options.onApproveCapability) {
        this.options.onApproveCapability(item.capabilityKey)
      } else {
        approvePluginCapability(item.capabilityKey, {
          homeDir: this.options.homeDir,
          pluginsRootDir: this.options.pluginsRootDir
        })
      }
      this.state = { ...this.state, mutated: true }
      this.refresh(`Approved ${item.capabilityKey} (${item.sha256.slice(0, 12)}).`)
    } catch (err) {
      this.state = {
        ...this.state,
        error: err instanceof Error ? err.message : String(err)
      }
      this.options.onChange?.()
    }
  }

  private removeEntry(entry: ReconciledPluginEntry | undefined): void {
    if (!entry || !entry.installed) return
    try {
      if (this.options.onRemovePlugin) {
        this.options.onRemovePlugin(entry.snapshot.pluginId)
      } else {
        uninstallPlugin(entry.snapshot.pluginId, {
          homeDir: this.options.homeDir,
          pluginsRootDir: this.options.pluginsRootDir
        })
      }
      this.state = {
        ...this.state,
        view: "plugins",
        activePluginId: undefined,
        mutated: true
      }
      this.refresh(`Removed ${entry.snapshot.pluginId}.`)
    } catch (err) {
      this.state = {
        ...this.state,
        error: err instanceof Error ? err.message : String(err)
      }
      this.options.onChange?.()
    }
  }

  private close(): ModalKeyResult<PluginsControlCenterResult> {
    const result: PluginsControlCenterResult = {
      action: "close",
      mutated: this.state.mutated
    }
    this.options.onClose?.(result)
    return { handled: true, close: true, result }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<PluginsControlCenterResult> {
    const name = key.name?.toLowerCase() ?? ""
    const seq = key.sequence ?? ""

    // Search input mode in list view
    if (this.state.view === "plugins" && this.state.searchMode) {
      if (name === "escape" || name === "return" || name === "kpenter") {
        this.state = { ...this.state, searchMode: false }
        this.options.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "backspace") {
        const nextQuery = this.state.searchQuery.slice(0, -1)
        const visiblePool = this.state.showDefaultCatalog
          ? [...this.state.entries, ...this.state.defaultCatalogEntries]
          : this.state.entries
        const filtered = filterEntries(visiblePool, nextQuery)
        this.state = {
          ...this.state,
          searchQuery: nextQuery,
          filteredEntries: filtered,
          selectedPluginIndex: 0,
          listScrollOffset: 0
        }
        this.options.onChange?.()
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        const nextQuery = `${this.state.searchQuery}${seq}`
        const visiblePool = this.state.showDefaultCatalog
          ? [...this.state.entries, ...this.state.defaultCatalogEntries]
          : this.state.entries
        const filtered = filterEntries(visiblePool, nextQuery)
        this.state = {
          ...this.state,
          searchQuery: nextQuery,
          filteredEntries: filtered,
          selectedPluginIndex: 0,
          listScrollOffset: 0
        }
        this.options.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // View 1: Plugin list
    if (this.state.view === "plugins") {
      if (name === "escape" || (!key.ctrl && !key.meta && seq === "q")) {
        return this.close()
      }
      if (!key.ctrl && !key.meta && seq === "/") {
        this.state = { ...this.state, searchMode: true, error: undefined, notice: undefined }
        this.options.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
        const clamped = this.clampScroll(
          this.state.selectedPluginIndex - 1,
          this.state.listScrollOffset,
          this.state.filteredEntries.length
        )
        this.state = {
          ...this.state,
          selectedPluginIndex: clamped.index,
          listScrollOffset: clamped.offset
        }
        this.options.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
        const clamped = this.clampScroll(
          this.state.selectedPluginIndex + 1,
          this.state.listScrollOffset,
          this.state.filteredEntries.length
        )
        this.state = {
          ...this.state,
          selectedPluginIndex: clamped.index,
          listScrollOffset: clamped.offset
        }
        this.options.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        const selected = this.state.filteredEntries[this.state.selectedPluginIndex]
        if (selected) {
          const defaultTab: PluginsDetailTabId =
            selected.snapshot.quarantineState.pendingItems.length > 0
              ? "quarantine"
              : "overview"
          this.state = {
            ...this.state,
            view: "plugin-detail",
            activePluginId: selected.snapshot.pluginId,
            detailTab: defaultTab,
            detailTabs: buildDetailTabs(selected),
            selectedItemIndex: 0,
            itemScrollOffset: 0,
            error: undefined,
            notice: undefined
          }
          this.options.onChange?.()
        }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && (seq === "e" || seq === "i")) {
        this.toggleEntryEnabled(this.getActiveEntry())
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "x") {
        this.disableAll()
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "D") {
        this.resetDefaults()
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "c") {
        this.state = { ...this.state, showDefaultCatalog: !this.state.showDefaultCatalog }
        this.refresh(
          this.state.showDefaultCatalog
            ? "Showing psionic-defaults catalog."
            : "Hiding uninstalled defaults."
        )
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "a") {
        const selected = this.getActiveEntry()
        const firstPending = selected?.snapshot.quarantineState.pendingItems[0]
        if (firstPending) {
          this.approvePendingItem(firstPending)
        }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "r") {
        this.refresh("Refreshed plugin catalog.")
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // View 2: Plugin detail view
    const entry = this.getActiveEntry()
    if (name === "escape" || name === "backspace" || (!key.ctrl && !key.meta && seq === "q")) {
      this.state = {
        ...this.state,
        view: "plugins",
        activePluginId: undefined,
        selectedItemIndex: 0,
        itemScrollOffset: 0,
        error: undefined,
        notice: undefined
      }
      this.options.onChange?.()
      return { handled: true, redraw: true }
    }

    if (name === "tab") {
      const nextTab = cycleModalTab(
        this.state.detailTabs,
        this.state.detailTab,
        key.shift ? -1 : 1
      )
      this.state = {
        ...this.state,
        detailTab: nextTab,
        selectedItemIndex: 0,
        itemScrollOffset: 0
      }
      this.options.onChange?.()
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && (seq === "1" || seq === "2" || seq === "3")) {
      const nextTab: PluginsDetailTabId =
        seq === "1" ? "overview" : seq === "2" ? "capabilities" : "quarantine"
      this.state = {
        ...this.state,
        detailTab: nextTab,
        selectedItemIndex: 0,
        itemScrollOffset: 0
      }
      this.options.onChange?.()
      return { handled: true, redraw: true }
    }

    if (!entry) {
      return { handled: true, redraw: false }
    }

    const listLen =
      this.state.detailTab === "capabilities"
        ? flattenCapabilityRows(entry).length
        : this.state.detailTab === "quarantine"
          ? entry.snapshot.quarantineState.pendingItems.length
          : 0

    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      const clamped = this.clampScroll(
        this.state.selectedItemIndex - 1,
        this.state.itemScrollOffset,
        listLen
      )
      this.state = {
        ...this.state,
        selectedItemIndex: clamped.index,
        itemScrollOffset: clamped.offset
      }
      this.options.onChange?.()
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      const clamped = this.clampScroll(
        this.state.selectedItemIndex + 1,
        this.state.itemScrollOffset,
        listLen
      )
      this.state = {
        ...this.state,
        selectedItemIndex: clamped.index,
        itemScrollOffset: clamped.offset
      }
      this.options.onChange?.()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "e") {
      this.toggleEntryEnabled(entry)
      return { handled: true, redraw: true }
    }
    if (
      (!key.ctrl && !key.meta && seq === "a") ||
      (this.state.detailTab === "quarantine" && (name === "return" || name === "kpenter"))
    ) {
      const pending = entry.snapshot.quarantineState.pendingItems
      const target = pending[this.state.selectedItemIndex] ?? pending[0]
      if (target) {
        this.approvePendingItem(target)
      }
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && seq === "x") {
      this.removeEntry(entry)
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }
}

export function createPluginsControlCenterModalDescriptor(
  options: CreatePluginsControlCenterOptions = {}
): {
  readonly controller: PluginsControlCenterController
  readonly descriptor: ModalOverlayDescriptor<
    PluginsControlCenterState,
    PluginsControlCenterResult
  >
} {
  const controller = new PluginsControlCenterController(options)
  const descriptor: ModalOverlayDescriptor<
    PluginsControlCenterState,
    PluginsControlCenterResult
  > = {
    id: "plugins-control-center-modal",
    kind: "plugins",
    title: "Extensions",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key)
  }
  return { controller, descriptor }
}

function resolveQuarantineBadgeColor(
  status: "clean" | "quarantined" | "revoked",
  theme: PsionicThemeTokens
): string {
  switch (status) {
    case "clean":
      return theme.feedback.success
    case "quarantined":
      return theme.feedback.warning
    case "revoked":
      return theme.feedback.error
  }
}

/**
 * Renders the `/plugins` Extension Control Center into an `@opentui/core` `BoxRenderable`.
 */
export function renderPluginsControlCenterModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: PluginsControlCenterState
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }

  container.backgroundColor = theme.surface.ground
  container.border = true
  container.borderStyle = "single"
  container.borderColor = theme.border.subtle
  container.paddingLeft = 1
  container.paddingRight = 1
  container.flexDirection = "column"

  const crumbs =
    state.view === "plugin-detail" && state.activePluginId
      ? `Extensions › ${state.activePluginId}`
      : "Extensions"

  const activeCount = state.entries.filter((e) => e.enabled).length
  const totalTokens = state.entries
    .filter((e) => e.enabled)
    .reduce((acc, e) => acc + e.snapshot.startupEstimatedTokens, 0)
  const summaryText =
    activeCount === 0
      ? "0 active · bare model"
      : `${activeCount} active · ~${totalTokens} startup tok`

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)(crumbs))}  ${fg(theme.text.muted)(summaryText)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )

  if (state.view === "plugins") {
    if (state.searchMode || state.searchQuery.length > 0) {
      container.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.muted)("Filter: ")}${bold(fg(theme.text.primary)(`${state.searchQuery}${state.searchMode ? "▌" : ""}`))}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }

    if (state.filteredEntries.length === 0) {
      container.add(
        new TextRenderable(renderer, {
          content:
            state.entries.length === 0
              ? "No extensions installed. Run 'psi plugin install <dir>' to add one."
              : `No extensions matching "${state.searchQuery}".`,
          fg: theme.text.muted,
          width: "100%",
          marginTop: 1,
          wrapMode: "word"
        })
      )
    } else {
      const slice = state.filteredEntries.slice(
        state.listScrollOffset,
        state.listScrollOffset + state.maxVisibleRows
      )
      for (let i = 0; i < slice.length; i += 1) {
        const idx = state.listScrollOffset + i
        const entry = slice[i]!
        const snap = entry.snapshot
        const isSelected = idx === state.selectedPluginIndex
        const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const statusGlyph = entry.enabled ? PSIONIC_GLYPHS.bullet : PSIONIC_GLYPHS.circle
        const statusColor = entry.enabled ? theme.feedback.success : theme.text.muted
        const qStatus = snap.quarantineState.status
        const qColor = resolveQuarantineBadgeColor(qStatus, theme)
        const qText =
          qStatus === "clean"
            ? "clean"
            : `${qStatus}:${snap.quarantineState.pendingItems.length}`
        const priceBadge =
          snap.pricing.mode === "free"
            ? ""
            : ` · ${formatUsdMicrosExact(snap.pricing.priceUsdMicros)}`

        container.add(
          new TextRenderable(renderer, {
            content: isSelected
              ? t`${fg(theme.text.accent)(pointer)}${bold(fg(statusColor)(statusGlyph))} ${bold(fg(theme.text.primary)(snap.pluginId))} ${fg(theme.text.secondary)(`v${snap.version}`)} ${fg(theme.text.muted)(`[${snap.trustTier} · ~${snap.startupEstimatedTokens} tok${priceBadge}]`)} ${fg(qColor)(qText)}`
              : t`${fg(theme.text.muted)(pointer)}${fg(statusColor)(statusGlyph)} ${fg(theme.text.primary)(snap.pluginId)} ${fg(theme.text.muted)(`v${snap.version} [${snap.trustTier} · ~${snap.startupEstimatedTokens} tok${priceBadge}]`)} ${fg(qColor)(qText)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  } else {
    const entry =
      state.entries.find((e) => e.snapshot.pluginId === state.activePluginId) ??
      state.defaultCatalogEntries.find((e) => e.snapshot.pluginId === state.activePluginId)
    if (entry) {
      const snap = entry.snapshot
      const qColor = resolveQuarantineBadgeColor(snap.quarantineState.status, theme)
      const priceText =
        snap.pricing.mode === "free"
          ? "$0.00"
          : `${formatUsdMicrosExact(snap.pricing.priceUsdMicros)} per call`

      container.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.secondary)(`tier: ${snap.trustTier}`)} ${fg(theme.text.muted)(`· ~${snap.startupEstimatedTokens} tok · ${priceText} · `)}${fg(qColor)(snap.quarantineState.status)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )

      const tabBar = state.detailTabs
        .map((tab) => {
          const text = tab.badge !== undefined ? `${tab.label} (${tab.badge})` : tab.label
          return tab.id === state.detailTab ? `[${text}]` : ` ${text} `
        })
        .join("  ")
      container.add(
        new TextRenderable(renderer, {
          content: tabBar,
          fg: theme.text.primary,
          width: "100%",
          height: 1,
          marginTop: 1,
          truncate: true
        })
      )

      if (state.detailTab === "overview") {
        const overviewLines = [
          `Version: ${snap.version} (${snap.sourceFormat})`,
          `Digest:  ${snap.releaseDigest.slice(0, 24)}…`,
          `State:   ${entry.installed ? (entry.enabled ? "enabled" : "disabled") : "uninstalled"} (scope: ${entry.decidingScope})`,
          `Signer:  ${snap.signerPubkey ? `${snap.signerPubkey.slice(0, 16)}… (Ed25519 verified)` : "unsigned local bundle"}`
        ]
        for (const line of overviewLines) {
          container.add(
            new TextRenderable(renderer, {
              content: line,
              fg: theme.text.secondary,
              width: "100%",
              height: 1,
              truncate: true
            })
          )
        }
      } else if (state.detailTab === "capabilities") {
        const rows = flattenCapabilityRows(entry)
        if (rows.length === 0) {
          container.add(
            new TextRenderable(renderer, {
              content: "No capabilities declared.",
              fg: theme.text.muted,
              width: "100%"
            })
          )
        } else {
          const slice = rows.slice(
            state.itemScrollOffset,
            state.itemScrollOffset + state.maxVisibleRows
          )
          for (let i = 0; i < slice.length; i += 1) {
            const idx = state.itemScrollOffset + i
            const row = slice[i]!
            const isSelected = idx === state.selectedItemIndex
            const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
            container.add(
              new TextRenderable(renderer, {
                content: isSelected
                  ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.text.primary)(`${row.kind}:${row.id}`))} ${fg(theme.text.secondary)(row.detail)}`
                  : t`${fg(theme.text.muted)(pointer)}${fg(theme.text.primary)(`${row.kind}:${row.id}`)} ${fg(theme.text.muted)(row.detail)}`,
                width: "100%",
                height: 1,
                truncate: true
              })
            )
          }
        }
      } else {
        const pending = snap.quarantineState.pendingItems
        if (pending.length === 0) {
          container.add(
            new TextRenderable(renderer, {
              content: "No capabilities awaiting approval.",
              fg: theme.feedback.success,
              width: "100%"
            })
          )
        } else {
          const slice = pending.slice(
            state.itemScrollOffset,
            state.itemScrollOffset + state.maxVisibleRows
          )
          for (let i = 0; i < slice.length; i += 1) {
            const idx = state.itemScrollOffset + i
            const item = slice[i]!
            const isSelected = idx === state.selectedItemIndex
            const pointer = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
            container.add(
              new TextRenderable(renderer, {
                content: isSelected
                  ? t`${fg(theme.text.accent)(pointer)}${bold(fg(theme.feedback.warning)(item.capabilityKey))} ${fg(theme.text.secondary)(`[${item.sha256.slice(0, 12)}]`)} ${fg(theme.text.muted)(item.reason)}`
                  : t`${fg(theme.text.muted)(pointer)}${fg(theme.feedback.warning)(item.capabilityKey)} ${fg(theme.text.muted)(`[${item.sha256.slice(0, 12)}] ${item.reason}`)}`,
                width: "100%",
                height: 1,
                truncate: true
              })
            )
          }
        }
      }
    }
  }

  const hints = state.view === "plugins" ? LIST_VIEW_HINTS : DETAIL_VIEW_HINTS
  container.add(
    new TextRenderable(renderer, {
      content: state.error ?? state.notice ?? formatModalActionHints(hints),
      fg: state.error
        ? theme.feedback.error
        : state.notice
          ? theme.text.accent
          : theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
