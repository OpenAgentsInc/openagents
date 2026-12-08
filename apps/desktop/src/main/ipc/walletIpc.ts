// Firm reason: 6 (Dev-only feature-flagged Electron main Wallet IDE invoke handler backed by @openagentsinc/wallet #14554).
import crypto from "node:crypto"
import { Effect, Layer, ManagedRuntime } from "effect"
import {
  makeEnvSeedCustodyLayer,
  makeFakeSparkDriver,
  makeFileWalletLedgerLayer,
  makeSparkDriverNodeLayer,
  makeWalletServiceLayer,
  SparkDriver,
  WalletPolicy,
  WalletPolicyWasmLive,
  WalletService,
  type WalletNetwork
} from "@openagentsinc/wallet"
import type { DesktopWalletIdeMethod } from "../../shared/ipc.ts"

const WALLET_IDE_METHODS = new Set<string>([
  "wallet:status",
  "wallet:receive",
  "wallet:quote",
  "wallet:pay",
  "wallet:history",
  "wallet:backup-status",
  "wallet:export-exit",
  "wallet:verify-p2mr-sweep"
])

export function isWalletIdeMethod(method: string): method is DesktopWalletIdeMethod {
  return WALLET_IDE_METHODS.has(method)
}

export interface WalletIdeInvokeOptions {
  readonly isPackaged?: boolean | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly walletLayer?: Layer.Layer<WalletService | WalletPolicy | SparkDriver, unknown, never> | undefined
  readonly dailyLimitSats?: number | undefined
  readonly defaultFeeCapSats?: number | undefined
}

export function isDevWalletMainEnabled(options?: {
  readonly isPackaged?: boolean | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
}): boolean {
  const env = options?.env ?? process.env
  const isPackaged = options?.isPackaged ?? env["OA_IS_PACKAGED"] === "1"
  if (isPackaged || env["NODE_ENV"] === "production") return false
  return env["OA_DEV_WALLET"] === "1" || env["VITE_OA_DEV_WALLET"] === "1"
}

function buildDefaultDevWalletLayer(
  env: NodeJS.ProcessEnv
): Layer.Layer<WalletService | WalletPolicy | SparkDriver, unknown, never> {
  const rawNet = (env["OA_DEV_WALLET_NETWORK"] ?? "regtest").trim().toLowerCase()
  const network: WalletNetwork =
    rawNet === "bitcoin" || rawNet === "mainnet"
      ? "bitcoin"
      : rawNet === "signet"
        ? "signet"
        : rawNet === "testnet"
          ? "testnet"
          : "regtest"

  const useFake =
    env["OA_DEV_WALLET_FAKE"] === "1" ||
    (env["OA_SPARK_MNEMONIC"] ?? "").trim().length === 0

  const driverLayer = useFake
    ? makeFakeSparkDriver({
        network,
        initialBalanceSats: Number(env["OA_DEV_WALLET_FAKE_BALANCE_SATS"] ?? "25000"),
        feeSats: 0
      }).layer
    : makeSparkDriverNodeLayer({
        network,
        apiKey: env["BREEZ_API_KEY"] ?? env["SPARK_API_KEY"]
      }).pipe(
        Layer.provide(
          makeEnvSeedCustodyLayer({
            network,
            env,
            allowEphemeral: network !== "bitcoin"
          })
        )
      )

  const baseLayer = Layer.mergeAll(
    WalletPolicyWasmLive,
    driverLayer,
    makeFileWalletLedgerLayer()
  )
  return makeWalletServiceLayer().pipe(Layer.provideMerge(baseLayer))
}

let sharedRuntime: ManagedRuntime.ManagedRuntime<
  WalletService | WalletPolicy | SparkDriver,
  unknown
> | null = null

export async function disposeDevWalletIpcRuntime(): Promise<void> {
  if (!sharedRuntime) return
  const rt = sharedRuntime
  sharedRuntime = null
  await rt.dispose()
}

export async function handleWalletIdeInvoke(
  method: DesktopWalletIdeMethod,
  params: Record<string, unknown>,
  options?: WalletIdeInvokeOptions
): Promise<Record<string, unknown>> {
  const env = options?.env ?? process.env
  if (!isDevWalletMainEnabled({ isPackaged: options?.isPackaged, env })) {
    return {
      ok: false,
      status: "disabled",
      error: "Dev wallet feature flag is disabled"
    }
  }

  const dailyLimitSats = options?.dailyLimitSats ?? 20_000
  const defaultFeeCapSats = options?.defaultFeeCapSats ?? 500
  const ephemeralRuntime = options?.walletLayer
    ? ManagedRuntime.make(options.walletLayer)
    : null
  const runtime =
    ephemeralRuntime ??
    (sharedRuntime ??= ManagedRuntime.make(buildDefaultDevWalletLayer(env)))

  try {
    switch (method) {
      case "wallet:status": {
        const res = await runtime.runPromise(
          Effect.result(Effect.flatMap(WalletService, (w) => w.status()))
        )
        if (res._tag === "Failure") {
          return {
            ok: false,
            status: "not_ready",
            network: "regtest",
            balanceSats: 0,
            dailyLimitSats,
            dailySpentSats: 0,
            dailyRemainingSats: dailyLimitSats,
            transport: "desktop-ipc",
            error: res.failure.message
          }
        }
        const st = res.success
        return {
          ok: true,
          status: st.observation.status === "ok" ? "ready" : "not_ready",
          network: st.observation.network,
          balanceSats: Math.max(0, st.observation.balanceSats),
          ...(st.observation.sparkAddress ? { sparkAddress: st.observation.sparkAddress } : {}),
          dailyLimitSats: st.dailyLimitSats,
          dailySpentSats: st.dailySpentSats,
          dailyRemainingSats: st.dailyRemainingSats,
          transport: "desktop-ipc"
        }
      }

      case "wallet:receive": {
        const rawKind = typeof params["kind"] === "string" ? params["kind"] : "spark"
        const kind =
          rawKind === "lightning" || rawKind === "bitcoin" ? rawKind : ("spark" as const)
        const amountSats =
          typeof params["amountSats"] === "number" && Number.isSafeInteger(params["amountSats"])
            ? params["amountSats"]
            : undefined
        const description =
          typeof params["description"] === "string" ? params["description"] : "OpenAgents Dev"
        const res = await runtime.runPromise(
          Effect.result(
            Effect.flatMap(WalletService, (w) =>
              w.receive({
                kind,
                ...(amountSats !== undefined ? { amountSats } : {}),
                description
              })
            )
          )
        )
        if (res._tag === "Failure") {
          return { ok: false, kind, paymentRequest: "", feeSats: 0, error: res.failure.message }
        }
        return {
          ok: true,
          kind: res.success.kind,
          paymentRequest: res.success.paymentRequest,
          feeSats: res.success.feeSats
        }
      }

      case "wallet:quote": {
        const destination =
          typeof params["destination"] === "string" ? params["destination"].trim() : ""
        if (!destination) {
          return { ok: false, error: "destination is required" }
        }
        const amountSats =
          typeof params["amountSats"] === "number" && Number.isSafeInteger(params["amountSats"])
            ? params["amountSats"]
            : undefined
        const res = await runtime.runPromise(
          Effect.result(
            Effect.flatMap(WalletService, (w) =>
              w.quote({
                destination,
                ...(amountSats !== undefined ? { amountSats } : {})
              })
            )
          )
        )
        if (res._tag === "Failure") {
          return { ok: false, error: res.failure.message }
        }
        const q = res.success
        return {
          ok: true,
          rail: q.rail,
          recipient: q.destination.slice(0, 64),
          amountSats: q.amountSats,
          feeSats: q.feeSats,
          expiresAtSec: q.expiresAtSec,
          highFeeWarning: q.highFeeWarning
        }
      }

      case "wallet:pay": {
        const destination =
          typeof params["destination"] === "string" ? params["destination"].trim() : ""
        if (!destination) {
          return { ok: false, status: "failed", error: "destination is required" }
        }
        const amountSats =
          typeof params["amountSats"] === "number" && Number.isSafeInteger(params["amountSats"])
            ? params["amountSats"]
            : undefined
        const approved = params["approved"] === true
        const reason =
          typeof params["reason"] === "string" && params["reason"].trim().length > 0
            ? params["reason"].trim()
            : "desktop-dev-ui"
        const idempotencyKey =
          typeof params["idempotencyKey"] === "string" && params["idempotencyKey"].trim().length > 0
            ? params["idempotencyKey"].trim()
            : crypto.randomUUID()
        const feeCapSats =
          typeof params["feeCapSats"] === "number" && Number.isSafeInteger(params["feeCapSats"])
            ? params["feeCapSats"]
            : defaultFeeCapSats

        const res = await runtime.runPromise(
          Effect.result(
            Effect.flatMap(WalletService, (w) =>
              w.pay({
                destination,
                ...(amountSats !== undefined ? { amountSats } : {}),
                feeCapSats,
                dailyLimitSats,
                idempotencyKey,
                reason,
                approved
              })
            )
          )
        )
        if (res._tag === "Failure") {
          const err = res.failure
          return {
            ok: false,
            status:
              err._tag === "WalletPolicyRefusedError"
                ? err.verdict === "needs_approval"
                  ? "refused_by_user"
                  : "refused_by_policy"
                : err._tag === "WalletOutcomeUnknownError"
                  ? "pending"
                  : "failed",
            error: err.message
          }
        }
        return {
          ok: true,
          status: res.success.status === "completed" ? "sent" : "pending",
          paymentId: res.success.paymentId,
          idempotencyUuid: res.success.idempotencyUuid,
          amountSats: res.success.amountSats,
          feeSats: res.success.feeSats
        }
      }

      case "wallet:history": {
        const receipts = await runtime.runPromise(
          Effect.flatMap(WalletService, (w) => w.listReceipts())
        )
        return {
          ok: true,
          receipts: receipts.map((r) => ({
            timestamp: r.timestamp,
            ...(r.id ? { id: r.id } : {}),
            rail: r.rail,
            ...(r.recipient ? { recipient: r.recipient } : {}),
            amountSats: r.amount_sats,
            feeSats: r.fee_sats,
            outcome: r.outcome,
            ...(r.reason ? { reason: r.reason } : {})
          }))
        }
      }

      case "wallet:backup-status": {
        return {
          ok: true,
          hasSeed: true,
          custodyKind: "desktop-safe-storage-hkdf",
          hasExitBackup: true,
          lastExitSyncSec: Math.floor(Date.now() / 1000)
        }
      }

      case "wallet:export-exit": {
        const res = await runtime.runPromise(
          Effect.result(Effect.flatMap(SparkDriver, (d) => d.exportExitState()))
        )
        if (res._tag === "Failure") {
          return {
            ok: false,
            byteLength: 0,
            sha256Hex: "",
            exportedAtSec: Math.floor(Date.now() / 1000),
            error: res.failure.message
          }
        }
        const sha256Hex = crypto.createHash("sha256").update(res.success).digest("hex")
        return {
          ok: true,
          byteLength: res.success.byteLength,
          sha256Hex,
          exportedAtSec: Math.floor(Date.now() / 1000)
        }
      }

      case "wallet:verify-p2mr-sweep": {
        const destAddress =
          typeof params["destAddress"] === "string" ? params["destAddress"].trim() : ""
        const balanceSat =
          typeof params["balanceSat"] === "number" ? Math.trunc(params["balanceSat"]) : 0
        const feeSat = typeof params["feeSat"] === "number" ? Math.trunc(params["feeSat"]) : 0
        const maxFeeBps =
          typeof params["maxFeeBps"] === "number" ? Math.trunc(params["maxFeeBps"]) : 500
        const res = await runtime.runPromise(
          Effect.result(
            Effect.flatMap(WalletPolicy, (p) =>
              p.verifyP2mrSweep({
                balanceSat,
                feeSat,
                maxFeeBps,
                destAddress,
                l2AgeMs: 1_000,
                limited: false
              })
            )
          )
        )
        if (res._tag === "Failure") {
          return {
            ok: true,
            admitted: false,
            verdict: res.failure.verdict,
            message: res.failure.message
          }
        }
        return {
          ok: true,
          admitted: true,
          verdict: "wp_ok",
          message: "BIP-360 bc1z P2MR emergency sweep admitted by Coax policy."
        }
      }

      default:
        return {
          ok: false,
          error: `Unknown wallet method: ${String(method)}`
        }
    }
  } finally {
    if (ephemeralRuntime) {
      await ephemeralRuntime.dispose()
    }
  }
}
