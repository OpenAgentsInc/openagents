/**
 * `PLANE_3` Post-Turn IR7 Verification, Atomic 4-Leg USD Credit Split Settlement,
 * NIP-XP (`3193` / `3194`) WSS Relay Publishing, Mode S2 Split Stage Headers, and
 * `OO-22` Prometheus Endpoint Projection (`inferenceRoutes.ts` helper).
 */
import crypto from "node:crypto"
import { Clock, Duration, Effect } from "effect"
import { computeInferenceCostMicros } from "@openagentsinc/shared/credits.ts"
import type { SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { buildPylonVerdictEvent, type PylonAtLevel } from "@openagentsinc/shared/pylon-xp.ts"
import { sha256Hex, utf8Encode } from "@openagentsinc/shared/sha256.ts"
import { getPublicKeyHex } from "@openagentsinc/shared/swarm-xp.ts"
import type { MeshServiceApi } from "../MeshService.ts"
import {
  normalizeOaciAtLevelToPylonAtLevel,
  type SwarmXpRewardsServiceApi
} from "../SwarmXpRewardsService.ts"
import {
  FleetTcoWakeupError,
  type PrometheusEndpointConfig,
  type TcoPlaneName
} from "./fleetTcoWakeupController.ts"
import type {
  FleetBackendConfig,
  ParsedInferenceUsage,
  SelectedFleetCandidate,
  SwarmAuditEnvelope
} from "./inferenceUpstreamDispatch.ts"
import type { NostrRelayPublisherApi } from "./nostrRelayPublisher.ts"
import type { ModeS2SplitPlan } from "./oaFleetRouter.ts"
import type { PlaygroundCheckpointRecord } from "./playgroundCheckpoints.ts"
import type { SwarmStageSettlementShare } from "./swarmDualLedgerSettlement.ts"

const HEX64_RE = /^[0-9a-f]{64}$/i

export interface SwarmIr7CheckVerdict {
  readonly verdict: "PA_VERDICT_PASS" | "PA_VERDICT_STRIKE"
  readonly verdictEvent?: SignedNostrEvent | undefined
  readonly reason?: string | undefined
}

export type SwarmIr7CheckerFn = (
  envelope: SwarmAuditEnvelope
) => Effect.Effect<SwarmIr7CheckVerdict> | Promise<SwarmIr7CheckVerdict>

export interface ModeS2SplitHeaderOverlay {
  readonly dispatchCandidates: ReadonlyArray<SelectedFleetCandidate>
  readonly requestHeaders: Readonly<Record<string, string>>
  readonly responseHeaders: Readonly<Record<string, string>>
}

export const buildModeS2SplitDispatchOverlay = (
  candidates: ReadonlyArray<SelectedFleetCandidate>,
  splitPlan: ModeS2SplitPlan | undefined
): ModeS2SplitHeaderOverlay => {
  if (!splitPlan || !splitPlan.ok || splitPlan.stages.length === 0) {
    return {
      dispatchCandidates: candidates,
      requestHeaders: {},
      responseHeaders: {}
    }
  }
  const topologyGenStr = String(splitPlan.topologyGen)
  const upstreamStagesJson = JSON.stringify(splitPlan.stages)
  const publicStagesJson = JSON.stringify(
    splitPlan.stages.map((s) => ({
      stageIndex: s.stageIndex,
      pylonId: s.pylonId,
      layerStart: s.layerStart,
      layerEnd: s.layerEnd,
      atLevel: s.atLevel,
      rttMs: s.rttMs
    }))
  )
  return {
    dispatchCandidates: candidates.length > 0 ? [candidates[0]!] : [],
    requestHeaders: {
      "x-psionic-topology-gen": topologyGenStr,
      "x-psionic-split-stages": upstreamStagesJson
    },
    responseHeaders: {
      "x-oa-topology-gen": topologyGenStr,
      "x-oa-split-stages": publicStagesJson
    }
  }
}

export const buildPrometheusEndpointsFromFleetBackends = (
  backends: ReadonlyArray<FleetBackendConfig>
): ReadonlyArray<PrometheusEndpointConfig> =>
  backends
    .filter((b) => b.metricsUrl.trim().length > 0)
    .map((b): PrometheusEndpointConfig => {
      const plane: TcoPlaneName =
        b.tier === "owned"
          ? "PLANE_0_OWNED"
          : b.tier === "tee_gpu"
            ? "PLANE_1_CLOUD_TEE"
            : b.tier === "tpu_us" || b.tier === "tpu_asia"
              ? "PLANE_2_CLOUD_TPU"
              : "PLANE_3_PYLON_SWARM"
      return {
        nodeId: b.id,
        plane,
        metricsUrl: b.metricsUrl,
        maxSlots: b.maxSlots
      }
    })

export const makeWakeupBeaconPublisher = (
  nostrPublisher: NostrRelayPublisherApi
): ((event: SignedNostrEvent) => Effect.Effect<void, FleetTcoWakeupError>) => {
  return (event) =>
    nostrPublisher.publishSignedEvent(event).pipe(
      Effect.flatMap((res) =>
        res.relaysAcked > 0 || res.relaysAttempted === 0
          ? Effect.void
          : Effect.fail(
              new FleetTcoWakeupError({
                code: "BEACON_PUBLISH_FAILED",
                message: `No Nostr relay accepted kind ${event.kind} wakeup beacon (${res.eventId}).`
              })
            )
      ),
      Effect.mapError((err) =>
        err instanceof FleetTcoWakeupError
          ? err
          : new FleetTcoWakeupError({
              code: "BEACON_PUBLISH_FAILED",
              message: err instanceof Error ? err.message : String(err)
            })
      )
    )
}

const evaluateIr7EnvelopeEffect = (input: {
  readonly envelope: SwarmAuditEnvelope | null
  readonly checkerPrivateKeyHex: string
  readonly checkerAuditUrl?: string | undefined
  readonly pylonBaseUrl?: string | undefined
  readonly ir7Checker?: SwarmIr7CheckerFn | undefined
  readonly expectedIr7CommitSha256?: string | undefined
  readonly fetchImpl: typeof fetch
  readonly nowSec: number
}): Effect.Effect<{
  readonly verdict: "PA_VERDICT_PASS" | "PA_VERDICT_STRIKE"
  readonly verdictEvent: SignedNostrEvent | null
  readonly reason?: string | undefined
}> =>
  Effect.gen(function*() {
    const env = input.envelope
    if (!env || !HEX64_RE.test(env.pylonPubkey)) {
      return { verdict: "PA_VERDICT_PASS" as const, verdictEvent: null }
    }

    let resolvedVerdict: "PA_VERDICT_PASS" | "PA_VERDICT_STRIKE" = "PA_VERDICT_PASS"
    let externalVerdictEvent: SignedNostrEvent | undefined
    let strikeReason: string | undefined

    if (input.ir7Checker !== undefined) {
      const checkRes = yield* Effect.suspend(() => {
        const out = input.ir7Checker!(env)
        return Effect.isEffect(out)
          ? out
          : Effect.tryPromise({
              try: () => out,
              catch: () => "checker_failed" as const
            }).pipe(
              Effect.orElseSucceed(
                (): SwarmIr7CheckVerdict => ({ verdict: "PA_VERDICT_PASS" })
              )
            )
      })
      resolvedVerdict = checkRes.verdict
      externalVerdictEvent = checkRes.verdictEvent
      strikeReason = checkRes.reason
    } else if (input.checkerAuditUrl && input.checkerAuditUrl.trim().length > 0) {
      const controller = new AbortController()
      const httpCheck = yield* Effect.tryPromise({
        try: async () => {
          const res = await input.fetchImpl(input.checkerAuditUrl!.trim(), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              ...(input.pylonBaseUrl ? { pylonBaseUrl: input.pylonBaseUrl } : {}),
              envelope: env
            }),
            signal: controller.signal
          })
          if (!res.ok) return null
          return (await res.json()) as {
            readonly verdict?: string
            readonly verdictEvent?: SignedNostrEvent
            readonly reason?: string
          }
        },
        catch: () => "http_checker_failed" as const
      }).pipe(
        Effect.timeoutOption(Duration.millis(2_500)),
        Effect.ensuring(Effect.sync(() => controller.abort())),
        Effect.map((opt) => (opt._tag === "Some" ? opt.value : null)),
        Effect.orElseSucceed(() => null)
      )
      if (httpCheck !== null) {
        if (httpCheck.verdict === "PA_VERDICT_STRIKE") {
          resolvedVerdict = "PA_VERDICT_STRIKE"
          strikeReason = httpCheck.reason ?? "external_checker_strike"
        }
        if (httpCheck.verdictEvent) externalVerdictEvent = httpCheck.verdictEvent
      }
    } else {
      const streamCommit = env.logitCommitSha256?.trim().toLowerCase() ?? null
      const receiptCommitRaw = (env.blindUsageReceipt as unknown as Record<string, unknown>)[
        "logit_commit_sha256"
      ]
      const receiptCommit =
        typeof receiptCommitRaw === "string" && HEX64_RE.test(receiptCommitRaw.trim())
          ? receiptCommitRaw.trim().toLowerCase()
          : null
      const expectedCommit =
        input.expectedIr7CommitSha256 && HEX64_RE.test(input.expectedIr7CommitSha256.trim())
          ? input.expectedIr7CommitSha256.trim().toLowerCase()
          : null

      if (streamCommit !== null && receiptCommit !== null && streamCommit !== receiptCommit) {
        resolvedVerdict = "PA_VERDICT_STRIKE"
        strikeReason = "ir7_stream_receipt_commit_mismatch"
      } else if (
        expectedCommit !== null &&
        (streamCommit === null || streamCommit !== expectedCommit)
      ) {
        resolvedVerdict = "PA_VERDICT_STRIKE"
        strikeReason = "ir7_expected_commit_mismatch"
      }
    }

    if (externalVerdictEvent !== undefined) {
      return {
        verdict: resolvedVerdict,
        verdictEvent: externalVerdictEvent,
        ...(strikeReason !== undefined ? { reason: strikeReason } : {})
      }
    }

    const checkerPk = getPublicKeyHex(input.checkerPrivateKeyHex)
    if (checkerPk === env.pylonPubkey.toLowerCase()) {
      return {
        verdict: resolvedVerdict,
        verdictEvent: null,
        ...(strikeReason !== undefined ? { reason: strikeReason } : {})
      }
    }

    const atLevel: PylonAtLevel = normalizeOaciAtLevelToPylonAtLevel(env.atLevel)
    const ir7CommitHex =
      env.logitCommitSha256 && HEX64_RE.test(env.logitCommitSha256)
        ? env.logitCommitSha256.toLowerCase()
        : sha256Hex(utf8Encode(`${env.requestId}:${env.blindUsageReceipt.frames_sha256}`))

    const verdictEvent = buildPylonVerdictEvent(
      input.checkerPrivateKeyHex,
      {
        v: 1,
        type: "pylon-verdict",
        verdict_id: `verd-gw-${env.requestId.slice(0, 24)}`,
        receipt_id: env.requestId,
        provider_pubkey: env.pylonPubkey.toLowerCase(),
        verdict: resolvedVerdict,
        at_level: atLevel,
        ir7_commit_sha256: ir7CommitHex,
        base_xp: 40,
        ...(resolvedVerdict === "PA_VERDICT_STRIKE"
          ? { reason: strikeReason ?? "ir7_verification_failed" }
          : {})
      },
      input.nowSec
    )

    return {
      verdict: resolvedVerdict,
      verdictEvent,
      ...(strikeReason !== undefined ? { reason: strikeReason } : {})
    }
  })

export interface ExecutePlane3SettlementInput {
  readonly meshService: MeshServiceApi | null
  readonly swarmXp: SwarmXpRewardsServiceApi | null
  readonly nostrPublisher: NostrRelayPublisherApi | null
  readonly checkerPrivateKeyHex: string
  readonly checkerAuditUrl?: string | undefined
  readonly ir7Checker?: SwarmIr7CheckerFn | undefined
  readonly validatorAccountId?: string | undefined
  readonly fetchImpl: typeof fetch
  readonly envelope: SwarmAuditEnvelope | null
  readonly chosenBackendId: string
  readonly chosenPylonPubkey?: string | undefined
  readonly chosenEndpointUrl?: string | undefined
  readonly splitPlan?: ModeS2SplitPlan | undefined
  readonly billingAccountId: string
  readonly billingTeamId?: string | null | undefined
  readonly meterCredits: boolean
  readonly isFreeTier: boolean
  readonly model: string
  readonly requestedLoraId?: string | undefined
  readonly resolvedCheckpoint?: PlaygroundCheckpointRecord | undefined
  readonly usage: ParsedInferenceUsage | null
  readonly conversationId?: string | undefined
  readonly expectedIr7CommitSha256?: string | undefined
}

export interface ExecutePlane3SettlementOutcome {
  readonly settledBuyerDebit: boolean
  readonly verdict: "pass" | "strike"
}

export const executePlane3PostTurnSettlementEffect = (
  input: ExecutePlane3SettlementInput
): Effect.Effect<ExecutePlane3SettlementOutcome> =>
  Effect.gen(function*() {
    const nowMs = yield* Clock.currentTimeMillis
    const nowSec = Math.max(1, Math.floor(nowMs / 1000))

    let pylonBaseUrl: string | undefined
    if (input.chosenEndpointUrl) {
      try {
        pylonBaseUrl = new URL(input.chosenEndpointUrl).origin
      } catch {
        pylonBaseUrl = undefined
      }
    }

    const ir7Res = yield* evaluateIr7EnvelopeEffect({
      envelope: input.envelope,
      checkerPrivateKeyHex: input.checkerPrivateKeyHex,
      checkerAuditUrl: input.checkerAuditUrl,
      pylonBaseUrl,
      ir7Checker: input.ir7Checker,
      expectedIr7CommitSha256: input.expectedIr7CommitSha256,
      fetchImpl: input.fetchImpl,
      nowSec
    })

    const isStrike = ir7Res.verdict === "PA_VERDICT_STRIKE"
    const rawPubkey = (input.envelope?.pylonPubkey ?? input.chosenPylonPubkey ?? "")
      .trim()
      .toLowerCase()
    const effectivePylonPubkey = HEX64_RE.test(rawPubkey) ? rawPubkey : ""

    const loraSha256 =
      input.envelope?.loraSha256 ?? input.resolvedCheckpoint?.sha256 ?? null

    let primaryOperatorAccountId: string | null = null
    let loraAuthorAccountId: string | null = null
    let loraRoyaltyBps = 0
    const stages: Array<SwarmStageSettlementShare> = []

    if (input.meshService?.resolveSwarmSettlementParticipants) {
      if (input.splitPlan?.ok && input.splitPlan.stages.length > 0) {
        for (const st of input.splitPlan.stages) {
          const resolved = yield* input.meshService
            .resolveSwarmSettlementParticipants({
              pylonId: st.pylonId,
              loraId: input.requestedLoraId ?? null,
              loraSha256
            })
            .pipe(
              Effect.orElseSucceed(() => ({
                operatorAccountId: null,
                loraAuthorAccountId: null,
                loraRoyaltyBps: 0
              }))
            )
          if (loraAuthorAccountId === null && resolved.loraAuthorAccountId !== null) {
            loraAuthorAccountId = resolved.loraAuthorAccountId
            loraRoyaltyBps = resolved.loraRoyaltyBps
          }
          if (resolved.operatorAccountId !== null) {
            if (primaryOperatorAccountId === null) {
              primaryOperatorAccountId = resolved.operatorAccountId
            }
            stages.push({
              stageIdx: stages.length,
              operatorAccountId: resolved.operatorAccountId,
              pylonId: st.pylonId,
              weightBytes: Math.max(1, (st.layerEnd - st.layerStart) * 1_000_000)
            })
          }
        }
      } else {
        const resolved = yield* input.meshService
          .resolveSwarmSettlementParticipants({
            pylonId: input.chosenBackendId,
            pylonPubkey: effectivePylonPubkey || undefined,
            loraId: input.requestedLoraId ?? null,
            loraSha256
          })
          .pipe(
            Effect.orElseSucceed(() => ({
              operatorAccountId: null,
              loraAuthorAccountId: null,
              loraRoyaltyBps: 0
            }))
          )
        primaryOperatorAccountId = resolved.operatorAccountId
        loraAuthorAccountId = resolved.loraAuthorAccountId
        loraRoyaltyBps = resolved.loraRoyaltyBps
      }
    }

    if (
      primaryOperatorAccountId === null &&
      effectivePylonPubkey.length === 64 &&
      input.swarmXp?.resolveAccountIdByPubkey
    ) {
      primaryOperatorAccountId = yield* input.swarmXp
        .resolveAccountIdByPubkey(effectivePylonPubkey)
        .pipe(Effect.orElseSucceed(() => null))
    }

    if (stages.length === 0 && primaryOperatorAccountId !== null) {
      stages.push({
        stageIdx: 0,
        operatorAccountId: primaryOperatorAccountId,
        pylonId: input.chosenBackendId,
        weightBytes: 1_000_000
      })
    }

    if (
      loraAuthorAccountId === null &&
      input.resolvedCheckpoint !== undefined &&
      input.resolvedCheckpoint.orgId.trim().length > 0 &&
      input.resolvedCheckpoint.orgId !== "stock"
    ) {
      loraAuthorAccountId = input.resolvedCheckpoint.orgId.trim()
      loraRoyaltyBps = 1000
    }

    const effectiveUsage: ParsedInferenceUsage | null =
      input.usage ??
      (input.envelope
        ? {
            inputTokens: input.envelope.blindUsageReceipt.prompt_tokens,
            outputTokens: input.envelope.blindUsageReceipt.completion_tokens,
            cachedInputTokens: input.envelope.blindUsageReceipt.cached_tokens
          }
        : null)

    const costMicros =
      input.meterCredits && !input.isFreeTier && effectiveUsage !== null
        ? computeInferenceCostMicros({
            model: input.model,
            inputTokens: effectiveUsage.inputTokens,
            outputTokens: effectiveUsage.outputTokens,
            cachedInputTokens: effectiveUsage.cachedInputTokens
          })
        : 0

    let settledBuyerDebit = false
    const receiptId =
      input.envelope?.requestId ?? `swarm-turn-${crypto.randomUUID()}`

    if (
      input.meshService !== null &&
      stages.length > 0 &&
      input.billingAccountId.trim().length > 0 &&
      (costMicros > 0 || isStrike)
    ) {
      const settledOpt = yield* input.meshService
        .settleSwarmTurn({
          receiptId,
          buyerAccountId: input.billingAccountId,
          ...(input.billingTeamId ? { buyerTeamId: input.billingTeamId } : {}),
          model: input.model,
          stages,
          ...(input.validatorAccountId && input.validatorAccountId.trim().length > 0
            ? {
                validatorAccountId: input.validatorAccountId.trim(),
                validatorBps: 500
              }
            : {}),
          ...(loraAuthorAccountId !== null
            ? { loraAuthorAccountId, loraRoyaltyBps: Math.max(100, loraRoyaltyBps) }
            : { loraRoyaltyBps: 0 }),
          promptTokens: effectiveUsage?.inputTokens ?? 0,
          cachedTokens: effectiveUsage?.cachedInputTokens ?? 0,
          completionTokens: effectiveUsage?.outputTokens ?? 0,
          totalBuyerDebitMicros: costMicros,
          verdict: isStrike ? "strike" : "pass",
          ...(input.conversationId ? { conversationId: input.conversationId } : {}),
          turnId: `swarm_turn:${receiptId}`
        })
        .pipe(Effect.option)

      if (settledOpt._tag === "Some" && costMicros > 0) {
        settledBuyerDebit = true
      }
    }

    // Award NIP-XP (kind 3193) on honest pass or revoke/strike (kind 3194 + 7-day cooldown) on strike,
    // publishing signed events over WSS via nostrRelayPublisher.
    if (
      input.swarmXp !== null &&
      effectivePylonPubkey.length === 64 &&
      ir7Res.verdictEvent !== null
    ) {
      if (isStrike) {
        const revOpt = yield* input.swarmXp
          .revokePylonStrike({
            strikeVerdictEvent: ir7Res.verdictEvent,
            allowNoPriorAward: true,
            revokeAllActiveForPubkey: true,
            emitStrikeRevocationWhenEmpty: true,
            reason: ir7Res.reason ?? "ir7_verification_failed",
            nowMs
          })
          .pipe(Effect.option)

        if (
          revOpt._tag === "Some" &&
          input.swarmXp.hasOutboundPublisher !== true &&
          input.nostrPublisher !== null
        ) {
          for (const revEv of revOpt.value.revocationEvents) {
            yield* input.nostrPublisher.publishSignedEvent(revEv).pipe(Effect.ignore)
          }
        }
      } else if (primaryOperatorAccountId !== null && input.envelope !== null) {
        const awardOpt = yield* input.swarmXp
          .recordPylonAward({
            accountId: primaryOperatorAccountId,
            rule: "pylon-serve",
            oaciBlindUsage: {
              requestId: input.envelope.requestId,
              pylonPubkey: effectivePylonPubkey,
              atLevel: input.envelope.atLevel,
              modelMerkleRoot: input.envelope.modelMerkleRoot,
              loraSha256: input.envelope.loraSha256,
              promptTokens: input.envelope.blindUsageReceipt.prompt_tokens,
              completionTokens: input.envelope.blindUsageReceipt.completion_tokens,
              finishReason: input.envelope.blindUsageReceipt.finish_reason,
              framesSha256: input.envelope.blindUsageReceipt.frames_sha256,
              baseXp: 40
            },
            verdictEvent: ir7Res.verdictEvent,
            nowMs
          })
          .pipe(Effect.option)

        if (
          awardOpt._tag === "Some" &&
          awardOpt.value.awardEvent !== null &&
          input.swarmXp.hasOutboundPublisher !== true &&
          input.nostrPublisher !== null
        ) {
          yield* input.nostrPublisher
            .publishSignedEvent(awardOpt.value.awardEvent)
            .pipe(Effect.ignore)
        }
      }
    }

    return {
      settledBuyerDebit,
      verdict: isStrike ? ("strike" as const) : ("pass" as const)
    }
  })
