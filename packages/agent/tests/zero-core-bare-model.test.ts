import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  BUNDLED_CORE_PLUGIN_MANIFEST_SPECS,
  CORE_PLUGIN_IDS,
  isBuiltInToolAllowedByPlugins,
  isSlashCommandAllowedByPlugins,
  resolveActiveCorePluginIds
} from "@openagentsinc/shared/core-plugin-catalog.ts"
import { createNeonProviderPlugin } from "../src/neonProviderPlugin.ts"
import { createOaWorkerHarnessPlugin } from "../src/oaWorkerHarnessPlugin.ts"
import { stripEmptyWireToolsAndSystemInBody } from "../src/providers/wireToolSanitizer.ts"
import { hookContextToOpenAiPayload } from "../src/psionic-engine/layers/desktopPluginCodecAndTools.ts"
import { makeDesktopPluginRuntimeLayer } from "../src/psionic-engine/layers/desktopPluginRuntime.ts"
import { PsionicBackendService } from "../src/psionic-engine/layers/desktopPluginTypes.ts"
import { serializeLocalChatMessages } from "../src/psionic-engine/providers/localPsionicWireHelpers.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("ZC-06 (#14973): @openagentsinc/agent Zero-Core Bare Model Engine Verification", () => {
  it("resolves 20 default core plugins out-of-the-box and 0 plugins in Bare Model Mode with irreducible kernel slash commands", () => {
    const defaults = resolveActiveCorePluginIds()
    expect(defaults.size).toBe(BUNDLED_CORE_PLUGIN_MANIFEST_SPECS.length)
    expect(isBuiltInToolAllowedByPlugins("read", defaults)).toBe(true)
    expect(isBuiltInToolAllowedByPlugins("bash", defaults)).toBe(true)
    expect(isSlashCommandAllowedByPlugins("help", defaults)).toBe(true)

    const bare = resolveActiveCorePluginIds({ bareModel: true })
    expect(bare.size).toBe(0)
    expect(isBuiltInToolAllowedByPlugins("read", bare)).toBe(false)
    expect(isBuiltInToolAllowedByPlugins("bash", bare)).toBe(false)
    expect(isSlashCommandAllowedByPlugins("help", bare)).toBe(false)
    expect(isSlashCommandAllowedByPlugins("plugins", bare)).toBe(true)
    expect(isSlashCommandAllowedByPlugins("exit", bare)).toBe(true)
  })

  it("executes DesktopPluginRuntime + oaWorkerHarnessPlugin in Bare Model Mode with 0 system prompt bytes, 0 tools, and 0 auto-title sidecar calls", async () => {
    const cwd = makeTempDir("zc06-desktop-cwd-")
    const configDir = makeTempDir("zc06-desktop-cfg-")
    const dbPath = path.join(configDir, "sessions.db")
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "DESKTOP_SECRET_INSTRUCTIONS\n", "utf8")

    const capturedRequests: Array<Record<string, unknown>> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const rawBody =
        typeof init?.body === "string"
          ? init.body
          : input instanceof Request
            ? await input.clone().text()
            : "{}"
      capturedRequests.push(JSON.parse(rawBody || "{}") as Record<string, unknown>)
      const sse = [
        `data: ${JSON.stringify({ id: "cmpl_1", choices: [{ index: 0, delta: { content: "Bare desktop answer." }, finish_reason: null }] })}\n\n`,
        `data: ${JSON.stringify({ id: "cmpl_1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } })}\n\n`,
        "data: [DONE]\n\n"
      ].join("")
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
    }

    const neonPlugin = createNeonProviderPlugin({
      getApiOrigin: () => "http://127.0.0.1:19999",
      getAuthHeader: () => "Bearer test_token",
      getPinnedContext: () => "PINNED_SHOULD_NOT_APPEAR",
      enableRequestCompression: false,
      bareModel: true
    })
    const harnessPlugin = createOaWorkerHarnessPlugin({
      getCwd: () => cwd,
      getPinnedContext: () => "HARNESS_PINNED_SHOULD_NOT_APPEAR",
      bareModel: true,
      speculativeCompaction: false
    })

    const layer = makeDesktopPluginRuntimeLayer({
      cwd,
      configDir,
      databasePath: dbPath,
      bareModel: true,
      plugins: [neonPlugin, harnessPlugin],
      fetchImpl: mockFetch
    })

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const backend = yield* PsionicBackendService
          const created = yield* backend.sessions.create({ location: { directory: cwd } })
          yield* backend.sessions.prompt({
            sessionID: created.id,
            text: "hello"
          })
          for (let i = 0; i < 40 && capturedRequests.length === 0; i += 1) {
            yield* Effect.promise(() => new Promise((r) => setTimeout(r, 15)))
          }
          yield* Effect.promise(() => new Promise((r) => setTimeout(r, 50)))
        }).pipe(Effect.provide(layer))
      )
    )

    expect(capturedRequests).toHaveLength(1)
    const wire = capturedRequests[0]!
    expect(wire["messages"]).toEqual([{ role: "user", content: "hello" }])
    expect("system" in wire).toBe(false)
    expect("instructions" in wire).toBe(false)
    expect("tools" in wire).toBe(false)
    expect("tool_choice" in wire).toBe(false)
    const wireJson = JSON.stringify(wire)
    expect(wireJson).not.toContain("DESKTOP_SECRET_INSTRUCTIONS")
    expect(wireJson).not.toContain("PINNED_SHOULD_NOT_APPEAR")
    expect(wireJson).not.toContain("HARNESS_PINNED_SHOULD_NOT_APPEAR")

    // Verify wire codec helpers directly as well
    const payload = hookContextToOpenAiPayload({
      modelId: "bare-desktop-model",
      system: [],
      messages: [{ role: "user", content: "hello" }],
      tools: {},
      toolChoice: "auto"
    })
    expect(payload.messages).toEqual([{ role: "user", content: "hello" }])
    expect("tools" in payload).toBe(false)
    expect("tool_choice" in payload).toBe(false)

    const rawBody: Record<string, unknown> = {
      model: "bare",
      messages: [{ role: "system", content: "" }, { role: "user", content: "hello" }],
      tools: [],
      tool_choice: "auto"
    }
    stripEmptyWireToolsAndSystemInBody(rawBody)
    expect(rawBody["messages"]).toEqual([{ role: "user", content: "hello" }])
    expect("tools" in rawBody).toBe(false)
    expect("tool_choice" in rawBody).toBe(false)
    expect(serializeLocalChatMessages([{ role: "user", content: "hello" }], "")).toEqual([
      { role: "user", content: "hello" }
    ])
    expect(CORE_PLUGIN_IDS.sessionCommands).toBe("psionic/core-session-commands")
  })
})
