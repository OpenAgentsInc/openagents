/**
 * Self-Driving Substrate Scheduler Single-Leader Lease, Tick Jitter/Backoff Bounds,
 * and USD Spend-Cutoff Circuit Breaker policy mirror (`#14557`).
 *
 * Canonical `#authority` source: `runtime/cloud/substrate-scheduler-leader-policy.coax`
 */
import type { CutoffDecisionKind } from "./autonomous-substrate.ts"

export const SCHED_MIN_LEASE_TTL_MS = 5_000
export const SCHED_MAX_LEASE_TTL_MS = 300_000
export const SCHED_MIN_TICK_MS = 1_000
export const SCHED_MAX_TICK_MS = 300_000
export const SCHED_MAX_BACKOFF_MS = 600_000
export const SCHED_MAX_JITTER_BPS = 2_500

export type SchedulerLeaderLeaseDecision =
  | "deny_invalid"
  | "acquire_new"
  | "renew_same_holder"
  | "failover_expired"
  | "held_by_other"

export type SchedulerCircuitBreakDecision =
  | "run"
  | "conserve_double"
  | "halt_cutoff"
  | "halt_no_lease"
  | "halt_failure_breaker"

/**
 * Mirror of `sched_admit_leader_lease` in `runtime/cloud/substrate-scheduler-leader-policy.coax`.
 */
export const admitSchedulerLeaderLease = (params: {
  readonly hasExisting: boolean
  readonly sameHolder: boolean
  readonly existingExpiresAtMs: number
  readonly nowMs: number
  readonly ttlMs: number
  readonly currentEpoch: number
}): SchedulerLeaderLeaseDecision => {
  const { hasExisting, sameHolder, existingExpiresAtMs, nowMs, ttlMs, currentEpoch } = params
  if (
    !Number.isFinite(ttlMs) ||
    ttlMs < SCHED_MIN_LEASE_TTL_MS ||
    ttlMs > SCHED_MAX_LEASE_TTL_MS
  ) {
    return "deny_invalid"
  }
  if (!Number.isFinite(nowMs) || nowMs < 0 || !Number.isFinite(currentEpoch) || currentEpoch < 0) {
    return "deny_invalid"
  }
  if (!hasExisting) {
    return "acquire_new"
  }
  if (!Number.isFinite(existingExpiresAtMs) || existingExpiresAtMs < 0) {
    return "deny_invalid"
  }
  if (sameHolder) {
    return "renew_same_holder"
  }
  if (nowMs >= existingExpiresAtMs) {
    return "failover_expired"
  }
  return "held_by_other"
}

/**
 * Mirror of `sched_next_fencing_epoch` in `runtime/cloud/substrate-scheduler-leader-policy.coax`.
 */
export const nextSchedulerFencingEpoch = (
  decision: SchedulerLeaderLeaseDecision,
  currentEpoch: number
): number => {
  if (decision === "acquire_new" || decision === "failover_expired") {
    if (!Number.isFinite(currentEpoch) || currentEpoch < 0) return 0
    return Math.trunc(currentEpoch) + 1
  }
  if (decision === "renew_same_holder") {
    if (!Number.isFinite(currentEpoch) || currentEpoch < 1) return 0
    return Math.trunc(currentEpoch)
  }
  return 0
}

/**
 * Mirror of `sched_compute_next_delay_ms` in `runtime/cloud/substrate-scheduler-leader-policy.coax`.
 */
export const computeSchedulerNextDelayMs = (params: {
  readonly baseMs: number
  readonly maxMs: number
  readonly consecutiveFailures: number
  readonly jitterBps: number
  readonly jitterSeedPct: number
}): number => {
  const { baseMs, maxMs, consecutiveFailures, jitterBps, jitterSeedPct } = params
  if (!Number.isFinite(baseMs) || baseMs < SCHED_MIN_TICK_MS || baseMs > SCHED_MAX_TICK_MS) {
    return 0
  }
  if (!Number.isFinite(maxMs) || maxMs < baseMs || maxMs > SCHED_MAX_BACKOFF_MS) {
    return 0
  }
  if (!Number.isFinite(consecutiveFailures) || consecutiveFailures < 0) {
    return 0
  }
  if (!Number.isFinite(jitterBps) || jitterBps < 0 || jitterBps > SCHED_MAX_JITTER_BPS) {
    return 0
  }
  if (!Number.isFinite(jitterSeedPct) || jitterSeedPct < 0 || jitterSeedPct > 100) {
    return 0
  }

  let delay = Math.trunc(baseMs)
  const cap = Math.trunc(maxMs)
  const failures = Math.trunc(consecutiveFailures)
  for (let i = 0; i < failures; i += 1) {
    delay = delay * 2
    if (delay >= cap) {
      return cap
    }
  }

  const maxJitter = Math.trunc((delay * Math.trunc(jitterBps)) / 10_000)
  const jitter = Math.trunc((maxJitter * Math.trunc(jitterSeedPct)) / 100)
  const out = delay + jitter
  return out > cap ? cap : out
}

export const cutoffDecisionToNumericCode = (decision: CutoffDecisionKind): number => {
  switch (decision) {
    case "ok":
      return 0
    case "cutoff_credit_event":
      return 1
    case "cutoff_balance_floor":
      return 2
    case "cutoff_tag_spend_cap":
      return 3
    case "cutoff_failure_streak":
      return 4
    case "soft_tier_70_warn":
      return 11
    case "soft_tier_85_conserve":
      return 12
  }
}

/**
 * Mirror of `sched_circuit_break_decision` in `runtime/cloud/substrate-scheduler-leader-policy.coax`.
 */
export const evaluateSchedulerCircuitBreaker = (params: {
  readonly holdsLease: boolean
  readonly cutoffDecision: CutoffDecisionKind
  readonly consecutiveFailures: number
  readonly maxConsecutiveFailures: number
}): SchedulerCircuitBreakDecision => {
  const { holdsLease, cutoffDecision, consecutiveFailures, maxConsecutiveFailures } = params
  if (!holdsLease) {
    return "halt_no_lease"
  }
  const code = cutoffDecisionToNumericCode(cutoffDecision)
  if (code >= 1 && code <= 4) {
    return "halt_cutoff"
  }
  if (maxConsecutiveFailures < 1 || consecutiveFailures >= maxConsecutiveFailures) {
    return "halt_failure_breaker"
  }
  if (code === 12) {
    return "conserve_double"
  }
  if (code === 0 || code === 11) {
    return "run"
  }
  return "halt_cutoff"
}
