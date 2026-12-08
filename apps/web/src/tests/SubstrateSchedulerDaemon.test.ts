import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Layer, PubSub } from "effect"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import {
  admitSchedulerLeaderLease,
  computeSchedulerNextDelayMs,
  evaluateSchedulerCircuitBreaker,
  nextSchedulerFencingEpoch
} from "@openagentsinc/shared/substrate-scheduler.ts"
import {
  type ActionCallerContext,
  ActionInvokeService,
  makeActionInvokeServiceImpl
} from "../server/ActionInvokeService.ts"
import {
  AutonomousSubstrateService,
  makeAutonomousSubstrateServiceImpl
} from "../server/AutonomousSubstrateService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import {
  DogfoodSystemsService,
  makeDogfoodSystemsServiceImpl
} from "../server/DogfoodSystemsService.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import {
  makeSubstrateSchedulerDaemon,
  SubstrateSchedulerDaemon
} from "../server/SubstrateSchedulerDaemon.ts"
import { makeWorkloadGovernanceServiceImpl } from "../server/WorkloadGovernanceService.ts"
import { makeWorkspaceDatabaseServiceImpl } from "../server/WorkspaceDatabaseService.ts"
import {
  makeWorkspaceFunctionServiceImpl,
  WorkspaceFunctionService
} from "../server/WorkspaceFunctionService.ts"
import { makeWorkspaceKnowledgeAndTelemetryServiceImpl } from "../server/WorkspaceKnowledgeAndTelemetryService.ts"
import {
  makeWorkspaceMachineServiceImpl,
  WorkspaceMachineService
} from "../server/WorkspaceMachineService.ts"
import { makeWorkspaceWebsiteServiceImpl } from "../server/WorkspaceWebsiteService.ts"
import type { SlackInboundThreadEvent } from "../server/slack/SlackEventProcessor.ts"

const adminCaller: ActionCallerContext = {
  accountId: "acct_sched_owner",
  kind: "service_account",
  label: "scheduler-test-owner",
  sessionId: "ses_sched_owner",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
}

const makeSubstrateStack = (opts?: {
  readonly dbPath?: string | undefined
  readonly holderId?: string | undefined
}) => {
  const persistence = opts?.dbPath
    ? makeSqliteSubstratePersistence({ dbPath: opts.dbPath })
    : undefined
  const actionInvoke = makeActionInvokeServiceImpl({ persistence })
  const governance = makeWorkloadGovernanceServiceImpl({ actionInvoke, persistence })
  const autonomousSubstrate = makeAutonomousSubstrateServiceImpl({ actionInvoke, persistence })
  const databaseSvc = makeWorkspaceDatabaseServiceImpl({ actionInvoke, persistence })
  const workspaceFunctions = makeWorkspaceFunctionServiceImpl({
    actionInvoke,
    workloadGovernance: governance,
    autonomousSubstrate,
    persistence
  })
  const workspaceMachines = makeWorkspaceMachineServiceImpl({ actionInvoke, persistence })
  const websiteSvc = makeWorkspaceWebsiteServiceImpl({
    actionInvoke,
    machineService: workspaceMachines,
    persistence
  })
  const knowledgeSvc = makeWorkspaceKnowledgeAndTelemetryServiceImpl({
    actionInvoke,
    persistence
  })
  const dogfoodSystems = makeDogfoodSystemsServiceImpl({
    actionInvoke,
    autonomousSubstrate,
    persistence
  })

  return {
    persistence,
    actionInvoke,
    governance,
    autonomousSubstrate,
    databaseSvc,
    workspaceFunctions,
    workspaceMachines,
    websiteSvc,
    knowledgeSvc,
    dogfoodSystems,
    holderId: opts?.holderId ?? "node_a"
  }
}

describe("SubstrateSchedulerDaemon (#14557)", () => {
  it("matches #authority leader lease, backoff/jitter, and USD spend-cutoff circuit breaker policy", () => {
    expect(
      admitSchedulerLeaderLease({
        hasExisting: false,
        sameHolder: false,
        existingExpiresAtMs: 0,
        nowMs: 1_000,
        ttlMs: 15_000,
        currentEpoch: 0
      })
    ).toBe("acquire_new")
    expect(nextSchedulerFencingEpoch("acquire_new", 0)).toBe(1)
    expect(
      admitSchedulerLeaderLease({
        hasExisting: true,
        sameHolder: false,
        existingExpiresAtMs: 20_000,
        nowMs: 19_999,
        ttlMs: 15_000,
        currentEpoch: 1
      })
    ).toBe("held_by_other")
    expect(
      admitSchedulerLeaderLease({
        hasExisting: true,
        sameHolder: false,
        existingExpiresAtMs: 20_000,
        nowMs: 20_000,
        ttlMs: 15_000,
        currentEpoch: 1
      })
    ).toBe("failover_expired")
    expect(nextSchedulerFencingEpoch("failover_expired", 1)).toBe(2)

    expect(
      computeSchedulerNextDelayMs({
        baseMs: 10_000,
        maxMs: 60_000,
        consecutiveFailures: 2,
        jitterBps: 2_500,
        jitterSeedPct: 50
      })
    ).toBe(45_000)

    expect(
      evaluateSchedulerCircuitBreaker({
        holdsLease: false,
        cutoffDecision: "ok",
        consecutiveFailures: 0,
        maxConsecutiveFailures: 3
      })
    ).toBe("halt_no_lease")
    expect(
      evaluateSchedulerCircuitBreaker({
        holdsLease: true,
        cutoffDecision: "cutoff_tag_spend_cap",
        consecutiveFailures: 0,
        maxConsecutiveFailures: 3
      })
    ).toBe("halt_cutoff")
    expect(
      evaluateSchedulerCircuitBreaker({
        holdsLease: true,
        cutoffDecision: "soft_tier_85_conserve",
        consecutiveFailures: 0,
        maxConsecutiveFailures: 3
      })
    ).toBe("conserve_double")
  })

  it("drives due RRULE schedules via TestClock scoped fiber loop and respects USD spend cutoffs", async () => {
    const stack = makeSubstrateStack()
    const daemonLayer = SubstrateSchedulerDaemon.makeLayer({
      enabled: true,
      tickIntervalMs: 5_000,
      maxBackoffMs: 60_000,
      leaseTtlMs: 30_000,
      jitterBps: 0,
      maxConsecutiveFailures: 3,
      holderId: "testclock_leader",
      leaseKey: "substrate:testclock",
      fleetProbeEnabled: false,
      slackSupportBridgeEnabled: false
    }).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          Layer.succeed(ActionInvokeService, stack.actionInvoke),
          Layer.succeed(AutonomousSubstrateService, stack.autonomousSubstrate),
          Layer.succeed(WorkspaceFunctionService, stack.workspaceFunctions),
          Layer.succeed(WorkspaceMachineService, stack.workspaceMachines),
          Layer.succeed(DogfoodSystemsService, stack.dogfoodSystems)
        )
      )
    )

    const program = Effect.scoped(
      Effect.gen(function*() {
        const daemon = yield* SubstrateSchedulerDaemon

        // Create a 1-minute RRULE schedule at TestClock time 0
        const created = yield* stack.actionInvoke.invoke({
          caller: adminCaller,
          request: {
            action: "openagents.schedule.create",
            scope: "project",
            scope_id: "proj_tc",
            input: {
              name: "every-minute-sync",
              rrule: "FREQ=MINUTELY;INTERVAL=1",
              timezone: "UTC"
            },
            options: { version: 1 }
          }
        })
        const scheduleId = String((created.result as any).schedule.schedule_id)

        // Start scoped background fiber loop
        yield* daemon.startBackgroundLoop()

        // First tick at t=0 acquires lease, schedule is not due yet
        yield* TestClock.adjust("100 millis")
        let st = yield* daemon.getStatus()
        expect(st.holdsLease).toBe(true)
        expect(st.fencingEpoch).toBe(1)
        expect(st.totalSchedulesTriggered).toBe(0)

        // Advance past 60s -> schedule triggers on next 5s tick
        yield* TestClock.adjust("65 seconds")
        st = yield* daemon.getStatus()
        expect(st.totalSchedulesTriggered).toBeGreaterThanOrEqual(1)

        // Verify schedule fire_count incremented and `schedule.due` event emitted
        const listed = yield* stack.actionInvoke.invoke({
          caller: adminCaller,
          request: {
            action: "openagents.schedule.list",
            scope: "project",
            scope_id: "proj_tc",
            input: {},
            options: { version: 1 }
          }
        })
        const schedRow = ((listed.result as any).schedules as Array<any>).find(
          (s) => s.schedule_id === scheduleId
        )
        expect(schedRow.fire_count).toBeGreaterThanOrEqual(1)
        const firesBeforeCutoff = schedRow.fire_count

        // Trip hard USD balance floor cutoff -> daemon halts firing
        yield* stack.actionInvoke.invoke({
          caller: adminCaller,
          request: {
            action: "openagents.guard.configure_cutoff",
            scope: "project",
            scope_id: "proj_tc",
            input: {
              tag: "system:testclock",
              min_balance_floor_usd_micros: 5_000_000,
              tag_monthly_cap_usd_micros: 10_000_000
            },
            options: { version: 1 }
          }
        })
        yield* stack.actionInvoke.invoke({
          caller: adminCaller,
          request: {
            action: "openagents.guard.evaluate_cutoff",
            scope: "project",
            scope_id: "proj_tc",
            input: {
              tag: "system:testclock",
              balance_usd_micros: 1_000_000
            },
            options: { version: 1 }
          }
        })

        yield* TestClock.adjust("130 seconds")
        const listedAfter = yield* stack.actionInvoke.invoke({
          caller: adminCaller,
          request: {
            action: "openagents.schedule.list",
            scope: "project",
            scope_id: "proj_tc",
            input: {},
            options: { version: 1 }
          }
        })
        const schedRowAfter = ((listedAfter.result as any).schedules as Array<any>).find(
          (s) => s.schedule_id === scheduleId
        )
        expect(schedRowAfter.fire_count).toBe(firesBeforeCutoff)
        const finalSt = yield* daemon.getStatus()
        expect(finalSt.lastTickReport?.schedulesHaltedByCutoff).toBeGreaterThanOrEqual(1)
      })
    ).pipe(Effect.provide(Layer.mergeAll(daemonLayer, TestClock.layer())))

    await Effect.runPromise(program)
  })

  it("enforces multi-instance SQLite WAL single-leader contention and stale-leader failover", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-sched-wal-"))
    const dbPath = path.join(tmpDir, "substrate.sqlite")

    const stackA = makeSubstrateStack({ dbPath, holderId: "leader_a" })
    const stackB = makeSubstrateStack({ dbPath, holderId: "leader_b" })

    try {
      const baseConfig = {
        enabled: true,
        tickIntervalMs: 5_000,
        maxBackoffMs: 60_000,
        leaseTtlMs: 10_000,
        jitterBps: 0,
        maxConsecutiveFailures: 3,
        leaseKey: "substrate:wal:leader",
        fleetProbeEnabled: false,
        slackSupportBridgeEnabled: false
      }

      const daemonA = await Effect.runPromise(
        makeSubstrateSchedulerDaemon({
          config: { ...baseConfig, holderId: "leader_a" },
          actionInvoke: stackA.actionInvoke,
          autonomousSubstrate: stackA.autonomousSubstrate,
          workspaceFunctions: stackA.workspaceFunctions,
          persistence: stackA.persistence
        })
      )
      const daemonB = await Effect.runPromise(
        makeSubstrateSchedulerDaemon({
          config: { ...baseConfig, holderId: "leader_b" },
          actionInvoke: stackB.actionInvoke,
          autonomousSubstrate: stackB.autonomousSubstrate,
          workspaceFunctions: stackB.workspaceFunctions,
          persistence: stackB.persistence
        })
      )

      // Leader A acquires epoch 1 at t = 1_000_000 (expires 1_010_000)
      const tickA1 = await Effect.runPromise(daemonA.runOnce({ nowMs: 1_000_000 }))
      expect(tickA1.acquiredLease).toBe(true)
      expect(tickA1.leaseDecision).toBe("acquire_new")
      expect(tickA1.fencingEpoch).toBe(1)

      // Leader B contends at t = 1_005_000 -> refused (`held_by_other`)
      const tickB1 = await Effect.runPromise(daemonB.runOnce({ nowMs: 1_005_000 }))
      expect(tickB1.acquiredLease).toBe(false)
      expect(tickB1.leaseDecision).toBe("held_by_other")
      expect(tickB1.circuitDecision).toBe("halt_no_lease")

      // Leader A renews at t = 1_008_000 -> stays epoch 1, extends expiry to 1_018_000
      const tickA2 = await Effect.runPromise(daemonA.runOnce({ nowMs: 1_008_000 }))
      expect(tickA2.acquiredLease).toBe(true)
      expect(tickA2.leaseDecision).toBe("renew_same_holder")
      expect(tickA2.fencingEpoch).toBe(1)

      // Leader B contends at t = 1_017_999 -> still held by A
      const tickB2 = await Effect.runPromise(daemonB.runOnce({ nowMs: 1_017_999 }))
      expect(tickB2.acquiredLease).toBe(false)
      expect(tickB2.leaseDecision).toBe("held_by_other")

      // Leader A goes silent; at t = 1_018_000 Leader B fails over cleanly with epoch 2
      const tickB3 = await Effect.runPromise(daemonB.runOnce({ nowMs: 1_018_000 }))
      expect(tickB3.acquiredLease).toBe(true)
      expect(tickB3.leaseDecision).toBe("failover_expired")
      expect(tickB3.fencingEpoch).toBe(2)

      // Now Leader A trying at t = 1_020_000 is fenced out by Leader B's active lease
      const tickA3 = await Effect.runPromise(daemonA.runOnce({ nowMs: 1_020_000 }))
      expect(tickA3.acquiredLease).toBe(false)
      expect(tickA3.leaseDecision).toBe("held_by_other")
      expect(tickA3.fencingEpoch).toBe(2)
    } finally {
      stackA.persistence?.close()
      stackB.persistence?.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("feeds live DesktopHostHub & WorkspaceMachineService heartbeats into reliability_probe_fleet and bridges Slack PubSub into support_ingest_thread", async () => {
    const stack = makeSubstrateStack()
    const hostHub = await Effect.runPromise(
      Effect.gen(function*() {
        return yield* DesktopHostHub
      }).pipe(Effect.provide(DesktopHostHub.layerMemory))
    )

    // Register a live DesktopHost and a WorkspaceMachine in project `proj_dogfood`
    const regHost = await Effect.runPromise(
      hostHub.registerHost(adminCaller.accountId, {
        hostId: "host_live_01",
        label: "Mac Studio Runner",
        hostname: "mac-studio.local",
        platform: "darwin",
        arch: "arm64",
        workspaceRoots: ["/workspace"],
        capabilities: ["terminal"]
      })
    )
    expect(regHost.id).toBe("host_live_01")

    await Effect.runPromise(
      stack.actionInvoke.invoke({
        caller: adminCaller,
        request: {
          action: "openagents.machine.create",
          scope: "project",
          scope_id: "proj_dogfood",
          input: {
            slug: "gpu-worker-1",
            backend_kind: "gpu_worker",
            vcpu: 4,
            memory_mib: 16_384,
            gpu_profile: "nvidia-l4"
          },
          options: { version: 1 }
        }
      })
    )

    // Bootstrap both Fleet Reliability and Support Ops in `proj_dogfood`
    await Effect.runPromise(
      stack.actionInvoke.invoke({
        caller: adminCaller,
        request: {
          action: "openagents.dogfood.reliability_bootstrap",
          scope: "project",
          scope_id: "proj_dogfood",
          input: {},
          options: { version: 1 }
        }
      })
    )
    await Effect.runPromise(
      stack.actionInvoke.invoke({
        caller: adminCaller,
        request: {
          action: "openagents.dogfood.support_bootstrap",
          scope: "project",
          scope_id: "proj_dogfood",
          input: {},
          options: { version: 1 }
        }
      })
    )

    const slackPubSub = await Effect.runPromise(PubSub.sliding<SlackInboundThreadEvent>(64))

    const daemon = await Effect.runPromise(
      makeSubstrateSchedulerDaemon({
        config: {
          enabled: true,
          tickIntervalMs: 5_000,
          maxBackoffMs: 60_000,
          leaseTtlMs: 30_000,
          jitterBps: 0,
          maxConsecutiveFailures: 3,
          holderId: "dogfood_leader",
          leaseKey: "substrate:dogfood:test",
          fleetProbeEnabled: true,
          slackSupportBridgeEnabled: true
        },
        actionInvoke: stack.actionInvoke,
        autonomousSubstrate: stack.autonomousSubstrate,
        workspaceFunctions: stack.workspaceFunctions,
        workspaceMachines: stack.workspaceMachines,
        desktopHostHub: hostHub,
        dogfoodSystems: stack.dogfoodSystems,
        slackAgent: { inboundThreadEventsPubSub: slackPubSub } as any
      })
    )

    // Run one tick -> should probe both DesktopHostHub host and WorkspaceMachine
    const tick = await Effect.runPromise(daemon.runOnce({ nowMs: Date.now() }))
    expect(tick.acquiredLease).toBe(true)
    expect(tick.fleetScopesProbed).toBe(1)
    expect(tick.fleetNodesProbed).toBe(2)

    // Verify `openagents.scheduler.status` action works on the Action Bus
    const statusEnv = await Effect.runPromise(
      stack.actionInvoke.invoke({
        caller: adminCaller,
        request: {
          action: "openagents.scheduler.status",
          scope: "project",
          scope_id: "proj_dogfood",
          input: {},
          options: { version: 1 }
        }
      })
    )
    expect((statusEnv.result as any).scheduler.holderId).toBe("dogfood_leader")
    expect((statusEnv.result as any).scheduler.totalFleetProbes).toBe(1)

    // Bridge an inbound Slack support thread into `openagents.dogfood.support_ingest_thread`
    const bridgeRes = await Effect.runPromise(
      daemon.bridgeSlackSupportEvent({
        teamId: "proj_dogfood",
        slackTeamId: "T_SUPPORT_01",
        channelId: "C_HELP",
        channelName: "help-desk",
        threadTs: "1733688000.000100",
        externalEventId: "Ev_SLACK_SUP_001",
        message: "How do I run oa-pro sdk generate --check in our CI pipeline?",
        actorUserId: "U_CUSTOMER_1",
        isBotSelf: false,
        ownerAccountId: adminCaller.accountId
      })
    )
    expect(bridgeRes.matchedScopes).toBe(1)
    expect(bridgeRes.ingestedScopes).toBe(1)

    const stAfter = await Effect.runPromise(daemon.getStatus())
    expect(stAfter.totalSlackThreadsBridged).toBe(1)
  })
})
