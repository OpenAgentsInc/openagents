import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import {
  Command,
  CommandDialog,
  type CommandGroup,
  type CommandItem,
  commandScore,
  defaultCommandFilter,
  filterAndSortCommandItems,
  navigateCommandSelection,
  resolveActiveCommandValue
} from "../src/Command.ts"

describe("commandScore (ported from dip/cmdk)", () => {
  it("gives an exact continuous match a score of 1", () => {
    expect(commandScore("Apple", "Apple")).toBe(1)
    expect(commandScore("Settings", "Settings")).toBe(1)
  })

  it("ranks exact/prefix matches above partial and character-jump matches", () => {
    const exact = commandScore("html", "html")
    const prefix = commandScore("html5", "html")
    const wordJump = commandScore("Hyper Text Markup Language", "html")
    const scattered = commandScore("something else html", "html")

    expect(exact).toBeGreaterThan(prefix)
    expect(prefix).toBeGreaterThan(wordJump)
    expect(wordJump).toBeGreaterThan(0)
    expect(scattered).toBeGreaterThan(0)
  })

  it("prefers exact-case matches slightly over case-insensitive matches", () => {
    expect(commandScore("HTML", "HM")).toBeGreaterThan(commandScore("haml", "HM"))
  })

  it("prefers fewer skipped characters", () => {
    expect(commandScore("bad", "bd")).toBeGreaterThan(commandScore("bard", "bd"))
  })

  it("handles transposed characters with a strong penalty", () => {
    const direct = commandScore("ouch", "uc")
    const transposed = commandScore("curtain", "uc")
    expect(direct).toBeGreaterThan(transposed)
    expect(transposed).toBeGreaterThan(0)
  })

  it("matches across keywords aliases", () => {
    expect(commandScore("Apple", "fruit")).toBe(0)
    expect(commandScore("Apple", "fruit", ["fruit", "orchard"])).toBeGreaterThan(0)
    expect(defaultCommandFilter("Settings", "prefs", ["preferences"])).toBeGreaterThan(0)
  })

  it("returns 0 when characters do not match", () => {
    expect(commandScore("Apple", "zzz")).toBe(0)
    expect(commandScore("", "a")).toBe(0)
  })

  it("normalizes hyphens and spaces", () => {
    expect(commandScore("new-chat", "new chat")).toBeGreaterThan(0.9)
    expect(commandScore("New Chat", "new-chat")).toBeGreaterThan(0.9)
  })
})

describe("filterAndSortCommandItems & navigateCommandSelection", () => {
  const groups: ReadonlyArray<CommandGroup> = [
    { id: "actions", heading: "Actions", separatorAfter: true },
    { id: "threads", heading: "Threads" }
  ]

  const items: ReadonlyArray<CommandItem> = [
    { value: "new-chat", label: "New chat", group: "actions", keywords: ["create", "conversation"] },
    { value: "disabled-op", label: "Disabled action", group: "actions", disabled: true },
    { value: "settings", label: "Settings", group: "actions", keywords: ["preferences"] },
    { value: "thread-alpha", label: "Alpha deployment", group: "threads" },
    { value: "thread-settings", label: "Settings migration", group: "threads" },
    { value: "pinned-help", label: "Help", group: "actions", forceMount: true }
  ]

  it("preserves author order when query is empty", () => {
    const res = filterAndSortCommandItems({ items, groups, query: "" })
    expect(res.searching).toBe(false)
    expect(res.groups.map((g) => g.id)).toEqual(["actions", "threads"])
    expect(res.items.map((s) => s.item.value)).toEqual([
      "new-chat",
      "disabled-op",
      "settings",
      "pinned-help",
      "thread-alpha",
      "thread-settings"
    ])
  })

  it("filters by fuzzy score, keeps forceMount items, and sorts groups by highest child score", () => {
    const res = filterAndSortCommandItems({ items, groups, query: "alpha" })
    expect(res.searching).toBe(true)
    // "threads" group has the matching "Alpha deployment" (score > 0), while "actions"
    // only has forceMounted "pinned-help" (score = 0), so "threads" sorts first.
    expect(res.groups.map((g) => g.id)).toEqual(["threads", "actions"])
    expect(res.items.map((s) => s.item.value)).toEqual(["thread-alpha", "pinned-help"])
  })

  it("supports custom filter and shouldFilter: false", () => {
    const custom = filterAndSortCommandItems({
      items,
      groups,
      query: "new",
      filter: (value, search) => (value.includes(search) ? 1 : 0)
    })
    expect(custom.items.map((s) => s.item.value)).toEqual(["new-chat", "pinned-help"])

    const disabledFilter = filterAndSortCommandItems({
      items,
      groups,
      query: "zzzzz",
      shouldFilter: false
    })
    expect(disabledFilter.count).toBe(items.length)
  })

  it("skips disabled items and supports arrows, loop, Vim bindings, Alt-group, Meta, Home/End, IME guard, and page popping", () => {
    const filtered = filterAndSortCommandItems({ items, groups, query: "" })
    const initial = resolveActiveCommandValue(filtered.items, undefined)
    expect(initial).toBe("new-chat")

    // ArrowDown skips disabled-op -> settings
    expect(
      navigateCommandSelection({
        key: "ArrowDown",
        query: "",
        hasPages: false,
        items: filtered.items,
        groups: filtered.groups,
        activeValue: initial
      })
    ).toEqual({ kind: "highlight", value: "settings" })

    // Vim Ctrl+J / Ctrl+N moves down; Ctrl+K / Ctrl+P moves up
    expect(
      navigateCommandSelection({
        key: "j",
        ctrl: true,
        query: "",
        hasPages: false,
        items: filtered.items,
        groups: filtered.groups,
        activeValue: "settings"
      })
    ).toEqual({ kind: "highlight", value: "pinned-help" })

    // Vim disabled ignores Ctrl+J
    expect(
      navigateCommandSelection({
        key: "j",
        ctrl: true,
        vimBindings: false,
        query: "",
        hasPages: false,
        items: filtered.items,
        groups: filtered.groups,
        activeValue: "settings"
      })
    ).toBeNull()

    // Alt+ArrowDown jumps to first enabled item of next group ("threads")
    expect(
      navigateCommandSelection({
        key: "ArrowDown",
        alt: true,
        query: "",
        hasPages: false,
        items: filtered.items,
        groups: filtered.groups,
        activeValue: "new-chat"
      })
    ).toEqual({ kind: "highlight", value: "thread-alpha" })

    // Meta+ArrowDown / End jumps to last enabled item
    expect(
      navigateCommandSelection({
        key: "ArrowDown",
        meta: true,
        query: "",
        hasPages: false,
        items: filtered.items,
        groups: filtered.groups,
        activeValue: "new-chat"
      })
    ).toEqual({ kind: "highlight", value: "thread-settings" })

    // Wrapping loop from last -> first
    expect(
      navigateCommandSelection({
        key: "ArrowDown",
        loop: true,
        query: "",
        hasPages: false,
        items: filtered.items,
        groups: filtered.groups,
        activeValue: "thread-settings"
      })
    ).toEqual({ kind: "highlight", value: "new-chat" })

    // Non-loop stays at last
    expect(
      navigateCommandSelection({
        key: "ArrowDown",
        loop: false,
        query: "",
        hasPages: false,
        items: filtered.items,
        groups: filtered.groups,
        activeValue: "thread-settings"
      })
    ).toEqual({ kind: "highlight", value: "thread-settings" })

    // IME composing ignores Enter and arrows
    expect(
      navigateCommandSelection({
        key: "Enter",
        composing: true,
        query: "",
        hasPages: false,
        items: filtered.items,
        groups: filtered.groups,
        activeValue: "new-chat"
      })
    ).toBeNull()

    // Backspace pops nested page only when query is empty
    expect(
      navigateCommandSelection({
        key: "Backspace",
        query: "",
        hasPages: true,
        items: filtered.items,
        groups: filtered.groups,
        activeValue: "new-chat"
      })
    ).toEqual({ kind: "popPage" })

    expect(
      navigateCommandSelection({
        key: "Backspace",
        query: "a",
        hasPages: true,
        items: filtered.items,
        groups: filtered.groups,
        activeValue: "new-chat"
      })
    ).toBeNull()

    // Escape pops nested page first, otherwise emits escape
    expect(
      navigateCommandSelection({
        key: "Escape",
        query: "a",
        hasPages: true,
        items: filtered.items,
        groups: filtered.groups,
        activeValue: "new-chat"
      })
    ).toEqual({ kind: "popPage" })

    expect(
      navigateCommandSelection({
        key: "Escape",
        query: "",
        hasPages: false,
        items: filtered.items,
        groups: filtered.groups,
        activeValue: "new-chat"
      })
    ).toEqual({ kind: "escape" })
  })
})

describe("Command & CommandDialog interactive Effect UI behavior", () => {
  const HarnessModel = Schema.Struct({
    open: Schema.Boolean,
    query: Schema.String,
    activeValue: Schema.NullOr(Schema.String),
    pages: Schema.Array(Schema.String),
    lastSelected: Schema.NullOr(Schema.String)
  })

  const HarnessMsg = UiSchema.TaggedEnum({
    Opened: {},
    Closed: {},
    QueryChanged: { query: Schema.String },
    ActiveChanged: { value: Schema.String },
    Selected: { value: Schema.String },
    PoppedPage: {}
  })

  const ROOT_ITEMS: ReadonlyArray<CommandItem> = [
    { value: "new-chat", label: "New chat", group: "actions", icon: "plus", shortcut: "⌘N" },
    { value: "switch-model", label: "Choose model", group: "actions", icon: "sparkles", keywords: ["llm"] },
    { value: "settings", label: "Settings", group: "actions", icon: "settings" }
  ]

  const MODEL_ITEMS: ReadonlyArray<CommandItem> = [
    { value: "gemini-4-neon", label: "Gemini 4 Neon", group: "models" },
    { value: "inkling-2-mini", label: "Inkling 2 Mini", group: "models" }
  ]

  const Harness = Html.component({
    name: "CommandHarness",
    props: Schema.Struct({}),
    model: HarnessModel,
    message: HarnessMsg,
    restore: false
  }).make({
    init: () => ({
      open: true,
      query: "",
      activeValue: null,
      pages: [],
      lastSelected: null
    }),
    update: {
      Opened: ($) => $.evolve({ open: true }),
      Closed: ($) => $.evolve({ open: false, query: "", pages: [] }),
      QueryChanged: ($, { query }) => $.evolve({ query, activeValue: null }),
      ActiveChanged: ($, { value }) => $.evolve({ activeValue: value }),
      Selected: ($, { value }) => {
        if (value === "switch-model") {
          return $.evolve({ pages: [...$.model.pages, "models"], query: "", activeValue: null })
        }
        return $.evolve({ lastSelected: value, open: false, query: "", pages: [] })
      },
      PoppedPage: ($) =>
        $.evolve({
          pages: $.model.pages.slice(0, -1),
          query: "",
          activeValue: null
        })
    },
    view: (h, model) => {
      const inModels = model.pages[model.pages.length - 1] === "models"
      return h.div.children(
        h.div.attrs({ "data-testid": "harness-last" }).children(model.lastSelected ?? "none"),
        CommandDialog(h, {
          key: "test-cmd-dialog",
          open: model.open,
          onClose: HarnessMsg.Closed(),
          items: inModels ? MODEL_ITEMS : ROOT_ITEMS,
          groups: inModels
            ? [{ id: "models", heading: "Models" }]
            : [{ id: "actions", heading: "Actions" }],
          pages: inModels ? [{ id: "models", title: "Models" }] : [],
          query: model.query,
          value: model.activeValue,
          testId: "cmd",
          onQueryChange: (query) => HarnessMsg.QueryChanged({ query }),
          onValueChange: (value) => HarnessMsg.ActiveChanged({ value }),
          onSelect: (item) => HarnessMsg.Selected({ value: item.value }),
          onPopPage: () => HarnessMsg.PoppedPage()
        })
      )
    }
  })

  it("filters via fuzzy search, navigates with keyboard, drills into nested pages, and selects on Enter", async () => {
    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* TestHost.settle

        // Dialog is open and renders items with ARIA roles
        yield* play.expect(Locator.testId("cmd")).toExist()
        yield* play.expect(Locator.testId("cmd-input")).toExist()
        yield* play.expect(Locator.testId("cmd-item-new-chat")).toHaveAttribute("aria-selected", "true")

        // Fuzzy search by keyword "llm" matches "Choose model"
        yield* play.type(Locator.testId("cmd-input"), "llm")
        yield* TestHost.settle
        yield* play.expect(Locator.testId("cmd-item-switch-model")).toExist()
        yield* play.expect(Locator.testId("cmd-item-new-chat")).toBeAbsent()

        // Enter pushes the nested "Models" page
        yield* play.keydown(Locator.testId("cmd-input"), "Enter")
        yield* TestHost.settle
        yield* play.expect(Locator.testId("cmd-page-models")).toExist()
        yield* play.expect(Locator.testId("cmd-item-gemini-4-neon")).toHaveAttribute("aria-selected", "true")

        // ArrowDown highlights Inkling 2 Mini and Enter selects it
        yield* play.keydown(Locator.testId("cmd-input"), "ArrowDown")
        yield* TestHost.settle
        yield* play.expect(Locator.testId("cmd-item-inkling-2-mini")).toHaveAttribute("aria-selected", "true")

        yield* play.keydown(Locator.testId("cmd-input"), "Enter")
        yield* TestHost.settle
        yield* play.expect(Locator.testId("harness-last")).toHaveText("inkling-2-mini")
        yield* play.expect(Locator.testId("cmd")).toBeAbsent()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("renders empty state when nothing matches and supports inline Command", async () => {
    const InlineHarness = Html.component({
      name: "InlineCommandHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({ query: Schema.String }),
      message: UiSchema.TaggedEnum({ QueryChanged: { query: Schema.String } }),
      restore: false
    }).make({
      init: () => ({ query: "" }),
      update: {
        QueryChanged: ($, { query }) => $.evolve({ query })
      },
      view: (h, model) =>
        Command(h, {
          items: ROOT_ITEMS,
          query: model.query,
          testId: "inline-cmd",
          onQueryChange: (query) => ({ _tag: "QueryChanged", query }),
          onSelect: () => undefined
        })
    })

    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(InlineHarness, {})
        yield* TestHost.settle
        yield* play.type(Locator.testId("inline-cmd-input"), "nonexistent-xyz")
        yield* TestHost.settle
        yield* play.expect(Locator.testId("inline-cmd-empty")).toHaveText("No results found.")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })
})
