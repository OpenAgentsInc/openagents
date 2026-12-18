import type { Dirent } from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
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
import { readTraceLedgerReceipts } from "./config.ts"

export interface ScannedSessionCandidate {
  readonly sessionId: string
  readonly trajectoryId: string
  readonly filePath: string
  readonly updatedAtMs: number
  readonly byteLength: number
  readonly stepCount: number
  readonly toolCallCount: number
  readonly rawStepsDigest: string
  readonly eligible: boolean
  readonly ineligibleReason?: string | undefined
  readonly alreadySold: boolean
}

export interface ScanSessionsOptions {
  readonly sessionDirs?: ReadonlyArray<string> | undefined
  readonly traceSellerDir?: string | undefined
  readonly limit?: number | undefined
}

export const defaultPsionicSessionDirs = (): ReadonlyArray<string> => {
  const explicit = process.env["PSIONIC_SESSIONS_DIR"]
  if (explicit && explicit.trim().length > 0) {
    return [explicit.trim()]
  }
  const home = os.homedir()
  return [
    path.join(home, ".openagents", "psionic-code", "sessions"),
    path.join(home, ".openagents", "exports"),
    path.join(home, ".psionic", "sessions"),
    path.join(home, ".openagents", "coder", "sessions")
  ]
}

const stripAtifSessionExt = (fileName: string): string =>
  fileName.replace(/\.(?:atif-e\.jsonl|atif\.jsonl|atif\.json|jsonl)$/i, "")

const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined

export const coerceSessionFileToAtifString = (
  rawContent: string,
  fallbackSessionId: string
): string | null => {
  const direct = parseAndValidateAtif(rawContent, { skipSecretScan: true })
  if (direct.ok) {
    return direct.parsed.canonicalAtifJsonl
  }

  const lines = rawContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  if (lines.length === 0) return null

  const steps: Array<AtifStep> = []
  let sessionId = fallbackSessionId
  let modelName = "psionic-code"
  let createdAt = new Date().toISOString()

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
  const normCreated = normalizeUtcRfc3339(createdAt) ?? new Date().toISOString()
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

const collectSessionFiles = async (dir: string, maxFiles: number): Promise<Array<string>> => {
  const found: Array<string> = []
  const stack = [dir]
  while (stack.length > 0 && found.length < maxFiles) {
    const cur = stack.pop()!
    let entries: Array<Dirent>
    try {
      entries = await fsp.readdir(cur, { withFileTypes: true })
    } catch (err) {
      if (err) continue
      continue
    }
    for (const ent of entries) {
      const full = path.join(cur, ent.name)
      if (ent.isDirectory()) {
        stack.push(full)
      } else if (
        ent.isFile() &&
        (ent.name.endsWith(".atif-e.jsonl") ||
          ent.name.endsWith(".atif.jsonl") ||
          ent.name.endsWith(".atif.json") ||
          ent.name.endsWith(".jsonl"))
      ) {
        found.push(full)
        if (found.length >= maxFiles) break
      }
    }
  }
  return found
}

export const scanLocalSessions = async (
  options?: ScanSessionsOptions
): Promise<ReadonlyArray<ScannedSessionCandidate>> => {
  const dirs = options?.sessionDirs ?? defaultPsionicSessionDirs()
  const limit = Math.max(1, Math.min(200, options?.limit ?? 50))
  const receipts = await readTraceLedgerReceipts(options?.traceSellerDir)
  const soldDigests = new Set<string>()
  const soldTrajectories = new Set<string>()
  for (const r of receipts) {
    for (const d of r.stepsDigests) soldDigests.add(d)
    for (const t of r.trajectoryIds) soldTrajectories.add(t)
  }

  const allFiles: Array<{ readonly filePath: string; readonly mtimeMs: number; readonly size: number }> = []
  for (const dir of dirs) {
    for (const f of await collectSessionFiles(dir, limit * 3)) {
      try {
        const st = await fsp.stat(f)
        if (st.size > 0 && st.size <= 16 * 1024 * 1024) {
          allFiles.push({ filePath: f, mtimeMs: st.mtimeMs, size: st.size })
        }
      } catch (err) {
        if (err) continue
      }
    }
  }
  allFiles.sort((a, b) => b.mtimeMs - a.mtimeMs)

  const candidates: Array<ScannedSessionCandidate> = []
  const seenDigests = new Set<string>()
  for (const item of allFiles) {
    if (candidates.length >= limit) break
    let rawContent: string
    try {
      rawContent = await fsp.readFile(item.filePath, "utf8")
    } catch (err) {
      if (err) continue
      continue
    }
    const baseSessionId = stripAtifSessionExt(path.basename(item.filePath))
    const canonical = coerceSessionFileToAtifString(rawContent, baseSessionId)
    if (!canonical) continue

    try {
      const extracted = extractAtifValuationFeatures(canonical)
      if (seenDigests.has(extracted.stepsDigest)) continue
      seenDigests.add(extracted.stepsDigest)
      const eligible =
        extracted.features.stepCount >= 4 && extracted.features.toolCallCount >= 2
      const alreadySold =
        soldDigests.has(extracted.stepsDigest) || soldTrajectories.has(extracted.trajectoryId)
      candidates.push({
        sessionId: baseSessionId,
        trajectoryId: extracted.trajectoryId,
        filePath: item.filePath,
        updatedAtMs: Math.round(item.mtimeMs),
        byteLength: item.size,
        stepCount: extracted.features.stepCount,
        toolCallCount: extracted.features.toolCallCount,
        rawStepsDigest: extracted.stepsDigest,
        eligible,
        ...(eligible
          ? {}
          : { ineligibleReason: "Requires at least 4 steps and 2 tool calls." }),
        alreadySold
      })
    } catch (err) {
      if (err) continue
    }
  }
  return candidates
}
