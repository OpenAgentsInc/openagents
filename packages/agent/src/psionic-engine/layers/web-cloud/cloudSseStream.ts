/**
 * Pure Effect v4 OpenAI-compatible SSE streaming client for `WebCloudSandboxLayer`.
 *
 * Composes `HttpClient`, `ModelRetry`, `Sse.decode()` (`effect/encoding/Sse`),
 * `repairPartialJsonObject`, `createQwen4XmlToolCallStreamNormalizer`, proactive/reactive
 * Vertex ADC `401` token healing, and strict `--zdr` / `confidential/*` non-downgrade gates.
 */
import * as Clock from "effect/Clock"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Sse from "effect/encoding/Sse"
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import {
  applyVertexThinkingConfig,
  isDirectVertexInferenceUrl
} from "@openagentsinc/shared/vertex-thoughts.ts"
import {
  isTruncatedStreamError,
  stripLegacyStreamInterruptedUserAdvice
} from "../../../harness/prefixFingerprint.ts"
import { deriveStableSessionCacheSalt } from "../../../oaHarnessCore.ts"
import { resolveInferenceEndpointUrl } from "../../../neonProviderPlugin.ts"
import { isStrictLoopbackUrl } from "../../../protocol/loopback.ts"
import * as ModelRetry from "../../../providers/modelRetry.ts"
import { repairPartialJsonObject } from "../../../providers/partialJson.ts"
import {
  createQwen4XmlToolCallStreamNormalizer,
  extractQwen4ToolParamTypes,
  parsePsionicQwen4SseStatusLine
} from "../../../providers/qwen4XmlToolCalls.ts"
import type { ToolWireDefinition } from "../../../tools/workspaceTools.ts"
import {
  isPsionicWireV2Header,
  parsePsionicWireDecoderLine,
  PSIONIC_WIRE_HEADER,
  PSIONIC_WIRE_V2,
  PsionicProviderStreamError,
  type EngineExecVmReceipt
} from "../../index.ts"
import {
  decodeJsonRecordOption,
  enforceConfidentialZdrTarget,
  normalizeCloudModelRoute,
  type VertexTokenManager,
  type WebCloudInferenceConfig
} from "./authAndLoopback.ts"

export interface CloudWireToolCall {
  readonly id: string
  readonly name: string
  readonly arguments: string
}

export type CloudChatMessage =
  | { readonly role: "system"; readonly content: string }
  | {
      readonly role: "user"
      readonly content:
        | string
        | ReadonlyArray<
            | { readonly type: "text"; readonly text: string }
            | { readonly type: "image_url"; readonly image_url: { readonly url: string } }
          >
    }
  | {
      readonly role: "assistant"
      readonly content: string | null
      readonly reasoning_content?: string | undefined
      readonly tool_calls?:
        | ReadonlyArray<{
            readonly id: string
            readonly type: "function"
            readonly function: { readonly name: string; readonly arguments: string }
          }>
        | undefined
    }
  | {
      readonly role: "tool"
      readonly tool_call_id: string
      readonly name: string
      readonly content: string
    }

export type CloudRoundStreamEvent =
  | {
      readonly _tag: "Phase"
      readonly phase: string
      readonly label: string
      readonly detail?: string | undefined
    }
  | { readonly _tag: "ThoughtDelta"; readonly text: string }
  | { readonly _tag: "TextDelta"; readonly text: string }
  | {
      readonly _tag: "ToolCallDraft"
      readonly index: number
      readonly name: string
      readonly partialArgs?: Readonly<Record<string, unknown>> | undefined
    }
  | {
      readonly _tag: "RoundDone"
      readonly text: string
      readonly reasoning: string
      readonly toolCalls: ReadonlyArray<CloudWireToolCall>
      readonly ttftMs: number
      readonly decodeMs: number
      readonly inputTokens: number
      readonly outputTokens: number
      readonly cacheReadTokens: number
      readonly cacheWriteTokens: number
      readonly reasoningTokens: number
      readonly wireVersion?: 1 | 2 | undefined
      readonly stopDetail?: string | undefined
      readonly numRetractions?: number | undefined
      readonly jumpForwardTokens?: number | undefined
      readonly eosFallback?: boolean | undefined
      readonly execVmReceipts?: ReadonlyArray<EngineExecVmReceipt> | undefined
    }

interface MutableStreamToolAcc {
  id: string
  name: string
  arguments: string
  authenticated?: boolean | undefined
}

function isApprovedPsionicWireCloudTarget(rawUrl: string): boolean {
  if (isDirectVertexInferenceUrl(rawUrl)) return false
  if (isStrictLoopbackUrl(rawUrl)) return true
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    return host === "openagents.com" || host.endsWith(".openagents.com")
  } catch {
    return false
  }
}

export interface ExecuteCloudInferenceRoundInput {
  readonly sessionId: string
  readonly turnId: string
  readonly rawModel: string
  readonly zdr?: boolean | undefined
  readonly messages: ReadonlyArray<CloudChatMessage>
  readonly tools: ReadonlyArray<ToolWireDefinition>
  readonly signal?: AbortSignal | undefined
  readonly getInferenceConfig: () => WebCloudInferenceConfig
  readonly getAuthHeader: () => string | null
  readonly getBillingTeamId?: (() => string | null) | undefined
  readonly requireAuth: boolean
  readonly vertexTokenManager: VertexTokenManager | null
  readonly httpClient: HttpClient.HttpClient
  readonly retryOptions?: ModelRetry.ModelRetryPolicyOptions | undefined
}

export const streamCloudInferenceRound = (
  input: ExecuteCloudInferenceRoundInput
): Stream.Stream<CloudRoundStreamEvent, PsionicProviderStreamError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const cfg = input.getInferenceConfig()
      const route = normalizeCloudModelRoute(input.rawModel, {
        zdr: input.zdr || cfg.zdrDefault
      })
      const baseTargetUrl = resolveInferenceEndpointUrl(cfg.apiOrigin, cfg.inferenceUrl)
      const zdrCheck = enforceConfidentialZdrTarget({
        route,
        mode: cfg.mode,
        targetUrl: baseTargetUrl,
        confidentialUrls: cfg.confidentialQwen4Urls
      })
      if (!zdrCheck.ok) {
        return Stream.fail(
          new PsionicProviderStreamError({
            provider: cfg.mode,
            status: 403,
            retryable: false,
            message: `[${zdrCheck.error.code}] ${zdrCheck.error.message}`
          })
        )
      }
      const targetUrl = zdrCheck.resolvedUrl

      const resolveAuthHeader = (
        force: boolean
      ): Effect.Effect<string | null, PsionicProviderStreamError> =>
        Effect.gen(function* () {
          if (input.vertexTokenManager && cfg.mode === "vertex_adc") {
            return yield* input.vertexTokenManager.getAuthHeaderEffect({ force }).pipe(
              Effect.mapError(
                (err) =>
                  new PsionicProviderStreamError({
                    provider: "vertex_adc",
                    status: err.status ?? 401,
                    retryable: false,
                    message: err.message
                  })
              )
            )
          }
          return input.getAuthHeader()
        })

      let activeAuth = yield* resolveAuthHeader(false)
      if (input.requireAuth && (!activeAuth || activeAuth.trim().length === 0)) {
        return Stream.fail(
          new PsionicProviderStreamError({
            provider: cfg.mode,
            status: 401,
            retryable: false,
            message: "auth_required: Log in to OpenAgents to send messages."
          })
        )
      }

      const openAiTools = input.tools.map((t) => ({
        type: "function" as const,
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters
        }
      }))

      const bodyObj: Record<string, unknown> = {
        model: route.wireModel,
        messages: input.messages,
        stream: true,
        stream_options: { include_usage: true },
        ...(openAiTools.length > 0 ? { tools: openAiTools } : {}),
        ...(route.zdrRequired ? { zdr: true } : {})
      }
      if (route.isConfidential) {
        bodyObj["preserve_thinking"] = true
        bodyObj["cache_prompt"] = true
        bodyObj["temperature"] = 0
        bodyObj["top_k"] = 40
      }
      if (isDirectVertexInferenceUrl(targetUrl)) {
        applyVertexThinkingConfig(bodyObj, bodyObj)
      }
      const serializedBody = JSON.stringify(bodyObj)

      const decideRetry = yield* ModelRetry.makePolicy({
        maxRetries: input.retryOptions?.maxRetries ?? 2,
        baseDelayMs: input.retryOptions?.baseDelayMs ?? 150,
        maxDelayMs: input.retryOptions?.maxDelayMs ?? 2_000,
        enableUnreachableWindow: false
      })

      let refreshed401 = false
      let clientRes: HttpClientResponse.HttpClientResponse | undefined
      const retryNotices: Array<CloudRoundStreamEvent> = []
      const reqStartMs = yield* Clock.currentTimeMillis

      const shouldNegotiatePsionicWire =
        route.isConfidential || isApprovedPsionicWireCloudTarget(targetUrl)

      for (;;) {
        if (input.signal?.aborted) {
          return Stream.empty
        }
        let req = HttpClientRequest.post(targetUrl).pipe(
          HttpClientRequest.setHeader("accept", "text/event-stream"),
          HttpClientRequest.setHeader("x-openagents-client", "psionic-engine-w4c")
        )
        if (shouldNegotiatePsionicWire) {
          req = HttpClientRequest.setHeader(req, PSIONIC_WIRE_HEADER, PSIONIC_WIRE_V2)
        }
        if (activeAuth && activeAuth.trim().length > 0) {
          req = HttpClientRequest.setHeader(req, "authorization", activeAuth.trim())
        }
        const teamId = input.getBillingTeamId?.()?.trim() ?? ""
        if (teamId.length > 0) {
          req = HttpClientRequest.setHeader(req, "x-openagents-team-id", teamId)
        }
        if (route.zdrRequired) {
          req = HttpClientRequest.setHeader(req, "x-oa-zdr", "1")
        }
        if (route.isConfidential) {
          const salt = deriveStableSessionCacheSalt(input.sessionId, teamId)
          if (salt.length > 0) {
            req = HttpClientRequest.setHeader(req, "x-psionic-cache-salt", salt)
          }
        }
        req = HttpClientRequest.bodyText(req, serializedBody, "application/json")

        const execRes = yield* Effect.result(
          input.httpClient
            .execute(req)
            .pipe(Effect.provideService(HttpClient.TracerPropagationEnabled, false))
        )
        if (execRes._tag === "Failure") {
          const netCause = ModelRetry.classifyNetworkRetryCause(execRes.failure)
          const decision = yield* decideRetry({ cause: netCause, retry: netCause.isRetryable })
          if (decision?.retry && !input.signal?.aborted) {
            retryNotices.push({
              _tag: "Phase",
              phase: "retrying",
              label: `Retrying network error (${decision.attempt})…`,
              detail: netCause.reason.message.slice(0, 120)
            })
            yield* Effect.sleep(Duration.millis(decision.delay))
            continue
          }
          return Stream.fail(
            new PsionicProviderStreamError({
              provider: cfg.mode,
              retryable: netCause.isRetryable,
              message: netCause.reason.message
            })
          )
        }

        const res = execRes.success
        if (
          res.status === 401 &&
          !refreshed401 &&
          input.vertexTokenManager &&
          cfg.mode === "vertex_adc"
        ) {
          refreshed401 = true
          const refreshed = yield* Effect.result(resolveAuthHeader(true))
          if (
            refreshed._tag === "Success" &&
            refreshed.success &&
            refreshed.success !== activeAuth
          ) {
            activeAuth = refreshed.success
            continue
          }
        }

        if (res.status >= 200 && res.status < 300) {
          if (route.zdrRequired || route.isConfidential) {
            const zdrHeader = (res.headers["x-oa-zdr-verified"] ?? "").toLowerCase()
            const teeHeader = (res.headers["x-oa-tee"] ?? "").toLowerCase()
            const downgraded = (res.headers["x-oa-downgraded"] ?? "").toLowerCase()
            if (zdrHeader === "false" || teeHeader === "false" || downgraded === "true") {
              return Stream.fail(
                new PsionicProviderStreamError({
                  provider: cfg.mode,
                  status: 403,
                  retryable: false,
                  message: `[zdr_non_downgrade] Upstream response for '${route.wireModel}' violated TEE/ZDR non-downgrade policy.`
                })
              )
            }
          }
          clientRes = res
          break
        }

        const errText = yield* res.text.pipe(Effect.orElseSucceed(() => ""))
        const httpCause = ModelRetry.classifyHttpRetryCause({
          status: res.status,
          message: errText || `HTTP ${res.status}`,
          headers: res.headers as Readonly<Record<string, string | undefined>>
        })
        const decision = yield* decideRetry({ cause: httpCause, retry: httpCause.isRetryable })
        if (decision?.retry && !input.signal?.aborted) {
          retryNotices.push({
            _tag: "Phase",
            phase: "retrying",
            label: `Retrying HTTP ${res.status} (${decision.attempt})…`,
            detail: errText.slice(0, 120) || undefined
          })
          yield* Effect.sleep(Duration.millis(decision.delay))
          continue
        }
        return Stream.fail(
          new PsionicProviderStreamError({
            provider: cfg.mode,
            status: res.status,
            retryable: httpCause.isRetryable,
            message: errText.trim() || `HTTP ${res.status} from ${targetUrl}`
          })
        )
      }

      const isPsionicWireV2 = isPsionicWireV2Header(clientRes!.headers["x-psionic-wire"])
      return decodeOpenAiSseResponseStream({
        response: clientRes!,
        isPsionicWireV2,
        provider: cfg.mode,
        tools: input.tools,
        reqStartMs,
        retryNotices,
        signal: input.signal
      })
    })
  )

const decodeOpenAiSseResponseStream = (opts: {
  readonly response: HttpClientResponse.HttpClientResponse
  readonly isPsionicWireV2: boolean
  readonly provider: string
  readonly tools: ReadonlyArray<ToolWireDefinition>
  readonly reqStartMs: number
  readonly retryNotices: ReadonlyArray<CloudRoundStreamEvent>
  readonly signal?: AbortSignal | undefined
}): Stream.Stream<CloudRoundStreamEvent, PsionicProviderStreamError> => {
  const xmlNormalizer = opts.isPsionicWireV2
    ? undefined
    : createQwen4XmlToolCallStreamNormalizer(
        opts.tools.length > 0 ? extractQwen4ToolParamTypes(opts.tools) : undefined
      )
  const toolAccs = new Map<number, MutableStreamToolAcc>()
  let commentLineBuf = ""
  const pendingStatusPhases: Array<CloudRoundStreamEvent> = []
  let firstTokenMs: number | undefined
  let fullText = ""
  let fullReasoning = ""
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let reasoningTokens = 0
  let stopDetail: string | undefined
  let metaNumRetractions: number | undefined
  let decoderRetractions = 0
  let sawGrammarMetrics = false
  let jumpForwardTokensTotal = 0
  let eosFallbackTriggered = false
  const execVmReceipts: Array<EngineExecVmReceipt> = []

  const markFirstToken = (): void => {
    if (firstTokenMs === undefined) {
      firstTokenMs = Date.now()
    }
  }

  const handleCommentLine = (line: string): void => {
    const parsedStatus = parsePsionicQwen4SseStatusLine(line)
    if (parsedStatus) {
      pendingStatusPhases.push({
        _tag: "Phase",
        phase: parsedStatus.phase,
        label: parsedStatus.phase,
        ...(parsedStatus.detail !== undefined ? { detail: parsedStatus.detail } : {})
      })
      return
    }
    if (!opts.isPsionicWireV2) return
    const frame = parsePsionicWireDecoderLine(line)
    if (!frame) return
    switch (frame.type) {
      case "phase": {
        if (frame.to !== "stop") markFirstToken()
        break
      }
      case "tool_call": {
        markFirstToken()
        let targetIdx = frame.index >= 0 ? frame.index : toolAccs.size
        if (frame.id.length > 0) {
          for (const [existingIdx, existingAcc] of toolAccs.entries()) {
            if (existingAcc.id === frame.id) {
              targetIdx = existingIdx
              break
            }
          }
        }
        const canonicalId =
          frame.id.length > 0 ? frame.id : (toolAccs.get(targetIdx)?.id ?? `call_${targetIdx + 1}`)
        const partialArgs = repairPartialJsonObject(frame.arguments_json)
        const repairedArgs =
          partialArgs !== undefined
            ? JSON.stringify(partialArgs)
            : frame.arguments_json.trim() || "{}"
        toolAccs.set(targetIdx, {
          id: canonicalId,
          name: frame.name,
          arguments: repairedArgs,
          authenticated: true
        })
        pendingStatusPhases.push({
          _tag: "ToolCallDraft",
          index: targetIdx,
          name: frame.name,
          ...(partialArgs !== undefined ? { partialArgs } : {})
        })
        break
      }
      case "harness": {
        if (frame.action === "gdn_rollback" || frame.retracted_tokens > 0) {
          decoderRetractions += 1
        }
        pendingStatusPhases.push({
          _tag: "Phase",
          phase: "oa_decoder_harness",
          label: `Tier-${frame.tier} ${frame.action}`,
          detail: `${frame.reason} (retracted=${frame.retracted_tokens})`
        })
        break
      }
      case "exec_vm": {
        execVmReceipts.push({ receiptId: frame.receipt_id, ok: frame.ok })
        break
      }
      case "grammar": {
        sawGrammarMetrics = true
        jumpForwardTokensTotal += Math.max(0, frame.jump_forward_tokens)
        if (frame.eos_fallback) {
          eosFallbackTriggered = true
          stopDetail ??= "grammar_eos_fallback"
        }
        break
      }
    }
  }

  const scanComments = (chunk: string): void => {
    commentLineBuf += chunk.replaceAll("\r\n", "\n")
    let nl = commentLineBuf.indexOf("\n")
    while (nl !== -1) {
      const line = commentLineBuf.slice(0, nl)
      commentLineBuf = commentLineBuf.slice(nl + 1)
      if (line.startsWith(":")) {
        handleCommentLine(line)
      }
      nl = commentLineBuf.indexOf("\n")
    }
  }

  const sseEvents = opts.response.stream.pipe(
    Stream.decodeText(),
    Stream.mapError(
      (err) =>
        new PsionicProviderStreamError({
          provider: opts.provider,
          retryable: false,
          message: err.message
        })
    ),
    Stream.tap((chunk) =>
      Effect.sync(() => {
        scanComments(chunk)
      })
    ),
    Stream.pipeThroughChannel(Sse.decode()),
    Stream.catchTags({
      Retry: () => Stream.empty,
      SseError: (err) =>
        Stream.fail(
          new PsionicProviderStreamError({
            provider: opts.provider,
            retryable: false,
            message: `SSE decode error: ${err.message}`
          })
        )
    }),
    Stream.flatMap((sseEv) => {
      if (opts.signal?.aborted) return Stream.empty
      const out: Array<CloudRoundStreamEvent> = []
      while (pendingStatusPhases.length > 0) {
        out.push(pendingStatusPhases.shift()!)
      }
      const rawData = sseEv.data.trim()
      if (rawData.length === 0 || rawData === "[DONE]") {
        return Stream.fromIterable(out)
      }
      const decoded = decodeJsonRecordOption(rawData)
      if (Option.isNone(decoded)) {
        return Stream.fromIterable(out)
      }
      const payload = decoded.value
      if (typeof payload["error"] === "object" && payload["error"] !== null) {
        const errRec = payload["error"] as Record<string, unknown>
        const rawErrMsg =
          typeof errRec["message"] === "string" && errRec["message"].trim().length > 0
            ? errRec["message"].trim()
            : typeof errRec["code"] === "string"
              ? errRec["code"]
              : "Upstream inference stream error"
        const cleanMsg = stripLegacyStreamInterruptedUserAdvice(rawErrMsg) || rawErrMsg
        const retryable =
          isTruncatedStreamError(errRec) ||
          isTruncatedStreamError(cleanMsg) ||
          /overload|529|temporarily unavailable|capacity/i.test(cleanMsg)
        return Stream.fail(
          new PsionicProviderStreamError({
            provider: opts.provider,
            retryable,
            message: cleanMsg
          })
        )
      }

      const usageObj =
        typeof payload["usage"] === "object" && payload["usage"] !== null
          ? (payload["usage"] as Record<string, unknown>)
          : undefined
      if (usageObj) {
        if (typeof usageObj["prompt_tokens"] === "number") inputTokens = usageObj["prompt_tokens"]
        if (typeof usageObj["completion_tokens"] === "number") {
          outputTokens = usageObj["completion_tokens"]
        }
        const promptDetails =
          typeof usageObj["prompt_tokens_details"] === "object" &&
          usageObj["prompt_tokens_details"] !== null
            ? (usageObj["prompt_tokens_details"] as Record<string, unknown>)
            : undefined
        if (promptDetails && typeof promptDetails["cached_tokens"] === "number") {
          cacheReadTokens = promptDetails["cached_tokens"]
        } else if (typeof usageObj["cache_read_input_tokens"] === "number") {
          cacheReadTokens = usageObj["cache_read_input_tokens"]
        }
        if (typeof usageObj["cache_creation_input_tokens"] === "number") {
          cacheWriteTokens = usageObj["cache_creation_input_tokens"]
        }
        const compDetails =
          typeof usageObj["completion_tokens_details"] === "object" &&
          usageObj["completion_tokens_details"] !== null
            ? (usageObj["completion_tokens_details"] as Record<string, unknown>)
            : undefined
        if (compDetails && typeof compDetails["reasoning_tokens"] === "number") {
          reasoningTokens = compDetails["reasoning_tokens"]
        }
      }
      const metaObj =
        typeof payload["meta_info"] === "object" && payload["meta_info"] !== null
          ? (payload["meta_info"] as Record<string, unknown>)
          : undefined
      if (metaObj && typeof metaObj["num_retractions"] === "number") {
        metaNumRetractions = metaObj["num_retractions"]
      }
      if (typeof payload["stop_detail"] === "string" && payload["stop_detail"].length > 0) {
        stopDetail = payload["stop_detail"]
      }

      const choices = Array.isArray(payload["choices"]) ? payload["choices"] : []
      for (const ch of choices) {
        if (typeof ch !== "object" || ch === null) continue
        const choiceRec = ch as Record<string, unknown>
        if (typeof choiceRec["stop_detail"] === "string" && choiceRec["stop_detail"].length > 0) {
          stopDetail = choiceRec["stop_detail"]
        }
        const delta =
          typeof choiceRec["delta"] === "object" && choiceRec["delta"] !== null
            ? (choiceRec["delta"] as Record<string, unknown>)
            : undefined
        if (!delta) continue

        const reasoningPiece =
          typeof delta["reasoning_content"] === "string"
            ? delta["reasoning_content"]
            : typeof delta["reasoning"] === "string"
              ? delta["reasoning"]
              : ""
        if (reasoningPiece.length > 0) {
          markFirstToken()
          fullReasoning += reasoningPiece
          out.push({ _tag: "ThoughtDelta", text: reasoningPiece })
        }

        const contentPiece = typeof delta["content"] === "string" ? delta["content"] : ""
        if (contentPiece.length > 0) {
          if (opts.isPsionicWireV2 || !xmlNormalizer) {
            markFirstToken()
            fullText += contentPiece
            out.push({ _tag: "TextDelta", text: contentPiece })
          } else {
            const drained = xmlNormalizer.push(contentPiece, false)
            if (drained.safeText.length > 0) {
              markFirstToken()
              fullText += drained.safeText
              out.push({ _tag: "TextDelta", text: drained.safeText })
            }
            for (const xmlTc of drained.extractedCalls) {
              markFirstToken()
              const nextIdx = toolAccs.size === 0 ? 0 : Math.max(...toolAccs.keys()) + 1
              toolAccs.set(nextIdx, {
                id: xmlTc.id,
                name: xmlTc.name,
                arguments: xmlTc.argumentsJson
              })
              const partialArgs = repairPartialJsonObject(xmlTc.argumentsJson)
              out.push({
                _tag: "ToolCallDraft",
                index: nextIdx,
                name: xmlTc.name,
                ...(partialArgs !== undefined ? { partialArgs } : {})
              })
            }
          }
        }

        const rawToolCalls = Array.isArray(delta["tool_calls"]) ? delta["tool_calls"] : []
        for (const rawTc of rawToolCalls) {
          if (typeof rawTc !== "object" || rawTc === null) continue
          markFirstToken()
          const tcRec = rawTc as Record<string, unknown>
          const idx = typeof tcRec["index"] === "number" ? tcRec["index"] : 0
          let acc = toolAccs.get(idx)
          if (!acc) {
            acc = { id: `call_${idx + 1}`, name: "", arguments: "" }
            toolAccs.set(idx, acc)
          }
          if (!acc.authenticated && typeof tcRec["id"] === "string" && tcRec["id"].length > 0) {
            acc.id = tcRec["id"]
          }
          if (acc.authenticated) {
            continue
          }
          const fnObj =
            typeof tcRec["function"] === "object" && tcRec["function"] !== null
              ? (tcRec["function"] as Record<string, unknown>)
              : undefined
          if (fnObj) {
            if (typeof fnObj["name"] === "string" && fnObj["name"].length > 0) {
              acc.name += fnObj["name"]
            }
            if (typeof fnObj["arguments"] === "string" && fnObj["arguments"] !== "") {
              acc.arguments += fnObj["arguments"]
            }
          }
          if (acc.name.length > 0) {
            const partialArgs = repairPartialJsonObject(acc.arguments)
            out.push({
              _tag: "ToolCallDraft",
              index: idx,
              name: acc.name,
              ...(partialArgs !== undefined ? { partialArgs } : {})
            })
          }
        }
      }

      return Stream.fromIterable(out)
    })
  )

  const finalizeStream = Stream.suspend(() => {
    if (commentLineBuf.startsWith(":")) {
      handleCommentLine(commentLineBuf)
      commentLineBuf = ""
    }
    const tailEvents: Array<CloudRoundStreamEvent> = []
    while (pendingStatusPhases.length > 0) {
      tailEvents.push(pendingStatusPhases.shift()!)
    }
    if (!opts.isPsionicWireV2 && xmlNormalizer) {
      const finalDrain = xmlNormalizer.push("", true)
      if (finalDrain.safeText.length > 0) {
        markFirstToken()
        fullText += finalDrain.safeText
        tailEvents.push({ _tag: "TextDelta", text: finalDrain.safeText })
      }
      for (const xmlTc of finalDrain.extractedCalls) {
        markFirstToken()
        const nextIdx = toolAccs.size === 0 ? 0 : Math.max(...toolAccs.keys()) + 1
        toolAccs.set(nextIdx, {
          id: xmlTc.id,
          name: xmlTc.name,
          arguments: xmlTc.argumentsJson
        })
      }
    }

    const toolCalls: Array<CloudWireToolCall> = [...toolAccs.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, acc]) => acc.name.trim().length > 0)
      .map(([, acc]) => ({
        id: acc.id,
        name: acc.name.trim(),
        arguments: acc.arguments.trim().length > 0 ? acc.arguments : "{}"
      }))

    const effectiveNumRetractions =
      metaNumRetractions !== undefined || decoderRetractions > 0
        ? Math.max(metaNumRetractions ?? 0, decoderRetractions)
        : undefined
    if (stopDetail === "grammar_eos_fallback" && !eosFallbackTriggered) {
      eosFallbackTriggered = true
      sawGrammarMetrics = true
    }

    const endMs = Date.now()
    const ttftMs = Math.max(0, (firstTokenMs ?? endMs) - opts.reqStartMs)
    const decodeMs = Math.max(0, endMs - (firstTokenMs ?? endMs))
    const estOut = outputTokens > 0 ? outputTokens : Math.max(0, Math.ceil(fullText.length / 4))
    tailEvents.push({
      _tag: "RoundDone",
      text: fullText,
      reasoning: fullReasoning,
      toolCalls,
      ttftMs,
      decodeMs,
      inputTokens,
      outputTokens: estOut,
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens,
      wireVersion: opts.isPsionicWireV2 ? 2 : 1,
      ...(stopDetail !== undefined ? { stopDetail } : {}),
      ...(effectiveNumRetractions !== undefined ? { numRetractions: effectiveNumRetractions } : {}),
      ...(sawGrammarMetrics
        ? {
            jumpForwardTokens: jumpForwardTokensTotal,
            eosFallback: eosFallbackTriggered
          }
        : {}),
      ...(execVmReceipts.length > 0 ? { execVmReceipts } : {})
    })
    return Stream.fromIterable(tailEvents)
  })

  return Stream.fromIterable(opts.retryNotices).pipe(
    Stream.concat(sseEvents),
    Stream.concat(finalizeStream)
  )
}
