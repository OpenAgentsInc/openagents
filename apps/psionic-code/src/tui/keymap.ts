/**
 * Layer 7 — Declarative `@opentui/keymap` layered keybinding dispatcher with user
 * overrides (`~/.openagents/psionic-code/keybindings.json`), multi-key chord support,
 * `command:<slashName>` bindings, reserved-shortcut validation, raw-JSON duplicate-key
 * detection, and live hot-reload.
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
  "vim",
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

export const KEYMAP_CONTEXTS: ReadonlyArray<KeymapContext> = [
  "global",
  "composer",
  "vim",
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
]

export const CONTEXT_PRIORITIES: Readonly<Record<KeymapContext, number>> = {
  global: 100,
  transcript: 150,
  composer: 200,
  vim: 220,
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
  "global.openGlobalSearch",
  "global.openHelp",
  "global.openRewind",
  "global.suspend",
  "global.interruptOrExit",
  "global.cancelOrBack",
  // Composer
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
  // Autocomplete
  "autocomplete.prev",
  "autocomplete.next",
  "autocomplete.accept",
  "autocomplete.completeLcp",
  "autocomplete.cancel",
  // History search
  "historySearch.next",
  "historySearch.prev",
  "historySearch.accept",
  "historySearch.edit",
  "historySearch.cancel",
  // Transcript / Search
  "transcript.scrollUp",
  "transcript.scrollDown",
  "transcript.pageUp",
  "transcript.pageDown",
  "transcript.jumpBottom",
  "search.next",
  "search.prev",
  "search.cancel",
  // Modal / Tabs / Help / Confirmation
  "modal.close",
  "modal.confirm",
  "tabs.next",
  "tabs.prev",
  "help.close",
  "confirmation.confirm",
  "confirmation.cancel",
  // Approval
  "approval.allow",
  "approval.allowSession",
  "approval.deny",
  "approval.feedback",
  "approval.explain",
  "approval.debug",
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

/**
 * Dynamic slash-command keybinding target (e.g. `"command:diff"`, `"command:compact"`,
 * `"command:plugin:lint"`).
 */
export type SlashKeyCommand = `command:${string}`

export type PsionicAnyKeyCommand = PsionicKeyCommand | SlashKeyCommand

const KNOWN_COMMANDS = new Set<string>(PsionicKeyCommand.literals)
const KNOWN_CONTEXTS = new Set<string>(KEYMAP_CONTEXTS)
const SLASH_COMMAND_BINDING_REGEX = /^command:([a-zA-Z0-9][a-zA-Z0-9:_-]*)$/

export function parseSlashKeyCommand(command: string): string | undefined {
  const match = SLASH_COMMAND_BINDING_REGEX.exec(command.trim())
  return match ? match[1] : undefined
}

export function isValidKeymapCommand(command: string): command is PsionicAnyKeyCommand {
  return KNOWN_COMMANDS.has(command) || parseSlashKeyCommand(command) !== undefined
}

export interface KeybindingSpec {
  readonly context: KeymapContext
  readonly key: string
  readonly command: PsionicAnyKeyCommand
  readonly description: string
  readonly source: "default" | "user"
}

export const DEFAULT_KEYBINDINGS: ReadonlyArray<Omit<KeybindingSpec, "source">> = [
  // Global layer (picker chords live on `ctrl+x` so readline `ctrl+k` kill-to-EOL stays free)
  {
    context: "global",
    key: "ctrl+o",
    command: "global.toggleThinking",
    description: "Toggle verbose transcript & thinking traces"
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
    key: "ctrl+x ctrl+m",
    command: "global.openModelPicker",
    description: "Open interactive model picker"
  },
  {
    context: "global",
    key: "ctrl+x ctrl+t",
    command: "global.openThemePicker",
    description: "Open interactive theme picker"
  },
  {
    context: "global",
    key: "ctrl+x ctrl+c",
    command: "global.openConfigPicker",
    description: "Open interactive settings overlay"
  },
  {
    context: "global",
    key: "ctrl+x ctrl+p",
    command: "global.openMcpPicker",
    description: "Open interactive MCP server overlay"
  },
  {
    context: "global",
    key: "ctrl+x ctrl+f",
    command: "global.openGlobalSearch",
    description: "Open unified global search palette"
  },
  {
    context: "global",
    key: "ctrl+z",
    command: "global.suspend",
    description: "Suspend Psionic Code to background shell"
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
    key: "ctrl+_",
    command: "composer.undo",
    description: "Undo composer edit (readline)"
  },
  {
    context: "composer",
    key: "ctrl+shift+-",
    command: "composer.undo",
    description: "Undo composer edit"
  },
  {
    context: "composer",
    key: "ctrl+y",
    command: "composer.yank",
    description: "Yank most recent killed text from kill-ring"
  },
  {
    context: "composer",
    key: "meta+y",
    command: "composer.yankPop",
    description: "Cycle kill-ring entry in place"
  },
  {
    context: "composer",
    key: "ctrl+v",
    command: "composer.pasteImage",
    description: "Attach clipboard image"
  },
  {
    context: "composer",
    key: "meta+v",
    command: "composer.pasteImage",
    description: "Attach clipboard image (Windows/Alt)"
  },

  // Autocomplete layer
  {
    context: "autocomplete",
    key: "up",
    command: "autocomplete.prev",
    description: "Select previous suggestion"
  },
  {
    context: "autocomplete",
    key: "down",
    command: "autocomplete.next",
    description: "Select next suggestion"
  },
  {
    context: "autocomplete",
    key: "tab",
    command: "autocomplete.completeLcp",
    description: "Complete longest common prefix or accept suggestion"
  },
  {
    context: "autocomplete",
    key: "return",
    command: "autocomplete.accept",
    description: "Accept highlighted suggestion"
  },
  {
    context: "autocomplete",
    key: "escape",
    command: "autocomplete.cancel",
    description: "Dismiss autocomplete popup"
  },

  // Reverse history search layer
  {
    context: "historySearch",
    key: "ctrl+r",
    command: "historySearch.next",
    description: "Next older history match"
  },
  {
    context: "historySearch",
    key: "ctrl+s",
    command: "historySearch.prev",
    description: "Previous newer history match"
  },
  {
    context: "historySearch",
    key: "return",
    command: "historySearch.accept",
    description: "Accept matched history entry"
  },
  {
    context: "historySearch",
    key: "tab",
    command: "historySearch.edit",
    description: "Load matched history entry into composer for editing"
  },
  {
    context: "historySearch",
    key: "escape",
    command: "historySearch.cancel",
    description: "Cancel history search and restore draft"
  },

  // Transcript search layer
  {
    context: "search",
    key: "return",
    command: "search.next",
    description: "Jump to next transcript match"
  },
  {
    context: "search",
    key: "shift+return",
    command: "search.prev",
    description: "Jump to previous transcript match"
  },
  {
    context: "search",
    key: "escape",
    command: "search.cancel",
    description: "Close transcript search"
  },

  // Modal / Tabs / Help / Confirmation layers
  {
    context: "modal",
    key: "escape",
    command: "modal.close",
    description: "Close active modal"
  },
  {
    context: "modal",
    key: "return",
    command: "modal.confirm",
    description: "Confirm modal selection"
  },
  {
    context: "tabs",
    key: "tab",
    command: "tabs.next",
    description: "Switch to next modal tab"
  },
  {
    context: "tabs",
    key: "shift+tab",
    command: "tabs.prev",
    description: "Switch to previous modal tab"
  },
  {
    context: "help",
    key: "escape",
    command: "help.close",
    description: "Close shortcut help overlay"
  },
  {
    context: "confirmation",
    key: "return",
    command: "confirmation.confirm",
    description: "Confirm action"
  },
  {
    context: "confirmation",
    key: "escape",
    command: "confirmation.cancel",
    description: "Cancel confirmation dialog"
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
  {
    context: "approval",
    key: "ctrl+e",
    command: "approval.explain",
    description: "Toggle approval risk explanation"
  },
  {
    context: "approval",
    key: "ctrl+d",
    command: "approval.debug",
    description: "Toggle permission rule debug trace"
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

// ============================================================================
// Reserved Shortcuts Validation
// ============================================================================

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

function canonicalizeStrokeForReservation(rawStroke: string): string {
  const parts = rawStroke
    .trim()
    .toLowerCase()
    .split("+")
    .filter((p) => p.length > 0)
  if (parts.length === 0) return ""
  const key = parts[parts.length - 1]!
  const mods = parts.slice(0, -1).map((mod) => {
    if (mod === "control" || mod === "c") return "ctrl"
    if (mod === "alt" || mod === "option" || mod === "opt" || mod === "m") return "meta"
    if (mod === "cmd" || mod === "command") return "super"
    if (mod === "s") return "shift"
    return mod
  })
  mods.sort()
  return mods.length > 0 ? `${mods.join("+")}+${key}` : key
}

export function validateReservedShortcut(
  keySequence: string,
  platform: NodeJS.Platform = process.platform
): ReservedShortcutCheck {
  const strokes = keySequence
    .trim()
    .split(/\s+/)
    .filter((s) => s.length > 0)
  if (strokes.length === 0) return { reserved: false }
  // Check the leading stroke (or single stroke)
  const first = canonicalizeStrokeForReservation(strokes[0]!)
  if (strokes.length === 1 && NON_REBINDABLE_SHORTCUTS[first]) {
    return {
      reserved: true,
      severity: "error",
      reason: NON_REBINDABLE_SHORTCUTS[first]
    }
  }
  if (strokes.length === 1 && TERMINAL_RESERVED_SHORTCUTS[first]) {
    return {
      reserved: true,
      severity: "warning",
      reason: TERMINAL_RESERVED_SHORTCUTS[first]
    }
  }
  if (platform === "darwin" && strokes.length === 1 && MACOS_RESERVED_SHORTCUTS[first]) {
    return {
      reserved: true,
      severity: "warning",
      reason: MACOS_RESERVED_SHORTCUTS[first]
    }
  }
  return { reserved: false }
}

// ============================================================================
// Raw JSON Duplicate-Key Scanner
// ============================================================================

/**
 * Scans a raw JSON string for duplicate keys within the same JSON object before
 * `JSON.parse()` silently collapses them.
 */
export function findRawJsonDuplicateKeys(
  rawJson: string
): ReadonlyArray<{ readonly key: string; readonly path: string }> {
  const duplicates: Array<{ readonly key: string; readonly path: string }> = []
  let pos = 0
  const len = rawJson.length

  const skipWhitespace = (): void => {
    while (pos < len && /\s/.test(rawJson[pos]!)) pos += 1
  }

  const readString = (): string | undefined => {
    if (rawJson[pos] !== '"') return undefined
    pos += 1
    let out = ""
    while (pos < len) {
      const ch = rawJson[pos]!
      if (ch === "\\") {
        pos += 1
        if (pos >= len) return undefined
        const esc = rawJson[pos]!
        if (esc === "u") {
          const hex = rawJson.slice(pos + 1, pos + 5)
          if (hex.length === 4 && /^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(Number.parseInt(hex, 16))
            pos += 5
            continue
          }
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

  const parseValue = (currentPath: string): void => {
    skipWhitespace()
    if (pos >= len) return
    const ch = rawJson[pos]!
    if (ch === "{") {
      pos += 1
      const seen = new Set<string>()
      skipWhitespace()
      if (rawJson[pos] === "}") {
        pos += 1
        return
      }
      while (pos < len) {
        skipWhitespace()
        const key = readString()
        if (key === undefined) return
        const childPath = currentPath.length > 0 ? `${currentPath}.${key}` : key
        if (seen.has(key)) {
          duplicates.push({ key, path: childPath })
        } else {
          seen.add(key)
        }
        skipWhitespace()
        if (rawJson[pos] !== ":") return
        pos += 1
        parseValue(childPath)
        skipWhitespace()
        if (rawJson[pos] === ",") {
          pos += 1
          continue
        }
        if (rawJson[pos] === "}") {
          pos += 1
          return
        }
        return
      }
      return
    }
    if (ch === "[") {
      pos += 1
      skipWhitespace()
      if (rawJson[pos] === "]") {
        pos += 1
        return
      }
      let idx = 0
      while (pos < len) {
        parseValue(`${currentPath}[${idx}]`)
        idx += 1
        skipWhitespace()
        if (rawJson[pos] === ",") {
          pos += 1
          continue
        }
        if (rawJson[pos] === "]") {
          pos += 1
          return
        }
        return
      }
      return
    }
    if (ch === '"') {
      readString()
      return
    }
    // Primitive (number, true, false, null)
    while (pos < len && !/[\s,}\]]/.test(rawJson[pos]!)) {
      pos += 1
    }
  }

  parseValue("")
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

export type PsionicCommandHandler = (
  command: PsionicAnyKeyCommand,
  event: KeymapEvent
) => boolean | void

export type PsionicSlashCommandHandler = (
  slashCommandName: string,
  event: KeymapEvent
) => boolean | void

export function resolveKeybindingsFilePath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "keybindings.json")
}

export function getDefaultKeybindingsTemplate(): string {
  return `${JSON.stringify(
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
}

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
    vim: ContextRecordSchema,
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

  const warnings: Array<KeybindingWarning> = []
  for (const dup of findRawJsonDuplicateKeys(raw)) {
    warnings.push({
      code: "duplicate_key",
      key: dup.key,
      message: `Duplicate JSON key '${dup.path}' in '${filePath}'; last entry wins.`
    })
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

  return { filePath, exists: true, overrides, warnings }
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

  constructor(platformOverride?: NodeJS.Platform) {
    const rawPlatform = platformOverride ?? process.platform
    const platform =
      rawPlatform === "darwin"
        ? "macos"
        : rawPlatform === "win32"
          ? "windows"
          : rawPlatform === "linux"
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
  readonly platform?: NodeJS.Platform | undefined
  readonly onCommand?: PsionicCommandHandler | undefined
  readonly onSlashCommand?: PsionicSlashCommandHandler | undefined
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
  private readonly platform: NodeJS.Platform
  private readonly explicitOverrides?: ReadonlyArray<UserKeybindingOverride> | undefined
  private readonly host: DirectKeymapHost
  private readonly keymap: Keymap<PsionicKeymapTarget, DirectKeymapEvent>
  private readonly commandHandlers = new Map<PsionicAnyKeyCommand, PsionicCommandHandler>()
  private fallbackHandler?: PsionicCommandHandler | undefined
  private slashCommandHandler?: PsionicSlashCommandHandler | undefined
  private activeContext: KeymapContext = "composer"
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
    this.explicitOverrides = options.overrides
    this.fallbackHandler = options.onCommand
    this.slashCommandHandler = options.onSlashCommand
    this.host = new DirectKeymapHost(this.platform)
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

  /**
   * Look up the currently active key sequence bound to `command` (preferring user
   * overrides and matching `context` if given) so HUD hints and help overlays stay
   * synchronized with user customizations.
   */
  getKeyForCommand(
    command: PsionicAnyKeyCommand,
    context?: KeymapContext
  ): string | undefined {
    const candidates = this.resolvedBindings.filter(
      (b) => b.command === command && (context === undefined || b.context === context)
    )
    if (candidates.length === 0) return undefined
    const userFirst = candidates.find((b) => b.source === "user")
    return (userFirst ?? candidates[0]!).key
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

      // Validate reserved shortcuts (non-rebindable blocked; terminal/macOS warned)
      const reservation = validateReservedShortcut(ov.key, this.platform)
      if (reservation.reserved) {
        this.warnings.push({
          code: "reserved_shortcut",
          context: ctx,
          key: ov.key,
          ...(ov.command ? { command: ov.command } : {}),
          message: `Key '${ov.key}' in context '${ctx}' is reserved: ${reservation.reason}.`
        })
        if (reservation.severity === "error") {
          continue
        }
      }

      const ctxMap = perContext.get(ctx)!
      const userSeen = userSeenPerContext.get(ctx)!

      // Null or empty command unbinds the key in this context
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

    // Detect chord prefix shadowing within each context (e.g. `ctrl+x` and `ctrl+x ctrl+m`)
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
            const slashName = parseSlashKeyCommand(spec.command)
            const explicitHandler = this.commandHandlers.get(spec.command)
            let result: boolean | void
            if (explicitHandler) {
              result = explicitHandler(spec.command, event)
            } else if (slashName && this.slashCommandHandler) {
              result = this.slashCommandHandler(slashName, event)
            } else if (this.fallbackHandler) {
              result = this.fallbackHandler(spec.command, event)
            } else {
              result = true
            }
            if (result === false) {
              return false
            }
            this.lastMatchedCommand = spec.command
            this.lastMatchedSlashCommand = slashName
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
    this.lastMatchedSlashCommand = undefined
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
