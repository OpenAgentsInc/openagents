/**
 * Always-On Multi-Relay Host Wrapper for Sovereign Agent #4 (Dave) (#14984).
 *
 * Connects `DaveSovereignBrokerDaemon` (and optional co-located Share 2
 * `PolicyTreasurySigner` for single-host staging/dev) across the 6 canonical
 * public `NIP-65` Nostr relays via `MultiRelayPool`, exposes a secret-free
 * HTTP `/healthz` probe, and tears down all subscriptions & sockets cleanly.
 */
import http from "node:http"
import { decodeGroupCredential, decodeShareCredential } from "./credentials.ts"
import {
  DavePolicyLedger,
  DaveSovereignBrokerDaemon,
  type DavePolicyLedgerOptions
} from "./daveTraceBroker.ts"
import type { SovereignExplorerOutbox } from "./explorerOutbox.ts"
import {
  DEFAULT_SOVEREIGN_RELAY_URLS,
  MultiRelayPool,
  resolveNostrRelayTarget
} from "./multiRelayPool.ts"
import type { NostrRelayTarget } from "./nostrRelayClient.ts"
import {
  PolicyTreasurySigner,
  type SovereignTreasuryPolicyConfig
} from "./policyTreasurySigner.ts"
import {
  connectRealSparkSettlementRail,
  type SovereignSettlementRail
} from "./realSparkRail.ts"
import { SovereignCoreEngine } from "./sovereignCoreWasm.ts"
import type { LlmInferenceBackend } from "./x402ComputeBroker.ts"

export interface DaveDaemonHostOptions {
  readonly groupCredential: string
  readonly runnerShareCredential: string
  readonly policyShareCredential?: string | undefined
  readonly relayUrls?: ReadonlyArray<string> | undefined
  readonly relayTarget?: NostrRelayTarget | undefined
  readonly archiveDir?: string | undefined
  readonly explorerOutbox?: SovereignExplorerOutbox | undefined
  readonly explorerStateDir?: string | undefined
  readonly explorerIngestUrl?: string | undefined
  readonly enableExplorerRemoteFlush?: boolean | undefined
  readonly llmBackend?: LlmInferenceBackend | undefined
  readonly ledgerOptions?: DavePolicyLedgerOptions | undefined
  readonly policySignerIndex?: number | undefined
  readonly taprootPubkeyHex?: string | undefined
  readonly taprootAddress?: string | undefined
  readonly sparkAddress?: string | undefined
  readonly initialBalanceSats?: number | undefined
  readonly treasuryPolicy?: SovereignTreasuryPolicyConfig | undefined
  readonly settlementRail?: SovereignSettlementRail | undefined
  readonly sparkMnemonic?: string | undefined
  readonly sparkNetwork?: "mainnet" | "regtest" | undefined
  readonly sparkStorageDir?: string | undefined
  readonly reconnectIntervalMs?: number | undefined
  readonly healthHost?: string | undefined
  readonly healthPort?: number | undefined
  readonly core?: SovereignCoreEngine | undefined
}

export interface DaveDaemonHealthSnapshot {
  readonly ok: boolean
  readonly service: "oa-sovereign-dave-daemon"
  readonly npub: string
  readonly agentPubkeyHex: string
  readonly relaysConfigured: ReadonlyArray<string>
  readonly relaysConnected: ReadonlyArray<string>
  readonly coLocatedPolicySigner: boolean
  readonly sparkSettlementActive: boolean
  readonly sparkBalanceSats: number | null
  readonly uptimeSec: number
  readonly stats: {
    readonly activeQuotes: number
    readonly settledQuotes: number
    readonly purchasedTraces: number
    readonly dailyGlobalSatsToday: number
    readonly outboxPendingCount: number
    readonly outboxFlushedCount: number
  }
}

export interface RunningDaveDaemonHost {
  readonly npub: string
  readonly agentPubkeyHex: string
  readonly healthUrl: string | null
  readonly daemon: DaveSovereignBrokerDaemon
  readonly policySigner: PolicyTreasurySigner | null
  readonly ledger: DavePolicyLedger
  readonly explorerOutbox: SovereignExplorerOutbox
  readonly getHealth: () => DaveDaemonHealthSnapshot
  readonly stop: () => Promise<void>
}

export async function startDaveDaemonHost(
  options: DaveDaemonHostOptions
): Promise<RunningDaveDaemonHost> {
  const core = options.core ?? SovereignCoreEngine.loadSync()
  const relayUrls =
    options.relayUrls && options.relayUrls.length > 0
      ? [...options.relayUrls]
      : [...DEFAULT_SOVEREIGN_RELAY_URLS]

  const share = decodeShareCredential(options.runnerShareCredential)
  const group = decodeGroupCredential(options.groupCredential)
  const ledger = new DavePolicyLedger(options.ledgerOptions)

  let ownedPool: MultiRelayPool | null = null
  const relayTarget: NostrRelayTarget =
    options.relayTarget ??
    (ownedPool = await MultiRelayPool.connect({
      relayUrls,
      core,
      authSecretHex: share.transportSecretHex
    }))

  let ownedSparkRail: SovereignSettlementRail | null = null
  let activeSettlementRail: SovereignSettlementRail | undefined = options.settlementRail
  let resolvedSparkAddress = options.sparkAddress
  let resolvedInitialBalanceSats = options.initialBalanceSats
  if (!activeSettlementRail && options.sparkMnemonic?.trim()) {
    ownedSparkRail = await connectRealSparkSettlementRail({
      network: options.sparkNetwork ?? "mainnet",
      mnemonic: options.sparkMnemonic.trim(),
      ...(options.sparkStorageDir
        ? { storageDir: options.sparkStorageDir, inMemorySqlite: false }
        : { inMemorySqlite: true })
    })
    activeSettlementRail = ownedSparkRail
    resolvedSparkAddress = resolvedSparkAddress ?? (await ownedSparkRail.getSparkAddress())
    resolvedInitialBalanceSats =
      resolvedInitialBalanceSats ?? (await ownedSparkRail.syncAndGetBalanceSats())
  }

  let policySigner: PolicyTreasurySigner | null = null
  let policyPool: MultiRelayPool | null = null
  if (options.policyShareCredential) {
    const policyShare = decodeShareCredential(options.policyShareCredential)
    const policyTarget: NostrRelayTarget =
      options.relayTarget ??
      (policyPool = await MultiRelayPool.connect({
        relayUrls,
        core,
        authSecretHex: policyShare.transportSecretHex
      }))
    const { relay: policyRelay } = await resolveNostrRelayTarget(policyTarget, core, {
      authSecretHex: policyShare.transportSecretHex
    })
    let resolvedTaprootPubkeyHex = options.taprootPubkeyHex
    let resolvedTaprootAddress = options.taprootAddress
    if (!resolvedTaprootPubkeyHex || !resolvedTaprootAddress) {
      try {
        const profEvs = await policyRelay.queryEvents([
          { authors: [group.agentPubkeyHex], kinds: [38000] }
        ])
        const newestProf = [...profEvs].sort((a, b) => b.created_at - a.created_at)[0]
        if (newestProf) {
          const parsed = JSON.parse(newestProf.content) as {
            readonly taprootPubkeyHex?: string | undefined
            readonly taprootAddress?: string | undefined
          }
          if (!resolvedTaprootPubkeyHex && typeof parsed.taprootPubkeyHex === "string" && parsed.taprootPubkeyHex.length === 64) {
            resolvedTaprootPubkeyHex = parsed.taprootPubkeyHex
          }
          if (!resolvedTaprootAddress && typeof parsed.taprootAddress === "string" && parsed.taprootAddress.length > 0) {
            resolvedTaprootAddress = parsed.taprootAddress
          }
        }
      } catch {
        // Fall back to options/group defaults if relay profile lookup fails
      }
    }
    policySigner = new PolicyTreasurySigner({
      core,
      relay: policyRelay,
      group: options.groupCredential,
      share: options.policyShareCredential,
      taprootPubkeyHex: resolvedTaprootPubkeyHex ?? group.agentPubkeyHex,
      taprootAddress: resolvedTaprootAddress ?? `bc1p${group.agentPubkeyHex.slice(0, 58)}`,
      ...(resolvedSparkAddress ? { sparkAddress: resolvedSparkAddress } : {}),
      initialBalanceSats: resolvedInitialBalanceSats ?? 1_000,
      policy: options.treasuryPolicy ?? {
        allowanceSats: ledger.maxDailyGlobalSats,
        perOperationCapSats: ledger.maxPerTraceSats,
        feeCeilingSats: 25,
        reserveFloorSats: 0,
        warnAtBps: 7_500,
        conserveAtBps: 9_000,
        startsAtSec: Math.floor(Date.now() / 1000) - 60,
        expiresAtSec: Math.floor(Date.now() / 1000) + 365 * 86_400
      },
      ...(activeSettlementRail ? { settlementRail: activeSettlementRail } : {}),
      ...((options.explorerStateDir ?? options.archiveDir) ? { explorerStateDir: (options.explorerStateDir ?? options.archiveDir)! } : {}),
      ...(options.explorerIngestUrl !== undefined ? { explorerIngestUrl: options.explorerIngestUrl } : {}),
      ...(options.enableExplorerRemoteFlush !== undefined ? { enableExplorerRemoteFlush: options.enableExplorerRemoteFlush } : {}),
      customSpendValidator: ledger.createShare2SpendValidator()
    })
    policySigner.start()
    if (activeSettlementRail) {
      await policySigner.syncFromSettlementRail()
    }
  }

  const daemon = await DaveSovereignBrokerDaemon.start({
    relayTarget,
    groupCredential: options.groupCredential,
    runnerShareCredential: options.runnerShareCredential,
    ledger,
    explorerOutbox: options.explorerOutbox,
    explorerStateDir: options.explorerStateDir ?? options.archiveDir,
    explorerIngestUrl: options.explorerIngestUrl,
    enableExplorerRemoteFlush: options.enableExplorerRemoteFlush,
    llmBackend: options.llmBackend,
    archiveDir: options.archiveDir,
    policySignerIndex: options.policySignerIndex ?? 1,
    core
  })

  const reconnectMs = options.reconnectIntervalMs ?? 30_000
  let supervisorTimer: ReturnType<typeof setInterval> | null = null
  if (reconnectMs > 0 && (ownedPool || policyPool)) {
    supervisorTimer = setInterval(() => {
      void (async () => {
        try {
          if (ownedPool) await ownedPool.ensureConnectedRelays()
          if (policyPool) await policyPool.ensureConnectedRelays()
        } catch {
          // best-effort reconnect supervision
        }
      })()
    }, reconnectMs)
    supervisorTimer.unref()
  }

  const startedAtMs = Date.now()
  const getHealth = (): DaveDaemonHealthSnapshot => {
    const outboxStats = daemon.explorerOutbox.getStats()
    return {
      ok: true,
      service: "oa-sovereign-dave-daemon",
      npub: daemon.npub,
      agentPubkeyHex: daemon.agentPubkeyHex,
      relaysConfigured: relayUrls,
      relaysConnected: ownedPool ? ownedPool.activeRelayUrls : relayUrls,
      coLocatedPolicySigner: policySigner !== null,
      sparkSettlementActive: activeSettlementRail !== undefined,
      sparkBalanceSats: policySigner ? policySigner.getStatement().balanceSats : null,
      uptimeSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
      stats: {
        ...ledger.getStats(),
        outboxPendingCount: outboxStats.outboxPendingCount,
        outboxFlushedCount: outboxStats.outboxFlushedCount
      }
    }
  }

  let healthServer: http.Server | null = null
  let healthUrl: string | null = null
  if (options.healthPort !== undefined && options.healthPort >= 0) {
    const host = options.healthHost ?? "127.0.0.1"
    healthServer = http.createServer((req, res) => {
      if (req.url === "/healthz" || req.url === "/health" || req.url === "/") {
        const body = `${JSON.stringify(getHealth(), null, 2)}\n`
        res.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store"
        })
        res.end(body)
        return
      }
      res.writeHead(404, { "content-type": "application/json; charset=utf-8" })
      res.end('{"ok":false,"error":"not_found"}\n')
    })
    await new Promise<void>((resolve, reject) => {
      healthServer!.once("error", reject)
      healthServer!.listen(options.healthPort, host, () => {
        healthServer!.off("error", reject)
        resolve()
      })
    })
    const addr = healthServer.address()
    const boundPort = typeof addr === "object" && addr ? addr.port : options.healthPort
    healthUrl = `http://${host}:${boundPort}/healthz`
  }

  let stopped = false
  const stop = async (): Promise<void> => {
    if (stopped) return
    stopped = true
    if (supervisorTimer) {
      clearInterval(supervisorTimer)
      supervisorTimer = null
    }
    if (healthServer) {
      await new Promise<void>((resolve) => healthServer!.close(() => resolve()))
      healthServer = null
    }
    await daemon.stop()
    if (options.explorerOutbox) {
      options.explorerOutbox.cancelScheduledFlush()
    }
    if (policySigner) {
      policySigner.stop()
      policySigner = null
    }
    if (ownedSparkRail) {
      await ownedSparkRail.disconnect().catch(() => {})
      ownedSparkRail = null
    }
    if (policyPool) {
      policyPool.close()
      policyPool = null
    }
    if (ownedPool) {
      ownedPool.close()
      ownedPool = null
    }
  }

  return {
    npub: daemon.npub,
    agentPubkeyHex: daemon.agentPubkeyHex,
    healthUrl,
    daemon,
    policySigner,
    ledger,
    explorerOutbox: daemon.explorerOutbox,
    getHealth,
    stop
  }
}
