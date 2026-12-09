/**
 * Shared Substrate + Scheduler Harness for OpenAgents RSI Dogfood Run #1 (`#14596`).
 */
import path from "node:path"
import { Context, Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { NodePersistenceLayer } from "../../packages/shared/src/node/effect-filesystem.ts"
import {
  type ActionCallerContext,
  ActionInvokeService
} from "../../apps/web/src/server/ActionInvokeService.ts"
import { Auth } from "../../apps/web/src/server/Auth.ts"
import { AutonomousSubstrateService } from "../../apps/web/src/server/AutonomousSubstrateService.ts"
import { CreditLedgerService } from "../../apps/web/src/server/CreditLedgerService.ts"
import { DesktopHostHub } from "../../apps/web/src/server/DesktopHostHub.ts"
import { DogfoodSystemsService } from "../../apps/web/src/server/DogfoodSystemsService.ts"
import { InteractionService } from "../../apps/web/src/server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../../apps/web/src/server/ProjectWorkspaceStore.ts"
import { RsiAutonomousShiftRunner } from "../../apps/web/src/server/RsiAutonomousShiftRunner.ts"
import { RsiBenchmarkSynthesizer } from "../../apps/web/src/server/RsiBenchmarkSynthesizer.ts"
import { RsiLoopService } from "../../apps/web/src/server/RsiLoopService.ts"
import { WorkerBackend } from "../../apps/web/src/server/SandboxBridge.ts"
import { SessionEventStore } from "../../apps/web/src/server/SessionEventStore.ts"
import { SessionHub } from "../../apps/web/src/server/SessionHub.ts"
import { SubstrateSchedulerDaemon } from "../../apps/web/src/server/SubstrateSchedulerDaemon.ts"
import { makeSqliteSubstratePersistence } from "../../apps/web/src/server/substrateSqliteStore.ts"
import { TeamProjectStore } from "../../apps/web/src/server/TeamProjectStore.ts"
import { WorkloadGovernanceService } from "../../apps/web/src/server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../../apps/web/src/server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../../apps/web/src/server/WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../../apps/web/src/server/WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "../../apps/web/src/server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../../apps/web/src/server/WorkspaceService.ts"
import { WorkspaceWebsiteService } from "../../apps/web/src/server/WorkspaceWebsiteService.ts"

export const dogfoodOwnerCaller: ActionCallerContext = {
  accountId: "acct_openagents_dogfood",
  kind: "person",
  label: "OpenAgents Dogfood Runner",
  email: "dogfood@openagents.com",
  sessionId: "ses_dogfood_r9_14596",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
}

export const buildDogfoodSubstrateHarness = async (tmpDir: string) => {
  const sqlitePath = path.join(tmpDir, "dogfood-substrate.sqlite")
  const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })
  const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
  if (creditLedger.grantCredits) {
    await Effect.runPromise(
      creditLedger.grantCredits({
        accountId: dogfoodOwnerCaller.accountId,
        grantId: "grant_dogfood_r9_init",
        amountMicros: 25_000_000, // $25.00 balance ($5.00 floor + 2x $10.00 caps)
        expiresAtMs: 4_102_444_800_000,
        grantType: "topup",
        reason: "OpenAgents Dogfood Run #1 Cloud USD Credits"
      })
    )
  }

  const actionInvoke = ActionInvokeService.makeMemory({ persistence })
  const governance = WorkloadGovernanceService.makeMemory({ actionInvoke, persistence })
  const substrate = AutonomousSubstrateService.makeMemory({
    actionInvoke,
    creditLedger,
    persistence
  })
  WorkspaceDatabaseService.makeMemory({
    actionInvoke,
    storageRoot: path.join(tmpDir, "dbs"),
    persistence
  })
  const workspaceFunctions = WorkspaceFunctionService.makeMemory({
    actionInvoke,
    workloadGovernance: governance,
    autonomousSubstrate: substrate,
    persistence
  })
  const machineSvc = WorkspaceMachineService.makeMemory({
    actionInvoke,
    storageRoot: path.join(tmpDir, "machines"),
    persistence
  })
  const websiteSvc = WorkspaceWebsiteService.makeMemory({
    actionInvoke,
    machineService: machineSvc,
    persistence
  })
  WorkspaceKnowledgeAndTelemetryService.makeMemory({ actionInvoke, persistence })

  const auth = Auth.make({
    mode: "required",
    sessionSecret: "rsi-dogfood-r9-secret-0123456789abcdef",
    apiTokens: new Map(),
    defaultDevAccount: "acct_dev"
  })
  const storeLayer = Layer.mergeAll(SessionEventStore.layerMemory, TeamProjectStore.layerMemory)
  const wsStoreLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(storeLayer))
  const baseControl = SessionHub.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        wsStoreLayer,
        Layer.succeed(Auth, auth),
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(AutonomousSubstrateService, substrate),
        Layer.succeed(WorkspaceMachineService, machineSvc),
        Layer.succeed(WorkspaceWebsiteService, websiteSvc),
        Layer.succeed(CreditLedgerService, creditLedger),
        WorkerBackend.layerUnattached(),
        DesktopHostHub.layerMemory,
        WorkspaceService.layerFromEnv
      )
    )
  )
  const interactionLayer = InteractionService.layerMemory().pipe(Layer.provideMerge(baseControl))
  const builtCtx = await Effect.runPromise(Effect.scoped(Layer.build(interactionLayer)))
  const interactionSvc = Context.get(builtCtx, InteractionService)
  const teamProjects = Context.get(builtCtx, TeamProjectStore)
  const sessionEvents = Context.get(builtCtx, SessionEventStore)

  const proj = await Effect.runPromise(
    teamProjects.upsertProject(dogfoodOwnerCaller.accountId, {
      name: "OpenAgents Core Dogfood",
      githubRepo: "OpenAgentsInc/openagents"
    })
  )
  const projectId = proj.id

  const dogfoodSystems = DogfoodSystemsService.makeMemory({
    actionInvoke,
    autonomousSubstrate: substrate,
    interactionService: interactionSvc,
    persistence
  })
  const synthLayer = RsiBenchmarkSynthesizer.Live.pipe(Layer.provide(NodePersistenceLayer))
  const synthCtx = await Effect.runPromise(Effect.scoped(Layer.build(synthLayer)))
  const benchmarkSynthesizer = Context.get(synthCtx, RsiBenchmarkSynthesizer)

  const rsiLoopLayer = RsiLoopService.layerFromEnv.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
        Layer.succeed(CreditLedgerService, creditLedger)
      )
    )
  )
  const rsiCtx = await Effect.runPromise(Effect.scoped(Layer.build(rsiLoopLayer)))
  const rsiService = Context.get(rsiCtx, RsiLoopService)

  const shiftRunnerLayer = RsiAutonomousShiftRunner.makeLayer().pipe(
    Layer.provide(
      Layer.mergeAll(
        NodePersistenceLayer,
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(RsiLoopService, rsiService),
        Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
        Layer.succeed(CreditLedgerService, creditLedger),
        Layer.succeed(SessionEventStore, sessionEvents)
      )
    )
  )
  const shiftCtx = await Effect.runPromise(Effect.scoped(Layer.build(shiftRunnerLayer)))
  const shiftRunner = Context.get(shiftCtx, RsiAutonomousShiftRunner)

  const invoke = async (
    caller: ActionCallerContext,
    action: string,
    input: Readonly<Record<string, unknown>> = {}
  ): Promise<Readonly<Record<string, unknown>>> => {
    const env = await Effect.runPromise(
      actionInvoke.invoke({
        caller,
        request: {
          action,
          scope: "project",
          scope_id: projectId,
          input,
          options: { version: 1 }
        }
      })
    )
    return (env.result ?? {}) as Readonly<Record<string, unknown>>
  }

  return {
    projectId,
    actionInvoke,
    creditLedger,
    sessionEvents,
    workspaceFunctions,
    substrate,
    dogfoodSystems,
    machineSvc,
    rsiService,
    shiftRunner,
    persistence,
    invoke
  }
}

export const runDueShiftViaSchedulerDaemon = async (
  h: Awaited<ReturnType<typeof buildDogfoodSubstrateHarness>>,
  holderSuffix: string
) => {
  const daemonLayer = SubstrateSchedulerDaemon.makeLayer({
    enabled: true,
    tickIntervalMs: 5_000,
    maxBackoffMs: 30_000,
    leaseTtlMs: 30_000,
    jitterBps: 0,
    maxConsecutiveFailures: 3,
    holderId: `sched_dogfood_${holderSuffix}`,
    leaseKey: `substrate:dogfood:${holderSuffix}`,
    fleetProbeEnabled: false,
    slackSupportBridgeEnabled: false
  }).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(ActionInvokeService, h.actionInvoke),
        Layer.succeed(AutonomousSubstrateService, h.substrate),
        Layer.succeed(WorkspaceFunctionService, h.workspaceFunctions),
        Layer.succeed(WorkspaceMachineService, h.machineSvc),
        Layer.succeed(DogfoodSystemsService, h.dogfoodSystems),
        Layer.succeed(RsiAutonomousShiftRunner, h.shiftRunner)
      )
    )
  )

  const baseMs = Date.now()
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const daemon = yield* SubstrateSchedulerDaemon
        yield* TestClock.setTime(baseMs)
        yield* daemon.runOnce()
        yield* TestClock.adjust("910 seconds")
        return yield* daemon.runOnce()
      })
    ).pipe(Effect.provide(Layer.mergeAll(daemonLayer, TestClock.layer())))
  )
}
