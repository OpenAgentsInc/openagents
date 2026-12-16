/**
 * Layer 7 — Declarative `@opentui/keymap` layered keybinding dispatcher with user
 * overrides (`~/.openagents/psionic-code/keybindings.json`), multi-key chord support,
 * validation/conflict warnings, and live hot-reload.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  Keymap,
  type HostMetadata,
  type KeymapEvent,
  type KeymapHost,
  type Layer
} from "@opentui/keymap"
import {
  registerDeadBindingWarnings,
  registerDefaultKeys,
  registerEmacsBindings,
  registerEnabledFields,
  registerEscapeClearsPendingSequence,
  registerMetadataFields
} from "@opentui/keymap/addons"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const KeymapContext = Schema.Literals([
  "global",
  "composer",
  "approval",
  "picker",
  "subagent"
])
export type KeymapContext = typeof KeymapContext.Type

export const KEYMAP_CONTEXTS: ReadonlyArray<KeymapContext> = [
  "global",
  "composer",
  "approval",
  "picker",
  "subagent"
]

export const CONTEXT_PRIORITIES: Readonly<Record<KeymapContext, number>> = {
  global: 100,
  composer: 200,
  subagent: 300,
  picker: 400,
  approval: 500
}

export const PsionicKeyCommand = Schema.Literals([
  // Global
  "global.toggleThinking",
  "global.backgroundTask",
  "global.clear",
  "global.cyclePermissionMode",
  "global.scrollUp",
  "global.scrollDown",
  "global.transcriptSearch",
  "global.openModelPicker",
  "global.openThemePicker",
  "global.openConfigPicker",
  "global.openMcpPicker",
  "global.interruptOrExit",
  "global.cancelOrBack",
  // Composer
  "composer.openExternalEditor",
  "composer.stashToggle",
  "composer.reverseHistorySearch",
  "composer.undo",
  "composer.redo",
  "composer.pasteImage",
  // Approval
  "approval.allow",
  "approval.allowSession",
  "approval.deny",
  // Picker
  "picker.prev",
  "picker.next",
  "picker.pageUp",
  "picker.pageDown",
  "picker.first",
  "picker.last",
  "picker.confirm",
  "picker.cancel",
  // Subagent panel
  "subagent.prev",
  "subagent.next",
  "subagent.view",
  "subagent.stopOrDismiss",
  "subagent.exitPanel"
])
export type PsionicKeyCommand = typeof PsionicKeyCommand.Type

const KNOWN_COMMANDS = new Set<string>(PsionicKeyCommand.literals)
const KNOWN_CONTEXTS = new Set<string>(KEYMAP_CONTEXTS)

export interface KeybindingSpec {
  readonly context: KeymapContext
  readonly key: string
  readonly command: PsionicKeyCommand
  readonly description: string
  readonly source: "default" | "user"
}

export const DEFAULT_KEYBINDINGS: ReadonlyArray<Omit<KeybindingSpec, "source">> = [
  // Global layer
  {
    context: "global",
    key: "ctrl+o",
    command: "global.toggleThinking",
    description: "Toggle thinking traces"
  },
  {
    context: "global",
    key: "ctrl+b",
    command: "global.backgroundTask",
    description: "Background active foreground task"
  },
  {
    context: "global",
    key: "ctrl+l",
    command: "global.clear",
    description: "Clear conversation history"
  },
  {
    context: "global",
    key: "shift+tab",
    command: "global.cyclePermissionMode",
    description: "Cycle permission mode"
  },
  {
    context: "global",
    key: "pageup",
    command: "global.scrollUp",
    description: "Scroll transcript up"
  },
  {
    context: "global",
    key: "pagedown",
    command: "global.scrollDown",
    description: "Scroll transcript down"
  },
  {
    context: "global",
    key: "ctrl+shift+f",
    command: "global.transcriptSearch",
    description: "Interactive transcript search"
  },
  {
    context: "global",
    key: "ctrl+k ctrl+m",
    command: "global.openModelPicker",
    description: "Open interactive model picker"
  },
  {
    context: "global",
    key: "ctrl+k ctrl+t",
    command: "global.openThemePicker",
    description: "Open interactive theme picker"
  },
  {
    context: "global",
    key: "ctrl+k ctrl+c",
    command: "global.openConfigPicker",
    description: "Open interactive settings overlay"
  },
  {
    context: "global",
    key: "ctrl+k ctrl+p",
    command: "global.openMcpPicker",
    description: "Open interactive MCP server overlay"
  },
  {
    context: "global",
    key: "ctrl+c",
    command: "global.interruptOrExit",
    description: "Interrupt active turn or press twice to exit"
  },
  {
    context: "global",
    key: "escape",
    command: "global.cancelOrBack",
    description: "Interrupt turn or exit subagent view"
  },

  // Composer layer
  {
    context: "composer",
    key: "ctrl+g",
    command: "composer.openExternalEditor",
    description: "Edit draft in $EDITOR"
  },
  {
    context: "composer",
    key: "ctrl+x ctrl+e",
    command: "composer.openExternalEditor",
    description: "Edit draft in $EDITOR (chord)"
  },
  {
    context: "composer",
    key: "ctrl+s",
    command: "composer.stashToggle",
    description: "Stash or restore composer draft"
  },
  {
    context: "composer",
    key: "ctrl+r",
    command: "composer.reverseHistorySearch",
    description: "Incremental reverse history search"
  },
  {
    context: "composer",
    key: "ctrl+z",
    command: "composer.undo",
    description: "Undo composer edit"
  },
  {
    context: "composer",
    key: "ctrl+y",
    command: "composer.redo",
    description: "Redo composer edit"
  },
  {
    context: "composer",
    key: "ctrl+v",
    command: "composer.pasteImage",
    description: "Attach clipboard image"
  },

  // Approval layer
  {
    context: "approval",
    key: "y",
    command: "approval.allow",
    description: "Allow tool execution once"
  },
  {
    context: "approval",
    key: "return",
    command: "approval.allow",
    description: "Allow tool execution once"
  },
  {
    context: "approval",
    key: "a",
    command: "approval.allowSession",
    description: "Allow tool for rest of session"
  },
  {
    context: "approval",
    key: "n",
    command: "approval.deny",
    description: "Deny tool execution"
  },
  {
    context: "approval",
    key: "escape",
    command: "approval.deny",
    description: "Deny tool execution"
  },

  // Picker layer
  {
    context: "picker",
    key: "up",
    command: "picker.prev",
    description: "Select previous picker item"
  },
  {
    context: "picker",
    key: "ctrl+p",
    command: "picker.prev",
    description: "Select previous picker item"
  },
  {
    context: "picker",
    key: "down",
    command: "picker.next",
    description: "Select next picker item"
  },
  {
    context: "picker",
    key: "ctrl+n",
    command: "picker.next",
    description: "Select next picker item"
  },
  {
    context: "picker",
    key: "pageup",
    command: "picker.pageUp",
    description: "Scroll picker page up"
  },
  {
    context: "picker",
    key: "pagedown",
    command: "picker.pageDown",
    description: "Scroll picker page down"
  },
  {
    context: "picker",
    key: "home",
    command: "picker.first",
    description: "Jump to first picker item"
  },
  {
    context: "picker",
    key: "end",
    command: "picker.last",
    description: "Jump to last picker item"
  },
  {
    context: "picker",
    key: "return",
    command: "picker.confirm",
    description: "Confirm highlighted item"
  },
  {
    context: "picker",
    key: "kpenter",
    command: "picker.confirm",
    description: "Confirm highlighted item"
  },
  {
    context: "picker",
    key: "escape",
    command: "picker.cancel",
    description: "Clear filter or close picker"
  },
  {
    context: "picker",
    key: "ctrl+c",
    command: "picker.cancel",
    description: "Close picker"
  },

  // Subagent panel layer
  {
    context: "subagent",
    key: "up",
    command: "subagent.prev",
    description: "Select previous subagent row"
  },
  {
    context: "subagent",
    key: "down",
    command: "subagent.next",
    description: "Select next subagent row"
  },
  {
    context: "subagent",
    key: "return",
    command: "subagent.view",
    description: "View selected subagent transcript"
  },
  {
    context: "subagent",
    key: "kpenter",
    command: "subagent.view",
    description: "View selected subagent transcript"
  },
  {
    context: "subagent",
    key: "x",
    command: "subagent.stopOrDismiss",
    description: "Stop or dismiss selected subagent"
  },
  {
    context: "subagent",
    key: "escape",
    command: "subagent.exitPanel",
    description: "Return focus to composer"
  }
]

export interface UserKeybindingOverride {
  readonly context: string
  readonly key: string
  readonly command: string | null
  readonly description?: string | undefined
}

export type KeybindingWarningCode =
  | "malformed_json"
  | "read_error"
  | "unknown_context"
  | "unknown_command"
  | "invalid_key"
  | "conflict"
  | "chord_shadow"

export interface KeybindingWarning {
  readonly code: KeybindingWarningCode
  readonly message: string
  readonly context?: string | undefined
  readonly key?: string | undefined
  readonly command?: string | undefined
}

export interface LoadUserKeybindingsResult {
  readonly filePath: string
  readonly exists: boolean
  readonly overrides: ReadonlyArray<UserKeybindingOverride>
  readonly warnings: ReadonlyArray<KeybindingWarning>
}

export interface KeymapReloadResult {
  readonly filePath: string
  readonly loadedFromFile: boolean
  readonly bindingCount: number
  readonly warnings: ReadonlyArray<KeybindingWarning>
}

export interface KeymapInputEvent {
  readonly name?: string | undefined
  readonly sequence?: string | undefined
  readonly ctrl?: boolean | undefined
  readonly shift?: boolean | undefined
  readonly meta?: boolean | undefined
  readonly super?: boolean | undefined
  readonly hyper?: boolean | undefined
  preventDefault?: (() => void) | undefined
  stopPropagation?: (() => void) | undefined
  readonly propagationStopped?: boolean | undefined
}

export interface KeymapDispatchOutcome {
  readonly handled: boolean
  readonly pending: boolean
  readonly command?: PsionicKeyCommand | undefined
  readonly pendingSequence: ReadonlyArray<string>
}

export type PsionicCommandHandler = (
  command: PsionicKeyCommand,
  event: KeymapEvent
) => boolean | void

export function resolveKeybindingsFilePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "keybindings.json")
}

const RawOverrideEntrySchema = Schema.Struct({
  context: Schema.optionalKey(Schema.String),
  key: Schema.String,
  command: Schema.Union([Schema.String, Schema.Null]),
  description: Schema.optionalKey(Schema.String)
})

const RawKeybindingsDocSchema = Schema.fromJsonString(
  Schema.Struct({
    bindings: Schema.optionalKey(Schema.Array(RawOverrideEntrySchema)),
    global: Schema.optionalKey(Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Null]))),
    composer: Schema.optionalKey(Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Null]))),
    approval: Schema.optionalKey(Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Null]))),
    picker: Schema.optionalKey(Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Null]))),
    subagent: Schema.optionalKey(Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Null])))
  })
)

export function loadUserKeybindings(
  homeDir: string = os.homedir()
): LoadUserKeybindingsResult {
  const filePath = resolveKeybindingsFilePath(homeDir)
  if (!fs.existsSync(filePath)) {
    return { filePath, exists: false, overrides: [], warnings: [] }
  }
  let raw: string
  try {
    raw = fs.readFileSync(filePath, "utf8")
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return {
      filePath,
      exists: true,
      overrides: [],
      warnings: [
        {
          code: "read_error",
          message: `Failed to read keybindings file '${filePath}': ${detail}`
        }
      ]
    }
  }

  const decoded = Schema.decodeOption(RawKeybindingsDocSchema)(raw)
  if (Option.isNone(decoded)) {
    return {
      filePath,
      exists: true,
      overrides: [],
      warnings: [
        {
          code: "malformed_json",
          message: `Malformed JSON or schema in '${filePath}'; using default keybindings.`
        }
      ]
    }
  }

  const doc = decoded.value
  const overrides: Array<UserKeybindingOverride> = []
  for (const entry of doc.bindings ?? []) {
    overrides.push({
      context: (entry.context ?? "global").trim(),
      key: entry.key.trim(),
      command: entry.command === null ? null : entry.command.trim(),
      ...(entry.description ? { description: entry.description } : {})
    })
  }
  for (const ctx of KEYMAP_CONTEXTS) {
    const map = doc[ctx]
    if (!map) continue
    for (const [key, command] of Object.entries(map)) {
      overrides.push({
        context: ctx,
        key: key.trim(),
        command: command === null ? null : command.trim()
      })
    }
  }

  return { filePath, exists: true, overrides, warnings: [] }
}

interface PsionicKeymapTarget {
  readonly id: string
}

class DirectKeymapEvent implements KeymapEvent {
  readonly name: string
  readonly ctrl: boolean
  readonly shift: boolean
  readonly meta: boolean
  readonly super: boolean
  readonly hyper: boolean
  private _propagationStopped = false
  private _defaultPrevented = false
  private readonly source?: KeymapInputEvent | undefined

  constructor(input: KeymapInputEvent) {
    this.name = input.name ?? ""
    this.ctrl = Boolean(input.ctrl)
    this.shift = Boolean(input.shift)
    this.meta = Boolean(input.meta)
    this.super = Boolean(input.super)
    this.hyper = Boolean(input.hyper)
    this.source = input
  }

  get propagationStopped(): boolean {
    return this._propagationStopped
  }

  get defaultPrevented(): boolean {
    return this._defaultPrevented
  }

  preventDefault(): void {
    this._defaultPrevented = true
    this.source?.preventDefault?.()
  }

  stopPropagation(): void {
    this._propagationStopped = true
    this.source?.stopPropagation?.()
  }
}

class DirectKeymapHost implements KeymapHost<PsionicKeymapTarget, DirectKeymapEvent> {
  readonly metadata: HostMetadata
  readonly rootTarget: PsionicKeymapTarget = { id: "psionic-root" }
  isDestroyed = false
  private focused: PsionicKeymapTarget | null = this.rootTarget
  private readonly keyPressListeners = new Set<(event: DirectKeymapEvent) => void>()
  private readonly keyReleaseListeners = new Set<(event: DirectKeymapEvent) => void>()
  private readonly focusListeners = new Set<(target: PsionicKeymapTarget | null) => void>()
  private readonly destroyListeners = new Set<() => void>()

  constructor() {
    const platform =
      process.platform === "darwin"
        ? "macos"
        : process.platform === "win32"
          ? "windows"
          : process.platform === "linux"
            ? "linux"
            : "unknown"
    this.metadata = {
      platform,
      primaryModifier: platform === "macos" ? "super" : platform === "unknown" ? "unknown" : "ctrl",
      modifiers: {
        ctrl: "supported",
        shift: "supported",
        meta: "supported",
        super: "unknown",
        hyper: "unknown"
      }
    }
  }

  getFocusedTarget(): PsionicKeymapTarget | null {
    return this.focused
  }

  getParentTarget(_target: PsionicKeymapTarget): PsionicKeymapTarget | null {
    return null
  }

  isTargetDestroyed(_target: PsionicKeymapTarget): boolean {
    return this.isDestroyed
  }

  onKeyPress(listener: (event: DirectKeymapEvent) => void): () => void {
    this.keyPressListeners.add(listener)
    return () => {
      this.keyPressListeners.delete(listener)
    }
  }

  onKeyRelease(listener: (event: DirectKeymapEvent) => void): () => void {
    this.keyReleaseListeners.add(listener)
    return () => {
      this.keyReleaseListeners.delete(listener)
    }
  }

  onFocusChange(listener: (target: PsionicKeymapTarget | null) => void): () => void {
    this.focusListeners.add(listener)
    return () => {
      this.focusListeners.delete(listener)
    }
  }

  onDestroy(listener: () => void): () => void {
    this.destroyListeners.add(listener)
    return () => {
      this.destroyListeners.delete(listener)
    }
  }

  onTargetDestroy(_target: PsionicKeymapTarget, _listener: () => void): () => void {
    return () => {}
  }

  createCommandEvent(): DirectKeymapEvent {
    return new DirectKeymapEvent({ name: "command" })
  }

  emitKeyPress(event: DirectKeymapEvent): void {
    for (const listener of [...this.keyPressListeners]) {
      listener(event)
      if (event.propagationStopped) break
    }
  }

  destroy(): void {
    if (this.isDestroyed) return
    this.isDestroyed = true
    this.focused = null
    for (const listener of [...this.destroyListeners]) {
      listener()
    }
    this.destroyListeners.clear()
    this.keyPressListeners.clear()
    this.keyReleaseListeners.clear()
    this.focusListeners.clear()
  }
}

export interface KeymapDispatcherOptions {
  readonly homeDir?: string | undefined
  readonly onCommand?: PsionicCommandHandler | undefined
  readonly overrides?: ReadonlyArray<UserKeybindingOverride> | undefined
}

function normalizeSequenceKey(
  keymap: Keymap<PsionicKeymapTarget, DirectKeymapEvent>,
  key: string
): { readonly normalized: string; readonly parts: ReadonlyArray<string> } | undefined {
  const trimmed = key.trim()
  if (trimmed.length === 0) return undefined
  // Validate each space-delimited stroke token before passing to @opentui/keymap
  const tokens = trimmed.split(/\s+/)
  for (const token of tokens) {
    if (token.length === 0) return undefined
    const segments = token.split("+")
    if (segments.some((seg) => seg.length === 0) && !token.endsWith("+")) {
      return undefined
    }
    const modifiers = segments.slice(0, -1)
    for (const mod of modifiers) {
      const m = mod.toLowerCase()
      if (
        m !== "ctrl" &&
        m !== "control" &&
        m !== "c" &&
        m !== "shift" &&
        m !== "s" &&
        m !== "meta" &&
        m !== "alt" &&
        m !== "option" &&
        m !== "opt" &&
        m !== "m" &&
        m !== "super" &&
        m !== "cmd" &&
        m !== "command" &&
        m !== "hyper"
      ) {
        return undefined
      }
    }
  }
  try {
    const parsed = keymap.parseKeySequence(trimmed)
    if (parsed.length === 0) return undefined
    const parts = parsed.map((p) => p.match)
    return { normalized: parts.join(" "), parts }
  } catch {
    return undefined
  }
}

export class KeymapDispatcher {
  private readonly homeDir: string
  private readonly explicitOverrides?: ReadonlyArray<UserKeybindingOverride> | undefined
  private readonly host: DirectKeymapHost
  private readonly keymap: Keymap<PsionicKeymapTarget, DirectKeymapEvent>
  private readonly commandHandlers = new Map<PsionicKeyCommand, PsionicCommandHandler>()
  private fallbackHandler?: PsionicCommandHandler | undefined
  private activeContext: KeymapContext = "composer"
  private layerDisposers: Array<() => void> = []
  private resolvedBindings: Array<KeybindingSpec> = []
  private warnings: Array<KeybindingWarning> = []
  private lastMatchedCommand: PsionicKeyCommand | undefined
  private lastHandled = false
  private watcher?: fs.FSWatcher | undefined
  private reloadTimer?: ReturnType<typeof setTimeout> | undefined

  constructor(options: KeymapDispatcherOptions = {}) {
    this.homeDir = options.homeDir ?? os.homedir()
    this.explicitOverrides = options.overrides
    this.fallbackHandler = options.onCommand
    this.host = new DirectKeymapHost()
    this.keymap = new Keymap(this.host)
    registerDefaultKeys(this.keymap)
    registerEmacsBindings(this.keymap)
    registerEnabledFields(this.keymap)
    registerMetadataFields(this.keymap)
    registerEscapeClearsPendingSequence(this.keymap)
    registerDeadBindingWarnings(this.keymap)

    this.keymap.on("warning", (ev) => {
      this.warnings.push({
        code: "conflict",
        message: ev.message
      })
    })
    this.keymap.on("error", (ev) => {
      this.warnings.push({
        code: "conflict",
        message: ev.message
      })
    })

    this.reloadKeybindings()
  }

  getKeymap(): Keymap<PsionicKeymapTarget, DirectKeymapEvent> {
    return this.keymap
  }

  setCommandHandler(command: PsionicKeyCommand, handler: PsionicCommandHandler): void {
    this.commandHandlers.set(command, handler)
  }

  setFallbackHandler(handler: PsionicCommandHandler | undefined): void {
    this.fallbackHandler = handler
  }

  setActiveContext(context: KeymapContext): void {
    if (this.activeContext !== context) {
      this.activeContext = context
      this.keymap.clearPendingSequence()
    }
  }

  getActiveContext(): KeymapContext {
    return this.activeContext
  }

  getBindings(context?: KeymapContext): ReadonlyArray<KeybindingSpec> {
    if (!context) return this.resolvedBindings
    return this.resolvedBindings.filter((b) => b.context === context)
  }

  getWarnings(): ReadonlyArray<KeybindingWarning> {
    return this.warnings
  }

  hasPendingSequence(): boolean {
    return this.keymap.hasPendingSequence()
  }

  getPendingSequence(): ReadonlyArray<string> {
    return this.keymap.getPendingSequence().map((part) => part.display)
  }

  clearPendingSequence(): void {
    this.keymap.clearPendingSequence()
  }

  reloadKeybindings(
    overrideInput?: ReadonlyArray<UserKeybindingOverride>
  ): KeymapReloadResult {
    for (const dispose of this.layerDisposers) {
      dispose()
    }
    this.layerDisposers = []
    this.warnings = []

    const fileResult =
      overrideInput !== undefined
        ? {
            filePath: resolveKeybindingsFilePath(this.homeDir),
            exists: false,
            overrides: overrideInput,
            warnings: []
          }
        : this.explicitOverrides !== undefined
          ? {
              filePath: resolveKeybindingsFilePath(this.homeDir),
              exists: false,
              overrides: this.explicitOverrides,
              warnings: []
            }
          : loadUserKeybindings(this.homeDir)

    this.warnings.push(...fileResult.warnings)

    // Start with defaults indexed by (context -> normalizedKey -> spec)
    const perContext = new Map<
      KeymapContext,
      Map<string, { spec: KeybindingSpec; parts: ReadonlyArray<string> }>
    >()
    for (const ctx of KEYMAP_CONTEXTS) {
      perContext.set(ctx, new Map())
    }

    for (const def of DEFAULT_KEYBINDINGS) {
      const parsed = normalizeSequenceKey(this.keymap, def.key)
      if (!parsed) continue
      perContext.get(def.context)!.set(parsed.normalized, {
        spec: { ...def, source: "default" },
        parts: parsed.parts
      })
    }

    // Track user-defined keys per context to catch duplicate user overrides
    const userSeenPerContext = new Map<KeymapContext, Set<string>>()
    for (const ctx of KEYMAP_CONTEXTS) {
      userSeenPerContext.set(ctx, new Set())
    }

    for (const ov of fileResult.overrides) {
      if (!KNOWN_CONTEXTS.has(ov.context)) {
        this.warnings.push({
          code: "unknown_context",
          context: ov.context,
          key: ov.key,
          message: `Unknown keybinding context '${ov.context}' (expected one of: ${KEYMAP_CONTEXTS.join(", ")}).`
        })
        continue
      }
      const ctx = ov.context as KeymapContext
      const parsed = normalizeSequenceKey(this.keymap, ov.key)
      if (!parsed) {
        this.warnings.push({
          code: "invalid_key",
          context: ctx,
          key: ov.key,
          message: `Invalid key sequence '${ov.key}' in context '${ctx}'.`
        })
        continue
      }

      const ctxMap = perContext.get(ctx)!
      const userSeen = userSeenPerContext.get(ctx)!

      // Null or empty command unbinds the key in this context
      if (ov.command === null || ov.command.length === 0) {
        ctxMap.delete(parsed.normalized)
        userSeen.add(parsed.normalized)
        continue
      }

      if (!KNOWN_COMMANDS.has(ov.command)) {
        this.warnings.push({
          code: "unknown_command",
          context: ctx,
          key: ov.key,
          command: ov.command,
          message: `Unknown keybinding command '${ov.command}' for key '${ov.key}' in context '${ctx}'.`
        })
        continue
      }

      const cmd = ov.command as PsionicKeyCommand
      const existing = ctxMap.get(parsed.normalized)
      if (existing && userSeen.has(parsed.normalized)) {
        this.warnings.push({
          code: "conflict",
          context: ctx,
          key: ov.key,
          command: cmd,
          message: `Duplicate user keybinding for '${ov.key}' in context '${ctx}': '${cmd}' overrides '${existing.spec.command}'.`
        })
      }

      userSeen.add(parsed.normalized)
      ctxMap.set(parsed.normalized, {
        spec: {
          context: ctx,
          key: ov.key,
          command: cmd,
          description: ov.description ?? `User override (${cmd})`,
          source: "user"
        },
        parts: parsed.parts
      })
    }

    // Detect chord prefix shadowing within each context (e.g. `ctrl+k` and `ctrl+k ctrl+m`)
    // and prune shadowed chords so @opentui/keymap compiles the layer cleanly without error.
    for (const ctx of KEYMAP_CONTEXTS) {
      const ctxMap = perContext.get(ctx)!
      const entries = [...ctxMap.entries()]
      const keysToDrop = new Set<string>()
      for (const [keyA, a] of entries) {
        for (const [keyB, b] of entries) {
          if (keyA === keyB || a.parts.length >= b.parts.length) continue
          const isPrefix = a.parts.every((part, idx) => b.parts[idx] === part)
          if (isPrefix) {
            this.warnings.push({
              code: "chord_shadow",
              context: ctx,
              key: a.spec.key,
              command: b.spec.command,
              message: `Key '${a.spec.key}' (${a.spec.command}) is a prefix of chord '${b.spec.key}' (${b.spec.command}) in context '${ctx}'.`
            })
            // If user explicitly bound the prefix, drop the shadowed default chord; otherwise drop the prefix.
            if (a.spec.source === "user" && b.spec.source !== "user") {
              keysToDrop.add(keyB)
            } else {
              keysToDrop.add(keyA)
            }
          }
        }
      }
      for (const dropKey of keysToDrop) {
        ctxMap.delete(dropKey)
      }
    }

    // Register one @opentui/keymap layer per context
    const flat: Array<KeybindingSpec> = []
    for (const ctx of KEYMAP_CONTEXTS) {
      const entries = [...perContext.get(ctx)!.values()]
      for (const entry of entries) {
        flat.push(entry.spec)
      }
      if (entries.length === 0) continue

      const layer: Layer<PsionicKeymapTarget, DirectKeymapEvent> = {
        priority: CONTEXT_PRIORITIES[ctx],
        enabled: ctx === "global" ? true : () => this.activeContext === ctx,
        bindings: entries.map(({ spec }) => ({
          key: spec.key,
          desc: spec.description,
          group: ctx,
          preventDefault: false,
          cmd: ({ event }) => {
            const handler = this.commandHandlers.get(spec.command) ?? this.fallbackHandler
            const result = handler ? handler(spec.command, event) : true
            if (result === false) {
              return false
            }
            this.lastMatchedCommand = spec.command
            this.lastHandled = true
            event.preventDefault()
            event.stopPropagation()
            return true
          }
        }))
      }
      this.layerDisposers.push(this.keymap.registerLayer(layer))
    }

    this.resolvedBindings = flat
    return {
      filePath: fileResult.filePath,
      loadedFromFile: fileResult.exists,
      bindingCount: flat.length,
      warnings: [...this.warnings]
    }
  }

  dispatch(input: KeymapInputEvent): KeymapDispatchOutcome {
    this.lastMatchedCommand = undefined
    this.lastHandled = false
    const hadPendingBefore = this.keymap.hasPendingSequence()
    const event = new DirectKeymapEvent(input)
    this.host.emitKeyPress(event)
    const pendingAfter = this.keymap.hasPendingSequence()
    if (pendingAfter) {
      event.preventDefault()
    }
    const handled = this.lastHandled || pendingAfter || (hadPendingBefore && event.defaultPrevented)
    return {
      handled,
      pending: pendingAfter,
      ...(this.lastMatchedCommand ? { command: this.lastMatchedCommand } : {}),
      pendingSequence: this.getPendingSequence()
    }
  }

  startWatching(onReload?: (result: KeymapReloadResult) => void): void {
    this.stopWatching()
    const filePath = resolveKeybindingsFilePath(this.homeDir)
    const dir = path.dirname(filePath)
    const baseName = path.basename(filePath)
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      this.watcher = fs.watch(dir, (_eventType, filename) => {
        if (filename && String(filename) !== baseName) return
        if (this.reloadTimer) clearTimeout(this.reloadTimer)
        this.reloadTimer = setTimeout(() => {
          this.reloadTimer = undefined
          const res = this.reloadKeybindings()
          onReload?.(res)
        }, 75)
      })
      this.watcher.unref?.()
    } catch {
      // Best-effort hot-reload watcher; never crash TUI if fs.watch is unavailable
    }
  }

  stopWatching(): void {
    if (this.reloadTimer) {
      clearTimeout(this.reloadTimer)
      this.reloadTimer = undefined
    }
    if (this.watcher) {
      try {
        this.watcher.close()
      } catch {
        // ignore
      }
      this.watcher = undefined
    }
  }

  formatHelpSummary(): string {
    const lines: Array<string> = ["Keybindings (~/.openagents/psionic-code/keybindings.json):"]
    for (const ctx of KEYMAP_CONTEXTS) {
      const ctxBindings = this.getBindings(ctx)
      if (ctxBindings.length === 0) continue
      lines.push(`  [${ctx}]`)
      for (const b of ctxBindings) {
        const keyCol = b.key.padEnd(16, " ")
        lines.push(`    ${keyCol} ${b.description} (${b.command})`)
      }
    }
    return lines.join("\n")
  }

  dispose(): void {
    this.stopWatching()
    for (const dispose of this.layerDisposers) {
      dispose()
    }
    this.layerDisposers = []
    this.host.destroy()
  }
}
