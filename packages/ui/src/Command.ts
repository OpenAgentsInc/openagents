import { Schema } from "effect"
import type { Html } from "effect/ui/html"
import { ListNavigation } from "effect/ui/kit"
import { Dialog } from "./Dialog.ts"
import { Icon, IconName } from "./Icon.ts"
import { Kbd } from "./Kbd.ts"
import { RingGlyph } from "./RingGlyph.ts"
import { commandScore, type CommandFilter, defaultCommandFilter } from "./commandScore.ts"
import type { UiSlot } from "./types.ts"

export { commandScore, defaultCommandFilter, type CommandFilter }

/* ============================================================================
 * Schemas & Types
 * ========================================================================== */

export const CommandItemSchema = Schema.Struct({
  /** Stable unique identifier for selection & callbacks. */
  value: Schema.String,
  /** Primary visible text for the command row. */
  label: Schema.String,
  /** Optional group id matching a `CommandGroup.id`. */
  group: Schema.optional(Schema.String),
  /** Optional secondary detail text shown beside the label. */
  detail: Schema.optional(Schema.String),
  /** Optional keyboard shortcut hint rendered with `Kbd` (e.g. `"⌘N"`). */
  shortcut: Schema.optional(Schema.String),
  /** Optional 14px outline icon before the label. */
  icon: Schema.optional(IconName),
  /** Optional search aliases (trimmed and passed to the filter). */
  keywords: Schema.optional(Schema.Array(Schema.String)),
  /** Disabled items are skipped by keyboard & pointer selection. */
  disabled: Schema.optional(Schema.Boolean),
  /** Force item to stay visible regardless of the active query. */
  forceMount: Schema.optional(Schema.Boolean),
  /** Marks a destructive command. */
  danger: Schema.optional(Schema.Boolean),
  /** Marks an active/current item with a subtle indicator. */
  current: Schema.optional(Schema.Boolean),
  /** Optional explicit `data-testid` for this row. */
  testId: Schema.optional(Schema.String)
})
export type CommandItem = typeof CommandItemSchema.Type

export const CommandGroupSchema = Schema.Struct({
  /** Unique group id referenced by `CommandItem.group`. */
  id: Schema.String,
  /** Optional visible heading for this group (sentence case, <= 4 words). */
  heading: Schema.optional(Schema.String),
  /** Keep this group visible even when all its items are filtered out. */
  forceMount: Schema.optional(Schema.Boolean),
  /** Render a separator after this group when searching is idle (or alwaysRenderSeparators). */
  separatorAfter: Schema.optional(Schema.Boolean)
})
export type CommandGroup = typeof CommandGroupSchema.Type

export const CommandPageSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String
})
export type CommandPage = typeof CommandPageSchema.Type

export interface ScoredCommandItem {
  readonly item: CommandItem
  readonly score: number
  readonly originalIndex: number
}

export interface CommandRenderGroup {
  readonly id: string | null
  readonly heading: string | undefined
  readonly forceMount: boolean
  readonly separatorAfter: boolean
  readonly maxScore: number
  readonly items: ReadonlyArray<ScoredCommandItem>
}

export interface FilteredCommandState {
  readonly items: ReadonlyArray<ScoredCommandItem>
  readonly groups: ReadonlyArray<CommandRenderGroup>
  readonly count: number
  readonly searching: boolean
}

export interface CommandOptions<Msg, R = never> {
  readonly key?: string | undefined
  /** Items to filter, sort, and render. */
  readonly items: ReadonlyArray<CommandItem>
  /** Optional explicit group metadata and order. */
  readonly groups?: ReadonlyArray<CommandGroup> | undefined
  /** Optional nested navigation page stack (renders breadcrumbs; Backspace/Escape pops). */
  readonly pages?: ReadonlyArray<CommandPage> | undefined
  /** Current search query. */
  readonly query: string
  /** Currently highlighted item `value` (auto-resolved to first enabled item if missing/stale). */
  readonly value?: string | null | undefined
  /** Accessible label for the command menu root & combobox. */
  readonly label?: string | undefined
  /** Accessible label for the suggestions listbox. */
  readonly listLabel?: string | undefined
  /** Input placeholder (keep <= 5 words per Darklit v2). */
  readonly placeholder?: string | undefined
  /** Copy rendered when zero items match. */
  readonly emptyText?: string | undefined
  /** Show async loading progressbar state. */
  readonly loading?: boolean | undefined
  /** Accessible label for the loading progressbar. */
  readonly loadingLabel?: string | undefined
  /** Optional progress percentage (0–100) for the loading progressbar. */
  readonly loadingProgress?: number | undefined
  /** Disable automatic filtering & sorting (e.g. for server-side filtering or virtualization). */
  readonly shouldFilter?: boolean | undefined
  /** Custom scoring/filter function returning `[0, 1]` (`0` hides the item). */
  readonly filter?: CommandFilter | undefined
  /** Wrap around when arrowing past the first/last item. Defaults to `true`. */
  readonly loop?: boolean | undefined
  /** Enable Ctrl+N/J (down) and Ctrl+P/K (up) bindings. Defaults to `true`. */
  readonly vimBindings?: boolean | undefined
  /** Disable highlighting items on pointer hover. Defaults to `false`. */
  readonly disablePointerSelection?: boolean | undefined
  /** Render group separators even while a search query is active. Defaults to `false`. */
  readonly alwaysRenderSeparators?: boolean | undefined
  /** Optional shortcut badge on the right of the input row (e.g. `"⌘K"` or `"Esc"`). */
  readonly shortcutHint?: string | null | undefined
  /** Optional compact footer slot below the list. */
  readonly footer?: UiSlot<Msg, R> | undefined
  /** Optional extra CSS class on the root element. */
  readonly className?: string | undefined
  /** Stable prefix used for ARIA ids and `data-testid`s. Defaults to `"oa-command"`. */
  readonly testId?: string | undefined
  /** Fired when the search input value changes. */
  readonly onQueryChange: (query: string) => Msg | undefined
  /** Fired when the active/highlighted item value changes via keyboard or pointer. */
  readonly onValueChange?: ((value: string) => Msg | undefined) | undefined
  /** Fired when an enabled item is activated via Enter or click. */
  readonly onSelect: (item: CommandItem) => Msg | undefined
  /** Fired when Backspace (on empty query) or Escape pops the top nested page. */
  readonly onPopPage?: (() => Msg | undefined) | undefined
  /** Fired when Escape is pressed at the root page. */
  readonly onEscape?: (() => Msg | undefined) | undefined
}

export interface CommandDialogOptions<Msg, R = never>
  extends Omit<CommandOptions<Msg, R>, "onEscape"> {
  readonly open: boolean
  readonly onClose: Msg
  readonly size?: "sm" | "md" | "lg" | undefined
  readonly dialogClassName?: string | undefined
}

/* ============================================================================
 * Pure Filtering, Scoring, & Keyboard Navigation
 * ========================================================================== */

const buildSearchAliases = (item: CommandItem): ReadonlyArray<string> => {
  const aliases: Array<string> = []
  const trimmedLabel = item.label.trim()
  const trimmedValue = item.value.trim()
  if (trimmedValue.length > 0 && trimmedValue.toLowerCase() !== trimmedLabel.toLowerCase()) {
    aliases.push(trimmedValue)
  }
  if (item.detail !== undefined && item.detail.trim().length > 0) {
    aliases.push(item.detail.trim())
  }
  if (item.keywords !== undefined) {
    for (const kw of item.keywords) {
      const trimmed = kw.trim()
      if (trimmed.length > 0) aliases.push(trimmed)
    }
  }
  return aliases
}

const scoreCommandItem = (
  item: CommandItem,
  query: string,
  customFilter: CommandFilter | undefined
): number => {
  if (customFilter !== undefined) {
    const trimmedKeywords = item.keywords?.map((k) => k.trim()).filter((k) => k.length > 0)
    return customFilter(item.value.trim(), query, trimmedKeywords)
  }
  return defaultCommandFilter(item.label, query, buildSearchAliases(item))
}

/**
 * Pure filtering and sorting matching `cmdk` semantics (and fixing `cmdk`'s group-ID
 * lookup bug):
 * - When `query` is empty or `shouldFilter === false`, preserves author item & group order.
 * - When searching, scores each item, drops score `<= 0` (unless `forceMount`), sorts
 *   items descending by score within each group, and sorts groups descending by max item score.
 */
export const filterAndSortCommandItems = (options: {
  readonly items: ReadonlyArray<CommandItem>
  readonly groups?: ReadonlyArray<CommandGroup> | undefined
  readonly query: string
  readonly shouldFilter?: boolean | undefined
  readonly filter?: CommandFilter | undefined
}): FilteredCommandState => {
  const trimmedQuery = options.query.trim()
  const shouldFilter = options.shouldFilter !== false
  const searching = shouldFilter && trimmedQuery.length > 0

  const groupMeta = new Map<string, CommandGroup>()
  const groupOrder: Array<string> = []
  if (options.groups !== undefined) {
    for (const group of options.groups) {
      if (!groupMeta.has(group.id)) {
        groupMeta.set(group.id, group)
        groupOrder.push(group.id)
      }
    }
  }

  const ungrouped: Array<ScoredCommandItem> = []
  const byGroup = new Map<string, Array<ScoredCommandItem>>()

  for (let i = 0; i < options.items.length; i += 1) {
    const item = options.items[i]
    if (item === undefined) continue
    const groupId = item.group ?? null
    const groupSpec = groupId !== null ? groupMeta.get(groupId) : undefined
    const forceMount = Boolean(item.forceMount ?? groupSpec?.forceMount)

    let score = 1
    if (searching) {
      score = scoreCommandItem(item, trimmedQuery, options.filter)
      if (!forceMount && score <= 0) {
        continue
      }
    }

    const entry: ScoredCommandItem = { item, score, originalIndex: i }
    if (groupId === null) {
      ungrouped.push(entry)
    } else {
      if (!groupMeta.has(groupId)) {
        groupMeta.set(groupId, { id: groupId, heading: groupId })
        groupOrder.push(groupId)
      }
      const bucket = byGroup.get(groupId)
      if (bucket === undefined) {
        byGroup.set(groupId, [entry])
      } else {
        bucket.push(entry)
      }
    }
  }

  const sortBucket = (bucket: Array<ScoredCommandItem>): ReadonlyArray<ScoredCommandItem> =>
    searching
      ? [...bucket].sort((a, b) => b.score - a.score || a.originalIndex - b.originalIndex)
      : bucket

  const renderedGroups: Array<CommandRenderGroup> = []

  if (ungrouped.length > 0) {
    const sortedUngrouped = sortBucket(ungrouped)
    const maxScore = sortedUngrouped.reduce((m, s) => Math.max(m, s.score), 0)
    renderedGroups.push({
      id: null,
      heading: undefined,
      forceMount: false,
      separatorAfter: false,
      maxScore,
      items: sortedUngrouped
    })
  }

  const namedGroups: Array<CommandRenderGroup & { readonly orderIndex: number }> = []
  for (let gi = 0; gi < groupOrder.length; gi += 1) {
    const groupId = groupOrder[gi]
    if (groupId === undefined) continue
    const spec = groupMeta.get(groupId)
    const rawItems = byGroup.get(groupId) ?? []
    const forceMount = Boolean(spec?.forceMount)
    if (rawItems.length === 0 && !forceMount) continue
    const sortedItems = sortBucket(rawItems)
    const maxScore = sortedItems.reduce((m, s) => Math.max(m, s.score), 0)
    namedGroups.push({
      id: groupId,
      heading: spec?.heading,
      forceMount,
      separatorAfter: Boolean(spec?.separatorAfter),
      maxScore,
      items: sortedItems,
      orderIndex: gi
    })
  }

  if (searching) {
    namedGroups.sort((a, b) => b.maxScore - a.maxScore || a.orderIndex - b.orderIndex)
  }

  for (const g of namedGroups) {
    renderedGroups.push({
      id: g.id,
      heading: g.heading,
      forceMount: g.forceMount,
      separatorAfter: g.separatorAfter,
      maxScore: g.maxScore,
      items: g.items
    })
  }

  const flatItems: Array<ScoredCommandItem> = []
  for (const g of renderedGroups) {
    for (const s of g.items) {
      flatItems.push(s)
    }
  }

  return {
    items: flatItems,
    groups: renderedGroups,
    count: flatItems.length,
    searching
  }
}

/**
 * Resolves the active highlighted item value:
 * - Preserves `currentValue` if it matches an enabled visible item.
 * - Otherwise selects the first enabled visible item (or `null` if none exist).
 */
export const resolveActiveCommandValue = (
  items: ReadonlyArray<ScoredCommandItem>,
  currentValue: string | null | undefined
): string | null => {
  if (currentValue !== undefined && currentValue !== null && currentValue.length > 0) {
    const trimmed = currentValue.trim()
    const match = items.find(
      (entry) => entry.item.value.trim() === trimmed && !entry.item.disabled
    )
    if (match !== undefined) return match.item.value
  }
  const firstEnabled = items.find((entry) => !entry.item.disabled)
  return firstEnabled?.item.value ?? null
}

export type CommandNavOutcome =
  | { readonly kind: "highlight"; readonly value: string }
  | { readonly kind: "select"; readonly item: CommandItem }
  | { readonly kind: "popPage" }
  | { readonly kind: "escape" }
  | null

export interface CommandKeyInput {
  readonly key: string
  readonly ctrl?: boolean | undefined
  readonly alt?: boolean | undefined
  readonly meta?: boolean | undefined
  readonly shift?: boolean | undefined
  readonly composing?: boolean | undefined
  readonly keyCode?: number | undefined
  readonly query: string
  readonly hasPages: boolean
  readonly vimBindings?: boolean | undefined
  readonly loop?: boolean | undefined
  readonly items: ReadonlyArray<ScoredCommandItem>
  readonly groups: ReadonlyArray<CommandRenderGroup>
  readonly activeValue: string | null
}

/**
 * Pure keyboard state transition for `Command`, implementing full `cmdk` bindings:
 * - IME guard (`composing || keyCode === 229`)
 * - `ArrowDown` / `ArrowUp` (+ `Ctrl+N/J/P/K` when `vimBindings !== false`)
 * - `Alt+Down/Up` (+ `Alt+Ctrl+J/K/N/P`) to jump across visible groups
 * - `Home` / `End` and `Meta+Up/Down` for first / last enabled item
 * - `Enter` to activate active enabled item
 * - `Backspace` on empty query to pop a nested page
 * - `Escape` to pop a nested page or emit escape
 */
export const navigateCommandSelection = (input: CommandKeyInput): CommandNavOutcome => {
  if (input.composing || input.keyCode === 229) {
    return null
  }

  const vimBindings = input.vimBindings !== false
  const loopMode = input.loop === false ? "none" : "wrap"
  const enabled = input.items.filter((entry) => !entry.item.disabled)

  const selectAt = (idx: number | undefined): CommandNavOutcome => {
    if (idx === undefined) return null
    const target = enabled[idx]
    return target !== undefined ? { kind: "highlight", value: target.item.value } : null
  }

  const activeIndex =
    input.activeValue !== null
      ? enabled.findIndex((entry) => entry.item.value === input.activeValue)
      : -1

  const moveByItem = (delta: 1 | -1): CommandNavOutcome => {
    if (enabled.length === 0) return null
    if (activeIndex < 0) {
      return selectAt(delta > 0 ? 0 : enabled.length - 1)
    }
    const nextIndex = ListNavigation.step(activeIndex, enabled.length - 1, delta, loopMode)
    return selectAt(nextIndex)
  }

  const moveByGroup = (delta: 1 | -1): CommandNavOutcome => {
    if (enabled.length === 0) return null
    const activeGroupIdx = input.groups.findIndex((g) =>
      g.items.some((s) => s.item.value === input.activeValue)
    )
    if (activeGroupIdx >= 0) {
      for (
        let gi = activeGroupIdx + delta;
        gi >= 0 && gi < input.groups.length;
        gi += delta
      ) {
        const candidateGroup = input.groups[gi]
        const firstEnabledInGroup = candidateGroup?.items.find((s) => !s.item.disabled)
        if (firstEnabledInGroup !== undefined) {
          return { kind: "highlight", value: firstEnabledInGroup.item.value }
        }
      }
    }
    return moveByItem(delta)
  }

  const lowerKey = input.key.toLowerCase()

  if (input.key === "Escape") {
    return input.hasPages ? { kind: "popPage" } : { kind: "escape" }
  }

  if (input.key === "Backspace" && input.query.length === 0 && input.hasPages) {
    return { kind: "popPage" }
  }

  const isDown =
    input.key === "ArrowDown" ||
    (vimBindings && Boolean(input.ctrl) && (lowerKey === "n" || lowerKey === "j"))
  if (isDown) {
    if (enabled.length === 0) return null
    if (input.meta) return selectAt(enabled.length - 1)
    if (input.alt) return moveByGroup(1)
    return moveByItem(1)
  }

  const isUp =
    input.key === "ArrowUp" ||
    (vimBindings && Boolean(input.ctrl) && (lowerKey === "p" || lowerKey === "k"))
  if (isUp) {
    if (enabled.length === 0) return null
    if (input.meta) return selectAt(0)
    if (input.alt) return moveByGroup(-1)
    return moveByItem(-1)
  }

  if (input.key === "Home") {
    return selectAt(0)
  }

  if (input.key === "End") {
    return selectAt(enabled.length - 1)
  }

  if (input.key === "Enter" && !input.shift) {
    if (activeIndex < 0) return null
    const active = enabled[activeIndex]
    return active !== undefined ? { kind: "select", item: active.item } : null
  }

  return null
}

/* ============================================================================
 * DOM Focus & Scroll Helpers (safe no-ops on SSR)
 * ========================================================================== */

const sanitizeDomIdSegment = (raw: string): string =>
  raw.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "item"

export const commandItemElementId = (idPrefix: string, value: string, index: number): string =>
  `${idPrefix}-item-${sanitizeDomIdSegment(value)}-${index}`

/**
 * Focuses the command palette search input cleanly after paint.
 */
export const focusCommandInput = (testId = "oa-command"): void => {
  if (typeof document === "undefined") return
  const tryFocus = () => {
    const input = document.querySelector<HTMLInputElement>(
      `[data-testid="${testId}-input"]`
    )
    input?.focus({ preventScroll: true })
  }
  queueMicrotask(tryFocus)
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(tryFocus)
  }
}

/**
 * Scrolls the active command item into view (`block: "nearest"`).
 * If the item is the first row in its group, also scrolls the group heading into view.
 */
export const scrollCommandItemIntoView = (elementId: string): void => {
  if (typeof document === "undefined" || elementId.length === 0) return
  queueMicrotask(() => {
    const item = document.getElementById(elementId)
    if (!item) return
    if (item.parentElement?.firstElementChild === item) {
      const heading = item
        .closest("[data-oa-command-group]")
        ?.querySelector("[data-oa-command-group-heading]")
      if (heading && typeof heading.scrollIntoView === "function") {
        heading.scrollIntoView({ block: "nearest" })
      }
    }
    if (typeof item.scrollIntoView === "function") {
      item.scrollIntoView({ block: "nearest" })
    }
  })
}

/* ============================================================================
 * Command Component (inline)
 * ========================================================================== */

export const Command = <Msg, R = never>(
  h: Html.H<Msg>,
  options: CommandOptions<Msg, R>
) => {
  const testId = options.testId ?? "oa-command"
  const idPrefix = sanitizeDomIdSegment(testId)
  const labelText = options.label ?? "Command menu"
  const listLabel = options.listLabel ?? "Suggestions"
  const placeholder = options.placeholder ?? "Search commands or threads"
  const emptyText = options.emptyText ?? "No results found."
  const pages = options.pages ?? []
  const hasPages = pages.length > 0

  const filtered = filterAndSortCommandItems({
    items: options.items,
    groups: options.groups,
    query: options.query,
    shouldFilter: options.shouldFilter,
    filter: options.filter
  })

  const activeValue = resolveActiveCommandValue(filtered.items, options.value)

  const itemIdByValue = new Map<string, string>()
  for (let i = 0; i < filtered.items.length; i += 1) {
    const entry = filtered.items[i]
    if (entry !== undefined) {
      itemIdByValue.set(entry.item.value, commandItemElementId(idPrefix, entry.item.value, i))
    }
  }

  const activeItemId = activeValue !== null ? itemIdByValue.get(activeValue) : undefined
  const labelId = `${idPrefix}-label`
  const inputId = `${idPrefix}-input`
  const listId = `${idPrefix}-list`

  const handleKeyDown = (evt: {
    readonly key: string
    readonly ctrl: boolean
    readonly alt: boolean
    readonly meta: boolean
    readonly shift: boolean
    readonly composing: boolean
  }): Msg | undefined => {
    const outcome = navigateCommandSelection({
      key: evt.key,
      ctrl: evt.ctrl,
      alt: evt.alt,
      meta: evt.meta,
      shift: evt.shift,
      composing: evt.composing,
      query: options.query,
      hasPages,
      vimBindings: options.vimBindings,
      loop: options.loop,
      items: filtered.items,
      groups: filtered.groups,
      activeValue
    })
    if (outcome === null) return undefined
    switch (outcome.kind) {
      case "highlight": {
        const nextId = itemIdByValue.get(outcome.value)
        if (nextId !== undefined) scrollCommandItemIntoView(nextId)
        return options.onValueChange?.(outcome.value)
      }
      case "select":
        return options.onSelect(outcome.item)
      case "popPage":
        return options.onPopPage?.()
      case "escape":
        return options.onEscape?.()
    }
  }

  const showSeparators = !filtered.searching || Boolean(options.alwaysRenderSeparators)

  const root = (options.key !== undefined ? h.div.key(options.key) : h.div)
    .class(options.className ? `oa-command ${options.className}` : "oa-command")
    .attrs({
      "data-oa-command-root": "",
      "data-testid": testId,
      tabindex: "-1"
    })
    .on("keydown", handleKeyDown, { preventDefault: true })

  return root.children(
    h.label
      .class("sr-only")
      .attrs({
        id: labelId,
        for: inputId,
        "data-oa-command-label": ""
      })
      .children(labelText),

    // Nested page breadcrumb strip (rendered only when pages are stacked)
    hasPages
      ? h.div
          .key("command-pages")
          .class("oa-command-pages")
          .attrs({ "data-testid": `${testId}-pages` })
          .children(
            ...pages.map((page, index) =>
              h.span
                .key(`page-${page.id}-${index}`)
                .class("oa-command-page-chip")
                .attrs({
                  "data-testid": `${testId}-page-${page.id}`,
                  "data-current": index === pages.length - 1 ? "true" : undefined
                })
                .children(page.title)
            )
          )
      : null,

    // Search input row
    h.div.key("command-input-wrap").class("oa-command-input-wrap").children(
      Icon(h, { name: "search", size: 16, className: "oa-command-search-icon" }),
      h.input
        .class("oa-command-input")
        .attrs({
          id: inputId,
          type: "text",
          role: "combobox",
          autocomplete: "off",
          autocorrect: "off",
          spellcheck: "false",
          placeholder,
          "aria-autocomplete": "list",
          "aria-expanded": "true",
          "aria-controls": listId,
          "aria-labelledby": labelId,
          "aria-activedescendant": activeItemId,
          "data-oa-command-input": "",
          "data-testid": `${testId}-input`
        })
        .value(options.query)
        .on("input", ({ value }) => options.onQueryChange(value)),
      options.shortcutHint !== undefined && options.shortcutHint !== null
        ? Kbd(h, options.shortcutHint, "oa-command-hint-kbd")
        : null
    ),

    // Loading state
    options.loading
      ? h.div
          .key("command-loading")
          .class("oa-command-loading")
          .attrs({
            role: "progressbar",
            "aria-label": options.loadingLabel ?? "Loading",
            "aria-valuemin": "0",
            "aria-valuemax": "100",
            "aria-valuenow":
              options.loadingProgress !== undefined
                ? String(options.loadingProgress)
                : undefined,
            "data-oa-command-loading": "",
            "data-testid": `${testId}-loading`
          })
          .children(
            RingGlyph(h, { state: "working", decorative: true }),
            h.span.children(options.loadingLabel ?? "Loading")
          )
      : null,

    // Results listbox
    h.div
      .key("command-list")
      .class("oa-command-list")
      .attrs({
        id: listId,
        role: "listbox",
        tabindex: "-1",
        "aria-label": listLabel,
        "aria-activedescendant": activeItemId,
        "data-oa-command-list": "",
        "data-testid": `${testId}-list`
      })
      .children(
        h.div
          .class("oa-command-list-sizer")
          .attrs({ "data-oa-command-list-sizer": "" })
          .children(
            filtered.count === 0 && !options.loading
              ? h.div
                  .key("command-empty")
                  .class("oa-command-empty")
                  .attrs({
                    role: "status",
                    "aria-live": "polite",
                    "data-oa-command-empty": "",
                    "data-testid": `${testId}-empty`
                  })
                  .children(emptyText)
              : null,
            ...filtered.groups.flatMap((group, groupIndex) => {
              const groupKey = group.id ?? `ungrouped-${groupIndex}`
              const headingId =
                group.heading !== undefined
                  ? `${idPrefix}-group-${sanitizeDomIdSegment(groupKey)}`
                  : undefined
              const renderRow = (entry: ScoredCommandItem) => {
                const { item } = entry
                const itemDomId = itemIdByValue.get(item.value) ?? `${idPrefix}-item-${entry.originalIndex}`
                const isSelected = activeValue === item.value && !item.disabled
                const isDisabled = Boolean(item.disabled)
                let rowEl = h.div
                  .key(`cmd-item-${item.value}`)
                  .class("oa-command-item")
                  .attrs({
                    id: itemDomId,
                    role: "option",
                    "data-oa-command-item": "",
                    "data-value": item.value,
                    "aria-selected": isSelected ? "true" : "false",
                    "aria-disabled": isDisabled ? "true" : "false",
                    "data-selected": isSelected ? "true" : "false",
                    "data-disabled": isDisabled ? "true" : "false",
                    "data-danger": item.danger ? "true" : undefined,
                    "data-testid": item.testId ?? `${testId}-item-${sanitizeDomIdSegment(item.value)}`
                  })

                if (!isDisabled) {
                  rowEl = rowEl.on("click", () => options.onSelect(item))
                  if (!options.disablePointerSelection && options.onValueChange !== undefined) {
                    rowEl = rowEl.on("pointerenter", ({ pointerType }) =>
                      !isSelected && (pointerType === "mouse" || pointerType === "pen")
                        ? options.onValueChange?.(item.value)
                        : undefined
                    )
                  }
                }

                return rowEl.children(
                  h.span.class("oa-command-item-main").children(
                    item.icon !== undefined
                      ? Icon(h, { name: item.icon, size: 14, className: "oa-command-item-icon" })
                      : item.current
                        ? RingGlyph(h, { state: "active", decorative: true })
                        : null,
                    h.span.class("oa-command-item-label").children(item.label),
                    item.detail !== undefined
                      ? h.span.class("oa-command-item-detail").children(item.detail)
                      : null
                  ),
                  item.shortcut !== undefined
                    ? Kbd(h, item.shortcut, "oa-command-item-kbd")
                    : null
                )
              }

              const groupNode = h.div
                .key(`cmd-group-${groupKey}`)
                .class("oa-command-group")
                .attrs({
                  role: "presentation",
                  "data-oa-command-group": "",
                  "data-value": group.id ?? ""
                })
                .children(
                  group.heading !== undefined
                    ? h.div
                        .class("oa-command-group-heading")
                        .attrs({
                          id: headingId,
                          "aria-hidden": "true",
                          "data-oa-command-group-heading": ""
                        })
                        .children(group.heading)
                    : null,
                  h.div
                    .class("oa-command-group-items")
                    .attrs({
                      role: "group",
                      "aria-labelledby": headingId,
                      "data-oa-command-group-items": ""
                    })
                    .children(...group.items.map(renderRow))
                )

              const needsSeparator =
                showSeparators &&
                group.separatorAfter &&
                groupIndex < filtered.groups.length - 1

              return needsSeparator
                ? [
                    groupNode,
                    h.div
                      .key(`cmd-sep-${groupKey}`)
                      .class("oa-command-separator")
                      .attrs({ role: "separator", "data-oa-command-separator": "" })
                  ]
                : [groupNode]
            })
          )
      ),

    options.footer !== undefined && options.footer !== null
      ? h.div.key("command-footer").class("oa-command-footer").children(options.footer)
      : null
  )
}

/* ============================================================================
 * CommandDialog Component (modal ⌘K palette)
 * ========================================================================== */

export const CommandDialog = <Msg, R = never>(
  h: Html.H<Msg>,
  options: CommandDialogOptions<Msg, R>
) => {
  const testId = options.testId ?? "oa-command"
  const {
    open,
    onClose,
    size = "md",
    dialogClassName,
    key,
    ...commandOptions
  } = options

  return Dialog(h, {
    ...(key !== undefined ? { key } : {}),
    open,
    onClose,
    title: options.label ?? "Command menu",
    hideHeader: true,
    placement: "top",
    size,
    className: dialogClassName ? `oa-command-dialog ${dialogClassName}` : "oa-command-dialog",
    testId: `${testId}-dialog`,
    children: Command(h, {
      ...commandOptions,
      testId,
      onEscape: () => onClose
    })
  })
}
