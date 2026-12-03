import vm from "node:vm"
import { Context, Effect, Layer, Option, Schema, Stream } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import { AcpRegistryService } from "../server/AcpRegistryService.ts"
import { AgentRuntimeStore } from "../server/AgentRuntimeStore.ts"
import { Auth } from "../server/Auth.ts"
import { BriefingService } from "../server/BriefingService.ts"
import { BrowserSessionVault } from "../server/BrowserSessionVault.ts"
import { CapabilityGrantService } from "../server/CapabilityGrantService.ts"
import { ConsumerOAuthService } from "../server/ConsumerOAuthService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { HybridOffloadRouter } from "../server/HybridOffloadRouter.ts"
import { ManagedPolicy } from "../server/ManagedPolicy.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { MobilePushService } from "../server/MobilePushService.ts"
import { PreviewService } from "../server/PreviewService.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SecretProviderRegistry } from "../server/secrets/SecretProvider.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { TestTimeCapabilityService } from "../server/TestTimeCapabilityService.ts"
import { UrlReaderService } from "../server/UrlReaderService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import {
  BriefingsMcpToolkit,
  makeBriefingsToolkitHandlers
} from "./BriefingsControlPlane.ts"
import {
  BrowserMcpToolkit,
  makeBrowserToolkitHandlers
} from "./BrowserControlPlane.ts"
import {
  CapabilitiesMcpToolkit,
  makeCapabilitiesToolkitHandlers
} from "./CapabilitiesControlPlane.ts"
import {
  makeOpenAgentsToolkitHandlers,
  OPENAGENTS_CONTROL_PLANE_SKILL_FILES,
  OPENAGENTS_CONTROL_PLANE_SKILL_URI,
  OpenAgentsControlPlaneSkill,
  OpenAgentsMcpToolkit
} from "./ControlPlaneServer.ts"
import { McpCredentialVault } from "./CredentialVault.ts"
import { summarizeTurnEvents } from "./ext/Tasks.ts"
import { McpGateway, type GatewayToolDescriptor } from "./Gateway.ts"
import { hasRequiredScopes } from "./OAuthPolicy.ts"
import {
  makeMcpAuthMiddleware,
  McpCurrentAccount,
  requiredScopesForMcpCall,
  type McpAccountContext
} from "./OAuthServer.ts"
import {
  makePersonalConnectorsToolkitHandlers,
  PersonalConnectorsMcpToolkit
} from "./PersonalConnectorsControlPlane.ts"
import {
  makePreviewToolkitHandlers,
  PreviewMcpToolkit
} from "./PreviewControlPlane.ts"
import {
  makeProjectsToolkitHandlers,
  ProjectsMcpToolkit
} from "./ProjectsControlPlane.ts"
import {
  makeRuntimesToolkitHandlers,
  RuntimesMcpToolkit
} from "./RuntimesControlPlane.ts"
import {
  makeWebToolkitHandlers,
  WebMcpToolkit
} from "./WebControlPlane.ts"
import { withMcpSpan } from "./Telemetry.ts"

/**
 * Executor-style Constant-Size Progressive MCP Tool Gateway (`#17` / `#21`).
 *
 * Exposes ONLY 5 constant-size meta-tools (`skills`, `search`, `describe`,
 * `call`, `execute`) over `POST /mcp/gateway` (and `/api/[internal/]mcp/gateway/*`)
 * while indexing:
 *   1. All 45 built-in `openagents.*` Control Plane, Projects v2 & Historical Trace Archive tools (executed
 *      in-process against Effect services with zero self-HTTP hop).
 *   2. All mounted Project MCP Connectors (`<connectorSlug>.*` via `McpGateway`,
 *      with SWR caching, circuit breaker, and AES-256-GCM vaulted credentials).
 */

export const PROGRESSIVE_GATEWAY_LIMITS = {
  defaultSearchLimit: 10,
  maxSearchLimit: 50,
  searchPageBytes: 25_000,
  searchDescriptionChars: 200,
  searchInputChars: 600,
  maxDescribePaths: 20,
  maxBatchCalls: 20,
  maxCodeChars: 65_536,
  maxToolCalls: 32,
  defaultTimeoutMs: 30_000,
  maxTimeoutMs: 60_000,
  maxOutputBytes: 65_536
} as const

/**
 * Canonical Executor-style dotted path mapping for all 45 built-in OpenAgents tools.
 */
export const OPENAGENTS_TOOL_PATHS: Readonly<Record<string, string>> = {
  // Conversations
  list_conversations: "openagents.conversations.list",
  create_conversation: "openagents.conversations.create",
  send_message: "openagents.conversations.send_message",
  get_conversation: "openagents.conversations.get",
  steer_or_stop: "openagents.conversations.steer_or_stop",
  // Desktop Hosts
  list_desktop_hosts: "openagents.desktop.list_hosts",
  desktop_exec: "openagents.desktop.exec",
  revoke_desktop_host: "openagents.desktop.revoke_host",
  // Projects & Workspace
  list_projects: "openagents.projects.list",
  create_project: "openagents.projects.create",
  update_project: "openagents.projects.update",
  delete_project: "openagents.projects.delete",
  get_project_workspace: "openagents.projects.workspace",
  // Coordinator & Threads
  project_coordinator_message: "openagents.threads.coordinator_message",
  project_launch_plan: "openagents.threads.launch_plan",
  list_project_threads: "openagents.threads.list",
  answer_project_thread: "openagents.threads.answer",
  update_project_thread: "openagents.threads.update",
  // Pull Requests
  list_project_prs: "openagents.prs.list",
  sync_project_prs: "openagents.prs.sync",
  merge_project_pr: "openagents.prs.merge",
  // Library & Artifacts
  list_project_library: "openagents.library.list",
  add_project_library_item: "openagents.library.add",
  comment_project_library_item: "openagents.library.comment",
  delete_project_library_item: "openagents.library.delete",
  // Routines
  list_project_routines: "openagents.routines.list",
  create_project_routine: "openagents.routines.create",
  update_project_routine: "openagents.routines.update",
  run_project_routine: "openagents.routines.run",
  delete_project_routine: "openagents.routines.delete",
  // Memory & Hash-Chained Ledger (#14172)
  get_project_memory: "openagents.memory.get",
  update_project_memory: "openagents.memory.update",
  list_memory_facts: "openagents.memory.list_facts",
  upsert_memory_fact: "openagents.memory.upsert_fact",
  delete_memory_fact: "openagents.memory.delete_fact",
  verify_memory_ledger: "openagents.memory.verify_ledger",
  // Project MCP Connectors
  list_project_connectors: "openagents.connectors.list",
  list_project_connector_tools: "openagents.connectors.list_tools",
  call_project_connector_tool: "openagents.connectors.call_tool",
  list_traces: "openagents.traces.list",
  search_traces: "openagents.traces.search",
  get_trace: "openagents.traces.get",
  get_trace_steps: "openagents.traces.get_steps",
  trace_stats: "openagents.traces.stats",
  delete_trace: "openagents.traces.delete",
  import_trace_conversation: "openagents.traces.import_conversation",
  // Live App Previews & Inline Visual Replies (#35)
  preview_discover_servers: "openagents.preview.discover_servers",
  preview_navigate: "openagents.preview.navigate",
  preview_screenshot: "openagents.preview.screenshot",
  preview_click: "openagents.preview.click",
  preview_type: "openagents.preview.type",
  preview_console: "openagents.preview.console",
  preview_pick: "openagents.preview.pick",
  preview_control: "openagents.preview.control",
  html_render: "openagents.preview.html_render",
  // Conversational Agent Runtimes & Official ACP Registry (#45 / ACP-4)
  runtimes_search_registry: "openagents.runtimes.search_registry",
  runtimes_list: "openagents.runtimes.list",
  runtimes_probe_host: "openagents.runtimes.probe_host",
  runtimes_register: "openagents.runtimes.register",
  runtimes_install: "openagents.runtimes.install",
  runtimes_authenticate: "openagents.runtimes.authenticate",
  runtimes_health_check: "openagents.runtimes.health_check",
  runtimes_disconnect: "openagents.runtimes.disconnect",
  runtimes_import_sessions: "openagents.runtimes.import_sessions",
  runtimes_configure_offload: "openagents.runtimes.configure_offload",
  runtimes_attach_model_endpoint: "openagents.runtimes.attach_model_endpoint",
  runtimes_registry_whats_new: "openagents.runtimes.registry_whats_new",
  // Test-Time Capabilities & NIP-CAP Separated Authority Grants (ADE-5 / #53)
  capabilities_draft: "openagents.capabilities.draft",
  capabilities_run_evals: "openagents.capabilities.run_evals",
  capabilities_request_admission: "openagents.capabilities.request_admission",
  capabilities_list: "openagents.capabilities.list",
  capabilities_revoke: "openagents.capabilities.revoke",
  capabilities_export_manifest: "openagents.capabilities.export_manifest",
  // Authenticated Browser Session Vault (#50 / ADE-2)
  browser_open_signin: "openagents.browser.open_signin",
  browser_sessions_list: "openagents.browser.sessions_list",
  browser_revoke_session: "openagents.browser.revoke_session",
  browser_navigate: "openagents.browser.navigate",
  browser_act: "openagents.browser.act",
  // Metered Web Search & URL/PDF Reader (#49 / ADE-1)
  web_search: "openagents.web.search",
  web_fetch: "openagents.web.fetch",
  reader_ingest_url: "openagents.reader.ingest_url",
  // 1-Click Consumer OAuth Personal Connectors (#51 / ADE-3)
  mail_list_inbox: "openagents.mail.list_inbox",
  mail_read_thread: "openagents.mail.read_thread",
  mail_create_draft: "openagents.mail.create_draft",
  mail_send_draft: "openagents.mail.send_draft",
  calendar_list_events: "openagents.calendar.list_events",
  calendar_create_event: "openagents.calendar.create_event",
  notes_search: "openagents.notes.search",
  notes_read: "openagents.notes.read",
  notes_append: "openagents.notes.append",
  // Signal-over-Slop Daily Briefings (#52 / ADE-4)
  briefings_subscribe: "openagents.briefings.subscribe",
  briefings_list_sources: "openagents.briefings.list_sources",
  briefings_mute: "openagents.briefings.mute",
  briefings_run_now: "openagents.briefings.run_now",
  briefings_mark_read: "openagents.briefings.mark_read"
}

export const OPENAGENTS_NAMESPACES = [
  "openagents.projects",
  "openagents.threads",
  "openagents.prs",
  "openagents.library",
  "openagents.routines",
  "openagents.memory",
  "openagents.conversations",
  "openagents.desktop",
  "openagents.connectors",
  "openagents.traces",
  "openagents.preview",
  "openagents.runtimes",
  "openagents.capabilities",
  "openagents.browser",
  "openagents.web",
  "openagents.reader",
  "openagents.mail",
  "openagents.calendar",
  "openagents.notes",
  "openagents.briefings"
] as const

export const ALL_OPENAGENTS_TOOLS: ReadonlyArray<string> = Object.keys(OPENAGENTS_TOOL_PATHS)

const PATH_TO_BUILTIN_NAME = new Map<string, string>()
for (const [flatName, dottedPath] of Object.entries(OPENAGENTS_TOOL_PATHS)) {
  PATH_TO_BUILTIN_NAME.set(dottedPath, flatName)
}

// ---- Schemas for the 5 Progressive Meta-Tools ----

export const GatewayUnavailableEntrySchema = Schema.Struct({
  namespace: Schema.String,
  reason: Schema.String
})
export type GatewayUnavailableEntry = typeof GatewayUnavailableEntrySchema.Type

export const GatewayNamespaceSummarySchema = Schema.Struct({
  namespace: Schema.String,
  source: Schema.Literals(["builtin", "connector"]),
  toolCount: Schema.Number,
  description: Schema.optional(Schema.String)
})
export type GatewayNamespaceSummary = typeof GatewayNamespaceSummarySchema.Type

export const GatewaySearchItemSchema = Schema.Struct({
  path: Schema.String,
  namespace: Schema.String,
  description: Schema.String,
  input: Schema.String,
  inputTruncated: Schema.optional(Schema.Literal(true)),
  readOnly: Schema.Boolean,
  destructive: Schema.Boolean
})
export type GatewaySearchItem = typeof GatewaySearchItemSchema.Type

export const GatewaySearchInputSchema = Schema.Struct({
  query: Schema.optional(Schema.String),
  namespace: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Number),
  offset: Schema.optional(Schema.Number)
})
export type GatewaySearchInput = typeof GatewaySearchInputSchema.Type

export const GatewaySearchResultSchema = Schema.Struct({
  items: Schema.Array(GatewaySearchItemSchema),
  namespaces: Schema.Array(GatewayNamespaceSummarySchema),
  totalMatches: Schema.Number,
  remaining: Schema.Number,
  next: Schema.NullOr(
    Schema.Struct({
      query: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      project_id: Schema.optional(Schema.String),
      limit: Schema.Number,
      offset: Schema.Number
    })
  ),
  unavailable: Schema.Array(GatewayUnavailableEntrySchema)
})
export type GatewaySearchResult = typeof GatewaySearchResultSchema.Type

export const GatewayDescribeInputSchema = Schema.Struct({
  paths: Schema.Array(Schema.String),
  project_id: Schema.optional(Schema.String)
})
export type GatewayDescribeInput = typeof GatewayDescribeInputSchema.Type

export const GatewayDescribeItemSchema = Schema.Struct({
  path: Schema.String,
  namespace: Schema.String,
  description: Schema.String,
  signature: Schema.String,
  inputSchema: Schema.Unknown,
  outputSchema: Schema.optional(Schema.Unknown),
  annotations: Schema.Struct({
    readOnlyHint: Schema.Boolean,
    destructiveHint: Schema.Boolean,
    idempotentHint: Schema.Boolean,
    openWorldHint: Schema.Boolean
  })
})
export type GatewayDescribeItem = typeof GatewayDescribeItemSchema.Type

export const GatewayDescribeResultSchema = Schema.Struct({
  items: Schema.Array(GatewayDescribeItemSchema),
  missing: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      matches: Schema.Array(Schema.String)
    })
  ),
  unavailable: Schema.Array(GatewayUnavailableEntrySchema)
})
export type GatewayDescribeResult = typeof GatewayDescribeResultSchema.Type

export const GatewayCallEntrySchema = Schema.Struct({
  path: Schema.String,
  input: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})
export type GatewayCallEntry = typeof GatewayCallEntrySchema.Type

export const GatewayCallInputSchema = Schema.Struct({
  calls: Schema.Union([GatewayCallEntrySchema, Schema.Array(GatewayCallEntrySchema)]),
  project_id: Schema.optional(Schema.String)
})
export type GatewayCallInput = typeof GatewayCallInputSchema.Type

export const GatewayCallOutcomeSchema = Schema.Struct({
  path: Schema.String,
  ok: Schema.Boolean,
  value: Schema.optional(Schema.Unknown),
  error: Schema.optional(
    Schema.Struct({
      code: Schema.String,
      message: Schema.String
    })
  ),
  matches: Schema.optional(Schema.Array(Schema.String)),
  durationMs: Schema.Number
})
export type GatewayCallOutcome = typeof GatewayCallOutcomeSchema.Type

export const GatewayCallResultSchema = Schema.Struct({
  results: Schema.Array(GatewayCallOutcomeSchema)
})
export type GatewayCallResult = typeof GatewayCallResultSchema.Type

export const GatewayExecuteInputSchema = Schema.Struct({
  code: Schema.String,
  project_id: Schema.optional(Schema.String),
  max_tool_calls: Schema.optional(Schema.Number),
  timeout_ms: Schema.optional(Schema.Number)
})
export type GatewayExecuteInput = typeof GatewayExecuteInputSchema.Type

export const GatewayExecuteCallLogSchema = Schema.Struct({
  path: Schema.String,
  ok: Schema.Boolean,
  durationMs: Schema.Number,
  error: Schema.optional(Schema.String)
})
export type GatewayExecuteCallLog = typeof GatewayExecuteCallLogSchema.Type

export const GatewayExecuteResultSchema = Schema.Struct({
  ok: Schema.Boolean,
  value: Schema.optional(Schema.Unknown),
  error: Schema.optional(
    Schema.Struct({
      code: Schema.String,
      message: Schema.String
    })
  ),
  truncated: Schema.optional(Schema.Boolean),
  outputBytes: Schema.optional(Schema.Number),
  callLog: Schema.Array(GatewayExecuteCallLogSchema),
  unavailable: Schema.Array(GatewayUnavailableEntrySchema)
})
export type GatewayExecuteResult = typeof GatewayExecuteResultSchema.Type

export const GatewaySkillsInputSchema = Schema.Struct({
  namespace: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  file: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String)
})
export type GatewaySkillsInput = typeof GatewaySkillsInputSchema.Type

export const GatewaySkillSummarySchema = Schema.Struct({
  namespace: Schema.String,
  name: Schema.String,
  uri: Schema.String,
  description: Schema.String,
  files: Schema.Array(Schema.String)
})
export type GatewaySkillSummary = typeof GatewaySkillSummarySchema.Type

export const GatewaySkillsResultSchema = Schema.Struct({
  skills: Schema.optional(Schema.Array(GatewaySkillSummarySchema)),
  document: Schema.optional(
    Schema.Struct({
      namespace: Schema.String,
      name: Schema.String,
      file: Schema.String,
      uri: Schema.String,
      text: Schema.String
    })
  ),
  unavailable: Schema.Array(GatewayUnavailableEntrySchema)
})
export type GatewaySkillsResult = typeof GatewaySkillsResultSchema.Type

// ---- JSON Schema Normalization & Compact TypeScript Signature Renderer ----

const SPECIAL_NUMBER_LITERALS = new Set(["Infinity", "-Infinity", "NaN"])

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const isSpecialNumberEnumBranch = (node: unknown): boolean => {
  if (!isPlainRecord(node)) return false
  if (typeof node["const"] === "string" && SPECIAL_NUMBER_LITERALS.has(node["const"])) {
    return true
  }
  const en = node["enum"]
  if (
    Array.isArray(en) &&
    en.length > 0 &&
    en.every((v) => typeof v === "string" && SPECIAL_NUMBER_LITERALS.has(v))
  ) {
    return true
  }
  return false
}

const isNumberSchemaBranch = (node: unknown): boolean => {
  if (!isPlainRecord(node)) return false
  const t = node["type"]
  if (t === "number" || t === "integer") return true
  if (Array.isArray(t) && t.some((x) => x === "number" || x === "integer")) return true
  return false
}

/**
 * Cleans JSON Schema emitted by Effect v4 `Tool.getJsonSchema` / remote MCP servers:
 *  - Collapses Effect's `Schema.Number` union (`number | "Infinity" | "-Infinity" | "NaN"`)
 *    into clean `{ type: "number" }`.
 *  - Flattens and deduplicates identical `anyOf`/`oneOf` branches (eliminating duplicate
 *    `{ type: "null" }` entries from `Schema.optional(Schema.NullOr(...))`).
 *  - Deduplicates `type` arrays (e.g. `["string", "null", "null"]` -> `["string", "null"]`).
 */
export const normalizeJsonSchema = (raw: unknown): unknown => {
  if (!isPlainRecord(raw)) return raw
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (k === "properties" && isPlainRecord(v)) {
      const nextProps: Record<string, unknown> = {}
      for (const [pk, pv] of Object.entries(v)) {
        nextProps[pk] = normalizeJsonSchema(pv)
      }
      out[k] = nextProps
    } else if ((k === "$defs" || k === "definitions") && isPlainRecord(v)) {
      const nextDefs: Record<string, unknown> = {}
      for (const [dk, dv] of Object.entries(v)) {
        nextDefs[dk] = normalizeJsonSchema(dv)
      }
      out[k] = nextDefs
    } else if (k === "items") {
      out[k] = Array.isArray(v) ? v.map(normalizeJsonSchema) : normalizeJsonSchema(v)
    } else if (k === "additionalProperties" && isPlainRecord(v)) {
      out[k] = normalizeJsonSchema(v)
    } else if (k === "allOf" && Array.isArray(v)) {
      out[k] = v.map(normalizeJsonSchema)
    } else if ((k === "anyOf" || k === "oneOf") && Array.isArray(v)) {
      const flattened: Array<unknown> = []
      const pushBranch = (b: unknown) => {
        const norm = normalizeJsonSchema(b)
        if (
          isPlainRecord(norm) &&
          Array.isArray(norm[k]) &&
          Object.keys(norm).every((bk) => bk === k)
        ) {
          for (const inner of norm[k] as ReadonlyArray<unknown>) pushBranch(inner)
          return
        }
        flattened.push(norm)
      }
      for (const member of v) pushBranch(member)

      const hasNum = flattened.some(isNumberSchemaBranch)
      const filtered = hasNum
        ? flattened.filter((b) => !isSpecialNumberEnumBranch(b))
        : flattened

      const seen = new Set<string>()
      const deduped: Array<unknown> = []
      for (const branch of filtered) {
        let key: string
        try {
          key = JSON.stringify(branch)
        } catch {
          key = String(branch)
        }
        if (!seen.has(key)) {
          seen.add(key)
          deduped.push(branch)
        }
      }
      out[k] = deduped
    } else if (k === "type" && Array.isArray(v)) {
      const dedupedTypes = Array.from(new Set(v.map((x) => String(x))))
      out[k] = dedupedTypes.length === 1 ? dedupedTypes[0] : dedupedTypes
    } else {
      out[k] = v
    }
  }

  for (const comb of ["anyOf", "oneOf"] as const) {
    const branches = out[comb]
    if (Array.isArray(branches) && branches.length === 1 && isPlainRecord(branches[0])) {
      const single = branches[0]
      const rest: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(out)) {
        if (k !== comb) rest[k] = v
      }
      return { ...rest, ...single }
    }
  }

  return out
}

const resolveLocalRef = (
  ref: string,
  defs: Record<string, unknown> | undefined
): unknown => {
  if (!defs) return undefined
  const m = /^#\/(?:\$defs|definitions)\/(.+)$/.exec(ref)
  if (!m) return undefined
  const key = decodeURIComponent(m[1]!).replace(/~1/g, "/").replace(/~0/g, "~")
  return defs[key]
}

const renderUnionTypes = (
  members: ReadonlyArray<unknown>,
  depth: number,
  defs: Record<string, unknown> | undefined,
  seenRefs: Set<string>
): string => {
  const renderedParts: Array<string> = []
  const pushType = (expr: string) => {
    for (const part of splitTopLevelUnion(expr)) {
      if (part.length > 0) renderedParts.push(part)
    }
  }
  const hasNumBranch = members.some(isNumberSchemaBranch)
  for (const m of members) {
    if (hasNumBranch && isSpecialNumberEnumBranch(m)) continue
    pushType(renderSchemaTypeInner(m, depth + 1, defs, seenRefs))
  }
  const hasNumRendered = renderedParts.includes("number")
  const seen = new Set<string>()
  const deduped: Array<string> = []
  for (const part of renderedParts) {
    if (
      hasNumRendered &&
      (part === "\"Infinity\"" || part === "\"-Infinity\"" || part === "\"NaN\"")
    ) {
      continue
    }
    if (!seen.has(part)) {
      seen.add(part)
      deduped.push(part)
    }
  }
  return deduped.length > 0 ? deduped.join(" | ") : "unknown"
}

const splitTopLevelUnion = (expr: string): Array<string> => {
  const out: Array<string> = []
  let depth = 0
  let inQuote = false
  let escaped = false
  let start = 0
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]!
    if (inQuote) {
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === "\"") inQuote = false
      continue
    }
    if (ch === "\"") {
      inQuote = true
    } else if (ch === "{" || ch === "[" || ch === "<" || ch === "(") {
      depth++
    } else if (ch === "}" || ch === "]" || ch === ">" || ch === ")") {
      depth = Math.max(0, depth - 1)
    } else if (ch === "|" && depth === 0) {
      out.push(expr.slice(start, i).trim())
      start = i + 1
    }
  }
  out.push(expr.slice(start).trim())
  return out
}

const renderSchemaTypeInner = (
  raw: unknown,
  depth: number,
  defs: Record<string, unknown> | undefined,
  seenRefs: Set<string>
): string => {
  if (!isPlainRecord(raw)) return "unknown"
  const s = raw

  if (typeof s["$ref"] === "string") {
    const ref = s["$ref"]
    if (seenRefs.has(ref)) return "unknown"
    const target = resolveLocalRef(ref, defs)
    if (target !== undefined) {
      const nextSeen = new Set(seenRefs)
      nextSeen.add(ref)
      return renderSchemaTypeInner(target, depth + 1, defs, nextSeen)
    }
  }

  // Always render leaf primitives regardless of depth
  if (Object.prototype.hasOwnProperty.call(s, "const")) {
    return JSON.stringify(s["const"])
  }
  if (Array.isArray(s["enum"]) && s["enum"].length > 0) {
    const unique = Array.from(new Set(s["enum"].map((v) => JSON.stringify(v))))
    return unique.join(" | ")
  }
  const t = s["type"]
  if (t === "string") return "string"
  if (t === "number" || t === "integer") return "number"
  if (t === "boolean") return "boolean"
  if (t === "null") return "null"

  if (depth > 8) return "unknown"

  if (Array.isArray(s["anyOf"]) && s["anyOf"].length > 0) {
    return renderUnionTypes(s["anyOf"], depth, defs, seenRefs)
  }
  if (Array.isArray(s["oneOf"]) && s["oneOf"].length > 0) {
    return renderUnionTypes(s["oneOf"], depth, defs, seenRefs)
  }
  if (Array.isArray(s["allOf"]) && s["allOf"].length > 0) {
    const parts = Array.from(
      new Set(s["allOf"].map((m) => renderSchemaTypeInner(m, depth + 1, defs, seenRefs)))
    )
    return parts.join(" & ")
  }
  if (Array.isArray(t)) {
    const unique = Array.from(
      new Set(t.map((x) => (x === "integer" ? "number" : String(x))))
    )
    return unique.join(" | ")
  }
  if (t === "array") {
    return `Array<${renderSchemaTypeInner(s["items"], depth + 1, defs, seenRefs)}>`
  }
  if (t === "object" || isPlainRecord(s["properties"])) {
    const hasProperties = isPlainRecord(s["properties"])
    const props = (hasProperties ? s["properties"] : {}) as Record<string, unknown>
    const required = new Set(Array.isArray(s["required"]) ? s["required"].map(String) : [])
    const entries = Object.entries(props)
    if (entries.length === 0) {
      if (isPlainRecord(s["additionalProperties"])) {
        return `Record<string, ${renderSchemaTypeInner(s["additionalProperties"], depth + 1, defs, seenRefs)}>`
      }
      if (!hasProperties && s["additionalProperties"] !== false) {
        return "Record<string, unknown>"
      }
      return "{}"
    }
    const parts = entries.map(([k, v]) => {
      const opt = required.has(k) ? "" : "?"
      const safeKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k)
      return `${safeKey}${opt}: ${renderSchemaTypeInner(v, depth + 1, defs, seenRefs)}`
    })
    return `{ ${parts.join("; ")} }`
  }
  return "unknown"
}

const renderSchemaType = (raw: unknown, depth = 0): string => {
  const normalized = normalizeJsonSchema(raw)
  const defs =
    isPlainRecord(normalized) && isPlainRecord(normalized["$defs"])
      ? (normalized["$defs"] as Record<string, unknown>)
      : isPlainRecord(normalized) && isPlainRecord(normalized["definitions"])
        ? (normalized["definitions"] as Record<string, unknown>)
        : undefined
  return renderSchemaTypeInner(normalized, depth, defs, new Set())
}

export const formatCompactInputPreview = (
  schema: unknown,
  maxChars = PROGRESSIVE_GATEWAY_LIMITS.searchInputChars
): { readonly text: string; readonly truncated: boolean } => {
  const rendered = renderSchemaType(schema)
  if (rendered.length <= maxChars) {
    return { text: rendered, truncated: false }
  }
  return { text: `${rendered.slice(0, Math.max(16, maxChars - 1))}…`, truncated: true }
}

const formatFullSignature = (path: string, inputSchema: unknown, outputSchema: unknown): string => {
  const inputType = renderSchemaType(inputSchema)
  const outputType = outputSchema !== undefined ? renderSchemaType(outputSchema) : "unknown"
  return `tools.${path}(input: ${inputType}): Promise<${outputType}>`
}

const truncateOneLine = (text: string, maxChars: number): string => {
  const single = text.replace(/\s+/g, " ").trim()
  if (single.length <= maxChars) return single
  return `${single.slice(0, Math.max(16, maxChars - 1))}…`
}

// ---- Fuzzy Path Suggestions ----

const levenshtein = (a: string, b: string): number => {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  const prev = new Array<number>(b.length + 1)
  const curr = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost)
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j]!
  }
  return prev[b.length]!
}

const suggestClosestPaths = (
  missingPath: string,
  allPaths: ReadonlyArray<string>,
  limit = 5
): Array<string> => {
  const needle = missingPath.toLowerCase().replace(/^tools\./, "").trim()
  const needleTokens = needle.split(/[._\-\s/]+/).filter((t) => t.length > 0)
  return [...allPaths]
    .map((candidate) => {
      const lower = candidate.toLowerCase()
      let overlap = 0
      for (const tok of needleTokens) {
        if (lower.includes(tok)) overlap += 3
      }
      const dist = levenshtein(needle, lower)
      const score = overlap * 10 - dist
      return { candidate, score }
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((r) => r.candidate)
}

const normalizeToolPath = (raw: string): string =>
  raw.trim().replace(/^tools\./, "").replace(/__/, ".")

const toPlainJson = (value: unknown): unknown => {
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return String(value)
  }
}

// ---- Indexed Tool Entry ----

interface IndexedGatewayTool {
  readonly path: string
  readonly namespace: string
  readonly source: "builtin" | "connector"
  readonly flatName: string
  readonly connectorId?: string | undefined
  readonly remoteToolName?: string | undefined
  readonly description: string
  readonly inputSchema: unknown
  readonly outputSchema?: unknown
  readonly inputPropNames: ReadonlyArray<string>
  readonly annotations: {
    readonly readOnlyHint: boolean
    readonly destructiveHint: boolean
    readonly idempotentHint: boolean
    readonly openWorldHint: boolean
  }
}

const extractPropNames = (schema: unknown): ReadonlyArray<string> => {
  if (!schema || typeof schema !== "object") return []
  const props = (schema as Record<string, unknown>)["properties"]
  if (!props || typeof props !== "object") return []
  return Object.keys(props as Record<string, unknown>)
}

const buildBuiltinCatalog = (): ReadonlyArray<IndexedGatewayTool> => {
  const allTools: ReadonlyArray<Tool.Any> = [
    ...Object.values(OpenAgentsMcpToolkit.tools),
    ...Object.values(ProjectsMcpToolkit.tools),
    ...Object.values(PreviewMcpToolkit.tools),
    ...Object.values(RuntimesMcpToolkit.tools),
    ...Object.values(CapabilitiesMcpToolkit.tools),
    ...Object.values(BrowserMcpToolkit.tools),
    ...Object.values(WebMcpToolkit.tools),
    ...Object.values(PersonalConnectorsMcpToolkit.tools),
    ...Object.values(BriefingsMcpToolkit.tools)
  ]
  return allTools.map((tool) => {
    const flatName = tool.name
    const path = OPENAGENTS_TOOL_PATHS[flatName] ?? `openagents.${flatName}`
    const lastDot = path.lastIndexOf(".")
    const namespace = lastDot > 0 ? path.slice(0, lastDot) : "openagents"
    const inputSchema = normalizeJsonSchema(Tool.getJsonSchema(tool))
    const outputSchema =
      tool.successSchema !== undefined
        ? normalizeJsonSchema(Tool.getJsonSchemaFromSchema(tool.successSchema))
        : undefined
    const readOnlyHint = Context.get(tool.annotations, Tool.Readonly)
    const destructiveHint = Context.get(tool.annotations, Tool.Destructive)
    const idempotentHint = Context.get(tool.annotations, Tool.Idempotent)
    const openWorldHint = Context.get(tool.annotations, Tool.OpenWorld)
    return {
      path,
      namespace,
      source: "builtin" as const,
      flatName,
      description: tool.description ?? flatName,
      inputSchema,
      ...(outputSchema !== undefined ? { outputSchema } : {}),
      inputPropNames: extractPropNames(inputSchema),
      annotations: {
        readOnlyHint,
        destructiveHint,
        idempotentHint,
        openWorldHint
      }
    }
  })
}

const BUILTIN_CATALOG: ReadonlyArray<IndexedGatewayTool> = buildBuiltinCatalog()

const connectorDescriptorToIndexed = (desc: GatewayToolDescriptor): IndexedGatewayTool => {
  const ann =
    desc.annotations && typeof desc.annotations === "object"
      ? (desc.annotations as Record<string, unknown>)
      : {}
  const readOnlyHint = ann["readOnlyHint"] === true
  const destructiveHint =
    typeof ann["destructiveHint"] === "boolean" ? ann["destructiveHint"] : !readOnlyHint
  const idempotentHint = ann["idempotentHint"] === true
  const openWorldHint = ann["openWorldHint"] !== false
  const cleanConn = desc.connectorId.trim()
  const cleanName = desc.name.trim()
  return {
    path: `${cleanConn}.${cleanName}`,
    namespace: cleanConn,
    source: "connector",
    flatName: desc.qualifiedName,
    connectorId: cleanConn,
    remoteToolName: cleanName,
    description: desc.description ?? `${desc.connectorName}: ${cleanName}`,
    inputSchema: normalizeJsonSchema(desc.inputSchema),
    ...(desc.outputSchema !== undefined
      ? { outputSchema: normalizeJsonSchema(desc.outputSchema) }
      : {}),
    inputPropNames: extractPropNames(desc.inputSchema),
    annotations: {
      readOnlyHint,
      destructiveHint,
      idempotentHint,
      openWorldHint
    }
  }
}

// ---- Progressive Gateway Service API ----

export interface ProgressiveGatewayApi {
  readonly skills: (
    account: McpAccountContext,
    input: GatewaySkillsInput
  ) => Effect.Effect<GatewaySkillsResult, string>
  readonly search: (
    account: McpAccountContext,
    input: GatewaySearchInput
  ) => Effect.Effect<GatewaySearchResult, string>
  readonly describe: (
    account: McpAccountContext,
    input: GatewayDescribeInput
  ) => Effect.Effect<GatewayDescribeResult, string>
  readonly call: (
    account: McpAccountContext,
    input: GatewayCallInput
  ) => Effect.Effect<GatewayCallResult, string>
  readonly execute: (
    account: McpAccountContext,
    input: GatewayExecuteInput
  ) => Effect.Effect<GatewayExecuteResult, string>
  readonly readResource: (
    account: McpAccountContext,
    uri: string,
    projectId?: string | undefined
  ) => Effect.Effect<{ readonly uri: string; readonly mimeType: string; readonly text: string }, string>
}

export class ProgressiveGateway extends Context.Service<
  ProgressiveGateway,
  ProgressiveGatewayApi
>()("openagents/mcp/ProgressiveGateway") {
  static readonly layer = Layer.effect(
    ProgressiveGateway,
    Effect.gen(function*() {
      const hub = yield* SessionHub
      const store = yield* SessionEventStore
      const desktopHub = yield* DesktopHostHub
      const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
      const workspaceStoreOpt = yield* Effect.serviceOption(ProjectWorkspaceStore)
      const coordinatorOpt = yield* Effect.serviceOption(ProjectCoordinator)
      const memoryLedgerOpt = yield* Effect.serviceOption(MemoryLedgerStore)
      const ghPrOpt = yield* Effect.serviceOption(GitHubPrService)
      const mcpGatewayOpt = yield* Effect.serviceOption(McpGateway)
      const mcpVaultOpt = yield* Effect.serviceOption(McpCredentialVault)
      const backendOpt = yield* Effect.serviceOption(WorkerBackend)
      const backend = backendOpt._tag === "Some" ? backendOpt.value : undefined
      const workspaceOpt = yield* Effect.serviceOption(WorkspaceService)
      const defaultAllowedRootDir =
        workspaceOpt._tag === "Some" ? workspaceOpt.value.root : process.cwd()
      const previewOpt = yield* Effect.serviceOption(PreviewService)
      const previewService =
        previewOpt._tag === "Some"
          ? previewOpt.value
          : PreviewService.make({
              ...(backend?.preview ? { remotePreview: backend.preview } : {}),
              desktopHub,
              defaultAllowedRootDir
            })
      const acpRegistryOpt = yield* Effect.serviceOption(AcpRegistryService)
      const acpRegistry =
        acpRegistryOpt._tag === "Some"
          ? acpRegistryOpt.value
          : AcpRegistryService.make({ offlineOnly: true })
      const policyOpt = yield* Effect.serviceOption(ManagedPolicy)
      const secretRegOpt = yield* Effect.serviceOption(SecretProviderRegistry)
      const hybridOffloadOpt = yield* Effect.serviceOption(HybridOffloadRouter)
      const runtimeStoreOpt = yield* Effect.serviceOption(AgentRuntimeStore)
      const runtimeStore =
        runtimeStoreOpt._tag === "Some"
          ? runtimeStoreOpt.value
          : AgentRuntimeStore.makeMemory({
              registry: acpRegistry,
              policy: Option.getOrUndefined(policyOpt)
            })
      const capabilityServiceOpt = yield* Effect.serviceOption(TestTimeCapabilityService)
      const capabilityGrantServiceOpt = yield* Effect.serviceOption(CapabilityGrantService)
      const capabilityService =
        capabilityServiceOpt._tag === "Some"
          ? capabilityServiceOpt.value
          : TestTimeCapabilityService.make({
              grantService:
                capabilityGrantServiceOpt._tag === "Some"
                  ? capabilityGrantServiceOpt.value
                  : CapabilityGrantService.makeMemory()
            })
      const browserVaultOpt = yield* Effect.serviceOption(BrowserSessionVault)
      const browserVault =
        browserVaultOpt._tag === "Some"
          ? browserVaultOpt.value
          : BrowserSessionVault.makeMemory({
              policy: Option.getOrUndefined(policyOpt)
            })
      const urlReaderOpt = yield* Effect.serviceOption(UrlReaderService)
      const urlReader =
        urlReaderOpt._tag === "Some"
          ? urlReaderOpt.value
          : yield* Effect.provide(UrlReaderService, UrlReaderService.layerFromEnv)
      const mobilePushOpt = yield* Effect.serviceOption(MobilePushService)
      const consumerOAuthOpt = yield* Effect.serviceOption(ConsumerOAuthService)
      const consumerOAuth =
        consumerOAuthOpt._tag === "Some"
          ? consumerOAuthOpt.value
          : ConsumerOAuthService.makeMemory({
              mobilePush: Option.getOrUndefined(mobilePushOpt)
            })
      const briefingServiceOpt = yield* Effect.serviceOption(BriefingService)
      const briefingService =
        briefingServiceOpt._tag === "Some"
          ? briefingServiceOpt.value
          : BriefingService.makeMemory({
              memoryLedger: Option.getOrUndefined(memoryLedgerOpt),
              mobilePush: Option.getOrUndefined(mobilePushOpt)
            })

      const coreHandlersLayer = makeOpenAgentsToolkitHandlers({ hub, store, desktopHub })
      const projectsHandlersLayer = makeProjectsToolkitHandlers({
        hub,
        eventStore: store,
        teamProjectStoreOpt,
        workspaceStoreOpt,
        coordinatorOpt,
        memoryLedgerOpt,
        ghPrOpt,
        mcpGatewayOpt,
        mcpVaultOpt
      })
      const previewHandlersLayer = makePreviewToolkitHandlers({
        previewService,
        store,
        backend,
        defaultAllowedRootDir
      })
      const runtimesHandlersLayer = makeRuntimesToolkitHandlers({
        runtimeStore,
        acpRegistry,
        desktopHub,
        hybridOffloadRouter: Option.getOrUndefined(hybridOffloadOpt),
        policy: Option.getOrUndefined(policyOpt),
        secretRegistry: Option.getOrUndefined(secretRegOpt)
      })
      const capabilitiesHandlersLayer = makeCapabilitiesToolkitHandlers({
        capabilityService
      })
      const browserHandlersLayer = makeBrowserToolkitHandlers({
        vault: browserVault
      })
      const webHandlersLayer = makeWebToolkitHandlers({ urlReader })
      const personalConnectorsHandlersLayer = makePersonalConnectorsToolkitHandlers({
        consumerOAuth
      })
      const briefingsHandlersLayer = makeBriefingsToolkitHandlers({
        briefings: briefingService
      })

      const coreWithHandler = yield* OpenAgentsMcpToolkit.pipe(Effect.provide(coreHandlersLayer))
      const projectsWithHandler = yield* ProjectsMcpToolkit.pipe(
        Effect.provide(projectsHandlersLayer)
      )
      const previewWithHandler = yield* PreviewMcpToolkit.pipe(
        Effect.provide(previewHandlersLayer)
      )
      const runtimesWithHandler = yield* RuntimesMcpToolkit.pipe(
        Effect.provide(runtimesHandlersLayer)
      )
      const capabilitiesWithHandler = yield* CapabilitiesMcpToolkit.pipe(
        Effect.provide(capabilitiesHandlersLayer)
      )
      const browserWithHandler = yield* BrowserMcpToolkit.pipe(
        Effect.provide(browserHandlersLayer)
      )
      const webWithHandler = yield* WebMcpToolkit.pipe(Effect.provide(webHandlersLayer))
      const personalConnectorsWithHandler = yield* PersonalConnectorsMcpToolkit.pipe(
        Effect.provide(personalConnectorsHandlersLayer)
      )
      const briefingsWithHandler = yield* BriefingsMcpToolkit.pipe(
        Effect.provide(briefingsHandlersLayer)
      )

      const loadDynamicCatalog = (
        account: McpAccountContext,
        projectId?: string | undefined
      ): Effect.Effect<{
        readonly tools: ReadonlyArray<IndexedGatewayTool>
        readonly unavailable: ReadonlyArray<GatewayUnavailableEntry>
      }> =>
        Effect.gen(function*() {
          const cleanPid = (projectId ?? "").trim()
          if (cleanPid.length === 0 || mcpGatewayOpt._tag !== "Some") {
            return { tools: BUILTIN_CATALOG, unavailable: [] }
          }
          const res = yield* mcpGatewayOpt.value
            .listProjectTools({
              accountId: account.accountId,
              projectId: cleanPid,
              publicOrigin: account.origin
            })
            .pipe(Effect.result)
          if (res._tag === "Failure") {
            return {
              tools: BUILTIN_CATALOG,
              unavailable: [{ namespace: `project:${cleanPid}`, reason: res.failure.message }]
            }
          }
          const unavailable: Array<GatewayUnavailableEntry> = [
            ...res.success.authRequired.map((a) => ({
              namespace: a.connectorId,
              reason: `Authentication required (${a.reason}). Authorize at ${a.authorizeUrl}`
            })),
            ...res.success.errors.map((e) => ({
              namespace: e.connectorId,
              reason: e.message
            }))
          ]
          const connectorTools = res.success.tools.map(connectorDescriptorToIndexed)
          return {
            tools: [...BUILTIN_CATALOG, ...connectorTools],
            unavailable
          }
        })

      const summarizeNamespaces = (
        tools: ReadonlyArray<IndexedGatewayTool>
      ): Array<GatewayNamespaceSummary> => {
        const counts = new Map<string, { source: "builtin" | "connector"; count: number }>()
        for (const t of tools) {
          const cur = counts.get(t.namespace)
          if (cur) cur.count += 1
          else counts.set(t.namespace, { source: t.source, count: 1 })
        }
        return Array.from(counts.entries())
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([namespace, info]) => ({
            namespace,
            source: info.source,
            toolCount: info.count
          }))
      }

      const invokeSingleEntry = (
        account: McpAccountContext,
        entry: GatewayCallEntry,
        projectId: string | undefined,
        catalog: ReadonlyArray<IndexedGatewayTool>
      ): Effect.Effect<GatewayCallOutcome> =>
        Effect.gen(function*() {
          const startedAt = Date.now()
          const normalized = normalizeToolPath(entry.path)
          const allPaths = catalog.map((t) => t.path)

          // Resolve built-in by exact dotted path OR direct flat name
          const builtinFlatFromPath =
            PATH_TO_BUILTIN_NAME.get(normalized) ??
            (Object.prototype.hasOwnProperty.call(OPENAGENTS_TOOL_PATHS, normalized)
              ? normalized
              : undefined)
          const found =
            catalog.find((t) => t.path === normalized) ??
            (builtinFlatFromPath
              ? catalog.find((t) => t.source === "builtin" && t.flatName === builtinFlatFromPath)
              : undefined)

          if (!found) {
            return {
              path: entry.path,
              ok: false,
              error: {
                code: "unknown_tool",
                message: `Unknown tool path '${entry.path}'. Use search() to discover exact paths.`
              },
              matches: suggestClosestPaths(normalized, allPaths, 5),
              durationMs: Date.now() - startedAt
            }
          }

          const argsObj: Record<string, unknown> =
            entry.input && typeof entry.input === "object" && !Array.isArray(entry.input)
              ? { ...entry.input }
              : {}

          if (found.source === "builtin") {
            const requiredScopes = requiredScopesForMcpCall("tools/call", found.flatName)
            if (!hasRequiredScopes(account.scopes, requiredScopes)) {
              return {
                path: found.path,
                ok: false,
                error: {
                  code: "insufficient_scope",
                  message: `Tool '${found.path}' requires OAuth scope(s): ${requiredScopes.join(" ")}`
                },
                durationMs: Date.now() - startedAt
              }
            }

            // Inject active project_id automatically if tool accepts `project_id` and caller omitted it
            if (
              projectId &&
              projectId.trim().length > 0 &&
              found.inputPropNames.includes("project_id") &&
              argsObj["project_id"] === undefined
            ) {
              argsObj["project_id"] = projectId.trim()
            }

            const isCore = Object.prototype.hasOwnProperty.call(
              OpenAgentsMcpToolkit.tools,
              found.flatName
            )
            const isPreview = Object.prototype.hasOwnProperty.call(
              PreviewMcpToolkit.tools,
              found.flatName
            )
            const isRuntimes = Object.prototype.hasOwnProperty.call(
              RuntimesMcpToolkit.tools,
              found.flatName
            )
            const isCapabilities = Object.prototype.hasOwnProperty.call(
              CapabilitiesMcpToolkit.tools,
              found.flatName
            )
            const isBrowser = Object.prototype.hasOwnProperty.call(
              BrowserMcpToolkit.tools,
              found.flatName
            )
            const isWeb = Object.prototype.hasOwnProperty.call(
              WebMcpToolkit.tools,
              found.flatName
            )
            const isPersonalConnectors = Object.prototype.hasOwnProperty.call(
              PersonalConnectorsMcpToolkit.tools,
              found.flatName
            )
            const isBriefings = Object.prototype.hasOwnProperty.call(
              BriefingsMcpToolkit.tools,
              found.flatName
            )
            const execEffect = isCore
              ? (coreWithHandler.handle as (n: string, a: unknown) => Effect.Effect<Stream.Stream<any, any, McpCurrentAccount>, any, McpCurrentAccount>)(
                  found.flatName,
                  argsObj
                )
              : isPreview
                ? (previewWithHandler.handle as (n: string, a: unknown) => Effect.Effect<Stream.Stream<any, any, McpCurrentAccount>, any, McpCurrentAccount>)(
                    found.flatName,
                    argsObj
                  )
                : isRuntimes
                  ? (runtimesWithHandler.handle as (n: string, a: unknown) => Effect.Effect<Stream.Stream<any, any, McpCurrentAccount>, any, McpCurrentAccount>)(
                      found.flatName,
                      argsObj
                    )
                  : isCapabilities
                    ? (capabilitiesWithHandler.handle as (n: string, a: unknown) => Effect.Effect<Stream.Stream<any, any, McpCurrentAccount>, any, McpCurrentAccount>)(
                        found.flatName,
                        argsObj
                      )
                    : isBrowser
                      ? (browserWithHandler.handle as (n: string, a: unknown) => Effect.Effect<Stream.Stream<any, any, McpCurrentAccount>, any, McpCurrentAccount>)(
                          found.flatName,
                          argsObj
                        )
                      : isWeb
                        ? (webWithHandler.handle as (n: string, a: unknown) => Effect.Effect<Stream.Stream<any, any, McpCurrentAccount>, any, McpCurrentAccount>)(
                            found.flatName,
                            argsObj
                          )
                        : isPersonalConnectors
                          ? (personalConnectorsWithHandler.handle as (n: string, a: unknown) => Effect.Effect<Stream.Stream<any, any, McpCurrentAccount>, any, McpCurrentAccount>)(
                              found.flatName,
                              argsObj
                            )
                          : isBriefings
                            ? (briefingsWithHandler.handle as (n: string, a: unknown) => Effect.Effect<Stream.Stream<any, any, McpCurrentAccount>, any, McpCurrentAccount>)(
                                found.flatName,
                                argsObj
                              )
                            : (projectsWithHandler.handle as (n: string, a: unknown) => Effect.Effect<Stream.Stream<any, any, McpCurrentAccount>, any, McpCurrentAccount>)(
                                found.flatName,
                                argsObj
                              )

            const runRes = yield* execEffect.pipe(
              Effect.flatMap((stream) => Stream.runLast(stream)),
              Effect.provideService(McpCurrentAccount, account),
              Effect.result
            )

            if (runRes._tag === "Failure") {
              const failure = runRes.failure
              const msg =
                typeof failure === "string"
                  ? failure
                  : failure instanceof Error
                    ? failure.message
                    : String(failure)
              return {
                path: found.path,
                ok: false,
                error: { code: "tool_error", message: msg },
                durationMs: Date.now() - startedAt
              }
            }
            const last = Option.getOrUndefined(runRes.success) as
              | { readonly result?: unknown; readonly isFailure?: boolean }
              | undefined
            if (last?.isFailure === true) {
              return {
                path: found.path,
                ok: false,
                error: {
                  code: "tool_error",
                  message: typeof last.result === "string" ? last.result : JSON.stringify(last.result)
                },
                durationMs: Date.now() - startedAt
              }
            }
            return {
              path: found.path,
              ok: true,
              value: toPlainJson(last?.result ?? null),
              durationMs: Date.now() - startedAt
            }
          }

          // Mounted Project MCP Connector tool
          const cleanPid = (projectId ?? "").trim()
          if (cleanPid.length === 0 || mcpGatewayOpt._tag !== "Some") {
            return {
              path: found.path,
              ok: false,
              error: {
                code: "connector_unavailable",
                message: "Project context or McpGateway is not configured for connector tool calls."
              },
              durationMs: Date.now() - startedAt
            }
          }

          const requiredScopes = found.annotations.readOnlyHint ? ["mcp:read"] : ["mcp:write"]
          if (!hasRequiredScopes(account.scopes, requiredScopes)) {
            return {
              path: found.path,
              ok: false,
              error: {
                code: "insufficient_scope",
                message: `Connector tool '${found.path}' requires scope(s): ${requiredScopes.join(" ")}`
              },
              durationMs: Date.now() - startedAt
            }
          }

          const gwRes = yield* mcpGatewayOpt.value
            .callConnectorTool({
              accountId: account.accountId,
              projectId: cleanPid,
              connectorId: found.connectorId!,
              toolName: found.remoteToolName!,
              arguments: argsObj,
              publicOrigin: account.origin
            })
            .pipe(Effect.result)

          if (gwRes._tag === "Failure") {
            return {
              path: found.path,
              ok: false,
              error: {
                code: gwRes.failure.code ?? "connector_error",
                message: gwRes.failure.message
              },
              durationMs: Date.now() - startedAt
            }
          }

          const outcome = gwRes.success
          if (outcome.status === "auth_required") {
            return {
              path: found.path,
              ok: false,
              error: {
                code: "auth_required",
                message: `Connector '${outcome.connectorName}' requires user authorization at ${outcome.authorizeUrl} (${outcome.reason}). Never substitute another account automatically.`
              },
              durationMs: Date.now() - startedAt
            }
          }
          if (outcome.status === "input_required") {
            return {
              path: found.path,
              ok: false,
              error: {
                code: "input_required",
                message: "Upstream connector requested additional interactive input."
              },
              value: toPlainJson({
                inputRequests: outcome.inputRequests,
                requestState: outcome.requestState
              }),
              durationMs: Date.now() - startedAt
            }
          }
          const plainResult = toPlainJson(outcome.result) as Record<string, unknown>
          if (plainResult["isError"] === true) {
            return {
              path: found.path,
              ok: false,
              value: plainResult,
              error: {
                code: "upstream_tool_error",
                message: "Upstream connector tool returned isError=true"
              },
              durationMs: Date.now() - startedAt
            }
          }
          return {
            path: found.path,
            ok: true,
            value: plainResult["structuredContent"] ?? plainResult,
            durationMs: Date.now() - startedAt
          }
        })

      const skillsImpl: ProgressiveGatewayApi["skills"] = (account, input) =>
        Effect.gen(function*() {
          const ns = (input.namespace ?? "").trim()
          const skillName = (input.name ?? "").trim()
          const fileName = (input.file ?? "").trim()
          const cleanPid = (input.project_id ?? "").trim()

          if (fileName.length > 0 && (ns.length === 0 || skillName.length === 0)) {
            return yield* Effect.fail("file requires both namespace and name")
          }
          if (skillName.length > 0 && ns.length === 0) {
            return yield* Effect.fail("name requires namespace (e.g. { namespace: 'openagents', name: 'control-plane' })")
          }
          if (fileName.includes("..") || fileName.startsWith("/")) {
            return yield* Effect.fail("Invalid skill file path")
          }

          // Specific skill document read
          if (ns === "openagents" && skillName.length > 0) {
            if (skillName !== "control-plane") {
              return yield* Effect.fail(
                `Unknown skill '${skillName}' in namespace 'openagents'. Available: control-plane`
              )
            }
            const targetFile = fileName.length > 0 ? fileName : "SKILL.md"
            const text = (OPENAGENTS_CONTROL_PLANE_SKILL_FILES as Readonly<Record<string, string>>)[targetFile]
            if (text === undefined) {
              return yield* Effect.fail(
                `Unknown file '${targetFile}'. Available: ${Object.keys(OPENAGENTS_CONTROL_PLANE_SKILL_FILES).join(", ")}`
              )
            }
            const uri =
              targetFile === "SKILL.md"
                ? OPENAGENTS_CONTROL_PLANE_SKILL_URI
                : `skill://openagents/control-plane/${targetFile}`
            return {
              document: {
                namespace: "openagents",
                name: "control-plane",
                file: targetFile,
                uri,
                text
              },
              unavailable: []
            }
          }

          // Connector skill read
          if (ns.length > 0 && ns !== "openagents" && skillName.length > 0) {
            if (cleanPid.length === 0 || mcpGatewayOpt._tag !== "Some") {
              return yield* Effect.fail(
                `Connector skill namespace '${ns}' requires an active project_id with McpGateway configured.`
              )
            }
            const listed = yield* mcpGatewayOpt.value
              .listProjectSkills({
                accountId: account.accountId,
                projectId: cleanPid,
                publicOrigin: account.origin,
                connectorId: ns
              })
              .pipe(Effect.mapError((e) => e.message))
            const match = listed.skills.find(
              (s) => s.name === skillName || s.uri === skillName
            )
            if (!match) {
              return yield* Effect.fail(`Skill '${skillName}' not found on connector '${ns}'`)
            }
            const readRes = yield* mcpGatewayOpt.value
              .readConnectorSkill({
                accountId: account.accountId,
                projectId: cleanPid,
                connectorId: ns,
                skillUri: match.uri,
                ...(fileName.length > 0 ? { fileUri: fileName } : {}),
                publicOrigin: account.origin
              })
              .pipe(Effect.mapError((e) => e.message))
            if (readRes.status === "auth_required") {
              return yield* Effect.fail(
                `Connector '${ns}' requires authorization at ${readRes.authorizeUrl}`
              )
            }
            const text = readRes.contents
              .map((c) => ("text" in c && typeof c.text === "string" ? c.text : ""))
              .join("\n")
            return {
              document: {
                namespace: ns,
                name: match.name,
                file: fileName || "SKILL.md",
                uri: match.uri,
                text
              },
              unavailable: []
            }
          }

          // List skills
          const skillsList: Array<GatewaySkillSummary> = []
          const unavailable: Array<GatewayUnavailableEntry> = []
          if (ns.length === 0 || ns === "openagents") {
            skillsList.push({
              namespace: "openagents",
              name: "control-plane",
              uri: OPENAGENTS_CONTROL_PLANE_SKILL_URI,
              description:
                "Control OpenAgents Cloud conversations, Projects v2 workspaces, hash-chained memory ledger, durable tasks, and connected desktop hosts.",
              files: Object.keys(OPENAGENTS_CONTROL_PLANE_SKILL_FILES)
            })
          }
          if (cleanPid.length > 0 && mcpGatewayOpt._tag === "Some" && ns !== "openagents") {
            const listed = yield* mcpGatewayOpt.value
              .listProjectSkills({
                accountId: account.accountId,
                projectId: cleanPid,
                publicOrigin: account.origin,
                ...(ns.length > 0 ? { connectorId: ns } : {})
              })
              .pipe(Effect.result)
            if (listed._tag === "Success") {
              for (const s of listed.success.skills) {
                skillsList.push({
                  namespace: s.connectorId,
                  name: s.name,
                  uri: s.uri,
                  description: s.description,
                  files: ["SKILL.md"]
                })
              }
              for (const a of listed.success.authRequired) {
                unavailable.push({ namespace: a.connectorId, reason: `Auth required: ${a.reason}` })
              }
              for (const e of listed.success.errors) {
                unavailable.push({ namespace: e.connectorId, reason: e.message })
              }
            }
          }
          return { skills: skillsList, unavailable }
        }).pipe(withMcpSpan({ method: "gateway/skills" }))

      const searchImpl: ProgressiveGatewayApi["search"] = (account, input) =>
        Effect.gen(function*() {
          const { tools, unavailable } = yield* loadDynamicCatalog(account, input.project_id)
          const nsFilter = (input.namespace ?? "").trim().toLowerCase()
          const queryRaw = (input.query ?? "").trim().toLowerCase()
          const queryTerms = queryRaw.length > 0 ? queryRaw.split(/\s+/).filter(Boolean) : []
          const limit = Math.max(
            1,
            Math.min(
              PROGRESSIVE_GATEWAY_LIMITS.maxSearchLimit,
              Math.floor(input.limit ?? PROGRESSIVE_GATEWAY_LIMITS.defaultSearchLimit)
            )
          )
          const offset = Math.max(0, Math.floor(input.offset ?? 0))

          const matched = tools
            .filter((t) => {
              if (nsFilter.length > 0) {
                const nsLower = t.namespace.toLowerCase()
                const pathLower = t.path.toLowerCase()
                if (
                  nsLower !== nsFilter &&
                  !nsLower.startsWith(`${nsFilter}.`) &&
                  !pathLower.startsWith(`${nsFilter}.`)
                ) {
                  return false
                }
              }
              if (queryTerms.length === 0) return true
              const haystack = `${t.path} ${t.flatName} ${t.namespace} ${t.description} ${t.inputPropNames.join(" ")}`.toLowerCase()
              return queryTerms.every((term) => haystack.includes(term))
            })
            .map((t) => {
              let score = 0
              if (queryTerms.length > 0) {
                const pLow = t.path.toLowerCase()
                for (const term of queryTerms) {
                  if (pLow.includes(term)) score += 10
                  else if (t.description.toLowerCase().includes(term)) score += 4
                  else score += 1
                }
              }
              return { tool: t, score }
            })
            .sort((a, b) => b.score - a.score || a.tool.path.localeCompare(b.tool.path))

          const totalMatches = matched.length
          const slice = matched.slice(offset, offset + limit)
          const items: Array<GatewaySearchItem> = []
          let byteBudget = 0

          for (const { tool } of slice) {
            const preview = formatCompactInputPreview(tool.inputSchema)
            const item: GatewaySearchItem = {
              path: tool.path,
              namespace: tool.namespace,
              description: truncateOneLine(
                tool.description,
                PROGRESSIVE_GATEWAY_LIMITS.searchDescriptionChars
              ),
              input: preview.text,
              ...(preview.truncated ? { inputTruncated: true as const } : {}),
              readOnly: tool.annotations.readOnlyHint,
              destructive: tool.annotations.destructiveHint
            }
            const itemBytes = Buffer.byteLength(JSON.stringify(item), "utf8")
            if (items.length > 0 && byteBudget + itemBytes > PROGRESSIVE_GATEWAY_LIMITS.searchPageBytes) {
              break
            }
            items.push(item)
            byteBudget += itemBytes
          }

          const nextOffset = offset + items.length
          const remaining = Math.max(0, totalMatches - nextOffset)
          const next =
            remaining > 0
              ? {
                  ...(input.query !== undefined ? { query: input.query } : {}),
                  ...(input.namespace !== undefined ? { namespace: input.namespace } : {}),
                  ...(input.project_id !== undefined ? { project_id: input.project_id } : {}),
                  limit,
                  offset: nextOffset
                }
              : null

          return {
            items,
            namespaces: summarizeNamespaces(tools),
            totalMatches,
            remaining,
            next,
            unavailable: [...unavailable]
          }
        }).pipe(withMcpSpan({ method: "gateway/search" }))

      const describeImpl: ProgressiveGatewayApi["describe"] = (account, input) =>
        Effect.gen(function*() {
          if (input.paths.length === 0) {
            return yield* Effect.fail("paths must contain at least one tool path")
          }
          if (input.paths.length > PROGRESSIVE_GATEWAY_LIMITS.maxDescribePaths) {
            return yield* Effect.fail(
              `At most ${PROGRESSIVE_GATEWAY_LIMITS.maxDescribePaths} paths may be described at once`
            )
          }
          const { tools, unavailable } = yield* loadDynamicCatalog(account, input.project_id)
          const allPaths = tools.map((t) => t.path)
          const items: Array<GatewayDescribeItem> = []
          const missing: Array<{ readonly path: string; readonly matches: Array<string> }> = []

          for (const rawPath of input.paths) {
            const norm = normalizeToolPath(rawPath)
            const flat =
              PATH_TO_BUILTIN_NAME.get(norm) ??
              (Object.prototype.hasOwnProperty.call(OPENAGENTS_TOOL_PATHS, norm) ? norm : undefined)
            const found =
              tools.find((t) => t.path === norm) ??
              (flat ? tools.find((t) => t.source === "builtin" && t.flatName === flat) : undefined)
            if (!found) {
              missing.push({
                path: rawPath,
                matches: suggestClosestPaths(norm, allPaths, 5)
              })
              continue
            }
            items.push({
              path: found.path,
              namespace: found.namespace,
              description: found.description,
              signature: formatFullSignature(found.path, found.inputSchema, found.outputSchema),
              inputSchema: found.inputSchema,
              ...(found.outputSchema !== undefined ? { outputSchema: found.outputSchema } : {}),
              annotations: { ...found.annotations }
            })
          }

          return { items, missing, unavailable: [...unavailable] }
        }).pipe(withMcpSpan({ method: "gateway/describe" }))

      const callImpl: ProgressiveGatewayApi["call"] = (account, input) =>
        Effect.gen(function*() {
          const callsList = Array.isArray(input.calls) ? input.calls : [input.calls]
          if (callsList.length === 0) {
            return yield* Effect.fail("calls must contain at least one tool call")
          }
          if (callsList.length > PROGRESSIVE_GATEWAY_LIMITS.maxBatchCalls) {
            return yield* Effect.fail(
              `At most ${PROGRESSIVE_GATEWAY_LIMITS.maxBatchCalls} calls may be batched at once`
            )
          }
          const { tools } = yield* loadDynamicCatalog(account, input.project_id)
          const results = yield* Effect.forEach(
            callsList,
            (entry) => invokeSingleEntry(account, entry, input.project_id, tools),
            { concurrency: 8 }
          )
          return { results }
        }).pipe(withMcpSpan({ method: "gateway/call" }))

      const executeImpl: ProgressiveGatewayApi["execute"] = (account, input) =>
        Effect.gen(function*() {
          const code = input.code ?? ""
          if (code.trim().length === 0) {
            return yield* Effect.fail("code is required")
          }
          if (code.length > PROGRESSIVE_GATEWAY_LIMITS.maxCodeChars) {
            return {
              ok: false,
              error: {
                code: "budget_exceeded",
                message: `Code exceeds maxCodeChars limit (${PROGRESSIVE_GATEWAY_LIMITS.maxCodeChars})`
              },
              callLog: [],
              unavailable: []
            }
          }

          const maxCalls = Math.max(
            1,
            Math.min(
              PROGRESSIVE_GATEWAY_LIMITS.maxToolCalls,
              Math.floor(input.max_tool_calls ?? PROGRESSIVE_GATEWAY_LIMITS.maxToolCalls)
            )
          )
          const timeoutMs = Math.max(
            500,
            Math.min(
              PROGRESSIVE_GATEWAY_LIMITS.maxTimeoutMs,
              Math.floor(input.timeout_ms ?? PROGRESSIVE_GATEWAY_LIMITS.defaultTimeoutMs)
            )
          )

          const { tools: catalog, unavailable } = yield* loadDynamicCatalog(account, input.project_id)
          const callLog: Array<GatewayExecuteCallLog> = []
          let callCount = 0

          const dispatchToolFromScript = async (
            path: string,
            rawArgs: unknown
          ): Promise<unknown> => {
            callCount += 1
            if (callCount > maxCalls) {
              throw new Error(`BudgetExceeded: exceeded maxToolCalls (${maxCalls})`)
            }
            const started = Date.now()
            if (path === "search") {
              const res = await Effect.runPromise(
                searchImpl(account, {
                  ...((rawArgs as Record<string, unknown>) ?? {}),
                  ...(input.project_id ? { project_id: input.project_id } : {})
                })
              )
              callLog.push({ path: "search", ok: true, durationMs: Date.now() - started })
              return res
            }
            if (path === "describe") {
              const res = await Effect.runPromise(
                describeImpl(account, {
                  paths: Array.isArray((rawArgs as { paths?: unknown })?.paths)
                    ? ((rawArgs as { paths: Array<string> }).paths)
                    : [],
                  ...(input.project_id ? { project_id: input.project_id } : {})
                })
              )
              callLog.push({ path: "describe", ok: true, durationMs: Date.now() - started })
              return res
            }
            if (path === "skills") {
              const res = await Effect.runPromise(
                skillsImpl(account, {
                  ...((rawArgs as Record<string, unknown>) ?? {}),
                  ...(input.project_id ? { project_id: input.project_id } : {})
                })
              )
              callLog.push({ path: "skills", ok: true, durationMs: Date.now() - started })
              return res
            }

            const outcome = await Effect.runPromise(
              invokeSingleEntry(
                account,
                {
                  path,
                  input:
                    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
                      ? (rawArgs as Record<string, unknown>)
                      : {}
                },
                input.project_id,
                catalog
              )
            )
            callLog.push({
              path: outcome.path,
              ok: outcome.ok,
              durationMs: outcome.durationMs,
              ...(outcome.error ? { error: `${outcome.error.code}: ${outcome.error.message}` } : {})
            })
            if (!outcome.ok) {
              throw new Error(
                `${outcome.error?.code ?? "tool_error"}: ${outcome.error?.message ?? "Tool call failed"}`
              )
            }
            return outcome.value
          }

          const FORBIDDEN_PROPS = new Set(["constructor", "__proto__", "prototype", "toString", "valueOf"])

          const makeToolsProxy = (segments: ReadonlyArray<string>): unknown => {
            const target = function() {}
            return new Proxy(target, {
              get(_t, prop) {
                if (typeof prop === "symbol" || prop === "then") return undefined
                if (FORBIDDEN_PROPS.has(prop)) return undefined
                return makeToolsProxy([...segments, prop])
              },
              apply(_t, _thisArg, argArray) {
                if (segments.length === 0) {
                  return Promise.reject(new Error("Specify a tool path such as tools.openagents.projects.list({})"))
                }
                const path = segments.join(".")
                return dispatchToolFromScript(path, argArray[0] ?? {})
              }
            })
          }

          const sandbox = Object.create(null) as Record<string, unknown>
          sandbox["tools"] = makeToolsProxy([])
          const vmCtx = vm.createContext(sandbox, {
            name: "openagents-progressive-code-mode",
            codeGeneration: { strings: false, wasm: false }
          })

          const wrappedSource = `(async () => {\n"use strict";\n${code}\n})()`

          const rawOutcome = yield* Effect.promise(async () => {
            let timer: ReturnType<typeof setTimeout> | undefined
            try {
              const script = new vm.Script(wrappedSource, { filename: "execute.js" })
              const promise = script.runInContext(vmCtx, { timeout: timeoutMs }) as Promise<unknown>
              const timeoutPromise = new Promise<never>((_resolve, reject) => {
                timer = setTimeout(
                  () => reject(new Error(`BudgetExceeded: execution timed out after ${timeoutMs}ms`)),
                  timeoutMs
                )
              })
              const value = await Promise.race([promise, timeoutPromise])
              return { ok: true as const, value }
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err)
              const codeTag = message.startsWith("BudgetExceeded:")
                ? "budget_exceeded"
                : message.includes("Code generation from strings disallowed")
                  ? "sandbox_denied"
                  : "execution_error"
              return { ok: false as const, code: codeTag, message }
            } finally {
              if (timer !== undefined) clearTimeout(timer)
            }
          })

          if (!rawOutcome.ok) {
            return {
              ok: false,
              error: { code: rawOutcome.code, message: rawOutcome.message },
              callLog,
              unavailable: [...unavailable]
            }
          }

          const plain = toPlainJson(rawOutcome.value ?? null)
          const serialized = JSON.stringify(plain) ?? "null"
          const outputBytes = Buffer.byteLength(serialized, "utf8")
          if (outputBytes > PROGRESSIVE_GATEWAY_LIMITS.maxOutputBytes) {
            const head = serialized.slice(0, PROGRESSIVE_GATEWAY_LIMITS.maxOutputBytes - 128)
            return {
              ok: true,
              value: `${head}… [truncated ${outputBytes} bytes to ${PROGRESSIVE_GATEWAY_LIMITS.maxOutputBytes} byte budget]`,
              truncated: true,
              outputBytes,
              callLog,
              unavailable: [...unavailable]
            }
          }

          return {
            ok: true,
            value: plain,
            truncated: false,
            outputBytes,
            callLog,
            unavailable: [...unavailable]
          }
        }).pipe(withMcpSpan({ method: "gateway/execute" }))

      const readResourceImpl: ProgressiveGatewayApi["readResource"] = (
        account,
        rawUri,
        projectId
      ) =>
        Effect.gen(function*() {
          const uri = rawUri.trim()
          const cleanPid = (projectId ?? "").trim()

          // Route SEP-2640 skill:// URIs (advertised by `skills`) so `oa-mcp resource skill://...`
          // works seamlessly for both built-in `openagents/control-plane` and mounted connector skills.
          if (uri.startsWith("skill://")) {
            const skillMatch = /^skill:\/\/([^/]+)\/([^/]+)(?:\/(.+))?$/.exec(uri)
            if (skillMatch) {
              let ns: string
              let skillName: string
              let fileName: string | undefined
              try {
                ns = decodeURIComponent(skillMatch[1]!).trim()
                skillName = decodeURIComponent(skillMatch[2]!).trim()
                fileName = skillMatch[3] ? decodeURIComponent(skillMatch[3]).trim() : undefined
              } catch {
                return yield* Effect.fail(`Invalid skill URI encoding: ${uri}`)
              }
              if (fileName && (fileName.includes("..") || fileName.startsWith("/"))) {
                return yield* Effect.fail("Invalid skill file path")
              }
              const viaSkills = yield* skillsImpl(account, {
                namespace: ns,
                name: skillName,
                ...(fileName ? { file: fileName } : {}),
                ...(cleanPid.length > 0 ? { project_id: cleanPid } : {})
              }).pipe(Effect.result)
              if (viaSkills._tag === "Success" && viaSkills.success.document) {
                const doc = viaSkills.success.document
                return {
                  uri: doc.uri,
                  mimeType: doc.file.toLowerCase().endsWith(".md")
                    ? "text/markdown"
                    : "text/plain",
                  text: doc.text
                }
              }
              if (ns === "openagents" && viaSkills._tag === "Failure") {
                return yield* Effect.fail(viaSkills.failure)
              }
            }
            // Fallback: match exact skill URI advertised by any mounted Project MCP Connector
            if (cleanPid.length > 0 && mcpGatewayOpt._tag === "Some") {
              const listed = yield* mcpGatewayOpt.value
                .listProjectSkills({
                  accountId: account.accountId,
                  projectId: cleanPid,
                  publicOrigin: account.origin
                })
                .pipe(Effect.mapError((e) => e.message))
              const matched = listed.skills.find((s) => {
                if (s.uri === uri) return true
                const base = s.uri.replace(/\/SKILL\.md$/i, "")
                return uri === base || uri.startsWith(`${base}/`)
              })
              if (matched) {
                const base = matched.uri.replace(/\/SKILL\.md$/i, "")
                const relFile =
                  uri === matched.uri || uri === base
                    ? undefined
                    : uri.slice(base.length + 1)
                if (relFile && (relFile.includes("..") || relFile.startsWith("/"))) {
                  return yield* Effect.fail("Invalid skill file path")
                }
                const readRes = yield* mcpGatewayOpt.value
                  .readConnectorSkill({
                    accountId: account.accountId,
                    projectId: cleanPid,
                    connectorId: matched.connectorId,
                    skillUri: matched.uri,
                    ...(relFile ? { fileUri: relFile } : {}),
                    publicOrigin: account.origin
                  })
                  .pipe(Effect.mapError((e) => e.message))
                if (readRes.status === "auth_required") {
                  return yield* Effect.fail(
                    `Connector '${matched.connectorId}' requires authorization at ${readRes.authorizeUrl}`
                  )
                }
                const text = readRes.contents
                  .map((c) => ("text" in c && typeof c.text === "string" ? c.text : ""))
                  .join("\n")
                return {
                  uri,
                  mimeType: (relFile ?? "SKILL.md").toLowerCase().endsWith(".md")
                    ? "text/markdown"
                    : "text/plain",
                  text
                }
              }
            }
            return yield* Effect.fail(`Resource not found: ${uri}`)
          }

          if (uri === "openagents://projects") {
            if (teamProjectStoreOpt._tag !== "Some") {
              return { uri, mimeType: "application/json", text: JSON.stringify({ projects: [] }, null, 2) }
            }
            const projects = yield* teamProjectStoreOpt.value
              .listProjects(account.accountId, { includeArchived: false })
              .pipe(Effect.mapError((e) => e.message))
            return { uri, mimeType: "application/json", text: JSON.stringify({ projects }, null, 2) }
          }
          if (uri === "openagents://conversations") {
            const conversations = yield* store
              .listConversations(account.accountId, { includeArchived: false, limit: 50 })
              .pipe(Effect.mapError((e) => e.message))
            return { uri, mimeType: "application/json", text: JSON.stringify({ conversations }, null, 2) }
          }
          if (uri === "openagents://hosts") {
            const res = yield* desktopHub
              .listHosts(account.accountId)
              .pipe(Effect.mapError((e) => e.message))
            return { uri, mimeType: "application/json", text: JSON.stringify({ hosts: res.hosts }, null, 2) }
          }
          if (uri === "openagents://runtimes") {
            const runtimes = yield* runtimeStore
              .listRuntimes(account.accountId)
              .pipe(Effect.mapError((e) => e.message))
            return { uri, mimeType: "application/json", text: JSON.stringify({ runtimes }, null, 2) }
          }
          if (uri === "openagents://capabilities") {
            const capabilities = yield* capabilityService.listCapabilities(account.accountId)
            return { uri, mimeType: "application/json", text: JSON.stringify({ capabilities }, null, 2) }
          }
          if (uri === "openagents://browser-sessions") {
            const sessions = yield* browserVault
              .listSessions(account.accountId)
              .pipe(Effect.mapError((e) => e.message))
            return { uri, mimeType: "application/json", text: JSON.stringify({ sessions }, null, 2) }
          }
          if (uri === "openagents://briefings") {
            const listed = yield* briefingService
              .listBriefings(account.accountId)
              .pipe(Effect.mapError((e) => e.message))
            return { uri, mimeType: "application/json", text: JSON.stringify(listed, null, 2) }
          }
          const convMatch = /^openagents:\/\/conversations\/([^/]+)$/.exec(uri)
          if (convMatch) {
            const cid = decodeURIComponent(convMatch[1]!)
            const conv = yield* store
              .getConversation(account.accountId, cid)
              .pipe(Effect.mapError((e) => e.message))
            if (!conv) return yield* Effect.fail(`Conversation '${cid}' not found`)
            const events = yield* store
              .listEvents(account.accountId, cid, 0, 200)
              .pipe(Effect.mapError((e) => e.message))
            return {
              uri,
              mimeType: "application/json",
              text: JSON.stringify(
                { conversation: conv, url: `${account.origin}/chat/${cid}`, summary: summarizeTurnEvents(events), events },
                null,
                2
              )
            }
          }
          const projMatch = /^openagents:\/\/projects\/([^/]+)\/(workspace|memory|prs|library|routines)$/.exec(uri)
          if (projMatch) {
            const pid = decodeURIComponent(projMatch[1]!)
            const section = projMatch[2]!
            if (section === "memory") {
              if (teamProjectStoreOpt._tag !== "Some") {
                return yield* Effect.fail("TeamProjectStore is not configured")
              }
              const project = yield* teamProjectStoreOpt.value
                .getProject(account.accountId, pid)
                .pipe(Effect.mapError((e) => e.message))
              if (!project) return yield* Effect.fail(`Project '${pid}' not found`)
              const ledger =
                memoryLedgerOpt._tag === "Some"
                  ? yield* memoryLedgerOpt.value
                      .searchFacts(account.accountId, { scope: "project", ownerKey: pid, limit: 100 })
                      .pipe(Effect.orElseSucceed(() => null))
                  : null
              const verification =
                memoryLedgerOpt._tag === "Some"
                  ? yield* memoryLedgerOpt.value
                      .verifyChain(account.accountId, { scope: "project", ownerKey: pid })
                      .pipe(Effect.orElseSucceed(() => null))
                  : null
              return {
                uri,
                mimeType: "application/json",
                text: JSON.stringify(
                  {
                    projectId: pid,
                    memoryDoc: project.memoryDoc ?? "",
                    memoryUpdatedAtMs: project.memoryUpdatedAtMs ?? null,
                    ledger,
                    verification
                  },
                  null,
                  2
                )
              }
            }
            if (workspaceStoreOpt._tag !== "Some") {
              return yield* Effect.fail("ProjectWorkspaceStore is not configured")
            }
            const ws = yield* workspaceStoreOpt.value
              .getWorkspace(account.accountId, pid)
              .pipe(Effect.mapError((e) => e.message))
            if (!ws) return yield* Effect.fail(`Project '${pid}' not found`)
            const payload =
              section === "workspace"
                ? { workspace: ws, url: `${account.origin}/projects/${pid}` }
                : section === "prs"
                  ? { projectId: pid, pullRequests: ws.pullRequests }
                  : section === "library"
                    ? { projectId: pid, items: ws.libraryItems }
                    : { projectId: pid, routines: ws.routines }
            return { uri, mimeType: "application/json", text: JSON.stringify(payload, null, 2) }
          }
          return yield* Effect.fail(`Resource not found: ${uri}`)
        }).pipe(withMcpSpan({ method: "gateway/resource" }))

      return ProgressiveGateway.of({
        skills: skillsImpl,
        search: searchImpl,
        describe: describeImpl,
        call: callImpl,
        execute: executeImpl,
        readResource: readResourceImpl
      })
    })
  )
}

// ---- Constant 5-Tool Progressive MCP Toolkit (`POST /mcp/gateway`) ----

const ProgressiveSkillsTool = Tool.make("skills", {
  description:
    "Discover and read workflow skills (SEP-2640). Pass {} to list all skills, { namespace } for one namespace, or { namespace, name, file? } to read a skill guide.",
  parameters: GatewaySkillsInputSchema,
  success: GatewaySkillsResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ProgressiveSearchTool = Tool.make("search", {
  description:
    "Search OpenAgents Control Plane, Projects v2, and mounted project MCP tools by keywords or namespace. Returns compact dotted paths (e.g. openagents.projects.list), 1-line descriptions, input previews, and pagination cursor without flooding context.",
  parameters: GatewaySearchInputSchema,
  success: GatewaySearchResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ProgressiveDescribeTool = Tool.make("describe", {
  description:
    "Load the full description, TypeScript signature, and JSON input/output schemas for 1–20 exact tool paths returned by search. Unknown paths return closest matches.",
  parameters: GatewayDescribeInputSchema,
  success: GatewayDescribeResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const ProgressiveCallTool = Tool.make("call", {
  description:
    "Invoke one tool ({ path, input }) or a concurrent batch of independent tools by exact path from search. Enforces per-tool OAuth scopes and Vault credential isolation.",
  parameters: GatewayCallInputSchema,
  success: GatewayCallResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const ProgressiveExecuteTool = Tool.make("execute", {
  description:
    "Code-Mode: run a bounded async JavaScript snippet over tools.<namespace>.<tool>(input) to chain multiple calls or filter large responses before returning a compact result + callLog.",
  parameters: GatewayExecuteInputSchema,
  success: GatewayExecuteResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

export const ProgressiveGatewayToolkit = Toolkit.make(
  ProgressiveSkillsTool,
  ProgressiveSearchTool,
  ProgressiveDescribeTool,
  ProgressiveCallTool,
  ProgressiveExecuteTool
)

export const OPENAGENTS_PROGRESSIVE_MCP_META = {
  name: "openagents-mcp-gateway",
  version: "2.0.0",
  description: "OpenAgents Progressive MCP Tool Gateway (5 constant-size meta-tools over Projects v2, Control Plane & Project MCP Connectors)",
  websiteUrl: "https://openagents.com",
  instructions:
    "Progressive MCP Gateway: use search() to discover exact tool paths under openagents.* (projects, threads, prs, library, routines, memory, conversations, desktop, connectors) and mounted project connectors; describe() for full schemas; call() for direct single/batch execution; execute() for multi-step Code-Mode filtering/chaining; skills() for workflow guides.",
  cacheHints: {
    discover: { ttl: "30 seconds" as const, cacheScope: "private" as const },
    tools: { ttl: "30 seconds" as const, cacheScope: "private" as const },
    skills: { ttl: "5 minutes" as const, cacheScope: "private" as const }
  }
} as const

export const makeProgressiveGatewayRegistrations = (options?: {
  readonly fallbackAccount?: McpAccountContext | undefined
  readonly fallbackOrigin?: string | undefined
}) =>
  Layer.unwrap(
    Effect.gen(function*() {
      const auth = yield* Auth
      const gateway = yield* ProgressiveGateway
      const authMiddleware = makeMcpAuthMiddleware(auth, {
        ...options,
        resourcePath: "/mcp/gateway"
      })

      const handlers = ProgressiveGatewayToolkit.toLayer({
        skills: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            return yield* gateway.skills(account, params)
          }),
        search: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            return yield* gateway.search(account, params)
          }),
        describe: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            return yield* gateway.describe(account, params)
          }),
        call: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            return yield* gateway.call(account, params)
          }),
        execute: (params) =>
          Effect.gen(function*() {
            const account = yield* McpCurrentAccount
            return yield* gateway.execute(account, params)
          })
      })

      return Layer.mergeAll(
        McpServer.toolkit(ProgressiveGatewayToolkit).pipe(Layer.provide(handlers)),
        OpenAgentsControlPlaneSkill
      ).pipe(Layer.provide(authMiddleware.layer))
    })
  )
