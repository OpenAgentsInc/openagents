import { Effect, Layer, Option, Schema } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import {
  AcpRegistryService,
  type AcpRegistryServiceApi,
  type InstalledAcpLaunchSpec,
  type ResolveDistributionOptions
} from "../server/AcpRegistryService.ts"
import {
  AgentRuntimeError,
  AgentRuntimeStore,
  type AgentRuntimeStoreApi
} from "../server/AgentRuntimeStore.ts"
import { DesktopHostHub, type DesktopHostHubApi } from "../server/DesktopHostHub.ts"
import {
  HybridOffloadRouter,
  type HybridOffloadRouterApi
} from "../server/HybridOffloadRouter.ts"
import { ManagedPolicy, type ManagedPolicyApi } from "../server/ManagedPolicy.ts"
import {
  probeHostForRuntimes,
  runRuntimeHealthCheck,
  type HostProbeHook,
  type PathProbeOptions,
  type RuntimeHealthProbeHook
} from "../server/RuntimeHealthProbe.ts"
import { RemoteRuntimeAdapter } from "../server/runtimes/RemoteRuntimeAdapter.ts"
import {
  SecretProviderRegistry,
  type SecretProviderRegistryApi
} from "../server/secrets/SecretProvider.ts"
import {
  AcpDistributionKind,
  AcpRegistryPlatformTarget,
  AcpRegistryWhatsNewResult,
  AcpReleaseChannel,
  AgentRuntimeHostScope,
  AgentRuntimeKind,
  AgentRuntimeRecord,
  AttachModelEndpointResponse,
  BUILTIN_RUNTIME_PRESETS,
  BuiltinRuntimePreset,
  isProjectedNativeRuntimeId,
  KNOWN_AGENT_EXTENSIONS,
  ModelEndpointPresetId,
  ResolvedRuntimeLaunchSpec,
  resolveKnownAgentExtension,
  RuntimeHealthCheckResult,
  RuntimeHostProbeResult,
  RuntimeSessionImportResult,
  sanitizeTransportConfigForStorage,
  type AcpRegistryAgent,
  type AgentRuntimeTransportConfig
} from "@openagentsinc/shared/agent-runtimes.ts"
import {
  LocalGpuRuntimeDiscovery,
  OffloadPolicyConfig,
  OffloadSavingsSummary,
  SystemOneTaskKind
} from "@openagentsinc/shared/hybrid-offload.ts"
import {
  evaluateRuntimePolicy,
  UNMANAGED_POLICY_SUMMARY,
  type ManagedPolicySummary
} from "@openagentsinc/shared/managed-policy.ts"
import {
  isValidOnePasswordReference,
  ONE_PASSWORD_PLACEHOLDER,
  SecretRequestField
} from "@openagentsinc/shared/secrets.ts"
import { McpCurrentAccount, RUNTIMES_MCP_WRITE_TOOLS } from "./OAuthServer.ts"
import { withMcpSpan } from "./Telemetry.ts"

export { RUNTIMES_MCP_WRITE_TOOLS }

/**
 * Conversational-First Agent Runtime Control-Plane MCP Surface (#45 / ACP-4):
 *  - `runtimes_search_registry` (`openagents.runtimes.search_registry`) — read
 *  - `runtimes_list`            (`openagents.runtimes.list`)            — read
 *  - `runtimes_probe_host`      (`openagents.runtimes.probe_host`)      — read
 *  - `runtimes_register`        (`openagents.runtimes.register`)        — write + confirmation gate + ManagedPolicy
 *  - `runtimes_install`         (`openagents.runtimes.install`)         — write + confirmation gate + ManagedPolicy
 *  - `runtimes_authenticate`    (`openagents.runtimes.authenticate`)    — write + ZERO raw secrets (SecretRequestCard / OAuth URL / Terminal Auth / 1Password op://)
 *  - `runtimes_health_check`    (`openagents.runtimes.health_check`)    — read
 *  - `runtimes_disconnect`      (`openagents.runtimes.disconnect`)      — write (destructive)
 *  - `runtimes_import_sessions` (`openagents.runtimes.import_sessions`) — write (clean #46 hook)
 */

export const RUNTIMES_MCP_TOOL_NAMES = [
  "runtimes_search_registry",
  "runtimes_list",
  "runtimes_probe_host",
  "runtimes_register",
  "runtimes_install",
  "runtimes_authenticate",
  "runtimes_health_check",
  "runtimes_disconnect",
  "runtimes_import_sessions",
  "runtimes_configure_offload",
  "runtimes_attach_model_endpoint",
  "runtimes_registry_whats_new"
] as const

// ---- Strict Output Schemas (100% OutputSchemaValidator compliant) ----

const RegistryAgentSummarySchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  description: Schema.String,
  distributions: Schema.Array(AcpDistributionKind),
  hasPreview: Schema.Boolean,
  supportsMultiInstance: Schema.Boolean,
  profileFlag: Schema.optional(Schema.String),
  website: Schema.optional(Schema.String),
  repository: Schema.optional(Schema.String),
  notes: Schema.optional(Schema.String)
})

const RuntimePolicyConstraintsSchema = Schema.Struct({
  managed: Schema.Boolean,
  allowedRuntimes: Schema.NullOr(Schema.Array(Schema.String)),
  allowCustomLocalAcp: Schema.Boolean
})

const RuntimeInstallPlanSchema = Schema.Struct({
  displayName: Schema.String,
  kind: AgentRuntimeKind,
  hostScope: AgentRuntimeHostScope,
  registryAgentId: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  distributionKind: Schema.optional(
    Schema.Literals(["binary", "npx", "uvx", "local", "remote", "native"])
  ),
  command: Schema.optional(Schema.String),
  args: Schema.Array(Schema.String),
  endpointUrl: Schema.optional(Schema.String),
  archiveUrl: Schema.optional(Schema.String),
  sha256: Schema.optional(Schema.String),
  packageSpec: Schema.optional(Schema.String),
  requiresInstall: Schema.Boolean,
  envSecretKeys: Schema.Array(Schema.String)
})
type RuntimeInstallPlan = typeof RuntimeInstallPlanSchema.Type

const RuntimeRegisterResultSchema = Schema.Struct({
  status: Schema.Literals(["approval_required", "registered"]),
  summary: Schema.String,
  approvalPrompt: Schema.optional(Schema.String),
  installPlan: RuntimeInstallPlanSchema,
  policyAllowed: Schema.Boolean,
  runtime: Schema.optional(AgentRuntimeRecord),
  launchSpec: Schema.optional(ResolvedRuntimeLaunchSpec),
  nextAuthHint: Schema.optional(Schema.String)
})

const RuntimeInstallResultSchema = Schema.Struct({
  status: Schema.Literals(["approval_required", "installed"]),
  summary: Schema.String,
  approvalPrompt: Schema.optional(Schema.String),
  installPlan: RuntimeInstallPlanSchema,
  policyAllowed: Schema.Boolean,
  runtime: Schema.optional(AgentRuntimeRecord),
  installedPath: Schema.optional(Schema.NullOr(Schema.String)),
  verifiedSha256: Schema.optional(Schema.NullOr(Schema.String)),
  fromCache: Schema.optional(Schema.Boolean),
  nextAuthHint: Schema.optional(Schema.String)
})

const RuntimeAuthenticateResultSchema = Schema.Struct({
  kind: Schema.Literals(["secret_request", "oauth_url", "terminal_auth", "secret_ref_bound"]),
  runtimeId: Schema.String,
  displayName: Schema.String,
  instructions: Schema.String,
  requestId: Schema.optional(Schema.String),
  submitEndpoint: Schema.optional(Schema.String),
  delivery: Schema.optional(Schema.Literals(["memory", "loopback_proxy", "file"])),
  fields: Schema.optional(Schema.Array(SecretRequestField)),
  envKeys: Schema.optional(Schema.Array(Schema.String)),
  supportsOnePasswordRef: Schema.optional(Schema.Boolean),
  onePasswordPlaceholder: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  docsUrl: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  elicitationMode: Schema.optional(Schema.Literal("url")),
  command: Schema.optional(Schema.String),
  args: Schema.optional(Schema.Array(Schema.String)),
  providerId: Schema.optional(Schema.String),
  secretReference: Schema.optional(Schema.String)
})

// ---- Secret Safety Guards ----

const RAW_SECRET_VALUE_RE =
  /(?:sk-(?:proj|ant|live|test|svcacct|or)-[A-Za-z0-9._~+/=-]{6,}|sk-[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{12,}|devin_[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|AIza[0-9A-Za-z_-]{12,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)/i

const ENV_KEY_NAME_RE = /^[A-Z][A-Z0-9_]{1,95}$/

const looksLikeRawSecret = (value: string): boolean => {
  const trimmed = value.trim()
  if (trimmed.length === 0) return false
  if (isValidOnePasswordReference(trimmed)) return false
  return RAW_SECRET_VALUE_RE.test(trimmed)
}

interface DefaultRuntimeAuthMeta {
  readonly envKeys: ReadonlyArray<string>
  readonly terminalCommand?: string | undefined
  readonly terminalArgs?: ReadonlyArray<string> | undefined
  readonly docsUrl?: string | undefined
  readonly reason: string
}

const DEFAULT_AUTH_META_BY_RUNTIME: Readonly<Record<string, DefaultRuntimeAuthMeta>> = {
  "grok-build": {
    envKeys: ["XAI_API_KEY"],
    docsUrl: "https://console.x.ai/",
    reason: "Authenticate Grok Build with your xAI API key (stored ephemerally in RAM or via 1Password op:// reference)."
  },
  devin: {
    envKeys: ["DEVIN_API_KEY"],
    terminalCommand: "devin",
    terminalArgs: ["auth", "login"],
    docsUrl: "https://app.devin.ai/settings/api-keys",
    reason: "Authenticate Devin CLI via ephemeral API key or interactive terminal login."
  },
  "devin-cloud": {
    envKeys: ["DEVIN_API_KEY"],
    docsUrl: "https://app.devin.ai/settings/api-keys",
    reason: "Authenticate Devin Cloud API using an ephemeral API key or 1Password op:// reference."
  },
  "muse-code": {
    envKeys: ["MUSE_API_KEY"],
    terminalCommand: "muse",
    terminalArgs: ["auth", "login"],
    reason: "Authenticate Muse Code via API key or interactive terminal auth."
  },
  hermes: {
    envKeys: ["HERMES_API_KEY"],
    terminalCommand: "hermes",
    terminalArgs: ["auth", "login"],
    reason: "Authenticate your local Hermes ACP profile via SecretRequestCard, 1Password op://, or terminal login."
  },
  "hermes-http": {
    envKeys: ["HERMES_API_KEY"],
    reason: "Authenticate your remote Hermes ACP HTTP/SSE endpoint via ephemeral token or 1Password op:// reference."
  },
  openclaw: {
    envKeys: ["OPENCLAW_TOKEN"],
    terminalCommand: "openclaw",
    terminalArgs: ["auth", "login"],
    reason: "Authenticate your local OpenClaw ACP agent."
  },
  "openclaw-gateway": {
    envKeys: ["OPENCLAW_GATEWAY_TOKEN"],
    reason: "Authenticate your remote OpenClaw Gateway WebSocket connection via ephemeral token or 1Password op:// reference."
  },
  "claude-acp": {
    envKeys: ["ANTHROPIC_API_KEY"],
    terminalCommand: "claude",
    terminalArgs: ["login"],
    reason: "Authenticate Claude ACP via Anthropic API key or terminal login."
  },
  "codex-acp": {
    envKeys: ["OPENAI_API_KEY"],
    terminalCommand: "codex",
    terminalArgs: ["login"],
    reason: "Authenticate Codex ACP via OpenAI API key or terminal login."
  },
  gemini: {
    envKeys: ["GEMINI_API_KEY"],
    terminalCommand: "gemini",
    terminalArgs: ["auth", "login"],
    reason: "Authenticate Gemini CLI via Google AI API key or terminal login."
  },
  opencode: {
    envKeys: ["OPENAI_API_KEY"],
    terminalCommand: "opencode",
    terminalArgs: ["auth", "login"],
    reason: "Authenticate OpenCode ACP runtime."
  }
}

const inferAuthMetaForRuntime = (runtime: AgentRuntimeRecord): DefaultRuntimeAuthMeta => {
  const key = (runtime.registryAgentId ?? runtime.displayName ?? "").trim().toLowerCase()
  const direct = DEFAULT_AUTH_META_BY_RUNTIME[key]
  if (direct) return direct
  for (const [knownKey, meta] of Object.entries(DEFAULT_AUTH_META_BY_RUNTIME)) {
    if (key.includes(knownKey)) return meta
  }
  const existingKeys =
    runtime.transportConfig.kind === "acp_stdio" || runtime.transportConfig.kind === "acp_registry"
      ? (runtime.transportConfig.envSecretKeys ?? [])
      : []
  return {
    envKeys: existingKeys.length > 0 ? existingKeys : ["RUNTIME_API_KEY"],
    reason: `Provide credentials for "${runtime.displayName}" safely via SecretRequestCard (RAM-only) or 1Password op:// reference.`
  }
}

const summarizeRegistryAgent = (agent: AcpRegistryAgent) => {
  const distributions: Array<typeof AcpDistributionKind.Type> = []
  if (agent.distribution.binary !== undefined) distributions.push("binary")
  if (agent.distribution.npx !== undefined) distributions.push("npx")
  if (agent.distribution.uvx !== undefined) distributions.push("uvx")
  const ext = KNOWN_AGENT_EXTENSIONS[agent.id.toLowerCase()]
  return {
    id: agent.id,
    name: agent.name,
    version: agent.version,
    description: agent.description,
    distributions,
    hasPreview: agent.preview !== undefined,
    supportsMultiInstance: ext?.supportsMultiInstance ?? true,
    ...(ext?.profileFlag !== undefined ? { profileFlag: ext.profileFlag } : {}),
    ...(agent.website !== undefined ? { website: agent.website } : {}),
    ...(agent.repository !== undefined ? { repository: agent.repository } : {}),
    ...(ext?.notes !== undefined ? { notes: ext.notes } : {})
  }
}

// ---- Tool Definitions (9 Typed Tools under `openagents.runtimes.*`) ----

const RuntimesSearchRegistryTool = Tool.make("runtimes_search_registry", {
  description:
    "Search all 41+ Official ACP Registry agents (Grok Build, Devin, Muse Code, OpenCode, Cursor, Goose, Kiro, Claude ACP, Codex ACP, Gemini) plus built-in local/remote presets (hermes, openclaw, devin-cloud, openclaw-gateway, hermes-http, a2a).",
  parameters: Schema.Struct({
    query: Schema.optional(Schema.String),
    include_presets: Schema.optional(Schema.Boolean),
    force_refresh: Schema.optional(Schema.Boolean),
    limit: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    version: Schema.String,
    source: Schema.Literals(["cdn", "snapshot"]),
    totalAgents: Schema.Number,
    agents: Schema.Array(RegistryAgentSummarySchema),
    presets: Schema.Array(BuiltinRuntimePreset)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const RuntimesListTool = Tool.make("runtimes_list", {
  description:
    "List all connected ACP, remote, and projected native agent runtimes for the authenticated account, including capabilities, host placement, live status, and enterprise ManagedPolicy constraints.",
  parameters: Schema.Struct({
    team_id: Schema.optional(Schema.String),
    kind: Schema.optional(AgentRuntimeKind),
    include_projected_native: Schema.optional(Schema.Boolean)
  }),
  success: Schema.Struct({
    runtimes: Schema.Array(AgentRuntimeRecord),
    policy: RuntimePolicyConstraintsSchema,
    count: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const RuntimesProbeHostTool = Tool.make("runtimes_probe_host", {
  description:
    "Probe a Cloud Sandbox or paired local workstation host for installed agent CLIs (grok, hermes, openclaw, muse, devin, claude, codex, gemini, opencode, goose, kiro, cursor, npx, uvx).",
  parameters: Schema.Struct({
    host_scope: Schema.optional(Schema.Literals(["cloud", "desktop"])),
    desktop_host_id: Schema.optional(Schema.String),
    commands: Schema.optional(Schema.Array(Schema.String))
  }),
  success: RuntimeHostProbeResult,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const RuntimesRegisterTool = Tool.make("runtimes_register", {
  description:
    "Register an ACP Registry, local ACP (e.g. Hermes profile / OpenClaw), or remote runtime. SAFETY GATE: returns status='approval_required' with an approvalPrompt and installPlan unless confirmed=true after explicit user confirmation. Enforces ManagedPolicy.",
  parameters: Schema.Struct({
    display_name: Schema.String,
    kind: AgentRuntimeKind,
    runtime_id: Schema.optional(Schema.String),
    team_id: Schema.optional(Schema.String),
    registry_agent_id: Schema.optional(Schema.String),
    host_scope: Schema.optional(AgentRuntimeHostScope),
    desktop_host_id: Schema.optional(Schema.String),
    profile: Schema.optional(Schema.String),
    command: Schema.optional(Schema.String),
    args: Schema.optional(Schema.Array(Schema.String)),
    cwd: Schema.optional(Schema.String),
    env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    env_secret_keys: Schema.optional(Schema.Array(Schema.String)),
    endpoint_url: Schema.optional(Schema.String),
    remote_protocol: Schema.optional(Schema.Literals(["http", "ws"])),
    model: Schema.optional(Schema.String),
    distribution_kind: Schema.optional(AcpDistributionKind),
    channel: Schema.optional(AcpReleaseChannel),
    confirmed: Schema.optional(Schema.Boolean)
  }),
  success: RuntimeRegisterResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const RuntimesInstallTool = Tool.make("runtimes_install", {
  description:
    "Install and register an Official ACP Registry agent distribution (SHA-256 verified binary, npx, or uvx). SAFETY GATE: returns status='approval_required' with installPlan unless confirmed=true after explicit user confirmation. Enforces ManagedPolicy.",
  parameters: Schema.Struct({
    registry_agent_id: Schema.String,
    display_name: Schema.optional(Schema.String),
    runtime_id: Schema.optional(Schema.String),
    team_id: Schema.optional(Schema.String),
    host_scope: Schema.optional(Schema.Literals(["cloud", "desktop"])),
    desktop_host_id: Schema.optional(Schema.String),
    profile: Schema.optional(Schema.String),
    channel: Schema.optional(AcpReleaseChannel),
    prefer_distribution: Schema.optional(AcpDistributionKind),
    platform: Schema.optional(AcpRegistryPlatformTarget),
    env_secret_keys: Schema.optional(Schema.Array(Schema.String)),
    confirmed: Schema.optional(Schema.Boolean)
  }),
  success: RuntimeInstallResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const RuntimesAuthenticateTool = Tool.make("runtimes_authenticate", {
  description:
    "Return structured, secret-safe authentication instructions for a runtime (SecretRequestCard ephemeral RAM-only card, HTTPS OAuth URL elicitation, Terminal Auth command for PTY drawer, or 1Password op:// reference binding). NEVER accepts raw secret values.",
  parameters: Schema.Struct({
    runtime_id: Schema.String,
    mode: Schema.optional(Schema.Literals(["secret_request", "oauth_url", "terminal_auth"])),
    session_id: Schema.optional(Schema.String),
    env_keys: Schema.optional(Schema.Array(Schema.String)),
    secret_reference: Schema.optional(Schema.String),
    auth_url: Schema.optional(Schema.String),
    auth_command: Schema.optional(Schema.String),
    auth_args: Schema.optional(Schema.Array(Schema.String)),
    reason: Schema.optional(Schema.String),
    docs_url: Schema.optional(Schema.String)
  }),
  success: RuntimeAuthenticateResultSchema,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const RuntimesHealthCheckTool = Tool.make("runtimes_health_check", {
  description:
    "Probe a registered runtime's executable, paired local host, or remote endpoint, persist its live status (connected / auth_required / degraded / offline), and return actionable diagnostics.",
  parameters: Schema.Struct({
    runtime_id: Schema.String
  }),
  success: Schema.Struct({
    result: RuntimeHealthCheckResult,
    runtime: AgentRuntimeRecord
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)

const RuntimesDisconnectTool = Tool.make("runtimes_disconnect", {
  description:
    "Cleanly disconnect and remove a non-policy-locked user AgentRuntime instance (never removes enterprise policy-locked runtimes).",
  parameters: Schema.Struct({
    runtime_id: Schema.String
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    runtimeId: Schema.String,
    removed: Schema.Boolean
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const RuntimesImportSessionsTool = Tool.make("runtimes_import_sessions", {
  description:
    "Discover and import external sessions from a connected ACP or remote runtime (invokes runtime session sync contract for ACP session/list + session/load).",
  parameters: Schema.Struct({
    runtime_id: Schema.String,
    cwd: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Number),
    dry_run: Schema.optional(Schema.Boolean)
  }),
  success: RuntimeSessionImportResult,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const RuntimesConfigureOffloadTool = Tool.make("runtimes_configure_offload", {
  description:
    "Configure Hybrid Frontier + Local Open-Weight System-One offloading (e.g. pairing Neon with local Inkling/Ollama or Pylon GPU for grep_briefing, slop_score, email_triage, prompt_suggestion, intent_classify, summary_compress) and return current policy, discovered local models, and estimated savings.",
  parameters: Schema.Struct({
    enabled: Schema.optional(Schema.Boolean),
    preferred_local_runtime_id: Schema.optional(Schema.NullOr(Schema.String)),
    preferred_pylon_endpoint: Schema.optional(Schema.NullOr(Schema.String)),
    offload_task_kinds: Schema.optional(Schema.Array(SystemOneTaskKind)),
    max_latency_ms: Schema.optional(Schema.Number),
    fallback_to_frontier: Schema.optional(Schema.Boolean),
    frontier_baseline_cost_per_1k_micros: Schema.optional(Schema.Number),
    local_cost_per_1k_micros: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    policy: OffloadPolicyConfig,
    savings: OffloadSavingsSummary,
    discoveredLocalModels: Schema.Array(LocalGpuRuntimeDiscovery),
    summary: Schema.String
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const RuntimesAttachModelEndpointTool = Tool.make("runtimes_attach_model_endpoint", {
  description:
    "Attach a Day-0 OpenAI-compatible model endpoint in 1 step using a built-in gateway preset (openrouter, xai, fireworks, together, ollama) or SSRF-validated custom HTTPS base_url. Never accepts raw API keys; returns an ephemeral SecretRequestCard descriptor when authentication is required.",
  parameters: Schema.Struct({
    preset: ModelEndpointPresetId,
    model_id: Schema.String,
    base_url: Schema.optional(Schema.String),
    display_name: Schema.optional(Schema.String),
    secret_reference: Schema.optional(Schema.String),
    secret_env_var: Schema.optional(Schema.String),
    team_id: Schema.optional(Schema.String),
    session_id: Schema.optional(Schema.String),
    desktop_host_id: Schema.optional(Schema.String)
  }),
  success: AttachModelEndpointResponse,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)

const RuntimesRegistryWhatsNewTool = Tool.make("runtimes_registry_whats_new", {
  description:
    "Diff the latest Official ACP Registry catalog against the bundled or last-seen snapshot for this account, returning newly added agents, version bumps, and removed agents.",
  parameters: Schema.Struct({
    force_refresh: Schema.optional(Schema.Boolean),
    record_seen: Schema.optional(Schema.Boolean)
  }),
  success: AcpRegistryWhatsNewResult,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

export const RuntimesMcpToolkit = Toolkit.make(
  RuntimesSearchRegistryTool,
  RuntimesListTool,
  RuntimesProbeHostTool,
  RuntimesRegisterTool,
  RuntimesInstallTool,
  RuntimesAuthenticateTool,
  RuntimesHealthCheckTool,
  RuntimesDisconnectTool,
  RuntimesImportSessionsTool,
  RuntimesConfigureOffloadTool,
  RuntimesAttachModelEndpointTool,
  RuntimesRegistryWhatsNewTool
)

// ---- Injectable Hooks & Handlers Factory ----

export type RuntimeSessionImporterHook = (input: {
  readonly accountId: string
  readonly runtime: AgentRuntimeRecord
  readonly cwd?: string | undefined
  readonly limit?: number | undefined
  readonly dryRun?: boolean | undefined
}) => Effect.Effect<typeof RuntimeSessionImportResult.Type, string>

export type RuntimeInstallDistributionHook = (
  agent: AcpRegistryAgent,
  opts?: ResolveDistributionOptions
) => Effect.Effect<InstalledAcpLaunchSpec, string>

export interface RuntimesToolkitDeps {
  readonly runtimeStore: AgentRuntimeStoreApi
  readonly acpRegistry: AcpRegistryServiceApi
  readonly desktopHub?: DesktopHostHubApi | undefined
  readonly hybridOffloadRouter?: HybridOffloadRouterApi | undefined
  readonly policy?: ManagedPolicyApi | undefined
  readonly secretRegistry?: SecretProviderRegistryApi | undefined
  readonly probeHostHook?: HostProbeHook | undefined
  readonly healthProbeHook?: RuntimeHealthProbeHook | undefined
  readonly installDistributionHook?: RuntimeInstallDistributionHook | undefined
  readonly sessionImporter?: RuntimeSessionImporterHook | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly pathProbeOpts?: PathProbeOptions | undefined
}

const defaultHostScopeForRegister = (kind: typeof AgentRuntimeKind.Type): typeof AgentRuntimeHostScope.Type => {
  switch (kind) {
    case "acp_local":
      return "desktop"
    case "acp_remote":
    case "remote_api":
    case "remote_ws":
    case "openai_compat":
    case "a2a":
      return "remote"
    case "acp_registry":
    case "native":
      return "cloud"
  }
}

const buildTransportForRegister = (params: {
  readonly kind: typeof AgentRuntimeKind.Type
  readonly registry_agent_id?: string | undefined
  readonly profile?: string | undefined
  readonly command?: string | undefined
  readonly args?: ReadonlyArray<string> | undefined
  readonly cwd?: string | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly env_secret_keys?: ReadonlyArray<string> | undefined
  readonly endpoint_url?: string | undefined
  readonly remote_protocol?: "http" | "ws" | undefined
  readonly model?: string | undefined
  readonly distribution_kind?: typeof AcpDistributionKind.Type | undefined
  readonly channel?: typeof AcpReleaseChannel.Type | undefined
}): { readonly transport: AgentRuntimeTransportConfig } | { readonly error: string } => {
  const regId = params.registry_agent_id?.trim().toLowerCase() || undefined
  const preset = regId ? BUILTIN_RUNTIME_PRESETS.find((p) => p.id === regId) : undefined

  if (params.kind === "acp_registry") {
    if (!regId) {
      return { error: 'registry_agent_id is required when kind is "acp_registry".' }
    }
    return {
      transport: {
        kind: "acp_registry",
        registryAgentId: regId,
        ...(params.channel !== undefined ? { channel: params.channel } : {}),
        ...(params.distribution_kind !== undefined
          ? { distributionKind: params.distribution_kind }
          : {}),
        ...(params.args !== undefined ? { args: [...params.args] } : {}),
        ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
        ...(params.env !== undefined ? { env: { ...params.env } } : {}),
        ...(params.env_secret_keys !== undefined
          ? { envSecretKeys: [...params.env_secret_keys] }
          : {}),
        ...(params.profile !== undefined ? { profile: params.profile } : {})
      }
    }
  }

  if (params.kind === "acp_local") {
    const ext = regId ? resolveKnownAgentExtension(regId, { profile: params.profile }) : null
    const presetStdio =
      preset?.defaultTransportConfig.kind === "acp_stdio" ? preset.defaultTransportConfig : null
    const command = params.command?.trim() || ext?.command || presetStdio?.command || ""
    if (command.length === 0) {
      return { error: 'command is required when kind is "acp_local" (e.g. "hermes" or "openclaw").' }
    }
    let args =
      params.args && params.args.length > 0
        ? [...params.args]
        : ext
          ? [...ext.args]
          : presetStdio
            ? [...presetStdio.args]
            : ["acp"]
    if (
      params.profile &&
      params.profile.trim().length > 0 &&
      ext?.extension.profileFlag &&
      !args.includes(ext.extension.profileFlag)
    ) {
      args = [...args, ext.extension.profileFlag, params.profile.trim()]
    }
    return {
      transport: {
        kind: "acp_stdio",
        command,
        args,
        ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
        ...(params.env !== undefined ? { env: { ...params.env } } : {}),
        ...(params.env_secret_keys !== undefined
          ? { envSecretKeys: [...params.env_secret_keys] }
          : {})
      }
    }
  }

  if (params.kind === "acp_remote") {
    const defaultUrl =
      preset?.defaultTransportConfig.kind === "acp_http" ||
      preset?.defaultTransportConfig.kind === "acp_ws"
        ? preset.defaultTransportConfig.endpointUrl
        : ""
    const endpointUrl = params.endpoint_url?.trim() || defaultUrl
    if (endpointUrl.length === 0) {
      return { error: 'endpoint_url is required when kind is "acp_remote".' }
    }
    const isWs = params.remote_protocol === "ws" || /^wss?:\/\//i.test(endpointUrl)
    return {
      transport: {
        kind: isWs ? "acp_ws" : "acp_http",
        endpointUrl
      }
    }
  }

  if (
    params.kind === "remote_api" ||
    params.kind === "remote_ws" ||
    params.kind === "openai_compat" ||
    params.kind === "a2a"
  ) {
    const defaultUrl =
      preset &&
      (preset.defaultTransportConfig.kind === "remote_api" ||
        preset.defaultTransportConfig.kind === "remote_ws" ||
        preset.defaultTransportConfig.kind === "openai_compat" ||
        preset.defaultTransportConfig.kind === "a2a")
        ? preset.defaultTransportConfig.baseUrl
        : ""
    const baseUrl = params.endpoint_url?.trim() || defaultUrl
    if (baseUrl.length === 0) {
      return { error: `endpoint_url is required when kind is "${params.kind}".` }
    }
    return {
      transport: {
        kind: params.kind,
        baseUrl,
        ...(params.model !== undefined ? { model: params.model } : {}),
        ...(params.profile !== undefined ? { profile: params.profile } : {})
      }
    }
  }

  return { error: 'Native provider runtimes are projected automatically from Connected Accounts.' }
}

export const makeRuntimesToolkitHandlers = (deps: RuntimesToolkitDeps) => {
  const getPolicySummary = (): ManagedPolicySummary =>
    deps.policy?.summary ?? UNMANAGED_POLICY_SUMMARY
  const offloadRouter =
    deps.hybridOffloadRouter ??
    HybridOffloadRouter.make({
      desktopHub: deps.desktopHub,
      runtimeStore: deps.runtimeStore
    })

  return RuntimesMcpToolkit.toLayer({
    runtimes_search_registry: (params) =>
      Effect.gen(function*() {
        const catalogResult = yield* deps.acpRegistry.getCatalog({
          forceRefresh: params.force_refresh === true
        })
        const query = (params.query ?? "").trim()
        const limit = Math.max(1, Math.min(100, Math.floor(params.limit ?? 50)))
        const matchedAgents =
          query.length > 0
            ? yield* deps.acpRegistry.searchAgents(query)
            : catalogResult.catalog.agents

        const allPresets = deps.acpRegistry.listPresets()
        const includePresets = params.include_presets !== false
        const matchedPresets = !includePresets
          ? []
          : query.length > 0
            ? allPresets.filter((p) => {
                const needle = query.toLowerCase()
                return (
                  p.id.toLowerCase().includes(needle) ||
                  p.name.toLowerCase().includes(needle) ||
                  p.description.toLowerCase().includes(needle) ||
                  p.kind.toLowerCase().includes(needle)
                )
              })
            : allPresets

        return {
          version: catalogResult.catalog.version,
          source: catalogResult.source,
          totalAgents: catalogResult.catalog.agents.length,
          agents: matchedAgents.slice(0, limit).map(summarizeRegistryAgent),
          presets: [...matchedPresets]
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "runtimes_search_registry" })),

    runtimes_list: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const runtimes = yield* deps.runtimeStore
          .listRuntimes(account.accountId, {
            ...(params.team_id !== undefined ? { teamId: params.team_id } : {}),
            ...(params.kind !== undefined ? { kind: params.kind } : {}),
            ...(params.include_projected_native !== undefined
              ? { includeProjectedNative: params.include_projected_native }
              : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        const pol = getPolicySummary()
        return {
          runtimes: [...runtimes],
          policy: {
            managed: pol.managed,
            allowedRuntimes: pol.allowedRuntimes ? [...pol.allowedRuntimes] : null,
            allowCustomLocalAcp: pol.allowCustomLocalAcp !== false
          },
          count: runtimes.length
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "runtimes_list" })),

    runtimes_probe_host: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const hostScope =
          params.host_scope ?? (params.desktop_host_id ? "desktop" : "cloud")
        return yield* probeHostForRuntimes({
          accountId: account.accountId,
          hostScope,
          ...(params.desktop_host_id !== undefined
            ? { desktopHostId: params.desktop_host_id }
            : {}),
          ...(params.commands !== undefined ? { commands: params.commands } : {}),
          desktopHub: deps.desktopHub,
          pathProbeOpts: deps.pathProbeOpts,
          probeHostHook: deps.probeHostHook
        })
      }).pipe(withMcpSpan({ method: "tools/call", target: "runtimes_probe_host" })),

    runtimes_register: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const displayName = params.display_name.trim()
        if (displayName.length === 0) {
          return yield* Effect.fail("invalid_input: display_name is required.")
        }

        const built = buildTransportForRegister(params)
        if ("error" in built) {
          return yield* Effect.fail(`invalid_input: ${built.error}`)
        }
        const sanitizedTransport = sanitizeTransportConfigForStorage(built.transport)
        const hostScope = params.host_scope ?? defaultHostScopeForRegister(params.kind)
        const registryAgentId =
          sanitizedTransport.kind === "acp_registry"
            ? sanitizedTransport.registryAgentId
            : params.registry_agent_id?.trim().toLowerCase() || undefined

        // 1. Enforce ManagedPolicy BEFORE confirmation or state mutation
        const policyVerdict = evaluateRuntimePolicy(getPolicySummary(), {
          runtimeId: params.runtime_id?.trim() || undefined,
          registryAgentId,
          kind: params.kind
        })
        if (!policyVerdict.allowed) {
          return yield* Effect.fail(`policy_blocked: ${policyVerdict.reason}`)
        }

        // 2. Build transparent install/launch plan (resolving ACP Registry manifest if applicable)
        let installPlan: RuntimeInstallPlan
        if (sanitizedTransport.kind === "acp_registry") {
          const manifest = yield* deps.acpRegistry.getAgent(sanitizedTransport.registryAgentId)
          if (!manifest) {
            return yield* Effect.fail(
              `invalid_input: ACP Registry agent "${sanitizedTransport.registryAgentId}" was not found.`
            )
          }
          const plan = yield* deps.acpRegistry
            .resolveDistributionForPlatform(manifest, {
              preferDistribution: sanitizedTransport.distributionKind,
              channel: sanitizedTransport.channel,
              extraArgs: sanitizedTransport.args,
              extraEnv: sanitizedTransport.env,
              profile: sanitizedTransport.profile
            })
            .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
          installPlan = {
            displayName,
            kind: params.kind,
            hostScope,
            registryAgentId: manifest.id,
            version: plan.version,
            distributionKind: plan.kind,
            command: plan.command,
            args: [...plan.args],
            ...(plan.archiveUrl !== undefined ? { archiveUrl: plan.archiveUrl } : {}),
            ...(plan.sha256 !== undefined ? { sha256: plan.sha256 } : {}),
            ...(plan.packageSpec !== undefined ? { packageSpec: plan.packageSpec } : {}),
            requiresInstall: plan.requiresInstall,
            envSecretKeys: [...(sanitizedTransport.envSecretKeys ?? [])]
          }
        } else if (sanitizedTransport.kind === "acp_stdio") {
          installPlan = {
            displayName,
            kind: params.kind,
            hostScope,
            ...(registryAgentId !== undefined ? { registryAgentId } : {}),
            distributionKind: "local",
            command: sanitizedTransport.command,
            args: [...sanitizedTransport.args],
            requiresInstall: false,
            envSecretKeys: [...(sanitizedTransport.envSecretKeys ?? [])]
          }
        } else if (sanitizedTransport.kind === "acp_http" || sanitizedTransport.kind === "acp_ws") {
          installPlan = {
            displayName,
            kind: params.kind,
            hostScope,
            ...(registryAgentId !== undefined ? { registryAgentId } : {}),
            distributionKind: "remote",
            args: [],
            endpointUrl: sanitizedTransport.endpointUrl,
            requiresInstall: false,
            envSecretKeys: sanitizedTransport.authSecretRef ? [sanitizedTransport.authSecretRef] : []
          }
        } else if (
          sanitizedTransport.kind === "remote_api" ||
          sanitizedTransport.kind === "remote_ws" ||
          sanitizedTransport.kind === "openai_compat" ||
          sanitizedTransport.kind === "a2a"
        ) {
          installPlan = {
            displayName,
            kind: params.kind,
            hostScope,
            ...(registryAgentId !== undefined ? { registryAgentId } : {}),
            distributionKind: "remote",
            args: [],
            endpointUrl: sanitizedTransport.baseUrl,
            requiresInstall: false,
            envSecretKeys: []
          }
        } else {
          installPlan = {
            displayName,
            kind: params.kind,
            hostScope,
            distributionKind: "native",
            args: [],
            requiresInstall: false,
            envSecretKeys: []
          }
        }

        const planDetail = installPlan.endpointUrl
          ? `${installPlan.endpointUrl} (${hostScope})`
          : `${installPlan.command ?? displayName} ${installPlan.args.join(" ")} (${hostScope})`.trim()

        // 3. CRITICAL SAFETY GATE: Require explicit user confirmation before registering
        if (params.confirmed !== true) {
          return {
            status: "approval_required" as const,
            summary: `Ready to register "${displayName}" (${params.kind}) via ${planDetail}.`,
            approvalPrompt: `Confirm registering "${displayName}" (${params.kind}) on ${hostScope}: ${planDetail}. Re-call runtimes_register with confirmed=true once the user approves.`,
            installPlan,
            policyAllowed: true
          }
        }

        const created = yield* deps.runtimeStore
          .registerRuntime(account.accountId, {
            ...(params.runtime_id !== undefined ? { runtimeId: params.runtime_id } : {}),
            ...(params.team_id !== undefined ? { teamId: params.team_id } : {}),
            displayName,
            kind: params.kind,
            ...(registryAgentId !== undefined ? { registryAgentId } : {}),
            transportConfig: sanitizedTransport,
            hostScope,
            ...(params.desktop_host_id !== undefined
              ? { desktopHostId: params.desktop_host_id }
              : {}),
            ...(installPlan.version !== undefined ? { version: installPlan.version } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))

        const launchSpec = yield* deps.runtimeStore
          .resolveLaunchSpec(account.accountId, created.runtimeId)
          .pipe(Effect.orElseSucceed(() => undefined))

        return {
          status: "registered" as const,
          summary: `Registered runtime "${created.displayName}" (${created.runtimeId}) on ${created.hostScope}.`,
          installPlan,
          policyAllowed: true,
          runtime: created,
          ...(launchSpec !== undefined ? { launchSpec } : {}),
          nextAuthHint:
            "If this runtime needs credentials, call runtimes_authenticate to present a SecretRequestCard, OAuth URL, or Terminal Auth prompt."
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "runtimes_register" })),

    runtimes_install: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const regId = params.registry_agent_id.trim().toLowerCase()
        if (regId.length === 0) {
          return yield* Effect.fail("invalid_input: registry_agent_id is required.")
        }

        const manifest = yield* deps.acpRegistry.getAgent(regId)
        if (!manifest) {
          return yield* Effect.fail(
            `agent_not_found: Official ACP Registry agent "${regId}" was not found. Call runtimes_search_registry first.`
          )
        }

        // 1. Enforce ManagedPolicy BEFORE confirmation or download
        const policyVerdict = evaluateRuntimePolicy(getPolicySummary(), {
          runtimeId: params.runtime_id?.trim() || undefined,
          registryAgentId: manifest.id,
          kind: "acp_registry"
        })
        if (!policyVerdict.allowed) {
          return yield* Effect.fail(`policy_blocked: ${policyVerdict.reason}`)
        }

        const hostScope = params.host_scope ?? (params.desktop_host_id ? "desktop" : "cloud")
        const displayName = params.display_name?.trim() || manifest.name
        const resolveOpts: ResolveDistributionOptions = {
          ...(params.platform !== undefined ? { platformKey: params.platform } : {}),
          ...(params.prefer_distribution !== undefined
            ? { preferDistribution: params.prefer_distribution }
            : {}),
          ...(params.channel !== undefined ? { channel: params.channel } : {}),
          ...(params.profile !== undefined ? { profile: params.profile } : {})
        }

        const plan = yield* deps.acpRegistry
          .resolveDistributionForPlatform(manifest, resolveOpts)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))

        const installPlan: RuntimeInstallPlan = {
          displayName,
          kind: "acp_registry",
          hostScope,
          registryAgentId: manifest.id,
          version: plan.version,
          distributionKind: plan.kind,
          command: plan.command,
          args: [...plan.args],
          ...(plan.archiveUrl !== undefined ? { archiveUrl: plan.archiveUrl } : {}),
          ...(plan.sha256 !== undefined ? { sha256: plan.sha256 } : {}),
          ...(plan.packageSpec !== undefined ? { packageSpec: plan.packageSpec } : {}),
          requiresInstall: plan.requiresInstall,
          envSecretKeys: [...(params.env_secret_keys ?? [])]
        }

        const targetDesc =
          plan.kind === "binary"
            ? `SHA-256 verified binary archive (${plan.archiveUrl ?? plan.command})`
            : `${plan.kind} package ${plan.packageSpec ?? plan.command}`

        // 2. CRITICAL SAFETY GATE: Installing binary/npx/uvx distributions ALWAYS requires confirmation
        if (params.confirmed !== true) {
          return {
            status: "approval_required" as const,
            summary: `Install plan for "${displayName}" v${plan.version}: ${targetDesc} on ${hostScope}.`,
            approvalPrompt: `Confirm installing "${displayName}" (v${plan.version}) from the Official ACP Registry via ${targetDesc} on ${hostScope}. Re-call runtimes_install with confirmed=true after user approval.`,
            installPlan,
            policyAllowed: true
          }
        }

        // 3. Confirmed: run verified install hook/installer if binary (or custom hook), then register
        let installedPath: string | null = null
        let verifiedSha256: string | null = plan.sha256 ?? null
        let fromCache = false

        if (deps.installDistributionHook) {
          const installed = yield* deps.installDistributionHook(manifest, resolveOpts)
          installedPath = installed.installedPath
          verifiedSha256 = installed.verifiedSha256
          fromCache = installed.fromCache
        } else if (plan.kind === "binary" && hostScope === "cloud") {
          const installed = yield* deps.acpRegistry
            .installDistribution(manifest, resolveOpts)
            .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
          installedPath = installed.installedPath
          verifiedSha256 = installed.verifiedSha256
          fromCache = installed.fromCache
        }

        const created = yield* deps.runtimeStore
          .registerRuntime(account.accountId, {
            ...(params.runtime_id !== undefined ? { runtimeId: params.runtime_id } : {}),
            ...(params.team_id !== undefined ? { teamId: params.team_id } : {}),
            displayName,
            kind: "acp_registry",
            registryAgentId: manifest.id,
            transportConfig: {
              kind: "acp_registry",
              registryAgentId: manifest.id,
              version: plan.version,
              channel: plan.channel,
              distributionKind: plan.kind,
              ...(params.profile !== undefined ? { profile: params.profile } : {}),
              ...(params.env_secret_keys !== undefined
                ? { envSecretKeys: [...params.env_secret_keys] }
                : {})
            },
            hostScope,
            ...(params.desktop_host_id !== undefined
              ? { desktopHostId: params.desktop_host_id }
              : {}),
            version: plan.version
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))

        return {
          status: "installed" as const,
          summary: `Installed and registered "${created.displayName}" v${plan.version} (${plan.kind}) on ${created.hostScope}.`,
          installPlan,
          policyAllowed: true,
          runtime: created,
          installedPath,
          verifiedSha256,
          fromCache,
          nextAuthHint:
            "Call runtimes_authenticate if this agent requires an API key, OAuth sign-in, or terminal login, then verify with runtimes_health_check."
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "runtimes_install" })),

    runtimes_authenticate: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const runtimeId = params.runtime_id.trim()
        if (runtimeId.length === 0) {
          return yield* Effect.fail("invalid_input: runtime_id is required.")
        }

        // CRITICAL SECURITY INVARIANT: Reject any raw secret value passed in tool parameters without echoing it!
        const suspectStrings: Array<string | undefined> = [
          params.reason,
          params.auth_url,
          params.auth_command,
          ...(params.auth_args ?? []),
          ...(params.env_keys ?? [])
        ]
        for (const candidate of suspectStrings) {
          if (typeof candidate === "string" && looksLikeRawSecret(candidate)) {
            return yield* Effect.fail(
              "secret_rejected: Raw credentials must NEVER be passed in tool calls or chat messages. Use mode='secret_request' (ephemeral RAM-only SecretRequestCard) or pass a 1Password op://vault/item/field reference."
            )
          }
        }

        const runtime = yield* deps.runtimeStore
          .getRuntime(account.accountId, runtimeId)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        if (!runtime) {
          return yield* Effect.fail(`not_found: Agent runtime "${runtimeId}" not found.`)
        }

        const meta = inferAuthMetaForRuntime(runtime)
        const cleanEnvKeys = (
          params.env_keys && params.env_keys.length > 0 ? params.env_keys : meta.envKeys
        )
          .map((k) => k.trim().toUpperCase())
          .filter((k) => ENV_KEY_NAME_RE.test(k))
        const effectiveEnvKeys = cleanEnvKeys.length > 0 ? cleanEnvKeys : ["RUNTIME_API_KEY"]

        // 1. 1Password `op://vault/item/field` reference binding (never logs/resolves secret value!)
        if (params.secret_reference !== undefined && params.secret_reference.trim().length > 0) {
          const ref = params.secret_reference.trim()
          if (!isValidOnePasswordReference(ref)) {
            return yield* Effect.fail(
              `invalid_secret_reference: Only valid 1Password references (${ONE_PASSWORD_PLACEHOLDER}) are accepted in secret_reference. Never paste raw API keys or tokens; use mode='secret_request' instead.`
            )
          }

          if (
            !isProjectedNativeRuntimeId(runtime.runtimeId) &&
            !runtime.managedPolicyLocked
          ) {
            if (
              runtime.transportConfig.kind === "acp_http" ||
              runtime.transportConfig.kind === "acp_ws"
            ) {
              yield* deps.runtimeStore
                .updateRuntime(account.accountId, runtime.runtimeId, {
                  transportConfig: {
                    ...runtime.transportConfig,
                    authSecretRef: ref
                  }
                })
                .pipe(Effect.ignore)
            } else if (
              runtime.transportConfig.kind === "acp_stdio" ||
              runtime.transportConfig.kind === "acp_registry"
            ) {
              const mergedKeys = Array.from(
                new Set([...(runtime.transportConfig.envSecretKeys ?? []), ...effectiveEnvKeys])
              ).sort()
              yield* deps.runtimeStore
                .updateRuntime(account.accountId, runtime.runtimeId, {
                  transportConfig: {
                    ...runtime.transportConfig,
                    envSecretKeys: mergedKeys
                  }
                })
                .pipe(Effect.ignore)
            }
          }

          return {
            kind: "secret_ref_bound" as const,
            runtimeId: runtime.runtimeId,
            displayName: runtime.displayName,
            providerId: "one_password",
            envKeys: effectiveEnvKeys,
            secretReference: ref,
            instructions: `Bound 1Password secret reference for "${runtime.displayName}" (${effectiveEnvKeys.join(", ")}). The secret value is resolved ephemerally at runtime launch and never stored in chat history or logs.`
          }
        }

        const effectiveMode =
          params.mode ?? (params.auth_url ? "oauth_url" : "secret_request")

        // 2. ACP URL-mode OAuth elicitation (strictly https://)
        if (effectiveMode === "oauth_url") {
          const rawUrl = (params.auth_url ?? "").trim()
          if (rawUrl.length === 0) {
            return yield* Effect.fail(
              "invalid_input: auth_url (https://...) is required for mode='oauth_url'."
            )
          }
          let parsedUrl: URL
          try {
            parsedUrl = new URL(rawUrl)
          } catch {
            return yield* Effect.fail("invalid_input: auth_url must be a valid https:// URL.")
          }
          if (parsedUrl.protocol !== "https:") {
            return yield* Effect.fail(
              "unsafe_auth_url: OAuth elicitation URLs must strictly use https://."
            )
          }
          return {
            kind: "oauth_url" as const,
            runtimeId: runtime.runtimeId,
            displayName: runtime.displayName,
            url: parsedUrl.toString(),
            elicitationMode: "url" as const,
            instructions: `Present an inline OAuth URL elicitation card for "${runtime.displayName}" pointing to ${parsedUrl.origin}. Once the user completes sign-in, run runtimes_health_check.`
          }
        }

        // 3. ACP Terminal Auth descriptor for `libghostty-vt` PTY drawer
        if (effectiveMode === "terminal_auth") {
          const launch = yield* deps.runtimeStore
            .resolveLaunchSpec(account.accountId, runtime.runtimeId)
            .pipe(Effect.orElseSucceed(() => null))
          const command =
            params.auth_command?.trim() ||
            meta.terminalCommand ||
            launch?.command ||
            runtime.registryAgentId ||
            "sh"
          const args =
            params.auth_args && params.auth_args.length > 0
              ? [...params.auth_args]
              : meta.terminalArgs
                ? [...meta.terminalArgs]
                : ["auth", "login"]
          return {
            kind: "terminal_auth" as const,
            runtimeId: runtime.runtimeId,
            displayName: runtime.displayName,
            command,
            args,
            envKeys: effectiveEnvKeys,
            instructions: `Open the interactive terminal drawer and run \`${[command, ...args].join(" ")}\` to authenticate "${runtime.displayName}", then run runtimes_health_check.`
          }
        }

        // 4. Default: Ephemeral RAM-only SecretRequestCard descriptor (`/api/secrets/session/...`)
        const reason = params.reason?.trim() || meta.reason
        const docsUrl = params.docs_url?.trim() || meta.docsUrl
        const fields: Array<typeof SecretRequestField.Type> = effectiveEnvKeys.map((envKey) => ({
          name: envKey,
          label: `${runtime.displayName} (${envKey})`,
          placeholder: `Paste ${envKey} or ${ONE_PASSWORD_PLACEHOLDER}`,
          secret: true
        }))

        const cleanSessionId = params.session_id?.trim() || ""
        let createdRequestId: string | undefined
        if (cleanSessionId.length > 0 && deps.secretRegistry) {
          const reqItem = yield* deps.secretRegistry.createRequest({
            sessionId: cleanSessionId,
            accountId: account.accountId,
            label: `${runtime.displayName} credentials`,
            reason,
            ...(docsUrl ? { url: docsUrl } : {}),
            placeholder: ONE_PASSWORD_PLACEHOLDER,
            delivery: "memory",
            fields
          })
          createdRequestId = reqItem.id
        }

        // Record ONLY env var key names on the runtime record (NEVER values!)
        if (
          !isProjectedNativeRuntimeId(runtime.runtimeId) &&
          !runtime.managedPolicyLocked &&
          (runtime.transportConfig.kind === "acp_stdio" ||
            runtime.transportConfig.kind === "acp_registry")
        ) {
          const mergedKeys = Array.from(
            new Set([...(runtime.transportConfig.envSecretKeys ?? []), ...effectiveEnvKeys])
          ).sort()
          yield* deps.runtimeStore
            .updateRuntime(account.accountId, runtime.runtimeId, {
              transportConfig: {
                ...runtime.transportConfig,
                envSecretKeys: mergedKeys
              }
            })
            .pipe(Effect.ignore)
        }

        const submitEndpoint =
          cleanSessionId.length > 0 && createdRequestId
            ? `/api/secrets/session/${encodeURIComponent(cleanSessionId)}/requests/${encodeURIComponent(createdRequestId)}/answer`
            : "/api/secrets/session"

        return {
          kind: "secret_request" as const,
          runtimeId: runtime.runtimeId,
          displayName: runtime.displayName,
          ...(createdRequestId !== undefined ? { requestId: createdRequestId } : {}),
          submitEndpoint,
          delivery: "memory" as const,
          fields,
          envKeys: effectiveEnvKeys,
          supportsOnePasswordRef: true,
          onePasswordPlaceholder: ONE_PASSWORD_PLACEHOLDER,
          reason,
          ...(docsUrl !== undefined ? { docsUrl } : {}),
          instructions: `Present an inline SecretRequestCard to collect ${effectiveEnvKeys.join(", ")} for "${runtime.displayName}" (or accept a 1Password op:// reference). Secret values are held ephemerally in RAM only and never written to chat history or logs.`
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "runtimes_authenticate" })),

    runtimes_health_check: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const checked = yield* runRuntimeHealthCheck({
          accountId: account.accountId,
          runtimeId: params.runtime_id,
          runtimeStore: deps.runtimeStore,
          desktopHub: deps.desktopHub,
          fetchImpl: deps.fetchImpl,
          pathProbeOpts: deps.pathProbeOpts,
          healthProbeHook: deps.healthProbeHook
        }).pipe(Effect.mapError((e: AgentRuntimeError) => `${e.code}: ${e.message}`))
        return {
          result: checked.result,
          runtime: checked.runtime
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "runtimes_health_check" })),

    runtimes_disconnect: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const runtimeId = params.runtime_id.trim()
        if (runtimeId.length === 0) {
          return yield* Effect.fail("invalid_input: runtime_id is required.")
        }
        const removed = yield* deps.runtimeStore
          .removeRuntime(account.accountId, runtimeId)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return {
          ok: true,
          runtimeId,
          removed: removed.removed
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "runtimes_disconnect" })),

    runtimes_import_sessions: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const runtimeId = params.runtime_id.trim()
        if (runtimeId.length === 0) {
          return yield* Effect.fail("invalid_input: runtime_id is required.")
        }
        const runtime = yield* deps.runtimeStore
          .getRuntime(account.accountId, runtimeId)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        if (!runtime) {
          return yield* Effect.fail(`not_found: Agent runtime "${runtimeId}" not found.`)
        }
        const syncEndpoint = `/api/runtimes/${encodeURIComponent(runtime.runtimeId)}/sync-sessions`
        if (deps.sessionImporter) {
          return yield* deps.sessionImporter({
            accountId: account.accountId,
            runtime,
            ...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
            ...(params.limit !== undefined ? { limit: params.limit } : {}),
            ...(params.dry_run !== undefined ? { dryRun: params.dry_run } : {})
          })
        }
        if (!runtime.capabilities.supportsSessionList) {
          return {
            status: "unsupported" as const,
            runtimeId: runtime.runtimeId,
            syncEndpoint,
            discoveredCount: 0,
            importedCount: 0,
            sessions: [],
            message: `Runtime "${runtime.displayName}" (${runtime.kind}) does not advertise external session listing.`
          }
        }
        return {
          status: "ready" as const,
          runtimeId: runtime.runtimeId,
          syncEndpoint,
          discoveredCount: 0,
          importedCount: 0,
          sessions: [],
          message: `Session sync for "${runtime.displayName}" is ready via ${syncEndpoint}.`
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "runtimes_import_sessions" })),

    runtimes_configure_offload: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const policy = yield* offloadRouter.updatePolicy(account.accountId, {
          ...(params.enabled !== undefined ? { enabled: params.enabled } : {}),
          ...(params.preferred_local_runtime_id !== undefined
            ? { preferredLocalRuntimeId: params.preferred_local_runtime_id }
            : {}),
          ...(params.preferred_pylon_endpoint !== undefined
            ? { preferredPylonEndpoint: params.preferred_pylon_endpoint }
            : {}),
          ...(params.offload_task_kinds !== undefined
            ? { offloadTaskKinds: [...params.offload_task_kinds] }
            : {}),
          ...(params.max_latency_ms !== undefined ? { maxLatencyMs: params.max_latency_ms } : {}),
          ...(params.fallback_to_frontier !== undefined
            ? { fallbackToFrontier: params.fallback_to_frontier }
            : {}),
          ...(params.frontier_baseline_cost_per_1k_micros !== undefined
            ? { frontierBaselineCostPer1kMicros: params.frontier_baseline_cost_per_1k_micros }
            : {}),
          ...(params.local_cost_per_1k_micros !== undefined
            ? { localCostPer1kMicros: params.local_cost_per_1k_micros }
            : {})
        })
        const savings = yield* offloadRouter.getOffloadSavingsSummary(account.accountId)
        const discoveredLocalModels = yield* offloadRouter.listDiscoveredLocalModels(
          account.accountId
        )
        const summary = policy.enabled
          ? `Hybrid System-One offloading enabled for ${policy.offloadTaskKinds.length} task kind(s) (max latency ${policy.maxLatencyMs}ms, frontier fallback ${policy.fallbackToFrontier ? "on" : "off"}).`
          : "Hybrid System-One offloading is currently disabled (all sub-tasks route to primary frontier runtime)."
        return {
          ok: true,
          policy,
          savings,
          discoveredLocalModels: [...discoveredLocalModels],
          summary
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "runtimes_configure_offload" })),

    runtimes_attach_model_endpoint: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const candidates: Array<string | undefined> = [
          params.model_id,
          params.base_url,
          params.display_name,
          params.secret_reference,
          params.secret_env_var
        ]
        for (const candidate of candidates) {
          if (typeof candidate === "string" && looksLikeRawSecret(candidate)) {
            return yield* Effect.fail(
              "secret_rejected: Raw API keys must NEVER be passed in tool calls or chat messages. Omit credentials to receive an ephemeral SecretRequestCard or pass a 1Password op://vault/item/field reference."
            )
          }
        }
        return yield* deps.runtimeStore
          .attachModelEndpoint(
            account.accountId,
            {
              preset: params.preset,
              modelId: params.model_id,
              ...(params.base_url !== undefined ? { baseUrl: params.base_url } : {}),
              ...(params.display_name !== undefined ? { displayName: params.display_name } : {}),
              ...(params.secret_reference !== undefined
                ? { secretReference: params.secret_reference }
                : {}),
              ...(params.secret_env_var !== undefined
                ? { secretEnvVar: params.secret_env_var }
                : {}),
              ...(params.team_id !== undefined ? { teamId: params.team_id } : {}),
              ...(params.session_id !== undefined ? { sessionId: params.session_id } : {}),
              ...(params.desktop_host_id !== undefined
                ? { desktopHostId: params.desktop_host_id }
                : {})
            },
            {
              secretRegistry: deps.secretRegistry,
              allowRawApiKey: false
            }
          )
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
      }).pipe(withMcpSpan({ method: "tools/call", target: "runtimes_attach_model_endpoint" })),

    runtimes_registry_whats_new: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.acpRegistry
          .checkWhatsNew({
            accountId: account.accountId,
            forceRefresh: params.force_refresh,
            recordSeen: params.record_seen
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
      }).pipe(withMcpSpan({ method: "tools/call", target: "runtimes_registry_whats_new" }))
  })
}

export const makeRuntimesControlPlaneRegistrations = () =>
  Layer.unwrap(
    Effect.gen(function*() {
      const storeOpt = yield* Effect.serviceOption(AgentRuntimeStore)
      const registryOpt = yield* Effect.serviceOption(AcpRegistryService)
      const desktopHubOpt = yield* Effect.serviceOption(DesktopHostHub)
      const hybridOffloadOpt = yield* Effect.serviceOption(HybridOffloadRouter)
      const policyOpt = yield* Effect.serviceOption(ManagedPolicy)
      const secretRegOpt = yield* Effect.serviceOption(SecretProviderRegistry)
      const remoteAdapterOpt = yield* Effect.serviceOption(RemoteRuntimeAdapter)

      const acpRegistry =
        registryOpt._tag === "Some"
          ? registryOpt.value
          : AcpRegistryService.make({ offlineOnly: true })
      const runtimeStore =
        storeOpt._tag === "Some"
          ? storeOpt.value
          : AgentRuntimeStore.makeMemory({
              registry: acpRegistry,
              policy: Option.getOrUndefined(policyOpt)
            })

      const sessionImporter: RuntimeSessionImporterHook | undefined =
        remoteAdapterOpt._tag === "Some"
          ? (input) => {
              const syncEndpoint = `/api/runtimes/${encodeURIComponent(input.runtime.runtimeId)}/sessions/sync`
              if (input.dryRun === true) {
                return Effect.succeed({
                  status: "ready" as const,
                  runtimeId: input.runtime.runtimeId,
                  syncEndpoint,
                  discoveredCount: 0,
                  importedCount: 0,
                  sessions: [],
                  message: `Dry run ready for "${input.runtime.displayName}" via ${syncEndpoint}.`
                })
              }
              return remoteAdapterOpt.value
                .syncExternalSessions({
                  accountId: input.accountId,
                  runtimeId: input.runtime.runtimeId,
                  runtime: input.runtime,
                  ...(input.limit !== undefined ? { limit: input.limit } : {})
                })
                .pipe(
                  Effect.map((res) => ({
                    status: "imported" as const,
                    runtimeId: res.runtimeId,
                    syncEndpoint,
                    discoveredCount: res.sessionsDiscovered,
                    importedCount: res.conversationsCreated + res.importedTurns,
                    sessions: res.sessions.map((s) => ({
                      externalSessionId: s.externalSessionId,
                      title: s.title,
                      importedConversationId: s.conversationId
                    })),
                    message: `Synced ${res.sessionsDiscovered} external session(s) from "${input.runtime.displayName}" (${res.conversationsCreated} new thread(s), ${res.importedTurns} turn(s) imported).`
                  })),
                  Effect.mapError((err) => `${err.code}: ${err.message}`)
                )
            }
          : undefined

      const handlers = makeRuntimesToolkitHandlers({
        runtimeStore,
        acpRegistry,
        desktopHub: Option.getOrUndefined(desktopHubOpt),
        hybridOffloadRouter: Option.getOrUndefined(hybridOffloadOpt),
        policy: Option.getOrUndefined(policyOpt),
        secretRegistry: Option.getOrUndefined(secretRegOpt),
        ...(sessionImporter !== undefined ? { sessionImporter } : {})
      })

      const RuntimesListResource = McpServer.resource({
        uri: "openagents://runtimes",
        name: "agent_runtimes",
        description:
          "Connected ACP Registry, local ACP, remote, and projected native agent runtimes for the authenticated account.",
        mimeType: "application/json",
        content: Effect.gen(function*() {
          const account = yield* McpCurrentAccount
          const runtimes = yield* runtimeStore
            .listRuntimes(account.accountId)
            .pipe(Effect.orElseSucceed(() => []))
          return JSON.stringify({ runtimes }, null, 2)
        })
      })

      return Layer.mergeAll(
        McpServer.toolkit(RuntimesMcpToolkit).pipe(Layer.provide(handlers)),
        RuntimesListResource
      )
    })
  )
