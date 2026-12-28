// Firm reason: 1 (Effuse SQL persistence adapter for GatewayV1Service — #15133 EC-M2c).
import { Effect } from "effect"
import {
  createIsolatedMemoryDbBundleEffect,
  D5_MIGRATIONS,
  makeGatewayV1EffuseStore,
  type GatewayAutoRechargeConfig,
  type GatewayTaskBudgetRecord,
  type GatewayUsageReceiptRecord,
  type GatewayV1Store,
  type GatewayV1StoreResult
} from "../domains/d4-d6-fleet-gateway-explorer/index.ts"

export type {
  GatewayAutoRechargeConfig,
  GatewayTaskBudgetRecord,
  GatewayUsageReceiptRecord,
  GatewayV1Store,
  GatewayV1StoreResult
}

export { makeGatewayV1EffuseStore }

export const makeGatewayV1MemoryStore = (): Effect.Effect<GatewayV1Store> =>
  Effect.gen(function* () {
    const mem = yield* createIsolatedMemoryDbBundleEffect(D5_MIGRATIONS).pipe(Effect.orDie)
    return makeGatewayV1EffuseStore({ db: mem.db, backend: "memory" })
  })
