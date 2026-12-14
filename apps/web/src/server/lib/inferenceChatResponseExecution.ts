import crypto from "node:crypto"
import { performance } from "node:perf_hooks"
import { Duration, Effect, Fiber, Queue, Stream } from "effect"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import { computeInferenceCostMicros } from "@openagentsinc/shared/credits.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  computeGatewayBillingReceipt,
  findGatewayCatalogModel,
  parseGatewayRoutingControls,
  type GatewayBillingReceipt
} from "@openagentsinc/shared/gateway.ts"
import { meshPrivacyTierSatisfies, type MeshPrivacyTier } from "@openagentsinc/shared/mesh.ts"
import {
  rewriteVertexThoughtJsonPayload,
  rewriteVertexThoughtSseLine
} from "@openagentsinc/shared/vertex-thoughts.ts"
import type { AuthPrincipal } from "../Auth.ts"
import type { CreditLedgerServiceApi } from "../CreditLedgerService.ts"
import type { GatewayV1ServiceApi } from "../GatewayV1Service.ts"
import { effectFetchText } from "../http/effectHttp.ts"
import type { MeshServiceApi } from "../MeshService.ts"
import type { SwarmXpRewardsServiceApi } from "../SwarmXpRewardsService.ts"
import {
  buildGatewayReceiptHeaders,
  enrichBufferedChatJsonWithReceipt,
  resolvePlane4AuthorizedTarget,
  sanitizeBodyForUpstream
} from "./gatewayWireBridge.ts"
import {
  InferenceGatewayError,
  jsonResponse,
  STREAM_INTERRUPTED_ERROR_CODE,
  STREAM_INTERRUPTED_ERROR_MESSAGE,
  type InferenceRoutesOptions,
  type NormalizedInferenceRequest
} from "./inferenceRequestNormalization.ts"
import {
  extractUsageFromJsonBody,
  hasSseTokenDelta,
  injectPlaneIntoOaTiming,
  isFlushableTrailingSseLine,
  isTerminalSseDataPayload,
  meshTierToOaciAtLevel,
  type DispatchSwarmCandidateFn,
  type ParsedInferenceUsage,
  type SwarmAuditEnvelope
} from "./inferenceUpstreamDispatch.ts"
import {
  buildMoaCompletionJsonPayload,
  buildMoaSseByteStream,
  defaultMoaExecVerifier,
  executeMeshMoaTurnEffect,
  formatMoaOaTimingHeader
} from "./meshMoaCoordinator.ts"
import type { NostrRelayPublisherApi } from "./nostrRelayPublisher.ts"
import type { OaciSwarmDispatcher } from "./oaciSwarmDispatch.ts"
import type {
  FleetComputePlane,
  FleetRoutePlan,
  InflightTurnLease,
  OaFleetRouter,
  ModeS2SplitPlan
} from "./oaFleetRouter.ts"
import {
  formatWebSearchSseComment,
  type PlaygroundWebSearchOutcome
} from "./playgroundCheckpoints.ts"
import {
  buildModeS2SplitDispatchOverlay,
  executePlane3PostTurnSettlementEffect
} from "./swarmTurnSettlementHook.ts"
import {
  computePercentileMs,
  formatOaTimingHeader,
  formatOaTimingSseComment,
  type InferenceSplitTiming
} from "./upstreamPool.ts"
import type { VlmMultimodalRewriteOutput } from "./vlmScreenshotPrefixCache.ts"

type GatewayRoutingControls = Extract<
  ReturnType<typeof parseGatewayRoutingControls>,
  { readonly ok: true }
>["value"]
type Plane4AuthorizedTarget = ReturnType<typeof resolvePlane4AuthorizedTarget>
type FleetSelectInput = Parameters<OaFleetRouter["selectRoutePlan"]>[0]
type ModeS2SplitDispatchOverlay = ReturnType<typeof buildModeS2SplitDispatchOverlay>

export const executePlane4PassthroughEffect = (input: {
  readonly plane4: Extract<Plane4AuthorizedTarget, { readonly kind: "plane4" }>
  readonly rawBodyObj: Record<string, unknown>
  readonly rawRequestedModelStr: string
  readonly gatewayRequestId: string
  readonly gatewayCreatedAtMs: number
  readonly gatewayControls: GatewayRoutingControls
  readonly gatewayV1: GatewayV1ServiceApi | null
  readonly billingAccountId: string
  readonly billingTeamId: string | undefined
  readonly principal: AuthPrincipal
  readonly heldTaskBudgetMicros: number
  readonly activeExperimentSlug: string | null
  readonly activeExperimentVariant: string | null
}): Effect.Effect<HttpServerResponse.HttpServerResponse, InferenceGatewayError> =>
  Effect.gen(function*() {
    const {
      plane4,
      rawBodyObj,
      rawRequestedModelStr,
      gatewayRequestId,
      gatewayCreatedAtMs,
      gatewayControls,
      gatewayV1,
      billingAccountId,
      billingTeamId,
      principal,
      heldTaskBudgetMicros,
      activeExperimentSlug,
      activeExperimentVariant
    } = input
    const sanitized = sanitizeBodyForUpstream(rawBodyObj)
    sanitized["model"] = plane4.upstreamModel
    const upstreamHeaders: Record<string, string> =
      plane4.vendor === "anthropic"
        ? {
            "content-type": "application/json",
            "x-api-key": plane4.apiKey,
            "anthropic-version": "2023-06-01"
          }
        : {
            "content-type": "application/json",
            authorization: `Bearer ${plane4.apiKey}`
          }
    const p4Fetch = yield* effectFetchText(plane4.upstreamUrl, {
      method: "POST",
      headers: upstreamHeaders,
      body: JSON.stringify(sanitized)
    }).pipe(
      Effect.mapError(
        (e) =>
          new InferenceGatewayError({
            message: e.message || "Plane 4 upstream fetch failed."
          })
      )
    )
    const p4Body = p4Fetch.text
    const p4DoneMs = Date.now()
    let p4In = 0
    let p4Out = 0
    try {
      const parsedP4 = JSON.parse(p4Body) as Record<string, unknown>
      const u = parsedP4["usage"] as Record<string, unknown> | undefined
      if (u) {
        p4In = Number(u["prompt_tokens"] ?? u["input_tokens"] ?? 0) || 0
        p4Out = Number(u["completion_tokens"] ?? u["output_tokens"] ?? 0) || 0
      }
    } catch (err) {
      recordNonFatalError("inferenceChatResponseExecution", err, "plane4 non-JSON upstream body")
    }
    const p4Receipt = computeGatewayBillingReceipt({
      model: rawRequestedModelStr,
      inputTokens: p4In,
      outputTokens: p4Out,
      zeroCharge: plane4.isByok
    })
    if (gatewayControls.taskBudgetId && gatewayV1 && heldTaskBudgetMicros > 0) {
      yield* gatewayV1.settleTaskBudgetHold({
        accountId: billingAccountId,
        budgetId: gatewayControls.taskBudgetId,
        holdMicros: heldTaskBudgetMicros,
        actualMicros: p4Fetch.ok ? p4Receipt.billed_cost_usd_micros : 0
      })
    }
    if (gatewayV1) {
      yield* gatewayV1.recordUsageReceipt({
        requestId: gatewayRequestId,
        accountId: billingAccountId,
        teamId: billingTeamId ?? null,
        apiKeyId: principal.meshApiKeyId ?? null,
        apiKeyLabel: principal.label,
        model: rawRequestedModelStr,
        endpoint: "/api/v1/chat/completions",
        status: p4Fetch.ok ? "settled" : "failed",
        promptTokens: p4In,
        completionTokens: p4Out,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
        cacheReported: false,
        billedCostUsdMicros: p4Fetch.ok ? p4Receipt.billed_cost_usd_micros : 0,
        listCostUsdMicros: p4Fetch.ok ? p4Receipt.list_cost_usd_micros : 0,
        savedUsdMicros: p4Fetch.ok ? p4Receipt.saved_usd_micros : 0,
        plane: 4,
        atLevel: 2,
        modelMerkleRoot: null,
        totalLatencyMs: Math.max(0, p4DoneMs - gatewayCreatedAtMs),
        timeToFirstTokenMs: null,
        routingOverheadMs: null,
        experimentSlug: activeExperimentSlug,
        experimentVariant: activeExperimentVariant,
        taskBudgetId: gatewayControls.taskBudgetId,
        createdAtMs: gatewayCreatedAtMs,
        completedAtMs: p4DoneMs
      })
    }
    const finalP4Body = p4Fetch.ok
      ? enrichBufferedChatJsonWithReceipt({
          bodyText: p4Body,
          requestId: gatewayRequestId,
          billing: p4Receipt,
          whiteLabel: gatewayControls.whiteLabel,
          plane: 4,
          atLevel: 2,
          merkleRoot: null,
          experimentVariant: activeExperimentVariant
        })
      : p4Body
    const p4Headers = buildGatewayReceiptHeaders({
      requestId: gatewayRequestId,
      whiteLabel: gatewayControls.whiteLabel,
      baseHeaders: {
        "cache-control": "no-store, private",
        "x-content-type-options": "nosniff",
        "x-oa-plane": "4",
        "x-oa-byok": plane4.isByok ? "1" : "0"
      },
      billing: p4Fetch.ok ? p4Receipt : undefined,
      atLevel: 2,
      merkleRoot: null,
      experimentVariant: activeExperimentVariant
    })
    return HttpServerResponse.text(finalP4Body, {
      status: p4Fetch.status,
      contentType: p4Fetch.headers.get("content-type") ?? "application/json; charset=utf-8",
      headers: p4Headers
    })
  })

export const executeModeS3MoaResponseEffect = (input: {
  readonly req: HttpServerRequest.HttpServerRequest
  readonly fleetRouter: OaFleetRouter
  readonly fleetSelectInput: FleetSelectInput
  readonly fleetPlan: FleetRoutePlan
  readonly normalized: NormalizedInferenceRequest
  readonly upstreamBodyForDispatch: Record<string, unknown>
  readonly options: InferenceRoutesOptions | undefined
  readonly fetchImpl: typeof fetch
  readonly controller: AbortController
  readonly psionicCacheSalt: string
  readonly isPlaygroundZdr: boolean
  readonly requireZdr: boolean
  readonly oaciDispatcher: OaciSwarmDispatcher
  readonly meshService: MeshServiceApi | null
  readonly swarmXp: SwarmXpRewardsServiceApi | null
  readonly nostrPublisher: NostrRelayPublisherApi
  readonly gatewayCheckerPrivkey: string
  readonly checkerAuditUrl: string | undefined
  readonly validatorAccountId: string | undefined
  readonly billingAccountId: string
  readonly billingTeamId: string | undefined
  readonly meterCredits: boolean
  readonly isFreeTier: boolean
  readonly creditLedger: CreditLedgerServiceApi | null
  readonly principal: AuthPrincipal
  readonly conversationHint: string | undefined
  readonly gatewayMs: number
  readonly vlmRewriteResult: VlmMultimodalRewriteOutput | null
}): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  Effect.gen(function*() {
    const {
      req,
      fleetRouter,
      fleetSelectInput,
      fleetPlan,
      normalized,
      upstreamBodyForDispatch,
      options,
      fetchImpl,
      controller,
      psionicCacheSalt,
      isPlaygroundZdr,
      requireZdr,
      oaciDispatcher,
      meshService,
      swarmXp,
      nostrPublisher,
      gatewayCheckerPrivkey,
      checkerAuditUrl,
      validatorAccountId,
      billingAccountId,
      billingTeamId,
      meterCredits,
      isFreeTier,
      creditLedger,
      principal,
      conversationHint,
      gatewayMs,
      vlmRewriteResult
    } = input

    const reducerPlan = fleetRouter.selectRoutePlan({
      ...fleetSelectInput,
      explicitSwarmMode: null
    })
    const topXpPylons = [...fleetPlan.candidates].sort(
      (a, b) =>
        (b.backend.pylonMeta?.pylonXpLevel ?? 0) - (a.backend.pylonMeta?.pylonXpLevel ?? 0)
    )
    const reducerSeen = new Set<string>()
    const reducerCandidates = [
      ...(reducerPlan.ok ? reducerPlan.candidates : []),
      ...topXpPylons
    ].filter((c) => {
      if (reducerSeen.has(c.backend.id)) return false
      reducerSeen.add(c.backend.id)
      return true
    })

    let capturedMoaEnvelope: SwarmAuditEnvelope | null = null
    const defaultMoaSwarmDispatch: DispatchSwarmCandidateFn = async (cand, reqInit) => {
      const candKeysUrl = cand.backend.oaciKeysUrl ?? cand.backend.pylonMeta?.oaciKeysUrl
      const oaciActive =
        candKeysUrl !== undefined ||
        cand.backend.oaciEnabled === true ||
        cand.backend.pylonMeta?.oaciEnabled === true ||
        cand.backend.chatCompletionsUrl.includes("/v1/oaci/")
      if (!oaciActive) {
        return reqInit.fetchImpl(reqInit.url, {
          method: reqInit.method,
          headers: reqInit.headers,
          body: reqInit.bodyText,
          signal: reqInit.signal
        })
      }
      return oaciDispatcher.dispatch({
        candidate: {
          backend: {
            id: cand.backend.id,
            chatCompletionsUrl: reqInit.url,
            ...(candKeysUrl !== undefined ? { oaciKeysUrl: candKeysUrl } : {}),
            token: cand.backend.token
          },
          ...(cand.backend.pylonMeta?.modelMerkleRoot
            ? { expectedModelMerkleRoot: cand.backend.pylonMeta.modelMerkleRoot }
            : {}),
          ...(cand.backend.pylonMeta?.loraSha256 !== undefined
            ? { expectedLoraSha256: cand.backend.pylonMeta.loraSha256 }
            : {})
        },
        bodyText: reqInit.bodyText,
        requestedMinTier: meshTierToOaciAtLevel(normalized.effectiveMinTier),
        zdrRequired: requireZdr,
        onSwarmTurnCompleted: (env) => {
          capturedMoaEnvelope = env
        },
        signal: reqInit.signal,
        fetchImpl: reqInit.fetchImpl
      })
    }

    const moaOutcome = yield* executeMeshMoaTurnEffect({
      fanoutCandidates: fleetPlan.candidates,
      reducerCandidates,
      upstreamBody: upstreamBodyForDispatch,
      modelId: normalized.rawBaseModel || normalized.model,
      stream: normalized.stream,
      fanoutCount: normalized.moaFanout,
      hedgeDelayMs: options?.moaHedgeDelayMs,
      fetchImpl,
      signal: controller.signal,
      cacheSalt: psionicCacheSalt,
      ...(isPlaygroundZdr ? { extraHeaders: { "x-oa-playground-zdr": "1" } } : {}),
      dispatchSwarmCandidate: options?.dispatchSwarmCandidate ?? defaultMoaSwarmDispatch,
      execVerifier: options?.moaExecVerifier ?? defaultMoaExecVerifier
    }).pipe(Effect.result)

    if (moaOutcome._tag === "Failure") {
      controller.abort()
      return yield* jsonResponse(
        { error: moaOutcome.failure.message, code: moaOutcome.failure.code },
        moaOutcome.failure.status
      )
    }

    const moaRes = moaOutcome.success
    if (!meshPrivacyTierSatisfies(moaRes.servedTier, normalized.effectiveMinTier)) {
      controller.abort()
      return yield* jsonResponse(
        {
          error: `Requested minimum privacy tier "${normalized.effectiveMinTier}" exceeds mesh-moa served tier "${moaRes.servedTier}".`,
          code: "min_tier_unsatisfied",
          requiredTier: normalized.effectiveMinTier,
          availableTier: moaRes.servedTier
        },
        422
      )
    }

    const winnerCand = fleetPlan.candidates.find((c) => c.backend.id === moaRes.winnerBackendId)
    const expectedIr7HeaderRaw = req.headers["x-oa-expected-ir7-commit"]
    const expectedIr7Header =
      typeof expectedIr7HeaderRaw === "string" ? expectedIr7HeaderRaw.trim() : undefined

    const settleMoaUsageEffect = (finalUsage: ParsedInferenceUsage | null): Effect.Effect<void> =>
      Effect.gen(function*() {
        const settled = yield* executePlane3PostTurnSettlementEffect({
          meshService,
          swarmXp,
          nostrPublisher,
          checkerPrivateKeyHex: gatewayCheckerPrivkey,
          checkerAuditUrl,
          ir7Checker: options?.ir7Checker,
          validatorAccountId,
          fetchImpl,
          envelope: capturedMoaEnvelope,
          chosenBackendId: moaRes.winnerBackendId,
          chosenPylonPubkey: winnerCand?.backend.pylonMeta?.pylonPubkey,
          chosenEndpointUrl: winnerCand?.backend.chatCompletionsUrl,
          billingAccountId,
          billingTeamId,
          meterCredits,
          isFreeTier,
          model: normalized.model,
          requestedLoraId: normalized.requestedLoraId,
          resolvedCheckpoint: normalized.resolvedCheckpoint,
          usage: finalUsage,
          conversationId: conversationHint,
          expectedIr7CommitSha256: expectedIr7Header
        })
        if (!settled.settledBuyerDebit && meterCredits && !isFreeTier && creditLedger && finalUsage) {
          const costMicros = computeInferenceCostMicros({
            model: normalized.model,
            inputTokens: finalUsage.inputTokens,
            outputTokens: finalUsage.outputTokens,
            cachedInputTokens: finalUsage.cachedInputTokens
          })
          if (costMicros > 0) {
            const reasoningTokens = Math.min(
              finalUsage.outputTokens,
              Math.max(0, finalUsage.reasoningTokens ?? 0)
            )
            const visibleOutputTokens = Math.max(0, finalUsage.outputTokens - reasoningTokens)
            yield* creditLedger
              .deduct({
                accountId: billingAccountId,
                ...(billingTeamId ? { teamId: billingTeamId, actorAccountId: principal.accountId } : {}),
                amountMicros: costMicros,
                reason: `inference:${normalized.model}`,
                model: normalized.model,
                inputTokens: finalUsage.inputTokens,
                outputTokens: visibleOutputTokens,
                cachedTokens: finalUsage.cachedInputTokens,
                reasoningTokens
              })
              .pipe(Effect.ignore)
          }
        }
      })

    if (!normalized.stream) {
      yield* settleMoaUsageEffect(moaRes.usage)
    }

    const completionId = `chatcmpl-moa-${crypto.randomUUID().slice(0, 12)}`
    const baseTiming = injectPlaneIntoOaTiming(
      formatOaTimingHeader({
        gatewayMs,
        upstreamConnectMs: moaRes.elapsedMs,
        queueWaitMs: 0,
        ttftMs: moaRes.elapsedMs,
        itlP50Ms: 0,
        itlP99Ms: 0,
        backendId: moaRes.winnerBackendId
      }),
      3
    )
    const moaTimingHeader = formatMoaOaTimingHeader({
      baseTimingHeader: baseTiming,
      fanoutCount: moaRes.fanoutCount,
      arbiter: moaRes.arbiter
    })
    const moaHeaders: Record<string, string> = {
      "cache-control": "no-store, private",
      "x-content-type-options": "nosniff",
      "x-openagents-min-tier": normalized.effectiveMinTier,
      "x-openagents-served-tier": moaRes.servedTier,
      "x-oa-backend": moaRes.winnerBackendId,
      "x-oa-fleet-backend": moaRes.winnerBackendId,
      "x-oa-plane": "3",
      "x-oa-timing": moaTimingHeader,
      "x-oa-moa-arbiter": moaRes.arbiter,
      "x-oa-moa-fanout": String(moaRes.fanoutCount),
      ...(moaRes.teeHeaderValue !== null ? { "x-openagents-tee": moaRes.teeHeaderValue } : {}),
      ...(normalized.quantHint ? { "x-oa-quant-hint": normalized.quantHint } : {}),
      ...(vlmRewriteResult !== null
        ? { "x-oa-vlm-reuse-bps": String(vlmRewriteResult.overallReuseBps) }
        : {})
    }

    if (normalized.stream) {
      return HttpServerResponse.stream(
        buildMoaSseByteStream({
          result: moaRes,
          completionId,
          timingHeader: moaTimingHeader,
          onSettledUsage: settleMoaUsageEffect
        }),
        {
          status: 200,
          headers: {
            ...moaHeaders,
            "content-type": "text/event-stream; charset=utf-8",
            "x-accel-buffering": "no"
          }
        }
      )
    }

    return HttpServerResponse.text(JSON.stringify(buildMoaCompletionJsonPayload(moaRes, completionId)), {
      status: 200,
      headers: {
        ...moaHeaders,
        "content-type": "application/json; charset=utf-8"
      }
    })
  })

export const executeChatStreamAndBufferedResponseEffect = (input: {
  readonly req: HttpServerRequest.HttpServerRequest
  readonly upstream: Response
  readonly activeLease: InflightTurnLease | null
  readonly controller: AbortController
  readonly isPsionicRoute: boolean
  readonly normalized: NormalizedInferenceRequest
  readonly rawRequestedModelStr: string
  readonly estimatedPromptTokens: number
  readonly effectiveServedTier: MeshPrivacyTier
  readonly teeHeaderValue: string | null
  readonly chosenBackendId: string
  readonly chosenPlane: FleetComputePlane | null
  readonly chosenPylonPubkey: string | undefined
  readonly chosenEndpointUrl: string | undefined
  readonly capturedSwarmEnvelope: SwarmAuditEnvelope | null
  readonly splitPlan: ModeS2SplitPlan | undefined
  readonly splitOverlay: ModeS2SplitDispatchOverlay | null
  readonly webSearchOutcome: PlaygroundWebSearchOutcome | null
  readonly vlmRewriteResult: VlmMultimodalRewriteOutput | null
  readonly isPlaygroundZdr: boolean
  readonly isFreeTier: boolean
  readonly meterCredits: boolean
  readonly creditLedger: CreditLedgerServiceApi | null
  readonly meshService: MeshServiceApi | null
  readonly swarmXp: SwarmXpRewardsServiceApi | null
  readonly nostrPublisher: NostrRelayPublisherApi
  readonly gatewayCheckerPrivkey: string
  readonly checkerAuditUrl: string | undefined
  readonly validatorAccountId: string | undefined
  readonly fetchImpl: typeof fetch
  readonly options: InferenceRoutesOptions | undefined
  readonly billingAccountId: string
  readonly billingTeamId: string | undefined
  readonly principal: AuthPrincipal
  readonly conversationHint: string | undefined
  readonly gatewayStartMs: number
  readonly dispatchStartMs: number
  readonly gatewayMs: number
  readonly headersArrivedMs: number
  readonly upstreamConnectMs: number
  readonly socketReused: boolean
  readonly queueWaitMs: number
  readonly upstreamContentType: string
  readonly sseKeepaliveIntervalMs: number
  readonly gatewayRequestId: string
  readonly gatewayCreatedAtMs: number
  readonly gatewayControls: GatewayRoutingControls
  readonly gatewayV1: GatewayV1ServiceApi | null
  readonly heldTaskBudgetMicros: number
  readonly activeExperimentSlug: string | null
  readonly activeExperimentVariant: string | null
}): Effect.Effect<HttpServerResponse.HttpServerResponse, InferenceGatewayError> =>
  Effect.gen(function*() {
    const {
      req,
      upstream,
      activeLease,
      controller,
      isPsionicRoute,
      normalized,
      rawRequestedModelStr,
      estimatedPromptTokens,
      effectiveServedTier,
      teeHeaderValue,
      chosenBackendId,
      chosenPlane,
      chosenPylonPubkey,
      chosenEndpointUrl,
      capturedSwarmEnvelope,
      splitPlan,
      splitOverlay,
      webSearchOutcome,
      vlmRewriteResult,
      isPlaygroundZdr,
      isFreeTier,
      meterCredits,
      creditLedger,
      meshService,
      swarmXp,
      nostrPublisher,
      gatewayCheckerPrivkey,
      checkerAuditUrl,
      validatorAccountId,
      fetchImpl,
      options,
      billingAccountId,
      billingTeamId,
      principal,
      conversationHint,
      gatewayStartMs,
      dispatchStartMs,
      gatewayMs,
      headersArrivedMs,
      upstreamConnectMs,
      socketReused,
      queueWaitMs,
      upstreamContentType,
      sseKeepaliveIntervalMs,
      gatewayRequestId,
      gatewayCreatedAtMs,
      gatewayControls,
      gatewayV1,
      heldTaskBudgetMicros,
      activeExperimentSlug,
      activeExperimentVariant
    } = input

    const shouldBillTurn = meterCredits && chosenPlane !== 0 && !isFreeTier
    const shouldRecordUsage = meterCredits && chosenPlane !== 0
    const expectedIr7HeaderRaw = req.headers["x-oa-expected-ir7-commit"]
    const expectedIr7Header =
      typeof expectedIr7HeaderRaw === "string" ? expectedIr7HeaderRaw.trim() : undefined

    const recordUsageDeductionEffect = (usage: ParsedInferenceUsage | null): Effect.Effect<void> =>
      Effect.gen(function*() {
        if (chosenPlane === 3) {
          const plane3Res = yield* executePlane3PostTurnSettlementEffect({
            meshService,
            swarmXp,
            nostrPublisher,
            checkerPrivateKeyHex: gatewayCheckerPrivkey,
            checkerAuditUrl,
            ir7Checker: options?.ir7Checker,
            validatorAccountId,
            fetchImpl,
            envelope: capturedSwarmEnvelope,
            chosenBackendId,
            chosenPylonPubkey,
            chosenEndpointUrl,
            splitPlan,
            billingAccountId,
            billingTeamId,
            meterCredits: shouldBillTurn,
            isFreeTier,
            model: normalized.model,
            requestedLoraId: normalized.requestedLoraId,
            resolvedCheckpoint: normalized.resolvedCheckpoint,
            usage,
            conversationId: conversationHint,
            expectedIr7CommitSha256: expectedIr7Header
          })
          if (plane3Res.settledBuyerDebit) return
        }
        if (!shouldRecordUsage || !creditLedger || !usage) return
        const hasTokens = usage.inputTokens > 0 || usage.outputTokens > 0
        const costMicros = !shouldBillTurn
          ? 0
          : computeInferenceCostMicros({
              model: normalized.model,
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              cachedInputTokens: usage.cachedInputTokens
            })
        if (costMicros <= 0 && !hasTokens) return
        const reasoningTokens = Math.min(
          usage.outputTokens,
          Math.max(0, usage.reasoningTokens ?? 0)
        )
        const visibleOutputTokens = Math.max(0, usage.outputTokens - reasoningTokens)
        yield* creditLedger
          .deduct({
            accountId: billingAccountId,
            ...(billingTeamId ? { teamId: billingTeamId, actorAccountId: principal.accountId } : {}),
            amountMicros: costMicros,
            reason: `inference:${normalized.model}`,
            model: normalized.model,
            inputTokens: usage.inputTokens,
            outputTokens: visibleOutputTokens,
            cachedTokens: usage.cachedInputTokens,
            reasoningTokens
          })
          .pipe(Effect.ignore)
      })

    if (normalized.stream && upstream.ok && upstream.body) {
      const reader = upstream.body.getReader()
      const decoder = new TextDecoder()
      const encoder = new TextEncoder()
      const initialTimingHeader = injectPlaneIntoOaTiming(
        formatOaTimingHeader({
          gatewayMs,
          upstreamConnectMs,
          queueWaitMs,
          ttftMs: headersArrivedMs,
          itlP50Ms: 0,
          itlP99Ms: 0,
          backendId: chosenBackendId
        }),
        chosenPlane
      )

      const bytesStream = Stream.callback<Uint8Array>((queue) =>
        Effect.gen(function*() {
          let active = true
          let queueClosed = false
          let waitingForUpstream = false
          let sawTerminalChunk = false
          let sseCarry = ""
          let latestUsage: ParsedInferenceUsage | null = null
          let deducted = false
          let firstTokenAtMs: number | null = null
          let prevTokenAtMs: number | null = null
          let streamedTokenChunks = 0
          const itlSamplesMs: Array<number> = []
          const keepaliveBytes = encoder.encode(": keepalive\n\n")

          const flushDeductionEffect: Effect.Effect<void> = Effect.suspend(() => {
            if (deducted) return Effect.void
            deducted = true
            const effectiveUsage: ParsedInferenceUsage | null =
              latestUsage !== null && (latestUsage.inputTokens > 0 || latestUsage.outputTokens > 0)
                ? latestUsage
                : streamedTokenChunks > 0
                  ? {
                      inputTokens: Math.max(1, estimatedPromptTokens),
                      outputTokens: streamedTokenChunks,
                      cachedInputTokens: 0
                    }
                  : null
            return recordUsageDeductionEffect(effectiveUsage)
          })

          const processSseChunk = (chunkText: string, flushTail: boolean): string => {
            sseCarry += chunkText
            const lines = sseCarry.split("\n")
            sseCarry = flushTail ? "" : (lines.pop() ?? "")
            let out = ""
            for (let i = 0; i < lines.length; i++) {
              const rawLine = lines[i]!
              const trimmed = rawLine.trim()
              if (trimmed.startsWith("data:")) {
                const payload = trimmed.slice(5).trim()
                if (!sawTerminalChunk && isTerminalSseDataPayload(payload)) {
                  sawTerminalChunk = true
                }
                if (payload && payload !== "[DONE]" && hasSseTokenDelta(payload)) {
                  const nowTokenMs = performance.now()
                  streamedTokenChunks += 1
                  if (firstTokenAtMs === null) {
                    firstTokenAtMs = nowTokenMs
                    activeLease?.markFirstToken()
                  } else if (prevTokenAtMs !== null) {
                    itlSamplesMs.push(Math.max(0, nowTokenMs - prevTokenAtMs))
                  }
                  prevTokenAtMs = nowTokenMs
                }
                if (payload && payload !== "[DONE]" && payload.includes("usage")) {
                  const found = extractUsageFromJsonBody(payload)
                  if (found) latestUsage = found
                }
              }
              const rewritten = isPsionicRoute
                ? rawLine
                : rewriteVertexThoughtSseLine(rawLine, { modelId: normalized.model })
              const isTrailingFinalLine = flushTail && i === lines.length - 1
              out += isTrailingFinalLine ? rewritten : `${rewritten}\n`
            }
            return out
          }

          const keepaliveFiber =
            sseKeepaliveIntervalMs > 0
              ? yield* Effect.forkScoped(
                  Effect.forever(
                    Effect.sleep(Duration.millis(sseKeepaliveIntervalMs)).pipe(
                      Effect.andThen(
                        Effect.suspend(() =>
                          active && !queueClosed && waitingForUpstream
                            ? Queue.offer(queue, keepaliveBytes).pipe(Effect.asVoid)
                            : Effect.void
                        )
                      )
                    )
                  )
                )
              : null

          yield* Effect.addFinalizer(() =>
            Effect.gen(function*() {
              active = false
              queueClosed = true
              waitingForUpstream = false
              activeLease?.release({ ok: sawTerminalChunk, status: upstream.status })
              if (keepaliveFiber !== null) yield* Fiber.interrupt(keepaliveFiber)
              yield* flushDeductionEffect
              controller.abort()
              yield* Effect.tryPromise(() => reader.cancel()).pipe(Effect.ignore)
            })
          )

          yield* Effect.forkScoped(
            Effect.gen(function*() {
              if (webSearchOutcome !== null) {
                yield* Queue.offer(
                  queue,
                  encoder.encode(formatWebSearchSseComment(webSearchOutcome))
                ).pipe(Effect.ignore)
              }
              while (active) {
                waitingForUpstream = true
                const readResult = yield* Effect.tryPromise(() => reader.read()).pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      waitingForUpstream = false
                    })
                  )
                )
                if (!active || readResult.done) break
                if (readResult.value && readResult.value.byteLength > 0) {
                  const decoded = decoder.decode(readResult.value, { stream: true })
                  const rewrittenText = processSseChunk(decoded, false)
                  if (rewrittenText.length > 0) {
                    yield* Queue.offer(queue, encoder.encode(rewrittenText))
                  }
                }
              }
              if (active) {
                const finalTail = decoder.decode()
                if (finalTail.length > 0) {
                  const completeText = processSseChunk(finalTail, false)
                  if (completeText.length > 0) {
                    yield* Queue.offer(queue, encoder.encode(completeText))
                  }
                }
                if (sseCarry.length > 0) {
                  if (isFlushableTrailingSseLine(sseCarry)) {
                    const flushedText = processSseChunk("", true)
                    if (flushedText.length > 0) {
                      yield* Queue.offer(queue, encoder.encode(`${flushedText}\n\n`))
                    }
                  } else {
                    sseCarry = ""
                  }
                }
              }
            }).pipe(
              Effect.ignore,
              Effect.ensuring(
                Effect.gen(function*() {
                  waitingForUpstream = false
                  if (keepaliveFiber !== null) yield* Fiber.interrupt(keepaliveFiber)
                  const streamDoneMs = performance.now()
                  const ttftMs =
                    firstTokenAtMs !== null
                      ? Math.max(0, firstTokenAtMs - dispatchStartMs)
                      : headersArrivedMs
                  const itlP50Ms = computePercentileMs(itlSamplesMs, 50)
                  const itlP99Ms = computePercentileMs(itlSamplesMs, 99)
                  const finalTiming: InferenceSplitTiming = {
                    gatewayMs,
                    upstreamConnectMs,
                    queueWaitMs,
                    ttftMs,
                    itlP50Ms,
                    itlP99Ms,
                    e2eMs: Math.max(0, streamDoneMs - gatewayStartMs),
                    cachedTokens: latestUsage?.cachedInputTokens ?? 0,
                    promptTokens: latestUsage?.inputTokens ?? estimatedPromptTokens,
                    completionTokens: latestUsage?.outputTokens ?? streamedTokenChunks,
                    backendId: chosenBackendId,
                    socketReused
                  }
                  activeLease?.release({ ok: sawTerminalChunk, status: upstream.status })
                  options?.onTimingSample?.(finalTiming)
                  if (active && !controller.signal.aborted && !queueClosed) {
                    if (!sawTerminalChunk) {
                      const errFrame = `\ndata: ${JSON.stringify({
                        error: {
                          message: STREAM_INTERRUPTED_ERROR_MESSAGE,
                          type: "server_error",
                          code: STREAM_INTERRUPTED_ERROR_CODE
                        }
                      })}\n\n`
                      yield* Queue.offer(queue, encoder.encode(errFrame)).pipe(Effect.ignore)
                    } else {
                      const timingComment = injectPlaneIntoOaTiming(
                        formatOaTimingSseComment(finalTiming),
                        chosenPlane
                      )
                      yield* Queue.offer(queue, encoder.encode(timingComment)).pipe(Effect.ignore)
                    }
                  }
                  queueClosed = true
                  yield* flushDeductionEffect
                  yield* Queue.end(queue).pipe(Effect.ignore)
                })
              )
            )
          )
        })
      )
      const streamCatalogModel = findGatewayCatalogModel(
        normalized.rawBaseModel || normalized.model || rawRequestedModelStr
      )
      const streamHeaders = buildGatewayReceiptHeaders({
        requestId: gatewayRequestId,
        whiteLabel: gatewayControls.whiteLabel,
        baseHeaders: {
          "content-type": upstreamContentType,
          "cache-control": "no-store, private",
          "x-accel-buffering": "no",
          "x-content-type-options": "nosniff",
          "x-openagents-min-tier": normalized.effectiveMinTier,
          "x-openagents-served-tier": effectiveServedTier,
          "x-oa-backend": chosenBackendId,
          "x-oa-fleet-backend": chosenBackendId,
          "x-oa-upstream-socket-reused": socketReused ? "1" : "0",
          "x-oa-timing": initialTimingHeader,
          ...(chosenPlane !== null ? { "x-oa-plane": String(chosenPlane) } : {}),
          ...(teeHeaderValue !== null ? { "x-openagents-tee": teeHeaderValue } : {}),
          ...(isPlaygroundZdr ? { "x-oa-playground-zdr": "1" } : {}),
          ...(normalized.quantHint ? { "x-oa-quant-hint": normalized.quantHint } : {}),
          ...(vlmRewriteResult !== null
            ? { "x-oa-vlm-reuse-bps": String(vlmRewriteResult.overallReuseBps) }
            : {}),
          ...(splitOverlay ? splitOverlay.responseHeaders : {}),
          ...(webSearchOutcome !== null
            ? {
                "x-oa-web-search": webSearchOutcome.status,
                "x-oa-web-search-results": String(webSearchOutcome.results.length)
              }
            : {})
        },
        atLevel: streamCatalogModel?.atLevel ?? null,
        merkleRoot: streamCatalogModel?.modelMerkleRoot ?? null,
        experimentVariant: activeExperimentVariant
      })
      if (gatewayControls.taskBudgetId && gatewayV1 && heldTaskBudgetMicros > 0) {
        yield* gatewayV1.settleTaskBudgetHold({
          accountId: billingAccountId,
          budgetId: gatewayControls.taskBudgetId,
          holdMicros: heldTaskBudgetMicros,
          actualMicros: 0
        })
      }
      return HttpServerResponse.stream(bytesStream, {
        status: upstream.status,
        headers: streamHeaders
      })
    }

    const rawBodyText = yield* Effect.tryPromise({
      try: () => upstream.text(),
      catch: () =>
        new InferenceGatewayError({ message: "Failed reading upstream inference response." })
    })
    const jsonDoneMs = performance.now()
    activeLease?.release({ ok: upstream.ok, status: upstream.status })
    const bodyText =
      upstream.ok && !isPsionicRoute
        ? rewriteVertexThoughtJsonPayload(rawBodyText, { modelId: normalized.model })
        : rawBodyText
    const parsedJsonUsage = upstream.ok ? extractUsageFromJsonBody(bodyText) : null
    if (upstream.ok && (parsedJsonUsage || chosenPlane === 3)) {
      yield* recordUsageDeductionEffect(parsedJsonUsage)
    }

    const nonStreamTtftMs = Math.max(0, jsonDoneMs - dispatchStartMs)
    const nonStreamTiming: InferenceSplitTiming = {
      gatewayMs,
      upstreamConnectMs,
      queueWaitMs,
      ttftMs: nonStreamTtftMs,
      itlP50Ms: 0,
      itlP99Ms: 0,
      e2eMs: Math.max(0, jsonDoneMs - gatewayStartMs),
      cachedTokens: parsedJsonUsage?.cachedInputTokens ?? 0,
      promptTokens: parsedJsonUsage?.inputTokens ?? estimatedPromptTokens,
      completionTokens: parsedJsonUsage?.outputTokens ?? 0,
      backendId: chosenBackendId,
      socketReused
    }
    options?.onTimingSample?.(nonStreamTiming)
    const nonStreamTimingHeader = injectPlaneIntoOaTiming(
      formatOaTimingHeader(nonStreamTiming),
      chosenPlane
    )

    const resolvedModelForReceipt =
      normalized.rawBaseModel || normalized.model || rawRequestedModelStr
    const nonStreamCatalogModel = findGatewayCatalogModel(resolvedModelForReceipt)
    const nonStreamReceipt: GatewayBillingReceipt = computeGatewayBillingReceipt({
      model: resolvedModelForReceipt,
      inputTokens: parsedJsonUsage?.inputTokens ?? estimatedPromptTokens,
      outputTokens: parsedJsonUsage?.outputTokens ?? 0,
      cachedInputTokens: parsedJsonUsage?.cachedInputTokens ?? 0,
      zeroCharge: chosenPlane === 0 || isFreeTier,
      ceiling: gatewayControls.ceiling
    })
    const nonStreamAtLevel =
      chosenPlane === 0 || chosenPlane === 1 ? 4 : nonStreamCatalogModel?.atLevel ?? 1
    const nonStreamMerkle = nonStreamCatalogModel?.modelMerkleRoot ?? null
    if (gatewayControls.taskBudgetId && gatewayV1 && heldTaskBudgetMicros > 0) {
      yield* gatewayV1.settleTaskBudgetHold({
        accountId: billingAccountId,
        budgetId: gatewayControls.taskBudgetId,
        holdMicros: heldTaskBudgetMicros,
        actualMicros: upstream.ok ? nonStreamReceipt.billed_cost_usd_micros : 0
      })
    }
    if (gatewayV1) {
      const completedAtMs = Date.now()
      yield* gatewayV1.recordUsageReceipt({
        requestId: gatewayRequestId,
        accountId: billingAccountId,
        teamId: billingTeamId ?? null,
        apiKeyId: principal.meshApiKeyId ?? null,
        apiKeyLabel: principal.label,
        model: resolvedModelForReceipt,
        endpoint: "/api/v1/chat/completions",
        status: upstream.ok ? "settled" : "failed",
        promptTokens: parsedJsonUsage?.inputTokens ?? estimatedPromptTokens,
        completionTokens: parsedJsonUsage?.outputTokens ?? 0,
        cacheReadInputTokens: parsedJsonUsage?.cachedInputTokens ?? 0,
        cacheWriteInputTokens: 0,
        cacheReported: (parsedJsonUsage?.cachedInputTokens ?? 0) > 0,
        billedCostUsdMicros: upstream.ok ? nonStreamReceipt.billed_cost_usd_micros : 0,
        listCostUsdMicros: upstream.ok ? nonStreamReceipt.list_cost_usd_micros : 0,
        savedUsdMicros: upstream.ok ? nonStreamReceipt.saved_usd_micros : 0,
        plane:
          chosenPlane === 0 || chosenPlane === 1 || chosenPlane === 2 || chosenPlane === 3
            ? chosenPlane
            : null,
        atLevel:
          nonStreamAtLevel === 1 ||
          nonStreamAtLevel === 2 ||
          nonStreamAtLevel === 3 ||
          nonStreamAtLevel === 4
            ? nonStreamAtLevel
            : null,
        modelMerkleRoot: nonStreamMerkle,
        totalLatencyMs: Math.max(0, Math.round(jsonDoneMs - gatewayStartMs)),
        timeToFirstTokenMs: null,
        routingOverheadMs: null,
        experimentSlug: activeExperimentSlug,
        experimentVariant: activeExperimentVariant,
        taskBudgetId: gatewayControls.taskBudgetId,
        createdAtMs: gatewayCreatedAtMs,
        completedAtMs
      })
    }
    const enrichedBodyText =
      upstream.ok && upstreamContentType.toLowerCase().includes("json")
        ? enrichBufferedChatJsonWithReceipt({
            bodyText,
            requestId: gatewayRequestId,
            billing: nonStreamReceipt,
            whiteLabel: gatewayControls.whiteLabel,
            plane: chosenPlane,
            atLevel: nonStreamAtLevel,
            merkleRoot: nonStreamMerkle,
            experimentVariant: activeExperimentVariant
          })
        : bodyText

    const nonStreamHeaders = buildGatewayReceiptHeaders({
      requestId: gatewayRequestId,
      whiteLabel: gatewayControls.whiteLabel,
      baseHeaders: {
        "cache-control": "no-store, private",
        "x-content-type-options": "nosniff",
        "x-openagents-min-tier": normalized.effectiveMinTier,
        "x-openagents-served-tier": effectiveServedTier,
        "x-oa-backend": chosenBackendId,
        "x-oa-fleet-backend": chosenBackendId,
        "x-oa-upstream-socket-reused": socketReused ? "1" : "0",
        "x-oa-timing": nonStreamTimingHeader,
        ...(chosenPlane !== null ? { "x-oa-plane": String(chosenPlane) } : {}),
        ...(teeHeaderValue !== null ? { "x-openagents-tee": teeHeaderValue } : {}),
        ...(isPlaygroundZdr ? { "x-oa-playground-zdr": "1" } : {}),
        ...(normalized.quantHint ? { "x-oa-quant-hint": normalized.quantHint } : {}),
        ...(vlmRewriteResult !== null
          ? { "x-oa-vlm-reuse-bps": String(vlmRewriteResult.overallReuseBps) }
          : {}),
        ...(splitOverlay ? splitOverlay.responseHeaders : {}),
        ...(webSearchOutcome !== null
          ? {
              "x-oa-web-search": webSearchOutcome.status,
              "x-oa-web-search-results": String(webSearchOutcome.results.length)
            }
          : {})
      },
      billing: upstream.ok ? nonStreamReceipt : undefined,
      atLevel: nonStreamAtLevel,
      merkleRoot: nonStreamMerkle,
      experimentVariant: activeExperimentVariant
    })

    return HttpServerResponse.text(enrichedBodyText, {
      status: upstream.status,
      contentType: upstreamContentType,
      headers: nonStreamHeaders
    })
  })
