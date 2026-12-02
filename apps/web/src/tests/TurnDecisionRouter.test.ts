import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { foldCloudEventsToSnapshot, type CloudChatEvent } from "@openagentsinc/shared/cloud-wire.ts"
import {
  encodeDesktopHostTelemetry,
  formatDesktopGpuSummary,
  matchHostLocalRepos,
  parseDesktopHostTelemetry
} from "@openagentsinc/shared/desktop-host.ts"
import {
  buildConnectedHostOptionBindings,
  buildSandboxBootDecisionRequest,
  parseSandboxBootDecisionResponse,
  type RoutingDesktopHostContext,
  type TurnExecutionRoute
} from "@openagentsinc/shared/sandbox-boot-decision.ts"
import { formatWorkspaceManifest } from "@openagentsinc/shared/workspace-manifest.ts"

const makeRouteDecisionJson = (opts: {
  readonly route: TurnExecutionRoute
  readonly targetDevice?: string
  readonly pCloud?: number
  readonly pDevice?: number
  readonly inputTokens?: number
}) => ({
  answers: {
    route: {
      type: "choice",
      choice: opts.route,
      probabilities: { [opts.route]: 0.94 },
      confidence: 0.94
    },
    needs_cloud_container: {
      type: "noul",
      noul:
        opts.pCloud ??
        (opts.route === "cloud_sandbox" || opts.route === "hybrid_cloud_and_device" ? 0.92 : 0.06),
      confidence: 0.92
    },
    can_use_connected_device: {
      type: "noul",
      noul:
        opts.pDevice ??
        (opts.route === "connected_device" || opts.route === "hybrid_cloud_and_device" ? 0.94 : 0.05),
      confidence: 0.94
    },
    ...(opts.targetDevice !== undefined
      ? {
        target_device: {
          type: "choice",
          choice: opts.targetDevice,
          probabilities: { [opts.targetDevice]: 0.95 },
          confidence: 0.95
        }
      }
      : {})
  },
  usage: {
    total_input_tokens: opts.inputTokens ?? 540,
    total_output_tokens: 0
  }
})

const makeCloudEvent = (
  eventId: number,
  sequence: number,
  kind: CloudChatEvent["kind"],
  overrides: Partial<CloudChatEvent> = {}
): CloudChatEvent => ({
  eventId,
  conversation: "conv-route",
  turn: "trn_00000000000000000000000000000002",
  sequence,
  kind,
  text: "",
  toolId: "",
  toolName: "",
  toolArgs: "",
  diff: "",
  failed: false,
  approvalStatus: "",
  compute: "sandbox",
  model: "google/gemini-4-neon",
  costMsat: 0,
  sourceDevice: "web",
  workspace: "/workspace",
  usage: null,
  stopReason: "",
  createdAtMs: 1_700_000_000_000 + sequence * 1000,
  ...overrides
})

const macHost: RoutingDesktopHostContext = {
  id: "host_mac_mbp2",
  label: "ChristohersMBP2.lan",
  hostname: "ChristohersMBP2.lan",
  platform: "darwin",
  arch: "arm64",
  online: true,
  hasTerminalGrant: true,
  workspaceRoots: ["/Users/christopherdavid/work/openagents", "/Users/christopherdavid/work/openagents.com"],
  localRepos: [
    { slug: "openagentsinc/openagents", path: "/Users/christopherdavid/work/openagents" },
    { slug: "openagentsinc/openagents.com", path: "/Users/christopherdavid/work/openagents.com" }
  ],
  activeRuns: 0,
  maxRuns: 4,
  spareCapacity: 4,
  cpus: 16,
  load1m: 1.8,
  memFreeGb: 32,
  memTotalGb: 64,
  gpu: "Apple Silicon Metal (64GB)",
  tools: ["node", "git", "xcode", "swift", "coax", "oa-worker"]
}

const linuxGpuHost: RoutingDesktopHostContext = {
  id: "host_coderos_4080",
  label: "coderos-4080",
  hostname: "coderos-4080",
  platform: "linux",
  arch: "x64",
  online: true,
  hasTerminalGrant: true,
  workspaceRoots: ["/home/christopherdavid/openagents", "/home/christopherdavid/work"],
  localRepos: [
    { slug: "openagentsinc/openagents", path: "/home/christopherdavid/openagents" },
    { slug: "tinygrad/tinygrad", path: "/home/christopherdavid/work/tinygrad" }
  ],
  activeRuns: 0,
  maxRuns: 4,
  spareCapacity: 4,
  cpus: 16,
  load1m: 0.4,
  memFreeGb: 48,
  memTotalGb: 64,
  gpu: "NVIDIA GeForce RTX 4080 (16GB, 0% util)",
  tools: ["node", "git", "cuda", "coax"]
}

describe("Capacity-Aware Turn Decision Router (#14169)", () => {
  it("encodes and parses structured desktop host telemetry and discovers local git repos", async () => {
    const caps = encodeDesktopHostTelemetry({
      cpus: 16,
      load1m: 1.45,
      memFreeGb: 44.2,
      memTotalGb: 64.0,
      activeRuns: 1,
      maxRuns: 4,
      gpu: { name: "NVIDIA GeForce RTX 4080", vramGb: 16, utilPct: 12 },
      tools: ["cuda", "coax", "git", "node"],
      localRepos: [
        { slug: "OpenAgentsInc/openagents", path: "/home/chris/openagents" }
      ]
    })
    assert.include(caps, "terminal")
    const parsed = parseDesktopHostTelemetry(caps)
    assert.isTrue(parsed.hasTelemetry)
    assert.strictEqual(parsed.cpus, 16)
    assert.strictEqual(parsed.load1m, 1.5)
    assert.strictEqual(parsed.memFreeGb, 44.2)
    assert.strictEqual(parsed.memTotalGb, 64)
    assert.strictEqual(parsed.activeRuns, 1)
    assert.strictEqual(parsed.maxRuns, 4)
    assert.strictEqual(parsed.spareCapacity, 3)
    assert.strictEqual(
      formatDesktopGpuSummary(parsed.gpu),
      "NVIDIA GeForce RTX 4080 (16GB, 12% util)"
    )
    assert.deepStrictEqual(parsed.tools, ["cuda", "coax", "git", "node"])
    assert.deepStrictEqual(parsed.localRepos, [
      { slug: "openagentsinc/openagents", path: "/home/chris/openagents" }
    ])

    // Legacy host without structured telemetry defaults cleanly
    const legacy = parseDesktopHostTelemetry(["terminal"])
    assert.isFalse(legacy.hasTelemetry)
    assert.strictEqual(legacy.activeRuns, 0)
    assert.strictEqual(legacy.maxRuns, 2)
    assert.strictEqual(legacy.spareCapacity, 2)

    const fallbackMatched = matchHostLocalRepos(
      legacy,
      ["/Users/chris/work/openagents"],
      ["OpenAgentsInc/openagents"]
    )
    assert.deepStrictEqual(fallbackMatched, [
      { slug: "openagentsinc/openagents", path: "/Users/chris/work/openagents" }
    ])

    // Live bridge repo discovery strictly inside admitted roots
    // @ts-expect-error ESM script module outside src/
    const bridgeMod = await import("../../scripts/desktop-host-bridge.mjs")
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "oa-repo-disc-"))
    try {
      const repoDir = path.join(tmpRoot, "openagents")
      await fs.mkdir(path.join(repoDir, ".git"), { recursive: true })
      await fs.writeFile(
        path.join(repoDir, ".git", "config"),
        '[remote "origin"]\n\turl = git@github.com:OpenAgentsInc/openagents.git\n',
        "utf8"
      )
      const discovered = bridgeMod.discoverLocalRepos([tmpRoot]) as Array<{
        slug: string
        path: string
      }>
      assert.deepStrictEqual(discovered, [
        { slug: "openagentsinc/openagents", path: repoDir }
      ])
      const collector = bridgeMod.createHostTelemetryCollector([tmpRoot], 4) as (
        activeRuns: number
      ) => Array<string>
      const collectedCaps = collector(2)
      const parsedCollected = parseDesktopHostTelemetry(collectedCaps)
      assert.isTrue(parsedCollected.hasTelemetry)
      assert.strictEqual(parsedCollected.activeRuns, 2)
      assert.strictEqual(parsedCollected.maxRuns, 4)
      assert.strictEqual(parsedCollected.spareCapacity, 2)
      assert.isTrue(
        parsedCollected.localRepos.some((r) => r.slug === "openagentsinc/openagents")
      )
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it("feeds live hosts, spare capacity, and active runs into gemini-decision-1 and enforces capacity guardrails", () => {
    const hosts = [macHost, linuxGpuHost]
    const bindings = buildConnectedHostOptionBindings(hosts)
    assert.strictEqual(bindings.length, 2)
    assert.strictEqual(bindings[0]!.key, "host_0")
    assert.strictEqual(bindings[1]!.key, "host_1")

    const req = buildSandboxBootDecisionRequest({
      message: "Run a tinygrad CUDA benchmark on my 4080",
      environmentId: "default-fullstack",
      environmentName: "OpenAgents Fullstack",
      environmentRepos: ["OpenAgentsInc/openagents", "OpenAgentsInc/openagents.com"],
      hasSetupCommand: false,
      sessionSandboxWarm: false,
      connectedHosts: hosts,
      activeRuns: {
        totalActive: 1,
        cloudSandboxActive: 0,
        cloudSandboxLimit: 8,
        delegatedByHost: { host_mac_mbp2: 1 },
        runs: [
          {
            sessionId: "sess-abc12345",
            title: "Build iOS TestFlight",
            route: "connected_device",
            targetHostLabel: "ChristohersMBP2.lan",
            ageSeconds: 42
          }
        ]
      }
    })

    const payload = JSON.parse(
      ((req["input"] as ReadonlyArray<{ text: string }>)[0]!).text
    ) as Record<string, unknown>
    assert.isArray(payload["connected_computers"])
    assert.strictEqual((payload["connected_computers"] as unknown[]).length, 2)
    const activeRunsPayload = payload["active_runs"] as Record<string, unknown>
    assert.strictEqual(activeRunsPayload["total_active"], 1)
    assert.strictEqual(activeRunsPayload["cloud_sandbox_limit"], 8)

    const questions = req["questions"] as Record<string, Record<string, unknown>>
    assert.isDefined(questions["route"])
    assert.isDefined(questions["target_device"])
    const targetCriteria = questions["target_device"]!["criteria"] as Record<string, string>
    assert.isDefined(targetCriteria["none"])
    assert.include(targetCriteria["host_0"]!, "ChristohersMBP2.lan")
    assert.include(targetCriteria["host_1"]!, "RTX 4080")
    // Enforce Google Decisions API <= 512 byte option description rule
    for (const desc of Object.values(targetCriteria)) {
      assert.isAtMost(Buffer.byteLength(desc, "utf8"), 512)
    }

    // 1. Model picks connected_device -> coderos-4080 -> bootSandbox=false!
    const gpuRoute = parseSandboxBootDecisionResponse(
      makeRouteDecisionJson({ route: "connected_device", targetDevice: "host_1" }),
      245,
      { connectedHosts: hosts, environmentRepos: ["OpenAgentsInc/openagents"] }
    )
    assert.isNotNull(gpuRoute)
    assert.strictEqual(gpuRoute!.route, "connected_device")
    assert.strictEqual(gpuRoute!.bootSandbox, false)
    assert.strictEqual(gpuRoute!.loadDesktopHosts, true)
    assert.strictEqual(gpuRoute!.targetHostId, "host_coderos_4080")
    assert.strictEqual(gpuRoute!.targetHostLabel, "coderos-4080")

    // 2. Guardrail: if model picks a saturated host (spareCapacity === 0), spill to the spare host!
    const busyMac: RoutingDesktopHostContext = { ...macHost, activeRuns: 4, spareCapacity: 0 }
    const spilled = parseSandboxBootDecisionResponse(
      makeRouteDecisionJson({ route: "connected_device", targetDevice: "host_0" }),
      210,
      { connectedHosts: [busyMac, linuxGpuHost], environmentRepos: ["OpenAgentsInc/openagents"] }
    )
    assert.isNotNull(spilled)
    assert.strictEqual(spilled!.route, "connected_device")
    assert.strictEqual(spilled!.bootSandbox, false)
    assert.strictEqual(spilled!.targetHostId, "host_coderos_4080")
    assert.include(spilled!.reason ?? "", "spilled_from_busy_host")

    // 3. Guardrail: if ALL connected hosts are saturated, downgrade safely to cloud_sandbox!
    const busyLinux: RoutingDesktopHostContext = { ...linuxGpuHost, activeRuns: 4, spareCapacity: 0 }
    const fallbackCloud = parseSandboxBootDecisionResponse(
      makeRouteDecisionJson({ route: "connected_device", targetDevice: "host_0" }),
      215,
      { connectedHosts: [busyMac, busyLinux], environmentRepos: ["OpenAgentsInc/openagents"] }
    )
    assert.isNotNull(fallbackCloud)
    assert.strictEqual(fallbackCloud!.route, "cloud_sandbox")
    assert.strictEqual(fallbackCloud!.bootSandbox, true)
    assert.strictEqual(fallbackCloud!.targetHostId, null)
    assert.strictEqual(fallbackCloud!.reason, "no_connected_host_spare_capacity")

    // 3b. Guardrail: uncertain simple_chat in a repo-backed project upgrades to spare connected device or cloud_sandbox!
    const uncertainChatWithSpare = parseSandboxBootDecisionResponse(
      makeRouteDecisionJson({
        route: "simple_chat",
        targetDevice: "none",
        pCloud: 0.2,
        pDevice: 0.35
      }),
      180,
      { connectedHosts: [busyMac, linuxGpuHost], environmentRepos: ["OpenAgentsInc/openagents"] }
    )
    assert.isNotNull(uncertainChatWithSpare)
    assert.strictEqual(uncertainChatWithSpare!.route, "connected_device")
    assert.strictEqual(uncertainChatWithSpare!.targetHostId, "host_coderos_4080")
    assert.strictEqual(uncertainChatWithSpare!.reason, "upgraded_uncertain_simple_chat_to_device")

    const uncertainChatOffline = parseSandboxBootDecisionResponse(
      makeRouteDecisionJson({
        route: "simple_chat",
        targetDevice: "none",
        pCloud: 0.35,
        pDevice: 0.05
      }),
      180,
      { connectedHosts: [busyMac, busyLinux], environmentRepos: ["OpenAgentsInc/openagents"] }
    )
    assert.isNotNull(uncertainChatOffline)
    assert.strictEqual(uncertainChatOffline!.route, "cloud_sandbox")
    assert.strictEqual(uncertainChatOffline!.bootSandbox, true)
    assert.strictEqual(uncertainChatOffline!.reason, "upgraded_uncertain_simple_chat_to_sandbox")

    // High-confidence simple_chat stays simple_chat (0s startup for greetings/trivia)
    const confidentChat = parseSandboxBootDecisionResponse(
      makeRouteDecisionJson({
        route: "simple_chat",
        targetDevice: "none",
        pCloud: 0.02,
        pDevice: 0.01
      }),
      150,
      { connectedHosts: [macHost, linuxGpuHost], environmentRepos: ["OpenAgentsInc/openagents"] }
    )
    assert.isNotNull(confidentChat)
    assert.strictEqual(confidentChat!.route, "simple_chat")
    assert.strictEqual(confidentChat!.bootSandbox, false)

    // 4. Connected Device Execution Mode manifest & truthful cloud-wire phase folding
    const deviceManifest = formatWorkspaceManifest(
      "/workspace/s-dev",
      [],
      [
        {
          id: linuxGpuHost.id,
          label: linuxGpuHost.label,
          hostname: linuxGpuHost.hostname,
          platform: linuxGpuHost.platform,
          arch: linuxGpuHost.arch,
          online: true,
          workspaceRoots: linuxGpuHost.workspaceRoots,
          capabilities: encodeDesktopHostTelemetry({
            cpus: 16,
            load1m: 0.4,
            memFreeGb: 48,
            memTotalGb: 64,
            activeRuns: 0,
            maxRuns: 4,
            gpu: { name: "NVIDIA GeForce RTX 4080", vramGb: 16, utilPct: 0 },
            localRepos: [{ slug: "openagentsinc/openagents", path: "/home/christopherdavid/openagents" }]
          })
        }
      ],
      {
        deferredRepos: ["OpenAgentsInc/openagents"],
        executionRoute: "connected_device",
        targetHostId: linuxGpuHost.id,
        targetHostLabel: linuxGpuHost.label
      }
    )
    assert.include(deviceManifest, "Connected Computer Execution Mode (coderos-4080)")
    assert.include(deviceManifest, "oa-desktop exec --host coderos-4080 --cwd /home/christopherdavid/openagents")
    assert.include(deviceManifest, "NVIDIA GeForce RTX 4080")

    const foldedDev = foldCloudEventsToSnapshot("conv-dev", null, [
      makeCloudEvent(1, 1, "user_message", {
        text: "Run GPU test",
        stopReason: "route:connected_device:coderos-4080"
      }),
      makeCloudEvent(2, 2, "started", { text: "Run GPU test", stopReason: "" })
    ])
    assert.strictEqual(foldedDev.phase, "Delegating to coderos-4080…")
  })

  it.effect("SessionHub feeds live DesktopHostHub hosts + activeRuns into gemini-decision-1 and dispatches zero-clone connected-device turns", () =>
    Effect.gen(function*() {
      const dispatched: Array<{
        readonly sessionId: string
        readonly task: string
        readonly bootSandbox?: boolean | undefined
        readonly executionRoute?: TurnExecutionRoute | undefined
        readonly targetHostId?: string | null | undefined
        readonly targetHostLabel?: string | null | undefined
      }> = []
      const seenDecisionPayloads: Array<Record<string, unknown>> = []

      const origKey = process.env["OA_GEMINI_DECISIONS_KEY"]
      const origFetch = globalThis.fetch
      process.env["OA_GEMINI_DECISIONS_KEY"] = "unit-test-routing-key"
      globalThis.fetch = (async (input, init) => {
        const url = typeof input === "string" ? input : input.toString()
        if (url.includes("/v1beta/decisions")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            input?: Array<{ text?: string }>
          }
          const inner = JSON.parse(body.input?.[0]?.text ?? "{}") as Record<string, unknown>
          seenDecisionPayloads.push(inner)
          const msg = String(inner["message"] ?? "").toLowerCase()
          const computers = (inner["connected_computers"] as Array<Record<string, unknown>>) ?? []
          const macOpt = computers.find((c) => String(c["label"]).includes("MBP"))
          const linuxOpt = computers.find((c) => String(c["label"]).includes("coderos"))
          if (msg.includes("cuda") || msg.includes("4080")) {
            return new Response(
              JSON.stringify(
                makeRouteDecisionJson({
                  route: "connected_device",
                  targetDevice: String(linuxOpt?.["option_key"] ?? "host_0")
                })
              ),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (msg.includes("xcode") || msg.includes("testflight")) {
            return new Response(
              JSON.stringify(
                makeRouteDecisionJson({
                  route: "connected_device",
                  targetDevice: String(macOpt?.["option_key"] ?? "host_0")
                })
              ),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (msg.includes("fresh cloud container")) {
            return new Response(
              JSON.stringify(
                makeRouteDecisionJson({
                  route: "cloud_sandbox",
                  targetDevice: "none"
                })
              ),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response(
            JSON.stringify(makeRouteDecisionJson({ route: "simple_chat", targetDevice: "none" })),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return origFetch(input, init)
      }) as typeof fetch

      try {
        const fakeBackend = Layer.succeed(
          WorkerBackend,
          WorkerBackend.of({
            mode: "remote_sandbox",
            health: () =>
              Effect.succeed({
                mode: "remote_sandbox" as const,
                controlPlaneOk: true,
                worker: { binary: "remote", source: "test", ready: true, label: "Test Bridge" }
              }),
            direct: {
              sendTask: (sessionId, req) =>
                Effect.sync(() => {
                  dispatched.push({
                    sessionId,
                    task: req.task,
                    bootSandbox: req.bootSandbox,
                    executionRoute: req.executionRoute,
                    targetHostId: req.targetHostId,
                    targetHostLabel: req.targetHostLabel
                  })
                }),
              sendAnswer: () => Effect.void,
              sendSteer: () => Effect.void,
              sendStop: () => Effect.void
            },
            attach: (opts) =>
              Effect.succeed({
                mode: "remote_sandbox" as const,
                pid: null,
                sandboxId: `sbx_${opts.sessionId}`,
                persistEvents: false,
                bridgePersists: true,
                sendTask: (req) =>
                  Effect.sync(() => {
                    dispatched.push({
                      sessionId: opts.sessionId,
                      task: req.task,
                      bootSandbox: req.bootSandbox,
                      executionRoute: req.executionRoute,
                      targetHostId: req.targetHostId,
                      targetHostLabel: req.targetHostLabel
                    })
                  }),
                sendAnswer: () => Effect.void,
                sendSteer: () => Effect.void,
                sendStop: () => Effect.void
              })
          })
        )

        const baseLayer = Layer.mergeAll(
          SessionEventStore.layerMemory,
          EnvironmentStore.layerMemory,
          DesktopHostHub.layerMemory,
          fakeBackend
        )
        const testLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))

        yield* Effect.gen(function*() {
          const hub = yield* SessionHub
          const desktopHub = yield* DesktopHostHub
          const accountId = "acct-routing-test"
          const ctx = { accountId, accountKind: "person" as const }

          // Register MacBook Pro + NixOS RTX 4080 with live telemetry and terminal grants
          yield* desktopHub.registerHost(accountId, {
            hostId: "host_mac_mbp2",
            label: "ChristohersMBP2.lan",
            hostname: "ChristohersMBP2.lan",
            platform: "darwin",
            arch: "arm64",
            workspaceRoots: ["/Users/christopherdavid/work/openagents"],
            capabilities: [
              ...encodeDesktopHostTelemetry({
                cpus: 16,
                load1m: 1.2,
                memFreeGb: 30,
                memTotalGb: 64,
                activeRuns: 0,
                maxRuns: 4,
                gpu: { name: "Apple Silicon Metal", vramGb: 64 },
                tools: ["xcode", "swift", "coax"],
                localRepos: [
                  { slug: "OpenAgentsInc/openagents", path: "/Users/christopherdavid/work/openagents" }
                ]
              })
            ]
          })
          yield* desktopHub.issueGrant(accountId, "host_mac_mbp2", {
            rights: ["terminal"],
            workspaceRoots: ["/Users/christopherdavid/work/openagents"]
          })

          yield* desktopHub.registerHost(accountId, {
            hostId: "host_coderos_4080",
            label: "coderos-4080",
            hostname: "coderos-4080",
            platform: "linux",
            arch: "x64",
            workspaceRoots: ["/home/christopherdavid/openagents"],
            capabilities: [
              ...encodeDesktopHostTelemetry({
                cpus: 16,
                load1m: 0.3,
                memFreeGb: 48,
                memTotalGb: 64,
                activeRuns: 0,
                maxRuns: 4,
                gpu: { name: "NVIDIA GeForce RTX 4080", vramGb: 16, utilPct: 0 },
                tools: ["cuda", "coax"],
                localRepos: [
                  { slug: "OpenAgentsInc/openagents", path: "/home/christopherdavid/openagents" }
                ]
              })
            ]
          })
          yield* desktopHub.issueGrant(accountId, "host_coderos_4080", {
            rights: ["terminal"],
            workspaceRoots: ["/home/christopherdavid/openagents"]
          })

          // Turn 1: iOS/Xcode task -> delegates to MacBook with bootSandbox=false
          const snapMac = yield* hub.startTurn(
            "sess-ios",
            {
              task: "Build openagents-ios with Xcode and deploy TestFlight",
              repos: [{ slug: "OpenAgentsInc/openagents", ref: "main" }]
            },
            ctx
          )
          assert.strictEqual(snapMac.phase, "Delegating to ChristohersMBP2.lan…")
          assert.strictEqual(dispatched[0]!.bootSandbox, false)
          assert.strictEqual(dispatched[0]!.executionRoute, "connected_device")
          assert.strictEqual(dispatched[0]!.targetHostId, "host_mac_mbp2")

          // Turn 2 (concurrent while Turn 1 is still active!): CUDA 4080 task ->
          // verifies activeRuns sees Turn 1 on MacBook, and delegates to coderos-4080 with bootSandbox=false!
          const snapGpu = yield* hub.startTurn(
            "sess-gpu",
            {
              task: "Run CUDA GEMM benchmark on my 4080",
              repos: [{ slug: "OpenAgentsInc/openagents", ref: "main" }]
            },
            ctx
          )
          assert.strictEqual(snapGpu.phase, "Delegating to coderos-4080…")
          assert.strictEqual(dispatched[1]!.bootSandbox, false)
          assert.strictEqual(dispatched[1]!.executionRoute, "connected_device")
          assert.strictEqual(dispatched[1]!.targetHostId, "host_coderos_4080")

          // Verify decision #2 received Turn 1's active run & updated Mac spare capacity (3/4)!
          const secondPayload = seenDecisionPayloads[1]!
          const activeRunsObj = secondPayload["active_runs"] as Record<string, unknown>
          assert.strictEqual(activeRunsObj["total_active"], 1)
          const computers2 = secondPayload["connected_computers"] as Array<Record<string, unknown>>
          const macInPayload2 = computers2.find((c) => c["label"] === "ChristohersMBP2.lan")
          assert.strictEqual(macInPayload2?.["active_runs"], 1)
          assert.strictEqual(macInPayload2?.["spare_capacity"], 3)

          // Turn 3: Explicit fresh cloud container request -> bootSandbox=true
          const snapCloud = yield* hub.startTurn(
            "sess-cloud",
            {
              task: "Spin up a fresh cloud container to test a clean build",
              repos: [{ slug: "OpenAgentsInc/openagents", ref: "main" }]
            },
            ctx
          )
          assert.strictEqual(snapCloud.phase, "Starting sandbox…")
          assert.strictEqual(dispatched[2]!.bootSandbox, true)
          assert.strictEqual(dispatched[2]!.executionRoute, "cloud_sandbox")
        }).pipe(Effect.provide(testLayer))
      } finally {
        globalThis.fetch = origFetch
        if (origKey === undefined) delete process.env["OA_GEMINI_DECISIONS_KEY"]
        else process.env["OA_GEMINI_DECISIONS_KEY"] = origKey
      }
    }))

  it("stages all bridge-server.ts shared imports cleanly in Dockerfile.sandbox with zero external deps", async () => {
    const { execFileSync } = await import("node:child_process")
    const dockerfile = await fs.readFile(path.resolve("Dockerfile.sandbox"), "utf8")
    const deployPath = path.resolve("scripts/deploy-sandbox-bridge.sh")
    let deploySh: string | null = null
    try {
      deploySh = await fs.readFile(deployPath, "utf8")
    } catch {
      deploySh = null
    }
    const requiredShared = [
      "desktop-host-telemetry.ts",
      "sandbox-boot-decision.ts",
      "side-effect-outbox.ts",
      "turn-recovery.ts",
      "wire-encode.ts",
      "workspace-manifest.ts"
    ]
    const copiesSharedPkg =
      dockerfile.includes("COPY packages/shared/ ./packages/shared/") &&
      dockerfile.includes("ln -s /opt/openagents-bridge/packages/shared ./node_modules/@openagentsinc/shared")
    assert.isTrue(copiesSharedPkg, "Dockerfile.sandbox must COPY packages/shared/ and symlink node_modules/@openagentsinc/shared")
    for (const fileName of requiredShared) {
      if (deploySh !== null) {
        assert.include(deploySh, "packages/shared", `deploy-sandbox-bridge.sh must stage packages/shared for ${fileName}`)
      }
    }

    // Isolate only the copied @openagentsinc/shared files in /tmp (zero effect deps) and verify
    // Node 24 --experimental-strip-types resolves the workspace symlink outside node_modules.
    const tmpStage = await fs.mkdtemp(path.join(os.tmpdir(), "oa-bridge-iso-"))
    try {
      const pkgDst = path.join(tmpStage, "packages/shared")
      await fs.mkdir(path.join(pkgDst, "src"), { recursive: true })
      await fs.mkdir(path.join(tmpStage, "node_modules/@openagentsinc"), { recursive: true })
      await fs.symlink(pkgDst, path.join(tmpStage, "node_modules/@openagentsinc/shared"))
      await fs.writeFile(
        path.join(tmpStage, "package.json"),
        JSON.stringify({ type: "module" }),
        "utf8"
      )
      await fs.copyFile(path.resolve("../../packages/shared/package.json"), path.join(pkgDst, "package.json"))
      for (const fileName of requiredShared) {
        await fs.copyFile(
          path.resolve("../../packages/shared/src", fileName),
          path.join(pkgDst, "src", fileName)
        )
      }
      execFileSync(
        process.execPath,
        [
          "--experimental-strip-types",
          "-e",
          'Promise.all([import("@openagentsinc/shared/desktop-host-telemetry.ts"), import("@openagentsinc/shared/sandbox-boot-decision.ts"), import("@openagentsinc/shared/side-effect-outbox.ts"), import("@openagentsinc/shared/turn-recovery.ts"), import("@openagentsinc/shared/wire-encode.ts"), import("@openagentsinc/shared/workspace-manifest.ts")]).then((mods) => { if (mods.length !== 6) process.exit(1); })'
        ],
        { cwd: tmpStage, stdio: "pipe" }
      )
    } finally {
      await fs.rm(tmpStage, { recursive: true, force: true })
    }
  })
})
