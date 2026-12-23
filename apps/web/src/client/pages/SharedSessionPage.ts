/**
 * Darklit v2 Read-Only Shared Session Viewer (`/s/:shareId#<key>`, `#15050`).
 *
 * Decrypts URL-fragment `AES-256-GCM` ciphertext (`window.location.hash.slice(1)`)
 * strictly in-browser via WebCrypto (`0` key bytes ever sent over HTTP) and renders
 * the read-only conversation stream using `@openagentsinc/ui` primitives (`MarkdownView`,
 * `CodeBlock`, collapsible `Row` tool blocks, `DiffView`, `CopyButton`, `RingGlyph`,
 * `InlinePair`, `Advanced`).
 */
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import {
  decryptSharedSessionSnapshot,
  GetSharedSessionResponse,
  SharedSessionSnapshotV1,
  type SharedSessionStepView,
  type SharedSessionToolBlock,
  type SharedSessionVisibility
} from "@openagentsinc/shared/session-shares.ts"
import {
  Advanced,
  CodeBlock,
  CopyButton,
  DiffView,
  InlinePair,
  MarkdownView,
  RingGlyph,
  Row
} from "@openagentsinc/ui"
import { Effect, Option, Queue, Schema, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { SiteFooter, SiteHeader } from "../components/SiteChrome.ts"

const SharedSessionPhaseSchema = Schema.Literals([
  "loading",
  "ready",
  "missing_key",
  "decrypt_failed",
  "not_found",
  "error"
])
type SharedSessionPhase = typeof SharedSessionPhaseSchema.Type

export const SharedSessionPageProps = Schema.Struct({
  shareId: Schema.String,
  initialSnapshot: Schema.optional(SharedSessionSnapshotV1),
  initialVisibility: Schema.optional(Schema.Literals(["e2ee", "public"]))
})
export type SharedSessionPageProps = typeof SharedSessionPageProps.Type

const SharedSessionPageModel = Schema.Struct({
  phase: SharedSessionPhaseSchema,
  visibility: Schema.NullOr(Schema.Literals(["e2ee", "public"])),
  snapshot: Schema.NullOr(SharedSessionSnapshotV1),
  expandedToolIds: Schema.Array(Schema.String),
  expandedReasoningSteps: Schema.Array(Schema.Number),
  detailsOpen: Schema.Boolean,
  permalinkUrl: Schema.String
})

const SharedSessionPageMsg = UiSchema.TaggedEnum({
  LoadedSnapshot: {
    visibility: Schema.Literals(["e2ee", "public"]),
    snapshot: SharedSessionSnapshotV1,
    permalinkUrl: Schema.String
  },
  FailedLoad: {
    phase: Schema.Literals(["missing_key", "decrypt_failed", "not_found", "error"])
  },
  ToggledTool: { callId: Schema.String },
  ToggledReasoning: { stepId: Schema.Number },
  ChangedDetailsOpen: { open: Schema.Boolean }
})
type SharedSessionPageMsg = typeof SharedSessionPageMsg.Type

const clampInlineWords = (text: string, maxWords: number): string => {
  const words = text.trim().split(/\s+/).filter(Boolean)
  return words.slice(0, maxWords).join(" ")
}

const fetchAndResolveShareEffect = (
  shareId: string
): Effect.Effect<SharedSessionPageMsg, never, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const cleanId = shareId.trim()
    if (!cleanId) {
      return SharedSessionPageMsg.FailedLoad({ phase: "not_found" })
    }
    const client = yield* HttpClient.HttpClient
    const resExit = yield* client
      .execute(
        HttpClientRequest.get(`/api/v1/shares/${encodeURIComponent(cleanId)}`).pipe(
          HttpClientRequest.acceptJson
        )
      )
      .pipe(Effect.exit)
    if (resExit._tag === "Failure") {
      return SharedSessionPageMsg.FailedLoad({ phase: "error" })
    }
    const res = resExit.value
    if (res.status === 404) {
      return SharedSessionPageMsg.FailedLoad({ phase: "not_found" })
    }
    if (res.status < 200 || res.status >= 300) {
      return SharedSessionPageMsg.FailedLoad({ phase: "error" })
    }
    const rawTextExit = yield* res.text.pipe(Effect.exit)
    if (rawTextExit._tag === "Failure") {
      return SharedSessionPageMsg.FailedLoad({ phase: "error" })
    }
    let rawJson: unknown
    try {
      rawJson = JSON.parse(rawTextExit.value)
    } catch {
      return SharedSessionPageMsg.FailedLoad({ phase: "error" })
    }
    const decodedOpt = Schema.decodeUnknownOption(GetSharedSessionResponse)(rawJson)
    if (Option.isNone(decodedOpt)) {
      return SharedSessionPageMsg.FailedLoad({ phase: "error" })
    }
    const wire = decodedOpt.value
    const href = typeof window !== "undefined" ? window.location.href : `/s/${cleanId}`

    if (wire.visibility === "public") {
      if (!wire.plaintextSnapshot) {
        return SharedSessionPageMsg.FailedLoad({ phase: "error" })
      }
      let snapJson: unknown
      try {
        snapJson = JSON.parse(wire.plaintextSnapshot)
      } catch {
        return SharedSessionPageMsg.FailedLoad({ phase: "error" })
      }
      const snapOpt = Schema.decodeUnknownOption(SharedSessionSnapshotV1)(snapJson)
      if (Option.isNone(snapOpt)) {
        return SharedSessionPageMsg.FailedLoad({ phase: "error" })
      }
      return SharedSessionPageMsg.LoadedSnapshot({
        visibility: "public",
        snapshot: snapOpt.value,
        permalinkUrl: href
      })
    }

    const rawHash = typeof window !== "undefined" ? window.location.hash : ""
    const fragmentKey = (rawHash.startsWith("#") ? rawHash.slice(1) : rawHash).trim()
    if (!fragmentKey) {
      return SharedSessionPageMsg.FailedLoad({ phase: "missing_key" })
    }
    if (!wire.ciphertext || !wire.ivBase64Url) {
      return SharedSessionPageMsg.FailedLoad({ phase: "error" })
    }

    const decryptedExit = yield* Effect.tryPromise({
      try: () =>
        decryptSharedSessionSnapshot({
          ciphertextBase64Url: wire.ciphertext!,
          ivBase64Url: wire.ivBase64Url!,
          fragmentKey
        }),
      catch: () => "decrypt_failed" as const
    }).pipe(Effect.exit)

    if (decryptedExit._tag === "Failure") {
      return SharedSessionPageMsg.FailedLoad({ phase: "decrypt_failed" })
    }
    return SharedSessionPageMsg.LoadedSnapshot({
      visibility: "e2ee",
      snapshot: decryptedExit.value,
      permalinkUrl: href
    })
  })

const makeShareLoadSubscription = (shareId: string) =>
  Subscription.make(
    `openagents/SharedSessionLoad:${shareId}`,
    Stream.unwrap(
      Effect.sync(() => {
        if (typeof window === "undefined") {
          return Stream.empty
        }
        const hashChanges = Stream.callback<number>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              let tick = 1
              const onHashChange = () => {
                Queue.offerUnsafe(queue, tick++)
              }
              window.addEventListener("hashchange", onHashChange)
              return () => window.removeEventListener("hashchange", onHashChange)
            }),
            (cleanup) => Effect.sync(cleanup)
          )
        )
        return Stream.concat(Stream.make(0), hashChanges).pipe(
          Stream.mapEffect(() =>
            fetchAndResolveShareEffect(shareId).pipe(Effect.provide(FetchHttpClient.layer))
          )
        )
      })
    )
  )

const renderToolBlock = (
  h: Html.H<SharedSessionPageMsg>,
  tb: SharedSessionToolBlock,
  expandedToolIds: ReadonlyArray<string>
) => {
  const isOpen = expandedToolIds.includes(tb.callId)
  const panelId = `shared-tool-panel-${tb.callId}`
  const rowTitle = tb.summaryLabel ? `${tb.toolName} ${tb.summaryLabel}` : tb.toolName

  return h.div
    .key(`tool-${tb.callId}`)
    .class("py-1")
    .attrs({ "data-testid": `shared-tool-block-${tb.callId}` })
    .children(
      Row(h, {
        key: `tool-row-${tb.callId}`,
        title: rowTitle,
        ring: tb.isError
          ? { state: "semantic", tone: "alert", size: 10, label: "Failed" }
          : { state: "semantic", tone: "info", size: 10, label: "Tool" },
        expanded: isOpen,
        controls: panelId,
        onSelect: SharedSessionPageMsg.ToggledTool({ callId: tb.callId }),
        testId: `shared-tool-row-${tb.callId}`
      }),
      tb.diff !== undefined
        ? h.div.class("mt-2").children(
            DiffView(h, {
              path: tb.diff.filePath,
              additions: tb.diff.additions,
              deletions: tb.diff.deletions,
              patch: tb.diff.patch,
              showHeader: false,
              keyPrefix: `shared-diff-${tb.callId}`,
              testId: `shared-diff-${tb.callId}`
            })
          )
        : null,
      isOpen
        ? h.div
            .id(panelId)
            .class("mt-2 flex flex-col gap-2 pl-5")
            .attrs({ "data-testid": `shared-tool-details-${tb.callId}` })
            .children(
              CodeBlock(h, {
                code: tb.argumentsJson,
                language: "json",
                keyPrefix: `shared-args-${tb.callId}`,
                testId: `shared-tool-args-${tb.callId}`
              }),
              tb.outputText !== undefined && tb.outputText.trim().length > 0 && tb.diff === undefined
                ? CodeBlock(h, {
                    code: tb.outputText,
                    language: "text",
                    keyPrefix: `shared-out-${tb.callId}`,
                    testId: `shared-tool-output-${tb.callId}`
                  })
                : null
            )
        : null
    )
}

const renderStepView = (
  h: Html.H<SharedSessionPageMsg>,
  step: SharedSessionStepView,
  expandedToolIds: ReadonlyArray<string>,
  expandedReasoningSteps: ReadonlyArray<number>
) => {
  if (step.source === "system" && step.message.trim().length === 0 && step.toolBlocks.length === 0) {
    return null
  }

  const isUser = step.source === "user"
  const isReasoningOpen = expandedReasoningSteps.includes(step.stepId)
  const reasonPanelId = `shared-reason-panel-${step.stepId}`
  const actorLabel = isUser
    ? "You"
    : step.source === "system"
      ? "System"
      : step.modelName
        ? clampInlineWords(step.modelName, 2)
        : "Agent"

  return h.article
    .key(`step-${step.stepId}`)
    .class("flex flex-col gap-2.5 border-b border-subtle py-5 last:border-b-0")
    .attrs({ "data-testid": `shared-step-${step.stepId}` })
    .children(
      h.div.class("flex items-center gap-2").children(
        isUser
          ? RingGlyph(h, { state: "person", size: 10, decorative: true })
          : RingGlyph(h, { state: "idle", settled: true, size: 10, decorative: true }),
        h.span.class("text-xs text-tertiary").children(actorLabel)
      ),
      step.reasoning !== undefined && step.reasoning.trim().length > 0
        ? h.div.class("pl-4").children(
            Row(h, {
              key: `reason-row-${step.stepId}`,
              label: "Reasoning",
              ring: { state: "idle", size: 10, decorative: true },
              expanded: isReasoningOpen,
              controls: reasonPanelId,
              onSelect: SharedSessionPageMsg.ToggledReasoning({ stepId: step.stepId }),
              testId: `shared-reasoning-row-${step.stepId}`
            }),
            isReasoningOpen
              ? h.div
                  .id(reasonPanelId)
                  .class("mt-2 pl-5 text-sm text-secondary")
                  .children(
                    MarkdownView(h, {
                      content: step.reasoning,
                      copyKey: `shared-reason-md-${step.stepId}`,
                      showCopyButton: false
                    })
                  )
              : null
          )
        : null,
      step.message.trim().length > 0
        ? h.div
            .class(isUser ? "pl-4 text-sm text-primary" : "pl-4 text-sm text-secondary")
            .children(
              MarkdownView(h, {
                content: step.message,
                copyKey: `shared-msg-${step.stepId}`,
                showCopyButton: !isUser
              })
            )
        : null,
      step.toolBlocks.length > 0
        ? h.div
            .class("flex flex-col gap-1 pl-4")
            .children(...step.toolBlocks.map((tb) => renderToolBlock(h, tb, expandedToolIds)))
        : null
    )
}

const errorCopyForPhase = (phase: SharedSessionPhase): string => {
  switch (phase) {
    case "missing_key":
      return "Decryption key missing from link."
    case "decrypt_failed":
      return "Unable to unlock shared session."
    case "not_found":
      return "Session link expired or revoked."
    default:
      return "Unable to load shared session."
  }
}

export const SharedSessionPage = Html.component({
  name: "SharedSessionPage",
  props: SharedSessionPageProps,
  model: SharedSessionPageModel,
  message: SharedSessionPageMsg
}).make({
  init: ($) => ({
    phase: $.props.initialSnapshot !== undefined ? ("ready" as const) : ("loading" as const),
    visibility:
      $.props.initialVisibility ?? ($.props.initialSnapshot !== undefined ? "e2ee" : null),
    snapshot: $.props.initialSnapshot ?? null,
    expandedToolIds: [],
    expandedReasoningSteps: [],
    detailsOpen: false,
    permalinkUrl: `/s/${$.props.shareId}`
  }),
  subscriptions: ({ props }) =>
    props.initialSnapshot !== undefined ? [] : [makeShareLoadSubscription(props.shareId)],
  update: {
    LoadedSnapshot: ($, { visibility, snapshot, permalinkUrl }) =>
      $.evolve({
        phase: "ready",
        visibility,
        snapshot,
        permalinkUrl
      }),
    FailedLoad: ($, { phase }) =>
      $.evolve({
        phase,
        snapshot: null
      }),
    ToggledTool: ($, { callId }) => {
      const exists = $.model.expandedToolIds.includes(callId)
      const next = exists
        ? $.model.expandedToolIds.filter((id) => id !== callId)
        : [...$.model.expandedToolIds, callId]
      return $.evolve({ expandedToolIds: next })
    },
    ToggledReasoning: ($, { stepId }) => {
      const exists = $.model.expandedReasoningSteps.includes(stepId)
      const next = exists
        ? $.model.expandedReasoningSteps.filter((id) => id !== stepId)
        : [...$.model.expandedReasoningSteps, stepId]
      return $.evolve({ expandedReasoningSteps: next })
    },
    ChangedDetailsOpen: ($, { open }) => $.evolve({ detailsOpen: open })
  },
  view: (h, model) => {
    const snap = model.snapshot
    const visibilityLabel: string =
      (model.visibility as SharedSessionVisibility | null) === "public"
        ? "Public link"
        : "Encrypted link"

    return h.div
      .class("flex min-h-dvh w-full flex-col bg-surface text-primary")
      .attrs({ "data-testid": "shared-session-page" })
      .children(
        SiteHeader(h, "/s"),
        h.main
          .class("mx-auto flex w-full max-w-2xl flex-1 flex-col px-6 py-8")
          .children(
            model.phase === "loading"
              ? h.div
                  .class("flex flex-1 items-center justify-center py-20")
                  .attrs({
                    role: "status",
                    "aria-label": "Loading session",
                    "data-testid": "shared-session-loading"
                  })
                  .children(RingGlyph(h, { state: "working", size: 14, label: "Loading" }))
              : model.phase !== "ready" || snap === null
                ? h.div
                    .class("flex flex-1 items-center justify-center py-20")
                    .attrs({
                      role: "alert",
                      "data-testid": "shared-session-error",
                      "data-error-phase": model.phase
                    })
                    .children(
                      h.div.class("flex items-center gap-2.5 text-sm text-secondary").children(
                        RingGlyph(h, { state: "semantic", tone: "alert", size: 12 }),
                        h.span(errorCopyForPhase(model.phase))
                      )
                    )
                : h.div
                    .class("flex flex-col gap-6")
                    .attrs({ "data-testid": "shared-session-ready" })
                    .children(
                      h.header
                        .class("flex flex-col gap-3 border-b border-subtle pb-5")
                        .attrs({ "data-testid": "shared-session-header" })
                        .children(
                          h.div.class("flex items-center justify-between gap-3").children(
                            h.div.class("flex items-center gap-2").children(
                              RingGlyph(h, {
                                state: "semantic",
                                tone: "ok",
                                size: 10,
                                label: "Verified"
                              }),
                              InlinePair(h, {
                                primary: visibilityLabel,
                                muted: `${snap.turnCount} ${snap.turnCount === 1 ? "turn" : "turns"}`,
                                separator: "·",
                                testId: "shared-session-privacy-pair"
                              })
                            ),
                            CopyButton(h, {
                              key: "shared-session-copy-link",
                              props: {
                                copyValue: model.permalinkUrl,
                                size: "xs",
                                variant: "ghost",
                                color: "secondary",
                                uniform: true,
                                ariaLabel: "Copy link",
                                testId: "shared-session-copy-link"
                              }
                            })
                          ),
                          h.h1
                            .class("text-lg font-medium text-primary tracking-tight")
                            .attrs({ "data-testid": "shared-session-title" })
                            .children(snap.title),
                          snap.project.trim().length > 0 || snap.gitBranch
                            ? h.div.class("flex items-center gap-3").children(
                                InlinePair(h, {
                                  primary: "Workspace",
                                  muted: clampInlineWords(
                                    [snap.project, snap.gitBranch].filter(Boolean).join(" "),
                                    4
                                  ),
                                  separator: "·",
                                  testId: "shared-session-workspace-pair"
                                })
                              )
                            : null,
                          Advanced(h, {
                            key: "shared-session-advanced",
                            open: model.detailsOpen,
                            onOpenChange: (open) =>
                              SharedSessionPageMsg.ChangedDetailsOpen({ open }),
                            testId: "shared-session-advanced",
                            children: h.div.class("flex flex-wrap items-center gap-4 pt-1").children(
                              InlinePair(h, {
                                primary: "Steps",
                                muted: String(snap.stepCount),
                                separator: "·"
                              }),
                              InlinePair(h, {
                                primary: "Tools",
                                muted: String(snap.toolCallCount),
                                separator: "·"
                              }),
                              snap.costUsdMicros > 0
                                ? InlinePair(h, {
                                    primary: "Spend",
                                    muted: formatUsdCredits(snap.costUsdMicros),
                                    separator: "·"
                                  })
                                : null
                            )
                          })
                        ),
                      h.section
                        .class("flex flex-col")
                        .attrs({
                          "aria-label": "Conversation",
                          "data-testid": "shared-session-steps"
                        })
                        .children(
                          ...snap.steps.map((step) =>
                            renderStepView(
                              h,
                              step,
                              model.expandedToolIds,
                              model.expandedReasoningSteps
                            )
                          )
                        )
                    )
          ),
        SiteFooter(h, "/s")
      )
  }
})
