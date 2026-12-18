import type { Dirent } from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { parseAndValidateAtif } from "@openagentsinc/shared/atif-traces.ts"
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
    path.join(home, ".psionic", "sessions"),
    path.join(home, ".openagents", "coder", "sessions")
  ]
}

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

  const steps: Array<Record<string, unknown>> = []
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
    const source = role === "assistant" ? "agent" : role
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
    const toolCalls = rawToolCalls
      .map((tc, idx) => {
        const obj = asRecord(tc)
        if (!obj) return null
        const fn =
          (typeof obj["function_name"] === "string" ? obj["function_name"] : undefined) ??
          (typeof obj["name"] === "string" ? obj["name"] : undefined)
        if (!fn) return null
        const callId =
          (typeof obj["tool_call_id"] === "string" ? obj["tool_call_id"] : undefined) ??
          (typeof obj["id"] === "string" ? obj["id"] : `call_${steps.length + 1}_${idx + 1}`)
        const args = asRecord(obj["arguments"]) ?? asRecord(obj["input"]) ?? {}
        return {
          tool_call_id: callId,
          function_name: fn,
          arguments: args
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)

    const rawResults = Array.isArray(rec["toolResults"])
      ? rec["toolResults"]
      : Array.isArray(asRecord(rec["observation"])?.["results"])
        ? (asRecord(rec["observation"])!["results"] as Array<unknown>)
        : []
    const obsResults = rawResults
      .map((r) => {
        const obj = asRecord(r)
        if (!obj) return null
        const sourceCallId =
          (typeof obj["source_call_id"] === "string" ? obj["source_call_id"] : undefined) ??
          (typeof obj["toolCallId"] === "string" ? obj["toolCallId"] : "call_unknown")
        const content =
          typeof obj["content"] === "string"
            ? obj["content"]
            : JSON.stringify(obj["output"] ?? obj["content"] ?? "")
        return {
          source_call_id: sourceCallId,
          content,
          ...(obj["isError"] === true || obj["is_error"] === true ? { is_error: true } : {})
        }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)

    const reqId = rec["requestId"] ?? asRecord(rec["extra"])?.["requestId"]
    steps.push({
      step_id: steps.length + 1,
      source,
      message,
      ...(source === "agent" ? { model_name: modelName } : {}),
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      ...(obsResults.length > 0 ? { observation: { results: obsResults } } : {}),
      ...(typeof reqId === "string" && reqId.length > 0 ? { extra: { requestId: reqId } } : {})
    })
  }

  if (steps.length === 0) return null
  const trajectoryId = `traj_${sha256Hex(`${sessionId}:${steps.length}`).slice(0, 20)}`
  const doc = JSON.stringify({
    schema_version: "ATIF-v1.8",
    session_id: sessionId,
    trajectory_id: trajectoryId,
    created_at: createdAt,
    state: "ended",
    agent: {
      name: "psionic-code",
      version: "0.4.0",
      model_name: modelName,
      extra: {}
    },
    steps,
    final_metrics: {
      total_steps: steps.length,
      extra: {}
    },
    extra: {
      source_harness: "openagents"
    }
  })
  const validated = parseAndValidateAtif(doc, { skipSecretScan: true })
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
        (ent.name.endsWith(".atif.jsonl") ||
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
  for (const item of allFiles.slice(0, limit)) {
    let rawContent: string
    try {
      rawContent = await fsp.readFile(item.filePath, "utf8")
    } catch (err) {
      if (err) continue
      continue
    }
    const baseSessionId = path
      .basename(item.filePath)
      .replace(/\.(?:atif\.jsonl|atif\.json|jsonl)$/i, "")
    const canonical = coerceSessionFileToAtifString(rawContent, baseSessionId)
    if (!canonical) continue

    try {
      const extracted = extractAtifValuationFeatures(canonical)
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
