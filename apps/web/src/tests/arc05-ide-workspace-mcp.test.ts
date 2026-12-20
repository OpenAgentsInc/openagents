import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "vitest"
import {
  attachHostMcpAppBridgeSession,
  McpAppFrame,
  type DesktopInlineMcpAppRegisterParams,
  type DesktopMcpBridgeGlobal
} from "@openagentsinc/ui/ai"
import {
  fetchIdeWorkspaceDiff,
  openIdeWorkspaceFile
} from "../client/services/IdeWorkspace.ts"

interface TestBridgeInstall {
  readonly calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }>
  readonly restore: () => void
}

function installMockIdeBridge(
  handler: (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>,
  directDiffAll?: (params: { readonly cwd: string }) => Promise<unknown>
): TestBridgeInstall {
  const g = globalThis as unknown as {
    window?: Record<string, unknown>
    OpenAgentsDesktop?: Record<string, unknown>
  }
  const prevWin = g.window
  const prevDesktop = g.OpenAgentsDesktop
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = []

  const invokeIde = async (method: string, params: Record<string, unknown> = {}) => {
    calls.push({ method, params })
    return await handler(method, params)
  }

  const desktopObj: Record<string, unknown> = {
    ide: { invoke: invokeIde },
    ...(directDiffAll ? { ideGitDiffAll: directDiffAll } : {})
  }
  const winObj: Record<string, unknown> = {
    ...(prevWin ?? {}),
    OpenAgentsDesktop: desktopObj,
    electron: { invokeIde }
  }
  g.window = winObj
  g.OpenAgentsDesktop = desktopObj

  return {
    calls,
    restore: () => {
      if (prevWin === undefined) delete g.window
      else g.window = prevWin
      if (prevDesktop === undefined) delete g.OpenAgentsDesktop
      else g.OpenAgentsDesktop = prevDesktop
    }
  }
}

afterEach(() => {
  const g = globalThis as unknown as { OpenAgentsDesktop?: unknown }
  delete g.OpenAgentsDesktop
})

describe("ARC-05 (#14948) — Web IdeWorkspace Batched Diffs, Line/Column Open & Desktop MCP OOP Mounting", () => {
  it("batches N changed files into a single ideGitDiffAll({ cwd }) call and forwards { line, column } on openIdeWorkspaceFile", async () => {
    const mock = installMockIdeBridge((method, params) => {
      if (method === "ideGitStatus") {
        return {
          ok: true,
          git: {
            cwd: "/workspace/repo",
            isGitRepo: true,
            branch: "main",
            files: [
              { path: "src/a.ts", status: "modified", additions: 3, deletions: 1 },
              { path: "src/b.ts", status: "added", additions: 10, deletions: 0 },
              { path: "src/c.ts", status: "modified", additions: 2, deletions: 2 }
            ]
          }
        }
      }
      if (method === "ideGitDiffAll") {
        return {
          ok: true,
          diffs: {
            "src/a.ts": "diff --git a/src/a.ts b/src/a.ts\n+a",
            "src/b.ts": "diff --git a/src/b.ts b/src/b.ts\n+b",
            "src/c.ts": "diff --git a/src/c.ts b/src/c.ts\n+c"
          }
        }
      }
      if (method === "ideOpenInApp") {
        return { ok: true, received: params }
      }
      throw new Error(`Unexpected method: ${method}`)
    })

    try {
      const diff = await fetchIdeWorkspaceDiff()
      expect(diff.cwd).toBe("/workspace/repo")
      expect(diff.isGitRepo).toBe(true)
      expect(diff.files).toHaveLength(3)
      expect(diff.files.map((f) => f.patch)).toEqual([
        "diff --git a/src/a.ts b/src/a.ts\n+a",
        "diff --git a/src/b.ts b/src/b.ts\n+b",
        "diff --git a/src/c.ts b/src/c.ts\n+c"
      ])
      expect(mock.calls.filter((c) => c.method === "ideGitDiffAll")).toEqual([
        { method: "ideGitDiffAll", params: { cwd: "/workspace/repo" } }
      ])
      expect(mock.calls.filter((c) => c.method === "ideGitDiff")).toHaveLength(0)

      await openIdeWorkspaceFile("src/b.ts", { line: 42, column: 7 })
      expect(mock.calls.find((c) => c.method === "ideOpenInApp")).toEqual({
        method: "ideOpenInApp",
        params: { relPath: "src/b.ts", line: 42, column: 7 }
      })
    } finally {
      mock.restore()
    }
  })

  it("falls back cleanly to per-file ideGitDiff when ideGitDiffAll is unsupported by host", async () => {
    const mock = installMockIdeBridge((method, params) => {
      if (method === "ideGitStatus") {
        return {
          ok: true,
          git: {
            cwd: "/workspace/fallback",
            isGitRepo: true,
            branch: "feat/arc05",
            files: [
              { path: "one.ts", status: "modified", additions: 1, deletions: 0 },
              { path: "two.ts", status: "modified", additions: 2, deletions: 1 }
            ]
          }
        }
      }
      if (method === "ideGitDiffAll") {
        return { ok: false, error: "Unknown IDE method: ideGitDiffAll" }
      }
      if (method === "ideGitDiff") {
        return { ok: true, patch: `patch:${String(params["path"])}` }
      }
      throw new Error(`Unexpected method: ${method}`)
    })

    try {
      const diff = await fetchIdeWorkspaceDiff()
      expect(diff.files.map((f) => f.patch)).toEqual(["patch:one.ts", "patch:two.ts"])
      expect(mock.calls.filter((c) => c.method === "ideGitDiffAll")).toHaveLength(1)
      expect(mock.calls.filter((c) => c.method === "ideGitDiff")).toHaveLength(2)
    } finally {
      mock.restore()
    }
  })

  it("mounts inline MCP App HTML via oa-mcp-app://panel/<ns>/<id> OOP URL in Desktop and falls back to srcdoc in pure web", async () => {
    const registeredCalls: Array<DesktopInlineMcpAppRegisterParams> = []
    const g = globalThis as unknown as { OpenAgentsDesktop?: DesktopMcpBridgeGlobal }

    // 1. Pure web browser (no OpenAgentsDesktop): renders srcdoc directly
    delete g.OpenAgentsDesktop
    const webRendered = await Effect.runPromise(
      HtmlServer.renderToHtml(McpAppFrame, {
        title: "Board Widget",
        serverName: "Acme",
        resourceUri: "ui://acme/board-widget",
        html: "<html><head></head><body><main>Web inline body</main></body></html>"
      })
    )
    expect(webRendered.html).toContain("srcdoc=")
    expect(webRendered.html).not.toContain("oa-mcp-app://panel/")

    // 2. Desktop environment: registers inline HTML to oa-mcp-app://panel/acme/board-widget and sets iframe src (zero srcdoc!)
    g.OpenAgentsDesktop = {
      registerInlineMcpAppHtml: async (params) => {
        registeredCalls.push(params)
        return {
          ok: true,
          url: "oa-mcp-app://panel/acme/board-widget"
        }
      }
    }

    // While registration is pending on initial render, Desktop must NOT mount about:srcdoc
    const initialDesktopRender = await Effect.runPromise(
      HtmlServer.renderToHtml(McpAppFrame, {
        title: "Board Widget",
        serverName: "Acme",
        resourceUri: "ui://acme/board-widget",
        html: "<html><head></head><body><main>Desktop OOP body</main></body></html>"
      })
    )
    expect(initialDesktopRender.html).not.toContain("srcdoc=")

    // Once registration settles in HtmlPlay, iframe mounts src="oa-mcp-app://panel/acme/board-widget" with zero srcdoc!
    const serializeNode = (node: TestHost.TestNode): string => {
      if (node._tag === "Text") return node.text
      if (node._tag !== "Element") return ""
      const attrs = Object.entries(node.attrs)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => `${k}="${String(v)}"`)
        .join(" ")
      const open = attrs.length > 0 ? `<${node.tag} ${attrs}>` : `<${node.tag}>`
      return `${open}${node.children.map(serializeNode).join("")}</${node.tag}>`
    }

    const desktopDomHtml = await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(McpAppFrame, {
          title: "Board Widget",
          serverName: "Acme",
          resourceUri: "ui://acme/board-widget",
          html: "<html><head></head><body><main>Desktop OOP body</main></body></html>"
        })
        yield* play.expect(Locator.testId("mcp-app-iframe")).toExist()
        return serializeNode(play.root.container)
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
    expect(desktopDomHtml).toContain('src="oa-mcp-app://panel/acme/board-widget"')
    expect(desktopDomHtml).not.toContain("srcdoc=")
    expect(registeredCalls.length).toBeGreaterThanOrEqual(1)
    expect(registeredCalls[0]?.namespace).toBe("acme")
    expect(registeredCalls[0]?.panelId).toBe("board-widget")
    expect(registeredCalls[0]?.html).toContain("connect-src")

    // Verify HostMcpAppBridge forwards the registered oa-mcp-app:// frameUrl to initMcpAppBridge
    let initFrameUrl: string | undefined
    const listeners = new Set<(ev: MessageEvent) => void>()
    const fakeGuestWin = { postMessage: () => {} }
    const cleanup = attachHostMcpAppBridgeSession({
      win: {
        addEventListener: (_t, fn) => listeners.add(fn),
        removeEventListener: (_t, fn) => listeners.delete(fn),
        OpenAgentsDesktop: {
          initMcpAppBridge: async (p) => {
            initFrameUrl = p.frameUrl
            return { ok: true }
          }
        }
      },
      getContentWindow: () => fakeGuestWin,
      args: {
        resourceUri: "oa-mcp-app://panel/acme/board-widget",
        displayMode: "inline"
      },
      enqueue: () => {}
    })
    for (const fn of listeners) {
      fn({
        source: fakeGuestWin,
        data: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: {} })
      } as unknown as MessageEvent)
    }
    await new Promise((r) => setTimeout(r, 10))
    cleanup?.()
    expect(initFrameUrl).toBe("oa-mcp-app://panel/acme/board-widget")
  })
})
