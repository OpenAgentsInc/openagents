import { Effect } from "effect"
import { writeJsonAtomicEffect } from "../../../packages/shared/src/node/effect-filesystem.ts"
import { tokenizeMemoryQuery } from "../../../packages/shared/src/memory-ledger.ts"
import { loadWorkspaceExportEffect } from "./mine-replay.ts"
import { normalizeSurfaceForm } from "./normalize-surface.ts"
import {
  auditStringsForLeaks,
  type CallStance,
  CompanyBenchError,
  type ContextBankFact,
  type ContextBankSet,
  type ContextBankSnapshot,
  type SanitizationAudit,
  sanitizeWorkspaceExport,
  type WorkspaceExport,
  type WorkspaceMessage
} from "./types.ts"

export interface MineContextBankOptions {
  readonly maxSnapshots?: number | undefined
  readonly minFactsPerSnapshot?: number | undefined
  readonly maxFactsPerSnapshot?: number | undefined
}

export interface MineContextBankResult {
  readonly contextBankSet: ContextBankSet
  readonly audit: SanitizationAudit
}

const inferCallStance = (msg: WorkspaceMessage): CallStance => {
  if (msg.call_stance !== undefined) return msg.call_stance
  const lower = msg.text.toLowerCase()
  if (/\b(block|do not merge|cannot ship|must fail closed|security risk|deny)\b/.test(lower)) {
    return "block_risk"
  }
  if (/\b(defer to|up to @|your call|leave it to)\b/.test(lower)) {
    return "defer_to_owner"
  }
  if (/\b(cut|trim|narrow|scope down|smaller|drop the extra)\b/.test(lower)) {
    return "scope_down"
  }
  if (/\b(ship|merge|go live|looks good|green light|roll out)\b/.test(lower)) {
    return "ship_now"
  }
  return "investigate_targeted"
}

const overlapScore = (textA: string, textB: string): number => {
  const tokA = new Set(tokenizeMemoryQuery(textA).filter((t) => t.length >= 3))
  const tokB = tokenizeMemoryQuery(textB).filter((t) => t.length >= 3)
  if (tokA.size === 0 || tokB.length === 0) return 0
  let hits = 0
  for (const t of tokB) {
    if (tokA.has(t)) hits += 1
  }
  return hits / Math.sqrt(tokA.size * tokB.length)
}

/**
 * Mines Suite B Context-Bank snapshots strictly chronologically (`train` / `val` / `test` split
 * by `target_ts`, with every thread message, author sample, and all `30–40` context-bank facts
 * strictly satisfying `ts < target_ts`) and fail-closed secret/PII scrubbing.
 */
export const mineContextBankEffect = Effect.fn("CompanyBench.mineContextBank")(
  function*(workspace: WorkspaceExport, options?: MineContextBankOptions) {
    const maxSnapshots = options?.maxSnapshots ?? 120
    const minFacts = Math.max(30, options?.minFactsPerSnapshot ?? 32)
    const maxFacts = Math.min(40, Math.max(minFacts, options?.maxFactsPerSnapshot ?? 36))

    const { sanitized, audit: workspaceAudit } = sanitizeWorkspaceExport(workspace)
    if (!workspaceAudit.passed) {
      return yield* Effect.fail(
        new CompanyBenchError({
          code: "sanitization_failed",
          message: "Workspace sanitization failed before Context-Bank mining",
          detail: JSON.stringify(workspaceAudit)
        })
      )
    }

    const sortedMessages = [...sanitized.messages].sort((a, b) =>
      a.ts !== b.ts ? a.ts - b.ts : a.message_id.localeCompare(b.message_id)
    )
    const memberById = new Map(sanitized.members.map((m) => [m.member_id, m]))
    const channelById = new Map(sanitized.channels.map((c) => [c.channel_id, c]))

    // Group messages by thread
    const byThread = new Map<string, Array<WorkspaceMessage>>()
    for (const msg of sortedMessages) {
      const list = byThread.get(msg.thread_id)
      if (list) list.push(msg)
      else byThread.set(msg.thread_id, [msg])
    }

    // Select candidate target messages: replies in threads with >= 1 prior message and substantive body
    const candidates: Array<WorkspaceMessage> = []
    for (const msg of sortedMessages) {
      const thread = byThread.get(msg.thread_id) ?? []
      const priorInThread = thread.filter((m) => m.ts < msg.ts)
      if (priorInThread.length >= 1 && msg.text.trim().length >= 35) {
        candidates.push(msg)
      }
    }

    const selected = candidates.slice(-maxSnapshots)
    const snapshots: Array<ContextBankSnapshot> = []

    for (let idx = 0; idx < selected.length; idx++) {
      const target = selected[idx]!
      const author = memberById.get(target.author_id)
      if (!author) continue

      const targetTs = target.ts
      const threadMsgs = (byThread.get(target.thread_id) ?? [])
        .filter((m) => m.ts < targetTs)
        .slice(-8)
        .map((m) => ({
          message_id: m.message_id,
          ts: m.ts,
          author_id: m.author_id,
          author_role: memberById.get(m.author_id)?.role ?? "Teammate",
          text: m.text
        }))
      if (threadMsgs.length === 0) continue

      // 3-5 recent samples written by author strictly before target_ts (omitted in stripped ablation)
      const recentSamples = sortedMessages
        .filter(
          (m) =>
            m.author_id === author.member_id &&
            m.ts < targetTs &&
            m.thread_id !== target.thread_id &&
            m.text.trim().length >= 20
        )
        .slice(-5)
        .map((m) => m.text)

      // Assemble 30-40 true atomic facts strictly with ts < targetTs
      const candidateFacts: Array<ContextBankFact> = []
      const usedIds = new Set<string>()
      const explicitRelevantIds = new Set<string>(target.decision_relevant_fact_ids ?? [])

      const pushFact = (fact: ContextBankFact): void => {
        if (fact.ts >= targetTs) return
        if (usedIds.has(fact.fact_id)) return
        usedIds.add(fact.fact_id)
        candidateFacts.push(fact)
      }

      // Source 1: Memory ledger facts created before target_ts
      for (const mf of sanitized.memory_facts) {
        if (mf.created_ts < targetTs) {
          const isRel =
            explicitRelevantIds.has(mf.fact_id) ||
            overlapScore(mf.text, target.text) >= 0.22
          pushFact({
            fact_id: mf.fact_id,
            ts: mf.created_ts,
            source_kind: "memory_ledger",
            source_ref: mf.source_ref,
            domain: mf.domain,
            text: mf.text,
            is_decision_relevant: isRel
          })
        }
      }

      // Source 2: Historical channel observations strictly before target_ts (outside current thread)
      const priorHistory = sortedMessages
        .filter((m) => m.ts < targetTs && m.thread_id !== target.thread_id)
        .slice(-45)
        .reverse()

      for (const hist of priorHistory) {
        const histChannel = channelById.get(hist.channel_id)
        const histAuthor = memberById.get(hist.author_id)
        const factId = `hist_${hist.message_id}`
        const isRel =
          explicitRelevantIds.has(factId) ||
          (hist.channel_id === target.channel_id && overlapScore(hist.text, target.text) >= 0.2)
        pushFact({
          fact_id: factId,
          ts: hist.ts,
          source_kind: "channel_history",
          source_ref: `#${histChannel?.name ?? hist.channel_id}:${hist.message_id}`,
          domain: histChannel?.domain ?? "general",
          text: `${histAuthor?.display_name ?? hist.author_id} (${histAuthor?.role ?? "Teammate"}) noted in #${histChannel?.name ?? hist.channel_id}: ${hist.text}`,
          is_decision_relevant: isRel
        })
      }

      // Source 3: Stakeholder role/domain ownership facts (anchored at workspace genesis ts = 1)
      for (const member of sanitized.members) {
        pushFact({
          fact_id: `role_${member.member_id}`,
          ts: 1,
          source_kind: "stakeholder_profile",
          source_ref: `member:${member.member_id}`,
          domain: member.owned_domains[0] ?? "general",
          text: `${member.display_name} (@${member.handle}) is ${member.role}, owns ${member.owned_domains.join(", ")}, and reviews ${member.review_authority_domains.join(", ")}.`,
          is_decision_relevant:
            explicitRelevantIds.has(`role_${member.member_id}`) ||
            target.text.toLowerCase().includes(`@${member.handle.toLowerCase()}`)
        })
      }

      // Source 4: Channel charter / operational context facts (ts = 1)
      for (const ch of sanitized.channels) {
        pushFact({
          fact_id: `chan_${ch.channel_id}`,
          ts: 1,
          source_kind: "operational_metric",
          source_ref: `channel:${ch.channel_id}`,
          domain: ch.domain,
          text: `Channel #${ch.name} covers domain "${ch.domain}": ${ch.topic}`,
          is_decision_relevant: false
        })
      }

      // Ensure 1-3 decision-relevant facts and 30-40 total facts
      const relevant = candidateFacts.filter((f) => f.is_decision_relevant)
      const background = candidateFacts.filter((f) => !f.is_decision_relevant)

      // If no fact crossed threshold, promote the top 2 lexical matches from candidateFacts
      const finalRelevant: Array<ContextBankFact> =
        relevant.length > 0
          ? relevant.slice(0, 3)
          : [...background]
              .sort((a, b) => overlapScore(b.text, target.text) - overlapScore(a.text, target.text))
              .slice(0, 2)
              .map((f) => ({ ...f, is_decision_relevant: true }))

      const relIds = new Set(finalRelevant.map((f) => f.fact_id))
      const remainingBackground = candidateFacts
        .filter((f) => !relIds.has(f.fact_id))
        .map((f) => ({ ...f, is_decision_relevant: false }))

      const targetTotal = Math.min(maxFacts, Math.max(minFacts, finalRelevant.length + remainingBackground.length))
      const pickedBackground = remainingBackground.slice(0, Math.max(0, targetTotal - finalRelevant.length))
      const contextBank: Array<ContextBankFact> = [...finalRelevant, ...pickedBackground]

      // Pad cleanly with true stakeholder collaboration notes if a tiny workspace has < 30 raw facts
      let padIdx = 0
      while (contextBank.length < minFacts && padIdx < sanitized.members.length * 4) {
        const m = sanitized.members[padIdx % sanitized.members.length]!
        const note =
          m.communication_style_notes[Math.floor(padIdx / sanitized.members.length)] ??
          m.collaboration_traits[Math.floor(padIdx / sanitized.members.length)]
        padIdx += 1
        if (!note) continue
        const padId = `trait_${m.member_id}_${padIdx}`
        if (usedIds.has(padId)) continue
        usedIds.add(padId)
        contextBank.push({
          fact_id: padId,
          ts: 1,
          source_kind: "stakeholder_profile",
          source_ref: `member:${m.member_id}:style`,
          domain: m.owned_domains[0] ?? "general",
          text: `${m.display_name} collaboration norm: ${note}`,
          is_decision_relevant: false
        })
      }

      // Guarantee strict temporal invariant on every single fact
      for (const f of contextBank) {
        if (f.ts >= targetTs) {
          return yield* Effect.fail(
            new CompanyBenchError({
              code: "temporal_cutoff_violation",
              message: `Context-bank fact ${f.fact_id} violated ts < target_ts (${f.ts} >= ${targetTs})`
            })
          )
        }
      }

      if (contextBank.length < 30 || contextBank.length > 40) {
        continue
      }

      // Chronological split: 60% train / 10% val / 30% test
      const ratio = selected.length <= 1 ? 1 : idx / selected.length
      const split: "train" | "val" | "test" =
        ratio < 0.6 ? "train" : ratio < 0.7 ? "val" : "test"

      snapshots.push({
        snapshot_id: `cb_${target.message_id}`,
        split,
        target_ts: targetTs,
        channel_id: target.channel_id,
        thread_id: target.thread_id,
        author_profile: {
          author_id: author.member_id,
          display_name: author.display_name,
          role: author.role,
          owned_domains: [...author.owned_domains],
          recent_samples: recentSamples
        },
        situation_and_thread: threadMsgs,
        context_bank: contextBank.sort((a, b) => a.ts - b.ts || a.fact_id.localeCompare(b.fact_id)),
        real_message: {
          text: target.text,
          normalized_text: normalizeSurfaceForm(target.text),
          key_fact_ids: finalRelevant.map((f) => f.fact_id),
          call_stance: inferCallStance(target)
        },
        sanitization: {
          checked: true,
          redacted_count: workspaceAudit.redacted_count,
          leaked_secrets: 0,
          leaked_emails: 0
        }
      })
    }

    // Post-mining leak audit over every emitted snapshot string
    const emittedStrings: Array<string> = []
    for (const snap of snapshots) {
      emittedStrings.push(
        snap.real_message.text,
        snap.real_message.normalized_text,
        ...snap.author_profile.recent_samples,
        ...snap.situation_and_thread.map((m) => m.text),
        ...snap.context_bank.map((f) => f.text)
      )
    }

    const finalAudit = auditStringsForLeaks(emittedStrings, workspaceAudit.redacted_count)
    if (!finalAudit.passed) {
      return yield* Effect.fail(
        new CompanyBenchError({
          code: "sanitization_failed",
          message: "Post-mining Context-Bank sanitization audit failed",
          detail: JSON.stringify(finalAudit)
        })
      )
    }

    const contextBankSet: ContextBankSet = {
      schema_version: "company-agent-bench.context-bank.v1",
      workspace_id: sanitized.workspace_id,
      snapshots
    }

    yield* Effect.logInfo(
      `Mined ${snapshots.length} Suite B Context-Bank snapshots (30-40 facts each, 0 leaks)`
    )

    return {
      contextBankSet,
      audit: finalAudit
    } satisfies MineContextBankResult
  }
)

export const mineContextBankFromDirectoryEffect = Effect.fn(
  "CompanyBench.mineContextBankFromDirectory"
)(function*(workspaceDir: string, outFilePath?: string, options?: MineContextBankOptions) {
  const workspace = yield* loadWorkspaceExportEffect(workspaceDir)
  const mined = yield* mineContextBankEffect(workspace, options)
  if (outFilePath !== undefined) {
    yield* writeJsonAtomicEffect(outFilePath, mined.contextBankSet).pipe(
      Effect.mapError(
        (err) =>
          new CompanyBenchError({
            code: "filesystem_error",
            message: `Failed to write context-bank set to ${outFilePath}`,
            detail: String(err)
          })
      )
    )
  }
  return mined
})
