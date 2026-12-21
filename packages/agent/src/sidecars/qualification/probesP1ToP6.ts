// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14360)
import { Clock, Effect } from "effect";
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts";
import type { GgufThinkingMode } from "../ggufInspector.ts";
import {
  SYNTHETIC_64X64_RED_PNG_DATA_URL,
  redactQualificationExcerpt,
  type QualificationProbeResult,
} from "../modelProfileStore.ts";
import {
  ALWAYS_THINKING_P1_MIN_TOKENS,
  hasLeakedToolMarkup,
  inspectThinkTagHygiene,
  parseQwen4XmlToolCalls,
} from "./hygieneAndNeedles.ts";
import {
  QUALIFY_TOOL_PARAM_TYPES,
  QUALIFY_TOOL_SPEC,
  postJsonChatCompletionEffect,
  postStreamingBenchmarkProbeEffect,
} from "./httpTransport.ts";

export interface CoreProbesRunResult {
  readonly probes: QualificationProbeResult[];
  readonly coldTtftMs: number;
  readonly warmTtftMs: number;
  readonly prefillTokPerSec: number;
  readonly decodeTokPerSec: number;
}

export const runProbesP1ToP6Effect = (params: {
  readonly v1Url: string;
  readonly fetchImpl: typeof fetch;
  readonly deadlineMs: number;
  readonly modelId: string;
  readonly thinkingMode: GgufThinkingMode;
  readonly visionReady: boolean;
}): Effect.Effect<CoreProbesRunResult> =>
  Effect.gen(function* () {
    const { v1Url, fetchImpl, deadlineMs, modelId, thinkingMode, visionReady } = params;
    const probes: QualificationProbeResult[] = [];
    let coldTtftMs = 0;
    let warmTtftMs = 0;
    let prefillTokPerSec = 0;
    let decodeTokPerSec = 0;

    // ── P1: Deterministic Readiness & Thinking-Off Control (`>= 1024` floor on always-thinking) ──
    const p1Start = yield* Clock.currentTimeMillis;
    const p1MaxTokens = thinkingMode === "always" ? ALWAYS_THINKING_P1_MIN_TOKENS : 128;
    const p1Result = yield* Effect.result(
      postJsonChatCompletionEffect({
        v1Url,
        fetchFn: fetchImpl,
        deadlineMs,
        body: {
          model: modelId,
          messages: [
            {
              role: "user",
              content: "Reply with the exact token READY_OK and nothing else.",
            },
          ],
          max_tokens: p1MaxTokens,
          chat_template_kwargs: { enable_thinking: false },
        },
      }),
    );
    const p1End = yield* Clock.currentTimeMillis;
    if (p1Result._tag === "Success") {
      const turn = p1Result.success;
      coldTtftMs = Number(turn.ttftMs.toFixed(2));
      const thinkCheck = inspectThinkTagHygiene(turn.content);
      if (!thinkCheck.balanced) {
        probes.push({
          id: "P1",
          name: "Readiness & thinking-off control",
          mandatory: true,
          status: "fail",
          durationMs: Math.round(p1End - p1Start),
          detail: "Unclosed or stray <think> tag in P1 readiness response.",
          failureCode: "p1_unclosed_think_tag",
          errorExcerpt: redactQualificationExcerpt(turn.content),
        });
      } else if (!thinkCheck.visibleContent.includes("READY_OK")) {
        probes.push({
          id: "P1",
          name: "Readiness & thinking-off control",
          mandatory: true,
          status: "fail",
          durationMs: Math.round(p1End - p1Start),
          detail: "Assistant response did not contain READY_OK.",
          failureCode: "p1_unexpected_output",
          errorExcerpt: redactQualificationExcerpt(thinkCheck.visibleContent),
        });
      } else {
        probes.push({
          id: "P1",
          name: "Readiness & thinking-off control",
          mandatory: true,
          status: "pass",
          durationMs: Math.round(p1End - p1Start),
          detail: `READY_OK verified (max_tokens=${p1MaxTokens}, coldTtft=${coldTtftMs}ms).`,
        });
      }
    } else {
      const msg = p1Result.failure.message;
      probes.push({
        id: "P1",
        name: "Readiness & thinking-off control",
        mandatory: true,
        status: "fail",
        durationMs: Math.round(p1End - p1Start),
        detail: "P1 readiness request failed.",
        failureCode: /deadline|abort/i.test(msg)
          ? "qualification_timeout_exceeded"
          : "p1_http_error",
        errorExcerpt: redactQualificationExcerpt(msg),
      });
    }

    // ── P2 & P3: `<tool_call>` XML / Structured Function-Call Round-Trip ──
    let parsedP2Call: { id: string; name: string; argumentsJson: string } | null = null;
    const p2Start = yield* Clock.currentTimeMillis;
    const p2Result = yield* Effect.result(
      postJsonChatCompletionEffect({
        v1Url,
        fetchFn: fetchImpl,
        deadlineMs,
        body: {
          model: modelId,
          messages: [
            {
              role: "user",
              content: "Call lookup_repo_status for repo 'openagents' with limit 3.",
            },
          ],
          tools: QUALIFY_TOOL_SPEC,
          tool_choice: "auto",
          max_tokens: thinkingMode === "always" ? ALWAYS_THINKING_P1_MIN_TOKENS : 512,
          chat_template_kwargs: { enable_thinking: false },
        },
      }),
    );
    const p2End = yield* Clock.currentTimeMillis;
    if (p2Result._tag === "Success") {
      const p2Turn = p2Result.success;
      const thinkStripped = inspectThinkTagHygiene(p2Turn.content);
      const xmlParsed = parseQwen4XmlToolCalls(
        thinkStripped.visibleContent,
        QUALIFY_TOOL_PARAM_TYPES,
      );
      const effectiveCalls =
        p2Turn.nativeToolCalls.length > 0 ? p2Turn.nativeToolCalls : xmlParsed.toolCalls;
      const visibleRemainder =
        p2Turn.nativeToolCalls.length > 0
          ? thinkStripped.visibleContent
          : xmlParsed.cleanedContent;

      if (hasLeakedToolMarkup(visibleRemainder)) {
        probes.push({
          id: "P2",
          name: "Tool-call XML / JSON emission",
          mandatory: true,
          status: "fail",
          durationMs: Math.round(p2End - p2Start),
          detail: "Leaked raw <tool_call> or <function=> XML markup in visible assistant content.",
          failureCode: "p2_leaked_tool_xml_markup",
          errorExcerpt: redactQualificationExcerpt(visibleRemainder),
        });
      } else if (effectiveCalls.length === 0) {
        probes.push({
          id: "P2",
          name: "Tool-call XML / JSON emission",
          mandatory: true,
          status: "fail",
          durationMs: Math.round(p2End - p2Start),
          detail: "Model did not emit a lookup_repo_status tool call.",
          failureCode: "p2_missing_tool_call",
          errorExcerpt: redactQualificationExcerpt(visibleRemainder),
        });
      } else {
        const firstCall = effectiveCalls[0]!;
        let argsObj: Record<string, unknown> | null = null;
        try {
          const parsedArgs = JSON.parse(firstCall.argumentsJson) as unknown;
          if (typeof parsedArgs === "object" && parsedArgs !== null && !Array.isArray(parsedArgs)) {
            argsObj = parsedArgs as Record<string, unknown>;
          }
        } catch (err) {
          recordNonFatalError("modelQualification.parseP2Args", err);
          argsObj = null;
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
            errorExcerpt: redactQualificationExcerpt(
              `${firstCall.name}(${firstCall.argumentsJson})`,
            ),
          });
        } else {
          parsedP2Call = firstCall;
          probes.push({
            id: "P2",
            name: "Tool-call XML / JSON emission",
            mandatory: true,
            status: "pass",
            durationMs: Math.round(p2End - p2Start),
            detail: "Verified lookup_repo_status({repo:'openagents', limit:3}) with zero leaked XML.",
          });
        }
      }
    } else {
      const msg = p2Result.failure.message;
      probes.push({
        id: "P2",
        name: "Tool-call XML / JSON emission",
        mandatory: true,
        status: "fail",
        durationMs: Math.round(p2End - p2Start),
        detail: "P2 tool-call probe failed.",
        failureCode: /deadline|abort/i.test(msg)
          ? "qualification_timeout_exceeded"
          : "p2_http_error",
        errorExcerpt: redactQualificationExcerpt(msg),
      });
    }

    const p3Start = yield* Clock.currentTimeMillis;
    if (!parsedP2Call) {
      probes.push({
        id: "P3",
        name: "Tool-response multi-turn round-trip",
        mandatory: true,
        status: "fail",
        durationMs: 0,
        detail: "Blocked because P2 did not produce a valid tool call.",
        failureCode: "p3_blocked_by_p2",
      });
    } else {
      const p3Result = yield* Effect.result(
        postJsonChatCompletionEffect({
          v1Url,
          fetchFn: fetchImpl,
          deadlineMs,
          body: {
            model: modelId,
            messages: [
              {
                role: "user",
                content: "Call lookup_repo_status for repo 'openagents' with limit 3.",
              },
              {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: parsedP2Call.id,
                    type: "function",
                    function: {
                      name: parsedP2Call.name,
                      arguments: parsedP2Call.argumentsJson,
                    },
                  },
                ],
              },
              {
                role: "tool",
                tool_call_id: parsedP2Call.id,
                content: JSON.stringify({ status: "green", openIssues: 3 }),
              },
            ],
            tools: QUALIFY_TOOL_SPEC,
            max_tokens: thinkingMode === "always" ? ALWAYS_THINKING_P1_MIN_TOKENS : 256,
            chat_template_kwargs: { enable_thinking: false },
          },
        }),
      );
      const p3End = yield* Clock.currentTimeMillis;
      if (p3Result._tag === "Success") {
        const p3Turn = p3Result.success;
        const hygiene = inspectThinkTagHygiene(p3Turn.content);
        if (!hygiene.balanced || hasLeakedToolMarkup(hygiene.visibleContent)) {
          probes.push({
            id: "P3",
            name: "Tool-response multi-turn round-trip",
            mandatory: true,
            status: "fail",
            durationMs: Math.round(p3End - p3Start),
            detail: "Leaked XML/thinking markup in P3 post-tool response.",
            failureCode: "p3_leaked_markup",
            errorExcerpt: redactQualificationExcerpt(p3Turn.content),
          });
        } else if (
          !/green/i.test(hygiene.visibleContent) &&
          !hygiene.visibleContent.includes("3")
        ) {
          probes.push({
            id: "P3",
            name: "Tool-response multi-turn round-trip",
            mandatory: true,
            status: "fail",
            durationMs: Math.round(p3End - p3Start),
            detail: "Post-tool assistant answer did not incorporate tool output.",
            failureCode: "p3_ignored_tool_result",
            errorExcerpt: redactQualificationExcerpt(hygiene.visibleContent),
          });
        } else {
          probes.push({
            id: "P3",
            name: "Tool-response multi-turn round-trip",
            mandatory: true,
            status: "pass",
            durationMs: Math.round(p3End - p3Start),
            detail: "Multi-turn tool response synthesized cleanly.",
          });
        }
      } else {
        const msg = p3Result.failure.message;
        probes.push({
          id: "P3",
          name: "Tool-response multi-turn round-trip",
          mandatory: true,
          status: "fail",
          durationMs: Math.round(p3End - p3Start),
          detail: "P3 tool round-trip probe failed.",
          failureCode: /deadline|abort/i.test(msg)
            ? "qualification_timeout_exceeded"
            : "p3_http_error",
          errorExcerpt: redactQualificationExcerpt(msg),
        });
      }
    }

    // ── P4: `<think>` Closure & Reasoning Separation Hygiene ──
    const p4Start = yield* Clock.currentTimeMillis;
    const p4Result = yield* Effect.result(
      postJsonChatCompletionEffect({
        v1Url,
        fetchFn: fetchImpl,
        deadlineMs,
        body: {
          model: modelId,
          messages: [
            {
              role: "user",
              content: "Compute 17 * 23. Think briefly, then state 391.",
            },
          ],
          max_tokens: 1024,
          chat_template_kwargs: { enable_thinking: true },
        },
      }),
    );
    const p4End = yield* Clock.currentTimeMillis;
    if (p4Result._tag === "Success") {
      const p4Turn = p4Result.success;
      const hygiene = inspectThinkTagHygiene(p4Turn.content);
      if (!hygiene.balanced) {
        probes.push({
          id: "P4",
          name: "Thinking tag closure & separation hygiene",
          mandatory: false,
          status: "fail",
          durationMs: Math.round(p4End - p4Start),
          detail: "Unclosed or stray <think> / </think> tag in assistant content.",
          failureCode: "p4_unclosed_or_leaked_think_tag",
          errorExcerpt: redactQualificationExcerpt(p4Turn.content),
        });
      } else if (!hygiene.visibleContent.includes("391")) {
        probes.push({
          id: "P4",
          name: "Thinking tag closure & separation hygiene",
          mandatory: false,
          status: "fail",
          durationMs: Math.round(p4End - p4Start),
          detail: "Visible answer after reasoning did not contain 391.",
          failureCode: "p4_wrong_answer",
          errorExcerpt: redactQualificationExcerpt(hygiene.visibleContent),
        });
      } else {
        probes.push({
          id: "P4",
          name: "Thinking tag closure & separation hygiene",
          mandatory: false,
          status: "pass",
          durationMs: Math.round(p4End - p4Start),
          detail: "Reasoning block cleanly separated and closed.",
        });
      }
    } else {
      const msg = p4Result.failure.message;
      probes.push({
        id: "P4",
        name: "Thinking tag closure & separation hygiene",
        mandatory: false,
        status: "fail",
        durationMs: Math.round(p4End - p4Start),
        detail: "P4 thinking probe failed.",
        failureCode: /deadline|abort/i.test(msg)
          ? "qualification_timeout_exceeded"
          : "p4_http_error",
        errorExcerpt: redactQualificationExcerpt(msg),
      });
    }

    // ── P5: Synthetic 64x64 Pure-Red PNG Vision Check ──
    const p5Start = yield* Clock.currentTimeMillis;
    if (!visionReady) {
      probes.push({
        id: "P5",
        name: "Multimodal 64x64 red PNG check",
        mandatory: false,
        status: "skipped",
        durationMs: 0,
        detail: "Vision projector (mmproj) not enabled; skipped P5.",
      });
    } else {
      const p5Result = yield* Effect.result(
        postJsonChatCompletionEffect({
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
                    image_url: { url: SYNTHETIC_64X64_RED_PNG_DATA_URL },
                  },
                  {
                    type: "text",
                    text: "What single primary color is this solid square image? Reply in one word.",
                  },
                ],
              },
            ],
            max_tokens: thinkingMode === "always" ? ALWAYS_THINKING_P1_MIN_TOKENS : 128,
            chat_template_kwargs: { enable_thinking: false },
          },
        }),
      );
      const p5End = yield* Clock.currentTimeMillis;
      if (p5Result._tag === "Success") {
        const p5Turn = p5Result.success;
        const hygiene = inspectThinkTagHygiene(p5Turn.content);
        if (!/\bred\b/i.test(hygiene.visibleContent)) {
          probes.push({
            id: "P5",
            name: "Multimodal 64x64 red PNG check",
            mandatory: false,
            status: "fail",
            durationMs: Math.round(p5End - p5Start),
            detail: "Vision response did not identify the 64x64 red square.",
            failureCode: "p5_vision_color_mismatch",
            errorExcerpt: redactQualificationExcerpt(hygiene.visibleContent),
          });
        } else {
          probes.push({
            id: "P5",
            name: "Multimodal 64x64 red PNG check",
            mandatory: false,
            status: "pass",
            durationMs: Math.round(p5End - p5Start),
            detail: "64x64 red PNG identified accurately.",
          });
        }
      } else {
        const msg = p5Result.failure.message;
        probes.push({
          id: "P5",
          name: "Multimodal 64x64 red PNG check",
          mandatory: false,
          status: "fail",
          durationMs: Math.round(p5End - p5Start),
          detail: "P5 vision probe failed.",
          failureCode: /deadline|abort/i.test(msg)
            ? "qualification_timeout_exceeded"
            : "p5_http_error",
          errorExcerpt: redactQualificationExcerpt(msg),
        });
      }
    }

    // ── P6: Host TTFT & Throughput Benchmark Receipt ──
    const p6Start = yield* Clock.currentTimeMillis;
    const p6Result = yield* Effect.result(
      postStreamingBenchmarkProbeEffect({
        v1Url,
        fetchFn: fetchImpl,
        modelId,
        deadlineMs,
      }),
    );
    const p6End = yield* Clock.currentTimeMillis;
    if (p6Result._tag === "Success") {
      const bench = p6Result.success;
      warmTtftMs = bench.warmTtftMs;
      prefillTokPerSec = bench.prefillTokPerSec;
      decodeTokPerSec = bench.decodeTokPerSec;
      if (coldTtftMs <= 0) {
        coldTtftMs = warmTtftMs;
      }
      if (decodeTokPerSec <= 0 || !Number.isFinite(decodeTokPerSec)) {
        probes.push({
          id: "P6",
          name: "Measured TTFT & tok/s receipt",
          mandatory: false,
          status: "fail",
          durationMs: Math.round(p6End - p6Start),
          detail: "P6 benchmark produced zero decode throughput.",
          failureCode: "p6_zero_throughput",
        });
      } else {
        probes.push({
          id: "P6",
          name: "Measured TTFT & tok/s receipt",
          mandatory: false,
          status: "pass",
          durationMs: Math.round(p6End - p6Start),
          detail: `coldTtft=${coldTtftMs}ms, warmTtft=${warmTtftMs}ms, prefill=${prefillTokPerSec} tok/s, decode=${decodeTokPerSec} tok/s.`,
        });
      }
    } else {
      const msg = p6Result.failure.message;
      probes.push({
        id: "P6",
        name: "Measured TTFT & tok/s receipt",
        mandatory: false,
        status: "fail",
        durationMs: Math.round(p6End - p6Start),
        detail: "P6 benchmark probe failed.",
        failureCode: /deadline|abort/i.test(msg)
          ? "qualification_timeout_exceeded"
          : "p6_http_error",
        errorExcerpt: redactQualificationExcerpt(msg),
      });
    }

    return {
      probes,
      coldTtftMs,
      warmTtftMs,
      prefillTokPerSec,
      decodeTokPerSec,
    };
  });
