/**
 * 3-Tier `PsionicService` Adapter for `@openagentsinc/server-core/ai` (`EffuseAiProvider`).
 *
 * Routes `EffuseAiProvider` steps, streams, embeddings, and `< 5 ms` `FeZealotQ8` classifications
 * across Coalesce's 3-tier `PsionicService` hierarchy:
 *   1. `LocalOnDevice` (`FeZealotQ8` 96M + `ZCT1` cartridges + Parakeet/Whisper + `PQ4A` decoders)
 *   2. `PairedHost` (`Mode 1` LAN / Tailscale / `OA3E` v3 PQ workstation `PsionicDaemonServer`)
 *   3. `OpenAgentsCloud` (`Mode 2` strictly via `https://openagents.com/api/v1`)
 *
 * Pure isomorphic Effect v4 module — zero `node:*` imports.
 */
import {
  type AgentMessage,
  type AgentRawModelStep,
  type AgentToolCall,
  buildOutboundProviderTimeoutSignal,
  computeDeterministicLocalEmbedding,
  DEFAULT_EMBEDDING_DIMENSIONS,
  EffuseAiError,
  EffuseAiProvider,
  type EffuseAiProviderApi,
  type EmbedBatchResult,
  isGoogleOrGeminiModel,
  isLengthTruncatedFinishReason,
  ProviderModelStreamPart,
  type ProviderStepRequest,
  validateEffuseAiEndpointGovernance
} from "@openagentsinc/server-core/ai"
import { Duration, Effect, Layer, Option, Stream } from "effect"
import {
  admitMobileModelLoad,
  MHP_MIB,
  type MakePsionicServiceLayerOptions,
  OPENAGENTS_CLOUD_API_V1_BASE,
  type PsionicExecutionTier,
  PsionicService,
  type PsionicServiceApi,
  PsionicServiceError,
  makePsionicServiceLayer,
  validateOpenAgentsCloudBaseUrl,
  type ZealotSelectRouteCandidate
} from "../PsionicService.js"

const FORBIDDEN_DIRECT_GOOGLE_ENV_KEY = ["GEMINI", "API", "KEY"].join("_")

export interface PsionicModelStepCallbackInput {
  readonly request: ProviderStepRequest
  readonly tier: "LocalOnDevice" | "PairedHost"
  readonly scrubbedSystemInstructions: string
  readonly scrubbedMessages: ReadonlyArray<AgentMessage>
}

export interface MakePsionicEffuseAiLayerOptions extends MakePsionicServiceLayerOptions {
  readonly preferTier?: PsionicExecutionTier | undefined
  readonly scrubOutboundSecrets?: boolean | undefined
  readonly directGoogleKey?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly getBearerToken?: (() => string | null | undefined) | undefined
  readonly localStep?:
    | ((
        input: PsionicModelStepCallbackInput
      ) =>
        | AgentRawModelStep
        | Promise<AgentRawModelStep>
        | Effect.Effect<AgentRawModelStep, EffuseAiError | PsionicServiceError>)
    | undefined
  readonly pairedHostStep?:
    | ((
        input: PsionicModelStepCallbackInput
      ) =>
        | AgentRawModelStep
        | Promise<AgentRawModelStep>
        | Effect.Effect<AgentRawModelStep, EffuseAiError | PsionicServiceError>)
    | undefined
}

function mapPsionicErrorToEffuseAiError(err: PsionicServiceError | EffuseAiError): EffuseAiError {
  if (err instanceof EffuseAiError) {
    return err
  }
  const code =
    err.code === "cloud_url_forbidden"
      ? ("endpoint_forbidden" as const)
      : err.code === "cloud_auth_missing"
        ? ("auth_missing" as const)
        : err.code === "invalid_request"
          ? ("invalid_configuration" as const)
          : ("provider_http_error" as const)
  const status =
    err.code === "cloud_url_forbidden"
      ? 403
      : err.code === "cloud_auth_missing"
        ? 401
        : err.code === "paired_host_unreachable" || err.code === "cloud_unreachable"
          ? 503
          : 400
  return new EffuseAiError({
    code,
    status,
    message: `[${err.tier ?? "PsionicService"}:${err.code}] ${err.message}`,
    cause: err
  })
}

function parseRequestedTier(providerOrTier: string | undefined): PsionicExecutionTier | undefined {
  if (
    providerOrTier === "LocalOnDevice" ||
    providerOrTier === "PairedHost" ||
    providerOrTier === "OpenAgentsCloud"
  ) {
    return providerOrTier
  }
  return undefined
}

function serializeOpenAiMessages(
  systemInstructions: string,
  messages: ReadonlyArray<AgentMessage>
): ReadonlyArray<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  if (systemInstructions.trim().length > 0) {
    out.push({ role: "system", content: systemInstructions })
  }
  for (const m of messages) {
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      out.push({
        role: "assistant",
        content: m.content,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: tc.arguments
          }
        }))
      })
    } else if (m.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: m.toolCallId ?? "",
        name: m.toolName ?? "",
        content: m.content
      })
    } else {
      out.push({
        role: m.role,
        content: m.content
      })
    }
  }
  return out
}

function rawStepToStreamParts(
  raw: AgentRawModelStep,
  fallbackProvider: PsionicExecutionTier
): ReadonlyArray<ProviderModelStreamPart> {
  const parts: Array<ProviderModelStreamPart> = []
  if (raw.reasoningText && raw.reasoningText.length > 0) {
    parts.push(ProviderModelStreamPart.cases.ReasoningDelta.make({ text: raw.reasoningText }))
  }
  if (raw.text.length > 0) {
    parts.push(ProviderModelStreamPart.cases.TextDelta.make({ text: raw.text }))
  }
  raw.toolCalls.forEach((tc, index) => {
    parts.push(
      ProviderModelStreamPart.cases.ToolCallDelta.make({
        index,
        id: tc.id,
        name: tc.name,
        argumentsDelta: tc.arguments
      })
    )
  })
  parts.push(
    ProviderModelStreamPart.cases.Finish.make({
      finishReason: raw.finishReason,
      provider: raw.provider ?? fallbackProvider,
      model: raw.model,
      rawUsage: {
        ...(raw.rawUsage ?? {}),
        psionicTier: raw.provider ?? fallbackProvider,
        lengthTruncated: isLengthTruncatedFinishReason(raw.finishReason)
      }
    })
  )
  return parts
}

function runStepCallbackEffect(
  cb: NonNullable<MakePsionicEffuseAiLayerOptions["localStep"]>,
  input: PsionicModelStepCallbackInput
): Effect.Effect<AgentRawModelStep, EffuseAiError> {
  const out = cb(input)
  if (Effect.isEffect(out)) {
    return out.pipe(Effect.mapError(mapPsionicErrorToEffuseAiError))
  }
  if (out instanceof Promise) {
    return Effect.tryPromise({
      try: () => out,
      catch: (cause) =>
        new EffuseAiError({
          code: "provider_http_error",
          message: `${input.tier} step callback failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          cause
        })
    })
  }
  return Effect.succeed(out)
}

function resolveOrBuildPsionicService(
  options: MakePsionicEffuseAiLayerOptions
): Effect.Effect<PsionicServiceApi> {
  return Effect.gen(function* () {
    const existing = yield* Effect.serviceOption(PsionicService)
    if (Option.isSome(existing)) {
      return existing.value
    }
    return yield* Effect.gen(function* () {
      return yield* PsionicService
    }).pipe(Effect.provide(makePsionicServiceLayer(options)))
  })
}

function enforcePsionicCloudGovernance(params: {
  readonly model: string
  readonly apiBaseUrl: string
  readonly allowLocalLoopbackCloud: boolean
  readonly directGoogleKey?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}): Effect.Effect<void, EffuseAiError> {
  return Effect.gen(function* () {
    const forbiddenKey = params.env?.[FORBIDDEN_DIRECT_GOOGLE_ENV_KEY]
    if (
      (params.directGoogleKey !== undefined && params.directGoogleKey.trim().length > 0) ||
      (forbiddenKey !== undefined && forbiddenKey.trim().length > 0)
    ) {
      return yield* new EffuseAiError({
        code: "endpoint_forbidden",
        status: 403,
        message: `Direct upstream Google key is forbidden: route 100% of cloud inference through ${OPENAGENTS_CLOUD_API_V1_BASE}.`
      })
    }

    yield* validateEffuseAiEndpointGovernance({
      model: params.model,
      apiBaseUrl: params.apiBaseUrl,
      allowLocalLoopbackCloud: params.allowLocalLoopbackCloud,
      directGoogleKey: params.directGoogleKey,
      env: params.env
    })

    if (
      !validateOpenAgentsCloudBaseUrl(params.apiBaseUrl, {
        allowLocalLoopback: params.allowLocalLoopbackCloud
      })
    ) {
      return yield* new EffuseAiError({
        code: "endpoint_forbidden",
        status: 403,
        message: `Forbidden cloudBaseUrl "${params.apiBaseUrl}": 100% of cloud inference must route through ${OPENAGENTS_CLOUD_API_V1_BASE}.`
      })
    }
  })
}

export interface PsionicEmbedOptions {
  readonly model?: string | undefined
  readonly tier?: PsionicExecutionTier | undefined
  readonly dimensions?: number | undefined
  readonly apiBaseUrl?: string | undefined
  readonly allowLocalLoopbackCloud?: boolean | undefined
  readonly getCloudBearerToken?: (() => string | null | undefined) | undefined
  readonly directGoogleKey?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
}

export interface PsionicEmbedBatchResult extends EmbedBatchResult {
  readonly tier: PsionicExecutionTier
}

/**
 * Computes embeddings via 3-tier `PsionicService`:
 *   - `LocalOnDevice` (`FeZealotQ8` / deterministic normalized feature vectors when mobile hardware policy admits)
 *   - `OpenAgentsCloud` (`https://openagents.com/api/v1/embeddings` with strict URL & Bearer governance)
 */
export const embedWithPsionic = Effect.fn("CoalesceAi.embedWithPsionic")(function* (
  texts: ReadonlyArray<string>,
  options: PsionicEmbedOptions = {}
) {
  const model = options.model ?? "psionic-embed-v1"
  const apiBaseUrl = (options.apiBaseUrl ?? OPENAGENTS_CLOUD_API_V1_BASE).trim()
  const allowLocalLoopbackCloud = options.allowLocalLoopbackCloud ?? false
  const dimensions = options.dimensions ?? DEFAULT_EMBEDDING_DIMENSIONS

  yield* enforcePsionicCloudGovernance({
    model,
    apiBaseUrl,
    allowLocalLoopbackCloud,
    directGoogleKey: options.directGoogleKey,
    env: options.env
  })

  if (texts.length === 0) {
    const emptyTier: PsionicExecutionTier = options.tier ?? "LocalOnDevice"
    return {
      provider: emptyTier,
      tier: emptyTier,
      model,
      vectors: [],
      inputTokens: 0,
      rawUsage: { input_tokens: 0, tier: emptyTier }
    } satisfies PsionicEmbedBatchResult
  }

  const psionic = yield* resolveOrBuildPsionicService({})
  const hw = yield* psionic.hardwareSnapshot.pipe(Effect.mapError(mapPsionicErrorToEffuseAiError))
  const localAdmitted =
    hw.gpuSubmissionGateOpen &&
    admitMobileModelLoad({
      availableJetsamBytes: hw.availableJetsamBytes,
      workingSetBytes: hw.workingSetBytes,
      baseDirtyBytes: 32 * MHP_MIB,
      kvBytesPerToken: 4_096,
      requestedCtxTokens: 512,
      thermalState: hw.thermalState
    }).verdict === "admitted"

  const effectiveTier: PsionicExecutionTier =
    options.tier ??
    (isGoogleOrGeminiModel(model)
      ? "OpenAgentsCloud"
      : localAdmitted
        ? "LocalOnDevice"
        : "OpenAgentsCloud")

  if (effectiveTier === "LocalOnDevice") {
    if (!localAdmitted) {
      return yield* mapPsionicErrorToEffuseAiError(
        new PsionicServiceError({
          code: hw.thermalState >= 2 ? "thermal_refused" : "headroom_refused",
          tier: "LocalOnDevice",
          message: "LocalOnDevice embedding refused by mobile hardware headroom/thermal policy."
        })
      )
    }
    const vectors = texts.map((t) => computeDeterministicLocalEmbedding(t, dimensions))
    const approxTokens = texts.reduce((acc, t) => acc + Math.max(1, Math.ceil(t.length / 4)), 0)
    return {
      provider: "LocalOnDevice",
      tier: "LocalOnDevice",
      model,
      vectors,
      inputTokens: approxTokens,
      rawUsage: { input_tokens: approxTokens, tier: "LocalOnDevice" }
    } satisfies PsionicEmbedBatchResult
  }

  const token = options.getCloudBearerToken?.()?.trim()
  if (!token) {
    return yield* new EffuseAiError({
      code: "auth_missing",
      status: 401,
      message: `OpenAgents Cloud Bearer auth is required for embeddings via ${apiBaseUrl}.`
    })
  }

  const endpoint = `${apiBaseUrl.replace(/\/+$/, "")}/embeddings`
  const doFetch = options.fetchImpl ?? globalThis.fetch
  const { signal: outboundSignal, effectiveTimeoutMs } = buildOutboundProviderTimeoutSignal({
    timeoutMs: options.timeoutMs,
    signal: options.signal
  })

  const fetchCall = Effect.tryPromise({
    try: () =>
      doFetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          model,
          input: texts,
          ...(options.dimensions !== undefined ? { dimensions: options.dimensions } : {})
        }),
        ...(outboundSignal !== undefined ? { signal: outboundSignal } : {})
      }),
    catch: (cause) =>
      new EffuseAiError({
        code: "provider_http_error",
        message: `Embedding request failed for ${endpoint}`,
        cause
      })
  })

  const response =
    effectiveTimeoutMs !== undefined
      ? yield* Effect.gen(function* () {
          const timed = yield* Effect.timeoutOption(fetchCall, Duration.millis(effectiveTimeoutMs))
          if (Option.isNone(timed)) {
            return yield* new EffuseAiError({
              code: "provider_timeout",
              message: `Embedding HTTP call exceeded timeoutMs=${effectiveTimeoutMs}ms (${endpoint}).`
            })
          }
          return timed.value
        })
      : yield* fetchCall

  if (!response.ok) {
    return yield* new EffuseAiError({
      code: response.status === 401 || response.status === 403 ? "auth_missing" : "provider_http_error",
      status: response.status,
      message: `Embeddings endpoint HTTP ${response.status} from ${endpoint}`
    })
  }

  const body = yield* Effect.tryPromise({
    try: () => response.json() as Promise<Record<string, unknown>>,
    catch: (cause) =>
      new EffuseAiError({
        code: "provider_invalid_json",
        message: `Invalid JSON from ${endpoint}`,
        cause
      })
  })

  const dataArr = Array.isArray(body["data"]) ? body["data"] : []
  const vectors: Array<ReadonlyArray<number>> = dataArr.map((entry) => {
    if (
      typeof entry === "object" &&
      entry !== null &&
      Array.isArray((entry as Record<string, unknown>)["embedding"])
    ) {
      return ((entry as Record<string, unknown>)["embedding"] as ReadonlyArray<unknown>).map((n) =>
        typeof n === "number" && Number.isFinite(n) ? n : 0
      )
    }
    return []
  })
  const rawUsage =
    typeof body["usage"] === "object" && body["usage"] !== null && !Array.isArray(body["usage"])
      ? (body["usage"] as Record<string, unknown>)
      : {}
  const inputTokens =
    typeof rawUsage["prompt_tokens"] === "number" ? Math.trunc(rawUsage["prompt_tokens"]) : 0

  return {
    provider: "OpenAgentsCloud",
    tier: "OpenAgentsCloud",
    model,
    vectors,
    inputTokens,
    rawUsage: { ...rawUsage, tier: "OpenAgentsCloud" }
  } satisfies PsionicEmbedBatchResult
})

export type ClassifyLabelSpec<L extends string = string> =
  | L
  | {
      readonly id: L
      readonly label?: string | undefined
      readonly keywords?: ReadonlyArray<string> | undefined
    }

export interface ClassifyOptions {
  readonly preferTier?: PsionicExecutionTier | undefined
  readonly scrubSecretsFirst?: boolean | undefined
  readonly model?: string | undefined
}

export interface ClassifyResult<L extends string = string> {
  readonly label: L
  readonly confidence: number
  readonly scores: ReadonlyArray<{ readonly id: L; readonly score: number }>
  readonly tier: PsionicExecutionTier
  readonly elapsedMs: number
  readonly scrubbedRedactions: number
}

function normalizeLabelSpecs<L extends string>(
  labels: ReadonlyArray<ClassifyLabelSpec<L>>
): ReadonlyArray<ZealotSelectRouteCandidate & { readonly typedId: L }> {
  return labels.map((entry) => {
    if (typeof entry === "string") {
      return {
        id: entry,
        typedId: entry,
        label: entry
      }
    }
    return {
      id: entry.id,
      typedId: entry.id,
      label: entry.label ?? entry.id,
      ...(entry.keywords !== undefined ? { keywords: entry.keywords } : {})
    }
  })
}

/**
 * Classifies `text` across `labels` via Tier-A `< 5 ms` `FeZealotQ8` (`PsionicService.selectRoute` +
 * optional `redact`) when local headroom/thermal policy admits, escalating cleanly to `PairedHost`
 * or `OpenAgentsCloud` (`PsionicService.complete`) when constrained.
 */
export const classifyOrCompleteWithZealot = Effect.fn(
  "CoalesceAi.classifyOrCompleteWithZealot"
)(function* <const L extends string>(
  text: string,
  labels: ReadonlyArray<ClassifyLabelSpec<L>>,
  options: ClassifyOptions = {}
) {
  const t0 = performance.now()
  const candidates = normalizeLabelSpecs(labels)
  if (candidates.length === 0) {
    return yield* new PsionicServiceError({
      code: "invalid_request",
      tier: "LocalOnDevice",
      message: "classifyOrCompleteWithZealot requires at least 1 candidate label."
    })
  }

  const psionic = yield* PsionicService
  let workingText = text
  let scrubbedRedactions = 0
  if (options.scrubSecretsFirst) {
    const red = yield* psionic.redact(text)
    workingText = red.scrubbedText
    scrubbedRedactions = red.redactionCount
  }

  const hw = yield* psionic.hardwareSnapshot
  const localAdmitted =
    hw.gpuSubmissionGateOpen &&
    admitMobileModelLoad({
      availableJetsamBytes: hw.availableJetsamBytes,
      workingSetBytes: hw.workingSetBytes,
      baseDirtyBytes: 32 * MHP_MIB,
      kvBytesPerToken: 4_096,
      requestedCtxTokens: 512,
      thermalState: hw.thermalState
    }).verdict === "admitted"

  if (
    (options.preferTier === undefined || options.preferTier === "LocalOnDevice") &&
    localAdmitted
  ) {
    const localOut = yield* psionic.selectRoute({
      query: workingText,
      candidates
    })
    return {
      label: localOut.selectedId as L,
      confidence: localOut.confidence,
      scores: localOut.scores.map((s) => ({ id: s.id as L, score: s.score })),
      tier: "LocalOnDevice" as const,
      elapsedMs: localOut.elapsedMs,
      scrubbedRedactions
    } satisfies ClassifyResult<L>
  }

  const labelNames = candidates.map((c) => c.id)
  const prompt = `Classify the following text into exact one of [${labelNames.join(", ")}]. Respond with the exact label only.\n\nText:\n${workingText}`
  const escalated = yield* psionic.complete({
    prompt,
    model: options.model,
    preferTier: options.preferTier === "LocalOnDevice" ? undefined : options.preferTier,
    scrubOutboundSecrets: !options.scrubSecretsFirst
  })
  const cleaned = escalated.text.trim().toLowerCase()
  const matched =
    candidates.find((c) => c.id.toLowerCase() === cleaned) ??
    candidates.find((c) => cleaned.includes(c.id.toLowerCase())) ??
    candidates[0]!

  const uniformRemainder = candidates.length > 1 ? 0.1 / (candidates.length - 1) : 0
  const scores = candidates.map((c) => ({
    id: c.typedId,
    score: c.id === matched.id ? (candidates.length > 1 ? 0.9 : 1) : uniformRemainder
  }))

  return {
    label: matched.typedId,
    confidence: candidates.length > 1 ? 0.9 : 1,
    scores,
    tier: escalated.tier,
    elapsedMs: Math.max(0.05, performance.now() - t0),
    scrubbedRedactions: scrubbedRedactions + escalated.scrubbedRedactions
  } satisfies ClassifyResult<L>
})

export const classify = classifyOrCompleteWithZealot

/**
 * Provides an `EffuseAiProvider` `Layer` backed by Coalesce's 3-tier `PsionicService`
 * (`LocalOnDevice` -> `PairedHost` -> `OpenAgentsCloud` `https://openagents.com/api/v1`).
 */
export function makePsionicEffuseAiLayer(
  options: MakePsionicEffuseAiLayerOptions = {}
): Layer.Layer<EffuseAiProvider> {
  return Layer.effect(
    EffuseAiProvider,
    Effect.gen(function* () {
      const psionic = yield* resolveOrBuildPsionicService(options)
      const configuredCloudBase = (options.cloudBaseUrl ?? OPENAGENTS_CLOUD_API_V1_BASE)
        .trim()
        .replace(/\/+$/, "")

      const invokePsionicStep = Effect.fn("PsionicEffuseAiProvider.invokeStep")(function* (
        request: ProviderStepRequest
      ) {
        const effectiveApiBaseUrl = (request.apiBaseUrl || configuredCloudBase)
          .trim()
          .replace(/\/+$/, "")
        const allowLoopback =
          request.allowLocalLoopbackCloud || (options.allowLocalLoopbackCloud ?? false)

        yield* enforcePsionicCloudGovernance({
          model: request.model,
          apiBaseUrl: effectiveApiBaseUrl,
          allowLocalLoopbackCloud: allowLoopback,
          directGoogleKey: options.directGoogleKey,
          env: options.env
        })

        let scrubbedSystem = request.systemInstructions
        let scrubbedMessages = request.messages
        if (options.scrubOutboundSecrets !== false) {
          if (scrubbedSystem.length > 0) {
            const redSys = yield* psionic
              .redact(scrubbedSystem)
              .pipe(Effect.mapError(mapPsionicErrorToEffuseAiError))
            scrubbedSystem = redSys.scrubbedText
          }
          const nextMsgs: Array<AgentMessage> = []
          for (const msg of request.messages) {
            if (msg.content.length > 0) {
              const redMsg = yield* psionic
                .redact(msg.content)
                .pipe(Effect.mapError(mapPsionicErrorToEffuseAiError))
              nextMsgs.push({ ...msg, content: redMsg.scrubbedText })
            } else {
              nextMsgs.push(msg)
            }
          }
          scrubbedMessages = nextMsgs
        }

        const requestedTier =
          parseRequestedTier(request.provider) ?? options.preferTier
        const hw = yield* psionic.hardwareSnapshot.pipe(
          Effect.mapError(mapPsionicErrorToEffuseAiError)
        )
        const requestedCtxTokens = Math.max(512, request.maxTokens ?? 2_048)
        const admission = admitMobileModelLoad({
          availableJetsamBytes: hw.availableJetsamBytes,
          workingSetBytes: hw.workingSetBytes,
          baseDirtyBytes: options.baseDirtyBytes ?? 32 * MHP_MIB,
          kvBytesPerToken: options.kvBytesPerToken ?? 16_384,
          requestedCtxTokens,
          thermalState: hw.thermalState
        })

        const canRunLocal =
          !isGoogleOrGeminiModel(request.model) &&
          hw.gpuSubmissionGateOpen &&
          admission.verdict === "admitted" &&
          (options.localStep !== undefined || options.localComplete !== undefined)

        // Tier 1: `LocalOnDevice` (`FeZealotQ8` / `PQ4A` edge decoder)
        if (requestedTier === "LocalOnDevice" || (requestedTier === undefined && canRunLocal)) {
          if (canRunLocal) {
            if (options.localStep) {
              const stepOut = yield* runStepCallbackEffect(options.localStep, {
                request,
                tier: "LocalOnDevice",
                scrubbedSystemInstructions: scrubbedSystem,
                scrubbedMessages
              })
              return {
                ...stepOut,
                provider: "LocalOnDevice"
              } satisfies AgentRawModelStep
            }
            const combinedPrompt = [
              ...(scrubbedSystem ? [scrubbedSystem] : []),
              ...scrubbedMessages.map((m) => `${m.role}: ${m.content}`)
            ].join("\n")
            const text = yield* Effect.tryPromise({
              try: () =>
                options.localComplete!({
                  prompt: combinedPrompt,
                  model: request.model,
                  requestedCtxTokens
                }),
              catch: (cause) =>
                new EffuseAiError({
                  code: "provider_http_error",
                  message: `LocalOnDevice completion failed: ${String(cause)}`,
                  cause
                })
            })
            return {
              provider: "LocalOnDevice",
              model: request.model,
              text,
              finishReason: "stop",
              toolCalls: [],
              rawUsage: { tier: "LocalOnDevice" }
            } satisfies AgentRawModelStep
          }
          if (requestedTier === "LocalOnDevice") {
            return yield* mapPsionicErrorToEffuseAiError(
              new PsionicServiceError({
                code:
                  admission.verdict === "refused_thermal"
                    ? "thermal_refused"
                    : !hw.gpuSubmissionGateOpen
                      ? "gpu_gate_closed"
                      : "no_local_decoder",
                tier: "LocalOnDevice",
                message: "LocalOnDevice execution refused by hardware policy or missing decoder."
              })
            )
          }
        }

        // Tier 2: `PairedHost` (`PsionicDaemonServer` over LAN / Tailscale / `OA3E` v3 PQ tunnel)
        const pairedReachable = options.pairedHost?.isReachable() === true
        if (
          requestedTier === "PairedHost" ||
          (requestedTier === undefined &&
            !isGoogleOrGeminiModel(request.model) &&
            pairedReachable &&
            (options.pairedHostStep !== undefined || options.pairedHost?.complete !== undefined))
        ) {
          if (
            pairedReachable &&
            (options.pairedHostStep !== undefined || options.pairedHost?.complete !== undefined)
          ) {
            if (options.pairedHostStep) {
              const stepOut = yield* runStepCallbackEffect(options.pairedHostStep, {
                request,
                tier: "PairedHost",
                scrubbedSystemInstructions: scrubbedSystem,
                scrubbedMessages
              })
              return {
                ...stepOut,
                provider: "PairedHost"
              } satisfies AgentRawModelStep
            }
            const combinedPrompt = [
              ...(scrubbedSystem ? [scrubbedSystem] : []),
              ...scrubbedMessages.map((m) => `${m.role}: ${m.content}`)
            ].join("\n")
            const text = yield* Effect.tryPromise({
              try: () =>
                options.pairedHost!.complete!({
                  prompt: combinedPrompt,
                  model: request.model
                }),
              catch: (cause) =>
                new EffuseAiError({
                  code: "provider_http_error",
                  status: 503,
                  message: `PairedHost completion failed: ${String(cause)}`,
                  cause
                })
            })
            return {
              provider: "PairedHost",
              model: request.model,
              text,
              finishReason: "stop",
              toolCalls: [],
              rawUsage: { tier: "PairedHost" }
            } satisfies AgentRawModelStep
          }
          if (requestedTier === "PairedHost") {
            return yield* mapPsionicErrorToEffuseAiError(
              new PsionicServiceError({
                code: "paired_host_unreachable",
                tier: "PairedHost",
                message: "PairedHost is unreachable; refusing unrequested cloud fallback."
              })
            )
          }
        }

        // Tier 3: `OpenAgentsCloud` (`https://openagents.com/api/v1`)
        const token = (
          options.getBearerToken?.() ?? options.getCloudBearerToken?.()
        )?.trim()
        if (!token) {
          return yield* new EffuseAiError({
            code: "auth_missing",
            status: 401,
            message: `OpenAgents Cloud Bearer auth is required for ${effectiveApiBaseUrl}; refusing unauthenticated call.`
          })
        }

        const { signal: outboundSignal, effectiveTimeoutMs } = buildOutboundProviderTimeoutSignal({
          timeoutMs: request.timeoutMs,
          signal: request.signal
        })
        const endpoint = `${effectiveApiBaseUrl}/chat/completions`
        const doFetch = options.fetchImpl ?? options.cloudFetch ?? globalThis.fetch
        const payload: Record<string, unknown> = {
          model: request.model,
          messages: serializeOpenAiMessages(scrubbedSystem, scrubbedMessages),
          ...(request.wireTools.length > 0 ? { tools: request.wireTools } : {}),
          ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
          ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
          ...(request.responseJsonSchema !== undefined
            ? {
                response_format: {
                  type: "json_schema",
                  json_schema: {
                    name: `${request.agentName}_output`,
                    schema: request.responseJsonSchema
                  }
                }
              }
            : {})
        }

        const fetchEffect = Effect.tryPromise({
          try: () =>
            doFetch(endpoint, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${token}`
              },
              body: JSON.stringify(payload),
              ...(outboundSignal !== undefined ? { signal: outboundSignal } : {})
            }),
          catch: (cause) =>
            new EffuseAiError({
              code: outboundSignal?.aborted ? "provider_timeout" : "provider_http_error",
              message: `OpenAgents Cloud HTTP request failed for ${endpoint}`,
              cause
            })
        })

        const response =
          effectiveTimeoutMs !== undefined
            ? yield* Effect.gen(function* () {
                const timed = yield* Effect.timeoutOption(
                  fetchEffect,
                  Duration.millis(effectiveTimeoutMs)
                )
                if (Option.isNone(timed)) {
                  return yield* new EffuseAiError({
                    code: "provider_timeout",
                    message: `OpenAgents Cloud HTTP call exceeded timeoutMs=${effectiveTimeoutMs}ms (${endpoint}).`
                  })
                }
                return timed.value
              })
            : yield* fetchEffect

        if (!response.ok) {
          return yield* new EffuseAiError({
            code:
              response.status === 401 || response.status === 403
                ? "auth_missing"
                : "provider_http_error",
            status: response.status,
            message: `OpenAgents Cloud HTTP ${response.status} from ${endpoint}`
          })
        }

        const body = yield* Effect.tryPromise({
          try: () => response.json() as Promise<Record<string, unknown>>,
          catch: (cause) =>
            new EffuseAiError({
              code: "provider_invalid_json",
              message: `Malformed JSON from ${endpoint}`,
              cause
            })
        })

        const choices = Array.isArray(body["choices"]) ? body["choices"] : []
        const firstChoice =
          typeof choices[0] === "object" && choices[0] !== null
            ? (choices[0] as Record<string, unknown>)
            : {}
        const msgObj =
          typeof firstChoice["message"] === "object" && firstChoice["message"] !== null
            ? (firstChoice["message"] as Record<string, unknown>)
            : {}
        const finishReason =
          typeof firstChoice["finish_reason"] === "string" &&
          firstChoice["finish_reason"].length > 0
            ? firstChoice["finish_reason"]
            : "stop"
        const text = typeof msgObj["content"] === "string" ? msgObj["content"] : ""
        const reasoningText =
          typeof msgObj["reasoning_content"] === "string"
            ? msgObj["reasoning_content"]
            : typeof msgObj["reasoning"] === "string"
              ? msgObj["reasoning"]
              : ""

        const rawCalls = Array.isArray(msgObj["tool_calls"]) ? msgObj["tool_calls"] : []
        const parsedCalls: Array<AgentToolCall> = []
        for (let i = 0; i < rawCalls.length; i++) {
          const item = rawCalls[i]
          if (typeof item !== "object" || item === null) continue
          const rec = item as Record<string, unknown>
          const fnObj =
            typeof rec["function"] === "object" && rec["function"] !== null
              ? (rec["function"] as Record<string, unknown>)
              : {}
          const name = typeof fnObj["name"] === "string" ? fnObj["name"] : ""
          if (name.length === 0) continue
          const id =
            typeof rec["id"] === "string" && rec["id"].length > 0 ? rec["id"] : `call_${i}`
          const args = typeof fnObj["arguments"] === "string" ? fnObj["arguments"] : "{}"
          parsedCalls.push({ id, name, arguments: args })
        }

        const rawUsage =
          typeof body["usage"] === "object" &&
          body["usage"] !== null &&
          !Array.isArray(body["usage"])
            ? (body["usage"] as Record<string, unknown>)
            : {}

        return {
          provider: "OpenAgentsCloud",
          model: typeof body["model"] === "string" ? body["model"] : request.model,
          text,
          reasoningText,
          finishReason,
          toolCalls: parsedCalls,
          rawUsage: { ...rawUsage, tier: "OpenAgentsCloud" }
        } satisfies AgentRawModelStep
      })

      const api: EffuseAiProviderApi = {
        invokeStep: invokePsionicStep,
        streamStep: (request) =>
          Stream.unwrap(
            Effect.map(invokePsionicStep(request), (rawStep) =>
              Stream.fromIterable(rawStepToStreamParts(rawStep, "OpenAgentsCloud"))
            )
          ),
        embedBatch: Effect.fn("PsionicEffuseAiProvider.embedBatch")(function* (req) {
          const out = yield* embedWithPsionic(req.texts, {
            model: req.model,
            tier: parseRequestedTier(req.provider) ?? options.preferTier,
            apiBaseUrl: req.apiBaseUrl || configuredCloudBase,
            allowLocalLoopbackCloud:
              req.allowLocalLoopbackCloud || (options.allowLocalLoopbackCloud ?? false),
            getCloudBearerToken: options.getBearerToken ?? options.getCloudBearerToken,
            directGoogleKey: options.directGoogleKey,
            env: options.env,
            fetchImpl: options.fetchImpl ?? options.cloudFetch,
            timeoutMs: req.timeoutMs,
            signal: req.signal
          })
          return {
            provider: out.tier,
            model: out.model,
            vectors: out.vectors,
            rawUsage: out.rawUsage,
            inputTokens: out.inputTokens
          }
        })
      }

      return EffuseAiProvider.of(api)
    })
  )
}
