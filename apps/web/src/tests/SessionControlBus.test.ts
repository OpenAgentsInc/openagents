// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest"
import { afterEach } from "vitest"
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
})
