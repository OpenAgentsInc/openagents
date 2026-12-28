/**
 * Shared TypeScript contract for `#capabilities/delegates` subpath imports.
 *
 * Resolved to `delegates.disabled.ts` under default (`v0.2` `local-psionic`) conditions
 * so ANY `v0.2` build cut while Phases 1–4 are merged physically contains 0 bytes and
 * 0 live UI/CLI/tool surfaces of the v0.3 delegation system.
 *
 * Resolved to `delegates.live.ts` under `--conditions=psionic-delegates` or
 * `--conditions=psionic-cloud` (`v0.3+` / `test:cloud`).
 */
import type * as Effect from "effect/Effect"
import type { CustomAgentProfile } from "../agents/customProfiles.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { CommandDescriptor } from "../contracts/command.ts"
import type { AgentId } from "../contracts/ids.ts"
import type {
  AgentPermissionMode,
  StructuredToolApprovalHandler
} from "../chat/permissions.ts"
import type { ReasoningEffortProfile } from "../chat/preferences.ts"
import type {
  AvailableModelOption,
  ChatEndpoint,
  ExecutionMode
} from "../chat/provider.ts"
import type {
  PsionicParentForkSnapshot,
  SubagentSessionFactoryInput,
  SubagentSessionLike,
  SubagentType
} from "../chat/subagent.ts"
import type {
  SubagentBillingSource,
  SubagentHarnessAdapter,
  SubagentHarnessAvailability,
  SubagentHarnessId,
  SubagentTaskTier
} from "../chat/subagentHarnesses.ts"
import type {
  DelegationManagedCeiling,
  DelegationPolicy,
  DelegationPolicyStore
} from "../chat/delegationPolicy.ts"
import type { SessionTranscriptWriter } from "../chat/transcript.ts"
import type { McpManager } from "../mcp/client.ts"
import type { AskUserQuestionHandler } from "../tools/askUserQuestionTool.ts"
import type { WorkspaceTool } from "../tools/workspaceTools.ts"

export interface PriorConversationHandoffTurn {
  readonly role: "system" | "user" | "assistant" | "tool"
  readonly content: string
  readonly toolName?: string | undefined
  readonly toolCalls?:
    | ReadonlyArray<{
        readonly name: string
        readonly args?: string | Readonly<Record<string, unknown>> | undefined
      }>
    | undefined
  readonly modifiedFiles?: ReadonlyArray<string> | undefined
}

export interface DispatchedSubagentTurnResult {
  readonly text: string
  readonly reasoning: string
  readonly finishReason?: string | undefined
  readonly toolCallsCount: number
  readonly harness: SubagentHarnessId
  readonly model: string
  readonly fallbackNotice?: string | undefined
  readonly resumedViaHandoffFallback?: boolean | undefined
}

export interface DispatchedSubagentSession extends SubagentSessionLike {
  readonly runTurn?: (
    userPrompt: string,
    options?: {
      readonly signal?: AbortSignal | undefined
      readonly fetchImpl?: typeof fetch | undefined
      readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
    }
  ) => Effect.Effect<DispatchedSubagentTurnResult, { readonly message: string }>
}

export interface SessionDelegationDispatchRequest {
  readonly subagentId: AgentId
  readonly subagentType: SubagentType
  readonly customProfile?: CustomAgentProfile | undefined
  readonly description: string
  readonly prompt: string
  readonly requestedHarness?: string | undefined
  readonly requestedModel?: string | undefined
  readonly requestedEffort?: ReasoningEffortProfile | "inherit" | undefined
  readonly tier?: SubagentTaskTier | undefined
  readonly resumeExternalSessionId?: string | undefined
  readonly fallbackHandoffContext?: string | undefined
  readonly priorTurns?: ReadonlyArray<PriorConversationHandoffTurn> | undefined
  readonly modifiedFiles?: ReadonlyArray<string> | undefined
  readonly cwd: string
  readonly worktreePath?: string | undefined
  readonly worktreeNotice?: string | undefined
  readonly permissionMode: AgentPermissionMode
  readonly maxTurns: number
  readonly parentForkSnapshot?: PsionicParentForkSnapshot | undefined
  readonly forkTurns?: number | undefined
  readonly evidenceBriefing?: string | undefined
  readonly sidechainWriter?: SessionTranscriptWriter | undefined
  readonly onApprovalRequest?: StructuredToolApprovalHandler | undefined
  readonly onAskUserQuestion?: AskUserQuestionHandler | undefined
  readonly mcpManager?: McpManager | undefined
  readonly allowedMcpServerNames?: ReadonlyArray<string> | undefined
  readonly createLocalChildSession: (input: {
    readonly endpoint: ChatEndpoint
    readonly effort: ReasoningEffortProfile
    readonly maxSpendUsd?: number | undefined
  }) => SubagentSessionLike
  readonly createCloudChildSession?:
    | ((input: {
        readonly endpoint: ChatEndpoint
        readonly effort: ReasoningEffortProfile
        readonly maxSpendUsd?: number | undefined
      }) => SubagentSessionLike)
    | undefined
}

export type SessionDelegationDispatchOutcome =
  | {
      readonly ok: true
      readonly session: DispatchedSubagentSession
      readonly harness: SubagentHarnessId
      readonly model: string
      readonly effort: ReasoningEffortProfile
      readonly billingSource: SubagentBillingSource
      readonly localEndpoint?: ChatEndpoint | undefined
      readonly fallbackNotice?: string | undefined
      readonly quotaNotice?: string | undefined
      readonly resumedViaHandoffFallback?: boolean | undefined
      readonly getExternalSessionId?: (() => string | undefined) | undefined
      readonly getEstimatedUsd?: (() => number) | undefined
      readonly getFallbackNotice?: (() => string | undefined) | undefined
      readonly getResolvedHarness?: (() => SubagentHarnessId) | undefined
      readonly getResolvedModel?: (() => string) | undefined
      readonly getResumedViaHandoffFallback?: (() => boolean) | undefined
      readonly getHandoffFallbackWarning?: (() => string | undefined) | undefined
      readonly release?: (() => Effect.Effect<void>) | undefined
    }
  | {
      readonly ok: false
      readonly error: string
    }

export interface SessionDelegationHost {
  readonly store: DelegationPolicyStore
  readonly getRuntimeEffectivePolicy?: (() => DelegationPolicy) | undefined
  readonly getPolicyTools: () => ReadonlyArray<WorkspaceTool>
  readonly formatPromptSection: () => string
  readonly refreshAvailabilities: () => Effect.Effect<ReadonlyArray<SubagentHarnessAvailability>>
  readonly setAdvisorHint: (hint: string | undefined) => void
  readonly getSessionSpentUsd: () => number
  readonly recordSubagentSpendUsd: (usd: number) => void
  readonly lookupExternalSessionId: (subagentId: string) => string | undefined
  readonly rememberExternalSessionId: (subagentId: string, externalSessionId: string) => void
  readonly registerHarness: (adapter: SubagentHarnessAdapter) => void
  readonly dispatchSubagent: (
    request: SessionDelegationDispatchRequest
  ) => Effect.Effect<SessionDelegationDispatchOutcome>
  readonly executeSlashCommand: (
    rawArgs: string
  ) => Effect.Effect<{ readonly ok: boolean; readonly output: string }>
  readonly executeSlashCommandSync: (
    rawArgs: string
  ) => { readonly ok: boolean; readonly output: string }
  readonly dispose: () => Effect.Effect<void>
}

export interface CreateSessionDelegationHostOptions {
  readonly cwd: string
  readonly homeDir?: string | undefined
  readonly getDepth: () => number
  readonly getEndpoint: () => ChatEndpoint
  readonly getCatalog: () => ReadonlyArray<AvailableModelOption>
  readonly getMode: () => ExecutionMode
  readonly getCloudAuth: () => OpenAgentsStoredAuth | undefined
  readonly getPermissionMode: () => AgentPermissionMode
  readonly getParentReasoningEffort: () => ReasoningEffortProfile
  readonly getDefaultSubagentModel: () => string | undefined
  readonly getDefaultSubagentEffort: () => ReasoningEffortProfile | undefined
  readonly getManagedCeiling?: (() => DelegationManagedCeiling | undefined) | undefined
  readonly getActiveApprovalHandler?: (() => StructuredToolApprovalHandler | undefined) | undefined
  readonly getAskUserQuestionHandler?: (() => AskUserQuestionHandler | undefined) | undefined
  readonly getMcpManager?: (() => McpManager | undefined) | undefined
  readonly createChildSession?: ((input: SubagentSessionFactoryInput) => SubagentSessionLike) | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly getFetchImpl?: (() => typeof fetch | undefined) | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly extraHarnesses?: ReadonlyArray<SubagentHarnessAdapter> | undefined
}

export interface DelegatesCapabilities {
  readonly delegatesEnabled: boolean
  readonly getAgentToolExtraParameters: () => Readonly<Record<string, unknown>>
  readonly getBuiltinSlashCommands: () => ReadonlyArray<CommandDescriptor>
  readonly formatHarnessBadgePrefix: (harness?: string) => string
  readonly createSessionDelegationHost: (
    options: CreateSessionDelegationHostOptions
  ) => SessionDelegationHost | undefined
}
