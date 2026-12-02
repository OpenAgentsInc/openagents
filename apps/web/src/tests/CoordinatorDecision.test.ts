import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import {
  buildActiveThreadOptionBindings,
  buildCoordinatorDecisionRequest,
  decideCoordinatorAction,
  GEMINI_DECISIONS_MODEL,
  makeFallbackCoordinatorDecision,
  parseCoordinatorDecisionResponse,
  type CoordinatorAction,
  type CoordinatorDecisionPrContext,
  type CoordinatorDecisionThreadContext,
  type RoutingDesktopHostContext
} from "@openagentsinc/shared/coordinator-decision.ts"
import { encodeDesktopHostTelemetry } from "@openagentsinc/shared/desktop-host-telemetry.ts"

const makeMacHost = (
  overrides: Partial<RoutingDesktopHostContext> = {}
): RoutingDesktopHostContext => ({
  id: "host_mac_mbp2",
  label: "ChristohersMBP2.lan",
  hostname: "ChristohersMBP2.lan",
  platform: "darwin",
  arch: "arm64",
  online: true,
  hasTerminalGrant: true,
  workspaceRoots: [
    "/Users/christopherdavid/work/openagents",
    "/Users/christopherdavid/work/openagents.com"
  ],
  localRepos: [
    { slug: "openagentsinc/openagents", path: "/Users/christopherdavid/work/openagents" },
    { slug: "openagentsinc/openagents.com", path: "/Users/christopherdavid/work/openagents.com" }
  ],
  activeRuns: 0,
  maxRuns: 4,
  spareCapacity: 4,
  cpus: 16,
  load1m: 1.5,
  memFreeGb: 32,
  memTotalGb: 64,
  gpu: "Apple Silicon Metal (64GB)",
  tools: ["node", "git", "xcode", "swift", "coax"],
  ...overrides
})

const makeLinuxGpuHost = (
  overrides: Partial<RoutingDesktopHostContext> = {}
): RoutingDesktopHostContext => ({
  id: "host_coderos_4080",
  label: "coderos-4080",
  hostname: "coderos-4080",
  platform: "linux",
  arch: "x64",
  online: true,
  hasTerminalGrant: true,
  workspaceRoots: ["/home/christopherdavid/openagents"],
  localRepos: [
    { slug: "openagentsinc/openagents", path: "/home/christopherdavid/openagents" }
  ],
  activeRuns: 0,
  maxRuns: 4,
  spareCapacity: 4,
  cpus: 16,
  load1m: 0.4,
  memFreeGb: 48,
  memTotalGb: 64,
  gpu: "NVIDIA GeForce RTX 4080 (16GB, 0% util)",
  tools: ["node", "git", "cuda", "coax"],
  ...overrides
})

const sampleThreads: ReadonlyArray<CoordinatorDecisionThreadContext> = [
  {
    conversationId: "thr_auth_fix",
    title: "Fix WorkOS auth redirect",
    branchName: "oa/fix-auth-redirect",
    triageState: "ready_for_review",
    triageSummary: "PR #42 opened and passing checks",
    blockedQuestion: null,
    openPrNumbers: [42]
  },
  {
    conversationId: "thr_billing",
    title: "Choose billing provider webhook",
    branchName: "oa/billing-webhook",
    triageState: "waiting_on_user",
    triageSummary: "Waiting for backoff confirmation",
    blockedQuestion: "Should failed webhooks retry with exponential backoff?",
    openPrNumbers: []
  },
  {
    conversationId: "thr_hero",
    title: "Redesign landing page hero animation",
    branchName: "oa/hero-animation",
    triageState: "ready_for_review",
    triageSummary: "Multi-layer parallax + particles on PR #58",
    blockedQuestion: null,
    openPrNumbers: [58]
  },
  {
    conversationId: "thr_resolved_old",
    title: "Old merged task",
    branchName: "oa/old-merged",
    triageState: "resolved",
    triageSummary: "Merged",
    blockedQuestion: null,
    openPrNumbers: []
  }
]

const samplePrs: ReadonlyArray<CoordinatorDecisionPrContext> = [
  {
    id: "pr_42",
    prNumber: 42,
    repoSlug: "OpenAgentsInc/openagents.com",
    title: "Fix WorkOS auth redirect",
    status: "open",
    ciFailed: 0
  },
  {
    id: "pr_58",
    prNumber: 58,
    repoSlug: "OpenAgentsInc/openagents.com",
    title: "Redesign landing page hero animation",
    status: "open",
    ciFailed: 0
  }
]

const makeDecisionJson = (opts: {
  readonly action: CoordinatorAction
  readonly targetThread?: string | undefined
  readonly executionTarget?: "cloud_sandbox" | "connected_device" | undefined
  readonly targetDevice?: string | undefined
  readonly needsPlanFirst?: number | undefined
  readonly multiTaskFanout?: number | undefined
  readonly shouldCoalesceExisting?: number | undefined
  readonly confidence?: number | undefined
  readonly inputTokens?: number | undefined
}) => ({
  answers: {
    action: {
      type: "choice",
      choice: opts.action,
      probabilities: { [opts.action]: opts.confidence ?? 0.95 },
      confidence: opts.confidence ?? 0.95
    },
    ...(opts.targetThread !== undefined
      ? {
        target_thread: {
          type: "choice",
          choice: opts.targetThread,
          probabilities: { [opts.targetThread]: 0.93 },
          confidence: 0.93
        }
      }
      : {}),
    execution_target: {
      type: "choice",
      choice: opts.executionTarget ?? "cloud_sandbox",
      probabilities: { [opts.executionTarget ?? "cloud_sandbox"]: 0.94 },
      confidence: 0.94
    },
    ...(opts.targetDevice !== undefined
      ? {
        target_device: {
          type: "choice",
          choice: opts.targetDevice,
          probabilities: { [opts.targetDevice]: 0.94 },
          confidence: 0.94
        }
      }
      : {}),
    needs_plan_first: {
      type: "noul",
      noul: opts.needsPlanFirst ?? (opts.action === "scope_first" ? 0.94 : 0.08),
      confidence: 0.92
    },
    multi_task_fanout: {
      type: "noul",
      noul: opts.multiTaskFanout ?? 0.05,
      confidence: 0.94
    },
    should_coalesce_existing: {
      type: "noul",
      noul: opts.shouldCoalesceExisting ?? (opts.action === "route_followup" ? 0.92 : 0.06),
      confidence: 0.91
    }
  },
  usage: {
    total_input_tokens: opts.inputTokens ?? 612,
    total_output_tokens: 0
  }
})

describe("Gemini Decision 1 Coordinator Intelligence", () => {
  it("builds valid batched google.decisions.v1beta payloads with dynamic target_thread and target_device bindings", () => {
    // 14 active threads + 1 resolved -> resolved filtered out and active capped at 12
    const manyThreads: Array<CoordinatorDecisionThreadContext> = [
      ...Array.from({ length: 14 }, (_, i) => ({
        conversationId: `thr_${i}`,
        title: `Task ${i}`,
        branchName: `oa/task-${i}`,
        triageState: i === 1 ? "waiting_on_user" : "working",
        triageSummary: `Working on task ${i}`,
        blockedQuestion: i === 1 ? "Confirm API version?" : null,
        openPrNumbers: i === 0 ? [99] : []
      })),
      {
        conversationId: "thr_done",
        title: "Resolved thread",
        branchName: "oa/done",
        triageState: "resolved",
        triageSummary: "Merged",
        blockedQuestion: null,
        openPrNumbers: []
      }
    ]

    const bindings = buildActiveThreadOptionBindings(manyThreads)
    assert.strictEqual(bindings.length, 12)
    assert.strictEqual(bindings[0]!.key, "thread_0")
    assert.strictEqual(bindings[11]!.key, "thread_11")
    assert.isFalse(bindings.some((b) => b.thread.conversationId === "thr_done"))

    const req = buildCoordinatorDecisionRequest({
      message: "less might be more here, try a simpler version",
      projectName: "OpenAgents Cloud",
      projectGoal: "Ship Projects v2",
      projectInstructions: "Use src/ui/ only",
      projectRepos: ["OpenAgentsInc/openagents", "OpenAgentsInc/openagents.com"],
      planBeforeStart: false,
      maxConcurrentThreads: 5,
      activeThreads: sampleThreads,
      openPrs: samplePrs,
      routinesCount: 2,
      connectedHosts: [makeMacHost(), makeLinuxGpuHost()],
      recentCoordinatorTurns: [
        { role: "user", text: "Spruce up hero" },
        { role: "assistant", text: "PR #58 opened on oa/hero-animation" }
      ]
    })

    assert.strictEqual(req["model"], GEMINI_DECISIONS_MODEL)
    const inputs = req["input"] as ReadonlyArray<{ type: string; text: string }>
    assert.strictEqual(inputs.length, 1)
    const payload = JSON.parse(inputs[0]!.text) as Record<string, unknown>
    assert.strictEqual(payload["message"], "less might be more here, try a simpler version")
    assert.strictEqual((payload["active_threads"] as unknown[]).length, 3)
    assert.strictEqual((payload["open_prs"] as unknown[]).length, 2)
    assert.strictEqual((payload["connected_computers"] as unknown[]).length, 2)
    assert.strictEqual((payload["recent_coordinator_turns"] as unknown[]).length, 2)

    const questions = req["questions"] as Record<string, Record<string, unknown>>
    assert.isDefined(questions["action"])
    assert.isDefined(questions["target_thread"])
    assert.isDefined(questions["execution_target"])
    assert.isDefined(questions["target_device"])
    assert.isDefined(questions["needs_plan_first"])
    assert.isDefined(questions["multi_task_fanout"])
    assert.isDefined(questions["should_coalesce_existing"])

    const actionCriteria = questions["action"]!["criteria"] as Record<string, string>
    assert.deepStrictEqual(Object.keys(actionCriteria).sort(), [
      "create_routine",
      "direct_reply",
      "merge_prs",
      "route_followup",
      "scope_first",
      "spawn_threads",
      "update_memory",
      "update_preferences"
    ])

    const threadCriteria = questions["target_thread"]!["criteria"] as Record<string, string>
    assert.isDefined(threadCriteria["none"])
    assert.include(threadCriteria["thread_0"]!, "Fix WorkOS auth redirect")
    assert.include(threadCriteria["thread_0"]!, "#42")
    assert.include(threadCriteria["thread_1"]!, "waiting_on_user")
    assert.include(threadCriteria["thread_1"]!, "exponential backoff")
    assert.include(threadCriteria["thread_2"]!, "oa/hero-animation")

    const deviceCriteria = questions["target_device"]!["criteria"] as Record<string, string>
    assert.isDefined(deviceCriteria["none"])
    assert.include(deviceCriteria["host_0"]!, "ChristohersMBP2.lan")
    assert.include(deviceCriteria["host_1"]!, "RTX 4080")

    // Enforce Google Decisions API <= 512 byte description rule across every choice criterion
    for (const q of Object.values(questions)) {
      if (q["type"] === "choice") {
        const crit = q["criteria"] as Record<string, string>
        for (const desc of Object.values(crit)) {
          assert.isAtMost(Buffer.byteLength(desc, "utf8"), 512)
        }
      }
    }

    // When there are 0 active threads or 0 online granted hosts, omit single-option choice questions
    const emptyReq = buildCoordinatorDecisionRequest({
      message: "Fix footer",
      projectName: "Minimal",
      activeThreads: [],
      openPrs: [],
      connectedHosts: [makeMacHost({ online: false })]
    })
    const emptyQuestions = emptyReq["questions"] as Record<string, unknown>
    assert.isUndefined(emptyQuestions["target_thread"])
    assert.isUndefined(emptyQuestions["target_device"])
  })

  it("parses all 8 actions and enforces follow-up, capacity-spillover, and explicit-placement guardrails", () => {
    const hosts = [makeMacHost(), makeLinuxGpuHost()]
    const baseCtx = {
      message: "test",
      activeThreads: sampleThreads,
      openPrs: samplePrs,
      projectRepos: ["OpenAgentsInc/openagents", "OpenAgentsInc/openagents.com"],
      connectedHosts: hosts
    }

    // 1. All 8 actions parse cleanly
    const allActions: ReadonlyArray<CoordinatorAction> = [
      "spawn_threads",
      "route_followup",
      "scope_first",
      "update_memory",
      "create_routine",
      "merge_prs",
      "update_preferences",
      "direct_reply"
    ]
    for (const act of allActions) {
      const parsed = parseCoordinatorDecisionResponse(
        makeDecisionJson({
          action: act,
          targetThread: act === "route_followup" ? "thread_2" : "none",
          executionTarget: act === "spawn_threads" ? "connected_device" : "cloud_sandbox",
          targetDevice: act === "spawn_threads" ? "host_0" : "none",
          multiTaskFanout: act === "spawn_threads" ? 0.91 : 0.04
        }),
        240,
        baseCtx
      )
      assert.isNotNull(parsed)
      assert.strictEqual(parsed!.action, act)
      assert.strictEqual(parsed!.source, "gemini-decision-1")
      assert.strictEqual(parsed!.inputTokens, 612)
      if (act === "route_followup") {
        assert.strictEqual(parsed!.targetThreadId, "thr_hero")
        assert.isTrue(parsed!.shouldCoalesceExisting)
      } else {
        assert.isNull(parsed!.targetThreadId)
      }
      if (act === "spawn_threads") {
        assert.strictEqual(parsed!.executionTarget, "desktop")
        assert.strictEqual(parsed!.targetHostId, "host_mac_mbp2")
        assert.strictEqual(parsed!.targetHostLabel, "ChristohersMBP2.lan")
        assert.isTrue(parsed!.multiTaskFanout)
      }
      if (act === "scope_first") {
        assert.isTrue(parsed!.needsPlanFirst)
      }
    }

    // 2. Guardrail: route_followup with target_thread="none" falls back to lexical match when possible
    const lexicalFallback = parseCoordinatorDecisionResponse(
      makeDecisionJson({ action: "route_followup", targetThread: "none" }),
      200,
      { ...baseCtx, message: "On #42 also preserve query params" }
    )
    assert.strictEqual(lexicalFallback!.action, "route_followup")
    assert.strictEqual(lexicalFallback!.targetThreadId, "thr_auth_fix")
    assert.include(lexicalFallback!.reason ?? "", "followup_lexical_fallback")

    // 3. Guardrail: route_followup with invalid key & no lexical match -> downgrades safely to direct_reply or spawn_threads
    const noTargetReply = parseCoordinatorDecisionResponse(
      makeDecisionJson({ action: "route_followup", targetThread: "thread_99" }),
      200,
      { ...baseCtx, message: "How is everything going today?", activeThreads: [sampleThreads[0]!] }
    )
    assert.strictEqual(noTargetReply!.action, "direct_reply")
    assert.isNull(noTargetReply!.targetThreadId)
    assert.include(noTargetReply!.reason ?? "", "followup_no_target_fallback_reply")

    const noTargetSpawn = parseCoordinatorDecisionResponse(
      makeDecisionJson({ action: "route_followup", targetThread: "none" }),
      200,
      { ...baseCtx, message: "Implement a brand new metrics exporter", activeThreads: [sampleThreads[0]!] }
    )
    assert.strictEqual(noTargetSpawn!.action, "spawn_threads")
    assert.isNull(noTargetSpawn!.targetThreadId)
    assert.include(noTargetSpawn!.reason ?? "", "followup_no_target_fallback_spawn")

    // 4. Guardrail: model picks saturated host -> spills to spare host
    const busyMac = makeMacHost({ activeRuns: 4, spareCapacity: 0 })
    const spilledHost = parseCoordinatorDecisionResponse(
      makeDecisionJson({
        action: "spawn_threads",
        executionTarget: "connected_device",
        targetDevice: "host_0"
      }),
      210,
      { ...baseCtx, connectedHosts: [busyMac, makeLinuxGpuHost()] }
    )
    assert.strictEqual(spilledHost!.executionTarget, "desktop")
    assert.strictEqual(spilledHost!.targetHostId, "host_coderos_4080")
    assert.include(spilledHost!.reason ?? "", "spilled_from_busy_host")

    // 5. Guardrail: ALL hosts saturated -> spills safely to cloud!
    const busyLinux = makeLinuxGpuHost({ activeRuns: 4, spareCapacity: 0 })
    const spilledCloud = parseCoordinatorDecisionResponse(
      makeDecisionJson({
        action: "spawn_threads",
        executionTarget: "connected_device",
        targetDevice: "host_0"
      }),
      215,
      { ...baseCtx, connectedHosts: [busyMac, busyLinux] }
    )
    assert.strictEqual(spilledCloud!.executionTarget, "cloud")
    assert.isNull(spilledCloud!.targetHostId)
    assert.strictEqual(spilledCloud!.reason, "no_connected_host_spare_capacity")

    // 6. Explicit placement overrides model placement
    const forceCloud = parseCoordinatorDecisionResponse(
      makeDecisionJson({
        action: "spawn_threads",
        executionTarget: "connected_device",
        targetDevice: "host_0"
      }),
      205,
      { ...baseCtx, explicitExecutionTarget: "cloud" }
    )
    assert.strictEqual(forceCloud!.executionTarget, "cloud")
    assert.isNull(forceCloud!.targetHostId)

    const forceHost = parseCoordinatorDecisionResponse(
      makeDecisionJson({
        action: "spawn_threads",
        executionTarget: "cloud_sandbox",
        targetDevice: "none"
      }),
      205,
      { ...baseCtx, explicitDesktopHostId: "host_coderos_4080" }
    )
    assert.strictEqual(forceHost!.executionTarget, "desktop")
    assert.strictEqual(forceHost!.targetHostId, "host_coderos_4080")
    assert.strictEqual(forceHost!.targetHostLabel, "coderos-4080")
  })

  it("handles missing API key, HTTP 500, and malformed JSON with accurate deterministic fallback heuristics", async () => {
    const base = {
      projectName: "OpenAgents Cloud",
      activeThreads: sampleThreads,
      openPrs: samplePrs
    }

    // Missing API key -> fallback handles all 8 actions deterministically
    const noKeyPref = await decideCoordinatorAction({
      ...base,
      message: "Switch project threads to high effort and max 4 concurrent",
      apiKey: ""
    })
    assert.strictEqual(noKeyPref.source, "fallback")
    assert.strictEqual(noKeyPref.reason, "no_api_key")
    assert.strictEqual(noKeyPref.action, "update_preferences")

    const noKeyMem = makeFallbackCoordinatorDecision(
      { ...base, message: "Remember we never use raw fetch in client code" },
      0,
      "no_api_key"
    )
    assert.strictEqual(noKeyMem.action, "update_memory")

    const noKeyRoutine = makeFallbackCoordinatorDecision(
      { ...base, message: "Every weekday morning audit failed CI runs" },
      0,
      "no_api_key"
    )
    assert.strictEqual(noKeyRoutine.action, "create_routine")

    const noKeyMerge = makeFallbackCoordinatorDecision(
      { ...base, message: "Ship PR #42 now" },
      0,
      "no_api_key"
    )
    assert.strictEqual(noKeyMerge.action, "merge_prs")

    const noKeyFollowup = makeFallbackCoordinatorDecision(
      { ...base, message: "Yes, use exponential backoff" },
      0,
      "no_api_key"
    )
    assert.strictEqual(noKeyFollowup.action, "route_followup")
    assert.strictEqual(noKeyFollowup.targetThreadId, "thr_billing")

    const noKeyScope = makeFallbackCoordinatorDecision(
      { ...base, message: "Let's rethink onboarding from first principles" },
      0,
      "no_api_key"
    )
    assert.strictEqual(noKeyScope.action, "scope_first")
    assert.isTrue(noKeyScope.needsPlanFirst)

    const noKeyMulti = makeFallbackCoordinatorDecision(
      { ...base, message: "1. Fix navbar\n2. Add telemetry tests" },
      0,
      "no_api_key"
    )
    assert.strictEqual(noKeyMulti.action, "spawn_threads")
    assert.isTrue(noKeyMulti.multiTaskFanout)

    const noKeyReply = makeFallbackCoordinatorDecision(
      { ...base, message: "What's the status of our open PRs?" },
      0,
      "no_api_key"
    )
    assert.strictEqual(noKeyReply.action, "direct_reply")

    // HTTP 500 -> graceful fallback
    const err500 = await decideCoordinatorAction({
      ...base,
      message: "Remember always write tests",
      apiKey: "test-key",
      fetchImpl: (async () => new Response("internal error", { status: 500 })) as typeof fetch
    })
    assert.strictEqual(err500.source, "fallback")
    assert.strictEqual(err500.reason, "http_500")
    assert.strictEqual(err500.action, "update_memory")

    // Malformed JSON -> graceful fallback
    const badJson = await decideCoordinatorAction({
      ...base,
      message: "Fix auth callback",
      apiKey: "test-key",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ answers: { action: { choice: "invalid_action" } } }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })) as typeof fetch
    })
    assert.strictEqual(badJson.source, "fallback")
    assert.strictEqual(badJson.reason, "malformed_response")
    assert.strictEqual(badJson.action, "spawn_threads")
  })

  it.effect(
    "integrates ProjectCoordinator.handleMessage with mocked gemini-decision-1 + live DesktopHostHub for semantic follow-up, scope_first, effort preferences, and capacity-aware placement",
    () =>
      Effect.gen(function*() {
        const seenPayloads: Array<Record<string, unknown>> = []
        const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            input?: Array<{ text?: string }>
          }
          const payload = JSON.parse(body.input?.[0]?.text ?? "{}") as Record<string, unknown>
          seenPayloads.push(payload)
          const msg = String(payload["message"] ?? "").toLowerCase()
          const threads = (payload["active_threads"] as Array<Record<string, unknown>>) ?? []
          const hosts = (payload["connected_computers"] as Array<Record<string, unknown>>) ?? []
          const heroOpt = threads.find((t) => String(t["title"]).toLowerCase().includes("hero"))
          const macOpt = hosts.find((h) => String(h["label"]).includes("MBP"))

          if (msg.includes("less might be more")) {
            return new Response(
              JSON.stringify(
                makeDecisionJson({
                  action: "route_followup",
                  targetThread: String(heroOpt?.["option_key"] ?? "thread_0")
                })
              ),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (msg.includes("rethink onboarding")) {
            return new Response(
              JSON.stringify(
                makeDecisionJson({
                  action: "scope_first",
                  needsPlanFirst: 0.96
                })
              ),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (msg.includes("high effort")) {
            return new Response(
              JSON.stringify(makeDecisionJson({ action: "update_preferences" })),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (msg.includes("ship pr #42")) {
            return new Response(
              JSON.stringify(makeDecisionJson({ action: "merge_prs" })),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response(
            JSON.stringify(
              makeDecisionJson({
                action: "spawn_threads",
                executionTarget: "connected_device",
                targetDevice: String(macOpt?.["option_key"] ?? "host_0")
              })
            ),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }) as typeof fetch

        const teamStore = TeamProjectStore.makeMemory()
        const wsStore = ProjectWorkspaceStore.makeMemory(teamStore)
        const desktopHub = DesktopHostHub.makeMemory()
        const eventStoreLayer = SessionEventStore.layerMemory

        const hubLayer = SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              eventStoreLayer,
              WorkerBackend.layerUnattached(),
              EnvironmentStore.layerMemory,
              Layer.succeed(DesktopHostHub, desktopHub)
            )
          )
        )

        yield* Effect.gen(function*() {
          const eventStore = yield* SessionEventStore
          const hub = yield* SessionHub
          const coordinator = ProjectCoordinator.make({
            workspaceStore: wsStore,
            teamProjectStore: teamStore,
            eventStore,
            hub,
            desktopHostHub: desktopHub,
            decisionOptions: {
              apiKey: "unit-test-coordinator-key",
              fetchImpl: mockFetch
            }
          })

          const acct = "acct_coord_decision"

          // Register a live connected MacBook with spare capacity and terminal grant
          const host = yield* desktopHub.registerHost(acct, {
            hostId: "host_mac_mbp2",
            label: "ChristohersMBP2.lan",
            hostname: "ChristohersMBP2.lan",
            platform: "darwin",
            arch: "arm64",
            workspaceRoots: ["/Users/christopherdavid/work/openagents.com"],
            capabilities: encodeDesktopHostTelemetry({
              cpus: 16,
              load1m: 1.2,
              memFreeGb: 36,
              memTotalGb: 64,
              activeRuns: 0,
              maxRuns: 4,
              tools: ["node", "git", "xcode"],
              localRepos: [
                {
                  slug: "OpenAgentsInc/openagents.com",
                  path: "/Users/christopherdavid/work/openagents.com"
                }
              ]
            })
          })
          yield* desktopHub.issueGrant(acct, host.id, {
            rights: ["observe", "operate", "terminal"],
            workspaceRoots: ["/Users/christopherdavid/work/openagents.com"],
            ttlSeconds: 3600
          })

          // Create project
          const project = yield* teamStore.upsertProject(acct, {
            name: "OpenAgents Web",
            goal: "Build intelligent Coordinator",
            repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
            maxConcurrentThreads: 5
          })

          // 1. Spawn a thread -> placed on live connected MacBook via gemini-decision-1!
          const spawned = yield* coordinator.handleMessage(acct, project.id, {
            text: "Redesign landing page hero animation with parallax"
          })
          assert.strictEqual(spawned.action, "spawned_threads")
          assert.strictEqual(spawned.spawnedThreadIds.length, 1)
          const heroThreadId = spawned.spawnedThreadIds[0]!

          const wsAfterSpawn = yield* wsStore.getWorkspace(acct, project.id)
          const heroThread = wsAfterSpawn!.threads.find((t) => t.conversationId === heroThreadId)!
          assert.strictEqual(heroThread.executionTarget, "desktop")
          assert.strictEqual(heroThread.desktopHostId, "host_mac_mbp2")

          // Verify connected_computers telemetry was sent to gemini-decision-1
          const firstPayload = seenPayloads[0]!
          const sentComputers = firstPayload["connected_computers"] as Array<Record<string, unknown>>
          assert.strictEqual(sentComputers.length, 1)
          assert.strictEqual(sentComputers[0]!["label"], "ChristohersMBP2.lan")
          assert.strictEqual(sentComputers[0]!["spare_capacity"], 4)

          // 2. Ambiguous natural follow-up ("less might be more here, try a simpler version") -> routed semantically to hero thread!
          const routed = yield* coordinator.handleMessage(acct, project.id, {
            text: "less might be more here, try a simpler version"
          })
          assert.strictEqual(routed.action, "routed_followup")
          assert.strictEqual(routed.routedThreadId, heroThreadId)

          // 3. Broad ambiguous request -> scope_first returns action="replied_coordinator" without spawning threads!
          const scoped = yield* coordinator.handleMessage(acct, project.id, {
            text: "Let's rethink onboarding across the whole app"
          })
          assert.strictEqual(scoped.action, "replied_coordinator")
          assert.strictEqual(scoped.spawnedThreadIds.length, 0)
          assert.include(scoped.summary.toLowerCase(), "scope")

          // 4. Effort + concurrency preference update -> patches both threadEffort and maxConcurrentThreads
          const pref = yield* coordinator.handleMessage(acct, project.id, {
            text: "Switch project threads to high effort and max 4 concurrent"
          })
          assert.strictEqual(pref.action, "updated_preferences")
          const projAfterPref = yield* teamStore.getProject(acct, project.id)
          assert.strictEqual(projAfterPref!.threadEffort, "high")
          assert.strictEqual(projAfterPref!.maxConcurrentThreads, 4)

          // 5. Ship PR #42 -> merges PR #42
          const pr = yield* wsStore.upsertPullRequest(acct, project.id, {
            conversationId: heroThreadId,
            repoSlug: "OpenAgentsInc/openagents.com",
            prNumber: 42,
            title: "Redesign landing page hero animation"
          })
          const merged = yield* coordinator.handleMessage(acct, project.id, {
            text: "Ship PR #42 now"
          })
          assert.strictEqual(merged.action, "merged_prs")
          assert.deepStrictEqual(merged.mergedPrIds, [pr.id])

          // 6. Fast deterministic pause + resume without calling gemini-decision-1
          const callsBeforePause = seenPayloads.length
          const paused = yield* coordinator.handleMessage(acct, project.id, {
            text: "Pause project"
          })
          assert.strictEqual(paused.action, "paused")
          const blocked = yield* coordinator.handleMessage(acct, project.id, {
            text: "Fix header spacing"
          })
          assert.strictEqual(blocked.action, "paused")
          const resumed = yield* coordinator.handleMessage(acct, project.id, {
            text: "Resume project"
          })
          assert.strictEqual(resumed.action, "updated_preferences")
          assert.strictEqual(seenPayloads.length, callsBeforePause)
        }).pipe(Effect.provide(hubLayer))
      })
  )
})
