import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  DEFAULT_MAX_TOOL_ROUNDS,
  normalizeConfiguredRoundCeiling
} from "@openagentsinc/agent/psionic-engine/turn/stallWatchdog.ts"
import { buildProviderRequestSpec } from "@openagentsinc/agent/psionic-engine/providers/providerRequestBuilder.ts"
import { makeToolCallId } from "@openagentsinc/agent/psionic-engine/contracts.ts"
import { createSessionTranscript } from "../src/chat/transcript.ts"
import { ChatTurnEvent, psionicCodeProviderRuntime } from "../src/chat/provider.ts"
import { TBenchWorkbenchService } from "../src/server/tbenchWorkbenchRoutes.ts"
import {
  createDaemonTBenchTurnMetrics,
  createTBenchTurnDeadline,
  resolveTBenchActiveBackend
} from "../src/server/tbenchWorkbenchTurn.ts"

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Zeratul runaway stall guard, Cloud TEE think cap, and live Workbench telemetry", () => {
  it("enforces strict default maxToolRounds ceiling (40) while respecting explicit overrides", () => {
    expect(DEFAULT_MAX_TOOL_ROUNDS).toBe(40)
    expect(normalizeConfiguredRoundCeiling(undefined)).toBe(40)
    expect(normalizeConfiguredRoundCeiling(25)).toBe(25)
    expect(normalizeConfiguredRoundCeiling("infinite")).toBe(Number.POSITIVE_INFINITY)
  })

  it("caps Cloud TEE (openagents/pq4a) reasoning budget to <= 1024 tokens inside Zeratul System-One", () => {
    const built = buildProviderRequestSpec(
      {
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        model: "openagents/pq4a",
        apiKey: "test-token",
        executionStrategy: "zeratul-crafted"
      },
      [
        { role: "system", content: "You are Zeratul." },
        { role: "user", content: "Inspect the workspace." }
      ],
      [
        {
          name: "bash",
          description: "Run bash",
          parameters: {
            type: "object",
            properties: { command: { type: "string" } },
            required: ["command"]
          }
        }
      ],
      "auto",
      "xhigh",
      undefined,
      true,
      undefined,
      undefined,
      undefined,
      { runtimeAdapter: psionicCodeProviderRuntime }
    )
    const parsed = JSON.parse(built.body) as Record<string, unknown>
    expect(parsed["thinking_budget"]).toBe(1024)
    expect(parsed["reasoning_effort"]).toBe("medium")
  })

  it("enforces wall-clock deadline and forwards parent abort cleanly in createTBenchTurnDeadline", () => {
    const parent = new AbortController()
    const deadline = createTBenchTurnDeadline({
      parentSignal: parent.signal,
      timeoutSec: 720
    })
    expect(deadline.timeoutMs).toBe(720_000)
    expect(deadline.signal.aborted).toBe(false)
    expect(deadline.timedOut()).toBe(false)
    parent.abort("user_stop")
    expect(deadline.signal.aborted).toBe(true)
    expect(deadline.timedOut()).toBe(false)
    deadline.dispose()

    // Clamps absurdly large timeouts (e.g. 28800s) to <= 1800s
    const clamped = createTBenchTurnDeadline({
      parentSignal: new AbortController().signal,
      timeoutSec: 28_800
    })
    expect(clamped.timeoutMs).toBe(1_800_000)
    clamped.dispose()
  })

  it("streams live per-round S1/S2/roundCount/activeBackend/GA-list USD telemetry to TBenchWorkbenchService", () => {
    const workbench = new TBenchWorkbenchService({ homeDir: makeTempDir("oa-tb-live-") })
    const fakeBinding = {
      workbench,
      getOrCreateController: () => undefined,
      getLoadedController: () =>
        ({
          getActiveSession: () => ({
            containerId: "cid-live-1",
            imageSource: "warm",
            task: {
              slug: "sample-task",
              suite: "tb4",
              category: "Security",
              instruction: "Solve it."
            }
          })
        }) as unknown as ReturnType<
          import("../src/server/tbenchWorkbenchTurn.ts").DaemonSessionTBenchBinding["getLoadedController"]
        >,
      disposeEffect: () => {
        throw new Error("unused")
      }
    }

    const metrics = createDaemonTBenchTurnMetrics({
      provider: "psionic-local",
      model: "psionic/zeratul"
    })
    expect(metrics.activeBackend).toBe("local")

    // Simulate fallback to Cloud TEE + 2 S1 rounds + 1 dedup block + 1 S2 escalation + usage
    metrics.observe(
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: "zeratul:status",
        summary: "Local PQ4A unavailable → Cloud PQ4A (openagents/pq4a)",
        latencyMs: 0,
        fallback: true
      })
    )
    metrics.observe(
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: "zeratul:status",
        summary: "S1 Zealot · 1.2ms · craft=1200t",
        latencyMs: 1,
        fallback: false
      })
    )
    metrics.observe(
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: "zeratul:status",
        summary: "S1 Zealot · 1.1ms · craft=1350t",
        latencyMs: 1,
        fallback: false
      })
    )
    metrics.observe(
      ChatTurnEvent.cases.SystemOneNotice.make({
        component: "zeratul:escalate",
        summary: "post_edit_stagnation: 14 rounds elapsed",
        latencyMs: 2,
        fallback: false
      })
    )
    metrics.observe(
      ChatTurnEvent.cases.ToolCallResult.make({
        id: makeToolCallId("call_1"),
        name: "bash",
        summary: "bash duplicate probe",
        ok: false,
        preview: "[DUPLICATE_PROBE_BLOCKED] Already ran this probe",
        durationMs: 1
      })
    )
    metrics.observe(
      ChatTurnEvent.cases.Done.make({
        text: "done",
        reasoning: "",
        usage: { inputTokens: 100_000, outputTokens: 20_000, cachedInputTokens: 50_000 }
      }),
      { provider: "openagents", model: "google/gemini-4-neon" }
    )

    const summary = metrics.flushLiveTelemetry({
      sessionId: "ses_live_tel",
      binding: fakeBinding,
      provider: "openagents",
      model: "openagents/pq4a"
    })
    expect(summary).toContain("S1:2 S2:1")
    expect(summary).toContain("R2")
    expect(summary).toContain("cloud-tee")

    const saved = workbench.getSessionTelemetry("ses_live_tel")
    expect(saved?.s1Rounds).toBe(2)
    expect(saved?.s2Escalations).toBe(1)
    expect(saved?.roundCount).toBe(2)
    expect(saved?.activeBackend).toBe("cloud-tee")
    expect(saved?.duplicateProbesBlocked).toBe(1)
    // Neon GA list rate: 50k uncached * $3/1M ($0.15) + 50k cached * $0.15/1M ($0.0075) + 20k out * $15/1M ($0.30) = $0.4575
    expect(saved?.gaListCostUsd).toBeCloseTo(0.4575, 4)
    expect(resolveTBenchActiveBackend("openagents", "openagents/pq4a")).toBe("cloud-tee")
    expect(resolveTBenchActiveBackend("psionic-local", "psionic/zeratul")).toBe("local")
  })

  it("reconciles session_start JSONL record immediately when falling back from local :8093 to Cloud TEE", () => {
    const cwd = makeTempDir("oa-ep-sync-cwd-")
    const homeDir = makeTempDir("oa-ep-sync-home-")
    const transcript = createSessionTranscript({
      cwd,
      homeDir,
      sessionId: "ses_ep_sync_test",
      endpoint: {
        provider: "psionic-local",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "psionic/zeratul"
      }
    })
    expect(transcript).toBeDefined()
    if (!transcript) return
    transcript.recordUserPrompt(1, "hello")
    transcript.flushSync()

    transcript.recordEndpointSwitch?.({
      provider: "openagents",
      model: "openagents/pq4a",
      baseUrl: "https://openagents.com/api/v1"
    })
    transcript.flushSync()

    const raw = fs.readFileSync(transcript.filePath, "utf8")
    const firstLine = JSON.parse(raw.split("\n")[0]!) as Record<string, unknown>
    expect(firstLine["type"]).toBe("session_start")
    expect(firstLine["provider"]).toBe("openagents")
    expect(firstLine["model"]).toBe("openagents/pq4a")
    expect(firstLine["baseUrl"]).toBe("https://openagents.com/api/v1")
  })
})
