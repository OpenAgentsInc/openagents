// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { randomUUID } from "node:crypto"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type {
  CanUseTool,
  Options as ClaudeSdkOptions,
  PermissionResult,
  Query as ClaudeSdkQuery,
  SDKMessage
} from "@anthropic-ai/claude-agent-sdk"
import type {
  EngineSubagentActivityDelta,
  EngineSubagentActivityItem,
  EngineSubagentDetail,
  EngineSubagentSnapshot,
  EngineSubagentStatus,
  ExternalSubagentAdapter,
  ExternalSubagentEvent
} from "../engine/engineTypes.ts"
import {
  applyClaudeActivityDelta,
  asClaudeRecord as asRecord,
  buildClaudeSubprocessEnv,
  closeClaudeRunningThoughts,
  defaultCreateGitWorktree,
  defaultExecClaudeVersion as defaultExecVersion,
  defaultLoadClaudeSdk as defaultLoadSdk,
  detectLocalClaudeCliAuth,
  extractClaudeToolResultText as extractToolResultText,
  hasClaudeSkillMention,
  isClaudeConversationNotFoundError,
  isClaudeVersionAtLeast,
  isExecutableFile,
  normalizeClaudeTurnStartSkillPrompt,
  parseSemverTriplet,
  resolveClaudeBinaryPath,
  summarizeClaudeToolCommand as summarizeToolCommand,
  synthesizeClaudeToolUseDiff,
  type ClaudeSdkModuleSubset,
  type CreateGitWorktreeFn
} from "./claudeDelegateEnv.ts"
import {
  getFastFallbackShellEnv,
  resolveLoginShellEnv
} from "./shellEnv.ts"
import {
  CLAUDE_DELEGATE_PERMISSION_PREFIX,
  CLAUDE_DELEGATE_RUNTIME_TAG,
  CLAUDE_DELEGATE_SUBAGENT_PREFIX,
  DEFAULT_CLAUDE_DELEGATE_CONFIG,
  DEFAULT_CLAUDE_DELEGATE_MAX_BUDGET_USD,
  DEFAULT_CLAUDE_DELEGATE_MAX_TURNS,
  type ClaudeDelegateConfig,
  type ClaudeDelegatePermissionMode,
  type ClaudeDelegateRunOutcome,
  type ClaudeDelegateRunRequest,
  type ClaudeDelegateStatus
} from "./claudeDelegateTypes.ts"
import { isSafeWorktreeConfinedApproval } from "./worktreeConfinement.ts"

export {
  buildClaudeSubprocessEnv,
  detectLocalClaudeCliAuth,
  hasClaudeSkillMention,
  isClaudeConversationNotFoundError,
  isClaudeVersionAtLeast,
  isExecutableFile,
  normalizeClaudeTurnStartSkillPrompt,
  parseSemverTriplet,
  resolveClaudeBinaryPath,
  type ClaudeSdkModuleSubset,
  type CreateGitWorktreeFn
}

interface PendingPermissionEntry {
  readonly requestId: string
  readonly subagentId: string
  readonly toolName: string
  readonly input: Record<string, unknown>
  readonly suggestions: ReadonlyArray<unknown> | undefined
  readonly suppressAlwaysAllowRule: boolean
  readonly resolve: (result: PermissionResult) => void
}

interface TrackedClaudeRun {
  readonly id: string
  readonly conversationId: string
  readonly parentSessionId: string
  readonly description: string
  readonly prompt: string
  readonly directory: string
  readonly worktreePath: string | undefined
  readonly startedAtMs: number
  endedAtMs: number | null
  status: EngineSubagentStatus
  claudeSessionId: string | null
  toolCount: number
  currentAction: string
  waitingPermission: boolean
  reply: string
  errorText: string
  costUsd: number | undefined
  turns: number | undefined
  activity: Array<EngineSubagentActivityItem>
  nextActSeq: number
  sawStreamText: boolean
  sawStreamThinking: boolean
  sawInitOrFrame: boolean
  sawResultFrame: boolean
  sawTruncatedStopReason: boolean
  isCompacting: boolean
  steeredInterruptPending: boolean
  readonly openBlockTypes: Map<number, string>
  readonly queuedPostCompactionFollowUps: Array<string>
  readonly queuedNextTurnPrompts: Array<string>
  readonly trackedToolNames: Map<
    string,
    {
      readonly name: string
      readonly command: string
      readonly synthesizedDiff?: string | undefined
    }
  >
  abortController: AbortController | null
  activeQuery: ClaudeSdkQuery | null
}

export interface ClaudeDelegateManagerDeps {
  readonly appVersion?: string | undefined
  readonly getConfig: () => ClaudeDelegateConfig
  readonly getApiKey: () => string | null
  readonly getDefaultCwd: () => string
  readonly getActiveConversationId: () => string
  readonly getActiveSessionId: () => string | null
  readonly getMcpServers?:
    | ((opts: {
        readonly repoRoot: string
        readonly parentSessionId: string
      }) => Readonly<Record<string, Record<string, unknown>>>)
    | undefined
  readonly nextTicket: () => number
  readonly emitEvent: (event: ExternalSubagentEvent) => void
  readonly onRunCompleted?: ((outcome: ClaudeDelegateRunOutcome, req: ClaudeDelegateRunRequest) => void) | undefined
  readonly resolveEnv?: (() => Promise<Record<string, string>>) | undefined
  readonly execVersion?: ((binaryPath: string, env: Record<string, string>) => Promise<string>) | undefined
  readonly createWorktree?: CreateGitWorktreeFn | undefined
  readonly loadSdk?: (() => Promise<ClaudeSdkModuleSubset>) | undefined
  readonly log?: ((level: "info" | "warn" | "error", message: string) => void) | undefined
}

export class ClaudeDelegateManager implements ExternalSubagentAdapter {
  readonly idPrefix = CLAUDE_DELEGATE_SUBAGENT_PREFIX
  private readonly deps: ClaudeDelegateManagerDeps
  private readonly runs = new Map<string, TrackedClaudeRun>()
  private readonly pendingPermissions = new Map<string, PendingPermissionEntry>()
  private nextPermissionSeq = 1
  private closed = false

  constructor(deps: ClaudeDelegateManagerDeps) {
    this.deps = deps
  }

  getConfig(): ClaudeDelegateConfig {
    return {
      ...DEFAULT_CLAUDE_DELEGATE_CONFIG,
      ...this.deps.getConfig()
    }
  }

  getActiveRunCount(): number {
    let active = 0
    for (const run of this.runs.values()) {
      if (run.status === "running") active += 1
    }
    return active
  }

  private async resolveBaseEnv(): Promise<Record<string, string>> {
    if (this.deps.resolveEnv) return await this.deps.resolveEnv()
    try {
      return await resolveLoginShellEnv()
    } catch {
      return getFastFallbackShellEnv()
    }
  }

  async probe(opts?: { readonly runLiveStartupProbe?: boolean | undefined }): Promise<ClaudeDelegateStatus> {
    return await this.probeStatus(opts)
  }

  async probeStatus(opts?: { readonly runLiveStartupProbe?: boolean | undefined }): Promise<ClaudeDelegateStatus> {
    const checkedAtMs = Date.now()
    const cfg = this.getConfig()
    const baseEnv = await this.resolveBaseEnv()
    const apiKey = this.deps.getApiKey()?.trim() || ""
    const hasApiKey = apiKey.length > 0
    const hasLocalCliAuth = detectLocalClaudeCliAuth(baseEnv)
    const binaryPath = resolveClaudeBinaryPath(cfg.binaryPath, baseEnv["PATH"])
    const activeRuns = this.getActiveRunCount()

    if (!binaryPath) {
      return {
        enabled: cfg.enabled,
        configured: false,
        ready: false,
        binaryPath: null,
        detectedVersion: null,
        minMcpInitializeVersionMet: false,
        authMode: cfg.authMode,
        hasApiKey,
        hasLocalCliAuth,
        activeRuns,
        error: cfg.binaryPath.trim()
          ? `Configured Claude Code binary is not executable: ${cfg.binaryPath.trim()}`
          : "Claude Code CLI (`claude`) was not found in PATH. Install Claude Code or set a custom binary path.",
        checkedAtMs
      }
    }

    const authConfigured = cfg.authMode === "api_key" ? hasApiKey : hasLocalCliAuth
    let detectedVersion: string | null = null
    let versionError: string | null = null
    try {
      const env = buildClaudeSubprocessEnv({
        baseEnv,
        authMode: cfg.authMode,
        apiKey: apiKey || null,
        appVersion: this.deps.appVersion ?? "1.0.0",
        disableNonessentialTraffic: cfg.disableNonessentialTraffic !== false
      })
      const execVer = this.deps.execVersion ?? defaultExecVersion
      const rawVersion = await execVer(binaryPath, env)
      const parsed = parseSemverTriplet(rawVersion)
      detectedVersion = parsed ? `${parsed[0]}.${parsed[1]}.${parsed[2]}` : rawVersion || null
    } catch (err) {
      versionError = err instanceof Error ? err.message : String(err)
    }

    const minMcpInitializeVersionMet = isClaudeVersionAtLeast(detectedVersion)
    if (versionError) {
      return {
        enabled: cfg.enabled,
        configured: authConfigured,
        ready: false,
        binaryPath,
        detectedVersion,
        minMcpInitializeVersionMet,
        authMode: cfg.authMode,
        hasApiKey,
        hasLocalCliAuth,
        activeRuns,
        error: `Failed to execute Claude CLI (--version): ${versionError}`,
        checkedAtMs
      }
    }

    if (cfg.authMode === "api_key" && !hasApiKey) {
      return {
        enabled: cfg.enabled,
        configured: false,
        ready: false,
        binaryPath,
        detectedVersion,
        minMcpInitializeVersionMet,
        authMode: cfg.authMode,
        hasApiKey,
        hasLocalCliAuth,
        activeRuns,
        error: "API key mode selected, but no Anthropic API key is saved.",
        checkedAtMs
      }
    }

    if (opts?.runLiveStartupProbe) {
      try {
        const sdk = await (this.deps.loadSdk ?? defaultLoadSdk)()
        if (sdk.startup) {
          const env = buildClaudeSubprocessEnv({
            baseEnv,
            authMode: cfg.authMode,
            apiKey: apiKey || null,
            appVersion: this.deps.appVersion ?? "1.0.0",
            disableNonessentialTraffic: cfg.disableNonessentialTraffic !== false
          })
          const warm = await sdk.startup({
            initializeTimeoutMs: 12_000,
            options: {
              pathToClaudeCodeExecutable: binaryPath,
              cwd: this.deps.getDefaultCwd(),
              env,
              permissionMode: cfg.permissionMode,
              mcpServersDelivery: minMcpInitializeVersionMet ? "initialize" : "argv"
            }
          })
          try {
            if (warm.initializationResult) {
              await warm.initializationResult()
            }
          } finally {
            warm.close?.()
          }
        }
      } catch (err) {
        return {
          enabled: cfg.enabled,
          configured: authConfigured,
          ready: false,
          binaryPath,
          detectedVersion,
          minMcpInitializeVersionMet,
          authMode: cfg.authMode,
          hasApiKey,
          hasLocalCliAuth,
          activeRuns,
          error: `Claude Agent SDK startup probe failed: ${err instanceof Error ? err.message : String(err)}`,
          checkedAtMs
        }
      }
    }

    return {
      enabled: cfg.enabled,
      configured: authConfigured,
      ready: authConfigured,
      binaryPath,
      detectedVersion,
      minMcpInitializeVersionMet,
      authMode: cfg.authMode,
      hasApiKey,
      hasLocalCliAuth,
      activeRuns,
      error: authConfigured
        ? null
        : "Local Claude Code CLI login was not detected (~/.claude). Run `claude` once to log in, or switch to API Key mode.",
      checkedAtMs
    }
  }

  snapshotRun(run: TrackedClaudeRun): EngineSubagentSnapshot {
    return {
      id: run.id,
      parentSessionId: run.parentSessionId,
      agent: "claude",
      title: run.description,
      description: run.description,
      prompt: run.prompt,
      directory: run.directory,
      status: run.status,
      startedAtMs: run.startedAtMs,
      endedAtMs: run.endedAtMs,
      toolCount: run.toolCount,
      currentAction: run.currentAction,
      waitingPermission: run.waitingPermission,
      reply: run.reply,
      errorText: run.errorText,
      runtime: CLAUDE_DELEGATE_RUNTIME_TAG,
      ...(run.costUsd !== undefined ? { costUsd: run.costUsd } : {}),
      ...(run.turns !== undefined ? { turns: run.turns } : {}),
      ...(run.worktreePath ? { worktreePath: run.worktreePath } : {})
    }
  }

  detailRun(run: TrackedClaudeRun): EngineSubagentDetail {
    return {
      ...this.snapshotRun(run),
      activity: [...run.activity]
    }
  }

  private emitActivity(run: TrackedClaudeRun, delta: EngineSubagentActivityDelta): void {
    applyClaudeActivityDelta(run, delta)
    this.deps.emitEvent({
      kind: "subagent_activity",
      subagentId: run.id,
      delta
    })
  }

  private emitUpdate(run: TrackedClaudeRun): void {
    this.deps.emitEvent({
      kind: "subagent_update",
      subagent: this.snapshotRun(run)
    })
  }

  private closeRunningThoughts(
    run: TrackedClaudeRun,
    nowMs: number,
    opts?: { readonly incomplete?: boolean | undefined }
  ): void {
    closeClaudeRunningThoughts(run.activity, nowMs, opts)
  }

  /**
   * Projects a single `SDKMessage` emitted by `@anthropic-ai/claude-agent-sdk` into
   * OpenAgents `subagent_activity` / `subagent_update` events.
   */
  projectSdkMessage(run: TrackedClaudeRun, rawMessage: SDKMessage | Record<string, unknown>): void {
    const msg = asRecord(rawMessage)
    const msgType = typeof msg["type"] === "string" ? msg["type"] : ""
    const sid = typeof msg["session_id"] === "string" ? msg["session_id"].trim() : ""
    if (sid.length > 0) {
      run.claudeSessionId = sid
    }
    if (msgType.length > 0) {
      run.sawInitOrFrame = true
    }

    if (msgType === "system") {
      const subtype = typeof msg["subtype"] === "string" ? msg["subtype"] : ""
      const statusField = typeof msg["status"] === "string" ? msg["status"] : ""
      if (subtype === "compacting" || (subtype === "status" && statusField === "compacting")) {
        run.isCompacting = true
        run.currentAction = "Compacting conversation…"
        this.emitUpdate(run)
        return
      }
      if (
        subtype === "compact_boundary" ||
        subtype === "compaction_complete" ||
        (subtype === "status" && msg["status"] === null)
      ) {
        run.isCompacting = false
        run.currentAction = "Compaction complete"
        this.emitUpdate(run)
        return
      }
      if (subtype === "task_started") {
        const desc = typeof msg["description"] === "string" ? msg["description"].trim() : ""
        if (desc) {
          run.currentAction = desc.slice(0, 140)
          this.emitUpdate(run)
        }
      } else if (subtype === "task_notification") {
        const summary = typeof msg["summary"] === "string" ? msg["summary"].trim() : ""
        if (summary) {
          run.currentAction = summary.slice(0, 140)
          this.emitUpdate(run)
        }
      }
      return
    }

    if (msgType === "stream_event") {
      run.isCompacting = false
      const ev = asRecord(msg["event"])
      const evType = typeof ev["type"] === "string" ? ev["type"] : ""
      if (evType === "content_block_start") {
        const idx = typeof ev["index"] === "number" ? ev["index"] : 0
        const cb = asRecord(ev["content_block"])
        const cbType = typeof cb["type"] === "string" ? cb["type"] : "unknown"
        run.openBlockTypes.set(idx, cbType)
        return
      }
      if (evType === "content_block_stop") {
        const idx = typeof ev["index"] === "number" ? ev["index"] : 0
        const closedType = run.openBlockTypes.get(idx)
        run.openBlockTypes.delete(idx)
        if (closedType === "thinking") {
          this.closeRunningThoughts(run, Date.now())
        }
        return
      }
      if (evType === "message_delta") {
        const delta = asRecord(ev["delta"])
        const stopReason = typeof delta["stop_reason"] === "string" ? delta["stop_reason"] : ""
        if (stopReason === "max_tokens") {
          run.sawTruncatedStopReason = true
        }
        return
      }
      if (evType === "message_stop") {
        run.openBlockTypes.clear()
        return
      }
      if (evType === "content_block_delta") {
        const delta = asRecord(ev["delta"])
        if (delta["type"] === "thinking_delta" && typeof delta["thinking"] === "string" && delta["thinking"].length > 0) {
          run.sawStreamThinking = true
          run.currentAction = "Thinking…"
          this.emitActivity(run, { kind: "thought", text: delta["thinking"] })
          this.emitUpdate(run)
        } else if (delta["type"] === "text_delta" && typeof delta["text"] === "string" && delta["text"].length > 0) {
          run.sawStreamText = true
          run.currentAction = "Responding…"
          this.emitActivity(run, { kind: "reply", text: delta["text"] })
          this.emitUpdate(run)
        }
      }
      return
    }

    if (msgType === "tool_progress") {
      const toolName = typeof msg["tool_name"] === "string" ? msg["tool_name"] : "Tool"
      const desc = typeof msg["description"] === "string" ? msg["description"].trim() : ""
      run.currentAction = desc ? `${toolName}: ${desc.slice(0, 120)}` : `Running ${toolName}…`
      this.emitUpdate(run)
      return
    }

    if (msgType === "assistant") {
      run.isCompacting = false
      const inner = asRecord(msg["message"])
      if (inner["stop_reason"] === "max_tokens") {
        run.sawTruncatedStopReason = true
      }
      const blocks = Array.isArray(inner["content"]) ? inner["content"] : []
      let updated = false
      for (const block of blocks) {
        const rec = asRecord(block)
        const blockType = typeof rec["type"] === "string" ? rec["type"] : ""
        if (blockType === "thinking" && typeof rec["thinking"] === "string" && rec["thinking"].trim().length > 0) {
          if (!run.sawStreamThinking) {
            this.emitActivity(run, { kind: "thought", text: rec["thinking"] })
            updated = true
          }
        } else if (blockType === "text" && typeof rec["text"] === "string" && rec["text"].length > 0) {
          if (!run.sawStreamText) {
            this.emitActivity(run, { kind: "reply", text: rec["text"] })
            updated = true
          }
        } else if (blockType === "tool_use") {
          const toolId =
            (typeof rec["id"] === "string" && rec["id"].trim()) ||
            `${run.id}-tool-${++run.nextActSeq}`
          const toolName = typeof rec["name"] === "string" ? rec["name"].trim() : "Tool"
          const input = asRecord(rec["input"])
          const summary = summarizeToolCommand(toolName, input)
          const synthesizedDiff = synthesizeClaudeToolUseDiff(
            toolName,
            input,
            summary.filePath,
            run.directory
          )
          run.toolCount += 1
          run.currentAction = summary.command.slice(0, 140)
          run.trackedToolNames.set(toolId, {
            name: toolName,
            command: summary.command,
            ...(synthesizedDiff ? { synthesizedDiff } : {})
          })
          if (summary.isView) {
            this.emitActivity(run, {
              kind: "view",
              id: toolId,
              path: summary.filePath,
              found: true
            })
          } else {
            this.emitActivity(run, {
              kind: "ask",
              id: toolId,
              command: summary.command,
              filePath: summary.filePath
            })
          }
          updated = true
        }
      }
      run.sawStreamText = false
      run.sawStreamThinking = false
      if (updated) this.emitUpdate(run)
      return
    }

    if (msgType === "user") {
      const inner = asRecord(msg["message"])
      const blocks = Array.isArray(inner["content"]) ? inner["content"] : []
      let updated = false
      for (const block of blocks) {
        const rec = asRecord(block)
        if (rec["type"] !== "tool_result") continue
        const toolUseId = typeof rec["tool_use_id"] === "string" ? rec["tool_use_id"].trim() : ""
        const tracked = toolUseId ? run.trackedToolNames.get(toolUseId) : undefined
        if (!tracked) continue
        const isErr = rec["is_error"] === true
        const rawOut = extractToolResultText(rec["content"]).slice(0, 8000)
        const output = tracked.synthesizedDiff
          ? [rawOut, tracked.synthesizedDiff].filter(Boolean).join("\n")
          : rawOut
        if (tracked.name.toLowerCase() !== "read" && tracked.name.toLowerCase() !== "glob" && tracked.name.toLowerCase() !== "grep") {
          this.emitActivity(run, {
            kind: "command",
            id: toolUseId,
            command: tracked.command,
            exit: isErr ? 1 : 0,
            timed_out: false,
            output
          })
          updated = true
        }
      }
      if (updated) this.emitUpdate(run)
      return
    }

    if (msgType === "result") {
      run.sawResultFrame = true
      run.isCompacting = false
      const subtype = typeof msg["subtype"] === "string" ? msg["subtype"] : ""
      const terminalReason = typeof msg["terminal_reason"] === "string" ? msg["terminal_reason"] : ""
      const isIncompleteResult =
        terminalReason === "aborted_streaming" ||
        terminalReason === "aborted_tools" ||
        terminalReason === "max_tokens" ||
        subtype === "error_max_turns" ||
        run.sawTruncatedStopReason ||
        run.openBlockTypes.size > 0
      const isErr =
        msg["is_error"] === true ||
        (subtype.length > 0 && subtype !== "success") ||
        isIncompleteResult
      const totalCost = typeof msg["total_cost_usd"] === "number" && Number.isFinite(msg["total_cost_usd"])
        ? msg["total_cost_usd"]
        : undefined
      const numTurns = typeof msg["num_turns"] === "number" && Number.isFinite(msg["num_turns"])
        ? msg["num_turns"]
        : undefined
      if (totalCost !== undefined) run.costUsd = (run.costUsd ?? 0) + totalCost
      if (numTurns !== undefined) run.turns = (run.turns ?? 0) + numTurns

      if (typeof msg["result"] === "string" && msg["result"].trim().length > 0) {
        if (run.reply.trim().length === 0) {
          this.emitActivity(run, { kind: "reply", text: msg["result"] })
        }
      }
      const hasPendingQueuedTurns =
        run.queuedPostCompactionFollowUps.length > 0 ||
        run.queuedNextTurnPrompts.length > 0
      if (isErr) {
        const errs = Array.isArray(msg["errors"])
          ? msg["errors"].filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          : []
        run.errorText =
          errs.join("; ") ||
          (isIncompleteResult
            ? `Claude stream ended incomplete (${terminalReason || subtype || "truncated"}).`
            : typeof msg["result"] === "string" && msg["result"].trim()
              ? msg["result"]
              : subtype || "Claude delegate run failed.")
        if (run.steeredInterruptPending && hasPendingQueuedTurns) {
          // Keep running so the steered follow-up executes immediately (#47447)
          run.errorText = ""
          return
        }
        run.status = run.status === "stopped" ? "stopped" : "failed"
      } else if (run.status !== "stopped" && !hasPendingQueuedTurns) {
        run.status = "completed"
      }
      if (!hasPendingQueuedTurns || run.status !== "running") {
        run.endedAtMs = Date.now()
        run.currentAction = ""
        run.waitingPermission = false
        this.closeRunningThoughts(run, run.endedAtMs, { incomplete: isIncompleteResult || run.status === "stopped" })
        this.emitActivity(run, {
          kind: "status",
          status: run.status,
          ...(run.errorText ? { errorText: run.errorText } : {})
        })
        this.emitUpdate(run)
      } else {
        this.closeRunningThoughts(run, Date.now(), { incomplete: isIncompleteResult })
      }
    }
  }

  private createCanUseToolHandler(
    run: TrackedClaudeRun,
    opts?: {
      readonly autoApproveConfinedWorktree?: boolean | undefined
      readonly readOnlyMode?: boolean | undefined
    }
  ): CanUseTool {
    return async (toolName, input, options) => {
      if (options.signal.aborted || run.status === "stopped") {
        return { behavior: "deny", message: "Delegated Claude run was stopped." }
      }
      const summary = summarizeToolCommand(toolName, input)
      const resources: Array<string> = []
      if (options.blockedPath) resources.push(options.blockedPath)
      else if (summary.filePath) resources.push(summary.filePath)

      if (opts?.autoApproveConfinedWorktree === true) {
        const safe = isSafeWorktreeConfinedApproval({
          toolOrTitle: toolName,
          commandText: summary.command,
          filePaths: resources,
          worktreeRoot: run.directory,
          hasSecurityWarning: options.defaultToNo === true,
          readOnlyMode: opts.readOnlyMode === true
        })
        if (safe) {
          return { behavior: "allow", updatedInput: input }
        }
        return {
          behavior: "deny",
          message:
            "Blocked by Agent Q sovereign worktree confinement policy (outside worktree or irreversible/critical command)."
        }
      }

      const requestId = `${CLAUDE_DELEGATE_PERMISSION_PREFIX}${this.nextPermissionSeq++}`
      if (resources.length === 0 && summary.command) resources.push(summary.command)

      const promptMessage =
        options.title?.trim() ||
        options.description?.trim() ||
        options.decisionReason?.trim() ||
        `Claude delegate requests ${toolName}: ${summary.command}`

      run.waitingPermission = true
      run.currentAction = `Waiting for approval (${toolName})…`
      this.emitUpdate(run)

      return await new Promise<PermissionResult>((resolve) => {
        const onAbort = () => {
          if (this.pendingPermissions.delete(requestId)) {
            run.waitingPermission = false
            this.emitUpdate(run)
            resolve({ behavior: "deny", message: "Aborted while waiting for approval." })
          }
        }
        options.signal.addEventListener("abort", onAbort, { once: true })

        this.pendingPermissions.set(requestId, {
          requestId,
          subagentId: run.id,
          toolName,
          input,
          suggestions: options.suggestions,
          suppressAlwaysAllowRule: options.suppressAlwaysAllowRule === true,
          resolve: (result) => {
            options.signal.removeEventListener("abort", onAbort)
            run.waitingPermission = false
            if (run.status === "running") {
              run.currentAction = `Running ${toolName}…`
            }
            this.emitUpdate(run)
            resolve(result)
          }
        })

        this.deps.emitEvent({
          kind: "permission_asked",
          id: requestId,
          sessionId: run.parentSessionId,
          action: options.displayName?.trim() || `claude:${toolName}`,
          resources: resources.length > 0 ? resources : [toolName],
          message: promptMessage,
          ...(run.conversationId ? { conversationId: run.conversationId } : {}),
          ...(options.defaultToNo === true ? { defaultToNo: true } : {}),
          ...(options.suppressAlwaysAllowRule === true ? { suppressAlwaysAllowRule: true } : {})
        })
      })
    }
  }

  private rejectPendingPermissionsForRun(subagentId: string, reason: string): void {
    for (const [reqId, entry] of [...this.pendingPermissions.entries()]) {
      if (entry.subagentId !== subagentId) continue
      this.pendingPermissions.delete(reqId)
      entry.resolve({ behavior: "deny", message: reason })
    }
  }

  async runTask(req: ClaudeDelegateRunRequest): Promise<ClaudeDelegateRunOutcome> {
    if (this.closed) {
      return {
        ok: false,
        subagentId: "",
        claudeSessionId: null,
        status: "failed",
        reply: "",
        errorText: "Claude delegate manager is closed.",
        cwd: req.cwd || this.deps.getDefaultCwd()
      }
    }

    const cfg = this.getConfig()
    if (!cfg.enabled) {
      return {
        ok: false,
        subagentId: "",
        claudeSessionId: null,
        status: "failed",
        reply: "",
        errorText: "Claude Code delegate is disabled. Enable it in Settings → Models → Claude Code.",
        cwd: req.cwd || this.deps.getDefaultCwd()
      }
    }

    const baseCwd = (req.cwd?.trim() || this.deps.getDefaultCwd()).trim()
    const baseEnv = await this.resolveBaseEnv()
    const mergedBaseEnv = req.envOverrides ? { ...baseEnv, ...req.envOverrides } : baseEnv
    const apiKey = req.envOverrides?.["ANTHROPIC_API_KEY"]?.trim() || this.deps.getApiKey()?.trim() || ""
    const binaryPath = resolveClaudeBinaryPath(cfg.binaryPath, mergedBaseEnv["PATH"])
    if (!binaryPath) {
      return {
        ok: false,
        subagentId: "",
        claudeSessionId: null,
        status: "failed",
        reply: "",
        errorText:
          "Claude Code CLI (`claude`) was not found. Install Claude Code or configure its path in Settings → Models → Claude Code.",
        cwd: baseCwd
      }
    }
    if (cfg.authMode === "api_key" && apiKey.length === 0) {
      return {
        ok: false,
        subagentId: "",
        claudeSessionId: null,
        status: "failed",
        reply: "",
        errorText:
          "Claude Code delegate is set to API Key mode, but no API key is configured in Settings → Models → Claude Code.",
        cwd: baseCwd
      }
    }

    const env = {
      ...buildClaudeSubprocessEnv({
        baseEnv: mergedBaseEnv,
        authMode: cfg.authMode,
        apiKey: apiKey || null,
        appVersion: this.deps.appVersion ?? "1.0.0",
        disableNonessentialTraffic: cfg.disableNonessentialTraffic !== false
      }),
      SSH_CONNECTION: "1",
      GIT_TERMINAL_PROMPT: "0",
      ...(req.envOverrides ?? {})
    }

    let detectedVersion: string | null = null
    try {
      const rawVer = await (this.deps.execVersion ?? defaultExecVersion)(binaryPath, env)
      const parsed = parseSemverTriplet(rawVer)
      detectedVersion = parsed ? `${parsed[0]}.${parsed[1]}.${parsed[2]}` : null
    } catch {
      detectedVersion = null
    }
    const mcpServersDelivery = isClaudeVersionAtLeast(detectedVersion) ? "initialize" : "argv"

    // Optional git worktree isolation
    const useWorktree =
      req.worktree === true ||
      (typeof req.worktree === "string" && req.worktree.trim().length > 0) ||
      (req.worktree === undefined && cfg.worktreeByDefault)
    let effectiveCwd = baseCwd
    let worktreePath: string | undefined
    let projectConfigRoot: string | undefined
    if (useWorktree && !req.sessionId) {
      const branchSlug =
        typeof req.worktree === "string" && req.worktree.trim().length > 0
          ? req.worktree.trim()
          : `claude-delegate-${Date.now().toString(36)}`
      const wtFn = this.deps.createWorktree ?? defaultCreateGitWorktree
      const wtRes = await wtFn(baseCwd, branchSlug)
      if (wtRes.ok && wtRes.path) {
        effectiveCwd = wtRes.path
        worktreePath = wtRes.path
        projectConfigRoot = baseCwd
      } else {
        this.deps.log?.("warn", `Worktree creation skipped (${wtRes.error ?? "unknown"}); running in ${baseCwd}`)
      }
    }

    const conversationId = req.conversationId?.trim() || this.deps.getActiveConversationId()
    const parentSessionId =
      req.parentSessionId?.trim() ||
      this.deps.getActiveSessionId() ||
      conversationId

    // Check if resuming an existing tracked ext_claude_* subagent
    let run: TrackedClaudeRun
    let resumeClaudeSessionId: string | undefined
    let priorReplyContext = ""
    const requestedSubagentId = req.sessionId?.trim() ?? ""
    if (requestedSubagentId.length > 0 && this.runs.has(requestedSubagentId)) {
      const existing = this.runs.get(requestedSubagentId)!
      priorReplyContext = existing.reply.trim()
      // If `existing.claudeSessionId` was cleared after an unloaded session or pre-init exit,
      // allow starting a fresh session on explicit non-empty prompt instead of failing (#50227, #48908);
      // skip empty background wakes without firing an empty turn (#48683).
      if (!existing.claudeSessionId && (req.isBackgroundWake === true || req.prompt.trim().length === 0)) {
        return {
          ok: true,
          subagentId: existing.id,
          claudeSessionId: null,
          status: "completed",
          reply: existing.reply,
          errorText: "",
          cwd: existing.directory,
          ...(existing.worktreePath ? { worktreePath: existing.worktreePath } : {})
        }
      }
      run = existing
      resumeClaudeSessionId = existing.claudeSessionId ?? undefined
      effectiveCwd = existing.directory
      worktreePath = existing.worktreePath
      if (run.reply.trim().length > 0) {
        run.nextActSeq += 1
        run.activity.push({
          id: `${run.id}-said-${run.nextActSeq}`,
          kind: "said",
          text: run.reply.trim()
        })
        run.reply = ""
      }
      run.status = "running"
      run.endedAtMs = null
      run.errorText = ""
      run.sawInitOrFrame = false
      run.sawResultFrame = false
      run.sawTruncatedStopReason = false
      run.isCompacting = false
      run.steeredInterruptPending = false
      run.openBlockTypes.clear()
      run.currentAction = resumeClaudeSessionId ? "Resuming Claude…" : "Starting fresh Claude session…"
      this.emitActivity(run, { kind: "status", status: "running" })
      this.emitUpdate(run)
    } else {
      const id = `${CLAUDE_DELEGATE_SUBAGENT_PREFIX}${randomUUID().slice(0, 12)}`
      run = {
        id,
        conversationId,
        parentSessionId,
        description: req.description.trim() || "Claude Code delegate",
        prompt: req.prompt.trim(),
        directory: effectiveCwd,
        worktreePath,
        startedAtMs: Date.now(),
        endedAtMs: null,
        status: "running",
        claudeSessionId: null,
        toolCount: 0,
        currentAction: "Starting Claude Code…",
        waitingPermission: false,
        reply: "",
        errorText: "",
        costUsd: undefined,
        turns: undefined,
        activity: [],
        nextActSeq: 0,
        sawStreamText: false,
        sawStreamThinking: false,
        sawInitOrFrame: false,
        sawResultFrame: false,
        sawTruncatedStopReason: false,
        isCompacting: false,
        steeredInterruptPending: false,
        openBlockTypes: new Map(),
        queuedPostCompactionFollowUps: [],
        queuedNextTurnPrompts: [],
        trackedToolNames: new Map(),
        abortController: null,
        activeQuery: null
      }
      this.runs.set(id, run)
      this.deps.emitEvent({
        kind: "subagent_spawned",
        ticket: this.deps.nextTicket(),
        id: run.id,
        parentSessionId: run.parentSessionId,
        agent: "claude",
        description: run.description,
        prompt: run.prompt,
        directory: run.directory,
        status: "running",
        ...(conversationId ? { conversationId } : {})
      })
      this.emitUpdate(run)
    }

    const permissionMode: ClaudeDelegatePermissionMode = req.permissionMode ?? cfg.permissionMode
    const maxBudgetUsd =
      typeof req.maxBudgetUsd === "number" && Number.isFinite(req.maxBudgetUsd) && req.maxBudgetUsd > 0
        ? req.maxBudgetUsd
        : cfg.maxBudgetUsd > 0
          ? cfg.maxBudgetUsd
          : DEFAULT_CLAUDE_DELEGATE_MAX_BUDGET_USD
    const maxTurns =
      typeof req.maxTurns === "number" && Number.isFinite(req.maxTurns) && req.maxTurns > 0
        ? Math.floor(req.maxTurns)
        : cfg.maxTurns && cfg.maxTurns > 0
          ? Math.floor(cfg.maxTurns)
          : DEFAULT_CLAUDE_DELEGATE_MAX_TURNS
    const model = (req.model?.trim() || cfg.model.trim()) || undefined
    const resolvedMcpServers =
      req.mcpServers ??
      this.deps.getMcpServers?.({
        repoRoot: effectiveCwd,
        parentSessionId: run.parentSessionId
      })
    const disallowedSet = new Set<string>([
      "mcp__openagents__CreateSession",
      "mcp__openagents__CreateWorkspace",
      "mcp__openagents__DelegateToExternalAgent",
      ...(req.disallowedTools ?? [])
    ])
    if (permissionMode === "plan") {
      disallowedSet.add("Edit")
      disallowedSet.add("Write")
      disallowedSet.add("NotebookEdit")
    }

    const buildSdkOptions = (
      turnAbortController: AbortController,
      turnResumeId: string | undefined
    ): ClaudeSdkOptions => ({
      pathToClaudeCodeExecutable: binaryPath,
      cwd: effectiveCwd,
      ...(projectConfigRoot ? { projectConfigRoot } : {}),
      ...(req.additionalDirectories && req.additionalDirectories.length > 0
        ? { additionalDirectories: [...req.additionalDirectories] }
        : {}),
      env,
      abortController: turnAbortController,
      permissionMode,
      maxBudgetUsd,
      maxTurns,
      includePartialMessages: true,
      mcpServersDelivery,
      ...(resolvedMcpServers && Object.keys(resolvedMcpServers).length > 0
        ? { mcpServers: resolvedMcpServers as NonNullable<ClaudeSdkOptions["mcpServers"]> }
        : {}),
      ...(req.systemPromptAppend
        ? {
            systemPrompt: {
              type: "preset",
              preset: "claude_code",
              append: req.systemPromptAppend
            }
          }
        : {}),
      ...(req.effort ? { effort: req.effort } : {}),
      disallowedTools: [...disallowedSet],
      ...(model ? { model } : {}),
      ...(turnResumeId ? { resume: turnResumeId } : {}),
      canUseTool: this.createCanUseToolHandler(run, {
        autoApproveConfinedWorktree: req.autoApproveConfinedWorktree === true,
        readOnlyMode: permissionMode === "plan"
      })
    })

    try {
      const sdk = await (this.deps.loadSdk ?? defaultLoadSdk)()
      const readStatus = (): EngineSubagentStatus => run.status
      let nextPrompt: string | undefined = normalizeClaudeTurnStartSkillPrompt(req.prompt.trim())
      let currentResumeId: string | undefined = resumeClaudeSessionId
      let retriedFreshSession = false

      while (nextPrompt !== undefined && readStatus() !== "stopped" && !this.closed) {
        const turnPrompt: string = nextPrompt
        nextPrompt = undefined

        const turnAbort = new AbortController()
        run.abortController = turnAbort
        run.sawInitOrFrame = false
        run.sawResultFrame = false
        run.sawTruncatedStopReason = false
        run.isCompacting = false
        run.steeredInterruptPending = false
        run.openBlockTypes.clear()

        // Preserve any established `claudeSessionId` across steers and stops (#47447)
        const preservedSessionIdBeforeTurn = run.claudeSessionId ?? currentResumeId ?? null

        try {
          const q = sdk.query({
            prompt: turnPrompt,
            options: buildSdkOptions(turnAbort, currentResumeId)
          })
          run.activeQuery = q
          for await (const message of q) {
            this.projectSdkMessage(run, message)
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err)
          if (preservedSessionIdBeforeTurn && !run.claudeSessionId) {
            run.claudeSessionId = preservedSessionIdBeforeTurn
          }

          // Mid-turn steer interrupted the active query intentionally (#47447): continue into queued steer
          if (
            run.steeredInterruptPending &&
            readStatus() !== "stopped" &&
            (run.queuedPostCompactionFollowUps.length > 0 || run.queuedNextTurnPrompts.length > 0)
          ) {
            run.steeredInterruptPending = false
            currentResumeId = run.claudeSessionId ?? currentResumeId
            const steeredBatch = run.queuedPostCompactionFollowUps.splice(0)
            if (steeredBatch.length > 0) {
              nextPrompt = steeredBatch.join("\n\n")
              continue
            }
          }

          if (turnAbort.signal.aborted || readStatus() === "stopped") {
            run.status = "stopped"
            run.endedAtMs = Date.now()
            run.currentAction = ""
            break
          }

          // Idle-unloaded conversation-not-found recovery (#50227, #48683) OR pre-init exit on resume (#48908)
          const isConvNotFound = currentResumeId !== undefined && isClaudeConversationNotFoundError(errMsg)
          const isPreInitResumeExit = currentResumeId !== undefined && !run.sawInitOrFrame
          if ((isConvNotFound || isPreInitResumeExit) && !retriedFreshSession) {
            retriedFreshSession = true
            run.claudeSessionId = null
            currentResumeId = undefined
            // Never fire an empty background turn when idle session unloaded (#48683)
            if (req.isBackgroundWake === true || turnPrompt.trim().length === 0) {
              run.status = "completed"
              run.errorText = ""
              run.endedAtMs = Date.now()
              run.currentAction = ""
              break
            }
            run.status = "running"
            run.errorText = ""
            run.endedAtMs = null
            nextPrompt =
              priorReplyContext.length > 0
                ? `<prior_session_context>\n${priorReplyContext.slice(-4000)}\n</prior_session_context>\n\n${turnPrompt}`
                : turnPrompt
            continue
          }

          run.status = "failed"
          run.errorText = !run.sawInitOrFrame
            ? `Claude Code exited before initialization completed: ${errMsg}`
            : errMsg
          run.endedAtMs = Date.now()
          run.currentAction = ""
          break
        } finally {
          try {
            run.activeQuery?.close()
          } catch (err) { recordNonFatalError("agent/claude-delegate", err, "close-active-query-after-turn") }
          run.activeQuery = null
        }

        if (preservedSessionIdBeforeTurn && !run.claudeSessionId) {
          run.claudeSessionId = preservedSessionIdBeforeTurn
        }

        // Also handle conversation-not-found reported as a `result` error frame (#50227, #48683)
        if (
          readStatus() === "failed" &&
          currentResumeId !== undefined &&
          !retriedFreshSession &&
          isClaudeConversationNotFoundError(run.errorText)
        ) {
          retriedFreshSession = true
          run.claudeSessionId = null
          currentResumeId = undefined
          if (req.isBackgroundWake === true || turnPrompt.trim().length === 0) {
            run.status = "completed"
            run.errorText = ""
            run.endedAtMs = Date.now()
            run.currentAction = ""
            break
          }
          run.status = "running"
          run.errorText = ""
          run.endedAtMs = null
          nextPrompt =
            priorReplyContext.length > 0
              ? `<prior_session_context>\n${priorReplyContext.slice(-4000)}\n</prior_session_context>\n\n${turnPrompt}`
              : turnPrompt
          continue
        }

        if (readStatus() === "stopped" || readStatus() === "failed") {
          break
        }

        // Drain follow-ups queued during automatic compaction (#50129) or mid-turn `$skill-name` prompts (#48547)
        if (run.queuedPostCompactionFollowUps.length > 0) {
          const batch = run.queuedPostCompactionFollowUps.splice(0)
          currentResumeId = run.claudeSessionId ?? currentResumeId
          if (run.reply.trim().length > 0) {
            run.reply += "\n\n"
          }
          run.status = "running"
          run.endedAtMs = null
          nextPrompt = batch.join("\n\n")
          continue
        }
        if (run.queuedNextTurnPrompts.length > 0) {
          const nextSkillRaw = run.queuedNextTurnPrompts.shift()!
          currentResumeId = run.claudeSessionId ?? currentResumeId
          if (run.reply.trim().length > 0) {
            run.reply += "\n\n"
          }
          run.status = "running"
          run.endedAtMs = null
          nextPrompt = normalizeClaudeTurnStartSkillPrompt(nextSkillRaw)
          continue
        }

        // Stream ended without a `result` frame or with truncated/open blocks (#45599, #45621)
        const hasOpenThought = run.activity.some((a) => a.kind === "thought" && a.running === true)
        const streamIncomplete =
          run.sawTruncatedStopReason ||
          run.openBlockTypes.size > 0 ||
          (!run.sawResultFrame && (run.sawStreamThinking || run.sawStreamText || hasOpenThought))

        if (streamIncomplete) {
          run.status = "failed"
          run.errorText = run.sawTruncatedStopReason
            ? "Claude response stream was truncated before completion."
            : "Claude response stream ended incomplete before result frame."
          run.endedAtMs = Date.now()
          run.currentAction = ""
          this.closeRunningThoughts(run, run.endedAtMs, { incomplete: true })
          break
        }

        if (readStatus() === "running") {
          run.status = "completed"
          run.endedAtMs = Date.now()
          run.currentAction = ""
          this.closeRunningThoughts(run, run.endedAtMs)
        }
      }

      run.waitingPermission = false
      if (run.endedAtMs === null) {
        run.endedAtMs = Date.now()
      }
      const endStatus = readStatus()
      this.closeRunningThoughts(run, run.endedAtMs, {
        incomplete: endStatus === "stopped" || endStatus === "failed"
      })
      this.emitActivity(run, {
        kind: "status",
        status: endStatus,
        ...(run.errorText ? { errorText: run.errorText } : {})
      })
      this.emitUpdate(run)
    } finally {
      this.rejectPendingPermissionsForRun(run.id, "Delegated Claude run ended.")
      try {
        run.activeQuery?.close()
      } catch (err) { recordNonFatalError("agent/claude-delegate", err, "close-active-query-cleanup") }
      run.activeQuery = null
      run.abortController = null
      this.resolveIdleWaiters(run.id)
    }

    const finalStatus: "completed" | "failed" | "stopped" =
      run.status === "failed" ? "failed" : run.status === "stopped" ? "stopped" : "completed"
    const outcome: ClaudeDelegateRunOutcome = {
      ok: finalStatus === "completed",
      subagentId: run.id,
      claudeSessionId: run.claudeSessionId,
      status: finalStatus,
      reply: run.reply.trim(),
      errorText: run.errorText,
      cwd: run.directory,
      ...(run.worktreePath ? { worktreePath: run.worktreePath } : {}),
      ...(run.costUsd !== undefined ? { costUsd: run.costUsd } : {}),
      ...(run.turns !== undefined ? { turns: run.turns } : {})
    }

    this.deps.onRunCompleted?.(outcome, req)
    return outcome
  }

  // ---- ExternalSubagentAdapter Implementation ----

  listForConversation(conversationId: string): ReadonlyArray<EngineSubagentDetail> {
    const cleanConv = conversationId.trim()
    const items: Array<EngineSubagentDetail> = []
    for (const run of this.runs.values()) {
      if (cleanConv.length === 0 || run.conversationId === cleanConv) {
        items.push(this.detailRun(run))
      }
    }
    items.sort((a, b) => a.startedAtMs - b.startedAtMs)
    return items
  }

  getDetail(subagentId: string): EngineSubagentDetail | null {
    const run = this.runs.get(subagentId.trim())
    return run ? this.detailRun(run) : null
  }

  private readonly idleWaitersByRunId = new Map<string, Set<() => void>>()

  private resolveIdleWaiters(runId: string): void {
    const set = this.idleWaitersByRunId.get(runId)
    if (!set) return
    this.idleWaitersByRunId.delete(runId)
    for (const fn of set) fn()
  }

  async awaitIdle(subagentId: string): Promise<void> {
    const run = this.runs.get(subagentId.trim())
    if (!run || run.status !== "running") return
    await new Promise<void>((resolve) => {
      let set = this.idleWaitersByRunId.get(run.id)
      if (!set) {
        set = new Set()
        this.idleWaitersByRunId.set(run.id, set)
      }
      set.add(resolve)
    })
  }

  async stop(subagentId: string): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const run = this.runs.get(subagentId.trim())
    if (!run) return { ok: false, error: `Unknown Claude delegate subagent: ${subagentId}` }
    const preservedSessionId = run.claudeSessionId
    run.status = "stopped"
    run.steeredInterruptPending = false
    run.queuedPostCompactionFollowUps.length = 0
    run.queuedNextTurnPrompts.length = 0
    run.endedAtMs = Date.now()
    run.currentAction = ""
    run.waitingPermission = false
    this.rejectPendingPermissionsForRun(run.id, "Stopped by user.")
    try {
      await run.activeQuery?.interrupt().catch((err) => { recordNonFatalError("agent/claude-delegate", err, "stop-query-interrupt-async") })
    } catch (err) { recordNonFatalError("agent/claude-delegate", err, "stop-query-interrupt") }
    try {
      run.abortController?.abort()
    } catch (err) { recordNonFatalError("agent/claude-delegate", err, "stop-abort-controller") }
    try {
      run.activeQuery?.close()
    } catch (err) { recordNonFatalError("agent/claude-delegate", err, "stop-query-close") }
    if (preservedSessionId && !run.claudeSessionId) {
      run.claudeSessionId = preservedSessionId
    }
    this.closeRunningThoughts(run, run.endedAtMs, { incomplete: true })
    this.emitActivity(run, { kind: "status", status: "stopped" })
    this.emitUpdate(run)
    return { ok: true }
  }

  /**
   * Steers an active Claude delegate run, respecting compaction boundaries (`#50129`),
   * `$skill-name` next-turn queueing (`#48547`), and `resume` session ID preservation (`#47447`).
   */
  async steerRun(subagentId: string, text: string): Promise<boolean> {
    const run = this.runs.get(subagentId.trim())
    const cleanText = text.trim()
    if (!run || run.status !== "running" || cleanText.length === 0) return false

    if (hasClaudeSkillMention(cleanText)) {
      run.queuedNextTurnPrompts.push(cleanText)
      return true
    }
    if (run.isCompacting) {
      run.queuedPostCompactionFollowUps.push(cleanText)
      return true
    }

    run.queuedPostCompactionFollowUps.push(cleanText)
    run.steeredInterruptPending = true
    try {
      await run.activeQuery?.interrupt().catch((err) => { recordNonFatalError("agent/claude-delegate", err, "steer-query-interrupt-async") })
    } catch (err) { recordNonFatalError("agent/claude-delegate", err, "steer-query-interrupt") }
    try {
      run.abortController?.abort()
    } catch (err) { recordNonFatalError("agent/claude-delegate", err, "steer-abort-controller") }
    return true
  }

  async sendMessage(
    subagentId: string,
    text: string
  ): Promise<{ readonly ok: boolean; readonly error?: string }> {
    const run = this.runs.get(subagentId.trim())
    if (!run) return { ok: false, error: `Unknown Claude delegate subagent: ${subagentId}` }
    const cleanText = text.trim()
    if (cleanText.length === 0) return { ok: false, error: "Message is required." }
    if (run.status === "running") {
      if (hasClaudeSkillMention(cleanText)) {
        run.queuedNextTurnPrompts.push(cleanText)
        return { ok: true }
      }
      if (run.isCompacting) {
        run.queuedPostCompactionFollowUps.push(cleanText)
        return { ok: true }
      }
      await this.steerRun(run.id, cleanText)
      return { ok: true }
    }
    void this.runTask({
      conversationId: run.conversationId,
      parentSessionId: run.parentSessionId,
      description: run.description,
      prompt: cleanText,
      cwd: run.directory,
      sessionId: run.id
    }).catch((err: unknown) => {
      this.deps.log?.(
        "error",
        `Claude delegate resume failed (${run.id}): ${err instanceof Error ? err.message : String(err)}`
      )
    })
    return { ok: true }
  }

  replyPermission(
    requestId: string,
    decision: "once" | "always" | "reject",
    _sessionId?: string,
    message?: string
  ): boolean {
    const entry = this.pendingPermissions.get(requestId.trim())
    if (!entry) return false
    this.pendingPermissions.delete(entry.requestId)
    if (decision === "reject") {
      entry.resolve({
        behavior: "deny",
        message: message?.trim() || "Denied by user in OpenAgents Desktop."
      })
      return true
    }
    const allowResult: PermissionResult =
      decision === "always" &&
      !entry.suppressAlwaysAllowRule &&
      entry.suggestions &&
      entry.suggestions.length > 0
        ? {
            behavior: "allow",
            updatedInput: entry.input,
            updatedPermissions: [...(entry.suggestions as NonNullable<Extract<PermissionResult, { behavior: "allow" }>["updatedPermissions"]>)]
          }
        : {
            behavior: "allow",
            updatedInput: entry.input
          }
    entry.resolve(allowResult)
    return true
  }

  async close(): Promise<void> {
    this.closed = true
    const runningIds = [...this.runs.values()]
      .filter((run) => run.status === "running")
      .map((run) => run.id)
    await Promise.allSettled(runningIds.map((id) => this.stop(id)))
    for (const [reqId, entry] of [...this.pendingPermissions.entries()]) {
      this.pendingPermissions.delete(reqId)
      entry.resolve({ behavior: "deny", message: "Application closing." })
    }
  }
}
