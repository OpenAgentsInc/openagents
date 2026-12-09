/**
 * Self-Driving Scoped Effect v4 SubstrateSchedulerDaemon (`#14557`).
 *
 * - Single-leader coordination over SQLite WAL (`substrate_leader_leases`) governed by
 *   `#authority` `runtime/cloud/substrate-scheduler-leader-policy.coax`.
 * - Periodically triggers due `RRULE` schedules via `openagents.schedule.trigger_due`.
 * - Feeds live `DesktopHostHub` + `WorkspaceMachineService` heartbeats into
 *   `openagents.dogfood.reliability_probe_fleet` for bootstrapped scopes.
 * - Bridges inbound `SlackAgentService` support threads into
 *   `openagents.dogfood.support_ingest_thread` via Effect `PubSub` (zero `EventEmitter`).
 */
import { randomBytes } from "node:crypto"
import {
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Layer,
  Option,
  PubSub,
  Ref,
  type Scope
} from "effect"
import type { ActionScopeKind } from "@openagentsinc/shared/action-catalog.ts"
import {
  computeSchedulerNextDelayMs,
  evaluateSchedulerCircuitBreaker,
  type SchedulerCircuitBreakDecision,
  type SchedulerLeaderLeaseDecision
} from "@openagentsinc/shared/substrate-scheduler.ts"
import {
  computeEffectiveScheduleIntervalSec,
  parseScheduleRrule
} from "@openagentsinc/shared/workspace-functions.ts"
import {
  type ActionCallerContext,
  ActionInvokeService,
  type ActionInvokeServiceApi
} from "./ActionInvokeService.ts"
import {
  AutonomousSubstrateService,
  type AutonomousSubstrateServiceApi
} from "./AutonomousSubstrateService.ts"
import { DesktopHostHub, type DesktopHostHubApi } from "./DesktopHostHub.ts"
import { DogfoodSystemsService, type DogfoodSystemsServiceApi } from "./DogfoodSystemsService.ts"
import {
  RsiAutonomousShiftRunner,
  type RsiAutonomousShiftRunnerApi
} from "./RsiAutonomousShiftRunner.ts"
import {
  type SubstrateSchedulerEnvConfig,
  substrateSchedulerEnvConfig
} from "./ServerEnvConfig.ts"
import { SlackAgentService, type SlackAgentServiceApi } from "./slack/SlackAgentService.ts"
import type { SlackInboundThreadEvent } from "./slack/SlackEventProcessor.ts"
import type { SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"
import {
  WorkspaceFunctionService,
  type WorkspaceFunctionServiceApi
} from "./WorkspaceFunctionService.ts"
import {
  WorkspaceMachineService,
  type WorkspaceMachineServiceApi
} from "./WorkspaceMachineService.ts"

export class SubstrateSchedulerError extends Data.TaggedError("SubstrateSchedulerError")<{
  readonly code: string
  readonly message: string
}> {}

export interface SchedulerTickReport {
  readonly holderId: string
  readonly leaseKey: string
  readonly nowMs: number
  readonly acquiredLease: boolean
  readonly leaseDecision: SchedulerLeaderLeaseDecision
  readonly fencingEpoch: number
  readonly circuitDecision: SchedulerCircuitBreakDecision
  readonly schedulesEvaluated: number
  readonly schedulesTriggered: number
  readonly schedulesHaltedByCutoff: number
  readonly rsiShiftsExecuted: number
  readonly rsiPromotionsCount: number
  readonly fleetScopesProbed: number
  readonly fleetNodesProbed: number
  readonly nextDelayMs: number
}

export interface SlackSupportBridgeResult {
  readonly matchedScopes: number
  readonly ingestedScopes: number
  readonly skippedScopes: number
}

export interface SubstrateSchedulerStatus {
  readonly enabled: boolean
  readonly holderId: string
  readonly leaseKey: string
  readonly tickIntervalMs: number
  readonly leaseTtlMs: number
  readonly holdsLease: boolean
  readonly fencingEpoch: number
  readonly totalTicks: number
  readonly totalSchedulesTriggered: number
  readonly totalRsiShiftsExecuted: number
  readonly totalRsiPromotionsCount: number
  readonly totalFleetProbes: number
  readonly totalSlackThreadsBridged: number
  readonly consecutiveFailures: number
  readonly lastTickAtMs: number | null
  readonly lastTickReport: SchedulerTickReport | null
}

export interface SubstrateSchedulerDaemonConfig {
  readonly enabled: boolean
  readonly tickIntervalMs: number
  readonly maxBackoffMs: number
  readonly leaseTtlMs: number
  readonly jitterBps: number
  readonly maxConsecutiveFailures: number
  readonly holderId: string
  readonly leaseKey: string
  readonly fleetProbeEnabled: boolean
  readonly slackSupportBridgeEnabled: boolean
}

export interface SubstrateSchedulerDaemonApi {
  readonly config: SubstrateSchedulerDaemonConfig
  readonly runOnce: (opts?: {
    readonly nowMs?: number | undefined
  }) => Effect.Effect<SchedulerTickReport, SubstrateSchedulerError>
  readonly bridgeSlackSupportEvent: (
    event: SlackInboundThreadEvent
  ) => Effect.Effect<SlackSupportBridgeResult, SubstrateSchedulerError>
  readonly getStatus: () => Effect.Effect<SubstrateSchedulerStatus>
  readonly releaseLease: () => Effect.Effect<boolean>
  readonly startBackgroundLoop: () => Effect.Effect<void, never, Scope.Scope>
}

interface DaemonMutableState {
  holdsLease: boolean
  fencingEpoch: number
  totalTicks: number
  totalSchedulesTriggered: number
  totalRsiShiftsExecuted: number
  totalRsiPromotionsCount: number
  totalFleetProbes: number
  totalSlackThreadsBridged: number
  consecutiveFailures: number
  lastTickAtMs: number | null
  lastTickReport: SchedulerTickReport | null
  tickSeed: number
}

const makeDaemonCaller = (accountId: string): ActionCallerContext => ({
  accountId,
  kind: "service_account",
  label: "substrate-scheduler-daemon",
  sessionId: `ses_sched_${accountId}`,
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
})

const envConfigToDaemonConfig = (
  envCfg: SubstrateSchedulerEnvConfig
): SubstrateSchedulerDaemonConfig => ({
  enabled: envCfg.enabled,
  tickIntervalMs: envCfg.tickIntervalMs,
  maxBackoffMs: envCfg.maxBackoffMs,
  leaseTtlMs: envCfg.leaseTtlMs,
  jitterBps: envCfg.jitterBps,
  maxConsecutiveFailures: envCfg.maxConsecutiveFailures,
  holderId: Option.getOrElse(
    envCfg.holderId,
    () => `sched_${process.pid}_${randomBytes(4).toString("hex")}`
  ),
  leaseKey: envCfg.leaseKey,
  fleetProbeEnabled: envCfg.fleetProbeEnabled,
  slackSupportBridgeEnabled: envCfg.slackSupportBridgeEnabled
})

export const makeSubstrateSchedulerDaemon = Effect.fn(
  "SubstrateSchedulerDaemon.make"
)(function*(deps: {
  readonly config: SubstrateSchedulerDaemonConfig
  readonly actionInvoke: ActionInvokeServiceApi
  readonly autonomousSubstrate: AutonomousSubstrateServiceApi
  readonly workspaceFunctions: WorkspaceFunctionServiceApi
  readonly workspaceMachines?: WorkspaceMachineServiceApi | undefined
  readonly desktopHostHub?: DesktopHostHubApi | undefined
  readonly dogfoodSystems?: DogfoodSystemsServiceApi | undefined
  readonly rsiShiftRunner?: RsiAutonomousShiftRunnerApi | undefined
  readonly slackAgent?: SlackAgentServiceApi | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
}): Effect.fn.Return<SubstrateSchedulerDaemonApi> {
  const {
    config,
    actionInvoke,
    autonomousSubstrate,
    workspaceFunctions,
    workspaceMachines,
    desktopHostHub,
    dogfoodSystems,
    rsiShiftRunner,
    slackAgent
  } = deps
  const persistence = deps.persistence ?? actionInvoke.persistence

  const stateRef = yield* Ref.make<DaemonMutableState>({
    holdsLease: false,
    fencingEpoch: 0,
    totalTicks: 0,
    totalSchedulesTriggered: 0,
    totalRsiShiftsExecuted: 0,
    totalRsiPromotionsCount: 0,
    totalFleetProbes: 0,
    totalSlackThreadsBridged: 0,
    consecutiveFailures: 0,
    lastTickAtMs: null,
    lastTickReport: null,
    tickSeed: 0
  })

  // Fallback in-memory single-process lease when no SQLite persistence adapter is attached
  const localLeaseRef = yield* Ref.make<{
    holderId: string
    fencingEpoch: number
    expiresAtMs: number
  } | null>(null)

  const acquireOrRenewLease = Effect.fn("SubstrateSchedulerDaemon.acquireOrRenewLease")(
    function*(nowMs: number) {
      if (persistence) {
        return yield* Effect.try({
          try: () =>
            persistence.tryAcquireOrRenewLeaderLease({
              leaseKey: config.leaseKey,
              holderId: config.holderId,
              nowMs,
              ttlMs: config.leaseTtlMs
            }),
          catch: (err) =>
            new SubstrateSchedulerError({
              code: "lease_sqlite_failed",
              message: err instanceof Error ? err.message : String(err)
            })
        })
      }

      const existing = yield* Ref.get(localLeaseRef)
      if (!existing) {
        const next = {
          holderId: config.holderId,
          fencingEpoch: 1,
          expiresAtMs: nowMs + config.leaseTtlMs
        }
        yield* Ref.set(localLeaseRef, next)
        return {
          acquired: true,
          decision: "acquire_new" as const,
          lease: {
            leaseKey: config.leaseKey,
            holderId: next.holderId,
            fencingEpoch: next.fencingEpoch,
            acquiredAtMs: nowMs,
            expiresAtMs: next.expiresAtMs,
            updatedAtMs: nowMs
          }
        }
      }
      if (existing.holderId === config.holderId) {
        const next = { ...existing, expiresAtMs: nowMs + config.leaseTtlMs }
        yield* Ref.set(localLeaseRef, next)
        return {
          acquired: true,
          decision: "renew_same_holder" as const,
          lease: {
            leaseKey: config.leaseKey,
            holderId: next.holderId,
            fencingEpoch: next.fencingEpoch,
            acquiredAtMs: nowMs,
            expiresAtMs: next.expiresAtMs,
            updatedAtMs: nowMs
          }
        }
      }
      if (nowMs >= existing.expiresAtMs) {
        const next = {
          holderId: config.holderId,
          fencingEpoch: existing.fencingEpoch + 1,
          expiresAtMs: nowMs + config.leaseTtlMs
        }
        yield* Ref.set(localLeaseRef, next)
        return {
          acquired: true,
          decision: "failover_expired" as const,
          lease: {
            leaseKey: config.leaseKey,
            holderId: next.holderId,
            fencingEpoch: next.fencingEpoch,
            acquiredAtMs: nowMs,
            expiresAtMs: next.expiresAtMs,
            updatedAtMs: nowMs
          }
        }
      }
      return {
        acquired: false,
        decision: "held_by_other" as const,
        lease: {
          leaseKey: config.leaseKey,
          holderId: existing.holderId,
          fencingEpoch: existing.fencingEpoch,
          acquiredAtMs: nowMs,
          expiresAtMs: existing.expiresAtMs,
          updatedAtMs: nowMs
        }
      }
    }
  )

  const releaseLease = Effect.fn("SubstrateSchedulerDaemon.releaseLease")(function*() {
    const released = persistence
      ? persistence.releaseLeaderLease(config.leaseKey, config.holderId)
      : yield* Ref.modify(localLeaseRef, (cur) =>
          cur && cur.holderId === config.holderId ? [true, null] : [false, cur]
        )
    yield* Ref.update(stateRef, (s) => ({ ...s, holdsLease: false }))
    return released
  })

  const collectLiveFleetNodesForScope = Effect.fn(
    "SubstrateSchedulerDaemon.collectLiveFleetNodesForScope"
  )(function*(scope: ActionScopeKind, scopeId: string, nowMs: number) {
    const nodes: Array<{
      readonly node_id: string
      readonly node_kind: string
      readonly heartbeat_age_seconds: number
      readonly consecutive_probe_failures: number
      readonly disk_free_mib: number
      readonly error_rate_bps: number
    }> = []

    if (desktopHostHub?.listAllHostsSnapshot) {
      const hostRows = yield* desktopHostHub.listAllHostsSnapshot().pipe(
        Effect.tapError((err) =>
          Effect.logWarning("SubstrateSchedulerDaemon failed reading DesktopHostHub snapshot", {
            error: err.message
          })
        ),
        Effect.orElseSucceed(() => [])
      )
      for (const row of hostRows) {
        const lastSeen = row.host.lastSeenMs ?? nowMs
        const ageSeconds = Math.max(0, Math.floor((nowMs - lastSeen) / 1_000))
        const isOffline = !row.host.online
        nodes.push({
          node_id: `desktop_host:${row.host.id}`,
          node_kind: "byo_desktop_host",
          heartbeat_age_seconds: ageSeconds,
          consecutive_probe_failures: isOffline ? 3 : 0,
          disk_free_mib: 8_192,
          error_rate_bps: 0
        })
      }
    }

    if (workspaceMachines) {
      const machines = workspaceMachines.listAllMachinesSync()
      for (const m of machines) {
        if (m.scope !== scope || m.scope_id !== scopeId) continue
        const lastHb = m.last_heartbeat_at_ms ?? m.updated_at_ms
        const ageSeconds = Math.max(0, Math.floor((nowMs - lastHb) / 1_000))
        nodes.push({
          node_id: `machine:${m.machine_id}`,
          node_kind: m.backend_kind,
          heartbeat_age_seconds: ageSeconds,
          consecutive_probe_failures: m.state === "stopped" ? 1 : 0,
          disk_free_mib: 8_192,
          error_rate_bps: 0
        })
      }
    }

    return nodes
  })

  const runOnce = Effect.fn("SubstrateSchedulerDaemon.runOnce")(function*(opts?: {
    readonly nowMs?: number | undefined
  }) {
    const clockNow = yield* Clock.currentTimeMillis
    const nowMs = opts?.nowMs !== undefined ? Math.trunc(opts.nowMs) : clockNow

    const leaseOutcome = yield* acquireOrRenewLease(nowMs)
    const prevState = yield* Ref.get(stateRef)

    const globalBreaker = evaluateSchedulerCircuitBreaker({
      holdsLease: leaseOutcome.acquired,
      cutoffDecision: "ok",
      consecutiveFailures: prevState.consecutiveFailures,
      maxConsecutiveFailures: config.maxConsecutiveFailures
    })

    if (!leaseOutcome.acquired || globalBreaker === "halt_failure_breaker") {
      const nextSeed = (prevState.tickSeed + 37) % 101
      const nextDelayMs = computeSchedulerNextDelayMs({
        baseMs: config.tickIntervalMs,
        maxMs: config.maxBackoffMs,
        consecutiveFailures: prevState.consecutiveFailures,
        jitterBps: config.jitterBps,
        jitterSeedPct: nextSeed
      })
      const report: SchedulerTickReport = {
        holderId: config.holderId,
        leaseKey: config.leaseKey,
        nowMs,
        acquiredLease: leaseOutcome.acquired,
        leaseDecision: leaseOutcome.decision,
        fencingEpoch: leaseOutcome.lease?.fencingEpoch ?? 0,
        circuitDecision: globalBreaker,
        schedulesEvaluated: 0,
        schedulesTriggered: 0,
        schedulesHaltedByCutoff: 0,
        rsiShiftsExecuted: 0,
        rsiPromotionsCount: 0,
        fleetScopesProbed: 0,
        fleetNodesProbed: 0,
        nextDelayMs: nextDelayMs > 0 ? nextDelayMs : config.tickIntervalMs
      }
      yield* Ref.update(stateRef, (s) => ({
        ...s,
        holdsLease: leaseOutcome.acquired,
        fencingEpoch: report.fencingEpoch,
        totalTicks: s.totalTicks + 1,
        lastTickAtMs: nowMs,
        lastTickReport: report,
        tickSeed: nextSeed
      }))
      return report
    }

    let schedulesEvaluated = 0
    let schedulesTriggered = 0
    let schedulesHaltedByCutoff = 0
    let rsiShiftsExecuted = 0
    let rsiPromotionsCount = 0
    let tickHadUnexpectedFailure = false
    let sawConserve = false

    if (rsiShiftRunner?.reconcileToppedUpLoops) {
      yield* rsiShiftRunner.reconcileToppedUpLoops()
    }

    const schedules = workspaceFunctions.listActiveSchedulesSync()
    for (const sched of schedules) {
      if (sched.paused) continue
      schedulesEvaluated += 1

      const cutoffDecision = autonomousSubstrate.getScopeCutoffTier(sched.scope, sched.scopeId)
      const scopeBreaker = evaluateSchedulerCircuitBreaker({
        holdsLease: true,
        cutoffDecision,
        consecutiveFailures: prevState.consecutiveFailures,
        maxConsecutiveFailures: config.maxConsecutiveFailures
      })

      if (scopeBreaker === "halt_cutoff" || scopeBreaker === "halt_failure_breaker") {
        schedulesHaltedByCutoff += 1
        if (scopeBreaker === "halt_cutoff" && rsiShiftRunner) {
          yield* rsiShiftRunner.runDueScheduleIfRsi({
            scope: sched.scope,
            scopeId: sched.scopeId,
            scheduleId: sched.scheduleId,
            scheduleName: sched.name,
            fencingEpoch: leaseOutcome.lease?.fencingEpoch ?? 1
          })
        }
        continue
      }
      if (scopeBreaker === "conserve_double") {
        sawConserve = true
      }

      const parsed = parseScheduleRrule(sched.rrule)
      if (!parsed.ok) continue

      const effectiveIntervalSec = computeEffectiveScheduleIntervalSec({
        baseIntervalSec: parsed.value.baseIntervalSec,
        paused: sched.paused,
        cutoffDecision
      })
      if (effectiveIntervalSec <= 0) continue

      const effectiveIntervalMs = effectiveIntervalSec * 1_000
      const anchorMs = sched.lastFiredAtMs ?? sched.createdAtMs
      if (nowMs - anchorMs < effectiveIntervalMs) continue

      const delayedMs = Math.max(0, nowMs - (anchorMs + effectiveIntervalMs))
      const triggerRes = yield* actionInvoke
        .invoke({
          caller: makeDaemonCaller(sched.ownerAccountId),
          request: {
            action: "openagents.schedule.trigger_due",
            scope: sched.scope,
            scope_id: sched.scopeId,
            input: {
              schedule_id: sched.scheduleId,
              now_ms: nowMs,
              delayed_ms: delayedMs
            },
            options: {
              version: 1,
              idempotency_key: `sched:${sched.scheduleId}:ep${leaseOutcome.lease?.fencingEpoch ?? 1}:${Math.floor(nowMs / Math.max(1_000, effectiveIntervalMs))}`
            }
          }
        })
        .pipe(
          Effect.as(true),
          Effect.catch((err) =>
            err.code === "cutoff_active" || err.code === "schedule_paused"
              ? Effect.sync(() => {
                  if (err.code === "cutoff_active") schedulesHaltedByCutoff += 1
                  return false
                })
              : Effect.logWarning("SubstrateSchedulerDaemon schedule.trigger_due failed", {
                  scheduleId: sched.scheduleId,
                  code: err.code,
                  message: err.message
                }).pipe(
                  Effect.map(() => {
                    tickHadUnexpectedFailure = true
                    return false
                  })
                )
          )
        )
      if (triggerRes) {
        schedulesTriggered += 1
        const activeEpoch = leaseOutcome.lease?.fencingEpoch ?? 1
        if (rsiShiftRunner) {
          const shiftReport = yield* rsiShiftRunner.runDueScheduleIfRsi({
            scope: sched.scope,
            scopeId: sched.scopeId,
            scheduleId: sched.scheduleId,
            scheduleName: sched.name,
            fencingEpoch: activeEpoch
          })
          if (shiftReport && shiftReport.outcome !== "skipped_inactive") {
            rsiShiftsExecuted += 1
            if (shiftReport.promoted) rsiPromotionsCount += 1
            if (shiftReport.conserving85) sawConserve = true
          }
        } else if (sched.name.startsWith("rsi-shift-") || sched.name.startsWith("rsi:")) {
          const derivedLoopKey = sched.name.startsWith("rsi-shift-")
            ? sched.name.slice("rsi-shift-".length)
            : sched.name
          const fallbackShift = yield* actionInvoke
            .invoke({
              caller: makeDaemonCaller(sched.ownerAccountId),
              request: {
                action: "openagents.rsi.run_shift",
                scope: sched.scope,
                scope_id: sched.scopeId,
                input: {
                  loop_id: derivedLoopKey,
                  fencing_epoch: activeEpoch
                },
                options: { version: 1 }
              }
            })
            .pipe(Effect.option)
          if (Option.isSome(fallbackShift)) {
            const rawRes = fallbackShift.value.result
            const shiftObj =
              rawRes !== null && typeof rawRes === "object" && !Array.isArray(rawRes)
                ? ((rawRes as Record<string, unknown>)["shift"] as Record<string, unknown> | undefined)
                : undefined
            if (shiftObj && shiftObj["outcome"] !== "skipped_inactive") {
              rsiShiftsExecuted += 1
              if (shiftObj["promoted"] === true) rsiPromotionsCount += 1
              if (shiftObj["conserving85"] === true) sawConserve = true
            }
          }
        }
      }
    }

    let fleetScopesProbed = 0
    let fleetNodesProbed = 0
    if (config.fleetProbeEnabled && dogfoodSystems) {
      const reliabilityBootstraps = dogfoodSystems.listReliabilityBootstrapsSync()
      for (const boot of reliabilityBootstraps) {
        const scopeCutoff = autonomousSubstrate.getScopeCutoffTier(boot.scope, boot.scopeId)
        const scopeBreaker = evaluateSchedulerCircuitBreaker({
          holdsLease: true,
          cutoffDecision: scopeCutoff,
          consecutiveFailures: prevState.consecutiveFailures,
          maxConsecutiveFailures: config.maxConsecutiveFailures
        })
        if (scopeBreaker === "halt_cutoff" || scopeBreaker === "halt_failure_breaker") {
          continue
        }
        const nodes = yield* collectLiveFleetNodesForScope(boot.scope, boot.scopeId, nowMs)
        if (nodes.length === 0) continue

        const probed = yield* actionInvoke
          .invoke({
            caller: makeDaemonCaller(boot.ownerAccountId ?? "acct_substrate_scheduler"),
            request: {
              action: "openagents.dogfood.reliability_probe_fleet",
              scope: boot.scope,
              scope_id: boot.scopeId,
              input: {
                nodes,
                now_epoch_s: Math.floor(nowMs / 1_000)
              },
              options: { version: 1 }
            }
          })
          .pipe(
            Effect.as(true),
            Effect.catch((err) =>
              Effect.logWarning("SubstrateSchedulerDaemon reliability_probe_fleet failed", {
                scope: boot.scope,
                scopeId: boot.scopeId,
                code: err.code,
                message: err.message
              }).pipe(Effect.as(false))
            )
          )
        if (probed) {
          fleetScopesProbed += 1
          fleetNodesProbed += nodes.length
        }
      }
    }

    const nextFailures = tickHadUnexpectedFailure ? prevState.consecutiveFailures + 1 : 0
    const nextSeed = (prevState.tickSeed + 37) % 101
    const baseDelay = sawConserve
      ? Math.min(config.maxBackoffMs, config.tickIntervalMs * 2)
      : config.tickIntervalMs
    const computedDelay = computeSchedulerNextDelayMs({
      baseMs: Math.min(baseDelay, 300_000),
      maxMs: config.maxBackoffMs,
      consecutiveFailures: nextFailures,
      jitterBps: config.jitterBps,
      jitterSeedPct: nextSeed
    })
    const nextDelayMs = computedDelay > 0 ? computedDelay : config.tickIntervalMs

    const report: SchedulerTickReport = {
      holderId: config.holderId,
      leaseKey: config.leaseKey,
      nowMs,
      acquiredLease: true,
      leaseDecision: leaseOutcome.decision,
      fencingEpoch: leaseOutcome.lease?.fencingEpoch ?? 1,
      circuitDecision: sawConserve ? "conserve_double" : "run",
      schedulesEvaluated,
      schedulesTriggered,
      schedulesHaltedByCutoff,
      rsiShiftsExecuted,
      rsiPromotionsCount,
      fleetScopesProbed,
      fleetNodesProbed,
      nextDelayMs
    }

    yield* Ref.update(stateRef, (s) => ({
      ...s,
      holdsLease: true,
      fencingEpoch: report.fencingEpoch,
      totalTicks: s.totalTicks + 1,
      totalSchedulesTriggered: s.totalSchedulesTriggered + schedulesTriggered,
      totalRsiShiftsExecuted: s.totalRsiShiftsExecuted + rsiShiftsExecuted,
      totalRsiPromotionsCount: s.totalRsiPromotionsCount + rsiPromotionsCount,
      totalFleetProbes: s.totalFleetProbes + fleetScopesProbed,
      consecutiveFailures: nextFailures,
      lastTickAtMs: nowMs,
      lastTickReport: report,
      tickSeed: nextSeed
    }))

    return report
  })

  const bridgeSlackSupportEvent = Effect.fn("SubstrateSchedulerDaemon.bridgeSlackSupportEvent")(
    function*(event: SlackInboundThreadEvent) {
      if (!config.slackSupportBridgeEnabled || !dogfoodSystems) {
        return { matchedScopes: 0, ingestedScopes: 0, skippedScopes: 0 }
      }
      const supportBootstraps = dogfoodSystems.listSupportBootstrapsSync()
      if (supportBootstraps.length === 0) {
        return { matchedScopes: 0, ingestedScopes: 0, skippedScopes: 0 }
      }

      const matching = supportBootstraps.filter(
        (b) =>
          b.scopeId === event.teamId ||
          b.scopeId === event.slackTeamId ||
          b.scope === "team" ||
          b.scope === "project"
      )

      let ingestedScopes = 0
      let skippedScopes = 0
      for (const boot of matching) {
        const cutoff = autonomousSubstrate.getScopeCutoffTier(boot.scope, boot.scopeId)
        const breaker = evaluateSchedulerCircuitBreaker({
          holdsLease: true,
          cutoffDecision: cutoff,
          consecutiveFailures: 0,
          maxConsecutiveFailures: config.maxConsecutiveFailures
        })
        if (breaker === "halt_cutoff") {
          skippedScopes += 1
          continue
        }
        const ok = yield* actionInvoke
          .invoke({
            caller: makeDaemonCaller(boot.ownerAccountId ?? event.ownerAccountId),
            request: {
              action: "openagents.dogfood.support_ingest_thread",
              scope: boot.scope,
              scope_id: boot.scopeId,
              input: {
                source: "slack",
                external_event_id: event.externalEventId,
                thread_id: `${event.slackTeamId}:${event.channelId}:${event.threadTs}`,
                message: event.message,
                is_bot_self: event.isBotSelf
              },
              options: { version: 1 }
            }
          })
          .pipe(
            Effect.as(true),
            Effect.catch((err) =>
              Effect.logWarning("SubstrateSchedulerDaemon support_ingest_thread bridge skipped", {
                scope: boot.scope,
                scopeId: boot.scopeId,
                code: err.code,
                message: err.message
              }).pipe(Effect.as(false))
            )
          )
        if (ok) {
          ingestedScopes += 1
        } else {
          skippedScopes += 1
        }
      }

      if (ingestedScopes > 0) {
        yield* Ref.update(stateRef, (s) => ({
          ...s,
          totalSlackThreadsBridged: s.totalSlackThreadsBridged + ingestedScopes
        }))
      }

      return {
        matchedScopes: matching.length,
        ingestedScopes,
        skippedScopes
      }
    }
  )

  const getStatus = Effect.fn("SubstrateSchedulerDaemon.getStatus")(function*() {
    const s = yield* Ref.get(stateRef)
    return {
      enabled: config.enabled,
      holderId: config.holderId,
      leaseKey: config.leaseKey,
      tickIntervalMs: config.tickIntervalMs,
      leaseTtlMs: config.leaseTtlMs,
      holdsLease: s.holdsLease,
      fencingEpoch: s.fencingEpoch,
      totalTicks: s.totalTicks,
      totalSchedulesTriggered: s.totalSchedulesTriggered,
      totalRsiShiftsExecuted: s.totalRsiShiftsExecuted,
      totalRsiPromotionsCount: s.totalRsiPromotionsCount,
      totalFleetProbes: s.totalFleetProbes,
      totalSlackThreadsBridged: s.totalSlackThreadsBridged,
      consecutiveFailures: s.consecutiveFailures,
      lastTickAtMs: s.lastTickAtMs,
      lastTickReport: s.lastTickReport
    } satisfies SubstrateSchedulerStatus
  })

  // Expose a read-only diagnostic action on the uniform Action Bus so live server probes
  // can verify leader lease ownership and live tick progression without debug backdoors.
  actionInvoke.registerActions([
    {
      name: "openagents.scheduler.status",
      version: 1,
      description:
        "Inspect the self-driving SubstrateSchedulerDaemon leader lease, fencing epoch, and tick counters.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: { type: "object", additionalProperties: true },
      invoke: () => getStatus().pipe(Effect.map((st) => ({ scheduler: st })))
    }
  ])

  const startBackgroundLoop = Effect.fn("SubstrateSchedulerDaemon.startBackgroundLoop")(
    function*() {
      yield* Effect.addFinalizer(() => releaseLease().pipe(Effect.ignore))

      const tickLoop = Effect.gen(function*() {
        while (true) {
          const reportOpt = yield* runOnce().pipe(
            Effect.tapError((err) =>
              Effect.logWarning("SubstrateSchedulerDaemon tick failed", {
                code: err.code,
                message: err.message
              })
            ),
            Effect.option
          )
          const delayMs = Option.isSome(reportOpt)
            ? reportOpt.value.nextDelayMs
            : config.tickIntervalMs
          yield* Effect.sleep(Duration.millis(Math.max(1_000, delayMs)))
        }
      })

      yield* Effect.forkScoped(tickLoop)

      if (config.slackSupportBridgeEnabled && slackAgent?.inboundThreadEventsPubSub) {
        const sub = yield* PubSub.subscribe(slackAgent.inboundThreadEventsPubSub)
        const slackBridgeLoop = Effect.gen(function*() {
          while (true) {
            const evt = yield* PubSub.take(sub)
            yield* bridgeSlackSupportEvent(evt).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("SubstrateSchedulerDaemon Slack bridge failed", {
                  cause: String(cause)
                })
              )
            )
          }
        })
        yield* Effect.forkScoped(slackBridgeLoop)
      }
    }
  )

  return {
    config,
    runOnce,
    bridgeSlackSupportEvent,
    getStatus,
    releaseLease,
    startBackgroundLoop
  }
})

export class SubstrateSchedulerDaemon extends Context.Service<
  SubstrateSchedulerDaemon,
  SubstrateSchedulerDaemonApi
>()("openagents/server/SubstrateSchedulerDaemon") {
  static readonly makeLayer = (overrides?: Partial<SubstrateSchedulerDaemonConfig>) =>
    Layer.effect(
      SubstrateSchedulerDaemon,
      Effect.gen(function*() {
        const envCfg = yield* substrateSchedulerEnvConfig.pipe(Effect.orDie)
        const config: SubstrateSchedulerDaemonConfig = {
          ...envConfigToDaemonConfig(envCfg),
          ...overrides
        }
        const actionInvoke = yield* ActionInvokeService
        const autonomousSubstrate = yield* AutonomousSubstrateService
        const workspaceFunctions = yield* WorkspaceFunctionService
        const workspaceMachinesOpt = yield* Effect.serviceOption(WorkspaceMachineService)
        const desktopHostHubOpt = yield* Effect.serviceOption(DesktopHostHub)
        const dogfoodSystemsOpt = yield* Effect.serviceOption(DogfoodSystemsService)
        const rsiShiftRunnerOpt = yield* Effect.serviceOption(RsiAutonomousShiftRunner)
        const slackAgentOpt = yield* Effect.serviceOption(SlackAgentService)
        return yield* makeSubstrateSchedulerDaemon({
          config,
          actionInvoke,
          autonomousSubstrate,
          workspaceFunctions,
          workspaceMachines: Option.getOrUndefined(workspaceMachinesOpt),
          desktopHostHub: Option.getOrUndefined(desktopHostHubOpt),
          dogfoodSystems: Option.getOrUndefined(dogfoodSystemsOpt),
          rsiShiftRunner: Option.getOrUndefined(rsiShiftRunnerOpt),
          slackAgent: Option.getOrUndefined(slackAgentOpt)
        })
      })
    )

  static readonly layerFromEnv = SubstrateSchedulerDaemon.makeLayer()

  /**
   * Scoped daemon fiber activator wired via `Layer.effectDiscard` + `Effect.forkScoped`
   * when `OA_SUBSTRATE_SCHEDULER_ENABLED=1` (or `config.enabled === true`).
   */
  static readonly daemonFiberLayer = Layer.effectDiscard(
    Effect.gen(function*() {
      const daemon = yield* SubstrateSchedulerDaemon
      if (!daemon.config.enabled) {
        return
      }
      yield* daemon.startBackgroundLoop()
    })
  )
}
