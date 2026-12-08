import { Effect, FileSystem, Path, Schema } from "effect"
import { writeJsonAtomicEffect } from "../../../packages/shared/src/node/effect-filesystem.ts"
import { normalizeSurfaceForm } from "./normalize-surface.ts"
import {
  auditStringsForLeaks,
  CompanyBenchError,
  type AuthorshipQuestion,
  type MentionBucket,
  type MentionsQuestion,
  type ReplayQuestion,
  type ReplayQuestionSet,
  type ReplyMatchingQuestion,
  type SanitizationAudit,
  sanitizeWorkspaceExport,
  type WorkspaceExport,
  WorkspaceExportSchema,
  type WorkspaceMessage
} from "./types.ts"

export interface MineReplayOptions {
  readonly maxAuthorship?: number | undefined
  readonly maxMentions?: number | undefined
  readonly maxReplyMatching?: number | undefined
  readonly minMessageLength?: number | undefined
}

export interface MineReplayResult {
  readonly questionSet: ReplayQuestionSet
  readonly audit: SanitizationAudit
  readonly sanitizedWorkspace: WorkspaceExport
}

const MENTION_HANDLE_RE = /@([a-z0-9_-]+)/gi

const inferMentionBucket = (
  msg: WorkspaceMessage,
  mentionedMemberId: string,
  priorThread: ReadonlyArray<WorkspaceMessage>,
  workspace: WorkspaceExport
): MentionBucket => {
  if (msg.mention_bucket !== undefined) {
    return msg.mention_bucket
  }
  const activeInThread = priorThread.some((m) => m.author_id === mentionedMemberId)
  if (activeInThread) {
    return "current_involvement"
  }
  const member = workspace.members.find((m) => m.member_id === mentionedMemberId)
  const channel = workspace.channels.find((c) => c.channel_id === msg.channel_id)
  if (member && channel && member.owned_domains.includes(channel.domain)) {
    return "ownership_expertise"
  }
  return "perspective_collaboration"
}

const maskMentionInText = (text: string, handle: string): string => {
  const escaped = handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const re = new RegExp(`@${escaped}\\b`, "gi")
  return text.replace(re, "@[MASKED_MENTION]")
}

/**
 * Loads and decodes a `workspace.json` export via `FileSystem.FileSystem` + `Path.Path`
 * (zero direct `node:fs` imports, zero raw `JSON.parse(...) as T`).
 */
export const loadWorkspaceExportEffect = Effect.fn("CompanyBench.loadWorkspaceExport")(
  function*(workspaceDir: string) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const filePath = path.join(workspaceDir, "workspace.json")

    const exists = yield* fs.exists(filePath).pipe(
      Effect.mapError(
        (err) =>
          new CompanyBenchError({
            code: "filesystem_error",
            message: `Failed to check workspace file at ${filePath}`,
            detail: String(err)
          })
      )
    )
    if (!exists) {
      return yield* Effect.fail(
        new CompanyBenchError({
          code: "workspace_not_found",
          message: `Workspace export not found: ${filePath}`
        })
      )
    }

    const raw = yield* fs.readFileString(filePath).pipe(
      Effect.mapError(
        (err) =>
          new CompanyBenchError({
            code: "filesystem_error",
            message: `Failed to read workspace file at ${filePath}`,
            detail: String(err)
          })
      )
    )

    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(WorkspaceExportSchema))(
      raw
    ).pipe(
      Effect.mapError(
        (err) =>
          new CompanyBenchError({
            code: "invalid_workspace_export",
            message: `Invalid workspace.json schema at ${filePath}`,
            detail: String(err)
          })
      )
    )
  }
)

/**
 * Mines Suite A verifiable chronological replay questions (`Authorship`, `Mentions` tagged
 * by taxonomy bucket, and `ReplyMatching`) with fail-closed secret/PII scrubbing and strict
 * temporal cutoffs (`ts < target_ts`).
 */
export const mineReplayQuestionsEffect = Effect.fn("CompanyBench.mineReplayQuestions")(
  function*(workspace: WorkspaceExport, options?: MineReplayOptions) {
    const maxAuthorship = options?.maxAuthorship ?? 100
    const maxMentions = options?.maxMentions ?? 50
    const maxReplyMatching = options?.maxReplyMatching ?? 50
    const minMessageLength = options?.minMessageLength ?? 28

    // Fail-closed sanitization before mining any question
    const { sanitized, audit: workspaceAudit } = sanitizeWorkspaceExport(workspace)
    if (!workspaceAudit.passed) {
      return yield* Effect.fail(
        new CompanyBenchError({
          code: "sanitization_failed",
          message: "Workspace sanitization audit failed: secret, email, or token survived scrubbing",
          detail: JSON.stringify(workspaceAudit)
        })
      )
    }

    const sortedMessages = [...sanitized.messages].sort((a, b) =>
      a.ts !== b.ts ? a.ts - b.ts : a.message_id.localeCompare(b.message_id)
    )

    const memberByHandle = new Map<string, string>()
    const handleByMember = new Map<string, string>()
    for (const m of sanitized.members) {
      memberByHandle.set(m.handle.toLowerCase(), m.member_id)
      handleByMember.set(m.member_id, m.handle)
    }

    const allMemberIds = sanitized.members.map((m) => m.member_id)

    // Group messages by thread for strictly chronological thread context
    const messagesByThread = new Map<string, Array<WorkspaceMessage>>()
    for (const msg of sortedMessages) {
      const list = messagesByThread.get(msg.thread_id)
      if (list) list.push(msg)
      else messagesByThread.set(msg.thread_id, [msg])
    }

    // Track which members have posted strictly before a given ts
    const activeMembersBefore = (cutoffTs: number): ReadonlyArray<string> => {
      const seen = new Set<string>()
      for (const m of sortedMessages) {
        if (m.ts < cutoffTs) seen.add(m.author_id)
      }
      return seen.size >= 2 ? Array.from(seen).sort() : allMemberIds
    }

    const authorshipQuestions: Array<AuthorshipQuestion> = []
    const mentionsQuestions: Array<MentionsQuestion> = []
    const replyMatchingQuestions: Array<ReplyMatchingQuestion> = []

    // Start mining after the initial warmup window (first ~15% of chronological history)
    const warmupIndex = Math.min(
      Math.max(4, Math.floor(sortedMessages.length * 0.15)),
      Math.max(0, sortedMessages.length - 1)
    )

    for (let i = warmupIndex; i < sortedMessages.length; i++) {
      const msg = sortedMessages[i]!
      const threadMsgs = (messagesByThread.get(msg.thread_id) ?? []).filter((m) => m.ts < msg.ts)
      const priorThreadContext = threadMsgs.slice(-6).map((m) => ({
        message_id: m.message_id,
        ts: m.ts,
        author_id: m.author_id,
        text: m.text
      }))

      // 1. Mine Mentions question if message mentions a teammate (excluding sender)
      const explicitMentionIds = new Set<string>(msg.mentions ?? [])
      const regexMatches = msg.text.matchAll(MENTION_HANDLE_RE)
      for (const match of regexMatches) {
        const h = (match[1] ?? "").toLowerCase()
        const resolved = memberByHandle.get(h)
        if (resolved) explicitMentionIds.add(resolved)
      }
      explicitMentionIds.delete(msg.author_id)

      if (explicitMentionIds.size === 1 && mentionsQuestions.length < maxMentions) {
        const mentionedId = Array.from(explicitMentionIds)[0]!
        const mentionedHandle = handleByMember.get(mentionedId)
        if (mentionedHandle) {
          const candidates = activeMembersBefore(msg.ts).filter((id) => id !== msg.author_id)
          if (candidates.includes(mentionedId) && candidates.length >= 2) {
            const masked = normalizeSurfaceForm(maskMentionInText(msg.text, mentionedHandle))
            const bucket = inferMentionBucket(msg, mentionedId, threadMsgs, sanitized)
            mentionsQuestions.push({
              kind: "mentions",
              question_id: `mnt_${msg.message_id}`,
              target_ts: msg.ts,
              channel_id: msg.channel_id,
              thread_id: msg.thread_id,
              sender_id: msg.author_id,
              masked_message: masked,
              prior_thread_messages: priorThreadContext,
              mention_bucket: bucket,
              candidates,
              ground_truth_mentioned_id: mentionedId
            })
          }
        }
      }

      // 2. Mine Authorship question on substantive messages (normalized to strip superficial style)
      if (
        msg.text.trim().length >= minMessageLength &&
        authorshipQuestions.length < maxAuthorship
      ) {
        const candidates = activeMembersBefore(msg.ts)
        if (candidates.includes(msg.author_id) && candidates.length >= 2) {
          // Strip @handles from authorship message so mention clues don't trivially reveal sender
          const cleaned = msg.text.replace(MENTION_HANDLE_RE, "@teammate")
          authorshipQuestions.push({
            kind: "authorship",
            question_id: `auth_${msg.message_id}`,
            target_ts: msg.ts,
            channel_id: msg.channel_id,
            thread_id: msg.thread_id,
            normalized_message: normalizeSurfaceForm(cleaned),
            prior_thread_messages: priorThreadContext,
            candidates,
            ground_truth_author_id: msg.author_id
          })
        }
      }
    }

    // 3. Mine ReplyMatching panels from decision threads with 2-4 distinct teammate replies
    const threadEntries = Array.from(messagesByThread.entries()).sort((a, b) => {
      const aTs = a[1][0]?.ts ?? 0
      const bTs = b[1][0]?.ts ?? 0
      return aTs - bTs
    })

    for (const [threadId, msgs] of threadEntries) {
      if (replyMatchingQuestions.length >= maxReplyMatching) break
      if (msgs.length < 3) continue
      const isDecision = msgs.some((m) => m.is_decision_thread === true)
      if (!isDecision) continue

      const root = msgs[0]!
      const distinctReplies: Array<WorkspaceMessage> = []
      const seenAuthors = new Set<string>([root.author_id])
      for (let k = 1; k < msgs.length; k++) {
        const reply = msgs[k]!
        if (!seenAuthors.has(reply.author_id) && reply.text.trim().length >= 24) {
          seenAuthors.add(reply.author_id)
          distinctReplies.push(reply)
          if (distinctReplies.length === 4) break
        }
      }
      if (distinctReplies.length < 2) continue

      const cutoffTs = distinctReplies[0]!.ts
      // Strict temporal check: prompt messages must have ts < cutoffTs
      const promptMsgs = msgs
        .filter((m) => m.ts < cutoffTs)
        .map((m) => ({
          message_id: m.message_id,
          ts: m.ts,
          author_id: m.author_id,
          text: m.text
        }))
      if (promptMsgs.length === 0) continue

      const anonymizedReplies = distinctReplies.map((r, idx) => ({
        reply_id: `r_${idx + 1}`,
        normalized_text: normalizeSurfaceForm(r.text.replace(MENTION_HANDLE_RE, "@teammate"))
      }))
      const mapping: Record<string, string> = {}
      distinctReplies.forEach((r, idx) => {
        mapping[`r_${idx + 1}`] = r.author_id
      })
      const candidates = distinctReplies.map((r) => r.author_id).sort()

      replyMatchingQuestions.push({
        kind: "reply_matching",
        question_id: `rm_${threadId}`,
        target_ts: cutoffTs,
        channel_id: root.channel_id,
        thread_id: threadId,
        thread_prompt_messages: promptMsgs,
        anonymized_replies: anonymizedReplies,
        candidates,
        ground_truth_mapping: mapping
      })
    }

    const questions: ReadonlyArray<ReplayQuestion> = [
      ...authorshipQuestions,
      ...mentionsQuestions,
      ...replyMatchingQuestions
    ].sort((a, b) => (a.target_ts !== b.target_ts ? a.target_ts - b.target_ts : a.question_id.localeCompare(b.question_id)))

    // Final fail-closed leak audit on every emitted question string
    const emittedStrings: Array<string> = []
    for (const q of questions) {
      if (q.kind === "authorship") {
        emittedStrings.push(q.normalized_message, ...q.prior_thread_messages.map((m) => m.text))
      } else if (q.kind === "mentions") {
        emittedStrings.push(q.masked_message, ...q.prior_thread_messages.map((m) => m.text))
      } else {
        emittedStrings.push(
          ...q.thread_prompt_messages.map((m) => m.text),
          ...q.anonymized_replies.map((r) => r.normalized_text)
        )
      }
    }

    const finalAudit = auditStringsForLeaks(emittedStrings, workspaceAudit.redacted_count)
    if (!finalAudit.passed) {
      return yield* Effect.fail(
        new CompanyBenchError({
          code: "sanitization_failed",
          message: "Post-mining replay sanitization audit failed: leaked sensitive material",
          detail: JSON.stringify(finalAudit)
        })
      )
    }

    const questionSet: ReplayQuestionSet = {
      schema_version: "company-agent-bench.replay.v1",
      workspace_id: sanitized.workspace_id,
      questions
    }

    yield* Effect.logInfo(
      `Mined ${questions.length} Suite A replay questions (${authorshipQuestions.length} authorship, ${mentionsQuestions.length} mentions, ${replyMatchingQuestions.length} reply_matching)`
    )

    return {
      questionSet,
      audit: finalAudit,
      sanitizedWorkspace: sanitized
    } satisfies MineReplayResult
  }
)

export const mineReplayFromDirectoryEffect = Effect.fn("CompanyBench.mineReplayFromDirectory")(
  function*(workspaceDir: string, outFilePath?: string, options?: MineReplayOptions) {
    const workspace = yield* loadWorkspaceExportEffect(workspaceDir)
    const mined = yield* mineReplayQuestionsEffect(workspace, options)
    if (outFilePath !== undefined) {
      yield* writeJsonAtomicEffect(outFilePath, mined.questionSet).pipe(
        Effect.mapError(
          (err) =>
            new CompanyBenchError({
              code: "filesystem_error",
              message: `Failed to write replay question set to ${outFilePath}`,
              detail: String(err)
            })
        )
      )
    }
    return mined
  }
)
