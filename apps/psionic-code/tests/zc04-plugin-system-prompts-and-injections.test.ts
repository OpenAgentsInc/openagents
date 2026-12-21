import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { CORE_PLUGIN_IDS } from "@openagentsinc/shared/core-plugin-catalog.ts"
import { createNeonProviderPlugin } from "@openagentsinc/agent/neonProviderPlugin.ts"
import { createOaWorkerHarnessPlugin } from "@openagentsinc/agent/oaWorkerHarnessPlugin.ts"
import { makeDesktopPluginRuntimeLayer } from "@openagentsinc/agent/psionic-engine/layers/desktopPluginRuntime.ts"
import { PsionicBackendService } from "@openagentsinc/agent/psionic-engine/layers/desktopPluginTypes.ts"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"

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

describe("ZC-04 (#14971): Plugin-Owned System Prompts & Per-Turn Context Injections", () => {
  it("emits 0 system prompt bytes and 0 synthetic tags across multi-turn prompts when all plugins are disabled", async () => {
    const cwd = makeTempDir("zc04-cwd-")
    const homeDir = makeTempDir("zc04-home-")

    // Seed AGENTS.md, gotchas.md, and a referenced @sample.ts file to verify none leak when plugins are disabled!
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "SECRET_AGENTS_STANDING_ORDER\n", "utf8")
    fs.mkdirSync(path.join(cwd, ".openagents"), { recursive: true })
    fs.writeFileSync(path.join(cwd, ".openagents", "gotchas.md"), "SECRET_GOTCHA_ITEM\n", "utf8")
    fs.writeFileSync(path.join(cwd, "sample.ts"), "export const x = 42;\n", "utf8")

    const endpoint: ChatEndpoint = {
      provider: "openai-compatible",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:18080/v1",
      model: "mock-bare-model"
    }

    const session = new ChatSession(
      endpoint,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, persistGoal: false }
    )

    try {
      // With defaults enabled, AGENTS.md and bash/read rules are present
      expect(session.getResolvedSystemPrompt()).toContain("SECRET_AGENTS_STANDING_ORDER")
      expect(session.getResolvedSystemPrompt()).toContain("`bash`")

      // Disable ONLY `psionic/core-shell` -> `bash` & Git rules disappear while `read`/`edit` & `AGENTS.md` stay!
      session.getPluginRuntime().executePluginsSlashCommand(`disable ${CORE_PLUGIN_IDS.shell}`)
      const noShellPrompt = session.getResolvedSystemPrompt()
      expect(noShellPrompt).not.toContain("`bash`")
      expect(noShellPrompt).not.toContain("Git Safety & Reversibility")
      expect(noShellPrompt).toContain("`read`")
      expect(noShellPrompt).toContain("SECRET_AGENTS_STANDING_ORDER")

      // Disable `psionic/core-project-instructions` -> `AGENTS.md` disappears!
      session
        .getPluginRuntime()
        .executePluginsSlashCommand(`disable ${CORE_PLUGIN_IDS.projectInstructions}`)
      expect(session.getResolvedSystemPrompt()).not.toContain("SECRET_AGENTS_STANDING_ORDER")

      // Disable ALL plugins -> 0 system prompt bytes and 0 synthetic tags across Turn 1 and Turn 2!
      session.getPluginRuntime().executePluginsSlashCommand("disable --all")
      expect(session.getResolvedSystemPrompt()).toBe("")

      const capturedBodies: Array<Record<string, unknown>> = []
      const mockFetch: typeof fetch = async (_url, init) => {
        capturedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>)
        const sse = [
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "plain reply" }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } })}\n\n`,
          "data: [DONE]\n\n"
        ].join("")
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
      }

      // Turn 1: includes `@sample.ts` mention and action phrasing ("Fix sample.ts")
      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Fix @sample.ts now", { fetchImpl: mockFetch })
        )
      )
      expect(capturedBodies).toHaveLength(1)
      const body1 = capturedBodies[0]!
      expect("tools" in body1).toBe(false)
      expect("tool_choice" in body1).toBe(false)
      expect(body1["messages"]).toEqual([{ role: "user", content: "Fix @sample.ts now" }])

      // Turn 2: verify 0 `<system-reminder>`, 0 `<context-delta>`, 0 `<attached_file>`, 0 system message
      await Effect.runPromise(
        Stream.runDrain(
          session.streamTurn("Second turn check", { fetchImpl: mockFetch })
        )
      )
      expect(capturedBodies).toHaveLength(2)
      const body2 = capturedBodies[1]!
      expect("tools" in body2).toBe(false)
      expect(body2["messages"]).toEqual([
        { role: "user", content: "Fix @sample.ts now" },
        { role: "assistant", content: "plain reply" },
        { role: "user", content: "Second turn check" }
      ])
    } finally {
      session.disposeLsp()
      await session.disposeTasks()
    }
  })

  it("suppresses neonProviderPlugin system notice, oaWorkerHarnessPlugin prompt, and Desktop auto-title in Bare Model Mode", async () => {
    const cwd = makeTempDir("zc04-desktop-cwd-")
    const configDir = makeTempDir("zc04-desktop-cfg-")
    const dbPath = path.join(configDir, "sessions.db")

    const fetchCalls: Array<{ readonly url: string; readonly body: Record<string, unknown> }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      const rawBody =
        typeof init?.body === "string"
          ? init.body
          : input instanceof Request
            ? await input.clone().text()
            : "{}"
      fetchCalls.push({ url, body: JSON.parse(rawBody || "{}") as Record<string, unknown> })
      const sse = [
        `data: ${JSON.stringify({ id: "cmpl_1", choices: [{ index: 0, delta: { content: "hello from bare model" }, finish_reason: null }] })}\n\n`,
        `data: ${JSON.stringify({ id: "cmpl_1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } })}\n\n`,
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
      plugins: [neonPlugin, harnessPlugin],
      bareModel: true,
      fetchImpl: mockFetch
    })

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const backend = yield* PsionicBackendService
          const created = yield* backend.sessions.create({ location: { directory: cwd } })
          yield* backend.sessions.prompt({
            sessionID: created.id,
            text: "just say hello"
          })
          // Wait briefly for the background turn fiber to complete
          for (let i = 0; i < 40 && fetchCalls.length === 0; i += 1) {
            yield* Effect.promise(() => new Promise((r) => setTimeout(r, 15)))
          }
          // Wait 50ms more to confirm NO auto-title follow-up request is sent!
          yield* Effect.promise(() => new Promise((r) => setTimeout(r, 50)))
        }).pipe(Effect.provide(layer))
      )
    )

    // Exactly 1 outbound request (0 auto-title requests!), 0 system messages, 0 tools!
    expect(fetchCalls).toHaveLength(1)
    const sent = fetchCalls[0]!.body
    expect("tools" in sent).toBe(false)
    expect("tool_choice" in sent).toBe(false)
    expect("system" in sent).toBe(false)
    const msgs = sent["messages"] as ReadonlyArray<{ readonly role: string; readonly content: unknown }>
    expect(msgs.some((m) => m.role === "system")).toBe(false)
    expect(JSON.stringify(sent)).not.toContain("PINNED_SHOULD_NOT_APPEAR")
  })
})
