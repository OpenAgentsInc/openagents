// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path local transcript candidate miner, #14451 Wave F4)
/**
 * Self-Growing Local Transcript Candidate Miner (`packages/agent/src/q/fastpath/miner.ts`,
 * `FAST_PATH_RESPONSE_SPEC.md` §6).
 *
 * Scans local turn records for recurring high-TTFT, zero-tool, short-output turns,
 * clusters normalized prompts, synthesizes `mode: "shadow"` declarative `QFastPathRule`
 * candidates, and gates every candidate through `verifyFastPathRuleSet()`.
 */
import type { QFastPathMineCandidate, QFastPathRule } from "@openagentsinc/shared/agent-q-fastpath.ts"
import { verifyFastPathRuleSet } from "./antiHijackCorpus.ts"
import { hasUnwhitelistedActionVerb, normalizeFastPathPrompt } from "./normalizer.ts"

export interface FastPathMinableTurn {
  readonly prompt: string
  readonly reply: string
  readonly ttftMs: number
  readonly toolCallsCount: number
  readonly outputTokens?: number | undefined
}

export interface MineFastPathOptions {
  readonly minTtftMs?: number | undefined
  readonly minCount?: number | undefined
  readonly maxPromptChars?: number | undefined
  readonly maxOutputTokens?: number | undefined
  readonly existingRules?: ReadonlyArray<QFastPathRule> | undefined
}

const slugifyCluster = (normalized: string): string =>
  normalized
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42) || "cluster"

export const mineFastPathCandidates = (
  turns: ReadonlyArray<FastPathMinableTurn>,
  opts?: MineFastPathOptions
): ReadonlyArray<QFastPathMineCandidate> => {
  const minTtftMs = opts?.minTtftMs ?? 1_500
  const minCount = opts?.minCount ?? 2
  const maxPromptChars = opts?.maxPromptChars ?? 100
  const maxOutputTokens = opts?.maxOutputTokens ?? 40
  const existingRules = opts?.existingRules ?? []

  interface ClusterAcc {
    readonly key: string
    readonly prompts: Array<string>
    readonly replies: Array<string>
    totalTtftMs: number
    count: number
  }

  const clusters = new Map<string, ClusterAcc>()

  for (const turn of turns) {
    if (turn.toolCallsCount > 0) continue
    if (turn.ttftMs < minTtftMs) continue
    if (turn.outputTokens !== undefined && turn.outputTokens > maxOutputTokens) continue
    const trimmedReply = turn.reply.trim()
    if (trimmedReply.length === 0 || trimmedReply.length > 220) continue

    const norm = normalizeFastPathPrompt(turn.prompt)
    if (norm.rawCharCount === 0 || norm.rawCharCount > maxPromptChars) continue
    if (norm.wordCount === 0 || norm.wordCount > 10) continue
    if (norm.hasCodeOrPathSignal) continue
    if (hasUnwhitelistedActionVerb(norm)) continue

    const key = norm.normalizedText
    if (!key) continue
    const acc = clusters.get(key) ?? {
      key,
      prompts: [],
      replies: [],
      totalTtftMs: 0,
      count: 0
    }
    acc.count += 1
    acc.totalTtftMs += turn.ttftMs
    if (!acc.prompts.includes(turn.prompt.trim()) && acc.prompts.length < 6) {
      acc.prompts.push(turn.prompt.trim())
    }
    if (!acc.replies.includes(trimmedReply) && acc.replies.length < 3) {
      acc.replies.push(trimmedReply)
    }
    clusters.set(key, acc)
  }

  const candidates: Array<QFastPathMineCandidate> = []
  for (const acc of clusters.values()) {
    if (acc.count < minCount) continue
    const slug = slugifyCluster(acc.key)
    const suggestedRule: QFastPathRule = {
      id: `mined.phatic.${slug}`,
      version: 1,
      description: `Mined fast-path candidate from ${acc.count} recurring slow turns (${Math.round(acc.totalTtftMs / acc.count)}ms avg TTFT)`,
      tier: "reflex_canned",
      mode: "shadow",
      priority: 60,
      source: "mined",
      preconditions: {
        maxChars: Math.min(100, Math.max(40, acc.key.length + 24)),
        maxWords: Math.min(10, Math.max(4, acc.key.split(" ").length + 2)),
        turnScope: "idle_session_only",
        allowWhenActiveSubgoals: false,
        allowWhenTainted: true
      },
      matcher: {
        kind: "exact_phrases",
        phrases: [acc.key],
        allowTypoTolerance: true
      },
      lookup: {
        providerId: "none",
        timeoutMs: 0,
        fallbackBehavior: "render_without_lookup"
      },
      render: {
        variants: acc.replies.length > 0 ? acc.replies : ["Ready when you are."],
        rotation: "deterministic_cycle"
      },
      postReplyHint: "prewarm_snapshot_a",
      examples: {
        positive: acc.prompts.length > 0 ? acc.prompts : [acc.key],
        negative: [`${acc.key}, please fix the failing test in parser.ts`]
      }
    }

    const verify = verifyFastPathRuleSet([...existingRules, suggestedRule], {
      includeShadowAsActive: true
    })
    candidates.push({
      clusterKey: acc.key,
      sampleCount: acc.count,
      meanTtftMs: Math.round(acc.totalTtftMs / acc.count),
      samplePrompts: acc.prompts,
      suggestedRule,
      antiHijackPassed: verify.ok,
      antiHijackFailures: verify.failures
    })
  }

  return candidates.sort((a, b) => b.sampleCount * b.meanTtftMs - a.sampleCount * a.meanTtftMs)
}
