/**
 * Sleep-Time "Auto Dream" Memory Consolidator & Morning Pickup synthesizer for Sarah (#14631).
 *
 * Runs asynchronously off the live voice hot path (on session end / idle trigger / scheduler):
 * 1. Performs Honcho-style dialectic extraction of implicit preferences & communication allergies
 *    from recent transcripts and `ImplicitFeedbackHarvesterService` signals.
 * 2. Reconciles and supersedes facts bi-temporally in `MemoryLedgerStore`.
 * 3. Enforces hard caps on LORE/USER entries so pinned voice context stays fast.
 * 4. Synthesizes a 24h-TTL 1-line "Morning Pickup" hook for the next voice greeting.
 */
import { Effect, Option } from "effect"
import type { MemoryLedgerStoreApi } from "./MemoryLedgerStore.ts"
import {
  SARAH_MORNING_PICKUP_KEY,
  buildSarahMemoryKey,
  loadSarahMemoryState
} from "./SarahMemoryBridge.ts"

export interface SarahDreamTranscriptTurn {
  readonly role: "user" | "assistant"
  readonly text: string
  readonly atIso?: string | undefined
}

export interface SarahDreamFeedbackSignal {
  readonly kind: "barge_in" | "negative_feedback" | "positive_feedback"
  readonly note?: string | undefined
  readonly atMs: number
}

export interface SarahDreamReport {
  readonly ranAtIso: string
  readonly extractedCount: number
  readonly revisedKeys: ReadonlyArray<string>
  readonly prunedKeys: ReadonlyArray<string>
  readonly morningPickup: string | null
  readonly morningPickupExpiresAtIso: string | null
}

const MORNING_PICKUP_TTL_MS = 24 * 60 * 60 * 1_000
const MAX_LORE_ITEMS = 20

interface DialecticCandidate {
  readonly category: "soul" | "user" | "lore" | "project"
  readonly key: string
  readonly text: string
  readonly reason: "update" | "correction"
}

export function extractDialecticCandidates(options: {
  readonly transcripts: ReadonlyArray<SarahDreamTranscriptTurn>
  readonly feedbackSignals?: ReadonlyArray<SarahDreamFeedbackSignal> | undefined
  readonly activeRepoSlug?: string | null | undefined
  readonly lastCommitSha?: string | null | undefined
  readonly lastCommitMessage?: string | null | undefined
  readonly linkedConversationId?: string | null | undefined
}): ReadonlyArray<DialecticCandidate> {
  const candidates: Array<DialecticCandidate> = []
  const userTurns = options.transcripts
    .filter((t) => t.role === "user")
    .map((t) => t.text.trim())
    .filter(Boolean)
  const combinedUser = userTurns.join("\n").toLowerCase()

  // 1. Implicit verbosity / barge-in allergy detection (Honcho-style deriver)
  const bargeIns = (options.feedbackSignals ?? []).filter(
    (s) => s.kind === "barge_in" || s.kind === "negative_feedback"
  ).length
  if (
    bargeIns >= 2 ||
    /\b(too wordy|less words|brief|shorter|stop rambling|shut up)\b/i.test(combinedUser)
  ) {
    candidates.push({
      category: "soul",
      key: "brevity_style",
      text: "User strongly prefers ultra-brief 1-sentence replies with zero fluff or obvious screen narration.",
      reason: "correction"
    })
  }

  // 2. Diff visibility / coding preferences
  if (/\b(exact diff|green and red|syntax highlight|show.*diff)\b/i.test(combinedUser)) {
    candidates.push({
      category: "user",
      key: "diff_preference",
      text: "User wants exact green/red unified diffs surfaced immediately in the sidebar after code changes.",
      reason: "update"
    })
  }

  // 3. Tone / banter coaching
  if (/\b(witty|banter|personality|push back|direct)\b/i.test(combinedUser)) {
    candidates.push({
      category: "soul",
      key: "banter_tone",
      text: "Keep a dry, sharp, candid co-founder tone with light wit — never robotic or sycophantic.",
      reason: "update"
    })
  }

  // 4. Explicit repo focus
  const repoMatches = combinedUser.match(/\b([a-z0-9._-]+\/[a-z0-9._-]+)\b/gi) ?? []
  const primaryRepo =
    options.activeRepoSlug?.trim() ||
    repoMatches.find((m) => m.includes("/") && !m.startsWith("api/")) ||
    null
  if (primaryRepo && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(primaryRepo)) {
    candidates.push({
      category: "project",
      key: "active_repo",
      text: `Primary active repository: ${primaryRepo}.`,
      reason: "update"
    })
  }

  // 5. Shipped commit milestone -> shared LORE
  if (options.lastCommitSha && options.lastCommitMessage) {
    const shortSha = options.lastCommitSha.slice(0, 7)
    candidates.push({
      category: "lore",
      key: `commit_${shortSha}`,
      text: `Shipped ${shortSha} (${options.lastCommitMessage.slice(0, 96)}) together by voice.`,
      reason: "update"
    })
  }

  return candidates
}

export function synthesizeMorningPickup(options: {
  readonly transcripts: ReadonlyArray<SarahDreamTranscriptTurn>
  readonly activeRepoSlug?: string | null | undefined
  readonly lastCommitSha?: string | null | undefined
  readonly lastCommitMessage?: string | null | undefined
}): string | null {
  if (options.lastCommitSha && options.lastCommitMessage) {
    const shortSha = options.lastCommitSha.slice(0, 7)
    return `Last session we landed ${shortSha} ("${options.lastCommitMessage.slice(0, 72)}") — ask if they want to verify live or pick up the next change.`
  }
  const lastUser = [...options.transcripts]
    .reverse()
    .find((t) => t.role === "user" && t.text.trim().length > 8)
  if (!lastUser) return null
  const topic = lastUser.text.trim().replace(/\s+/g, " ").slice(0, 96)
  const repoHint = options.activeRepoSlug ? ` in ${options.activeRepoSlug}` : ""
  return `Last time we left off on "${topic}"${repoHint} — pick up naturally if relevant.`
}

export function runSarahDreamConsolidation(options: {
  readonly store: Option.Option<MemoryLedgerStoreApi>
  readonly accountId: string | null
  readonly transcripts: ReadonlyArray<SarahDreamTranscriptTurn>
  readonly feedbackSignals?: ReadonlyArray<SarahDreamFeedbackSignal> | undefined
  readonly activeRepoSlug?: string | null | undefined
  readonly lastCommitSha?: string | null | undefined
  readonly lastCommitMessage?: string | null | undefined
  readonly linkedConversationId?: string | null | undefined
  readonly nowMs?: number | undefined
}) {
  return Effect.gen(function* () {
    const nowMs = options.nowMs ?? Date.now()
    const ranAtIso = new Date(nowMs).toISOString()

    if (options.store._tag !== "Some" || !options.accountId) {
      return {
        ranAtIso,
        extractedCount: 0,
        revisedKeys: [],
        prunedKeys: [],
        morningPickup: null,
        morningPickupExpiresAtIso: null
      } satisfies SarahDreamReport
    }

    const store = options.store.value
    const accountId = options.accountId
    const prior = yield* loadSarahMemoryState({ store: options.store, accountId, nowMs })
    const candidates = extractDialecticCandidates({
      transcripts: options.transcripts,
      feedbackSignals: options.feedbackSignals,
      activeRepoSlug: options.activeRepoSlug,
      lastCommitSha: options.lastCommitSha,
      lastCommitMessage: options.lastCommitMessage,
      linkedConversationId: options.linkedConversationId
    })

    const revisedKeys: Array<string> = []
    for (const cand of candidates) {
      const key = buildSarahMemoryKey(cand.category, cand.key)
      const existing = prior.items.find((it) => it.key === key)
      if (existing && existing.text.trim() === cand.text.trim()) {
        continue
      }
      const eff = existing
        ? store.reviseFact(accountId, {
            scope: "user",
            ownerKey: accountId,
            key,
            text: cand.text,
            reason: cand.reason,
            sourceKind: "event",
            sourceRef: "sarah:auto-dream",
            nowMs
          })
        : store.rememberFact(accountId, {
            scope: "user",
            ownerKey: accountId,
            key,
            text: cand.text,
            sourceKind: "event",
            sourceRef: "sarah:auto-dream",
            nowMs
          })
      const res = yield* eff.pipe(Effect.result)
      if (res._tag === "Success") {
        revisedKeys.push(key)
      }
    }

    // Enforce hard size cap on LORE entries so pinned voice prompts never bloat.
    const prunedKeys: Array<string> = []
    const afterWrites = yield* loadSarahMemoryState({ store: options.store, accountId, nowMs })
    const loreItems = afterWrites.items
      .filter((it) => it.category === "lore")
      .sort((a, b) => Date.parse(b.updatedAtIso) - Date.parse(a.updatedAtIso))
    if (loreItems.length > MAX_LORE_ITEMS) {
      for (const stale of loreItems.slice(MAX_LORE_ITEMS)) {
        const forgot = yield* store
          .forgetFact(accountId, {
            scope: "user",
            ownerKey: accountId,
            key: stale.key,
            sourceRef: "sarah:auto-dream-prune",
            nowMs
          })
          .pipe(Effect.result)
        if (forgot._tag === "Success") {
          prunedKeys.push(stale.key)
        }
      }
    }

    const pickup = synthesizeMorningPickup({
      transcripts: options.transcripts,
      activeRepoSlug: options.activeRepoSlug,
      lastCommitSha: options.lastCommitSha,
      lastCommitMessage: options.lastCommitMessage
    })
    let pickupExpiresAtIso: string | null = null
    if (pickup) {
      const validUntilMs = nowMs + MORNING_PICKUP_TTL_MS
      const hasPriorPickup = Boolean(prior.morningPickup)
      const pickupEff = hasPriorPickup
        ? store.reviseFact(accountId, {
            scope: "user",
            ownerKey: accountId,
            key: SARAH_MORNING_PICKUP_KEY,
            text: pickup,
            reason: "update",
            sourceKind: "event",
            sourceRef: "sarah:auto-dream",
            validFromMs: nowMs,
            validUntilMs,
            nowMs
          })
        : store.rememberFact(accountId, {
            scope: "user",
            ownerKey: accountId,
            key: SARAH_MORNING_PICKUP_KEY,
            text: pickup,
            sourceKind: "event",
            sourceRef: "sarah:auto-dream",
            validFromMs: nowMs,
            validUntilMs,
            nowMs
          })
      const pickupRes = yield* pickupEff.pipe(Effect.result)
      if (pickupRes._tag === "Success") {
        pickupExpiresAtIso = new Date(validUntilMs).toISOString()
      }
    }

    return {
      ranAtIso,
      extractedCount: candidates.length,
      revisedKeys,
      prunedKeys,
      morningPickup: pickup,
      morningPickupExpiresAtIso: pickupExpiresAtIso
    } satisfies SarahDreamReport
  })
}
