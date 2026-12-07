// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import {
  ApplyAppUpdate,
  AppMsg,
  CheckAppUpdate,
  dispatchAppWorkerEvent,
  HydrateAppConvex,
  InterruptAppTurn,
  LoadAppConversation,
  OpenAgentsApp,
  PickAppCwd,
  ProcessAppImages,
  resetAppNativeBridgeForTests,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth
} from "../client/OpenAgentsApp.ts"
import { appThreadViews } from "../client/app/threadViews.ts"
import { answerIdeTerminalRequest } from "../client/services/IdeTerminalTransport.ts"
import {
  fetchIdeWorkspaceDiff,
  fetchIdeWorkspaceFile,
  fetchIdeWorkspaceTree,
  probeIdeThreadCapabilities
} from "../client/services/IdeWorkspace.ts"

const makeAppPlayLayer = () =>
  Layer.mergeAll(
    TestHost.layer(),
    StartAppMagicAuth.toLayer(() =>
      Effect.succeed(AppMsg.LoginMagicStartSettled({ result: { ok: true } }))
    ),
    VerifyAppMagicAuth.toLayer(() =>
      Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))
    ),
    StartAppOAuth.toLayer(() => Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))),
    HydrateAppConvex.toLayer(({ accountId }) =>
      Effect.succeed(
        AppMsg.ConvexHydrated({
          result: { accountId, conversationId: "", conversations: [], messages: [] }
        })
      )
    ),
    LoadAppConversation.toLayer(({ accountId, conversationId, gen }) =>
      Effect.succeed(
        AppMsg.ConversationLoaded({
          result: { accountId, conversationId, gen, ok: true, messages: [] }
        })
      )
    ),
    SetAppConversation.toLayer(() => Effect.void),
    SaveAppUserMessage.toLayer(() => Effect.void),
    SaveAppAssistantTurn.toLayer(() => Effect.void),
    SubmitAppPrompt.toLayer(({ conversationId }) =>
      Effect.succeed(AppMsg.SubmitAck({ accepted: true, ...(conversationId ? { conversationId } : {}) }))
    ),
    InterruptAppTurn.toLayer(() => Effect.void),
    PickAppCwd.toLayer(() => Effect.void),
    ProcessAppImages.layer,
    SetAppCwd.toLayer(() => Effect.void),
    CheckAppUpdate.toLayer(() => Effect.void),
    ApplyAppUpdate.toLayer(() => Effect.void),
    ScheduleAppStreamFlush.layer,
    ScheduleAppFadeSettle.layer
  )

const git = {
  isGitRepo: true,
  cwd: "/work/acme",
  branch: "main",
  files: [{ path: "src/a.ts", status: "modified", additions: 2, deletions: 1 }]
}

/** A bridge that answers the listed methods and rejects the rest, as a host without them does. */
const installBridge = (methods: ReadonlyArray<string>, platform: "electron" | "web" = "electron") => {
  const win = window as unknown as Record<string, unknown>
  const previous = win["__oaIdeBridge"]
  const calls: Array<string> = []
  const listeners = new Set<(event: unknown) => void>()
  const bridge = {
    platform,
    invokeIde: async <T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> =>
      answer(method, params) as Promise<T>,
    onIdeEvent: (listener: (event: unknown) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
  const answer = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    {
      calls.push(method)
      if (!methods.includes(method)) throw new Error(`No handler for ${method}`)
      switch (method) {
        case "ideGitStatus":
          return { ok: true, git }
        case "ideGitDiff":
          return { ok: true, path: params["path"], patch: "@@ -1 +1,2 @@\n-a\n+b\n+c" }
        case "ideListDir":
          return {
            ok: true,
            relDir: params["relDir"],
            entries: [
              { name: "src", relPath: "src", isDir: true, size: 0 },
              { name: "a.ts", relPath: "a.ts", isDir: false, size: 12 }
            ]
          }
        case "ideReadFile":
          return { ok: true, relPath: params["relPath"], content: "const a = 1\n", size: 12, binary: false }
        case "ideTermList":
          return { ok: true, tabs: [{ id: "tab-1", name: "zsh", running: true, cwd: "/work/acme", shell: "/bin/zsh" }] }
        case "ideTermResize":
        case "ideTermWrite":
          return { ok: true }
        default:
          return { ok: true }
      }
    }
  }
  win["__oaIdeBridge"] = bridge
  return {
    bridge,
    calls,
    restore: () => {
      if (previous === undefined) delete win["__oaIdeBridge"]
      else win["__oaIdeBridge"] = previous
    }
  }
}

const seedThread = () => {
  const conversationId = "conv-dock-1"
  dispatchAppWorkerEvent({ kind: "auth", state: "local_only", label: "Local Mode" })
  dispatchAppWorkerEvent({
    kind: "programmatic_prompt",
    conversationId,
    text: "Fix the rounding.",
    model: "agent-q/agent-q",
    title: "Fix rounding",
    focusConversation: true
  })
  dispatchAppWorkerEvent({ kind: "thought", conversationId, text: "Read the module first." })
  dispatchAppWorkerEvent({ kind: "command", conversationId, command: "pnpm test", exit: 1, output: "FAIL" })
  dispatchAppWorkerEvent({ kind: "reply", conversationId, text: "Rounded once at the end." })
  dispatchAppWorkerEvent({ kind: "ended", conversationId, ending: "finished", text: "" })
}

describe("thread views in the desktop and phone shell", () => {
  it("offers a tile only for the views the host backs", () => {
    assert.deepStrictEqual(appThreadViews({ changes: false, files: false, terminal: false }), [
      "thread",
      "structure"
    ])
    assert.deepStrictEqual(appThreadViews({ changes: true, files: false, terminal: true }), [
      "thread",
      "structure",
      "changes",
      "terminal"
    ])
  })

  it("probes the bridge once per view and keeps the terminal to this machine", async () => {
    const all = installBridge(["ideGitStatus", "ideListDir", "ideTermList"])
    assert.deepStrictEqual(await probeIdeThreadCapabilities(), { changes: true, files: true, terminal: true })
    all.restore()

    const noGit = installBridge(["ideListDir", "ideTermList"])
    assert.deepStrictEqual(await probeIdeThreadCapabilities(), { changes: false, files: true, terminal: true })
    noGit.restore()

    const cloud = installBridge(["ideGitStatus", "ideListDir", "ideTermList"], "web")
    assert.deepStrictEqual(await probeIdeThreadCapabilities(), { changes: true, files: true, terminal: false })
    assert.isFalse(cloud.calls.includes("ideTermList"))
    cloud.restore()
  })

  it("reads the tree, a file and the uncommitted diff through the bridge", async () => {
    const host = installBridge(["ideGitStatus", "ideGitDiff", "ideListDir", "ideReadFile"])
    const tree = await fetchIdeWorkspaceTree("")
    assert.deepStrictEqual(
      tree.entries.map((entry) => [entry.path, entry.kind]),
      [
        ["src", "dir"],
        ["a.ts", "file"]
      ]
    )
    const file = await fetchIdeWorkspaceFile("a.ts")
    assert.strictEqual(file.content, "const a = 1\n")
    assert.strictEqual(file.language, "typescript")
    const diff = await fetchIdeWorkspaceDiff()
    assert.strictEqual(diff.diffSource, "uncommitted")
    assert.isFalse(diff.clean)
    assert.deepStrictEqual(
      diff.files.map((entry) => [entry.path, entry.status, entry.additions, entry.deletions]),
      [["src/a.ts", "modified", 2, 1]]
    )
    assert.include(diff.files[0]?.patch ?? "", "+b")
    host.restore()
  })

  it("answers the terminal routes from the bridge's PTY tabs", async () => {
    const host = installBridge(["ideTermList", "ideTermResize", "ideTermWrite"])
    const list = await answerIdeTerminalRequest(host.bridge, "/api/terminal/sessions?sessionId=s1", undefined)
    assert.strictEqual(list?.status, 200)
    const body = (await list?.json()) as { terminals: ReadonlyArray<{ terminalId: string; label: string }> }
    assert.deepStrictEqual(
      body.terminals.map((terminal) => [terminal.terminalId, terminal.label]),
      [["tab-1", "zsh"]]
    )
    const resized = await answerIdeTerminalRequest(host.bridge, "/api/terminal/sessions/tab-1/resize", {
      method: "POST",
      body: JSON.stringify({ cols: 120, rows: 40 })
    })
    assert.strictEqual(resized?.status, 200)
    assert.isTrue(host.calls.includes("ideTermResize"))
    assert.isNull(await answerIdeTerminalRequest(host.bridge, "/api/workspace/tree", undefined))
    host.restore()
  })

  it.effect("mounts the dock on a thread, swaps the stream for a view and keeps the composer", () =>
    Effect.gen(function* () {
      resetAppNativeBridgeForTests()
      // No terminal on this host: its tile is not drawn.
      const host = installBridge(["ideGitStatus", "ideGitDiff", "ideListDir", "ideReadFile"])
      const play = yield* HtmlPlay.make(OpenAgentsApp, {})
      yield* TestClock.adjust("50 millis")
      // An empty thread has the stream only.
      yield* play.expect(Locator.testId("app-thread-view-dock-thread")).toBeAbsent()

      seedThread()
      yield* TestClock.adjust("200 millis")
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 20)))
      yield* TestClock.adjust("50 millis")

      yield* play.expect(Locator.testId("app-thread-view-dock-thread")).toExist()
      yield* play.expect(Locator.testId("app-thread-view-dock-structure")).toExist()
      yield* play.expect(Locator.testId("app-thread-view-dock-changes")).toExist()
      yield* play.expect(Locator.testId("app-thread-view-dock-files")).toExist()
      yield* play.expect(Locator.testId("app-thread-view-dock-terminal")).toBeAbsent()
      yield* play.expect(Locator.testId("app-thread-view-dock-preview")).toBeAbsent()

      yield* play.click(Locator.testId("app-thread-view-dock-structure"))
      yield* play.expect(Locator.testId("app-thread-view-pane")).toExist()
      yield* play.expect(Locator.testId("app-thread-structure")).toExist()
      yield* play.expect(Locator.text("pnpm test")).toExist()
      // The view replaces the stream. The composer stays.
      yield* play.expect(Locator.testId("act-rail")).toBeAbsent()
      yield* play.expect(Locator.testId("app-composer-bar")).toExist()

      yield* play.click(Locator.testId("app-thread-view-dock-thread"))
      yield* play.expect(Locator.testId("app-thread-view-pane")).toBeAbsent()
      yield* play.expect(Locator.testId("act-rail")).toExist()
      host.restore()
    }).pipe(Effect.provide(makeAppPlayLayer()))
  )
})
