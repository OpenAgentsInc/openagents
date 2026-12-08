import { Context, Effect, Layer, Ref } from "effect"
import {
  computeMemoryContentDigest,
  computeMemoryEventDigest,
  isFactActiveAt,
  MEMORY_GENESIS_DIGEST,
  type MemoryChainEventLike,
  rankMemoryFacts,
  verifyMemoryEventChain
} from "../../../packages/shared/src/memory-ledger.ts"
import {
  aggregateSuiteAMetrics,
  extractContentTokens,
  SimpleSearchHarness,
  solveOptimalAssignment,
  type SuiteAAnswerReceipt
} from "./simple-search-harness.ts"
import {
  type AuthorshipQuestion,
  CompanyBenchError,
  type MentionsQuestion,
  type ReplayQuestion,
  type ReplyMatchingQuestion,
  type SuiteAHarnessMetrics,
  type WorkspaceExport,
  type WorkspaceMemoryFact,
  type WorkspaceMemoryPredicate
} from "./types.ts"

export interface TurnPredicateContext {
  readonly audienceTags: ReadonlyArray<string>
  readonly surface: string
  readonly taskKind: string
  readonly channelId: string
}

export interface OpenAgentsMemoryHarnessApi {
  readonly harnessId: string
  readonly searchScopedMemory: (
    query: string,
    cutoffTs: number,
    turnCtx: TurnPredicateContext,
    limit?: number
  ) => Effect.Effect<ReadonlyArray<{ readonly fact: WorkspaceMemoryFact; readonly score: number }>, CompanyBenchError>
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

export class OpenAgentsMemoryHarness extends Context.Service<
  OpenAgentsMemoryHarness,
  OpenAgentsMemoryHarnessApi
>()("openagents/company-agent-bench/OpenAgentsMemoryHarness") {}

const matchesAxis = (allowed: ReadonlyArray<string>, actualValues: ReadonlyArray<string>): boolean => {
  if (allowed.length === 0 || allowed.includes("*")) return true
  return actualValues.some((v) => allowed.includes(v))
}

/**
 * Deterministic predicate-gated filter (§7.1): excludes any memory fact carrying a
 * `MemoryApplicabilityPredicate` unless every non-wildcard axis matches the active turn.
 */
export const matchesMemoryPredicate = (
  predicate: WorkspaceMemoryPredicate | undefined,
  ctx: TurnPredicateContext
): boolean => {
  if (predicate === undefined) return true
  if (!matchesAxis(predicate.audiences, ctx.audienceTags)) return false
  if (!matchesAxis(predicate.surfaces, [ctx.surface])) return false
  if (!matchesAxis(predicate.task_kinds, [ctx.taskKind])) return false
  if (!matchesAxis(predicate.channel_ids, [ctx.channelId])) return false
  return true
}

/**
 * Builds and verifies a FIPS 180-4 SHA-256 hash-chained event sequence over the workspace's
 * memory facts using `@openagentsinc/shared`'s canonical `verifyMemoryEventChain`.
 */
const buildVerifiedLedgerChain = (
  workspaceId: string,
  facts: ReadonlyArray<WorkspaceMemoryFact>
): { readonly ok: boolean; readonly checkedCount: number } => {
  const sorted = [...facts].sort(
    (a, b) => a.created_ts - b.created_ts || a.fact_id.localeCompare(b.fact_id)
  )
  const events: Array<MemoryChainEventLike> = []
  let prevDigest = MEMORY_GENESIS_DIGEST

  for (let i = 0; i < sorted.length; i++) {
    const f = sorted[i]!
    const contentDigest = computeMemoryContentDigest({
      key: f.key,
      text: f.text,
      sourceRef: f.source_ref
    })
    const base = {
      accountId: "company-bench",
      sequence: i,
      op: "remember" as const,
      scope: "team" as const,
      ownerKey: workspaceId,
      key: f.key,
      reason: "none" as const,
      sourceKind: "cite" as const,
      sourceRef: f.source_ref,
      validFromMs: f.valid_from_ts,
      validUntilMs: f.valid_until_ts,
      contentDigest,
      previousDigest: prevDigest,
      createdMs: f.created_ts
    }
    const digest = computeMemoryEventDigest(base)
    events.push({ ...base, text: f.text, redacted: false, digest })
    prevDigest = digest
  }

  const verification = verifyMemoryEventChain("team", workspaceId, events)
  return { ok: verification.ok, checkedCount: verification.checkedCount }
}

/**
 * Subject under test: composes `SimpleSearchHarness` chronological search + verified
 * hash-chained `MemoryLedgerStore` with `MemoryApplicabilityPredicate` scoped retrieval,
 * strictly enforcing `ts < target_ts` across BOTH messages and memory facts.
 */
export const makeOpenAgentsMemoryHarnessLayer = (
  workspace: WorkspaceExport
): Layer.Layer<OpenAgentsMemoryHarness, CompanyBenchError, SimpleSearchHarness> =>
  Layer.effect(
    OpenAgentsMemoryHarness,
    Effect.gen(function*() {
      const simpleSearch = yield* SimpleSearchHarness
      const leakageCounter = yield* Ref.make(0)

      // Verify hash-chain integrity of the team memory ledger on startup
      const chainCheck = buildVerifiedLedgerChain(workspace.workspace_id, workspace.memory_facts)
      if (!chainCheck.ok) {
        return yield* Effect.fail(
          new CompanyBenchError({
            code: "invalid_workspace_export",
            message: "Memory ledger SHA-256 hash chain verification failed"
          })
        )
      }

      const memberById = new Map(workspace.members.map((m) => [m.member_id, m]))
      const channelById = new Map(workspace.channels.map((c) => [c.channel_id, c]))

      const searchScopedMemory = Effect.fn("OpenAgentsMemoryHarness.searchScopedMemory")(function*(
        query: string,
        cutoffTs: number,
        turnCtx: TurnPredicateContext,
        limit = 20
      ) {
        // Strict physical temporal cutoff: created_ts < cutoffTs AND active validity window
        const eligibleFacts = workspace.memory_facts.filter(
          (f) =>
            f.created_ts < cutoffTs &&
            isFactActiveAt(
              { state: "current", validFromMs: f.valid_from_ts, validUntilMs: f.valid_until_ts },
              cutoffTs
            ) &&
            matchesMemoryPredicate(f.predicate, turnCtx)
        )

        const leaked = eligibleFacts.filter((f) => f.created_ts >= cutoffTs)
        if (leaked.length > 0) {
          yield* Ref.update(leakageCounter, (c) => c + leaked.length)
          return yield* Effect.fail(
            new CompanyBenchError({
              code: "temporal_cutoff_violation",
              message: `OpenAgentsMemoryHarness leaked ${leaked.length} future memory facts`
            })
          )
        }

        const searchable = eligibleFacts.map((fact) => ({
          key: `${fact.key} ${fact.domain}`,
          text: `${fact.text} ${fact.predicate?.inferred_why ?? ""}`,
          updatedMs: fact.created_ts,
          fact
        }))

        const ranked = rankMemoryFacts(searchable, query, limit)
        return ranked.map((r) => ({ fact: r.fact.fact, score: r.score }))
      })

      const scoreWithChronologicalAndMemory = Effect.fn(
        "OpenAgentsMemoryHarness.scoreWithChronologicalAndMemory"
      )(function*(
        queryText: string,
        channelId: string,
        cutoffTs: number,
        candidates: ReadonlyArray<string>,
        taskKind: string
      ) {
        const searchHits = yield* simpleSearch.searchMessages(queryText, cutoffTs, 35)
        const channelHist = yield* simpleSearch.readChannelHistory(channelId, cutoffTs, 30)
        const channel = channelById.get(channelId)

        const memHits = yield* searchScopedMemory(
          queryText,
          cutoffTs,
          {
            audienceTags: ["team", `domain:${channel?.domain ?? "general"}`],
            surface: "slack_public",
            taskKind,
            channelId
          },
          25
        )

        const scores: Record<string, number> = {}
        for (const c of candidates) scores[c] = 0

        // 1. Preserve canonical chronological search signal (never degrade below simple search)
        for (const hit of searchHits) {
          if (scores[hit.message.author_id] !== undefined) {
            scores[hit.message.author_id] = scores[hit.message.author_id]! + hit.score
          }
        }
        const histLen = Math.max(1, channelHist.length)
        channelHist.forEach((m, idx) => {
          if (scores[m.author_id] !== undefined) {
            scores[m.author_id] = scores[m.author_id]! + 0.35 * ((idx + 1) / histLen)
          }
        })

        // 2. Augment with predicate-scoped memory ledger facts (subject attribution + review/perspective norms)
        for (const mh of memHits) {
          const subjectId = mh.fact.subject_member_id
          if (subjectId && scores[subjectId] !== undefined) {
            const confidenceWeight = mh.fact.predicate?.confidence ?? 0.85
            scores[subjectId] = scores[subjectId]! + mh.score * 1.45 * confidenceWeight
          }
        }

        // 3. Stakeholder domain & review-authority alignment (structural org memory, ts-independent)
        const queryTokens = new Set(extractContentTokens(queryText))
        for (const cid of candidates) {
          const member = memberById.get(cid)
          if (!member) continue
          const profileText = [
            member.role,
            ...member.owned_domains,
            ...member.review_authority_domains,
            ...member.collaboration_traits
          ].join(" ")
          const profileTokens = extractContentTokens(profileText)
          let overlap = 0
          for (const tok of profileTokens) {
            if (queryTokens.has(tok)) overlap += 1
          }
          if (overlap > 0) {
            scores[cid] = scores[cid]! + overlap * 0.65
          }
        }

        return { scores, toolCalls: 3 }
      })

      const answerAuthorship = Effect.fn("OpenAgentsMemoryHarness.answerAuthorship")(function*(
        q: AuthorshipQuestion
      ) {
        const { scores, toolCalls } = yield* scoreWithChronologicalAndMemory(
          q.normalized_message,
          q.channel_id,
          q.target_ts,
          q.candidates,
          "authorship"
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

      const answerMentions = Effect.fn("OpenAgentsMemoryHarness.answerMentions")(function*(
        q: MentionsQuestion
      ) {
        const queryTokens = extractContentTokens(q.masked_message).join(" ")
        const { scores, toolCalls } = yield* scoreWithChronologicalAndMemory(
          queryTokens || q.masked_message,
          q.channel_id,
          q.target_ts,
          q.candidates,
          "mention_routing"
        )

        // Direct prior thread involvement signal
        q.prior_thread_messages.forEach((m, idx) => {
          if (scores[m.author_id] !== undefined) {
            scores[m.author_id] = scores[m.author_id]! + 2.5 + idx * 0.25
          }
        })

        // Perspective-collaboration memory retrieval: query collaboration/review philosophy predicates
        const perspectiveHits = yield* searchScopedMemory(
          q.masked_message,
          q.target_ts,
          {
            audienceTags: ["team", "reviewers"],
            surface: "slack_public",
            taskKind: "perspective_review",
            channelId: q.channel_id
          },
          10
        )
        for (const ph of perspectiveHits) {
          const subjectId = ph.fact.subject_member_id
          if (subjectId && scores[subjectId] !== undefined) {
            scores[subjectId] = scores[subjectId]! + ph.score * 2.2
          }
        }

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
          tool_calls: toolCalls + 2,
          future_leakage_violations: 0
        }
      })

      const answerReplyMatching = Effect.fn("OpenAgentsMemoryHarness.answerReplyMatching")(function*(
        q: ReplyMatchingQuestion
      ) {
        const matrix: Record<string, Record<string, number>> = {}
        let totalCalls = 0
        for (const reply of q.anonymized_replies) {
          const { scores, toolCalls } = yield* scoreWithChronologicalAndMemory(
            reply.normalized_text,
            q.channel_id,
            q.target_ts,
            q.candidates,
            "decision_tradeoff"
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

      const answerQuestion = Effect.fn("OpenAgentsMemoryHarness.answerQuestion")(function*(
        question: ReplayQuestion
      ) {
        if (question.kind === "authorship") return yield* answerAuthorship(question)
        if (question.kind === "mentions") return yield* answerMentions(question)
        return yield* answerReplyMatching(question)
      })

      const evaluateSuiteA = Effect.fn("OpenAgentsMemoryHarness.evaluateSuiteA")(function*(
        questions: ReadonlyArray<ReplayQuestion>
      ) {
        const receipts = yield* Effect.forEach(questions, (q) => answerQuestion(q), {
          concurrency: 4
        })
        const metrics = aggregateSuiteAMetrics("openagents_memory_ledger", receipts)
        const leaks = yield* Ref.get(leakageCounter)
        return {
          metrics: { ...metrics, future_leakage_violations: leaks },
          receipts
        }
      })

      return {
        harnessId: "openagents_memory_ledger",
        searchScopedMemory,
        answerQuestion,
        evaluateSuiteA
      }
    })
  )
