// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q programmatic TypeScript client & standalone headless server factory)
/**
 * Programmatic Client & Standalone Headless Factory for Agent Q
 * (`packages/agent/src/q/programmaticClient.ts`).
 *
 * Usage against a running OpenAgents Desktop app:
 * ```ts
 * const q = AgentQClient.connectDesktop()
 * const turn = await q.runTurn({ prompt: "Fix bug.ts and verify tests", syncUi: true })
 * // inspect turn.reply and turn.ledger?.verifiedFacts
 * ```
 *
 * Usage standalone in Node / CI / Docker without Electron:
 * ```ts
 * const handle = await createProgrammaticAgentQ({ cwd: process.cwd() })
 * const turn = await handle.client.runTurn({ prompt: "Inspect package.json" })
 * await handle.close()
 * ```
 */
import { randomBytes, timingSafeEqual } from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  AGENT_Q_MODEL_OPTION_ID,
  type AgentQBackendMode
} from "../agentQProviderPlugin.ts"
import type { AcpAgentRunner } from "../delegates/antigravityAcpRunner.ts"
import { AntigravityDelegateManager } from "../delegates/antigravityDelegateManager.ts"
import {
  DEFAULT_ANTIGRAVITY_DELEGATE_CONFIG,
  type AntigravityDelegateConfig
} from "../delegates/antigravityDelegateTypes.ts"
import {
  ClaudeDelegateManager,
  type ClaudeSdkModuleSubset
} from "../delegates/claudeDelegateManager.ts"
import {
  DEFAULT_CLAUDE_DELEGATE_CONFIG,
  type ClaudeDelegateConfig
} from "../delegates/claudeDelegateTypes.ts"
import { SessionMcpHost } from "../mcp/sessionMcpHost.ts"
import { OpenAgentsEngine } from "../OpenAgentsEngine.ts"
import {
  createLoopbackProviderProxy,
  type LoopbackProviderProxyHandle
} from "./delegates/sovereignDelegates.ts"
import {
  AgentQControlCoordinator,
  discoverDesktopControlManifest,
  type AgentQConnectedHostSummary,
  type AgentQControlStatus,
  type AgentQDesktopUiBridge,
  type AgentQExternalDelegateRequest,
  type AgentQExternalDelegateResponse,
  type AgentQExternalDelegatesStatus,
  type AgentQRoutingSnapshot,
  type AgentQSessionDetail,
  type AgentQSessionSummary,
  type AgentQStreamEvent,
  type AgentQTurnRequest,
  type AgentQTurnResult,
  type AgentQUiControlCommand,
  type DesktopControlDiscoveryManifest
} from "./programmaticControl.ts"
import type { AgentQFastPathClientApi } from "./programmaticTypes.ts"
import type { QSymbolicStateLedger } from "./symbolicLedger.ts"

export interface AgentQClientOptions {
  readonly baseUrl: string
  readonly bearerToken: string
  readonly manifest?: DesktopControlDiscoveryManifest | undefined
  readonly manifestSourcePath?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface AgentQChatCompletionRequest {
  readonly messages: ReadonlyArray<{
    readonly role: "system" | "user" | "assistant"
    readonly content: string
  }>
  readonly model?: string | undefined
  readonly conversationId?: string | undefined
  readonly cwd?: string | undefined
  readonly syncUi?: boolean | undefined
  readonly stream?: boolean | undefined
  readonly bypass_fastpath?: boolean | undefined
}

async function* parseSseStream(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      while (true) {
        const boundary = buffer.indexOf("\n\n")
        if (boundary < 0) break
        const frame = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        for (const line of frame.split(/\r?\n/)) {
          if (line.startsWith("data:")) {
            const payload = line.slice(5).trim()
            if (payload.length > 0) {
              yield payload
            }
          }
        }
      }
    }
  } finally {
    await reader.cancel().catch((err) => {
      recordNonFatalError("programmaticClient", err, "cancel-sse-reader")
    })
  }
}

export class AgentQClient {
  readonly baseUrl: string
  readonly bearerToken: string
  readonly manifest?: DesktopControlDiscoveryManifest | undefined
  readonly manifestSourcePath?: string | undefined
  private readonly fetchImpl: typeof fetch

  constructor(opts: AgentQClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "")
    this.bearerToken = opts.bearerToken.trim()
    this.manifest = opts.manifest
    this.manifestSourcePath = opts.manifestSourcePath
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch
  }

  /**
   * Auto-discovers a running OpenAgents Desktop instance on the local machine
   * via `~/.openagents/desktop-control.json` (or `OPENAGENTS_DESKTOP_CONTROL_FILE`).
   */
  static connectDesktop(opts?: {
    readonly explicitPath?: string | undefined
    readonly userDataDir?: string | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }): AgentQClient {
    const found = discoverDesktopControlManifest(opts)
    if (!found) {
      throw new Error(
        "OpenAgents Desktop control endpoint not found. Start OpenAgents Desktop or use createProgrammaticAgentQ()."
      )
    }
    return new AgentQClient({
      baseUrl: found.manifest.baseUrl,
      bearerToken: found.manifest.bearerToken,
      manifest: found.manifest,
      manifestSourcePath: found.sourcePath,
      fetchImpl: opts?.fetchImpl
    })
  }

  static tryConnectDesktop(opts?: {
    readonly explicitPath?: string | undefined
    readonly userDataDir?: string | undefined
    readonly homeDir?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }): AgentQClient | null {
    const found = discoverDesktopControlManifest(opts)
    if (!found) return null
    return new AgentQClient({
      baseUrl: found.manifest.baseUrl,
      bearerToken: found.manifest.bearerToken,
      manifest: found.manifest,
      manifestSourcePath: found.sourcePath,
      fetchImpl: opts?.fetchImpl
    })
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    return {
      authorization: `Bearer ${this.bearerToken}`,
      "content-type": "application/json",
      ...extra
    }
  }

  private async requestJson<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    route: string,
    body?: Record<string, unknown>,
    timeoutMs = 120_000
  ): Promise<T> {
    const resp = await this.fetchImpl(`${this.baseUrl}${route}`, {
      method,
      headers: this.headers(),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs)
    })
    const parsed = (await resp.json().catch(() => ({}))) as Record<string, unknown>
    if (!resp.ok) {
      const msg =
        typeof parsed["error"] === "string" && parsed["error"].length > 0
          ? parsed["error"]
          : `HTTP ${resp.status} on ${method} ${route}`
      throw new Error(msg)
    }
    return parsed as T
  }

  async status(): Promise<AgentQControlStatus> {
    return await this.requestJson<AgentQControlStatus>("GET", "/v1/status", undefined, 10_000)
  }

  async listModels(): Promise<ReadonlyArray<Record<string, unknown>>> {
    const res = await this.requestJson<{ readonly models: ReadonlyArray<Record<string, unknown>> }>(
      "GET",
      "/v1/models",
      undefined,
      10_000
    )
    return res.models ?? []
  }

  async uiControl(cmd: AgentQUiControlCommand): Promise<Record<string, unknown>> {
    return await this.requestJson<Record<string, unknown>>(
      "POST",
      "/v1/ui/control",
      cmd as unknown as Record<string, unknown>,
      15_000
    )
  }

  async listSessions(): Promise<ReadonlyArray<AgentQSessionSummary>> {
    const res = await this.requestJson<{ readonly sessions: ReadonlyArray<AgentQSessionSummary> }>(
      "GET",
      "/v1/agent-q/sessions",
      undefined,
      10_000
    )
    return res.sessions ?? []
  }

  async createSession(opts?: {
    readonly id?: string | undefined
    readonly model?: string | undefined
    readonly cwd?: string | undefined
    readonly title?: string | undefined
    readonly syncUi?: boolean | undefined
  }): Promise<AgentQSessionSummary> {
    const res = await this.requestJson<{ readonly session: AgentQSessionSummary }>(
      "POST",
      "/v1/agent-q/sessions",
      (opts ?? {}) as Record<string, unknown>,
      15_000
    )
    return res.session
  }

  async getSession(sessionId: string): Promise<AgentQSessionDetail> {
    const res = await this.requestJson<{ readonly session: AgentQSessionDetail }>(
      "GET",
      `/v1/agent-q/sessions/${encodeURIComponent(sessionId)}`,
      undefined,
      10_000
    )
    return res.session
  }

  async getLedger(sessionId?: string): Promise<{
    readonly ok: boolean
    readonly sessionId: string | null
    readonly conversationId: string | null
    readonly ledgerPath: string | null
    readonly ledger: QSymbolicStateLedger | null
    readonly epochLedgerXml: string | null
  }> {
    if (sessionId && sessionId.trim().length > 0) {
      return await this.requestJson(
        "GET",
        `/v1/agent-q/sessions/${encodeURIComponent(sessionId.trim())}/ledger`,
        undefined,
        10_000
      )
    }
    return await this.requestJson("GET", "/v1/agent-q/ledger", undefined, 10_000)
  }

  async hosts(opts?: { readonly refresh?: boolean | undefined }): Promise<{
    readonly ok: boolean
    readonly hosts: ReadonlyArray<AgentQConnectedHostSummary>
    readonly routing: AgentQRoutingSnapshot | null
  }> {
    const qs = opts?.refresh ? "?refresh=1" : ""
    return await this.requestJson("GET", `/v1/agent-q/hosts${qs}`, undefined, 10_000)
  }

  async qualifyHost(host?: string): Promise<Record<string, unknown>> {
    return await this.requestJson(
      "POST",
      "/v1/agent-q/hosts/qualify",
      host ? { host } : {},
      60_000
    )
  }

  async setInferenceTarget(target: string, conversationId?: string): Promise<Record<string, unknown>> {
    return await this.requestJson(
      "POST",
      "/v1/ui/control",
      { action: "set_inference_target", target, ...(conversationId ? { conversationId } : {}) },
      10_000
    )
  }

  async setExecutionTarget(
    target: string,
    cwd?: string,
    conversationId?: string
  ): Promise<Record<string, unknown>> {
    return await this.requestJson(
      "POST",
      "/v1/ui/control",
      {
        action: "set_execution_target",
        target,
        ...(cwd ? { cwd } : {}),
        ...(conversationId ? { conversationId } : {})
      },
      15_000
    )
  }

  async runTurn(req: Omit<AgentQTurnRequest, "onEvent">): Promise<AgentQTurnResult> {
    const sessionId = req.conversationId?.trim() || (await this.createSession({
      model: req.model,
      cwd: req.cwd,
      title: req.title,
      syncUi: req.syncUi
    })).id
    const timeoutMs = req.timeoutMs ?? 180_000
    return await this.requestJson<AgentQTurnResult>(
      "POST",
      `/v1/agent-q/sessions/${encodeURIComponent(sessionId)}/turns`,
      {
        prompt: req.prompt,
        ...(req.model ? { model: req.model } : {}),
        ...(req.cwd ? { cwd: req.cwd } : {}),
        ...(req.title ? { title: req.title } : {}),
        ...(req.syncUi !== undefined ? { syncUi: req.syncUi } : {}),
        ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
        ...(req.inferenceHost ? { inferenceHost: req.inferenceHost } : {}),
        ...(req.executionHost ? { executionHost: req.executionHost } : {}),
        ...(req.executionCwd ? { executionCwd: req.executionCwd } : {}),
        ...(req.bypassFastPath === true ? { bypassFastPath: true } : {}),
        stream: false
      },
      timeoutMs + 5_000
    )
  }

  get fastPath(): AgentQFastPathClientApi {
    return {
      list: () => this.requestJson("GET", "/v1/agent-q/fastpath/rules"),
      test: (prompt, opts) =>
        this.requestJson("POST", "/v1/agent-q/fastpath/test", {
          prompt,
          ...(opts?.cwd ? { cwd: opts.cwd } : {}),
          ...(opts?.conversationId ? { conversationId: opts.conversationId } : {})
        }),
      register: (rule) => this.requestJson("POST", "/v1/agent-q/fastpath/rules", { rule }),
      update: (id, patch) =>
        this.requestJson("PATCH", `/v1/agent-q/fastpath/rules/${encodeURIComponent(id)}`, patch),
      remove: (id) =>
        this.requestJson("DELETE", `/v1/agent-q/fastpath/rules/${encodeURIComponent(id)}`),
      stats: () => this.requestJson("GET", "/v1/agent-q/fastpath/telemetry"),
      verify: () => this.requestJson("POST", "/v1/agent-q/fastpath/verify", {}),
      mine: (opts) => this.requestJson("POST", "/v1/agent-q/fastpath/mine", opts ?? {})
    }
  }

  async *streamTurn(
    req: Omit<AgentQTurnRequest, "onEvent">
  ): AsyncGenerator<AgentQStreamEvent, AgentQTurnResult | null> {
    const sessionId = req.conversationId?.trim() || (await this.createSession({
      model: req.model,
      cwd: req.cwd,
      title: req.title,
      syncUi: req.syncUi
    })).id
    const timeoutMs = req.timeoutMs ?? 180_000
    const resp = await this.fetchImpl(
      `${this.baseUrl}/v1/agent-q/sessions/${encodeURIComponent(sessionId)}/turns`,
      {
        method: "POST",
        headers: this.headers({ accept: "text/event-stream" }),
        body: JSON.stringify({
          prompt: req.prompt,
          ...(req.model ? { model: req.model } : {}),
          ...(req.cwd ? { cwd: req.cwd } : {}),
          ...(req.title ? { title: req.title } : {}),
          ...(req.syncUi !== undefined ? { syncUi: req.syncUi } : {}),
          ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
          ...(req.inferenceHost ? { inferenceHost: req.inferenceHost } : {}),
          ...(req.executionHost ? { executionHost: req.executionHost } : {}),
          ...(req.executionCwd ? { executionCwd: req.executionCwd } : {}),
          ...(req.bypassFastPath === true ? { bypassFastPath: true } : {}),
          stream: true
        }),
        signal: AbortSignal.timeout(timeoutMs + 5_000)
      }
    )
    if (!resp.ok || !resp.body) {
      throw new Error(`Agent Q streamTurn failed: HTTP ${resp.status}`)
    }
    let finalResult: AgentQTurnResult | null = null
    for await (const payload of parseSseStream(resp.body)) {
      if (payload === "[DONE]") break
      const parsed = JSON.parse(payload) as AgentQStreamEvent
      if (parsed.type === "turn_completed") {
        finalResult = parsed.result
      }
      yield parsed
    }
    return finalResult
  }

  async *watchSessionEvents(
    sessionId: string,
    signal?: AbortSignal
  ): AsyncGenerator<AgentQStreamEvent | { readonly type: "connected"; readonly conversationId: string; readonly atMs: number }> {
    const resp = await this.fetchImpl(
      `${this.baseUrl}/v1/agent-q/sessions/${encodeURIComponent(sessionId)}/events`,
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${this.bearerToken}`,
          accept: "text/event-stream"
        },
        ...(signal ? { signal } : {})
      }
    )
    if (!resp.ok || !resp.body) {
      throw new Error(`watchSessionEvents failed: HTTP ${resp.status}`)
    }
    for await (const payload of parseSseStream(resp.body)) {
      if (payload === "[DONE]") break
      yield JSON.parse(payload) as AgentQStreamEvent
    }
  }

  async steer(input: {
    readonly sessionId: string
    readonly message: string
    readonly model?: string | undefined
    readonly syncUi?: boolean | undefined
  }): Promise<{ readonly ok: boolean; readonly conversationId: string }> {
    return await this.requestJson(
      "POST",
      `/v1/agent-q/sessions/${encodeURIComponent(input.sessionId)}/steer`,
      {
        message: input.message,
        ...(input.model ? { model: input.model } : {}),
        ...(input.syncUi !== undefined ? { syncUi: input.syncUi } : {})
      },
      15_000
    )
  }

  async interrupt(sessionId: string): Promise<{ readonly ok: boolean; readonly conversationId: string }> {
    return await this.requestJson(
      "POST",
      `/v1/agent-q/sessions/${encodeURIComponent(sessionId)}/interrupt`,
      {},
      10_000
    )
  }

  async replyPermission(
    requestId: string,
    decision: "once" | "always" | "reject",
    sessionId?: string,
    message?: string
  ): Promise<{ readonly ok: boolean }> {
    return await this.requestJson(
      "POST",
      `/v1/agent-q/permissions/${encodeURIComponent(requestId)}`,
      {
        decision,
        ...(sessionId ? { sessionId } : {}),
        ...(message ? { message } : {})
      },
      10_000
    )
  }

  async delegatesStatus(): Promise<AgentQExternalDelegatesStatus> {
    return await this.requestJson("GET", "/v1/agent-q/delegates", undefined, 25_000)
  }

  async delegate(
    req: AgentQExternalDelegateRequest,
    timeoutMs = 300_000
  ): Promise<AgentQExternalDelegateResponse> {
    const route = req.conversationId
      ? `/v1/agent-q/sessions/${encodeURIComponent(req.conversationId)}/delegate`
      : "/v1/agent-q/delegate"
    return await this.requestJson("POST", route, req as unknown as Record<string, unknown>, timeoutMs)
  }

  async chatCompletion(req: AgentQChatCompletionRequest): Promise<Record<string, unknown>> {
    return await this.requestJson<Record<string, unknown>>(
      "POST",
      "/v1/chat/completions",
      {
        model: req.model ?? AGENT_Q_MODEL_OPTION_ID,
        messages: req.messages,
        ...(req.conversationId ? { conversation_id: req.conversationId } : {}),
        ...(req.cwd ? { cwd: req.cwd } : {}),
        ...(req.syncUi !== undefined ? { sync_ui: req.syncUi } : {}),
        ...(req.bypass_fastpath === true ? { bypass_fastpath: true } : {}),
        stream: false
      },
      180_000
    )
  }
}

export interface ProgrammaticAgentQDelegatesOptions {
  readonly autoDiscover?: boolean | undefined
  readonly antigravity?: Partial<AntigravityDelegateConfig> | undefined
  readonly claude?: Partial<ClaudeDelegateConfig> | undefined
  readonly anthropicApiKey?: string | undefined
  readonly geminiApiKey?: string | undefined
  readonly antigravityRunnerFactory?:
    | ((opts: ConstructorParameters<typeof AcpAgentRunner>[0]) => AcpAgentRunner)
    | undefined
  readonly loadClaudeSdk?: (() => Promise<ClaudeSdkModuleSubset>) | undefined
}

export interface ProgrammaticAgentQOptions {
  readonly cwd?: string | undefined
  readonly qwen4BaseUrl?: string | undefined
  readonly mode?: AgentQBackendMode | undefined
  readonly configDir?: string | undefined
  readonly databasePath?: string | undefined
  readonly bearerToken?: string | undefined
  readonly uiBridge?: AgentQDesktopUiBridge | undefined
  readonly delegates?: ProgrammaticAgentQDelegatesOptions | undefined
}

export interface ProgrammaticAgentQHandle {
  readonly engine: OpenAgentsEngine
  readonly coordinator: AgentQControlCoordinator
  readonly client: AgentQClient
  readonly baseUrl: string
  readonly openAiBaseUrl: string
  readonly bearerToken: string
  readonly antigravityDelegate?: AntigravityDelegateManager | undefined
  readonly claudeDelegate?: ClaudeDelegateManager | undefined
  readonly mcpHost?: SessionMcpHost | undefined
  readonly close: () => Promise<void>
}

async function probeLocalQwen4Endpoint(candidateUrl: string): Promise<boolean> {
  try {
    const clean = candidateUrl.replace(/\/v1\/?$/, "").replace(/\/+$/, "")
    const resp = await defaultApiHttpBoundary.request({
      method: "GET",
      url: `${clean}/health`,
      timeoutMs: 1_500
    })
    return resp.ok
  } catch {
    return false
  }
}

/**
 * Spins up a self-contained headless Agent Q programmatic runtime + authenticated
 * `127.0.0.1:<ephemeral>` loopback control server (usable in scripts, benchmarks, CI,
 * or Docker without Electron). Automatically routes to local `psionic-qwen4-serve`
 * (`OA_QWEN4_BASE_URL` or `http://127.0.0.1:8093`) when reachable, or falls back to
 * offline scaffold mode when `mode: "scaffold"` / Qwen4 is offline.
 */
export async function createProgrammaticAgentQ(
  opts?: ProgrammaticAgentQOptions
): Promise<ProgrammaticAgentQHandle> {
  const cwd = path.resolve(opts?.cwd ?? process.cwd())
  const candidateQwen4 =
    opts?.qwen4BaseUrl?.trim() ||
    process.env["OA_QWEN4_BASE_URL"]?.trim() ||
    "http://127.0.0.1:8093"
  const requestedMode = opts?.mode ?? "auto"
  const qwen4Reachable =
    requestedMode === "scaffold" ? false : await probeLocalQwen4Endpoint(candidateQwen4)

  const configDir =
    opts?.configDir ??
    path.join(os.tmpdir(), `oa-prog-agent-q-${process.pid}-${Date.now().toString(36)}`)
  const engine = new OpenAgentsEngine({
    cwd,
    configDir,
    databasePath: opts?.databasePath ?? ":memory:",
    requireAuth: true,
    initialAuthHeader: null,
    agentQ: {
      mode:
        requestedMode === "scaffold"
          ? "scaffold"
          : qwen4Reachable || requestedMode === "psionic-qwen4"
            ? "psionic-qwen4"
            : "scaffold",
      ...(qwen4Reachable || requestedMode === "psionic-qwen4"
        ? { ensureQwen4ServerBaseUrl: async () => candidateQwen4 }
        : {}),
      enableClassEStream: true
    }
  })
  engine.setModel(AGENT_Q_MODEL_OPTION_ID)
  await engine.start()

  let loopbackProxy: LoopbackProviderProxyHandle | undefined
  let antigravityDelegate: AntigravityDelegateManager | undefined
  let claudeDelegate: ClaudeDelegateManager | undefined
  let mcpHost: SessionMcpHost | undefined
  let coordinatorRef: AgentQControlCoordinator | null = null

  if (opts?.delegates) {
    const delOpts = opts.delegates
    if (delOpts.anthropicApiKey || delOpts.geminiApiKey) {
      loopbackProxy = await createLoopbackProviderProxy({
        ...(delOpts.anthropicApiKey
          ? { resolveAnthropicSecret: () => delOpts.anthropicApiKey! }
          : {}),
        ...(delOpts.geminiApiKey
          ? { resolveGeminiSecret: () => delOpts.geminiApiKey! }
          : {})
      })
    }

    mcpHost = new SessionMcpHost({
      hostBackend: {
        whoAmI: async () => ({
          userId: "local",
          hostName: os.hostname(),
          platform: process.platform,
          activeWorkspacePath: cwd
        }),
        listRepositories: async () => [
          { path: cwd, displayName: path.basename(cwd), defaultBranch: "main" }
        ],
        listModels: async () => [{ id: AGENT_Q_MODEL_OPTION_ID, label: "Agent Q", harness: "agent-q" }],
        listWorkspaces: async () => [],
        getWorkspaces: async () => [],
        createWorkspace: async () => {
          throw new Error("createWorkspace is not supported in headless mode")
        },
        archiveWorkspaces: async () => ({ archivedIds: [] }),
        listSessions: async () => [],
        getSessions: async () => [],
        createSession: async () => {
          throw new Error("createSession is not supported in child MCP host")
        },
        sendSessionMessage: async () => ({ ok: false, mode: "queue" }),
        waitForSessions: async () => ({ timedOut: false, sessions: [] }),
        listSessionMessages: async () => ({ messages: [], nextAfterIndex: null }),
        cancelSessions: async () => ({ cancelledIds: [] }),
        getWorkspaceDiff: async () => ({ targetBranch: "main", stat: "", diff: "" }),
        getDiffComments: async () => [],
        addDiffComment: async () => {
          throw new Error("addDiffComment is not supported in headless mode")
        },
        setTargetBranch: async () => ({ ok: true, targetBranch: "main" }),
        notifyUser: async () => ({ ok: true }),
        getAgentQLedger: async ({ sessionId }) =>
          coordinatorRef ? coordinatorRef.getLedger(sessionId) : engine.getAgentQSymbolicLedger(sessionId),
        listFastPathRules: async () =>
          coordinatorRef ? coordinatorRef.listFastPathRules() : { ok: true, rules: [] },
        testFastPathPrompt: async (input) =>
          coordinatorRef
            ? await coordinatorRef.testFastPathPrompt(input)
            : { ok: false, error: "Coordinator not ready" },
        registerFastPathRule: async (input) => {
          if (!coordinatorRef) throw new Error("Coordinator not ready")
          const rawRule = input.rule
          const normalized =
            typeof rawRule === "object" && rawRule !== null && !input.promoteActive
              ? { ...(rawRule as Record<string, unknown>), mode: "shadow" }
              : rawRule
          return coordinatorRef.registerFastPathRule(normalized)
        },
        getFastPathTelemetry: async () =>
          coordinatorRef ? coordinatorRef.getFastPathTelemetry() : { ok: true, totalHits: 0 },
        getExternalDelegatesStatus: async () =>
          coordinatorRef ? await coordinatorRef.getDelegatesStatus() : { ok: true, enabledTargets: [] },
        delegateToExternalAgent: async (input) => {
          if (!coordinatorRef) throw new Error("Coordinator not ready")
          return await coordinatorRef.delegate({
            target: input.target,
            prompt: input.prompt,
            ...(input.description ? { description: input.description } : {}),
            ...(input.mode ? { mode: input.mode } : {}),
            ...(input.verifyCommand ? { verifyCommand: input.verifyCommand } : {}),
            ...(input.sessionId ? { sessionId: input.sessionId } : {}),
            ...(input.parentSessionId ? { conversationId: input.parentSessionId } : {}),
            ...(input.model ? { model: input.model } : {}),
            ...(input.effort ? { effort: input.effort } : {}),
            ...(input.maxBudgetUsd !== undefined ? { maxBudgetUsd: input.maxBudgetUsd } : {})
          })
        }
      },
      getWorkspaceDir: () => cwd,
      getManagedServers: () => [],
      getExcludedServerIdsForRepo: () => new Set()
    })
    await mcpHost.start()

    const agyCfg: AntigravityDelegateConfig = {
      ...DEFAULT_ANTIGRAVITY_DELEGATE_CONFIG,
      enabled: delOpts.antigravity?.enabled ?? Boolean(delOpts.autoDiscover),
      ...delOpts.antigravity
    }
    const claudeCfg: ClaudeDelegateConfig = {
      ...DEFAULT_CLAUDE_DELEGATE_CONFIG,
      enabled: delOpts.claude?.enabled ?? Boolean(delOpts.autoDiscover),
      ...delOpts.claude
    }

    antigravityDelegate = new AntigravityDelegateManager({
      getConfig: () => agyCfg,
      getApiKey: () => delOpts.geminiApiKey ?? null,
      getDefaultCwd: () => cwd,
      getActiveConversationId: () => engine.getActiveConversationId(),
      getActiveSessionId: () => engine.getActiveSessionId(),
      getMcpServers: (srvOpts) =>
        mcpHost
          ? mcpHost.getAcpMcpDeclarationsForWorkspace({
              repoRoot: srvOpts?.repoRoot ?? cwd,
              harness: "antigravity",
              delegateDepth: 1,
              parentSessionId: srvOpts?.parentSessionId,
              geminiHome: srvOpts?.geminiHome
            })
          : [],
      nextTicket: () => engine.nextExternalTicket(),
      emitEvent: (ev) => engine.emitExternalSubagentEvent(ev),
      ...(delOpts.antigravityRunnerFactory ? { runnerFactory: delOpts.antigravityRunnerFactory } : {})
    })

    claudeDelegate = new ClaudeDelegateManager({
      getConfig: () => claudeCfg,
      getApiKey: () => delOpts.anthropicApiKey ?? null,
      getDefaultCwd: () => cwd,
      getActiveConversationId: () => engine.getActiveConversationId(),
      getActiveSessionId: () => engine.getActiveSessionId(),
      getMcpServers: ({ repoRoot, parentSessionId }) =>
        mcpHost
          ? mcpHost.getClaudeSdkMcpServersForWorkspace({
              repoRoot,
              delegateDepth: 1,
              parentSessionId
            })
          : {},
      nextTicket: () => engine.nextExternalTicket(),
      emitEvent: (ev) => engine.emitExternalSubagentEvent(ev),
      ...(delOpts.loadClaudeSdk ? { loadSdk: delOpts.loadClaudeSdk } : {})
    })

    if (delOpts.autoDiscover) {
      const [agyProbe, claudeProbe] = await Promise.all([
        antigravityDelegate.probe().catch((err) => {
          recordNonFatalError("programmaticClient", err, "probe-antigravity-delegate")
          return null
        }),
        claudeDelegate.probe().catch((err) => {
          recordNonFatalError("programmaticClient", err, "probe-claude-delegate")
          return null
        })
      ])
      if (delOpts.antigravity?.enabled === undefined && !agyProbe?.ready) {
        ;(agyCfg as { enabled: boolean }).enabled = false
      }
      if (delOpts.claude?.enabled === undefined && !claudeProbe?.ready) {
        ;(claudeCfg as { enabled: boolean }).enabled = false
      }
    }
  }

  const coordinator = new AgentQControlCoordinator({
    engine,
    ...(opts?.uiBridge ? { uiBridge: opts.uiBridge } : {}),
    ...(antigravityDelegate ? { antigravityDelegate } : {}),
    ...(claudeDelegate ? { claudeDelegate } : {}),
    ...(loopbackProxy ? { loopbackProxy } : {})
  })
  coordinatorRef = coordinator
  const bearerToken = opts?.bearerToken?.trim() || randomBytes(32).toString("hex")

  const server = http.createServer((req, res) => {
    const rawAuth = req.headers["authorization"]
    const headerVal = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth
    if (!headerVal || !headerVal.startsWith("Bearer ")) {
      res.writeHead(401, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "Unauthorized" }))
      return
    }
    const provided = Buffer.from(headerVal.slice("Bearer ".length).trim(), "utf8")
    const expected = Buffer.from(bearerToken, "utf8")
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      res.writeHead(401, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "Unauthorized" }))
      return
    }
    void coordinator.handleHttpRequest(req, res).then((handled) => {
      if (!handled && !res.headersSent) {
        res.writeHead(404, { "content-type": "application/json" })
        res.end(JSON.stringify({ error: "Not Found" }))
      }
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })

  const port = (server.address() as AddressInfo).port
  const baseUrl = `http://127.0.0.1:${port}`
  const client = new AgentQClient({ baseUrl, bearerToken })

  return {
    engine,
    coordinator,
    client,
    baseUrl,
    openAiBaseUrl: `${baseUrl}/v1`,
    bearerToken,
    ...(antigravityDelegate ? { antigravityDelegate } : {}),
    ...(claudeDelegate ? { claudeDelegate } : {}),
    ...(mcpHost ? { mcpHost } : {}),
    close: async () => {
      coordinator.dispose()
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await Promise.allSettled([
        antigravityDelegate?.close(),
        claudeDelegate?.close(),
        mcpHost?.close(),
        loopbackProxy?.close()
      ])
      await engine.close()
    }
  }
}
