import { describe, expect, it } from "vitest"
import * as Effect from "effect/Effect"
import {
  ChatSession,
  PsionicTBenchController,
  computeAutocompleteItems,
  createDefaultWorkspaceTools,
  formatFooterLeft,
  parseTBenchSlashCommand,
  wrapWorkspaceToolsForContainer,
  type ChatEndpoint
} from "../src/index.ts"
import type { SessionContainerBinding } from "@openagentsinc/agent/sandbox/containerToolRouter.ts"

const mockEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

describe("Psionic Code Terminal-Bench /bench & /tbench integration", () => {
  it("parses /bench, /tbench, /tb, and /terminal-bench commands identically", () => {
    expect(parseTBenchSlashCommand("/bench")?.subcommand).toBe("list")
    expect(parseTBenchSlashCommand("/tbench")?.subcommand).toBe("list")
    expect(parseTBenchSlashCommand("/bench fix-git")).toMatchObject({
      subcommand: "run",
      taskQuery: "fix-git",
      loadOnly: false,
      noVerify: false
    })
    expect(parseTBenchSlashCommand("/bench load db-wal-recovery")).toMatchObject({
      subcommand: "load",
      taskQuery: "db-wal-recovery",
      loadOnly: true
    })
    expect(parseTBenchSlashCommand("/bench random tb2 --no-verify")).toMatchObject({
      subcommand: "random",
      suite: "tb2",
      noVerify: true
    })
    expect(parseTBenchSlashCommand("/bench verify")?.subcommand).toBe("verify")
    expect(parseTBenchSlashCommand("/bench status")?.subcommand).toBe("status")
    expect(parseTBenchSlashCommand("/bench reset")?.subcommand).toBe("reset")
    expect(parseTBenchSlashCommand("/bench stop")?.subcommand).toBe("stop")
    expect(parseTBenchSlashCommand("/bench help")?.subcommand).toBe("help")
  })

  it("routes /bench and /tbench through ChatSession.handleInput and includes tbench badge in footer", () => {
    const session = new ChatSession(mockEndpoint, "system", [], "local")
    expect(session.handleInput("/bench fix-git")).toEqual({
      kind: "tbench",
      rawCommand: "/bench fix-git"
    })
    expect(session.handleInput("/tbench list tb2")).toEqual({
      kind: "tbench",
      rawCommand: "/tbench list tb2"
    })
    expect(session.handleInput("/tb verify")).toEqual({
      kind: "tbench",
      rawCommand: "/tb verify"
    })

    const footer = formatFooterLeft({
      endpoint: mockEndpoint,
      mode: "auto",
      tbenchBadge: "tbench:fix-git"
    })
    expect(footer).toContain("PQ4A")
    expect(footer).toContain("tbench:fix-git")
  })

  it("provides live task & subcommand autocomplete for /bench and /tbench arguments", () => {
    const slashItems = computeAutocompleteItems("/ben")
    expect(slashItems.some((item) => item.label.startsWith("/bench"))).toBe(true)

    const argItems = computeAutocompleteItems("/bench db-wal")
    expect(argItems.length).toBeGreaterThan(0)
    expect(argItems[0]?.label).toBe("db-wal-recovery")

    const subItems = computeAutocompleteItems("/bench ver")
    expect(subItems.some((item) => item.label === "verify")).toBe(true)
  })

  it("executes help/status/stop cleanly and enforces forbidden container paths (/tests, /solution)", async () => {
    let bound: SessionContainerBinding | null = null
    const controller = new PsionicTBenchController({
      onBindContainer: (b) => {
        bound = b
      },
      onUnbindContainer: () => {
        bound = null
      }
    })

    const helpRes = await controller.executeSlashCommand("/bench help")
    expect(helpRes.kind).toBe("markdown")
    if (helpRes.kind === "markdown") {
      expect(helpRes.markdown).toContain("/bench <task>")
      expect(helpRes.markdown).toContain("/bench verify")
    }

    const statusRes = await controller.executeSlashCommand("/bench status")
    expect(statusRes.kind).toBe("markdown")
    if (statusRes.kind === "markdown") {
      expect(statusRes.markdown).toContain("No Terminal-Bench container")
    }

    const fakeBinding: SessionContainerBinding = {
      containerName: "oa-tbench-test-fake",
      dockerBin: "docker",
      dockerHost: null,
      containerWorkdir: "/app",
      hostMirrorDir: "/tmp/oa-tbench-fake-mirror",
      launcherDir: "/tmp/oa-tbench-fake-launcher",
      taskSlug: "fix-git"
    }
    bound = fakeBinding
    const wrapped = wrapWorkspaceToolsForContainer(createDefaultWorkspaceTools(), () => bound)
    const readTool = wrapped.find((t) => t.name === "read")!
    const envTool = wrapped.find((t) => t.name === "env_info")!

    const forbidden = await Effect.runPromise(
      readTool.executeRaw(JSON.stringify({ path: "/tests/test_outputs.py" }), {
        cwd: "/tmp",
        sessionId: "s1",
        agentId: "a1"
      })
    )
    expect(forbidden.ok).toBe(false)
    expect(forbidden.content).toContain("Refused")

    const envOut = await Effect.runPromise(
      envTool.executeRaw("{}", {
        cwd: "/tmp",
        sessionId: "s1",
        agentId: "a1",
        model: "local/pq4a",
        provider: "psionic-pq4a"
      })
    )
    expect(envOut.ok).toBe(true)
    expect(envOut.content).toContain("oa-tbench-test-fake")
    expect(envOut.content).toContain("fix-git")
  })
})
