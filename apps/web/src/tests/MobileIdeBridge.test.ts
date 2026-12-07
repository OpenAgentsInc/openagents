import { describe, expect, it } from "vitest"
import { createMobileIdeBridge, MOBILE_NEON_MODELS } from "../client/services/MobileIdeBridge.ts"
import type { MobileBridgeEvent } from "../client/services/MobileBridge.ts"

const makeMemoryStorage = () => {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    }
  }
}

describe("MobileIdeBridge", () => {
  it("loads state, persists model/approvals/font prefs, and notifies native Swift bridge", async () => {
    const storage = makeMemoryStorage()
    const nativePosts: Array<Record<string, unknown>> = []
    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = []

    const bridge = createMobileIdeBridge({
      storage,
      getMeta: () => ({
        os: "ios",
        appVersion: "1.0.0",
        buildNumber: "1446",
        apiOrigin: "https://openagents.com",
        initialConversationId: "conv_123"
      }),
      postAppNative: (msg) => nativePosts.push(msg),
      subscribeEvents: () => () => {},
      invokeRpc: async <T,>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
        rpcCalls.push({ method, params })
        if (method === "http.request") {
          const path = String(params["path"] ?? "")
          if (path.startsWith("/api/workspace/diff")) {
            return {
              status: 200,
              body: JSON.stringify({
                cwd: "/workspace/openagents",
                isGitRepo: true,
                branch: "main",
                files: [
                  {
                    path: "src/app.ts",
                    status: "modified",
                    additions: 5,
                    deletions: 2,
                    patch: "@@ -1,2 +1,5 @@\n-old\n+new\n"
                  }
                ]
              })
            } as T
          }
          if (path.startsWith("/api/workspace/git/status")) {
            return {
              status: 200,
              body: JSON.stringify({
                cwd: "/workspace/openagents",
                isGitRepo: true,
                branch: "main",
                branches: [
                  { name: "main", current: true, isRemote: false, worktreePath: "/workspace/openagents" },
                  { name: "feat/ios", current: false, isRemote: false }
                ]
              })
            } as T
          }
        }
        return { ok: true } as T
      }
    })

    const state = await bridge.invokeIde<Record<string, unknown>>("ideGetState")
    expect(state["platform"]).toBe("ios")
    expect(state["version"]).toBe("1.0.0")
    expect(state["buildNumber"]).toBe("1446")
    expect(state["models"]).toEqual(MOBILE_NEON_MODELS)
    expect((state["git"] as Record<string, unknown>)["branch"]).toBe("main")
    expect(state["branches"]).toEqual(["main", "feat/ios"])

    await bridge.invokeIde("ideSetPrefs", {
      selectedModel: "google/gemini-4-carbon",
      interactiveApprovals: true,
      fontSize: 15
    })

    expect(nativePosts).toContainEqual({ method: "setModel", model: "agent-q/agent-q" })
    expect(nativePosts).toContainEqual({ method: "setGated", gated: true })

    // Cached diff patch should be returned immediately
    const diff = await bridge.invokeIde<Record<string, unknown>>("ideGitDiff", { path: "src/app.ts" })
    expect(diff["ok"]).toBe(true)
    expect(String(diff["patch"])).toContain("+new")

    bridge.dispose()
  })

  it("handles Cloud files, edits, /btw inference, fork, revert, and interactive terminal SSE", async () => {
    const mobileListeners: Array<(ev: MobileBridgeEvent) => void> = []
    const ideEvents: Array<unknown> = []
    const sharedPayloads: Array<Record<string, unknown>> = []
    let copiedText = ""

    const bridge = createMobileIdeBridge({
      storage: makeMemoryStorage(),
      getMeta: () => ({
        os: "ios",
        appVersion: "1.0.0",
        buildNumber: "1446",
        apiOrigin: "https://openagents.com",
        initialConversationId: "conv_abc"
      }),
      subscribeEvents: (fn) => {
        mobileListeners.push(fn)
        return () => {
          const i = mobileListeners.indexOf(fn)
          if (i >= 0) mobileListeners.splice(i, 1)
        }
      },
      copyClipboard: async (text) => {
        copiedText = text
        return true
      },
      invokeRpc: async <T,>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
        if (method === "mobile.shareText") {
          sharedPayloads.push(params)
          return { ok: true } as T
        }
        if (method === "http.sseOpen") {
          return { status: 200 } as T
        }
        if (method === "http.request") {
          const httpMethod = String(params["method"] ?? "GET")
          const path = String(params["path"] ?? "")
          if (httpMethod === "GET" && path.startsWith("/api/workspace/tree")) {
            return {
              status: 200,
              body: JSON.stringify({
                cwd: "/workspace",
                dir: "",
                entries: [
                  { name: "README.md", path: "README.md", kind: "file", size: 42 },
                  { name: "src", path: "src", kind: "dir", size: 0 }
                ]
              })
            } as T
          }
          if (httpMethod === "GET" && path.startsWith("/api/workspace/file")) {
            return {
              status: 200,
              body: JSON.stringify({ path: "README.md", content: "# Hello\nWorld", truncated: false, bytes: 13 })
            } as T
          }
          if (httpMethod === "PUT" && path === "/api/workspace/file") {
            return { status: 200, body: JSON.stringify({ ok: true, path: "README.md", bytes: 18 }) } as T
          }
          if (httpMethod === "POST" && path === "/api/v1/inference") {
            return {
              status: 200,
              body: JSON.stringify({
                choices: [{ message: { content: "Gemini 4 Neon is active." } }]
              })
            } as T
          }
          if (httpMethod === "POST" && path === "/api/sessions/conv_abc/fork") {
            return { status: 200, body: JSON.stringify({ forkedSessionId: "conv_fork_1" }) } as T
          }
          if (httpMethod === "POST" && path === "/api/sessions/conv_abc/rewind") {
            return { status: 200, body: JSON.stringify({ ok: true }) } as T
          }
          if (httpMethod === "GET" && path.startsWith("/api/terminal/sessions")) {
            return { status: 200, body: JSON.stringify({ terminals: [] }) } as T
          }
          if (httpMethod === "POST" && path === "/api/terminal/sessions") {
            return {
              status: 200,
              body: JSON.stringify({ terminal: { terminalId: "term_1", label: "Terminal 1", cwd: "/workspace" } })
            } as T
          }
          if (httpMethod === "POST" && path.includes("/api/terminal/sessions/term_1/input")) {
            return { status: 200, body: JSON.stringify({ ok: true }) } as T
          }
          if (httpMethod === "POST" && path === "/api/sessions/conv_abc/approve") {
            return { status: 200, body: JSON.stringify({ ok: true }) } as T
          }
        }
        return { ok: true } as T
      }
    })

    const unsub = bridge.onIdeEvent((ev) => ideEvents.push(ev))

    const dir = await bridge.invokeIde<Record<string, unknown>>("ideListDir", { relDir: "" })
    expect(dir["ok"]).toBe(true)
    expect((dir["entries"] as Array<Record<string, unknown>>)[0]?.["name"]).toBe("src")

    const file = await bridge.invokeIde<Record<string, unknown>>("ideReadFile", { relPath: "README.md" })
    expect(file["ok"]).toBe(true)
    expect(file["content"]).toBe("# Hello\nWorld")
    expect(file["lineCount"]).toBe(2)

    const saved = await bridge.invokeIde<Record<string, unknown>>("ideWriteFile", {
      relPath: "README.md",
      content: "# Hello\nUpdated\n"
    })
    expect(saved["ok"]).toBe(true)

    const btw = await bridge.invokeIde<Record<string, unknown>>("ideAskBtw", { question: "What model?" })
    expect(btw["ok"]).toBe(true)
    expect(btw["answer"]).toBe("Gemini 4 Neon is active.")

    const forked = await bridge.invokeIde<Record<string, unknown>>("ideForkSession")
    expect(forked["ok"]).toBe(true)
    expect(forked["sessionId"]).toBe("conv_fork_1")

    const reverted = await bridge.invokeIde<Record<string, unknown>>("ideRevertSession", { files: false })
    expect(reverted["ok"]).toBe(true)

    // Terminal start + live SSE stream delivery
    const termStart = await bridge.invokeIde<Record<string, unknown>>("ideTermStart")
    expect(termStart["ok"]).toBe(true)
    expect((termStart["tabs"] as Array<unknown>).length).toBe(1)

    for (const fn of mobileListeners) {
      fn({
        topic: "http.sseChunk",
        seq: 1,
        payload: {
          streamId: "mobile_term_1_term_1",
          chunk: 'data: {"type":"output","data":"hello world\\n"}\n\n'
        }
      })
    }
    expect(ideEvents).toContainEqual({ kind: "term_data", tabId: "term_1", chunk: "hello world\n" })

    // Transcript export & diagnostics share sheet
    bridge.setTranscriptMessages([
      {
        id: "m1",
        role: "user",
        text: "Check status",
        rawText: "Check status",
        activity: [],
        errorText: "",
        startedAtMs: 1000,
        durationMs: null,
        streaming: false,
        fadeActive: false
      }
    ])
    const md = await bridge.invokeIde<Record<string, unknown>>("ideExportTranscript")
    expect(md["ok"]).toBe(true)
    expect(copiedText).toContain("Check status")

    const diag = await bridge.invokeIde<Record<string, unknown>>("ideExportDiagnostics")
    expect(diag["ok"]).toBe(true)
    expect(sharedPayloads.length).toBe(1)
    expect(String(sharedPayloads[0]?.["text"])).toContain("OpenAgents iOS")

    // Tool approval reply + always-allow persistence
    await bridge.invokeIde("ideReplyPermission", {
      id: "ticket-7",
      sessionId: "conv_abc",
      decision: "always",
      action: "shell"
    })
    const perms = await bridge.invokeIde<Record<string, unknown>>("ideSavedPermissions")
    expect((perms["permissions"] as Array<unknown>).length).toBe(1)

    unsub()
    bridge.dispose()
  })

  it("exposes android platform metadata, channel, and diagnostics when hosted on Android", async () => {
    const sharedPayloads: Array<Record<string, unknown>> = []
    const bridge = createMobileIdeBridge({
      storage: makeMemoryStorage(),
      getMeta: () => ({
        os: "android",
        appVersion: "1.0.0",
        buildNumber: "1",
        apiOrigin: "https://openagents.com",
        initialConversationId: "conv_android_1"
      }),
      subscribeEvents: () => () => {},
      invokeRpc: async <T,>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
        if (method === "mobile.shareText") {
          sharedPayloads.push(params)
          return { ok: true } as T
        }
        return { ok: true } as T
      }
    })

    expect(bridge.platform).toBe("android")
    const state = await bridge.invokeIde<Record<string, unknown>>("ideGetState")
    expect(state["platform"]).toBe("android")
    expect(state["channel"]).toBe("android")

    const diag = await bridge.invokeIde<Record<string, unknown>>("ideExportDiagnostics")
    expect(diag["ok"]).toBe(true)
    expect(String(sharedPayloads[0]?.["text"])).toContain("OpenAgents Android")
    expect(String(sharedPayloads[0]?.["title"])).toBe("OpenAgents Android Diagnostics")

    const logoutRes = await bridge.invokeIde<Record<string, unknown>>("ideLogout")
    expect(logoutRes["ok"]).toBe(true)

    bridge.dispose()
  })

  it("handles ideSetPreferences alias, colorTheme persistence, and idePreviewTheme native forwarding", async () => {
    const storage = makeMemoryStorage()
    const nativePosts: Array<Record<string, unknown>> = []

    const bridge = createMobileIdeBridge({
      storage,
      getMeta: () => ({
        os: "ios",
        appVersion: "1.0.0",
        buildNumber: "1456",
        apiOrigin: "https://openagents.com"
      }),
      postAppNative: (msg) => nativePosts.push(msg),
      subscribeEvents: () => () => {},
      invokeRpc: async <T,>(): Promise<T> => ({ ok: true }) as T
    })

    const previewRes = await bridge.invokeIde<Record<string, unknown>>("idePreviewTheme", {
      colorTheme: "light"
    })
    expect(previewRes["ok"]).toBe(true)
    expect(nativePosts).toContainEqual({ method: "previewColorTheme", colorTheme: "light" })

    const setRes = await bridge.invokeIde<Record<string, unknown>>("ideSetPreferences", {
      selectedModel: "google/gemini-4-hydrogen",
      interactiveApprovals: true,
      colorTheme: "light-high-contrast"
    })
    expect(setRes["ok"]).toBe(true)
    expect((setRes["prefs"] as Record<string, unknown>)["colorTheme"]).toBe("light-high-contrast")
    expect((setRes["prefs"] as Record<string, unknown>)["selectedModel"]).toBe("agent-q/agent-q")
    expect(nativePosts).toContainEqual({ method: "setModel", model: "agent-q/agent-q" })
    expect(nativePosts).toContainEqual({ method: "setGated", gated: true })
    expect(nativePosts).toContainEqual({ method: "setColorTheme", colorTheme: "light-high-contrast" })

    bridge.dispose()

    // Reloading from storage preserves persisted colorTheme & approvals
    const reloaded = createMobileIdeBridge({
      storage,
      getMeta: () => ({
        os: "ios",
        appVersion: "1.0.0",
        buildNumber: "1456",
        apiOrigin: "https://openagents.com"
      }),
      postAppNative: () => {},
      subscribeEvents: () => () => {},
      invokeRpc: async <T,>(): Promise<T> => ({ ok: true }) as T
    })
    const state = await reloaded.invokeIde<Record<string, unknown>>("ideGetState")
    expect((state["prefs"] as Record<string, unknown>)["colorTheme"]).toBe("light-high-contrast")
    expect((state["prefs"] as Record<string, unknown>)["interactiveApprovals"]).toBe(true)
    reloaded.dispose()
  })
})
