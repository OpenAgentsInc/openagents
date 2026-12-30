/**
 * Typed session hook bridge, lifecycle event emitters, and unified PreToolUse / permission /
 * Nemotron safety / worktree confinement arbitration for `ChatSession`.
 */
import type { DecisionEndpoint } from "@openagentsinc/agent/providers/systemOneDecision.ts"
import {
  evaluateProvenanceTaintGate,
  type ProvenanceEscalationSink,
  type ToolPipelineShape
} from "@openagentsinc/agent/psionic-engine/ToolPipeline.ts"
import type {
  ProvenanceTaggedMessageLike,
  TurnProvenanceWindow
} from "@openagentsinc/agent/psionic-engine/TurnContextBuilder.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"
import { checkShellDeletionRecoverability } from "@openagentsinc/agent/tools/workspace/gitRecovery.ts"
import * as Effect from "effect/Effect"
import { TeamMailboxStore } from "../agents/mailbox.ts"
import { createWorkerApprovalHandler, isToolAllowedInCoordinatorMode } from "../agents/team.ts"
import type { AgentId, SessionId, TurnId } from "../contracts/ids.ts"
import { PermissionDecisionReason } from "../contracts/permission.ts"
import {
  arbitratePreToolDecision,
  type HookDefinition,
  type HookDispatchResult,
  type HookEventPayload,
  type HookInterruptSource,
  type HookReloadResult,
  type HookRunner
} from "../hooks/index.ts"
import { EXECUTE_BATCH_TOOL_NAME } from "../tools/executeBatchTool.ts"
import type { WebFetchDnsLookup } from "../tools/extraTools.ts"
import { SEND_MESSAGE_TOOL_NAME } from "../tools/teamTools.ts"
import { WORKFLOW_TOOL_NAME } from "../tools/workflowTool.ts"
import {
  validateToolParameters,
  type WorkspaceTool,
  type WorkspaceToolContext
} from "../tools/workspaceTools.ts"
import {
  evaluateToolSafetyDecision,
  type DecisionAuditStore,
  type DecisionGateSettings
} from "./decisionGate.ts"
import {
  evaluateAgentToolPermission,
  formatApprovalFeedbackForModel,
  isMutatingToolName,
  normalizeToolApprovalDecision,
  persistPermissionRuleToSettings,
  toContractPermissionMode,
  withTrustedSkillApprovalProvenance,
  type AgentPermissionMode,
  type PermissionDecision,
  type PermissionRule,
  type StructuredToolApprovalHandler,
  type TrustedSkillProvenance
} from "./permissions.ts"
import type { ChatEndpoint, ExecutionMode } from "./provider.ts"
import { AGENT_TOOL_NAME } from "./subagent.ts"
import { parseJsonArgsStrict, validateToolInputStrict } from "./toolSurfaceAssembler.ts"
import type { PersistedTtsrTriggerEvent, TtsrCoordinator } from "./ttsrRules.ts"
import { checkWorktreeToolConfinement } from "./worktreeIsolation.ts"
export interface HookDispatchOverrides {
  readonly endpoint?: ChatEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
}
export interface SessionHooksBridgeDeps {
  readonly hookRunner: HookRunner
  readonly hookFetchImpl: typeof fetch | undefined
  readonly hookLookupImpl: WebFetchDnsLookup | undefined
  readonly agentId: AgentId
  readonly getSessionId: () => SessionId
  readonly getCwd: () => string
  readonly getActiveTurnId: () => TurnId | undefined
  readonly getEndpoint: () => ChatEndpoint
  readonly getStats: () => {
    readonly turns: number
    readonly totalInputTokens: number
    readonly totalOutputTokens: number
  }
  readonly forkBackgroundEffect: <A, E>(label: string, effect: Effect.Effect<A, E>) => void
  readonly flushBackgroundEffects: () => Promise<void>
}
export interface MailboxApprovalConfig {
  readonly teamsDir?: string | undefined
  readonly homeDir?: string | undefined
  readonly teamId: string
  readonly leaderId: string
  readonly workerId: string
  readonly workerName: string
  readonly timeoutMs?: number | undefined
  readonly pollIntervalMs?: number | undefined
}
export type ToolAuthorizationOutcome =
  | {
      readonly allowed: true
      readonly effectiveRawArgs: string
      readonly effectiveSummary: string
      readonly parsedInput: Record<string, unknown>
      readonly additionalContext?: string | undefined
      readonly approvalFeedback?: string | undefined
    }
  | {
      readonly allowed: false
      readonly deferred?: boolean | undefined
      readonly validationFailed?: boolean | undefined
      readonly preview: string
      readonly content: string
      readonly effectiveRawArgs: string
      readonly parsedInput?: Record<string, unknown> | undefined
    }
export interface AuthorizeToolTargetInput {
  readonly effectiveTool: WorkspaceTool
  readonly effectiveName: string
  readonly effectiveSummary: string
  readonly effectiveRawArgs: string
  readonly toolCallId?: string | undefined
  readonly parsedInput?: Record<string, unknown> | undefined
}
export interface AuthorizeToolTargetDeps {
  readonly hooks: SessionHooksBridge
  readonly turnId: TurnId
  readonly activeTurnEndpoint: ChatEndpoint
  readonly fetchImpl: typeof fetch | undefined
  readonly signal: AbortSignal | undefined
  readonly cwd: string
  readonly homeDir: string | undefined
  readonly sessionId: SessionId
  readonly coordinatorMode: boolean
  readonly containerBinding: SessionContainerBinding | null
  readonly permissionMode: AgentPermissionMode
  readonly worktreeRoot: string | undefined
  readonly recentUserPrompt: string
  readonly roundDecisionEndpoint: DecisionEndpoint | undefined
  readonly decisionSettings: DecisionGateSettings
  readonly decisionStore: DecisionAuditStore
  readonly onApprovalRequest: StructuredToolApprovalHandler | undefined
  readonly onApprovalRequestEffect?:
    | ((
        request: import("./permissions.ts").ToolApprovalRequest
      ) => Effect.Effect<import("./permissions.ts").ToolApprovalResult>)
    | undefined
  readonly mailboxApprovalConfig: MailboxApprovalConfig | undefined
  readonly getTrustedSkills?: (() => ReadonlyArray<TrustedSkillProvenance>) | undefined
  readonly ttsrCoordinator?: TtsrCoordinator | undefined
  readonly round?: number | undefined
  readonly systemPrompt?: string | undefined
  readonly forceTtsrApprovalKeys?: ReadonlySet<string> | undefined
  readonly onTtsrTrigger?: ((event: PersistedTtsrTriggerEvent) => void) | undefined
  readonly toolPipeline?: ToolPipelineShape | undefined
  readonly provenanceMessages?: ReadonlyArray<ProvenanceTaggedMessageLike> | undefined
  readonly provenanceWindow?: TurnProvenanceWindow | undefined
  readonly verifySubagentOriginAgainstUserPrompt?:
    | ((info: {
        readonly sink: ProvenanceEscalationSink
        readonly toolName: string
        readonly rawArgs: string
        readonly immutableUserPrompt: string
      }) => boolean)
    | undefined
  readonly evaluateToolPermission: (
    toolName: string,
    opts: {
      readonly isReadOnly: boolean
      readonly rawArgs?: string | undefined
      readonly parsedInput?: unknown
    }
  ) => PermissionDecision
  readonly setPermissionMode: (mode: AgentPermissionMode) => void
  readonly addPermissionRule: (rule: PermissionRule) => void
  readonly removePermissionRule: (
    rule: Pick<PermissionRule, "toolName" | "behavior"> & {
      readonly pattern?: string | undefined
    }
  ) => boolean
  readonly addSessionAllowRule: (toolName: string, pattern?: string) => void
}
const MAX_ACTIVE_SESSION_HOOKS_BRIDGES = 64
const ACTIVE_SESSION_HOOKS_BRIDGES = new Map<string, SessionHooksBridge>()
function registerActiveHooksBridge(sessionId: string, bridge: SessionHooksBridge): void {
  if (!sessionId) return
  ACTIVE_SESSION_HOOKS_BRIDGES.delete(sessionId)
  ACTIVE_SESSION_HOOKS_BRIDGES.set(sessionId, bridge)
  while (ACTIVE_SESSION_HOOKS_BRIDGES.size > MAX_ACTIVE_SESSION_HOOKS_BRIDGES) {
    const oldest = ACTIVE_SESSION_HOOKS_BRIDGES.keys().next().value
    if (oldest === undefined) break
    ACTIVE_SESSION_HOOKS_BRIDGES.delete(oldest)
  }
}
export function getActiveSessionHooksBridge(
  sessionId: string | undefined
): SessionHooksBridge | undefined {
  if (!sessionId) return undefined
  return ACTIVE_SESSION_HOOKS_BRIDGES.get(sessionId)
}
export class SessionHooksBridge {
  private readonly hookRunner: HookRunner
  private readonly hookFetchImpl: typeof fetch | undefined
  private readonly hookLookupImpl: WebFetchDnsLookup | undefined
  private readonly agentId: AgentId
  private readonly getSessionId: () => SessionId
  private readonly getCwd: () => string
  private readonly getActiveTurnId: () => TurnId | undefined
  private readonly getEndpoint: () => ChatEndpoint
  private readonly getStats: () => {
    readonly turns: number
    readonly totalInputTokens: number
    readonly totalOutputTokens: number
  }
  private readonly forkBackgroundEffect: <A, E>(label: string, effect: Effect.Effect<A, E>) => void
  private readonly flushBackgroundEffects: () => Promise<void>
  private sessionStartHookFired = false
  private registeredSessionId: string | undefined
  constructor(deps: SessionHooksBridgeDeps) {
    this.hookRunner = deps.hookRunner
    this.hookFetchImpl = deps.hookFetchImpl
    this.hookLookupImpl = deps.hookLookupImpl
    this.agentId = deps.agentId
    this.getSessionId = deps.getSessionId
    this.getCwd = deps.getCwd
    this.getActiveTurnId = deps.getActiveTurnId
    this.getEndpoint = deps.getEndpoint
    this.getStats = deps.getStats
    this.forkBackgroundEffect = deps.forkBackgroundEffect
    this.flushBackgroundEffects = deps.flushBackgroundEffects
    this.syncSessionIdRegistration()
  }
  syncSessionIdRegistration(): void {
    const currentId = this.getSessionId()
    if (
      this.registeredSessionId &&
      this.registeredSessionId !== currentId &&
      ACTIVE_SESSION_HOOKS_BRIDGES.get(this.registeredSessionId) === this
    ) {
      ACTIVE_SESSION_HOOKS_BRIDGES.delete(this.registeredSessionId)
    }
    this.registeredSessionId = currentId
    if (currentId) {
      registerActiveHooksBridge(currentId, this)
    }
  }
  unregisterBridge(): void {
    if (
      this.registeredSessionId &&
      ACTIVE_SESSION_HOOKS_BRIDGES.get(this.registeredSessionId) === this
    ) {
      ACTIVE_SESSION_HOOKS_BRIDGES.delete(this.registeredSessionId)
    }
    const currentId = this.getSessionId()
    if (currentId && ACTIVE_SESSION_HOOKS_BRIDGES.get(currentId) === this) {
      ACTIVE_SESSION_HOOKS_BRIDGES.delete(currentId)
    }
    this.registeredSessionId = undefined
  }
  buildBaseFields(turnId?: TurnId) {
    const activeId = turnId ?? this.getActiveTurnId()
    return {
      sessionId: this.getSessionId(),
      cwd: this.getCwd(),
      timestamp: new Date().toISOString(),
      agentId: this.agentId,
      ...(activeId !== undefined ? { turnId: activeId } : {})
    } as const
  }
  getRunner(): HookRunner {
    return this.hookRunner
  }
  getSnapshot(): ReadonlyArray<HookDefinition> {
    return this.hookRunner.getSnapshot()
  }
  hasHooksForEvent(event: HookEventPayload["event"]): boolean {
    return this.hookRunner.hasHooksForEvent(event)
  }
  drainAsyncHookAttachment(): string | undefined {
    return this.hookRunner.drainAsyncHookAttachment()
  }
  dispatch(
    payload: HookEventPayload,
    overrides: HookDispatchOverrides = {}
  ): Effect.Effect<HookDispatchResult> {
    return this.hookRunner.dispatch(payload, {
      endpoint: overrides.endpoint ?? this.getEndpoint(),
      fetchImpl: overrides.fetchImpl ?? this.hookFetchImpl,
      lookupImpl: this.hookLookupImpl,
      signal: overrides.signal
    })
  }
  scheduleBackground(payload: HookEventPayload): void {
    if (!this.hookRunner.hasHooksForEvent(payload.event)) return
    this.forkBackgroundEffect(`PsionicEngine.Hooks.${payload.event}`, this.dispatch(payload))
  }
  scheduleConfigChange(
    setting: string,
    previousValue: string | undefined,
    nextValue: string | undefined,
    source = "session"
  ): void {
    this.scheduleBackground({
      ...this.buildBaseFields(),
      event: "ConfigChange",
      setting,
      ...(previousValue !== undefined ? { previousValue } : {}),
      ...(nextValue !== undefined ? { nextValue } : {}),
      source
    })
  }
  async flushPending(): Promise<void> {
    await this.flushBackgroundEffects()
  }
  reload(): HookReloadResult {
    const res = this.hookRunner.reload()
    this.scheduleConfigChange(
      "hooks",
      String(res.previousCount),
      String(res.nextCount),
      "reloadHooks"
    )
    return res
  }
  notifyConfigChange(input: {
    readonly setting: string
    readonly previousValue?: string | undefined
    readonly nextValue?: string | undefined
    readonly source?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly signal?: AbortSignal | undefined
  }): Effect.Effect<HookDispatchResult> {
    return this.dispatch(
      {
        ...this.buildBaseFields(),
        event: "ConfigChange",
        setting: input.setting,
        ...(input.previousValue !== undefined ? { previousValue: input.previousValue } : {}),
        ...(input.nextValue !== undefined ? { nextValue: input.nextValue } : {}),
        ...(input.source !== undefined ? { source: input.source } : {})
      },
      { fetchImpl: input.fetchImpl, signal: input.signal }
    )
  }
  endSession(
    reason?: string,
    options: {
      readonly fetchImpl?: typeof fetch | undefined
      readonly signal?: AbortSignal | undefined
    } = {}
  ): Effect.Effect<HookDispatchResult> {
    const sid = this.getSessionId()
    if (sid && ACTIVE_SESSION_HOOKS_BRIDGES.get(sid) === this) {
      ACTIVE_SESSION_HOOKS_BRIDGES.delete(sid)
    }
    const stats = this.getStats()
    return this.dispatch(
      {
        ...this.buildBaseFields(),
        event: "SessionEnd",
        ...(reason !== undefined ? { reason } : {}),
        turns: stats.turns,
        totalInputTokens: stats.totalInputTokens,
        totalOutputTokens: stats.totalOutputTokens
      },
      options
    )
  }
  scheduleSessionDispose(): void {
    this.unregisterBridge()
    const stats = this.getStats()
    this.scheduleBackground({
      ...this.buildBaseFields(),
      event: "SessionEnd",
      reason: "dispose",
      turns: stats.turns,
      totalInputTokens: stats.totalInputTokens,
      totalOutputTokens: stats.totalOutputTokens
    })
  }
  emitSessionStartIfNeeded(
    input: {
      readonly turnId: TurnId
      readonly mode: ExecutionMode
      readonly model: string
      readonly permissionMode: AgentPermissionMode
    },
    overrides: HookDispatchOverrides
  ): Effect.Effect<HookDispatchResult | undefined> {
    if (this.sessionStartHookFired) {
      return Effect.succeed(undefined)
    }
    this.sessionStartHookFired = true
    return this.dispatch(
      {
        ...this.buildBaseFields(input.turnId),
        event: "SessionStart",
        mode: input.mode,
        model: input.model,
        permissionMode: input.permissionMode,
        hookCount: this.hookRunner.getSnapshot().length
      },
      overrides
    )
  }
  emitUserPromptSubmit(
    input: { readonly turnId: TurnId; readonly prompt: string; readonly turn: number },
    overrides: HookDispatchOverrides
  ): Effect.Effect<HookDispatchResult> {
    return this.dispatch(
      {
        ...this.buildBaseFields(input.turnId),
        event: "UserPromptSubmit",
        prompt: input.prompt,
        turn: input.turn
      },
      overrides
    )
  }
  emitStop(
    input: {
      readonly turnId: TurnId
      readonly turn: number
      readonly text: string
      readonly stopHookActive: boolean
      readonly rounds: number
    },
    overrides: HookDispatchOverrides
  ): Effect.Effect<HookDispatchResult> {
    return this.dispatch(
      {
        ...this.buildBaseFields(input.turnId),
        event: "Stop",
        turn: input.turn,
        text: input.text,
        stopHookActive: input.stopHookActive,
        rounds: input.rounds
      },
      overrides
    )
  }
  emitPreCompact(
    input: {
      readonly turnId?: TurnId | undefined
      readonly kind: "manual" | "auto_compact" | "reactive_compact"
      readonly beforeMessages: number
      readonly beforeTokens: number
      readonly focus?: string | undefined
    },
    overrides: HookDispatchOverrides = {}
  ): Effect.Effect<HookDispatchResult> {
    return this.dispatch(
      {
        ...this.buildBaseFields(input.turnId),
        event: "PreCompact",
        kind: input.kind,
        beforeMessages: input.beforeMessages,
        beforeTokens: input.beforeTokens,
        ...(input.focus !== undefined ? { focus: input.focus } : {})
      },
      overrides
    )
  }
  emitPostCompact(
    input: {
      readonly turnId?: TurnId | undefined
      readonly kind: "manual" | "auto_compact" | "reactive_compact"
      readonly beforeMessages: number
      readonly afterMessages: number
      readonly beforeTokens: number
      readonly afterTokens: number
      readonly summary: string
    },
    overrides: HookDispatchOverrides = {}
  ): Effect.Effect<HookDispatchResult> {
    return this.dispatch(
      {
        ...this.buildBaseFields(input.turnId),
        event: "PostCompact",
        kind: input.kind,
        beforeMessages: input.beforeMessages,
        afterMessages: input.afterMessages,
        beforeTokens: input.beforeTokens,
        afterTokens: input.afterTokens,
        summary: input.summary
      },
      overrides
    )
  }
  emitPostToolUse(
    input: {
      readonly turnId: TurnId
      readonly toolName: string
      readonly toolCallId: string
      readonly rawArgs: string
      readonly toolInput: Record<string, unknown>
      readonly output: string
      readonly preview: string
      readonly mutated?: boolean | undefined
      readonly durationMs: number
    },
    overrides: HookDispatchOverrides
  ): Effect.Effect<HookDispatchResult> {
    return this.dispatch(
      {
        ...this.buildBaseFields(input.turnId),
        event: "PostToolUse",
        toolName: input.toolName,
        toolCallId: input.toolCallId,
        rawArgs: input.rawArgs,
        toolInput: input.toolInput,
        output: input.output,
        preview: input.preview,
        ok: true,
        ...(input.mutated !== undefined ? { mutated: input.mutated } : {}),
        durationMs: input.durationMs
      },
      overrides
    )
  }
  emitPostToolUseFailure(
    input: {
      readonly turnId: TurnId
      readonly toolName: string
      readonly toolCallId: string
      readonly rawArgs: string
      readonly toolInput?: Record<string, unknown> | undefined
      readonly error: string
      readonly preview: string
      readonly durationMs: number
    },
    overrides: HookDispatchOverrides
  ): Effect.Effect<HookDispatchResult> {
    return this.dispatch(
      {
        ...this.buildBaseFields(input.turnId),
        event: "PostToolUseFailure",
        toolName: input.toolName,
        toolCallId: input.toolCallId,
        rawArgs: input.rawArgs,
        ...(input.toolInput !== undefined ? { toolInput: input.toolInput } : {}),
        error: input.error,
        preview: input.preview,
        durationMs: input.durationMs
      },
      overrides
    )
  }
  emitPostToolBatch(
    input: {
      readonly turnId: TurnId
      readonly round: number
      readonly results: ReadonlyArray<{
        readonly toolName: string
        readonly toolCallId: string
        readonly ok: boolean
        readonly preview: string
        readonly mutated: boolean
        readonly durationMs: number
      }>
      readonly totalCount: number
      readonly failureCount: number
    },
    overrides: HookDispatchOverrides
  ): Effect.Effect<HookDispatchResult> {
    return this.dispatch(
      {
        ...this.buildBaseFields(input.turnId),
        event: "PostToolBatch",
        round: input.round,
        results: input.results,
        totalCount: input.totalCount,
        failureCount: input.failureCount
      },
      overrides
    )
  }
  emitSubagentStart(info: {
    readonly subagentId: string
    readonly subagentType: string
    readonly description: string
    readonly model: string
    readonly permissionMode: AgentPermissionMode
  }): Effect.Effect<void> {
    return this.dispatch({
      ...this.buildBaseFields(),
      event: "SubagentStart",
      subagentId: info.subagentId,
      subagentType: info.subagentType,
      description: info.description,
      model: info.model,
      permissionMode: info.permissionMode
    }).pipe(Effect.asVoid)
  }
  emitSubagentStop(info: {
    readonly subagentId: string
    readonly subagentType: string
    readonly status: string
    readonly ok: boolean
    readonly durationMs: number
    readonly toolCount: number
    readonly tokenCount: number
    readonly error?: string | undefined
  }): Effect.Effect<void> {
    return this.dispatch({
      ...this.buildBaseFields(),
      event: "SubagentStop",
      subagentId: info.subagentId,
      subagentType: info.subagentType,
      status: info.status,
      ok: info.ok,
      durationMs: info.durationMs,
      toolCount: info.toolCount,
      tokenCount: info.tokenCount,
      ...(info.error !== undefined ? { error: info.error } : {})
    }).pipe(Effect.asVoid)
  }
  scheduleInstructionsLoaded(
    files: ReadonlyArray<{
      readonly filePath: string
      readonly content: string
      readonly scope: string
    }>,
    turnId?: TurnId
  ): void {
    if (files.length === 0) return
    this.scheduleBackground({
      ...this.buildBaseFields(turnId),
      event: "InstructionsLoaded",
      files: files.map((f) => f.filePath),
      totalChars: files.reduce((sum, f) => sum + f.content.length, 0),
      scopes: [...new Set(files.map((f) => f.scope))]
    })
  }
  scheduleFileChanged(
    input: {
      readonly filePath: string
      readonly changeKind: "created" | "modified"
      readonly source: string
    },
    turnId?: TurnId
  ): void {
    this.scheduleBackground({
      ...this.buildBaseFields(turnId),
      event: "FileChanged",
      filePath: input.filePath,
      changeKind: input.changeKind,
      source: input.source
    })
  }
  scheduleCwdChanged(previousCwd: string, nextCwd: string, source: "bash" | "worktree"): void {
    if (previousCwd === nextCwd) return
    this.scheduleBackground({
      ...this.buildBaseFields(),
      event: "CwdChanged",
      previousCwd,
      nextCwd,
      source
    })
  }
  scheduleWorktreeCreate(worktree: {
    readonly worktreePath: string
    readonly repoRoot: string
    readonly branchName?: string | undefined
    readonly baseHead?: string | undefined
    readonly name?: string | undefined
  }): void {
    this.scheduleBackground({
      ...this.buildBaseFields(),
      event: "WorktreeCreate",
      worktreePath: worktree.worktreePath,
      repoRoot: worktree.repoRoot,
      ...(worktree.branchName !== undefined ? { branch: worktree.branchName } : {}),
      ...(worktree.baseHead ? { headSha: worktree.baseHead } : {}),
      ...(worktree.name ? { name: worktree.name } : {})
    })
  }
  scheduleWorktreeRemove(info: {
    readonly worktree: {
      readonly worktreePath: string
      readonly repoRoot: string
      readonly branchName?: string | undefined
    }
    readonly keptChanges: boolean
    readonly removed: boolean
  }): void {
    this.scheduleBackground({
      ...this.buildBaseFields(),
      event: "WorktreeRemove",
      worktreePath: info.worktree.worktreePath,
      repoRoot: info.worktree.repoRoot,
      ...(info.worktree.branchName !== undefined ? { branch: info.worktree.branchName } : {}),
      keptChanges: info.keptChanges,
      removed: info.removed
    })
  }
  scheduleTaskCreated(task: {
    readonly id: string
    readonly subject: string
    readonly owner?: string | undefined
  }): void {
    this.scheduleBackground({
      ...this.buildBaseFields(),
      event: "TaskCreated",
      taskId: task.id,
      taskKind: "task_dag",
      label: task.subject,
      ...(task.owner !== undefined ? { ownerAgentId: task.owner } : {})
    })
  }
  scheduleTaskCompleted(task: {
    readonly id: string
    readonly subject: string
    readonly createdAt: string
    readonly updatedAt: string
  }): void {
    const createdMs = Date.parse(task.createdAt)
    const updatedMs = Date.parse(task.updatedAt)
    const durationMs =
      Number.isFinite(createdMs) && Number.isFinite(updatedMs)
        ? Math.max(0, updatedMs - createdMs)
        : 0
    this.scheduleBackground({
      ...this.buildBaseFields(),
      event: "TaskCompleted",
      taskId: task.id,
      taskKind: "task_dag",
      label: task.subject,
      status: "completed",
      durationMs
    })
  }
  emitPreSkillShellCommand(
    input: {
      readonly turnId?: TurnId | undefined
      readonly skillName: string
      readonly skillPath: string
      readonly skillSource?: string | undefined
      readonly command: string
    },
    overrides: HookDispatchOverrides = {}
  ): Effect.Effect<HookDispatchResult> {
    return this.dispatch(
      {
        ...this.buildBaseFields(input.turnId),
        event: "PreSkillShellCommand",
        skillName: input.skillName,
        skillPath: input.skillPath,
        ...(input.skillSource !== undefined ? { skillSource: input.skillSource } : {}),
        command: input.command
      },
      overrides
    )
  }
  emitInterrupt(
    input: {
      readonly turnId?: TurnId | undefined
      readonly turn?: number | undefined
      readonly round?: number | undefined
      readonly reason: string
      readonly source: HookInterruptSource
    },
    overrides: HookDispatchOverrides = {}
  ): Effect.Effect<HookDispatchResult> {
    return this.dispatch(
      {
        ...this.buildBaseFields(input.turnId),
        event: "Interrupt",
        ...(input.turn !== undefined ? { turn: input.turn } : {}),
        ...(input.round !== undefined ? { round: input.round } : {}),
        reason: input.reason,
        source: input.source
      },
      overrides
    )
  }
  scheduleInterrupt(input: {
    readonly turnId?: TurnId | undefined
    readonly turn?: number | undefined
    readonly round?: number | undefined
    readonly reason: string
    readonly source: HookInterruptSource
  }): void {
    this.scheduleBackground({
      ...this.buildBaseFields(input.turnId),
      event: "Interrupt",
      ...(input.turn !== undefined ? { turn: input.turn } : {}),
      ...(input.round !== undefined ? { round: input.round } : {}),
      reason: input.reason,
      source: input.source
    })
  }
}
const CANONICAL_TOOL_FLAG_NAMES: Readonly<Record<string, string>> = {
  bash: "Bash",
  read: "Read",
  edit: "Edit",
  write: "Write",
  glob: "Glob",
  grep: "Grep",
  webfetch: "WebFetch",
  websearch: "WebSearch"
}

export function suggestHeadlessAllowPattern(toolName: string, rawArgs: string): string {
  const lower = toolName.trim().toLowerCase()
  if (lower === "bash") {
    let cmd = ""
    try {
      const parsed: unknown = JSON.parse(rawArgs)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const rawCmd = (parsed as Record<string, unknown>)["command"]
        if (typeof rawCmd === "string") cmd = rawCmd.trim()
      }
    } catch {
      cmd = rawArgs.trim()
    }
    if (cmd.length > 0) {
      const tokens = cmd.split(/\s+/).filter((t) => t.length > 0)
      const executable = tokens.find((t) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t))
      if (executable && /^[a-zA-Z0-9_./-]+$/.test(executable)) {
        const base = executable.includes("/") ? executable.split("/").pop() || executable : executable
        if (base.length > 0) {
          return `Bash(${base}:*)`
        }
      }
    }
    return "Bash"
  }
  return CANONICAL_TOOL_FLAG_NAMES[lower] ?? toolName
}

export function formatNonInteractiveApprovalDenial(input: {
  readonly toolName: string
  readonly summary: string
  readonly rawArgs: string
  readonly reason: string
  readonly worktreeSafe: boolean
}): string {
  if (!input.worktreeSafe) {
    return `Blocked '${input.toolName}(${input.summary})': ${input.reason}. This session is non-interactive; pass --add-dir <dir> to allow access outside the workspace.`
  }
  const pattern = suggestHeadlessAllowPattern(input.toolName, input.rawArgs)
  return (
    `Blocked '${input.toolName}(${input.summary})': explicit user approval is required (${input.reason}), ` +
    `but this session is non-interactive. Permit it in headless mode with --allowedTools '${pattern}' ` +
    `(or add "${pattern}" to permissions.allow in settings, or configure --permission-prompt-tool <mcp-tool>).`
  )
}

export function authorizeToolTarget(
  target: AuthorizeToolTargetInput,
  callToolContext: WorkspaceToolContext,
  deps: AuthorizeToolTargetDeps
): Effect.Effect<ToolAuthorizationOutcome> {
  return Effect.gen(function* () {
    let currentRawArgs = target.effectiveRawArgs
    let currentSummary = target.effectiveSummary
    let currentInput = target.parsedInput
    if (currentInput === undefined) {
      const parsed = parseJsonArgsStrict(currentRawArgs)
      if (!parsed.ok) {
        return {
          allowed: false as const,
          preview: "invalid arguments",
          content: `Invalid arguments for '${target.effectiveName}': ${parsed.error}`,
          effectiveRawArgs: currentRawArgs
        }
      }
      currentInput = parsed.value
      const validationResult = validateToolInputStrict(
        target.effectiveTool,
        currentInput,
        callToolContext
      )
      if (!validationResult.ok) {
        return {
          allowed: false as const,
          preview: "invalid arguments",
          content: validationResult.error,
          effectiveRawArgs: currentRawArgs,
          parsedInput: currentInput
        }
      }
    }
    if (deps.coordinatorMode) {
      const coordCheck = isToolAllowedInCoordinatorMode(target.effectiveTool)
      if (!coordCheck.allowed) {
        return {
          allowed: false as const,
          preview: "blocked (coordinator mode)",
          content:
            coordCheck.reason ??
            `Blocked '${target.effectiveName}' because Coordinator Mode prohibits direct mutations. Delegate via \`agent\` or \`send_message\`.`,
          effectiveRawArgs: currentRawArgs,
          parsedInput: currentInput
        }
      }
    }
    const hookOverrides: HookDispatchOverrides = {
      endpoint: deps.activeTurnEndpoint,
      fetchImpl: deps.fetchImpl,
      signal: deps.signal
    }
    const preHookRes = yield* deps.hooks.dispatch(
      {
        ...deps.hooks.buildBaseFields(deps.turnId),
        event: "PreToolUse",
        toolName: target.effectiveName,
        ...(target.toolCallId !== undefined ? { toolCallId: target.toolCallId } : {}),
        rawArgs: currentRawArgs,
        toolInput: currentInput
      },
      hookOverrides
    )
    if (preHookRes.composed.updatedInput !== undefined) {
      const rewrittenInput = preHookRes.composed.updatedInput
      const rewrittenRawArgs = JSON.stringify(rewrittenInput)
      const reval = validateToolInputStrict(target.effectiveTool, rewrittenInput, callToolContext)
      if (!reval.ok) {
        return {
          allowed: false as const,
          validationFailed: true as const,
          preview: "invalid arguments (hook)",
          content: `Invalid rewritten arguments from PreToolUse hook for '${target.effectiveName}': ${reval.error}`,
          effectiveRawArgs: rewrittenRawArgs,
          parsedInput: rewrittenInput
        }
      }
      currentInput = rewrittenInput
      currentRawArgs = rewrittenRawArgs
      currentSummary = target.effectiveTool.summarizeArgs(currentRawArgs)
      if (deps.ttsrCoordinator) {
        const postRewriteTtsr = deps.ttsrCoordinator.evaluateToolCalls({
          cwd: deps.cwd,
          worktreeRoot: deps.worktreeRoot,
          systemPrompt: deps.systemPrompt,
          userPrompt: deps.recentUserPrompt,
          round: deps.round ?? 0,
          calls: [
            { toolName: target.effectiveName, rawArgs: currentRawArgs, parsedInput: currentInput }
          ]
        })
        if (postRewriteTtsr.kind === "interrupt_and_retry") {
          deps.onTtsrTrigger?.(postRewriteTtsr.triggerEvent)
          return {
            allowed: false as const,
            preview: `blocked by TTSR (${postRewriteTtsr.ruleId})`,
            content: postRewriteTtsr.reminderBlock,
            effectiveRawArgs: currentRawArgs,
            parsedInput: currentInput
          }
        }
      }
    }
    const inputReadOnly = target.effectiveTool.isReadOnly(currentInput)
    const modeCheckReadOnly =
      inputReadOnly ||
      target.effectiveName === AGENT_TOOL_NAME ||
      target.effectiveName === SEND_MESSAGE_TOOL_NAME ||
      target.effectiveName === EXECUTE_BATCH_TOOL_NAME ||
      target.effectiveName === WORKFLOW_TOOL_NAME
    const rawPermDecision = deps.evaluateToolPermission(target.effectiveName, {
      isReadOnly: modeCheckReadOnly,
      rawArgs: currentRawArgs,
      parsedInput: currentInput
    })
    const taintGateFn =
      deps.toolPipeline?.evaluateProvenanceTaintGate ?? evaluateProvenanceTaintGate
    const taintVerdict =
      deps.containerBinding === null &&
      (deps.provenanceMessages !== undefined || deps.provenanceWindow !== undefined)
        ? taintGateFn({
            toolName: target.effectiveName,
            rawArgs: currentRawArgs,
            cwd: deps.cwd,
            permissionMode: deps.permissionMode,
            ...(deps.provenanceMessages !== undefined ? { messages: deps.provenanceMessages } : {}),
            ...(deps.provenanceWindow !== undefined
              ? { provenanceWindow: deps.provenanceWindow }
              : {}),
            ...(deps.verifySubagentOriginAgainstUserPrompt !== undefined
              ? {
                  verifySubagentOriginAgainstUserPrompt: deps.verifySubagentOriginAgainstUserPrompt
                }
              : {})
          })
        : ({ escalated: false, behavior: "allow", tainted: false } as const)
    const ttsrEscalatedPermDecision: PermissionDecision =
      rawPermDecision.behavior === "allow" &&
      deps.onApprovalRequest !== undefined &&
      (deps.forceTtsrApprovalKeys?.has(`${target.effectiveName}:${currentRawArgs}`) ||
        deps.forceTtsrApprovalKeys?.has(`${target.effectiveName}:${target.effectiveRawArgs}`))
        ? {
            behavior: "ask",
            reason: {
              _tag: "SafetyCheck",
              check: `Explicit user-requested '${target.effectiveName}' requires confirmation`
            }
          }
        : rawPermDecision
    const permDecision: PermissionDecision =
      taintVerdict.escalated && ttsrEscalatedPermDecision.behavior !== "deny"
        ? {
            behavior: taintVerdict.behavior,
            reason: PermissionDecisionReason.cases.SafetyCheck.make({ check: taintVerdict.reason })
          }
        : ttsrEscalatedPermDecision
    const isMutatingCall = isMutatingToolName(target.effectiveName, inputReadOnly)
    const safetyDecision =
      permDecision.behavior === "deny" ||
      !isMutatingCall ||
      deps.containerBinding !== null ||
      deps.permissionMode === "bypassPermissions" ||
      deps.permissionMode === "plan"
        ? { action: "allow" as const, reason: "permission allowed" }
        : yield* evaluateToolSafetyDecision(
            deps.roundDecisionEndpoint,
            {
              cwd: deps.cwd,
              permissionMode: deps.permissionMode,
              toolName: target.effectiveName,
              summary: currentSummary,
              rawArgs: currentRawArgs,
              recentUserPrompt: deps.recentUserPrompt
            },
            deps.decisionSettings,
            deps.decisionStore
          )
    const worktreeCheck =
      isMutatingCall && deps.worktreeRoot !== undefined
        ? checkWorktreeToolConfinement({
            toolName: target.effectiveName,
            rawArgs: currentRawArgs,
            worktreeRoot: deps.worktreeRoot,
            readOnlyMode: false
          })
        : { safe: true as const }
    const allowedByExplicitRule =
      permDecision.behavior === "allow" &&
      (permDecision.reason._tag === "Rule" || permDecision.reason._tag === "SubcommandResults")
    const effectiveSafetyAction =
      allowedByExplicitRule && safetyDecision.action === "prompt_user"
        ? ("allow" as const)
        : safetyDecision.action
    const arbitrated = arbitratePreToolDecision({
      permissionDecision: permDecision,
      safetyAction: effectiveSafetyAction,
      safetyReason: safetyDecision.reason,
      worktreeSafe: worktreeCheck.safe,
      worktreeReason: worktreeCheck.safe ? undefined : worktreeCheck.reason,
      hookDecision: preHookRes.composed
    })
    const emitPermissionDenied = (reason: string) =>
      deps.hooks.dispatch(
        {
          ...deps.hooks.buildBaseFields(deps.turnId),
          event: "PermissionDenied",
          toolName: target.effectiveName,
          rawArgs: currentRawArgs,
          toolInput: currentInput!,
          permissionMode: deps.permissionMode,
          reason
        },
        hookOverrides
      )
    if (arbitrated.behavior === "deny") {
      let denyContent: string
      if (arbitrated.reason._tag === "Mode" && arbitrated.reason.mode === "dontAsk") {
        denyContent = `Blocked '${target.effectiveName}' because Psionic Code is in non-interactive dontAsk mode and no explicit allow rule matched.`
      } else if (arbitrated.reason._tag === "Rule") {
        const r = arbitrated.reason.rule
        const patLabel = r.pattern ? ` matching '${r.pattern}'` : ""
        denyContent = `Blocked '${target.effectiveName}' by ${r.source} deny rule (${r.toolName}${patLabel}).`
      } else if (arbitrated.reason._tag === "SafetyCheck") {
        denyContent = `${arbitrated.detail} Do not execute this command without explicit user approval.`
      } else if (arbitrated.reason._tag === "Hook") {
        denyContent = `Blocked '${target.effectiveName}' by PreToolUse hook (${arbitrated.reason.hookName}): ${arbitrated.detail}`
      } else {
        denyContent = `Blocked '${target.effectiveName}' by active permission policy.`
      }
      yield* emitPermissionDenied(denyContent)
      return {
        allowed: false as const,
        preview: arbitrated.preview,
        content: denyContent,
        effectiveRawArgs: currentRawArgs,
        parsedInput: currentInput
      }
    }
    if (arbitrated.behavior === "defer") {
      return {
        allowed: false as const,
        deferred: true as const,
        preview: "deferred by hook",
        content: `Deferred '${target.effectiveName}(${currentSummary})' by PreToolUse hook (${arbitrated.hookName}): ${arbitrated.detail}`,
        effectiveRawArgs: currentRawArgs,
        parsedInput: currentInput
      }
    }
    let approvalFeedbackForModel: string | undefined
    if (arbitrated.behavior === "ask") {
      const approvalReason = arbitrated.detail
      const permReqHook = yield* deps.hooks.dispatch(
        {
          ...deps.hooks.buildBaseFields(deps.turnId),
          event: "PermissionRequest",
          toolName: target.effectiveName,
          rawArgs: currentRawArgs,
          toolInput: currentInput,
          permissionMode: deps.permissionMode,
          reason: approvalReason
        },
        hookOverrides
      )
      if (permReqHook.composed.decision === "deny" || !permReqHook.composed.continue) {
        const denyContent =
          permReqHook.composed.reason ??
          `Blocked '${target.effectiveName}' by PermissionRequest hook.`
        yield* emitPermissionDenied(denyContent)
        return {
          allowed: false as const,
          preview: "blocked (hook)",
          content: denyContent,
          effectiveRawArgs: currentRawArgs,
          parsedInput: currentInput
        }
      }
      const isModeOnlyAsk =
        arbitrated.reason._tag === "Mode" && worktreeCheck.safe && safetyDecision.action === "allow"
      if (permReqHook.composed.decision === "allow" && isModeOnlyAsk) {
        return {
          allowed: true as const,
          effectiveRawArgs: currentRawArgs,
          effectiveSummary: currentSummary,
          parsedInput: currentInput,
          ...(preHookRes.composed.additionalContext !== undefined
            ? { additionalContext: preHookRes.composed.additionalContext }
            : {})
        }
      }
      const approvalRequestEffect = deps.onApprovalRequestEffect
      const approvalRequest =
        deps.onApprovalRequest ??
        (deps.mailboxApprovalConfig
          ? createWorkerApprovalHandler({
              workerId: deps.mailboxApprovalConfig.workerId,
              workerName: deps.mailboxApprovalConfig.workerName,
              workerSessionId: deps.sessionId,
              leaderId: deps.mailboxApprovalConfig.leaderId,
              teamId: deps.mailboxApprovalConfig.teamId,
              mailbox: new TeamMailboxStore({
                teamsDir: deps.mailboxApprovalConfig.teamsDir,
                homeDir: deps.mailboxApprovalConfig.homeDir
              }),
              enableMailboxFallback: true,
              mailboxTimeoutMs: deps.mailboxApprovalConfig.timeoutMs,
              mailboxPollIntervalMs: deps.mailboxApprovalConfig.pollIntervalMs,
              signal: deps.signal
            })
          : undefined)
      if (!approvalRequestEffect && !approvalRequest) {
        const previewLabel = !worktreeCheck.safe
          ? "blocked (worktree confinement)"
          : "denied (non-interactive)"
        const denyContent = formatNonInteractiveApprovalDenial({
          toolName: target.effectiveName,
          summary: currentSummary,
          rawArgs: currentRawArgs,
          reason: approvalReason,
          worktreeSafe: worktreeCheck.safe
        })
        yield* emitPermissionDenied(denyContent)
        return {
          allowed: false as const,
          preview: previewLabel,
          content: denyContent,
          effectiveRawArgs: currentRawArgs,
          parsedInput: currentInput
        }
      }
      const approvalPayload = withTrustedSkillApprovalProvenance(
        {
          toolName: target.effectiveName,
          summary: currentSummary,
          rawArgs: currentRawArgs,
          reason: approvalReason
        },
        { cwd: deps.cwd, homeDir: deps.homeDir, trustedSkills: deps.getTrustedSkills?.() ?? [] }
      )
      const rawDecision = approvalRequestEffect
        ? yield* approvalRequestEffect(approvalPayload)
        : yield* Effect.promise(() => approvalRequest!(approvalPayload))
      const decision = normalizeToolApprovalDecision(rawDecision)
      approvalFeedbackForModel = formatApprovalFeedbackForModel(decision, target.effectiveName)
      if (decision.switchToMode) {
        deps.setPermissionMode(decision.switchToMode)
      }
      let appliedExplicitAllowRule = false
      for (const update of decision.permissionUpdates ?? []) {
        if (update.action === "setMode" && update.mode) {
          deps.setPermissionMode(update.mode)
        } else if (update.action === "addRule" && update.rule) {
          deps.addPermissionRule(update.rule)
          if (update.rule.behavior === "allow") {
            appliedExplicitAllowRule = true
          }
          if (update.scope && update.scope !== "session") {
            try {
              persistPermissionRuleToSettings({
                cwd: deps.cwd,
                homeDir: deps.homeDir,
                scope: update.scope,
                rule: update.rule
              })
            } catch {}
          }
        } else if (update.action === "removeRule" && update.rule) {
          deps.removePermissionRule(update.rule)
        }
      }
      if (decision.kind !== "deny" && decision.updatedInput !== undefined) {
        const amendedInput = { ...decision.updatedInput }
        const reval = validateToolInputStrict(target.effectiveTool, amendedInput, callToolContext)
        if (reval.ok) {
          currentInput = amendedInput
          currentRawArgs = JSON.stringify(amendedInput)
          currentSummary = target.effectiveTool.summarizeArgs(currentRawArgs)
        }
      }
      const isExplicitAskRule =
        permDecision.reason._tag === "Rule" && permDecision.reason.rule.behavior === "ask"
      if (
        decision.kind === "allow-session" &&
        !appliedExplicitAllowRule &&
        worktreeCheck.safe &&
        !isExplicitAskRule &&
        !taintVerdict.escalated
      ) {
        deps.addSessionAllowRule(target.effectiveName)
      } else if (decision.kind === "deny") {
        const denyContent = approvalFeedbackForModel
          ? `User denied execution of '${target.effectiveName}(${currentSummary})'.\n${approvalFeedbackForModel}\nAdjust your approach according to the user's feedback.`
          : `User denied execution of '${target.effectiveName}(${currentSummary})'. Do not retry this call unless asked.`
        yield* emitPermissionDenied(denyContent)
        return {
          allowed: false as const,
          preview: approvalFeedbackForModel ? "denied with feedback" : "denied by user",
          content: denyContent,
          effectiveRawArgs: currentRawArgs,
          parsedInput: currentInput
        }
      }
    }
    return {
      allowed: true as const,
      effectiveRawArgs: currentRawArgs,
      effectiveSummary: currentSummary,
      parsedInput: currentInput,
      ...(preHookRes.composed.additionalContext !== undefined
        ? { additionalContext: preHookRes.composed.additionalContext }
        : {}),
      ...(approvalFeedbackForModel !== undefined
        ? { approvalFeedback: approvalFeedbackForModel }
        : {})
    }
  })
}
export function invokeAuditedInnerToolDirect(
  tool: WorkspaceTool,
  rawArgs: string,
  context: WorkspaceToolContext,
  deps: {
    readonly coordinatorMode: boolean
    readonly containerBinding: SessionContainerBinding | null
    readonly permissionMode: AgentPermissionMode
    readonly cwd: string
    readonly worktreeRoot: string | undefined
    readonly lastDecisionEndpoint: DecisionEndpoint | undefined
    readonly decisionSettings: DecisionGateSettings
    readonly decisionStore: DecisionAuditStore
    readonly evaluateToolPermission: (
      toolName: string,
      opts: {
        readonly isReadOnly: boolean
        readonly rawArgs?: string | undefined
        readonly parsedInput?: unknown
      }
    ) => PermissionDecision
  }
): Effect.Effect<{
  readonly ok: boolean
  readonly content: string
  readonly preview: string
  readonly mutated?: boolean | undefined
  readonly rawOutput?: string | undefined
}> {
  return Effect.gen(function* () {
    const summary = tool.summarizeArgs(rawArgs)
    const parsed = parseJsonArgsStrict(rawArgs)
    if (!parsed.ok) {
      return {
        ok: false,
        preview: "invalid arguments",
        content: `Invalid arguments for '${tool.name}': ${parsed.error}`
      }
    }
    const parsedInput = parsed.value
    const validation = tool.validateInput
      ? tool.validateInput(parsedInput, context)
      : validateToolParameters(tool.parameters, parsedInput)
    if (!validation.ok) {
      return { ok: false, preview: "invalid arguments", content: validation.error }
    }
    if (deps.coordinatorMode) {
      const coordCheck = isToolAllowedInCoordinatorMode(tool)
      if (!coordCheck.allowed) {
        return {
          ok: false,
          preview: "blocked (coordinator mode)",
          content:
            coordCheck.reason ??
            `Blocked '${tool.name}' because Coordinator Mode prohibits direct mutations. Delegate via \`agent\` or \`send_message\`.`
        }
      }
    }
    const inputReadOnly = tool.isReadOnly(parsedInput)
    const permDecision = deps.evaluateToolPermission(tool.name, {
      isReadOnly: inputReadOnly,
      rawArgs,
      parsedInput
    })
    if (permDecision.behavior === "deny") {
      return {
        ok: false,
        preview: "blocked (deny rule)",
        content: `Blocked '${tool.name}' by active permission policy.`
      }
    }
    const isMutating = isMutatingToolName(tool.name, inputReadOnly)
    if (isMutating) {
      const safetyDecision =
        deps.containerBinding !== null || deps.permissionMode === "bypassPermissions"
          ? { action: "allow" as const, reason: "permission allowed" }
          : yield* evaluateToolSafetyDecision(
              deps.lastDecisionEndpoint,
              {
                cwd: deps.cwd,
                permissionMode: deps.permissionMode,
                toolName: tool.name,
                summary,
                rawArgs,
                recentUserPrompt: ""
              },
              deps.decisionSettings,
              deps.decisionStore
            )
      if (safetyDecision.action === "block") {
        return {
          ok: false,
          preview: "blocked (decision gate)",
          content: `${safetyDecision.reason} Do not execute this command without explicit user approval.`
        }
      }
      const worktreeCheck =
        deps.worktreeRoot !== undefined
          ? checkWorktreeToolConfinement({
              toolName: tool.name,
              rawArgs,
              worktreeRoot: deps.worktreeRoot,
              readOnlyMode: false
            })
          : { safe: true as const }
      const allowedByExplicitRule =
        permDecision.behavior === "allow" &&
        (permDecision.reason._tag === "Rule" || permDecision.reason._tag === "SubcommandResults")
      const effectiveSafetyAction =
        allowedByExplicitRule && safetyDecision.action === "prompt_user"
          ? ("allow" as const)
          : safetyDecision.action
      const needsApproval =
        !worktreeCheck.safe ||
        permDecision.behavior === "ask" ||
        effectiveSafetyAction === "prompt_user"
      if (needsApproval) {
        const reason = !worktreeCheck.safe
          ? (worktreeCheck.reason ?? "worktree confinement violation")
          : permDecision.behavior === "ask"
            ? permDecision.reason._tag === "SafetyCheck"
              ? permDecision.reason.check
              : `permission mode '${deps.permissionMode}' requires approval`
            : safetyDecision.reason
        return {
          ok: false,
          preview: !worktreeCheck.safe
            ? "blocked (worktree confinement)"
            : "denied (non-interactive)",
          content: formatNonInteractiveApprovalDenial({
            toolName: tool.name,
            summary,
            rawArgs,
            reason,
            worktreeSafe: worktreeCheck.safe
          })
        }
      }
    }
    return yield* tool.executeRaw(rawArgs, context)
  })
}
export function evaluateSessionToolPermission(deps: {
  readonly toolName: string
  readonly isReadOnly: boolean
  readonly rawArgs?: string | undefined
  readonly parsedInput?: unknown
  readonly permissionMode: AgentPermissionMode
  readonly cwd: string
  readonly sessionBashCwd: string
  readonly additionalDirs: ReadonlyArray<string>
  readonly containerBinding: SessionContainerBinding | null
  readonly permissionRules: ReadonlyArray<PermissionRule>
  readonly trustedSkills?: ReadonlyArray<TrustedSkillProvenance> | undefined
  readonly fiveTierPolicy?:
    | import("./permissions.ts").EvaluateAgentToolPermissionOptions["fiveTierPolicy"]
    | undefined
}): PermissionDecision {
  const mode = toContractPermissionMode(deps.permissionMode)
  const decision = evaluateAgentToolPermission({
    toolName: deps.toolName,
    isReadOnly: deps.isReadOnly,
    mode: deps.permissionMode,
    rules: deps.permissionRules,
    rawArgs: deps.rawArgs,
    input: deps.parsedInput,
    ...(deps.fiveTierPolicy ? { fiveTierPolicy: deps.fiveTierPolicy } : {}),
    ...(deps.containerBinding === null
      ? {
          cwd: deps.sessionBashCwd,
          additionalDirs: deps.additionalDirs,
          confineWorkspace: process.env["OA_AGENT_CONFINE_CWD"] === "1"
        }
      : {
          allowHostProtectedMaintenance: true
        }),
    ...(deps.trustedSkills && deps.trustedSkills.length > 0
      ? { trustedSkills: deps.trustedSkills }
      : {})
  })
  if (
    deps.containerBinding === null &&
    deps.toolName.trim().toLowerCase() === "bash" &&
    mode !== "bypassPermissions" &&
    decision.reason._tag === "Mode"
  ) {
    let cmd: string | undefined
    if (
      deps.parsedInput &&
      typeof deps.parsedInput === "object" &&
      typeof (deps.parsedInput as { readonly command?: unknown }).command === "string"
    ) {
      cmd = (deps.parsedInput as { readonly command: string }).command
    } else if (deps.rawArgs) {
      try {
        const parsed = JSON.parse(deps.rawArgs) as { readonly command?: unknown }
        if (typeof parsed?.command === "string") cmd = parsed.command
      } catch {}
    }
    if (cmd && cmd.trim().length > 0) {
      const recovery = checkShellDeletionRecoverability(cmd, deps.sessionBashCwd)
      if (recovery.unrecoverableFiles.length > 0 && recovery.summaryReason) {
        if (mode === "dontAsk") {
          return {
            behavior: "deny",
            reason: PermissionDecisionReason.cases.SafetyCheck.make({
              check: recovery.summaryReason
            })
          }
        }
        return {
          behavior: "ask",
          reason: PermissionDecisionReason.cases.SafetyCheck.make({ check: recovery.summaryReason })
        }
      }
    }
  }
  return decision
}
