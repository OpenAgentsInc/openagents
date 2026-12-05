// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { afterEach, beforeEach } from "vitest"
import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { DesktopHostStateQuery } from "../client/queries/DesktopQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  ConversationsStreamQuery,
  IntrospectQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import { setSessionControlTestAdapter } from "../client/services/SessionControlService.ts"
import {
  encodeDesktopHostTelemetry,
  parseDesktopHostTelemetry
} from "@openagentsinc/shared/desktop-host-telemetry.ts"
import {
  normalizeIntrospectList,
  type IntrospectListResponse
} from "@openagentsinc/shared/introspect.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const sampleIntrospect: IntrospectListResponse = {
  busMode: "unbounded",
  updatedAtMs: 1_795_900_000_000,
  sessions: [
    {
      id: "local:tmux:dev:0.0",
      kind: "tui",
      harness: "tmux",
      machineId: "local",
      machineLabel: "This Mac",
      title: "dev:0.0 · pytest",
      cwd: "/Users/dev/work/openagents",
      branch: "main",
      status: "running",
      updatedAtMs: 1_795_900_000_000,
      pid: 0,
      preview: "pytest running",
      commandable: true
    }
  ],
  machines: [
    {
      id: "local",
      label: "This Mac",
      host: "127.0.0.1",
      platform: "macos",
      online: true,
      activeRuns: 1,
      cpuCount: 16,
      ramGb: 64,
      gpuSummary: "Apple Silicon Metal (64GB)"
    },
    {
      id: "host_4080",
      label: "coderos-4080",
      host: "coderos-4080",
      platform: "linux",
      online: true,
      activeRuns: 0,
      cpuCount: 24,
      ramGb: 64,
      gpuSummary: "NVIDIA GeForce RTX 4080 (16GB, 0% util)"
    }
  ]
}

afterEach(() => {
  setSessionControlTestAdapter(null)
})

describe("Universal Introspection Sidebar Sections (#14180)", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it("encodes and parses tmux panes in NIP-HOST capabilities and strips legacy harness tags", () => {
    const caps = encodeDesktopHostTelemetry({
      baseCapabilities: ["terminal", "harness:claude-code|8812|/Applications/Claude.app/Contents/MacOS/Claude"],
      cpus: 24,
      load1m: 0.4,
      memFreeGb: 48.2,
      memTotalGb: 64,
      activeRuns: 1,
      maxRuns: 4,
      gpu: { name: "NVIDIA GeForce RTX 4080", vramGb: 16, utilPct: 12 },
      tools: ["node", "git", "cuda"],
      localRepos: [{ slug: "openagentsinc/openagents", path: "/home/dev/work/openagents" }],
      tmuxPanes: [
        { target: "gpu:0.0", command: "python3", cwd: "/home/dev/work/tinygrad", active: true }
      ]
    })

    expect(caps.some((c) => c.startsWith("harness:"))).toBe(false)
    const parsed = parseDesktopHostTelemetry([
      ...caps,
      "harness:antigravity|713|/Applications/Antigravity.app/Contents/MacOS/Antigravity"
    ])
    expect(parsed.hasTelemetry).toBe(true)
    expect(parsed.tmuxPanes).toEqual([
      { target: "gpu:0.0", command: "python3", cwd: "/home/dev/work/tinygrad", active: true }
    ])

    const normalized = normalizeIntrospectList({
      busMode: "unbounded",
      sessions: [
        ...sampleIntrospect.sessions,
        {
          id: "remote:host_4080:harness:claude-code:4242",
          kind: "harness",
          harness: "claude-code",
          title: "/Applications/Claude.app/Contents/MacOS/Claude",
          status: "running"
        }
      ],
      machines: sampleIntrospect.machines
    })
    expect(normalized.sessions.map((s) => s.id)).toEqual(["local:tmux:dev:0.0"])
  })

  it.effect(
    "renders Working and TUI & Terminal in App sidebar (never Other Harnesses or Machines) and opens ExternalSessionView on click",
    () =>
      Effect.gen(function* () {
        setSessionControlTestAdapter({
          list: async () => sampleIntrospect,
          read: async (sessionId) => ({
            ok: true,
            sessionId,
            output: "$ pytest\n4 passed in 0.2s",
            statusLabel: "Live · tmux capture-pane",
            running: true
          }),
          send: async ({ sessionId }) => ({ ok: true, sessionId, status: "sent" }),
          stop: async (sessionId) => ({ ok: true, sessionId, status: "interrupted" })
        })

        const nowMs = Date.now()
        const fourHoursAgoMs = nowMs - 4 * 60 * 60_000
        const snap: SessionSnapshot = {
          sessionId: "cnv_idle_2",
          seq: 1,
          status: "ready",
          activeTurn: 0,
          title: "Notes",
          cwd: "/workspace",
          model: "google/gemini-4-neon",
          messages: [],
          pendingPermit: null,
          todos: [],
          stats: null,
          lastError: null,
          workerPid: null
        }
        const layer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat/cnv_idle_2" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() => Stream.succeed(snap)),
          DesktopHostStateQuery.toLayer(() => Effect.succeed(null)),
          IntrospectQuery.toLayer(() => Effect.succeed(sampleIntrospect)),
          ConversationsStreamQuery.toLayer(() =>
            Stream.succeed({
              conversations: [
                {
                  id: "cnv_running_1",
                  account: "acct_chris",
                  revision: 2,
                  title: "Psionic Kernel Audit",
                  sourceDevice: "desktop",
                  workspace: "/Users/dev/work/openagents",
                  pinned: false,
                  archived: false,
                  running: true,
                  activeTurnId: "trn_1",
                  lastEventId: 4,
                  createdAtMs: nowMs - 60_000,
                  updatedAtMs: nowMs - 5_000
                },
                {
                  id: "cnv_stale_4h",
                  account: "acct_chris",
                  revision: 2,
                  title: "Stale Orphaned Turn",
                  sourceDevice: "sandbox",
                  workspace: "/workspace/cnv_stale_4h",
                  pinned: false,
                  archived: false,
                  activeTurnId: "trn_zombie_4h",
                  lastEventId: 8,
                  createdAtMs: fourHoursAgoMs - 60_000,
                  updatedAtMs: fourHoursAgoMs
                },
                {
                  id: "cnv_idle_2",
                  account: "acct_chris",
                  revision: 1,
                  title: "Notes",
                  sourceDevice: "web",
                  workspace: "/workspace",
                  pinned: false,
                  archived: false,
                  lastEventId: 1,
                  createdAtMs: nowMs - 120_000,
                  updatedAtMs: nowMs - 60_000
                },
                {
                  id: "cnv_empty_draft_1",
                  account: "acct_chris",
                  revision: 1,
                  title: "",
                  sourceDevice: "web",
                  workspace: "/workspace",
                  pinned: false,
                  archived: false,
                  lastEventId: 0,
                  createdAtMs: nowMs - 30_000,
                  updatedAtMs: nowMs - 30_000
                },
                {
                  id: "cnv_empty_draft_2",
                  account: "acct_chris",
                  revision: 1,
                  title: "New chat",
                  sourceDevice: "web",
                  workspace: "/workspace",
                  pinned: false,
                  archived: false,
                  lastEventId: 0,
                  createdAtMs: nowMs - 20_000,
                  updatedAtMs: nowMs - 20_000
                }
              ]
            })
          )
        )

        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("100 millis")

          // Live working chat appears ONCE in Working — never duplicated in Recent
          yield* play.expect(Locator.testId("sidebar-working-conv-cnv_running_1")).toExist()
          yield* play.expect(Locator.testId("sidebar-conv-cnv_running_1")).toBeAbsent()

          // 4-hour-old stale activeTurnId chat is NOT shown in Working — appears once as idle in Recent
          yield* play.expect(Locator.testId("sidebar-working-conv-cnv_stale_4h")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-conv-cnv_stale_4h")).toExist()

          // Empty zero-message "New chat" conversations (lastEventId === 0) NEVER appear in sidebar
          yield* play.expect(Locator.testId("sidebar-conv-cnv_empty_draft_1")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-conv-cnv_empty_draft_2")).toBeAbsent()
          yield* play.expect(Locator.text("New chat")).toBeAbsent()

          yield* play.expect(Locator.testId("sidebar-working-local:tmux:dev:0.0")).toExist()
          yield* play.expect(Locator.testId("sidebar-tui-local:tmux:dev:0.0")).toExist()
          yield* play.expect(Locator.text("Other Harnesses")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-machine-host_4080")).toBeAbsent()
          yield* play.expect(Locator.text("Machines")).toBeAbsent()

          // Clicking a TUI session opens ExternalSessionView live right in the workspace pane
          yield* play.click(Locator.testId("sidebar-tui-local:tmux:dev:0.0-hit"))
          yield* play.expect(Locator.testId("external-session-view")).toExist()
          yield* play.expect(Locator.testId("external-session-title")).toHaveText("dev:0.0 · pytest")
          yield* play.expect(Locator.testId("external-session-output")).toHaveText(
            "$ pytest 4 passed in 0.2s"
          )
        }).pipe(Effect.provide(layer))
      })
  )

  it.effect(
    "shows loading indicator instead of 'No sessions yet' while sessions are unconfirmed/pending, and shows 'No sessions yet' only once confirmed empty",
    () =>
      Effect.gen(function* () {
        const snap: SessionSnapshot = {
          sessionId: "cnv_loading_check",
          seq: 1,
          status: "ready",
          activeTurn: 0,
          title: "",
          cwd: "/workspace",
          model: "google/gemini-4-neon",
          messages: [],
          pendingPermit: null,
          todos: [],
          stats: null,
          lastError: null,
          workerPid: null
        }

        // 1. SSR / unconfirmed empty state never flashes "No sessions yet"
        const unconfirmedLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat/cnv_loading_check" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() => Stream.succeed(snap)),
          DesktopHostStateQuery.toLayer(() => Effect.succeed(null)),
          IntrospectQuery.toLayer(() => Effect.succeed({ busMode: "unbounded", updatedAtMs: 0, sessions: [], machines: [] }))
        )
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("sidebar-sessions-loading")).toExist()
          yield* play.expect(Locator.text("No sessions yet")).toBeAbsent()
        }).pipe(Effect.provide(unconfirmedLayer))

        // 2. Pending Convex stream shows spinner until confirmed empty arrives
        const pendingLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat/cnv_loading_check" }),
          TestHost.layer(),
          WorkspaceQueriesSsr,
          SessionCommandsNoop,
          SessionStream.toLayer(() => Stream.succeed(snap)),
          DesktopHostStateQuery.toLayer(() => Effect.succeed(null)),
          IntrospectQuery.toLayer(() => Effect.succeed({ busMode: "unbounded", updatedAtMs: 0, sessions: [], machines: [] })),
          ConversationsStreamQuery.toLayer(() =>
            Stream.concat(
              Stream.succeed({ conversations: [], confirmed: false }),
              Stream.fromEffect(Effect.sleep("500 millis")).pipe(
                Stream.map(() => ({ conversations: [], confirmed: true }))
              )
            )
          )
        )
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("100 millis")
          yield* play.expect(Locator.testId("sidebar-sessions-loading")).toExist()
          yield* play.expect(Locator.text("No sessions yet")).toBeAbsent()

          // After Convex confirms 0 sessions, spinner disappears and empty state appears
          yield* TestClock.adjust("500 millis")
          yield* play.expect(Locator.testId("sidebar-sessions-loading")).toBeAbsent()
          yield* play.expect(Locator.text("No sessions yet")).toExist()
        }).pipe(Effect.provide(pendingLayer))
      })
  )
})
