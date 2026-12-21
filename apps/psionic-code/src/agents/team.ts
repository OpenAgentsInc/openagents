/**
 * Layer 2 — Implicit per-session team manager, persistent multi-turn teammates,
 * sidechain transcript resume/rehydration, leader permission bubbling, and
 * Coordinator Mode helpers for Psionic Code (#14766).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import type { SessionRunnerShape } from "@openagentsinc/agent/psionic-engine/SessionRunner.ts"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Stream from "effect/Stream"
import { enforcePermissionFloor, type ToolApprovalHandler } from "../chat/permissions.ts"
import { ChatTurnEvent, DEFAULT_REASONING_EFFORT, type ChatMessage } from "../chat/provider.ts"
import {
  buildSubagentSystemPrompt,
  resolveSubagentEndpoint,
  resolveSubagentReasoningEffort,
  selectSubagentTools,
  type SubagentRecord,
  type SubagentSessionLike,
  type SubagentType
} from "../chat/subagent.ts"
import {
  createSubagentSidechainTranscript,
  openExistingSessionTranscript,
  parseSessionFile,
  resolveSessionsDir
} from "../chat/transcript.ts"
import {
  createIsolatedWorktree,
  finalizeIsolatedWorktree,
  type IsolatedWorktreeFinalizeResult,
  type IsolatedWorktreeHandle
} from "../chat/worktreeIsolation.ts"
import { makeAgentId, type AgentId, type SessionId } from "../contracts/ids.ts"
import {
  TeamMailboxStore,
  type AgentDirectoryStatus,
  type MailboxMessage,
  type RegisteredAgentEntry
} from "./mailbox.ts"
import {
  appendBoundedTeammateMessage,
  buildPsionicCoordinatorSystemPrompt,
  createWorkerApprovalHandler,
  isToolAllowedInCoordinatorMode,
  LIST_AGENTS_TOOL_NAME,
  MAX_TEAMMATE_REPLY_CHARS,
  readSidechainMetaFile,
  sanitizeTeammateId,
  SEND_MESSAGE_TOOL_NAME,
  TEAMMATE_MESSAGES_UI_CAP,
  toSubagentType,
  type ImplicitTeamManagerDeps,
  type ListedAgentInfo,
  type SpawnTeammateInput,
  type TeammateRecord,
  type TeammateStatus,
  type TeammateTurnHooks,
  type TeammateTurnResult,
  type TeammateUiMessage,
  type TeamSendMessageInput,
  type TeamSendMessageResult,
  type WorkerApprovalHandlerOptions
} from "./teamHelpers.ts"

export {
  appendBoundedTeammateMessage,
  buildPsionicCoordinatorSystemPrompt,
  createWorkerApprovalHandler,
  isToolAllowedInCoordinatorMode,
  LIST_AGENTS_TOOL_NAME,
  SEND_MESSAGE_TOOL_NAME,
  TEAMMATE_MESSAGES_UI_CAP,
  type ImplicitTeamManagerDeps,
  type ListedAgentInfo,
  type SpawnTeammateInput,
  type TeammateRecord,
  type TeammateStatus,
  type TeammateTurnHooks,
  type TeammateTurnResult,
  type TeammateUiMessage,
  type TeamSendMessageInput,
  type TeamSendMessageResult,
  type WorkerApprovalHandlerOptions
}
export class ImplicitTeamManager {
  readonly teamId: string
  readonly sessionId: SessionId
  readonly leaderId: AgentId
  readonly mailbox: TeamMailboxStore
  private readonly deps: ImplicitTeamManagerDeps
  private readonly teammates = new Map<AgentId, TeammateRecord>()
  private readonly recordedSubagentIds = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private teammateSeq = 0
  private leaderRegistered = false
  private disposed = false
  constructor(deps: ImplicitTeamManagerDeps) {
    this.deps = deps
    this.sessionId = deps.sessionId
    this.teamId = deps.teamId?.trim() || deps.sessionId
    this.leaderId = deps.leaderId
    this.mailbox = new TeamMailboxStore({
      homeDir: deps.homeDir ?? deps.getHomeDir?.(),
      teamsDir: deps.teamsDir,
      aliveCheck: deps.aliveCheck
    })
    if (deps.autoRegisterLeader === true) {
      this.ensureLeaderRegisteredSync()
    }
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private notify(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }
  ensureLeaderRegisteredSync(): void {
    if (this.leaderRegistered || this.disposed) return
    this.leaderRegistered = true
    try {
      this.mailbox.registerAgentSync({
        agentId: this.leaderId,
        sessionId: this.sessionId,
        teamId: this.teamId,
        name: this.deps.leaderName ?? "leader",
        role: this.deps.leaderRole ?? "leader",
        cwd: this.deps.getCwd(),
        status: "idle",
        pid: process.pid
      })
    } catch {}
  }
  async ensureLeaderRegistered(): Promise<void> {
    if (this.leaderRegistered || this.disposed) return
    this.leaderRegistered = true
    try {
      await this.mailbox.registerAgent({
        agentId: this.leaderId,
        sessionId: this.sessionId,
        teamId: this.teamId,
        name: this.deps.leaderName ?? "leader",
        role: this.deps.leaderRole ?? "leader",
        cwd: this.deps.getCwd(),
        status: "idle",
        pid: process.pid
      })
    } catch {}
  }
  /**
   * Sync a subagent spawned by the `agent` tool into the cross-session `registry.json`
   * so `list_agents` and `send_message` can discover and resume it.
   */
  recordSubagentLifecycle(input: {
    readonly agentId: AgentId | string
    readonly name: string
    readonly role: string
    readonly cwd: string
    readonly status: AgentDirectoryStatus
    readonly sidechainPath?: string | undefined
  }): void {
    if (this.disposed) return
    this.ensureLeaderRegisteredSync()
    this.recordedSubagentIds.add(String(input.agentId))
    try {
      this.mailbox.registerAgentSync({
        agentId: input.agentId,
        sessionId: this.sessionId,
        teamId: this.teamId,
        name: input.name,
        role: input.role,
        cwd: input.cwd,
        status: input.status,
        sidechainPath: input.sidechainPath,
        pid: process.pid
      })
    } catch {}
  }
  /**
   * Prune dead-PID entries (`ESRCH` via `process.kill(pid, 0)`) from `registry.json`
   * so `list_agents` and cross-session lookups never surface dead ghosts.
   */
  pruneDeadRegistryEntriesSync(aliveCheck?: (pid: number) => boolean): number {
    try {
      return this.mailbox.pruneDeadAgentsSync(aliveCheck)
    } catch {
      return 0
    }
  }
  async pruneDeadRegistryEntries(aliveCheck?: (pid: number) => boolean): Promise<number> {
    try {
      return await this.mailbox.pruneDeadAgents(aliveCheck)
    } catch {
      return 0
    }
  }
  getTeammate(selector: string): TeammateRecord | undefined {
    const trimmed = selector.trim()
    if (trimmed.length === 0) return undefined
    const direct = this.teammates.get(makeAgentId(trimmed))
    if (direct) return direct
    const lower = trimmed.toLowerCase()
    for (const record of this.teammates.values()) {
      if (record.name.toLowerCase() === lower) {
        return record
      }
    }
    return undefined
  }
  listTeammates(): ReadonlyArray<TeammateRecord> {
    return [...this.teammates.values()].sort((a, b) => a.createdAt - b.createdAt)
  }
  private buildSidechainBaseTranscriptPath(): string {
    const parentTranscript = this.deps.getParentTranscript?.()
    if (parentTranscript) return parentTranscript.filePath
    return path.join(this.mailbox.teamsDir, this.teamId, `${this.sessionId}.jsonl`)
  }
  /**
   * Spawn a persistent multi-turn teammate inside this session's implicit team.
   * If `initialPrompt` is provided, runs the initial turn immediately and returns both
   * the `TeammateRecord` and the initial `TeammateTurnResult`.
   */
  async spawnTeammate(
    input: SpawnTeammateInput,
    hooks: TeammateTurnHooks = {}
  ): Promise<{
    readonly teammate: TeammateRecord
    readonly initialTurn?: TeammateTurnResult | undefined
  }> {
    await this.ensureLeaderRegistered()
    this.teammateSeq += 1
    const baseName = input.name.trim() || `teammate-${this.teammateSeq}`
    const requestedId = input.agentId?.trim()
    let candidateId =
      requestedId && requestedId.length > 0
        ? requestedId
        : `teammate-${sanitizeTeammateId(baseName)}-${this.teammateSeq}`
    if (this.teammates.has(makeAgentId(candidateId))) {
      candidateId = `${candidateId}-${crypto.randomBytes(3).toString("hex")}`
    }
    const agentId = makeAgentId(candidateId)
    const role: SubagentType = input.role ?? "general"
    const description = input.description?.trim() || baseName
    const parentEndpoint = this.deps.getEndpoint()
    const resolvedEp = resolveSubagentEndpoint(
      input.model,
      parentEndpoint,
      this.deps.getCatalog(),
      {
        defaultSubagentModel: this.deps.getDefaultSubagentModel?.(),
        cloudAuth: this.deps.getCloudAuth?.(),
        mode: this.deps.getMode()
      }
    )
    if (!resolvedEp.ok) {
      throw new Error(resolvedEp.error)
    }
    const effectiveEffort = resolveSubagentReasoningEffort(
      input.reasoningEffort,
      this.deps.getParentReasoningEffort?.() ?? DEFAULT_REASONING_EFFORT,
      this.deps.getDefaultSubagentEffort?.()
    )
    const parentPermissionMode = this.deps.getPermissionMode()
    const childPermissionMode = enforcePermissionFloor(parentPermissionMode)
    let worktreeHandle: IsolatedWorktreeHandle | undefined
    if (input.isolation === "worktree") {
      const created = createIsolatedWorktree({ parentCwd: this.deps.getCwd(), subagentId: agentId })
      if (!created.ok) {
        throw new Error(created.error)
      }
      worktreeHandle = created.worktree
    }
    const effectiveCwd = worktreeHandle?.childCwd ?? this.deps.getCwd()
    const childTools = selectSubagentTools(
      this.deps.getBaseTools(),
      role,
      this.deps.getDynamicTools?.() ?? []
    )
    const sessionsDir = resolveSessionsDir(this.deps.getHomeDir?.())
    const systemPrompt = buildSubagentSystemPrompt({
      subagentType: role,
      description,
      cwd: effectiveCwd,
      endpoint: resolvedEp.endpoint,
      mode: this.deps.getMode(),
      reasoningEffort: effectiveEffort,
      tools: childTools,
      sessionsDir,
      worktreeNotice: worktreeHandle?.worktreeNotice
    })
    const sidechain = createSubagentSidechainTranscript({
      parentTranscriptFilePath: this.buildSidechainBaseTranscriptPath(),
      parentSessionId: this.sessionId,
      subagentId: agentId,
      subagentType: role,
      description,
      cwd: effectiveCwd,
      endpoint: resolvedEp.endpoint,
      reasoningEffort: effectiveEffort,
      permissionMode: childPermissionMode,
      worktreePath: worktreeHandle?.worktreePath
    })
    const childSession = this.deps.createChildSession({
      endpoint: resolvedEp.endpoint,
      systemPrompt,
      catalog: this.deps.getCatalog(),
      mode: this.deps.getMode(),
      reasoningEffort: effectiveEffort,
      permissionMode: childPermissionMode,
      tools: childTools,
      skills: this.deps.getSkills?.(),
      transcript: sidechain.writer,
      worktreeRoot: worktreeHandle?.worktreePath,
      subagentType: role,
      cwd: effectiveCwd,
      maxToolRounds:
        input.maxTurns !== undefined && Number.isFinite(input.maxTurns) && input.maxTurns > 0
          ? Math.max(1, Math.round(input.maxTurns))
          : Number.POSITIVE_INFINITY,
      depth: 1
    })
    const now = Date.now()
    const teammate: TeammateRecord = {
      id: agentId,
      name: baseName,
      role,
      description,
      cwd: effectiveCwd,
      model: resolvedEp.endpoint.model,
      reasoningEffort: effectiveEffort,
      permissionMode: childPermissionMode,
      createdAt: now,
      updatedAt: now,
      status: "idle",
      turnCount: 0,
      toolCount: 0,
      tokenCount: 0,
      messages: [],
      droppedMessagesCount: 0,
      sidechainTranscriptPath: sidechain.jsonlPath,
      sidechainMetaPath: sidechain.metaPath,
      worktreePath: worktreeHandle?.worktreePath,
      turnAbortController: new AbortController(),
      shutdownAbortController: new AbortController(),
      session: childSession,
      sidechain,
      transcriptWriter: sidechain.writer,
      worktreeHandle
    }
    this.teammates.set(agentId, teammate)
    await this.mailbox.registerAgent({
      agentId,
      sessionId: this.sessionId,
      teamId: this.teamId,
      name: baseName,
      role,
      cwd: effectiveCwd,
      status: "idle",
      sidechainPath: sidechain.jsonlPath,
      pid: process.pid
    })
    this.notify()
    if (input.initialPrompt && input.initialPrompt.trim().length > 0) {
      const initialTurn = await this.runTeammateTurn(
        teammate,
        input.initialPrompt,
        hooks,
        input.uiMessageCap
      )
      return { teammate, initialTurn }
    }
    return { teammate }
  }
  /**
   * Cancel ONLY the teammate's active turn without shutting down or destroying the teammate.
   * Subsequent `sendMessage` calls can continue the teammate's conversation seamlessly.
   */
  cancelTeammateTurn(selector: string): boolean {
    const teammate = this.getTeammate(selector)
    if (!teammate || teammate.status === "shutdown") return false
    if (teammate.status !== "running") return false
    teammate.turnAbortController.abort()
    teammate.status = "stopped"
    teammate.updatedAt = Date.now()
    this.mailbox.updateAgentStatusSync(teammate.id, this.sessionId, { status: "stopped" })
    this.notify()
    return true
  }
  /**
   * Permanently shut down a teammate, aborting both its active turn and shutdown controller,
   * finalizing any isolated worktree, and updating sidechain metadata and `registry.json`.
   */
  async shutdownTeammate(selector: string): Promise<{
    readonly ok: boolean
    readonly worktree?: IsolatedWorktreeFinalizeResult | undefined
  }> {
    const teammate = this.getTeammate(selector)
    if (!teammate) return { ok: false }
    teammate.turnAbortController.abort()
    teammate.shutdownAbortController.abort()
    teammate.status = "shutdown"
    teammate.updatedAt = Date.now()
    let worktree: IsolatedWorktreeFinalizeResult | undefined
    if (teammate.worktreeHandle) {
      worktree = finalizeIsolatedWorktree(teammate.worktreeHandle)
      teammate.worktreeRemoved = worktree.removed
      if (worktree.removed) {
        teammate.worktreePath = undefined
      }
      teammate.worktreeHandle = undefined
    }
    teammate.sidechain?.writeMeta({
      status: "stopped",
      endedAt: new Date().toISOString(),
      toolCount: teammate.toolCount,
      tokenCount: teammate.tokenCount,
      worktreePath: worktree?.removed ? undefined : teammate.worktreePath,
      worktreeRemoved: worktree?.removed
    })
    teammate.sidechain?.writer.flushSync()
    teammate.transcriptWriter?.flushSync()
    await this.mailbox.updateAgentStatus(teammate.id, this.sessionId, { status: "shutdown" })
    this.notify()
    return { ok: true, ...(worktree !== undefined ? { worktree } : {}) }
  }
  private pushTeammateUiMessage(
    teammate: TeammateRecord,
    entry: TeammateUiMessage,
    cap: number = TEAMMATE_MESSAGES_UI_CAP
  ): void {
    const dropped = appendBoundedTeammateMessage(teammate.messages, entry, cap)
    if (dropped > 0) {
      teammate.droppedMessagesCount += dropped
    }
  }
  async runTeammateTurn(
    teammate: TeammateRecord,
    prompt: string,
    hooks: TeammateTurnHooks = {},
    uiMessageCap: number = TEAMMATE_MESSAGES_UI_CAP,
    resumedFromSidechain = false
  ): Promise<TeammateTurnResult> {
    if (teammate.shutdownAbortController.signal.aborted || teammate.status === "shutdown") {
      return {
        ok: false,
        agentId: teammate.id,
        name: teammate.name,
        status: "shutdown",
        reply: "",
        error: `Teammate '${teammate.id}' has been shut down.`,
        mutated: false,
        toolCount: 0,
        tokenCount: 0,
        turnCount: teammate.turnCount,
        sidechainPath: teammate.sidechainTranscriptPath
      }
    }
    if (teammate.status === "running") {
      return {
        ok: false,
        agentId: teammate.id,
        name: teammate.name,
        status: "running",
        reply: "",
        error: `Teammate '${teammate.id}' is currently running a turn. Cancel it or wait before sending another synchronous turn.`,
        mutated: false,
        toolCount: 0,
        tokenCount: 0,
        turnCount: teammate.turnCount,
        sidechainPath: teammate.sidechainTranscriptPath
      }
    }
    const turnAbort = new AbortController()
    teammate.turnAbortController = turnAbort
    teammate.status = "running"
    teammate.updatedAt = Date.now()
    const onExternalAbort = (): void => {
      turnAbort.abort()
    }
    if (hooks.signal?.aborted || teammate.shutdownAbortController.signal.aborted) {
      turnAbort.abort()
    } else {
      hooks.signal?.addEventListener("abort", onExternalAbort, { once: true })
      teammate.shutdownAbortController.signal.addEventListener("abort", onExternalAbort, {
        once: true
      })
    }
    this.pushTeammateUiMessage(
      teammate,
      {
        id: `ui_${crypto.randomBytes(4).toString("hex")}`,
        direction: "inbound",
        from: this.leaderId,
        text: prompt,
        timestamp: new Date().toISOString()
      },
      uiMessageCap
    )
    await this.mailbox.updateAgentStatus(teammate.id, this.sessionId, { status: "running" })
    this.notify()
    const approvalHandler = createWorkerApprovalHandler({
      workerId: teammate.id,
      workerName: teammate.name,
      workerSessionId: this.sessionId,
      leaderId: this.leaderId,
      teamId: this.teamId,
      mailbox: this.mailbox,
      leaderOnApprovalRequest: hooks.onApprovalRequest,
      onLeaderAllowSessionRule: this.deps.onLeaderAllowSessionRule,
      enableMailboxFallback: hooks.enableMailboxFallback ?? !hooks.onApprovalRequest,
      mailboxTimeoutMs: hooks.mailboxTimeoutMs ?? this.deps.mailboxPermissionTimeoutMs,
      mailboxPollIntervalMs:
        hooks.mailboxPollIntervalMs ?? this.deps.mailboxPermissionPollIntervalMs,
      signal: turnAbort.signal
    })
    let turnTools = 0
    let turnTokens = 0
    let mutated = false
    let finalText = ""
    const turnStreamEffect = teammate.session
      .streamTurn(prompt, {
        signal: turnAbort.signal,
        fetchImpl: hooks.fetchImpl,
        onApprovalRequest: approvalHandler
      })
      .pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            ChatTurnEvent.match(event, {
              ReasoningDelta: () => {},
              Delta: () => {},
              ToolCallDraft: () => {},
              ToolCallReady: () => {},
              ToolCallStart: ({ name, summary }) => {
                hooks.onProgress?.(`[${teammate.name}] ${name}(${summary})`)
              },
              ToolCallProgress: ({ detail }) => {
                hooks.onProgress?.(`[${teammate.name}] ${detail}`)
              },
              SystemOneNotice: ({ summary }) => {
                hooks.onProgress?.(`[${teammate.name}] ${summary}`)
              },
              ToolCallResult: ({ mutated: m }) => {
                turnTools += 1
                teammate.toolCount += 1
                if (m === true) mutated = true
              },
              Done: ({ text, usage }) => {
                finalText = text.trim()
                if (usage) {
                  turnTokens = usage.inputTokens + usage.outputTokens
                  teammate.tokenCount += turnTokens
                }
              }
            })
          })
        ),
        Effect.match({
          onSuccess: () => ({ ok: true as const }),
          onFailure: (err) => ({ ok: false as const, error: err.message })
        })
      )
    const sessionRunner = (
      teammate.session as SubagentSessionLike & {
        readonly getSessionRunner?: () => SessionRunnerShape
      }
    ).getSessionRunner?.()
    if (!sessionRunner) {
      throw new Error(`Teammate '${teammate.id}' session does not expose SessionRunner.`)
    }
    const outcome = await new Promise<
      { readonly ok: true } | { readonly ok: false; readonly error: string }
    >((resolve) => {
      let capturedOutcome:
        | { readonly ok: true }
        | { readonly ok: false; readonly error: string }
        | undefined
      const fiber = sessionRunner.forkBackgroundSync(
        `team.turn:${teammate.id}`,
        turnStreamEffect.pipe(
          Effect.tap((res) =>
            Effect.sync(() => {
              capturedOutcome = res
            })
          ),
          Effect.asVoid
        )
      )
      fiber.addObserver((exit: Exit.Exit<void, unknown>) => {
        if (capturedOutcome) {
          resolve(capturedOutcome)
          return
        }
        if (Exit.isFailure(exit)) {
          const sq = Cause.squash(exit.cause)
          resolve({ ok: false, error: sq instanceof Error ? sq.message : String(sq) })
          return
        }
        resolve({ ok: true })
      })
    })
    hooks.signal?.removeEventListener("abort", onExternalAbort)
    teammate.shutdownAbortController.signal.removeEventListener("abort", onExternalAbort)
    teammate.turnCount += 1
    teammate.updatedAt = Date.now()
    teammate.sidechain?.writer.flushSync()
    teammate.transcriptWriter?.flushSync()
    if (!outcome.ok) {
      const nextStatus: TeammateStatus = teammate.shutdownAbortController.signal.aborted
        ? "shutdown"
        : turnAbort.signal.aborted
          ? "stopped"
          : "failed"
      teammate.status = nextStatus
      this.pushTeammateUiMessage(
        teammate,
        {
          id: `ui_${crypto.randomBytes(4).toString("hex")}`,
          direction: "system",
          from: teammate.id,
          text: outcome.error,
          timestamp: new Date().toISOString(),
          toolCount: turnTools,
          tokenCount: turnTokens,
          ok: false
        },
        uiMessageCap
      )
      await this.mailbox.updateAgentStatus(teammate.id, this.sessionId, { status: nextStatus })
      teammate.sidechain?.writeMeta({
        status: nextStatus === "failed" ? "failed" : "stopped",
        toolCount: teammate.toolCount,
        tokenCount: teammate.tokenCount,
        error: outcome.error
      })
      this.notify()
      return {
        ok: false,
        agentId: teammate.id,
        name: teammate.name,
        status: nextStatus,
        reply: finalText,
        error: outcome.error,
        mutated,
        toolCount: turnTools,
        tokenCount: turnTokens,
        turnCount: teammate.turnCount,
        sidechainPath: teammate.sidechainTranscriptPath,
        ...(resumedFromSidechain ? { resumedFromSidechain: true } : {})
      }
    }
    teammate.status = "idle"
    const boundedReply =
      finalText.length > MAX_TEAMMATE_REPLY_CHARS
        ? `${finalText.slice(0, MAX_TEAMMATE_REPLY_CHARS)}\n…[truncated ${finalText.length - MAX_TEAMMATE_REPLY_CHARS} chars]`
        : finalText
    this.pushTeammateUiMessage(
      teammate,
      {
        id: `ui_${crypto.randomBytes(4).toString("hex")}`,
        direction: "outbound",
        from: teammate.id,
        text: boundedReply.length > 0 ? boundedReply : "(empty response)",
        timestamp: new Date().toISOString(),
        toolCount: turnTools,
        tokenCount: turnTokens,
        ok: true
      },
      uiMessageCap
    )
    await this.mailbox.updateAgentStatus(teammate.id, this.sessionId, { status: "idle" })
    teammate.sidechain?.writeMeta({
      status: "completed",
      toolCount: teammate.toolCount,
      tokenCount: teammate.tokenCount
    })
    this.notify()
    return {
      ok: true,
      agentId: teammate.id,
      name: teammate.name,
      status: "idle",
      reply: boundedReply,
      mutated,
      toolCount: turnTools,
      tokenCount: turnTokens,
      turnCount: teammate.turnCount,
      sidechainPath: teammate.sidechainTranscriptPath,
      ...(resumedFromSidechain ? { resumedFromSidechain: true } : {})
    }
  }
  /**
   * Resume or continue a stopped, completed, or background subagent (or shut-down teammate)
   * by `agentId`, rehydrating its full saved sidechain JSONL transcript history when present.
   */
  async resumeStoppedAgent(
    agentIdOrName: string,
    prompt: string,
    hooks: TeammateTurnHooks = {}
  ): Promise<TeammateTurnResult> {
    await this.ensureLeaderRegistered()
    const trimmed = agentIdOrName.trim()
    const existingTeammate = this.getTeammate(trimmed)
    if (existingTeammate && existingTeammate.status !== "shutdown") {
      return this.runTeammateTurn(existingTeammate, prompt, hooks)
    }
    const subRecord: SubagentRecord | undefined = this.deps.subagentRegistry.get(trimmed)
    const regEntry: RegisteredAgentEntry | undefined =
      subRecord === undefined && existingTeammate === undefined
        ? await this.mailbox.findRegisteredAgent(trimmed, { includeShutdown: true })
        : undefined
    const sidechainPath =
      existingTeammate?.sidechainTranscriptPath ??
      subRecord?.sidechainTranscriptPath ??
      regEntry?.sidechainPath
    const sidechainMetaPath =
      existingTeammate?.sidechainMetaPath ??
      subRecord?.sidechainMetaPath ??
      (sidechainPath ? sidechainPath.replace(/\.jsonl$/, ".meta.json") : undefined)
    if (!existingTeammate && !subRecord && !sidechainPath) {
      return {
        ok: false,
        agentId: makeAgentId(trimmed || "unknown"),
        name: trimmed || "unknown",
        status: "failed",
        reply: "",
        error: `Agent '${trimmed}' was not found in this session or in saved sidechain transcripts.`,
        mutated: false,
        toolCount: 0,
        tokenCount: 0,
        turnCount: 0
      }
    }
    const resolvedAgentId = makeAgentId(
      existingTeammate?.id ?? subRecord?.id ?? regEntry?.agentId ?? trimmed
    )
    if (sidechainPath && fs.existsSync(sidechainPath)) {
      const loaded = parseSessionFile(sidechainPath)
      const meta = readSidechainMetaFile(sidechainMetaPath)
      const role: SubagentType =
        existingTeammate?.role ??
        subRecord?.subagentType ??
        toSubagentType(meta?.subagentType ?? regEntry?.role)
      const description =
        existingTeammate?.description ??
        subRecord?.description ??
        meta?.description ??
        regEntry?.name ??
        resolvedAgentId
      const name = existingTeammate?.name ?? regEntry?.name ?? description
      const cwd =
        existingTeammate?.cwd ??
        subRecord?.worktreePath ??
        meta?.cwd ??
        loaded?.summary.cwd ??
        this.deps.getCwd()
      const parentEndpoint = this.deps.getEndpoint()
      const requestedModel = existingTeammate?.model ?? subRecord?.model ?? meta?.model
      const epRes = resolveSubagentEndpoint(
        requestedModel,
        parentEndpoint,
        this.deps.getCatalog(),
        {
          defaultSubagentModel: this.deps.getDefaultSubagentModel?.(),
          cloudAuth: this.deps.getCloudAuth?.(),
          mode: this.deps.getMode()
        }
      )
      const endpoint = epRes.ok ? epRes.endpoint : parentEndpoint
      const effectiveEffort =
        existingTeammate?.reasoningEffort ??
        subRecord?.reasoningEffort ??
        this.deps.getParentReasoningEffort?.() ??
        DEFAULT_REASONING_EFFORT
      const childPermissionMode = enforcePermissionFloor(this.deps.getPermissionMode())
      const childTools = selectSubagentTools(
        this.deps.getBaseTools(),
        role,
        this.deps.getDynamicTools?.() ?? []
      )
      const systemPrompt = buildSubagentSystemPrompt({
        subagentType: role,
        description,
        cwd,
        endpoint,
        mode: this.deps.getMode(),
        reasoningEffort: effectiveEffort,
        tools: childTools,
        sessionsDir: resolveSessionsDir(this.deps.getHomeDir?.())
      })
      const writer = openExistingSessionTranscript(sidechainPath, resolvedAgentId)
      const rehydratedHistory: ReadonlyArray<ChatMessage> = loaded?.history ?? []
      const childSession = this.deps.createChildSession({
        endpoint,
        systemPrompt,
        catalog: this.deps.getCatalog(),
        mode: this.deps.getMode(),
        reasoningEffort: effectiveEffort,
        permissionMode: childPermissionMode,
        tools: childTools,
        skills: this.deps.getSkills?.(),
        initialHistory: rehydratedHistory,
        transcript: writer,
        worktreeRoot: subRecord?.worktreePath ?? existingTeammate?.worktreePath,
        subagentType: role,
        cwd,
        maxToolRounds: Number.POSITIVE_INFINITY,
        depth: 1
      })
      const restoredTeammate: TeammateRecord = {
        id: resolvedAgentId,
        name,
        role,
        description,
        cwd,
        model: endpoint.model,
        reasoningEffort: effectiveEffort,
        permissionMode: childPermissionMode,
        createdAt: existingTeammate?.createdAt ?? subRecord?.startTime ?? Date.now(),
        updatedAt: Date.now(),
        status: "idle",
        turnCount: loaded?.restoredTurns.length ?? existingTeammate?.turnCount ?? 0,
        toolCount: existingTeammate?.toolCount ?? subRecord?.toolCount ?? 0,
        tokenCount: existingTeammate?.tokenCount ?? subRecord?.tokenCount ?? 0,
        messages: existingTeammate ? [...existingTeammate.messages] : [],
        droppedMessagesCount: existingTeammate?.droppedMessagesCount ?? 0,
        sidechainTranscriptPath: sidechainPath,
        sidechainMetaPath,
        worktreePath: existingTeammate?.worktreePath ?? subRecord?.worktreePath,
        turnAbortController: new AbortController(),
        shutdownAbortController: new AbortController(),
        session: childSession,
        transcriptWriter: writer
      }
      this.teammates.set(resolvedAgentId, restoredTeammate)
      await this.mailbox.registerAgent({
        agentId: resolvedAgentId,
        sessionId: this.sessionId,
        teamId: this.teamId,
        name,
        role,
        cwd,
        status: "idle",
        sidechainPath,
        pid: process.pid
      })
      return this.runTeammateTurn(restoredTeammate, prompt, hooks, TEAMMATE_MESSAGES_UI_CAP, true)
    }
    if (subRecord) {
      const adopted: TeammateRecord = {
        id: subRecord.id,
        name: subRecord.description,
        role: subRecord.subagentType,
        description: subRecord.description,
        cwd: subRecord.worktreePath ?? this.deps.getCwd(),
        model: subRecord.model,
        reasoningEffort: subRecord.reasoningEffort ?? DEFAULT_REASONING_EFFORT,
        permissionMode: enforcePermissionFloor(
          this.deps.getPermissionMode(),
          subRecord.permissionMode
        ),
        createdAt: subRecord.startTime,
        updatedAt: Date.now(),
        status: "idle",
        turnCount: 1,
        toolCount: subRecord.toolCount,
        tokenCount: subRecord.tokenCount,
        messages: [],
        droppedMessagesCount: 0,
        sidechainTranscriptPath: subRecord.sidechainTranscriptPath,
        sidechainMetaPath: subRecord.sidechainMetaPath,
        worktreePath: subRecord.worktreePath,
        turnAbortController: new AbortController(),
        shutdownAbortController: new AbortController(),
        session: subRecord.session
      }
      this.teammates.set(subRecord.id, adopted)
      await this.mailbox.registerAgent({
        agentId: subRecord.id,
        sessionId: this.sessionId,
        teamId: this.teamId,
        name: adopted.name,
        role: adopted.role,
        cwd: adopted.cwd,
        status: "idle",
        sidechainPath: adopted.sidechainTranscriptPath,
        pid: process.pid
      })
      return this.runTeammateTurn(adopted, prompt, hooks)
    }
    return {
      ok: false,
      agentId: resolvedAgentId,
      name: trimmed,
      status: "failed",
      reply: "",
      error: `Saved sidechain transcript for '${resolvedAgentId}' was not found on disk at '${sidechainPath ?? ""}'.`,
      mutated: false,
      toolCount: 0,
      tokenCount: 0,
      turnCount: 0
    }
  }
  /**
   * Unified `send_message` router:
   * - `to: "*"` -> broadcast to all active team agents via file-locked mailboxes.
   * - In-session teammate -> logs in mailbox and continues multi-turn conversation.
   * - In-session stopped/completed subagent -> resumes via saved sidechain JSONL transcript.
   * - Cross-session active agent (from `registry.json`) -> delivers via file-locked cross-session mailbox.
   */
  async sendMessage(
    input: TeamSendMessageInput,
    hooks: TeammateTurnHooks = {}
  ): Promise<TeamSendMessageResult> {
    await this.ensureLeaderRegistered()
    const to = input.to.trim()
    const from = input.from?.trim() || this.leaderId
    const body = input.message.trim()
    if (to.length === 0 || body.length === 0) {
      return {
        ok: false,
        mode: "queued_mailbox",
        deliveredTo: [],
        messageIds: [],
        error: "Both 'to' and 'message' must be non-empty strings."
      }
    }
    if (to === "*") {
      const sent = await this.mailbox.sendMessage({
        teamId: this.teamId,
        from,
        fromSessionId: this.sessionId,
        to: "*",
        kind: "broadcast",
        body
      })
      return {
        ok: sent.ok,
        mode: "broadcast",
        deliveredTo: sent.deliveredTo,
        messageIds: sent.messages.map((m) => m.id),
        ...(sent.error !== undefined ? { error: sent.error } : {})
      }
    }
    const teammate = this.getTeammate(to)
    if (teammate) {
      const sent = await this.mailbox.sendMessage({
        teamId: this.teamId,
        targetTeamId: this.teamId,
        from,
        fromSessionId: this.sessionId,
        to: teammate.id,
        kind: "direct",
        body
      })
      const messageIds = sent.messages.map((m) => m.id)
      if (input.wait === false) {
        return {
          ok: true,
          mode: "queued_mailbox",
          deliveredTo: [teammate.id],
          messageIds,
          status: teammate.status,
          sidechainPath: teammate.sidechainTranscriptPath
        }
      }
      if (teammate.status === "shutdown") {
        if (input.resume !== false) {
          const resumed = await this.resumeStoppedAgent(teammate.id, body, hooks)
          if (messageIds.length > 0) {
            await this.mailbox.ackMessages(teammate.id, messageIds, { teamId: this.teamId })
          }
          return {
            ok: resumed.ok,
            mode: "subagent_resumed",
            deliveredTo: [resumed.agentId],
            messageIds,
            reply: resumed.reply,
            status: resumed.status,
            mutated: resumed.mutated,
            toolCount: resumed.toolCount,
            tokenCount: resumed.tokenCount,
            sidechainPath: resumed.sidechainPath,
            ...(resumed.error !== undefined ? { error: resumed.error } : {})
          }
        }
        return {
          ok: false,
          mode: "teammate_turn",
          deliveredTo: [teammate.id],
          messageIds,
          status: "shutdown",
          error: `Teammate '${teammate.id}' is shut down.`
        }
      }
      const turn = await this.runTeammateTurn(teammate, body, hooks)
      if (messageIds.length > 0) {
        await this.mailbox.ackMessages(teammate.id, messageIds, { teamId: this.teamId })
      }
      return {
        ok: turn.ok,
        mode: "teammate_turn",
        deliveredTo: [turn.agentId],
        messageIds,
        reply: turn.reply,
        status: turn.status,
        mutated: turn.mutated,
        toolCount: turn.toolCount,
        tokenCount: turn.tokenCount,
        sidechainPath: turn.sidechainPath,
        ...(turn.error !== undefined ? { error: turn.error } : {})
      }
    }
    const subRecord = this.deps.subagentRegistry.get(to)
    if (subRecord && input.resume !== false) {
      const sent = await this.mailbox.sendMessage({
        teamId: this.teamId,
        targetTeamId: this.teamId,
        from,
        fromSessionId: this.sessionId,
        to: subRecord.id,
        kind: "direct",
        body
      })
      const messageIds = sent.messages.map((m) => m.id)
      if (input.wait === false) {
        return {
          ok: true,
          mode: "queued_mailbox",
          deliveredTo: [subRecord.id],
          messageIds,
          status: subRecord.status,
          sidechainPath: subRecord.sidechainTranscriptPath
        }
      }
      const resumed = await this.resumeStoppedAgent(subRecord.id, body, hooks)
      if (messageIds.length > 0) {
        await this.mailbox.ackMessages(subRecord.id, messageIds, { teamId: this.teamId })
      }
      return {
        ok: resumed.ok,
        mode: "subagent_resumed",
        deliveredTo: [resumed.agentId],
        messageIds,
        reply: resumed.reply,
        status: resumed.status,
        mutated: resumed.mutated,
        toolCount: resumed.toolCount,
        tokenCount: resumed.tokenCount,
        sidechainPath: resumed.sidechainPath,
        ...(resumed.error !== undefined ? { error: resumed.error } : {})
      }
    }
    const registered = await this.mailbox.findRegisteredAgent(to, { includeShutdown: true })
    if (registered) {
      if (
        registered.sessionId === this.sessionId &&
        registered.sidechainPath &&
        fs.existsSync(registered.sidechainPath) &&
        input.resume !== false &&
        input.wait !== false
      ) {
        const sent = await this.mailbox.sendMessage({
          teamId: this.teamId,
          targetTeamId: registered.teamId ?? registered.sessionId,
          from,
          fromSessionId: this.sessionId,
          to: registered.agentId,
          kind: "direct",
          body
        })
        const messageIds = sent.messages.map((m) => m.id)
        const resumed = await this.resumeStoppedAgent(registered.agentId, body, hooks)
        if (messageIds.length > 0) {
          await this.mailbox.ackMessages(registered.agentId, messageIds, {
            teamId: registered.teamId ?? registered.sessionId
          })
        }
        return {
          ok: resumed.ok,
          mode: "subagent_resumed",
          deliveredTo: [resumed.agentId],
          messageIds,
          reply: resumed.reply,
          status: resumed.status,
          mutated: resumed.mutated,
          toolCount: resumed.toolCount,
          tokenCount: resumed.tokenCount,
          sidechainPath: resumed.sidechainPath,
          ...(resumed.error !== undefined ? { error: resumed.error } : {})
        }
      }
      const sent = await this.mailbox.sendMessage({
        teamId: this.teamId,
        targetTeamId: registered.teamId ?? registered.sessionId,
        from,
        fromSessionId: this.sessionId,
        to: registered.agentId,
        kind: "direct",
        body
      })
      return {
        ok: sent.ok,
        mode: registered.sessionId !== this.sessionId ? "cross_session_mailbox" : "queued_mailbox",
        deliveredTo: sent.deliveredTo,
        messageIds: sent.messages.map((m) => m.id),
        status: registered.status,
        sidechainPath: registered.sidechainPath,
        ...(sent.error !== undefined ? { error: sent.error } : {})
      }
    }
    const fallback = await this.mailbox.sendMessage({
      teamId: this.teamId,
      targetTeamId: this.teamId,
      from,
      fromSessionId: this.sessionId,
      to,
      kind: "direct",
      body
    })
    return {
      ok: fallback.ok,
      mode: "queued_mailbox",
      deliveredTo: fallback.deliveredTo,
      messageIds: fallback.messages.map((m) => m.id),
      ...(fallback.error !== undefined ? { error: fallback.error } : {})
    }
  }
  /**
   * Discover all active agents across this session's implicit team (leader, persistent
   * teammates, subagents) AND active agents registered by other local sessions.
   */
  async listAgents(
    options: {
      readonly scope?: "all" | "session" | "cross_session" | undefined
      readonly includeStopped?: boolean | undefined
      readonly includeStale?: boolean | undefined
    } = {}
  ): Promise<ReadonlyArray<ListedAgentInfo>> {
    await this.ensureLeaderRegistered()
    const scope = options.scope ?? "all"
    const includeStopped = options.includeStopped !== false
    const byKey = new Map<string, ListedAgentInfo>()
    const countUnread = (teamId: string, agentId: string): number => {
      try {
        return this.mailbox.readInboxSync(agentId, { teamId, unreadOnly: true }).length
      } catch {
        return 0
      }
    }
    if (scope !== "cross_session") {
      byKey.set(`${this.sessionId}:${this.leaderId}`, {
        agentId: this.leaderId,
        sessionId: this.sessionId,
        teamId: this.teamId,
        name: this.deps.leaderName ?? "leader",
        role: this.deps.leaderRole ?? "leader",
        kind: "leader",
        scope: "in_session",
        status: "idle",
        cwd: this.deps.getCwd(),
        model: this.deps.getEndpoint().model,
        pid: process.pid,
        unreadMessages: countUnread(this.teamId, this.leaderId),
        updatedAt: new Date().toISOString()
      })
      for (const tm of this.teammates.values()) {
        if (
          !includeStopped &&
          (tm.status === "stopped" || tm.status === "shutdown" || tm.status === "failed")
        ) {
          continue
        }
        byKey.set(`${this.sessionId}:${tm.id}`, {
          agentId: tm.id,
          sessionId: this.sessionId,
          teamId: this.teamId,
          name: tm.name,
          role: tm.role,
          kind: "teammate",
          scope: "in_session",
          status: tm.status,
          cwd: tm.cwd,
          model: tm.model,
          pid: process.pid,
          turnCount: tm.turnCount,
          unreadMessages: countUnread(this.teamId, tm.id),
          sidechainPath: tm.sidechainTranscriptPath,
          worktreePath: tm.worktreePath,
          updatedAt: new Date(tm.updatedAt).toISOString()
        })
      }
      for (const sub of this.deps.subagentRegistry.listAll()) {
        const key = `${this.sessionId}:${sub.id}`
        if (byKey.has(key)) continue
        if (!includeStopped && (sub.status === "stopped" || sub.status === "failed")) {
          continue
        }
        byKey.set(key, {
          agentId: sub.id,
          sessionId: this.sessionId,
          teamId: this.teamId,
          name: sub.description,
          role: sub.subagentType,
          kind: "subagent",
          scope: "in_session",
          status: sub.status,
          cwd: sub.worktreePath ?? this.deps.getCwd(),
          model: sub.model,
          pid: process.pid,
          unreadMessages: countUnread(this.teamId, sub.id),
          sidechainPath: sub.sidechainTranscriptPath,
          worktreePath: sub.worktreePath,
          updatedAt: new Date(sub.endTime ?? sub.startTime).toISOString()
        })
      }
    }
    const registered = await this.mailbox.listRegisteredAgents({
      includeStale: options.includeStale === true,
      includeShutdown: includeStopped
    })
    for (const entry of registered) {
      const isCross = entry.sessionId !== this.sessionId
      if (scope === "session" && isCross) continue
      if (scope === "cross_session" && !isCross) continue
      if (
        !includeStopped &&
        (entry.status === "stopped" || entry.status === "shutdown" || entry.status === "failed")
      ) {
        continue
      }
      const key = `${entry.sessionId}:${entry.agentId}`
      if (byKey.has(key)) continue
      const entryTeamId = entry.teamId ?? entry.sessionId
      byKey.set(key, {
        agentId: entry.agentId,
        sessionId: entry.sessionId,
        teamId: entryTeamId,
        name: entry.name,
        role: entry.role,
        kind: isCross ? "cross_session" : "subagent",
        scope: isCross ? "cross_session" : "in_session",
        status: entry.status,
        cwd: entry.cwd,
        pid: entry.pid,
        unreadMessages: countUnread(entryTeamId, entry.agentId),
        sidechainPath: entry.sidechainPath,
        updatedAt: entry.updatedAt
      })
    }
    return [...byKey.values()]
  }
  async readLeaderInbox(options?: {
    readonly unreadOnly?: boolean | undefined
    readonly markRead?: boolean | undefined
  }): Promise<ReadonlyArray<MailboxMessage>> {
    return this.mailbox.readInbox(this.leaderId, {
      teamId: this.teamId,
      unreadOnly: options?.unreadOnly,
      markRead: options?.markRead
    })
  }
  /**
   * Process any pending out-of-process worker permission requests waiting in the leader's
   * file-locked mailbox, writing back `"allow-session"` rules with `preserveMode: true`.
   */
  async processPendingMailboxPermissions(onApprovalRequest: ToolApprovalHandler) {
    return this.mailbox.processPendingPermissionRequests({
      teamId: this.teamId,
      leaderId: this.leaderId,
      onApprovalRequest,
      onAllowSessionRule: (toolName) => {
        this.deps.onLeaderAllowSessionRule(toolName, { preserveMode: true })
      }
    })
  }
  disposeSync(): void {
    if (this.disposed) return
    this.disposed = true
    for (const teammate of this.teammates.values()) {
      teammate.turnAbortController.abort()
      teammate.shutdownAbortController.abort()
      teammate.status = "shutdown"
      if (teammate.worktreeHandle) {
        try {
          finalizeIsolatedWorktree(teammate.worktreeHandle)
        } catch {}
        teammate.worktreeHandle = undefined
      }
      teammate.sidechain?.writer.flushSync()
      teammate.transcriptWriter?.flushSync()
    }
    if (this.leaderRegistered || this.recordedSubagentIds.size > 0 || this.teammates.size > 0) {
      try {
        this.mailbox.unregisterSessionSync(this.sessionId)
      } catch {}
    }
    this.recordedSubagentIds.clear()
    this.notify()
  }
}
