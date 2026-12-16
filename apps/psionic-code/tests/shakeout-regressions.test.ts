import { PassThrough } from "node:stream"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import { parseCliArgs } from "../src/cli.ts"
import { ChatSession } from "../src/chat/session.ts"
import { runAcpServer } from "../src/modes/acp.ts"
import { buildHudFooterSnapshot } from "../src/tui/chatApp.ts"
import { resolveThemePreset } from "../src/tui/theme.ts"

describe("programmatic shakeout regressions", () => {
  it("gates cloud/updater subcommands cleanly in local build without falling through", () => {
    const cloudEnabled =
      typeof __PSIONIC_FEATURE_CLOUD__ !== "undefined" && __PSIONIC_FEATURE_CLOUD__
    const updaterEnabled =
      typeof __PSIONIC_FEATURE_UPDATER__ !== "undefined" && __PSIONIC_FEATURE_UPDATER__
    const login = parseCliArgs(["login"])
    const provider = parseCliArgs(["provider"])
    const update = parseCliArgs(["update"])
    if (cloudEnabled) {
      expect(login.mode).toBe("login")
      expect(provider.mode).toBe("provider")
    } else {
      expect(login.mode).toBe("error")
      expect(provider.mode).toBe("error")
    }
    if (updaterEnabled) {
      expect(update.mode).toBe("update")
    } else {
      expect(update.mode).toBe("error")
    }
  })

  it("estimates non-zero live context tokens (system + tools + observed usage) and resets on clear", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        [
          'data: {"id":"cmpl-1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":null}]}',
          'data: {"id":"cmpl-1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":9200,"completion_tokens":450,"total_tokens":9650}}',
          "data: [DONE]"
        ].join("\n\n") + "\n\n",
        {
          status: 200,
          headers: { "content-type": "text/event-stream" }
        }
      )

    const session = new ChatSession(
      {
        provider: "psionic",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "qwen4-35b-a3b",
        contextLimit: 65_536
      },
      "You are Psionic Code, a helpful engineering assistant.",
      [],
      "local",
      undefined,
      undefined,
      process.cwd(),
      undefined,
      { contextWindowTokens: 65_536 }
    )

    const bootTokens = session.getEstimatedContextTokens()
    expect(bootTokens).toBeGreaterThan(0)

    await Effect.runPromise(
      session.streamTurn("Say OK", { fetchImpl: mockFetch }).pipe(Stream.runDrain)
    )

    const postTurnTokens = session.getEstimatedContextTokens()
    expect(postTurnTokens).toBeGreaterThanOrEqual(9_650)

    const hud = buildHudFooterSnapshot({
      endpoint: session.getEndpoint(),
      mode: "local",
      estimatedContextTokens: postTurnTokens,
      contextWindowTokens: session.getEffectiveContextWindowTokens(),
      rightText: "",
      columns: 120,
      rows: 36,
      theme: resolveThemePreset("dark").tokens
    })
    expect(hud.contextMeter).toBeDefined()
    expect(hud.contextMeter!.usedPercent).toBeGreaterThanOrEqual(14)
    expect(hud.contextMeter!.label).not.toBe("ctx 0%")

    // Passing an explicit override window uses that denominator rather than endpoint default
    const customHud = buildHudFooterSnapshot({
      endpoint: {
        provider: "psionic",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "custom-model"
      },
      mode: "local",
      estimatedContextTokens: 16_384,
      contextWindowTokens: 32_768,
      rightText: "",
      columns: 120,
      rows: 36,
      theme: resolveThemePreset("dark").tokens
    })
    expect(customHud.contextMeter?.usedPercent).toBe(50)

    session.clear()
    expect(session.getEstimatedContextTokens()).toBeLessThan(postTurnTokens)
  })

  it("drains queued ACP initialize request before exiting when stdin closes immediately", async () => {
    const input = new PassThrough()
    const chunks: Array<string> = []
    const output = {
      write(chunk: string | Uint8Array): boolean {
        chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
        return true
      }
    }

    const req = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: 1, clientCapabilities: {} }
    })
    input.end(`${req}\n`)

    const code = await runAcpServer({
      input,
      output,
      installSignalHandlers: false,
      enableStdoutGuard: false
    })

    expect(code).toBe(0)
    const lines = chunks
      .join("")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
    expect(lines.length).toBeGreaterThanOrEqual(1)
    const resp = JSON.parse(lines[0]!) as { id?: unknown; result?: { protocolVersion?: number } }
    expect(resp.id).toBe(1)
    expect(resp.result?.protocolVersion).toBe(1)
  })
})
