import { ConfigProvider, Effect, Option, Redacted } from "effect"
import { describe, expect, it } from "vitest"
import { loadApnsPushEnvConfig, loadFcmPushEnvConfig } from "../../confect/shared/notificationsEnvConfig.ts"
import { loadSandboxBridgeConfig } from "../sandbox/bridgeConfig.ts"
import {
  directSimpleChatEnvConfig,
  goalVerifierEnvConfig,
  hostedSeamsEnvConfig,
  interactionDeliveryEnvConfig,
  loadDirectSimpleChatEnvConfig,
  loadGoalVerifierEnvConfig,
  loadHostedSeamsEnvConfig,
  loadInteractionDeliveryEnvConfig,
  loadMcpCredentialVaultEnvConfig,
  loadOAuthConnectorEnvConfig,
  loadSlackAgentEnvConfig,
  loadSourceControlEnvConfig,
  loadWorkerBackendEnvConfig,
  loadWorkspaceFunctionEnvConfig,
  mcpCredentialVaultEnvConfig,
  workerBackendEnvConfig,
  workspaceFunctionEnvConfig
} from "../server/ServerEnvConfig.ts"
import { loadDesktopHostProviderTurnEnvConfig } from "../standalone/desktop-host-bridge/providerTurnEnvConfig.ts"

describe("Effect Config & Config.Redacted env parsers (#14523)", () => {
  it("parses SandboxBridgeConfig defaults, clamps bounds, and redacts secrets", () => {
    const defaults = loadSandboxBridgeConfig({})
    expect(defaults.port).toBe(8787)
    expect(defaults.host).toBe("0.0.0.0")
    expect(defaults.memoryPressurePct).toBe(78)
    expect(Option.isNone(defaults.bridgeToken)).toBe(true)

    const configured = loadSandboxBridgeConfig({
      PORT: "9100",
      OA_SANDBOX_BRIDGE_TOKEN: "super-secret-bridge-token",
      CONVEX_DEPLOY_KEY: "prod:deploy-key-999",
      OA_MEMORY_PRESSURE_PCT: "99",
      OA_MAX_SESSION_DIRS: "1"
    })
    expect(configured.port).toBe(9100)
    expect(configured.memoryPressurePct).toBe(92)
    expect(configured.maxIdleSessionDirs).toBe(2)
    expect(Option.isSome(configured.bridgeToken)).toBe(true)
    const token = Option.getOrThrow(configured.bridgeToken)
    expect(String(token)).not.toContain("super-secret-bridge-token")
    expect(JSON.stringify(configured)).not.toContain("super-secret-bridge-token")
    expect(JSON.stringify(configured)).not.toContain("prod:deploy-key-999")
    expect(Redacted.value(token)).toBe("super-secret-bridge-token")
  })

  it("parses SourceControl, OAuthConnector, and Slack env configs with Redacted masking", () => {
    const sc = loadSourceControlEnvConfig({
      GH_TOKEN: "ghp_secret_abc",
      OA_GITLAB_WEBHOOK_SECRET: "gl_hook_xyz",
      GITLAB_HOST: "git.internal.local"
    })
    expect(sc.gitlabHost).toBe("git.internal.local")
    expect(JSON.stringify(sc)).not.toContain("ghp_secret_abc")
    expect(JSON.stringify(sc)).not.toContain("gl_hook_xyz")
    expect(Redacted.value(Option.getOrThrow(sc.githubToken))).toBe("ghp_secret_abc")

    const oauth = loadOAuthConnectorEnvConfig("google_drive", {
      GOOGLE_CLIENT_ID: "gid-123",
      GOOGLE_CLIENT_SECRET: "gsec-456"
    })
    expect(Option.getOrUndefined(oauth.clientId)).toBe("gid-123")
    expect(JSON.stringify(oauth)).not.toContain("gsec-456")
    expect(Redacted.value(Option.getOrThrow(oauth.clientSecret))).toBe("gsec-456")

    const slack = loadSlackAgentEnvConfig({
      OA_SLACK_BOT_TOKEN: "xoxb-secret-1",
      SLACK_SIGNING_SECRET: "sign-secret-2"
    })
    expect(JSON.stringify(slack)).not.toContain("xoxb-secret-1")
    expect(JSON.stringify(slack)).not.toContain("sign-secret-2")
    expect(Redacted.value(Option.getOrThrow(slack.botToken))).toBe("xoxb-secret-1")
    expect(Redacted.value(Option.getOrThrow(slack.signingSecret))).toBe("sign-secret-2")
  })

  it("injects WorkspaceFunction, InteractionDelivery, HostedSeams, GoalVerifier, WorkerBackend, DirectSimpleChat, and McpCredentialVault configs via ConfigProvider.fromEnv({ env }) with <redacted> secret masking (#14544)", () => {
    const fnDef = loadWorkspaceFunctionEnvConfig({})
    expect(fnDef.path).toBe("/usr/local/bin:/usr/bin:/bin")
    const fnCfg = Effect.runSync(
      workspaceFunctionEnvConfig.parse(ConfigProvider.fromEnv({ env: { PATH: "/custom/bin" } }))
    )
    expect(fnCfg.path).toBe("/custom/bin")

    const ixnDef = loadInteractionDeliveryEnvConfig({})
    expect(Option.isNone(ixnDef.replySecret)).toBe(true)
    const ixnCfg = Effect.runSync(
      interactionDeliveryEnvConfig.parse(
        ConfigProvider.fromEnv({
          env: {
            OA_SYNC_JWT_SECRET: "reply-jwt-secret-111",
            OA_PUBLIC_ORIGIN: "https://app.example.com",
            OA_RESEND_API_KEY: "re_secret_222",
            OA_RESEND_API_URL: "https://resend.internal/emails",
            OA_TEAM_EMAIL_FROM: "Bot <bot@example.com>",
            SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T0/B0/SECRET333",
            SLACK_BOT_TOKEN: "xoxb-secret-444"
          }
        })
      )
    )
    for (const s of [ixnCfg.replySecret, ixnCfg.resendApiKey, ixnCfg.slackWebhookUrl, ixnCfg.slackBotToken]) {
      expect(String(Option.getOrThrow(s))).toBe("<redacted>")
    }
    const ixnJson = JSON.stringify(ixnCfg)
    expect(ixnJson).not.toContain("reply-jwt-secret-111")
    expect(ixnJson).not.toContain("re_secret_222")
    expect(ixnJson).not.toContain("SECRET333")
    expect(ixnJson).not.toContain("xoxb-secret-444")
    expect(ixnJson).toContain("<redacted>")
    expect(Redacted.value(Option.getOrThrow(ixnCfg.replySecret))).toBe("reply-jwt-secret-111")
    expect(Redacted.value(Option.getOrThrow(ixnCfg.resendApiKey))).toBe("re_secret_222")
    expect(Redacted.value(Option.getOrThrow(ixnCfg.slackWebhookUrl))).toBe(
      "https://hooks.slack.com/services/T0/B0/SECRET333"
    )
    expect(Redacted.value(Option.getOrThrow(ixnCfg.slackBotToken))).toBe("xoxb-secret-444")

    const seamsDef = loadHostedSeamsEnvConfig({})
    expect(seamsDef.maxConcurrentSessionsPerAccount).toBe(64)
    expect(seamsDef.maxRequestsPerMinute).toBe(600)
    expect(seamsDef.publicOrigin).toBe("http://127.0.0.1:5173")
    expect(seamsDef.brandName).toBe("OpenAgents")
    expect(seamsDef.sarahMaxVoiceTokensPerHour).toBe(120)

    const seamsCfg = Effect.runSync(
      hostedSeamsEnvConfig.parse(
        ConfigProvider.fromEnv({
          env: {
            OA_OIDC_ISSUER_URL: "https://idp.example.com",
            OA_AUTH_MODE: "required",
            OA_SANDBOX_BRIDGE_URL: "https://bridge.example.com/",
            OA_SANDBOX_MODE: "DOCKER",
            OA_DEFAULT_REPOS: "org/a, org/b",
            OA_SELF_HOST_MAX_CONCURRENT_SESSIONS: "12",
            OA_SELF_HOST_MAX_RPM: "invalid",
            AI_GATEWAY_API_KEY: "aigw-secret-555",
            SARAH_GEMINI_API_KEY: "sarah-gem-secret-666",
            VERCEL_OIDC_TOKEN: "vercel-oidc-secret-777",
            STRIPE_SECRET_KEY: "sk_live_secret_888",
            RESEND_API_KEY: "re_sarah_secret_999"
          }
        })
      )
    )
    expect(Option.getOrUndefined(seamsCfg.sandboxBridgeUrl)).toBe("https://bridge.example.com")
    expect(Option.getOrUndefined(seamsCfg.sandboxMode)).toBe("docker")
    expect(seamsCfg.defaultRepos).toEqual(["org/a", "org/b"])
    expect(seamsCfg.maxConcurrentSessionsPerAccount).toBe(12)
    expect(seamsCfg.maxRequestsPerMinute).toBe(600)
    for (const s of [
      seamsCfg.sarahAiGatewayApiKey,
      seamsCfg.sarahDirectGeminiApiKey,
      seamsCfg.sarahVercelOidcToken,
      seamsCfg.sarahStripeSecretKey,
      seamsCfg.sarahResendApiKey
    ]) {
      expect(String(Option.getOrThrow(s))).toBe("<redacted>")
    }
    const seamsJson = JSON.stringify(seamsCfg)
    for (const raw of [
      "aigw-secret-555",
      "sarah-gem-secret-666",
      "vercel-oidc-secret-777",
      "sk_live_secret_888",
      "re_sarah_secret_999"
    ]) {
      expect(seamsJson).not.toContain(raw)
    }

    const gvDef = loadGoalVerifierEnvConfig({})
    expect(Option.isNone(gvDef.apiKey)).toBe(true)
    const gvCfg = Effect.runSync(
      goalVerifierEnvConfig.parse(
        ConfigProvider.fromEnv({
          env: {
            GEMINI_API_KEY: "gv-secret-gem-1",
            OA_VERIFIER_MODEL: "gemini-2.5-pro",
            OA_VERIFIER_BASE_URL: "https://verifier.example.com/v1beta"
          }
        })
      )
    )
    expect(String(Option.getOrThrow(gvCfg.apiKey))).toBe("<redacted>")
    expect(JSON.stringify(gvCfg)).not.toContain("gv-secret-gem-1")
    expect(Redacted.value(Option.getOrThrow(gvCfg.apiKey))).toBe("gv-secret-gem-1")

    const wbDef = loadWorkerBackendEnvConfig({})
    expect(wbDef.legacyOaWorker).toBe(false)
    const wbCfg = Effect.runSync(
      workerBackendEnvConfig.parse(
        ConfigProvider.fromEnv({
          env: {
            OA_CONTROL_PLANE_ORIGIN: "https://cp.example.com",
            OA_LEGACY_OA_WORKER: "1",
            OA_SANDBOX_BRIDGE_URL: "https://sb.example.com",
            OA_SANDBOX_BRIDGE_TOKEN: "wb-secret-tok-1"
          }
        })
      )
    )
    expect(wbCfg.legacyOaWorker).toBe(true)
    expect(String(Option.getOrThrow(wbCfg.sandboxBridgeToken))).toBe("<redacted>")
    expect(JSON.stringify(wbCfg)).not.toContain("wb-secret-tok-1")

    const dscDef = loadDirectSimpleChatEnvConfig({})
    expect(dscDef.isVitest).toBe(false)
    expect(dscDef.defaultModel).toBe("google/gemini-4-neon")
    const dscCfg = Effect.runSync(
      directSimpleChatEnvConfig.parse(
        ConfigProvider.fromEnv({
          env: {
            OA_DIRECT_SIMPLE_CHAT: "1",
            VITEST: "true",
            GOOGLE_API_KEY: "dsc-gem-secret-1",
            OPENROUTER_API_KEY: "dsc-or-secret-2",
            OA_DEFAULT_MODEL: "google/gemini-3-flash"
          }
        })
      )
    )
    expect(dscCfg.isVitest).toBe(true)
    expect(dscCfg.defaultModel).toBe("google/gemini-3-flash")
    expect(String(Option.getOrThrow(dscCfg.geminiApiKey))).toBe("<redacted>")
    expect(String(Option.getOrThrow(dscCfg.openRouterApiKey))).toBe("<redacted>")
    expect(JSON.stringify(dscCfg)).not.toContain("dsc-gem-secret-1")
    expect(JSON.stringify(dscCfg)).not.toContain("dsc-or-secret-2")

    const vaultDef = loadMcpCredentialVaultEnvConfig({})
    expect(vaultDef.isProduction).toBe(false)
    const vaultCfg = Effect.runSync(
      mcpCredentialVaultEnvConfig.parse(
        ConfigProvider.fromEnv({
          env: {
            OA_MCP_VAULT_SECRET: "vault-secret-primary",
            OA_MCP_VAULT_PREVIOUS_SECRETS: "v0:vault-secret-old",
            OA_MCP_VAULT_KEY_VERSION: "v2",
            OA_MCP_VAULT_PATH: "/tmp/vault.json",
            NODE_ENV: "production"
          }
        })
      )
    )
    expect(vaultCfg.isProduction).toBe(true)
    expect(String(Option.getOrThrow(vaultCfg.vaultSecret))).toBe("<redacted>")
    expect(String(Option.getOrThrow(vaultCfg.previousSecrets))).toBe("<redacted>")
    expect(JSON.stringify(vaultCfg)).not.toContain("vault-secret-primary")
    expect(JSON.stringify(vaultCfg)).not.toContain("vault-secret-old")
  })

  it("parses Confect APNs/FCM push configs and DesktopHostProviderTurnEnvConfig with <redacted> secret masking (#14544)", () => {
    const apns = loadApnsPushEnvConfig({
      OA_APNS_KEY_ID: "KEY123",
      OA_APNS_TEAM_ID: "TEAM456",
      OA_APNS_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----SECRET_PEM-----END PRIVATE KEY-----",
      OA_APNS_ENVIRONMENT: "sandbox"
    })
    expect(apns.defaultEnvironment).toBe("sandbox")
    expect(String(Option.getOrThrow(apns.privateKeyPem))).toBe("<redacted>")
    expect(JSON.stringify(apns)).not.toContain("SECRET_PEM")
    expect(Redacted.value(Option.getOrThrow(apns.privateKeyPem))).toContain("SECRET_PEM")

    const fcm = loadFcmPushEnvConfig({
      OA_FCM_PROJECT_ID: "proj-1",
      OA_FCM_ACCESS_TOKEN: "fcm-oauth-secret-token"
    })
    expect(String(Option.getOrThrow(fcm.accessToken))).toBe("<redacted>")
    expect(JSON.stringify(fcm)).not.toContain("fcm-oauth-secret-token")
    expect(Redacted.value(Option.getOrThrow(fcm.accessToken))).toBe("fcm-oauth-secret-token")

    const ptDef = loadDesktopHostProviderTurnEnvConfig({})
    expect(ptDef.claudeBin).toBe("claude")
    expect(ptDef.codexBin).toBe("codex")
    expect(ptDef.geminiBin).toBe("gemini")
    expect(ptDef.antigravityBin).toBe("agy")
    expect(ptDef.acpBin).toBe("")
    const ptCustom = loadDesktopHostProviderTurnEnvConfig({
      OA_WORKER_BIN: "/opt/oa-worker",
      OA_CLAUDE_BIN: "/opt/claude",
      OA_CODEX_BIN: "/opt/codex",
      OA_GEMINI_BIN: "/opt/gemini",
      OA_ANTIGRAVITY_BIN: "/opt/agy",
      OA_ACP_BIN: "/opt/acp"
    })
    expect(ptCustom).toEqual({
      workerBin: "/opt/oa-worker",
      claudeBin: "/opt/claude",
      codexBin: "/opt/codex",
      geminiBin: "/opt/gemini",
      antigravityBin: "/opt/agy",
      acpBin: "/opt/acp"
    })
  })
})
