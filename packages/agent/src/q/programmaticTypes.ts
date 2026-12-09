// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q programmatic control shared types)
/**
 * Shared Acyclic Type Contracts for Agent Q Programmatic Control
 * (`packages/agent/src/q/programmaticTypes.ts`).
 */
import type {
  EngineDiagnosticsSnapshot,
  EngineTurnStats,
  OpenAgentsEngineEvent
} from "../engine/engineTypes.ts"
import type { OaHarnessDiagnostics } from "../oaHarnessCore.ts"
import type { AntigravityDelegateStatus } from "../delegates/antigravityDelegateTypes.ts"
import type { ClaudeDelegateStatus } from "../delegates/claudeDelegateTypes.ts"
import type {
  QExternalCodingDelegateTarget,
  QSovereignDelegationReceiptV1
} from "./delegates/sovereignDelegates.ts"
import type { QDelegationExecutionMode } from "./liveSymbolicHarness.ts"
import type { QSymbolicStateLedger } from "./symbolicLedger.ts"
import type {
  QFastPathMineCandidate,
  QFastPathReceipt,
  QFastPathRule,
  QFastPathRuleMode,
  QFastPathTelemetrySnapshot,
  QFastPathTestResult
} from "@openagentsinc/shared/agent-q-fastpath.ts"
import type { FastPathRuleVerificationResult } from "./fastpath/antiHijackCorpus.ts"

export const DESKTOP_CONTROL_MANIFEST_FILENAME = "desktop-control.json"

export interface DesktopControlDiscoveryManifest {
  readonly version: 1
  readonly pid: number
  readonly baseUrl: string
  readonly mcpUrl: string
  readonly openAiBaseUrl: string
  readonly bearerToken: string
  readonly startedAtMs: number
  readonly activeCwd: string
  readonly selectedModel: string
  readonly appVersion?: string | undefined
}

export interface AgentQActivityRecord {
  readonly kind: "thought" | "view" | "command" | "ask" | "subagent"
  readonly summary: string
  readonly command?: string | undefined
  readonly path?: string | undefined
  readonly exit?: number | undefined
  readonly output?: string | undefined
  readonly atMs: number
}

export interface AgentQSessionMessage {
  readonly index: number
  readonly role: "user" | "assistant"
  readonly text: string
  readonly thought?: string | undefined
  readonly activities: ReadonlyArray<AgentQActivityRecord>
  readonly errorText?: string | undefined
  readonly ending?: string | undefined
  readonly stats?: EngineTurnStats | undefined
  readonly createdAtMs: number
  readonly durationMs?: number | undefined
  readonly source: "ui" | "programmatic" | "steer"
}

export interface AgentQSessionSummary {
  readonly id: string
  readonly sessionId: string | null
  readonly origin: "ui" | "programmatic"
  readonly model: string
  readonly cwd: string
  readonly title: string
  readonly status: "idle" | "running" | "completed" | "failed" | "stopped"
  readonly messageCount: number
  readonly createdAtMs: number
  readonly updatedAtMs: number
}

export interface AgentQSessionDetail extends AgentQSessionSummary {
  readonly messages: ReadonlyArray<AgentQSessionMessage>
  readonly pendingPermissions: ReadonlyArray<
    Extract<OpenAgentsEngineEvent, { readonly kind: "permission_asked" }>
  >
  readonly pendingQuestions: ReadonlyArray<
    Extract<OpenAgentsEngineEvent, { readonly kind: "question_asked" }>
  >
  readonly ledger: QSymbolicStateLedger | null
  readonly epochLedgerXml: string | null
}

export type AgentQStreamEvent =
  | {
      readonly type: "session_bound"
      readonly conversationId: string
      readonly sessionId: string | null
      readonly model: string
      readonly cwd: string
      readonly syncUi: boolean
      readonly atMs: number
    }
  | {
      readonly type: "user_message"
      readonly conversationId: string
      readonly text: string
      readonly source: "ui" | "programmatic" | "steer"
      readonly atMs: number
    }
  | {
      readonly type: "engine_event"
      readonly conversationId: string
      readonly event: OpenAgentsEngineEvent
      readonly atMs: number
    }
  | {
      readonly type: "turn_completed"
      readonly conversationId: string
      readonly result: AgentQTurnResult
      readonly atMs: number
    }

export interface AgentQTurnRequest {
  readonly conversationId?: string | undefined
  readonly prompt: string
  readonly model?: string | undefined
  readonly cwd?: string | undefined
  readonly title?: string | undefined
  readonly syncUi?: boolean | undefined
  readonly timeoutMs?: number | undefined
  readonly inferenceHost?: string | undefined
  readonly executionHost?: string | undefined
  readonly executionCwd?: string | undefined
  readonly bypassFastPath?: boolean | undefined
  readonly onEvent?: ((event: AgentQStreamEvent) => void) | undefined
}

export interface AgentQTurnResult {
  readonly ok: boolean
  readonly ending: string
  readonly conversationId: string
  readonly sessionId: string | null
  readonly model: string
  readonly cwd: string
  readonly reply: string
  readonly thought: string
  readonly activities: ReadonlyArray<AgentQActivityRecord>
  readonly errorText: string
  readonly stats?: EngineTurnStats | undefined
  readonly fastPath?: QFastPathReceipt | undefined
  readonly ledger: QSymbolicStateLedger | null
  readonly epochLedgerXml: string | null
  readonly diagnostics: OaHarnessDiagnostics
  readonly durationMs: number
}

export interface AgentQFastPathClientApi {
  readonly list: () => Promise<{
    readonly ok: boolean
    readonly enabled: boolean
    readonly backgroundPrewarmEnabled: boolean
    readonly count: number
    readonly rules: ReadonlyArray<QFastPathRule>
    readonly lookupProviders: ReadonlyArray<string>
  }>
  readonly test: (
    prompt: string,
    opts?: { readonly cwd?: string | undefined; readonly conversationId?: string | undefined }
  ) => Promise<QFastPathTestResult & { readonly ok: boolean }>
  readonly register: (rule: QFastPathRule) => Promise<{ readonly ok: boolean; readonly rule: QFastPathRule }>
  readonly update: (
    id: string,
    patch: { readonly mode?: QFastPathRuleMode | undefined; readonly priority?: number | undefined }
  ) => Promise<{ readonly ok: boolean; readonly rule: QFastPathRule }>
  readonly remove: (id: string) => Promise<{ readonly ok: boolean; readonly removed: boolean }>
  readonly stats: () => Promise<QFastPathTelemetrySnapshot & { readonly ok: boolean }>
  readonly verify: () => Promise<FastPathRuleVerificationResult>
  readonly mine: (opts?: {
    readonly minTtftMs?: number | undefined
    readonly minCount?: number | undefined
  }) => Promise<{ readonly ok: boolean; readonly count: number; readonly candidates: ReadonlyArray<QFastPathMineCandidate> }>
}

export type AgentQUiControlCommand =
  | { readonly action: "select_model"; readonly model: string }
  | { readonly action: "select_conversation"; readonly conversationId: string }
  | { readonly action: "set_cwd"; readonly cwd: string }
  | { readonly action: "set_inference_target"; readonly target: string; readonly conversationId?: string | undefined }
  | {
      readonly action: "set_execution_target"
      readonly target: string
      readonly cwd?: string | undefined
      readonly conversationId?: string | undefined
    }
  | { readonly action: "new_chat" }
  | { readonly action: "focus_window" }

export interface AgentQConnectedHostSummary {
  readonly hostId: string
  readonly hostLabel: string
  readonly hostname: string
  readonly os: string
  readonly source: "tailscale" | "fleet" | "manual"
  readonly baseUrl: string
  readonly tailnetIpv4?: string | undefined
  readonly directP2p: boolean
  readonly rttMs?: number | undefined
  readonly online: boolean
  readonly state: string
  readonly backend: "cuda" | "metal" | "none"
  readonly gpuName?: string | undefined
  readonly vramTotalGb?: number | undefined
  readonly vramFreeGb?: number | undefined
  readonly activeModelId: string
  readonly contextTokens: number
  readonly mtpReady: boolean
  readonly visionReady: boolean
  readonly measuredTokPerSec?: number | undefined
  readonly queueDepth: number
}

export interface AgentQRoutingSnapshot {
  readonly inferenceTarget: string
  readonly executionTarget: string
  readonly executionCwd: string
  readonly secretEgressPolicy: "scrub_secrets" | "raw_owner_only"
  readonly failoverPolicy: "ask" | "fallback_local" | "fail_closed"
  readonly shareInferenceOverTailnet: boolean
  readonly idleUnloadMin: number
}

export interface AgentQDesktopUiBridge {
  readonly getSelectedModel: () => string
  readonly setSelectedModel: (model: string) => void
  readonly getActiveCwd: () => string
  readonly setActiveCwd: (cwd: string) => Promise<boolean> | boolean
  readonly selectConversationInUi: (conversationId: string) => void
  readonly startNewChatInUi?: (() => void) | undefined
  readonly focusWindow?: (() => void) | undefined
  readonly notifyProgrammaticPromptToUi: (payload: {
    readonly conversationId: string
    readonly text: string
    readonly model: string
    readonly title: string
    readonly focusConversation: boolean
  }) => void
  readonly listModels?:
    | (() =>
        | Promise<ReadonlyArray<Record<string, unknown>>>
        | ReadonlyArray<Record<string, unknown>>)
    | undefined
  readonly listConnectedHosts?:
    | ((opts?: { readonly force?: boolean | undefined }) => Promise<ReadonlyArray<AgentQConnectedHostSummary>>)
    | undefined
  readonly getRoutingSnapshot?:
    | ((conversationId?: string | undefined) => AgentQRoutingSnapshot)
    | undefined
  readonly setInferenceTarget?:
    | ((target: string, conversationId?: string | undefined) => Promise<AgentQRoutingSnapshot> | AgentQRoutingSnapshot)
    | undefined
  readonly setExecutionTarget?:
    | ((
        target: string,
        cwd?: string | undefined,
        conversationId?: string | undefined
      ) => Promise<AgentQRoutingSnapshot> | AgentQRoutingSnapshot)
    | undefined
  readonly qualifyInferenceHost?:
    | ((hostIdOrUrl?: string | undefined) => Promise<Record<string, unknown>>)
    | undefined
  readonly getExtraStatus?: (() => Record<string, unknown>) | undefined
}

export interface AgentQControlStatus {
  readonly ok: true
  readonly pid: number
  readonly hostMode: "desktop" | "headless"
  readonly mode: "local" | "cloud"
  readonly activeCwd: string
  readonly selectedModel: string
  readonly activeConversationId: string
  readonly activeSessionId: string | null
  readonly turnActive: boolean
  readonly sessionCount: number
  readonly engineDiagnostics: EngineDiagnosticsSnapshot
  readonly harness: OaHarnessDiagnostics
  readonly extra?: Record<string, unknown> | undefined
}

export interface AgentQExternalDelegatesStatus {
  readonly ok: true
  readonly enabledTargets: ReadonlyArray<QExternalCodingDelegateTarget>
  readonly antigravity: (AntigravityDelegateStatus & {
    readonly warmPool?: {
      readonly warmIdleRunners: number
      readonly warmReuseCount: number
      readonly circuitBreakerTrips: number
    } | undefined
  }) | null
  readonly claude: ClaudeDelegateStatus | null
}

export interface AgentQExternalDelegateRequest {
  readonly conversationId?: string | undefined
  readonly target: QExternalCodingDelegateTarget
  readonly prompt: string
  readonly description?: string | undefined
  readonly mode?: QDelegationExecutionMode | undefined
  readonly verifyCommand?: string | undefined
  readonly sessionId?: string | undefined
  readonly model?: string | undefined
  readonly effort?: "low" | "medium" | "high" | "max" | undefined
  readonly maxBudgetUsd?: number | undefined
  readonly cwd?: string | undefined
  readonly syncUi?: boolean | undefined
}

export interface AgentQExternalDelegateResponse {
  readonly ok: boolean
  readonly conversationId: string
  readonly summaryText: string
  readonly unifiedDiffPreview: string
  readonly verifyOutput: string
  readonly receipt: QSovereignDelegationReceiptV1
  readonly ledger: QSymbolicStateLedger | null
}
