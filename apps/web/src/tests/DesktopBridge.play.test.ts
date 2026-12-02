// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { afterEach } from "vitest"
import { App } from "../client/App.ts"
import {
  setDesktopBridgeTestAdapter,
  type DesktopBridgeEvent
} from "../client/services/DesktopBridge.ts"
import {
  SessionCommandsDesktop,
  SessionStreamDesktopLayer,
  WorkspaceQueriesDesktop
} from "../client/services/DesktopLayers.ts"
import {
  legacyDesktopChatToSnapshot,
  reduceWorkerEventToSnapshot,
  type DesktopHostState
} from "@openagentsinc/shared/desktop-bridge.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { parseWorkerLine, type SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const sampleHostState: DesktopHostState = {
  os: "macos",
  appVersion: "1.0.0.29999.abc1234",
  fullscreen: false,
  folder: "/Users/dev/work/openagents",
  folderLabel: "openagents",
  gitBranch: "main",
  gitDirty: false,
  worktreeEnabled: true,
  defaultModel: "google/gemini-4-neon",
  runningCount: 1,
  models: [
    {
      id: "google/gemini-4-neon",
      label: "Gemini 4 Neon",
      provider: "OpenAgents",
      badge: "Default"
    }
  ],
  capabilities: {
    localCodingAgents: true,
    localFilesystem: true,
    gitWorktreesAndDiff: true,
    nativeWindowChrome: true,
    nativeUpdater: true,
    cloudSync: true
  }
}

afterEach(() => {
  setDesktopBridgeTestAdapter(null)
})

describe("DesktopBridge shared reducers & Effect UI Desktop views", () => {
  it("folds interleaved local oa-worker NDJSON lines into ActivityItems", () => {
    let snap: SessionSnapshot = {
      sessionId: "local-1",
      seq: 1,
      status: "ready",
      activeTurn: 0,
      title: "",
      cwd: "/Users/dev/work/openagents",
      model: "local",
      messages: [],
      pendingPermit: null,
      todos: [],
      stats: null,
      lastError: null,
      workerPid: null
    }
    const counters = { nextMsgSeq: 0, nextToolSeq: 0 }
    const lines = [
      JSON.stringify({ kind: "turn", turn: 1, source: "user", id: "t1", text: "Check git status" }),
      JSON.stringify({ kind: "thought", text: "Inspecting repository status first." }),
      JSON.stringify({ kind: "ask", command: "git status -s", ticket: 1 }),
      JSON.stringify({ kind: "command", command: "git status -s", exit: 0, timed_out: false, output: "M README.md" }),
      JSON.stringify({ kind: "thought", text: "Only README.md is modified." }),
      JSON.stringify({ kind: "reply", text: "Only `README.md` is modified." }),
      JSON.stringify({ kind: "stats", ttft_ms: 420, decode_ms: 800, output_tokens: 48 }),
      JSON.stringify({ kind: "ended", ending: "finished", text: "Only `README.md` is modified." })
    ]

    for (const raw of lines) {
      const ev = parseWorkerLine(raw)
      expect(ev).not.toBeNull()
      snap = reduceWorkerEventToSnapshot(snap, ev!, counters, 1_700_000_000_000)
    }

    expect(snap.status).toBe("ready")
    expect(snap.messages).toHaveLength(2)
    const asst = snap.messages[1]!
    expect(asst.role).toBe("assistant")
    expect(asst.text).toBe("Only `README.md` is modified.")
    expect(asst.activity?.map((a) => a.kind)).toEqual(["thought", "command", "thought"])
    expect(asst.stats?.ttftMs).toBe(420)
  })

  it("converts legacy ~/.openagents/chats/<id>.json transcripts into SessionSnapshot", () => {
    const legacy = JSON.stringify({
      model: "inkling-2-mini",
      turns: [
        {
          ask: "Explain Psionic",
          thought: "Summarizing local Metal kernels.",
          reply: "Psionic runs Inkling 2 Mini natively on Apple Silicon Metal.",
          cmds: [{ kind: "view", path: "psionic/README.md" }]
        }
      ]
    })
    const snap = legacyDesktopChatToSnapshot("legacy-42", legacy, {
      title: "Psionic overview",
      cwd: "/Users/dev/work/openagents"
    })
    expect(snap.title).toBe("Psionic overview")
    expect(snap.model).toBe("inkling-2-mini")
    expect(snap.messages).toHaveLength(2)
    expect(snap.messages[0]!.text).toBe("Explain Psionic")
    expect(snap.messages[1]!.text).toContain("Apple Silicon Metal")
    expect(snap.messages[1]!.tools).toHaveLength(1)
  })

  it.effect(
    "renders Desktop chat with no Local Models or Coding Agents screen via DesktopBridge",
    () =>
      Effect.gen(function*() {
        const listeners = new Set<(ev: DesktopBridgeEvent) => void>()
        const rpcCalls: Array<string> = []

        setDesktopBridgeTestAdapter({
          initMeta: { os: "macos", appVersion: "1.0.0-test", fullscreen: false },
          invoke: async (method) => {
            rpcCalls.push(method)
            switch (method) {
              case "app.getState":
                return sampleHostState
              case "account.getStatus":
                return { signedIn: false, email: null, label: "Local Workspace" }
              case "account.oauthLogin":
                return { state: "ok" }
              case "account.magicStart":
                return { ok: true, pending: "wp_desktop_1", workos: true }
              case "account.magicVerify":
                return { state: "ok" }
              case "sessions.list":
                return {
                  conversations: [
                    {
                      id: "chat-local-1",
                      account: "local",
                      revision: 1,
                      title: "Fix Metal kernel",
                      sourceDevice: "mac-desktop",
                      workspace: "/Users/dev/work/openagents",
                      pinned: false,
                      archived: false,
                      lastEventId: 2,
                      createdAtMs: 1_795_000_000_000,
                      updatedAtMs: 1_795_000_000_000
                    }
                  ]
                }
              case "sessions.get":
                return {
                  sessionId: "chat-local-1",
                  title: "Fix Metal kernel",
                  cwd: "/Users/dev/work/openagents",
                  model: "google/gemini-4-neon",
                  running: false,
                  rawChatJson: null
                }
              default:
                return {}
            }
          },
          subscribe: (fn) => {
            listeners.add(fn)
            return () => listeners.delete(fn)
          }
        })

        const desktopLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat/chat-local-1" }),
          TestHost.layer(),
          SessionStreamDesktopLayer,
          WorkspaceQueriesDesktop,
          SessionCommandsDesktop
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          yield* play.expect(Locator.testId("rail-local-models-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-local-models-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("rail-local-agents-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("sidebar-local-agents-btn")).toBeAbsent()
          yield* play.expect(Locator.text("Fix Metal kernel")).toExist()

          // Clicking Sign in in Desktop opens the canonical web LoginPage UI (never native NSAlert)
          yield* play.click(Locator.testId("sidebar-signin-btn"))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("login-page")).toExist()
          yield* play.expect(Locator.testId("login-oauth-google")).toExist()
          yield* play.expect(Locator.testId("login-oauth-apple")).toExist()
          yield* play.expect(Locator.testId("login-email-input")).toExist()
          yield* play.expect(Locator.testId("login-back-btn")).toExist()

          // Magic email -> 6-digit code verification routes through DesktopBridge RPCs and returns to chat
          yield* play.type(Locator.testId("login-email-input"), "chris@openagents.com")
          yield* play.click(Locator.testId("login-submit-email"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("login-code-input")).toExist()
          yield* play.type(Locator.testId("login-code-input"), "123456")
          yield* play.click(Locator.testId("login-submit-code"))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("login-page")).toBeAbsent()

          expect(rpcCalls).toContain("app.getState")
          expect(rpcCalls).not.toContain("psionic.getCatalog")
          expect(rpcCalls).not.toContain("providers.getAgentsState")
          expect(rpcCalls).toContain("account.magicStart")
          expect(rpcCalls).toContain("account.magicVerify")
          expect(rpcCalls).not.toContain("account.action")
        }).pipe(Effect.provide(desktopLayer))
      })
  )
})
