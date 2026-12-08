import { Context, Effect, Layer, Ref } from "effect"
import { rankMemoryFacts, tokenizeMemoryQuery } from "../../../packages/shared/src/memory-ledger.ts"
import {
  type AuthorshipQuestion,
  CompanyBenchError,
  type MentionBucket,
  type MentionsQuestion,
  type ReplayQuestion,
  type ReplyMatchingQuestion,
  type SuiteAHarnessMetrics,
  type WorkspaceExport,
  type WorkspaceMessage
} from "./types.ts"

export interface ChronologicalSearchResult {
  readonly message: WorkspaceMessage
  readonly score: number
}

export interface SuiteAAnswerReceipt {
  readonly question_id: string
  readonly kind: ReplayQuestion["kind"]
  readonly mention_bucket?: MentionBucket | undefined
  readonly correct: boolean
  readonly predicted: string | Readonly<Record<string, string>>
  readonly tool_calls: number
  readonly future_leakage_violations: number
}

export interface SimpleSearchHarnessApi {
  readonly harnessId: string
  readonly searchMessages: (
    query: string,
    cutoffTs: number,
    limit?: number
  ) => Effect.Effect<ReadonlyArray<ChronologicalSearchResult>, CompanyBenchError>
  readonly readChannelHistory: (
    channelId: string,
    cutoffTs: number,
    limit?: number
  ) => Effect.Effect<ReadonlyArray<WorkspaceMessage>, CompanyBenchError>
  readonly answerQuestion: (
    question: ReplayQuestion
  ) => Effect.Effect<SuiteAAnswerReceipt, CompanyBenchError>
  readonly evaluateSuiteA: (
    questions: ReadonlyArray<ReplayQuestion>
  ) => Effect.Effect<
    {
      readonly metrics: SuiteAHarnessMetrics
      readonly receipts: ReadonlyArray<SuiteAAnswerReceipt>
    },
    CompanyBenchError
  >
}

export class SimpleSearchHarness extends Context.Service<
  SimpleSearchHarness,
  SimpleSearchHarnessApi
>()("openagents/company-agent-bench/SimpleSearchHarness") {}

const round4 = (n: number): number => Math.round(n * 10_000) / 10_000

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
  "teammate",
  "masked",
  "mention"
])

export const extractContentTokens = (text: string): ReadonlyArray<string> =>
  tokenizeMemoryQuery(text).filter((t) => t.length >= 3 && !STOPWORDS.has(t))

/**
 * Generates all permutations of an array (bounded to length <= 4 -> max 24 permutations)
 * for exact maximum-weight 1-to-1 ReplyMatching assignment.
 */
export const solveOptimalAssignment = (
  replyIds: ReadonlyArray<string>,
  candidates: ReadonlyArray<string>,
  scoreMatrix: Readonly<Record<string, Readonly<Record<string, number>>>>
): Readonly<Record<string, string>> => {
  const k = replyIds.length
  let bestScore = -Infinity
  let bestPerm: ReadonlyArray<string> = candidates.slice(0, k)

  const used = new Array<boolean>(candidates.length).fill(false)
  const current: Array<string> = []

  const dfs = (depth: number, runningScore: number): void => {
    if (depth === k) {
      if (runningScore > bestScore) {
        bestScore = runningScore
        bestPerm = [...current]
      }
      return
    }
    const rid = replyIds[depth]!
    const row = scoreMatrix[rid] ?? {}
    for (let i = 0; i < candidates.length; i++) {
      if (used[i]) continue
      const cand = candidates[i]!
      used[i] = true
      current.push(cand)
      dfs(depth + 1, runningScore + (row[cand] ?? 0))
      current.pop()
      used[i] = false
    }
  }

  dfs(0, 0)
  const mapping: Record<string, string> = {}
  for (let i = 0; i < k; i++) {
    mapping[replyIds[i]!] = bestPerm[i] ?? candidates[i]!
  }
  return mapping
}

export const aggregateSuiteAMetrics = (
  harnessId: string,
  receipts: ReadonlyArray<SuiteAAnswerReceipt>
): SuiteAHarnessMetrics => {
  const total = receipts.length
  const accOf = (items: ReadonlyArray<SuiteAAnswerReceipt>): number =>
    items.length === 0 ? 1 : round4(items.filter((r) => r.correct).length / items.length)

  const auth = receipts.filter((r) => r.kind === "authorship")
  const mnt = receipts.filter((r) => r.kind === "mentions")
  const rm = receipts.filter((r) => r.kind === "reply_matching")

  const mntOwnership = mnt.filter((r) => r.mention_bucket === "ownership_expertise")
  const mntCurrent = mnt.filter((r) => r.mention_bucket === "current_involvement")
  const mntPerspective = mnt.filter((r) => r.mention_bucket === "perspective_collaboration")

  const futureLeakage = receipts.reduce((sum, r) => sum + r.future_leakage_violations, 0)
  const avgToolCalls =
    total === 0 ? 0 : round4(receipts.reduce((sum, r) => sum + r.tool_calls, 0) / total)

  return {
    harness_id: harnessId,
    overall_acc: accOf(receipts),
    authorship_acc: accOf(auth),
    mentions_acc: accOf(mnt),
    reply_matching_acc: accOf(rm),
    mentions_by_bucket_acc: {
      ownership_expertise: accOf(mntOwnership),
      current_involvement: accOf(mntCurrent),
      perspective_collaboration: accOf(mntPerspective)
    },
    future_leakage_violations: futureLeakage,
    avg_tool_calls: avgToolCalls,
    total_questions: total
  }
}

/**
 * Canonical baseline: chronological search + read tools ONLY, with physical temporal cutoff
 * enforcement (`ts < cutoffTs` — future messages cannot be returned or inspected).
 */
export const makeSimpleSearchHarnessLayer = (
  workspace: WorkspaceExport
): Layer.Layer<SimpleSearchHarness> =>
  Layer.effect(
    SimpleSearchHarness,
    Effect.gen(function*() {
      const sortedMessages = [...workspace.messages].sort((a, b) => a.ts - b.ts)
      const leakageCounter = yield* Ref.make(0)

      // Physical temporal boundary: strictly ts < cutoffTs
      const getVisibleMessages = (cutoffTs: number): ReadonlyArray<WorkspaceMessage> =>
        sortedMessages.filter((m) => m.ts < cutoffTs)

      const verifyNoFutureLeak = (
        msgs: ReadonlyArray<WorkspaceMessage>,
        cutoffTs: number
      ): Effect.Effect<void, CompanyBenchError> =>
        Effect.gen(function*() {
          const leaked = msgs.filter((m) => m.ts >= cutoffTs)
          if (leaked.length > 0) {
            yield* Ref.update(leakageCounter, (c) => c + leaked.length)
            return yield* Effect.fail(
              new CompanyBenchError({
                code: "temporal_cutoff_violation",
                message: `SimpleSearchHarness leaked ${leaked.length} messages at/after cutoff ${cutoffTs}`
              })
            )
          }
        })

      const searchMessages = Effect.fn("SimpleSearchHarness.searchMessages")(function*(
        query: string,
        cutoffTs: number,
        limit = 30
      ) {
        const visible = getVisibleMessages(cutoffTs)
        yield* verifyNoFutureLeak(visible, cutoffTs)

        const searchable = visible.map((m) => ({
          key: m.channel_id,
          text: m.text,
          updatedMs: m.ts,
          message: m
        }))
        const ranked = rankMemoryFacts(searchable, query, limit)
        return ranked.map((r) => ({ message: r.fact.message, score: r.score }))
      })

      const readChannelHistory = Effect.fn("SimpleSearchHarness.readChannelHistory")(function*(
        channelId: string,
        cutoffTs: number,
        limit = 30
      ) {
        const visible = getVisibleMessages(cutoffTs).filter((m) => m.channel_id === channelId)
        yield* verifyNoFutureLeak(visible, cutoffTs)
        return visible.slice(-Math.max(1, limit))
      })

      const scoreCandidatesChronologically = Effect.fn(
        "SimpleSearchHarness.scoreCandidatesChronologically"
      )(function*(
        queryText: string,
        channelId: string,
        cutoffTs: number,
        candidates: ReadonlyArray<string>
      ) {
        const searchHits = yield* searchMessages(queryText, cutoffTs, 35)
        const channelHist = yield* readChannelHistory(channelId, cutoffTs, 30)

        const scores: Record<string, number> = {}
        for (const c of candidates) scores[c] = 0

        // Lexical BM25 match weight
        for (const hit of searchHits) {
          const author = hit.message.author_id
          if (scores[author] !== undefined) {
            scores[author] = scores[author]! + hit.score
          }
        }

        // Channel participation prior (recency-weighted)
        const histLen = Math.max(1, channelHist.length)
        channelHist.forEach((m, idx) => {
          if (scores[m.author_id] !== undefined) {
            scores[m.author_id] = scores[m.author_id]! + 0.35 * ((idx + 1) / histLen)
          }
        })

        return { scores, toolCalls: 2 }
      })

      const answerAuthorship = Effect.fn("SimpleSearchHarness.answerAuthorship")(function*(
        q: AuthorshipQuestion
      ) {
        const { scores, toolCalls } = yield* scoreCandidatesChronologically(
          q.normalized_message,
          q.channel_id,
          q.target_ts,
          q.candidates
        )
        const sorted = [...q.candidates].sort(
          (a, b) => (scores[b] ?? 0) - (scores[a] ?? 0) || a.localeCompare(b)
        )
        const predicted = sorted[0] ?? q.candidates[0]!
        return {
          question_id: q.question_id,
          kind: "authorship" as const,
          correct: predicted === q.ground_truth_author_id,
          predicted,
          tool_calls: toolCalls,
          future_leakage_violations: 0
        }
      })

      const answerMentions = Effect.fn("SimpleSearchHarness.answerMentions")(function*(
        q: MentionsQuestion
      ) {
        const queryTokens = extractContentTokens(q.masked_message).join(" ")
        const { scores, toolCalls } = yield* scoreCandidatesChronologically(
          queryTokens || q.masked_message,
          q.channel_id,
          q.target_ts,
          q.candidates
        )

        // Prior thread participation boost (direct chronological thread reading)
        q.prior_thread_messages.forEach((m, idx) => {
          if (scores[m.author_id] !== undefined) {
            scores[m.author_id] = scores[m.author_id]! + 2.5 + idx * 0.25
          }
        })

        const sorted = [...q.candidates].sort(
          (a, b) => (scores[b] ?? 0) - (scores[a] ?? 0) || a.localeCompare(b)
        )
        const predicted = sorted[0] ?? q.candidates[0]!
        return {
          question_id: q.question_id,
          kind: "mentions" as const,
          mention_bucket: q.mention_bucket,
          correct: predicted === q.ground_truth_mentioned_id,
          predicted,
          tool_calls: toolCalls + 1,
          future_leakage_violations: 0
        }
      })

      const answerReplyMatching = Effect.fn("SimpleSearchHarness.answerReplyMatching")(function*(
        q: ReplyMatchingQuestion
      ) {
        const matrix: Record<string, Record<string, number>> = {}
        let totalCalls = 0
        for (const reply of q.anonymized_replies) {
          const { scores, toolCalls } = yield* scoreCandidatesChronologically(
            reply.normalized_text,
            q.channel_id,
            q.target_ts,
            q.candidates
          )
          matrix[reply.reply_id] = scores
          totalCalls += toolCalls
        }
        const replyIds = q.anonymized_replies.map((r) => r.reply_id)
        const predicted = solveOptimalAssignment(replyIds, q.candidates, matrix)
        const allMatched = replyIds.every(
          (rid) => predicted[rid] === q.ground_truth_mapping[rid]
        )
        return {
          question_id: q.question_id,
          kind: "reply_matching" as const,
          correct: allMatched,
          predicted,
          tool_calls: totalCalls,
          future_leakage_violations: 0
        }
      })

      const answerQuestion = Effect.fn("SimpleSearchHarness.answerQuestion")(function*(
        question: ReplayQuestion
      ) {
        if (question.kind === "authorship") return yield* answerAuthorship(question)
        if (question.kind === "mentions") return yield* answerMentions(question)
        return yield* answerReplyMatching(question)
      })

      const evaluateSuiteA = Effect.fn("SimpleSearchHarness.evaluateSuiteA")(function*(
        questions: ReadonlyArray<ReplayQuestion>
      ) {
        const receipts = yield* Effect.forEach(questions, (q) => answerQuestion(q), {
          concurrency: 4
        })
        const metrics = aggregateSuiteAMetrics("simple_chronological_search", receipts)
        const leaks = yield* Ref.get(leakageCounter)
        return {
          metrics: { ...metrics, future_leakage_violations: leaks },
          receipts
        }
      })

      return {
        harnessId: "simple_chronological_search",
        searchMessages,
        readChannelHistory,
        answerQuestion,
        evaluateSuiteA
      }
    })
  )
