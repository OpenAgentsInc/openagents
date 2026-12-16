import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  listGitCheckpoints,
  restoreGitCheckpoint,
  saveGitCheckpoint
} from "@openagentsinc/agent/checkpoints/gitCheckpointer.ts"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { describe, expect, it } from "vitest"
import {
  ChatSession,
  TodoStore,
  createTodoTools,
  createWebFetchTool,
  formatPermissionModeLabel,
  htmlToReadableMarkdown,
  isBlockedWebFetchHost,
  nextPermissionMode,
  type ChatEndpoint
} from "../src/index.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "mock",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:9999/v1",
  model: "local/pq4a"
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of chunks) {
        controller.enqueue(encoder.encode(`data: ${line}\n\n`))
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

describe("Round 4 parity — todos, webfetch, permission modes, and git checkpoints", () => {
  it("tracks session todos via todowrite and todoread tools", async () => {
    const store = new TodoStore()
    const [todoread, todowrite] = createTodoTools(store)
    const ctx = { cwd: process.cwd(), sessionId: "s1", agentId: "a1" }

    const writeRes = await Effect.runPromise(
      todowrite!.executeRaw(
        JSON.stringify({
          todos: [
            { id: "t1", content: "Wire MCP client", status: "completed", priority: "high" },
            { id: "t2", content: "Add checkpoints", status: "in_progress" }
          ]
        }),
        ctx
      )
    )
    expect(writeRes.ok).toBe(true)
    expect(writeRes.preview).toBe("1/2 done")
    expect(store.getSummaryCounts()).toEqual({ completed: 1, total: 2 })

    const readRes = await Effect.runPromise(todoread!.executeRaw("{}", ctx))
    expect(readRes.ok).toBe(true)
    expect(readRes.content).toContain("✓ Wire MCP client [high]")
    expect(readRes.content).toContain("◐ Add checkpoints")

    // Also accept JSON-encoded string `todos` (models obeying `{ type: "string" }` JSON schema)
    const stringWriteRes = await Effect.runPromise(
      todowrite!.executeRaw(
        JSON.stringify({
          todos: JSON.stringify([
            { id: "t1", content: "Wire MCP client", status: "completed", priority: "high" },
            { id: "t2", content: "Add checkpoints", status: "completed" }
          ])
        }),
        ctx
      )
    )
    expect(stringWriteRes.ok).toBe(true)
    expect(stringWriteRes.preview).toBe("2/2 done")
  })

  it("blocks private SSRF hosts in webfetch and converts public HTML cleanly to Markdown", async () => {
    expect(isBlockedWebFetchHost("localhost")).toBe(true)
    expect(isBlockedWebFetchHost("127.0.0.1")).toBe(true)
    expect(isBlockedWebFetchHost("169.254.169.254")).toBe(true)
    expect(isBlockedWebFetchHost("10.0.0.5")).toBe(true)
    expect(isBlockedWebFetchHost("openagents.com")).toBe(false)

    const md = htmlToReadableMarkdown(
      "<html><head><script>evil()</script></head><body><h1>Docs</h1><p>Read <a href='https://openagents.com'>OpenAgents</a> with <code>psi</code>.</p></body></html>"
    )
    expect(md).toContain("# Docs")
    expect(md).toContain("[OpenAgents](https://openagents.com)")
    expect(md).toContain("`psi`")
    expect(md).not.toContain("evil()")

    const fetchImpl: typeof fetch = async () =>
      new Response("<h1>Live</h1><p>Hello</p>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" }
      })
    const tool = createWebFetchTool(fetchImpl)
    const ctx = { cwd: process.cwd(), sessionId: "s1", agentId: "a1" }

    const blocked = await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ url: "http://127.0.0.1:8080/secret" }), ctx)
    )
    expect(blocked.ok).toBe(false)
    expect(blocked.preview).toBe("private host blocked")

    const okRes = await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ url: "https://example.com/docs" }), ctx)
    )
    expect(okRes.ok).toBe(true)
    expect(okRes.content).toContain("# Live")

    // #14743: Extended SSRF IP ranges, non-canonical IPv4 encodings, credentials, DNS rebinding, and redirect blocking
    for (const blockedHost of [
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:7f00:1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "100.64.0.1",
      "100.127.255.254",
      "0.0.0.0",
      "127.1",
      "2130706433",
      "0x7f000001",
      "0177.0.0.1",
      "sub.localhost"
    ]) {
      expect(isBlockedWebFetchHost(blockedHost), `should block ${blockedHost}`).toBe(true)
    }

    // Embedded credentials rejected
    const credBlocked = await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ url: "https://user:pass@example.com/secret" }), ctx)
    )
    expect(credBlocked.ok).toBe(false)
    expect(credBlocked.preview).toBe("credentials in url blocked")

    // DNS resolving public hostname to private/metadata IP must be blocked before fetch
    let fetchCalled = false
    const dnsRebindTool = createWebFetchTool(
      async () => {
        fetchCalled = true
        return new Response("secret", { status: 200 })
      },
      {
        lookupImpl: async (host) =>
          host === "rebind.public.test"
            ? [{ address: "93.184.216.34" }, { address: "169.254.169.254" }]
            : [{ address: "93.184.216.34" }]
      }
    )
    const dnsBlocked = await Effect.runPromise(
      dnsRebindTool.executeRaw(JSON.stringify({ url: "https://rebind.public.test/latest" }), ctx)
    )
    expect(dnsBlocked.ok).toBe(false)
    expect(dnsBlocked.preview).toBe("private ip blocked")
    expect(fetchCalled).toBe(false)

    // HTTP 302 redirect from public URL to cloud metadata or loopback must be blocked
    const visited: Array<string> = []
    const redirectTool = createWebFetchTool(
      async (input) => {
        const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        visited.push(u)
        if (u === "https://public.example/go-meta") {
          return new Response("", {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data/" }
          })
        }
        if (u === "https://public.example/go-ok") {
          return new Response("", {
            status: 302,
            headers: { location: "https://public.example/final" }
          })
        }
        return new Response("ok-body", { status: 200, headers: { "content-type": "text/plain" } })
      },
      {
        lookupImpl: async () => [{ address: "93.184.216.34" }]
      }
    )
    const redirBlocked = await Effect.runPromise(
      redirectTool.executeRaw(JSON.stringify({ url: "https://public.example/go-meta" }), ctx)
    )
    expect(redirBlocked.ok).toBe(false)
    expect(redirBlocked.preview).toBe("private host blocked")
    expect(visited).toEqual(["https://public.example/go-meta"])

    const redirAllowed = await Effect.runPromise(
      redirectTool.executeRaw(JSON.stringify({ url: "https://public.example/go-ok" }), ctx)
    )
    expect(redirAllowed.ok).toBe(true)
    expect(redirAllowed.content).toContain("ok-body")
  })

  it("cycles permission modes and enforces read-only plan mode + interactive ask denial", async () => {
    expect(nextPermissionMode("bypassPermissions")).toBe("plan")
    expect(nextPermissionMode("auto")).toBe("plan")
    expect(nextPermissionMode("plan")).toBe("ask")
    expect(nextPermissionMode("ask")).toBe("bypassPermissions")
    expect(formatPermissionModeLabel("plan")).toContain("read-only")

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-r4-perm-"))
    try {
      const session = new ChatSession(
        mockEndpoint,
        undefined,
        [],
        "auto",
        undefined,
        undefined,
        tmpDir
      )
      const sw = session.handleInput("/perm ask")
      expect(sw.kind).toBe("permission-changed")
      expect(session.getPermissionMode()).toBe("ask")

      let round = 0
      const fetchImpl: typeof fetch = async () => {
        round += 1
        if (round === 1) {
          return makeSseResponse([
            JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "w1",
                        function: {
                          name: "write",
                          arguments: JSON.stringify({ filePath: "blocked.txt", content: "nope" })
                        }
                      }
                    ]
                  }
                }
              ]
            })
          ])
        }
        return makeSseResponse([
          JSON.stringify({ choices: [{ delta: { content: "Understood, did not write." } }] })
        ])
      }

      const approvalPrompts: Array<string> = []
      const events = await Effect.runPromise(
        Stream.runCollect(
          session.streamTurn("Write blocked.txt", {
            fetchImpl,
            onApprovalRequest: async (req) => {
              approvalPrompts.push(req.toolName)
              return "deny"
            }
          })
        )
      )

      expect(approvalPrompts).toEqual(["write"])
      expect(
        events.some((e) => e._tag === "ToolCallResult" && e.preview === "denied by user")
      ).toBe(true)
      expect(fs.existsSync(path.join(tmpDir, "blocked.txt"))).toBe(false)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("saves, lists, and restores real git workspace checkpoints for /checkpoint and /undo", async () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-r4-ckpt-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: tmpRepo })
      execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: tmpRepo })
      execFileSync("git", ["config", "user.name", "Test"], { cwd: tmpRepo })
      fs.writeFileSync(path.join(tmpRepo, "app.txt"), "version-1\n", "utf8")
      execFileSync("git", ["add", "app.txt"], { cwd: tmpRepo })
      execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: tmpRepo })

      const saved = await saveGitCheckpoint({ cwd: tmpRepo, checkpointId: "before-edit" })
      expect(saved.ok).toBe(true)

      fs.writeFileSync(path.join(tmpRepo, "app.txt"), "broken-version-2\n", "utf8")
      expect(fs.readFileSync(path.join(tmpRepo, "app.txt"), "utf8")).toBe("broken-version-2\n")

      const listed = await listGitCheckpoints(tmpRepo)
      expect(listed.some((c) => c.checkpointId === "before-edit")).toBe(true)

      const restored = await restoreGitCheckpoint({ cwd: tmpRepo, checkpointId: "before-edit" })
      expect(restored.ok).toBe(true)
      expect(fs.readFileSync(path.join(tmpRepo, "app.txt"), "utf8")).toBe("version-1\n")
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true })
    }
  })
})
