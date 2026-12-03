// @vitest-environment happy-dom
import fs from "node:fs"
import path from "node:path"
import { Router, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { DesktopQueriesWeb } from "../client/queries/DesktopQueries.ts"
import { MobilePushQueriesSsr } from "../client/queries/MobilePushQueries.ts"
import { ProviderAccountQueriesSsr } from "../client/queries/ProviderAccountQueries.ts"
import { BriefingsQueriesSsr } from "../client/queries/BriefingQueries.ts"
import { BrowserSessionQueriesSsr } from "../client/queries/BrowserSessionQueries.ts"
import { ConsumerAppsQueriesSsr } from "../client/queries/ConsumerAppQueries.ts"
import { SovereignIdentityQueriesSsr } from "../client/queries/SovereignIdentityQueries.ts"
import { RuntimeQueriesSsr } from "../client/queries/RuntimeQueries.ts"
import { SourceControlQueriesSsr } from "../client/queries/SourceControlQueries.ts"
import { PublicProjectQueriesSsr } from "../client/queries/PublicProjectQueries.ts"
import { DiagnosticsQueriesSsr } from "../client/queries/DiagnosticsQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  ConversationsStreamQuery,
  DesktopHostsQuery,
  EnvironmentsQuery,
  HealthQuery,
  IntrospectQuery,
  ProjectMcpStateQuery,
  ProjectsQuery,
  ProjectWorkflowsQuery,
  ProjectWorkspaceQuery,
  TeamDetailsQuery,
  TeamsQuery,
  UsageSummaryQuery,
  WorkspaceDiffQuery,
  WorkspaceFileQuery,
  WorkspaceTreeQuery
} from "../client/queries/WorkspaceQueries.ts"
import { PlatformCapabilitiesQuery } from "../client/services/PlatformCapabilities.ts"
import type { PtyStreamEvent, PtyTerminalInfo } from "@openagentsinc/shared/pty-protocol.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import {
  dispatchComposerContextChip,
  OAComposer
} from "@openagentsinc/ui/composer/prosemirror"
import { TerminalWorkspace } from "@openagentsinc/ui/terminal"

const installMockCanvas2D = (): (() => void) => {
  const proto = HTMLCanvasElement.prototype as unknown as {
    getContext: (type: string, opts?: unknown) => unknown
  }
  const original = proto.getContext
  const fakeContext = {
    font: "",
    fillStyle: "#000000",
    strokeStyle: "#ffffff",
    lineWidth: 1,
    textBaseline: "alphabetic",
    globalAlpha: 1,
    measureText: (text: string) => ({
      width: Math.max(8, text.length * 7.5),
      fontBoundingBoxAscent: 11,
      fontBoundingBoxDescent: 3,
      actualBoundingBoxAscent: 10,
      actualBoundingBoxDescent: 2
    }),
    save: () => undefined,
    restore: () => undefined,
    scale: () => undefined,
    setTransform: () => undefined,
    clearRect: () => undefined,
    fillRect: () => undefined,
    strokeRect: () => undefined,
    fillText: () => undefined,
    beginPath: () => undefined,
    closePath: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    rect: () => undefined,
    clip: () => undefined,
    fill: () => undefined,
    stroke: () => undefined,
    ellipse: () => undefined
  }
  proto.getContext = (type: string) => (type === "2d" ? fakeContext : null)
  return () => {
    proto.getContext = original
  }
}

const makeMockTerminalFetch = (opts?: { readonly failFirstListWith?: { status: number; code: string; error: string } }) => {
  const vtBytes = fs.readFileSync(path.resolve("../../packages/ui/src/terminal/ghostty/vendor/ghostty-vt.wasm"))
  const trampolineBytes = fs.readFileSync(
    path.resolve("../../packages/ui/src/terminal/ghostty/vendor/ghostty-write-pty.wasm")
  )
  let seq = 0
  let count = 0
  let listCalls = 0
  const terminals = new Map<string, PtyTerminalInfo>()
  const clearCalls: Array<string> = []
  const closeCalls: Array<string> = []
  const createBodies: Array<Record<string, unknown>> = []

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    const method = (init?.method ?? "GET").toUpperCase()

    if (url.includes("ghostty-vt.wasm")) {
      return new Response(new Uint8Array(vtBytes), {
        status: 200,
        headers: { "content-type": "application/wasm" }
      })
    }
    if (url.includes("ghostty-write-pty.wasm")) {
      return new Response(new Uint8Array(trampolineBytes), {
        status: 200,
        headers: { "content-type": "application/wasm" }
      })
    }

    if (url.includes("/api/terminal/sessions") && !url.includes("/stream") && !url.includes("/input") && !url.includes("/resize") && !url.includes("/clear")) {
      if (method === "GET") {
        listCalls += 1
        if (listCalls === 1 && opts?.failFirstListWith) {
          return new Response(
            JSON.stringify({
              error: opts.failFirstListWith.error,
              code: opts.failFirstListWith.code
            }),
            { status: opts.failFirstListWith.status, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(
          JSON.stringify({
            sessionId: "sess_ui_1",
            plane: "local",
            terminals: Array.from(terminals.values())
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }

      if (method === "POST") {
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
        createBodies.push(body)
        count += 1
        const tid = `pty_ui_${count}`
        const info: PtyTerminalInfo = {
          terminalId: tid,
          sessionId: String(body["sessionId"] ?? "sess_ui_1"),
          label: `Shell ${count}`,
          cwd: "/workspace/openagents.com",
          shell: "/bin/sh",
          cols: 80,
          rows: 24,
          pid: 10_000 + count,
          status: "running",
          exitCode: null,
          signal: null,
          createdAtMs: Date.now() + count,
          lastActivityMs: Date.now() + count,
          seq: ++seq,
          plane: "local",
          ...(typeof body["splitParentId"] === "string"
            ? { splitParentId: body["splitParentId"] }
            : {})
        }
        terminals.set(tid, info)
        return new Response(JSON.stringify({ terminal: info }), {
          status: 201,
          headers: { "content-type": "application/json" }
        })
      }

      if (method === "DELETE") {
        const match = /\/api\/terminal\/sessions\/([^/?]+)/.exec(url)
        const tid = match ? decodeURIComponent(match[1]!) : ""
        closeCalls.push(tid)
        terminals.delete(tid)
        return new Response(JSON.stringify({ ok: true, closed: true, terminalId: tid }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
    }

    if (url.includes("/stream")) {
      const match = /\/api\/terminal\/sessions\/([^/?]+)\/stream/.exec(url)
      const tid = match ? decodeURIComponent(match[1]!) : "pty_ui_1"
      const term = terminals.get(tid)
      const encoder = new TextEncoder()
      const sse = new ReadableStream<Uint8Array>({
        start(controller) {
          if (term) {
            const snap: PtyStreamEvent = {
              type: "snapshot",
              terminal: term,
              history: `ready ${term.label}\r\n`,
              seq: term.seq,
              truncated: false
            }
            controller.enqueue(encoder.encode(`event: snapshot\nid: ${term.seq}\ndata: ${JSON.stringify(snap)}\n\n`))
          }
          // Keep stream open until aborted by unmount
        }
      })
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" }
      })
    }

    if (url.includes("/clear")) {
      const match = /\/api\/terminal\/sessions\/([^/?]+)\/clear/.exec(url)
      const tid = match ? decodeURIComponent(match[1]!) : ""
      clearCalls.push(tid)
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" }
    })
  }

  return { mockFetch, terminals, clearCalls, closeCalls, createBodies }
}

const sampleSnapshot = (sessionId: string): SessionSnapshot => ({
  sessionId,
  seq: 3,
  status: "ready",
  activeTurn: 1,
  title: `Thread ${sessionId}`,
  cwd: "/workspace/openagents.com",
  model: "google/gemini-4-neon",
  messages: [
    {
      id: "msg-1",
      role: "assistant",
      turn: 1,
      thinking: "",
      text: "Ran check.",
      tools: [
        {
          id: "tool-cmd-1",
          kind: "command",
          command: "pnpm check",
          path: "",
          found: true,
          exit: 0,
          timedOut: false,
          output: "tsc --noEmit passed"
        }
      ],
      ending: "finished",
      streaming: false
    }
  ],
  pendingPermit: null,
  todos: [],
  stats: { ttftMs: 120, decodeMs: 200, outputTokens: 32 },
  lastError: null,
  workerPid: null
})

describe("WP-3.2 Interactive Terminal UI (Play + ContextChips + Lazy Code Split)", () => {
  it.effect("drives TerminalWorkspace multi-shell tabs, horizontal/vertical splits, clear, close, and error recovery", () =>
    Effect.gen(function*() {
      const restoreCanvas = installMockCanvas2D()
      const origFetch = globalThis.fetch
      const mock = makeMockTerminalFetch({
        failFirstListWith: {
          status: 503,
          code: "desktop_host_upgrade_required",
          error: "Desktop bridge needs update for interactive PTY."
        }
      })
      globalThis.fetch = mock.mockFetch

      try {
        const play = yield* HtmlPlay.make(TerminalWorkspace, {
          sessionId: "sess_ui_1",
          dockMode: "inspector"
        })
        yield* TestClock.adjust("50 millis")
        // Yield real microtasks so Promise-backed fetch completes
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 30)))
        yield* TestClock.adjust("50 millis")

        // 1. Shows actionable desktop upgrade alert + Retry button on first failure
        yield* play.expect(Locator.text("Desktop bridge update required")).toExist()
        yield* play.expect(Locator.testId("terminal-retry-btn")).toExist()

        // 2. Clicking Retry auto-spawns Shell 1 and mounts libghostty-vt canvas host
        yield* play.click(Locator.testId("terminal-retry-btn"))
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 40)))
        yield* TestClock.adjust("50 millis")

        yield* play.expect(Locator.testId("terminal-tab-pty_ui_1")).toExist()
        yield* play.expect(Locator.testId("terminal-surface-pty_ui_1")).toExist()

        // 3. Horizontal split creates Shell 2 beside Shell 1 with splitParentId
        yield* play.click(Locator.testId("terminal-split-horizontal-btn"))
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 40)))
        yield* TestClock.adjust("50 millis")

        yield* play.expect(Locator.testId("terminal-tab-pty_ui_2")).toExist()
        yield* play.expect(Locator.testId("terminal-surface-pty_ui_2")).toExist()
        assert.strictEqual(mock.createBodies[1]?.["splitParentId"], "pty_ui_1")
        yield* play.expect(Locator.testId("terminal-panes")).toHaveAttribute("data-split", "horizontal")

        // 4. Vertical split creates Shell 3 stacked below Shell 1
        yield* play.click(Locator.testId("terminal-split-vertical-btn"))
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 40)))
        yield* TestClock.adjust("50 millis")

        yield* play.expect(Locator.testId("terminal-tab-pty_ui_3")).toExist()
        yield* play.expect(Locator.testId("terminal-panes")).toHaveAttribute("data-split", "vertical")

        // 5. Clear & Close send exact backend API calls
        yield* play.click(Locator.testId("terminal-clear-btn"))
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 30)))
        assert.include(mock.clearCalls, "pty_ui_1")

        yield* play.click(Locator.testId("terminal-close-pty_ui_3"))
        yield* Effect.promise(() => new Promise((r) => setTimeout(r, 30)))
        yield* TestClock.adjust("30 millis")
        assert.include(mock.closeCalls, "pty_ui_3")
        yield* play.expect(Locator.testId("terminal-tab-pty_ui_3")).toBeAbsent()
      } finally {
        globalThis.fetch = origFetch
        restoreCanvas()
      }
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("renders removable monochrome terminal ContextChips in OAComposer and prepends <terminal-context> on submit", () =>
    Effect.gen(function*() {
      const submittedPrompts: Array<string> = []
      const ComposerHarnessMessage = UiSchema.TaggedEnum({
        RecordedSubmit: { prompt: Schema.String }
      })
      const ComposerHarness = Html.component({
        name: "ComposerChipHarness",
        model: Schema.Struct({ lastPrompt: Schema.String }),
        message: ComposerHarnessMessage
      }).make({
        init: () => ({ lastPrompt: "" }),
        update: {
          RecordedSubmit: ($, { prompt }) => {
            submittedPrompts.push(prompt)
            return $.evolve({ lastPrompt: prompt })
          }
        },
        view: (h, model) =>
          h.div.children(
            OAComposer(h, {
              key: "composer",
              props: {
                textareaTestId: "chip-composer-input",
                sendTestId: "chip-composer-send"
              },
              onEmit: (ev) =>
                ev._tag === "Submitted"
                  ? ComposerHarnessMessage.RecordedSubmit({ prompt: ev.prompt })
                  : undefined
            }),
            h.pre.attrs({ "data-testid": "captured-prompt" }).children(model.lastPrompt)
          )
      })

      const play = yield* HtmlPlay.make(ComposerHarness, {})
      yield* TestClock.adjust("20 millis")

      // Dispatch two terminal selections to the composer
      const delivered1 = dispatchComposerContextChip({
        id: "chip_keep",
        terminalId: "pty_1",
        terminalLabel: "Shell 1",
        lineStart: 10,
        lineEnd: 14,
        text: "FAIL src/app.ts\nAssertionError: expected 2 to equal 3"
      })
      const delivered2 = dispatchComposerContextChip({
        id: "chip_remove",
        terminalId: "pty_2",
        terminalLabel: "Shell 2",
        lineStart: 1,
        lineEnd: 1,
        text: "transient warning"
      })
      assert.isTrue(delivered1)
      assert.isTrue(delivered2)
      yield* TestClock.adjust("30 millis")

      yield* play.expect(Locator.testId("composer-context-chips")).toExist()
      yield* play.expect(Locator.text("Shell 1 lines 10-14")).toExist()
      yield* play.expect(Locator.text("Shell 2 line 1")).toExist()

      // Remove chip 2
      yield* play.click(Locator.testId("composer-context-chip-remove-chip_remove"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.text("Shell 2 line 1")).toBeAbsent()
      yield* play.expect(Locator.text("Shell 1 lines 10-14")).toExist()

      // Type prompt and submit; verify emitted Submitted event includes <terminal-context>
      yield* play.type(Locator.testId("chip-composer-input"), "Fix this assertion failure")
      yield* TestClock.adjust("20 millis")
      yield* play.click(Locator.testId("chip-composer-send"))
      yield* TestClock.adjust("30 millis")

      assert.strictEqual(submittedPrompts.length, 1)
      const submittedPrompt = submittedPrompts[0]!
      assert.include(submittedPrompt, '<terminal-context label="Shell 1 lines 10-14">')
      assert.include(submittedPrompt, "AssertionError: expected 2 to equal 3")
      assert.include(submittedPrompt, "Fix this assertion failure")
      assert.notInclude(submittedPrompt, "transient warning")
      // Chips cleared after submit
      yield* play.expect(Locator.testId("composer-context-chips")).toBeAbsent()
    }).pipe(Effect.provide(TestHost.layer())))

  it.effect("opens bottom terminal drawer from Command Palette while preserving oa-worker logs in Inspector Terminal tab", () =>
    Effect.gen(function*() {
      const restoreCanvas = installMockCanvas2D()
      const origFetch = globalThis.fetch
      const mock = makeMockTerminalFetch()
      globalThis.fetch = mock.mockFetch

      const testLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat" }),
        TestHost.layer(),
        SessionCommandsNoop,
        SessionStream.toLayer(({ sessionId }) => Stream.succeed(sampleSnapshot(sessionId))),
        ConversationsStreamQuery.toLayer(() =>
          Stream.succeed({
            conversations: [
              {
                id: "demo",
                account: "acct_chris",
                revision: 1,
                title: "Terminal Session",
                sourceDevice: "web",
                workspace: "/workspace/openagents.com",
                pinned: false,
                archived: false,
                lastEventId: 3,
                createdAtMs: 1000,
                updatedAtMs: 2000
              }
            ]
          })
        ),
        AuthStatusQuery.layerSsr,
        AccountBalancesQuery.layerSsr,
        UsageSummaryQuery.layerSsr,
        IntrospectQuery.layerSsr,
        DesktopHostsQuery.layerSsr,
        EnvironmentsQuery.layerSsr,
        TeamsQuery.layerSsr,
        TeamDetailsQuery.layerSsr,
        ProjectsQuery.layerSsr,
        ProjectWorkflowsQuery.layerSsr,
        ProjectWorkspaceQuery.layerSsr,
        ProjectMcpStateQuery.layerSsr,
        MobilePushQueriesSsr,
        DiagnosticsQueriesSsr,
        SourceControlQueriesSsr,
        PublicProjectQueriesSsr,
        HealthQuery.toLayer(() =>
          Effect.succeed({
            ok: true,
            controlPlaneOk: true,
            storageMode: "convex",
            backendMode: "remote_sandbox",
            workerLabel: "Cloud Sandbox Ready",
            activeSessions: 1,
            cachedRepos: []
          })
        ),
        WorkspaceDiffQuery.toLayer(() =>
          Effect.succeed({
            cwd: "/workspace/openagents.com",
            isGitRepo: true,
            branch: "main",
            clean: true,
            files: [],
            rawDiff: ""
          })
        ),
        WorkspaceTreeQuery.toLayer(({ dir }) =>
          Effect.succeed({ cwd: "/workspace/openagents.com", dir, entries: [] })
        ),
        WorkspaceFileQuery.toLayer(({ path: p }) =>
          Effect.succeed({ path: p, content: "", truncated: false, bytes: 0, language: "text" })
        ),
        DesktopQueriesWeb,
        ProviderAccountQueriesSsr,
        RuntimeQueriesSsr,
        BrowserSessionQueriesSsr,
        ConsumerAppsQueriesSsr,
        BriefingsQueriesSsr,
        SovereignIdentityQueriesSsr,
        PlatformCapabilitiesQuery.layerWeb
      )

      try {
        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // 1. Open Inspector -> Terminal tab: retains oa-worker command logs AND loads LazyTerminalWorkspace
          yield* play.click(Locator.testId("toggle-inspector-btn"))
          yield* TestClock.adjust("40 millis")
          yield* play.click(Locator.testId("tab-terminal"))
          yield* Effect.promise(() => new Promise((r) => setTimeout(r, 60)))
          yield* TestClock.adjust("60 millis")

          yield* play.expect(Locator.text("tsc --noEmit passed")).toExist()
          yield* play.expect(Locator.testId("interactive-terminal-workspace")).toExist()

          // 2. Open Command Palette and toggle bottom terminal drawer
          yield* play.click(Locator.testId("sidebar-palette-btn"))
          yield* TestClock.adjust("30 millis")
          yield* play.click(Locator.testId("palette-item-toggle-terminal-drawer"))
          yield* Effect.promise(() => new Promise((r) => setTimeout(r, 60)))
          yield* TestClock.adjust("60 millis")

          yield* play.expect(Locator.testId("terminal-bottom-drawer")).toExist()
        }).pipe(Effect.provide(testLayer))
      } finally {
        globalThis.fetch = origFetch
        restoreCanvas()
      }
    }))

  it("keeps libghostty-vt WASM and TerminalWorkspace strictly behind Component.lazy (zero static imports in initial chat shell)", () => {
    const uiIndex = fs.readFileSync(path.resolve("../../packages/ui/src/index.ts"), "utf8")
    const terminalIndex = fs.readFileSync(
      path.resolve("../../packages/ui/src/terminal/index.ts"),
      "utf8"
    )
    const appSrc = fs.readFileSync(path.resolve("src/client/App.ts"), "utf8")
    const inspectorSrc = fs.readFileSync(path.resolve("src/client/components/InspectorPane.ts"), "utf8")
    const lazySrc = fs.readFileSync(path.resolve("../../packages/ui/src/TerminalLazy.ts"), "utf8")

    assert.include(lazySrc, 'Component.lazy("TerminalWorkspace"')
    assert.include(lazySrc, 'import("./TerminalWorkspace.ts")')

    assert.include(terminalIndex, "./TerminalLazy.ts")
    assert.notInclude(uiIndex, "./TerminalLazy.ts")
    assert.notInclude(uiIndex, "./TerminalMount.ts")
    assert.notInclude(uiIndex, "./TerminalWorkspace.ts")
    assert.notInclude(uiIndex, "ghostty")

    assert.notInclude(appSrc, 'TerminalMount')
    assert.notInclude(appSrc, 'ghostty')
    assert.notInclude(inspectorSrc, 'TerminalMount')
    assert.notInclude(inspectorSrc, 'ghostty')
  })
})
