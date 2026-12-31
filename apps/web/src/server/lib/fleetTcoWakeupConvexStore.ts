/**
 * Effuse SQL Persistence Bridge for `FleetTcoWakeupController` (`OO-22`, `#15133`).
 *
 * Persists Schmitt-trigger wakeup hysteresis state, latest signed `kind: 31991`
 * beacon, and recommended `tpu_overflow_pct` in `fleet_tco_wakeup_state`.
 */
import type { DbApi } from "@openagentsinc/server-core/server"
import { Effect } from "effect"
import {
  loadFleetTcoWakeupStateSql,
  saveFleetTcoWakeupStateSql,
  type PersistedFleetWakeupStateRow
} from "../domains/d4-d6-fleet-gateway-explorer/index.ts"

export type PersistedFleetWakeupState<TBeacon, TEval> = PersistedFleetWakeupStateRow<TBeacon, TEval>

export const loadFleetTcoWakeupStateFromDb = <TBeacon, TEval>(
  db: DbApi,
  stateKey = "singleton"
): Effect.Effect<PersistedFleetWakeupState<TBeacon, TEval> | null> =>
  loadFleetTcoWakeupStateSql<TBeacon, TEval>(db, stateKey)

export const saveFleetTcoWakeupStateToDb = <TBeacon, TEval>(
  db: DbApi,
  state: PersistedFleetWakeupState<TBeacon, TEval>,
  updatedAtMs: number,
  stateKey = "singleton"
): Effect.Effect<void> => saveFleetTcoWakeupStateSql(db, state, updatedAtMs, stateKey)
