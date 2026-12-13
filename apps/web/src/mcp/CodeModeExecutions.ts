import { randomBytes } from "node:crypto"
import { Deferred, Effect, Fiber, Queue, Schema } from "effect"

/**
 * Effect-native suspended execution & interaction manager for ProgressiveGateway
 * `call` / `execute` / `resume`.
 *
 * Allows mid-script suspension on `approval-required` (`apr_*`) and
 * `input-required` (`elc_*`, e.g. MCP 2026-07-28 MRTR elicitations) using
 * Effect `Deferred` + `Queue` + detached `Fiber`s so local JS variables and
 * prior tool results stay intact without replaying earlier side effects.
 *
 * Interaction lifecycle & terminal-state semantics adapted from MIT-licensed
 * `UsefulSoftwareCo/executor` (`v2`, commit `39fbe4c1b`,
 * `packages/mcp/src/implementation/executions.ts`).
 */

export const ResumeDecisionSchema = Schema.Struct({
  action: Schema.Literals(["approve", "deny", "accept", "decline", "cancel"]),
  reason: Schema.optional(Schema.String),
  content: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  inputResponses: Schema.optional(
    Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Unknown))
  )
})
export type ResumeDecision = typeof ResumeDecisionSchema.Type

export const PausedInvocationSchema = Schema.Struct({
  path: Schema.String,
  namespace: Schema.String,
  kind: Schema.Literals(["read", "write"]),
  input: Schema.Unknown,
  projectId: Schema.optional(Schema.String),
  mountId: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String)
})
export type PausedInvocation = typeof PausedInvocationSchema.Type

export const PausedElicitationSchema = Schema.Struct({
  message: Schema.String,
  mode: Schema.Literals(["approval", "form", "mrtr"]),
  requestedSchema: Schema.optional(Schema.Unknown),
  inputRequests: Schema.optional(Schema.Unknown),
  requestState: Schema.optional(Schema.String)
})
export type PausedElicitation = typeof PausedElicitationSchema.Type

export const GatewayConnectorActionCardHintSchema = Schema.Struct({
  provider: Schema.String,
  action: Schema.String,
  detail: Schema.String,
  mountId: Schema.optional(Schema.String)
})

export const GatewayExecutionStatusSchema = Schema.Literals([
  "completed",
  "approval-required",
  "input-required",
  "unavailable",
  "busy",
  "capacity-exceeded"
])

export const GatewayExecuteErrorSchema = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  kind: Schema.optional(Schema.String),
  location: Schema.optional(
    Schema.Struct({
      line: Schema.Number,
      column: Schema.Number
    })
  ),
  suggestions: Schema.optional(Schema.Array(Schema.String))
})

export const GatewayResumeInputSchema = Schema.Struct({
  request_id: Schema.String,
  decision: ResumeDecisionSchema
})
export type GatewayResumeInput = typeof GatewayResumeInputSchema.Type

export const PendingInteractionSummarySchema = Schema.Struct({
  requestId: Schema.String,
  status: Schema.Literals(["approval-required", "input-required"]),
  path: Schema.String,
  expiresAt: Schema.Number
})
export type PendingInteractionSummary = typeof PendingInteractionSummarySchema.Type

export interface PausedInteractionEvent {
  readonly status: "approval-required" | "input-required"
  readonly requestId: string
  readonly expiresAt: number
  readonly invocation: PausedInvocation
  readonly elicitation: PausedElicitation
  readonly approvalUrl?: string | undefined
  readonly interactionId?: string | undefined
  readonly connectorActionCard?: {
    readonly provider: string
    readonly action: string
    readonly detail: string
    readonly mountId?: string | undefined
  } | undefined
}

export type ResumeUnavailableReason =
  | "answered"
  | "expired"
  | "ended"
  | "lost"
  | "malformed"
  | "not-found"

export type ExecutionStepOutcome<TResult> =
  | { readonly kind: "completed"; readonly result: TResult }
  | { readonly kind: "paused"; readonly pause: PausedInteractionEvent }
  | { readonly kind: "capacity-exceeded" }
  | { readonly kind: "busy"; readonly requestId: string }
  | {
      readonly kind: "unavailable"
      readonly requestId: string
      readonly reason: ResumeUnavailableReason
      readonly message: string
      readonly pending: ReadonlyArray<PendingInteractionSummary>
    }

export interface PauseController {
  readonly requestApproval: (params: {
    readonly invocation: PausedInvocation
    readonly message: string
    readonly approvalUrl?: string | undefined
    readonly interactionId?: string | undefined
    readonly connectorActionCard?: PausedInteractionEvent["connectorActionCard"]
  }) => Effect.Effect<
    | { readonly approved: true; readonly decision: ResumeDecision }
    | { readonly approved: false; readonly reason: string; readonly code: string }
  >
  readonly requestInput: (params: {
    readonly invocation: PausedInvocation
    readonly elicitation: PausedElicitation
    readonly approvalUrl?: string | undefined
    readonly interactionId?: string | undefined
  }) => Effect.Effect<
    | { readonly accepted: true; readonly decision: ResumeDecision }
    | { readonly accepted: false; readonly reason: string; readonly code: string }
  >
}

interface PendingEntry<TResult> {
  readonly requestId: string
  readonly accountId: string
  readonly status: "approval-required" | "input-required"
  readonly path: string
  readonly expiresAt: number
  readonly decisionDeferred: Deferred.Deferred<ResumeDecision>
  readonly pauseQueue: Queue.Queue<PausedInteractionEvent>
  readonly doneDeferred: Deferred.Deferred<TResult>
  readonly fiber: Fiber.Fiber<void, never>
  inFlight: boolean
}

export interface CodeModeExecutionManagerOptions {
  readonly maxPending?: number | undefined
  readonly defaultTtlMs?: number | undefined
  readonly now?: (() => number) | undefined
}

const MAX_HISTORY = 256

export class CodeModeExecutionManager<TResult> {
  private readonly maxPending: number
  private readonly defaultTtlMs: number
  private readonly now: () => number
  private readonly pending = new Map<string, PendingEntry<TResult>>()
  private readonly history = new Map<string, { readonly accountId: string; readonly reason: ResumeUnavailableReason }>()

  constructor(options?: CodeModeExecutionManagerOptions) {
    this.maxPending = Math.max(1, options?.maxPending ?? 64)
    this.defaultTtlMs = Math.max(500, options?.defaultTtlMs ?? 10 * 60_000)
    this.now = options?.now ?? (() => Date.now())
  }

  private recordHistory(requestId: string, accountId: string, reason: ResumeUnavailableReason): void {
    this.history.set(requestId, { accountId, reason })
    if (this.history.size > MAX_HISTORY) {
      const oldest = this.history.keys().next().value
      if (oldest !== undefined) this.history.delete(oldest)
    }
  }

  private listPendingForAccount(accountId: string): ReadonlyArray<PendingInteractionSummary> {
    const out: Array<PendingInteractionSummary> = []
    const current = this.now()
    for (const entry of this.pending.values()) {
      if (entry.accountId === accountId && entry.expiresAt > current) {
        out.push({
          requestId: entry.requestId,
          status: entry.status,
          path: entry.path,
          expiresAt: entry.expiresAt
        })
      }
    }
    return out
  }

  private pruneExpired(): Effect.Effect<void> {
    const self = this
    return Effect.gen(function*() {
      const current = self.now()
      const expired: Array<PendingEntry<TResult>> = []
      for (const entry of self.pending.values()) {
        if (entry.expiresAt <= current && !entry.inFlight) {
          expired.push(entry)
        }
      }
      for (const entry of expired) {
        self.pending.delete(entry.requestId)
        self.recordHistory(entry.requestId, entry.accountId, "expired")
        yield* Deferred.succeed(entry.decisionDeferred, {
          action: "cancel",
          reason: "Interaction expired before resume"
        }).pipe(Effect.ignore)
        yield* Effect.forkDetach(Fiber.interrupt(entry.fiber)).pipe(Effect.ignore)
      }
    })
  }

  private awaitNextStep(
    doneDeferred: Deferred.Deferred<TResult>,
    pauseQueue: Queue.Queue<PausedInteractionEvent>
  ): Effect.Effect<ExecutionStepOutcome<TResult>> {
    type RaceResult =
      | { readonly _tag: "done"; readonly result: TResult }
      | { readonly _tag: "pause"; readonly pause: PausedInteractionEvent }

    const waitDone: Effect.Effect<RaceResult> = Deferred.await(doneDeferred).pipe(
      Effect.map((result): RaceResult => ({ _tag: "done", result }))
    )
    const waitPause: Effect.Effect<RaceResult> = Queue.take(pauseQueue).pipe(
      Effect.orDie,
      Effect.map((pause): RaceResult => ({ _tag: "pause", pause }))
    )

    return Effect.raceFirst(waitDone, waitPause).pipe(
      Effect.map((winner): ExecutionStepOutcome<TResult> =>
        winner._tag === "done"
          ? { kind: "completed", result: winner.result }
          : { kind: "paused", pause: winner.pause }
      )
    )
  }

  runResumable(
    accountId: string,
    body: (pause: PauseController) => Effect.Effect<TResult>,
    ttlMs?: number
  ): Effect.Effect<ExecutionStepOutcome<TResult>> {
    const self = this
    return Effect.gen(function*() {
      yield* self.pruneExpired()
      const effectiveTtl = Math.max(250, ttlMs ?? self.defaultTtlMs)
      const doneDeferred = yield* Deferred.make<TResult>()
      const pauseQueue = yield* Queue.unbounded<PausedInteractionEvent>()
      let attachedFiber: Fiber.Fiber<void, never> | undefined

      const suspendFor = (
        status: "approval-required" | "input-required",
        prefix: "apr_" | "elc_",
        invocation: PausedInvocation,
        elicitation: PausedElicitation,
        extras?: {
          readonly approvalUrl?: string | undefined
          readonly interactionId?: string | undefined
          readonly connectorActionCard?: PausedInteractionEvent["connectorActionCard"]
        }
      ): Effect.Effect<
        | { readonly ok: true; readonly decision: ResumeDecision }
        | { readonly ok: false; readonly code: string; readonly reason: string }
      > =>
        Effect.gen(function*() {
          yield* self.pruneExpired()
          if (self.pending.size >= self.maxPending) {
            return {
              ok: false as const,
              code: "capacity_exceeded",
              reason: `Maximum pending interactions (${self.maxPending}) exceeded`
            }
          }
          const requestId = `${prefix}${randomBytes(12).toString("hex")}`
          const expiresAt = self.now() + effectiveTtl
          const decisionDeferred = yield* Deferred.make<ResumeDecision>()

          const entry: PendingEntry<TResult> = {
            requestId,
            accountId,
            status,
            path: invocation.path,
            expiresAt,
            decisionDeferred,
            pauseQueue,
            doneDeferred,
            fiber: attachedFiber!,
            inFlight: false
          }
          self.pending.set(requestId, entry)

          const event: PausedInteractionEvent = {
            status,
            requestId,
            expiresAt,
            invocation,
            elicitation,
            ...(extras?.approvalUrl ? { approvalUrl: extras.approvalUrl } : {}),
            ...(extras?.interactionId ? { interactionId: extras.interactionId } : {}),
            ...(extras?.connectorActionCard ? { connectorActionCard: extras.connectorActionCard } : {})
          }
          yield* Queue.offer(pauseQueue, event)

          const waited = yield* Deferred.await(decisionDeferred).pipe(
            Effect.timeoutOption(effectiveTtl)
          )
          if (waited._tag === "None") {
            self.pending.delete(requestId)
            self.recordHistory(requestId, accountId, "expired")
            return {
              ok: false as const,
              code: "interaction_expired",
              reason: `Pending ${status} (${requestId}) expired after ${effectiveTtl}ms`
            }
          }
          return { ok: true as const, decision: waited.value }
        })

      const controller: PauseController = {
        requestApproval: (params) =>
          suspendFor(
            "approval-required",
            "apr_",
            params.invocation,
            {
              message: params.message,
              mode: "approval",
              requestedSchema: {
                type: "object",
                properties: {
                  action: { type: "string", enum: ["approve", "deny"] },
                  reason: { type: "string" }
                },
                required: ["action"]
              }
            },
            {
              approvalUrl: params.approvalUrl,
              interactionId: params.interactionId,
              connectorActionCard: params.connectorActionCard
            }
          ).pipe(
            Effect.map((res) => {
              if (!res.ok) return { approved: false as const, code: res.code, reason: res.reason }
              if (res.decision.action === "approve" || res.decision.action === "accept") {
                return { approved: true as const, decision: res.decision }
              }
              return {
                approved: false as const,
                code: "approval_denied",
                reason: res.decision.reason?.trim() || `User denied approval for '${params.invocation.path}'`
              }
            })
          ),
        requestInput: (params) =>
          suspendFor("input-required", "elc_", params.invocation, params.elicitation, {
            approvalUrl: params.approvalUrl,
            interactionId: params.interactionId
          }).pipe(
            Effect.map((res) => {
              if (!res.ok) return { accepted: false as const, code: res.code, reason: res.reason }
              if (res.decision.action === "accept" || res.decision.action === "approve") {
                return { accepted: true as const, decision: res.decision }
              }
              return {
                accepted: false as const,
                code: "input_declined",
                reason: res.decision.reason?.trim() || `User declined input request for '${params.invocation.path}'`
              }
            })
          )
      }

      const started = yield* Deferred.make<void>()
      const fiber = yield* Effect.forkDetach(
        Deferred.await(started).pipe(
          Effect.flatMap(() => body(controller)),
          Effect.flatMap((result) => Deferred.succeed(doneDeferred, result)),
          Effect.catchDefect((defect) => Deferred.die(doneDeferred, defect)),
          Effect.asVoid
        )
      )
      attachedFiber = fiber
      yield* Deferred.succeed(started, undefined)

      return yield* self.awaitNextStep(doneDeferred, pauseQueue)
    })
  }

  resume(
    accountId: string,
    requestId: string,
    decision: ResumeDecision
  ): Effect.Effect<ExecutionStepOutcome<TResult>> {
    const self = this
    return Effect.gen(function*() {
      yield* self.pruneExpired()
      const cleanId = requestId.trim()
      if (!/^(apr_|elc_)[0-9a-fA-F]+$/.test(cleanId)) {
        return {
          kind: "unavailable",
          requestId: cleanId,
          reason: "malformed",
          message: `Malformed request_id '${cleanId}'. Expected 'apr_...' or 'elc_...'.`,
          pending: self.listPendingForAccount(accountId)
        }
      }

      const entry = self.pending.get(cleanId)
      if (!entry) {
        const hist = self.history.get(cleanId)
        const reason: ResumeUnavailableReason =
          hist && hist.accountId === accountId ? hist.reason : "not-found"
        const message =
          reason === "answered"
            ? `Interaction '${cleanId}' has already been answered.`
            : reason === "expired"
              ? `Interaction '${cleanId}' expired before resume.`
              : `No active pending interaction '${cleanId}' found for this account.`
        return {
          kind: "unavailable",
          requestId: cleanId,
          reason,
          message,
          pending: self.listPendingForAccount(accountId)
        }
      }

      // Strict account isolation: never reveal existence to another account
      if (entry.accountId !== accountId) {
        return {
          kind: "unavailable",
          requestId: cleanId,
          reason: "not-found",
          message: `No active pending interaction '${cleanId}' found for this account.`,
          pending: self.listPendingForAccount(accountId)
        }
      }

      if (entry.expiresAt <= self.now()) {
        self.pending.delete(cleanId)
        self.recordHistory(cleanId, accountId, "expired")
        yield* Deferred.succeed(entry.decisionDeferred, {
          action: "cancel",
          reason: "Interaction expired"
        }).pipe(Effect.ignore)
        yield* Effect.forkDetach(Fiber.interrupt(entry.fiber)).pipe(Effect.ignore)
        return {
          kind: "unavailable",
          requestId: cleanId,
          reason: "expired",
          message: `Interaction '${cleanId}' expired before resume.`,
          pending: self.listPendingForAccount(accountId)
        }
      }

      if (entry.inFlight) {
        return { kind: "busy", requestId: cleanId }
      }

      entry.inFlight = true
      yield* Deferred.succeed(entry.decisionDeferred, decision)

      return yield* self.awaitNextStep(entry.doneDeferred, entry.pauseQueue).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            self.pending.delete(cleanId)
            self.recordHistory(cleanId, accountId, "answered")
          })
        )
      )
    })
  }
}
