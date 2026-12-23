/**
 * Singleton Bitcoin / Spark wallet runtime bridge for Psionic Code.
 *
 * Keeps Frame #1 startup zero-latency:
 * - Reads synchronous cached wallet status on construction (zero WASM load).
 * - Lazily connects the Breez Spark SDK only when initialized or requested.
 * - Watches `state.json` / `policy.json` on disk (with `fs.watch` + unref'd
 *   polling fallback) so independent processes immediately see cached balance
 *   updates without opening a competing Spark SQLite connection.
 * - Provides `createDaemonProxiedWalletRuntime` so a TUI attached to a running
 *   `PsionicDaemonServer` routes all wallet actions & live SSE balance updates
 *   through the single daemon-owned Spark SQLite runtime (eliminating split-brain).
 */
import * as fs from "node:fs"
import { createRequire } from "node:module"
import * as path from "node:path"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import type { ExplorerTxKind } from "@openagentsinc/shared/explorer.ts"
import {
  computeSpentLast24hSats,
  createSparkWalletClient,
  deriveNip06KeypairFromMnemonic,
  formatWalletRailBadge,
  installBetterSqliteNodeCompat,
  isValidExplorerDisclosureLevel,
  normalizeWalletSpendPolicy,
  readCachedWalletStateSync,
  readExistingWalletSeedSync,
  readWalletPolicyFileSync,
  resolveWalletNetwork,
  resolveWalletPaths,
  type ExplorerDisclosureLevel,
  type Nip06AgentIdentity,
  type OnchainConfirmationSpeed,
  type SparkWalletApi,
  type SparkWalletRuntimeOptions,
  type WalletActionSource,
  type WalletPaymentItem,
  type WalletReceiveRequest,
  type WalletReceiveResult,
  type WalletSendQuote,
  type WalletSendRequest,
  type WalletSendResult,
  type WalletSpendPolicy,
  type WalletStatus,
  type WalletUnclaimedDeposit
} from "@openagentsinc/wallet"
import {
  attestClaimedDepositsForExplorer,
  attestOutboundWalletSendForExplorer,
  reconcileWalletPaymentsForExplorer,
  resolvePeerPaymentDestinationOnNostr
} from "./walletExplorerSync.ts"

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

export interface WalletRuntimeSendOptions {
  readonly destination: string
  readonly amountSats?: number | undefined
  readonly confirmationSpeed?: OnchainConfirmationSpeed | undefined
  readonly comment?: string | undefined
  readonly idempotencyKey?: string | undefined
  readonly source?: WalletActionSource | undefined
  readonly maxApprovedTotalSats?: number | undefined
  readonly maxApprovedFeeSats?: number | undefined
  readonly explorerPrivacy?: ExplorerDisclosureLevel | undefined
  readonly explorerTxKind?: ExplorerTxKind | undefined
  readonly explorerParentTxId?: string | null | undefined
  readonly explorerRecipientNpub?: string | undefined
  readonly explorerWorkKind?: string | undefined
  readonly explorerArtifactKey?: string | null | undefined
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
  send(options: WalletRuntimeSendOptions): Promise<WalletSendResult>
  listPayments(limit?: number): Promise<ReadonlyArray<WalletPaymentItem>>
  listUnclaimedDeposits(): Promise<ReadonlyArray<WalletUnclaimedDeposit>>
  claimDeposits(): Promise<ClaimAllDepositsSummary>
  getPolicy(): WalletSpendPolicy
  updatePolicy(patch: Partial<WalletSpendPolicy>): WalletSpendPolicy
  disconnect(): Promise<void>
  readonly effects?: WalletRuntimeDirectEffects | undefined
}

export interface WalletRuntimeDirectEffects {
  readonly refresh: () => Effect.Effect<WalletRuntimeSnapshot, Error>
  readonly createWallet: () => Effect.Effect<
    {
      readonly snapshot: WalletRuntimeSnapshot
      readonly mnemonic: string
      readonly newlyCreated: boolean
    },
    Error
  >
  readonly importWallet: (
    mnemonic: string,
    force?: boolean
  ) => Effect.Effect<WalletRuntimeSnapshot, Error>
  readonly revealMnemonic: () => Effect.Effect<string, Error>
  readonly receive: (request: WalletReceiveRequest) => Effect.Effect<WalletReceiveResult, Error>
  readonly prepareSend: (options: {
    readonly destination: string
    readonly amountSats?: number | undefined
    readonly confirmationSpeed?: OnchainConfirmationSpeed | undefined
    readonly comment?: string | undefined
    readonly source?: WalletActionSource | undefined
  }) => Effect.Effect<WalletSendQuote, Error>
  readonly send: (options: WalletRuntimeSendOptions) => Effect.Effect<WalletSendResult, Error>
  readonly listPayments: (limit?: number) => Effect.Effect<ReadonlyArray<WalletPaymentItem>, Error>
  readonly listUnclaimedDeposits: () => Effect.Effect<ReadonlyArray<WalletUnclaimedDeposit>, Error>
  readonly claimDeposits: () => Effect.Effect<ClaimAllDepositsSummary, Error>
  readonly disconnect: () => Effect.Effect<void>
}

export type WalletHostEffectRunner = <A, E>(eff: Effect.Effect<A, E>) => Promise<A>

let walletHostEffectRunner: WalletHostEffectRunner | undefined

export function registerWalletHostEffectRunner(runner: WalletHostEffectRunner | undefined): void {
  walletHostEffectRunner = runner
}

function runHostWalletEffect<A, E>(eff: Effect.Effect<A, E>): Promise<A> {
  if (!walletHostEffectRunner) {
    return Promise.reject(
      new Error(
        "PsionicWalletRuntime Promise bridge requires a host Effect boundary runner (use WalletRuntimeService or registerWalletHostEffectRunner)."
      )
    )
  }
  return walletHostEffectRunner(eff)
}

export interface WalletDaemonEventStreamHandle {
  readonly disconnect: () => void
}

export interface WalletDaemonClientLike {
  getWalletStatus(options?: { readonly sync?: boolean | undefined }): Promise<WalletRuntimeSnapshot>
  runWalletAction<T = unknown>(action: string, payload?: Record<string, unknown>): Promise<T>
  subscribeWalletEvents?: (options?: {
    readonly signal?: AbortSignal | undefined
    readonly onSnapshot?: ((snapshot: WalletRuntimeSnapshot) => void) | undefined
  }) => WalletDaemonEventStreamHandle
}

const DEFAULT_STATE_WATCH_POLL_MS = 1_500

type BreezLoaderResult =
  NonNullable<SparkWalletRuntimeOptions["loadSdkModule"]> extends () => Promise<infer M>
    ? M
    : unknown

/**
 * Locate a staged `@breeztech/breez-sdk-spark` Node/WASM/SQLite runtime shipped
 * alongside a standalone `bun build --compile` v0.5.0+ executable.
 *
 * Compiled v0.5.0+ binaries externalize `@breeztech/breez-sdk-spark` and stage
 * its `nodejs/` runtime (`index.js`, `breez_sdk_spark_wasm.js`,
 * `breez_sdk_spark_wasm_bg.wasm`, `storage/`, `tree-store/`) inside
 * `bin/breez-sdk-spark/` so `__dirname` resolves to a real on-disk directory
 * and dynamic `require("./storage/index.cjs")` + `better-sqlite3` (`node:sqlite`
 * compat) work on any end-user machine.
 */
export function resolveBundledBreezSdkEntryPath(): string | undefined {
  const candidates: Array<string> = []
  const bundledDir = process.env["OA_PSIONIC_BUNDLED_BIN_DIR"]?.trim()
  if (bundledDir) {
    candidates.push(path.join(bundledDir, "breez-sdk-spark", "index.js"))
  }
  if (process.execPath) {
    candidates.push(path.join(path.dirname(process.execPath), "breez-sdk-spark", "index.js"))
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate
      }
    } catch {
      // Try next candidate
    }
  }
  return undefined
}

function snapshotsDiffer(a: WalletRuntimeSnapshot, b: WalletRuntimeSnapshot): boolean {
  return (
    a.initialized !== b.initialized ||
    a.connected !== b.connected ||
    a.network !== b.network ||
    a.balanceSats !== b.balanceSats ||
    a.pendingReceiveSats !== b.pendingReceiveSats ||
    a.sparkAddress !== b.sparkAddress ||
    a.npub !== b.npub ||
    a.pubkeyHex !== b.pubkeyHex ||
    a.storageBackend !== b.storageBackend ||
    a.lastSyncedAtMs !== b.lastSyncedAtMs ||
    a.spentLast24hSats !== b.spentLast24hSats ||
    a.remainingDailySats !== b.remainingDailySats ||
    a.loading !== b.loading ||
    a.lastError !== b.lastError ||
    a.policy.autoApproveMaxSats !== b.policy.autoApproveMaxSats ||
    a.policy.maxSingleSendSats !== b.policy.maxSingleSendSats ||
    a.policy.dailySpendLimitSats !== b.policy.dailySpendLimitSats ||
    a.policy.allowOnchainWithdraw !== b.policy.allowOnchainWithdraw ||
    a.policy.explorerDisclosure !== b.policy.explorerDisclosure
  )
}

function readDiskSnapshotOverlay(
  current: WalletRuntimeSnapshot,
  paths: { readonly statePath: string; readonly policyPath: string; readonly seedPath: string }
): WalletRuntimeSnapshot | null {
  try {
    const diskState = readCachedWalletStateSync(paths.statePath)
    const policyFile = readWalletPolicyFileSync(paths.policyPath)
    const spentLast24hSats = computeSpentLast24hSats(policyFile.ledger, Date.now(), "policy_enforced")
    const remainingDailySats = Math.max(0, policyFile.policy.dailySpendLimitSats - spentLast24hSats)
    const matchingCache = diskState && diskState.network === current.network ? diskState : null
    const initialized =
      matchingCache?.initialized ??
      diskState?.initialized ??
      (current.initialized || fs.existsSync(paths.seedPath))

    const next: WalletRuntimeSnapshot = {
      ...current,
      initialized,
      balanceSats: matchingCache ? matchingCache.balanceSats : current.balanceSats,
      sparkAddress: matchingCache ? matchingCache.sparkAddress : current.sparkAddress,
      npub: diskState ? diskState.npub : current.npub,
      pubkeyHex: diskState ? diskState.pubkeyHex : current.pubkeyHex,
      storageBackend: diskState ? diskState.storageBackend : current.storageBackend,
      lastSyncedAtMs: matchingCache ? matchingCache.lastSyncedAtMs : current.lastSyncedAtMs,
      policy: policyFile.policy,
      spentLast24hSats,
      remainingDailySats
    }
    return snapshotsDiffer(current, next) ? next : null
  } catch {
    return null
  }
}

export function createPsionicWalletRuntime(options?: {
  readonly config?: SparkWalletRuntimeOptions | undefined
  readonly clientOverride?: SparkWalletApi | undefined
  /** Override disk state.json poll interval in ms (`0` disables polling fallback). */
  readonly stateWatchPollMs?: number | undefined
}): PsionicWalletRuntime {
  const bundledEntry = options?.config?.loadSdkModule
    ? undefined
    : resolveBundledBreezSdkEntryPath()
  const baseEnv = options?.config?.env
  const effectiveConfig: SparkWalletRuntimeOptions = {
    ...(options?.config ?? {}),
    ...(options?.config?.resolvePeerDestination
      ? {}
      : {
          resolvePeerDestination: ({ npub, pubkeyHex }) =>
            resolvePeerPaymentDestinationOnNostr({
              npub,
              pubkeyHex,
              env: baseEnv
            })
        }),
    ...(bundledEntry
      ? {
          loadSdkModule: async () => {
            installBetterSqliteNodeCompat()
            const req = createRequire(bundledEntry)
            return req(bundledEntry) as BreezLoaderResult
          }
        }
      : {})
  }
  const client: SparkWalletApi = options?.clientOverride ?? createSparkWalletClient(effectiveConfig)
  const listeners = new Set<WalletSnapshotListener>()
  const pollMs = options?.stateWatchPollMs ?? DEFAULT_STATE_WATCH_POLL_MS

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
  let fsWatcher: fs.FSWatcher | undefined
  let pollTimer: ReturnType<typeof setInterval> | undefined
  let disposed = false

  const emit = (next: WalletRuntimeSnapshot): WalletRuntimeSnapshot => {
    snapshot = next
    for (const listener of [...listeners]) {
      try {
        listener(snapshot)
      } catch {
        // Never allow a subscriber failure to interrupt wallet updates.
      }
    }
    return snapshot
  }

  const syncFromDiskCache = (): void => {
    if (disposed || snapshot.loading) return
    const updated = readDiskSnapshotOverlay(snapshot, client.paths)
    if (updated) {
      emit(updated)
    }
  }

  const attachFsWatcherIfDirExists = (): void => {
    if (disposed || fsWatcher) return
    const watchDir = client.paths.walletDir
    try {
      if (!fs.existsSync(watchDir)) return
      const stateBase = path.basename(client.paths.statePath)
      const policyBase = path.basename(client.paths.policyPath)
      const watcher = fs.watch(watchDir, { persistent: false }, (_eventType, filename) => {
        if (disposed) return
        if (
          filename === null ||
          filename === undefined ||
          String(filename) === stateBase ||
          String(filename) === policyBase
        ) {
          syncFromDiskCache()
        }
      })
      watcher.on("error", () => {
        try {
          watcher.close()
        } catch {
          // ignore
        }
        if (fsWatcher === watcher) fsWatcher = undefined
      })
      fsWatcher = watcher
    } catch {
      // fs.watch unavailable on this filesystem; unref'd polling fallback handles updates.
    }
  }

  const startStateWatcher = (): void => {
    if (disposed) return
    attachFsWatcherIfDirExists()
    if (!pollTimer && pollMs > 0) {
      pollTimer = setInterval(() => {
        if (!fsWatcher) attachFsWatcherIfDirExists()
        syncFromDiskCache()
      }, pollMs)
      pollTimer.unref?.()
    }
  }

  const stopStateWatcher = (): void => {
    if (fsWatcher) {
      try {
        fsWatcher.close()
      } catch {
        // ignore
      }
      fsWatcher = undefined
    }
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = undefined
    }
  }

  const resolveSigningIdentityEffect: Effect.Effect<Nip06AgentIdentity | null> = Effect.gen(
    function* () {
      const syncSeed = yield* Effect.sync(() => {
        try {
          return readExistingWalletSeedSync({
            ...effectiveConfig,
            walletDir: client.paths.walletDir
          })
        } catch {
          return null
        }
      })
      if (syncSeed?.mnemonic) {
        return deriveNip06KeypairFromMnemonic(syncSeed.mnemonic, 0)
      }
      const revealed = yield* Effect.option(client.revealMnemonic())
      if (Option.isSome(revealed) && revealed.value.trim().length > 0) {
        return yield* Effect.try({
          try: () => deriveNip06KeypairFromMnemonic(revealed.value, 0),
          catch: () => null
        }).pipe(Effect.orElseSucceed(() => null))
      }
      return null
    }
  )

  const refreshEffect = Effect.fn("WalletRuntime.refresh")(function* () {
    emit({ ...snapshot, loading: true, lastError: undefined })
    const status = yield* client.getStatus({ sync: true }).pipe(
      Effect.tapError((err) =>
        Effect.sync(() => {
          const msg = err instanceof Error ? err.message : String(err)
          emit({ ...snapshot, loading: false, lastError: msg })
        })
      )
    )
    const nextSnap = emit(buildSnapshot(status, { loading: false }))
    if (status.initialized) {
      yield* Effect.gen(function* () {
        const identity = yield* resolveSigningIdentityEffect
        if (!identity) return
        const paymentsOpt = yield* Effect.option(client.listPayments({ limit: 50 }))
        if (Option.isNone(paymentsOpt)) return
        yield* Effect.promise(() =>
          reconcileWalletPaymentsForExplorer({
            walletDir: client.paths.walletDir,
            identity,
            payments: paymentsOpt.value,
            policyDisclosure: status.policy.explorerDisclosure,
            transport: { env: effectiveConfig.env }
          })
        )
      }).pipe(Effect.ignore)
    }
    return nextSnap
  })

  const createWalletEffect = Effect.fn("WalletRuntime.createWallet")(function* () {
    emit({ ...snapshot, loading: true, lastError: undefined })
    return yield* client.initWallet().pipe(
      Effect.map((res) => ({
        snapshot: emit(buildSnapshot(res.status, { loading: false })),
        mnemonic: res.mnemonic,
        newlyCreated: res.newlyCreated
      })),
      Effect.tapError((err) =>
        Effect.sync(() => {
          const msg = err instanceof Error ? err.message : String(err)
          emit({ ...snapshot, loading: false, lastError: msg })
        })
      )
    )
  })

  const importWalletEffect = Effect.fn("WalletRuntime.importWallet")(function* (
    mnemonic: string,
    force = true
  ) {
    emit({ ...snapshot, loading: true, lastError: undefined })
    return yield* client.importMnemonic(mnemonic, { force }).pipe(
      Effect.map((status) => emit(buildSnapshot(status, { loading: false }))),
      Effect.tapError((err) =>
        Effect.sync(() => {
          const msg = err instanceof Error ? err.message : String(err)
          emit({ ...snapshot, loading: false, lastError: msg })
        })
      )
    )
  })

  const revealMnemonicEffect = Effect.fn("WalletRuntime.revealMnemonic")(() =>
    client.revealMnemonic()
  )

  const receiveEffect = Effect.fn("WalletRuntime.receive")(function* (
    request: WalletReceiveRequest
  ) {
    const result = yield* client.receive(request)
    yield* client.getStatus({ sync: false }).pipe(
      Effect.tap((status) => Effect.sync(() => emit(buildSnapshot(status)))),
      Effect.ignore
    )
    return result
  })

  const prepareSendEffect = Effect.fn("WalletRuntime.prepareSend")(
    (req: {
      readonly destination: string
      readonly amountSats?: number | undefined
      readonly confirmationSpeed?: OnchainConfirmationSpeed | undefined
      readonly comment?: string | undefined
      readonly source?: WalletActionSource | undefined
    }) =>
      client.prepareSend({
        destination: req.destination,
        amountSats: req.amountSats,
        confirmationSpeed: req.confirmationSpeed,
        comment: req.comment,
        source: req.source ?? "user_tui"
      })
  )

  const sendEffect = Effect.fn("WalletRuntime.send")(function* (req: WalletRuntimeSendOptions) {
    const sendReq: WalletSendRequest & {
      readonly maxApprovedTotalSats?: number | undefined
      readonly maxApprovedFeeSats?: number | undefined
    } = {
      destination: req.destination,
      amountSats: req.amountSats,
      confirmationSpeed: req.confirmationSpeed,
      comment: req.comment,
      idempotencyKey: req.idempotencyKey,
      source: req.source ?? "user_tui",
      ...(req.maxApprovedTotalSats !== undefined
        ? { maxApprovedTotalSats: req.maxApprovedTotalSats }
        : {}),
      ...(req.maxApprovedFeeSats !== undefined
        ? { maxApprovedFeeSats: req.maxApprovedFeeSats }
        : {})
    }
    const result = yield* client.send(sendReq)
    const cached = client.getCachedStatus()
    emit(buildSnapshot({ ...cached, balanceSats: result.balanceAfterSats }))
    yield* client.getStatus({ sync: false }).pipe(
      Effect.tap((status) => Effect.sync(() => emit(buildSnapshot(status)))),
      Effect.ignore
    )
    if (result.status !== "failed" && result.amountSats > 0) {
      yield* Effect.gen(function* () {
        const identity = yield* resolveSigningIdentityEffect
        if (!identity) return
        yield* Effect.promise(() =>
          attestOutboundWalletSendForExplorer({
            walletDir: client.paths.walletDir,
            identity,
            destination: req.destination,
            comment: req.comment,
            sendResult: result,
            policyDisclosure: client.getPolicy().explorerDisclosure,
            explicitPrivacy: req.explorerPrivacy,
            txKindOverride: req.explorerTxKind,
            parentTxId: req.explorerParentTxId,
            recipientNpubOverride: req.explorerRecipientNpub,
            workKindOverride: req.explorerWorkKind,
            artifactKeyOverride: req.explorerArtifactKey,
            transport: { env: effectiveConfig.env }
          })
        )
      }).pipe(Effect.ignore)
    }
    return result
  })

  const listPaymentsEffect = Effect.fn("WalletRuntime.listPayments")((limit = 25) =>
    client.listPayments({ limit })
  )

  const listUnclaimedDepositsEffect = Effect.fn("WalletRuntime.listUnclaimedDeposits")(() =>
    client.listUnclaimedDeposits()
  )

  const claimDepositsEffect = Effect.fn("WalletRuntime.claimDeposits")(function* () {
    const deposits = yield* client.listUnclaimedDeposits()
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
      const outcome = yield* client.claimDeposit({ txid: dep.txid, vout: dep.vout }).pipe(
        Effect.match({
          onSuccess: (res) => ({ ok: true as const, res }),
          onFailure: (err) => ({
            ok: false as const,
            error: err instanceof Error ? err.message : String(err)
          })
        })
      )
      if (outcome.ok) {
        claimed.push({
          txid: dep.txid,
          vout: dep.vout,
          paymentId: outcome.res.paymentId,
          amountSats: outcome.res.amountSats,
          feeSats: outcome.res.feeSats
        })
        claimedSats += outcome.res.amountSats
      } else {
        failed.push({ txid: dep.txid, vout: dep.vout, error: outcome.error })
      }
    }
    if (claimed.length > 0) {
      yield* Effect.gen(function* () {
        const identity = yield* resolveSigningIdentityEffect
        if (!identity) return
        yield* Effect.promise(() =>
          attestClaimedDepositsForExplorer({
            walletDir: client.paths.walletDir,
            identity,
            claimed,
            policyDisclosure: client.getPolicy().explorerDisclosure,
            transport: { env: effectiveConfig.env }
          })
        )
      }).pipe(Effect.ignore)
      yield* client.getStatus({ sync: true }).pipe(
        Effect.tap((status) => Effect.sync(() => emit(buildSnapshot(status)))),
        Effect.ignore
      )
    }
    return { claimed, failed, claimedSats } satisfies ClaimAllDepositsSummary
  })

  const disconnectEffect = Effect.fn("WalletRuntime.disconnect")(function* () {
    disposed = true
    stopStateWatcher()
    yield* client.disconnect().pipe(Effect.ignore)
    emit({ ...snapshot, connected: false, loading: false })
  })

  return {
    getSnapshot: () => snapshot,

    subscribe(listener: WalletSnapshotListener): () => void {
      disposed = false
      listeners.add(listener)
      startStateWatcher()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          stopStateWatcher()
        }
      }
    },

    getBadgeText: () =>
      formatWalletRailBadge({
        balanceSats: snapshot.balanceSats,
        initialized: snapshot.initialized,
        syncing: snapshot.loading
      }),

    refresh: () => runHostWalletEffect(refreshEffect()),
    createWallet: () => runHostWalletEffect(createWalletEffect()),
    importWallet: (mnemonic: string, force = true) =>
      runHostWalletEffect(importWalletEffect(mnemonic, force)),
    revealMnemonic: () => runHostWalletEffect(revealMnemonicEffect()),
    receive: (request: WalletReceiveRequest) => runHostWalletEffect(receiveEffect(request)),
    prepareSend: (req) => runHostWalletEffect(prepareSendEffect(req)),
    send: (req) => runHostWalletEffect(sendEffect(req)),
    listPayments: (limit = 25) => runHostWalletEffect(listPaymentsEffect(limit)),
    listUnclaimedDeposits: () => runHostWalletEffect(listUnclaimedDepositsEffect()),
    claimDeposits: () => runHostWalletEffect(claimDepositsEffect()),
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

    disconnect: () => {
      disposed = true
      stopStateWatcher()
      if (!snapshot.connected) {
        emit({ ...snapshot, connected: false, loading: false })
        return Promise.resolve()
      }
      return runHostWalletEffect(disconnectEffect())
    },

    effects: {
      refresh: () => refreshEffect().pipe(Effect.mapError(toWalletError)),
      createWallet: () => createWalletEffect().pipe(Effect.mapError(toWalletError)),
      importWallet: (mnemonic, force) =>
        importWalletEffect(mnemonic, force).pipe(Effect.mapError(toWalletError)),
      revealMnemonic: () => revealMnemonicEffect().pipe(Effect.mapError(toWalletError)),
      receive: (req) => receiveEffect(req).pipe(Effect.mapError(toWalletError)),
      prepareSend: (opts) => prepareSendEffect(opts).pipe(Effect.mapError(toWalletError)),
      send: (opts) => sendEffect(opts).pipe(Effect.mapError(toWalletError)),
      listPayments: (limit) => listPaymentsEffect(limit).pipe(Effect.mapError(toWalletError)),
      listUnclaimedDeposits: () =>
        listUnclaimedDepositsEffect().pipe(Effect.mapError(toWalletError)),
      claimDeposits: () => claimDepositsEffect().pipe(Effect.mapError(toWalletError)),
      disconnect: () => disconnectEffect()
    }
  }
}

function buildInitialProxySnapshot(config?: SparkWalletRuntimeOptions): WalletRuntimeSnapshot {
  const network = config?.network ?? resolveWalletNetwork(config?.env)
  const paths = resolveWalletPaths({ ...config, network })
  const diskState = readCachedWalletStateSync(paths.statePath)
  const policyFile = readWalletPolicyFileSync(paths.policyPath)
  const spentLast24hSats = computeSpentLast24hSats(policyFile.ledger, Date.now(), "policy_enforced")
  const remainingDailySats = Math.max(0, policyFile.policy.dailySpendLimitSats - spentLast24hSats)
  const matchingCache = diskState && diskState.network === network ? diskState : null
  const initialized =
    matchingCache?.initialized === true ||
    diskState?.initialized === true ||
    fs.existsSync(paths.seedPath)
  return {
    initialized,
    connected: false,
    network,
    balanceSats: matchingCache?.balanceSats ?? 0,
    sparkAddress: matchingCache?.sparkAddress ?? null,
    npub: diskState?.npub ?? null,
    pubkeyHex: diskState?.pubkeyHex ?? null,
    storageBackend: diskState?.storageBackend ?? null,
    lastSyncedAtMs: matchingCache?.lastSyncedAtMs ?? null,
    policy: policyFile.policy,
    spentLast24hSats,
    remainingDailySats,
    loading: false,
    storageDir: paths.storageDir
  }
}

/**
 * Create a lightweight `PsionicWalletRuntime` backed by a running
 * `PsionicDaemonServer` over `/api/wallet/*`.
 *
 * Never opens a second Spark SQLite connection or loads Breez WASM in the TUI
 * process; receives live balance updates from the daemon via SSE
 * (`/api/wallet/events`) with an unref'd polling fallback.
 */
export function createDaemonProxiedWalletRuntime(
  daemonClient: WalletDaemonClientLike,
  options?: {
    readonly initialSnapshot?: WalletRuntimeSnapshot | undefined
    readonly config?: SparkWalletRuntimeOptions | undefined
    readonly pollFallbackMs?: number | undefined
  }
): PsionicWalletRuntime {
  const listeners = new Set<WalletSnapshotListener>()
  let snapshot: WalletRuntimeSnapshot =
    options?.initialSnapshot ?? buildInitialProxySnapshot(options?.config)
  let eventStream: WalletDaemonEventStreamHandle | undefined
  let pollTimer: ReturnType<typeof setInterval> | undefined
  let disposed = false
  const pollFallbackMs = options?.pollFallbackMs ?? 3_000

  const emit = (next: WalletRuntimeSnapshot): WalletRuntimeSnapshot => {
    snapshot = next
    for (const listener of [...listeners]) {
      try {
        listener(snapshot)
      } catch {
        // Never allow subscriber failures to interrupt wallet updates.
      }
    }
    return snapshot
  }

  const startLiveSync = (): void => {
    if (disposed) return
    if (!eventStream && typeof daemonClient.subscribeWalletEvents === "function") {
      try {
        eventStream = daemonClient.subscribeWalletEvents({
          onSnapshot: (incoming) => {
            if (disposed) return
            if (snapshotsDiffer(snapshot, incoming)) {
              emit(incoming)
            }
          }
        })
      } catch {
        // Fallback polling below keeps badge synchronized if SSE fails.
      }
    }
    if (!pollTimer && pollFallbackMs > 0) {
      pollTimer = setInterval(() => {
        if (disposed) return
        void daemonClient
          .getWalletStatus({ sync: false })
          .then((incoming) => {
            if (!disposed && snapshotsDiffer(snapshot, incoming)) {
              emit(incoming)
            }
          })
          .catch(() => {})
      }, pollFallbackMs)
      pollTimer.unref?.()
    }
  }

  const stopLiveSync = (): void => {
    if (eventStream) {
      try {
        eventStream.disconnect()
      } catch {
        // ignore
      }
      eventStream = undefined
    }
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = undefined
    }
  }

  return {
    getSnapshot: () => snapshot,

    subscribe(listener: WalletSnapshotListener): () => void {
      disposed = false
      listeners.add(listener)
      startLiveSync()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          stopLiveSync()
        }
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
        const res = await daemonClient.runWalletAction<{
          readonly snapshot: WalletRuntimeSnapshot
        }>("refresh")
        return emit({ ...res.snapshot, loading: false, lastError: undefined })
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
        const res = await daemonClient.runWalletAction<{
          readonly snapshot: WalletRuntimeSnapshot
          readonly mnemonic: string
          readonly newlyCreated: boolean
        }>("create")
        const next = emit({ ...res.snapshot, loading: false, lastError: undefined })
        return { snapshot: next, mnemonic: res.mnemonic, newlyCreated: res.newlyCreated }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        emit({ ...snapshot, loading: false, lastError: msg })
        throw err
      }
    },

    async importWallet(mnemonic: string, force = true): Promise<WalletRuntimeSnapshot> {
      emit({ ...snapshot, loading: true, lastError: undefined })
      try {
        const res = await daemonClient.runWalletAction<{
          readonly snapshot: WalletRuntimeSnapshot
        }>("import", { mnemonic, force })
        return emit({ ...res.snapshot, loading: false, lastError: undefined })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        emit({ ...snapshot, loading: false, lastError: msg })
        throw err
      }
    },

    async revealMnemonic(): Promise<string> {
      const res = await daemonClient.runWalletAction<{ readonly mnemonic: string }>("reveal")
      return res.mnemonic
    },

    async receive(request: WalletReceiveRequest): Promise<WalletReceiveResult> {
      const res = await daemonClient.runWalletAction<{
        readonly result: WalletReceiveResult
        readonly snapshot?: WalletRuntimeSnapshot | undefined
      }>("receive", {
        method: request.method,
        ...(request.amountSats !== undefined ? { amountSats: request.amountSats } : {}),
        ...(request.description !== undefined ? { description: request.description } : {})
      })
      if (res.snapshot) emit(res.snapshot)
      return res.result
    },

    async prepareSend(req): Promise<WalletSendQuote> {
      const res = await daemonClient.runWalletAction<{ readonly quote: WalletSendQuote }>(
        "prepare_send",
        {
          destination: req.destination,
          ...(req.amountSats !== undefined ? { amountSats: req.amountSats } : {}),
          ...(req.confirmationSpeed !== undefined
            ? { confirmationSpeed: req.confirmationSpeed }
            : {}),
          ...(req.comment !== undefined ? { comment: req.comment } : {}),
          source: req.source ?? "user_tui"
        }
      )
      return res.quote
    },

    async send(req): Promise<WalletSendResult> {
      const res = await daemonClient.runWalletAction<{
        readonly result: WalletSendResult
        readonly snapshot?: WalletRuntimeSnapshot | undefined
      }>("send", {
        destination: req.destination,
        ...(req.amountSats !== undefined ? { amountSats: req.amountSats } : {}),
        ...(req.confirmationSpeed !== undefined
          ? { confirmationSpeed: req.confirmationSpeed }
          : {}),
        ...(req.comment !== undefined ? { comment: req.comment } : {}),
        ...(req.idempotencyKey !== undefined ? { idempotencyKey: req.idempotencyKey } : {}),
        ...(req.maxApprovedTotalSats !== undefined
          ? { maxApprovedTotalSats: req.maxApprovedTotalSats }
          : {}),
        ...(req.maxApprovedFeeSats !== undefined
          ? { maxApprovedFeeSats: req.maxApprovedFeeSats }
          : {}),
        ...(req.explorerPrivacy !== undefined ? { explorerPrivacy: req.explorerPrivacy } : {}),
        ...(req.explorerTxKind !== undefined ? { explorerTxKind: req.explorerTxKind } : {}),
        ...(req.explorerParentTxId !== undefined
          ? { explorerParentTxId: req.explorerParentTxId }
          : {}),
        ...(req.explorerRecipientNpub !== undefined
          ? { explorerRecipientNpub: req.explorerRecipientNpub }
          : {}),
        ...(req.explorerWorkKind !== undefined ? { explorerWorkKind: req.explorerWorkKind } : {}),
        ...(req.explorerArtifactKey !== undefined
          ? { explorerArtifactKey: req.explorerArtifactKey }
          : {}),
        source: req.source ?? "user_tui"
      })
      if (res.snapshot) {
        emit(res.snapshot)
      } else {
        emit({ ...snapshot, balanceSats: res.result.balanceAfterSats })
      }
      return res.result
    },

    async listPayments(limit = 25): Promise<ReadonlyArray<WalletPaymentItem>> {
      const res = await daemonClient.runWalletAction<{
        readonly payments: ReadonlyArray<WalletPaymentItem>
      }>("list_payments", { limit })
      return res.payments
    },

    async listUnclaimedDeposits(): Promise<ReadonlyArray<WalletUnclaimedDeposit>> {
      const res = await daemonClient.runWalletAction<{
        readonly deposits: ReadonlyArray<WalletUnclaimedDeposit>
      }>("list_unclaimed_deposits")
      return res.deposits
    },

    async claimDeposits(): Promise<ClaimAllDepositsSummary> {
      const res = await daemonClient.runWalletAction<{
        readonly summary: ClaimAllDepositsSummary
        readonly snapshot?: WalletRuntimeSnapshot | undefined
      }>("claim_deposits")
      if (res.snapshot) emit(res.snapshot)
      return res.summary
    },

    getPolicy: () => snapshot.policy,

    updatePolicy(patch: Partial<WalletSpendPolicy>): WalletSpendPolicy {
      const optimistic = normalizeWalletSpendPolicy({ ...snapshot.policy, ...patch })
      emit({
        ...snapshot,
        policy: optimistic,
        remainingDailySats: Math.max(0, optimistic.dailySpendLimitSats - snapshot.spentLast24hSats)
      })
      void daemonClient
        .runWalletAction<{
          readonly policy: WalletSpendPolicy
          readonly snapshot?: WalletRuntimeSnapshot | undefined
        }>("update_policy", { patch })
        .then((res) => {
          if (disposed) return
          if (res.snapshot) {
            emit(res.snapshot)
          } else {
            emit({
              ...snapshot,
              policy: res.policy,
              remainingDailySats: Math.max(
                0,
                res.policy.dailySpendLimitSats - snapshot.spentLast24hSats
              )
            })
          }
        })
        .catch(() => {})
      return optimistic
    },

    async disconnect(): Promise<void> {
      disposed = true
      stopLiveSync()
      emit({ ...snapshot, connected: false, loading: false })
    }
  }
}

const walletSseEncoder = new TextEncoder()

function walletJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  })
}

/**
 * HTTP/SSE request handler mounted inside `PsionicDaemonServer`'s authenticated
 * `fallbackWebHandler` when `walletCapabilities.walletEnabled` is true (`>= 0.5.0`).
 */
export async function handleDaemonWalletHttpRequest(
  request: Request,
  resolveRuntime: () => PsionicWalletRuntime = getPsionicWalletRuntime
): Promise<Response | null> {
  const url = new URL(request.url, "http://127.0.0.1")
  const pathname = url.pathname

  if (pathname === "/api/wallet/status" && request.method === "GET") {
    const rt = resolveRuntime()
    const sync = url.searchParams.get("sync") === "true"
    try {
      const snap = sync ? await rt.refresh() : rt.getSnapshot()
      return walletJsonResponse(snap, 200)
    } catch (err) {
      return walletJsonResponse({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  }

  if (pathname === "/api/wallet/events" && request.method === "GET") {
    const rt = resolveRuntime()
    let unsubscribe: (() => void) | undefined
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        let closed = false
        const close = (): void => {
          if (closed) return
          closed = true
          unsubscribe?.()
          unsubscribe = undefined
          try {
            controller.close()
          } catch {
            // Already closed
          }
        }
        const pushSnapshot = (snap: WalletRuntimeSnapshot): void => {
          if (closed) return
          try {
            controller.enqueue(
              walletSseEncoder.encode(`event: wallet/snapshot\ndata: ${JSON.stringify(snap)}\n\n`)
            )
          } catch {
            close()
          }
        }
        unsubscribe = rt.subscribe(pushSnapshot)
        controller.enqueue(walletSseEncoder.encode(": connected\n\n"))
        pushSnapshot(rt.getSnapshot())
        request.signal.addEventListener("abort", close, { once: true })
      },
      cancel: () => {
        unsubscribe?.()
        unsubscribe = undefined
      }
    })
    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no"
      }
    })
  }

  if (pathname === "/api/wallet/action" && request.method === "POST") {
    let rawBody: unknown
    try {
      rawBody = JSON.parse(await request.text())
    } catch {
      return walletJsonResponse({ message: "Malformed JSON body for /api/wallet/action" }, 400)
    }
    if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
      return walletJsonResponse({ message: "Invalid /api/wallet/action payload" }, 400)
    }
    const body = rawBody as { readonly action?: unknown; readonly payload?: unknown }
    const action = typeof body.action === "string" ? body.action.trim() : ""
    const payload =
      body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
        ? (body.payload as Record<string, unknown>)
        : {}

    const rt = resolveRuntime()
    try {
      switch (action) {
        case "refresh": {
          const snapshot = await rt.refresh()
          return walletJsonResponse({ snapshot })
        }
        case "create": {
          const created = await rt.createWallet()
          return walletJsonResponse(created)
        }
        case "import": {
          const mnemonic = typeof payload["mnemonic"] === "string" ? payload["mnemonic"] : ""
          const force = payload["force"] !== false
          const snapshot = await rt.importWallet(mnemonic, force)
          return walletJsonResponse({ snapshot })
        }
        case "reveal": {
          const mnemonic = await rt.revealMnemonic()
          return walletJsonResponse({ mnemonic })
        }
        case "receive": {
          const method = payload["method"] as WalletReceiveRequest["method"]
          const amountSats =
            typeof payload["amountSats"] === "number" ? payload["amountSats"] : undefined
          const description =
            typeof payload["description"] === "string" ? payload["description"] : undefined
          const result = await rt.receive({ method, amountSats, description })
          return walletJsonResponse({ result, snapshot: rt.getSnapshot() })
        }
        case "prepare_send": {
          const quote = await rt.prepareSend({
            destination: typeof payload["destination"] === "string" ? payload["destination"] : "",
            amountSats:
              typeof payload["amountSats"] === "number" ? payload["amountSats"] : undefined,
            confirmationSpeed:
              payload["confirmationSpeed"] === "fast" ||
              payload["confirmationSpeed"] === "medium" ||
              payload["confirmationSpeed"] === "slow"
                ? payload["confirmationSpeed"]
                : undefined,
            comment: typeof payload["comment"] === "string" ? payload["comment"] : undefined,
            source:
              payload["source"] === "agent_tool" ||
              payload["source"] === "cli" ||
              payload["source"] === "user_tui"
                ? payload["source"]
                : "user_tui"
          })
          return walletJsonResponse({ quote })
        }
        case "send": {
          const result = await rt.send({
            destination: typeof payload["destination"] === "string" ? payload["destination"] : "",
            amountSats:
              typeof payload["amountSats"] === "number" ? payload["amountSats"] : undefined,
            confirmationSpeed:
              payload["confirmationSpeed"] === "fast" ||
              payload["confirmationSpeed"] === "medium" ||
              payload["confirmationSpeed"] === "slow"
                ? payload["confirmationSpeed"]
                : undefined,
            comment: typeof payload["comment"] === "string" ? payload["comment"] : undefined,
            idempotencyKey:
              typeof payload["idempotencyKey"] === "string" ? payload["idempotencyKey"] : undefined,
            maxApprovedTotalSats:
              typeof payload["maxApprovedTotalSats"] === "number"
                ? payload["maxApprovedTotalSats"]
                : undefined,
            maxApprovedFeeSats:
              typeof payload["maxApprovedFeeSats"] === "number"
                ? payload["maxApprovedFeeSats"]
                : undefined,
            explorerPrivacy: isValidExplorerDisclosureLevel(payload["explorerPrivacy"])
              ? payload["explorerPrivacy"]
              : undefined,
            explorerTxKind:
              typeof payload["explorerTxKind"] === "string"
                ? (payload["explorerTxKind"] as ExplorerTxKind)
                : undefined,
            explorerParentTxId:
              typeof payload["explorerParentTxId"] === "string" ||
              payload["explorerParentTxId"] === null
                ? payload["explorerParentTxId"]
                : undefined,
            explorerRecipientNpub:
              typeof payload["explorerRecipientNpub"] === "string"
                ? payload["explorerRecipientNpub"]
                : undefined,
            explorerWorkKind:
              typeof payload["explorerWorkKind"] === "string"
                ? payload["explorerWorkKind"]
                : undefined,
            explorerArtifactKey:
              typeof payload["explorerArtifactKey"] === "string" ||
              payload["explorerArtifactKey"] === null
                ? payload["explorerArtifactKey"]
                : undefined,
            source:
              payload["source"] === "agent_tool" ||
              payload["source"] === "cli" ||
              payload["source"] === "user_tui"
                ? payload["source"]
                : "user_tui"
          })
          return walletJsonResponse({ result, snapshot: rt.getSnapshot() })
        }
        case "list_payments": {
          const limit = typeof payload["limit"] === "number" ? payload["limit"] : 25
          const payments = await rt.listPayments(limit)
          return walletJsonResponse({ payments })
        }
        case "list_unclaimed_deposits": {
          const deposits = await rt.listUnclaimedDeposits()
          return walletJsonResponse({ deposits })
        }
        case "claim_deposits": {
          const summary = await rt.claimDeposits()
          return walletJsonResponse({ summary, snapshot: rt.getSnapshot() })
        }
        case "update_policy": {
          const patch =
            payload["patch"] &&
            typeof payload["patch"] === "object" &&
            !Array.isArray(payload["patch"])
              ? (payload["patch"] as Partial<WalletSpendPolicy>)
              : {}
          const policy = rt.updatePolicy(patch)
          return walletJsonResponse({ policy, snapshot: rt.getSnapshot() })
        }
        default:
          return walletJsonResponse({ message: `Unknown wallet action '${action}'` }, 400)
      }
    } catch (err) {
      return walletJsonResponse({ message: err instanceof Error ? err.message : String(err) }, 500)
    }
  }

  return null
}

let singletonRuntime: PsionicWalletRuntime | undefined
let proxiedRuntime: PsionicWalletRuntime | undefined

export function getPsionicWalletRuntime(): PsionicWalletRuntime {
  if (proxiedRuntime) {
    return proxiedRuntime
  }
  if (!singletonRuntime) {
    singletonRuntime = createPsionicWalletRuntime()
  }
  return singletonRuntime
}

export function setDaemonProxiedWalletRuntime(
  daemonClient: WalletDaemonClientLike | undefined,
  initialSnapshot?: WalletRuntimeSnapshot
): PsionicWalletRuntime {
  const prev = proxiedRuntime
  if (!daemonClient) {
    proxiedRuntime = undefined
    void prev?.disconnect().catch(() => {})
    return getPsionicWalletRuntime()
  }
  proxiedRuntime = createDaemonProxiedWalletRuntime(daemonClient, { initialSnapshot })
  void prev?.disconnect().catch(() => {})
  return proxiedRuntime
}

export function setPsionicWalletRuntimeForTesting(runtime: PsionicWalletRuntime | undefined): void {
  proxiedRuntime = undefined
  singletonRuntime = runtime
}

export interface WalletRuntimeServiceShape {
  readonly runtime: PsionicWalletRuntime
  readonly getSnapshot: () => Effect.Effect<WalletRuntimeSnapshot>
  readonly refresh: () => Effect.Effect<WalletRuntimeSnapshot, Error>
  readonly createWallet: () => Effect.Effect<
    {
      readonly snapshot: WalletRuntimeSnapshot
      readonly mnemonic: string
      readonly newlyCreated: boolean
    },
    Error
  >
  readonly importWallet: (
    mnemonic: string,
    force?: boolean
  ) => Effect.Effect<WalletRuntimeSnapshot, Error>
  readonly revealMnemonic: () => Effect.Effect<string, Error>
  readonly receive: (request: WalletReceiveRequest) => Effect.Effect<WalletReceiveResult, Error>
  readonly prepareSend: (options: {
    readonly destination: string
    readonly amountSats?: number | undefined
    readonly confirmationSpeed?: OnchainConfirmationSpeed | undefined
    readonly comment?: string | undefined
    readonly source?: WalletActionSource | undefined
  }) => Effect.Effect<WalletSendQuote, Error>
  readonly send: (options: WalletRuntimeSendOptions) => Effect.Effect<WalletSendResult, Error>
  readonly listPayments: (limit?: number) => Effect.Effect<ReadonlyArray<WalletPaymentItem>, Error>
  readonly listUnclaimedDeposits: () => Effect.Effect<ReadonlyArray<WalletUnclaimedDeposit>, Error>
  readonly claimDeposits: () => Effect.Effect<ClaimAllDepositsSummary, Error>
  readonly getPolicy: () => Effect.Effect<WalletSpendPolicy>
  readonly updatePolicy: (patch: Partial<WalletSpendPolicy>) => Effect.Effect<WalletSpendPolicy>
  readonly disconnect: () => Effect.Effect<void>
}

export class WalletRuntimeService extends Context.Service<
  WalletRuntimeService,
  WalletRuntimeServiceShape
>()("@openagentsinc/psionic-code/WalletRuntimeService") {}

export class WalletRuntimeError extends Data.TaggedError("WalletRuntimeError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const toWalletError = (err: unknown): WalletRuntimeError =>
  err instanceof WalletRuntimeError
    ? err
    : new WalletRuntimeError({
        message: err instanceof Error ? err.message : String(err),
        cause: err
      })

export function makeWalletRuntimeServiceFromRuntime(
  runtime: PsionicWalletRuntime
): WalletRuntimeServiceShape {
  const direct = runtime.effects
  return WalletRuntimeService.of({
    runtime,
    getSnapshot: () => Effect.sync(() => runtime.getSnapshot()),
    refresh: () =>
      direct
        ? direct.refresh()
        : Effect.tryPromise({ try: () => runtime.refresh(), catch: toWalletError }),
    createWallet: () =>
      direct
        ? direct.createWallet()
        : Effect.tryPromise({ try: () => runtime.createWallet(), catch: toWalletError }),
    importWallet: (mnemonic, force) =>
      direct
        ? direct.importWallet(mnemonic, force)
        : Effect.tryPromise({
            try: () => runtime.importWallet(mnemonic, force),
            catch: toWalletError
          }),
    revealMnemonic: () =>
      direct
        ? direct.revealMnemonic()
        : Effect.tryPromise({ try: () => runtime.revealMnemonic(), catch: toWalletError }),
    receive: (req) =>
      direct
        ? direct.receive(req)
        : Effect.tryPromise({ try: () => runtime.receive(req), catch: toWalletError }),
    prepareSend: (opts) =>
      direct
        ? direct.prepareSend(opts)
        : Effect.tryPromise({ try: () => runtime.prepareSend(opts), catch: toWalletError }),
    send: (opts) =>
      direct
        ? direct.send(opts)
        : Effect.tryPromise({ try: () => runtime.send(opts), catch: toWalletError }),
    listPayments: (limit) =>
      direct
        ? direct.listPayments(limit)
        : Effect.tryPromise({ try: () => runtime.listPayments(limit), catch: toWalletError }),
    listUnclaimedDeposits: () =>
      direct
        ? direct.listUnclaimedDeposits()
        : Effect.tryPromise({ try: () => runtime.listUnclaimedDeposits(), catch: toWalletError }),
    claimDeposits: () =>
      direct
        ? direct.claimDeposits()
        : Effect.tryPromise({ try: () => runtime.claimDeposits(), catch: toWalletError }),
    getPolicy: () => Effect.sync(() => runtime.getPolicy()),
    updatePolicy: (patch) => Effect.sync(() => runtime.updatePolicy(patch)),
    disconnect: () =>
      direct ? direct.disconnect() : Effect.promise(() => runtime.disconnect()).pipe(Effect.ignore)
  })
}

export const makeWalletRuntimeLayer = (options?: {
  readonly runtime?: PsionicWalletRuntime | undefined
  readonly config?: SparkWalletRuntimeOptions | undefined
  readonly clientOverride?: SparkWalletApi | undefined
  readonly stateWatchPollMs?: number | undefined
  readonly closeOnScopeExit?: boolean | undefined
}): Layer.Layer<WalletRuntimeService> =>
  Layer.effect(
    WalletRuntimeService,
    Effect.gen(function* () {
      const runtime =
        options?.runtime ??
        (options?.config || options?.clientOverride || options?.stateWatchPollMs !== undefined
          ? createPsionicWalletRuntime(options)
          : getPsionicWalletRuntime())
      const service = makeWalletRuntimeServiceFromRuntime(runtime)
      if (
        options?.closeOnScopeExit === true ||
        (!options?.runtime && (options?.config || options?.clientOverride))
      ) {
        yield* Effect.addFinalizer(() => service.disconnect())
      }
      return service
    })
  )

export const WalletRuntimeDefaultLayer: Layer.Layer<WalletRuntimeService> = makeWalletRuntimeLayer()
