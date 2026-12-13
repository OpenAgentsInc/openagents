// Firm reason: 6 (Electron main-process WalletService Layer assembly & interactive dialog spend-approval handler for DesktopWalletRpcServer #OO-17).
import os from "node:os"
import path from "node:path"
import { Layer } from "effect"
import type { BrowserWindow } from "electron"
import {
  makeEnvSeedCustodyLayer,
  makeFakeSparkDriver,
  makeFileWalletLedgerLayer,
  makeSparkDriverNodeLayer,
  makeWalletServiceLayer,
  WalletPolicyWasmLive,
  type WalletNetwork,
  type WalletService
} from "@openagentsinc/wallet"
import type { DesktopLocalKeyManager } from "../localEncryptionKeyManager.ts"
import { isSmokeExitEnabled } from "../smoke/smokeEnv.ts"
import { makeDesktopWalletCustodyLayer } from "./desktopWalletCustody.ts"
import {
  defaultWalletControlFilePath,
  startDesktopWalletRpcServer,
  type DesktopWalletRpcHandle,
  type SpendApprovalPrompt
} from "./desktopWalletRpcServer.ts"

export const DEFAULT_DESKTOP_WALLET_DAILY_LIMIT_SATS = 20_000 as const

export interface BuildDesktopMainWalletLayerOptions {
  readonly localKeyManager?:
    | Pick<DesktopLocalKeyManager, "deriveStoreKey" | "isDisposed">
    | null
    | undefined
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly network?: WalletNetwork | undefined
  readonly dailyLimitSats?: number | undefined
  readonly storageDir?: string | undefined
  readonly ledgerDir?: string | undefined
}

function resolveWalletNetwork(
  explicit: WalletNetwork | undefined,
  env: NodeJS.ProcessEnv
): WalletNetwork {
  if (explicit) return explicit
  const raw = (env["OA_WALLET_NETWORK"] ?? "bitcoin").trim().toLowerCase()
  if (raw === "regtest") return "regtest"
  if (raw === "signet") return "signet"
  if (raw === "testnet") return "testnet"
  return "bitcoin"
}

/**
 * Builds the Electron main-process `WalletService` Effect Layer (`OO-17`):
 * - Uses `makeDesktopWalletCustodyLayer` when `localKeyManager` is active, falling back
 *   to `makeEnvSeedCustodyLayer` in headless/dev-keychain mode.
 * - Uses `makeSparkDriverNodeLayer` (`storageDir: ~/.openagents/wallet/spark`,
 *   `apiKey: BREEZ_API_KEY ?? SPARK_API_KEY`), or `makeFakeSparkDriver` ONLY when
 *   `OA_WALLET_FAKE_DRIVER === "1"`.
 * - Composes `WalletPolicyWasmLive` + `makeFileWalletLedgerLayer` +
 *   `makeWalletServiceLayer({ defaultDailyLimitSats: 20_000 })`.
 */
export function buildDesktopMainWalletLayer(
  opts: BuildDesktopMainWalletLayerOptions = {}
): Layer.Layer<WalletService, unknown, never> {
  const env = opts.env ?? process.env
  const homeDir = opts.homeDir ?? os.homedir()
  const network = resolveWalletNetwork(opts.network, env)
  const dailyLimitSats = opts.dailyLimitSats ?? DEFAULT_DESKTOP_WALLET_DAILY_LIMIT_SATS

  const hasActiveKeyManager = Boolean(opts.localKeyManager && !opts.localKeyManager.isDisposed())
  const custodyLayer = hasActiveKeyManager
    ? makeDesktopWalletCustodyLayer({
        keyManager: opts.localKeyManager!,
        homeDir
      })
    : makeEnvSeedCustodyLayer({
        network,
        env,
        allowEphemeral: network !== "bitcoin"
      })

  const useFakeDriver = env["OA_WALLET_FAKE_DRIVER"] === "1"
  const sparkStorageDir = opts.storageDir ?? path.join(homeDir, ".openagents", "wallet", "spark")
  const driverLayer = useFakeDriver
    ? makeFakeSparkDriver({
        network,
        initialBalanceSats: Number(env["OA_WALLET_FAKE_BALANCE_SATS"] ?? "25000"),
        feeSats: Number(env["OA_WALLET_FAKE_FEE_SATS"] ?? "0")
      }).layer
    : makeSparkDriverNodeLayer({
        network,
        storageDir: sparkStorageDir,
        apiKey: env["BREEZ_API_KEY"] ?? env["SPARK_API_KEY"]
      }).pipe(Layer.provide(custodyLayer))

  const ledgerDir = opts.ledgerDir ?? path.join(homeDir, ".openagents", "wallet", "ledger")
  const ledgerLayer = makeFileWalletLedgerLayer({ dir: ledgerDir })

  return makeWalletServiceLayer({ defaultDailyLimitSats: dailyLimitSats }).pipe(
    Layer.provideMerge(Layer.mergeAll(WalletPolicyWasmLive, driverLayer, ledgerLayer))
  )
}

export interface DesktopSpendApprovalHandlerOptions {
  readonly getPrimaryWindow: () => BrowserWindow | null
  readonly showMessageBox: (
    win: BrowserWindow,
    options: Electron.MessageBoxOptions
  ) => Promise<Electron.MessageBoxReturnValue>
  readonly isHeadless?: (() => boolean) | undefined
}

export function buildWalletSpendApprovalDialogOptions(
  prompt: SpendApprovalPrompt
): Electron.MessageBoxOptions {
  const totalSats = prompt.amountSats + prompt.feeSats
  return {
    type: "warning",
    buttons: ["Cancel", "Approve"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: "Approve Payment",
    message: `Approve ${prompt.amountSats.toLocaleString("en-US")} sats payment?`,
    detail: [
      `Amount: ${prompt.amountSats.toLocaleString("en-US")} sats`,
      `Fee: ${prompt.feeSats.toLocaleString("en-US")} sats`,
      `Total: ${totalSats.toLocaleString("en-US")} sats`,
      `Rail: ${prompt.rail}`,
      `Destination: ${prompt.destination}`,
      `Reason: ${prompt.reason}`
    ].join("\n")
  }
}

/**
 * Interactive Electron `dialog.showMessageBox` approval gate on the primary window.
 * Strictly fail-closed (`false`) when headless, when no live window exists, or when dismissed.
 */
export function createDesktopSpendApprovalHandler(
  opts: DesktopSpendApprovalHandlerOptions
): (prompt: SpendApprovalPrompt) => Promise<boolean> {
  return async (prompt: SpendApprovalPrompt): Promise<boolean> => {
    try {
      const headless =
        opts.isHeadless?.() ??
        (isSmokeExitEnabled() || process.env["SSH_CONNECTION"] === "1")
      if (headless) return false
      const win = opts.getPrimaryWindow()
      if (!win || win.isDestroyed()) return false
      const res = await opts.showMessageBox(win, buildWalletSpendApprovalDialogOptions(prompt))
      return res.response === 1
    } catch {
      return false
    }
  }
}

export interface StartDesktopMainWalletRpcOptions extends BuildDesktopMainWalletLayerOptions {
  readonly getPrimaryWindow: () => BrowserWindow | null
  readonly showMessageBox: (
    win: BrowserWindow,
    options: Electron.MessageBoxOptions
  ) => Promise<Electron.MessageBoxReturnValue>
  readonly isHeadless?: (() => boolean) | undefined
  readonly controlFilePath?: string | undefined
  readonly mirrorControlFilePaths?: ReadonlyArray<string> | undefined
  readonly platform?: NodeJS.Platform | undefined
}

export function resolveDesktopWalletControlFilePaths(opts?: {
  readonly platform?: NodeJS.Platform | undefined
  readonly homeDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly controlFilePath?: string | undefined
}): {
  readonly primary: string
  readonly mirrors: ReadonlyArray<string>
} {
  const platform = opts?.platform ?? process.platform
  const homeDir = opts?.homeDir ?? os.homedir()
  const env = opts?.env ?? process.env

  if (opts?.controlFilePath) {
    return { primary: opts.controlFilePath, mirrors: [] }
  }
  const primary = defaultWalletControlFilePath(platform, homeDir, env)
  if (env["CODER_FOREMAN_CONTROL_FILE"]?.trim()) {
    return { primary, mirrors: [] }
  }
  const xdgConfig = env["XDG_CONFIG_HOME"]?.trim() || path.join(homeDir, ".config")
  const openagentsConfigControl = path.join(xdgConfig, "openagents", "foreman-control.json")
  const mirrors =
    path.resolve(openagentsConfigControl) !== path.resolve(primary)
      ? [openagentsConfigControl]
      : []
  return { primary, mirrors }
}

export async function startDesktopMainWalletRpc(
  opts: StartDesktopMainWalletRpcOptions
): Promise<DesktopWalletRpcHandle> {
  const env = opts.env ?? process.env
  const homeDir = opts.homeDir ?? os.homedir()
  const dailyLimitSats = opts.dailyLimitSats ?? DEFAULT_DESKTOP_WALLET_DAILY_LIMIT_SATS
  const walletLayer = buildDesktopMainWalletLayer({
    localKeyManager: opts.localKeyManager,
    homeDir,
    env,
    network: opts.network,
    dailyLimitSats,
    storageDir: opts.storageDir,
    ledgerDir: opts.ledgerDir
  })
  const requestUserApproval = createDesktopSpendApprovalHandler({
    getPrimaryWindow: opts.getPrimaryWindow,
    showMessageBox: opts.showMessageBox,
    isHeadless: opts.isHeadless
  })
  const resolvedPaths = resolveDesktopWalletControlFilePaths({
    platform: opts.platform,
    homeDir,
    env,
    controlFilePath: opts.controlFilePath
  })
  return await startDesktopWalletRpcServer({
    walletLayer,
    dailyLimitSats,
    requestUserApproval,
    controlFilePath: resolvedPaths.primary,
    mirrorControlFilePaths: opts.mirrorControlFilePaths ?? resolvedPaths.mirrors
  })
}
