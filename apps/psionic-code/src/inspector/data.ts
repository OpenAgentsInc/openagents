/**
 * Read-only local chat & RSI data loader producing canonical `@openagentsinc/shared/wire.ts`
 * `ChatMessage[]` objects so the Inspector renders with the exact `@openagentsinc/ui/ai`
 * `renderTranscript` components used in OpenAgents Desktop & Web.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type {
  ActivityItem,
  ChatMessage,
  InferenceStats,
  ToolCallEntry
} from "@openagentsinc/shared/wire.ts"
import { formatEndpointBackend, formatModelDisplayName } from "../tui/layout.ts"

const HOME = os.homedir()
const SESSIONS_DIR = path.join(HOME, ".openagents", "psionic-code", "sessions")
const RSI_DIR = path.join(HOME, ".openagents", "psionic-code", "rsi")
const GOALS_DIR = path.join(HOME, ".openagents", "psionic-code", "goals")
const EXPORTS_DIR = path.join(HOME, ".openagents", "exports")

function getExtraFiles(): ReadonlyArray<string> {
  return (process.env["PSIONIC_INSPECTOR_EXTRA_FILES"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

export interface InspectorChatSummary {
  readonly id: string
  readonly kind: "session" | "live-ndjson"
  readonly title: string
  readonly model: string
  readonly modelLabel: string
  readonly providerLabel: string
  readonly cwd: string
  readonly filePath: string
  readonly updatedAtMs: number
  readonly active: boolean
  readonly turns: number
  readonly toolCalls: number
  readonly totalTokens: number
  readonly lastTokPerSec?: number
}

export interface InspectorChatDetail extends InspectorChatSummary {
  readonly messages: ReadonlyArray<ChatMessage>
  readonly lastStats: InferenceStats | null
  readonly rsiLoop?: Record<string, unknown>
  readonly goal?: Record<string, unknown>
}

export interface InspectorOverview {
  readonly pq4a: Record<string, unknown> | null
  readonly processes: ReadonlyArray<{
    readonly pid: string
    readonly cpu: string
    readonly mem: string
    readonly command: string
  }>
  readonly rsiLoops: ReadonlyArray<Record<string, unknown>>
  readonly exportsCount: number
}

function safeJson(raw: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(raw)
    return typeof v === "object" && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function isViewTool(name: string): boolean {
  const n = name.toLowerCase()
  return n === "read" || n === "read_file" || n === "list" || n === "list_dir" || n === "glob"
}

function buildInferenceStats(metrics: Record<string, unknown> | undefined): InferenceStats | undefined {
  if (!metrics) return undefined
  const outputTokens = typeof metrics["outputTokens"] === "number" ? metrics["outputTokens"] : 0
  const tps = typeof metrics["tokensPerSecond"] === "number" ? metrics["tokensPerSecond"] : 0
  if (outputTokens <= 0 && tps <= 0) return undefined
  const ttftMs = typeof metrics["ttftMs"] === "number" ? metrics["ttftMs"] : 0
  const decodeMs =
    tps > 0 && outputTokens > 0
      ? Math.round((outputTokens / tps) * 1000)
      : typeof metrics["elapsedMs"] === "number"
        ? Math.max(1, metrics["elapsedMs"] - ttftMs)
        : 100
  return { ttftMs, decodeMs, outputTokens }
}

function readJsonDir(dir: string): Array<Record<string, unknown>> {
  const rows: Array<{ data: Record<string, unknown>; mtimeMs: number }> = []
  try {
    if (!fs.existsSync(dir)) return []
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith(".json")) continue
      const full = path.join(dir, name)
      try {
        const stat = fs.statSync(full)
        if (!stat.isFile()) continue
        const data = safeJson(fs.readFileSync(full, "utf8"))
        if (data) rows.push({ data, mtimeMs: stat.mtimeMs })
      } catch {
        // Ignore
      }
    }
  } catch {
    // Ignore
  }
  return rows.sort((a, b) => b.mtimeMs - a.mtimeMs).map((r) => r.data)
}

function parseSessionJsonl(filePath: string, includeMessages: boolean): InspectorChatDetail | null {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return null
    const raw = fs.readFileSync(filePath, "utf8")
    const lines = raw.split("\n").filter((l) => l.trim().length > 0)

    let sessionId = path.basename(filePath, ".jsonl")
    let model = "local/pq4a"
    let provider = "psionic-pq4a"
    let cwd = ""
    let firstPrompt = ""
    let turns = 0
    let toolCallsCount = 0
    let totalTokens = 0
    let lastTokPerSec: number | undefined
    let lastStats: InferenceStats | null = null

    const messages: Array<ChatMessage> = []
    let pendingTools: Array<ToolCallEntry> = []
    let pendingActivity: Array<ActivityItem> = []
    let currentTurn = 0
    let turnStartedMs: number | undefined

    for (const line of lines) {
      const rec = safeJson(line)
      if (!rec) continue
      const type = String(rec["type"] ?? "")
      const tsMs = typeof rec["ts"] === "string" ? Date.parse(rec["ts"]) : undefined

      if (type === "session_start") {
        if (typeof rec["sessionId"] === "string") sessionId = rec["sessionId"]
        if (typeof rec["model"] === "string") model = rec["model"]
        if (typeof rec["provider"] === "string") provider = rec["provider"]
        if (typeof rec["cwd"] === "string") cwd = rec["cwd"]
      } else if (type === "user_prompt") {
        turns += 1
        currentTurn = typeof rec["turn"] === "number" ? rec["turn"] : turns
        turnStartedMs = Number.isFinite(tsMs) ? tsMs : stat.mtimeMs
        const prompt = String(rec["prompt"] ?? "")
        if (!firstPrompt) firstPrompt = prompt.replace(/\s+/g, " ").trim().slice(0, 100)
        pendingTools = []
        pendingActivity = []
        if (includeMessages) {
          messages.push({
            id: `${sessionId}-u-${currentTurn}`,
            role: "user",
            turn: currentTurn,
            thinking: "",
            text: prompt,
            tools: [],
            startedAtMs: turnStartedMs,
            ending: null,
            streaming: false
          })
        }
      } else if (type === "tool_call") {
        toolCallsCount += 1
        if (includeMessages) {
          const name = String(rec["name"] ?? "tool")
          const summary = String(rec["summary"] ?? "")
          const preview = String(rec["preview"] ?? "")
          const args = String(rec["arguments"] ?? "")
          const ok = rec["ok"] !== false
          const dur = typeof rec["durationMs"] === "number" ? rec["durationMs"] : undefined
          const id = String(rec["id"] ?? `tc-${toolCallsCount}`)
          const view = isViewTool(name)
          pendingTools.push({
            id,
            kind: view ? "view" : "command",
            command: view ? "" : `${name} ${summary}`.trim(),
            path: view ? summary : "",
            found: ok,
            exit: ok ? 0 : 1,
            timedOut: false,
            output: preview || args
          })
          pendingActivity.push({
            id,
            kind: view ? "view" : "command",
            ...(view ? { path: summary || name } : { command: `${name}(${summary})`.slice(0, 140) }),
            found: ok,
            exit: ok ? 0 : 1,
            output: preview || args,
            running: false,
            ...(dur !== undefined ? { durationMs: dur } : {})
          })
        }
      } else if (type === "assistant_turn") {
        const usage = rec["usage"] as Record<string, unknown> | undefined
        if (usage) {
          totalTokens += Number(usage["inputTokens"] ?? 0) + Number(usage["outputTokens"] ?? 0)
        }
        const metrics = rec["metrics"] as Record<string, unknown> | undefined
        const tps = typeof metrics?.["tokensPerSecond"] === "number" ? metrics["tokensPerSecond"] : undefined
        if (tps !== undefined && tps > 0) lastTokPerSec = tps
        const stats = buildInferenceStats(metrics)
        if (stats) lastStats = stats

        if (includeMessages) {
          const reasoning = String(rec["reasoning"] ?? "")
          const text = String(rec["text"] ?? "")
          const activity: Array<ActivityItem> = []
          if (reasoning.trim().length > 0) {
            activity.push({
              id: `${sessionId}-think-${currentTurn}`,
              kind: "thought",
              text: reasoning
            })
          }
          activity.push(...pendingActivity)
          const modelLabel = formatModelDisplayName({ model, provider })
          const providerLabel = formatEndpointBackend({ model, provider })
          messages.push({
            id: `${sessionId}-a-${currentTurn}`,
            role: "assistant",
            turn: currentTurn,
            thinking: reasoning,
            text: text || "(no text output)",
            tools: pendingTools,
            ...(activity.length > 0 ? { activity } : {}),
            startedAtMs: turnStartedMs,
            ...(typeof metrics?.["elapsedMs"] === "number" ? { durationMs: metrics["elapsedMs"] } : {}),
            model: modelLabel,
            providerLabel,
            ...(stats ? { stats } : {}),
            ending: null,
            streaming: false
          })
          pendingTools = []
          pendingActivity = []
        }
      } else if (type === "turn_error" && includeMessages) {
        messages.push({
          id: `${sessionId}-err-${messages.length}`,
          role: "assistant",
          turn: Math.max(1, currentTurn),
          thinking: "",
          text: "",
          tools: [],
          ending: String(rec["message"] ?? "Turn error"),
          streaming: false
        })
      }
    }

    const active = Date.now() - stat.mtimeMs < 60_000
    const rsiPath = path.join(RSI_DIR, `${sessionId.replace(/[^A-Za-z0-9._-]/g, "_")}.json`)
    const goalPath = path.join(GOALS_DIR, `${sessionId.replace(/[^A-Za-z0-9._-]/g, "_")}.json`)
    const rsiLoop =
      includeMessages && fs.existsSync(rsiPath)
        ? safeJson(fs.readFileSync(rsiPath, "utf8")) ?? undefined
        : undefined
    const goal =
      includeMessages && fs.existsSync(goalPath)
        ? safeJson(fs.readFileSync(goalPath, "utf8")) ?? undefined
        : undefined

    return {
      id: `session:${sessionId}`,
      kind: "session",
      title: firstPrompt || `Session ${sessionId}`,
      model,
      modelLabel: formatModelDisplayName({ model, provider }),
      providerLabel: formatEndpointBackend({ model, provider }),
      cwd,
      filePath,
      updatedAtMs: stat.mtimeMs,
      active,
      turns,
      toolCalls: toolCallsCount,
      totalTokens,
      ...(lastTokPerSec !== undefined ? { lastTokPerSec } : {}),
      messages,
      lastStats,
      ...(rsiLoop ? { rsiLoop } : {}),
      ...(goal ? { goal } : {})
    }
  } catch {
    return null
  }
}

function parseLiveNdjson(filePath: string, includeMessages: boolean): InspectorChatDetail | null {
  try {
    if (!fs.existsSync(filePath)) return null
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return null
    const raw = fs.readFileSync(filePath, "utf8")
    const lines = raw.split("\n").filter((l) => l.trim().length > 0)

    let model = "local/pq4a"
    let provider = "psionic-pq4a"
    let title = path.basename(filePath)
    let turns = 0
    let toolCallsCount = 0
    let totalTokens = 0
    let lastTokPerSec: number | undefined
    let lastStats: InferenceStats | null = null
    let rsiLoop: Record<string, unknown> | undefined
    let goal: Record<string, unknown> | undefined

    const messages: Array<ChatMessage> = []
    let turnIndex = 0
    let activeTools: Array<ToolCallEntry> = []
    let activeActivity: Array<ActivityItem> = []
    let activeThinking = ""
    let activeText = ""
    let toolSeq = 0

    const flushAssistant = (
      streaming: boolean,
      metrics?: Record<string, unknown> | undefined
    ): void => {
      if (
        !includeMessages ||
        (activeThinking.trim().length === 0 &&
          activeText.trim().length === 0 &&
          activeActivity.length === 0)
      ) {
        return
      }
      const stats = buildInferenceStats(metrics)
      if (stats) lastStats = stats
      const modelLabel = formatModelDisplayName({ model, provider })
      const providerLabel = formatEndpointBackend({ model, provider })
      const activity: Array<ActivityItem> = [...activeActivity]
      if (activeThinking.trim().length > 0) {
        activity.push({
          id: `live-think-${turnIndex}-${activity.length}`,
          kind: "thought",
          text: activeThinking.trim()
        })
      }
      messages.push({
        id: `live-a-${turnIndex}-${messages.length}`,
        role: "assistant",
        turn: Math.max(1, turnIndex),
        thinking: activeThinking.trim(),
        text: activeText.trim(),
        tools: [...activeTools],
        ...(activity.length > 0 ? { activity } : {}),
        model: modelLabel,
        providerLabel,
        ...(stats ? { stats } : {}),
        ...(typeof metrics?.["elapsedMs"] === "number" ? { durationMs: metrics["elapsedMs"] } : {}),
        ending: null,
        streaming
      })
      activeTools = []
      activeActivity = []
      activeThinking = ""
      activeText = ""
    }

    for (const line of lines) {
      const rec = safeJson(line)
      if (!rec) continue
      const type = String(rec["type"] ?? "")
      const tag = String(rec["_tag"] ?? "")

      if (type === "session") {
        if (typeof rec["model"] === "string") model = rec["model"]
        if (typeof rec["provider"] === "string") provider = rec["provider"]
        if (typeof rec["rsi"] === "object" && rec["rsi"] !== null) {
          rsiLoop = rec["rsi"] as Record<string, unknown>
          if (typeof rsiLoop["objective"] === "string") {
            title = `RSI · ${rsiLoop["objective"].slice(0, 84)}`
            turnIndex = 1
            if (includeMessages) {
              messages.push({
                id: "live-u-1",
                role: "user",
                turn: 1,
                thinking: "",
                text: `/rsi ${String(rsiLoop["objective"])}`,
                tools: [],
                ending: null,
                streaming: false
              })
            }
          }
        }
        if (typeof rec["goal"] === "object" && rec["goal"] !== null) {
          goal = rec["goal"] as Record<string, unknown>
        }
      } else if (type === "rsi_continuation" || type === "rsi_budget_limited" || type === "rsi_finished") {
        flushAssistant(false)
        if (typeof rec["loop"] === "object" && rec["loop"] !== null) {
          rsiLoop = rec["loop"] as Record<string, unknown>
        }
        turnIndex += 1
        if (includeMessages) {
          const shiftLabel =
            type === "rsi_continuation"
              ? `RSI Shift #${String(rec["shift"] ?? turnIndex)}`
              : type === "rsi_finished"
                ? `RSI Finished: ${String(rec["reason"] ?? "")}`
                : "RSI Budget Limit Wrap-up"
          messages.push({
            id: `live-u-${turnIndex}-${messages.length}`,
            role: "user",
            turn: turnIndex,
            thinking: "",
            text: shiftLabel,
            tools: [],
            ending: null,
            streaming: false
          })
        }
      } else if (tag === "ReasoningDelta") {
        activeThinking += String(rec["text"] ?? "")
      } else if (tag === "Delta") {
        activeText += String(rec["text"] ?? "")
      } else if (tag === "ToolCallStart") {
        toolCallsCount += 1
        toolSeq += 1
        if (includeMessages) {
          if (activeThinking.trim().length > 0) {
            activeActivity.push({
              id: `live-th-${toolSeq}`,
              kind: "thought",
              text: activeThinking.trim()
            })
            activeThinking = ""
          }
          if (activeText.trim().length > 0) {
            activeActivity.push({
              id: `live-said-${toolSeq}`,
              kind: "said",
              text: activeText.trim()
            })
            activeText = ""
          }
          const id = String(rec["id"] ?? `live-tc-${toolSeq}`)
          const name = String(rec["name"] ?? "tool")
          const summary = String(rec["summary"] ?? "")
          const view = isViewTool(name)
          activeActivity.push({
            id,
            kind: view ? "view" : "command",
            ...(view ? { path: summary || name } : { command: `${name}(${summary})`.slice(0, 140) }),
            running: true
          })
        }
      } else if (tag === "ToolCallResult") {
        if (includeMessages) {
          const id = String(rec["id"] ?? "")
          const name = String(rec["name"] ?? "tool")
          const summary = String(rec["summary"] ?? "")
          const preview = String(rec["preview"] ?? "")
          const ok = rec["ok"] !== false
          const dur = typeof rec["durationMs"] === "number" ? rec["durationMs"] : undefined
          const view = isViewTool(name)
          const idx = activeActivity.findIndex((a) => a.id === id)
          const updatedItem: ActivityItem = {
            id: id || `live-res-${toolSeq}`,
            kind: view ? "view" : "command",
            ...(view ? { path: summary || name } : { command: `${name}(${summary})`.slice(0, 140) }),
            found: ok,
            exit: ok ? 0 : 1,
            output: preview,
            running: false,
            ...(dur !== undefined ? { durationMs: dur } : {})
          }
          if (idx >= 0) {
            activeActivity[idx] = updatedItem
          } else {
            activeActivity.push(updatedItem)
          }
          activeTools.push({
            id: updatedItem.id,
            kind: view ? "view" : "command",
            command: view ? "" : `${name} ${summary}`.trim(),
            path: view ? summary : "",
            found: ok,
            exit: ok ? 0 : 1,
            timedOut: false,
            output: preview
          })
        }
      } else if (tag === "Done") {
        turns += 1
        const usage = rec["usage"] as Record<string, unknown> | undefined
        if (usage) {
          totalTokens += Number(usage["inputTokens"] ?? 0) + Number(usage["outputTokens"] ?? 0)
        }
        const metrics = rec["metrics"] as Record<string, unknown> | undefined
        const tps = typeof metrics?.["tokensPerSecond"] === "number" ? metrics["tokensPerSecond"] : undefined
        if (tps !== undefined && tps > 0) lastTokPerSec = tps
        if (typeof rec["text"] === "string" && rec["text"].trim().length > 0) {
          activeText = rec["text"]
        }
        flushAssistant(false, metrics)
      }
    }

    const active = Date.now() - stat.mtimeMs < 60_000
    flushAssistant(active)

    return {
      id: `live:${path.basename(filePath)}`,
      kind: "live-ndjson",
      title,
      model,
      modelLabel: formatModelDisplayName({ model, provider }),
      providerLabel: formatEndpointBackend({ model, provider }),
      cwd: path.dirname(filePath),
      filePath,
      updatedAtMs: stat.mtimeMs,
      active,
      turns,
      toolCalls: toolCallsCount,
      totalTokens,
      ...(lastTokPerSec !== undefined ? { lastTokPerSec } : {}),
      messages,
      lastStats,
      ...(rsiLoop ? { rsiLoop } : {}),
      ...(goal ? { goal } : {})
    }
  } catch {
    return null
  }
}

export function listInspectorChats(): ReadonlyArray<InspectorChatSummary> {
  const chats: Array<InspectorChatSummary> = []
  for (const extra of getExtraFiles()) {
    const parsed = parseLiveNdjson(extra, false)
    if (parsed) {
      const { messages: _m, lastStats: _s, rsiLoop: _r, goal: _g, ...summary } = parsed
      chats.push(summary)
    }
  }
  try {
    if (fs.existsSync(SESSIONS_DIR)) {
      for (const f of fs.readdirSync(SESSIONS_DIR)) {
        if (!f.endsWith(".jsonl")) continue
        const parsed = parseSessionJsonl(path.join(SESSIONS_DIR, f), false)
        if (parsed && (parsed.turns > 0 || parsed.active)) {
          const { messages: _m, lastStats: _s, rsiLoop: _r, goal: _g, ...summary } = parsed
          chats.push(summary)
        }
      }
    }
  } catch {
    // Ignore
  }
  return chats.sort((a, b) => {
    if (a.kind === "live-ndjson" && b.kind !== "live-ndjson") return -1
    if (b.kind === "live-ndjson" && a.kind !== "live-ndjson") return 1
    return b.updatedAtMs - a.updatedAtMs
  })
}

export function getInspectorChat(id: string): InspectorChatDetail | null {
  if (id.startsWith("live:")) {
    const base = id.slice("live:".length)
    const match = getExtraFiles().find((f) => path.basename(f) === base)
    return match ? parseLiveNdjson(match, true) : null
  }
  if (id.startsWith("session:")) {
    const sid = id.slice("session:".length).replace(/[^A-Za-z0-9._-]/g, "")
    const full = path.join(SESSIONS_DIR, `${sid}.jsonl`)
    if (fs.existsSync(full)) return parseSessionJsonl(full, true)
  }
  return null
}

export async function getInspectorOverview(): Promise<InspectorOverview> {
  let pq4a: Record<string, unknown> | null = null
  try {
    const res = await fetch("http://127.0.0.1:8093/props", { signal: AbortSignal.timeout(1_500) })
    if (res.ok) pq4a = (await res.json()) as Record<string, unknown>
  } catch {
    // Server busy or offline
  }

  const processes: Array<{ pid: string; cpu: string; mem: string; command: string }> = []
  try {
    const out = execFileSync("ps", ["-axo", "pid,pcpu,pmem,command"], {
      encoding: "utf8",
      timeout: 2_000
    })
    for (const line of out.split("\n").slice(1)) {
      if (
        !/(psionic-code|psionic-qwen4-serve|psionic-openai-server|bench-pq4a-tps|oa-worker|opencode|claude)/i.test(
          line
        )
      ) {
        continue
      }
      if (line.includes("inspector")) continue
      const m = /^\s*(\d+)\s+([0-9.]+)\s+([0-9.]+)\s+(.*)$/.exec(line)
      if (m) {
        processes.push({ pid: m[1]!, cpu: m[2]!, mem: m[3]!, command: m[4]!.slice(0, 160) })
      }
    }
  } catch {
    // Ignore
  }

  let exportsCount = 0
  try {
    if (fs.existsSync(EXPORTS_DIR)) {
      exportsCount = fs.readdirSync(EXPORTS_DIR).filter((f) => f.includes(".atif.")).length
    }
  } catch {
    // Ignore
  }

  return {
    pq4a,
    processes: processes.slice(0, 20),
    rsiLoops: readJsonDir(RSI_DIR),
    exportsCount
  }
}
