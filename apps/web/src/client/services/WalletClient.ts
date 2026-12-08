import { Context, Data, Effect, Layer } from "effect"
import type { DesktopWalletIdeMethod } from "@openagentsinc/shared/electron-bridge.ts"
import type {
  DevWalletBackupStatus,
  DevWalletExitExport,
  DevWalletMobileRpcMethod,
  DevWalletP2mrSweepResult,
  DevWalletPayResponse,
  DevWalletQuoteResponse,
  DevWalletRail,
  DevWalletReceiptItem,
  DevWalletReceiveResponse,
  DevWalletStatus
} from "@openagentsinc/shared/wallet-bridge.ts"
import { isDevWalletUiEnabled } from "@openagentsinc/shared/workspace-flags.ts"
import { getInitialMobileMeta, invokeMobileRpcEffect, isMobileHost } from "./MobileBridge.ts"

export class DevWalletClientError extends Data.TaggedError("DevWalletClientError")<{
  readonly code: string
  readonly message: string
}> {}

export interface DevWalletClientShape {
  readonly status: () => Effect.Effect<DevWalletStatus, DevWalletClientError>
  readonly receive: (params: {
    readonly kind: DevWalletRail
    readonly amountSats?: number | undefined
    readonly description?: string | undefined
  }) => Effect.Effect<DevWalletReceiveResponse, DevWalletClientError>
  readonly quote: (params: {
    readonly destination: string
    readonly amountSats?: number | undefined
  }) => Effect.Effect<DevWalletQuoteResponse, DevWalletClientError>
  readonly pay: (params: {
    readonly destination: string
    readonly amountSats?: number | undefined
    readonly approved: boolean
    readonly reason?: string | undefined
    readonly idempotencyKey?: string | undefined
  }) => Effect.Effect<DevWalletPayResponse, DevWalletClientError>
  readonly history: () => Effect.Effect<ReadonlyArray<DevWalletReceiptItem>, DevWalletClientError>
  readonly backupStatus: () => Effect.Effect<DevWalletBackupStatus, DevWalletClientError>
  readonly exportExit: () => Effect.Effect<DevWalletExitExport, DevWalletClientError>
  readonly verifyP2mrSweep: (params: {
    readonly destAddress: string
    readonly balanceSat: number
    readonly feeSat: number
    readonly maxFeeBps?: number | undefined
  }) => Effect.Effect<DevWalletP2mrSweepResult, DevWalletClientError>
}

export class DevWalletClient extends Context.Service<DevWalletClient, DevWalletClientShape>()(
  "@openagentsinc/web/DevWalletClient"
) {}

export type DevWalletTransportAdapter = (
  desktopMethod: DesktopWalletIdeMethod,
  mobileMethod: DevWalletMobileRpcMethod,
  params?: Record<string, unknown>
) => Promise<Record<string, unknown>>

let testTransportAdapter: DevWalletTransportAdapter | null = null

export const setDevWalletTransportForTests = (adapter: DevWalletTransportAdapter | null): void => {
  testTransportAdapter = adapter
}

interface ElectronWindowWithIde {
  readonly oaDesktop?: {
    readonly ide?: {
      readonly invoke: (
        method: DesktopWalletIdeMethod,
        params?: Record<string, unknown>
      ) => Promise<Record<string, unknown>>
    }
  }
}

const invokePlatformWallet = (
  desktopMethod: DesktopWalletIdeMethod,
  mobileMethod: DevWalletMobileRpcMethod,
  params: Record<string, unknown> = {}
): Effect.Effect<Record<string, unknown>, DevWalletClientError> =>
  Effect.suspend(() => {
    if (!isDevWalletUiEnabled()) {
      return Effect.fail(
        new DevWalletClientError({
          code: "disabled",
          message: "Dev wallet feature flag is disabled."
        })
      )
    }

    if (testTransportAdapter) {
      const adapter = testTransportAdapter
      return Effect.tryPromise({
        try: () => adapter(desktopMethod, mobileMethod, params),
        catch: (err) =>
          new DevWalletClientError({
            code: "test_transport_failed",
            message: err instanceof Error ? err.message : String(err)
          })
      })
    }

    if (typeof window !== "undefined") {
      const electronIde = (window as unknown as ElectronWindowWithIde).oaDesktop?.ide
      if (electronIde && typeof electronIde.invoke === "function") {
        return Effect.tryPromise({
          try: () => electronIde.invoke(desktopMethod, params),
          catch: (err) =>
            new DevWalletClientError({
              code: "desktop_ipc_failed",
              message: err instanceof Error ? err.message : String(err)
            })
        })
      }

      if (isMobileHost()) {
        return invokeMobileRpcEffect<Record<string, unknown>>(mobileMethod, params).pipe(
          Effect.mapError(
            (err) =>
              new DevWalletClientError({
                code: "mobile_bridge_error",
                message: err.message
              })
          )
        )
      }
    }

    return Effect.fail(
      new DevWalletClientError({
        code: "no_native_wallet_host",
        message: "Wallet host available on Desktop, iOS, or Android dev builds."
      })
    )
  })

const inferTransportKind = (): DevWalletStatus["transport"] => {
  if (typeof window !== "undefined") {
    if ((window as unknown as ElectronWindowWithIde).oaDesktop?.ide) return "desktop-ipc"
    const meta = getInitialMobileMeta()
    if (meta?.os === "ios") return "ios-bridge"
    if (meta?.os === "android") return "android-bridge"
  }
  return "web-dev"
}

export const makeDevWalletClient = (): DevWalletClientShape => ({
  status: () =>
    invokePlatformWallet("wallet:status", "wallet.status").pipe(
      Effect.map((raw) => ({
        ok: raw["ok"] === true,
        status:
          raw["status"] === "ready" || raw["status"] === "not_ready" || raw["status"] === "disabled"
            ? raw["status"]
            : "not_ready",
        network:
          raw["network"] === "bitcoin" ||
          raw["network"] === "regtest" ||
          raw["network"] === "signet" ||
          raw["network"] === "testnet"
            ? raw["network"]
            : "regtest",
        balanceSats: typeof raw["balanceSats"] === "number" ? raw["balanceSats"] : 0,
        ...(typeof raw["sparkAddress"] === "string" ? { sparkAddress: raw["sparkAddress"] } : {}),
        dailyLimitSats: typeof raw["dailyLimitSats"] === "number" ? raw["dailyLimitSats"] : 20_000,
        dailySpentSats: typeof raw["dailySpentSats"] === "number" ? raw["dailySpentSats"] : 0,
        dailyRemainingSats:
          typeof raw["dailyRemainingSats"] === "number" ? raw["dailyRemainingSats"] : 20_000,
        transport:
          raw["transport"] === "desktop-ipc" ||
          raw["transport"] === "ios-bridge" ||
          raw["transport"] === "android-bridge" ||
          raw["transport"] === "web-dev"
            ? raw["transport"]
            : inferTransportKind(),
        ...(typeof raw["error"] === "string" ? { error: raw["error"] } : {})
      }))
    ),

  receive: (params) =>
    invokePlatformWallet("wallet:receive", "wallet.receive", {
      kind: params.kind,
      ...(params.amountSats !== undefined ? { amountSats: params.amountSats } : {}),
      ...(params.description !== undefined ? { description: params.description } : {})
    }).pipe(
      Effect.map((raw) => ({
        ok: raw["ok"] === true,
        kind:
          raw["kind"] === "lightning" || raw["kind"] === "bitcoin" || raw["kind"] === "spark"
            ? raw["kind"]
            : params.kind,
        paymentRequest: typeof raw["paymentRequest"] === "string" ? raw["paymentRequest"] : "",
        feeSats: typeof raw["feeSats"] === "number" ? raw["feeSats"] : 0,
        ...(typeof raw["error"] === "string" ? { error: raw["error"] } : {})
      }))
    ),

  quote: (params) =>
    invokePlatformWallet("wallet:quote", "wallet.quote", {
      destination: params.destination,
      ...(params.amountSats !== undefined ? { amountSats: params.amountSats } : {})
    }).pipe(
      Effect.map((raw) => ({
        ok: raw["ok"] === true,
        rail:
          raw["rail"] === "lightning" || raw["rail"] === "bitcoin" || raw["rail"] === "spark"
            ? raw["rail"]
            : "spark",
        recipient: typeof raw["recipient"] === "string" ? raw["recipient"] : params.destination,
        amountSats: typeof raw["amountSats"] === "number" ? raw["amountSats"] : 0,
        feeSats: typeof raw["feeSats"] === "number" ? raw["feeSats"] : 0,
        expiresAtSec: typeof raw["expiresAtSec"] === "number" ? raw["expiresAtSec"] : 0,
        highFeeWarning: raw["highFeeWarning"] === true,
        ...(typeof raw["error"] === "string" ? { error: raw["error"] } : {})
      }))
    ),

  pay: (params) =>
    invokePlatformWallet("wallet:pay", "wallet.pay", {
      destination: params.destination,
      ...(params.amountSats !== undefined ? { amountSats: params.amountSats } : {}),
      approved: params.approved,
      ...(params.reason !== undefined ? { reason: params.reason } : {}),
      ...(params.idempotencyKey !== undefined ? { idempotencyKey: params.idempotencyKey } : {})
    }).pipe(
      Effect.map((raw) => ({
        ok: raw["ok"] === true,
        status:
          raw["status"] === "sent" ||
          raw["status"] === "pending" ||
          raw["status"] === "refused_by_user" ||
          raw["status"] === "refused_by_policy" ||
          raw["status"] === "failed"
            ? raw["status"]
            : "failed",
        ...(typeof raw["paymentId"] === "string" ? { paymentId: raw["paymentId"] } : {}),
        ...(typeof raw["idempotencyUuid"] === "string"
          ? { idempotencyUuid: raw["idempotencyUuid"] }
          : {}),
        ...(typeof raw["amountSats"] === "number" ? { amountSats: raw["amountSats"] } : {}),
        ...(typeof raw["feeSats"] === "number" ? { feeSats: raw["feeSats"] } : {}),
        ...(typeof raw["error"] === "string" ? { error: raw["error"] } : {})
      }))
    ),

  history: () =>
    invokePlatformWallet("wallet:history", "wallet.history").pipe(
      Effect.map((raw) => {
        const list = Array.isArray(raw["receipts"]) ? raw["receipts"] : []
        return list.map((item) => {
          const r = item as Record<string, unknown>
          return {
            timestamp: typeof r["timestamp"] === "number" ? r["timestamp"] : 0,
            ...(typeof r["id"] === "string" ? { id: r["id"] } : {}),
            rail: typeof r["rail"] === "string" ? r["rail"] : "spark",
            ...(typeof r["recipient"] === "string" ? { recipient: r["recipient"] } : {}),
            amountSats: typeof r["amountSats"] === "number" ? r["amountSats"] : 0,
            feeSats: typeof r["feeSats"] === "number" ? r["feeSats"] : 0,
            outcome: typeof r["outcome"] === "string" ? r["outcome"] : "unknown",
            ...(typeof r["reason"] === "string" ? { reason: r["reason"] } : {})
          } satisfies DevWalletReceiptItem
        })
      })
    ),

  backupStatus: () =>
    invokePlatformWallet("wallet:backup-status", "wallet.backupStatus").pipe(
      Effect.map((raw) => ({
        ok: raw["ok"] === true,
        hasSeed: raw["hasSeed"] === true,
        custodyKind: typeof raw["custodyKind"] === "string" ? raw["custodyKind"] : "unknown",
        hasExitBackup: raw["hasExitBackup"] === true,
        ...(typeof raw["lastExitSyncSec"] === "number"
          ? { lastExitSyncSec: raw["lastExitSyncSec"] }
          : {})
      }))
    ),

  exportExit: () =>
    invokePlatformWallet("wallet:export-exit", "wallet.exportExit").pipe(
      Effect.map((raw) => ({
        ok: raw["ok"] === true,
        byteLength: typeof raw["byteLength"] === "number" ? raw["byteLength"] : 0,
        sha256Hex: typeof raw["sha256Hex"] === "string" ? raw["sha256Hex"] : "",
        exportedAtSec: typeof raw["exportedAtSec"] === "number" ? raw["exportedAtSec"] : 0,
        ...(typeof raw["error"] === "string" ? { error: raw["error"] } : {})
      }))
    ),

  verifyP2mrSweep: (params) =>
    invokePlatformWallet("wallet:verify-p2mr-sweep", "wallet.verifyP2mrSweep", {
      destAddress: params.destAddress,
      balanceSat: params.balanceSat,
      feeSat: params.feeSat,
      ...(params.maxFeeBps !== undefined ? { maxFeeBps: params.maxFeeBps } : {})
    }).pipe(
      Effect.map((raw) => ({
        ok: raw["ok"] === true,
        admitted: raw["admitted"] === true,
        verdict: typeof raw["verdict"] === "string" ? raw["verdict"] : "unknown",
        message: typeof raw["message"] === "string" ? raw["message"] : ""
      }))
    )
})

export const DevWalletClientLive: Layer.Layer<DevWalletClient> = Layer.succeed(
  DevWalletClient,
  makeDevWalletClient()
)
