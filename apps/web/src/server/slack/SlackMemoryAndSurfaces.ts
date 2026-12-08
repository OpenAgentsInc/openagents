import { createHash, randomUUID } from "node:crypto"
import {
  clampConfidenceGeneralizationScope,
  matchesMemoryApplicabilityPredicate,
  scanMemoryWriteForSecrets,
  type MemoryApplicabilityPredicate,
  type MemoryTurnContextDescriptor
} from "@openagentsinc/shared/memory-ledger.ts"

export const DEFAULT_MEMORY_COSINE_DISTANCE_MAX = 0.45
export const DEFAULT_MEMORY_RERANK_SCORE_MIN = 0.55

export type SlackMemoryVisibilityScope = "public" | "private_channel" | "user"

export interface SlackScopedMemoryRecord {
  readonly memoryId: string
  readonly teamId: string
  readonly scope: SlackMemoryVisibilityScope
  readonly ownerScopeId: string // teamId for public, channelId for private_channel, accountId for user
  readonly subjectKey: string // normalized topic/entity key for contradiction/supersession detection
  readonly text: string
  readonly learnedMode: "explicit" | "passive"
  readonly sourceConversationKey: string
  readonly predicate?: MemoryApplicabilityPredicate | undefined
  readonly archived: boolean
  readonly archivedAtMs?: number | undefined
  readonly archivedReason?: string | undefined
  readonly supersededByConversationKey?: string | undefined
  readonly supersededByMemoryId?: string | undefined
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface MemoryTranscriptCaptureEvent {
  readonly conversationKey: string
  readonly addedMemoryIds: ReadonlyArray<string>
  readonly archivedEntries: ReadonlyArray<{
    readonly memoryId: string
    readonly reason: string
    readonly supersededByMemoryId?: string | undefined
  }>
  readonly createdAtMs: number
}

export const deterministicEmbedding = (text: string, dims: 1024 | 1536 = 1024): ReadonlyArray<number> => {
  const vec = new Array<number>(dims).fill(0)
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9_/-]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0) return vec
  for (const w of words) {
    const h = createHash("sha256").update(w, "utf8").digest()
    for (let i = 0; i < 8; i++) {
      const idx = ((h[i * 2]! << 8) | h[i * 2 + 1]!) % dims
      const sign = (h[16 + i]! & 1) === 0 ? 1 : -1
      vec[idx] = vec[idx]! + sign
    }
  }
  let normSq = 0
  for (const v of vec) normSq += v * v
  const norm = Math.sqrt(normSq) || 1
  return vec.map((v) => v / norm)
}

export const cosineDistance = (a: ReadonlyArray<number>, b: ReadonlyArray<number>): number => {
  if (a.length !== b.length || a.length === 0) return 1
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!
    na += a[i]! * a[i]!
    nb += b[i]! * b[i]!
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb)
  if (denom === 0) return 1
  return 1 - dot / denom
}

export const evaluateAllowedDomainAndBotAdmission = (opts: {
  readonly isBot: boolean
  readonly slackUserId: string
  readonly botId?: string | undefined
  readonly userEmail?: string | undefined
  readonly googleHostedDomainClaim?: string | undefined
  readonly allowedDomains: ReadonlyArray<string>
  readonly allowedBotUserIds?: ReadonlyArray<string> | undefined
}): { readonly allowed: boolean; readonly reason: string } => {
  const allowedBots = new Set(
    (opts.allowedBotUserIds ?? []).map((id) => id.trim()).filter(Boolean)
  )
  if (opts.isBot) {
    if (allowedBots.has(opts.slackUserId) || (opts.botId && allowedBots.has(opts.botId))) {
      return { allowed: true, reason: "allowed_bot_id" }
    }
    return { allowed: false, reason: "bot_not_in_allowed_bot_user_ids" }
  }

  const domains = opts.allowedDomains.map((d) => d.trim().toLowerCase()).filter(Boolean)
  if (domains.length === 0) {
    return { allowed: true, reason: "no_domain_restriction" }
  }

  if (opts.googleHostedDomainClaim !== undefined) {
    const hd = opts.googleHostedDomainClaim.trim().toLowerCase()
    return domains.includes(hd)
      ? { allowed: true, reason: "verified_google_hd_claim" }
      : { allowed: false, reason: "google_hd_outside_allowed_domains" }
  }

  const email = (opts.userEmail ?? "").trim().toLowerCase()
  const at = email.lastIndexOf("@")
  if (at <= 0) {
    return { allowed: false, reason: "missing_verified_slack_email" }
  }
  const emailDomain = email.slice(at + 1)
  return domains.includes(emailDomain)
    ? { allowed: true, reason: "verified_slack_email_domain" }
    : { allowed: false, reason: "email_domain_not_allowed" }
}

export const renderSlackAppHomeView = (opts: {
  readonly teamName: string
  readonly connectedProviders: ReadonlyArray<string>
  readonly activeWatchesCount: number
  readonly activeAutomationsCount: number
  readonly publicOrigin: string
}): Record<string, unknown> => {
  const providerBlocks: Array<Record<string, unknown>> =
    opts.connectedProviders.length === 0
      ? [
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: "_No accounts connected yet._"
            }
          }
        ]
      : opts.connectedProviders.map((prov) => ({
          type: "section",
          text: {
            type: "mrkdwn",
            text: `*${prov}*`
          },
          accessory: {
            type: "button",
            action_id: "oa_slack_unlink_provider",
            style: "danger",
            text: { type: "plain_text", text: "Unlink", emoji: false },
            value: JSON.stringify({ pluginName: prov })
          }
        }))

  return {
    type: "home",
    blocks: [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: `OpenAgents — ${opts.teamName}`,
          emoji: false
        }
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `${opts.activeWatchesCount} watches · ${opts.activeAutomationsCount} automations\n<${opts.publicOrigin.replace(/\/+$/, "")}/teams?tab=slack|Open OpenAgents>`
        }
      },
      { type: "divider" },
      {
        type: "section",
        text: { type: "mrkdwn", text: "*Accounts*" }
      },
      ...providerBlocks
    ]
  }
}

export const buildConversationLinkSharedUnfurl = (opts: {
  readonly url: string
  readonly sessionId: string
  readonly title: string
  readonly summary: string
  readonly isPublicConversation: boolean
  readonly channelVisibility: "public" | "private" | "slack_connect" | "dm"
}): Record<string, unknown> | null => {
  if (!opts.isPublicConversation) return null
  const blocks: Array<Record<string, unknown>> = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${opts.title}*\n${opts.summary.slice(0, 280)}`
      }
    }
  ]
  if (opts.channelVisibility === "public") {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: "oa_slack_continue_here",
          style: "primary",
          text: { type: "plain_text", text: "Continue here", emoji: false },
          value: JSON.stringify({ sessionId: opts.sessionId, sourceUrl: opts.url })
        }
      ]
    })
  }
  return { blocks }
}

export const buildWorkObjectEntityDetails = (opts: {
  readonly externalRefId: string
  readonly kind: "item" | "task"
  readonly title: string
  readonly status: string
  readonly assignee?: string | undefined
  readonly url: string
}): Record<string, unknown> => ({
  entity_type: opts.kind === "task" ? "slack#/entities/task" : "slack#/entities/item",
  external_ref: { id: opts.externalRefId },
  url: opts.url,
  title: { text: opts.title },
  fields: {
    status: { value: opts.status },
    ...(opts.assignee ? { assignee: { value: opts.assignee } } : {})
  }
})

export interface SlackMemoryLifecycleService {
  readonly storeOrConsolidateMemory: (opts: {
    readonly teamId: string
    readonly scope: SlackMemoryVisibilityScope
    readonly ownerScopeId: string
    readonly conversationVisibility: "public" | "private" | "slack_connect" | "dm"
    readonly subjectKey: string
    readonly text: string
    readonly learnedMode: "explicit" | "passive"
    readonly sourceConversationKey: string
    readonly predicate?: MemoryApplicabilityPredicate | undefined
    readonly contradictAndRetireExistingSubject?: boolean | undefined
    readonly archiveReason?: string | undefined
    readonly embeddingModelId?: string | undefined
    readonly customVector?: ReadonlyArray<number> | undefined
    readonly idempotencyKey?: string | undefined
  }) => {
    readonly allowed: boolean
    readonly error?: string | undefined
    readonly stored?: SlackScopedMemoryRecord | undefined
    readonly archivedRecords: ReadonlyArray<SlackScopedMemoryRecord>
    readonly captureEvent?: MemoryTranscriptCaptureEvent | undefined
  }
  readonly recallMemoriesForTurn: (opts: {
    readonly teamId: string
    readonly query: string
    readonly turnKind: "human_request" | "automation_request" | "parent_task" | "event" | "timer" | "child_result"
    readonly channelId?: string | undefined
    readonly actorAccountId?: string | undefined
    readonly turnContext?: MemoryTurnContextDescriptor | undefined
    readonly alreadyRecalledIdsSinceCompaction?: ReadonlySet<string> | undefined
    readonly capturedInThisConversationSinceCompaction?: ReadonlySet<string> | undefined
    readonly activeEmbeddingModelId?: string | undefined
    readonly reranker?: ((query: string, candidateText: string) => Promise<number>) | undefined
  }) => Promise<ReadonlyArray<SlackScopedMemoryRecord>>
  readonly searchScoped: (
    query: string,
    turnContext: MemoryTurnContextDescriptor,
    opts: {
      readonly teamId: string
      readonly turnKind?:
        | "human_request"
        | "automation_request"
        | "parent_task"
        | "event"
        | "timer"
        | "child_result"
        | undefined
      readonly channelId?: string | undefined
      readonly actorAccountId?: string | undefined
      readonly alreadyRecalledIdsSinceCompaction?: ReadonlySet<string> | undefined
      readonly capturedInThisConversationSinceCompaction?: ReadonlySet<string> | undefined
      readonly activeEmbeddingModelId?: string | undefined
      readonly reranker?: ((query: string, candidateText: string) => Promise<number>) | undefined
    }
  ) => Promise<ReadonlyArray<SlackScopedMemoryRecord>>
  readonly forgetMemory: (memoryId: string, reason?: string) => SlackScopedMemoryRecord | undefined
  readonly restoreArchivedMemory: (memoryId: string) => SlackScopedMemoryRecord | undefined
  readonly listMemories: (opts: {
    readonly teamId: string
    readonly archived?: boolean | undefined
    readonly query?: string | undefined
    readonly viewerChannelId?: string | undefined
    readonly viewerAccountId?: string | undefined
  }) => ReadonlyArray<SlackScopedMemoryRecord>
  readonly runEmbeddingBackfillHeartbeat: (opts: {
    readonly targetEmbeddingModelId: string
    readonly dims?: 1024 | 1536 | undefined
    readonly embedFn?: ((text: string) => Promise<ReadonlyArray<number>>) | undefined
    readonly maxDurationMs?: number | undefined
  }) => Promise<{ readonly embeddedCount: number; readonly remainingMissing: number }>
  readonly markConversationStoppedWithBufferedWatches: (conversationKey: string) => void
  readonly clearConversationStoppedOnMention: (conversationKey: string) => boolean
  readonly isConversationStopped: (conversationKey: string) => boolean
}

export const makeSlackMemoryLifecycleService = (): SlackMemoryLifecycleService => {
  const memories = new Map<string, SlackScopedMemoryRecord>()
  const vectorsByModel = new Map<string, Map<string, ReadonlyArray<number>>>() // modelId -> (memoryId -> vec)
  const retiredIdempotencyKeys = new Set<string>()
  const stoppedConversations = new Set<string>()

  const setVector = (modelId: string, memoryId: string, vec: ReadonlyArray<number>): void => {
    if (vec.length !== 1024 && vec.length !== 1536) {
      throw new Error(`Unsupported embedding vector dimension ${vec.length}; expected 1024 or 1536.`)
    }
    let bucket = vectorsByModel.get(modelId)
    if (!bucket) {
      bucket = new Map()
      vectorsByModel.set(modelId, bucket)
    }
    bucket.set(memoryId, vec)
  }

  const storeOrConsolidateMemory: SlackMemoryLifecycleService["storeOrConsolidateMemory"] = (
    opts
  ) => {
    // Public memories cannot be written from private conversations or DMs!
    if (opts.scope === "public" && opts.conversationVisibility !== "public") {
      return {
        allowed: false,
        error: "Public memories cannot be saved or extracted inside private channels, Slack Connect, or DMs.",
        archivedRecords: []
      }
    }
    if (opts.idempotencyKey && retiredIdempotencyKeys.has(opts.idempotencyKey)) {
      return {
        allowed: false,
        error: "Retried write ignored because the target memory was already archived.",
        archivedRecords: []
      }
    }

    const clampedPredicate =
      opts.predicate !== undefined
        ? clampConfidenceGeneralizationScope(opts.predicate)
        : undefined
    const secretCheck = scanMemoryWriteForSecrets({
      key: opts.subjectKey,
      text: opts.text,
      ...(clampedPredicate !== undefined ? { predicate: clampedPredicate } : {})
    })
    if (!secretCheck.ok) {
      return {
        allowed: false,
        error: secretCheck.reason,
        archivedRecords: []
      }
    }

    const now = Date.now()
    const normSubject = opts.subjectKey.trim().toLowerCase()
    const modelId = opts.embeddingModelId ?? "openai/text-embedding-3-small"
    const newId = `mem_${randomUUID().slice(0, 12)}`

    const archivedRecords: Array<SlackScopedMemoryRecord> = []
    if (opts.contradictAndRetireExistingSubject && normSubject.length > 0) {
      for (const [id, existing] of memories.entries()) {
        if (
          !existing.archived &&
          existing.teamId === opts.teamId &&
          existing.scope === opts.scope &&
          existing.ownerScopeId === opts.ownerScopeId &&
          existing.subjectKey === normSubject &&
          existing.text.trim() !== opts.text.trim()
        ) {
          const reason =
            opts.archiveReason ?? `Superseded by updated fact on "${normSubject}"`
          const archived: SlackScopedMemoryRecord = {
            ...existing,
            archived: true,
            archivedAtMs: now,
            archivedReason: reason,
            supersededByConversationKey: opts.sourceConversationKey,
            supersededByMemoryId: newId,
            updatedAtMs: now
          }
          memories.set(id, archived)
          archivedRecords.push(archived)
        }
      }
    }

    const stored: SlackScopedMemoryRecord = {
      memoryId: newId,
      teamId: opts.teamId,
      scope: opts.scope,
      ownerScopeId: opts.ownerScopeId,
      subjectKey: normSubject,
      text: opts.text.trim(),
      learnedMode: opts.learnedMode,
      sourceConversationKey: opts.sourceConversationKey,
      ...(clampedPredicate !== undefined ? { predicate: clampedPredicate } : {}),
      archived: false,
      createdAtMs: now,
      updatedAtMs: now
    }
    memories.set(newId, stored)

    const vec = opts.customVector ?? deterministicEmbedding(stored.text, 1024)
    setVector(modelId, newId, vec)

    const captureEvent: MemoryTranscriptCaptureEvent = {
      conversationKey: opts.sourceConversationKey,
      addedMemoryIds: [newId],
      archivedEntries: archivedRecords.map((a) => ({
        memoryId: a.memoryId,
        reason: a.archivedReason ?? "superseded",
        supersededByMemoryId: newId
      })),
      createdAtMs: now
    }

    return {
      allowed: true,
      stored,
      archivedRecords,
      captureEvent
    }
  }

  const canAccessMemory = (
    m: SlackScopedMemoryRecord,
    teamId: string,
    channelId?: string,
    actorAccountId?: string
  ): boolean => {
    // Strict ACL-Before-Rank filter!
    if (m.teamId !== teamId) return false
    if (m.scope === "public") return true
    if (m.scope === "private_channel") return Boolean(channelId && m.ownerScopeId === channelId)
    if (m.scope === "user") return Boolean(actorAccountId && m.ownerScopeId === actorAccountId)
    return false
  }

  const recallMemoriesForTurn: SlackMemoryLifecycleService["recallMemoriesForTurn"] = async (
    opts
  ) => {
    // Turns with no request (raw webhook events, timers, child results) get ZERO recalled memories!
    if (
      opts.turnKind === "event" ||
      opts.turnKind === "timer" ||
      opts.turnKind === "child_result"
    ) {
      return []
    }
    const q = opts.query.trim()
    if (!q) return []

    const modelId = opts.activeEmbeddingModelId ?? "openai/text-embedding-3-small"
    const modelVectors = vectorsByModel.get(modelId)
    const queryWords = q
      .toLowerCase()
      .replace(/[^a-z0-9_/-]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 2)
    const queryVec1024 = deterministicEmbedding(q, 1024)

    // Step 1: ACL-Before-Rank + Predicate Gate + Compaction Deduplication
    const effectiveTurnContext: MemoryTurnContextDescriptor | undefined =
      opts.turnContext ??
      (opts.channelId !== undefined
        ? { audienceTags: [], channelId: opts.channelId }
        : undefined)
    const candidates: Array<{ rec: SlackScopedMemoryRecord; baseScore: number }> = []
    for (const m of memories.values()) {
      if (m.archived) continue
      if (!canAccessMemory(m, opts.teamId, opts.channelId, opts.actorAccountId)) continue
      if (
        m.predicate !== undefined &&
        !matchesMemoryApplicabilityPredicate(m.predicate, effectiveTurnContext)
      ) {
        continue
      }
      if (opts.alreadyRecalledIdsSinceCompaction?.has(m.memoryId)) continue
      if (opts.capturedInThisConversationSinceCompaction?.has(m.memoryId)) continue

      const lowerText = m.text.toLowerCase()
      const wordHits = queryWords.filter((w) => lowerText.includes(w)).length
      const lexicalScore = queryWords.length > 0 ? wordHits / queryWords.length : 0

      const storedVec = modelVectors?.get(m.memoryId)
      let vectorPass = false
      let vectorSim = 0
      if (storedVec && storedVec.length === 1024) {
        const dist = cosineDistance(queryVec1024, storedVec)
        if (dist <= DEFAULT_MEMORY_COSINE_DISTANCE_MAX) {
          vectorPass = true
          vectorSim = 1 - dist
        }
      }

      if (lexicalScore > 0 || vectorPass) {
        candidates.push({
          rec: m,
          baseScore: Math.max(lexicalScore, vectorSim)
        })
      }
    }

    if (candidates.length === 0) return []

    // Step 2: Optional reranker (>= 0.55 threshold; fail-open without memories if reranker throws)
    if (opts.reranker) {
      try {
        const scored: Array<{ rec: SlackScopedMemoryRecord; score: number }> = []
        for (const c of candidates) {
          const score = await opts.reranker(q, c.rec.text)
          if (score >= DEFAULT_MEMORY_RERANK_SCORE_MIN) {
            scored.push({ rec: c.rec, score })
          }
        }
        return scored.sort((a, b) => b.score - a.score).map((s) => s.rec)
      } catch {
        return []
      }
    }

    return candidates.sort((a, b) => b.baseScore - a.baseScore).map((c) => c.rec)
  }

  const searchScoped: SlackMemoryLifecycleService["searchScoped"] = (
    query,
    turnContext,
    opts
  ) =>
    recallMemoriesForTurn({
      ...opts,
      query,
      turnKind: opts.turnKind ?? "human_request",
      channelId: opts.channelId ?? turnContext.channelId,
      turnContext
    })

  const forgetMemory: SlackMemoryLifecycleService["forgetMemory"] = (
    memoryId,
    reason = "Forgotten by user"
  ) => {
    const existing = memories.get(memoryId)
    if (!existing) return undefined
    const now = Date.now()
    const updated: SlackScopedMemoryRecord = {
      ...existing,
      archived: true,
      archivedAtMs: now,
      archivedReason: reason,
      updatedAtMs: now
    }
    memories.set(memoryId, updated)
    retiredIdempotencyKeys.add(memoryId)
    return updated
  }

  const restoreArchivedMemory: SlackMemoryLifecycleService["restoreArchivedMemory"] = (
    memoryId
  ) => {
    const existing = memories.get(memoryId)
    if (!existing) return undefined
    const updated: SlackScopedMemoryRecord = {
      ...existing,
      archived: false,
      archivedAtMs: undefined,
      archivedReason: undefined,
      updatedAtMs: Date.now()
    }
    memories.set(memoryId, updated)
    retiredIdempotencyKeys.delete(memoryId)
    return updated
  }

  const listMemories: SlackMemoryLifecycleService["listMemories"] = (opts) => {
    const wantArchived = Boolean(opts.archived)
    const qLower = opts.query?.trim().toLowerCase() ?? ""
    return [...memories.values()]
      .filter(
        (m) =>
          m.archived === wantArchived &&
          canAccessMemory(m, opts.teamId, opts.viewerChannelId, opts.viewerAccountId) &&
          (qLower.length === 0 ||
            m.text.toLowerCase().includes(qLower) ||
            m.subjectKey.includes(qLower))
      )
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
  }

  const runEmbeddingBackfillHeartbeat: SlackMemoryLifecycleService["runEmbeddingBackfillHeartbeat"] =
    async (opts) => {
      const dims = opts.dims ?? 1024
      const budgetMs = opts.maxDurationMs ?? 15_000
      const start = Date.now()
      let bucket = vectorsByModel.get(opts.targetEmbeddingModelId)
      if (!bucket) {
        bucket = new Map()
        vectorsByModel.set(opts.targetEmbeddingModelId, bucket)
      }

      const missingActive = [...memories.values()].filter(
        (m) => !m.archived && !bucket!.has(m.memoryId)
      )
      let embeddedCount = 0
      for (const m of missingActive) {
        if (Date.now() - start >= budgetMs) break
        const vec = opts.embedFn
          ? await opts.embedFn(m.text)
          : deterministicEmbedding(m.text, dims)
        setVector(opts.targetEmbeddingModelId, m.memoryId, vec)
        embeddedCount += 1
      }
      const remainingMissing = [...memories.values()].filter(
        (m) => !m.archived && !bucket!.has(m.memoryId)
      ).length
      return { embeddedCount, remainingMissing }
    }

  const markConversationStoppedWithBufferedWatches = (conversationKey: string): void => {
    stoppedConversations.add(conversationKey)
  }

  const clearConversationStoppedOnMention = (conversationKey: string): boolean =>
    stoppedConversations.delete(conversationKey)

  const isConversationStopped = (conversationKey: string): boolean =>
    stoppedConversations.has(conversationKey)

  return {
    storeOrConsolidateMemory,
    recallMemoriesForTurn,
    searchScoped,
    forgetMemory,
    restoreArchivedMemory,
    listMemories,
    runEmbeddingBackfillHeartbeat,
    markConversationStoppedWithBufferedWatches,
    clearConversationStoppedOnMention,
    isConversationStopped
  }
}
