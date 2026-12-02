import { Effect } from "effect"
import {
  checkSideEffectDuplicate,
  computeSideEffectArgsHash,
  computeSideEffectIdempotencyKey,
  createSideEffectIntent,
  createSideEffectReceipt,
  encodeSideEffectIntentForTurnEvent,
  encodeSideEffectReceiptForTurnEvent,
  makeDeterministicToolCallId,
  reconcileSideEffects,
  type SideEffectReceiptEvent,
  type SideEffectTarget
} from "@openagentsinc/shared/side-effect-outbox.ts"
import { loadAllConversationEvents, type SessionEventStoreApi } from "./SessionEventStore.ts"

export class SideEffectBlockedError {
  readonly _tag = "SideEffectBlockedError" as const
  readonly status = 409 as const
  readonly code: "side_effect_already_committed" | "side_effect_unknown_in_flight"
  readonly state: "committed" | "unknown_in_flight"
  readonly idempotencyKey: string
  readonly toolName: string
  readonly argsHash: string
  readonly message: string
  readonly receipt?: SideEffectReceiptEvent | undefined

  constructor(opts: {
    readonly code: "side_effect_already_committed" | "side_effect_unknown_in_flight"
    readonly state: "committed" | "unknown_in_flight"
    readonly idempotencyKey: string
    readonly toolName: string
    readonly argsHash: string
    readonly message: string
    readonly receipt?: SideEffectReceiptEvent | undefined
  }) {
    this.code = opts.code
    this.state = opts.state
    this.idempotencyKey = opts.idempotencyKey
    this.toolName = opts.toolName
    this.argsHash = opts.argsHash
    this.message = opts.message
    if (opts.receipt !== undefined) {
      this.receipt = opts.receipt
    }
  }
}

export interface TurnSideEffectContext {
  readonly accountId: string
  readonly conversationId: string
  readonly turnId: string
  readonly toolCallId?: string | undefined
  readonly idempotencyKey?: string | undefined
  readonly verifiedRetry?: boolean | undefined
  readonly confirmationToken?: string | undefined
  readonly compute?: "cloud" | "local" | "sandbox" | undefined
  readonly model?: string | undefined
  readonly sourceDevice?: string | undefined
  readonly workspace?: string | undefined
}

export interface SideEffectReceiptMetadata {
  readonly status?: "committed" | "failed" | undefined
  readonly externalId?: string | undefined
  readonly commitSha?: string | undefined
  readonly httpStatus?: number | undefined
  readonly error?: string | undefined
}

export const extractSideEffectMetadataFromObject = (
  raw: unknown
): { readonly externalId?: string | undefined; readonly commitSha?: string | undefined } => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {}
  const rec = raw as Record<string, unknown>
  const pickString = (...keys: ReadonlyArray<string>): string | undefined => {
    for (const key of keys) {
      const val = rec[key]
      if (typeof val === "string" && val.trim().length > 0) return val.trim()
      if (typeof val === "number" && Number.isFinite(val)) return String(val)
    }
    return undefined
  }
  const externalId = pickString("externalId", "id", "requestId", "execId", "prNumber", "url", "html_url")
  const commitSha = pickString("commitSha", "sha", "headSha")
  return {
    ...(externalId !== undefined ? { externalId } : {}),
    ...(commitSha !== undefined ? { commitSha } : {})
  }
}

/**
 * Executes a turn-scoped mutating external side effect behind the durable
 * `turnEvents` intent/receipt outbox:
 *   1. Reconciles existing `turnEvents` for `(accountId, conversationId, turnId)`.
 *   2. Rejects duplicate dispatches of `committed` or unverified `unknown_in_flight` calls
 *      with `SideEffectBlockedError` (HTTP 409) BEFORE invoking `execute`.
 *   3. Persists `side_effect_intent` into `turnEvents` BEFORE dispatching `execute`.
 *   4. Invokes `execute(idempotencyKey)` so the caller forwards `Idempotency-Key`.
 *   5. Immediately persists `side_effect_receipt` (`committed` | `failed`) into `turnEvents`.
 */
export const executeWithSideEffectOutbox = <A, E>(
  store: Pick<SessionEventStoreApi, "appendEvent" | "listEvents">,
  opts: {
    readonly ctx: TurnSideEffectContext
    readonly target: SideEffectTarget
    readonly toolName: string
    readonly args: unknown
    readonly summary?: string | undefined
    readonly execute: (idempotencyKey: string) => Effect.Effect<A, E>
    readonly extractReceipt?: ((value: A) => SideEffectReceiptMetadata) | undefined
    readonly extractError?: ((error: E) => { readonly httpStatus?: number | undefined; readonly error: string }) | undefined
  }
): Effect.Effect<A, E | SideEffectBlockedError> =>
  Effect.gen(function*() {
    const { ctx } = opts
    const argsHash = computeSideEffectArgsHash(opts.args)
    const toolCallId =
      ctx.toolCallId && ctx.toolCallId.trim().length > 0
        ? ctx.toolCallId.trim()
        : makeDeterministicToolCallId(opts.target, opts.toolName, argsHash)
    const idempotencyKey =
      ctx.idempotencyKey && ctx.idempotencyKey.trim().length > 0
        ? ctx.idempotencyKey.trim()
        : computeSideEffectIdempotencyKey(ctx.turnId, toolCallId)

    const priorEvents = yield* loadAllConversationEvents(
      store,
      ctx.accountId,
      ctx.conversationId
    ).pipe(Effect.orElseSucceed(() => []))
    const ledger = reconcileSideEffects(priorEvents, { turnId: ctx.turnId })

    const decision = checkSideEffectDuplicate(ledger, {
      idempotencyKey,
      target: opts.target,
      toolName: opts.toolName,
      argsHash,
      verifiedRetry: ctx.verifiedRetry,
      confirmationToken: ctx.confirmationToken
    })

    if (!decision.allowed) {
      return yield* Effect.fail(
        new SideEffectBlockedError({
          code: decision.code,
          state: decision.state,
          idempotencyKey: decision.entry.idempotencyKey,
          toolName: decision.entry.toolName,
          argsHash: decision.entry.argsHash,
          message: decision.message,
          ...(decision.receipt !== undefined ? { receipt: decision.receipt } : {})
        })
      )
    }

    const intent = createSideEffectIntent({
      turnId: ctx.turnId,
      toolCallId,
      idempotencyKey,
      target: opts.target,
      toolName: opts.toolName,
      argsHash,
      ...(opts.summary !== undefined ? { summary: opts.summary } : {})
    })

    yield* store
      .appendEvent(ctx.accountId, {
        conversation: ctx.conversationId,
        turn: ctx.turnId,
        event: encodeSideEffectIntentForTurnEvent(intent),
        compute: ctx.compute ?? "sandbox",
        model: ctx.model,
        costMsat: 0,
        sourceDevice: ctx.sourceDevice ?? "control_plane",
        workspace: ctx.workspace
      })
      .pipe(Effect.ignore)

    const outcome = yield* opts.execute(idempotencyKey).pipe(Effect.result)

    if (outcome._tag === "Success") {
      const meta = opts.extractReceipt ? opts.extractReceipt(outcome.success) : {}
      const receipt = createSideEffectReceipt({
        idempotencyKey,
        turnId: ctx.turnId,
        toolCallId,
        status: meta.status ?? "committed",
        ...(meta.externalId !== undefined ? { externalId: meta.externalId } : {}),
        ...(meta.commitSha !== undefined ? { commitSha: meta.commitSha } : {}),
        ...(meta.httpStatus !== undefined ? { httpStatus: meta.httpStatus } : {}),
        ...(meta.error !== undefined ? { error: meta.error } : {})
      })
      yield* store
        .appendEvent(ctx.accountId, {
          conversation: ctx.conversationId,
          turn: ctx.turnId,
          event: encodeSideEffectReceiptForTurnEvent(receipt),
          compute: ctx.compute ?? "sandbox",
          model: ctx.model,
          costMsat: 0,
          sourceDevice: ctx.sourceDevice ?? "control_plane",
          workspace: ctx.workspace
        })
        .pipe(Effect.ignore)
      return outcome.success
    }

    const errMeta = opts.extractError
      ? opts.extractError(outcome.failure)
      : {
          httpStatus:
            typeof outcome.failure === "object" &&
            outcome.failure !== null &&
            typeof (outcome.failure as Record<string, unknown>)["status"] === "number"
              ? ((outcome.failure as Record<string, unknown>)["status"] as number)
              : undefined,
          error:
            typeof outcome.failure === "object" &&
            outcome.failure !== null &&
            typeof (outcome.failure as Record<string, unknown>)["message"] === "string"
              ? ((outcome.failure as Record<string, unknown>)["message"] as string)
              : String(outcome.failure)
        }
    const failReceipt = createSideEffectReceipt({
      idempotencyKey,
      turnId: ctx.turnId,
      toolCallId,
      status: "failed",
      ...(errMeta.httpStatus !== undefined ? { httpStatus: errMeta.httpStatus } : {}),
      error: errMeta.error
    })
    yield* store
      .appendEvent(ctx.accountId, {
        conversation: ctx.conversationId,
        turn: ctx.turnId,
        event: encodeSideEffectReceiptForTurnEvent(failReceipt),
        compute: ctx.compute ?? "sandbox",
        model: ctx.model,
        costMsat: 0,
        sourceDevice: ctx.sourceDevice ?? "control_plane",
        workspace: ctx.workspace
      })
      .pipe(Effect.ignore)
    return yield* Effect.fail(outcome.failure)
  })
