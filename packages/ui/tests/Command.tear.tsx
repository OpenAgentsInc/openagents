/**
 * Tear Browser Component Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for `@openagentsinc/ui` `Command` palette.
 *
 * Mounts the real `@openagentsinc/ui` `Command` component inside headless Chromium via
 * `effect/ui/html` `BrowserHost`, drives typing, arrow navigation, Enter selection, and
 * Escape/clear, and verifies active highlight / disabled-skip / selection invariants.
 */
import { Effect, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { assert, choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import { browser, type MountContext } from "@anomaly/tear-browser"
import {
  Command,
  filterAndSortCommandItems,
  navigateCommandSelection,
  resolveActiveCommandValue,
  type CommandItem
} from "../src/Command.ts"

const COMMAND_ITEMS: ReadonlyArray<CommandItem> = [
  { value: "new_chat", label: "New chat", group: "actions" },
  { value: "open_file", label: "Open file", group: "actions" },
  { value: "disabled_cmd", label: "Restricted action", group: "actions", disabled: true },
  { value: "switch_model", label: "Switch model", group: "settings" }
]

const CommandModel = Schema.Struct({
  query: Schema.String,
  activeValue: Schema.NullOr(Schema.String),
  selected: Schema.Array(Schema.String)
})

const CommandMsg = Schema.Union([
  Schema.TaggedStruct("Query", { value: Schema.String }),
  Schema.TaggedStruct("Highlight", { value: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("Select", { value: Schema.String }),
  Schema.TaggedStruct("Key", { key: Schema.String })
])

export function mount(root: HTMLElement, ctx: MountContext): void {
  const allowDisabledBug = ctx.bug === "allow-disabled-select"

  const Demo = Html.component({
    name: "TearCommandDemo",
    model: CommandModel,
    message: CommandMsg,
    restore: false
  }).make({
    init: () => ({
      query: "",
      activeValue: "new_chat",
      selected: []
    }),
    update: {
      Query: ($, msg) => {
        const filtered = filterAndSortCommandItems({ items: COMMAND_ITEMS, query: msg.value })
        const nextActive = resolveActiveCommandValue(filtered.items, $.model.activeValue)
        return $.evolve({ query: msg.value, activeValue: nextActive })
      },
      Highlight: ($, msg) => $.evolve({ activeValue: msg.value }),
      Select: ($, msg) => {
        const target = COMMAND_ITEMS.find((i) => i.value === msg.value)
        if (!target) return $.model
        if (target.disabled && !allowDisabledBug) return $.model
        return $.evolve({ selected: [...$.model.selected, msg.value] })
      },
      Key: ($, msg) => {
        const filtered = filterAndSortCommandItems({ items: COMMAND_ITEMS, query: $.model.query })
        if (msg.key === "Escape") {
          return $.evolve({ query: "", activeValue: resolveActiveCommandValue(filtered.items, null) })
        }
        const nav = navigateCommandSelection({
          items: filtered.items,
          activeValue: $.model.activeValue,
          key: msg.key,
          loop: true
        })
        if (nav && nav.kind === "highlight") {
          return $.evolve({ activeValue: nav.value })
        }
        if (nav && nav.kind === "select" && nav.value) {
          const item = COMMAND_ITEMS.find((i) => i.value === nav.value)
          if (item && (!item.disabled || allowDisabledBug)) {
            return $.evolve({ selected: [...$.model.selected, nav.value] })
          }
        }
        return $.model
      }
    },
    view: (h, model) =>
      h.div
        .attrs({
          style: "background:#000;color:#fff;padding:24px;min-height:100vh",
          "data-testid": "tear-command-root",
          "data-selected": model.selected.join(","),
          "data-active": model.activeValue ?? ""
        })
        .children(
          Command(h, {
            items: COMMAND_ITEMS,
            groups: [
              { id: "actions", heading: "Actions" },
              { id: "settings", heading: "Settings" }
            ],
            query: model.query,
            value: model.activeValue,
            testId: "tear-cmd",
            onQueryChange: (value) => ({ _tag: "Query", value }),
            onValueChange: (value) => ({ _tag: "Highlight", value }),
            onSelect: (value) => ({ _tag: "Select", value }),
            onKeyDown: (ev) => ({ _tag: "Key", key: ev.key })
          }),
          h.button
            .attrs({
              type: "button",
              "data-testid": "try-disabled-select",
              style: "margin-top:12px"
            })
            .on("click", () => ({ _tag: "Select", value: "disabled_cmd" }))
            .children("Trigger restricted")
        )
  })

  Layer.launch(BrowserHost.mount(Demo, {}, root, { head: false })).pipe(Effect.runFork)
}

export type CommandUiAction =
  | { readonly op: "type"; readonly query: string }
  | { readonly op: "key"; readonly key: "ArrowDown" | "ArrowUp" | "Enter" | "Escape" }
  | { readonly op: "clickDisabled" }

export interface CommandUiSnapshot {
  readonly query: string
  readonly activeValue: string
  readonly selected: readonly string[]
  readonly visibleOptionCount: number
}

const uiHost = browser<void, CommandUiAction, CommandUiSnapshot>({
  viewport: { width: 960, height: 640 },
  act: async (page, action) => {
    if (action.op === "type") {
      await page.evaluate((q) => {
        const el = document.querySelector<HTMLInputElement>('[data-testid="tear-cmd-input"]')
        if (!el) return
        el.value = q
        el.dispatchEvent(new Event("input", { bubbles: true }))
      }, action.query)
      return { ok: true }
    }
    if (action.op === "key") {
      await page.evaluate((key) => {
        const el = document.querySelector<HTMLInputElement>('[data-testid="tear-cmd-input"]')
        if (!el) return
        el.focus()
        el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
      }, action.key)
      return { ok: true }
    }
    await page.evaluate(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="try-disabled-select"]')?.click()
    })
    return { ok: true }
  },
  observe: async (page) =>
    page.evaluate(() => {
      const root = document.querySelector('[data-testid="tear-command-root"]')
      const input = document.querySelector<HTMLInputElement>('[data-testid="tear-cmd-input"]')
      const rawSelected = root?.getAttribute("data-selected") ?? ""
      return {
        query: input?.value ?? "",
        activeValue: root?.getAttribute("data-active") ?? "",
        selected: rawSelected.length > 0 ? rawSelected.split(",") : [],
        visibleOptionCount: document.querySelectorAll('[role="option"]').length
      }
    })
})

export type CommandSystemAction = { readonly ui: CommandUiAction }

export default test<CommandSystemAction, { seq: number }, { ui: typeof uiHost }>({
  id: "ui-command-palette",
  description: "Browser UI state-tree exploration of @openagentsinc/ui Command palette",
  bug: "allow-disabled-select",
  maxSteps: 10,
  hosts: { ui: uiHost },

  state: () => ({ seq: 1 }),

  choices(): Choice<CommandSystemAction>[] {
    return [
      choice({ ui: { op: "type", query: "" } }, 2),
      choice({ ui: { op: "type", query: "chat" } }, 2),
      choice({ ui: { op: "type", query: "model" } }, 2),
      choice({ ui: { op: "type", query: "restricted" } }, 2),
      choice({ ui: { op: "key", key: "ArrowDown" } }, 3),
      choice({ ui: { op: "key", key: "ArrowUp" } }, 2),
      choice({ ui: { op: "key", key: "Enter" } }, 3),
      choice({ ui: { op: "key", key: "Escape" } }, 2),
      choice({ ui: { op: "clickDisabled" } }, 3)
    ]
  },

  check(w) {
    const snap = w.snapshots.ui
    assert(
      !snap.selected.includes("disabled_cmd"),
      "disabled-command-never-selected",
      `disabled_cmd was selected: ${snap.selected.join(",")}`
    )
    expect(snap.activeValue === "disabled_cmd", "disabled-command-never-highlighted").toEqual(false)
  }
})
