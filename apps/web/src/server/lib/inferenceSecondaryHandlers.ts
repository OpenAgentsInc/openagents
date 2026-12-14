import crypto from "node:crypto"
import { performance } from "node:perf_hooks"
import { Effect, Queue, Stream } from "effect"
import * as Schema from "effect/Schema"
import { type HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  computeInferenceCostMicros,
  STARTER_CREDIT_DOLLARS
} from "@openagentsinc/shared/credits.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { estimateAnthropicInputTokens } from "@openagentsinc/shared/gateway.ts"
import { meshPrivacyTierSatisfies } from "@openagentsinc/shared/mesh.ts"
import { decodeInferenceRequestBodyStream } from "@openagentsinc/shared/node/inference-compression.ts"
import { Auth, AuthError } from "../Auth.ts"
import type { CompanyAlignmentLoraServiceApi } from "../CompanyAlignmentLoraService.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"
import type { CreditLedgerServiceApi } from "../CreditLedgerService.ts"
import type { DesktopHostHubApi } from "../DesktopHostHub.ts"
import type { MeshServiceApi } from "../MeshService.ts"
import { resolveEffectiveBillingTarget } from "../resolveEffectiveBillingTarget.ts"
import type { SwarmXpRewardsServiceApi } from "../SwarmXpRewardsService.ts"
import type { TeamProjectStoreApi } from "../TeamProjectStore.ts"
import {
  buildTranslatedChatRequest,
  translateLiveChatHttpResponse
} from "./gatewayWireBridge.ts"
import {
  assertUsdOnlyWebPayload,
  TcoPlaneTelemetryInputSchema,
  type EvaluateTcoWakeupCycleInput,
  type FleetTcoWakeupControllerApi,
  type TcoPlaneTelemetryInput
} from "./fleetTcoWakeupController.ts"
import {
  buildExpectedRequestUrl,
  InferenceGatewayError,
  isPrincipalAuthorizedForInference,
  jsonResponse,
  loadCompanyAlignmentCheckpoints,
  normalizeCompletionsRequestBody,
  resolveCheckpointOrgId,
  type InferenceRoutesOptions
} from "./inferenceRequestNormalization.ts"
import {
  extractUsageFromJsonBody,
  hasSseTokenDelta,
  injectPlaneIntoOaTiming,
  isFlushableTrailingSseLine,
  isTerminalSseDataPayload,
  meshTierToOaciAtLevel,
  performPsionicFleetFetch,
  type ParsedInferenceUsage,
  type SwarmAuditEnvelope
} from "./inferenceUpstreamDispatch.ts"
import type { NostrRelayPublisherApi } from "./nostrRelayPublisher.ts"
import type { OaciSwarmDispatcher } from "./oaciSwarmDispatch.ts"
import {
  deriveTenantCacheSalt,
  projectOwnedHostCandidates,
  resolvePsionicSaltSecret,
  type FleetOwnedNodeCandidate,
  type FleetPylonSwarmCandidate,
  type OaFleetRouter
} from "./oaFleetRouter.ts"
import type {
  PlaygroundCheckpointMode,
  PlaygroundCheckpointRegistry,
  RegisterPlaygroundCheckpointInput
} from "./playgroundCheckpoints.ts"
import {
  buildModeS2SplitDispatchOverlay,
  executePlane3PostTurnSettlementEffect
} from "./swarmTurnSettlementHook.ts"
import {
  computePercentileMs,
  formatOaTimingHeader,
  formatOaTimingSseComment,
  getUpstreamTransportTelemetry,
  parseUpstreamQueueWaitHeaderMs,
  type InferenceSplitTiming
} from "./upstreamPool.ts"

export interface InferenceSecondaryHandlersContext {
  readonly auth: ReturnType<typeof Auth.make>
  readonly env: Readonly<Record<string, string | undefined>>
  readonly hostedCloud: boolean
  readonly maxDecodedBytes: number
  readonly creditLedger: CreditLedgerServiceApi | null
  readonly teamProjectStore: TeamProjectStoreApi | null
  readonly meshService: MeshServiceApi | null
  readonly desktopHostHub: DesktopHostHubApi | null
  readonly swarmXp: SwarmXpRewardsServiceApi | null
  readonly companyAlignment: CompanyAlignmentLoraServiceApi | null
  readonly convexAdmin: ConvexAdminClientApi | null
  readonly checkpointRegistry: PlaygroundCheckpointRegistry
  readonly fleetRouter: OaFleetRouter
  readonly fetchImpl: typeof fetch
  readonly oaciDispatcher: OaciSwarmDispatcher
  readonly nostrPublisher: NostrRelayPublisherApi
  readonly gatewayCheckerPrivkey: string
  readonly checkerAuditUrl: string | undefined
  readonly validatorAccountId: string | undefined
  readonly tcoWakeupController: FleetTcoWakeupControllerApi
  readonly options: InferenceRoutesOptions | undefined
  readonly handleChatCompletions: (
    req: HttpServerRequest.HttpServerRequest,
    bodyTextOverride?: string
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse>
}

export const createInferenceSecondaryHandlers = (ctx: InferenceSecondaryHandlersContext) => {
  const {
    auth,
    env,
    hostedCloud,
    maxDecodedBytes,
    creditLedger,
    teamProjectStore,
    meshService,
    desktopHostHub,
    swarmXp,
    companyAlignment,
    convexAdmin,
    checkpointRegistry,
    fleetRouter,
    fetchImpl,
    oaciDispatcher,
    nostrPublisher,
    gatewayCheckerPrivkey,
    checkerAuditUrl,
    validatorAccountId,
    tcoWakeupController,
    options,
    handleChatCompletions
  } = ctx

  const handleCompletions = (req: HttpServerRequest.HttpServerRequest) =>
    Effect.gen(function*() {
      const gatewayStartMs = performance.now()
      const expectedUrl = buildExpectedRequestUrl(req)
      const principal = yield* auth.resolveHeaders(req.headers, req.method, expectedUrl)
      if (!isPrincipalAuthorizedForInference(principal, env)) {
        return yield* jsonResponse(
          {
            error: "This account or key is not authorized for OpenAgents hosted completions.",
            code: "forbidden"
          },
          403
        )
      }

      const rawTeamHeader = req.headers["x-openagents-team-id"]
      const requestedTeamId = typeof rawTeamHeader === "string" ? rawTeamHeader.trim() : ""

      const meterCredits =
        creditLedger !== null &&
        principal.authMethod !== "dev_local" &&
        principal.authMethod !== "nip98" &&
        principal.accountId.trim().length > 0

      const resolvedBilling = yield* resolveEffectiveBillingTarget({
        accountId: principal.accountId,
        email: principal.email,
        organizationId: principal.organizationId,
        requestedTeamId,
        strictTeamMembership: true,
        teamProjectStore,
        creditLedger: meterCredits ? creditLedger : null
      })
      if (!resolvedBilling.ok) {
        return yield* jsonResponse(
          { error: resolvedBilling.error, code: "forbidden" },
          resolvedBilling.status
        )
      }
      const billingTeamId = resolvedBilling.billingTeamId
      const billingAccountId = resolvedBilling.billingAccountId

      const decodedBody = yield* Effect.tryPromise({
        try: () =>
          decodeInferenceRequestBodyStream(
            Stream.toReadableStream(req.stream),
            req.headers,
            maxDecodedBytes
          ),
        catch: () => new InferenceGatewayError({ message: "Unable to read request body." })
      })
      if (!decodedBody.ok) {
        return yield* jsonResponse(
          { error: decodedBody.error, code: decodedBody.code },
          decodedBody.status
        )
      }
      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(decodedBody.text)
      } catch {
        return yield* jsonResponse({ error: "not JSON", code: "invalid_json" }, 400)
      }

      const rawMinTierHeader = req.headers["x-openagents-min-tier"]
      const headerMinTier =
        typeof rawMinTierHeader === "string" ? rawMinTierHeader.trim() : undefined
      const rawPrivateHeader = req.headers["x-openagents-private"]
      const headerPrivate =
        typeof rawPrivateHeader === "string" &&
        (rawPrivateHeader.trim() === "1" || rawPrivateHeader.trim().toLowerCase() === "true")
      const rawPreferOwnedHeader = req.headers["x-openagents-prefer-owned"]
      const headerPreferOwned =
        typeof rawPreferOwnedHeader === "string" &&
        (rawPreferOwnedHeader.trim() === "1" ||
          rawPreferOwnedHeader.trim().toLowerCase() === "true")
      const rawPrivateHostHeader = req.headers["x-openagents-private-host"]
      const headerPrivateHostId =
        typeof rawPrivateHostHeader === "string" && rawPrivateHostHeader.trim().length > 0
          ? rawPrivateHostHeader.trim()
          : undefined
      const rawZoneHeader = req.headers["x-openagents-preferred-zone"]
      const preferredZone =
        typeof rawZoneHeader === "string" && rawZoneHeader.trim().length > 0
          ? rawZoneHeader.trim()
          : undefined

      const rawZdrHeader = req.headers["x-openagents-zdr"]
      const headerZdr =
        typeof rawZdrHeader === "string" &&
        (rawZdrHeader.trim() === "1" || rawZdrHeader.trim().toLowerCase() === "true")
      const checkpointOrgId = resolveCheckpointOrgId(principal, billingTeamId ?? requestedTeamId)
      yield* checkpointRegistry.hydrateForOrgEffect(checkpointOrgId)
      const extraCheckpoints = yield* loadCompanyAlignmentCheckpoints(
        companyAlignment,
        checkpointOrgId
      )

      const normalized = normalizeCompletionsRequestBody(parsedJson, {
        headerMinTier,
        keyMinTier: principal.meshApiKeyMinTier,
        checkpointRegistry,
        orgId: checkpointOrgId,
        extraCheckpoints
      })
      if (!normalized.ok) {
        return yield* jsonResponse(
          { error: normalized.error, code: normalized.code },
          normalized.status
        )
      }

      const effectiveIsPrivate = normalized.value.isPrivate || headerPrivate
      const effectivePreferOwned = normalized.value.preferOwned || headerPreferOwned
      const targetPrivateHostId = headerPrivateHostId ?? normalized.value.targetPrivateHostId

      if (!effectiveIsPrivate && meterCredits && creditLedger.enforceBalance) {
        const summary =
          resolvedBilling.summary ?? (yield* creditLedger.getAccountSummary(billingAccountId))
        if (summary.balanceUsdMicros <= 0) {
          const expired = Boolean(summary.starterGrant?.expired)
          return yield* jsonResponse(
            {
              error: billingTeamId
                ? "This team's OpenAgents credit balance is $0.00."
                : summary.starterClaimed && expired
                  ? `Your $${STARTER_CREDIT_DOLLARS} starter credits have expired.`
                  : "Your OpenAgents credit balance is $0.00.",
              code: "credits_exhausted_or_expired",
              scope: billingTeamId ? "team" : "personal",
              ...(billingTeamId ? { teamId: billingTeamId } : {}),
              balanceUsdMicros: 0
            },
            402
          )
        }
      }

      let dynamicOwnedNodes: ReadonlyArray<FleetOwnedNodeCandidate> = []
      let dynamicSwarmPylons: ReadonlyArray<FleetPylonSwarmCandidate> = []
      if (meshService !== null) {
        const snap = yield* meshService.listRoutingCandidates(principal.accountId, {
          targetPrivateHostId,
          hostedCloud
        })
        dynamicOwnedNodes = snap.ownedNodes
        dynamicSwarmPylons = snap.swarmPylons
      } else if (desktopHostHub !== null && principal.accountId.trim().length > 0) {
        const hostsRes = yield* desktopHostHub
          .listHosts(principal.accountId)
          .pipe(Effect.orElseSucceed(() => ({ hosts: [], audit: [] })))
        dynamicOwnedNodes = projectOwnedHostCandidates(hostsRes.hosts, principal.accountId, {
          hostedCloud
        })
      }

      const resolvedCompSaltSecret = resolvePsionicSaltSecret(
        env["OA_PSIONIC_SALT_SECRET"],
        env["OA_SESSION_SECRET"]
      )
      const baseCacheSalt = deriveTenantCacheSalt(principal.accountId, resolvedCompSaltSecret)
      const psionicCacheSalt = crypto
        .createHmac("sha256", baseCacheSalt || "oa-playground-zdr")
        .update(crypto.randomUUID())
        .digest("hex")

      const promptAffinitySource =
        typeof normalized.value.upstreamBody["prompt"] === "string"
          ? normalized.value.upstreamBody["prompt"].slice(0, 1024)
          : JSON.stringify(normalized.value.upstreamBody["prompt"]).slice(0, 1024)
      const affinityKey = crypto
        .createHmac("sha256", psionicCacheSalt)
        .update(`completions:${normalized.value.model}:${promptAffinitySource}`)
        .digest("hex")

      if (fleetRouter.getBackends().length > 0) {
        yield* fleetRouter.ensureFreshHealth(fetchImpl, {
          maxStaleMs: 15_000,
          timeoutMs: 1_500,
          convexAdmin
        })
      }
      const compRequireZdr = normalized.value.requireZdr || headerZdr
      const compRequireTee = compRequireZdr || normalized.value.minAtLevel >= 4
      const fleetPlan = fleetRouter.selectRoutePlan({
        requireTee: compRequireTee,
        requireZdr: compRequireZdr,
        isPrivate: effectiveIsPrivate,
        preferOwned: effectivePreferOwned,
        targetPrivateHostId,
        accountId: principal.accountId,
        effectiveMinTier: normalized.value.effectiveMinTier,
        minAtLevel: normalized.value.minAtLevel,
        explicitSwarmMode: normalized.value.explicitSwarmMode,
        expectedModelMerkleRoot: env["OA_PSIONIC_MODEL_MERKLE_ROOT"],
        estimatedPromptTokens: normalized.value.estimatedPromptTokens,
        affinityKey,
        modelFamily: normalized.value.modelFamily,
        requireCompletions: true,
        requestedLoraId: normalized.value.requestedLoraId,
        priority: normalized.value.requestedPriority,
        preferredZone,
        ownedNodes: dynamicOwnedNodes,
        swarmPylons: dynamicSwarmPylons
      })

      if (!fleetPlan.ok) {
        const status =
          fleetPlan.errorStatus ??
          (fleetPlan.errorCode === "priority_rejected"
            ? 429
            : fleetPlan.errorCode === "context_exceeded"
              ? 400
              : 503)
        return yield* jsonResponse(
          {
            error:
              fleetPlan.errorMessage ??
              `Psionic completions backend for "${normalized.value.model}" is not configured.`,
            code: fleetPlan.errorCode ?? "inference_not_configured"
          },
          status
        )
      }

      const controller = new AbortController()
      const upstreamBodyText = JSON.stringify(normalized.value.upstreamBody)
      const dispatchStartMs = performance.now()
      const gatewayMs = Math.max(0, dispatchStartMs - gatewayStartMs)

      let capturedCompEnvelope: SwarmAuditEnvelope | null = null
      const compSplitOverlay = buildModeS2SplitDispatchOverlay(
        fleetPlan.candidates,
        fleetPlan.splitPlan
      )
      const psionicOutcome = yield* Effect.tryPromise({
        try: () =>
          performPsionicFleetFetch({
            fleetRouter,
            candidates: compSplitOverlay.dispatchCandidates,
            estimatedPromptTokens: normalized.value.estimatedPromptTokens,
            bodyText: upstreamBodyText,
            fetchImpl,
            signal: controller.signal,
            cacheSalt: psionicCacheSalt,
            endpointPath: "/v1/completions",
            extraHeaders: {
              "x-oa-playground-zdr": "1",
              ...(normalized.value.quantHint ? { "x-oa-quant-hint": normalized.value.quantHint } : {}),
              ...compSplitOverlay.requestHeaders
            },
            dispatchSwarmCandidate: options?.dispatchSwarmCandidate,
            oaciDispatcher,
            oaciRequestedMinTier: meshTierToOaciAtLevel(normalized.value.effectiveMinTier),
            oaciZdrRequired: compRequireZdr,
            onSwarmTurnCompleted: (envelope) => {
              capturedCompEnvelope = envelope
            }
          }),
        catch: (err) =>
          new InferenceGatewayError({
            message: err instanceof Error ? err.message : "Completions upstream failed."
          })
      })
      if (!psionicOutcome.ok) {
        controller.abort()
        return yield* jsonResponse(
          { error: psionicOutcome.error, code: psionicOutcome.code },
          psionicOutcome.status
        )
      }

      const upstream = psionicOutcome.response
      const activeLease = psionicOutcome.lease
      const effectiveServedTier = psionicOutcome.candidate.servedTier
      const teeHeaderValue = psionicOutcome.candidate.teeHeaderValue
      const chosenBackendId = psionicOutcome.candidate.backend.id
      const chosenPlane = psionicOutcome.candidate.plane

      if (!meshPrivacyTierSatisfies(effectiveServedTier, normalized.value.effectiveMinTier)) {
        activeLease.release({ ok: false, status: 422 })
        controller.abort()
        return yield* jsonResponse(
          {
            error: `Requested minimum privacy tier "${normalized.value.effectiveMinTier}" exceeds this endpoint's served tier "${effectiveServedTier}".`,
            code: "min_tier_unsatisfied",
            requiredTier: normalized.value.effectiveMinTier,
            availableTier: effectiveServedTier
          },
          422
        )
      }

      const transportTelemetry = getUpstreamTransportTelemetry(upstream)
      const headersArrivedMs = Math.max(0, performance.now() - dispatchStartMs)
      const upstreamConnectMs = transportTelemetry
        ? transportTelemetry.upstreamConnectMs
        : headersArrivedMs
      const socketReused = transportTelemetry?.socketReused ?? false
      const queueWaitMs = parseUpstreamQueueWaitHeaderMs(upstream.headers)
      const upstreamContentType =
        upstream.headers.get("content-type") ??
        (normalized.value.stream ? "text/event-stream; charset=utf-8" : "application/json")
      const shouldBillTurn = meterCredits && chosenPlane !== 0
      const expectedIr7CompRaw = req.headers["x-oa-expected-ir7-commit"]
      const expectedIr7Comp =
        typeof expectedIr7CompRaw === "string" ? expectedIr7CompRaw.trim() : undefined

      const recordUsageDeductionEffect = (
        usage: ParsedInferenceUsage | null
      ): Effect.Effect<void> =>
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
              envelope: capturedCompEnvelope,
              chosenBackendId,
              chosenPylonPubkey: psionicOutcome.candidate.backend.pylonMeta?.pylonPubkey,
              chosenEndpointUrl: psionicOutcome.candidate.backend.chatCompletionsUrl,
              splitPlan: fleetPlan.splitPlan,
              billingAccountId,
              billingTeamId,
              meterCredits: shouldBillTurn,
              isFreeTier: false,
              model: normalized.value.model,
              requestedLoraId: normalized.value.requestedLoraId,
              resolvedCheckpoint: normalized.value.resolvedCheckpoint,
              usage,
              expectedIr7CommitSha256: expectedIr7Comp
            })
            if (plane3Res.settledBuyerDebit) return
          }
          if (!shouldBillTurn || !creditLedger || !usage) return
          const costMicros = computeInferenceCostMicros({
            model: normalized.value.model,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cachedInputTokens: usage.cachedInputTokens
          })
          const reasoningTokens = Math.min(
            usage.outputTokens,
            Math.max(0, usage.reasoningTokens ?? 0)
          )
          const visibleOutputTokens = Math.max(0, usage.outputTokens - reasoningTokens)
          const hasTokens =
            usage.inputTokens > 0 || visibleOutputTokens > 0 || reasoningTokens > 0
          if (costMicros <= 0 && !hasTokens) return
          yield* creditLedger
            .deduct({
              accountId: billingAccountId,
              ...(billingTeamId ? { teamId: billingTeamId, actorAccountId: principal.accountId } : {}),
              amountMicros: Math.max(0, costMicros),
              reason: `completions:${normalized.value.model}`,
              model: normalized.value.model,
              inputTokens: usage.inputTokens,
              outputTokens: visibleOutputTokens,
              cachedTokens: usage.cachedInputTokens,
              reasoningTokens
            })
            .pipe(Effect.ignore)
        })

      if (normalized.value.stream && upstream.ok && upstream.body) {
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
            let sawTerminalChunk = false
            let sseCarry = ""
            let latestUsage: ParsedInferenceUsage | null = null
            let deducted = false
            let firstTokenAtMs: number | null = null
            let prevTokenAtMs: number | null = null
            let streamedTokenChunks = 0
            const itlSamplesMs: Array<number> = []

            const flushDeductionEffect: Effect.Effect<void> = Effect.suspend(() => {
              if (deducted) return Effect.void
              deducted = true
              const effectiveUsage: ParsedInferenceUsage | null =
                latestUsage ??
                (streamedTokenChunks > 0
                  ? {
                      inputTokens: Math.max(1, normalized.value.estimatedPromptTokens),
                      outputTokens: streamedTokenChunks,
                      cachedInputTokens: 0
                    }
                  : null)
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
                      activeLease.markFirstToken()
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
                const isTrailingFinalLine = flushTail && i === lines.length - 1
                out += isTrailingFinalLine ? rawLine : `${rawLine}\n`
              }
              return out
            }

            yield* Effect.addFinalizer(() =>
              Effect.gen(function*() {
                active = false
                queueClosed = true
                activeLease.release({ ok: sawTerminalChunk, status: upstream.status })
                yield* flushDeductionEffect
                controller.abort()
                yield* Effect.tryPromise(() => reader.cancel()).pipe(Effect.ignore)
              })
            )

            yield* Effect.forkScoped(
              Effect.gen(function*() {
                while (active) {
                  const readResult = yield* Effect.tryPromise(() => reader.read())
                  if (!active || readResult.done) break
                  if (readResult.value && readResult.value.byteLength > 0) {
                    const decoded = decoder.decode(readResult.value, { stream: true })
                    const processed = processSseChunk(decoded, false)
                    if (processed.length > 0) {
                      yield* Queue.offer(queue, encoder.encode(processed))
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
                  if (sseCarry.length > 0 && isFlushableTrailingSseLine(sseCarry)) {
                    const flushed = processSseChunk("", true)
                    if (flushed.length > 0) {
                      yield* Queue.offer(queue, encoder.encode(`${flushed}\n\n`))
                    }
                  }
                }
              }).pipe(
                Effect.ignore,
                Effect.ensuring(
                  Effect.gen(function*() {
                    const streamDoneMs = performance.now()
                    const finalTiming: InferenceSplitTiming = {
                      gatewayMs,
                      upstreamConnectMs,
                      queueWaitMs,
                      ttftMs:
                        firstTokenAtMs !== null
                          ? Math.max(0, firstTokenAtMs - dispatchStartMs)
                          : headersArrivedMs,
                      itlP50Ms: computePercentileMs(itlSamplesMs, 50),
                      itlP99Ms: computePercentileMs(itlSamplesMs, 99),
                      e2eMs: Math.max(0, streamDoneMs - gatewayStartMs),
                      cachedTokens: latestUsage?.cachedInputTokens ?? 0,
                      promptTokens:
                        latestUsage?.inputTokens ?? normalized.value.estimatedPromptTokens,
                      completionTokens: latestUsage?.outputTokens ?? streamedTokenChunks,
                      backendId: chosenBackendId,
                      socketReused
                    }
                    activeLease.release({ ok: sawTerminalChunk, status: upstream.status })
                    options?.onTimingSample?.(finalTiming)
                    if (active && !controller.signal.aborted && !queueClosed && sawTerminalChunk) {
                      const timingComment = injectPlaneIntoOaTiming(
                        formatOaTimingSseComment(finalTiming),
                        chosenPlane
                      )
                      yield* Queue.offer(queue, encoder.encode(timingComment)).pipe(Effect.ignore)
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

        return HttpServerResponse.stream(bytesStream, {
          status: upstream.status,
          headers: {
            "content-type": upstreamContentType,
            "cache-control": "no-store, private",
            "x-accel-buffering": "no",
            "x-content-type-options": "nosniff",
            "x-openagents-min-tier": normalized.value.effectiveMinTier,
            "x-openagents-served-tier": effectiveServedTier,
            "x-oa-backend": chosenBackendId,
            "x-oa-fleet-backend": chosenBackendId,
            "x-oa-plane": String(chosenPlane),
            "x-oa-playground-zdr": "1",
            "x-oa-upstream-socket-reused": socketReused ? "1" : "0",
            "x-oa-timing": initialTimingHeader,
            ...(teeHeaderValue !== null ? { "x-openagents-tee": teeHeaderValue } : {}),
            ...(normalized.value.quantHint ? { "x-oa-quant-hint": normalized.value.quantHint } : {}),
            ...compSplitOverlay.responseHeaders
          }
        })
      }

      const bodyText = yield* Effect.tryPromise({
        try: () => upstream.text(),
        catch: () =>
          new InferenceGatewayError({ message: "Failed reading upstream completions response." })
      })
      const jsonDoneMs = performance.now()
      activeLease.release({ ok: upstream.ok, status: upstream.status })
      const parsedJsonUsage = upstream.ok ? extractUsageFromJsonBody(bodyText) : null
      if (upstream.ok && (parsedJsonUsage || chosenPlane === 3)) {
        yield* recordUsageDeductionEffect(parsedJsonUsage)
      }

      const nonStreamTiming: InferenceSplitTiming = {
        gatewayMs,
        upstreamConnectMs,
        queueWaitMs,
        ttftMs: Math.max(0, jsonDoneMs - dispatchStartMs),
        itlP50Ms: 0,
        itlP99Ms: 0,
        e2eMs: Math.max(0, jsonDoneMs - gatewayStartMs),
        cachedTokens: parsedJsonUsage?.cachedInputTokens ?? 0,
        promptTokens: parsedJsonUsage?.inputTokens ?? normalized.value.estimatedPromptTokens,
        completionTokens: parsedJsonUsage?.outputTokens ?? 0,
        backendId: chosenBackendId,
        socketReused
      }
      options?.onTimingSample?.(nonStreamTiming)
      const nonStreamTimingHeader = injectPlaneIntoOaTiming(
        formatOaTimingHeader(nonStreamTiming),
        chosenPlane
      )

      return HttpServerResponse.text(bodyText, {
        status: upstream.status,
        contentType: upstreamContentType,
        headers: {
          "cache-control": "no-store, private",
          "x-content-type-options": "nosniff",
          "x-openagents-min-tier": normalized.value.effectiveMinTier,
          "x-openagents-served-tier": effectiveServedTier,
          "x-oa-backend": chosenBackendId,
          "x-oa-fleet-backend": chosenBackendId,
          "x-oa-plane": String(chosenPlane),
          "x-oa-playground-zdr": "1",
          "x-oa-upstream-socket-reused": socketReused ? "1" : "0",
          "x-oa-timing": nonStreamTimingHeader,
          ...(teeHeaderValue !== null ? { "x-openagents-tee": teeHeaderValue } : {}),
          ...(normalized.value.quantHint ? { "x-oa-quant-hint": normalized.value.quantHint } : {}),
          ...compSplitOverlay.responseHeaders
        }
      })
    }).pipe(
      Effect.catch((err) => {
        if (err instanceof AuthError) {
          return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
        }
        return jsonResponse(
          {
            error: err instanceof Error ? err.message : "Completions gateway error.",
            code: "inference_error"
          },
          502
        )
      })
    )

  const handleListCheckpoints = (req: HttpServerRequest.HttpServerRequest) =>
    Effect.gen(function*() {
      const expectedUrl = buildExpectedRequestUrl(req)
      const principal = yield* auth.resolveHeaders(req.headers, req.method, expectedUrl)
      if (!isPrincipalAuthorizedForInference(principal, env)) {
        return yield* jsonResponse(
          {
            error: "This account or key is not authorized to list checkpoints.",
            code: "forbidden"
          },
          403
        )
      }
      const rawTeamHeader = req.headers["x-openagents-team-id"]
      const requestedTeamId = typeof rawTeamHeader === "string" ? rawTeamHeader.trim() : ""
      const orgId = resolveCheckpointOrgId(principal, requestedTeamId)
      const extraCheckpoints = yield* loadCompanyAlignmentCheckpoints(companyAlignment, orgId)

      let baseModelFilter: string | undefined
      let modeFilter: PlaygroundCheckpointMode | undefined
      try {
        const parsedUrl = new URL(expectedUrl)
        const rawBase = parsedUrl.searchParams.get("baseModel")?.trim()
        if (rawBase && rawBase.length > 0) baseModelFilter = rawBase
        const rawMode = parsedUrl.searchParams.get("mode")?.trim().toLowerCase()
        if (rawMode === "chat" || rawMode === "completions") modeFilter = rawMode
      } catch (err) {
        recordNonFatalError("inferenceSecondaryHandlers", err, "list checkpoints URL query parse")
      }

      const checkpoints = yield* checkpointRegistry.listForOrgEffect(orgId, {
        baseModel: baseModelFilter,
        mode: modeFilter,
        extraCheckpoints
      })
      return yield* jsonResponse({ orgId, checkpoints }, 200)
    }).pipe(
      Effect.catch((err) =>
        jsonResponse(
          {
            error: err instanceof AuthError ? err.message : "Authentication required",
            code: "unauthenticated"
          },
          err instanceof AuthError ? err.status : 401
        )
      )
    )

  const handleRegisterCheckpoint = (req: HttpServerRequest.HttpServerRequest) =>
    Effect.gen(function*() {
      const expectedUrl = buildExpectedRequestUrl(req)
      const principal = yield* auth.resolveHeaders(req.headers, req.method, expectedUrl)
      if (!isPrincipalAuthorizedForInference(principal, env)) {
        return yield* jsonResponse(
          {
            error: "This account or key is not authorized to register checkpoints.",
            code: "forbidden"
          },
          403
        )
      }
      const rawTeamHeader = req.headers["x-openagents-team-id"]
      const requestedTeamId = typeof rawTeamHeader === "string" ? rawTeamHeader.trim() : ""
      const orgId = resolveCheckpointOrgId(principal, requestedTeamId)

      const decodedBody = yield* Effect.tryPromise({
        try: () =>
          decodeInferenceRequestBodyStream(
            Stream.toReadableStream(req.stream),
            req.headers,
            maxDecodedBytes
          ),
        catch: () => new InferenceGatewayError({ message: "Unable to read request body." })
      })
      if (!decodedBody.ok) {
        return yield* jsonResponse(
          { error: decodedBody.error, code: decodedBody.code },
          decodedBody.status
        )
      }
      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(decodedBody.text)
      } catch {
        return yield* jsonResponse({ error: "not JSON", code: "invalid_json" }, 400)
      }
      if (typeof parsedJson !== "object" || parsedJson === null || Array.isArray(parsedJson)) {
        return yield* jsonResponse(
          { error: "Checkpoint registration requires a JSON object body.", code: "invalid_request" },
          400
        )
      }

      const registered = yield* checkpointRegistry.registerForOrgEffect(
        orgId,
        parsedJson as RegisterPlaygroundCheckpointInput
      )
      if (!registered.ok) {
        return yield* jsonResponse(
          { error: registered.error, code: registered.code },
          registered.status
        )
      }
      return yield* jsonResponse({ checkpoint: registered.checkpoint }, 201)
    }).pipe(
      Effect.catch((err) => {
        if (err instanceof AuthError) {
          return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
        }
        return jsonResponse(
          {
            error: err instanceof Error ? err.message : "Failed to register checkpoint.",
            code: "checkpoints_error"
          },
          500
        )
      })
    )

  const verifyInternalTcoAdminSecret = (
    req: HttpServerRequest.HttpServerRequest
  ): "ok" | "unconfigured" | "unauthorized" => {
    const expected = (
      env["OA_INFERENCE_TCO_ADMIN_SECRET"] ??
      env["OA_INTERNAL_ADMIN_SECRET"] ??
      env["OA_SANDBOX_BRIDGE_TOKEN"] ??
      ""
    ).trim()
    if (expected.length === 0) return "unconfigured"
    const headerSecret = req.headers["x-oa-internal-secret"]
    const authHeader = req.headers["authorization"]
    let provided = typeof headerSecret === "string" ? headerSecret.trim() : ""
    if (
      provided.length === 0 &&
      typeof authHeader === "string" &&
      authHeader.toLowerCase().startsWith("bearer ")
    ) {
      provided = authHeader.slice(7).trim()
    }
    if (provided.length === 0) return "unauthorized"
    const a = Buffer.from(provided, "utf8")
    const b = Buffer.from(expected, "utf8")
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? "ok" : "unauthorized"
  }

  const handleInternalTcoWakeupStatus = (req: HttpServerRequest.HttpServerRequest) =>
    Effect.gen(function*() {
      const authCheck = verifyInternalTcoAdminSecret(req)
      if (authCheck === "unconfigured") {
        return yield* jsonResponse(
          {
            error: "Internal TCO admin secret not configured.",
            code: "internal_secret_unconfigured"
          },
          503
        )
      }
      if (authCheck === "unauthorized") {
        return yield* jsonResponse(
          { error: "Unauthorized internal TCO admin request.", code: "unauthorized" },
          401
        )
      }
      const snapshot = yield* tcoWakeupController.getWebStatusSnapshot()
      const safeSnapshot = yield* assertUsdOnlyWebPayload(snapshot)
      return yield* jsonResponse(safeSnapshot, 200)
    }).pipe(
      Effect.catch((err) =>
        jsonResponse(
          {
            error: err instanceof Error ? err.message : "Failed to load TCO wakeup status.",
            code: "tco_wakeup_error"
          },
          500
        )
      )
    )

  const handleInternalTcoWakeupEvaluate = (req: HttpServerRequest.HttpServerRequest) =>
    Effect.gen(function*() {
      const authCheck = verifyInternalTcoAdminSecret(req)
      if (authCheck === "unconfigured") {
        return yield* jsonResponse(
          {
            error: "Internal TCO admin secret not configured.",
            code: "internal_secret_unconfigured"
          },
          503
        )
      }
      if (authCheck === "unauthorized") {
        return yield* jsonResponse(
          { error: "Unauthorized internal TCO admin request.", code: "unauthorized" },
          401
        )
      }
      const decodedBody = yield* Effect.tryPromise({
        try: () =>
          decodeInferenceRequestBodyStream(
            Stream.toReadableStream(req.stream),
            req.headers,
            maxDecodedBytes
          ),
        catch: () => new InferenceGatewayError({ message: "Unable to read request body." })
      })
      if (!decodedBody.ok) {
        return yield* jsonResponse(
          { error: decodedBody.error, code: decodedBody.code },
          decodedBody.status
        )
      }
      let parsedJson: Record<string, unknown> = {}
      if (decodedBody.text.trim().length > 0) {
        let raw: unknown
        try {
          raw = JSON.parse(decodedBody.text)
        } catch {
          return yield* jsonResponse({ error: "not JSON", code: "invalid_json" }, 400)
        }
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
          return yield* jsonResponse(
            { error: "TCO evaluation requires a JSON object body.", code: "invalid_request" },
            400
          )
        }
        parsedJson = raw as Record<string, unknown>
      }

      const rawNodes = parsedJson["nodes"]
      const nodes: Array<TcoPlaneTelemetryInput> = []
      if (Array.isArray(rawNodes)) {
        const decodeNode = Schema.decodeUnknownEffect(TcoPlaneTelemetryInputSchema)
        for (const entry of rawNodes) {
          const decodedNode = yield* decodeNode(entry).pipe(
            Effect.mapError(
              () =>
                new InferenceGatewayError({
                  message: "Invalid node telemetry entry in TCO evaluation request."
                })
            )
          )
          nodes.push(decodedNode)
        }
      }

      const numOpt = (k: string): number | undefined => {
        const v = parsedJson[k]
        return typeof v === "number" && Number.isFinite(v) ? v : undefined
      }

      const evalInput: EvaluateTcoWakeupCycleInput = {
        nodes,
        scrapeConfiguredEndpoints: parsedJson["scrapeConfiguredEndpoints"] !== false,
        verifiedWarmPylons: numOpt("verifiedWarmPylons") ?? 0,
        weeklyCreditsBilledMicros: numOpt("weeklyCreditsBilledMicros"),
        overrideCloudUtilBps: numOpt("overrideCloudUtilBps"),
        overrideCloudQueueDepth: numOpt("overrideCloudQueueDepth"),
        offeredUsdMicrosPer1M: numOpt("offeredUsdMicrosPer1M")
      }

      const evaluation = yield* tcoWakeupController.evaluateCycle(evalInput)
      fleetRouter.setTpuOverflowPct(evaluation.overflowControl.recommendedTpuOverflowPct)
      const safeResponse = yield* assertUsdOnlyWebPayload({
        currency: "USD" as const,
        ...evaluation
      })
      return yield* jsonResponse(safeResponse, 200)
    }).pipe(
      Effect.catch((err) => {
        if (err instanceof InferenceGatewayError) {
          return jsonResponse({ error: err.message, code: "invalid_request" }, 400)
        }
        return jsonResponse(
          {
            error: err instanceof Error ? err.message : "Failed to evaluate TCO wakeup cycle.",
            code: "tco_wakeup_error"
          },
          500
        )
      })
    )

  const handleDialectBridge = (
    req: HttpServerRequest.HttpServerRequest,
    dialect: "anthropic_messages" | "openai_responses"
  ) =>
    Effect.gen(function*() {
      const expectedUrl = buildExpectedRequestUrl(req)
      const principal = yield* auth.resolveHeaders(req.headers, req.method, expectedUrl)
      if (!isPrincipalAuthorizedForInference(principal, env)) {
        return yield* jsonResponse(
          {
            error: "This account or key is not authorized for OpenAgents hosted inference.",
            code: "forbidden"
          },
          403
        )
      }
      const decodedBody = yield* Effect.tryPromise({
        try: () =>
          decodeInferenceRequestBodyStream(
            Stream.toReadableStream(req.stream),
            req.headers,
            maxDecodedBytes
          ),
        catch: () => new InferenceGatewayError({ message: "Unable to read request body." })
      })
      if (!decodedBody.ok) {
        return yield* jsonResponse(
          { error: decodedBody.error, code: decodedBody.code },
          decodedBody.status
        )
      }
      let originalBody: Record<string, unknown>
      try {
        const parsed = JSON.parse(decodedBody.text)
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return yield* jsonResponse(
            { error: "Request body must be a JSON object.", code: "invalid_json" },
            400
          )
        }
        originalBody = parsed as Record<string, unknown>
      } catch {
        return yield* jsonResponse({ error: "not JSON", code: "invalid_json" }, 400)
      }

      const bridged = buildTranslatedChatRequest({
        originalReq: req,
        dialect,
        originalBody
      })
      const chatRes = yield* handleChatCompletions(bridged.request, bridged.bodyJson)
      return yield* translateLiveChatHttpResponse({
        chatResponse: chatRes,
        dialect,
        requestedModel: bridged.requestedModel,
        isStream: bridged.isStream,
        whiteLabel: Boolean(principal.meshApiKeyWhiteLabel)
      })
    }).pipe(
      Effect.catch((err) => {
        if (err instanceof AuthError) {
          return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
        }
        return jsonResponse(
          {
            error: err instanceof Error ? err.message : "Inference gateway bridge error.",
            code: "inference_error"
          },
          502
        )
      })
    )

  const handleAnthropicCountTokens = (req: HttpServerRequest.HttpServerRequest) =>
    Effect.gen(function*() {
      const expectedUrl = buildExpectedRequestUrl(req)
      yield* auth.resolveHeaders(req.headers, req.method, expectedUrl)
      const raw = yield* req.json.pipe(Effect.orElseSucceed(() => null))
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return yield* jsonResponse(
          { error: "Request body must be a JSON object.", code: "invalid_json" },
          400
        )
      }
      const inputTokens = estimateAnthropicInputTokens(raw as Record<string, unknown>)
      return yield* jsonResponse({ input_tokens: inputTokens }, 200)
    }).pipe(
      Effect.catch((err) => {
        if (err instanceof AuthError) {
          return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
        }
        return jsonResponse({ error: "Failed to count tokens.", code: "internal_error" }, 500)
      })
    )

  return {
    handleCompletions,
    handleListCheckpoints,
    handleRegisterCheckpoint,
    handleInternalTcoWakeupStatus,
    handleInternalTcoWakeupEvaluate,
    handleDialectBridge,
    handleAnthropicCountTokens
  }
}
