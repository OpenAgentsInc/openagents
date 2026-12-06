import fs from "node:fs"
import {
  type EngineBackgroundJobKind,
  type EngineBackgroundJobStatus,
  type EngineSubagentActivityItem,
  type EngineSubagentStatus
} from "./engineTypes.ts"

export interface TrackedToolCall {
  readonly id: string
  readonly name: string
  readonly ticket: number
  readonly startedAtMs: number
  command: string
  filePath: string
  fireLoopArgs?: string | undefined
  subagentInput?: {
    readonly agent: string
    readonly description: string
    readonly prompt: string
    readonly sessionId: string
  } | undefined
  subagentChildId?: string | undefined
}

export interface TrackedSubagentState {
  id: string
  parentSessionId: string
  agent: string
  title: string
  description: string
  prompt: string
  directory: string
  status: EngineSubagentStatus
  startedAtMs: number
  endedAtMs: number | null
  toolCount: number
  currentAction: string
  waitingPermission: boolean
  reply: string
  errorText: string
  activity: Array<EngineSubagentActivityItem>
  nextActSeq: number
}

export interface TrackedBackgroundJobState {
  id: string
  sessionId: string
  conversationId: string
  kind: EngineBackgroundJobKind
  status: EngineBackgroundJobStatus
  title: string
  command: string
  shellId: string
  cwd: string
  outputPath: string
  pid: number | null
  exitCode: number | null
  signal: string
  path: string
  model: string
  startedAtMs: number
  endedAtMs: number | null
  outputPreview: string
  output: string
  outputBytes: number
  outputTruncated: boolean
}

export interface TrackedShellMeta {
  id: string
  status: string
  command: string
  cwd: string
  file: string
  pid: number | null
  exitCode: number | null
  signal: string
  startedAtMs: number
  endedAtMs: number | null
}

export const MAX_TOOL_OUTPUT_CHARS = 32_768
export const MAX_JOB_OUTPUT_BYTES = 65_536
const SUBAGENT_PROMPT_PREFIX = "You are a subagent spawned by another session.\n"
const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g

export const mapJobStatusToSubagentStatus = (raw: unknown): EngineSubagentStatus => {
  if (raw === "running") return "running"
  if (raw === "completed") return "completed"
  if (raw === "cancelled") return "stopped"
  if (raw === "error" || raw === "failed") return "failed"
  return "running"
}

export const mapBackgroundJobKind = (raw: unknown): EngineBackgroundJobKind | null => {
  if (raw === "shell" || raw === "image" || raw === "video" || raw === "codemode") return raw
  return null
}

export const mapShellStatusToBackgroundJobStatus = (
  raw: unknown,
  exitCode: number | null
): EngineBackgroundJobStatus => {
  if (raw === "running") return "running"
  if (raw === "killed") return "stopped"
  if (raw === "timeout") return "failed"
  if (raw === "exited") return exitCode !== null && exitCode !== 0 ? "failed" : "completed"
  return "running"
}

export const stripAnsiEscapes = (raw: string): string => raw.replace(ANSI_ESCAPE_RE, "")

export const extractJobTailPreviewLine = (raw: string): string => {
  const clean = stripAnsiEscapes(raw).replace(/\r\n?/g, "\n")
  const lines = clean.split("\n")
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!.trim()
    if (line.length > 0) {
      return line.length > 160 ? `${line.slice(0, 157)}…` : line
    }
  }
  return ""
}

export const extractBackgroundOutputPathFromText = (raw: string): string => {
  const streamMatch = /Output is streaming to:[ \t]*([^\r\n;\]]+)/i.exec(raw)
  if (streamMatch?.[1]) {
    return streamMatch[1].trim()
  }
  const spillMatch = /full output(?: \([^)]*\))? saved to[ \t]+([^\r\n;\]]+)/i.exec(raw)
  return spillMatch?.[1]?.trim() ?? ""
}

export const readBoundedTailFromFile = (
  filePath: string,
  maxBytes = MAX_JOB_OUTPUT_BYTES
): { readonly output: string; readonly bytes: number; readonly truncated: boolean } | null => {
  const cleanPath = filePath.trim()
  if (cleanPath.length === 0) return null
  try {
    const stat = fs.statSync(cleanPath)
    if (!stat.isFile()) return null
    const total = stat.size
    if (total <= 0) return { output: "", bytes: 0, truncated: false }
    const start = Math.max(0, total - maxBytes)
    const length = total - start
    const fd = fs.openSync(cleanPath, "r")
    try {
      const buf = Buffer.alloc(length)
      const readBytes = fs.readSync(fd, buf, 0, length, start)
      const text = stripAnsiEscapes(buf.subarray(0, readBytes).toString("utf8"))
      return { output: text, bytes: total, truncated: start > 0 }
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return null
  }
}

export const stripSubagentPromptPrefix = (raw: string): string =>
  raw.startsWith(SUBAGENT_PROMPT_PREFIX) ? raw.slice(SUBAGENT_PROMPT_PREFIX.length).trim() : raw.trim()

export const extractEpochMs = (val: unknown): number | null => {
  if (typeof val === "number" && Number.isFinite(val) && val > 0) return val
  if (typeof val === "string" && val.trim().length > 0) {
    const parsed = Date.parse(val)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  if (typeof val === "object" && val !== null) {
    const rec = val as Record<string, unknown>
    if (typeof rec["epochMillis"] === "number" && Number.isFinite(rec["epochMillis"])) {
      return rec["epochMillis"]
    }
    if (typeof (val as { toDate?: unknown }).toDate === "function") {
      try {
        const d = (val as { toDate: () => Date }).toDate()
        const t = d.getTime()
        if (Number.isFinite(t) && t > 0) return t
      } catch {
        // ignore
      }
    }
  }
  return null
}

export const extractSessionIdFromText = (text: string): string => {
  const m = text.match(/sessionID:\s*(ses_[a-zA-Z0-9_-]+)/)
  return m?.[1] ?? ""
}

export const extractLocationDirectory = (raw: unknown): string => {
  if (typeof raw !== "object" || raw === null) return ""
  const rec = raw as Record<string, unknown>
  if (typeof rec["directory"] === "string" && rec["directory"].trim().length > 0) {
    return rec["directory"].trim()
  }
  const nested = rec["location"]
  if (typeof nested === "object" && nested !== null) {
    const dir = (nested as Record<string, unknown>)["directory"]
    if (typeof dir === "string" && dir.trim().length > 0) return dir.trim()
  }
  return ""
}

