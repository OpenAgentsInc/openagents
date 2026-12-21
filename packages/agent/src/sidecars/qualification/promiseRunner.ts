// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14360)
import { execFile as nodeExecFile } from "node:child_process"
import crypto from "node:crypto"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type { GgufThinkingMode } from "../ggufInspector.ts"
import {
  SYNTHETIC_64X64_RED_PNG_DATA_URL,
  buildModelProfileKey,
  formatQualificationBadgeSummary,
  redactQualificationExcerpt,
  type ModelQualificationCapabilities,
  type ModelQualificationReceipt,
  type QualificationPerformanceMetrics,
  type QualificationProbeId,
  type QualificationProbeResult,
  type QualificationProbeStatus
} from "../modelProfileStore.ts"
import {
  ALWAYS_THINKING_P1_MIN_TOKENS,
  MAX_FULL_CONTEXT_QUALIFICATION_BUDGET_MS,
  MAX_QUALIFICATION_BUDGET_MS,
  ModelQualificationError,
  QUALIFICATION_SEED,
  QUALIFICATION_TEMPERATURE,
  buildLongContextNeedlePrompt,
  evaluateLongContextNeedleResponse,
  hasLeakedToolMarkup,
  inspectThinkTagHygiene,
  parseQwen4XmlToolCalls,
  type LongContextNeedleVerdict,
  type QualifyModelOptions
} from "./hygieneAndNeedles.ts"
import {
  QUALIFY_TOOL_PARAM_TYPES,
  QUALIFY_TOOL_SPEC,
  normalizeApiV1Url,
  postJsonChatCompletionPromise,
  postStreamingBenchmarkProbePromise,
  withDeadlineAbortPromise,
  type ChatCompletionTurnResult
} from "./httpTransport.ts"
import type { CoreProbesRunResult } from "./probesP1ToP6.ts"
import type { ExtendedProbesRunResult } from "./probesP7ToP8.ts"
import { parseSidecarQualifyReceiptJson } from "./receiptParser.ts"

const execFileAsync = promisify(nodeExecFile)

async function settleTurn<A>(
  run: () => Promise<A>
): Promise<
  { readonly ok: true; readonly value: A } | { readonly ok: false; readonly message: string }
> {
  try {
    return { ok: true, value: await run() }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

async function runProbesP1ToP6Async(params: {
  readonly v1Url: string
  readonly fetchImpl: typeof fetch
  readonly deadlineMs: number
  readonly modelId: string
  readonly thinkingMode: GgufThinkingMode
  readonly visionReady: boolean
}): Promise<CoreProbesRunResult> {
  const { v1Url, fetchImpl, deadlineMs, modelId, thinkingMode, visionReady } = params
  const probes: QualificationProbeResult[] = []
  let coldTtftMs = 0
  let warmTtftMs = 0
  let prefillTokPerSec = 0
  let decodeTokPerSec = 0

  const p1Start = Date.now()
  const p1MaxTokens = thinkingMode === "always" ? ALWAYS_THINKING_P1_MIN_TOKENS : 128
  const p1Res = await settleTurn<ChatCompletionTurnResult>(() =>
    postJsonChatCompletionPromise({
      v1Url,
      fetchFn: fetchImpl,
      deadlineMs,
      body: {
        model: modelId,
        messages: [
          {
            role: "user",
            content: "Reply with the exact token READY_OK and nothing else."
          }
        ],
        max_tokens: p1MaxTokens,
        chat_template_kwargs: { enable_thinking: false }
      }
    })
  )
  const p1End = Date.now()
  if (p1Res.ok) {
    const turn = p1Res.value
    coldTtftMs = Number(turn.ttftMs.toFixed(2))
    const thinkCheck = inspectThinkTagHygiene(turn.content)
    if (!thinkCheck.balanced) {
      probes.push({
        id: "P1",
        name: "Readiness & thinking-off control",
        mandatory: true,
        status: "fail",
        durationMs: Math.round(p1End - p1Start),
        detail: "Unclosed or stray <think> tag in P1 readiness response.",
        failureCode: "p1_unclosed_think_tag",
        errorExcerpt: redactQualificationExcerpt(turn.content)
      })
    } else if (!thinkCheck.visibleContent.includes("READY_OK")) {
      probes.push({
        id: "P1",
        name: "Readiness & thinking-off control",
        mandatory: true,
        status: "fail",
        durationMs: Math.round(p1End - p1Start),
        detail: "Assistant response did not contain READY_OK.",
        failureCode: "p1_unexpected_output",
        errorExcerpt: redactQualificationExcerpt(thinkCheck.visibleContent)
      })
    } else {
      probes.push({
        id: "P1",
        name: "Readiness & thinking-off control",
        mandatory: true,
        status: "pass",
        durationMs: Math.round(p1End - p1Start),
        detail: `READY_OK verified (max_tokens=${p1MaxTokens}, coldTtft=${coldTtftMs}ms).`
      })
    }
  } else {
    probes.push({
      id: "P1",
      name: "Readiness & thinking-off control",
      mandatory: true,
      status: "fail",
      durationMs: Math.round(p1End - p1Start),
      detail: "P1 readiness request failed.",
      failureCode: /deadline|abort/i.test(p1Res.message)
        ? "qualification_timeout_exceeded"
        : "p1_http_error",
      errorExcerpt: redactQualificationExcerpt(p1Res.message)
    })
  }

  let parsedP2Call: { id: string; name: string; argumentsJson: string } | null = null
  const p2Start = Date.now()
  const p2Res = await settleTurn(() =>
    postJsonChatCompletionPromise({
      v1Url,
      fetchFn: fetchImpl,
      deadlineMs,
      body: {
        model: modelId,
        messages: [
          {
            role: "user",
            content: "Call lookup_repo_status for repo 'openagents' with limit 3."
          }
        ],
        tools: QUALIFY_TOOL_SPEC,
        tool_choice: "auto",
        max_tokens: thinkingMode === "always" ? ALWAYS_THINKING_P1_MIN_TOKENS : 512,
        chat_template_kwargs: { enable_thinking: false }
      }
    })
  )
  const p2End = Date.now()
  if (p2Res.ok) {
    const p2Turn = p2Res.value
    const thinkStripped = inspectThinkTagHygiene(p2Turn.content)
    const xmlParsed = parseQwen4XmlToolCalls(thinkStripped.visibleContent, QUALIFY_TOOL_PARAM_TYPES)
    const effectiveCalls =
      p2Turn.nativeToolCalls.length > 0 ? p2Turn.nativeToolCalls : xmlParsed.toolCalls
    const visibleRemainder =
      p2Turn.nativeToolCalls.length > 0 ? thinkStripped.visibleContent : xmlParsed.cleanedContent

    if (hasLeakedToolMarkup(visibleRemainder)) {
      probes.push({
        id: "P2",
        name: "Tool-call XML / JSON emission",
        mandatory: true,
        status: "fail",
        durationMs: Math.round(p2End - p2Start),
        detail: "Leaked raw <tool_call> or <function=> XML markup in visible assistant content.",
        failureCode: "p2_leaked_tool_xml_markup",
        errorExcerpt: redactQualificationExcerpt(visibleRemainder)
      })
    } else if (effectiveCalls.length === 0) {
      probes.push({
        id: "P2",
        name: "Tool-call XML / JSON emission",
        mandatory: true,
        status: "fail",
        durationMs: Math.round(p2End - p2Start),
        detail: "Model did not emit a lookup_repo_status tool call.",
        failureCode: "p2_missing_tool_call",
        errorExcerpt: redactQualificationExcerpt(visibleRemainder)
      })
    } else {
      const firstCall = effectiveCalls[0]!
      let argsObj: Record<string, unknown> | null = null
      try {
        const parsedArgs = JSON.parse(firstCall.argumentsJson) as unknown
        if (typeof parsedArgs === "object" && parsedArgs !== null && !Array.isArray(parsedArgs)) {
          argsObj = parsedArgs as Record<string, unknown>
        }
      } catch (err) {
        recordNonFatalError("modelQualification.parseP2Args", err)
      }
      if (
        firstCall.name !== "lookup_repo_status" ||
        !argsObj ||
        argsObj["repo"] !== "openagents" ||
        argsObj["limit"] !== 3
      ) {
        probes.push({
          id: "P2",
          name: "Tool-call XML / JSON emission",
          mandatory: true,
          status: "fail",
          durationMs: Math.round(p2End - p2Start),
          detail: "Tool call name or typed arguments did not match schema.",
          failureCode: "p2_invalid_tool_arguments",
          errorExcerpt: redactQualificationExcerpt(`${firstCall.name}(${firstCall.argumentsJson})`)
        })
      } else {
        parsedP2Call = firstCall
        probes.push({
          id: "P2",
          name: "Tool-call XML / JSON emission",
          mandatory: true,
          status: "pass",
          durationMs: Math.round(p2End - p2Start),
          detail: "Verified lookup_repo_status({repo:'openagents', limit:3}) with zero leaked XML."
        })
      }
    }
  } else {
    probes.push({
      id: "P2",
      name: "Tool-call XML / JSON emission",
      mandatory: true,
      status: "fail",
      durationMs: Math.round(p2End - p2Start),
      detail: "P2 tool-call probe failed.",
      failureCode: /deadline|abort/i.test(p2Res.message)
        ? "qualification_timeout_exceeded"
        : "p2_http_error",
      errorExcerpt: redactQualificationExcerpt(p2Res.message)
    })
  }

  const p3Start = Date.now()
  if (!parsedP2Call) {
    probes.push({
      id: "P3",
      name: "Tool-response multi-turn round-trip",
      mandatory: true,
      status: "fail",
      durationMs: 0,
      detail: "Blocked because P2 did not produce a valid tool call.",
      failureCode: "p3_blocked_by_p2"
    })
  } else {
    const p3Call = parsedP2Call
    const p3Res = await settleTurn(() =>
      postJsonChatCompletionPromise({
        v1Url,
        fetchFn: fetchImpl,
        deadlineMs,
        body: {
          model: modelId,
          messages: [
            {
              role: "user",
              content: "Call lookup_repo_status for repo 'openagents' with limit 3."
            },
            {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: p3Call.id,
                  type: "function",
                  function: {
                    name: p3Call.name,
                    arguments: p3Call.argumentsJson
                  }
                }
              ]
            },
            {
              role: "tool",
              tool_call_id: p3Call.id,
              content: JSON.stringify({ status: "green", openIssues: 3 })
            }
          ],
          tools: QUALIFY_TOOL_SPEC,
          max_tokens: thinkingMode === "always" ? ALWAYS_THINKING_P1_MIN_TOKENS : 256,
          chat_template_kwargs: { enable_thinking: false }
        }
      })
    )
    const p3End = Date.now()
    if (p3Res.ok) {
      const p3Turn = p3Res.value
      const hygiene = inspectThinkTagHygiene(p3Turn.content)
      if (!hygiene.balanced || hasLeakedToolMarkup(hygiene.visibleContent)) {
        probes.push({
          id: "P3",
          name: "Tool-response multi-turn round-trip",
          mandatory: true,
          status: "fail",
          durationMs: Math.round(p3End - p3Start),
          detail: "Leaked XML/thinking markup in P3 post-tool response.",
          failureCode: "p3_leaked_markup",
          errorExcerpt: redactQualificationExcerpt(p3Turn.content)
        })
      } else if (!/green/i.test(hygiene.visibleContent) && !hygiene.visibleContent.includes("3")) {
        probes.push({
          id: "P3",
          name: "Tool-response multi-turn round-trip",
          mandatory: true,
          status: "fail",
          durationMs: Math.round(p3End - p3Start),
          detail: "Post-tool assistant answer did not incorporate tool output.",
          failureCode: "p3_ignored_tool_result",
          errorExcerpt: redactQualificationExcerpt(hygiene.visibleContent)
        })
      } else {
        probes.push({
          id: "P3",
          name: "Tool-response multi-turn round-trip",
          mandatory: true,
          status: "pass",
          durationMs: Math.round(p3End - p3Start),
          detail: "Multi-turn tool response synthesized cleanly."
        })
      }
    } else {
      probes.push({
        id: "P3",
        name: "Tool-response multi-turn round-trip",
        mandatory: true,
        status: "fail",
        durationMs: Math.round(p3End - p3Start),
        detail: "P3 tool round-trip probe failed.",
        failureCode: /deadline|abort/i.test(p3Res.message)
          ? "qualification_timeout_exceeded"
          : "p3_http_error",
        errorExcerpt: redactQualificationExcerpt(p3Res.message)
      })
    }
  }

  const p4Start = Date.now()
  const p4Res = await settleTurn(() =>
    postJsonChatCompletionPromise({
      v1Url,
      fetchFn: fetchImpl,
      deadlineMs,
      body: {
        model: modelId,
        messages: [
          {
            role: "user",
            content: "Compute 17 * 23. Think briefly, then state 391."
          }
        ],
        max_tokens: 1024,
        chat_template_kwargs: { enable_thinking: true }
      }
    })
  )
  const p4End = Date.now()
  if (p4Res.ok) {
    const p4Turn = p4Res.value
    const hygiene = inspectThinkTagHygiene(p4Turn.content)
    if (!hygiene.balanced) {
      probes.push({
        id: "P4",
        name: "Thinking tag closure & separation hygiene",
        mandatory: false,
        status: "fail",
        durationMs: Math.round(p4End - p4Start),
        detail: "Unclosed or stray <think> / </think> tag in assistant content.",
        failureCode: "p4_unclosed_or_leaked_think_tag",
        errorExcerpt: redactQualificationExcerpt(p4Turn.content)
      })
    } else if (!hygiene.visibleContent.includes("391")) {
      probes.push({
        id: "P4",
        name: "Thinking tag closure & separation hygiene",
        mandatory: false,
        status: "fail",
        durationMs: Math.round(p4End - p4Start),
        detail: "Visible answer after reasoning did not contain 391.",
        failureCode: "p4_wrong_answer",
        errorExcerpt: redactQualificationExcerpt(hygiene.visibleContent)
      })
    } else {
      probes.push({
        id: "P4",
        name: "Thinking tag closure & separation hygiene",
        mandatory: false,
        status: "pass",
        durationMs: Math.round(p4End - p4Start),
        detail: "Reasoning block cleanly separated and closed."
      })
    }
  } else {
    probes.push({
      id: "P4",
      name: "Thinking tag closure & separation hygiene",
      mandatory: false,
      status: "fail",
      durationMs: Math.round(p4End - p4Start),
      detail: "P4 thinking probe failed.",
      failureCode: /deadline|abort/i.test(p4Res.message)
        ? "qualification_timeout_exceeded"
        : "p4_http_error",
      errorExcerpt: redactQualificationExcerpt(p4Res.message)
    })
  }

  const p5Start = Date.now()
  if (!visionReady) {
    probes.push({
      id: "P5",
      name: "Multimodal 64x64 red PNG check",
      mandatory: false,
      status: "skipped",
      durationMs: 0,
      detail: "Vision projector (mmproj) not enabled; skipped P5."
    })
  } else {
    const p5Res = await settleTurn(() =>
      postJsonChatCompletionPromise({
        v1Url,
        fetchFn: fetchImpl,
        deadlineMs,
        body: {
          model: modelId,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "image_url",
                  image_url: { url: SYNTHETIC_64X64_RED_PNG_DATA_URL }
                },
                {
                  type: "text",
                  text: "What single primary color is this solid square image? Reply in one word."
                }
              ]
            }
          ],
          max_tokens: thinkingMode === "always" ? ALWAYS_THINKING_P1_MIN_TOKENS : 128,
          chat_template_kwargs: { enable_thinking: false }
        }
      })
    )
    const p5End = Date.now()
    if (p5Res.ok) {
      const hygiene = inspectThinkTagHygiene(p5Res.value.content)
      if (!/\bred\b/i.test(hygiene.visibleContent)) {
        probes.push({
          id: "P5",
          name: "Multimodal 64x64 red PNG check",
          mandatory: false,
          status: "fail",
          durationMs: Math.round(p5End - p5Start),
          detail: "Vision response did not identify the 64x64 red square.",
          failureCode: "p5_vision_color_mismatch",
          errorExcerpt: redactQualificationExcerpt(hygiene.visibleContent)
        })
      } else {
        probes.push({
          id: "P5",
          name: "Multimodal 64x64 red PNG check",
          mandatory: false,
          status: "pass",
          durationMs: Math.round(p5End - p5Start),
          detail: "64x64 red PNG identified accurately."
        })
      }
    } else {
      probes.push({
        id: "P5",
        name: "Multimodal 64x64 red PNG check",
        mandatory: false,
        status: "fail",
        durationMs: Math.round(p5End - p5Start),
        detail: "P5 vision probe failed.",
        failureCode: /deadline|abort/i.test(p5Res.message)
          ? "qualification_timeout_exceeded"
          : "p5_http_error",
        errorExcerpt: redactQualificationExcerpt(p5Res.message)
      })
    }
  }

  const p6Start = Date.now()
  const p6Res = await settleTurn(() =>
    postStreamingBenchmarkProbePromise({
      v1Url,
      fetchFn: fetchImpl,
      modelId,
      deadlineMs
    })
  )
  const p6End = Date.now()
  if (p6Res.ok) {
    warmTtftMs = p6Res.value.warmTtftMs
    prefillTokPerSec = p6Res.value.prefillTokPerSec
    decodeTokPerSec = p6Res.value.decodeTokPerSec
    if (coldTtftMs <= 0) coldTtftMs = warmTtftMs
    if (decodeTokPerSec <= 0 || !Number.isFinite(decodeTokPerSec)) {
      probes.push({
        id: "P6",
        name: "Measured TTFT & tok/s receipt",
        mandatory: false,
        status: "fail",
        durationMs: Math.round(p6End - p6Start),
        detail: "P6 benchmark produced zero decode throughput.",
        failureCode: "p6_zero_throughput"
      })
    } else {
      probes.push({
        id: "P6",
        name: "Measured TTFT & tok/s receipt",
        mandatory: false,
        status: "pass",
        durationMs: Math.round(p6End - p6Start),
        detail: `coldTtft=${coldTtftMs}ms, warmTtft=${warmTtftMs}ms, prefill=${prefillTokPerSec} tok/s, decode=${decodeTokPerSec} tok/s.`
      })
    }
  } else {
    probes.push({
      id: "P6",
      name: "Measured TTFT & tok/s receipt",
      mandatory: false,
      status: "fail",
      durationMs: Math.round(p6End - p6Start),
      detail: "P6 benchmark probe failed.",
      failureCode: /deadline|abort/i.test(p6Res.message)
        ? "qualification_timeout_exceeded"
        : "p6_http_error",
      errorExcerpt: redactQualificationExcerpt(p6Res.message)
    })
  }

  return { probes, coldTtftMs, warmTtftMs, prefillTokPerSec, decodeTokPerSec }
}

async function runExtendedProbesP7ToP8Async(params: {
  readonly opts: QualifyModelOptions
  readonly v1Url: string
  readonly rootUrl: string
  readonly fetchImpl: typeof fetch
  readonly deadlineMs: number
  readonly suiteStarted: number
  readonly modelId: string
  readonly thinkingMode: GgufThinkingMode
  readonly probedMaxCtxTokens?: number | undefined
}): Promise<ExtendedProbesRunResult> {
  const {
    opts,
    v1Url,
    rootUrl,
    fetchImpl,
    deadlineMs,
    suiteStarted,
    modelId,
    thinkingMode,
    probedMaxCtxTokens
  } = params
  const extraProbes: QualificationProbeResult[] = []
  let coldPrefillTokPerSec: number | undefined
  let warmCachedTtftMs: number | undefined
  let testedCtxTokens: number | undefined
  let needleHits50Pct: number | undefined
  let needleHits85Pct: number | undefined
  const targetMaxCtx = Math.max(
    1_024,
    Math.floor(opts.maxCtxTokens ?? probedMaxCtxTokens ?? 65_536)
  )

  if (opts.fullContext) {
    const p7Start = Date.now()
    const words50 = Math.max(48, Math.round((targetMaxCtx * 0.5) / 1.45))
    const words85 = Math.max(64, Math.round((targetMaxCtx * 0.85) / 1.45))
    const spec50 = buildLongContextNeedlePrompt({
      seed: BigInt(QUALIFICATION_SEED) ^ 0x5037_3530n,
      nonce: `${suiteStarted}50`,
      wordCount: words50
    })
    const spec85 = buildLongContextNeedlePrompt({
      seed: BigInt(QUALIFICATION_SEED) ^ 0x5037_3835n,
      nonce: `${suiteStarted}85`,
      wordCount: words85
    })

    const turn50Res = await settleTurn(() =>
      postJsonChatCompletionPromise({
        v1Url,
        fetchFn: fetchImpl,
        deadlineMs,
        body: {
          model: modelId,
          messages: [{ role: "user", content: spec50.prompt }],
          max_tokens: thinkingMode === "always" ? ALWAYS_THINKING_P1_MIN_TOKENS : 128,
          cache_prompt: true,
          chat_template_kwargs: { enable_thinking: false }
        }
      })
    )
    const warmTurnRes = turn50Res.ok
      ? await settleTurn(() =>
          postJsonChatCompletionPromise({
            v1Url,
            fetchFn: fetchImpl,
            deadlineMs,
            body: {
              model: modelId,
              messages: [{ role: "user", content: spec50.prompt }],
              max_tokens: 32,
              cache_prompt: true,
              chat_template_kwargs: { enable_thinking: false }
            }
          })
        )
      : null
    const turn85Res = await settleTurn(() =>
      postJsonChatCompletionPromise({
        v1Url,
        fetchFn: fetchImpl,
        deadlineMs,
        body: {
          model: modelId,
          messages: [{ role: "user", content: spec85.prompt }],
          max_tokens: thinkingMode === "always" ? ALWAYS_THINKING_P1_MIN_TOKENS : 128,
          cache_prompt: false,
          chat_template_kwargs: { enable_thinking: false }
        }
      })
    )
    const p7End = Date.now()

    if (turn50Res.ok && turn85Res.ok) {
      const v50 = evaluateLongContextNeedleResponse({
        rawContent: turn50Res.value.content,
        needles: spec50.needles,
        finishReason: turn50Res.value.finishReason
      })
      const v85 = evaluateLongContextNeedleResponse({
        rawContent: turn85Res.value.content,
        needles: spec85.needles,
        finishReason: turn85Res.value.finishReason
      })
      needleHits50Pct = v50.matchedNeedles
      needleHits85Pct = v85.matchedNeedles
      testedCtxTokens = targetMaxCtx
      const promptTok85 =
        turn85Res.value.promptTokens > 0
          ? turn85Res.value.promptTokens
          : Math.round(targetMaxCtx * 0.85)
      coldPrefillTokPerSec = Number(
        (
          turn85Res.value.prefillTps ?? promptTok85 / Math.max(0.001, turn85Res.value.ttftMs / 1000)
        ).toFixed(2)
      )
      if (warmTurnRes && warmTurnRes.ok) {
        warmCachedTtftMs = Number(warmTurnRes.value.ttftMs.toFixed(2))
      }
      if (!v50.ok || !v85.ok) {
        const failedV = !v50.ok ? v50 : v85
        extraProbes.push({
          id: "P7",
          name: "Long-context 3-needle exact retrieval (50%/85%)",
          mandatory: true,
          status: "fail",
          durationMs: Math.round(p7End - p7Start),
          detail: `${failedV.detail} (50%=${v50.matchedNeedles}/3, 85%=${v85.matchedNeedles}/3)`,
          failureCode: failedV.failureCode ?? "p7_needle_mismatch"
        })
      } else {
        extraProbes.push({
          id: "P7",
          name: "Long-context 3-needle exact retrieval (50%/85%)",
          mandatory: true,
          status: "pass",
          durationMs: Math.round(p7End - p7Start),
          detail: `3/3 needles at 50% & 85% of ${targetMaxCtx} ctx (coldPrefill=${coldPrefillTokPerSec} tok/s${warmCachedTtftMs !== undefined ? `, warmCachedTtft=${warmCachedTtftMs}ms` : ""}).`
        })
      }
    } else {
      const errMsg = !turn50Res.ok
        ? turn50Res.message
        : !turn85Res.ok
          ? turn85Res.message
          : "P7 failed"
      extraProbes.push({
        id: "P7",
        name: "Long-context 3-needle exact retrieval (50%/85%)",
        mandatory: true,
        status: "fail",
        durationMs: Math.round(p7End - p7Start),
        detail: "P7 long-context needle probe failed.",
        failureCode: /deadline|abort/i.test(errMsg)
          ? "qualification_timeout_exceeded"
          : "p7_http_error",
        errorExcerpt: redactQualificationExcerpt(errMsg)
      })
    }
  }

  let soakSlots: number | undefined
  let soakNeedleHits: number | undefined
  let soakNeedleTotal: number | undefined
  let peakGpuResidentBytes: number | undefined
  let peakHostAnonBytes: number | undefined
  let peakFootprintBytes: number | undefined
  const admittedCapBytes =
    opts.admittedCapBytes && opts.admittedCapBytes > 0
      ? Math.floor(opts.admittedCapBytes)
      : undefined

  if (opts.soakSlots !== undefined && opts.soakSlots > 1) {
    const nSlots = Math.floor(opts.soakSlots)
    soakSlots = nSlots
    soakNeedleTotal = nSlots * 3
    const p8Start = Date.now()
    const wordsPerSlot = Math.max(48, Math.round((targetMaxCtx * 0.85) / 1.45))
    const slotSpecs = Array.from({ length: nSlots }, (_, slotIdx) =>
      buildLongContextNeedlePrompt({
        seed: BigInt(QUALIFICATION_SEED) ^ BigInt(0x5038_0000 + slotIdx),
        nonce: `${suiteStarted}s${slotIdx}`,
        wordCount: wordsPerSlot
      })
    )

    const p8Remaining = Math.max(250, Math.floor(deadlineMs - Date.now()))
    const p8Res = await settleTurn(() =>
      withDeadlineAbortPromise(
        p8Remaining,
        "Qualification deadline exceeded during P8 concurrent soak.",
        async (signal) => {
          const responses = await Promise.all(
            slotSpecs.map(async (spec) => {
              const res = await fetchImpl(`${v1Url}/chat/completions`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  model: modelId,
                  messages: [{ role: "user", content: spec.prompt }],
                  max_tokens: thinkingMode === "always" ? ALWAYS_THINKING_P1_MIN_TOKENS : 128,
                  temperature: QUALIFICATION_TEMPERATURE,
                  seed: QUALIFICATION_SEED,
                  cache_prompt: false,
                  stream: false,
                  chat_template_kwargs: { enable_thinking: false }
                }),
                signal
              })
              if (!res.ok) {
                throw new Error(`HTTP ${res.status} on concurrent soak slot`)
              }
              const payload = (await res.json()) as Record<string, unknown>
              const choices = Array.isArray(payload["choices"]) ? payload["choices"] : []
              const first =
                choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null
                  ? (choices[0] as Record<string, unknown>)
                  : {}
              const msg =
                typeof first["message"] === "object" && first["message"] !== null
                  ? (first["message"] as Record<string, unknown>)
                  : {}
              return {
                content: typeof msg["content"] === "string" ? msg["content"] : "",
                finishReason:
                  typeof first["finish_reason"] === "string" ? first["finish_reason"] : null,
                needles: spec.needles
              }
            })
          )

          let residencyRec: Record<string, unknown> | null = null
          for (const suffix of ["/server_info", "/health"] as const) {
            try {
              const rRes = await fetchImpl(`${rootUrl}${suffix}`, { method: "GET", signal })
              if (rRes.ok) {
                const parsed = (await rRes.json()) as unknown
                if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
                  residencyRec = parsed as Record<string, unknown>
                  break
                }
              }
            } catch (err) {
              recordNonFatalError("modelQualification.residencySample", err)
            }
          }
          return { responses, residencyRec }
        }
      )
    )
    const p8End = Date.now()

    if (p8Res.ok) {
      let hits = 0
      let slotFailure: LongContextNeedleVerdict | null = null
      for (const r of p8Res.value.responses) {
        const verdict = evaluateLongContextNeedleResponse({
          rawContent: r.content,
          needles: r.needles,
          finishReason: r.finishReason
        })
        hits += verdict.matchedNeedles
        if (!verdict.ok && !slotFailure) slotFailure = verdict
      }
      soakNeedleHits = hits

      const rRec = p8Res.value.residencyRec
      if (rRec) {
        if (
          typeof rRec["gpu_resident_bytes"] === "number" &&
          Number.isFinite(rRec["gpu_resident_bytes"]) &&
          rRec["gpu_resident_bytes"] > 0
        ) {
          peakGpuResidentBytes = rRec["gpu_resident_bytes"]
        }
        if (
          typeof rRec["host_anon_bytes"] === "number" &&
          Number.isFinite(rRec["host_anon_bytes"]) &&
          rRec["host_anon_bytes"] > 0
        ) {
          peakHostAnonBytes = rRec["host_anon_bytes"]
        }
        if (
          typeof rRec["peak_footprint_bytes"] === "number" &&
          Number.isFinite(rRec["peak_footprint_bytes"]) &&
          rRec["peak_footprint_bytes"] > 0
        ) {
          peakFootprintBytes = rRec["peak_footprint_bytes"]
        }
      }

      const capExceeded =
        peakFootprintBytes !== undefined &&
        admittedCapBytes !== undefined &&
        peakFootprintBytes > admittedCapBytes

      if (slotFailure || hits !== nSlots * 3) {
        extraProbes.push({
          id: "P8",
          name: "Concurrent full-KV multi-slot needle soak",
          mandatory: true,
          status: "fail",
          durationMs: Math.round(p8End - p8Start),
          detail: slotFailure?.detail ?? `Matched ${hits}/${nSlots * 3} concurrent soak needles.`,
          failureCode: "p8_soak_needle_mismatch"
        })
      } else if (capExceeded) {
        extraProbes.push({
          id: "P8",
          name: "Concurrent full-KV multi-slot needle soak",
          mandatory: true,
          status: "fail",
          durationMs: Math.round(p8End - p8Start),
          detail: `Peak footprint (${peakFootprintBytes} B) exceeded admitted cap (${admittedCapBytes} B).`,
          failureCode: "p8_footprint_exceeds_admitted_cap"
        })
      } else {
        extraProbes.push({
          id: "P8",
          name: "Concurrent full-KV multi-slot needle soak",
          mandatory: true,
          status: "pass",
          durationMs: Math.round(p8End - p8Start),
          detail: `${hits}/${nSlots * 3} concurrent needles verified across ${nSlots} slots.`
        })
      }
    } else {
      extraProbes.push({
        id: "P8",
        name: "Concurrent full-KV multi-slot needle soak",
        mandatory: true,
        status: "fail",
        durationMs: Math.round(p8End - p8Start),
        detail: "P8 concurrent soak probe failed.",
        failureCode: /deadline|abort/i.test(p8Res.message)
          ? "qualification_timeout_exceeded"
          : "p8_http_error",
        errorExcerpt: redactQualificationExcerpt(p8Res.message)
      })
    }
  }

  return {
    extraProbes,
    ...(coldPrefillTokPerSec !== undefined ? { coldPrefillTokPerSec } : {}),
    ...(warmCachedTtftMs !== undefined ? { warmCachedTtftMs } : {}),
    ...(testedCtxTokens !== undefined ? { testedCtxTokens } : {}),
    ...(needleHits50Pct !== undefined ? { needleHits50Pct } : {}),
    ...(needleHits85Pct !== undefined ? { needleHits85Pct } : {}),
    ...(soakSlots !== undefined ? { soakSlots } : {}),
    ...(soakNeedleHits !== undefined ? { soakNeedleHits } : {}),
    ...(soakNeedleTotal !== undefined ? { soakNeedleTotal } : {}),
    ...(peakGpuResidentBytes !== undefined ? { peakGpuResidentBytes } : {}),
    ...(peakHostAnonBytes !== undefined ? { peakHostAnonBytes } : {}),
    ...(peakFootprintBytes !== undefined ? { peakFootprintBytes } : {}),
    ...(admittedCapBytes !== undefined ? { admittedCapBytes } : {})
  }
}

export async function qualifyLocalModelAsync(
  opts: QualifyModelOptions
): Promise<ModelQualificationReceipt> {
  const wantsExtendedGate = Boolean(opts.fullContext || (opts.soakSlots ?? 0) > 1)
  const maxBudgetCeiling = wantsExtendedGate
    ? MAX_FULL_CONTEXT_QUALIFICATION_BUDGET_MS
    : MAX_QUALIFICATION_BUDGET_MS
  const budgetMs = Math.min(
    maxBudgetCeiling,
    Math.max(500, Math.floor(opts.timeoutMs ?? maxBudgetCeiling))
  )
  const suiteStarted = Date.now()
  const deadlineMs = suiteStarted + budgetMs

  let engineBuild = opts.engineBuild?.trim() || "psionic-local"
  const gpuId = opts.gpuId?.trim() || "gpu0"
  const modelId = opts.modelId?.trim() || "qwen4-35b-a3b"

  if (opts.sidecarBin && !opts.baseUrl) {
    const tmpOut = path.join(
      os.tmpdir(),
      `oa-qualify-${process.pid}-${crypto.randomBytes(6).toString("hex")}.json`
    )
    const args: string[] = ["--qualify-json", tmpOut]
    if (opts.fullContext) args.push("--qualify-full-ctx")
    if (opts.soakSlots && opts.soakSlots > 1) {
      args.push("--qualify-soak-slots", String(Math.floor(opts.soakSlots)))
    }
    if (opts.weightsPath) args.push("--model", opts.weightsPath)
    if (opts.loraPath) args.push("--lora", opts.loraPath)
    if (opts.mmprojPath) args.push("--mmproj", opts.mmprojPath)
    if (opts.chatTemplatePath) args.push("--chat-template-file", opts.chatTemplatePath)

    const runExec =
      opts.execFileFn ??
      (async (file, execArgs, execOpts) => {
        const res = await execFileAsync(file, [...execArgs], {
          timeout: execOpts.timeout,
          windowsHide: execOpts.windowsHide,
          encoding: "utf8"
        })
        return { stdout: res.stdout, stderr: res.stderr }
      })

    try {
      const { stdout } = await runExec(opts.sidecarBin, args, {
        timeout: budgetMs,
        windowsHide: true
      })
      const hasTmpOut = await fsp.stat(tmpOut).then(
        () => true,
        () => false
      )
      const jsonText = hasTmpOut ? await fsp.readFile(tmpOut, "utf8") : stdout
      return parseSidecarQualifyReceiptJson(jsonText, {
        weightsSha256: opts.weightsSha256,
        loraSha256: opts.loraSha256,
        engineBuild,
        gpuId,
        modelId
      })
    } catch (err) {
      throw err instanceof ModelQualificationError
        ? err
        : new ModelQualificationError(err instanceof Error ? err.message : String(err), err)
    } finally {
      await fsp.rm(tmpOut, { force: true }).catch((err) => {
        recordNonFatalError("modelQualification.rmTmpOut", err)
      })
    }
  }

  if (!opts.baseUrl) {
    throw new ModelQualificationError("qualifyLocalModel requires either baseUrl or sidecarBin.")
  }

  const fetchImpl = opts.fetchFn ?? fetch
  const v1Url = normalizeApiV1Url(opts.baseUrl)
  const rootUrl = v1Url.slice(0, -3)

  if (opts.preferSidecarQualifyEndpoint) {
    const remaining = Math.max(250, Math.floor(deadlineMs - Date.now()))
    const sidecarReceipt = await withDeadlineAbortPromise(
      remaining,
      "Qualification deadline exceeded during /v1/qualify.",
      async (signal) => {
        const res = await fetchImpl(`${v1Url}/qualify`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            seed: QUALIFICATION_SEED,
            temperature: QUALIFICATION_TEMPERATURE,
            ...(opts.fullContext ? { full_context: true } : {}),
            ...(opts.soakSlots && opts.soakSlots > 1
              ? { soak_slots: Math.floor(opts.soakSlots) }
              : {}),
            ...(opts.admittedCapBytes && opts.admittedCapBytes > 0
              ? { admitted_cap_bytes: Math.floor(opts.admittedCapBytes) }
              : {})
          }),
          signal
        })
        if (!res.ok) return null
        const payload = (await res.json()) as Record<string, unknown>
        return parseSidecarQualifyReceiptJson(payload, {
          weightsSha256: opts.weightsSha256,
          loraSha256: opts.loraSha256,
          engineBuild,
          gpuId,
          modelId
        })
      }
    ).catch((err) => {
      recordNonFatalError("modelQualification.sidecarQualifyFallback", err)
      return null
    })
    if (sidecarReceipt !== null) {
      return sidecarReceipt
    }
  }

  let thinkingMode: GgufThinkingMode = opts.thinkingMode ?? "enable_thinking"
  let visionReady = opts.visionReady ?? false
  let probedMaxCtxTokens: number | undefined
  {
    const propsTimeout = Math.min(2_000, Math.max(200, Math.floor(deadlineMs - Date.now())))
    const props = await withDeadlineAbortPromise(
      propsTimeout,
      "Qualification /props introspection deadline exceeded.",
      async (signal) => {
        const propsRes = await fetchImpl(`${rootUrl}/props`, { method: "GET", signal })
        if (!propsRes.ok) return null
        return (await propsRes.json()) as Record<string, unknown>
      }
    ).catch((err) => {
      recordNonFatalError("modelQualification.propsFallback", err)
      return null
    })
    if (props) {
      if (!opts.engineBuild && typeof props["engine_build"] === "string" && props["engine_build"]) {
        engineBuild = props["engine_build"]
      }
      if (opts.visionReady === undefined && typeof props["vision_ready"] === "boolean") {
        visionReady = props["vision_ready"]
      }
      if (opts.thinkingMode === undefined && typeof props["thinking_control"] === "string") {
        const tc = props["thinking_control"]
        if (tc === "enable_thinking" || tc === "always" || tc === "tags" || tc === "none") {
          thinkingMode = tc
        }
      }
      const rawMaxCtx = props["max_ctx"] ?? props["context_tokens"] ?? props["n_ctx"]
      if (typeof rawMaxCtx === "number" && Number.isFinite(rawMaxCtx) && rawMaxCtx >= 1_024) {
        probedMaxCtxTokens = Math.floor(rawMaxCtx)
      }
    }
  }

  const coreRes = await runProbesP1ToP6Async({
    v1Url,
    fetchImpl,
    deadlineMs,
    modelId,
    thinkingMode,
    visionReady
  })
  const extendedRes = await runExtendedProbesP7ToP8Async({
    opts,
    v1Url,
    rootUrl,
    fetchImpl,
    deadlineMs,
    suiteStarted,
    modelId,
    thinkingMode,
    probedMaxCtxTokens
  })

  const probes: QualificationProbeResult[] = [...coreRes.probes, ...extendedRes.extraProbes]
  const profileKey = buildModelProfileKey({
    weightsSha256: opts.weightsSha256,
    loraSha256: opts.loraSha256,
    engineBuild,
    gpuId
  })

  const probeStatus = (id: QualificationProbeId): QualificationProbeStatus =>
    probes.find((p) => p.id === id)?.status ?? "fail"
  const hasProbeId = (id: QualificationProbeId): boolean => probes.some((p) => p.id === id)

  const mandatoryPassed = probes.filter((p) => p.mandatory).every((p) => p.status === "pass")
  const passed = probes.every((p) => p.status === "pass" || p.status === "skipped")

  const capabilities: ModelQualificationCapabilities = {
    chatReady: probeStatus("P1") === "pass",
    toolsVerified: probeStatus("P2") === "pass" && probeStatus("P3") === "pass",
    thinkingVerified: probeStatus("P4") === "pass",
    visionVerified: probeStatus("P5") === "pass",
    ...(hasProbeId("P7") ? { longContextVerified: probeStatus("P7") === "pass" } : {}),
    ...(hasProbeId("P8") ? { concurrentSoakVerified: probeStatus("P8") === "pass" } : {})
  }

  const firstFail = probes.find((p) => p.status === "fail")
  const metrics: QualificationPerformanceMetrics = {
    coldTtftMs: coreRes.coldTtftMs,
    warmTtftMs: coreRes.warmTtftMs,
    prefillTokPerSec: coreRes.prefillTokPerSec,
    decodeTokPerSec: coreRes.decodeTokPerSec,
    ...(extendedRes.coldPrefillTokPerSec !== undefined
      ? { coldPrefillTokPerSec: extendedRes.coldPrefillTokPerSec }
      : {}),
    ...(extendedRes.warmCachedTtftMs !== undefined
      ? { warmCachedTtftMs: extendedRes.warmCachedTtftMs }
      : {}),
    ...(extendedRes.testedCtxTokens !== undefined
      ? { testedCtxTokens: extendedRes.testedCtxTokens }
      : {}),
    ...(extendedRes.needleHits50Pct !== undefined
      ? { needleHits50Pct: extendedRes.needleHits50Pct }
      : {}),
    ...(extendedRes.needleHits85Pct !== undefined
      ? { needleHits85Pct: extendedRes.needleHits85Pct }
      : {}),
    ...(extendedRes.soakSlots !== undefined ? { soakSlots: extendedRes.soakSlots } : {}),
    ...(extendedRes.soakNeedleHits !== undefined
      ? { soakNeedleHits: extendedRes.soakNeedleHits }
      : {}),
    ...(extendedRes.soakNeedleTotal !== undefined
      ? { soakNeedleTotal: extendedRes.soakNeedleTotal }
      : {}),
    ...(extendedRes.peakGpuResidentBytes !== undefined
      ? { peakGpuResidentBytes: extendedRes.peakGpuResidentBytes }
      : {}),
    ...(extendedRes.peakHostAnonBytes !== undefined
      ? { peakHostAnonBytes: extendedRes.peakHostAnonBytes }
      : {}),
    ...(extendedRes.peakFootprintBytes !== undefined
      ? { peakFootprintBytes: extendedRes.peakFootprintBytes }
      : {}),
    ...(extendedRes.admittedCapBytes !== undefined
      ? { admittedCapBytes: extendedRes.admittedCapBytes }
      : {})
  }
  const suiteEnded = Date.now()

  return {
    profileKey,
    weightsSha256: opts.weightsSha256.trim().toLowerCase(),
    loraSha256:
      opts.loraSha256 && opts.loraSha256.trim().length > 0
        ? opts.loraSha256.trim().toLowerCase()
        : null,
    engineBuild,
    gpuId,
    modelId,
    qualifiedAt: suiteEnded,
    durationMs: Math.round(suiteEnded - suiteStarted),
    passed,
    mandatoryPassed,
    capabilities,
    metrics,
    probes,
    failureCode: firstFail?.failureCode ?? null,
    badgeSummary: formatQualificationBadgeSummary({
      capabilities,
      decodeTokPerSec: coreRes.decodeTokPerSec
    })
  }
}
