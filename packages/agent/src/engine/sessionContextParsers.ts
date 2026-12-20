import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  MAX_TOOL_OUTPUT_CHARS,
  extractEpochMs,
  extractLocationDirectory,
  extractSessionIdFromText,
  stripSubagentPromptPrefix
} from "./engineHelpers.ts"
import {
  type EngineAutonomousWakeupTurn,
  type EngineSubagentActivityItem
} from "./engineTypes.ts"

export const parseSessionContextToSubagentTranscript = (
  items: ReadonlyArray<unknown>,
  fallbackDirectory: string
): {
  readonly prompt: string
  readonly activity: ReadonlyArray<EngineSubagentActivityItem>
  readonly reply: string
  readonly directory: string
  readonly toolCount: number
  readonly currentAction: string
  readonly errorText: string
  readonly lastIdleOutcome: "succeeded" | "failed" | "interrupted" | null
  readonly startedAtMs: number | null
  readonly endedAtMs: number | null
} => {
  let prompt = ""
  let directory = fallbackDirectory
  const activity: Array<EngineSubagentActivityItem> = []
  let reply = ""
  let toolCount = 0
  let currentAction = ""
  let errorText = ""
  let lastIdleOutcome: "succeeded" | "failed" | "interrupted" | null = null
  let startedAtMs: number | null = null
  let endedAtMs: number | null = null
  let seq = 0

  const promoteReplyIfNeeded = () => {
    const trimmed = reply.trim()
    if (trimmed.length > 0) {
      seq += 1
      activity.push({
        id: `sub-said-${seq}`,
        kind: "said",
        text: trimmed,
        running: false
      })
    }
    reply = ""
  }

  for (const raw of items) {
    if (typeof raw !== "object" || raw === null) continue
    const msg = raw as Record<string, unknown>
    const msgType = typeof msg["type"] === "string" ? msg["type"] : ""
    const timeRec =
      typeof msg["time"] === "object" && msg["time"] !== null
        ? (msg["time"] as Record<string, unknown>)
        : null
    const createdMs = extractEpochMs(timeRec?.["created"])
    if (createdMs !== null && startedAtMs === null) {
      startedAtMs = createdMs
    }

    if (msgType === "user") {
      const txt = typeof msg["text"] === "string" ? stripSubagentPromptPrefix(msg["text"]) : ""
      if (txt.length > 0 && prompt.length === 0) {
        prompt = txt
      }
      continue
    }

    if (msgType === "location-switched") {
      const dir = extractLocationDirectory(msg)
      if (dir.length > 0) directory = dir
      continue
    }

    if (msgType === "idle") {
      const outcome = msg["outcome"]
      if (outcome === "succeeded" || outcome === "failed" || outcome === "interrupted") {
        lastIdleOutcome = outcome
      }
      if (createdMs !== null) endedAtMs = createdMs
      continue
    }

    if (msgType !== "assistant") continue

    const msgErr =
      typeof msg["error"] === "object" && msg["error"] !== null
        ? (msg["error"] as Record<string, unknown>)
        : null
    if (typeof msgErr?.["message"] === "string" && msgErr["message"].trim().length > 0) {
      errorText = msgErr["message"].trim()
    }

    const parts = Array.isArray(msg["content"])
      ? msg["content"]
      : Array.isArray(msg["parts"])
        ? msg["parts"]
        : []

    for (const rawPart of parts) {
      if (typeof rawPart !== "object" || rawPart === null) continue
      const part = rawPart as Record<string, unknown>
      const pType = typeof part["type"] === "string" ? part["type"] : ""

      if (pType === "reasoning") {
        const text = typeof part["text"] === "string" ? part["text"].trim() : ""
        if (text.length === 0) continue
        promoteReplyIfNeeded()
        seq += 1
        activity.push({
          id: `sub-thought-${seq}`,
          kind: "thought",
          text,
          running: false
        })
        continue
      }

      if (pType === "tool") {
        promoteReplyIfNeeded()
        const id = typeof part["id"] === "string" && part["id"].length > 0 ? part["id"] : `sub-tool-${++seq}`
        const name = typeof part["name"] === "string" ? part["name"] : "tool"
        const state =
          typeof part["state"] === "object" && part["state"] !== null
            ? (part["state"] as Record<string, unknown>)
            : null
        const status = typeof state?.["status"] === "string" ? state["status"] : "completed"
        const input =
          typeof state?.["input"] === "object" && state["input"] !== null
            ? (state["input"] as Record<string, unknown>)
            : {}
        const formatted = formatToolCommandLabel(name, input)
        const isRunning = status === "running" || status === "streaming"
        const isFailed = status === "error"
        const output = extractToolContentText(state?.["content"])
        const meta =
          typeof state?.["metadata"] === "object" && state["metadata"] !== null
            ? (state["metadata"] as Record<string, unknown>)
            : null
        const partTime =
          typeof part["time"] === "object" && part["time"] !== null
            ? (part["time"] as Record<string, unknown>)
            : null
        const pStart = extractEpochMs(partTime?.["ran"] ?? partTime?.["created"])
        const pEnd = extractEpochMs(partTime?.["completed"])
        const durationMs =
          pStart !== null && pEnd !== null && pEnd >= pStart ? pEnd - pStart : undefined

        toolCount += 1
        if (isRunning) {
          currentAction = formatted.command
        }

        if (name === "read") {
          activity.push({
            id,
            kind: "view",
            path: formatted.filePath || "file",
            found: !isFailed,
            running: isRunning,
            ...(pStart !== null ? { startedAtMs: pStart } : {}),
            ...(durationMs !== undefined ? { durationMs } : {})
          })
        } else if (name === "subagent") {
          const childId =
            (typeof meta?.["sessionID"] === "string" ? meta["sessionID"] : "") ||
            extractSessionIdFromText(output)
          const subAgent = typeof input["agent"] === "string" ? input["agent"] : ""
          const subDesc = typeof input["description"] === "string" ? input["description"] : formatted.command
          activity.push({
            id,
            kind: "subagent",
            ...(childId.length > 0 ? { subagentId: childId } : {}),
            ...(subAgent.length > 0 ? { agent: subAgent } : {}),
            description: subDesc,
            status: isFailed ? "failed" : isRunning ? "running" : "completed",
            output,
            running: isRunning,
            ...(pStart !== null ? { startedAtMs: pStart } : {}),
            ...(durationMs !== undefined ? { durationMs } : {})
          })
        } else {
          const exitCode = isFailed
            ? 1
            : typeof meta?.["exit"] === "number"
              ? meta["exit"]
              : 0
          const timedOut = meta?.["timeout"] === true
          const errRec =
            typeof state?.["error"] === "object" && state["error"] !== null
              ? (state["error"] as Record<string, unknown>)
              : null
          const errMsg = typeof errRec?.["message"] === "string" ? errRec["message"] : ""
          activity.push({
            id,
            kind: "command",
            command: formatted.command,
            exit: isRunning ? null : exitCode,
            timedOut,
            output: output || errMsg,
            running: isRunning,
            ...(pStart !== null ? { startedAtMs: pStart } : {}),
            ...(durationMs !== undefined ? { durationMs } : {})
          })
        }
        continue
      }

      if (pType === "text") {
        const text = typeof part["text"] === "string" ? part["text"] : ""
        if (text.length > 0) {
          reply += text
        }
      }
    }
  }

  return {
    prompt,
    activity,
    reply: reply.trim(),
    directory,
    toolCount,
    currentAction,
    errorText,
    lastIdleOutcome,
    startedAtMs,
    endedAtMs
  }
}

/**
 * Extracts completed autonomous parent wakeup turns (triggered by synthetic `<background-result>`
 * subagent completion notifications) from an OpenCode v2 parent session context.
 * Used both to reconcile missed wakeups on hydration and to persist background chat wakeups.
 */
export const parseSessionContextToAutonomousWakeups = (
  contextMessages: ReadonlyArray<unknown>,
  skipTrailingUnfinished = false
): ReadonlyArray<EngineAutonomousWakeupTurn> => {
  const wakeups: Array<EngineAutonomousWakeupTurn> = []
  let inWakeupSegment = false
  let seq = 0
  let current: {
    id: string
    createdMs: number
    completedMs: number | null
    activity: Array<EngineSubagentActivityItem>
    reply: string
    errorText: string
    acknowledgedQuietly: boolean
  } | null = null

  const promoteReplyIfNeeded = () => {
    if (!current) return
    const trimmed = current.reply.trim()
    if (trimmed.length > 0) {
      current.acknowledgedQuietly = false
      seq += 1
      current.activity.push({
        id: `wakeup-said-${seq}`,
        kind: "said",
        text: trimmed,
        running: false
      })
      current.reply = ""
    }
  }

  const finalizeCurrent = (
    ending: "finished" | "interrupted" | "error",
    endedAtMs: number | null
  ) => {
    if (!current) return
    const text = current.reply.trim()
    const isQuietAck =
      current.acknowledgedQuietly &&
      text.length === 0 &&
      current.errorText.length === 0 &&
      ending === "finished"
    if (isQuietAck || text.length > 0 || current.activity.length > 0 || current.errorText.length > 0) {
      const effectiveEnd = endedAtMs ?? current.completedMs
      const durationMs =
        effectiveEnd !== null && effectiveEnd >= current.createdMs
          ? effectiveEnd - current.createdMs
          : null
      wakeups.push({
        id: current.id,
        text,
        activity: current.activity,
        errorText: current.errorText,
        ending: isQuietAck
          ? "acknowledged"
          : current.errorText.length > 0 && ending === "finished"
            ? "error"
            : ending,
        ...(isQuietAck ? { acknowledgedQuietly: true } : {}),
        createdMs: current.createdMs,
        durationMs
      })
    }
    current = null
    inWakeupSegment = false
  }

  for (const raw of contextMessages) {
    if (typeof raw !== "object" || raw === null) continue
    const msg = raw as Record<string, unknown>
    const msgType = typeof msg["type"] === "string" ? msg["type"] : ""
    const timeRec =
      typeof msg["time"] === "object" && msg["time"] !== null
        ? (msg["time"] as Record<string, unknown>)
        : null
    const createdMs = extractEpochMs(timeRec?.["created"]) ?? Date.now()

    if (msgType === "user") {
      if (current && current.completedMs !== null) {
        finalizeCurrent("finished", current.completedMs)
      } else {
        current = null
        inWakeupSegment = false
      }
      continue
    }

    if (msgType === "synthetic") {
      const meta =
        typeof msg["metadata"] === "object" && msg["metadata"] !== null
          ? (msg["metadata"] as Record<string, unknown>)
          : null
      const synthText = typeof msg["text"] === "string" ? msg["text"] : ""
      const isSubagentTrigger =
        meta?.["source"] === "subagent" || synthText.includes("<background-result")
      if (isSubagentTrigger) {
        if (current && current.completedMs !== null) {
          finalizeCurrent("finished", current.completedMs)
        }
        inWakeupSegment = true
      }
      continue
    }

    if (msgType === "idle") {
      if (current) {
        const outcome = msg["outcome"]
        const ending: "finished" | "interrupted" | "error" =
          outcome === "failed"
            ? "error"
            : outcome === "interrupted"
              ? "interrupted"
              : "finished"
        finalizeCurrent(ending, extractEpochMs(timeRec?.["created"]))
      } else {
        inWakeupSegment = false
      }
      continue
    }

    if (msgType !== "assistant" || !inWakeupSegment) continue

    const rawId =
      typeof msg["id"] === "string" && msg["id"].trim().length > 0
        ? msg["id"].trim()
        : `wakeup-${createdMs}-${++seq}`
    const completedMs = extractEpochMs(timeRec?.["completed"])
    if (!current) {
      current = {
        id: rawId,
        createdMs,
        completedMs,
        activity: [],
        reply: "",
        errorText: "",
        acknowledgedQuietly: false
      }
    } else if (completedMs !== null) {
      current.completedMs = completedMs
    }

    const msgErr =
      typeof msg["error"] === "object" && msg["error"] !== null
        ? (msg["error"] as Record<string, unknown>)
        : null
    if (typeof msgErr?.["message"] === "string" && msgErr["message"].trim().length > 0) {
      current.errorText = msgErr["message"].trim()
    }

    const parts = Array.isArray(msg["content"])
      ? msg["content"]
      : Array.isArray(msg["parts"])
        ? msg["parts"]
        : []

    for (const rawPart of parts) {
      if (typeof rawPart !== "object" || rawPart === null) continue
      const part = rawPart as Record<string, unknown>
      const pType = typeof part["type"] === "string" ? part["type"] : ""

      if (pType === "reasoning") {
        const text = typeof part["text"] === "string" ? part["text"].trim() : ""
        if (text.length === 0) continue
        promoteReplyIfNeeded()
        seq += 1
        current.activity.push({
          id: `wakeup-thought-${seq}`,
          kind: "thought",
          text,
          running: false
        })
        continue
      }

      if (pType === "tool") {
        promoteReplyIfNeeded()
        const id =
          typeof part["id"] === "string" && part["id"].length > 0
            ? part["id"]
            : `wakeup-tool-${++seq}`
        const name = typeof part["name"] === "string" ? part["name"] : "tool"
        const state =
          typeof part["state"] === "object" && part["state"] !== null
            ? (part["state"] as Record<string, unknown>)
            : null
        const status = typeof state?.["status"] === "string" ? state["status"] : "completed"
        const input =
          typeof state?.["input"] === "object" && state["input"] !== null
            ? (state["input"] as Record<string, unknown>)
            : {}
        const formatted = formatToolCommandLabel(name, input)
        const isRunning = status === "running" || status === "streaming"
        const isFailed = status === "error"
        const output = extractToolContentText(state?.["content"])
        const meta =
          typeof state?.["metadata"] === "object" && state["metadata"] !== null
            ? (state["metadata"] as Record<string, unknown>)
            : null
        const partTime =
          typeof part["time"] === "object" && part["time"] !== null
            ? (part["time"] as Record<string, unknown>)
            : null
        const pStart = extractEpochMs(partTime?.["ran"] ?? partTime?.["created"])
        const pEnd = extractEpochMs(partTime?.["completed"])
        const durationMs =
          pStart !== null && pEnd !== null && pEnd >= pStart ? pEnd - pStart : undefined

        if (name === "ack_notification" && !isFailed && output.trim() === "Acknowledged.") {
          current.acknowledgedQuietly = true
          continue
        }
        if (name === "read") {
          current.activity.push({
            id,
            kind: "view",
            path: formatted.filePath || "file",
            found: !isFailed,
            running: isRunning,
            ...(pStart !== null ? { startedAtMs: pStart } : {}),
            ...(durationMs !== undefined ? { durationMs } : {})
          })
        } else if (name === "subagent") {
          const childId =
            (typeof meta?.["sessionID"] === "string" ? meta["sessionID"].trim() : "") ||
            (typeof input["sessionID"] === "string" ? input["sessionID"].trim() : "") ||
            extractSessionIdFromText(output)
          current.activity.push({
            id,
            kind: "subagent",
            ...(childId.length > 0 ? { subagentId: childId } : {}),
            agent: typeof input["agent"] === "string" ? input["agent"].trim() : "general",
            description:
              typeof input["description"] === "string" ? input["description"].trim() : "Subagent",
            status: isFailed ? "failed" : isRunning ? "running" : "completed",
            output,
            running: isRunning,
            ...(pStart !== null ? { startedAtMs: pStart } : {}),
            ...(durationMs !== undefined ? { durationMs } : {})
          })
        } else {
          const exitCode = isFailed
            ? 1
            : typeof meta?.["exit"] === "number"
              ? meta["exit"]
              : 0
          const timedOut = meta?.["timeout"] === true
          const errRec =
            typeof state?.["error"] === "object" && state["error"] !== null
              ? (state["error"] as Record<string, unknown>)
              : null
          const errMsg = typeof errRec?.["message"] === "string" ? errRec["message"] : ""
          current.activity.push({
            id,
            kind: "command",
            command: formatted.command,
            exit: isRunning ? null : exitCode,
            timedOut,
            output: output || errMsg,
            running: isRunning,
            ...(pStart !== null ? { startedAtMs: pStart } : {}),
            ...(durationMs !== undefined ? { durationMs } : {})
          })
        }
        continue
      }

      if (pType === "text") {
        const text = typeof part["text"] === "string" ? part["text"] : ""
        if (text.length > 0) {
          current.reply += text
        }
      }
    }
  }

  if (current && !skipTrailingUnfinished && current.completedMs !== null) {
    finalizeCurrent("finished", current.completedMs)
  }

  return wakeups
}

export const defaultConfigBaseDir = (): string => {
  const xdg = process.env["XDG_CONFIG_HOME"]?.trim() ?? ""
  if (xdg.length > 0) return path.join(xdg, "openagents")
  return path.join(os.homedir(), ".config", "openagents")
}

export const canonicalDir = (raw: string): string => {
  const resolved = path.resolve(raw)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

export const formatToolCommandLabel = (name: string, input: Record<string, unknown>): {
  readonly command: string
  readonly filePath: string
} => {
  const str = (key: string): string => {
    const val = input[key]
    return typeof val === "string" ? val.trim() : ""
  }
  if (name === "shell" || name === "bash") {
    const cmd = str("command")
    return { command: cmd || "shell", filePath: "" }
  }
  const fp = str("filePath") || str("file_path") || str("path") || str("directory")
  if (name === "read") return { command: fp ? `Read ${fp}` : "Read", filePath: fp }
  if (name === "edit") return { command: fp ? `Edit ${fp}` : "Edit", filePath: fp }
  if (name === "write") return { command: fp ? `Write ${fp}` : "Write", filePath: fp }
  if (name === "patch") return { command: fp ? `Patch ${fp}` : "Apply patch", filePath: fp }
  if (name === "glob") {
    const pat = str("pattern")
    return { command: pat ? `Glob ${pat}` : "Glob", filePath: fp }
  }
  if (name === "grep") {
    const pat = str("pattern")
    return { command: pat ? `Grep ${pat}` : "Grep", filePath: fp }
  }
  if (name === "websearch") {
    const q = str("query")
    return { command: q ? `WebSearch ${q}` : "WebSearch", filePath: "" }
  }
  if (name === "webfetch") {
    const url = str("url")
    return { command: url ? `WebFetch ${url}` : "WebFetch", filePath: "" }
  }
  if (name === "generate_image") {
    const outPath = str("output_path") || fp
    const prompt = str("prompt")
    const target = outPath || (prompt ? `"${prompt.slice(0, 48)}"` : "")
    return {
      command: target ? `GenerateImage ${target}` : "GenerateImage",
      filePath: outPath
    }
  }
  const summary = fp || str("query") || str("url") || str("description")
  return { command: summary ? `${name} ${summary}` : name, filePath: fp }
}

export const extractToolContentText = (content: unknown): string => {
  if (!Array.isArray(content)) return ""
  const chunks: Array<string> = []
  for (const part of content) {
    if (typeof part !== "object" || part === null) continue
    const rec = part as Record<string, unknown>
    if (rec["type"] === "text" && typeof rec["text"] === "string") {
      chunks.push(rec["text"])
    }
  }
  const joined = chunks.join("\n")
  return joined.length > MAX_TOOL_OUTPUT_CHARS
    ? `${joined.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n…(truncated)`
    : joined
}

