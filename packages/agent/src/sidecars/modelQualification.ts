// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14360)
/**
 * Post-load `P1–P6` inference capability qualification runner and content-addressed
 * `~/.openagents/models/profiles.json` receipt store (`#14360`).
 *
 * Supports both direct `psionic-qwen4-serve --qualify-json` / `POST /v1/qualify` delegation
 * and live HTTP `/v1/chat/completions` execution (`seed = 7`, `temperature = 0`, `<= 90s`
 * monotonic budget), verifying:
 * - `P1`: Deterministic readiness & thinking-off control (`>= 1024` floor on always-thinking models)
 * - `P2`: `<tool_call>` XML / structured OpenAI tool-call emission with zero leaked markup
 * - `P3`: Multi-turn `<tool_response>` round-trip completion
 * - `P4`: `<think>` tag closure & reasoning separation hygiene
 * - `P5`: Synthetic `64x64` pure-red PNG multimodal check when `visionReady` is active
 * - `P6`: Measured `coldTtftMs`, `warmTtftMs`, `prefillTokPerSec`, and `decodeTokPerSec`
 */

import { execFile as nodeExecFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Clock, Data, Duration, Effect, Option } from "effect";
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts";
import {
  extractQwen4ToolParamTypes,
  parsePsionicQwen4XmlToolCalls,
} from "../providers/qwen4XmlToolCalls.ts";
import type { GgufThinkingMode } from "./ggufInspector.ts";
import {
  ModelProfileStore,
  SYNTHETIC_64X64_RED_PNG_BASE64,
  SYNTHETIC_64X64_RED_PNG_DATA_URL,
  buildModelProfileKey,
  buildSyntheticRedSquarePngBytes,
  formatQualificationBadgeSummary,
  redactQualificationExcerpt,
  type ModelProfileKeyParts,
  type ModelProfileStoreOptions,
  type ModelProfilesFileSchema,
  type ModelQualificationCapabilities,
  type ModelQualificationReceipt,
  type QualificationPerformanceMetrics,
  type QualificationProbeId,
  type QualificationProbeResult,
  type QualificationProbeStatus,
} from "./modelProfileStore.ts";

const execFileAsync = promisify(nodeExecFile);

export const parseQwen4XmlToolCalls = parsePsionicQwen4XmlToolCalls;

export const QUALIFICATION_SEED = 7 as const;
export const QUALIFICATION_TEMPERATURE = 0 as const;
export const MAX_QUALIFICATION_BUDGET_MS = 90_000 as const;
export const MAX_FULL_CONTEXT_QUALIFICATION_BUDGET_MS = 600_000 as const;
export const ALWAYS_THINKING_P1_MIN_TOKENS = 1_024 as const;

export {
  ModelProfileStore,
  SYNTHETIC_64X64_RED_PNG_BASE64,
  SYNTHETIC_64X64_RED_PNG_DATA_URL,
  buildModelProfileKey,
  buildSyntheticRedSquarePngBytes,
  formatQualificationBadgeSummary,
  redactQualificationExcerpt,
  type ModelProfileKeyParts,
  type ModelProfileStoreOptions,
  type ModelProfilesFileSchema,
  type ModelQualificationCapabilities,
  type ModelQualificationReceipt,
  type QualificationPerformanceMetrics,
  type QualificationProbeId,
  type QualificationProbeResult,
  type QualificationProbeStatus,
};

// ── Markup & Thinking Hygiene Validators ──

const LEAKED_TOOL_MARKUP_RE =
  /<tool_call>|<\/tool_call>|<function\s*=|<\/function>|<parameter\s*=|<\/parameter>|<tool_response>|<\/tool_response>/i;

export function hasLeakedToolMarkup(text: string): boolean {
  return LEAKED_TOOL_MARKUP_RE.test(text);
}

/**
 * Validates `<think>...</think>` balance and extracts visible post-thinking content.
 */
export function inspectThinkTagHygiene(rawContent: string): {
  readonly balanced: boolean;
  readonly sawThinkBlock: boolean;
  readonly visibleContent: string;
} {
  let cursor = 0;
  let sawThinkBlock = false;
  let visible = "";

  while (cursor < rawContent.length) {
    const openIdx = rawContent.indexOf("<think>", cursor);
    const strayCloseIdx = rawContent.indexOf("</think>", cursor);
    if (strayCloseIdx !== -1 && (openIdx === -1 || strayCloseIdx < openIdx)) {
      return { balanced: false, sawThinkBlock, visibleContent: rawContent };
    }
    if (openIdx === -1) {
      visible += rawContent.slice(cursor);
      break;
    }
    visible += rawContent.slice(cursor, openIdx);
    const afterOpen = openIdx + "<think>".length;
    const closeIdx = rawContent.indexOf("</think>", afterOpen);
    if (closeIdx === -1) {
      return { balanced: false, sawThinkBlock: true, visibleContent: visible };
    }
    const nestedOpen = rawContent.indexOf("<think>", afterOpen);
    if (nestedOpen !== -1 && nestedOpen < closeIdx) {
      return { balanced: false, sawThinkBlock: true, visibleContent: visible };
    }
    sawThinkBlock = true;
    cursor = closeIdx + "</think>".length;
  }

  return {
    balanced: true,
    sawThinkBlock,
    visibleContent: visible.trim(),
  };
}

// ── SYB-05 (`psionic#1285`) Deterministic SplitMix64 P7/P8 Long-Context 3-Needle Helpers ──

const QUAL_SPLITMIX64_MASK = 0xffff_ffff_ffff_ffffn;
const QUAL_NEEDLE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const QUAL_FILLER_WORDS: ReadonlyArray<string> = [
  "scheduler",
  "pipeline",
  "bandwidth",
  "latency",
  "register",
  "coalesced",
  "tensor",
  "dispatch",
  "prefetch",
  "barrier",
  "allocator",
  "occupancy",
  "cacheline",
  "subroutine",
  "invariant",
  "monotonic",
  "reduction",
  "quantized",
  "attention",
  "speculative",
  "verifier",
  "drafter",
  "vocabulary",
  "checkpoint",
  "snapshot",
  "partition",
  "throughput",
  "roofline",
  "tile",
  "warp",
  "simdgroup",
  "residency",
];

function splitMix64QualStep(state: bigint): readonly [bigint, bigint] {
  const next = (state + 0x9e37_79b9_7f4a_7c15n) & QUAL_SPLITMIX64_MASK;
  let z = next;
  z = ((z ^ (z >> 30n)) * 0xbf58_476d_1ce4_e5b9n) & QUAL_SPLITMIX64_MASK;
  z = ((z ^ (z >> 27n)) * 0x94d0_49bb_1331_11ebn) & QUAL_SPLITMIX64_MASK;
  z = (z ^ (z >> 31n)) & QUAL_SPLITMIX64_MASK;
  return [next, z];
}

export function generateQualificationNeedles(
  seed: bigint,
): readonly [string, string, string] {
  let st = (seed ^ 0x5359_4230_355f_5037n) & QUAL_SPLITMIX64_MASK;
  const nextCode = (): string => {
    let code = "";
    for (let i = 0; i < 8; i += 1) {
      const [next, val] = splitMix64QualStep(st);
      st = next;
      const idx = Number(val % BigInt(QUAL_NEEDLE_ALPHABET.length));
      code += QUAL_NEEDLE_ALPHABET[idx]!;
    }
    return code;
  };
  return [nextCode(), nextCode(), nextCode()];
}

export interface LongContextNeedlePromptSpec {
  readonly prompt: string;
  readonly headerTag: string;
  readonly needles: readonly [string, string, string];
  readonly needlePositions: readonly [number, number, number];
}

/**
 * Generates a deterministic SplitMix64 unique-filler document (`[doc <seed>-<nonce>]` prefix
 * defeating G1/G2/L3 prefix cache hits) with 3 exact 8-character alphanumeric needles placed
 * at `25%`, `50%`, and `85%` depth (`SYB-05` `P7` / `P8`).
 */
export function buildLongContextNeedlePrompt(params: {
  readonly seed: bigint;
  readonly nonce: string | number | bigint;
  readonly wordCount: number;
  readonly needles?: readonly [string, string, string] | undefined;
}): LongContextNeedlePromptSpec {
  const seedHex = (params.seed & QUAL_SPLITMIX64_MASK).toString(16).padStart(16, "0");
  const nonceClean = String(params.nonce);
  const headerTag = `[doc ${seedHex}-${nonceClean}]`;
  const count = Math.max(40, Math.trunc(params.wordCount));
  const needles = params.needles ?? generateQualificationNeedles(params.seed);

  const pos25 = Math.max(4, Math.floor(count * 0.25));
  const pos50 = Math.max(pos25 + 4, Math.floor(count * 0.5));
  const pos85 = Math.max(pos50 + 4, Math.floor(count * 0.85));

  const numericNonce = BigInt(nonceClean.replace(/[^0-9]/g, "") || "1") & QUAL_SPLITMIX64_MASK;
  let st = (params.seed ^ numericNonce) & QUAL_SPLITMIX64_MASK;
  const vocabLen = BigInt(QUAL_FILLER_WORDS.length);
  const tokens: string[] = [headerTag];

  for (let i = 0; i < count; i += 1) {
    if (i === pos25) tokens.push(`[NEEDLE_25=${needles[0]}]`);
    else if (i === pos50) tokens.push(`[NEEDLE_50=${needles[1]}]`);
    else if (i === pos85) tokens.push(`[NEEDLE_85=${needles[2]}]`);

    const [next, val] = splitMix64QualStep(st);
    st = next;
    const word = QUAL_FILLER_WORDS[Number(val % vocabLen)]!;
    const suffix = Number((val >> 16n) & 0xffn);
    tokens.push(i % 12 === 11 ? `${word}-${suffix}.` : `${word}_${suffix}`);
  }

  tokens.push(
    "Reply with ONLY the three exact 8-character codes for NEEDLE_25, NEEDLE_50, and NEEDLE_85 separated by commas:",
  );

  return {
    prompt: tokens.join(" "),
    headerTag,
    needles,
    needlePositions: [pos25, pos50, pos85],
  };
}

function hasRepeatedEightGramLoop(text: string): boolean {
  const words = text
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);
  if (words.length <= 50) return false;
  const total8 = words.length - 7;
  const unique = new Set<string>();
  for (let i = 0; i < total8; i += 1) {
    unique.add(words.slice(i, i + 8).join("\u0001"));
  }
  return (total8 - unique.size) / total8 > 0.5;
}

export interface LongContextNeedleVerdict {
  readonly ok: boolean;
  readonly matchedNeedles: number;
  readonly balancedThink: boolean;
  readonly loopingOrGarbage: boolean;
  readonly failureCode?: string | undefined;
  readonly detail: string;
}

/**
 * Evaluates a `P7`/`P8` long-context needle response (`q4_qual_check_needles` mirror):
 * - Requires balanced `<think>...</think>` tags
 * - Rejects `!!!` canary garbage or `> 50%` 8-gram shingle loops
 * - Requires `finishReason === "stop"` (when provided)
 * - Requires `3/3` exact case-sensitive standalone 8-char alphanumeric code matches
 *   (preventing partial-needle or case/substring spoofing)
 */
export function evaluateLongContextNeedleResponse(params: {
  readonly rawContent: string;
  readonly needles: readonly [string, string, string];
  readonly finishReason?: string | null | undefined;
}): LongContextNeedleVerdict {
  const hygiene = inspectThinkTagHygiene(params.rawContent);
  if (!hygiene.balanced) {
    return {
      ok: false,
      matchedNeedles: 0,
      balancedThink: false,
      loopingOrGarbage: true,
      failureCode: "p7_unclosed_think_tag",
      detail: "Unclosed or stray <think> tag in long-context needle output.",
    };
  }
  const visible = hygiene.visibleContent;
  if (visible.includes("!!!") || hasRepeatedEightGramLoop(visible)) {
    return {
      ok: false,
      matchedNeedles: 0,
      balancedThink: true,
      loopingOrGarbage: true,
      failureCode: "p7_degenerate_loop_or_garbage",
      detail: "Degenerate '!!!' canary or 8-gram shingle loop detected in long-context output.",
    };
  }
  if (
    params.finishReason !== undefined &&
    params.finishReason !== null &&
    params.finishReason !== "stop"
  ) {
    return {
      ok: false,
      matchedNeedles: 0,
      balancedThink: true,
      loopingOrGarbage: false,
      failureCode: "p7_non_stop_finish_reason",
      detail: `Long-context needle turn terminated with finish_reason=${params.finishReason} instead of 'stop'.`,
    };
  }

  let matched = 0;
  for (const code of params.needles) {
    const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const exactBoundaryRe = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`);
    if (exactBoundaryRe.test(visible)) {
      matched += 1;
    }
  }

  if (matched !== 3) {
    return {
      ok: false,
      matchedNeedles: matched,
      balancedThink: true,
      loopingOrGarbage: false,
      failureCode: "p7_needle_mismatch",
      detail: `Matched ${matched}/3 exact 8-char needles in long-context probe.`,
    };
  }

  return {
    ok: true,
    matchedNeedles: 3,
    balancedThink: true,
    loopingOrGarbage: false,
    detail: "3/3 exact 8-char needles verified with balanced thinking and stop finish_reason.",
  };
}

// ── HTTP & Sidecar Qualification Runner ──

const QUALIFY_TOOL_SPEC = [
  {
    type: "function",
    function: {
      name: "lookup_repo_status",
      description: "Look up repository build status and issue count.",
      parameters: {
        type: "object",
        properties: {
          repo: { type: "string" },
          limit: { type: "integer" },
        },
        required: ["repo", "limit"],
      },
    },
  },
] as const;

const QUALIFY_TOOL_PARAM_TYPES = extractQwen4ToolParamTypes(QUALIFY_TOOL_SPEC);

function normalizeApiV1Url(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

interface ChatCompletionTurnResult {
  readonly content: string;
  readonly reasoningContent: string;
  readonly finishReason: string | null;
  readonly nativeToolCalls: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly argumentsJson: string;
  }>;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly wallMs: number;
  readonly ttftMs: number;
  readonly prefillTps: number | null;
  readonly decodeTps: number | null;
}

const withDeadlineAbortEffect = <A>(
  remainingMs: number,
  timeoutMessage: string,
  run: (signal: AbortSignal) => Promise<A>,
): Effect.Effect<A, ModelQualificationError> =>
  Effect.gen(function* () {
    if (remainingMs <= 0) {
      return yield* new ModelQualificationError(timeoutMessage);
    }
    const controller = new AbortController();
    const timed = yield* Effect.tryPromise({
      try: () => run(controller.signal),
      catch: (err) =>
        err instanceof ModelQualificationError
          ? err
          : new ModelQualificationError(err instanceof Error ? err.message : String(err), err),
    }).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          controller.abort(new Error(timeoutMessage));
        }),
      ),
      Effect.timeoutOption(Duration.millis(Math.max(1, remainingMs))),
    );
    if (Option.isNone(timed)) {
      return yield* new ModelQualificationError(timeoutMessage);
    }
    return timed.value;
  });

function postJsonChatCompletionEffect(params: {
  readonly v1Url: string;
  readonly fetchFn: typeof fetch;
  readonly body: Record<string, unknown>;
  readonly deadlineMs: number;
}): Effect.Effect<ChatCompletionTurnResult, ModelQualificationError> {
  return Effect.gen(function* () {
    const t0 = yield* Clock.currentTimeMillis;
    const remaining = Math.floor(params.deadlineMs - t0);
    return yield* withDeadlineAbortEffect(
      remaining,
      "Qualification deadline exceeded (90s budget).",
      async (signal) => {
        const res = await params.fetchFn(`${params.v1Url}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...params.body,
            temperature: QUALIFICATION_TEMPERATURE,
            seed: QUALIFICATION_SEED,
            stream: false,
          }),
          signal,
        });
        const wallMs = Math.max(0.1, Date.now() - t0);
        if (!res.ok) {
          const errBody = await res.text().catch((err) => {
            recordNonFatalError("modelQualification.chatCompletionErrorBody", err);
            return "";
          });
          throw new Error(`HTTP ${res.status}: ${errBody.slice(0, 200)}`);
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
        const content = typeof msg["content"] === "string" ? msg["content"] : "";
        const reasoningContent =
          typeof msg["reasoning_content"] === "string" ? msg["reasoning_content"] : "";
        const finishReason =
          typeof first["finish_reason"] === "string" ? first["finish_reason"] : null;

        const rawToolCalls = Array.isArray(msg["tool_calls"]) ? msg["tool_calls"] : [];
        const nativeToolCalls: Array<{ id: string; name: string; argumentsJson: string }> = [];
        for (let i = 0; i < rawToolCalls.length; i += 1) {
          const tc = rawToolCalls[i];
          if (typeof tc !== "object" || tc === null) continue;
          const tcRec = tc as Record<string, unknown>;
          const fn =
            typeof tcRec["function"] === "object" && tcRec["function"] !== null
              ? (tcRec["function"] as Record<string, unknown>)
              : {};
          const name = typeof fn["name"] === "string" ? fn["name"] : "";
          if (!name) continue;
          const rawArgs = fn["arguments"];
          const argumentsJson =
            typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs ?? {});
          nativeToolCalls.push({
            id: typeof tcRec["id"] === "string" ? tcRec["id"] : `call_${i + 1}`,
            name,
            argumentsJson,
          });
        }

        const usage =
          typeof payload["usage"] === "object" && payload["usage"] !== null
            ? (payload["usage"] as Record<string, unknown>)
            : {};
        const promptTokens =
          typeof usage["prompt_tokens"] === "number" && Number.isFinite(usage["prompt_tokens"])
            ? usage["prompt_tokens"]
            : 0;
        const completionTokens =
          typeof usage["completion_tokens"] === "number" &&
          Number.isFinite(usage["completion_tokens"])
            ? usage["completion_tokens"]
            : 0;

        const metricsObj =
          typeof payload["psionic_metrics"] === "object" && payload["psionic_metrics"] !== null
            ? (payload["psionic_metrics"] as Record<string, unknown>)
            : {};
        const reportedTtft =
          typeof metricsObj["ttft_ms"] === "number" && Number.isFinite(metricsObj["ttft_ms"])
            ? metricsObj["ttft_ms"]
            : null;
        const prefillTps =
          typeof metricsObj["prefill_tps"] === "number" && Number.isFinite(metricsObj["prefill_tps"])
            ? metricsObj["prefill_tps"]
            : null;
        const decodeTps =
          typeof metricsObj["decode_tps"] === "number" && Number.isFinite(metricsObj["decode_tps"])
            ? metricsObj["decode_tps"]
            : null;

        return {
          content,
          reasoningContent,
          finishReason,
          nativeToolCalls,
          promptTokens,
          completionTokens,
          wallMs,
          ttftMs: reportedTtft ?? wallMs,
          prefillTps,
          decodeTps,
        };
      },
    );
  });
}

function postStreamingBenchmarkProbeEffect(params: {
  readonly v1Url: string;
  readonly fetchFn: typeof fetch;
  readonly modelId: string;
  readonly deadlineMs: number;
}): Effect.Effect<
  {
    readonly warmTtftMs: number;
    readonly prefillTokPerSec: number;
    readonly decodeTokPerSec: number;
  },
  ModelQualificationError
> {
  return Effect.gen(function* () {
    const t0 = yield* Clock.currentTimeMillis;
    const remaining = Math.floor(params.deadlineMs - t0);
    return yield* withDeadlineAbortEffect(
      remaining,
      "Qualification deadline exceeded before P6 benchmark.",
      async (signal) => {
        const res = await params.fetchFn(`${params.v1Url}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: params.modelId,
            messages: [
              {
                role: "system",
                content: "You are a deterministic coding engine benchmark responder.",
              },
              {
                role: "user",
                content: "Count integers from 1 to 16 separated by single spaces.",
              },
            ],
            max_tokens: 64,
            temperature: QUALIFICATION_TEMPERATURE,
            seed: QUALIFICATION_SEED,
            chat_template_kwargs: { enable_thinking: false },
            stream: true,
          }),
          signal,
        });
        if (!res.ok) {
          const errBody = await res.text().catch((err) => {
            recordNonFatalError("modelQualification.benchmarkErrorBody", err);
            return "";
          });
          throw new Error(`HTTP ${res.status}: ${errBody.slice(0, 200)}`);
        }

        const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
        if (!contentType.includes("text/event-stream") || !res.body) {
          const payload = (await res.json()) as Record<string, unknown>;
          const wallMs = Math.max(1, Date.now() - t0);
          const metricsObj =
            typeof payload["psionic_metrics"] === "object" && payload["psionic_metrics"] !== null
              ? (payload["psionic_metrics"] as Record<string, unknown>)
              : {};
          const usage =
            typeof payload["usage"] === "object" && payload["usage"] !== null
              ? (payload["usage"] as Record<string, unknown>)
              : {};
          const promptTok =
            typeof usage["prompt_tokens"] === "number" && usage["prompt_tokens"] > 0
              ? usage["prompt_tokens"]
              : 24;
          const compTok =
            typeof usage["completion_tokens"] === "number" && usage["completion_tokens"] > 0
              ? usage["completion_tokens"]
              : 16;
          const ttftMs =
            typeof metricsObj["ttft_ms"] === "number" && metricsObj["ttft_ms"] > 0
              ? metricsObj["ttft_ms"]
              : Math.max(0.5, wallMs * 0.25);
          const prefillTps =
            typeof metricsObj["prefill_tps"] === "number" && metricsObj["prefill_tps"] > 0
              ? metricsObj["prefill_tps"]
              : promptTok / Math.max(0.001, ttftMs / 1000);
          const decodeTps =
            typeof metricsObj["decode_tps"] === "number" && metricsObj["decode_tps"] > 0
              ? metricsObj["decode_tps"]
              : compTok / Math.max(0.001, (wallMs - ttftMs) / 1000);
          return {
            warmTtftMs: Number(ttftMs.toFixed(2)),
            prefillTokPerSec: Number(prefillTps.toFixed(2)),
            decodeTokPerSec: Number(decodeTps.toFixed(2)),
          };
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buf = "";
        let firstTokenMs: number | null = null;
        let deltaChunks = 0;
        let promptTok = 0;
        let compTok = 0;
        let reportedTtft: number | null = null;
        let reportedPrefillTps: number | null = null;
        let reportedDecodeTps: number | null = null;

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            buf += decoder.decode(value, { stream: true });
            let nlIdx = buf.indexOf("\n");
            while (nlIdx !== -1) {
              const line = buf.slice(0, nlIdx).trim();
              buf = buf.slice(nlIdx + 1);
              nlIdx = buf.indexOf("\n");
              if (!line.startsWith("data:")) continue;
              const dataStr = line.slice(5).trim();
              if (!dataStr || dataStr === "[DONE]") continue;
              let evt: Record<string, unknown>;
              try {
                evt = JSON.parse(dataStr) as Record<string, unknown>;
              } catch (err) {
                recordNonFatalError("modelQualification.parseSseEvent", err);
                continue;
              }
              const choices = Array.isArray(evt["choices"]) ? evt["choices"] : [];
              if (choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null) {
                const delta = (choices[0] as Record<string, unknown>)["delta"];
                if (typeof delta === "object" && delta !== null) {
                  const dRec = delta as Record<string, unknown>;
                  const hasText =
                    (typeof dRec["content"] === "string" && dRec["content"].length > 0) ||
                    (typeof dRec["reasoning_content"] === "string" &&
                      dRec["reasoning_content"].length > 0);
                  if (hasText) {
                    if (firstTokenMs === null) {
                      firstTokenMs = Math.max(0.1, Date.now() - t0);
                    }
                    deltaChunks += 1;
                  }
                }
              }
              if (typeof evt["usage"] === "object" && evt["usage"] !== null) {
                const u = evt["usage"] as Record<string, unknown>;
                if (typeof u["prompt_tokens"] === "number") promptTok = u["prompt_tokens"];
                if (typeof u["completion_tokens"] === "number") compTok = u["completion_tokens"];
              }
              if (typeof evt["psionic_metrics"] === "object" && evt["psionic_metrics"] !== null) {
                const m = evt["psionic_metrics"] as Record<string, unknown>;
                if (typeof m["ttft_ms"] === "number" && m["ttft_ms"] > 0) {
                  reportedTtft = m["ttft_ms"];
                }
                if (typeof m["prefill_tps"] === "number" && m["prefill_tps"] > 0) {
                  reportedPrefillTps = m["prefill_tps"];
                }
                if (typeof m["decode_tps"] === "number" && m["decode_tps"] > 0) {
                  reportedDecodeTps = m["decode_tps"];
                }
              }
            }
          }
        } finally {
          reader.releaseLock();
        }

        const totalWallMs = Math.max(1, Date.now() - t0);
        const warmTtftMs = reportedTtft ?? firstTokenMs ?? Math.max(0.5, totalWallMs * 0.3);
        const effectivePromptTokens = promptTok > 0 ? promptTok : 24;
        const effectiveCompTokens = compTok > 0 ? compTok : Math.max(1, deltaChunks);
        const decodeWindowSec = Math.max(0.001, (totalWallMs - (firstTokenMs ?? warmTtftMs)) / 1000);
        const prefillTokPerSec =
          reportedPrefillTps ?? effectivePromptTokens / Math.max(0.001, warmTtftMs / 1000);
        const decodeTokPerSec = reportedDecodeTps ?? effectiveCompTokens / decodeWindowSec;

        return {
          warmTtftMs: Number(warmTtftMs.toFixed(2)),
          prefillTokPerSec: Number(prefillTokPerSec.toFixed(2)),
          decodeTokPerSec: Number(decodeTokPerSec.toFixed(2)),
        };
      },
    );
  });
}

export interface QualifyModelOptions {
  readonly weightsSha256: string;
  readonly loraSha256?: string | null | undefined;
  readonly engineBuild?: string | undefined;
  readonly gpuId?: string | undefined;
  readonly modelId?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly sidecarBin?: string | null | undefined;
  readonly weightsPath?: string | undefined;
  readonly loraPath?: string | null | undefined;
  readonly mmprojPath?: string | null | undefined;
  readonly chatTemplatePath?: string | null | undefined;
  readonly thinkingMode?: GgufThinkingMode | undefined;
  readonly visionReady?: boolean | undefined;
  readonly preferSidecarQualifyEndpoint?: boolean | undefined;
  /** Opt-in SYB-05 (`psionic#1285`) P7 long-context 3-needle gate at 50% & 85% of `maxCtxTokens`. */
  readonly fullContext?: boolean | undefined;
  readonly maxCtxTokens?: number | undefined;
  /** Opt-in SYB-05 (`psionic#1285`) P8 concurrent N x full-KV soak (`soakSlots > 1`). */
  readonly soakSlots?: number | undefined;
  /** Admitted device/UMA footprint cap in bytes enforced during P8 concurrent soak. */
  readonly admittedCapBytes?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  readonly execFileFn?:
    | ((
        file: string,
        args: readonly string[],
        options: { timeout: number; windowsHide: boolean },
      ) => Promise<{ stdout: string; stderr: string }>)
    | undefined;
}

/**
 * Normalizes a JSON receipt returned by `psionic-qwen4-serve --qualify-json` or `POST /v1/qualify`.
 */
export function parseSidecarQualifyReceiptJson(
  rawJson: string | Record<string, unknown>,
  keyParts: ModelProfileKeyParts & { readonly modelId?: string | undefined },
): ModelQualificationReceipt {
  const obj: Record<string, unknown> =
    typeof rawJson === "string"
      ? (JSON.parse(rawJson.trim()) as Record<string, unknown>)
      : rawJson;

  const engineBuild =
    typeof obj["engine_build"] === "string" && obj["engine_build"].length > 0
      ? obj["engine_build"]
      : keyParts.engineBuild;
  const gpuId =
    typeof obj["gpu_id"] === "string" && obj["gpu_id"].length > 0
      ? obj["gpu_id"]
      : keyParts.gpuId;
  const profileKey = buildModelProfileKey({
    weightsSha256: keyParts.weightsSha256,
    loraSha256: keyParts.loraSha256,
    engineBuild,
    gpuId,
  });

  const probesMap =
    typeof obj["probes"] === "object" && obj["probes"] !== null && !Array.isArray(obj["probes"])
      ? (obj["probes"] as Record<string, unknown>)
      : null;
  const rawProbes: unknown[] = Array.isArray(obj["probes"])
    ? obj["probes"]
    : probesMap
      ? ([
          ["P1", "P1_ready_plain", "Readiness & thinking-off control"],
          ["P2", "P2_tool_call_emit", "Tool-call invocation"],
          ["P3", "P3_tool_roundtrip", "Multi-turn tool-result round-trip"],
          ["P4", "P4_thinking_hygiene", "Thinking tag closure & separation hygiene"],
          ["P5", "P5_vision_mmproj", "Multimodal 64x64 red PNG check"],
          ["P6", "P6_throughput_receipt", "Measured TTFT & tok/s receipt"],
          ["P7", "P7_long_context_needle", "Long-context 3-needle exact retrieval (50%/85%)"],
          ["P8", "P8_concurrent_full_kv_soak", "Concurrent full-KV multi-slot needle soak"],
        ] as const)
          .map(([id, mapKey, defaultName]) => {
            const altKey =
              id === "P7"
                ? "long_context_needle"
                : id === "P8"
                  ? "concurrent_full_kv_soak"
                  : null;
            const entry =
              probesMap[mapKey] ??
              probesMap[id] ??
              (altKey ? probesMap[altKey] : undefined);
            if (typeof entry !== "object" || entry === null) return null;
            const e = entry as Record<string, unknown>;
            const reason = typeof e["reason"] === "string" ? e["reason"] : "";
            return {
              ...e,
              id,
              name: typeof e["name"] === "string" ? e["name"] : defaultName,
              duration_ms: e["duration_ms"] ?? e["elapsed_ms"] ?? 0,
              detail:
                typeof e["detail"] === "string"
                  ? e["detail"]
                  : reason && reason !== "ok"
                    ? reason
                    : typeof e["status"] === "string"
                      ? e["status"]
                      : "pass",
              ...(e["status"] === "fail" && reason && reason !== "ok" && !e["failure_code"]
                ? { failure_code: reason }
                : {}),
            };
          })
          .filter((item) => item !== null)
      : [];

  const optPositiveNum = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
  const optNonNegNum = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;

  const p7MapEntry =
    probesMap &&
    typeof (probesMap["P7_long_context_needle"] ?? probesMap["long_context_needle"] ?? probesMap["P7"]) === "object" &&
    (probesMap["P7_long_context_needle"] ?? probesMap["long_context_needle"] ?? probesMap["P7"]) !== null
      ? ((probesMap["P7_long_context_needle"] ??
          probesMap["long_context_needle"] ??
          probesMap["P7"]) as Record<string, unknown>)
      : null;
  const p8MapEntry =
    probesMap &&
    typeof (probesMap["P8_concurrent_full_kv_soak"] ?? probesMap["concurrent_full_kv_soak"] ?? probesMap["P8"]) === "object" &&
    (probesMap["P8_concurrent_full_kv_soak"] ?? probesMap["concurrent_full_kv_soak"] ?? probesMap["P8"]) !== null
      ? ((probesMap["P8_concurrent_full_kv_soak"] ??
          probesMap["concurrent_full_kv_soak"] ??
          probesMap["P8"]) as Record<string, unknown>)
      : null;
  let p7ArrayEntry: Record<string, unknown> | null = null;
  let p8ArrayEntry: Record<string, unknown> | null = null;

  const probes: QualificationProbeResult[] = [];
  for (const item of rawProbes) {
    if (typeof item !== "object" || item === null) continue;
    const p = item as Record<string, unknown>;
    const rawId = p["id"];
    const id: QualificationProbeId | null =
      rawId === "P1" ||
      rawId === "P2" ||
      rawId === "P3" ||
      rawId === "P4" ||
      rawId === "P5" ||
      rawId === "P6" ||
      rawId === "P7" ||
      rawId === "P8"
        ? rawId
        : rawId === "long_context_needle"
          ? "P7"
          : rawId === "concurrent_full_kv_soak"
            ? "P8"
            : null;
    if (id === null) {
      continue;
    }
    if (id === "P7") p7ArrayEntry = p;
    if (id === "P8") p8ArrayEntry = p;

    const rawStatus = p["status"];
    let status: QualificationProbeStatus =
      rawStatus === "pass" || rawStatus === "skipped" ? rawStatus : "fail";
    let failureCode = typeof p["failure_code"] === "string" ? p["failure_code"] : undefined;
    let detailStr = typeof p["detail"] === "string" ? p["detail"] : status;

    // Enforce SYB-05 P7 needle invariants even on raw receipts claiming "pass"
    if (id === "P7" && status === "pass") {
      const hits50 = optNonNegNum(p["needle_hits_50pct"] ?? p["needleHits50Pct"]);
      const hits85 = optNonNegNum(p["needle_hits_85pct"] ?? p["needleHits85Pct"]);
      const totalHits = optNonNegNum(p["needle_hits"] ?? p["needleHits"]);
      if (
        (hits50 !== undefined && hits50 < 3) ||
        (hits85 !== undefined && hits85 < 3) ||
        (totalHits !== undefined && hits50 === undefined && hits85 === undefined && totalHits < 3)
      ) {
        status = "fail";
        failureCode = failureCode ?? "p7_needle_mismatch";
        detailStr = `P7 long-context needle hits below 3/3 threshold (50%=${hits50 ?? "n/a"}, 85%=${hits85 ?? "n/a"}, total=${totalHits ?? "n/a"}).`;
      }
    }

    // Enforce SYB-05 P8 concurrent soak needle + footprint cap invariants
    if (id === "P8" && status === "pass") {
      const slots = optPositiveNum(p["soak_slots"] ?? p["soakSlots"]);
      const soakHits = optNonNegNum(
        p["soak_needle_hits"] ?? p["needle_hits"] ?? p["soakNeedleHits"],
      );
      const peakFootprint = optPositiveNum(
        p["peak_footprint_bytes"] ?? p["peakFootprintBytes"],
      );
      const admittedCap = optPositiveNum(
        p["admitted_cap_bytes"] ?? p["admittedCapBytes"],
      );
      if (slots !== undefined && soakHits !== undefined && soakHits < slots * 3) {
        status = "fail";
        failureCode = failureCode ?? "p8_soak_needle_mismatch";
        detailStr = `P8 concurrent soak matched ${soakHits}/${slots * 3} needles across ${slots} slots.`;
      } else if (
        peakFootprint !== undefined &&
        admittedCap !== undefined &&
        peakFootprint > admittedCap
      ) {
        status = "fail";
        failureCode = failureCode ?? "p8_footprint_exceeds_admitted_cap";
        detailStr = `P8 peak_footprint_bytes (${peakFootprint}) exceeded admitted_cap_bytes (${admittedCap}).`;
      }
    }

    const errRaw =
      typeof p["error_excerpt"] === "string"
        ? p["error_excerpt"]
        : typeof p["error"] === "string"
          ? p["error"]
          : undefined;
    probes.push({
      id,
      name: typeof p["name"] === "string" ? p["name"] : id,
      mandatory:
        typeof p["mandatory"] === "boolean"
          ? p["mandatory"]
          : id === "P1" || id === "P2" || id === "P3",
      status,
      durationMs:
        typeof p["duration_ms"] === "number" && Number.isFinite(p["duration_ms"])
          ? p["duration_ms"]
          : 0,
      detail: redactQualificationExcerpt(detailStr),
      ...(failureCode ? { failureCode } : {}),
      ...(errRaw ? { errorExcerpt: redactQualificationExcerpt(errRaw) } : {}),
    });
  }

  const p6Entry =
    probesMap && typeof probesMap["P6_throughput_receipt"] === "object" && probesMap["P6_throughput_receipt"] !== null
      ? (probesMap["P6_throughput_receipt"] as Record<string, unknown>)
      : null;
  const p7Src = p7MapEntry ?? p7ArrayEntry;
  const p8Src = p8MapEntry ?? p8ArrayEntry;
  const mObj =
    typeof obj["metrics"] === "object" && obj["metrics"] !== null
      ? (obj["metrics"] as Record<string, unknown>)
      : p6Entry ?? obj;
  const num = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;

  const coldPrefillTokPerSec = optPositiveNum(
    p7Src?.["cold_prefill_tok_s"] ??
      p7Src?.["coldPrefillTokPerSec"] ??
      mObj["cold_prefill_tok_s"] ??
      mObj["coldPrefillTokPerSec"],
  );
  const warmCachedTtftMs = optPositiveNum(
    p7Src?.["warm_cached_ttft_ms"] ??
      p7Src?.["warmCachedTtftMs"] ??
      mObj["warm_cached_ttft_ms"] ??
      mObj["warmCachedTtftMs"],
  );
  const testedCtxTokens = optPositiveNum(
    p7Src?.["tested_ctx_tokens"] ??
      p7Src?.["testedCtxTokens"] ??
      mObj["tested_ctx_tokens"] ??
      mObj["testedCtxTokens"],
  );
  const needleHits50Pct = optNonNegNum(
    p7Src?.["needle_hits_50pct"] ??
      p7Src?.["needleHits50Pct"] ??
      mObj["needle_hits_50pct"] ??
      mObj["needleHits50Pct"],
  );
  const needleHits85Pct = optNonNegNum(
    p7Src?.["needle_hits_85pct"] ??
      p7Src?.["needleHits85Pct"] ??
      mObj["needle_hits_85pct"] ??
      mObj["needleHits85Pct"],
  );
  const soakSlots = optPositiveNum(
    p8Src?.["soak_slots"] ??
      p8Src?.["soakSlots"] ??
      mObj["soak_slots"] ??
      mObj["soakSlots"],
  );
  const soakNeedleHits = optNonNegNum(
    p8Src?.["soak_needle_hits"] ??
      p8Src?.["needle_hits"] ??
      p8Src?.["soakNeedleHits"] ??
      mObj["soak_needle_hits"] ??
      mObj["soakNeedleHits"],
  );
  const soakNeedleTotal = optPositiveNum(
    p8Src?.["soak_needle_total"] ??
      p8Src?.["needle_total"] ??
      p8Src?.["soakNeedleTotal"] ??
      mObj["soak_needle_total"] ??
      mObj["soakNeedleTotal"] ??
      (soakSlots !== undefined ? soakSlots * 3 : undefined),
  );
  const peakGpuResidentBytes = optPositiveNum(
    p8Src?.["peak_gpu_resident_bytes"] ??
      p8Src?.["gpu_resident_bytes"] ??
      p8Src?.["peakGpuResidentBytes"] ??
      mObj["peak_gpu_resident_bytes"] ??
      mObj["peakGpuResidentBytes"] ??
      obj["peak_gpu_resident_bytes"],
  );
  const peakHostAnonBytes = optPositiveNum(
    p8Src?.["peak_host_anon_bytes"] ??
      p8Src?.["host_anon_bytes"] ??
      p8Src?.["peakHostAnonBytes"] ??
      mObj["peak_host_anon_bytes"] ??
      mObj["peakHostAnonBytes"] ??
      obj["peak_host_anon_bytes"],
  );
  const peakFootprintBytes = optPositiveNum(
    p8Src?.["peak_footprint_bytes"] ??
      p8Src?.["peakFootprintBytes"] ??
      mObj["peak_footprint_bytes"] ??
      mObj["peakFootprintBytes"] ??
      obj["peak_footprint_bytes"],
  );
  const admittedCapBytes = optPositiveNum(
    p8Src?.["admitted_cap_bytes"] ??
      p8Src?.["admittedCapBytes"] ??
      mObj["admitted_cap_bytes"] ??
      mObj["admittedCapBytes"] ??
      obj["admitted_cap_bytes"],
  );

  const metrics: QualificationPerformanceMetrics = {
    coldTtftMs: num(mObj["cold_ttft_ms"] ?? mObj["coldTtftMs"]),
    warmTtftMs: num(mObj["warm_ttft_ms"] ?? mObj["warmTtftMs"]),
    prefillTokPerSec: num(
      mObj["prefill_tok_per_sec"] ?? mObj["prefillTokPerSec"] ?? mObj["prefill_tok_s"],
    ),
    decodeTokPerSec: num(
      mObj["decode_tok_per_sec"] ?? mObj["decodeTokPerSec"] ?? mObj["decode_tok_s"],
    ),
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

  const probePass = (id: QualificationProbeId): boolean =>
    probes.find((p) => p.id === id)?.status === "pass";
  const hasProbe = (id: QualificationProbeId): boolean =>
    probes.some((p) => p.id === id);
  const mandatoryPassed =
    probes.length > 0
      ? probes.filter((p) => p.mandatory).every((p) => p.status === "pass")
      : Boolean(obj["passed"] ?? obj["ok"]);
  const passed =
    probes.length > 0
      ? probes.every((p) => p.status === "pass" || p.status === "skipped")
      : Boolean(obj["passed"] ?? obj["ok"]);

  const capabilities: ModelQualificationCapabilities = {
    chatReady: probes.length > 0 ? probePass("P1") : passed,
    toolsVerified: probes.length > 0 ? probePass("P2") && probePass("P3") : passed,
    thinkingVerified: probes.length > 0 ? probePass("P4") : passed,
    visionVerified: probes.length > 0 ? probePass("P5") : Boolean(obj["vision_verified"]),
    ...(hasProbe("P7") ? { longContextVerified: probePass("P7") } : {}),
    ...(hasProbe("P8") ? { concurrentSoakVerified: probePass("P8") } : {}),
  };

  const firstFail = probes.find((p) => p.status === "fail");
  const failureCode =
    firstFail?.failureCode ??
    (typeof obj["failure_code"] === "string" ? obj["failure_code"] : passed ? null : "qualify_failed");

  return {
    profileKey,
    weightsSha256: keyParts.weightsSha256.trim().toLowerCase(),
    loraSha256:
      keyParts.loraSha256 && keyParts.loraSha256.trim().length > 0
        ? keyParts.loraSha256.trim().toLowerCase()
        : null,
    engineBuild,
    gpuId,
    modelId: keyParts.modelId ?? (typeof obj["model_id"] === "string" ? obj["model_id"] : "qwen4-35b-a3b"),
    qualifiedAt: Date.now(),
    durationMs: num(obj["duration_ms"] ?? obj["durationMs"] ?? obj["elapsed_ms"]),
    passed,
    mandatoryPassed,
    capabilities,
    metrics,
    probes,
    failureCode,
    badgeSummary: formatQualificationBadgeSummary({
      capabilities,
      decodeTokPerSec: metrics.decodeTokPerSec,
    }),
  };
}

export class ModelQualificationError extends Data.TaggedError("ModelQualificationError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {
  constructor(message: string, cause?: unknown) {
    super({ message, ...(cause !== undefined ? { cause } : {}) });
  }
}

/**
 * Runs the bounded `P1–P6` capability qualification battery (`<= 90s` monotonic deadline)
 * as a fiber-native Effect program using `Clock`, `Effect.timeoutOption`, and cooperative
 * `AbortController` cancellation on fiber interruption.
 */
export const qualifyLocalModelEffect = (
  opts: QualifyModelOptions,
): Effect.Effect<ModelQualificationReceipt, ModelQualificationError> =>
  Effect.gen(function* () {
    const wantsExtendedGate = Boolean(opts.fullContext || (opts.soakSlots ?? 0) > 1);
    const maxBudgetCeiling = wantsExtendedGate
      ? MAX_FULL_CONTEXT_QUALIFICATION_BUDGET_MS
      : MAX_QUALIFICATION_BUDGET_MS;
    const defaultBudget = wantsExtendedGate
      ? MAX_FULL_CONTEXT_QUALIFICATION_BUDGET_MS
      : MAX_QUALIFICATION_BUDGET_MS;
    const budgetMs = Math.min(
      maxBudgetCeiling,
      Math.max(500, Math.floor(opts.timeoutMs ?? defaultBudget)),
    );
    const suiteStarted = yield* Clock.currentTimeMillis;
    const deadlineMs = suiteStarted + budgetMs;

    let engineBuild = opts.engineBuild?.trim() || "psionic-local";
    const gpuId = opts.gpuId?.trim() || "gpu0";
    const modelId = opts.modelId?.trim() || "qwen4-35b-a3b";

    // Path A: CLI `--qualify-json <tmpFile>` when `sidecarBin` is provided without `baseUrl`.
    if (opts.sidecarBin && !opts.baseUrl) {
      const sidecarBin = opts.sidecarBin;
      const tmpOut = path.join(
        os.tmpdir(),
        `oa-qualify-${process.pid}-${crypto.randomBytes(6).toString("hex")}.json`,
      );
      const args: string[] = ["--qualify-json", tmpOut];
      if (opts.fullContext) args.push("--qualify-full-ctx");
      if (opts.soakSlots && opts.soakSlots > 1) {
        args.push("--qualify-soak-slots", String(Math.floor(opts.soakSlots)));
      }
      if (opts.weightsPath) args.push("--model", opts.weightsPath);
      if (opts.loraPath) args.push("--lora", opts.loraPath);
      if (opts.mmprojPath) args.push("--mmproj", opts.mmprojPath);
      if (opts.chatTemplatePath) args.push("--chat-template-file", opts.chatTemplatePath);

      const runExec =
        opts.execFileFn ??
        (async (file, execArgs, execOpts) => {
          const res = await execFileAsync(file, [...execArgs], {
            timeout: execOpts.timeout,
            windowsHide: execOpts.windowsHide,
            encoding: "utf8",
          });
          return { stdout: res.stdout, stderr: res.stderr };
        });

      return yield* Effect.tryPromise({
        try: async () => {
          const { stdout } = await runExec(sidecarBin, args, {
            timeout: budgetMs,
            windowsHide: true,
          });
          const jsonText = fs.existsSync(tmpOut) ? await fsp.readFile(tmpOut, "utf8") : stdout;
          return parseSidecarQualifyReceiptJson(jsonText, {
            weightsSha256: opts.weightsSha256,
            loraSha256: opts.loraSha256,
            engineBuild,
            gpuId,
            modelId,
          });
        },
        catch: (err) =>
          err instanceof ModelQualificationError
            ? err
            : new ModelQualificationError(err instanceof Error ? err.message : String(err), err),
      }).pipe(
        Effect.ensuring(
          Effect.tryPromise({
            try: () => fsp.rm(tmpOut, { force: true }),
            catch: (err) =>
              new ModelQualificationError(err instanceof Error ? err.message : String(err), err),
          }).pipe(
            Effect.catch((err) =>
              Effect.sync(() => recordNonFatalError("modelQualification.rmTmpOut", err)),
            ),
          ),
        ),
      );
    }

    if (!opts.baseUrl) {
      return yield* new ModelQualificationError(
        "qualifyLocalModel requires either baseUrl or sidecarBin.",
      );
    }

    const fetchImpl = opts.fetchFn ?? fetch;
    const v1Url = normalizeApiV1Url(opts.baseUrl);
    const rootUrl = v1Url.slice(0, -3);

    // Optional `POST /v1/qualify` delegation when supported by sidecar.
    if (opts.preferSidecarQualifyEndpoint) {
      const now = yield* Clock.currentTimeMillis;
      const remaining = Math.max(250, Math.floor(deadlineMs - now));
      const sidecarReceipt = yield* withDeadlineAbortEffect(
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
                : {}),
            }),
            signal,
          });
          if (!res.ok) return null;
          const payload = (await res.json()) as Record<string, unknown>;
          return parseSidecarQualifyReceiptJson(payload, {
            weightsSha256: opts.weightsSha256,
            loraSha256: opts.loraSha256,
            engineBuild,
            gpuId,
            modelId,
          });
        },
      ).pipe(
        Effect.catch((err) => {
          recordNonFatalError("modelQualification.sidecarQualifyFallback", err);
          return Effect.succeed(null);
        }),
      );
      if (sidecarReceipt !== null) {
        return sidecarReceipt;
      }
    }

    // Optional `GET /props` introspection for `engine_build`, `vision_ready`, and `thinking_control`.
    let thinkingMode: GgufThinkingMode = opts.thinkingMode ?? "enable_thinking";
    let visionReady = opts.visionReady ?? false;
    let probedMaxCtxTokens: number | undefined;
    {
      const now = yield* Clock.currentTimeMillis;
      const propsTimeout = Math.min(2_000, Math.max(200, Math.floor(deadlineMs - now)));
      const props = yield* withDeadlineAbortEffect(
        propsTimeout,
        "Qualification /props introspection deadline exceeded.",
        async (signal) => {
          const propsRes = await fetchImpl(`${rootUrl}/props`, {
            method: "GET",
            signal,
          });
          if (!propsRes.ok) return null;
          return (await propsRes.json()) as Record<string, unknown>;
        },
      ).pipe(
        Effect.catch((err) => {
          recordNonFatalError("modelQualification.propsFallback", err);
          return Effect.succeed(null);
        }),
      );
      if (props) {
        if (!opts.engineBuild && typeof props["engine_build"] === "string" && props["engine_build"]) {
          engineBuild = props["engine_build"];
        }
        if (opts.visionReady === undefined && typeof props["vision_ready"] === "boolean") {
          visionReady = props["vision_ready"];
        }
        if (opts.thinkingMode === undefined && typeof props["thinking_control"] === "string") {
          const tc = props["thinking_control"];
          if (tc === "enable_thinking" || tc === "always" || tc === "tags" || tc === "none") {
            thinkingMode = tc;
          }
        }
        const rawMaxCtx = props["max_ctx"] ?? props["context_tokens"] ?? props["n_ctx"];
        if (typeof rawMaxCtx === "number" && Number.isFinite(rawMaxCtx) && rawMaxCtx >= 1_024) {
          probedMaxCtxTokens = Math.floor(rawMaxCtx);
        }
      }
    }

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

    // ── Optional SYB-05 (`psionic#1285`) P7: Long-Context 3-Needle Exact Retrieval (50% & 85% max_ctx) ──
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
          probes.push({
            id: "P7",
            name: "Long-context 3-needle exact retrieval (50%/85%)",
            mandatory: true,
            status: "fail",
            durationMs: Math.round(p7End - p7Start),
            detail: `${failedV.detail} (50%=${v50.matchedNeedles}/3, 85%=${v85.matchedNeedles}/3)`,
            failureCode: failedV.failureCode ?? "p7_needle_mismatch",
          });
        } else {
          probes.push({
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
        probes.push({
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
              } catch {
                // optional residency probe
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
          probes.push({
            id: "P8",
            name: "Concurrent full-KV multi-slot needle soak",
            mandatory: true,
            status: "fail",
            durationMs: Math.round(p8End - p8Start),
            detail: slotFailure?.detail ?? `Matched ${hits}/${nSlots * 3} concurrent soak needles.`,
            failureCode: "p8_soak_needle_mismatch",
          });
        } else if (capExceeded) {
          probes.push({
            id: "P8",
            name: "Concurrent full-KV multi-slot needle soak",
            mandatory: true,
            status: "fail",
            durationMs: Math.round(p8End - p8Start),
            detail: `Peak footprint (${peakFootprintBytes} B) exceeded admitted cap (${admittedCapBytes} B).`,
            failureCode: "p8_footprint_exceeds_admitted_cap",
          });
        } else {
          probes.push({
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
        probes.push({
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

    const profileKey = buildModelProfileKey({
      weightsSha256: opts.weightsSha256,
      loraSha256: opts.loraSha256,
      engineBuild,
      gpuId,
    });

    const probeStatus = (id: QualificationProbeId): QualificationProbeStatus =>
      probes.find((p) => p.id === id)?.status ?? "fail";
    const hasProbeId = (id: QualificationProbeId): boolean =>
      probes.some((p) => p.id === id);

    const mandatoryPassed = probes
      .filter((p) => p.mandatory)
      .every((p) => p.status === "pass");
    const passed = probes.every((p) => p.status === "pass" || p.status === "skipped");

    const capabilities: ModelQualificationCapabilities = {
      chatReady: probeStatus("P1") === "pass",
      toolsVerified: probeStatus("P2") === "pass" && probeStatus("P3") === "pass",
      thinkingVerified: probeStatus("P4") === "pass",
      visionVerified: probeStatus("P5") === "pass",
      ...(hasProbeId("P7") ? { longContextVerified: probeStatus("P7") === "pass" } : {}),
      ...(hasProbeId("P8") ? { concurrentSoakVerified: probeStatus("P8") === "pass" } : {}),
    };

    const firstFail = probes.find((p) => p.status === "fail");
    const metrics: QualificationPerformanceMetrics = {
      coldTtftMs,
      warmTtftMs,
      prefillTokPerSec,
      decodeTokPerSec,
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
    const suiteEnded = yield* Clock.currentTimeMillis;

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
        decodeTokPerSec,
      }),
    };
  });

/**
 * Runs the bounded `P1–P6` capability qualification battery (`<= 90s` monotonic deadline).
 */
export async function qualifyLocalModel(
  opts: QualifyModelOptions,
): Promise<ModelQualificationReceipt> {
  return Effect.runPromise(qualifyLocalModelEffect(opts));
}
