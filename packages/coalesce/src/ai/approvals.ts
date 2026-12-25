/**
 * Durable Workflow-Backed Human Tool Approvals (`@openagentsinc/coalesce/ai/approvals`, `#15087`).
 *
 * CRITICAL SECURITY INVARIANT (`rust#1508` <-> `go#919`):
 * Human tool approval is confirmation, NOT authorization!
 * 1. `tool.authorize(input, ctx)` runs BEFORE minting an approval token so unauthorized actors never prompt.
 * 2. On `resumeToolApproval`, `tool.authorize(input, resumeCtx)` MUST re-run against the resuming
 *    actor/tenant context and reject (`403` / `ToolAuthorizationError`) if permissions were revoked
 *    or tenant scope changed since the workflow suspended.
 *
 * Pure isomorphic Effect v4 module — zero `node:*` imports.
 */
import { Effect, Schema } from "effect"
import {
  PsionicService,
  type ZealotApprovalGateOutcome
} from "../PsionicService.js"
import {
  authorizeToolCallEffect,
  type CoalesceTool,
  decodeToolInputValueEffect,
  executeAuthorizedToolEffect,
  ToolAuthorizationError,
  type ToolExecutionContext
} from "./tool.js"

export const ToolApprovalErrorCode = Schema.Literals([
  "approval_not_found",
  "approval_already_resolved",
  "tool_mismatch"
])
export type ToolApprovalErrorCode = typeof ToolApprovalErrorCode.Type

export class ToolApprovalError extends Schema.TaggedError<ToolApprovalError>()(
  "ToolApprovalError",
  {
    code: ToolApprovalErrorCode,
    approvalId: Schema.String,
    status: Schema.Int,
    message: Schema.String
  }
) {}

export interface ToolApprovalRequest<Input = unknown> {
  readonly approvalId: string
  readonly workflowTokenName: string
  readonly runId: string
  readonly stepIndex: number
  readonly toolCallId: string
  readonly toolName: string
  readonly input: Input
  readonly rawArguments: string
  readonly zealotGateOutcome: ZealotApprovalGateOutcome
  readonly createdAtIso: string
  readonly requestedByTenantId?: string | undefined
}

export interface StoredToolApprovalRecord extends ToolApprovalRequest<unknown> {
  readonly status: "pending" | "approved" | "denied"
  readonly resolvedAtIso?: string | undefined
}

/**
 * Pluggable persistence seam for durable `workflow_tokens` (`Wave C10` 5-table workflows)
 * or in-memory test stores.
 */
export interface ToolApprovalStore {
  readonly savePending: (
    request: ToolApprovalRequest<unknown>
  ) => Effect.Effect<void, ToolApprovalError>
  readonly getRecord: (
    approvalId: string
  ) => Effect.Effect<StoredToolApprovalRecord | undefined, ToolApprovalError>
  readonly markResolved: (
    approvalId: string,
    resolution: "approved" | "denied",
    resolvedAtIso: string
  ) => Effect.Effect<void, ToolApprovalError>
}

export function createInMemoryToolApprovalStore(): ToolApprovalStore {
  const records = new Map<string, StoredToolApprovalRecord>()
  return {
    savePending: (request) =>
      Effect.sync(() => {
        records.set(request.approvalId, {
          ...request,
          status: "pending"
        })
      }),
    getRecord: (approvalId) => Effect.sync(() => records.get(approvalId)),
    markResolved: (approvalId, resolution, resolvedAtIso) =>
      Effect.gen(function* () {
        const current = records.get(approvalId)
        if (!current) {
          return yield* new ToolApprovalError({
            code: "approval_not_found",
            approvalId,
            status: 404,
            message: `Tool approval "${approvalId}" was not found.`
          })
        }
        if (current.status !== "pending") {
          return yield* new ToolApprovalError({
            code: "approval_already_resolved",
            approvalId,
            status: 409,
            message: `Tool approval "${approvalId}" was already ${current.status}.`
          })
        }
        records.set(approvalId, {
          ...current,
          status: resolution,
          resolvedAtIso
        })
      })
  }
}

let approvalSeq = 0

function nextApprovalId(runId: string, stepIndex: number, toolCallId: string): string {
  approvalSeq += 1
  const cleanRun = runId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 32) || "run"
  const cleanCall = toolCallId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 32) || "call"
  return `appr_${cleanRun}_s${stepIndex}_${cleanCall}_${approvalSeq}`
}

export interface SuspendToolApprovalInput<
  Name extends string,
  InputSchema extends Schema.Top,
  OutputSchema extends Schema.Top | undefined,
  Out,
  Err,
  AuthErr,
  R,
  AuthR,
  Actor
> {
  readonly tool: CoalesceTool<Name, InputSchema, OutputSchema, Out, Err, AuthErr, R, AuthR, Actor>
  readonly input: Schema.Schema.Type<InputSchema>
  readonly rawArguments?: string | undefined
  readonly ctx: ToolExecutionContext<Actor>
  readonly store: ToolApprovalStore
  readonly approvalId?: string | undefined
  readonly nowIso?: string | undefined
}

/**
 * Validates policy authorization FIRST, evaluates Tier-A `Zealot-Gate` risk dominance (`ZL-05`),
 * and suspends execution with a durable `ToolApprovalRequest` token.
 */
export const suspendForToolApproval = Effect.fn("CoalesceAi.suspendForToolApproval")(function* <
  Name extends string,
  InputSchema extends Schema.Top,
  OutputSchema extends Schema.Top | undefined,
  Out,
  Err,
  AuthErr,
  R,
  AuthR,
  Actor
>(
  params: SuspendToolApprovalInput<
    Name,
    InputSchema,
    OutputSchema,
    Out,
    Err,
    AuthErr,
    R,
    AuthR,
    Actor
  >
) {
  // 1. Pre-suspension authorization check: unauthorized actors fail immediately without prompting.
  yield* authorizeToolCallEffect(params.tool, params.input, params.ctx)

  // 2. Tier-A Zealot-Gate deterministic + strided 2K pooling inspection.
  const rawArguments = params.rawArguments ?? JSON.stringify(params.input)
  const psionic = yield* PsionicService
  const gate = yield* psionic.scoreApprovalGate({
    commandOrDiff: `${params.tool.name}: ${rawArguments}`
  })

  if (gate.combinedVerdict === "block") {
    return yield* new ToolAuthorizationError({
      toolName: params.tool.name,
      status: 403,
      message: `Tool "${params.tool.name}" blocked by Zealot-Gate deterministic safety policy (pRisk=${gate.pRisk.toFixed(2)}).`
    })
  }

  const runId = params.ctx.runId ?? "coalesce-run"
  const stepIndex = params.ctx.stepIndex ?? 0
  const toolCallId = params.ctx.toolCallId ?? `call_${stepIndex}`
  const approvalId = params.approvalId ?? nextApprovalId(runId, stepIndex, toolCallId)
  const request: ToolApprovalRequest<Schema.Schema.Type<InputSchema>> = {
    approvalId,
    workflowTokenName: `tool_approval:${params.tool.name}:${toolCallId}`,
    runId,
    stepIndex,
    toolCallId,
    toolName: params.tool.name,
    input: params.input,
    rawArguments,
    zealotGateOutcome: gate,
    createdAtIso: params.nowIso ?? new Date().toISOString(),
    ...(params.ctx.tenantId !== undefined ? { requestedByTenantId: params.ctx.tenantId } : {})
  }

  yield* params.store.savePending(request)
  return request
})

export interface ResumeToolApprovalOptions<
  Name extends string,
  InputSchema extends Schema.Top,
  OutputSchema extends Schema.Top | undefined,
  Out,
  Err,
  AuthErr,
  R,
  AuthR,
  Actor
> {
  readonly approvalId: string
  readonly approved: boolean
  readonly reason?: string | undefined
  readonly tool: CoalesceTool<Name, InputSchema, OutputSchema, Out, Err, AuthErr, R, AuthR, Actor>
  readonly ctx: ToolExecutionContext<Actor>
  readonly store: ToolApprovalStore
  readonly nowIso?: string | undefined
}

export type ResumeToolApprovalOutcome<Out> =
  | {
      readonly status: "executed"
      readonly approvalId: string
      readonly toolName: string
      readonly output: Out
    }
  | {
      readonly status: "denied"
      readonly approvalId: string
      readonly toolName: string
      readonly reason: string
    }

/**
 * Resumes a suspended `ToolApprovalRequest`.
 *
 * Enforces `Approval != Authorization` (`rust#1508` <-> `go#919`):
 * Even when `approved: true`, `tool.authorize(decodedInput, ctx)` MUST re-run against the
 * resuming actor & live tenant scope, rejecting with `ToolAuthorizationError` (`status: 403`)
 * if the actor lacks permission or tenant scope changed!
 */
export const resumeToolApproval = Effect.fn("CoalesceAi.resumeToolApproval")(function* <
  Name extends string,
  InputSchema extends Schema.Top,
  OutputSchema extends Schema.Top | undefined,
  Out,
  Err,
  AuthErr,
  R,
  AuthR,
  Actor
>(
  options: ResumeToolApprovalOptions<
    Name,
    InputSchema,
    OutputSchema,
    Out,
    Err,
    AuthErr,
    R,
    AuthR,
    Actor
  >
) {
  const record = yield* options.store.getRecord(options.approvalId)
  if (!record) {
    return yield* new ToolApprovalError({
      code: "approval_not_found",
      approvalId: options.approvalId,
      status: 404,
      message: `Tool approval "${options.approvalId}" was not found.`
    })
  }
  if (record.status !== "pending") {
    return yield* new ToolApprovalError({
      code: "approval_already_resolved",
      approvalId: options.approvalId,
      status: 409,
      message: `Tool approval "${options.approvalId}" was already ${record.status}.`
    })
  }
  if (record.toolName !== options.tool.name) {
    return yield* new ToolApprovalError({
      code: "tool_mismatch",
      approvalId: options.approvalId,
      status: 400,
      message: `Approval "${options.approvalId}" targets tool "${record.toolName}", not "${options.tool.name}".`
    })
  }

  // Enforce tenant pinning when the original request carried a tenant scope.
  if (
    record.requestedByTenantId !== undefined &&
    options.ctx.tenantId !== undefined &&
    record.requestedByTenantId !== options.ctx.tenantId
  ) {
    return yield* new ToolAuthorizationError({
      toolName: options.tool.name,
      status: 403,
      message: `Tenant scope mismatch on tool approval resume ("${options.ctx.tenantId}" !== "${record.requestedByTenantId}").`
    })
  }

  const nowIso = options.nowIso ?? new Date().toISOString()

  if (!options.approved) {
    yield* options.store.markResolved(options.approvalId, "denied", nowIso)
    return {
      status: "denied" as const,
      approvalId: options.approvalId,
      toolName: options.tool.name,
      reason: options.reason ?? "Human reviewer denied tool execution."
    }
  }

  const decodedInput = yield* decodeToolInputValueEffect(
    options.tool.name,
    options.tool.input,
    record.input
  )

  const resumeContext: ToolExecutionContext<Actor> = {
    ...options.ctx,
    runId: options.ctx.runId ?? record.runId,
    stepIndex: options.ctx.stepIndex ?? record.stepIndex,
    toolCallId: options.ctx.toolCallId ?? record.toolCallId
  }

  // CRITICAL (`rust#1508` <-> `go#919`): Re-run authorization against the live resuming actor/context
  // BEFORE consuming or executing the tool.
  yield* authorizeToolCallEffect(options.tool, decodedInput, resumeContext)

  yield* options.store.markResolved(options.approvalId, "approved", nowIso)
  const output = yield* executeAuthorizedToolEffect(options.tool, decodedInput, resumeContext)

  return {
    status: "executed" as const,
    approvalId: options.approvalId,
    toolName: options.tool.name,
    output
  }
})
