// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14360)
import { Clock, Effect } from "effect";
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts";
import type { GgufThinkingMode } from "../ggufInspector.ts";
import {
  redactQualificationExcerpt,
  type QualificationProbeResult,
} from "../modelProfileStore.ts";
import {
  ALWAYS_THINKING_P1_MIN_TOKENS,
  QUALIFICATION_SEED,
  QUALIFICATION_TEMPERATURE,
  buildLongContextNeedlePrompt,
  evaluateLongContextNeedleResponse,
  type LongContextNeedleVerdict,
  type QualifyModelOptions,
} from "./hygieneAndNeedles.ts";
import { postJsonChatCompletionEffect, withDeadlineAbortEffect } from "./httpTransport.ts";

export interface ExtendedProbesRunResult {
  readonly extraProbes: QualificationProbeResult[];
  readonly coldPrefillTokPerSec?: number | undefined;
  readonly warmCachedTtftMs?: number | undefined;
  readonly testedCtxTokens?: number | undefined;
  readonly needleHits50Pct?: number | undefined;
  readonly needleHits85Pct?: number | undefined;
  readonly soakSlots?: number | undefined;
  readonly soakNeedleHits?: number | undefined;
  readonly soakNeedleTotal?: number | undefined;
  readonly peakGpuResidentBytes?: number | undefined;
  readonly peakHostAnonBytes?: number | undefined;
  readonly peakFootprintBytes?: number | undefined;
  readonly admittedCapBytes?: number | undefined;
}

export const runExtendedProbesP7ToP8Effect = (params: {
  readonly opts: QualifyModelOptions;
  readonly v1Url: string;
  readonly rootUrl: string;
  readonly fetchImpl: typeof fetch;
  readonly deadlineMs: number;
  readonly suiteStarted: number;
  readonly modelId: string;
  readonly thinkingMode: GgufThinkingMode;
  readonly probedMaxCtxTokens?: number | undefined;
}): Effect.Effect<ExtendedProbesRunResult> =>
  Effect.gen(function* () {
    const {
      opts,
      v1Url,
      rootUrl,
      fetchImpl,
      deadlineMs,
      suiteStarted,
      modelId,
      thinkingMode,
      probedMaxCtxTokens,
    } = params;

    const extraProbes: QualificationProbeResult[] = [];
    let coldPrefillTokPerSec: number | undefined;
    let warmCachedTtftMs: number | undefined;
    let testedCtxTokens: number | undefined;
    let needleHits50Pct: number | undefined;
    let needleHits85Pct: number | undefined;
    const targetMaxCtx = Math.max(
      1_024,
      Math.floor(opts.maxCtxTokens ?? probedMaxCtxTokens ?? 65_536),
    );

    if (opts.fullContext) {
      const p7Start = yield* Clock.currentTimeMillis;
      const words50 = Math.max(48, Math.round((targetMaxCtx * 0.5) / 1.45));
      const words85 = Math.max(64, Math.round((targetMaxCtx * 0.85) / 1.45));
      const spec50 = buildLongContextNeedlePrompt({
        seed: BigInt(QUALIFICATION_SEED) ^ 0x5037_3530n,
        nonce: `${suiteStarted}50`,
        wordCount: words50,
      });
      const spec85 = buildLongContextNeedlePrompt({
        seed: BigInt(QUALIFICATION_SEED) ^ 0x5037_3835n,
        nonce: `${suiteStarted}85`,
        wordCount: words85,
      });

      const turn50Res = yield* Effect.result(
        postJsonChatCompletionEffect({
          v1Url,
          fetchFn: fetchImpl,
          deadlineMs,
          body: {
            model: modelId,
            messages: [{ role: "user", content: spec50.prompt }],
            max_tokens: thinkingMode === "always" ? ALWAYS_THINKING_P1_MIN_TOKENS : 128,
            cache_prompt: true,
            chat_template_kwargs: { enable_thinking: false },
          },
        }),
      );
      const warmTurnRes =
        turn50Res._tag === "Success"
          ? yield* Effect.result(
              postJsonChatCompletionEffect({
                v1Url,
                fetchFn: fetchImpl,
                deadlineMs,
                body: {
                  model: modelId,
                  messages: [{ role: "user", content: spec50.prompt }],
                  max_tokens: 32,
                  cache_prompt: true,
                  chat_template_kwargs: { enable_thinking: false },
                },
              }),
            )
          : null;
      const turn85Res = yield* Effect.result(
        postJsonChatCompletionEffect({
          v1Url,
          fetchFn: fetchImpl,
          deadlineMs,
          body: {
            model: modelId,
            messages: [{ role: "user", content: spec85.prompt }],
            max_tokens: thinkingMode === "always" ? ALWAYS_THINKING_P1_MIN_TOKENS : 128,
            cache_prompt: false,
            chat_template_kwargs: { enable_thinking: false },
          },
        }),
      );
      const p7End = yield* Clock.currentTimeMillis;

      if (turn50Res._tag === "Success" && turn85Res._tag === "Success") {
        const v50 = evaluateLongContextNeedleResponse({
          rawContent: turn50Res.success.content,
          needles: spec50.needles,
          finishReason: turn50Res.success.finishReason,
        });
        const v85 = evaluateLongContextNeedleResponse({
          rawContent: turn85Res.success.content,
          needles: spec85.needles,
          finishReason: turn85Res.success.finishReason,
        });
        needleHits50Pct = v50.matchedNeedles;
        needleHits85Pct = v85.matchedNeedles;
        testedCtxTokens = targetMaxCtx;
        const promptTok85 =
          turn85Res.success.promptTokens > 0
            ? turn85Res.success.promptTokens
            : Math.round(targetMaxCtx * 0.85);
        coldPrefillTokPerSec = Number(
          (
            turn85Res.success.prefillTps ??
            promptTok85 / Math.max(0.001, turn85Res.success.ttftMs / 1000)
          ).toFixed(2),
        );
        if (warmTurnRes && warmTurnRes._tag === "Success") {
          warmCachedTtftMs = Number(warmTurnRes.success.ttftMs.toFixed(2));
        }

        if (!v50.ok || !v85.ok) {
          const failedV = !v50.ok ? v50 : v85;
          extraProbes.push({
            id: "P7",
            name: "Long-context 3-needle exact retrieval (50%/85%)",
            mandatory: true,
            status: "fail",
            durationMs: Math.round(p7End - p7Start),
            detail: `${failedV.detail} (50%=${v50.matchedNeedles}/3, 85%=${v85.matchedNeedles}/3)`,
            failureCode: failedV.failureCode ?? "p7_needle_mismatch",
          });
        } else {
          extraProbes.push({
            id: "P7",
            name: "Long-context 3-needle exact retrieval (50%/85%)",
            mandatory: true,
            status: "pass",
            durationMs: Math.round(p7End - p7Start),
            detail: `3/3 needles at 50% & 85% of ${targetMaxCtx} ctx (coldPrefill=${coldPrefillTokPerSec} tok/s${warmCachedTtftMs !== undefined ? `, warmCachedTtft=${warmCachedTtftMs}ms` : ""}).`,
          });
        }
      } else {
        const errMsg =
          turn50Res._tag === "Failure"
            ? turn50Res.failure.message
            : turn85Res._tag === "Failure"
              ? turn85Res.failure.message
              : "P7 failed";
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
          errorExcerpt: redactQualificationExcerpt(errMsg),
        });
      }
    }

    // ── Optional SYB-05 (`psionic#1285`) P8: Concurrent N x Full-KV Multi-Slot Soak ──
    let soakSlots: number | undefined;
    let soakNeedleHits: number | undefined;
    let soakNeedleTotal: number | undefined;
    let peakGpuResidentBytes: number | undefined;
    let peakHostAnonBytes: number | undefined;
    let peakFootprintBytes: number | undefined;
    const admittedCapBytes =
      opts.admittedCapBytes && opts.admittedCapBytes > 0
        ? Math.floor(opts.admittedCapBytes)
        : undefined;

    if (opts.soakSlots !== undefined && opts.soakSlots > 1) {
      const nSlots = Math.floor(opts.soakSlots);
      soakSlots = nSlots;
      soakNeedleTotal = nSlots * 3;
      const p8Start = yield* Clock.currentTimeMillis;
      const wordsPerSlot = Math.max(48, Math.round((targetMaxCtx * 0.85) / 1.45));
      const slotSpecs = Array.from({ length: nSlots }, (_, slotIdx) =>
        buildLongContextNeedlePrompt({
          seed: BigInt(QUALIFICATION_SEED) ^ BigInt(0x5038_0000 + slotIdx),
          nonce: `${suiteStarted}s${slotIdx}`,
          wordCount: wordsPerSlot,
        }),
      );

      const nowBeforeP8 = yield* Clock.currentTimeMillis;
      const p8Remaining = Math.max(250, Math.floor(deadlineMs - nowBeforeP8));
      const p8Result = yield* Effect.result(
        withDeadlineAbortEffect(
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
                    chat_template_kwargs: { enable_thinking: false },
                  }),
                  signal,
                });
                if (!res.ok) {
                  throw new Error(`HTTP ${res.status} on concurrent soak slot`);
                }
                const payload = (await res.json()) as Record<string, unknown>;
                const choices = Array.isArray(payload["choices"]) ? payload["choices"] : [];
                const first =
                  choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null
                    ? (choices[0] as Record<string, unknown>)
                    : {};
                const msg =
                  typeof first["message"] === "object" && first["message"] !== null
                    ? (first["message"] as Record<string, unknown>)
                    : {};
                return {
                  content: typeof msg["content"] === "string" ? msg["content"] : "",
                  finishReason:
                    typeof first["finish_reason"] === "string" ? first["finish_reason"] : null,
                  needles: spec.needles,
                };
              }),
            );

            // Sample self-reported residency from /server_info -> /health
            let residencyRec: Record<string, unknown> | null = null;
            for (const suffix of ["/server_info", "/health"] as const) {
              try {
                const rRes = await fetchImpl(`${rootUrl}${suffix}`, {
                  method: "GET",
                  signal,
                });
                if (rRes.ok) {
                  const parsed = (await rRes.json()) as unknown;
                  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
                    residencyRec = parsed as Record<string, unknown>;
                    break;
                  }
                }
              } catch (err) {
                recordNonFatalError("modelQualification.residencySample", err);
              }
            }
            return { responses, residencyRec };
          },
        ),
      );
      const p8End = yield* Clock.currentTimeMillis;

      if (p8Result._tag === "Success") {
        let hits = 0;
        let slotFailure: LongContextNeedleVerdict | null = null;
        for (const r of p8Result.success.responses) {
          const verdict = evaluateLongContextNeedleResponse({
            rawContent: r.content,
            needles: r.needles,
            finishReason: r.finishReason,
          });
          hits += verdict.matchedNeedles;
          if (!verdict.ok && !slotFailure) {
            slotFailure = verdict;
          }
        }
        soakNeedleHits = hits;

        const rRec = p8Result.success.residencyRec;
        if (rRec) {
          if (
            typeof rRec["gpu_resident_bytes"] === "number" &&
            Number.isFinite(rRec["gpu_resident_bytes"]) &&
            rRec["gpu_resident_bytes"] > 0
          ) {
            peakGpuResidentBytes = rRec["gpu_resident_bytes"];
          }
          if (
            typeof rRec["host_anon_bytes"] === "number" &&
            Number.isFinite(rRec["host_anon_bytes"]) &&
            rRec["host_anon_bytes"] > 0
          ) {
            peakHostAnonBytes = rRec["host_anon_bytes"];
          }
          if (
            typeof rRec["peak_footprint_bytes"] === "number" &&
            Number.isFinite(rRec["peak_footprint_bytes"]) &&
            rRec["peak_footprint_bytes"] > 0
          ) {
            peakFootprintBytes = rRec["peak_footprint_bytes"];
          }
        }

        const capExceeded =
          peakFootprintBytes !== undefined &&
          admittedCapBytes !== undefined &&
          peakFootprintBytes > admittedCapBytes;

        if (slotFailure || hits !== nSlots * 3) {
          extraProbes.push({
            id: "P8",
            name: "Concurrent full-KV multi-slot needle soak",
            mandatory: true,
            status: "fail",
            durationMs: Math.round(p8End - p8Start),
            detail: slotFailure?.detail ?? `Matched ${hits}/${nSlots * 3} concurrent soak needles.`,
            failureCode: "p8_soak_needle_mismatch",
          });
        } else if (capExceeded) {
          extraProbes.push({
            id: "P8",
            name: "Concurrent full-KV multi-slot needle soak",
            mandatory: true,
            status: "fail",
            durationMs: Math.round(p8End - p8Start),
            detail: `Peak footprint (${peakFootprintBytes} B) exceeded admitted cap (${admittedCapBytes} B).`,
            failureCode: "p8_footprint_exceeds_admitted_cap",
          });
        } else {
          extraProbes.push({
            id: "P8",
            name: "Concurrent full-KV multi-slot needle soak",
            mandatory: true,
            status: "pass",
            durationMs: Math.round(p8End - p8Start),
            detail: `${hits}/${nSlots * 3} concurrent needles verified across ${nSlots} slots.`,
          });
        }
      } else {
        const errMsg = p8Result.failure.message;
        extraProbes.push({
          id: "P8",
          name: "Concurrent full-KV multi-slot needle soak",
          mandatory: true,
          status: "fail",
          durationMs: Math.round(p8End - p8Start),
          detail: "P8 concurrent soak probe failed.",
          failureCode: /deadline|abort/i.test(errMsg)
            ? "qualification_timeout_exceeded"
            : "p8_http_error",
          errorExcerpt: redactQualificationExcerpt(errMsg),
        });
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
      ...(admittedCapBytes !== undefined ? { admittedCapBytes } : {}),
    };
  });
