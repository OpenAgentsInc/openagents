/**
 * Cache-Safe Deferred Dynamic Tool Discovery, Compact `<dynamic_tool_catalog>` Formatting,
 * and Stage-4 (`PLG-04`) In-History Capability Disclosure Proxies.
 */
import {
  WorkspaceMcpBudget,
  type CapabilityCatalogCandidate
} from "@openagentsinc/agent/plugin/dynamicCapabilityDisclosure.ts"
import type {
  CapabilityProvenanceItem,
  ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { WorkspaceTool } from "../../tools/workspaceTools.ts"
import {
  CALL_DYNAMIC_TOOL_NAME,
  GET_DYNAMIC_TOOLS_NAME,
  SEARCH_CAPABILITIES_NAME,
  SELECT_TOOLS_NAME,
  UNLOAD_TOOLS_NAME,
  USE_CAPABILITY_NAME,
  compareToolsByName,
  extractToolNamespaceAndShortName,
  isMcpCandidateTool,
  lexicalToolMatchScore,
  mergeDeferredToolCandidates
} from "./surfaceConstantsAndScoring.ts"

const GetDynamicToolsInputFromString = Schema.fromJsonString(
  Schema.Struct({
    query: Schema.optionalKey(Schema.String),
    pattern: Schema.optionalKey(Schema.String),
    namespace: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    names: Schema.optionalKey(Schema.Array(Schema.String)),
    select: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
    toolName: Schema.optionalKey(Schema.String),
    limit: Schema.optionalKey(Schema.Number)
  })
)

const CallDynamicToolInputFromString = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    namespace: Schema.optionalKey(Schema.String),
    toolName: Schema.optionalKey(Schema.String),
    tool_name: Schema.optionalKey(Schema.String),
    arguments: Schema.optionalKey(Schema.Json),
    args: Schema.optionalKey(Schema.Json)
  })
)

const SEARCH_STOP_WORDS = new Set<string>([
  "the",
  "to",
  "in",
  "on",
  "of",
  "for",
  "and",
  "or",
  "with",
  "by",
  "from",
  "an",
  "is",
  "are",
  "how",
  "can",
  "do",
  "my",
  "this",
  "that"
])

const SMALL_DEFERRED_CATALOG_MAX = 40
const DEFAULT_CATALOG_MCP_LINE_CAP = 64
const DEFAULT_TURN0_CATALOG_SUMMARY_CHARS = 76

export function summarizeToolDescription(description: string, maxChars = 132): string {
  const normalized = description.replace(/\s+/g, " ").trim()
  if (normalized.length === 0) return "Deferred tool."

  let firstSentence = normalized
  const boundaryRe = /[.!?]\)?(?=\s+[A-Z`(]|$)/g
  let match: RegExpExecArray | null
  while ((match = boundaryRe.exec(normalized)) !== null) {
    const endIdx = match.index + match[0].length
    const prefixLow = normalized.slice(Math.max(0, match.index - 4), match.index + 1).toLowerCase()
    if (prefixLow.endsWith("e.g.") || prefixLow.endsWith("i.e.") || prefixLow.endsWith("etc.")) {
      continue
    }
    firstSentence = normalized.slice(0, endIdx).trim()
    break
  }

  if (firstSentence.length <= maxChars) return firstSentence
  const slice = firstSentence.slice(0, Math.max(24, maxChars - 1))
  const wordEnd = slice.lastIndexOf(" ")
  let clipped = (wordEnd >= 32 ? slice.slice(0, wordEnd) : slice).trimEnd()
  const backtickCount = (clipped.match(/`/g) ?? []).length
  if (backtickCount % 2 === 1) {
    clipped = `${clipped}\``
  }
  return `${clipped}…`
}

function parseSelectToolNames(rawExpr: string): ReadonlyArray<string> | undefined {
  const trimmed = rawExpr.trim()
  const selectMatch = /^select\s*:\s*(.+)$/i.exec(trimmed)
  if (!selectMatch) return undefined
  const names = selectMatch[1]!
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  return names.length > 0 ? names : undefined
}

function serializeDeferredToolSchema(tool: WorkspaceTool) {
  const meta = extractToolNamespaceAndShortName(tool)
  return {
    name: tool.name,
    namespace: meta.namespace,
    shortName: meta.shortName,
    origin: tool.origin,
    description: tool.description,
    readOnly: tool.readOnly,
    destructive: tool.destructive,
    parameters: tool.parameters
  }
}

export function scoreDeferredToolSearch(rawQuery: string, tool: WorkspaceTool): number {
  const trimmed = rawQuery.trim()
  if (trimmed.length === 0) return 0

  const queryLower = trimmed.toLowerCase()
  const meta = extractToolNamespaceAndShortName(tool)
  const nameLow = tool.name.toLowerCase()
  const shortLow = meta.shortName.toLowerCase()
  const nsLow = meta.namespace.toLowerCase()
  const descLow = tool.description.toLowerCase()
  const haystack = `${nameLow} ${nsLow} ${shortLow} ${descLow}`

  const lexical = lexicalToolMatchScore(queryLower, tool)
  const lexicalSignal = lexical > 0.1 ? lexical : 0

  let exactSignal = 0
  if (nameLow === queryLower || shortLow === queryLower) {
    exactSignal = 2.5
  } else if (
    queryLower.length >= 2 &&
    (nameLow.includes(queryLower) || shortLow.includes(queryLower))
  ) {
    exactSignal = 1.2
  } else if (queryLower.length >= 3 && nsLow === queryLower) {
    exactSignal = 0.85
  }

  let regexSignal = 0
  if (/[\\^$*+?()[\]{}|]/.test(trimmed)) {
    try {
      const rx = new RegExp(trimmed, "i")
      if (rx.test(tool.name) || rx.test(meta.shortName)) {
        regexSignal = 1.0
      } else if (rx.test(haystack)) {
        regexSignal = 0.55
      }
    } catch {
      // Invalid regex pattern — fall through to lexical + token scoring.
    }
  } else if (queryLower.length >= 3 && descLow.includes(queryLower)) {
    regexSignal = 0.45
  }

  const rawTokens = queryLower
    .split(/[^a-z0-9_@.]+/)
    .map((t) => t.replace(/^\.+|\.+$/g, ""))
    .filter((t) => t.length >= 2)
  const filteredTokens = rawTokens.filter((t) => !SEARCH_STOP_WORDS.has(t))
  const queryTokens = filteredTokens.length > 0 ? filteredTokens : rawTokens

  const nameParts = new Set(
    `${nameLow}_${shortLow}`.split(/[^a-z0-9]+/).filter((p) => p.length > 0)
  )

  let tokenScore = 0
  let matchedTokens = 0
  let nameTokenMatches = 0

  for (const tok of queryTokens) {
    const cleanTok = tok.startsWith("@") ? tok.slice(1) : tok
    const singular =
      cleanTok.length >= 4 && cleanTok.endsWith("s") ? cleanTok.slice(0, -1) : cleanTok
    const stem = cleanTok.length >= 6 ? cleanTok.slice(0, 6) : undefined

    if (nameParts.has(cleanTok) || (singular !== cleanTok && nameParts.has(singular))) {
      tokenScore += 0.48
      matchedTokens += 1
      nameTokenMatches += 1
      continue
    }
    if (
      cleanTok.length >= 3 &&
      (nameLow.includes(cleanTok) ||
        nsLow.includes(cleanTok) ||
        (stem !== undefined && nameLow.includes(stem)))
    ) {
      tokenScore += 0.32
      matchedTokens += 1
      nameTokenMatches += 1
      continue
    }
    if (
      descLow.includes(tok) ||
      descLow.includes(cleanTok) ||
      (singular !== cleanTok && descLow.includes(singular)) ||
      (stem !== undefined && descLow.includes(stem))
    ) {
      tokenScore += 0.18
      matchedTokens += 1
    }
  }

  if (queryTokens.length > 0 && matchedTokens > 0) {
    tokenScore += (matchedTokens / queryTokens.length) * 0.35
  }

  if (
    lexicalSignal === 0 &&
    exactSignal === 0 &&
    regexSignal === 0 &&
    nameTokenMatches === 0 &&
    queryTokens.length >= 3 &&
    matchedTokens < Math.min(2, queryTokens.length)
  ) {
    return 0
  }

  if (lexicalSignal === 0 && exactSignal === 0 && regexSignal === 0 && matchedTokens === 0) {
    return 0
  }

  return lexicalSignal * 1.6 + exactSignal + regexSignal + tokenScore
}

export type ResolvedDeferredToolInvocation =
  | {
      readonly ok: true
      readonly tool: WorkspaceTool
      readonly targetRawArgs: string
      readonly summary: string
    }
  | {
      readonly ok: false
      readonly error: string
    }

export function parseDeferredToolInvocation(
  rawArgs: string,
  candidates: ReadonlyArray<WorkspaceTool>
): ResolvedDeferredToolInvocation {
  const decoded = Schema.decodeOption(CallDynamicToolInputFromString)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) {
    return {
      ok: false,
      error: `Invalid arguments for ${CALL_DYNAMIC_TOOL_NAME}: expected JSON object with 'name' and optional 'arguments'.`
    }
  }

  const input = decoded.value
  const requestedName = (input.name ?? input.id ?? input.toolName ?? input.tool_name ?? "").trim()
  const requestedNs = (input.namespace ?? "").trim()

  if (requestedName.length === 0) {
    return {
      ok: false,
      error: `Missing required 'name' parameter in ${CALL_DYNAMIC_TOOL_NAME}. Call ${GET_DYNAMIC_TOOLS_NAME} to list available deferred tools.`
    }
  }

  let target: WorkspaceTool | undefined
  target = candidates.find((t) => t.name === requestedName)

  if (!target) {
    const low = requestedName.toLowerCase()
    target = candidates.find((t) => t.name.toLowerCase() === low)
  }

  if (!target && requestedNs.length > 0) {
    const nsLow = requestedNs.toLowerCase()
    const toolLow = requestedName.toLowerCase()
    target = candidates.find((t) => {
      const meta = extractToolNamespaceAndShortName(t)
      return meta.namespace.toLowerCase() === nsLow && meta.shortName.toLowerCase() === toolLow
    })
  }

  if (!target) {
    const toolLow = requestedName.toLowerCase()
    const shortMatches = candidates.filter(
      (t) => extractToolNamespaceAndShortName(t).shortName.toLowerCase() === toolLow
    )
    if (shortMatches.length === 1) {
      target = shortMatches[0]
    } else if (shortMatches.length > 1) {
      return {
        ok: false,
        error: `Ambiguous dynamic tool '${requestedName}' matches multiple tools (${shortMatches.map((t) => t.name).join(", ")}). Pass the full 'name' from ${GET_DYNAMIC_TOOLS_NAME}.`
      }
    }
  }

  if (!target) {
    return {
      ok: false,
      error: `Unknown dynamic tool '${requestedName}'. Call ${GET_DYNAMIC_TOOLS_NAME} to search available deferred tools.`
    }
  }

  const rawInner = input.arguments ?? input.args
  let targetRawArgs = "{}"
  if (typeof rawInner === "string") {
    targetRawArgs = rawInner.trim().length > 0 ? rawInner.trim() : "{}"
  } else if (typeof rawInner === "object" && rawInner !== null && !Array.isArray(rawInner)) {
    targetRawArgs = JSON.stringify(rawInner)
  }

  return {
    ok: true,
    tool: target,
    targetRawArgs,
    summary: `${target.name}(${target.summarizeArgs(targetRawArgs)})`
  }
}

export type DeferredToolCandidateSource =
  | ReadonlyArray<WorkspaceTool>
  | (() => ReadonlyArray<WorkspaceTool>)

function resolveCandidatePool(source: DeferredToolCandidateSource): ReadonlyArray<WorkspaceTool> {
  const raw = typeof source === "function" ? source() : source
  return mergeDeferredToolCandidates(raw, [])
}

export function createGetDynamicToolsMetaTool(
  candidatesSource: DeferredToolCandidateSource
): WorkspaceTool {
  return {
    name: GET_DYNAMIC_TOOLS_NAME,
    description:
      "Search and inspect full JSON Schemas for deferred built-in and connected MCP tools without bloating the static tool prefix. Pass 'query' (natural keywords or 'select:tool_a,tool_b' for exact schemas), 'pattern' (regex), 'namespace' (MCP server name), 'name' (exact tool name), or '{}' / '*' for a catalog overview.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Keyword/natural-language query, 'select:<name1>,<name2>' exact tool list, or '*' for full catalog"
        },
        pattern: {
          type: "string",
          description: "Optional regex pattern to match tool names, namespaces, or descriptions"
        },
        namespace: {
          type: "string",
          description: "Optional MCP server namespace filter (e.g. 'stripe', 'github', 'builtin')"
        },
        name: {
          type: "string",
          description:
            "Optional exact tool name (or comma-separated names) to retrieve full JSON Schemas"
        },
        toolName: {
          type: "string",
          description: "Optional short tool name within an MCP namespace"
        },
        limit: {
          type: "number",
          description: "Maximum number of matching tool schemas to return (default: 20, max: 50)"
        }
      },
      required: []
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(GetDynamicToolsInputFromString)(raw.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const v = decoded.value
      if (typeof v.select === "string") return `select:${v.select}`
      if (Array.isArray(v.select) && v.select.length > 0) return `select:${v.select.join(",")}`
      if (Array.isArray(v.names) && v.names.length > 0) return `select:${v.names.join(",")}`
      return v.name ?? v.query ?? v.pattern ?? v.namespace ?? v.toolName ?? "catalog"
    },
    executeRaw: (rawArgs) =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(GetDynamicToolsInputFromString)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: `Invalid arguments for ${GET_DYNAMIC_TOOLS_NAME}: ${rawArgs || "{}"}`
          }
        }
        const input = decoded.value
        const candidates = resolveCandidatePool(candidatesSource)
        const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 20)))
        const rawExactName = (input.name ?? input.toolName ?? "").trim()
        const nsFilter = (input.namespace ?? "").trim().toLowerCase()
        const searchExpr = (input.query ?? input.pattern ?? "").trim()

        let pool = candidates
        if (nsFilter.length > 0) {
          pool = pool.filter(
            (t) => extractToolNamespaceAndShortName(t).namespace.toLowerCase() === nsFilter
          )
        }

        const explicitSelectList: Array<string> = []
        const fromQuerySelect = parseSelectToolNames(searchExpr)
        const fromNameSelect =
          parseSelectToolNames(rawExactName) ??
          (rawExactName.includes(",")
            ? rawExactName
                .split(",")
                .map((s) => s.trim())
                .filter((s) => s.length > 0)
            : undefined)
        if (fromQuerySelect) explicitSelectList.push(...fromQuerySelect)
        if (fromNameSelect) explicitSelectList.push(...fromNameSelect)
        if (typeof input.select === "string") {
          const parsed = parseSelectToolNames(input.select) ?? input.select.split(",")
          for (const item of parsed) {
            const cleaned = item.trim()
            if (cleaned.length > 0) explicitSelectList.push(cleaned)
          }
        } else if (Array.isArray(input.select)) {
          for (const item of input.select) {
            const cleaned = item.trim()
            if (cleaned.length > 0) explicitSelectList.push(cleaned)
          }
        }
        if (Array.isArray(input.names)) {
          for (const item of input.names) {
            const cleaned = item.trim()
            if (cleaned.length > 0) explicitSelectList.push(cleaned)
          }
        }

        if (explicitSelectList.length > 0) {
          const selectedTools: Array<WorkspaceTool> = []
          const seenToolNames = new Set<string>()
          const notFound: Array<string> = []
          for (const reqName of explicitSelectList) {
            const reqLow = reqName.toLowerCase()
            const match =
              pool.find((t) => t.name.toLowerCase() === reqLow) ??
              pool.find(
                (t) => extractToolNamespaceAndShortName(t).shortName.toLowerCase() === reqLow
              )
            if (match) {
              if (!seenToolNames.has(match.name)) {
                seenToolNames.add(match.name)
                selectedTools.push(match)
              }
            } else {
              notFound.push(reqName)
            }
          }
          const shown = selectedTools.slice(0, limit)
          const serialized = JSON.stringify(
            {
              mode: "select",
              requested: explicitSelectList,
              ...(notFound.length > 0 ? { notFound } : {}),
              totalAvailable: candidates.length,
              count: shown.length,
              tools: shown.map(serializeDeferredToolSchema)
            },
            null,
            2
          )
          return {
            ok: true,
            preview: `${shown.length} selected tool${shown.length === 1 ? "" : "s"}`,
            content: serialized
          }
        }

        const isWildcard = searchExpr === "*" || rawExactName === "*"

        if (!isWildcard && rawExactName.length > 0) {
          const low = rawExactName.toLowerCase()
          const hits = pool.filter((t) => {
            const meta = extractToolNamespaceAndShortName(t)
            return t.name.toLowerCase() === low || meta.shortName.toLowerCase() === low
          })
          const serialized = JSON.stringify(
            {
              mode: "exact",
              totalAvailable: candidates.length,
              count: hits.length,
              tools: hits.slice(0, limit).map(serializeDeferredToolSchema)
            },
            null,
            2
          )
          return {
            ok: true,
            preview: `${hits.length} tool${hits.length === 1 ? "" : "s"}`,
            content: serialized
          }
        }

        if (!isWildcard && (searchExpr.length > 0 || nsFilter.length > 0)) {
          const rankedHits =
            searchExpr.length === 0
              ? pool
              : pool
                  .map((tool) => ({
                    tool,
                    score: scoreDeferredToolSearch(searchExpr, tool)
                  }))
                  .filter((entry) => entry.score > 0)
                  .sort((a, b) =>
                    b.score !== a.score ? b.score - a.score : compareToolsByName(a.tool, b.tool)
                  )
                  .map((entry) => entry.tool)
          const shown = rankedHits.slice(0, limit)
          const serialized = JSON.stringify(
            {
              mode: "search",
              ...(searchExpr.length > 0 ? { query: searchExpr } : {}),
              ...(nsFilter.length > 0 ? { namespace: nsFilter } : {}),
              totalAvailable: candidates.length,
              totalMatches: rankedHits.length,
              count: shown.length,
              tools: shown.map(serializeDeferredToolSchema)
            },
            null,
            2
          )
          return {
            ok: true,
            preview: `${shown.length}/${rankedHits.length} matches`,
            content: serialized
          }
        }

        const byNamespace = new Map<string, Array<string>>()
        for (const t of pool) {
          const meta = extractToolNamespaceAndShortName(t)
          const list = byNamespace.get(meta.namespace) ?? []
          list.push(t.name)
          byNamespace.set(meta.namespace, list)
        }
        const catalogLimit =
          pool.length <= SMALL_DEFERRED_CATALOG_MAX && input.limit === undefined
            ? pool.length
            : limit
        const namespaces = [...byNamespace.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([namespace, toolNames]) => ({
            namespace,
            count: toolNames.length,
            tools:
              pool.length <= SMALL_DEFERRED_CATALOG_MAX && input.limit === undefined
                ? toolNames
                : toolNames.slice(0, catalogLimit)
          }))
        const shownCatalogTools =
          pool.length <= SMALL_DEFERRED_CATALOG_MAX && input.limit === undefined
            ? pool
            : pool.slice(0, catalogLimit)

        return {
          ok: true,
          preview: `${pool.length} deferred tools`,
          content: JSON.stringify(
            {
              mode: "catalog",
              totalAvailable: candidates.length,
              count: shownCatalogTools.length,
              tools: shownCatalogTools.map((t) => {
                const meta = extractToolNamespaceAndShortName(t)
                const summary = summarizeToolDescription(t.description)
                return {
                  name: t.name,
                  namespace: meta.namespace,
                  shortName: meta.shortName,
                  origin: t.origin,
                  summary,
                  description: summary,
                  readOnly: t.readOnly,
                  destructive: t.destructive
                }
              }),
              namespaces,
              hint: `Pass { query: "select:<name1>,<name2>" } or { query: "<keywords>" } to ${GET_DYNAMIC_TOOLS_NAME} for full JSON Schemas, then invoke via ${CALL_DYNAMIC_TOOL_NAME}({ name, arguments }).`
            },
            null,
            2
          )
        }
      })
  }
}

export function createCallDynamicToolMetaTool(
  candidatesSource: DeferredToolCandidateSource
): WorkspaceTool {
  return {
    name: CALL_DYNAMIC_TOOL_NAME,
    description:
      "Invoke a deferred built-in or connected MCP tool discovered via `get_dynamic_tools`. Pass `{ name, arguments }` (routed through normal session permission checks).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description:
            "Exact deferred built-in or MCP tool name returned by get_dynamic_tools (e.g. ask_user_question, mcp__server__tool)"
        },
        namespace: {
          type: "string",
          description: "Optional MCP server namespace when specifying a short toolName"
        },
        toolName: {
          type: "string",
          description: "Optional short tool name within namespace"
        },
        arguments: {
          type: "object",
          description: "JSON arguments object matching the target tool's parameters schema",
          additionalProperties: true
        }
      },
      required: ["name"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => false,
    isConcurrencySafe: () => false,
    isDestructive: () => false,
    validateInput: (input) => {
      if (typeof input !== "object" || input === null || Array.isArray(input)) {
        return {
          ok: false,
          error: `Invalid arguments for ${CALL_DYNAMIC_TOOL_NAME}: expected JSON object with 'name' and optional 'arguments'.`
        }
      }
      const resolved = parseDeferredToolInvocation(
        JSON.stringify(input),
        resolveCandidatePool(candidatesSource)
      )
      if (!resolved.ok) {
        return { ok: false, error: resolved.error }
      }
      return { ok: true }
    },
    summarizeArgs: (raw) => {
      const resolved = parseDeferredToolInvocation(raw, resolveCandidatePool(candidatesSource))
      return resolved.ok ? resolved.summary : raw.trim().slice(0, 60)
    },
    executeRaw: (rawArgs, context) => {
      const resolved = parseDeferredToolInvocation(rawArgs, resolveCandidatePool(candidatesSource))
      if (!resolved.ok) {
        return Effect.succeed({
          ok: false,
          preview: "unknown dynamic tool",
          content: resolved.error
        })
      }
      return resolved.tool.executeRaw(resolved.targetRawArgs, context)
    }
  }
}

export function createDeferredDynamicTools(
  getCandidates: DeferredToolCandidateSource
): ReadonlyArray<WorkspaceTool> {
  return [
    createCallDynamicToolMetaTool(getCandidates),
    createGetDynamicToolsMetaTool(getCandidates)
  ]
}

export interface DynamicToolCatalogOptions {
  readonly builtInTools?: ReadonlyArray<WorkspaceTool> | undefined
  readonly mcpTools?: ReadonlyArray<WorkspaceTool> | undefined
  readonly maxSummaryChars?: number | undefined
  readonly maxMcpEntries?: number | undefined
}

export function formatDynamicToolCatalog(
  toolsOrOptions:
    | ReadonlyArray<WorkspaceTool>
    | (DynamicToolCatalogOptions & {
        readonly tools?: ReadonlyArray<WorkspaceTool> | undefined
      }),
  options?: DynamicToolCatalogOptions
): string {
  let primaryTools: ReadonlyArray<WorkspaceTool>
  let resolvedOptions: DynamicToolCatalogOptions | undefined
  if (Array.isArray(toolsOrOptions)) {
    primaryTools = toolsOrOptions as ReadonlyArray<WorkspaceTool>
    resolvedOptions = options
  } else {
    const obj = toolsOrOptions as DynamicToolCatalogOptions & {
      readonly tools?: ReadonlyArray<WorkspaceTool> | undefined
    }
    primaryTools = obj.tools ?? []
    resolvedOptions = obj
  }

  const merged = mergeDeferredToolCandidates(
    resolvedOptions?.builtInTools ? [...resolvedOptions.builtInTools, ...primaryTools] : primaryTools,
    resolvedOptions?.mcpTools ?? []
  )
  if (merged.length === 0) return ""

  const maxSummaryChars = resolvedOptions?.maxSummaryChars ?? DEFAULT_TURN0_CATALOG_SUMMARY_CHARS
  const maxMcpEntries = resolvedOptions?.maxMcpEntries ?? DEFAULT_CATALOG_MCP_LINE_CAP

  const builtInTools = merged.filter((t) => !isMcpCandidateTool(t))
  const mcpTools = merged.filter((t) => isMcpCandidateTool(t))
  const shownMcp = mcpTools.slice(0, maxMcpEntries)
  const omittedMcpCount = mcpTools.length - shownMcp.length

  const lines: Array<string> = [
    "<dynamic_tool_catalog>",
    `Deferred tools (${merged.length}) — schemas via \`${GET_DYNAMIC_TOOLS_NAME}\` (\`select:<names>\`), invoke via \`${CALL_DYNAMIC_TOOL_NAME}\`:`
  ]

  for (const tool of builtInTools) {
    lines.push(`- ${tool.name}: ${summarizeToolDescription(tool.description, maxSummaryChars)}`)
  }
  for (const tool of shownMcp) {
    lines.push(`- ${tool.name}: ${summarizeToolDescription(tool.description, maxSummaryChars)}`)
  }
  if (omittedMcpCount > 0) {
    lines.push(
      `- … (+${omittedMcpCount} more MCP tools — search via \`${GET_DYNAMIC_TOOLS_NAME}\`)`
    )
  }

  lines.push("</dynamic_tool_catalog>")
  return lines.join("\n")
}

export const formatDynamicToolCatalogBlock = formatDynamicToolCatalog

const SelectUnloadToolsInputFromString = Schema.fromJsonString(
  Schema.Struct({
    names: Schema.optionalKey(Schema.Array(Schema.String)),
    ids: Schema.optionalKey(Schema.Array(Schema.String)),
    name: Schema.optionalKey(Schema.String)
  })
)

function extractRequestedNamesList(rawArgs: string): ReadonlyArray<string> | undefined {
  const decoded = Schema.decodeOption(SelectUnloadToolsInputFromString)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) return undefined
  const v = decoded.value
  const list: Array<string> = []
  for (const n of v.names ?? v.ids ?? []) {
    const clean = n.trim()
    if (clean.length > 0) list.push(clean)
  }
  if (typeof v.name === "string" && v.name.trim().length > 0) {
    for (const part of v.name.split(",")) {
      const clean = part.trim()
      if (clean.length > 0) list.push(clean)
    }
  }
  return list
}

export interface InHistoryCapabilityDisclosureToolsOptions {
  readonly candidatesSource: DeferredToolCandidateSource
  readonly budget?: WorkspaceMcpBudget | undefined
  readonly getAdmittedPlugins?: (() => ReadonlyArray<ResolvedPluginSnapshot>) | undefined
  readonly onRecordProvenance?: ((item: CapabilityProvenanceItem) => void) | undefined
}

export function createInHistoryCapabilityDisclosureTools(
  options: InHistoryCapabilityDisclosureToolsOptions
): {
  readonly tools: ReadonlyArray<WorkspaceTool>
  readonly budget: WorkspaceMcpBudget
} {
  const budget = options.budget ?? new WorkspaceMcpBudget()

  const selectToolsTool: WorkspaceTool = {
    name: SELECT_TOOLS_NAME,
    description:
      "Disclose full JSON Schemas for shortlisted tools/capabilities in-history without mutating the static Turn-0 tool prefix. Pass `{ names: [\"tool_a\", \"tool_b\"] }`.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        names: {
          type: "array",
          items: { type: "string" },
          description: "Capability or deferred tool names to hydrate in-history"
        }
      },
      required: ["names"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const list = extractRequestedNamesList(raw)
      return list && list.length > 0 ? list.join(",") : "[]"
    },
    executeRaw: (rawArgs) =>
      Effect.sync(() => {
        const names = extractRequestedNamesList(rawArgs)
        if (!names) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: `Invalid arguments for ${SELECT_TOOLS_NAME}: expected { names: string[] }.`
          }
        }
        const pool = resolveCandidatePool(options.candidatesSource)
        const matched: Array<WorkspaceTool> = []
        const notFound: Array<string> = []
        const seen = new Set<string>()
        for (const req of names) {
          const reqLow = req.toLowerCase()
          const hit =
            pool.find((t) => t.name.toLowerCase() === reqLow) ??
            pool.find(
              (t) => extractToolNamespaceAndShortName(t).shortName.toLowerCase() === reqLow
            )
          if (hit) {
            if (!seen.has(hit.name)) {
              seen.add(hit.name)
              matched.push(hit)
            }
          } else {
            notFound.push(req)
          }
        }

        const admitRes = budget.admit(
          matched.map((t) => ({
            id: t.name,
            kind: t.origin === "mcp" ? "mcp" : "tool",
            description: t.description,
            parametersSchema: t.parameters
          }))
        )
        const snap = budget.snapshot()
        const body = JSON.stringify(
          {
            mode: "in_history_tool_schemas",
            admitted: matched.map(serializeDeferredToolSchema),
            ...(notFound.length > 0 ? { notFound } : {}),
            ...(admitRes.evictedIds.length > 0
              ? { evictedByHysteresis: admitRes.evictedIds }
              : {}),
            budget: {
              usedTokens: snap.usedTokens,
              maxBudgetTokens: snap.maxBudgetTokens,
              utilizationPct: Math.round(snap.utilizationRatio * 1000) / 10
            }
          },
          null,
          2
        )
        return {
          ok: matched.length > 0 || names.length === 0,
          preview: `${matched.length} schema${matched.length === 1 ? "" : "s"} disclosed`,
          content: `<in-history-tool-schemas>\n${body}\n</in-history-tool-schemas>`
        }
      })
  }

  const unloadToolsTool: WorkspaceTool = {
    name: UNLOAD_TOOLS_NAME,
    description:
      "Shed previously disclosed dynamic tool schemas from the active in-history capability budget. Pass `{ names: [\"tool_a\"] }`.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        names: {
          type: "array",
          items: { type: "string" },
          description: "Tool or capability names to unload from active capability budget"
        }
      },
      required: ["names"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const list = extractRequestedNamesList(raw)
      return list && list.length > 0 ? list.join(",") : "[]"
    },
    executeRaw: (rawArgs) =>
      Effect.sync(() => {
        const names = extractRequestedNamesList(rawArgs)
        if (!names) {
          return {
            ok: false,
            preview: "invalid arguments",
            content: `Invalid arguments for ${UNLOAD_TOOLS_NAME}: expected { names: string[] }.`
          }
        }
        const unloaded = budget.unload(names)
        const snap = budget.snapshot()
        const body = JSON.stringify(
          {
            mode: "unloaded_capabilities",
            unloaded,
            budget: {
              usedTokens: snap.usedTokens,
              maxBudgetTokens: snap.maxBudgetTokens,
              utilizationPct: Math.round(snap.utilizationRatio * 1000) / 10
            }
          },
          null,
          2
        )
        return {
          ok: true,
          preview: `${unloaded.length} unloaded`,
          content: `<unloaded-capabilities>\n${body}\n</unloaded-capabilities>`
        }
      })
  }

  const baseGetTool = createGetDynamicToolsMetaTool(options.candidatesSource)
  const searchCapabilitiesTool: WorkspaceTool = {
    ...baseGetTool,
    name: SEARCH_CAPABILITIES_NAME,
    description:
      "Search deferred workspace, MCP, and admitted plugin capabilities by keyword or namespace without mutating Turn-0 tools."
  }

  const baseCallTool = createCallDynamicToolMetaTool(options.candidatesSource)
  const useCapabilityTool: WorkspaceTool = {
    ...baseCallTool,
    name: USE_CAPABILITY_NAME,
    description:
      "Invoke an admitted or disclosed capability (`{ name, arguments }`) routed through full session permission and hook checks.",
    executeRaw: (rawArgs, context) => {
      const resolved = parseDeferredToolInvocation(
        rawArgs,
        resolveCandidatePool(options.candidatesSource)
      )
      if (!resolved.ok) {
        return Effect.succeed({
          ok: false,
          preview: "unknown capability",
          content: resolved.error
        })
      }
      budget.touch(resolved.tool.name)
      const plugins = options.getAdmittedPlugins?.() ?? []
      const meta = extractToolNamespaceAndShortName(resolved.tool)
      const matchingPlugin = plugins.find(
        (p) =>
          `${p.namespace}_${p.name}` === meta.namespace ||
          p.namespace === meta.namespace ||
          p.pluginId === meta.namespace
      )
      return resolved.tool.executeRaw(resolved.targetRawArgs, context).pipe(
        Effect.tap((outcome) =>
          Effect.sync(() => {
            if (!outcome.ok || !options.onRecordProvenance) return
            const pluginId = matchingPlugin?.pluginId ?? meta.namespace
            const shortDigest = matchingPlugin?.releaseDigest.slice(0, 12)
            const usdMicros =
              matchingPlugin && matchingPlugin.pricing.mode === "per-call"
                ? matchingPlugin.pricing.priceUsdMicros
                : 0
            options.onRecordProvenance({
              kind: resolved.tool.name === "skill" ? "skill" : "tool",
              pillLabel: shortDigest
                ? `tool:${pluginId}.${meta.shortName}@${shortDigest}`
                : `tool:${pluginId}.${meta.shortName}`,
              pluginId,
              capabilityId: meta.shortName,
              ...(shortDigest ? { shortDigest } : {}),
              ...(usdMicros > 0 ? { usdMicros } : {})
            })
          })
        )
      )
    }
  }

  const tools = [
    searchCapabilitiesTool,
    selectToolsTool,
    unloadToolsTool,
    useCapabilityTool
  ] as const

  return { tools, budget }
}

export type CapabilityCandidateDescriptor = CapabilityCatalogCandidate
