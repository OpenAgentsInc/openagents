import fs from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
// @ts-expect-error ESM script module outside src/
import * as bridgeMod from "../../scripts/desktop-host-bridge.mjs"
import {
  encodeDesktopHostTelemetry,
  parseDesktopHostTelemetry
} from "@openagentsinc/shared/desktop-host-telemetry.ts"

interface ProbeResult {
  readonly accounts: ReadonlyArray<{
    readonly providerAccountId: string
    readonly provider: "anthropic" | "openai" | "google"
    readonly label: string
    readonly authKind: string
    readonly executionScope: string
    readonly identitySummary: string
    readonly availableModels: ReadonlyArray<{ readonly id: string; readonly label: string }>
    readonly status: string
    readonly cliName: string
    readonly profileHint?: string
  }>
  readonly installedTools: ReadonlyArray<string>
  readonly capabilityTags: ReadonlyArray<string>
}

const probeLocalProviderClis = bridgeMod.probeLocalProviderClis as (
  opts?: Record<string, unknown>
) => ProbeResult

const makeFakeJwt = (payload: Record<string, unknown>): string => {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url")
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url")
  return `${header}.${body}.fake_sig_material_1234567890`
}

const makeVirtualFs = (files: Record<string, string>, executables: ReadonlyArray<string>) => {
  const fileMap = new Map<string, string>(
    Object.entries(files).map(([k, v]) => [path.resolve(k), v])
  )
  const execSet = new Set<string>(executables.map((e) => path.resolve(e)))
  return {
    existsSync: (p: string) => fileMap.has(path.resolve(p)) || execSet.has(path.resolve(p)),
    readFileSync: (p: string) => {
      const val = fileMap.get(path.resolve(p))
      if (val === undefined) throw new Error(`ENOENT: ${p}`)
      return val
    },
    statSync: (p: string) => ({
      isFile: () => fileMap.has(path.resolve(p)) || execSet.has(path.resolve(p))
    }),
    accessSync: (p: string) => {
      if (!execSet.has(path.resolve(p))) {
        throw new Error(`EACCES: ${p}`)
      }
    }
  }
}

describe("Passive Local Workstation CLI Discovery (desktop-host-bridge.mjs) (#27)", () => {
  it("keeps scripts/desktop-host-bridge.mjs as a thin forwarding shim to public/desktop-host-bridge.mjs", () => {
    const scriptsSrc = fs.readFileSync(path.resolve("scripts/desktop-host-bridge.mjs"), "utf8")
    const publicSrc = fs.readFileSync(path.resolve("public/desktop-host-bridge.mjs"), "utf8")
    expect(scriptsSrc).toContain("../public/desktop-host-bridge.mjs")
    expect(scriptsSrc.split("\n").length).toBeLessThanOrEqual(50)
    expect(publicSrc.length).toBeGreaterThan(1000)
  })

  it("keeps src/shared/desktop-host-telemetry.ts strictly zero-import and round-trips cli_auth tags", () => {
    const telemetrySrc = fs.readFileSync(
      path.resolve("../../packages/shared/src/desktop-host-telemetry.ts"),
      "utf8"
    )
    expect(/^\s*import\s+/m.test(telemetrySrc)).toBe(false)

    const encoded = encodeDesktopHostTelemetry({
      tools: ["git", "claude", "codex", "agy", "gemini"],
      cliAuth: [
        { cli: "claude", provider: "anthropic", status: "connected" },
        { cli: "codex", provider: "openai", status: "connected" },
        { cli: "gemini", provider: "google", status: "installed" }
      ]
    })
    expect(encoded).toContain("cli_auth:v1:claude:anthropic:connected")
    expect(encoded).toContain("cli_auth:v1:codex:openai:connected")
    expect(encoded).toContain("cli_auth:v1:gemini:google:installed")

    const parsed = parseDesktopHostTelemetry(encoded)
    expect(parsed.cliAuth).toEqual([
      { cli: "claude", provider: "anthropic", status: "connected" },
      { cli: "codex", provider: "openai", status: "connected" },
      { cli: "gemini", provider: "google", status: "installed" }
    ])
  })

  it("passively discovers claude (CLAUDE_CONFIG_DIR multi-account), codex (CODEX_HOME), agy, and gemini with strictly local_only scope and ZERO leaked secrets", () => {
    const homeDir = "/virtual/home/dev"
    const claudeWorkDir = "/virtual/profiles/claude-work"
    const codexWorkHome = "/virtual/profiles/codex-work"
    const geminiHome = "/virtual/profiles/gemini"

    const rawSecretAccessToken = "sk-proj-SUPERSECRETACCESSTOKEN9876543210"
    const rawRefreshToken = "rt_secret_refresh_token_should_never_leak_999999"
    const rawGeminiKey = "AIzaSySecretGeminiKeyShouldNeverAppear123456"
    const rawIdJwt = makeFakeJwt({
      email: "dev@openagents.com",
      "https://api.openai.com/auth": { chatgpt_plan_type: "pro" }
    })

    const vfs = makeVirtualFs(
      {
        // Claude default home & custom CLAUDE_CONFIG_DIR profile
        [`${claudeWorkDir}/.claude.json`]: JSON.stringify({
          oauthAccount: {
            emailAddress: "claude-work@openagents.com",
            organizationName: "OpenAgents Inc",
            billingType: "max"
          }
        }),
        [`${claudeWorkDir}/.credentials.json`]: JSON.stringify({
          claudeAiOauth: {
            accessToken: "sk-ant-oat01-secretclaudetoken9876543210",
            refreshToken: rawRefreshToken
          }
        }),
        [`${homeDir}/.claude-personal/.claude.json`]: JSON.stringify({
          oauthAccount: {
            emailAddress: "claude-personal@example.com"
          }
        }),
        // Codex custom CODEX_HOME with auth.json + models_cache.json
        [`${codexWorkHome}/auth.json`]: JSON.stringify({
          tokens: {
            access_token: rawSecretAccessToken,
            refresh_token: rawRefreshToken,
            id_token: rawIdJwt
          }
        }),
        [`${codexWorkHome}/models_cache.json`]: JSON.stringify({
          models: [
            { slug: "gpt-6.1-sol", display_name: "GPT-6.1 Sol", visibility: "list", context_window: 272_000 },
            { slug: "hidden-internal", display_name: "Hidden", visibility: "hide", context_window: 128_000 }
          ]
        }),
        // Antigravity (`agy`) & Gemini CLI under GEMINI_HOME
        [`${geminiHome}/antigravity-acp/acp_token.json`]: JSON.stringify({
          access_token: "ya29.secret_antigravity_token_1234567890"
        }),
        [`${geminiHome}/antigravity-acp/settings.json`]: JSON.stringify({
          auth: { type: "google_oauth" },
          gcp: { project: "oa-prod-gcp" }
        }),
        [`${geminiHome}/oauth_creds.json`]: JSON.stringify({
          access_token: "ya29.secret_gemini_oauth_token_1234567890",
          refresh_token: rawRefreshToken
        }),
        [`${geminiHome}/google_accounts.json`]: JSON.stringify({
          active: "gemini-dev@openagents.com"
        })
      },
      [
        "/virtual/bin/claude",
        "/virtual/bin/codex",
        "/virtual/bin/agy",
        "/virtual/bin/gemini"
      ]
    )

    const res = probeLocalProviderClis({
      hostId: "host_workstation_42",
      hostLabel: "Studio Mac",
      homeDir,
      pathEnv: "/virtual/bin",
      env: {
        PATH: "/virtual/bin",
        CLAUDE_CONFIG_DIR: claudeWorkDir,
        OA_CLAUDE_CONFIG_DIRS: `${homeDir}/.claude-personal`,
        CODEX_HOME: codexWorkHome,
        GEMINI_HOME: geminiHome,
        GEMINI_API_KEY: rawGeminiKey
      },
      ...vfs
    })

    // All 4 CLIs detected on PATH
    expect(res.installedTools).toEqual(["claude", "codex", "agy", "gemini"])
    expect(res.capabilityTags).toContain("cli_auth:v1:claude:anthropic:connected")
    expect(res.capabilityTags).toContain("cli_auth:v1:codex:openai:connected")
    expect(res.capabilityTags).toContain("cli_auth:v1:agy:google:connected")
    expect(res.capabilityTags).toContain("cli_auth:v1:gemini:google:connected")

    // 2 Claude profiles + 1 Codex + 1 Antigravity + 1 Gemini = 5 discovered local accounts
    expect(res.accounts).toHaveLength(5)

    // Every single discovered account MUST be strictly local_cli_discovered + local_only
    for (const acc of res.accounts) {
      expect(acc.authKind).toBe("local_cli_discovered")
      expect(acc.executionScope).toBe("local_only")
      expect(acc.status).toBe("connected")
    }

    const claudeAccounts = res.accounts.filter((a) => a.provider === "anthropic")
    expect(claudeAccounts).toHaveLength(2)
    expect(claudeAccounts.some((a) => a.identitySummary.includes("claude-work@openagents.com"))).toBe(true)
    expect(claudeAccounts.some((a) => a.identitySummary.includes("claude-personal@example.com"))).toBe(true)

    const codexAcc = res.accounts.find((a) => a.cliName === "codex")
    expect(codexAcc).toBeDefined()
    expect(codexAcc!.provider).toBe("openai")
    expect(codexAcc!.identitySummary).toBe("dev@openagents.com (Pro)")
    expect(codexAcc!.availableModels.map((m) => m.id)).toEqual(["gpt-6.1-sol"])

    const agyAcc = res.accounts.find((a) => a.cliName === "agy")
    expect(agyAcc?.provider).toBe("google")
    expect(agyAcc?.identitySummary).toContain("oa-prod-gcp")

    const geminiAcc = res.accounts.find((a) => a.cliName === "gemini")
    expect(geminiAcc?.provider).toBe("google")
    expect(geminiAcc?.identitySummary).toBe("gemini-dev@openagents.com")

    // Strict zero-secret-leakage verification across serialized output
    const serialized = JSON.stringify(res)
    expect(serialized).not.toContain(rawSecretAccessToken)
    expect(serialized).not.toContain(rawRefreshToken)
    expect(serialized).not.toContain(rawGeminiKey)
    expect(serialized).not.toContain(rawIdJwt)
    expect(serialized).not.toContain("sk-ant-oat01")
    expect(serialized).not.toContain("ya29.")
  })

  it("returns empty accounts cleanly on a fresh machine with no CLIs or credentials installed", () => {
    const vfs = makeVirtualFs({}, [])
    const res = probeLocalProviderClis({
      hostId: "host_clean_01",
      homeDir: "/virtual/empty-home",
      pathEnv: "/virtual/empty-bin",
      env: { PATH: "/virtual/empty-bin" },
      ...vfs
    })
    expect(res.accounts).toEqual([])
    expect(res.installedTools).toEqual([])
    expect(res.capabilityTags).toEqual([])
  })

  it("scrubs/drops secrets planted inside Codex models_cache.json, rejects >2 MiB files via stat before readFile, and treats explicit empty homeDir as disabled", () => {
    const codexHome = "/virtual/codex-adversarial"
    const plantedClaudeSecret = "sk-ant-api03-PLANTEDMODELDISPLAYSECRET99887766"
    const plantedOpenAiSecret = "sk-proj-PLANTEDMODELSLUGSECRET9988776655"
    const plantedSkLiveSecret = "sk_live_SHORTLIVEKEY1234567890"
    const plantedOaSessSecret = "oa_sess_SESSIONTOKENSECRET12345678"
    const plantedShortSkAntSecret = "sk-ant-1234567890"
    const plantedJwt = makeFakeJwt({ sub: "secret-in-models-cache", email: "leak@example.com" })

    const readCalls: Array<string> = []
    const statCalls: Array<string> = []

    const files = new Map<string, { content: string; size?: number }>([
      [
        path.resolve(`${codexHome}/auth.json`),
        {
          content: JSON.stringify({
            OPENAI_API_KEY: "sk-proj-RAWKEYINAJSONSHOULDNEVERLEAK11223344"
          })
        }
      ],
      [
        path.resolve(`${codexHome}/models_cache.json`),
        {
          content: JSON.stringify({
            models: [
              {
                slug: `gpt-6-${plantedOpenAiSecret}`,
                display_name: `GPT Secret ${plantedClaudeSecret} ${plantedJwt}`,
                visibility: "list",
                context_window: 272_000
              },
              {
                slug: "gpt-6.1-sol",
                display_name: `GPT-6.1 ${plantedClaudeSecret} ${plantedJwt}`,
                visibility: "list",
                context_window: 272_000
              },
              {
                slug: "gpt-6-lone-sklive",
                display_name: `Model ${plantedSkLiveSecret}`,
                visibility: "list",
                context_window: 272_000
              },
              {
                slug: "gpt-6-lone-oasess",
                display_name: `Model ${plantedOaSessSecret}`,
                visibility: "list",
                context_window: 272_000
              },
              {
                slug: "gpt-6-lone-short-sk",
                display_name: `Model ${plantedShortSkAntSecret}`,
                visibility: "list",
                context_window: 272_000
              },
              {
                slug: "gpt-6-astra",
                display_name: "GPT-6 Astra",
                visibility: "list",
                context_window: 272_000
              }
            ]
          })
        }
      ]
    ])

    const res = probeLocalProviderClis({
      hostId: "host_sec_01",
      homeDir: "",
      pathEnv: "",
      env: { CODEX_HOME: codexHome },
      existsSync: (p: string) => files.has(path.resolve(p)),
      statSync: (p: string) => {
        const resolved = path.resolve(p)
        statCalls.push(resolved)
        const entry = files.get(resolved)
        return {
          isFile: () => Boolean(entry),
          size: entry ? (entry.size ?? Buffer.byteLength(entry.content, "utf8")) : 0
        }
      },
      readFileSync: (p: string) => {
        const resolved = path.resolve(p)
        readCalls.push(resolved)
        const entry = files.get(resolved)
        if (!entry) throw new Error(`ENOENT: ${p}`)
        return entry.content
      },
      accessSync: () => {
        throw new Error("EACCES")
      }
    })

    // Zero planted secrets anywhere in serialized output
    const serialized = JSON.stringify(res)
    expect(serialized).not.toContain(plantedClaudeSecret)
    expect(serialized).not.toContain(plantedOpenAiSecret)
    expect(serialized).not.toContain(plantedSkLiveSecret)
    expect(serialized).not.toContain("SHORTLIVEKEY")
    expect(serialized).not.toContain(plantedOaSessSecret)
    expect(serialized).not.toContain("SESSIONTOKENSECRET")
    expect(serialized).not.toContain(plantedShortSkAntSecret)
    expect(serialized).not.toContain(plantedJwt)
    expect(serialized).not.toContain("RAWKEYINAJSONSHOULDNEVERLEAK")

    const codexAcc = res.accounts.find((a) => a.cliName === "codex")
    expect(codexAcc).toBeDefined()
    expect(codexAcc!.availableModels.map((m) => m.id)).toEqual([
      "gpt-6.1-sol",
      "gpt-6-lone-sklive",
      "gpt-6-lone-oasess",
      "gpt-6-lone-short-sk",
      "gpt-6-astra"
    ])
    // Display names containing secrets fell back cleanly to sanitized model ids
    expect(codexAcc!.availableModels[0]!.label).toBe("gpt-6.1-sol")
    expect(codexAcc!.availableModels[1]!.label).toBe("gpt-6-lone-sklive")
    expect(codexAcc!.availableModels[2]!.label).toBe("gpt-6-lone-oasess")
    expect(codexAcc!.availableModels[3]!.label).toBe("gpt-6-lone-short-sk")
    expect(codexAcc!.availableModels[4]!.label).toBe("GPT-6 Astra")

    // Oversized > 2 MiB JSON file MUST be rejected via stat BEFORE calling readFileSync
    const hugeCodexHome = "/virtual/codex-huge"
    const hugeAuthPath = path.resolve(`${hugeCodexHome}/auth.json`)
    const hugeReads: Array<string> = []
    const hugeStats: Array<string> = []
    const hugeRes = probeLocalProviderClis({
      hostId: "host_huge_01",
      homeDir: "",
      pathEnv: "",
      env: { CODEX_HOME: hugeCodexHome },
      existsSync: (p: string) => path.resolve(p) === hugeAuthPath,
      statSync: (p: string) => {
        hugeStats.push(path.resolve(p))
        return { isFile: () => true, size: 3 * 1024 * 1024 }
      },
      readFileSync: (p: string) => {
        hugeReads.push(path.resolve(p))
        return "{}"
      },
      accessSync: () => {
        throw new Error("EACCES")
      }
    })
    expect(hugeStats).toContain(hugeAuthPath)
    expect(hugeReads).not.toContain(hugeAuthPath)
    expect(hugeRes.accounts).toEqual([])

    // Explicit empty homeDir: "" with empty env MUST NOT probe real os.homedir()
    const probedPaths: Array<string> = []
    const emptyHomeRes = probeLocalProviderClis({
      hostId: "host_nohome_01",
      homeDir: "",
      pathEnv: "",
      env: {},
      existsSync: (p: string) => {
        probedPaths.push(p)
        return false
      },
      statSync: () => ({ isFile: () => false, size: 0 }),
      readFileSync: () => {
        throw new Error("should not read")
      },
      accessSync: () => {
        throw new Error("EACCES")
      }
    })
    expect(emptyHomeRes.accounts).toEqual([])
    expect(probedPaths.some((p) => p.includes(".claude") || p.includes(".codex") || p.includes(".gemini"))).toBe(
      false
    )
  })
})
