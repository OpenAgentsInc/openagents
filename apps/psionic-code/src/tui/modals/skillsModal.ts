/**
 * Layer 7 — Tabbed `/skills` Interactive Skills Browser & Preview Modal.
 *
 * Built on `TabbedModalFrame` & `ModalOverlayDescriptor` from `modalPrimitives.ts`.
 * Groups discovered & bundled skills by source (`All | Workspace | Global | Plugin | Bundled`),
 * supports live trigger/name/path filtering, scrollable `SKILL.md` preview, and direct invoke.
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
import type { DiscoveredSkillEntry } from "../../skills/discovery.ts"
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

export type SkillsModalTabId = "all" | "workspace" | "global" | "plugin" | "bundled"

export type SkillSourceCategory = "workspace" | "global" | "plugin" | "bundled"

export interface SkillModalItem {
  readonly name: string
  readonly description: string
  readonly skillPath: string
  readonly source: SkillSourceCategory
  readonly pluginName?: string | undefined
  readonly whenToUse?: string | undefined
  readonly paths?: ReadonlyArray<string> | undefined
  readonly argumentHint?: string | undefined
  readonly contextMode?: "inline" | "fork" | undefined
  readonly allowedTools?: ReadonlyArray<string> | undefined
  readonly content?: string | undefined
}

export type SkillsModalResult =
  | { readonly action: "close" }
  | { readonly action: "invoke"; readonly skill: SkillModalItem; readonly args: string }

export interface SkillsModalState {
  readonly activeTabId: SkillsModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<SkillsModalTabId>>
  readonly skills: ReadonlyArray<SkillModalItem>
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
  readonly maxVisibleRows?: number | undefined
  readonly previewViewportLines?: number | undefined
  readonly loadSkillContent?: ((skill: SkillModalItem) => string | undefined) | undefined
  readonly onInvoke?: ((skill: SkillModalItem, args: string) => void) | undefined
  readonly onClose?: ((result: SkillsModalResult | undefined) => void) | undefined
}

export function discoveredSkillToModalItem(entry: DiscoveredSkillEntry): SkillModalItem {
  const isBundled = entry.sourceDir === "<bundled>" || entry.skillPath.startsWith("<bundled>:")
  const source: SkillSourceCategory = isBundled ? "bundled" : entry.scope
  return {
    name: entry.name,
    description: entry.description,
    skillPath: entry.skillPath,
    source,
    ...(entry.pluginName ? { pluginName: entry.pluginName } : {}),
    ...(entry.whenToUse ? { whenToUse: entry.whenToUse } : {}),
    ...(entry.paths ? { paths: entry.paths } : {}),
    ...(entry.argumentHint ? { argumentHint: entry.argumentHint } : {}),
    ...(entry.context ? { contextMode: entry.context } : {}),
    ...(entry.allowedTools ? { allowedTools: entry.allowedTools } : {})
  }
}

export function loadSkillPreviewContent(
  skill: SkillModalItem | undefined,
  customLoader?: ((skill: SkillModalItem) => string | undefined) | undefined
): string {
  if (!skill) return "No skill selected."
  if (skill.content && skill.content.trim().length > 0) {
    return skill.content
  }
  if (customLoader) {
    const loaded = customLoader(skill)
    if (loaded !== undefined) return loaded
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

export function buildSkillsModalTabs(
  skills: ReadonlyArray<SkillModalItem>
): ReadonlyArray<ModalTabSpec<SkillsModalTabId>> {
  const count = (src: SkillSourceCategory) => skills.filter((s) => s.source === src).length
  return [
    { id: "all", label: "All", badge: String(skills.length) },
    { id: "workspace", label: "Workspace", badge: String(count("workspace")) },
    { id: "global", label: "Global", badge: String(count("global")) },
    { id: "plugin", label: "Plugin", badge: String(count("plugin")) },
    { id: "bundled", label: "Bundled", badge: String(count("bundled")) }
  ]
}

export function filterSkillsForView(state: SkillsModalState): ReadonlyArray<SkillModalItem> {
  const tabScoped =
    state.activeTabId === "all"
      ? state.skills
      : state.skills.filter((s) => s.source === state.activeTabId)
  const q = state.filterQuery.trim().toLowerCase()
  if (q.length === 0) return tabScoped
  return tabScoped.filter(
    (s) =>
      s.name.toLowerCase().includes(q) ||
      s.description.toLowerCase().includes(q) ||
      (s.whenToUse?.toLowerCase().includes(q) ?? false) ||
      (s.paths?.some((p) => p.toLowerCase().includes(q)) ?? false) ||
      (s.pluginName?.toLowerCase().includes(q) ?? false)
  )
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
    { key: "/", label: "filter triggers" },
    { key: "PgUp/PgDn", label: "scroll preview" },
    { key: "a", label: "invoke w/ args" },
    { key: "Enter", label: "invoke", emphasized: true },
    { key: "Esc", label: "close" }
  ]
}

export class SkillsModalController {
  private state: SkillsModalState
  private readonly callbacks: CreateSkillsModalOptions

  constructor(options: CreateSkillsModalOptions = {}) {
    this.callbacks = options
    const combined: Array<SkillModalItem> = [
      ...(options.skills ?? []),
      ...(options.discoveredSkills ?? []).map(discoveredSkillToModalItem),
      ...(options.bundledSkills ?? [])
    ]
    const seen = new Set<string>()
    const deduped: Array<SkillModalItem> = []
    for (const item of combined) {
      const key = `${item.source}:${item.name}:${item.skillPath}`
      if (seen.has(key)) continue
      seen.add(key)
      deduped.push(item)
    }

    const baseState: SkillsModalState = {
      activeTabId: options.initialTab ?? "all",
      tabs: buildSkillsModalTabs(deduped),
      skills: deduped,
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

  getFrame(): TabbedModalFrame<SkillsModalTabId> {
    const visible = filterSkillsForView(this.state)
    return {
      title: "Skills",
      subtitle: `${visible.length} matching · ${this.state.skills.length} total`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: getSkillsModalHints(this.state),
      scrollOffset: this.state.scrollOffset
    }
  }

  private syncPreview(): void {
    const visible = filterSkillsForView(this.state)
    const idx =
      visible.length > 0 ? Math.max(0, Math.min(this.state.selectedIndex, visible.length - 1)) : 0
    const selected = visible[idx]
    this.state = {
      ...this.state,
      selectedIndex: idx,
      previewScrollOffset: 0,
      previewContent: loadSkillPreviewContent(selected, this.callbacks.loadSkillContent)
    }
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

    if (!key.ctrl && !key.meta && seq === "/") {
      this.state = { ...this.state, filterMode: true }
      return { handled: true, redraw: true }
    }

    const visible = filterSkillsForView(this.state)
    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      if (visible.length > 0) {
        const nextIdx = (this.state.selectedIndex - 1 + visible.length) % visible.length
        this.state = { ...this.state, selectedIndex: nextIdx }
        this.syncPreview()
      }
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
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
          this.state.previewScrollOffset - Math.max(1, Math.floor(this.state.previewViewportLines / 2))
        )
      }
      return { handled: true, redraw: true }
    }
    if (name === "pagedown" && maxPreviewScroll > 0) {
      this.state = {
        ...this.state,
        previewScrollOffset: Math.min(
          maxPreviewScroll,
          this.state.previewScrollOffset + Math.max(1, Math.floor(this.state.previewViewportLines / 2))
        )
      }
      return { handled: true, redraw: true }
    }

    const selected = visible[this.state.selectedIndex]
    if (selected && !key.ctrl && !key.meta && seq === "a") {
      this.state = { ...this.state, argsInputMode: true, invokeArgs: "" }
      return { handled: true, redraw: true }
    }
    if (selected && (name === "return" || name === "kpenter")) {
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

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)("Skills"))}  ${fg(theme.text.muted)(`${visible.length} shown · ${state.skills.length} discovered`)}`,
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
        content: "No skills match the active source tab / filter.",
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
      const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const sourceBadge = skill.pluginName ? `plugin:${skill.pluginName}` : skill.source
      const hint = skill.argumentHint ? ` ${skill.argumentHint}` : ""
      listBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${bold(fg(selected ? theme.text.primary : theme.text.secondary)(`/${skill.name}`))} ${fg(theme.text.muted)(`[${sourceBadge}]${hint}`)}${fg(theme.text.subtle)(" — ")}${fg(theme.text.secondary)(skill.description)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  }
  container.add(listBox)

  // SKILL.md preview pane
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
  previewBox.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)("SKILL.md Preview"))}  ${fg(theme.text.muted)(selectedSkill?.skillPath ?? "")}`,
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
