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
import { Icon } from "./Icon.ts"
import { Kbd } from "./Kbd.ts"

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

const CATEGORY_TABS: ReadonlyArray<{
  readonly id: "all" | KeybindingCategory
  readonly label: string
}> = [
  { id: "all", label: "All" },
  { id: "Focus", label: "Focus" },
  { id: "Navigation", label: "Navigation" },
  { id: "Threads", label: "Threads" },
  { id: "Right Panel", label: "Right Panel" },
  { id: "Timeline", label: "Timeline" },
  { id: "Composer", label: "Composer" },
  { id: "Voice", label: "Voice" },
  { id: "Appearance", label: "Appearance" }
]

/**
 * Monochrome keyboard shortcut customization table for all workspace commands.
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
          validationError: `Invalid shortcut "${trimmed}". Example: mod+shift+k or f6`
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
        desc.description.toLowerCase().includes(q) ||
        desc.command.toLowerCase().includes(q) ||
        effectiveKey.toLowerCase().includes(q) ||
        (desc.defaultWhen ?? "").toLowerCase().includes(q)
      )
    })

    return h.div
      .class("flex flex-col gap-3")
      .attrs({
        "data-slot": "keybindings-editor",
        "data-testid": h.props.testId ?? "keybindings-editor"
      })
      .children(
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.div.class("flex items-center gap-2 min-w-[220px] flex-1").children(
            h.div.class("relative flex-1 max-w-sm").children(
              h.input
                .class("w-full h-8 rounded-md border border-default bg-surface px-2.5 text-xs text-primary placeholder:text-tertiary focus:outline-none focus:border-strong")
                .attrs({
                  type: "text",
                  placeholder: "Search commands or shortcuts…",
                  "aria-label": "Search keybindings",
                  "data-testid": "keybindings-search-input"
                })
                .prop("value", model.search)
                .on("input", ({ value }) => KeybindingsEditorMessage.UpdatedSearch({ value }))
            ),
            h.span
              .class("text-xs text-tertiary font-mono tabular-nums")
              .children(`${filtered.length} / ${DEFAULT_KEYBINDING_DESCRIPTORS.length}`)
          ),
          h.button
            .class("inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-default bg-surface-secondary text-xs text-secondary hover:text-primary hover:border-strong cursor-pointer")
            .attrs({
              type: "button",
              "data-testid": "keybindings-reset-all"
            })
            .prop("disabled", h.props.overrides.length === 0)
            .on("click", KeybindingsEditorMessage.ClickedResetAll())
            .children(
              Icon(h, { name: "rotate-ccw", size: 12 }),
              "Reset all"
            )
        ),

        h.div
          .class("flex flex-wrap items-center gap-1")
          .attrs({ role: "tablist", "aria-label": "Keybinding categories" })
          .children(
            ...CATEGORY_TABS.map((cat) => {
              const active = model.category === cat.id
              return h.button
                .key(cat.id)
                .class(
                  [
                    "px-2.5 py-1 rounded-md text-xs border transition-colors cursor-pointer",
                    active
                      ? "bg-surface-secondary text-primary border-strong font-medium"
                      : "bg-transparent text-secondary border-subtle hover:text-primary hover:border-default"
                  ].join(" ")
                )
                .attrs({
                  type: "button",
                  role: "tab",
                  "aria-selected": active ? "true" : "false",
                  "data-testid": `keybindings-cat-${cat.id.toLowerCase().replace(/\s+/g, "-")}`
                })
                .on("click", KeybindingsEditorMessage.SelectedCategory({ category: cat.id }))
                .children(cat.label)
            })
          ),

        model.validationError
          ? h.div
              .class("rounded-md border border-strong bg-surface-secondary px-3 py-2 text-xs text-primary")
              .attrs({ role: "alert", "data-testid": "keybindings-error" })
              .children(model.validationError)
          : null,

        h.div.class("rounded-lg border border-default overflow-hidden divide-y divide-subtle bg-surface").children(
          ...filtered.map((desc) => {
            const customKey = overrideMap.get(desc.command)
            const effectiveKey = customKey ?? desc.defaultKey
            const isOverridden = customKey !== undefined && customKey !== desc.defaultKey
            const isRecording = model.recordingCommand === desc.command

            return h.div
              .key(desc.command)
              .class("flex items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-surface-secondary/40")
              .attrs({
                "data-command": desc.command,
                "data-overridden": isOverridden ? "true" : undefined,
                "data-testid": `keybinding-row-${desc.command}`
              })
              .children(
                h.div.class("min-w-0 flex-1").children(
                  h.div.class("flex items-center gap-2").children(
                    h.span.class("font-medium text-primary").children(desc.label),
                    h.span.class("font-mono text-[10px] text-tertiary").children(desc.command),
                    isOverridden
                      ? h.span
                          .class("font-mono text-[10px] border border-default rounded px-1 text-secondary")
                          .children("Modified")
                      : null
                  ),
                  h.div.class("flex items-center gap-2 mt-0.5 text-[11px] text-tertiary").children(
                    h.span.class("truncate").children(desc.description),
                    desc.defaultWhen
                      ? h.span
                          .class("font-mono text-[10px] text-tertiary bg-surface-secondary px-1 rounded shrink-0")
                          .children(`when: ${desc.defaultWhen}`)
                      : null
                  )
                ),

                isRecording
                  ? h.div.class("flex items-center gap-1.5 shrink-0").children(
                      h.input
                        .class("w-36 h-7 rounded border border-strong bg-surface px-2 font-mono text-xs text-primary focus:outline-none")
                        .attrs({
                          type: "text",
                          placeholder: "Press shortcut…",
                          "aria-label": `Record shortcut for ${desc.label}`,
                          "data-testid": `keybinding-input-${desc.command}`
                        })
                        .prop("value", model.draftKey)
                        .on("input", ({ value }) =>
                          KeybindingsEditorMessage.UpdatedDraftKey({ value })
                        )
                        .on("keydown", ({ key, meta, ctrl, alt, shift }) => {
                          if (key === "Escape") {
                            return KeybindingsEditorMessage.CancelledRecording()
                          }
                          if (key === "Enter" && !meta && !ctrl && !alt) {
                            return KeybindingsEditorMessage.SavedDraftKey({
                              command: desc.command
                            })
                          }
                          const captured = serializeKeyboardEventToShortcut({
                            key,
                            meta,
                            ctrl,
                            alt,
                            shift
                          })
                          if (captured && (meta || ctrl || alt || /^f\d+$/i.test(captured))) {
                            return KeybindingsEditorMessage.CapturedKey({
                              command: desc.command,
                              shortcut: captured
                            })
                          }
                          return undefined
                        }),
                      h.button
                        .class("h-7 px-2 rounded border border-strong bg-surface-secondary text-xs text-primary cursor-pointer")
                        .attrs({
                          type: "button",
                          "data-testid": `keybinding-save-${desc.command}`
                        })
                        .on("click", KeybindingsEditorMessage.SavedDraftKey({ command: desc.command }))
                        .children("Save"),
                      h.button
                        .class("h-7 px-2 rounded border border-subtle text-xs text-secondary hover:text-primary cursor-pointer")
                        .attrs({ type: "button" })
                        .on("click", KeybindingsEditorMessage.CancelledRecording())
                        .children("Cancel")
                    )
                  : h.div.class("flex items-center gap-1.5 shrink-0").children(
                      h.button
                        .class("inline-flex items-center gap-1.5 h-7 px-2 rounded border border-subtle hover:border-default bg-surface-secondary/50 cursor-pointer")
                        .attrs({
                          type: "button",
                          title: "Click to change shortcut",
                          "data-testid": `keybinding-edit-${desc.command}`
                        })
                        .on(
                          "click",
                          KeybindingsEditorMessage.StartedRecording({
                            command: desc.command,
                            currentKey: effectiveKey
                          })
                        )
                        .children(Kbd(h, formatShortcutForDisplay(effectiveKey))),
                      isOverridden
                        ? h.button
                            .class("inline-flex items-center justify-center w-6 h-6 rounded text-tertiary hover:text-primary hover:bg-surface-secondary cursor-pointer")
                            .attrs({
                              type: "button",
                              "aria-label": `Reset ${desc.label} to default`,
                              title: `Reset to ${formatShortcutForDisplay(desc.defaultKey)}`,
                              "data-testid": `keybinding-reset-${desc.command}`
                            })
                            .on("click", KeybindingsEditorMessage.ClickedResetCommand({ command: desc.command }))
                            .children(Icon(h, { name: "rotate-ccw", size: 12 }))
                        : null
                    )
              )
          })
        )
      )
  }
})
