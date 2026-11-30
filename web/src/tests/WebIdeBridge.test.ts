import { describe, expect, it } from "vitest"
import {
  askWebBtwInference,
  compactWebConversation,
  createWebIdeBridge,
  formatWebTranscriptMarkdown,
  WEB_NEON_MODELS,
  type EventSourceLike
} from "../client/services/WebIdeBridge.ts"

const makeMemoryStorage = () => {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    }
  }
}

const makeJsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  })

describe("WebIdeBridge", () => {
  it("loads state, persists model/approvals/font prefs, and caches Git diffs", async () => {
    const storage = makeMemoryStorage()
    const bridge = createWebIdeBridge({
      storage,
      fetchFn: async (input) => {
        const url = String(input)
        if (url.startsWith("/api/workspace/diff")) {
          return makeJsonResponse({
            cwd: "/workspace/openagents",
            isGitRepo: true,
            branch: "main",
            files: [
              {
                path: "src/app.ts",
                status: "modified",
                additions: 4,
                deletions: 1,
                patch: "@@ -1,1 +1,4 @@\n-old\n+new\n"
              }
            ]
          })
        }
        if (url.startsWith("/api/workspace/git/status")) {
          return makeJsonResponse({
            cwd: "/workspace/openagents",
            isGitRepo: true,
            branch: "main",
            branches: [
              { name: "main", current: true, isRemote: false, worktreePath: "/workspace/openagents" },
              { name: "feat/web-parity", current: false, isRemote: false }
            ]
          })
        }
        return makeJsonResponse({ ok: true })
      }
    })

    bridge.setActiveConversation("conv_web_1")
    const state = await bridge.invokeIde<Record<string, unknown>>("ideGetState")
    expect(state["platform"]).toBe("web")
    expect(state["models"]).toEqual(WEB_NEON_MODELS)
    expect((state["git"] as Record<string, unknown>)["branch"]).toBe("main")
    expect(state["branches"]).toEqual(["main", "feat/web-parity"])

    await bridge.invokeIde("ideSetPrefs", {
      selectedModel: "google/gemini-4-hydrogen",
      interactiveApprovals: true,
      fontSize: 14
    })

    const diff = await bridge.invokeIde<Record<string, unknown>>("ideGitDiff", { path: "src/app.ts" })
    expect(diff["ok"]).toBe(true)
    expect(String(diff["patch"])).toContain("+new")

    bridge.dispose()
  })

  it("handles Cloud files, edits, /btw inference, compact, fork, revert, terminal SSE, and diagnostics download", async () => {
    const sources: Array<EventSourceLike> = []
    const ideEvents: Array<unknown> = []
    let copiedText = ""
    let downloadedName = ""
    let downloadedBody = ""

    const bridge = createWebIdeBridge({
      storage: makeMemoryStorage(),
      createEventSource: () => {
        const es: EventSourceLike = {
          onmessage: null,
          onerror: null,
          close: () => {}
        }
        sources.push(es)
        return es
      },
      copyClipboard: async (text) => {
        copiedText = text
        return true
      },
      downloadFile: (filename, content) => {
        downloadedName = filename
        downloadedBody = content
        return true
      },
      fetchFn: async (input, init) => {
        const url = String(input)
        const method = init?.method ?? "GET"
        if (method === "GET" && url.startsWith("/api/workspace/tree")) {
          return makeJsonResponse({
            cwd: "/workspace",
            dir: "",
            entries: [
              { name: "README.md", path: "README.md", kind: "file", size: 20 },
              { name: "web", path: "web", kind: "dir", size: 0 }
            ]
          })
        }
        if (method === "GET" && url.startsWith("/api/workspace/file")) {
          return makeJsonResponse({
            path: "README.md",
            content: "# OpenAgents\nWeb Parity",
            truncated: false,
            bytes: 23
          })
        }
        if (method === "PUT" && url === "/api/workspace/file") {
          return makeJsonResponse({ ok: true, path: "README.md", bytes: 25 })
        }
        if (method === "POST" && url === "/api/v1/inference") {
          return makeJsonResponse({
            choices: [{ message: { content: "Web parity active on Gemini 4 Neon." } }]
          })
        }
        if (method === "POST" && url === "/api/sessions/conv_web_2/fork") {
          return makeJsonResponse({ forkedSessionId: "conv_web_fork_1" })
        }
        if (method === "POST" && url === "/api/sessions/conv_web_2/rewind") {
          return makeJsonResponse({ ok: true })
        }
        if (method === "GET" && url.startsWith("/api/terminal/sessions")) {
          return makeJsonResponse({ terminals: [] })
        }
        if (method === "POST" && url === "/api/terminal/sessions") {
          return makeJsonResponse({
            terminal: { terminalId: "term_web_1", label: "Terminal 1", cwd: "/workspace" }
          })
        }
        if (method === "POST" && url === "/api/sessions/conv_web_2/approve") {
          return makeJsonResponse({ ok: true })
        }
        return makeJsonResponse({ ok: true })
      }
    })

    const unsub = bridge.onIdeEvent((ev) => ideEvents.push(ev))
    bridge.setActiveConversation("conv_web_2")

    const dir = await bridge.invokeIde<Record<string, unknown>>("ideListDir", { relDir: "" })
    expect(dir["ok"]).toBe(true)
    expect((dir["entries"] as Array<Record<string, unknown>>)[0]?.["name"]).toBe("web")

    const file = await bridge.invokeIde<Record<string, unknown>>("ideReadFile", { relPath: "README.md" })
    expect(file["ok"]).toBe(true)
    expect(file["lineCount"]).toBe(2)

    const saved = await bridge.invokeIde<Record<string, unknown>>("ideWriteFile", {
      relPath: "README.md",
      content: "# OpenAgents\nUpdated\n"
    })
    expect(saved["ok"]).toBe(true)

    const btw = await bridge.invokeIde<Record<string, unknown>>("ideAskBtw", { question: "Status?" })
    expect(btw["ok"]).toBe(true)
    expect(btw["answer"]).toBe("Web parity active on Gemini 4 Neon.")

    const forked = await bridge.invokeIde<Record<string, unknown>>("ideForkSession")
    expect(forked["ok"]).toBe(true)
    expect(forked["sessionId"]).toBe("conv_web_fork_1")

    const reverted = await bridge.invokeIde<Record<string, unknown>>("ideRevertSession", { files: false })
    expect(reverted["ok"]).toBe(true)

    const term = await bridge.invokeIde<Record<string, unknown>>("ideTermStart")
    expect(term["ok"]).toBe(true)
    expect(sources.length).toBe(1)
    sources[0]?.onmessage?.({ data: JSON.stringify({ type: "output", data: "web pty ok\n" }) })
    expect(ideEvents).toContainEqual({ kind: "term_data", tabId: "term_web_1", chunk: "web pty ok\n" })

    bridge.setTranscriptMessages([
      { id: "u1", role: "user", text: "Explain web parity" },
      { id: "a1", role: "assistant", text: "Done.", activity: [{ kind: "command", command: "pnpm check", exit: 0 }] }
    ])
    const mdRes = await bridge.invokeIde<Record<string, unknown>>("ideExportTranscript")
    expect(mdRes["ok"]).toBe(true)
    expect(copiedText).toContain("Explain web parity")
    expect(copiedText).toContain("$ pnpm check")

    const compactRes = await bridge.invokeIde<Record<string, unknown>>("ideCompactSession")
    expect(compactRes["ok"]).toBe(true)

    const diagRes = await bridge.invokeIde<Record<string, unknown>>("ideExportDiagnostics")
    expect(diagRes["ok"]).toBe(true)
    expect(downloadedName).toBe("openagents-web-diagnostics.json")
    expect(downloadedBody).toContain("OpenAgents Web")

    // Shared helpers direct check
    const directBtw = await askWebBtwInference(
      "Hi",
      "google/gemini-4-argon",
      async () => makeJsonResponse({ choices: [{ message: { content: "Argon ready" } }] })
    )
    expect(directBtw).toEqual({ ok: true, answer: "Argon ready" })

    const directCompact = await compactWebConversation(
      [{ id: "1", role: "user", text: "Ship web parity" }],
      "google/gemini-4-neon",
      async () => makeJsonResponse({ choices: [{ message: { content: "- Shipped web parity" } }] })
    )
    expect(directCompact).toEqual({ ok: true, summary: "- Shipped web parity" })

    expect(formatWebTranscriptMarkdown("s1", "google/gemini-4-neon", [{ id: "1", role: "user", text: "Hello" }])).toContain(
      "## User\n\nHello"
    )

    unsub()
    bridge.dispose()
  })
})
