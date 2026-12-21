import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { serializeLocalChatMessages } from "@openagentsinc/agent/psionic-engine/providers/localPsionicWireHelpers.ts"
import { BUNDLED_CORE_PLUGIN_MANIFEST_SPECS } from "@openagentsinc/shared/core-plugin-catalog.ts"
import {
  buildProviderRequestSpec,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import { buildAnthropicRequestSpecImpl } from "../src/chat/providerCloud.ts"
import { ChatSession } from "../src/chat/session.ts"
import { runPluginCli } from "../src/plugins/cliController.ts"
import { disableAllPlugins } from "../src/plugins/trustStore.ts"
import { buildHudFooterSnapshot } from "../src/tui/chromeHelpers.ts"
import { DEFAULT_KEYBINDINGS } from "../src/tui/keymap.ts"
import { isSafeImmediateSlashCommand } from "../src/tui/promptQueue.ts"
import { PSIONIC_DARK_THEME } from "../src/tui/theme.ts"

const tempDirs: Array<string> = []
const servers: Array<http.Server> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()))
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

async function startCapturingSseServer(replyText = "Bare model reply."): Promise<{
  readonly baseUrl: string
  readonly capturedBodies: Array<Record<string, unknown>>
}> {
  const capturedBodies: Array<Record<string, unknown>> = []
  const server = http.createServer(async (req, res) => {
    let raw = ""
    for await (const chunk of req) {
      raw += chunk
    }
    if (req.url?.endsWith("/chat/completions")) {
      capturedBodies.push(JSON.parse(raw || "{}") as Record<string, unknown>)
      res.writeHead(200, { "content-type": "text/event-stream" })
      const delta = JSON.stringify({
        id: `chatcmpl_${capturedBodies.length}`,
        choices: [{ index: 0, delta: { content: replyText }, finish_reason: "stop" }],
        usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 }
      })
      res.write(`data: ${delta}\n\n`)
      res.end("data: [DONE]\n\n")
      return
    }
    res.writeHead(200, { "content-type": "application/json" })
    res.end("{}")
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address()
  const port = typeof addr === "object" && addr ? addr.port : 0
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    capturedBodies
  }
}

describe("ZC-06 (#14973): End-to-End Zero-Core Bare Model Verification", () => {
  it("(a) emits pure user-only wire payloads with zero system, instructions, tools, or tool_choice across Chat Completions, Responses, Messages, and Local PsionicWire v2", () => {
    const bareMessages = [
      { role: "system" as const, content: "   " },
      { role: "user" as const, content: "hello" }
    ]

    // 1. OpenAI Chat Completions
    const chatSpec = buildProviderRequestSpec(
      {
        provider: "openai-compatible",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      },
      bareMessages,
      [],
      "auto",
      undefined,
      undefined
    )
    const chatBody = JSON.parse(chatSpec.body) as Record<string, unknown>
    expect(chatBody["messages"]).toEqual([{ role: "user", content: "hello" }])
    expect("system" in chatBody).toBe(false)
    expect("instructions" in chatBody).toBe(false)
    expect("tools" in chatBody).toBe(false)
    expect("tool_choice" in chatBody).toBe(false)

    // 2. OpenAI Responses (/v1/responses)
    const responsesSpec = buildProviderRequestSpec(
      {
        provider: "openai-compatible",
        protocol: "openai-responses",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "local/pq4a"
      },
      bareMessages,
      [],
      "auto",
      undefined,
      undefined
    )
    const responsesBody = JSON.parse(responsesSpec.body) as Record<string, unknown>
    expect("system" in responsesBody).toBe(false)
    expect("instructions" in responsesBody).toBe(false)
    expect("tools" in responsesBody).toBe(false)
    expect("tool_choice" in responsesBody).toBe(false)
    expect(responsesBody["input"]).toEqual([
      {
        type: "message",
        role: "user",
        content: "hello"
      }
    ])

    // 3. Messages (/v1/messages)
    const messagesSpec = buildAnthropicRequestSpecImpl({
      endpoint: {
        provider: "custom",
        protocol: "anthropic",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "custom-messages-model"
      },
      normalizedBaseUrl: "http://127.0.0.1:8093/v1",
      headers: new Headers({ "content-type": "application/json" }),
      messages: bareMessages,
      systemMessages: "   ",
      tools: [],
      toolChoice: "auto",
      reasoningEffort: undefined,
      stream: true
    })
    const messagesBody = JSON.parse(messagesSpec.body) as Record<string, unknown>
    expect(messagesBody["messages"]).toEqual([
      {
        role: "user",
        content: [{ type: "text", text: "hello", cache_control: { type: "ephemeral" } }]
      }
    ])
    expect("system" in messagesBody).toBe(false)
    expect("instructions" in messagesBody).toBe(false)
    expect("tools" in messagesBody).toBe(false)
    expect("tool_choice" in messagesBody).toBe(false)

    // 4. Local PsionicWire v2
    expect(serializeLocalChatMessages(bareMessages, "")).toEqual([
      { role: "user", content: "hello" }
    ])
  })

  it("(b) & (c) sends 0 system bytes, 0 tools, and 0 synthetic reminders/nudges across multi-turn action prompts while preserving only /plugins, /exit, and Ctrl+X P", async () => {
    const homeDir = makeTempDir("zc06-bare-home-")
    const cwd = makeTempDir("zc06-bare-cwd-")
    fs.writeFileSync(path.join(cwd, "AGENTS.md"), "NEVER_SEND_STANDING_INSTRUCTIONS\n", "utf8")
    fs.mkdirSync(path.join(cwd, ".openagents"), { recursive: true })
    fs.writeFileSync(path.join(cwd, ".openagents", "gotchas.md"), "NEVER_SEND_GOTCHAS\n", "utf8")
    fs.writeFileSync(path.join(cwd, "sample.ts"), "export const answer = 42;\n", "utf8")

    disableAllPlugins({ homeDir })
    const { baseUrl, capturedBodies } = await startCapturingSseServer("Plain base model response.")

    const endpoint: ChatEndpoint = {
      provider: "openai-compatible",
      protocol: "openai",
      baseUrl,
      model: "bare-test-model"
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
      { homeDir, trustedWorkspace: true }
    )

    expect(session.getActivePluginSnapshot().bareModelMode).toBe(true)
    expect(session.getTools()).toEqual([])
    expect(session.getResolvedSystemPrompt()).toBe("")

    // (c) Escape hatches: ONLY /plugins, /exit, and Ctrl+X P
    expect(session.getCommandRegistry().listDescriptors().map((d) => d.name)).toEqual([
      "plugins",
      "exit"
    ])
    expect(
      DEFAULT_KEYBINDINGS.some(
        (b) => b.command === "global.openPluginsControlCenter" && b.key === "ctrl+x p"
      )
    ).toBe(true)
    const hud = buildHudFooterSnapshot({
      endpoint,
      mode: "local",
      bareModelMode: true,
      rightText: "",
      columns: 120,
      theme: PSIONIC_DARK_THEME
    })
    expect(hud.leftPlain).toContain("bare model · ctrl+x p")
    expect(isSafeImmediateSlashCommand("/plugins", session.getSlashCommandDescriptors())).toBe(true)
    expect(isSafeImmediateSlashCommand("/exit", session.getSlashCommandDescriptors())).toBe(true)
    expect(isSafeImmediateSlashCommand("/help", session.getSlashCommandDescriptors())).toBe(false)

    // (b) Multi-turn action prompts with @file mentions & commit verbs
    await Effect.runPromise(Stream.runDrain(session.streamTurn("hello")))
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Fix @sample.ts and commit it now")))

    expect(capturedBodies).toHaveLength(2)

    // Turn 1: exact single user message, zero system/tools/tool_choice
    const turn1 = capturedBodies[0]!
    expect(turn1["messages"]).toEqual([{ role: "user", content: "hello" }])
    expect("system" in turn1).toBe(false)
    expect("instructions" in turn1).toBe(false)
    expect("tools" in turn1).toBe(false)
    expect("tool_choice" in turn1).toBe(false)

    // Turn 2: zero synthetic tags, zero @file expansion, zero action nudges
    const turn2 = capturedBodies[1]!
    expect("tools" in turn2).toBe(false)
    expect("tool_choice" in turn2).toBe(false)
    const turn2Json = JSON.stringify(turn2)
    expect(turn2Json).not.toContain("NEVER_SEND_STANDING_INSTRUCTIONS")
    expect(turn2Json).not.toContain("NEVER_SEND_GOTCHAS")
    expect(turn2Json).not.toContain("<system-reminder>")
    expect(turn2Json).not.toContain("<context-delta>")
    expect(turn2Json).not.toContain("<attached_file")
    expect(turn2Json).not.toContain("<context_notes>")
    expect(turn2Json).not.toContain("<relevant-memories>")
    const turn2Messages = turn2["messages"] as ReadonlyArray<{ readonly role: string; readonly content: string }>
    expect(turn2Messages.some((m) => m.role === "system")).toBe(false)
  })

  it("(d) toggles live mid-session ON -> Bare Model OFF -> ON in one ChatSession without restart", async () => {
    const homeDir = makeTempDir("zc06-live-home-")
    const cwd = makeTempDir("zc06-live-cwd-")
    const { baseUrl, capturedBodies } = await startCapturingSseServer("Ack.")

    const endpoint: ChatEndpoint = {
      provider: "openai-compatible",
      protocol: "openai",
      baseUrl,
      model: "live-toggle-model"
    }

    // Empty homeDir -> all 20 bundled core plugins enabled out of the box!
    const session = new ChatSession(
      endpoint,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir, trustedWorkspace: true }
    )

    expect(session.getActivePluginSnapshot().bareModelMode).toBe(false)
    expect(session.getActivePluginSnapshot().activePluginIds.size).toBeGreaterThanOrEqual(
      BUNDLED_CORE_PLUGIN_MANIFEST_SPECS.length
    )
    expect(session.getTools().length).toBeGreaterThan(0)
    expect(session.getResolvedSystemPrompt().length).toBeGreaterThan(100)

    // Turn 1: Full default agent (system prompt + tools present)
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Turn 1 default")))
    const req1 = capturedBodies[0]!
    const req1Msgs = req1["messages"] as ReadonlyArray<{ readonly role: string }>
    expect(req1Msgs[0]?.role).toBe("system")
    expect(Array.isArray(req1["tools"]) && (req1["tools"] as Array<unknown>).length > 0).toBe(true)

    // Mid-session Disable All (`psi plugin disable --all` + `session.reloadPlugins()`)
    const outDisable: Array<string> = []
    expect(
      runPluginCli(["plugin", "disable", "--all"], {
        cwd,
        homeDir,
        writeStdout: (s) => outDisable.push(s),
        writeStderr: (s) => outDisable.push(s)
      })
    ).toBe(0)
    session.reloadPlugins()

    expect(session.getActivePluginSnapshot().bareModelMode).toBe(true)
    expect(session.getTools()).toEqual([])
    expect(session.getCommandRegistry().listDescriptors().map((d) => d.name)).toEqual([
      "plugins",
      "exit"
    ])

    // Turn 2: Bare Model Mode (0 system messages, 0 tools, 0 tool_choice)
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Turn 2 bare")))
    const req2 = capturedBodies[1]!
    const req2Msgs = req2["messages"] as ReadonlyArray<{ readonly role: string }>
    expect(req2Msgs.some((m) => m.role === "system")).toBe(false)
    expect("tools" in req2).toBe(false)
    expect("tool_choice" in req2).toBe(false)

    // Mid-session Reset Defaults (`psi plugin reset-defaults` + `session.reloadPlugins()`)
    expect(
      runPluginCli(["plugin", "reset-defaults"], {
        cwd,
        homeDir,
        writeStdout: () => {},
        writeStderr: () => {}
      })
    ).toBe(0)
    session.reloadPlugins()

    expect(session.getActivePluginSnapshot().bareModelMode).toBe(false)
    expect(session.getTools().length).toBeGreaterThan(0)
    expect(session.getCommandRegistry().resolve("help")).toBeDefined()
    expect(session.getCommandRegistry().resolve("rewind")).toBeDefined()

    // Turn 3: Full agent restored without restarting session
    await Effect.runPromise(Stream.runDrain(session.streamTurn("Turn 3 restored")))
    const req3 = capturedBodies[2]!
    const req3Msgs = req3["messages"] as ReadonlyArray<{ readonly role: string }>
    expect(req3Msgs[0]?.role).toBe("system")
    expect(Array.isArray(req3["tools"]) && (req3["tools"] as Array<unknown>).length > 0).toBe(true)
  })
})
