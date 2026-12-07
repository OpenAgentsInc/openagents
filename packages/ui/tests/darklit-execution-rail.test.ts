import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  ExecutionRail,
  railStepRing,
  railStepStateLabel,
  railTitleWords,
  type RailStepState
} from "../src/ExecutionRail.ts"
import { cssRule, darklitCss, renderView } from "./darklit-helpers.ts"
import { visibleText } from "../src/library/story.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("ExecutionRail (#14429, COMPONENT-LIBRARY §4.22)", () => {
  it("maps each step state to its own ring and name", () => {
    expect(railStepRing("pending")).toMatchObject({ state: "idle", label: "Pending" })
    expect(railStepRing("running")).toMatchObject({ state: "working", label: "Running" })
    expect(railStepRing("done")).toMatchObject({ state: "idle", settled: true, label: "Done" })
    expect(railStepRing("failed")).toMatchObject({ state: "semantic", tone: "alert", label: "Failed" })
    expect(railStepRing("waiting")).toMatchObject({ state: "semantic", tone: "warn", label: "Waiting on you" })
    expect(railStepRing("current")).toMatchObject({ state: "active", activeForm: "ring", label: "Current step" })
    const names = (["pending", "running", "done", "failed", "waiting", "current"] as ReadonlyArray<RailStepState>)
      .map(railStepStateLabel)
    expect(new Set(names).size).toBe(6)
  })

  it("draws a subagent's step with an ice-blue ring unless it failed or waits on you", async () => {
    const html = await renderView((h) =>
      ExecutionRail(h, {
        label: "Steps",
        items: [
          { id: "a", title: "Map sessions", state: "running", agent: true },
          { id: "b", title: "Check routes", state: "waiting", agent: true },
          { id: "c", title: "Fix guard", state: "failed", agent: true }
        ]
      })
    )
    expect(html.match(/data-agent="true"/g)).toHaveLength(3)
    expect(html.match(/data-tone="info"/g)).toHaveLength(1)
    expect(html).toContain('aria-label="Subagent, running"')
    expect(html).toContain('data-tone="warn"')
    expect(html).toContain('data-tone="alert"')
  })

  it("cuts a name to a 2-word title", () => {
    expect(railTitleWords("Map the session store", "Subagent")).toBe("Map the")
    expect(railTitleWords("  ", "Subagent")).toBe("Subagent")
  })

  it("renders a named ordered list of steps with rings and 2-word titles", async () => {
    const html = await renderView((h) =>
      ExecutionRail(h, {
        label: "Steps",
        items: [
          { id: "a", title: "Coding agent", state: "running" },
          { id: "b", title: "Running tests", state: "pending" },
          { id: "c", title: "Opening PR", state: "failed" }
        ]
      })
    )
    expect(html).toMatch(/<ol[^>]*class="oa-rail"/)
    expect(html).toContain('aria-label="Steps"')
    expect(html).toContain('data-form="linear"')
    expect(html.match(/class="oa-rail-step"/g)).toHaveLength(3)
    expect(html).toContain('aria-label="Running"')
    expect(html).toContain('aria-current="step"')
    expect(html).toContain('data-tone="alert"')
    expect(html).not.toContain("<button")
    expect(visibleText(html)).toBe("Coding agent Running tests Opening PR")
  })

  it("holds a control beside a step and fields under it (#14432)", async () => {
    const html = await renderView((h) =>
      ExecutionRail(h, {
        label: "Setup",
        testId: "setup",
        items: [
          { id: "a", title: "Create app", state: "done", action: h.button.attr("type", "button").children("Open") },
          { id: "b", title: "Pair tokens", state: "current", body: h.input.attr("aria-label", "Token") }
        ]
      })
    )
    expect(html).toMatch(/class="oa-rail-row"[^>]*>\s*<div class="oa-rail-head"/)
    expect(html).toMatch(/class="oa-rail-action"[^>]*><button/)
    expect(html).toContain('data-testid="setup-body-b"')
    expect(html).toContain('aria-label="Current step"')
    expect(html.match(/aria-current="step"/g)).toHaveLength(1)
    expect(visibleText(html)).toBe("Create app Open Pair tokens")
  })

  it("warns when a step title is over 2 words", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    await renderView((h) =>
      ExecutionRail(h, { label: "Steps", items: [{ id: "a", title: "Running the whole test suite", state: "running" }] })
    )
    expect(String(warn.mock.calls[0]?.[0])).toContain("title has 5 words, the budget is 2")
  })

  it("expands a step in place from its button", async () => {
    const Message = UiSchema.TaggedEnum({ Toggled: { id: Schema.String, expanded: Schema.Boolean } })
    const Harness = Html.component({
      name: "ExecutionRailHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({ open: Schema.Boolean }),
      message: Message,
      restore: false
    }).make({
      init: () => ({ open: false }),
      update: { Toggled: ($, { expanded }) => $.evolve({ open: expanded }) },
      view: (h, model) =>
        ExecutionRail(h, {
          label: "Steps",
          testId: "r",
          onToggle: (id, expanded) => Message.Toggled({ id, expanded }),
          items: [
            {
              id: "a",
              title: "Running tests",
              state: "running",
              expanded: model.open,
              details: h.pre.children("42 passed")
            },
            { id: "b", title: "Opening PR", state: "pending" }
          ]
        })
    })
    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.expect(Locator.testId("r-head-a")).toHaveAttribute("aria-expanded", "false")
        yield* play.expect(Locator.testId("r-details-a")).toBeAbsent()
        yield* play.click(Locator.testId("r-head-a"))
        yield* play.expect(Locator.testId("r-head-a")).toHaveAttribute("aria-expanded", "true")
        yield* play.expect(Locator.testId("r-head-a")).toHaveAttribute("aria-controls", "r-details-a")
        yield* play.expect(Locator.testId("r-details-a")).toHaveText("42 passed")
        yield* play.expect(Locator.testId("r-step-a")).toHaveAttribute("data-expanded", "true")
        yield* play.click(Locator.testId("r-head-a"))
        yield* play.expect(Locator.testId("r-details-a")).toBeAbsent()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("renders typed rows: tile, type word, one line of content, state for screen readers", async () => {
    const html = await renderView((h) =>
      ExecutionRail(h, {
        label: "Structure",
        form: "typed",
        onToggle: () => ({ _tag: "Noop" as const }),
        items: [
          { id: "p", title: "Prompt", state: "done", type: "Prompt", icon: "message-square", content: "Fix the login bug" },
          {
            id: "e",
            title: "Edit",
            state: "waiting",
            type: "Edit",
            icon: "code",
            content: "auth.ts",
            expanded: false,
            details: "diff"
          }
        ]
      })
    )
    expect(html).toContain('data-form="typed"')
    expect(html.match(/data-static="true"/g)).toHaveLength(2)
    expect(html).toContain('<span class="oa-rail-type">Prompt</span>')
    expect(html).toContain('<span class="oa-rail-content">Fix the login bug</span>')
    expect(html).toContain('<span class="sr-only oa-sr-only">Waiting on you</span>')
    expect(html.match(/oa-rail-chevron/g)).toHaveLength(1)
    expect(html.match(/<button/g)).toHaveLength(1)
    expect(visibleText(html)).toBe("Prompt Fix the login bug Edit auth.ts")
  })

  it("renders the branch form, the dotted gap and the Branch action", async () => {
    const html = await renderView((h) =>
      ExecutionRail(h, {
        label: "Steps",
        onBranch: { _tag: "Noop" },
        items: [
          {
            id: "c",
            title: "Picking approach",
            state: "done",
            options: [
              { id: "x", label: "One file", chosen: true },
              { id: "y", label: "Per theme", chosen: false }
            ]
          },
          { kind: "gap", id: "g", label: "12 minutes later" },
          { id: "d", title: "Opening PR", state: "running" }
        ]
      })
    )
    expect(html).toContain('class="oa-rail-branch"')
    expect(html).toContain('data-chosen="true"')
    expect(html).toContain('aria-label="Chosen"')
    expect(html).toContain('aria-label="Not chosen"')
    expect(html).toContain('class="oa-rail-gap"')
    expect(html).toContain('<span class="sr-only oa-sr-only">12 minutes later</span>')
    expect(html).toContain('data-before-gap="true"')
    expect(html).toMatch(/<button[^>]*class="oa-rail-branch-button"/)
    expect(visibleText(html)).toBe("Picking approach One file Per theme Opening PR Branch")
  })

  it("draws a 1px hairline rail, a dotted gap, and reveals details without motion when asked", () => {
    const css = darklitCss()
    const rail = cssRule(css, ".oa-rail-step:not(:last-child)::before")
    expect(rail).toContain("width: 1px")
    expect(rail).toContain("background: var(--_hairline)")
    // The line joins node edge to node edge: the same length between every pair of steps.
    expect(rail).toContain("top: calc((var(--_rail-row) + var(--_rail-node)) / 2)")
    expect(rail).toContain("bottom: calc(-1 * var(--_rail-gap) - (var(--_rail-row) - var(--_rail-node)) / 2)")
    expect(rail).not.toContain("4px")
    expect(cssRule(css, ".oa-rail-gap {")).toContain("border-left: 1px dotted var(--_hairline-strong)")
    expect(cssRule(css, ".oa-rail-details {")).toContain("oa-rail-reveal var(--_dur-base) var(--_ease)")
    const reduced = css.slice(css.indexOf(".oa-rail-branch-button:focus-visible"))
    expect(cssRule(reduced, ".oa-rail-details {")).toContain("animation: none")
  })
})
