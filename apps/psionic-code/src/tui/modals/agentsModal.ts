/**
 * Layer 7 — Tabbed `/agents` Subagent Browser & Multi-Step Create-Agent Wizard.
 *
 * Built on `TabbedModalFrame` & `ModalOverlayDescriptor` from `modalPrimitives.ts`.
 * Lists built-in Psionic subagents + custom `CustomAgentProfile`s and provides a
 * 6-step Create-Agent wizard (`name -> scope -> description -> tools -> prompt -> confirm`)
 * generating canonical Markdown YAML-frontmatter agent profile files (local Psionic only).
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
import type { CustomAgentProfile } from "../../agents/customProfiles.ts"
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

export type AgentsModalTabId = "all" | "builtin" | "custom" | "create"

export type CreateAgentScope = "project" | "user"

export type CreateAgentWizardStep =
  | "name"
  | "scope"
  | "description"
  | "tools"
  | "prompt"
  | "confirm"

export const CREATE_AGENT_WIZARD_STEPS: ReadonlyArray<CreateAgentWizardStep> = [
  "name",
  "scope",
  "description",
  "tools",
  "prompt",
  "confirm"
] as const

export const DEFAULT_SELECTABLE_AGENT_TOOLS: ReadonlyArray<string> = [
  "read",
  "list",
  "glob",
  "grep",
  "edit",
  "write",
  "bash",
  "webfetch",
  "websearch",
  "lsp"
] as const

export interface BuiltinSubagentView {
  readonly name: string
  readonly description: string
  readonly readOnly: boolean
  readonly allowedTools: ReadonlyArray<string>
  readonly model: string
}

export const BUILTIN_SUBAGENT_PROFILES: ReadonlyArray<BuiltinSubagentView> = [
  {
    name: "explore",
    description: "Fast read-only codebase search and exploration specialist",
    readOnly: true,
    allowedTools: ["read", "list", "glob", "grep", "lsp"],
    model: "inherit (local Psionic)"
  },
  {
    name: "plan",
    description: "Read-only architecture and implementation planning specialist",
    readOnly: true,
    allowedTools: ["read", "list", "glob", "grep", "lsp"],
    model: "inherit (local Psionic)"
  },
  {
    name: "general",
    description: "Full-access local engineering subagent with bash and file editing",
    readOnly: false,
    allowedTools: ["read", "list", "glob", "grep", "edit", "write", "bash", "webfetch", "websearch"],
    model: "inherit (local Psionic)"
  },
  {
    name: "verify",
    description: "Independent verification subagent that runs tests and checks acceptance",
    readOnly: false,
    allowedTools: ["read", "list", "glob", "grep", "bash"],
    model: "inherit (local Psionic)"
  },
  {
    name: "fork",
    description: "Cache-sharing fork of the active conversation context",
    readOnly: false,
    allowedTools: ["read", "list", "glob", "grep", "edit", "write", "bash"],
    model: "inherit (local Psionic)"
  },
  {
    name: "past_chat",
    description: "Searches prior local session transcripts for historical context",
    readOnly: true,
    allowedTools: ["read", "glob", "grep"],
    model: "inherit (local Psionic)"
  }
] as const

export interface AgentListItem {
  readonly kind: "builtin" | "custom"
  readonly name: string
  readonly description: string
  readonly tierLabel: string
  readonly readOnly: boolean
  readonly model: string
  readonly toolsSummary: string
  readonly filePath?: string | undefined
  readonly systemPrompt?: string | undefined
}

export interface CreateAgentDraft {
  readonly stepIndex: number
  readonly name: string
  readonly scope: CreateAgentScope
  readonly description: string
  readonly selectedTools: ReadonlyArray<string>
  readonly toolCursorIndex: number
  readonly prompt: string
  readonly validationError?: string | undefined
}

export interface CreatedAgentPayload {
  readonly name: string
  readonly scope: CreateAgentScope
  readonly filePath: string
  readonly description: string
  readonly allowedTools: ReadonlyArray<string>
  readonly prompt: string
  readonly markdown: string
}

export type AgentsModalResult =
  | { readonly action: "close" }
  | { readonly action: "created"; readonly agent: CreatedAgentPayload }
  | { readonly action: "deleted"; readonly name: string; readonly filePath: string }
  | { readonly action: "run"; readonly agentName: string }

export interface AgentsModalState {
  readonly activeTabId: AgentsModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<AgentsModalTabId>>
  readonly builtins: ReadonlyArray<BuiltinSubagentView>
  readonly customProfiles: ReadonlyArray<CustomAgentProfile>
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleRows: number
  readonly inspecting: boolean
  readonly wizard: CreateAgentDraft
  readonly cwd: string
  readonly homeDir: string
  readonly notice?: string | undefined
}

export interface CreateAgentsModalOptions {
  readonly customProfiles?: ReadonlyArray<CustomAgentProfile> | undefined
  readonly builtins?: ReadonlyArray<BuiltinSubagentView> | undefined
  readonly cwd?: string | undefined
  readonly homeDir?: string | undefined
  readonly initialTab?: AgentsModalTabId | undefined
  readonly maxVisibleRows?: number | undefined
  readonly onCreateAgent?: ((payload: CreatedAgentPayload) => void) | undefined
  readonly onDeleteAgent?: ((profile: CustomAgentProfile) => void) | undefined
  readonly onClose?: ((result: AgentsModalResult | undefined) => void) | undefined
}

const AGENT_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/

export function validateAgentName(
  raw: string,
  existingNames: ReadonlySet<string>
): { readonly ok: true; readonly normalized: string } | { readonly ok: false; readonly error: string } {
  const normalized = raw.trim().toLowerCase()
  if (normalized.length === 0) {
    return { ok: false, error: "Agent name is required (lowercase letters, digits, '-' or '_')." }
  }
  if (!AGENT_NAME_RE.test(normalized)) {
    return {
      ok: false,
      error: "Name must match /^[a-z0-9][a-z0-9_-]{0,47}$/ (no spaces or uppercase)."
    }
  }
  if (existingNames.has(normalized)) {
    return { ok: false, error: `An agent named '${normalized}' already exists.` }
  }
  return { ok: true, normalized }
}

export function resolveNewAgentFilePath(
  name: string,
  scope: CreateAgentScope,
  cwd: string,
  homeDir: string
): string {
  if (scope === "project") {
    return path.join(cwd, ".agents", "agents", `${name}.md`)
  }
  return path.join(homeDir, ".openagents", "psionic-code", "agents", `${name}.md`)
}

export function serializeCustomAgentMarkdown(input: {
  readonly name: string
  readonly description: string
  readonly allowedTools: ReadonlyArray<string>
  readonly prompt: string
}): string {
  const safeDesc = input.description.replace(/"/g, '\\"')
  const toolsLine =
    input.allowedTools.length > 0 ? `allowed-tools: [${input.allowedTools.join(", ")}]` : ""
  const frontmatterLines = [
    "---",
    `name: ${input.name}`,
    `description: "${safeDesc}"`,
    ...(toolsLine ? [toolsLine] : []),
    "model: inherit",
    "---",
    "",
    input.prompt.trim(),
    ""
  ]
  return frontmatterLines.join("\n")
}

export function buildAgentsModalTabs(
  builtinCount: number,
  customCount: number
): ReadonlyArray<ModalTabSpec<AgentsModalTabId>> {
  return [
    { id: "all", label: "All", badge: String(builtinCount + customCount) },
    { id: "builtin", label: "Built-in", badge: String(builtinCount) },
    { id: "custom", label: "Custom", badge: String(customCount) },
    { id: "create", label: "+ Create" }
  ]
}

export function getVisibleAgentItems(state: AgentsModalState): ReadonlyArray<AgentListItem> {
  const builtinItems: ReadonlyArray<AgentListItem> = state.builtins.map((b) => ({
    kind: "builtin",
    name: b.name,
    description: b.description,
    tierLabel: "built-in",
    readOnly: b.readOnly,
    model: b.model,
    toolsSummary: b.allowedTools.join(", ")
  }))
  const customItems: ReadonlyArray<AgentListItem> = state.customProfiles.map((c) => ({
    kind: "custom",
    name: c.name,
    description: c.description,
    tierLabel: c.pluginName ? `plugin:${c.pluginName}` : c.tier,
    readOnly: (c.allowedTools ?? []).every((tool) => ["read", "list", "glob", "grep", "lsp"].includes(tool)) &&
      (c.allowedTools?.length ?? 0) > 0,
    model: c.model ?? "inherit (local Psionic)",
    toolsSummary:
      c.allowedTools && c.allowedTools.length > 0 ? c.allowedTools.join(", ") : "all tools",
    filePath: c.filePath,
    systemPrompt: c.systemPrompt
  }))

  switch (state.activeTabId) {
    case "builtin":
      return builtinItems
    case "custom":
      return customItems
    case "all":
    case "create":
      return [...builtinItems, ...customItems]
  }
}

function createInitialWizard(): CreateAgentDraft {
  return {
    stepIndex: 0,
    name: "",
    scope: "project",
    description: "",
    selectedTools: ["read", "list", "glob", "grep"],
    toolCursorIndex: 0,
    prompt: ""
  }
}

export function getAgentsModalHints(state: AgentsModalState): ReadonlyArray<ModalActionHint> {
  if (state.activeTabId === "create") {
    const step = CREATE_AGENT_WIZARD_STEPS[state.wizard.stepIndex] ?? "name"
    if (step === "tools") {
      return [
        { key: "↑↓", label: "tool" },
        { key: "Space", label: "toggle", emphasized: true },
        { key: "Enter", label: "next step" },
        { key: "Esc", label: "back" }
      ]
    }
    if (step === "scope") {
      return [
        { key: "←→/Space", label: "project/user", emphasized: true },
        { key: "Enter", label: "next step" },
        { key: "Esc", label: "back" }
      ]
    }
    if (step === "confirm") {
      return [
        { key: "Enter", label: "create agent", emphasized: true },
        { key: "Esc", label: "back" }
      ]
    }
    return [
      { key: "Enter", label: "next step", emphasized: true },
      { key: "Esc", label: state.wizard.stepIndex > 0 ? "prev step" : "close" }
    ]
  }

  return [
    { key: "Tab/←→", label: "tabs" },
    { key: "↑↓", label: "select" },
    { key: "Enter", label: state.inspecting ? "hide detail" : "inspect", emphasized: true },
    { key: "c", label: "new agent" },
    { key: "d", label: "delete custom" },
    { key: "Esc", label: "close" }
  ]
}

export class AgentsModalController {
  private state: AgentsModalState
  private readonly callbacks: CreateAgentsModalOptions

  constructor(options: CreateAgentsModalOptions = {}) {
    this.callbacks = options
    const builtins = options.builtins ?? BUILTIN_SUBAGENT_PROFILES
    const customProfiles = [...(options.customProfiles ?? [])]

    this.state = {
      activeTabId: options.initialTab ?? "all",
      tabs: buildAgentsModalTabs(builtins.length, customProfiles.length),
      builtins,
      customProfiles,
      selectedIndex: 0,
      scrollOffset: 0,
      maxVisibleRows: Math.max(4, options.maxVisibleRows ?? 10),
      inspecting: false,
      wizard: createInitialWizard(),
      cwd: options.cwd ?? process.cwd(),
      homeDir: options.homeDir ?? process.env["HOME"] ?? "/tmp"
    }
  }

  getState(): AgentsModalState {
    return this.state
  }

  getFrame(): TabbedModalFrame<AgentsModalTabId> {
    return {
      title: "Subagents",
      subtitle: `${this.state.builtins.length} built-in · ${this.state.customProfiles.length} custom`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: getAgentsModalHints(this.state),
      scrollOffset: this.state.scrollOffset
    }
  }

  private getExistingNames(): Set<string> {
    const names = new Set<string>()
    for (const b of this.state.builtins) names.add(b.name.toLowerCase())
    for (const c of this.state.customProfiles) names.add(c.name.toLowerCase())
    return names
  }

  private handleWizardKey(key: ModalKeyInput): ModalKeyResult<AgentsModalResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""
    const w = this.state.wizard
    const step = CREATE_AGENT_WIZARD_STEPS[w.stepIndex] ?? "name"

    if (name === "tab") {
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTabId, key.shift ? -1 : 1)
      this.state = { ...this.state, activeTabId: nextTab }
      return { handled: true, redraw: true }
    }

    if (name === "escape") {
      if (w.stepIndex > 0) {
        this.state = {
          ...this.state,
          wizard: { ...w, stepIndex: w.stepIndex - 1, validationError: undefined }
        }
        return { handled: true, redraw: true }
      }
      this.state = { ...this.state, activeTabId: "all", notice: "Cancelled Create-Agent wizard." }
      return { handled: true, redraw: true }
    }

    if (step === "name") {
      if (name === "return" || name === "kpenter") {
        const check = validateAgentName(w.name, this.getExistingNames())
        if (!check.ok) {
          this.state = { ...this.state, wizard: { ...w, validationError: check.error } }
          return { handled: true, redraw: true }
        }
        this.state = {
          ...this.state,
          wizard: { ...w, name: check.normalized, stepIndex: 1, validationError: undefined }
        }
        return { handled: true, redraw: true }
      }
      if (name === "backspace") {
        this.state = {
          ...this.state,
          wizard: { ...w, name: w.name.slice(0, -1), validationError: undefined }
        }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.state = {
          ...this.state,
          wizard: { ...w, name: w.name + seq, validationError: undefined }
        }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (step === "scope") {
      if (name === "left" || name === "right" || name === "space" || seq === " " || name === "up" || name === "down") {
        this.state = {
          ...this.state,
          wizard: { ...w, scope: w.scope === "project" ? "user" : "project" }
        }
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        this.state = { ...this.state, wizard: { ...w, stepIndex: 2, validationError: undefined } }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (step === "description") {
      if (name === "return" || name === "kpenter") {
        if (w.description.trim().length === 0) {
          this.state = {
            ...this.state,
            wizard: { ...w, validationError: "Description is required so the model knows when to delegate." }
          }
          return { handled: true, redraw: true }
        }
        this.state = { ...this.state, wizard: { ...w, stepIndex: 3, validationError: undefined } }
        return { handled: true, redraw: true }
      }
      if (name === "backspace") {
        this.state = {
          ...this.state,
          wizard: { ...w, description: w.description.slice(0, -1), validationError: undefined }
        }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.state = {
          ...this.state,
          wizard: { ...w, description: w.description + seq, validationError: undefined }
        }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (step === "tools") {
      const total = DEFAULT_SELECTABLE_AGENT_TOOLS.length
      if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
        this.state = {
          ...this.state,
          wizard: { ...w, toolCursorIndex: (w.toolCursorIndex - 1 + total) % total }
        }
        return { handled: true, redraw: true }
      }
      if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
        this.state = {
          ...this.state,
          wizard: { ...w, toolCursorIndex: (w.toolCursorIndex + 1) % total }
        }
        return { handled: true, redraw: true }
      }
      if (name === "space" || seq === " ") {
        const tool = DEFAULT_SELECTABLE_AGENT_TOOLS[w.toolCursorIndex]
        if (tool) {
          const exists = w.selectedTools.includes(tool)
          const nextTools = exists
            ? w.selectedTools.filter((tName) => tName !== tool)
            : [...w.selectedTools, tool]
          this.state = { ...this.state, wizard: { ...w, selectedTools: nextTools } }
        }
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        this.state = { ...this.state, wizard: { ...w, stepIndex: 4, validationError: undefined } }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (step === "prompt") {
      if (name === "return" || name === "kpenter") {
        if (w.prompt.trim().length === 0) {
          this.state = {
            ...this.state,
            wizard: { ...w, validationError: "System prompt instructions are required." }
          }
          return { handled: true, redraw: true }
        }
        this.state = { ...this.state, wizard: { ...w, stepIndex: 5, validationError: undefined } }
        return { handled: true, redraw: true }
      }
      if (name === "backspace") {
        this.state = {
          ...this.state,
          wizard: { ...w, prompt: w.prompt.slice(0, -1), validationError: undefined }
        }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.state = {
          ...this.state,
          wizard: { ...w, prompt: w.prompt + seq, validationError: undefined }
        }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // confirm step
    if (name === "return" || name === "kpenter") {
      const filePath = resolveNewAgentFilePath(w.name, w.scope, this.state.cwd, this.state.homeDir)
      const markdown = serializeCustomAgentMarkdown({
        name: w.name,
        description: w.description.trim(),
        allowedTools: w.selectedTools,
        prompt: w.prompt.trim()
      })
      const payload: CreatedAgentPayload = {
        name: w.name,
        scope: w.scope,
        filePath,
        description: w.description.trim(),
        allowedTools: [...w.selectedTools],
        prompt: w.prompt.trim(),
        markdown
      }
      const newProfile: CustomAgentProfile = {
        name: payload.name,
        description: payload.description,
        systemPrompt: payload.prompt,
        filePath: payload.filePath,
        realPath: payload.filePath,
        tier: payload.scope === "project" ? "project" : "user",
        allowedTools: payload.allowedTools,
        model: "inherit"
      }
      const nextCustom = [...this.state.customProfiles, newProfile]
      this.state = {
        ...this.state,
        customProfiles: nextCustom,
        tabs: buildAgentsModalTabs(this.state.builtins.length, nextCustom.length),
        activeTabId: "custom",
        selectedIndex: nextCustom.length - 1,
        wizard: createInitialWizard(),
        notice: `Created custom agent '${payload.name}' (${payload.filePath}).`
      }
      this.callbacks.onCreateAgent?.(payload)
      return { handled: true, close: true, result: { action: "created", agent: payload } }
    }

    return { handled: true, redraw: false }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<AgentsModalResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    if (key.ctrl && name === "c") {
      return { handled: true, close: true, result: { action: "close" } }
    }

    if (this.state.activeTabId === "create") {
      return this.handleWizardKey(key)
    }

    if (name === "escape") {
      if (this.state.inspecting) {
        this.state = { ...this.state, inspecting: false }
        return { handled: true, redraw: true }
      }
      return { handled: true, close: true, result: { action: "close" } }
    }

    if (name === "tab" || name === "left" || name === "right") {
      const dir: 1 | -1 = name === "left" || (name === "tab" && key.shift) ? -1 : 1
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTabId, dir)
      this.state = {
        ...this.state,
        activeTabId: nextTab,
        selectedIndex: 0,
        scrollOffset: 0,
        inspecting: false,
        notice: undefined
      }
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && seq === "c") {
      this.state = {
        ...this.state,
        activeTabId: "create",
        wizard: createInitialWizard(),
        notice: undefined
      }
      return { handled: true, redraw: true }
    }

    const items = getVisibleAgentItems(this.state)
    if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
      if (items.length > 0) {
        this.state = {
          ...this.state,
          selectedIndex: (this.state.selectedIndex - 1 + items.length) % items.length
        }
      }
      return { handled: true, redraw: true }
    }
    if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
      if (items.length > 0) {
        this.state = {
          ...this.state,
          selectedIndex: (this.state.selectedIndex + 1) % items.length
        }
      }
      return { handled: true, redraw: true }
    }

    const selected = items[this.state.selectedIndex]
    if (selected && (name === "return" || name === "kpenter")) {
      this.state = { ...this.state, inspecting: !this.state.inspecting }
      return { handled: true, redraw: true }
    }

    if (selected && !key.ctrl && !key.meta && seq === "d") {
      if (selected.kind !== "custom") {
        this.state = {
          ...this.state,
          notice: `Built-in subagent '${selected.name}' cannot be deleted.`
        }
        return { handled: true, redraw: true }
      }
      const profile = this.state.customProfiles.find((c) => c.name === selected.name)
      if (profile) {
        const nextCustom = this.state.customProfiles.filter((c) => c.name !== profile.name)
        this.state = {
          ...this.state,
          customProfiles: nextCustom,
          tabs: buildAgentsModalTabs(this.state.builtins.length, nextCustom.length),
          selectedIndex: Math.max(0, Math.min(this.state.selectedIndex, nextCustom.length - 1)),
          inspecting: false,
          notice: `Deleted custom agent '${profile.name}'.`
        }
        this.callbacks.onDeleteAgent?.(profile)
      }
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "agents-modal"
  ): ModalOverlayDescriptor<AgentsModalState, AgentsModalResult> {
    return {
      id,
      kind: "agents-modal",
      title: "Subagents",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => this.callbacks.onClose?.(result)
    }
  }
}

export function createAgentsModalDescriptor(
  options: CreateAgentsModalOptions & { readonly id?: string | undefined } = {}
): {
  readonly controller: AgentsModalController
  readonly descriptor: ModalOverlayDescriptor<AgentsModalState, AgentsModalResult>
} {
  const controller = new AgentsModalController(options)
  return {
    controller,
    descriptor: controller.toModalDescriptor(options.id)
  }
}

export function renderAgentsModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: AgentsModalState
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

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)("Subagents"))}  ${fg(theme.text.muted)(`${state.builtins.length} built-in · ${state.customProfiles.length} custom`)}`,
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

  const body = new BoxRenderable(renderer, {
    width: "100%",
    flexDirection: "column",
    border: true,
    borderStyle: "single",
    borderColor: theme.border.subtle,
    paddingLeft: 1,
    paddingRight: 1
  })

  if (state.activeTabId === "create") {
    const w = state.wizard
    const step = CREATE_AGENT_WIZARD_STEPS[w.stepIndex] ?? "name"
    body.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)(`Create-Agent Wizard — Step ${w.stepIndex + 1}/${CREATE_AGENT_WIZARD_STEPS.length}: ${step}`))}`,
        width: "100%",
        height: 1
      })
    )
    if (step === "name") {
      body.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.secondary)("Agent slug: ")}${bold(fg(theme.text.primary)(w.name))}${fg(theme.text.accent)("▌")}`,
          width: "100%",
          height: 1
        })
      )
    } else if (step === "scope") {
      const targetPath = resolveNewAgentFilePath(w.name || "agent", w.scope, state.cwd, state.homeDir)
      body.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.secondary)("Scope: ")}${bold(fg(theme.text.accent)(w.scope))}  ${fg(theme.text.muted)(targetPath)}`,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else if (step === "description") {
      body.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.secondary)("Description: ")}${fg(theme.text.primary)(w.description)}${fg(theme.text.accent)("▌")}`,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else if (step === "tools") {
      for (let i = 0; i < DEFAULT_SELECTABLE_AGENT_TOOLS.length; i += 1) {
        const tool = DEFAULT_SELECTABLE_AGENT_TOOLS[i]!
        const focused = i === w.toolCursorIndex
        const checked = w.selectedTools.includes(tool)
        const pointer = focused ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        body.add(
          new TextRenderable(renderer, {
            content: t`${fg(focused ? theme.text.accent : theme.text.muted)(pointer)}${fg(checked ? theme.feedback.success : theme.text.muted)(checked ? "[x]" : "[ ]")} ${fg(focused ? theme.text.primary : theme.text.secondary)(tool)}`,
            width: "100%",
            height: 1
          })
        )
      }
    } else if (step === "prompt") {
      body.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.secondary)("System prompt: ")}${fg(theme.text.primary)(w.prompt)}${fg(theme.text.accent)("▌")}`,
          width: "100%",
          wrapMode: "word"
        })
      )
    } else {
      const targetPath = resolveNewAgentFilePath(w.name, w.scope, state.cwd, state.homeDir)
      body.add(
        new TextRenderable(renderer, {
          content: `File: ${targetPath}`,
          fg: theme.text.muted,
          width: "100%",
          truncate: true
        })
      )
      body.add(
        new TextRenderable(renderer, {
          content: `Name: ${w.name} · Scope: ${w.scope} · Tools: ${w.selectedTools.join(", ") || "all"}`,
          fg: theme.text.primary,
          width: "100%",
          wrapMode: "word"
        })
      )
      body.add(
        new TextRenderable(renderer, {
          content: `Description: ${w.description}`,
          fg: theme.text.secondary,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
    if (w.validationError) {
      body.add(
        new TextRenderable(renderer, {
          content: w.validationError,
          fg: theme.feedback.error,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
  } else {
    const items = getVisibleAgentItems(state)
    if (items.length === 0) {
      body.add(
        new TextRenderable(renderer, {
          content: "No subagents in this category. Press 'c' to create a custom agent.",
          fg: theme.text.muted,
          width: "100%",
          height: 1
        })
      )
    } else {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!
        const selected = i === state.selectedIndex
        const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const roBadge = item.readOnly ? "read-only" : "read-write"
        body.add(
          new TextRenderable(renderer, {
            content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${bold(fg(selected ? theme.text.primary : theme.text.secondary)(item.name))} ${fg(theme.text.muted)(`[${item.tierLabel} · ${roBadge}]`)}${fg(theme.text.subtle)(" — ")}${fg(theme.text.secondary)(item.description)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
      const focused = items[state.selectedIndex]
      if (focused && state.inspecting) {
        body.add(
          new TextRenderable(renderer, {
            content: `  Model: ${focused.model} · Tools: ${focused.toolsSummary}`,
            fg: theme.text.muted,
            width: "100%",
            wrapMode: "word"
          })
        )
        if (focused.filePath) {
          body.add(
            new TextRenderable(renderer, {
              content: `  Path: ${focused.filePath}`,
              fg: theme.text.muted,
              width: "100%",
              truncate: true
            })
          )
        }
      }
    }
  }

  container.add(body)

  if (state.notice) {
    container.add(
      new TextRenderable(renderer, {
        content: state.notice,
        fg: theme.feedback.info,
        width: "100%",
        wrapMode: "word"
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(getAgentsModalHints(state)),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
