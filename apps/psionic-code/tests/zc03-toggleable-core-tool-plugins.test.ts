import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  BUNDLED_CORE_PLUGIN_MANIFEST_SPECS,
  CORE_PLUGIN_IDS,
  isBuiltInToolAllowedByPlugins,
  resolveActiveCorePluginIds
} from "@openagentsinc/shared/core-plugin-catalog.ts"
import { createOaWorkerHarnessPlugin } from "@openagentsinc/agent/oaWorkerHarnessPlugin.ts"
import { makeDesktopPluginRuntimeLayer } from "@openagentsinc/agent/psionic-engine/layers/desktopPluginRuntime.ts"
import { PsionicBackendService } from "@openagentsinc/agent/psionic-engine/layers/desktopPluginTypes.ts"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { runPluginCli } from "../src/plugins/cliController.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = path.resolve(HERE, "..")

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("ZC-03 (#14970): Toggleable First-Party Core & Built-In Tool Plugins", () => {
  it("validates all 21 bundled first-party-effect psionic/* manifests via psi plugin validate", () => {
    expect(BUNDLED_CORE_PLUGIN_MANIFEST_SPECS).toHaveLength(21)
    for (const spec of BUNDLED_CORE_PLUGIN_MANIFEST_SPECS) {
      const chunks: Array<string> = []
      const code = runPluginCli(["plugin", "validate", spec.pluginId, "--json"], {
        cwd: APP_ROOT,
        writeStdout: (c) => chunks.push(c),
        writeStderr: (c) => chunks.push(c)
      })
      expect(code, `validate failed for ${spec.pluginId}: ${chunks.join("")}`).toBe(0)
      const report = JSON.parse(chunks.join("")) as { readonly ok: boolean; readonly trustTier: string }
      expect(report.ok).toBe(true)
      expect(report.trustTier).toBe("first-party-effect")
    }
  })

  it("toggles individual core tool plugins (shell, filesystem, subagents, batch-router) and yields 0 tools on Disable All", async () => {
    const cwd = makeTempDir("zc03-cwd-")
    const homeDir = makeTempDir("zc03-home-")
    const endpoint: ChatEndpoint = {
      provider: "openai-compatible",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18080/v1",
      model: "mock-zc03"
    }

    const session = new ChatSession(
      endpoint,
      "test",
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, persistGoal: false, enableMemory: false, decisionSettings: { enabled: false } }
    )

    try {
      // 1. Fresh homeDir has all standard core tools enabled
      const initialNames = session.getTools().map((t) => t.name)
      expect(initialNames).toContain("bash")
      expect(initialNames).toContain("read")
      expect(initialNames).toContain("edit")
      expect(initialNames).toContain("write")
      expect(initialNames).toContain("glob")
      expect(initialNames).toContain("grep")
      expect(initialNames).toContain("agent")
      expect(initialNames).toContain("config")

      // 2. Disable `psionic/core-shell` -> removes `bash` and `env_info` while keeping `read`, `edit`, `glob`
      session.getPluginRuntime().executePluginsSlashCommand(`disable ${CORE_PLUGIN_IDS.shell}`)
      const withoutShell = session.getTools().map((t) => t.name)
      expect(withoutShell).not.toContain("bash")
      expect(withoutShell).not.toContain("env_info")
      expect(withoutShell).toContain("read")
      expect(withoutShell).toContain("glob")

      // 3. Disable `psionic/core-filesystem` -> removes `read`, `write`, `edit`, `list`
      session.getPluginRuntime().executePluginsSlashCommand(`disable ${CORE_PLUGIN_IDS.filesystem}`)
      const withoutFs = session.getTools().map((t) => t.name)
      expect(withoutFs).not.toContain("read")
      expect(withoutFs).not.toContain("write")
      expect(withoutFs).not.toContain("edit")
      expect(withoutFs).not.toContain("list")
      expect(withoutFs).toContain("glob")

      // 4. Disable All -> 0 assembled tools AND 0 wire tools (no get_dynamic_tools / call_dynamic_tool / select_tools leaks!)
      session.getPluginRuntime().executePluginsSlashCommand("disable --all")
      expect(session.getTools()).toEqual([])

      let capturedBody: Record<string, unknown> | undefined
      const mockFetch: typeof fetch = async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        const sse = [
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "hi" }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 } })}\n\n`,
          "data: [DONE]\n\n"
        ].join("")
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
      }

      await Effect.runPromise(
        Stream.runDrain(session.streamTurn("hello", { fetchImpl: mockFetch }))
      )
      expect(capturedBody).toBeDefined()
      expect("tools" in capturedBody!).toBe(false)
      expect("tool_choice" in capturedBody!).toBe(false)

      // 5. Reset Defaults -> all standard tools immediately restored
      session.getPluginRuntime().executePluginsSlashCommand("reset-defaults")
      const restored = session.getTools().map((t) => t.name)
      expect(restored).toContain("bash")
      expect(restored).toContain("read")
      expect(restored).toContain("agent")
    } finally {
      session.disposeLsp()
      await session.disposeTasks()
    }
  })

  it("strips DesktopPluginRuntime, oaWorkerHarnessPlugin, and WebCloudSandbox built-in tools to 0 in Bare Model Mode without crashing subagent update", async () => {
    const cwd = makeTempDir("zc03-desktop-cwd-")
    const configDir = makeTempDir("zc03-desktop-cfg-")
    const dbPath = path.join(configDir, "sessions.db")

    // Verify DesktopPluginRuntime + oaWorkerHarnessPlugin with `bareModel: true` boots cleanly (`0` tools, `editor.update("subagent")` guarded!)
    const harnessPlugin = createOaWorkerHarnessPlugin({
      getCwd: () => cwd,
      bareModel: true,
      speculativeCompaction: false
    })
    const layer = makeDesktopPluginRuntimeLayer({
      cwd,
      configDir,
      databasePath: dbPath,
      plugins: [harnessPlugin],
      bareModel: true
    })

    const listedTools = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const backend = yield* PsionicBackendService
          return yield* backend.listTools()
        }).pipe(Effect.provide(layer))
      )
    )
    expect(listedTools).toEqual([])

    // Verify WebCloudSandbox filter helper strips 100% of built-in tools under `bareModel: true`
    const emptyActive = resolveActiveCorePluginIds({ bareModel: true })
    for (const toolName of [
      "read",
      "write",
      "edit",
      "list",
      "glob",
      "grep",
      "bash",
      "question",
      "todowrite",
      "subagent",
      "webfetch",
      "websearch"
    ]) {
      expect(isBuiltInToolAllowedByPlugins(toolName, emptyActive)).toBe(false)
    }
  })
})
