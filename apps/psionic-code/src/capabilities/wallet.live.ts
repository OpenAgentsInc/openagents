/**
 * Live `#capabilities/wallet` adapter enabled ONLY in Psionic Code `0.5.0+`
 * (`--conditions=psionic-wallet` and `__PSIONIC_FEATURE_WALLET__=true`).
 *
 * Physically absent (0 bytes) from `v0.2`, `v0.3`, and `v0.4.x` builds.
 */
import { formatSatsNumber, formatWalletRailBadge } from "@openagentsinc/wallet"
import { isWalletFeatureEnabled } from "../features.ts"
import { createWalletWorkspaceTools } from "../wallet/walletTools.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import {
  WalletRuntimeDefaultLayer,
  WalletRuntimeService,
  getPsionicWalletRuntime,
  handleDaemonWalletHttpRequest,
  makeWalletRuntimeLayer,
  makeWalletRuntimeServiceFromRuntime,
  setDaemonProxiedWalletRuntime,
  type WalletRuntimeServiceShape
} from "../wallet/walletRuntime.ts"
import type { WalletCapabilities } from "./wallet.types.ts"

export {
  WalletRuntimeDefaultLayer,
  WalletRuntimeService,
  makeWalletRuntimeLayer,
  makeWalletRuntimeServiceFromRuntime,
  type WalletRuntimeServiceShape
}

function effectivePsionicVersion(): string {
  return (
    process.env["PSIONIC_V05_VERSION_OVERRIDE"]?.trim() ||
    process.env["PSIONIC_V04_VERSION_OVERRIDE"]?.trim() ||
    PSIONIC_CODE_VERSION
  )
}

export const walletCapabilities: WalletCapabilities = {
  get walletEnabled(): boolean {
    return isWalletFeatureEnabled(effectivePsionicVersion())
  },

  getBuiltinSlashCommands() {
    if (!isWalletFeatureEnabled(effectivePsionicVersion())) return []
    return [
      {
        name: "wallet",
        kind: "local",
        description: "Open Bitcoin / Lightning / Spark wallet (send, receive, withdraw, policy)",
        argumentHint: "[overview|receive|send|history|policy]",
        submitImmediately: true,
        modal: "wallet"
      }
    ]
  },

  handleSlashCommand(args: string) {
    if (!isWalletFeatureEnabled(effectivePsionicVersion())) return undefined
    const tokens = args.trim().split(/\s+/).filter(Boolean)
    const sub = (tokens[0] ?? "").toLowerCase()
    const snap = getPsionicWalletRuntime().getSnapshot()
    const balLine = `Bitcoin Spark Wallet · ₿ ${formatSatsNumber(snap.balanceSats)} sats (${snap.network})`

    if (sub === "balance" || sub === "status") {
      const lines = [
        balLine,
        `Status: ${snap.initialized ? (snap.connected ? "Connected" : "Initialized (syncing)") : "Not initialized"}`,
        ...(snap.sparkAddress ? [`Spark address: ${snap.sparkAddress}`] : []),
        ...(snap.npub ? [`Identity (npub): ${snap.npub}`] : []),
        `Storage: ${snap.storageBackend ?? "not initialized"} (${snap.storageDir})`,
        `Agent policy: auto-approve <= ${formatSatsNumber(snap.policy.autoApproveMaxSats)} sats · max send ${formatSatsNumber(snap.policy.maxSingleSendSats)} sats · 24h limit ${formatSatsNumber(snap.policy.dailySpendLimitSats)} sats (remaining ${formatSatsNumber(snap.remainingDailySats)} sats)`
      ]
      return {
        kind: "output",
        text: lines.join("\n")
      }
    }

    const tabMap: Record<string, "overview" | "receive" | "send" | "history" | "policy"> = {
      overview: "overview",
      receive: "receive",
      recv: "receive",
      invoice: "receive",
      send: "send",
      pay: "send",
      withdraw: "send",
      history: "history",
      tx: "history",
      txs: "history",
      policy: "policy",
      limits: "policy",
      settings: "policy"
    }
    const initialTab = tabMap[sub] ?? "overview"
    return {
      kind: "output",
      text: `${balLine} — opening /wallet (${initialTab}).`,
      openModal: "wallet",
      modalArgs: initialTab,
      modalPayload: { initialTab }
    }
  },

  createWorkspaceTools(deps) {
    if (!isWalletFeatureEnabled(effectivePsionicVersion())) return []
    return createWalletWorkspaceTools({
      getRuntime: () => getPsionicWalletRuntime(),
      requestSpendApproval: (req) => deps.requestSpendApproval(req)
    })
  },

  async hydrateFooterBadge(onBadgeText, options) {
    if (!isWalletFeatureEnabled(effectivePsionicVersion())) return () => {}
    const rt = getPsionicWalletRuntime()
    const unsub = rt.subscribe((snapshot) => {
      onBadgeText(
        formatWalletRailBadge({
          balanceSats: snapshot.balanceSats,
          initialized: snapshot.initialized,
          syncing: snapshot.loading
        })
      )
    })
    const initialSnap = rt.getSnapshot()
    onBadgeText(
      formatWalletRailBadge({
        balanceSats: initialSnap.balanceSats,
        initialized: initialSnap.initialized,
        syncing: initialSnap.loading
      })
    )
    if (!options?.skipLiveSync && rt.getSnapshot().initialized) {
      await rt.refresh().catch(() => {})
    }
    return unsub
  },

  async loadWalletModalModule() {
    if (!isWalletFeatureEnabled(effectivePsionicVersion())) return undefined
    return import("../tui/modals/walletModal.ts")
  },

  async getRuntime() {
    if (!isWalletFeatureEnabled(effectivePsionicVersion())) return undefined
    return getPsionicWalletRuntime()
  },

  async handleDaemonRequest(request: Request) {
    if (!isWalletFeatureEnabled(effectivePsionicVersion())) return null
    return handleDaemonWalletHttpRequest(request)
  },

  async attachDaemonClient(options) {
    if (!isWalletFeatureEnabled(effectivePsionicVersion())) return false
    try {
      const { PsionicDaemonClient } = await import("../server/client.ts")
      const normalizedUrl = options.url.replace(/\/+$/, "")
      let client: InstanceType<typeof PsionicDaemonClient> | undefined
      if (options.token) {
        client = new PsionicDaemonClient({ url: normalizedUrl, token: options.token })
      } else {
        const fromState = PsionicDaemonClient.fromStateFile(options.daemonDir)
        if (fromState && fromState.url === normalizedUrl) {
          client = fromState
        } else {
          client = new PsionicDaemonClient({ url: normalizedUrl })
        }
      }
      const snap = await Promise.race([
        client.getWalletStatus({ sync: false }),
        new Promise<never>((_resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("wallet status probe timed out")), 2_000)
          timer.unref?.()
        })
      ])
      if (snap && typeof snap === "object" && typeof snap.balanceSats === "number") {
        setDaemonProxiedWalletRuntime(client, snap)
        return true
      }
      return false
    } catch {
      return false
    }
  },

  detachDaemonClient() {
    if (!isWalletFeatureEnabled(effectivePsionicVersion())) return
    setDaemonProxiedWalletRuntime(undefined)
  },

  async runWalletCli(argv: ReadonlyArray<string>) {
    if (!isWalletFeatureEnabled(effectivePsionicVersion())) {
      process.stderr.write("Wallet feature is disabled in this Psionic Code build.\n")
      return 2
    }
    const { runWalletCli } = await import("../modes/walletCli.ts")
    return runWalletCli(argv)
  }
}
