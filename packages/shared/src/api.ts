import { Schema } from "effect"
import { AgentRuntimeKind } from "./agent-runtimes.ts"
import { EnvironmentRepo } from "./environments.ts"
import { GoalSpecInput } from "./goal-verification.ts"
import { ProviderHarnessSchema } from "./provider-adapter.ts"
import { ContextChipRecord, FileAttachmentRef, ImageAttachment } from "./wire.ts"

export const StartTurnRequest = Schema.Struct({
  task: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
  contextChips: Schema.optional(Schema.Array(ContextChipRecord)),
  cwd: Schema.optional(Schema.String),
  gated: Schema.optional(Schema.Boolean),
  local: Schema.optional(Schema.Boolean),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  mode: Schema.optional(Schema.String),
  providerAccountId: Schema.optional(Schema.String),
  runtimeId: Schema.optional(Schema.String),
  runtimeKind: Schema.optional(AgentRuntimeKind),
  runtimeLabel: Schema.optional(Schema.String),
  harness: Schema.optional(ProviderHarnessSchema),
  executionTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
  desktopHostId: Schema.optional(Schema.String),
  environmentId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  branchName: Schema.optional(Schema.String),
  memoryDoc: Schema.optional(Schema.String),
  repos: Schema.optional(Schema.Array(EnvironmentRepo)),
  setupCommand: Schema.optional(Schema.String),
  goalSpec: Schema.optional(GoalSpecInput)
})
export type StartTurnRequest = typeof StartTurnRequest.Type

export const EnqueueTurnRequest = Schema.Struct({
  task: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
  contextChips: Schema.optional(Schema.Array(ContextChipRecord)),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  mode: Schema.optional(Schema.String),
  gated: Schema.optional(Schema.Boolean),
  environmentId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  forceQueue: Schema.optional(Schema.Boolean)
})
export type EnqueueTurnRequest = typeof EnqueueTurnRequest.Type

export const EditQueuedTurnRequest = Schema.Struct({
  task: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
  contextChips: Schema.optional(Schema.Array(ContextChipRecord)),
  model: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  mode: Schema.optional(Schema.String),
  gated: Schema.optional(Schema.Boolean),
  sendNow: Schema.optional(Schema.Boolean)
})
export type EditQueuedTurnRequest = typeof EditQueuedTurnRequest.Type

export const ApproveRequest = Schema.Struct({
  answer: Schema.Boolean,
  ticket: Schema.Number,
  why: Schema.optional(Schema.String),
  option: Schema.optional(Schema.String)
})
export type ApproveRequest = typeof ApproveRequest.Type

export const SteerRequest = Schema.Struct({
  steer: Schema.String,
  id: Schema.optional(Schema.String),
  turn: Schema.optional(Schema.Number)
})
export type SteerRequest = typeof SteerRequest.Type

export const StopRequest = Schema.Struct({
  interrupt: Schema.optional(Schema.Boolean),
  resubmit: Schema.optional(Schema.Boolean)
})
export type StopRequest = typeof StopRequest.Type

export const SwitchProviderRequest = Schema.Struct({
  providerAccountId: Schema.optional(Schema.String),
  model: Schema.String,
  effort: Schema.optional(Schema.String),
  harness: Schema.optional(ProviderHarnessSchema),
  tokenBudget: Schema.optional(Schema.Number),
  modelContextWindow: Schema.optional(Schema.Number),
  stopActiveTurn: Schema.optional(Schema.Boolean),
  continuePrompt: Schema.optional(Schema.String)
})
export type SwitchProviderRequest = typeof SwitchProviderRequest.Type

export const HandoffTargetRequest = Schema.Struct({
  target: Schema.Literals(["cloud", "desktop"]),
  desktopHostId: Schema.optional(Schema.String),
  branchName: Schema.optional(Schema.String),
  repo: Schema.optional(Schema.String),
  baseRef: Schema.optional(Schema.String),
  pushBranch: Schema.optional(Schema.Boolean),
  tokenBudget: Schema.optional(Schema.Number),
  modelContextWindow: Schema.optional(Schema.Number),
  stopActiveTurn: Schema.optional(Schema.Boolean),
  gitSnapshot: Schema.optional(Schema.Unknown)
})
export type HandoffTargetRequest = typeof HandoffTargetRequest.Type

export const SwitchRuntimeRequest = Schema.Struct({
  targetRuntimeId: Schema.String,
  targetModel: Schema.optional(Schema.String),
  targetEffort: Schema.optional(Schema.String),
  targetExecutionTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
  targetDesktopHostId: Schema.optional(Schema.String),
  tokenCap: Schema.optional(Schema.Number),
  tokenBudget: Schema.optional(Schema.Number),
  modelContextWindow: Schema.optional(Schema.Number),
  stopActiveTurn: Schema.optional(Schema.Boolean),
  continuePrompt: Schema.optional(Schema.String),
  checkoutRemotePrBranch: Schema.optional(Schema.Boolean),
  repoDir: Schema.optional(Schema.String)
})
export type SwitchRuntimeRequest = typeof SwitchRuntimeRequest.Type

export const MultiModelLaunchTarget = Schema.Struct({
  model: Schema.optional(Schema.String),
  providerAccountId: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  runtimeId: Schema.optional(Schema.String),
  runtimeKind: Schema.optional(AgentRuntimeKind),
  runtimeLabel: Schema.optional(Schema.String),
  harness: Schema.optional(ProviderHarnessSchema),
  effort: Schema.optional(Schema.String),
  executionTarget: Schema.optional(Schema.Literals(["cloud", "desktop"])),
  desktopHostId: Schema.optional(Schema.String),
  label: Schema.optional(Schema.String)
})
export type MultiModelLaunchTarget = typeof MultiModelLaunchTarget.Type

export const MultiModelLaunchRequest = Schema.Struct({
  prompt: Schema.String,
  targets: Schema.Array(MultiModelLaunchTarget),
  title: Schema.optional(Schema.String),
  baseBranch: Schema.optional(Schema.String),
  effort: Schema.optional(Schema.String),
  mode: Schema.optional(Schema.String),
  gated: Schema.optional(Schema.Boolean),
  environmentId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  repos: Schema.optional(Schema.Array(EnvironmentRepo)),
  setupCommand: Schema.optional(Schema.String),
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
  contextChips: Schema.optional(Schema.Array(ContextChipRecord))
})
export type MultiModelLaunchRequest = typeof MultiModelLaunchRequest.Type

export const WorkerAuthStatus = Schema.Struct({
  binary: Schema.String,
  source: Schema.String,
  ready: Schema.Boolean,
  label: Schema.String
})
export type WorkerAuthStatus = typeof WorkerAuthStatus.Type

export const HealthResponse = Schema.Struct({
  ok: Schema.Boolean,
  worker: WorkerAuthStatus,
  activeSessions: Schema.Number
})
export type HealthResponse = typeof HealthResponse.Type
