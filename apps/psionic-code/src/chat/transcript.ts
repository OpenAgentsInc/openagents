/**
 * Layer 2 — Append-only JSONL conversation transcript recorder, session browser,
 * resume loader, fork creator, and Markdown exporter.
 *
 * Persists every session under `~/.openagents/psionic-code/sessions/<stamp>-<id>.jsonl`
 * so prompts, thinking traces, exact tool call arguments/results, and final replies can
 * be resumed (`psi resume [ID]` / `/resume`), forked (`/fork`), searched (`/find`),
 * or exported (`/export`).
 */
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  ChatTurnMetrics,
  ChatUsage,
  type ChatEndpoint,
  type ChatHarnessMetrics,
  type ChatMessage,
  type DecoderHarnessProfile
} from "./provider.ts"

export interface ExportedMarkdownResult {
  readonly filePath: string
  readonly bytes: number
}

export interface SessionTranscriptWriter {
  readonly sessionId: string
  readonly filePath: string
  readonly recordUserPrompt: (turn: number, prompt: string) => void
  readonly recordToolCall: (entry: {
    readonly turn: number
    readonly round: number
    readonly id: string
    readonly name: string
    readonly arguments: string
    readonly summary: string
    readonly deduped: boolean
    readonly ok: boolean
    readonly preview: string
    readonly durationMs: number
  }) => void
  readonly recordAssistantTurn: (entry: {
    readonly turn: number
    readonly text: string
    readonly reasoning: string
    readonly rounds: number
    readonly forcedSynthesis: boolean
    readonly usage?: ChatUsage | undefined
    readonly metrics?: ChatTurnMetrics | undefined
    readonly harness?: ChatHarnessMetrics | undefined
  }) => void
  readonly recordCompaction?: (entry: {
    readonly beforeMessages: number
    readonly afterMessages: number
    readonly beforeTokens: number
    readonly afterTokens: number
    readonly summary: string
  }) => void
  readonly recordError: (turn: number, message: string) => void
}

export interface SavedSessionSummary {
  readonly sessionId: string
  readonly filePath: string
  readonly cwd: string
  readonly provider: string
  readonly model: string
  readonly startedAt: string
  readonly updatedAt: string
  readonly turns: number
  readonly firstPrompt: string
  readonly totalTokens: number
}

export interface RestoredToolCall {
  readonly id: string
  readonly name: string
  readonly summary: string
  readonly ok: boolean
  readonly preview: string
  readonly durationMs: number
}

export interface RestoredSessionTurn {
  readonly turn: number
  readonly prompt: string
  readonly reasoning: string
  readonly tools: ReadonlyArray<RestoredToolCall>
  readonly reply: string
  readonly metrics?: ChatTurnMetrics | undefined
}

export interface LoadedSession {
  readonly summary: SavedSessionSummary
  readonly history: ReadonlyArray<ChatMessage>
  readonly restoredTurns: ReadonlyArray<RestoredSessionTurn>
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
}

function formatFileStamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
}

export function resolveSessionsDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "psionic-code", "sessions")
}

type TranscriptRecord =
  | {
      readonly type: "session_start"
      readonly ts: string
      readonly sessionId: string
      readonly cwd: string
      readonly provider: string
      readonly model: string
      readonly baseUrl: string
      readonly decoderHarness?: DecoderHarnessProfile | undefined
    }
  | {
      readonly type: "user_prompt"
      readonly ts: string
      readonly turn: number
      readonly prompt: string
    }
  | {
      readonly type: "tool_call"
      readonly ts: string
      readonly turn: number
      readonly round: number
      readonly id: string
      readonly name: string
      readonly arguments: string
      readonly summary: string
      readonly deduped: boolean
      readonly ok: boolean
      readonly preview: string
      readonly durationMs: number
    }
  | {
      readonly type: "assistant_turn"
      readonly ts: string
      readonly turn: number
      readonly text: string
      readonly reasoning: string
      readonly rounds: number
      readonly forcedSynthesis: boolean
      readonly usage?: ChatUsage | undefined
      readonly metrics?: ChatTurnMetrics | undefined
      readonly harness?: ChatHarnessMetrics | undefined
    }
  | {
      readonly type: "compaction"
      readonly ts: string
      readonly beforeMessages: number
      readonly afterMessages: number
      readonly beforeTokens: number
      readonly afterTokens: number
      readonly summary: string
    }
  | {
      readonly type: "turn_error"
      readonly ts: string
      readonly turn: number
      readonly message: string
    }

function makeTranscriptWriter(
  dir: string,
  filePath: string,
  sessionId: string
): SessionTranscriptWriter {
  const appendRecord = (record: TranscriptRecord): void => {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, { mode: 0o600 })
    } catch {
      // Never crash chat on transcript I/O failure
    }
  }

  return {
    sessionId,
    filePath,
    recordUserPrompt(turn, prompt) {
      appendRecord({ type: "user_prompt", ts: new Date().toISOString(), turn, prompt })
    },
    recordToolCall(entry) {
      appendRecord({ type: "tool_call", ts: new Date().toISOString(), ...entry })
    },
    recordAssistantTurn(entry) {
      const harness = entry.harness ?? entry.metrics?.harness
      const turnRecord: TranscriptRecord =
        harness !== undefined
          ? { type: "assistant_turn", ts: new Date().toISOString(), ...entry, harness }
          : { type: "assistant_turn", ts: new Date().toISOString(), ...entry }
      appendRecord(turnRecord)
    },
    recordCompaction(entry) {
      appendRecord({ type: "compaction", ts: new Date().toISOString(), ...entry })
    },
    recordError(turn, message) {
      appendRecord({ type: "turn_error", ts: new Date().toISOString(), turn, message })
    }
  }
}

export function createSessionTranscript(options: {
  readonly cwd: string
  readonly endpoint: ChatEndpoint
  readonly decoderHarness?: DecoderHarnessProfile | undefined
  readonly homeDir?: string | undefined
  readonly enabled?: boolean | undefined
}): SessionTranscriptWriter | undefined {
  if (options.enabled === false) return undefined

  const now = new Date()
  const shortId = randomBytes(4).toString("hex")
  const sessionId = `${formatFileStamp(now)}-${shortId}`
  const dir = resolveSessionsDir(options.homeDir)
  const filePath = path.join(dir, `${sessionId}.jsonl`)

  const startRecord: TranscriptRecord =
    options.decoderHarness !== undefined
      ? {
          type: "session_start",
          ts: now.toISOString(),
          sessionId,
          cwd: options.cwd,
          provider: options.endpoint.provider,
          model: options.endpoint.model,
          baseUrl: options.endpoint.baseUrl,
          decoderHarness: options.decoderHarness
        }
      : {
          type: "session_start",
          ts: now.toISOString(),
          sessionId,
          cwd: options.cwd,
          provider: options.endpoint.provider,
          model: options.endpoint.model,
          baseUrl: options.endpoint.baseUrl
        }
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.appendFileSync(filePath, `${JSON.stringify(startRecord)}\n`, { mode: 0o600 })
  } catch {
    // Ignore write failure; writer methods remain resilient
  }

  return makeTranscriptWriter(dir, filePath, sessionId)
}

export function openExistingSessionTranscript(
  filePath: string,
  sessionId: string
): SessionTranscriptWriter {
  return makeTranscriptWriter(path.dirname(filePath), filePath, sessionId)
}

const ParsedTranscriptLineSchema = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      type: Schema.Literal("session_start"),
      ts: Schema.optionalKey(Schema.String),
      sessionId: Schema.optionalKey(Schema.String),
      cwd: Schema.optionalKey(Schema.String),
      provider: Schema.optionalKey(Schema.String),
      model: Schema.optionalKey(Schema.String),
      baseUrl: Schema.optionalKey(Schema.String)
    }),
    Schema.Struct({
      type: Schema.Literal("user_prompt"),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      prompt: Schema.String
    }),
    Schema.Struct({
      type: Schema.Literal("tool_call"),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      round: Schema.Number,
      id: Schema.String,
      name: Schema.String,
      arguments: Schema.String,
      summary: Schema.String,
      deduped: Schema.Boolean,
      ok: Schema.Boolean,
      preview: Schema.String,
      durationMs: Schema.Number
    }),
    Schema.Struct({
      type: Schema.Literal("assistant_turn"),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      text: Schema.String,
      reasoning: Schema.String,
      rounds: Schema.Number,
      forcedSynthesis: Schema.Boolean,
      usage: Schema.optionalKey(ChatUsage),
      metrics: Schema.optionalKey(ChatTurnMetrics)
    }),
    Schema.Struct({
      type: Schema.Literal("compaction"),
      ts: Schema.optionalKey(Schema.String),
      beforeMessages: Schema.Number,
      afterMessages: Schema.Number,
      beforeTokens: Schema.Number,
      afterTokens: Schema.Number,
      summary: Schema.String
    }),
    Schema.Struct({
      type: Schema.Literal("turn_error"),
      ts: Schema.optionalKey(Schema.String),
      turn: Schema.Number,
      message: Schema.String
    })
  ])
)
type ParsedTranscriptLine = typeof ParsedTranscriptLineSchema.Type

function parseJsonlRecords(filePath: string): ReadonlyArray<ParsedTranscriptLine> {
  try {
    const content = fs.readFileSync(filePath, "utf8")
    const records: Array<ParsedTranscriptLine> = []
    for (const rawLine of content.split("\n")) {
      const line = rawLine.trim()
      if (line.length === 0) continue
      const decoded = Schema.decodeOption(ParsedTranscriptLineSchema)(line)
      if (Option.isSome(decoded)) {
        records.push(decoded.value)
      }
    }
    return records
  } catch {
    return []
  }
}

export function parseSessionFile(filePath: string): LoadedSession | undefined {
  const records = parseJsonlRecords(filePath)
  if (records.length === 0) return undefined

  const fallbackId = path.basename(filePath, ".jsonl")
  let sessionId = fallbackId
  let cwd = ""
  let provider = "unknown"
  let model = "unknown"
  let startedAt = ""
  let updatedAt = ""
  let firstPrompt = ""
  let totalInputTokens = 0
  let totalOutputTokens = 0

  const history: Array<ChatMessage> = []
  const turnMap = new Map<
    number,
    {
      prompt: string
      reasoning: string
      tools: Array<RestoredToolCall>
      reply: string
      metrics?: ChatTurnMetrics | undefined
    }
  >()

  for (const rec of records) {
    if (rec.ts) updatedAt = rec.ts
    if (rec.type === "session_start") {
      sessionId = rec.sessionId || fallbackId
      cwd = rec.cwd || ""
      provider = rec.provider || provider
      model = rec.model || model
      startedAt = rec.ts || startedAt
      continue
    }
    if (rec.type === "user_prompt") {
      if (firstPrompt.length === 0) {
        firstPrompt = rec.prompt.replace(/\s+/g, " ").trim().slice(0, 80)
      }
      history.push({ role: "user", content: rec.prompt })
      turnMap.set(rec.turn, {
        prompt: rec.prompt,
        reasoning: "",
        tools: [],
        reply: ""
      })
      continue
    }
    if (rec.type === "tool_call") {
      const bucket = turnMap.get(rec.turn)
      if (bucket) {
        bucket.tools.push({
          id: rec.id,
          name: rec.name,
          summary: rec.summary,
          ok: rec.ok,
          preview: rec.preview,
          durationMs: rec.durationMs
        })
      }
      continue
    }
    if (rec.type === "assistant_turn") {
      history.push({ role: "assistant", content: rec.text })
      if (rec.usage) {
        totalInputTokens += rec.usage.inputTokens
        totalOutputTokens += rec.usage.outputTokens
      }
      const bucket = turnMap.get(rec.turn)
      if (bucket) {
        bucket.reasoning = rec.reasoning
        bucket.reply = rec.text
        bucket.metrics = rec.metrics
      }
      continue
    }
    if (rec.type === "compaction") {
      history.length = 0
      history.push(
        { role: "user", content: `<compacted_context>\n${rec.summary}\n</compacted_context>` },
        {
          role: "assistant",
          content: "Context compacted. Continuing with the preserved state above."
        }
      )
    }
  }

  const restoredTurns: Array<RestoredSessionTurn> = [...turnMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([turn, data]) => ({
      turn,
      prompt: data.prompt,
      reasoning: data.reasoning,
      tools: data.tools,
      reply: data.reply,
      metrics: data.metrics
    }))

  return {
    summary: {
      sessionId,
      filePath,
      cwd,
      provider,
      model,
      startedAt: startedAt || updatedAt,
      updatedAt: updatedAt || startedAt,
      turns: restoredTurns.length,
      firstPrompt,
      totalTokens: totalInputTokens + totalOutputTokens
    },
    history,
    restoredTurns,
    totalInputTokens,
    totalOutputTokens
  }
}

export function listSavedSessions(
  options: {
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
    readonly limit?: number | undefined
    readonly includeEmpty?: boolean | undefined
  } = {}
): ReadonlyArray<SavedSessionSummary> {
  const dir = resolveSessionsDir(options.homeDir)
  if (!fs.existsSync(dir)) return []

  let files: Array<string>
  try {
    files = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".jsonl"))
      .sort()
      .reverse()
  } catch {
    return []
  }

  const results: Array<SavedSessionSummary> = []
  const maxItems = options.limit ?? 20

  for (const name of files) {
    if (results.length >= maxItems * 3) break
    const loaded = parseSessionFile(path.join(dir, name))
    if (!loaded) continue
    if (!options.includeEmpty && loaded.summary.turns === 0) continue
    if (options.cwd && loaded.summary.cwd !== options.cwd) continue
    results.push(loaded.summary)
    if (results.length >= maxItems) break
  }

  return results
}

export function loadSavedSession(
  selector: string | undefined,
  options: {
    readonly cwd?: string | undefined
    readonly homeDir?: string | undefined
  } = {}
): LoadedSession | undefined {
  const trimmed = selector?.trim() ?? ""
  const cwdSessions = listSavedSessions({
    cwd: options.cwd,
    homeDir: options.homeDir,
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
    ...listSavedSessions({ homeDir: options.homeDir, limit: 80 })
  ]
  const seen = new Set<string>()
  const lower = trimmed.toLowerCase()
  for (const item of allSessions) {
    if (seen.has(item.sessionId)) continue
    seen.add(item.sessionId)
    const idLower = item.sessionId.toLowerCase()
    if (idLower === lower || idLower.endsWith(lower) || idLower.includes(lower)) {
      return parseSessionFile(item.filePath)
    }
  }
  return undefined
}

export function exportConversationMarkdown(options: {
  readonly sessionId: string
  readonly cwd: string
  readonly model: string
  readonly provider: string
  readonly history: ReadonlyArray<ChatMessage>
  readonly outputPath?: string | undefined
}): ExportedMarkdownResult {
  const lines: Array<string> = [
    `# Psionic Code Session — ${options.sessionId}`,
    "",
    `- **Workspace:** \`${options.cwd}\``,
    `- **Model:** \`${options.model}\` (${options.provider})`,
    `- **Exported:** ${new Date().toISOString()}`,
    "",
    "---",
    ""
  ]

  let turn = 0
  for (const msg of options.history) {
    if (msg.role === "user") {
      turn += 1
      lines.push(`## Turn ${turn} — User`, "", msg.content, "")
    } else if (msg.role === "assistant") {
      lines.push(`### Assistant`, "")
      if (msg.content.trim().length > 0) {
        lines.push(msg.content, "")
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        lines.push("**Tool calls:**", "")
        for (const call of msg.toolCalls) {
          lines.push(`- \`${call.name}(${call.arguments.slice(0, 160)})\``)
        }
        lines.push("")
      }
    }
  }

  const rawTarget = options.outputPath?.trim()
  let filePath: string
  if (rawTarget && rawTarget.length > 0) {
    filePath = path.isAbsolute(rawTarget) ? rawTarget : path.resolve(options.cwd, rawTarget)
  } else {
    filePath = path.join(options.cwd, `psionic-session-${options.sessionId}.md`)
  }

  const content = `${lines.join("\n")}\n`
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, "utf8")
  return { filePath, bytes: Buffer.byteLength(content, "utf8") }
}
