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
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  inspectOlmicroCheckpointOnDisk,
  type OlmicroCheckpointInspection
} from "../../sidecars/olmicroLayer2Sidecars.ts"
import {
  runStepZeroProbeBattery,
  type QProbeChunkScorer,
  type QProbeFidelityLevel,
  type QStepZeroBriefingResult
} from "../stepZeroAndGuards.ts"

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
      const baseName = path.posix.basename(pathOrLabel).toLowerCase()
      const explicitlyNamed =
        prompt.toLowerCase().includes(pathOrLabel.toLowerCase()) ||
        (baseName.length > 0 && prompt.toLowerCase().includes(baseName))
      const isShortExactFile = rawText.includes("exact content):")
      if (explicitlyNamed && isShortExactFile) {
        return "full"
      }
      if (rawText.split(/\r?\n/).length <= 40) {
        return "one_line"
      }
      if (explicitlyNamed) {
        return "excerpt"
      }
      return "one_line"
    }
    return "omit"
  }
}

let cachedOlmicroVocabTokens: ReadonlySet<string> | null = null
let cachedOlmicroVocabDir = ""

const loadOlmicroSubwordVocabCache = (checkpointDir: string): ReadonlySet<string> | null => {
  if (cachedOlmicroVocabTokens !== null && cachedOlmicroVocabDir === checkpointDir) {
    return cachedOlmicroVocabTokens
  }
  const tokPath = path.join(checkpointDir, "tokenizer.json")
  let fd: number | null = null
  try {
    if (!fs.existsSync(tokPath)) return null
    // Read bounded 192 KiB prefix/vocab window (< 2 ms cold vs 51 ms full 7.1 MB JSON.parse)
    fd = fs.openSync(tokPath, "r")
    const st = fs.fstatSync(fd)
    const readLen = Math.min(st.size, 196_608)
    const buf = Buffer.allocUnsafe(readLen)
    // Vocab section in HF tokenizers starts after special tokens; read from middle if large
    const readOffset = st.size > 524_288 ? 65_536 : 0
    const bytesRead = fs.readSync(fd, buf, 0, Math.min(readLen, st.size - readOffset), readOffset)
    const sliceStr = buf.subarray(0, bytesRead).toString("utf8")
    const set = new Set<string>()
    const tokenRe = /"([Ġ▁]?[A-Za-z_][A-Za-z0-9_]{2,24})"\s*:\s*\d+/g
    let m: RegExpExecArray | null
    while ((m = tokenRe.exec(sliceStr)) !== null) {
      set.add(m[1]!.replace(/^[Ġ▁]/, "").toLowerCase())
      if (set.size >= 8_192) break
    }
    if (set.size === 0) {
      // Tiny test tokenizer fallback
      const parsed = JSON.parse(fs.readFileSync(tokPath, "utf8")) as {
        readonly model?: { readonly vocab?: Readonly<Record<string, number>> }
      }
      for (const token of Object.keys(parsed.model?.vocab ?? {})) {
        const clean = token.replace(/^[Ġ▁]/, "").toLowerCase()
        if (clean.length >= 2) set.add(clean)
      }
    }
    cachedOlmicroVocabTokens = set
    cachedOlmicroVocabDir = checkpointDir
    return set
  } catch {
    return null
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch (err) {
        recordNonFatalError("olmicroCurator", err, "close-tokenizer-fd")
      }
    }
  }
}

export interface OlmicroStepZeroJudgmentReceipt {
  readonly briefing: QStepZeroBriefingResult
  readonly scorerElapsedMs: number
  readonly coResidencyAdmitted: boolean
  readonly usedOlmicroCheckpointVocab: boolean
  readonly usedLiveSidecarEndpoint: boolean
  readonly checkpointAdmitStatus: OlmicroCheckpointInspection["admitStatus"]
  readonly authorityRoleVerified: boolean
}

/**
 * `#authority` Four-Kind Step Algebra `Judgment` runner for Step-0 curation (`#14377`):
 * - Enforces `QA_ROLE_JUDGMENT` (`wantsEffects === false && wantsPolicyAuth === false`).
 * - Evaluates hardware co-residency (`planOlmicroCoResidencyForMemoryTier`).
 * - On `36 GB+` / `128 GB` hosts with `~/.openagents/models/olmicro-275m-base`, uses
 *   an active post-trained sidecar endpoint (`< 50 ms` hard budget) when `admitStatus === "ok"`,
 *   or subword-calibrated `Olmicro-275M` vocabulary overlap + calibrated fidelity rules when
 *   `admitStatus === "base_model_chat_refused"`, falling back cleanly on `16 GB` GPUs.
 */
export const executeOlmicroStepZeroJudgment = async (options: {
  readonly rootCwd: string
  readonly prompt: string
  readonly unifiedOrVramGb?: number | undefined
  readonly checkpointDir?: string | undefined
  readonly judgmentEndpointUrl?: string | undefined
  readonly wantsEffects?: boolean | undefined
  readonly wantsPolicyAuth?: boolean | undefined
}): Promise<OlmicroStepZeroJudgmentReceipt> => {
  // Mirror `#authority q_auth_step_role_admit(QA_ROLE_JUDGMENT, wants_effects, wants_policy_auth)`
  if (options.wantsEffects === true || options.wantsPolicyAuth === true) {
    throw new Error(
      "[#authority QA_ROLE_JUDGMENT] Judgment step may NEVER execute external effects or authorize policy"
    )
  }

  const memGb = options.unifiedOrVramGb ?? Math.max(8, Math.round(os.totalmem() / 1024 ** 3))
  const plan = planOlmicroCoResidencyForMemoryTier(memGb)
  const ckptDir = options.checkpointDir ?? DEFAULT_OLMICRO_CHECKPOINT_DIR
  const ckpt = inspectLocalOlmicroStatus(ckptDir)

  const scorerT0 = performance.now()
  let usedLiveSidecarEndpoint = false
  let usedOlmicroCheckpointVocab = false

  let vocabSet: ReadonlySet<string> | null = null
  if (plan.admitOlmicro450mSidecar && ckpt.exists && ckpt.hasTokenizerJson) {
    vocabSet = loadOlmicroSubwordVocabCache(ckptDir)
    usedOlmicroCheckpointVocab = vocabSet !== null
  }

  let remoteScores: Record<string, QProbeFidelityLevel> | null = null
  if (
    plan.admitOlmicro450mSidecar &&
    ckpt.admitStatus === "ok" &&
    options.judgmentEndpointUrl
  ) {
    try {
      const resp = await defaultApiHttpBoundary.request({
        method: "POST",
        url: options.judgmentEndpointUrl,
        headers: { "content-type": "application/json" },
        jsonBody: { role: "step_zero_judgment", prompt: options.prompt.slice(0, 1_000) },
        timeoutMs: 45
      })
      if (resp.ok) {
        const parsed = resp.json<{
          readonly scores?: Record<string, QProbeFidelityLevel>
        }>()
        if (parsed?.scores && typeof parsed.scores === "object") {
          remoteScores = parsed.scores
          usedLiveSidecarEndpoint = true
        }
      }
    } catch {
      remoteScores = null
    }
  }

  const baseScorer = createOlmicroCalibratedStepZeroScorer()
  const promptIdentifiers = (options.prompt.toLowerCase().match(/[a-z_][a-z0-9_]{2,}/g) ?? []).filter(
    (tok) => !vocabSet || vocabSet.has(tok) || tok.includes("_")
  )

  const scorer: QProbeChunkScorer = (chunk) => {
    if (remoteScores && remoteScores[chunk.pathOrLabel]) {
      return remoteScores[chunk.pathOrLabel]!
    }
    const base = baseScorer(chunk)
    if (base === "omit" || chunk.kind !== "target_file") return base
    if (base === "one_line" && promptIdentifiers.length > 0) {
      const lowerRaw = chunk.rawText.toLowerCase()
      const hits = promptIdentifiers.filter((id) => lowerRaw.includes(id)).length
      if (hits >= 2) {
        return chunk.rawText.includes("exact content):") ? "full" : "excerpt"
      }
    }
    return base
  }
  const scorerSetupMs = performance.now() - scorerT0

  const briefing = await runStepZeroProbeBattery(options.rootCwd, options.prompt, scorer)
  return {
    briefing,
    scorerElapsedMs: Math.round(scorerSetupMs * 100) / 100,
    coResidencyAdmitted: plan.admitOlmicro450mSidecar,
    usedOlmicroCheckpointVocab,
    usedLiveSidecarEndpoint,
    checkpointAdmitStatus: ckpt.admitStatus,
    authorityRoleVerified: true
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
