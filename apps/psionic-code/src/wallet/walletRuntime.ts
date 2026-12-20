/**
 * Singleton Bitcoin / Spark wallet runtime bridge for Psionic Code.
 *
 * Keeps Frame #1 startup zero-latency:
 * - Reads synchronous cached wallet status on construction (zero WASM load).
 * - Lazily connects the Breez Spark SDK only when initialized or requested.
 * - Broadcasts live balance updates so the under-rail `₿ <amount> sats` badge
 *   and `/wallet` modal stay synchronized with agentic tool calls and manual
 *   sends/receives.
 */
import { Effect } from "effect"
import {
  createSparkWalletClient,
  formatWalletRailBadge,
  type OnchainConfirmationSpeed,
  type SparkWalletApi,
  type SparkWalletRuntimeOptions,
  type WalletActionSource,
  type WalletPaymentItem,
  type WalletReceiveRequest,
  type WalletReceiveResult,
  type WalletSendQuote,
  type WalletSendResult,
  type WalletSpendPolicy,
  type WalletStatus,
  type WalletUnclaimedDeposit
} from "@openagentsinc/wallet"

export interface WalletRuntimeSnapshot extends WalletStatus {
  readonly loading: boolean
  readonly storageDir: string
  readonly lastError?: string | undefined
}

export type WalletSnapshotListener = (snapshot: WalletRuntimeSnapshot) => void

export interface ClaimAllDepositsSummary {
  readonly claimed: ReadonlyArray<{
    readonly txid: string
    readonly vout: number
    readonly paymentId: string
    readonly amountSats: number
    readonly feeSats: number
  }>
  readonly failed: ReadonlyArray<{
    readonly txid: string
    readonly vout: number
    readonly error: string
  }>
  readonly claimedSats: number
}

export interface PsionicWalletRuntime {
  getSnapshot(): WalletRuntimeSnapshot
  subscribe(listener: WalletSnapshotListener): () => void
  getBadgeText(): string
  refresh(): Promise<WalletRuntimeSnapshot>
  createWallet(): Promise<{
    readonly snapshot: WalletRuntimeSnapshot
    readonly mnemonic: string
    readonly newlyCreated: boolean
  }>
  importWallet(mnemonic: string, force?: boolean): Promise<WalletRuntimeSnapshot>
  revealMnemonic(): Promise<string>
  receive(request: WalletReceiveRequest): Promise<WalletReceiveResult>
  prepareSend(options: {
    readonly destination: string
    readonly amountSats?: number | undefined
    readonly confirmationSpeed?: OnchainConfirmationSpeed | undefined
    readonly comment?: string | undefined
    readonly source?: WalletActionSource | undefined
  }): Promise<WalletSendQuote>
  send(options: {
    readonly destination: string
    readonly amountSats?: number | undefined
    readonly confirmationSpeed?: OnchainConfirmationSpeed | undefined
    readonly comment?: string | undefined
    readonly idempotencyKey?: string | undefined
    readonly source?: WalletActionSource | undefined
  }): Promise<WalletSendResult>
  listPayments(limit?: number): Promise<ReadonlyArray<WalletPaymentItem>>
  listUnclaimedDeposits(): Promise<ReadonlyArray<WalletUnclaimedDeposit>>
  claimDeposits(): Promise<ClaimAllDepositsSummary>
  getPolicy(): WalletSpendPolicy
  updatePolicy(patch: Partial<WalletSpendPolicy>): WalletSpendPolicy
  disconnect(): Promise<void>
}

export function createPsionicWalletRuntime(options?: {
  readonly config?: SparkWalletRuntimeOptions | undefined
  readonly clientOverride?: SparkWalletApi | undefined
}): PsionicWalletRuntime {
  const client: SparkWalletApi =
    options?.clientOverride ?? createSparkWalletClient(options?.config)
  const listeners = new Set<WalletSnapshotListener>()

  const buildSnapshot = (
    status: WalletStatus,
    extra?: { readonly loading?: boolean; readonly lastError?: string | undefined }
  ): WalletRuntimeSnapshot => ({
    ...status,
    loading: extra?.loading ?? false,
    storageDir: client.paths.storageDir,
    lastError: extra?.lastError
  })

  let snapshot: WalletRuntimeSnapshot = buildSnapshot(client.getCachedStatus())

  const emit = (next: WalletRuntimeSnapshot): WalletRuntimeSnapshot => {
    snapshot = next
    for (const listener of listeners) {
      try {
        listener(snapshot)
      } catch {
        // Never allow a subscriber failure to interrupt wallet updates.
      }
    }
    return snapshot
  }

  return {
    getSnapshot: () => snapshot,

    subscribe(listener: WalletSnapshotListener): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    getBadgeText: () =>
      formatWalletRailBadge({
        balanceSats: snapshot.balanceSats,
        initialized: snapshot.initialized,
        syncing: snapshot.loading
      }),

    async refresh(): Promise<WalletRuntimeSnapshot> {
      emit({ ...snapshot, loading: true, lastError: undefined })
      try {
        const status = await Effect.runPromise(client.getStatus({ sync: true }))
        return emit(buildSnapshot(status, { loading: false }))
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        emit({ ...snapshot, loading: false, lastError: msg })
        throw err
      }
    },

    async createWallet(): Promise<{
      readonly snapshot: WalletRuntimeSnapshot
      readonly mnemonic: string
      readonly newlyCreated: boolean
    }> {
      emit({ ...snapshot, loading: true, lastError: undefined })
      try {
        const res = await Effect.runPromise(client.initWallet())
        const next = emit(buildSnapshot(res.status, { loading: false }))
        return {
          snapshot: next,
          mnemonic: res.mnemonic,
          newlyCreated: res.newlyCreated
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        emit({ ...snapshot, loading: false, lastError: msg })
        throw err
      }
    },

    async importWallet(mnemonic: string, force = true): Promise<WalletRuntimeSnapshot> {
      emit({ ...snapshot, loading: true, lastError: undefined })
      try {
        const status = await Effect.runPromise(client.importMnemonic(mnemonic, { force }))
        return emit(buildSnapshot(status, { loading: false }))
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        emit({ ...snapshot, loading: false, lastError: msg })
        throw err
      }
    },

    async revealMnemonic(): Promise<string> {
      return Effect.runPromise(client.revealMnemonic())
    },

    async receive(request: WalletReceiveRequest): Promise<WalletReceiveResult> {
      const result = await Effect.runPromise(client.receive(request))
      // Refresh cached address/status without failing the receive request.
      await Effect.runPromise(client.getStatus({ sync: false }))
        .then((status) => emit(buildSnapshot(status)))
        .catch(() => {})
      return result
    },

    async prepareSend(req): Promise<WalletSendQuote> {
      return Effect.runPromise(
        client.prepareSend({
          destination: req.destination,
          amountSats: req.amountSats,
          confirmationSpeed: req.confirmationSpeed,
          comment: req.comment,
          source: req.source ?? "user_tui"
        })
      )
    },

    async send(req): Promise<WalletSendResult> {
      const result = await Effect.runPromise(
        client.send({
          destination: req.destination,
          amountSats: req.amountSats,
          confirmationSpeed: req.confirmationSpeed,
          comment: req.comment,
          idempotencyKey: req.idempotencyKey,
          source: req.source ?? "user_tui"
        })
      )
      // Immediately update badge balance & daily spend from live status
      const cached = client.getCachedStatus()
      emit(
        buildSnapshot({
          ...cached,
          balanceSats: result.balanceAfterSats
        })
      )
      await Effect.runPromise(client.getStatus({ sync: false }))
        .then((status) => emit(buildSnapshot(status)))
        .catch(() => {})
      return result
    },

    async listPayments(limit = 25): Promise<ReadonlyArray<WalletPaymentItem>> {
      return Effect.runPromise(client.listPayments({ limit }))
    },

    async listUnclaimedDeposits(): Promise<ReadonlyArray<WalletUnclaimedDeposit>> {
      return Effect.runPromise(client.listUnclaimedDeposits())
    },

    async claimDeposits(): Promise<ClaimAllDepositsSummary> {
      const deposits = await Effect.runPromise(client.listUnclaimedDeposits())
      const claimed: Array<{
        readonly txid: string
        readonly vout: number
        readonly paymentId: string
        readonly amountSats: number
        readonly feeSats: number
      }> = []
      const failed: Array<{
        readonly txid: string
        readonly vout: number
        readonly error: string
      }> = []
      let claimedSats = 0
      for (const dep of deposits) {
        try {
          const res = await Effect.runPromise(
            client.claimDeposit({ txid: dep.txid, vout: dep.vout })
          )
          claimed.push({
            txid: dep.txid,
            vout: dep.vout,
            paymentId: res.paymentId,
            amountSats: res.amountSats,
            feeSats: res.feeSats
          })
          claimedSats += res.amountSats
        } catch (err) {
          failed.push({
            txid: dep.txid,
            vout: dep.vout,
            error: err instanceof Error ? err.message : String(err)
          })
        }
      }
      if (claimed.length > 0) {
        await Effect.runPromise(client.getStatus({ sync: true }))
          .then((status) => emit(buildSnapshot(status)))
          .catch(() => {})
      }
      return { claimed, failed, claimedSats }
    },

    getPolicy: () => client.getPolicy(),

    updatePolicy(patch: Partial<WalletSpendPolicy>): WalletSpendPolicy {
      const updated = client.updatePolicy(patch)
      emit({
        ...snapshot,
        policy: updated,
        remainingDailySats: Math.max(0, updated.dailySpendLimitSats - snapshot.spentLast24hSats)
      })
      return updated
    },

    async disconnect(): Promise<void> {
      await Effect.runPromise(client.disconnect())
      emit({ ...snapshot, connected: false, loading: false })
    }
  }
}

let singletonRuntime: PsionicWalletRuntime | undefined

export function getPsionicWalletRuntime(): PsionicWalletRuntime {
  if (!singletonRuntime) {
    singletonRuntime = createPsionicWalletRuntime()
  }
  return singletonRuntime
}

export function setPsionicWalletRuntimeForTesting(
  runtime: PsionicWalletRuntime | undefined
): void {
  singletonRuntime = runtime
}
