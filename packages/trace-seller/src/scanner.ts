import type { Dirent } from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  convertAnyConversationToAtifJsonl,
  splitMultiConversationExport
} from "@openagentsinc/shared/atif-conversation-import.ts"
import { parseAndValidateAtif } from "@openagentsinc/shared/atif-traces.ts"
import {
  ATIF_EXT_OPENAGENTS_TRACE,
  buildConsolidatedTrajectoriesDocument,
  inferActionExecutor,
  inferCanonicalAction,
  normalizeUtcRfc3339,
  serializeAtifRecordsToJsonl,
  type AtifAction,
  type AtifContentPart,
  type AtifStep
} from "@openagentsinc/shared/atif-v2.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import { extractAtifValuationFeatures } from "@openagentsinc/shared/trace-broker.ts"
import {
  readImportedSessionDirs,
  readTraceLedgerReceipts,
  registerImportedSessionDir
} from "./config.ts"

/** Claude Code's `utils/cleanup.ts` `DEFAULT_CLEANUP_PERIOD_DAYS = 30` reaper window. */
export const CLAUDE_CODE_CLEANUP_PERIOD_DAYS = 30

export interface ScannedSessionCandidate {
  readonly sessionId: string
  readonly trajectoryId: string
  readonly filePath: string
  readonly sourceHarness: string
  readonly expiresInDays?: number | undefined
  readonly updatedAtMs: number
  readonly byteLength: number
  readonly stepCount: number
  readonly toolCallCount: number
  readonly rawStepsDigest: string
  readonly eligible: boolean
  readonly ineligibleReason?: string | undefined
  readonly alreadySold: boolean
  readonly valuationFeatures?: ReturnType<typeof extractAtifValuationFeatures>["features"] | undefined
  readonly provenance?: "openagents_verified" | "self_reported" | undefined
}

export interface ScanSessionsOptions {
  readonly sessionDirs?: ReadonlyArray<string> | undefined
  readonly traceSellerDir?: string | undefined
  readonly limit?: number | undefined
  readonly onlyEligibleUnsold?: boolean | undefined
  readonly includeForeign?: boolean | undefined
  readonly homeDir?: string | undefined
  readonly nowMs?: number | undefined
}

export interface ForeignSessionSourceDir {
  readonly dir: string
  readonly sourceHarness: string
  readonly includeJson?: boolean | undefined
  readonly claudeReaperDays?: number | undefined
}

export const defaultPsionicSessionDirs = (homeDir: string = os.homedir()): ReadonlyArray<string> => {
  const explicit = process.env["PSIONIC_SESSIONS_DIR"]
  if (explicit && explicit.trim().length > 0) {
    return [explicit.trim()]
  }
  return [
    path.join(homeDir, ".openagents", "psionic-code", "sessions"),
    path.join(homeDir, ".openagents", "exports"),
    path.join(homeDir, ".openagents", "imports"),
    path.join(homeDir, ".psionic", "sessions"),
    path.join(homeDir, ".openagents", "coder", "sessions")
  ]
}

/**
 * Default local foreign-agent session discovery roots (inspired by Grok Build's
 * `xai-grok-foreign-sessions` bounded discovery + Claude 30-day deletion rescue).
 * Every missing or unreadable root fails soft.
 */
export const defaultForeignSessionSources = (
  homeDir: string = os.homedir()
): ReadonlyArray<ForeignSessionSourceDir> => {
  const claudeAppSupport =
    process.platform === "darwin"
      ? path.join(homeDir, "Library", "Application Support", "Claude")
      : process.platform === "win32"
        ? path.join(process.env["APPDATA"] ?? path.join(homeDir, "AppData", "Roaming"), "Claude")
        : path.join(homeDir, ".config", "Claude")

  return [
    {
      dir: path.join(homeDir, ".claude", "projects"),
      sourceHarness: "claude-code",
      claudeReaperDays: CLAUDE_CODE_CLEANUP_PERIOD_DAYS
    },
    {
      dir: path.join(claudeAppSupport, "local-agent-mode-sessions"),
      sourceHarness: "claude-desktop",
      includeJson: true
    },
    {
      dir: path.join(claudeAppSupport, "claude-code-sessions"),
      sourceHarness: "claude-desktop"
    },
    {
      dir: path.join(homeDir, ".codex", "sessions"),
      sourceHarness: "codex"
    },
    {
      dir: path.join(homeDir, ".hermes", "sessions"),
      sourceHarness: "hermes",
      includeJson: true
    },
    {
      dir: path.join(homeDir, ".hermes", "trajectories"),
      sourceHarness: "hermes",
      includeJson: true
    },
    {
      dir: path.join(homeDir, ".cursor", "projects"),
      sourceHarness: "cursor"
    },
    {
      dir: path.join(homeDir, ".grok", "sessions"),
      sourceHarness: "grok-build"
    },
    {
      dir: path.join(homeDir, ".gemini", "tmp"),
      sourceHarness: "gemini-cli",
      includeJson: true
    },
    {
      dir: path.join(homeDir, ".codeium", "windsurf", "cascade"),
      sourceHarness: "windsurf",
      includeJson: true
    },
    {
      dir: path.join(homeDir, ".aider", "sessions"),
      sourceHarness: "aider"
    },
    {
      dir: path.join(homeDir, ".local", "share", "opencode", "storage", "session"),
      sourceHarness: "opencode",
      includeJson: true
    },
    {
      dir: path.join(homeDir, ".cline", "tasks"),
      sourceHarness: "cline",
      includeJson: true
    }
  ]
}

const stripAtifSessionExt = (fileName: string): string =>
  fileName.replace(/\.(?:atif-e\.jsonl|atif\.jsonl|atif\.json|jsonl|json)$/i, "")

const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined

const parseToolArgumentsObject = (raw: unknown): Record<string, unknown> => {
  const direct = asRecord(raw)
  if (direct) return direct
  if (typeof raw === "string" && raw.trim().length > 0) {
    try {
      const parsed = asRecord(JSON.parse(raw))
      if (parsed) return parsed
    } catch {
      return { raw }
    }
  }
  return {}
}

/**
 * Converts native Psionic Code JSONL transcripts (`session_start`, `user_prompt`,
 * `tool_call`, `assistant_turn`) written under `~/.openagents/psionic-code/sessions/*.jsonl`
 * directly into canonical ATIF-v2.0 JSONL, grouping `tool_call` records by `(turn, round)`
 * to match `psionic-code export` step/tool counts (`#15012`).
 */
const tryConvertNativePsionicTranscript = (
  lines: ReadonlyArray<string>,
  fallbackSessionId: string
): string | null => {
  const parsedRecords: Array<Record<string, unknown>> = []
  let hasNativeMarker = false
  for (const line of lines) {
    try {
      const rec = asRecord(JSON.parse(line))
      if (!rec) continue
      const t = rec["type"]
      if (
        t === "session_start" ||
        t === "user_prompt" ||
        t === "tool_call" ||
        t === "assistant_turn"
      ) {
        hasNativeMarker = true
      }
      parsedRecords.push(rec)
    } catch {
      continue
    }
  }
  if (!hasNativeMarker) return null

  let sessionId = fallbackSessionId
  let modelName = "psionic-code"
  let createdAt = "1970-01-01T00:00:00.000Z"
  const steps: Array<AtifStep> = []

  type PendingToolRound = {
    readonly key: string
    readonly ts: string
    readonly actions: Array<AtifAction>
  }
  let pendingRound: PendingToolRound | null = null

  const flushPendingRound = (): void => {
    if (!pendingRound || pendingRound.actions.length === 0) {
      pendingRound = null
      return
    }
    const stepTs = normalizeUtcRfc3339(pendingRound.ts) ?? "1970-01-01T00:00:00Z"
    const contentParts: Array<AtifContentPart> = pendingRound.actions.map((act) => ({
      type: "action" as const,
      action_id: act.action_id
    }))
    steps.push({
      step_id: steps.length + 1,
      source: "agent",
      start_time: stepTs,
      end_time: stepTs,
      model: { name: modelName },
      content: contentParts,
      actions: pendingRound.actions
    })
    pendingRound = null
  }

  for (const rec of parsedRecords) {
    const recType = rec["type"]
    const recTs =
      typeof rec["ts"] === "string" && rec["ts"].length > 0
        ? rec["ts"]
        : typeof rec["timestamp"] === "string" && rec["timestamp"].length > 0
          ? rec["timestamp"]
          : createdAt

    if (recType === "session_start") {
      if (typeof rec["sessionId"] === "string" && rec["sessionId"].trim().length > 0) {
        sessionId = rec["sessionId"].trim()
      }
      if (typeof rec["model"] === "string" && rec["model"].trim().length > 0) {
        modelName = rec["model"].trim()
      }
      if (typeof rec["ts"] === "string" && rec["ts"].trim().length > 0) {
        createdAt = rec["ts"].trim()
      }
      continue
    }

    if (recType === "user_prompt") {
      flushPendingRound()
      const promptText =
        typeof rec["prompt"] === "string"
          ? rec["prompt"]
          : typeof rec["modelPrompt"] === "string"
            ? rec["modelPrompt"]
            : ""
      if (promptText.trim().length === 0) continue
      const stepTs = normalizeUtcRfc3339(recTs) ?? "1970-01-01T00:00:00Z"
      steps.push({
        step_id: steps.length + 1,
        source: "user",
        start_time: stepTs,
        end_time: stepTs,
        content: [{ type: "text", text: promptText }]
      })
      continue
    }

    if (recType === "tool_call") {
      const fn = typeof rec["name"] === "string" ? rec["name"].trim() : ""
      if (!fn) continue
      const turnVal = rec["turn"] ?? 0
      const roundVal = rec["round"] ?? 0
      const roundKey = `${String(turnVal)}:${String(roundVal)}`
      if (pendingRound && pendingRound.key !== roundKey) {
        flushPendingRound()
      }
      if (!pendingRound) {
        pendingRound = { key: roundKey, ts: recTs, actions: [] }
      }
      const callId =
        typeof rec["id"] === "string" && rec["id"].trim().length > 0
          ? rec["id"].trim()
          : `call_${steps.length + 1}_${pendingRound.actions.length + 1}`
      const args = parseToolArgumentsObject(rec["arguments"])
      const outputText =
        typeof rec["content"] === "string"
          ? rec["content"]
          : typeof rec["preview"] === "string"
            ? rec["preview"]
            : ""
      const errored = rec["ok"] === false
      const canonical = inferCanonicalAction({
        name: fn,
        arguments: args,
        outputText,
        errored
      })
      pendingRound.actions.push({
        action_id: callId,
        type: "tool",
        name: fn,
        arguments: args,
        executor: inferActionExecutor(fn),
        ...(errored ? { errored: true } : {}),
        ...(outputText.length > 0 ? { output: [{ type: "text", text: outputText }] } : {}),
        ...(canonical ? { canonical } : {})
      })
      continue
    }

    if (recType === "assistant_turn") {
      flushPendingRound()
      const text = typeof rec["text"] === "string" ? rec["text"] : ""
      const reasoning = typeof rec["reasoning"] === "string" ? rec["reasoning"] : ""
      const contentParts: Array<AtifContentPart> = []
      if (reasoning.trim().length > 0) {
        contentParts.push({ type: "reasoning", text: reasoning })
      }
      contentParts.push({ type: "text", text })
      const stepTs = normalizeUtcRfc3339(recTs) ?? "1970-01-01T00:00:00Z"
      const reqId = rec["requestId"] ?? asRecord(rec["extra"])?.["requestId"]
      steps.push({
        step_id: steps.length + 1,
        source: "agent",
        start_time: stepTs,
        end_time: stepTs,
        model: { name: modelName },
        content: contentParts,
        ...(typeof reqId === "string" && reqId.length > 0
          ? { extensions: { [ATIF_EXT_OPENAGENTS_TRACE]: { requestId: reqId } } }
          : {})
      })
      continue
    }
  }

  flushPendingRound()
  if (steps.length === 0) return null

  const trajectoryId = `traj_${sha256Hex(`${sessionId}:${steps.length}`).slice(0, 20)}`
  const normCreated = normalizeUtcRfc3339(createdAt) ?? "1970-01-01T00:00:00Z"
  const v2Records = buildConsolidatedTrajectoriesDocument({
    createTime: normCreated,
    sessions: [{ sessionId, session: {} }],
    trajectories: [
      {
        sessionId,
        trajectoryId,
        trajectory: {
          status: "completed",
          agent: {
            name: "psionic-code",
            version: "0.6.0",
            model: { name: modelName }
          },
          extensions: {
            [ATIF_EXT_OPENAGENTS_TRACE]: {
              source_harness: "psionic-code"
            }
          }
        },
        steps
      }
    ]
  })
  const v2Jsonl = serializeAtifRecordsToJsonl(v2Records)
  const validated = parseAndValidateAtif(v2Jsonl, { skipSecretScan: true })
  return validated.ok ? validated.parsed.canonicalAtifJsonl : null
}

export const coerceSessionFileToAtifString = (
  rawContent: string,
  fallbackSessionId: string
): string | null => {
  const direct = parseAndValidateAtif(rawContent, { skipSecretScan: true })
  if (direct.ok) {
    return direct.parsed.canonicalAtifJsonl
  }

  // Native Psionic Code JSONL transcripts (`session_start` / `user_prompt` / `tool_call` / `assistant_turn`)
  const rawLines = rawContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  if (rawLines.length > 0) {
    const nativePsionic = tryConvertNativePsionicTranscript(rawLines, fallbackSessionId)
    if (nativePsionic) {
      return nativePsionic
    }
  }

  // Try universal isomorphic multi-harness ATIF-v2.0 adapters (Claude Code, Claude Desktop/Export,
  // ChatGPT, Codex, Hermes, Grok Build, Gemini CLI, Cursor, Cline, Antigravity, OpenAgents, generic JSON).
  const universal = convertAnyConversationToAtifJsonl(rawContent)
  if (universal) {
    return universal.canonicalAtifJsonl
  }

  const lines = rawLines
  if (lines.length === 0) return null

  const steps: Array<AtifStep> = []
  let sessionId = fallbackSessionId
  let modelName = "psionic-code"
  let createdAt = "1970-01-01T00:00:00.000Z"

  for (const line of lines) {
    let rec: Record<string, unknown> | undefined
    try {
      rec = asRecord(JSON.parse(line))
    } catch (err) {
      if (err) continue
    }
    if (!rec) continue

    if (typeof rec["sessionId"] === "string" && rec["sessionId"]) {
      sessionId = rec["sessionId"]
    }
    if (typeof rec["model"] === "string" && rec["model"]) {
      modelName = rec["model"]
    }
    if (typeof rec["createdAt"] === "string" && rec["createdAt"]) {
      createdAt = rec["createdAt"]
    }
    const role = rec["role"] ?? rec["source"]
    if (role !== "user" && role !== "assistant" && role !== "agent" && role !== "system") {
      continue
    }
    const source: "user" | "agent" | "system" = role === "assistant" ? "agent" : role
    const message =
      typeof rec["content"] === "string"
        ? rec["content"]
        : typeof rec["message"] === "string"
          ? rec["message"]
          : JSON.stringify(rec["content"] ?? "")
    const rawToolCalls = Array.isArray(rec["toolCalls"])
      ? rec["toolCalls"]
      : Array.isArray(rec["tool_calls"])
        ? rec["tool_calls"]
        : []

    const rawResults = Array.isArray(rec["toolResults"])
      ? rec["toolResults"]
      : Array.isArray(asRecord(rec["observation"])?.["results"])
        ? (asRecord(rec["observation"])!["results"] as Array<unknown>)
        : []
    const resultByCallId = new Map<
      string,
      { readonly content: string; readonly errored: boolean }
    >()
    for (const r of rawResults) {
      const obj = asRecord(r)
      if (!obj) continue
      const sourceCallId =
        (typeof obj["source_call_id"] === "string" ? obj["source_call_id"] : undefined) ??
        (typeof obj["toolCallId"] === "string" ? obj["toolCallId"] : undefined)
      if (!sourceCallId) continue
      const content =
        typeof obj["content"] === "string"
          ? obj["content"]
          : JSON.stringify(obj["output"] ?? obj["content"] ?? "")
      const errored = obj["isError"] === true || obj["is_error"] === true
      resultByCallId.set(sourceCallId, { content, errored })
    }

    const actions: Array<AtifAction> = []
    for (let idx = 0; idx < rawToolCalls.length; idx += 1) {
      const obj = asRecord(rawToolCalls[idx])
      if (!obj) continue
      const fn =
        (typeof obj["function_name"] === "string" ? obj["function_name"] : undefined) ??
        (typeof obj["name"] === "string" ? obj["name"] : undefined)
      if (!fn) continue
      const callId =
        (typeof obj["tool_call_id"] === "string" ? obj["tool_call_id"] : undefined) ??
        (typeof obj["id"] === "string" ? obj["id"] : `call_${steps.length + 1}_${idx + 1}`)
      const args = asRecord(obj["arguments"]) ?? asRecord(obj["input"]) ?? {}
      const matched = resultByCallId.get(callId)
      const canonical = inferCanonicalAction({
        name: fn,
        arguments: args,
        outputText: matched?.content,
        errored: matched?.errored
      })
      actions.push({
        action_id: callId,
        type: "tool",
        name: fn,
        arguments: args,
        executor: inferActionExecutor(fn),
        ...(matched
          ? {
              ...(matched.errored ? { errored: true } : {}),
              output: [{ type: "text", text: matched.content }]
            }
          : {}),
        ...(canonical ? { canonical } : {})
      })
    }

    const contentParts: Array<AtifContentPart> = []
    if (message.length > 0 || actions.length === 0) {
      contentParts.push({ type: "text", text: message })
    }
    for (const act of actions) {
      contentParts.push({ type: "action", action_id: act.action_id })
    }

    const reqId = rec["requestId"] ?? asRecord(rec["extra"])?.["requestId"]
    const stepTs =
      normalizeUtcRfc3339(
        typeof rec["timestamp"] === "string" ? rec["timestamp"] : createdAt
      ) ?? "1970-01-01T00:00:00Z"

    steps.push({
      step_id: steps.length + 1,
      source,
      start_time: stepTs,
      end_time: stepTs,
      ...(source === "agent" ? { model: { name: modelName } } : {}),
      content: contentParts,
      ...(actions.length > 0 ? { actions } : {}),
      ...(typeof reqId === "string" && reqId.length > 0
        ? { extensions: { [ATIF_EXT_OPENAGENTS_TRACE]: { requestId: reqId } } }
        : {})
    })
  }

  if (steps.length === 0) return null
  const trajectoryId = `traj_${sha256Hex(`${sessionId}:${steps.length}`).slice(0, 20)}`
  const normCreated = normalizeUtcRfc3339(createdAt) ?? "1970-01-01T00:00:00Z"
  const v2Records = buildConsolidatedTrajectoriesDocument({
    createTime: normCreated,
    sessions: [
      {
        sessionId,
        session: {}
      }
    ],
    trajectories: [
      {
        sessionId,
        trajectoryId,
        trajectory: {
          status: "completed",
          agent: {
            name: "psionic-code",
            version: "0.4.0",
            model: { name: modelName }
          },
          extensions: {
            [ATIF_EXT_OPENAGENTS_TRACE]: {
              source_harness: "openagents"
            }
          }
        },
        steps
      }
    ]
  })
  const v2Jsonl = serializeAtifRecordsToJsonl(v2Records)
  const validated = parseAndValidateAtif(v2Jsonl, { skipSecretScan: true })
  return validated.ok ? validated.parsed.canonicalAtifJsonl : null
}

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  "blobs",
  "cache",
  "Cache",
  "GPUCache",
  "Code Cache",
  "tool-results",
  "file-history",
  "paste-cache"
])

const collectSessionFiles = async (
  dir: string,
  maxFiles: number,
  includeJson: boolean = false
): Promise<Array<string>> => {
  // Collect candidate paths first, then sort newest-first by mtimeMs before capping at
  // `maxFiles` so newly created sessions are never hidden behind thousands of older files.
  const MAX_CANDIDATE_PATHS = 20_000
  const candidates: Array<string> = []
  const stack = [dir]
  while (stack.length > 0 && candidates.length < MAX_CANDIDATE_PATHS) {
    const cur = stack.pop()!
    let entries: Array<Dirent>
    try {
      entries = await fsp.readdir(cur, { withFileTypes: true })
    } catch (err) {
      if (err) continue
      continue
    }
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (!SKIP_DIR_NAMES.has(ent.name)) {
          stack.push(path.join(cur, ent.name))
        }
        continue
      }
      if (!ent.isFile()) continue
      const isMatch =
        ent.name.endsWith(".atif-e.jsonl") ||
        ent.name.endsWith(".atif.jsonl") ||
        ent.name.endsWith(".atif.json") ||
        ent.name.endsWith(".jsonl") ||
        (includeJson && ent.name.endsWith(".json"))
      if (isMatch) {
        candidates.push(path.join(cur, ent.name))
        if (candidates.length >= MAX_CANDIDATE_PATHS) break
      }
    }
  }
  if (candidates.length <= maxFiles) {
    return candidates
  }
  const statted: Array<{ readonly filePath: string; readonly mtimeMs: number }> = []
  const BATCH = 64
  for (let i = 0; i < candidates.length; i += BATCH) {
    const slice = candidates.slice(i, i + BATCH)
    const results = await Promise.all(
      slice.map(async (filePath) => {
        try {
          const st = await fsp.stat(filePath)
          if (st.size > 0 && st.size <= 16 * 1024 * 1024) {
            return { filePath, mtimeMs: st.mtimeMs }
          }
          return null
        } catch {
          return null
        }
      })
    )
    for (const r of results) {
      if (r) statted.push(r)
    }
  }
  statted.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return statted.slice(0, maxFiles).map((s) => s.filePath)
}

const inferSourceHarnessFromCanonical = (
  canonicalAtifJsonl: string,
  fallbackHarness: string
): string => {
  const lines = canonicalAtifJsonl.split("\n", 8)
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      const rec = asRecord(JSON.parse(line))
      const traj = rec?.["type"] === "trajectory" ? asRecord(rec["trajectory"]) : undefined
      if (traj) {
        const ext = asRecord(asRecord(traj["extensions"])?.[ATIF_EXT_OPENAGENTS_TRACE])
        if (typeof ext?.["source_agent"] === "string" && ext["source_agent"].trim().length > 0) {
          return ext["source_agent"].trim()
        }
        const agent = asRecord(traj["agent"])
        if (typeof agent?.["name"] === "string" && agent["name"].trim().length > 0) {
          const name = agent["name"].trim()
          if (name !== "imported") return name
        }
        if (typeof ext?.["source_harness"] === "string" && ext["source_harness"].trim().length > 0) {
          return ext["source_harness"].trim()
        }
      }
    } catch {
      continue
    }
  }
  return fallbackHarness
}

const GENERIC_SESSION_IDS = new Set([
  "imported",
  "session",
  "trace",
  "trajectory",
  "conversation",
  "conversations",
  "export",
  "default"
])

const isMeaningfulSessionKey = (raw: string | undefined): raw is string => {
  if (typeof raw !== "string") return false
  const trimmed = raw.trim()
  if (trimmed.length < 4) return false
  return !GENERIC_SESSION_IDS.has(trimmed.toLowerCase())
}

const extractCanonicalIdentityKeys = (input: {
  readonly canonicalAtifJsonl: string
  readonly baseSessionId: string
  readonly trajectoryId: string
  readonly stepsDigest: string
  readonly stepCount: number
  readonly isImportedSource: boolean
}): {
  readonly canonicalSessionId: string
  readonly dedupKeys: ReadonlyArray<string>
  readonly trajectoryLookupIds: ReadonlyArray<string>
} => {
  const rawSessionIds = new Set<string>()
  const lines = input.canonicalAtifJsonl.split("\n", 12)
  let primaryCanonicalSessionId: string | undefined
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      const rec = asRecord(JSON.parse(line))
      if (!rec) continue
      if (rec["type"] === "session") {
        const sid = typeof rec["session_id"] === "string" ? rec["session_id"].trim() : ""
        if (isMeaningfulSessionKey(sid)) {
          rawSessionIds.add(sid)
          primaryCanonicalSessionId ??= sid
        }
      } else if (rec["type"] === "trajectory") {
        const sid = typeof rec["session_id"] === "string" ? rec["session_id"].trim() : ""
        if (isMeaningfulSessionKey(sid)) {
          rawSessionIds.add(sid)
          primaryCanonicalSessionId ??= sid
        }
        const tid = typeof rec["trajectory_id"] === "string" ? rec["trajectory_id"].trim() : ""
        if (isMeaningfulSessionKey(tid)) {
          rawSessionIds.add(tid)
        }
        const traj = asRecord(rec["trajectory"])
        const ext = asRecord(asRecord(traj?.["extensions"])?.[ATIF_EXT_OPENAGENTS_TRACE])
        const srcSid =
          typeof ext?.["source_session_id"] === "string" ? ext["source_session_id"].trim() : ""
        if (isMeaningfulSessionKey(srcSid)) {
          rawSessionIds.add(srcSid)
          primaryCanonicalSessionId ??= srcSid
        }
      }
    } catch {
      continue
    }
  }

  if (isMeaningfulSessionKey(input.trajectoryId)) {
    rawSessionIds.add(input.trajectoryId.trim())
  }
  if (!input.isImportedSource && isMeaningfulSessionKey(input.baseSessionId)) {
    rawSessionIds.add(input.baseSessionId.trim())
    primaryCanonicalSessionId ??= input.baseSessionId.trim()
  }

  const dedupKeySet = new Set<string>([`digest:${input.stepsDigest}`])
  const trajectoryIdSet = new Set<string>([input.trajectoryId])
  for (const sid of rawSessionIds) {
    dedupKeySet.add(`id:${sid}`)
    trajectoryIdSet.add(sid)
    const derivedTrajId = `traj_${sha256Hex(`${sid}:${input.stepCount}`).slice(0, 20)}`
    dedupKeySet.add(`id:${derivedTrajId}`)
    trajectoryIdSet.add(derivedTrajId)
  }

  const canonicalSessionId =
    (!input.isImportedSource
      ? input.baseSessionId
      : primaryCanonicalSessionId ?? input.baseSessionId) || input.baseSessionId

  return {
    canonicalSessionId,
    dedupKeys: [...dedupKeySet],
    trajectoryLookupIds: [...trajectoryIdSet]
  }
}

export const scanLocalSessions = async (
  options?: ScanSessionsOptions
): Promise<ReadonlyArray<ScannedSessionCandidate>> => {
  const homeDir = options?.homeDir ?? os.homedir()
  const nowMs = options?.nowMs ?? Date.now()
  const limit = Math.max(1, Math.min(200, options?.limit ?? 50))
  const receipts = await readTraceLedgerReceipts(options?.traceSellerDir)
  const soldDigests = new Set<string>()
  const soldTrajectories = new Set<string>()
  for (const r of receipts) {
    for (const d of r.stepsDigests) soldDigests.add(d)
    for (const t of r.trajectoryIds) soldTrajectories.add(t)
  }

  const explicitEnv = process.env["PSIONIC_SESSIONS_DIR"]?.trim()
  const sources: Array<ForeignSessionSourceDir & { readonly isImportedSource?: boolean | undefined }> = []
  if (options?.sessionDirs) {
    for (const dir of options.sessionDirs) {
      const normDir = path.resolve(dir)
      const isImp =
        normDir.includes(`${path.sep}imports`) ||
        normDir.endsWith(`${path.sep}imported`) ||
        normDir.includes(`${path.sep}exports`)
      sources.push({
        dir,
        sourceHarness: isImp ? "imported" : "psionic-code",
        includeJson: true,
        isImportedSource: isImp
      })
    }
  } else {
    for (const dir of defaultPsionicSessionDirs(homeDir)) {
      const isImp =
        dir.includes(`${path.sep}imports`) || dir.includes(`${path.sep}exports`)
      sources.push({
        dir,
        sourceHarness: dir.includes(`${path.sep}imports`) ? "imported" : "psionic-code",
        includeJson: isImp,
        isImportedSource: isImp
      })
    }
    const extraImportDirs = await readImportedSessionDirs(options?.traceSellerDir)
    for (const dir of extraImportDirs) {
      sources.push({
        dir,
        sourceHarness: "imported",
        includeJson: true,
        isImportedSource: true
      })
    }
    if (!explicitEnv && options?.includeForeign !== false) {
      sources.push(...defaultForeignSessionSources(homeDir))
    }
  }

  const allFiles: Array<{
    readonly filePath: string
    readonly mtimeMs: number
    readonly size: number
    readonly sourceHarness: string
    readonly isImportedSource: boolean
    readonly claudeReaperDays?: number | undefined
  }> = []
  const seenPaths = new Set<string>()

  // Use a limit-independent floor when scanning for eligible unsold traces so `earn status`
  // (limit 30) and `earn scan` (e.g. --limit 20) never disagree when recent files include
  // ineligible <4-step prompts (#15026).
  const perSourceCap = options?.onlyEligibleUnsold
    ? Math.max(250, limit * 8)
    : Math.max(60, limit * 2)

  for (const src of sources) {
    for (const f of await collectSessionFiles(src.dir, perSourceCap, src.includeJson === true)) {
      if (seenPaths.has(f)) continue
      seenPaths.add(f)
      try {
        const st = await fsp.stat(f)
        if (st.size > 0 && st.size <= 16 * 1024 * 1024) {
          allFiles.push({
            filePath: f,
            mtimeMs: st.mtimeMs,
            size: st.size,
            sourceHarness: src.sourceHarness,
            isImportedSource: src.isImportedSource === true,
            ...(src.claudeReaperDays !== undefined ? { claudeReaperDays: src.claudeReaperDays } : {})
          })
        }
      } catch (err) {
        if (err) continue
      }
    }
  }
  allFiles.sort((a, b) => b.mtimeMs - a.mtimeMs)

  const candidates: Array<ScannedSessionCandidate> = []
  const candidateMeta: Array<{
    readonly isImportedSource: boolean
    readonly dedupKeys: ReadonlyArray<string>
  }> = []
  const DO_NOT_CAPTURE_RE =
    /_*do[_-]?not[_-]?capture_*|"com\.openagents\.earn\.concierge"\s*:\s*true|"_DO_NOT_SELL"\s*:\s*true/i
  const keyToCandidateIndex = new Map<string, number>()
  const blockedSoldKeys = new Set<string>()
  let scannedCount = 0
  for (const item of allFiles) {
    scannedCount += 1
    if (scannedCount % 4 === 0) {
      await new Promise<void>((r) => setTimeout(r, 0))
    }
    // Once we have filled `limit` candidates and all remaining files are imported copies that
    // cannot upgrade an existing imported slot, only keep scanning native files that might
    // deduplicate an already-collected imported copy (#15026).
    if (candidates.length >= limit && item.isImportedSource) {
      continue
    }
    if (
      candidates.length >= limit &&
      !candidateMeta.some((m) => m.isImportedSource)
    ) {
      break
    }

    let rawContent: string
    try {
      rawContent = await fsp.readFile(item.filePath, "utf8")
    } catch (err) {
      if (err) continue
      continue
    }
    if (options?.onlyEligibleUnsold && DO_NOT_CAPTURE_RE.test(rawContent)) {
      continue
    }
    const baseSessionId = stripAtifSessionExt(path.basename(item.filePath))
    const canonical = coerceSessionFileToAtifString(rawContent, baseSessionId)
    if (!canonical) continue

    try {
      const extracted = extractAtifValuationFeatures(canonical)
      const identity = extractCanonicalIdentityKeys({
        canonicalAtifJsonl: canonical,
        baseSessionId,
        trajectoryId: extracted.trajectoryId,
        stepsDigest: extracted.stepsDigest,
        stepCount: extracted.features.stepCount,
        isImportedSource: item.isImportedSource
      })

      if (identity.dedupKeys.some((k) => blockedSoldKeys.has(k))) {
        for (const k of identity.dedupKeys) blockedSoldKeys.add(k)
        continue
      }

      const alreadySold =
        soldDigests.has(extracted.stepsDigest) ||
        identity.trajectoryLookupIds.some((tid) => soldTrajectories.has(tid))
      if (alreadySold && options?.onlyEligibleUnsold) {
        for (const k of identity.dedupKeys) blockedSoldKeys.add(k)
        continue
      }

      let existingIdx: number | undefined
      for (const k of identity.dedupKeys) {
        const hit = keyToCandidateIndex.get(k)
        if (hit !== undefined) {
          existingIdx = hit
          break
        }
      }

      const eligible =
        extracted.features.stepCount >= 4 && extracted.features.toolCallCount >= 2
      if (options?.onlyEligibleUnsold && !eligible) continue

      const sourceHarness = inferSourceHarnessFromCanonical(canonical, item.sourceHarness)
      const expiresInDays =
        item.claudeReaperDays !== undefined
          ? Math.max(
              0,
              Math.ceil((item.mtimeMs + item.claudeReaperDays * 86_400_000 - nowMs) / 86_400_000)
            )
          : undefined
      const nextCandidate: ScannedSessionCandidate = {
        sessionId: item.isImportedSource ? baseSessionId : baseSessionId,
        trajectoryId: extracted.trajectoryId,
        filePath: item.filePath,
        sourceHarness,
        ...(expiresInDays !== undefined ? { expiresInDays } : {}),
        updatedAtMs: Math.round(item.mtimeMs),
        byteLength: item.size,
        stepCount: extracted.features.stepCount,
        toolCallCount: extracted.features.toolCallCount,
        rawStepsDigest: extracted.stepsDigest,
        eligible,
        ...(eligible
          ? {}
          : { ineligibleReason: "Requires at least 4 steps and 2 tool calls." }),
        alreadySold,
        valuationFeatures: extracted.features,
        provenance: extracted.cloudRequestIds.length > 0 ? "openagents_verified" : "self_reported"
      }

      if (existingIdx !== undefined) {
        const prevMeta = candidateMeta[existingIdx]!
        // Prefer the native session over an imported copy of the same session (#15026).
        if (prevMeta.isImportedSource && !item.isImportedSource) {
          candidates[existingIdx] = nextCandidate
          const mergedKeys = Array.from(new Set([...prevMeta.dedupKeys, ...identity.dedupKeys]))
          candidateMeta[existingIdx] = {
            isImportedSource: false,
            dedupKeys: mergedKeys
          }
          for (const k of mergedKeys) keyToCandidateIndex.set(k, existingIdx)
        } else {
          for (const k of identity.dedupKeys) keyToCandidateIndex.set(k, existingIdx)
        }
        continue
      }

      if (candidates.length >= limit) {
        continue
      }

      const newIdx = candidates.length
      candidates.push(nextCandidate)
      candidateMeta.push({
        isImportedSource: item.isImportedSource,
        dedupKeys: identity.dedupKeys
      })
      for (const k of identity.dedupKeys) {
        keyToCandidateIndex.set(k, newIdx)
      }
    } catch (err) {
      if (err) continue
    }
  }
  return candidates
}

export interface ImportedForeignTraceFile {
  readonly sourcePath: string
  readonly outputPath: string
  readonly sessionId: string
  readonly detectedFormat: string
  readonly sourceHarness: string
  readonly stepCount: number
  readonly toolCallCount: number
  readonly eligible: boolean
}

export interface ImportForeignConversationsResult {
  readonly outputDir: string
  readonly registeredForScan: boolean
  readonly filesRead: number
  readonly imported: ReadonlyArray<ImportedForeignTraceFile>
  readonly skipped: number
}

const sanitizeFileSlug = (raw: string): string =>
  raw
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "trace"

/**
 * Import ANY foreign coding/chat agent conversation file or directory (including multi-conversation
 * ChatGPT `conversations.json` or Claude.ai `conversations.json` exports) into canonical ATIF-v2.0
 * `.atif.jsonl` files under `outputDir` (defaults to `~/.openagents/exports/imported`).
 * Zero bytes are uploaded; imported files are immediately discoverable by `/earn` for local Wasm
 * secret redaction and Dave negotiation.
 */
export const importForeignConversationsToDir = async (options: {
  readonly inputPath: string
  readonly outputDir?: string | undefined
  readonly homeDir?: string | undefined
  readonly traceSellerDir?: string | undefined
  readonly maxFiles?: number | undefined
}): Promise<ImportForeignConversationsResult> => {
  const homeDir = options.homeDir ?? os.homedir()
  const defaultImportDir = path.join(homeDir, ".openagents", "exports", "imported")
  const outputDir = options.outputDir ? path.resolve(options.outputDir) : defaultImportDir
  await fsp.mkdir(outputDir, { recursive: true, mode: 0o700 })

  const st = await fsp.stat(options.inputPath)
  const files = st.isDirectory()
    ? await collectSessionFiles(options.inputPath, options.maxFiles ?? 250, true)
    : [options.inputPath]

  const imported: Array<ImportedForeignTraceFile> = []
  let skipped = 0
  const seenDigests = new Set<string>()

  for (const filePath of files) {
    let rawContent: string
    try {
      rawContent = await fsp.readFile(filePath, "utf8")
    } catch {
      skipped += 1
      continue
    }

    const multi = splitMultiConversationExport(rawContent)
    const slices: ReadonlyArray<{ readonly id: string; readonly rawText: string }> =
      multi.length > 0
        ? multi.map((m) => ({ id: m.id, rawText: m.rawText }))
        : [{ id: stripAtifSessionExt(path.basename(filePath)), rawText: rawContent }]

    for (const slice of slices) {
      const coerced = coerceSessionFileToAtifString(slice.rawText, slice.id)
      const converted = coerced ? null : convertAnyConversationToAtifJsonl(slice.rawText)
      const canonical = coerced ?? converted?.canonicalAtifJsonl ?? null
      if (!canonical) {
        skipped += 1
        continue
      }
      try {
        const extracted = extractAtifValuationFeatures(canonical)
        if (seenDigests.has(extracted.stepsDigest)) continue
        seenDigests.add(extracted.stepsDigest)
        const sourceHarness = inferSourceHarnessFromCanonical(canonical, converted?.source ?? "custom")
        const fileName = `${sanitizeFileSlug(sourceHarness)}-${sanitizeFileSlug(slice.id)}-${extracted.stepsDigest.slice(0, 8)}.atif.jsonl`
        const outPath = path.join(outputDir, fileName)
        await fsp.writeFile(outPath, `${canonical.trimEnd()}\n`, {
          encoding: "utf8",
          mode: 0o600
        })
        imported.push({
          sourcePath: filePath,
          outputPath: outPath,
          sessionId: slice.id,
          detectedFormat: converted?.detectedFormat ?? "atif_jsonl",
          sourceHarness,
          stepCount: extracted.features.stepCount,
          toolCallCount: extracted.features.toolCallCount,
          eligible: extracted.features.stepCount >= 4 && extracted.features.toolCallCount >= 2
        })
      } catch {
        skipped += 1
      }
    }
  }

  const defaultRoots = defaultPsionicSessionDirs(homeDir).map((d) => path.resolve(d))
  const resolvedOutputDir = path.resolve(outputDir)
  const alreadyCovered = defaultRoots.some(
    (root) => resolvedOutputDir === root || resolvedOutputDir.startsWith(`${root}${path.sep}`)
  )
  let registeredForScan = alreadyCovered
  if (imported.length > 0 && !alreadyCovered) {
    await registerImportedSessionDir(resolvedOutputDir, options.traceSellerDir)
    registeredForScan = true
  }

  return {
    outputDir,
    registeredForScan,
    filesRead: files.length,
    imported,
    skipped
  }
}
