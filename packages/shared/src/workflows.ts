/**
 * Shared Effect Schemas for Multi-Provider & Multi-Runtime Durable Workflows (`effect/workflow`)
 * across server, Confect/Convex persistence, HTTP routes, and monochrome `@effect/ui`.
 */
import { Schema } from "effect"
import { AgentRuntimeKind } from "./agent-runtimes.ts"

export const WorkflowRunStatus = Schema.Literals([
  "running",
  "waiting",
  "queued",
  "paused",
  "completed",
  "stopped",
  "skipped",
  "cancelled"
])
export type WorkflowRunStatus = typeof WorkflowRunStatus.Type

export const WorkflowStepKind = Schema.Literals([
  "step",
  "agent",
  "ask",
  "wait",
  "sleep",
  "queue",
  "run"
])
export type WorkflowStepKind = typeof WorkflowStepKind.Type

export const WorkflowStepStatus = Schema.Literals([
  "running",
  "completed",
  "failed",
  "cancelled"
])
export type WorkflowStepStatus = typeof WorkflowStepStatus.Type

export const WorkflowProviderKind = Schema.Literals([
  "google",
  "openai",
  "anthropic",
  "openagents"
])
export type WorkflowProviderKind = typeof WorkflowProviderKind.Type

export const WorkflowExecutionTarget = Schema.Literals(["cloud", "desktop"])
export type WorkflowExecutionTarget = typeof WorkflowExecutionTarget.Type

export const WorkflowEffortLevel = Schema.Literals(["low", "medium", "high", "max"])
export type WorkflowEffortLevel = typeof WorkflowEffortLevel.Type

export const WorkflowWorktreeSpec = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("root")
  }),
  Schema.Struct({
    type: Schema.Literal("worktree"),
    baseRef: Schema.optional(Schema.String),
    branchName: Schema.optional(Schema.String)
  })
])
export type WorkflowWorktreeSpec = typeof WorkflowWorktreeSpec.Type

export const WorkflowTriggerKind = Schema.Literals([
  "cron",
  "every",
  "daily",
  "webhook",
  "github_pr",
  "github_issue"
])
export type WorkflowTriggerKind = typeof WorkflowTriggerKind.Type

export const WorkflowWebhookSignatureConfig = Schema.Struct({
  header: Schema.String,
  prefix: Schema.optional(Schema.String),
  encoding: Schema.optional(Schema.Literals(["hex", "base64"])),
  required: Schema.optional(Schema.Boolean)
})
export type WorkflowWebhookSignatureConfig = typeof WorkflowWebhookSignatureConfig.Type

export const WorkflowTriggerConfig = Schema.Struct({
  id: Schema.String,
  kind: WorkflowTriggerKind,
  label: Schema.String,
  cronExpression: Schema.optional(Schema.String),
  timezone: Schema.optional(Schema.String),
  intervalMs: Schema.optional(Schema.Number),
  timeOfDay: Schema.optional(Schema.String),
  weekdays: Schema.optional(Schema.Array(Schema.Number)),
  webhookName: Schema.optional(Schema.String),
  webhookPath: Schema.optional(Schema.String),
  signature: Schema.optional(WorkflowWebhookSignatureConfig),
  repoSlug: Schema.optional(Schema.String),
  eventActions: Schema.optional(Schema.Array(Schema.String)),
  labels: Schema.optional(Schema.Array(Schema.String))
})
export type WorkflowTriggerConfig = typeof WorkflowTriggerConfig.Type

export const WorkflowAskChoice = Schema.Struct({
  value: Schema.String,
  description: Schema.optional(Schema.String),
  requireReason: Schema.optional(Schema.Boolean)
})
export type WorkflowAskChoice = typeof WorkflowAskChoice.Type

export const WorkflowAskLink = Schema.Struct({
  label: Schema.String,
  url: Schema.String
})
export type WorkflowAskLink = typeof WorkflowAskLink.Type

export const WorkflowRunSubject = Schema.Struct({
  kind: Schema.Literals(["issue", "pull_request", "thread", "url"]),
  key: Schema.String,
  title: Schema.String,
  url: Schema.optional(Schema.String)
})
export type WorkflowRunSubject = typeof WorkflowRunSubject.Type

export const WorkflowQuestionView = Schema.Struct({
  runId: Schema.String,
  workflowId: Schema.String,
  workflowName: Schema.String,
  projectId: Schema.String,
  stepName: Schema.String,
  title: Schema.String,
  body: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.String),
  kindLabel: Schema.optional(Schema.String),
  choices: Schema.Array(WorkflowAskChoice),
  links: Schema.Array(WorkflowAskLink),
  dataJson: Schema.optional(Schema.String),
  threadId: Schema.optional(Schema.String),
  askedAtMs: Schema.Number,
  deadlineMs: Schema.optional(Schema.NullOr(Schema.Number))
})
export type WorkflowQuestionView = typeof WorkflowQuestionView.Type

export const WorkflowStepView = Schema.Struct({
  name: Schema.String,
  kind: WorkflowStepKind,
  status: WorkflowStepStatus,
  attempts: Schema.Number,
  startedAtMs: Schema.Number,
  endedAtMs: Schema.NullOr(Schema.Number),
  detail: Schema.NullOr(Schema.String),
  resultJson: Schema.NullOr(Schema.String),
  said: Schema.NullOr(Schema.String),
  provider: Schema.optional(WorkflowProviderKind),
  providerAccountId: Schema.optional(Schema.String),
  runtimeId: Schema.optional(Schema.String),
  runtimeKind: Schema.optional(AgentRuntimeKind),
  runtimeLabel: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(WorkflowEffortLevel),
  executionTarget: Schema.optional(WorkflowExecutionTarget),
  threadId: Schema.optional(Schema.String),
  worktreeBranch: Schema.optional(Schema.String),
  childRunId: Schema.optional(Schema.String),
  poolName: Schema.optional(Schema.String),
  queueAhead: Schema.optional(Schema.Number)
})
export type WorkflowStepView = typeof WorkflowStepView.Type

export const WorkflowAgentStep = Schema.Struct({
  kind: Schema.Literal("agent"),
  name: Schema.String,
  brief: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  provider: Schema.optional(WorkflowProviderKind),
  providerAccountId: Schema.optional(Schema.String),
  runtimeId: Schema.optional(Schema.String),
  runtimeKind: Schema.optional(AgentRuntimeKind),
  runtimeLabel: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(WorkflowEffortLevel),
  executionTarget: Schema.optional(WorkflowExecutionTarget),
  pool: Schema.optional(Schema.String),
  poolLimit: Schema.optional(Schema.Number)
})
export type WorkflowAgentStep = typeof WorkflowAgentStep.Type

export const WorkflowAskStep = Schema.Struct({
  kind: Schema.Literal("ask"),
  name: Schema.String,
  title: Schema.optional(Schema.String),
  body: Schema.optional(Schema.String),
  choices: Schema.optional(Schema.Array(Schema.Union([Schema.String, WorkflowAskChoice]))),
  askKind: Schema.optional(Schema.String),
  pool: Schema.optional(Schema.String),
  poolLimit: Schema.optional(Schema.Number)
})
export type WorkflowAskStep = typeof WorkflowAskStep.Type

export const WorkflowSleepStep = Schema.Struct({
  kind: Schema.Literal("sleep"),
  name: Schema.String,
  duration: Schema.optional(Schema.String),
  pool: Schema.optional(Schema.String),
  poolLimit: Schema.optional(Schema.Number)
})
export type WorkflowSleepStep = typeof WorkflowSleepStep.Type

export const WorkflowStepSchema = Schema.Union([
  WorkflowAgentStep,
  WorkflowAskStep,
  WorkflowSleepStep
])
export type WorkflowStepSpec = typeof WorkflowStepSchema.Type

export const WorkflowRunView = Schema.Struct({
  runId: Schema.String,
  workflowId: Schema.String,
  workflowName: Schema.String,
  workflowVersion: Schema.Number,
  projectId: Schema.String,
  idempotencyKey: Schema.String,
  parentRunId: Schema.NullOr(Schema.String),
  title: Schema.String,
  status: WorkflowRunStatus,
  detail: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  subject: Schema.NullOr(WorkflowRunSubject),
  payloadJson: Schema.String,
  resultJson: Schema.NullOr(Schema.String),
  steps: Schema.Array(WorkflowStepView),
  openQuestions: Schema.Array(WorkflowQuestionView),
  pauses: Schema.Number,
  resumesAtMs: Schema.NullOr(Schema.Number),
  startedAtMs: Schema.Number,
  endedAtMs: Schema.NullOr(Schema.Number),
  updatedAtMs: Schema.Number
})
export type WorkflowRunView = typeof WorkflowRunView.Type

export const WorkflowDefinitionSummary = Schema.Struct({
  workflowId: Schema.String,
  projectId: Schema.String,
  name: Schema.String,
  version: Schema.Number,
  description: Schema.String,
  enabled: Schema.Boolean,
  concurrency: Schema.NullOr(Schema.Number),
  asks: Schema.Record(Schema.String, Schema.String),
  triggers: Schema.Array(WorkflowTriggerConfig),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type WorkflowDefinitionSummary = typeof WorkflowDefinitionSummary.Type

export const WorkflowWebhookDeliveryStatus = Schema.Literals([
  "accepted",
  "deduplicated",
  "rejected_signature",
  "rate_limited",
  "filtered",
  "too_large"
])
export type WorkflowWebhookDeliveryStatus = typeof WorkflowWebhookDeliveryStatus.Type

export const WorkflowWebhookDeliveryView = Schema.Struct({
  deliveryId: Schema.String,
  projectId: Schema.String,
  workflowId: Schema.String,
  workflowName: Schema.String,
  triggerName: Schema.String,
  receivedAtMs: Schema.Number,
  status: WorkflowWebhookDeliveryStatus,
  runId: Schema.NullOr(Schema.String),
  headersRedacted: Schema.Record(Schema.String, Schema.String),
  renderedPreview: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})
export type WorkflowWebhookDeliveryView = typeof WorkflowWebhookDeliveryView.Type

export const ProjectWorkflowsSnapshot = Schema.Struct({
  projectId: Schema.String,
  workflows: Schema.Array(WorkflowDefinitionSummary),
  runs: Schema.Array(WorkflowRunView),
  openQuestions: Schema.Array(WorkflowQuestionView),
  deliveries: Schema.Array(WorkflowWebhookDeliveryView),
  error: Schema.NullOr(Schema.String)
})
export type ProjectWorkflowsSnapshot = typeof ProjectWorkflowsSnapshot.Type

export const EMPTY_PROJECT_WORKFLOWS_SNAPSHOT = (
  projectId = ""
): ProjectWorkflowsSnapshot => ({
  projectId,
  workflows: [],
  runs: [],
  openQuestions: [],
  deliveries: [],
  error: null
})

export const isTerminalWorkflowRunStatus = (status: WorkflowRunStatus): boolean =>
  status === "completed" ||
  status === "stopped" ||
  status === "skipped" ||
  status === "cancelled"

/** Two-letter deterministic monochrome monogram for a workflow name. */
export const workflowMonogram = (name: string): string => {
  const parts = name
    .trim()
    .split(/[^a-zA-Z0-9]+/)
    .filter((p) => p.length > 0)
  if (parts.length >= 2) {
    return `${parts[0]![0]!}${parts[1]![0]!}`.toUpperCase()
  }
  const clean = (parts[0] ?? "WF").toUpperCase()
  return clean.slice(0, 2)
}

export const formatWorkflowDuration = (ms: number): string => {
  const clamped = Math.max(0, Math.floor(ms))
  if (clamped < 1000) return `${clamped}ms`
  const secs = Math.floor(clamped / 1000)
  if (secs < 60) return `${secs}s`
  const mins = Math.floor(secs / 60)
  const remSecs = secs % 60
  if (mins < 60) return remSecs > 0 ? `${mins}m ${remSecs}s` : `${mins}m`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`
}
