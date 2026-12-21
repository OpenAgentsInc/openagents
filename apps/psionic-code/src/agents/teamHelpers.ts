/**
 * Layer 2 — Coordinator policy, leader-bubbling worker approvals, and teammate data types (#14766).
 */
import fs from "node:fs"
import {
  buildCoordinatorSystemPrompt,
  isToolAllowedForSpecialistRole
} from "@openagentsinc/agent/harness/subagentArchetypes.ts"
import { PSIONIC_SUBAGENT_SIDECHAIN_SCHEMA } from "@openagentsinc/shared/psionic-code-wire.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type {
  AgentPermissionMode,
  ToolApprovalDecision,
  ToolApprovalHandler,
  ToolApprovalRequest
} from "../chat/permissions.ts"
import type {
  AvailableModelOption,
  ChatEndpoint,
  ExecutionMode,
  ReasoningEffortProfile
} from "../chat/provider.ts"
import {
  AGENT_TOOL_NAME,
  type SubagentRegistry,
  type SubagentSessionFactoryInput,
  type SubagentSessionLike,
  type SubagentType
} from "../chat/subagent.ts"
import type {
  SessionTranscriptWriter,
  SubagentSidechainMeta,
  SubagentSidechainTranscript
} from "../chat/transcript.ts"
import type { IsolatedWorktreeHandle } from "../chat/worktreeIsolation.ts"
import type { AgentId, SessionId } from "../contracts/ids.ts"
import type { TaskRuntime } from "../runtime/taskRuntime.ts"
import type { DiscoveredSkillEntry } from "../skills/discovery.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"
import type { AgentDirectoryStatus, TeamMailboxStore } from "./mailbox.ts"

/** Maximum UI transcript messages retained in memory per persistent teammate. */
export const TEAMMATE_MESSAGES_UI_CAP = 100
/** Wire tool names for team messaging & discovery. */
export const SEND_MESSAGE_TOOL_NAME = "send_message" as const
export const LIST_AGENTS_TOOL_NAME = "list_agents" as const

const COORDINATOR_DIRECT_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  "edit",
  "write",
  "bash",
  "patch",
  "shell",
  "execute_batch"
])

const COORDINATOR_ORCHESTRATION_TOOLS: ReadonlySet<string> = new Set([
  AGENT_TOOL_NAME,
  "subagent",
  SEND_MESSAGE_TOOL_NAME,
  LIST_AGENTS_TOOL_NAME,
  "task_stop",
  "todowrite",
  "todoread",
  "question"
])

export function isToolAllowedInCoordinatorMode(tool: Pick<WorkspaceTool, "name" | "readOnly">): {
  readonly allowed: boolean
  readonly reason?: string | undefined
} {
  const name = tool.name.trim()
  if (COORDINATOR_DIRECT_MUTATION_TOOLS.has(name)) {
    const archetypeToolName = name === "bash" ? "shell" : name
    const verdict = isToolAllowedForSpecialistRole("coordinator", archetypeToolName)
    return {
      allowed: false,
      reason:
        verdict.reason ??
        `Tool "${name}" is prohibited in Coordinator Mode. Delegate mutations to isolated workers via \`agent\` or \`send_message\`.`
    }
  }
  if (COORDINATOR_ORCHESTRATION_TOOLS.has(name)) {
    if (name === AGENT_TOOL_NAME) {
      const verdict = isToolAllowedForSpecialistRole("coordinator", "subagent")
      if (!verdict.allowed) return verdict
    }
    return { allowed: true }
  }
  const archetypeCheck = isToolAllowedForSpecialistRole("coordinator", name)
  if (archetypeCheck.allowed) {
    return { allowed: true }
  }
  if (tool.readOnly) {
    return { allowed: true }
  }
  return {
    allowed: false,
    reason:
      archetypeCheck.reason ??
      `Tool "${name}" is prohibited in Coordinator Mode (0 direct coordinator mutations). Delegate via \`agent\` or \`send_message\`.`
  }
}

export function buildPsionicCoordinatorSystemPrompt(options: {
  readonly cwd: string
  readonly modelIdentity?: string | undefined
}): string {
  return [
    buildCoordinatorSystemPrompt({ cwd: options.cwd, modelIdentity: options.modelIdentity }),
    "",
    "## Psionic Code Coordinator Tooling",
    "- Direct mutating tools (`edit`, `write`, `bash`) are stripped from your tool pool and refused if invoked.",
    "- Use `agent` (`subagent_type`: `'explore' | 'past_chat' | 'general' | 'verify'`, optional `isolation: 'worktree'`) for parallel research, isolated worker implementation, and independent verification.",
    "- Use `list_agents` to discover in-session teammates, subagents, and active cross-session agents.",
    "- Use `send_message` to continue persistent teammates, resume stopped subagents by `agentId`, broadcast (`to: '*'`), or deliver cross-session mailbox messages.",
    "- Use `task_stop` to stop background tasks when needed."
  ].join("\n")
}

export interface WorkerApprovalHandlerOptions {
  readonly workerId: string
  readonly workerName: string
  readonly workerSessionId?: string | undefined
  readonly leaderId: string
  readonly teamId: string
  readonly mailbox: TeamMailboxStore
  readonly leaderOnApprovalRequest?: ToolApprovalHandler | undefined
  readonly onLeaderAllowSessionRule?:
    | ((toolName: string, options: { readonly preserveMode: true }) => void)
    | undefined
  readonly enableMailboxFallback?: boolean | undefined
  readonly mailboxTimeoutMs?: number | undefined
  readonly mailboxPollIntervalMs?: number | undefined
  readonly signal?: AbortSignal | undefined
}

export function createWorkerApprovalHandler(
  options: WorkerApprovalHandlerOptions
): ToolApprovalHandler | undefined {
  if (!options.leaderOnApprovalRequest && !options.enableMailboxFallback) {
    return undefined
  }
  const badge =
    options.workerName && options.workerName !== options.workerId
      ? `${options.workerName} (${options.workerId})`
      : options.workerId
  return async (req: ToolApprovalRequest): Promise<ToolApprovalDecision> => {
    const baseReason = req.reason?.trim()
    const attributedReason = baseReason
      ? baseReason.includes("[worker:")
        ? baseReason
        : `[worker: ${badge}] ${baseReason}`
      : `[worker: ${badge}] permission approval required`
    const attributedRequest: ToolApprovalRequest = {
      ...req,
      reason: attributedReason,
      workerId: req.workerId ?? options.workerId,
      workerName: req.workerName ?? options.workerName
    }
    if (options.leaderOnApprovalRequest) {
      const decision = await options.leaderOnApprovalRequest(attributedRequest)
      if (decision === "allow-session") {
        options.onLeaderAllowSessionRule?.(req.toolName, { preserveMode: true })
      }
      return decision
    }
    const ipc = await options.mailbox.requestPermissionViaMailbox({
      teamId: options.teamId,
      leaderId: options.leaderId,
      workerId: options.workerId,
      workerName: options.workerName,
      workerSessionId: options.workerSessionId,
      request: attributedRequest,
      timeoutMs: options.mailboxTimeoutMs,
      pollIntervalMs: options.mailboxPollIntervalMs,
      signal: options.signal
    })
    if (ipc.decision === "allow-session") {
      options.onLeaderAllowSessionRule?.(req.toolName, { preserveMode: true })
    }
    return ipc.decision
  }
}

export type TeammateStatus = "idle" | "running" | "stopped" | "shutdown" | "failed"

export interface TeammateUiMessage {
  readonly id: string
  readonly direction: "inbound" | "outbound" | "system"
  readonly from: string
  readonly text: string
  readonly timestamp: string
  readonly toolCount?: number | undefined
  readonly tokenCount?: number | undefined
  readonly ok?: boolean | undefined
}

export function appendBoundedTeammateMessage(
  messages: Array<TeammateUiMessage>,
  entry: TeammateUiMessage,
  maxEntries: number = TEAMMATE_MESSAGES_UI_CAP
): number {
  const cap = Math.max(1, Math.floor(maxEntries))
  messages.push(entry)
  if (messages.length <= cap) return 0
  const overflow = messages.length - cap
  messages.splice(0, overflow)
  return overflow
}

export interface TeammateRecord {
  readonly id: AgentId
  readonly name: string
  readonly role: SubagentType
  readonly description: string
  readonly cwd: string
  readonly model: string
  readonly reasoningEffort: ReasoningEffortProfile
  readonly permissionMode: AgentPermissionMode
  readonly createdAt: number
  updatedAt: number
  status: TeammateStatus
  turnCount: number
  toolCount: number
  tokenCount: number
  readonly messages: Array<TeammateUiMessage>
  droppedMessagesCount: number
  sidechainTranscriptPath?: string | undefined
  sidechainMetaPath?: string | undefined
  worktreePath?: string | undefined
  worktreeRemoved?: boolean | undefined
  turnAbortController: AbortController
  shutdownAbortController: AbortController
  session: SubagentSessionLike
  sidechain?: SubagentSidechainTranscript | undefined
  transcriptWriter?: SessionTranscriptWriter | undefined
  worktreeHandle?: IsolatedWorktreeHandle | undefined
}

export interface ListedAgentInfo {
  readonly agentId: string
  readonly sessionId: string
  readonly teamId: string
  readonly name: string
  readonly role: string
  readonly kind: "leader" | "teammate" | "subagent" | "cross_session"
  readonly scope: "in_session" | "cross_session"
  readonly status: AgentDirectoryStatus
  readonly cwd: string
  readonly model?: string | undefined
  readonly pid: number
  readonly turnCount?: number | undefined
  readonly unreadMessages: number
  readonly sidechainPath?: string | undefined
  readonly worktreePath?: string | undefined
  readonly updatedAt: string
}

export interface SpawnTeammateInput {
  readonly name: string
  readonly agentId?: string | undefined
  readonly role?: SubagentType | undefined
  readonly description?: string | undefined
  readonly initialPrompt?: string | undefined
  readonly model?: string | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly maxTurns?: number | undefined
  readonly isolation?: "worktree" | undefined
  readonly uiMessageCap?: number | undefined
}

export interface TeammateTurnHooks {
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onApprovalRequest?: ToolApprovalHandler | undefined
  readonly onProgress?: ((detail: string) => void) | undefined
  readonly enableMailboxFallback?: boolean | undefined
  readonly mailboxTimeoutMs?: number | undefined
  readonly mailboxPollIntervalMs?: number | undefined
}

export interface TeammateTurnResult {
  readonly ok: boolean
  readonly agentId: AgentId
  readonly name: string
  readonly status: TeammateStatus
  readonly reply: string
  readonly error?: string | undefined
  readonly mutated: boolean
  readonly toolCount: number
  readonly tokenCount: number
  readonly turnCount: number
  readonly sidechainPath?: string | undefined
  readonly resumedFromSidechain?: boolean | undefined
}

export interface TeamSendMessageInput {
  readonly to: string
  readonly message: string
  readonly from?: string | undefined
  readonly wait?: boolean | undefined
  readonly resume?: boolean | undefined
}

export interface TeamSendMessageResult {
  readonly ok: boolean
  readonly mode:
    | "teammate_turn"
    | "subagent_resumed"
    | "broadcast"
    | "cross_session_mailbox"
    | "queued_mailbox"
  readonly deliveredTo: ReadonlyArray<string>
  readonly messageIds: ReadonlyArray<string>
  readonly reply?: string | undefined
  readonly status?: string | undefined
  readonly mutated?: boolean | undefined
  readonly toolCount?: number | undefined
  readonly tokenCount?: number | undefined
  readonly sidechainPath?: string | undefined
  readonly error?: string | undefined
}

export interface ImplicitTeamManagerDeps {
  readonly sessionId: SessionId
  readonly teamId?: string | undefined
  readonly leaderId: AgentId
  readonly leaderName?: string | undefined
  readonly leaderRole?: string | undefined
  readonly getCwd: () => string
  readonly getEndpoint: () => ChatEndpoint
  readonly getCatalog: () => ReadonlyArray<AvailableModelOption>
  readonly getMode: () => ExecutionMode
  readonly getCloudAuth?: (() => OpenAgentsStoredAuth | undefined) | undefined
  readonly getDefaultSubagentModel?: (() => string | undefined) | undefined
  readonly getParentReasoningEffort?: (() => ReasoningEffortProfile) | undefined
  readonly getDefaultSubagentEffort?: (() => ReasoningEffortProfile | undefined) | undefined
  readonly getBaseTools: () => ReadonlyArray<WorkspaceTool>
  readonly getDynamicTools?: (() => ReadonlyArray<WorkspaceTool>) | undefined
  readonly getSkills?: (() => ReadonlyArray<DiscoveredSkillEntry>) | undefined
  readonly getPermissionMode: () => AgentPermissionMode
  readonly onLeaderAllowSessionRule: (
    toolName: string,
    options: { readonly preserveMode: true }
  ) => void
  readonly getParentTranscript?: (() => SessionTranscriptWriter | undefined) | undefined
  readonly homeDir?: string | undefined
  readonly getHomeDir?: (() => string | undefined) | undefined
  readonly teamsDir?: string | undefined
  readonly aliveCheck?: ((pid: number) => boolean) | undefined
  readonly subagentRegistry: SubagentRegistry
  readonly taskRuntime?: TaskRuntime | undefined
  readonly createChildSession: (input: SubagentSessionFactoryInput) => SubagentSessionLike
  readonly autoRegisterLeader?: boolean | undefined
  readonly mailboxPermissionTimeoutMs?: number | undefined
  readonly mailboxPermissionPollIntervalMs?: number | undefined
}

export const MAX_TEAMMATE_REPLY_CHARS = 12_000

export function sanitizeTeammateId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
  return cleaned.length > 0 ? cleaned.slice(0, 64) : "teammate"
}

export function readSidechainMetaFile(
  metaPath: string | undefined
): SubagentSidechainMeta | undefined {
  if (!metaPath || !fs.existsSync(metaPath)) return undefined
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Partial<SubagentSidechainMeta>
    if (parsed && parsed.schema === PSIONIC_SUBAGENT_SIDECHAIN_SCHEMA) {
      return parsed as SubagentSidechainMeta
    }
  } catch {}
  return undefined
}

export function toSubagentType(raw: string | undefined): SubagentType {
  switch (raw?.trim().toLowerCase()) {
    case "explore":
      return "explore"
    case "plan":
      return "plan"
    case "fork":
      return "fork"
    case "verify":
      return "verify"
    case "past_chat":
      return "past_chat"
    default:
      return "general"
  }
}
