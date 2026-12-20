import { Effect, Schema, Stream } from "effect"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { UPDATE_STORY_ARGS } from "storybook/internal/core-events"
import { addons } from "storybook/internal/preview-api"
import type { RenderContext } from "storybook/internal/types"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  EFFECT_UI_CHANNELS,
  type EffectStoryTarget,
  type EffectUiRenderer,
  effectComponent,
  effectView,
  getActiveMountDiagnostics,
  render,
  renderToCanvas
} from "../src/index.ts"

const CounterProps = Schema.Struct({
  label: Schema.String,
  tone: Schema.Literals(["ok", "warn"])
})

const CounterModel = Schema.Struct({
  clicks: Schema.Number
})

const CounterMsg = UiSchema.TaggedEnum({
  Increment: {}
})

const CounterEvents = UiSchema.TaggedEnum({
  ClickedCount: { total: Schema.Number }
})

const CounterCard = Html.component({
  name: "CounterCard",
  props: CounterProps,
  model: CounterModel,
  message: CounterMsg,
  events: CounterEvents,
  restore: false
}).make({
  init: () => ({ clicks: 0 }),
  update: ($, msg) =>
    CounterMsg.match(msg, {
      Increment: () => {
        const next = $.model.clicks + 1
        return $.set({ clicks: next }).emit(CounterEvents.ClickedCount({ total: next }))
      }
    }),
  view: (h, model) =>
    h.div
      .attrs({
        "data-testid": "counter-card",
        "data-tone": h.props.tone
      })
      .children(
        h.span.attrs({ "data-testid": "counter-label" }).children(h.props.label),
        h.button
          .attrs({ type: "button", "data-testid": "counter-btn" })
          .on("click", CounterMsg.Increment())
          .children(`Count ${model.clicks}`)
      )
})

const flushUi = async (): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, 15))
}

const makeRenderContext = (overrides: {
  readonly id: string
  readonly args: Record<string, unknown>
  readonly forceRemount: boolean
  readonly target: EffectStoryTarget<any>
  readonly unboundStoryFn?: unknown
  readonly globals?: Record<string, unknown>
  readonly parameters?: Record<string, unknown>
}): RenderContext<EffectUiRenderer> => {
  const unbound = overrides.unboundStoryFn ?? overrides.target
  return {
    id: overrides.id,
    componentId: "primitives-test",
    tags: [],
    name: "Default",
    kind: "Primitives/Test",
    title: "Primitives/Test",
    story: "Default",
    forceRemount: overrides.forceRemount,
    showMain: vi.fn(),
    showError: vi.fn(),
    showException: vi.fn(),
    storyFn: () => overrides.target,
    unboundStoryFn: (() => overrides.target) as never,
    storyContext: {
      id: overrides.id,
      name: "Default",
      kind: "Primitives/Test",
      title: "Primitives/Test",
      story: "Default",
      args: overrides.args,
      initialArgs: overrides.args,
      argTypes: {},
      globals: overrides.globals ?? { viewport: 1440, ground: "void", reducedMotion: false },
      parameters: overrides.parameters ?? {},
      hooks: {} as never,
      loaded: {},
      viewMode: "story",
      originalStoryFn: unbound as never,
      unboundStoryFn: unbound as never,
      canvasElement: document.body,
      context: {} as never
    } as unknown as RenderContext<EffectUiRenderer>["storyContext"]
  }
}

describe("EffectUiRenderer (render & renderToCanvas)", () => {
  const emitted: Array<{ readonly event: string; readonly payload: unknown }> = []
  let containers: Array<HTMLElement> = []

  beforeEach(() => {
    emitted.length = 0
    containers = []
    document.title = "Host Title"
    addons.setChannel({
      emit: (event: string, payload?: unknown) => {
        emitted.push({ event, payload })
      },
      on: () => {},
      off: () => {}
    } as never)
  })

  afterEach(() => {
    for (const el of containers) {
      el.remove()
    }
  })

  const createContainer = (): HTMLElement => {
    const el = document.createElement("div")
    document.body.appendChild(el)
    containers.push(el)
    return el
  }

  it("mounts both stateless view functions and stateful Html.component definitions without touching document.title", async () => {
    const viewCanvas = createContainer()
    const statelessView = (h: Html.H<never>, opts: { readonly text: string }) =>
      h.span.attrs({ "data-testid": "stateless-pill" }).children(opts.text)

    const viewTarget = render(
      { text: "Ready" },
      {
        id: "primitives-pill--default",
        component: statelessView
      } as never
    )
    const teardownView = await renderToCanvas(
      makeRenderContext({
        id: "primitives-pill--default",
        args: { text: "Ready" },
        forceRemount: true,
        target: viewTarget,
        unboundStoryFn: statelessView
      }),
      viewCanvas
    )
    await flushUi()

    expect(viewCanvas.querySelector("[data-testid='stateless-pill']")?.textContent).toBe("Ready")
    expect(document.title).toBe("Host Title")

    const cmpCanvas = createContainer()
    const cmpTarget = render(
      { label: "Deploy", tone: "ok" },
      {
        id: "primitives-counter--default",
        component: CounterCard
      } as never
    )
    const teardownCmp = await renderToCanvas(
      makeRenderContext({
        id: "primitives-counter--default",
        args: { label: "Deploy", tone: "ok" },
        forceRemount: true,
        target: cmpTarget,
        unboundStoryFn: CounterCard
      }),
      cmpCanvas
    )
    await flushUi()

    expect(cmpCanvas.querySelector("[data-testid='counter-label']")?.textContent).toBe("Deploy")
    expect(cmpCanvas.querySelector("[data-testid='counter-btn']")?.textContent).toBe("Count 0")
    expect(getActiveMountDiagnostics(viewCanvas)?.rootPath).not.toBe(
      getActiveMountDiagnostics(cmpCanvas)?.rootPath
    )

    await teardownView()
    await teardownCmp()
  })

  it("updates props in-place via root.setProps when forceRemount is false while preserving internal Html.component Model state", async () => {
    const canvas = createContainer()
    const target = effectComponent(CounterCard)

    const teardown1 = await renderToCanvas(
      makeRenderContext({
        id: "primitives-counter--live",
        args: { label: "Initial", tone: "ok" },
        forceRemount: true,
        target
      }),
      canvas
    )
    await flushUi()

    const buttonBefore = canvas.querySelector("[data-testid='counter-btn']") as HTMLButtonElement
    expect(buttonBefore).not.toBeNull()

    buttonBefore.click()
    await flushUi()
    buttonBefore.click()
    await flushUi()

    expect(buttonBefore.textContent).toBe("Count 2")
    const diagBefore = getActiveMountDiagnostics(canvas)
    expect(diagBefore?.propUpdates).toBe(0)
    expect(diagBefore?.getComponentModels()[0]?.model).toEqual({ clicks: 2 })

    const emittedEvents = emitted.filter((e) => e.event === EFFECT_UI_CHANNELS.EVENT)
    expect(emittedEvents).toHaveLength(2)

    // Mutate Controls (forceRemount: false) -> must call root.setProps without resetting clicks!
    const teardown2 = await renderToCanvas(
      makeRenderContext({
        id: "primitives-counter--live",
        args: { label: "Updated Label", tone: "warn" },
        forceRemount: false,
        target
      }),
      canvas
    )
    await flushUi()

    const buttonAfter = canvas.querySelector("[data-testid='counter-btn']") as HTMLButtonElement
    expect(buttonAfter).toBe(buttonBefore)
    expect(buttonAfter.textContent).toBe("Count 2")
    expect(canvas.querySelector("[data-testid='counter-label']")?.textContent).toBe(
      "Updated Label"
    )
    expect(canvas.querySelector("[data-testid='counter-card']")?.getAttribute("data-tone")).toBe(
      "warn"
    )

    const diagAfter = getActiveMountDiagnostics(canvas)
    expect(diagAfter?.mountCount).toBe(diagBefore?.mountCount)
    expect(diagAfter?.propUpdates).toBe(1)
    expect(diagAfter?.getComponentModels()[0]?.model).toEqual({ clicks: 2 })
    expect(teardown2).toBe(teardown1)

    // forceRemount: true -> closes prior Scope and mounts fresh with Model reset to 0
    const teardown3 = await renderToCanvas(
      makeRenderContext({
        id: "primitives-counter--live",
        args: { label: "Fresh Mount", tone: "ok" },
        forceRemount: true,
        target
      }),
      canvas
    )
    await flushUi()
    expect(canvas.querySelector("[data-testid='counter-btn']")?.textContent).toBe("Count 0")
    await teardown3()
  })

  it("synchronizes controlled form inputs two-way without snapping back and emits UPDATE_STORY_ARGS", async () => {
    const canvas = createContainer()
    const target = effectView<{ readonly value: string; readonly checked: boolean }>(
      (h, args, ctx) =>
        h.div.children(
          h.input
            .attrs({
              type: "text",
              "data-testid": "controlled-input"
            })
            .value(args.value)
            .on("input", ({ value }) => ctx.setArg("value", value)),
          h.input
            .attrs({
              type: "checkbox",
              "data-testid": "controlled-checkbox"
            })
            .checked(args.checked)
            .on("change", ({ checked }) => ctx.setArg("checked", checked))
        )
    )

    const teardown = await renderToCanvas(
      makeRenderContext({
        id: "primitives-input--controlled",
        args: { value: "initial", checked: false },
        forceRemount: true,
        target
      }),
      canvas
    )
    await flushUi()

    const inputEl = canvas.querySelector("[data-testid='controlled-input']") as HTMLInputElement
    expect(inputEl.value).toBe("initial")

    inputEl.value = "ada@openagents.com"
    inputEl.dispatchEvent(new Event("input", { bubbles: true }))
    await flushUi()

    // Value stays echoed via localArgsOverlay instead of snapping back to "initial"
    expect(inputEl.value).toBe("ada@openagents.com")
    expect(
      emitted.find((e) => e.event === UPDATE_STORY_ARGS)?.payload
    ).toEqual({
      storyId: "primitives-input--controlled",
      updatedArgs: { value: "ada@openagents.com" }
    })

    await teardown()
  })

  it("deterministically closes Effect Scopes, subscriptions, and fibers on teardown and story switch", async () => {
    let acquired = 0
    let released = 0

    const SubMsg = UiSchema.TaggedEnum({ Tick: {} })
    const SubscribedBox = Html.component({
      name: "SubscribedBox",
      props: Schema.Struct({ title: Schema.String }),
      model: Schema.Struct({}),
      message: SubMsg,
      restore: false
    }).make({
      init: () => ({}),
      subscriptions: () => [
        Subscription.make(
          "test/lifecycle",
          Stream.fromEffect(
            Effect.acquireRelease(
              Effect.sync(() => {
                acquired += 1
                return SubMsg.Tick()
              }),
              () =>
                Effect.sync(() => {
                  released += 1
                })
            )
          ).pipe(Stream.concat(Stream.never))
        )
      ],
      update: ($) => $.model,
      view: (h) => h.div.attrs({ "data-testid": "sub-box" }).children(h.props.title)
    })

    const canvas = createContainer()
    const teardownA = await renderToCanvas(
      makeRenderContext({
        id: "primitives-sub--first",
        args: { title: "First" },
        forceRemount: true,
        target: effectComponent(SubscribedBox)
      }),
      canvas
    )
    await flushUi()

    expect(acquired).toBe(1)
    expect(released).toBe(0)

    // Switching to a new story ID on the same canvasElement must close the first Scope automatically
    const teardownB = await renderToCanvas(
      makeRenderContext({
        id: "primitives-sub--second",
        args: { title: "Second" },
        forceRemount: false,
        target: effectView((h) => h.span("Second"))
      }),
      canvas
    )
    await flushUi()

    expect(released).toBe(1)
    expect(teardownA).not.toBe(teardownB)

    await teardownB()
    expect(getActiveMountDiagnostics(canvas)).toBeUndefined()
    expect(canvas.innerHTML).toBe("")
  })
})
