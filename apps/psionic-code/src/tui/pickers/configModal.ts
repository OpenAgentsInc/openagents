/**
 * Unified 3-Tab `/config` modal (`Status | Config | Usage`) with revert-on-Esc.
 */
import {
  BoxRenderable,
  StyledText,
  TextRenderable,
  bold,
  fg,
  t,
  type CliRenderer
} from "@opentui/core"
import type { AgentPermissionMode } from "../../chat/permissions.ts"
import type { ReasoningEffortProfile } from "../../chat/preferences.ts"
import { isWorkspaceTrustFeatureEnabled } from "../../features.ts"
import { isStrictLoopbackUrl } from "../../runtime/loopback.ts"
import { PSIONIC_GLYPHS, formatModelDisplayName } from "../layout.ts"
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
import { computeResumeWindow } from "../resumePicker.ts"
import type { PsionicThemeTokens, ThemePreferenceName } from "../theme.ts"
import { extractPickerPrintableChar } from "./corePickerAndOverlays.ts"
import {
  clearBoxChildren,
  computeCacheHitRate,
  truncateCols
} from "./pickerRendererAndSearch.ts"

export type ConfigModalTabId = "status" | "config" | "usage"

export type ConfigModalScope =
  | "session"
  | "localSettings"
  | "projectSettings"
  | "userSettings"

export const CONFIG_MODAL_SCOPES: ReadonlyArray<ConfigModalScope> = [
  "session",
  "localSettings",
  "projectSettings",
  "userSettings"
]

export type ConfigModalSettingId =
  | "theme"
  | "tuiScreenMode"
  | "permissionMode"
  | "reasoningEffort"
  | "verboseTranscript"
  | "showThinking"
  | "autoCompact"
  | "autoCompactThresholdPct"
  | "copyOnSelect"
  | "mouseCapture"
  | "osc8Hyperlinks"
  | "desktopNotifications"
  | "notificationChannel"
  | "tabProgressBar"
  | "dynamicWindowTitle"
  | "reduceMotion"
  | "showTokenSpeed"
  | "collapsedReadGroups"
  | "swarmSeeding"
  | "diffContextLines"
  | "defaultSubagentModel"
  | "statusLineCommand"

export type ConfigModalSettingValue = string | number | boolean

export interface ConfigModalValues {
  readonly theme: ThemePreferenceName
  readonly tuiScreenMode: "fullscreen" | "classic"
  readonly permissionMode: AgentPermissionMode
  readonly reasoningEffort: ReasoningEffortProfile
  readonly verboseTranscript: boolean
  readonly showThinking: boolean
  readonly autoCompact: boolean
  readonly autoCompactThresholdPct: number
  readonly copyOnSelect: boolean
  readonly mouseCapture: boolean
  readonly osc8Hyperlinks: boolean
  readonly desktopNotifications: boolean
  readonly notificationChannel:
    | "auto"
    | "iterm2"
    | "kitty"
    | "ghostty"
    | "terminal_bell"
    | "disabled"
  readonly tabProgressBar: boolean
  readonly dynamicWindowTitle: boolean
  readonly reduceMotion: boolean
  readonly showTokenSpeed: boolean
  readonly collapsedReadGroups: boolean
  readonly swarmSeeding: boolean
  readonly diffContextLines: number
  readonly defaultSubagentModel: string
  readonly statusLineCommand: string
}

export const DEFAULT_CONFIG_MODAL_VALUES: ConfigModalValues = {
  theme: "dark",
  tuiScreenMode: "fullscreen",
  permissionMode: "bypassPermissions",
  reasoningEffort: "auto",
  verboseTranscript: false,
  showThinking: true,
  autoCompact: true,
  autoCompactThresholdPct: 80,
  copyOnSelect: true,
  mouseCapture: true,
  osc8Hyperlinks: true,
  desktopNotifications: true,
  notificationChannel: "auto",
  tabProgressBar: true,
  dynamicWindowTitle: true,
  reduceMotion: false,
  showTokenSpeed: true,
  collapsedReadGroups: true,
  swarmSeeding: false,
  diffContextLines: 3,
  defaultSubagentModel: "inherit",
  statusLineCommand: ""
}

export type ConfigSettingControlKind = "boolean" | "enum" | "number" | "string"

export interface ConfigSettingDescriptor {
  readonly id: ConfigModalSettingId
  readonly label: string
  readonly category: "Appearance" | "Model & Reasoning" | "Editing & Safety" | "Terminal & HUD" | "Advanced"
  readonly kind: ConfigSettingControlKind
  readonly description: string
  readonly enumValues?: ReadonlyArray<string> | undefined
  readonly min?: number | undefined
  readonly max?: number | undefined
  readonly step?: number | undefined
  readonly placeholder?: string | undefined
}

export const CONFIG_MODAL_SETTINGS: ReadonlyArray<ConfigSettingDescriptor> = [
  {
    id: "theme",
    label: "Theme",
    category: "Appearance",
    kind: "enum",
    enumValues: [
      "dark",
      "light",
      "dark-daltonized",
      "light-daltonized",
      "dark-ansi",
      "light-ansi",
      "none",
      "auto"
    ],
    description: "Terminal color palette preset or auto-detect from terminal background."
  },
  {
    id: "tuiScreenMode",
    label: "Screen Mode",
    category: "Appearance",
    kind: "enum",
    enumValues: ["fullscreen", "classic"],
    description: "Alternate-screen fullscreen viewport vs classic scrollback footer."
  },
  {
    id: "reduceMotion",
    label: "Reduce Motion",
    category: "Appearance",
    kind: "boolean",
    description: "Disable spinner animations and pulsing indicators."
  },
  {
    id: "verboseTranscript",
    label: "Verbose Transcript",
    category: "Appearance",
    kind: "boolean",
    description: "Expand all thinking blocks, read bursts, and full tool outputs (Ctrl+O)."
  },
  {
    id: "showThinking",
    label: "Thinking Traces",
    category: "Appearance",
    kind: "boolean",
    description: "Render local model reasoning blocks inline in the transcript."
  },
  {
    id: "collapsedReadGroups",
    label: "Collapse Read Bursts",
    category: "Appearance",
    kind: "boolean",
    description: "Group consecutive read/glob/grep calls into a single expandable row."
  },
  {
    id: "diffContextLines",
    label: "Diff Context Lines",
    category: "Appearance",
    kind: "number",
    min: 0,
    max: 10,
    step: 1,
    description: "Number of unchanged surrounding context lines shown in Myers diffs."
  },
  {
    id: "reasoningEffort",
    label: "Reasoning Effort",
    category: "Model & Reasoning",
    kind: "enum",
    enumValues: ["auto", "off", "low", "medium", "high", "xhigh"],
    description: "Thinking budget for local Psionic reasoning models."
  },
  {
    id: "defaultSubagentModel",
    label: "Subagent Model",
    category: "Model & Reasoning",
    kind: "string",
    placeholder: "inherit or local/pq4a",
    description: "Default local Psionic model used when spawning background subagents."
  },
  {
    id: "autoCompact",
    label: "Auto-Compact",
    category: "Model & Reasoning",
    kind: "boolean",
    description: "Automatically compact older turns when approaching context window limit."
  },
  {
    id: "autoCompactThresholdPct",
    label: "Auto-Compact Threshold %",
    category: "Model & Reasoning",
    kind: "number",
    min: 50,
    max: 95,
    step: 5,
    description: "Context window percentage that triggers automatic compaction."
  },
  {
    id: "permissionMode",
    label: "Permission Mode",
    category: "Editing & Safety",
    kind: "enum",
    enumValues: [
      "auto",
      "ask",
      "manual",
      "acceptEdits",
      "dontAsk",
      "bypassPermissions"
    ],
    description: "Tool approval policy for file mutations and shell execution."
  },
  {
    id: "copyOnSelect",
    label: "Copy on Select",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Automatically copy alt-screen mouse text selection to clipboard."
  },
  {
    id: "mouseCapture",
    label: "Mouse Capture",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Enable terminal wheel scrolling and click-to-focus inside overlays."
  },
  {
    id: "osc8Hyperlinks",
    label: "OSC 8 Hyperlinks",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Render clickable file path and URL hyperlinks in supported terminals."
  },
  {
    id: "desktopNotifications",
    label: "Desktop Notifications",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Notify when blurred on approval requests or long turn completions."
  },
  {
    id: "notificationChannel",
    label: "Notification Channel",
    category: "Terminal & HUD",
    kind: "enum",
    enumValues: ["auto", "iterm2", "kitty", "ghostty", "terminal_bell", "disabled"],
    description: "Terminal notification protocol (OSC 9 / 99 / 777 / BEL)."
  },
  {
    id: "tabProgressBar",
    label: "Tab Progress Bar",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Emit OSC 9;4 native terminal tab progress indicators during turns."
  },
  {
    id: "dynamicWindowTitle",
    label: "Dynamic Tab Title",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Update OSC 0 terminal title with busy spinner, idle glyph, and approval alerts."
  },
  {
    id: "showTokenSpeed",
    label: "Show Token Speed",
    category: "Terminal & HUD",
    kind: "boolean",
    description: "Display live local decode tok/s and prompt cache hit rate in footer HUD."
  },
  {
    id: "statusLineCommand",
    label: "Status Line Command",
    category: "Advanced",
    kind: "string",
    placeholder: "e.g. ./scripts/status.sh",
    description: "Optional trust-gated shell command rendering a custom 1-row HUD line."
  },
  {
    id: "swarmSeeding",
    label: "Swarm Model Seeding",
    category: "Advanced",
    kind: "boolean",
    description: "Opt-in P2P seeding of installed local Psionic model packs."
  }
]

export interface ConfigModalStatusInfo {
  readonly version: string
  readonly sessionId: string
  readonly cwd: string
  readonly model: string
  readonly provider: string
  readonly endpoint: string
  readonly endpointHealthy?: boolean | undefined
  readonly mode?: "local" | "cloud" | "auto" | undefined
  readonly gitBranch?: string | undefined
  readonly worktreeName?: string | undefined
  readonly permissionMode: AgentPermissionMode
  readonly mcpConnectedCount?: number | undefined
  readonly mcpTotalCount?: number | undefined
  readonly activeSkillsCount?: number | undefined
  readonly workspaceTrusted?: boolean | undefined
}

export interface LocalModelUsageEntry {
  readonly model: string
  readonly provider?: string | undefined
  readonly turns: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens: number
  readonly avgTokensPerSec?: number | undefined
}

export interface ConfigModalUsageInfo {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens: number
  readonly reasoningTokens?: number | undefined
  readonly turns: number
  readonly toolCalls: number
  readonly subagentRuns?: number | undefined
  readonly sessionDurationMs: number
  readonly inferenceDurationMs?: number | undefined
  readonly avgTokensPerSec?: number | undefined
  readonly peakTokensPerSec?: number | undefined
  readonly contextUsedTokens?: number | undefined
  readonly contextWindowTokens?: number | undefined
  readonly models: ReadonlyArray<LocalModelUsageEntry>
}

export interface ConfigModalState {
  readonly activeTab: ConfigModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<ConfigModalTabId>>
  readonly scope: ConfigModalScope
  readonly initialValues: ConfigModalValues
  readonly draftValues: ConfigModalValues
  readonly settings: ReadonlyArray<ConfigSettingDescriptor>
  readonly selectedIndex: number
  readonly scrollOffset: number
  readonly maxVisibleRows: number
  readonly searchMode: boolean
  readonly searchQuery: string
  readonly editingSettingId?: ConfigModalSettingId | undefined
  readonly editBuffer: string
  readonly statusInfo: ConfigModalStatusInfo
  readonly usageInfo: ConfigModalUsageInfo
  readonly notice?: string | undefined
}

export interface ConfigModalResult {
  readonly applied: boolean
  readonly reverted: boolean
  readonly scope: ConfigModalScope
  readonly values: ConfigModalValues
  readonly changes: Partial<Record<ConfigModalSettingId, ConfigModalSettingValue>>
}

export interface CreateConfigModalOptions {
  readonly initialTab?: ConfigModalTabId | undefined
  readonly scope?: ConfigModalScope | undefined
  readonly values?: Partial<ConfigModalValues> | undefined
  readonly statusInfo: ConfigModalStatusInfo
  readonly usageInfo: ConfigModalUsageInfo
  readonly maxVisibleRows?: number | undefined
  readonly onPreviewChange?:
    | ((key: ConfigModalSettingId, value: ConfigModalSettingValue, draft: ConfigModalValues) => void)
    | undefined
  readonly onRevert?: ((restored: ConfigModalValues) => void) | undefined
  readonly onChange?: (() => void) | undefined
  readonly onResolve?: ((result: ConfigModalResult) => void) | undefined
}

export function formatConfigDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

export function diffConfigModalValues(
  initial: ConfigModalValues,
  draft: ConfigModalValues
): Partial<Record<ConfigModalSettingId, ConfigModalSettingValue>> {
  const changes: Partial<Record<ConfigModalSettingId, ConfigModalSettingValue>> = {}
  for (const desc of CONFIG_MODAL_SETTINGS) {
    if (initial[desc.id] !== draft[desc.id]) {
      changes[desc.id] = draft[desc.id]
    }
  }
  return changes
}

export function filterConfigSettings(
  settings: ReadonlyArray<ConfigSettingDescriptor>,
  query: string
): ReadonlyArray<ConfigSettingDescriptor> {
  const trimmed = query.trim().toLowerCase()
  if (trimmed.length === 0) return settings
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  return settings.filter((s) => {
    const hay = `${s.id} ${s.label} ${s.category} ${s.description}`.toLowerCase()
    return tokens.every((tok) => hay.includes(tok))
  })
}

export function isCloudStatusInfo(info: ConfigModalStatusInfo): boolean {
  if (info.mode === "cloud") return true
  if (info.mode === "local") return false
  const provider = info.provider.trim().toLowerCase()
  if (provider === "openagents" || provider.includes("cloud")) return true
  const endpoint = info.endpoint.trim()
  if (endpoint.length > 0 && !isStrictLoopbackUrl(endpoint)) return true
  return false
}

export function buildStatusModalRows(
  info: ConfigModalStatusInfo
): ReadonlyArray<readonly [string, string]> {
  const isCloud = isCloudStatusInfo(info)
  return [
    ["Version", `Psionic Code ${info.version}`],
    ["Mode", isCloud ? "cloud (OpenAgents Cloud)" : "local (Psionic)"],
    ["Model", `${formatModelDisplayName({ model: info.model, provider: info.provider })} (${info.model})`],
    [
      isCloud ? "Cloud Endpoint" : "Local Endpoint",
      `${info.endpoint}${info.endpointHealthy === false ? " (offline)" : " (live)"}`
    ],
    ["Session", info.sessionId],
    ["Directory", info.cwd],
    ...(info.gitBranch ? [["Git Branch", info.gitBranch] as const] : []),
    ...(info.worktreeName ? [["Worktree", info.worktreeName] as const] : []),
    ["Permissions", info.permissionMode],
    ...(isWorkspaceTrustFeatureEnabled()
      ? ([
          [
            "Workspace Trust",
            info.workspaceTrusted === false ? "untrusted (restricted)" : "trusted"
          ]
        ] as const)
      : []),
    [
      "MCP Servers",
      info.mcpTotalCount !== undefined
        ? `${info.mcpConnectedCount ?? 0}/${info.mcpTotalCount} connected`
        : "0 configured"
    ],
    ["Skills", `${info.activeSkillsCount ?? 0} skills`]
  ]
}

function buildConfigModalTabs(
  dirtyCount: number,
  usageInfo: ConfigModalUsageInfo,
  isCloud: boolean
): ReadonlyArray<ModalTabSpec<ConfigModalTabId>> {
  const totalTokens = usageInfo.inputTokens + usageInfo.outputTokens
  return [
    { id: "status", label: "Status" },
    {
      id: "config",
      label: "Config",
      ...(dirtyCount > 0 ? { badge: `${dirtyCount}*` } : { badge: String(CONFIG_MODAL_SETTINGS.length) })
    },
    {
      id: "usage",
      label: "Usage",
      badge: totalTokens > 0 ? `${Math.round(totalTokens / 1000)}k tok` : isCloud ? "cloud" : "local"
    }
  ]
}

export function createConfigModalState(options: CreateConfigModalOptions): ConfigModalState {
  const merged: ConfigModalValues = {
    ...DEFAULT_CONFIG_MODAL_VALUES,
    ...(options.values ?? {})
  }
  return {
    activeTab: options.initialTab ?? "config",
    tabs: buildConfigModalTabs(0, options.usageInfo, isCloudStatusInfo(options.statusInfo)),
    scope: options.scope ?? "userSettings",
    initialValues: { ...merged },
    draftValues: { ...merged },
    settings: CONFIG_MODAL_SETTINGS,
    selectedIndex: 0,
    scrollOffset: 0,
    maxVisibleRows: Math.max(4, options.maxVisibleRows ?? 12),
    searchMode: false,
    searchQuery: "",
    editingSettingId: undefined,
    editBuffer: "",
    statusInfo: options.statusInfo,
    usageInfo: options.usageInfo,
    notice: undefined
  }
}

function setConfigDraftValue<K extends ConfigModalSettingId>(
  draft: ConfigModalValues,
  key: K,
  value: ConfigModalValues[K]
): ConfigModalValues {
  return { ...draft, [key]: value }
}

const CONFIG_MODAL_HINTS: ReadonlyArray<ModalActionHint> = [
  { key: "Tab", label: "switch tab" },
  { key: "↑/↓", label: "move" },
  { key: "Space/Enter", label: "toggle/edit" },
  { key: "Ctrl+S", label: "save", emphasized: true },
  { key: "Esc", label: "revert & close" }
]

export class ConfigModalController {
  private state: ConfigModalState
  private readonly onPreviewChange?:
    | ((key: ConfigModalSettingId, value: ConfigModalSettingValue, draft: ConfigModalValues) => void)
    | undefined
  private readonly onRevert?: ((restored: ConfigModalValues) => void) | undefined
  private readonly onChange?: (() => void) | undefined
  private readonly onResolve?: ((result: ConfigModalResult) => void) | undefined

  constructor(options: CreateConfigModalOptions) {
    this.state = createConfigModalState(options)
    this.onPreviewChange = options.onPreviewChange
    this.onRevert = options.onRevert
    this.onChange = options.onChange
    this.onResolve = options.onResolve
  }

  getState(): ConfigModalState {
    return this.state
  }

  getDirtyChanges(): Partial<Record<ConfigModalSettingId, ConfigModalSettingValue>> {
    return diffConfigModalValues(this.state.initialValues, this.state.draftValues)
  }

  getFilteredSettings(): ReadonlyArray<ConfigSettingDescriptor> {
    return filterConfigSettings(this.state.settings, this.state.searchQuery)
  }

  getTabbedFrame(): TabbedModalFrame<ConfigModalTabId> {
    const dirtyCount = Object.keys(this.getDirtyChanges()).length
    const isCloud = isCloudStatusInfo(this.state.statusInfo)
    return {
      title: "Psionic Code Settings",
      subtitle:
        this.state.activeTab === "config"
          ? `Scope: ${this.state.scope}${dirtyCount > 0 ? ` · ${dirtyCount} unsaved change${dirtyCount === 1 ? "" : "s"}` : ""}`
          : this.state.activeTab === "usage"
            ? isCloud
              ? "OpenAgents Cloud inference telemetry"
              : "Local Psionic inference telemetry"
            : `${this.state.statusInfo.model} · ${isCloud ? "OpenAgents Cloud" : "local Psionic"}`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTab,
      hints: CONFIG_MODAL_HINTS,
      scrollOffset: this.state.scrollOffset
    }
  }

  setMaxVisibleRows(rows: number): void {
    this.state = { ...this.state, maxVisibleRows: Math.max(4, rows) }
  }

  private refreshTabs(nextDraft: ConfigModalValues): ReadonlyArray<ModalTabSpec<ConfigModalTabId>> {
    const dirtyCount = Object.keys(diffConfigModalValues(this.state.initialValues, nextDraft)).length
    return buildConfigModalTabs(dirtyCount, this.state.usageInfo, isCloudStatusInfo(this.state.statusInfo))
  }

  private applyDraftMutation(
    id: ConfigModalSettingId,
    nextValue: ConfigModalSettingValue,
    notice?: string
  ): void {
    const nextDraft = setConfigDraftValue(
      this.state.draftValues,
      id,
      nextValue as ConfigModalValues[typeof id]
    )
    this.state = {
      ...this.state,
      draftValues: nextDraft,
      tabs: this.refreshTabs(nextDraft),
      notice
    }
    this.onPreviewChange?.(id, nextValue, nextDraft)
    this.onChange?.()
  }

  private cycleSetting(desc: ConfigSettingDescriptor, direction: 1 | -1): void {
    const current = this.state.draftValues[desc.id]
    if (desc.kind === "boolean") {
      this.applyDraftMutation(desc.id, !Boolean(current))
      return
    }
    if (desc.kind === "enum" && desc.enumValues && desc.enumValues.length > 0) {
      const idx = desc.enumValues.indexOf(String(current))
      const safeIdx = idx >= 0 ? idx : 0
      const next = desc.enumValues[(safeIdx + direction + desc.enumValues.length) % desc.enumValues.length]!
      this.applyDraftMutation(desc.id, next)
      return
    }
    if (desc.kind === "number") {
      const step = desc.step ?? 1
      const min = desc.min ?? 0
      const max = desc.max ?? 100
      const nextNum = Math.max(min, Math.min(max, Number(current) + direction * step))
      this.applyDraftMutation(desc.id, nextNum)
      return
    }
    if (desc.kind === "string") {
      this.state = {
        ...this.state,
        editingSettingId: desc.id,
        editBuffer: String(current ?? ""),
        notice: `Editing ${desc.label} (Enter save · Esc cancel)`
      }
      this.onChange?.()
    }
  }

  private commitAndClose(): ModalKeyResult<ConfigModalResult> {
    const changes = this.getDirtyChanges()
    const result: ConfigModalResult = {
      applied: true,
      reverted: false,
      scope: this.state.scope,
      values: this.state.draftValues,
      changes
    }
    this.onResolve?.(result)
    return { handled: true, close: true, result }
  }

  private revertAndClose(): ModalKeyResult<ConfigModalResult> {
    const hadChanges = Object.keys(this.getDirtyChanges()).length > 0
    const restored = { ...this.state.initialValues }
    this.state = {
      ...this.state,
      draftValues: restored,
      tabs: buildConfigModalTabs(0, this.state.usageInfo, isCloudStatusInfo(this.state.statusInfo)),
      editingSettingId: undefined,
      editBuffer: "",
      notice: hadChanges ? "Reverted unsaved changes" : undefined
    }
    if (hadChanges) {
      this.onRevert?.(restored)
    }
    const result: ConfigModalResult = {
      applied: false,
      reverted: hadChanges,
      scope: this.state.scope,
      values: restored,
      changes: {}
    }
    this.onResolve?.(result)
    return { handled: true, close: true, result }
  }

  private moveSelection(target: number): void {
    const filtered = this.getFilteredSettings()
    const win = computeResumeWindow(
      filtered.length,
      target,
      this.state.scrollOffset,
      this.state.maxVisibleRows
    )
    this.state = {
      ...this.state,
      selectedIndex: win.selectedIndex,
      scrollOffset: win.scrollOffset,
      notice: undefined
    }
    this.onChange?.()
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<ConfigModalResult> {
    const name = key.name ?? ""

    // Ctrl+C always reverts unsaved edits and closes safely
    if (key.ctrl && name === "c") {
      return this.revertAndClose()
    }

    // Inline string/number editor mode
    if (this.state.editingSettingId !== undefined) {
      const desc = this.state.settings.find((s) => s.id === this.state.editingSettingId)
      if (name === "escape") {
        this.state = {
          ...this.state,
          editingSettingId: undefined,
          editBuffer: "",
          notice: "Edit cancelled"
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        if (desc) {
          if (desc.kind === "number") {
            const parsed = Number(this.state.editBuffer.trim())
            const min = desc.min ?? 0
            const max = desc.max ?? 100
            if (!Number.isFinite(parsed)) {
              this.state = { ...this.state, notice: `Enter a number between ${min} and ${max}` }
              this.onChange?.()
              return { handled: true, redraw: true }
            }
            const clamped = Math.max(min, Math.min(max, Math.round(parsed)))
            this.state = { ...this.state, editingSettingId: undefined, editBuffer: "" }
            this.applyDraftMutation(desc.id, clamped, `Updated ${desc.label} = ${clamped}`)
          } else {
            const trimmed = this.state.editBuffer.trim()
            this.state = { ...this.state, editingSettingId: undefined, editBuffer: "" }
            this.applyDraftMutation(desc.id, trimmed, `Updated ${desc.label}`)
          }
        }
        return { handled: true, redraw: true }
      }
      if (name === "backspace" || name === "delete") {
        this.state = { ...this.state, editBuffer: this.state.editBuffer.slice(0, -1) }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (key.ctrl && name === "u") {
        this.state = { ...this.state, editBuffer: "" }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      const ch = extractPickerPrintableChar(key)
      if (ch !== undefined) {
        this.state = { ...this.state, editBuffer: this.state.editBuffer + ch }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Inline search mode in Config tab
    if (this.state.searchMode) {
      if (name === "escape") {
        this.state = {
          ...this.state,
          searchMode: false,
          searchQuery: "",
          selectedIndex: 0,
          scrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        this.state = { ...this.state, searchMode: false }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "backspace" || name === "delete") {
        this.state = {
          ...this.state,
          searchQuery: this.state.searchQuery.slice(0, -1),
          selectedIndex: 0,
          scrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (key.ctrl && name === "u") {
        this.state = { ...this.state, searchQuery: "", selectedIndex: 0, scrollOffset: 0 }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      const ch = extractPickerPrintableChar(key)
      if (ch !== undefined) {
        this.state = {
          ...this.state,
          searchQuery: this.state.searchQuery + ch,
          selectedIndex: 0,
          scrollOffset: 0
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Save & commit (`Ctrl+S` or `Ctrl+Return`)
    if (key.ctrl && (name === "s" || name === "return")) {
      return this.commitAndClose()
    }

    // Esc: clear filter first if active, otherwise revert snapshot & close
    if (name === "escape") {
      if (this.state.searchQuery.length > 0) {
        this.state = { ...this.state, searchQuery: "", selectedIndex: 0, scrollOffset: 0 }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      return this.revertAndClose()
    }

    // Tab switching (`Tab`, `Shift+Tab`, `1`/`2`/`3`)
    if (name === "tab") {
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTab, key.shift ? -1 : 1)
      this.state = { ...this.state, activeTab: nextTab, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && (key.sequence === "1" || key.sequence === "2" || key.sequence === "3")) {
      const tabByNum: Record<string, ConfigModalTabId> = {
        "1": "status",
        "2": "config",
        "3": "usage"
      }
      const nextTab = tabByNum[key.sequence]!
      this.state = { ...this.state, activeTab: nextTab, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    // Non-config tabs: Left/Right switches tabs, Enter closes cleanly
    if (this.state.activeTab !== "config") {
      if (name === "left" || name === "right") {
        const nextTab = cycleModalTab(
          this.state.tabs,
          this.state.activeTab,
          name === "right" ? 1 : -1
        )
        this.state = { ...this.state, activeTab: nextTab, notice: undefined }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        return this.commitAndClose()
      }
      return { handled: true, redraw: false }
    }

    // Config tab controls
    const filtered = this.getFilteredSettings()
    const focused = filtered[this.state.selectedIndex]

    if (name === "down" || (key.ctrl && name === "n") || (!key.ctrl && !key.meta && key.sequence === "j")) {
      this.moveSelection(this.state.selectedIndex + 1)
      return { handled: true, redraw: true }
    }
    if (name === "up" || (key.ctrl && name === "p") || (!key.ctrl && !key.meta && key.sequence === "k")) {
      this.moveSelection(this.state.selectedIndex - 1)
      return { handled: true, redraw: true }
    }
    if (name === "pagedown") {
      this.moveSelection(this.state.selectedIndex + this.state.maxVisibleRows)
      return { handled: true, redraw: true }
    }
    if (name === "pageup") {
      this.moveSelection(this.state.selectedIndex - this.state.maxVisibleRows)
      return { handled: true, redraw: true }
    }
    if (name === "home") {
      this.moveSelection(0)
      return { handled: true, redraw: true }
    }
    if (name === "end") {
      this.moveSelection(Math.max(0, filtered.length - 1))
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && key.sequence === "/") {
      this.state = { ...this.state, searchMode: true, notice: undefined }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && key.sequence === "s") {
      const idx = CONFIG_MODAL_SCOPES.indexOf(this.state.scope)
      const nextScope = CONFIG_MODAL_SCOPES[(idx + 1) % CONFIG_MODAL_SCOPES.length]!
      this.state = { ...this.state, scope: nextScope, notice: `Target scope: ${nextScope}` }
      this.onChange?.()
      return { handled: true, redraw: true }
    }

    if (!key.ctrl && !key.meta && key.sequence === "r" && focused) {
      const defVal = DEFAULT_CONFIG_MODAL_VALUES[focused.id]
      this.applyDraftMutation(focused.id, defVal, `Reset ${focused.label} to default`)
      return { handled: true, redraw: true }
    }

    if ((name === "left" || name === "right") && focused) {
      this.cycleSetting(focused, name === "right" ? 1 : -1)
      return { handled: true, redraw: true }
    }

    if ((name === "space" || name === "return" || name === "kpenter") && focused) {
      if (focused.kind === "number" && (name === "return" || name === "kpenter")) {
        this.state = {
          ...this.state,
          editingSettingId: focused.id,
          editBuffer: String(this.state.draftValues[focused.id]),
          notice: `Editing ${focused.label} (${focused.min ?? 0}–${focused.max ?? 100})`
        }
        this.onChange?.()
        return { handled: true, redraw: true }
      }
      this.cycleSetting(focused, 1)
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }
}

export function createConfigModalDescriptor(
  options: CreateConfigModalOptions
): {
  readonly controller: ConfigModalController
  readonly descriptor: ModalOverlayDescriptor<ConfigModalState, ConfigModalResult>
} {
  const controller = new ConfigModalController(options)
  const descriptor: ModalOverlayDescriptor<ConfigModalState, ConfigModalResult> = {
    id: "config-modal",
    kind: "config",
    title: "Psionic Code Settings",
    priority: "modal",
    dismissible: true,
    getState: () => controller.getState(),
    handleKey: (key) => controller.handleKey(key),
    onResize: (_cols, rows) => {
      controller.setMaxVisibleRows(Math.max(4, rows - 13))
    }
  }
  return { controller, descriptor }
}

export interface RenderConfigModalOptions {
  readonly controller: ConfigModalController
  readonly viewportWidth: number
  readonly viewportHeight: number
}

function formatConfigSettingValue(val: ConfigModalSettingValue): string {
  if (typeof val === "boolean") return val ? "on" : "off"
  const s = String(val)
  return s.length > 0 ? s : "(unset)"
}

export function renderConfigModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  options: RenderConfigModalOptions
): void {
  clearBoxChildren(container)
  const state = options.controller.getState()
  const frame = options.controller.getTabbedFrame()
  const contentWidth = Math.max(30, options.viewportWidth - 2)

  // Top divider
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

  // Title + Tabs header
  const tabRow = new BoxRenderable(renderer, {
    width: "100%",
    height: 1,
    flexShrink: 0,
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 2
  })
  const tabLabelParts = frame.tabs.map((tab) => {
    const badge = tab.badge ? ` (${tab.badge})` : ""
    const label = `${tab.label}${badge}`
    return tab.id === frame.activeTabId
      ? bold(fg(theme.text.accent)(`[ ${label} ]`))
      : fg(theme.text.muted)(`  ${label}  `)
  })
  tabRow.add(
    new TextRenderable(renderer, {
      content: new StyledText([
        bold(fg(theme.text.primary)(`${frame.title}  `)),
        ...tabLabelParts
      ]),
      flexGrow: 1,
      height: 1,
      truncate: true
    })
  )
  if (frame.subtitle) {
    tabRow.add(
      new TextRenderable(renderer, {
        content: truncateCols(frame.subtitle, Math.max(16, Math.floor(contentWidth * 0.4))),
        fg: theme.text.muted,
        flexShrink: 0,
        height: 1
      })
    )
  }
  container.add(tabRow)

  const bodyBox = new BoxRenderable(renderer, {
    width: "100%",
    flexGrow: 1,
    flexDirection: "column",
    marginTop: 1,
    paddingLeft: 1,
    paddingRight: 1
  })

  if (state.activeTab === "status") {
    const rows = buildStatusModalRows(state.statusInfo)
    for (const [label, val] of rows) {
      bodyBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.muted)(`${label.padEnd(18)}`)} ${fg(theme.text.primary)(truncateCols(val, Math.max(16, contentWidth - 22)))}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  } else if (state.activeTab === "usage") {
    const u = state.usageInfo
    const isCloud = isCloudStatusInfo(state.statusInfo)
    const totalTokens = u.inputTokens + u.outputTokens
    const cacheRate = computeCacheHitRate(u.inputTokens, u.cachedInputTokens)
    const cacheLabel = cacheRate !== undefined ? `${Math.round(cacheRate * 100)}%` : "0%"
    const ctxPct =
      u.contextWindowTokens && u.contextWindowTokens > 0 && u.contextUsedTokens !== undefined
        ? `${Math.min(100, Math.round((u.contextUsedTokens / u.contextWindowTokens) * 100))}% (${u.contextUsedTokens.toLocaleString("en-US")} / ${u.contextWindowTokens.toLocaleString("en-US")})`
        : "n/a"
    const summaryRows: ReadonlyArray<readonly [string, string]> = [
      ["Input Tokens", u.inputTokens.toLocaleString("en-US")],
      ["Output Tokens", u.outputTokens.toLocaleString("en-US")],
      ["Cached Prompt", `${u.cachedInputTokens.toLocaleString("en-US")} (${cacheLabel} cache hit)`],
      ...(u.reasoningTokens !== undefined
        ? [["Reasoning Tokens", u.reasoningTokens.toLocaleString("en-US")] as const]
        : []),
      ["Total Tokens", totalTokens.toLocaleString("en-US")],
      ["Context Window", ctxPct],
      ["Session Duration", formatConfigDuration(u.sessionDurationMs)],
      ...(u.inferenceDurationMs !== undefined
        ? [["Inference Time", formatConfigDuration(u.inferenceDurationMs)] as const]
        : []),
      [
        isCloud ? "Throughput" : "Local Throughput",
        u.avgTokensPerSec !== undefined
          ? `${u.avgTokensPerSec.toFixed(1)} tok/s avg${u.peakTokensPerSec !== undefined ? ` · ${u.peakTokensPerSec.toFixed(1)} tok/s peak` : ""}`
          : "n/a"
      ],
      ["Turns / Tools", `${u.turns} turns · ${u.toolCalls} tool calls${u.subagentRuns ? ` · ${u.subagentRuns} subagents` : ""}`]
    ]
    for (const [label, val] of summaryRows) {
      bodyBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.muted)(`${label.padEnd(18)}`)} ${fg(theme.text.primary)(val)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    if (u.models.length > 0) {
      bodyBox.add(
        new TextRenderable(renderer, {
          content: new StyledText([bold(fg(theme.text.accent)(isCloud ? "Models" : "Local Models"))]),
          width: "100%",
          height: 1,
          marginTop: 1
        })
      )
      for (const m of u.models.slice(0, 6)) {
        const mCache = computeCacheHitRate(m.inputTokens, m.cachedInputTokens)
        const mSpeed = m.avgTokensPerSec !== undefined ? ` · ${m.avgTokensPerSec.toFixed(1)} tok/s` : ""
        const line = `${m.model} · ${m.turns}t · in ${m.inputTokens.toLocaleString("en-US")} / out ${m.outputTokens.toLocaleString("en-US")}${mCache !== undefined ? ` · cache ${Math.round(mCache * 100)}%` : ""}${mSpeed}`
        bodyBox.add(
          new TextRenderable(renderer, {
            content: `  ${truncateCols(line, Math.max(20, contentWidth - 4))}`,
            fg: theme.text.secondary,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  } else {
    // Config tab
    if (state.searchMode || state.searchQuery.length > 0) {
      bodyBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(theme.text.accent)("/ ")}${fg(theme.text.primary)(state.searchQuery)}${state.searchMode ? fg(theme.text.accent)("▏") : fg(theme.text.muted)(" (/ to edit)")}`,
          width: "100%",
          height: 1,
          marginBottom: 1
        })
      )
    }

    const filtered = options.controller.getFilteredSettings()
    const visible = Math.max(4, Math.min(state.maxVisibleRows, options.viewportHeight - 11))
    const win = computeResumeWindow(filtered.length, state.selectedIndex, state.scrollOffset, visible)
    const end = Math.min(filtered.length, win.scrollOffset + visible)

    for (let i = win.scrollOffset; i < end; i += 1) {
      const desc = filtered[i]!
      const isSelected = i === win.selectedIndex
      const isEditing = state.editingSettingId === desc.id
      const isDirty = state.initialValues[desc.id] !== state.draftValues[desc.id]
      const valStr = isEditing
        ? `${state.editBuffer}▏`
        : formatConfigSettingValue(state.draftValues[desc.id])
      const prefix = isSelected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const dirtyTag = isDirty ? "*" : " "
      bodyBox.add(
        new TextRenderable(renderer, {
          content: t`${fg(isSelected ? theme.text.accent : theme.text.muted)(prefix)}${isSelected ? bold(fg(theme.text.primary)(desc.label.padEnd(24))) : fg(theme.text.secondary)(desc.label.padEnd(24))} ${fg(isDirty ? theme.feedback.warning : theme.text.accent)(`${valStr}${dirtyTag}`)} ${fg(theme.text.subtle)(`[${desc.category}]`)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }

    const focused = filtered[win.selectedIndex]
    if (focused) {
      bodyBox.add(
        new TextRenderable(renderer, {
          content: truncateCols(focused.description, Math.max(20, contentWidth - 2)),
          fg: theme.text.muted,
          width: "100%",
          height: 1,
          marginTop: 1,
          truncate: true
        })
      )
    }
  }

  container.add(bodyBox)

  if (state.notice) {
    container.add(
      new TextRenderable(renderer, {
        content: `  ${state.notice}`,
        fg: theme.feedback.warning,
        width: "100%",
        height: 1,
        flexShrink: 0,
        truncate: true
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: `  ${formatModalActionHints(frame.hints)}`,
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      flexShrink: 0,
      marginTop: 1,
      truncate: true
    })
  )
}
