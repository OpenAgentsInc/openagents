/**
 * Stage-1 Ranked Pointer Index, Stage-2 On-Demand Topic Recall, `<relevant-memories>`
 * Turn Injection (`<= 50ms` Budget), and Gotcha Persistence (`#14949` / `ARC-06`).
 */
import crypto from "node:crypto"
import {
  MAX_ACTIVE_MEMORY_BYTES,
  MAX_ACTIVE_MEMORY_INDEX_LINES,
  MAX_INLINE_POINTER_SUMMARY_CHARS,
  sanitizeMemoryKey,
  sanitizeMemoryTopic,
  summarizePointerLine,
  VerifiedMemoryLedger,
  type MemoryScope,
  type VerifiedMemoryFact,
  type VerifiedMemoryRecallMatch,
  type VerifiedMemoryTopicRecord
} from "@openagentsinc/agent/verifiedMemory.ts"
import type { PsionicMemoryStore } from "../chat/memoryStore.ts"
import type { HarvestedGotchaCandidate } from "../systemone/background.ts"
import {
  makeMetadataRecordKey,
  readMemoryMetadataMap,
  scanForSecretPatterns,
  writeMemoryMetadataMap,
  type MemoryFactMetadataRecord
} from "./extraction.ts"
import type { MemoryPrefetchHandle, PrefetchedMemoryEntry } from "./prefetch.ts"

export const DEFAULT_MEMORY_PREFETCH_BUDGET_MS = 50

export interface FormatRelevantMemoryOptions {
  readonly maxBytes?: number | undefined
  readonly memoryStore?: PsionicMemoryStore | undefined
}

function tokenizeRecallQuery(raw: string): ReadonlyArray<string> {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, " ")
    .split(/\s+/)
    .filter((tok) => tok.length >= 3)
}

function lookupStage2TopicFromStore(
  store: PsionicMemoryStore | undefined,
  scope: MemoryScope,
  key: string
): VerifiedMemoryTopicRecord | undefined {
  if (!store || !store.enabled) return undefined
  const ledger =
    scope === "user"
      ? new VerifiedMemoryLedger(store.userLogPath)
      : new VerifiedMemoryLedger(store.projectLogPath)
  const recalled = ledger.recallTopic(key, {
    scope,
    ...(scope === "project" ? { projectRoot: store.projectRoot } : {})
  })
  return recalled.entries.find((e) => e.key === key && e.scope === scope)
}

export function formatRelevantMemorySection(
  entries: ReadonlyArray<
    | PrefetchedMemoryEntry
    | VerifiedMemoryRecallMatch
    | {
        readonly fact: VerifiedMemoryFact
        readonly score?: number | undefined
        readonly metadata?: MemoryFactMetadataRecord | undefined
        readonly topicRecord?: VerifiedMemoryTopicRecord | undefined
      }
  >,
  options: FormatRelevantMemoryOptions = {}
): string {
  if (entries.length === 0) return ""
  const cap = Math.max(256, Math.floor(options.maxBytes ?? 2_048))
  const header = "<relevant-memories>"
  const footer = "\n</relevant-memories>"
  const lines: Array<string> = [header]
  let used = header.length + footer.length

  for (const entry of entries) {
    const fact = entry.fact
    const meta = "metadata" in entry ? entry.metadata : undefined
    const explicitTopic = "topicRecord" in entry ? entry.topicRecord : undefined
    const resolvedTopicRec =
      explicitTopic ??
      (fact.hasTopicPayload
        ? lookupStage2TopicFromStore(options.memoryStore, fact.scope, fact.key)
        : undefined)
    const typeTag = meta?.type ? `/${meta.type}` : ""
    const rawDetail = resolvedTopicRec?.content ?? fact.value
    const compactDetail = rawDetail.replace(/\s+/g, " ").trim().slice(0, 360)
    const topicSlug =
      resolvedTopicRec?.topic ?? fact.topic ?? sanitizeMemoryTopic(undefined, fact.key)
    const line = `- [${fact.scope}${typeTag}] ${fact.key} [topic/${topicSlug}]: ${compactDetail}`
    if (used + line.length + 1 > cap) break
    lines.push(line)
    used += line.length + 1
  }

  if (lines.length <= 1) return ""
  return `${lines.join("\n")}${footer}`
}

export async function resolveTurnMemoryPrefetchSection(
  handle: MemoryPrefetchHandle | undefined,
  options: {
    readonly query: string
    readonly budgetMs?: number | undefined
    readonly maxBytes?: number | undefined
    readonly memoryStore?: PsionicMemoryStore | undefined
  }
): Promise<string> {
  if (!handle || handle.isDisposed()) return ""
  const queryTokens = tokenizeRecallQuery(options.query)
  if (queryTokens.length === 0) return ""

  const boundedBudgetMs = Math.max(
    1,
    Math.min(
      DEFAULT_MEMORY_PREFETCH_BUDGET_MS,
      Math.floor(options.budgetMs ?? DEFAULT_MEMORY_PREFETCH_BUDGET_MS)
    )
  )
  const settled = handle.peek() ?? (await handle.awaitResult(boundedBudgetMs))
  if (!settled.ok || settled.aborted || settled.entries.length === 0) {
    return ""
  }

  const matched = settled.entries.filter((entry) => {
    const topicRec = entry.fact.hasTopicPayload
      ? lookupStage2TopicFromStore(options.memoryStore, entry.fact.scope, entry.fact.key)
      : undefined
    const hay = `${entry.fact.key} ${entry.fact.topic ?? ""} ${entry.fact.value} ${topicRec?.content ?? ""}`.toLowerCase()
    return queryTokens.some((tok) => hay.includes(tok))
  })
  if (matched.length === 0) return ""

  return formatRelevantMemorySection(matched, {
    maxBytes: options.maxBytes,
    memoryStore: options.memoryStore
  })
}

export interface PsionicTopicRecallResult {
  readonly ok: boolean
  readonly entries: ReadonlyArray<VerifiedMemoryTopicRecord>
  readonly facts: ReadonlyArray<VerifiedMemoryFact>
  readonly formattedSection: string
  readonly error?: string | undefined
}

export function recallTopic(
  store: PsionicMemoryStore,
  keyOrTopic: string,
  options: {
    readonly scope?: MemoryScope | undefined
    readonly sessionId?: string | undefined
    readonly maxBytes?: number | undefined
  } = {}
): PsionicTopicRecallResult {
  if (!store.enabled) {
    return { ok: true, entries: [], facts: [], formattedSection: "" }
  }
  const userLedger = new VerifiedMemoryLedger(store.userLogPath)
  const projectLedger = new VerifiedMemoryLedger(store.projectLogPath)
  const userRes =
    options.scope && options.scope !== "user"
      ? { ok: true, entries: [] as ReadonlyArray<VerifiedMemoryTopicRecord>, facts: [] as ReadonlyArray<VerifiedMemoryFact> }
      : userLedger.recallTopic(keyOrTopic, { scope: "user" })
  const projRes =
    options.scope === "user"
      ? { ok: true, entries: [] as ReadonlyArray<VerifiedMemoryTopicRecord>, facts: [] as ReadonlyArray<VerifiedMemoryFact> }
      : projectLedger.recallTopic(keyOrTopic, {
          ...(options.scope ? { scope: options.scope } : {}),
          projectRoot: store.projectRoot,
          sessionId: options.sessionId
        })

  if (!userRes.ok || !projRes.ok) {
    return {
      ok: false,
      entries: [],
      facts: [],
      formattedSection: "",
      error: userRes.error ?? projRes.error
    }
  }
  const entries = [...userRes.entries, ...projRes.entries]
  const facts = [...userRes.facts, ...projRes.facts]
  const topicByScopeKey = new Map(entries.map((e) => [`${e.scope}:${e.key}`, e]))
  const formattedSection = formatRelevantMemorySection(
    facts.map((fact) => ({
      fact,
      topicRecord: topicByScopeKey.get(`${fact.scope}:${fact.key}`)
    })),
    { maxBytes: options.maxBytes, memoryStore: store }
  )
  return { ok: true, entries, facts, formattedSection }
}

export function searchRelevantMemories(
  store: PsionicMemoryStore,
  query: string,
  options: {
    readonly sessionId?: string | undefined
    readonly limit?: number | undefined
    readonly maxBytes?: number | undefined
  } = {}
): {
  readonly ok: boolean
  readonly matches: ReadonlyArray<VerifiedMemoryRecallMatch>
  readonly formattedSection: string
  readonly error?: string | undefined
} {
  if (!store.enabled) {
    return { ok: true, matches: [], formattedSection: "" }
  }
  const limit = Math.max(1, Math.min(20, Math.floor(options.limit ?? 8)))
  const userLedger = new VerifiedMemoryLedger(store.userLogPath)
  const projectLedger = new VerifiedMemoryLedger(store.projectLogPath)
  const userRes = userLedger.searchRelevantMemories(query, { limit })
  const projRes = projectLedger.searchRelevantMemories(query, {
    projectRoot: store.projectRoot,
    sessionId: options.sessionId,
    limit
  })
  if (!userRes.ok || !projRes.ok) {
    return {
      ok: false,
      matches: [],
      formattedSection: "",
      error: userRes.error ?? projRes.error
    }
  }
  const metadataMap = readMemoryMetadataMap(store.memoryDir)
  const combined = [...userRes.matches, ...projRes.matches]
    .map((m) => {
      const meta = metadataMap[makeMetadataRecordKey(m.fact.scope, m.fact.key)]
      const confBoost = (meta?.confidence ?? 0.5) * 0.25
      return { ...m, score: Math.round((m.score + confBoost) * 1000) / 1000 }
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
  return {
    ok: true,
    matches: combined,
    formattedSection: formatRelevantMemorySection(combined, {
      maxBytes: options.maxBytes,
      memoryStore: store
    })
  }
}

export function buildRankedMemoryPointerIndex(
  store: PsionicMemoryStore,
  options: {
    readonly maxLines?: number | undefined
    readonly maxBytes?: number | undefined
  } = {}
): string {
  if (!store.enabled) return ""
  const facts = store.listActiveFacts()
  if (facts.length === 0) return ""
  const maxLines = Math.max(
    2,
    Math.min(MAX_ACTIVE_MEMORY_INDEX_LINES, Math.floor(options.maxLines ?? MAX_ACTIVE_MEMORY_INDEX_LINES))
  )
  const maxBytes = Math.max(
    256,
    Math.min(MAX_ACTIVE_MEMORY_BYTES, Math.floor(options.maxBytes ?? store.maxPromptBytes))
  )
  const metadataMap = readMemoryMetadataMap(store.memoryDir)
  const nowMs = Date.now()
  const ranked = [...facts].sort((a, b) => {
    const metaA = metadataMap[makeMetadataRecordKey(a.scope, a.key)]
    const metaB = metadataMap[makeMetadataRecordKey(b.scope, b.key)]
    const tsA = Date.parse(metaA?.extractedAt ?? a.recordedAt ?? "") || 0
    const tsB = Date.parse(metaB?.extractedAt ?? b.recordedAt ?? "") || 0
    const ageDaysA = tsA > 0 ? Math.max(0, (nowMs - tsA) / 86_400_000) : 14
    const ageDaysB = tsB > 0 ? Math.max(0, (nowMs - tsB) / 86_400_000) : 14
    const recencyA = 1 / (1 + ageDaysA * 0.1)
    const recencyB = 1 / (1 + ageDaysB * 0.1)
    const salA = (a.salience ?? 0.5) + (metaA?.confidence ?? 0.5) * 0.3
    const salB = (b.salience ?? 0.5) + (metaB?.confidence ?? 0.5) * 0.3
    const scoreA = salA * 0.65 + recencyA * 0.35
    const scoreB = salB * 0.65 + recencyB * 0.35
    if (Math.abs(scoreB - scoreA) > 1e-6) return scoreB - scoreA
    return a.key.localeCompare(b.key)
  })

  const header = "<verified_memory>\n# Active Verified Memory Pointer Index"
  const footer = "\n</verified_memory>"
  const lines: Array<string> = [header]
  let used = header.length + footer.length
  let entryLines = 0
  for (const fact of ranked) {
    if (entryLines + 2 > maxLines) break
    const summary = summarizePointerLine(fact.value, MAX_INLINE_POINTER_SUMMARY_CHARS)
    const topicSlug = fact.topic ?? sanitizeMemoryTopic(undefined, fact.key)
    const pointerText = /\[topic\/[a-z0-9_-]+\]/i.test(summary)
      ? summary
      : `${summary} [topic/${topicSlug}]`
    const line = `- ${fact.key} — ${pointerText}`
    if (used + line.length + 1 > maxBytes) break
    lines.push(line)
    used += line.length + 1
    entryLines += 1
  }
  return entryLines > 0 ? `${lines.join("\n")}${footer}` : ""
}

export interface PersistHarvestedGotchaResult {
  readonly ok: boolean
  readonly key: string
  readonly reason?: string | undefined
}

export function persistHarvestedGotchaToMemory(
  store: PsionicMemoryStore,
  gotcha: HarvestedGotchaCandidate,
  options: {
    readonly sessionId: string
    readonly turnNumber?: number | undefined
    readonly nowMs?: number | undefined
  }
): PersistHarvestedGotchaResult {
  if (!store.enabled) {
    return { ok: false, key: "", reason: "memory_disabled" }
  }
  const combined = `${gotcha.title}\n${gotcha.rule}\n${gotcha.markdownEntry}`
  const scan = scanForSecretPatterns(combined)
  if (!scan.ok) {
    return { ok: false, key: "", reason: scan.reason ?? "secret_detected" }
  }
  const slugTokens = gotcha.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 5)
  const slug =
    slugTokens.length > 0
      ? slugTokens.join("_")
      : crypto.createHash("sha256").update(gotcha.rule).digest("hex").slice(0, 10)
  const key = sanitizeMemoryKey(`gotchas_${slug}`) || "gotchas_rule"

  const projectLedger = new VerifiedMemoryLedger(store.projectLogPath)
  const existing = store.listActiveFacts().find((f) => f.scope === "project" && f.key === key)
  const fullPayload = [
    gotcha.markdownEntry,
    ...(gotcha.targetFiles.length > 0 ? [`Files: ${gotcha.targetFiles.join(", ")}`] : [])
  ].join("\n")

  const receipt = existing
    ? projectLedger.revise({
        scope: "project",
        key,
        value: fullPayload,
        topic: "gotchas",
        reason: "update",
        projectRoot: store.projectRoot
      })
    : projectLedger.remember({
        scope: "project",
        key,
        value: fullPayload,
        topic: "gotchas",
        projectRoot: store.projectRoot
      })
  store.reloadAndVerify(options.sessionId)
  if (!receipt.ok) {
    return { ok: false, key, reason: receipt.error }
  }

  try {
    const metadataMap = readMemoryMetadataMap(store.memoryDir)
    metadataMap[makeMetadataRecordKey("project", key)] = {
      type: "feedback",
      scope: "project",
      key,
      extractedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
      sourceSessionId: options.sessionId,
      turnNumber: options.turnNumber ?? 1,
      confidence: 0.92
    }
    writeMemoryMetadataMap(store.memoryDir, metadataMap)
  } catch {
    // Non-fatal metadata write error
  }

  return { ok: true, key }
}
