import { Context, Duration, Effect, Exit, Layer, PubSub, Redacted, Schedule, Scope, Stream } from "effect"
import type {
  ApproveRequest,
  EditQueuedTurnRequest,
  EnqueueTurnRequest,
  HandoffTargetRequest,
  HealthResponse,
  StartTurnRequest,
  SteerRequest,
  StopRequest,
  SwitchProviderRequest,
  SwitchRuntimeRequest
} from "@openagentsinc/shared/api.ts"
import {
  defaultCapabilitiesForRuntimeKind,
  type AgentRuntimeCapabilities,
  type AgentRuntimeKind
} from "@openagentsinc/shared/agent-runtimes.ts"
import {
  buildPortableHandoff,
  buildPortableHandoffFromMessages,
  encodeHandoffCloudEvent,
  extractRemotePrHandoffTarget,
  resolveConfiguredHandoffTokenCap,
  type ContextHandoffRecord,
  type HandoffGitStateContext,
  type PortableHandoffResult
} from "@openagentsinc/shared/context-handoff.ts"
import type {
  GitHandoffApplyResult,
  GitHandoffRepoSnapshot,
  GitHandoffSnapshot
} from "@openagentsinc/shared/git-handoff.ts"
import {
  buildTaskWithComposerContext,
  COMPOSER_CONTEXT_TOOL_NAME,
  encodeComposerContextToolArgs,
  encodeQueuedTurnsToolArgs,
  QUEUED_TURNS_TOOL_NAME,
  stripFileAttachmentExtractedTextForEvent
} from "@openagentsinc/shared/composer.ts"
import {
  applyCommandResultToMessage,
  applyReplyToMessage,
  applyRunningToolToMessage,
  applyThoughtToMessage,
  applyViewResultToMessage,
  markInFlightToolsInterruptedForResume,
  settleMessageActivity
} from "@openagentsinc/shared/activity-fold.ts"
import {
  buildRecallHistory,
  foldCloudEventsToSnapshot,
  makeTurnId,
  SB_MAX_PER_ACCT,
  workerEventToCloudEventInput
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  decideSandboxBoot,
  type ActiveRunSummary,
  type RoutingDesktopHostContext,
  type TurnExecutionRoute
} from "@openagentsinc/shared/sandbox-boot-decision.ts"
import {
  formatDesktopGpuSummary,
  matchHostLocalRepos,
  parseDesktopHostTelemetry
} from "@openagentsinc/shared/desktop-host.ts"
import {
  resolveActiveEnvironment,
  type EnvironmentRepo,
  type EnvironmentScopeProject,
  type EnvironmentScopeTeam
} from "@openagentsinc/shared/environments.ts"
import { stripInternalCoordinatorPreamble } from "@openagentsinc/shared/project-chats.ts"
import { filterLiveMountedConnectors } from "@openagentsinc/shared/project-connectors.ts"
import {
  buildSandboxLibraryFiles,
  type SandboxLibraryFile
} from "@openagentsinc/shared/project-library-files.ts"
import {
  DEFAULT_PROVIDER_MODELS,
  defaultHarnessForProvider,
  MANAGED_PROVIDER_ACCOUNT_ID,
  providerDisplayName
} from "@openagentsinc/shared/provider-accounts.ts"
import type { EffortLevel } from "@openagentsinc/shared/teams-projects.ts"
import {
  computeInferenceCostMicros,
  isManagedProviderAccountId,
  STARTER_CREDIT_DOLLARS
} from "@openagentsinc/shared/credits.ts"
import { CreditLedgerService } from "./CreditLedgerService.ts"
import {
  classifyProviderUsageLimit,
  isProviderHarness,
  type ProviderHarness
} from "@openagentsinc/shared/provider-adapter-core.ts"
import {
  AUTO_RESUME_COOLDOWN_MS,
  AUTO_RESUME_MAX_AGE_MS,
  buildContinuationPrompt,
  isTurnActivityStale,
  MAX_AUTO_RESUME_ATTEMPTS,
  summarizeInterruptedTurnEvents,
  TURN_STATE_CANCELLED,
  TURN_STATE_FAILED,
  TURN_STATE_RUNNING,
  type DurableTurnRecord,
  type DurableTurnRequest,
  type SideEffectTarget,
  type WorkspaceCheckpoint
} from "@openagentsinc/shared/turn-recovery.ts"
import {
  appendExtraPinnedContext,
  ATTACHMENTS_TOOL_NAME,
  buildPersistedAttachments,
  defaultImagePrompt,
  encodeAttachmentsToolArgs,
  formatPinnedMemoryContext,
  formatPinnedProjectContext,
  MAX_PINNED_CONTEXT_BYTES,
  sanitizeImageAttachments,
  type ChatMessage,
  type ContextChipRecord,
  type FileAttachmentRef,
  type PinnedMemoryConflictInput,
  type PinnedMemoryContextInput,
  type PinnedMemoryFactInput,
  type QueuedTurnItem,
  type SessionSnapshot,
  type ToolCallEntry,
  type WorkerEvent
} from "@openagentsinc/shared/wire.ts"
import { rankMemoryFacts, type MemoryScopeTarget } from "@openagentsinc/shared/memory-ledger.ts"
import {
  applyGoalVerificationReport,
  beginGoalAudit,
  buildGoalReopenPrompt,
  createGoalState,
  encodeGoalVerificationReceiptForTurnEvent,
  evaluateGoalContinuation,
  normalizeGoalSpec,
  parseGoalCommand,
  type GoalLifecycleState,
  type GoalSpec,
  type GoalSpecInput,
  type GoalVerificationReport
} from "@openagentsinc/shared/goal-verification.ts"
import {
  encodeFireLoopHaltCloudEvent,
  type FireLoopVerdict
} from "@openagentsinc/shared/hybrid-offload.ts"
import { AgentRuntimeStore } from "./AgentRuntimeStore.ts"
import { DesktopHostHub } from "./DesktopHostHub.ts"
import { EnvironmentStore } from "./EnvironmentStore.ts"
import { FireLoopMonitor, workerEventToFireLoopEvent } from "./FireLoopMonitor.ts"
import { GitHubConnectionStore } from "./GitHubConnectionStore.ts"
import { captureGitCheckpointAtRoot } from "../sandbox/workspace.ts"
import { GitHubPrService } from "./GitHubPrService.ts"
import { GoalVerifier } from "./GoalVerifier.ts"
import { MemoryLedgerStore } from "./MemoryLedgerStore.ts"
import { McpCredentialVault } from "../mcp/CredentialVault.ts"
import { McpGateway, type GatewayToolDescriptor } from "../mcp/Gateway.ts"
import {
  MobilePushService,
  notifyRuntimeSupervisionEvent
} from "./MobilePushService.ts"
import { handleProjectWorkerEvent } from "./ProjectLifecycle.ts"
import { ProjectWorkspaceStore } from "./ProjectWorkspaceStore.ts"
import { ProviderAccountError, ProviderAccountService } from "./ProviderAccountService.ts"
import { serializeResolvedCredentialsForExecution } from "./routes/providerExecutionRoutes.ts"
import { TeamProjectStore } from "./TeamProjectStore.ts"
import { generateConversationTitle } from "./TitleGenerator.ts"
import { WorkspaceService } from "./WorkspaceService.ts"
import {
  SandboxBridgeError,
  WorkerBackend,
  type AttachedWorkerSession,
  type RecallPair,
  type SandboxGitAuth,
  type SandboxProviderExecution,
  type WorkerBackendMode
} from "./SandboxBridge.ts"
import {
  EventStoreError,
  loadAllConversationEvents,
  SessionEventStore
} from "./SessionEventStore.ts"
import { SessionUploadStore } from "./SessionUploadStore.ts"
import {
  executeWithSideEffectOutbox,
  SideEffectBlockedError,
  type SideEffectReceiptMetadata
} from "./SideEffectOutbox.ts"
import { WorkOSService } from "./WorkOSContract.ts"

export class SessionHubError {
  readonly _tag = "SessionHubError"
  readonly status: number
  readonly message: string
  constructor(message: string, status = 500) {
    this.message = message
    this.status = status
  }
}

export interface ExtendedHealthResponse extends HealthResponse {
  readonly controlPlaneOk: boolean
  readonly storageMode: "convex" | "memory"
  readonly backendMode: WorkerBackendMode
  readonly cachedRepos: ReadonlyArray<string>
}

interface ManagedSession {
  readonly accountId: string
  readonly sessionId: string
  readonly pubsub: PubSub.PubSub<SessionSnapshot>
  readonly scope: Scope.Closeable
  snapshot: SessionSnapshot
  worker: AttachedWorkerSession | null
  currentTurnId: string
  lastDbEventId: number
  lastEventAtMs: number
  nextMsgSeq: number
  nextToolSeq: number
  subscribers: number
  lastActiveAt: number
  lastCallbackUrl?: string | undefined
  accountKind: "person" | "dev"
  sandboxBooted: boolean
  activeRoute: TurnExecutionRoute | null
  activeTargetHostId: string | null
  activeTargetHostLabel: string | null
  activeTurnStartedAtMs: number
  reconnectTimer: ReturnType<typeof setTimeout> | null
  persistChain: Promise<void>
  goalState: GoalLifecycleState | null
  goalAuditChain: Promise<void>
  activeProviderAccountId: string
  activeProviderLabel: string | null
  activeRuntimeId: string | null
  activeRuntimeKind: AgentRuntimeKind | null
  activeRuntimeLabel: string | null
  activeRuntimeCapabilities: AgentRuntimeCapabilities | null
  activeHarness: ProviderHarness
  activeProviderRateLimited: boolean
  activeExecutionTarget: "cloud" | "desktop" | null
  activeDesktopHostId: string | null
  activeBranchName: string | null
  pendingHandoffRecall: ReadonlyArray<RecallPair> | null
  pendingHandoffGitContext: HandoffGitStateContext | null
  pendingHandoffModelContextWindow: number | null
  pendingHandoffTokenBudget: number | null
  pendingHandoffCheckpoint: WorkspaceCheckpoint | null
  pendingHandoffCheckpointStorageId: string | null
  forceNextRecall: boolean
  queuedTurns: Array<QueuedTurnItem>
  drainingQueue: boolean
  fireLoopHaltedTurnId: string | null
  lastFireLoopVerdict: FireLoopVerdict | null
}

const defaultCwd = (): string => {
  const explicit = (process.env["OA_SPIKE_CWD"] ?? "").trim()
  if (explicit.length > 0) return explicit
  if (process.env["VERCEL"] === "1" || process.env["VERCEL"] === "true") return ""
  return process.cwd()
}

const ensureActiveAssistant = (
  session: ManagedSession,
  messages: ReadonlyArray<ChatMessage>,
  turn: number,
  nowMs = Date.now()
): Array<ChatMessage> => {
  const next = [...messages]
  const last = next[next.length - 1]
  if (last && last.role === "assistant" && last.streaming) {
    return next
  }
  const msgModel = session.snapshot.model
  session.nextMsgSeq += 1
  next.push({
    id: `msg-${session.nextMsgSeq}`,
    role: "assistant",
    turn,
    thinking: "",
    text: "",
    tools: [],
    activity: [],
    startedAtMs: nowMs,
    ...(msgModel.length > 0 ? { model: msgModel } : {}),
    ...(session.activeProviderAccountId ? { providerAccountId: session.activeProviderAccountId } : {}),
    ...(session.activeProviderLabel ? { providerLabel: session.activeProviderLabel } : {}),
    ...(session.activeHarness ? { harness: session.activeHarness } : {}),
    ending: null,
    streaming: true
  })
  return next
}

const appendSteerMessage = (
  session: ManagedSession,
  messages: ReadonlyArray<ChatMessage>,
  text: string,
  turn: number
): Array<ChatMessage> => {
  const trimmed = text.trim()
  if (trimmed.length === 0) return [...messages]
  const next = [...messages]
  const last = next[next.length - 1]
  // Deduplicate when both SessionHub.steer and bridge NDJSON echo the same steer text.
  if (last && last.role === "user" && last.text === trimmed) {
    return next
  }
  if (
    last &&
    last.role === "assistant" &&
    last.streaming &&
    next.length >= 2 &&
    next[next.length - 2]?.role === "user" &&
    next[next.length - 2]?.text === trimmed
  ) {
    return next
  }
  const nowMs = Date.now()
  if (last && last.role === "assistant" && last.streaming) {
    if (
      last.thinking.length > 0 ||
      last.text.length > 0 ||
      last.tools.length > 0 ||
      (last.activity?.length ?? 0) > 0
    ) {
      next[next.length - 1] = settleMessageActivity(last, { nowMs })
    } else {
      next.pop()
    }
  }
  session.nextMsgSeq += 1
  next.push({
    id: `msg-${session.nextMsgSeq}`,
    role: "user",
    turn,
    thinking: "",
    text: trimmed,
    tools: [],
    ending: null,
    streaming: false
  })
  return ensureActiveAssistant(session, next, turn, nowMs)
}

const applyWorkerEvent = (
  session: ManagedSession,
  event: WorkerEvent
): SessionSnapshot => {
  const cur = session.snapshot
  const seq = cur.seq + 1

  switch (event.kind) {
    case "ready": {
      if (event.turnId && event.turnId.length > 0) {
        session.currentTurnId = event.turnId
      }
      if (event.running === true) {
        return {
          ...cur,
          seq,
          status: cur.status === "waiting_approval" ? "waiting_approval" : "running"
        }
      }
      return {
        ...cur,
        seq,
        status: cur.status === "starting" ? "ready" : cur.status
      }
    }

    case "journal":
    case "stream_rollover":
      return { ...cur, seq }

    case "phase": {
      const nowMs = Date.now()
      const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn || 1, nowMs)
      return {
        ...cur,
        seq,
        status: "running",
        messages,
        phase: event.label,
        phaseDetail: event.detail ?? null
      }
    }

    case "turn": {
      if (event.turnId && event.turnId.length > 0) {
        session.currentTurnId = event.turnId
      }
      if (event.source === "resume") {
        const nowMs = Date.now()
        const base = ensureActiveAssistant(session, cur.messages, cur.activeTurn || event.turn || 1, nowMs)
        const idx = base.length - 1
        base[idx] = markInFlightToolsInterruptedForResume(base[idx]!, nowMs)
        return {
          ...cur,
          seq,
          status: "running",
          messages: base,
          pendingPermit: null,
          lastError: null,
          phase: "Resuming interrupted turn…",
          phaseDetail: null
        }
      }
      const turn = event.turn > 0 ? event.turn : cur.activeTurn + 1
      const base = [...cur.messages]
      const eventAttachments =
        event.attachments && event.attachments.length > 0 ? [...event.attachments] : undefined
      if (event.text.length > 0 || eventAttachments !== undefined) {
        // Dedup against an already-appended trailing user message (same Lambda) without
        // suppressing identical follow-up prompts after an earlier finished assistant reply.
        const tail = base[base.length - 1]
        const prevUser =
          tail?.role === "user"
            ? tail
            : tail?.role === "assistant" && tail.streaming && base.length >= 2 && base[base.length - 2]?.role === "user"
              ? base[base.length - 2]
              : undefined
        const alreadyHaveUser =
          prevUser !== undefined &&
          (prevUser.text === event.text ||
            (prevUser.turn === turn && (prevUser.attachments?.length ?? 0) > 0))
        if (!alreadyHaveUser) {
          session.nextMsgSeq += 1
          base.push({
            id: `msg-${session.nextMsgSeq}`,
            role: "user",
            turn,
            thinking: "",
            text: event.text,
            ...(eventAttachments !== undefined ? { attachments: eventAttachments } : {}),
            tools: [],
            ending: null,
            streaming: false
          })
        }
      }
      const messages = ensureActiveAssistant(session, base, turn)
      const keepExistingPhase =
        typeof cur.phase === "string" &&
        cur.phase.length > 0 &&
        cur.phase !== "Starting sandbox…"
      return {
        ...cur,
        seq,
        status: "running",
        activeTurn: turn,
        messages,
        pendingPermit: null,
        lastError: null,
        phase: keepExistingPhase ? cur.phase : "Preparing sandbox…",
        phaseDetail: keepExistingPhase ? (cur.phaseDetail ?? null) : null
      }
    }

    case "thought": {
      const nowMs = Date.now()
      const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn, nowMs)
      const idx = messages.length - 1
      const tail = messages[idx]!
      messages[idx] = applyThoughtToMessage(tail, event.text, nowMs)
      return { ...cur, seq, status: "running", messages, phase: null, phaseDetail: null }
    }

    case "reply": {
      const nowMs = Date.now()
      const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn, nowMs)
      const idx = messages.length - 1
      const tail = messages[idx]!
      messages[idx] = applyReplyToMessage(tail, event.text, nowMs)
      return { ...cur, seq, status: "running", messages, phase: null, phaseDetail: null }
    }

    case "command": {
      const nowMs = Date.now()
      const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn, nowMs)
      const idx = messages.length - 1
      const tail = messages[idx]!
      session.nextToolSeq += 1
      const entry: ToolCallEntry = {
        id: `tool-${session.nextToolSeq}`,
        kind: "command",
        command: event.command,
        path: "",
        found: true,
        exit: event.exit,
        timedOut: event.timedOut,
        output: event.output
      }
      messages[idx] = applyCommandResultToMessage(tail, entry, nowMs)
      return { ...cur, seq, status: "running", messages, pendingPermit: null, phase: null, phaseDetail: null }
    }

    case "view": {
      const nowMs = Date.now()
      const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn, nowMs)
      const idx = messages.length - 1
      const tail = messages[idx]!
      session.nextToolSeq += 1
      const entry: ToolCallEntry = {
        id: `tool-${session.nextToolSeq}`,
        kind: "view",
        command: "",
        path: event.path,
        found: event.found,
        exit: null,
        timedOut: false,
        output: ""
      }
      messages[idx] = applyViewResultToMessage(tail, entry, nowMs)
      return { ...cur, seq, status: "running", messages, phase: null, phaseDetail: null }
    }

    case "ask": {
      // In oa-worker, MWW_ASK is emitted as a non-blocking command-started progress notice
      // (proc_start has already fired); real blocking approval gates emit MWW_PERMIT.
      // Mirror Desktop `cp_cmd_asked`: surface the command immediately as running in-place.
      if (event.command.trim().length > 0) {
        const nowMs = Date.now()
        const messages = ensureActiveAssistant(session, cur.messages, cur.activeTurn, nowMs)
        const idx = messages.length - 1
        const tail = messages[idx]!
        messages[idx] = applyRunningToolToMessage(tail, {
          kind: "command",
          command: event.command,
          nowMs
        })
        return { ...cur, seq, status: "running", messages, phase: null, phaseDetail: null }
      }
      return { ...cur, seq, status: "running", phase: null, phaseDetail: null }
    }

    case "permit":
      return {
        ...cur,
        seq,
        status: "waiting_approval",
        phase: null,
        phaseDetail: null,
        pendingPermit: {
          ticket: event.ticket,
          kind: "permit",
          question: event.question,
          title: event.title || (event.question ? "Question" : "Permission required"),
          command: event.command,
          options: [...event.options]
        }
      }

    case "todos":
      return { ...cur, seq, todos: [...event.todos] }

    case "stats": {
      const nextStats = {
        ttftMs: event.ttftMs,
        decodeMs: event.decodeMs,
        outputTokens: event.outputTokens
      }
      const messages = [...cur.messages]
      for (let i = messages.length - 1; i >= 0; i--) {
        const candidate = messages[i]!
        if (candidate.role === "assistant") {
          messages[i] = { ...candidate, stats: nextStats }
          break
        }
      }
      return {
        ...cur,
        seq,
        messages,
        stats: nextStats
      }
    }

    case "meta":
      return {
        ...cur,
        seq,
        title: event.title || cur.title
      }

    case "steer": {
      if (event.turnId && event.turnId.length > 0) {
        session.currentTurnId = event.turnId
      }
      if (event.text && event.text.trim().length > 0) {
        const turn = event.turn > 0 ? event.turn : cur.activeTurn
        const messages = appendSteerMessage(session, cur.messages, event.text, turn)
        return { ...cur, seq, status: "running", messages }
      }
      return { ...cur, seq }
    }

    case "ended": {
      const nowMs = Date.now()
      session.activeRoute = null
      session.activeTargetHostId = null
      session.activeTargetHostLabel = null
      session.activeTurnStartedAtMs = 0
      const messages = [...cur.messages]
      const last = messages[messages.length - 1]
      if (last && last.role === "assistant" && last.streaming) {
        messages[messages.length - 1] = settleMessageActivity(last, {
          ending: event.ending,
          finalText: event.text,
          nowMs
        })
      } else if (event.text.length > 0) {
        session.nextMsgSeq += 1
        messages.push({
          id: `msg-${session.nextMsgSeq}`,
          role: "assistant",
          turn: cur.activeTurn,
          thinking: "",
          text: event.text,
          tools: [],
          activity: [],
          ...(cur.model.length > 0 ? { model: cur.model } : {}),
          ending: event.ending,
          streaming: false
        })
      }
      const failed =
        event.ending === "failed" ||
        event.ending === "bad_replies" ||
        event.ending === "no_capacity" ||
        event.ending === "usage_limit"
      return {
        ...cur,
        seq,
        status: "ready",
        messages,
        pendingPermit: null,
        lastError: failed ? (event.text || event.ending) : null,
        phase: null,
        phaseDetail: null
      }
    }
  }
}

export type StartTurnInput = StartTurnRequest & {
  readonly extraPinnedContext?: string | undefined
}

export interface SessionContext {
  readonly accountId?: string | undefined
  readonly accountKind?: "person" | "dev" | undefined
  readonly workosUserId?: string | undefined
  readonly organizationId?: string | undefined
  readonly label?: string | undefined
  readonly email?: string | undefined
  readonly callbackUrl?: string | undefined
}

export interface RecoverTurnsSummary {
  readonly recovered: ReadonlyArray<{ readonly conversation: string; readonly turn: string; readonly attempt: number }>
  readonly skipped: ReadonlyArray<{ readonly conversation: string; readonly turn: string; readonly reason: string }>
}

export interface SwitchProviderResult {
  readonly ok: true
  readonly sessionId: string
  readonly handoff: PortableHandoffResult
  readonly record: ContextHandoffRecord
  readonly snapshot: SessionSnapshot
}

export interface RemotePrCheckoutOutcome {
  readonly attempted: boolean
  readonly checkedOut: boolean
  readonly prUrl: string | null
  readonly branch: string | null
  readonly error?: string | undefined
}

export type RemotePrCheckoutRunner = (input: {
  readonly sessionId: string
  readonly accountId: string
  readonly prUrl: string | null
  readonly branch: string | null
  readonly repoDir?: string | undefined
  readonly targetRuntimeId: string
}) => Effect.Effect<{ readonly checkedOut: boolean; readonly error?: string | undefined }>

export interface SwitchRuntimeResult {
  readonly ok: true
  readonly sessionId: string
  readonly fromRuntimeId: string | null
  readonly targetRuntimeId: string
  readonly targetRuntimeKind: AgentRuntimeKind
  readonly targetRuntimeLabel: string
  readonly handoff: PortableHandoffResult
  readonly record: ContextHandoffRecord
  readonly remotePrCheckout: RemotePrCheckoutOutcome
  readonly snapshot: SessionSnapshot
}

export interface HandoffTargetResult {
  readonly ok: true
  readonly sessionId: string
  readonly fromTarget: "cloud" | "desktop"
  readonly target: "cloud" | "desktop"
  readonly desktopHostId: string | null
  readonly desktopHostLabel: string | null
  readonly branchName: string
  readonly headSha: string
  readonly gitSnapshot: GitHandoffSnapshot
  readonly gitApply: GitHandoffApplyResult | null
  readonly patchStorageId: string | null
  readonly handoff: PortableHandoffResult
  readonly record: ContextHandoffRecord
  readonly snapshot: SessionSnapshot
}

export class SessionHub extends Context.Service<SessionHub, {
  readonly health: () => Effect.Effect<ExtendedHealthResponse>
  readonly getSnapshot: (
    sessionId: string,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<SessionSnapshot, SessionHubError>
  readonly subscribe: (
    sessionId: string,
    ctx?: SessionContext & { readonly afterSeq?: number | undefined } | undefined
  ) => Effect.Effect<Stream.Stream<SessionSnapshot>, SessionHubError>
  readonly startTurn: (
    sessionId: string,
    req: StartTurnInput,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<SessionSnapshot, SessionHubError>
  readonly approve: (
    sessionId: string,
    req: ApproveRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<SessionSnapshot, SessionHubError>
  readonly steer: (
    sessionId: string,
    req: SteerRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<SessionSnapshot, SessionHubError>
  readonly stop: (
    sessionId: string,
    req?: StopRequest | undefined,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<SessionSnapshot, SessionHubError>
  readonly listQueue: (
    sessionId: string,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<ReadonlyArray<QueuedTurnItem>, SessionHubError>
  readonly enqueueTurn: (
    sessionId: string,
    req: EnqueueTurnRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<
    {
      readonly item: QueuedTurnItem
      readonly queue: ReadonlyArray<QueuedTurnItem>
      readonly snapshot: SessionSnapshot
    },
    SessionHubError
  >
  readonly editQueuedTurn: (
    sessionId: string,
    queuedId: string,
    req: EditQueuedTurnRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<
    {
      readonly item: QueuedTurnItem
      readonly queue: ReadonlyArray<QueuedTurnItem>
      readonly snapshot: SessionSnapshot
    },
    SessionHubError
  >
  readonly removeQueuedTurn: (
    sessionId: string,
    queuedId: string,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<
    {
      readonly removed: boolean
      readonly queue: ReadonlyArray<QueuedTurnItem>
      readonly snapshot: SessionSnapshot
    },
    SessionHubError
  >
  readonly promoteQueuedTurn: (
    sessionId: string,
    queuedId: string,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<
    {
      readonly mode: "steered" | "started"
      readonly queue: ReadonlyArray<QueuedTurnItem>
      readonly snapshot: SessionSnapshot
    },
    SessionHubError
  >
  readonly recoverActiveTurns: (opts?: {
    readonly reason?: string | undefined
    readonly callbackUrl?: string | undefined
    readonly nowMs?: number | undefined
  }) => Effect.Effect<RecoverTurnsSummary, SessionHubError>
  readonly executeTurnSideEffect: <A, E>(opts: {
    readonly accountId: string
    readonly sessionId: string
    readonly turnId?: string | undefined
    readonly toolCallId?: string | undefined
    readonly idempotencyKey?: string | undefined
    readonly target: SideEffectTarget
    readonly toolName: string
    readonly args: unknown
    readonly summary?: string | undefined
    readonly verifiedRetry?: boolean | undefined
    readonly confirmationToken?: string | undefined
    readonly execute: (idempotencyKey: string) => Effect.Effect<A, E>
    readonly extractReceipt?: ((value: A) => SideEffectReceiptMetadata) | undefined
    readonly extractError?: ((error: E) => { readonly httpStatus?: number | undefined; readonly error: string }) | undefined
  }) => Effect.Effect<A, E | SideEffectBlockedError | SessionHubError>
  readonly getGoalState: (
    sessionId: string,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<GoalLifecycleState | null, SessionHubError>
  readonly getSessionRoutingHint?: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<{
    readonly route: TurnExecutionRoute | null
    readonly targetHostId: string | null
  } | null>
  readonly invalidateSessionCache?: (
    accountId: string,
    sessionId: string
  ) => Effect.Effect<void>
  readonly verifyGoalTurn: (
    sessionId: string,
    opts?: {
      readonly spec?: GoalSpecInput | undefined
      readonly assistantReply?: string | undefined
      readonly turnId?: string | undefined
      readonly cwd?: string | undefined
      readonly spentUsd?: number | undefined
      readonly requireStageB?: boolean | undefined
    },
    ctx?: SessionContext | undefined
  ) => Effect.Effect<
    { readonly state: GoalLifecycleState; readonly report: GoalVerificationReport },
    SessionHubError
  >
  readonly switchProvider: (
    sessionId: string,
    req: SwitchProviderRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<SwitchProviderResult, SessionHubError>
  readonly switchRuntime: (
    sessionId: string,
    req: SwitchRuntimeRequest,
    ctx?: SessionContext | undefined,
    opts?: {
      readonly checkoutRemotePrBranch?: RemotePrCheckoutRunner | undefined
    } | undefined
  ) => Effect.Effect<SwitchRuntimeResult, SessionHubError>
  readonly handoffTarget: (
    sessionId: string,
    req: HandoffTargetRequest,
    ctx?: SessionContext | undefined
  ) => Effect.Effect<HandoffTargetResult, SessionHubError>
}>()("oa-spike/SessionHub") {
  static readonly layer = Layer.effect(
    SessionHub,
    Effect.gen(function*() {
      const store = yield* SessionEventStore
      const backend = yield* WorkerBackend
      const envStore = yield* Effect.serviceOption(EnvironmentStore)
      const desktopHostHubOpt = yield* Effect.serviceOption(DesktopHostHub)
      const teamProjectStore = yield* Effect.serviceOption(TeamProjectStore)
      const projectWorkspaceStore = yield* Effect.serviceOption(ProjectWorkspaceStore)
      const ghStoreOpt = yield* Effect.serviceOption(GitHubConnectionStore)
      const workosOpt = yield* Effect.serviceOption(WorkOSService)
      const ghPrServiceOpt = yield* Effect.serviceOption(GitHubPrService)
      const mcpVaultOpt = yield* Effect.serviceOption(McpCredentialVault)
      const mcpGatewayOpt = yield* Effect.serviceOption(McpGateway)
      const memoryLedgerStoreOpt = yield* Effect.serviceOption(MemoryLedgerStore)
      const providerAccountServiceOpt = yield* Effect.serviceOption(ProviderAccountService)
      const agentRuntimeStoreOpt = yield* Effect.serviceOption(AgentRuntimeStore)
      const workspaceServiceOpt = yield* Effect.serviceOption(WorkspaceService)
      const mobilePushOpt = yield* Effect.serviceOption(MobilePushService)
      const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
      const fireLoopMonitorOpt = yield* Effect.serviceOption(FireLoopMonitor)
      const fireLoopMonitor =
        fireLoopMonitorOpt._tag === "Some" ? fireLoopMonitorOpt.value : FireLoopMonitor.make()
      const uploadStoreOpt = yield* Effect.serviceOption(SessionUploadStore)
      const goalVerifierOpt = yield* Effect.serviceOption(GoalVerifier)
      const goalVerifier =
        goalVerifierOpt._tag === "Some" ? goalVerifierOpt.value : GoalVerifier.makeFromEnv()

      const resolveControlPlaneCallbackOrigin = (callbackUrl?: string | undefined): string | undefined => {
        const candidates = [
          callbackUrl ?? "",
          process.env["OA_PUBLIC_ORIGIN"] ?? "",
          process.env["OA_CONTROL_PLANE_ORIGIN"] ?? ""
        ]
        for (const raw of candidates) {
          const trimmed = raw.trim()
          if (!trimmed) continue
          try {
            return new URL(trimmed).origin
          } catch {
            // try next
          }
        }
        return undefined
      }

      const resolveProviderExecutionForTurn = (params: {
        readonly accountId: string
        readonly providerAccountId: string
        readonly harness: ProviderHarness
        readonly target: "cloud" | "local"
        readonly callbackUrl?: string | undefined
      }): Effect.Effect<SandboxProviderExecution | undefined, SessionHubError> =>
        Effect.gen(function*() {
          if (
            providerAccountServiceOpt._tag !== "Some" ||
            params.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID
          ) {
            return undefined
          }
          const resolved = yield* providerAccountServiceOpt.value
            .resolveCredentialsForExecution(params.accountId, params.providerAccountId, {
              target: params.target
            })
            .pipe(
              Effect.mapError((err: ProviderAccountError) => new SessionHubError(err.message, err.status))
            )
          const serialized = yield* serializeResolvedCredentialsForExecution(resolved).pipe(
            Effect.mapError((err: ProviderAccountError) => new SessionHubError(err.message, err.status))
          )
          const cpOrigin = resolveControlPlaneCallbackOrigin(params.callbackUrl)
          return {
            providerAccountId: params.providerAccountId,
            provider: resolved.provider,
            harness: params.harness,
            authKind: resolved.account.authKind,
            ...(resolved.account.backend !== undefined ? { backend: resolved.account.backend } : {}),
            ...(cpOrigin !== undefined
              ? {
                  tokenBrokerUrl: `${cpOrigin}/api/internal/sandbox/provider-token`,
                  statusCallbackUrl: `${cpOrigin}/api/internal/sandbox/provider-status`
                }
              : {}),
            credentials: serialized.credential
          }
        })

      const resolvePinnedMemoryContext = (params: {
        readonly accountId: string
        readonly projectId?: string | undefined
        readonly teamId?: string | undefined
        readonly query?: string | undefined
        readonly memoryProxyAvailable: boolean
      }): Effect.Effect<PinnedMemoryContextInput | undefined> =>
        Effect.gen(function*() {
          if (memoryLedgerStoreOpt._tag !== "Some") return undefined
          const memStore = memoryLedgerStoreOpt.value
          const scopes: Array<MemoryScopeTarget> = [
            { scope: "user", ownerKey: params.accountId }
          ]
          const cleanProjectId = (params.projectId ?? "").trim()
          if (cleanProjectId.length > 0) {
            scopes.push({ scope: "project", ownerKey: cleanProjectId })
          }
          const cleanTeamId = (params.teamId ?? "").trim()
          if (cleanTeamId.length > 0) {
            scopes.push({ scope: "team", ownerKey: cleanTeamId })
          }

          const res = yield* memStore
            .searchFacts(params.accountId, {
              scopes,
              limit: 100
            })
            .pipe(Effect.orElseSucceed(() => null))

          if (res === null) {
            return params.memoryProxyAvailable
              ? { facts: [], conflicts: [], memoryProxyAvailable: true }
              : undefined
          }

          // Defense-in-depth: never expose redacted/empty or non-current facts.
          const activeFacts = res.facts
            .map((r) => r.fact)
            .filter((f) => f.state === "current" && f.text.trim().length > 0)

          let orderedFacts = activeFacts
          const trimmedQuery = (params.query ?? "").trim()
          if (trimmedQuery.length > 0 && activeFacts.length > 1) {
            const matched = rankMemoryFacts(activeFacts, trimmedQuery, activeFacts.length)
            if (matched.length > 0) {
              const matchedIds = new Set(matched.map((m) => m.fact.factId))
              orderedFacts = [
                ...matched.map((m) => m.fact),
                ...activeFacts.filter((f) => !matchedIds.has(f.factId))
              ]
            }
          }

          const facts: ReadonlyArray<PinnedMemoryFactInput> = orderedFacts.map((f) => ({
            scope: f.scope,
            ownerKey: f.ownerKey,
            key: f.key,
            version: f.version,
            text: f.text,
            state: f.state
          }))

          const conflicts: ReadonlyArray<PinnedMemoryConflictInput> = res.conflicts
            .filter((c) => c.versions.length > 0)
            .map((c) => ({
              scope: c.scope,
              ownerKey: c.ownerKey,
              key: c.key,
              versions: c.versions.map((v) => ({
                version: v.version,
                text: v.text
              }))
            }))

          if (facts.length === 0 && conflicts.length === 0 && !params.memoryProxyAvailable) {
            return undefined
          }

          return {
            facts,
            conflicts,
            memoryProxyAvailable: params.memoryProxyAvailable
          }
        })

      const resolveControlPlanePublicOrigin = (): string => {
        const explicit = (
          process.env["OA_PUBLIC_ORIGIN"] ??
          process.env["OA_CONTROL_PLANE_ORIGIN"] ??
          ""
        ).trim()
        if (explicit.length > 0) return explicit.replace(/\/+$/, "")
        const vercelUrl = (process.env["VERCEL_URL"] ?? "").trim()
        if (vercelUrl.length > 0) {
          return vercelUrl.startsWith("http") ? vercelUrl.replace(/\/+$/, "") : `https://${vercelUrl}`
        }
        return "https://openagents.com"
      }

      const resolveLiveProjectMcpContext = (
        accountId: string,
        projectId: string,
        wsConnectors: ReadonlyArray<{
          readonly connectorSlug: string
          readonly name: string
          readonly category: string
          readonly enabled: boolean
          readonly liveToolsMounted?: boolean | undefined
        }>
      ) =>
        Effect.gen(function*() {
          if (mcpVaultOpt._tag !== "Some" || mcpGatewayOpt._tag !== "Some") {
            const baseLive = filterLiveMountedConnectors(wsConnectors).map((c) => ({
              id: c.connectorSlug,
              name: c.name,
              category: c.category
            }))
            return { liveConnectors: baseLive, mcpProxyAvailable: false }
          }

          const vault = mcpVaultOpt.value
          const gateway = mcpGatewayOpt.value
          const vaultConnectors = yield* vault
            .listConnectors(accountId, projectId)
            .pipe(Effect.orElseSucceed(() => []))

          const readyVault = vaultConnectors.filter(
            (c) =>
              c.enabled &&
              (c.authMode === "none" ||
                (c.authMode === "bearer" && c.hasBearerToken) ||
                (c.authMode === "oauth" && c.hasOAuthToken))
          )

          if (readyVault.length === 0) {
            const baseLive = filterLiveMountedConnectors(wsConnectors).map((c) => ({
              id: c.connectorSlug,
              name: c.name,
              category: c.category
            }))
            return { liveConnectors: baseLive, mcpProxyAvailable: false }
          }

          const listed = yield* gateway
            .listProjectTools({
              accountId,
              projectId,
              publicOrigin: resolveControlPlanePublicOrigin()
            })
            .pipe(Effect.orElseSucceed(() => null))

          if (!listed) {
            const baseLive = filterLiveMountedConnectors(wsConnectors).map((c) => ({
              id: c.connectorSlug,
              name: c.name,
              category: c.category
            }))
            return { liveConnectors: baseLive, mcpProxyAvailable: false }
          }

          const blockedIds = new Set<string>([
            ...listed.authRequired.map((a) => a.connectorId),
            ...listed.errors.map((e) => e.connectorId)
          ])
          const healthList = yield* gateway
            .listProjectConnectorHealth(accountId, projectId)
            .pipe(Effect.orElseSucceed(() => []))
          for (const h of healthList) {
            if (h.state === "open") blockedIds.add(h.connectorId)
          }

          const toolsByConnector = new Map<string, Array<GatewayToolDescriptor>>()
          for (const tool of listed.tools) {
            const arr = toolsByConnector.get(tool.connectorId) ?? []
            arr.push(tool)
            toolsByConnector.set(tool.connectorId, arr)
          }

          const liveVault = readyVault.filter((c) => !blockedIds.has(c.id))
          const matchedVaultIds = new Set<string>()

          const enrichedWs = wsConnectors.map((base) => {
            const match = liveVault.find(
              (v) =>
                v.id.toLowerCase() === base.connectorSlug.toLowerCase() ||
                v.name.toLowerCase() === base.name.toLowerCase()
            )
            if (!match) return { ...base, tools: undefined as ReadonlyArray<GatewayToolDescriptor> | undefined }
            matchedVaultIds.add(match.id)
            return {
              ...base,
              liveToolsMounted: true,
              tools: toolsByConnector.get(match.id) ?? []
            }
          })

          const mergedLive: Array<{
            readonly id: string
            readonly name: string
            readonly category: string
            readonly tools?: ReadonlyArray<{
              readonly qualifiedName: string
              readonly description?: string | undefined
            }> | undefined
          }> = filterLiveMountedConnectors(enrichedWs).map((c) => ({
            id: c.connectorSlug,
            name: c.name,
            category: c.category,
            ...(c.tools && c.tools.length > 0
              ? {
                  tools: c.tools.map((t) => ({
                    qualifiedName: t.qualifiedName,
                    ...(t.description !== undefined ? { description: t.description } : {})
                  }))
                }
              : {})
          }))

          for (const v of liveVault) {
            if (matchedVaultIds.has(v.id)) continue
            const vTools = toolsByConnector.get(v.id) ?? []
            mergedLive.push({
              id: v.id,
              name: v.name,
              category: "MCP",
              ...(vTools.length > 0
                ? {
                    tools: vTools.map((t) => ({
                      qualifiedName: t.qualifiedName,
                      ...(t.description !== undefined ? { description: t.description } : {})
                    }))
                  }
                : {})
            })
          }

          return {
            liveConnectors: mergedLive,
            mcpProxyAvailable: liveVault.length > 0
          }
        })

      let hubStartTurn:
        | ((
          sessionId: string,
          req: StartTurnRequest,
          ctx?: SessionContext | undefined
        ) => Effect.Effect<SessionSnapshot, SessionHubError>)
        | null = null

      const syncProjectThreadEvent = (
        managed: ManagedSession,
        ev: WorkerEvent,
        extra?: {
          readonly verificationReport?: GoalVerificationReport | undefined
          readonly goalSpec?: GoalSpec | undefined
        }
      ) => {
        if (projectWorkspaceStore._tag !== "Some") return
        const projId = managed.snapshot.projectId
        if (!projId || projId.trim().length === 0) return
        if (managed.sessionId.startsWith("coord_")) return
        const ws = projectWorkspaceStore.value

        void Effect.runPromise(
          handleProjectWorkerEvent(
            {
              workspaceStore: ws,
              eventStore: store,
              goalVerifier,
              onGoalReopen: (reopen) =>
                Effect.gen(function*() {
                  if (hubStartTurn === null) return
                  yield* hubStartTurn(
                    reopen.conversationId,
                    {
                      task: reopen.reopenPrompt,
                      projectId: reopen.projectId,
                      ...(reopen.branchName.trim().length > 0
                        ? { branchName: reopen.branchName }
                        : {}),
                      goalSpec: reopen.spec
                    },
                    {
                      accountId: reopen.accountId,
                      accountKind: managed.accountKind
                    }
                  ).pipe(Effect.ignore)
                }),
              onPrUrlDetected: (prEvent) =>
                Effect.gen(function*() {
                  if (ghPrServiceOpt._tag !== "Some") return
                  const gh = ghPrServiceOpt.value
                  const token = yield* gh.resolveToken(prEvent.accountId)
                  if (!token) return
                  const synced = yield* gh
                    .syncPullRequest(token, {
                      repoSlug: prEvent.repoSlug,
                      prNumber: prEvent.prNumber
                    })
                    .pipe(Effect.orElseSucceed(() => null))
                  if (!synced) return
                  yield* ws
                    .upsertPullRequest(prEvent.accountId, prEvent.projectId, {
                      conversationId: prEvent.conversationId,
                      repoSlug: synced.repoSlug,
                      prNumber: synced.prNumber,
                      title: synced.title,
                      url: synced.url,
                      branchName: synced.branchName,
                      status: synced.status,
                      additions: synced.additions,
                      deletions: synced.deletions,
                      ciPassed: synced.ciPassed,
                      ciInProgress: synced.ciInProgress,
                      ciFailed: synced.ciFailed
                    })
                    .pipe(Effect.ignore)
                }),
              onScheduleAutoContinue: (autoEvent) =>
                Effect.sync(() => {
                  const timer = setTimeout(() => {
                    if (hubStartTurn === null) return
                    const runTurn = hubStartTurn
                    void Effect.runPromise(
                      Effect.gen(function*() {
                        const latestWs = yield* ws
                          .getWorkspace(autoEvent.accountId, autoEvent.projectId)
                          .pipe(Effect.orElseSucceed(() => null))
                        if (
                          !latestWs ||
                          latestWs.project.paused === true ||
                          latestWs.project.autoContinueOnLimitReset === false
                        ) {
                          return
                        }
                        yield* ws
                          .updateThreadState(
                            autoEvent.accountId,
                            autoEvent.projectId,
                            autoEvent.conversationId,
                            {
                              triageState: "working",
                              triageSummary: "Resumed automatically after usage limit reset",
                              unread: false
                            }
                          )
                          .pipe(Effect.ignore)
                        yield* runTurn(
                          autoEvent.conversationId,
                          {
                            task: "Usage limits have reset — please continue cleanly from where you left off.",
                            projectId: autoEvent.projectId,
                            ...(autoEvent.branchName.trim().length > 0
                              ? { branchName: autoEvent.branchName }
                              : {})
                          },
                          {
                            accountId: autoEvent.accountId,
                            accountKind: managed.accountKind
                          }
                        ).pipe(Effect.ignore)
                      }).pipe(Effect.ignore)
                    )
                  }, autoEvent.delayMs)
                  if (typeof timer.unref === "function") timer.unref()
                }),
              onDrainThread: (thread) =>
                Effect.gen(function*() {
                  if (hubStartTurn === null) return
                  const events = yield* store
                    .listEvents(managed.accountId, thread.conversationId, undefined, 20)
                    .pipe(Effect.orElseSucceed(() => []))
                  const firstUser = events.find(
                    (e) => e.kind === "user_message" && e.text.trim().length > 0
                  )
                  const queuedPrompt = firstUser?.text.trim() || thread.title
                  if (queuedPrompt.length === 0) return
                  yield* ws
                    .updateThreadState(managed.accountId, thread.projectId, thread.conversationId, {
                      triageState: "working",
                      triageSummary: "Dequeued and started automatically",
                      unread: false
                    })
                    .pipe(Effect.ignore)
                  yield* hubStartTurn(
                    thread.conversationId,
                    {
                      task: queuedPrompt,
                      projectId: thread.projectId,
                      branchName: thread.branchName,
                      ...(thread.model.trim().length > 0 ? { model: thread.model } : {}),
                      effort: thread.effort
                    },
                    {
                      accountId: managed.accountId,
                      accountKind: managed.accountKind
                    }
                  ).pipe(Effect.ignore)
                })
            },
            {
              accountId: managed.accountId,
              projectId: projId,
              conversationId: managed.sessionId,
              event: ev,
              snapshot: managed.snapshot,
              cwd: managed.snapshot.cwd || undefined,
              turnId: managed.currentTurnId || undefined,
              ...(extra?.verificationReport !== undefined
                ? { verificationReport: extra.verificationReport }
                : {}),
              ...(extra?.goalSpec !== undefined ? { goalSpec: extra.goalSpec } : {})
            }
          ).pipe(Effect.ignore)
        )
      }

      const sessions = new Map<string, ManagedSession>()
      const pendingAttach = new Map<string, Promise<ManagedSession>>()

      const sessionKey = (accountId: string, sessionId: string) => `${accountId}\0${sessionId}`
      const resolveAccount = (ctx?: SessionContext | undefined) => ctx?.accountId || "acct_local_dev"
      const resolveKind = (ctx?: SessionContext | undefined): "person" | "dev" => ctx?.accountKind ?? "dev"

      const publish = (session: ManagedSession, next: SessionSnapshot) => {
        session.lastActiveAt = Date.now()
        session.snapshot = next
        Effect.runSync(PubSub.publish(session.pubsub, next))
      }

      const evictIdleRemoteSessions = (
        accountId: string,
        keepKey: string
      ): Effect.Effect<void> =>
        Effect.gen(function*() {
          if (backend.mode !== "remote_sandbox") return
          const attached = Array.from(sessions.entries()).filter(
            ([k, s]) => k !== keepKey && s.accountId === accountId && s.worker !== null
          )
          if (attached.length < SB_MAX_PER_ACCT) return
          // Only evict truly idle sessions with ZERO active SSE subscribers so live
          // viewers never get evicted into a reconnect/reattach storm.
          const idleCandidates = attached
            .filter(
              ([, s]) =>
                s.subscribers === 0 &&
                s.snapshot.status !== "running" &&
                s.snapshot.status !== "waiting_approval"
            )
            .sort(([, a], [, b]) => a.lastActiveAt - b.lastActiveAt)
          const needToFree = attached.length - SB_MAX_PER_ACCT + 1
          for (const [oldKey, oldSession] of idleCandidates.slice(0, needToFree)) {
            const oldWorker = oldSession.worker
            oldSession.worker = null
            sessions.delete(oldKey)
            if (oldWorker?.detach) {
              yield* oldWorker.detach().pipe(Effect.ignore)
            }
            yield* Scope.close(oldSession.scope, Exit.void).pipe(Effect.ignore)
          }
        })

      const persistWorkerEvent = (session: ManagedSession, ev: WorkerEvent) => {
        const cloudEv = workerEventToCloudEventInput(ev)
        if (!cloudEv) return
        const compute = session.worker?.mode === "local_worker" ? "local" : "sandbox"
        const turnId = session.currentTurnId
        const model = session.snapshot.model
        const cwd = session.snapshot.cwd
        session.persistChain = session.persistChain.then(() =>
          Effect.runPromise(
            store
              .appendEvent(session.accountId, {
                conversation: session.sessionId,
                turn: turnId,
                event: cloudEv,
                compute,
                model,
                costMsat: 0,
                sourceDevice: "web",
                workspace: cwd
              })
              .pipe(Effect.ignore)
          )
        )
      }

      const syncManagedFromStore = (
        managed: ManagedSession,
        viewerAccountId?: string | undefined
      ): Effect.Effect<boolean, SessionHubError> =>
        Effect.gen(function*() {
          const lookupAccount = viewerAccountId ?? managed.accountId
          const conv = yield* store
            .getConversation(lookupAccount, managed.sessionId)
            .pipe(Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status)))
          if (!conv) return false
          const hasNewEvents = conv.lastEventId > managed.lastDbEventId
          const hasNewTitle = conv.title.length > 0 && conv.title !== managed.snapshot.title
          const hasNewScope =
            (conv.teamId ?? undefined) !== (managed.snapshot.teamId ?? undefined) ||
            (conv.projectId ?? undefined) !== (managed.snapshot.projectId ?? undefined) ||
            (conv.executionTarget ?? undefined) !== (managed.snapshot.executionTarget ?? undefined) ||
            (conv.desktopHostId ?? undefined) !== (managed.snapshot.desktopHostId ?? undefined) ||
            (conv.branchName ?? undefined) !== (managed.snapshot.branchName ?? undefined)
          if (!hasNewEvents && !hasNewTitle && !hasNewScope) return false

          const persistedEvents = yield* loadAllConversationEvents(
            store,
            lookupAccount,
            managed.sessionId
          ).pipe(Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status)))

          const folded = foldCloudEventsToSnapshot(managed.sessionId, conv, persistedEvents, {
            defaultCwd: managed.snapshot.cwd || defaultCwd(),
            defaultModel: managed.snapshot.model,
            workerPid: managed.worker?.pid ?? null,
            nowMs: Date.now()
          })
          const maxEvId = Math.max(
            conv.lastEventId,
            persistedEvents.length > 0 ? persistedEvents[persistedEvents.length - 1]!.eventId : 0
          )
          const lastEvTs =
            persistedEvents.length > 0
              ? persistedEvents[persistedEvents.length - 1]!.createdAtMs
              : conv.updatedAtMs
          managed.lastDbEventId = Math.max(managed.lastDbEventId, maxEvId)
          if (lastEvTs > managed.lastEventAtMs) managed.lastEventAtMs = lastEvTs
          managed.nextMsgSeq = folded.messages.length
          managed.nextToolSeq = folded.messages.reduce((sum, m) => sum + m.tools.length, 0)
          managed.queuedTurns = [...(folded.queuedTurns ?? [])]
          if (persistedEvents.length > 0) {
            const lastTurn = persistedEvents[persistedEvents.length - 1]!.turn
            if (lastTurn.length > 0) managed.currentTurnId = lastTurn
          }
          publish(managed, {
            ...folded,
            seq: Math.max(managed.snapshot.seq + 1, folded.seq),
            todos: managed.snapshot.todos,
            queuedTurns: [...managed.queuedTurns]
          })
          return true
        })

      const ensureManaged = (
        accountId: string,
        sessionId: string,
        requestedCwd?: string,
        opts?: { readonly createIfMissing?: boolean | undefined }
      ): Effect.Effect<ManagedSession, SessionHubError> =>
        Effect.gen(function*() {
          const cwd = requestedCwd && requestedCwd.length > 0 ? requestedCwd : defaultCwd()
          const foundConv = yield* store
            .getConversation(accountId, sessionId)
            .pipe(Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status)))

          // Share ONE canonical ManagedSession per conversation owner so teammates viewing
          // a team/project chat never split PubSub or create duplicate shadow rows.
          const ownerAccountId = foundConv?.account ?? accountId
          const key = sessionKey(ownerAccountId, sessionId)
          const existing = sessions.get(key)
          if (existing) {
            if (existing.worker === null) {
              yield* syncManagedFromStore(existing, accountId)
            }
            return existing
          }

          const conv =
            foundConv !== null
              ? foundConv
              : opts?.createIfMissing === true
                ? yield* store
                  .ensureConversation(accountId, sessionId, { workspace: cwd, sourceDevice: "web" })
                  .pipe(
                    Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status))
                  )
                : null

          const persistedEvents =
            conv !== null
              ? yield* loadAllConversationEvents(store, accountId, sessionId).pipe(
                Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status))
              )
              : []

          const folded = foldCloudEventsToSnapshot(sessionId, conv, persistedEvents, {
            defaultCwd: cwd,
            workerPid: null,
            nowMs: Date.now()
          })
          if (
            conv !== null &&
            typeof conv.activeTurnId === "string" &&
            conv.activeTurnId.trim().length > 0 &&
            folded.status === "ready" &&
            isTurnActivityStale(
              persistedEvents.length > 0
                ? persistedEvents[persistedEvents.length - 1]!.createdAtMs
                : conv.updatedAtMs
            )
          ) {
            const staleTurnId = conv.activeTurnId.trim()
            const settleAtMs =
              persistedEvents.length > 0 && persistedEvents[persistedEvents.length - 1]!.createdAtMs > 0
                ? persistedEvents[persistedEvents.length - 1]!.createdAtMs
                : conv.updatedAtMs
            const alreadyHasTerminal = persistedEvents.some(
              (ev) =>
                ev.turn === staleTurnId &&
                (ev.kind === "completed" || ev.kind === "failed" || ev.kind === "cancelled")
            )
            if (!alreadyHasTerminal) {
              yield* store
                .appendEvent(ownerAccountId, {
                  conversation: sessionId,
                  turn: staleTurnId,
                  event: {
                    kind: "cancelled",
                    text: "",
                    stopReason: "interrupted",
                    createdAtMs: settleAtMs
                  },
                  compute: "sandbox",
                  model: folded.model,
                  sourceDevice: "control_plane",
                  workspace: conv.workspace
                })
                .pipe(Effect.ignore)
            }
            yield* store
              .updateTurnState(ownerAccountId, staleTurnId, {
                state: TURN_STATE_CANCELLED,
                stopReason: "interrupted",
                updatedAtMs: settleAtMs
              })
              .pipe(Effect.ignore)
          }
          const maxEvId = Math.max(
            conv?.lastEventId ?? 0,
            persistedEvents.length > 0 ? persistedEvents[persistedEvents.length - 1]!.eventId : 0
          )
          const lastTurn =
            persistedEvents.length > 0 && persistedEvents[persistedEvents.length - 1]!.turn.length > 0
              ? persistedEvents[persistedEvents.length - 1]!.turn
              : makeTurnId()

          const lastEvTs =
            persistedEvents.length > 0
              ? persistedEvents[persistedEvents.length - 1]!.createdAtMs
              : (conv?.updatedAtMs ?? 0)
          const sessionScope = yield* Scope.make()
          const pubsub = yield* PubSub.sliding<SessionSnapshot>(256)
          const hadCloudClonePhase = persistedEvents.some(
            (ev) =>
              ev.kind === "started" &&
              (ev.stopReason === "phase:cloning_repos" || ev.stopReason === "phase:hydrating_repos")
          )
          const hadConnectedDeviceRoute = persistedEvents.some(
            (ev) =>
              ev.kind === "user_message" &&
              ev.stopReason.startsWith("route:connected_device:")
          )
          const hadWorkspaceTools =
            hadCloudClonePhase ||
            (!hadConnectedDeviceRoute &&
              folded.messages.some(
                (m) =>
                  m.role === "assistant" &&
                  (m.tools.length > 0 ||
                    (m.activity?.some((a) => a.kind === "command" || a.kind === "view") ?? false))
              ))
          const canonicalAccountId = conv?.account ?? accountId
          const canonicalKey = sessionKey(canonicalAccountId, sessionId)
          const managed: ManagedSession = {
            accountId: canonicalAccountId,
            sessionId,
            pubsub,
            scope: sessionScope,
            snapshot: folded,
            worker: null,
            currentTurnId: lastTurn,
            lastDbEventId: maxEvId,
            lastEventAtMs: lastEvTs,
            nextMsgSeq: folded.messages.length,
            nextToolSeq: folded.messages.reduce((sum, m) => sum + m.tools.length, 0),
            subscribers: 0,
            lastActiveAt: Date.now(),
            accountKind: "dev",
            sandboxBooted: hadWorkspaceTools,
            activeRoute: null,
            activeTargetHostId: null,
            activeTargetHostLabel: null,
            activeTurnStartedAtMs: 0,
            reconnectTimer: null,
            persistChain: Promise.resolve(),
            goalState: null,
            goalAuditChain: Promise.resolve(),
            activeProviderAccountId: folded.providerAccountId ?? MANAGED_PROVIDER_ACCOUNT_ID,
            activeProviderLabel: folded.providerLabel ?? "OpenAgents Managed",
            activeRuntimeId: folded.runtimeId ?? null,
            activeRuntimeKind: folded.runtimeKind ?? null,
            activeRuntimeLabel: folded.runtimeLabel ?? null,
            activeRuntimeCapabilities: folded.runtimeCapabilities ?? null,
            activeHarness: isProviderHarness(folded.harness) ? folded.harness : "oa-worker",
            activeProviderRateLimited: false,
            activeExecutionTarget:
              conv?.executionTarget === "cloud" || conv?.executionTarget === "desktop"
                ? conv.executionTarget
                : folded.executionTarget ?? null,
            activeDesktopHostId: conv?.desktopHostId ?? folded.desktopHostId ?? null,
            activeBranchName: conv?.branchName ?? folded.branchName ?? null,
            pendingHandoffRecall: null,
            pendingHandoffGitContext: null,
            pendingHandoffModelContextWindow: null,
            pendingHandoffTokenBudget: null,
            pendingHandoffCheckpoint: null,
            pendingHandoffCheckpointStorageId: null,
            forceNextRecall: false,
            queuedTurns: [...(folded.queuedTurns ?? [])],
            drainingQueue: false,
            fireLoopHaltedTurnId: null,
            lastFireLoopVerdict: null
          }
          sessions.set(canonicalKey, managed)
          return managed
        })

      const persistQueuedTurns = (
        managed: ManagedSession
      ): Effect.Effect<SessionSnapshot> =>
        Effect.gen(function*() {
          const snapshotQueue = [...managed.queuedTurns]
          const nextSnap: SessionSnapshot = {
            ...managed.snapshot,
            seq: managed.snapshot.seq + 1,
            queuedTurns: snapshotQueue
          }
          publish(managed, nextSnap)
          const appended = yield* store
            .appendEvent(managed.accountId, {
              conversation: managed.sessionId,
              turn: managed.currentTurnId || makeTurnId(),
              event: {
                kind: "unknown",
                stopReason: QUEUED_TURNS_TOOL_NAME,
                toolName: QUEUED_TURNS_TOOL_NAME,
                toolArgs: encodeQueuedTurnsToolArgs(snapshotQueue),
                createdAtMs: Date.now()
              },
              compute: managed.worker?.mode === "local_worker" ? "local" : "sandbox",
              model: managed.snapshot.model,
              costMsat: 0,
              sourceDevice: "web",
              workspace: managed.snapshot.cwd
            })
            .pipe(Effect.orElseSucceed(() => null))
          if (appended && appended.eventId > managed.lastDbEventId) {
            managed.lastDbEventId = appended.eventId
            managed.lastEventAtMs = appended.createdAtMs
          }
          return managed.snapshot
        })

      const drainNextQueuedTurn = (
        managed: ManagedSession
      ): Effect.Effect<void> =>
        Effect.gen(function*() {
          if (managed.drainingQueue || managed.queuedTurns.length === 0 || hubStartTurn === null) {
            return
          }
          managed.drainingQueue = true
          const nextItem = managed.queuedTurns.shift()
          if (!nextItem) {
            managed.drainingQueue = false
            return
          }
          yield* persistQueuedTurns(managed)
          const startReq: StartTurnRequest = {
            task: nextItem.text,
            ...(nextItem.attachments && nextItem.attachments.length > 0
              ? { attachments: [...nextItem.attachments] }
              : {}),
            ...(nextItem.fileAttachments && nextItem.fileAttachments.length > 0
              ? { fileAttachments: [...nextItem.fileAttachments] }
              : {}),
            ...(nextItem.contextChips && nextItem.contextChips.length > 0
              ? { contextChips: [...nextItem.contextChips] }
              : {}),
            ...(nextItem.model !== undefined ? { model: nextItem.model } : {}),
            ...(nextItem.effort !== undefined ? { effort: nextItem.effort } : {}),
            ...(nextItem.mode !== undefined ? { mode: nextItem.mode } : {}),
            ...(nextItem.gated !== undefined ? { gated: nextItem.gated } : {}),
            ...(nextItem.environmentId !== undefined
              ? { environmentId: nextItem.environmentId }
              : {}),
            ...(nextItem.teamId !== undefined ? { teamId: nextItem.teamId } : {}),
            ...(nextItem.projectId !== undefined ? { projectId: nextItem.projectId } : {})
          }
          yield* hubStartTurn(managed.sessionId, startReq, {
            accountId: managed.accountId,
            accountKind: managed.accountKind,
            callbackUrl: managed.lastCallbackUrl
          }).pipe(Effect.ignore)
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              managed.drainingQueue = false
            })
          )
        )

      const resolveStoredGitAuth = (
        accountId: string,
        ctx?: SessionContext | undefined
      ): Effect.Effect<SandboxGitAuth | undefined> =>
        Effect.gen(function*() {
          if (workosOpt._tag === "Some" && workosOpt.value.enabled && ctx?.workosUserId) {
            const creds = yield* workosOpt.value
              .getGitHubCredentials({
                userId: ctx.workosUserId,
                organizationId: ctx.organizationId,
                fallbackName: ctx.label,
                fallbackEmail: ctx.email
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (creds !== null) {
              return {
                token: Redacted.value(creds.token),
                login: creds.login,
                name: creds.name,
                email: creds.email
              }
            }
          }
          if (ghStoreOpt._tag === "Some") {
            const stored = yield* ghStoreOpt.value
              .get(accountId)
              .pipe(Effect.orElseSucceed(() => null))
            if (stored !== null) {
              return {
                token: Redacted.value(stored.token),
                login: stored.login || "x-access-token",
                name: stored.name || ctx?.label || "OpenAgents User",
                email: stored.email || ctx?.email || "user@openagents.com"
              }
            }
          }
          return undefined
        })

      const recoverDurableTurn = (
        turn: DurableTurnRecord,
        reason: string,
        opts?: {
          readonly callbackUrl?: string | undefined
          readonly nowMs?: number | undefined
          readonly cooldownMs?: number | undefined
          readonly attachedWorker?: AttachedWorkerSession | undefined
        }
      ): Effect.Effect<
        { readonly resumed: boolean; readonly reason: string; readonly attempt: number },
        SessionHubError
      > =>
        Effect.gen(function*() {
          if (turn.compute === "local" || turn.request.local === true) {
            return { resumed: false, reason: "local_compute", attempt: turn.snapshot.resumeAttempts }
          }
          if (backend.mode !== "remote_sandbox" || (backend.direct === undefined && opts?.attachedWorker === undefined)) {
            return { resumed: false, reason: "backend_not_remote", attempt: turn.snapshot.resumeAttempts }
          }
          const claim = yield* store
            .claimTurnForResume(turn.account, turn.id, {
              reason,
              nowMs: opts?.nowMs,
              maxAttempts: MAX_AUTO_RESUME_ATTEMPTS,
              cooldownMs: opts?.cooldownMs ?? AUTO_RESUME_COOLDOWN_MS
            })
            .pipe(Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status)))

          if (!claim.claimed || claim.turn === null) {
            return { resumed: false, reason: claim.reason, attempt: claim.attempt }
          }

          const claimedTurn = claim.turn
          const persistedEvents = yield* loadAllConversationEvents(
            store,
            claimedTurn.account,
            claimedTurn.conversation
          ).pipe(Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status)))

          const priorEvents = persistedEvents.filter((ev) => ev.turn !== claimedTurn.id)
          const priorSnap = foldCloudEventsToSnapshot(claimedTurn.conversation, null, priorEvents)
          const recall = buildRecallHistory(priorSnap.messages)
          const summary = summarizeInterruptedTurnEvents(persistedEvents, claimedTurn.id)

          const resumeConvMeta = yield* store
            .getConversation(claimedTurn.account, claimedTurn.conversation)
            .pipe(Effect.orElseSucceed(() => null))
          const resumeProject =
            resumeConvMeta?.projectId && teamProjectStore._tag === "Some"
              ? yield* teamProjectStore.value
                .getProject(claimedTurn.account, resumeConvMeta.projectId)
                .pipe(Effect.orElseSucceed(() => null))
              : null
          const resumeTeamId = resumeProject?.teamId ?? resumeConvMeta?.teamId ?? undefined
          const resumeMemory = yield* resolvePinnedMemoryContext({
            accountId: claimedTurn.account,
            ...(resumeProject !== null ? { projectId: resumeProject.id } : {}),
            ...(resumeTeamId ? { teamId: resumeTeamId } : {}),
            query: claimedTurn.request.task,
            memoryProxyAvailable: backend.mode === "remote_sandbox"
          })
          let resumePinned = ""
          if (resumeProject !== null) {
            const wsBundle =
              projectWorkspaceStore._tag === "Some"
                ? yield* projectWorkspaceStore.value
                  .getWorkspace(claimedTurn.account, resumeProject.id)
                  .pipe(Effect.orElseSucceed(() => null))
                : null
            const liveMcp = yield* resolveLiveProjectMcpContext(
              claimedTurn.account,
              resumeProject.id,
              wsBundle?.connectors ?? []
            )
            resumePinned = formatPinnedProjectContext({
              projectName: resumeProject.name,
              goal: resumeProject.goal,
              instructions: resumeProject.instructions,
              memoryDoc: resumeProject.memoryDoc,
              ...(resumeMemory !== undefined ? { memory: resumeMemory } : {}),
              libraryItems: wsBundle?.libraryItems,
              liveConnectors: liveMcp.liveConnectors,
              mcpProxyAvailable: liveMcp.mcpProxyAvailable,
              ...(claimedTurn.request.extraPinnedContext !== undefined
                ? { extraContext: claimedTurn.request.extraPinnedContext }
                : {})
            })
          } else if (resumeMemory !== undefined) {
            resumePinned = appendExtraPinnedContext(
              formatPinnedMemoryContext({
                ...resumeMemory,
                maxBytes: MAX_PINNED_CONTEXT_BYTES
              }),
              claimedTurn.request.extraPinnedContext,
              MAX_PINNED_CONTEXT_BYTES
            )
          } else if (claimedTurn.request.extraPinnedContext !== undefined) {
            resumePinned = appendExtraPinnedContext(
              "",
              claimedTurn.request.extraPinnedContext,
              MAX_PINNED_CONTEXT_BYTES
            )
          }

          const continuationPrompt = buildContinuationPrompt({
            originalTask: claimedTurn.request.task,
            summary,
            attempt: claim.attempt,
            maxAttempts: MAX_AUTO_RESUME_ATTEMPTS,
            checkpoint: claimedTurn.snapshot.workspace,
            reason
          })

          const gitAuth = yield* resolveStoredGitAuth(claimedTurn.account)
          const effectiveCallbackUrl = opts?.callbackUrl || claimedTurn.request.callbackUrl
          const resumeProviderAccountId =
            claimedTurn.request.providerAccountId?.trim() || MANAGED_PROVIDER_ACCOUNT_ID
          const resumeHarness: ProviderHarness = isProviderHarness(claimedTurn.request.harness)
            ? claimedTurn.request.harness
            : "oa-worker"
          const resumeProviderExecution = yield* resolveProviderExecutionForTurn({
            accountId: claimedTurn.account,
            providerAccountId: resumeProviderAccountId,
            harness: resumeHarness,
            target: "cloud",
            callbackUrl: effectiveCallbackUrl
          }).pipe(Effect.orElseSucceed(() => undefined))
          const taskPayload = {
            task: continuationPrompt,
            session: claimedTurn.conversation,
            cwd: claimedTurn.request.cwd || claimedTurn.workspace,
            accountId: claimedTurn.account,
            ...(resumeProject !== null ? { projectId: resumeProject.id } : {}),
            turnId: claimedTurn.id,
            callbackUrl: effectiveCallbackUrl,
            gated: claimedTurn.request.gated ?? false,
            local: claimedTurn.request.local,
            model: claimedTurn.request.model || claimedTurn.model || undefined,
            effort: claimedTurn.request.effort,
            mode: claimedTurn.request.mode ?? "auto",
            ...(resumeProviderAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
              ? { providerAccountId: resumeProviderAccountId }
              : {}),
            ...(resumeHarness !== "oa-worker" ? { harness: resumeHarness } : {}),
            ...(resumeProviderExecution !== undefined
              ? { providerExecution: resumeProviderExecution }
              : {}),
            repos: claimedTurn.request.repos
              ? claimedTurn.request.repos.map((r) => ({
                slug: r.slug,
                ref: r.ref ?? "main",
                ...(r.dir !== undefined ? { dir: r.dir } : {})
              }))
              : undefined,
            setupCommand: claimedTurn.request.setupCommand,
            gitAuth,
            recall: recall.length > 0 ? recall : undefined,
            ...(resumePinned.length > 0 ? { pinned: resumePinned } : {}),
            resume: true,
            workspaceCheckpoint: claimedTurn.snapshot.workspace,
            ...(summary.sideEffects.entries.length > 0
              ? { sideEffectLedger: summary.sideEffects.entries }
              : {})
          }

          const dispatchRes = yield* (
            backend.direct !== undefined
              ? backend.direct.sendTask(claimedTurn.conversation, taskPayload)
              : opts!.attachedWorker!.sendTask(taskPayload)
          ).pipe(Effect.result)

          if (dispatchRes._tag === "Failure") {
            if (claim.attempt >= MAX_AUTO_RESUME_ATTEMPTS) {
              yield* store
                .updateTurnState(claimedTurn.account, claimedTurn.id, {
                  state: TURN_STATE_FAILED,
                  stopReason: "interrupted",
                  error: dispatchRes.failure.message
                })
                .pipe(Effect.ignore)
            }
            return {
              resumed: false,
              reason: `dispatch_failed:${dispatchRes.failure.message}`,
              attempt: claim.attempt
            }
          }

          const managed = sessions.get(sessionKey(claimedTurn.account, claimedTurn.conversation))
          if (managed) {
            const nowMs = Date.now()
            const messages = managed.snapshot.messages.map((m) =>
              m.streaming ? markInFlightToolsInterruptedForResume(m, nowMs) : m
            )
            publish(managed, {
              ...managed.snapshot,
              seq: managed.snapshot.seq + 1,
              status: "running",
              messages,
              pendingPermit: null,
              lastError: null
            })
          }

          return { resumed: true, reason: "resumed", attempt: claim.attempt }
        })

      const attachVerificationToManaged = (
        managed: ManagedSession,
        turnNum: number,
        report: GoalVerificationReport
      ) => {
        const cur = managed.snapshot
        const nextMessages = [...cur.messages]
        let attached = false
        for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
          const candidate = nextMessages[i]!
          if (candidate.role === "assistant" && candidate.turn === turnNum) {
            nextMessages[i] = { ...candidate, verification: report }
            attached = true
            break
          }
        }
        if (!attached) {
          for (let i = nextMessages.length - 1; i >= 0; i -= 1) {
            const candidate = nextMessages[i]!
            if (candidate.role === "assistant") {
              nextMessages[i] = { ...candidate, verification: report }
              attached = true
              break
            }
          }
        }
        if (attached) {
          publish(managed, {
            ...cur,
            seq: cur.seq + 1,
            messages: nextMessages
          })
        }
      }

      const executeGoalAuditForManaged = (
        managed: ManagedSession,
        opts: {
          readonly finishedTurnId: string
          readonly finishedTurnNum: number
          readonly assistantReply: string
          readonly endedEvent?: Extract<WorkerEvent, { readonly kind: "ended" }> | undefined
          readonly overrideSpec?: GoalSpec | undefined
          readonly cwd?: string | undefined
          readonly spentUsd?: number | undefined
          readonly requireStageB?: boolean | undefined
          readonly autoReopen?: boolean | undefined
        }
      ): Effect.Effect<
        { readonly state: GoalLifecycleState; readonly report: GoalVerificationReport } | null
      > =>
        Effect.gen(function*() {
          // Wait for any in-flight event writes from this turn so Stage A/B see all tool & side-effect receipts
          yield* Effect.promise(() => managed.persistChain.catch(() => undefined))

          let curGoal = managed.goalState
          if (opts.overrideSpec !== undefined) {
            if (curGoal === null || curGoal.spec.goalId !== opts.overrideSpec.goalId) {
              curGoal = createGoalState(opts.overrideSpec)
            } else {
              curGoal = { ...curGoal, spec: opts.overrideSpec }
            }
            managed.goalState = curGoal
          }
          if (curGoal === null) return null

          const endedEv = opts.endedEvent
          const reply = opts.assistantReply

          if (endedEv) {
            if (endedEv.ending === "stopped" || endedEv.ending === "cancelled") {
              managed.goalState = {
                ...curGoal,
                status: "blocked",
                reason: "Stopped by user before verification.",
                updatedAt: Date.now()
              }
              syncProjectThreadEvent(managed, endedEv)
              return null
            }
            if (
              endedEv.ending === "failed" ||
              endedEv.ending === "bad_replies" ||
              endedEv.ending === "no_capacity" ||
              endedEv.ending === "usage_limit"
            ) {
              managed.goalState = {
                ...curGoal,
                status: "failed",
                reason: endedEv.text || endedEv.ending,
                updatedAt: Date.now()
              }
              syncProjectThreadEvent(managed, endedEv)
              return null
            }
          }

          if (reply.includes("[GOAL_IMPOSSIBLE]") || reply.includes("[GOAL_FAILED]")) {
            managed.goalState = {
              ...curGoal,
              status: "failed",
              reason: "Worker reported goal failed/infeasible.",
              updatedAt: Date.now()
            }
            if (endedEv) syncProjectThreadEvent(managed, endedEv)
            return null
          }

          if (reply.includes("[GOAL_BLOCKED]") || endedEv?.ending === "asked") {
            managed.goalState = {
              ...curGoal,
              status: "blocked",
              reason: "Goal blocked waiting for user input.",
              updatedAt: Date.now()
            }
            if (endedEv) syncProjectThreadEvent(managed, endedEv)
            return null
          }

          // Transition active -> auditing
          const auditingState = beginGoalAudit(curGoal)
          managed.goalState = auditingState

          const turnEvents = yield* loadAllConversationEvents(
            store,
            managed.accountId,
            managed.sessionId
          ).pipe(Effect.orElseSucceed(() => []))

          const nextIteration = auditingState.iteration + 1
          const effectiveCwd = (opts.cwd ?? managed.snapshot.cwd ?? auditingState.spec.cwd ?? "").trim()
          const rawReport = yield* goalVerifier.verify({
            spec: auditingState.spec,
            iteration: nextIteration,
            cwd: effectiveCwd || undefined,
            turnId: opts.finishedTurnId || undefined,
            assistantReply: reply,
            turnEvents,
            spentUsd: opts.spentUsd ?? auditingState.spentUsd,
            turnsUsed: auditingState.turnsUsed,
            ...(opts.requireStageB !== undefined ? { requireStageB: opts.requireStageB } : {})
          })

          const nextState = applyGoalVerificationReport(auditingState, rawReport, {
            spentUsd: opts.spentUsd ?? auditingState.spentUsd,
            turnsUsed: auditingState.turnsUsed
          })
          const finalReport: GoalVerificationReport = nextState.lastReport ?? {
            ...rawReport,
            status: nextState.status
          }
          managed.goalState = nextState

          const appendedReceipt = yield* store
            .appendEvent(managed.accountId, {
              conversation: managed.sessionId,
              turn: opts.finishedTurnId || managed.currentTurnId || makeTurnId(),
              event: encodeGoalVerificationReceiptForTurnEvent(finalReport),
              compute: managed.worker?.mode === "local_worker" ? "local" : "sandbox",
              model: managed.snapshot.model,
              costMsat: 0,
              sourceDevice: "control_plane",
              workspace: effectiveCwd
            })
            .pipe(Effect.orElseSucceed(() => null))
          if (appendedReceipt && appendedReceipt.eventId > managed.lastDbEventId) {
            managed.lastDbEventId = appendedReceipt.eventId
            managed.lastEventAtMs = appendedReceipt.createdAtMs
          }

          attachVerificationToManaged(managed, opts.finishedTurnNum, finalReport)

          if (endedEv) {
            syncProjectThreadEvent(managed, endedEv, {
              verificationReport: finalReport,
              goalSpec: nextState.spec
            })
          }

          // If verification rejected and budget/iterations remain, automatically re-open the worker loop
          // iff `evaluateGoalContinuation` confirms strict session ownership and zero pending permits/tools (#14266)!
          const contGuard = evaluateGoalContinuation({
            goalStatus: nextState.status,
            goalOwnerSessionId: managed.sessionId,
            activeSessionId: managed.snapshot.sessionId || managed.sessionId,
            hasBlockingPendingToolCalls: managed.snapshot.status === "waiting_approval",
            hasPendingApprovals: managed.snapshot.pendingPermit !== null,
            requireVerifySubagentReceipt: false
          })
          if (
            opts.autoReopen !== false &&
            (contGuard.action === "continue_goal" || contGuard.action === "complete_verified") &&
            nextState.status === "active" &&
            hubStartTurn !== null
          ) {
            const reopenPrompt = buildGoalReopenPrompt(nextState.spec, finalReport)
            yield* hubStartTurn(
              managed.sessionId,
              {
                task: reopenPrompt,
                ...(effectiveCwd.length > 0 ? { cwd: effectiveCwd } : {}),
                ...(managed.snapshot.projectId ? { projectId: managed.snapshot.projectId } : {}),
                ...(managed.snapshot.model ? { model: managed.snapshot.model } : {}),
                goalSpec: nextState.spec
              },
              {
                accountId: managed.accountId,
                accountKind: managed.accountKind,
                callbackUrl: managed.lastCallbackUrl
              }
            ).pipe(Effect.ignore)
          }

          return { state: nextState, report: finalReport }
        })

      const attachWorker = (
        accountId: string,
        accountKind: "person" | "dev",
        sessionId: string,
        requestedCwd?: string,
        callbackUrl?: string,
        opts?: { readonly readOnlyAttach?: boolean | undefined }
      ): Effect.Effect<ManagedSession, SessionHubError> =>
        Effect.gen(function*() {
          const managed = yield* ensureManaged(accountId, sessionId, requestedCwd)
          managed.accountKind = accountKind
          if (callbackUrl && callbackUrl.length > 0) {
            managed.lastCallbackUrl = callbackUrl
          }
          if (managed.worker !== null) {
            managed.lastActiveAt = Date.now()
            return managed
          }

          // In unattached cloud mode (e.g. Vercel preview without OA_SANDBOX_BRIDGE_URL),
          // keep the session cleanly in ready state without spawning missing binaries.
          if (backend.mode === "unattached") {
            const attached = yield* backend
              .attach({
                accountId,
                accountKind,
                sessionId,
                cwd: managed.snapshot.cwd,
                onEvent: () => undefined,
                onExit: () => undefined
              })
              .pipe(Effect.provideService(Scope.Scope, managed.scope))
              .pipe(Effect.mapError((e: SandboxBridgeError) => new SessionHubError(e.message, e.status)))
            managed.worker = attached
            return managed
          }

          const key = sessionKey(managed.accountId, sessionId)
          const inflight = pendingAttach.get(key)
          if (inflight) {
            return yield* Effect.tryPromise({
              try: () => inflight,
              catch: (e) =>
                e instanceof SessionHubError
                  ? e
                  : new SessionHubError(`Session attach failed: ${String(e)}`)
            })
          }

          yield* evictIdleRemoteSessions(managed.accountId, key)

          // arch-allow-effect-run: single-flight attachPromise shared across concurrent attach callers
          const attachPromise = Effect.runPromise(
            backend
              .attach({
                accountId: managed.accountId,
                accountKind,
                sessionId,
                cwd: managed.snapshot.cwd,
                callbackUrl,
                readOnlyViewer: opts?.readOnlyAttach,
                afterDbEventId: managed.lastDbEventId,
                onEvent: (ev) => {
                  managed.lastEventAtMs = Date.now()
                  const prevTurnId = managed.currentTurnId
                  const next = applyWorkerEvent(managed, ev)
                  publish(managed, next)
                  if (
                    managed.worker?.persistEvents !== false &&
                    managed.worker?.bridgePersists !== true
                  ) {
                    persistWorkerEvent(managed, ev)
                  }
                  const activeFireLoopTurnId = managed.currentTurnId || prevTurnId || "default"
                  const fireLoopRunKey = `session:${managed.accountId}:${managed.sessionId}:${activeFireLoopTurnId}`
                  if (ev.kind === "turn") {
                    managed.fireLoopHaltedTurnId = null
                    managed.lastFireLoopVerdict = null
                    fireLoopMonitor.resetRunSync(fireLoopRunKey)
                  } else if (ev.kind === "ended") {
                    fireLoopMonitor.resetRunSync(fireLoopRunKey)
                  } else if (managed.fireLoopHaltedTurnId !== activeFireLoopTurnId) {
                    const flEv = workerEventToFireLoopEvent(ev, managed.lastEventAtMs)
                    if (flEv !== null) {
                      const verdict = fireLoopMonitor.recordEventSync(fireLoopRunKey, flEv, {
                        accountId: managed.accountId
                      })
                      if (verdict.shouldHalt) {
                        managed.fireLoopHaltedTurnId = activeFireLoopTurnId
                        managed.lastFireLoopVerdict = verdict
                        const haltNowMs = Date.now()
                        const haltTurnId = managed.currentTurnId || prevTurnId || makeTurnId()
                        const compute =
                          managed.worker?.mode === "local_worker" ? "local" : "sandbox"
                        const haltedMessages = managed.snapshot.messages.map((m) =>
                          m.streaming
                            ? settleMessageActivity(m, {
                                ending: "fire_loop_halt",
                                nowMs: haltNowMs,
                                markUnfinishedInterrupted: false
                              })
                            : m
                        )
                        publish(managed, {
                          ...managed.snapshot,
                          seq: managed.snapshot.seq + 1,
                          status: "ready",
                          messages: haltedMessages,
                          pendingPermit: null,
                          lastError: verdict.summary,
                          phase: null,
                          phaseDetail: null
                        })
                        if (managed.worker) {
                          void Effect.runPromise(
                            managed.worker
                              .sendStop({ interrupt: true })
                              .pipe(Effect.ignore)
                          )
                        }
                        const acctId = managed.accountId
                        const sid = managed.sessionId
                        const modelName = managed.snapshot.model
                        const cwdVal = managed.snapshot.cwd
                        managed.persistChain = managed.persistChain.then(() =>
                          Effect.runPromise(
                            Effect.gen(function*() {
                              yield* store
                                .markTurnStopRequested(acctId, sid, haltTurnId)
                                .pipe(Effect.ignore)
                              yield* store
                                .appendEvent(acctId, {
                                  conversation: sid,
                                  turn: haltTurnId,
                                  event: encodeFireLoopHaltCloudEvent(verdict, {
                                    createdAtMs: haltNowMs
                                  }),
                                  compute,
                                  model: modelName,
                                  costMsat: 0,
                                  sourceDevice: "control_plane",
                                  workspace: cwdVal
                                })
                                .pipe(Effect.ignore)
                              yield* store
                                .updateTurnState(acctId, haltTurnId, {
                                  state: TURN_STATE_CANCELLED,
                                  stopReason: "fire_loop_halt",
                                  updatedAtMs: haltNowMs
                                })
                                .pipe(Effect.ignore)
                            })
                          )
                        )
                        if (mobilePushOpt._tag === "Some") {
                          void Effect.runPromise(
                            mobilePushOpt.value
                              .notifyStateTransition({
                                accountId: acctId,
                                conversationId: sid,
                                ...(managed.snapshot.projectId
                                  ? { projectId: managed.snapshot.projectId }
                                  : {}),
                                turnId: haltTurnId,
                                threadTitle: managed.snapshot.title || sid,
                                triggerKind: "turn_failed",
                                detail: `Fire Loop halted run: ${verdict.rootCause} · ${verdict.suggestedNextStep}`.slice(
                                  0,
                                  240
                                ),
                                discriminator: `fire_loop_halt:${haltTurnId}:${verdict.triggerKind ?? "halt"}`
                              })
                              .pipe(Effect.ignore)
                          )
                        }
                      }
                    }
                  }
                  if (
                    ev.kind === "ended" &&
                    backend.mode === "local_worker" &&
                    prevTurnId.length > 0 &&
                    managed.snapshot.cwd.length > 0
                  ) {
                    const acct = managed.accountId
                    const sid = managed.snapshot.sessionId
                    const tid = prevTurnId
                    const cwd = managed.snapshot.cwd
                    void captureGitCheckpointAtRoot(cwd, {
                      threadId: sid,
                      turnId: tid,
                      source: "local"
                    })
                      .then((cap) => {
                        if (cap.status !== "ready" || cap.repos.length === 0) return
                        return Effect.runPromise(
                          store
                            .saveTurnGitCheckpoint(acct, tid, cap.ref, {
                              ref: cap.ref,
                              ...(cap.baselineRef !== undefined ? { baselineRef: cap.baselineRef } : {}),
                              capturedAtMs: cap.capturedAtMs,
                              status: "ready",
                              source: "local",
                              repos: cap.repos.map((r) => ({
                                dir: r.dir,
                                ref: r.ref,
                                commitSha: r.commitSha,
                                headSha: r.headSha,
                                branch: r.branch,
                                ...(r.fileCount !== undefined ? { fileCount: r.fileCount } : {}),
                                ...(r.additions !== undefined ? { additions: r.additions } : {}),
                                ...(r.deletions !== undefined ? { deletions: r.deletions } : {})
                              }))
                            })
                            .pipe(Effect.ignore)
                        )
                      })
                      .catch(() => undefined)
                  }
                  if (
                    ev.kind === "ended" &&
                    managed.goalState !== null &&
                    managed.goalState.status === "active"
                  ) {
                    const lastAssistant = [...next.messages]
                      .reverse()
                      .find((m) => m.role === "assistant")
                    const replyText =
                      (lastAssistant?.text && lastAssistant.text.trim().length > 0
                        ? lastAssistant.text
                        : ev.text) ?? ""
                    const turnNum = lastAssistant?.turn ?? next.activeTurn
                    managed.goalAuditChain = managed.goalAuditChain.then(() =>
                      Effect.runPromise(
                        executeGoalAuditForManaged(managed, {
                          finishedTurnId: prevTurnId,
                          finishedTurnNum: turnNum,
                          assistantReply: replyText,
                          endedEvent: ev,
                          autoReopen: true
                        }).pipe(Effect.ignore)
                      )
                    )
                  } else {
                    syncProjectThreadEvent(managed, ev)
                  }
                  if (mobilePushOpt._tag === "Some") {
                    const pushBase = {
                      accountId: managed.accountId,
                      conversationId: managed.sessionId,
                      ...(managed.snapshot.projectId ? { projectId: managed.snapshot.projectId } : {}),
                      ...(prevTurnId.length > 0 ? { turnId: prevTurnId } : {}),
                      threadTitle: managed.snapshot.title || managed.sessionId,
                      ...(managed.activeRuntimeId ? { runtimeId: managed.activeRuntimeId } : {}),
                      ...(managed.activeRuntimeLabel
                        ? { runtimeLabel: managed.activeRuntimeLabel }
                        : {}),
                      ...(managed.activeRuntimeKind
                        ? { runtimeKind: managed.activeRuntimeKind }
                        : {})
                    }
                    if (ev.kind === "permit") {
                      void Effect.runPromise(
                        notifyRuntimeSupervisionEvent(
                          mobilePushOpt.value,
                          ev.question
                            ? {
                                ...pushBase,
                                kind: "question",
                                ticket: ev.ticket,
                                question: ev.title || ev.command || "Input requested"
                              }
                            : {
                                ...pushBase,
                                kind: "approval",
                                ticket: ev.ticket,
                                title: ev.title || "Approval required",
                                ...(ev.command ? { command: ev.command } : {})
                              }
                        ).pipe(Effect.ignore)
                      )
                    } else if (ev.kind === "ended") {
                      const endedFailed =
                        ev.ending === "failed" ||
                        ev.ending === "bad_replies" ||
                        ev.ending === "no_capacity" ||
                        ev.ending === "usage_limit"
                      const endedCancelled =
                        ev.ending === "cancelled" || ev.ending === "stopped"
                      void Effect.runPromise(
                        notifyRuntimeSupervisionEvent(
                          mobilePushOpt.value,
                          endedFailed
                            ? {
                                ...pushBase,
                                kind: "failed",
                                error: ev.text || ev.ending
                              }
                            : endedCancelled
                              ? {
                                  ...pushBase,
                                  kind: "cancelled",
                                  reason: ev.text || ev.ending
                                }
                              : {
                                  ...pushBase,
                                  kind: "completed",
                                  summary: ev.text || "Turn completed"
                                }
                        ).pipe(Effect.ignore)
                      )
                    }
                  }
                  const shouldDeductInHub =
                    ev.kind === "ended" &&
                    creditLedgerOpt._tag === "Some" &&
                    managed.accountId.trim().length > 0 &&
                    isManagedProviderAccountId(managed.activeProviderAccountId) &&
                    managed.worker?.bridgePersists !== true &&
                    (creditLedgerOpt.value.mode !== "convex" ||
                      managed.worker?.persistEvents === false)
                  if (shouldDeductInHub) {
                    const outTok = Math.max(0, next.stats?.outputTokens ?? 0)
                    const estInputTok = Math.max(
                      128,
                      Math.round((managed.snapshot.messages.length * 320) + outTok * 2)
                    )
                    const isCleanEnd =
                      ev.ending !== "failed" &&
                      ev.ending !== "bad_replies" &&
                      ev.ending !== "no_capacity" &&
                      ev.ending !== "usage_limit"
                    if (outTok > 0 || (isCleanEnd && ev.text.trim().length > 0)) {
                      const effModel = managed.snapshot.model || "google/gemini-4-neon"
                      const effOut = Math.max(outTok, Math.ceil(ev.text.length / 4))
                      const costMicros = computeInferenceCostMicros({
                        model: effModel,
                        inputTokens: estInputTok,
                        outputTokens: effOut
                      })
                      if (costMicros > 0) {
                        void Effect.runPromise(
                          creditLedgerOpt.value
                            .deduct({
                              accountId: managed.accountId,
                              amountMicros: costMicros,
                              reason: `cloud_turn:${managed.sessionId}`,
                              model: effModel,
                              conversationId: managed.sessionId,
                              ...(managed.currentTurnId ? { turnId: managed.currentTurnId } : {}),
                              stopReason: ev.ending,
                              inputTokens: estInputTok,
                              outputTokens: effOut,
                              cachedTokens: 0
                            })
                            .pipe(Effect.ignore)
                        )
                      }
                    }
                  }
                  if (
                    ev.kind === "ended" &&
                    providerAccountServiceOpt._tag === "Some" &&
                    managed.activeProviderAccountId.length > 0 &&
                    managed.activeProviderAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
                  ) {
                    const isLimitOrErrorEnding =
                      ev.ending === "usage_limit" ||
                      ev.ending === "no_capacity" ||
                      ev.ending === "failed" ||
                      ev.ending === "bad_replies"
                    const limit =
                      ev.usageLimit ??
                      (isLimitOrErrorEnding
                        ? classifyProviderUsageLimit({
                            ending: ev.ending,
                            text: ev.text,
                            cachedResetAtMs: ev.resetAtMs
                          })
                        : null)
                    if (ev.ending === "usage_limit" || limit !== null) {
                      managed.activeProviderRateLimited = true
                      const resetAtMs = limit?.resetAtMs ?? ev.resetAtMs
                      void Effect.runPromise(
                        providerAccountServiceOpt.value
                          .markAccountStatus(managed.accountId, managed.activeProviderAccountId, {
                            status: "rate_limited",
                            statusDetail: ev.text || limit?.message || "Rate limit exceeded",
                            ...(resetAtMs !== undefined ? { resetAtMs } : {})
                          })
                          .pipe(Effect.ignore)
                      )
                    } else if (ev.ending === "finished" && managed.activeProviderRateLimited) {
                      managed.activeProviderRateLimited = false
                      void Effect.runPromise(
                        providerAccountServiceOpt.value
                          .markAccountStatus(managed.accountId, managed.activeProviderAccountId, {
                            status: "connected",
                            clearStatusDetail: true,
                            clearResetAt: true
                          })
                          .pipe(Effect.ignore)
                      )
                    }
                  }
                  if (
                    ev.kind === "ended" &&
                    ev.ending === "finished" &&
                    (managed.goalState === null || managed.goalState.status !== "active") &&
                    managed.queuedTurns.length > 0 &&
                    !managed.drainingQueue
                  ) {
                    managed.persistChain = managed.persistChain.then(() =>
                      Effect.runPromise(drainNextQueuedTurn(managed).pipe(Effect.ignore))
                    )
                  }
                  if (
                    ev.kind === "meta" &&
                    ev.title.length > 0 &&
                    managed.worker?.bridgePersists !== true
                  ) {
                    void Effect.runPromise(
                      store
                        .updateConversationMeta(managed.accountId, sessionId, { title: ev.title })
                        .pipe(Effect.ignore)
                    )
                  }
                },
                onExit: (code, signal, stderr) => {
                  const detachedWorker = managed.worker
                  managed.worker = null
                  const cur = managed.snapshot
                  const wasRunning = cur.status === "running" || cur.status === "waiting_approval"
                  const isCleanRemoteRecycle = backend.mode === "remote_sandbox" && code === 0
                  const isStreamRollover =
                    isCleanRemoteRecycle &&
                    (stderr === "stream_rollover" ||
                      stderr === "sandbox_shutdown" ||
                      stderr === "max_stream_duration")

                  // Seamless 4-minute bridge stream rollover or graceful shutdown handoff:
                  // NEVER tear down an active turn or flash a fake error; re-attach cleanly!
                  if (
                    isCleanRemoteRecycle &&
                    (isStreamRollover || (wasRunning && detachedWorker?.bridgePersists === true))
                  ) {
                    if (managed.subscribers > 0 && managed.reconnectTimer === null) {
                      const scheduleReconnect = (attempt: number) => {
                        const delayMs =
                          attempt === 1
                            ? stderr === "sandbox_shutdown"
                              ? 800
                              : 250
                            : Math.min(4_000, 600 * attempt)
                        managed.reconnectTimer = setTimeout(() => {
                          managed.reconnectTimer = null
                          if (managed.subscribers === 0 || sessions.get(key) !== managed) return
                          void Effect.runPromise(
                            attachWorker(
                              managed.accountId,
                              managed.accountKind,
                              sessionId,
                              undefined,
                              managed.lastCallbackUrl
                            ).pipe(
                              Effect.catch(() =>
                                Effect.sync(() => {
                                  if (attempt < 4 && managed.subscribers > 0 && sessions.get(key) === managed) {
                                    scheduleReconnect(attempt + 1)
                                  }
                                })
                              )
                            )
                          )
                        }, delayMs)
                      }
                      scheduleReconnect(1)
                    }
                    return
                  }

                  const nowMs = Date.now()
                  const messages = cur.messages.map((m) =>
                    m.streaming
                      ? settleMessageActivity(m, {
                        ending: m.ending ?? "interrupted",
                        nowMs,
                        markUnfinishedInterrupted: true
                      })
                      : m
                  )
                  publish(managed, {
                    ...cur,
                    seq: cur.seq + 1,
                    status: isCleanRemoteRecycle ? "ready" : code === 0 ? "exited" : "error",
                    messages,
                    pendingPermit: null,
                    workerPid: null,
                    lastError:
                      code === 0
                        ? wasRunning && isCleanRemoteRecycle
                          ? "Sandbox container restarted mid-turn — send your message again to continue."
                          : cur.lastError
                        : stderr || `worker exited (code=${String(code)}, signal=${String(signal)})`
                  })
                }
              })
              .pipe(
                Effect.provideService(Scope.Scope, managed.scope),
                Effect.flatMap((worker) =>
                  Effect.gen(function*() {
                    managed.worker = worker
                    if (worker.workerRunning === true) {
                      // Worker is actively executing a turn on the sandbox: preserve running/streaming state.
                      const cur = managed.snapshot
                      publish(managed, {
                        ...cur,
                        seq: cur.seq + 1,
                        status: cur.status === "waiting_approval" ? "waiting_approval" : "running",
                        lastError: null,
                        workerPid: worker.pid
                      })
                      return managed
                    }

                    const hasOrphanedStreaming = managed.snapshot.messages.some((m) => m.streaming)
                    if (hasOrphanedStreaming && backend.mode === "remote_sandbox") {
                      const latestTurn = yield* store
                        .getLatestTurn(managed.accountId, sessionId)
                        .pipe(Effect.orElseSucceed(() => null))
                      const nowMs = Date.now()
                      const isLocalTurn =
                        latestTurn !== null &&
                        (latestTurn.compute === "local" || latestTurn.request.local === true)
                      if (isLocalTurn && latestTurn !== null) {
                        if (
                          latestTurn.state === TURN_STATE_RUNNING &&
                          !latestTurn.stopRequested &&
                          nowMs - latestTurn.updatedAtMs <= AUTO_RESUME_MAX_AGE_MS
                        ) {
                          return managed
                        }
                      }
                      const isFreshResumable =
                        !isLocalTurn &&
                        latestTurn !== null &&
                        latestTurn.state === TURN_STATE_RUNNING &&
                        !latestTurn.stopRequested &&
                        nowMs - latestTurn.updatedAtMs <= AUTO_RESUME_MAX_AGE_MS

                      if (isFreshResumable && latestTurn !== null) {
                        const outcome = yield* recoverDurableTurn(latestTurn, "client_reconnect", {
                          callbackUrl: callbackUrl ?? managed.lastCallbackUrl,
                          attachedWorker: worker
                        }).pipe(Effect.orElseSucceed(() => ({ resumed: false, reason: "error", attempt: latestTurn.snapshot.resumeAttempts })))
                        if (outcome.resumed || outcome.reason === "cooldown") {
                          const cur = managed.snapshot
                          publish(managed, {
                            ...cur,
                            seq: cur.seq + 1,
                            status: "running",
                            lastError: null,
                            workerPid: worker.pid
                          })
                          return managed
                        }
                      }

                      // Turn cannot be auto-resumed (user stopped, legacy turn without ledger,
                      // waiting_approval lost, stale, or retry budget exhausted): settle honestly
                      // with accurate ending & interrupted marker instead of falsely showing "Ran",
                      // and persist the terminal event/state so activeTurnId never stays stuck.
                      const ending = latestTurn?.stopRequested ? "stopped" : "interrupted"
                      const settleTimeMs = managed.lastEventAtMs > 0 ? managed.lastEventAtMs : nowMs
                      const orphanedTurnId = latestTurn?.id || managed.currentTurnId
                      if (orphanedTurnId.length > 0) {
                        yield* store
                          .appendEvent(managed.accountId, {
                            conversation: sessionId,
                            turn: orphanedTurnId,
                            event: {
                              kind: "cancelled",
                              text: "",
                              stopReason: ending,
                              createdAtMs: settleTimeMs
                            },
                            compute: "sandbox",
                            model: managed.snapshot.model,
                            sourceDevice: "control_plane",
                            workspace: managed.snapshot.cwd
                          })
                          .pipe(Effect.ignore)
                        yield* store
                          .updateTurnState(managed.accountId, orphanedTurnId, {
                            state: TURN_STATE_CANCELLED,
                            stopReason: ending,
                            updatedAtMs: settleTimeMs
                          })
                          .pipe(Effect.ignore)
                      }
                      const settledMessages = managed.snapshot.messages.map((m) =>
                        m.streaming
                          ? settleMessageActivity(m, {
                            ending,
                            nowMs: settleTimeMs,
                            markUnfinishedInterrupted: ending !== "stopped"
                          })
                          : m
                      )
                      publish(managed, {
                        ...managed.snapshot,
                        seq: managed.snapshot.seq + 1,
                        status: "ready",
                        messages: settledMessages,
                        pendingPermit: null,
                        lastError: null,
                        phase: null,
                        phaseDetail: null,
                        workerPid: worker.pid
                      })
                      return managed
                    }

                    // Clear stale streaming markers left by prior interrupted persisted turns (local mode).
                    const settleTimeMs = managed.lastEventAtMs > 0 ? managed.lastEventAtMs : Date.now()
                    const settledMessages = managed.snapshot.messages.map((m) =>
                      m.streaming
                        ? settleMessageActivity(m, {
                          ending: m.ending ?? "interrupted",
                          nowMs: settleTimeMs,
                          markUnfinishedInterrupted: true
                        })
                        : m
                    )
                    publish(managed, {
                      ...managed.snapshot,
                      seq: managed.snapshot.seq + 1,
                      status: "ready",
                      messages: settledMessages,
                      pendingPermit: null,
                      lastError: null,
                      phase: null,
                      phaseDetail: null,
                      workerPid: worker.pid
                    })
                    return managed
                  })
                ),
                Effect.mapError((err: SandboxBridgeError) => {
                  // Clear stale streaming markers so a failed bridge attach doesn't leave
                  // a phantom "Thinking..." spinner under the error banner.
                  const settleTimeMs = managed.lastEventAtMs > 0 ? managed.lastEventAtMs : Date.now()
                  const settledMessages = managed.snapshot.messages.map((m) =>
                    m.streaming
                      ? settleMessageActivity(m, {
                        ending: m.ending ?? "interrupted",
                        nowMs: settleTimeMs,
                        markUnfinishedInterrupted: true
                      })
                      : m
                  )
                  publish(managed, {
                    ...managed.snapshot,
                    seq: managed.snapshot.seq + 1,
                    status: "error",
                    messages: settledMessages,
                    lastError: err.message,
                    phase: null,
                    phaseDetail: null
                  })
                  return new SessionHubError(err.message, err.status)
                })
              )
          )

          pendingAttach.set(key, attachPromise)
          try {
            return yield* Effect.tryPromise({
              try: () => attachPromise,
              catch: (e) =>
                e instanceof SessionHubError
                  ? e
                  : new SessionHubError(`Session attach failed: ${String(e)}`)
            })
          } finally {
            pendingAttach.delete(key)
          }
        })

      yield* Effect.addFinalizer(() =>
        Effect.forEach(
          Array.from(sessions.values()),
          (s) =>
            Effect.sync(() => {
              if (s.reconnectTimer !== null) {
                clearTimeout(s.reconnectTimer)
                s.reconnectTimer = null
              }
            }).pipe(Effect.andThen(Scope.close(s.scope, Exit.void).pipe(Effect.ignore))),
          { discard: true }
        )
      )

      const ensureAttachedOrDirect = (
        accountId: string,
        accountKind: "person" | "dev",
        sessionId: string,
        cwd?: string,
        opts?: { readonly callbackUrl?: string | undefined; readonly preferDirectIfIdle?: boolean | undefined }
      ): Effect.Effect<
        {
          readonly managed: ManagedSession
          readonly worker: AttachedWorkerSession | null
          readonly useDirect: boolean
        },
        SessionHubError
      > =>
        Effect.gen(function*() {
          const managed = yield* ensureManaged(accountId, sessionId, cwd, {
            createIfMissing: true
          })
          if (managed.worker !== null) {
            return { managed, worker: managed.worker, useDirect: false }
          }
          // On short-lived serverless POST invocations (no SSE viewers on this instance),
          // dispatch directly to the sandbox bridge when durable callback persistence is active
          // so POST Lambdas never open 3600s zombie upstream stream sockets on Cloud Run.
          if (
            opts?.preferDirectIfIdle &&
            backend.mode === "remote_sandbox" &&
            backend.direct !== undefined &&
            managed.subscribers === 0
          ) {
            return { managed, worker: null, useDirect: true }
          }
          const attached = yield* attachWorker(
            accountId,
            accountKind,
            sessionId,
            cwd,
            opts?.callbackUrl
          ).pipe(
            Effect.catch((err) => {
              if (err.status === 429 && backend.direct !== undefined) {
                return Effect.succeed(managed)
              }
              return Effect.fail(err)
            })
          )
          if (attached.worker !== null) {
            return { managed: attached, worker: attached.worker, useDirect: false }
          }
          if (backend.direct !== undefined) {
            return { managed: attached, worker: null, useDirect: true }
          }
          return yield* Effect.fail(new SessionHubError("Worker session is not attached", 503))
        })

      const resolveTurnRepos = (
        accountId: string,
        req: StartTurnRequest,
        scopeCtx?: {
          readonly activeTeam?: EnvironmentScopeTeam | null | undefined
          readonly activeProject?: EnvironmentScopeProject | null | undefined
        }
      ): Effect.Effect<{
        readonly repos?: ReadonlyArray<EnvironmentRepo> | undefined
        readonly setupCommand?: string | undefined
      }> =>
        Effect.gen(function*() {
          if (req.repos !== undefined) {
            return { repos: req.repos, setupCommand: req.setupCommand }
          }
          if (envStore._tag !== "Some") {
            return { repos: undefined, setupCommand: req.setupCommand }
          }
          if (req.environmentId) {
            const explicitEnv = yield* envStore.value
              .get(accountId, req.environmentId)
              .pipe(Effect.orElseSucceed(() => null))
            if (explicitEnv) {
              return {
                repos: explicitEnv.repos,
                setupCommand: req.setupCommand ?? (explicitEnv.setupCommand || undefined)
              }
            }
          }
          const [allEnvs, teamsBundle] = yield* Effect.all([
            envStore.value.list(accountId).pipe(Effect.orElseSucceed(() => [])),
            teamProjectStore._tag === "Some"
              ? teamProjectStore.value
                .listTeams(accountId)
                .pipe(Effect.orElseSucceed(() => ({ teams: [], pendingInvitations: [] })))
              : Effect.succeed({ teams: [], pendingInvitations: [] })
          ])
          const resolved = resolveActiveEnvironment({
            environments: allEnvs,
            activeEnvId: null,
            activeTeam: scopeCtx?.activeTeam ?? null,
            activeProject: scopeCtx?.activeProject ?? null,
            teams: teamsBundle.teams,
            ...(scopeCtx?.activeProject ? { projects: [scopeCtx.activeProject] } : {})
          })
          return {
            repos: resolved.repos,
            setupCommand: req.setupCommand ?? (resolved.setupCommand || undefined)
          }
        })

      const hubApi = SessionHub.of({
        health: () =>
          Effect.gen(function*() {
            const backendHealth = yield* backend.health()
            return {
              ok: backendHealth.worker.ready,
              controlPlaneOk: backendHealth.controlPlaneOk,
              storageMode: store.mode,
              backendMode: backendHealth.mode,
              worker: backendHealth.worker,
              activeSessions: sessions.size,
              cachedRepos: backendHealth.cachedRepos ?? []
            }
          }),

        getSnapshot: (sessionId, ctx) =>
          Effect.gen(function*() {
            const accountId = resolveAccount(ctx)
            const kind = resolveKind(ctx)
            const session =
              backend.mode === "local_worker"
                ? yield* attachWorker(accountId, kind, sessionId)
                : yield* ensureManaged(accountId, sessionId)
            return session.snapshot
          }),

        subscribe: (sessionId, ctx) =>
          Effect.gen(function*() {
            const accountId = resolveAccount(ctx)
            const kind = resolveKind(ctx)
            const callbackUrl = ctx?.callbackUrl
            let session = yield* ensureManaged(accountId, sessionId)
            // Only attach an upstream worker stream on subscribe when needed:
            // - local_worker always attaches
            // - remote_sandbox only attaches when this conversation is actively running/waiting
            //   (viewing idle past chats uses Postgres + PubSub and consumes 0 sandbox slots!)
            const shouldAttachRemote =
              backend.mode === "remote_sandbox" &&
              (session.snapshot.status === "running" || session.snapshot.status === "waiting_approval")
            if (backend.mode === "local_worker" || shouldAttachRemote) {
              session = yield* attachWorker(accountId, kind, sessionId, undefined, callbackUrl, {
                readOnlyAttach: backend.mode === "remote_sandbox"
              }).pipe(Effect.catch(() => Effect.succeed(session)))
            }
            const afterSeq = ctx?.afterSeq ?? -1
            session.subscribers += 1
            session.lastActiveAt = Date.now()
            const live = Stream.fromPubSub(session.pubsub)
            const key = sessionKey(session.accountId, sessionId)
            // Lightweight store sync fallback while detached and SSE viewers are connected
            // (e.g. idle shared team chat that receives a turn from a teammate or another Lambda).
            const liveWithDbFallback =
              backend.mode === "remote_sandbox"
                ? Stream.merge(
                  live,
                  Stream.fromSchedule(Schedule.spaced(Duration.seconds(2))).pipe(
                    Stream.mapEffect(() =>
                      session.worker !== null ||
                      session.subscribers === 0 ||
                      sessions.get(key) !== session
                        ? Effect.void
                        : syncManagedFromStore(session, accountId).pipe(Effect.ignore)
                    ),
                    Stream.filter((_): _ is never => false)
                  )
                )
                : live
            const combined =
              afterSeq < 0 || session.snapshot.seq > afterSeq
                ? Stream.concat(Stream.succeed(session.snapshot), liveWithDbFallback)
                : liveWithDbFallback
            return combined.pipe(
              Stream.ensuring(
                Effect.gen(function*() {
                  session.subscribers = Math.max(0, session.subscribers - 1)
                  session.lastActiveAt = Date.now()
                  // When the sandbox bridge owns durable callback persistence, close the
                  // upstream Cloud Run stream as soon as this Lambda has 0 SSE viewers so
                  // frozen Vercel Lambdas never leave 3600s zombie sockets on Cloud Run.
                  if (
                    backend.mode === "remote_sandbox" &&
                    session.subscribers === 0 &&
                    session.worker?.bridgePersists === true &&
                    session.worker.detach !== undefined
                  ) {
                    const detached = session.worker
                    session.worker = null
                    yield* detached.detach!().pipe(Effect.ignore)
                  }
                })
              )
            )
          }),

        startTurn: (sessionId, req, ctx) =>
          Effect.gen(function*() {
            const rawTask = req.task.trim()
            const attachments = sanitizeImageAttachments(req.attachments)
            const rawFileAttachments: ReadonlyArray<FileAttachmentRef> = req.fileAttachments ?? []
            const contextChips: ReadonlyArray<ContextChipRecord> = req.contextChips ?? []
            const accountId = resolveAccount(ctx)
            const kind = resolveKind(ctx)
            const callbackUrl = ctx?.callbackUrl
            const resolvedFileAttachments: ReadonlyArray<FileAttachmentRef> =
              rawFileAttachments.length > 0 && uploadStoreOpt._tag === "Some"
                ? yield* uploadStoreOpt.value.resolveAttachmentsForTurn(
                    accountId,
                    sessionId,
                    rawFileAttachments
                  )
                : rawFileAttachments
            if (
              rawTask.length === 0 &&
              attachments.length === 0 &&
              resolvedFileAttachments.length === 0 &&
              contextChips.length === 0
            ) {
              return yield* Effect.fail(new SessionHubError("task must be non-empty", 400))
            }
            const baseTask =
              rawTask.length > 0
                ? rawTask
                : attachments.length > 0
                  ? defaultImagePrompt(attachments.length)
                  : "Analyze the attached files and context."
            const task = buildTaskWithComposerContext({
              prompt: baseTask,
              contextChips,
              fileAttachments: resolvedFileAttachments
            })
            const persistedAttachments = buildPersistedAttachments(attachments)
            const persistedFileAttachments =
              stripFileAttachmentExtractedTextForEvent(resolvedFileAttachments)
            const hasRichComposerContext =
              persistedFileAttachments.length > 0 || contextChips.length > 0
            const persistedAttachmentsJson = hasRichComposerContext
              ? encodeComposerContextToolArgs({
                  attachments: persistedAttachments,
                  fileAttachments: persistedFileAttachments,
                  contextChips
                })
              : encodeAttachmentsToolArgs(attachments)
            const persistedContextToolName = hasRichComposerContext
              ? COMPOSER_CONTEXT_TOOL_NAME
              : ATTACHMENTS_TOOL_NAME

            // Inherit active provider/harness/target from an already-switched or handed-off session
            // when the caller omits them on follow-up turns.
            const preExistingConv = yield* store
              .getConversation(accountId, sessionId)
              .pipe(Effect.orElseSucceed(() => null))
            const preOwnerAccount = preExistingConv?.account ?? accountId
            const preManaged = sessions.get(sessionKey(preOwnerAccount, sessionId))

            const effectiveExecutionTarget: "cloud" | "desktop" | undefined =
              req.executionTarget ??
              preManaged?.activeExecutionTarget ??
              preExistingConv?.executionTarget
            const effectiveDesktopHostId: string | undefined =
              (req.desktopHostId && req.desktopHostId.trim().length > 0
                ? req.desktopHostId.trim()
                : undefined) ??
              (effectiveExecutionTarget === "desktop"
                ? (preManaged?.activeDesktopHostId ?? preExistingConv?.desktopHostId ?? undefined)
                : undefined)
            const effectiveBranchName: string | undefined =
              (req.branchName && req.branchName.trim().length > 0
                ? req.branchName.trim()
                : undefined) ??
              preManaged?.activeBranchName ??
              preExistingConv?.branchName

            // Resolve provider execution credentials & enforce executionScope BEFORE booting any Cloud Sandbox (#28, #29)
            const requestedProviderAccountId =
              req.providerAccountId?.trim() ||
              preManaged?.activeProviderAccountId ||
              MANAGED_PROVIDER_ACCOUNT_ID
            const requestedHarness: ProviderHarness =
              req.harness ?? preManaged?.activeHarness ?? "oa-worker"
            const isRequestedLocalTarget =
              backend.mode === "local_worker" ||
              req.local === true ||
              effectiveExecutionTarget === "desktop" ||
              Boolean(effectiveDesktopHostId && effectiveDesktopHostId.length > 0)
            if (
              creditLedgerOpt._tag === "Some" &&
              creditLedgerOpt.value.enforceBalance &&
              isManagedProviderAccountId(requestedProviderAccountId) &&
              accountId.trim().length > 0 &&
              accountId !== "dev-local" &&
              accountId !== "local"
            ) {
              const summary = yield* creditLedgerOpt.value.getAccountSummary(accountId)
              if (summary.balanceUsdMicros <= 0) {
                const expired = Boolean(summary.starterGrant?.expired)
                return yield* Effect.fail(
                  new SessionHubError(
                    summary.starterClaimed
                      ? expired
                        ? `Your $${STARTER_CREDIT_DOLLARS} starter credits have expired.`
                        : "Your OpenAgents credit balance is $0.00."
                      : summary.starterCapReached
                        ? `All ${summary.starterClaimsCap} open beta $${STARTER_CREDIT_DOLLARS} starter credit spots have been claimed.`
                        : `Claim your $${STARTER_CREDIT_DOLLARS} of credits (connect GitHub) to start using OpenAgents.`,
                    402
                  )
                )
              }
            }
            const providerExecution = yield* resolveProviderExecutionForTurn({
              accountId,
              providerAccountId: requestedProviderAccountId,
              harness: requestedHarness,
              target: isRequestedLocalTarget ? "local" : "cloud",
              callbackUrl
            })

            const { managed, worker: attachedWorker, useDirect } = yield* ensureAttachedOrDirect(
              accountId,
              kind,
              sessionId,
              req.cwd,
              {
                callbackUrl,
                preferDirectIfIdle: Boolean(callbackUrl && callbackUrl.length > 0)
              }
            )
            managed.activeProviderAccountId = requestedProviderAccountId
            managed.activeProviderLabel =
              providerExecution !== undefined
                ? providerExecution.provider === "anthropic"
                  ? "Claude"
                  : providerExecution.provider === "openai"
                    ? "OpenAI / Codex"
                    : providerExecution.provider === "google"
                      ? "Google / Gemini"
                      : "OpenAgents Managed"
                : "OpenAgents Managed"
            managed.activeHarness = requestedHarness
            if (req.runtimeId !== undefined && req.runtimeId.trim().length > 0) {
              const cleanRuntimeId = req.runtimeId.trim()
              const lookedUpRuntime =
                agentRuntimeStoreOpt._tag === "Some"
                  ? yield* agentRuntimeStoreOpt.value
                      .getRuntime(accountId, cleanRuntimeId)
                      .pipe(Effect.orElseSucceed(() => null))
                  : null
              managed.activeRuntimeId = cleanRuntimeId
              managed.activeRuntimeKind = req.runtimeKind ?? lookedUpRuntime?.kind ?? managed.activeRuntimeKind
              managed.activeRuntimeLabel =
                req.runtimeLabel?.trim() || lookedUpRuntime?.displayName || managed.activeRuntimeLabel
              managed.activeRuntimeCapabilities =
                lookedUpRuntime?.capabilities ??
                (managed.activeRuntimeKind !== null
                  ? defaultCapabilitiesForRuntimeKind(
                      managed.activeRuntimeKind,
                      effectiveExecutionTarget === "desktop" ? "desktop" : "cloud"
                    )
                  : managed.activeRuntimeCapabilities)
              publish(managed, {
                ...managed.snapshot,
                seq: managed.snapshot.seq + 1,
                runtimeId: managed.activeRuntimeId,
                ...(managed.activeRuntimeKind !== null
                  ? { runtimeKind: managed.activeRuntimeKind }
                  : {}),
                ...(managed.activeRuntimeLabel !== null
                  ? { runtimeLabel: managed.activeRuntimeLabel }
                  : {}),
                ...(managed.activeRuntimeCapabilities !== null
                  ? { runtimeCapabilities: managed.activeRuntimeCapabilities }
                  : {})
              })
            }
            if (effectiveExecutionTarget !== undefined) {
              managed.activeExecutionTarget = effectiveExecutionTarget
            }
            if (effectiveDesktopHostId !== undefined) {
              managed.activeDesktopHostId = effectiveDesktopHostId
            } else if (effectiveExecutionTarget === "cloud") {
              managed.activeDesktopHostId = null
            }
            if (effectiveBranchName !== undefined) {
              managed.activeBranchName = effectiveBranchName
            }

            if (attachedWorker && attachedWorker.mode === "unattached") {
              return yield* attachedWorker
                .sendTask({
                  ...req,
                  task,
                  ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
                  session: sessionId,
                  cwd: req.cwd || managed.snapshot.cwd
                })
                .pipe(
                  Effect.mapError((e: SandboxBridgeError) => new SessionHubError(e.message, e.status)),
                  Effect.as(managed.snapshot)
                )
            }

            const convMeta = yield* store
              .getConversation(accountId, sessionId)
              .pipe(Effect.orElseSucceed(() => null))
            const reqTeamId =
              req.teamId && req.teamId.trim().length > 0 ? req.teamId.trim() : undefined
            const activeProjectId =
              (req.projectId && req.projectId.trim().length > 0 ? req.projectId.trim() : undefined) ??
              convMeta?.projectId
            const activeProject =
              activeProjectId && teamProjectStore._tag === "Some"
                ? yield* teamProjectStore.value
                  .getProject(accountId, activeProjectId)
                  .pipe(Effect.orElseSucceed(() => null))
                : null
            const candidateTeamId = activeProject?.teamId ?? convMeta?.teamId ?? reqTeamId ?? null
            const activeTeam =
              candidateTeamId && teamProjectStore._tag === "Some"
                ? yield* teamProjectStore.value
                  .getTeam(accountId, candidateTeamId)
                  .pipe(
                    Effect.map((d) => d?.team ?? null),
                    Effect.orElseSucceed(() => null)
                  )
                : null
            const activeTeamId =
              activeTeam !== null
                ? activeTeam.id
                : activeProject?.teamId ??
                  convMeta?.teamId ??
                  (teamProjectStore._tag === "None" ? (reqTeamId ?? null) : null)

            const needsProjectMeta = activeProject !== null && !convMeta?.projectId
            const needsTeamMeta = activeTeamId !== null && !convMeta?.teamId
            if (needsProjectMeta || needsTeamMeta) {
              yield* store
                .updateConversationMeta(accountId, sessionId, {
                  ...(activeProject !== null ? { projectId: activeProject.id } : {}),
                  ...(activeTeamId !== null ? { teamId: activeTeamId, isShared: true } : {})
                })
                .pipe(Effect.ignore)
              publish(managed, {
                ...managed.snapshot,
                seq: managed.snapshot.seq + 1,
                ...(activeProject !== null ? { projectId: activeProject.id } : {}),
                ...(activeTeamId !== null ? { teamId: activeTeamId } : {})
              })
            }

            const cur = managed.snapshot
            const nextTurn = cur.activeTurn + 1
            const turnId = makeTurnId()
            managed.currentTurnId = turnId
            const cwd = req.cwd && req.cwd.length > 0 ? req.cwd : cur.cwd

            // Initialize or advance `/goal` & autonomous verification lifecycle state (#14)
            if (req.goalSpec !== undefined) {
              const normalizedSpec = normalizeGoalSpec(req.goalSpec, {
                ...(activeProject !== null ? { projectId: activeProject.id } : {}),
                ...(req.goalSpec.requirePushed === true && req.branchName
                  ? { expectedBranch: req.branchName }
                  : {}),
                ...(cwd ? { cwd } : {})
              })
              if (
                managed.goalState === null ||
                managed.goalState.spec.goalId !== normalizedSpec.goalId ||
                managed.goalState.status === "complete" ||
                managed.goalState.status === "failed"
              ) {
                managed.goalState = createGoalState(normalizedSpec)
              } else {
                managed.goalState = {
                  ...managed.goalState,
                  spec: normalizedSpec,
                  status: "active",
                  updatedAt: Date.now()
                }
              }
            } else {
              const parsedGoal = parseGoalCommand(rawTask, {
                source: "slash_goal",
                ...(activeProject !== null ? { projectId: activeProject.id } : {}),
                ...(cwd ? { cwd } : {})
              })
              if (parsedGoal !== null) {
                if (parsedGoal.kind === "clear") {
                  managed.goalState = null
                } else if (parsedGoal.kind === "pause" && managed.goalState !== null) {
                  managed.goalState = {
                    ...managed.goalState,
                    status: "blocked",
                    reason: "Paused by user.",
                    updatedAt: Date.now()
                  }
                } else if (parsedGoal.kind === "resume" && managed.goalState !== null) {
                  managed.goalState = {
                    ...managed.goalState,
                    status: "active",
                    updatedAt: Date.now()
                  }
                } else if (parsedGoal.kind === "start") {
                  managed.goalState = createGoalState(parsedGoal.spec)
                }
              } else if (managed.goalState !== null && managed.goalState.status === "blocked") {
                managed.goalState = {
                  ...managed.goalState,
                  status: "active",
                  updatedAt: Date.now()
                }
              }
            }

            if (managed.goalState !== null && managed.goalState.status === "active") {
              managed.goalState = {
                ...managed.goalState,
                turnsUsed: managed.goalState.turnsUsed + 1,
                updatedAt: Date.now()
              }
            }
            const defaultCloudModel =
              (process.env["OA_DEFAULT_MODEL"] ?? "").trim() || "google/gemini-4-neon"
            const resolvedModel =
              req.model && req.model.trim().length > 0
                ? req.model.trim()
                : activeProject?.defaultModel && activeProject.defaultModel.trim().length > 0
                  ? activeProject.defaultModel.trim()
                  : cur.model && cur.model.trim().length > 0
                    ? cur.model.trim()
                    : defaultCloudModel
            const baseRecall = buildRecallHistory(cur.messages)
            const completedPriorMessages = cur.messages.filter(
              (m) => m.role === "assistant" && !m.streaming
            ).length
            const priorTurnCount = Math.max(baseRecall.length, completedPriorMessages)
            const hasPriorHistory = priorTurnCount > 0 || cur.messages.some((m) => !m.streaming)
            const pinnedMemory = yield* resolvePinnedMemoryContext({
              accountId,
              ...(activeProject !== null ? { projectId: activeProject.id } : {}),
              ...(activeTeamId ? { teamId: activeTeamId } : {}),
              query: task,
              memoryProxyAvailable: backend.mode === "remote_sandbox"
            })
            let pinnedContext = ""
            let projectLibraryFiles: ReadonlyArray<SandboxLibraryFile> = []
            if (activeProject !== null) {
              const wsBundle =
                projectWorkspaceStore._tag === "Some"
                  ? yield* projectWorkspaceStore.value
                    .getWorkspace(accountId, activeProject.id)
                    .pipe(Effect.orElseSucceed(() => null))
                  : null
              if (wsBundle && wsBundle.libraryItems.length > 0) {
                projectLibraryFiles = buildSandboxLibraryFiles(wsBundle.libraryItems)
              }
              const liveMcp = yield* resolveLiveProjectMcpContext(
                accountId,
                activeProject.id,
                wsBundle?.connectors ?? []
              )
              pinnedContext = formatPinnedProjectContext({
                projectName: activeProject.name,
                goal: activeProject.goal,
                instructions: activeProject.instructions,
                memoryDoc: req.memoryDoc !== undefined ? req.memoryDoc : activeProject.memoryDoc,
                ...(pinnedMemory !== undefined ? { memory: pinnedMemory } : {}),
                libraryItems: wsBundle?.libraryItems,
                liveConnectors: liveMcp.liveConnectors,
                mcpProxyAvailable: liveMcp.mcpProxyAvailable,
                ...(req.extraPinnedContext !== undefined
                  ? { extraContext: req.extraPinnedContext }
                  : {})
              })
            } else if (pinnedMemory !== undefined) {
              pinnedContext = appendExtraPinnedContext(
                formatPinnedMemoryContext({
                  ...pinnedMemory,
                  maxBytes: MAX_PINNED_CONTEXT_BYTES
                }),
                req.extraPinnedContext,
                MAX_PINNED_CONTEXT_BYTES
              )
            } else if (req.extraPinnedContext !== undefined) {
              pinnedContext = appendExtraPinnedContext(
                "",
                req.extraPinnedContext,
                MAX_PINNED_CONTEXT_BYTES
              )
            }
            const recall = baseRecall
            const persistedSessionEnvId =
              cur.environmentId && cur.environmentId.trim().length > 0
                ? cur.environmentId.trim()
                : undefined
            const fallbackEnvId =
              persistedSessionEnvId ??
              activeProject?.defaultEnvironmentId ??
              activeTeam?.defaultEnvironmentId ??
              undefined
            const effectiveReq: StartTurnRequest = {
              ...req,
              ...(req.environmentId === undefined && fallbackEnvId
                ? { environmentId: fallbackEnvId }
                : {}),
              ...(req.repos === undefined && activeProject && activeProject.repos.length > 0
                ? { repos: activeProject.repos }
                : {})
            }
            const resolvedSessionEnvId =
              effectiveReq.environmentId && effectiveReq.environmentId.trim().length > 0
                ? effectiveReq.environmentId.trim()
                : undefined
            const envConfig = yield* resolveTurnRepos(accountId, effectiveReq, {
              activeTeam,
              activeProject
            })

            const isLocalWorker = attachedWorker?.mode === "local_worker"
            const envRepoSlugs = (envConfig.repos ?? []).map((r) => r.slug)
            const hasWorkspaceTargets =
              envConfig.repos === undefined ||
              envConfig.repos.length > 0 ||
              Boolean(envConfig.setupCommand && envConfig.setupCommand.trim().length > 0)

            const recentExchange =
              baseRecall.length > 0
                ? {
                  user: baseRecall[baseRecall.length - 1]!.task,
                  assistant: baseRecall[baseRecall.length - 1]!.reply
                }
                : undefined

            let bootSandbox = true
            let loadDesktopHosts = true
            let loadPriorConversations = false
            let executionRoute: TurnExecutionRoute = "cloud_sandbox"
            let targetHostId: string | null = null
            let targetHostLabel: string | null = null
            let targetHostDetail: string | null = null

            if (isLocalWorker) {
              bootSandbox = true
              loadDesktopHosts = false
              executionRoute = "cloud_sandbox"
            } else if (
              effectiveExecutionTarget === "desktop" ||
              (effectiveDesktopHostId !== undefined && effectiveDesktopHostId.length > 0)
            ) {
              executionRoute = "connected_device"
              bootSandbox = false
              loadDesktopHosts = true
              const explicitHostId = effectiveDesktopHostId || null
              targetHostId = explicitHostId
              if (desktopHostHubOpt._tag === "Some") {
                const listed = yield* desktopHostHubOpt.value
                  .listHosts(accountId)
                  .pipe(
                    Effect.timeoutOption(Duration.millis(1500)),
                    Effect.map((opt) => (opt._tag === "Some" ? opt.value.hosts : null)),
                    Effect.orElseSucceed(() => null)
                  )
                if (listed !== null) {
                  const matched =
                    (explicitHostId ? listed.find((h) => h.id === explicitHostId) : undefined) ??
                    listed.find((h) => h.online)
                  if (matched) {
                    targetHostId = matched.id
                    targetHostLabel = matched.label || matched.hostname || matched.id.slice(0, 12)
                    const tel = parseDesktopHostTelemetry(matched.capabilities)
                    targetHostDetail =
                      formatDesktopGpuSummary(tel.gpu) ?? `${matched.platform}/${matched.arch}`
                  }
                }
              }
            } else if (effectiveExecutionTarget === "cloud") {
              executionRoute = "cloud_sandbox"
              bootSandbox = hasWorkspaceTargets
              loadDesktopHosts = false
              targetHostId = null
              targetHostLabel = null
              if (bootSandbox) {
                managed.sandboxBooted = true
              }
            } else if (managed.sandboxBooted) {
              bootSandbox = true
              loadDesktopHosts = true
              executionRoute = "cloud_sandbox"
            } else {
              // Gather live account execution context (connected computers + spare capacity +
              // other active runs + environment metadata) to feed Google gemini-decision-1 (#14169).
              const nowMs = Date.now()
              const activeRunsList: Array<ActiveRunSummary> = []
              const delegatedByHost: Record<string, number> = {}
              let cloudSandboxActive = 0
              for (const other of sessions.values()) {
                if (other.accountId !== accountId || other.sessionId === sessionId) continue
                const isOtherActive =
                  (other.snapshot.status === "running" ||
                    other.snapshot.status === "waiting_approval") &&
                  !isTurnActivityStale(
                    other.lastEventAtMs || other.activeTurnStartedAtMs,
                    {
                      nowMs,
                      waitingApproval: other.snapshot.status === "waiting_approval"
                    }
                  )
                if (!isOtherActive) continue
                const otherRoute: TurnExecutionRoute | "unknown" = other.activeRoute ?? (other.sandboxBooted ? "cloud_sandbox" : "unknown")
                if (otherRoute === "cloud_sandbox" || otherRoute === "hybrid_cloud_and_device" || otherRoute === "unknown") {
                  cloudSandboxActive += 1
                }
                if (other.activeTargetHostId) {
                  delegatedByHost[other.activeTargetHostId] =
                    (delegatedByHost[other.activeTargetHostId] ?? 0) + 1
                }
                activeRunsList.push({
                  sessionId: other.sessionId,
                  title: other.snapshot.title || undefined,
                  route: otherRoute,
                  targetHostLabel: other.activeTargetHostLabel || undefined,
                  ageSeconds:
                    other.activeTurnStartedAtMs > 0
                      ? Math.max(0, Math.round((nowMs - other.activeTurnStartedAtMs) / 1000))
                      : undefined
                })
              }

              let routingHosts: ReadonlyArray<RoutingDesktopHostContext> | undefined = undefined
              if (desktopHostHubOpt._tag === "Some") {
                const listed = yield* desktopHostHubOpt.value
                  .listHosts(accountId)
                  .pipe(
                    Effect.timeoutOption(Duration.millis(1500)),
                    Effect.map((opt) => (opt._tag === "Some" ? opt.value.hosts : null)),
                    Effect.orElseSucceed(() => null)
                  )
                if (listed !== null) {
                  routingHosts = listed.map((h) => {
                    const tel = parseDesktopHostTelemetry(h.capabilities)
                    const hasTerminalGrant = h.activeGrants.some(
                      (g) => g.revokedAtMs === null && g.expiresAtMs > nowMs && g.rights.includes("terminal")
                    )
                    const inFlightDelegated = delegatedByHost[h.id] ?? 0
                    const combinedActive = Math.max(tel.activeRuns, inFlightDelegated)
                    const spareCapacity = h.online && hasTerminalGrant
                      ? Math.max(0, tel.maxRuns - combinedActive)
                      : 0
                    return {
                      id: h.id,
                      label: h.label || h.hostname || h.id.slice(0, 12),
                      hostname: h.hostname,
                      platform: h.platform,
                      arch: h.arch,
                      online: h.online,
                      hasTerminalGrant,
                      workspaceRoots: h.workspaceRoots,
                      localRepos: matchHostLocalRepos(tel, h.workspaceRoots, envRepoSlugs),
                      activeRuns: combinedActive,
                      maxRuns: tel.maxRuns,
                      spareCapacity,
                      cpus: tel.cpus,
                      load1m: tel.load1m,
                      memFreeGb: tel.memFreeGb,
                      memTotalGb: tel.memTotalGb,
                      gpu: formatDesktopGpuSummary(tel.gpu),
                      tools: tel.tools
                    }
                  })
                }
              }

              const decision = yield* Effect.promise(() =>
                decideSandboxBoot({
                  message: task,
                  environmentId: effectiveReq.environmentId,
                  environmentRepos: envRepoSlugs,
                  ...(activeProject
                    ? {
                      projectName: activeProject.name,
                      ...(activeProject.goal && activeProject.goal.trim().length > 0
                        ? { projectGoal: activeProject.goal }
                        : {})
                    }
                    : {}),
                  hasSetupCommand: Boolean(envConfig.setupCommand && envConfig.setupCommand.trim().length > 0),
                  sessionSandboxWarm: managed.sandboxBooted,
                  hasConnectedDesktops:
                    routingHosts !== undefined
                      ? routingHosts.some((h) => h.online && h.hasTerminalGrant)
                      : true,
                  connectedHosts: routingHosts,
                  activeRuns: {
                    totalActive: activeRunsList.length,
                    cloudSandboxActive,
                    cloudSandboxLimit: SB_MAX_PER_ACCT,
                    delegatedByHost,
                    runs: activeRunsList
                  },
                  priorTurns: priorTurnCount,
                  recentExchange
                })
              )
              executionRoute = decision.route
              bootSandbox = hasWorkspaceTargets && decision.bootSandbox
              loadDesktopHosts = decision.loadDesktopHosts
              loadPriorConversations = decision.loadPriorConversations
              targetHostId = decision.targetHostId
              targetHostLabel = decision.targetHostLabel
              if (targetHostId && routingHosts) {
                const matchedHost = routingHosts.find((h) => h.id === targetHostId)
                if (matchedHost) {
                  targetHostDetail =
                    matchedHost.gpu ?? `${matchedHost.platform}/${matchedHost.arch}`
                }
              }
              if (bootSandbox) {
                managed.sandboxBooted = true
              }
              console.log(
                `[session-hub] turn_route session=${sessionId} route=${executionRoute} target=${targetHostLabel ?? "none"} bootSandbox=${bootSandbox} hosts=${routingHosts?.length ?? -1} activeRuns=${activeRunsList.length} source=${decision.source} latencyMs=${decision.latencyMs}${decision.reason ? ` reason=${decision.reason}` : ""}`
              )
            }
            managed.activeRoute = executionRoute
            managed.activeTargetHostId = targetHostId
            managed.activeTargetHostLabel = targetHostLabel
            managed.activeTurnStartedAtMs = Date.now()

            const gitAuth =
              bootSandbox ||
              hasWorkspaceTargets ||
              activeProject !== null ||
              executionRoute === "cloud_sandbox" ||
              executionRoute === "hybrid_cloud_and_device"
                ? yield* resolveStoredGitAuth(accountId, ctx)
                : undefined

            // If this conversation already has prior turns, look up the latest persisted
            // workspace checkpoint so that if the sandbox container restarted or evicted
            // the workspace directory between turns, uncommitted/staged files are restored.
            let priorWorkspaceCheckpoint: WorkspaceCheckpoint | undefined =
              managed.pendingHandoffCheckpoint ?? undefined
            let priorWorkspaceCheckpointStorageId: string | undefined =
              managed.pendingHandoffCheckpointStorageId ?? undefined
            if (bootSandbox && !isLocalWorker && hasPriorHistory && priorWorkspaceCheckpoint === undefined) {
              const latestTurn = yield* store
                .getLatestTurn(accountId, sessionId)
                .pipe(Effect.orElseSucceed(() => null))
              const savedWs = latestTurn?.snapshot.workspace
              if (
                savedWs &&
                savedWs.repos.some(
                  (r) => r.patch.length > 0 || r.untrackedFiles.length > 0 || r.truncated === true
                )
              ) {
                priorWorkspaceCheckpoint = savedWs
              }
              if (latestTurn?.checkpointStorageId) {
                priorWorkspaceCheckpointStorageId = latestTurn.checkpointStorageId
              }
            }

            // When the user opens a fresh chat asking about earlier conversations, attach a
            // concise summary of recent account conversations without booting a sandbox.
            // When a mid-thread provider or target handoff is pending, rebuild the budgeted
            // portable 16k-token handoff protecting the user's new prompt budget.
            let finalRecall: ReadonlyArray<RecallPair> = recall
            let forceRecallForTurn = false
            if (managed.forceNextRecall || managed.pendingHandoffRecall !== null) {
              const allEvents = yield* loadAllConversationEvents(
                store,
                managed.accountId,
                sessionId
              ).pipe(Effect.orElseSucceed(() => []))
              const handoffAttachments = [
                ...attachments.map((a) => ({ kind: "image", mimeType: a.mimeType })),
                ...resolvedFileAttachments.map((f) => ({ kind: f.category, mimeType: f.mimeType }))
              ]
              const handoffOpts = {
                sessionId,
                tokenBudget:
                  managed.pendingHandoffTokenBudget ??
                  resolveConfiguredHandoffTokenCap(process.env["OA_HANDOFF_TOKEN_CAP"]),
                ...(managed.pendingHandoffModelContextWindow !== null
                  ? { modelContextWindow: managed.pendingHandoffModelContextWindow }
                  : {}),
                newPromptText: task,
                ...(handoffAttachments.length > 0
                  ? { newPromptAttachments: handoffAttachments }
                  : {}),
                toModel: resolvedModel,
                toHarness: requestedHarness,
                ...(managed.pendingHandoffGitContext !== null
                  ? { gitState: managed.pendingHandoffGitContext }
                  : {})
              }
              const computedHandoff =
                allEvents.length > 0
                  ? buildPortableHandoff(allEvents, handoffOpts)
                  : buildPortableHandoffFromMessages(cur.messages, handoffOpts)
              if (computedHandoff.recallPairs.length > 0) {
                finalRecall = computedHandoff.recallPairs
                forceRecallForTurn = true
              } else if (managed.pendingHandoffRecall && managed.pendingHandoffRecall.length > 0) {
                finalRecall = managed.pendingHandoffRecall
                forceRecallForTurn = true
              }
            } else if (loadPriorConversations && !hasPriorHistory) {
              const priorList = yield* store
                .listConversations(accountId, { includeArchived: false, limit: 8 })
                .pipe(Effect.orElseSucceed(() => []))
              const otherConvs = priorList.filter((c) => c.id !== sessionId).slice(0, 4)
              if (otherConvs.length > 0) {
                const detailLines = yield* Effect.forEach(
                  otherConvs.slice(0, 3),
                  (c) =>
                    store.listEvents(accountId, c.id, 0, 64).pipe(
                      Effect.map((evs) => {
                        const title = (c.title || "Untitled chat").trim()
                        let lastUser = ""
                        let lastAsst = ""
                        for (const ev of evs) {
                          if (ev.kind === "user_message" && ev.text.trim().length > 0) {
                            lastUser = stripInternalCoordinatorPreamble(ev.text).trim()
                          } else if (
                            (ev.kind === "text_delta" || ev.kind === "completed") &&
                            ev.text.trim().length > 0
                          ) {
                            lastAsst = ev.kind === "completed" ? ev.text.trim() : `${lastAsst}${ev.text}`
                          }
                        }
                        const uSnippet = lastUser.slice(0, 180).replace(/\s+/g, " ")
                        const aSnippet = lastAsst.trim().slice(0, 260).replace(/\s+/g, " ")
                        return [
                          `- **${title}** (id \`${c.id.slice(0, 8)}\`)`,
                          uSnippet ? `  - User: ${uSnippet}` : "",
                          aSnippet ? `  - Assistant: ${aSnippet}` : ""
                        ]
                          .filter(Boolean)
                          .join("\n")
                      }),
                      Effect.orElseSucceed(() => `- **${(c.title || "Untitled chat").trim()}**`)
                    ),
                  { concurrency: 3 }
                )
                const extraTitles = otherConvs
                  .slice(3)
                  .map((c) => `- **${(c.title || "Untitled chat").trim()}**`)
                const summaryBlock = [
                  "[Recent Prior Conversations for This Account]",
                  ...detailLines,
                  ...extraTitles
                ].join("\n")
                finalRecall = [
                  {
                    task: summaryBlock,
                    reply: "Noted. I can reference these recent conversations if helpful."
                  },
                  ...recall
                ]
              }
            }

            const durableRequest: DurableTurnRequest = {
              task,
              cwd,
              ...(req.gated !== undefined ? { gated: req.gated } : {}),
              ...(req.local !== undefined ? { local: req.local } : {}),
              ...(req.model !== undefined ? { model: req.model } : {}),
              ...(req.effort !== undefined ? { effort: req.effort } : {}),
              ...(req.mode !== undefined ? { mode: req.mode } : {}),
              ...(req.environmentId !== undefined ? { environmentId: req.environmentId } : {}),
              ...(requestedProviderAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
                ? { providerAccountId: requestedProviderAccountId }
                : {}),
              ...(requestedHarness !== "oa-worker" ? { harness: requestedHarness } : {}),
              ...(envConfig.repos !== undefined
                ? {
                  repos: envConfig.repos.map((r) => ({
                    slug: r.slug,
                    ref: r.ref,
                    ...(r.dir !== undefined ? { dir: r.dir } : {})
                  }))
                }
                : {}),
              ...(envConfig.setupCommand !== undefined ? { setupCommand: envConfig.setupCommand } : {}),
              ...(callbackUrl !== undefined ? { callbackUrl } : {}),
              ...(req.extraPinnedContext && req.extraPinnedContext.trim().length > 0
                ? { extraPinnedContext: req.extraPinnedContext.trim() }
                : {})
            }
            const compute: "local" | "sandbox" =
              isLocalWorker ? "local" : "sandbox"
            yield* store
              .recordTurnStart(accountId, {
                id: turnId,
                conversation: sessionId,
                request: durableRequest,
                compute,
                model: req.model ?? cur.model,
                sourceDevice: "web",
                workspace: cwd
              })
              .pipe(Effect.ignore)

            const shortModel = resolvedModel.includes("/")
              ? resolvedModel.slice(resolvedModel.indexOf("/") + 1)
              : resolvedModel
            const warmFollowUp = managed.sandboxBooted && baseRecall.length > 0
            const initialPhase =
              executionRoute === "connected_device" && targetHostLabel
                ? `Delegating to ${targetHostLabel}…`
                : executionRoute === "hybrid_cloud_and_device" && targetHostLabel
                  ? `Starting sandbox & ${targetHostLabel}…`
                  : executionRoute === "prior_conversation"
                    ? "Recalling recent chats…"
                    : !bootSandbox
                      ? loadDesktopHosts
                        ? "Checking connected computers…"
                        : "Waiting for model…"
                      : warmFollowUp
                        ? "Waiting for model…"
                        : "Starting sandbox…"
            const initialPhaseDetail =
              executionRoute === "connected_device" && targetHostDetail
                ? targetHostDetail
                : (((!bootSandbox && !loadDesktopHosts && executionRoute === "simple_chat") || warmFollowUp) &&
                    shortModel.trim().length > 0)
                  ? shortModel.trim()
                  : null
            const userMsgStopReason =
              executionRoute === "connected_device" && targetHostLabel
                ? `route:connected_device:${targetHostLabel}`
                : executionRoute === "hybrid_cloud_and_device" && targetHostLabel
                  ? `route:hybrid:${targetHostLabel}`
                  : executionRoute === "prior_conversation"
                    ? "route:prior_conversation"
                    : bootSandbox
                      ? warmFollowUp
                        ? "warm_sandbox"
                        : ""
                      : loadDesktopHosts
                        ? "desktop_only"
                        : "chat_only"

            managed.nextMsgSeq += 1
            const userMsg: ChatMessage = {
              id: `msg-${managed.nextMsgSeq}`,
              role: "user",
              turn: nextTurn,
              thinking: "",
              text: rawTask,
              ...(persistedAttachments.length > 0
                ? { attachments: [...persistedAttachments] }
                : {}),
              ...(persistedFileAttachments.length > 0
                ? { fileAttachments: [...persistedFileAttachments] }
                : {}),
              ...(contextChips.length > 0
                ? { contextChips: [...contextChips] }
                : {}),
              tools: [],
              ending: null,
              streaming: false
            }
            publish(managed, {
              ...cur,
              seq: cur.seq + 1,
              status: "running",
              activeTurn: nextTurn,
              cwd,
              model: resolvedModel,
              providerAccountId: requestedProviderAccountId,
              providerLabel: managed.activeProviderLabel,
              harness: requestedHarness,
              ...(effectiveExecutionTarget !== undefined
                ? { executionTarget: effectiveExecutionTarget }
                : {}),
              ...(effectiveDesktopHostId !== undefined
                ? { desktopHostId: effectiveDesktopHostId }
                : effectiveExecutionTarget === "cloud"
                  ? { desktopHostId: null }
                  : {}),
              ...(effectiveBranchName !== undefined ? { branchName: effectiveBranchName } : {}),
              messages: [...cur.messages, userMsg],
              pendingPermit: null,
              lastError: null,
              phase: initialPhase,
              phaseDetail: initialPhaseDetail,
              ...(resolvedSessionEnvId !== undefined
                ? { environmentId: resolvedSessionEnvId }
                : {}),
              ...(activeProject !== null
                ? {
                  projectId: activeProject.id,
                  ...(activeProject.teamId ? { teamId: activeProject.teamId } : {})
                }
                : {})
            })

            const effectiveUserToolArgs =
              hasRichComposerContext || resolvedSessionEnvId !== undefined
                ? encodeComposerContextToolArgs({
                    attachments: persistedAttachments,
                    fileAttachments: persistedFileAttachments,
                    contextChips,
                    ...(resolvedSessionEnvId !== undefined
                      ? { environmentId: resolvedSessionEnvId }
                      : {})
                  })
                : persistedAttachmentsJson
            const effectiveUserToolName =
              hasRichComposerContext || resolvedSessionEnvId !== undefined
                ? COMPOSER_CONTEXT_TOOL_NAME
                : persistedContextToolName

            const appendedUserEv = yield* store
              .appendEvent(accountId, {
                conversation: sessionId,
                turn: turnId,
                event: {
                  kind: "user_message",
                  text: rawTask,
                  ...(effectiveUserToolArgs !== undefined
                    ? {
                      toolName: effectiveUserToolName,
                      toolArgs: effectiveUserToolArgs
                    }
                    : {}),
                  ...(userMsgStopReason.length > 0 ? { stopReason: userMsgStopReason } : {})
                },
                compute,
                model: resolvedModel,
                costMsat: 0,
                sourceDevice: "web",
                workspace: cwd
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (appendedUserEv && appendedUserEv.eventId > managed.lastDbEventId) {
              managed.lastDbEventId = appendedUserEv.eventId
              managed.lastEventAtMs = appendedUserEv.createdAtMs
            }

            // Generate a concise title asynchronously on the first message (matches Desktop TitleGenerator.swift)
            if (managed.snapshot.title.trim().length === 0) {
              const titleSeed =
                rawTask.length > 0
                  ? rawTask
                  : persistedFileAttachments.length > 0
                    ? persistedFileAttachments[0]!.name
                    : contextChips.length > 0
                      ? contextChips[0]!.label
                      : attachments.length > 1
                        ? "Shared images"
                        : "Shared image"
              void generateConversationTitle(titleSeed)
                .then((res) => {
                  const title = res.title.trim()
                  if (title.length === 0 || managed.snapshot.title.trim().length > 0) return
                  const latest = managed.snapshot
                  publish(managed, {
                    ...latest,
                    seq: latest.seq + 1,
                    title
                  })
                  void Effect.runPromise(
                    store
                      .updateConversationMeta(accountId, sessionId, { title })
                      .pipe(Effect.ignore)
                  )
                })
                .catch(() => {})
            }

            const taskPayload = {
              task,
              ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
              session: sessionId,
              cwd,
              accountId,
              ...(activeProject !== null ? { projectId: activeProject.id } : {}),
              turnId,
              callbackUrl,
              gated: req.gated ?? false,
              local: req.local,
              model: resolvedModel,
              effort: req.effort,
              mode: req.mode ?? "auto",
              ...(requestedProviderAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
                ? { providerAccountId: requestedProviderAccountId }
                : {}),
              ...(requestedHarness !== "oa-worker" ? { harness: requestedHarness } : {}),
              ...(providerExecution !== undefined ? { providerExecution } : {}),
              ...(effectiveBranchName !== undefined ? { branchName: effectiveBranchName } : {}),
              ...(req.memoryDoc !== undefined
                ? { memoryDoc: req.memoryDoc }
                : activeProject?.memoryDoc && activeProject.memoryDoc.trim().length > 0
                  ? { memoryDoc: activeProject.memoryDoc }
                  : {}),
              ...(projectLibraryFiles.length > 0 ? { libraryFiles: projectLibraryFiles } : {}),
              repos: envConfig.repos ? [...envConfig.repos] : undefined,
              setupCommand: envConfig.setupCommand,
              gitAuth,
              recall: finalRecall.length > 0 ? finalRecall : undefined,
              ...(forceRecallForTurn ? { forceRecall: true } : {}),
              ...(pinnedContext.length > 0 ? { pinned: pinnedContext } : {}),
              ...(priorWorkspaceCheckpoint !== undefined
                ? { workspaceCheckpoint: priorWorkspaceCheckpoint }
                : {}),
              ...(priorWorkspaceCheckpointStorageId !== undefined
                ? { workspaceCheckpointStorageId: priorWorkspaceCheckpointStorageId }
                : {}),
              bootSandbox,
              loadDesktopHosts,
              executionRoute,
              targetHostId,
              targetHostLabel
            }

            const markTurnDispatchFailed = (err: SandboxBridgeError) => {
              managed.activeRoute = null
              managed.activeTargetHostId = null
              managed.activeTargetHostLabel = null
              managed.activeTurnStartedAtMs = 0
              void Effect.runPromise(
                store
                  .updateTurnState(accountId, turnId, {
                    state: TURN_STATE_FAILED,
                    stopReason: "dispatch_failed",
                    error: err.message
                  })
                  .pipe(Effect.ignore)
              )
              const latest = managed.snapshot
              publish(managed, {
                ...latest,
                seq: latest.seq + 1,
                status: "error",
                messages: latest.messages.map((m) =>
                  m.streaming
                    ? settleMessageActivity(m, {
                      ending: "failed",
                      nowMs: Date.now(),
                      markUnfinishedInterrupted: true
                    })
                    : m
                ),
                lastError: err.message,
                phase: null,
                phaseDetail: null
              })
              return new SessionHubError(err.message, err.status)
            }

            if (useDirect && backend.direct) {
              yield* backend.direct
                .sendTask(sessionId, taskPayload)
                .pipe(Effect.mapError(markTurnDispatchFailed))
            } else if (attachedWorker) {
              yield* attachedWorker
                .sendTask(taskPayload)
                .pipe(Effect.mapError(markTurnDispatchFailed))
            }

            if (forceRecallForTurn) {
              managed.forceNextRecall = false
              managed.pendingHandoffRecall = null
              managed.pendingHandoffGitContext = null
              managed.pendingHandoffModelContextWindow = null
              managed.pendingHandoffTokenBudget = null
            }
            if (managed.pendingHandoffCheckpoint !== null) {
              managed.pendingHandoffCheckpoint = null
              managed.pendingHandoffCheckpointStorageId = null
            }

            return managed.snapshot
          }),

        approve: (sessionId, req, ctx) =>
          Effect.gen(function*() {
            const accountId = resolveAccount(ctx)
            const kind = resolveKind(ctx)
            const { managed, worker: attachedWorker, useDirect } = yield* ensureAttachedOrDirect(
              accountId,
              kind,
              sessionId,
              undefined,
              { preferDirectIfIdle: true }
            )
            const cur = managed.snapshot
            const cleared =
              cur.pendingPermit !== null && cur.pendingPermit.ticket === req.ticket
                ? null
                : cur.pendingPermit
            publish(managed, {
              ...cur,
              seq: cur.seq + 1,
              status: cleared === null ? "running" : cur.status,
              pendingPermit: cleared
            })
            const appendedApproveEv = yield* store
              .appendEvent(accountId, {
                conversation: sessionId,
                turn: managed.currentTurnId,
                event: {
                  kind: "approval",
                  approvalStatus: req.answer ? "approved" : "denied",
                  ticket: req.ticket,
                  text: req.why ?? req.option ?? ""
                },
                compute: attachedWorker?.mode === "local_worker" ? "local" : "sandbox",
                model: cur.model,
                costMsat: 0
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (appendedApproveEv && appendedApproveEv.eventId > managed.lastDbEventId) {
              managed.lastDbEventId = appendedApproveEv.eventId
            }
            if (useDirect && backend.direct) {
              yield* backend.direct
                .sendAnswer(sessionId, req)
                .pipe(Effect.mapError((e: SandboxBridgeError) => new SessionHubError(e.message, e.status)))
            } else if (attachedWorker) {
              yield* attachedWorker
                .sendAnswer(req)
                .pipe(Effect.mapError((e: SandboxBridgeError) => new SessionHubError(e.message, e.status)))
            }
            return managed.snapshot
          }),

        steer: (sessionId, req, ctx) =>
          Effect.gen(function*() {
            const steer = req.steer.trim()
            if (steer.length === 0) {
              return yield* Effect.fail(new SessionHubError("steer must be non-empty", 400))
            }
            const accountId = resolveAccount(ctx)
            const kind = resolveKind(ctx)
            const { managed, worker: attachedWorker, useDirect } = yield* ensureAttachedOrDirect(
              accountId,
              kind,
              sessionId,
              undefined,
              { preferDirectIfIdle: true }
            )
            const id = req.id && req.id.length > 0 ? req.id : `steer-${Date.now()}`
            const cur = managed.snapshot
            const turnNum = req.turn ?? cur.activeTurn
            const nextMessages = appendSteerMessage(managed, cur.messages, steer, turnNum)
            publish(managed, {
              ...cur,
              seq: cur.seq + 1,
              status: "running",
              messages: nextMessages
            })
            const appendedSteerEv = yield* store
              .appendEvent(accountId, {
                conversation: sessionId,
                turn: managed.currentTurnId,
                event: {
                  kind: "approval",
                  approvalStatus: "steered",
                  text: steer
                },
                compute: attachedWorker?.mode === "local_worker" ? "local" : "sandbox",
                model: managed.snapshot.model,
                costMsat: 0
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (appendedSteerEv && appendedSteerEv.eventId > managed.lastDbEventId) {
              managed.lastDbEventId = appendedSteerEv.eventId
            }
            const steerPayload = {
              id,
              steer,
              turn: req.turn ?? managed.snapshot.activeTurn
            }
            if (useDirect && backend.direct) {
              yield* backend.direct
                .sendSteer(sessionId, steerPayload)
                .pipe(Effect.mapError((e: SandboxBridgeError) => new SessionHubError(e.message, e.status)))
            } else if (attachedWorker) {
              yield* attachedWorker
                .sendSteer(steerPayload)
                .pipe(Effect.mapError((e: SandboxBridgeError) => new SessionHubError(e.message, e.status)))
            }
            return managed.snapshot
          }),

        stop: (sessionId, req, ctx) =>
          Effect.gen(function*() {
            const accountId = resolveAccount(ctx)
            const kind = resolveKind(ctx)
            // Persist stop_requested BEFORE signaling the worker so an interrupted/restarted
            // sandbox never auto-resumes a turn the user explicitly stopped.
            yield* store
              .markTurnStopRequested(accountId, sessionId)
              .pipe(Effect.ignore)
            const { managed, worker: attachedWorker, useDirect } = yield* ensureAttachedOrDirect(
              accountId,
              kind,
              sessionId,
              undefined,
              { preferDirectIfIdle: true }
            )
            if (managed.currentTurnId.length > 0) {
              yield* store
                .markTurnStopRequested(accountId, sessionId, managed.currentTurnId)
                .pipe(Effect.ignore)
            }
            let stopDelivered = false
            if (useDirect && backend.direct) {
              const res = yield* backend.direct.sendStop(sessionId, req).pipe(Effect.result)
              if (res._tag === "Success") {
                stopDelivered = true
              } else if (managed.snapshot.status !== "running" && managed.snapshot.status !== "waiting_approval") {
                return yield* Effect.fail(new SessionHubError(res.failure.message, res.failure.status))
              }
            } else if (attachedWorker) {
              const res = yield* attachedWorker.sendStop(req).pipe(Effect.result)
              if (res._tag === "Success") {
                stopDelivered = true
              } else if (managed.snapshot.status !== "running" && managed.snapshot.status !== "waiting_approval") {
                return yield* Effect.fail(new SessionHubError(res.failure.message, res.failure.status))
              }
            }
            if (!stopDelivered) {
              // Worker is already gone/unreachable — settle the turn durably so the UI never stays stuck.
              const nowMs = Date.now()
              const settleTurnId = managed.currentTurnId
              if (settleTurnId.length > 0) {
                yield* store
                  .appendEvent(managed.accountId, {
                    conversation: sessionId,
                    turn: settleTurnId,
                    event: {
                      kind: "cancelled",
                      text: "",
                      stopReason: "stopped",
                      createdAtMs: nowMs
                    },
                    compute: "sandbox",
                    model: managed.snapshot.model,
                    sourceDevice: "control_plane",
                    workspace: managed.snapshot.cwd
                  })
                  .pipe(Effect.ignore)
                yield* store
                  .updateTurnState(managed.accountId, settleTurnId, {
                    state: TURN_STATE_CANCELLED,
                    stopReason: "stopped",
                    updatedAtMs: nowMs
                  })
                  .pipe(Effect.ignore)
              }
              const settledMessages = managed.snapshot.messages.map((m) =>
                m.streaming
                  ? settleMessageActivity(m, {
                    ending: "stopped",
                    nowMs,
                    markUnfinishedInterrupted: false
                  })
                  : m
              )
              publish(managed, {
                ...managed.snapshot,
                seq: managed.snapshot.seq + 1,
                status: "ready",
                messages: settledMessages,
                pendingPermit: null,
                phase: null,
                phaseDetail: null
              })
            }
            return managed.snapshot
          }),

        listQueue: (sessionId, ctx) =>
          Effect.gen(function*() {
            const accountId = resolveAccount(ctx)
            const managed = yield* ensureManaged(accountId, sessionId)
            return [...managed.queuedTurns]
          }),

        enqueueTurn: (sessionId, req, ctx) =>
          Effect.gen(function*() {
            const text = req.task.trim()
            const attachments = sanitizeImageAttachments(req.attachments)
            const fileAttachments = req.fileAttachments ?? []
            const contextChips = req.contextChips ?? []
            if (
              text.length === 0 &&
              attachments.length === 0 &&
              fileAttachments.length === 0 &&
              contextChips.length === 0
            ) {
              return yield* Effect.fail(
                new SessionHubError("Queued follow-up must have text, attachments, or context chips", 400)
              )
            }
            const accountId = resolveAccount(ctx)
            const managed = yield* ensureManaged(accountId, sessionId, undefined, {
              createIfMissing: true
            })
            if (ctx?.accountKind !== undefined) {
              managed.accountKind = ctx.accountKind
            }
            if (ctx?.callbackUrl) {
              managed.lastCallbackUrl = ctx.callbackUrl
            }
            const keepQueueFileAttachments = (
              files: ReadonlyArray<FileAttachmentRef>
            ): ReadonlyArray<FileAttachmentRef> =>
              files.map((f) =>
                f.uploadId !== undefined
                  ? stripFileAttachmentExtractedTextForEvent([f])[0]!
                  : f
              )
            const nowMs = Date.now()
            const item: QueuedTurnItem = {
              id: `q_${makeTurnId().slice(4, 20)}`,
              text,
              ...(attachments.length > 0 ? { attachments: [...attachments] } : {}),
              ...(fileAttachments.length > 0
                ? { fileAttachments: [...keepQueueFileAttachments(fileAttachments)] }
                : {}),
              ...(contextChips.length > 0 ? { contextChips: [...contextChips] } : {}),
              ...(req.model !== undefined ? { model: req.model } : {}),
              ...(req.effort !== undefined ? { effort: req.effort } : {}),
              ...(req.mode !== undefined ? { mode: req.mode } : {}),
              ...(req.gated !== undefined ? { gated: req.gated } : {}),
              ...(req.environmentId !== undefined ? { environmentId: req.environmentId } : {}),
              ...(req.teamId !== undefined ? { teamId: req.teamId } : {}),
              ...(req.projectId !== undefined ? { projectId: req.projectId } : {}),
              createdAtMs: nowMs,
              updatedAtMs: nowMs
            }
            managed.queuedTurns.push(item)
            const snapshot = yield* persistQueuedTurns(managed)
            return { item, queue: [...managed.queuedTurns], snapshot }
          }),

        editQueuedTurn: (sessionId, queuedId, req, ctx) =>
          Effect.gen(function*() {
            const accountId = resolveAccount(ctx)
            const managed = yield* ensureManaged(accountId, sessionId)
            const idx = managed.queuedTurns.findIndex((item) => item.id === queuedId)
            if (idx < 0) {
              return yield* Effect.fail(new SessionHubError("Queued turn not found", 404))
            }
            const existing = managed.queuedTurns[idx]!
            const nextText = req.task !== undefined ? req.task.trim() : existing.text
            const nextAttachments =
              req.attachments !== undefined
                ? sanitizeImageAttachments(req.attachments)
                : existing.attachments ?? []
            const nextFileAttachments =
              req.fileAttachments !== undefined
                ? req.fileAttachments.map((f) =>
                    f.uploadId !== undefined
                      ? stripFileAttachmentExtractedTextForEvent([f])[0]!
                      : f
                  )
                : existing.fileAttachments ?? []
            const nextContextChips =
              req.contextChips !== undefined ? req.contextChips : existing.contextChips ?? []
            if (
              nextText.length === 0 &&
              nextAttachments.length === 0 &&
              nextFileAttachments.length === 0 &&
              nextContextChips.length === 0
            ) {
              return yield* Effect.fail(
                new SessionHubError("Queued turn cannot be empty", 400)
              )
            }
            const updated: QueuedTurnItem = {
              id: existing.id,
              text: nextText,
              ...(nextAttachments.length > 0 ? { attachments: [...nextAttachments] } : {}),
              ...(nextFileAttachments.length > 0
                ? { fileAttachments: [...nextFileAttachments] }
                : {}),
              ...(nextContextChips.length > 0 ? { contextChips: [...nextContextChips] } : {}),
              ...(req.model !== undefined
                ? { model: req.model }
                : existing.model !== undefined
                  ? { model: existing.model }
                  : {}),
              ...(req.effort !== undefined
                ? { effort: req.effort }
                : existing.effort !== undefined
                  ? { effort: existing.effort }
                  : {}),
              ...(req.mode !== undefined
                ? { mode: req.mode }
                : existing.mode !== undefined
                  ? { mode: existing.mode }
                  : {}),
              ...(req.gated !== undefined
                ? { gated: req.gated }
                : existing.gated !== undefined
                  ? { gated: existing.gated }
                  : {}),
              ...(existing.environmentId !== undefined
                ? { environmentId: existing.environmentId }
                : {}),
              ...(existing.teamId !== undefined ? { teamId: existing.teamId } : {}),
              ...(existing.projectId !== undefined ? { projectId: existing.projectId } : {}),
              createdAtMs: existing.createdAtMs,
              updatedAtMs: Date.now()
            }
            managed.queuedTurns[idx] = updated
            const snapshot = yield* persistQueuedTurns(managed)
            return { item: updated, queue: [...managed.queuedTurns], snapshot }
          }),

        removeQueuedTurn: (sessionId, queuedId, ctx) =>
          Effect.gen(function*() {
            const accountId = resolveAccount(ctx)
            const managed = yield* ensureManaged(accountId, sessionId)
            const idx = managed.queuedTurns.findIndex((item) => item.id === queuedId)
            if (idx < 0) {
              return { removed: false, queue: [...managed.queuedTurns], snapshot: managed.snapshot }
            }
            managed.queuedTurns.splice(idx, 1)
            const snapshot = yield* persistQueuedTurns(managed)
            return { removed: true, queue: [...managed.queuedTurns], snapshot }
          }),

        promoteQueuedTurn: (sessionId, queuedId, ctx) =>
          Effect.gen(function*() {
            const accountId = resolveAccount(ctx)
            const managed = yield* ensureManaged(accountId, sessionId)
            const idx = managed.queuedTurns.findIndex((item) => item.id === queuedId)
            if (idx < 0) {
              return yield* Effect.fail(new SessionHubError("Queued turn not found", 404))
            }
            const [item] = managed.queuedTurns.splice(idx, 1)
            yield* persistQueuedTurns(managed)
            const isRunning =
              managed.snapshot.status === "running" ||
              managed.snapshot.status === "waiting_approval"

            if (isRunning) {
              const resolvedFiles: ReadonlyArray<FileAttachmentRef> =
                item!.fileAttachments && item!.fileAttachments.length > 0 && uploadStoreOpt._tag === "Some"
                  ? yield* uploadStoreOpt.value.resolveAttachmentsForTurn(
                      accountId,
                      sessionId,
                      item!.fileAttachments
                    )
                  : item!.fileAttachments ?? []
              const steerText = buildTaskWithComposerContext({
                prompt: item!.text,
                contextChips: item!.contextChips,
                fileAttachments: resolvedFiles
              })
              const snap = yield* hubApi.steer(
                sessionId,
                {
                  steer: steerText.length > 0 ? steerText : "Continue with attached context.",
                  turn: managed.snapshot.activeTurn
                },
                ctx
              )
              return { mode: "steered" as const, queue: [...managed.queuedTurns], snapshot: snap }
            }

            const snap = yield* hubApi.startTurn(
              sessionId,
              {
                task: item!.text,
                ...(item!.attachments && item!.attachments.length > 0
                  ? { attachments: [...item!.attachments] }
                  : {}),
                ...(item!.fileAttachments && item!.fileAttachments.length > 0
                  ? { fileAttachments: [...item!.fileAttachments] }
                  : {}),
                ...(item!.contextChips && item!.contextChips.length > 0
                  ? { contextChips: [...item!.contextChips] }
                  : {}),
                ...(item!.model !== undefined ? { model: item!.model } : {}),
                ...(item!.effort !== undefined ? { effort: item!.effort } : {}),
                ...(item!.mode !== undefined ? { mode: item!.mode } : {}),
                ...(item!.gated !== undefined ? { gated: item!.gated } : {}),
                ...(item!.environmentId !== undefined
                  ? { environmentId: item!.environmentId }
                  : {}),
                ...(item!.teamId !== undefined ? { teamId: item!.teamId } : {}),
                ...(item!.projectId !== undefined ? { projectId: item!.projectId } : {})
              },
              ctx
            )
            return { mode: "started" as const, queue: [...managed.queuedTurns], snapshot: snap }
          }),

        recoverActiveTurns: (opts) =>
          Effect.gen(function*() {
            const candidates = yield* store
              .listRecoverableTurns({
                nowMs: opts?.nowMs,
                maxAgeMs: AUTO_RESUME_MAX_AGE_MS,
                maxAttempts: MAX_AUTO_RESUME_ATTEMPTS,
                limit: 32
              })
              .pipe(Effect.mapError((e: EventStoreError) => new SessionHubError(e.message, e.status)))
            const recovered: Array<{ readonly conversation: string; readonly turn: string; readonly attempt: number }> = []
            const skipped: Array<{ readonly conversation: string; readonly turn: string; readonly reason: string }> = []
            const reason = opts?.reason || "bridge_startup"
            for (const turn of candidates) {
              const out = yield* recoverDurableTurn(turn, reason, {
                callbackUrl: opts?.callbackUrl,
                nowMs: opts?.nowMs
              }).pipe(
                Effect.orElseSucceed((err) => ({
                  resumed: false,
                  reason: err.message,
                  attempt: turn.snapshot.resumeAttempts
                }))
              )
              if (out.resumed) {
                recovered.push({ conversation: turn.conversation, turn: turn.id, attempt: out.attempt })
              } else {
                skipped.push({ conversation: turn.conversation, turn: turn.id, reason: out.reason })
              }
            }
            return { recovered, skipped }
          }),

        executeTurnSideEffect: (opts) =>
          Effect.gen(function*() {
            const explicitTurn = opts.turnId?.trim() || ""
            let turnId = explicitTurn
            if (turnId.length === 0) {
              const managed = sessions.get(sessionKey(opts.accountId, opts.sessionId))
              if (managed && managed.currentTurnId.length > 0) {
                turnId = managed.currentTurnId
              } else {
                const latest = yield* store
                  .getLatestTurn(opts.accountId, opts.sessionId)
                  .pipe(Effect.orElseSucceed(() => null))
                if (latest) {
                  turnId = latest.id
                }
              }
            }
            if (turnId.length === 0) {
              return yield* Effect.fail(
                new SessionHubError("No active turn found for side effect execution", 400)
              )
            }
            return yield* executeWithSideEffectOutbox(store, {
              ctx: {
                accountId: opts.accountId,
                conversationId: opts.sessionId,
                turnId,
                ...(opts.toolCallId !== undefined ? { toolCallId: opts.toolCallId } : {}),
                ...(opts.idempotencyKey !== undefined ? { idempotencyKey: opts.idempotencyKey } : {}),
                ...(opts.verifiedRetry !== undefined ? { verifiedRetry: opts.verifiedRetry } : {}),
                ...(opts.confirmationToken !== undefined
                  ? { confirmationToken: opts.confirmationToken }
                  : {}),
                sourceDevice: "control_plane"
              },
              target: opts.target,
              toolName: opts.toolName,
              args: opts.args,
              ...(opts.summary !== undefined ? { summary: opts.summary } : {}),
              execute: opts.execute,
              ...(opts.extractReceipt !== undefined ? { extractReceipt: opts.extractReceipt } : {}),
              ...(opts.extractError !== undefined ? { extractError: opts.extractError } : {})
            })
          }),

        getGoalState: (sessionId, ctx) =>
          Effect.gen(function*() {
            const accountId = resolveAccount(ctx)
            const managed = yield* ensureManaged(accountId, sessionId)
            yield* Effect.promise(() => managed.goalAuditChain.catch(() => undefined))
            return managed.goalState
          }),

        getSessionRoutingHint: (accountId, sessionId) =>
          Effect.sync(() => {
            const managed = sessions.get(sessionKey(accountId, sessionId))
            if (!managed) return null
            return {
              route: managed.activeRoute,
              targetHostId: managed.activeTargetHostId
            }
          }),

        invalidateSessionCache: (accountId, sessionId) =>
          Effect.gen(function*() {
            const key = sessionKey(accountId, sessionId)
            const managed = sessions.get(key)
            if (!managed) return
            const detachedWorker = managed.worker
            managed.worker = null
            sessions.delete(key)
            if (detachedWorker?.detach) {
              yield* detachedWorker.detach().pipe(Effect.ignore)
            }
          }),

        verifyGoalTurn: (sessionId, opts, ctx) =>
          Effect.gen(function*() {
            const accountId = resolveAccount(ctx)
            const managed = yield* ensureManaged(accountId, sessionId, opts?.cwd, {
              createIfMissing: true
            })
            const overrideSpec = opts?.spec
              ? normalizeGoalSpec(opts.spec, {
                  ...(managed.snapshot.projectId ? { projectId: managed.snapshot.projectId } : {}),
                  ...(opts.cwd || managed.snapshot.cwd
                    ? { cwd: opts.cwd || managed.snapshot.cwd }
                    : {})
                })
              : undefined
            if (overrideSpec === undefined && managed.goalState === null) {
              return yield* Effect.fail(
                new SessionHubError("No active goal configured for this session.", 400)
              )
            }
            const lastAssistant = [...managed.snapshot.messages]
              .reverse()
              .find((m) => m.role === "assistant")
            const replyText = opts?.assistantReply ?? lastAssistant?.text ?? ""
            const result = yield* executeGoalAuditForManaged(managed, {
              finishedTurnId: opts?.turnId ?? managed.currentTurnId,
              finishedTurnNum: lastAssistant?.turn ?? managed.snapshot.activeTurn,
              assistantReply: replyText,
              overrideSpec,
              cwd: opts?.cwd,
              spentUsd: opts?.spentUsd,
              requireStageB: opts?.requireStageB,
              autoReopen: false
            })
            if (result === null) {
              return yield* Effect.fail(
                new SessionHubError("Goal verification did not produce a report.", 409)
              )
            }
            return result
          }),

        switchProvider: (sessionId, req, ctx) =>
          Effect.gen(function*() {
            const targetModel = req.model.trim()
            if (targetModel.length === 0) {
              return yield* Effect.fail(new SessionHubError("model must be non-empty", 400))
            }
            const accountId = resolveAccount(ctx)
            const managed = yield* ensureManaged(accountId, sessionId, undefined, {
              createIfMissing: true
            })
            if (ctx?.accountKind !== undefined) {
              managed.accountKind = ctx.accountKind
            }
            if (ctx?.callbackUrl) {
              managed.lastCallbackUrl = ctx.callbackUrl
            }

            const prevProviderAccountId =
              managed.activeProviderAccountId || MANAGED_PROVIDER_ACCOUNT_ID
            const prevProviderLabel = managed.activeProviderLabel || "OpenAgents Managed"
            const prevModel = managed.snapshot.model
            const prevHarness = managed.activeHarness

            const targetProviderAccountId =
              req.providerAccountId?.trim() || MANAGED_PROVIDER_ACCOUNT_ID

            let targetProviderKind: "anthropic" | "openai" | "google" | "openagents" = "openagents"
            let targetProviderLabel = "OpenAgents Managed"
            let resolvedContextWindow: number | undefined =
              typeof req.modelContextWindow === "number" &&
              Number.isFinite(req.modelContextWindow) &&
              req.modelContextWindow > 0
                ? Math.floor(req.modelContextWindow)
                : undefined

            if (
              providerAccountServiceOpt._tag === "Some" &&
              targetProviderAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
            ) {
              const acct = yield* providerAccountServiceOpt.value
                .getAccount(accountId, targetProviderAccountId)
                .pipe(Effect.orElseSucceed(() => null))
              if (acct !== null) {
                targetProviderKind = acct.provider
                targetProviderLabel = acct.label || providerDisplayName(acct.provider)
                if (resolvedContextWindow === undefined) {
                  const shortId = targetModel.includes("/")
                    ? targetModel.slice(targetModel.indexOf("/") + 1)
                    : targetModel
                  const matchedModel = acct.availableModels.find(
                    (m) => m.id === targetModel || m.id === shortId
                  )
                  if (matchedModel && matchedModel.contextWindow > 0) {
                    resolvedContextWindow = matchedModel.contextWindow
                  }
                }
              }
            }
            if (resolvedContextWindow === undefined) {
              const shortId = targetModel.includes("/")
                ? targetModel.slice(targetModel.indexOf("/") + 1)
                : targetModel
              for (const models of Object.values(DEFAULT_PROVIDER_MODELS)) {
                const match = models.find((m) => m.id === targetModel || m.id === shortId)
                if (match && match.contextWindow > 0) {
                  resolvedContextWindow = match.contextWindow
                  break
                }
              }
            }

            const targetHarness: ProviderHarness =
              req.harness ?? defaultHarnessForProvider(targetProviderKind)
            const currentTarget: "cloud" | "desktop" =
              managed.activeExecutionTarget ??
              managed.snapshot.executionTarget ??
              (managed.activeRoute === "connected_device" ? "desktop" : "cloud")
            const isLocalSession = backend.mode === "local_worker" || currentTarget === "desktop"

            // Validate provider credentials & execution scope BEFORE recording the switch.
            const verifiedExec = yield* resolveProviderExecutionForTurn({
              accountId,
              providerAccountId: targetProviderAccountId,
              harness: targetHarness,
              target: isLocalSession ? "local" : "cloud",
              callbackUrl: ctx?.callbackUrl ?? managed.lastCallbackUrl
            })
            if (verifiedExec !== undefined) {
              targetProviderKind = verifiedExec.provider
              targetProviderLabel =
                targetProviderLabel === "OpenAgents Managed"
                  ? providerDisplayName(verifiedExec.provider)
                  : targetProviderLabel
            }

            if (
              req.stopActiveTurn !== false &&
              (managed.snapshot.status === "running" ||
                managed.snapshot.status === "waiting_approval")
            ) {
              yield* hubApi.stop(sessionId, { interrupt: true }, ctx).pipe(Effect.ignore)
            }

            const persistedEvents = yield* loadAllConversationEvents(
              store,
              managed.accountId,
              sessionId
            ).pipe(Effect.orElseSucceed(() => []))
            const tokenBudget =
              req.tokenBudget ?? resolveConfiguredHandoffTokenCap(process.env["OA_HANDOFF_TOKEN_CAP"])
            const handoffOpts = {
              sessionId,
              tokenBudget,
              ...(resolvedContextWindow !== undefined
                ? { modelContextWindow: resolvedContextWindow }
                : {}),
              ...(req.continuePrompt !== undefined && req.continuePrompt.trim().length > 0
                ? { newPromptText: req.continuePrompt.trim() }
                : {}),
              fromProvider: prevProviderLabel,
              toProvider: targetProviderLabel,
              ...(prevModel ? { fromModel: prevModel } : {}),
              toModel: targetModel,
              fromHarness: prevHarness,
              toHarness: targetHarness
            }
            const handoff =
              persistedEvents.length > 0
                ? buildPortableHandoff(persistedEvents, handoffOpts)
                : buildPortableHandoffFromMessages(managed.snapshot.messages, handoffOpts)

            const nowMs = Date.now()
            const record: ContextHandoffRecord = {
              kind: "provider_handoff",
              fromProviderAccountId: prevProviderAccountId,
              toProviderAccountId: targetProviderAccountId,
              ...(prevModel ? { fromModel: prevModel } : {}),
              toModel: targetModel,
              fromHarness: prevHarness,
              toHarness: targetHarness,
              ...(req.effort && req.effort.trim().length > 0 ? { toEffort: req.effort.trim() } : {}),
              estimatedTokens: handoff.estimatedTokens,
              tokenBudget: handoff.tokenBudget,
              omittedTurnsCount: handoff.omittedTurnsCount,
              includedTurnIds: handoff.includedTurnIds,
              wasCompacted: handoff.wasCompacted,
              retrievalHint: handoff.retrievalHint,
              createdAtMs: nowMs
            }

            const appendedHandoff = yield* store
              .appendEvent(managed.accountId, {
                conversation: sessionId,
                turn: managed.currentTurnId || makeTurnId(),
                event: encodeHandoffCloudEvent(record),
                compute: isLocalSession ? "local" : "sandbox",
                model: targetModel,
                costMsat: 0,
                sourceDevice: "control_plane",
                workspace: managed.snapshot.cwd
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (appendedHandoff && appendedHandoff.eventId > managed.lastDbEventId) {
              managed.lastDbEventId = appendedHandoff.eventId
              managed.lastEventAtMs = appendedHandoff.createdAtMs
            }

            managed.activeProviderAccountId = targetProviderAccountId
            managed.activeProviderLabel = targetProviderLabel
            managed.activeHarness = targetHarness
            managed.activeProviderRateLimited = false
            managed.pendingHandoffRecall = handoff.recallPairs
            managed.pendingHandoffGitContext = null
            managed.pendingHandoffModelContextWindow = resolvedContextWindow ?? null
            managed.pendingHandoffTokenBudget = tokenBudget
            managed.forceNextRecall = true

            const cur = managed.snapshot
            const nextSnap: SessionSnapshot = {
              ...cur,
              seq: cur.seq + 1,
              model: targetModel,
              providerAccountId: targetProviderAccountId,
              providerLabel: targetProviderLabel,
              harness: targetHarness,
              lastHandoff: {
                kind: "provider_handoff",
                ...(prevModel ? { fromModel: prevModel } : {}),
                toModel: targetModel,
                toProviderAccountId: targetProviderAccountId,
                estimatedTokens: handoff.estimatedTokens,
                tokenBudget: handoff.tokenBudget,
                omittedTurnsCount: handoff.omittedTurnsCount,
                wasCompacted: handoff.wasCompacted,
                createdAtMs: nowMs
              }
            }
            publish(managed, nextSnap)

            if (managed.snapshot.projectId && projectWorkspaceStore._tag === "Some") {
              const validEffort: EffortLevel | undefined =
                req.effort === "low" ||
                req.effort === "medium" ||
                req.effort === "high" ||
                req.effort === "max"
                  ? req.effort
                  : undefined
              yield* projectWorkspaceStore.value
                .updateThreadState(managed.accountId, managed.snapshot.projectId, sessionId, {
                  threadModel: targetModel,
                  providerAccountId: targetProviderAccountId,
                  harness: targetHarness,
                  ...(validEffort !== undefined ? { threadEffort: validEffort } : {})
                })
                .pipe(Effect.ignore)
            }

            let finalSnapshot = managed.snapshot
            if (req.continuePrompt && req.continuePrompt.trim().length > 0) {
              finalSnapshot = yield* hubApi.startTurn(
                sessionId,
                {
                  task: req.continuePrompt.trim(),
                  model: targetModel,
                  providerAccountId: targetProviderAccountId,
                  harness: targetHarness,
                  ...(req.effort && req.effort.trim().length > 0 ? { effort: req.effort.trim() } : {}),
                  ...(managed.activeExecutionTarget !== null
                    ? { executionTarget: managed.activeExecutionTarget }
                    : {}),
                  ...(managed.activeDesktopHostId !== null
                    ? { desktopHostId: managed.activeDesktopHostId }
                    : {}),
                  ...(managed.activeBranchName !== null
                    ? { branchName: managed.activeBranchName }
                    : {})
                },
                ctx
              )
            }

            return {
              ok: true as const,
              sessionId,
              handoff,
              record,
              snapshot: finalSnapshot
            }
          }),

        switchRuntime: (sessionId, req, ctx, opts) =>
          Effect.gen(function*() {
            const targetRuntimeId = req.targetRuntimeId.trim()
            if (targetRuntimeId.length === 0) {
              return yield* Effect.fail(new SessionHubError("targetRuntimeId must be non-empty", 400))
            }
            const accountId = resolveAccount(ctx)
            const managed = yield* ensureManaged(accountId, sessionId, undefined, {
              createIfMissing: true
            })
            if (ctx?.accountKind !== undefined) {
              managed.accountKind = ctx.accountKind
            }
            if (ctx?.callbackUrl) {
              managed.lastCallbackUrl = ctx.callbackUrl
            }

            const targetRuntime =
              agentRuntimeStoreOpt._tag === "Some"
                ? yield* agentRuntimeStoreOpt.value
                    .getRuntime(accountId, targetRuntimeId)
                    .pipe(Effect.orElseSucceed(() => null))
                : null

            if (agentRuntimeStoreOpt._tag === "Some" && targetRuntime === null) {
              return yield* Effect.fail(
                new SessionHubError(`Runtime "${targetRuntimeId}" not found.`, 404)
              )
            }

            const prevRuntimeId = managed.activeRuntimeId ?? null
            const prevRuntimeLabel =
              managed.activeRuntimeLabel ?? managed.activeProviderLabel ?? "OpenAgents Managed"
            const prevRuntimeKind = managed.activeRuntimeKind ?? undefined
            const prevProviderAccountId =
              managed.activeProviderAccountId || MANAGED_PROVIDER_ACCOUNT_ID
            const prevModel = managed.snapshot.model
            const prevHarness = managed.activeHarness

            const targetRuntimeKind: AgentRuntimeKind = targetRuntime?.kind ?? "acp_local"
            const targetRuntimeLabel = targetRuntime?.displayName ?? targetRuntimeId
            const targetCapabilities: AgentRuntimeCapabilities =
              targetRuntime?.capabilities ??
              defaultCapabilitiesForRuntimeKind(
                targetRuntimeKind,
                targetRuntime?.hostScope ??
                  (req.targetExecutionTarget === "desktop" ? "desktop" : "cloud")
              )

            const transportModel =
              targetRuntime &&
              (targetRuntime.transportConfig.kind === "remote_api" ||
                targetRuntime.transportConfig.kind === "remote_ws" ||
                targetRuntime.transportConfig.kind === "openai_compat" ||
                targetRuntime.transportConfig.kind === "a2a")
                ? targetRuntime.transportConfig.model
                : undefined
            const targetModel =
              req.targetModel?.trim() ||
              transportModel ||
              targetRuntime?.registryAgentId ||
              managed.snapshot.model ||
              targetRuntimeId
            const targetProviderAccountId =
              targetRuntime?.providerAccountId?.trim() || prevProviderAccountId
            const isAcpKind =
              targetRuntimeKind === "acp_registry" ||
              targetRuntimeKind === "acp_local" ||
              targetRuntimeKind === "acp_remote"
            const targetHarness: ProviderHarness = isAcpKind
              ? "acp"
              : targetRuntime?.transportConfig.kind === "native" &&
                  isProviderHarness(targetRuntime.transportConfig.harness)
                ? targetRuntime.transportConfig.harness
                : targetRuntime?.transportConfig.kind === "native"
                  ? defaultHarnessForProvider(targetRuntime.transportConfig.provider)
                  : "oa-worker"

            const targetExecutionTarget: "cloud" | "desktop" =
              req.targetExecutionTarget ??
              (targetRuntime?.hostScope === "desktop"
                ? "desktop"
                : managed.activeExecutionTarget ?? "cloud")
            const targetDesktopHostId: string | null =
              targetExecutionTarget === "desktop"
                ? (req.targetDesktopHostId?.trim() ||
                  targetRuntime?.desktopHostId ||
                  managed.activeDesktopHostId ||
                  null)
                : null
            const isLocalSession =
              backend.mode === "local_worker" || targetExecutionTarget === "desktop"

            if (
              req.stopActiveTurn !== false &&
              (managed.snapshot.status === "running" ||
                managed.snapshot.status === "waiting_approval")
            ) {
              yield* hubApi.stop(sessionId, { interrupt: true }, ctx).pipe(Effect.ignore)
            }

            const persistedEvents = yield* loadAllConversationEvents(
              store,
              managed.accountId,
              sessionId
            ).pipe(Effect.orElseSucceed(() => []))

            // Extract remote PR URL / branch emitted by external hosted runtimes (e.g. Devin)
            const remotePrTarget = extractRemotePrHandoffTarget(persistedEvents)
            const branchToCheckout =
              remotePrTarget?.branch ??
              (remotePrTarget?.prNumber !== null && remotePrTarget?.prNumber !== undefined
                ? `pr/${remotePrTarget.prNumber}`
                : null)
            let remotePrCheckout: RemotePrCheckoutOutcome = {
              attempted: false,
              checkedOut: false,
              prUrl: remotePrTarget?.prUrl ?? null,
              branch: branchToCheckout
            }

            const shouldCheckoutPrBranch =
              req.checkoutRemotePrBranch !== false &&
              targetCapabilities.hasWorkspaceFs &&
              remotePrTarget !== null &&
              (branchToCheckout !== null || remotePrTarget.prUrl !== null)

            if (shouldCheckoutPrBranch) {
              if (opts?.checkoutRemotePrBranch !== undefined) {
                const outcome = yield* opts.checkoutRemotePrBranch({
                  sessionId,
                  accountId,
                  prUrl: remotePrTarget.prUrl,
                  branch: branchToCheckout,
                  ...(req.repoDir ? { repoDir: req.repoDir } : {}),
                  targetRuntimeId
                })
                remotePrCheckout = {
                  attempted: true,
                  checkedOut: outcome.checkedOut,
                  prUrl: remotePrTarget.prUrl,
                  branch: branchToCheckout,
                  ...(outcome.error !== undefined ? { error: outcome.error } : {})
                }
              } else if (workspaceServiceOpt._tag === "Some" && branchToCheckout !== null) {
                const switchRes = yield* workspaceServiceOpt.value
                  .runGitAction({
                    action: "switch_branch",
                    branch: branchToCheckout,
                    ...(req.repoDir ? { repoDir: req.repoDir } : {})
                  })
                  .pipe(Effect.result)
                if (switchRes._tag === "Success" && switchRes.success.ok) {
                  remotePrCheckout = {
                    attempted: true,
                    checkedOut: true,
                    prUrl: remotePrTarget.prUrl,
                    branch: branchToCheckout
                  }
                } else {
                  const createRes = yield* workspaceServiceOpt.value
                    .runGitAction({
                      action: "create_branch",
                      branch: branchToCheckout,
                      ...(req.repoDir ? { repoDir: req.repoDir } : {})
                    })
                    .pipe(Effect.result)
                  if (createRes._tag === "Success" && createRes.success.ok) {
                    remotePrCheckout = {
                      attempted: true,
                      checkedOut: true,
                      prUrl: remotePrTarget.prUrl,
                      branch: branchToCheckout
                    }
                  } else {
                    const errMsg =
                      createRes._tag === "Failure"
                        ? createRes.failure.message
                        : createRes.success.error ||
                          (switchRes._tag === "Failure"
                            ? switchRes.failure.message
                            : switchRes.success.error || "Branch checkout failed")
                    remotePrCheckout = {
                      attempted: true,
                      checkedOut: false,
                      prUrl: remotePrTarget.prUrl,
                      branch: branchToCheckout,
                      error: errMsg
                    }
                  }
                }
              } else {
                remotePrCheckout = {
                  attempted: true,
                  checkedOut: false,
                  prUrl: remotePrTarget.prUrl,
                  branch: branchToCheckout,
                  error: "No local or sandbox workspace service attached for PR branch checkout."
                }
              }
            }

            const tokenBudget =
              req.tokenCap ??
              req.tokenBudget ??
              resolveConfiguredHandoffTokenCap(process.env["OA_HANDOFF_TOKEN_CAP"])
            const handoffOpts = {
              sessionId,
              tokenBudget,
              ...(typeof req.modelContextWindow === "number" && req.modelContextWindow > 0
                ? { modelContextWindow: Math.floor(req.modelContextWindow) }
                : {}),
              ...(req.continuePrompt !== undefined && req.continuePrompt.trim().length > 0
                ? { newPromptText: req.continuePrompt.trim() }
                : {}),
              fromProvider: prevRuntimeLabel,
              toProvider: targetRuntimeLabel,
              ...(prevRuntimeId !== null ? { fromRuntimeId: prevRuntimeId } : {}),
              toRuntimeId: targetRuntimeId,
              fromRuntimeLabel: prevRuntimeLabel,
              toRuntimeLabel: targetRuntimeLabel,
              ...(prevRuntimeKind !== undefined ? { fromRuntimeKind: prevRuntimeKind } : {}),
              toRuntimeKind: targetRuntimeKind,
              ...(prevModel ? { fromModel: prevModel } : {}),
              toModel: targetModel,
              fromHarness: prevHarness,
              toHarness: targetHarness,
              ...(remotePrTarget?.prUrl ? { remotePrUrl: remotePrTarget.prUrl } : {}),
              ...(branchToCheckout ? { remotePrBranch: branchToCheckout } : {}),
              ...(branchToCheckout
                ? {
                    gitState: {
                      branchName: branchToCheckout
                    }
                  }
                : {})
            }
            const handoff =
              persistedEvents.length > 0
                ? buildPortableHandoff(persistedEvents, handoffOpts)
                : buildPortableHandoffFromMessages(managed.snapshot.messages, handoffOpts)

            const nowMs = Date.now()
            const record: ContextHandoffRecord = {
              kind: "runtime_handoff",
              fromProviderAccountId: prevProviderAccountId,
              toProviderAccountId: targetProviderAccountId,
              ...(prevRuntimeId !== null ? { fromRuntimeId: prevRuntimeId } : {}),
              toRuntimeId: targetRuntimeId,
              fromRuntimeLabel: prevRuntimeLabel,
              toRuntimeLabel: targetRuntimeLabel,
              ...(prevRuntimeKind !== undefined ? { fromRuntimeKind: prevRuntimeKind } : {}),
              toRuntimeKind: targetRuntimeKind,
              ...(prevModel ? { fromModel: prevModel } : {}),
              toModel: targetModel,
              fromHarness: prevHarness,
              toHarness: targetHarness,
              ...(req.targetEffort && req.targetEffort.trim().length > 0
                ? { toEffort: req.targetEffort.trim() }
                : {}),
              toTarget: targetExecutionTarget,
              ...(targetDesktopHostId !== null ? { toDesktopHostId: targetDesktopHostId } : {}),
              ...(branchToCheckout ? { branchName: branchToCheckout } : {}),
              ...(remotePrTarget?.prUrl ? { remotePrUrl: remotePrTarget.prUrl } : {}),
              ...(branchToCheckout ? { remotePrBranch: branchToCheckout } : {}),
              ...(remotePrCheckout.attempted
                ? { remotePrCheckedOut: remotePrCheckout.checkedOut }
                : {}),
              estimatedTokens: handoff.estimatedTokens,
              tokenBudget: handoff.tokenBudget,
              omittedTurnsCount: handoff.omittedTurnsCount,
              includedTurnIds: handoff.includedTurnIds,
              wasCompacted: handoff.wasCompacted,
              retrievalHint: handoff.retrievalHint,
              createdAtMs: nowMs
            }

            const appendedHandoff = yield* store
              .appendEvent(managed.accountId, {
                conversation: sessionId,
                turn: managed.currentTurnId || makeTurnId(),
                event: encodeHandoffCloudEvent(record),
                compute: isLocalSession ? "local" : "sandbox",
                model: targetModel,
                costMsat: 0,
                sourceDevice: "control_plane",
                workspace: managed.snapshot.cwd
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (appendedHandoff && appendedHandoff.eventId > managed.lastDbEventId) {
              managed.lastDbEventId = appendedHandoff.eventId
              managed.lastEventAtMs = appendedHandoff.createdAtMs
            }

            managed.activeRuntimeId = targetRuntimeId
            managed.activeRuntimeKind = targetRuntimeKind
            managed.activeRuntimeLabel = targetRuntimeLabel
            managed.activeRuntimeCapabilities = targetCapabilities
            managed.activeProviderAccountId = targetProviderAccountId
            managed.activeProviderLabel = targetRuntimeLabel
            managed.activeHarness = targetHarness
            managed.activeExecutionTarget = targetExecutionTarget
            managed.activeDesktopHostId = targetDesktopHostId
            if (branchToCheckout) {
              managed.activeBranchName = branchToCheckout
            }
            managed.pendingHandoffRecall = handoff.recallPairs
            managed.pendingHandoffGitContext = branchToCheckout
              ? { branchName: branchToCheckout }
              : null
            managed.pendingHandoffModelContextWindow = req.modelContextWindow ?? null
            managed.pendingHandoffTokenBudget = tokenBudget
            managed.forceNextRecall = true

            const cur = managed.snapshot
            const nextSnap: SessionSnapshot = {
              ...cur,
              seq: cur.seq + 1,
              model: targetModel,
              providerAccountId: targetProviderAccountId,
              providerLabel: targetRuntimeLabel,
              runtimeId: targetRuntimeId,
              runtimeKind: targetRuntimeKind,
              runtimeLabel: targetRuntimeLabel,
              runtimeCapabilities: targetCapabilities,
              harness: targetHarness,
              executionTarget: targetExecutionTarget,
              ...(targetDesktopHostId !== null ? { desktopHostId: targetDesktopHostId } : {}),
              ...(branchToCheckout ? { branchName: branchToCheckout } : {}),
              lastHandoff: {
                kind: "runtime_handoff",
                ...(prevModel ? { fromModel: prevModel } : {}),
                toModel: targetModel,
                ...(prevRuntimeId !== null ? { fromRuntimeId: prevRuntimeId } : {}),
                toRuntimeId: targetRuntimeId,
                fromRuntimeLabel: prevRuntimeLabel,
                toRuntimeLabel: targetRuntimeLabel,
                ...(prevRuntimeKind !== undefined ? { fromRuntimeKind: prevRuntimeKind } : {}),
                toRuntimeKind: targetRuntimeKind,
                toProviderAccountId: targetProviderAccountId,
                toTarget: targetExecutionTarget,
                ...(branchToCheckout ? { branchName: branchToCheckout } : {}),
                ...(remotePrTarget?.prUrl ? { remotePrUrl: remotePrTarget.prUrl } : {}),
                ...(branchToCheckout ? { remotePrBranch: branchToCheckout } : {}),
                ...(remotePrCheckout.attempted
                  ? { remotePrCheckedOut: remotePrCheckout.checkedOut }
                  : {}),
                estimatedTokens: handoff.estimatedTokens,
                tokenBudget: handoff.tokenBudget,
                omittedTurnsCount: handoff.omittedTurnsCount,
                wasCompacted: handoff.wasCompacted,
                createdAtMs: nowMs
              }
            }
            publish(managed, nextSnap)

            if (managed.snapshot.projectId && projectWorkspaceStore._tag === "Some") {
              yield* projectWorkspaceStore.value
                .updateThreadState(managed.accountId, managed.snapshot.projectId, sessionId, {
                  threadModel: targetModel,
                  providerAccountId: targetProviderAccountId,
                  runtimeId: targetRuntimeId,
                  runtimeKind: targetRuntimeKind,
                  runtimeLabel: targetRuntimeLabel,
                  harness: targetHarness,
                  executionTarget: targetExecutionTarget,
                  ...(targetDesktopHostId !== null ? { desktopHostId: targetDesktopHostId } : {}),
                  ...(branchToCheckout ? { branchName: branchToCheckout } : {})
                })
                .pipe(Effect.ignore)
            }

            let finalSnapshot = managed.snapshot
            if (req.continuePrompt && req.continuePrompt.trim().length > 0) {
              finalSnapshot = yield* hubApi.startTurn(
                sessionId,
                {
                  task: req.continuePrompt.trim(),
                  model: targetModel,
                  providerAccountId: targetProviderAccountId,
                  runtimeId: targetRuntimeId,
                  runtimeKind: targetRuntimeKind,
                  runtimeLabel: targetRuntimeLabel,
                  harness: targetHarness,
                  ...(req.targetEffort && req.targetEffort.trim().length > 0
                    ? { effort: req.targetEffort.trim() }
                    : {}),
                  executionTarget: targetExecutionTarget,
                  ...(targetDesktopHostId !== null ? { desktopHostId: targetDesktopHostId } : {}),
                  ...(managed.activeBranchName !== null
                    ? { branchName: managed.activeBranchName }
                    : {})
                },
                ctx
              )
            }

            return {
              ok: true as const,
              sessionId,
              fromRuntimeId: prevRuntimeId,
              targetRuntimeId,
              targetRuntimeKind,
              targetRuntimeLabel,
              handoff,
              record,
              remotePrCheckout,
              snapshot: finalSnapshot
            }
          }),

        handoffTarget: (sessionId, req, ctx) =>
          Effect.gen(function*() {
            const accountId = resolveAccount(ctx)
            const managed = yield* ensureManaged(accountId, sessionId, undefined, {
              createIfMissing: true
            })
            if (ctx?.accountKind !== undefined) {
              managed.accountKind = ctx.accountKind
            }
            if (ctx?.callbackUrl) {
              managed.lastCallbackUrl = ctx.callbackUrl
            }

            const convMeta = yield* store
              .getConversation(accountId, sessionId)
              .pipe(Effect.orElseSucceed(() => null))
            const fromTarget: "cloud" | "desktop" =
              managed.activeExecutionTarget ??
              convMeta?.executionTarget ??
              managed.snapshot.executionTarget ??
              (managed.activeRoute === "connected_device" ? "desktop" : "cloud")
            const fromDesktopHostId =
              managed.activeDesktopHostId ??
              convMeta?.desktopHostId ??
              managed.snapshot.desktopHostId ??
              null
            const toTarget: "cloud" | "desktop" = req.target

            // Validate destination desktop host if targeting desktop.
            let toDesktopHostId: string | null = null
            let toDesktopHostLabel: string | null = null
            if (toTarget === "desktop") {
              if (desktopHostHubOpt._tag !== "Some") {
                return yield* Effect.fail(
                  new SessionHubError("Desktop host bridge service is not available.", 503)
                )
              }
              const listed = yield* desktopHostHubOpt.value
                .listHosts(accountId)
                .pipe(Effect.mapError((e) => new SessionHubError(e.message, e.status)))
              const requestedHostId = req.desktopHostId?.trim() || ""
              const matchedHost =
                requestedHostId.length > 0
                  ? listed.hosts.find((h) => h.id === requestedHostId)
                  : listed.hosts.find((h) => h.online)
              if (!matchedHost) {
                return yield* Effect.fail(
                  new SessionHubError(
                    requestedHostId.length > 0
                      ? `Desktop host "${requestedHostId}" was not found.`
                      : "No online desktop host is connected for this account.",
                    503
                  )
                )
              }
              if (!matchedHost.online) {
                return yield* Effect.fail(
                  new SessionHubError(
                    `Desktop host "${matchedHost.label || matchedHost.hostname || matchedHost.id.slice(0, 12)}" is offline.`,
                    503
                  )
                )
              }
              toDesktopHostId = matchedHost.id
              toDesktopHostLabel =
                matchedHost.label || matchedHost.hostname || matchedHost.id.slice(0, 12)
            } else {
              // Targeting cloud: verify the active provider account is allowed to run in cloud.
              yield* resolveProviderExecutionForTurn({
                accountId,
                providerAccountId: managed.activeProviderAccountId || MANAGED_PROVIDER_ACCOUNT_ID,
                harness: managed.activeHarness,
                target: "cloud",
                callbackUrl: ctx?.callbackUrl ?? managed.lastCallbackUrl
              })
            }

            if (
              req.stopActiveTurn !== false &&
              (managed.snapshot.status === "running" ||
                managed.snapshot.status === "waiting_approval")
            ) {
              yield* hubApi.stop(sessionId, { interrupt: true }, ctx).pipe(Effect.ignore)
            }

            const requestedBranch =
              req.branchName && req.branchName.trim().length > 0
                ? req.branchName.trim()
                : managed.activeBranchName ?? convMeta?.branchName ?? undefined

            // 1. Capture git branch + HEAD + dirty diff patch from source workspace.
            let gitSnapshot: GitHandoffSnapshot | null = null
            const rawOverride = req.gitSnapshot
            if (
              rawOverride !== null &&
              typeof rawOverride === "object" &&
              !Array.isArray(rawOverride) &&
              (rawOverride as Record<string, unknown>)["version"] === 1 &&
              Array.isArray((rawOverride as Record<string, unknown>)["repos"])
            ) {
              gitSnapshot = rawOverride as GitHandoffSnapshot
            } else if (fromTarget === "desktop" && desktopHostHubOpt._tag === "Some") {
              gitSnapshot = yield* desktopHostHubOpt.value
                .captureGitHandoff(accountId, {
                  hostId: fromDesktopHostId ?? undefined,
                  sessionId,
                  ...(req.repo ? { repo: req.repo } : {}),
                  ...(managed.snapshot.cwd ? { cwd: managed.snapshot.cwd } : {}),
                  ...(requestedBranch ? { branchName: requestedBranch } : {}),
                  ...(req.pushBranch !== undefined ? { pushBranch: req.pushBranch } : {})
                })
                .pipe(Effect.mapError((e) => new SessionHubError(e.message, e.status)))
            } else if (backend.handoff !== undefined) {
              const captured = yield* backend.handoff
                .captureSnapshot(sessionId, {
                  ...(requestedBranch ? { branchName: requestedBranch } : {}),
                  ...(req.pushBranch !== undefined ? { pushBranch: req.pushBranch } : {}),
                  ...(managed.snapshot.cwd ? { cwd: managed.snapshot.cwd } : {})
                })
                .pipe(Effect.result)
              if (captured._tag === "Success") {
                gitSnapshot = captured.success
              } else if (captured.failure.status !== 404 && captured.failure.status !== 503) {
                return yield* Effect.fail(
                  new SessionHubError(captured.failure.message, captured.failure.status)
                )
              }
            }

            // Cold sandbox fallback: reconstruct snapshot from latest durable WorkspaceCheckpoint if available.
            if (gitSnapshot === null) {
              const latestTurn = yield* store
                .getLatestTurn(accountId, sessionId)
                .pipe(Effect.orElseSucceed(() => null))
              const savedWs = latestTurn?.snapshot.workspace
              const fallbackRepos: Array<GitHandoffRepoSnapshot> = savedWs
                ? savedWs.repos.map((r) => ({
                    repoDir: r.dir,
                    branch: r.branch || requestedBranch || "main",
                    headSha: r.headSha,
                    pushed: false,
                    patch: r.patch,
                    untrackedFiles: r.untrackedFiles.map((u) => ({
                      path: u.path,
                      content: u.content
                    })),
                    dirtyFiles: r.untrackedFiles.map((u) => u.path),
                    ...(r.truncated ? { truncated: true } : {})
                  }))
                : []
              gitSnapshot = {
                version: 1,
                capturedAtMs: Date.now(),
                sessionId,
                source: fromTarget,
                branchName: requestedBranch || "main",
                headSha: fallbackRepos[0]?.headSha ?? "",
                repos: fallbackRepos
              }
            }

            // 2. Durably persist unified diff patch blob (Convex File Storage / upload store) when non-empty.
            const combinedPatch = gitSnapshot.repos
              .map((r) => r.patch)
              .filter((p) => p.length > 0)
              .join("\n")
            const patchBytes = Buffer.byteLength(combinedPatch, "utf8")
            const totalUntracked = gitSnapshot.repos.reduce(
              (sum, r) => sum + r.untrackedFiles.length,
              0
            )
            let patchStorageId: string | null = null
            if (patchBytes > 0 && uploadStoreOpt._tag === "Some") {
              const savedPatch = yield* uploadStoreOpt.value
                .saveUpload({
                  accountId,
                  sessionId,
                  fileName: `handoff-${sessionId.slice(0, 24)}-${Date.now()}.patch`,
                  mimeType: "text/x-diff",
                  bytes: Buffer.from(combinedPatch, "utf8"),
                  source: "upload"
                })
                .pipe(Effect.orElseSucceed(() => null))
              if (savedPatch !== null) {
                patchStorageId = savedPatch.storageId ?? savedPatch.uploadId
              }
            }

            // 3. Apply branch checkout + dirty diff patch on destination workspace.
            let gitApply: GitHandoffApplyResult | null = null
            let pendingCheckpointForColdCloud: WorkspaceCheckpoint | null = null
            if (toTarget === "desktop" && desktopHostHubOpt._tag === "Some") {
              gitApply = yield* desktopHostHubOpt.value
                .applyGitHandoff(accountId, {
                  hostId: toDesktopHostId ?? undefined,
                  sessionId,
                  ...(req.repo ? { repo: req.repo } : {}),
                  ...(managed.snapshot.cwd ? { cwd: managed.snapshot.cwd } : {}),
                  ...(requestedBranch ? { branchName: requestedBranch } : {}),
                  ...(req.baseRef ? { baseRef: req.baseRef } : {}),
                  snapshot: gitSnapshot
                })
                .pipe(Effect.mapError((e) => new SessionHubError(e.message, e.status)))
              if (!gitApply.ok && gitApply.failedRepos.length > 0) {
                return yield* Effect.fail(
                  new SessionHubError(
                    `Failed to apply workspace handoff on desktop: ${gitApply.failedRepos.map((f) => `${f.repoDir}: ${f.error}`).join("; ")}`,
                    409
                  )
                )
              }
            } else if (toTarget === "cloud") {
              if (backend.handoff !== undefined && gitSnapshot.repos.length > 0) {
                const applied = yield* backend.handoff
                  .applySnapshot(sessionId, gitSnapshot, {
                    ...(requestedBranch ? { branchName: requestedBranch } : {}),
                    ...(managed.snapshot.cwd ? { cwd: managed.snapshot.cwd } : {})
                  })
                  .pipe(Effect.result)
                if (applied._tag === "Success") {
                  gitApply = applied.success
                  if (!gitApply.ok && gitApply.failedRepos.length > 0) {
                    return yield* Effect.fail(
                      new SessionHubError(
                        `Failed to apply workspace handoff in cloud sandbox: ${gitApply.failedRepos.map((f) => `${f.repoDir}: ${f.error}`).join("; ")}`,
                        409
                      )
                    )
                  }
                } else if (applied.failure.status === 404 || applied.failure.status === 503) {
                  pendingCheckpointForColdCloud = {
                    version: 1,
                    capturedAtMs: gitSnapshot.capturedAtMs,
                    reason: "shutdown",
                    repos: gitSnapshot.repos.map((r) => ({
                      dir: r.repoDir,
                      branch: r.branch || requestedBranch || gitSnapshot.branchName || "main",
                      headSha: r.headSha,
                      patch: r.patch,
                      untrackedFiles: r.untrackedFiles.map((u) => ({
                        path: u.path,
                        content: u.content
                      })),
                      ...(r.truncated ? { truncated: true } : {})
                    }))
                  }
                } else {
                  return yield* Effect.fail(
                    new SessionHubError(applied.failure.message, applied.failure.status)
                  )
                }
              } else if (gitSnapshot.repos.length > 0) {
                pendingCheckpointForColdCloud = {
                  version: 1,
                  capturedAtMs: gitSnapshot.capturedAtMs,
                  reason: "shutdown",
                  repos: gitSnapshot.repos.map((r) => ({
                    dir: r.repoDir,
                    branch: r.branch || requestedBranch || gitSnapshot.branchName || "main",
                    headSha: r.headSha,
                    patch: r.patch,
                    untrackedFiles: r.untrackedFiles.map((u) => ({
                      path: u.path,
                      content: u.content
                    })),
                    ...(r.truncated ? { truncated: true } : {})
                  }))
                }
              }
            }

            const effectiveBranchName =
              gitApply?.branchName || requestedBranch || gitSnapshot.branchName || "main"
            const effectiveHeadSha = gitApply?.headSha || gitSnapshot.headSha || ""
            const dirtyFiles = Array.from(
              new Set(gitSnapshot.repos.flatMap((r) => r.dirtyFiles))
            )
            const dirtyPatchApplied =
              gitApply !== null
                ? gitApply.appliedRepos.some((r) => r.patchApplied || r.untrackedWritten > 0)
                : patchBytes > 0 || totalUntracked > 0

            const gitState: HandoffGitStateContext = {
              branchName: effectiveBranchName,
              ...(effectiveHeadSha ? { headSha: effectiveHeadSha } : {}),
              ...(dirtyFiles.length > 0 ? { dirtyFiles } : {}),
              fromTarget,
              toTarget,
              ...(toDesktopHostLabel ? { desktopHostLabel: toDesktopHostLabel } : {}),
              patchApplied: dirtyPatchApplied
            }

            // 4. Build budgeted portable 16k-token handoff context for destination runner.
            const persistedEvents = yield* loadAllConversationEvents(
              store,
              managed.accountId,
              sessionId
            ).pipe(Effect.orElseSucceed(() => []))
            const tokenBudget =
              req.tokenBudget ?? resolveConfiguredHandoffTokenCap(process.env["OA_HANDOFF_TOKEN_CAP"])
            const handoffOpts = {
              sessionId,
              tokenBudget,
              ...(typeof req.modelContextWindow === "number" &&
              Number.isFinite(req.modelContextWindow) &&
              req.modelContextWindow > 0
                ? { modelContextWindow: Math.floor(req.modelContextWindow) }
                : {}),
              ...(managed.snapshot.model ? { toModel: managed.snapshot.model } : {}),
              toHarness: managed.activeHarness,
              gitState
            }
            const handoff =
              persistedEvents.length > 0
                ? buildPortableHandoff(persistedEvents, handoffOpts)
                : buildPortableHandoffFromMessages(managed.snapshot.messages, handoffOpts)

            const nowMs = Date.now()
            const record: ContextHandoffRecord = {
              kind: "target_handoff",
              fromTarget,
              toTarget,
              fromDesktopHostId,
              toDesktopHostId,
              desktopHostLabel: toDesktopHostLabel,
              branchName: effectiveBranchName,
              ...(effectiveHeadSha ? { headSha: effectiveHeadSha } : {}),
              dirtyPatchApplied,
              patchBytes,
              ...(patchStorageId ? { patchStorageId } : {}),
              untrackedFilesCount: totalUntracked,
              estimatedTokens: handoff.estimatedTokens,
              tokenBudget: handoff.tokenBudget,
              omittedTurnsCount: handoff.omittedTurnsCount,
              includedTurnIds: handoff.includedTurnIds,
              wasCompacted: handoff.wasCompacted,
              retrievalHint: handoff.retrievalHint,
              createdAtMs: nowMs
            }

            // 5. Persist canonical target_handoff event & update conversation + project thread metadata.
            const appendedHandoff = yield* store
              .appendEvent(managed.accountId, {
                conversation: sessionId,
                turn: managed.currentTurnId || makeTurnId(),
                event: encodeHandoffCloudEvent(record),
                compute: toTarget === "desktop" ? "local" : "sandbox",
                model: managed.snapshot.model,
                costMsat: 0,
                sourceDevice: "control_plane",
                workspace: managed.snapshot.cwd
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (appendedHandoff && appendedHandoff.eventId > managed.lastDbEventId) {
              managed.lastDbEventId = appendedHandoff.eventId
              managed.lastEventAtMs = appendedHandoff.createdAtMs
            }

            yield* store
              .updateConversationMeta(managed.accountId, sessionId, {
                executionTarget: toTarget,
                desktopHostId: toTarget === "desktop" ? toDesktopHostId : null,
                branchName: effectiveBranchName
              })
              .pipe(Effect.ignore)

            if (managed.snapshot.projectId && projectWorkspaceStore._tag === "Some") {
              yield* projectWorkspaceStore.value
                .updateThreadState(managed.accountId, managed.snapshot.projectId, sessionId, {
                  executionTarget: toTarget,
                  desktopHostId: toTarget === "desktop" ? toDesktopHostId : null,
                  branchName: effectiveBranchName
                })
                .pipe(Effect.ignore)
            }

            managed.activeExecutionTarget = toTarget
            managed.activeDesktopHostId = toTarget === "desktop" ? toDesktopHostId : null
            managed.activeBranchName = effectiveBranchName
            managed.activeRoute = toTarget === "desktop" ? "connected_device" : "cloud_sandbox"
            managed.activeTargetHostId = toTarget === "desktop" ? toDesktopHostId : null
            managed.activeTargetHostLabel = toTarget === "desktop" ? toDesktopHostLabel : null
            if (toTarget === "cloud" && gitSnapshot.repos.length > 0) {
              managed.sandboxBooted = true
            }
            managed.pendingHandoffRecall = handoff.recallPairs
            managed.pendingHandoffGitContext = gitState
            managed.pendingHandoffModelContextWindow =
              typeof req.modelContextWindow === "number" &&
              Number.isFinite(req.modelContextWindow) &&
              req.modelContextWindow > 0
                ? Math.floor(req.modelContextWindow)
                : null
            managed.pendingHandoffTokenBudget = tokenBudget
            managed.pendingHandoffCheckpoint = pendingCheckpointForColdCloud
            managed.pendingHandoffCheckpointStorageId =
              pendingCheckpointForColdCloud !== null ? patchStorageId : null
            managed.forceNextRecall = true

            const cur = managed.snapshot
            const nextSnap: SessionSnapshot = {
              ...cur,
              seq: cur.seq + 1,
              executionTarget: toTarget,
              desktopHostId: toTarget === "desktop" ? toDesktopHostId : null,
              branchName: effectiveBranchName,
              lastHandoff: {
                kind: "target_handoff",
                fromTarget,
                toTarget,
                branchName: effectiveBranchName,
                ...(effectiveHeadSha ? { headSha: effectiveHeadSha } : {}),
                dirtyPatchApplied,
                estimatedTokens: handoff.estimatedTokens,
                tokenBudget: handoff.tokenBudget,
                omittedTurnsCount: handoff.omittedTurnsCount,
                wasCompacted: handoff.wasCompacted,
                createdAtMs: nowMs
              }
            }
            publish(managed, nextSnap)

            return {
              ok: true as const,
              sessionId,
              fromTarget,
              target: toTarget,
              desktopHostId: toTarget === "desktop" ? toDesktopHostId : null,
              desktopHostLabel: toTarget === "desktop" ? toDesktopHostLabel : null,
              branchName: effectiveBranchName,
              headSha: effectiveHeadSha,
              gitSnapshot,
              gitApply,
              patchStorageId,
              handoff,
              record,
              snapshot: nextSnap
            }
          })
      })
      hubStartTurn = hubApi.startTurn
      return hubApi
    })
  )
}
