import { PassThrough } from "node:stream"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import {
  buildCliSettingsContext,
  createCliWorkspaceTrustPrompter,
  formatHelp,
  main,
  parseCliArgs,
  resolveEffectiveSystemPrompt
} from "../src/cli.ts"
import { getPsionicFeatureFlags } from "../src/features.ts"
import { detectNonTtyAutoPrint } from "../src/modes/headless.ts"
import { resolveMcpManagerConfigOptions } from "../src/modes/mcpCli.ts"
import {
  clearActiveCliSettingsContext,
  loadSettingsCascade,
  parseSettingSources,
  readPsionicEnvOverrides,
  resolveBareIsolationPolicy,
  resolvePsionicConfigDir,
  resolveUserSettingsPath,
  setActiveCliSettingsContext
} from "../src/runtime/settingsCascade.ts"
import { resolveWorkspaceTrustGate } from "../src/runtime/trust.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const mockEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

afterEach(() => {
  clearActiveCliSettingsContext()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup
    }
  }
})

describe("W2A — Verified CLI Wiring Bug Fixes", () => {
  it("preserves --permission-mode in interactive TUI launch and bridges it into ChatSession via settingsCascade", () => {
    const workspace = makeTempDir("psionic-w2a-perm-ws-")
    const homeDir = makeTempDir("psionic-w2a-perm-home-")

    const parsed = parseCliArgs(["--permission-mode", "plan", "--model", "local/pq4a"])
    expect(parsed.mode).toBe("tui")
    expect(parsed.permissionMode).toBe("plan")
    expect(parsed.model).toBe("local/pq4a")

    const parsedDanger = parseCliArgs(["--dangerously-skip-permissions"])
    expect(parsedDanger.mode).toBe("tui")
    expect(parsedDanger.dangerouslySkipPermissions).toBe(true)
    expect(parsedDanger.permissionMode).toBe("bypassPermissions")

    // Bridge active CLI settings context into ChatSession (mirrors cli.ts main() before launchChatTui)
    setActiveCliSettingsContext(buildCliSettingsContext(parsed, { env: {} }))
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      [],
      workspace,
      undefined,
      {
        homeDir,
        trustedWorkspace: true,
        decisionSettings: { enabled: false }
      }
    )
    expect(session.getPermissionMode()).toBe("plan")
  })

  it("preserves --resume, -r, and -c/--continue in -p headless mode and TUI mode", () => {
    const p1 = parseCliArgs(["-p", "follow up", "--resume", "sess_abc123"])
    expect(p1.mode).toBe("print")
    expect(p1.resume).toBe("sess_abc123")
    expect(p1.prompt).toBe("follow up")

    const p2 = parseCliArgs(["-p", "continue work", "-c"])
    expect(p2.mode).toBe("print")
    expect(p2.continueSession).toBe(true)
    expect(p2.resume).toBe("latest")

    const p3 = parseCliArgs(["-r", "sess_xyz", "-p", "check tests"])
    expect(p3.mode).toBe("print")
    expect(p3.resume).toBe("sess_xyz")

    const p4 = parseCliArgs(["--resume=sess_eq", "-p", "hi"])
    expect(p4.mode).toBe("print")
    expect(p4.resume).toBe("sess_eq")

    const t1 = parseCliArgs(["-c"])
    expect(t1.mode).toBe("tui")
    expect(t1.continueSession).toBe(true)
    expect(t1.resume).toBe("latest")

    const t2 = parseCliArgs(["-r"])
    expect(t2.mode).toBe("tui")
    expect(t2.resume).toBe("latest")
  })

  it("wires promptForWorkspaceTrust via createWorkspaceTrustPrompter & inspectTrustDialogRisks", async () => {
    const workspace = makeTempDir("psionic-w2a-trust-ws-")
    const homeDir = makeTempDir("psionic-w2a-trust-home-")

    fs.writeFileSync(
      path.join(workspace, ".mcp.json"),
      JSON.stringify({ mcpServers: { docs_srv: { command: "node", args: ["-v"] } } }),
      "utf8"
    )
    fs.mkdirSync(path.join(workspace, ".psionic"), { recursive: true })
    fs.writeFileSync(
      path.join(workspace, ".psionic", "settings.json"),
      JSON.stringify({ theme: "dark" }),
      "utf8"
    )

    // 1. Safe-mode choice ("2") leaves workspace untrusted
    const outputSafe: Array<string> = []
    const decisionsSafe: Array<string> = []
    const safePrompter = createCliWorkspaceTrustPrompter({
      write: (chunk) => outputSafe.push(chunk),
      readLine: async () => "2",
      onDecision: (d) => decisionsSafe.push(d.action)
    })
    const gateSafe = await resolveWorkspaceTrustGate(workspace, {
      homeDir,
      env: {},
      headless: false,
      workspaceTrustEnabled: true,
      promptForTrust: (req) => safePrompter({ cwd: req.cwd, canonicalPath: req.canonicalPath })
    })
    expect(gateSafe.trusted).toBe(false)
    expect(decisionsSafe).toEqual(["safe-mode"])
    expect(outputSafe.join("")).toContain(".mcp.json")
    expect(outputSafe.join("")).toContain("docs_srv")

    // 2. Trust choice ("1") trusts and persists canonical workspace path
    const decisionsTrust: Array<string> = []
    const trustPrompter = createCliWorkspaceTrustPrompter({
      write: () => {},
      readLine: async () => "1",
      onDecision: (d) => decisionsTrust.push(d.action)
    })
    const gateTrusted = await resolveWorkspaceTrustGate(workspace, {
      homeDir,
      env: {},
      headless: false,
      workspaceTrustEnabled: true,
      promptForTrust: (req) => trustPrompter({ cwd: req.cwd, canonicalPath: req.canonicalPath })
    })
    expect(gateTrusted.trusted).toBe(true)
    expect(gateTrusted.source).toBe("interactive")
    expect(decisionsTrust).toEqual(["trust"])
  })

  it("parses headless --input-format=stream-json, --include-partial-messages, and --include-hook-events", () => {
    const parsed = parseCliArgs([
      "--input-format=stream-json",
      "--output-format=stream-json",
      "--include-partial-messages",
      "--include-hook-events"
    ])
    expect(parsed.mode).toBe("print")
    expect(parsed.inputFormat).toBe("stream-json")
    expect(parsed.outputFormat).toBe("stream-json")
    expect(parsed.includePartialMessages).toBe(true)
    expect(parsed.includeHookEvents).toBe(true)

    const noPartial = parseCliArgs(["-p", "hi", "--no-include-partial-messages"])
    expect(noPartial.mode).toBe("print")
    expect(noPartial.includePartialMessages).toBe(false)

    expect(parseCliArgs(["-p", "hi", "--input-format=xml"]).mode).toBe("error")
  })

  it("auto-detects non-TTY piped stdin print mode and fails closed on missing --mcp-config or non-git --worktree", async () => {
    const piped = new PassThrough()
    const detectPromise = detectNonTtyAutoPrint({
      stdin: piped,
      stdinIsTTY: false,
      stdoutIsTTY: true,
      explicitPrintFlag: false,
      peekTimeoutMs: 500
    })
    piped.end("explain this error\n")
    const detected = await detectPromise
    expect(detected.shouldAutoPrint).toBe(true)
    expect(detected.reason).toBe("piped-stdin")
    expect(detected.stdinText).toContain("explain this error")

    const nonGitDir = makeTempDir("psionic-w2a-nongit-")
    const stderrChunks: Array<string> = []
    const origErr = process.stderr.write.bind(process.stderr)
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
      return true
    }) as typeof process.stderr.write

    try {
      const wtCode = await main(["-p", "hi", "--cwd", nonGitDir, "-w", "feat"])
      expect(wtCode).toBe(2)

      stderrChunks.length = 0
      const mcpCode = await main(["-p", "hi", "--cwd", nonGitDir, "--mcp-config", "missing.json"])
      expect(mcpCode).toBe(2)
      expect(stderrChunks.join("")).toContain("not found")
    } finally {
      process.stderr.write = origErr
    }
  })
})

describe("W2A — All P0/P1 CLI Flags & System Prompt File Resolution", () => {
  it("parses session, model, prompt, tool, permission, MCP, workspace, agent, plugin, settings, worktree, tmux & debug flags", () => {
    const parsed = parseCliArgs([
      "-p",
      "run full audit",
      "-c",
      "--fork-session",
      "--session-id",
      "550e8400-e29b-41d4-a716-446655440000",
      "-n",
      "audit-run",
      "--no-session-persistence",
      "--model=local/pq4a",
      "--fallback-model",
      "local/psionic-inkling-2-mini",
      "--effort",
      "max",
      "--system-prompt",
      "Base prompt",
      "--append-system-prompt",
      "Extra rule 1",
      "--append-system-prompt=Extra rule 2",
      "--allowedTools",
      "read,grep",
      "--allowed-tools=bash:git *",
      "--disallowedTools",
      "webfetch",
      "--tools",
      "read,edit,bash",
      "--allow-dangerously-skip-permissions",
      "--permission-prompt-tool",
      "mcp__approver__approve",
      "--mcp-config",
      '{"mcpServers":{"demo":{"command":"node","args":["-v"]}}}',
      "--strict-mcp-config",
      "--add-dir",
      "/tmp/extra-a",
      "--add-dir=/tmp/extra-b,/tmp/extra-c",
      "--agents",
      '{"reviewer":{"description":"Reviews diffs"}}',
      "--agent",
      "reviewer",
      "--plugin-dir",
      "/tmp/plug-a",
      "--plugin-dir=/tmp/plug-b",
      "--settings",
      '{"theme":"light"}',
      "--setting-sources",
      "user,local",
      "-w",
      "feat-w2a",
      "--tmux=classic",
      "--verbose",
      "-d",
      "api,hooks",
      "--debug-file",
      "/tmp/psi-debug.log"
    ])

    expect(parsed.mode).toBe("print")
    expect(parsed.continueSession).toBe(true)
    expect(parsed.resume).toBe("latest")
    expect(parsed.forkSession).toBe(true)
    expect(parsed.sessionId).toBe("550e8400-e29b-41d4-a716-446655440000")
    expect(parsed.sessionName).toBe("audit-run")
    expect(parsed.noSessionPersistence).toBe(true)
    expect(parsed.model).toBe("local/pq4a")
    expect(parsed.fallbackModel).toBe("local/psionic-inkling-2-mini")
    expect(parsed.reasoningEffort).toBe("xhigh")
    expect(parsed.systemPrompt).toBe("Base prompt")
    expect(parsed.appendSystemPrompt).toBe("Extra rule 1\n\nExtra rule 2")
    expect(parsed.allowedTools).toEqual(["read", "grep", "bash:git *"])
    expect(parsed.disallowedTools).toEqual(["webfetch"])
    expect(parsed.tools).toEqual(["read", "edit", "bash"])
    expect(parsed.allowDangerouslySkipPermissions).toBe(true)
    expect(parsed.permissionPromptTool).toBe("mcp__approver__approve")
    expect(parsed.mcpConfigs).toEqual([
      '{"mcpServers":{"demo":{"command":"node","args":["-v"]}}}'
    ])
    expect(parsed.strictMcpConfig).toBe(true)
    expect(parsed.addDirs).toEqual(["/tmp/extra-a", "/tmp/extra-b", "/tmp/extra-c"])
    expect(parsed.agents).toEqual({ reviewer: { description: "Reviews diffs" } })
    expect(parsed.agent).toBe("reviewer")
    expect(parsed.pluginDirs).toEqual(["/tmp/plug-a", "/tmp/plug-b"])
    expect(parsed.settingsArgs).toEqual(['{"theme":"light"}'])
    expect(parsed.settingSources).toEqual(["user", "local"])
    expect(parsed.worktree).toBe("feat-w2a")
    expect(parsed.tmux).toBe("classic")
    expect(parsed.verbose).toBe(true)
    expect(parsed.debug).toBe("api,hooks")
    expect(parsed.debugFile).toBe("/tmp/psi-debug.log")
  })

  it("handles --tools empty string, bare -w/-d/-d2e, and validates malformed flag arguments", () => {
    const noTools = parseCliArgs(["-p", "hi", "--tools", ""])
    expect(noTools.mode).toBe("print")
    expect(noTools.tools).toEqual([])

    const bareFlags = parseCliArgs(["-w", "-d", "-d2e", "--tmux"])
    expect(bareFlags.mode).toBe("tui")
    expect(bareFlags.worktree).toBe(true)
    expect(bareFlags.debug).toBe(true)
    expect(bareFlags.debugToStderr).toBe(true)
    expect(bareFlags.tmux).toBe(true)

    // Multi-word prompt after -w is NOT swallowed as worktree name
    const promptAfterWorktree = parseCliArgs(["-w", "fix the parser bug"])
    expect(promptAfterWorktree.mode).toBe("tui")
    expect(promptAfterWorktree.worktree).toBe(true)
    expect(promptAfterWorktree.prompt).toBe("fix the parser bug")

    // Invalid flag values fail closed with mode: "error"
    expect(parseCliArgs(["--agents", "not-json"]).mode).toBe("error")
    expect(parseCliArgs(["--agents", "[1,2,3]"]).mode).toBe("error")
    expect(parseCliArgs(["--setting-sources", "user,bogus"]).mode).toBe("error")
    expect(parseCliArgs(["--session-id", "bad/id"]).mode).toBe("error")
    expect(parseCliArgs(["--tmux=invalid"]).mode).toBe("error")
  })

  it("resolves --system-prompt-file and --append-system-prompt-file cleanly without wiping default prompt on append-only", async () => {
    const dir = makeTempDir("psionic-w2a-prompts-")
    fs.writeFileSync(path.join(dir, "base.md"), "You are a strict auditor.", "utf8")
    fs.writeFileSync(path.join(dir, "extra.md"), "Always cite line numbers.", "utf8")

    // Replacement + append from files
    const both = await resolveEffectiveSystemPrompt(
      {
        systemPromptFile: "base.md",
        appendSystemPromptFile: "extra.md"
      },
      dir
    )
    expect(both.ok).toBe(true)
    if (both.ok) {
      expect(both.systemPrompt).toBe("You are a strict auditor.\n\nAlways cite line numbers.")
      expect(both.appendSystemPrompt).toBe("Always cite line numbers.")
    }

    // Append-only must leave systemPrompt undefined so default system prompt stays intact
    const appendOnly = await resolveEffectiveSystemPrompt(
      {
        appendSystemPrompt: "Inline extra.",
        appendSystemPromptFile: "extra.md"
      },
      dir
    )
    expect(appendOnly.ok).toBe(true)
    if (appendOnly.ok) {
      expect(appendOnly.systemPrompt).toBeUndefined()
      expect(appendOnly.appendSystemPrompt).toBe("Inline extra.\n\nAlways cite line numbers.")
    }

    // Missing file fails cleanly
    const missing = await resolveEffectiveSystemPrompt(
      { systemPromptFile: "does-not-exist.md" },
      dir
    )
    expect(missing.ok).toBe(false)
  })
})

describe("W2A — Settings Cascade: --bare Isolation, --settings, --setting-sources & Env Vars", () => {
  it("supports PSIONIC_CONFIG_DIR, PSIONIC_MODEL, PSIONIC_EFFORT_LEVEL, and PSIONIC_API_TIMEOUT_MS with proper precedence", () => {
    const workspace = makeTempDir("psionic-w2a-env-ws-")
    const homeDir = makeTempDir("psionic-w2a-env-home-")
    const customConfigDir = makeTempDir("psionic-w2a-config-dir-")
    const managedPath = path.join(makeTempDir("psionic-w2a-managed-"), "managed.json")

    // User settings placed inside PSIONIC_CONFIG_DIR (NOT homeDir/.openagents/psionic-code)
    fs.writeFileSync(
      path.join(customConfigDir, "settings.json"),
      JSON.stringify({
        model: "local/from-config-dir",
        theme: "light",
        reasoningEffort: "low"
      }),
      "utf8"
    )
    fs.writeFileSync(
      managedPath,
      JSON.stringify({
        apiTimeoutMs: 90_000
      }),
      "utf8"
    )

    const env = {
      PSIONIC_CONFIG_DIR: customConfigDir,
      PSIONIC_MODEL: "local/from-env",
      PSIONIC_EFFORT_LEVEL: "max",
      PSIONIC_API_TIMEOUT_MS: "45000"
    }

    const parsedEnv = readPsionicEnvOverrides(env)
    expect(parsedEnv).toEqual({
      configDir: path.resolve(customConfigDir),
      model: "local/from-env",
      effortLevel: "xhigh",
      apiTimeoutMs: 45_000
    })
    expect(resolvePsionicConfigDir({ homeDir, env })).toBe(path.resolve(customConfigDir))
    expect(resolveUserSettingsPath(homeDir, { env })).toBe(
      path.join(path.resolve(customConfigDir), "settings.json")
    )

    // Env overrides user file; CLI flags override env; managed overrides everything
    const cascade = loadSettingsCascade({
      cwd: workspace,
      homeDir,
      env,
      trustedWorkspace: true,
      cliFlags: { model: "local/from-cli" },
      managedSettingsPath: managedPath
    })
    expect(cascade.configDir).toBe(path.resolve(customConfigDir))
    expect(cascade.settings.theme).toBe("light") // loaded from PSIONIC_CONFIG_DIR/settings.json
    expect(cascade.settings.model).toBe("local/from-cli") // CLI > env > user
    expect(cascade.settings.reasoningEffort).toBe("xhigh") // env (max->xhigh) > user (low)
    expect(cascade.settings.apiTimeoutMs).toBe(90_000) // managed > env
  })

  it("enforces true --bare isolation while still honoring explicit --settings and enterprise managed policy", () => {
    const workspace = makeTempDir("psionic-w2a-bare-ws-")
    const homeDir = makeTempDir("psionic-w2a-bare-home-")
    const managedPath = path.join(makeTempDir("psionic-w2a-bare-managed-"), "managed.json")
    const extraSettingsFile = path.join(workspace, "override.json")

    // Populate user, project, local, extra, and managed layers
    const userPath = resolveUserSettingsPath(homeDir, { env: {} })
    fs.mkdirSync(path.dirname(userPath), { recursive: true })
    fs.writeFileSync(userPath, JSON.stringify({ theme: "light", model: "local/user-model" }), "utf8")

    fs.mkdirSync(path.join(workspace, ".psionic"), { recursive: true })
    fs.writeFileSync(
      path.join(workspace, ".psionic", "settings.json"),
      JSON.stringify({ reasoningEffort: "high", permissions: { allow: ["bash:npm test"] } }),
      "utf8"
    )
    fs.writeFileSync(
      path.join(workspace, ".psionic", "settings.local.json"),
      JSON.stringify({ decoderHarness: "peak" }),
      "utf8"
    )
    fs.writeFileSync(extraSettingsFile, JSON.stringify({ theme: "none" }), "utf8")
    fs.writeFileSync(managedPath, JSON.stringify({ permissionMode: "ask" }), "utf8")

    // Pure --bare skips user, project, and local layers, keeps managed policy
    const bareOnly = loadSettingsCascade({
      cwd: workspace,
      homeDir,
      env: {},
      trustedWorkspace: true,
      bare: true,
      managedSettingsPath: managedPath
    })
    expect(bareOnly.bare).toBe(true)
    expect(bareOnly.activeSources).toEqual([])
    expect(bareOnly.settings.theme).toBeUndefined()
    expect(bareOnly.settings.model).toBeUndefined()
    expect(bareOnly.settings.reasoningEffort).toBeUndefined()
    expect(bareOnly.settings.decoderHarness).toBeUndefined()
    expect(bareOnly.settings.permissionMode).toBe("ask") // managed policy never bypassed!
    expect(bareOnly.bareIsolation).toMatchObject({
      enabled: true,
      skipUserSettings: true,
      skipProjectSettings: true,
      skipLocalSettings: true,
      skipInstructions: true,
      skipHooks: true,
      skipPlugins: true,
      skipAutoMemory: true,
      skipLsp: true,
      skipMcpDiscovery: true,
      skipOnboarding: true
    })

    // --bare + explicit --settings (file + inline JSON) applies ONLY explicit settings + managed
    const bareWithExplicit = loadSettingsCascade({
      cwd: workspace,
      homeDir,
      env: {},
      trustedWorkspace: true,
      bare: true,
      extraSettings: [extraSettingsFile, '{"model":"local/explicit-inline"}'],
      managedSettingsPath: managedPath
    })
    expect(bareWithExplicit.settings.theme).toBe("none")
    expect(bareWithExplicit.settings.model).toBe("local/explicit-inline")
    expect(bareWithExplicit.settings.decoderHarness).toBeUndefined()
    expect(bareWithExplicit.settings.permissionMode).toBe("ask")

    // Explicit --mcp-config relaxes only skipMcpDiscovery in bareIsolation
    const bareWithMcp = resolveBareIsolationPolicy({ bare: true, hasExplicitMcpConfig: true })
    expect(bareWithMcp.skipMcpDiscovery).toBe(false)
    expect(bareWithMcp.skipHooks).toBe(true)
    expect(bareWithMcp.skipInstructions).toBe(true)
  })

  it("supports --setting-sources layer restriction and translates --allowedTools/--disallowedTools into CLI permission rules", () => {
    const workspace = makeTempDir("psionic-w2a-src-ws-")
    const homeDir = makeTempDir("psionic-w2a-src-home-")

    const userPath = resolveUserSettingsPath(homeDir, { env: {} })
    fs.mkdirSync(path.dirname(userPath), { recursive: true })
    fs.writeFileSync(userPath, JSON.stringify({ theme: "light", model: "local/user" }), "utf8")

    fs.mkdirSync(path.join(workspace, ".psionic"), { recursive: true })
    fs.writeFileSync(
      path.join(workspace, ".psionic", "settings.json"),
      JSON.stringify({ theme: "dark", reasoningEffort: "high" }),
      "utf8"
    )
    fs.writeFileSync(
      path.join(workspace, ".psionic", "settings.local.json"),
      JSON.stringify({ decoderHarness: "fast" }),
      "utf8"
    )

    const parsedSources = parseSettingSources("project,local")
    expect(parsedSources).toEqual({ ok: true, sources: ["project", "local"] })
    expect(parseSettingSources("")).toEqual({ ok: true, sources: [] })
    expect(parseSettingSources("invalid").ok).toBe(false)

    const cascade = loadSettingsCascade({
      cwd: workspace,
      homeDir,
      env: {},
      trustedWorkspace: true,
      settingSources: ["local"],
      cliFlags: {
        allowedTools: ["read", "bash:git status"],
        disallowedTools: ["webfetch"]
      }
    })
    expect(cascade.activeSources).toEqual(["local"])
    expect(cascade.settings.model).toBeUndefined() // user skipped
    expect(cascade.settings.reasoningEffort).toBeUndefined() // project skipped
    expect(cascade.settings.decoderHarness).toBe("fast") // local loaded
    expect(
      cascade.permissionRules.some(
        (r) => r.source === "cli" && r.behavior === "allow" && r.toolName === "read"
      )
    ).toBe(true)
    expect(
      cascade.permissionRules.some(
        (r) => r.source === "cli" && r.behavior === "deny" && r.toolName === "webfetch"
      )
    ).toBe(true)
  })
})

describe("W2A — Subcommands: `mcp` CLI, `doctor` CLI & `--mcp-config` Resolution", () => {
  it("dispatches `psionic-code mcp add|list|get|remove|reset-project-choices` cleanly via main()", async () => {
    const workspace = makeTempDir("psionic-w2a-mcp-cli-")

    expect(parseCliArgs(["mcp", "add", "demo", "node", "-v"]).mode).toBe("mcp-cli")
    expect(parseCliArgs(["mcp", "list", "--json"]).mode).toBe("mcp-cli")
    expect(parseCliArgs(["mcp", "serve", "--cwd", workspace]).mode).toBe("mcp-serve")
    expect(parseCliArgs(["mcp", "bogus"]).mode).toBe("error")

    const prevCwd = process.cwd()
    const stdoutChunks: Array<string> = []
    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdoutChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
      return true
    }) as typeof process.stdout.write

    try {
      process.chdir(workspace)
      const addCode = await main(["mcp", "add", "-s", "local", "demo", "--", "node", "-v"])
      expect(addCode).toBe(0)

      stdoutChunks.length = 0
      const listCode = await main(["mcp", "list", "--scope", "local", "--json"])
      expect(listCode).toBe(0)
      const listed = JSON.parse(stdoutChunks.join("")) as Array<{ name: string; scope: string }>
      expect(listed.some((s) => s.name === "demo" && s.scope === "local")).toBe(true)

      stdoutChunks.length = 0
      const getCode = await main(["mcp", "get", "demo", "--scope", "local", "--json"])
      expect(getCode).toBe(0)
      const fetched = JSON.parse(stdoutChunks.join("")) as { name: string }
      expect(fetched.name).toBe("demo")

      const removeCode = await main(["mcp", "remove", "demo", "--scope", "local"])
      expect(removeCode).toBe(0)

      const resetCode = await main(["mcp", "reset-project-choices"])
      expect(resetCode).toBe(0)
    } finally {
      process.stdout.write = origWrite
      process.chdir(prevCwd)
    }
  })

  it("resolves --mcp-config and --strict-mcp-config via resolveMcpManagerConfigOptions", () => {
    const parsed = parseCliArgs([
      "-p",
      "hi",
      "--mcp-config",
      '{"mcpServers":{"ephem":{"command":"node","args":["-v"]}}}',
      "--strict-mcp-config"
    ])
    expect(parsed.mode).toBe("print")
    const resolved = resolveMcpManagerConfigOptions({
      mcpConfigs: parsed.mcpConfigs,
      strictMcpConfig: parsed.strictMcpConfig
    })
    expect(resolved.errors).toEqual([])
    expect(resolved.strictMcpConfig).toBe(true)
    expect(resolved.ephemeralServers.map((s) => s.name)).toEqual(["ephem"])
  })

  it("dispatches `psionic-code doctor --json --verbose` via main() to runDoctorCli", async () => {
    const workspace = makeTempDir("psionic-w2a-doctor-")
    const parsed = parseCliArgs(["doctor", "--json", "--verbose", "--cwd", workspace])
    expect(parsed.mode).toBe("doctor")
    expect(parsed.json).toBe(true)
    expect(parsed.verbose).toBe(true)
    expect(parsed.cwd).toBe(workspace)

    const stdoutChunks: Array<string> = []
    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string | Uint8Array) => {
      stdoutChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
      return true
    }) as typeof process.stdout.write

    let exitCode: number
    try {
      exitCode = await main(["doctor", "--json", "--cwd", workspace])
    } finally {
      process.stdout.write = origWrite
    }

    expect([0, 1]).toContain(exitCode)
    const report = JSON.parse(stdoutChunks.join("")) as {
      version: string
      cwd: string
      checks: Array<{ id: string }>
    }
    expect(report.cwd).toBe(path.resolve(workspace))
    expect(report.checks.length).toBeGreaterThanOrEqual(8)
    expect(report.checks.some((c) => c.id === "psionic-binaries")).toBe(true)
    expect(report.checks.some((c) => c.id === "settings-policy")).toBe(true)
    expect(report.checks.some((c) => c.id === "mcp")).toBe(true)
  })
})

describe("W2A — v0.2 Local-Only `--help` Purity Gate", () => {
  it("keeps --help 100% free of forbidden cloud/BYOK/third-party/updater/tbench tokens in local profile", () => {
    const flags = getPsionicFeatureFlags()
    const help = formatHelp()
    expect(help).toContain("mcp <add|add-json|remove|list|get|reset-project-choices>")
    expect(help).toContain("doctor")
    expect(help).toContain("--bare")
    expect(help).toContain("PSIONIC_CONFIG_DIR")
    expect(help).toContain("PSIONIC_MODEL")
    expect(help).toContain("PSIONIC_EFFORT_LEVEL")
    expect(help).toContain("PSIONIC_API_TIMEOUT_MS")

    if (!flags.cloud && !flags.remote && !flags.updater && !flags.devTbench) {
      const forbiddenTokens = [
        "login",
        "--cloud",
        "update",
        "self-hosted-runner",
        "provider",
        "tbench",
        "ollama",
        "lm studio",
        "anthropic",
        "openai",
        "openrouter",
        "fireworks",
        "workos",
        "otel"
      ]
      for (const tok of forbiddenTokens) {
        const re = tok.startsWith("--")
          ? new RegExp(tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")
          : new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i")
        expect(re.test(help), `Forbidden token '${tok}' leaked into local --help`).toBe(false)
      }
    }
  })
})
