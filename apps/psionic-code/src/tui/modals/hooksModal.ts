/**
 * Layer 7 — Tabbed `/hooks` Interactive Lifecycle Hook Manager Modal.
 *
 * Built on `TabbedModalFrame` & `ModalOverlayDescriptor` from `modalPrimitives.ts`.
 * Covers all 27 `HOOK_EVENT_NAMES` (`CORE_HOOK_EVENT_NAMES` + `EXTENDED_HOOK_EVENT_NAMES`),
 * full CRUD (add / edit / delete) for `command`, `http`, `prompt`, and `agent` hooks,
 * and zero-side-effect dry-run preview powered directly by `dryRunHooks()`.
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
  HOOK_EVENT_NAMES,
  dryRunHooks,
  type HookBackendType,
  type HookConfigSource,
  type HookDefinition,
  type HookDryRunReport,
  type HookEventName,
  type HookEventPayload,
  type HookFailurePolicy
} from "../../hooks/schema.ts"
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

export type HooksModalTabId = "events" | "hooks" | "dryrun"

export type HookEditorField =
  | "name"
  | "type"
  | "matcher"
  | "target"
  | "source"
  | "onFailure"
  | "async"
  | "timeoutMs"

export const HOOK_EDITOR_FIELDS: ReadonlyArray<HookEditorField> = [
  "name",
  "type",
  "matcher",
  "target",
  "source",
  "onFailure",
  "async",
  "timeoutMs"
] as const

export const HOOK_BACKEND_TYPES: ReadonlyArray<HookBackendType> = [
  "command",
  "http",
  "prompt",
  "agent"
] as const

export const EDITABLE_HOOK_SOURCES: ReadonlyArray<HookConfigSource> = [
  "localSettings",
  "projectSettings",
  "userSettings",
  "session"
] as const

export interface HookEditorDraft {
  readonly mode: "add" | "edit"
  readonly editingIndex?: number | undefined
  readonly event: HookEventName
  readonly name: string
  readonly type: HookBackendType
  readonly matcher: string
  readonly target: string
  readonly source: HookConfigSource
  readonly onFailure: HookFailurePolicy
  readonly async: boolean
  readonly timeoutMs: string
  readonly activeFieldIndex: number
  readonly validationError?: string | undefined
}

export interface HooksModalEventSummary {
  readonly event: HookEventName
  readonly count: number
  readonly backends: ReadonlyArray<HookBackendType>
}

export interface HooksModalState {
  readonly activeTabId: HooksModalTabId
  readonly tabs: ReadonlyArray<ModalTabSpec<HooksModalTabId>>
  readonly hooks: ReadonlyArray<HookDefinition>
  readonly events: ReadonlyArray<HooksModalEventSummary>
  readonly selectedEventIndex: number
  readonly eventScrollOffset: number
  readonly selectedHookIndex: number
  readonly hookScrollOffset: number
  readonly maxVisibleRows: number
  readonly editor?: HookEditorDraft | undefined
  readonly confirmDeleteIndex?: number | undefined
  readonly dryRunSubject: string
  readonly editingDryRunSubject: boolean
  readonly dryRunReport?: HookDryRunReport | undefined
  readonly cwd: string
  readonly sessionId: string
  readonly notice?: string | undefined
}

export interface HooksModalResult {
  readonly action: "close" | "saved"
  readonly hooks: ReadonlyArray<HookDefinition>
  readonly changed: boolean
}

export interface CreateHooksModalOptions {
  readonly hooks?: ReadonlyArray<HookDefinition> | undefined
  readonly cwd?: string | undefined
  readonly sessionId?: string | undefined
  readonly initialEvent?: HookEventName | undefined
  readonly maxVisibleRows?: number | undefined
  readonly onAddHook?: ((hook: HookDefinition) => void) | undefined
  readonly onUpdateHook?: ((index: number, hook: HookDefinition) => void) | undefined
  readonly onDeleteHook?: ((index: number, removed: HookDefinition) => void) | undefined
  readonly onClose?: ((result: HooksModalResult | undefined) => void) | undefined
}

export function summarizeHookEvents(
  hooks: ReadonlyArray<HookDefinition>
): ReadonlyArray<HooksModalEventSummary> {
  return HOOK_EVENT_NAMES.map((event) => {
    const matching = hooks.filter((h) => h.event === event)
    const backends = [...new Set(matching.map((h) => h.type))]
    return {
      event,
      count: matching.length,
      backends
    }
  })
}

export function buildHooksModalTabs(
  hooksCount: number,
  selectedEvent: HookEventName,
  selectedEventCount: number
): ReadonlyArray<ModalTabSpec<HooksModalTabId>> {
  return [
    { id: "events", label: "Events", badge: `${HOOK_EVENT_NAMES.length}` },
    { id: "hooks", label: `${selectedEvent}`, badge: String(selectedEventCount) },
    { id: "dryrun", label: "Dry Run", badge: String(hooksCount) }
  ]
}

/**
 * Construct a valid synthetic `HookEventPayload` for any of the 27 `HOOK_EVENT_NAMES`
 * so `dryRunHooks()` can evaluate matchers, `if` conditions, and target validation cleanly.
 */
export function buildSampleHookPayload(
  event: HookEventName,
  options: {
    readonly subject?: string | undefined
    readonly cwd?: string | undefined
    readonly sessionId?: string | undefined
  } = {}
): HookEventPayload {
  const base = {
    sessionId: options.sessionId?.trim() || "dry-run-session",
    cwd: options.cwd?.trim() || process.cwd(),
    timestamp: new Date().toISOString()
  }
  const subject = options.subject?.trim() || "bash"

  switch (event) {
    case "SessionStart":
      return {
        ...base,
        event: "SessionStart",
        mode: "local",
        model: "local/pq4a",
        permissionMode: "default",
        hookCount: 0
      }
    case "SessionEnd":
      return {
        ...base,
        event: "SessionEnd",
        reason: subject,
        turns: 1,
        totalInputTokens: 1000,
        totalOutputTokens: 250
      }
    case "UserPromptSubmit":
      return { ...base, event: "UserPromptSubmit", prompt: subject, turn: 1 }
    case "PreToolUse":
      return {
        ...base,
        event: "PreToolUse",
        toolName: subject,
        rawArgs: "{}",
        toolInput: {}
      }
    case "PostToolUse":
      return {
        ...base,
        event: "PostToolUse",
        toolName: subject,
        rawArgs: "{}",
        toolInput: {},
        output: "ok",
        preview: "ok",
        ok: true,
        durationMs: 12
      }
    case "PostToolUseFailure":
      return {
        ...base,
        event: "PostToolUseFailure",
        toolName: subject,
        rawArgs: "{}",
        toolInput: {},
        error: "sample error",
        preview: "sample error",
        durationMs: 12
      }
    case "PostToolBatch":
      return {
        ...base,
        event: "PostToolBatch",
        round: 1,
        results: [],
        totalCount: 0,
        failureCount: 0
      }
    case "PermissionRequest":
      return {
        ...base,
        event: "PermissionRequest",
        toolName: subject,
        rawArgs: "{}",
        toolInput: {},
        permissionMode: "default",
        reason: "approval check"
      }
    case "PermissionDenied":
      return {
        ...base,
        event: "PermissionDenied",
        toolName: subject,
        rawArgs: "{}",
        toolInput: {},
        permissionMode: "default",
        reason: "denied"
      }
    case "PreCompact":
      return {
        ...base,
        event: "PreCompact",
        kind: "manual",
        beforeMessages: 12,
        beforeTokens: 24_000
      }
    case "PostCompact":
      return {
        ...base,
        event: "PostCompact",
        kind: "manual",
        beforeMessages: 12,
        afterMessages: 4,
        beforeTokens: 24_000,
        afterTokens: 6_000,
        summary: "Compacted session context"
      }
    case "SubagentStart":
      return {
        ...base,
        event: "SubagentStart",
        subagentId: "sub-1",
        subagentType: subject,
        description: "sample subagent",
        model: "local/pq4a",
        permissionMode: "default"
      }
    case "SubagentStop":
      return {
        ...base,
        event: "SubagentStop",
        subagentId: "sub-1",
        subagentType: subject,
        status: "completed",
        ok: true,
        durationMs: 420,
        toolCount: 2,
        tokenCount: 512
      }
    case "Stop":
      return {
        ...base,
        event: "Stop",
        turn: 1,
        text: subject,
        stopHookActive: false,
        rounds: 1
      }
    case "ConfigChange":
      return {
        ...base,
        event: "ConfigChange",
        setting: subject,
        source: "session"
      }
    case "CwdChanged":
      return { ...base, event: "CwdChanged", previousCwd: base.cwd, nextCwd: subject }
    case "FileChanged":
      return { ...base, event: "FileChanged", filePath: subject, changeKind: "modified" }
    case "WorktreeCreate":
      return { ...base, event: "WorktreeCreate", worktreePath: subject, repoRoot: base.cwd }
    case "WorktreeRemove":
      return {
        ...base,
        event: "WorktreeRemove",
        worktreePath: subject,
        repoRoot: base.cwd,
        keptChanges: false,
        removed: true
      }
    case "InstructionsLoaded":
      return {
        ...base,
        event: "InstructionsLoaded",
        files: [subject],
        totalChars: 2048
      }
    case "TaskCreated":
      return {
        ...base,
        event: "TaskCreated",
        taskId: "task-1",
        taskKind: subject,
        label: "sample task"
      }
    case "TaskCompleted":
      return {
        ...base,
        event: "TaskCompleted",
        taskId: "task-1",
        taskKind: subject,
        label: "sample task",
        status: "completed",
        durationMs: 250
      }
    case "TeammateIdle":
      return {
        ...base,
        event: "TeammateIdle",
        teammateId: "tm-1",
        teammateName: subject
      }
    case "Notification":
      return {
        ...base,
        event: "Notification",
        level: "info",
        title: "Notice",
        message: subject
      }
    case "StopFailure":
      return {
        ...base,
        event: "StopFailure",
        turn: 1,
        error: subject,
        recoverable: true,
        rounds: 1
      }
    case "Setup":
      return { ...base, event: "Setup", stage: subject, ok: true }
    case "Elicitation":
      return {
        ...base,
        event: "Elicitation",
        serverName: subject,
        mode: "form",
        message: "Input required"
      }
  }
}

export function extractHookTargetValue(hook: HookDefinition): string {
  switch (hook.type) {
    case "command":
      return hook.command ?? ""
    case "http":
      return hook.url ?? ""
    case "prompt":
    case "agent":
      return hook.prompt ?? ""
  }
}

export function buildHookDefinitionFromDraft(
  draft: HookEditorDraft
): { readonly ok: true; readonly hook: HookDefinition } | { readonly ok: false; readonly error: string } {
  const target = draft.target.trim()
  if (target.length === 0) {
    const fieldLabel =
      draft.type === "command" ? "command" : draft.type === "http" ? "URL" : "prompt"
    return { ok: false, error: `Missing required ${fieldLabel} for '${draft.type}' hook.` }
  }
  if (draft.type === "http") {
    try {
      const parsed = new URL(target)
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { ok: false, error: `HTTP hook URL must use http:// or https://.` }
      }
    } catch {
      return { ok: false, error: `Invalid HTTP hook URL: '${target}'.` }
    }
  }
  const timeoutParsed = Number.parseInt(draft.timeoutMs.trim(), 10)
  const timeoutMs =
    Number.isFinite(timeoutParsed) && timeoutParsed > 0 ? timeoutParsed : undefined
  const name = draft.name.trim()
  const matcher = draft.matcher.trim()

  const hook: HookDefinition = {
    ...(name.length > 0 ? { name } : {}),
    event: draft.event,
    type: draft.type,
    ...(matcher.length > 0 ? { matcher } : {}),
    ...(draft.type === "command" ? { command: target } : {}),
    ...(draft.type === "http" ? { url: target } : {}),
    ...(draft.type === "prompt" || draft.type === "agent" ? { prompt: target } : {}),
    source: draft.source,
    onFailure: draft.onFailure,
    ...(draft.async ? { async: true } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {})
  }
  return { ok: true, hook }
}

export function getHooksModalHints(state: HooksModalState): ReadonlyArray<ModalActionHint> {
  if (state.editor) {
    return [
      { key: "↑↓/Tab", label: "field" },
      { key: "←→/Space", label: "cycle option" },
      { key: "Ctrl+S/Enter", label: "save hook", emphasized: true },
      { key: "Esc", label: "cancel" }
    ]
  }
  if (state.confirmDeleteIndex !== undefined) {
    return [
      { key: "y/Enter", label: "confirm delete", emphasized: true },
      { key: "n/Esc", label: "cancel" }
    ]
  }
  if (state.editingDryRunSubject) {
    return [
      { key: "Enter", label: "run dry-run", emphasized: true },
      { key: "Esc", label: "cancel" }
    ]
  }
  if (state.activeTabId === "events") {
    return [
      { key: "↑↓", label: "event" },
      { key: "Enter", label: "view hooks", emphasized: true },
      { key: "a", label: "add hook" },
      { key: "t", label: "dry-run" },
      { key: "Tab", label: "tabs" },
      { key: "Esc", label: "close" }
    ]
  }
  if (state.activeTabId === "hooks") {
    return [
      { key: "↑↓", label: "select" },
      { key: "a", label: "add", emphasized: true },
      { key: "e/Enter", label: "edit" },
      { key: "d", label: "delete" },
      { key: "t", label: "dry-run" },
      { key: "Esc", label: "back" }
    ]
  }
  return [
    { key: "s", label: "edit subject", emphasized: true },
    { key: "r", label: "re-run" },
    { key: "Tab", label: "tabs" },
    { key: "Esc", label: "close" }
  ]
}

export class HooksModalController {
  private state: HooksModalState
  private changed = false
  private readonly callbacks: CreateHooksModalOptions

  constructor(options: CreateHooksModalOptions = {}) {
    this.callbacks = options
    const hooks = [...(options.hooks ?? [])]
    const events = summarizeHookEvents(hooks)
    const initialIdx = options.initialEvent
      ? Math.max(0, HOOK_EVENT_NAMES.indexOf(options.initialEvent))
      : 0
    const selectedEvent = HOOK_EVENT_NAMES[initialIdx] ?? "PreToolUse"
    const selectedEventCount = events[initialIdx]?.count ?? 0
    const cwd = options.cwd ?? process.cwd()
    const sessionId = options.sessionId ?? "dry-run-session"

    this.state = {
      activeTabId: "events",
      tabs: buildHooksModalTabs(hooks.length, selectedEvent, selectedEventCount),
      hooks,
      events,
      selectedEventIndex: initialIdx,
      eventScrollOffset: 0,
      selectedHookIndex: 0,
      hookScrollOffset: 0,
      maxVisibleRows: Math.max(5, options.maxVisibleRows ?? 12),
      dryRunSubject: "bash",
      editingDryRunSubject: false,
      dryRunReport: dryRunHooks(
        hooks,
        buildSampleHookPayload(selectedEvent, { subject: "bash", cwd, sessionId })
      ),
      cwd,
      sessionId
    }
  }

  getState(): HooksModalState {
    return this.state
  }

  getSelectedEvent(): HookEventName {
    return HOOK_EVENT_NAMES[this.state.selectedEventIndex] ?? HOOK_EVENT_NAMES[0]
  }

  getHooksForSelectedEvent(): ReadonlyArray<{ readonly index: number; readonly hook: HookDefinition }> {
    const event = this.getSelectedEvent()
    const list: Array<{ readonly index: number; readonly hook: HookDefinition }> = []
    for (let i = 0; i < this.state.hooks.length; i += 1) {
      const hook = this.state.hooks[i]!
      if (hook.event === event) {
        list.push({ index: i, hook })
      }
    }
    return list
  }

  getFrame(): TabbedModalFrame<HooksModalTabId> {
    return {
      title: "Lifecycle Hooks",
      subtitle: `${this.state.hooks.length} configured across ${HOOK_EVENT_NAMES.length} events`,
      tabs: this.state.tabs,
      activeTabId: this.state.activeTabId,
      hints: getHooksModalHints(this.state),
      scrollOffset:
        this.state.activeTabId === "events"
          ? this.state.eventScrollOffset
          : this.state.hookScrollOffset
    }
  }

  runDryRunForSelectedEvent(subjectOverride?: string): HookDryRunReport {
    const event = this.getSelectedEvent()
    const subject = subjectOverride ?? this.state.dryRunSubject
    const payload = buildSampleHookPayload(event, {
      subject,
      cwd: this.state.cwd,
      sessionId: this.state.sessionId
    })
    const report = dryRunHooks(this.state.hooks, payload)
    this.state = {
      ...this.state,
      dryRunSubject: subject,
      dryRunReport: report
    }
    return report
  }

  private refreshDerived(nextHooks: ReadonlyArray<HookDefinition>, selectedEventIndex: number): void {
    const events = summarizeHookEvents(nextHooks)
    const event = HOOK_EVENT_NAMES[selectedEventIndex] ?? HOOK_EVENT_NAMES[0]
    const eventCount = events[selectedEventIndex]?.count ?? 0
    const dryRunReport = dryRunHooks(
      nextHooks,
      buildSampleHookPayload(event, {
        subject: this.state.dryRunSubject,
        cwd: this.state.cwd,
        sessionId: this.state.sessionId
      })
    )
    this.state = {
      ...this.state,
      hooks: nextHooks,
      events,
      selectedEventIndex,
      tabs: buildHooksModalTabs(nextHooks.length, event, eventCount),
      dryRunReport
    }
  }

  private openAddEditor(): void {
    const event = this.getSelectedEvent()
    this.state = {
      ...this.state,
      editor: {
        mode: "add",
        event,
        name: "",
        type: "command",
        matcher: "*",
        target: "",
        source: "projectSettings",
        onFailure: "ignore",
        async: false,
        timeoutMs: "5000",
        activeFieldIndex: 0
      },
      notice: undefined
    }
  }

  private openEditEditor(globalIndex: number, hook: HookDefinition): void {
    this.state = {
      ...this.state,
      editor: {
        mode: "edit",
        editingIndex: globalIndex,
        event: (HOOK_EVENT_NAMES as ReadonlyArray<string>).includes(hook.event)
          ? (hook.event as HookEventName)
          : "PreToolUse",
        name: hook.name ?? "",
        type: hook.type,
        matcher: hook.matcher ?? "",
        target: extractHookTargetValue(hook),
        source: hook.source ?? "projectSettings",
        onFailure: hook.onFailure ?? "ignore",
        async: hook.async === true,
        timeoutMs: hook.timeoutMs !== undefined ? String(hook.timeoutMs) : "5000",
        activeFieldIndex: 0
      },
      notice: undefined
    }
  }

  private handleEditorKey(key: ModalKeyInput): ModalKeyResult<HooksModalResult> {
    const editor = this.state.editor
    if (!editor) return { handled: false }
    const name = key.name ?? ""
    const seq = key.sequence ?? ""
    const field = HOOK_EDITOR_FIELDS[editor.activeFieldIndex] ?? "name"

    if (name === "escape") {
      this.state = { ...this.state, editor: undefined, notice: "Cancelled hook edit." }
      return { handled: true, redraw: true }
    }

    if ((key.ctrl && name === "s") || (name === "return" && editor.activeFieldIndex === HOOK_EDITOR_FIELDS.length - 1)) {
      const built = buildHookDefinitionFromDraft(editor)
      if (!built.ok) {
        this.state = {
          ...this.state,
          editor: { ...editor, validationError: built.error }
        }
        return { handled: true, redraw: true }
      }
      this.changed = true
      if (editor.mode === "edit" && editor.editingIndex !== undefined) {
        const nextHooks = this.state.hooks.map((h, i) => (i === editor.editingIndex ? built.hook : h))
        this.refreshDerived(nextHooks, this.state.selectedEventIndex)
        this.state = {
          ...this.state,
          editor: undefined,
          activeTabId: "hooks",
          notice: `Updated ${built.hook.type} hook on ${built.hook.event}.`
        }
        this.callbacks.onUpdateHook?.(editor.editingIndex, built.hook)
      } else {
        const nextHooks = [...this.state.hooks, built.hook]
        this.refreshDerived(nextHooks, this.state.selectedEventIndex)
        const eventHooks = this.getHooksForSelectedEvent()
        this.state = {
          ...this.state,
          editor: undefined,
          activeTabId: "hooks",
          selectedHookIndex: Math.max(0, eventHooks.length - 1),
          notice: `Added ${built.hook.type} hook on ${built.hook.event}.`
        }
        this.callbacks.onAddHook?.(built.hook)
      }
      return { handled: true, redraw: true }
    }

    if (name === "up" || (name === "tab" && key.shift)) {
      const nextField =
        (editor.activeFieldIndex - 1 + HOOK_EDITOR_FIELDS.length) % HOOK_EDITOR_FIELDS.length
      this.state = {
        ...this.state,
        editor: { ...editor, activeFieldIndex: nextField, validationError: undefined }
      }
      return { handled: true, redraw: true }
    }
    if (name === "down" || name === "tab" || name === "return" || name === "kpenter") {
      const nextField = (editor.activeFieldIndex + 1) % HOOK_EDITOR_FIELDS.length
      this.state = {
        ...this.state,
        editor: { ...editor, activeFieldIndex: nextField, validationError: undefined }
      }
      return { handled: true, redraw: true }
    }

    // Enum/boolean fields
    if (field === "type") {
      if (name === "left" || name === "right" || name === "space" || seq === " ") {
        const dir = name === "left" ? -1 : 1
        const idx = HOOK_BACKEND_TYPES.indexOf(editor.type)
        const nextType =
          HOOK_BACKEND_TYPES[(idx + dir + HOOK_BACKEND_TYPES.length) % HOOK_BACKEND_TYPES.length]!
        this.state = {
          ...this.state,
          editor: { ...editor, type: nextType, validationError: undefined }
        }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }
    if (field === "source") {
      if (name === "left" || name === "right" || name === "space" || seq === " ") {
        const dir = name === "left" ? -1 : 1
        const idx = Math.max(0, EDITABLE_HOOK_SOURCES.indexOf(editor.source))
        const nextSource =
          EDITABLE_HOOK_SOURCES[
            (idx + dir + EDITABLE_HOOK_SOURCES.length) % EDITABLE_HOOK_SOURCES.length
          ]!
        this.state = { ...this.state, editor: { ...editor, source: nextSource } }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }
    if (field === "onFailure") {
      if (name === "left" || name === "right" || name === "space" || seq === " ") {
        this.state = {
          ...this.state,
          editor: { ...editor, onFailure: editor.onFailure === "ignore" ? "block" : "ignore" }
        }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }
    if (field === "async") {
      if (name === "left" || name === "right" || name === "space" || seq === " ") {
        this.state = { ...this.state, editor: { ...editor, async: !editor.async } }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    // Text fields: name, matcher, target, timeoutMs
    const currentText = editor[field]
    if (name === "backspace") {
      this.state = {
        ...this.state,
        editor: { ...editor, [field]: currentText.slice(0, -1), validationError: undefined }
      }
      return { handled: true, redraw: true }
    }
    if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
      if (field === "timeoutMs" && !/^\d$/.test(seq)) {
        return { handled: true, redraw: false }
      }
      this.state = {
        ...this.state,
        editor: { ...editor, [field]: currentText + seq, validationError: undefined }
      }
      return { handled: true, redraw: true }
    }

    return { handled: true, redraw: false }
  }

  handleKey(key: ModalKeyInput): ModalKeyResult<HooksModalResult> {
    const name = key.name ?? ""
    const seq = key.sequence ?? ""

    if (key.ctrl && name === "c") {
      return {
        handled: true,
        close: true,
        result: { action: this.changed ? "saved" : "close", hooks: this.state.hooks, changed: this.changed }
      }
    }

    if (this.state.editor) {
      return this.handleEditorKey(key)
    }

    if (this.state.confirmDeleteIndex !== undefined) {
      if (name === "return" || name === "kpenter" || (!key.ctrl && !key.meta && seq.toLowerCase() === "y")) {
        const delIdx = this.state.confirmDeleteIndex
        const removed = this.state.hooks[delIdx]
        const nextHooks = this.state.hooks.filter((_, i) => i !== delIdx)
        this.changed = true
        this.refreshDerived(nextHooks, this.state.selectedEventIndex)
        const remaining = this.getHooksForSelectedEvent().length
        this.state = {
          ...this.state,
          confirmDeleteIndex: undefined,
          selectedHookIndex: Math.max(0, Math.min(this.state.selectedHookIndex, remaining - 1)),
          notice: removed ? `Deleted hook '${removed.name ?? removed.type}' from ${removed.event}.` : undefined
        }
        if (removed) {
          this.callbacks.onDeleteHook?.(delIdx, removed)
        }
        return { handled: true, redraw: true }
      }
      if (name === "escape" || (!key.ctrl && !key.meta && seq.toLowerCase() === "n")) {
        this.state = { ...this.state, confirmDeleteIndex: undefined, notice: "Delete cancelled." }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (this.state.editingDryRunSubject) {
      if (name === "escape") {
        this.state = { ...this.state, editingDryRunSubject: false }
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        this.state = { ...this.state, editingDryRunSubject: false }
        this.runDryRunForSelectedEvent()
        return { handled: true, redraw: true }
      }
      if (name === "backspace") {
        this.state = { ...this.state, dryRunSubject: this.state.dryRunSubject.slice(0, -1) }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq.length === 1 && seq >= " ") {
        this.state = { ...this.state, dryRunSubject: this.state.dryRunSubject + seq }
        return { handled: true, redraw: true }
      }
      return { handled: true, redraw: false }
    }

    if (name === "escape") {
      if (this.state.activeTabId === "hooks") {
        this.state = { ...this.state, activeTabId: "events", notice: undefined }
        return { handled: true, redraw: true }
      }
      return {
        handled: true,
        close: true,
        result: { action: this.changed ? "saved" : "close", hooks: this.state.hooks, changed: this.changed }
      }
    }

    if (name === "tab" || name === "left" || name === "right") {
      const dir: 1 | -1 = name === "left" || (name === "tab" && key.shift) ? -1 : 1
      const nextTab = cycleModalTab(this.state.tabs, this.state.activeTabId, dir)
      this.state = { ...this.state, activeTabId: nextTab, notice: undefined }
      if (nextTab === "dryrun") {
        this.runDryRunForSelectedEvent()
      }
      return { handled: true, redraw: true }
    }

    if (this.state.activeTabId === "events") {
      const total = HOOK_EVENT_NAMES.length
      if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
        const nextIdx = (this.state.selectedEventIndex - 1 + total) % total
        let offset = this.state.eventScrollOffset
        if (nextIdx < offset) offset = nextIdx
        if (nextIdx >= offset + this.state.maxVisibleRows) {
          offset = nextIdx - this.state.maxVisibleRows + 1
        }
        this.refreshDerived(this.state.hooks, nextIdx)
        this.state = {
          ...this.state,
          eventScrollOffset: offset,
          selectedHookIndex: 0,
          hookScrollOffset: 0
        }
        return { handled: true, redraw: true }
      }
      if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
        const nextIdx = (this.state.selectedEventIndex + 1) % total
        let offset = this.state.eventScrollOffset
        if (nextIdx < offset) offset = nextIdx
        if (nextIdx >= offset + this.state.maxVisibleRows) {
          offset = nextIdx - this.state.maxVisibleRows + 1
        }
        this.refreshDerived(this.state.hooks, nextIdx)
        this.state = {
          ...this.state,
          eventScrollOffset: offset,
          selectedHookIndex: 0,
          hookScrollOffset: 0
        }
        return { handled: true, redraw: true }
      }
      if (name === "return" || name === "kpenter") {
        this.state = {
          ...this.state,
          activeTabId: "hooks",
          selectedHookIndex: 0,
          hookScrollOffset: 0
        }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "a") {
        this.openAddEditor()
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "t") {
        this.state = { ...this.state, activeTabId: "dryrun" }
        this.runDryRunForSelectedEvent()
        return { handled: true, redraw: true }
      }
    } else if (this.state.activeTabId === "hooks") {
      const eventHooks = this.getHooksForSelectedEvent()
      if (name === "up" || (!key.ctrl && !key.meta && seq === "k")) {
        if (eventHooks.length > 0) {
          const nextIdx = (this.state.selectedHookIndex - 1 + eventHooks.length) % eventHooks.length
          this.state = { ...this.state, selectedHookIndex: nextIdx }
        }
        return { handled: true, redraw: true }
      }
      if (name === "down" || (!key.ctrl && !key.meta && seq === "j")) {
        if (eventHooks.length > 0) {
          const nextIdx = (this.state.selectedHookIndex + 1) % eventHooks.length
          this.state = { ...this.state, selectedHookIndex: nextIdx }
        }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "a") {
        this.openAddEditor()
        return { handled: true, redraw: true }
      }
      const focused = eventHooks[this.state.selectedHookIndex]
      if (focused && (name === "return" || name === "kpenter" || (!key.ctrl && !key.meta && seq === "e"))) {
        this.openEditEditor(focused.index, focused.hook)
        return { handled: true, redraw: true }
      }
      if (focused && !key.ctrl && !key.meta && seq === "d") {
        this.state = {
          ...this.state,
          confirmDeleteIndex: focused.index,
          notice: `Delete '${focused.hook.name ?? focused.hook.type}' on ${focused.hook.event}? Press y/Enter to confirm.`
        }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "t") {
        this.state = { ...this.state, activeTabId: "dryrun" }
        this.runDryRunForSelectedEvent()
        return { handled: true, redraw: true }
      }
    } else if (this.state.activeTabId === "dryrun") {
      if (!key.ctrl && !key.meta && seq === "s") {
        this.state = { ...this.state, editingDryRunSubject: true }
        return { handled: true, redraw: true }
      }
      if (!key.ctrl && !key.meta && seq === "r") {
        this.runDryRunForSelectedEvent()
        this.state = { ...this.state, notice: `Dry-run refreshed for ${this.getSelectedEvent()}.` }
        return { handled: true, redraw: true }
      }
    }

    return { handled: true, redraw: false }
  }

  toModalDescriptor(
    id = "hooks-modal"
  ): ModalOverlayDescriptor<HooksModalState, HooksModalResult> {
    return {
      id,
      kind: "hooks-modal",
      title: "Lifecycle Hooks",
      priority: "modal",
      dismissible: true,
      getState: () => this.getState(),
      handleKey: (key) => this.handleKey(key),
      onClose: (result) => this.callbacks.onClose?.(result)
    }
  }
}

export function createHooksModalDescriptor(
  options: CreateHooksModalOptions & { readonly id?: string | undefined } = {}
): {
  readonly controller: HooksModalController
  readonly descriptor: ModalOverlayDescriptor<HooksModalState, HooksModalResult>
} {
  const controller = new HooksModalController(options)
  return {
    controller,
    descriptor: controller.toModalDescriptor(options.id)
  }
}

export function renderHooksModal(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  state: HooksModalState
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

  const selectedEvent = HOOK_EVENT_NAMES[state.selectedEventIndex] ?? HOOK_EVENT_NAMES[0]

  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.primary)("Lifecycle Hooks"))}  ${fg(theme.text.muted)(`${state.hooks.length} configured · ${HOOK_EVENT_NAMES.length} events`)}`,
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

  if (state.editor) {
    const ed = state.editor
    body.add(
      new TextRenderable(renderer, {
        content: t`${bold(fg(theme.text.accent)(`${ed.mode === "add" ? "Add" : "Edit"} Hook on ${ed.event}`))}`,
        width: "100%",
        height: 1
      })
    )
    const targetLabel =
      ed.type === "command" ? "Command" : ed.type === "http" ? "Webhook URL" : "Prompt"
    const rows: ReadonlyArray<{ readonly field: HookEditorField; readonly label: string; readonly value: string }> = [
      { field: "name", label: "Name", value: ed.name || "(optional)" },
      { field: "type", label: "Backend", value: ed.type },
      { field: "matcher", label: "Matcher", value: ed.matcher || "*" },
      { field: "target", label: targetLabel, value: ed.target || "(required)" },
      { field: "source", label: "Scope", value: ed.source },
      { field: "onFailure", label: "On Failure", value: ed.onFailure },
      { field: "async", label: "Async", value: ed.async ? "true (non-blocking)" : "false (sync)" },
      { field: "timeoutMs", label: "Timeout (ms)", value: ed.timeoutMs }
    ]
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!
      const focused = i === ed.activeFieldIndex
      const pointer = focused ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      body.add(
        new TextRenderable(renderer, {
          content: t`${fg(focused ? theme.text.accent : theme.text.muted)(pointer)}${bold(fg(theme.text.secondary)(`${row.label}: `))}${fg(focused ? theme.text.primary : theme.text.muted)(row.value)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
    if (ed.validationError) {
      body.add(
        new TextRenderable(renderer, {
          content: ed.validationError,
          fg: theme.feedback.error,
          width: "100%",
          wrapMode: "word"
        })
      )
    }
  } else if (state.activeTabId === "events") {
    const visible = state.events.slice(
      state.eventScrollOffset,
      state.eventScrollOffset + state.maxVisibleRows
    )
    for (let i = 0; i < visible.length; i += 1) {
      const item = visible[i]!
      const selected = state.eventScrollOffset + i === state.selectedEventIndex
      const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
      const badge = item.count > 0 ? `[${item.count}]` : "[0]"
      const backends = item.backends.length > 0 ? ` · ${item.backends.join(",")}` : ""
      body.add(
        new TextRenderable(renderer, {
          content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${fg(item.count > 0 ? theme.feedback.success : theme.text.muted)(badge)} ${bold(fg(selected ? theme.text.primary : theme.text.secondary)(item.event))}${fg(theme.text.muted)(backends)}`,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
    }
  } else if (state.activeTabId === "hooks") {
    const matching = state.hooks.filter((h) => h.event === selectedEvent)
    if (matching.length === 0) {
      body.add(
        new TextRenderable(renderer, {
          content: `No hooks registered for ${selectedEvent}. Press 'a' to add one.`,
          fg: theme.text.muted,
          width: "100%",
          height: 1
        })
      )
    } else {
      for (let i = 0; i < matching.length; i += 1) {
        const hook = matching[i]!
        const selected = i === state.selectedHookIndex
        const pointer = selected ? `${PSIONIC_GLYPHS.pointer} ` : "  "
        const target = extractHookTargetValue(hook)
        body.add(
          new TextRenderable(renderer, {
            content: t`${fg(selected ? theme.text.accent : theme.text.muted)(pointer)}${bold(fg(theme.text.accent)(`[${hook.type}]`))} ${fg(theme.text.primary)(hook.name ?? "(unnamed)")} ${fg(theme.text.muted)(`matcher=${hook.matcher ?? "*"} · ${target}`)}`,
            width: "100%",
            height: 1,
            truncate: true
          })
        )
      }
    }
  } else {
    const report = state.dryRunReport
    body.add(
      new TextRenderable(renderer, {
        content: t`${fg(theme.text.muted)("Event: ")}${bold(fg(theme.text.primary)(selectedEvent))}  ${fg(theme.text.muted)("Subject: ")}${fg(theme.text.accent)(state.dryRunSubject)}${state.editingDryRunSubject ? fg(theme.text.accent)("▌") : ""}`,
        width: "100%",
        height: 1,
        truncate: true
      })
    )
    if (report) {
      body.add(
        new TextRenderable(renderer, {
          content: `Matched ${report.matchedCount}/${report.totalHooks} (sync: ${report.syncMatchedCount}, async: ${report.asyncMatchedCount}, invalid: ${report.invalidMatchedCount})`,
          fg: report.invalidMatchedCount > 0 ? theme.feedback.warning : theme.feedback.info,
          width: "100%",
          height: 1,
          truncate: true
        })
      )
      const relevant = report.entries.filter((e) => e.event === selectedEvent)
      if (relevant.length === 0) {
        body.add(
          new TextRenderable(renderer, {
            content: `No hooks defined for ${selectedEvent}.`,
            fg: theme.text.muted,
            width: "100%",
            height: 1
          })
        )
      } else {
        for (const entry of relevant.slice(0, state.maxVisibleRows)) {
          const status = entry.matched
            ? entry.validationError
              ? "[INVALID]"
              : entry.async
                ? "[MATCH async]"
                : "[MATCH]"
            : `[SKIP ${entry.skipReason ?? ""}]`
          const color = entry.validationError
            ? theme.feedback.error
            : entry.matched
              ? theme.feedback.success
              : theme.text.muted
          body.add(
            new TextRenderable(renderer, {
              content: t`${fg(color)(status)} ${bold(fg(theme.text.primary)(entry.hookName))} ${fg(theme.text.muted)(`(${entry.backend}) ${entry.targetSummary}`)}`,
              width: "100%",
              height: 1,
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
        fg: state.confirmDeleteIndex !== undefined ? theme.feedback.warning : theme.feedback.info,
        width: "100%",
        wrapMode: "word"
      })
    )
  }

  container.add(
    new TextRenderable(renderer, {
      content: formatModalActionHints(getHooksModalHints(state)),
      fg: theme.text.muted,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
