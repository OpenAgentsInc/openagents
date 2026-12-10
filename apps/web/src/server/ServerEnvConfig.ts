// Firm reason: 6 (Typed Effect v4 Config & Config.Redacted env configuration for source control, OAuth connectors, and Slack server services #14523).
import { Config, ConfigProvider, Effect, Option, Redacted } from "effect"

const optString = (name: string): Config.Config<Option.Option<string>> =>
  Config.option(Config.String(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (v) => {
        const t = v.trim()
        return t.length > 0 ? Option.some(t) : Option.none()
      })
    )
  )

const optRedacted = (name: string): Config.Config<Option.Option<Redacted.Redacted<string>>> =>
  Config.option(Config.Redacted(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (r) => {
        const t = Redacted.value(r).trim()
        return t.length > 0 ? Option.some(Redacted.make(t)) : Option.none()
      })
    )
  )

const firstString = (names: ReadonlyArray<string>): Config.Config<Option.Option<string>> =>
  Config.all(names.map(optString)).pipe(
    Config.map((opts) => {
      for (const o of opts) {
        if (Option.isSome(o)) return o
      }
      return Option.none()
    })
  )

const firstRedacted = (
  names: ReadonlyArray<string>
): Config.Config<Option.Option<Redacted.Redacted<string>>> =>
  Config.all(names.map(optRedacted)).pipe(
    Config.map((opts) => {
      for (const o of opts) {
        if (Option.isSome(o)) return o
      }
      return Option.none()
    })
  )

const positiveIntWithDefault = (name: string, fallback: number): Config.Config<number> =>
  Config.Int(name).pipe(
    Config.orElse(() => Config.succeed(fallback)),
    Config.map((n) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback))
  )

const boolWithDefault = (name: string, fallback: boolean): Config.Config<boolean> =>
  Config.Boolean(name).pipe(Config.orElse(() => Config.succeed(fallback)))

const flagEqualsOne = (name: string): Config.Config<boolean> =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Config.map((v) => v === "1")
  )

const toEnvRecord = (
  env?: Readonly<Record<string, string | undefined>>
): Record<string, string> => {
  const source = env ?? process.env
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(source)) {
    if (typeof v === "string") out[k] = v
  }
  return out
}

export const parseServerEnvConfigEffect = <A>(
  config: Config.Config<A>,
  env?: Readonly<Record<string, string | undefined>>
): Effect.Effect<A> =>
  config.parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) })).pipe(Effect.orDie)

/**
 * Single sync boundary helper for truly synchronous callers that cannot yet yield
 * inside an Effect program (#14582). Effect callers should use the `*Effect`
 * accessors or `parseServerEnvConfigEffect` directly.
 */
const parseServerEnvConfigSync = <A>(
  config: Config.Config<A>,
  env?: Readonly<Record<string, string | undefined>>
): A => Effect.runSync(parseServerEnvConfigEffect(config, env))

export const buildChildProcessEnv = (
  overrides?: Readonly<Record<string, string | undefined>>,
  env: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv => ({
  ...env,
  ...overrides
})

// ---------------------------------------------------------------------------
// Source Control & Issue Tracker Env Config
// ---------------------------------------------------------------------------

export interface SourceControlEnvConfig {
  readonly githubToken: Option.Option<Redacted.Redacted<string>>
  readonly gitlabToken: Option.Option<Redacted.Redacted<string>>
  readonly gitlabHost: string
  readonly gitlabWebhookSecret: Option.Option<Redacted.Redacted<string>>
  readonly linearApiKey: Option.Option<Redacted.Redacted<string>>
  readonly linearTeamKey: string
  readonly jiraApiToken: Option.Option<Redacted.Redacted<string>>
  readonly jiraEmail: Option.Option<string>
  readonly jiraSite: Option.Option<string>
  readonly jiraProjectKey: string
}

export const sourceControlEnvConfig: Config.Config<SourceControlEnvConfig> = Config.all({
  githubToken: firstRedacted(["GITHUB_TOKEN", "GH_TOKEN"]),
  gitlabToken: firstRedacted(["GITLAB_TOKEN", "OA_GITLAB_TOKEN"]),
  gitlabHost: optString("GITLAB_HOST").pipe(Config.map((o) => Option.getOrElse(o, () => "gitlab.com"))),
  gitlabWebhookSecret: firstRedacted(["OA_GITLAB_WEBHOOK_SECRET", "GITLAB_WEBHOOK_SECRET"]),
  linearApiKey: firstRedacted(["LINEAR_API_KEY", "OA_LINEAR_API_KEY"]),
  linearTeamKey: optString("LINEAR_TEAM_KEY").pipe(Config.map((o) => Option.getOrElse(o, () => ""))),
  jiraApiToken: firstRedacted(["JIRA_API_TOKEN", "OA_JIRA_API_TOKEN"]),
  jiraEmail: firstString(["JIRA_EMAIL", "OA_JIRA_EMAIL"]),
  jiraSite: firstString(["JIRA_SITE", "OA_JIRA_SITE"]),
  jiraProjectKey: optString("JIRA_PROJECT_KEY").pipe(Config.map((o) => Option.getOrElse(o, () => "")))
})

export const loadSourceControlEnvConfigEffect = (
  env?: NodeJS.ProcessEnv
): Effect.Effect<SourceControlEnvConfig> =>
  parseServerEnvConfigEffect(sourceControlEnvConfig, env)

export const loadSourceControlEnvConfig = (
  env?: NodeJS.ProcessEnv
): SourceControlEnvConfig => parseServerEnvConfigSync(sourceControlEnvConfig, env)

// ---------------------------------------------------------------------------
// Scoped OAuth Connector Env Config
// ---------------------------------------------------------------------------

export interface OAuthConnectorCredentialsConfig {
  readonly clientId: Option.Option<string>
  readonly clientSecret: Option.Option<Redacted.Redacted<string>>
}

export const makeOAuthConnectorEnvConfig = (
  provider: string
): Config.Config<OAuthConnectorCredentialsConfig> => {
  const upper = provider.toUpperCase().replace(/[^A-Z0-9]+/g, "_")
  const idKeys =
    provider === "google_drive" || provider === "google_workspace" || provider === "google_docs" || provider === "google"
      ? ["OA_OAUTH_GOOGLE_CLIENT_ID", "OA_CONSUMER_OAUTH_GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_ID"]
      : provider === "dropbox"
        ? ["OA_OAUTH_DROPBOX_CLIENT_ID", "OA_CONSUMER_OAUTH_DROPBOX_CLIENT_ID", "DROPBOX_APP_KEY"]
        : [`OA_OAUTH_${upper}_CLIENT_ID`, `OA_CONSUMER_OAUTH_${upper}_CLIENT_ID`]
  const secretKeys =
    provider === "google_drive" || provider === "google_workspace" || provider === "google_docs" || provider === "google"
      ? [
          "OA_OAUTH_GOOGLE_CLIENT_SECRET",
          "OA_CONSUMER_OAUTH_GOOGLE_CLIENT_SECRET",
          "GOOGLE_CLIENT_SECRET"
        ]
      : provider === "dropbox"
        ? [
            "OA_OAUTH_DROPBOX_CLIENT_SECRET",
            "OA_CONSUMER_OAUTH_DROPBOX_CLIENT_SECRET",
            "DROPBOX_APP_SECRET"
          ]
        : [`OA_OAUTH_${upper}_CLIENT_SECRET`, `OA_CONSUMER_OAUTH_${upper}_CLIENT_SECRET`]
  return Config.all({
    clientId: firstString(idKeys),
    clientSecret: firstRedacted(secretKeys)
  })
}

export const loadOAuthConnectorEnvConfigEffect = (
  provider: string,
  env?: NodeJS.ProcessEnv
): Effect.Effect<OAuthConnectorCredentialsConfig> =>
  parseServerEnvConfigEffect(makeOAuthConnectorEnvConfig(provider), env)

export const loadOAuthConnectorEnvConfig = (
  provider: string,
  env?: NodeJS.ProcessEnv
): OAuthConnectorCredentialsConfig =>
  parseServerEnvConfigSync(makeOAuthConnectorEnvConfig(provider), env)

// ---------------------------------------------------------------------------
// Slack Agent Env Config
// ---------------------------------------------------------------------------

export interface SlackAgentEnvConfig {
  readonly cursorSecret: Redacted.Redacted<string>
  readonly botToken: Option.Option<Redacted.Redacted<string>>
  readonly appToken: Option.Option<Redacted.Redacted<string>>
  readonly signingSecret: Option.Option<Redacted.Redacted<string>>
  readonly clientId: Option.Option<string>
  readonly clientSecret: Option.Option<Redacted.Redacted<string>>
}

export const slackAgentEnvConfig: Config.Config<SlackAgentEnvConfig> = Config.all({
  cursorSecret: optRedacted("OA_SESSION_SECRET").pipe(
    Config.map((o) => Option.getOrElse(o, () => Redacted.make("oa-slack-cursor-secret")))
  ),
  botToken: firstRedacted(["OA_SLACK_BOT_TOKEN", "SLACK_BOT_TOKEN"]),
  appToken: firstRedacted(["OA_SLACK_APP_TOKEN", "SLACK_APP_TOKEN"]),
  signingSecret: firstRedacted(["OA_SLACK_SIGNING_SECRET", "SLACK_SIGNING_SECRET"]),
  clientId: firstString(["OA_SLACK_CLIENT_ID", "SLACK_CLIENT_ID"]),
  clientSecret: firstRedacted(["OA_SLACK_CLIENT_SECRET", "SLACK_CLIENT_SECRET"])
})

export const loadSlackAgentEnvConfigEffect = (
  env?: NodeJS.ProcessEnv
): Effect.Effect<SlackAgentEnvConfig> =>
  parseServerEnvConfigEffect(slackAgentEnvConfig, env)

export const loadSlackAgentEnvConfig = (
  env?: NodeJS.ProcessEnv
): SlackAgentEnvConfig => parseServerEnvConfigSync(slackAgentEnvConfig, env)

// ---------------------------------------------------------------------------
// Workspace Function Env Config (#14544)
// ---------------------------------------------------------------------------

export interface WorkspaceFunctionEnvConfig {
  readonly path: string
}

export const workspaceFunctionEnvConfig: Config.Config<WorkspaceFunctionEnvConfig> = Config.all({
  path: Config.String("PATH").pipe(Config.withDefault("/usr/local/bin:/usr/bin:/bin"))
})

export const loadWorkspaceFunctionEnvConfigEffect = (
  env?: Readonly<Record<string, string | undefined>>
): Effect.Effect<WorkspaceFunctionEnvConfig> =>
  parseServerEnvConfigEffect(workspaceFunctionEnvConfig, env)

export const loadWorkspaceFunctionEnvConfig = (
  env?: Readonly<Record<string, string | undefined>>
): WorkspaceFunctionEnvConfig => parseServerEnvConfigSync(workspaceFunctionEnvConfig, env)

// ---------------------------------------------------------------------------
// Interaction Delivery Env Config (#14544)
// ---------------------------------------------------------------------------

export interface InteractionDeliveryEnvConfig {
  readonly replySecret: Option.Option<Redacted.Redacted<string>>
  readonly publicOrigin: Option.Option<string>
  readonly resendApiKey: Option.Option<Redacted.Redacted<string>>
  readonly resendApiUrl: Option.Option<string>
  readonly teamEmailFrom: Option.Option<string>
  readonly slackWebhookUrl: Option.Option<Redacted.Redacted<string>>
  readonly slackBotToken: Option.Option<Redacted.Redacted<string>>
}

export const interactionDeliveryEnvConfig: Config.Config<InteractionDeliveryEnvConfig> = Config.all({
  replySecret: firstRedacted([
    "OA_INTERACTION_REPLY_SECRET",
    "OA_SYNC_JWT_SECRET",
    "SESSION_SECRET"
  ]),
  publicOrigin: optString("OA_PUBLIC_ORIGIN"),
  resendApiKey: firstRedacted(["RESEND_API_KEY", "OA_RESEND_API_KEY"]),
  resendApiUrl: optString("OA_RESEND_API_URL"),
  teamEmailFrom: optString("OA_TEAM_EMAIL_FROM"),
  slackWebhookUrl: firstRedacted(["OA_SLACK_ASK_WEBHOOK_URL", "SLACK_WEBHOOK_URL"]),
  slackBotToken: optRedacted("SLACK_BOT_TOKEN")
})

export const loadInteractionDeliveryEnvConfigEffect = (
  env?: Readonly<Record<string, string | undefined>>
): Effect.Effect<InteractionDeliveryEnvConfig> =>
  parseServerEnvConfigEffect(interactionDeliveryEnvConfig, env)

export const loadInteractionDeliveryEnvConfig = (
  env?: Readonly<Record<string, string | undefined>>
): InteractionDeliveryEnvConfig => parseServerEnvConfigSync(interactionDeliveryEnvConfig, env)

// ---------------------------------------------------------------------------
// Hosted Control-Plane Seams Env Config (#14544)
// ---------------------------------------------------------------------------

export interface HostedSeamsEnvConfig {
  readonly oidcIssuerUrl: Option.Option<string>
  readonly authMode: Option.Option<string>
  readonly sandboxBridgeUrl: Option.Option<string>
  readonly sandboxMode: Option.Option<string>
  readonly defaultRepos: ReadonlyArray<string>
  readonly maxConcurrentSessionsPerAccount: number
  readonly maxRequestsPerMinute: number
  readonly maxSandboxTurnTimeoutMs: number
  readonly publicOrigin: string
  readonly docsOrigin: Option.Option<string>
  readonly brandName: string
  readonly sarahMaxVoiceTokensPerHour: number
  readonly sarahAiGatewayApiKey: Option.Option<Redacted.Redacted<string>>
  readonly sarahDirectGeminiApiKey: Option.Option<Redacted.Redacted<string>>
  readonly sarahVercelOidcToken: Option.Option<Redacted.Redacted<string>>
  readonly sarahStripeSecretKey: Option.Option<Redacted.Redacted<string>>
  readonly sarahResendApiKey: Option.Option<Redacted.Redacted<string>>
  readonly sarahRealtimeModel: string
  readonly sarahTextModel: string
  readonly sarahDirectTextModel: string
  readonly sarahFounderEmail: string
  readonly sarahFromEmail: string
  readonly sarahCloudGpuUrl: Option.Option<string>
  readonly sarahCloudGpuToken: Option.Option<Redacted.Redacted<string>>
  readonly sarahPrivateAllowedEmails: string
}

export const hostedSeamsEnvConfig: Config.Config<HostedSeamsEnvConfig> = Config.all({
  oidcIssuerUrl: optString("OA_OIDC_ISSUER_URL"),
  authMode: optString("OA_AUTH_MODE"),
  sandboxBridgeUrl: optString("OA_SANDBOX_BRIDGE_URL").pipe(
    Config.map((o) =>
      Option.flatMap(o, (u) => {
        const cleaned = u.replace(/\/+$/, "")
        return cleaned.length > 0 ? Option.some(cleaned) : Option.none()
      })
    )
  ),
  sandboxMode: optString("OA_SANDBOX_MODE").pipe(
    Config.map((o) => Option.map(o, (v) => v.toLowerCase()))
  ),
  defaultRepos: optString("OA_DEFAULT_REPOS").pipe(
    Config.map((o) =>
      Option.getOrElse(o, () => "")
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
    )
  ),
  maxConcurrentSessionsPerAccount: positiveIntWithDefault(
    "OA_SELF_HOST_MAX_CONCURRENT_SESSIONS",
    64
  ),
  maxRequestsPerMinute: positiveIntWithDefault("OA_SELF_HOST_MAX_RPM", 600),
  maxSandboxTurnTimeoutMs: positiveIntWithDefault(
    "OA_SELF_HOST_MAX_TURN_TIMEOUT_MS",
    30 * 60_000
  ),
  publicOrigin: optString("OA_PUBLIC_ORIGIN").pipe(
    Config.map((o) => {
      const cleaned = Option.getOrElse(o, () => "http://127.0.0.1:5173").replace(/\/+$/, "")
      return cleaned.length > 0 ? cleaned : "http://127.0.0.1:5173"
    })
  ),
  docsOrigin: optString("OA_DOCS_ORIGIN").pipe(
    Config.map((o) => Option.map(o, (u) => u.replace(/\/+$/, "")))
  ),
  brandName: optString("OA_BRAND_NAME").pipe(
    Config.map((o) => Option.getOrElse(o, () => "OpenAgents"))
  ),
  sarahMaxVoiceTokensPerHour: positiveIntWithDefault("OA_SARAH_MAX_VOICE_TOKENS_PER_HOUR", 120),
  sarahAiGatewayApiKey: optRedacted("AI_GATEWAY_API_KEY"),
  sarahDirectGeminiApiKey: firstRedacted([
    "SARAH_GEMINI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY"
  ]),
  sarahVercelOidcToken: optRedacted("VERCEL_OIDC_TOKEN"),
  sarahStripeSecretKey: firstRedacted(["SARAH_STRIPE_SECRET_KEY", "STRIPE_SECRET_KEY"]),
  sarahResendApiKey: firstRedacted(["SARAH_RESEND_API_KEY", "RESEND_API_KEY"]),
  sarahRealtimeModel: optString("OA_SARAH_REALTIME_MODEL").pipe(
    Config.map((o) => Option.getOrElse(o, () => "google/gemini-3.8-live"))
  ),
  sarahTextModel: optString("OA_SARAH_TEXT_MODEL").pipe(
    Config.map((o) => Option.getOrElse(o, () => "google/gemini-4-neon-fast"))
  ),
  sarahDirectTextModel: optString("OA_SARAH_DIRECT_TEXT_MODEL").pipe(
    Config.map((o) => Option.getOrElse(o, () => "gemini-2.5-flash"))
  ),
  sarahFounderEmail: optString("SARAH_FOUNDER_EMAIL").pipe(
    Config.map((o) => Option.getOrElse(o, () => "chris@openagents.com"))
  ),
  sarahFromEmail: optString("SARAH_FROM_EMAIL").pipe(
    Config.map((o) => Option.getOrElse(o, () => "Sarah at OpenAgents <sarah@openagents.com>"))
  ),
  sarahCloudGpuUrl: optString("SARAH_CLOUD_GPU_URL").pipe(
    Config.map((o) => Option.map(o, (u) => u.replace(/\/+$/, "")))
  ),
  sarahCloudGpuToken: optRedacted("SARAH_CLOUD_GPU_TOKEN"),
  sarahPrivateAllowedEmails: optString("SARAH_PRIVATE_ALLOWED_EMAILS").pipe(
    Config.map((o) => Option.getOrElse(o, () => "chris@openagents.com"))
  )
})

export const loadHostedSeamsEnvConfigEffect = (
  env?: Readonly<Record<string, string | undefined>>
): Effect.Effect<HostedSeamsEnvConfig> =>
  parseServerEnvConfigEffect(hostedSeamsEnvConfig, env)

export const loadHostedSeamsEnvConfig = (
  env?: Readonly<Record<string, string | undefined>>
): HostedSeamsEnvConfig => parseServerEnvConfigSync(hostedSeamsEnvConfig, env)

// ---------------------------------------------------------------------------
// Goal Verifier Env Config (#14544)
// ---------------------------------------------------------------------------

export interface GoalVerifierEnvConfig {
  readonly apiKey: Option.Option<Redacted.Redacted<string>>
  readonly model: Option.Option<string>
  readonly baseUrl: Option.Option<string>
}

export const goalVerifierEnvConfig: Config.Config<GoalVerifierEnvConfig> = Config.all({
  apiKey: firstRedacted(["OA_VERIFIER_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"]),
  model: optString("OA_VERIFIER_MODEL"),
  baseUrl: optString("OA_VERIFIER_BASE_URL")
})

export const loadGoalVerifierEnvConfigEffect = (
  env?: Readonly<Record<string, string | undefined>>
): Effect.Effect<GoalVerifierEnvConfig> =>
  parseServerEnvConfigEffect(goalVerifierEnvConfig, env)

export const loadGoalVerifierEnvConfig = (
  env?: Readonly<Record<string, string | undefined>>
): GoalVerifierEnvConfig => parseServerEnvConfigSync(goalVerifierEnvConfig, env)

// ---------------------------------------------------------------------------
// Sandbox Worker Backend Env Config (#14544)
// ---------------------------------------------------------------------------

export interface WorkerBackendEnvConfig {
  readonly controlPlaneOrigin: Option.Option<string>
  readonly legacyOaWorker: boolean
  readonly sandboxBridgeUrl: Option.Option<string>
  readonly sandboxBridgeToken: Option.Option<Redacted.Redacted<string>>
}

export const workerBackendEnvConfig: Config.Config<WorkerBackendEnvConfig> = Config.all({
  controlPlaneOrigin: optString("OA_CONTROL_PLANE_ORIGIN"),
  legacyOaWorker: flagEqualsOne("OA_LEGACY_OA_WORKER"),
  sandboxBridgeUrl: optString("OA_SANDBOX_BRIDGE_URL"),
  sandboxBridgeToken: optRedacted("OA_SANDBOX_BRIDGE_TOKEN")
})

export const loadWorkerBackendEnvConfigEffect = (
  env?: Readonly<Record<string, string | undefined>>
): Effect.Effect<WorkerBackendEnvConfig> =>
  parseServerEnvConfigEffect(workerBackendEnvConfig, env)

export const loadWorkerBackendEnvConfig = (
  env?: Readonly<Record<string, string | undefined>>
): WorkerBackendEnvConfig => parseServerEnvConfigSync(workerBackendEnvConfig, env)

// ---------------------------------------------------------------------------
// Direct Simple Chat Env Config (#14544)
// ---------------------------------------------------------------------------

export interface DirectSimpleChatEnvConfig {
  readonly directSimpleChatMode: Option.Option<string>
  readonly isVitest: boolean
  readonly geminiApiKey: Option.Option<Redacted.Redacted<string>>
  readonly openRouterApiKey: Option.Option<Redacted.Redacted<string>>
  readonly defaultModel: string
}

export const directSimpleChatEnvConfig: Config.Config<DirectSimpleChatEnvConfig> = Config.all({
  directSimpleChatMode: optString("OA_DIRECT_SIMPLE_CHAT"),
  isVitest: boolWithDefault("VITEST", false),
  geminiApiKey: firstRedacted(["GEMINI_API_KEY", "GOOGLE_API_KEY"]),
  openRouterApiKey: optRedacted("OPENROUTER_API_KEY"),
  defaultModel: optString("OA_DEFAULT_MODEL").pipe(
    Config.map((o) => Option.getOrElse(o, () => "google/gemini-4-neon"))
  )
})

export const loadDirectSimpleChatEnvConfigEffect = (
  env?: Readonly<Record<string, string | undefined>>
): Effect.Effect<DirectSimpleChatEnvConfig> =>
  parseServerEnvConfigEffect(directSimpleChatEnvConfig, env)

export const loadDirectSimpleChatEnvConfig = (
  env?: Readonly<Record<string, string | undefined>>
): DirectSimpleChatEnvConfig => parseServerEnvConfigSync(directSimpleChatEnvConfig, env)

// ---------------------------------------------------------------------------
// MCP Credential Vault Env Config (#14544)
// ---------------------------------------------------------------------------

export interface McpCredentialVaultEnvConfig {
  readonly vaultSecret: Option.Option<Redacted.Redacted<string>>
  readonly keyVersion: Option.Option<string>
  readonly previousSecrets: Option.Option<Redacted.Redacted<string>>
  readonly persistPath: Option.Option<string>
  readonly isProduction: boolean
}

export const mcpCredentialVaultEnvConfig: Config.Config<McpCredentialVaultEnvConfig> = Config.all({
  vaultSecret: firstRedacted(["OA_MCP_VAULT_SECRET", "OA_SESSION_SECRET"]),
  keyVersion: optString("OA_MCP_VAULT_KEY_VERSION"),
  previousSecrets: optRedacted("OA_MCP_VAULT_PREVIOUS_SECRETS"),
  persistPath: optString("OA_MCP_VAULT_PATH"),
  nodeEnv: optString("NODE_ENV"),
  vercelEnv: optString("VERCEL_ENV"),
  kService: optString("K_SERVICE")
}).pipe(
  Config.map((raw): McpCredentialVaultEnvConfig => ({
    vaultSecret: raw.vaultSecret,
    keyVersion: raw.keyVersion,
    previousSecrets: raw.previousSecrets,
    persistPath: raw.persistPath,
    isProduction:
      Option.getOrElse(raw.nodeEnv, () => "").toLowerCase() === "production" ||
      Option.getOrElse(raw.vercelEnv, () => "").toLowerCase() === "production" ||
      Option.isSome(raw.kService)
  }))
)

export const loadMcpCredentialVaultEnvConfigEffect = (
  env?: Readonly<Record<string, string | undefined>>
): Effect.Effect<McpCredentialVaultEnvConfig> =>
  parseServerEnvConfigEffect(mcpCredentialVaultEnvConfig, env)

export const loadMcpCredentialVaultEnvConfig = (
  env?: Readonly<Record<string, string | undefined>>
): McpCredentialVaultEnvConfig => parseServerEnvConfigSync(mcpCredentialVaultEnvConfig, env)

// ---------------------------------------------------------------------------
// Substrate Scheduler Daemon Env Config (#14557)
// ---------------------------------------------------------------------------

export interface SubstrateSchedulerEnvConfig {
  readonly enabled: boolean
  readonly tickIntervalMs: number
  readonly maxBackoffMs: number
  readonly leaseTtlMs: number
  readonly jitterBps: number
  readonly maxConsecutiveFailures: number
  readonly holderId: Option.Option<string>
  readonly leaseKey: string
  readonly fleetProbeEnabled: boolean
  readonly slackSupportBridgeEnabled: boolean
}

export const substrateSchedulerEnvConfig: Config.Config<SubstrateSchedulerEnvConfig> = Config.all({
  enabled: flagEqualsOne("OA_SUBSTRATE_SCHEDULER_ENABLED"),
  tickIntervalMs: positiveIntWithDefault("OA_SUBSTRATE_SCHEDULER_TICK_MS", 15_000),
  maxBackoffMs: positiveIntWithDefault("OA_SUBSTRATE_SCHEDULER_MAX_BACKOFF_MS", 300_000),
  leaseTtlMs: positiveIntWithDefault("OA_SUBSTRATE_SCHEDULER_LEASE_TTL_MS", 45_000),
  jitterBps: Config.Int("OA_SUBSTRATE_SCHEDULER_JITTER_BPS").pipe(
    Config.orElse(() => Config.succeed(500)),
    Config.map((n) => (Number.isFinite(n) && n >= 0 && n <= 2_500 ? Math.floor(n) : 500))
  ),
  maxConsecutiveFailures: positiveIntWithDefault("OA_SUBSTRATE_SCHEDULER_MAX_FAILURES", 5),
  holderId: optString("OA_SUBSTRATE_SCHEDULER_HOLDER_ID"),
  leaseKey: optString("OA_SUBSTRATE_SCHEDULER_LEASE_KEY").pipe(
    Config.map((o) => Option.getOrElse(o, () => "substrate:scheduler:primary"))
  ),
  fleetProbeEnabled: boolWithDefault("OA_SUBSTRATE_SCHEDULER_FLEET_PROBE_ENABLED", true),
  slackSupportBridgeEnabled: boolWithDefault("OA_SUBSTRATE_SCHEDULER_SLACK_BRIDGE_ENABLED", true)
})

export const loadSubstrateSchedulerEnvConfigEffect = (
  env?: Readonly<Record<string, string | undefined>>
): Effect.Effect<SubstrateSchedulerEnvConfig> =>
  parseServerEnvConfigEffect(substrateSchedulerEnvConfig, env)

// ---------------------------------------------------------------------------
// Workspace Browser Live CDP Env Config (#14558)
// ---------------------------------------------------------------------------

export interface WorkspaceBrowserCdpEnvConfig {
  readonly enabled: boolean
  readonly chromeBin: Option.Option<string>
  readonly allowLoopbackHttpsForTest: boolean
  readonly ignoreCertErrorsForTest: boolean
  readonly stepTimeoutMs: number
  readonly waitTimeoutMs: number
}

export const workspaceBrowserCdpEnvConfig: Config.Config<WorkspaceBrowserCdpEnvConfig> = Config.all({
  enabled: boolWithDefault("OA_BROWSER_CDP_ENABLED", true),
  chromeBin: firstString(["OA_BROWSER_CDP_CHROME_BIN", "CHROME_BIN"]),
  allowLoopbackHttpsForTest: flagEqualsOne("OA_BROWSER_CDP_ALLOW_LOOPBACK_HTTPS"),
  ignoreCertErrorsForTest: flagEqualsOne("OA_BROWSER_CDP_IGNORE_CERT_ERRORS"),
  stepTimeoutMs: positiveIntWithDefault("OA_BROWSER_CDP_STEP_TIMEOUT_MS", 15_000),
  waitTimeoutMs: positiveIntWithDefault("OA_BROWSER_CDP_WAIT_TIMEOUT_MS", 10_000)
})

// ---------------------------------------------------------------------------
// Company-Aligned Operators Server Env Config (#14563 Phase O1)
// ---------------------------------------------------------------------------

export interface OperatorServerEnvConfig {
  readonly resendApiKey: Option.Option<Redacted.Redacted<string>>
  readonly resendApiUrl: string
  readonly inboundWebhookSecret: Option.Option<Redacted.Redacted<string>>
  readonly geminiDecisionsApiKey: Option.Option<Redacted.Redacted<string>>
  readonly defaultEmailDomain: string
  readonly defaultAmbientThreshold: number
  readonly criticTimeoutMs: number
}

const clampedNumberWithDefault = (
  name: string,
  fallback: number,
  min: number,
  max: number
): Config.Config<number> =>
  Config.Number(name).pipe(
    Config.orElse(() => Config.succeed(fallback)),
    Config.map((n) => (Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback))
  )

export const operatorServerEnvConfig: Config.Config<OperatorServerEnvConfig> = Config.all({
  resendApiKey: firstRedacted(["RESEND_API_KEY", "OA_RESEND_API_KEY"]),
  resendApiUrl: optString("OA_RESEND_API_URL").pipe(
    Config.map((o) => Option.getOrElse(o, () => "https://api.resend.com/emails"))
  ),
  inboundWebhookSecret: optRedacted("OA_OPERATOR_EMAIL_WEBHOOK_SECRET"),
  geminiDecisionsApiKey: optRedacted("OA_GEMINI_DECISIONS_KEY"),
  defaultEmailDomain: optString("OA_OPERATOR_EMAIL_DOMAIN").pipe(
    Config.map((o) => Option.getOrElse(o, () => "openagents.email"))
  ),
  defaultAmbientThreshold: clampedNumberWithDefault("OA_OPERATOR_AMBIENT_THRESHOLD", 0.78, 0.6, 0.95),
  criticTimeoutMs: positiveIntWithDefault("OA_OPERATOR_CRITIC_TIMEOUT_MS", 1_500)
})

export const loadOperatorServerEnvConfigEffect = (
  env?: Readonly<Record<string, string | undefined>>
): Effect.Effect<OperatorServerEnvConfig> =>
  parseServerEnvConfigEffect(operatorServerEnvConfig, env)
