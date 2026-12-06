// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q1 <45s deterministic replay fixture & experiment ledger)
/**
 * Agent Q Sub-Minute Bit-Exact Replay Loop & Append-Only Experiment Ledger
 * (`packages/agent/src/q/replay/replayFixture.ts`, `symbolic-reasoning-lessons.md` Contract 7).
 *
 * Provides:
 * 1. `createQReplayFixtureServer`: Ephemeral `127.0.0.1:0` OpenAI-compatible SSE server that
 *    replays recorded `ATIF-v1.8` / JSONL multi-step trajectories deterministically (`0` GPU/cloud
 *    variance, `0` Docker spin-up tax).
 * 2. `computeReplayTraceDigest` & `verifyBitExactReplay`: Normalizes volatile wall-clock fields and
 *    verifies bit-identical SHA-256 session event digests across repeated runs inside a strict `< 45 s`
 *    ceiling.
 * 3. `appendExperimentLedgerEntry`: Persists orthogonal `{ passAt1, turns, tAgentSec, tSetupSec, costUsd }`
 *    experiment outcomes (including falsified dead ends) to `experiment_ledger.jsonl`.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"

export interface QReplayToolCallStep {
  readonly id?: string | undefined
  readonly name: string
  readonly arguments: Readonly<Record<string, unknown>>
}

export interface QReplayStepFixture {
  readonly reasoningContent?: string | undefined
  readonly content?: string | undefined
  readonly toolCalls?: ReadonlyArray<QReplayToolCallStep> | undefined
  readonly finishReason?: "stop" | "tool_calls" | "length" | undefined
  readonly promptTokens?: number | undefined
  readonly completionTokens?: number | undefined
}

export interface QReplayTrajectoryFixture {
  readonly schema: "ATIF-v1.8" | "openagents.q.replay.v1"
  readonly trajectoryId: string
  readonly prompt: string
  readonly steps: ReadonlyArray<QReplayStepFixture>
}

export interface QReplayServerHandle {
  readonly baseUrl: string
  readonly getRequestCount: () => number
  readonly resetCursor: () => void
  readonly close: () => Promise<void>
}

export const createQReplayFixtureServer = async (
  fixture: QReplayTrajectoryFixture
): Promise<QReplayServerHandle> => {
  let cursor = 0
  let requestCount = 0

  const server = http.createServer((req, res) => {
    const urlPath = (req.url ?? "").split("?")[0] ?? ""
    if (urlPath === "/health" || urlPath === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ status: "ok", object: "list", data: [{ id: "qwen4-35b-a3b" }] }))
      return
    }
    if (urlPath === "/v1/prefix-prewarm" || urlPath === "/v1/workspace-context") {
      req.resume()
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ ok: true, cached_tokens: 128 }))
      })
      return
    }

    const chunks: Array<Buffer> = []
    req.on("data", (c: Buffer) => chunks.push(c))
    req.on("end", () => {
      let parsed: Record<string, unknown> | null = null
      try {
        const raw = Buffer.concat(chunks).toString("utf8")
        if (raw.trim()) parsed = JSON.parse(raw) as Record<string, unknown>
      } catch {
        parsed = null
      }

      requestCount += 1
      const stepIdx = Math.min(cursor, Math.max(0, fixture.steps.length - 1))
      const step: QReplayStepFixture = fixture.steps[stepIdx] ?? {
        content: "replay_complete",
        finishReason: "stop"
      }
      cursor += 1

      const completionId = `chatcmpl-replay-${fixture.trajectoryId}-${stepIdx + 1}`
      const created = 1_796_515_200 + stepIdx
      const hasTools = Array.isArray(step.toolCalls) && step.toolCalls.length > 0
      const finishReason = step.finishReason ?? (hasTools ? "tool_calls" : "stop")
      const promptTokens = step.promptTokens ?? 256
      const completionTokens = step.completionTokens ?? 32
      const usage = {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens
      }

      const stream = parsed?.["stream"] !== false
      if (!stream) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            id: completionId,
            object: "chat.completion",
            created,
            model: "qwen4-35b-a3b",
            choices: [
              {
                index: 0,
                message: {
                  role: "assistant",
                  content: step.content ?? null,
                  ...(step.reasoningContent ? { reasoning_content: step.reasoningContent } : {}),
                  ...(hasTools
                    ? {
                        tool_calls: step.toolCalls!.map((tc, idx) => ({
                          id: tc.id ?? `call_replay_${stepIdx + 1}_${idx + 1}`,
                          type: "function",
                          function: {
                            name: tc.name,
                            arguments: JSON.stringify(tc.arguments)
                          }
                        }))
                      }
                    : {})
                },
                finish_reason: finishReason
              }
            ],
            usage
          })
        )
        return
      }

      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive"
      })

      const writeChunk = (delta: Record<string, unknown>, finish: string | null = null, withUsage = false) => {
        const frame: Record<string, unknown> = {
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: "qwen4-35b-a3b",
          choices: [{ index: 0, delta, finish_reason: finish }],
          ...(withUsage ? { usage } : {})
        }
        res.write(`data: ${JSON.stringify(frame)}\n\n`)
      }

      writeChunk({ role: "assistant" })
      if (step.reasoningContent) {
        writeChunk({ reasoning_content: step.reasoningContent })
      }
      if (step.content) {
        writeChunk({ content: step.content })
      }
      if (hasTools) {
        writeChunk({
          tool_calls: step.toolCalls!.map((tc, idx) => ({
            index: idx,
            id: tc.id ?? `call_replay_${stepIdx + 1}_${idx + 1}`,
            type: "function",
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments)
            }
          }))
        })
      }
      writeChunk({}, finishReason, true)
      res.write("data: [DONE]\n\n")
      res.end()
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })

  const addr = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    getRequestCount: () => requestCount,
    resetCursor: () => {
      cursor = 0
      requestCount = 0
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
      })
  }
}

const VOLATILE_TRACE_KEYS = new Set([
  "timestamp",
  "timestampMs",
  "startedAtMs",
  "endedAtMs",
  "durationMs",
  "ttftMs",
  "tokPerSec",
  "sessionId",
  "conversationId",
  "cwd",
  "path"
])

const canonicalizeForDigest = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(canonicalizeForDigest)
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      if (VOLATILE_TRACE_KEYS.has(key)) continue
      out[key] = canonicalizeForDigest((value as Record<string, unknown>)[key])
    }
    return out
  }
  return value
}

export const computeReplayTraceDigest = (events: ReadonlyArray<unknown>): string => {
  const canonical = JSON.stringify(canonicalizeForDigest(events))
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex")
}

export interface QBitExactReplayReport {
  readonly trajectoryId: string
  readonly bitIdentical: boolean
  readonly digestRun1: string
  readonly digestRun2: string
  readonly wallMs: number
  readonly withinSubMinuteGate: boolean
}

export const verifyBitExactReplay = async (
  fixture: QReplayTrajectoryFixture,
  executeAgainstServer: (baseUrl: string) => Promise<ReadonlyArray<unknown>>,
  maxAllowedMs = 45_000
): Promise<QBitExactReplayReport> => {
  const t0 = performance.now()
  const server = await createQReplayFixtureServer(fixture)
  try {
    const events1 = await executeAgainstServer(server.baseUrl)
    server.resetCursor()
    const events2 = await executeAgainstServer(server.baseUrl)
    const digestRun1 = computeReplayTraceDigest(events1)
    const digestRun2 = computeReplayTraceDigest(events2)
    const wallMs = Math.round((performance.now() - t0) * 10) / 10
    return {
      trajectoryId: fixture.trajectoryId,
      bitIdentical: digestRun1 === digestRun2,
      digestRun1,
      digestRun2,
      wallMs,
      withinSubMinuteGate: wallMs < maxAllowedMs
    }
  } finally {
    await server.close()
  }
}

export interface QExperimentLedgerEntry {
  readonly timestamp: string
  readonly phase: "Q0" | "Q1" | "Q2" | "Q3" | "Q4" | "Q5"
  readonly hypothesis: string
  readonly changedSurface: string
  readonly passAt1: number
  readonly turns: number
  readonly tAgentSec: number
  readonly tSetupSec: number
  readonly predictionCalibrationPct?: number | undefined
  readonly costUsd: number
  readonly innerLoopDelta: string
  readonly holdoutVerdict: "promoted" | "quarantined" | "baseline"
  readonly committedOrRolledBack: "committed" | "rolled_back"
}

export const appendExperimentLedgerEntry = (
  ledgerFilePath: string,
  entry: QExperimentLedgerEntry
): void => {
  fs.mkdirSync(path.dirname(path.resolve(ledgerFilePath)), { recursive: true })
  fs.appendFileSync(ledgerFilePath, `${JSON.stringify(entry)}\n`, "utf8")
}
