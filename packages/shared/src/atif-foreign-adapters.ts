/**
 * Universal Foreign-Agent -> Canonical ATIF-v2.0 Converters (#14980).
 *
 * Converts native conversation/session logs from:
 *  - ChatGPT `conversations.json` exports (single or multi-conversation DAG `mapping` trees)
 *  - Claude.ai `conversations.json` & Claude Desktop `local-agent-mode-sessions` JSON
 *  - Hermes Agent (`~/.hermes/sessions/*.jsonl`, `~/.hermes/trajectories/*.jsonl`)
 *  - Grok Build (`~/.grok/sessions/<id>/updates.jsonl`)
 *  - Gemini CLI (`~/.gemini/tmp/<hash>/chats/session-*.json`)
 *  - Cursor (`~/.cursor/projects/<p>/agent-transcripts/*.jsonl` & composer JSON)
 *  - Cline / Roo Code (`api_conversation_history.json`)
 *
 * Strictly zero `node:*` imports — browser, Edge, Node, and Bun safe.
 */
import type { AtifTraceSource } from "./atif-traces.ts"
import {
  asFiniteNumber,
  asNonEmptyString,
  buildCanonicalAtifFromSteps,
  deriveDeterministicSessionId,
  extractTextFromContentBlocks,
  isRecord,
  isoFromMs,
  parseJsonSafe,
  parseJsonlRecords,
  parseTimestampMs,
  stringifyUnknown,
  type DetectedImportFormat,
  type RawAtifObservationResult,
  type RawAtifStep,
  type RawAtifToolCall
} from "./atif-conversation-adapters.ts"

export interface SplitConversationEntry {
  readonly id: string
  readonly title?: string | undefined
  readonly detectedFormat: DetectedImportFormat
  readonly rawText: string
}

const parseToolArgsRecord = (raw: unknown): Record<string, unknown> => {
  if (isRecord(raw)) return raw
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (trimmed.length === 0) return {}
    const parsed = parseJsonSafe(trimmed)
    if (isRecord(parsed)) return parsed
    return { raw: trimmed }
  }
  if (raw === undefined || raw === null) return {}
  return { value: raw }
}

const extractChatGptContent = (
  contentObj: Record<string, unknown> | undefined
): { readonly text: string; readonly thinking: string; readonly contentType: string } => {
  if (!contentObj) return { text: "", thinking: "", contentType: "" }
  const contentType = (asNonEmptyString(contentObj["content_type"]) ?? "").toLowerCase()
  const textParts: Array<string> = []
  const thinkingParts: Array<string> = []

  if (Array.isArray(contentObj["thoughts"])) {
    for (const th of contentObj["thoughts"]) {
      if (typeof th === "string" && th.trim().length > 0) {
        thinkingParts.push(th.trim())
      } else if (isRecord(th)) {
        const s =
          asNonEmptyString(th["content"]) ??
          asNonEmptyString(th["summary"]) ??
          asNonEmptyString(th["text"])
        if (s) thinkingParts.push(s)
      }
    }
  }

  if (typeof contentObj["text"] === "string" && contentObj["text"].length > 0) {
    if (contentType === "thoughts" || contentType === "reasoning_recap") {
      thinkingParts.push(contentObj["text"])
    } else {
      textParts.push(contentObj["text"])
    }
  }

  if (typeof contentObj["result"] === "string" && contentObj["result"].length > 0) {
    textParts.push(contentObj["result"])
  }

  if (Array.isArray(contentObj["parts"])) {
    for (const part of contentObj["parts"]) {
      if (typeof part === "string") {
        if (part.length > 0) textParts.push(part)
      } else if (isRecord(part)) {
        const pt =
          asNonEmptyString(part["text"]) ??
          asNonEmptyString(part["content"]) ??
          (part["content_type"] === "image_asset_pointer" ? "[image attachment]" : undefined)
        if (pt) textParts.push(pt)
      }
    }
  }

  return {
    text: textParts.join("\n").trim(),
    thinking: thinkingParts.join("\n").trim(),
    contentType
  }
}

/**
 * Linearize a ChatGPT `conversations.json` object (DAG `mapping` tree -> ordered ATIF-v2.0 steps).
 */
export const convertChatGptConversationObjectToAtif = (
  conv: Record<string, unknown>,
  nowMs: number,
  fallbackId?: string
): string | null => {
  const mapping = isRecord(conv["mapping"]) ? conv["mapping"] : null
  if (!mapping) return null

  const nodeIds = Object.keys(mapping)
  if (nodeIds.length === 0) return null

  // Choose leaf: prefer explicit current_node, otherwise deepest node with latest create_time
  let leafId = asNonEmptyString(conv["current_node"])
  if (!leafId || !isRecord(mapping[leafId])) {
    let bestId: string | undefined
    let bestTime = -1
    for (const id of nodeIds) {
      const node = mapping[id]
      if (!isRecord(node)) continue
      const children = Array.isArray(node["children"]) ? node["children"] : []
      if (children.length > 0) continue
      const msg = isRecord(node["message"]) ? node["message"] : null
      const ct = asFiniteNumber(msg?.["create_time"]) ?? 0
      if (ct >= bestTime) {
        bestTime = ct
        bestId = id
      }
    }
    leafId = bestId ?? nodeIds[nodeIds.length - 1]
  }
  if (!leafId) return null

  const orderedNodes: Array<Record<string, unknown>> = []
  const visited = new Set<string>()
  let cur: string | undefined = leafId
  while (cur && !visited.has(cur)) {
    visited.add(cur)
    const node = mapping[cur]
    if (!isRecord(node)) break
    orderedNodes.push(node)
    cur = asNonEmptyString(node["parent"])
  }
  orderedNodes.reverse()

  const steps: Array<RawAtifStep> = []
  let startedAtMs = parseTimestampMs(conv["create_time"], nowMs)
  let endedAtMs = parseTimestampMs(conv["update_time"], startedAtMs)
  let modelName = asNonEmptyString(conv["default_model_slug"])
  let pendingCallId: string | undefined
  let callCounter = 0

  for (let i = 0; i < orderedNodes.length; i += 1) {
    const node = orderedNodes[i]!
    const msg = isRecord(node["message"]) ? node["message"] : null
    if (!msg) continue

    const author = isRecord(msg["author"]) ? msg["author"] : null
    const role = (asNonEmptyString(author?.["role"]) ?? "").toLowerCase()
    const authorName = asNonEmptyString(author?.["name"])
    const recipient = (asNonEmptyString(msg["recipient"]) ?? "all").toLowerCase()
    const meta = isRecord(msg["metadata"]) ? msg["metadata"] : null
    if (meta?.["is_visually_hidden_from_conversation"] === true && role === "system") continue

    const msgModel =
      asNonEmptyString(meta?.["model_slug"]) ??
      asNonEmptyString(meta?.["default_model_slug"]) ??
      modelName
    if (msgModel && !modelName) modelName = msgModel

    const tsMs = parseTimestampMs(msg["create_time"], startedAtMs + i * 1000)
    if (tsMs < startedAtMs) startedAtMs = tsMs
    if (tsMs > endedAtMs) endedAtMs = tsMs
    const tsIso = isoFromMs(tsMs)

    const contentObj = isRecord(msg["content"]) ? msg["content"] : undefined
    const { text, thinking, contentType } = extractChatGptContent(contentObj)

    if (role === "user") {
      if (text.length === 0) continue
      pendingCallId = undefined
      steps.push({
        step_id: steps.length + 1,
        timestamp: tsIso,
        source: "user",
        message: text
      })
    } else if (role === "system") {
      if (text.length === 0) continue
      steps.push({
        step_id: steps.length + 1,
        timestamp: tsIso,
        source: "system",
        message: text
      })
    } else if (role === "assistant") {
      const isToolCall =
        (recipient !== "all" && recipient.length > 0) ||
        contentType === "code"
      if (isToolCall) {
        callCounter += 1
        const callId = `chatgpt_call_${callCounter}`
        pendingCallId = callId
        const toolName = recipient !== "all" && recipient.length > 0 ? recipient : "python"
        const args = contentType === "code" ? { code: text } : parseToolArgsRecord(text)
        const prev = steps[steps.length - 1]
        if (prev && prev.source === "agent" && prev.message.length === 0 && (prev.tool_calls?.length ?? 0) === 0 && prev.reasoning_content) {
          // Attach tool call to immediately preceding thought-only agent step
          steps[steps.length - 1] = {
            ...prev,
            tool_calls: [{ tool_call_id: callId, function_name: toolName, arguments: args }]
          }
        } else {
          steps.push({
            step_id: steps.length + 1,
            timestamp: tsIso,
            source: "agent",
            ...(msgModel ? { model_name: msgModel } : {}),
            message: "",
            ...(thinking.length > 0 ? { reasoning_content: thinking } : {}),
            tool_calls: [{ tool_call_id: callId, function_name: toolName, arguments: args }]
          })
        }
      } else if (text.length > 0 || thinking.length > 0) {
        pendingCallId = undefined
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          ...(msgModel ? { model_name: msgModel } : {}),
          message: text,
          ...(thinking.length > 0 ? { reasoning_content: thinking } : {})
        })
      }
    } else if (role === "tool") {
      if (text.length === 0) continue
      const prev = steps[steps.length - 1]
      const obs: RawAtifObservationResult = {
        ...(pendingCallId ? { source_call_id: pendingCallId } : {}),
        content: text
      }
      if (prev && prev.source === "agent") {
        const existing = prev.observation?.results ?? []
        steps[steps.length - 1] = {
          ...prev,
          observation: { results: [...existing, obs] }
        }
      } else {
        callCounter += 1
        const syntheticId = `chatgpt_tool_${callCounter}`
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          ...(msgModel ? { model_name: msgModel } : {}),
          message: "",
          tool_calls: [
            {
              tool_call_id: syntheticId,
              function_name: authorName ?? "tool",
              arguments: {}
            }
          ],
          observation: { results: [{ source_call_id: syntheticId, content: text }] }
        })
      }
      pendingCallId = undefined
    }
  }

  if (steps.length === 0) return null
  const sessionId =
    asNonEmptyString(conv["conversation_id"]) ??
    asNonEmptyString(conv["id"]) ??
    fallbackId ??
    deriveDeterministicSessionId("chatgpt", steps)
  const title = asNonEmptyString(conv["title"])

  return buildCanonicalAtifFromSteps({
    source: "custom",
    sourceAgent: "chatgpt",
    sessionId,
    title,
    agentName: "chatgpt",
    modelName,
    steps,
    startedAtMs,
    endedAtMs
  })
}

export const convertChatGptJsonToAtif = (rawText: string, nowMs: number): string | null => {
  const parsed = parseJsonSafe(rawText)
  if (isRecord(parsed)) {
    return convertChatGptConversationObjectToAtif(parsed, nowMs)
  }
  if (Array.isArray(parsed)) {
    for (let i = 0; i < parsed.length; i += 1) {
      const item = parsed[i]
      if (!isRecord(item)) continue
      const converted = convertChatGptConversationObjectToAtif(item, nowMs)
      if (converted) return converted
    }
  }
  return null
}

/**
 * Convert Claude.ai `conversations.json` or Claude Desktop `local-agent-mode-sessions/*.json` to ATIF-v2.0.
 */
export const convertClaudeExportObjectToAtif = (
  conv: Record<string, unknown>,
  nowMs: number,
  fallbackId?: string
): string | null => {
  const rawMsgs = Array.isArray(conv["chat_messages"])
    ? conv["chat_messages"]
    : Array.isArray(conv["messages"])
      ? conv["messages"]
      : Array.isArray(conv["transcript"])
        ? conv["transcript"]
        : null
  if (!rawMsgs || rawMsgs.length === 0) return null

  const steps: Array<RawAtifStep> = []
  let startedAtMs = parseTimestampMs(conv["created_at"] ?? conv["createdAt"], nowMs)
  let endedAtMs = parseTimestampMs(conv["updated_at"] ?? conv["updatedAt"], startedAtMs)
  let modelName = asNonEmptyString(conv["model"])

  for (let i = 0; i < rawMsgs.length; i += 1) {
    const m = rawMsgs[i]
    if (!isRecord(m)) continue
    const sender = (
      asNonEmptyString(m["sender"]) ??
      asNonEmptyString(m["role"]) ??
      asNonEmptyString(m["type"]) ??
      ""
    ).toLowerCase()
    const tsMs = parseTimestampMs(
      m["created_at"] ?? m["createdAt"] ?? m["timestamp"],
      startedAtMs + i * 1000
    )
    if (tsMs < startedAtMs) startedAtMs = tsMs
    if (tsMs > endedAtMs) endedAtMs = tsMs
    const tsIso = isoFromMs(tsMs)

    const extracted =
      m["content"] !== undefined
        ? extractTextFromContentBlocks(m["content"])
        : {
            text: typeof m["text"] === "string" ? m["text"] : "",
            thinking: "",
            toolCalls: [] as Array<RawAtifToolCall>,
            toolResults: [] as Array<RawAtifObservationResult>
          }

    const fallbackText =
      extracted.text.length > 0
        ? extracted.text
        : typeof m["text"] === "string"
          ? m["text"]
          : ""

    if (sender === "human" || sender === "user") {
      if (extracted.toolResults.length > 0 && steps.length > 0 && steps[steps.length - 1]!.source === "agent") {
        const prev = steps[steps.length - 1]!
        const existing = prev.observation?.results ?? []
        steps[steps.length - 1] = {
          ...prev,
          observation: { results: [...existing, ...extracted.toolResults] }
        }
      }
      if (fallbackText.trim().length > 0) {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "user",
          message: fallbackText
        })
      }
    } else if (sender === "assistant" || sender === "agent" || sender === "model") {
      const msgModel = asNonEmptyString(m["model"]) ?? modelName
      if (msgModel && !modelName) modelName = msgModel
      if (
        fallbackText.length > 0 ||
        extracted.thinking.length > 0 ||
        extracted.toolCalls.length > 0 ||
        extracted.toolResults.length > 0
      ) {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          ...(msgModel ? { model_name: msgModel } : {}),
          message: fallbackText,
          ...(extracted.thinking.length > 0 ? { reasoning_content: extracted.thinking } : {}),
          ...(extracted.toolCalls.length > 0 ? { tool_calls: extracted.toolCalls } : {}),
          ...(extracted.toolResults.length > 0
            ? { observation: { results: extracted.toolResults } }
            : {})
        })
      }
    } else if (sender === "system" && fallbackText.trim().length > 0) {
      steps.push({
        step_id: steps.length + 1,
        timestamp: tsIso,
        source: "system",
        message: fallbackText
      })
    }
  }

  if (steps.length === 0) return null
  const isDesktopSession =
    typeof conv["sessionId"] === "string" ||
    typeof conv["localSessionId"] === "string" ||
    typeof conv["cliSessionId"] === "string"
  const sessionId =
    asNonEmptyString(conv["uuid"]) ??
    asNonEmptyString(conv["sessionId"]) ??
    asNonEmptyString(conv["localSessionId"]) ??
    asNonEmptyString(conv["id"]) ??
    fallbackId ??
    deriveDeterministicSessionId("claude_export", steps)
  const title = asNonEmptyString(conv["name"]) ?? asNonEmptyString(conv["title"])
  const cwd = asNonEmptyString(conv["cwd"]) ?? asNonEmptyString(conv["workingDirectory"])

  return buildCanonicalAtifFromSteps({
    source: "claude",
    sourceAgent: isDesktopSession ? "claude-desktop" : "claude-export",
    sessionId,
    title,
    cwd,
    agentName: isDesktopSession ? "claude-desktop" : "claude-ai",
    modelName,
    steps,
    startedAtMs,
    endedAtMs
  })
}

export const convertClaudeExportJsonToAtif = (rawText: string, nowMs: number): string | null => {
  const parsed = parseJsonSafe(rawText)
  if (isRecord(parsed)) {
    return convertClaudeExportObjectToAtif(parsed, nowMs)
  }
  if (Array.isArray(parsed)) {
    for (let i = 0; i < parsed.length; i += 1) {
      const item = parsed[i]
      if (!isRecord(item)) continue
      const converted = convertClaudeExportObjectToAtif(item, nowMs)
      if (converted) return converted
    }
  }
  return null
}

/**
 * Convert Hermes Agent JSONL (`~/.hermes/sessions/*.jsonl`, `~/.hermes/trajectories/*.jsonl`)
 * or OpenAI-compatible tool-call JSONL into canonical ATIF-v2.0.
 */
export const convertHermesJsonlToAtif = (rawText: string, nowMs: number): string | null => {
  const records = parseJsonlRecords(rawText)
  if (records.length === 0) return null

  // Support both per-message JSONL and single-line `{ session_id, messages: [...] }` trajectories
  const msgRecords: Array<Record<string, unknown>> = []
  let sessionId: string | undefined
  let title: string | undefined
  let cwd: string | undefined
  let modelName: string | undefined

  for (const r of records) {
    if (!sessionId) sessionId = asNonEmptyString(r["session_id"]) ?? asNonEmptyString(r["sessionId"])
    if (!title) title = asNonEmptyString(r["title"])
    if (!cwd) cwd = asNonEmptyString(r["cwd"]) ?? asNonEmptyString(r["workdir"])
    if (!modelName) modelName = asNonEmptyString(r["model"])
    if (Array.isArray(r["messages"])) {
      for (const m of r["messages"]) {
        if (isRecord(m)) msgRecords.push(m)
      }
    } else if (typeof r["role"] === "string") {
      msgRecords.push(r)
    } else if (isRecord(r["message"]) && typeof r["message"]["role"] === "string") {
      msgRecords.push({
        ...r["message"],
        timestamp: r["timestamp"] ?? r["created_at"] ?? r["message"]["timestamp"]
      })
    }
  }
  if (msgRecords.length === 0) return null

  const steps: Array<RawAtifStep> = []
  let startedAtMs = Number.POSITIVE_INFINITY
  let endedAtMs = 0

  for (let i = 0; i < msgRecords.length; i += 1) {
    const m = msgRecords[i]!
    const role = (asNonEmptyString(m["role"]) ?? "").toLowerCase()
    const tsMs = parseTimestampMs(
      m["timestamp"] ?? m["created_at"] ?? m["createdAt"],
      nowMs + i * 1000
    )
    if (tsMs < startedAtMs) startedAtMs = tsMs
    if (tsMs > endedAtMs) endedAtMs = tsMs
    const tsIso = isoFromMs(tsMs)

    const extracted = extractTextFromContentBlocks(m["content"])
    const thinking =
      asNonEmptyString(m["reasoning_content"]) ??
      asNonEmptyString(m["reasoning"]) ??
      extracted.thinking

    if (role === "system") {
      if (extracted.text.trim().length > 0) {
        steps.push({ step_id: steps.length + 1, timestamp: tsIso, source: "system", message: extracted.text })
      }
    } else if (role === "user") {
      if (extracted.text.trim().length > 0) {
        steps.push({ step_id: steps.length + 1, timestamp: tsIso, source: "user", message: extracted.text })
      }
    } else if (role === "assistant" || role === "model" || role === "agent") {
      const toolCalls: Array<RawAtifToolCall> = [...extracted.toolCalls]
      const rawCalls = Array.isArray(m["tool_calls"])
        ? m["tool_calls"]
        : Array.isArray(m["toolCalls"])
          ? m["toolCalls"]
          : []
      for (let t = 0; t < rawCalls.length; t += 1) {
        const tc = rawCalls[t]
        if (!isRecord(tc)) continue
        const fn = isRecord(tc["function"]) ? tc["function"] : tc
        const name = asNonEmptyString(fn["name"]) ?? asNonEmptyString(tc["name"])
        if (!name) continue
        const id =
          asNonEmptyString(tc["id"]) ??
          asNonEmptyString(tc["call_id"]) ??
          `hermes_call_${steps.length + 1}_${t + 1}`
        const args = parseToolArgsRecord(fn["arguments"] ?? tc["arguments"] ?? tc["input"])
        toolCalls.push({ tool_call_id: id, function_name: name, arguments: args })
      }
      const msgModel = asNonEmptyString(m["model"]) ?? modelName
      if (msgModel && !modelName) modelName = msgModel
      if (extracted.text.length > 0 || thinking.length > 0 || toolCalls.length > 0) {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          ...(msgModel ? { model_name: msgModel } : {}),
          message: extracted.text,
          ...(thinking.length > 0 ? { reasoning_content: thinking } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
        })
      }
    } else if (role === "tool") {
      const callId =
        asNonEmptyString(m["tool_call_id"]) ??
        asNonEmptyString(m["toolCallId"]) ??
        asNonEmptyString(m["call_id"])
      const outText =
        typeof m["content"] === "string" ? m["content"] : stringifyUnknown(m["content"])
      const isErr = m["is_error"] === true || m["isError"] === true
      const obs: RawAtifObservationResult = {
        ...(callId ? { source_call_id: callId } : {}),
        content: outText,
        ...(isErr ? { is_error: true } : {})
      }
      // Attach to most recent agent step (ideally matching callId)
      let attached = false
      for (let j = steps.length - 1; j >= 0; j -= 1) {
        const st = steps[j]!
        if (st.source !== "agent") continue
        if (!callId || st.tool_calls?.some((c) => c.tool_call_id === callId) || j === steps.length - 1) {
          const existing = st.observation?.results ?? []
          steps[j] = { ...st, observation: { results: [...existing, obs] } }
          attached = true
          break
        }
      }
      if (!attached && outText.length > 0) {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          message: "",
          observation: { results: [obs] }
        })
      }
    }
  }

  if (steps.length === 0) return null
  if (!Number.isFinite(startedAtMs)) startedAtMs = nowMs
  if (endedAtMs <= 0) endedAtMs = startedAtMs + steps.length * 1000

  return buildCanonicalAtifFromSteps({
    source: "custom",
    sourceAgent: "hermes",
    sessionId: sessionId ?? deriveDeterministicSessionId("hermes", steps),
    title,
    cwd,
    agentName: "hermes",
    modelName,
    steps,
    startedAtMs,
    endedAtMs
  })
}

/**
 * Convert Grok Build `~/.grok/sessions/<id>/updates.jsonl` into canonical ATIF-v2.0.
 */
export const convertGrokJsonlToAtif = (rawText: string, nowMs: number): string | null => {
  const records = parseJsonlRecords(rawText)
  if (records.length === 0) return null

  const steps: Array<RawAtifStep> = []
  let sessionId: string | undefined
  let cwd: string | undefined
  let modelName: string | undefined
  let startedAtMs = Number.POSITIVE_INFINITY
  let endedAtMs = 0

  for (let i = 0; i < records.length; i += 1) {
    const raw = records[i]!
    const env = isRecord(raw["update"]) ? raw["update"] : raw
    const kind = (
      asNonEmptyString(env["sessionUpdate"]) ??
      asNonEmptyString(env["type"]) ??
      asNonEmptyString(env["kind"]) ??
      ""
    ).toLowerCase()

    if (!sessionId) sessionId = asNonEmptyString(raw["session_id"]) ?? asNonEmptyString(raw["sessionId"])
    if (!cwd) cwd = asNonEmptyString(env["cwd"]) ?? asNonEmptyString(raw["cwd"])
    if (!modelName) modelName = asNonEmptyString(env["model"]) ?? asNonEmptyString(raw["model"])

    const tsMs = parseTimestampMs(raw["timestamp"] ?? env["timestamp"], nowMs + i * 1000)
    if (tsMs < startedAtMs) startedAtMs = tsMs
    if (tsMs > endedAtMs) endedAtMs = tsMs
    const tsIso = isoFromMs(tsMs)

    if (kind === "user_message" || kind === "user_message_chunk") {
      const text =
        asNonEmptyString(env["text"]) ??
        extractTextFromContentBlocks(env["content"]).text
      if (!text) continue
      const prev = steps[steps.length - 1]
      if (kind === "user_message_chunk" && prev?.source === "user") {
        steps[steps.length - 1] = { ...prev, message: `${prev.message}${text}` }
      } else {
        steps.push({ step_id: steps.length + 1, timestamp: tsIso, source: "user", message: text })
      }
    } else if (kind === "agent_thought" || kind === "agent_thought_chunk" || kind === "thinking") {
      const thought =
        asNonEmptyString(env["text"]) ??
        asNonEmptyString(env["thinking"]) ??
        extractTextFromContentBlocks(env["content"]).text
      if (!thought) continue
      const prev = steps[steps.length - 1]
      if (prev?.source === "agent" && (prev.tool_calls?.length ?? 0) === 0 && prev.message.length === 0) {
        steps[steps.length - 1] = {
          ...prev,
          reasoning_content: `${prev.reasoning_content ?? ""}${thought}`
        }
      } else {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          ...(modelName ? { model_name: modelName } : {}),
          message: "",
          reasoning_content: thought
        })
      }
    } else if (kind === "assistant_message" || kind === "agent_message" || kind === "agent_message_chunk") {
      const text =
        asNonEmptyString(env["text"]) ??
        extractTextFromContentBlocks(env["content"]).text
      if (!text) continue
      const prev = steps[steps.length - 1]
      if (prev?.source === "agent" && (prev.tool_calls?.length ?? 0) === 0) {
        steps[steps.length - 1] = { ...prev, message: `${prev.message}${text}` }
      } else {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          ...(modelName ? { model_name: modelName } : {}),
          message: text
        })
      }
    } else if (kind === "tool_call") {
      const callId =
        asNonEmptyString(env["toolCallId"]) ??
        asNonEmptyString(env["tool_call_id"]) ??
        asNonEmptyString(env["id"]) ??
        `grok_call_${steps.length + 1}`
      const name =
        asNonEmptyString(env["name"]) ??
        asNonEmptyString(env["toolName"]) ??
        asNonEmptyString(env["title"]) ??
        "tool"
      const args = parseToolArgsRecord(env["rawInput"] ?? env["arguments"] ?? env["input"])
      const tc: RawAtifToolCall = { tool_call_id: callId, function_name: name, arguments: args }
      const prev = steps[steps.length - 1]
      if (prev?.source === "agent" && (prev.observation?.results?.length ?? 0) === 0) {
        steps[steps.length - 1] = {
          ...prev,
          tool_calls: [...(prev.tool_calls ?? []), tc]
        }
      } else {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          ...(modelName ? { model_name: modelName } : {}),
          message: "",
          tool_calls: [tc]
        })
      }
    } else if (kind === "tool_call_update" || kind === "tool_result") {
      const callId =
        asNonEmptyString(env["toolCallId"]) ??
        asNonEmptyString(env["tool_call_id"]) ??
        asNonEmptyString(env["id"])
      const status = (asNonEmptyString(env["status"]) ?? "").toLowerCase()
      const rawOut = env["rawOutput"] ?? env["output"] ?? env["content"]
      const outText =
        typeof rawOut === "string"
          ? rawOut
          : rawOut !== undefined
            ? extractTextFromContentBlocks(rawOut).text || stringifyUnknown(rawOut)
            : ""
      if (outText.length === 0 && status !== "failed" && status !== "error") continue
      const isErr = status === "failed" || status === "error" || env["is_error"] === true
      const obs: RawAtifObservationResult = {
        ...(callId ? { source_call_id: callId } : {}),
        content: outText,
        ...(isErr ? { is_error: true } : {})
      }
      for (let j = steps.length - 1; j >= 0; j -= 1) {
        const st = steps[j]!
        if (st.source !== "agent") continue
        if (!callId || st.tool_calls?.some((c) => c.tool_call_id === callId) || j === steps.length - 1) {
          steps[j] = {
            ...st,
            observation: { results: [...(st.observation?.results ?? []), obs] }
          }
          break
        }
      }
    }
  }

  if (steps.length === 0) return null
  if (!Number.isFinite(startedAtMs)) startedAtMs = nowMs
  if (endedAtMs <= 0) endedAtMs = startedAtMs + steps.length * 1000

  return buildCanonicalAtifFromSteps({
    source: "custom",
    sourceAgent: "grok-build",
    sessionId: sessionId ?? deriveDeterministicSessionId("grok", steps),
    cwd,
    agentName: "grok-build",
    modelName,
    steps,
    startedAtMs,
    endedAtMs
  })
}

/**
 * Convert Gemini CLI `~/.gemini/tmp/<hash>/chats/session-*.json` into canonical ATIF-v2.0.
 */
export const convertGeminiCliJsonToAtif = (rawText: string, nowMs: number): string | null => {
  const parsed = parseJsonSafe(rawText)
  if (!isRecord(parsed) || !Array.isArray(parsed["messages"])) return null

  const steps: Array<RawAtifStep> = []
  let startedAtMs = parseTimestampMs(parsed["startTime"], nowMs)
  let endedAtMs = parseTimestampMs(parsed["lastUpdated"], startedAtMs)
  let modelName: string | undefined

  for (let i = 0; i < parsed["messages"].length; i += 1) {
    const m = parsed["messages"][i]
    if (!isRecord(m)) continue
    const type = (asNonEmptyString(m["type"]) ?? "").toLowerCase()
    const tsMs = parseTimestampMs(m["timestamp"], startedAtMs + i * 1000)
    if (tsMs < startedAtMs) startedAtMs = tsMs
    if (tsMs > endedAtMs) endedAtMs = tsMs
    const tsIso = isoFromMs(tsMs)

    const text =
      typeof m["content"] === "string"
        ? m["content"]
        : extractTextFromContentBlocks(m["content"]).text

    if (type === "user") {
      if (text.trim().length > 0) {
        steps.push({ step_id: steps.length + 1, timestamp: tsIso, source: "user", message: text })
      }
    } else if (type === "gemini" || type === "model" || type === "assistant") {
      const msgModel = asNonEmptyString(m["model"]) ?? modelName
      if (msgModel && !modelName) modelName = msgModel

      const thoughts: Array<string> = []
      if (Array.isArray(m["thoughts"])) {
        for (const th of m["thoughts"]) {
          if (typeof th === "string" && th.trim().length > 0) thoughts.push(th.trim())
          else if (isRecord(th)) {
            const s = asNonEmptyString(th["description"]) ?? asNonEmptyString(th["subject"]) ?? asNonEmptyString(th["text"])
            if (s) thoughts.push(s)
          }
        }
      }

      const toolCalls: Array<RawAtifToolCall> = []
      const obsResults: Array<RawAtifObservationResult> = []
      if (Array.isArray(m["toolCalls"])) {
        for (let t = 0; t < m["toolCalls"].length; t += 1) {
          const tc = m["toolCalls"][t]
          if (!isRecord(tc)) continue
          const name = asNonEmptyString(tc["name"])
          if (!name) continue
          const id = asNonEmptyString(tc["id"]) ?? `gemini_call_${i}_${t}`
          toolCalls.push({
            tool_call_id: id,
            function_name: name,
            arguments: parseToolArgsRecord(tc["args"] ?? tc["arguments"])
          })
          const status = (asNonEmptyString(tc["status"]) ?? "").toLowerCase()
          const failed = status === "error" || status === "failed"
          const rawRes = tc["result"] ?? tc["resultDisplay"]
          const outText =
            typeof rawRes === "string"
              ? rawRes
              : rawRes !== undefined
                ? stringifyUnknown(rawRes)
                : ""
          if (outText.length > 0 || failed) {
            obsResults.push({
              source_call_id: id,
              content: outText,
              ...(failed ? { is_error: true } : {})
            })
          }
        }
      }

      const tok = isRecord(m["tokens"]) ? m["tokens"] : null
      const metrics = tok
        ? {
            prompt_tokens: asFiniteNumber(tok["input"]),
            completion_tokens: asFiniteNumber(tok["output"]),
            cached_tokens: asFiniteNumber(tok["cached"]),
            reasoning_tokens: asFiniteNumber(tok["thoughts"])
          }
        : undefined

      if (text.length > 0 || thoughts.length > 0 || toolCalls.length > 0) {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          ...(msgModel ? { model_name: msgModel } : {}),
          message: text,
          ...(thoughts.length > 0 ? { reasoning_content: thoughts.join("\n") } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          ...(obsResults.length > 0 ? { observation: { results: obsResults } } : {}),
          ...(metrics ? { metrics } : {})
        })
      }
    }
  }

  if (steps.length === 0) return null
  return buildCanonicalAtifFromSteps({
    source: "custom",
    sourceAgent: "gemini-cli",
    sessionId: asNonEmptyString(parsed["sessionId"]) ?? deriveDeterministicSessionId("gemini", steps),
    agentName: "gemini-cli",
    modelName,
    steps,
    startedAtMs,
    endedAtMs
  })
}

/**
 * Convert Cursor `~/.cursor/projects/.../agent-transcripts/*.jsonl` or composer JSON to ATIF-v2.0.
 */
export const convertCursorTranscriptToAtif = (rawText: string, nowMs: number): string | null => {
  const whole = parseJsonSafe(rawText)
  let rawEntries: Array<Record<string, unknown>> = []
  let sessionId: string | undefined
  let title: string | undefined

  if (isRecord(whole)) {
    sessionId = asNonEmptyString(whole["composerId"]) ?? asNonEmptyString(whole["id"])
    title = asNonEmptyString(whole["name"]) ?? asNonEmptyString(whole["title"])
    const arr = Array.isArray(whole["conversation"])
      ? whole["conversation"]
      : Array.isArray(whole["bubbles"])
        ? whole["bubbles"]
        : []
    rawEntries = arr.filter(isRecord)
  } else {
    rawEntries = parseJsonlRecords(rawText)
  }
  if (rawEntries.length === 0) return null

  const steps: Array<RawAtifStep> = []
  let startedAtMs = Number.POSITIVE_INFINITY
  let endedAtMs = 0

  for (let i = 0; i < rawEntries.length; i += 1) {
    const r = rawEntries[i]!
    const roleRaw = (
      asNonEmptyString(r["role"]) ??
      (r["type"] === 1 ? "user" : r["type"] === 2 ? "assistant" : asNonEmptyString(r["type"])) ??
      ""
    ).toLowerCase()
    const tsMs = parseTimestampMs(r["timestamp"] ?? r["createdAt"], nowMs + i * 1000)
    if (tsMs < startedAtMs) startedAtMs = tsMs
    if (tsMs > endedAtMs) endedAtMs = tsMs
    const tsIso = isoFromMs(tsMs)

    const msgObj = isRecord(r["message"]) ? r["message"] : r
    const extracted =
      msgObj["content"] !== undefined
        ? extractTextFromContentBlocks(msgObj["content"])
        : {
            text: typeof r["text"] === "string" ? r["text"] : "",
            thinking: typeof r["thinking"] === "string" ? r["thinking"] : "",
            toolCalls: [] as Array<RawAtifToolCall>,
            toolResults: [] as Array<RawAtifObservationResult>
          }

    if (roleRaw === "user" || roleRaw === "human") {
      if (extracted.toolResults.length > 0 && steps.length > 0 && steps[steps.length - 1]!.source === "agent") {
        const prev = steps[steps.length - 1]!
        steps[steps.length - 1] = {
          ...prev,
          observation: { results: [...(prev.observation?.results ?? []), ...extracted.toolResults] }
        }
      }
      if (extracted.text.trim().length > 0) {
        steps.push({ step_id: steps.length + 1, timestamp: tsIso, source: "user", message: extracted.text })
      }
    } else if (roleRaw === "assistant" || roleRaw === "agent" || roleRaw === "ai") {
      if (
        extracted.text.length > 0 ||
        extracted.thinking.length > 0 ||
        extracted.toolCalls.length > 0 ||
        extracted.toolResults.length > 0
      ) {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          message: extracted.text,
          ...(extracted.thinking.length > 0 ? { reasoning_content: extracted.thinking } : {}),
          ...(extracted.toolCalls.length > 0 ? { tool_calls: extracted.toolCalls } : {}),
          ...(extracted.toolResults.length > 0
            ? { observation: { results: extracted.toolResults } }
            : {})
        })
      }
    }
  }

  if (steps.length === 0) return null
  if (!Number.isFinite(startedAtMs)) startedAtMs = nowMs
  if (endedAtMs <= 0) endedAtMs = startedAtMs + steps.length * 1000

  return buildCanonicalAtifFromSteps({
    source: "custom",
    sourceAgent: "cursor",
    sessionId: sessionId ?? deriveDeterministicSessionId("cursor", steps),
    title,
    agentName: "cursor",
    steps,
    startedAtMs,
    endedAtMs
  })
}

/**
 * Convert Cline / Roo Code `api_conversation_history.json` (Anthropic message array with tool_use/tool_result) to ATIF-v2.0.
 */
export const convertClineJsonToAtif = (rawText: string, nowMs: number): string | null => {
  const parsed = parseJsonSafe(rawText)
  if (!Array.isArray(parsed) || parsed.length === 0) return null

  const steps: Array<RawAtifStep> = []
  let startedAtMs = nowMs
  let endedAtMs = nowMs

  for (let i = 0; i < parsed.length; i += 1) {
    const m = parsed[i]
    if (!isRecord(m)) continue
    const role = (asNonEmptyString(m["role"]) ?? "").toLowerCase()
    const tsMs = parseTimestampMs(m["ts"] ?? m["timestamp"], nowMs + i * 1000)
    if (tsMs < startedAtMs) startedAtMs = tsMs
    if (tsMs > endedAtMs) endedAtMs = tsMs
    const tsIso = isoFromMs(tsMs)

    const extracted = extractTextFromContentBlocks(m["content"])
    if (role === "user") {
      if (extracted.toolResults.length > 0 && steps.length > 0 && steps[steps.length - 1]!.source === "agent") {
        const prev = steps[steps.length - 1]!
        steps[steps.length - 1] = {
          ...prev,
          observation: { results: [...(prev.observation?.results ?? []), ...extracted.toolResults] }
        }
      }
      if (extracted.text.trim().length > 0) {
        steps.push({ step_id: steps.length + 1, timestamp: tsIso, source: "user", message: extracted.text })
      }
    } else if (role === "assistant" || role === "agent") {
      if (extracted.text.length > 0 || extracted.thinking.length > 0 || extracted.toolCalls.length > 0) {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          message: extracted.text,
          ...(extracted.thinking.length > 0 ? { reasoning_content: extracted.thinking } : {}),
          ...(extracted.toolCalls.length > 0 ? { tool_calls: extracted.toolCalls } : {})
        })
      }
    }
  }

  if (steps.length === 0) return null
  return buildCanonicalAtifFromSteps({
    source: "custom",
    sourceAgent: "cline",
    sessionId: deriveDeterministicSessionId("cline", steps),
    agentName: "cline",
    steps,
    startedAtMs,
    endedAtMs
  })
}

/**
 * Split multi-conversation export archives (ChatGPT `conversations.json` array or
 * Claude.ai `conversations.json` array) into individual convertible conversation payloads.
 */
export const splitMultiConversationExport = (rawText: string): ReadonlyArray<SplitConversationEntry> => {
  const parsed = parseJsonSafe(rawText.trim())
  if (!Array.isArray(parsed) || parsed.length === 0) return []

  const first = parsed.find(isRecord)
  if (!first) return []

  if (isRecord(first["mapping"])) {
    const out: Array<SplitConversationEntry> = []
    for (let i = 0; i < parsed.length; i += 1) {
      const item = parsed[i]
      if (!isRecord(item) || !isRecord(item["mapping"])) continue
      const id =
        asNonEmptyString(item["conversation_id"]) ??
        asNonEmptyString(item["id"]) ??
        `chatgpt_conv_${i + 1}`
      out.push({
        id,
        title: asNonEmptyString(item["title"]),
        detectedFormat: "chatgpt_json",
        rawText: JSON.stringify(item)
      })
    }
    return out
  }

  if (Array.isArray(first["chat_messages"])) {
    const out: Array<SplitConversationEntry> = []
    for (let i = 0; i < parsed.length; i += 1) {
      const item = parsed[i]
      if (!isRecord(item) || !Array.isArray(item["chat_messages"])) continue
      const id =
        asNonEmptyString(item["uuid"]) ??
        asNonEmptyString(item["id"]) ??
        `claude_conv_${i + 1}`
      out.push({
        id,
        title: asNonEmptyString(item["name"]) ?? asNonEmptyString(item["title"]),
        detectedFormat: "claude_export_json",
        rawText: JSON.stringify(item)
      })
    }
    return out
  }

  return []
}

export const defaultSourceForForeignFormat = (format: DetectedImportFormat): AtifTraceSource => {
  switch (format) {
    case "claude_jsonl":
    case "claude_export_json":
      return "claude"
    case "codex_jsonl":
      return "codex"
    case "antigravity_jsonl":
      return "antigravity"
    case "openagents_json":
      return "openagents"
    default:
      return "custom"
  }
}
