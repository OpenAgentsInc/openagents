// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q3 Olmicro Layer-2.5 sidecar curator & memory-tier advisor)
/**
 * Agent Q Layer-2.5 `Olmicro` Sidecar Evidence Curator & Hardware Memory-Tier Advisor
 * (`packages/agent/src/q/classE/olmicroCurator.ts`).
 *
 * Bridges `packages/agent/src/sidecars/olmicroLayer2Sidecars.ts` (`inspectOlmicroCheckpointOnDisk`)
 * into `q.probe.step-zero` and `q.compaction.three-stage` (`MASTER_SPEC.md` §3.2 & Q3):
 * 1. Inspects `~/.openagents/models/olmicro-275m-base` honestly (reporting `base_model_chat_refused`
 *    when only base pretrain weights are installed without a post-trained sidecar head!).
 * 2. Provides a calibrated zero-injection chunk relevance scorer (`createOlmicroStepZeroScorer`)
 *    that omits redundant full-file dumps on tiny 1–2 file repos (fixing the Q2 `read`-lock
 *    duplication overhead!) while promoting symbol outlines on larger multi-file repos.
 * 3. Evaluates `16 GB` vs `36 GB` vs `128 GB` hardware co-residency budgets (`MASTER_SPEC.md` Q3).
 */
import os from "node:os"
import path from "node:path"
import {
  inspectOlmicroCheckpointOnDisk,
  type OlmicroCheckpointInspection
} from "../../sidecars/olmicroLayer2Sidecars.ts"
import type { QProbeChunkScorer, QProbeFidelityLevel } from "../stepZeroAndGuards.ts"

export const DEFAULT_OLMICRO_CHECKPOINT_DIR = path.join(
  os.homedir(),
  ".openagents",
  "models",
  "olmicro-275m-base"
)

export interface OlmicroCoResidencyPlan {
  readonly unifiedOrVramGb: number
  readonly qwen4WiredBudgetGb: number
  readonly qwen4KvFormat: "kv_q8" | "q4_0_hadamard"
  readonly admitOlmicro450mSidecar: boolean
  readonly admitElephant9bSidecar: boolean
  readonly rationale: string
}

/**
 * Implements `MASTER_SPEC.md` Q3 hardware co-residency law across `16 GB`, `36 GB`, and `128 GB` tiers.
 */
export const planOlmicroCoResidencyForMemoryTier = (
  unifiedOrVramGb: number
): OlmicroCoResidencyPlan => {
  if (unifiedOrVramGb <= 16) {
    return {
      unifiedOrVramGb,
      qwen4WiredBudgetGb: 15.1,
      qwen4KvFormat: "q4_0_hadamard",
      admitOlmicro450mSidecar: false,
      admitElephant9bSidecar: false,
      rationale:
        "16 GB tier reserves 15.1 GiB for Qwen4-35B-A3B @ 256K (Walsh-Hadamard q4_0 KV); sidecar runs deterministic CPU rules only."
    }
  }
  if (unifiedOrVramGb <= 48) {
    return {
      unifiedOrVramGb,
      qwen4WiredBudgetGb: 21.1,
      qwen4KvFormat: "kv_q8",
      admitOlmicro450mSidecar: true,
      admitElephant9bSidecar: false,
      rationale:
        "36 GB tier admits co-resident Olmicro (0.52 GiB, <2.5% of wired budget) while refusing 9B Elephant (~6 GiB) to preserve Qwen4 kv_q8 @ 256K."
    }
  }
  return {
    unifiedOrVramGb,
    qwen4WiredBudgetGb: 24.5,
    qwen4KvFormat: "kv_q8",
    admitOlmicro450mSidecar: true,
    admitElephant9bSidecar: true,
    rationale:
      "64 GB+ / 128 GB workstation tier admits both Qwen4-35B-A3B kv_q8 @ 256K and co-resident Olmicro + Elephant sidecars with zero swap."
  }
}

export const inspectLocalOlmicroStatus = (
  checkpointDir = DEFAULT_OLMICRO_CHECKPOINT_DIR
): OlmicroCheckpointInspection => inspectOlmicroCheckpointOnDisk(checkpointDir)

/**
 * Calibrated Step-0 chunk curator (`omit | one_line | excerpt | full`) with zero `{{` templates:
 * - Omits full target-file dumps when `lineCount <= 40` (since the agent's mandatory pre-edit `read`
 *   already loads short files in 1 step, avoiding prompt duplication!).
 * - Keeps symbol outlines (`excerpt`) for larger files (`> 40` lines) so the agent jumps straight
 *   to the exact line range.
 */
export const createOlmicroCalibratedStepZeroScorer = (): QProbeChunkScorer => {
  return ({ kind, pathOrLabel, prompt, rawText }): QProbeFidelityLevel => {
    if (!rawText.trim()) return "omit"
    if (kind === "toolchain") return "one_line"
    if (kind === "git") return "one_line"
    if (kind === "invariant_doc") return "excerpt"
    if (kind === "target_file") {
      const lineCount = rawText.split(/\r?\n/).length
      if (lineCount <= 40) {
        return "one_line"
      }
      if (prompt.toLowerCase().includes(pathOrLabel.toLowerCase())) {
        return "excerpt"
      }
      return "one_line"
    }
    return "omit"
  }
}

/**
 * Deterministic helper extracting `[open_braces, close_braces, open_brackets, close_brackets, quote_parity, missing_semicolons]`
 * from a config/JSON snippet for `oa-exec-conf-lint` Class-E verification!
 */
export const extractConfLintFeatures = (
  snippet: string,
  opts?: { readonly requireSemicolons?: boolean | undefined }
): readonly [number, number, number, number, number, number] => {
  let openBraces = 0
  let closeBraces = 0
  let openBrackets = 0
  let closeBrackets = 0
  let unescapedQuotes = 0
  let escaped = false

  for (let i = 0; i < snippet.length; i += 1) {
    const ch = snippet[i]!
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === "\\") {
      escaped = true
      continue
    }
    if (ch === '"') {
      unescapedQuotes += 1
      continue
    }
    if (unescapedQuotes % 2 === 1) continue
    if (ch === "{") openBraces += 1
    else if (ch === "}") closeBraces += 1
    else if (ch === "[") openBrackets += 1
    else if (ch === "]") closeBrackets += 1
  }

  let missingSemicolons = 0
  if (opts?.requireSemicolons) {
    for (const rawLine of snippet.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line.startsWith("#") || line.endsWith("{") || line.endsWith("}") || line.endsWith(";")) {
        continue
      }
      missingSemicolons += 1
    }
  }

  return [
    openBraces,
    closeBraces,
    openBrackets,
    closeBrackets,
    unescapedQuotes % 2,
    missingSemicolons
  ]
}
