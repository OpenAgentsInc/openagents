/**
 * Monochrome `@effect/ui` Workflows Run Viewer, Step Timeline, `Needs you`
 * Approval Cards, and Triggers/Webhooks Inspector.
 *
 * Structurally adapted from `WorkflowRunsView` / `WorkflowRunFeed` patterns into
 * OpenAgents' black-and-white semantic design system (zero React, zero JSX,
 * zero raw Tailwind palettes, zero third-party branding).
 */
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  formatWorkflowDuration,
  isTerminalWorkflowRunStatus,
  ProjectWorkflowsSnapshot,
  workflowMonogram,
  type WorkflowAskChoice,
  type WorkflowDefinitionSummary,
  type WorkflowQuestionView,
  type WorkflowRunView,
  type WorkflowStepView,
  type WorkflowWebhookDeliveryView
} from "@openagentsinc/shared/workflows.ts"
import { Alert } from "./Alert.ts"
import { Badge } from "./Badge.ts"
import { Button } from "./Button.ts"
import { CodeBlock } from "./CodeBlock.ts"
import { EmptyMessage } from "./EmptyMessage.ts"
import { Icon } from "./Icon.ts"
import { Input } from "./Input.ts"
import { MarkdownView } from "./Markdown.ts"
import { SegmentedControl } from "./SegmentedControl.ts"

export const WorkflowFilterTab = Schema.Literals([
  "needs-you",
  "running",
  "all",
  "triggers"
])
export type WorkflowFilterTab = typeof WorkflowFilterTab.Type

export const WorkflowRunsPanelProps = Schema.Struct({
  snapshot: ProjectWorkflowsSnapshot,
  busyRunId: Schema.optional(Schema.NullOr(Schema.String)),
  busyQuestionKey: Schema.optional(Schema.NullOr(Schema.String)),
  nowMs: Schema.optional(Schema.Number)
})
export type WorkflowRunsPanelProps = typeof WorkflowRunsPanelProps.Type

export const WorkflowRunsPanelModel = Schema.Struct({
  filterTab: Schema.NullOr(WorkflowFilterTab),
  selectedWorkflowName: Schema.String,
  selectedQuestionKind: Schema.String,
  selectedRunId: Schema.NullOr(Schema.String),
  selectedStepName: Schema.NullOr(Schema.String),
  showSkipped: Schema.Boolean,
  reasonDrafts: Schema.Record(Schema.String, Schema.String),
  reasonInputOpen: Schema.Record(Schema.String, Schema.Boolean),
  reasonRequiredFor: Schema.Record(Schema.String, Schema.String)
})
export type WorkflowRunsPanelModel = typeof WorkflowRunsPanelModel.Type

export const WorkflowRunsPanelMessage = UiSchema.TaggedEnum({
  PickedFilterTab: { tab: WorkflowFilterTab },
  PickedWorkflowFilter: { workflowName: Schema.String },
  PickedQuestionKind: { kind: Schema.String },
  SelectedRun: { runId: Schema.NullOr(Schema.String) },
  SelectedStep: { stepName: Schema.NullOr(Schema.String) },
  ToggledShowSkipped: {},
  OpenedReasonInput: { questionKey: Schema.String },
  UpdatedReasonDraft: { questionKey: Schema.String, value: Schema.String },
  ClickedChoice: {
    runId: Schema.String,
    stepName: Schema.String,
    questionKey: Schema.String,
    choice: Schema.String,
    requireReason: Schema.Boolean
  },
  ClickedResumeRun: { runId: Schema.String },
  ClickedCancelRun: { runId: Schema.String },
  ClickedStartWorkflow: { workflowId: Schema.String },
  ClickedOpenThread: { threadId: Schema.String }
})
export type WorkflowRunsPanelMessage = typeof WorkflowRunsPanelMessage.Type

export const WorkflowRunsPanelEvents = UiSchema.TaggedEnum({
  AnsweredQuestion: {
    runId: Schema.String,
    stepName: Schema.String,
    choice: Schema.String,
    reason: Schema.optional(Schema.String)
  },
  RequestedResumeRun: { runId: Schema.String },
  RequestedCancelRun: { runId: Schema.String },
  RequestedStartRun: { workflowId: Schema.String },
  RequestedOpenThread: { threadId: Schema.String }
})
export type WorkflowRunsPanelEvents = typeof WorkflowRunsPanelEvents.Type

const questionDraftKey = (q: WorkflowQuestionView): string =>
  `${q.runId}:${q.stepName}`

const runNeedsUser = (run: WorkflowRunView): boolean =>
  run.openQuestions.length > 0 || run.status === "paused"

const runIsActive = (run: WorkflowRunView): boolean =>
  run.status === "running" ||
  run.status === "waiting" ||
  run.status === "queued"

const runStateLabel = (run: WorkflowRunView): string => {
  if (run.openQuestions.length > 0) return "Needs you"
  switch (run.status) {
    case "running":
      return "Working"
    case "waiting":
      return "Waiting"
    case "queued":
      return "Queued"
    case "paused":
      return "Paused"
    case "completed":
      return "Finished"
    case "stopped":
      return "Stopped"
    case "skipped":
      return "Skipped"
    case "cancelled":
      return "Cancelled"
  }
}

const runStateBadgeColor = (
  run: WorkflowRunView
): "info" | "secondary" | "danger" => {
  if (run.openQuestions.length > 0) return "info"
  if (run.status === "paused") return "danger"
  return "secondary"
}

const runCurrentSummary = (run: WorkflowRunView): string => {
  if (run.openQuestions.length > 0) {
    return `Asks: ${run.openQuestions[0]!.title}`
  }
  const activeStep = [...run.steps].reverse().find((s) => s.status === "running")
  if (activeStep) {
    if (activeStep.kind === "agent" && activeStep.model) {
      return `${activeStep.name} · ${activeStep.model}`
    }
    if (activeStep.kind === "queue" && activeStep.poolName) {
      return `queued · ${activeStep.poolName}`
    }
    return `${activeStep.name} · ${activeStep.kind}`
  }
  if (run.status === "paused" && run.detail) {
    return run.detail
  }
  const doneCount = run.steps.filter((s) => s.status === "completed").length
  return `${doneCount} step${doneCount === 1 ? "" : "s"} completed`
}

const providerDisplayLabel = (provider: string | undefined): string => {
  switch (provider) {
    case "google":
      return "Gemini"
    case "openai":
      return "OpenAI / Codex"
    case "anthropic":
      return "Claude"
    case "openagents":
      return "OpenAgents"
    default:
      return "Agent"
  }
}

const formatRelativeAge = (tsMs: number, nowMs: number): string => {
  const delta = Math.max(0, nowMs - tsMs)
  if (delta < 60_000) return "just now"
  const mins = Math.floor(delta / 60_000)
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

const prettyJson = (raw: string | null): string => {
  if (!raw) return ""
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return raw
  }
}

const toFilterTab = (raw: string): WorkflowFilterTab =>
  raw === "needs-you" || raw === "running" || raw === "all" || raw === "triggers"
    ? raw
    : "all"

export const WorkflowRunsPanel = Html.component({
  name: "WorkflowRunsPanel",
  props: WorkflowRunsPanelProps,
  model: WorkflowRunsPanelModel,
  message: WorkflowRunsPanelMessage,
  events: WorkflowRunsPanelEvents,
  restore: false
}).make({
  init: () => ({
    filterTab: null,
    selectedWorkflowName: "",
    selectedQuestionKind: "*",
    selectedRunId: null,
    selectedStepName: null,
    showSkipped: false,
    reasonDrafts: {},
    reasonInputOpen: {},
    reasonRequiredFor: {}
  }),
  update: {
    PickedFilterTab: ($, { tab }) =>
      $.evolve({ filterTab: tab, selectedStepName: null }),
    PickedWorkflowFilter: ($, { workflowName }) =>
      $.evolve({ selectedWorkflowName: workflowName }),
    PickedQuestionKind: ($, { kind }) =>
      $.evolve({ selectedQuestionKind: kind, filterTab: "needs-you" as const }),
    SelectedRun: ($, { runId }) =>
      $.evolve({ selectedRunId: runId, selectedStepName: null }),
    SelectedStep: ($, { stepName }) =>
      $.evolve({ selectedStepName: stepName }),
    ToggledShowSkipped: ($) =>
      $.evolve({ showSkipped: !$.model.showSkipped }),
    OpenedReasonInput: ($, { questionKey }) =>
      $.evolve({
        reasonInputOpen: (prev) => ({ ...prev, [questionKey]: true })
      }),
    UpdatedReasonDraft: ($, { questionKey, value }) =>
      $.evolve({
        reasonDrafts: (prev) => ({ ...prev, [questionKey]: value }),
        reasonRequiredFor: (prev) => {
          if (!(questionKey in prev)) return prev
          const next = { ...prev }
          delete next[questionKey]
          return next
        }
      }),
    ClickedChoice: ($, { runId, stepName, questionKey, choice, requireReason }) => {
      const draft = ($.model.reasonDrafts[questionKey] ?? "").trim()
      if (requireReason && draft.length === 0) {
        return $.evolve({
          reasonInputOpen: (prev) => ({ ...prev, [questionKey]: true }),
          reasonRequiredFor: (prev) => ({ ...prev, [questionKey]: choice })
        })
      }
      return $.evolve({
        reasonRequiredFor: (prev) => {
          const next = { ...prev }
          delete next[questionKey]
          return next
        }
      }).emit(
        WorkflowRunsPanelEvents.AnsweredQuestion({
          runId,
          stepName,
          choice,
          ...(draft.length > 0 ? { reason: draft } : {})
        })
      )
    },
    ClickedResumeRun: ($, { runId }) =>
      $.emit(WorkflowRunsPanelEvents.RequestedResumeRun({ runId })),
    ClickedCancelRun: ($, { runId }) =>
      $.emit(WorkflowRunsPanelEvents.RequestedCancelRun({ runId })),
    ClickedStartWorkflow: ($, { workflowId }) =>
      $.emit(WorkflowRunsPanelEvents.RequestedStartRun({ workflowId })),
    ClickedOpenThread: ($, { threadId }) =>
      $.emit(WorkflowRunsPanelEvents.RequestedOpenThread({ threadId }))
  },
  view: (h, model) => {
    const { snapshot, busyRunId, busyQuestionKey } = h.props
    const nowMs = h.props.nowMs ?? Date.now()
    const allRuns = snapshot.runs
    const needsYouRuns = allRuns.filter(runNeedsUser)
    const activeRuns = allRuns.filter(runIsActive)

    const defaultTab: WorkflowFilterTab =
      needsYouRuns.length > 0
        ? "needs-you"
        : activeRuns.length > 0
          ? "running"
          : allRuns.length > 0
            ? "all"
            : snapshot.workflows.length > 0
              ? "triggers"
              : "all"
    const activeTab = model.filterTab ?? defaultTab

    const skippedCount = allRuns.filter((r) => r.status === "skipped").length
    const baseRuns =
      activeTab === "needs-you"
        ? needsYouRuns
        : activeTab === "running"
          ? activeRuns
          : allRuns.filter((r) => model.showSkipped || r.status !== "skipped")

    const workflowFilteredRuns =
      model.selectedWorkflowName.length > 0
        ? baseRuns.filter((r) => r.workflowName === model.selectedWorkflowName)
        : baseRuns

    // Collect distinct question kinds for "Needs you" filter pills
    const kindCounts = new Map<string, { readonly label: string; count: number }>()
    for (const run of needsYouRuns) {
      for (const q of run.openQuestions) {
        const key = q.kind ?? ""
        const label = q.kindLabel ?? (key.length > 0 ? key : "Other")
        const existing = kindCounts.get(key)
        if (existing) existing.count += 1
        else kindCounts.set(key, { label, count: 1 })
      }
    }

    const visibleRuns =
      activeTab === "needs-you" && model.selectedQuestionKind !== "*"
        ? workflowFilteredRuns.filter((r) =>
            r.openQuestions.some((q) => (q.kind ?? "") === model.selectedQuestionKind)
          )
        : workflowFilteredRuns

    const selectedRun: WorkflowRunView | null =
      model.selectedRunId !== null
        ? (allRuns.find((r) => r.runId === model.selectedRunId) ?? visibleRuns[0] ?? null)
        : (visibleRuns[0] ?? null)

    const selectedStep: WorkflowStepView | null =
      selectedRun === null
        ? null
        : model.selectedStepName !== null
          ? (selectedRun.steps.find((s) => s.name === model.selectedStepName) ?? null)
          : ([...selectedRun.steps].reverse().find((s) => s.status === "failed" || s.status === "running") ??
              selectedRun.steps[selectedRun.steps.length - 1] ??
              null)

    const renderQuestionCard = (q: WorkflowQuestionView) => {
      const qKey = questionDraftKey(q)
      const draft = model.reasonDrafts[qKey] ?? ""
      const showReason = Boolean(model.reasonInputOpen[qKey]) || draft.length > 0
      const requiredFor = model.reasonRequiredFor[qKey]
      const busy = busyQuestionKey === qKey || busyRunId === q.runId

      return h.div
        .key(`q-${qKey}`)
        .attrs({ "data-testid": `workflow-question-card-${q.runId}-${q.stepName}` })
        .class("flex flex-col gap-2.5 rounded-xl border border-strong bg-surface p-3")
        .children(
          h.div.class("flex items-center justify-between gap-2").children(
            h.div.class("flex items-center gap-1.5").children(
              Badge(h, {
                color: "info",
                variant: "solid",
                size: "sm",
                children: "Needs you"
              }),
              q.kindLabel
                ? Badge(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "sm",
                    children: q.kindLabel
                  })
                : null
            ),
            h.span.class("text-[11px] text-tertiary").children(
              `asked ${formatRelativeAge(q.askedAtMs, nowMs)}`
            )
          ),
          h.h4
            .attrs({ "data-testid": `workflow-question-title-${q.stepName}` })
            .class("text-xs font-semibold text-primary")
            .children(q.title),
          q.body
            ? h.div.class("text-xs text-secondary").children(
                MarkdownView(h, { content: q.body })
              )
            : null,
          q.links.length > 0
            ? h.div.class("flex flex-wrap gap-1.5").children(
                ...q.links.map((link) =>
                  h.a
                    .key(`${link.label}:${link.url}`)
                    .attrs({
                      href: link.url,
                      target: "_blank",
                      rel: "noreferrer"
                    })
                    .class(
                      "inline-flex items-center gap-1 rounded-md border border-default bg-surface-secondary px-2 py-1 text-[11px] text-primary hover:bg-surface-tertiary"
                    )
                    .children(
                      h.span(link.label),
                      Icon(h, { name: "external-link", size: 11 })
                    )
                )
              )
            : null,
          h.div.class("flex flex-wrap items-start gap-1.5").children(
            ...q.choices.map((choice: WorkflowAskChoice, idx: number) =>
              h.div.key(choice.value).class("flex flex-col items-start gap-0.5").children(
                Button(h, {
                  color: idx === 0 ? "primary" : "secondary",
                  variant: idx === 0 ? "solid" : "outline",
                  size: "xs",
                  disabled: busy,
                  loading: busy,
                  attrs: {
                    "data-testid": `workflow-choice-btn-${q.stepName}-${choice.value}`
                  },
                  onClick: WorkflowRunsPanelMessage.ClickedChoice({
                    runId: q.runId,
                    stepName: q.stepName,
                    questionKey: qKey,
                    choice: choice.value,
                    requireReason: Boolean(choice.requireReason)
                  }),
                  children: choice.value
                }),
                choice.description
                  ? h.span.class("max-w-48 text-[11px] text-tertiary").children(
                      choice.description
                    )
                  : null
              )
            )
          ),
          h.div.class("flex flex-wrap items-center gap-3 text-[11px] text-secondary").children(
            !showReason
              ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "3xs",
                  attrs: { "data-testid": `workflow-add-reason-btn-${q.stepName}` },
                  onClick: WorkflowRunsPanelMessage.OpenedReasonInput({
                    questionKey: qKey
                  }),
                  children: "Add a reason"
                })
              : null,
            q.threadId
              ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "3xs",
                  onClick: WorkflowRunsPanelMessage.ClickedOpenThread({
                    threadId: q.threadId
                  }),
                  children: [h.span("Open thread"), Icon(h, { name: "arrow-up-right", size: 11 })]
                })
              : null
          ),
          showReason
            ? h.div.class("flex flex-col gap-1").children(
                Input(h, {
                  value: draft,
                  size: "sm",
                  disabled: busy,
                  ariaLabel: `Reason for ${q.title}`,
                  placeholder: "Why? Included with whichever choice you pick.",
                  testId: `workflow-reason-input-${q.stepName}`,
                  onInput: (value) =>
                    WorkflowRunsPanelMessage.UpdatedReasonDraft({
                      questionKey: qKey,
                      value
                    })
                }),
                requiredFor !== undefined
                  ? h.p
                      .attrs({ "data-testid": `workflow-reason-required-${q.stepName}` })
                      .class("text-[11px] text-secondary")
                      .children(`"${requiredFor}" requires a reason before submitting.`)
                  : null
              )
            : null
        )
    }

    const renderStepStatusNode = (step: WorkflowStepView, hasOpenQuestion: boolean) => {
      const iconName =
        step.status === "completed"
          ? ("check" as const)
          : step.status === "failed"
            ? ("alert-circle" as const)
            : step.status === "cancelled"
              ? ("minus" as const)
              : hasOpenQuestion || step.kind === "ask"
                ? ("info" as const)
                : step.kind === "sleep" || step.kind === "queue" || step.kind === "wait"
                  ? ("clock" as const)
                  : ("circle" as const)

      const ringClass =
        hasOpenQuestion || step.status === "failed"
          ? "border-strong bg-surface text-primary"
          : step.status === "running"
            ? "border-strong bg-surface-tertiary text-primary"
            : "border-default bg-surface text-secondary"

      return h.span
        .attrs({ "aria-hidden": "true" })
        .class(
          `relative z-10 flex size-5 shrink-0 items-center justify-center rounded-full border ${ringClass}`
        )
        .children(Icon(h, { name: iconName, size: 11 }))
    }

    const renderStepDetailCard = (run: WorkflowRunView, step: WorkflowStepView) => {
      const durationMs = (step.endedAtMs ?? nowMs) - step.startedAtMs
      return h.div
        .attrs({ "data-testid": `workflow-step-detail-${step.name}` })
        .class("flex flex-col gap-2 rounded-xl border border-default bg-surface p-3")
        .children(
          h.div.class("flex flex-wrap items-center justify-between gap-2").children(
            h.div.class("flex min-w-0 items-center gap-1.5").children(
              Icon(h, {
                name:
                  step.kind === "agent"
                    ? "bot"
                    : step.kind === "ask"
                      ? "inbox"
                      : step.kind === "sleep" || step.kind === "queue" || step.kind === "wait"
                        ? "clock"
                        : "code",
                size: 13
              }),
              h.span.class("truncate text-xs font-semibold text-primary").children(step.name),
              Badge(h, {
                color: "secondary",
                variant: "soft",
                size: "sm",
                children: step.kind
              })
            ),
            h.div.class("flex items-center gap-1.5").children(
              h.span.class("text-[11px] text-tertiary tabular-nums").children(
                formatWorkflowDuration(durationMs)
              ),
              step.threadId
                ? Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "2xs",
                    attrs: { "data-testid": `workflow-open-thread-btn-${step.name}` },
                    onClick: WorkflowRunsPanelMessage.ClickedOpenThread({
                      threadId: step.threadId
                    }),
                    children: [
                      h.span(step.status === "running" ? "Watch live" : "Transcript"),
                      Icon(h, { name: "arrow-up-right", size: 11 })
                    ]
                  })
                : null
            )
          ),
          step.kind === "agent"
            ? h.div.class("flex flex-wrap items-center gap-1.5").children(
                Badge(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  children: providerDisplayLabel(step.provider)
                }),
                step.model
                  ? Badge(h, {
                      color: "secondary",
                      variant: "soft",
                      size: "sm",
                      className: "font-mono",
                      children: step.model
                    })
                  : null,
                step.executionTarget
                  ? Badge(h, {
                      color: "secondary",
                      variant: "soft",
                      size: "sm",
                      children: step.executionTarget === "desktop" ? "Desktop" : "Cloud"
                    })
                  : null,
                step.effort
                  ? Badge(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "sm",
                      children: `effort: ${step.effort}`
                    })
                  : null,
                step.worktreeBranch
                  ? Badge(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "sm",
                      className: "font-mono",
                      children: step.worktreeBranch
                    })
                  : null
              )
            : null,
          step.detail
            ? h.p.class("text-xs text-secondary break-words whitespace-pre-wrap").children(
                step.detail
              )
            : null,
          step.said
            ? h.div.class("border-t border-subtle pt-2 text-xs text-primary").children(
                MarkdownView(h, { content: step.said })
              )
            : null,
          step.resultJson && step.resultJson !== "null"
            ? h.div.class("border-t border-subtle pt-2").children(
                CodeBlock(h, {
                  code: prettyJson(step.resultJson),
                  language: "json"
                })
              )
            : null,
          run.status === "paused" && step.status === "failed"
            ? h.p.class("text-[11px] text-tertiary").children(
                "Only this failed step runs again on resume; completed steps before it stay memoized."
              )
            : null
        )
    }

    const renderTriggersAndWebhooks = () => {
      return h.div
        .attrs({ "data-testid": "workflow-triggers-inspector" })
        .class("flex flex-col gap-3")
        .children(
          snapshot.workflows.length === 0
            ? EmptyMessage(h, {
                icon: "layers",
                title: "No workflows registered",
                description:
                  "Register a multi-provider workflow with cron, HMAC webhook, or GitHub PR/issue triggers to automate pipelines."
              })
            : h.div.class("flex flex-col gap-2").children(
                ...snapshot.workflows.map((wf: WorkflowDefinitionSummary) =>
                  h.div
                    .key(wf.workflowId)
                    .attrs({ "data-testid": `workflow-def-card-${wf.workflowId}` })
                    .class("flex flex-col gap-2 rounded-xl border border-subtle bg-surface p-3")
                    .children(
                      h.div.class("flex items-start justify-between gap-2").children(
                        h.div.class("flex min-w-0 items-center gap-2").children(
                          h.span
                            .class(
                              "grid size-5 shrink-0 place-items-center rounded border border-default bg-surface-tertiary text-[10px] font-semibold text-primary"
                            )
                            .children(workflowMonogram(wf.name)),
                          h.div.class("flex min-w-0 flex-col").children(
                            h.span.class("truncate text-xs font-semibold text-primary").children(
                              `${wf.name} · v${wf.version}`
                            ),
                            wf.description
                              ? h.span.class("truncate text-[11px] text-secondary").children(
                                  wf.description
                                )
                              : null
                          )
                        ),
                        Button(h, {
                          color: "primary",
                          variant: "soft",
                          size: "2xs",
                          attrs: { "data-testid": `workflow-start-btn-${wf.workflowId}` },
                          onClick: WorkflowRunsPanelMessage.ClickedStartWorkflow({
                            workflowId: wf.workflowId
                          }),
                          children: "Run"
                        })
                      ),
                      h.div.class("flex flex-wrap items-center gap-1.5").children(
                        Badge(h, {
                          color: "secondary",
                          variant: "soft",
                          size: "sm",
                          children: wf.enabled ? "Enabled" : "Disabled"
                        }),
                        wf.concurrency !== null
                          ? Badge(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "sm",
                              children: `concurrency: ${wf.concurrency}`
                            })
                          : null,
                        ...wf.triggers.map((trig) =>
                          h.span.key(trig.id).children(
                            Badge(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "sm",
                              className: "font-mono",
                              children:
                                trig.kind === "webhook"
                                  ? `HMAC webhook: ${trig.webhookName ?? trig.id}`
                                  : trig.kind === "cron"
                                    ? `cron: ${trig.cronExpression ?? trig.label}`
                                    : `${trig.kind}: ${trig.label}`
                            })
                          )
                        )
                      ),
                      ...wf.triggers
                        .filter((t) => t.kind === "webhook")
                        .map((trig) =>
                          h.div
                            .key(`hook-${trig.id}`)
                            .class("rounded-lg border border-subtle bg-surface-secondary px-2.5 py-1.5 text-[11px]")
                            .children(
                              h.div.class("font-mono text-primary break-all").children(
                                trig.webhookPath ??
                                  `/api/workflows/hooks/${wf.projectId}/${wf.workflowId}/${trig.webhookName ?? trig.id}`
                              ),
                              h.div.class("mt-0.5 text-tertiary").children(
                                `HMAC-SHA256 (${trig.signature?.header ?? "x-hub-signature-256"}, ${trig.signature?.prefix ?? "sha256="}) · <webhook-data-…> sandboxed`
                              )
                            )
                        )
                    )
                )
              ),
          h.div.class("flex flex-col gap-2 border-t border-subtle pt-3").children(
            h.div.class("flex items-center justify-between").children(
              h.span.class("text-xs font-medium text-primary").children("Recent Webhook Deliveries"),
              h.span.class("text-[11px] text-tertiary").children(
                `${snapshot.deliveries.length} recorded`
              )
            ),
            snapshot.deliveries.length === 0
              ? h.p.class("text-xs text-tertiary").children(
                  "No webhook deliveries received yet."
                )
              : h.div.class("flex flex-col gap-1.5").children(
                  ...snapshot.deliveries.slice(0, 10).map((del: WorkflowWebhookDeliveryView) =>
                    h.div
                      .key(del.deliveryId)
                      .attrs({ "data-testid": `workflow-delivery-${del.deliveryId}` })
                      .class("flex flex-col gap-1 rounded-lg border border-subtle bg-surface p-2.5")
                      .children(
                        h.div.class("flex items-center justify-between gap-2").children(
                          h.span.class("truncate font-mono text-[11px] text-primary").children(
                            `${del.workflowName} / ${del.triggerName}`
                          ),
                          Badge(h, {
                            color: del.status === "accepted" ? "info" : "secondary",
                            variant: del.status === "accepted" ? "soft" : "outline",
                            size: "sm",
                            children: del.status
                          })
                        ),
                        h.div.class("flex items-center justify-between gap-2 text-[11px] text-tertiary").children(
                          h.span.class("truncate font-mono").children(del.deliveryId),
                          h.span(formatRelativeAge(del.receivedAtMs, nowMs))
                        ),
                        del.error
                          ? h.p.class("text-[11px] text-secondary").children(del.error)
                          : null,
                        del.renderedPreview
                          ? h.pre
                              .class(
                                "max-h-20 overflow-auto rounded bg-surface-secondary p-1.5 font-mono text-[10px] text-secondary whitespace-pre-wrap break-all"
                              )
                              .children(del.renderedPreview)
                          : null
                      )
                  )
                )
          )
        )
    }

    const renderSelectedRunFeed = (run: WorkflowRunView) => {
      const ended = isTerminalWorkflowRunStatus(run.status)
      const elapsedMs = (run.endedAtMs ?? nowMs) - run.startedAtMs
      const isBusy = busyRunId === run.runId

      return h.article
        .attrs({
          "data-testid": `workflow-run-feed-${run.runId}`,
          "aria-label": run.title
        })
        .class("flex flex-col gap-3 rounded-xl border border-default bg-surface p-3")
        .children(
          // Header
          h.header.class("flex flex-col gap-1 border-b border-subtle pb-2.5").children(
            h.div.class("flex items-start justify-between gap-2").children(
              h.div.class("flex min-w-0 flex-col gap-0.5").children(
                h.h3.class("truncate text-xs font-semibold text-primary").children(run.title),
                h.div.class("flex flex-wrap items-center gap-1.5 text-[11px] text-secondary").children(
                  h.span
                    .class(
                      "grid size-4 shrink-0 place-items-center rounded border border-default bg-surface-tertiary text-[9px] font-semibold text-primary"
                    )
                    .children(workflowMonogram(run.workflowName)),
                  h.span(run.workflowName),
                  h.span("·"),
                  h.span(`v${run.workflowVersion}`),
                  h.span("·"),
                  h.span(formatWorkflowDuration(elapsedMs))
                )
              ),
              h.div.class("flex shrink-0 items-center gap-1.5").children(
                Badge(h, {
                  color: runStateBadgeColor(run),
                  variant: run.openQuestions.length > 0 ? "solid" : "soft",
                  size: "sm",
                  children: runStateLabel(run)
                }),
                !ended
                  ? Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "2xs",
                      disabled: isBusy,
                      attrs: { "data-testid": `workflow-cancel-btn-${run.runId}` },
                      onClick: WorkflowRunsPanelMessage.ClickedCancelRun({
                        runId: run.runId
                      }),
                      children: [Icon(h, { name: "stop", size: 10 }), h.span("Stop")]
                    })
                  : null
              )
            ),
            run.tags.length > 0
              ? h.div.class("flex flex-wrap gap-1 pt-1").children(
                  ...run.tags.map((tag) =>
                    h.span.key(tag).children(
                      Badge(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "sm",
                        children: tag
                      })
                    )
                  )
                )
              : null
          ),

          // Pause recovery card
          run.status === "paused"
            ? h.div
                .attrs({ "data-testid": `workflow-pause-card-${run.runId}` })
                .class("flex flex-col gap-2 rounded-xl border border-strong bg-surface-secondary p-3")
                .children(
                  h.div.class("flex items-center justify-between gap-2").children(
                    h.div.class("flex items-center gap-1.5").children(
                      Icon(h, { name: "alert-circle", size: 13 }),
                      h.span.class("text-xs font-semibold text-primary").children(
                        `Paused (${run.pauses} pause${run.pauses === 1 ? "" : "s"})`
                      )
                    ),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "2xs",
                      disabled: isBusy,
                      loading: isBusy,
                      attrs: { "data-testid": `workflow-resume-btn-${run.runId}` },
                      onClick: WorkflowRunsPanelMessage.ClickedResumeRun({
                        runId: run.runId
                      }),
                      children: "Resume"
                    })
                  ),
                  run.detail
                    ? h.p.class("text-xs text-secondary break-words").children(run.detail)
                    : null,
                  h.p.class("text-[11px] text-tertiary").children(
                    "Only the failed step runs again; completed steps before it are kept."
                  )
                )
            : null,

          // Vertical Step Timeline Rail
          h.div
            .attrs({ "data-testid": `workflow-timeline-${run.runId}` })
            .class("flex flex-col gap-1")
            .children(
              run.steps.length === 0
                ? h.p.class("text-xs text-tertiary").children("Starting workflow…")
                : h.ol.class("flex flex-col").children(
                    ...run.steps.map((s, idx) => {
                      const openQ = run.openQuestions.find((q) => q.stepName === s.name) ?? null
                      const isSelected = selectedStep?.name === s.name
                      const stepDur = (s.endedAtMs ?? nowMs) - s.startedAtMs
                      const isFirst = idx === 0
                      const isLast = idx === run.steps.length - 1
                      return h.li
                        .key(s.name)
                        .class("relative flex flex-col")
                        .children(
                          // Rail connector line
                          !(isFirst && isLast)
                            ? h.span
                                .attrs({ "aria-hidden": "true" })
                                .class(
                                  `pointer-events-none absolute start-[9px] w-0.5 bg-surface-tertiary ${
                                    isFirst ? "top-3.5" : "top-0"
                                  } ${isLast ? "h-3.5" : "bottom-0"}`
                                )
                            : null,
                          Button(h, {
                            color: "secondary",
                            variant: isSelected ? "soft" : "ghost",
                            size: "xs",
                            block: true,
                            className: "justify-start gap-2 px-1 py-1.5 text-left",
                            attrs: {
                              "data-testid": `workflow-step-row-${s.name}`,
                              "aria-current": isSelected ? "true" : undefined
                            },
                            onClick: WorkflowRunsPanelMessage.SelectedStep({
                              stepName: s.name
                            }),
                            children: [
                              renderStepStatusNode(s, openQ !== null),
                              h.span.class("flex min-w-0 flex-1 items-baseline gap-1.5").children(
                                h.span.class("truncate text-xs font-medium text-primary").children(
                                  s.name
                                ),
                                s.kind === "agent" && s.model
                                  ? h.span.class("truncate font-mono text-[10px] text-tertiary").children(
                                      `${providerDisplayLabel(s.provider)} · ${s.model}`
                                    )
                                  : s.kind === "queue" && s.poolName
                                    ? h.span.class("truncate text-[10px] text-tertiary").children(
                                        `pool:${s.poolName}`
                                      )
                                    : null
                              ),
                              h.span.class("shrink-0 text-[10px] text-secondary").children(
                                openQ !== null
                                  ? "Asks you"
                                  : s.status === "running"
                                    ? s.kind === "sleep"
                                      ? "sleeping"
                                      : s.kind === "queue"
                                        ? "queued"
                                        : "working"
                                    : s.status === "failed"
                                      ? "failed"
                                      : formatWorkflowDuration(stepDur)
                              )
                            ]
                          }),
                          openQ !== null
                            ? h.div.class("ms-7 mb-2 mt-1").children(renderQuestionCard(openQ))
                            : null
                        )
                    })
                  )
            ),

          // Any open questions whose step isn't rendered in steps yet
          ...run.openQuestions
            .filter((q) => !run.steps.some((s) => s.name === q.stepName))
            .map((q) => renderQuestionCard(q)),

          // Selected step detail card
          selectedStep !== null ? renderStepDetailCard(run, selectedStep) : null,

          // Final run result output when completed
          ended && run.resultJson && run.resultJson !== "null"
            ? h.div.class("flex flex-col gap-1 border-t border-subtle pt-2.5").children(
                h.span.class("text-[11px] font-medium text-secondary").children(
                  "Run Output"
                ),
                CodeBlock(h, {
                  code: prettyJson(run.resultJson),
                  language: "json"
                })
              )
            : null
        )
    }

    return h.section
      .attrs({ "data-testid": "workflow-runs-panel", "aria-label": "Durable workflows" })
      .class("flex min-w-0 w-full flex-col gap-3")
      .children(
        snapshot.error
          ? Alert(h, { color: "danger", description: snapshot.error })
          : null,

        // Filter bar: Needs you | Running | All | Triggers
        h.div.class("flex flex-col gap-2").children(
          SegmentedControl(h, {
            key: "workflow-filter-tabs",
            value: activeTab,
            size: "sm",
            block: true,
            ariaLabel: "Workflow views",
            options: [
              {
                value: "needs-you",
                label: needsYouRuns.length > 0 ? `Needs you (${needsYouRuns.length})` : "Needs you"
              },
              {
                value: "running",
                label: activeRuns.length > 0 ? `Running (${activeRuns.length})` : "Running"
              },
              { value: "all", label: "All" },
              { value: "triggers", label: "Triggers" }
            ],
            onChange: (value) =>
              WorkflowRunsPanelMessage.PickedFilterTab({ tab: toFilterTab(value) })
          }),

          // Question kind filter pills when on Needs you
          activeTab === "needs-you" && kindCounts.size > 1
            ? h.div.class("flex flex-wrap gap-1").children(
                Button(h, {
                  color: model.selectedQuestionKind === "*" ? "primary" : "secondary",
                  variant: model.selectedQuestionKind === "*" ? "solid" : "outline",
                  size: "3xs",
                  pill: true,
                  onClick: WorkflowRunsPanelMessage.PickedQuestionKind({ kind: "*" }),
                  children: "All kinds"
                }),
                ...[...kindCounts.entries()].map(([kindKey, info]) =>
                  Button(h, {
                    key: `kind-${kindKey}`,
                    color: model.selectedQuestionKind === kindKey ? "primary" : "secondary",
                    variant: model.selectedQuestionKind === kindKey ? "solid" : "outline",
                    size: "3xs",
                    pill: true,
                    onClick: WorkflowRunsPanelMessage.PickedQuestionKind({ kind: kindKey }),
                    children: `${info.label} (${info.count})`
                  })
                )
              )
            : null,

          // Workflow filter chips when >1 workflows exist
          activeTab !== "triggers" && snapshot.workflows.length > 1
            ? h.div.class("flex flex-wrap gap-1").children(
                Button(h, {
                  color: model.selectedWorkflowName === "" ? "primary" : "secondary",
                  variant: model.selectedWorkflowName === "" ? "soft" : "ghost",
                  size: "3xs",
                  onClick: WorkflowRunsPanelMessage.PickedWorkflowFilter({ workflowName: "" }),
                  children: "All workflows"
                }),
                ...snapshot.workflows.map((wf) =>
                  Button(h, {
                    key: wf.workflowId,
                    color: model.selectedWorkflowName === wf.name ? "primary" : "secondary",
                    variant: model.selectedWorkflowName === wf.name ? "soft" : "ghost",
                    size: "3xs",
                    onClick: WorkflowRunsPanelMessage.PickedWorkflowFilter({
                      workflowName: wf.name
                    }),
                    children: wf.name
                  })
                )
              )
            : null
        ),

        // Main Body
        activeTab === "triggers"
          ? renderTriggersAndWebhooks()
          : visibleRuns.length === 0
            ? EmptyMessage(h, {
                icon: "layers",
                title:
                  activeTab === "needs-you"
                    ? "Nothing waits on you"
                    : activeTab === "running"
                      ? "No active workflow runs"
                      : "No workflow runs yet",
                description:
                  activeTab === "needs-you"
                    ? "Human ask() approval gates and paused workflow steps will appear here."
                    : "Multi-provider durable workflows chain Gemini, Codex, Claude, human approvals, and webhooks across restarts."
              })
            : h.div.class("flex flex-col gap-3").children(
                // Run list
                h.div
                  .attrs({ "data-testid": "workflow-runs-list" })
                  .class("flex flex-col gap-1")
                  .children(
                    ...visibleRuns.map((run) => {
                      const isCurrent = selectedRun?.runId === run.runId
                      return Button(h, {
                        key: run.runId,
                        color: "secondary",
                        variant: isCurrent ? "soft" : "ghost",
                        size: "sm",
                        block: true,
                        className:
                          "h-auto flex-col items-stretch gap-1 rounded-xl border border-subtle px-2.5 py-2 text-left",
                        attrs: {
                          "data-testid": `workflow-run-item-${run.runId}`,
                          "aria-current": isCurrent ? "true" : undefined
                        },
                        onClick: WorkflowRunsPanelMessage.SelectedRun({ runId: run.runId }),
                        children: [
                          h.div.class("flex w-full items-center justify-between gap-2").children(
                            h.div.class("flex min-w-0 items-center gap-1.5").children(
                              h.span
                                .class(
                                  "grid size-4 shrink-0 place-items-center rounded border border-default bg-surface-tertiary text-[9px] font-semibold text-primary"
                                )
                                .children(workflowMonogram(run.workflowName)),
                              h.span.class("truncate text-[11px] text-secondary").children(
                                run.workflowName
                              )
                            ),
                            Badge(h, {
                              color: runStateBadgeColor(run),
                              variant: run.openQuestions.length > 0 ? "solid" : "soft",
                              size: "sm",
                              children: runStateLabel(run)
                            })
                          ),
                          h.span.class("truncate text-xs font-medium text-primary").children(
                            run.title
                          ),
                          h.div.class("flex w-full items-center justify-between gap-2 text-[11px] text-tertiary").children(
                            h.span.class("truncate").children(runCurrentSummary(run)),
                            h.span.class("shrink-0").children(
                              formatRelativeAge(run.updatedAtMs, nowMs)
                            )
                          )
                        ]
                      })
                    }),
                    activeTab === "all" && skippedCount > 0
                      ? h.div.class("flex justify-center pt-1").children(
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "2xs",
                            onClick: WorkflowRunsPanelMessage.ToggledShowSkipped(),
                            children: model.showSkipped
                              ? "Hide skipped"
                              : `Show ${skippedCount} skipped`
                          })
                        )
                      : null
                  ),

                // Selected run feed & step timeline
                selectedRun !== null ? renderSelectedRunFeed(selectedRun) : null
              )
      )
  }
})
