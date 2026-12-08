import {
  Clock,
  Context,
  Deferred,
  Effect,
  Layer,
  Queue,
  Ref,
  Semaphore
} from "effect"
import { recordNonFatalErrorEffect } from "@openagentsinc/shared/error-format.ts"
import {
  clampConfidenceGeneralizationScope,
  groupMemoryConflicts,
  memorySha256Hex,
  type MemoryApplicabilityPredicate,
  type MemoryFactRecord,
  type MemoryScope
} from "@openagentsinc/shared/memory-ledger.ts"
import { AttentionRoutingService } from "./AttentionRoutingService.ts"
import { InteractionService } from "./InteractionService.ts"
import {
  AMBIENT_BACKOFF_COOLDOWN_MS,
  AMBIENT_ENGAGEMENT_WINDOW_MS,
  computeAmbientBackoff,
  computeUnifiedDraftDiff,
  DEFAULT_CONSOLIDATION_PROMOTION_THRESHOLD,
  DEFAULT_HARVEST_BATCH_SIZE,
  DEFAULT_HARVEST_QUEUE_CAPACITY,
  distillDraftEditDelta,
  HUMAN_TAKEOVER_WINDOW_MS,
  ImplicitFeedbackHarvesterError,
  makeHarvestId,
  mapHarvestMemoryError,
  scanHarvestFieldsForSecrets,
  slugHarvestToken,
  stepGeneralizationScope,
  type AdjustRuleScopeInput,
  type AmbientChannelBackoffState,
  type ConsolidateWeeklyLearningsInput,
  type ContextBankCandidate,
  type GoldPreferencePair,
  type HarvestSignalReceipt,
  type ImplicitFeedbackHarvesterOptions,
  type ImplicitFeedbackRecord,
  type MemoryContradictionEscalation,
  type PromotedLearningRecord,
  type RecordActionCardFeedbackInput,
  type RecordAmbientInterjectionOutcomeInput,
  type RecordDraftEditDiffInput,
  type RecordHumanTakeoverInput,
  type WeeklyConsolidationReport
} from "./implicitFeedbackHelpers.ts"
import { MemoryLedgerStore, type MemoryLedgerStoreApi } from "./MemoryLedgerStore.ts"

export {
  AMBIENT_BACKOFF_COOLDOWN_MS,
  AMBIENT_ENGAGEMENT_WINDOW_MS,
  computeUnifiedDraftDiff,
  DEFAULT_CONSOLIDATION_PROMOTION_THRESHOLD,
  DEFAULT_HARVEST_BATCH_SIZE,
  DEFAULT_HARVEST_QUEUE_CAPACITY,
  HUMAN_TAKEOVER_WINDOW_MS,
  ImplicitFeedbackHarvesterError,
  type AdjustRuleScopeInput,
  type AmbientChannelBackoffState,
  type ConsolidateWeeklyLearningsInput,
  type ContextBankCandidate,
  type GoldPreferencePair,
  type HarvestSignalReceipt,
  type ImplicitFeedbackHarvesterOptions,
  type ImplicitFeedbackRecord,
  type MemoryContradictionEscalation,
  type PromotedLearningRecord,
  type RecordActionCardFeedbackInput,
  type RecordAmbientInterjectionOutcomeInput,
  type RecordDraftEditDiffInput,
  type RecordHumanTakeoverInput,
  type WeeklyConsolidationReport
}

export interface ImplicitFeedbackHarvesterApi {
  readonly setTeamOptIn: (teamId: string, enabled: boolean) => Effect.Effect<boolean>
  readonly isTeamOptInEnabled: (teamId: string) => Effect.Effect<boolean>
  readonly recordDraftEditDiff: (
    input: RecordDraftEditDiffInput
  ) => Effect.Effect<HarvestSignalReceipt, ImplicitFeedbackHarvesterError>
  readonly recordActionCardFeedback: (
    input: RecordActionCardFeedbackInput
  ) => Effect.Effect<HarvestSignalReceipt, ImplicitFeedbackHarvesterError>
  readonly recordHumanTakeover: (
    input: RecordHumanTakeoverInput
  ) => Effect.Effect<HarvestSignalReceipt, ImplicitFeedbackHarvesterError>
  readonly recordAmbientInterjectionOutcome: (
    input: RecordAmbientInterjectionOutcomeInput
  ) => Effect.Effect<HarvestSignalReceipt, ImplicitFeedbackHarvesterError>
  readonly consolidateWeeklyLearnings: (
    input: ConsolidateWeeklyLearningsInput
  ) => Effect.Effect<WeeklyConsolidationReport, ImplicitFeedbackHarvesterError>
  readonly adjustLearnedRuleScope: (
    input: AdjustRuleScopeInput
  ) => Effect.Effect<MemoryFactRecord, ImplicitFeedbackHarvesterError>
  readonly forgetLearnedRule: (input: {
    readonly accountId: string
    readonly scope: MemoryScope
    readonly ownerKey?: string | undefined
    readonly key: string
  }) => Effect.Effect<
    { readonly forgotten: boolean; readonly digestPrefix: string },
    ImplicitFeedbackHarvesterError
  >
  readonly flush: () => Effect.Effect<void>
  readonly listEvents: (
    teamId: string,
    operatorId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<ImplicitFeedbackRecord>>
  readonly listGoldPreferencePairs: (
    teamId: string,
    operatorId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<GoldPreferencePair>>
  readonly listContextBankCandidates: (
    teamId: string,
    operatorId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<ContextBankCandidate>>
  readonly getAmbientChannelState: (
    operatorId: string,
    channelId: string
  ) => Effect.Effect<AmbientChannelBackoffState | undefined>
}

const persistOrReviseFact = (
  memoryStore: MemoryLedgerStoreApi,
  accountId: string,
  params: {
    readonly scope: MemoryScope
    readonly ownerKey: string
    readonly key: string
    readonly text: string
    readonly sourceRef: string
    readonly predicate: MemoryApplicabilityPredicate
    readonly nowMs: number
  }
): Effect.Effect<MemoryFactRecord, ImplicitFeedbackHarvesterError> =>
  memoryStore
    .rememberFact(accountId, {
      scope: params.scope,
      ownerKey: params.ownerKey,
      key: params.key,
      text: params.text,
      sourceKind: "event",
      sourceRef: params.sourceRef,
      predicate: params.predicate,
      nowMs: params.nowMs
    })
    .pipe(
      Effect.map((receipt) => receipt.fact),
      Effect.catchTag("MemoryLedgerStoreError", (err) => {
        if (err.code === "same") {
          return memoryStore
            .reviseFact(accountId, {
              scope: params.scope,
              ownerKey: params.ownerKey,
              key: params.key,
              text: params.text,
              reason: "update",
              sourceKind: "event",
              sourceRef: params.sourceRef,
              predicate: params.predicate,
              nowMs: params.nowMs
            })
            .pipe(
              Effect.map((receipt) => receipt.fact),
              Effect.catchTag("MemoryLedgerStoreError", (revErr) => {
                if (revErr.code === "same") {
                  return memoryStore
                    .searchFacts(accountId, {
                      scope: params.scope,
                      ownerKey: params.ownerKey,
                      nowMs: params.nowMs,
                      limit: 200
                    })
                    .pipe(
                      Effect.mapError(mapHarvestMemoryError),
                      Effect.flatMap((res) => {
                        const match = res.facts.find((f) => f.fact.key === params.key)
                        return match !== undefined
                          ? Effect.succeed(match.fact)
                          : Effect.fail(mapHarvestMemoryError(revErr))
                      })
                    )
                }
                return Effect.fail(mapHarvestMemoryError(revErr))
              })
            )
        }
        return Effect.fail(mapHarvestMemoryError(err))
      })
    )

interface HarvesterState {
  readonly optedInTeams: ReadonlySet<string>
  readonly events: ReadonlyArray<ImplicitFeedbackRecord>
  readonly goldPairs: ReadonlyArray<GoldPreferencePair>
  readonly contextBankCandidates: ReadonlyArray<ContextBankCandidate>
  readonly ambientChannels: ReadonlyMap<string, AmbientChannelBackoffState>
}

type HarvestWorkItem =
  | { readonly _tag: "DraftEditDiff"; readonly eventId: string; readonly input: RecordDraftEditDiffInput }
  | { readonly _tag: "ActionCardFeedback"; readonly eventId: string; readonly input: RecordActionCardFeedbackInput }
  | { readonly _tag: "HumanTakeover"; readonly eventId: string; readonly input: RecordHumanTakeoverInput }
  | { readonly _tag: "AmbientOutcome"; readonly eventId: string; readonly input: RecordAmbientInterjectionOutcomeInput }

type HarvestQueueMessage =
  | {
      readonly _tag: "Work"
      readonly work: HarvestWorkItem
      readonly done: Deferred.Deferred<HarvestSignalReceipt, ImplicitFeedbackHarvesterError>
    }
  | {
      readonly _tag: "Flush"
      readonly done: Deferred.Deferred<void>
    }

const ambientKey = (operatorId: string, channelId: string): string =>
  `${operatorId}\0${channelId}`

export class ImplicitFeedbackHarvesterService extends Context.Service<
  ImplicitFeedbackHarvesterService,
  ImplicitFeedbackHarvesterApi
>()("openagents/ImplicitFeedbackHarvesterService") {
  static readonly layer = (
    options?: ImplicitFeedbackHarvesterOptions
  ): Layer.Layer<ImplicitFeedbackHarvesterService, never, MemoryLedgerStore> =>
    Layer.effect(
      ImplicitFeedbackHarvesterService,
      Effect.gen(function*() {
        const memoryStore = yield* MemoryLedgerStore
        const maybeInteractions = yield* Effect.serviceOption(InteractionService)
        const maybeRouting = yield* Effect.serviceOption(AttentionRoutingService)

        const queueCapacity = Math.max(8, options?.queueCapacity ?? DEFAULT_HARVEST_QUEUE_CAPACITY)
        const batchSize = Math.max(1, options?.batchSize ?? DEFAULT_HARVEST_BATCH_SIZE)

        const stateRef = yield* Ref.make<HarvesterState>({
          optedInTeams: new Set(options?.defaultOptInTeams ?? []),
          events: [],
          goldPairs: [],
          contextBankCandidates: [],
          ambientChannels: new Map()
        })
        const writeLock = yield* Semaphore.make(1)
        const queue = yield* Queue.bounded<HarvestQueueMessage>(queueCapacity)

        const ensureOptedIn = (teamId: string) =>
          Effect.gen(function*() {
            const st = yield* Ref.get(stateRef)
            if (!st.optedInTeams.has(teamId)) {
              return yield* Effect.fail(
                new ImplicitFeedbackHarvesterError({
                  code: "opt_in_disabled",
                  status: 403,
                  message: `Implicit feedback harvesting is opt-in only and not enabled for team "${teamId}".`
                })
              )
            }
          })

        const processWorkItem = (
          work: HarvestWorkItem
        ): Effect.Effect<HarvestSignalReceipt, ImplicitFeedbackHarvesterError> =>
          writeLock.withPermits(1)(
            Effect.gen(function*() {
              const clockNowMs = yield* Clock.currentTimeMillis

              if (work._tag === "DraftEditDiff") {
                const { input, eventId } = work
                const nowMs = input.nowMs ?? clockNowMs
                const unifiedDiff = computeUnifiedDraftDiff(input.agentDraft, input.humanFinal)
                const delta = distillDraftEditDelta({
                  agentDraft: input.agentDraft,
                  humanFinal: input.humanFinal,
                  turnContext: input.turnContext,
                  inferredDeltaReason: input.inferredDeltaReason,
                  ruleTextOverride: input.ruleTextOverride,
                  confidence: input.confidence
                })

                const predicate = clampConfidenceGeneralizationScope({
                  audiences:
                    input.turnContext.audienceTags.length > 0
                      ? input.turnContext.audienceTags
                      : ["*"],
                  surfaces:
                    input.turnContext.surface !== undefined &&
                    input.turnContext.surface.trim().length > 0
                      ? [input.turnContext.surface.trim()]
                      : ["*"],
                  taskKinds:
                    input.turnContext.taskKind !== undefined &&
                    input.turnContext.taskKind.trim().length > 0
                      ? [input.turnContext.taskKind.trim()]
                      : ["*"],
                  channelIds:
                    input.turnContext.channelId !== undefined &&
                    input.turnContext.channelId.trim().length > 0
                      ? [input.turnContext.channelId.trim()]
                      : [],
                  inferredWhy: delta.inferredWhy,
                  generalizationScope: "predicate_scoped",
                  confidence: delta.confidence,
                  evidenceEventIds: [eventId],
                  feedbackKind: "implicit_draft_diff"
                })

                const scope: MemoryScope = input.scope ?? "team"
                const ownerKey = input.ownerKey ?? input.teamId
                const axisHash = memorySha256Hex(
                  `${predicate.audiences.join(",")}|${predicate.surfaces.join(",")}|${predicate.taskKinds.join(",")}|${predicate.channelIds.join(",")}`
                ).slice(0, 8)
                const factKey = `operator/${slugHarvestToken(input.operatorId)}/learned/${delta.themeKey}/${axisHash}`

                const fact = yield* persistOrReviseFact(memoryStore, input.accountId, {
                  scope,
                  ownerKey,
                  key: factKey,
                  text: delta.ruleText,
                  sourceRef: input.sourceRef ?? `implicit_diff:${eventId}`,
                  predicate,
                  nowMs
                })

                const pair: GoldPreferencePair = {
                  pairId: makeHarvestId("pair"),
                  teamId: input.teamId,
                  operatorId: input.operatorId,
                  eventId,
                  contextSnapshot: input.contextSnapshot,
                  chosen: input.humanFinal,
                  rejected: input.agentDraft,
                  unifiedDiff,
                  inferredDeltaReason: delta.inferredWhy,
                  turnContext: input.turnContext,
                  createdMs: nowMs
                }

                const record: ImplicitFeedbackRecord = {
                  eventId,
                  teamId: input.teamId,
                  operatorId: input.operatorId,
                  kind: "implicit_draft_diff",
                  summary: delta.ruleText,
                  ruleThemeKey: delta.themeKey,
                  distilledFactId: fact.factId,
                  distilledFactKey: fact.key,
                  predicate,
                  unifiedDiff,
                  inferredDeltaReason: delta.inferredWhy,
                  preferencePairId: pair.pairId,
                  createdMs: nowMs
                }

                yield* Ref.update(stateRef, (st) => ({
                  ...st,
                  events: [...st.events, record],
                  goldPairs: [...st.goldPairs, pair]
                }))

                yield* Effect.logInfo("Harvested implicit draft-edit diff").pipe(
                  Effect.annotateLogs({
                    teamId: input.teamId,
                    operatorId: input.operatorId,
                    eventId,
                    factId: fact.factId,
                    generalizationScope: predicate.generalizationScope
                  })
                )

                return {
                  accepted: true,
                  queued: false,
                  eventId,
                  event: record,
                  fact,
                  preferencePair: pair
                }
              }

              if (work._tag === "ActionCardFeedback") {
                const { input, eventId } = work
                const nowMs = input.nowMs ?? clockNowMs
                const reasonText =
                  input.rejectionReason?.trim() ||
                  (input.outcome === "rejected"
                    ? `${input.resolverRole} rejected ${input.toolName} on ${input.target}.`
                    : `${input.resolverRole} edited ${input.toolName} parameters before execution.`)
                const ruleText =
                  input.outcome === "rejected"
                    ? `Do not propose ${input.toolName} against ${input.target} for ${input.resolvedAudience} audience without explicit approval (${reasonText}).`
                    : `Apply ${input.resolverRole} parameter adjustments for ${input.toolName} on ${input.target} (${reasonText}).`

                const predicate = clampConfidenceGeneralizationScope({
                  audiences: [input.resolverRole, `audience:${input.resolvedAudience}`],
                  surfaces: ["slack_action_card"],
                  taskKinds: [input.taskKind ?? `tool:${slugHarvestToken(input.toolName)}`],
                  channelIds: input.channelId ? [input.channelId] : [],
                  inferredWhy: reasonText,
                  generalizationScope: "predicate_scoped",
                  confidence: input.confidence ?? 0.85,
                  evidenceEventIds: [eventId, input.checkpointId],
                  feedbackKind: "implicit_action_rejection"
                })

                const scope: MemoryScope = input.scope ?? "team"
                const ownerKey = input.ownerKey ?? input.teamId
                const factKey = `operator/${slugHarvestToken(input.operatorId)}/boundary/${slugHarvestToken(input.toolName)}/${slugHarvestToken(input.target)}`

                const fact = yield* persistOrReviseFact(memoryStore, input.accountId, {
                  scope,
                  ownerKey,
                  key: factKey,
                  text: ruleText,
                  sourceRef: `action_checkpoint:${input.checkpointId}`,
                  predicate,
                  nowMs
                })

                const record: ImplicitFeedbackRecord = {
                  eventId,
                  teamId: input.teamId,
                  operatorId: input.operatorId,
                  kind: "implicit_action_rejection",
                  summary: ruleText,
                  ruleThemeKey: `tool_boundary_${slugHarvestToken(input.toolName)}`,
                  distilledFactId: fact.factId,
                  distilledFactKey: fact.key,
                  predicate,
                  inferredDeltaReason: reasonText,
                  createdMs: nowMs
                }

                yield* Ref.update(stateRef, (st) => ({
                  ...st,
                  events: [...st.events, record]
                }))

                yield* Effect.logInfo("Harvested action-card rejection/edit feedback").pipe(
                  Effect.annotateLogs({
                    teamId: input.teamId,
                    operatorId: input.operatorId,
                    checkpointId: input.checkpointId,
                    outcome: input.outcome
                  })
                )

                return {
                  accepted: true,
                  queued: false,
                  eventId,
                  event: record,
                  fact
                }
              }

              if (work._tag === "HumanTakeover") {
                const { input, eventId } = work
                const takeoverAtMs = input.humanTakeoverAtMs ?? clockNowMs
                const latencyMs = takeoverAtMs - input.operatorTurnAtMs
                if (latencyMs < 0 || latencyMs > HUMAN_TAKEOVER_WINDOW_MS) {
                  return {
                    accepted: false,
                    queued: false,
                    eventId,
                    reason: "outside_15m_takeover_window"
                  }
                }

                const candidate: ContextBankCandidate = {
                  candidateId: makeHarvestId("cbq"),
                  teamId: input.teamId,
                  operatorId: input.operatorId,
                  eventId,
                  threadRef: input.threadRef,
                  threadContext: input.threadContext,
                  operatorTurn: input.operatorTurn,
                  realHumanMessage: input.humanTakeoverMsg,
                  takeoverLatencyMs: latencyMs,
                  createdMs: takeoverAtMs
                }

                const predicate = clampConfidenceGeneralizationScope({
                  audiences: input.humanRole ? [input.humanRole] : ["*"],
                  surfaces: input.surface ? [input.surface] : ["slack_public"],
                  taskKinds: input.taskKind ? [input.taskKind] : ["thread_resolution"],
                  channelIds: input.channelId ? [input.channelId] : [],
                  inferredWhy: `Human took over thread ${input.threadRef} within ${Math.round(latencyMs / 60_000)}m after Operator stall.`,
                  generalizationScope: "narrow_instance",
                  confidence: 0.65,
                  evidenceEventIds: [eventId, input.threadRef],
                  feedbackKind: "implicit_human_takeover"
                })

                const scope: MemoryScope = input.scope ?? "team"
                const ownerKey = input.ownerKey ?? input.teamId
                const factKey = `operator/${slugHarvestToken(input.operatorId)}/takeover/${slugHarvestToken(input.threadRef)}`
                const ruleText = `Avoid stalling on ${input.taskKind ?? "similar threads"}: human resolved directly ("${input.humanTakeoverMsg.slice(0, 180)}").`

                const fact = yield* persistOrReviseFact(memoryStore, input.accountId, {
                  scope,
                  ownerKey,
                  key: factKey,
                  text: ruleText,
                  sourceRef: `takeover:${input.threadRef}`,
                  predicate,
                  nowMs: takeoverAtMs
                })

                const record: ImplicitFeedbackRecord = {
                  eventId,
                  teamId: input.teamId,
                  operatorId: input.operatorId,
                  kind: "implicit_human_takeover",
                  summary: ruleText,
                  ruleThemeKey: `takeover_${slugHarvestToken(input.taskKind ?? "thread")}`,
                  distilledFactId: fact.factId,
                  distilledFactKey: fact.key,
                  predicate,
                  contextBankCandidateId: candidate.candidateId,
                  createdMs: takeoverAtMs
                }

                yield* Ref.update(stateRef, (st) => ({
                  ...st,
                  events: [...st.events, record],
                  contextBankCandidates: [...st.contextBankCandidates, candidate]
                }))

                yield* Effect.logInfo("Harvested human takeover feedback").pipe(
                  Effect.annotateLogs({
                    teamId: input.teamId,
                    operatorId: input.operatorId,
                    threadRef: input.threadRef,
                    takeoverLatencyMs: latencyMs
                  })
                )

                return {
                  accepted: true,
                  queued: false,
                  eventId,
                  event: record,
                  fact,
                  contextBankCandidate: candidate
                }
              }

              const { input, eventId } = work
              const checkedAtMs = input.checkedAtMs ?? clockNowMs
              const elapsedMs = checkedAtMs - input.postedAtMs
              if (elapsedMs < AMBIENT_ENGAGEMENT_WINDOW_MS) {
                return {
                  accepted: false,
                  queued: false,
                  eventId,
                  reason: "before_30m_postcheck_window"
                }
              }

              const outcome: "ignored" | "engaged" =
                input.reactionsCount === 0 && input.repliesCount === 0 ? "ignored" : "engaged"

              const stBefore = yield* Ref.get(stateRef)
              const prevState = stBefore.ambientChannels.get(
                ambientKey(input.operatorId, input.channelId)
              )
              const nextAmbientState = computeAmbientBackoff(
                input.operatorId,
                input.channelId,
                prevState?.ignoredAmbientStreak ?? 0,
                outcome,
                checkedAtMs
              )

              let fact: MemoryFactRecord | undefined
              let predicate: MemoryApplicabilityPredicate | undefined
              if (nextAmbientState.downgradeToInternalOnly) {
                predicate = clampConfidenceGeneralizationScope({
                  audiences: ["*"],
                  surfaces: ["slack_public"],
                  taskKinds: ["ambient_interjection"],
                  channelIds: [input.channelId],
                  inferredWhy: `${nextAmbientState.ignoredAmbientStreak} consecutive unmentioned posts ignored in ${input.channelId}; bias toward SILENT_ACT_INTERNAL.`,
                  generalizationScope: "predicate_scoped",
                  confidence: 0.88,
                  evidenceEventIds: [eventId, input.messageRef],
                  feedbackKind: "implicit_ambient_silence"
                })
                const scope: MemoryScope = input.scope ?? "team"
                const ownerKey = input.ownerKey ?? input.teamId
                fact = yield* persistOrReviseFact(memoryStore, input.accountId, {
                  scope,
                  ownerKey,
                  key: `operator/${slugHarvestToken(input.operatorId)}/ambient_silence/${slugHarvestToken(input.channelId)}`,
                  text: `Stay in SILENT_ACT_INTERNAL mode in ${input.channelId} unless directly @mentioned or urgent; recent ambient interjections received zero engagement.`,
                  sourceRef: `ambient_check:${input.messageRef}`,
                  predicate,
                  nowMs: checkedAtMs
                })
              }

              const record: ImplicitFeedbackRecord = {
                eventId,
                teamId: input.teamId,
                operatorId: input.operatorId,
                kind: "implicit_ambient_silence",
                summary:
                  outcome === "ignored"
                    ? `Ambient post ignored in ${input.channelId} (streak=${nextAmbientState.ignoredAmbientStreak}).`
                    : `Ambient post engaged in ${input.channelId} (streak reset to 0).`,
                ...(fact !== undefined ? { distilledFactId: fact.factId, distilledFactKey: fact.key } : {}),
                ...(predicate !== undefined ? { predicate } : {}),
                ambientOutcome: outcome,
                createdMs: checkedAtMs
              }

              yield* Ref.update(stateRef, (st) => {
                const nextChannels = new Map(st.ambientChannels)
                nextChannels.set(ambientKey(input.operatorId, input.channelId), nextAmbientState)
                return {
                  ...st,
                  events: [...st.events, record],
                  ambientChannels: nextChannels
                }
              })

              yield* Effect.logInfo("Recorded ambient interjection 30m outcome").pipe(
                Effect.annotateLogs({
                  teamId: input.teamId,
                  operatorId: input.operatorId,
                  channelId: input.channelId,
                  outcome,
                  ignoredAmbientStreak: nextAmbientState.ignoredAmbientStreak
                })
              )

              return {
                accepted: true,
                queued: false,
                eventId,
                event: record,
                ...(fact !== undefined ? { fact } : {}),
                ambientState: nextAmbientState
              }
            })
          )

        yield* Effect.forkScoped(
          Effect.forever(
            Effect.gen(function*() {
              const batch = yield* Queue.takeBetween(queue, 1, batchSize)
              for (const msg of batch) {
                if (msg._tag === "Flush") {
                  yield* Deferred.succeed(msg.done, undefined)
                  continue
                }
                const exit = yield* Effect.exit(processWorkItem(msg.work))
                if (exit._tag === "Success") {
                  yield* Deferred.succeed(msg.done, exit.value)
                } else {
                  const err =
                    exit.cause.reasons.length > 0 &&
                    exit.cause.reasons[0]?._tag === "Fail"
                      ? exit.cause.reasons[0].error
                      : new ImplicitFeedbackHarvesterError({
                          code: "memory_write_failed",
                          status: 500,
                          message: "Implicit feedback worker failed to process item."
                        })
                  yield* recordNonFatalErrorEffect("ImplicitFeedbackHarvester.worker", err)
                  yield* Deferred.fail(msg.done, err)
                }
              }
            })
          )
        )

        yield* Effect.addFinalizer(() => Queue.shutdown(queue).pipe(Effect.asVoid))

        const enqueueWork = (
          work: HarvestWorkItem,
          isAsync: boolean
        ): Effect.Effect<HarvestSignalReceipt, ImplicitFeedbackHarvesterError> =>
          Effect.gen(function*() {
            const done = yield* Deferred.make<
              HarvestSignalReceipt,
              ImplicitFeedbackHarvesterError
            >()
            const offered = yield* Queue.offer(queue, { _tag: "Work", work, done })
            if (!offered) {
              return yield* Effect.fail(
                new ImplicitFeedbackHarvesterError({
                  code: "queue_full",
                  status: 503,
                  message: "Implicit feedback harvester queue is closed or full."
                })
              )
            }
            if (isAsync) {
              return { accepted: true, queued: true, eventId: work.eventId }
            }
            return yield* Deferred.await(done)
          })

        const setTeamOptIn = Effect.fn("ImplicitFeedbackHarvesterService.setTeamOptIn")(
          function*(teamId: string, enabled: boolean) {
            yield* Ref.update(stateRef, (st) => {
              const next = new Set(st.optedInTeams)
              if (enabled) next.add(teamId)
              else next.delete(teamId)
              return { ...st, optedInTeams: next }
            })
            return enabled
          }
        )

        const isTeamOptInEnabled = Effect.fn(
          "ImplicitFeedbackHarvesterService.isTeamOptInEnabled"
        )(function*(teamId: string) {
          const st = yield* Ref.get(stateRef)
          return st.optedInTeams.has(teamId)
        })

        const recordDraftEditDiff = Effect.fn(
          "ImplicitFeedbackHarvesterService.recordDraftEditDiff"
        )(function*(input: RecordDraftEditDiffInput) {
          yield* ensureOptedIn(input.teamId)
          if (input.agentDraft.trim().length === 0 || input.humanFinal.trim().length === 0) {
            return yield* Effect.fail(
              new ImplicitFeedbackHarvesterError({
                code: "invalid_input",
                status: 400,
                message: "Both agentDraft and humanFinal must be non-empty."
              })
            )
          }
          yield* scanHarvestFieldsForSecrets([
            ["contextSnapshot", input.contextSnapshot],
            ["agentDraft", input.agentDraft],
            ["humanFinal", input.humanFinal],
            ["inferredDeltaReason", input.inferredDeltaReason],
            ["ruleTextOverride", input.ruleTextOverride],
            ["sourceRef", input.sourceRef],
            ...input.turnContext.audienceTags.map(
              (a, i): readonly [string, string] => [`turnContext.audienceTags[${i}]`, a]
            ),
            ["turnContext.surface", input.turnContext.surface],
            ["turnContext.taskKind", input.turnContext.taskKind],
            ["turnContext.channelId", input.turnContext.channelId]
          ])
          return yield* enqueueWork(
            { _tag: "DraftEditDiff", eventId: makeHarvestId("ifb"), input },
            Boolean(input.async)
          )
        })

        const recordActionCardFeedback = Effect.fn(
          "ImplicitFeedbackHarvesterService.recordActionCardFeedback"
        )(function*(input: RecordActionCardFeedbackInput) {
          yield* ensureOptedIn(input.teamId)
          yield* scanHarvestFieldsForSecrets([
            ["checkpointId", input.checkpointId],
            ["toolName", input.toolName],
            ["target", input.target],
            ["resolverRole", input.resolverRole],
            ["rejectionReason", input.rejectionReason],
            ["semanticInput", JSON.stringify(input.semanticInput)],
            [
              "editedSemanticInput",
              input.editedSemanticInput !== undefined
                ? JSON.stringify(input.editedSemanticInput)
                : undefined
            ]
          ])
          return yield* enqueueWork(
            { _tag: "ActionCardFeedback", eventId: makeHarvestId("ifb"), input },
            Boolean(input.async)
          )
        })

        const recordHumanTakeover = Effect.fn(
          "ImplicitFeedbackHarvesterService.recordHumanTakeover"
        )(function*(input: RecordHumanTakeoverInput) {
          yield* ensureOptedIn(input.teamId)
          yield* scanHarvestFieldsForSecrets([
            ["threadRef", input.threadRef],
            ["threadContext", input.threadContext],
            ["operatorTurn", input.operatorTurn],
            ["humanTakeoverMsg", input.humanTakeoverMsg],
            ["humanRole", input.humanRole]
          ])
          return yield* enqueueWork(
            { _tag: "HumanTakeover", eventId: makeHarvestId("ifb"), input },
            Boolean(input.async)
          )
        })

        const recordAmbientInterjectionOutcome = Effect.fn(
          "ImplicitFeedbackHarvesterService.recordAmbientInterjectionOutcome"
        )(function*(input: RecordAmbientInterjectionOutcomeInput) {
          yield* ensureOptedIn(input.teamId)
          yield* scanHarvestFieldsForSecrets([
            ["channelId", input.channelId],
            ["messageRef", input.messageRef],
            ["matchedGoalId", input.matchedGoalId]
          ])
          return yield* enqueueWork(
            { _tag: "AmbientOutcome", eventId: makeHarvestId("ifb"), input },
            Boolean(input.async)
          )
        })

        const flush = Effect.fn("ImplicitFeedbackHarvesterService.flush")(function*() {
          const done = yield* Deferred.make<void>()
          yield* Queue.offer(queue, { _tag: "Flush", done })
          yield* Deferred.await(done)
        })

        const consolidateWeeklyLearnings = Effect.fn(
          "ImplicitFeedbackHarvesterService.consolidateWeeklyLearnings"
        )(function*(input: ConsolidateWeeklyLearningsInput) {
          yield* flush()
          const nowMs = yield* Clock.currentTimeMillis
          const scope: MemoryScope = input.scope ?? "team"
          const ownerKey = input.ownerKey ?? input.teamId
          const threshold = Math.max(
            2,
            input.promotionThreshold ?? DEFAULT_CONSOLIDATION_PROMOTION_THRESHOLD
          )

          return yield* writeLock.withPermits(1)(
            Effect.gen(function*() {
              const promotedRules: Array<PromotedLearningRecord> = []
              const st = yield* Ref.get(stateRef)

              const byTheme = new Map<string, Array<ImplicitFeedbackRecord>>()
              for (const ev of st.events) {
                if (
                  ev.teamId !== input.teamId ||
                  ev.operatorId !== input.operatorId ||
                  ev.kind !== "implicit_draft_diff" ||
                  ev.supersededByMemoryId !== undefined ||
                  !ev.ruleThemeKey
                ) {
                  continue
                }
                const list = byTheme.get(ev.ruleThemeKey) ?? []
                list.push(ev)
                byTheme.set(ev.ruleThemeKey, list)
              }

              const supersededMap = new Map<string, string>()

              for (const [themeKey, group] of byTheme.entries()) {
                if (group.length < threshold) continue
                const allAudiences = Array.from(
                  new Set(group.flatMap((g) => g.predicate?.audiences ?? []))
                )
                const allSurfaces = Array.from(
                  new Set(group.flatMap((g) => g.predicate?.surfaces ?? []))
                )
                const allTaskKinds = Array.from(
                  new Set(group.flatMap((g) => g.predicate?.taskKinds ?? []))
                )
                const evidenceIds = group.map((g) => g.eventId)
                const promotedPredicate = clampConfidenceGeneralizationScope({
                  audiences: allAudiences.length > 0 ? allAudiences : ["*"],
                  surfaces: allSurfaces.length > 0 ? allSurfaces : ["*"],
                  taskKinds: allTaskKinds.length > 0 ? allTaskKinds : ["*"],
                  channelIds: [],
                  inferredWhy: `Promoted after ${group.length} consistent implicit draft edits confirming "${themeKey}".`,
                  generalizationScope: allAudiences.length >= 2 ? "role_wide" : "predicate_scoped",
                  confidence: Math.min(0.96, 0.8 + group.length * 0.04),
                  evidenceEventIds: evidenceIds,
                  feedbackKind: "implicit_draft_diff"
                })

                const promotedKey = `operator/${slugHarvestToken(input.operatorId)}/promoted/${themeKey}`
                const promotedFact = yield* persistOrReviseFact(memoryStore, input.accountId, {
                  scope,
                  ownerKey,
                  key: promotedKey,
                  text: group[group.length - 1]!.summary,
                  sourceRef: `weekly_consolidation:${themeKey}:${group.length}`,
                  predicate: promotedPredicate,
                  nowMs
                })

                const supersededRuleFactIds: Array<string> = []
                const supersededEventIds: Array<string> = []
                for (const ev of group) {
                  supersededMap.set(ev.eventId, promotedFact.factId)
                  supersededEventIds.push(ev.eventId)
                  if (
                    ev.distilledFactId !== undefined &&
                    ev.distilledFactId !== promotedFact.factId
                  ) {
                    supersededRuleFactIds.push(ev.distilledFactId)
                  }
                }

                promotedRules.push({
                  themeKey,
                  promotedFact,
                  supersededRuleFactIds: Array.from(new Set(supersededRuleFactIds)),
                  supersededEventIds,
                  evidenceCount: group.length
                })
              }

              if (supersededMap.size > 0) {
                yield* Ref.update(stateRef, (cur) => ({
                  ...cur,
                  events: cur.events.map((ev) => {
                    const nextSuperseded = supersededMap.get(ev.eventId)
                    return nextSuperseded !== undefined
                      ? { ...ev, supersededByMemoryId: nextSuperseded }
                      : ev
                  })
                }))
              }

              const searchRes = yield* memoryStore
                .searchFacts(input.accountId, { scope, ownerKey, nowMs, limit: 200 })
                .pipe(Effect.mapError(mapHarvestMemoryError))

              const rawFactsForConflicts =
                memoryStore.getRawStoredForInspection !== undefined
                  ? (yield* memoryStore.getRawStoredForInspection(input.accountId, {
                      scope,
                      ownerKey
                    })).facts
                  : searchRes.facts.map((f) => f.fact)

              const { conflicts } = groupMemoryConflicts(rawFactsForConflicts)
              const escalations: Array<MemoryContradictionEscalation> = []

              for (const conflict of conflicts) {
                const escalationId = makeHarvestId("esc")
                const title = `Resolve memory conflict: ${conflict.key}`
                const conflictingTexts = conflict.versions.map((v) => v.text)
                const prompt = [
                  `Operator ${input.operatorId} detected ${conflict.versions.length} conflicting rules for "${conflict.key}":`,
                  ...conflict.versions.map((v) => `- v${v.version}: ${v.text}`)
                ].join("\n")
                const choices = [
                  { id: "keep_latest", label: "Keep latest rule", recommended: true },
                  { id: "keep_original", label: "Keep original rule" },
                  { id: "narrow_both", label: "Narrow both scopes" },
                  { id: "forget_all", label: "Forget conflicting rules" }
                ] as const

                let interactionId = `ixn_mem_${escalationId.slice(4)}`
                let routedToAttentionInbox = false

                if (input.projectId !== undefined && maybeInteractions._tag === "Some") {
                  const created = yield* maybeInteractions.value
                    .createInteraction(input.accountId, input.projectId, {
                      kind: "question",
                      title,
                      prompt,
                      choices: [...choices],
                      targetKind: "conversation",
                      targetId: `coord_${input.projectId}`
                    })
                    .pipe(
                      Effect.catchTag("InteractionServiceError", (err) =>
                        recordNonFatalErrorEffect(
                          "ImplicitFeedbackHarvester.createContradictionInteraction",
                          err
                        ).pipe(Effect.as(null))
                      )
                    )
                  if (created !== null) {
                    interactionId = created.interaction.interactionId
                    if (maybeRouting._tag === "Some") {
                      yield* maybeRouting.value
                        .autoRouteInteractionIfMatched(input.accountId, created.interaction)
                        .pipe(
                          Effect.catchTag("InteractionServiceError", (err) =>
                            recordNonFatalErrorEffect(
                              "ImplicitFeedbackHarvester.autoRouteContradiction",
                              err
                            )
                          )
                        )
                    }
                    routedToAttentionInbox = true
                  }
                }

                escalations.push({
                  escalationId,
                  interactionId,
                  teamId: input.teamId,
                  operatorId: input.operatorId,
                  scope: conflict.scope,
                  ownerKey: conflict.ownerKey,
                  key: conflict.key,
                  title,
                  prompt,
                  conflictingFactIds: conflict.versions.map((v) => v.factId),
                  conflictingTexts,
                  choices,
                  routedToAttentionInbox,
                  createdMs: nowMs
                })
              }

              yield* Effect.logInfo("Completed weekly implicit learning consolidation").pipe(
                Effect.annotateLogs({
                  teamId: input.teamId,
                  operatorId: input.operatorId,
                  promotedCount: promotedRules.length,
                  escalationCount: escalations.length
                })
              )

              return {
                teamId: input.teamId,
                operatorId: input.operatorId,
                ranAtMs: nowMs,
                conflictGroupsScanned: conflicts.length,
                promotedRules,
                escalations
              }
            })
          )
        })

        const adjustLearnedRuleScope = Effect.fn(
          "ImplicitFeedbackHarvesterService.adjustLearnedRuleScope"
        )(function*(input: AdjustRuleScopeInput) {
          const nowMs = yield* Clock.currentTimeMillis
          const nextScope = stepGeneralizationScope(
            input.currentPredicate.generalizationScope,
            input.direction
          )
          const nextConfidence =
            input.direction === "broaden"
              ? Math.max(input.currentPredicate.confidence, 0.85)
              : input.currentPredicate.confidence
          const nextPredicate = clampConfidenceGeneralizationScope({
            ...input.currentPredicate,
            generalizationScope: nextScope,
            confidence: nextConfidence,
            ...(input.direction === "broaden" && nextScope === "team_wide"
              ? { audiences: ["*"], surfaces: ["*"], taskKinds: ["*"], channelIds: [] }
              : {})
          })

          const receipt = yield* memoryStore
            .reviseFact(input.accountId, {
              scope: input.scope,
              ...(input.ownerKey !== undefined ? { ownerKey: input.ownerKey } : {}),
              key: input.key,
              text: input.currentText,
              reason: "update",
              sourceKind: "event",
              sourceRef: `scope_adjust:${input.direction}`,
              predicate: nextPredicate,
              nowMs
            })
            .pipe(Effect.mapError(mapHarvestMemoryError))

          return receipt.fact
        })

        const forgetLearnedRule = Effect.fn(
          "ImplicitFeedbackHarvesterService.forgetLearnedRule"
        )(function*(input: {
          readonly accountId: string
          readonly scope: MemoryScope
          readonly ownerKey?: string | undefined
          readonly key: string
        }) {
          const nowMs = yield* Clock.currentTimeMillis
          const receipt = yield* memoryStore
            .forgetFact(input.accountId, {
              scope: input.scope,
              ...(input.ownerKey !== undefined ? { ownerKey: input.ownerKey } : {}),
              key: input.key,
              sourceRef: "learned_rule_forgotten",
              nowMs
            })
            .pipe(Effect.mapError(mapHarvestMemoryError))
          return { forgotten: true, digestPrefix: receipt.digestPrefix }
        })

        const listEvents = Effect.fn("ImplicitFeedbackHarvesterService.listEvents")(
          function*(teamId: string, operatorId?: string | undefined) {
            const st = yield* Ref.get(stateRef)
            return st.events.filter(
              (ev) =>
                ev.teamId === teamId &&
                (operatorId === undefined || ev.operatorId === operatorId)
            )
          }
        )

        const listGoldPreferencePairs = Effect.fn(
          "ImplicitFeedbackHarvesterService.listGoldPreferencePairs"
        )(function*(teamId: string, operatorId?: string | undefined) {
          const st = yield* Ref.get(stateRef)
          return st.goldPairs.filter(
            (p) =>
              p.teamId === teamId &&
              (operatorId === undefined || p.operatorId === operatorId)
          )
        })

        const listContextBankCandidates = Effect.fn(
          "ImplicitFeedbackHarvesterService.listContextBankCandidates"
        )(function*(teamId: string, operatorId?: string | undefined) {
          const st = yield* Ref.get(stateRef)
          return st.contextBankCandidates.filter(
            (c) =>
              c.teamId === teamId &&
              (operatorId === undefined || c.operatorId === operatorId)
          )
        })

        const getAmbientChannelState = Effect.fn(
          "ImplicitFeedbackHarvesterService.getAmbientChannelState"
        )(function*(operatorId: string, channelId: string) {
          const st = yield* Ref.get(stateRef)
          return st.ambientChannels.get(ambientKey(operatorId, channelId))
        })

        return ImplicitFeedbackHarvesterService.of({
          setTeamOptIn,
          isTeamOptInEnabled,
          recordDraftEditDiff,
          recordActionCardFeedback,
          recordHumanTakeover,
          recordAmbientInterjectionOutcome,
          consolidateWeeklyLearnings,
          adjustLearnedRuleScope,
          forgetLearnedRule,
          flush,
          listEvents,
          listGoldPreferencePairs,
          listContextBankCandidates,
          getAmbientChannelState
        })
      })
    )

  static readonly Live = ImplicitFeedbackHarvesterService.layer()
}
