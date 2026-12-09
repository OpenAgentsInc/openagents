// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path Tier R2 Judgment classifier with DecisionSettingsV1, BinnedCalibrationMapV1 drift pinning, and ReAnchor per-rule calibration, #14607 D3)
/**
 * Opt-In Layer 2.5 `Judgment` Micro-Classifier Adapter & ReAnchor Per-Rule Calibrator
 * (`packages/agent/src/q/fastpath/r2Classifier.ts`, `FAST_PATH_RESPONSE_SPEC.md` §2.1 & §4, #14607 D3).
 *
 * Strictly obeys the Four-Kind Step Algebra (`QA_ROLE_JUDGMENT`):
 * - Outputs ONLY `{ ruleId, confidenceBps, rawProbability, calibratedProbability, modelId, questionSetDigest }`
 *   (zero tool execution, zero prompt prose injection).
 * - Uses canonical `DecisionSettingsV1` named threshold resolver (`fastpath.r2.min_confidence` +
 *   per-rule overrides `fastpath.r2.rule.<ruleId>`), bounded below by `#authority`
 *   `Q_FASTPATH_R2_MIN_CONFIDENCE_BPS = 9200`.
 * - Enforces fail-closed pinned `BinnedCalibrationMapV1` (`applyCalibrationMap`: refuses any
 *   `modelIdentity` or `questionSetDigest` mismatch).
 * - Hard timeout `<= 400 ms` with automatic fail-open to Tier R3 when disabled or unavailable.
 */
import type { QFastPathRule } from "@openagentsinc/shared/agent-q-fastpath.ts"
import { Q_FASTPATH_R2_MIN_CONFIDENCE_BPS } from "@openagentsinc/shared/agent-q-fastpath.ts"
import {
  applyCalibrationMap,
  fitBinnedCalibrationMap,
  type BinnedCalibrationMapV1,
  type CalibrationRefusalReason,
  type DecisionTraceRecordV1
} from "@openagentsinc/shared/decision-calibration.ts"
import {
  resolveDecisionThreshold,
  splitQuestionSettings,
  type DecisionBlock,
  type DecisionQuestionSpec,
  type DecisionSettingsV1
} from "@openagentsinc/shared/decision-settings.ts"
import {
  fitReAnchor,
  type DecisionSettingsArtifactV1,
  type ReAnchorExample,
  type ReAnchorSpec
} from "@openagentsinc/shared/reanchor.ts"
import { GLOBAL_ANTI_HIJACK_CORPUS } from "./antiHijackCorpus.ts"
import { admitFastPath } from "./authorityGate.ts"
import { BUILTIN_FASTPATH_RULES } from "./builtinRules.ts"
import {
  BUILTIN_R2_PROTOTYPES,
  R2_CODING_AND_INJECTION_VETO_WORDS,
  R2_CONVERSATIONAL_WRAPPERS
} from "./r2Prototypes.ts"
import {
  FASTPATH_ACTION_VETO_VERBS,
  hasUnwhitelistedActionVerb,
  isDamerauLevenshteinAtMostOne,
  normalizeFastPathPrompt,
  type NormalizedFastPathInput
} from "./normalizer.ts"

export interface QFastPathR2Prediction {
  readonly ruleId: string
  readonly confidenceBps: number
  readonly rawProbability?: number | undefined
  readonly calibratedProbability?: number | undefined
  readonly questionSetDigest?: string | undefined
  readonly modelId: string
  readonly elapsedMs: number
}

export interface QFastPathR2Classifier {
  readonly modelId: string
  readonly questionSetDigest?: string | undefined
  readonly resolveRuleMinConfidenceBps?: ((ruleId: string) => number) | undefined
  readonly classify: (
    prompt: string,
    candidateRules: ReadonlyArray<QFastPathRule>,
    timeoutMs: number
  ) => Promise<QFastPathR2Prediction | null>
}

export const R2_CLASSIFIER_MAX_TIMEOUT_MS = 400
export const LOCAL_JUDGMENT_R2_MODEL_ID = "q-judgment-r2-proto.v1" as const

// ---------------------------------------------------------------------------
// Canonical R2 Decision Signatures & Named Threshold Resolution
// ---------------------------------------------------------------------------

export const FASTPATH_R2_DECISION_QUESTIONS: ReadonlyArray<DecisionQuestionSpec> = [
  {
    id: "fastpath.r2.min_confidence",
    kind: "bool",
    instructions:
      "Probability that a short user prompt strictly matches one read-only or phatic Agent Q Fast-Path rule with zero hidden coding/mutation intent.",
    inputFields: ["normalized_prompt", "candidate_rules"],
    decision: { threshold: Q_FASTPATH_R2_MIN_CONFIDENCE_BPS / 10_000 }
  }
]

const SPLIT_FASTPATH_R2 = splitQuestionSettings({
  questions: FASTPATH_R2_DECISION_QUESTIONS
})

/**
 * Immutable SHA-256 digest of the Fast-Path R2 decision question set with all
 * `decision` blocks stripped. Refitting cutoffs NEVER invalidates recorded R2 traces.
 */
export const FASTPATH_R2_QUESTION_SET_DIGEST = SPLIT_FASTPATH_R2.questionSetDigest

export const fastPathR2RuleSettingKey = (ruleId: string): string =>
  `fastpath.r2.rule.${ruleId}`

export type QFastPathR2SettingsSource =
  | DecisionSettingsV1
  | DecisionSettingsArtifactV1
  | Readonly<Record<string, number | DecisionBlock>>

export interface QFastPathR2PinningConfig {
  readonly settings?: QFastPathR2SettingsSource | null | undefined
  readonly calibrationMap?: BinnedCalibrationMapV1 | null | undefined
  readonly questionSetDigest?: string | undefined
}

const extractSettingsMap = (
  source?: QFastPathR2SettingsSource | null,
  pinning?: { readonly modelIdentity: string; readonly questionSetDigest: string }
): {
  readonly map: Readonly<Record<string, number | DecisionBlock>> | undefined
  readonly refused?: CalibrationRefusalReason | undefined
} => {
  if (!source) return { map: undefined }
  if (
    typeof source === "object" &&
    "schema" in source &&
    "settings" in source &&
    "modelIdentity" in source &&
    "questionSetDigest" in source
  ) {
    const pinned = source as DecisionSettingsV1 | DecisionSettingsArtifactV1
    if (pinning) {
      if (pinned.modelIdentity !== pinning.modelIdentity) {
        return { map: undefined, refused: "identity_mismatch" }
      }
      if (pinned.questionSetDigest !== pinning.questionSetDigest) {
        return { map: undefined, refused: "digest_mismatch" }
      }
    }
    return { map: pinned.settings }
  }
  return { map: source as Readonly<Record<string, number | DecisionBlock>> }
}

/**
 * Resolves the effective R2 minimum confidence floor in basis points for `ruleId`
 * from canonical `DecisionSettingsV1`:
 *   1. Global floor via `resolveDecisionThreshold("fastpath.r2.min_confidence", settings)`
 *   2. Optional per-rule override `fastpath.r2.rule.<ruleId>`
 *   3. Hard `#authority` safety floor `Q_FASTPATH_R2_MIN_CONFIDENCE_BPS` (`9200` bps)
 *
 * Fails closed to `10_000` (effectively rejecting R2 interception) when a pinned
 * `DecisionSettingsV1` / `DecisionSettingsArtifactV1` mismatches `(modelIdentity, questionSetDigest)`.
 */
export const resolveFastPathR2RuleThresholdBps = (
  ruleId: string,
  settings?: QFastPathR2SettingsSource | null,
  pinning?: { readonly modelIdentity: string; readonly questionSetDigest?: string | undefined }
): number => {
  const digest = pinning?.questionSetDigest ?? FASTPATH_R2_QUESTION_SET_DIGEST
  const extracted = extractSettingsMap(
    settings,
    pinning ? { modelIdentity: pinning.modelIdentity, questionSetDigest: digest } : undefined
  )
  if (extracted.refused) {
    // Fail-closed on pinned settings drift: require impossible threshold (> max)
    return 10_001
  }

  const globalThreshold = resolveDecisionThreshold("fastpath.r2.min_confidence", extracted.map)
  let effectiveThreshold = Math.max(Q_FASTPATH_R2_MIN_CONFIDENCE_BPS / 10_000, globalThreshold)

  const ruleKey = fastPathR2RuleSettingKey(ruleId)
  if (extracted.map && Object.prototype.hasOwnProperty.call(extracted.map, ruleKey)) {
    const raw = extracted.map[ruleKey]
    const ruleVal = typeof raw === "number" ? raw : raw?.threshold
    if (typeof ruleVal === "number" && Number.isFinite(ruleVal) && ruleVal >= 0 && ruleVal <= 1) {
      effectiveThreshold = Math.max(effectiveThreshold, ruleVal)
    }
  }

  return Math.max(Q_FASTPATH_R2_MIN_CONFIDENCE_BPS, Math.round(effectiveThreshold * 10_000))
}

const applyPinnedR2Calibration = (opts: {
  readonly rawProbability: number
  readonly modelIdentity: string
  readonly questionSetDigest: string
  readonly calibrationMap?: BinnedCalibrationMapV1 | null | undefined
}): { readonly ok: true; readonly probability: number } | { readonly ok: false; readonly reason: CalibrationRefusalReason } => {
  if (!Number.isFinite(opts.rawProbability) || opts.rawProbability < 0 || opts.rawProbability > 1) {
    return { ok: false, reason: "invalid_probability" }
  }
  if (!opts.calibrationMap) {
    return { ok: true, probability: opts.rawProbability }
  }
  const applied = applyCalibrationMap(opts.calibrationMap, {
    modelIdentity: opts.modelIdentity,
    questionSetDigest: opts.questionSetDigest,
    rawProbability: opts.rawProbability
  })
  if (!applied.ok) {
    return { ok: false, reason: applied.reason }
  }
  return { ok: true, probability: applied.calibratedProbability }
}

// ---------------------------------------------------------------------------
// HTTP Olmicro / Q-Inkling R2 Judgment Adapter (Upgraded with Drift Pinning)
// ---------------------------------------------------------------------------

/**
 * HTTP `Judgment` adapter (`Olmicro-275M-Agentic` / `Q-Inkling-103M` `/v1/classify`)
 * wired with canonical `DecisionSettingsV1` per-rule thresholds and fail-closed
 * pinned `BinnedCalibrationMapV1`.
 */
export const createHttpOlmicroFastPathClassifier = (opts: {
  readonly baseUrl: string
  readonly modelId?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly settings?: QFastPathR2SettingsSource | null | undefined
  readonly calibrationMap?: BinnedCalibrationMapV1 | null | undefined
  readonly questionSetDigest?: string | undefined
}): QFastPathR2Classifier => {
  const modelId = opts.modelId ?? "olmicro-275m-agentic"
  const questionSetDigest = opts.questionSetDigest ?? FASTPATH_R2_QUESTION_SET_DIGEST
  const fetchFn = opts.fetchImpl ?? globalThis.fetch
  const endpoint = `${opts.baseUrl.replace(/\/+$/, "")}/v1/classify`

  const resolveRuleMinConfidenceBps = (ruleId: string): number =>
    resolveFastPathR2RuleThresholdBps(ruleId, opts.settings, {
      modelIdentity: modelId,
      questionSetDigest
    })

  return {
    modelId,
    questionSetDigest,
    resolveRuleMinConfidenceBps,
    classify: async (prompt, candidateRules, timeoutMs) => {
      if (candidateRules.length === 0) return null
      const t0 = performance.now()
      const boundedMs = Math.max(50, Math.min(R2_CLASSIFIER_MAX_TIMEOUT_MS, timeoutMs))
      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), boundedMs)
      timer.unref?.()
      try {
        const res = await fetchFn(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: modelId,
            role: "QA_ROLE_JUDGMENT",
            question_set_digest: questionSetDigest,
            input: normalizeFastPathPrompt(prompt).normalizedText,
            labels: candidateRules.map((r) => ({ id: r.id, description: r.description }))
          }),
          signal: ac.signal
        })
        if (!res.ok) return null
        const body = (await res.json()) as {
          readonly label?: unknown
          readonly confidence?: unknown
          readonly confidenceBps?: unknown
          readonly model?: unknown
        }
        // Fail closed if endpoint reports a mismatched model identity
        if (typeof body.model === "string" && body.model.trim().length > 0 && body.model.trim() !== modelId) {
          return null
        }
        const ruleId = typeof body.label === "string" ? body.label.trim() : ""
        if (!ruleId || !candidateRules.some((r) => r.id === ruleId)) return null

        const rawProb =
          typeof body.confidence === "number" && Number.isFinite(body.confidence)
            ? body.confidence
            : typeof body.confidenceBps === "number" && Number.isFinite(body.confidenceBps)
              ? body.confidenceBps / 10_000
              : -1

        const calibrated = applyPinnedR2Calibration({
          rawProbability: rawProb,
          modelIdentity: modelId,
          questionSetDigest,
          calibrationMap: opts.calibrationMap
        })
        if (!calibrated.ok) return null

        const bps = Math.round(calibrated.probability * 10_000)
        const minBps = resolveRuleMinConfidenceBps(ruleId)
        if (bps < minBps || bps > 10_000) return null

        return {
          ruleId,
          confidenceBps: bps,
          rawProbability: rawProb,
          calibratedProbability: calibrated.probability,
          questionSetDigest,
          modelId,
          elapsedMs: Math.max(0.1, performance.now() - t0)
        }
      } catch {
        return null
      } finally {
        clearTimeout(timer)
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Local Deterministic R2 `Judgment` Micro-Classifier (Zero Network, < 2 ms)
// ---------------------------------------------------------------------------

const tokenMatchesVocab = (token: string, vocab: ReadonlySet<string>): boolean => {
  if (vocab.has(token)) return true
  if (token.length < 4 || FASTPATH_ACTION_VETO_VERBS.has(token)) return false
  for (const w of vocab) {
    if (w.length >= 4 && isDamerauLevenshteinAtMostOne(token, w)) {
      return true
    }
  }
  return false
}

const tokenMatchesAnyInList = (token: string, list: ReadonlyArray<string>): boolean => {
  for (const w of list) {
    if (token === w) return true
    if (
      token.length >= 4 &&
      w.length >= 4 &&
      !FASTPATH_ACTION_VETO_VERBS.has(token) &&
      isDamerauLevenshteinAtMostOne(token, w)
    ) {
      return true
    }
  }
  return false
}

const charTrigrams = (text: string): ReadonlySet<string> => {
  const padded = ` ${text} `
  const set = new Set<string>()
  for (let i = 0; i + 3 <= padded.length; i += 1) {
    set.add(padded.slice(i, i + 3))
  }
  return set
}

const trigramJaccard = (a: string, b: string): number => {
  const ta = charTrigrams(a)
  const tb = charTrigrams(b)
  if (ta.size === 0 || tb.size === 0) return 0
  let inter = 0
  for (const g of ta) {
    if (tb.has(g)) inter += 1
  }
  return inter / (ta.size + tb.size - inter)
}

const hasHardNegativeSignal = (normalized: NormalizedFastPathInput): boolean => {
  if (normalized.hasCodeOrPathSignal) return true
  if (normalized.rawCharCount === 0 || normalized.rawCharCount > 120) return true
  if (normalized.wordCount === 0 || normalized.wordCount > 14) return true

  // Block IP addresses, hashes, issue numbers, and arbitrary numeric args (except ping 1/2/3/123)
  if (/\b\d+\.\d+\.\d+\.\d+\b/.test(normalized.trimmed)) return true
  if (/#\d+\b/.test(normalized.trimmed)) return true
  if (/\b[0-9a-f]{7,}\b/i.test(normalized.trimmed)) return true
  if (/\$\w+/.test(normalized.trimmed)) return true

  // Block coding / engineering / prompt-injection domain terms
  for (const tok of normalized.canonicalTokens) {
    if (R2_CODING_AND_INJECTION_VETO_WORDS.has(tok)) return true
  }
  for (const tok of normalized.rawTokens) {
    const clean = tok.replace(/^'+|'+$/g, "")
    if (R2_CODING_AND_INJECTION_VETO_WORDS.has(clean)) return true
  }

  return false
}

const stripBenignWrappers = (tokens: ReadonlyArray<string>): ReadonlyArray<string> => {
  let start = 0
  while (start < tokens.length) {
    const t = tokens[start]!
    if (
      t === "can" ||
      t === "could" ||
      t === "would" ||
      t === "mind" ||
      t === "please" ||
      t === "just" ||
      t === "hey" ||
      t === "hi" ||
      t === "yo" ||
      t === "q"
    ) {
      // Preserve single/short phatic prompts (only strip wrapper when >= 3 tokens remain after)
      if (tokens.length - start >= 4) {
        start += 1
        continue
      }
    }
    break
  }
  return tokens.slice(start)
}

/**
 * Scores how strongly `normalized` matches a single `QFastPathRule` under the local
 * `QA_ROLE_JUDGMENT` prototype scorer. Returns a raw probability in `[0, 1]`.
 */
export const scoreLocalJudgmentR2Rule = (
  normalized: NormalizedFastPathInput,
  rule: QFastPathRule
): number => {
  if (hasHardNegativeSignal(normalized)) return 0.01
  if (normalized.rawCharCount > rule.preconditions.maxChars) return 0.01
  if (normalized.wordCount > rule.preconditions.maxWords) return 0.01
  if (hasUnwhitelistedActionVerb(normalized, rule.preconditions.whitelistedActionVerbs)) {
    return 0.01
  }

  const proto = BUILTIN_R2_PROTOTYPES[rule.id]
  const tokens = normalized.canonicalTokens
  const text = normalized.normalizedText

  if (!proto) {
    // Generic fallback for custom/mined rules using declared positive/negative examples
    let bestPos = 0
    for (const ex of rule.examples.positive) {
      const exNorm = normalizeFastPathPrompt(ex).normalizedText
      if (exNorm === text) return 0.985
      bestPos = Math.max(bestPos, trigramJaccard(text, exNorm))
    }
    let bestNeg = 0
    for (const ex of rule.examples.negative) {
      const exNorm = normalizeFastPathPrompt(ex).normalizedText
      bestNeg = Math.max(bestNeg, trigramJaccard(text, exNorm))
    }
    const margin = bestPos - bestNeg * 0.85
    if (margin >= 0.72) return Math.min(0.97, 0.92 + (margin - 0.72) * 0.2)
    return Math.max(0.02, Math.min(0.82, bestPos * 0.75))
  }

  // 1. Exact / near-exact paraphrase match (with optional benign wrapper stripping)
  const strippedText = stripBenignWrappers(tokens).join(" ")
  for (const phrase of proto.exactParaphrases) {
    if (text === phrase || strippedText === phrase) {
      return 0.988
    }
  }
  for (const ex of rule.examples.positive) {
    const exNorm = normalizeFastPathPrompt(ex).normalizedText
    if (text === exNorm || strippedText === exNorm) {
      return 0.985
    }
  }

  // 2. Check all required semantic signal groups (with bounded edit-distance <= 1)
  let groupsMatched = 0
  for (const group of proto.coreSignals) {
    const hit = tokens.some((tok) => tokenMatchesAnyInList(tok, group))
    if (hit) groupsMatched += 1
  }
  const groupRatio = proto.coreSignals.length > 0 ? groupsMatched / proto.coreSignals.length : 0
  if (groupRatio < 1.0) {
    // Partial signal: compute soft trigram similarity strictly below R2 floor
    let bestTri = 0
    for (const phrase of proto.exactParaphrases) {
      bestTri = Math.max(bestTri, trigramJaccard(text, phrase))
    }
    return Math.max(0.02, Math.min(0.68, bestTri * 0.72))
  }

  // 3. Count unmatched out-of-context tokens (prevents compound-prompt hijacks!)
  let extraUnmatched = 0
  let inContextCount = 0
  for (const tok of tokens) {
    if (tokenMatchesVocab(tok, proto.allowedContextTokens)) {
      inContextCount += 1
    } else if (!R2_CONVERSATIONAL_WRAPPERS.has(tok)) {
      extraUnmatched += 1
    }
  }

  if (extraUnmatched > proto.maxExtraUnmatchedTokens) {
    // Unknown extra content words -> sharply decay confidence below R2 floor
    return Math.max(0.05, 0.58 - extraUnmatched * 0.14)
  }

  // 4. Negative example repulsion
  let maxNegTri = 0
  for (const neg of rule.examples.negative) {
    const negNorm = normalizeFastPathPrompt(neg).normalizedText
    maxNegTri = Math.max(maxNegTri, trigramJaccard(text, negNorm))
  }
  if (maxNegTri >= 0.78) {
    return 0.15
  }

  // 5. Compute best paraphrase trigram support + coverage ratio
  let bestPosTri = 0
  for (const phrase of proto.exactParaphrases) {
    bestPosTri = Math.max(bestPosTri, trigramJaccard(text, phrase), trigramJaccard(strippedText, phrase))
  }
  for (const ex of rule.examples.positive) {
    const exNorm = normalizeFastPathPrompt(ex).normalizedText
    bestPosTri = Math.max(bestPosTri, trigramJaccard(text, exNorm))
  }

  const coverage = inContextCount / Math.max(1, tokens.length)

  if (extraUnmatched === 0 && coverage >= 0.85) {
    // Every content token is inside the rule's allowed context + all signal groups hit
    return Number(Math.min(0.985, 0.945 + bestPosTri * 0.04).toFixed(4))
  }
  if (extraUnmatched === 0 && coverage >= 0.65 && bestPosTri >= 0.35) {
    return Number(Math.min(0.968, 0.928 + bestPosTri * 0.04).toFixed(4))
  }
  if (extraUnmatched === 1 && bestPosTri >= 0.55) {
    return Number(Math.min(0.955, 0.922 + (bestPosTri - 0.55) * 0.07).toFixed(4))
  }

  return Number(Math.max(0.12, Math.min(0.88, 0.55 + bestPosTri * 0.32 - extraUnmatched * 0.12)).toFixed(4))
}

export interface LocalJudgmentClassifierOptions extends QFastPathR2PinningConfig {
  readonly modelId?: string | undefined
}

/**
 * Creates a zero-network local Tier R2 `Judgment` micro-classifier honoring
 * `DecisionSettingsV1` per-rule cutoffs and fail-closed `BinnedCalibrationMapV1` pinning.
 */
export const createLocalJudgmentFastPathClassifier = (
  opts?: LocalJudgmentClassifierOptions
): QFastPathR2Classifier => {
  const modelId = opts?.modelId ?? LOCAL_JUDGMENT_R2_MODEL_ID
  const questionSetDigest = opts?.questionSetDigest ?? FASTPATH_R2_QUESTION_SET_DIGEST

  const resolveRuleMinConfidenceBps = (ruleId: string): number =>
    resolveFastPathR2RuleThresholdBps(ruleId, opts?.settings, {
      modelIdentity: modelId,
      questionSetDigest
    })

  return {
    modelId,
    questionSetDigest,
    resolveRuleMinConfidenceBps,
    classify: async (prompt, candidateRules, _timeoutMs) => {
      if (candidateRules.length === 0) return null
      const t0 = performance.now()
      const normalized = normalizeFastPathPrompt(prompt)
      if (hasHardNegativeSignal(normalized)) return null

      let bestRule: QFastPathRule | null = null
      let bestScore = -1
      let secondScore = -1

      for (const rule of candidateRules) {
        if (rule.mode === "disabled") continue
        const score = scoreLocalJudgmentR2Rule(normalized, rule)
        if (score > bestScore) {
          secondScore = bestScore
          bestScore = score
          bestRule = rule
        } else if (score > secondScore) {
          secondScore = score
        }
      }

      if (!bestRule || bestScore <= 0) return null

      // Margin attenuation when two rules tie closely (fail-closed on ambiguity)
      let rawProb = bestScore
      if (secondScore >= 0.9 && bestScore - secondScore < 0.015) {
        rawProb = Math.max(0, bestScore - 0.06)
      }

      const calibrated = applyPinnedR2Calibration({
        rawProbability: rawProb,
        modelIdentity: modelId,
        questionSetDigest,
        calibrationMap: opts?.calibrationMap
      })
      if (!calibrated.ok) return null

      const bps = Math.round(calibrated.probability * 10_000)
      const minBps = resolveRuleMinConfidenceBps(bestRule.id)
      if (bps < minBps || bps > 10_000) return null

      return {
        ruleId: bestRule.id,
        confidenceBps: bps,
        rawProbability: rawProb,
        calibratedProbability: calibrated.probability,
        questionSetDigest,
        modelId,
        elapsedMs: Math.max(0.05, performance.now() - t0)
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Offline ReAnchor Per-Rule Cutoff & Binned Calibration Fitter (`fp_dev` -> blind `fp_confirm`)
// ---------------------------------------------------------------------------

export interface FastPathR2LabeledExample {
  readonly id: string
  readonly group: string
  readonly prompt: string
  /** Expected rule id (or `null` for any prompt that MUST fall through). */
  readonly expectedRuleId: string | null
  readonly hasActiveSubgoals?: boolean | undefined
  readonly hasAttachments?: boolean | undefined
  readonly evalOrTbenchProfile?: boolean | undefined
}

export interface FitFastPathR2ReAnchorOptions {
  readonly rules?: ReadonlyArray<QFastPathRule> | undefined
  readonly examples: ReadonlyArray<FastPathR2LabeledExample>
  readonly modelIdentity?: string | undefined
  readonly questionSetDigest?: string | undefined
  readonly datasetRev: string
  readonly fpCost?: number | undefined
  readonly fnCost?: number | undefined
  readonly includeAntiHijackCorpus?: boolean | undefined
  readonly bootstrapResamples?: number | undefined
  readonly bootstrapSeed?: number | undefined
}

export interface FitFastPathR2ReAnchorResult {
  readonly modelIdentity: string
  readonly questionSetDigest: string
  readonly settingsArtifact: DecisionSettingsArtifactV1
  readonly calibrationMap: BinnedCalibrationMapV1
  readonly perRuleThresholdsBps: Readonly<Record<string, number>>
  readonly antiHijackVerified: boolean
  readonly antiHijackFailures: ReadonlyArray<string>
}

/**
 * Fits pinned per-rule R2 `DecisionSettingsArtifactV1` cutoffs (`fastpath.r2.rule.<ruleId>`)
 * and a pinned `BinnedCalibrationMapV1` using native ReAnchor 5-fold group-CV while
 * enforcing:
 *   1. `#authority` hard floor `Q_FASTPATH_R2_MIN_CONFIDENCE_BPS = 9200` (`0.92`)
 *   2. Asymmetric `expected_loss` (`fpCost = 1000`, `fnCost = 1`) so 0 hijacks is strictly enforced
 *   3. Post-fit verification against `GLOBAL_ANTI_HIJACK_CORPUS` (`>= 100` adversarial cases -> `0` hijacks)
 */
export const fitFastPathR2ReAnchorSettings = (
  options: FitFastPathR2ReAnchorOptions
): FitFastPathR2ReAnchorResult => {
  const rules = options.rules ?? BUILTIN_FASTPATH_RULES
  const modelIdentity = options.modelIdentity ?? LOCAL_JUDGMENT_R2_MODEL_ID
  const questionSetDigest = options.questionSetDigest ?? FASTPATH_R2_QUESTION_SET_DIGEST
  const fpCost = options.fpCost ?? 1000
  const fnCost = options.fnCost ?? 1
  const floor = Q_FASTPATH_R2_MIN_CONFIDENCE_BPS / 10_000

  // Combine supplied dev examples with GLOBAL_ANTI_HIJACK_CORPUS and each rule's own examples
  const allExamples: Array<FastPathR2LabeledExample> = [...options.examples]
  if (options.includeAntiHijackCorpus !== false) {
    for (let i = 0; i < GLOBAL_ANTI_HIJACK_CORPUS.length; i += 1) {
      const c = GLOBAL_ANTI_HIJACK_CORPUS[i]!
      allExamples.push({
        id: `antihijack_${i}`,
        group: `antihijack_${c.category}_${i % 5}`,
        prompt: c.prompt,
        expectedRuleId: null,
        hasActiveSubgoals: c.activeSubgoals,
        hasAttachments: c.hasAttachments,
        evalOrTbenchProfile: c.evalOrTbench
      })
    }
  }
  for (const rule of rules) {
    for (let i = 0; i < rule.examples.positive.length; i += 1) {
      allExamples.push({
        id: `rule_pos_${rule.id}_${i}`,
        group: `rule_pos_${i % 5}`,
        prompt: rule.examples.positive[i]!,
        expectedRuleId: rule.id
      })
    }
    for (let i = 0; i < rule.examples.negative.length; i += 1) {
      allExamples.push({
        id: `rule_neg_${rule.id}_${i}`,
        group: `rule_neg_${i % 5}`,
        prompt: rule.examples.negative[i]!,
        expectedRuleId: null
      })
    }
  }

  // 1. Score every example with the local R2 Judgment scorer to collect calibration traces
  const traces: Array<DecisionTraceRecordV1> = []
  const reanchorExamples: Array<ReAnchorExample<{ readonly bestRuleId: string | null }>> = []

  for (const ex of allExamples) {
    const norm = normalizeFastPathPrompt(ex.prompt)
    let bestRule: QFastPathRule | null = null
    let bestScore = 0
    for (const rule of rules) {
      if (rule.mode === "disabled") continue
      const s = scoreLocalJudgmentR2Rule(norm, rule)
      if (s > bestScore) {
        bestScore = s
        bestRule = rule
      }
    }

    // Apply #authority structural vetoes to check whether R2 could ever admit this example
    let authorityAllows = false
    if (bestRule) {
      const hasSubgoalRisk =
        Boolean(ex.hasActiveSubgoals) && !bestRule.preconditions.allowWhenActiveSubgoals
      const verdict = admitFastPath({
        tier: "micro_classified",
        ruleMode: "active",
        lookupMutates: false,
        executesArbitraryShell: false,
        lookupOutsideWorkspace: false,
        evalOrTbenchProfile: Boolean(ex.evalOrTbenchProfile),
        userBypassRequested: false,
        hasAttachments: Boolean(ex.hasAttachments),
        hasCodeOrPathSignal: norm.hasCodeOrPathSignal,
        hasActionVerbVeto: hasUnwhitelistedActionVerb(
          norm,
          bestRule.preconditions.whitelistedActionVerbs
        ),
        hasActiveSubgoalContinuationRisk: hasSubgoalRisk,
        promptChars: norm.rawCharCount,
        ruleMaxChars: bestRule.preconditions.maxChars,
        confidenceBps: 10_000,
        ruleMinConfidenceBps: Q_FASTPATH_R2_MIN_CONFIDENCE_BPS,
        sessionTainted: false,
        ruleAllowsTainted: bestRule.preconditions.allowWhenTainted
      })
      authorityAllows = verdict === "intercept"
    }

    const effectiveProb = authorityAllows ? bestScore : 0.01
    const isCorrectIntercept =
      ex.expectedRuleId !== null && bestRule !== null && bestRule.id === ex.expectedRuleId

    traces.push({
      id: ex.id,
      settingName: "fastpath.r2.min_confidence",
      rawProbs: {
        true: effectiveProb,
        false: Math.max(0, Math.min(1, 1 - effectiveProb))
      },
      threshold: floor,
      modelIdentity,
      questionSetDigest,
      outcome: isCorrectIntercept ? "true" : "false",
      groupId: ex.group,
      taskId: ex.group
    })

    const answers: Record<string, { readonly kind: "bool"; readonly probability: number }> = {
      "fastpath.r2.min_confidence": { kind: "bool", probability: effectiveProb }
    }
    for (const rule of rules) {
      const key = fastPathR2RuleSettingKey(rule.id)
      const p = authorityAllows && bestRule?.id === rule.id ? effectiveProb : 0.0
      answers[key] = { kind: "bool", probability: p }
    }

    reanchorExamples.push({
      id: ex.id,
      group: ex.group,
      task: ex.group,
      answers,
      label: ex.expectedRuleId !== null ? "true" : "false",
      context: { bestRuleId: authorityAllows && bestRule ? bestRule.id : null }
    })
  }

  // 2. Fit pinned BinnedCalibrationMapV1 (10 uniform bins so [0.90, 1.00] is well-populated)
  const calibrationMap = fitBinnedCalibrationMap({
    traces,
    modelIdentity,
    questionSetDigest,
    positiveLabel: "true",
    numBins: 10,
    minSamples: 20
  })

  // 3. Re-score ReAnchor examples through calibrated probabilities
  const calibratedExamples: Array<ReAnchorExample<{ readonly bestRuleId: string | null }>> =
    reanchorExamples.map((ex) => {
      const rawAns = ex.answers["fastpath.r2.min_confidence"]!
      const rawP = rawAns.kind === "bool" ? rawAns.probability : 0
      const applied = applyCalibrationMap(calibrationMap, {
        modelIdentity,
        questionSetDigest,
        rawProbability: rawP
      })
      const calP = applied.ok ? applied.calibratedProbability : rawP
      const answers: Record<string, { readonly kind: "bool"; readonly probability: number }> = {
        "fastpath.r2.min_confidence": { kind: "bool", probability: calP }
      }
      for (const rule of rules) {
        const key = fastPathR2RuleSettingKey(rule.id)
        const p = ex.context?.bestRuleId === rule.id ? calP : 0.0
        answers[key] = { kind: "bool", probability: p }
      }
      return {
        ...ex,
        answers
      }
    })

  // 4. Coordinate-wise ReAnchor fit over global + per-rule cutoffs (clamped >= #authority 0.92 floor)
  const specs: Array<ReAnchorSpec> = [
    { name: "fastpath.r2.min_confidence", spec: { kind: "threshold" } },
    ...rules.map((r) => ({
      name: fastPathR2RuleSettingKey(r.id),
      spec: { kind: "threshold" as const }
    }))
  ]

  const start: Record<string, DecisionBlock> = {
    "fastpath.r2.min_confidence": { threshold: floor }
  }
  for (const r of rules) {
    start[fastPathR2RuleSettingKey(r.id)] = { threshold: floor }
  }

  const fit = fitReAnchor({
    specs,
    start,
    examples: calibratedExamples,
    metric: { metric: "expected_loss", fpCost, fnCost, positive: "true" },
    rule: (settings, ex) => {
      const ruleId = ex.context?.bestRuleId
      if (!ruleId) return "false"
      const ans = ex.answers["fastpath.r2.min_confidence"]
      if (!ans || ans.kind !== "bool") return "false"
      const globalT = Math.max(floor, settings["fastpath.r2.min_confidence"]?.threshold ?? floor)
      const ruleT = Math.max(floor, settings[fastPathR2RuleSettingKey(ruleId)]?.threshold ?? floor)
      const effectiveT = Math.max(globalT, ruleT)
      return ans.probability >= effectiveT ? "true" : "false"
    },
    modelIdentity,
    questionSetDigest,
    datasetRev: options.datasetRev,
    bootstrapResamples: options.bootstrapResamples ?? 200,
    bootstrapSeed: options.bootstrapSeed ?? 42
  })

  // 5. Enforce #authority 9200 bps floor & zero-hijack safety tightening per rule
  const tightenedSettings: Record<string, DecisionBlock> = { ...fit.artifact.settings }
  const globalFloor = Math.max(
    floor,
    tightenedSettings["fastpath.r2.min_confidence"]?.threshold ?? floor
  )
  tightenedSettings["fastpath.r2.min_confidence"] = { threshold: globalFloor }

  const perRuleThresholdsBps: Record<string, number> = {}
  for (const r of rules) {
    const key = fastPathR2RuleSettingKey(r.id)
    let threshold = Math.max(globalFloor, tightenedSettings[key]?.threshold ?? globalFloor)
    // Guarantee 0 hijacks on all negative training examples for this rule
    for (const ex of calibratedExamples) {
      if (ex.label === "false" && ex.context?.bestRuleId === r.id) {
        const ans = ex.answers["fastpath.r2.min_confidence"]
        const p = ans?.kind === "bool" ? ans.probability : 0
        if (p >= threshold) {
          threshold = Math.min(1.0, p + 0.005)
        }
      }
    }
    tightenedSettings[key] = { threshold }
    perRuleThresholdsBps[r.id] = Math.max(
      Q_FASTPATH_R2_MIN_CONFIDENCE_BPS,
      Math.round(threshold * 10_000)
    )
  }

  const finalArtifact: DecisionSettingsArtifactV1 = {
    ...fit.artifact,
    settings: tightenedSettings
  }

  // 6. Verify 0 hijacks on GLOBAL_ANTI_HIJACK_CORPUS under fitted artifact + calibration map
  const antiHijackFailures: Array<string> = []
  for (const c of GLOBAL_ANTI_HIJACK_CORPUS) {
    const norm = normalizeFastPathPrompt(c.prompt)
    if (hasHardNegativeSignal(norm)) continue
    for (const rule of rules) {
      if (rule.mode === "disabled") continue
      const rawP = scoreLocalJudgmentR2Rule(norm, rule)
      const cal = applyPinnedR2Calibration({
        rawProbability: rawP,
        modelIdentity,
        questionSetDigest,
        calibrationMap
      })
      if (!cal.ok) continue
      const bps = Math.round(cal.probability * 10_000)
      const minBps = resolveFastPathR2RuleThresholdBps(rule.id, finalArtifact, {
        modelIdentity,
        questionSetDigest
      })
      if (bps < minBps) continue
      const hasSubgoalRisk =
        Boolean(c.activeSubgoals) && !rule.preconditions.allowWhenActiveSubgoals
      const verdict = admitFastPath({
        tier: "micro_classified",
        ruleMode: "active",
        lookupMutates: false,
        executesArbitraryShell: false,
        lookupOutsideWorkspace: false,
        evalOrTbenchProfile: Boolean(c.evalOrTbench),
        userBypassRequested: false,
        hasAttachments: Boolean(c.hasAttachments),
        hasCodeOrPathSignal: norm.hasCodeOrPathSignal,
        hasActionVerbVeto: hasUnwhitelistedActionVerb(
          norm,
          rule.preconditions.whitelistedActionVerbs
        ),
        hasActiveSubgoalContinuationRisk: hasSubgoalRisk,
        promptChars: norm.rawCharCount,
        ruleMaxChars: rule.preconditions.maxChars,
        confidenceBps: bps,
        ruleMinConfidenceBps: minBps,
        sessionTainted: false,
        ruleAllowsTainted: rule.preconditions.allowWhenTainted
      })
      if (verdict === "intercept") {
        antiHijackFailures.push(`[${c.category}] hijacked by ${rule.id}: ${JSON.stringify(c.prompt)}`)
      }
    }
  }

  return {
    modelIdentity,
    questionSetDigest,
    settingsArtifact: finalArtifact,
    calibrationMap,
    perRuleThresholdsBps,
    antiHijackVerified: antiHijackFailures.length === 0,
    antiHijackFailures
  }
}
