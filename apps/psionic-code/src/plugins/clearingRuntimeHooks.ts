/**
 * Leaf Runtime Hook Registry for Session `x402` Clearing, `WalletSpendPolicyCard` Caps,
 * and `NIP-ATIF` (`kind:3198`) Lineage Registration (`TC-06`, `#14959`).
 *
 * Strictly a zero-local-import leaf module (`0` cycles under `check-architecture.mjs`,
 * `0` `FORBIDDEN_BUNDLE_STRINGS` under `verify:purity`).
 */
import type {
  AuthorPayoutSettlementDriver,
  AuthorRoyaltySweeper
} from "@openagentsinc/agent/clearing/authorRoyaltySweeper.ts"
import type { X402PaymentRailDriver } from "@openagentsinc/agent/clearing/x402Broker.ts"
import type { ModWorkerSupervisor } from "@openagentsinc/agent/plugin/modWorker.ts"
import type { RollbackToolRegistry } from "@openagentsinc/agent/plugin/rollbackRegistry.ts"
import type { NipAtifLineageV1 } from "@openagentsinc/shared/plugin-vnext.ts"

export interface WalletSpendPolicyCaps {
  readonly autoApproveMaxSats: number
  readonly maxSingleSendSats: number
  readonly dailySpendLimitSats: number
  readonly allowOnchainWithdraw?: boolean | undefined
  readonly spentLast24hSats?: number | undefined
  readonly remainingDailySats?: number | undefined
  readonly balanceSats?: number | undefined
  readonly initialized?: boolean | undefined
}

export interface LiveWalletClearingBridge {
  readonly isEnabled: () => boolean
  readonly getSpendPolicyCaps: () => WalletSpendPolicyCaps | undefined
  readonly subscribeSpendPolicy?:
    | ((listener: (caps: WalletSpendPolicyCaps) => void) => () => void)
    | undefined
  readonly getOptionalRailDriver?: (() => X402PaymentRailDriver | undefined) | undefined
  readonly getOptionalPayoutSettlementDriver?:
    | (() => AuthorPayoutSettlementDriver | undefined)
    | undefined
  readonly getSharedRoyaltySweeper?: (() => AuthorRoyaltySweeper | undefined) | undefined
}

let activeWalletClearingBridge: LiveWalletClearingBridge | undefined
const curatedAtifLineages = new Map<string, NipAtifLineageV1>()
const MAX_TRACKED_ATIF_LINEAGES = 256

export function registerLiveWalletClearingBridge(
  bridge: LiveWalletClearingBridge | undefined
): void {
  activeWalletClearingBridge = bridge
}

export function getLiveWalletClearingBridge(): LiveWalletClearingBridge | undefined {
  return activeWalletClearingBridge
}

export function recordCuratedAtifLineage(lineage: NipAtifLineageV1): void {
  if (
    !curatedAtifLineages.has(lineage.eventId) &&
    curatedAtifLineages.size >= MAX_TRACKED_ATIF_LINEAGES
  ) {
    const oldest = curatedAtifLineages.keys().next().value
    if (oldest !== undefined) {
      curatedAtifLineages.delete(oldest)
    }
  }
  curatedAtifLineages.set(lineage.eventId, lineage)
}

export function listCuratedAtifLineages(): ReadonlyArray<NipAtifLineageV1> {
  return [...curatedAtifLineages.values()]
}

const rollbackRegistryBySupervisor = new WeakMap<ModWorkerSupervisor, RollbackToolRegistry>()

export function bindSessionRollbackRegistryForSupervisor(
  supervisor: ModWorkerSupervisor,
  registry: RollbackToolRegistry
): void {
  rollbackRegistryBySupervisor.set(supervisor, registry)
}

export function resolveSessionRollbackRegistryForSupervisor(
  supervisor: ModWorkerSupervisor | undefined
): RollbackToolRegistry | undefined {
  return supervisor ? rollbackRegistryBySupervisor.get(supervisor) : undefined
}
