import { randomBytes, randomUUID } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import {
  normalizeSessionTags,
  redactCatalogSecrets,
  resolveSessionCatalogDbPath,
  runSyncWithSessionCatalog,
  type CatalogFtsTurnEntry
} from "../sqlite/index.ts"
import {
  ATIF_EXT_PSIONIC_CODE,
  ATIF_V2_SCHEMA_VERSION,
  inferActionExecutor,
  inferCanonicalAction,
  type AtifContentPart,
  type AtifEventRecord,
  type AtifMetaRecord
} from "@openagentsinc/shared/atif-v2.ts"
import { makeSessionId, makeToolCallId, type SessionId } from "../contracts.ts"
import { MAX_CONTEXT_NOTES_BYTES, capContextNotesUtf8 } from "../context/contextNotes.ts"
import { type ChatEndpoint } from "../providers/index.ts"
import {
  resolveAtifEventStreamPath,
  pendingWriterFlushes,
  ASYNC_FLUSH_DELAY_MS,
  registerGlobalExitHooks,
  computeRoundCacheHitPct,
  extractPersistedToolDiffMetadata,
  formatFileStamp,
  resolveSessionsDir,
  type TranscriptWriterInit,
  type SessionTranscriptWriter,
  type TranscriptRecord
} from "./transcriptTypesAndDiff.ts"
import { readTailResumeMetadata, normalizePromptPreview } from "./transcriptJsonlCodec.ts"
import {
  foldStartBatchToCatalogInput,
  readCatalogSessionWithFts,
  noteDualProjectedFileInSyncState
} from "./transcriptSessionParser.ts"
function projectFlushedRecordsToCatalog(
  sessionsDir: string,
  filePath: string,
  sessionId: SessionId,
  records: ReadonlyArray<TranscriptRecord>
): void {
  if (records.length === 0) return
  const stat = fs.statSync(filePath)
  const dbPath = resolveSessionCatalogDbPath(sessionsDir)
  runSyncWithSessionCatalog(dbPath, (catalog) =>
    Effect.gen(function* () {
      if (records[0]?.type === "session_start") {
        const folded = foldStartBatchToCatalogInput(filePath, sessionId, stat, records)
        yield* catalog.upsertSession(folded)
        return
      }
      const existingOpt = yield* catalog.getSession(sessionId)
      if (Option.isNone(existingOpt)) {
        const extracted = readCatalogSessionWithFts(filePath, stat)
        if (extracted) {
          yield* catalog.upsertSession(extracted)
        }
        return
      }
      let knownMaxTurn = existingOpt.value.turns
      let pendingEntries: Array<CatalogFtsTurnEntry> = []
      let pendingNewTurns = new Set<number>()
      let pendingMaxTurn = knownMaxTurn
      let pendingFirstPrompt: string | undefined
      let pendingCumulativeTokens: number | undefined
      let pendingTokensDelta = 0
      let pendingUpdatedAt = existingOpt.value.updatedAt
      let seq = 0
      const flushPendingTurnBatch = Effect.fnUntraced(function* () {
        if (
          pendingEntries.length === 0 &&
          pendingNewTurns.size === 0 &&
          pendingTokensDelta === 0 &&
          pendingCumulativeTokens === undefined
        ) {
          return
        }
        const entriesToWrite = pendingEntries
        const turnsDelta = pendingNewTurns.size
        const maxTurnNumber = pendingMaxTurn
        const firstCandidate = pendingFirstPrompt
        const totalTokens = pendingCumulativeTokens
        const tokensDelta = pendingTokensDelta
        const updatedAt = pendingUpdatedAt
        pendingEntries = []
        pendingNewTurns = new Set<number>()
        pendingFirstPrompt = undefined
        pendingCumulativeTokens = undefined
        pendingTokensDelta = 0
        yield* catalog.appendTurnEntries({
          sessionId,
          filePath,
          updatedAt,
          sortTsMs: stat.mtimeMs,
          turnsDelta,
          maxTurnNumber,
          ...(firstCandidate !== undefined ? { firstPromptCandidate: firstCandidate } : {}),
          ...(totalTokens !== undefined ? { totalTokens } : { tokensDelta }),
          fileMtimeMs: stat.mtimeMs,
          fileSizeBytes: stat.size,
          entries: entriesToWrite
        })
        knownMaxTurn = Math.max(knownMaxTurn + turnsDelta, maxTurnNumber)
      })
      for (const rec of records) {
        if (rec.ts) pendingUpdatedAt = rec.ts
        if (rec.type === "user_prompt") {
          if (pendingFirstPrompt === undefined) {
            pendingFirstPrompt = normalizePromptPreview(rec.prompt)
          }
          if (rec.turn > knownMaxTurn) {
            pendingNewTurns.add(rec.turn)
          }
          if (rec.turn > pendingMaxTurn) pendingMaxTurn = rec.turn
          pendingEntries.push({
            turnNumber: rec.turn,
            entryKind: "user",
            subKey: "prompt",
            userText: rec.prompt
          })
        } else if (rec.type === "tool_call") {
          if (rec.turn > pendingMaxTurn) pendingMaxTurn = rec.turn
          const toolText = [rec.name, rec.summary, rec.preview]
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
            .join(" ")
          if (toolText.length > 0) {
            seq += 1
            pendingEntries.push({
              turnNumber: rec.turn,
              entryKind: "assistant",
              subKey: `tool_${rec.round}_${rec.id}_${seq}`,
              assistantText: toolText
            })
          }
        } else if (rec.type === "assistant_turn") {
          if (rec.turn > pendingMaxTurn) pendingMaxTurn = rec.turn
          if (rec.cumulativeTokens !== undefined) {
            pendingCumulativeTokens = rec.cumulativeTokens
          } else if (rec.usage) {
            pendingTokensDelta += rec.usage.inputTokens + rec.usage.outputTokens
          }
          if (rec.text.trim().length > 0) {
            seq += 1
            pendingEntries.push({
              turnNumber: rec.turn,
              entryKind: "assistant",
              subKey: `reply_${rec.rounds}_${seq}`,
              assistantText: rec.text
            })
          }
        } else if (rec.type === "compaction") {
          const afterTurn = rec.afterTurn ?? pendingMaxTurn
          if (rec.summary.trim().length > 0) {
            seq += 1
            pendingEntries.push({
              turnNumber: afterTurn,
              entryKind: "compaction",
              subKey: `compact_${rec.uuid ?? seq}`,
              summaryText: rec.summary
            })
          }
        } else if (rec.type === "rewind") {
          yield* flushPendingTurnBatch()
          yield* catalog.rewindSession({
            sessionId,
            targetTurn: rec.targetTurn,
            mode: rec.mode,
            updatedAt: rec.ts,
            sortTsMs: stat.mtimeMs,
            fileMtimeMs: stat.mtimeMs,
            fileSizeBytes: stat.size
          })
          if (rec.mode !== "code-only") {
            knownMaxTurn = Math.min(knownMaxTurn, rec.targetTurn)
            pendingMaxTurn = knownMaxTurn
          }
        } else if (rec.type === "session_rename") {
          yield* flushPendingTurnBatch()
          yield* catalog.renameSession({
            sessionId,
            sessionName: rec.name,
            updatedAt: rec.ts,
            sortTsMs: stat.mtimeMs,
            fileMtimeMs: stat.mtimeMs,
            fileSizeBytes: stat.size
          })
        } else if (rec.type === "session_tags") {
          yield* flushPendingTurnBatch()
          yield* catalog.setSessionTags({
            sessionId,
            tags: rec.tags,
            updatedAt: rec.ts,
            sortTsMs: stat.mtimeMs,
            fileMtimeMs: stat.mtimeMs,
            fileSizeBytes: stat.size
          })
        } else if (rec.type === "session_fork") {
          yield* flushPendingTurnBatch()
          yield* catalog.recordFork({
            sessionId,
            parentSessionId: rec.parentSessionId
          })
        }
      }
      yield* flushPendingTurnBatch()
    })
  )
  noteDualProjectedFileInSyncState(sessionsDir, filePath, stat.mtimeMs, stat.size)
}
export function makeTranscriptWriter(
  dir: string,
  filePath: string,
  sessionId: SessionId,
  init: TranscriptWriterInit
): SessionTranscriptWriter {
  const brandedSessionId = makeSessionId(
    sessionId.trim().length > 0 ? sessionId : "psionic-session"
  )
  let materialized = init.materialized
  let pendingStartRecord = init.pendingStartRecord
  let lastUuid: string | null =
    init.initialLastUuid !== undefined
      ? init.initialLastUuid
      : (init.pendingStartRecord?.uuid ?? null)
  let cumulativeTokens = init.initialCumulativeTokens ?? 0
  let lastRecordedTurn = init.initialLastTurn ?? 0
  const atifEventStreamPath = resolveAtifEventStreamPath(dir, brandedSessionId)
  const atifDir = path.dirname(atifEventStreamPath)
  let atifDirCreated = init.materialized && fs.existsSync(atifDir)
  let atifHeaderWritten = init.materialized && fs.existsSync(atifEventStreamPath)
  let atifSeq = 0
  let dirCreated = init.materialized
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  const pendingChunks: Array<string> = []
  const pendingAtifChunks: Array<string> = []
  const pendingCatalogRecords: Array<TranscriptRecord> = []
  let pendingPrefixSnapshot:
    | {
        readonly sentSystemPrompt?: string | undefined
        readonly sentInlineToolsJson?: string | undefined
      }
    | undefined
  const safeParseArgsObject = (rawArgs: string): Record<string, unknown> => {
    try {
      const parsed: unknown = JSON.parse(rawArgs.trim() || "{}")
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const out: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          out[k] = typeof v === "string" ? redactCatalogSecrets(v) : v
        }
        return out
      }
    } catch {}
    return { raw: redactCatalogSecrets(rawArgs) }
  }
  const enqueueAtifEventForRecord = (record: TranscriptRecord): void => {
    const evId = record.uuid ?? randomUUID()
    if (!atifHeaderWritten) {
      const metaTs = record.type === "session_start" ? record.ts : new Date().toISOString()
      const metaRec: AtifMetaRecord = {
        type: "meta",
        meta: {
          schema_version: ATIF_V2_SCHEMA_VERSION,
          document_type: "events",
          create_time: metaTs
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(metaRec)}\n`)
      atifHeaderWritten = true
    }
    if (record.type === "session_start") {
      atifSeq += 1
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          trajectory: {
            status: "running",
            ...(record.tags && record.tags.length > 0 ? { tags: record.tags } : {}),
            agent: {
              name: "psionic-code",
              model: {
                name: record.model,
                provider: record.provider
              }
            },
            environments: [
              {
                name: "host",
                os: process.platform,
                arch: process.arch,
                cwd: redactCatalogSecrets(record.cwd)
              }
            ]
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
      return
    }
    if (record.type === "user_prompt") {
      atifSeq += 1
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          step: {
            source: "user",
            content: [{ type: "text", text: redactCatalogSecrets(record.prompt) }]
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
      return
    }
    if (record.type === "tool_call") {
      atifSeq += 1
      const argsObj = safeParseArgsObject(record.arguments)
      const outText = redactCatalogSecrets(record.content ?? record.preview)
      const canonical = inferCanonicalAction({
        name: record.name,
        arguments: argsObj,
        outputText: outText,
        errored: !record.ok
      })
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          response_id: `turn-${record.turnId ?? record.turn}`,
          action: {
            action_id: record.id,
            type: "tool",
            name: record.name,
            arguments: argsObj,
            executor: inferActionExecutor(record.name),
            environment_name: "host",
            ...(record.ok ? {} : { errored: true }),
            ...(canonical ? { canonical } : {}),
            output: [{ type: "text", text: outText }],
            extensions: {
              [ATIF_EXT_PSIONIC_CODE]: {
                duration_ms: record.durationMs
              }
            }
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
      return
    }
    if (record.type === "assistant_turn") {
      atifSeq += 1
      const content: Array<AtifContentPart> = []
      if (record.reasoning.trim().length > 0) {
        content.push({
          type: "reasoning",
          reasoning: { text: redactCatalogSecrets(record.reasoning) }
        })
      }
      if (record.text.length > 0) {
        content.push({ type: "text", text: redactCatalogSecrets(record.text) })
      }
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          response_id: `turn-${record.turnId ?? record.turn}`,
          step: {
            source: "agent",
            stop_reason: record.toolCalls && record.toolCalls.length > 0 ? "tools" : "completed",
            ...(content.length > 0 ? { content } : {}),
            ...(record.usage
              ? {
                  metrics: {
                    input_tokens: Math.max(0, Math.floor(record.usage.inputTokens)),
                    output_tokens: Math.max(0, Math.floor(record.usage.outputTokens)),
                    ...(record.usage.cachedInputTokens !== undefined
                      ? {
                          cache_read_tokens: Math.max(0, Math.floor(record.usage.cachedInputTokens))
                        }
                      : {})
                  }
                }
              : {}),
            ...(record.capabilityProvenance && record.capabilityProvenance.length > 0
              ? {
                  extensions: {
                    [ATIF_EXT_PSIONIC_CODE]: {
                      capability_provenance: record.capabilityProvenance
                    }
                  }
                }
              : {})
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
      return
    }
    if (record.type === "compaction") {
      atifSeq += 1
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          step: {
            source: "system",
            compaction: {
              trigger: record.trigger === "manual" ? "manual" : "limit",
              boundary: "replace",
              tokens_before: record.beforeTokens,
              tokens_after: record.afterTokens,
              summary: redactCatalogSecrets(record.summary)
            }
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
      return
    }
    if (record.type === "rewind") {
      atifSeq += 1
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          branch: {
            ...(record.targetUuid ? { after_event_id: record.targetUuid } : {}),
            reason: "rewind"
          },
          extensions: {
            [ATIF_EXT_PSIONIC_CODE]: {
              target_turn: record.targetTurn,
              mode: record.mode
            }
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
      return
    }
    if (record.type === "round_usage") {
      atifSeq += 1
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          response_id: `turn-${record.turnId ?? record.turn}`,
          step: {
            source: "system",
            metrics: {
              input_tokens: Math.max(0, Math.floor(record.inputTokens)),
              output_tokens: Math.max(0, Math.floor(record.outputTokens)),
              cache_read_tokens: Math.max(0, Math.floor(record.cachedInputTokens))
            },
            extensions: {
              [ATIF_EXT_PSIONIC_CODE]: {
                round: record.round,
                ...(record.model !== undefined ? { model: record.model } : {}),
                ...(record.provider !== undefined ? { provider: record.provider } : {}),
                cache_hit_pct: record.cacheHitPct,
                ...(record.wireManifest !== undefined
                  ? {
                      wireManifest: record.wireManifest,
                      wire_manifest: {
                        system_prompt_sha256: record.wireManifest.systemPromptSha256,
                        system_prompt_chars: record.wireManifest.systemPromptChars,
                        tool_names: [...record.wireManifest.toolNames],
                        model: record.wireManifest.model,
                        lora_sha256: record.wireManifest.loraSha256,
                        profile_id: record.wireManifest.profileId
                      }
                    }
                  : {})
              }
            }
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
      return
    }
    if (record.type === "turn_error") {
      atifSeq += 1
      const errMsg = redactCatalogSecrets(record.message)
      const ev: AtifEventRecord = {
        type: "event",
        session_id: brandedSessionId,
        trajectory_id: brandedSessionId,
        event: {
          event_id: evId,
          seq: atifSeq,
          timestamp: record.ts,
          response_id: `turn-${record.turnId ?? record.turn}`,
          step: {
            source: "agent",
            stop_reason: "errored",
            error: { message: errMsg },
            content: [{ type: "text", text: `Error: ${errMsg}` }]
          }
        }
      }
      pendingAtifChunks.push(`${JSON.stringify(ev)}\n`)
    }
  }
  const flushSync = (): void => {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer)
      flushTimer = undefined
    }
    if (pendingChunks.length === 0) {
      pendingWriterFlushes.delete(flushSync)
      return
    }
    const payload = pendingChunks.splice(0, pendingChunks.length).join("")
    const atifPayload = pendingAtifChunks.splice(0, pendingAtifChunks.length).join("")
    const catalogBatch =
      init.catalogSessionsDir !== undefined
        ? pendingCatalogRecords.splice(0, pendingCatalogRecords.length)
        : []
    if (init.catalogSessionsDir === undefined && pendingCatalogRecords.length > 0) {
      pendingCatalogRecords.length = 0
    }
    pendingWriterFlushes.delete(flushSync)
    let wroteJsonl = false
    try {
      if (!dirCreated) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        dirCreated = true
      }
      fs.appendFileSync(filePath, payload, { mode: 0o600 })
      wroteJsonl = true
    } catch {}
    if (wroteJsonl && atifPayload.length > 0) {
      try {
        if (!atifDirCreated) {
          fs.mkdirSync(atifDir, { recursive: true, mode: 0o700 })
          atifDirCreated = true
        }
        fs.appendFileSync(atifEventStreamPath, atifPayload, { mode: 0o600 })
      } catch {}
    }
    if (wroteJsonl && init.catalogSessionsDir !== undefined && catalogBatch.length > 0) {
      try {
        projectFlushedRecordsToCatalog(
          init.catalogSessionsDir,
          filePath,
          brandedSessionId,
          catalogBatch
        )
      } catch {}
    }
  }
  const scheduleAsyncFlush = (): void => {
    if (flushTimer !== undefined) return
    flushTimer = setTimeout(() => {
      flushTimer = undefined
      flushSync()
    }, ASYNC_FLUSH_DELAY_MS)
    flushTimer.unref?.()
  }
  const flush = (): Promise<void> => {
    flushSync()
    return Promise.resolve()
  }
  const nextDagFields = (): { readonly uuid: string; readonly parentUuid: string | null } => {
    const uuid = randomUUID()
    const parentUuid = lastUuid
    lastUuid = uuid
    return { uuid, parentUuid }
  }
  const enqueueRecord = (
    record: TranscriptRecord,
    options: { readonly materialize: boolean; readonly syncFlush: boolean }
  ): void => {
    if (!materialized) {
      if (!options.materialize) return
      materialized = true
      if (pendingStartRecord !== undefined) {
        pendingChunks.push(`${JSON.stringify(pendingStartRecord)}\n`)
        enqueueAtifEventForRecord(pendingStartRecord)
        if (init.catalogSessionsDir !== undefined) {
          pendingCatalogRecords.push(pendingStartRecord)
        }
        pendingStartRecord = undefined
      }
    }
    pendingChunks.push(`${JSON.stringify(record)}\n`)
    enqueueAtifEventForRecord(record)
    if (init.catalogSessionsDir !== undefined) {
      pendingCatalogRecords.push(record)
    }
    pendingWriterFlushes.add(flushSync)
    registerGlobalExitHooks()
    if (options.syncFlush) {
      flushSync()
    } else {
      scheduleAsyncFlush()
    }
  }
  return {
    sessionId: brandedSessionId,
    filePath,
    atifEventStreamPath,
    recordUserPrompt(turn, prompt, turnId, options) {
      if (turn > lastRecordedTurn) lastRecordedTurn = turn
      const dag = nextDagFields()
      const modelPrompt =
        options?.modelPrompt !== undefined && options.modelPrompt !== prompt
          ? options.modelPrompt
          : undefined
      enqueueRecord(
        {
          type: "user_prompt",
          ...dag,
          ts: new Date().toISOString(),
          turn,
          ...(turnId !== undefined ? { turnId } : {}),
          prompt,
          ...(modelPrompt !== undefined ? { modelPrompt } : {}),
          ...(options?.steered === true ? { steered: true } : {}),
          ...(options?.round !== undefined ? { round: options.round } : {})
        },
        { materialize: true, syncFlush: false }
      )
    },
    recordToolCall(entry) {
      if (entry.turn > lastRecordedTurn) lastRecordedTurn = entry.turn
      const dag = nextDagFields()
      const brandedId = makeToolCallId(
        entry.id.trim().length > 0 ? entry.id : `call_${entry.turn}_${entry.round}`
      )
      const persistedDiff =
        entry.diff ??
        (entry.name === "edit" || entry.name === "write"
          ? extractPersistedToolDiffMetadata(entry.name, entry.arguments)
          : undefined)
      enqueueRecord(
        {
          type: "tool_call",
          ...dag,
          ts: new Date().toISOString(),
          ...entry,
          id: brandedId,
          ...(persistedDiff !== undefined ? { diff: persistedDiff } : {})
        },
        { materialize: true, syncFlush: false }
      )
    },
    recordAssistantTurn(entry) {
      if (entry.turn > lastRecordedTurn) lastRecordedTurn = entry.turn
      const dag = nextDagFields()
      if (entry.usage) {
        cumulativeTokens += entry.usage.inputTokens + entry.usage.outputTokens
      }
      const harness = entry.harness ?? entry.metrics?.harness
      const attachedPrefix = pendingPrefixSnapshot
      pendingPrefixSnapshot = undefined
      const turnRecord: TranscriptRecord = {
        type: "assistant_turn",
        ...dag,
        ts: new Date().toISOString(),
        ...entry,
        ...(harness !== undefined ? { harness } : {}),
        ...(cumulativeTokens > 0 ? { cumulativeTokens } : {}),
        ...(attachedPrefix?.sentSystemPrompt !== undefined
          ? { sentSystemPrompt: attachedPrefix.sentSystemPrompt }
          : {}),
        ...(attachedPrefix?.sentInlineToolsJson !== undefined
          ? { sentInlineToolsJson: attachedPrefix.sentInlineToolsJson }
          : {})
      }
      enqueueRecord(turnRecord, { materialize: true, syncFlush: true })
    },
    recordCompaction(entry) {
      const dag = nextDagFields()
      const afterTurn = entry.afterTurn ?? lastRecordedTurn
      enqueueRecord(
        {
          type: "compaction",
          ...dag,
          ts: new Date().toISOString(),
          ...entry,
          afterTurn
        },
        { materialize: true, syncFlush: true }
      )
    },
    recordRewind(entry) {
      if (entry.mode !== "code-only") {
        lastRecordedTurn = Math.min(lastRecordedTurn, entry.targetTurn)
      }
      const uuid = randomUUID()
      const parentUuid = entry.targetUuid ?? lastUuid
      lastUuid = uuid
      enqueueRecord(
        {
          type: "rewind",
          uuid,
          parentUuid,
          ts: new Date().toISOString(),
          ...entry
        },
        { materialize: true, syncFlush: true }
      )
    },
    getLastUuid() {
      return lastUuid
    },
    recordSessionRename(name) {
      const iso = new Date().toISOString()
      const cleaned = name?.trim()
      const normalized = cleaned && cleaned.length > 0 ? cleaned.slice(0, 120) : null
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "session_rename",
          ...dag,
          ts: iso,
          timestamp: iso,
          name: normalized
        },
        { materialize: true, syncFlush: true }
      )
    },
    recordSessionTags(tags) {
      const iso = new Date().toISOString()
      const normalized = normalizeSessionTags(tags)
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "session_tags",
          ...dag,
          ts: iso,
          tags: normalized
        },
        { materialize: true, syncFlush: true }
      )
    },
    recordFork(parentSessionId) {
      const cleaned = parentSessionId.trim()
      if (cleaned.length === 0) return
      const iso = new Date().toISOString()
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "session_fork",
          ...dag,
          ts: iso,
          parentSessionId: cleaned
        },
        { materialize: true, syncFlush: true }
      )
    },
    recordContextNotes(entry) {
      const iso = new Date().toISOString()
      const dag = nextDagFields()
      const capped = capContextNotesUtf8(entry.text, MAX_CONTEXT_NOTES_BYTES)
      enqueueRecord(
        {
          type: "context_notes",
          ...dag,
          ts: iso,
          version: 1,
          text: capped,
          updatedAt: entry.updatedAt || iso
        },
        { materialize: true, syncFlush: true }
      )
    },
    recordTodoSnapshot(todos) {
      const iso = new Date().toISOString()
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "todo_snapshot",
          ...dag,
          ts: iso,
          todos: todos.map((item) => ({
            id: item.id,
            content: item.content,
            status: item.status,
            ...(item.priority !== undefined ? { priority: item.priority } : {})
          }))
        },
        { materialize: true, syncFlush: true }
      )
    },
    recordWatchdogIntervention(entry) {
      const iso = new Date().toISOString()
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "watchdog_intervention",
          ...dag,
          ts: iso,
          turn: entry.turn,
          ...(entry.turnId !== undefined ? { turnId: entry.turnId } : {}),
          round: entry.round,
          level: entry.level,
          reason: entry.reason,
          ...(entry.signature !== undefined ? { signature: entry.signature } : {}),
          summary: entry.summary
        },
        { materialize: true, syncFlush: false }
      )
    },
    recordTtsrTrigger(entry) {
      const iso = new Date().toISOString()
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "ttsr_trigger",
          ...dag,
          ts: iso,
          turn: entry.turn,
          ...(entry.turnId !== undefined ? { turnId: entry.turnId } : {}),
          round: entry.round,
          ruleId: entry.ruleId,
          ...(entry.toolName !== undefined ? { toolName: entry.toolName } : {}),
        action: entry.action,
        matchedPreview: entry.matchedPreview
      },
      { materialize: true, syncFlush: false }
    )
  },
  recordZeratulTrace(frame) {
    const iso = new Date().toISOString()
    const dag = nextDagFields()
    enqueueRecord(
      {
        type: "zeratul_trace",
        ...dag,
        ts: iso,
        turn: frame.turnNumber,
        frame
      },
      { materialize: true, syncFlush: true }
    )
  },
  recordRoundUsage(entry) {
    if (entry.turn > lastRecordedTurn) lastRecordedTurn = entry.turn
    const iso = new Date().toISOString()
    const dag = nextDagFields()
    const inputTokens = Number.isFinite(entry.inputTokens)
      ? Math.max(0, Math.round(entry.inputTokens))
      : 0
    const cachedInputTokens = Number.isFinite(entry.cachedInputTokens)
      ? Math.min(inputTokens, Math.max(0, Math.round(entry.cachedInputTokens)))
      : 0
    const outputTokens = Number.isFinite(entry.outputTokens)
      ? Math.max(0, Math.round(entry.outputTokens))
      : 0
    const cacheHitPct = computeRoundCacheHitPct(inputTokens, cachedInputTokens)
    enqueueRecord(
      {
        type: "round_usage",
        ...dag,
        ts: iso,
        turn: entry.turn,
        ...(entry.turnId !== undefined ? { turnId: entry.turnId } : {}),
        round: entry.round,
        ...(entry.model !== undefined ? { model: entry.model } : {}),
        ...(entry.provider !== undefined ? { provider: entry.provider } : {}),
        inputTokens,
        cachedInputTokens,
        outputTokens,
        cacheHitPct,
        ...(entry.wireManifest !== undefined ? { wireManifest: entry.wireManifest } : {})
      },
      { materialize: true, syncFlush: false }
    )
  },
  recordPrefixSnapshot(entry) {
      if (entry.sentSystemPrompt === undefined && entry.sentInlineToolsJson === undefined) return
      const MAX_INLINE_START_RECORD_BYTES = 24_576
      if (pendingStartRecord !== undefined && pendingStartRecord.type === "session_start") {
        const merged: TranscriptRecord = {
          ...pendingStartRecord,
          ...(entry.sentSystemPrompt !== undefined
            ? { sentSystemPrompt: entry.sentSystemPrompt }
            : {}),
          ...(entry.sentInlineToolsJson !== undefined
            ? { sentInlineToolsJson: entry.sentInlineToolsJson }
            : {})
        }
        if (Buffer.byteLength(JSON.stringify(merged), "utf8") < MAX_INLINE_START_RECORD_BYTES) {
          pendingStartRecord = merged
          return
        }
      } else if (
        pendingChunks.length > 0 &&
        pendingChunks[0]!.startsWith('{"type":"session_start"')
      ) {
        try {
          const parsedStart = JSON.parse(pendingChunks[0]!) as Record<string, unknown>
          const patchedObj = {
            ...parsedStart,
            ...(entry.sentSystemPrompt !== undefined
              ? { sentSystemPrompt: entry.sentSystemPrompt }
              : {}),
            ...(entry.sentInlineToolsJson !== undefined
              ? { sentInlineToolsJson: entry.sentInlineToolsJson }
              : {})
          }
          const patchedLine = `${JSON.stringify(patchedObj)}\n`
          if (Buffer.byteLength(patchedLine, "utf8") < MAX_INLINE_START_RECORD_BYTES) {
            pendingChunks[0] = patchedLine
            return
          }
        } catch {}
      }
      pendingPrefixSnapshot = entry
    },
    recordEndpointSwitch(nextEp) {
      if (pendingStartRecord !== undefined && pendingStartRecord.type === "session_start") {
        pendingStartRecord = {
          ...pendingStartRecord,
          provider: nextEp.provider,
          model: nextEp.model,
          baseUrl: nextEp.baseUrl
        }
        return
      }
      if (pendingChunks.length > 0 && pendingChunks[0]!.startsWith('{"type":"session_start"')) {
        try {
          const parsedStart = JSON.parse(pendingChunks[0]!) as Record<string, unknown>
          pendingChunks[0] = `${JSON.stringify({
            ...parsedStart,
            provider: nextEp.provider,
            model: nextEp.model,
            baseUrl: nextEp.baseUrl
          })}\n`
          return
        } catch {}
      }
      // If session_start was already flushed to disk, patch line 1 atomically in-place
      // so the JSONL session_start record stays the single source of truth for active backend.
      if (materialized) {
        try {
          if (fs.existsSync(filePath)) {
            const raw = fs.readFileSync(filePath, "utf8")
            const nl = raw.indexOf("\n")
            const firstLine = nl >= 0 ? raw.slice(0, nl) : raw
            if (firstLine.startsWith('{"type":"session_start"')) {
              const parsed = JSON.parse(firstLine) as Record<string, unknown>
              const patchedFirst = JSON.stringify({
                ...parsed,
                provider: nextEp.provider,
                model: nextEp.model,
                baseUrl: nextEp.baseUrl
              })
              const rest = nl >= 0 ? raw.slice(nl) : ""
              fs.writeFileSync(filePath, `${patchedFirst}${rest}`, { mode: 0o600 })
            }
          }
        } catch {}
      }
    },
    recordError(turn, message, turnId) {
      if (!materialized) return
      const dag = nextDagFields()
      enqueueRecord(
        {
          type: "turn_error",
          ...dag,
          ts: new Date().toISOString(),
          turn,
          ...(turnId !== undefined ? { turnId } : {}),
          message
        },
        { materialize: false, syncFlush: true }
      )
    },
    flushSync,
    flush
  }
}
export function createSessionTranscript(options: {
  readonly cwd: string
  readonly endpoint: ChatEndpoint
  readonly homeDir?: string | undefined
  readonly sessionsDir?: string | undefined
  readonly sessionId?: string | undefined
  readonly parentSessionId?: SessionId | string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly sentSystemPrompt?: string | undefined
  readonly sentInlineToolsJson?: string | undefined
  readonly enabled?: boolean | undefined
}): SessionTranscriptWriter | undefined {
  if (options.enabled === false) return undefined
  const now = new Date()
  const shortId = randomBytes(4).toString("hex")
  const sanitizedExplicitId = options.sessionId
    ?.trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^\.+/, "")
  const sessionId = makeSessionId(
    sanitizedExplicitId && sanitizedExplicitId.length > 0
      ? sanitizedExplicitId
      : `${formatFileStamp(now)}-${shortId}`
  )
  const dir = options.sessionsDir
    ? path.resolve(options.sessionsDir)
    : resolveSessionsDir(options.homeDir)
  const filePath = path.join(dir, `${sessionId}.jsonl`)
  const normalizedTags = options.tags ? normalizeSessionTags(options.tags) : undefined
  const cleanParentId = options.parentSessionId?.trim()
  const startUuid = randomUUID()
  const startRecord: TranscriptRecord = {
    type: "session_start",
    uuid: startUuid,
    parentUuid: null,
    ts: now.toISOString(),
    sessionId,
    cwd: options.cwd,
    provider: options.endpoint.provider,
    model: options.endpoint.model,
    baseUrl: options.endpoint.baseUrl,
    ...(cleanParentId && cleanParentId.length > 0 ? { parentSessionId: cleanParentId } : {}),
    ...(normalizedTags && normalizedTags.length > 0 ? { tags: normalizedTags } : {}),
    ...(options.sentSystemPrompt !== undefined
      ? { sentSystemPrompt: options.sentSystemPrompt }
      : {}),
    ...(options.sentInlineToolsJson !== undefined
      ? { sentInlineToolsJson: options.sentInlineToolsJson }
      : {})
  }
  return makeTranscriptWriter(dir, filePath, sessionId, {
    pendingStartRecord: startRecord,
    materialized: false,
    initialLastUuid: startUuid,
    catalogSessionsDir: dir
  })
}
export function openExistingSessionTranscript(
  filePath: string,
  sessionId: SessionId | string
): SessionTranscriptWriter {
  const brandedId = makeSessionId(sessionId)
  const dir = path.dirname(filePath)
  const isSidechainDir = path.basename(dir) === "subagents"
  const tailMeta = readTailResumeMetadata(filePath)
  return makeTranscriptWriter(dir, filePath, brandedId, {
    materialized: true,
    initialLastUuid: tailMeta.lastUuid,
    initialCumulativeTokens: tailMeta.cumulativeTokens,
    initialLastTurn: tailMeta.lastTurn,
    ...(isSidechainDir ? {} : { catalogSessionsDir: dir })
  })
}
