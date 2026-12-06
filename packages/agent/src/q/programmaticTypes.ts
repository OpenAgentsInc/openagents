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
import type { QSymbolicStateLedger } from "./symbolicLedger.ts"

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
  readonly ledger: QSymbolicStateLedger | null
  readonly epochLedgerXml: string | null
  readonly diagnostics: OaHarnessDiagnostics
  readonly durationMs: number
}

export type AgentQUiControlCommand =
  | { readonly action: "select_model"; readonly model: string }
  | { readonly action: "select_conversation"; readonly conversationId: string }
  | { readonly action: "set_cwd"; readonly cwd: string }
  | { readonly action: "new_chat" }
  | { readonly action: "focus_window" }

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
  readonly getExtraStatus?: (() => Record<string, unknown>) | undefined
}

export interface AgentQControlStatus {
  readonly ok: true
  readonly pid: number
  readonly hostMode: "desktop" | "headless"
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
