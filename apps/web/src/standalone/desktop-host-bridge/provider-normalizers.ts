// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: provider-normalizers, #14322).
import type http from "node:http"
import {
  sanitizeCapabilityProvenanceList,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import type { UnknownRecord } from "./bridge-types.ts"
import { redactDesktopSecrets } from "./constants-and-env.ts"
import {
  asDesktopRec,
  classifyDesktopUsageLimit,
  normalizeDesktopEpochMs,
  type DesktopProviderCredential,
  type DesktopUsageLimitInfo
} from "./provider-security-context.ts"

export type DesktopTurnUsageMetrics = {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly reasoning: number
  readonly ttftMs: number
  readonly decodeMs: number
}

export type DesktopTurnEvent =
  | {
      readonly kind: "thinking_delta"
      readonly text: string
      readonly createdAtMs: number
    }
  | {
      readonly kind: "text_delta"
      readonly text: string
      readonly createdAtMs: number
    }
  | {
      readonly kind: "tool_call"
      readonly toolId: string
      readonly toolName: string
      readonly toolArgs: string
      readonly createdAtMs: number
    }
  | {
      readonly kind: "tool_progress"
      readonly toolId?: string
      readonly toolName?: string
      readonly toolArgs?: string
      readonly ticket?: number
      readonly createdAtMs: number
    }
  | {
      readonly kind: "tool_result"
      readonly toolId?: string
      readonly toolName?: string
      readonly toolArgs?: string
      readonly text: string
      readonly diff?: string
      readonly failed?: boolean
      readonly stopReason?: string
      readonly createdAtMs: number
    }
  | {
      readonly kind: "approval"
      readonly approvalStatus: "requested" | "approved" | "denied"
      readonly ticket: number
      readonly question?: boolean
      readonly text: string
      readonly toolName?: string
      readonly toolArgs?: string
      readonly options?: Array<string>
      readonly createdAtMs: number
    }
  | {
      readonly kind: "usage"
      readonly usage: DesktopTurnUsageMetrics
      readonly createdAtMs: number
    }
  | {
      readonly kind: "completed"
      readonly text: string
      readonly stopReason?: string
      readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
      readonly createdAtMs: number
    }
  | {
      readonly kind: "cancelled"
      readonly text: string
      readonly stopReason?: string
      readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
      readonly createdAtMs: number
    }
  | {
      readonly kind: "failed"
      readonly text: string
      readonly failed?: boolean
      readonly stopReason?: string
      readonly resetAtMs?: number
      readonly usageLimit?: DesktopUsageLimitInfo
      readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
      readonly createdAtMs: number
    }

export interface DesktopTerminalSettler {
  observe(ev: DesktopTurnEvent): Array<DesktopTurnEvent>
  settleOnAbort(reason: string, message?: string, nowMs?: number): Array<DesktopTurnEvent>
  isSettled: () => boolean
}

export interface DesktopNormalizerOptions {
  readonly provider?: string | undefined
  readonly providerAccountId?: string | undefined
}

export interface DesktopClaudeNormalizer {
  resolveControlRequestId: (ticket: number) => string | undefined
  push(frame: unknown): Array<DesktopTurnEvent>
}

export interface DesktopCodexApprovalRequest {
  readonly rpcId: string | number
  readonly method: string
}

export interface DesktopCodexNormalizer {
  resolveApprovalRequest: (ticket: number) => DesktopCodexApprovalRequest | undefined
  push(msg: unknown): Array<DesktopTurnEvent>
}

export interface DesktopAcpPermissionOption {
  readonly optionId: string
  readonly kind: string
  readonly name: string
}

export interface DesktopAcpPermissionRequest {
  readonly rpcId: string | number
  readonly options: Array<DesktopAcpPermissionOption>
}

export interface DesktopAcpNormalizer {
  resolvePermissionRequest: (ticket: number) => DesktopAcpPermissionRequest | undefined
  push(msg: unknown): Array<DesktopTurnEvent>
}

export type DesktopFetchLike = (url: string, init?: RequestInit) => Promise<Response>

export const createDesktopTerminalSettler = (): DesktopTerminalSettler => {
  const openTools = new Map<string, { toolId: string; toolName: string; toolArgs: string }>()
  const pendingApprovals = new Map<number, { ticket: number; command: string; question: boolean }>()
  let settled = false

  const flush = (reason: string, nowMs: number): Array<DesktopTurnEvent> => {
    const out: Array<DesktopTurnEvent> = []
    for (const appr of pendingApprovals.values()) {
      out.push({
        kind: "approval",
        approvalStatus: "denied",
        ticket: appr.ticket,
        text: `Settled on turn termination (${reason})`,
        toolArgs: appr.command,
        question: appr.question,
        createdAtMs: nowMs
      })
    }
    pendingApprovals.clear()
    for (const tool of openTools.values()) {
      out.push({
        kind: "tool_result",
        toolId: tool.toolId,
        toolName: tool.toolName,
        toolArgs: tool.toolArgs,
        text: "Interrupted before completion",
        failed: true,
        stopReason: reason,
        createdAtMs: nowMs
      })
    }
    openTools.clear()
    return out
  }

  return {
    observe(ev: DesktopTurnEvent): Array<DesktopTurnEvent> {
      if (settled) return []
      const nowMs = ev.createdAtMs || Date.now()
      if (ev.kind === "tool_call" || ev.kind === "tool_progress") {
        const key = ev.toolId || `${ev.toolName || "Bash"}\0${ev.toolArgs || ""}`
        if (!openTools.has(key)) {
          openTools.set(key, {
            toolId: ev.toolId || `local-tool-${openTools.size + 1}`,
            toolName: ev.toolName || "Bash",
            toolArgs: ev.toolArgs || ""
          })
        }
        return [ev]
      }
      if (ev.kind === "tool_result") {
        const directKey = ev.toolId || `${ev.toolName || "Bash"}\0${ev.toolArgs || ""}`
        if (!openTools.delete(directKey)) {
          const fallbackName = ev.toolName || "Bash"
          const fallbackArgs = ev.toolArgs || ""
          for (const [k, v] of openTools.entries()) {
            if (
              (ev.toolId && v.toolId === ev.toolId) ||
              (v.toolName === fallbackName && v.toolArgs === fallbackArgs)
            ) {
              openTools.delete(k)
              break
            }
          }
        }
        return [ev]
      }
      if (ev.kind === "approval") {
        const ticket = ev.ticket || 0
        if (ev.approvalStatus === "requested") {
          pendingApprovals.set(ticket, {
            ticket,
            command: ev.toolArgs || "",
            question: ev.question === true
          })
        } else {
          pendingApprovals.delete(ticket)
        }
        return [ev]
      }
      if (ev.kind === "completed" || ev.kind === "failed" || ev.kind === "cancelled") {
        const pre = flush(ev.stopReason || ev.kind, nowMs)
        settled = true
        return [...pre, ev]
      }
      return [ev]
    },
    settleOnAbort(reason: string, message = "", nowMs = Date.now()): Array<DesktopTurnEvent> {
      if (settled) return []
      const pre = flush(reason, nowMs)
      settled = true
      const safeMsg = redactDesktopSecrets(message || "")
      const terminal: DesktopTurnEvent =
        reason === "stopped" || reason === "cancelled"
          ? { kind: "cancelled", text: safeMsg, stopReason: reason, createdAtMs: nowMs }
          : {
              kind: "failed",
              text: safeMsg || `Terminated (${reason})`,
              failed: true,
              stopReason: reason,
              createdAtMs: nowMs
            }
      return [...pre, terminal]
    },
    isSettled: () => settled
  }
}

const parseDesktopCapabilityProvenance = (
  raw: unknown
): ReadonlyArray<CapabilityProvenanceItem> | undefined =>
  Array.isArray(raw)
    ? sanitizeCapabilityProvenanceList(raw as ReadonlyArray<CapabilityProvenanceItem>)
    : undefined

export const normalizeDesktopOaWorkerLine = (
  rawLine: unknown,
  { provider = "openagents", providerAccountId = "" }: DesktopNormalizerOptions = {}
): Array<DesktopTurnEvent> => {
  const trimmed = String(rawLine || "").trim()
  if (!trimmed.startsWith("{")) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return []
  }
  const obj = asDesktopRec(parsed)
  if (!obj) return []
  const nowMs = Date.now()
  switch (obj.kind) {
    case "thought":
      return [{ kind: "thinking_delta", text: String(obj.text || ""), createdAtMs: nowMs }]
    case "reply":
      return [{ kind: "text_delta", text: String(obj.text || ""), createdAtMs: nowMs }]
    case "ask":
      return [
        {
          kind: "tool_progress",
          toolName: "Bash",
          toolArgs: String(obj.command || ""),
          ticket: Number(obj.ticket) || 0,
          createdAtMs: nowMs
        }
      ]
    case "command":
      return [
        {
          kind: "tool_result",
          toolName: "Bash",
          toolArgs: String(obj.command || ""),
          text: String(obj.output || ""),
          failed: (Number(obj.exit) || 0) !== 0 || obj.timed_out === true,
          stopReason: obj.timed_out === true ? "timeout" : String(Number(obj.exit) || 0),
          createdAtMs: nowMs
        }
      ]
    case "view":
      return [
        {
          kind: "tool_result",
          toolName: "Read",
          toolArgs: String(obj.path || ""),
          text: "",
          failed: obj.found !== true,
          createdAtMs: nowMs
        }
      ]
    case "permit":
      return [
        {
          kind: "approval",
          approvalStatus: "requested",
          ticket: Number(obj.ticket) || 0,
          question: obj.question === true,
          text: String(obj.title || ""),
          toolArgs: String(obj.command || ""),
          options: Array.isArray(obj.options)
            ? obj.options.map((o: unknown) => {
                if (typeof o === "string") return o
                const rec = asDesktopRec(o)
                return String(rec?.label || rec?.id || "")
              })
            : [],
          createdAtMs: nowMs
        }
      ]
    case "stats":
      return [
        {
          kind: "usage",
          usage: {
            input: Number(obj.input_tokens) || 0,
            output: Number(obj.output_tokens || obj.outputTokens) || 0,
            cacheRead: Number(obj.cache_read_tokens) || 0,
            cacheWrite: Number(obj.cache_write_tokens) || 0,
            reasoning: Number(obj.reasoning_tokens) || 0,
            ttftMs: Number(obj.ttft_ms || obj.ttftMs) || 0,
            decodeMs: Number(obj.decode_ms || obj.decodeMs) || 0
          },
          createdAtMs: nowMs
        }
      ]
    case "ended": {
      const ending = String(obj.ending || "finished")
      const text = String(obj.text || "")
      const capabilityProvenance = parseDesktopCapabilityProvenance(
        obj.capabilityProvenance ?? obj.capability_provenance
      )
      const provField = capabilityProvenance !== undefined ? { capabilityProvenance } : {}
      if (ending === "stopped" || ending === "cancelled") {
        return [{ kind: "cancelled", text, stopReason: ending, ...provField, createdAtMs: nowMs }]
      }
      const isLimitOrErrorEnding =
        ending === "usage_limit" ||
        ending === "no_capacity" ||
        ending === "failed" ||
        ending === "bad_replies" ||
        obj.usageLimit !== undefined
      if (isLimitOrErrorEnding) {
        const limit = classifyDesktopUsageLimit({
          provider: provider === "openagents" ? "unknown" : provider,
          providerAccountId,
          ending,
          text,
          body: obj.usageLimit || obj,
          cachedResetAtMs:
            typeof obj.resetAtMs === "number"
              ? obj.resetAtMs
              : typeof obj.reset_at_ms === "number"
                ? obj.reset_at_ms
                : undefined,
          nowMs
        })
        if (limit) {
          return [
            {
              kind: "failed",
              text: limit.message,
              failed: true,
              stopReason: "usage_limit",
              ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {}),
              usageLimit: limit,
              ...provField,
              createdAtMs: nowMs
            }
          ]
        }
      }
      if (ending === "failed" || ending === "bad_replies" || ending === "no_capacity") {
        return [
          {
            kind: "failed",
            text,
            failed: true,
            stopReason: ending,
            ...provField,
            createdAtMs: nowMs
          }
        ]
      }
      return [{ kind: "completed", text, stopReason: ending, ...provField, createdAtMs: nowMs }]
    }
    default:
      return []
  }
}

export const createDesktopClaudeNormalizer = ({
  provider = "anthropic",
  providerAccountId = ""
}: DesktopNormalizerOptions = {}): DesktopClaudeNormalizer => {
  let nextTicket = 1
  const requestIdByTicket = new Map<number, string>()
  const toolNameById = new Map<string, string>()
  const emittedTextIds = new Set<string>()
  let sawTextDelta = false
  let cachedResetAtMs: number | undefined

  return {
    resolveControlRequestId: (ticket: number) => requestIdByTicket.get(ticket),
    push(frame: unknown): Array<DesktopTurnEvent> {
      const obj = asDesktopRec(frame)
      if (!obj) return []
      const nowMs = Date.now()
      const type = typeof obj.type === "string" ? obj.type : ""

      if (type === "stream_event") {
        // Ignore subagent stream events
        if (obj.parent_tool_use_id !== undefined && obj.parent_tool_use_id !== null) return []
        const ev = asDesktopRec(obj.event)
        if (!ev) return []
        if (ev.type === "content_block_delta") {
          const d = asDesktopRec(ev.delta)
          if (!d) return []
          if (d.type === "thinking_delta" && typeof d.thinking === "string" && d.thinking) {
            return [{ kind: "thinking_delta", text: d.thinking, createdAtMs: nowMs }]
          }
          if (d.type === "text_delta" && typeof d.text === "string" && d.text) {
            sawTextDelta = true
            return [{ kind: "text_delta", text: d.text, createdAtMs: nowMs }]
          }
        }
        return []
      }

      if (type === "control_request") {
        const ticket = nextTicket++
        const requestId =
          typeof obj.request_id === "string" && obj.request_id ? obj.request_id : `req_${ticket}`
        requestIdByTicket.set(ticket, requestId)
        const req = asDesktopRec(obj.request) || {}
        const toolName = typeof req.tool_name === "string" ? req.tool_name : "Tool"
        const input = asDesktopRec(req.input) || {}
        const cmd =
          typeof input.command === "string"
            ? input.command
            : typeof input.file_path === "string"
              ? input.file_path
              : JSON.stringify(input)
        return [
          {
            kind: "approval",
            approvalStatus: "requested",
            ticket,
            question: req.subtype === "ask_user_question" || toolName === "AskUserQuestion",
            text: typeof req.title === "string" ? req.title : `Approve ${toolName}`,
            toolName,
            toolArgs: cmd,
            options: ["allow_once", "allow_session", "deny"],
            createdAtMs: nowMs
          }
        ]
      }

      if (type === "rate_limit_event") {
        const info = asDesktopRec(obj.rate_limit_info) || {}
        const resetsAt = info.resetsAt ?? info.resets_at
        if (typeof resetsAt === "number" && resetsAt > 0)
          cachedResetAtMs = normalizeDesktopEpochMs(resetsAt)
        const limit = classifyDesktopUsageLimit({
          provider,
          providerAccountId,
          body: obj,
          cachedResetAtMs,
          nowMs
        })
        if (limit && info.status === "rejected") {
          return [
            {
              kind: "failed",
              text: limit.message,
              failed: true,
              stopReason: "usage_limit",
              ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {}),
              usageLimit: limit,
              createdAtMs: nowMs
            }
          ]
        }
        return []
      }

      const msgObj = asDesktopRec(obj.message)
      if (type === "assistant" && msgObj && Array.isArray(msgObj.content)) {
        const msgId = typeof msgObj.id === "string" ? msgObj.id : ""
        const out: Array<DesktopTurnEvent> = []
        for (const rawB of msgObj.content) {
          const b = asDesktopRec(rawB)
          if (!b) continue
          if (b.type === "tool_use") {
            const toolId = typeof b.id === "string" && b.id ? b.id : `claude-tool-${nextTicket++}`
            const toolName = typeof b.name === "string" && b.name ? b.name : "Bash"
            toolNameById.set(toolId, toolName)
            const inp = asDesktopRec(b.input) || {}
            out.push({
              kind: "tool_call",
              toolId,
              toolName,
              toolArgs:
                typeof inp.command === "string"
                  ? inp.command
                  : typeof inp.file_path === "string"
                    ? inp.file_path
                    : JSON.stringify(inp),
              createdAtMs: nowMs
            })
          } else if (b.type === "text" && typeof b.text === "string" && b.text && !sawTextDelta) {
            if (!msgId || !emittedTextIds.has(msgId)) {
              if (msgId) emittedTextIds.add(msgId)
              out.push({ kind: "text_delta", text: b.text, createdAtMs: nowMs })
            }
          }
        }
        return out
      }

      if (type === "user" && msgObj && Array.isArray(msgObj.content)) {
        const out: Array<DesktopTurnEvent> = []
        for (const rawB of msgObj.content) {
          const b = asDesktopRec(rawB)
          if (!b || b.type !== "tool_result") continue
          const toolId = typeof b.tool_use_id === "string" ? b.tool_use_id : "tool"
          out.push({
            kind: "tool_result",
            toolId,
            toolName: toolNameById.get(toolId) || "Bash",
            text: typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? ""),
            failed: b.is_error === true,
            createdAtMs: nowMs
          })
        }
        return out
      }

      if (type === "result") {
        const out: Array<DesktopTurnEvent> = []
        const usage = asDesktopRec(obj.usage)
        if (usage) {
          out.push({
            kind: "usage",
            usage: {
              input: Number(usage.input_tokens) || 0,
              output: Number(usage.output_tokens) || 0,
              cacheRead: Number(usage.cache_read_input_tokens) || 0,
              cacheWrite: Number(usage.cache_creation_input_tokens) || 0,
              reasoning: 0,
              ttftMs: 0,
              decodeMs: Number(obj.duration_ms) || 0
            },
            createdAtMs: nowMs
          })
        }
        const isErr =
          obj.is_error === true || (typeof obj.subtype === "string" && obj.subtype !== "success")
        if (isErr) {
          const limit = classifyDesktopUsageLimit({
            provider,
            providerAccountId,
            body: obj,
            text: typeof obj.result === "string" ? obj.result : String(obj.subtype || ""),
            cachedResetAtMs,
            nowMs
          })
          if (limit) {
            out.push({
              kind: "failed",
              text: limit.message,
              failed: true,
              stopReason: "usage_limit",
              ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {}),
              usageLimit: limit,
              createdAtMs: nowMs
            })
            return out
          }
          out.push({
            kind: "failed",
            text: redactDesktopSecrets(String(obj.result || obj.subtype || "Claude Code failed")),
            failed: true,
            stopReason: String(obj.subtype || "failed"),
            createdAtMs: nowMs
          })
          return out
        }
        out.push({
          kind: "completed",
          text: typeof obj.result === "string" ? obj.result : "",
          stopReason: "finished",
          createdAtMs: nowMs
        })
        return out
      }
      return []
    }
  }
}

const DESKTOP_CODEX_APPROVAL_METHODS = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/fileRead/requestApproval",
  "item/mcpToolCall/requestApproval",
  "item/tool/requestUserInput",
  "applyPatchApproval"
])

export const createDesktopCodexNormalizer = ({
  provider = "openai",
  providerAccountId = ""
}: DesktopNormalizerOptions = {}): DesktopCodexNormalizer => {
  let nextTicket = 1
  const approvalByTicket = new Map<number, DesktopCodexApprovalRequest>()
  const itemToolById = new Map<string, { toolName: string; toolArgs: string }>()
  let cachedResetAtMs: number | undefined

  return {
    resolveApprovalRequest: (ticket: number) => approvalByTicket.get(ticket),
    push(msg: unknown): Array<DesktopTurnEvent> {
      const obj = asDesktopRec(msg)
      if (!obj) return []
      const nowMs = Date.now()
      const method = typeof obj.method === "string" ? obj.method : ""
      const params = asDesktopRec(obj.params) || {}

      if (DESKTOP_CODEX_APPROVAL_METHODS.has(method)) {
        const ticket = nextTicket++
        const rpcId = typeof obj.id === "string" || typeof obj.id === "number" ? obj.id : ticket
        approvalByTicket.set(ticket, { rpcId, method })
        const isQuestion = method === "item/tool/requestUserInput"
        const rawCmd = Array.isArray(params.command)
          ? params.command.join(" ")
          : typeof params.command === "string"
            ? params.command
            : typeof params.path === "string"
              ? params.path
              : typeof params.prompt === "string"
                ? params.prompt
                : JSON.stringify(params)
        return [
          {
            kind: "approval",
            approvalStatus: "requested",
            ticket,
            question: isQuestion,
            text:
              typeof params.reason === "string"
                ? params.reason
                : typeof params.question === "string"
                  ? params.question
                  : method,
            toolArgs: rawCmd,
            options: isQuestion ? [] : ["allow_once", "allow_session", "deny"],
            createdAtMs: nowMs
          }
        ]
      }

      if (method === "account/rateLimits/updated") {
        const rl = asDesktopRec(params.rateLimits) || params
        const primary = asDesktopRec(rl.primary) || rl
        const resetsAt = primary.resetsAt ?? primary.resets_at
        if (typeof resetsAt === "number" && resetsAt > 0)
          cachedResetAtMs = normalizeDesktopEpochMs(resetsAt)
        return []
      }

      if (method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") {
        return typeof params.delta === "string" && params.delta
          ? [{ kind: "thinking_delta", text: params.delta, createdAtMs: nowMs }]
          : []
      }
      if (method === "item/agentMessage/delta") {
        return typeof params.delta === "string" && params.delta
          ? [{ kind: "text_delta", text: params.delta, createdAtMs: nowMs }]
          : []
      }
      const startedItem = method === "item/started" ? asDesktopRec(params.item) : null
      if (startedItem) {
        const item = startedItem
        const toolId =
          typeof item.id === "string" && item.id ? item.id : `codex-tool-${nextTicket++}`
        const toolName =
          item.type === "fileChange"
            ? "Edit"
            : item.type === "mcpToolCall"
              ? String(item.tool || "MCP")
              : "Bash"
        const toolArgs = Array.isArray(item.command)
          ? item.command.join(" ")
          : typeof item.command === "string"
            ? item.command
            : typeof item.path === "string"
              ? item.path
              : ""
        itemToolById.set(toolId, { toolName, toolArgs })
        return [{ kind: "tool_call", toolId, toolName, toolArgs, createdAtMs: nowMs }]
      }
      const completedItem = method === "item/completed" ? asDesktopRec(params.item) : null
      if (completedItem) {
        const item = completedItem
        const toolId = typeof item.id === "string" && item.id ? item.id : "codex-tool"
        const meta = itemToolById.get(toolId) || {
          toolName: item.type === "fileChange" ? "Edit" : "Bash",
          toolArgs: ""
        }
        return [
          {
            kind: "tool_result",
            toolId,
            toolName: meta.toolName,
            toolArgs: meta.toolArgs,
            text: String(item.aggregatedOutput || item.output || ""),
            ...(typeof item.diff === "string" && item.diff ? { diff: item.diff } : {}),
            failed: (Number(item.exitCode) || 0) !== 0 || item.status === "failed",
            createdAtMs: nowMs
          }
        ]
      }
      if (method === "thread/tokenUsage/updated") {
        const u = asDesktopRec(params.tokenUsage) || asDesktopRec(params.usage) || params
        return [
          {
            kind: "usage",
            usage: {
              input: Number(u.inputTokens || u.input_tokens) || 0,
              output: Number(u.outputTokens || u.output_tokens) || 0,
              cacheRead: Number(u.cachedInputTokens || u.cache_read_input_tokens) || 0,
              cacheWrite: 0,
              reasoning: Number(u.reasoningOutputTokens || u.reasoning_tokens) || 0,
              ttftMs: 0,
              decodeMs: 0
            },
            createdAtMs: nowMs
          }
        ]
      }
      if (method === "error") {
        const limit = classifyDesktopUsageLimit({
          provider,
          providerAccountId,
          body: params,
          text: typeof params.message === "string" ? params.message : "",
          cachedResetAtMs,
          nowMs
        })
        if (limit) {
          return [
            {
              kind: "failed",
              text: limit.message,
              failed: true,
              stopReason: "usage_limit",
              ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {}),
              usageLimit: limit,
              createdAtMs: nowMs
            }
          ]
        }
        return [
          {
            kind: "failed",
            text: redactDesktopSecrets(String(params.message || "Codex error")),
            failed: true,
            stopReason: "failed",
            createdAtMs: nowMs
          }
        ]
      }
      if (method === "turn/completed") {
        const turn = asDesktopRec(params.turn) || params
        const st = String(turn.status || "completed")
        if (st === "interrupted" || st === "cancelled") {
          return [{ kind: "cancelled", text: "", stopReason: st, createdAtMs: nowMs }]
        }
        if (st === "failed") {
          const errObj = asDesktopRec(turn.error) || {}
          const limit = classifyDesktopUsageLimit({
            provider,
            providerAccountId,
            body: errObj,
            text: typeof errObj.message === "string" ? errObj.message : "",
            cachedResetAtMs,
            nowMs
          })
          if (limit) {
            return [
              {
                kind: "failed",
                text: limit.message,
                failed: true,
                stopReason: "usage_limit",
                ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {}),
                usageLimit: limit,
                createdAtMs: nowMs
              }
            ]
          }
          return [
            {
              kind: "failed",
              text: redactDesktopSecrets(String(errObj.message || "Codex turn failed")),
              failed: true,
              stopReason: "failed",
              createdAtMs: nowMs
            }
          ]
        }
        return [
          {
            kind: "completed",
            text: typeof turn.finalMessage === "string" ? turn.finalMessage : "",
            stopReason: "finished",
            createdAtMs: nowMs
          }
        ]
      }
      return []
    }
  }
}

export const createDesktopAcpNormalizer = (
  harness: string,
  { provider = "google", providerAccountId = "" }: DesktopNormalizerOptions = {}
): DesktopAcpNormalizer => {
  let nextTicket = 1
  const permissionByTicket = new Map<number, DesktopAcpPermissionRequest>()
  const toolMetaById = new Map<string, { toolName: string; toolArgs: string }>()

  return {
    resolvePermissionRequest: (ticket: number) => permissionByTicket.get(ticket),
    push(msg: unknown): Array<DesktopTurnEvent> {
      const obj = asDesktopRec(msg)
      if (!obj) return []
      const nowMs = Date.now()
      const method = typeof obj.method === "string" ? obj.method : ""
      const params = asDesktopRec(obj.params) || {}

      if (method === "session/request_permission") {
        const ticket = nextTicket++
        const rpcId = typeof obj.id === "string" || typeof obj.id === "number" ? obj.id : ticket
        const tc = asDesktopRec(params.toolCall) || {}
        const tcRawInput = asDesktopRec(tc.rawInput)
        const toolCallId = typeof tc.toolCallId === "string" ? tc.toolCallId : ""
        const rawOpts = Array.isArray(params.options) ? params.options : []
        const options: Array<DesktopAcpPermissionOption> = rawOpts
          .map((o: unknown) => asDesktopRec(o))
          .filter((o): o is UnknownRecord => o !== null)
          .map((o) => ({
            optionId: typeof o.optionId === "string" ? o.optionId : "",
            kind: typeof o.kind === "string" ? o.kind : "",
            name:
              typeof o.name === "string" ? o.name : typeof o.optionId === "string" ? o.optionId : ""
          }))
          .filter((o) => o.optionId.length > 0)
        permissionByTicket.set(ticket, { rpcId, options })
        // Strict ACP purity: `interaction_*` question detection ONLY for `antigravity-acp`, NEVER generic `acp`!
        const isQuestion = harness === "antigravity-acp" && toolCallId.startsWith("interaction_")
        return [
          {
            kind: "approval",
            approvalStatus: "requested",
            ticket,
            question: isQuestion,
            text: typeof tc.title === "string" ? tc.title : "Permission requested",
            toolArgs: String(tcRawInput?.command || tcRawInput?.path || tc.title || ""),
            options: options.map((o) => o.optionId),
            createdAtMs: nowMs
          }
        ]
      }

      if (method === "session/update") {
        const u = asDesktopRec(params.update) || params
        const uContent = asDesktopRec(u.content)
        const uRawInput = asDesktopRec(u.rawInput)
        const kind = typeof u.sessionUpdate === "string" ? u.sessionUpdate : ""
        if (kind === "agent_thought_chunk") {
          const text = typeof uContent?.text === "string" ? uContent.text : ""
          return text ? [{ kind: "thinking_delta", text, createdAtMs: nowMs }] : []
        }
        if (kind === "agent_message_chunk") {
          const text = typeof uContent?.text === "string" ? uContent.text : ""
          return text ? [{ kind: "text_delta", text, createdAtMs: nowMs }] : []
        }
        if (kind === "tool_call") {
          const toolId =
            typeof u.toolCallId === "string" && u.toolCallId
              ? u.toolCallId
              : `acp-tool-${nextTicket++}`
          const toolName = u.kind === "read" ? "Read" : u.kind === "edit" ? "Edit" : "Bash"
          const toolArgs = String(uRawInput?.command || uRawInput?.path || u.title || "")
          toolMetaById.set(toolId, { toolName, toolArgs })
          return [{ kind: "tool_call", toolId, toolName, toolArgs, createdAtMs: nowMs }]
        }
        if (
          kind === "tool_call_update" &&
          (u.status === "completed" || u.status === "failed" || u.status === "cancelled")
        ) {
          const toolId = typeof u.toolCallId === "string" ? u.toolCallId : "acp-tool"
          const meta = toolMetaById.get(toolId) || { toolName: "Bash", toolArgs: "" }
          return [
            {
              kind: "tool_result",
              toolId,
              toolName: meta.toolName,
              toolArgs: meta.toolArgs,
              text:
                typeof u.rawOutput === "string" ? u.rawOutput : JSON.stringify(u.rawOutput ?? ""),
              failed: u.status !== "completed",
              createdAtMs: nowMs
            }
          ]
        }
        return []
      }

      const rpcErr = asDesktopRec(obj.error)
      if (rpcErr) {
        const limit = classifyDesktopUsageLimit({
          provider: harness === "acp" ? "unknown" : provider,
          providerAccountId,
          body: rpcErr,
          text: typeof rpcErr.message === "string" ? rpcErr.message : "",
          nowMs
        })
        if (limit) {
          return [
            {
              kind: "failed",
              text: limit.message,
              failed: true,
              stopReason: "usage_limit",
              ...(limit.resetAtMs !== undefined ? { resetAtMs: limit.resetAtMs } : {}),
              usageLimit: limit,
              createdAtMs: nowMs
            }
          ]
        }
        return [
          {
            kind: "failed",
            text: redactDesktopSecrets(String(rpcErr.message || "ACP error")),
            failed: true,
            stopReason: "failed",
            createdAtMs: nowMs
          }
        ]
      }

      const resObj = asDesktopRec(obj.result)
      if (resObj && typeof resObj.stopReason === "string") {
        const sr = resObj.stopReason
        if (sr === "cancelled")
          return [{ kind: "cancelled", text: "", stopReason: sr, createdAtMs: nowMs }]
        if (sr === "refusal")
          return [
            { kind: "failed", text: "Refused", failed: true, stopReason: sr, createdAtMs: nowMs }
          ]
        return [{ kind: "completed", text: "", stopReason: sr, createdAtMs: nowMs }]
      }
      return []
    }
  }
}

const DESKTOP_STRIPPED_UPSTREAM_HEADERS = new Set([
  "authorization",
  "x-api-key",
  "x-goog-api-key",
  "x-oa-session-secret",
  "x-oa-provider-token-secret",
  "x-oa-gateway-secret",
  "x-oa-mcp-secret",
  "cookie",
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "content-length"
])

export const DESKTOP_MAX_TOKEN_BROKER_JOBS = 16

export const DESKTOP_DEFAULT_UPSTREAM_TIMEOUT_MS = 30_000

export const fetchWithDesktopTimeout = async (
  fetchImpl: DesktopFetchLike,
  targetUrl: string,
  init?: RequestInit | undefined,
  timeoutMs = DESKTOP_DEFAULT_UPSTREAM_TIMEOUT_MS
): Promise<Response> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  if (typeof timer.unref === "function") timer.unref()
  try {
    return await fetchImpl(targetUrl, {
      ...init,
      redirect: "error",
      signal: controller.signal
    })
  } finally {
    clearTimeout(timer)
  }
}

export const pipeDesktopWebStreamToNodeResponse = async (
  stream: ReadableStream<Uint8Array> | null | undefined,
  res: http.ServerResponse
): Promise<void> => {
  if (!stream) {
    if (!res.writableEnded && !res.destroyed) res.end()
    return
  }
  const reader = stream.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (res.writableEnded || res.destroyed) {
        await reader.cancel().catch(() => undefined)
        break
      }
      res.write(value)
    }
  } finally {
    reader.releaseLock()
    if (!res.writableEnded && !res.destroyed) res.end()
  }
}

export const buildDesktopUpstreamHeaders = (
  req: { readonly headers?: http.IncomingHttpHeaders | undefined },
  provider: string,
  cred: DesktopProviderCredential | null | undefined,
  forceJsonContentType: boolean
): Record<string, string> => {
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.headers || {})) {
    const lower = k.toLowerCase()
    if (DESKTOP_STRIPPED_UPSTREAM_HEADERS.has(lower)) continue
    if (typeof v === "string") headers[lower] = v
    else if (Array.isArray(v) && typeof v[0] === "string") headers[lower] = v[0]
  }
  if (forceJsonContentType) headers["content-type"] = "application/json"

  const apiKey = typeof cred?.apiKey === "string" ? cred.apiKey : ""
  const accessToken = typeof cred?.accessToken === "string" ? cred.accessToken : ""
  const bedrockApiKey = typeof cred?.bedrockApiKey === "string" ? cred.bedrockApiKey : ""
  const organizationId = typeof cred?.organizationId === "string" ? cred.organizationId : ""

  if (provider === "anthropic") {
    if (cred?.kind === "vertex_adc" || (cred?.kind === "bedrock" && !cred?.baseUrl)) {
      delete headers["anthropic-version"]
    } else if (!headers["anthropic-version"]) {
      headers["anthropic-version"] = "2023-06-01"
    }
    if (cred?.kind === "api_key" || (!cred?.kind && apiKey)) {
      if (typeof cred?.apiKey === "string") headers["x-api-key"] = cred.apiKey
    } else if (cred?.kind === "setup_token" && accessToken) {
      headers.authorization = `Bearer ${accessToken}`
    } else if (cred?.kind === "bedrock" && bedrockApiKey) {
      headers.authorization = `Bearer ${bedrockApiKey}`
    } else if (cred?.kind === "vertex_adc" && accessToken) {
      headers.authorization = `Bearer ${accessToken}`
    } else if (accessToken) {
      headers.authorization = `Bearer ${accessToken}`
    }
  } else if (provider === "openai") {
    if (cred?.kind === "api_key" || (!cred?.kind && apiKey)) {
      if (typeof cred?.apiKey === "string") headers.authorization = `Bearer ${cred.apiKey}`
      if (organizationId) headers["openai-organization"] = organizationId
    } else if (accessToken) {
      headers.authorization = `Bearer ${accessToken}`
    }
  } else if (provider === "google") {
    if (cred?.kind === "api_key" || (!cred?.kind && apiKey)) {
      if (typeof cred?.apiKey === "string") headers["x-goog-api-key"] = cred.apiKey
    } else if (accessToken) {
      headers.authorization = `Bearer ${accessToken}`
    }
  }
  return headers
}
