/**
 * Regression suite for #15155:
 * First-party Day-to-Day Zeratul Tier-2 plugin mod tools (`psionic/oa-daytoday-dev`,
 * `psionic/oa-issue-closer`, `psionic/oa-chat-forensics`, `psionic/oa-fleet-ops`)
 * must mount directly into S1/S2 tool surfaces when enabled in `trust-ledger.json`
 * (or installed via `psi plugin install --enable`), execute end-to-end inside
 * `ChatSession` via `ModWorkerSupervisor`, avoid unnecessary S2 escalation on Round 0,
 * and stay 100% absent when disabled (Zero-Core purity).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  ZeratulTurnController,
  ZeratulWorkingMemory,
  classifyDayToDayEscalationTarget,
  isPureConversationalZeratulPrompt,
  selectToolsForZeratulPhase
} from "@openagentsinc/agent/psionic-engine/zeratul/index.ts"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import { ChatTurnEvent, type ChatEndpoint } from "../src/chat/provider.ts"
import { ChatSession } from "../src/chat/session.ts"
import { installDefaultFirstPartyPlugin } from "../src/plugins/defaultCatalog.ts"
import { setHostPluginEnablement } from "../src/plugins/trustStore.ts"
import {
  DAYTODAY_FIRST_PARTY_TOOL_NAMES,
  partitionToolSurface
} from "../src/systemone/toolSurface.ts"

const ZERATUL_LOCAL_ENDPOINT: ChatEndpoint = {
  provider: "psionic",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "psionic/zeratul",
  executionStrategy: "zeratul-crafted"
}

const ALL_DAYTODAY_PLUGIN_IDS = [
  "psionic/oa-daytoday-dev",
  "psionic/oa-issue-closer",
  "psionic/oa-chat-forensics",
  "psionic/oa-fleet-ops"
] as const

const tempDirs: Array<string> = []
const activeDisposers: Array<() => Promise<void> | void> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeSseTextResponse(text: string): Response {
  const c1 = JSON.stringify({
    id: "chatcmpl_dt_text",
    choices: [{ index: 0, delta: { content: text }, finish_reason: null }]
  })
  const c2 = JSON.stringify({
    id: "chatcmpl_dt_text",
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    usage: { prompt_tokens: 18, completion_tokens: 8, total_tokens: 26 }
  })
  return new Response(`data: ${c1}\n\ndata: ${c2}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function makeSseToolCallResponse(toolCallId: string, toolName: string, args: unknown): Response {
  const c1 = JSON.stringify({
    id: "chatcmpl_dt_tool",
    choices: [
      {
        index: 0,
        delta: {
          tool_calls: [
            {
              index: 0,
              id: toolCallId,
              type: "function",
              function: { name: toolName, arguments: JSON.stringify(args) }
            }
          ]
        },
        finish_reason: null
      }
    ]
  })
  const c2 = JSON.stringify({
    id: "chatcmpl_dt_tool",
    choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 24, completion_tokens: 12, total_tokens: 36 }
  })
  return new Response(`data: ${c1}\n\ndata: ${c2}\n\ndata: [DONE]\n\n`, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function extractWireToolNames(body: Record<string, unknown> | undefined): Array<string> {
  const rawTools = body?.["tools"]
  if (!Array.isArray(rawTools)) return []
  return rawTools
    .map((entry) => {
      if (typeof entry !== "object" || entry === null) return ""
      const rec = entry as Record<string, unknown>
      if (typeof rec["name"] === "string") return rec["name"]
      const fn = rec["function"]
      if (typeof fn === "object" && fn !== null && typeof (fn as Record<string, unknown>)["name"] === "string") {
        return (fn as Record<string, unknown>)["name"] as string
      }
      return ""
    })
    .filter(Boolean)
}

afterEach(async () => {
  while (activeDisposers.length > 0) {
    const fn = activeDisposers.pop()
    if (fn) await fn()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("#15155 — First-party Day-to-Day Tier-2 plugin mod tools in S1/S2 ChatSession surface", () => {
  it("mounts 0 Day-to-Day tools when plugins are disabled (Zero-Core purity)", async () => {
    const homeDir = makeTempDir("dt15155-off-home-")
    const cwd = makeTempDir("dt15155-off-cwd-")
    const session = new ChatSession(
      ZERATUL_LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir }
    )
    activeDisposers.push(async () => {
      session.disposeLsp()
      await session.disposeTasks()
    })

    const toolNames = new Set(session.getTools().map((t) => t.name))
    for (const dtName of DAYTODAY_FIRST_PARTY_TOOL_NAMES) {
      expect(toolNames.has(dtName)).toBe(false)
    }

    let capturedBody: Record<string, unknown> | undefined
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (url.includes("/chat/completions")) {
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        return makeSseTextResponse("Done without daytoday tools.")
      }
      return new Response("{}", { status: 404 })
    }

    await Effect.runPromise(
      Stream.runDrain(
        session.streamTurn("Inspect workspace files", { fetchImpl: mockFetch })
      )
    )
    const wireToolNames = new Set(extractWireToolNames(capturedBody))
    for (const dtName of DAYTODAY_FIRST_PARTY_TOOL_NAMES) {
      expect(wireToolNames.has(dtName)).toBe(false)
    }
  })

  it("mounts all enabled Day-to-Day Tier-2 mod tools directly in S1 wire tools and executes issue_plan_dag + daytoday_status/daytoday_set_profile end-to-end when enabled in trust-ledger.json", async () => {
    const homeDir = makeTempDir("dt15155-on-home-")
    const cwd = makeTempDir("dt15155-on-cwd-")

    // Simulate daemon `/api/plugins/daytoday` or direct `trust-ledger.json` enablement
    // (without requiring a separate blob copy install step).
    for (const pluginId of ALL_DAYTODAY_PLUGIN_IDS) {
      setHostPluginEnablement({ pluginId, scope: "user", enabled: true }, { homeDir })
    }

    const session = new ChatSession(
      ZERATUL_LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir }
    )
    activeDisposers.push(async () => {
      session.disposeLsp()
      await session.disposeTasks()
    })

    // 1. All 9 Day-to-Day tools are registered and promoted directly to alwaysVisible in lean mode
    const allTools = session.getTools()
    const allToolNames = new Set(allTools.map((t) => t.name))
    for (const dtName of DAYTODAY_FIRST_PARTY_TOOL_NAMES) {
      expect(allToolNames.has(dtName), `expected ${dtName} in ChatSession.getTools()`).toBe(true)
    }

    const partition = partitionToolSurface(allTools, {
      surfaceMode: "lean",
      goalActive: false,
      rsiActive: false,
      persistentActive: false,
      stableLocalSurface: true,
      zeratulActive: true,
      depth: 0
    })
    const alwaysVisibleNames = new Set(partition.alwaysVisible.map((t) => t.name))
    for (const dtName of DAYTODAY_FIRST_PARTY_TOOL_NAMES) {
      expect(
        alwaysVisibleNames.has(dtName),
        `expected ${dtName} in partition.alwaysVisible`
      ).toBe(true)
    }

    // 2. End-to-end Zeratul S1 turn: verify S1 receives issue_plan_dag + daytoday_status in wire tools
    //    and executes issue_plan_dag inside ModWorkerSupervisor in 1 step.
    const capturedBodies: Array<Record<string, unknown>> = []
    let chatCallIndex = 0
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      if (!url.includes("/chat/completions")) {
        return new Response("{}", { status: 404 })
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      capturedBodies.push(body)
      chatCallIndex += 1
      if (chatCallIndex === 1) {
        return makeSseToolCallResponse("call_dag_1", "issue_plan_dag", {
          budgetUsd: 50,
          maxConcurrency: 4,
          needsOwnerIssueNumbers: [999],
          issues: [
            { number: 101, title: "Fix A", files: ["packages/shared/src/a.ts"] },
            { number: 102, title: "Fix A conflict", files: ["packages/shared/src/a.ts"] },
            { number: 103, title: "Fix B", files: ["apps/psionic-code/src/b.ts"] },
            { number: 999, title: "Owner secret", files: ["docs/keys.md"] }
          ]
        })
      }
      if (chatCallIndex === 2) {
        return makeSseToolCallResponse("call_dt_status_1", "daytoday_status", {})
      }
      if (chatCallIndex === 3) {
        return makeSseToolCallResponse("call_dt_set_1", "daytoday_set_profile", {
          profile: "max-speed",
          budgetUsd: 40
        })
      }
      return makeSseTextResponse("Planned 2 waves and switched profile to max-speed.")
    }

    const events: Array<ChatTurnEvent> = []
    await Effect.runPromise(
      Stream.runForEach(
        session.streamTurn(
          "Call issue_plan_dag and daytoday_status for the active sprint.",
          { fetchImpl: mockFetch }
        ),
        (ev) =>
          Effect.sync(() => {
            events.push(ev)
          })
      )
    )

    expect(capturedBodies.length).toBeGreaterThanOrEqual(4)
    const round0WireNames = new Set(extractWireToolNames(capturedBodies[0]))
    for (const dtName of DAYTODAY_FIRST_PARTY_TOOL_NAMES) {
      expect(
        round0WireNames.has(dtName),
        `expected ${dtName} directly in Zeratul S1 Round-0 wire tools`
      ).toBe(true)
    }
    const round0Msgs = (capturedBodies[0]?.["messages"] ?? []) as ReadonlyArray<{
      readonly role: string
      readonly content: string
    }>
    const sysText = round0Msgs.find((m) => m.role === "system")?.content ?? ""
    expect(sysText).toContain("issue_plan_dag")
    expect(sysText).toContain("daytoday_status")

    const toolResults = events.filter(ChatTurnEvent.guards.ToolCallResult)
    const dagResult = toolResults.find((e) => e.name === "issue_plan_dag")
    const statusResult = toolResults.find((e) => e.name === "daytoday_status")
    const setResult = toolResults.find((e) => e.name === "daytoday_set_profile")
    expect(dagResult?.ok).toBe(true)
    expect(statusResult?.ok).toBe(true)
    expect(setResult?.ok).toBe(true)

    // Verify actual structured JSON results committed into session history from ModWorkerSupervisor
    const historyToolMsgs = session.getHistory().filter((m) => m.role === "tool")
    const dagPayload = JSON.parse(
      historyToolMsgs.find((m) => m.toolName === "issue_plan_dag")!.content
    ) as {
      readonly ok: boolean
      readonly eligibleCount: number
      readonly excludedCount: number
      readonly waves: ReadonlyArray<{ readonly waveIndex: number; readonly parallelism: number }>
    }
    expect(dagPayload.ok).toBe(true)
    expect(dagPayload.eligibleCount).toBe(3)
    expect(dagPayload.excludedCount).toBe(1)
    expect(dagPayload.waves).toHaveLength(2)
    expect(dagPayload.waves[0]?.parallelism).toBe(2)

    const statusPayload = JSON.parse(
      historyToolMsgs.find((m) => m.toolName === "daytoday_status")!.content
    ) as {
      readonly ok: boolean
      readonly configuredProfile: string
      readonly pricingPolicy: string
    }
    expect(statusPayload.ok).toBe(true)
    expect(statusPayload.configuredProfile).toBe("balanced")
    expect(statusPayload.pricingPolicy).toBe("published_vendor_ga_list_only")

    const setPayload = JSON.parse(
      historyToolMsgs.find((m) => m.toolName === "daytoday_set_profile")!.content
    ) as {
      readonly ok: boolean
      readonly configuredProfile: string
      readonly budgetUsd: number
    }
    expect(setPayload.ok).toBe(true)
    expect(setPayload.configuredProfile).toBe("max-speed")
    expect(setPayload.budgetUsd).toBe(40)

    // 3. Disabling plugins cleanly unmounts their tools from ChatSession
    setHostPluginEnablement(
      { pluginId: "psionic/oa-issue-closer", scope: "user", enabled: false },
      { homeDir }
    )
    setHostPluginEnablement(
      { pluginId: "psionic/oa-daytoday-dev", scope: "user", enabled: false },
      { homeDir }
    )
    session.getPluginRuntime().reload()
    const afterDisableNames = new Set(session.getTools().map((t) => t.name))
    expect(afterDisableNames.has("issue_plan_dag")).toBe(false)
    expect(afterDisableNames.has("issue_verify_closure_gate")).toBe(false)
    expect(afterDisableNames.has("daytoday_status")).toBe(false)
    expect(afterDisableNames.has("daytoday_set_profile")).toBe(false)
    expect(afterDisableNames.has("fleet_tpu_probe")).toBe(true)
  })

  it("exposes enabled Day-to-Day tools via installDefaultFirstPartyPlugin without duplicates and avoids Round-0 S2 escalation when S1 already has the requested tool mounted", async () => {
    const homeDir = makeTempDir("dt15155-inst-home-")
    const cwd = makeTempDir("dt15155-inst-cwd-")

    installDefaultFirstPartyPlugin("psionic/oa-issue-closer", {
      homeDir,
      enable: true,
      approveCapabilities: true
    })

    const session = new ChatSession(
      ZERATUL_LOCAL_ENDPOINT,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      cwd,
      undefined,
      { homeDir }
    )
    activeDisposers.push(async () => {
      session.disposeLsp()
      await session.disposeTasks()
    })

    const dagOccurrences = session.getTools().filter((t) => t.name === "issue_plan_dag")
    expect(dagOccurrences).toHaveLength(1)
    expect(session.getTools().some((t) => t.name === "mcp__psionic__issue_plan_dag")).toBe(false)

    // Zeratul S1 prompt cue + phase selector + proactive escalation guard
    expect(
      isPureConversationalZeratulPrompt({
        prompt: "Call issue_plan_dag",
        roundIndex: 0,
        editEpoch: 0,
        verifyEpoch: 0,
        targetFilesCount: 0,
        hasPromptGateContract: false,
        cachedFilesCount: 0,
        recentToolsCount: 0
      })
    ).toBe(false)

    expect(
      classifyDayToDayEscalationTarget(
        "Use issue_plan_dag to build an execution DAG of disjoint worktrees with coexistence locks."
      )
    ).toBe("local_fast")

    const syntheticWireTools = [
      "read",
      "grep",
      "glob",
      "list",
      "edit",
      "write",
      "bash",
      "exec_vm",
      "agent",
      "webfetch",
      "issue_plan_dag",
      "daytoday_status"
    ].map((name) => ({
      name,
      description: `Tool ${name}`,
      parameters: { type: "object" as const, properties: {}, required: [] as Array<string> }
    }))

    const selected = selectToolsForZeratulPhase(syntheticWireTools, {
      route: "THINK_LOCAL"
    })
    const selectedNames = new Set(selected.map((t) => t.name))
    expect(selectedNames.has("issue_plan_dag")).toBe(true)
    expect(selectedNames.has("daytoday_status")).toBe(true)
    expect(selectedNames.has("read")).toBe(true)
    expect(selectedNames.has("bash")).toBe(true)

    const wm = new ZeratulWorkingMemory(
      "Use issue_plan_dag to build a wave DAG for issues #101 and #102."
    )
    const controller = new ZeratulTurnController({
      sessionId: "s-dt-15155",
      turnId: "t-1",
      turnNumber: 1,
      prompt: wm.getGoalSpec().objective,
      memory: wm
    })
    const decision = await Effect.runPromise(
      controller.evaluateProactiveSystem2EscalationEffect({
        roundIndex: 0,
        routeDecision: {
          route: "DEEP_FRONTIER",
          confidence: 0.9,
          recommendedEffort: "high",
          thrashRisk: 0.1,
          latencyMs: 1,
          source: "layer1"
        },
        maxEscalationsPerTurn: 3,
        dayToDayHybridMode: true,
        dayToDayProfile: "max-speed",
        availableToolNames: [...selectedNames]
      })
    )
    expect(decision).toBeUndefined()
  })
})
