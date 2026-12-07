// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
import { createHash } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { classifyProviderUsageLimit, detectAntigravitySoftQuotaStop } from "@openagentsinc/shared/provider-adapter-core.ts"
import { afterEach, describe, expect, it } from "vitest"
import {
  acquireAntigravityRuntimeLease,
  ANTIGRAVITY_AUTO_RESUME_PROMPT,
  AntigravityQuotaCache,
  AutoResumeAfterUsageLimitScheduler,
  buildAntigravitySubprocessEnv,
  extractValidatedAntigravityTier,
  installOrUpdateAntigravityCli,
  isAntigravityVersionSupported,
  openAntigravitySessionWithLazyAuth,
  parseAntigravityUsageJsonOutput,
  pruneUnusedAntigravityVersions,
  readAntigravityUsageQuota,
  releaseAntigravityRuntimeLease,
  resolveAntigravityBinaryPath,
  setDirectoryOwnerWritableRecursive,
  startAntigravityOAuthLogin,
  validateAntigravityArtifactUrl
} from "../src/index.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function buildSimpleTarGz(files: ReadonlyArray<{ readonly name: string; readonly content: string; readonly mode?: number }>): {
  readonly gz: Buffer
  readonly sha512: string
} {
  const blocks: Array<Buffer> = []
  for (const f of files) {
    const data = Buffer.from(f.content, "utf8")
    const hdr = Buffer.alloc(512)
    Buffer.from(f.name, "utf8").copy(hdr, 0, 0, 100)
    const writeOct = (off: number, len: number, val: number) => {
      const s = val.toString(8)
      hdr[off + len - 1] = 0
      for (let i = 0; i < len - 1; i++) {
        const ch = s[s.length - 1 - i]
        hdr[off + len - 2 - i] = ch ? ch.charCodeAt(0) : 0x30
      }
    }
    writeOct(100, 8, f.mode ?? 0o755)
    writeOct(108, 8, 0)
    writeOct(116, 8, 0)
    writeOct(124, 12, data.length)
    writeOct(136, 12, Math.floor(Date.now() / 1000))
    hdr[156] = 0x30
    hdr.write("ustar ", 257, "latin1")
    hdr.write(" \0", 263, "latin1")
    let sum = 0
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : hdr[i]!
    writeOct(148, 8, sum)
    blocks.push(hdr, data)
    const pad = (512 - (data.length % 512)) % 512
    if (pad > 0) blocks.push(Buffer.alloc(pad))
  }
  blocks.push(Buffer.alloc(1024))
  const gz = zlib.gzipSync(Buffer.concat(blocks))
  const sha512 = createHash("sha512").update(gz).digest("hex")
  return { gz, sha512 }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    setDirectoryOwnerWritableRecursive(dir)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Managed Antigravity CLI Installer & PID-Leased GC (#14343)", () => {
  it("enforces artifact URL allowlist and version gate (>= 1.5.1 < 2.0.0, rejecting 1.5.0 and >= 2.0.0, #43087)", () => {
    expect(isAntigravityVersionSupported("1.5.0")).toBe(false)
    expect(isAntigravityVersionSupported("1.5.1")).toBe(true)
    expect(isAntigravityVersionSupported("1.5.9")).toBe(true)
    expect(isAntigravityVersionSupported("1.5.10")).toBe(true)
    expect(isAntigravityVersionSupported("1.5.23")).toBe(true)
    expect(isAntigravityVersionSupported("2.0.0")).toBe(false)
    expect(isAntigravityVersionSupported("2.1.0")).toBe(false)

    expect(() =>
      validateAntigravityArtifactUrl("http://storage.googleapis.com/antigravity-public/antigravity-cli/x.tar.gz")
    ).toThrow(/HTTPS/)
    expect(() =>
      validateAntigravityArtifactUrl("https://evil.example.com/antigravity-public/antigravity-cli/x.tar.gz")
    ).toThrow(/Disallowed/)
    expect(
      validateAntigravityArtifactUrl(
        "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.23/darwin-arm/cli_mac_arm64.tar.gz"
      ).hostname
    ).toBe("storage.googleapis.com")
  })

  it("streams download, verifies SHA-512, unpacks 'antigravity' + 'agy' symlink, applies chmod a-w, rejects tampered archives, and honors PID leases", async () => {
    const runtimesDir = makeTempDir("oa-agy-runtimes-")

    const v22Archive = buildSimpleTarGz([
      { name: "antigravity", content: "#!/bin/sh\necho '1.5.22'\n", mode: 0o755 }
    ])
    const v23Archive = buildSimpleTarGz([
      { name: "antigravity", content: "#!/bin/sh\necho '1.5.23'\n", mode: 0o755 }
    ])
    const v21Archive = buildSimpleTarGz([
      { name: "antigravity", content: "#!/bin/sh\necho '1.5.21'\n", mode: 0o755 }
    ])

    let servedManifest = { version: "1.5.21", path: "/v21.tar.gz", sha512: v21Archive.sha512 }
    const server = http.createServer((req, res) => {
      if (req.url?.endsWith(".json")) {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            version: servedManifest.version,
            url: `http://127.0.0.1:${(server.address() as { port: number }).port}${servedManifest.path}`,
            sha512: servedManifest.sha512
          })
        )
        return
      }
      const payload =
        req.url === "/v21.tar.gz"
          ? v21Archive.gz
          : req.url === "/v22.tar.gz"
            ? v22Archive.gz
            : v23Archive.gz
      res.writeHead(200, {
        "content-type": "application/gzip",
        "content-length": String(payload.length)
      })
      res.end(payload)
    })
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
    const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    try {
      // Install 1.5.21, then hold a live PID lease on 1.5.21!
      const rec21 = await installOrUpdateAntigravityCli({
        runtimesDir,
        manifestBaseUrl: baseUrl,
        skipOriginCheckForTest: true
      })
      expect(rec21.version).toBe("1.5.21")
      expect(path.basename(rec21.binaryPath)).toBe("antigravity")
      expect(fs.existsSync(rec21.agyAliasPath)).toBe(true)

      // Verify chmod a-w read-only enforcement on the managed binary
      if (process.platform !== "win32") {
        const mode = fs.statSync(rec21.binaryPath).mode & 0o777
        expect(mode & 0o222).toBe(0)
      }

      const lease21 = acquireAntigravityRuntimeLease({
        pid: process.pid,
        version: "1.5.21",
        runtimesDir
      })

      // Upgrade to 1.5.22, then 1.5.23 -> 1.5.21 MUST survive GC while leased!
      servedManifest = { version: "1.5.22", path: "/v22.tar.gz", sha512: v22Archive.sha512 }
      await installOrUpdateAntigravityCli({
        runtimesDir,
        manifestBaseUrl: baseUrl,
        skipOriginCheckForTest: true
      })

      servedManifest = { version: "1.5.23", path: "/v23.tar.gz", sha512: v23Archive.sha512 }
      const rec23 = await installOrUpdateAntigravityCli({
        runtimesDir,
        manifestBaseUrl: baseUrl,
        skipOriginCheckForTest: true
      })
      expect(rec23.version).toBe("1.5.23")
      expect(fs.existsSync(path.join(runtimesDir, "1.5.21"))).toBe(true)

      // Refuses accidental downgrade 1.5.23 -> 1.5.22
      servedManifest = { version: "1.5.22", path: "/v22.tar.gz", sha512: v22Archive.sha512 }
      await expect(
        installOrUpdateAntigravityCli({
          runtimesDir,
          manifestBaseUrl: baseUrl,
          skipOriginCheckForTest: true
        })
      ).rejects.toThrow(/downgrade/)

      // Rejects tampered SHA-512 before activating
      servedManifest = { version: "1.5.24", path: "/v23.tar.gz", sha512: "f".repeat(128) }
      await expect(
        installOrUpdateAntigravityCli({
          runtimesDir,
          manifestBaseUrl: baseUrl,
          skipOriginCheckForTest: true
        })
      ).rejects.toThrow(/checksum_mismatch/)
      expect(fs.existsSync(path.join(runtimesDir, "1.5.24"))).toBe(false)

      const resolved = await resolveAntigravityBinaryPath({
        runtimesDir,
        env: { PATH: "" }
      })
      expect(resolved.source).toBe("managed")
      expect(resolved.detectedVersion).toBe("1.5.23")
      expect(resolved.minVersionMet).toBe(true)

      // Release lease on 1.5.21 -> prune removes 1.5.21 while keeping active 1.5.23 + rollback 1.5.22
      releaseAntigravityRuntimeLease(lease21)
      const pruned = pruneUnusedAntigravityVersions({ runtimesDir })
      expect(pruned).toContain("1.5.21")
      expect(fs.existsSync(path.join(runtimesDir, "1.5.23"))).toBe(true)
      expect(fs.existsSync(path.join(runtimesDir, "1.5.22"))).toBe(true)
    } finally {
      server.close()
    }
  })
})

describe("Antigravity Auth Modes, Quota Prober & Soft-Quota Auto-Resume (#14343)", () => {
  it("strips ambient GEMINI_API_KEY in Google OAuth mode while isolating api_key & vertex_adc profiles", () => {
    const profilesRoot = makeTempDir("oa-agy-profiles-")
    const pollutedBaseEnv: NodeJS.ProcessEnv = {
      PATH: "/usr/bin:/bin",
      GEMINI_API_KEY: "stray-shell-key",
      GOOGLE_API_KEY: "stray-google-key",
      AGY_ADC_AUTH: "true",
      CLAUDECODE: "1"
    }

    const oauthEnv = buildAntigravitySubprocessEnv({
      baseEnv: pollutedBaseEnv,
      authMode: "oauth_personal",
      profileMode: "shared",
      profilesRootDir: profilesRoot
    })
    expect(oauthEnv.env["SSH_CONNECTION"]).toBe("1")
    expect(oauthEnv.env["AGY_CLI_DISABLE_AUTO_UPDATE"]).toBe("true")
    expect(oauthEnv.env["GEMINI_API_KEY"]).toBeUndefined()
    expect(oauthEnv.env["GOOGLE_API_KEY"]).toBeUndefined()
    expect(oauthEnv.env["AGY_ADC_AUTH"]).toBeUndefined()
    expect(oauthEnv.env["CLAUDECODE"]).toBeUndefined()
    expect(oauthEnv.isolatedGeminiDir).toBeNull()

    const apiKeyEnv = buildAntigravitySubprocessEnv({
      baseEnv: pollutedBaseEnv,
      authMode: "api_key",
      profileMode: "shared",
      profilesRootDir: profilesRoot,
      apiKey: "oa_lbp_ephemeral",
      geminiBaseUrl: "http://127.0.0.1:4111/local/providers/google"
    })
    expect(apiKeyEnv.env["GEMINI_API_KEY"]).toBe("oa_lbp_ephemeral")
    expect(apiKeyEnv.env["GOOGLE_GEMINI_BASE_URL"]).toBe(
      "http://127.0.0.1:4111/local/providers/google"
    )
    expect(apiKeyEnv.env["AGY_ACP_FORCE_FILE_STORAGE"]).toBe("1")
    expect(apiKeyEnv.isolatedGeminiDir).toBeTruthy()
    const settingsJson = JSON.parse(
      fs.readFileSync(
        path.join(apiKeyEnv.isolatedGeminiDir!, "antigravity-cli", "settings.json"),
        "utf8"
      )
    ) as Record<string, unknown>
    expect(settingsJson["modelProvider"]).toBe("gemini")

    const vertexEnv = buildAntigravitySubprocessEnv({
      baseEnv: pollutedBaseEnv,
      authMode: "vertex_adc",
      profileMode: "isolated",
      profilesRootDir: profilesRoot,
      gcpProject: "my-gcp-proj",
      gcpLocation: "us-central1"
    })
    expect(vertexEnv.env["AGY_ADC_AUTH"]).toBe("true")
    expect(vertexEnv.env["GOOGLE_CLOUD_PROJECT"]).toBe("my-gcp-proj")
    expect(vertexEnv.env["GEMINI_API_KEY"]).toBeUndefined()
  })

  it("handles interactive OAuth URL capture + code paste and lazy -32000 authenticate retry", async () => {
    const tmp = makeTempDir("oa-agy-login-")
    const mockBin = path.join(tmp, "antigravity")
    fs.writeFileSync(
      mockBin,
      `#!/usr/bin/env node
      if (process.argv[2] === "acp" && process.argv[3] === "--login") {
        console.log("Open this URL to sign in: https://accounts.google.com/o/oauth2/v2/auth?client_id=test&state=xyz");
        console.log("Paste authorization code:");
        process.stdin.setEncoding("utf8");
        process.stdin.once("data", (chunk) => {
          if (chunk.trim().includes("4/test-auth-code")) process.exit(0);
          process.exit(2);
        });
      }
      `,
      { mode: 0o755 }
    )

    let openedUrl: string | null = null
    const launchEnv = buildAntigravitySubprocessEnv({
      authMode: "oauth_personal",
      profileMode: "isolated",
      profilesRootDir: tmp
    })
    const login = await startAntigravityOAuthLogin({
      binaryPath: mockBin,
      launchEnv,
      openExternalUrl: (u) => {
        openedUrl = u
      }
    })
    expect(login.authorizeUrl).toContain("https://accounts.google.com/o/oauth2/v2/auth")
    expect(openedUrl).toBe(login.authorizeUrl)
    login.submitAuthCode("http://localhost:8912/callback?code=4/test-auth-code&state=xyz")
    const done = await login.waitForCompletion()
    expect(done.ok).toBe(true)

    // Lazy -32000 retry
    let attempts = 0
    const authedMethods: Array<string> = []
    const sessionId = await openAntigravitySessionWithLazyAuth({
      authMode: "api_key",
      env: { GEMINI_API_KEY: "test-key" },
      openSession: async () => {
        attempts += 1
        if (attempts === 1) {
          const err = new Error("Authentication required") as Error & { code: number }
          err.code = -32000
          throw err
        }
        return "ses_ok_123"
      },
      authenticate: async (methodId) => {
        authedMethods.push(methodId)
      }
    })
    expect(sessionId).toBe("ses_ok_123")
    expect(authedMethods).toEqual(["gemini-api-key"])
  })

  it("parses agy usage --json (5h & weekly), caches for 5m, validates tier URIs, and classifies/schedules soft-quota stops on end_turn", async () => {
    const tmp = makeTempDir("oa-agy-quota-")
    const countFile = path.join(tmp, "invocations.txt")
    fs.writeFileSync(countFile, "0")
    const mockBin = path.join(tmp, "antigravity")
    fs.writeFileSync(
      mockBin,
      `#!/usr/bin/env node
      const fs = require("node:fs");
      const n = Number(fs.readFileSync(${JSON.stringify(countFile)}, "utf8")) + 1;
      fs.writeFileSync(${JSON.stringify(countFile)}, String(n));
      if (process.argv[2] === "usage" && process.argv[3] === "--json") {
        console.log(JSON.stringify({
          status: "SUCCESS",
          command: {
            name: "usage",
            data: {
              groups: [
                {
                  name: "gemini",
                  buckets: [
                    { name: "5h", window: "5h", remaining_fraction: 0.65, reset_time: "2026-12-04T06:00:00Z", disabled: false },
                    { name: "weekly", window: "weekly", remaining_fraction: 0.90, reset_time: "2026-12-09T00:00:00Z", disabled: false }
                  ]
                }
              ]
            }
          }
        }));
      }
      `,
      { mode: 0o755 }
    )

    const oauthEnv = buildAntigravitySubprocessEnv({
      authMode: "oauth_personal",
      profileMode: "shared"
    })
    let fakeNow = 1_000_000
    const cache = new AntigravityQuotaCache({ now: () => fakeNow })

    const b1 = await cache.getOrRefresh(() =>
      readAntigravityUsageQuota({ binaryPath: mockBin, authMode: "oauth_personal", launchEnv: oauthEnv })
    )
    expect(b1.length).toBe(2)
    expect(b1[0]).toMatchObject({
      modelGroup: "gemini",
      window: "5h",
      windowDurationMins: 300,
      usedPercent: 35
    })
    expect(b1[1]).toMatchObject({
      modelGroup: "gemini",
      window: "weekly",
      windowDurationMins: 10080,
      usedPercent: 10
    })

    // Within 5m TTL -> cached without spawning subprocess again
    fakeNow += 120_000
    await cache.getOrRefresh(() =>
      readAntigravityUsageQuota({ binaryPath: mockBin, authMode: "oauth_personal", launchEnv: oauthEnv })
    )
    expect(fs.readFileSync(countFile, "utf8")).toBe("1")

    // Skipped in api_key mode
    const skipped = await readAntigravityUsageQuota({
      binaryPath: mockBin,
      authMode: "api_key",
      launchEnv: oauthEnv
    })
    expect(skipped).toEqual([])
    expect(parseAntigravityUsageJsonOutput("not-json")).toEqual([])

    // Tier URI validation (`*.google.com` / `*.google` only)
    expect(
      extractValidatedAntigravityTier({
        antigravity: { tier: { id: "pro", name: "Google AI Pro", upgradeUri: "https://one.google.com/upgrade" } }
      })
    ).toEqual({ id: "pro", name: "Google AI Pro", upgradeUri: "https://one.google.com/upgrade" })

    expect(
      extractValidatedAntigravityTier({
        antigravity: { tier: { id: "pro", name: "Google AI Pro", upgradeUri: "https://phish.example.com/upgrade" } }
      })?.upgradeUri
    ).toBeNull()

    // Soft-quota exhaustion on normal `stopReason: "end_turn"`
    const softMsg = "⚠️ You have exhausted your quota on this model. Quota resets in 2h 15m."
    const nowMs = 1_700_000_000_000
    const soft = detectAntigravitySoftQuotaStop(softMsg, nowMs)
    expect(soft).not.toBeNull()
    expect(soft?.retryAfterMs).toBe((2 * 60 + 15) * 60_000)
    expect(soft?.resetAtMs).toBe(nowMs + (2 * 60 + 15) * 60_000)

    const classified = classifyProviderUsageLimit({
      provider: "google",
      ending: "end_turn",
      text: softMsg,
      nowMs
    })
    expect(classified).not.toBeNull()
    expect(classified?.code).toBe("usage_limit")
    expect(classified?.resetAtMs).toBe(nowMs + (2 * 60 + 15) * 60_000)

    // Auto-resume scheduler fires continuation prompt at resetsAtMs
    const scheduler = new AutoResumeAfterUsageLimitScheduler()
    let resumedPrompt = ""
    await new Promise<void>((resolve) => {
      scheduler.schedule({
        sessionKey: "ses-1",
        nowMs: 1000,
        resetsAtMs: 1060,
        onResume: (prompt) => {
          resumedPrompt = prompt
          resolve()
        }
      })
    })
    expect(resumedPrompt).toBe(ANTIGRAVITY_AUTO_RESUME_PROMPT)
  })
})
