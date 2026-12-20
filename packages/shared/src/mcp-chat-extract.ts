import { Option, Schema } from "effect"
import {
  extractMcpAppUiMeta,
  McpAppCspConfigSchema,
  McpAppDisplayModeSchema,
  resolveBuiltInMcpAppHtml,
  shouldEnforceZeroNetworkMcpApp
} from "./mcp-apps.ts"

const JsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeJsonRecordOption = Schema.decodeUnknownOption(JsonRecordSchema)

/**
 * Browser-safe schemas and pure extractors for inline MCP `2026-07-28`
 * Multi-Round-Trip Elicitations (`input_required`), MCP OAuth sign-in prompts
 * (`auth_required`), and MCP Apps (`_meta.ui.resourceUri`) embedded in chat
 * tool results or attached directly to `ChatMessage` rows.
 */

export const McpMessageElicitationField = Schema.Struct({
  name: Schema.String,
  type: Schema.Literals(["string", "number", "integer", "boolean"]),
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
  defaultValue: Schema.optional(Schema.String),
  enumValues: Schema.optional(Schema.Array(Schema.String)),
  enumLabels: Schema.optional(Schema.Array(Schema.String)),
  format: Schema.optional(Schema.String)
})
export type McpMessageElicitationField = typeof McpMessageElicitationField.Type

export const McpMessageElicitation = Schema.Struct({
  requestKey: Schema.String,
  mode: Schema.Literals(["form", "url", "oauth"]),
  title: Schema.optional(Schema.String),
  serverName: Schema.optional(Schema.String),
  connectorId: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  message: Schema.String,
  fields: Schema.optional(Schema.Array(McpMessageElicitationField)),
  url: Schema.optional(Schema.String),
  elicitationId: Schema.optional(Schema.String),
  requestState: Schema.optional(Schema.String),
  toolArgumentsJson: Schema.optional(Schema.String),
  scopes: Schema.optional(Schema.Array(Schema.String))
})
export type McpMessageElicitation = typeof McpMessageElicitation.Type

export const McpMessageApp = Schema.Struct({
  id: Schema.String,
  resourceUri: Schema.String,
  title: Schema.String,
  serverName: Schema.optional(Schema.String),
  connectorId: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  html: Schema.optional(Schema.String),
  toolResultJson: Schema.optional(Schema.String),
  prefersBorder: Schema.optional(Schema.Boolean),
  initialHeight: Schema.optional(Schema.Number),
  csp: Schema.optional(McpAppCspConfigSchema),
  surfaces: Schema.optional(Schema.Array(McpAppDisplayModeSchema)),
  defaultDisplayMode: Schema.optional(McpAppDisplayModeSchema),
  zeroNetwork: Schema.optional(Schema.Boolean),
  terminated: Schema.optional(Schema.Boolean),
  terminatedReason: Schema.optional(Schema.String)
})
export type McpMessageApp = typeof McpMessageApp.Type

type JsonRec = Record<string, unknown>

const asRecord = (value: unknown): JsonRec | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRec)
    : null

const readNonEmptyString = (rec: JsonRec | null, key: string): string | undefined => {
  if (!rec) return undefined
  const v = rec[key]
  if (typeof v !== "string") return undefined
  const trimmed = v.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

const readStringArray = (value: unknown): ReadonlyArray<string> | undefined => {
  if (!Array.isArray(value)) return undefined
  const out = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
  return out.length > 0 ? out : undefined
}

/**
 * Attempts to parse a JSON object from a tool output string. Handles both pure
 * JSON strings and outputs containing a trailing/fenced JSON object block.
 */
const parseToolOutputJsonObject = (raw: string): JsonRec | null => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    const decoded = decodeJsonRecordOption(trimmed)
    if (Option.isSome(decoded)) return decoded.value
  }

  // Try fenced ```json ... ``` blocks
  const fenceRe = /```(?:json)?\s*\n([\s\S]*?)\n```/gi
  let match: RegExpExecArray | null = fenceRe.exec(trimmed)
  while (match !== null) {
    const candidate = match[1]?.trim() ?? ""
    if (candidate.startsWith("{")) {
      const decoded = decodeJsonRecordOption(candidate)
      if (Option.isSome(decoded)) return decoded.value
    }
    match = fenceRe.exec(trimmed)
  }

  // Try extracting an inline JSON object if it clearly carries MCP markers
  if (
    trimmed.includes("\"_meta\"") ||
    trimmed.includes("\"inputRequests\"") ||
    trimmed.includes("\"auth_required\"") ||
    trimmed.includes("\"input_required\"")
  ) {
    const firstBrace = trimmed.indexOf("{")
    const lastBrace = trimmed.lastIndexOf("}")
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      const decoded = decodeJsonRecordOption(trimmed.slice(firstBrace, lastBrace + 1))
      if (Option.isSome(decoded)) return decoded.value
    }
  }

  return null
}

const parseSchemaFields = (
  requestedSchemaRaw: unknown
): ReadonlyArray<McpMessageElicitationField> => {
  const schemaRec = asRecord(requestedSchemaRaw)
  if (!schemaRec) return []
  const propsRec = asRecord(schemaRec["properties"])
  if (!propsRec) return []
  const requiredSet = new Set(readStringArray(schemaRec["required"]) ?? [])
  const fields: Array<McpMessageElicitationField> = []

  for (const [name, rawField] of Object.entries(propsRec)) {
    const f = asRecord(rawField)
    if (!f) continue
    const rawType = readNonEmptyString(f, "type")
    const type: McpMessageElicitationField["type"] =
      rawType === "number" || rawType === "integer" || rawType === "boolean"
        ? rawType
        : "string"
    const title = readNonEmptyString(f, "title")
    const description = readNonEmptyString(f, "description")
    const format = readNonEmptyString(f, "format")
    const rawDefault = f["default"]
    const defaultValue =
      typeof rawDefault === "string" ||
      typeof rawDefault === "number" ||
      typeof rawDefault === "boolean"
        ? String(rawDefault)
        : undefined
    const enumValues = readStringArray(f["enum"])
    const enumLabels = readStringArray(f["enumNames"])

    fields.push({
      name,
      type,
      ...(title !== undefined ? { title } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(requiredSet.has(name) ? { required: true } : {}),
      ...(defaultValue !== undefined ? { defaultValue } : {}),
      ...(enumValues !== undefined ? { enumValues: [...enumValues] } : {}),
      ...(enumLabels !== undefined ? { enumLabels: [...enumLabels] } : {}),
      ...(format !== undefined ? { format } : {})
    })
  }

  return fields
}

/**
 * Extracts MCP `2026-07-28` MRTR `input_required` elicitation cards and MCP OAuth
 * `auth_required` sign-in prompts from a raw tool output string.
 */
export const extractMcpElicitationsFromToolOutput = (
  output: string,
  meta?: { readonly toolId?: string | undefined; readonly command?: string | undefined }
): ReadonlyArray<McpMessageElicitation> => {
  const obj = parseToolOutputJsonObject(output)
  if (!obj) return []

  const connectorId = readNonEmptyString(obj, "connectorId")
  const connectorName =
    readNonEmptyString(obj, "connectorName") ??
    readNonEmptyString(obj, "serverName") ??
    connectorId
  const toolName = readNonEmptyString(obj, "toolName") ?? meta?.command
  const requestState = readNonEmptyString(obj, "requestState")
  const toolArgsRaw = asRecord(obj["arguments"])
  const toolArgumentsJson = toolArgsRaw ? JSON.stringify(toolArgsRaw) : undefined

  // 1. MCP OAuth sign-in challenge (`status: "auth_required"` or `resultType: "auth_required"`)
  if (obj["status"] === "auth_required" || obj["resultType"] === "auth_required") {
    const authorizeUrl =
      readNonEmptyString(obj, "authorizeUrl") ??
      readNonEmptyString(obj, "authorizationUrl") ??
      readNonEmptyString(obj, "url")
    const reason =
      readNonEmptyString(obj, "reason") ??
      readNonEmptyString(obj, "message") ??
      `Log in to ${connectorName ?? "this MCP server"} to continue.`
    const scopes = readStringArray(obj["scopes"])
    const keyBase = connectorId ?? connectorName ?? meta?.toolId ?? "mcp"
    return [
      {
        requestKey: `oauth:${keyBase}`,
        mode: "oauth",
        title: `Log in to ${connectorName ?? "MCP Server"}`,
        ...(connectorName !== undefined ? { serverName: connectorName } : {}),
        ...(connectorId !== undefined ? { connectorId } : {}),
        ...(toolName !== undefined ? { toolName } : {}),
        message: reason,
        ...(authorizeUrl !== undefined ? { url: authorizeUrl } : {}),
        ...(scopes !== undefined ? { scopes: [...scopes] } : {})
      }
    ]
  }

  // 2. MCP 2026-07-28 MRTR `input_required` (`elicitation/create` in form or url mode)
  const isInputRequired =
    obj["status"] === "input_required" || obj["resultType"] === "input_required"
  if (!isInputRequired) return []

  const inputRequests = asRecord(obj["inputRequests"])
  if (!inputRequests) return []

  const out: Array<McpMessageElicitation> = []
  for (const [key, rawReq] of Object.entries(inputRequests)) {
    const reqRec = asRecord(rawReq)
    if (!reqRec) continue
    const params =
      reqRec["method"] === "elicitation/create"
        ? asRecord(reqRec["params"])
        : reqRec["method"] === undefined
          ? reqRec
          : null
    if (!params) continue

    const message =
      readNonEmptyString(params, "message") ?? "Additional input is required to continue."
    const mode = readNonEmptyString(params, "mode") === "url" ? "url" : "form"
    const title =
      readNonEmptyString(params, "title") ??
      (connectorName
        ? mode === "url"
          ? `${connectorName} Authorization Required`
          : `${connectorName} Input Required`
        : undefined)

    if (mode === "url") {
      const url = readNonEmptyString(params, "url")
      const elicitationId =
        readNonEmptyString(params, "elicitationId") ?? readNonEmptyString(obj, "elicitationId")
      out.push({
        requestKey: key,
        mode: "url",
        ...(title !== undefined ? { title } : {}),
        ...(connectorName !== undefined ? { serverName: connectorName } : {}),
        ...(connectorId !== undefined ? { connectorId } : {}),
        ...(toolName !== undefined ? { toolName } : {}),
        message,
        ...(url !== undefined ? { url } : {}),
        ...(elicitationId !== undefined ? { elicitationId } : {}),
        ...(requestState !== undefined ? { requestState } : {}),
        ...(toolArgumentsJson !== undefined ? { toolArgumentsJson } : {})
      })
    } else {
      const fields = parseSchemaFields(params["requestedSchema"])
      out.push({
        requestKey: key,
        mode: "form",
        ...(title !== undefined ? { title } : {}),
        ...(connectorName !== undefined ? { serverName: connectorName } : {}),
        ...(connectorId !== undefined ? { connectorId } : {}),
        ...(toolName !== undefined ? { toolName } : {}),
        message,
        fields: [...fields],
        ...(requestState !== undefined ? { requestState } : {}),
        ...(toolArgumentsJson !== undefined ? { toolArgumentsJson } : {})
      })
    }
  }

  return out
}

const extractEmbeddedAppHtml = (container: JsonRec): string | undefined => {
  const meta = asRecord(container["_meta"])
  const ui = asRecord(meta?.["ui"])
  const directHtml = readNonEmptyString(ui, "html") ?? readNonEmptyString(container, "html")
  if (directHtml !== undefined) return directHtml

  const content = container["content"]
  if (Array.isArray(content)) {
    for (const item of content) {
      const itemRec = asRecord(item)
      if (!itemRec) continue
      const mime = (readNonEmptyString(itemRec, "mimeType") ?? "").toLowerCase()
      const text = readNonEmptyString(itemRec, "text")
      if (text !== undefined && (mime.includes("profile=mcp-app") || mime.includes("text/html"))) {
        return text
      }
      const resRec = asRecord(itemRec["resource"])
      if (resRec) {
        const resMime = (readNonEmptyString(resRec, "mimeType") ?? "").toLowerCase()
        const resText = readNonEmptyString(resRec, "text")
        if (
          resText !== undefined &&
          (resMime.includes("profile=mcp-app") || resMime.includes("text/html"))
        ) {
          return resText
        }
      }
    }
  }
  return undefined
}

const formatAppTitle = (
  resourceUri: string,
  connectorName: string | undefined,
  toolName: string | undefined
): string => {
  if (connectorName && toolName) return `${connectorName} · ${toolName}`
  if (connectorName) return `${connectorName} App`
  if (toolName) return toolName
  const stripped = resourceUri.replace(/^ui:\/\//i, "").trim()
  return stripped.length > 0 ? stripped : "MCP App"
}

/**
 * Extracts an inline `McpMessageApp` descriptor whenever a tool result includes
 * `_meta.ui.resourceUri` (either directly on the result or nested under `result._meta.ui`).
 */
export const extractMcpAppFromToolOutput = (
  output: string,
  meta?: { readonly toolId?: string | undefined; readonly command?: string | undefined }
): McpMessageApp | null => {
  const root = parseToolOutputJsonObject(output)
  if (!root) return null

  const nestedResult = asRecord(root["result"])
  const resultContainer =
    extractMcpAppUiMeta(root) !== null
      ? root
      : nestedResult !== null && extractMcpAppUiMeta(nestedResult) !== null
        ? nestedResult
        : null
  if (!resultContainer) return null

  const uiMeta = extractMcpAppUiMeta(resultContainer)
  if (!uiMeta || uiMeta.resourceUri.trim().length === 0) return null

  const connectorId = readNonEmptyString(root, "connectorId")
  const serverName =
    readNonEmptyString(root, "connectorName") ??
    readNonEmptyString(root, "serverName") ??
    connectorId
  const toolName = readNonEmptyString(root, "toolName") ?? meta?.command
  const builtInHtml = resolveBuiltInMcpAppHtml(uiMeta.resourceUri)
  const embeddedHtml =
    builtInHtml ??
    extractEmbeddedAppHtml(resultContainer) ??
    extractEmbeddedAppHtml(root) ??
    undefined
  const enforcedZeroNetwork = shouldEnforceZeroNetworkMcpApp(
    {
      resourceUri: uiMeta.resourceUri,
      csp: uiMeta.csp,
      zeroNetwork: uiMeta.zeroNetwork
    },
    { allowTrustedBuiltInNetwork: builtInHtml !== null }
  )
  const uiRecord = asRecord(asRecord(resultContainer["_meta"])?.["ui"])
  const terminated =
    uiRecord?.["terminated"] === true ||
    resultContainer["terminated"] === true ||
    root["terminated"] === true
      ? true
      : undefined
  const terminatedReason =
    readNonEmptyString(uiRecord, "terminatedReason") ??
    readNonEmptyString(resultContainer, "terminatedReason") ??
    readNonEmptyString(root, "terminatedReason")
  const structuredPayload =
    resultContainer["structuredContent"] !== undefined
      ? resultContainer["structuredContent"]
      : resultContainer

  return {
    id: meta?.toolId ? `${meta.toolId}:${uiMeta.resourceUri}` : uiMeta.resourceUri,
    resourceUri: uiMeta.resourceUri,
    title: formatAppTitle(uiMeta.resourceUri, serverName, toolName),
    ...(serverName !== undefined ? { serverName } : {}),
    ...(connectorId !== undefined ? { connectorId } : {}),
    ...(toolName !== undefined ? { toolName } : {}),
    ...(embeddedHtml !== undefined ? { html: embeddedHtml } : {}),
    toolResultJson: JSON.stringify(structuredPayload),
    ...(uiMeta.prefersBorder !== undefined ? { prefersBorder: uiMeta.prefersBorder } : {}),
    ...(uiMeta.csp !== undefined ? { csp: uiMeta.csp } : {}),
    ...(uiMeta.surfaces !== undefined && uiMeta.surfaces.length > 0
      ? { surfaces: [...uiMeta.surfaces] }
      : {}),
    ...(uiMeta.defaultDisplayMode !== undefined
      ? { defaultDisplayMode: uiMeta.defaultDisplayMode }
      : {}),
    zeroNetwork: enforcedZeroNetwork,
    ...(terminated !== undefined ? { terminated } : {}),
    ...(terminatedReason !== undefined ? { terminatedReason } : {})
  }
}

export interface ExtractableToolCall {
  readonly id: string
  readonly command: string
  readonly output: string
}

export interface ExtractableActivityItem {
  readonly id: string
  readonly command?: string | undefined
  readonly output?: string | undefined
}

export interface ExtractableChatMessage {
  readonly id: string
  readonly tools: ReadonlyArray<ExtractableToolCall>
  readonly activity?: ReadonlyArray<ExtractableActivityItem> | undefined
  readonly mcpElicitations?: ReadonlyArray<McpMessageElicitation> | undefined
  readonly mcpApps?: ReadonlyArray<McpMessageApp> | undefined
}

/**
 * Returns all deduplicated MCP elicitation & OAuth sign-in prompts attached to
 * or emitted by tool calls in a `ChatMessage`.
 */
export const extractMessageMcpElicitations = (
  msg: ExtractableChatMessage
): ReadonlyArray<McpMessageElicitation> => {
  const seen = new Set<string>()
  const out: Array<McpMessageElicitation> = []

  const add = (item: McpMessageElicitation) => {
    const key = `${item.mode}:${item.connectorId ?? ""}:${item.requestKey}`
    if (seen.has(key)) return
    seen.add(key)
    out.push(item)
  }

  for (const explicit of msg.mcpElicitations ?? []) {
    add(explicit)
  }

  for (const tool of msg.tools) {
    if (tool.output.length === 0) continue
    for (const item of extractMcpElicitationsFromToolOutput(tool.output, {
      toolId: tool.id,
      command: tool.command
    })) {
      add(item)
    }
  }

  for (const act of msg.activity ?? []) {
    if (!act.output || act.output.length === 0) continue
    for (const item of extractMcpElicitationsFromToolOutput(act.output, {
      toolId: act.id,
      command: act.command ?? ""
    })) {
      add(item)
    }
  }

  return out
}

/**
 * Returns all deduplicated inline MCP Apps (`_meta.ui.resourceUri`) attached to
 * or emitted by tool calls in a `ChatMessage`.
 */
export const extractMessageMcpApps = (
  msg: ExtractableChatMessage
): ReadonlyArray<McpMessageApp> => {
  const seen = new Set<string>()
  const out: Array<McpMessageApp> = []

  const add = (app: McpMessageApp) => {
    const key = `${app.connectorId ?? ""}:${app.resourceUri}:${app.id}`
    if (seen.has(key)) return
    seen.add(key)
    out.push(app)
  }

  for (const explicit of msg.mcpApps ?? []) {
    add(explicit)
  }

  for (const tool of msg.tools) {
    if (tool.output.length === 0) continue
    const app = extractMcpAppFromToolOutput(tool.output, {
      toolId: tool.id,
      command: tool.command
    })
    if (app) add(app)
  }

  for (const act of msg.activity ?? []) {
    if (!act.output || act.output.length === 0) continue
    const app = extractMcpAppFromToolOutput(act.output, {
      toolId: act.id,
      command: act.command ?? ""
    })
    if (app) add(app)
  }

  return out
}
