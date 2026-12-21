import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { type ChatMessage } from "../providers/index.ts"
import { resolveMarkdownExportsDir, type ExportedMarkdownResult } from "./transcriptTypesAndDiff.ts"

export interface MarkdownToolCallMetadata {
  readonly id: string
  readonly ok?: boolean | undefined
  readonly durationMs?: number | undefined
  readonly preview?: string | undefined
  readonly summary?: string | undefined
}
export interface MarkdownSubagentSummary {
  readonly id: string
  readonly subagentType: string
  readonly description: string
  readonly status: string
  readonly model: string
  readonly toolCount: number
  readonly tokenCount: number
  readonly startTime: number
  readonly endTime?: number | undefined
  readonly sidechainTranscriptPath?: string | undefined
  readonly worktreePath?: string | undefined
}
export interface ExportConversationMarkdownOptions {
  readonly sessionId: string
  readonly cwd: string
  readonly model: string
  readonly provider: string
  readonly history: ReadonlyArray<ChatMessage>
  readonly outputPath?: string | undefined
  readonly homeDir?: string | undefined
  readonly exportedAt?: string | Date | undefined
  readonly startedAt?: string | undefined
  readonly state?: "ended" | "interrupted" | undefined
  readonly totalInputTokens?: number | undefined
  readonly totalOutputTokens?: number | undefined
  readonly totalCachedTokens?: number | undefined
  readonly includeToolCalls?: boolean | undefined
  readonly toolCallMetadata?:
    | ReadonlyMap<string, MarkdownToolCallMetadata>
    | ReadonlyArray<MarkdownToolCallMetadata>
    | undefined
  readonly subagents?: ReadonlyArray<MarkdownSubagentSummary> | undefined
}
export interface ParsedMarkdownSubagentResult {
  readonly id?: string | undefined
  readonly type?: string | undefined
  readonly description?: string | undefined
  readonly model?: string | undefined
  readonly reasoningEffort?: string | undefined
  readonly permissionMode?: string | undefined
  readonly forkMode?: string | undefined
  readonly worktreePath?: string | undefined
  readonly tools?: number | undefined
  readonly tokens?: number | undefined
  readonly durationMs?: number | undefined
  readonly body: string
}
const MARKDOWN_UNKNOWN_JSON_SCHEMA = Schema.fromJsonString(Schema.Unknown)
export const decodeMarkdownJsonUnknown = Schema.decodeUnknownOption(MARKDOWN_UNKNOWN_JSON_SCHEMA)
export const MAX_MARKDOWN_REASONING_CHARS = 4_000
export const MAX_MARKDOWN_RESULT_PREVIEW_CHARS = 160
export function collapseInlineWhitespace(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
}
export function truncateInlineText(raw: string, maxChars: number): string {
  const collapsed = collapseInlineWhitespace(raw)
  if (collapsed.length <= maxChars) return collapsed
  const cut = Math.max(1, maxChars - 1)
  return `${collapsed.slice(0, cut).trimEnd()}…`
}
export function wrapMarkdownCodeSpan(text: string): string {
  let maxTicks = 0
  let current = 0
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "`") {
      current += 1
      if (current > maxTicks) maxTicks = current
    } else {
      current = 0
    }
  }
  const fence = "`".repeat(maxTicks + 1)
  const needsPadding =
    text.startsWith("`") ||
    text.endsWith("`") ||
    (text.length > 0 && text.startsWith(" ") && text.endsWith(" ") && text.trim().length > 0)
  return needsPadding ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`
}
export function formatMarkdownDuration(durationMs: number): string {
  const clamped = Math.max(0, durationMs)
  if (clamped < 1_000) return `${Math.round(clamped)}ms`
  if (clamped < 60_000) return `${(clamped / 1_000).toFixed(1)}s`
  const mins = Math.floor(clamped / 60_000)
  const secs = (clamped % 60_000) / 1_000
  return `${mins}m ${secs.toFixed(1)}s`
}
export function quoteMarkdownArgString(raw: string, maxChars: number): string {
  const truncated = truncateInlineText(raw, maxChars)
  const escaped = truncated.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
  return `"${escaped}"`
}
export function formatMarkdownArgValue(value: unknown, maxChars: number): string {
  if (typeof value === "string") {
    return quoteMarkdownArgString(value, maxChars)
  }
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    value === null ||
    value === undefined
  ) {
    return String(value)
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]"
    const allPrimitives = value.every(
      (item) =>
        typeof item === "string" ||
        typeof item === "number" ||
        typeof item === "boolean" ||
        item === null
    )
    if (allPrimitives && value.length <= 4) {
      const rendered = `[${value.map((item) => formatMarkdownArgValue(item, 24)).join(", ")}]`
      if (rendered.length <= maxChars) return rendered
    }
    return `[${value.length} ${value.length === 1 ? "item" : "items"}]`
  }
  if (typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>)
    if (keys.length === 0) return "{}"
    if (keys.length <= 3) {
      const rendered = `{${keys.join(", ")}}`
      if (rendered.length <= maxChars) return rendered
    }
    return `{${keys.slice(0, 2).join(", ")}, +${keys.length - 2}}`
  }
  return quoteMarkdownArgString(String(value), maxChars)
}

export function formatMarkdownToolArguments(rawArgs: string, maxTotalChars = 220): string {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) return ""
  const decoded = decodeMarkdownJsonUnknown(trimmed)
  if (Option.isSome(decoded)) {
    const val = decoded.value
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const entries = Object.entries(val as Record<string, unknown>)
      if (entries.length === 0) return ""
      const parts: Array<string> = []
      let currentLen = 0
      for (let idx = 0; idx < entries.length; idx += 1) {
        const [key, entryValue] = entries[idx]!
        const remainingKeys = entries.length - idx
        const remainingBudget = maxTotalChars - currentLen - (parts.length > 0 ? 2 : 0)
        if (parts.length > 0 && remainingBudget < 24) {
          parts.push(`+${remainingKeys} more`)
          break
        }
        const valueCap = Math.min(96, Math.max(24, remainingBudget - key.length - 4))
        const formatted = `${key}=${formatMarkdownArgValue(entryValue, valueCap)}`
        if (parts.length > 0 && currentLen + 2 + formatted.length > maxTotalChars) {
          parts.push(`+${remainingKeys} more`)
          break
        }
        parts.push(formatted)
        currentLen += (parts.length > 1 ? 2 : 0) + formatted.length
      }
      return parts.join(", ")
    }
    return formatMarkdownArgValue(val, maxTotalChars)
  }
  return `raw=${quoteMarkdownArgString(trimmed, Math.min(maxTotalChars, 140))}`
}
function parseOptionalNonNegInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}
function parseMarkdownSubagentResult(rawContent: string): ParsedMarkdownSubagentResult | undefined {
  const match = /^<subagent_result\b([^>]*)>\r?\n?([\s\S]*?)\r?\n?<\/subagent_result>\s*$/.exec(
    rawContent.trim()
  )
  if (!match) return undefined
  const attrStr = match[1] ?? ""
  const attrs = new Map<string, string>()
  const attrPattern = /([a-zA-Z0-9_-]+)="([^"]*)"/g
  let attrMatch: RegExpExecArray | null
  while ((attrMatch = attrPattern.exec(attrStr)) !== null) {
    if (attrMatch[1]) {
      attrs.set(attrMatch[1], attrMatch[2] ?? "")
    }
  }
  const rawBody = (match[2] ?? "")
    .replace(/<worktree_changes\b[^>]*>[\s\S]*?<\/worktree_changes>/g, "")
    .replace(/<worktree_cleanup\b[^>]*\/>/g, "")
    .replace(/<worktree_setup_gate>[\s\S]*?<\/worktree_setup_gate>/g, "")
    .trim()
  return {
    id: attrs.get("id") || undefined,
    type: attrs.get("type") || undefined,
    description: attrs.get("description") || undefined,
    model: attrs.get("model") || undefined,
    reasoningEffort: attrs.get("reasoning_effort") || undefined,
    permissionMode: attrs.get("permission_mode") || undefined,
    forkMode: attrs.get("fork_mode") || undefined,
    worktreePath: attrs.get("worktree_path") || undefined,
    tools: parseOptionalNonNegInt(attrs.get("tools")),
    tokens: parseOptionalNonNegInt(attrs.get("tokens")),
    durationMs: parseOptionalNonNegInt(attrs.get("duration_ms")),
    body: rawBody
  }
}
function isMarkdownToolError(content: string): boolean {
  const trimmed = content.trim()
  if (trimmed.length === 0) return false
  if (
    trimmed.startsWith("Error:") ||
    trimmed.startsWith("error:") ||
    trimmed.startsWith("Tool error:") ||
    trimmed.startsWith("Permission denied")
  ) {
    return true
  }
  const decoded = decodeMarkdownJsonUnknown(trimmed)
  if (Option.isSome(decoded)) {
    const val = decoded.value
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>
      if (rec["ok"] === false || rec["is_error"] === true || typeof rec["error"] === "string") {
        return true
      }
    }
  }
  return false
}
function extractDurationMsFromToolContent(content: string): number | undefined {
  const trimmed = content.trim()
  if (!trimmed.startsWith("{")) return undefined
  const decoded = decodeMarkdownJsonUnknown(trimmed)
  if (Option.isSome(decoded)) {
    const val = decoded.value
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>
      const raw = rec["durationMs"] ?? rec["duration_ms"]
      if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
        return raw
      }
    }
  }
  return undefined
}
function extractToolPreview(
  content: string,
  subagentResult?: ParsedMarkdownSubagentResult
): string | undefined {
  const source = subagentResult ? subagentResult.body : content
  const collapsed = collapseInlineWhitespace(source)
  if (collapsed.length === 0) return undefined
  return truncateInlineText(collapsed, MAX_MARKDOWN_RESULT_PREVIEW_CHARS)
}
interface NormalizedSubagentEntry {
  readonly id: string
  readonly subagentType: string
  readonly description: string
  readonly status: string
  readonly model?: string | undefined
  readonly toolCount?: number | undefined
  readonly tokenCount?: number | undefined
  readonly durationMs?: number | undefined
  readonly sidechainTranscriptPath?: string | undefined
  readonly worktreePath?: string | undefined
}
function collectSubagentEntries(
  history: ReadonlyArray<ChatMessage>,
  explicitSubagents: ReadonlyArray<MarkdownSubagentSummary> | undefined
): ReadonlyArray<NormalizedSubagentEntry> {
  const byId = new Map<string, NormalizedSubagentEntry>()
  if (explicitSubagents) {
    for (const sub of explicitSubagents) {
      const durationMs =
        sub.endTime !== undefined && sub.endTime >= sub.startTime
          ? sub.endTime - sub.startTime
          : undefined
      byId.set(sub.id, {
        id: sub.id,
        subagentType: sub.subagentType,
        description: sub.description,
        status: sub.status,
        model: sub.model,
        toolCount: sub.toolCount,
        tokenCount: sub.tokenCount,
        durationMs,
        sidechainTranscriptPath: sub.sidechainTranscriptPath,
        worktreePath: sub.worktreePath
      })
    }
  }
  for (const msg of history) {
    if (msg.role !== "tool") continue
    const parsed = parseMarkdownSubagentResult(msg.content)
    if (!parsed?.id) continue
    const existing = byId.get(parsed.id)
    byId.set(parsed.id, {
      id: parsed.id,
      subagentType: existing?.subagentType ?? parsed.type ?? "subagent",
      description: existing?.description ?? parsed.description ?? "",
      status: existing?.status ?? "completed",
      model: existing?.model ?? parsed.model,
      toolCount: existing?.toolCount ?? parsed.tools,
      tokenCount: existing?.tokenCount ?? parsed.tokens,
      durationMs: existing?.durationMs ?? parsed.durationMs,
      sidechainTranscriptPath: existing?.sidechainTranscriptPath,
      worktreePath: existing?.worktreePath ?? parsed.worktreePath
    })
  }
  return [...byId.values()]
}
function formatSubagentInlineMetadata(
  parsed: ParsedMarkdownSubagentResult | undefined,
  matched: NormalizedSubagentEntry | undefined
): string | undefined {
  const id = parsed?.id ?? matched?.id
  if (!id) return undefined
  const details: Array<string> = []
  const subType = parsed?.type ?? matched?.subagentType
  if (subType) details.push(subType)
  const model = parsed?.model ?? matched?.model
  if (model) details.push(`model=${wrapMarkdownCodeSpan(model)}`)
  const tools = parsed?.tools ?? matched?.toolCount
  if (tools !== undefined) {
    details.push(`${tools} ${tools === 1 ? "tool" : "tools"}`)
  }
  const tokens = parsed?.tokens ?? matched?.tokenCount
  if (tokens !== undefined && tokens > 0) {
    details.push(`${tokens.toLocaleString("en-US")} tok`)
  }
  if (matched?.sidechainTranscriptPath) {
    details.push(`sidechain: ${wrapMarkdownCodeSpan(matched.sidechainTranscriptPath)}`)
  }
  const worktree = parsed?.worktreePath ?? matched?.worktreePath
  if (worktree) {
    details.push(`worktree: ${wrapMarkdownCodeSpan(worktree)}`)
  }
  return details.length > 0
    ? `subagent ${wrapMarkdownCodeSpan(id)} (${details.join(", ")})`
    : `subagent ${wrapMarkdownCodeSpan(id)}`
}
function buildToolCallMetadataLookup(
  input: ExportConversationMarkdownOptions["toolCallMetadata"]
): ReadonlyMap<string, MarkdownToolCallMetadata> {
  if (!input) return new Map()
  if (input instanceof Map) return input
  const map = new Map<string, MarkdownToolCallMetadata>()
  for (const item of input as ReadonlyArray<MarkdownToolCallMetadata>) {
    map.set(item.id, item)
  }
  return map
}
function matchSubagentForMarkdownToolCall(
  rawArgs: string,
  parsedResult: ParsedMarkdownSubagentResult | undefined,
  subagents: ReadonlyArray<NormalizedSubagentEntry>,
  matchedIds: Set<string>
): NormalizedSubagentEntry | undefined {
  if (parsedResult?.id) {
    const byId = subagents.find((s) => s.id === parsedResult.id)
    if (byId) {
      matchedIds.add(byId.id)
      return byId
    }
  }
  const decoded = decodeMarkdownJsonUnknown(rawArgs.trim())
  const description =
    Option.isSome(decoded) &&
    typeof decoded.value === "object" &&
    decoded.value !== null &&
    !Array.isArray(decoded.value) &&
    typeof (decoded.value as Record<string, unknown>)["description"] === "string"
      ? ((decoded.value as Record<string, unknown>)["description"] as string).trim()
      : ""
  if (description.length > 0) {
    const byDesc = subagents.find((s) => !matchedIds.has(s.id) && s.description === description)
    if (byDesc) {
      matchedIds.add(byDesc.id)
      return byDesc
    }
  }
  return undefined
}
export function formatConversationMarkdown(
  options: Omit<ExportConversationMarkdownOptions, "outputPath" | "homeDir">
): string {
  const exportedAtIso =
    options.exportedAt instanceof Date
      ? options.exportedAt.toISOString()
      : (options.exportedAt ?? new Date().toISOString())
  const includeToolCalls = options.includeToolCalls !== false
  const metaLookup = buildToolCallMetadataLookup(options.toolCallMetadata)
  const subagents = collectSubagentEntries(options.history, options.subagents)
  const matchedSubagentIds = new Set<string>()
  const lines: Array<string> = [
    `# Psionic Code Session — ${options.sessionId}`,
    "",
    `- **Workspace:** ${wrapMarkdownCodeSpan(options.cwd)}`,
    `- **Model:** ${wrapMarkdownCodeSpan(options.model)} (${options.provider})`
  ]
  if (options.startedAt) {
    lines.push(`- **Started:** ${options.startedAt}`)
  }
  lines.push(`- **Exported:** ${exportedAtIso}`)
  if (options.state) {
    lines.push(`- **State:** ${options.state}`)
  }
  if (options.totalInputTokens !== undefined || options.totalOutputTokens !== undefined) {
    const inputTok = Math.max(0, Math.floor(options.totalInputTokens ?? 0))
    const outputTok = Math.max(0, Math.floor(options.totalOutputTokens ?? 0))
    const totalTok = inputTok + outputTok
    const cachedPart =
      options.totalCachedTokens !== undefined && options.totalCachedTokens > 0
        ? `; ${Math.floor(options.totalCachedTokens).toLocaleString("en-US")} cached`
        : ""
    lines.push(
      `- **Tokens:** ${inputTok.toLocaleString("en-US")} in / ${outputTok.toLocaleString("en-US")} out (${totalTok.toLocaleString("en-US")} total${cachedPart})`
    )
  }
  if (subagents.length > 0) {
    const completedCount = subagents.filter((s) => s.status === "completed").length
    lines.push(`- **Subagents:** ${subagents.length} (${completedCount} completed)`)
  }
  lines.push("", "---", "")
  let turn = 0
  const history = options.history
  for (let i = 0; i < history.length; i += 1) {
    const msg = history[i]!
    if (msg.role === "user") {
      turn += 1
      lines.push(`## Turn ${turn} — User`, "", msg.content, "")
      continue
    }
    if (msg.role === "assistant") {
      lines.push(`### Assistant`, "")
      const reasoning = msg.reasoningContent?.trim()
      if (reasoning && reasoning.length > 0) {
        const boundedReasoning =
          reasoning.length > MAX_MARKDOWN_REASONING_CHARS
            ? `${reasoning.slice(0, MAX_MARKDOWN_REASONING_CHARS).trimEnd()}… [truncated]`
            : reasoning
        lines.push(
          "<details>",
          `<summary>Reasoning (${reasoning.length.toLocaleString("en-US")} chars)</summary>`,
          "",
          boundedReasoning,
          "",
          "</details>",
          ""
        )
      }
      if (msg.content.trim().length > 0) {
        lines.push(msg.content, "")
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        const expectedCallIds = new Set(msg.toolCalls.map((call) => call.id))
        const resultsByCallId = new Map<string, ChatMessage>()
        const positionalResults: Array<ChatMessage> = []
        while (i + 1 < history.length && history[i + 1]!.role === "tool") {
          const toolMsg = history[i + 1]!
          const callId = toolMsg.toolCallId ?? ""
          if (callId.length > 0 && !expectedCallIds.has(callId)) {
            break
          }
          i += 1
          if (callId.length > 0) {
            resultsByCallId.set(callId, toolMsg)
          } else {
            positionalResults.push(toolMsg)
          }
        }
        if (includeToolCalls) {
          lines.push("**Tool calls:**", "")
          let positionalIndex = 0
          for (const call of msg.toolCalls) {
            const toolMsg =
              resultsByCallId.get(call.id) ??
              (positionalIndex < positionalResults.length
                ? positionalResults[positionalIndex++]
                : undefined)
            const meta = metaLookup.get(call.id)
            const formattedArgs = formatMarkdownToolArguments(call.arguments)
            const callCode = wrapMarkdownCodeSpan(`${call.name}(${formattedArgs})`)
            const parsedSubagent = toolMsg
              ? parseMarkdownSubagentResult(toolMsg.content)
              : undefined
            const matchedSubagent =
              call.name === "agent" || parsedSubagent !== undefined
                ? matchSubagentForMarkdownToolCall(
                    call.arguments,
                    parsedSubagent,
                    subagents,
                    matchedSubagentIds
                  )
                : undefined
            const suffixes: Array<string> = []
            if (meta?.ok !== undefined) {
              suffixes.push(meta.ok ? "**ok**" : "**error**")
            } else if (toolMsg !== undefined) {
              suffixes.push(isMarkdownToolError(toolMsg.content) ? "**error**" : "**ok**")
            }
            const durationMs =
              meta?.durationMs ??
              parsedSubagent?.durationMs ??
              matchedSubagent?.durationMs ??
              (toolMsg ? extractDurationMsFromToolContent(toolMsg.content) : undefined)
            if (durationMs !== undefined) {
              suffixes.push(formatMarkdownDuration(durationMs))
            }
            const subagentInfo = formatSubagentInlineMetadata(parsedSubagent, matchedSubagent)
            if (subagentInfo) {
              suffixes.push(subagentInfo)
            }
            const preview =
              (meta?.preview && meta.preview.trim().length > 0
                ? truncateInlineText(meta.preview, MAX_MARKDOWN_RESULT_PREVIEW_CHARS)
                : undefined) ??
              (toolMsg ? extractToolPreview(toolMsg.content, parsedSubagent) : undefined)
            if (preview) {
              suffixes.push(wrapMarkdownCodeSpan(preview))
            }
            lines.push(
              suffixes.length > 0 ? `- ${callCode} — ${suffixes.join(" · ")}` : `- ${callCode}`
            )
          }
          lines.push("")
        }
      }
      continue
    }
    if (msg.role === "tool" && includeToolCalls) {
      const parsedSubagent = parseMarkdownSubagentResult(msg.content)
      const matchedSubagent = parsedSubagent?.id
        ? subagents.find((s) => s.id === parsedSubagent.id)
        : undefined
      const label = msg.toolName ?? msg.toolCallId ?? "tool"
      const status = isMarkdownToolError(msg.content) ? "**error**" : "**ok**"
      const suffixes: Array<string> = [status]
      const durationMs =
        parsedSubagent?.durationMs ??
        matchedSubagent?.durationMs ??
        extractDurationMsFromToolContent(msg.content)
      if (durationMs !== undefined) {
        suffixes.push(formatMarkdownDuration(durationMs))
      }
      const subagentInfo = formatSubagentInlineMetadata(parsedSubagent, matchedSubagent)
      if (subagentInfo) {
        suffixes.push(subagentInfo)
      }
      const preview = extractToolPreview(msg.content, parsedSubagent)
      if (preview) {
        suffixes.push(wrapMarkdownCodeSpan(preview))
      }
      lines.push(`- Tool result ${wrapMarkdownCodeSpan(label)} — ${suffixes.join(" · ")}`, "")
    }
  }
  if (subagents.length > 0) {
    lines.push("## Subagents", "")
    for (const sub of subagents) {
      const details: Array<string> = []
      if (sub.model) details.push(`model=${wrapMarkdownCodeSpan(sub.model)}`)
      if (sub.toolCount !== undefined) {
        details.push(`${sub.toolCount} ${sub.toolCount === 1 ? "tool" : "tools"}`)
      }
      if (sub.tokenCount !== undefined && sub.tokenCount > 0) {
        details.push(`${sub.tokenCount.toLocaleString("en-US")} tok`)
      }
      if (sub.durationMs !== undefined) {
        details.push(formatMarkdownDuration(sub.durationMs))
      }
      if (sub.sidechainTranscriptPath) {
        details.push(`sidechain: ${wrapMarkdownCodeSpan(sub.sidechainTranscriptPath)}`)
      }
      if (sub.worktreePath) {
        details.push(`worktree: ${wrapMarkdownCodeSpan(sub.worktreePath)}`)
      }
      const descPart = sub.description.trim().length > 0 ? ` — ${sub.description.trim()}` : ""
      const detailPart = details.length > 0 ? ` · ${details.join(" · ")}` : ""
      lines.push(
        `- ${wrapMarkdownCodeSpan(sub.id)} (${sub.subagentType}, ${sub.status})${descPart}${detailPart}`
      )
    }
    lines.push("")
  }
  return `${lines.join("\n")}\n`
}
export function exportConversationMarkdown(
  options: ExportConversationMarkdownOptions
): ExportedMarkdownResult {
  const homeDir = options.homeDir ?? os.homedir()
  const content = formatConversationMarkdown(options)
  const rawTarget = options.outputPath?.trim()
  let filePath: string
  if (rawTarget && rawTarget.length > 0) {
    const expanded =
      rawTarget === "~"
        ? homeDir
        : rawTarget.startsWith("~/")
          ? path.join(homeDir, rawTarget.slice(2))
          : rawTarget
    filePath = path.isAbsolute(expanded) ? expanded : path.resolve(options.cwd, expanded)
  } else {
    const safeId = options.sessionId.replace(/[^a-zA-Z0-9_-]/g, "_") || "session"
    filePath = path.join(resolveMarkdownExportsDir(homeDir), `psionic-session-${safeId}.md`)
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, "utf8")
  return { filePath, bytes: Buffer.byteLength(content, "utf8") }
}
