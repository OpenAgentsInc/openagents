/**
 * Layer 7 — Focus-aware `@opentui/keymap@0.9.18` dispatcher with `createDefaultOpenTuiKeymap`,
 * `registerTextareaMappingSuspension`, `registerEditBufferCommands`, declarative `mode` stack,
 * timed `ctrl+x` leader chords, `formatCommandBindings` shortcut catalog, user overrides
 * (`~/.openagents/psionic-code/keybindings.json`), reserved-shortcut validation, and hot-reload.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  InputRenderable,
  TextareaRenderable,
  type CliRenderer,
  type KeyEvent,
  type Renderable
} from "@opentui/core"
import {
  Keymap,
  stringifyKeyStroke,
  type Binding,
  type KeymapEvent,
  type Layer
} from "@opentui/keymap"
import {
  createTextareaBindings,
  registerBackspacePopsPendingSequence,
  registerBaseLayoutFallback,
  registerCommaBindings,
  registerDeadBindingWarnings,
  registerDefaultKeys,
  registerEditBufferCommands,
  registerEmacsBindings,
  registerEnabledFields,
  registerEscapeClearsPendingSequence,
  registerMetadataFields,
  registerTextareaMappingSuspension,
  registerTimedLeader
} from "@opentui/keymap/addons/opentui"
import {
  formatCommandBindings,
  formatKeySequence,
  type FormatCommandBindingsOptions
} from "@opentui/keymap/extras"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { createTestKeymapHost, type TestKeymapHost } from "@opentui/keymap/testing"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const KeymapContext = Schema.Literals([
  "global",
  "composer",
  "transcript",
  "autocomplete",
  "historySearch",
  "search",
  "attachments",
  "subagent",
  "tabs",
  "modal",
  "help",
  "picker",
  "confirmation",
  "approval"
])
export type KeymapContext = typeof KeymapContext.Type
export const KEYMAP_CONTEXTS: ReadonlyArray<KeymapContext> = KeymapContext.literals

export const CONTEXT_PRIORITIES: Readonly<Record<KeymapContext, number>> = {
  global: 100,
  transcript: 150,
  composer: 200,
  attachments: 240,
  autocomplete: 260,
  historySearch: 280,
  subagent: 300,
  search: 320,
  tabs: 340,
  modal: 360,
  help: 380,
  picker: 400,
  confirmation: 450,
  approval: 500
}

export const PsionicKeyCommand = Schema.Literals([
  "global.toggleThinking",
  "global.toggleTodoOverlay",
  "global.backgroundTask",
  "global.clear",
  "global.cyclePrimaryModel",
  "global.cyclePermissionMode",
  "global.scrollUp",
  "global.scrollDown",
  "global.transcriptSearch",
  "global.openModelPicker",
  "global.openThemePicker",
  "global.openConfigPicker",
  "global.openMcpPicker",
  "global.openPluginsControlCenter",
  "global.openGlobalSearch",
  "global.openHelp",
  "global.openRewind",
  "global.suspend",
  "global.interruptOrExit",
  "global.cancelOrBack",
  "composer.openExternalEditor",
  "composer.stashToggle",
  "composer.reverseHistorySearch",
  "composer.undo",
  "composer.redo",
  "composer.yank",
  "composer.yankPop",
  "composer.killToEol",
  "composer.killToBol",
  "composer.killWordBackward",
  "composer.killWordForward",
  "composer.pasteImage",
  "composer.queuePrompt",
  "autocomplete.prev",
  "autocomplete.next",
  "autocomplete.accept",
  "autocomplete.completeLcp",
  "autocomplete.cancel",
  "historySearch.next",
  "historySearch.prev",
  "historySearch.accept",
  "historySearch.edit",
  "historySearch.cancel",
  "transcript.scrollUp",
  "transcript.scrollDown",
  "transcript.pageUp",
  "transcript.pageDown",
  "transcript.jumpBottom",
  "transcript.focusNextBlock",
  "transcript.focusPrevBlock",
  "transcript.toggleFocusedBlock",
  "transcript.exitFocus",
  "search.next",
  "search.prev",
  "search.cancel",
  "modal.close",
  "modal.confirm",
  "tabs.next",
  "tabs.prev",
  "help.close",
  "confirmation.confirm",
  "confirmation.cancel",
  "approval.allow",
  "approval.allowSession",
  "approval.deny",
  "approval.feedback",
  "approval.explain",
  "approval.debug",
  "picker.prev",
  "picker.next",
  "picker.pageUp",
  "picker.pageDown",
  "picker.first",
  "picker.last",
  "picker.confirm",
  "picker.cancel",
  "subagent.prev",
  "subagent.next",
  "subagent.view",
  "subagent.stopOrDismiss",
  "subagent.exitPanel"
])
export type PsionicKeyCommand = typeof PsionicKeyCommand.Type
export type SlashKeyCommand = `command:${string}`
export type PsionicAnyKeyCommand = PsionicKeyCommand | SlashKeyCommand

const KNOWN_COMMANDS = new Set<string>(PsionicKeyCommand.literals)
const KNOWN_CONTEXTS = new Set<string>(KEYMAP_CONTEXTS)
const SLASH_COMMAND_BINDING_REGEX = /^command:([a-zA-Z0-9][a-zA-Z0-9:_-]*)$/
const MODE_DATA_KEY = "psionic.mode"
export const DEFAULT_LEADER_KEY = "ctrl+x"
export const DEFAULT_LEADER_TIMEOUT_MS = 2000

export const parseSlashKeyCommand = (command: string): string | undefined =>
  SLASH_COMMAND_BINDING_REGEX.exec(command.trim())?.[1]

export const isValidKeymapCommand = (command: string): command is PsionicAnyKeyCommand =>
  KNOWN_COMMANDS.has(command) || parseSlashKeyCommand(command) !== undefined

export interface KeybindingSpec {
  readonly context: KeymapContext
  readonly key: string
  readonly command: PsionicAnyKeyCommand
  readonly description: string
  readonly source: "default" | "user"
}

const kb = (
  context: KeymapContext,
  key: string,
  command: PsionicAnyKeyCommand,
  description: string
): Omit<KeybindingSpec, "source"> => ({ context, key, command, description })

export const DEFAULT_KEYBINDINGS: ReadonlyArray<Omit<KeybindingSpec, "source">> = [
  kb("global", "ctrl+o", "global.toggleThinking", "Toggle verbose transcript & thinking traces"),
  kb("global", "ctrl+b", "global.backgroundTask", "Background active foreground task"),
  kb("global", "ctrl+l", "global.clear", "Clear conversation history"),
  kb("global", "shift+tab", "global.cyclePrimaryModel", "Cycle primary model"),
  kb("global", "pageup", "global.scrollUp", "Scroll transcript up"),
  kb("global", "pagedown", "global.scrollDown", "Scroll transcript down"),
  kb("global", "ctrl+shift+f", "global.transcriptSearch", "Interactive transcript search"),
  kb("global", "ctrl+x ctrl+m", "global.openModelPicker", "Open interactive model picker"),
  kb("global", "ctrl+x ctrl+t", "global.openThemePicker", "Open interactive theme picker"),
  kb(
    "global",
    "ctrl+x t",
    "global.toggleTodoOverlay",
    "Toggle todo checklist overlay (auto / compact / hidden)"
  ),
  kb("global", "ctrl+x ctrl+c", "global.openConfigPicker", "Open interactive settings overlay"),
  kb("global", "ctrl+x ctrl+p", "global.openMcpPicker", "Open interactive MCP server overlay"),
  kb("global", "ctrl+x p", "global.openPluginsControlCenter", "Open extensions control center"),
  kb("global", "ctrl+x ctrl+f", "global.openGlobalSearch", "Open unified global search palette"),
  kb("global", "ctrl+z", "global.suspend", "Suspend Psionic Code to background shell"),
  kb("global", "ctrl+c", "global.interruptOrExit", "Interrupt active turn or press twice to exit"),
  kb("global", "escape", "global.cancelOrBack", "Interrupt turn or exit subagent view"),
  kb("global", "meta+]", "transcript.focusNextBlock", "Focus next transcript tool block"),
  kb("global", "meta+[", "transcript.focusPrevBlock", "Focus previous transcript tool block"),
  kb("global", "ctrl+x ]", "transcript.focusNextBlock", "Focus next transcript tool block (chord)"),
  kb(
    "global",
    "ctrl+x [",
    "transcript.focusPrevBlock",
    "Focus previous transcript tool block (chord)"
  ),
  kb("transcript", "]", "transcript.focusNextBlock", "Focus next tool block"),
  kb("transcript", "[", "transcript.focusPrevBlock", "Focus previous tool block"),
  kb("transcript", "down", "transcript.focusNextBlock", "Focus next tool block"),
  kb("transcript", "up", "transcript.focusPrevBlock", "Focus previous tool block"),
  kb(
    "transcript",
    "return",
    "transcript.toggleFocusedBlock",
    "Cycle expansion on focused tool block"
  ),
  kb(
    "transcript",
    "space",
    "transcript.toggleFocusedBlock",
    "Cycle expansion on focused tool block"
  ),
  kb("transcript", "escape", "transcript.exitFocus", "Return focus from transcript to composer"),
  kb("composer", "ctrl+g", "composer.openExternalEditor", "Edit draft in $EDITOR"),
  kb("composer", "ctrl+x ctrl+e", "composer.openExternalEditor", "Edit draft in $EDITOR (chord)"),
  kb("composer", "ctrl+s", "composer.stashToggle", "Stash or restore composer draft"),
  kb("composer", "ctrl+r", "composer.reverseHistorySearch", "Incremental reverse history search"),
  kb("composer", "ctrl+_", "composer.undo", "Undo composer edit (readline)"),
  kb("composer", "ctrl+shift+-", "composer.undo", "Undo composer edit"),
  kb("composer", "ctrl+y", "composer.yank", "Yank most recent killed text from kill-ring"),
  kb("composer", "meta+y", "composer.yankPop", "Cycle kill-ring entry in place"),
  kb("composer", "ctrl+v", "composer.pasteImage", "Attach clipboard image"),
  kb("composer", "meta+v", "composer.pasteImage", "Attach clipboard image (Windows/Alt)"),
  kb(
    "composer",
    "meta+return",
    "composer.queuePrompt",
    "Queue message after current turn (Option/Alt+Enter)"
  ),
  kb("composer", "meta+kpenter", "composer.queuePrompt", "Queue message after current turn"),
  kb(
    "composer",
    "meta+linefeed",
    "composer.queuePrompt",
    "Queue message after current turn (Alt+LF)"
  ),
  kb("autocomplete", "up", "autocomplete.prev", "Select previous suggestion"),
  kb("autocomplete", "down", "autocomplete.next", "Select next suggestion"),
  kb(
    "autocomplete",
    "tab",
    "autocomplete.completeLcp",
    "Complete longest common prefix or accept suggestion"
  ),
  kb("autocomplete", "return", "autocomplete.accept", "Accept highlighted suggestion"),
  kb("autocomplete", "escape", "autocomplete.cancel", "Dismiss autocomplete popup"),
  kb("historySearch", "ctrl+r", "historySearch.next", "Next older history match"),
  kb("historySearch", "ctrl+s", "historySearch.prev", "Previous newer history match"),
  kb("historySearch", "return", "historySearch.accept", "Accept matched history entry"),
  kb(
    "historySearch",
    "tab",
    "historySearch.edit",
    "Load matched history entry into composer for editing"
  ),
  kb("historySearch", "escape", "historySearch.cancel", "Cancel history search and restore draft"),
  kb("search", "return", "search.next", "Jump to next transcript match"),
  kb("search", "shift+return", "search.prev", "Jump to previous transcript match"),
  kb("search", "escape", "search.cancel", "Close transcript search"),
  kb("modal", "escape", "modal.close", "Close active modal"),
  kb("modal", "return", "modal.confirm", "Confirm modal selection"),
  kb("tabs", "tab", "tabs.next", "Switch to next modal tab"),
  kb("tabs", "shift+tab", "tabs.prev", "Switch to previous modal tab"),
  kb("help", "escape", "help.close", "Close shortcut help overlay"),
  kb("confirmation", "return", "confirmation.confirm", "Confirm action"),
  kb("confirmation", "escape", "confirmation.cancel", "Cancel confirmation dialog"),
  kb("approval", "y", "approval.allow", "Allow tool execution once"),
  kb("approval", "return", "approval.allow", "Allow tool execution once"),
  kb("approval", "a", "approval.allowSession", "Allow tool for rest of session"),
  kb("approval", "n", "approval.deny", "Deny tool execution"),
  kb("approval", "escape", "approval.deny", "Deny tool execution"),
  kb("approval", "ctrl+e", "approval.explain", "Toggle approval risk explanation"),
  kb("approval", "ctrl+d", "approval.debug", "Toggle permission rule debug trace"),
  kb("picker", "up", "picker.prev", "Select previous picker item"),
  kb("picker", "ctrl+p", "picker.prev", "Select previous picker item"),
  kb("picker", "down", "picker.next", "Select next picker item"),
  kb("picker", "ctrl+n", "picker.next", "Select next picker item"),
  kb("picker", "pageup", "picker.pageUp", "Scroll picker page up"),
  kb("picker", "pagedown", "picker.pageDown", "Scroll picker page down"),
  kb("picker", "home", "picker.first", "Jump to first picker item"),
  kb("picker", "end", "picker.last", "Jump to last picker item"),
  kb("picker", "return", "picker.confirm", "Confirm highlighted item"),
  kb("picker", "kpenter", "picker.confirm", "Confirm highlighted item"),
  kb("picker", "escape", "picker.cancel", "Clear filter or close picker"),
  kb("picker", "ctrl+c", "picker.cancel", "Close picker"),
  kb("subagent", "up", "subagent.prev", "Select previous subagent row"),
  kb("subagent", "down", "subagent.next", "Select next subagent row"),
  kb("subagent", "return", "subagent.view", "View selected subagent transcript"),
  kb("subagent", "kpenter", "subagent.view", "View selected subagent transcript"),
  kb("subagent", "x", "subagent.stopOrDismiss", "Stop or dismiss selected subagent"),
  kb("subagent", "escape", "subagent.exitPanel", "Return focus to composer")
]

/** Default composer `TextareaRenderable` edit-buffer bindings (`return` submits; `ctrl+p`/`ctrl+n` move cursor). */
export const DEFAULT_COMPOSER_TEXTAREA_OVERRIDES: ReadonlyArray<Binding> = [
  { key: "return", cmd: "input.submit" },
  { key: "kpenter", cmd: "input.submit" },
  { key: "shift+return", cmd: "input.newline" },
  { key: "shift+kpenter", cmd: "input.newline" },
  { key: "ctrl+return", cmd: "input.newline" },
  { key: "linefeed", cmd: "input.newline" },
  { key: "ctrl+p", cmd: "input.move.up" },
  { key: "ctrl+n", cmd: "input.move.down" }
]

export const NON_REBINDABLE_SHORTCUTS: Readonly<Record<string, string>> = {
  "ctrl+c": "Interrupt / SIGINT cannot be rebound",
  "ctrl+d": "EOF / exit signal cannot be rebound",
  "ctrl+m": "Terminal CR alias (Enter) cannot be rebound"
}

export const TERMINAL_RESERVED_SHORTCUTS: Readonly<Record<string, string>> = {
  "ctrl+z": "Reserved by POSIX terminals for job suspend (SIGTSTP)",
  "ctrl+\\": "Reserved by POSIX terminals for SIGQUIT"
}

export const MACOS_RESERVED_SHORTCUTS: Readonly<Record<string, string>> = {
  "super+c": "Reserved by macOS for Copy",
  "super+v": "Reserved by macOS for Paste",
  "super+x": "Reserved by macOS for Cut",
  "super+a": "Reserved by macOS for Select All",
  "super+z": "Reserved by macOS for Undo",
  "super+q": "Reserved by macOS for Quit Application",
  "super+w": "Reserved by macOS for Close Window/Tab",
  "super+t": "Reserved by macOS for New Tab",
  "super+n": "Reserved by macOS for New Window",
  "super+h": "Reserved by macOS for Hide Application",
  "super+m": "Reserved by macOS for Minimize Window"
}

export interface ReservedShortcutCheck {
  readonly reserved: boolean
  readonly severity?: "error" | "warning" | undefined
  readonly reason?: string | undefined
}

const MODIFIER_ALIASES: Readonly<Record<string, string>> = {
  control: "ctrl",
  c: "ctrl",
  alt: "meta",
  option: "meta",
  opt: "meta",
  m: "meta",
  cmd: "super",
  command: "super",
  s: "shift"
}

function canonicalizeStrokeForReservation(rawStroke: string): string {
  const parts = rawStroke
    .trim()
    .toLowerCase()
    .split("+")
    .filter((p) => p.length > 0)
  if (parts.length === 0) return ""
  const mods = parts
    .slice(0, -1)
    .map((mod) => MODIFIER_ALIASES[mod] ?? mod)
    .sort()
  return mods.length > 0 ? `${mods.join("+")}+${parts[parts.length - 1]!}` : parts[0]!
}

export function validateReservedShortcut(
  keySequence: string,
  platform: NodeJS.Platform = process.platform
): ReservedShortcutCheck {
  const strokes = keySequence
    .trim()
    .split(/\s+/)
    .filter((s) => s.length > 0)
  if (strokes.length !== 1) return { reserved: false }
  const first = canonicalizeStrokeForReservation(strokes[0]!)
  if (NON_REBINDABLE_SHORTCUTS[first])
    return { reserved: true, severity: "error", reason: NON_REBINDABLE_SHORTCUTS[first] }
  if (TERMINAL_RESERVED_SHORTCUTS[first])
    return { reserved: true, severity: "warning", reason: TERMINAL_RESERVED_SHORTCUTS[first] }
  if (platform === "darwin" && MACOS_RESERVED_SHORTCUTS[first])
    return { reserved: true, severity: "warning", reason: MACOS_RESERVED_SHORTCUTS[first] }
  return { reserved: false }
}

/** Scans raw JSON text for duplicate object keys before `JSON.parse()` collapses them. */
export function findRawJsonDuplicateKeys(
  rawJson: string
): ReadonlyArray<{ readonly key: string; readonly path: string }> {
  const duplicates: Array<{ readonly key: string; readonly path: string }> = []
  let pos = 0
  const len = rawJson.length
  const skipWs = (): void => {
    while (pos < len && /\s/.test(rawJson[pos]!)) pos += 1
  }
  const readStr = (): string | undefined => {
    if (rawJson[pos] !== '"') return undefined
    pos += 1
    let out = ""
    while (pos < len) {
      const ch = rawJson[pos]!
      if (ch === "\\") {
        pos += 1
        if (pos >= len) return undefined
        const esc = rawJson[pos]!
        if (esc === "u" && /^[0-9a-fA-F]{4}$/.test(rawJson.slice(pos + 1, pos + 5))) {
          out += String.fromCharCode(Number.parseInt(rawJson.slice(pos + 1, pos + 5), 16))
          pos += 5
          continue
        }
        out += esc === "n" ? "\n" : esc === "r" ? "\r" : esc === "t" ? "\t" : esc
        pos += 1
        continue
      }
      if (ch === '"') {
        pos += 1
        return out
      }
      out += ch
      pos += 1
    }
    return undefined
  }
  const parseVal = (currentPath: string): void => {
    skipWs()
    if (pos >= len) return
    const ch = rawJson[pos]!
    if (ch === "{") {
      pos += 1
      skipWs()
      if (rawJson[pos] === "}") {
        pos += 1
        return
      }
      const seen = new Set<string>()
      while (pos < len) {
        skipWs()
        const key = readStr()
        if (key === undefined) return
        const childPath = currentPath.length > 0 ? `${currentPath}.${key}` : key
        if (seen.has(key)) duplicates.push({ key, path: childPath })
        else seen.add(key)
        skipWs()
        if (rawJson[pos] !== ":") return
        pos += 1
        parseVal(childPath)
        skipWs()
        if (rawJson[pos] === ",") {
          pos += 1
          continue
        }
        if (rawJson[pos] === "}") pos += 1
        return
      }
      return
    }
    if (ch === "[") {
      pos += 1
      skipWs()
      if (rawJson[pos] === "]") {
        pos += 1
        return
      }
      for (let idx = 0; pos < len; idx += 1) {
        parseVal(`${currentPath}[${idx}]`)
        skipWs()
        if (rawJson[pos] === ",") {
          pos += 1
          continue
        }
        if (rawJson[pos] === "]") pos += 1
        return
      }
      return
    }
    if (ch === '"') {
      readStr()
      return
    }
    while (pos < len && !/[\s,}\]]/.test(rawJson[pos]!)) pos += 1
  }
  parseVal("")
  return duplicates
}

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
  | "reserved_shortcut"
  | "duplicate_key"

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
  readonly command?: PsionicAnyKeyCommand | undefined
  readonly slashCommand?: string | undefined
  readonly pendingSequence: ReadonlyArray<string>
}

export interface ShortcutCatalogEntry {
  readonly command: PsionicAnyKeyCommand
  readonly first: string | undefined
  readonly all: string | undefined
  readonly list: ReadonlyArray<string>
}

export type PsionicCommandHandler = (
  command: PsionicAnyKeyCommand,
  event: KeymapEvent
) => boolean | void
export type PsionicSlashCommandHandler = (
  slashCommandName: string,
  event: KeymapEvent
) => boolean | void

export const resolveKeybindingsFilePath = (homeDir: string = os.homedir()): string =>
  path.join(homeDir, ".openagents", "psionic-code", "keybindings.json")

export const getDefaultKeybindingsTemplate = (): string =>
  `${JSON.stringify(
    {
      $schema: "https://psionic.openagents.com/schemas/keybindings.v1.json",
      bindings: [
        {
          context: "global",
          key: "ctrl+x ctrl+d",
          command: "command:diff",
          description: "Run /diff"
        }
      ]
    },
    null,
    2
  )}\n`

const ContextRecordSchema = Schema.optionalKey(
  Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Null]))
)
const RawOverrideEntrySchema = Schema.Struct({
  context: Schema.optionalKey(Schema.String),
  key: Schema.String,
  command: Schema.Union([Schema.String, Schema.Null]),
  description: Schema.optionalKey(Schema.String)
})
const RawKeybindingsDocSchema = Schema.fromJsonString(
  Schema.Struct({
    $schema: Schema.optionalKey(Schema.String),
    bindings: Schema.optionalKey(Schema.Array(RawOverrideEntrySchema)),
    global: ContextRecordSchema,
    composer: ContextRecordSchema,
    transcript: ContextRecordSchema,
    autocomplete: ContextRecordSchema,
    historySearch: ContextRecordSchema,
    search: ContextRecordSchema,
    attachments: ContextRecordSchema,
    subagent: ContextRecordSchema,
    tabs: ContextRecordSchema,
    modal: ContextRecordSchema,
    help: ContextRecordSchema,
    picker: ContextRecordSchema,
    confirmation: ContextRecordSchema,
    approval: ContextRecordSchema
  })
)

export function loadUserKeybindings(homeDir: string = os.homedir()): LoadUserKeybindingsResult {
  const filePath = resolveKeybindingsFilePath(homeDir)
  if (!fs.existsSync(filePath)) return { filePath, exists: false, overrides: [], warnings: [] }
  let raw: string
  try {
    raw = fs.readFileSync(filePath, "utf8")
  } catch (err) {
    return {
      filePath,
      exists: true,
      overrides: [],
      warnings: [
        {
          code: "read_error",
          message: `Failed to read keybindings file '${filePath}': ${err instanceof Error ? err.message : String(err)}`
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
  const warnings: Array<KeybindingWarning> = findRawJsonDuplicateKeys(raw).map((dup) => ({
    code: "duplicate_key",
    key: dup.key,
    message: `Duplicate JSON key '${dup.path}' in '${filePath}'; last entry wins.`
  }))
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
  return { filePath, exists: true, overrides, warnings }
}

export interface KeymapModeController {
  readonly current: () => KeymapContext
  readonly setBase: (mode: KeymapContext) => void
  readonly push: (mode: KeymapContext, active?: () => boolean) => () => void
  readonly dispose: () => void
}

function createModeStack<TTarget extends object, TEvent extends KeymapEvent>(
  keymap: Keymap<TTarget, TEvent>,
  initialBase: KeymapContext = "composer"
): KeymapModeController {
  let baseMode: KeymapContext = initialBase
  let disposed = false
  const stack: Array<{
    readonly id: symbol
    readonly mode: KeymapContext
    readonly enabled: () => boolean
  }> = []
  const current = (): KeymapContext => {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (stack[i]!.enabled()) return stack[i]!.mode
    }
    return baseMode
  }
  const sync = (): void => {
    if (!disposed) keymap.setData(MODE_DATA_KEY, current())
  }
  const unregister = keymap.registerLayerFields({
    mode(value, ctx) {
      ctx.activeWhen(() => current() === value)
    }
  })
  sync()
  return {
    current,
    setBase(mode: KeymapContext): void {
      if (disposed || baseMode === mode) return
      baseMode = mode
      keymap.clearPendingSequence()
      sync()
    },
    push(mode: KeymapContext, active: () => boolean = () => true): () => void {
      if (disposed) return () => {}
      const id = Symbol(mode)
      stack.push({ id, mode, enabled: active })
      keymap.clearPendingSequence()
      sync()
      return () => {
        const idx = stack.findIndex((item) => item.id === id)
        if (idx >= 0) {
          stack.splice(idx, 1)
          keymap.clearPendingSequence()
          sync()
        }
      }
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      stack.length = 0
      unregister()
      keymap.setData(MODE_DATA_KEY, undefined)
    }
  }
}

const VALID_MODIFIERS = new Set([
  "ctrl",
  "control",
  "c",
  "shift",
  "s",
  "meta",
  "alt",
  "option",
  "opt",
  "m",
  "super",
  "cmd",
  "command",
  "hyper"
])
const KEY_ALIAS_EXPANDERS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(^|[+,\s>])enter(?=$|[+,\s<])/gi, "$1return"],
  [/(^|[+,\s>])esc(?=$|[+,\s<])/gi, "$1escape"],
  [/(^|[+,\s>])pgdown(?=$|[+,\s<])/gi, "$1pagedown"],
  [/(^|[+,\s>])pgup(?=$|[+,\s<])/gi, "$1pageup"]
]
const cachedDefaultKeybindingsByCacheKey = new Map<
  string,
  ReadonlyArray<{
    readonly def: (typeof DEFAULT_KEYBINDINGS)[number]
    readonly normalized: string
    readonly parts: ReadonlyArray<string>
  }>
>()

function normalizeSequenceKey<TTarget extends object, TEvent extends KeymapEvent>(
  keymap: Keymap<TTarget, TEvent>,
  key: string
): { readonly normalized: string; readonly parts: ReadonlyArray<string> } | undefined {
  const trimmed = key.trim()
  if (trimmed.length === 0) return undefined
  for (const token of trimmed.split(/\s+/)) {
    if (!token || token.startsWith("<")) continue
    const segments = token.split("+")
    if (segments.some((seg) => seg.length === 0) && !token.endsWith("+")) return undefined
    for (const mod of segments.slice(0, -1)) {
      if (!VALID_MODIFIERS.has(mod.toLowerCase())) return undefined
    }
  }
  try {
    const parsed = keymap.parseKeySequence(trimmed)
    if (parsed.length === 0) return undefined
    const parts = parsed.map((p) => (p.tokenName ? `<${p.tokenName}>` : p.match))
    return { normalized: parts.join(" "), parts }
  } catch {
    return undefined
  }
}

export const buildKeymapFormatOptions = (
  leaderKey: string = DEFAULT_LEADER_KEY
): FormatCommandBindingsOptions => ({
  tokenDisplay: { leader: leaderKey },
  keyNameAliases: {
    up: "↑",
    down: "↓",
    left: "←",
    right: "→",
    pageup: "pgup",
    pagedown: "pgdn",
    delete: "del"
  },
  modifierAliases: { meta: "alt" }
})

export interface KeymapDispatcherOptions {
  readonly renderer?: CliRenderer | undefined
  readonly textareaEnabled?: (() => boolean) | undefined
  readonly textareaOverrides?: ReadonlyArray<Binding> | undefined
  readonly leaderKey?: string | false | undefined
  readonly leaderTimeoutMs?: number | undefined
  readonly onLeaderArm?: (() => void) | undefined
  readonly onLeaderDisarm?: (() => void) | undefined
  readonly homeDir?: string | undefined
  readonly platform?: NodeJS.Platform | undefined
  readonly onCommand?: PsionicCommandHandler | undefined
  readonly onSlashCommand?: PsionicSlashCommandHandler | undefined
  readonly overrides?: ReadonlyArray<UserKeybindingOverride> | undefined
}

export class KeymapDispatcher {
  private readonly homeDir: string
  private readonly platform: NodeJS.Platform
  private readonly leaderKey: string | undefined
  private readonly explicitOverrides?: ReadonlyArray<UserKeybindingOverride> | undefined
  private readonly testHost?: TestKeymapHost | undefined
  private readonly keymap: Keymap<Renderable, KeyEvent>
  readonly mode: KeymapModeController
  private readonly isLeaderStroke: (event: KeymapEvent) => boolean
  private readonly commandHandlers = new Map<PsionicAnyKeyCommand, PsionicCommandHandler>()
  private fallbackHandler?: PsionicCommandHandler | undefined
  private slashCommandHandler?: PsionicSlashCommandHandler | undefined
  private readonly coreDisposers: Array<() => void> = []
  private layerDisposers: Array<() => void> = []
  private resolvedBindings: Array<KeybindingSpec> = []
  private warnings: Array<KeybindingWarning> = []
  private lastMatchedCommand: PsionicAnyKeyCommand | undefined
  private lastMatchedSlashCommand: string | undefined
  private lastHandled = false
  private watcher?: fs.FSWatcher | undefined
  private reloadTimer?: ReturnType<typeof setTimeout> | undefined

  constructor(options: KeymapDispatcherOptions = {}) {
    this.homeDir = options.homeDir ?? os.homedir()
    this.platform = options.platform ?? process.platform
    this.leaderKey =
      options.leaderKey === false ? undefined : (options.leaderKey ?? DEFAULT_LEADER_KEY)
    this.explicitOverrides = options.overrides
    this.fallbackHandler = options.onCommand
    this.slashCommandHandler = options.onSlashCommand

    if (options.renderer) {
      this.keymap = createDefaultOpenTuiKeymap(options.renderer)
      this.coreDisposers.push(
        registerEditBufferCommands(this.keymap, options.renderer),
        registerTextareaMappingSuspension(this.keymap, options.renderer)
      )
    } else {
      const hostPlatform =
        this.platform === "darwin"
          ? "macos"
          : this.platform === "win32"
            ? "windows"
            : this.platform === "linux"
              ? "linux"
              : "unknown"
      const host = createTestKeymapHost({
        metadata: {
          platform: hostPlatform,
          primaryModifier:
            hostPlatform === "macos" ? "super" : hostPlatform === "unknown" ? "unknown" : "ctrl",
          modifiers: {
            ctrl: "supported",
            shift: "supported",
            meta: "supported",
            super: "unknown",
            hyper: "unknown"
          }
        }
      })
      host.focus(host.rootTarget)
      this.testHost = host
      this.keymap = new Keymap(host) as unknown as Keymap<Renderable, KeyEvent>
      this.coreDisposers.push(
        registerDefaultKeys(this.keymap),
        registerEnabledFields(this.keymap),
        registerMetadataFields(this.keymap)
      )
    }

    const escapedLeader = this.leaderKey?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const leaderPrefixRegex = escapedLeader ? new RegExp(`^${escapedLeader}\\s+`, "i") : undefined
    this.coreDisposers.push(
      registerCommaBindings(this.keymap),
      this.keymap.appendBindingExpander((ctx) => {
        let next = ctx.input
        for (const [re, replacement] of KEY_ALIAS_EXPANDERS) {
          next = next.replace(re, replacement)
        }
        if (leaderPrefixRegex && leaderPrefixRegex.test(next))
          next = next.replace(leaderPrefixRegex, "<leader>")
        if (next === ctx.input) return undefined
        return [ctx.displays ? { key: next, displays: ctx.displays } : { key: next }]
      }),
      registerBaseLayoutFallback(this.keymap),
      registerEmacsBindings(this.keymap),
      registerEscapeClearsPendingSequence(this.keymap),
      registerBackspacePopsPendingSequence(this.keymap),
      registerDeadBindingWarnings(this.keymap)
    )

    if (this.leaderKey) {
      this.coreDisposers.push(
        registerTimedLeader(this.keymap, {
          trigger: this.leaderKey,
          name: "leader",
          timeoutMs: options.leaderTimeoutMs ?? DEFAULT_LEADER_TIMEOUT_MS,
          ...(options.onLeaderArm ? { onArm: options.onLeaderArm } : {}),
          ...(options.onLeaderDisarm ? { onDisarm: options.onLeaderDisarm } : {})
        }),
        this.keymap.intercept("key:after", (ctx) => {
          if (ctx.reason === "sequence-miss" && ctx.sequence[0]?.tokenName === "leader")
            ctx.consume()
        })
      )
    }

    this.mode = createModeStack(this.keymap, "composer")
    this.isLeaderStroke = this.leaderKey
      ? this.keymap.createKeyMatcher(this.leaderKey)
      : () => false

    if (options.renderer) {
      const renderer = options.renderer
      this.coreDisposers.push(
        this.keymap.registerLayer({
          priority: 50,
          enabled:
            options.textareaEnabled ??
            (() => {
              const ed = renderer.currentFocusedEditor
              return (
                ed instanceof TextareaRenderable &&
                !(ed instanceof InputRenderable) &&
                this.mode.current() === "composer"
              )
            }),
          bindings: createTextareaBindings(
            options.textareaOverrides ?? DEFAULT_COMPOSER_TEXTAREA_OVERRIDES
          )
        })
      )
    }

    this.coreDisposers.push(
      this.keymap.on("warning", (ev) => {
        this.warnings.push({ code: "conflict", message: ev.message })
      }),
      this.keymap.on("error", (ev) => {
        this.warnings.push({ code: "conflict", message: ev.message })
      })
    )
    this.reloadKeybindings()
  }

  getKeymap(): Keymap<Renderable, KeyEvent> {
    return this.keymap
  }
  isLeader(event: KeymapEvent): boolean {
    return this.isLeaderStroke(event)
  }
  get intercept(): Keymap<Renderable, KeyEvent>["intercept"] {
    return this.keymap.intercept.bind(this.keymap)
  }
  setCommandHandler(command: PsionicAnyKeyCommand, handler: PsionicCommandHandler): void {
    this.commandHandlers.set(command, handler)
  }
  setFallbackHandler(handler: PsionicCommandHandler | undefined): void {
    this.fallbackHandler = handler
  }
  setSlashCommandHandler(handler: PsionicSlashCommandHandler | undefined): void {
    this.slashCommandHandler = handler
  }
  setActiveContext(context: KeymapContext): void {
    this.mode.setBase(context)
  }
  getActiveContext(): KeymapContext {
    return this.mode.current()
  }
  getBindings(context?: KeymapContext): ReadonlyArray<KeybindingSpec> {
    return context
      ? this.resolvedBindings.filter((b) => b.context === context)
      : this.resolvedBindings
  }

  getKeyForCommand(command: PsionicAnyKeyCommand, context?: KeymapContext): string | undefined {
    const candidates = this.resolvedBindings.filter(
      (b) => b.command === command && (context === undefined || b.context === context)
    )
    if (candidates.length === 0) return undefined
    const userFirst = candidates.find((b) => b.source === "user")
    if (userFirst || context !== undefined) return (userFirst ?? candidates[0]!).key
    const bindings = this.keymap
      .getCommandBindings({ visibility: "registered", commands: [command] })
      .get(command)
    return (
      formatKeySequence(bindings?.[0]?.sequence, {
        tokenDisplay: { leader: this.leaderKey ?? DEFAULT_LEADER_KEY }
      }) || candidates[0]!.key
    )
  }

  getShortcutCatalog(
    options?: FormatCommandBindingsOptions
  ): ReadonlyMap<PsionicAnyKeyCommand, ShortcutCatalogEntry> {
    const fmt = options ?? buildKeymapFormatOptions(this.leaderKey ?? DEFAULT_LEADER_KEY)
    const commands = this.keymap.getCommands({ visibility: "registered" }).map((c) => c.name)
    const bindingMap = this.keymap.getCommandBindings({ visibility: "registered", commands })
    const out = new Map<PsionicAnyKeyCommand, ShortcutCatalogEntry>()
    for (const id of commands) {
      if (!isValidKeymapCommand(id)) continue
      const active = bindingMap.get(id) ?? []
      const list = active
        .map((b) => formatKeySequence(b.sequence, fmt))
        .filter((s): s is string => s.length > 0)
      out.set(id, { command: id, first: list[0], all: formatCommandBindings(active, fmt), list })
    }
    return out
  }

  formatCommandBindingsFor(
    command: PsionicAnyKeyCommand,
    options?: FormatCommandBindingsOptions
  ): string | undefined {
    const fmt = options ?? buildKeymapFormatOptions(this.leaderKey ?? DEFAULT_LEADER_KEY)
    return formatCommandBindings(
      this.keymap
        .getCommandBindings({ visibility: "registered", commands: [command] })
        .get(command),
      fmt
    )
  }

  getWarnings(): ReadonlyArray<KeybindingWarning> {
    return this.warnings
  }
  hasPendingSequence(): boolean {
    return this.keymap.hasPendingSequence()
  }
  getPendingSequence(): ReadonlyArray<string> {
    return this.keymap
      .getPendingSequence()
      .map((p) => (p.tokenName === "leader" ? (this.leaderKey ?? DEFAULT_LEADER_KEY) : p.display))
  }
  clearPendingSequence(): void {
    this.keymap.clearPendingSequence()
  }

  private invokeCommand(command: PsionicAnyKeyCommand, event: KeymapEvent): boolean {
    const slashName = parseSlashKeyCommand(command)
    const explicit = this.commandHandlers.get(command)
    const result = explicit
      ? explicit(command, event)
      : slashName && this.slashCommandHandler
        ? this.slashCommandHandler(slashName, event)
        : this.fallbackHandler
          ? this.fallbackHandler(command, event)
          : true
    if (result === false) return false
    this.lastMatchedCommand = command
    this.lastMatchedSlashCommand = slashName
    this.lastHandled = true
    event.preventDefault()
    event.stopPropagation()
    return true
  }

  reloadKeybindings(overrideInput?: ReadonlyArray<UserKeybindingOverride>): KeymapReloadResult {
    for (const dispose of this.layerDisposers) dispose()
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

    const perContext = new Map<
      KeymapContext,
      Map<string, { spec: KeybindingSpec; parts: ReadonlyArray<string> }>
    >()
    const userSeenPerContext = new Map<KeymapContext, Set<string>>()
    for (const ctx of KEYMAP_CONTEXTS) {
      perContext.set(ctx, new Map())
      userSeenPerContext.set(ctx, new Set())
    }
    const defaultCacheKey = `${this.platform}|${this.leaderKey ?? "<none>"}`
    let cachedDefaults = cachedDefaultKeybindingsByCacheKey.get(defaultCacheKey)
    if (!cachedDefaults) {
      const built: Array<{
        readonly def: (typeof DEFAULT_KEYBINDINGS)[number]
        readonly normalized: string
        readonly parts: ReadonlyArray<string>
      }> = []
      for (const def of DEFAULT_KEYBINDINGS) {
        const parsed = normalizeSequenceKey(this.keymap, def.key)
        if (parsed) {
          built.push({ def, normalized: parsed.normalized, parts: parsed.parts })
        }
      }
      cachedDefaults = built
      cachedDefaultKeybindingsByCacheKey.set(defaultCacheKey, cachedDefaults)
    }
    for (const item of cachedDefaults) {
      perContext.get(item.def.context)!.set(item.normalized, {
        spec: { ...item.def, source: "default" },
        parts: item.parts
      })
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
      const reservation = validateReservedShortcut(ov.key, this.platform)
      if (reservation.reserved) {
        this.warnings.push({
          code: "reserved_shortcut",
          context: ctx,
          key: ov.key,
          ...(ov.command ? { command: ov.command } : {}),
          message: `Key '${ov.key}' in context '${ctx}' is reserved: ${reservation.reason}.`
        })
        if (reservation.severity === "error") continue
      }
      const ctxMap = perContext.get(ctx)!
      const userSeen = userSeenPerContext.get(ctx)!
      if (ov.command === null || ov.command.length === 0) {
        ctxMap.delete(parsed.normalized)
        userSeen.add(parsed.normalized)
        continue
      }
      if (!isValidKeymapCommand(ov.command)) {
        this.warnings.push({
          code: "unknown_command",
          context: ctx,
          key: ov.key,
          command: ov.command,
          message: `Unknown keybinding command '${ov.command}' for key '${ov.key}' in context '${ctx}'.`
        })
        continue
      }
      const cmd: PsionicAnyKeyCommand = ov.command
      const slashName = parseSlashKeyCommand(cmd)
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
          description:
            ov.description ?? (slashName ? `Run /${slashName}` : `User override (${cmd})`),
          source: "user"
        },
        parts: parsed.parts
      })
    }

    for (const ctx of KEYMAP_CONTEXTS) {
      const ctxMap = perContext.get(ctx)!
      const entries = [...ctxMap.entries()]
      const drop = new Set<string>()
      for (const [keyA, a] of entries) {
        for (const [keyB, b] of entries) {
          if (
            keyA !== keyB &&
            a.parts.length < b.parts.length &&
            a.parts.every((part, idx) => b.parts[idx] === part)
          ) {
            this.warnings.push({
              code: "chord_shadow",
              context: ctx,
              key: a.spec.key,
              command: b.spec.command,
              message: `Key '${a.spec.key}' (${a.spec.command}) is a prefix of chord '${b.spec.key}' (${b.spec.command}) in context '${ctx}'.`
            })
            drop.add(a.spec.source === "user" && b.spec.source !== "user" ? keyB : keyA)
          }
        }
      }
      for (const k of drop) ctxMap.delete(k)
    }

    const flat: Array<KeybindingSpec> = []
    const catalog = new Map<
      PsionicAnyKeyCommand,
      { readonly desc: string; readonly category: string }
    >()
    for (const ctx of KEYMAP_CONTEXTS) {
      for (const { spec } of perContext.get(ctx)!.values()) {
        flat.push(spec)
        if (!catalog.has(spec.command))
          catalog.set(spec.command, { desc: spec.description, category: ctx })
      }
    }
    if (catalog.size > 0) {
      this.layerDisposers.push(
        this.keymap.registerLayer({
          commands: [...catalog.entries()].map(([cmdName, meta]) => ({
            name: cmdName,
            desc: meta.desc,
            category: meta.category,
            run: ({ event }) => this.invokeCommand(cmdName, event)
          }))
        })
      )
    }
    for (const ctx of KEYMAP_CONTEXTS) {
      const entries = [...perContext.get(ctx)!.values()]
      if (entries.length === 0) continue
      const layer: Layer<Renderable, KeyEvent> = {
        priority: CONTEXT_PRIORITIES[ctx],
        ...(ctx === "global" ? {} : { mode: ctx }),
        bindings: entries.map(({ spec }) => ({
          key: spec.key,
          cmd: spec.command,
          desc: spec.description,
          group: ctx,
          preventDefault: false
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

  dispatchCommand(command: PsionicAnyKeyCommand): boolean {
    return this.keymap.dispatchCommand(command).ok
  }

  dispatch(input: KeymapInputEvent): KeymapDispatchOutcome {
    this.lastMatchedCommand = undefined
    this.lastMatchedSlashCommand = undefined
    this.lastHandled = false
    const hadPendingBefore = this.keymap.hasPendingSequence()
    let defaultPrevented = false
    const mods = {
      ctrl: Boolean(input.ctrl),
      shift: Boolean(input.shift),
      meta: Boolean(input.meta),
      super: Boolean(input.super),
      hyper: Boolean(input.hyper)
    }
    if (this.testHost) {
      const ev = this.testHost.press(input.name ?? "", mods)
      defaultPrevented = ev.defaultPrevented
      if (ev.defaultPrevented) input.preventDefault?.()
      if (ev.propagationStopped) input.stopPropagation?.()
    } else {
      const stroke = stringifyKeyStroke({ name: input.name ?? "", ...mods })
      const match = this.resolvedBindings.find(
        (b) => (b.context === "global" || b.context === this.mode.current()) && b.key === stroke
      )
      if (match && this.dispatchCommand(match.command)) {
        defaultPrevented = true
        input.preventDefault?.()
        input.stopPropagation?.()
      }
    }
    const pendingAfter = this.keymap.hasPendingSequence()
    if (pendingAfter) {
      defaultPrevented = true
      input.preventDefault?.()
    }
    return {
      handled: this.lastHandled || pendingAfter || (hadPendingBefore && defaultPrevented),
      pending: pendingAfter,
      ...(this.lastMatchedCommand ? { command: this.lastMatchedCommand } : {}),
      ...(this.lastMatchedSlashCommand ? { slashCommand: this.lastMatchedSlashCommand } : {}),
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
      this.watcher = fs.watch(dir, (_ev, filename) => {
        if (filename && String(filename) !== baseName) return
        if (this.reloadTimer) clearTimeout(this.reloadTimer)
        this.reloadTimer = setTimeout(() => {
          this.reloadTimer = undefined
          onReload?.(this.reloadKeybindings())
        }, 75)
      })
      this.watcher.unref?.()
    } catch {
      /* Best-effort hot-reload watcher */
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
        /* ignore */
      }
      this.watcher = undefined
    }
  }

  formatHelpSummary(): string {
    const lines: Array<string> = ["Keybindings (~/.openagents/psionic-code/keybindings.json):"]
    const catalog = this.getShortcutCatalog()
    for (const ctx of KEYMAP_CONTEXTS) {
      const ctxBindings = this.getBindings(ctx)
      if (ctxBindings.length === 0) continue
      lines.push(`  [${ctx}]`)
      const seen = new Set<string>()
      for (const b of ctxBindings) {
        if (seen.has(b.command)) continue
        seen.add(b.command)
        lines.push(
          `    ${(catalog.get(b.command)?.all ?? b.key).padEnd(18, " ")} ${b.description} (${b.command})`
        )
      }
    }
    return lines.join("\n")
  }

  dispose(): void {
    this.stopWatching()
    for (const dispose of this.layerDisposers.reverse()) dispose()
    this.layerDisposers = []
    this.mode.dispose()
    for (const dispose of this.coreDisposers.reverse()) dispose()
    this.coreDisposers.length = 0
    this.testHost?.destroy()
  }
}
