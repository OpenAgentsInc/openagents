/**
 * Convex Serverless Persistence Bridge for `FleetTcoWakeupController` (`OO-22`).
 *
 * Persists Schmitt-trigger wakeup hysteresis state, latest signed `kind: 31991`
 * beacon, and recommended `tpu_overflow_pct` across stateless serverless cold starts.
 *
 * Strict Effect v4 (`0` `console.*`, `0` `Date.now()`, `0` `*Unsafe`, `0` `new Promise`).
 */
import { Effect } from "effect"
import type { SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import type { ConvexAdminClientApi } from "../ConvexAdminClient.ts"

export interface PersistedFleetWakeupState<TBeacon, TEval> {
  readonly armed: boolean
  readonly armedAtMs: number | null
  readonly lastAction: "disarmed" | "armed_emit" | "armed_hold"
  readonly currentTpuOverflowPct: number
  readonly beaconEmitCount: number
  readonly flexStartTriggerCount: number
  readonly latestBeacon: TBeacon | null
  readonly latestBeaconEvent: SignedNostrEvent | null
  readonly lastEvaluation: TEval | null
}

interface ConvexFleetWakeupDoc {
  readonly stateKey: string
  readonly armed: boolean
  readonly armedAtMs: number | null
  readonly lastAction: "disarmed" | "armed_emit" | "armed_hold"
  readonly currentTpuOverflowPct: number
  readonly beaconEmitCount: number
  readonly flexStartTriggerCount: number
  readonly latestBeaconJson: string | null
  readonly latestBeaconEventJson: string | null
  readonly lastEvaluationJson: string | null
  readonly updatedAtMs: number
}

const parseJsonOrNull = <T>(raw: string | null): T | null => {
  if (!raw || raw.trim().length === 0) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export const loadFleetTcoWakeupStateFromConvex = <TBeacon, TEval>(
  convex: Pick<ConvexAdminClientApi, "query" | "mutation">,
  stateKey = "singleton"
): Effect.Effect<PersistedFleetWakeupState<TBeacon, TEval> | null> =>
  convex
    .query<ConvexFleetWakeupDoc | null>("mesh:getFleetTcoWakeupStateInternal", { stateKey })
    .pipe(
      Effect.map((doc) =>
        doc === null
          ? null
          : {
              armed: doc.armed,
              armedAtMs: doc.armedAtMs,
              lastAction: doc.lastAction,
              currentTpuOverflowPct: doc.currentTpuOverflowPct,
              beaconEmitCount: doc.beaconEmitCount,
              flexStartTriggerCount: doc.flexStartTriggerCount,
              latestBeacon: parseJsonOrNull<TBeacon>(doc.latestBeaconJson),
              latestBeaconEvent: parseJsonOrNull<SignedNostrEvent>(doc.latestBeaconEventJson),
              lastEvaluation: parseJsonOrNull<TEval>(doc.lastEvaluationJson)
            }
      ),
      Effect.orElseSucceed(() => null)
    )

export const saveFleetTcoWakeupStateToConvex = <TBeacon, TEval>(
  convex: Pick<ConvexAdminClientApi, "query" | "mutation">,
  state: PersistedFleetWakeupState<TBeacon, TEval>,
  updatedAtMs: number,
  stateKey = "singleton"
): Effect.Effect<void> =>
  convex
    .mutation<ConvexFleetWakeupDoc>("mesh:saveFleetTcoWakeupStateInternal", {
      stateKey,
      armed: state.armed,
      armedAtMs: state.armedAtMs,
      lastAction: state.lastAction,
      currentTpuOverflowPct: state.currentTpuOverflowPct,
      beaconEmitCount: state.beaconEmitCount,
      flexStartTriggerCount: state.flexStartTriggerCount,
      latestBeaconJson: state.latestBeacon !== null ? JSON.stringify(state.latestBeacon) : null,
      latestBeaconEventJson:
        state.latestBeaconEvent !== null ? JSON.stringify(state.latestBeaconEvent) : null,
      lastEvaluationJson:
        state.lastEvaluation !== null ? JSON.stringify(state.lastEvaluation) : null,
      updatedAtMs
    })
    .pipe(Effect.ignore)
