import type {
  Plugin
} from "@opencode/plugin/effect"
import {
  type ConvexTurnProjection
} from "../convexSyncPlugin.ts"
import {
  type AgentQProviderPluginOptions
} from "../agentQProviderPlugin.ts"
import {
  type PsionicProviderPluginOptions,
  type PsionicTurnTelemetry
} from "../psionicProviderPlugin.ts"
import {
  type SubqProviderPluginOptions
} from "../subqProviderPlugin.ts"
import {
  type FireworksProviderPluginOptions
} from "../fireworksProviderPlugin.ts"
import {
  type RsiOpenCodePluginOptions
} from "../mcp/rsiOpenCodePlugin.ts"
import {
  type OaHarnessDiagnostics,
  type OaWorkerHarnessConfig
} from "../oaHarnessCore.ts"
import type {
  SpeculativeCompactionConfig
} from "../speculativeCompaction.ts"
import type {
  OlmicroShadowSidecarCoordinator
} from "../sidecars/olmicroLayer2Sidecars.ts"
import type {
  QExternalCodingDelegateTarget,
  QSovereignDelegateOrchestrator
} from "../q/delegates/sovereignDelegates.ts"
import type { GitHubToolsAuthConfig } from "../tools/githubTools.ts"
import type { QFastPathReceipt } from "@openagentsinc/shared/agent-q-fastpath.ts"
import type {
  FastPathRuntimeLookupContext,
  QFastPathRouter,
  QFastPathRouterOptions
} from "../q/fastpath/index.ts"

export interface EngineImageAttachment {
  readonly mimeType: string
  readonly data: string
  readonly name?: string | undefined
}

export interface EngineRecallPair {
  readonly task: string
  readonly reply: string
}

export interface EngineUsageSnapshot {
  readonly sessionId: string
  readonly model: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly reasoningTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly costUsd: number
}

export interface EngineTurnStats {
  readonly model: string
  readonly ttftMs: number
  readonly decodeMs: number
  readonly outputTokens: number
  readonly reasoningTokens?: number | undefined
  readonly promptTokens?: number | undefined
  readonly cachedTokens?: number | undefined
  readonly tokPerSec: number
  readonly dsparkActive?: boolean | undefined
  readonly avgAccept?: number | undefined
  readonly draftK?: number | undefined
  readonly xmlSkippedTokens?: number | undefined
  readonly visionTokens?: number | undefined
  readonly requestRawBytes?: number | undefined
  readonly requestWireBytes?: number | undefined
  readonly compressMs?: number | undefined
  readonly fastPath?: QFastPathReceipt | undefined
}

export const DEFAULT_INFERENCE_PREWARM_COOLDOWN_MS = 60_000

export interface InferencePrewarmResult {
  readonly warmed: boolean
  readonly skippedReason?:
    | "closed"
    | "local_model"
    | "unauthenticated"
    | "cooldown"
    | "in_flight"
    | "offline"
    | undefined
  readonly status?: number | undefined
  readonly elapsedMs: number
}

export interface EngineDiagnosticsSnapshot {
  readonly cwd: string
  readonly model: string
  readonly activeConversationId: string
  readonly activeSessionId: string | null
  readonly turnActive: boolean
  readonly usage: EngineUsageSnapshot
  readonly recentTools: ReadonlyArray<{ readonly name: string; readonly command: string; readonly ok: boolean; readonly atMs: number }>
  readonly harness: OaHarnessDiagnostics
  readonly localTelemetry: PsionicTurnTelemetry | null
}

export type EngineSubagentStatus = "running" | "completed" | "failed" | "stopped"

export interface EngineSubagentActivityItem {
  readonly id: string
  readonly kind: "thought" | "said" | "command" | "view" | "subagent"
  readonly text?: string | undefined
  readonly command?: string | undefined
  readonly path?: string | undefined
  readonly found?: boolean | undefined
  readonly exit?: number | null | undefined
  readonly timedOut?: boolean | undefined
  readonly output?: string | undefined
  readonly running?: boolean | undefined
  readonly interrupted?: boolean | undefined
  readonly startedAtMs?: number | undefined
  readonly durationMs?: number | undefined
  readonly subagentId?: string | undefined
  readonly agent?: string | undefined
  readonly description?: string | undefined
  readonly directory?: string | undefined
  readonly status?: string | undefined
  readonly toolCount?: number | undefined
  readonly currentAction?: string | undefined
  readonly waitingPermission?: boolean | undefined
}

export interface EngineSubagentSnapshot {
  readonly id: string
  readonly parentSessionId: string
  readonly agent: string
  readonly title: string
  readonly description: string
  readonly prompt: string
  readonly directory: string
  readonly status: EngineSubagentStatus
  readonly startedAtMs: number
  readonly endedAtMs: number | null
  readonly toolCount: number
  readonly currentAction: string
  readonly waitingPermission: boolean
  readonly reply: string
  readonly errorText: string
  /** Optional external runtime identifier (e.g. `"claude-sdk"`). */
  readonly runtime?: string | undefined
  /** Optional total USD cost reported by an external runtime. */
  readonly costUsd?: number | undefined
  /** Optional turn count reported by an external runtime. */
  readonly turns?: number | undefined
  /** Optional isolated git worktree directory used for the run. */
  readonly worktreePath?: string | undefined
}

export interface EngineSubagentDetail extends EngineSubagentSnapshot {
  readonly activity: ReadonlyArray<EngineSubagentActivityItem>
}

export type EngineBackgroundJobKind = "shell" | "image" | "video" | "codemode"
export type EngineBackgroundJobStatus = "running" | "completed" | "failed" | "stopped"

export interface EngineBackgroundJobSnapshot {
  readonly id: string
  readonly sessionId: string
  readonly conversationId: string
  readonly kind: EngineBackgroundJobKind
  readonly status: EngineBackgroundJobStatus
  readonly title: string
  readonly command: string
  readonly shellId: string
  readonly cwd: string
  readonly outputPath: string
  readonly pid: number | null
  readonly exitCode: number | null
  readonly signal: string
  readonly path: string
  readonly model: string
  readonly startedAtMs: number
  readonly endedAtMs: number | null
  readonly outputPreview: string
}

export interface EngineBackgroundJobDetail extends EngineBackgroundJobSnapshot {
  readonly output: string
  readonly outputBytes: number
  readonly outputTruncated: boolean
}

export interface EngineAutonomousWakeupTurn {
  readonly id: string
  readonly text: string
  readonly activity: ReadonlyArray<EngineSubagentActivityItem>
  readonly errorText: string
  readonly ending: "finished" | "acknowledged" | "interrupted" | "error"
  readonly acknowledgedQuietly?: boolean | undefined
  readonly createdMs: number
  readonly durationMs: number | null
}

export type EngineSubagentActivityDelta =
  | { readonly kind: "thought"; readonly text: string }
  | { readonly kind: "ask"; readonly id: string; readonly command: string; readonly filePath: string }
  | {
      readonly kind: "command"
      readonly id: string
      readonly command: string
      readonly exit: number
      readonly timed_out: boolean
      readonly output: string
    }
  | { readonly kind: "view"; readonly id: string; readonly path: string; readonly found: boolean }
  | { readonly kind: "reply"; readonly text: string }
  | { readonly kind: "moved"; readonly directory: string }
  | { readonly kind: "status"; readonly status: EngineSubagentStatus; readonly errorText?: string | undefined }

export type OpenAgentsEngineEvent =
  | { readonly kind: "ready" }
  | {
      readonly kind: "turn_started"
      readonly sessionId: string
      readonly autonomous: boolean
      readonly conversationId?: string | undefined
    }
  | {
      readonly kind: "turn_status"
      readonly phase: string
      readonly detail?: string | undefined
      readonly sessionId?: string | undefined
      readonly conversationId?: string | undefined
    }
  | { readonly kind: "thought"; readonly text: string; readonly conversationId?: string | undefined }
  | { readonly kind: "ask"; readonly command: string; readonly ticket: number; readonly conversationId?: string | undefined }
  | {
      readonly kind: "command"
      readonly command: string
      readonly exit: number
      readonly timed_out: boolean
      readonly output: string
      readonly conversationId?: string | undefined
    }
  | { readonly kind: "view"; readonly path: string; readonly found: boolean; readonly conversationId?: string | undefined }
  | { readonly kind: "reply"; readonly text: string; readonly conversationId?: string | undefined }
  | {
      readonly kind: "ended"
      readonly ending: string
      readonly text: string
      readonly stats?: EngineTurnStats | undefined
      readonly conversationId?: string | undefined
    }
  | {
      readonly kind: "subagent_spawned"
      readonly ticket: number
      readonly id: string
      readonly parentSessionId: string
      readonly agent: string
      readonly description: string
      readonly prompt: string
      readonly directory: string
      readonly status: EngineSubagentStatus
      readonly output?: string | undefined
      readonly conversationId?: string | undefined
    }
  | { readonly kind: "subagent_update"; readonly subagent: EngineSubagentSnapshot }
  | {
      readonly kind: "subagent_activity"
      readonly subagentId: string
      readonly delta: EngineSubagentActivityDelta
    }
  | {
      readonly kind: "subagents_sync"
      readonly parentSessionId: string
      readonly subagents: ReadonlyArray<EngineSubagentDetail>
    }
  | {
      readonly kind: "job_update"
      readonly job: EngineBackgroundJobSnapshot
    }
  | {
      readonly kind: "jobs_sync"
      readonly parentSessionId: string
      readonly jobs: ReadonlyArray<EngineBackgroundJobSnapshot>
    }
  | {
      readonly kind: "session_wakeups_sync"
      readonly conversationId: string
      readonly sessionId: string
      readonly wakeups: ReadonlyArray<EngineAutonomousWakeupTurn>
      readonly notify?: boolean | undefined
    }
  | {
      readonly kind: "permission_asked"
      readonly id: string
      readonly sessionId: string
      readonly action: string
      readonly resources: ReadonlyArray<string>
      readonly message: string
      readonly conversationId?: string | undefined
      /** When true, the UI should default focus to Decline and avoid one-key approve shortcuts. */
      readonly defaultToNo?: boolean | undefined
      /** When true, the UI must not offer a persistent "always allow" choice. */
      readonly suppressAlwaysAllowRule?: boolean | undefined
    }
  | {
      readonly kind: "permission_replied"
      readonly id: string
      readonly sessionId: string
      readonly reply: "once" | "always" | "reject"
      readonly conversationId?: string | undefined
    }
  | {
      readonly kind: "question_asked"
      readonly id: string
      readonly sessionId: string
      readonly title: string
      readonly fields: ReadonlyArray<Record<string, unknown>>
      readonly conversationId?: string | undefined
    }
  | {
      readonly kind: "question_resolved"
      readonly id: string
      readonly sessionId: string
      readonly status: "replied" | "cancelled"
      readonly conversationId?: string | undefined
    }
  | ({ readonly kind: "usage"; readonly conversationId?: string | undefined } & EngineUsageSnapshot)
  | {
      readonly kind: "auth_lost"
      readonly status: number
      readonly reason: string
      readonly sessionId?: string | undefined
      readonly conversationId?: string | undefined
    }

export type QuestionAnswerValue = string | number | boolean | ReadonlyArray<string>

export type ExternalSubagentEvent = Extract<
  OpenAgentsEngineEvent,
  | { readonly kind: "subagent_spawned" }
  | { readonly kind: "subagent_update" }
  | { readonly kind: "subagent_activity" }
  | { readonly kind: "permission_asked" }
  | { readonly kind: "permission_replied" }
  | { readonly kind: "question_asked" }
>

/**
 * Vendor-neutral host adapter allowing external agent runtimes (e.g. Claude Agent SDK)
 * to participate in `OpenAgentsEngine`'s subagent hydration, inspection, live streaming,
 * cancellation, follow-up messaging, and interactive permission approvals (#14282).
 */
export interface ExternalSubagentAdapter {
  /** Unique subagent ID prefix owned by this adapter (e.g. `"ext_claude_"`). */
  readonly idPrefix: string
  readonly listForConversation: (
    conversationId: string
  ) => Promise<ReadonlyArray<EngineSubagentDetail>> | ReadonlyArray<EngineSubagentDetail>
  readonly getDetail: (
    subagentId: string
  ) => Promise<EngineSubagentDetail | null> | EngineSubagentDetail | null
  readonly stop: (
    subagentId: string
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>
  readonly sendMessage: (
    subagentId: string,
    text: string
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>
  readonly replyPermission?: (
    requestId: string,
    decision: "once" | "always" | "reject",
    sessionId?: string,
    message?: string
  ) => Promise<boolean> | boolean
  readonly replyQuestion?: (
    formId: string,
    answer: Record<string, string | ReadonlyArray<string>>,
    sessionId?: string
  ) => Promise<boolean> | boolean
  readonly cancelQuestion?: (
    formId: string,
    sessionId?: string,
    message?: string
  ) => Promise<boolean> | boolean
  /** Reactive idle barrier awaited by `waitForIdleTree` while external subagent is running (#14405). */
  readonly awaitIdle?: (subagentId: string) => Promise<void>
  readonly close?: () => Promise<void> | void
}

export interface OpenAgentsEngineOptions {
  /** Initial workspace working directory. */
  readonly cwd: string
  /** OpenAgents API origin (default: `https://openagents.com`). */
  readonly apiOrigin?: string | undefined
  /** Explicit inference URL override (for local tests or loopback proxies). */
  readonly inferenceUrl?: string | undefined
  /** SQLite DB path (defaults to `~/.config/openagents/opencode.db`; pass `:memory:` for tests). */
  readonly databasePath?: string | undefined
  /** Isolated OpenCode config directory (defaults to `~/.config/openagents/opencode`). */
  readonly configDir?: string | undefined
  /** Require a non-empty auth header before running inference (default: true). */
  readonly requireAuth?: boolean | undefined
  /** Initial authorization header value (`Bearer oa_at_...` or `Nostr ...`). */
  readonly initialAuthHeader?: string | null | undefined
  /**
   * Optional async auth header refresher invoked proactively before each HTTP inference
   * step (`force: false`) and reactively once on HTTP 401 (`force: true`).
   */
  readonly refreshAuthHeader?:
    | ((opts: { readonly force: boolean }) => Promise<string | null> | string | null)
    | undefined
  /** Event sink receiving normalized OpenAgents turn/tool/streaming events. */
  readonly onEvent?: ((event: OpenAgentsEngineEvent) => void) | undefined
  /** Optional terminal turn hook for Convex persistence. */
  readonly onTurnComplete?: ((turn: ConvexTurnProjection) => Promise<void> | void) | undefined
  /** Optional streaming delta hook for Convex live sync. */
  readonly onStreamDelta?: ((delta: {
    readonly conversationId: string
    readonly sessionId: string
    readonly kind: "text" | "reasoning"
    readonly text: string
  }) => void) | undefined
  /** Optional extra OpenCode Effect plugins (e.g. MCP, custom tools, providers). */
  readonly extraPlugins?: ReadonlyArray<Plugin.Plugin> | undefined
  /** Optional external subagent adapters routed by `idPrefix` (#14282). */
  readonly externalSubagentAdapters?: ReadonlyArray<ExternalSubagentAdapter> | undefined
  /** Optional local Psionic inference provider plugin configuration (opt-in). */
  readonly psionic?: PsionicProviderPluginOptions | undefined
  /** Optional Agent Q provider configuration (auto-wires to local Psionic Qwen4 when available). */
  readonly agentQ?: AgentQProviderPluginOptions | undefined
  /** Optional SubQ Savant BYOK provider plugin configuration (opt-in). */
  readonly subq?: SubqProviderPluginOptions | undefined
  /** Optional Fireworks AI BYOK provider plugin configuration (opt-in). */
  readonly fireworks?: FireworksProviderPluginOptions | undefined
  /** Optional OpenAgents RSI dynamic tool plugin overrides (`false` disables built-in `'rsi'` namespace, #14619). */
  readonly rsi?: RsiOpenCodePluginOptions | false | undefined
  /** Optional hillclimbed `oa-worker` harness feature flags (default: all validated mechanisms enabled). */
  readonly harness?: Partial<OaWorkerHarnessConfig> | undefined
  /** Optional two-threshold speculative compaction configuration (`false` disables speculative compaction, #14254). */
  readonly speculativeCompaction?: SpeculativeCompactionConfig | false | undefined
  /** Optional base directory for session `tool-outputs/` spills and `terminals/` YAML mirrors (default: `~/.openagents/sessions`, #14255). */
  readonly sessionsDir?: string | undefined
  /** Optional total byte quota across `<sessionsDir>/<sessionId>/tool-outputs/` before LRU pruning (default: `50 MiB`, #14255). */
  readonly toolOutputQuotaBytes?: number | undefined
  /** Optional base directory for persistent session & personal file stores (default: `~/.openagents/stores`, #14256). */
  readonly storesDir?: string | undefined
  /** Optional 32-byte Layer 1 at-rest key for `VerifiedMemoryLedger` (`memory/events.jsonl`). */
  readonly localMemoryEncryptionKey?: Uint8Array | undefined
  /** Optional 32-byte Layer 1 at-rest key for sanitized `.jsonl` transcript mirrors. */
  readonly localTranscriptEncryptionKey?: Uint8Array | undefined
  /** Optional personal store user scope identifier (default: `"default"`, #14256). */
  readonly personalStoreScope?: string | undefined
  /** Optional per-store SQLite live-bytes quota (default: `100 MiB`, #14256). */
  readonly storeQuotaBytes?: number | undefined
  /** Optional SQLite FTS5 conversation search DB path (default: `~/.openagents/search/conversations.db`, #14256). */
  readonly searchDbPath?: string | undefined
  /** Optional base directory for sanitized `.jsonl` project transcript mirrors (default: `~/.openagents/projects`, #14256). */
  readonly projectsDir?: string | undefined
  /** Optional base directory for Merkle + 256-bit SimHash workspace structural indexes (default: `~/.openagents/index`, #14258). */
  readonly indexDir?: string | undefined
  /** Compress outbound `/api/v1/inference` JSON requests `>= minCompressBytes` with Zstd level 3 (default: true, #14257). */
  readonly enableRequestCompression?: boolean | undefined
  /** Minimum UTF-8 payload byte threshold before compressing `/api/v1/inference` requests (default: `32 KiB`, #14257). */
  readonly minCompressBytes?: number | undefined
  /** Optional fetch implementation override for `prewarmInferenceConnection()` (#14257). */
  readonly prewarmFetchImpl?: typeof fetch | undefined
  /** Cooldown window between `prewarmInferenceConnection()` probes per endpoint (default: `60_000 ms`, #14257). */
  readonly prewarmCooldownMs?: number | undefined
  /** Automatically trigger `prewarmInferenceConnection()` when `setConversation()` switches active sessions (#14257). */
  readonly autoPrewarmOnSessionSwitch?: boolean | undefined
  /** Preserve model-lineage tagged Gemini `thought_signature`s across turns (default: true, #14253). */
  readonly preserveThoughtSignatures?: boolean | undefined
  /** Optional per-HTTP-request telemetry callback for Cloud Neon inference calls (#14263). */
  readonly onNeonTelemetry?: ((telemetry: PsionicTurnTelemetry) => void) | undefined
  /** Create untitled OpenCode sessions so OpenCode's native `SessionTitle.generate` runs on prompt #1 (#14263). */
  readonly autoTitle?: boolean | undefined
  /** Optional shared Layer-2 Olmicro shadow sidecar coordinator (`Ch 224` / `Ch 274`, #14272). */
  readonly sidecarCoordinator?: OlmicroShadowSidecarCoordinator | undefined
  /** Optional Sovereign External Delegate Orchestrator for Agent Q `delegate_agent` (#14405). */
  readonly sovereignDelegateOrchestrator?: QSovereignDelegateOrchestrator | undefined
  /** Optional getter returning currently enabled external coding delegate targets (`"antigravity" | "claude"`, #14405). */
  readonly getEnabledExternalDelegates?:
    | ((sessionID?: string) => ReadonlyArray<QExternalCodingDelegateTarget>)
    | undefined
  /** Optional user-provided GitHub token configuration enabling conditional `github_*` tools. */
  readonly github?:
    | {
        readonly token?: string | null | undefined
        readonly login?: string | undefined
        readonly apiBaseUrl?: string | undefined
        readonly getAuth?: ((sessionID?: string) => GitHubToolsAuthConfig | null) | undefined
        readonly fetchImpl?: typeof fetch | undefined
      }
    | undefined
  /** Optional Agent Q Fast-Path & Reflex Response router configuration (`false` disables, #14448). */
  readonly fastPath?: QFastPathRouter | QFastPathRouterOptions | false | undefined
  /** Optional provider supplying live runtime/split/delegates/credits context for R1 read-only fast-path lookups (#14449). */
  readonly fastPathLookupContextProvider?:
    | ((opts: { readonly conversationId?: string | undefined; readonly cwd: string; readonly modelId: string }) => Partial<FastPathRuntimeLookupContext>)
    | undefined
  /** Optional fire-and-forget callback invoked after an R0/R1 fast-path reply with `prewarm_snapshot_a` hint (#14448). */
  readonly onFastPathPrewarmSnapshotA?:
    | ((opts: { readonly conversationId?: string | undefined; readonly cwd: string }) => Promise<void> | void)
    | undefined
  /** Lock engine model selection and turn execution exclusively to Agent Q (`agent-q/agent-q`, #14457). */
  readonly enforceAgentQOnly?: boolean | undefined
  /**
   * Optional smart fallback resolver invoked when an Agent Q (`agent-q/agent-q`) turn cannot
   * start local `psionic-qwen4-serve` (e.g., VRAM contention, missing weights, unsupported GPU).
   */
  readonly resolveAgentQUnavailableFallback?:
    | ((input: {
        readonly sessionId: string
        readonly conversationId?: string | undefined
        readonly localError: string
      }) => Promise<AgentQSmartFallbackResolution | null> | AgentQSmartFallbackResolution | null)
    | undefined
}

export interface AgentQSmartFallbackResolution {
  /** Alternative model ID to route this turn to (e.g. `"openagents/google/gemini-4-neon"`, Fireworks, SubQ, or Ergo). */
  readonly fallbackModelId?: string | undefined
  /** True when the session was rerouted onto a remote Tailscale/Cloud GPU host while staying on `agent-q/agent-q`. */
  readonly reroutedRemote?: boolean | undefined
  /** Short human-readable label for the selected fallback backend (e.g. `"OpenAgents Cloud"`). */
  readonly routeLabel?: string | undefined
  /** Concise human-readable reason local Agent Q was unavailable. */
  readonly reason?: string | undefined
}

