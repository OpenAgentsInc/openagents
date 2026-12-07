import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  AGENT_Q_MODEL_OPTION_ID,
  OpenAgentsEngine,
  RemoteHostTailnetRpcClient,
  buildExecutionHostChangedContextDelta,
  makeRemoteHostExecutionWorld,
  shouldUseColocatedControllerFastPath
} from "../src/index.ts"

interface MockRemoteHostServer {
  readonly port: number
  readonly hostId: string
  readonly grantId: string
  readonly rpcLog: Array<{ readonly op: string; readonly params: Record<string, unknown> }>
  readonly close: () => Promise<void>
}

const startMockRemoteHostServer = async (rootDir: string, label: string): Promise<MockRemoteHostServer> => {
  const hostId = "a".repeat(64)
  const grantId = "b".repeat(64)
  const rpcLog: Array<{ readonly op: string; readonly params: Record<string, unknown> }> = []
  const execJobs = new Map<
    string,
    { readonly stdoutChunks: ReadonlyArray<string>; pollCount: number; killed: boolean }
  >()

  const server = net.createServer((sock) => {
    let buf = ""
    let directOk = false
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8")
      while (true) {
        const nl = buf.indexOf("\n")
        if (nl < 0) break
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        const msg = JSON.parse(line) as Record<string, unknown>
        if (!directOk) {
          if (msg["v"] === "openagents.host-tailnet-grant-request.v1") {
            sock.write(
              JSON.stringify({
                v: "openagents.host-tailnet-grant.v1",
                host: hostId,
                label,
                grant: grantId,
                epoch: 1,
                expires: Math.floor(Date.now() / 1000) + 86_400,
                refused: null
              }) + "\n"
            )
            sock.end()
            return
          }
          if (msg["v"] === "openagents.history-observer-direct.v1") {
            directOk = true
            sock.write(
              JSON.stringify({
                v: "openagents.history-observer-direct.v1",
                refused: null
              }) + "\n"
            )
            continue
          }
          sock.end()
          return
        }

        const op = String(msg["op"] ?? "")
        const reqId = String(msg["requestId"] ?? "")
        rpcLog.push({ op, params: msg })

        const reply = (body: Record<string, unknown>) => {
          sock.write(
            JSON.stringify({
              schema: "openagents.host.workspace-tool.v1",
              requestId: reqId,
              ...body
            }) + "\n"
          )
        }

        if (op === "StepZeroProbe") {
          reply({
            ok: true,
            os: "Linux",
            arch: "x86_64",
            shell: "/bin/bash",
            cwd: rootDir,
            gitBranch: "main",
            gitHead: "abc1234",
            gitDirtyCount: 0,
            topLevelEntries: fs.readdirSync(rootDir),
            toolchains: ["git", "node", "nvidia-smi"]
          })
          continue
        }

        if (op === "FsRead") {
          const target = path.resolve(rootDir, String(msg["path"] ?? ""))
          if (!target.startsWith(rootDir)) {
            reply({ ok: false, code: "path_refused", error: "Path escaped root" })
            continue
          }
          const content = fs.readFileSync(target, "utf8")
          reply({
            ok: true,
            path: target,
            binary: false,
            content,
            offset: 1,
            totalLines: content.split("\n").length,
            truncated: false
          })
          continue
        }

        if (op === "FsWrite") {
          const target = path.resolve(rootDir, String(msg["path"] ?? ""))
          if (!target.startsWith(rootDir)) {
            reply({ ok: false, code: "path_refused", error: "Path escaped root" })
            continue
          }
          const data = Buffer.from(String(msg["contentBase64"] ?? ""), "base64")
          fs.mkdirSync(path.dirname(target), { recursive: true })
          fs.writeFileSync(target, data)
          reply({ ok: true, path: target, bytesWritten: data.byteLength })
          continue
        }

        if (op === "FsEdit") {
          const target = path.resolve(rootDir, String(msg["path"] ?? ""))
          let text = fs.readFileSync(target, "utf8")
          const edits = (msg["edits"] as Array<{ target: string; replacement: string }>) ?? []
          for (const ed of edits) {
            if (!text.includes(ed.target)) {
              reply({ ok: false, code: "edit_not_found", error: "Missing edit target" })
              return
            }
            text = text.replace(ed.target, ed.replacement)
          }
          fs.writeFileSync(target, text, "utf8")
          reply({
            ok: true,
            path: target,
            appliedEdits: edits.length,
            bytesWritten: Buffer.byteLength(text, "utf8")
          })
          continue
        }

        if (op === "FsGlob") {
          const entries = fs.readdirSync(rootDir)
          reply({ ok: true, cwd: rootDir, entries, truncated: false })
          continue
        }

        if (op === "FsGrep") {
          const q = String(msg["query"] ?? "")
          const matches: Array<{ path: string; line: number; text: string }> = []
          for (const name of fs.readdirSync(rootDir)) {
            const p = path.join(rootDir, name)
            if (!fs.statSync(p).isFile()) continue
            const lines = fs.readFileSync(p, "utf8").split("\n")
            lines.forEach((l, idx) => {
              if (l.includes(q)) matches.push({ path: name, line: idx + 1, text: l })
            })
          }
          reply({ ok: true, cwd: rootDir, matches, truncated: false })
          continue
        }

        if (op === "ExecStart") {
          const handle = `job_${execJobs.size + 1}`
          execJobs.set(handle, {
            stdoutChunks: ["PART_1_BEFORE_DROP\n", "PART_2_AFTER_RECONNECT\n"],
            pollCount: 0,
            killed: false
          })
          reply({ ok: true, handle, cwd: rootDir })
          continue
        }

        if (op === "ExecPoll") {
          const handle = String(msg["handle"] ?? "")
          const cursor = Number(msg["cursor"] ?? 0)
          const job = execJobs.get(handle)
          if (!job) {
            reply({ ok: false, code: "not_found", error: "unknown handle" })
            continue
          }
          job.pollCount += 1
          const full =
            job.pollCount === 1
              ? job.stdoutChunks[0]!
              : job.stdoutChunks.join("")
          const slice = full.slice(cursor)
          const nextCursor = cursor + slice.length
          const done = job.pollCount >= 2 || job.killed
          reply({
            ok: true,
            handle,
            status: job.killed ? "killed" : done ? "completed" : "running",
            running: !done,
            exitCode: done ? (job.killed ? 137 : 0) : null,
            stdout: slice,
            stderr: "",
            cursor: nextCursor,
            stderrCursor: 0,
            hasMore: false,
            errHasMore: false,
            eof: done,
            reset: false
          })
          continue
        }

        if (op === "ExecKill") {
          const handle = String(msg["handle"] ?? "")
          const job = execJobs.get(handle)
          if (job) job.killed = true
          reply({ ok: true, handle, killed: Boolean(job) })
          continue
        }

        reply({ ok: false, code: "malformed", error: `Unknown op ${op}` })
      }
    })
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const addr = server.address() as net.AddressInfo
  return {
    port: addr.port,
    hostId,
    grantId,
    rpcLog,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe("Agent Q Wave S3: world.remote-host, Typed Workspace RPCs, Tool Router & Mid-Chat Switching (#14392)", () => {
  it("enforces Tailscale IP SSRF guard, falls back to DesktopHostHub on TCP error, and survives mid-exec socket drops with lossless cursor resume", async () => {
    expect(
      () =>
        new RemoteHostTailnetRpcClient({
          hostIp: "192.168.1.50",
          rootCwd: "/tmp/repo"
        })
    ).toThrow(/non-Tailscale/i)

    // Hub fallback test when direct Tailscale TCP cannot connect
    const hubCalls: Array<string> = []
    const fallbackClient = new RemoteHostTailnetRpcClient({
      hostIp: "127.0.0.1",
      port: 1, // unreachable
      allowLoopbackForTest: true,
      connectTimeoutMs: 250,
      rootCwd: "/remote/repo",
      hubFallback: {
        invokeWorkspaceTool: async (payload) => {
          hubCalls.push(String(payload["op"]))
          return {
            ok: true,
            os: "Linux",
            arch: "x86_64",
            shell: "/bin/zsh",
            cwd: "/remote/repo",
            gitBranch: "main",
            gitHead: "deadbeef",
            gitDirtyCount: 0,
            topLevelEntries: ["README.md"],
            toolchains: ["git"]
          }
        }
      }
    })
    const probeFallback = await fallbackClient.stepZeroProbe()
    expect(hubCalls).toEqual(["StepZeroProbe"])
    expect(probeFallback.gitHead).toBe("deadbeef")
    fallbackClient.close()

    // Live direct TCP + resumable byte-cursor shell exec surviving simulated socket drop
    const remoteDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oa-s3-remote-")))
    fs.writeFileSync(path.join(remoteDir, "app.ts"), "export const answer = 41\n", "utf8")
    const mockHost = await startMockRemoteHostServer(remoteDir, "coderos-4080")
    const bundle = makeRemoteHostExecutionWorld({
      hostIp: "127.0.0.1",
      port: mockHost.port,
      allowLoopbackForTest: true,
      hostLabel: "coderos-4080",
      rootCwd: remoteDir
    })

    try {
      expect(bundle.world.isolationKind).toBe("remote-host")
      expect(await bundle.world.fs.readText("app.ts")).toContain("answer = 41")
      await bundle.client.fsEdit("app.ts", [{ target: "41", replacement: "42" }])
      expect(await bundle.world.fs.readText("app.ts")).toContain("answer = 42")
      await bundle.world.fs.writeText("newfile.txt", "created remotely\n")
      expect((await bundle.client.fsGlob("*")).entries).toContain("newfile.txt")
      expect((await bundle.client.fsGrep("answer = 42")).matches[0]?.path).toBe("app.ts")

      // Simulate TCP socket drop right after first chunk arrives -> client must reconnect & resume byte cursor with 0 dropped bytes!
      let droppedOnce = false
      const execRes = await bundle.client.execStreaming("echo streaming", {
        pollIntervalMs: 25,
        onStdout: (chunk) => {
          if (!droppedOnce && chunk.includes("PART_1_BEFORE_DROP")) {
            droppedOnce = true
            bundle.client.dropSocketForReconnect()
          }
        }
      })
      expect(droppedOnce).toBe(true)
      expect(execRes.exitCode).toBe(0)
      expect(execRes.stdout).toBe("PART_1_BEFORE_DROP\nPART_2_AFTER_RECONNECT\n")
    } finally {
      bundle.close()
      await mockHost.close()
      fs.rmSync(remoteDir, { recursive: true, force: true })
    }
  })

  it("routes OpenAgentsEngine tools to remote host, emits <context_delta> on mid-chat host switch, and detects co-located fast-path", async () => {
    expect(
      shouldUseColocatedControllerFastPath({
        version: 1,
        conversationId: "c1",
        inference: { kind: "connected_host", hostId: "h1", hostLabel: "linux", preferredTransport: "tailscale_direct", tailnetAddress: "100.74.238.61", modelId: "qwen4-35b-a3b" },
        execution: { kind: "connected_host", hostId: "h1", hostLabel: "linux", cwd: "/repo" },
        secretEgressPolicy: "scrub_secrets",
        failoverPolicy: "ask",
        updatedAtMs: Date.now()
      })
    ).toBe(true)
    expect(
      shouldUseColocatedControllerFastPath({
        version: 1,
        conversationId: "c2",
        inference: { kind: "connected_host", hostId: "h1", hostLabel: "linux", preferredTransport: "tailscale_direct", tailnetAddress: "100.74.238.61", modelId: "qwen4-35b-a3b" },
        execution: { kind: "local", cwd: "/mac/repo" },
        secretEgressPolicy: "scrub_secrets",
        failoverPolicy: "ask",
        updatedAtMs: Date.now()
      })
    ).toBe(false)

    const deltaPreview = buildExecutionHostChangedContextDelta({
      fromHostLabel: "This Computer",
      toHostLabel: "coderos-4080",
      toHostId: "a".repeat(64),
      cwd: "/remote/repo"
    })
    expect(deltaPreview).toContain(`<context_delta kind="execution_host_changed"`)
    expect(deltaPreview).toContain("coderos-4080")

    const localDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oa-s3-local-")))
    const remoteDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oa-s3-rem-")))
    const cfgDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "oa-s3-cfg-")))
    fs.writeFileSync(path.join(localDir, "where.txt"), "LOCATION=LOCAL_MAC\n", "utf8")
    fs.writeFileSync(path.join(remoteDir, "where.txt"), "LOCATION=REMOTE_LINUX_4080\n", "utf8")

    const mockHost = await startMockRemoteHostServer(remoteDir, "coderos-4080")
    const remoteBundle = makeRemoteHostExecutionWorld({
      hostIp: "127.0.0.1",
      port: mockHost.port,
      allowLoopbackForTest: true,
      hostLabel: "coderos-4080",
      rootCwd: remoteDir
    })

    const wireBodies: Array<string> = []
    let chatCall = 0
    const prevFetch = globalThis.fetch
    const mockLlmFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init)
      const url = new URL(req.url)
      if (url.origin !== "http://127.0.0.1:49999") return await prevFetch(input, init)
      if (url.pathname === "/v1/prefix-prewarm" || url.pathname === "/v1/workspace-context") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (url.pathname === "/v1/chat/completions") {
        chatCall += 1
        const body = await req.text()
        wireBodies.push(body)
        // Call 1 (Turn 1 local): read where.txt -> Call 2: final reply
        // Call 3 (Turn 2 switched to remote!): read where.txt -> Call 4: final reply
        const content =
          chatCall === 1 || chatCall === 3
            ? `<tool_call>\n<function=read>\n<parameter=path>where.txt</parameter>\n</function>\n</tool_call>`
            : chatCall === 2
              ? "Turn 1 saw LOCAL_MAC"
              : "Turn 2 saw REMOTE_LINUX_4080"
        const sse = [
          `data: ${JSON.stringify({
            id: `c${chatCall}`,
            object: "chat.completion.chunk",
            created: chatCall,
            model: "qwen4-35b-a3b",
            choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }]
          })}`,
          `data: ${JSON.stringify({
            id: `c${chatCall}`,
            object: "chat.completion.chunk",
            created: chatCall,
            model: "qwen4-35b-a3b",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }]
          })}`,
          "data: [DONE]",
          ""
        ].join("\n\n")
        return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
      }
      return new Response("not found", { status: 404 })
    }) as typeof fetch

    globalThis.fetch = mockLlmFetch
    const engine = new OpenAgentsEngine({
      cwd: localDir,
      configDir: cfgDir,
      databasePath: ":memory:",
      requireAuth: false,
      agentQ: {
        mode: "psionic-qwen4",
        fetchImpl: mockLlmFetch,
        ensureQwen4ServerBaseUrl: async () => "http://127.0.0.1:49999/v1"
      }
    })

    try {
      await engine.start()
      const convId = "conv_s3_switch"

      // Turn 1: Local execution world
      await engine.sendPrompt("Read where.txt", {
        conversationId: convId,
        model: AGENT_Q_MODEL_OPTION_ID
      })
      await engine.waitForIdle()
      expect(wireBodies[1]).toContain("LOCATION=LOCAL_MAC")

      // Mid-conversation switch to remote Linux execution host!
      const probe = await engine.bindConversationRemoteExecution(convId, {
        hostId: mockHost.hostId,
        hostLabel: "coderos-4080",
        cwd: remoteDir,
        bundle: remoteBundle
      })
      expect(probe?.os).toBe("Linux")
      expect(probe?.toolchains).toContain("nvidia-smi")

      // Turn 2: Same conversation now executes `read where.txt` on remote host AND receives <context_delta>
      await engine.sendPrompt("Read where.txt again on the new host", {
        conversationId: convId,
        model: AGENT_Q_MODEL_OPTION_ID
      })
      await engine.waitForIdle()

      const turn2Messages = (JSON.parse(wireBodies[2]!) as { messages: Array<{ content?: string }> }).messages
      const turn2Text = turn2Messages.map((m) => String(m.content ?? "")).join("\n")
      expect(turn2Text).toContain(`<context_delta kind="execution_host_changed"`)
      expect(turn2Text).toContain("coderos-4080")
      expect(wireBodies[3]).toContain("LOCATION=REMOTE_LINUX_4080")
      expect(mockHost.rpcLog.map((r) => r.op)).toContain("StepZeroProbe")
      expect(mockHost.rpcLog.map((r) => r.op)).toContain("FsRead")
    } finally {
      globalThis.fetch = prevFetch
      remoteBundle.close()
      await mockHost.close()
      await engine.close().catch(() => undefined)
      fs.rmSync(localDir, { recursive: true, force: true })
      fs.rmSync(remoteDir, { recursive: true, force: true })
      fs.rmSync(cfgDir, { recursive: true, force: true })
    }
  }, 25_000)
})
