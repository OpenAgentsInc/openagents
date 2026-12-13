import type { Html } from "effect/ui/html"
import { GlyphTileMark } from "./GlyphTile.ts"
import { Icon, type IconName } from "./Icon.ts"
import { RingGlyph, type RingGlyphOptions } from "./RingGlyph.ts"
import type { UiSlot } from "./types.ts"
import { checkWordBudget } from "./WordBudget.ts"

/**
 * The execution rail (docs/design/DESIGN-SYSTEM.md §5.3 and §5.9,
 * docs/design/COMPONENT-LIBRARY.md §4.22).
 *
 * A 1px vertical hairline with a ring and a 2-word title per step. A step
 * expands in place to show tool output, a diff or a log (Layer 1). In the
 * Structure view each row is typed: a glyph tile on the rail, a type word and
 * one line of content. Where the agent offered options the rail branches into
 * sub-nodes, and a dotted segment marks a gap in time.
 */

/**
 * `current` is the step a person is on in a setup flow: a bright ring that
 * does not spin, where `running` is work the agent is doing.
 */
export type RailStepState = "pending" | "running" | "done" | "failed" | "waiting" | "current"

export interface RailBranchOption {
  readonly id: string
  /** At most 3 words. */
  readonly label: string
  readonly chosen: boolean
}

export interface RailStep<Msg> {
  readonly kind?: "step" | undefined
  readonly id: string
  /** 2 words: `Coding agent`, `Running tests`. In the typed form, the row's accessible fallback. */
  readonly title: string
  readonly state: RailStepState
  /** Typed form: one word, such as `Prompt`, `Plan`, `Edit`, `Test`, `PR`. */
  readonly type?: string | undefined
  /** Typed form: the glyph in the tile on the rail. */
  readonly icon?: IconName | undefined
  /** Typed form: one line of content. It truncates. */
  readonly content?: string | undefined
  /** Linear form: optional one-line summary shown beside the title. It truncates. */
  readonly summary?: string | undefined
  /** When true and collapsed, pins the summary to its tail so new streaming tokens scroll left on one line. */
  readonly summaryTailScroll?: boolean | undefined
  /** The step is a subagent's work. Its ring is ice blue unless it failed or waits on you. */
  readonly agent?: boolean | undefined
  /** Layer 1: tool output, a diff or a log. Mono is allowed inside it only. */
  readonly details?: UiSlot<Msg> | undefined
  /** Whether `details` shows. Setting it makes the step a button. */
  readonly expanded?: boolean | undefined
  /** Branch form: the options the agent offered. */
  readonly options?: ReadonlyArray<RailBranchOption> | undefined
  /** One control at the right of the step, such as `Open Slack ↗`. */
  readonly action?: UiSlot<Msg> | undefined
  /** Content that always shows under the step, such as the fields it asks for. */
  readonly body?: UiSlot<Msg> | undefined
}

export interface RailGap {
  readonly kind: "gap"
  readonly id: string
  /** The gap for assistive technology: `12 minutes later`. Not shown. */
  readonly label: string
}

export type RailItem<Msg> = RailStep<Msg> | RailGap

export interface ExecutionRailOptions<Msg> {
  /** The accessible name of the list of steps. */
  readonly label: string
  readonly items: ReadonlyArray<RailItem<Msg>>
  /** `linear` shows ring and title. `typed` shows tile, type word and content. */
  readonly form?: "linear" | "typed" | undefined
  /** Called when an expandable step is pressed, with the state it should move to. */
  readonly onToggle?: ((id: string, expanded: boolean) => Msg) | undefined
  /**
   * Typed form: makes each row a button that ends in `>` and opens that point
   * in the stream. A row with `details` expands instead.
   */
  readonly onOpen?: ((id: string) => Msg) | undefined
  /** Shows `+ Branch` at the end, which forks the thread. */
  readonly onBranch?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const RAIL_TITLE_WORDS = 2

/** The first 2 words of a name, for a step title. `fallback` when the name is empty. */
export const railTitleWords = (name: string, fallback: string): string => {
  const words = name.split(/\s+/).filter((word) => word.length > 0).slice(0, RAIL_TITLE_WORDS)
  return words.length > 0 ? words.join(" ") : fallback
}

const stateNames: Record<RailStepState, string> = {
  pending: "Pending",
  running: "Running",
  done: "Done",
  failed: "Failed",
  waiting: "Waiting on you",
  current: "Current step"
}

/** The accessible name of a step state. */
export const railStepStateLabel = (state: RailStepState): string => stateNames[state]

/** The ring that draws a step state. Each state has its own shape or hue and name. */
export const railStepRing = (state: RailStepState): RingGlyphOptions => {
  const label = stateNames[state]
  switch (state) {
    case "pending":
      return { state: "idle", label }
    case "running":
      return { state: "working", label }
    case "done":
      return { state: "idle", settled: true, label }
    case "failed":
      return { state: "semantic", tone: "alert", label }
    case "waiting":
      return { state: "semantic", tone: "warn", label }
    case "current":
      return { state: "active", activeForm: "ring", label }
  }
}

/** The ring of a step: a subagent's is ice blue unless it failed or waits on you. */
const stepRing = <Msg>(item: RailStep<Msg>): RingGlyphOptions =>
  item.agent === true && item.state !== "failed" && item.state !== "waiting"
    ? { state: "semantic", tone: "info", label: `Subagent, ${stateNames[item.state].toLowerCase()}` }
    : railStepRing(item.state)

const isGap = <Msg>(item: RailItem<Msg>): item is RailGap => item.kind === "gap"

export const ExecutionRail = <Msg>(
  h: Html.H<Msg>,
  options: ExecutionRailOptions<Msg>
) => {
  const typed = options.form === "typed"
  const prefix = options.testId ?? "rail"

  // A control beside the step sits outside its head, so a head that is a
  // button never holds another button.
  const withAction = (head: UiSlot<Msg>, action: UiSlot<Msg> | undefined) =>
    action === undefined || action === null
      ? head
      : h.div.class("oa-rail-row").children(
        head,
        h.span.class("oa-rail-action").children(action)
      )

  const step = (item: RailStep<Msg>, beforeGap: boolean) => {
    const hasSummary = !typed && item.summary !== undefined && item.summary.trim().length > 0
    const isCountedBatchTitle = /^\S+\s+\d+\s+\S+$/.test(item.title.trim())
    if (typed) checkWordBudget("ExecutionRail", "type", item.type, 1)
    else if (!hasSummary) {
      checkWordBudget("ExecutionRail", "title", item.title, isCountedBatchTitle ? 3 : RAIL_TITLE_WORDS)
    }
    const expandable = item.expanded !== undefined || item.details !== undefined
    const expanded = item.expanded === true && item.details !== undefined
    const detailsId = `${prefix}-details-${item.id}`
    const open = typed && !expandable ? options.onOpen : undefined
    const head = typed
      ? [
        h.span.class("oa-rail-node").children(GlyphTileMark(h, { icon: item.icon })),
        h.span.class("sr-only oa-sr-only").children(stateNames[item.state]),
        h.span.class("oa-rail-type").children(item.type ?? ""),
        h.span.class("oa-rail-content").children(item.content ?? item.title),
        expandable || open !== undefined
          ? Icon(h, { name: "chevron-right", size: 14, className: "oa-rail-chevron" })
          : null
      ]
      : [
        h.span.class("oa-rail-node").children(RingGlyph(h, stepRing(item))),
        h.span
          .class(hasSummary ? "oa-rail-title oa-rail-title-label" : "oa-rail-title")
          .attrs(hasSummary ? { "data-testid": `${prefix}-title-${item.id}` } : {})
          .children(item.title),
        hasSummary && !(item.summaryTailScroll === true && expanded)
          ? item.summaryTailScroll === true
            ? h.span
              .class("oa-rail-summary")
              .attrs({
                "data-slot": "reasoning-ticker",
                "data-testid": `${prefix}-summary-${item.id}`
              })
              .children(
                h.span
                  .attrs({ "data-slot": "reasoning-ticker-track" })
                  .children(item.summary!.trim())
              )
            : h.span
              .class("oa-rail-summary")
              .attrs({ "data-testid": `${prefix}-summary-${item.id}` })
              .children(item.summary!.trim())
          : null
      ]
    const toggle = options.onToggle
    return h.li
      .key(item.id)
      .class("oa-rail-step")
      .attrs({
        "data-state": item.state,
        "data-agent": item.agent === true ? "true" : undefined,
        "data-expanded": expanded ? "true" : undefined,
        "data-before-gap": beforeGap ? "true" : undefined,
        "aria-current": item.state === "running" || item.state === "current" ? "step" : undefined,
        "data-testid": `${prefix}-step-${item.id}`
      })
      .children(
        withAction(
          expandable && toggle !== undefined
            ? h.button
              .class("oa-rail-head")
              .attrs({
                type: "button",
                "aria-expanded": expanded ? "true" : "false",
                "aria-controls": expanded ? detailsId : undefined,
                "data-testid": `${prefix}-head-${item.id}`
              })
              .on("click", toggle(item.id, !expanded))
              .children(...head)
            : open !== undefined
            ? h.button
              .class("oa-rail-head")
              .attrs({ type: "button", "data-testid": `${prefix}-head-${item.id}` })
              .on("click", open(item.id))
              .children(...head)
            : h.div.class("oa-rail-head").children(...head),
          item.action
        ),
        item.body !== undefined && item.body !== null
          ? h.div
            .class("oa-rail-body")
            .attrs({ "data-testid": `${prefix}-body-${item.id}` })
            .children(item.body)
          : null,
        expanded
          ? h.div
            .class("oa-rail-details")
            .attrs({ id: detailsId, "data-testid": detailsId })
            .children(item.details)
          : null,
        item.options !== undefined && item.options.length > 0
          ? h.ul
            .class("oa-rail-branch")
            .attrs({ "aria-label": "Options" })
            .children(
              ...item.options.map((option) =>
                h.li
                  .key(option.id)
                  .class("oa-rail-option")
                  .attrs({ "data-chosen": option.chosen ? "true" : "false" })
                  .children(
                    RingGlyph(
                      h,
                      option.chosen
                        ? { state: "active", label: "Chosen" }
                        : { state: "idle", label: "Not chosen" }
                    ),
                    h.span.class("oa-rail-option-label").children(option.label)
                  )
              )
            )
          : null
      )
  }

  const items = options.items
  return h.ol
    .class(options.className ? `oa-rail ${options.className}` : "oa-rail")
    .attrs({
      "aria-label": options.label,
      "data-form": typed ? "typed" : "linear",
      "data-testid": options.testId
    })
    .children(
      ...items.map((item, index) => {
        if (isGap(item)) {
          return h.li
            .key(item.id)
            .class("oa-rail-gap")
            .children(h.span.class("sr-only oa-sr-only").children(item.label))
        }
        const next = items[index + 1]
        return step(item, next !== undefined && isGap(next))
      }),
      options.onBranch !== undefined
        ? h.li.key("oa-rail-end").class("oa-rail-end").children(
          h.button
            .class("oa-rail-branch-button")
            .attrs({ type: "button", "data-testid": `${prefix}-branch` })
            .on("click", options.onBranch)
            .children(Icon(h, { name: "plus", size: 14 }), h.span("Branch"))
        )
        : null
    )
}
