// Effect v4.2.0 Promise Ledger Service for OpenAgents Company-Aligned Operators (Phase O1 #14563).
import { randomUUID } from "node:crypto"
import {
  Clock,
  Context,
  Duration,
  Effect,
  FiberMap,
  Layer,
  Option,
  Ref,
  Schedule,
  Schema,
  Semaphore
} from "effect"
import { GoalSpec } from "@openagentsinc/shared/goal-verification.ts"
import { recordNonFatalErrorEffect } from "@openagentsinc/shared/error-format.ts"
import {
  DEFAULT_PROMISE_MAX_FOLLOW_UPS,
  OperatorRoleError,
  PROMISE_BACKOFF_DELAYS_MS,
  type CreateOperatorPromiseRequest,
  type OperatorPromiseRecord,
  type PromiseStatus
} from "@openagentsinc/shared/operator-roles.ts"
import { GoalVerifier, type GoalVerifierApi } from "./GoalVerifier.ts"
import { InteractionService, type InteractionServiceApi } from "./InteractionService.ts"

const ACTIVE_PROMISE_STATUSES = new Set<PromiseStatus>([
  "open",
  "waiting_on_human",
  "waiting_on_operator",
  "waiting_on_external"
])

export const computePromiseBackoffDelayMs = (followUpIndex: number): number => {
  const clamped = Math.max(0, Math.min(PROMISE_BACKOFF_DELAYS_MS.length - 1, Math.floor(followUpIndex)))
  return PROMISE_BACKOFF_DELAYS_MS[clamped] ?? PROMISE_BACKOFF_DELAYS_MS[PROMISE_BACKOFF_DELAYS_MS.length - 1]
}

export interface PromiseClosureCheckResult {
  readonly verified: boolean
  readonly evidenceRef?: string | undefined
}

export type PromiseClosureVerifier = (
  promise: OperatorPromiseRecord
) => Effect.Effect<PromiseClosureCheckResult>

export interface PromiseFollowUpInteractionReceipt {
  readonly interactionId: string
  readonly promiseId: string
  readonly operatorId: string
  readonly teamId: string
  readonly kind: "nudge" | "missed_escalation"
  readonly followUpNumber: number
  readonly message: string
  readonly nextFollowUpAtMs: number
  readonly emittedAtMs: number
}

export interface PromiseSweepSummary {
  readonly scanned: number
  readonly verifiedDone: number
  readonly nudged: number
  readonly escalatedMissed: number
  readonly receipts: ReadonlyArray<PromiseFollowUpInteractionReceipt>
}

export interface PromiseLedgerServiceOptions {
  readonly closureVerifier?: PromiseClosureVerifier | undefined
  readonly goalVerifier?: GoalVerifierApi | undefined
  readonly interactionService?: InteractionServiceApi | undefined
  readonly resolveProjectIdForTeam?: ((teamId: string, operatorId: string) => Option.Option<string>) | undefined
  readonly defaultAccountId?: string | undefined
}

export interface PromiseLedgerServiceApi {
  readonly createPromise: (
    teamId: string,
    input: CreateOperatorPromiseRequest
  ) => Effect.Effect<OperatorPromiseRecord, OperatorRoleError>
  readonly listPromises: (
    teamId: string,
    opts?: {
      readonly operatorId?: string | undefined
      readonly status?: PromiseStatus | undefined
    }
  ) => Effect.Effect<ReadonlyArray<OperatorPromiseRecord>>
  readonly getPromise: (
    teamId: string,
    promiseId: string
  ) => Effect.Effect<OperatorPromiseRecord, OperatorRoleError>
  readonly verifyPromise: (
    teamId: string,
    promiseId: string,
    closedEvidenceRef: string
  ) => Effect.Effect<OperatorPromiseRecord, OperatorRoleError>
  readonly snoozePromise: (
    teamId: string,
    promiseId: string,
    snoozeMs: number
  ) => Effect.Effect<OperatorPromiseRecord, OperatorRoleError>
  readonly cancelPromise: (
    teamId: string,
    promiseId: string
  ) => Effect.Effect<OperatorPromiseRecord, OperatorRoleError>
  readonly sweepDuePromises: (
    teamId?: string | undefined
  ) => Effect.Effect<PromiseSweepSummary, OperatorRoleError>
  readonly listFollowUpReceipts: (
    teamId: string,
    promiseId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<PromiseFollowUpInteractionReceipt>>
  readonly startFollowUpLoop: (teamId: string) => Effect.Effect<void>
  readonly stopFollowUpLoop: (teamId: string) => Effect.Effect<void>
}

const decodeGoalSpecFromJson = Schema.decodeUnknownEffect(Schema.fromJsonString(GoalSpec))

export class PromiseLedgerService extends Context.Service<
  PromiseLedgerService,
  PromiseLedgerServiceApi
>()("openagents/PromiseLedgerService") {
  static readonly makeLayer = (
    opts: PromiseLedgerServiceOptions = {}
  ): Layer.Layer<PromiseLedgerService> =>
    Layer.effect(
      PromiseLedgerService,
      Effect.gen(function*() {
        const goalVerifierOpt = opts.goalVerifier
          ? Option.some(opts.goalVerifier)
          : yield* Effect.serviceOption(GoalVerifier)
        const interactionOpt = opts.interactionService
          ? Option.some(opts.interactionService)
          : yield* Effect.serviceOption(InteractionService)

        const promisesRef = yield* Ref.make<ReadonlyMap<string, OperatorPromiseRecord>>(new Map())
        const receiptsRef = yield* Ref.make<ReadonlyArray<PromiseFollowUpInteractionReceipt>>([])
        const writeLock = yield* Semaphore.make(1)
        const fibers = yield* FiberMap.make<string, unknown, never>()

        const checkClosureWithGoalVerifier = Effect.fn(
          "PromiseLedgerService.checkClosureWithGoalVerifier"
        )(function*(promise: OperatorPromiseRecord, nowMs: number) {
          if (opts.closureVerifier) {
            return yield* opts.closureVerifier(promise)
          }
          if (!promise.verificationSpec || Option.isNone(goalVerifierOpt)) {
            return { verified: false } as PromiseClosureCheckResult
          }
          const parsedOpt = yield* decodeGoalSpecFromJson(promise.verificationSpec).pipe(
            Effect.map(Option.some),
            Effect.catch(() => Effect.succeed(Option.none<GoalSpec>()))
          )
          if (Option.isNone(parsedOpt)) {
            return { verified: false } as PromiseClosureCheckResult
          }
          const report = yield* goalVerifierOpt.value.verify({
            spec: parsedOpt.value,
            iteration: 1,
            assistantReply: promise.outcomeDefinition,
            turnEvents: [],
            nowMs
          })
          if (report.passed) {
            return {
              verified: true,
              evidenceRef: `goal_verifier:${report.goalId}:${report.status}`
            } as PromiseClosureCheckResult
          }
          return { verified: false } as PromiseClosureCheckResult
        })

        const emitFollowUpInteraction = Effect.fn("PromiseLedgerService.emitFollowUpInteraction")(
          function*(
            promise: OperatorPromiseRecord,
            kind: "nudge" | "missed_escalation",
            followUpNumber: number,
            nextFollowUpAtMs: number,
            nowMs: number
          ) {
            const message =
              kind === "nudge"
                ? `Quick check on "${promise.title}" (${promise.promiseId}) — still waiting on ${promise.promisedToLabel} before closing.`
                : `Escalating "${promise.title}" (${promise.promiseId}) after ${promise.maxFollowUps} follow-ups; marked missed for manager review.`
            let interactionId = `ixn_${randomUUID().replace(/-/g, "").slice(0, 12)}`
            const projectIdOpt = opts.resolveProjectIdForTeam
              ? opts.resolveProjectIdForTeam(promise.teamId, promise.operatorId)
              : Option.none<string>()
            if (Option.isSome(interactionOpt) && Option.isSome(projectIdOpt)) {
              const created = yield* interactionOpt.value
                .createInteraction(opts.defaultAccountId ?? "system:operator", projectIdOpt.value, {
                  kind: kind === "nudge" ? "question" : "escalation",
                  title:
                    kind === "nudge"
                      ? `Promise follow-up: ${promise.title}`
                      : `Missed promise escalation: ${promise.title}`,
                  bodyMarkdown: message,
                  targetKind: "project",
                  targetId: projectIdOpt.value,
                  allowFreeform: true
                })
                .pipe(
                  Effect.map((res) => Option.some(res.interaction.interactionId)),
                  Effect.catch((err) =>
                    recordNonFatalErrorEffect(
                      "PromiseLedgerService.emitFollowUpInteraction",
                      err
                    ).pipe(Effect.as(Option.none<string>()))
                  )
                )
              if (Option.isSome(created)) {
                interactionId = created.value
              }
            }
            const receipt: PromiseFollowUpInteractionReceipt = {
              interactionId,
              promiseId: promise.promiseId,
              operatorId: promise.operatorId,
              teamId: promise.teamId,
              kind,
              followUpNumber,
              message,
              nextFollowUpAtMs,
              emittedAtMs: nowMs
            }
            yield* Ref.update(receiptsRef, (items) => [...items, receipt])
            return receipt
          }
        )

        const createPromise = Effect.fn("PromiseLedgerService.createPromise")(function*(
          teamId: string,
          input: CreateOperatorPromiseRequest
        ) {
          const cleanTeamId = teamId.trim()
          const cleanOperatorId = input.operatorId.trim()
          const cleanTitle = input.title.trim()
          if (!cleanTeamId || !cleanOperatorId || !cleanTitle) {
            return yield* Effect.fail(
              new OperatorRoleError({
                code: "invalid_payload",
                status: 400,
                message: "Promise requires teamId, operatorId, and non-empty title."
              })
            )
          }
          const nowMs = yield* Clock.currentTimeMillis
          const maxFollowUps = Math.max(
            1,
            Math.min(10, Math.floor(input.maxFollowUps ?? DEFAULT_PROMISE_MAX_FOLLOW_UPS))
          )
          const dueAtMs = Number.isFinite(input.dueAtMs) ? input.dueAtMs : nowMs + PROMISE_BACKOFF_DELAYS_MS[0]
          const nextFollowUpAtMs =
            input.nextFollowUpAtMs !== undefined && Number.isFinite(input.nextFollowUpAtMs)
              ? input.nextFollowUpAtMs
              : dueAtMs
          const record: OperatorPromiseRecord = {
            promiseId: `prm_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
            operatorId: cleanOperatorId,
            teamId: cleanTeamId,
            title: cleanTitle,
            outcomeDefinition: input.outcomeDefinition.trim() || cleanTitle,
            ...(input.verificationSpec ? { verificationSpec: input.verificationSpec } : {}),
            sourceSurface: input.sourceSurface,
            sourceThreadRef: input.sourceThreadRef.trim(),
            promisedToLabel: input.promisedToLabel.trim() || "team",
            ...(input.blockingHumanSlackUserId
              ? { blockingHumanSlackUserId: input.blockingHumanSlackUserId }
              : {}),
            ...(input.linkedWorkItemId ? { linkedWorkItemId: input.linkedWorkItemId } : {}),
            ...(input.linkedSessionId ? { linkedSessionId: input.linkedSessionId } : {}),
            status: input.status ?? "open",
            dueAtMs,
            nextFollowUpAtMs,
            followUpCount: 0,
            maxFollowUps,
            createdMs: nowMs,
            updatedMs: nowMs
          }
          return yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              yield* Ref.update(promisesRef, (current) => {
                const next = new Map(current)
                next.set(record.promiseId, record)
                return next
              })
              yield* Effect.logInfo("Created operator promise").pipe(
                Effect.annotateLogs({
                  teamId: cleanTeamId,
                  operatorId: cleanOperatorId,
                  promiseId: record.promiseId
                })
              )
              return record
            })
          )
        })

        const listPromises = Effect.fn("PromiseLedgerService.listPromises")(function*(
          teamId: string,
          filter?: {
            readonly operatorId?: string | undefined
            readonly status?: PromiseStatus | undefined
          }
        ) {
          const all = yield* Ref.get(promisesRef)
          return [...all.values()]
            .filter(
              (p) =>
                p.teamId === teamId &&
                (!filter?.operatorId || p.operatorId === filter.operatorId) &&
                (!filter?.status || p.status === filter.status)
            )
            .sort((a, b) => a.dueAtMs - b.dueAtMs)
        })

        const getPromise = Effect.fn("PromiseLedgerService.getPromise")(function*(
          teamId: string,
          promiseId: string
        ) {
          const all = yield* Ref.get(promisesRef)
          const found = all.get(promiseId)
          if (!found || found.teamId !== teamId) {
            return yield* Effect.fail(
              new OperatorRoleError({
                code: "not_found",
                status: 404,
                message: `Promise ${promiseId} not found for team ${teamId}.`
              })
            )
          }
          return found
        })

        const verifyPromise = Effect.fn("PromiseLedgerService.verifyPromise")(function*(
          teamId: string,
          promiseId: string,
          closedEvidenceRef: string
        ) {
          const cleanRef = closedEvidenceRef.trim()
          if (cleanRef.length === 0) {
            return yield* Effect.fail(
              new OperatorRoleError({
                code: "invalid_payload",
                status: 400,
                message: "closedEvidenceRef must be non-empty when verifying a promise."
              })
            )
          }
          const nowMs = yield* Clock.currentTimeMillis
          return yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const existing = yield* getPromise(teamId, promiseId)
              const updated: OperatorPromiseRecord = {
                ...existing,
                status: "verified_done",
                closedEvidenceRef: cleanRef,
                updatedMs: nowMs
              }
              yield* Ref.update(promisesRef, (current) => {
                const next = new Map(current)
                next.set(promiseId, updated)
                return next
              })
              yield* Effect.logInfo("Verified operator promise done").pipe(
                Effect.annotateLogs({
                  teamId,
                  operatorId: existing.operatorId,
                  promiseId
                })
              )
              return updated
            })
          )
        })

        const snoozePromise = Effect.fn("PromiseLedgerService.snoozePromise")(function*(
          teamId: string,
          promiseId: string,
          snoozeMs: number
        ) {
          if (!Number.isFinite(snoozeMs) || snoozeMs <= 0) {
            return yield* Effect.fail(
              new OperatorRoleError({
                code: "invalid_payload",
                status: 400,
                message: "snoozeMs must be a positive number."
              })
            )
          }
          const nowMs = yield* Clock.currentTimeMillis
          return yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const existing = yield* getPromise(teamId, promiseId)
              const updated: OperatorPromiseRecord = {
                ...existing,
                nextFollowUpAtMs: Math.max(nowMs, existing.nextFollowUpAtMs) + Math.floor(snoozeMs),
                updatedMs: nowMs
              }
              yield* Ref.update(promisesRef, (current) => {
                const next = new Map(current)
                next.set(promiseId, updated)
                return next
              })
              return updated
            })
          )
        })

        const cancelPromise = Effect.fn("PromiseLedgerService.cancelPromise")(function*(
          teamId: string,
          promiseId: string
        ) {
          const nowMs = yield* Clock.currentTimeMillis
          return yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const existing = yield* getPromise(teamId, promiseId)
              const updated: OperatorPromiseRecord = {
                ...existing,
                status: "cancelled",
                updatedMs: nowMs
              }
              yield* Ref.update(promisesRef, (current) => {
                const next = new Map(current)
                next.set(promiseId, updated)
                return next
              })
              return updated
            })
          )
        })

        const sweepDuePromises = Effect.fn("PromiseLedgerService.sweepDuePromises")(function*(
          teamId?: string | undefined
        ) {
          const nowMs = yield* Clock.currentTimeMillis
          return yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const snapshot = yield* Ref.get(promisesRef)
              const due = [...snapshot.values()].filter(
                (p) =>
                  (!teamId || p.teamId === teamId) &&
                  ACTIVE_PROMISE_STATUSES.has(p.status) &&
                  p.nextFollowUpAtMs <= nowMs
              )
              let verifiedDone = 0
              let nudged = 0
              let escalatedMissed = 0
              const emitted: Array<PromiseFollowUpInteractionReceipt> = []

              for (const promise of due) {
                // Step 1: Verify ground truth first via GoalVerifier / closure hook before nudging.
                const closure = yield* checkClosureWithGoalVerifier(promise, nowMs)
                if (closure.verified) {
                  const closed: OperatorPromiseRecord = {
                    ...promise,
                    status: "verified_done",
                    closedEvidenceRef: closure.evidenceRef ?? "goal_verifier:passed",
                    updatedMs: nowMs
                  }
                  yield* Ref.update(promisesRef, (current) => {
                    const next = new Map(current)
                    next.set(promise.promiseId, closed)
                    return next
                  })
                  verifiedDone += 1
                  continue
                }

                // Step 2: Emit calibrated follow-up with 4h -> 24h -> 72h backoff, or escalate once to missed.
                if (promise.followUpCount < promise.maxFollowUps) {
                  const delayMs = computePromiseBackoffDelayMs(promise.followUpCount)
                  const nextFollowUpAtMs = nowMs + delayMs
                  const nextCount = promise.followUpCount + 1
                  const receipt = yield* emitFollowUpInteraction(
                    promise,
                    "nudge",
                    nextCount,
                    nextFollowUpAtMs,
                    nowMs
                  )
                  emitted.push(receipt)
                  const updated: OperatorPromiseRecord = {
                    ...promise,
                    followUpCount: nextCount,
                    nextFollowUpAtMs,
                    updatedMs: nowMs
                  }
                  yield* Ref.update(promisesRef, (current) => {
                    const next = new Map(current)
                    next.set(promise.promiseId, updated)
                    return next
                  })
                  nudged += 1
                } else {
                  const receipt = yield* emitFollowUpInteraction(
                    promise,
                    "missed_escalation",
                    promise.followUpCount,
                    nowMs,
                    nowMs
                  )
                  emitted.push(receipt)
                  const updated: OperatorPromiseRecord = {
                    ...promise,
                    status: "missed",
                    updatedMs: nowMs
                  }
                  yield* Ref.update(promisesRef, (current) => {
                    const next = new Map(current)
                    next.set(promise.promiseId, updated)
                    return next
                  })
                  escalatedMissed += 1
                }
              }

              return {
                scanned: due.length,
                verifiedDone,
                nudged,
                escalatedMissed,
                receipts: emitted
              } satisfies PromiseSweepSummary
            })
          )
        })

        const listFollowUpReceipts = Effect.fn("PromiseLedgerService.listFollowUpReceipts")(
          function*(teamId: string, promiseId?: string | undefined) {
            const all = yield* Ref.get(receiptsRef)
            return all.filter(
              (r) => r.teamId === teamId && (!promiseId || r.promiseId === promiseId)
            )
          }
        )

        const startFollowUpLoop = Effect.fn("PromiseLedgerService.startFollowUpLoop")(function*(
          teamId: string
        ) {
          yield* FiberMap.run(
            fibers,
            teamId,
            sweepDuePromises(teamId).pipe(
              Effect.asVoid,
              Effect.catchTag("OperatorRoleError", (err) =>
                recordNonFatalErrorEffect("PromiseLedgerService.sweepDuePromises", err)
              ),
              Effect.repeat(Schedule.fixed(Duration.minutes(5)))
            )
          )
        })

        const stopFollowUpLoop = Effect.fn("PromiseLedgerService.stopFollowUpLoop")(function*(
          teamId: string
        ) {
          yield* FiberMap.remove(fibers, teamId)
        })

        return PromiseLedgerService.of({
          createPromise,
          listPromises,
          getPromise,
          verifyPromise,
          snoozePromise,
          cancelPromise,
          sweepDuePromises,
          listFollowUpReceipts,
          startFollowUpLoop,
          stopFollowUpLoop
        })
      })
    )

  static readonly Live = PromiseLedgerService.makeLayer()
}
