// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Two-Tier Static vs. Dynamic Tool Partitioning (`#14252`).
 *
 * Keeps `event.tools` bounded to a lean static Tier 1 coding core (`<= 5,500` tokens)
 * while offloading secondary `"openagents"` capabilities (`memory_*`, `subagent`, `skill`,
 * `webfetch`, `websearch`, conversation search) and MCP server namespaces (`<mcp-server-id>`)
 * behind `get_dynamic_tools` (5 lookup modes) and `call_dynamic_tool` (full permission,
 * CWD-confinement, TCC guard, FaithCheck, and output-spill hook parity, plus wrong-namespace
 * and flattened-argument self-healing shims).
 */
import type { Tool } from "@opencode/plugin/effect"
import { Schema } from "effect"
import {
  compactDynamicToolSchemaForLookup,
  MAX_DYNAMIC_NAMESPACE_LOOKUP_BYTES
} from "./harness/prefixStability.ts"
import { isGitHubToolName } from "./tools/githubTools.ts"

export const GET_DYNAMIC_TOOLS_NAME = "get_dynamic_tools"
export const CALL_DYNAMIC_TOOL_NAME = "call_dynamic_tool"
export const DELEGATE_AGENT_TOOL_NAME = "delegate_agent"
export const OPENAGENTS_DYNAMIC_NAMESPACE = "openagents"
export const RSI_DYNAMIC_NAMESPACE = "rsi"
export const PROGRAMMATIC_BATCH_TOOL_NAME = "execute_batch"
export const PROGRAMMATIC_BATCH_MAX_TIMEOUT_MS = 120_000
export const PROGRAMMATIC_BATCH_TOOL_DESCRIPTION = [
  "Programmatic JS/TS multi-tool batch runner (`@opencode/codemode`) with hard <= 120s timeout and 12K disk spilling.",
  "USE ONLY WHEN: Fanning out, paginating, or joining results across >= 8 structured MCP or read-only tool calls where sequential LLM turns would copy intermediate IDs/JSON back and forth.",
  "NEVER USE FOR: Normal 1-5 call read/glob/grep/edit coding steps (batch those directly as parallel native tool calls) or OS shell commands (use shell)."
].join(" ")
export const TIER1_STATIC_MAX_TOKENS = 5_000
export const DYNAMIC_SEARCH_DESC_MAX_CHARS = 160

/**
 * Tier 1 static core coding & control primitives kept permanently in `event.tools`.
 * Model-family policy (`isPatchEditingModel` / OpenCode `modelTools`) exposes `patch` on
 * GPT-5/Codex models and `edit` + `write` on Gemini/Claude/Grok/Psionic models, while keeping
 * `"shell"` as the sole serialized shell schema (`"bash"` is normalized as an execution alias).
 */
export const TIER1_STATIC_CORE_TOOLS: ReadonlySet<string> = new Set([
  "ack_notification",
  "bash",
  "call_dynamic_tool",
  "edit",
  "get_dynamic_tools",
  "glob",
  "grep",
  "patch",
  "question",
  "read",
  "shell",
  "write"
])

const DEFAULT_NAMESPACE_NOTES: Readonly<Record<string, string>> = {
  openagents:
    "Built-in OpenAgents secondary tools: verified memory CRUD (`memory_*`), subagents, skills, web search/fetch, and session search.",
  swarm:
    "Built-in OpenAgents BitTorrent / PirateFace model swarm & seeding tools: inspect local seeds/peers/trackers (`swarm_status`, `swarm_inspect_torrent`), search PirateFace catalog, download models, pause/resume/remove seeds (`swarm_control`), configure seeding, publish torrents, and view global pyramid.",
  rsi:
    "Built-in OpenAgents RSI (`/rsi`) recursive self-improvement tools: synthesize sealed Dev/Confirm/Vault benchmarks (`T1-T6`) and run Day-Zero calibration (`rsi_onboard`), start/pause/resume autonomous hillclimbing shifts (`rsi_start`, `rsi_run_shift`, `rsi_pause`, `rsi_resume`), inspect Baseline -> Champion status (`rsi_status`), and configure monthly Cloud USD Credit caps (`rsi_set_cap`).",
  automation: "Scheduled recurring or one-shot background automations and reminders.",
  mcp: "MCP server inspection, authentication, and resource utilities.",
  lsp: "Language Server Protocol symbol navigation and workspace diagnostics.",
  artifact: "Session artifact creation and inspection utilities.",
  external_agents:
    "Sovereign external coding agent delegates (Google Antigravity ACP and Claude Agent SDK) behind LoopbackProviderProxy and worktree patch verification."
}

export interface DynamicToolEntry {
  readonly namespace: string
  readonly toolName: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
  /** Canonical OpenCode tool ID passed to `toolCtx.tool.call(targetId, args)`. */
  readonly targetId: string
  readonly source: "opencode" | "external"
  readonly readOnly?: boolean | undefined
  readonly requiresApproval?: boolean | undefined
  readonly explicitlyDenied?: boolean | undefined
}

export interface DynamicExternalToolSpec {
  readonly name: string
  readonly description: string
  readonly inputSchema?: Readonly<Record<string, unknown>> | Schema.Top | undefined
  readonly permission?: string | undefined
  /** Mark tool explicitly read-only (`true`) or mutating (`false`) for Two-Step Smart Mode MCP gating (#14264). */
  readonly readOnly?: boolean | undefined
  /** Require Two-Step Smart Mode confirmation + OpenCode interactive permission approval (#14264). */
  readonly requiresApproval?: boolean | undefined
  readonly execute: (
    args: Record<string, unknown>,
    ctx: { readonly sessionID: string; readonly cwd: string }
  ) =>
    | Promise<string | { readonly text: string; readonly metadata?: Readonly<Record<string, unknown>> | undefined }>
    | string
    | { readonly text: string; readonly metadata?: Readonly<Record<string, unknown>> | undefined }
}

export interface DynamicNamespaceRegistration {
  readonly namespace: string
  readonly description?: string | undefined
  readonly instructions?: string | undefined
  /** Enforce Two-Step Smart Mode approval on non-readOnly tools in this namespace (#14264). */
  readonly requireApprovalByDefault?: boolean | undefined
  /** Explicit deny list of tool names in this namespace (`inc-4788`: always fails closed immediately). */
  readonly deniedTools?: ReadonlyArray<string> | undefined
  readonly tools: ReadonlyArray<DynamicExternalToolSpec>
}

export interface GetDynamicToolsInput {
  readonly namespace?: string | undefined
  readonly toolName?: string | undefined
  readonly pattern?: string | undefined
}

export type ResolvedDynamicCall =
  | {
      readonly ok: true
      readonly entry: DynamicToolEntry
      readonly arguments: Record<string, unknown>
      readonly namespaceRepaired: boolean
      readonly flattenedRepaired: boolean
      readonly requestApproval: boolean
      readonly approvalReason: string
    }
  | {
      readonly ok: false
      readonly error: string
    }

const asPlainRecord = (val: unknown): Record<string, unknown> =>
  typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {}

export const extractToolInputJsonSchema = (rawInput: unknown): Readonly<Record<string, unknown>> => {
  if (rawInput === undefined || rawInput === null) {
    return { type: "object", properties: {}, additionalProperties: false }
  }
  if (Schema.isSchema(rawInput)) {
    try {
      const doc = Schema.toJsonSchemaDocument(rawInput as Schema.Top, {
        onExcessProperty: "error"
      })
      if (Object.keys(doc.definitions).length === 0) {
        return doc.schema as unknown as Readonly<Record<string, unknown>>
      }
      return {
        ...(doc.schema as unknown as Record<string, unknown>),
        $defs: doc.definitions
      }
    } catch {
      return { type: "object", additionalProperties: true }
    }
  }
  if (typeof rawInput === "object" && !Array.isArray(rawInput)) {
    const rec = rawInput as Record<string, unknown>
    if ("~standard" in rec) {
      try {
        const std = rec["~standard"] as Record<string, unknown>
        const js = std["jsonSchema"] as Record<string, (opts: { target: string }) => Record<string, unknown>> | undefined
        if (typeof js?.["input"] === "function") {
          return js["input"]({ target: "draft-2020-12" })
        }
      } catch {
        // Fall through to generic object schema.
      }
      return { type: "object", additionalProperties: true }
    }
    return rec
  }
  return { type: "object", additionalProperties: true }
}

export const truncateDynamicDescription = (
  description: string,
  maxChars: number = DYNAMIC_SEARCH_DESC_MAX_CHARS
): string => {
  const singleLine = description.replace(/\s+/g, " ").trim()
  if (singleLine.length <= maxChars) return singleLine
  return `${singleLine.slice(0, Math.max(24, maxChars - 1)).trimEnd()}…`
}

const extractRequiredAndOptionalParams = (
  schema: Readonly<Record<string, unknown>>
): { readonly required: ReadonlyArray<string>; readonly optional: ReadonlyArray<string> } => {
  const props = asPlainRecord(schema["properties"])
  const reqSet = new Set(
    Array.isArray(schema["required"])
      ? (schema["required"] as Array<unknown>).filter((x): x is string => typeof x === "string")
      : []
  )
  const required: Array<string> = []
  const optional: Array<string> = []
  for (const key of Object.keys(props).sort()) {
    if (reqSet.has(key)) required.push(key)
    else optional.push(key)
  }
  return { required, optional }
}

const buildSafeMatcher = (pattern: string): ((candidate: string) => boolean) => {
  try {
    const rx = new RegExp(pattern, "i")
    return (candidate: string) => rx.test(candidate)
  } catch {
    const needle = pattern.toLowerCase()
    return (candidate: string) => candidate.toLowerCase().includes(needle)
  }
}

const WRAPPER_META_KEYS = new Set([
  "namespace",
  "toolName",
  "tool_name",
  "tool",
  "name",
  "arguments",
  "args",
  "input",
  "parameters",
  "requestApproval",
  "request_approval",
  "approvalReason",
  "approval_reason"
])

/**
 * Strips OpenCode's verbose `# Code Mode` system block when `execute` is replaced by
 * `get_dynamic_tools` + `call_dynamic_tool`, keeping static system tokens compact.
 */
export const stripOpenCodeCodeModeSection = (
  systemParts: Array<{ type: string; text?: string | undefined; [k: string]: unknown }>
): void => {
  for (let i = 0; i < systemParts.length; i++) {
    const part = systemParts[i]!
    if (typeof part.text !== "string") continue
    let nextText = part.text
    const markerIdx = nextText.indexOf("\n# Code Mode\n")
    if (markerIdx >= 0) {
      nextText = nextText.slice(0, markerIdx).trimEnd()
    } else if (nextText.startsWith("# Code Mode\n")) {
      nextText = ""
    }
    nextText = nextText.replace(
      /\n*When you create a worktree outside the current working directory[^\n]*`execute`[^\n]*/g,
      ""
    )
    if (nextText !== part.text) {
      systemParts[i] = {
        ...part,
        text: nextText.trimEnd()
      }
    }
  }
}

export class DynamicToolRegistry {
  private readonly openCodeEntries = new Map<string, DynamicToolEntry>()
  private readonly externalNamespaces = new Map<string, DynamicNamespaceRegistration>()
  private readonly externalEntries = new Map<string, DynamicToolEntry>()
  private readonly customNamespaceNotes = new Map<string, string>()
  private reloadHook: (() => Promise<void>) | null = null

  setReloadHook(hook: (() => Promise<void>) | null): void {
    this.reloadHook = hook
  }

  /**
   * Synchronizes Tier 2 tools from OpenCode's live `ctx.tool.list()` snapshot.
   */
  syncOpenCodeTools(
    tools: ReadonlyArray<Tool.Info & { readonly id: string }>,
    opts?: {
      readonly suppressOpenCodeSessionSearch?: boolean | undefined
      readonly allowProgrammaticBatchTool?: boolean | undefined
      readonly suppressDelegateAgentTool?: boolean | undefined
    }
  ): void {
    this.openCodeEntries.clear()
    for (const tool of tools) {
      const rawName = tool.name
      if (rawName.startsWith("__oa_container_")) continue
      if (isGitHubToolName(rawName)) continue
      if (rawName === DELEGATE_AGENT_TOOL_NAME && opts?.suppressDelegateAgentTool === true) {
        continue
      }
      const explicitNs = tool.options?.namespace?.trim() ?? ""
      if (rawName === "execute") {
        if (
          opts?.allowProgrammaticBatchTool === true &&
          !tools.some((t) => t.name === PROGRAMMATIC_BATCH_TOOL_NAME)
        ) {
          const key = `${OPENAGENTS_DYNAMIC_NAMESPACE}:${PROGRAMMATIC_BATCH_TOOL_NAME}`
          this.openCodeEntries.set(key, {
            namespace: OPENAGENTS_DYNAMIC_NAMESPACE,
            toolName: PROGRAMMATIC_BATCH_TOOL_NAME,
            description: PROGRAMMATIC_BATCH_TOOL_DESCRIPTION,
            inputSchema: extractToolInputJsonSchema(tool.input),
            targetId: tool.id,
            source: "opencode"
          })
        }
        continue
      }
      if (rawName === PROGRAMMATIC_BATCH_TOOL_NAME && opts?.allowProgrammaticBatchTool === false) {
        continue
      }
      if (explicitNs.length === 0 && TIER1_STATIC_CORE_TOOLS.has(rawName)) {
        continue
      }
      if (opts?.suppressOpenCodeSessionSearch && explicitNs === "opencode.session") {
        continue
      }
      // Skip externally managed tool registrations so `externalEntries` stays authoritative for them.
      if (explicitNs.length > 0 && this.externalNamespaces.has(explicitNs)) {
        continue
      }
      const namespace = explicitNs.length > 0 ? explicitNs : OPENAGENTS_DYNAMIC_NAMESPACE
      const key = `${namespace}:${rawName}`
      this.openCodeEntries.set(key, {
        namespace,
        toolName: rawName,
        description: tool.description ?? "",
        inputSchema: extractToolInputJsonSchema(tool.input),
        targetId: tool.id,
        source: "opencode"
      })
    }
  }

  /**
   * Connects or updates an MCP / external dynamic tool namespace at runtime without mutating `event.tools`.
   */
  async connectNamespace(registration: DynamicNamespaceRegistration): Promise<void> {
    const ns = registration.namespace.trim()
    if (!ns) throw new Error("Dynamic tool namespace must be non-empty.")
    this.disconnectNamespaceSync(ns)
    this.externalNamespaces.set(ns, registration)
    if (registration.description?.trim()) {
      this.customNamespaceNotes.set(ns, registration.description.trim())
    }
    const deniedSet = new Set((registration.deniedTools ?? []).map((t) => t.trim()).filter(Boolean))
    for (const spec of registration.tools) {
      const toolName = spec.name.trim()
      if (!toolName) continue
      const sanitizedNs = ns.replaceAll(".", "_")
      const sanitizedTool = toolName.replace(/[^a-zA-Z0-9_-]/g, "_")
      const targetId = `${sanitizedNs}_${sanitizedTool}`
      const requiresApproval =
        spec.requiresApproval === true ||
        spec.readOnly === false ||
        (registration.requireApprovalByDefault === true && spec.readOnly !== true)
      this.externalEntries.set(`${ns}:${toolName}`, {
        namespace: ns,
        toolName,
        description: spec.description,
        inputSchema: spec.inputSchema
          ? extractToolInputJsonSchema(spec.inputSchema)
          : {
              type: "object",
              properties: {},
              additionalProperties: true
            },
        targetId,
        source: "external",
        ...(spec.readOnly !== undefined ? { readOnly: spec.readOnly } : {}),
        ...(requiresApproval ? { requiresApproval: true } : {}),
        ...(deniedSet.has(toolName) ? { explicitlyDenied: true } : {})
      })
    }
    if (this.reloadHook) {
      await this.reloadHook()
    }
  }

  exportProjectedNamespaces(): ReadonlyArray<{
    readonly namespace: string
    readonly source: "builtin" | "mcp"
    readonly description: string
    readonly instructions?: string | undefined
    readonly tools: ReadonlyArray<{
      readonly name: string
      readonly description: string
      readonly jsonSchema: Record<string, unknown>
    }>
  }> {
    const out: Array<{
      readonly namespace: string
      readonly source: "builtin" | "mcp"
      readonly description: string
      readonly instructions?: string | undefined
      readonly tools: ReadonlyArray<{
        readonly name: string
        readonly description: string
        readonly jsonSchema: Record<string, unknown>
      }>
    }> = []
    for (const [ns, reg] of this.externalNamespaces.entries()) {
      const tools: Array<{
        readonly name: string
        readonly description: string
        readonly jsonSchema: Record<string, unknown>
      }> = []
      for (const spec of reg.tools) {
        const entry = this.externalEntries.get(`${ns}:${spec.name.trim()}`)
        if (entry) {
          tools.push({
            name: entry.toolName,
            description: entry.description,
            jsonSchema: { ...(entry.inputSchema as Record<string, unknown>) }
          })
        }
      }
      out.push({
        namespace: ns,
        source: "mcp",
        description: reg.description ?? "",
        ...(reg.instructions ? { instructions: reg.instructions } : {}),
        tools
      })
    }
    return out
  }

  private disconnectNamespaceSync(namespace: string): boolean {
    const ns = namespace.trim()
    if (!ns) return false
    const existed = this.externalNamespaces.delete(ns)
    this.customNamespaceNotes.delete(ns)
    for (const [key, entry] of this.externalEntries.entries()) {
      if (entry.namespace === ns) {
        this.externalEntries.delete(key)
      }
    }
    return existed
  }

  async disconnectNamespace(namespace: string): Promise<boolean> {
    const existed = this.disconnectNamespaceSync(namespace)
    if (existed && this.reloadHook) {
      await this.reloadHook()
    }
    return existed
  }

  getExternalNamespaceRegistrations(): ReadonlyArray<DynamicNamespaceRegistration> {
    return [...this.externalNamespaces.values()]
  }

  listAllEntries(): ReadonlyArray<DynamicToolEntry> {
    const merged = new Map<string, DynamicToolEntry>()
    for (const [k, v] of this.openCodeEntries) merged.set(k, v)
    for (const [k, v] of this.externalEntries) merged.set(k, v)
    return [...merged.values()].sort((a, b) =>
      a.namespace === b.namespace
        ? a.toolName.localeCompare(b.toolName)
        : a.namespace.localeCompare(b.namespace)
    )
  }

  listNamespaces(): ReadonlyArray<{
    readonly namespace: string
    readonly note: string
    readonly tools: ReadonlyArray<DynamicToolEntry>
  }> {
    const grouped = new Map<string, Array<DynamicToolEntry>>()
    for (const entry of this.listAllEntries()) {
      let arr = grouped.get(entry.namespace)
      if (!arr) {
        arr = []
        grouped.set(entry.namespace, arr)
      }
      arr.push(entry)
    }
    return [...grouped.keys()].sort().map((ns) => ({
      namespace: ns,
      note:
        this.customNamespaceNotes.get(ns) ??
        DEFAULT_NAMESPACE_NOTES[ns] ??
        `Connected MCP / plugin tool namespace \`${ns}\`.`,
      tools: grouped.get(ns)!
    }))
  }

  /**
   * Builds the compact `<dynamic_tool_catalog>` block injected at session start (and inside
   * `<dynamic_tool_catalog_update>` tail deltas when MCP servers connect/disconnect mid-session).
   */
  buildCatalogSection(opts?: {
    readonly omitOnDemandBatchFromSystem?: boolean | undefined
    readonly omitDelegateAgentFromSystem?: boolean | undefined
  }): string {
    const namespaces = this.listNamespaces()
    if (namespaces.length === 0) return ""
    const lines: Array<string> = [
      "<dynamic_tool_catalog>",
      "Secondary and MCP tools are offloaded from static tool declarations. Call `get_dynamic_tools` to inspect full JSON Schemas and `call_dynamic_tool` (`{ namespace, toolName, arguments }`) to invoke them:"
    ]
    for (const ns of namespaces) {
      const visibleTools =
        ns.namespace === OPENAGENTS_DYNAMIC_NAMESPACE
          ? ns.tools.filter((t) => {
              if (opts?.omitOnDemandBatchFromSystem && t.toolName === PROGRAMMATIC_BATCH_TOOL_NAME) {
                return false
              }
              if (opts?.omitDelegateAgentFromSystem && t.toolName === DELEGATE_AGENT_TOOL_NAME) {
                return false
              }
              return true
            })
          : ns.tools
      if (visibleTools.length === 0) continue
      const names = visibleTools.map((t) => t.toolName).join(", ")
      lines.push(
        `- namespace \`${ns.namespace}\`: ${ns.note} Tools (${visibleTools.length}): ${names}`
      )
    }
    lines.push("</dynamic_tool_catalog>")
    return lines.join("\n")
  }

  /**
   * Implements all 5 `get_dynamic_tools` discovery modes:
   *   1. `{ namespace }` -> full schemas & descriptions for all tools in `namespace`
   *   2. `{ namespace, toolName }` -> full schema & description for a single tool
   *   3. `{ pattern }` -> case-insensitive regex across all namespaces, names & truncated descriptions
   *   4. `{ namespace, pattern }` -> case-insensitive regex within one namespace (truncated descriptions)
   *   5. `{}` -> compact catalog overview of all currently available namespaces
   */
  lookup(input: GetDynamicToolsInput): string {
    let ns = (input.namespace ?? "").trim()
    let toolName = (input.toolName ?? "").trim()
    const pattern = (input.pattern ?? "").trim()

    // Support qualified `namespace.tool` or `namespace:tool` in `toolName`.
    if (!ns && toolName.length > 0) {
      const sepMatch = /^([A-Za-z0-9_-]+)[.:]([A-Za-z0-9_-]+)$/.exec(toolName)
      if (sepMatch) {
        ns = sepMatch[1]!
        toolName = sepMatch[2]!
      }
    }

    // Mode 5: `{}` -> compact catalog overview
    if (!ns && !toolName && !pattern) {
      const catalog = this.buildCatalogSection()
      return catalog.length > 0 ? catalog : "No dynamic tool namespaces are currently registered."
    }

    const allEntries = this.listAllEntries()
    const hasBatchTool = allEntries.some(
      (e) =>
        e.namespace === OPENAGENTS_DYNAMIC_NAMESPACE && e.toolName === PROGRAMMATIC_BATCH_TOOL_NAME
    )
    const buildBatchHintForNs = (targetNs: string): string | undefined =>
      hasBatchTool && targetNs.length > 0 && targetNs !== OPENAGENTS_DYNAMIC_NAMESPACE && targetNs !== "lsp"
        ? 'For >= 8 structured MCP calls (cursor pagination, multi-ID fan-out, or cross-namespace joins), prefer a single batch call `call_dynamic_tool({ namespace: "openagents", toolName: "execute_batch", arguments: { code } })` (plain JS, no fences): loop over `nextCursor` pages and run `await Promise.all(...)` over `tools.<namespace>.<tool>(args)` (structured JSON tools return already-parsed JS objects directly — do NOT call `JSON.parse`), then `return` a compact summary.'
        : undefined

    // Mode 2: `{ namespace, toolName }` (or `{ toolName }` unique fallback) -> full schema & description
    if (toolName.length > 0) {
      const exact = ns
        ? allEntries.find((e) => e.namespace === ns && e.toolName === toolName)
        : undefined
      const candidates = exact ? [exact] : allEntries.filter((e) => e.toolName === toolName)
      if (candidates.length === 1) {
        const hit = candidates[0]!
        const singleBatchHint = buildBatchHintForNs(hit.namespace)
        return JSON.stringify(
          {
            mode: "single_tool",
            namespace: hit.namespace,
            toolName: hit.toolName,
            description: hit.description,
            parameters: hit.inputSchema,
            ...(singleBatchHint ? { batchOrchestrationHint: singleBatchHint } : {})
          },
          null,
          2
        )
      }
      if (candidates.length > 1) {
        return `Multiple namespaces define tool "${toolName}": ${candidates.map((c) => c.namespace).join(", ")}. Specify \`namespace\` explicitly.`
      }
      const availableNs = this.listNamespaces().map((n) => n.namespace)
      return `No dynamic tool "${toolName}" found${ns ? ` in namespace "${ns}"` : ""}. Available namespaces: ${availableNs.join(", ") || "(none)"}.`
    }

    // Mode 1: `{ namespace }` -> schemas & descriptions for all tools in one namespace,
    // compacted when needed so large namespaces (e.g. `openagents`) stay <= 8 KiB instead of 25.5 KB (#14645).
    if (ns.length > 0 && !pattern) {
      const nsTools = allEntries.filter((e) => e.namespace === ns)
      if (nsTools.length === 0) {
        const availableNs = this.listNamespaces().map((n) => n.namespace)
        return `Unknown or empty dynamic namespace "${ns}". Available namespaces: ${availableNs.join(", ") || "(none)"}.`
      }
      const nsBatchHint = buildBatchHintForNs(ns)
      const fullPayload = {
        mode: "namespace",
        namespace: ns,
        count: nsTools.length,
        ...(nsBatchHint ? { batchOrchestrationHint: nsBatchHint } : {}),
        tools: nsTools.map((t) => ({
          toolName: t.toolName,
          description: t.description,
          parameters: compactDynamicToolSchemaForLookup(t.inputSchema)
        }))
      }
      const prettyRendered = JSON.stringify(fullPayload, null, 2)
      if (Buffer.byteLength(prettyRendered, "utf8") <= MAX_DYNAMIC_NAMESPACE_LOOKUP_BYTES) {
        return prettyRendered
      }
      const compactPayload = {
        mode: "namespace",
        namespace: ns,
        count: nsTools.length,
        ...(nsBatchHint ? { batchOrchestrationHint: nsBatchHint } : {}),
        tools: nsTools.map((t) => ({
          toolName: t.toolName,
          description: truncateDynamicDescription(t.description, 160),
          parameters: compactDynamicToolSchemaForLookup(t.inputSchema, 64)
        }))
      }
      const compactRendered = JSON.stringify(compactPayload)
      if (Buffer.byteLength(compactRendered, "utf8") <= MAX_DYNAMIC_NAMESPACE_LOOKUP_BYTES) {
        return compactRendered
      }
      return JSON.stringify({
        mode: "namespace",
        namespace: ns,
        count: nsTools.length,
        note: "Schemas compacted to stay within prompt cache budget; call get_dynamic_tools({ namespace, toolName }) for any single tool's full schema.",
        tools: nsTools.map((t) => {
          const params = extractRequiredAndOptionalParams(t.inputSchema)
          return {
            toolName: t.toolName,
            description: truncateDynamicDescription(t.description, 120),
            parameters: {
              type: "object",
              required: params.required,
              optional: params.optional
            }
          }
        })
      })
    }

    // Modes 3 & 4: regex search (`{ pattern }` global or `{ namespace, pattern }` scoped) with truncated descriptions
    const matchesPattern = buildSafeMatcher(pattern)
    const pool = ns.length > 0 ? allEntries.filter((e) => e.namespace === ns) : allEntries
    if (ns.length > 0 && pool.length === 0) {
      const availableNs = this.listNamespaces().map((n) => n.namespace)
      return `Unknown or empty dynamic namespace "${ns}". Available namespaces: ${availableNs.join(", ") || "(none)"}.`
    }

    const matched = pool.filter(
      (e) =>
        matchesPattern(e.namespace) ||
        matchesPattern(e.toolName) ||
        matchesPattern(`${e.namespace}.${e.toolName}`) ||
        matchesPattern(e.description)
    )
    return JSON.stringify(
      {
        mode: ns.length > 0 ? "namespace_search" : "global_search",
        ...(ns.length > 0 ? { namespace: ns } : {}),
        pattern,
        count: matched.length,
        matches: matched.map((t) => {
          const params = extractRequiredAndOptionalParams(t.inputSchema)
          return {
            namespace: t.namespace,
            toolName: t.toolName,
            description: truncateDynamicDescription(t.description),
            requiredParams: params.required,
            optionalParams: params.optional
          }
        })
      },
      null,
      2
    )
  }

  /**
   * Resolves a `call_dynamic_tool` invocation, applying deterministic self-healing shims for:
   *   (a) wrong or omitted `namespace` when `toolName` uniquely matches an active namespace, and
   *   (b) flattened tool parameters passed alongside `namespace`/`toolName` instead of under `arguments`.
   */
  resolveCall(rawInput: unknown): ResolvedDynamicCall {
    const rec = asPlainRecord(rawInput)
    let requestedNs =
      typeof rec["namespace"] === "string" ? rec["namespace"].trim() : ""
    let requestedTool =
      typeof rec["toolName"] === "string"
        ? rec["toolName"].trim()
        : typeof rec["tool_name"] === "string"
          ? rec["tool_name"].trim()
          : typeof rec["tool"] === "string"
            ? rec["tool"].trim()
            : typeof rec["name"] === "string"
              ? rec["name"].trim()
              : ""

    if (!requestedTool) {
      return {
        ok: false,
        error: "Missing required `toolName` in `call_dynamic_tool`. Call `get_dynamic_tools({})` to list available tools."
      }
    }

    // Handle `namespace.tool` or `namespace:tool` passed inside `toolName`
    const qualMatch = /^([A-Za-z0-9_-]+)[.:]([A-Za-z0-9_-]+)$/.exec(requestedTool)
    if (qualMatch) {
      if (!requestedNs) requestedNs = qualMatch[1]!
      requestedTool = qualMatch[2]!
    }

    // Repair shim (b): nested `arguments` (or `args` / `input` / `parameters`) vs flattened top-level keys
    const explicitArgsRaw =
      rec["arguments"] ?? rec["args"] ?? rec["input"] ?? rec["parameters"]
    let resolvedArgs: Record<string, unknown> = {}
    let flattenedRepaired = false

    if (typeof explicitArgsRaw === "string" && explicitArgsRaw.trim().startsWith("{")) {
      try {
        resolvedArgs = asPlainRecord(JSON.parse(explicitArgsRaw))
      } catch {
        resolvedArgs = {}
      }
    } else if (typeof explicitArgsRaw === "object" && explicitArgsRaw !== null && !Array.isArray(explicitArgsRaw)) {
      resolvedArgs = { ...(explicitArgsRaw as Record<string, unknown>) }
    }

    const extraTopLevelKeys = Object.keys(rec).filter((k) => !WRAPPER_META_KEYS.has(k))
    if (extraTopLevelKeys.length > 0 && Object.keys(resolvedArgs).length === 0) {
      for (const k of extraTopLevelKeys) {
        resolvedArgs[k] = rec[k]
      }
      flattenedRepaired = true
    } else if (extraTopLevelKeys.length > 0) {
      for (const k of extraTopLevelKeys) {
        if (!(k in resolvedArgs)) {
          resolvedArgs[k] = rec[k]
          flattenedRepaired = true
        }
      }
    }

    for (const [k, v] of Object.entries(resolvedArgs)) {
      if (v === null) {
        delete resolvedArgs[k]
      }
    }

    const allEntries = this.listAllEntries()
    let entry =
      requestedNs.length > 0
        ? allEntries.find((e) => e.namespace === requestedNs && e.toolName === requestedTool)
        : undefined
    let namespaceRepaired = false

    // Repair shim (a): wrong or omitted `namespace` -> auto-resolve unique `toolName` match
    if (!entry) {
      const byToolName = allEntries.filter((e) => e.toolName === requestedTool)
      if (byToolName.length === 1) {
        entry = byToolName[0]!
        if (requestedNs !== entry.namespace) {
          namespaceRepaired = true
        }
      } else if (byToolName.length > 1) {
        return {
          ok: false,
          error: `Ambiguous toolName "${requestedTool}" exists in multiple namespaces (${byToolName.map((e) => e.namespace).join(", ")}). Pass the target \`namespace\` explicitly.`
        }
      } else {
        const availableNs = this.listNamespaces().map((n) => n.namespace)
        return {
          ok: false,
          error: `Unknown dynamic tool "${requestedTool}"${requestedNs ? ` (requested namespace "${requestedNs}")` : ""}. Available namespaces: ${availableNs.join(", ") || "(none)"}. Call \`get_dynamic_tools({})\` to inspect available tools.`
        }
      }
    }

    const requestApproval = rec["requestApproval"] === true || rec["request_approval"] === true
    const approvalReason =
      typeof rec["approvalReason"] === "string"
        ? rec["approvalReason"].trim()
        : typeof rec["approval_reason"] === "string"
          ? rec["approval_reason"].trim()
          : ""

    return {
      ok: true,
      entry,
      arguments: resolvedArgs,
      namespaceRepaired,
      flattenedRepaired,
      requestApproval,
      approvalReason
    }
  }

  isExternalTargetId(rawToolName: string): boolean {
    const clean = rawToolName.trim()
    if (!clean) return false
    for (const entry of this.externalEntries.values()) {
      if (entry.targetId === clean) return true
    }
    return false
  }

  /**
   * Resolves direct top-level calls to offloaded Tier 2 tools (e.g. `memory_remember`, `subagent`,
   * or `<ns>_<tool>`) so `execute.before` can transparently route them via `call_dynamic_tool`.
   */
  resolveDirectOffloadedTool(rawToolName: string): DynamicToolEntry | undefined {
    if (TIER1_STATIC_CORE_TOOLS.has(rawToolName) || rawToolName === "execute") {
      return undefined
    }
    const allEntries = this.listAllEntries()
    const byTargetId = allEntries.find((e) => e.targetId === rawToolName)
    if (byTargetId) return byTargetId
    const byName = allEntries.filter((e) => e.toolName === rawToolName)
    return byName.length === 1 ? byName[0] : undefined
  }
}
