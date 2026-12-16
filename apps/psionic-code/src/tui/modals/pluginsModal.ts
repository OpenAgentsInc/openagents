/**
 * Layer 7 — Tabbed `/plugins` Interactive Plugin & Marketplace Manager Modal.
 *
 * Built on `TabbedModalFrame` & `ModalOverlayDescriptor` from `modalPrimitives.ts`.
 * Tabs: `Installed | Discover | Marketplaces | Errors`.
 * Supports enable/disable, uninstall, install from catalog, marketplace toggling,
 * search filtering, and manifest/component inspection.
 */
import {
  BoxRenderable,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type { LoadedPluginBundle, RejectedPluginRecord } from "../../plugins/loader.ts"
import type { PluginLayerName } from "../../plugins/schema.ts"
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

export type PluginsModalTabId = "installed" | "discover" | "marketplaces" | "errors"

export interface InstalledPluginViewItem {
  readonly name: string
  readonly version: string
  readonly description: string
  readonly layer: PluginLayerName
  readonly enabled: boolean
  readonly rootDir: string
  readonly manifestPath: string
  readonly commandCount: number
  readonly skillCount: number
  readonly agentCount: number
  readonly hookCount: number
  readonly mcpServerCount: number
  readonly lspServerCount: number
}

export interface DiscoverPluginEntry {
  readonly name: string
  readonly version: string
  readonly description: string
  readonly marketplace: string
  readonly source: string
  readonly tags?: ReadonlyArray<string> | undefined
  readonly installed?: boolean | undefined
}

export interface PluginMarketplaceEntry {
  readonly id: string
  readonly name: string
  readonly source: string
  readonly enabled: boolean
  readonly pluginCount: number
  readonly lastSyncedAt?: string | undefined
}

export type PluginsModalActionResult =
  | { readonly action: "close" }
  | { readonly action: "toggle-enable"; readonly pluginName: string; readonly enabled: boolean }
  | { readonly action: "uninstall"; readonly pluginName: string; readonly layer: PluginLayerName }
  | { readonly action: "install"; readonly entry: DiscoverPluginEntry }
  | { readonly action: "toggle-marketplace"; readonly marketplaceId: string; readonly enabled: boolean }
  | { readonly action: "refresh-marketplaces" }
  | { readonly action: "reload-plugins" }

export interface PluginsModalState {
  readonly activeTabId: PluginsModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<PluginsModalTabId>>
  readonly installed: ReadonlyArray<InstalledPluginViewItem>
  readonly discover: ReadonlyArray<DiscoverPluginEntry>
  readonly marketplaces: ReadonlyArray<PluginMarketplaceEntry>
  readonly errors: ReadonlyArray<RejectedPluginRecord>
  readonly filterQuery: string
  readonly filterMode: boolean
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleRows: number
  readonly inspecting: boolean
  readonly confirmUninstallName?: string | undefined
  readonly notice?: string | undefined
}

export interface CreatePluginsModalOptions {
  readonly installed?: ReadonlyArray<InstalledPluginViewItem> | undefined
  readonly loadedBundles?: ReadonlyArray<LoadedPluginBundle> | undefined
  readonly disabledPluginNames?: ReadonlySet<string> | ReadonlyArray<string> | undefined
  readonly discover?: ReadonlyArray<DiscoverPluginEntry> | undefined
  readonly marketplaces?: ReadonlyArray<PluginMarketplaceEntry> | undefined
  readonly errors?: ReadonlyArray<RejectedPluginRecord> | undefined
  readonly initialTab?: PluginsModalTabId | undefined
  readonly maxVisibleRows?: number | undefined
  readonly onToggleEnable?: ((pluginName: string, enabled: boolean) => void) | undefined
  readonly onUninstall?: ((pluginName: string, layer: PluginLayerName) => void) | undefined
  readonly onInstall?: ((entry: DiscoverPluginEntry) => void) | undefined
  readonly onToggleMarketplace?: ((marketplaceId: string, enabled: boolean) => void) | undefined
  readonly onRefreshMarketplaces?: (() => void) | undefined
  readonly onReloadPlugins?: (() => void) | undefined
  readonly onClose?: ((result: PluginsModalActionResult | undefined) => void) | undefined
}

export function loadedBundleToInstalledItem(
  bundle: LoadedPluginBundle,
  disabledSet: ReadonlySet<string>
): InstalledPluginViewItem {
  return {
    name: bundle.name,
    version: bundle.version,
    description: bundle.description,
    layer: bundle.layer,
    enabled: !disabledSet.has(bundle.name),
    rootDir: bundle.rootDir,
    manifestPath: bundle.manifestPath,
    commandCount: bundle.commands.length,
    skillCount: bundle.skills.length,
    agentCount: bundle.agents.length,
    hookCount: bundle.hooks.length,
    mcpServerCount: bundle.mcpServers.length,
    lspServerCount: bundle.lspServers.length
  }
}

export function buildPluginsModalTabs(counts: {
  readonly installed: number
  readonly discover: number
  readonly marketplaces: number
  readonly errors: number
}): ReadonlyArray<ModalTabSpec<PluginsModalTabId>> {
  return [
    { id: "installed", label: "Installed", badge: String(counts.installed) },
    { id: "discover", label: "Discover", badge: String(counts.discover) },
    { id: "marketplaces", label: "Marketplaces", badge: String(counts.marketplaces) },
    {
      id: "errors",
      label: "Errors",
      ...(counts.errors > 0 ? { badge: String(counts.errors) } : {})
    }
  ]
}

export function filterPluginsTabItems(state: PluginsModalState): {
  readonly installed: ReadonlyArray<InstalledPluginViewItem>
  readonly discover: ReadonlyArray<DiscoverPluginEntry>
  readonly marketplaces: ReadonlyArray<PluginMarketplaceEntry>
  readonly errors: ReadonlyArray<RejectedPluginRecord>
} {
  const q = state.filterQuery.trim().toLowerCase()
  if (q.length === 0) {
    return {
      installed: state.installed,
      discover: state.discover,
      marketplaces: state.marketplaces,
      errors: state.errors
    }
  }
  return {
    installed: state.installed.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.layer.toLowerCase().includes(q)
    ),
    discover: state.discover.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.marketplace.toLowerCase().includes(q) ||
        (p.tags?.some((tag) => tag.toLowerCase().includes(q)) ?? false)
    ),
    marketplaces: state.marketplaces.filter(
      (m) => m.name.toLowerCase().includes(q) || m.source.toLowerCase().includes(q)
    ),
    errors: state.errors.filter(
      (e) =>
        e.name.toLowerCase().includes(q) ||
        e.reason.toLowerCase().includes(q) ||
        e.code.toLowerCase().includes(q)
    )
  }
}

export function getPluginsModalHints(state: PluginsModalState): ReadonlyArray<ModalActionHint> {
  if (state.confirmUninstallName) {
    return [
      { key: "y/Enter", label: "confirm uninstall", emphasized: true },
      { key: "n/Esc", label: "cancel" }
    ]
  }
  if (state.filterMode) {
    return [
      { key: "Enter", label: "apply filter", emphasized: true },
      { key: "Esc", label: "clear filter" }
    ]
  }
  const base: Array<ModalActionHint> = [
    { key: "Tab/←→", label: "tabs" },
    { key: "↑↓", label: "select" },
    { key: "/", label: "filter" }
  ]
  if (state.activeTabId === "installed") {
    base.push(
      { key: "Space", label: "enable/disable", emphasized: true },
      { key: "u", label: "uninstall" },
      { key: "Enter", label: state.inspecting ? "hide detail" : "inspect" },
      { key: "r", label: "reload" }
    )
  } else if (state.activeTabId === "discover") {
    base.push({ key: "Enter/i", label: "install", emphasized: true })
  } else if (state.activeTabId === "marketplaces") {
    base.push(
      { key: "Space", label: "toggle", emphasized: true },
      { key: "r", label: "refresh" }
    )
  }
  base.push({ key: "Esc", label: "close" })
  return base
}

export class PluginsModalController {
  private state: PluginsModalState
  private readonly callbacks: CreatePluginsModalOptions

  constructor(options: CreatePluginsModalOptions = {}) {
    this.callbacks = options
    const disabledSet = new Set<string>(
      options.disabledPluginNames ? [...options.disabledPluginNames] : []
    )
    const installed: ReadonlyArray<InstalledPluginViewItem> =
      options.installed ??
      (options.loadedBundles ?? []).map((b) => loadedBundleToInstalledItem(b, disabledSet))
    const discover = options.discover ?? []
    const marketplaces = options.marketplaces ?? []
    const errors = options.errors ?? []

    this.state = {
      activeTabId: options.initialTab ?? "installed",
      tabs: buildPluginsModalTabs({
        installed: installed.length,
        discover: discover.length,
        marketplaces: marketplaces.length,
        errors: errors.length
      }),
      installed,
      discover,
      marketplaces,
      errors,
      filterQuery: "",
      filterMode: false,
      selectedIndex: 0,
      scrollOffset: 0,
      maxVisibleRows: Math.max(4, options.maxVisibleRows ?? 10),
      inspecting: false
    }
  }

  getState(): PluginsModalState {
    return this.state
  }

  getFrame(): TabbedModalFrame<PluginsModalTabId> {
    return {
      title: "Plugins",
      subtitle: `${this.state.installed.filter((p) => p.enabled).length} enabled · ${this.state.installed.length} installed`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: getPluginsModalHints(this.state),
      scrollOffset: this.state.scrollOffset
    }
  }

  private getCurrentFilteredCount(): number {
    const filtered = filterPluginsTabItems(this.state)
    switch (this.state.activeTabId) {
      case "installed":
        return filtered.installed.length
      case "discover":
        return filtered.discover.length
      case "marketplaces":
        return filtered.marketplaces.length
      case "errors":
        return filtered.errors.length
    }
  }

  private clampSelection(nextIndex: number, count: number): { selectedIndex: number; scrollOffset: number } {
    if (count <= 0) return { selectedIndex: 0, scrollOffset: 0 }
    const idx = Math.max(0, Math.min(count - 1, nextIndex))
    let scrollOffset = this.state.scrollOffset
    if (idx < scrollOffset) scrollOffset = idx
    if (idx >= scrollOffset + this.state.maxVisibleRows) {
      scrollOffset = idx - this.state.maxVisibleRows + 1
    }
    return { selectedIndex: idx, scrollOffset }
  }

  private rebuildTabs(): ReadonlyArray<ModalTabSpec<PluginsModalTabId>> {
    return buildPluginsModalTabs({
      installed: this.state.installed.length,
      discover: this.state.discover.length,
      marketplaces: this.state.marketplaces.length,
      errors: this.state.errors.length
    })
  }

  private switchTab(direction: 1 | -1): void {
    const nextTab = cycleModalTab(this.state.tabs, this.state.activeTabId, direction)
    this.state = {
      ...this.state,
      activeTabId: nextTab,
      selectedIndex: 0,
      scrollOffset: 0,
      inspecting: false,
      confirmUninstallName: undefined,
      notice: undefined
    }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<PluginsModalActionResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    if (key.ctrl && name === "c") {
      return { handled: true, close: true, result: { action: "close" } }
    }

    // Confirm uninstall prompt
    if (this.state.confirmUninstallName) {
      if (name === "return" || name === "kpenter" || (!key.ctrl && !key.meta && seq.toLowerCase() === "y")) {
        const targetName = this.state.confirmUninstallName
        const target = this.state.installed.find((p) => p.name === targetName)
        const nextInstalled = this.state.installed.filter((p) => p.name !== targetName)
        const nextDiscover = this.state.discover.map((d) =>
          d.name === targetName ? { ...d, installed: false } : d
        )
        const clamped = this.clampSelection(this.state.selectedIndex, nextInstalled.length)
        this.state = {
          ...this.state,
          installed: nextInstalled,
          discover: nextDiscover,
          tabs: buildPluginsModalTabs({
            installed: nextInstalled.length,
            discover: nextDiscover.length,
            marketplaces: this.state.marketplaces.length,
            errors: this.state.errors.length
          }),
          selectedIndex: clamped.selectedIndex,
          scrollOffset: clamped.scrollOffset,
          confirmUninstallName: undefined,
          inspecting: false,
          notice: `Uninstalled plugin '${targetName}'.`
        }
        if (target) {
          this.callbacks.onUninstall?.(target.name, target.layer)
        }
        return { handled: true, redraw: true }
      }
      if (name === "escape" || (!key.ctrl && !key.meta && seq.toLowerCase() === "n")) {
        this.state = {
          ...this.state,
          confirmUninstallName: undefined,
          notice: "Uninstall cancelled."
        }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Filter input mode
    if (this.state.filterMode) {
      if (name === "escape") {
        this.state = {
          ...this.state,
          filterMode: false,
          filterQuery: "",
          selectedIndex: 0,
          scrollOffset: 0
        }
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
          selectedIndex: 0,
          scrollOffset: 0
        }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.state = {
          ...this.state,
          filterQuery: this.state.filterQuery + seq,
          selectedIndex: 0,
          scrollOffset: 0
        }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (name === "escape") {
      if (this.state.inspecting) {
        this.state = { ...this.state, inspecting: false }
        return { handled: true, redraw: true }
      }
      if (this.state.filterQuery.length > 0) {
        this.state = { ...this.state, filterQuery: "", selectedIndex: 0, scrollOffset: 0 }
        return { handled: true, redraw: true }
      }
      return { handled: true, close: true, result: { action: "close" } }
    }

    if (name === "tab") {
      this.switchTab(key.shift ? -1 : 1)
      return { handled: true, redraw: true }
    }
    if (name === "left") {
      this.switchTab(-1)
      return { handled: true, redraw: true }
    }
    if (name === "right") {
      this.switchTab(1)
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "/") {
      this.state = { ...this.state, filterMode: true }
      return { handled: true, redraw: true }
    }

    const count = this.getCurrentFilteredCount()
    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      if (count > 0) {
        const nextIdx = (this.state.selectedIndex - 1 + count) % count
        const clamped = this.clampSelection(nextIdx, count)
        this.state = { ...this.state, ...clamped }
      }
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      if (count > 0) {
        const nextIdx = (this.state.selectedIndex + 1) % count
        const clamped = this.clampSelection(nextIdx, count)
        this.state = { ...this.state, ...clamped }
      }
      return { handled: true, redraw: true }
    }

    const filtered = filterPluginsTabItems(this.state)

    if (this.state.activeTabId === "installed") {
      const selected = filtered.installed[this.state.selectedIndex]
      if (selected && (name === "space" || seq === " " || (!key.ctrl && !key.meta && seq === "e"))) {
        const nextEnabled = !selected.enabled
        const nextInstalled = this.state.installed.map((item) =>
          item.name === selected.name ? { ...item, enabled: nextEnabled } : item
        )
        this.state = {
          ...this.state,
          installed: nextInstalled,
          notice: `${nextEnabled ? "Enabled" : "Disabled"} plugin '${selected.name}'.`
        }
        this.callbacks.onToggleEnable?.(selected.name, nextEnabled)
        return { handled: true, redraw: true }
      }
      if (selected && !key.ctrl && !key.meta && (seq === "u" || seq === "d")) {
        if (selected.layer === "managed") {
          this.state = {
            ...this.state,
            notice: `Managed plugin '${selected.name}' cannot be uninstalled locally.`
          }
          return { handled: true, redraw: true }
        }
        this.state = {
          ...this.state,
          confirmUninstallName: selected.name,
          notice: `Uninstall '${selected.name}' (${selected.layer})? Press y/Enter to confirm or Esc to cancel.`
        }
        return { handled: true, redraw: true }
      }
      if (selected && (name === "return" || name === "kpenter")) {
        this.state = { ...this.state, inspecting: !this.state.inspecting }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "r") {
        this.callbacks.onReloadPlugins?.()
        this.state = { ...this.state, notice: "Reloaded plugins." }
        return { handled: true, redraw: true }
      }
    } else if (this.state.activeTabId === "discover") {
      const selected = filtered.discover[this.state.selectedIndex]
      if (
        selected &&
        (name === "return" || name === "kpenter" || (!key.ctrl && !key.meta && seq === "i"))
      ) {
        if (selected.installed) {
          this.state = { ...this.state, notice: `Plugin '${selected.name}' is already installed.` }
          return { handled: true, redraw: true }
        }
        const nextDiscover = this.state.discover.map((item) =>
          item.name === selected.name ? { ...item, installed: true } : item
        )
        const alreadyInstalled = this.state.installed.some((p) => p.name === selected.name)
        const nextInstalled: ReadonlyArray<InstalledPluginViewItem> = alreadyInstalled
          ? this.state.installed
          : [
              ...this.state.installed,
              {
                name: selected.name,
                version: selected.version,
                description: selected.description,
                layer: "user",
                enabled: true,
                rootDir: selected.source,
                manifestPath: `${selected.source}/plugin.json`,
                commandCount: 0,
                skillCount: 0,
                agentCount: 0,
                hookCount: 0,
                mcpServerCount: 0,
                lspServerCount: 0
              }
            ]
        this.state = {
          ...this.state,
          discover: nextDiscover,
          installed: nextInstalled,
          tabs: buildPluginsModalTabs({
            installed: nextInstalled.length,
            discover: nextDiscover.length,
            marketplaces: this.state.marketplaces.length,
            errors: this.state.errors.length
          }),
          notice: `Installed plugin '${selected.name}' (${selected.version}).`
        }
        this.callbacks.onInstall?.(selected)
        return { handled: true, redraw: true }
      }
    } else if (this.state.activeTabId === "marketplaces") {
      const selected = filtered.marketplaces[this.state.selectedIndex]
      if (selected && (name === "space" || seq === " " || name === "return" || name === "kpenter")) {
        const nextEnabled = !selected.enabled
        const nextMarkets = this.state.marketplaces.map((m) =>
          m.id === selected.id ? { ...m, enabled: nextEnabled } : m
        )
        this.state = {
          ...this.state,
          marketplaces: nextMarkets,
          tabs: this.rebuildTabs(),
          notice: `${nextEnabled ? "Enabled" : "Disabled"} marketplace '${selected.name}'.`
        }
        this.callbacks.onToggleMarketplace?.(selected.id, nextEnabled)
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "r") {
        this.callbacks.onRefreshMarketplaces?.()
        this.state = { ...this.state, notice: "Refreshed plugin marketplaces." }
        return { handled: true, redraw: true }
      }
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "plugins-modal"
  ): ModalOverlayDescriptor<PluginsModalState, PluginsModalActionResult> {
    return {
      id,
      kind: "plugins-modal",
      title: "Plugins",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => this.callbacks.onClose?.(result)
    }
  }
}

export function createPluginsModalDescriptor(
  options: CreatePluginsModalOptions & { readonly id?: string | undefined } = {}
): {
  readonly controller: PluginsModalController
  readonly descriptor: ModalOverlayDescriptor<PluginsModalState, PluginsModalActionResult>
} {
  const controller = new PluginsModalController(options)
  return {
    controller,
    descriptor: controller.toModalDescriptor(options.id)
  }
}

export function renderPluginsModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: PluginsModalState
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

  const enabledCount = state.installed.filter((p) => p.enabled).length
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)("Plugins"))}  ${fg(theme.text.muted)(`${enabledCount} enabled · ${state.installed.length} installed`)}`,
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
        content: t`${fg(theme.text.muted)("Filter: ")}${fg(theme.text.primary)(state.filterQuery)}${state.filterMode ? fg(theme.text.accent)("▌") : ""}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
  }

  const filtered = filterPluginsTabItems(state)
  const listBox = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1
  })

  if (state.activeTabId === "installed") {
    const items = filtered.installed
    if (items.length === 0) {
      listBox.add(
        new TextRenderable(renderer, {
          content: "No installed plugins match the current filter.",
          fg: theme.text.muted,
          width: "100%",
          height: 1
        })
      )
    } else {
      const visible = items.slice(state.scrollOffset, state.scrollOffset + state.maxVisibleRows)
      for (let i = 0; i < visible.length; i += 1) {
        const item = visible[i]!
        const absIdx = state.scrollOffset + i
        const selected = absIdx === state.selectedIndex
        const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const statusBadge = item.enabled ? "[on]" : "[off]"
        const statusColor = item.enabled ? theme.feedback.success : theme.text.muted
        listBox.add(
          new TextRenderable(renderer, {
            content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${fg(statusColor)(statusBadge)} ${bold(fg(selected ? theme.text.primary : theme.text.secondary)(item.name))} ${fg(theme.text.muted)(`v${item.version} · ${item.layer}`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
      const focused = items[state.selectedIndex]
      if (focused && state.inspecting) {
        listBox.add(
          new TextRenderable(renderer, {
            content: `  ${focused.description || "(no description)"}`,
            fg: theme.text.secondary,
            width: "100%",
            wrapMode: "word"
          })
        )
        listBox.add(
          new TextRenderable(renderer, {
            content: `  cmds:${focused.commandCount} · skills:${focused.skillCount} · agents:${focused.agentCount} · hooks:${focused.hookCount} · mcp:${focused.mcpServerCount} · lsp:${focused.lspServerCount}`,
            fg: theme.text.muted,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
        listBox.add(
          new TextRenderable(renderer, {
            content: `  manifest: ${focused.manifestPath}`,
            fg: theme.text.muted,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  } else if (state.activeTabId === "discover") {
    const items = filtered.discover
    if (items.length === 0) {
      listBox.add(
        new TextRenderable(renderer, {
          content: "No discoverable plugins available.",
          fg: theme.text.muted,
          width: "100%",
          height: 1
        })
      )
    } else {
      const visible = items.slice(state.scrollOffset, state.scrollOffset + state.maxVisibleRows)
      for (let i = 0; i < visible.length; i += 1) {
        const item = visible[i]!
        const selected = state.scrollOffset + i === state.selectedIndex
        const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const badge = item.installed ? "[installed]" : "[available]"
        listBox.add(
          new TextRenderable(renderer, {
            content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${fg(item.installed ? theme.feedback.success : theme.text.accent)(badge)} ${bold(fg(theme.text.primary)(item.name))} ${fg(theme.text.muted)(`v${item.version} · ${item.marketplace}`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  } else if (state.activeTabId === "marketplaces") {
    const items = filtered.marketplaces
    if (items.length === 0) {
      listBox.add(
        new TextRenderable(renderer, {
          content: "No marketplaces configured.",
          fg: theme.text.muted,
          width: "100%",
          height: 1
        })
      )
    } else {
      const visible = items.slice(state.scrollOffset, state.scrollOffset + state.maxVisibleRows)
      for (let i = 0; i < visible.length; i += 1) {
        const m = visible[i]!
        const selected = state.scrollOffset + i === state.selectedIndex
        const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const badge = m.enabled ? "[active]" : "[paused]"
        listBox.add(
          new TextRenderable(renderer, {
            content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${fg(m.enabled ? theme.feedback.success : theme.text.muted)(badge)} ${bold(fg(theme.text.primary)(m.name))} ${fg(theme.text.muted)(`(${m.pluginCount} plugins) · ${m.source}`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  } else {
    const items = filtered.errors
    if (items.length === 0) {
      listBox.add(
        new TextRenderable(renderer, {
          content: "No plugin load errors.",
          fg: theme.feedback.success,
          width: "100%",
          height: 1
        })
      )
    } else {
      const visible = items.slice(state.scrollOffset, state.scrollOffset + state.maxVisibleRows)
      for (let i = 0; i < visible.length; i += 1) {
        const err = visible[i]!
        const selected = state.scrollOffset + i === state.selectedIndex
        const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        listBox.add(
          new TextRenderable(renderer, {
            content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${bold(fg(theme.feedback.error)(`[${err.code}]`))} ${fg(theme.text.primary)(err.name)} ${fg(theme.text.muted)(`(${err.layer})`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
        if (selected) {
          listBox.add(
            new TextRenderable(renderer, {
              content: `    ${err.reason} (${err.manifestPath})`,
              fg: theme.text.secondary,
              width: "100%",
              wrapMode: "word"
            })
          )
        }
      }
    }
  }

  container.add(listBox)

  if (state.notice) {
    container.add(
      new TextRenderable(renderer, {
        content: state.notice,
        fg: state.confirmUninstallName ? theme.feedback.warning : theme.feedback.info,
        width: "100%",
        wrapMode: "word"
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(getPluginsModalHints(state)),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
