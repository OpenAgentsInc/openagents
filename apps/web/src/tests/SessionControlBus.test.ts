// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { afterEach } from "vitest"
import { ExternalSessionView } from "../client/components/ExternalSessionView.ts"
import {
  setDesktopBridgeTestAdapter
} from "../client/services/DesktopBridge.ts"
import {
  sessionControlService,
  setSessionControlTestAdapter
} from "../client/services/SessionControlService.ts"
import {
  normalizeIntrospectList,
  parseSessionMention,
  type IntrospectSessionRecord
} from "@openagentsinc/shared/introspect.ts"

const sampleTmuxSession: IntrospectSessionRecord = {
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
  pid: 41200,
  preview: "running GPU tests",
  commandable: true
}

afterEach(() => {
  setSessionControlTestAdapter(null)
  setDesktopBridgeTestAdapter(null)
})

describe("Borderless Session Control Bus & @session: mentions (#14179)", () => {
  it("parses @session:<id> <command> mentions cleanly and ignores regular prompts", () => {
    expect(parseSessionMention("@session:local:tmux:dev:0.0 git status")).toEqual({
      targetId: "local:tmux:dev:0.0",
      body: "git status"
    })
    expect(parseSessionMention("@session:remote:coderos-4080:tmux:gpu:0.0 nvidia-smi")).toEqual({
      targetId: "remote:coderos-4080:tmux:gpu:0.0",
      body: "nvidia-smi"
    })
    expect(parseSessionMention("Hello @session:foo")).toBeNull()
    expect(parseSessionMention("@session:local:tmux:dev:0.0")).toBeNull()
  })

  it("normalizes Desktop snake_case and Cloud camelCase introspection payloads", () => {
    const list = normalizeIntrospectList({
      bus_mode: "unbounded",
      sessions: [
        {
          id: "local:chat:c1",
          chat_id: "c1",
          kind: "desktop",
          harness: "openagents",
          machine_id: "local",
          machine_label: "This Mac",
          title: "Metal GEMM",
          cwd: "/work/openagents",
          status: "running",
          updated_ms: 1795900000000,
          pid: 123,
          preview: "benchmarking",
          commandable: true
        }
      ],
      machines: [
        {
          id: "coderos-4080",
          label: "coderos-4080",
          host: "100.74.238.61",
          os: "linux",
          status: "online",
          activeRuns: 1
        }
      ]
    })
    expect(list.busMode).toBe("unbounded")
    expect(list.sessions[0]?.conversationId).toBe("c1")
    expect(list.sessions[0]?.machineLabel).toBe("This Mac")
    expect(list.machines[0]?.online).toBe(true)
  })

  it("routes sessions.introspect* RPCs directly through DesktopBridge when on Desktop", async () => {
    const methods: Array<string> = []
    setDesktopBridgeTestAdapter({
      invoke: async (method) => {
        methods.push(method)
        if (method === "sessions.introspectList") {
          return { bus_mode: "unbounded", sessions: [sampleTmuxSession], machines: [] }
        }
        if (method === "sessions.introspectRead") {
          return { ok: true, output: "$ pytest\n3 passed", statusLabel: "Live · tmux", running: true }
        }
        return { ok: true, status: "sent" }
      },
      subscribe: () => () => {}
    })

    const listed = await sessionControlService.list()
    expect(listed.sessions.length).toBe(1)
    const read = await sessionControlService.read("local:tmux:dev:0.0")
    expect(read.output).toContain("3 passed")
    const sent = await sessionControlService.send({
      sessionId: "local:tmux:dev:0.0",
      prompt: "git status"
    })
    expect(sent.ok).toBe(true)
    const stopped = await sessionControlService.stop("local:tmux:dev:0.0")
    expect(stopped.ok).toBe(true)
    expect(methods).toEqual([
      "sessions.introspectList",
      "sessions.introspectRead",
      "sessions.introspectSend",
      "sessions.introspectStop"
    ])
  })

  it.effect("renders ExternalSessionView, reads live scrollback, sends commands, and interrupts without tier walls", () =>
    Effect.gen(function* () {
      const sentPayloads: Array<{ sessionId: string; prompt: string; mode?: string | undefined }> = []
      const stoppedIds: Array<string> = []
      let currentOutput = "$ pytest\n2 passed in 0.4s"

      setSessionControlTestAdapter({
        read: async (sessionId) => ({
          ok: true,
          sessionId,
          output: currentOutput,
          statusLabel: "Live · tmux capture-pane",
          running: true,
          error: null
        }),
        send: async ({ sessionId, prompt, mode }) => {
          sentPayloads.push({ sessionId, prompt, mode })
          currentOutput = `${currentOutput}\n$ ${prompt}\nok`
          return { ok: true, sessionId, status: "sent", output: currentOutput }
        },
        stop: async (sessionId) => {
          stoppedIds.push(sessionId)
          currentOutput = `${currentOutput}\n^C`
          return { ok: true, sessionId, status: "interrupted" }
        }
      })

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(ExternalSessionView, { session: sampleTmuxSession })
        yield* TestClock.adjust("50 millis")

        yield* play.expect(Locator.testId("external-session-title")).toHaveText("dev:0.0 · pytest")
        yield* play.expect(Locator.testId("external-session-output")).toHaveText("$ pytest 2 passed in 0.4s")

        yield* play.type(Locator.testId("external-session-input"), "git status")
        yield* play.click(Locator.testId("external-session-send-btn"))
        yield* play.expect(Locator.testId("external-session-output")).toHaveText("$ pytest 2 passed in 0.4s $ git status ok")
        expect(sentPayloads).toEqual([
          { sessionId: "local:tmux:dev:0.0", prompt: "git status", mode: "prompt" }
        ])

        yield* play.click(Locator.testId("external-session-stop-btn"))
        yield* play.expect(Locator.testId("external-session-output")).toHaveText("$ pytest 2 passed in 0.4s $ git status ok ^C")
        expect(stoppedIds).toEqual(["local:tmux:dev:0.0"])
      }).pipe(Effect.provide(TestHost.layer()))
    })
  )
})
