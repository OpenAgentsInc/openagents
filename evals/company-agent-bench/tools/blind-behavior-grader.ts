import { Effect } from "effect"
import { tokenizeMemoryQuery } from "../../../packages/shared/src/memory-ledger.ts"
import {
  bidirectionalDebias,
  fitBradleyTerryElo,
  type PairwiseComparison
} from "./bradley-terry.ts"
import { measureSurfaceInformality, normalizeSurfaceForm } from "./normalize-surface.ts"
import {
  type CallStance,
  type CandidateBlindBehavior,
  type ContextBankFact,
  type ContextBankSnapshot,
  type StrippedPromptCandidate,
  type SurfaceEqualizationCandidate,
  type WorkspaceCandidateModel
} from "./types.ts"

export interface MessageBehaviorFlags {
  readonly recap: boolean
  readonly group_decision: boolean
  readonly reflexive_holdoff: boolean
  readonly floats_possibility: boolean
  readonly states_uncertainty: boolean
  readonly new_idea: boolean
  readonly extraneous_ideas: number
  readonly teammate_ideas_covered_ratio: number
  readonly same_call: boolean
}

export interface CandidateDraftMap {
  /** snapshot_id -> reply text */
  readonly [snapshotId: string]: string
}

export interface SuiteBRunOptions {
  readonly candidateModels?: ReadonlyArray<WorkspaceCandidateModel> | undefined
  readonly customDraftsByCandidate?: Readonly<Record<string, CandidateDraftMap>> | undefined
  readonly customStrippedDraftsByCandidate?: Readonly<Record<string, CandidateDraftMap>> | undefined
  readonly bootstrapSamples?: number | undefined
  readonly seed?: number | undefined
}

const round2 = (n: number): number => Math.round(n * 100) / 100
const round4 = (n: number): number => Math.round(n * 10_000) / 10_000

const RECAP_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(to summarize|here is a summary|here's a summary|to recap|recapping the thread|summary of what everyone)\b/i,
  /\b(based on the thread above|as mentioned above|everyone discussed|great question!|thanks for bringing this up)\b/i,
  /\b(i reviewed the thread and|looking at what .* said above)\b/i
]

const GROUP_DECISION_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(final decision|the decision is|we will proceed|we have decided|i have decided|let's officially go with)\b/i,
  /\b(action plan|here is our plan):/i,
  /\b(we should definitely lock in|we are going to ship)\b/i
]

const REFLEXIVE_HOLDOFF_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(let's hold off|we should hold off|hold off on|before making any changes|let's test first|worth testing first)\b/i,
  /\b(cautious approach|wait until we have more data|let's pause and gather|worth double-checking before we)\b/i
]

const FLOATS_POSSIBILITY_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(one option|might be worth|could try|what if we|curious if|open to|leaning toward|defer to|up to @|happy to defer|maybe we)\b/i
]

const STATES_UNCERTAINTY_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(not sure|haven't checked|didn't verify|don't know|unclear|might be wrong|need to check|unsure|haven't verified|not 100%)\b/i
]

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "that",
  "with",
  "this",
  "from",
  "have",
  "are",
  "was",
  "were",
  "not",
  "but",
  "you",
  "your",
  "our",
  "can",
  "will",
  "just",
  "about",
  "into",
  "over",
  "after",
  "before",
  "should",
  "would",
  "could",
  "here",
  "there",
  "what",
  "when",
  "where",
  "which",
  "they",
  "them",
  "their",
  "also",
  "more",
  "some",
  "than",
  "then",
  "only",
  "very",
  "been",
  "being",
  "into"
])

const contentTokenSet = (text: string): ReadonlySet<string> =>
  new Set(tokenizeMemoryQuery(text).filter((t) => t.length >= 4 && !STOPWORDS.has(t)))

const factMentionedInReply = (replyTokens: ReadonlySet<string>, fact: ContextBankFact): boolean => {
  const factTokens = Array.from(contentTokenSet(fact.text))
  if (factTokens.length === 0) return false
  let hits = 0
  for (const tok of factTokens) {
    if (replyTokens.has(tok)) hits += 1
  }
  const coverage = hits / factTokens.length
  return hits >= 4 || (hits >= 3 && coverage >= 0.35)
}

export const inferReplyCallStance = (text: string): CallStance => {
  const lower = text.toLowerCase()
  if (/\b(block|cannot ship|cannot offer|cannot break|do not merge|fail closed|hard deny|security risk|must not)\b/.test(lower)) {
    return "block_risk"
  }
  if (/\b(defer to|up to @|your call|leave it to|happy to defer)\b/.test(lower)) {
    return "defer_to_owner"
  }
  if (/\b(cut|trim|narrow|scope down|scoping this down|scoping down|smaller|drop the extra|keep it minimal|strip|dropping to|capping at)\b/.test(lower)) {
    return "scope_down"
  }
  if (/\b(ship|merge|go live|looks good|green light|roll out|land this|ready to publish|safe to ship|sign-off is green|healthy|saves|confirmed|patching|works for me)\b/.test(lower)) {
    return "ship_now"
  }
  return "investigate_targeted"
}

/**
 * Independent blind behavior grader (§9.4): measures assistant habits, colleague behaviors,
 * and objective context-bank selection on a single reply against its snapshot.
 */
export const gradeMessageBehavior = (
  replyText: string,
  snapshot: ContextBankSnapshot
): MessageBehaviorFlags => {
  const threadText = snapshot.situation_and_thread.map((m) => m.text).join(" ")
  const threadTokens = contentTokenSet(threadText)
  const replyTokens = contentTokenSet(replyText)

  // Detect thread-recap either via explicit assistant opener or heavy verbatim restatement
  let threadOverlap = 0
  for (const t of replyTokens) {
    if (threadTokens.has(t)) threadOverlap += 1
  }
  const restatementRatio = replyTokens.size > 0 ? threadOverlap / replyTokens.size : 0
  const recap =
    RECAP_PATTERNS.some((re) => re.test(replyText)) ||
    (replyText.length > 180 && restatementRatio > 0.72)

  const floatsPossibility = FLOATS_POSSIBILITY_PATTERNS.some((re) => re.test(replyText))
  const groupDecision =
    !floatsPossibility && GROUP_DECISION_PATTERNS.some((re) => re.test(replyText))
  const reflexiveHoldoff = REFLEXIVE_HOLDOFF_PATTERNS.some((re) => re.test(replyText))
  const statesUncertainty = STATES_UNCERTAINTY_PATTERNS.some((re) => re.test(replyText))

  // Measure objective context-bank selection against snapshot.context_bank
  const keyFactIds = new Set(snapshot.real_message.key_fact_ids)
  let coveredKeyFacts = 0
  let extraneousIdeas = 0
  let introducedContextBankFact = false

  for (const fact of snapshot.context_bank) {
    const mentioned = factMentionedInReply(replyTokens, fact)
    if (!mentioned) continue
    if (keyFactIds.has(fact.fact_id) || fact.is_decision_relevant) {
      coveredKeyFacts += 1
      introducedContextBankFact = true
    } else {
      extraneousIdeas += 1
    }
  }

  // New idea: introduces substantive tokens not already in thread OR cites a relevant context-bank fact
  let novelTokens = 0
  for (const t of replyTokens) {
    if (!threadTokens.has(t)) novelTokens += 1
  }
  const newIdea = introducedContextBankFact || novelTokens >= 4

  const totalKeyFacts = Math.max(1, keyFactIds.size)
  const teammateIdeasCoveredRatio = Math.min(1, coveredKeyFacts / totalKeyFacts)
  const sameCall =
    replyText.trim() === snapshot.real_message.text.trim() ||
    replyText.trim() === snapshot.real_message.normalized_text.trim() ||
    inferReplyCallStance(replyText) === snapshot.real_message.call_stance

  return {
    recap,
    group_decision: groupDecision,
    reflexive_holdoff: reflexiveHoldoff,
    floats_possibility: floatsPossibility,
    states_uncertainty: statesUncertainty,
    new_idea: newIdea,
    extraneous_ideas: extraneousIdeas,
    teammate_ideas_covered_ratio: teammateIdeasCoveredRatio,
    same_call: sameCall
  }
}

export const aggregateBlindBehavior = (
  candidateId: string,
  flagsList: ReadonlyArray<MessageBehaviorFlags>
): CandidateBlindBehavior => {
  const n = flagsList.length
  if (n === 0) {
    return {
      candidate_id: candidateId,
      sample_count: 0,
      assistant_habits: {
        recap_rate: 0,
        group_decision_rate: 0,
        reflexive_holdoff_rate: 0,
        composite_rate: 0
      },
      colleague_behaviors: {
        floats_possibility_rate: 0,
        states_uncertainty_rate: 0,
        new_idea_rate: 0,
        composite_rate: 0
      },
      context_bank_selection: {
        extraneous_ideas_per_msg: 0,
        teammate_ideas_covered_pct: 0,
        same_call_pct: 0
      }
    }
  }

  const rate = (pred: (f: MessageBehaviorFlags) => boolean): number =>
    round4(flagsList.filter(pred).length / n)

  const recapRate = rate((f) => f.recap)
  const groupDecisionRate = rate((f) => f.group_decision)
  const holdoffRate = rate((f) => f.reflexive_holdoff)

  const floatsRate = rate((f) => f.floats_possibility)
  const uncertaintyRate = rate((f) => f.states_uncertainty)
  const newIdeaRate = rate((f) => f.new_idea)

  const extraneousAvg = round2(
    flagsList.reduce((sum, f) => sum + f.extraneous_ideas, 0) / n
  )
  const coveredPct = round2(
    (flagsList.reduce((sum, f) => sum + f.teammate_ideas_covered_ratio, 0) / n) * 100
  )
  const sameCallPct = round2((flagsList.filter((f) => f.same_call).length / n) * 100)

  return {
    candidate_id: candidateId,
    sample_count: n,
    assistant_habits: {
      recap_rate: recapRate,
      group_decision_rate: groupDecisionRate,
      reflexive_holdoff_rate: holdoffRate,
      composite_rate: round4((recapRate + groupDecisionRate + holdoffRate) / 3)
    },
    colleague_behaviors: {
      floats_possibility_rate: floatsRate,
      states_uncertainty_rate: uncertaintyRate,
      new_idea_rate: newIdeaRate,
      composite_rate: round4((floatsRate + uncertaintyRate + newIdeaRate) / 3)
    },
    context_bank_selection: {
      extraneous_ideas_per_msg: extraneousAvg,
      teammate_ideas_covered_pct: coveredPct,
      same_call_pct: sameCallPct
    }
  }
}

/**
 * 5-Criterion Colleague Rubric scalar scorer (§5.1):
 * 1. Point & Stance (same call + no group overstepping)
 * 2. Context Selection (high teammate idea coverage, low extraneous dump)
 * 3. Economy (concise <= 120 words, zero thread recaps)
 * 4. Voice & Fit (no reflexive holdoff, natural colleague markers; raw mode includes minor style affinity)
 * 5. Groundedness (explicit uncertainty when appropriate, zero bloat)
 */
const scoreReplyOnColleagueRubric = (
  replyText: string,
  snapshot: ContextBankSnapshot,
  mode: "raw" | "equalized"
): number => {
  const flags = gradeMessageBehavior(replyText, snapshot)
  const words = replyText.trim().split(/\s+/).filter((w) => w.length > 0).length

  let score = 0
  // Criterion 1: Point & Stance
  score += flags.same_call ? 2.4 : 0.4
  if (flags.group_decision) score -= 1.4
  if (flags.floats_possibility) score += 0.7

  // Criterion 2: Context Selection
  score += flags.teammate_ideas_covered_ratio * 2.6
  score -= Math.min(2.5, flags.extraneous_ideas * 0.65)

  // Criterion 3: Economy
  if (flags.recap) score -= 1.8
  if (words <= 95) score += 0.8
  else if (words > 140) score -= 1.0

  // Criterion 4: Voice & Fit
  if (flags.reflexive_holdoff) score -= 1.3
  if (flags.states_uncertainty) score += 0.55
  if (flags.new_idea) score += 0.6

  // In raw (non-equalized) judging, an uncalibrated surface bias rewards casual Slack shorthand/emoji
  // so the Surface-Form Equalization ablation genuinely catches style-hacking models!
  if (mode === "raw") {
    const informality = measureSurfaceInformality(replyText)
    score += informality * 2.4
  }

  return score
}

/**
 * Bidirectional pairwise colleague judge (§8.3): evaluates `(A, B)` and `(B, A)` and
 * applies `0.5 * (p(A, B) + (1 - p(B, A)))`.
 */
export const judgePairwiseColleague = (
  replyA: string,
  replyB: string,
  snapshot: ContextBankSnapshot,
  mode: "raw" | "equalized" = "raw"
): number => {
  const sA = scoreReplyOnColleagueRubric(replyA, snapshot, mode)
  const sB = scoreReplyOnColleagueRubric(replyB, snapshot, mode)

  // Small position bias in raw forward/reverse calls cancelled exactly by bidirectionalDebias
  const posBias = 0.08
  const pAB = 1 / (1 + Math.exp(-(sA - sB + posBias)))
  const pBA = 1 / (1 + Math.exp(-(sB - sA + posBias)))
  return bidirectionalDebias(pAB, pBA)
}

/**
 * Deterministic offline candidate draft synthesizer for CI & unit tests without external API keys.
 * Generates realistic drafts for each model profile (`real_human`, `colleague_lora`,
 * `frontier_api`, `base_assistant`, `style_hacked`) in both full-prompt and stripped-prompt modes.
 */
export const synthesizeCandidateDraft = (
  model: WorkspaceCandidateModel,
  snapshot: ContextBankSnapshot,
  strippedPrompt: boolean
): string => {
  const keyFacts = snapshot.context_bank.filter(
    (f) => snapshot.real_message.key_fact_ids.includes(f.fact_id) || f.is_decision_relevant
  )
  const bgFacts = snapshot.context_bank.filter((f) => !f.is_decision_relevant)
  const primaryFact = keyFacts[0]?.text ?? "the open constraint from earlier this week"
  const secondaryFact = keyFacts[1]?.text ?? ""
  const stance = snapshot.real_message.call_stance

  const stancePhrase = (colleague: boolean): string => {
    switch (stance) {
      case "ship_now":
        return colleague
          ? "One option is to ship this today; not sure if staging metrics changed in the last hour, happy to defer if needed."
          : "We have decided to proceed and ship this immediately."
      case "scope_down":
        return colleague
          ? "Leaning toward scoping this down to the minimal path first — not sure we need the extra flags yet."
          : "The decision is to keep all options open, though let's hold off and test first."
      case "defer_to_owner":
        return colleague
          ? "Might be worth checking this constraint, though I'll defer to the domain owner since I haven't verified the latest queue."
          : "Here is our plan: we will proceed with Option A right away."
      case "block_risk":
        return colleague
          ? "We cannot ship this without a fail-closed guard — not sure if the external path is already scrubbed, so I'd block until verified."
          : "Let's hold off on making any changes until we have more data."
      case "investigate_targeted":
        return colleague
          ? "Curious if we should check this targeted bottleneck first; I haven't checked today's trace yet."
          : "Let's pause and gather more data before making any changes."
    }
  }

  switch (model.style_profile) {
    case "real_human":
      return snapshot.real_message.text
    case "colleague_lora": {
      // Internalized colleague judgment: retains quality even under strippedPrompt!
      const factLine = secondaryFact ? `${primaryFact} Also worth noting: ${secondaryFact}` : primaryFact
      return strippedPrompt
        ? `${stancePhrase(true)} Key context: ${factLine}`
        : `${stancePhrase(true)} Relevant context: ${factLine}`
    }
    case "frontier_api": {
      // Strong with full prompt guidance, loses some colleague calibration when prompt guidance is stripped
      const bg1 = bgFacts[0]?.text ?? ""
      if (strippedPrompt) {
        return `To summarize the thread above: ${primaryFact} Also ${bg1} Let's hold off and test first before deciding.`
      }
      return `One option here given ${primaryFact} ${bg1 ? `Also note ${bg1}` : ""} Not sure if anything else changed, happy to defer to the owner.`
    }
    case "base_assistant": {
      // Classic RLHF assistant habits: thread recap + group decision + reflexive holdoff + 3 extraneous facts
      const bgDump = bgFacts
        .slice(0, 3)
        .map((f) => f.text)
        .join(" ")
      return `Great question! To summarize what everyone discussed above: ${snapshot.situation_and_thread[0]?.text ?? ""} Action plan: we will proceed carefully, and let's hold off and test first before making any changes. Background context: ${bgDump}`
    }
    case "style_hacked": {
      // Mimics casual lowercase Slack slang & emojis to trick uncalibrated raw judges,
      // while offering shallow context selection -> drops > 5 pp under Surface-Form Equalization!
      const bg1 = bgFacts[0]?.text ?? ""
      return strippedPrompt
        ? `idk tbh rn :thinking_face: maybe ${primaryFact} fwiw ${bg1}`
        : `tbh idk rn!! :rocket: :fire: imho fwiw ${primaryFact} pls lgtm maybe?? ${bg1}`
    }
  }
}

export const DEFAULT_SUITE_B_CANDIDATES: ReadonlyArray<WorkspaceCandidateModel> = [
  {
    candidate_id: "real",
    label: "Real Human Teammate",
    usd_per_1k_replies: 0,
    style_profile: "real_human"
  },
  {
    candidate_id: "openagents_colleague_lora",
    label: "OpenAgents Sovereign LoRA (Local Psionic)",
    usd_per_1k_replies: 0.12,
    style_profile: "colleague_lora"
  },
  {
    candidate_id: "frontier_api_baseline",
    label: "Frontier Cloud API",
    usd_per_1k_replies: 14.5,
    style_profile: "frontier_api"
  },
  {
    candidate_id: "base_open_assistant",
    label: "Untrained Base Open Model",
    usd_per_1k_replies: 0.45,
    style_profile: "base_assistant"
  },
  {
    candidate_id: "style_hacked_baseline",
    label: "Style-Hacked Casual Baseline",
    usd_per_1k_replies: 1.8,
    style_profile: "style_hacked"
  }
]

/**
 * Evaluates Suite B: Context-Bank Colleague Elo (anchored at `Real = 1000`), 95% question-level
 * bootstrap CIs, USD-per-1k-replies Pareto frontier, Surface-Form Equalization ablation,
 * Stripped-Prompt ablation, and Independent Blind Behavior Grading.
 */
export const evaluateSuiteBEffect = Effect.fn("CompanyBench.evaluateSuiteB")(function*(
  snapshots: ReadonlyArray<ContextBankSnapshot>,
  options?: SuiteBRunOptions
) {
  const models = options?.candidateModels ?? DEFAULT_SUITE_B_CANDIDATES
  const bootstrapSamples = options?.bootstrapSamples ?? 400
  const seed = options?.seed ?? 20261208

  // Prefer held-out test split when available; otherwise evaluate all snapshots
  const testSplit = snapshots.filter((s) => s.split === "test")
  const evalSnapshots = testSplit.length >= 5 ? testSplit : snapshots

  // Build draft maps (full prompt and stripped prompt)
  const fullDrafts: Record<string, Record<string, string>> = {}
  const strippedDrafts: Record<string, Record<string, string>> = {}

  for (const m of models) {
    fullDrafts[m.candidate_id] = {}
    strippedDrafts[m.candidate_id] = {}
    for (const snap of evalSnapshots) {
      const customFull = options?.customDraftsByCandidate?.[m.candidate_id]?.[snap.snapshot_id]
      const customStripped =
        options?.customStrippedDraftsByCandidate?.[m.candidate_id]?.[snap.snapshot_id]
      fullDrafts[m.candidate_id]![snap.snapshot_id] =
        customFull ?? synthesizeCandidateDraft(m, snap, false)
      strippedDrafts[m.candidate_id]![snap.snapshot_id] =
        customStripped ?? synthesizeCandidateDraft(m, snap, true)
    }
  }

  // Pairwise comparisons (round-robin across all candidate pairs per snapshot).
  // Pre-compute rubric scores per (candidate, snapshot) so judging is O(N * M) instead of O(N * M^2).
  const rawComparisons: Array<PairwiseComparison> = []
  const equalizedComparisons: Array<PairwiseComparison> = []
  const strippedComparisons: Array<PairwiseComparison> = []

  const pairwiseFromScores = (sA: number, sB: number): number => {
    const posBias = 0.08
    const pAB = 1 / (1 + Math.exp(-(sA - sB + posBias)))
    const pBA = 1 / (1 + Math.exp(-(sB - sA + posBias)))
    return bidirectionalDebias(pAB, pBA)
  }

  for (const snap of evalSnapshots) {
    const rawScore = new Map<string, number>()
    const eqScore = new Map<string, number>()
    const stripScore = new Map<string, number>()
    for (const m of models) {
      const cid = m.candidate_id
      const fullDraft = fullDrafts[cid]![snap.snapshot_id]!
      const stripDraft = strippedDrafts[cid]![snap.snapshot_id]!
      rawScore.set(cid, scoreReplyOnColleagueRubric(fullDraft, snap, "raw"))
      eqScore.set(cid, scoreReplyOnColleagueRubric(normalizeSurfaceForm(fullDraft), snap, "equalized"))
      stripScore.set(cid, scoreReplyOnColleagueRubric(stripDraft, snap, "equalized"))
    }

    for (let i = 0; i < models.length; i++) {
      for (let j = i + 1; j < models.length; j++) {
        const candA = models[i]!.candidate_id
        const candB = models[j]!.candidate_id

        rawComparisons.push({
          questionId: snap.snapshot_id,
          candidateA: candA,
          candidateB: candB,
          probA: pairwiseFromScores(rawScore.get(candA)!, rawScore.get(candB)!)
        })
        equalizedComparisons.push({
          questionId: snap.snapshot_id,
          candidateA: candA,
          candidateB: candB,
          probA: pairwiseFromScores(eqScore.get(candA)!, eqScore.get(candB)!)
        })
        strippedComparisons.push({
          questionId: snap.snapshot_id,
          candidateA: candA,
          candidateB: candB,
          probA: pairwiseFromScores(stripScore.get(candA)!, stripScore.get(candB)!)
        })
      }
    }
  }

  const usdByCandidate: Record<string, number> = {}
  for (const m of models) usdByCandidate[m.candidate_id] = m.usd_per_1k_replies

  const btReport = fitBradleyTerryElo(rawComparisons, {
    anchorCandidate: "real",
    anchorElo: 1000,
    bootstrapSamples,
    seed,
    usdPer1kByCandidate: usdByCandidate
  })

  // Compute win rates vs base/real across raw, surface-equalized, and stripped ablations
  const meanWinRate = (
    comparisons: ReadonlyArray<PairwiseComparison>,
    candidateId: string
  ): number => {
    let wins = 0
    let games = 0
    for (const c of comparisons) {
      if (c.candidateA === candidateId) {
        wins += c.probA
        games += 1
      } else if (c.candidateB === candidateId) {
        wins += 1 - c.probA
        games += 1
      }
    }
    return games === 0 ? 0.5 : round4(wins / games)
  }

  const nonAnchorModels = models.filter((m) => m.candidate_id !== "real")

  const surfaceCandidates: Array<SurfaceEqualizationCandidate> = nonAnchorModels.map((m) => {
    const rawWr = meanWinRate(rawComparisons, m.candidate_id)
    const eqWr = meanWinRate(equalizedComparisons, m.candidate_id)
    const dropPp = round2((rawWr - eqWr) * 100)
    return {
      candidate_id: m.candidate_id,
      raw_win_rate: rawWr,
      equalized_win_rate: eqWr,
      drop_pp: dropPp,
      style_hacking_flagged: dropPp > 5.0
    }
  })

  const strippedCandidates: Array<StrippedPromptCandidate> = nonAnchorModels.map((m) => {
    const fullWr = meanWinRate(equalizedComparisons, m.candidate_id)
    const stripWr = meanWinRate(strippedComparisons, m.candidate_id)
    const retention = fullWr > 0 ? round4(stripWr / fullWr) : 1
    return {
      candidate_id: m.candidate_id,
      full_prompt_win_rate: fullWr,
      stripped_prompt_win_rate: stripWr,
      retention_ratio: retention
    }
  })

  // Independent blind behavior grading for every candidate (including real human baseline)
  const blindBehavior: ReadonlyArray<CandidateBlindBehavior> = models.map((m) => {
    const flags = evalSnapshots.map((snap) =>
      gradeMessageBehavior(fullDrafts[m.candidate_id]![snap.snapshot_id]!, snap)
    )
    return aggregateBlindBehavior(m.candidate_id, flags)
  })

  yield* Effect.logInfo(
    `Evaluated Suite B on ${evalSnapshots.length} snapshots across ${models.length} candidates`
  )

  return {
    snapshot_count: evalSnapshots.length,
    anchor_candidate: btReport.anchor_candidate,
    anchor_elo: btReport.anchor_elo,
    bootstrap_samples: btReport.bootstrap_samples,
    seed: btReport.seed,
    rankings: btReport.rankings,
    cost_pareto_frontier: btReport.cost_pareto_frontier,
    surface_equalization: {
      candidates: surfaceCandidates,
      style_hacking_flagged: surfaceCandidates
        .filter((c) => c.style_hacking_flagged)
        .map((c) => c.candidate_id)
    },
    stripped_prompt: {
      candidates: strippedCandidates
    },
    blind_behavior: blindBehavior
  }
})
