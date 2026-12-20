import { Effect, Schema, Stream } from "effect"
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon } from "@openagentsinc/ui"

export type AnimatePreset = "fade-up" | "scale-pop" | "slide-right" | "blur-resolve"
export type InspectorMorphStage = "compact" | "medium" | "expanded"
export type ChoreographyFocus = "overview" | "slot-swap" | "layout-morph" | "exit-queue"
export type CheckRunnerState = "idle" | "running" | "passed"

const PRESET_SPECS: Record<
  AnimatePreset,
  {
    readonly label: string
    readonly durationMs: number
    readonly curve: string
    readonly hiddenStyle: Record<string, string>
    readonly visibleStyle: Record<string, string>
  }
> = {
  "fade-up": {
    label: "fade-up",
    durationMs: 200,
    curve: "cubic-bezier(0.16, 1, 0.3, 1)",
    hiddenStyle: { opacity: "0", transform: "translateY(10px) scale(0.98)" },
    visibleStyle: { opacity: "1", transform: "translateY(0px) scale(1)" }
  },
  "scale-pop": {
    label: "scale-pop",
    durationMs: 180,
    curve: "cubic-bezier(0.34, 1.56, 0.64, 1)",
    hiddenStyle: { opacity: "0", transform: "scale(0.88)" },
    visibleStyle: { opacity: "1", transform: "scale(1)" }
  },
  "slide-right": {
    label: "slide-right",
    durationMs: 220,
    curve: "cubic-bezier(0.16, 1, 0.3, 1)",
    hiddenStyle: { opacity: "0", transform: "translateX(-18px)" },
    visibleStyle: { opacity: "1", transform: "translateX(0px)" }
  },
  "blur-resolve": {
    label: "blur-resolve",
    durationMs: 260,
    curve: "cubic-bezier(0.22, 1, 0.36, 1)",
    hiddenStyle: { opacity: "0", filter: "blur(6px)", transform: "scale(0.97)" },
    visibleStyle: { opacity: "1", filter: "blur(0px)", transform: "scale(1)" }
  }
}

const SIBLING_CARDS = [
  {
    id: "card-kv",
    title: "KV-Cache Prefix Router",
    category: "active",
    metric: "94.2% hit",
    detail: "Pinned 32K prefix blocks across 4 worker lanes with zero re-tokenization drift."
  },
  {
    id: "card-sandbox",
    title: "Seatbelt Policy Gate",
    category: "pinned",
    metric: "0 denials",
    detail: "macOS sandbox-exec profile verified workspace write scope in 1.8ms."
  },
  {
    id: "card-diff",
    title: "Myers Structural Diff",
    category: "active",
    metric: "+48 / -12",
    detail: "AST hunk alignment coalesced 3 adjacent edits into a single reviewable patch."
  },
  {
    id: "card-atif",
    title: "ATIF-v2.0 Replay Sink",
    category: "pinned",
    metric: "18.4 KB",
    detail: "Deterministic wire log checkpointed to local SQLite WAL without main-thread stall."
  }
] as const

const QUEUE_TEMPLATES = [
  { label: "Verify packages/ui typecheck", lane: "tsc --noEmit", eta: "1.2s" },
  { label: "Run Darklit hairline contrast audit", lane: "a11y-check", eta: "0.6s" },
  { label: "Snapshot OpenTUI 96x24 frame", lane: "tui-rpc", eta: "0.4s" },
  { label: "Bundle Effect UI CSF3 stories", lane: "vite-rolldown", eta: "1.9s" },
  { label: "Sign trajectory attestation digest", lane: "ed25519", eta: "0.2s" }
] as const

export const TransitionChoreographyProps = Schema.Struct({
  focusMode: Schema.Literals(["overview", "slot-swap", "layout-morph", "exit-queue"]),
  preset: Schema.Literals(["fade-up", "scale-pop", "slide-right", "blur-resolve"]),
  morphStage: Schema.Literals(["compact", "medium", "expanded"]),
  reducedMotion: Schema.Boolean
})
export type TransitionChoreographyProps = typeof TransitionChoreographyProps.Type

const QueueItemSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  lane: Schema.String,
  eta: Schema.String,
  phase: Schema.Literals(["entering", "active", "exiting"])
})

const TransitionChoreographyModel = Schema.Struct({
  preset: Schema.Literals(["fade-up", "scale-pop", "slide-right", "blur-resolve"]),
  animateMounted: Schema.Boolean,
  animatePhase: Schema.Literals(["visible", "exiting", "hidden"]),
  playCount: Schema.Number,
  morphStage: Schema.Literals(["compact", "medium", "expanded"]),
  groupFilter: Schema.Literals(["all", "active", "pinned"]),
  expandedSiblingId: Schema.NullOr(Schema.String),
  copiedSlot: Schema.Boolean,
  checkState: Schema.Literals(["idle", "running", "passed"]),
  queueSeq: Schema.Number,
  queue: Schema.Array(QueueItemSchema),
  reducedMotion: Schema.Boolean,
  syncedPropsKey: Schema.String
})

const TransitionChoreographyMessage = UiSchema.TaggedEnum({
  SyncedProps: { propsKey: Schema.String },
  SelectedPreset: { preset: Schema.Literals(["fade-up", "scale-pop", "slide-right", "blur-resolve"]) },
  ToggledAnimatePresence: {},
  FinishedAnimateExit: {},
  ReplayedAnimate: {},
  CompletedReplayReset: {},
  SelectedMorphStage: { stage: Schema.Literals(["compact", "medium", "expanded"]) },
  SelectedGroupFilter: { filter: Schema.Literals(["all", "active", "pinned"]) },
  ToggledSiblingCard: { cardId: Schema.String },
  ToggledReducedMotion: {},
  ClickedCopySlot: {},
  ResetCopySlot: {},
  ClickedCheckRunner: {},
  AdvancedCheckRunner: { next: Schema.Literals(["idle", "running", "passed"]) },
  EnqueuedItem: {},
  SettledQueueEnter: { id: Schema.String },
  RequestedRemoveQueueItem: { id: Schema.String },
  FinalizedRemoveQueueItem: { id: Schema.String }
})

const FinishAnimateExitCmd = Command.make(
  "choreography/FinishAnimateExit",
  { args: { delayMs: Schema.Number }, mode: "switch" },
  ({ delayMs }) =>
    Effect.gen(function* () {
      yield* Effect.sleep(`${delayMs} millis`)
      return TransitionChoreographyMessage.FinishedAnimateExit()
    })
)

const ReplayAnimateCmd = Command.make(
  "choreography/ReplayAnimate",
  { args: {}, mode: "switch" },
  () =>
    Effect.gen(function* () {
      yield* Effect.sleep("90 millis")
      return TransitionChoreographyMessage.CompletedReplayReset()
    })
)

const ResetCopySlotCmd = Command.make(
  "choreography/ResetCopySlot",
  { args: {}, mode: "switch" },
  () =>
    Effect.gen(function* () {
      yield* Effect.sleep("1400 millis")
      return TransitionChoreographyMessage.ResetCopySlot()
    })
)

const AdvanceCheckCmd = Command.make(
  "choreography/AdvanceCheck",
  { args: {}, mode: "switch" },
  () =>
    Effect.gen(function* () {
      yield* Effect.sleep("950 millis")
      return TransitionChoreographyMessage.AdvancedCheckRunner({ next: "passed" })
    })
)

const SettleQueueEnterCmd = Command.make(
  "choreography/SettleQueueEnter",
  { args: { id: Schema.String }, mode: "concurrent" },
  ({ id }) =>
    Effect.gen(function* () {
      yield* Effect.sleep("40 millis")
      return TransitionChoreographyMessage.SettledQueueEnter({ id })
    })
)

const FinalizeQueueExitCmd = Command.make(
  "choreography/FinalizeQueueExit",
  { args: { id: Schema.String, delayMs: Schema.Number }, mode: "concurrent" },
  ({ id, delayMs }) =>
    Effect.gen(function* () {
      yield* Effect.sleep(`${delayMs} millis`)
      return TransitionChoreographyMessage.FinalizedRemoveQueueItem({ id })
    })
)

const makePropsKey = (p: TransitionChoreographyProps): string =>
  `${p.focusMode}|${p.preset}|${p.morphStage}|${p.reducedMotion}`

export const TransitionChoreographyShowcase = Html.component({
  name: "TransitionChoreographyShowcase",
  props: TransitionChoreographyProps,
  model: TransitionChoreographyModel,
  message: TransitionChoreographyMessage,
  restore: false
}).make({
  init: ($) => ({
    preset: $.props.preset,
    animateMounted: true,
    animatePhase: "visible",
    playCount: 1,
    morphStage: $.props.morphStage,
    groupFilter: "all",
    expandedSiblingId: "card-kv",
    copiedSlot: false,
    checkState: "idle",
    queueSeq: 3,
    queue: [
      {
        id: "q-1",
        label: QUEUE_TEMPLATES[0].label,
        lane: QUEUE_TEMPLATES[0].lane,
        eta: QUEUE_TEMPLATES[0].eta,
        phase: "active"
      },
      {
        id: "q-2",
        label: QUEUE_TEMPLATES[1].label,
        lane: QUEUE_TEMPLATES[1].lane,
        eta: QUEUE_TEMPLATES[1].eta,
        phase: "active"
      },
      {
        id: "q-3",
        label: QUEUE_TEMPLATES[2].label,
        lane: QUEUE_TEMPLATES[2].lane,
        eta: QUEUE_TEMPLATES[2].eta,
        phase: "active"
      }
    ],
    reducedMotion: $.props.reducedMotion,
    syncedPropsKey: makePropsKey($.props)
  }),
  subscriptions: ({ model, props }) => {
    const nextKey = makePropsKey(props)
    if (nextKey === model.syncedPropsKey) return []
    return [
      Subscription.make("choreography/sync-props", [nextKey], ([k]) =>
        Stream.succeed(TransitionChoreographyMessage.SyncedProps({ propsKey: k }))
      )
    ]
  },
  update: {
    SyncedProps: ($, { propsKey }) =>
      $.evolve({
        preset: $.props.preset,
        morphStage: $.props.morphStage,
        reducedMotion: $.props.reducedMotion,
        syncedPropsKey: propsKey
      }),
    SelectedPreset: ($, { preset }) =>
      $.evolve({
        preset,
        animateMounted: false,
        animatePhase: "hidden",
        playCount: $.model.playCount + 1
      }).run(ReplayAnimateCmd.make({})),
    ToggledAnimatePresence: ($) => {
      if ($.model.animatePhase === "visible") {
        const delayMs = $.model.reducedMotion ? 10 : PRESET_SPECS[$.model.preset].durationMs
        return $.evolve({ animatePhase: "exiting" }).run(
          FinishAnimateExitCmd.make({ delayMs })
        )
      }
      return $.evolve({
        animateMounted: true,
        animatePhase: "visible",
        playCount: $.model.playCount + 1
      })
    },
    FinishedAnimateExit: ($) => $.evolve({ animateMounted: false, animatePhase: "hidden" }),
    ReplayedAnimate: ($) =>
      $.evolve({
        animateMounted: false,
        animatePhase: "hidden",
        playCount: $.model.playCount + 1
      }).run(ReplayAnimateCmd.make({})),
    CompletedReplayReset: ($) => $.evolve({ animateMounted: true, animatePhase: "visible" }),
    SelectedMorphStage: ($, { stage }) => $.evolve({ morphStage: stage }),
    SelectedGroupFilter: ($, { filter }) => $.evolve({ groupFilter: filter }),
    ToggledSiblingCard: ($, { cardId }) =>
      $.evolve({
        expandedSiblingId: $.model.expandedSiblingId === cardId ? null : cardId
      }),
    ToggledReducedMotion: ($) => $.evolve({ reducedMotion: !$.model.reducedMotion }),
    ClickedCopySlot: ($) =>
      $.evolve({ copiedSlot: true }).run(ResetCopySlotCmd.make({})),
    ResetCopySlot: ($) => $.evolve({ copiedSlot: false }),
    ClickedCheckRunner: ($) => {
      if ($.model.checkState === "idle") {
        return $.evolve({ checkState: "running" }).run(AdvanceCheckCmd.make({}))
      }
      if ($.model.checkState === "passed") {
        return $.evolve({ checkState: "idle" })
      }
      return $.model
    },
    AdvancedCheckRunner: ($, { next }) => $.evolve({ checkState: next }),
    EnqueuedItem: ($) => {
      const nextSeq = $.model.queueSeq + 1
      const tpl = QUEUE_TEMPLATES[(nextSeq - 1) % QUEUE_TEMPLATES.length]!
      const id = `q-${nextSeq}`
      return $.evolve({
        queueSeq: nextSeq,
        queue: [
          ...$.model.queue,
          {
            id,
            label: `${tpl.label} #${nextSeq}`,
            lane: tpl.lane,
            eta: tpl.eta,
            phase: $.model.reducedMotion ? "active" : "entering"
          }
        ]
      }).run(SettleQueueEnterCmd.make({ id }))
    },
    SettledQueueEnter: ($, { id }) =>
      $.evolve({
        queue: $.model.queue.map((item) =>
          item.id === id && item.phase === "entering" ? { ...item, phase: "active" } : item
        )
      }),
    RequestedRemoveQueueItem: ($, { id }) => {
      const delayMs = $.model.reducedMotion ? 10 : 260
      return $.evolve({
        queue: $.model.queue.map((item) =>
          item.id === id ? { ...item, phase: "exiting" } : item
        )
      }).run(FinalizeQueueExitCmd.make({ id, delayMs }))
    },
    FinalizedRemoveQueueItem: ($, { id }) =>
      $.evolve({
        queue: $.model.queue.filter((item) => item.id !== id)
      })
  },
  view: (h, model) => {
    const { focusMode } = h.props
    const showAnimate = focusMode === "overview"
    const showSlotSwap = focusMode === "overview" || focusMode === "slot-swap"
    const showLayoutMorph = focusMode === "overview" || focusMode === "layout-morph"
    const showExitQueue = focusMode === "overview" || focusMode === "exit-queue"

    const spec = PRESET_SPECS[model.preset]
    const effectiveDuration = model.reducedMotion ? 0 : spec.durationMs

    const morphDimensions =
      model.morphStage === "compact"
        ? { width: "336px", height: "62px" }
        : model.morphStage === "medium"
          ? { width: "480px", height: "148px" }
          : { width: "100%", height: "218px" }

    const visibleSiblings = SIBLING_CARDS.filter(
      (c) => model.groupFilter === "all" || c.category === model.groupFilter
    )

    return h.div
      .class("w-full max-w-[980px] mx-auto flex flex-col gap-4 text-[13px] text-[#a1a1a6]")
      .attrs({
        "data-testid": "transition-choreography-showcase",
        "data-reduced-motion": model.reducedMotion ? "true" : undefined
      })
      .children(
        // Top Telemetry & Reduced-Motion Bar
        h.div
          .class(
            "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] px-4 py-3"
          )
          .children(
            h.div.class("flex items-center gap-2.5").children(
              Icon(h, { name: "sparkles", size: 15 }),
              h.span.class("font-semibold text-[#f4f4f6]").children("Transition Choreography"),
              h.span
                .class(
                  "rounded-md border border-[rgba(255,255,255,0.08)] bg-[#000000] px-2 py-0.5 font-mono text-[11px] text-[#8a8a93]"
                )
                .children(
                  `preset:${spec.label} · ${effectiveDuration}ms · ${model.reducedMotion ? "prefers-reduced-motion: reduce" : spec.curve}`
                )
            ),
            h.button
              .class(
                model.reducedMotion
                  ? "inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-400/10 px-2.5 py-1 text-[12px] text-amber-300 cursor-pointer"
                  : "inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.08)] bg-[#0e0e11] px-2.5 py-1 text-[12px] text-[#a1a1a6] hover:text-[#f4f4f6] cursor-pointer"
              )
              .attrs({ type: "button" })
              .on("click", TransitionChoreographyMessage.ToggledReducedMotion())
              .children(
                Icon(h, { name: "gauge", size: 14 }),
                h.span(model.reducedMotion ? "Reduced Motion: ON (0ms)" : "Reduced Motion: OFF")
              )
          ),

        // 1. Animate (Enter / Exit Preset Switcher)
        showAnimate
          ? h.div
              .class(
                "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
              )
              .children(
                h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                  h.div.class("flex items-center gap-2").children(
                    h.span
                      .class("font-mono text-[11px] uppercase tracking-wider text-emerald-400")
                      .children("01 · Animate"),
                    h.span.class("text-[#f4f4f6] font-medium").children("Enter / Exit Preset Stage")
                  ),
                  h.div.class("flex flex-wrap items-center gap-1.5").children(
                    ...(["fade-up", "scale-pop", "slide-right", "blur-resolve"] as const).map(
                      (p) =>
                        h.button
                          .key(p)
                          .class(
                            model.preset === p
                              ? "rounded-lg border border-[rgba(255,255,255,0.18)] bg-[#18181b] px-2.5 py-1 font-mono text-[11.5px] text-[#f4f4f6] cursor-pointer"
                              : "rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#000000] px-2.5 py-1 font-mono text-[11.5px] text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer"
                          )
                          .attrs({ type: "button" })
                          .on("click", () =>
                            TransitionChoreographyMessage.SelectedPreset({ preset: p })
                          )
                          .children(p)
                    ),
                    h.button
                      .class(
                        "inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.14)] bg-[#18181b] px-2.5 py-1 text-[12px] text-[#f4f4f6] cursor-pointer"
                      )
                      .attrs({ type: "button" })
                      .on("click", TransitionChoreographyMessage.ReplayedAnimate())
                      .children(Icon(h, { name: "play", size: 12 }), "Play"),
                    h.button
                      .class(
                        "inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.08)] bg-[#0e0e11] px-2.5 py-1 text-[12px] text-[#c4c4cc] cursor-pointer"
                      )
                      .attrs({ type: "button" })
                      .on("click", TransitionChoreographyMessage.ToggledAnimatePresence())
                      .children(model.animatePhase === "visible" ? "Trigger Exit" : "Trigger Enter")
                  )
                ),
                h.div
                  .class(
                    "min-h-[92px] rounded-xl border border-[rgba(255,255,255,0.06)] bg-[#000000] p-4 flex items-center justify-between"
                  )
                  .children(
                    model.animateMounted
                      ? h.div
                          .key(`anim-${model.preset}-${model.playCount}`)
                          .class(
                            `${model.reducedMotion ? "" : "oa-sb-enter"} w-full flex items-center justify-between rounded-lg border border-[rgba(255,255,255,0.1)] bg-[#0e0e11] px-4 py-3`
                          )
                          .style({
                            transition: `all ${effectiveDuration}ms ${spec.curve}`,
                            ...(model.animatePhase === "exiting"
                              ? spec.hiddenStyle
                              : spec.visibleStyle)
                          })
                          .children(
                            h.div.class("flex items-center gap-3").children(
                              h.span
                                .class(
                                  "inline-flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                                )
                                .children(Icon(h, { name: "check-circle", size: 16 })),
                              h.div.children(
                                h.div
                                  .class("text-[#f4f4f6] font-medium")
                                  .children(`Artifact Checkpoint #${model.playCount} Verified`),
                                h.div
                                  .class("font-mono text-[11.5px] text-[#71717a]")
                                  .children(
                                    `phase: ${model.animatePhase} · preset: ${spec.label} · ${effectiveDuration}ms`
                                  )
                              )
                            ),
                            h.span
                              .class(
                                "rounded-full border border-[rgba(255,255,255,0.1)] bg-[#18181b] px-2.5 py-0.5 font-mono text-[11px] text-[#c4c4cc]"
                              )
                              .children("SHA-256 · 9b4e1a")
                          )
                      : h.div
                          .class("w-full text-center font-mono text-[12px] text-[#52525b]")
                          .children("Element unmounted after exit choreography — click “Trigger Enter” or “Play”.")
                  )
              )
          : null,

        // 2 & 3. AnimateLayout + AnimateLayoutGroup
        showLayoutMorph
          ? h.div.class("grid grid-cols-1 gap-4").children(
              // 2. AnimateLayout Morphing Inspector Card
              h.div
                .class(
                  "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
                )
                .children(
                  h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                    h.div.class("flex items-center gap-2").children(
                      h.span
                        .class("font-mono text-[11px] uppercase tracking-wider text-sky-400")
                        .children("02 · AnimateLayout"),
                      h.span
                        .class("text-[#f4f4f6] font-medium")
                        .children("Height / Width Morphing Inspector Card")
                    ),
                    h.div
                      .class(
                        "inline-flex rounded-lg border border-[rgba(255,255,255,0.08)] bg-[#000000] p-0.5 gap-0.5"
                      )
                      .children(
                        ...(["compact", "medium", "expanded"] as const).map((stage) =>
                          h.button
                            .key(stage)
                            .class(
                              model.morphStage === stage
                                ? "rounded-md bg-[#18181b] px-2.5 py-1 font-mono text-[11.5px] text-[#f4f4f6] cursor-pointer"
                                : "rounded-md px-2.5 py-1 font-mono text-[11.5px] text-[#8a8a93] hover:text-[#f4f4f6] cursor-pointer"
                            )
                            .attrs({ type: "button" })
                            .on("click", () =>
                              TransitionChoreographyMessage.SelectedMorphStage({ stage })
                            )
                            .children(stage)
                        )
                      )
                  ),
                  h.div.class("rounded-xl border border-[rgba(255,255,255,0.06)] bg-[#000000] p-4").children(
                    h.div
                      .class(
                        "oa-sb-layout-morph max-w-full overflow-hidden rounded-xl border border-[rgba(255,255,255,0.1)] bg-[#0e0e11] p-3.5 flex flex-col justify-between gap-2.5"
                      )
                      .style(morphDimensions)
                      .attrs({ "data-morph-stage": model.morphStage })
                      .children(
                        h.div.class("flex items-center justify-between gap-3").children(
                          h.div.class("flex items-center gap-2 min-w-0").children(
                            h.span.class("h-2 w-2 rounded-full bg-emerald-400 shrink-0"),
                            h.span
                              .class("font-mono text-[12px] text-[#f4f4f6] truncate")
                              .children("turn_08a4 · DiffView.ts"),
                            h.span
                              .class("font-mono text-[11px] text-[#71717a]")
                              .children("142ms")
                          ),
                          h.span
                            .class(
                              "rounded bg-[#18181b] px-2 py-0.5 font-mono text-[10.5px] text-emerald-300 shrink-0"
                            )
                            .children(model.morphStage.toUpperCase())
                        ),
                        model.morphStage === "medium" || model.morphStage === "expanded"
                          ? h.div
                              .class(
                                "oa-sb-enter rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#000000] px-3 py-2 font-mono text-[11.5px] leading-5"
                              )
                              .children(
                                h.div
                                  .class("text-rose-400")
                                  .children("- const transitionMs = 0"),
                                h.div
                                  .class("text-emerald-400")
                                  .children("+ const transitionMs = reducedMotion ? 0 : 220")
                              )
                          : null,
                        model.morphStage === "expanded"
                          ? h.div
                              .class("oa-sb-enter grid grid-cols-4 gap-2 pt-1 font-mono text-[11px]")
                              .children(
                                ...[
                                  ["KV Hit", "96.4%"],
                                  ["Prefill", "38ms"],
                                  ["Decode", "148 tok/s"],
                                  ["Sandbox", "Seatbelt OK"]
                                ].map(([k, v]) =>
                                  h.div
                                    .key(k!)
                                    .class(
                                      "rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#09090b] px-2.5 py-1.5"
                                    )
                                    .children(
                                      h.div.class("text-[#71717a] text-[10px]").children(k!),
                                      h.div.class("text-[#f4f4f6] font-medium").children(v!)
                                    )
                                )
                              )
                          : null
                      )
                  )
                ),

              // 3. AnimateLayoutGroup Coordinated Sibling Reflow
              h.div
                .class(
                  "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
                )
                .children(
                  h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                    h.div.class("flex items-center gap-2").children(
                      h.span
                        .class("font-mono text-[11px] uppercase tracking-wider text-violet-400")
                        .children("03 · AnimateLayoutGroup"),
                      h.span
                        .class("text-[#f4f4f6] font-medium")
                        .children("Coordinated Sibling Reflow & Filter")
                    ),
                    h.div.class("flex items-center gap-1").children(
                      ...(["all", "active", "pinned"] as const).map((f) =>
                        h.button
                          .key(f)
                          .class(
                            model.groupFilter === f
                              ? "rounded-lg border border-[rgba(255,255,255,0.16)] bg-[#18181b] px-2.5 py-1 font-mono text-[11px] text-[#f4f4f6] cursor-pointer"
                              : "rounded-lg border border-[rgba(255,255,255,0.06)] bg-[#000000] px-2.5 py-1 font-mono text-[11px] text-[#8a8a93] cursor-pointer"
                          )
                          .attrs({ type: "button" })
                          .on("click", () =>
                            TransitionChoreographyMessage.SelectedGroupFilter({ filter: f })
                          )
                          .children(`filter:${f}`)
                      )
                    )
                  ),
                  h.div.class("grid grid-cols-1 md:grid-cols-2 gap-2.5").children(
                    ...visibleSiblings.map((card) => {
                      const expanded = model.expandedSiblingId === card.id
                      return h.button
                        .key(card.id)
                        .class(
                          `oa-sb-layout-morph oa-sb-enter text-left rounded-xl border ${
                            expanded
                              ? "md:col-span-2 border-[rgba(255,255,255,0.18)] bg-[#18181b]"
                              : "border-[rgba(255,255,255,0.08)] bg-[#0e0e11] hover:border-[rgba(255,255,255,0.14)]"
                          } p-3.5 flex flex-col gap-2 cursor-pointer`
                        )
                        .attrs({ type: "button", "aria-expanded": expanded ? "true" : "false" })
                        .on("click", () =>
                          TransitionChoreographyMessage.ToggledSiblingCard({ cardId: card.id })
                        )
                        .children(
                          h.div.class("flex items-center justify-between w-full").children(
                            h.span.class("font-medium text-[#f4f4f6]").children(card.title),
                            h.span
                              .class(
                                "rounded bg-[#000000] px-2 py-0.5 font-mono text-[11px] text-emerald-300 border border-[rgba(255,255,255,0.06)]"
                              )
                              .children(card.metric)
                          ),
                          expanded
                            ? h.div
                                .class("oa-sb-enter text-[12.5px] text-[#a1a1a6] leading-relaxed")
                                .children(card.detail)
                            : h.div
                                .class("font-mono text-[11px] text-[#71717a]")
                                .children("Click to expand card across layout group…")
                        )
                    })
                  )
                )
            )
          : null,

        // 4. SlotTransitionGroup (Button & Status Pill Cross-Swap)
        showSlotSwap
          ? h.div
              .class(
                "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
              )
              .children(
                h.div.class("flex items-center gap-2").children(
                  h.span
                    .class("font-mono text-[11px] uppercase tracking-wider text-amber-400")
                    .children("04 · SlotTransitionGroup"),
                  h.span
                    .class("text-[#f4f4f6] font-medium")
                    .children("Cross-Swapping Action & Verification Pills")
                ),
                h.div
                  .class(
                    "flex flex-wrap items-center gap-4 rounded-xl border border-[rgba(255,255,255,0.06)] bg-[#000000] p-4"
                  )
                  .children(
                    // Copy -> Copied! slot swap
                    h.button
                      .class(
                        model.copiedSlot
                          ? "inline-flex min-w-[138px] items-center justify-center gap-2 rounded-lg border border-emerald-400/40 bg-emerald-400/10 px-3.5 py-2 text-[12.5px] font-medium text-emerald-300 cursor-pointer"
                          : "inline-flex min-w-[138px] items-center justify-center gap-2 rounded-lg border border-[rgba(255,255,255,0.12)] bg-[#18181b] px-3.5 py-2 text-[12.5px] font-medium text-[#f4f4f6] hover:border-[rgba(255,255,255,0.22)] cursor-pointer"
                      )
                      .attrs({ type: "button", "data-testid": "slot-copy-btn" })
                      .on("click", TransitionChoreographyMessage.ClickedCopySlot())
                      .children(
                        model.copiedSlot
                          ? h.span
                              .key("copied")
                              .class("oa-sb-enter inline-flex items-center gap-1.5")
                              .children(Icon(h, { name: "check", size: 14 }), "Copied!")
                          : h.span
                              .key("copy")
                              .class("oa-sb-enter inline-flex items-center gap-1.5")
                              .children(Icon(h, { name: "copy", size: 14 }), "Copy")
                      ),

                    // Run checks -> Running (3/5)… -> All checks passed
                    h.button
                      .class(
                        model.checkState === "passed"
                          ? "inline-flex min-w-[205px] items-center justify-center gap-2 rounded-lg border border-emerald-400/40 bg-emerald-400/10 px-4 py-2 text-[12.5px] font-medium text-emerald-300 cursor-pointer"
                          : model.checkState === "running"
                            ? "inline-flex min-w-[205px] items-center justify-center gap-2 rounded-lg border border-sky-400/40 bg-sky-400/10 px-4 py-2 text-[12.5px] font-medium text-sky-300 cursor-wait"
                            : "inline-flex min-w-[205px] items-center justify-center gap-2 rounded-lg border border-[rgba(255,255,255,0.12)] bg-[#0e0e11] px-4 py-2 text-[12.5px] font-medium text-[#f4f4f6] hover:bg-[#18181b] cursor-pointer"
                      )
                      .attrs({ type: "button", "data-testid": "slot-checks-btn" })
                      .on("click", TransitionChoreographyMessage.ClickedCheckRunner())
                      .children(
                        model.checkState === "idle"
                          ? h.span
                              .key("idle")
                              .class("oa-sb-enter inline-flex items-center gap-2")
                              .children(Icon(h, { name: "play", size: 14 }), "Run checks")
                          : model.checkState === "running"
                            ? h.span
                                .key("running")
                                .class("oa-sb-enter inline-flex items-center gap-2")
                                .children(Icon(h, { name: "loader", size: 14 }), "Running (3/5)…")
                            : h.span
                                .key("passed")
                                .class("oa-sb-enter inline-flex items-center gap-2")
                                .children(
                                  Icon(h, { name: "check-circle", size: 14 }),
                                  "All checks passed"
                                )
                      ),

                    h.span
                      .class("font-mono text-[11.5px] text-[#71717a]")
                      .children(
                        model.checkState === "passed"
                          ? "Click “All checks passed” to reset cycle"
                          : "Keyed slot children cross-swap without layout jitter"
                      )
                  )
              )
          : null,

        // 5. TransitionGroup (Exit-Retaining Animated Queue List)
        showExitQueue
          ? h.div
              .class(
                "rounded-xl border border-[rgba(255,255,255,0.08)] bg-[#09090b] p-4 flex flex-col gap-3"
              )
              .children(
                h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                  h.div.class("flex items-center gap-2").children(
                    h.span
                      .class("font-mono text-[11px] uppercase tracking-wider text-rose-400")
                      .children("05 · TransitionGroup"),
                    h.span
                      .class("text-[#f4f4f6] font-medium")
                      .children("Exit-Retaining Verification Queue"),
                    h.span
                      .class(
                        "rounded bg-[#000000] px-2 py-0.5 font-mono text-[11px] text-[#8a8a93] border border-[rgba(255,255,255,0.06)]"
                      )
                      .children(`${model.queue.length} mounted`)
                  ),
                  h.button
                    .class(
                      "inline-flex items-center gap-1.5 rounded-lg border border-[rgba(255,255,255,0.14)] bg-[#18181b] px-3 py-1.5 text-[12px] font-medium text-[#f4f4f6] hover:border-[rgba(255,255,255,0.24)] cursor-pointer"
                    )
                    .attrs({ type: "button", "data-testid": "enqueue-item-btn" })
                    .on("click", TransitionChoreographyMessage.EnqueuedItem())
                    .children(Icon(h, { name: "plus", size: 14 }), "Enqueue")
                ),
                h.div.class("flex flex-col gap-2").children(
                  model.queue.length === 0
                    ? h.div
                        .class(
                          "rounded-lg border border-dashed border-[rgba(255,255,255,0.08)] bg-[#000000] p-5 text-center font-mono text-[12px] text-[#71717a]"
                        )
                        .children("Queue drained — click “+ Enqueue” to animate items in.")
                    : h.div.class("flex flex-col gap-1.5").children(
                        ...model.queue.map((item) => {
                          const isExiting = item.phase === "exiting"
                          const isEntering = item.phase === "entering"
                          return h.div
                            .key(item.id)
                            .class(
                              "oa-sb-enter flex items-center justify-between gap-3 rounded-lg border border-[rgba(255,255,255,0.08)] bg-[#0e0e11] px-3.5 py-2.5"
                            )
                            .style({
                              transition: model.reducedMotion
                                ? "none"
                                : "opacity 240ms ease, transform 240ms cubic-bezier(0.16, 1, 0.3, 1), border-color 200ms ease",
                              opacity: isExiting || isEntering ? "0" : "1",
                              transform: isExiting
                                ? "translateX(22px) scale(0.97)"
                                : isEntering
                                  ? "translateY(-8px) scale(0.98)"
                                  : "translateX(0) scale(1)",
                              borderColor: isExiting
                                ? "rgba(248, 113, 113, 0.45)"
                                : "rgba(255, 255, 255, 0.08)"
                            })
                            .attrs({ "data-phase": item.phase })
                            .children(
                              h.div.class("flex items-center gap-2.5 min-w-0").children(
                                h.span
                                  .class(
                                    isExiting
                                      ? "rounded bg-rose-400/15 px-1.5 py-0.5 font-mono text-[10px] text-rose-300"
                                      : "rounded bg-emerald-400/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300"
                                  )
                                  .children(item.phase.toUpperCase()),
                                h.span
                                  .class("text-[#f4f4f6] truncate")
                                  .children(item.label)
                              ),
                              h.div.class("flex items-center gap-2.5 shrink-0").children(
                                h.span
                                  .class("font-mono text-[11px] text-[#71717a]")
                                  .children(`${item.lane} · ${item.eta}`),
                                h.button
                                  .class(
                                    "inline-flex h-6 w-6 items-center justify-center rounded-md border border-[rgba(255,255,255,0.08)] bg-[#18181b] text-[#8a8a93] hover:border-rose-400/40 hover:text-rose-300 cursor-pointer"
                                  )
                                  .attrs({
                                    type: "button",
                                    "aria-label": `Remove ${item.label}`
                                  })
                                  .prop("disabled", isExiting)
                                  .on("click", () =>
                                    TransitionChoreographyMessage.RequestedRemoveQueueItem({
                                      id: item.id
                                    })
                                  )
                                  .children(Icon(h, { name: "x", size: 12 }))
                              )
                            )
                        })
                      )
                )
              )
          : null
      )
  }
})
