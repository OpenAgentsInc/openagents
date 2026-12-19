/**
 * Wave 4A integration tests for `apps/psionic-code`:
 * - `-p --server <url>` routing over `ServerConnection.resolve({ autostart: false, server })` + `PsionicClient`
 * - `createPsionicAcpServer` attaching to a live `PsionicDaemonServer` via `server: state.url`
 * - `resolveTuiServerConnection` (`--server` auto-start/attach & `--standalone` `stdin` EOF lease)
 * - `parseCliArgs` `--server` + `--standalone` mutual exclusion & non-loopback `--server` rejection
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { makeAcpClient, makeMemoryAcpTransportPair } from "@openagentsinc/effect-acp"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import { parseCliArgs } from "../src/cli.ts"
import {
  PsionicDaemonServer,
  readDaemonStateFile,
  resolveTuiServerConnection
} from "../src/daemon/index.ts"
import { createPsionicAcpServer } from "../src/modes/acp.ts"
import { runHeadlessPrompt } from "../src/modes/headless.ts"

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

function makeSseResponse(text: string): Response {
  const payload =
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 10 } })}\n\n` +
    `data: [DONE]\n\n`
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave 4A — Thin `-p`, `acp`, and TUI `ServerConnection.resolve` seam", () => {
  it("routes `-p --server <url>` and `acp` through a live PsionicDaemonServer over HttpApi + StreamSse", async () => {
    const tmpDir = makeTempDir("w4a-thin-modes-")
    const daemonDir = path.join(tmpDir, "daemon")
    const wsDir = path.join(tmpDir, "ws")
    fs.mkdirSync(wsDir, { recursive: true })

    const daemon = new PsionicDaemonServer({
      daemonDir,
      port: 0,
      defaultEndpoint: mockEndpoint,
      defaultSessionOptions: {
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      },
      fetchImpl: async () => makeSseResponse("Reply from shared daemon!")
    })

    try {
      const state = await daemon.start()
      expect(path.basename(daemon.statePath)).toBe("service.json")

      // 1. Headless `-p --server <url>` routes through the daemon!
      let stdoutText = ""
      const code = await runHeadlessPrompt({
        prompt: "Ping shared daemon",
        cwd: wsDir,
        server: state.url,
        token: state.token,
        outputFormat: "text",
        installSignalHandlers: false,
        writeStdout: (c) => {
          stdoutText += c
        },
        writeStderr: () => {}
      })
      expect(code).toBe(0)
      expect(stdoutText).toBe("Reply from shared daemon!\n")

      // 2. Stateless `acp` server attached to the exact same daemon!
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const pair = yield* makeMemoryAcpTransportPair()
            yield* createPsionicAcpServer(pair.server, {
              cwd: wsDir,
              server: state.url,
              token: state.token
            })
            const client = yield* makeAcpClient(pair.client)
            yield* client.initialize({ clientInfo: { name: "zed", version: "1.0.0" } })
            const created = yield* client.session.new({ cwd: wsDir })
            const promptRes = yield* client.session.promptUntilIdle({
              sessionId: created.sessionId,
              prompt: [{ type: "text", text: "Hello from ACP over daemon" }]
            })
            expect(promptRes.messageId).toMatch(/^msg_/)
            expect(promptRes.stopReason).toBe("end_turn")
          })
        )
      )
    } finally {
      await daemon.stop()
    }
  })

  it("supports resolveTuiServerConnection (--server auto-start/attach and --standalone zero-TCP) and CLI validation", async () => {
    expect(parseCliArgs(["--server", "--standalone"]).mode).toBe("error")
    expect(parseCliArgs(["--server", "http://192.168.1.9:4455"]).mode).toBe("error")
    expect(parseCliArgs(["--server", "http://127.0.0.1:4455"])).toMatchObject({
      mode: "tui",
      serverMode: true,
      serverUrl: "http://127.0.0.1:4455"
    })

    const tmpDir = makeTempDir("w4a-tui-conn-")
    const daemonDir = path.join(tmpDir, "daemon")

    // 1. `--server` auto-starts service.json daemon without blocking the TUI!
    const serverBridge1 = await resolveTuiServerConnection({
      server: true,
      daemonDir,
      defaultEndpoint: mockEndpoint
    })
    try {
      expect(serverBridge1.mode).toBe("started")
      expect(serverBridge1.inProcess).toBe(false)
      expect(readDaemonStateFile(daemonDir)?.url).toBe(serverBridge1.url)

      // Second TUI with `--server` attaches to the already-running daemon!
      const serverBridge2 = await resolveTuiServerConnection({
        server: true,
        daemonDir
      })
      try {
        expect(serverBridge2.mode).toBe("attached")
        expect(serverBridge2.url).toBe(serverBridge1.url)
      } finally {
        await serverBridge2.close()
      }
    } finally {
      await serverBridge1.close()
    }

    // 2. `--standalone` runs 0-TCP in-process ServerFetch
    const standaloneBridge = await resolveTuiServerConnection({
      standalone: true,
      daemonDir,
      defaultEndpoint: mockEndpoint
    })
    try {
      expect(standaloneBridge.inProcess).toBe(true)
      expect(standaloneBridge.standalone).toBe(true)
      const s = await standaloneBridge.ensureSession({ cwd: tmpDir })
      expect(s.cwd).toBe(tmpDir)
    } finally {
      await standaloneBridge.close()
    }

    // 3. `runDaemonCliCommand({ action: "start" })` exits cleanly with code 0 when `action: "stop"` is invoked!
    const cliStopDaemonDir = path.join(tmpDir, "cli-stop-daemon")
    const { runDaemonCliCommand } = await import("../src/daemon/client.ts")
    const startPromise = runDaemonCliCommand({
      action: "start",
      daemonDir: cliStopDaemonDir,
      json: true
    })
    const deadline = Date.now() + 5_000
    while (!readDaemonStateFile(cliStopDaemonDir) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20))
    }
    expect(readDaemonStateFile(cliStopDaemonDir)).toBeDefined()
    const stopCode = await runDaemonCliCommand({
      action: "stop",
      daemonDir: cliStopDaemonDir,
      json: true
    })
    expect(stopCode).toBe(0)
    const startCode = await startPromise
    expect(startCode).toBe(0)
    expect(readDaemonStateFile(cliStopDaemonDir)).toBeUndefined()
  })
})
