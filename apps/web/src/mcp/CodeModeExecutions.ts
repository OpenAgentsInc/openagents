import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { Config, Context, Deferred, Effect, Fiber, Layer, Option, Queue, Redacted, Schema } from "effect"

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
  decision: ResumeDecisionSchema,
  continuation_token: Schema.optional(Schema.String)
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
  readonly continuationToken?: string | undefined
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
    ttlMs?: number,
    options?: {
      readonly mintContinuationToken?:
        | ((pause: Omit<PausedInteractionEvent, "continuationToken">) => string | undefined)
        | undefined
    }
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

          const baseEvent: Omit<PausedInteractionEvent, "continuationToken"> = {
            status,
            requestId,
            expiresAt,
            invocation,
            elicitation,
            ...(extras?.approvalUrl ? { approvalUrl: extras.approvalUrl } : {}),
            ...(extras?.interactionId ? { interactionId: extras.interactionId } : {}),
            ...(extras?.connectorActionCard ? { connectorActionCard: extras.connectorActionCard } : {})
          }
          const mintedToken = options?.mintContinuationToken?.(baseEvent)
          const event: PausedInteractionEvent =
            mintedToken !== undefined
              ? { ...baseEvent, continuationToken: mintedToken }
              : baseEvent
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

// ---------------------------------------------------------------------------
// `Redacted`-Signed Code-Mode Continuations (`#14926` / `VAI-06`)
// ---------------------------------------------------------------------------

export const DEFAULT_CONTINUATION_CLOCK_SKEW_CEILING_MS = 60_000
const MAX_CONSUMED_CONTINUATION_NONCES = 1_024

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Recursive sorted-key canonical JSON serializer so HMAC-SHA256 digests are invariant
 * to object property insertion order across JavaScript runtimes and workers.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value)
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) : "null"
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => (item === undefined ? "null" : canonicalJson(item)))
    return `[${items.join(",")}]`
  }
  if (isPlainJsonObject(value)) {
    const sortedKeys = Object.keys(value).sort()
    const pairs: Array<string> = []
    for (const k of sortedKeys) {
      const v = value[k]
      if (v === undefined) continue
      pairs.push(`${JSON.stringify(k)}:${canonicalJson(v)}`)
    }
    return `{${pairs.join(",")}}`
  }
  return "null"
}

export function computeCanonicalArgsDigest(rawArgs: unknown): string {
  return createHash("sha256").update(canonicalJson(rawArgs ?? {})).digest("hex").slice(0, 32)
}

export const RecordedCodeModeToolStepSchema = Schema.Struct({
  path: Schema.String,
  argsDigest: Schema.String,
  result: Schema.Union([
    Schema.Struct({
      ok: Schema.Literal(true),
      value: Schema.Unknown
    }),
    Schema.Struct({
      ok: Schema.Literal(false),
      error: Schema.Struct({
        code: Schema.String,
        kind: Schema.Literals(["UnknownTool", "ToolFailure", "ToolCallLimitExceeded"]),
        message: Schema.String,
        suggestions: Schema.optional(Schema.Array(Schema.String))
      })
    })
  ]),
  callLogEntry: Schema.Struct({
    path: Schema.String,
    ok: Schema.Boolean,
    durationMs: Schema.Number,
    error: Schema.optional(Schema.String)
  })
})
export type RecordedCodeModeToolStep = typeof RecordedCodeModeToolStepSchema.Type

export const CodeModeContinuationPayloadSchema = Schema.Struct({
  v: Schema.Literal(1),
  nonce: Schema.String,
  accountId: Schema.String,
  requestId: Schema.String,
  issuedAtMs: Schema.Number,
  expiresAtMs: Schema.Number,
  code: Schema.String,
  projectId: Schema.optional(Schema.String),
  timeoutMs: Schema.Number,
  maxSteps: Schema.optional(Schema.Number),
  maxToolCalls: Schema.Number,
  requireApprovalForWrites: Schema.optional(Schema.Boolean),
  pendingStatus: Schema.Literals(["approval-required", "input-required"]),
  pendingPath: Schema.String,
  pendingRequestState: Schema.optional(Schema.String),
  priorToolResults: Schema.Array(RecordedCodeModeToolStepSchema),
  answeredDecisions: Schema.Array(ResumeDecisionSchema)
})
export type CodeModeContinuationPayload = typeof CodeModeContinuationPayloadSchema.Type

const decodeContinuationPayloadFromJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(CodeModeContinuationPayloadSchema)
)

export type SignCodeModeContinuationInput = Omit<
  CodeModeContinuationPayload,
  "v" | "nonce" | "issuedAtMs"
>

export type VerifyCodeModeContinuationResult =
  | { readonly ok: true; readonly payload: CodeModeContinuationPayload }
  | {
      readonly ok: false
      readonly reason: ResumeUnavailableReason
      readonly message: string
    }

export interface CodeModeContinuationSignerApi {
  readonly signContinuation: (input: SignCodeModeContinuationInput) => string
  readonly verifyContinuation: (
    token: string,
    options: {
      readonly accountId: string
      readonly expectedRequestId: string
      readonly consumeNonce?: boolean | undefined
    }
  ) => VerifyCodeModeContinuationResult
}

export interface MakeCodeModeContinuationSignerOptions {
  readonly secret: Redacted.Redacted<string>
  readonly secondarySecret?: Redacted.Redacted<string> | undefined
  readonly now?: (() => number) | undefined
  readonly clockSkewCeilingMs?: number | undefined
}

function computeContinuationHmacHex(
  secret: Redacted.Redacted<string>,
  canonicalBody: string
): string {
  return createHmac("sha256", Redacted.value(secret))
    .update("openagents.codemode.continuation.v1:")
    .update(canonicalBody)
    .digest("hex")
}

function verifyHexHmacTimingSafe(expectedHex: string, candidateHex: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(candidateHex) || expectedHex.length !== 64) {
    return false
  }
  const expectedBuf = Buffer.from(expectedHex, "hex")
  const candidateBuf = Buffer.from(candidateHex, "hex")
  if (expectedBuf.length !== candidateBuf.length) {
    return false
  }
  return timingSafeEqual(expectedBuf, candidateBuf)
}

export function makeCodeModeContinuationSigner(
  options: MakeCodeModeContinuationSignerOptions
): CodeModeContinuationSignerApi {
  const now = options.now ?? (() => Date.now())
  const skewCeilingMs = Math.max(
    0,
    options.clockSkewCeilingMs ?? DEFAULT_CONTINUATION_CLOCK_SKEW_CEILING_MS
  )
  const consumedNonces = new Map<string, number>()

  const pruneConsumed = (currentMs: number): void => {
    for (const [nonce, exp] of consumedNonces.entries()) {
      if (exp <= currentMs) {
        consumedNonces.delete(nonce)
      }
    }
    while (consumedNonces.size > MAX_CONSUMED_CONTINUATION_NONCES) {
      const oldest = consumedNonces.keys().next().value
      if (oldest === undefined) break
      consumedNonces.delete(oldest)
    }
  }

  return {
    signContinuation: (input) => {
      const issuedAtMs = now()
      const payload: CodeModeContinuationPayload = {
        v: 1,
        nonce: randomBytes(16).toString("hex"),
        issuedAtMs,
        ...input
      }
      const canonical = canonicalJson(payload)
      const encodedPayload = Buffer.from(canonical, "utf8").toString("base64url")
      const sigHex = computeContinuationHmacHex(options.secret, canonical)
      return `cmct1.${encodedPayload}.${sigHex}`
    },

    verifyContinuation: (token, verifyOpts) => {
      const trimmed = token.trim()
      const parts = trimmed.split(".")
      if (parts.length !== 3 || parts[0] !== "cmct1") {
        return {
          ok: false,
          reason: "malformed",
          message: "Malformed continuation_token envelope."
        }
      }

      let rawJson: string
      try {
        rawJson = Buffer.from(parts[1]!, "base64url").toString("utf8")
      } catch {
        return {
          ok: false,
          reason: "malformed",
          message: "Invalid base64url encoding in continuation_token."
        }
      }

      const decoded = decodeContinuationPayloadFromJson(rawJson)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          reason: "malformed",
          message: "Malformed continuation_token payload schema."
        }
      }

      const payload = decoded.value
      const canonical = canonicalJson(payload)
      const candidateSig = parts[2]!
      const primaryExpected = computeContinuationHmacHex(options.secret, canonical)
      const validPrimary = verifyHexHmacTimingSafe(primaryExpected, candidateSig)
      const validSecondary =
        !validPrimary && options.secondarySecret !== undefined
          ? verifyHexHmacTimingSafe(
              computeContinuationHmacHex(options.secondarySecret, canonical),
              candidateSig
            )
          : false

      if (!validPrimary && !validSecondary) {
        return {
          ok: false,
          reason: "malformed",
          message: "Invalid continuation_token HMAC signature."
        }
      }

      if (payload.requestId !== verifyOpts.expectedRequestId.trim()) {
        return {
          ok: false,
          reason: "malformed",
          message: `continuation_token request_id mismatch for '${verifyOpts.expectedRequestId}'.`
        }
      }

      // Enforce strict cross-account isolation before revealing state or expiry
      if (payload.accountId !== verifyOpts.accountId) {
        return {
          ok: false,
          reason: "not-found",
          message: `No active pending interaction '${verifyOpts.expectedRequestId}' found for this account.`
        }
      }

      const currentMs = now()
      if (payload.issuedAtMs > currentMs + skewCeilingMs) {
        return {
          ok: false,
          reason: "malformed",
          message: "Continuation token issuedAt exceeds clock skew ceiling."
        }
      }

      if (payload.expiresAtMs <= currentMs) {
        return {
          ok: false,
          reason: "expired",
          message: `Interaction '${verifyOpts.expectedRequestId}' expired before resume.`
        }
      }

      pruneConsumed(currentMs)
      if (consumedNonces.has(payload.nonce)) {
        return {
          ok: false,
          reason: "answered",
          message: `Interaction '${verifyOpts.expectedRequestId}' has already been answered.`
        }
      }
      if (verifyOpts.consumeNonce !== false) {
        consumedNonces.set(payload.nonce, payload.expiresAtMs)
      }

      return { ok: true, payload }
    }
  }
}

const optNonEmptyRedacted = (
  envName: string
): Config.Config<Option.Option<Redacted.Redacted<string>>> =>
  Config.option(Config.Redacted(envName)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (r) => {
        const trimmed = Redacted.value(r).trim()
        return trimmed.length > 0 ? Option.some(Redacted.make(trimmed)) : Option.none()
      })
    )
  )

export const resolveContinuationSignerFromEnvEffect: Effect.Effect<CodeModeContinuationSignerApi> =
  Effect.gen(function* () {
    const explicitKey = yield* optNonEmptyRedacted("OA_CODE_MODE_CONTINUATION_KEY").pipe(
      Effect.orElseSucceed(() => Option.none<Redacted.Redacted<string>>())
    )
    const fallbackSessionKey =
      explicitKey._tag === "Some"
        ? explicitKey
        : yield* optNonEmptyRedacted("SESSION_SECRET").pipe(
            Effect.orElseSucceed(() => Option.none<Redacted.Redacted<string>>())
          )
    const secret =
      fallbackSessionKey._tag === "Some"
        ? fallbackSessionKey.value
        : Redacted.make(randomBytes(32).toString("hex"))
    return makeCodeModeContinuationSigner({ secret })
  })

export class CodeModeContinuationSigner extends Context.Service<
  CodeModeContinuationSigner,
  CodeModeContinuationSignerApi
>()("openagents/mcp/CodeModeContinuationSigner") {
  static readonly layer = Layer.effect(
    CodeModeContinuationSigner,
    resolveContinuationSignerFromEnvEffect
  )

  static makeLayer(
    options: MakeCodeModeContinuationSignerOptions
  ): Layer.Layer<CodeModeContinuationSigner> {
    return Layer.sync(CodeModeContinuationSigner, () =>
      makeCodeModeContinuationSigner(options)
    )
  }
}
