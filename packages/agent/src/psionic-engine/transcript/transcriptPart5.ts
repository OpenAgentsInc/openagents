import { agentEnvRuntime } from "../../agentEnvConfig.ts"
import fs from "node:fs"
import path from "node:path"
import { performance } from "node:perf_hooks"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import { normalizeSessionTag, normalizeSessionTags, parseCatalogSearchQuery, redactCatalogSecrets, resolveSessionCatalogDbPath, runSyncWithSessionCatalog, type CatalogFileState, type CatalogFtsTurnEntry, type SessionCatalogServiceShape, type UpsertCatalogSessionInput } from "../sqlite/index.ts"
import { PSIONIC_SUBAGENT_SIDECHAIN_SCHEMA } from "@openagentsinc/shared/psionic-code-wire.ts"
import { makeAgentId, makeSessionId, type AgentId, type SessionId } from "../contracts.ts"
import { ChatToolCall, type ChatEndpoint, type ChatMessage } from "../providers/index.ts"
import { resolveSubagentSidechainPaths, isSessionTranscriptJsonlFile, resolveSessionsDir, type PersistedTodoItem, type SessionTranscriptWriter, type SubagentSidechainTranscript, type TranscriptRecord, type SubagentSidechainMeta, type SavedSessionSummary, type SearchSavedSessionsOptions, type SavedSessionSearchHit, type LoadedSession } from "./transcriptPart1.ts"
import { readCatalogMetadataFast, readSessionSummaryFast } from "./transcriptPart2.ts"
import { dirCatalogSyncStates, WARM_ROLLING_STAT_BUDGET, readCatalogSessionWithFts, FTS_BACKFILL_CHUNK_LIMIT, METADATA_BACKFILL_CHUNK_LIMIT, catalogRecordToSavedSessionSummary, DEFAULT_FTS_BACKFILL_MAX_FILES_PER_CALL, parseSessionFile, type SyncedFileStamp } from "./transcriptPart3.ts"
import { createSessionTranscript, makeTranscriptWriter } from "./transcriptPart4.ts"
export function forkSessionTranscript(options: {
  readonly parentSessionId: SessionId | string
  readonly cwd: string
  readonly endpoint: ChatEndpoint
  readonly history: ReadonlyArray<ChatMessage>
  readonly homeDir?: string | undefined
  readonly sessionsDir?: string | undefined
  readonly sessionId?: string | undefined
  readonly sessionName?: string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly todos?: ReadonlyArray<PersistedTodoItem> | undefined
  readonly sentSystemPrompt?: string | undefined
  readonly sentInlineToolsJson?: string | undefined
  readonly enabled?: boolean | undefined
}): SessionTranscriptWriter | undefined {
  const forked = createSessionTranscript({
    cwd: options.cwd,
    endpoint: options.endpoint,
    homeDir: options.homeDir,
    sessionsDir: options.sessionsDir,
    sessionId: options.sessionId,
    parentSessionId: options.parentSessionId,
    tags: options.tags,
    sentSystemPrompt: options.sentSystemPrompt,
    sentInlineToolsJson: options.sentInlineToolsJson,
    enabled: options.enabled
  })
  if (!forked) return undefined
  let turnNum = 0
  let roundNum = 0
  const pendingToolCalls = new Map<string, ChatToolCall>()
  for (const msg of options.history) {
    if (msg.role === "user") {
      turnNum += 1
      roundNum = 0
      pendingToolCalls.clear()
      forked.recordUserPrompt(turnNum, msg.content)
    } else if (msg.role === "assistant") {
      roundNum += 1
      const hasToolCalls = msg.toolCalls !== undefined && msg.toolCalls.length > 0
      pendingToolCalls.clear()
      if (hasToolCalls && msg.toolCalls) {
        for (const call of msg.toolCalls) pendingToolCalls.set(call.id, call)
      }
      forked.recordAssistantTurn({
        turn: Math.max(1, turnNum),
        text: msg.content,
        reasoning: msg.reasoningContent ?? "",
        rounds: roundNum,
        forcedSynthesis: false,
        ...(hasToolCalls && msg.toolCalls ? { toolCalls: msg.toolCalls } : {}),
        ...(msg.thoughtSignature ? { thoughtSignature: msg.thoughtSignature } : {}),
        ...(msg.thoughtSignatureModelId
          ? { thoughtSignatureModelId: msg.thoughtSignatureModelId }
          : {})
      })
    } else if (msg.role === "tool") {
      const call = msg.toolCallId ? pendingToolCalls.get(msg.toolCallId) : undefined
      const toolName = msg.toolName ?? call?.name ?? "tool"
      const toolId =
        msg.toolCallId ?? call?.id ?? `tool_${Math.max(1, turnNum)}_${Math.max(1, roundNum)}`
      const firstLine = msg.content.split("\n")[0]?.trim().slice(0, 120) ?? ""
      forked.recordToolCall({
        turn: Math.max(1, turnNum),
        round: Math.max(1, roundNum),
        id: toolId,
        name: toolName,
        arguments: call?.arguments ?? "{}",
        summary: "",
        deduped: false,
        ok: !msg.content.startsWith("Error:"),
        preview: firstLine,
        durationMs: 0,
        content: msg.content
      })
    }
  }
  if (options.sessionName !== undefined) {
    forked.recordSessionRename?.(options.sessionName)
  }
  if (options.tags && options.tags.length > 0) {
    forked.recordSessionTags?.(options.tags)
  }
  if (options.todos && options.todos.length > 0) {
    forked.recordTodoSnapshot?.(options.todos)
  }
  forked.flushSync()
  return forked
}
export function createSubagentSidechainTranscript(options: {
  readonly parentTranscriptFilePath: string
  readonly parentSessionId: SessionId | string
  readonly subagentId: AgentId | string
  readonly subagentType: string
  readonly description: string
  readonly cwd: string
  readonly endpoint: ChatEndpoint
  readonly reasoningEffort?: string | undefined
  readonly permissionMode?: string | undefined
  readonly forkMode?: string | undefined
  readonly worktreePath?: string | undefined
}): SubagentSidechainTranscript {
  const brandedParentSessionId = makeSessionId(options.parentSessionId)
  const brandedSubagentId = makeAgentId(options.subagentId)
  const sidechainSessionId = makeSessionId(brandedSubagentId)
  const { dir, jsonlPath, metaPath } = resolveSubagentSidechainPaths(
    options.parentTranscriptFilePath,
    brandedParentSessionId,
    brandedSubagentId
  )
  const startedAt = new Date().toISOString()
  const startRecord: TranscriptRecord = {
    type: "session_start",
    ts: startedAt,
    sessionId: sidechainSessionId,
    cwd: options.cwd,
    provider: options.endpoint.provider,
    model: options.endpoint.model,
    baseUrl: options.endpoint.baseUrl
  }
  let currentMeta: SubagentSidechainMeta = {
    schema: PSIONIC_SUBAGENT_SIDECHAIN_SCHEMA,
    parentSessionId: brandedParentSessionId,
    parentTranscriptPath: options.parentTranscriptFilePath,
    subagentId: brandedSubagentId,
    subagentType: options.subagentType,
    description: options.description,
    cwd: options.cwd,
    provider: options.endpoint.provider,
    model: options.endpoint.model,
    baseUrl: options.endpoint.baseUrl,
    ...(options.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
    ...(options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
    ...(options.forkMode !== undefined ? { forkMode: options.forkMode } : {}),
    ...(options.worktreePath !== undefined ? { worktreePath: options.worktreePath } : {}),
    status: "running",
    startedAt
  }
  const flushMeta = (): void => {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(metaPath, `${JSON.stringify(currentMeta, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600
      })
    } catch {
    }
  }
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.appendFileSync(jsonlPath, `${JSON.stringify(startRecord)}\n`, { mode: 0o600 })
  } catch {
  }
  flushMeta()
  return {
    writer: makeTranscriptWriter(dir, jsonlPath, sidechainSessionId, {
      materialized: true,
      initialLastUuid: startRecord.uuid ?? null
    }),
    jsonlPath,
    metaPath,
    writeMeta(patch) {
      currentMeta = {
        ...currentMeta,
        ...patch,
        schema: PSIONIC_SUBAGENT_SIDECHAIN_SCHEMA
      }
      flushMeta()
    }
  }
}
function reconcileSessionsDirectoryWithCatalog(
  sessionsDir: string,
  catalog: SessionCatalogServiceShape,
  options: {
    readonly cwdFilter?: string | undefined
    readonly requireFts: boolean
    readonly maxFiles: number
    readonly minMatchingTarget?: number | undefined
  }
): {
  readonly indexed: number
  readonly removed: number
  readonly remaining: number
} {
  const dirKey = path.resolve(sessionsDir)
  const dbPath = resolveSessionCatalogDbPath(dirKey)
  let dbStat: fs.Stats | undefined
  try {
    dbStat = fs.statSync(dbPath)
  } catch {
  }
  const dirStat = fs.statSync(dirKey)
  let state = dirCatalogSyncStates.get(dirKey)
  if (
    state &&
    dbStat &&
    (state.dbIno !== dbStat.ino || state.dbDev !== dbStat.dev)
  ) {
    state = undefined
    dirCatalogSyncStates.delete(dirKey)
  }
  if (
    state &&
    state.dirMtimeMs === dirStat.mtimeMs &&
    !state.pendingMetadataBackfill &&
    (!options.requireFts || !state.pendingFtsBackfill)
  ) {
    const totalKnown = state.knownFiles.length
    if (totalKnown === 0) {
      return { indexed: 0, removed: 0, remaining: 0 }
    }
    const probeCount =
      totalKnown <= WARM_ROLLING_STAT_BUDGET * 2 ? totalKnown : WARM_ROLLING_STAT_BUDGET
    const changedFiles: Array<{ readonly filePath: string; readonly stat: fs.Stats }> = []
    const vanishedPaths: Array<string> = []
    for (let i = 0; i < probeCount; i += 1) {
      const idx = (state.rollingCursor + i) % totalKnown
      const candidatePath = state.knownFiles[idx]!
      const prevStamp = state.fileStamps.get(candidatePath)
      try {
        const st = fs.statSync(candidatePath)
        if (!st.isFile() || st.size <= 0) {
          vanishedPaths.push(candidatePath)
          continue
        }
        if (
          !prevStamp ||
          prevStamp.mtimeMs !== st.mtimeMs ||
          prevStamp.size !== st.size ||
          (options.requireFts && !prevStamp.ftsIndexed)
        ) {
          changedFiles.push({ filePath: candidatePath, stat: st })
        }
      } catch {
        vanishedPaths.push(candidatePath)
      }
    }
    state.rollingCursor = (state.rollingCursor + probeCount) % Math.max(1, totalKnown)
    if (changedFiles.length === 0 && vanishedPaths.length === 0) {
      return { indexed: 0, removed: 0, remaining: 0 }
    }
    let removed = 0
    if (vanishedPaths.length > 0) {
      removed = agentEnvRuntime.runSync(catalog.removeSessionsByPaths(vanishedPaths))
      for (const vp of vanishedPaths) {
        state.fileStamps.delete(vp)
      }
      state.knownFiles = [...state.fileStamps.keys()]
    }
    let indexed = 0
    if (changedFiles.length > 0) {
      const batch: Array<UpsertCatalogSessionInput> = []
      for (const item of changedFiles) {
        if (options.requireFts) {
          const parsed = readCatalogSessionWithFts(item.filePath, item.stat)
          if (parsed) {
            batch.push(parsed)
            state.fileStamps.set(item.filePath, {
              mtimeMs: item.stat.mtimeMs,
              size: item.stat.size,
              ftsIndexed: true
            })
          }
        } else {
          const res = readCatalogMetadataFast(item.filePath, item.stat, options.cwdFilter)
          if (res.status === "ok") {
            batch.push(res.catalogInput)
            state.fileStamps.set(item.filePath, {
              mtimeMs: item.stat.mtimeMs,
              size: item.stat.size,
              ftsIndexed: false
            })
          } else if (res.status === "skipped-cwd") {
            state.pendingMetadataBackfill = true
            state.pendingFtsBackfill = true
          }
        }
      }
      if (batch.length > 0) {
        indexed = agentEnvRuntime.runSync(catalog.upsertBatch(batch))
      }
    }
    try {
      state.dirMtimeMs = fs.statSync(dirKey).mtimeMs
    } catch {
    }
    return { indexed, removed, remaining: 0 }
  }
  const names = fs
    .readdirSync(dirKey)
    .filter((name) => isSessionTranscriptJsonlFile(name))
  const dbStates: ReadonlyMap<string, CatalogFileState> = agentEnvRuntime.runSync(catalog.getFileStates())
  const presentPaths = new Set<string>()
  const dirtyCandidates: Array<{
    readonly name: string
    readonly filePath: string
    readonly stat: fs.Stats
    readonly prevFtsIndexed: boolean
  }> = []
  const nextStamps = new Map<string, SyncedFileStamp>()
  for (const name of names) {
    const filePath = path.resolve(dirKey, name)
    try {
      const st = fs.statSync(filePath)
      if (!st.isFile() || st.size <= 0) continue
      presentPaths.add(filePath)
      const dbEntry = dbStates.get(filePath)
      const upToDateMeta =
        dbEntry !== undefined &&
        dbEntry.fileMtimeMs === st.mtimeMs &&
        dbEntry.fileSizeBytes === st.size
      const upToDate = upToDateMeta && (!options.requireFts || dbEntry.ftsIndexed)
      if (upToDate && dbEntry !== undefined) {
        nextStamps.set(filePath, {
          mtimeMs: st.mtimeMs,
          size: st.size,
          ftsIndexed: dbEntry.ftsIndexed
        })
      } else {
        dirtyCandidates.push({
          name,
          filePath,
          stat: st,
          prevFtsIndexed: upToDateMeta && dbEntry?.ftsIndexed === true
        })
      }
    } catch {
    }
  }
  const vanishedFromDisk: Array<string> = []
  for (const existingPath of dbStates.keys()) {
    if (!presentPaths.has(existingPath)) {
      vanishedFromDisk.push(existingPath)
    }
  }
  let removed = 0
  if (vanishedFromDisk.length > 0) {
    removed = agentEnvRuntime.runSync(catalog.removeSessionsByPaths(vanishedFromDisk))
  }
  dirtyCandidates.sort(
    (a, b) => b.stat.mtimeMs - a.stat.mtimeMs || b.name.localeCompare(a.name)
  )
  const chunkSize = options.requireFts ? FTS_BACKFILL_CHUNK_LIMIT : METADATA_BACKFILL_CHUNK_LIMIT
  let processedCandidates = 0
  let indexedCount = 0
  let matchingCwdCount = 0
  let skippedAnyByCwd = false
  if (options.cwdFilter !== undefined) {
    for (const [, entry] of dbStates) {
      if (presentPaths.has(entry.filePath) && entry.cwd === options.cwdFilter) {
        matchingCwdCount += 1
      }
    }
  }
  while (processedCandidates < dirtyCandidates.length) {
    const reachedFileBudget = processedCandidates >= options.maxFiles
    const satisfiedTarget =
      options.minMatchingTarget === undefined || matchingCwdCount >= options.minMatchingTarget
    if (reachedFileBudget && satisfiedTarget) {
      break
    }
    const slice = dirtyCandidates.slice(processedCandidates, processedCandidates + chunkSize)
    processedCandidates += slice.length
    const batchInputs: Array<UpsertCatalogSessionInput> = []
    for (const cand of slice) {
      if (options.requireFts) {
        const parsed = readCatalogSessionWithFts(cand.filePath, cand.stat)
        if (!parsed) continue
        batchInputs.push(parsed)
        nextStamps.set(cand.filePath, {
          mtimeMs: cand.stat.mtimeMs,
          size: cand.stat.size,
          ftsIndexed: true
        })
        if (options.cwdFilter !== undefined && parsed.cwd === options.cwdFilter) {
          matchingCwdCount += 1
        }
      } else {
        const res = readCatalogMetadataFast(cand.filePath, cand.stat, options.cwdFilter)
        if (res.status === "skipped-cwd") {
          skippedAnyByCwd = true
          continue
        }
        if (res.status !== "ok") continue
        batchInputs.push(res.catalogInput)
        nextStamps.set(cand.filePath, {
          mtimeMs: cand.stat.mtimeMs,
          size: cand.stat.size,
          ftsIndexed: cand.prevFtsIndexed
        })
        if (options.cwdFilter !== undefined && res.catalogInput.cwd === options.cwdFilter) {
          matchingCwdCount += 1
        }
      }
    }
    if (batchInputs.length > 0) {
      indexedCount += agentEnvRuntime.runSync(catalog.upsertBatch(batchInputs))
    }
  }
  const remaining = Math.max(0, dirtyCandidates.length - processedCandidates) + (skippedAnyByCwd ? 1 : 0)
  const anyMissingFts = [...nextStamps.values()].some((s) => !s.ftsIndexed)
  let refreshedDbIno = dbStat?.ino ?? 0
  let refreshedDbDev = dbStat?.dev ?? 0
  let refreshedDirMtime = dirStat.mtimeMs
  try {
    refreshedDirMtime = fs.statSync(dirKey).mtimeMs
    const latestDbStat = fs.statSync(dbPath)
    refreshedDbIno = latestDbStat.ino
    refreshedDbDev = latestDbStat.dev
  } catch {
  }
  dirCatalogSyncStates.set(dirKey, {
    dbIno: refreshedDbIno,
    dbDev: refreshedDbDev,
    dirMtimeMs: refreshedDirMtime,
    fileStamps: nextStamps,
    knownFiles: [...presentPaths],
    pendingMetadataBackfill: remaining > 0,
    pendingFtsBackfill: remaining > 0 || anyMissingFts,
    rollingCursor: 0
  })
  return { indexed: indexedCount, removed, remaining }
}
function directoryHasAnyJsonlOrCatalog(dir: string): boolean {
  const dbPath = resolveSessionCatalogDbPath(dir)
  if (fs.existsSync(dbPath)) return true
  const entries = fs.readdirSync(dir)
  return entries.some((name) => isSessionTranscriptJsonlFile(name))
}
function listSavedSessionsJsonlFallback(
  dir: string,
  options: {
    readonly cwd?: string | undefined
    readonly limit?: number | undefined
    readonly includeEmpty?: boolean | undefined
    readonly tag?: string | undefined
    readonly parentSessionId?: string | undefined
  }
): ReadonlyArray<SavedSessionSummary> {
  let names: Array<string>
  try {
    names = fs.readdirSync(dir).filter((name) => isSessionTranscriptJsonlFile(name))
  } catch {
    return []
  }
  const candidates: Array<{
    readonly name: string
    readonly filePath: string
    readonly stat: fs.Stats
  }> = []
  for (const name of names) {
    const filePath = path.join(dir, name)
    try {
      const stat = fs.statSync(filePath)
      if (!stat.isFile() || stat.size <= 0) continue
      candidates.push({ name, filePath, stat })
    } catch {
    }
  }
  candidates.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs || b.name.localeCompare(a.name))
  const results: Array<SavedSessionSummary> = []
  const maxItems = options.limit ?? 20
  const normalizedTag = options.tag ? normalizeSessionTag(options.tag) : ""
  const parentFilter = options.parentSessionId?.trim() ?? ""
  for (const candidate of candidates) {
    const summary = readSessionSummaryFast(candidate.filePath, candidate.stat, options.cwd)
    if (!summary) continue
    if (options.includeEmpty !== true && summary.turns === 0 && !summary.sessionName) continue
    if (options.cwd && summary.cwd !== options.cwd) continue
    if (normalizedTag.length > 0 && !(summary.tags ?? []).includes(normalizedTag)) continue
    if (parentFilter.length > 0 && summary.parentSessionId !== parentFilter) continue
    results.push(summary)
    if (results.length >= maxItems) break
  }
  return results
}
export function listSavedSessions(
  options: {
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
    readonly sessionsDir?: string | undefined
    readonly limit?: number | undefined
    readonly includeEmpty?: boolean | undefined
    readonly tag?: string | undefined
    readonly parentSessionId?: string | undefined
    readonly disableSqlite?: boolean | undefined
  } = {}
): ReadonlyArray<SavedSessionSummary> {
  const dir = options.sessionsDir ? path.resolve(options.sessionsDir) : resolveSessionsDir(options.homeDir)
  if (!fs.existsSync(dir)) return []
  if (options.disableSqlite === true) {
    return listSavedSessionsJsonlFallback(dir, options)
  }
  try {
    if (!directoryHasAnyJsonlOrCatalog(dir)) return []
    const maxItems = options.limit ?? 20
    const dbPath = resolveSessionCatalogDbPath(dir)
    if (fs.existsSync(dbPath) && !fs.statSync(dbPath).isFile()) {
      return listSavedSessionsJsonlFallback(dir, options)
    }
    const rows = runSyncWithSessionCatalog(dbPath, (catalog) =>
      Effect.suspend(() => {
        reconcileSessionsDirectoryWithCatalog(dir, catalog, {
          cwdFilter: options.cwd,
          requireFts: false,
          maxFiles: Math.max(METADATA_BACKFILL_CHUNK_LIMIT * 2, maxItems * 2),
          minMatchingTarget: maxItems
        })
        return catalog.listSessions({
          cwd: options.cwd,
          limit: maxItems,
          includeEmpty: options.includeEmpty,
          tag: options.tag,
          parentSessionId: options.parentSessionId
        })
      })
    )
    return rows.map(catalogRecordToSavedSessionSummary)
  } catch {
    return listSavedSessionsJsonlFallback(dir, options)
  }
}
function searchSavedSessionsJsonlFallback(
  dir: string,
  query: string,
  options: SearchSavedSessionsOptions
): ReadonlyArray<SavedSessionSearchHit> {
  const parsedQuery = parseCatalogSearchQuery(query)
  const explicitTag = options.tag ? normalizeSessionTag(options.tag) : ""
  const requiredTags = normalizeSessionTags([
    ...parsedQuery.requiredTags,
    ...(explicitTag.length > 0 ? [explicitTag] : [])
  ])
  const terms = query
    .replace(/(?:^|\s)(?:tag:|#)[A-Za-z0-9._/-]+/g, " ")
    .trim()
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((t) => t.length > 0 && t !== "and" && t !== "or" && t !== "not")
  if (terms.length === 0 && requiredTags.length === 0) return []
  let names: Array<string>
  try {
    names = fs.readdirSync(dir).filter((name) => isSessionTranscriptJsonlFile(name))
  } catch {
    return []
  }
  const candidates: Array<{
    readonly name: string
    readonly filePath: string
    readonly stat: fs.Stats
  }> = []
  for (const name of names) {
    const filePath = path.join(dir, name)
    try {
      const stat = fs.statSync(filePath)
      if (stat.isFile() && stat.size > 0) {
        candidates.push({ name, filePath, stat })
      }
    } catch {
    }
  }
  candidates.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs || b.name.localeCompare(a.name))
  const limit = Math.max(1, options.limit ?? 20)
  const hits: Array<SavedSessionSearchHit> = []
  for (const cand of candidates) {
    const extracted = readCatalogSessionWithFts(cand.filePath, cand.stat)
    if (!extracted) continue
    if (options.cwd !== undefined && extracted.cwd !== options.cwd) continue
    const sessionTags = extracted.tags ?? []
    if (requiredTags.length > 0 && !requiredTags.every((t) => sessionTags.includes(t))) continue
    const summary: SavedSessionSummary = {
      sessionId: makeSessionId(extracted.sessionId),
      filePath: extracted.filePath,
      cwd: extracted.cwd,
      provider: extracted.provider,
      model: extracted.model,
      startedAt: extracted.startedAt,
      updatedAt: extracted.updatedAt,
      turns: extracted.turns,
      firstPrompt: extracted.sessionName ?? extracted.firstPrompt,
      totalTokens: extracted.totalTokens,
      ...(extracted.sessionName ? { name: extracted.sessionName, sessionName: extracted.sessionName } : {}),
      ...(sessionTags.length > 0 ? { tags: sessionTags } : {}),
      ...(extracted.parentSessionId
        ? { parentSessionId: makeSessionId(extracted.parentSessionId) }
        : {})
    }
    if (terms.length === 0) {
      hits.push({
        session: summary,
        rank: 0,
        matchedTurn: 0,
        matchedKind: "meta",
        preview: sessionTags.map((t) => `#${t}`).join(" ")
      })
      if (hits.length >= limit) break
      continue
    }
    const metaText = `${extracted.sessionName ?? ""} ${extracted.firstPrompt} ${sessionTags.join(" ")}`.toLowerCase()
    if (terms.every((t) => metaText.includes(t))) {
      hits.push({
        session: summary,
        rank: -10,
        matchedTurn: 0,
        matchedKind: "meta",
        preview: (extracted.sessionName ?? extracted.firstPrompt).slice(0, 180)
      })
      if (hits.length >= limit) break
      continue
    }
    let matchedEntry: CatalogFtsTurnEntry | undefined
    for (const entry of extracted.turnEntries ?? []) {
      const hay = redactCatalogSecrets(
        `${entry.userText ?? ""} ${entry.assistantText ?? ""} ${entry.summaryText ?? ""}`
      ).toLowerCase()
      if (terms.every((t) => hay.includes(t))) {
        matchedEntry = entry
        break
      }
    }
    if (matchedEntry) {
      const rawPreview = redactCatalogSecrets(
        matchedEntry.userText ?? matchedEntry.assistantText ?? matchedEntry.summaryText ?? ""
      )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 180)
      hits.push({
        session: summary,
        rank: -1,
        matchedTurn: matchedEntry.turnNumber,
        matchedKind: matchedEntry.entryKind,
        preview: rawPreview
      })
      if (hits.length >= limit) break
    }
  }
  return hits
}
export function searchSavedSessions(
  query: string,
  options: SearchSavedSessionsOptions = {}
): ReadonlyArray<SavedSessionSearchHit> {
  if (!query || query.trim().length === 0) return []
  const dir = options.sessionsDir ? path.resolve(options.sessionsDir) : resolveSessionsDir(options.homeDir)
  if (!fs.existsSync(dir)) return []
  if (options.disableSqlite === true) {
    return searchSavedSessionsJsonlFallback(dir, query, options)
  }
  try {
    if (!directoryHasAnyJsonlOrCatalog(dir)) return []
    const maxItems = options.limit ?? 20
    const dbPath = resolveSessionCatalogDbPath(dir)
    if (fs.existsSync(dbPath) && !fs.statSync(dbPath).isFile()) {
      return searchSavedSessionsJsonlFallback(dir, query, options)
    }
    const searchRes = runSyncWithSessionCatalog(dbPath, (catalog) =>
      Effect.suspend(() => {
        reconcileSessionsDirectoryWithCatalog(dir, catalog, {
          cwdFilter: options.cwd,
          requireFts: true,
          maxFiles:
            options.backfillAll === true
              ? Number.MAX_SAFE_INTEGER
              : DEFAULT_FTS_BACKFILL_MAX_FILES_PER_CALL
        })
        return catalog.searchSessions({
          query,
          cwd: options.cwd,
          limit: maxItems,
          tag: options.tag
        })
      })
    )
    return searchRes.hits.map((hit) => ({
      session: catalogRecordToSavedSessionSummary(hit.session),
      rank: hit.rank,
      matchedTurn: hit.matchedTurn,
      matchedKind: hit.matchedKind,
      preview: hit.preview
    }))
  } catch {
    return searchSavedSessionsJsonlFallback(dir, query, options)
  }
}
export function backfillSavedSessionsCatalog(
  options: {
    readonly homeDir?: string | undefined
    readonly sessionsDir?: string | undefined
    readonly maxFiles?: number | undefined
    readonly includeFts?: boolean | undefined
  } = {}
): {
  readonly indexed: number
  readonly removed: number
  readonly remaining: number
  readonly elapsedMs: number
} {
  const started = performance.now()
  const dir = options.sessionsDir ? path.resolve(options.sessionsDir) : resolveSessionsDir(options.homeDir)
  if (!fs.existsSync(dir)) {
    return { indexed: 0, removed: 0, remaining: 0, elapsedMs: performance.now() - started }
  }
  const dbPath = resolveSessionCatalogDbPath(dir)
  const res = runSyncWithSessionCatalog(dbPath, (catalog) =>
    Effect.suspend(() => {
      const reconciled = reconcileSessionsDirectoryWithCatalog(dir, catalog, {
        requireFts: options.includeFts !== false,
        maxFiles: options.maxFiles ?? Number.MAX_SAFE_INTEGER
      })
      return Effect.flatMap(catalog.listSessions({ limit: 1 }), () =>
        options.includeFts !== false
          ? Effect.map(catalog.searchSessions({ query: "warmup", limit: 1 }), () => reconciled)
          : Effect.succeed(reconciled)
      )
    })
  )
  for (let w = 0; w < 10; w += 1) {
    const sample = listSavedSessions({ sessionsDir: dir, limit: 20 })
    const sampleCwd = sample[0]?.cwd ?? ""
    listSavedSessions({ sessionsDir: dir, cwd: sampleCwd, limit: 20 })
    if (options.includeFts !== false) {
      const sampleWord = sample[0]?.firstPrompt.split(/\s+/)[0] ?? "session"
      searchSavedSessions(sampleWord, { sessionsDir: dir, limit: 20 })
    }
  }
  return {
    ...res,
    elapsedMs: performance.now() - started
  }
}
export function loadSavedSession(
  selector: string | undefined,
  options: {
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
    readonly sessionsDir?: string | undefined
  } = {}
): LoadedSession | undefined {
  const trimmed = selector?.trim() ?? ""
  const cwdSessions = listSavedSessions({
    cwd: options.cwd,
    homeDir: options.homeDir,
    sessionsDir: options.sessionsDir,
    limit: 50
  })
  if (trimmed.length === 0 || trimmed === "latest") {
    const newest = cwdSessions[0]
    return newest ? parseSessionFile(newest.filePath) : undefined
  }
  const numeric = Number.parseInt(trimmed, 10)
  if (Number.isInteger(numeric) && String(numeric) === trimmed && numeric >= 1) {
    const byIndex = cwdSessions[numeric - 1]
    if (byIndex) return parseSessionFile(byIndex.filePath)
  }
  const allSessions = [
    ...cwdSessions,
    ...listSavedSessions({
      cwd: options.cwd,
      homeDir: options.homeDir,
      sessionsDir: options.sessionsDir,
      includeEmpty: true,
      limit: 80
    }),
    ...listSavedSessions({
      homeDir: options.homeDir,
      sessionsDir: options.sessionsDir,
      includeEmpty: true,
      limit: 80
    })
  ]
  const seen = new Set<string>()
  const lower = trimmed.toLowerCase()
  for (const item of allSessions) {
    if (seen.has(item.sessionId)) continue
    seen.add(item.sessionId)
    const idLower = item.sessionId.toLowerCase()
    const titleLower = item.sessionName?.toLowerCase()
    if (
      idLower === lower ||
      idLower.endsWith(lower) ||
      idLower.includes(lower) ||
      (titleLower !== undefined && (titleLower === lower || titleLower.includes(lower)))
    ) {
      return parseSessionFile(item.filePath)
    }
  }
  return undefined
}
export const loadSessionTranscript = loadSavedSession
export interface MarkdownToolCallMetadata {
  readonly id: string
  readonly ok?: boolean | undefined
  readonly durationMs?: number | undefined
  readonly preview?: string | undefined
  readonly summary?: string | undefined
}
export interface MarkdownSubagentSummary {
  readonly id: string
  readonly subagentType: string
  readonly description: string
  readonly status: string
  readonly model: string
  readonly toolCount: number
  readonly tokenCount: number
  readonly startTime: number
  readonly endTime?: number | undefined
  readonly sidechainTranscriptPath?: string | undefined
  readonly worktreePath?: string | undefined
}
export interface ExportConversationMarkdownOptions {
  readonly sessionId: string
  readonly cwd: string
  readonly model: string
  readonly provider: string
  readonly history: ReadonlyArray<ChatMessage>
  readonly outputPath?: string | undefined
  readonly homeDir?: string | undefined
  readonly exportedAt?: string | Date | undefined
  readonly startedAt?: string | undefined
  readonly state?: "ended" | "interrupted" | undefined
  readonly totalInputTokens?: number | undefined
  readonly totalOutputTokens?: number | undefined
  readonly totalCachedTokens?: number | undefined
  readonly includeToolCalls?: boolean | undefined
  readonly toolCallMetadata?:
    | ReadonlyMap<string, MarkdownToolCallMetadata>
    | ReadonlyArray<MarkdownToolCallMetadata>
    | undefined
  readonly subagents?: ReadonlyArray<MarkdownSubagentSummary> | undefined
}
export interface ParsedMarkdownSubagentResult {
  readonly id?: string | undefined
  readonly type?: string | undefined
  readonly description?: string | undefined
  readonly model?: string | undefined
  readonly reasoningEffort?: string | undefined
  readonly permissionMode?: string | undefined
  readonly forkMode?: string | undefined
  readonly worktreePath?: string | undefined
  readonly tools?: number | undefined
  readonly tokens?: number | undefined
  readonly durationMs?: number | undefined
  readonly body: string
}
const MARKDOWN_UNKNOWN_JSON_SCHEMA = Schema.fromJsonString(Schema.Unknown)
export const decodeMarkdownJsonUnknown = Schema.decodeUnknownOption(MARKDOWN_UNKNOWN_JSON_SCHEMA)
export const MAX_MARKDOWN_REASONING_CHARS = 4_000
export const MAX_MARKDOWN_RESULT_PREVIEW_CHARS = 160
export function collapseInlineWhitespace(raw: string): string {
  return raw.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim()
}
export function truncateInlineText(raw: string, maxChars: number): string {
  const collapsed = collapseInlineWhitespace(raw)
  if (collapsed.length <= maxChars) return collapsed
  const cut = Math.max(1, maxChars - 1)
  return `${collapsed.slice(0, cut).trimEnd()}…`
}
export function wrapMarkdownCodeSpan(text: string): string {
  let maxTicks = 0
  let current = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "`") {
      current += 1
      if (current > maxTicks) maxTicks = current
    } else {
      current = 0
    }
  }
  const fence = "`".repeat(maxTicks + 1)
  const needsPadding =
    text.startsWith("`") ||
    text.endsWith("`") ||
    (text.length > 0 && text.startsWith(" ") && text.endsWith(" ") && text.trim().length > 0)
  return needsPadding ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`
}
export function formatMarkdownDuration(durationMs: number): string {
  const clamped = Math.max(0, durationMs)
  if (clamped < 1_000) return `${Math.round(clamped)}ms`
  if (clamped < 60_000) return `${(clamped / 1_000).toFixed(1)}s`
  const mins = Math.floor(clamped / 60_000)
  const secs = (clamped % 60_000) / 1_000
  return `${mins}m ${secs.toFixed(1)}s`
}
export function quoteMarkdownArgString(raw: string, maxChars: number): string {
  const truncated = truncateInlineText(raw, maxChars)
  const escaped = truncated.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
  return `"${escaped}"`
}
export function formatMarkdownArgValue(value: unknown, maxChars: number): string {
  if (typeof value === "string") {
    return quoteMarkdownArgString(value, maxChars)
  }
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null ||
    value === undefined
  ) {
    return String(value)
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]"
    const allPrimitives = value.every(
      (item) =>
        typeof item === "string" ||
        typeof item === "number" ||
        typeof item === "boolean" ||
        item === null
    )
    if (allPrimitives && value.length <= 4) {
      const rendered = `[${value.map((item) => formatMarkdownArgValue(item, 24)).join(", ")}]`
      if (rendered.length <= maxChars) return rendered
    }
    return `[${value.length} ${value.length === 1 ? "item" : "items"}]`
  }
  if (typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>)
    if (keys.length === 0) return "{}"
    if (keys.length <= 3) {
      const rendered = `{${keys.join(", ")}}`
      if (rendered.length <= maxChars) return rendered
    }
    return `{${keys.slice(0, 2).join(", ")}, +${keys.length - 2}}`
  }
  return quoteMarkdownArgString(String(value), maxChars)
}
