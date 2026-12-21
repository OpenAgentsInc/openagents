// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14360)
import { Data } from "effect";
import { parsePsionicQwen4XmlToolCalls } from "../../providers/qwen4XmlToolCalls.ts";
import type { GgufThinkingMode } from "../ggufInspector.ts";

export const parseQwen4XmlToolCalls = parsePsionicQwen4XmlToolCalls;

export const QUALIFICATION_SEED = 7 as const;
export const QUALIFICATION_TEMPERATURE = 0 as const;
export const MAX_QUALIFICATION_BUDGET_MS = 90_000 as const;
export const MAX_FULL_CONTEXT_QUALIFICATION_BUDGET_MS = 600_000 as const;
export const ALWAYS_THINKING_P1_MIN_TOKENS = 1_024 as const;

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

export class ModelQualificationError extends Data.TaggedError("ModelQualificationError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {
  constructor(message: string, cause?: unknown) {
    super({ message, ...(cause !== undefined ? { cause } : {}) });
  }
}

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
