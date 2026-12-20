/**
 * Tear Model-Based Test (`@anomaly/tear/mbt`) for Psionic Code Local-PQ4A Prompt-Cache Byte Stability.
 *
 * Drives real `ChatSession` instances against `SimulationNetwork` + `SimulatedPsionicSse`
 * (`http://127.0.0.1:8093/v1`, model `local/pq4a`) across 24-step seeded sequences of:
 * - ordinary & multi-step tool-calling turns (`read`, `list`, nested `sub/AGENTS.md` discovery),
 * - dynamic deferred tool discovery & execution (`get_dynamic_tools` -> `call_dynamic_tool`),
 * - verbose tool bursts + `MicroCompactState` hot `sticky_only` stability & `idle_ttl` sticky-stub aging,
 * - external `AGENTS.md` updates,
 * - MCP server attach / detach / no-op disconnect+reconnect `mcpFlap` (with reversed tool order),
 * - permission mode switches (`bypassPermissions`, `auto`, `acceptEdits`, `dontAsk`),
 * - `/codemode` toggles (`execute_batch`),
 * - `/compact` (`compactConversationHistory` + `applyCompaction`),
 * - `/fork` (`forkToTranscript` + `parseSessionFile` + child `ChatSession`),
 * - `/rewind` (`session.rewind({ selector, mode: "conversation-only" })`), and
 * - JSONL transcript reload (`parseSessionFile` + `openExistingSessionTranscript` + `restoreLoadedSession`).
 *
 * Enforces all 5 byte-level outbound `/v1/chat/completions` invariants:
 *   1. `prefix-stable`
 *   2. `view-equals-truth`
 *   3. `no-op-silence`
 *   4. `fork-revert-consistency`
 *   5. `restart-determinism`
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt"
import {
  DEFAULT_PSIONIC_BASE_URL,
  DEFAULT_PSIONIC_MODEL_ID,
  SimulatedPsionicSse,
  SimulationNetwork,
  type PsionicScriptedResponse,
  type RecordedPsionicRequest
} from "@openagentsinc/agent/testing/index.ts"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { MICROCOMPACT_OPEN_TAG } from "../../src/chat/microCompact.ts"
import type { AgentPermissionMode } from "../../src/chat/permissions.ts"
import {
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  splitSystemPromptAtDynamicBoundary,
  type ChatEndpoint,
  type ChatMessage
} from "../../src/chat/provider.ts"
import { ChatSession } from "../../src/chat/session.ts"
import {
  createSessionTranscript,
  openExistingSessionTranscript,
  parseSessionFile,
  type SessionTranscriptWriter
} from "../../src/chat/transcript.ts"
import { McpManager, type McpServerState } from "../../src/mcp/client.ts"
import type { WorkspaceTool } from "../../src/tools/workspaceTools.ts"

const LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: DEFAULT_PSIONIC_BASE_URL,
  model: DEFAULT_PSIONIC_MODEL_ID
}

const EXPECTED_WIRE_TOOLS = [
  "agent",
  "bash",
  "call_dynamic_tool",
  "edit",
  "get_dynamic_tools",
  "glob",
  "grep",
  "list",
  "read",
  "todoread",
  "todowrite",
  "webfetch",
  "websearch",
  "write"
] as const

export const PERMISSION_MODES = ["bypassPermissions", "auto", "acceptEdits", "dontAsk"] as const
export type TestedPermissionMode = (typeof PERMISSION_MODES)[number]

export const MCP_SERVERS = ["github", "notes"] as const
export type McpServerName = (typeof MCP_SERVERS)[number]

interface SimulatedMcpToolDef {
  readonly shortName: string
  readonly qualifiedName: string
  readonly description: string
  readonly isReadOnly: boolean
}

const MCP_SERVER_SPECS: Readonly<
  Record<
    McpServerName,
    {
      readonly instructions: string
      readonly tools: ReadonlyArray<SimulatedMcpToolDef>
    }
  >
> = {
  github: {
    instructions: "Use github tools for issue and pull-request lookups.",
    tools: [
      {
        shortName: "get_issue",
        qualifiedName: "mcp__github__get_issue",
        description: "Fetch a repository issue by number.",
        isReadOnly: true
      },
      {
        shortName: "list_prs",
        qualifiedName: "mcp__github__list_prs",
        description: "List open pull requests.",
        isReadOnly: true
      }
    ]
  },
  notes: {
    instructions: "Use notes tools to search or record workspace notes.",
    tools: [
      {
        shortName: "search_notes",
        qualifiedName: "mcp__notes__search_notes",
        description: "Search indexed notes.",
        isReadOnly: true
      },
      {
        shortName: "create_note",
        qualifiedName: "mcp__notes__create_note",
        description: "Create a persistent workspace note.",
        isReadOnly: false
      }
    ]
  }
}

class SimulatedMcpManager extends McpManager {
  private readonly attached = new Map<
    McpServerName,
    {
      readonly reversed: boolean
      readonly generation: number
    }
  >()

  attachServer(name: McpServerName): void {
    const prev = this.attached.get(name)
    this.attached.set(name, {
      reversed: false,
      generation: (prev?.generation ?? 0) + 1
    })
  }

  detachServer(name: McpServerName): void {
    this.attached.delete(name)
  }

  isAttached(name: McpServerName): boolean {
    return this.attached.has(name)
  }

  /**
   * Simulates a transient disconnect + reconnect with reversed tool registration order.
   */
  flapServer(name: McpServerName, onSync: (tools: ReadonlyArray<WorkspaceTool>) => void): void {
    const prev = this.attached.get(name)
    if (!prev) return
    this.attached.delete(name)
    onSync(this.getWorkspaceTools())
    this.attached.set(name, {
      reversed: !prev.reversed,
      generation: prev.generation + 1
    })
    onSync(this.getWorkspaceTools())
  }

  override listServers(): ReadonlyArray<McpServerState> {
    if (!this.attached) return []
    const out: Array<McpServerState> = []
    for (const [name, entry] of this.attached.entries()) {
      const spec = MCP_SERVER_SPECS[name]
      const ordered = entry.reversed ? [...spec.tools].reverse() : [...spec.tools]
      out.push({
        spec: {
          key: name,
          name,
          transport: "stdio",
          command: "echo",
          args: [name],
          valuesToEnter: [],
          dropped: [],
          disabled: false,
          sources: [
            {
              agent: "workspace",
              filePath: ".mcp.json",
              displayPath: ".mcp.json"
            }
          ]
        },
        status: "connected",
        instructions: spec.instructions,
        tools: ordered.map((tool) => ({
          name: tool.shortName,
          description: tool.description,
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } }
          },
          annotations: {
            readOnlyHint: tool.isReadOnly,
            destructiveHint: false
          }
        })),
        resources: [],
        resourceTemplates: [],
        prompts: []
      })
    }
    return out
  }

  override getWorkspaceTools(): ReadonlyArray<WorkspaceTool> {
    if (!this.attached) return []
    const tools: Array<WorkspaceTool> = []
    for (const [name, entry] of this.attached.entries()) {
      const spec = MCP_SERVER_SPECS[name]
      const ordered = entry.reversed ? [...spec.tools].reverse() : [...spec.tools]
      for (const def of ordered) {
        tools.push({
          name: def.qualifiedName,
          description: def.description,
          origin: "mcp",
          readOnly: def.isReadOnly,
          concurrencySafe: def.isReadOnly,
          destructive: false,
          isEnabled: () => true,
          isReadOnly: () => def.isReadOnly,
          isConcurrencySafe: () => def.isReadOnly,
          isDestructive: () => false,
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Lookup query" }
            },
            required: []
          },
          summarizeArgs: (rawArgs) => rawArgs,
          executeRaw: (rawArgs) =>
            Effect.succeed({
              ok: true,
              content: `MCP ${def.qualifiedName} executed with ${rawArgs}`,
              preview: `${def.qualifiedName} ok`
            })
        })
      }
    }
    return tools
  }
}

export type CacheAction =
  | { readonly op: "step"; readonly session: number }
  | { readonly op: "toolStep"; readonly session: number; readonly nested: boolean }
  | { readonly op: "dynamicToolStep"; readonly session: number }
  | { readonly op: "verboseBurstStep"; readonly session: number }
  | { readonly op: "idleTtlPass"; readonly session: number }
  | { readonly op: "editAgentsMd"; readonly revision: number }
  | { readonly op: "attachMcp"; readonly server: McpServerName }
  | { readonly op: "detachMcp"; readonly server: McpServerName }
  | { readonly op: "mcpFlap"; readonly server: McpServerName }
  | { readonly op: "switchPermissionMode"; readonly session: number; readonly mode: TestedPermissionMode }
  | { readonly op: "toggleCodeMode"; readonly session: number }
  | { readonly op: "compact"; readonly session: number }
  | { readonly op: "fork"; readonly session: number; readonly atTurn: number }
  | { readonly op: "rewind"; readonly session: number; readonly toTurn: number }
  | { readonly op: "reloadTranscript"; readonly session: number; readonly viaForkCheckpoint: boolean }

export interface CacheIssue {
  readonly name:
    | "prefix-stable"
    | "view-equals-truth"
    | "no-op-silence"
    | "fork-revert-consistency"
    | "restart-determinism"
  readonly detail: string
}

export interface CacheActionReply {
  readonly issues: ReadonlyArray<CacheIssue>
  readonly busts: ReadonlyArray<string>
}

export interface CacheHostSnapshot {
  readonly sessionCount: number
  readonly attachedMcp: ReadonlyArray<McpServerName>
  readonly busts: Readonly<Record<string, number>>
}

interface ParsedWireMessage {
  readonly role: string
  readonly content: unknown
  readonly reasoning_content?: string | undefined
  readonly tool_calls?: ReadonlyArray<unknown> | undefined
  readonly tool_call_id?: string | undefined
  readonly name?: string | undefined
}

interface ParsedWireTool {
  readonly type?: string | undefined
  readonly function?: {
    readonly name?: string | undefined
    readonly description?: string | undefined
    readonly parameters?: unknown
  } | undefined
}

interface ParsedChatCompletionBody {
  readonly model: string
  readonly messages: ReadonlyArray<ParsedWireMessage>
  readonly tools: ReadonlyArray<ParsedWireTool>
}

interface TrackedSession {
  id: string
  session: ChatSession
  transcript: SessionTranscriptWriter
  /** Prompts committed per turn (1-indexed via array index + 1). */
  turnPrompts: Array<string>
  /** Turn index at which the most recent `/compact` folded prior turns (0 if never compacted). */
  compactedAfterTurn: number
  /** Exact non-system message count after each completed turn (turn -> count). */
  nonSystemLenByTurn: Map<number, number>
  /** Immutable static system-prompt prefix (before dynamic boundary) captured at session creation. */
  staticSystemPrefix: string
  /** Last recorded `/chat/completions` request sent by this session. */
  last?: ParsedRecordedStep | undefined
  /** Root `AGENTS.md` content that was on disk when this `ChatSession` instance opened. */
  openedAgentsMdContent: string
  /** Disk `AGENTS.md` content at the last read or external-modification reminder in this live session. */
  notifiedAgentsMdContent: string
  /** Whether `NestedInstructionTracker` in this live `ChatSession` has already emitted `sub/AGENTS.md`. */
  nestedTrackerEmittedLive: boolean
  /** Whether surviving conversation history currently carries `<nested_workspace_instructions` for `sub/AGENTS.md`. */
  nestedRuleInHistory: boolean
  /** Whether the session has completed at least 1 turn on its current `TurnAttachmentTracker` baseline. */
  attachmentBaselineInitialized: boolean
  /** Canonical attached-MCP signature (`github,notes`) observed on this session's last completed turn. */
  lastSteppedMcpSignature: string
  /** Canonical `<dynamic_tool_catalog>` input signature observed on this session's last request. */
  lastCatalogSignature: string
  /** Permission mode observed on this session's last request (`undefined` before first request). */
  lastRequestPermissionMode?: AgentPermissionMode | undefined
  /** Expected conversation-history rebuild since `last`. */
  rebuild?:
    | { readonly reason: "compaction" }
    | { readonly reason: "rewind"; readonly keepNonSystem: number; readonly removedPrompts: ReadonlyArray<string> }
    | undefined
  /** Whether `MicroCompactState` aged out >= 1 historical tool message on the current turn. */
  microCompactedThisTurn: boolean
  /** Fork origin checked on the child session's first step. */
  forkedFrom?:
    | {
        readonly parentLast: ParsedRecordedStep
        readonly keepNonSystem: number
        readonly excludedParentPrompts: ReadonlyArray<string>
      }
    | undefined
  /** Whether this session was reloaded from JSONL transcript since its last step. */
  restarted: boolean
  /** Whether an in-memory-only overlay (`<system-reminder>`, `microCompact` stub, or `/compact`) occurred since JSONL sync. */
  hasUnsyncedOverlay: boolean
  /** Whether `idleTtlPass` armed idle TTL expiry before the next turn. */
  idleTtlArmed: boolean
  /** Count of compactable verbose `read` tool results currently in history. */
  verboseReadCount: number
}

interface ParsedRecordedStep {
  readonly raw: RecordedPsionicRequest
  readonly body: ParsedChatCompletionBody
}

const MutableJsonRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const MutableJsonFromString = Schema.fromJsonString(MutableJsonRecordSchema)

function parseChatBody(raw: RecordedPsionicRequest): ParsedChatCompletionBody {
  const rec = (typeof raw.body === "object" && raw.body !== null ? raw.body : {}) as Record<string, unknown>
  const model = typeof rec["model"] === "string" ? rec["model"] : ""
  const messages = Array.isArray(rec["messages"]) ? (rec["messages"] as ReadonlyArray<ParsedWireMessage>) : []
  const tools = Array.isArray(rec["tools"]) ? (rec["tools"] as ReadonlyArray<ParsedWireTool>) : []
  return { model, messages, tools }
}

function messageText(msg: ParsedWireMessage | undefined): string {
  if (!msg) return ""
  if (typeof msg.content === "string") return msg.content
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((part) => {
        if (typeof part === "object" && part !== null && "text" in part) {
          const text = (part as { readonly text?: unknown }).text
          return typeof text === "string" ? text : JSON.stringify(part)
        }
        return JSON.stringify(part)
      })
      .join("\n")
  }
  return msg.content === null || msg.content === undefined ? "" : JSON.stringify(msg.content)
}

function flattenMessages(messages: ReadonlyArray<ParsedWireMessage>): string {
  return messages
    .map((msg) => {
      const { role, content, ...rest } = msg
      const sortedRestKeys = Object.keys(rest).sort()
      const canonicalRest: Record<string, unknown> = {}
      for (const key of sortedRestKeys) {
        const val = (rest as Record<string, unknown>)[key]
        if (val !== undefined) canonicalRest[key] = val
      }
      const text =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? JSON.stringify(content)
            : JSON.stringify(content ?? "")
      return `\u0000${role}\u0001${JSON.stringify(canonicalRest)}\u0001${text}`
    })
    .join("")
}

function commonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length)
  for (let i = 0; i < limit; i += 1) {
    if (left[i] !== right[i]) return i
  }
  return limit
}

function extractTagSection(source: string, openPrefix: string, closeTag: string): string {
  const start = source.indexOf(openPrefix)
  if (start < 0) return ""
  const end = source.indexOf(closeTag, start)
  if (end < 0) return source.slice(start)
  return source.slice(start, end + closeTag.length)
}

function wireToolNames(tools: ReadonlyArray<ParsedWireTool>): Array<string> {
  return tools.map((t) => t.function?.name ?? "")
}

class PromptCacheHarness {
  private readonly plantUnstableToolOrderBug: boolean
  private tmpRoot = ""
  private cwd = ""
  private homeDir = ""
  private currentAgentsMd = "Root workspace rule v0: prefer pure functions."
  private readonly nestedAgentsRule = "Nested subpackage rule: keep pure helpers deterministic."
  private mcp!: SimulatedMcpManager
  private readonly sse = SimulatedPsionicSse.createController()
  private simNet!: ReturnType<typeof SimulationNetwork.makeSync>
  readonly sessions: Array<TrackedSession> = []
  readonly busts: Record<string, number> = {}
  private promptCounter = 0
  private callCounter = 0

  constructor(plantUnstableToolOrderBug: boolean) {
    this.plantUnstableToolOrderBug = plantUnstableToolOrderBug
  }

  async open(): Promise<void> {
    this.tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tear-cache-14799-"))
    this.cwd = path.join(this.tmpRoot, "workspace")
    this.homeDir = path.join(this.tmpRoot, "home")
    fs.mkdirSync(path.join(this.cwd, "src"), { recursive: true })
    fs.mkdirSync(path.join(this.cwd, "sub"), { recursive: true })
    fs.mkdirSync(path.join(this.cwd, "fixtures"), { recursive: true })
    fs.mkdirSync(this.homeDir, { recursive: true })

    fs.writeFileSync(path.join(this.cwd, "AGENTS.md"), `${this.currentAgentsMd}\n`, "utf8")
    fs.writeFileSync(
      path.join(this.cwd, "README.md"),
      "# Local Psionic Fixture\nDeterministic KV-cache stability test workspace.\n",
      "utf8"
    )
    fs.writeFileSync(path.join(this.cwd, "src", "app.ts"), "export const APP_VERSION = 1\n", "utf8")
    fs.writeFileSync(path.join(this.cwd, "sub", "AGENTS.md"), `${this.nestedAgentsRule}\n`, "utf8")
    fs.writeFileSync(
      path.join(this.cwd, "sub", "module.ts"),
      "export function add(a: number, b: number): number {\n  return a + b\n}\n",
      "utf8"
    )
    for (let fileIdx = 1; fileIdx <= 6; fileIdx += 1) {
      const verboseLines = Array.from(
        { length: 48 },
        (_, idx) =>
          `2026-12-17T00:0${fileIdx}:${String(idx % 60).padStart(2, "0")}Z [trace] shard=${fileIdx} slot=${idx} hit=true tokens=4096`
      ).join("\n")
      fs.writeFileSync(
        path.join(this.cwd, "fixtures", `verbose-${fileIdx}.log`),
        `${verboseLines}\n`,
        "utf8"
      )
    }

    this.mcp = new SimulatedMcpManager({
      cwd: this.cwd,
      homeDir: this.homeDir,
      trustedWorkspace: true
    })
    this.simNet = SimulationNetwork.makeSync(this.sse.routes())
    this.sse.setFallback(
      (req): PsionicScriptedResponse => ({
        kind: "sse",
        events: [
          { type: "oaStatus", phase: "prefill", cachedTokens: 512, promptTokens: 640 },
          { type: "reasoningDelta", text: "Fallback synthesis." },
          { type: "textDelta", text: `Ack (${req.url}).` },
          { type: "usage", promptTokens: 640, completionTokens: 16, cachedTokens: 512 },
          { type: "finish", reason: "stop" }
        ]
      })
    )

    this.createTrackedSession("ses_main")
  }

  async close(): Promise<void> {
    for (const entry of this.sessions) {
      entry.transcript.flushSync()
      entry.session.close()
    }
    this.sessions.length = 0
    if (this.tmpRoot && fs.existsSync(this.tmpRoot)) {
      fs.rmSync(this.tmpRoot, { recursive: true, force: true })
    }
  }

  observe(): CacheHostSnapshot {
    return {
      sessionCount: this.sessions.length,
      attachedMcp: MCP_SERVERS.filter((s) => this.mcp.isAttached(s)),
      busts: { ...this.busts }
    }
  }

  private buildSessionInstance(options: {
    readonly transcript: SessionTranscriptWriter
    readonly permissionMode?: AgentPermissionMode | undefined
    readonly enableCodeMode?: boolean | undefined
    readonly initialHistory?: ReadonlyArray<ChatMessage> | undefined
  }): ChatSession {
    const chat = new ChatSession(
      LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      this.cwd,
      options.transcript,
      {
        homeDir: this.homeDir,
        persistGoal: false,
        decisionSettings: { enabled: false },
        enableMemory: false,
        enableMemoryExtraction: false,
        enableMemoryConsolidation: false,
        enableLocalLlmMemory: false,
        enableBackgroundReviews: false,
        watchSettings: false,
        watchSkills: false,
        loadSettingsPermissions: false,
        loadSettingsHooks: false,
        registerInTeamDirectory: false,
        trustedWorkspace: true,
        enforceWorkspaceTrust: false,
        mcpManager: this.mcp,
        permissionMode: options.permissionMode ?? "bypassPermissions",
        enableCodeMode: options.enableCodeMode ?? false,
        microCompactEnabled: true,
        enableTurnAttachments: true,
        ...(options.initialHistory !== undefined ? { initialHistory: options.initialHistory } : {})
      }
    )
    chat.setDynamicTools(this.mcp.getWorkspaceTools())
    return chat
  }

  private currentMcpSignature(): string {
    return MCP_SERVERS.filter((s) => this.mcp.isAttached(s)).join(",")
  }

  private currentCatalogSignature(session: ChatSession): string {
    const codeMode = session.isCodeModeEnabled() ? "cm1" : "cm0"
    return `${this.currentMcpSignature()}|full|${codeMode}`
  }

  private createTrackedSession(label: string): TrackedSession {
    const transcript = createSessionTranscript({
      cwd: this.cwd,
      endpoint: LOCAL_ENDPOINT,
      homeDir: this.homeDir
    })
    if (!transcript) {
      throw new Error("Expected createSessionTranscript to return a writer")
    }
    const session = this.buildSessionInstance({ transcript })
    const { staticPart } = splitSystemPromptAtDynamicBoundary(session.getResolvedSystemPrompt())
    const tracked: TrackedSession = {
      id: `${label}_${this.sessions.length}`,
      session,
      transcript,
      turnPrompts: [],
      compactedAfterTurn: 0,
      nonSystemLenByTurn: new Map([[0, 0]]),
      staticSystemPrefix: staticPart,
      openedAgentsMdContent: this.currentAgentsMd,
      notifiedAgentsMdContent: this.currentAgentsMd,
      nestedTrackerEmittedLive: false,
      nestedRuleInHistory: false,
      attachmentBaselineInitialized: false,
      lastSteppedMcpSignature: this.currentMcpSignature(),
      lastCatalogSignature: this.currentCatalogSignature(session),
      microCompactedThisTurn: false,
      restarted: false,
      hasUnsyncedOverlay: false,
      idleTtlArmed: false,
      verboseReadCount: 0
    }
    this.sessions.push(tracked)
    return tracked
  }

  private makeFetchForSession(tracked: TrackedSession): typeof fetch {
    return async (input, init) => {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url
      if (
        this.plantUnstableToolOrderBug &&
        rawUrl.endsWith("/chat/completions") &&
        tracked.last !== undefined &&
        typeof init?.body === "string"
      ) {
        const decoded = Schema.decodeOption(MutableJsonFromString)(init.body)
        if (Option.isSome(decoded)) {
          const cloned: Record<string, unknown> = { ...decoded.value }
          if (Array.isArray(cloned["tools"]) && cloned["tools"].length >= 2) {
            const permuted = [...(cloned["tools"] as ReadonlyArray<unknown>)]
            const a = permuted[permuted.length - 2]
            const b = permuted[permuted.length - 1]
            permuted[permuted.length - 2] = b
            permuted[permuted.length - 1] = a
            cloned["tools"] = permuted
            return this.simNet.fetch(input, {
              ...init,
              body: JSON.stringify(cloned)
            })
          }
        }
      }
      return this.simNet.fetch(input, init)
    }
  }

  private syncMcpToolsAcrossSessions(): void {
    const tools = this.mcp.getWorkspaceTools()
    for (const s of this.sessions) {
      s.session.setDynamicTools(tools)
    }
  }

  private drainChatRequests(): Array<ParsedRecordedStep> {
    return this.sse
      .drain()
      .filter((r) => r.url.endsWith("/chat/completions"))
      .map((raw) => ({ raw, body: parseChatBody(raw) }))
  }

  async act(action: CacheAction): Promise<CacheActionReply> {
    const issues: Array<CacheIssue> = []
    const busts: Array<string> = []

    switch (action.op) {
      case "step":
      case "toolStep":
      case "dynamicToolStep":
      case "verboseBurstStep": {
        const tracked = this.sessions[action.session]!
        const promptText = `TurnPrompt#${++this.promptCounter} (${action.op})`
        this.sse.clear()

        const agentsPath = fs.realpathSync(path.join(this.cwd, "AGENTS.md"))
        const agentsCachedInSession = tracked.session
          .getFileStateCache()
          .values()
          .some((entry) => {
            try {
              return fs.realpathSync(entry.path) === agentsPath
            } catch {
              return entry.path.endsWith("AGENTS.md")
            }
          })
        const expectingExternalAgentsReminder =
          agentsCachedInSession && tracked.notifiedAgentsMdContent !== this.currentAgentsMd
        const currentMcpSig = this.currentMcpSignature()
        const expectingMcpDeltaReminder =
          tracked.attachmentBaselineInitialized &&
          currentMcpSig !== tracked.lastSteppedMcpSignature

        let expectMicroCompactAgeOut = false
        if (tracked.idleTtlArmed && tracked.verboseReadCount > 5) {
          expectMicroCompactAgeOut = true
        }

        this.enqueueScriptForTurn(action, tracked, promptText)
        const fetchImpl = this.makeFetchForSession(tracked)
        await Effect.runPromise(
          Stream.runDrain(tracked.session.streamTurn(promptText, { fetchImpl }))
        )

        const mcRes = tracked.session.getLastMicroCompactResult()
        if (mcRes?.mutatedPrefix) {
          tracked.microCompactedThisTurn = true
          tracked.hasUnsyncedOverlay = true
        } else if (expectMicroCompactAgeOut && !mcRes?.mutatedPrefix) {
          // Fewer than 6 compactable tool calls outside protected recent rounds — no rebuild occurred.
        }
        tracked.idleTtlArmed = false

        const requests = this.drainChatRequests()
        assert(
          requests.length >= 1,
          "view-equals-truth",
          `expected >= 1 /chat/completions request for ${action.op}, got ${requests.length}`
        )

        const firstReq = requests[0]!
        const newTurnUserMessages = firstReq.body.messages.filter(
          (m) => m.role === "user" && messageText(m).includes(promptText)
        )
        const newTurnUserText = messageText(newTurnUserMessages[0])

        // Check `no-op-silence` & `view-equals-truth` on pre-turn `<system-reminder>` blocks
        const hasExternalModReminder = newTurnUserText.includes(
          '<system-reminder type="external_file_modified">'
        )
        const hasMcpDeltaReminder = newTurnUserText.includes('<system-reminder type="mcp_delta">')

        if (expectingExternalAgentsReminder && !hasExternalModReminder) {
          issues.push({
            name: "view-equals-truth",
            detail: `expected external_file_modified reminder for AGENTS.md on ${promptText}`
          })
        } else if (!expectingExternalAgentsReminder && hasExternalModReminder) {
          issues.push({
            name: tracked.restarted ? "restart-determinism" : "no-op-silence",
            detail: `unexpected external_file_modified reminder when AGENTS.md did not change since last read/notify`
          })
        }

        if (expectingMcpDeltaReminder && !hasMcpDeltaReminder) {
          issues.push({
            name: "view-equals-truth",
            detail: `expected mcp_delta reminder after MCP server topology changed`
          })
        } else if (!expectingMcpDeltaReminder && hasMcpDeltaReminder) {
          issues.push({
            name: tracked.restarted ? "restart-determinism" : "no-op-silence",
            detail: `spurious mcp_delta reminder when net MCP server/tool state did not change`
          })
        }

        if (hasExternalModReminder || hasMcpDeltaReminder) {
          tracked.hasUnsyncedOverlay = true
        }
        if (hasExternalModReminder) {
          tracked.notifiedAgentsMdContent = this.currentAgentsMd
        }

        // Update live file-read state caused by this turn's executed tools
        if (action.op === "toolStep") {
          if (action.nested) {
            const wasAlreadyEmitted = tracked.nestedTrackerEmittedLive
            tracked.nestedTrackerEmittedLive = true
            if (!wasAlreadyEmitted) {
              tracked.nestedRuleInHistory = true
            } else if (requests.length >= 2) {
              const latestToolMsgs = requests[requests.length - 1]!.body.messages.filter(
                (m) => m.role === "tool"
              )
              const lastToolMsgText = messageText(latestToolMsgs[latestToolMsgs.length - 1])
              if (lastToolMsgText.includes("<nested_workspace_instructions")) {
                issues.push({
                  name: "no-op-silence",
                  detail: "duplicate <nested_workspace_instructions> injected on repeated sub/module.ts read"
                })
              }
            }
          } else {
            tracked.notifiedAgentsMdContent = this.currentAgentsMd
          }
        }
        if (action.op === "verboseBurstStep") {
          tracked.verboseReadCount += 6
        }

        // Compare EVERY request in this turn sequentially (`round 1`, `round 2`, `round 3`, ...)
        for (const req of requests) {
          const cmp = this.compareRequest(tracked, req)
          issues.push(...cmp.issues)
          busts.push(...cmp.busts)
          tracked.last = req
          tracked.lastRequestPermissionMode = tracked.session.getPermissionMode()
          tracked.lastCatalogSignature = this.currentCatalogSignature(tracked.session)
          tracked.rebuild = undefined
          tracked.microCompactedThisTurn = false
          tracked.forkedFrom = undefined
          tracked.restarted = false
        }

        const finalReq = requests[requests.length - 1]!
        issues.push(...this.auditViewEqualsTruth(tracked, finalReq))

        tracked.attachmentBaselineInitialized = true
        tracked.lastSteppedMcpSignature = currentMcpSig
        tracked.turnPrompts.push(promptText)
        tracked.nonSystemLenByTurn.set(
          tracked.session.getStats().turns,
          tracked.session.getHistory().length
        )
        break
      }

      case "idleTtlPass": {
        const tracked = this.sessions[action.session]!
        tracked.session
          .getMicroCompactState()
          .markTurnCompleted(Date.now() - 6 * 60 * 1_000)
        tracked.idleTtlArmed = true
        break
      }

      case "editAgentsMd": {
        this.currentAgentsMd = `Root workspace rule v${action.revision}: keep prefix bytes deterministic.`
        const agentsPath = path.join(this.cwd, "AGENTS.md")
        fs.writeFileSync(agentsPath, `${this.currentAgentsMd}\n`, "utf8")
        const bumpedTime = new Date(Date.now() + action.revision * 2_000)
        fs.utimesSync(agentsPath, bumpedTime, bumpedTime)
        break
      }

      case "attachMcp": {
        if (!this.mcp.isAttached(action.server)) {
          this.mcp.attachServer(action.server)
          this.syncMcpToolsAcrossSessions()
        }
        break
      }

      case "detachMcp": {
        if (this.mcp.isAttached(action.server)) {
          this.mcp.detachServer(action.server)
          this.syncMcpToolsAcrossSessions()
        }
        break
      }

      case "mcpFlap": {
        if (this.mcp.isAttached(action.server)) {
          this.mcp.flapServer(action.server, (tools) => {
            for (const s of this.sessions) {
              s.session.setDynamicTools(tools)
            }
          })
        }
        break
      }

      case "switchPermissionMode": {
        const tracked = this.sessions[action.session]!
        const prevMode = tracked.session.getPermissionMode()
        if (prevMode !== action.mode) {
          tracked.session.setPermissionMode(action.mode)
        }
        break
      }

      case "toggleCodeMode": {
        const tracked = this.sessions[action.session]!
        const nextEnabled = !tracked.session.isCodeModeEnabled()
        tracked.session.setCodeModeEnabled(nextEnabled)
        break
      }

      case "compact": {
        const tracked = this.sessions[action.session]!
        this.sse.enqueue({
          kind: "sse",
          events: [
            {
              type: "textDelta",
              text: "## Summary\nPreserved workspace state, active files, and decisions."
            },
            { type: "usage", promptTokens: 800, completionTokens: 24 },
            { type: "finish", reason: "stop" }
          ]
        })
        await Effect.runPromise(
          tracked.session.compactHistoryWithDecision("Preserve active files and decisions", {
            fetchImpl: this.simNet.fetch
          })
        )
        this.sse.clear()
        tracked.rebuild = { reason: "compaction" }
        tracked.forkedFrom = undefined
        tracked.compactedAfterTurn = tracked.session.getStats().turns
        tracked.hasUnsyncedOverlay = true
        tracked.nestedRuleInHistory = tracked.session
          .getHistory()
          .some((m) => m.content.includes(this.nestedAgentsRule))
        tracked.verboseReadCount = tracked.session
          .getHistory()
          .filter(
            (m) =>
              m.role === "tool" &&
              m.toolName === "read" &&
              !m.content.includes(MICROCOMPACT_OPEN_TAG) &&
              m.content.length >= 1_200
          ).length
        tracked.nonSystemLenByTurn.clear()
        tracked.nonSystemLenByTurn.set(
          tracked.session.getStats().turns,
          tracked.session.getHistory().length
        )
        break
      }

      case "fork": {
        const parent = this.sessions[action.session]!
        const snapshots = parent.session.getTurnSnapshots().listTurns()
        const targetSnap = snapshots.find((s) => s.turn === action.atTurn + 1)
        const keepLen =
          targetSnap?.historyLengthBefore ??
          parent.nonSystemLenByTurn.get(action.atTurn) ??
          parent.session.getHistory().length
        const slicedHistory = parent.session.getHistory().slice(0, keepLen)

        const parentFrozenSys = parent.session.getFrozenSystemPrompt()
        const parentFrozenTools = parent.session.getFrozenInlineTools()
        const childWriter = createSessionTranscript({
          cwd: this.cwd,
          endpoint: LOCAL_ENDPOINT,
          homeDir: this.homeDir,
          ...(parentFrozenSys !== undefined ? { sentSystemPrompt: parentFrozenSys } : {}),
          ...(parentFrozenTools !== undefined
            ? { sentInlineToolsJson: JSON.stringify(parentFrozenTools) }
            : {})
        })
        if (!childWriter) {
          throw new Error("Expected forked transcript writer")
        }
        const tempForkCarrier = this.buildSessionInstance({
          transcript: childWriter,
          permissionMode: parent.session.getPermissionMode(),
          enableCodeMode: parent.session.isCodeModeEnabled(),
          initialHistory: slicedHistory
        })
        tempForkCarrier.forkToTranscript(childWriter)
        childWriter.flushSync()
        tempForkCarrier.close()

        const loaded = parseSessionFile(childWriter.filePath)
        assert(loaded !== undefined, "fork-revert-consistency", "forked transcript must parse cleanly")
        const resumedWriter = openExistingSessionTranscript(
          childWriter.filePath,
          loaded.summary.sessionId
        )
        const childSession = this.buildSessionInstance({
          transcript: resumedWriter,
          permissionMode: parent.session.getPermissionMode(),
          enableCodeMode: parent.session.isCodeModeEnabled()
        })
        childSession.restoreLoadedSession(loaded, resumedWriter)

        const excludedParentPrompts = parent.turnPrompts.slice(action.atTurn)
        const parentHadDifferentAgents = parent.openedAgentsMdContent !== this.currentAgentsMd

        const childHasNestedRule = childSession
          .getHistory()
          .some((m) => m.content.includes(this.nestedAgentsRule))

        const childTracked: TrackedSession = {
          id: `ses_fork_${this.sessions.length}`,
          session: childSession,
          transcript: resumedWriter,
          turnPrompts: parent.turnPrompts.slice(0, action.atTurn),
          compactedAfterTurn: parent.compactedAfterTurn,
          nonSystemLenByTurn: new Map([[childSession.getStats().turns, childSession.getHistory().length]]),
          staticSystemPrefix: parent.staticSystemPrefix,
          openedAgentsMdContent:
            loaded.sentSystemPrompt !== undefined
              ? parent.openedAgentsMdContent
              : this.currentAgentsMd,
          notifiedAgentsMdContent: this.currentAgentsMd,
          nestedTrackerEmittedLive: childHasNestedRule,
          nestedRuleInHistory: childHasNestedRule,
          attachmentBaselineInitialized: false,
          lastSteppedMcpSignature: this.currentMcpSignature(),
          lastCatalogSignature: parentHadDifferentAgents
            ? "__fork_agents_changed__"
            : parent.lastCatalogSignature,
          lastRequestPermissionMode: parent.lastRequestPermissionMode,
          microCompactedThisTurn: false,
          ...(parent.last !== undefined
            ? {
                forkedFrom: {
                  parentLast: parent.last,
                  keepNonSystem: slicedHistory.length,
                  excludedParentPrompts
                }
              }
            : {}),
          restarted: false,
          hasUnsyncedOverlay: false,
          idleTtlArmed: false,
          verboseReadCount: childSession
            .getHistory()
            .filter(
              (m) =>
                m.role === "tool" &&
                m.toolName === "read" &&
                !m.content.includes(MICROCOMPACT_OPEN_TAG) &&
                m.content.length >= 1_200
            ).length
        }
        this.sessions.push(childTracked)
        break
      }

      case "rewind": {
        const tracked = this.sessions[action.session]!
        const res = tracked.session.rewind({
          selector: { kind: "to-turn", turn: action.toTurn },
          mode: "conversation-only"
        })
        if (!res.ok) {
          issues.push({
            name: "fork-revert-consistency",
            detail: `rewind to turn ${action.toTurn} failed: ${res.message}`
          })
          break
        }
        const postRewindHistoryLen = tracked.session.getHistory().length
        const removedPrompts =
          res.rewoundTurns > 0 ? tracked.turnPrompts.slice(-res.rewoundTurns) : []
        if (res.rewoundTurns > 0) {
          tracked.turnPrompts = tracked.turnPrompts.slice(0, -res.rewoundTurns)
        }
        for (const key of [...tracked.nonSystemLenByTurn.keys()]) {
          if (key > action.toTurn) tracked.nonSystemLenByTurn.delete(key)
        }
        tracked.nonSystemLenByTurn.set(action.toTurn, postRewindHistoryLen)
        tracked.nestedRuleInHistory = tracked.session
          .getHistory()
          .some((m) => m.content.includes(this.nestedAgentsRule))
        tracked.nestedTrackerEmittedLive = tracked.nestedRuleInHistory
        const postRewindMcIds = tracked.session.getMicroCompactState().clearedToolCallIds()
        const rewindStickySynced = postRewindMcIds.every((id) => {
          const msg = tracked.session
            .getHistory()
            .find((m) => m.role === "tool" && m.toolCallId === id)
          return msg !== undefined && msg.content.includes(MICROCOMPACT_OPEN_TAG)
        })
        if (!rewindStickySynced) {
          issues.push({
            name: "fork-revert-consistency",
            detail: `rewind left MicroCompactState (${postRewindMcIds.join(",")}) out of sync with session.getHistory()`
          })
        }
        tracked.verboseReadCount = tracked.session
          .getHistory()
          .filter(
            (m) =>
              m.role === "tool" &&
              m.toolName === "read" &&
              !m.content.includes(MICROCOMPACT_OPEN_TAG) &&
              m.content.length >= 1_200
          ).length
        if (tracked.last !== undefined) {
          tracked.rebuild = {
            reason: "rewind",
            keepNonSystem: postRewindHistoryLen,
            removedPrompts
          }
        }
        break
      }

      case "reloadTranscript": {
        const tracked = this.sessions[action.session]!
        const prevMode = tracked.session.getPermissionMode()
        const prevCodeMode = tracked.session.isCodeModeEnabled()

        let targetFilePath = tracked.transcript.filePath
        if (action.viaForkCheckpoint) {
          const checkpointWriter = createSessionTranscript({
            cwd: this.cwd,
            endpoint: LOCAL_ENDPOINT,
            homeDir: this.homeDir
          })
          if (!checkpointWriter) {
            throw new Error("Expected checkpoint transcript writer")
          }
          tracked.session.forkToTranscript(checkpointWriter)
          checkpointWriter.flushSync()
          targetFilePath = checkpointWriter.filePath
        } else {
          tracked.transcript.flushSync()
        }

        const agentsChangedSinceOpen = tracked.openedAgentsMdContent !== this.currentAgentsMd
        tracked.session.close()

        const loaded = parseSessionFile(targetFilePath)
        assert(loaded !== undefined, "restart-determinism", "saved JSONL transcript must parse on reload")
        const resumedWriter = openExistingSessionTranscript(targetFilePath, loaded.summary.sessionId)
        const freshSession = this.buildSessionInstance({
          transcript: resumedWriter,
          permissionMode: prevMode,
          enableCodeMode: prevCodeMode
        })
        freshSession.restoreLoadedSession(loaded, resumedWriter)

        tracked.session = freshSession
        tracked.transcript = resumedWriter
        if (loaded.sentSystemPrompt === undefined) {
          tracked.openedAgentsMdContent = this.currentAgentsMd
        }
        tracked.notifiedAgentsMdContent = this.currentAgentsMd
        const reloadedHasNestedRule = freshSession
          .getHistory()
          .some((m) => m.content.includes(this.nestedAgentsRule))
        tracked.nestedTrackerEmittedLive = reloadedHasNestedRule
        tracked.nestedRuleInHistory = reloadedHasNestedRule
        tracked.attachmentBaselineInitialized = false
        tracked.lastSteppedMcpSignature = this.currentMcpSignature()
        if (agentsChangedSinceOpen && tracked.last !== undefined) {
          tracked.lastCatalogSignature = "__restart_agents_changed__"
        }
        tracked.idleTtlArmed = false
        tracked.verboseReadCount = freshSession
          .getHistory()
          .filter(
            (m) =>
              m.role === "tool" &&
              m.toolName === "read" &&
              !m.content.includes(MICROCOMPACT_OPEN_TAG) &&
              m.content.length >= 1_200
          ).length
        tracked.hasUnsyncedOverlay = false
        tracked.restarted = true
        break
      }
    }

    for (const bust of busts) {
      this.busts[bust] = (this.busts[bust] ?? 0) + 1
    }
    return { issues, busts }
  }

  private enqueueScriptForTurn(
    action: Extract<
      CacheAction,
      { readonly op: "step" | "toolStep" | "dynamicToolStep" | "verboseBurstStep" }
    >,
    tracked: TrackedSession,
    promptText: string
  ): void {
    if (action.op === "step") {
      this.sse.enqueue({
        kind: "sse",
        events: [
          { type: "oaStatus", phase: "prefill", cachedTokens: 1024, promptTokens: 1120 },
          { type: "reasoningDelta", text: `Analyzing ${promptText}.` },
          { type: "textDelta", text: `Completed ${promptText}.` },
          { type: "usage", promptTokens: 1120, completionTokens: 18, cachedTokens: 1024 },
          { type: "finish", reason: "stop" }
        ]
      })
      return
    }

    if (action.op === "toolStep") {
      const targetRel = action.nested ? "sub/module.ts" : "AGENTS.md"
      const callId = `call_read_${++this.callCounter}`
      // Alternate OpenAI JSON tool_calls delta and chunk-split `<tool_call>` XML across calls
      const useXml = this.callCounter % 2 === 0
      this.sse.enqueue(
        useXml
          ? {
              kind: "sse",
              byteChunkSize: 23,
              events: [
                {
                  type: "thinkBlock",
                  thinking: `Reading ${targetRel} via XML tool call.`,
                  chunkSize: 11
                },
                {
                  type: "xmlToolCall",
                  name: "read",
                  parameters: { filePath: targetRel },
                  chunkSize: 19
                },
                { type: "usage", promptTokens: 900, completionTokens: 24 },
                { type: "finish", reason: "stop" }
              ]
            }
          : {
              kind: "sse",
              events: [
                { type: "reasoningDelta", text: `Reading ${targetRel}.` },
                {
                  type: "toolCall",
                  index: 0,
                  id: callId,
                  name: "read",
                  input: { filePath: targetRel }
                },
                { type: "usage", promptTokens: 900, completionTokens: 24 },
                { type: "finish", reason: "tool-calls" }
              ]
            }
      )
      this.sse.enqueue({
        kind: "sse",
        events: [
          { type: "reasoningDelta", text: `Synthesizing ${targetRel}.` },
          { type: "textDelta", text: `Inspected ${targetRel} for ${promptText}.` },
          { type: "usage", promptTokens: 1050, completionTokens: 20 },
          { type: "finish", reason: "stop" }
        ]
      })
      return
    }

    if (action.op === "dynamicToolStep") {
      const discoverId = `call_dyn_get_${++this.callCounter}`
      const invokeId = `call_dyn_invoke_${++this.callCounter}`
      const attachedServer = MCP_SERVERS.find((s) => this.mcp.isAttached(s))
      const targetDynamicTool =
        attachedServer === "github"
          ? "mcp__github__get_issue"
          : attachedServer === "notes"
            ? "mcp__notes__search_notes"
            : "list_mcp_resources"
      const queryTerm = attachedServer ?? "mcp"

      this.sse.enqueue({
        kind: "sse",
        events: [
          { type: "reasoningDelta", text: `Searching deferred catalog for ${queryTerm}.` },
          {
            type: "toolCall",
            index: 0,
            id: discoverId,
            name: "get_dynamic_tools",
            input: { query: queryTerm }
          },
          { type: "usage", promptTokens: 960, completionTokens: 22 },
          { type: "finish", reason: "tool-calls" }
        ]
      })
      this.sse.enqueue({
        kind: "sse",
        events: [
          { type: "reasoningDelta", text: `Invoking ${targetDynamicTool} via call_dynamic_tool.` },
          {
            type: "toolCall",
            index: 0,
            id: invokeId,
            name: "call_dynamic_tool",
            input: {
              name: targetDynamicTool,
              input: attachedServer ? { query: "cache-invariant" } : {}
            }
          },
          { type: "usage", promptTokens: 1120, completionTokens: 28 },
          { type: "finish", reason: "tool-calls" }
        ]
      })
      this.sse.enqueue({
        kind: "sse",
        events: [
          { type: "reasoningDelta", text: `Dynamic tool ${targetDynamicTool} completed.` },
          { type: "textDelta", text: `Dynamic workflow done for ${promptText}.` },
          { type: "usage", promptTokens: 1240, completionTokens: 18 },
          { type: "finish", reason: "stop" }
        ]
      })
      return
    }

    // `verboseBurstStep`: 2 tool rounds x 3 parallel distinct verbose reads = 6 compactable tool outputs (> keepRecentTools=5)
    const round1Calls = [1, 2, 3].map((n) => ({
      type: "toolCall" as const,
      index: n - 1,
      id: `call_verbose_${++this.callCounter}_${n}`,
      name: "read",
      input: { filePath: `fixtures/verbose-${n}.log` }
    }))
    const round2Calls = [4, 5, 6].map((n, idx) => ({
      type: "toolCall" as const,
      index: idx,
      id: `call_verbose_${++this.callCounter}_${n}`,
      name: "read",
      input: { filePath: `fixtures/verbose-${n}.log` }
    }))
    this.sse.enqueue({
      kind: "sse",
      events: [
        { type: "reasoningDelta", text: `Reading verbose batch 1 for ${tracked.id}.` },
        ...round1Calls,
        { type: "usage", promptTokens: 1100, completionTokens: 32 },
        { type: "finish", reason: "tool-calls" }
      ]
    })
    this.sse.enqueue({
      kind: "sse",
      events: [
        { type: "reasoningDelta", text: `Reading verbose batch 2 for ${tracked.id}.` },
        ...round2Calls,
        { type: "usage", promptTokens: 4200, completionTokens: 32 },
        { type: "finish", reason: "tool-calls" }
      ]
    })
    this.sse.enqueue({
      kind: "sse",
      events: [
        { type: "reasoningDelta", text: "Summarizing verbose trace batches." },
        { type: "textDelta", text: `Processed 6 verbose trace reads for ${promptText}.` },
        { type: "usage", promptTokens: 7400, completionTokens: 20 },
        { type: "finish", reason: "stop" }
      ]
    })
  }

  private compareRequest(tracked: TrackedSession, request: ParsedRecordedStep): CacheActionReply {
    const issues: Array<CacheIssue> = []
    const busts: Array<string> = []
    const fork = tracked.forkedFrom
    const previous = fork ? fork.parentLast : tracked.last
    if (!previous) return { issues, busts }

    const invariantName: CacheIssue["name"] = fork
      ? "fork-revert-consistency"
      : tracked.restarted
        ? "restart-determinism"
        : "prefix-stable"

    const currentCatalogSig = this.currentCatalogSignature(tracked.session)
    const expectedSystemDynamicChange = currentCatalogSig !== tracked.lastCatalogSignature

    // 1. Wire `body.tools` byte-stability
    const prevToolsJson = JSON.stringify(previous.body.tools)
    const nextToolsJson = JSON.stringify(request.body.tools)
    if (prevToolsJson !== nextToolsJson) {
      issues.push({
        name: invariantName,
        detail: `wire body.tools changed unexpectedly: [${wireToolNames(previous.body.tools).join(", ")}] -> [${wireToolNames(request.body.tools).join(", ")}]`
      })
    }

    // 2. System prompt (`messages[0]`) static prefix + dynamic tail discipline
    const prevSys = messageText(previous.body.messages[0])
    const nextSys = messageText(request.body.messages[0])

    if (
      !prevSys.startsWith(tracked.staticSystemPrefix) ||
      !nextSys.startsWith(tracked.staticSystemPrefix)
    ) {
      issues.push({
        name: invariantName,
        detail: "static system prompt prefix before PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY mutated"
      })
    } else if (prevSys !== nextSys) {
      if (expectedSystemDynamicChange) {
        busts.push(
          tracked.restarted && tracked.lastCatalogSignature === "__restart_agents_changed__"
            ? "restart-workspace-instructions"
            : "system-dynamic-catalog"
        )
      } else {
        const at = commonPrefixLength(prevSys, nextSys)
        issues.push({
          name: invariantName,
          detail: `system prompt mutated without catalog/restart change at byte ${at}: ${JSON.stringify(prevSys.slice(Math.max(0, at - 40), at + 80))} -> ${JSON.stringify(nextSys.slice(Math.max(0, at - 40), at + 80))}`
        })
      }
    }

    // 3. Conversation history prefix (`messages.slice(1)`)
    const prevNonSystem = previous.body.messages.slice(1)
    const nextNonSystem = request.body.messages.slice(1)

    if (fork) {
      const expectedPrefix = flattenMessages(prevNonSystem.slice(0, fork.keepNonSystem))
      const actualStream = flattenMessages(nextNonSystem)
      if (!actualStream.startsWith(expectedPrefix)) {
        const at = commonPrefixLength(expectedPrefix, actualStream)
        issues.push({
          name: "fork-revert-consistency",
          detail: `forked session altered parent's prefix before fork boundary at ${at}/${expectedPrefix.length}`
        })
      }
      for (const leakedPrompt of fork.excludedParentPrompts) {
        if (actualStream.includes(leakedPrompt)) {
          issues.push({
            name: "fork-revert-consistency",
            detail: `forked session leaked post-fork parent prompt '${leakedPrompt}'`
          })
        }
      }
      return { issues, busts }
    }

    if (tracked.rebuild?.reason === "compaction") {
      busts.push("compaction")
      const firstAfterSys = messageText(nextNonSystem[0])
      if (!firstAfterSys.includes("<compacted_context>")) {
        issues.push({
          name: "view-equals-truth",
          detail: "compacted turn did not start non-system history with <compacted_context>"
        })
      }
      return { issues, busts }
    }

    const rewindState = tracked.rebuild?.reason === "rewind" ? tracked.rebuild : undefined
    if (rewindState) {
      busts.push("rewind")
      const fullNextStream = flattenMessages(nextNonSystem)
      for (const removed of rewindState.removedPrompts) {
        if (fullNextStream.includes(removed)) {
          issues.push({
            name: "fork-revert-consistency",
            detail: `rewound session leaked undone prompt '${removed}'`
          })
        }
      }
    }

    const comparePrefixCount = rewindState ? rewindState.keepNonSystem : prevNonSystem.length

    if (tracked.microCompactedThisTurn) {
      busts.push("microcompact")
      if (nextNonSystem.length <= comparePrefixCount) {
        issues.push({
          name: "prefix-stable",
          detail: `microcompact turn did not append new turn message (${comparePrefixCount} -> ${nextNonSystem.length})`
        })
      } else {
        let sawMicroStub = false
        for (let i = 0; i < comparePrefixCount; i += 1) {
          const prevMsg = prevNonSystem[i]!
          const nextMsg = nextNonSystem[i]!
          if (messageText(nextMsg).includes(MICROCOMPACT_OPEN_TAG)) {
            sawMicroStub = true
            if (prevMsg.role !== "tool" || nextMsg.role !== "tool") {
              issues.push({
                name: "prefix-stable",
                detail: `microcompact mutated non-tool message at index ${i}`
              })
            }
          } else if (flattenMessages([prevMsg]) !== flattenMessages([nextMsg])) {
            issues.push({
              name: rewindState ? "fork-revert-consistency" : "prefix-stable",
              detail: `microcompact mutated unrelated message at index ${i}`
            })
          }
        }
        if (!sawMicroStub) {
          issues.push({
            name: "view-equals-truth",
            detail: "microcompact reported mutatedPrefix=true without emitting <microcompacted_output"
          })
        }
      }
      return { issues, busts }
    }

    const expectedPrefix = flattenMessages(prevNonSystem.slice(0, comparePrefixCount))
    const actualStream = flattenMessages(nextNonSystem)
    if (!actualStream.startsWith(expectedPrefix)) {
      const at = commonPrefixLength(expectedPrefix, actualStream)
      issues.push({
        name: rewindState ? "fork-revert-consistency" : invariantName,
        detail: `${rewindState ? "rewound session" : "outbound conversation"} prefix mutated at ${at}/${expectedPrefix.length}: ${JSON.stringify(expectedPrefix.slice(Math.max(0, at - 60), at + 100))} -> ${JSON.stringify(actualStream.slice(Math.max(0, at - 60), at + 100))}`
      })
    }

    return { issues, busts }
  }

  private auditViewEqualsTruth(
    tracked: TrackedSession,
    request: ParsedRecordedStep
  ): ReadonlyArray<CacheIssue> {
    const issues: Array<CacheIssue> = []
    const mode = tracked.session.getPermissionMode()
    const codeMode = tracked.session.isCodeModeEnabled()
    const names = wireToolNames(request.body.tools)
    const sortedNames = [...names].sort()

    // 1. Model + wire tool surface truthfulness
    if (request.body.model !== DEFAULT_PSIONIC_MODEL_ID) {
      issues.push({
        name: "view-equals-truth",
        detail: `expected model '${DEFAULT_PSIONIC_MODEL_ID}', got '${request.body.model}'`
      })
    }

    if (JSON.stringify(names) !== JSON.stringify(sortedNames) && !this.plantUnstableToolOrderBug) {
      issues.push({
        name: "view-equals-truth",
        detail: `wire tools are not sorted deterministically: [${names.join(", ")}]`
      })
    }

    if (
      JSON.stringify(names) !== JSON.stringify(EXPECTED_WIRE_TOOLS) &&
      !this.plantUnstableToolOrderBug
    ) {
      issues.push({
        name: "view-equals-truth",
        detail: `expected 14-tool local PQ4A wire surface, got [${names.join(", ")}]`
      })
    }

    // 2. `<dynamic_tool_catalog>` truthfulness against MCP + CodeMode + PermissionMode
    const sysText = messageText(request.body.messages[0])
    if (sysText.includes(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)) {
      issues.push({
        name: "view-equals-truth",
        detail: "raw PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY marker leaked onto outbound /v1/chat/completions wire"
      })
    }
    let catalogSection = extractTagSection(
      sysText,
      "<dynamic_tool_catalog",
      "</dynamic_tool_catalog>"
    )
    for (let msgIdx = request.body.messages.length - 1; msgIdx >= 1; msgIdx -= 1) {
      const m = request.body.messages[msgIdx]!
      if (m.role !== "user") continue
      const mText = messageText(m)
      const updateSection = extractTagSection(
        mText,
        "<dynamic_tool_catalog_update>",
        "</dynamic_tool_catalog_update>"
      )
      if (updateSection.length > 0) {
        catalogSection = updateSection.includes("(all dynamic tool namespaces disconnected)")
          ? ""
          : extractTagSection(updateSection, "<dynamic_tool_catalog", "</dynamic_tool_catalog>")
        break
      }
    }

    for (const server of MCP_SERVERS) {
      const attached = this.mcp.isAttached(server)
      for (const tool of MCP_SERVER_SPECS[server].tools) {
        const shouldBeInCatalog = attached
        const presentInCatalog = catalogSection.includes(tool.qualifiedName)
        if (shouldBeInCatalog && !presentInCatalog) {
          issues.push({
            name: "view-equals-truth",
            detail: `attached MCP tool '${tool.qualifiedName}' missing from <dynamic_tool_catalog> (mode=${mode})`
          })
        } else if (!shouldBeInCatalog && presentInCatalog) {
          issues.push({
            name: "view-equals-truth",
            detail: `detached MCP tool '${tool.qualifiedName}' leaked into <dynamic_tool_catalog> (attached=${attached}, mode=${mode})`
          })
        }
        if (names.includes(tool.qualifiedName)) {
          issues.push({
            name: "view-equals-truth",
            detail: `deferred MCP tool '${tool.qualifiedName}' leaked onto top-level wire tools in lean mode`
          })
        }
      }
    }

    const expectExecuteBatchInCatalog = codeMode
    const hasExecuteBatchInCatalog = catalogSection.includes("execute_batch")
    if (expectExecuteBatchInCatalog !== hasExecuteBatchInCatalog) {
      issues.push({
        name: "view-equals-truth",
        detail: `execute_batch catalog mismatch: expected=${expectExecuteBatchInCatalog}, actual=${hasExecuteBatchInCatalog} (codeMode=${codeMode}, mode=${mode})`
      })
    }

    // 3. `<workspace_instructions>` & `<nested_workspace_instructions>` truthfulness
    const wsInstructions = extractTagSection(
      sysText,
      "<workspace_instructions",
      "</workspace_instructions>"
    )
    if (!wsInstructions.includes(tracked.openedAgentsMdContent)) {
      issues.push({
        name: "view-equals-truth",
        detail: `system <workspace_instructions> missing session's startup AGENTS.md rule '${tracked.openedAgentsMdContent}'`
      })
    }
    if (sysText.includes(this.nestedAgentsRule)) {
      issues.push({
        name: "prefix-stable",
        detail: "nested sub/AGENTS.md leaked into system prompt instead of tool result message"
      })
    }
    if (tracked.nestedRuleInHistory) {
      const allNonSys = request.body.messages.slice(1).map((m) => messageText(m)).join("\n")
      if (!allNonSys.includes(this.nestedAgentsRule)) {
        issues.push({
          name: "view-equals-truth",
          detail: "nested sub/AGENTS.md rule missing from tool result history after reading sub/module.ts"
        })
      }
    }

    return issues
  }
}

const cacheHost = host<PromptCacheHarness, CacheAction, CacheActionReply, CacheHostSnapshot>({
  open: async (ctx) => {
    const harness = new PromptCacheHarness(ctx.bug === "unstable-tool-order")
    await harness.open()
    return harness
  },
  act: (harness, action) => harness.act(action),
  observe: (harness) => harness.observe(),
  close: (harness) => harness.close()
})

interface CacheModelState {
  agentsRevision: number
}

export default test<CacheAction, CacheModelState, { cache: typeof cacheHost }>({
  id: "psionic-prompt-cache-stability",
  description:
    "Local Psionic PQ4A outbound /v1/chat/completions requests preserve cached prefix bytes across tools, microCompact, AGENTS.md, MCP flaps, fork, rewind, compaction, and transcript reload",
  bug: "unstable-tool-order",
  maxSteps: 24,
  hosts: { cache: cacheHost },

  state: () => ({
    agentsRevision: 0
  }),

  choices(w): Choice<CacheAction>[] {
    const app = w.apps.cache
    const out: Array<Choice<CacheAction>> = []

    app.sessions.forEach((tracked, sessionIdx) => {
      const weightBoost = sessionIdx === 0 ? 12 : 5
      out.push(choice<CacheAction>({ op: "step", session: sessionIdx }, weightBoost))
      out.push(choice<CacheAction>({ op: "toolStep", session: sessionIdx, nested: false }, 3))
      out.push(choice<CacheAction>({ op: "toolStep", session: sessionIdx, nested: true }, 3))
      out.push(choice<CacheAction>({ op: "dynamicToolStep", session: sessionIdx }, 4))

      if (tracked.verboseReadCount === 0) {
        out.push(choice<CacheAction>({ op: "verboseBurstStep", session: sessionIdx }, 3))
      }
      if (tracked.verboseReadCount > 5 && !tracked.idleTtlArmed) {
        out.push(choice<CacheAction>({ op: "idleTtlPass", session: sessionIdx }, 3))
      }

      for (const mode of PERMISSION_MODES) {
        if (tracked.session.getPermissionMode() !== mode) {
          out.push(choice<CacheAction>({ op: "switchPermissionMode", session: sessionIdx, mode }, 1))
        }
      }

      out.push(choice<CacheAction>({ op: "toggleCodeMode", session: sessionIdx }, 2))

      const completedTurns = tracked.turnPrompts.length
      const uncompactedTurns = completedTurns - tracked.compactedAfterTurn
      if (uncompactedTurns >= 2 && tracked.rebuild === undefined) {
        out.push(choice<CacheAction>({ op: "compact", session: sessionIdx }, 1))
      }

      if (
        uncompactedTurns >= 2 &&
        app.sessions.length < 3 &&
        tracked.rebuild === undefined
      ) {
        out.push(
          choice<CacheAction>(
            { op: "fork", session: sessionIdx, atTurn: completedTurns - 1 },
            2
          )
        )
      }

      const sessionTurns = tracked.session.getStats().turns
      if (
        uncompactedTurns >= 2 &&
        sessionTurns >= 2 &&
        tracked.session.getTurnSnapshots().count() >= 2 &&
        tracked.rebuild === undefined
      ) {
        out.push(
          choice<CacheAction>(
            { op: "rewind", session: sessionIdx, toTurn: sessionTurns - 1 },
            2
          )
        )
      }

      if (
        completedTurns >= 1 &&
        tracked.rebuild === undefined &&
        tracked.forkedFrom === undefined
      ) {
        if (!tracked.hasUnsyncedOverlay) {
          out.push(
            choice<CacheAction>(
              { op: "reloadTranscript", session: sessionIdx, viaForkCheckpoint: false },
              3
            )
          )
        } else {
          out.push(
            choice<CacheAction>(
              { op: "reloadTranscript", session: sessionIdx, viaForkCheckpoint: true },
              2
            )
          )
        }
      }
    })

    out.push(
      choice<CacheAction>({ op: "editAgentsMd", revision: w.state.agentsRevision + 1 }, 2)
    )

    for (const server of MCP_SERVERS) {
      if (!w.snapshots.cache.attachedMcp.includes(server)) {
        out.push(choice<CacheAction>({ op: "attachMcp", server }, 2))
      } else {
        out.push(choice<CacheAction>({ op: "detachMcp", server }, 1))
        out.push(choice<CacheAction>({ op: "mcpFlap", server }, 3))
      }
    }

    return out
  },

  act(w, action) {
    if (action.op === "editAgentsMd") {
      w.state.agentsRevision = action.revision
    }
    w.hosts.cache.send(action)
  },

  reply(w, sent, rawReply) {
    const reply = rawReply as CacheActionReply
    for (const bust of reply.busts) {
      w.emit("allowed-rebuild", bust)
    }
    for (const issue of reply.issues) {
      assert(false, issue.name, `${JSON.stringify(sent.action)}: ${issue.detail}`)
    }
  },

  check(w) {
    expect(w.snapshots.cache.sessionCount >= 1, "at-least-one-session").toEqual(true)
  }
})
