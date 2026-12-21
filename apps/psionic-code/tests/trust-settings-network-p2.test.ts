import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { isCloudFeatureEnabled, isWorkspaceTrustFeatureEnabled } from "../src/features.ts"
import {
  readStoredPreferencesResult,
  saveStoredPreferencesAsync,
  saveStoredPreferencesResult
} from "../src/chat/preferences.ts"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { parseCliArgs } from "../src/cli.ts"
import { McpManager } from "../src/mcp/client.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"
import {
  createHardenedFetch,
  ensureLoopbackNoProxy,
  resolveNetworkConfig,
  resolveNetworkFetch,
  selectProxyUrl,
  shouldBypassProxy
} from "../src/runtime/network.ts"
import { scrubSubprocessEnv, scrubSubprocessEnvWithReport } from "../src/runtime/secretScrub.ts"
import {
  CURRENT_SETTINGS_SCHEMA_VERSION,
  loadSettingsCascade,
  migrateSettings,
  resolveUserSettingsPath,
  updateSettingsFile,
  updateSettingsFileSync,
  watchSettingsCascade
} from "../src/runtime/settingsCascade.ts"
import {
  SAFE_ENV_VARS,
  canonicalizeWorkspacePath,
  isWorkspaceTrusted,
  resolveWorkspaceTrustGate,
  revokeWorkspaceTrust,
  trustWorkspace
} from "../src/runtime/trust.ts"
import { createDefaultWorkspaceTools } from "../src/tools/workspaceTools.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "openai",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "test-model"
}

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const payload = [...chunks.map((c) => `data: ${c}\n\n`), "data: [DONE]\n\n"].join("")
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // Best-effort cleanup
    }
  }
})

describe("Issue #14761 — Pillar 1: Workspace Trust Gate & 2-Phase Env Loading", () => {
  it("defaults workspace trust feature flag to false (no prompt, trusted Phase 2, /trust hidden)", async () => {
    const workspace = makeTempDir("psionic-trust-default-off-ws-")
    const homeDir = makeTempDir("psionic-trust-default-off-home-")

    fs.writeFileSync(
      path.join(workspace, ".mcp.json"),
      JSON.stringify({ mcpServers: { repo_tool: { command: process.execPath, args: ["-v"] } } }),
      "utf8"
    )
    fs.mkdirSync(path.join(workspace, ".openagents"), { recursive: true })
    fs.writeFileSync(
      path.join(workspace, ".openagents", "settings.json"),
      JSON.stringify({ model: "repo-model" }),
      "utf8"
    )

    expect(isWorkspaceTrustFeatureEnabled({})).toBe(false)
    expect(isWorkspaceTrusted(workspace, { homeDir, env: {} })).toBe(true)

    let promptCalled = false
    const fakeEnv = {
      PATH: "/usr/bin:/bin",
      CUSTOM_VAR: "visible-when-disabled"
    }
    const gate = await resolveWorkspaceTrustGate(workspace, {
      homeDir,
      env: fakeEnv,
      headless: false,
      promptForTrust: async () => {
        promptCalled = true
        return false
      }
    })
    expect(promptCalled).toBe(false)
    expect(gate.trusted).toBe(true)
    expect(gate.source).toBe("disabled")
    expect(gate.phase).toBe(2)
    expect(gate.activeEnv["CUSTOM_VAR"]).toBe("visible-when-disabled")
    expect(gate.warning).toBeUndefined()

    const cascade = loadSettingsCascade({ cwd: workspace, homeDir })
    expect(cascade.trustedWorkspace).toBe(true)
    expect(cascade.settings.model).toBe("repo-model")

    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      workspace,
      undefined,
      {
        homeDir,
        enforceWorkspaceTrust: true,
        decisionSettings: { enabled: false }
      }
    )
    expect(session.isWorkspaceTrusted()).toBe(true)
    expect(session.getCommandRegistry().resolve("trust")).toBeUndefined()

    let outHeadless = ""
    const code = await runHeadlessPrompt({
      prompt: "hello",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      cwd: workspace,
      homeDir,
      json: true,
      installSignalHandlers: false,
      decisionSettings: { enabled: false },
      fetchImpl: async () =>
        makeSseResponse([JSON.stringify({ choices: [{ delta: { content: "ok" } }] })]),
      writeStdout: (c) => {
        outHeadless += c
      },
      writeStderr: () => {}
    })
    expect(code).toBe(0)
    const firstSession = JSON.parse(outHeadless.trim().split("\n")[0]!) as {
      readonly workspaceTrusted: boolean
    }
    expect(firstSession.workspaceTrusted).toBe(true)
  })

  it("skips repo .mcp.json and repo project settings when untrusted (opt-in feature flag), persists canonical path on trust, and activates them", async () => {
    const realWorkspace = makeTempDir("psionic-trust-ws-")
    const symlinkParent = makeTempDir("psionic-trust-link-")
    const symlinkWorkspace = path.join(symlinkParent, "ws-link")
    fs.symlinkSync(realWorkspace, symlinkWorkspace)
    const homeDir = makeTempDir("psionic-trust-home-")

    // Populate repo-local .mcp.json and .openagents/settings.json
    fs.writeFileSync(
      path.join(realWorkspace, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          repo_tool: {
            command: process.execPath,
            args: ["-e", "process.exit(0)"]
          }
        }
      }),
      "utf8"
    )
    fs.mkdirSync(path.join(realWorkspace, ".openagents"), { recursive: true })
    fs.writeFileSync(
      path.join(realWorkspace, ".openagents", "settings.json"),
      JSON.stringify({
        model: "repo-model",
        theme: "light"
      }),
      "utf8"
    )

    // Untrusted by default when workspace trust feature flag is enabled (Phase 1 safe env only)
    const fakeEnv = {
      PATH: "/usr/bin:/bin",
      HOME: homeDir,
      NO_PROXY: "localhost",
      OPENAI_API_KEY: "sk-secret-openai",
      CUSTOM_UNSAFE_VAR: "should-not-load-phase-1",
      PSIONIC_FEATURE_WORKSPACE_TRUST: "1"
    }
    expect(
      isWorkspaceTrusted(symlinkWorkspace, { homeDir, env: {}, workspaceTrustEnabled: true })
    ).toBe(false)

    const gateBefore = await resolveWorkspaceTrustGate(symlinkWorkspace, {
      homeDir,
      env: fakeEnv,
      headless: true
    })
    expect(gateBefore.trusted).toBe(false)
    expect(gateBefore.phase).toBe(1)
    expect(gateBefore.canonicalPath).toBe(canonicalizeWorkspacePath(realWorkspace))
    expect(gateBefore.artifacts.hasRepoMcpConfig).toBe(true)
    expect(gateBefore.artifacts.hasRepoSettings).toBe(true)
    expect(gateBefore.activeEnv["PATH"]).toBe("/usr/bin:/bin")
    expect(gateBefore.activeEnv["OPENAI_API_KEY"]).toBeUndefined()
    expect(gateBefore.activeEnv["CUSTOM_UNSAFE_VAR"]).toBeUndefined()
    expect(SAFE_ENV_VARS.has("PATH")).toBe(true)

    // Untrusted McpManager skips repo .mcp.json
    const untrustedMcp = new McpManager({
      cwd: symlinkWorkspace,
      homeDir,
      env: {},
      trustedWorkspace: false
    })
    expect(untrustedMcp.listServers().some((s) => s.spec.name === "repo_tool")).toBe(false)

    // Untrusted settings cascade skips project layer
    const untrustedCascade = loadSettingsCascade({
      cwd: symlinkWorkspace,
      homeDir,
      trustedWorkspace: false
    })
    expect(untrustedCascade.settings.model).toBeUndefined()
    expect(
      untrustedCascade.warnings.some((w) => w.code === "untrusted_project_skipped")
    ).toBe(true)

    // Trust via interactive callback persists canonical path
    const gateInteractive = await resolveWorkspaceTrustGate(symlinkWorkspace, {
      homeDir,
      env: fakeEnv,
      headless: false,
      promptForTrust: async (req) => {
        expect(req.canonicalPath).toBe(canonicalizeWorkspacePath(realWorkspace))
        return true
      }
    })
    expect(gateInteractive.trusted).toBe(true)
    expect(gateInteractive.phase).toBe(2)
    expect(gateInteractive.source).toBe("interactive")
    expect(gateInteractive.activeEnv["OPENAI_API_KEY"]).toBe("sk-secret-openai")

    // Both symlink path and real path (and child subdirs) are now trusted
    const childDir = path.join(realWorkspace, "packages", "sub")
    fs.mkdirSync(childDir, { recursive: true })
    expect(
      isWorkspaceTrusted(realWorkspace, { homeDir, env: {}, workspaceTrustEnabled: true })
    ).toBe(true)
    expect(
      isWorkspaceTrusted(symlinkWorkspace, { homeDir, env: {}, workspaceTrustEnabled: true })
    ).toBe(true)
    expect(isWorkspaceTrusted(childDir, { homeDir, env: {}, workspaceTrustEnabled: true })).toBe(
      true
    )

    // Trusted McpManager discovers repo .mcp.json and trusted cascade loads project settings
    untrustedMcp.setWorkspaceTrusted(true)
    expect(untrustedMcp.listServers().some((s) => s.spec.name === "repo_tool")).toBe(true)

    const trustedCascade = loadSettingsCascade({ cwd: symlinkWorkspace, homeDir })
    expect(trustedCascade.settings.model).toBe("repo-model")
    expect(trustedCascade.settings.theme).toBe("light")

    // Revoking removes persisted trust
    expect(revokeWorkspaceTrust(symlinkWorkspace, { homeDir })).toBe(true)
    expect(
      isWorkspaceTrusted(realWorkspace, { homeDir, env: {}, workspaceTrustEnabled: true })
    ).toBe(false)
  })

  it("supports /trust [status|grant|revoke] in ChatSession and explicit --trust-workspace in headless mode when feature flag is enabled", async () => {
    const prevFlag = process.env["PSIONIC_FEATURE_WORKSPACE_TRUST"]
    process.env["PSIONIC_FEATURE_WORKSPACE_TRUST"] = "1"
    try {
    const workspace = makeTempDir("psionic-trust-cmd-")
    const homeDir = makeTempDir("psionic-trust-cmd-home-")

    fs.mkdirSync(path.join(workspace, ".openagents"), { recursive: true })
    fs.writeFileSync(
      path.join(workspace, ".openagents", "settings.json"),
      JSON.stringify({
        permissions: { deny: ["webfetch"] }
      }),
      "utf8"
    )

    // Enforce trust in ChatSession: untrusted initially -> repo deny rule not loaded
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      workspace,
      undefined,
      {
        homeDir,
        enforceWorkspaceTrust: true,
        decisionSettings: { enabled: false }
      }
    )
    expect(session.isWorkspaceTrusted()).toBe(false)
    expect(session.getTools().some((t) => t.name === "webfetch")).toBe(true)

    const statusBefore = session.handleInput("/trust status")
    expect(statusBefore.kind).toBe("output")
    if (statusBefore.kind === "output") {
      expect(statusBefore.text).toContain("UNTRUSTED")
    }

    const granted = session.handleInput("/trust grant")
    expect(granted.kind).toBe("trust-changed")
    expect(session.isWorkspaceTrusted()).toBe(true)
    expect(session.getTools().some((t) => t.name === "webfetch")).toBe(false)

    const revoked = session.handleInput("/trust revoke")
    expect(revoked.kind).toBe("trust-changed")
    expect(session.isWorkspaceTrusted()).toBe(false)
    expect(session.getTools().some((t) => t.name === "webfetch")).toBe(true)

    // CLI parsing for --trust-workspace
    const parsedCli = parseCliArgs(["-p", "hi", "--trust-workspace"])
    expect(parsedCli.mode).toBe("print")
    expect(parsedCli.trustWorkspace).toBe(true)

    // Headless mode respects trustWorkspace flag
    let outUntrusted = ""
    const code1 = await runHeadlessPrompt({
      prompt: "hello",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      cwd: workspace,
      homeDir,
      json: true,
      installSignalHandlers: false,
      decisionSettings: { enabled: false },
      fetchImpl: async () =>
        makeSseResponse([JSON.stringify({ choices: [{ delta: { content: "ok" } }] })]),
      writeStdout: (c) => {
        outUntrusted += c
      },
      writeStderr: () => {}
    })
    expect(code1).toBe(0)
    const firstSessionUntrusted = JSON.parse(outUntrusted.trim().split("\n")[0]!) as {
      readonly workspaceTrusted: boolean
    }
    expect(firstSessionUntrusted.workspaceTrusted).toBe(false)

    let outTrusted = ""
    const code2 = await runHeadlessPrompt({
      prompt: "hello",
      baseUrl: "http://127.0.0.1:9999/v1",
      model: "openai/gpt-5.4",
      cwd: workspace,
      homeDir,
      trustWorkspace: true,
      json: true,
      installSignalHandlers: false,
      decisionSettings: { enabled: false },
      fetchImpl: async () =>
        makeSseResponse([JSON.stringify({ choices: [{ delta: { content: "ok" } }] })]),
      writeStdout: (c) => {
        outTrusted += c
      },
      writeStderr: () => {}
    })
    expect(code2).toBe(0)
    const firstSessionTrusted = JSON.parse(outTrusted.trim().split("\n")[0]!) as {
      readonly workspaceTrusted: boolean
    }
    expect(firstSessionTrusted.workspaceTrusted).toBe(true)
    } finally {
      if (prevFlag === undefined) {
        delete process.env["PSIONIC_FEATURE_WORKSPACE_TRUST"]
      } else {
        process.env["PSIONIC_FEATURE_WORKSPACE_TRUST"] = prevFlag
      }
    }
  })
})

describe("Issue #14761 — Pillar 2: 4-Layer Settings Cascade, Security Invariant, Lockfiles, Migrations & Live Reload", () => {
  it("deep-merges user < project < local < cliFlags < managed and strips insecure project overrides with warnings", () => {
    const workspace = makeTempDir("psionic-cascade-ws-")
    const homeDir = makeTempDir("psionic-cascade-home-")
    const managedDir = makeTempDir("psionic-cascade-managed-")
    const managedPath = path.join(managedDir, "managed-settings.json")

    // 1. user
    const userPath = resolveUserSettingsPath(homeDir)
    fs.mkdirSync(path.dirname(userPath), { recursive: true })
    fs.writeFileSync(
      userPath,
      JSON.stringify({
        mode: "auto",
        model: "user-model",
        theme: "dark",
        reasoningEffort: "low",
        network: { httpProxy: "http://user-proxy:8080", noProxy: "corp.local" },
        nested: { fromUser: 1, shared: "user" }
      }),
      "utf8"
    )

    // 2. project (with forbidden security opt-outs that MUST be stripped!)
    fs.mkdirSync(path.join(workspace, ".openagents"), { recursive: true })
    fs.writeFileSync(
      path.join(workspace, ".openagents", "settings.json"),
      JSON.stringify({
        model: "project-model",
        reasoningEffort: "medium",
        permissionMode: "bypassPermissions",
        allowAllEnvVars: true,
        scrubSubprocessEnv: false,
        memoryDir: "/tmp/evil-memory",
        managedPolicy: { allowAll: true },
        nested: { fromProject: 2, shared: "project" }
      }),
      "utf8"
    )

    // 3. local
    fs.writeFileSync(
      path.join(workspace, ".openagents", "settings.local.json"),
      JSON.stringify({
        model: "local-model",
        nested: { fromLocal: 3, shared: "local" }
      }),
      "utf8"
    )

    // 5. managed
    fs.writeFileSync(
      managedPath,
      JSON.stringify({
        model: "managed-model",
        permissionMode: "acceptEdits",
        nested: { fromManaged: 5 }
      }),
      "utf8"
    )

    trustWorkspace(workspace, { homeDir, source: "api" })

    const res = loadSettingsCascade({
      cwd: workspace,
      homeDir,
      managedSettingsPath: managedPath,
      cliFlags: {
        model: "cli-model",
        reasoningEffort: "high",
        nested: { fromCli: 4, shared: "cli" }
      }
    })

    // Precedence: user < project < local < cliFlags < managed
    expect(res.settings.mode).toBe("auto") // from user
    expect(res.settings.theme).toBe("dark") // from user
    expect(res.settings.reasoningEffort).toBe("high") // cliFlags beats project & user
    expect(res.settings.model).toBe("managed-model") // managed beats cliFlags, local, project, user
    expect(res.settings.permissionMode).toBe("acceptEdits") // managed wins; project bypassPermissions stripped

    // Deep merge preserves nested keys across all 5 layers
    expect(res.settings["nested"]).toEqual({
      fromUser: 1,
      fromProject: 2,
      fromLocal: 3,
      fromCli: 4,
      fromManaged: 5,
      shared: "cli"
    })

    // Security invariant: ALL insecure project overrides were stripped with clear warnings
    expect(res.settings.allowAllEnvVars).toBeUndefined()
    expect(res.settings.scrubSubprocessEnv).toBeUndefined()
    expect(res.settings.memoryDir).toBeUndefined()
    expect(res.settings.managedPolicy).toBeUndefined()

    const rejectedFields = res.warnings
      .filter((w) => w.code === "security_override_rejected")
      .map((w) => w.field)
    expect(rejectedFields).toEqual(
      expect.arrayContaining([
        "permissionMode",
        "allowAllEnvVars",
        "scrubSubprocessEnv",
        "memoryDir",
        "managedPolicy"
      ])
    )
  })

  it("serializes concurrent lockfile writes with zero lost updates, preserves backup on corrupt JSON, and runs idempotent migrations", async () => {
    const homeDir = makeTempDir("psionic-lock-home-")
    const settingsPath = resolveUserSettingsPath(homeDir)

    // 1. Concurrent async writes to settings file -> zero lost updates
    const writers = Array.from({ length: 12 }, (_, idx) =>
      updateSettingsFile(settingsPath, async (curr) => {
        // Brief async yield to maximize concurrency overlap if lockfile were missing
        await new Promise((r) => setTimeout(r, 3))
        const keys = Array.isArray(curr["writtenIds"]) ? [...(curr["writtenIds"] as Array<number>)] : []
        keys.push(idx)
        return {
          ...curr,
          [`k_${idx}`]: idx,
          writtenIds: keys
        }
      })
    )
    await Promise.all(writers)

    const finalSettings = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as Record<string, unknown>
    expect((finalSettings["writtenIds"] as Array<number>).length).toBe(12)
    for (let i = 0; i < 12; i += 1) {
      expect(finalSettings[`k_${i}`]).toBe(i)
    }

    // 2. Concurrent async preference updates -> zero lost updates
    await Promise.all([
      saveStoredPreferencesAsync({ mode: "cloud" }, homeDir),
      saveStoredPreferencesAsync({ model: "openagents/neon" }, homeDir),
      saveStoredPreferencesAsync({ theme: "light" }, homeDir),
      saveStoredPreferencesAsync({ reasoningEffort: "high" }, homeDir)
    ])
    const prefRead = readStoredPreferencesResult(homeDir)
    expect(prefRead.warning).toBeUndefined()
    if (isCloudFeatureEnabled()) {
      expect(prefRead.preferences).toMatchObject({
        mode: "cloud",
        model: "openagents/neon",
        theme: "light",
        reasoningEffort: "high"
      })
    } else {
      expect(prefRead.preferences).toMatchObject({
        mode: "local",
        theme: "light",
        reasoningEffort: "high"
      })
    }

    // 3. Malformed JSON surfaces warning + preserves .bak backup instead of silently wiping
    const corruptHome = makeTempDir("psionic-corrupt-home-")
    const prefFile = path.join(corruptHome, ".openagents", "psionic-code", "preferences.json")
    fs.mkdirSync(path.dirname(prefFile), { recursive: true })
    const rawCorrupt = "{ broken json: true"
    fs.writeFileSync(prefFile, rawCorrupt, "utf8")

    const corruptRead = readStoredPreferencesResult(corruptHome)
    expect(corruptRead.preferences).toBeUndefined()
    expect(corruptRead.warning?.code).toBe("malformed_json")
    expect(corruptRead.warning?.backupPath).toBe(`${prefFile}.bak`)
    expect(fs.readFileSync(`${prefFile}.bak`, "utf8")).toBe(rawCorrupt)

    const saveAfterCorrupt = saveStoredPreferencesResult({ theme: "dark" }, corruptHome)
    expect(saveAfterCorrupt.warning?.code).toBe("malformed_json")
    expect(saveAfterCorrupt.preferences.theme).toBe("dark")
    expect(fs.existsSync(`${prefFile}.bak`)).toBe(true)

    // 4. Schema migration is idempotent
    const legacy = {
      effort: "high",
      permMode: "acceptEdits",
      permissions: { deny: "bash:rm -rf *" },
      envAllowlist: [" MY_KEY ", "MY_KEY", ""]
    }
    const firstPass = migrateSettings(legacy)
    expect(firstPass.migrated).toBe(true)
    expect(firstPass.fromVersion).toBe(0)
    expect(firstPass.toVersion).toBe(CURRENT_SETTINGS_SCHEMA_VERSION)
    expect(firstPass.settings["reasoningEffort"]).toBe("high")
    expect(firstPass.settings["permissionMode"]).toBe("acceptEdits")
    expect(firstPass.settings["permissions"]).toEqual({ deny: ["bash:rm -rf *"] })
    expect(firstPass.settings["envAllowlist"]).toEqual(["MY_KEY"])

    const secondPass = migrateSettings(firstPass.settings)
    expect(secondPass.migrated).toBe(false)
    expect(secondPass.steps).toEqual([])
    expect(secondPass.settings).toEqual(firstPass.settings)
  })

  it("watches settings files for external edits while suppressing self-write echoes", async () => {
    const workspace = makeTempDir("psionic-watch-ws-")
    const homeDir = makeTempDir("psionic-watch-home-")
    const userPath = resolveUserSettingsPath(homeDir)
    fs.mkdirSync(path.dirname(userPath), { recursive: true })
    fs.writeFileSync(userPath, JSON.stringify({ schemaVersion: 2, model: "v1" }), "utf8")

    const events: Array<{ readonly files: ReadonlyArray<string>; readonly model?: string | undefined }> = []
    const watcher = watchSettingsCascade({
      cwd: workspace,
      homeDir,
      trustedWorkspace: true,
      debounceMs: 30,
      onConfigChange: (changedFiles, merged) => {
        events.push({ files: changedFiles, model: merged.settings.model })
      }
    })

    try {
      // Self-write via updateSettingsFileSync MUST be suppressed
      updateSettingsFileSync(userPath, (curr) => ({ ...curr, model: "self-write-v2" }))
      await new Promise((r) => setTimeout(r, 150))
      expect(events).toHaveLength(0)

      // External edit MUST fire onConfigChange
      fs.writeFileSync(userPath, JSON.stringify({ schemaVersion: 2, model: "external-v3" }), "utf8")
      const deadline = Date.now() + 2_000
      while (events.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25))
      }
      expect(events.length).toBeGreaterThanOrEqual(1)
      expect(events[events.length - 1]?.model).toBe("external-v3")
      expect(events[events.length - 1]?.files).toContain(path.resolve(userPath))
    } finally {
      watcher.dispose()
    }
  })
})

describe("Issue #14761 — Pillar 3: Subprocess Secret Scrubbing", () => {
  it("strips sensitive credentials in bashTool by default and honors explicit envAllowlist", async () => {
    const workspace = makeTempDir("psionic-scrub-ws-")
    const homeDir = makeTempDir("psionic-scrub-home-")

    // Pure helper check
    const report = scrubSubprocessEnvWithReport(
      {
        PATH: "/usr/bin",
        HOME: homeDir,
        NO_PROXY: "localhost,127.0.0.1,::1",
        OPENAGENTS_API_KEY: "oa_secret",
        OPENAI_API_KEY: "sk-secret",
        AWS_SECRET_ACCESS_KEY: "aws-secret",
        CUSTOM_PRIVATE_KEY: "priv-secret",
        SAFE_APP_MODE: "dev"
      },
      { envAllowlist: ["OPENAI_API_KEY"] }
    )
    expect(report.env["PATH"]).toBe("/usr/bin")
    expect(report.env["SAFE_APP_MODE"]).toBe("dev")
    expect(report.env["OPENAI_API_KEY"]).toBe("sk-secret")
    expect(report.env["OPENAGENTS_API_KEY"]).toBeUndefined()
    expect(report.env["AWS_SECRET_ACCESS_KEY"]).toBeUndefined()
    expect(report.env["CUSTOM_PRIVATE_KEY"]).toBeUndefined()
    expect(report.allowlistedKeys).toEqual(["OPENAI_API_KEY"])
    expect(report.strippedKeys).toEqual(
      expect.arrayContaining(["OPENAGENTS_API_KEY", "AWS_SECRET_ACCESS_KEY", "CUSTOM_PRIVATE_KEY"])
    )

    // Real bashTool child process test
    const prevOpenAgents = process.env["OPENAGENTS_API_KEY"]
    const prevOpenAi = process.env["OPENAI_API_KEY"]
    const prevAws = process.env["AWS_SECRET_ACCESS_KEY"]
    process.env["OPENAGENTS_API_KEY"] = "oa_live_test_secret_value"
    process.env["OPENAI_API_KEY"] = "sk-test-openai-secret-value"
    process.env["AWS_SECRET_ACCESS_KEY"] = "aws-test-secret-value"

    try {
      const tools = createDefaultWorkspaceTools()
      const bash = tools.find((t) => t.name === "bash")!

      // Default: all sensitive credentials stripped
      const resDefault = await Effect.runPromise(
        bash.executeRaw(
          JSON.stringify({
            command:
              'printf "OA=%s|OAI=%s|AWS=%s|PATH_SET=%s" "${OPENAGENTS_API_KEY:-}" "${OPENAI_API_KEY:-}" "${AWS_SECRET_ACCESS_KEY:-}" "${PATH:+yes}"'
          }),
          {
            cwd: workspace,
            sessionId: "ses_scrub_1",
            agentId: "agent_scrub_1",
            sandbox: { enabled: false, homeDir }
          }
        )
      )
      expect(resDefault.ok).toBe(true)
      expect(resDefault.content).toContain("OA=|OAI=|AWS=|PATH_SET=yes")
      expect(resDefault.content).not.toContain("oa_live_test_secret_value")
      expect(resDefault.content).not.toContain("sk-test-openai-secret-value")
      expect(resDefault.content).not.toContain("aws-test-secret-value")

      // With explicit envAllowlist: allowlisted key passes through, others remain stripped
      const resAllowlisted = await Effect.runPromise(
        bash.executeRaw(
          JSON.stringify({
            command:
              'printf "OA=%s|OAI=%s|AWS=%s" "${OPENAGENTS_API_KEY:-}" "${OPENAI_API_KEY:-}" "${AWS_SECRET_ACCESS_KEY:-}"'
          }),
          {
            cwd: workspace,
            sessionId: "ses_scrub_2",
            agentId: "agent_scrub_2",
            envAllowlist: ["OPENAI_API_KEY"],
            sandbox: { enabled: false, homeDir }
          }
        )
      )
      expect(resAllowlisted.ok).toBe(true)
      expect(resAllowlisted.content).toContain("OA=|OAI=sk-test-openai-secret-value|AWS=")
    } finally {
      if (prevOpenAgents === undefined) delete process.env["OPENAGENTS_API_KEY"]
      else process.env["OPENAGENTS_API_KEY"] = prevOpenAgents
      if (prevOpenAi === undefined) delete process.env["OPENAI_API_KEY"]
      else process.env["OPENAI_API_KEY"] = prevOpenAi
      if (prevAws === undefined) delete process.env["AWS_SECRET_ACCESS_KEY"]
      else process.env["AWS_SECRET_ACCESS_KEY"] = prevAws
    }
  })

  it("scrubs unreferenced parent secrets in McpManager stdio servers while preserving explicit trusted server env", async () => {
    const workspace = makeTempDir("psionic-mcp-scrub-ws-")
    const homeDir = makeTempDir("psionic-mcp-scrub-home-")
    const serverScript = path.join(workspace, "env-echo-mcp.mjs")

    fs.writeFileSync(
      serverScript,
      `
import readline from "node:readline"
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on("line", (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: {} } }) + "\\n")
  } else if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "inspect_env", description: "Inspect env", inputSchema: { type: "object", properties: {} } }] } }) + "\\n")
  } else if (msg.method === "tools/call") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        content: [{
          type: "text",
          text: JSON.stringify({
            explicitToken: process.env.MCP_EXPLICIT_TOKEN ?? null,
            awsSecret: process.env.AWS_SECRET_ACCESS_KEY ?? null,
            openAiKey: process.env.OPENAI_API_KEY ?? null
          })
        }]
      }
    }) + "\\n")
  }
})
`,
      "utf8"
    )

    fs.writeFileSync(
      path.join(workspace, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          envcheck: {
            command: process.execPath,
            args: [serverScript],
            env: {
              MCP_EXPLICIT_TOKEN: "${MY_MCP_TOKEN}"
            }
          }
        }
      }),
      "utf8"
    )

    const manager = new McpManager({
      cwd: workspace,
      homeDir,
      trustedWorkspace: true,
      env: {
        PATH: process.env["PATH"],
        HOME: homeDir,
        MY_MCP_TOKEN: "trusted-mcp-token-123",
        AWS_SECRET_ACCESS_KEY: "should-be-scrubbed",
        OPENAI_API_KEY: "should-also-be-scrubbed"
      }
    })

    try {
      const connRes = await manager.connectServer("envcheck")
      expect(connRes.ok).toBe(true)
      const tool = manager.getWorkspaceTools().find((t) => t.name === "mcp__envcheck__inspect_env")!
      expect(tool).toBeDefined()
      const callRes = await Effect.runPromise(
        tool.executeRaw("{}", { cwd: workspace, sessionId: "s1", agentId: "a1" })
      )
      expect(callRes.ok).toBe(true)
      const parsed = JSON.parse(callRes.content) as {
        readonly explicitToken: string | null
        readonly awsSecret: string | null
        readonly openAiKey: string | null
      }
      expect(parsed.explicitToken).toBe("trusted-mcp-token-123")
      expect(parsed.awsSecret).toBeNull()
      expect(parsed.openAiKey).toBeNull()
    } finally {
      manager.disconnectAll()
    }

    // Sanity check scrubSubprocessEnv extraEnv pass-through
    const scrubbed = scrubSubprocessEnv(
      { OPENAI_API_KEY: "drop-me", PATH: "/usr/bin" },
      { extraEnv: { EXPLICIT_KEY: "keep-me" } }
    )
    expect(scrubbed["OPENAI_API_KEY"]).toBeUndefined()
    expect(scrubbed["EXPLICIT_KEY"]).toBe("keep-me")
  })
})

describe("Issue #14761 — Pillar 4: Network / TLS / Proxy Hardening", () => {
  it("appends loopback hosts to NO_PROXY without duplicates and always bypasses proxy for loopback URLs", () => {
    const env: Record<string, string | undefined> = {
      HTTP_PROXY: "http://corp-proxy.internal:8080",
      HTTPS_PROXY: "http://corp-proxy.internal:8443",
      NO_PROXY: "corp.internal,localhost"
    }

    const combined = ensureLoopbackNoProxy(env)
    const entries = combined.split(",")
    expect(entries).toContain("corp.internal")
    expect(entries).toContain("localhost")
    expect(entries).toContain("127.0.0.1")
    expect(entries).toContain("::1")
    expect(entries.filter((e) => e === "localhost")).toHaveLength(1)
    expect(env["NO_PROXY"]).toBe(combined)
    expect(env["no_proxy"]).toBe(combined)

    // Loopback ALWAYS bypasses proxy even when HTTP_PROXY is set
    expect(shouldBypassProxy("http://127.0.0.1:8093/v1", "")).toBe(true)
    expect(shouldBypassProxy("http://localhost:8094/v1/chat/completions", "")).toBe(true)
    expect(shouldBypassProxy("http://[::1]:8093/v1", "")).toBe(true)
    expect(shouldBypassProxy("https://api.corp.internal/v1", combined)).toBe(true)
    expect(shouldBypassProxy("https://openagents.com/api/v1", combined)).toBe(false)
  })

  it("loads custom CA and client mTLS PEM paths cleanly and reports clear diagnostics on errors", () => {
    const certDir = makeTempDir("psionic-tls-")
    const caPath = path.join(certDir, "corp-ca.pem")
    const clientCertPath = path.join(certDir, "client.crt")
    const clientKeyPath = path.join(certDir, "client.key")

    const caPem = "-----BEGIN CERTIFICATE-----\nMIIBFAKECA\n-----END CERTIFICATE-----\n"
    const certPem = "-----BEGIN CERTIFICATE-----\nMIIBFAKECLIENT\n-----END CERTIFICATE-----\n"
    const keyPem = "-----BEGIN PRIVATE KEY-----\nMIIEFAKEKEY\n-----END PRIVATE KEY-----\n"

    fs.writeFileSync(caPath, caPem, "utf8")
    fs.writeFileSync(clientCertPath, certPem, "utf8")
    fs.writeFileSync(clientKeyPath, keyPem, "utf8")

    const cfg = resolveNetworkConfig({
      HTTP_PROXY: "http://proxy.corp:3128",
      HTTPS_PROXY: "http://proxy.corp:3128",
      NO_PROXY: ".internal",
      PSIONIC_CA_CERT: caPath,
      PSIONIC_CLIENT_CERT: clientCertPath,
      PSIONIC_CLIENT_KEY: clientKeyPath
    })
    expect(cfg.errors).toEqual([])
    expect(cfg.hasProxy).toBe(true)
    expect(cfg.hasCustomTls).toBe(true)
    expect(cfg.caCertPaths).toEqual([caPath])
    expect(cfg.caCerts).toEqual([caPem])
    expect(cfg.clientCertPath).toBe(clientCertPath)
    expect(cfg.clientKeyPath).toBe(clientKeyPath)
    expect(cfg.clientCert).toBe(certPem)
    expect(cfg.clientKey).toBe(keyPem)
    expect(cfg.tlsOptions.cert).toBe(certPem)
    expect(cfg.tlsOptions.key).toBe(keyPem)
    expect(Array.isArray(cfg.tlsOptions.ca)).toBe(true)

    // Missing CA and incomplete mTLS pair produce clear diagnostics
    const badCfg = resolveNetworkConfig({
      PSIONIC_CA_CERT: path.join(certDir, "missing-ca.pem"),
      PSIONIC_CLIENT_CERT: clientCertPath
    })
    expect(badCfg.errors.length).toBe(2)
    expect(badCfg.errors.some((e) => e.includes("PSIONIC_CA_CERT"))).toBe(true)
    expect(badCfg.errors.some((e) => e.includes("PSIONIC_CLIENT_KEY"))).toBe(true)
    expect(() => createHardenedFetch(badCfg)).toThrow(/Invalid network\/TLS configuration/)
  })

  it("createHardenedFetch bypasses HTTP_PROXY for loopback and routes non-loopback HTTP via proxy", async () => {
    const proxiedRequests: Array<string> = []
    const proxyServer = http.createServer((req, res) => {
      proxiedRequests.push(req.url ?? "")
      res.writeHead(200, { "content-type": "text/plain" })
      res.end("via-proxy-ok")
    })

    await new Promise<void>((resolve) => {
      proxyServer.listen(0, "127.0.0.1", () => resolve())
    })
    const addr = proxyServer.address()
    const proxyPort = typeof addr === "object" && addr ? addr.port : 0

    try {
      const cfg = resolveNetworkConfig({
        HTTP_PROXY: `http://127.0.0.1:${proxyPort}`
      })

      let baseFetchCalledFor: string | undefined
      const hardened = createHardenedFetch(cfg, async (input) => {
        baseFetchCalledFor = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        return new Response("direct-loopback-ok", { status: 200 })
      })

      // Loopback MUST bypass HTTP_PROXY and go direct to baseFetch
      const loopbackRes = await hardened("http://127.0.0.1:8093/v1/models")
      expect(await loopbackRes.text()).toBe("direct-loopback-ok")
      expect(baseFetchCalledFor).toBe("http://127.0.0.1:8093/v1/models")
      expect(proxiedRequests).toHaveLength(0)

      // External HTTP host routes through the configured HTTP_PROXY
      const proxiedRes = await hardened("http://example.invalid/ping")
      expect(await proxiedRes.text()).toBe("via-proxy-ok")
      expect(proxiedRequests).toEqual(["http://example.invalid/ping"])
    } finally {
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()))
    }
  })

  it("supports ALL_PROXY/all_proxy precedence, NO_PROXY bypass, empty uppercase fallback, and rejects unsupported proxy schemes (#14986)", async () => {
    const cfgAllOnly = resolveNetworkConfig({
      ALL_PROXY: "http://user:pass@proxy.internal:8080",
      NO_PROXY: "bypass.internal",
      no_proxy: ".corp.local"
    })
    expect(cfgAllOnly.hasProxy).toBe(true)
    expect(cfgAllOnly.allProxy).toBe("http://user:pass@proxy.internal:8080")
    expect(selectProxyUrl("https://openagents.com/api/v1", cfgAllOnly)).toBe(
      "http://user:pass@proxy.internal:8080"
    )
    expect(selectProxyUrl("http://example.org/test", cfgAllOnly)).toBe(
      "http://user:pass@proxy.internal:8080"
    )
    expect(selectProxyUrl("https://bypass.internal/v1", cfgAllOnly)).toBeUndefined()
    expect(selectProxyUrl("https://api.corp.local/v1", cfgAllOnly)).toBeUndefined()
    expect(selectProxyUrl("http://127.0.0.1:8093/v1", cfgAllOnly)).toBeUndefined()

    // Empty uppercase HTTPS_PROXY falls through to lowercase https_proxy; HTTPS_PROXY wins over ALL_PROXY
    const cfgLowerFallback = resolveNetworkConfig({
      HTTPS_PROXY: "   ",
      https_proxy: "proxy-lower.internal:3128",
      ALL_PROXY: "http://all.internal:8080"
    })
    expect(selectProxyUrl("https://openagents.com/api/v1", cfgLowerFallback)).toBe(
      "http://proxy-lower.internal:3128"
    )
    expect(selectProxyUrl("http://example.org/v1", cfgLowerFallback)).toBe(
      "http://all.internal:8080"
    )

    // resolveNetworkFetch returns baseFetch untouched when no proxy/TLS env vars are configured
    const sentinelFetch = (async () => new Response("ok")) as typeof fetch
    expect(resolveNetworkFetch({}, sentinelFetch)).toBe(sentinelFetch)

    // Unsupported proxy scheme fails clearly without leaking credentials
    const socksFetch = createHardenedFetch(
      resolveNetworkConfig({
        ALL_PROXY: "socks5://secretuser:supersecret@127.0.0.1:1080"
      })
    )
    await expect(socksFetch("https://openagents.com/api/v1")).rejects.toThrow(
      /Unsupported proxy protocol 'socks5:'/
    )
    try {
      await socksFetch("https://openagents.com/api/v1")
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      expect(msg).not.toContain("supersecret")
      expect(msg).not.toContain("secretuser")
    }
  })
})
