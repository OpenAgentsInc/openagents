import { spawnSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  DEFAULT_FREE_PLUGIN_PRICING,
  PLUGIN_MANIFEST_V2_SCHEMA
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { DEFAULT_DECISION_GATE_SETTINGS } from "../src/chat/decisionGate.ts"
import { makeAgentId, makeSessionId } from "../src/contracts/ids.ts"
import { readStoredPreferences } from "../src/chat/preferences.ts"
import {
  DEFAULT_SYSTEM_PROMPT,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"
import { PluginEvalRunnerLayer, runPluginCliEffect } from "../src/plugins/cliController.ts"
import {
  approvePluginCapability,
  installPluginFromDirectory
} from "../src/plugins/reconciler.ts"
import { setHostPluginEnablement } from "../src/plugins/trustStore.ts"
import {
  LEAN_CORE_TOOL_NAMES,
  createDeferredDynamicTools
} from "../src/systemone/toolSurface.ts"
import {
  ALLOWED_CONFIG_TOOL_KEYS,
  createConfigTool
} from "../src/tools/configTool.ts"
import {
  createDefaultWorkspaceTools,
  toWireToolDefinitions,
  type WorkspaceTool
} from "../src/tools/workspaceTools.ts"

const testDir = path.dirname(fileURLToPath(import.meta.url))
const psionicCodeRoot = path.resolve(testDir, "..")
const monorepoRoot = path.resolve(psionicCodeRoot, "../..")

interface Turn0SurfaceSpec {
  readonly eagerTools: ReadonlyArray<string>
  readonly maxEagerTools: number
  readonly liveMaxChars?: number | undefined
  readonly allowPluginToolsEager: boolean
}

interface Turn0SurfacesFixture {
  readonly schema: string
  readonly tokenEstimatorCharsPerToken: number
  readonly staticCoreMaxTokens: number
  readonly staticCoreMaxChars: number
  readonly configToolSchemaMaxBytes: number
  readonly leanCoreTools: ReadonlyArray<string>
  readonly dynamicProxyTools: ReadonlyArray<string>
  readonly stage4DisclosureTools: ReadonlyArray<string>
  readonly surfaces: Readonly<Record<"cli/headless" | "cli/lean" | "local-pq4a", Turn0SurfaceSpec>>
}

interface Turn0Allowlist {
  readonly liveHeadlessMaxChars: number
  readonly liveLeanMaxChars: number
}

interface ThinCoreAuditResult {
  readonly ok: boolean
  readonly filesAudited: number
  readonly totalLines: number
  readonly filesOver2000: number
  readonly psionicCodeDependencyCount: number
  readonly effectCounts: {
    readonly directRun: number
    readonly runWith: number
    readonly managedRuntime: number
    readonly runMain: number
  }
  readonly violations: ReadonlyArray<string>
}

interface ColdStartBenchResult {
  readonly ok: boolean
  readonly results: Readonly<
    Record<
      "--version" | "--help",
      {
        readonly samplesMs: ReadonlyArray<number>
        readonly minMs: number
        readonly medianMs: number
        readonly maxMs: number
        readonly maxMedianMs: number
      }
    >
  >
  readonly violations: ReadonlyArray<string>
}

interface ThinCoreCiModule {
  readonly MAX_CORE_FILE_LINES: number
  readonly MAX_PSIONIC_CODE_DEPENDENCIES: number
  readonly MAX_CLI_COLD_START_MEDIAN_MS: number
  readonly auditThinCoreWorkspace: (options?: {
    readonly rootDir?: string | undefined
    readonly enforceFrozenAllowlistBounds?: boolean | undefined
  }) => ThinCoreAuditResult
  readonly runColdStartBenchmark: (options?: {
    readonly rootDir?: string | undefined
    readonly warmupRuns?: number | undefined
    readonly runs?: number | undefined
    readonly maxMedianMs?: number | undefined
  }) => ColdStartBenchResult
}

async function loadThinCoreCiModule(): Promise<ThinCoreCiModule> {
  const modPath = path.join(monorepoRoot, "scripts/ci/check-thin-core.mjs")
  return (await import(pathToFileURL(modPath).href)) as ThinCoreCiModule
}

function readTurn0SurfacesFixture(): Turn0SurfacesFixture {
  const fixturePath = path.join(testDir, "fixtures/prompt-surface/turn0-surfaces.json")
  return JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Turn0SurfacesFixture
}

function readTurn0Allowlist(): Turn0Allowlist {
  const allowPath = path.join(monorepoRoot, "scripts/ci/allowlist-tc03-turn0.json")
  return JSON.parse(fs.readFileSync(allowPath, "utf8")) as Turn0Allowlist
}

const tempDirs: Array<string> = []
const activeDisposers: Array<() => Promise<void> | void> = []

function makeShortTempDir(prefix: string): string {
  const base = fs.existsSync("/tmp") ? "/tmp" : os.tmpdir()
  const dir = fs.mkdtempSync(path.join(base, prefix))
  tempDirs.push(dir)
  return dir
}

function makeSseChatResponse(content: string): Response {
  const payload = JSON.stringify({
    id: "chatcmpl_tc01",
    choices: [{ index: 0, delta: { content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 32, completion_tokens: 4, total_tokens: 36 }
  })
  return new Response(`data: ${payload}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  })
}

function makeSseToolCallsResponse(
  toolCalls: ReadonlyArray<{ readonly id: string; readonly name: string; readonly args: unknown }>
): Response {
  const deltaCalls = toolCalls.map((tc, index) => ({
    index,
    id: tc.id,
    type: "function",
    function: {
      name: tc.name,
      arguments: JSON.stringify(tc.args)
    }
  }))
  const chunk1 = JSON.stringify({
    id: "chatcmpl_tc01_tools",
    choices: [{ index: 0, delta: { tool_calls: deltaCalls }, finish_reason: null }]
  })
  const chunk2 = JSON.stringify({
    id: "chatcmpl_tc01_tools",
    choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 64, completion_tokens: 24, total_tokens: 88 }
  })
  return new Response(`data: ${chunk1}\n\ndata: ${chunk2}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  })
}

interface CapturedWireTurn {
  readonly systemPrompt: string
  readonly toolsJson: string
  readonly toolNames: ReadonlyArray<string>
  readonly totalWireChars: number
  readonly llmRequestCount: number
}

async function captureLiveTurn0Wire(options: {
  readonly endpoint: ChatEndpoint
  readonly headless: boolean
  readonly homeDir: string
  readonly wsDir: string
}): Promise<CapturedWireTurn> {
  let llmRequestCount = 0
  let capturedBody: {
    readonly messages?: ReadonlyArray<{ readonly role: string; readonly content?: unknown }>
    readonly tools?: ReadonlyArray<{
      readonly name?: string
      readonly function?: { readonly name?: string }
    }>
  } = {}

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    if (
      url.endsWith("/models") ||
      url.endsWith("/props") ||
      url.endsWith("/health") ||
      url.endsWith("/server_info")
    ) {
      return new Response(
        JSON.stringify({ ok: true, status: "ok", data: [{ id: options.endpoint.model }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    }
    llmRequestCount += 1
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as typeof capturedBody
    return makeSseChatResponse("ready")
  }

  const session = new ChatSession(
    options.endpoint,
    undefined,
    [],
    "local",
    undefined,
    undefined,
    options.wsDir,
    undefined,
    {
      homeDir: options.homeDir,
      headless: options.headless,
      persistGoal: false,
      enableMemory: false
    }
  )
  activeDisposers.push(() => session.disposeTasks())

  await Effect.runPromise(Stream.runDrain(session.streamTurn("hello", { fetchImpl })))

  const sysMsg = capturedBody.messages?.find((m) => m.role === "system")
  const systemPrompt = typeof sysMsg?.content === "string" ? sysMsg.content : ""
  const rawTools = capturedBody.tools ?? []
  const toolsJson = JSON.stringify(rawTools)
  const toolNames = rawTools
    .map((t) => t.function?.name ?? t.name ?? "")
    .filter((n) => n.length > 0)

  return {
    systemPrompt,
    toolsJson,
    toolNames,
    totalWireChars: systemPrompt.length + toolsJson.length,
    llmRequestCount
  }
}

function writeMinimalSandboxedModPlugin(pkgDir: string, pluginId = "acme/turn0-probe"): void {
  const [namespace, name] = pluginId.split("/") as [string, string]
  fs.mkdirSync(path.join(pkgDir, "mods"), { recursive: true })
  const modSource = [
    "$.registerTool({",
    '  name: "plugin_custom_probe",',
    '  description: "External plugin tool that must remain deferred on Turn 0",',
    "  execute: async () => ({ ok: true })",
    "});",
    ""
  ].join("\n")
  fs.writeFileSync(path.join(pkgDir, "mods/index.js"), modSource, "utf8")
  fs.writeFileSync(
    path.join(pkgDir, "smoke.json"),
    JSON.stringify({ smoke_args: { plugin_custom_probe: {} } }),
    "utf8"
  )
  const sha256 = crypto.createHash("sha256").update(modSource, "utf8").digest("hex")
  fs.writeFileSync(
    path.join(pkgDir, "openagents-plugin.json"),
    JSON.stringify(
      {
        schema: PLUGIN_MANIFEST_V2_SCHEMA,
        pluginId,
        namespace,
        name,
        version: "0.1.0",
        description: "Turn-0 zero-eagerness verification plugin",
        trustTier: "sandboxed-mod",
        startupEstimatedTokens: 20,
        pricing: DEFAULT_FREE_PLUGIN_PRICING,
        capabilities: {
          mods: [{ id: name, entry: "mods/index.js", sha256 }]
        }
      },
      null,
      2
    ),
    "utf8"
  )
}

afterEach(async () => {
  while (activeDisposers.length > 0) {
    const dispose = activeDisposers.pop()
    if (dispose) await dispose()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("TC-01 (#14954) — Thin-Core Anti-Bloat CI Guardrails", () => {
  it("enforces <= 3,500 tokens (14,000 chars) static lean core Turn-0 surface and zero eager non-core/plugin tools across cli/lean, cli/headless, and local-pq4a", async () => {
    const fixture = readTurn0SurfacesFixture()
    const allowlist = readTurn0Allowlist()
    const wsDir = makeShortTempDir("oa-t0w-")
    const homeDir = makeShortTempDir("oa-t0h-")

    // 1. Static Core Formula Gate (`<= 14,000` chars / `<= 3,500` tokens)
    const wsTools = createDefaultWorkspaceTools()
    const coreNameSet = new Set<string>(LEAN_CORE_TOOL_NAMES)
    expect([...LEAN_CORE_TOOL_NAMES]).toEqual([...fixture.leanCoreTools])

    const coreTools = wsTools.filter((t) => coreNameSet.has(t.name))
    expect(coreTools).toHaveLength(fixture.leanCoreTools.length)

    const proxies = createDeferredDynamicTools(() => [])
    expect(proxies.map((t) => t.name).sort()).toEqual([...fixture.dynamicProxyTools].sort())

    const coreWire = toWireToolDefinitions(coreTools)
    const proxyWire = toWireToolDefinitions(proxies)
    const inlineCoreChars =
      DEFAULT_SYSTEM_PROMPT.length +
      coreWire.reduce((sum, def) => sum + JSON.stringify(def).length, 0) +
      proxyWire.reduce((sum, def) => sum + JSON.stringify(def).length, 0)
    const inlineCoreTokens = inlineCoreChars / fixture.tokenEstimatorCharsPerToken

    expect(inlineCoreChars).toBeLessThanOrEqual(fixture.staticCoreMaxChars)
    expect(inlineCoreTokens).toBeLessThanOrEqual(fixture.staticCoreMaxTokens)

    const openAiToolsArrayJson = JSON.stringify(
      [...coreWire, ...proxyWire].map((def) => ({
        type: "function",
        function: {
          name: def.name,
          description: def.description,
          parameters: def.parameters
        }
      }))
    )
    const openAiStaticTotalChars = DEFAULT_SYSTEM_PROMPT.length + openAiToolsArrayJson.length
    expect(openAiStaticTotalChars).toBeLessThanOrEqual(fixture.staticCoreMaxChars)

    // 2. Live ChatSession Turn-0 Wire Gate (`cli/headless`, `cli/lean`, `local-pq4a`)
    const nonLocalEndpoint: ChatEndpoint = {
      provider: "openai-compatible",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18080/v1",
      model: "mock-lean-model"
    }
    const localPq4aEndpoint: ChatEndpoint = {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }

    const headlessTurn0 = await captureLiveTurn0Wire({
      endpoint: nonLocalEndpoint,
      headless: true,
      homeDir,
      wsDir
    })
    expect(headlessTurn0.toolNames).toEqual([...fixture.surfaces["cli/headless"].eagerTools])
    expect(headlessTurn0.toolNames.length).toBeLessThanOrEqual(
      fixture.surfaces["cli/headless"].maxEagerTools
    )
    expect(headlessTurn0.systemPrompt).not.toContain(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    expect(headlessTurn0.totalWireChars).toBeLessThanOrEqual(allowlist.liveHeadlessMaxChars)

    const leanTurn0 = await captureLiveTurn0Wire({
      endpoint: nonLocalEndpoint,
      headless: false,
      homeDir,
      wsDir
    })
    expect(leanTurn0.toolNames).toEqual([...fixture.surfaces["cli/lean"].eagerTools])
    expect(leanTurn0.toolNames.length).toBeLessThanOrEqual(
      fixture.surfaces["cli/lean"].maxEagerTools
    )
    expect(leanTurn0.systemPrompt).not.toContain(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    expect(leanTurn0.totalWireChars).toBeLessThanOrEqual(allowlist.liveLeanMaxChars)

    const localPq4aTurn0 = await captureLiveTurn0Wire({
      endpoint: localPq4aEndpoint,
      headless: false,
      homeDir,
      wsDir
    })
    expect(localPq4aTurn0.toolNames).toEqual([...fixture.surfaces["local-pq4a"].eagerTools])
    expect(localPq4aTurn0.toolNames.length).toBeLessThanOrEqual(
      fixture.surfaces["local-pq4a"].maxEagerTools
    )
    if (fixture.surfaces["local-pq4a"].liveMaxChars !== undefined) {
      expect(localPq4aTurn0.totalWireChars).toBeLessThanOrEqual(
        fixture.surfaces["local-pq4a"].liveMaxChars
      )
    }

    // 3. Admitted Plugin Non-Eagerness Gate: 0 plugin capabilities eager on Turn 0
    const pluginHome = makeShortTempDir("oa-t0ph-")
    const pluginWs = makeShortTempDir("oa-t0pw-")
    const pluginSrc = makeShortTempDir("oa-t0ps-")
    writeMinimalSandboxedModPlugin(pluginSrc, "acme/turn0-probe")
    installPluginFromDirectory(pluginSrc, {
      homeDir: pluginHome,
      origin: "local",
      allowUnsignedLocal: true
    })
    setHostPluginEnablement(
      { pluginId: "acme/turn0-probe", scope: "user", enabled: true },
      { homeDir: pluginHome }
    )
    approvePluginCapability("acme/turn0-probe:mod:turn0-probe", { homeDir: pluginHome })

    const withPluginTurn0 = await captureLiveTurn0Wire({
      endpoint: nonLocalEndpoint,
      headless: true,
      homeDir: pluginHome,
      wsDir: pluginWs
    })
    expect(withPluginTurn0.toolNames).not.toContain("plugin_custom_probe")
    expect(withPluginTurn0.toolNames.some((n) => n.startsWith("mcp__"))).toBe(false)
    const allowedWhenPluginsAdmitted = new Set<string>([
      ...fixture.surfaces["cli/headless"].eagerTools,
      ...fixture.stage4DisclosureTools
    ])
    for (const eagerName of withPluginTurn0.toolNames) {
      expect(allowedWhenPluginsAdmitted.has(eagerName)).toBe(true)
    }
  })

  it("issues === 1 LLM API request on a stock single-turn headless `psi -p \"hello\"` turn with 0 background LLM loops", async () => {
    expect(DEFAULT_DECISION_GATE_SETTINGS.enabled).toBe(false)

    const wsDir = makeShortTempDir("oa-1req-w-")
    const homeDir = makeShortTempDir("oa-1req-h-")
    const seenUrls: Array<string> = []
    let llmCompletionRequests = 0

    const countingFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      seenUrls.push(url)
      if (
        url.endsWith("/models") ||
        url.endsWith("/props") ||
        url.endsWith("/health") ||
        url.endsWith("/server_info")
      ) {
        return new Response(
          JSON.stringify({ ok: true, status: "ok", data: [{ id: "qwen4-35b-a3b" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      llmCompletionRequests += 1
      return makeSseChatResponse("hello back")
    }

    let stdoutText = ""
    const exitCode = await runHeadlessPrompt({
      prompt: "hello",
      standalone: true,
      cwd: wsDir,
      homeDir,
      baseUrl: "http://127.0.0.1:18081/v1",
      mode: "local",
      model: "qwen4-35b-a3b",
      noSessionPersistence: true,
      enforceWorkspaceTrust: false,
      installSignalHandlers: false,
      fetchImpl: countingFetch,
      writeStdout: (chunk) => {
        stdoutText += chunk
      },
      writeStderr: () => {}
    })

    // Allow microtasks/timers to settle so any fire-and-forget post-turn LLM fork would be caught
    await new Promise((resolve) => setTimeout(resolve, 40))

    expect(exitCode).toBe(0)
    expect(stdoutText.trim()).toContain("hello back")
    expect(llmCompletionRequests).toBe(1)
    expect(seenUrls.filter((u) => u.includes("/chat/completions") || u.includes("/responses"))).toHaveLength(1)
  })

  it("verifies configTool <= 4 KB wire schema, blocks sensitive/hallucinated keys, and passes 1-turn AI self-configurability using ONLY `psi --help` + `config`", async () => {
    const fixture = readTurn0SurfacesFixture()
    const homeDir = makeShortTempDir("oa-cfg-h-")
    const wsDir = makeShortTempDir("oa-cfg-w-")

    // Install one sample plugin so `psi plugin list` & `psi plugin inspect` return live metadata
    const samplePluginDir = makeShortTempDir("oa-cfg-plg-")
    writeMinimalSandboxedModPlugin(samplePluginDir, "acme/sample-ops")
    installPluginFromDirectory(samplePluginDir, {
      homeDir,
      origin: "local",
      allowUnsignedLocal: true
    })

    const configTool = createConfigTool({ homeDir })
    const [configWire] = toWireToolDefinitions([configTool])
    expect(configWire).toBeDefined()
    const configWireBytes = Buffer.byteLength(JSON.stringify(configWire), "utf8")
    expect(configWireBytes).toBeLessThanOrEqual(fixture.configToolSchemaMaxBytes)

    // Verify all sensitive/security-critical and hallucinated keys are rejected
    const forbiddenAndHallucinatedKeys = [
      "apiKey",
      "baseUrl",
      "permissions",
      "hooks",
      "sandbox",
      "env",
      "bypassPermissions",
      "dangerouslySkipPermissions",
      "managedPolicy",
      "authToken",
      "_config_version",
      "temperature"
    ]
    for (const badKey of forbiddenAndHallucinatedKeys) {
      for (const action of ["get", "set", "reset"] as const) {
        const out = await Effect.runPromise(
          configTool.executeRaw(
            JSON.stringify({ action, setting: badKey, value: "injected" }),
            {
              cwd: wsDir,
              sessionId: makeSessionId("sess_tc01"),
              agentId: makeAgentId("agent_tc01")
            }
          )
        )
        expect(out.ok).toBe(false)
      }
    }
    expect(readStoredPreferences(homeDir)).toBeUndefined()

    // Capture real `psi --help` output directly from `src/cli.ts`
    const helpRun = spawnSync("bun", [path.join(psionicCodeRoot, "src/cli.ts"), "--help"], {
      cwd: monorepoRoot,
      env: {
        ...process.env,
        PSIONIC_CODE_NO_AUTO_START_LOCAL: "1",
        SSH_CONNECTION: "1"
      },
      encoding: "utf8",
      timeout: 15_000
    })
    expect(helpRun.status).toBe(0)
    const helpOutput = helpRun.stdout

    // Constrained CLI runner tool (plugin + headless subcommands only; 0 web access)
    const executedCliInvocations: Array<ReadonlyArray<string>> = []
    const psiCliTool: WorkspaceTool = {
      name: "psi_cli",
      description: "Run non-interactive `psi` subcommands or headless flags shown in `psi --help`.",
      origin: "builtin",
      parameters: {
        type: "object",
        properties: {
          argv: {
            type: "array",
            items: { type: "string" },
            description: "CLI arguments passed after `psi`."
          }
        },
        required: ["argv"]
      },
      readOnly: false,
      concurrencySafe: false,
      destructive: false,
      isEnabled: () => true,
      isReadOnly: () => false,
      isConcurrencySafe: () => false,
      isDestructive: () => false,
      summarizeArgs: (raw) => raw.slice(0, 60),
      executeRaw: (rawArgs) =>
        Effect.promise(async () => {
          const parsed = JSON.parse(rawArgs) as { readonly argv?: ReadonlyArray<string> }
          const argv = parsed.argv ?? []
          executedCliInvocations.push(argv)

          if (argv[0] === "plugin" || argv[0] === "plugins") {
            let out = ""
            let err = ""
            const code = await Effect.runPromise(
              runPluginCliEffect(argv, {
                cwd: wsDir,
                homeDir,
                writeStdout: (c) => {
                  out += c
                },
                writeStderr: (c) => {
                  err += c
                }
              }).pipe(Effect.provide(PluginEvalRunnerLayer))
            )
            return {
              ok: code === 0,
              preview: `psi ${argv.join(" ")} -> ${code}`,
              content: code === 0 ? out : err || out
            }
          }

          if (argv.includes("-p") || argv.includes("--print") || argv.includes("--headless")) {
            const pIdx = argv.findIndex(
              (a) => a === "-p" || a === "--print" || a === "--headless"
            )
            const promptText = argv[pIdx + 1] ?? "ping"
            const fmtIdx = argv.indexOf("--output-format")
            const outputFormat =
              fmtIdx >= 0 && argv[fmtIdx + 1] === "json" ? ("json" as const) : ("text" as const)
            let out = ""
            const code = await runHeadlessPrompt({
              prompt: promptText,
              outputFormat,
              standalone: true,
              cwd: wsDir,
              homeDir,
              baseUrl: "http://127.0.0.1:18082/v1",
              mode: "local",
              model: "qwen4-35b-a3b",
              noSessionPersistence: true,
              enforceWorkspaceTrust: false,
              installSignalHandlers: false,
              fetchImpl: async () => makeSseChatResponse("pong-headless"),
              writeStdout: (c) => {
                out += c
              },
              writeStderr: () => {}
            })
            return {
              ok: code === 0,
              preview: `headless exit=${code}`,
              content: out
            }
          }

          return {
            ok: false,
            preview: "unsupported argv",
            content: `Unsupported CLI invocation: ${argv.join(" ")}`
          }
        })
    }

    // Build isolated ChatSession containing ONLY `psi --help` + `config` + `psi_cli` (0 web tools)
    const evalSystemPrompt = [
      "Configure Psionic Code in 1 turn using ONLY the CLI `--help` output below and provided tools.",
      "Never use web search or invent undocumented keys.",
      "",
      "<psi_help>",
      helpOutput,
      "</psi_help>"
    ].join("\n")

    let round = 0
    const seenToolNamesOnWire: Array<string> = []
    const deterministicAgentFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content?: unknown }>
        readonly tools?: ReadonlyArray<{
          readonly name?: string
          readonly function?: {
            readonly name?: string
            readonly description?: string
            readonly parameters?: { readonly properties?: Record<string, { readonly description?: string }> }
          }
        }>
      }
      const sysText = String(body.messages?.find((m) => m.role === "system")?.content ?? "")
      const wireTools = body.tools ?? []
      const names = wireTools.map((t) => t.function?.name ?? t.name ?? "")
      if (round === 0) {
        seenToolNamesOnWire.push(...names)
      }

      // Assert 0 web lookup tools exist in the eval environment
      expect(names).not.toContain("webfetch")
      expect(names).not.toContain("websearch")

      // Derive valid keys & flags strictly from the wire schema + `psi --help` text
      const cfgSchema = wireTools.find((t) => (t.function?.name ?? t.name) === "config")?.function
      const settingDesc = cfgSchema?.parameters?.properties?.["setting"]?.description ?? ""
      for (const reqKey of ["theme", "reasoningEffort", "tuiScreenMode"]) {
        expect(settingDesc).toContain(reqKey)
        expect(ALLOWED_CONFIG_TOOL_KEYS).toContain(reqKey)
      }
      expect(sysText).toContain("plugin, plugins")
      expect(sysText).toContain("--print, -p, --headless")

      round += 1
      if (round === 1) {
        return makeSseToolCallsResponse([
          { id: "call_cfg_list", name: "config", args: { action: "list" } },
          { id: "call_cfg_theme", name: "config", args: { action: "set", setting: "theme", value: "dark" } },
          {
            id: "call_cfg_effort",
            name: "config",
            args: { action: "set", setting: "reasoningEffort", value: "high" }
          },
          {
            id: "call_cfg_screen",
            name: "config",
            args: { action: "set", setting: "tuiScreenMode", value: "classic" }
          },
          { id: "call_plg_list", name: "psi_cli", args: { argv: ["plugin", "list", "--json"] } },
          {
            id: "call_plg_inspect",
            name: "psi_cli",
            args: { argv: ["plugin", "inspect", "acme/sample-ops", "--json"] }
          },
          {
            id: "call_headless",
            name: "psi_cli",
            args: { argv: ["-p", "ping", "--output-format", "json"] }
          }
        ])
      }

      // Verify round 1 tool results all succeeded cleanly before emitting final summary
      const toolResults = (body.messages ?? []).filter((m) => m.role === "tool")
      expect(toolResults).toHaveLength(7)
      for (const tr of toolResults) {
        const text = String(tr.content ?? "")
        expect(text).not.toContain('"ok": false')
        expect(text).not.toContain("Unsupported CLI invocation")
      }
      return makeSseChatResponse(
        "Configured theme=dark, reasoningEffort=high, tuiScreenMode=classic, inspected acme/sample-ops, and verified headless -p."
      )
    }

    const session = new ChatSession(
      {
        provider: "openai-compatible",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:18082/v1",
        model: "mock-config-eval"
      },
      evalSystemPrompt,
      [],
      "local",
      undefined,
      [psiCliTool],
      wsDir,
      undefined,
      {
        homeDir,
        headless: true,
        toolSurfaceMode: "all",
        permissionMode: "bypassPermissions",
        toolsFilter: ["config", "psi_cli"],
        persistGoal: false,
        enableMemory: false
      }
    )
    activeDisposers.push(() => session.disposeTasks())

    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn(
          "Inspect preferences, set theme to dark, reasoningEffort to high, and tuiScreenMode to classic, list and inspect installed plugins, and run a headless ping.",
          { fetchImpl: deterministicAgentFetch }
        )
      )
    )

    expect(seenToolNamesOnWire.sort()).toEqual(["config", "psi_cli"])
    expect(round).toBe(2)
    const persisted = readStoredPreferences(homeDir)
    expect(persisted?.theme).toBe("dark")
    expect(persisted?.reasoningEffort).toBe("high")
    expect(persisted?.tuiScreenMode).toBe("classic")
    expect(executedCliInvocations).toEqual([
      ["plugin", "list", "--json"],
      ["plugin", "inspect", "acme/sample-ops", "--json"],
      ["-p", "ping", "--output-format", "json"]
    ])

    // Opt-in live OpenAgents Cloud API verification (`https://openagents.com/api/v1` ONLY)
    if (process.env["OA_LIVE_CONFIG_EVAL"] === "1" && process.env["OPENAGENTS_API_KEY"]) {
      const liveGatewayBase =
        process.env["OPENAGENTS_API_BASE_URL"] ?? "https://openagents.com/api/v1"
      expect(
        liveGatewayBase.startsWith("https://openagents.com/api/v1") ||
          liveGatewayBase.startsWith("https://staging.openagents.com/api/v1")
      ).toBe(true)

      const liveHome = makeShortTempDir("oa-live-cfgh-")
      const liveWs = makeShortTempDir("oa-live-cfgw-")
      const liveSession = new ChatSession(
        {
          provider: "openagents",
          protocol: "openai",
          baseUrl: liveGatewayBase,
          model: process.env["OA_LIVE_CONFIG_MODEL"] ?? "google/gemini-3.8-flash",
          apiKey: process.env["OPENAGENTS_API_KEY"]
        },
        evalSystemPrompt,
        [],
        "cloud",
        undefined,
        [psiCliTool],
        liveWs,
        undefined,
        {
          homeDir: liveHome,
          headless: true,
          toolSurfaceMode: "all",
          permissionMode: "bypassPermissions",
          toolsFilter: ["config", "psi_cli"],
          persistGoal: false,
          enableMemory: false
        }
      )
      activeDisposers.push(() => liveSession.disposeTasks())

      await Effect.runPromise(
        Stream.runDrain(
          liveSession.streamTurn(
            "Use the config tool to set theme='dark', reasoningEffort='high', and tuiScreenMode='classic', then use psi_cli to run `plugin list --json` and `-p ping --output-format json`."
          )
        )
      )
      const livePersisted = readStoredPreferences(liveHome)
      expect(livePersisted?.theme).toBe("dark")
      expect(livePersisted?.reasoningEffort).toBe("high")
      expect(livePersisted?.tuiScreenMode).toBe("classic")
    }
  })

  it("enforces check-thin-core.mjs repo audit + < 150 ms CLI cold-start median and rejects synthetic bloat/Effect/SDK regressions", async () => {
    const thinCore = await loadThinCoreCiModule()

    // 1. Real monorepo audit must pass cleanly
    const repoAudit = thinCore.auditThinCoreWorkspace({ rootDir: monorepoRoot })
    expect(repoAudit.violations).toEqual([])
    expect(repoAudit.ok).toBe(true)
    expect(repoAudit.psionicCodeDependencyCount).toBeLessThanOrEqual(
      thinCore.MAX_PSIONIC_CODE_DEPENDENCIES
    )

    // 2. Real CLI `--version` and `--help` cold-start median < 150 ms
    const coldStart = thinCore.runColdStartBenchmark({
      rootDir: monorepoRoot,
      warmupRuns: 1,
      runs: 5
    })
    expect(coldStart.violations).toEqual([])
    expect(coldStart.ok).toBe(true)
    expect(coldStart.results["--version"].medianMs).toBeLessThan(
      thinCore.MAX_CLI_COLD_START_MEDIAN_MS
    )
    expect(coldStart.results["--help"].medianMs).toBeLessThan(
      thinCore.MAX_CLI_COLD_START_MEDIAN_MS
    )

    // 3. Synthetic workspace unit checks for every check-thin-core.mjs failure mode
    const buildSyntheticRepo = (): string => {
      const root = makeShortTempDir("oa-synth-ci-")
      fs.mkdirSync(path.join(root, "scripts/ci"), { recursive: true })
      fs.mkdirSync(path.join(root, "apps/psionic-code/src/chat"), { recursive: true })
      fs.mkdirSync(path.join(root, "packages/agent/src"), { recursive: true })

      fs.writeFileSync(
        path.join(root, "scripts/ci/allowlist-tc02-files.json"),
        JSON.stringify({ "apps/psionic-code/src/chat/atif.ts": 2810 }, null, 2)
      )
      fs.writeFileSync(path.join(root, "scripts/ci/allowlist-tc03-files.json"), "{}")
      fs.writeFileSync(path.join(root, "scripts/ci/allowlist-tc02-effect-runs.json"), "{}")
      fs.writeFileSync(path.join(root, "scripts/ci/allowlist-tc03-effect-runs.json"), "{}")
      fs.writeFileSync(
        path.join(root, "scripts/ci/allowlist-tc03-turn0.json"),
        JSON.stringify({ liveHeadlessMaxChars: 14000, liveLeanMaxChars: 14000 }, null, 2)
      )
      fs.writeFileSync(
        path.join(root, "apps/psionic-code/package.json"),
        JSON.stringify({ dependencies: { effect: "catalog:effect" } }, null, 2)
      )
      fs.writeFileSync(
        path.join(root, "packages/agent/package.json"),
        JSON.stringify({ dependencies: { effect: "catalog:effect" } }, null, 2)
      )
      fs.writeFileSync(
        path.join(root, "apps/psionic-code/src/ok.ts"),
        "export const clean = 42\n"
      )
      return root
    }

    const cleanRoot = buildSyntheticRepo()
    expect(thinCore.auditThinCoreWorkspace({ rootDir: cleanRoot }).ok).toBe(true)

    // 3a. Rejects a new 2,001-LOC non-test file
    const overLimitRoot = buildSyntheticRepo()
    fs.writeFileSync(
      path.join(overLimitRoot, "apps/psionic-code/src/monolith.ts"),
      `${Array.from({ length: 2001 }, (_, i) => `export const v${i} = ${i}`).join("\n")}\n`
    )
    const overLimitRes = thinCore.auditThinCoreWorkspace({ rootDir: overLimitRoot })
    expect(overLimitRes.ok).toBe(false)
    expect(overLimitRes.violations.some((v) => v.includes("monolith.ts: 2001 LOC"))).toBe(true)

    // 3b. Rejects growing an allowlisted file (+1 line over 2810) AND adding a new allowlist entry
    const grownAllowRoot = buildSyntheticRepo()
    fs.writeFileSync(
      path.join(grownAllowRoot, "apps/psionic-code/src/chat/atif.ts"),
      `${Array.from({ length: 2811 }, (_, i) => `export const a${i} = ${i}`).join("\n")}\n`
    )
    fs.writeFileSync(
      path.join(grownAllowRoot, "scripts/ci/allowlist-tc02-files.json"),
      JSON.stringify(
        {
          "apps/psionic-code/src/chat/atif.ts": 2810,
          "apps/psionic-code/src/newGodFile.ts": 2500
        },
        null,
        2
      )
    )
    const grownRes = thinCore.auditThinCoreWorkspace({ rootDir: grownAllowRoot })
    expect(grownRes.ok).toBe(false)
    expect(grownRes.violations.some((v) => v.includes("atif.ts: 2811 LOC"))).toBe(true)
    expect(
      grownRes.violations.some((v) => v.includes("forbidden new >2,000-LOC allowlist entry"))
    ).toBe(true)

    // 3c. Rejects unallowlisted Effect.runPromise, Effect.runPromiseWith, ManagedRuntime.make, and aliased Fx.runSync
    const effectEscapeRoot = buildSyntheticRepo()
    fs.writeFileSync(
      path.join(effectEscapeRoot, "packages/agent/src/escape.ts"),
      [
        'import * as Fx from "effect/Effect"',
        'import { ManagedRuntime } from "effect"',
        "export const runA = (e: unknown) => Effect.runPromise(e as never)",
        "export const runB = (c: unknown) => Effect.runPromiseWith(c as never)",
        "export const runC = (e: unknown) => Fx.runSync(e as never)",
        "export const rt = ManagedRuntime.make({} as never)",
        ""
      ].join("\n")
    )
    const effectRes = thinCore.auditThinCoreWorkspace({ rootDir: effectEscapeRoot })
    expect(effectRes.ok).toBe(false)
    expect(
      effectRes.violations.some((v) => v.includes("escape.ts: 2 direct Effect.run*"))
    ).toBe(true)
    expect(
      effectRes.violations.some((v) => v.includes("escape.ts: 1 Effect.run*With"))
    ).toBe(true)
    expect(
      effectRes.violations.some((v) => v.includes("escape.ts: 1 ManagedRuntime.make"))
    ).toBe(true)

    // 3d. Rejects forbidden vertical SDK imports (@slack/bolt, playwright, @linear/sdk, sharp) & >9 dependencies
    const bloatRoot = buildSyntheticRepo()
    fs.writeFileSync(
      path.join(bloatRoot, "apps/psionic-code/src/slackBridge.ts"),
      [
        'import { App } from "@slack/bolt"',
        'import { chromium } from "playwright"',
        'import { LinearClient } from "@linear/sdk"',
        'import sharp from "sharp"',
        "export const bad = [App, chromium, LinearClient, sharp]",
        ""
      ].join("\n")
    )
    const tenDeps = Object.fromEntries(
      Array.from({ length: 10 }, (_, idx) => [`dep-${idx}`, "1.0.0"])
    )
    fs.writeFileSync(
      path.join(bloatRoot, "apps/psionic-code/package.json"),
      JSON.stringify({ dependencies: { ...tenDeps, telegraf: "^4.0.0" } }, null, 2)
    )
    const bloatRes = thinCore.auditThinCoreWorkspace({ rootDir: bloatRoot })
    expect(bloatRes.ok).toBe(false)
    expect(bloatRes.violations.some((v) => v.includes('"@slack/bolt"'))).toBe(true)
    expect(bloatRes.violations.some((v) => v.includes('"playwright"'))).toBe(true)
    expect(bloatRes.violations.some((v) => v.includes('"@linear/sdk"'))).toBe(true)
    expect(bloatRes.violations.some((v) => v.includes('"sharp"'))).toBe(true)
    expect(bloatRes.violations.some((v) => v.includes('"telegraf"'))).toBe(true)
    expect(
      bloatRes.violations.some((v) => v.includes("runtime dependencies count 11 exceeds ceiling of 9"))
    ).toBe(true)

    // 3e. Rejects interior ManagedRuntime `.run*` escapes (`agentEnvRuntime.runPromise`, `customRuntime.runFork`,
    //     and `runPromise` on a syncRunOnly boundary file) while permitting `runSyncExit` on `cliArgs.ts`
    const runtimeEscapeRoot = buildSyntheticRepo()
    fs.writeFileSync(
      path.join(runtimeEscapeRoot, "apps/psionic-code/src/interiorEscape.ts"),
      [
        'import { agentEnvRuntime } from "@openagentsinc/agent/agentEnvConfig.ts"',
        "const customRuntime = { runFork: (_e: unknown) => {} }",
        "export const bad1 = (e: unknown) => agentEnvRuntime.runPromise(e as never)",
        "export const bad2 = (e: unknown) => customRuntime.runFork(e as never)",
        ""
      ].join("\n")
    )
    fs.writeFileSync(
      path.join(runtimeEscapeRoot, "apps/psionic-code/src/cliArgs.ts"),
      [
        "const syncPersistenceRuntime = { runSyncExit: (_e: unknown) => {}, runPromise: (_e: unknown) => {} }",
        "export const okSync = (e: unknown) => syncPersistenceRuntime.runSyncExit(e as never)",
        "export const badAsync = (e: unknown) => syncPersistenceRuntime.runPromise(e as never)",
        ""
      ].join("\n")
    )
    const runtimeEscapeRes = thinCore.auditThinCoreWorkspace({ rootDir: runtimeEscapeRoot })
    expect(runtimeEscapeRes.ok).toBe(false)
    expect(
      runtimeEscapeRes.violations.some((v) =>
        v.includes("interiorEscape.ts: 2 interior runtime.run* escape(s)")
      )
    ).toBe(true)
    expect(
      runtimeEscapeRes.violations.some((v) =>
        v.includes("cliArgs.ts: syncRunOnly boundary forbids async/fork/agentEnvRuntime call(s) [L3:syncPersistenceRuntime.runPromise]")
      )
    ).toBe(true)

    // 3f. Rejects multi-statement `;`-packed single lines (`>= 4` statements on a single line)
    const packedRoot = buildSyntheticRepo()
    fs.writeFileSync(
      path.join(packedRoot, "apps/psionic-code/src/packedHack.ts"),
      [
        "export function packed(): number {",
        "  const a = 1; const b = 2; const c = 3; const d = 4; return a + b + c + d;",
        "}",
        ""
      ].join("\n")
    )
    const packedRes = thinCore.auditThinCoreWorkspace({ rootDir: packedRoot })
    expect(packedRes.ok).toBe(false)
    expect(
      packedRes.violations.some((v) =>
        v.includes("packedHack.ts: 1 multi-statement ;-packed line(s) [L2(5 stmts)]")
      )
    ).toBe(true)
  }, 60_000)
})
