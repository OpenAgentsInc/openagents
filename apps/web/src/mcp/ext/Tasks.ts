import { Context, Effect, Layer, Schema } from "effect"
import {
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL,
  type DurableTurnRecord
} from "@openagentsinc/shared/turn-recovery.ts"
import type { CloudChatEvent } from "@openagentsinc/shared/cloud-wire.ts"
import { SessionEventStore, type EventStoreError } from "../../server/SessionEventStore.ts"
import { SessionHub, type SessionHubError } from "../../server/SessionHub.ts"
import type { McpAccountContext } from "../OAuthServer.ts"

/**
 * Pure Effect implementation of the MCP `2026-07-28` Tasks extension
 * (`io.modelcontextprotocol/tasks`, SEP-2663) backed directly by OpenAgents'
 * durable cloud turn ledger (`SessionEventStore` + `SessionHub`).
 *
 * Supported methods:
 *  - `tasks/get`    — returns live durable task status + terminal result
 *  - `tasks/update` — steers a running turn or approves a pending permit
 *  - `tasks/cancel` — stops/cancels an active durable turn and marks `stop_requested`
 *
 * Task ID convention: `turn:<conversationId>:<turnId>` (or `turn:<conversationId>`).
 */

export const MCP_TASKS_EXTENSION_ID = "io.modelcontextprotocol/tasks" as const

export const McpTaskStatusSchema = Schema.Literals([
  "working",
  "input_required",
  "completed",
  "failed",
  "cancelled"
])

export type McpTaskStatus = typeof McpTaskStatusSchema.Type

export const McpTaskSchema = Schema.Struct({
  taskId: Schema.String,
  status: McpTaskStatusSchema,
  statusMessage: Schema.optional(Schema.String),
  createdAt: Schema.String,
  lastUpdatedAt: Schema.String,
  ttl: Schema.NullOr(Schema.Number),
  pollInterval: Schema.optional(Schema.Number),
  result: Schema.optional(Schema.Unknown)
})

export type McpTask = typeof McpTaskSchema.Type

export const GetTaskParamsSchema = Schema.Struct({
  taskId: Schema.String
})

export const UpdateTaskParamsSchema = Schema.Struct({
  taskId: Schema.String,
  action: Schema.optional(Schema.Literals(["steer", "approve", "deny"])),
  message: Schema.optional(Schema.String),
  ticket: Schema.optional(Schema.Number),
  option: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String)
})

export const CancelTaskParamsSchema = Schema.Struct({
  taskId: Schema.String,
  reason: Schema.optional(Schema.String)
})

export interface McpTasksError {
  readonly code: number
  readonly message: string
}

export const formatTurnTaskId = (conversationId: string, turnId?: string | undefined): string =>
  turnId && turnId.trim().length > 0
    ? `turn:${conversationId}:${turnId}`
    : `turn:${conversationId}`

export const parseTurnTaskId = (
  taskId: string
): { readonly conversationId: string; readonly turnId?: string | undefined } | null => {
  const trimmed = taskId.trim()
  if (!trimmed.startsWith("turn:")) return null
  const rest = trimmed.slice(5)
  const sep = rest.indexOf(":")
  if (sep < 0) {
    return rest.length > 0 ? { conversationId: rest } : null
  }
  const conversationId = rest.slice(0, sep).trim()
  const turnId = rest.slice(sep + 1).trim()
  if (conversationId.length === 0) return null
  return turnId.length > 0 ? { conversationId, turnId } : { conversationId }
}

const mapTurnStateToTaskStatus = (
  turn: DurableTurnRecord | null,
  events: ReadonlyArray<CloudChatEvent>
): McpTaskStatus => {
  if (turn) {
    if (turn.stopRequested || turn.state === TURN_STATE_CANCELLED) return "cancelled"
    if (turn.state === TURN_STATE_COMPLETED) return "completed"
    if (turn.state === TURN_STATE_FAILED) return "failed"
    if (turn.state === TURN_STATE_WAITING_APPROVAL) return "input_required"
    if (turn.state === TURN_STATE_RUNNING) return "working"
  }
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]!
    if (ev.kind === "completed") return "completed"
    if (ev.kind === "failed") return "failed"
    if (ev.kind === "cancelled") return "cancelled"
    if (ev.kind === "approval" && ev.approvalStatus === "requested") return "input_required"
  }
  return "working"
}

export const summarizeTurnEvents = (events: ReadonlyArray<CloudChatEvent>) => {
  let assistantText = ""
  const toolCalls: Array<{
    readonly tool: string
    readonly args: string
    readonly failed: boolean
    readonly outputHead: string
  }> = []
  let pendingApproval: { readonly ticket?: number | undefined; readonly question?: string | undefined } | null = null

  for (const ev of events) {
    if (ev.kind === "text_delta") {
      assistantText += ev.text
    } else if (ev.kind === "tool_result") {
      toolCalls.push({
        tool: ev.toolName || "Bash",
        args: ev.toolArgs.slice(0, 200),
        failed: ev.failed,
        outputHead: ev.text.slice(0, 400)
      })
    } else if (ev.kind === "completed") {
      if (ev.text && assistantText.length === 0) assistantText = ev.text
      pendingApproval = null
    } else if (ev.kind === "failed" || ev.kind === "cancelled") {
      if (ev.text && assistantText.length === 0) assistantText = ev.text
      pendingApproval = null
    } else if (ev.kind === "approval") {
      if (ev.approvalStatus === "requested") {
        pendingApproval = { ticket: ev.ticket, question: ev.text || undefined }
      } else if (ev.approvalStatus === "approved" || ev.approvalStatus === "denied") {
        pendingApproval = null
      }
    }
  }
  return {
    assistantText: assistantText.trim(),
    toolCalls,
    pendingApproval,
    eventCount: events.length
  }
}

export interface McpTasksApi {
  readonly getTask: (
    account: McpAccountContext,
    params: typeof GetTaskParamsSchema.Type
  ) => Effect.Effect<McpTask, McpTasksError>
  readonly updateTask: (
    account: McpAccountContext,
    params: typeof UpdateTaskParamsSchema.Type
  ) => Effect.Effect<McpTask, McpTasksError>
  readonly cancelTask: (
    account: McpAccountContext,
    params: typeof CancelTaskParamsSchema.Type
  ) => Effect.Effect<McpTask, McpTasksError>
}

export class McpTasks extends Context.Service<McpTasks, McpTasksApi>()(
  "openagents/mcp/ext/Tasks"
) {
  static readonly layer = Layer.effect(
    McpTasks,
    Effect.gen(function*() {
      const hub = yield* SessionHub
      const store = yield* SessionEventStore

      const mapStoreErr = (err: EventStoreError): McpTasksError => ({
        code: err.status === 404 ? -32004 : -32603,
        message: err.message
      })

      const mapHubErr = (err: SessionHubError): McpTasksError => ({
        code: err.status === 404 ? -32004 : err.status === 400 ? -32602 : -32603,
        message: err.message
      })

      const buildTaskView = (
        account: McpAccountContext,
        taskId: string
      ): Effect.Effect<McpTask, McpTasksError> =>
        Effect.gen(function*() {
          const parsed = parseTurnTaskId(taskId)
          if (!parsed) {
            return yield* Effect.fail<McpTasksError>({
              code: -32602,
              message: `Invalid taskId '${taskId}'. Expected format 'turn:<conversationId>[:<turnId>]'.`
            })
          }
          const conv = yield* store
            .getConversation(account.accountId, parsed.conversationId)
            .pipe(Effect.mapError(mapStoreErr))
          if (!conv) {
            return yield* Effect.fail<McpTasksError>({
              code: -32004,
              message: `Task '${taskId}' not found`
            })
          }
          const latestTurn = yield* store
            .getLatestTurn(account.accountId, parsed.conversationId)
            .pipe(Effect.mapError(mapStoreErr))
          const events = yield* store
            .listEvents(account.accountId, parsed.conversationId, 0, 500)
            .pipe(Effect.mapError(mapStoreErr))
          const turnEvents =
            parsed.turnId !== undefined
              ? events.filter((e) => e.turn === parsed.turnId)
              : latestTurn !== null
                ? events.filter((e) => e.turn === latestTurn.id)
                : events

          const effectiveTurn =
            latestTurn && (parsed.turnId === undefined || latestTurn.id === parsed.turnId)
              ? latestTurn
              : null
          const status = mapTurnStateToTaskStatus(effectiveTurn, turnEvents)
          const summary = summarizeTurnEvents(turnEvents)
          const createdAtMs = effectiveTurn?.createdAtMs ?? conv.createdAtMs
          const updatedAtMs = effectiveTurn?.updatedAtMs ?? conv.updatedAtMs
          const isTerminal =
            status === "completed" || status === "failed" || status === "cancelled"
          const statusMessage =
            status === "input_required"
              ? summary.pendingApproval?.question || "Waiting for interactive approval"
              : status === "failed"
                ? effectiveTurn?.error || "Turn failed"
                : status === "cancelled"
                  ? effectiveTurn?.stopReason || "Turn cancelled"
                  : status === "completed"
                    ? "Turn completed"
                    : `Running (${summary.eventCount} events)`

          return {
            taskId: formatTurnTaskId(parsed.conversationId, parsed.turnId ?? effectiveTurn?.id),
            status,
            statusMessage,
            createdAt: new Date(createdAtMs).toISOString(),
            lastUpdatedAt: new Date(updatedAtMs).toISOString(),
            ttl: 45 * 60_000,
            ...(!isTerminal ? { pollInterval: 2000 } : {}),
            ...(isTerminal
              ? {
                  result: {
                    conversationId: parsed.conversationId,
                    url: `${account.origin}/chat/${parsed.conversationId}`,
                    status,
                    assistantText: summary.assistantText,
                    toolCalls: summary.toolCalls,
                    eventCount: summary.eventCount
                  }
                }
              : {})
          }
        })

      return McpTasks.of({
        getTask: (account, params) => buildTaskView(account, params.taskId),

        updateTask: (account, params) =>
          Effect.gen(function*() {
            const parsed = parseTurnTaskId(params.taskId)
            if (!parsed) {
              return yield* Effect.fail<McpTasksError>({
                code: -32602,
                message: `Invalid taskId '${params.taskId}'`
              })
            }
            const ctx = { accountId: account.accountId, accountKind: account.kind }
            if (params.action === "approve" || params.action === "deny") {
              if (params.ticket === undefined) {
                return yield* Effect.fail<McpTasksError>({
                  code: -32602,
                  message: "ticket is required when action is 'approve' or 'deny'"
                })
              }
              yield* hub
                .approve(
                  parsed.conversationId,
                  {
                    ticket: params.ticket,
                    answer: params.action === "approve",
                    ...(params.option !== undefined ? { option: params.option } : {}),
                    ...(params.reason !== undefined ? { why: params.reason } : {})
                  },
                  ctx
                )
                .pipe(Effect.mapError(mapHubErr))
            } else {
              const steerText = (params.message ?? "").trim()
              if (steerText.length === 0) {
                return yield* Effect.fail<McpTasksError>({
                  code: -32602,
                  message: "message is required to steer an active task"
                })
              }
              yield* hub
                .steer(parsed.conversationId, { steer: steerText }, ctx)
                .pipe(Effect.mapError(mapHubErr))
            }
            return yield* buildTaskView(account, params.taskId)
          }),

        cancelTask: (account, params) =>
          Effect.gen(function*() {
            const parsed = parseTurnTaskId(params.taskId)
            if (!parsed) {
              return yield* Effect.fail<McpTasksError>({
                code: -32602,
                message: `Invalid taskId '${params.taskId}'`
              })
            }
            const conv = yield* store
              .getConversation(account.accountId, parsed.conversationId)
              .pipe(Effect.mapError(mapStoreErr))
            if (!conv) {
              return yield* Effect.fail<McpTasksError>({
                code: -32004,
                message: `Task '${params.taskId}' not found`
              })
            }
            const ctx = { accountId: account.accountId, accountKind: account.kind }
            yield* store
              .markTurnStopRequested(account.accountId, parsed.conversationId, parsed.turnId)
              .pipe(Effect.mapError(mapStoreErr))
            yield* hub
              .stop(parsed.conversationId, {}, ctx)
              .pipe(Effect.ignore)

            const latestTurn = yield* store
              .getLatestTurn(account.accountId, parsed.conversationId)
              .pipe(Effect.mapError(mapStoreErr))
            const targetTurnId = parsed.turnId ?? latestTurn?.id
            if (targetTurnId) {
              yield* store
                .updateTurnState(account.accountId, targetTurnId, {
                  state: TURN_STATE_CANCELLED,
                  stopReason: params.reason || "cancelled_via_mcp_tasks"
                })
                .pipe(Effect.ignore)
            }
            return yield* buildTaskView(account, params.taskId)
          })
      })
    })
  )
}

export const isTasksMethod = (method: string | undefined): boolean =>
  method === "tasks/get" || method === "tasks/update" || method === "tasks/cancel"

/**
 * Dispatches a single JSON-RPC 2.0 `tasks/*` request against `McpTasks`.
 */
export const handleTasksJsonRpc = (
  envelope: {
    readonly id: string | number
    readonly method: string
    readonly params?: unknown
  },
  account: McpAccountContext,
  tasks: McpTasksApi
): Effect.Effect<
  | { readonly jsonrpc: "2.0"; readonly id: string | number; readonly result: McpTask }
  | { readonly jsonrpc: "2.0"; readonly id: string | number; readonly error: McpTasksError }
> =>
  Effect.gen(function*() {
    const rawParams = envelope.params ?? {}
    if (envelope.method === "tasks/get") {
      const decoded = yield* Schema.decodeUnknownEffect(GetTaskParamsSchema)(rawParams).pipe(
        Effect.mapError((err): McpTasksError => ({ code: -32602, message: String(err) }))
      )
      const task = yield* tasks.getTask(account, decoded)
      return { jsonrpc: "2.0" as const, id: envelope.id, result: task }
    }
    if (envelope.method === "tasks/update") {
      const decoded = yield* Schema.decodeUnknownEffect(UpdateTaskParamsSchema)(rawParams).pipe(
        Effect.mapError((err): McpTasksError => ({ code: -32602, message: String(err) }))
      )
      const task = yield* tasks.updateTask(account, decoded)
      return { jsonrpc: "2.0" as const, id: envelope.id, result: task }
    }
    if (envelope.method === "tasks/cancel") {
      const decoded = yield* Schema.decodeUnknownEffect(CancelTaskParamsSchema)(rawParams).pipe(
        Effect.mapError((err): McpTasksError => ({ code: -32602, message: String(err) }))
      )
      const task = yield* tasks.cancelTask(account, decoded)
      return { jsonrpc: "2.0" as const, id: envelope.id, result: task }
    }
    return yield* Effect.fail<McpTasksError>({
      code: -32601,
      message: `Method not found: ${envelope.method}`
    })
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({
        jsonrpc: "2.0" as const,
        id: envelope.id,
        error
      })
    )
  )
