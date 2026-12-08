import { Option, Redacted } from "effect"
import { describe, expect, it } from "vitest"
import { loadSandboxBridgeConfig } from "../sandbox/bridgeConfig.ts"
import {
  loadOAuthConnectorEnvConfig,
  loadSlackAgentEnvConfig,
  loadSourceControlEnvConfig
} from "../server/ServerEnvConfig.ts"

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
})
