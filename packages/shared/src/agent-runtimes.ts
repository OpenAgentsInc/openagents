import { Schema } from "effect"
import { ProviderKind, type ProviderKind as ProviderKindType } from "./provider-accounts.ts"
import {
  PROVIDER_HARNESS_CAPABILITIES,
  PROVIDER_PERMISSION_MODES,
  type ProviderHarness,
  type ProviderPermissionMode
} from "./provider-adapter-core.ts"
import {
  isSensitiveProviderEnvKey,
  redactProviderSecrets,
  sanitizeProviderShortText
} from "./provider-security.ts"
import { ONE_PASSWORD_PLACEHOLDER, SecretRequestField } from "./secrets.ts"

/**
 * Pluggable `AgentRuntime` Registry & Official ACP Registry wire contracts (#44 / ACP-3).
 *
 * Unifies native provider runtimes (`oa-worker`, `claude-code`, `codex-app-server`,
 * `gemini-acp`, `antigravity-acp`), Official ACP Registry agents (40+ verified agents
 * including Devin, Grok Build, Muse Code, OpenCode, Cursor, Goose, Kiro, Claude ACP,
 * Codex ACP, Gemini CLI), multi-instance local ACP processes (`hermes acp -p <profile>`,
 * `openclaw acp`), and remote protocols (`acp_remote`, `remote_api`, `remote_ws`,
 * `openai_compat`, `a2a`).
 */

// ---- Core Runtime Taxonomy ----

export const AGENT_RUNTIME_KINDS = [
  "native",
  "acp_registry",
  "acp_local",
  "acp_remote",
  "remote_api",
  "remote_ws",
  "openai_compat",
  "a2a"
] as const

export const AgentRuntimeKind = Schema.Literals([...AGENT_RUNTIME_KINDS])
export type AgentRuntimeKind = typeof AgentRuntimeKind.Type

export const AGENT_RUNTIME_HOST_SCOPES = ["cloud", "desktop", "remote"] as const
export const AgentRuntimeHostScope = Schema.Literals([...AGENT_RUNTIME_HOST_SCOPES])
export type AgentRuntimeHostScope = typeof AgentRuntimeHostScope.Type

export const AGENT_RUNTIME_STATUSES = [
  "connected",
  "installing",
  "auth_required",
  "degraded",
  "offline",
  "disabled"
] as const
export const AgentRuntimeStatus = Schema.Literals([...AGENT_RUNTIME_STATUSES])
export type AgentRuntimeStatus = typeof AgentRuntimeStatus.Type

export const AcpDistributionKind = Schema.Literals(["binary", "npx", "uvx"])
export type AcpDistributionKind = typeof AcpDistributionKind.Type

export const AcpReleaseChannel = Schema.Literals(["stable", "preview"])
export type AcpReleaseChannel = typeof AcpReleaseChannel.Type

export const AgentRuntimePermissionMode = Schema.Literals([...PROVIDER_PERMISSION_MODES])
export type AgentRuntimePermissionMode = typeof AgentRuntimePermissionMode.Type

// ---- Transport Configuration Discriminated Union ----

const StringRecord = Schema.Record(Schema.String, Schema.String)

export const AcpStdioTransportConfig = Schema.Struct({
  kind: Schema.Literal("acp_stdio"),
  command: Schema.String,
  args: Schema.Array(Schema.String),
  cwd: Schema.optional(Schema.String),
  env: Schema.optional(StringRecord),
  envSecretKeys: Schema.optional(Schema.Array(Schema.String))
})
export type AcpStdioTransportConfig = typeof AcpStdioTransportConfig.Type

export const AcpRegistryTransportConfig = Schema.Struct({
  kind: Schema.Literal("acp_registry"),
  registryAgentId: Schema.String,
  version: Schema.optional(Schema.String),
  channel: Schema.optional(AcpReleaseChannel),
  distributionKind: Schema.optional(AcpDistributionKind),
  args: Schema.optional(Schema.Array(Schema.String)),
  cwd: Schema.optional(Schema.String),
  env: Schema.optional(StringRecord),
  envSecretKeys: Schema.optional(Schema.Array(Schema.String)),
  profile: Schema.optional(Schema.String)
})
export type AcpRegistryTransportConfig = typeof AcpRegistryTransportConfig.Type

export const AcpHttpTransportConfig = Schema.Struct({
  kind: Schema.Literal("acp_http"),
  endpointUrl: Schema.String,
  headers: Schema.optional(StringRecord),
  authSecretRef: Schema.optional(Schema.String)
})
export type AcpHttpTransportConfig = typeof AcpHttpTransportConfig.Type

export const AcpWsTransportConfig = Schema.Struct({
  kind: Schema.Literal("acp_ws"),
  endpointUrl: Schema.String,
  headers: Schema.optional(StringRecord),
  authSecretRef: Schema.optional(Schema.String)
})
export type AcpWsTransportConfig = typeof AcpWsTransportConfig.Type

export const RemoteApiTransportConfig = Schema.Struct({
  kind: Schema.Literal("remote_api"),
  baseUrl: Schema.String,
  model: Schema.optional(Schema.String),
  profile: Schema.optional(Schema.String),
  webhookEnabled: Schema.optional(Schema.Boolean),
  extraHeaders: Schema.optional(StringRecord)
})
export type RemoteApiTransportConfig = typeof RemoteApiTransportConfig.Type

export const RemoteWsTransportConfig = Schema.Struct({
  kind: Schema.Literal("remote_ws"),
  baseUrl: Schema.String,
  model: Schema.optional(Schema.String),
  profile: Schema.optional(Schema.String),
  webhookEnabled: Schema.optional(Schema.Boolean),
  extraHeaders: Schema.optional(StringRecord)
})
export type RemoteWsTransportConfig = typeof RemoteWsTransportConfig.Type

export const OpenAiCompatTransportConfig = Schema.Struct({
  kind: Schema.Literal("openai_compat"),
  baseUrl: Schema.String,
  model: Schema.optional(Schema.String),
  profile: Schema.optional(Schema.String),
  webhookEnabled: Schema.optional(Schema.Boolean),
  extraHeaders: Schema.optional(StringRecord)
})
export type OpenAiCompatTransportConfig = typeof OpenAiCompatTransportConfig.Type

export const A2aTransportConfig = Schema.Struct({
  kind: Schema.Literal("a2a"),
  baseUrl: Schema.String,
  model: Schema.optional(Schema.String),
  profile: Schema.optional(Schema.String),
  webhookEnabled: Schema.optional(Schema.Boolean),
  extraHeaders: Schema.optional(StringRecord)
})
export type A2aTransportConfig = typeof A2aTransportConfig.Type

export const NativeRuntimeTransportConfig = Schema.Struct({
  kind: Schema.Literal("native"),
  provider: ProviderKind,
  providerAccountId: Schema.optional(Schema.String),
  harness: Schema.optional(Schema.String)
})
export type NativeRuntimeTransportConfig = typeof NativeRuntimeTransportConfig.Type

export const AgentRuntimeTransportConfig = Schema.Union([
  AcpStdioTransportConfig,
  AcpRegistryTransportConfig,
  AcpHttpTransportConfig,
  AcpWsTransportConfig,
  RemoteApiTransportConfig,
  RemoteWsTransportConfig,
  OpenAiCompatTransportConfig,
  A2aTransportConfig,
  NativeRuntimeTransportConfig
])
export type AgentRuntimeTransportConfig = typeof AgentRuntimeTransportConfig.Type

// ---- Honest Capabilities Matrix ----

export const AgentRuntimeCapabilities = Schema.Struct({
  nativeFork: Schema.Boolean,
  nativeRollback: Schema.Boolean,
  midTurnSteer: Schema.Boolean,
  planCard: Schema.Boolean,
  permissionModes: Schema.Array(AgentRuntimePermissionMode),
  supportsCloud: Schema.Boolean,
  supportsLocal: Schema.Boolean,
  supportsRemote: Schema.Boolean,
  supportsSessionList: Schema.Boolean,
  supportsSessionLoad: Schema.Boolean,
  supportsMcpOverAcp: Schema.Boolean,
  supportsElicitation: Schema.Boolean,
  supportsTerminalAuth: Schema.Boolean,
  hasWorkspaceFs: Schema.Boolean,
  hasTerminal: Schema.Boolean,
  hasDiffs: Schema.Boolean
})
export type AgentRuntimeCapabilities = typeof AgentRuntimeCapabilities.Type

export const AgentRuntimeRecord = Schema.Struct({
  runtimeId: Schema.String,
  accountId: Schema.String,
  teamId: Schema.optional(Schema.String),
  displayName: Schema.String,
  kind: AgentRuntimeKind,
  registryAgentId: Schema.optional(Schema.String),
  transportConfig: AgentRuntimeTransportConfig,
  hostScope: AgentRuntimeHostScope,
  desktopHostId: Schema.optional(Schema.String),
  capabilities: AgentRuntimeCapabilities,
  status: AgentRuntimeStatus,
  version: Schema.optional(Schema.String),
  managedPolicyLocked: Schema.Boolean,
  providerAccountId: Schema.optional(Schema.String),
  lastCheckedAtMs: Schema.optional(Schema.Number),
  lastError: Schema.optional(Schema.String),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type AgentRuntimeRecord = typeof AgentRuntimeRecord.Type

// ---- Official ACP Registry Schemas (100% parity with registry.schema.json & agent.schema.json) ----

export const ACP_REGISTRY_PLATFORM_TARGETS = [
  "darwin-aarch64",
  "darwin-x86_64",
  "linux-aarch64",
  "linux-aarch64-musl",
  "linux-x86_64",
  "linux-x86_64-musl",
  "windows-aarch64",
  "windows-x86_64"
] as const

export const AcpRegistryPlatformTarget = Schema.Literals([...ACP_REGISTRY_PLATFORM_TARGETS])
export type AcpRegistryPlatformTarget = typeof AcpRegistryPlatformTarget.Type

const AGENT_ID_RE = /^[a-z][a-z0-9-]*$/
const STABLE_VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+$/
const REGISTRY_VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+/
const PREVIEW_VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(-preview\.[0-9]+)?$/
const SHA256_HEX_RE = /^[a-fA-F0-9]{64}$/

const NonEmptyString = Schema.String.check(
  Schema.makeFilter((s: string) => s.length >= 1, {
    description: "Non-empty string"
  })
)

const Sha256HexString = Schema.String.check(
  Schema.makeFilter((s: string) => SHA256_HEX_RE.test(s), {
    description: "64-character hex SHA-256 checksum"
  })
)

const AgentIdString = Schema.String.check(
  Schema.makeFilter((s: string) => AGENT_ID_RE.test(s), {
    description: "Unique agent identifier matching ^[a-z][a-z0-9-]*$"
  })
)

const StableVersionString = Schema.String.check(
  Schema.makeFilter((s: string) => STABLE_VERSION_RE.test(s), {
    description: "Semantic version matching ^[0-9]+\\.[0-9]+\\.[0-9]+$"
  })
)

const PreviewVersionString = Schema.String.check(
  Schema.makeFilter((s: string) => PREVIEW_VERSION_RE.test(s), {
    description: "Preview version matching ^[0-9]+\\.[0-9]+\\.[0-9]+(-preview\\.[0-9]+)?$"
  })
)

const RegistryVersionString = Schema.String.check(
  Schema.makeFilter((s: string) => REGISTRY_VERSION_RE.test(s), {
    description: "Registry schema version matching ^[0-9]+\\.[0-9]+\\.[0-9]+"
  })
)

const UriString = Schema.String.check(
  Schema.makeFilter(
    (s: string) => {
      try {
        const parsed = new URL(s)
        return parsed.protocol.length > 1
      } catch {
        return false
      }
    },
    { description: "Valid URI string" }
  )
)

export const AcpRegistryBinaryTarget = Schema.Struct({
  archive: UriString,
  sha256: Schema.optional(Sha256HexString),
  cmd: Schema.String,
  args: Schema.optional(Schema.Array(Schema.String)),
  env: Schema.optional(StringRecord)
})
export type AcpRegistryBinaryTarget = typeof AcpRegistryBinaryTarget.Type

export const AcpRegistryPackageDistribution = Schema.Struct({
  package: NonEmptyString,
  args: Schema.optional(Schema.Array(Schema.String)),
  env: Schema.optional(StringRecord)
})
export type AcpRegistryPackageDistribution = typeof AcpRegistryPackageDistribution.Type

const AcpRegistryBinaryDistributionRaw = Schema.Struct({
  "darwin-aarch64": Schema.optional(AcpRegistryBinaryTarget),
  "darwin-x86_64": Schema.optional(AcpRegistryBinaryTarget),
  "linux-aarch64": Schema.optional(AcpRegistryBinaryTarget),
  "linux-aarch64-musl": Schema.optional(AcpRegistryBinaryTarget),
  "linux-x86_64": Schema.optional(AcpRegistryBinaryTarget),
  "linux-x86_64-musl": Schema.optional(AcpRegistryBinaryTarget),
  "windows-aarch64": Schema.optional(AcpRegistryBinaryTarget),
  "windows-x86_64": Schema.optional(AcpRegistryBinaryTarget)
})

export const AcpRegistryBinaryDistribution = AcpRegistryBinaryDistributionRaw.check(
  Schema.makeFilter(
    (dist) =>
      ACP_REGISTRY_PLATFORM_TARGETS.some((platform) => dist[platform] !== undefined),
    {
      description: "Binary distribution must declare at least one supported platform target"
    }
  )
)
export type AcpRegistryBinaryDistribution = typeof AcpRegistryBinaryDistribution.Type

const AcpRegistryDistributionRaw = Schema.Struct({
  binary: Schema.optional(AcpRegistryBinaryDistribution),
  npx: Schema.optional(AcpRegistryPackageDistribution),
  uvx: Schema.optional(AcpRegistryPackageDistribution)
})

export const AcpRegistryDistribution = AcpRegistryDistributionRaw.check(
  Schema.makeFilter(
    (dist) => dist.binary !== undefined || dist.npx !== undefined || dist.uvx !== undefined,
    {
      description: "Distribution must declare at least one of binary, npx, or uvx"
    }
  )
)
export type AcpRegistryDistribution = typeof AcpRegistryDistribution.Type

export const AcpRegistryPreviewChannel = Schema.Struct({
  version: PreviewVersionString,
  distribution: AcpRegistryDistribution
})
export type AcpRegistryPreviewChannel = typeof AcpRegistryPreviewChannel.Type

const AcpRegistryAgentRaw = Schema.Struct({
  id: AgentIdString,
  name: NonEmptyString,
  version: StableVersionString,
  description: NonEmptyString,
  repository: Schema.optional(UriString),
  website: Schema.optional(UriString),
  authors: Schema.optional(Schema.Array(Schema.String)),
  license: Schema.optional(Schema.String),
  license_url: Schema.optional(UriString),
  icon: Schema.optional(Schema.String),
  distribution: AcpRegistryDistribution,
  preview: Schema.optional(AcpRegistryPreviewChannel)
})

/**
 * Matches official `agent.schema.json`: `license_url` is required for all agents
 * except `dimcode` (explicitly exempted by the official schema).
 */
export const AcpRegistryAgent = AcpRegistryAgentRaw.check(
  Schema.makeFilter(
    (agent) => agent.id === "dimcode" || (typeof agent.license_url === "string" && agent.license_url.length > 0),
    {
      description: "ACP Registry agent requires license_url (except dimcode)"
    }
  )
)
export type AcpRegistryAgent = typeof AcpRegistryAgent.Type

export const AcpRegistryCatalog = Schema.Struct({
  version: RegistryVersionString,
  agents: Schema.Array(AcpRegistryAgent),
  extensions: Schema.optional(Schema.Array(Schema.Unknown))
})
export type AcpRegistryCatalog = typeof AcpRegistryCatalog.Type

// ---- Thin, Spec-Pure Optional Known Agent Extension Metadata ----

export interface KnownAgentMetaHints {
  readonly subagentContextKey?: string | undefined
  readonly subagentStartedKey?: string | undefined
  readonly subagentCompletedKey?: string | undefined
  readonly streamingMessageIdKey?: string | undefined
  readonly inferenceToolNameKey?: string | undefined
  readonly disallowedPermissionOptionIds?: ReadonlyArray<string> | undefined
}

export interface KnownAgentExtension {
  readonly id: string
  readonly displayName: string
  readonly defaultCommand?: string | undefined
  readonly defaultPackage?: string | undefined
  readonly defaultArgs: ReadonlyArray<string>
  readonly defaultEnv?: Readonly<Record<string, string>> | undefined
  readonly profileFlag?: string | undefined
  readonly supportsMultiInstance: boolean
  readonly metaHints?: KnownAgentMetaHints | undefined
  readonly notes?: string | undefined
}

export const KNOWN_AGENT_EXTENSIONS: Readonly<Record<string, KnownAgentExtension>> = {
  devin: {
    id: "devin",
    displayName: "Devin",
    defaultArgs: ["acp"],
    supportsMultiInstance: true,
    metaHints: {
      subagentContextKey: "cognition.ai/subagent_context",
      subagentStartedKey: "cognition.ai/subagent_started",
      subagentCompletedKey: "cognition.ai/subagent_completed",
      streamingMessageIdKey: "cognition.ai/streamingMessageId",
      inferenceToolNameKey: "cognition.ai/inferenceToolName",
      disallowedPermissionOptionIds: ["plan_bypass"]
    },
    notes: "Cognition Devin CLI ACP runtime with optional cognition.ai/* subagent & streamingMessageId _meta hints."
  },
  "muse-code": {
    id: "muse-code",
    displayName: "Muse Code",
    defaultArgs: ["acp"],
    defaultEnv: {
      MUSE_EXPERIMENTAL_ACP: "on"
    },
    supportsMultiInstance: true,
    notes: "Meta Muse Code CLI ACP runtime requiring MUSE_EXPERIMENTAL_ACP=on."
  },
  "grok-build": {
    id: "grok-build",
    displayName: "Grok Build",
    defaultCommand: "npx",
    defaultPackage: "@xai-official/grok",
    defaultArgs: ["agent", "stdio"],
    supportsMultiInstance: true,
    notes: "xAI Grok Build ACP runtime launched via npx @xai-official/grok agent stdio."
  },
  hermes: {
    id: "hermes",
    displayName: "Hermes Agent",
    defaultCommand: "hermes",
    defaultArgs: ["acp"],
    profileFlag: "-p",
    supportsMultiInstance: true,
    notes: "Local multi-instance Hermes ACP agent (`hermes acp` with optional `-p <profile>`)."
  },
  openclaw: {
    id: "openclaw",
    displayName: "OpenClaw",
    defaultCommand: "openclaw",
    defaultArgs: ["acp"],
    supportsMultiInstance: true,
    notes: "Local/bridge OpenClaw ACP agent (`openclaw acp`)."
  },
  antigravity: {
    id: "antigravity",
    displayName: "Google Antigravity",
    defaultCommand: "agy",
    defaultArgs: ["acp", "--stdio", "--process-per-session", "--disable-telemetry"],
    defaultEnv: {
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
      SSH_CONNECTION: "1"
    },
    supportsMultiInstance: true,
    notes: "Google Antigravity coding agent over ACP (`agy acp --stdio --process-per-session`)."
  },
  maple: {
    id: "maple",
    displayName: "Maple",
    defaultCommand: "maple-agent",
    defaultArgs: ["acp"],
    supportsMultiInstance: true,
    notes: "Local Maple ACP agent (`maple-agent acp`) using a signed-in Maple consumer subscription."
  }
}

export interface ResolvedKnownAgentExtension {
  readonly extension: KnownAgentExtension
  readonly command?: string | undefined
  readonly packageSpec?: string | undefined
  readonly args: ReadonlyArray<string>
  readonly env: Readonly<Record<string, string>>
  readonly metaHints?: KnownAgentMetaHints | undefined
}

const SAFE_PROFILE_RE = /^[a-zA-Z0-9._-]{1,64}$/

export const resolveKnownAgentExtension = (
  registryAgentId: string,
  opts?: {
    readonly profile?: string | undefined
    readonly baseArgs?: ReadonlyArray<string> | undefined
    readonly extraArgs?: ReadonlyArray<string> | undefined
    readonly baseEnv?: Readonly<Record<string, string>> | undefined
    readonly extraEnv?: Readonly<Record<string, string>> | undefined
  }
): ResolvedKnownAgentExtension | null => {
  const key = registryAgentId.trim().toLowerCase()
  const ext = KNOWN_AGENT_EXTENSIONS[key]
  if (!ext) return null

  const args: Array<string> =
    opts?.baseArgs && opts.baseArgs.length > 0 ? [...opts.baseArgs] : [...ext.defaultArgs]

  const cleanProfile = opts?.profile?.trim()
  if (cleanProfile && ext.profileFlag && SAFE_PROFILE_RE.test(cleanProfile)) {
    const alreadyHasFlag = args.includes(ext.profileFlag)
    if (!alreadyHasFlag) {
      args.push(ext.profileFlag, cleanProfile)
    }
  }

  if (opts?.extraArgs && opts.extraArgs.length > 0) {
    args.push(...opts.extraArgs)
  }

  const env: Record<string, string> = {
    ...(ext.defaultEnv ?? {}),
    ...(opts?.baseEnv ?? {}),
    ...(opts?.extraEnv ?? {})
  }

  return {
    extension: ext,
    ...(ext.defaultCommand !== undefined ? { command: ext.defaultCommand } : {}),
    ...(ext.defaultPackage !== undefined ? { packageSpec: ext.defaultPackage } : {}),
    args,
    env,
    ...(ext.metaHints !== undefined ? { metaHints: ext.metaHints } : {})
  }
}

// ---- Built-in Local & Remote Runtime Presets ----

export const BuiltinRuntimePreset = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  kind: AgentRuntimeKind,
  hostScope: AgentRuntimeHostScope,
  supportsMultiInstance: Schema.Boolean,
  defaultTransportConfig: AgentRuntimeTransportConfig,
  profilePlaceholder: Schema.optional(Schema.String)
})
export type BuiltinRuntimePreset = typeof BuiltinRuntimePreset.Type

export const BUILTIN_RUNTIME_PRESETS: ReadonlyArray<BuiltinRuntimePreset> = [
  {
    id: "antigravity",
    name: "Google Antigravity (Local ACP)",
    description: "Run Google Antigravity (`agy acp --stdio --process-per-session`) locally on your workstation.",
    kind: "acp_local",
    hostScope: "desktop",
    supportsMultiInstance: true,
    defaultTransportConfig: {
      kind: "acp_stdio",
      command: "agy",
      args: ["acp", "--stdio", "--process-per-session", "--disable-telemetry"]
    }
  },
  {
    id: "hermes",
    name: "Hermes (Local ACP)",
    description: "Run one or more named local Hermes ACP profiles (`hermes acp -p <profile>`).",
    kind: "acp_local",
    hostScope: "desktop",
    supportsMultiInstance: true,
    profilePlaceholder: "research",
    defaultTransportConfig: {
      kind: "acp_stdio",
      command: "hermes",
      args: ["acp"]
    }
  },
  {
    id: "openclaw",
    name: "OpenClaw (Local ACP)",
    description: "Connect a local OpenClaw ACP agent (`openclaw acp`) on your workstation.",
    kind: "acp_local",
    hostScope: "desktop",
    supportsMultiInstance: true,
    defaultTransportConfig: {
      kind: "acp_stdio",
      command: "openclaw",
      args: ["acp"]
    }
  },
  {
    id: "maple",
    name: "Maple (Local ACP)",
    description: "Run Maple (`maple-agent acp`) locally using your signed-in Maple consumer subscription.",
    kind: "acp_local",
    hostScope: "desktop",
    supportsMultiInstance: true,
    defaultTransportConfig: {
      kind: "acp_stdio",
      command: "maple-agent",
      args: ["acp"]
    }
  },
  {
    id: "devin-cloud",
    name: "Devin Cloud API",
    description: "Remote Cognition Devin Cloud API runtime.",
    kind: "remote_api",
    hostScope: "remote",
    supportsMultiInstance: true,
    defaultTransportConfig: {
      kind: "remote_api",
      baseUrl: "https://api.devin.ai/v1",
      webhookEnabled: false
    }
  },
  {
    id: "openclaw-gateway",
    name: "OpenClaw Gateway (Remote WS)",
    description: "Connect to a remote OpenClaw Gateway over WebSockets.",
    kind: "remote_ws",
    hostScope: "remote",
    supportsMultiInstance: true,
    defaultTransportConfig: {
      kind: "remote_ws",
      baseUrl: "wss://gateway.openclaw.example/ws",
      webhookEnabled: false
    }
  },
  {
    id: "hermes-http",
    name: "Hermes Remote ACP (HTTP/SSE)",
    description: "Connect to a hosted Hermes ACP server over HTTPS/SSE.",
    kind: "acp_remote",
    hostScope: "remote",
    supportsMultiInstance: true,
    defaultTransportConfig: {
      kind: "acp_http",
      endpointUrl: "https://hermes.example.com/acp"
    }
  },
  {
    id: "a2a",
    name: "A2A Agent Endpoint",
    description: "Connect any Agent-to-Agent (A2A) protocol compliant remote agent.",
    kind: "a2a",
    hostScope: "remote",
    supportsMultiInstance: true,
    defaultTransportConfig: {
      kind: "a2a",
      baseUrl: "https://agent.example.com",
      webhookEnabled: false
    }
  }
]

// ---- Honest Capability Builders ----

export const capabilitiesFromProviderHarness = (
  harness: ProviderHarness,
  opts?: { readonly localOnly?: boolean | undefined }
): AgentRuntimeCapabilities => {
  const base = PROVIDER_HARNESS_CAPABILITIES[harness]
  const isAcp = harness === "acp" || harness === "gemini-acp" || harness === "antigravity-acp"
  return {
    nativeFork: base.nativeFork,
    nativeRollback: base.nativeRollback,
    midTurnSteer: base.midTurnSteer,
    planCard: base.planCard,
    permissionModes: [...base.permissionModes],
    supportsCloud: opts?.localOnly === true ? false : base.supportsCloud,
    supportsLocal: base.supportsLocal,
    supportsRemote: false,
    supportsSessionList: isAcp || harness === "codex-app-server",
    supportsSessionLoad: isAcp || harness === "claude-code" || harness === "codex-app-server",
    supportsMcpOverAcp: isAcp,
    supportsElicitation: isAcp || harness === "oa-worker",
    supportsTerminalAuth: isAcp,
    hasWorkspaceFs: true,
    hasTerminal: true,
    hasDiffs: true
  }
}

export const defaultCapabilitiesForRuntimeKind = (
  kind: AgentRuntimeKind,
  hostScope: AgentRuntimeHostScope
): AgentRuntimeCapabilities => {
  switch (kind) {
    case "native":
      return capabilitiesFromProviderHarness("oa-worker", {
        localOnly: hostScope === "desktop"
      })
    case "acp_registry":
      return {
        nativeFork: false,
        nativeRollback: false,
        midTurnSteer: false,
        planCard: true,
        permissionModes: ["default", "auto-accept-edits", "plan", "bypass"],
        supportsCloud: hostScope === "cloud",
        supportsLocal: hostScope === "desktop" || hostScope === "cloud",
        supportsRemote: false,
        supportsSessionList: true,
        supportsSessionLoad: true,
        supportsMcpOverAcp: true,
        supportsElicitation: true,
        supportsTerminalAuth: true,
        hasWorkspaceFs: true,
        hasTerminal: true,
        hasDiffs: true
      }
    case "acp_local":
      return {
        nativeFork: false,
        nativeRollback: false,
        midTurnSteer: false,
        planCard: true,
        permissionModes: ["default", "auto-accept-edits", "plan", "bypass"],
        supportsCloud: false,
        supportsLocal: true,
        supportsRemote: false,
        supportsSessionList: true,
        supportsSessionLoad: true,
        supportsMcpOverAcp: true,
        supportsElicitation: true,
        supportsTerminalAuth: true,
        hasWorkspaceFs: true,
        hasTerminal: true,
        hasDiffs: true
      }
    case "acp_remote":
      return {
        nativeFork: false,
        nativeRollback: false,
        midTurnSteer: false,
        planCard: true,
        permissionModes: ["default", "plan"],
        supportsCloud: true,
        supportsLocal: false,
        supportsRemote: true,
        supportsSessionList: true,
        supportsSessionLoad: true,
        supportsMcpOverAcp: true,
        supportsElicitation: true,
        supportsTerminalAuth: false,
        hasWorkspaceFs: false,
        hasTerminal: false,
        hasDiffs: false
      }
    case "remote_api":
    case "remote_ws":
    case "openai_compat":
    case "a2a":
      return {
        nativeFork: false,
        nativeRollback: false,
        midTurnSteer: kind === "remote_ws",
        planCard: false,
        permissionModes: ["default"],
        supportsCloud: true,
        supportsLocal: false,
        supportsRemote: true,
        supportsSessionList: false,
        supportsSessionLoad: false,
        supportsMcpOverAcp: false,
        supportsElicitation: false,
        supportsTerminalAuth: false,
        hasWorkspaceFs: false,
        hasTerminal: false,
        hasDiffs: false
      }
  }
}

// ---- Deterministic Native Runtime Projection Helpers ----

export const NATIVE_OPENAGENTS_RUNTIME_ID = "native:openagents"

export const nativeRuntimeIdForProviderAccount = (providerAccountId: string): string =>
  providerAccountId === "managed_openagents_default"
    ? NATIVE_OPENAGENTS_RUNTIME_ID
    : `native:acct:${providerAccountId}`

export const isProjectedNativeRuntimeId = (runtimeId: string): boolean =>
  runtimeId === NATIVE_OPENAGENTS_RUNTIME_ID || runtimeId.startsWith("native:acct:")

// ---- Secret Redaction & Transport Sanitization (NEVER persist or return secret values) ----

const SENSITIVE_HEADER_KEY_RE =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-goog-api-key|api-key|x-oa-[a-z0-9-]*secret[a-z0-9-]*)$/i

const SECRET_VALUE_HEURISTIC_RE =
  /(?:sk-(?:proj|ant|live|test|svcacct|or)-[A-Za-z0-9._~+/=-]{6,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|AIza[0-9A-Za-z_-]{12,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)/i

const isSensitiveHeaderKey = (key: string): boolean =>
  SENSITIVE_HEADER_KEY_RE.test(key.trim()) || isSensitiveProviderEnvKey(key.trim())

export const sanitizeEnvRecordForStorage = (
  env: Readonly<Record<string, string>> | undefined,
  existingSecretKeys?: ReadonlyArray<string> | undefined
): {
  readonly env?: Record<string, string>
  readonly envSecretKeys?: Array<string>
} => {
  const secretKeys = new Set<string>(
    (existingSecretKeys ?? []).map((k) => k.trim()).filter((k) => k.length > 0 && k.length <= 128)
  )
  const cleanEnv: Record<string, string> = {}
  if (env) {
    for (const [rawKey, rawVal] of Object.entries(env)) {
      const key = rawKey.trim()
      if (!key || key.length > 128 || /[\0\r\n=]/.test(key)) continue
      const val = String(rawVal ?? "")
      if (isSensitiveProviderEnvKey(key) || SECRET_VALUE_HEURISTIC_RE.test(val)) {
        // NEVER store secret env values in metadata; record only the key name!
        secretKeys.add(key)
        continue
      }
      cleanEnv[key] = sanitizeProviderShortText(val, 512)
    }
  }
  const secretList = [...secretKeys].sort()
  return {
    ...(Object.keys(cleanEnv).length > 0 ? { env: cleanEnv } : {}),
    ...(secretList.length > 0 ? { envSecretKeys: secretList } : {})
  }
}

export const sanitizeHeadersForStorage = (
  headers: Readonly<Record<string, string>> | undefined
): Record<string, string> | undefined => {
  if (!headers) return undefined
  const out: Record<string, string> = {}
  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const key = rawKey.trim()
    if (!key || key.length > 128 || /[\0\r\n:]/.test(key)) continue
    const val = String(rawVal ?? "")
    if (isSensitiveHeaderKey(key) || SECRET_VALUE_HEURISTIC_RE.test(val)) {
      // Mask sensitive headers so raw credentials are never stored/returned in runtime records.
      out[key] = "[REDACTED]"
    } else {
      out[key] = sanitizeProviderShortText(val, 512)
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export const sanitizeTransportConfigForStorage = (
  config: AgentRuntimeTransportConfig
): AgentRuntimeTransportConfig => {
  switch (config.kind) {
    case "acp_stdio": {
      const { env, envSecretKeys } = sanitizeEnvRecordForStorage(config.env, config.envSecretKeys)
      const cwd = config.cwd?.trim() || undefined
      return {
        kind: "acp_stdio",
        command: config.command.trim(),
        args: config.args.map((a) => String(a)),
        ...(cwd !== undefined ? { cwd } : {}),
        ...(env !== undefined ? { env } : {}),
        ...(envSecretKeys !== undefined ? { envSecretKeys } : {})
      }
    }
    case "acp_registry": {
      const { env, envSecretKeys } = sanitizeEnvRecordForStorage(config.env, config.envSecretKeys)
      const version = config.version?.trim() || undefined
      const cwd = config.cwd?.trim() || undefined
      const profile = config.profile?.trim() || undefined
      return {
        kind: "acp_registry",
        registryAgentId: config.registryAgentId.trim().toLowerCase(),
        ...(version !== undefined ? { version } : {}),
        ...(config.channel !== undefined ? { channel: config.channel } : {}),
        ...(config.distributionKind !== undefined ? { distributionKind: config.distributionKind } : {}),
        ...(config.args !== undefined ? { args: config.args.map((a) => String(a)) } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
        ...(env !== undefined ? { env } : {}),
        ...(envSecretKeys !== undefined ? { envSecretKeys } : {}),
        ...(profile !== undefined ? { profile } : {})
      }
    }
    case "acp_http":
    case "acp_ws": {
      const headers = sanitizeHeadersForStorage(config.headers)
      const authSecretRef = config.authSecretRef?.trim() || undefined
      return {
        kind: config.kind,
        endpointUrl: config.endpointUrl.trim(),
        ...(headers !== undefined ? { headers } : {}),
        ...(authSecretRef !== undefined ? { authSecretRef } : {})
      }
    }
    case "remote_api":
    case "remote_ws":
    case "openai_compat":
    case "a2a": {
      const extraHeaders = sanitizeHeadersForStorage(config.extraHeaders)
      const model = config.model?.trim() || undefined
      const profile = config.profile?.trim() || undefined
      return {
        kind: config.kind,
        baseUrl: config.baseUrl.trim(),
        ...(model !== undefined ? { model } : {}),
        ...(profile !== undefined ? { profile } : {}),
        ...(config.webhookEnabled !== undefined ? { webhookEnabled: config.webhookEnabled } : {}),
        ...(extraHeaders !== undefined ? { extraHeaders } : {})
      }
    }
    case "native": {
      const providerAccountId = config.providerAccountId?.trim() || undefined
      const harness = config.harness?.trim() || undefined
      return {
        kind: "native",
        provider: config.provider,
        ...(providerAccountId !== undefined ? { providerAccountId } : {}),
        ...(harness !== undefined ? { harness } : {})
      }
    }
  }
}

export const redactLaunchEnvForPublic = (
  env: Readonly<Record<string, string>>,
  secretKeys?: ReadonlyArray<string>
): {
  readonly env: Record<string, string>
  readonly redactedSecretKeys: Array<string>
} => {
  const redactedSet = new Set<string>(
    (secretKeys ?? []).map((k) => k.trim()).filter((k) => k.length > 0)
  )
  const safeEnv: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (isSensitiveProviderEnvKey(k) || redactedSet.has(k) || SECRET_VALUE_HEURISTIC_RE.test(v)) {
      redactedSet.add(k)
      continue
    }
    safeEnv[k] = redactProviderSecrets(v)
  }
  return {
    env: safeEnv,
    redactedSecretKeys: [...redactedSet].sort()
  }
}

// ---- HTTP Request & Response Schemas for `/api/runtimes/*` ----

export const CreateAgentRuntimeRequest = Schema.Struct({
  runtimeId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  displayName: Schema.String,
  kind: AgentRuntimeKind,
  registryAgentId: Schema.optional(Schema.String),
  transportConfig: AgentRuntimeTransportConfig,
  hostScope: Schema.optional(AgentRuntimeHostScope),
  desktopHostId: Schema.optional(Schema.String),
  capabilities: Schema.optional(AgentRuntimeCapabilities),
  status: Schema.optional(AgentRuntimeStatus),
  version: Schema.optional(Schema.String),
  providerAccountId: Schema.optional(Schema.String)
})
export type CreateAgentRuntimeRequest = typeof CreateAgentRuntimeRequest.Type

export const UpdateAgentRuntimeRequest = Schema.Struct({
  displayName: Schema.optional(Schema.String),
  transportConfig: Schema.optional(AgentRuntimeTransportConfig),
  hostScope: Schema.optional(AgentRuntimeHostScope),
  desktopHostId: Schema.optional(Schema.String),
  capabilities: Schema.optional(AgentRuntimeCapabilities),
  status: Schema.optional(AgentRuntimeStatus),
  version: Schema.optional(Schema.String),
  lastError: Schema.optional(Schema.NullOr(Schema.String))
})
export type UpdateAgentRuntimeRequest = typeof UpdateAgentRuntimeRequest.Type

export const ResolveRuntimeLaunchRequest = Schema.Struct({
  platform: Schema.optional(AcpRegistryPlatformTarget),
  preferDistribution: Schema.optional(AcpDistributionKind),
  channel: Schema.optional(AcpReleaseChannel),
  cwd: Schema.optional(Schema.String),
  profile: Schema.optional(Schema.String)
})
export type ResolveRuntimeLaunchRequest = typeof ResolveRuntimeLaunchRequest.Type

export const ResolvedRuntimeLaunchSpec = Schema.Struct({
  runtimeId: Schema.String,
  kind: AgentRuntimeKind,
  hostScope: AgentRuntimeHostScope,
  registryAgentId: Schema.optional(Schema.String),
  distributionKind: Schema.optional(Schema.Literals(["binary", "npx", "uvx", "local", "remote", "native"])),
  platform: Schema.optional(AcpRegistryPlatformTarget),
  command: Schema.optional(Schema.String),
  args: Schema.Array(Schema.String),
  cwd: Schema.optional(Schema.String),
  env: StringRecord,
  redactedSecretKeys: Schema.Array(Schema.String),
  endpointUrl: Schema.optional(Schema.String),
  archiveUrl: Schema.optional(Schema.String),
  sha256: Schema.optional(Schema.String),
  packageSpec: Schema.optional(Schema.String),
  requiresInstall: Schema.Boolean
})
export type ResolvedRuntimeLaunchSpec = typeof ResolvedRuntimeLaunchSpec.Type

export const AgentRuntimesListResponse = Schema.Struct({
  runtimes: Schema.Array(AgentRuntimeRecord),
  policy: Schema.Struct({
    managed: Schema.Boolean,
    allowedRuntimes: Schema.NullOr(Schema.Array(Schema.String)),
    allowCustomLocalAcp: Schema.Boolean
  }),
  checkedAtMs: Schema.Number
})
export type AgentRuntimesListResponse = typeof AgentRuntimesListResponse.Type

export const AcpRegistrySearchResponse = Schema.Struct({
  version: Schema.String,
  source: Schema.Literals(["cdn", "snapshot"]),
  fetchedAtMs: Schema.Number,
  agents: Schema.Array(AcpRegistryAgent),
  presets: Schema.Array(BuiltinRuntimePreset)
})
export type AcpRegistrySearchResponse = typeof AcpRegistrySearchResponse.Type

// ---- Conversational Setup, Health Check & Safe Auth Schemas (#45 / ACP-4) ----

export const DEFAULT_CONNECT_RUNTIME_PROMPT =
  "Help me connect an agent runtime (like Grok Build, Hermes, OpenClaw, Muse, or Devin)."

export const EMPTY_AGENT_RUNTIMES_LIST_RESPONSE: AgentRuntimesListResponse = {
  runtimes: [],
  policy: {
    managed: false,
    allowedRuntimes: null,
    allowCustomLocalAcp: true
  },
  checkedAtMs: 0
}

export const RuntimeHealthCheckResult = Schema.Struct({
  runtimeId: Schema.String,
  displayName: Schema.String,
  ok: Schema.Boolean,
  status: AgentRuntimeStatus,
  latencyMs: Schema.Number,
  checkedAtMs: Schema.Number,
  transportKind: Schema.String,
  hostScope: AgentRuntimeHostScope,
  detail: Schema.String,
  diagnostics: Schema.Array(Schema.String),
  recommendedAction: Schema.optional(Schema.String)
})
export type RuntimeHealthCheckResult = typeof RuntimeHealthCheckResult.Type

export const RuntimeHealthCheckResponse = Schema.Struct({
  ok: Schema.Boolean,
  result: RuntimeHealthCheckResult,
  runtime: Schema.optional(AgentRuntimeRecord)
})
export type RuntimeHealthCheckResponse = typeof RuntimeHealthCheckResponse.Type

export const RuntimeProbeCliEntry = Schema.Struct({
  id: Schema.String,
  command: Schema.String,
  installed: Schema.Boolean,
  resolvedPath: Schema.NullOr(Schema.String),
  source: Schema.Literals(["path", "desktop_bridge", "capability_tag", "custom_probe"]),
  registryAgentId: Schema.optional(Schema.String),
  presetId: Schema.optional(Schema.String)
})
export type RuntimeProbeCliEntry = typeof RuntimeProbeCliEntry.Type

export const RuntimeHostProbeResult = Schema.Struct({
  hostScope: Schema.Literals(["cloud", "desktop"]),
  hostId: Schema.NullOr(Schema.String),
  hostLabel: Schema.NullOr(Schema.String),
  platform: Schema.String,
  online: Schema.Boolean,
  installedCount: Schema.Number,
  clis: Schema.Array(RuntimeProbeCliEntry),
  notes: Schema.Array(Schema.String)
})
export type RuntimeHostProbeResult = typeof RuntimeHostProbeResult.Type

export const RuntimeSessionImportItem = Schema.Struct({
  externalSessionId: Schema.String,
  title: Schema.String,
  updatedAtMs: Schema.optional(Schema.Number),
  importedConversationId: Schema.optional(Schema.String)
})
export type RuntimeSessionImportItem = typeof RuntimeSessionImportItem.Type

export const RuntimeSessionImportResult = Schema.Struct({
  status: Schema.Literals(["imported", "ready", "unsupported"]),
  runtimeId: Schema.String,
  syncEndpoint: Schema.String,
  discoveredCount: Schema.Number,
  importedCount: Schema.Number,
  sessions: Schema.Array(RuntimeSessionImportItem),
  message: Schema.String
})
export type RuntimeSessionImportResult = typeof RuntimeSessionImportResult.Type

// ---- Day-0 Model-of-the-Week Conversational Attach & ACP Registry Diff (#56 / ADE-8) ----

export const MODEL_ENDPOINT_PRESET_IDS = [
  "openrouter",
  "xai",
  "fireworks",
  "together",
  "ollama",
  "custom"
] as const

export const ModelEndpointPresetId = Schema.Literals([...MODEL_ENDPOINT_PRESET_IDS])
export type ModelEndpointPresetId = typeof ModelEndpointPresetId.Type

export interface ModelEndpointPresetDefinition {
  readonly id: ModelEndpointPresetId
  readonly label: string
  readonly baseUrl: string
  readonly secretEnvVar: string
  readonly docsUrl?: string | undefined
  readonly requiresApiKey: boolean
  readonly hostScope: AgentRuntimeHostScope
  readonly exampleModel: string
}

export const MODEL_ENDPOINT_PRESETS: Readonly<
  Record<ModelEndpointPresetId, ModelEndpointPresetDefinition>
> = {
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    secretEnvVar: "OPENROUTER_API_KEY",
    docsUrl: "https://openrouter.ai/keys",
    requiresApiKey: true,
    hostScope: "remote",
    exampleModel: "deepseek/deepseek-r2"
  },
  xai: {
    id: "xai",
    label: "xAI",
    baseUrl: "https://api.x.ai/v1",
    secretEnvVar: "XAI_API_KEY",
    docsUrl: "https://console.x.ai/",
    requiresApiKey: true,
    hostScope: "remote",
    exampleModel: "x-ai/grok-next"
  },
  fireworks: {
    id: "fireworks",
    label: "Fireworks AI",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    secretEnvVar: "FIREWORKS_API_KEY",
    docsUrl: "https://fireworks.ai/account/api-keys",
    requiresApiKey: true,
    hostScope: "remote",
    exampleModel: "accounts/fireworks/models/deepseek-r1"
  },
  together: {
    id: "together",
    label: "Together AI",
    baseUrl: "https://api.together.xyz/v1",
    secretEnvVar: "TOGETHER_API_KEY",
    docsUrl: "https://api.together.xyz/settings/api-keys",
    requiresApiKey: true,
    hostScope: "remote",
    exampleModel: "deepseek-ai/DeepSeek-R1"
  },
  ollama: {
    id: "ollama",
    label: "Ollama (Local)",
    baseUrl: "http://127.0.0.1:11434/v1",
    secretEnvVar: "OLLAMA_API_KEY",
    docsUrl: "https://ollama.com/",
    requiresApiKey: false,
    hostScope: "desktop",
    exampleModel: "llama3.3"
  },
  custom: {
    id: "custom",
    label: "Custom OpenAI-Compatible",
    baseUrl: "",
    secretEnvVar: "OPENAI_COMPAT_API_KEY",
    requiresApiKey: true,
    hostScope: "remote",
    exampleModel: "google/gemini-4-neon"
  }
}

export const AttachModelEndpointRequest = Schema.Struct({
  preset: ModelEndpointPresetId,
  modelId: Schema.String,
  baseUrl: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  apiKey: Schema.optional(Schema.String),
  secretReference: Schema.optional(Schema.String),
  secretEnvVar: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  desktopHostId: Schema.optional(Schema.String)
})
export type AttachModelEndpointRequest = typeof AttachModelEndpointRequest.Type

export const ModelEndpointSecretRequestDescriptor = Schema.Struct({
  kind: Schema.Literal("secret_request"),
  cardKind: Schema.Literal("SecretRequestCard"),
  runtimeId: Schema.String,
  providerLabel: Schema.String,
  secretEnvVar: Schema.String,
  requestId: Schema.optional(Schema.String),
  submitEndpoint: Schema.String,
  delivery: Schema.Literal("memory"),
  reason: Schema.String,
  docsUrl: Schema.optional(Schema.String),
  supportsOnePasswordRef: Schema.Boolean,
  onePasswordPlaceholder: Schema.String,
  fields: Schema.Array(SecretRequestField)
})
export type ModelEndpointSecretRequestDescriptor = typeof ModelEndpointSecretRequestDescriptor.Type

export const AttachModelEndpointResponse = Schema.Struct({
  ok: Schema.Boolean,
  preset: ModelEndpointPresetId,
  providerLabel: Schema.String,
  baseUrl: Schema.String,
  modelId: Schema.String,
  runtime: AgentRuntimeRecord,
  requiresAuth: Schema.Boolean,
  secretRequest: Schema.NullOr(ModelEndpointSecretRequestDescriptor),
  summary: Schema.String
})
export type AttachModelEndpointResponse = typeof AttachModelEndpointResponse.Type

export const makeModelEndpointSecretRequestDescriptor = (opts: {
  readonly runtimeId: string
  readonly providerLabel: string
  readonly secretEnvVar: string
  readonly modelId: string
  readonly requestId?: string | undefined
  readonly sessionId?: string | undefined
  readonly docsUrl?: string | undefined
}): ModelEndpointSecretRequestDescriptor => ({
  kind: "secret_request",
  cardKind: "SecretRequestCard",
  runtimeId: opts.runtimeId,
  providerLabel: opts.providerLabel,
  secretEnvVar: opts.secretEnvVar,
  ...(opts.requestId ? { requestId: opts.requestId } : {}),
  submitEndpoint:
    opts.sessionId && opts.requestId
      ? `/api/secrets/session/${encodeURIComponent(opts.sessionId)}/requests/${encodeURIComponent(opts.requestId)}/answer`
      : `/api/provider-accounts`,
  delivery: "memory",
  reason: `Provide ${opts.secretEnvVar} to authenticate ${opts.providerLabel} (${opts.modelId}). Your credential is encrypted in the vault or held ephemerally in memory and never echoed in transcripts.`,
  ...(opts.docsUrl ? { docsUrl: opts.docsUrl } : {}),
  supportsOnePasswordRef: true,
  onePasswordPlaceholder: ONE_PASSWORD_PLACEHOLDER,
  fields: [
    {
      name: opts.secretEnvVar,
      label: `${opts.providerLabel} API Key`,
      placeholder: ONE_PASSWORD_PLACEHOLDER,
      secret: true
    }
  ]
})

export const AcpRegistryDiffAgentSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  description: Schema.String
})
export type AcpRegistryDiffAgentSummary = typeof AcpRegistryDiffAgentSummary.Type

export const AcpRegistryVersionUpdate = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  previousVersion: Schema.String,
  nextVersion: Schema.String
})
export type AcpRegistryVersionUpdate = typeof AcpRegistryVersionUpdate.Type

export const AcpRegistryWhatsNewResult = Schema.Struct({
  addedAgents: Schema.Array(AcpRegistryDiffAgentSummary),
  updatedVersions: Schema.Array(AcpRegistryVersionUpdate),
  removedAgents: Schema.Array(AcpRegistryDiffAgentSummary),
  totalCount: Schema.Number,
  checkedAtMs: Schema.Number,
  upToDate: Schema.Boolean,
  baselineDigest: Schema.String,
  latestDigest: Schema.String,
  source: Schema.Literals(["cdn", "snapshot", "candidate"]),
  summary: Schema.String
})
export type AcpRegistryWhatsNewResult = typeof AcpRegistryWhatsNewResult.Type

export type { ProviderKindType, ProviderPermissionMode }
