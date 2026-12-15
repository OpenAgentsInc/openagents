/**
 * Layer 2 — Append-only JSONL conversation transcript recorder.
 *
 * Persists every session under `~/.openagents/psionic-code/sessions/<stamp>-<id>.jsonl`
 * so prompts, thinking traces, exact tool call arguments/results, and final replies can
 * always be inspected after the fact.
 */
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type {
  ChatEndpoint,
  ChatHarnessMetrics,
  ChatTurnMetrics,
  ChatUsage,
  DecoderHarnessProfile
} from "./provider.ts"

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
  readonly recordError: (turn: number, message: string) => void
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
      readonly type: "turn_error"
      readonly ts: string
      readonly turn: number
      readonly message: string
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

  const appendRecord = (record: TranscriptRecord): void => {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, { mode: 0o600 })
    } catch {
      // Never crash chat on transcript I/O failure
    }
  }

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
  appendRecord(startRecord)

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
    recordError(turn, message) {
      appendRecord({ type: "turn_error", ts: new Date().toISOString(), turn, message })
    }
  }
}
