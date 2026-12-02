/**
 * Lossless ACP v1 + v2 -> OpenAgents canonical `openagents.chat.event.v2` normalizer.
 *
 * Maps EVERY ACP v1 & v2 `session/update` variant onto `CanonicalCloudEventInput`
 * (reusing constants, types, and usage-limit classification from
 * `src/shared/provider-adapter-core.ts` without modifying `src/shared/`):
 *
 *   - `agent_thought_chunk` / `agent_thought`         -> `thinking_delta`
 *   - `agent_message_chunk` / `agent_message`         -> `text_delta`
 *   - `user_message_chunk` / `user_message`           -> `user_message`
 *   - `tool_call`                                     -> `tool_call`
 *   - `tool_call_update`                              -> `tool_progress` | `tool_result`
 *   - `tool_call_content_chunk`                       -> `tool_progress`
 *   - `terminal_update` / `terminal_output_chunk`     -> `tool_progress` | `tool_result`
 *   - `plan` / `plan_update` / `plan_removed`         -> structured `unknown` (`acp.plan*`)
 *   - `config_option_update`                          -> structured `unknown` (`acp.config_option_update`)
 *   - `available_commands_update`                     -> structured `unknown` (`acp.available_commands_update`)
 *   - `current_mode_update`                           -> structured `unknown` (`acp.current_mode_update`)
 *   - `session_info_update`                           -> structured `unknown` (`acp.session_info_update`)
 *   - `notice`                                        -> structured `unknown` (`acp.notice`)
 *   - `usage` / `usage_update`                        -> `usage` (preserving token & context window counts)
 *   - `state_update`                                  -> `started` | `usage` + (`completed` | `cancelled` | `failed`) | `unknown` (`requires_action`)
 *   - Unknown / future v2+ variants                   -> lossless `unknown` (`acp.<sessionUpdate>`)
 */
import {
  normalizePromptSuggestionsUpdate,
  type AcpMeta,
  type AcpPromptSuggestion,
  type AcpPromptSuggestionSupportedContentTypes
} from "./compat.ts"
import {
  CC_EV_APPROVAL,
  CC_EV_CANCELLED,
  CC_EV_COMPLETED,
  CC_EV_FAILED,
  CC_EV_STARTED,
  CC_EV_TEXT_DELTA,
  CC_EV_THINKING_DELTA,
  CC_EV_TOOL_CALL,
  CC_EV_TOOL_PROGRESS,
  CC_EV_TOOL_RESULT,
  CC_EV_UNKNOWN,
  CC_EV_USAGE,
  CC_EV_USER_MESSAGE,
  classifyProviderUsageLimit,
  encodeUsageLimitCloudEvent,
  type CanonicalCloudEventInput,
  type CanonicalCloudUsage,
  type ProviderUsageLimitProvider
} from "@openagentsinc/shared/provider-adapter-core.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"

export const ACP_PROMPT_SUGGESTIONS_TOOL_NAME = "acp.prompt_suggestions" as const
export const ACP_PROMPT_SUGGESTIONS_STOP_REASON = "prompt_suggestions_update" as const
export const ACP_PROMPT_SUGGESTIONS_CLEARED_STOP_REASON = "prompt_suggestions_cleared" as const

export interface CanonicalPromptSuggestionsPayload {
  readonly kind: "prompt_suggestions"
  readonly transient: true
  readonly persistInHistory: false
  readonly withdrawn: boolean
  readonly suggestions: ReadonlyArray<AcpPromptSuggestion>
  readonly texts: ReadonlyArray<string>
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpCanonicalEvent extends CanonicalCloudEventInput {
  readonly transient?: boolean | undefined
  readonly persistInHistory?: boolean | undefined
  readonly promptSuggestions?: ReadonlyArray<string> | undefined
}

export interface AcpEventNormalizerContext {
  readonly provider?: ProviderUsageLimitProvider | undefined
  readonly providerAccountId?: string | undefined
  readonly now?: (() => number) | undefined
  readonly promptSuggestionsContentTypes?: AcpPromptSuggestionSupportedContentTypes | undefined
}

export interface AcpEventNormalizer {
  readonly normalizeUpdate: (
    update: Readonly<Record<string, unknown>>
  ) => ReadonlyArray<AcpCanonicalEvent>
  readonly normalizePromptResult: (
    result: Readonly<Record<string, unknown>>
  ) => ReadonlyArray<AcpCanonicalEvent>
  readonly normalizePermissionRequest: (
    params: Readonly<Record<string, unknown>>,
    ticket: number
  ) => AcpCanonicalEvent
  readonly reset: () => void
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const asString = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback

const asNumber = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback

const safeJsonStringify = (value: unknown): string => {
  try {
    return JSON.stringify(value)
  } catch {
    return ""
  }
}

const mapToolKindToName = (rawKind: string, title: string, name?: string): string => {
  switch (rawKind.toLowerCase()) {
    case "read":
      return "Read"
    case "execute":
      return "Bash"
    case "edit":
    case "delete":
    case "move":
      return "Edit"
    case "search":
      return "Grep"
    case "fetch":
      return "WebFetch"
    case "think":
      return "Think"
    case "switch_mode":
      return "SwitchMode"
    default: {
      if (name && name.trim().length > 0) return name.trim()
      if (title.trim().length > 0) return title.trim()
      return "Tool"
    }
  }
}

const extractBlockText = (block: unknown): string => {
  if (typeof block === "string") return block
  if (Array.isArray(block)) {
    return block
      .map(extractBlockText)
      .filter((s) => s.length > 0)
      .join("")
  }
  const rec = asRecord(block)
  if (!rec) return ""
  const blockType = asString(rec["type"])
  if (blockType === "text" || typeof rec["text"] === "string") {
    return asString(rec["text"])
  }
  if (blockType === "resource_link") {
    const title = asString(rec["title"]) || asString(rec["name"])
    const uri = asString(rec["uri"])
    return title && uri ? `[${title}](${uri})` : uri || title
  }
  if (blockType === "resource") {
    const inner = asRecord(rec["resource"])
    if (inner) {
      if (typeof inner["text"] === "string") return inner["text"]
      if (typeof inner["uri"] === "string") return inner["uri"]
    }
  }
  if (blockType === "image") {
    return `[image:${asString(rec["mimeType"], "unknown")}]`
  }
  if (blockType === "audio") {
    return `[audio:${asString(rec["mimeType"], "unknown")}]`
  }
  if (rec["content"] !== undefined) {
    return extractBlockText(rec["content"])
  }
  return ""
}

const extractToolContent = (
  content: unknown,
  rawOutput: unknown
): { readonly text: string; readonly diff: string } => {
  const texts: Array<string> = []
  const diffs: Array<string> = []

  const visitItem = (item: unknown) => {
    if (typeof item === "string") {
      if (item.length > 0) texts.push(item)
      return
    }
    const rec = asRecord(item)
    if (!rec) return
    const itemType = asString(rec["type"])
    if (itemType === "diff") {
      const patch = asRecord(rec["patch"])
      const diffStr =
        asString(rec["diff"]) ||
        asString(patch?.["text"]) ||
        asString(rec["newText"])
      if (diffStr.length > 0) {
        diffs.push(diffStr)
      } else if (Array.isArray(rec["changes"])) {
        diffs.push(safeJsonStringify(rec["changes"]))
      }
      return
    }
    if (itemType === "terminal") {
      const terminalId = asString(rec["terminalId"])
      if (terminalId.length > 0) texts.push(`[terminal:${terminalId}]`)
      return
    }
    const extracted = extractBlockText(rec["content"] ?? rec)
    if (extracted.length > 0) texts.push(extracted)
  }

  if (Array.isArray(content)) {
    for (const item of content) visitItem(item)
  } else if (content !== undefined && content !== null) {
    visitItem(content)
  }

  if (texts.length === 0 && rawOutput !== undefined && rawOutput !== null) {
    if (typeof rawOutput === "string") {
      texts.push(rawOutput)
    } else {
      const serialized = safeJsonStringify(rawOutput)
      if (serialized.length > 0) texts.push(serialized)
    }
  }

  return { text: texts.join("\n"), diff: diffs.join("\n") }
}

const extractToolArgs = (update: Readonly<Record<string, unknown>>): string => {
  const rawInput = asRecord(update["rawInput"])
  if (rawInput) {
    for (const key of ["command", "cmd", "path", "file_path", "filePath", "url", "query"]) {
      if (typeof rawInput[key] === "string" && (rawInput[key] as string).length > 0) {
        return rawInput[key] as string
      }
    }
    const serialized = safeJsonStringify(rawInput)
    if (serialized.length > 2) return serialized
  }
  if (Array.isArray(update["locations"]) && update["locations"].length > 0) {
    const first = asRecord(update["locations"][0])
    if (first && typeof first["path"] === "string") return first["path"]
  }
  return asString(update["title"])
}

const extractUsageObject = (
  raw: Readonly<Record<string, unknown>>
): { readonly usage: CanonicalCloudUsage; readonly extraContextJson?: string | undefined } => {
  const nested = asRecord(raw["usage"]) ?? raw
  const hasTokenFields =
    nested["inputTokens"] !== undefined ||
    nested["input_tokens"] !== undefined ||
    nested["outputTokens"] !== undefined ||
    nested["output_tokens"] !== undefined ||
    nested["totalTokens"] !== undefined

  const used = asNumber(nested["used"])
  const size = asNumber(nested["size"])
  const cost = asRecord(nested["cost"])

  const usage: CanonicalCloudUsage = {
    input: hasTokenFields
      ? asNumber(nested["inputTokens"] ?? nested["input_tokens"])
      : used,
    output: asNumber(nested["outputTokens"] ?? nested["output_tokens"]),
    cacheRead: asNumber(nested["cachedReadTokens"] ?? nested["cache_read_tokens"]),
    cacheWrite: asNumber(nested["cachedWriteTokens"] ?? nested["cache_write_tokens"]),
    reasoning: asNumber(nested["thoughtTokens"] ?? nested["reasoning_tokens"])
  }

  const hasWindowFields = nested["used"] !== undefined || nested["size"] !== undefined || cost !== null
  const extraContextJson = hasWindowFields
    ? safeJsonStringify({
        ...(nested["used"] !== undefined ? { used } : {}),
        ...(nested["size"] !== undefined ? { size } : {}),
        ...(cost !== null ? { cost } : {})
      })
    : undefined

  return { usage, extraContextJson }
}

const formatPlanSummary = (entries: ReadonlyArray<unknown>): string =>
  entries
    .map((entry) => {
      const rec = asRecord(entry)
      if (!rec) return ""
      const status = asString(rec["status"], "pending")
      const content = asString(rec["content"])
      const marker = status === "completed" ? "[x]" : status === "in_progress" ? "[~]" : "[ ]"
      return `${marker} ${content}`.trim()
    })
    .filter((line) => line.length > 0)
    .join("\n")

export const createAcpEventNormalizer = (
  ctx?: AcpEventNormalizerContext
): AcpEventNormalizer => {
  const provider: ProviderUsageLimitProvider = ctx?.provider ?? "unknown"
  const getNow = (): number => ctx?.now?.() ?? Date.now()
  const toolMetaById = new Map<string, { readonly toolName: string; readonly toolArgs: string }>()

  const normalizeUpdate = (
    update: Readonly<Record<string, unknown>>
  ): ReadonlyArray<AcpCanonicalEvent> => {
    const nowMs = getNow()
    const kind = asString(update["sessionUpdate"])
    const out: Array<AcpCanonicalEvent> = []

    if (kind === "agent_thought_chunk" || kind === "agent_thought") {
      const text = extractBlockText(update["content"]) || asString(update["text"])
      if (text.length > 0) {
        out.push({ kind: CC_EV_THINKING_DELTA, text, createdAtMs: nowMs })
      }
      return out
    }

    if (kind === "agent_message_chunk" || kind === "agent_message") {
      const text = extractBlockText(update["content"]) || asString(update["text"])
      if (text.length > 0) {
        out.push({ kind: CC_EV_TEXT_DELTA, text, createdAtMs: nowMs })
      }
      return out
    }

    if (kind === "user_message_chunk" || kind === "user_message") {
      const text = extractBlockText(update["content"]) || asString(update["text"])
      if (text.length > 0) {
        out.push({ kind: CC_EV_USER_MESSAGE, text, createdAtMs: nowMs })
      }
      return out
    }

    if (kind === "tool_call") {
      const toolId = asString(update["toolCallId"]) || `acp-tool-${toolMetaById.size + 1}`
      const title = asString(update["title"])
      const toolName = mapToolKindToName(asString(update["kind"]), title, asString(update["name"]))
      const toolArgs = extractToolArgs(update)
      toolMetaById.set(toolId, { toolName, toolArgs })
      const { text, diff } = extractToolContent(update["content"], update["rawOutput"])
      out.push({
        kind: CC_EV_TOOL_CALL,
        toolId,
        toolName,
        toolArgs,
        ...(text.length > 0 ? { text } : {}),
        ...(diff.length > 0 ? { diff } : {}),
        createdAtMs: nowMs
      })
      return out
    }

    if (kind === "tool_call_update") {
      const toolId = asString(update["toolCallId"]) || "acp-tool"
      const known = toolMetaById.get(toolId)
      const title = asString(update["title"])
      const toolName =
        known?.toolName ??
        mapToolKindToName(asString(update["kind"]), title, asString(update["name"]))
      const toolArgs = known?.toolArgs || extractToolArgs(update)
      const status = asString(update["status"])
      const { text, diff } = extractToolContent(update["content"], update["rawOutput"])

      if (status === "completed" || status === "failed" || status === "cancelled") {
        toolMetaById.delete(toolId)
        out.push({
          kind: CC_EV_TOOL_RESULT,
          toolId,
          toolName,
          toolArgs,
          text,
          ...(diff.length > 0 ? { diff } : {}),
          failed: status === "failed" || status === "cancelled",
          stopReason: status === "completed" ? "0" : status,
          createdAtMs: nowMs
        })
      } else {
        if (!known) {
          toolMetaById.set(toolId, { toolName, toolArgs })
        }
        out.push({
          kind: CC_EV_TOOL_PROGRESS,
          toolId,
          toolName,
          toolArgs,
          ...(text.length > 0 ? { text } : {}),
          ...(diff.length > 0 ? { diff } : {}),
          createdAtMs: nowMs
        })
      }
      return out
    }

    if (kind === "tool_call_content_chunk") {
      const toolId = asString(update["toolCallId"]) || "acp-tool"
      const known = toolMetaById.get(toolId)
      const { text, diff } = extractToolContent(update["content"], undefined)
      out.push({
        kind: CC_EV_TOOL_PROGRESS,
        toolId,
        toolName: known?.toolName ?? "Tool",
        toolArgs: known?.toolArgs ?? "",
        ...(text.length > 0 ? { text } : {}),
        ...(diff.length > 0 ? { diff } : {}),
        createdAtMs: nowMs
      })
      return out
    }

    if (kind === "terminal_output_chunk" || kind === "terminal_update") {
      const toolId =
        asString(update["toolCallId"]) || asString(update["terminalId"]) || "acp-terminal"
      const known = toolMetaById.get(toolId)
      const exitStatus = asRecord(update["exitStatus"])
      const { text } = extractToolContent(
        update["content"] ?? update["chunk"] ?? update["output"],
        update["data"]
      )
      if (kind === "terminal_update" && exitStatus !== null) {
        const exitCode = typeof exitStatus["exitCode"] === "number" ? exitStatus["exitCode"] : 0
        const signal = asString(exitStatus["signal"])
        out.push({
          kind: CC_EV_TOOL_RESULT,
          toolId,
          toolName: known?.toolName ?? "Bash",
          toolArgs: known?.toolArgs ?? asString(update["command"]),
          text,
          failed: exitCode !== 0 || signal.length > 0,
          stopReason: signal.length > 0 ? signal : String(exitCode),
          createdAtMs: nowMs
        })
      } else {
        out.push({
          kind: CC_EV_TOOL_PROGRESS,
          toolId,
          toolName: known?.toolName ?? "Bash",
          toolArgs: known?.toolArgs ?? asString(update["command"]),
          text,
          createdAtMs: nowMs
        })
      }
      return out
    }

    if (kind === "plan") {
      const entries = Array.isArray(update["entries"]) ? update["entries"] : []
      out.push({
        kind: CC_EV_UNKNOWN,
        toolName: "acp.plan",
        text: formatPlanSummary(entries),
        toolArgs: safeJsonStringify({ entries }),
        stopReason: "plan",
        createdAtMs: nowMs
      })
      return out
    }

    if (kind === "plan_update") {
      const planObj = asRecord(update["plan"]) ?? update
      const entries = Array.isArray(planObj["entries"]) ? planObj["entries"] : []
      out.push({
        kind: CC_EV_UNKNOWN,
        toolName: "acp.plan_update",
        text: formatPlanSummary(entries) || asString(planObj["title"]),
        toolArgs: safeJsonStringify(planObj),
        stopReason: "plan_update",
        createdAtMs: nowMs
      })
      return out
    }

    if (kind === "plan_removed") {
      const planId = asString(update["planId"])
      out.push({
        kind: CC_EV_UNKNOWN,
        toolName: "acp.plan_removed",
        text: planId,
        toolArgs: safeJsonStringify({ planId }),
        stopReason: "plan_removed",
        createdAtMs: nowMs
      })
      return out
    }

    if (kind === "config_option_update") {
      const configOptions = Array.isArray(update["configOptions"]) ? update["configOptions"] : []
      out.push({
        kind: CC_EV_UNKNOWN,
        toolName: "acp.config_option_update",
        text: configOptions
          .map((o) => {
            const rec = asRecord(o)
            const id = asString(rec?.["configId"] ?? rec?.["id"])
            return id ? `${id}=${String(rec?.["currentValue"] ?? "")}` : ""
          })
          .filter((s) => s.length > 0)
          .join(", "),
        toolArgs: safeJsonStringify({ configOptions }),
        stopReason: "config_option_update",
        createdAtMs: nowMs
      })
      return out
    }

    if (kind === "available_commands_update") {
      const commands = Array.isArray(update["availableCommands"])
        ? update["availableCommands"]
        : []
      out.push({
        kind: CC_EV_UNKNOWN,
        toolName: "acp.available_commands_update",
        text: commands
          .map((c) => asString(asRecord(c)?.["name"]))
          .filter((n) => n.length > 0)
          .join(", "),
        toolArgs: safeJsonStringify({ availableCommands: commands }),
        stopReason: "available_commands_update",
        createdAtMs: nowMs
      })
      return out
    }

    if (kind === "current_mode_update") {
      const currentModeId = asString(update["currentModeId"])
      out.push({
        kind: CC_EV_UNKNOWN,
        toolName: "acp.current_mode_update",
        text: currentModeId,
        toolArgs: safeJsonStringify({ currentModeId }),
        stopReason: "current_mode_update",
        createdAtMs: nowMs
      })
      return out
    }

    if (kind === "prompt_suggestions_update") {
      const normalized = normalizePromptSuggestionsUpdate(
        update,
        ctx?.promptSuggestionsContentTypes !== undefined
          ? { supportedContentTypes: ctx.promptSuggestionsContentTypes }
          : undefined
      )
      if (!normalized) return out
      const texts = normalized.suggestions.map((s) => s.text)
      const payload: CanonicalPromptSuggestionsPayload = {
        kind: "prompt_suggestions",
        transient: true,
        persistInHistory: false,
        withdrawn: normalized.withdrawn,
        suggestions: normalized.suggestions,
        texts,
        ...(normalized._meta !== undefined ? { _meta: normalized._meta } : {})
      }
      out.push({
        kind: CC_EV_UNKNOWN,
        toolName: ACP_PROMPT_SUGGESTIONS_TOOL_NAME,
        text: texts[0] ?? "",
        toolArgs: safeJsonStringify(payload),
        stopReason: normalized.withdrawn
          ? ACP_PROMPT_SUGGESTIONS_CLEARED_STOP_REASON
          : ACP_PROMPT_SUGGESTIONS_STOP_REASON,
        transient: true,
        persistInHistory: false,
        promptSuggestions: texts,
        createdAtMs: nowMs
      })
      return out
    }

    if (kind === "session_info_update") {
      const title = asString(update["title"])
      out.push({
        kind: CC_EV_UNKNOWN,
        toolName: "acp.session_info_update",
        text: title,
        toolArgs: safeJsonStringify(update),
        stopReason: "session_info_update",
        createdAtMs: nowMs
      })
      return out
    }

    if (kind === "notice") {
      const severity = asString(update["severity"], "info")
      const title = asString(update["title"])
      const description = asString(update["description"])
      out.push({
        kind: CC_EV_UNKNOWN,
        toolName: "acp.notice",
        text: description ? `${title}: ${description}` : title,
        toolArgs: safeJsonStringify({
          severity,
          title,
          ...(description ? { description } : {})
        }),
        failed: severity === "error",
        stopReason: severity,
        createdAtMs: nowMs
      })
      return out
    }

    if (kind === "usage" || kind === "usage_update") {
      const { usage, extraContextJson } = extractUsageObject(update)
      out.push({
        kind: CC_EV_USAGE,
        usage,
        ...(extraContextJson !== undefined ? { toolArgs: extraContextJson } : {}),
        createdAtMs: nowMs
      })
      return out
    }

    if (kind === "state_update") {
      const state = asString(update["state"])
      if (state === "running") {
        out.push({
          kind: CC_EV_STARTED,
          text: "",
          stopReason: "acp_running",
          createdAtMs: nowMs
        })
        return out
      }
      if (state === "requires_action") {
        out.push({
          kind: CC_EV_UNKNOWN,
          toolName: "acp.state_update",
          text: "requires_action",
          toolArgs: safeJsonStringify(update),
          stopReason: "requires_action",
          createdAtMs: nowMs
        })
        return out
      }
      if (state === "idle") {
        if (asRecord(update["usage"])) {
          const { usage } = extractUsageObject(update)
          out.push({ kind: CC_EV_USAGE, usage, createdAtMs: nowMs })
        }
        const stopReason = asString(update["stopReason"], "end_turn")
        const err = asRecord(update["error"])
        const errMsg = asString(err?.["message"]) || asString(update["message"])
        if (stopReason === "cancelled") {
          out.push({
            kind: CC_EV_CANCELLED,
            text: redactProviderSecrets(errMsg),
            stopReason,
            createdAtMs: nowMs
          })
        } else if (stopReason === "error" || stopReason === "refusal" || err !== null) {
          const limit = classifyProviderUsageLimit({
            provider,
            providerAccountId: ctx?.providerAccountId,
            body: err ?? update,
            text: errMsg,
            nowMs
          })
          if (limit) {
            out.push(encodeUsageLimitCloudEvent(limit, { createdAtMs: nowMs }))
          } else {
            out.push({
              kind: CC_EV_FAILED,
              text: redactProviderSecrets(errMsg || `ACP session ended with ${stopReason}`),
              failed: true,
              stopReason,
              createdAtMs: nowMs
            })
          }
        } else {
          out.push({
            kind: CC_EV_COMPLETED,
            text: "",
            stopReason,
            createdAtMs: nowMs
          })
        }
        return out
      }
    }

    // Lossless fallback for any other / future ACP v2+ `session/update` variant
    out.push({
      kind: CC_EV_UNKNOWN,
      toolName: kind ? `acp.${kind}` : "acp.unknown",
      toolArgs: safeJsonStringify(update),
      stopReason: kind || "unknown",
      createdAtMs: nowMs
    })
    return out
  }

  const normalizePromptResult = (
    result: Readonly<Record<string, unknown>>
  ): ReadonlyArray<CanonicalCloudEventInput> => {
    const nowMs = getNow()
    const out: Array<CanonicalCloudEventInput> = []
    if (asRecord(result["usage"])) {
      const { usage } = extractUsageObject(result)
      out.push({ kind: CC_EV_USAGE, usage, createdAtMs: nowMs })
    }
    const stopReason = asString(result["stopReason"])
    if (stopReason.length === 0) return out
    if (stopReason === "cancelled") {
      out.push({ kind: CC_EV_CANCELLED, text: "", stopReason, createdAtMs: nowMs })
    } else if (stopReason === "refusal" || stopReason === "error") {
      const err = asRecord(result["error"])
      const msg = asString(err?.["message"]) || `ACP prompt ended with ${stopReason}`
      out.push({
        kind: CC_EV_FAILED,
        text: redactProviderSecrets(msg),
        failed: true,
        stopReason,
        createdAtMs: nowMs
      })
    } else {
      out.push({ kind: CC_EV_COMPLETED, text: "", stopReason, createdAtMs: nowMs })
    }
    return out
  }

  const normalizePermissionRequest = (
    params: Readonly<Record<string, unknown>>,
    ticket: number
  ): CanonicalCloudEventInput => {
    const nowMs = getNow()
    const toolCall = asRecord(params["toolCall"]) ?? {}
    const title = asString(params["title"]) || asString(toolCall["title"]) || "Permission requested"
    const rawOptions = Array.isArray(params["options"]) ? params["options"] : []
    const optionIds = rawOptions
      .map((opt) => asString(asRecord(opt)?.["optionId"]))
      .filter((id) => id.length > 0)

    return {
      kind: CC_EV_APPROVAL,
      approvalStatus: "requested",
      ticket,
      question: false,
      text: title,
      toolArgs: extractToolArgs(toolCall),
      options: optionIds,
      createdAtMs: nowMs
    }
  }

  return {
    normalizeUpdate,
    normalizePromptResult,
    normalizePermissionRequest,
    reset: () => {
      toolMetaById.clear()
    }
  }
}

export const normalizeAcpSessionUpdate = (
  update: Readonly<Record<string, unknown>>,
  ctx?: AcpEventNormalizerContext
): ReadonlyArray<AcpCanonicalEvent> => createAcpEventNormalizer(ctx).normalizeUpdate(update)

export const normalizeAcpUpdateToCanonicalEvents = normalizeAcpSessionUpdate

/**
 * Returns `true` when a normalized canonical event is transient UI state (such as
 * ACP `prompt_suggestions_update`) that MUST NEVER be persisted into conversation
 * transcript history.
 */
export const isTransientNonHistoryEvent = (event: AcpCanonicalEvent): boolean =>
  event.transient === true ||
  event.persistInHistory === false ||
  event.toolName === ACP_PROMPT_SUGGESTIONS_TOOL_NAME

/**
 * Decodes a transient `prompt_suggestions_update` canonical event payload, or
 * returns `null` for any other event kind.
 */
export const decodePromptSuggestionsFromEvent = (
  event: AcpCanonicalEvent
): CanonicalPromptSuggestionsPayload | null => {
  if (event.toolName !== ACP_PROMPT_SUGGESTIONS_TOOL_NAME) return null
  if (typeof event.toolArgs !== "string" || event.toolArgs.trim().length === 0) return null
  try {
    const parsed = JSON.parse(event.toolArgs) as Record<string, unknown>
    if (parsed["kind"] !== "prompt_suggestions") return null
    const rawSuggestions = Array.isArray(parsed["suggestions"]) ? parsed["suggestions"] : []
    const suggestions: Array<AcpPromptSuggestion> = []
    for (const item of rawSuggestions) {
      const rec = asRecord(item)
      if (!rec || !Array.isArray(rec["prompt"]) || typeof rec["text"] !== "string") continue
      const text = rec["text"].trim()
      if (text.length === 0) continue
      const meta = asRecord(rec["_meta"])
      suggestions.push({
        prompt: rec["prompt"] as ReadonlyArray<Readonly<Record<string, unknown>>>,
        text,
        ...(meta ? { _meta: meta } : {})
      })
    }
    const texts = suggestions.map((s) => s.text)
    const meta = asRecord(parsed["_meta"])
    return {
      kind: "prompt_suggestions",
      transient: true,
      persistInHistory: false,
      withdrawn: parsed["withdrawn"] === true || texts.length === 0,
      suggestions,
      texts,
      ...(meta ? { _meta: meta } : {})
    }
  } catch {
    return null
  }
}

export interface FallbackPromptSuggestionMessageLike {
  readonly role: string
  readonly text: string
  readonly streaming?: boolean | undefined
  readonly ending?: string | null | undefined
  readonly tools?: ReadonlyArray<{
    readonly command?: string | undefined
    readonly path?: string | undefined
    readonly exit?: number | null | undefined
  }> | undefined
}

/**
 * Pure, deterministic, zero-network next-prompt prediction helper for native `oa-worker`
 * and non-ACP conversations where the agent does not emit `prompt_suggestions_update`.
 *
 * Returns an empty array when the conversation is empty, awaiting a user turn, or still streaming.
 */
export const generateFallbackPromptSuggestions = (
  messages: ReadonlyArray<FallbackPromptSuggestionMessageLike>
): ReadonlyArray<string> => {
  if (messages.length === 0) return []
  const last = messages[messages.length - 1]
  if (!last || last.role !== "assistant" || last.streaming === true) return []

  const text = last.text.trim()
  const tools = last.tools ?? []
  if (text.length === 0 && tools.length === 0) return []

  const lower = text.toLowerCase()
  const hasFailedTool = tools.some((t) => typeof t.exit === "number" && t.exit !== 0)
  const hasCodeEditTool = tools.some((t) => {
    const cmd = (t.command ?? "").toLowerCase()
    return (
      cmd.includes("edit") ||
      cmd.includes("write") ||
      cmd.includes("patch") ||
      cmd.includes("apply")
    )
  })
  const candidates: Array<string> = []

  if (
    hasFailedTool ||
    /\b(failed|failing|error|exception|traceback|stack trace|regression)\b/.test(lower)
  ) {
    candidates.push("Diagnose the root cause and apply a minimal fix")
    candidates.push("Inspect the failing output and add a regression test")
  }

  if (
    /\b(arxiv|paper|article|documentation|blog post|pdf)\b/.test(lower) ||
    /https?:\/\/\S+/.test(text)
  ) {
    candidates.push("Explain this 5 ways (ELI5, executive brief, technical, critical, visual)")
    candidates.push("Extract the key claims, limitations, and open questions")
  }

  if (
    hasCodeEditTool ||
    /\b(implemented|updated|refactored|patched|fixed|edited|added|created)\b/.test(lower)
  ) {
    candidates.push("Run the test suite and fix anything that breaks")
    candidates.push("Review the diff for edge cases and missing tests")
  }

  if (
    /\b(plan|roadmap|proposal|architecture|step 1|steps:)\b/.test(lower) ||
    /(?:^|\n)\s*1\.\s+/.test(text)
  ) {
    candidates.push("Start implementing step 1 and verify with tests")
    candidates.push("Check this plan for missing edge cases or hidden risks")
  }

  if (/\b(all tests pass|tests passed|verified|green|0 failures)\b/.test(lower)) {
    candidates.push("Summarize the changes for a pull request description")
    candidates.push("Check if any edge cases still need test coverage")
  }

  if (candidates.length === 0) {
    candidates.push("Walk through the key trade-offs and edge cases")
    candidates.push("Turn this into an actionable checklist with verification steps")
  }

  const deduped: Array<string> = []
  const seen = new Set<string>()
  for (const item of candidates) {
    const clean = item.trim()
    if (clean.length === 0 || seen.has(clean)) continue
    seen.add(clean)
    deduped.push(clean)
    if (deduped.length >= 3) break
  }
  return deduped
}
