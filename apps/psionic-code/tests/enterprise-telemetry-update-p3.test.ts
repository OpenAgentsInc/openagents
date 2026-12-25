import { execFileSync, spawn, spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import type net from "node:net"
import os from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { compressBinaryArtifact, writeChecksumsManifest } from "../scripts/build-npm.ts"
import {
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { parseCliArgs, runCli } from "../src/cli.ts"
import { McpManager } from "../src/mcp/client.ts"
import {
  applyVerifiedBinaryUpdate,
  checkForUpdate,
  computeBufferSha256,
  runSelfUpdate,
  type ReleaseManifest
} from "../src/modes/updateCli.ts"
import {
  EnterprisePolicyError,
  checkModelAllowed,
  checkVersionConstraints,
  compareSemver,
  evaluateEnterprisePolicyConstraints,
  loadEnterpriseManagedPolicy,
  type EnterpriseManagedPolicy
} from "../src/policy/managedPolicy.ts"
import {
  CostLedger,
  LazyOtlpExporter,
  PromptCacheTracker,
  StartupProfiler,
  formatUsd
} from "../src/telemetry/index.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"
import { PSIONIC_CODE_VERSION } from "../src/version.ts"

const here = path.dirname(fileURLToPath(import.meta.url))
const cliPath = path.resolve(here, "../src/cli.ts")

const tmpDirs: Array<string> = []
function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

function makeSseTurnResponse(
  text: string,
  usage: { prompt_tokens: number; completion_tokens: number; cached_tokens?: number }
): Response {
  const chunk1 = JSON.stringify({
    id: "chatcmpl-p3",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }]
  })
  const chunk2 = JSON.stringify({
    id: "chatcmpl-p3",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    usage: {
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: usage.completion_tokens,
      ...(usage.cached_tokens !== undefined
        ? { prompt_tokens_details: { cached_tokens: usage.cached_tokens } }
        : {})
    }
  })
  const body = `data: ${chunk1}\n\ndata: ${chunk2}\n\ndata: [DONE]\n\n`
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const mockCloudEndpoint: ChatEndpoint = {
  provider: "openagents",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8099/v1",
  model: "openagents/neon"
}

describe("Pillar 1 — 4-Tier Enterprise Managed Policy", () => {
  it("enforces strict first-source-wins precedence: remote > OS MDM > managed files > Windows HKCU", async () => {
    const home = makeTmpDir("psi-policy-home-")
    const managedDir = makeTmpDir("psi-policy-managed-")
    fs.writeFileSync(
      path.join(managedDir, "managed-settings.json"),
      JSON.stringify({ organizationId: "org-files", deniedModels: ["legacy-file-model"] })
    )

    let mdmCalled = false
    let hkcuCalled = false

    // 1. Remote wins over MDM, files, and HKCU (never merges lower tiers)
    const remoteRes = await loadEnterpriseManagedPolicy({
      homeDir: home,
      remotePolicyUrl: "https://policy.example.com/v1/policy",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ organizationId: "org-remote", deniedModels: ["remote-only-deny"] }),
          { status: 200, headers: { etag: '"v1-abc"', "content-type": "application/json" } }
        ),
      readOsMdmPolicy: () => {
        mdmCalled = true
        return { organizationId: "org-mdm", deniedModels: ["mdm-deny"] }
      },
      managedSettingsDir: managedDir,
      readWindowsHkcuPolicy: () => {
        hkcuCalled = true
        return { organizationId: "org-hkcu" }
      },
      disableSystemProbes: true
    })
    expect(remoteRes.ok).toBe(true)
    expect(remoteRes.source).toBe("remote")
    expect(remoteRes.policy?.organizationId).toBe("org-remote")
    expect(remoteRes.policy?.deniedModels).toEqual(["remote-only-deny"])
    expect(mdmCalled).toBe(false)
    expect(hkcuCalled).toBe(false)

    // 2. OS MDM wins over managed files and HKCU
    const mdmRes = await loadEnterpriseManagedPolicy({
      homeDir: home,
      readOsMdmPolicy: () => ({
        organizationId: "org-mdm",
        allowManagedHooksOnly: true
      }),
      managedSettingsDir: managedDir,
      readWindowsHkcuPolicy: () => {
        hkcuCalled = true
        return { organizationId: "org-hkcu" }
      },
      disableSystemProbes: true
    })
    expect(mdmRes.ok).toBe(true)
    expect(mdmRes.source).toBe("os-mdm")
    expect(mdmRes.policy?.organizationId).toBe("org-mdm")
    expect(mdmRes.policy?.allowManagedHooksOnly).toBe(true)
    expect(mdmRes.policy?.deniedModels).toBeUndefined()
    expect(hkcuCalled).toBe(false)

    // 3. Managed settings files (`managed-settings.json` + alphabetical `managed-settings.d/*.json`) win over HKCU
    const dropInDir = path.join(managedDir, "managed-settings.d")
    fs.mkdirSync(dropInDir, { recursive: true })
    fs.writeFileSync(
      path.join(dropInDir, "20-override.json"),
      JSON.stringify({ organizationId: "org-dropin-20", requiredMinimumVersion: "0.1.10" })
    )
    fs.writeFileSync(
      path.join(dropInDir, "10-base.json"),
      JSON.stringify({
        organizationId: "org-dropin-10",
        requiredMinimumVersion: "0.1.5",
        allowManagedPermissionRulesOnly: true
      })
    )
    const filesRes = await loadEnterpriseManagedPolicy({
      homeDir: home,
      managedSettingsDir: managedDir,
      readWindowsHkcuPolicy: () => {
        hkcuCalled = true
        return { organizationId: "org-hkcu" }
      },
      disableSystemProbes: true
    })
    expect(filesRes.ok).toBe(true)
    expect(filesRes.source).toBe("managed-files")
    expect(filesRes.policy?.organizationId).toBe("org-dropin-20")
    expect(filesRes.policy?.requiredMinimumVersion).toBe("0.1.10")
    expect(filesRes.policy?.allowManagedPermissionRulesOnly).toBe(true)
    expect(filesRes.loadedFiles.map((f) => path.basename(f))).toEqual([
      "managed-settings.json",
      "10-base.json",
      "20-override.json"
    ])
    expect(hkcuCalled).toBe(false)

    // 4. Windows HKCU wins when tiers 1..3 are absent
    const emptyManagedDir = makeTmpDir("psi-policy-empty-")
    const hkcuRes = await loadEnterpriseManagedPolicy({
      homeDir: home,
      managedSettingsDir: emptyManagedDir,
      readWindowsHkcuPolicy: () => ({ organizationId: "org-hkcu", disabled: false }),
      disableSystemProbes: true
    })
    expect(hkcuRes.ok).toBe(true)
    expect(hkcuRes.source).toBe("windows-hkcu")
    expect(hkcuRes.policy?.organizationId).toBe("org-hkcu")
  })

  it("supports macOS MDM plutil reader seam", async () => {
    const tmp = makeTmpDir("psi-mdm-plist-")
    const fakePlist = path.join(tmp, "com.openagents.psionic-code.plist")
    fs.writeFileSync(fakePlist, "<plist/>")

    let capturedCmd = ""
    let capturedArgs: ReadonlyArray<string> = []
    const res = await loadEnterpriseManagedPolicy({
      platform: "darwin",
      macOsMdmPlistPath: fakePlist,
      execFileSyncImpl: ((cmd: string, args: ReadonlyArray<string>) => {
        capturedCmd = cmd
        capturedArgs = args
        return JSON.stringify({ organizationId: "org-macos-mdm", allowedProviders: ["openagents"] })
      }) as unknown as typeof execFileSync
    })
    expect(capturedCmd).toBe("plutil")
    expect(capturedArgs).toEqual(["-convert", "json", "-o", "-", fakePlist])
    expect(res.ok).toBe(true)
    expect(res.source).toBe("os-mdm")
    expect(res.policy?.organizationId).toBe("org-macos-mdm")
    expect(res.policy?.allowedProviders).toEqual(["openagents"])
  })

  it("handles ETag / If-None-Match 304 Not Modified disk caching and fail-closed forceRemoteSettingsRefresh", async () => {
    const home = makeTmpDir("psi-etag-home-")
    const cachePath = path.join(home, ".openagents", "psionic-code", "managed-policy-cache.json")
    const seenIfNoneMatch: Array<string | null> = []

    // First fetch: 200 OK with ETag
    const first = await loadEnterpriseManagedPolicy({
      homeDir: home,
      remotePolicyUrl: "https://policy.example.com/org.json",
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers)
        seenIfNoneMatch.push(headers.get("if-none-match"))
        return new Response(
          JSON.stringify({
            organizationId: "acme-corp",
            enforceAvailableModels: ["openagents/neon"]
          }),
          { status: 200, headers: { etag: '"etag-42"', "content-type": "application/json" } }
        )
      },
      disableSystemProbes: true
    })
    expect(first.ok).toBe(true)
    expect(first.etag).toBe('"etag-42"')
    expect(first.fromCache).toBe(false)
    expect(fs.existsSync(cachePath)).toBe(true)

    // Second fetch: sends If-None-Match and handles 304 Not Modified from cache
    const second = await loadEnterpriseManagedPolicy({
      homeDir: home,
      remotePolicyUrl: "https://policy.example.com/org.json",
      fetchImpl: async (_url, init) => {
        const headers = new Headers(init?.headers)
        seenIfNoneMatch.push(headers.get("if-none-match"))
        return new Response(null, { status: 304, headers: { etag: '"etag-42"' } })
      },
      disableSystemProbes: true
    })
    expect(seenIfNoneMatch).toEqual([null, '"etag-42"'])
    expect(second.ok).toBe(true)
    expect(second.source).toBe("remote")
    expect(second.fromCache).toBe(true)
    expect(second.notModified).toBe(true)
    expect(second.policy?.organizationId).toBe("acme-corp")

    // Third fetch: forceRemoteSettingsRefresh=true fails closed on remote error (never falls back to cache or lower tiers!)
    const failClosed = await loadEnterpriseManagedPolicy({
      homeDir: home,
      remotePolicyUrl: "https://policy.example.com/org.json",
      forceRemoteSettingsRefresh: true,
      fetchImpl: async () => new Response("Internal Server Error", { status: 500 }),
      readOsMdmPolicy: () => ({ organizationId: "should-never-fallback" }),
      disableSystemProbes: true
    })
    expect(failClosed.ok).toBe(false)
    expect(failClosed.blocked).toBe(true)
    expect(failClosed.source).toBe("remote")
    expect(failClosed.error).toContain("forceRemoteSettingsRefresh=true")
  })

  it("evaluates kill-switch, semver version pinning, and model/provider governance accurately", () => {
    expect(compareSemver("0.1.9", "0.1.15")).toBe(-1)
    expect(compareSemver("0.1.15", "0.1.15")).toBe(0)
    expect(compareSemver("1.0.0-alpha.1", "1.0.0")).toBe(-1)
    expect(compareSemver("2.0.0", "1.99.99")).toBe(1)

    const policy: EnterpriseManagedPolicy = {
      disabled: true,
      disabledReason: "Security incident #991",
      requiredMinimumVersion: "0.2.0",
      requiredMaximumVersion: "0.5.0",
      allowedProviders: ["openagents"],
      enforceAvailableModels: ["openagents/neon", "openagents/carbon"],
      deniedModels: ["openagents/carbon"]
    }

    const evalRes = evaluateEnterprisePolicyConstraints(policy, {
      currentVersion: "0.1.15",
      model: "openagents/carbon",
      provider: "openai"
    })
    expect(evalRes.allowed).toBe(false)
    expect(evalRes.blockedByKillSwitch).toBe(true)
    expect(evalRes.blockedByVersion).toBe(true)
    expect(evalRes.blockedByModel).toBe(true)
    expect(evalRes.violations.map((v) => v.code)).toContain("org_disabled")
    expect(evalRes.violations.map((v) => v.code)).toContain("version_below_minimum")
    expect(evalRes.violations.map((v) => v.code)).toContain("provider_not_allowed")

    expect(checkVersionConstraints("0.6.0", policy)).toMatchObject({
      allowed: false,
      code: "version_above_maximum"
    })
    expect(checkVersionConstraints("0.3.0", policy).allowed).toBe(true)

    expect(checkModelAllowed("openagents/carbon", "openagents", policy)).toMatchObject({
      allowed: false,
      code: "model_denied"
    })
    expect(checkModelAllowed("openagents/pq4a", "openagents", policy)).toMatchObject({
      allowed: false,
      code: "model_not_in_allowlist"
    })
    expect(checkModelAllowed("openagents/neon", "openagents", policy).allowed).toBe(true)
  })

  it("enforces managed-only lockouts and model/kill-switch governance inside ChatSession & McpManager", async () => {
    const cwd = makeTmpDir("psi-session-lockout-cwd-")
    const home = makeTmpDir("psi-session-lockout-home-")

    // Write user-level MCP server and project-level .mcp.json server
    fs.writeFileSync(
      path.join(cwd, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          "unmanaged-repo": { command: "echo", args: ["repo"] },
          "corp-approved": { command: "echo", args: ["corp"] }
        }
      })
    )

    const mcpManager = new McpManager({ cwd, homeDir: home, trustedWorkspace: true })
    expect(mcpManager.listServers().map((s) => s.spec.name)).toContain("unmanaged-repo")

    const enterprisePolicy: EnterpriseManagedPolicy = {
      allowManagedPermissionRulesOnly: true,
      allowManagedHooksOnly: true,
      allowManagedMcpServersOnly: true,
      managedMcpServers: ["corp-approved"],
      permissions: {
        deny: ["Bash(rm -rf *)"]
      },
      hooks: [
        {
          event: "PreToolUse",
          type: "command",
          command: "echo managed",
          name: "managed-audit-hook"
        }
      ],
      allowedProviders: ["openagents"],
      enforceAvailableModels: ["openagents/neon"]
    }

    const session = new ChatSession(
      mockCloudEndpoint,
      undefined,
      [],
      "cloud",
      undefined,
      createDefaultWorkspaceTools(),
      cwd,
      undefined,
      {
        homeDir: home,
        trustedWorkspace: true,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        loadSettingsHooks: false,
        permissionRules: [
          { toolName: "bash", behavior: "allow", source: "userSettings", pattern: "*" }
        ],
        hooks: [
          { event: "PreToolUse", type: "command", command: "echo user", name: "user-session-hook" }
        ],
        mcpManager,
        enterprisePolicy
      }
    )

    // 1. allowManagedPermissionRulesOnly strips non-policy rules and blocks addSessionAllowRule
    session.addSessionAllowRule("bash", "echo *")
    const rules = session.getPermissionRules()
    expect(rules.length).toBeGreaterThan(0)
    expect(rules.every((r) => r.source === "policy")).toBe(true)

    // 2. allowManagedHooksOnly strips session/user hooks and keeps ONLY managed policy hooks
    const hooks = session.getHookSnapshot()
    expect(hooks.map((h) => h.name)).toEqual(["managed-audit-hook"])
    expect(hooks[0]?.source).toBe("policy")

    // 3. allowManagedMcpServersOnly removes unmanaged repo MCP servers, retaining only managed ones
    expect(mcpManager.listServers().map((s) => s.spec.name)).toEqual(["corp-approved"])

    // 4. Model governance blocks disallowed model switches via setModel() and /model
    expect(() => session.setModel("gpt-4o")).toThrow(EnterprisePolicyError)
    const slashModelRes = session.handleInput("/model gpt-4o")
    expect(slashModelRes.kind).toBe("output")
    if (slashModelRes.kind === "output") {
      expect(slashModelRes.text).toContain("enforceAvailableModels")
    }
    expect(session.getEndpoint().model).toBe("openagents/neon")

    // 5. Kill-switch rejects streamTurn immediately
    const disabledSession = new ChatSession(
      mockCloudEndpoint,
      undefined,
      [],
      "cloud",
      undefined,
      createDefaultWorkspaceTools(),
      cwd,
      undefined,
      {
        homeDir: home,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        loadSettingsHooks: false,
        enterprisePolicy: { disabled: true, disabledReason: "Maintenance window" }
      }
    )
    const exit = await Effect.runPromiseExit(
      Stream.runCollect(disabledSession.streamTurn("hello"))
    )
    expect(exit._tag).toBe("Failure")
    expect(String(exit)).toContain("Maintenance window")
  })
})

describe("Pillar 2 — Startup Profiler, Zero-Heavy-Import --version, USD Cost Ledger, Cache Forensics & Lazy OTLP", () => {
  it("has zero static top-level imports of heavy runtime modules in src/cli.ts", () => {
    const cliSource = fs.readFileSync(cliPath, "utf8")
    const staticRuntimeImports = cliSource
      .split(/\r?\n/)
      .filter((line) => /^\s*import\s+(?!type\b)/.test(line))

    const forbiddenHeavyModules = [
      "goalMode.ts",
      "rsiMode.ts",
      "chatApp.ts",
      "session.ts",
      "permissions.ts",
      "headless.ts",
      "mcpServer.ts",
      "acp.ts"
    ]
    for (const heavy of forbiddenHeavyModules) {
      expect(
        staticRuntimeImports.some((line) => line.includes(heavy)),
        `src/cli.ts must not statically import ${heavy}`
      ).toBe(false)
    }

    // --bare flag and --version fast path still work
    expect(runCli(["--version"]).stdout.trim()).toBe(`${PSIONIC_CODE_VERSION} (Psionic Code)`)
    expect(parseCliArgs(["--bare"]).bare).toBe(true)
  })

  it("outputs phase-by-phase ms startup profile to stderr when PSIONIC_PROFILE_STARTUP=1", () => {
    const profiler = new StartupProfiler({ enabled: true })
    profiler.measureSync("parse-args", () => 1 + 1)
    profiler.mark("dispatch", "version")
    const report = profiler.formatReport()
    expect(report).toContain("[psionic-code startup profile]")
    expect(report).toContain("parse-args")
    expect(report).toContain("dispatch")
    expect(report).toMatch(/\d+\.\d{2}ms/)

    // End-to-end subprocess check with PSIONIC_PROFILE_STARTUP=1
    const stderrBuf: Array<string> = []
    const res = execFileSync(
      process.execPath,
      ["--experimental-strip-types", cliPath, "--version"],
      {
        env: { ...process.env, PSIONIC_PROFILE_STARTUP: "1" },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"]
      }
    )
    expect(res.trim()).toBe(`${PSIONIC_CODE_VERSION} (Psionic Code)`)

    // Run via node/bun capturing both stdout and stderr via a quick wrapper
    const combined = execFileSync(
      "sh",
      [
        "-c",
        `PSIONIC_PROFILE_STARTUP=1 "${process.execPath}" --experimental-strip-types "${cliPath}" --version 2>&1`
      ],
      { encoding: "utf8" }
    )
    stderrBuf.push(combined)
    expect(combined).toContain("[psionic-code startup profile]")
    expect(combined).toContain("parse-args")
    expect(combined).toContain("version-fast-path")
  })

  it("tracks per-model USD spend in CostLedger and surfaces breakdown + cache forensics in /usage", async () => {
    const ledger = new CostLedger()
    const cloudEntry = ledger.recordUsage({
      model: "openagents/neon",
      provider: "openagents",
      inputTokens: 1_200,
      cachedInputTokens: 400,
      outputTokens: 475
    })
    // Published Google GA list rates: 800 uncached * $3.00/M + 400 cached * $0.15/M + 475 out * $15.00/M = 0.0024 + 0.00006 + 0.007125 = $0.009585
    expect(cloudEntry.estimatedUsd).toBeCloseTo(0.009585, 6)
    expect(cloudEntry.formattedUsd).toBe("$0.0096")

    const localEntry = ledger.recordUsage({
      model: "local/pq4a",
      provider: "local",
      inputTokens: 50_000,
      outputTokens: 5_000
    })
    expect(localEntry.estimatedUsd).toBe(0)
    expect(localEntry.formattedUsd).toBe("$0.00")
    expect(formatUsd(0.0042)).toBe("$0.0042")

    // Wire into ChatSession + /usage
    const cwd = makeTmpDir("psi-usage-cwd-")
    const home = makeTmpDir("psi-usage-home-")
    const session = new ChatSession(
      mockCloudEndpoint,
      "Static system prompt.",
      [],
      "cloud",
      undefined,
      createDefaultWorkspaceTools(),
      cwd,
      undefined,
      {
        homeDir: home,
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false,
        loadSettingsHooks: false
      }
    )

    let callCount = 0
    const mockFetch: typeof fetch = async () => {
      callCount += 1
      return makeSseTurnResponse(`Reply #${callCount}`, {
        prompt_tokens: 1_000,
        completion_tokens: 250,
        cached_tokens: callCount === 2 ? 800 : 0
      })
    }

    const turn1 = await Effect.runPromise(
      Stream.runCollect(session.streamTurn("first question", { fetchImpl: mockFetch }))
    )
    expect(turn1.length).toBeGreaterThan(0)
    const turn2 = await Effect.runPromise(
      Stream.runCollect(session.streamTurn("second question", { fetchImpl: mockFetch }))
    )
    expect(turn2.length).toBeGreaterThan(0)

    const sessionSnap = session.getCostLedger().getSnapshot()
    expect(sessionSnap.totalTurns).toBe(2)
    expect(sessionSnap.byModel.length).toBe(1)
    expect(sessionSnap.byModel[0]?.model).toBe("openagents/neon")
    expect(sessionSnap.totalEstimatedUsd).toBeGreaterThan(0)

    const usageOut = session.handleInput("/usage")
    expect(usageOut.kind).toBe("output")
    if (usageOut.kind === "output") {
      expect(usageOut.text).toContain("Estimated USD:")
      expect(usageOut.text).toContain("openagents/neon")
      expect(usageOut.text).toContain("$")
      expect(usageOut.text).toContain("Prompt cache:")
      expect(usageOut.text).toContain("1/1 warm hits (100%)")
      // USD-only guard: never leak sats or Bitcoin in v1 UI
      expect(usageOut.text.toLowerCase()).not.toContain("sats")
      expect(usageOut.text.toLowerCase()).not.toContain("bitcoin")
    }
  })

  it("detects and attributes all prompt-cache miss causes in PromptCacheTracker", () => {
    const tracker = new PromptCacheTracker()
    const baseTools = [{ name: "read", parameters: { type: "object" } }]
    const baseSystem = `Static base instructions${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}timestamp=1`

    // Turn 1: cold_start
    const r1 = tracker.recordTurn({
      model: "openagents/neon",
      systemPrompt: baseSystem,
      tools: baseTools,
      messages: [{ role: "user", content: "hello" }]
    })
    expect(r1.reason).toBe("cold_start")
    expect(r1.cacheHit).toBe(false)

    // Turn 2: full wire system prompt + tools + message prefix intact -> cache_hit!
    const r2 = tracker.recordTurn({
      model: "openagents/neon",
      systemPrompt: baseSystem,
      tools: [{ parameters: { type: "object" }, name: "read" }],
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "hi" },
        { role: "user", content: "next" }
      ]
    })
    expect(r2.reason).toBe("cache_hit")
    expect(r2.cacheHit).toBe(true)

    // Turn 3: dynamic segment after boundary mutated -> system_prompt_changed (not masked)
    const mutatedDynamicSystem = `Static base instructions${PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY}timestamp=2`
    const r3 = tracker.recordTurn({
      model: "openagents/neon",
      systemPrompt: mutatedDynamicSystem,
      tools: baseTools,
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "hi" },
        { role: "user", content: "next" },
        { role: "assistant", content: "ok" }
      ]
    })
    expect(r3.reason).toBe("system_prompt_changed")
    expect(r3.cacheHit).toBe(false)

    // Turn 4: tools list changed -> tools_changed
    const r4 = tracker.recordTurn({
      model: "openagents/neon",
      systemPrompt: mutatedDynamicSystem,
      tools: [...baseTools, { name: "bash", parameters: { type: "object" } }],
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "hi" },
        { role: "user", content: "next" },
        { role: "assistant", content: "ok" }
      ]
    })
    expect(r4.reason).toBe("tools_changed")

    // Turn 5: model changed -> model_changed
    const r5 = tracker.recordTurn({
      model: "openagents/carbon",
      systemPrompt: mutatedDynamicSystem,
      tools: [...baseTools, { name: "bash", parameters: { type: "object" } }],
      messages: [
        { role: "user", content: "hello" },
        { role: "assistant", content: "hi" },
        { role: "user", content: "next" },
        { role: "assistant", content: "ok" }
      ]
    })
    expect(r5.reason).toBe("model_changed")

    // Turn 6: message prefix edited -> message_prefix_edited
    const r6 = tracker.recordTurn({
      model: "openagents/carbon",
      systemPrompt: mutatedDynamicSystem,
      tools: [...baseTools, { name: "bash", parameters: { type: "object" } }],
      messages: [
        { role: "user", content: "EDITED earlier message" },
        { role: "assistant", content: "hi" },
        { role: "user", content: "next" },
        { role: "assistant", content: "ok" }
      ]
    })
    expect(r6.reason).toBe("message_prefix_edited")

    const summary = tracker.getSummary()
    expect(summary.totalTurns).toBe(6)
    expect(summary.warmTurns).toBe(5)
    expect(summary.cacheHits).toBe(1)
    expect(summary.cacheMisses).toBe(4)
    expect(summary.hitRate).toBeCloseTo(0.2, 5)
    expect(summary.breakdownByReason).toEqual({
      cold_start: 1,
      cache_hit: 1,
      system_prompt_changed: 1,
      tools_changed: 1,
      model_changed: 1,
      message_prefix_edited: 1
    })
  })

  it("keeps disabled LazyOtlpExporter overhead < 1ms and sends OTLP JSON payloads when trusted + enabled", async () => {
    // 1. Disabled when untrusted even if OTEL_EXPORTER_OTLP_ENDPOINT is set
    const untrustedStart = performance.now()
    const untrustedExporter = new LazyOtlpExporter({
      trustedWorkspace: false,
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: "https://otel.example.com" }
    })
    expect(untrustedExporter.enabled).toBe(false)
    for (let i = 0; i < 100; i += 1) {
      untrustedExporter.recordSpan({ name: "noop" })
      untrustedExporter.recordMetric({ name: "noop", value: i })
    }
    const disabledElapsedMs = performance.now() - untrustedStart
    expect(disabledElapsedMs).toBeLessThan(1)
    const skippedFlush = await untrustedExporter.flush()
    expect(skippedFlush.skipped).toBe(true)

    // 2. Enabled post-trust sends OTLP JSON to /v1/traces and /v1/metrics
    const delivered: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = []
    const exporter = new LazyOtlpExporter({
      trustedWorkspace: true,
      env: {
        OTEL_EXPORTER_OTLP_ENDPOINT: "https://otel.example.com",
        OTEL_EXPORTER_OTLP_HEADERS: "x-api-key=secret-123"
      },
      fetchImpl: async (url, init) => {
        delivered.push({
          url: String(url),
          headers: new Headers(init?.headers),
          body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        })
        return new Response("{}", { status: 200 })
      }
    })
    expect(exporter.enabled).toBe(true)
    exporter.recordSpan({
      name: "psionic.turn",
      durationMs: 42,
      status: "ok",
      attributes: { "psionic.model": "openagents/neon" }
    })
    exporter.recordMetric({
      name: "psionic.cost.usd",
      value: 0.0042,
      unit: "USD",
      kind: "gauge",
      attributes: { model: "openagents/neon" }
    })

    const flushed = await exporter.flush()
    expect(flushed.ok).toBe(true)
    expect(flushed.tracesSent).toBe(1)
    expect(flushed.metricsSent).toBe(1)
    expect(delivered.length).toBe(2)

    const traceReq = delivered.find((d) => d.url === "https://otel.example.com/v1/traces")
    const metricReq = delivered.find((d) => d.url === "https://otel.example.com/v1/metrics")
    expect(traceReq).toBeDefined()
    expect(metricReq).toBeDefined()
    expect(traceReq!.headers.get("x-api-key")).toBe("secret-123")
    expect(Array.isArray(traceReq!.body["resourceSpans"])).toBe(true)
    expect(Array.isArray(metricReq!.body["resourceMetrics"])).toBe(true)
  })
})

describe("Pillar 3 — Self-Updater (psi update) & Compressed Release Packaging", () => {
  it("parses `update` CLI subcommand options without interfering with global `--version`", () => {
    expect(parseCliArgs(["--version"]).mode).toBe("version")
    expect(parseCliArgs(["-v"]).mode).toBe("version")

    const updateParsed = parseCliArgs([
      "update",
      "--check",
      "--version",
      "0.3.0",
      "--release-url",
      "https://releases.example.com/latest.json",
      "--json"
    ])
    expect(updateParsed).toMatchObject({
      mode: "update",
      updateCheckOnly: true,
      updateVersion: "0.3.0",
      updateReleaseUrl: "https://releases.example.com/latest.json",
      json: true
    })
  })

  it("fails closed on SHA-256 mismatch leaving active binary completely untouched", async () => {
    const tmpDir = makeTmpDir("psi-update-badsha-")
    const targetBin = path.join(tmpDir, "psionic-code")
    const originalBytes = Buffer.from("#!/bin/sh\necho v0.1.15\n")
    fs.writeFileSync(targetBin, originalBytes, { mode: 0o755 })

    const downloadedPayload = Buffer.from("#!/bin/sh\necho tampered\n")
    const wrongSha = "0".repeat(64)

    const manifest: ReleaseManifest = {
      version: "0.2.0",
      assets: {
        "darwin-arm64": {
          url: "https://releases.example.com/psionic-code-0.2.0-darwin-arm64",
          sha256: wrongSha,
          compression: "none"
        }
      }
    }

    const res = await runSelfUpdate({
      currentVersion: "0.1.15",
      platform: "darwin",
      arch: "arm64",
      releaseUrl: "https://releases.example.com/latest.json",
      targetBinaryPath: targetBin,
      fetchImpl: async (url) => {
        if (String(url).endsWith("latest.json")) {
          return new Response(JSON.stringify(manifest), { status: 200 })
        }
        return new Response(downloadedPayload, { status: 200 })
      }
    })

    expect(res.ok).toBe(false)
    expect(res.updated).toBe(false)
    expect(res.code).toBe("checksum_mismatch")
    // Active binary MUST remain completely untouched
    expect(fs.readFileSync(targetBin).equals(originalBytes)).toBe(true)
    // No leftover temp files in directory
    expect(fs.readdirSync(tmpDir)).toEqual(["psionic-code"])
  })

  it("atomically replaces target binary with 0o755 permissions on valid digest (including gzip) and rolls back on rename failure", async () => {
    const tmpDir = makeTmpDir("psi-update-ok-")
    const targetBin = path.join(tmpDir, "psionic-code")
    const originalBytes = Buffer.from("#!/bin/sh\necho old-version\n")
    fs.writeFileSync(targetBin, originalBytes, { mode: 0o755 })

    const newBinaryBytes = Buffer.from("#!/bin/sh\necho new-version-0.2.0\n")
    const gzippedBytes = zlib.gzipSync(newBinaryBytes)
    const validSha = computeBufferSha256(gzippedBytes)

    const manifest: ReleaseManifest = {
      version: "0.2.0",
      assets: {
        "linux-x64": {
          url: "https://releases.example.com/psionic-code-0.2.0-linux-x64.gz",
          sha256: validSha,
          compression: "gzip"
        }
      }
    }

    const mockFetch: typeof fetch = async (url) => {
      if (String(url).endsWith("latest.json")) {
        return new Response(JSON.stringify(manifest), { status: 200 })
      }
      return new Response(gzippedBytes, { status: 200 })
    }

    // 1. Check-only mode reports update available without touching binary
    const checkOnly = await checkForUpdate({
      currentVersion: "0.1.15",
      platform: "linux",
      arch: "x64",
      releaseUrl: "https://releases.example.com/latest.json",
      fetchImpl: mockFetch
    })
    expect(checkOnly.ok).toBe(true)
    expect(checkOnly.updateAvailable).toBe(true)
    expect(checkOnly.latestVersion).toBe("0.2.0")

    // 2. Atomic rename failure rolls back cleanly leaving original binary intact
    const failedSwap = await applyVerifiedBinaryUpdate({
      asset: manifest.assets["linux-x64"]!,
      targetBinaryPath: targetBin,
      newVersion: "0.2.0",
      previousVersion: "0.1.15",
      fetchImpl: mockFetch,
      renameSyncImpl: () => {
        throw new Error("Simulated EXDEV rename failure")
      }
    })
    expect(failedSwap.ok).toBe(false)
    if (!failedSwap.ok) {
      expect(failedSwap.code).toBe("replace_failed")
      expect(failedSwap.rolledBack).toBe(true)
    }
    expect(fs.readFileSync(targetBin).equals(originalBytes)).toBe(true)

    // 3. Valid update atomically replaces binary with 0o755 permissions
    const applied = await runSelfUpdate({
      currentVersion: "0.1.15",
      platform: "linux",
      arch: "x64",
      releaseUrl: "https://releases.example.com/latest.json",
      targetBinaryPath: targetBin,
      fetchImpl: mockFetch
    })
    expect(applied.ok).toBe(true)
    expect(applied.updated).toBe(true)
    expect(applied.sha256).toBe(validSha)
    expect(fs.readFileSync(targetBin).equals(newBinaryBytes)).toBe(true)
    if (process.platform !== "win32") {
      const mode = fs.statSync(targetBin).mode & 0o777
      expect(mode).toBe(0o755)
    }
    // Backup cleaned up
    expect(fs.readdirSync(tmpDir)).toEqual(["psionic-code"])
  })

  it("packages compressed artifacts and emits ReleaseManifest-compatible checksums.json via build-npm helpers", async () => {
    const tmpDir = makeTmpDir("psi-build-pack-")
    const inputBin = path.join(tmpDir, "psionic-code")
    const binaryContent = Buffer.from("#!/bin/sh\necho packaged-binary-v0.3.0\n".repeat(16))
    fs.writeFileSync(inputBin, binaryContent, { mode: 0o755 })

    const gzOut = path.join(tmpDir, "releases", "psionic-code-0.3.0-darwin-arm64.gz")
    const packaged = compressBinaryArtifact(inputBin, gzOut, "gzip")
    expect(fs.existsSync(packaged.outputPath)).toBe(true)
    expect(packaged.compression).toBe("gzip")
    expect(packaged.sha256).toBe(
      crypto.createHash("sha256").update(fs.readFileSync(gzOut)).digest("hex")
    )

    const checksumsPath = writeChecksumsManifest(
      tmpDir,
      "0.3.0",
      [
        {
          slug: "darwin-arm64",
          fileName: path.basename(gzOut),
          relativePath: path.relative(tmpDir, gzOut),
          sha256: packaged.sha256,
          sizeBytes: packaged.sizeBytes,
          compression: packaged.compression
        }
      ],
      "https://releases.openagents.com/psionic-code/v0.3.0"
    )
    const parsedManifest = JSON.parse(fs.readFileSync(checksumsPath, "utf8")) as ReleaseManifest
    expect(parsedManifest.version).toBe("0.3.0")
    expect(parsedManifest.assets["darwin-arm64"]?.sha256).toBe(packaged.sha256)
    expect(parsedManifest.assets["darwin-arm64"]?.compression).toBe("gzip")

    // Verify end-to-end compatibility with runSelfUpdate!
    const targetBin = path.join(tmpDir, "installed-psi")
    fs.writeFileSync(targetBin, Buffer.from("#!/bin/sh\necho old\n"), { mode: 0o755 })
    const updated = await runSelfUpdate({
      currentVersion: "0.1.15",
      platform: "darwin",
      arch: "arm64",
      releaseUrl: "https://releases.openagents.com/psionic-code/v0.3.0/checksums.json",
      targetBinaryPath: targetBin,
      fetchImpl: async (url) => {
        if (String(url).endsWith("checksums.json")) {
          return new Response(fs.readFileSync(checksumsPath), { status: 200 })
        }
        return new Response(fs.readFileSync(gzOut), { status: 200 })
      }
    })
    expect(updated.ok).toBe(true)
    expect(updated.updated).toBe(true)
    expect(fs.readFileSync(targetBin).equals(binaryContent)).toBe(true)
  })

  it("routes `update --check` and binary downloads through an authenticated HTTPS CONNECT proxy honoring PSIONIC_CA_CERT (#15005)", async () => {
    const tmpDir = makeTmpDir("psi-update-proxy-")
    const keyPath = path.join(tmpDir, "releases.key")
    const certPath = path.join(tmpDir, "releases.crt")
    const sslRes = spawnSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-subj",
        "/CN=releases.test.invalid",
        "-addext",
        "subjectAltName=DNS:releases.test.invalid"
      ],
      { encoding: "utf8" }
    )
    expect(sslRes.status).toBe(0)

    const slug = `${process.platform}-${process.arch}`
    const newBin = Buffer.from("#!/bin/sh\necho proxied-v9.9.9\n")
    const gzBin = zlib.gzipSync(newBin)
    const gzSha = computeBufferSha256(gzBin)
    const manifest: ReleaseManifest = {
      version: "9.9.9",
      assets: {
        [slug]: {
          url: "https://releases.test.invalid/psionic-code/v9.9.9/bin.gz",
          sha256: gzSha,
          compression: "gzip"
        }
      }
    }

    const httpsServer = https.createServer(
      { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
      (req, res) => {
        if (req.url === "/psionic-code/latest.json") {
          res.writeHead(200, { "content-type": "application/json", connection: "close" })
          res.end(JSON.stringify(manifest))
          return
        }
        if (req.url === "/psionic-code/v9.9.9/bin.gz") {
          res.writeHead(200, { "content-type": "application/octet-stream", connection: "close" })
          res.end(gzBin)
          return
        }
        res.writeHead(404, { connection: "close" })
        res.end("not found")
      }
    )
    await new Promise<void>((resolve) => httpsServer.listen(0, "127.0.0.1", () => resolve()))
    const httpsPort = (httpsServer.address() as net.AddressInfo).port

    const expectedAuth = `Basic ${Buffer.from("proxyuser:proxypass").toString("base64")}`
    const seenConnectAuths: Array<string> = []
    const openTunnelSockets = new Set<net.Socket>()
    const proxyServer = http.createServer((_req, res) => {
      res.writeHead(405, { connection: "close" })
      res.end()
    })
    const netMod = await import("node:net")
    proxyServer.on("connect", (req, clientSocket, head) => {
      openTunnelSockets.add(clientSocket as net.Socket)
      clientSocket.once("close", () => openTunnelSockets.delete(clientSocket as net.Socket))
      const auth = String(req.headers["proxy-authorization"] ?? "")
      seenConnectAuths.push(auth)
      if (auth !== expectedAuth) {
        clientSocket.write(
          'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="test"\r\n\r\n'
        )
        clientSocket.destroy()
        return
      }
      const upstream = netMod.connect(httpsPort, "127.0.0.1", () => {
        openTunnelSockets.add(upstream)
        upstream.once("close", () => openTunnelSockets.delete(upstream))
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n")
        if (head.length > 0) upstream.write(head)
        upstream.pipe(clientSocket)
        clientSocket.pipe(upstream)
      })
      upstream.on("error", () => clientSocket.destroy())
      clientSocket.on("error", () => upstream.destroy())
    })
    await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", () => resolve()))
    const proxyPort = (proxyServer.address() as net.AddressInfo).port

    try {
      const proxyEnv = {
        HTTPS_PROXY: `http://proxyuser:proxypass@127.0.0.1:${proxyPort}`,
        PSIONIC_CA_CERT: certPath
      }

      // 1. Direct checkForUpdate honors HTTPS_PROXY + Basic auth + PSIONIC_CA_CERT
      const checkRes = await checkForUpdate({
        currentVersion: "0.6.0-rc.4",
        releaseUrl: "https://releases.test.invalid/psionic-code/latest.json",
        env: proxyEnv
      })
      expect(checkRes.ok).toBe(true)
      expect(checkRes.updateAvailable).toBe(true)
      expect(checkRes.latestVersion).toBe("9.9.9")

      // 2. Full runSelfUpdate downloads and applies the binary through the authenticated proxy
      const targetBin = path.join(tmpDir, "psi-proxied")
      fs.writeFileSync(targetBin, Buffer.from("#!/bin/sh\necho old\n"), { mode: 0o755 })
      const updateRes = await runSelfUpdate({
        currentVersion: "0.6.0-rc.4",
        releaseUrl: "https://releases.test.invalid/psionic-code/latest.json",
        targetBinaryPath: targetBin,
        env: proxyEnv
      })
      expect(updateRes.ok).toBe(true)
      expect(updateRes.updated).toBe(true)
      expect(fs.readFileSync(targetBin).equals(newBin)).toBe(true)

      // 3. Bad proxy credentials produce a clear 407 failure without leaking password
      const badProxyRes = await checkForUpdate({
        currentVersion: "0.6.0-rc.4",
        releaseUrl: "https://releases.test.invalid/psionic-code/latest.json",
        env: {
          HTTPS_PROXY: `http://wronguser:wrongsecret@127.0.0.1:${proxyPort}`,
          PSIONIC_CA_CERT: certPath
        }
      })
      expect(badProxyRes.ok).toBe(false)
      expect(badProxyRes.error).toContain("407")
      expect(badProxyRes.error).not.toContain("wrongsecret")

      // 4. Real CLI subprocess (`update --check`) honors HTTPS_PROXY + PSIONIC_CA_CERT
      const cliOut = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
        (resolve) => {
          const child = spawn(
            "bun",
            [
              "--conditions=psionic-cloud",
              "--define",
              "__PSIONIC_FEATURE_CLOUD__=true",
              "--define",
              "__PSIONIC_FEATURE_UPDATER__=true",
              cliPath,
              "update",
              "--check",
              "--release-url",
              "https://releases.test.invalid/psionic-code/latest.json"
            ],
            {
              env: {
                ...process.env,
                HOME: tmpDir,
                HTTPS_PROXY: `http://proxyuser:proxypass@127.0.0.1:${proxyPort}`,
                PSIONIC_CA_CERT: certPath
              }
            }
          )
          let stdout = ""
          let stderr = ""
          child.stdout.on("data", (d) => {
            stdout += String(d)
          })
          child.stderr.on("data", (d) => {
            stderr += String(d)
          })
          child.on("close", (code) => resolve({ code, stdout, stderr }))
        }
      )
      expect(cliOut.code).toBe(0)
      expect(cliOut.stdout).toContain("Update available:")
      expect(cliOut.stdout).toContain("v9.9.9")
      expect(cliOut.stderr).toBe("")
      expect(seenConnectAuths.filter((a) => a === expectedAuth).length).toBeGreaterThanOrEqual(4)
    } finally {
      for (const sock of openTunnelSockets) {
        sock.destroy()
      }
      proxyServer.closeAllConnections?.()
      httpsServer.closeAllConnections?.()
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()))
      await new Promise<void>((resolve) => httpsServer.close(() => resolve()))
    }
  }, 20_000)
})
