/**
 * Source Discovery, Antigravity `conversation_summaries.db` / Presence-Lock Metadata,
 * and Incremental JSONL Slice Helpers for `ExternalHarnessCatalog` (`#15038`).
 *
 * Pure Node `fs` / `node:sqlite` helpers (`0` `Effect.run*` calls, `0` external deps).
 */
import fs from "node:fs"
import path from "node:path"
import type { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"
import type { ImportedTurnEventInput } from "@openagentsinc/shared/atif-conversation-import.ts"
import { redactAtifContent } from "@openagentsinc/shared/atif-traces.ts"
import type {
  ExternalCatalogControlMode,
  ExternalHarnessName
} from "./externalHarnessCatalog.ts"

export interface DiscoveredCatalogSource {
  readonly harness: ExternalHarnessName
  readonly sourceKind: "jsonl" | "sqlite"
  readonly filePath: string
  readonly mtimeMs: number
  readonly size: number
}

export interface AntigravityConversationMeta {
  readonly title?: string | undefined
  readonly cwd?: string | undefined
  readonly isActive: boolean
}

const MAX_SCANNED_FILES_PER_ROOT = 60
const MAX_SUBDIRS_PER_LEVEL = 400
const MAX_VISITED_DIRS_PER_ROOT = 1_000
const MAX_TRANSCRIPT_FILE_BYTES = 64 * 1024 * 1024 // 64 MiB incremental tailing cap
const MAX_FTS_SNIPPET_CHARS = 16_000

const ANTIGRAVITY_DIFF_TOOL_NAMES = new Set([
  "edit",
  "edit_file",
  "replace_file_content",
  "multi_replace_file_content",
  "str_replace_editor",
  "write",
  "write_file",
  "write_to_file",
  "apply_patch"
])

/**
 * Antigravity's compact `transcript.jsonl` truncates large `tool_calls` payloads
 * (marking `"truncated_fields": ["tool_calls"]`) while writing untruncated args
 * (`Target`, `Replacement`, `Edits`, `Content`) to sibling `transcript_full.jsonl`.
 *
 * Selectively hydrates ONLY lines whose truncated `tool_calls` contain file edit/write
 * calls so unified diffs are available without inflating catalog ingestion cost.
 */
export function hydrateAntigravityTruncatedToolCalls(
  jsonlSlice: string,
  transcriptPath: string
): string {
  if (!jsonlSlice.includes("truncated_fields") || !jsonlSlice.includes("tool_calls")) {
    return jsonlSlice
  }
  if (path.basename(transcriptPath).toLowerCase() !== "transcript.jsonl") {
    return jsonlSlice
  }
  const fullPath = path.join(path.dirname(transcriptPath), "transcript_full.jsonl")
  let fullStat: fs.Stats
  try {
    fullStat = fs.statSync(fullPath)
  } catch {
    return jsonlSlice
  }
  if (!fullStat.isFile() || fullStat.size <= 16 || fullStat.size > MAX_TRANSCRIPT_FILE_BYTES) {
    return jsonlSlice
  }

  const lines = jsonlSlice.split(/\r?\n/)
  const neededStepIndices = new Set<number>()
  const parsedByLine = new Map<number, Record<string, unknown>>()

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]!
    if (!raw.includes("truncated_fields") || !raw.includes("tool_calls")) continue
    let obj: unknown
    try {
      obj = JSON.parse(raw)
    } catch {
      continue
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue
    const rec = obj as Record<string, unknown>
    const trunc = rec["truncated_fields"]
    const stepIndex = rec["step_index"]
    const calls = rec["tool_calls"]
    if (
      !Array.isArray(trunc) ||
      !trunc.includes("tool_calls") ||
      typeof stepIndex !== "number" ||
      !Array.isArray(calls)
    ) {
      continue
    }
    const hasDiffTool = calls.some((tc) => {
      if (!tc || typeof tc !== "object") return false
      const name = String((tc as Record<string, unknown>)["name"] ?? "").trim().toLowerCase()
      return ANTIGRAVITY_DIFF_TOOL_NAMES.has(name)
    })
    if (hasDiffTool) {
      neededStepIndices.add(stepIndex)
      parsedByLine.set(i, rec)
    }
  }

  if (neededStepIndices.size === 0) return jsonlSlice

  let fullRaw: string
  try {
    fullRaw = fs.readFileSync(fullPath, "utf8")
  } catch {
    return jsonlSlice
  }

  const fullCallsByStep = new Map<number, unknown>()
  for (const fullLine of fullRaw.split(/\r?\n/)) {
    if (fullCallsByStep.size >= neededStepIndices.size) break
    if (!fullLine.includes('"tool_calls"')) continue
    let obj: unknown
    try {
      obj = JSON.parse(fullLine)
    } catch {
      continue
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue
    const rec = obj as Record<string, unknown>
    const stepIndex = rec["step_index"]
    if (typeof stepIndex === "number" && neededStepIndices.has(stepIndex) && Array.isArray(rec["tool_calls"])) {
      fullCallsByStep.set(stepIndex, rec["tool_calls"])
    }
  }

  if (fullCallsByStep.size === 0) return jsonlSlice

  for (const [lineIdx, rec] of parsedByLine) {
    const stepIndex = rec["step_index"] as number
    const fullCalls = fullCallsByStep.get(stepIndex)
    if (fullCalls !== undefined) {
      lines[lineIdx] = JSON.stringify({
        ...rec,
        tool_calls: fullCalls
      })
    }
  }
  return lines.join("\n")
}

export function classifySourceFile(
  name: string,
  harness: ExternalHarnessName
): "jsonl" | "sqlite" | undefined {
  const lower = name.toLowerCase()
  if (
    lower.includes("full.jsonl") ||
    lower.endsWith(".lock") ||
    lower.endsWith("-wal") ||
    lower.endsWith("-shm") ||
    lower.endsWith("-journal") ||
    lower === "harness-catalog.sqlite" ||
    lower === "catalog.sqlite" ||
    lower.startsWith(".")
  ) {
    return undefined
  }
  if (lower.endsWith(".sqlite") || lower.endsWith(".sqlite3") || lower.endsWith(".db")) {
    return "sqlite"
  }
  if (harness === "antigravity") {
    return lower === "transcript.jsonl" ? "jsonl" : undefined
  }
  if (lower.endsWith(".jsonl") || lower.endsWith(".atif.json") || lower.endsWith(".json")) {
    return "jsonl"
  }
  return undefined
}

export function statEffectiveSource(
  filePath: string,
  sourceKind: "jsonl" | "sqlite"
): { readonly mtimeMs: number; readonly size: number } | undefined {
  try {
    const st = fs.statSync(filePath)
    if (st.size <= 16 || st.size > MAX_TRANSCRIPT_FILE_BYTES) return undefined
    if (sourceKind === "sqlite") {
      try {
        const walSt = fs.statSync(`${filePath}-wal`)
        return {
          mtimeMs: Math.max(st.mtimeMs, walSt.mtimeMs),
          size: st.size + walSt.size
        }
      } catch {
        return { mtimeMs: st.mtimeMs, size: st.size }
      }
    }
    return { mtimeMs: st.mtimeMs, size: st.size }
  } catch {
    return undefined
  }
}

export function collectAntigravityBrainSources(
  rootDir: string
): ReadonlyArray<DiscoveredCatalogSource> {
  let entries: Array<fs.Dirent>
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true })
  } catch {
    return []
  }

  const collected: Array<DiscoveredCatalogSource> = []
  for (const ent of entries) {
    if (ent.name === "node_modules" || ent.name === ".git" || ent.name === "blobs") continue
    const full = path.join(rootDir, ent.name)
    if (ent.isFile()) {
      const sourceKind = classifySourceFile(ent.name, "antigravity")
      if (!sourceKind) continue
      const stat = statEffectiveSource(full, sourceKind)
      if (stat) {
        collected.push({
          harness: "antigravity",
          sourceKind,
          filePath: full,
          mtimeMs: stat.mtimeMs,
          size: stat.size
        })
      }
      continue
    }
    if (!ent.isDirectory()) continue

    // Fast-path across ALL top-level UUID directories without any unsorted early cap:
    // standard layout `<brain>/<uuid>/.system_generated/logs/transcript.jsonl`,
    // with cheap fallback `<brain>/<uuid>/transcript.jsonl`.
    const primaryTranscript = path.join(full, ".system_generated", "logs", "transcript.jsonl")
    const primaryStat = statEffectiveSource(primaryTranscript, "jsonl")
    if (primaryStat) {
      collected.push({
        harness: "antigravity",
        sourceKind: "jsonl",
        filePath: primaryTranscript,
        mtimeMs: primaryStat.mtimeMs,
        size: primaryStat.size
      })
      continue
    }
    const fallbackTranscript = path.join(full, "transcript.jsonl")
    const fallbackStat = statEffectiveSource(fallbackTranscript, "jsonl")
    if (fallbackStat) {
      collected.push({
        harness: "antigravity",
        sourceKind: "jsonl",
        filePath: fallbackTranscript,
        mtimeMs: fallbackStat.mtimeMs,
        size: fallbackStat.size
      })
    }
  }

  collected.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return collected.slice(0, MAX_SCANNED_FILES_PER_ROOT)
}

export function collectRecentSources(
  rootDir: string,
  harness: ExternalHarnessName,
  maxDepth: number
): ReadonlyArray<DiscoveredCatalogSource> {
  if (!fs.existsSync(rootDir)) return []
  if (harness === "antigravity") {
    return collectAntigravityBrainSources(rootDir)
  }

  const collected: Array<DiscoveredCatalogSource> = []
  let visitedDirs = 0

  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth || visitedDirs >= MAX_VISITED_DIRS_PER_ROOT) return
    visitedDirs += 1
    let entries: Array<fs.Dirent>
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    const subdirs: Array<{ readonly full: string; readonly mtimeMs: number }> = []
    for (const ent of entries) {
      if (ent.name === "node_modules" || ent.name === ".git" || ent.name === "blobs") continue
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        if (depth < maxDepth) {
          let mtimeMs = 0
          try {
            mtimeMs = fs.statSync(full).mtimeMs
          } catch {
            mtimeMs = 0
          }
          subdirs.push({ full, mtimeMs })
        }
      } else if (ent.isFile()) {
        const sourceKind = classifySourceFile(ent.name, harness)
        if (!sourceKind) continue
        const stat = statEffectiveSource(full, sourceKind)
        if (stat) {
          collected.push({
            harness,
            sourceKind,
            filePath: full,
            mtimeMs: stat.mtimeMs,
            size: stat.size
          })
        }
      }
    }
    if (subdirs.length > 0) {
      subdirs.sort((a, b) => b.mtimeMs - a.mtimeMs)
      const limit = Math.min(subdirs.length, MAX_SUBDIRS_PER_LEVEL)
      for (let i = 0; i < limit; i += 1) {
        if (visitedDirs >= MAX_VISITED_DIRS_PER_ROOT) break
        walk(subdirs[i]!.full, depth + 1)
      }
    }
  }

  walk(rootDir, 0)
  collected.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return collected.slice(0, MAX_SCANNED_FILES_PER_ROOT)
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException | undefined)?.code === "EPERM"
  }
}

export function hasActiveWriterLockOrPid(sourcePath: string): boolean {
  if (!sourcePath) return false
  const dir = path.dirname(sourcePath)
  const ext = path.extname(sourcePath)
  const stem = path.basename(sourcePath, ext)
  const lockCandidates = [
    `${sourcePath}.lock`,
    path.join(dir, `${stem}.lock`),
    path.join(dir, ".lock")
  ]
  for (const candidate of lockCandidates) {
    try {
      if (!fs.existsSync(candidate)) continue
      const raw = fs.readFileSync(candidate, "utf8").trim()
      if (raw.length === 0) return true
      const parsedPid = Number.parseInt(raw, 10)
      if (Number.isInteger(parsedPid) && parsedPid > 1) {
        if (isPidAlive(parsedPid)) return true
        continue
      }
      try {
        const obj = JSON.parse(raw) as { pid?: unknown }
        if (typeof obj.pid === "number" && isPidAlive(obj.pid)) return true
      } catch {
        return true
      }
    } catch {
      // Ignore unreadable lock candidate
    }
  }
  const pidCandidate = path.join(dir, `${stem}.pid`)
  try {
    if (fs.existsSync(pidCandidate)) {
      const pid = Number.parseInt(fs.readFileSync(pidCandidate, "utf8").trim(), 10)
      if (isPidAlive(pid)) return true
    }
  } catch {
    // Ignore unreadable pid file
  }
  return false
}

export function probeLiveSourceMtimeMs(sourcePath: string): number {
  if (!sourcePath) return 0
  let maxMtimeMs = 0
  try {
    const st = fs.statSync(sourcePath)
    if (st.isFile() && st.mtimeMs > maxMtimeMs) {
      maxMtimeMs = st.mtimeMs
    }
  } catch {
    return 0
  }
  const lower = sourcePath.toLowerCase()
  if (lower.endsWith(".db") || lower.endsWith(".sqlite") || lower.endsWith(".sqlite3")) {
    for (const suffix of ["-wal", "-shm"]) {
      try {
        const sideSt = fs.statSync(`${sourcePath}${suffix}`)
        if (sideSt.mtimeMs > maxMtimeMs) {
          maxMtimeMs = sideSt.mtimeMs
        }
      } catch {
        // Optional WAL/SHM companion absent
      }
    }
  }
  return Math.floor(maxMtimeMs)
}

export function isSqliteBusyError(err: unknown): boolean {
  if (!err) return false
  if (typeof err === "object") {
    const rec = err as {
      readonly code?: unknown
      readonly errcode?: unknown
      readonly errstr?: unknown
      readonly message?: unknown
    }
    if (rec.errcode === 5 || rec.errcode === 6) return true
    if (typeof rec.code === "string" && /SQLITE_BUSY|SQLITE_LOCKED/i.test(rec.code)) {
      return true
    }
    if (typeof rec.errstr === "string" && /busy|locked/i.test(rec.errstr)) {
      return true
    }
    if (
      typeof rec.message === "string" &&
      /SQLITE_BUSY|SQLITE_LOCKED|database is locked|table is locked/i.test(rec.message)
    ) {
      return true
    }
  }
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|table is locked/i.test(String(err))
}

export function resolveAntigravityTranscriptContext(filePath: string): {
  readonly conversationId: string
  readonly antigravityDir: string
} | undefined {
  if (!filePath) return undefined
  const parent1 = path.dirname(filePath)
  const base1 = path.basename(parent1)
  let convoDir: string
  if (base1 === "logs") {
    const parent2 = path.dirname(parent1)
    if (path.basename(parent2) === ".system_generated") {
      convoDir = path.dirname(parent2)
    } else {
      convoDir = parent1
    }
  } else {
    convoDir = parent1
  }
  const conversationId = path.basename(convoDir)
  if (
    !conversationId ||
    conversationId === "." ||
    conversationId === "brain" ||
    conversationId === "logs" ||
    conversationId === ".system_generated"
  ) {
    return undefined
  }
  const brainDir = path.dirname(convoDir)
  const antigravityDir =
    path.basename(brainDir) === "brain" ? path.dirname(brainDir) : brainDir
  return { conversationId, antigravityDir }
}

export function parseAntigravityWorkspaceUri(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  let candidate: string | undefined
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === "string" && item.trim().length > 0) {
            candidate = item.trim()
            break
          }
        }
      }
    } catch {
      return undefined
    }
  } else {
    candidate = trimmed
  }
  if (!candidate) return undefined
  if (candidate.startsWith("file://")) {
    try {
      return fileURLToPath(candidate)
    } catch {
      return undefined
    }
  }
  return candidate
}

export function hasActiveAntigravityPresenceLock(
  antigravityDir: string,
  conversationId: string,
  nowMs: number,
  activeWindowMs: number
): boolean {
  if (!antigravityDir || !conversationId) return false
  const lockPath = path.join(antigravityDir, "presence", `${conversationId}.lock`)
  try {
    const st = fs.statSync(lockPath)
    if (!st.isFile()) return false
    if (st.size > 0 && st.size <= 4_096) {
      const raw = fs.readFileSync(lockPath, "utf8").trim()
      if (raw.length > 0) {
        const parsedPid = Number.parseInt(raw, 10)
        if (Number.isInteger(parsedPid) && parsedPid > 1) {
          return isPidAlive(parsedPid)
        }
        try {
          const obj = JSON.parse(raw) as { pid?: unknown }
          if (typeof obj.pid === "number") {
            return isPidAlive(obj.pid)
          }
        } catch {
          // Fall through to mtime check
        }
      }
    }
    // Antigravity leaves 0-byte `presence/<uuid>.lock` files behind after a conversation closes,
    // so only treat an empty lock file as active if it was touched within `activeWindowMs`.
    return nowMs - st.mtimeMs < activeWindowMs
  } catch {
    return false
  }
}

export function loadAntigravityConversationMetaMap(
  sourcePaths: ReadonlyArray<string>,
  openReadOnlySqlite: (filePath: string) => DatabaseSync
): ReadonlyMap<string, AntigravityConversationMeta> {
  const idsByDir = new Map<string, Set<string>>()
  for (const sourcePath of sourcePaths) {
    const ctx = resolveAntigravityTranscriptContext(sourcePath)
    if (!ctx) continue
    let bucket = idsByDir.get(ctx.antigravityDir)
    if (!bucket) {
      bucket = new Set<string>()
      idsByDir.set(ctx.antigravityDir, bucket)
    }
    bucket.add(ctx.conversationId)
  }
  if (idsByDir.size === 0) return new Map()

  const out = new Map<string, AntigravityConversationMeta>()
  for (const [antigravityDir, idSet] of idsByDir) {
    const dbPath = path.join(antigravityDir, "conversation_summaries.db")
    if (!fs.existsSync(dbPath)) continue
    let roDb: DatabaseSync | undefined
    try {
      roDb = openReadOnlySqlite(dbPath)
      const colRows = roDb
        .prepare(`PRAGMA table_info(conversation_summaries)`)
        .all() as Array<{ name?: string }>
      const cols = new Set(colRows.map((r) => String(r.name ?? "").toLowerCase()))
      if (!cols.has("conversation_id")) continue

      const selectCols = ["conversation_id"]
      for (const col of [
        "title",
        "preview",
        "status",
        "not_fully_idle",
        "killed",
        "workspace_uris",
        "parent_conversation_id",
        "agent_name"
      ]) {
        if (cols.has(col)) selectCols.push(col)
      }
      interface RawAgySummaryRow {
        readonly cid: string
        readonly title?: string | undefined
        readonly preview?: string | undefined
        readonly cwd?: string | undefined
        readonly parentId?: string | undefined
        readonly agentName?: string | undefined
        readonly isActive: boolean
      }
      const rawById = new Map<string, RawAgySummaryRow>()
      const queryIds = (targetIds: ReadonlyArray<string>) => {
        const chunkSize = 200
        for (let offset = 0; offset < targetIds.length; offset += chunkSize) {
          const chunk = targetIds.slice(offset, offset + chunkSize)
          if (chunk.length === 0) continue
          const placeholders = chunk.map(() => "?").join(", ")
          const rows = roDb!
            .prepare(
              `SELECT ${selectCols.join(", ")} FROM conversation_summaries WHERE conversation_id IN (${placeholders})`
            )
            .all(...chunk) as Array<Record<string, unknown>>
          for (const row of rows) {
            const cid =
              typeof row["conversation_id"] === "string" ? row["conversation_id"].trim() : ""
            if (!cid || rawById.has(cid)) continue
            const rawTitle = typeof row["title"] === "string" ? row["title"].trim() : ""
            const title = rawTitle.length > 0 ? redactAtifContent(rawTitle).trim() : undefined
            const rawPreview = typeof row["preview"] === "string" ? row["preview"].trim() : ""
            const preview =
              rawPreview.length > 0
                ? redactAtifContent(rawPreview).replace(/\s+/g, " ").trim().slice(0, 80)
                : undefined
            const cwd = parseAntigravityWorkspaceUri(row["workspace_uris"])
            const parentId =
              typeof row["parent_conversation_id"] === "string" &&
              row["parent_conversation_id"].trim().length > 0
                ? row["parent_conversation_id"].trim()
                : undefined
            const agentName =
              typeof row["agent_name"] === "string" && row["agent_name"].trim().length > 0
                ? row["agent_name"].trim()
                : undefined
            const killed = Number(row["killed"] ?? 0) === 1 || row["killed"] === true
            const status = typeof row["status"] === "string" ? row["status"].toUpperCase() : ""
            const notFullyIdle =
              Number(row["not_fully_idle"] ?? 0) === 1 || row["not_fully_idle"] === true
            const isActive =
              !killed &&
              (status === "CASCADE_RUN_STATUS_RUNNING" ||
                status.includes("RUNNING") ||
                notFullyIdle)
            rawById.set(cid, {
              cid,
              title,
              preview,
              cwd,
              parentId,
              agentName,
              isActive
            })
          }
        }
      }

      const initialIds = Array.from(idSet)
      queryIds(initialIds)

      // Walk parent_conversation_id chains (up to 6 hops) so subagents inherit their root title & cwd
      for (let hop = 0; hop < 6; hop += 1) {
        const missingParents: Array<string> = []
        for (const rec of rawById.values()) {
          if (rec.parentId && !rawById.has(rec.parentId)) {
            missingParents.push(rec.parentId)
          }
        }
        if (missingParents.length === 0) break
        queryIds(Array.from(new Set(missingParents)))
      }

      for (const cid of initialIds) {
        const rec = rawById.get(cid)
        if (!rec) continue
        let resolvedTitle = rec.title
        let resolvedCwd = rec.cwd
        if (!resolvedTitle || !resolvedCwd) {
          let cursor = rec.parentId
          const seen = new Set<string>([cid])
          let ancestorTitle: string | undefined
          while (cursor && !seen.has(cursor) && seen.size < 8) {
            seen.add(cursor)
            const pRec = rawById.get(cursor)
            if (!pRec) break
            if (!ancestorTitle && (pRec.title || pRec.preview)) {
              ancestorTitle = pRec.title ?? pRec.preview
            }
            if (!resolvedCwd && pRec.cwd) {
              resolvedCwd = pRec.cwd
            }
            if (ancestorTitle && resolvedCwd) break
            cursor = pRec.parentId
          }
          if (!resolvedTitle) {
            if (ancestorTitle) {
              const roleLabel =
                rec.agentName && rec.agentName.toLowerCase() !== "self"
                  ? rec.agentName.replace(/[_-]+/g, " ")
                  : "subagent"
              resolvedTitle = `${ancestorTitle} · ${roleLabel}`
            } else if (rec.preview) {
              resolvedTitle = rec.preview
            }
          }
        }
        out.set(`${antigravityDir}::${cid}`, {
          ...(resolvedTitle ? { title: resolvedTitle } : {}),
          ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
          isActive: rec.isActive
        })
      }
    } catch {
      // Fail-soft if `conversation_summaries.db` is locked, missing, corrupt, or has an unexpected schema
    } finally {
      if (roDb) {
        try {
          roDb.close()
        } catch {
          // Ignore close error
        }
      }
    }
  }
  return out
}

export function computeControlMode(
  updatedAtMs: number,
  sourcePath: string,
  nowMs: number,
  activeWindowMs: number
): ExternalCatalogControlMode {
  const liveMtimeMs = probeLiveSourceMtimeMs(sourcePath)
  const effectiveUpdatedAtMs = Math.max(updatedAtMs, liveMtimeMs)
  if (nowMs - effectiveUpdatedAtMs < activeWindowMs) {
    return "observed_active"
  }
  if (hasActiveWriterLockOrPid(sourcePath)) {
    return "observed_active"
  }
  return "handoff_ready"
}

export function extractExternalSessionIdFromJsonl(
  rawPrefix: string,
  filePath: string,
  harness?: ExternalHarnessName
): string {
  if (harness === "antigravity") {
    const agyCtx = resolveAntigravityTranscriptContext(filePath)
    if (agyCtx?.conversationId) {
      return agyCtx.conversationId
    }
  }
  const lines = rawPrefix.split("\n")
  for (let i = 0; i < Math.min(lines.length, 24); i += 1) {
    const trimmed = lines[i]?.trim()
    if (!trimmed || trimmed[0] !== "{") continue
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      for (const key of ["sessionId", "session_id", "threadId", "thread_id", "conversationId"]) {
        const val = obj[key]
        if (typeof val === "string" && val.trim().length > 0) {
          return val.trim()
        }
      }
      if (typeof obj["payload"] === "object" && obj["payload"] !== null) {
        const payload = obj["payload"] as Record<string, unknown>
        if (typeof payload["id"] === "string" && payload["id"].trim().length > 0) {
          return payload["id"].trim()
        }
      }
    } catch {
      // Ignore malformed line
    }
  }
  return path.basename(filePath, path.extname(filePath))
}

export function buildSnippetText(
  title: string,
  cwd: string,
  events: ReadonlyArray<ImportedTurnEventInput>
): string {
  const parts: Array<string> = [title, cwd]
  let totalLen = title.length + cwd.length + 2
  for (let i = events.length - 1; i >= 0 && totalLen < MAX_FTS_SNIPPET_CHARS; i -= 1) {
    const ev = events[i]!
    const text = ev.text.trim() || ev.toolName.trim()
    if (!text) continue
    const clipped = text.slice(0, 800)
    parts.push(clipped)
    totalLen += clipped.length + 1
  }
  return parts.join("\n").slice(0, MAX_FTS_SNIPPET_CHARS)
}

export function buildFtsMatchExpression(rawQuery: string): string | undefined {
  const tokens = rawQuery.match(/[A-Za-z0-9_]+/g)
  if (!tokens || tokens.length === 0) return undefined
  const clauses: Array<string> = []
  for (const tok of tokens.slice(0, 12)) {
    const clean = tok.trim()
    if (clean.length === 0) continue
    clauses.push(`"${clean}"*`)
  }
  return clauses.length > 0 ? clauses.join(" AND ") : undefined
}

export function makeSyntheticTurnEvent(input: {
  readonly sequence: number
  readonly kind: ImportedTurnEventInput["kind"]
  readonly text: string
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly model: string
  readonly workspace: string
  readonly createdAtMs: number
}): ImportedTurnEventInput {
  return {
    turn: `inc_${input.sequence}`,
    sequence: input.sequence,
    kind: input.kind,
    text: redactAtifContent(input.text).slice(0, 12_000),
    toolId: input.toolName ? `tc_${input.sequence}` : "",
    toolName: input.toolName ?? "",
    toolArgs: input.toolArgs ? redactAtifContent(input.toolArgs).slice(0, 4_000) : "",
    diff: "",
    failed: false,
    approvalStatus: "",
    compute: "local",
    model: input.model,
    costMsat: 0,
    sourceDevice: "local",
    workspace: input.workspace,
    usage: null,
    stopReason: "",
    createdAtMs: input.createdAtMs
  }
}

export function parseJsonlDeltaLinesFallback(
  rawDelta: string,
  startSeq: number,
  fallbackModel: string,
  fallbackWorkspace: string,
  nowMs: number
): ReadonlyArray<ImportedTurnEventInput> {
  const out: Array<ImportedTurnEventInput> = []
  let seq = startSeq
  for (const rawLine of rawDelta.split("\n")) {
    const line = rawLine.trim()
    if (!line || line[0] !== "{") continue
    let obj: Record<string, unknown>
    try {
      obj = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const type = typeof obj["type"] === "string" ? obj["type"] : ""
    const msg =
      typeof obj["message"] === "object" && obj["message"] !== null
        ? (obj["message"] as Record<string, unknown>)
        : obj
    const role =
      typeof msg["role"] === "string"
        ? msg["role"]
        : type === "user" || type === "assistant"
          ? type
          : ""
    const content = msg["content"]
    if (role === "user") {
      const text =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content
                .map((c) =>
                  typeof c === "object" &&
                  c !== null &&
                  typeof (c as Record<string, unknown>)["text"] === "string"
                    ? String((c as Record<string, unknown>)["text"])
                    : ""
                )
                .filter(Boolean)
                .join("\n")
            : ""
      if (text.trim().length > 0) {
        seq += 1
        out.push(
          makeSyntheticTurnEvent({
            sequence: seq,
            kind: "user_message",
            text,
            model: fallbackModel,
            workspace: fallbackWorkspace,
            createdAtMs: nowMs
          })
        )
      }
    } else if (role === "assistant") {
      if (typeof content === "string" && content.trim().length > 0) {
        seq += 1
        out.push(
          makeSyntheticTurnEvent({
            sequence: seq,
            kind: "text_delta",
            text: content,
            model: fallbackModel,
            workspace: fallbackWorkspace,
            createdAtMs: nowMs
          })
        )
      } else if (Array.isArray(content)) {
        for (const block of content) {
          if (typeof block !== "object" || block === null) continue
          const b = block as Record<string, unknown>
          if (b["type"] === "text" && typeof b["text"] === "string" && b["text"].trim()) {
            seq += 1
            out.push(
              makeSyntheticTurnEvent({
                sequence: seq,
                kind: "text_delta",
                text: b["text"],
                model: fallbackModel,
                workspace: fallbackWorkspace,
                createdAtMs: nowMs
              })
            )
          } else if (b["type"] === "tool_use" && typeof b["name"] === "string") {
            seq += 1
            out.push(
              makeSyntheticTurnEvent({
                sequence: seq,
                kind: "tool_call",
                text: b["name"],
                toolName: b["name"],
                toolArgs: JSON.stringify(b["input"] ?? {}),
                model: fallbackModel,
                workspace: fallbackWorkspace,
                createdAtMs: nowMs
              })
            )
          }
        }
      }
    }
  }
  return out
}

export function readIncrementalUtf8Slice(
  filePath: string,
  byteOffset: number,
  totalSize: number
): { readonly text: string; readonly nextByteOffset: number } | undefined {
  const toRead = totalSize - byteOffset
  if (toRead <= 0) return { text: "", nextByteOffset: byteOffset }
  let fd: number | undefined
  try {
    fd = fs.openSync(filePath, "r")
    const buf = Buffer.allocUnsafe(toRead)
    const bytesRead = fs.readSync(fd, buf, 0, toRead, byteOffset)
    if (bytesRead <= 0) return { text: "", nextByteOffset: byteOffset }
    const slice = buf.subarray(0, bytesRead)
    const lastNl = slice.lastIndexOf(0x0a)
    if (lastNl === slice.byteLength - 1) {
      return {
        text: slice.toString("utf8"),
        nextByteOffset: byteOffset + slice.byteLength
      }
    }
    const tailText =
      lastNl >= 0
        ? slice.subarray(lastNl + 1).toString("utf8").trim()
        : slice.toString("utf8").trim()
    if (tailText.length > 0) {
      try {
        JSON.parse(tailText)
        return {
          text: slice.toString("utf8"),
          nextByteOffset: byteOffset + slice.byteLength
        }
      } catch {
        if (lastNl >= 0) {
          const complete = slice.subarray(0, lastNl + 1)
          return {
            text: complete.toString("utf8"),
            nextByteOffset: byteOffset + complete.byteLength
          }
        }
        return { text: "", nextByteOffset: byteOffset }
      }
    }
    return {
      text: slice.toString("utf8"),
      nextByteOffset: byteOffset + slice.byteLength
    }
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // Ignore close error
      }
    }
  }
}
