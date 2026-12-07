import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  DEFAULT_KEYBINDING_DESCRIPTORS,
  formatShortcutForDisplay,
  parseShortcut,
  serializeKeyboardEventToShortcut,
  type KeybindingCategory
} from "@openagentsinc/shared/keybindings.ts"
import { Button } from "./Button.ts"
import { Icon } from "./Icon.ts"
import { Input } from "./Input.ts"
import { Kbd } from "./Kbd.ts"
import { Select } from "./Select.ts"
import { SettingsNote, SettingsRow, SettingsSection } from "./workbench/SettingsSection.ts"

export const KeybindingOverrideEntry = Schema.Struct({
  command: Schema.String,
  key: Schema.String
})
export type KeybindingOverrideEntry = typeof KeybindingOverrideEntry.Type

export const KeybindingsEditorProps = Schema.Struct({
  overrides: Schema.Array(KeybindingOverrideEntry),
  testId: Schema.optional(Schema.String)
})
export type KeybindingsEditorProps = typeof KeybindingsEditorProps.Type

export const KeybindingsEditorEvents = UiSchema.TaggedEnum({
  UpdatedOverride: { command: Schema.String, key: Schema.String },
  ResetCommand: { command: Schema.String },
  ResetAll: {}
})
export type KeybindingsEditorEvents = typeof KeybindingsEditorEvents.Type

const CategoryFilterSchema = Schema.Literals([
  "all",
  "Focus",
  "Navigation",
  "Right Panel",
  "Threads",
  "Timeline",
  "Composer",
  "Voice",
  "Appearance"
])

const KeybindingsEditorModel = Schema.Struct({
  search: Schema.String,
  category: CategoryFilterSchema,
  recordingCommand: Schema.NullOr(Schema.String),
  draftKey: Schema.String,
  validationError: Schema.NullOr(Schema.String)
})

const KeybindingsEditorMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { value: Schema.String },
  SelectedCategory: { category: CategoryFilterSchema },
  StartedRecording: { command: Schema.String, currentKey: Schema.String },
  CancelledRecording: {},
  CapturedKey: { command: Schema.String, shortcut: Schema.String },
  UpdatedDraftKey: { value: Schema.String },
  SavedDraftKey: { command: Schema.String },
  ClickedResetCommand: { command: Schema.String },
  ClickedResetAll: {}
})

const CATEGORY_ITEMS: ReadonlyArray<{
  readonly value: "all" | KeybindingCategory
  readonly label: string
}> = [
  { value: "all", label: "All" },
  { value: "Focus", label: "Focus" },
  { value: "Navigation", label: "Navigation" },
  { value: "Threads", label: "Threads" },
  { value: "Right Panel", label: "Right Panel" },
  { value: "Timeline", label: "Timeline" },
  { value: "Composer", label: "Composer" },
  { value: "Voice", label: "Voice" },
  { value: "Appearance", label: "Appearance" }
]

const isCategoryFilter = (value: string): value is typeof CategoryFilterSchema.Type =>
  CATEGORY_ITEMS.some((item) => item.value === value)

/**
 * Keyboard shortcuts for every workspace command (docs/design/COMPONENT-LIBRARY.md §4.28).
 *
 * One flat row per command: its name on the left and its key chip on the right.
 * The chip is the edit affordance. The command id stays out of view: it is on
 * the row as `data-command` and search still matches it. Each description is
 * the row's hint. Reset for one command sits in the row's edit state.
 */
export const KeybindingsEditor = Html.component({
  name: "KeybindingsEditor",
  props: KeybindingsEditorProps,
  model: KeybindingsEditorModel,
  message: KeybindingsEditorMessage,
  events: KeybindingsEditorEvents,
  restore: false
}).make({
  init: () => ({
    search: "",
    category: "all" as const,
    recordingCommand: null,
    draftKey: "",
    validationError: null
  }),
  update: {
    UpdatedSearch: ($, { value }) => $.evolve({ search: value }),
    SelectedCategory: ($, { category }) => $.evolve({ category }),
    StartedRecording: ($, { command, currentKey }) =>
      $.evolve({
        recordingCommand: command,
        draftKey: currentKey,
        validationError: null
      }),
    CancelledRecording: ($) =>
      $.evolve({
        recordingCommand: null,
        draftKey: "",
        validationError: null
      }),
    CapturedKey: ($, { command, shortcut }) =>
      $.evolve({
        recordingCommand: null,
        draftKey: "",
        validationError: null
      }).emit(KeybindingsEditorEvents.UpdatedOverride({ command, key: shortcut })),
    UpdatedDraftKey: ($, { value }) => $.evolve({ draftKey: value, validationError: null }),
    SavedDraftKey: ($, { command }) => {
      const trimmed = $.model.draftKey.trim()
      if (trimmed.length === 0) {
        return $.evolve({ recordingCommand: null, draftKey: "", validationError: null }).emit(
          KeybindingsEditorEvents.ResetCommand({ command })
        )
      }
      if (!parseShortcut(trimmed)) {
        return $.evolve({
          validationError: `"${trimmed}" is not a shortcut. Try mod+shift+k or f6.`
        })
      }
      return $.evolve({ recordingCommand: null, draftKey: "", validationError: null }).emit(
        KeybindingsEditorEvents.UpdatedOverride({ command, key: trimmed })
      )
    },
    ClickedResetCommand: ($, { command }) =>
      $.evolve({ recordingCommand: null, validationError: null }).emit(
        KeybindingsEditorEvents.ResetCommand({ command })
      ),
    ClickedResetAll: ($) =>
      $.evolve({ recordingCommand: null, validationError: null }).emit(
        KeybindingsEditorEvents.ResetAll()
      )
  },
  view: (h, model) => {
    const overrideMap = new Map<string, string>()
    for (const entry of h.props.overrides) {
      overrideMap.set(entry.command, entry.key)
    }

    const q = model.search.trim().toLowerCase()
    const filtered = DEFAULT_KEYBINDING_DESCRIPTORS.filter((desc) => {
      if (model.category !== "all" && desc.category !== model.category) return false
      if (q.length === 0) return true
      const effectiveKey = overrideMap.get(desc.command) ?? desc.defaultKey
      return (
        desc.label.toLowerCase().includes(q) ||
        (desc.description ?? "").toLowerCase().includes(q) ||
        desc.command.toLowerCase().includes(q) ||
        effectiveKey.toLowerCase().includes(q) ||
        (desc.defaultWhen ?? "").toLowerCase().includes(q)
      )
    })

    const recordRow = (desc: (typeof filtered)[number], isOverridden: boolean) =>
      h.span.class("oa-settings-value").children(
        Input(h, {
          value: model.draftKey,
          size: "sm",
          placeholder: "Press keys",
          ariaLabel: `Record shortcut for ${desc.label}`,
          testId: `keybinding-input-${desc.command}`,
          className: "oa-keybinding-record",
          onInput: (value) => KeybindingsEditorMessage.UpdatedDraftKey({ value }),
          onKeyDown: ({ key, meta, ctrl, alt, shift }) => {
            if (key === "Escape") {
              return KeybindingsEditorMessage.CancelledRecording()
            }
            if (key === "Enter" && !meta && !ctrl && !alt) {
              return KeybindingsEditorMessage.SavedDraftKey({ command: desc.command })
            }
            const captured = serializeKeyboardEventToShortcut({ key, meta, ctrl, alt, shift })
            if (captured && (meta || ctrl || alt || /^f\d+$/i.test(captured))) {
              return KeybindingsEditorMessage.CapturedKey({
                command: desc.command,
                shortcut: captured
              })
            }
            return undefined
          }
        }),
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "xs",
          attrs: { "data-testid": `keybinding-save-${desc.command}` },
          onClick: KeybindingsEditorMessage.SavedDraftKey({ command: desc.command }),
          children: "Save"
        }),
        isOverridden
          ? Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            uniform: true,
            attrs: {
              "aria-label": `Reset ${desc.label} to ${formatShortcutForDisplay(desc.defaultKey)}`,
              "data-testid": `keybinding-reset-${desc.command}`
            },
            onClick: KeybindingsEditorMessage.ClickedResetCommand({ command: desc.command }),
            children: Icon(h, { name: "rotate-ccw", size: 14 })
          })
          : null,
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "xs",
          uniform: true,
          attrs: {
            "aria-label": "Cancel",
            "data-testid": `keybinding-cancel-${desc.command}`
          },
          onClick: KeybindingsEditorMessage.CancelledRecording(),
          children: Icon(h, { name: "x", size: 14 })
        })
      )

    return h.div
      .class("oa-keybindings")
      .attrs({
        "data-slot": "keybindings-editor",
        "data-testid": h.props.testId ?? "keybindings-editor"
      })
      .children(
        h.div.class("oa-settings-toolbar").children(
          Input(h, {
            value: model.search,
            size: "sm",
            placeholder: "Search",
            ariaLabel: "Search keybindings",
            testId: "keybindings-search-input",
            className: "oa-settings-toolbar-grow",
            startAdornment: Icon(h, { name: "search", size: 14 }),
            onInput: (value) => KeybindingsEditorMessage.UpdatedSearch({ value })
          }),
          Select(h, {
            key: "keybindings-category",
            props: {
              value: model.category,
              items: CATEGORY_ITEMS,
              size: "sm",
              variant: "ghost",
              ariaLabel: "Keybinding group",
              testId: "keybindings-category"
            },
            onEmit: {
              Picked: ({ value }) =>
                isCategoryFilter(value)
                  ? KeybindingsEditorMessage.SelectedCategory({ category: value })
                  : undefined
            }
          }),
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "sm",
            disabled: h.props.overrides.length === 0,
            attrs: { "data-testid": "keybindings-reset-all" },
            onClick: KeybindingsEditorMessage.ClickedResetAll(),
            children: "Reset all"
          })
        ),
        model.validationError
          ? SettingsNote(h, {
            text: model.validationError,
            tone: "alert",
            testId: "keybindings-error"
          })
          : null,
        SettingsSection(h, {
          title: "Keybindings",
          hideTitle: true,
          rows: filtered.map((desc) => {
            const customKey = overrideMap.get(desc.command)
            const effectiveKey = customKey ?? desc.defaultKey
            const isOverridden = customKey !== undefined && customKey !== desc.defaultKey
            const isRecording = model.recordingCommand === desc.command
            const hintId = `keybinding-hint-${desc.command.replace(/[^a-zA-Z0-9_-]/g, "-")}`
            return SettingsRow(h, {
              key: desc.command,
              label: desc.label,
              testId: `keybinding-row-${desc.command}`,
              attrs: {
                "data-command": desc.command,
                "data-overridden": isOverridden ? "true" : undefined,
                "data-recording": isRecording ? "true" : undefined
              },
              hint: desc.description !== undefined
                ? { id: hintId, name: desc.category, icon: "keyboard", sentence: desc.description }
                : undefined,
              control: isRecording
                ? recordRow(desc, isOverridden)
                : Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  attrs: {
                    "aria-label": `Change shortcut for ${desc.label}`,
                    "data-testid": `keybinding-edit-${desc.command}`
                  },
                  onClick: KeybindingsEditorMessage.StartedRecording({
                    command: desc.command,
                    currentKey: effectiveKey
                  }),
                  children: Kbd(h, formatShortcutForDisplay(effectiveKey))
                })
            })
          })
        }),
        filtered.length === 0
          ? SettingsNote(h, { text: "No matching shortcuts.", testId: "keybindings-empty" })
          : null
      )
  }
})
