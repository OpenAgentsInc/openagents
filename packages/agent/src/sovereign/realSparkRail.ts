import fsPromises from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { normalizeSparkTransferId } from "@openagentsinc/shared/trace-broker.ts"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import { loadSparkRailEnvConfig } from "../agentEnvConfig.ts"
import { makeDeferredPromise, startCancellableDeadline } from "./asyncRuntime.ts"
import {
  buildBitcoinOnlySparkConfig,
  DEFAULT_BREEZ_SPARK_API_KEY,
  installBetterSqliteNodeCompat,
  loadBreezSparkSdkModule,
  registerBreezSdkConnection,
  unregisterBreezSdkConnection
} from "@openagentsinc/wallet"

export interface RealPaymentSentReceipt {
  readonly paymentId: string
  readonly amountSats: number
  readonly feeSats: number
  readonly method: string
  readonly preimageHex?: string | undefined
}

export interface VerifiedIncomingRealPayment {
  readonly paymentId: string
  readonly amountSats: number
  readonly timestampSec: number
}

export interface SovereignSettlementRail {
  readonly railKind: "spark_mainnet" | "spark_regtest"
  readonly getSparkAddress: () => Promise<string>
  readonly getBitcoinDepositAddress: () => Promise<string>
  readonly createBolt11Invoice: (
    amountSats: number,
    description: string
  ) => Promise<{ readonly bolt11: string; readonly feeSats: number }>
  readonly syncAndGetBalanceSats: () => Promise<number>
  readonly waitForBalanceAtLeast: (
    minSats: number,
    timeoutMs: number,
    onObservation?: (balanceSats: number) => void
  ) => Promise<number>
  readonly sendPayment: (req: {
    readonly destination: string
    readonly amountSats?: number
    readonly idempotencyKey: string
  }) => Promise<RealPaymentSentReceipt>
  readonly waitForIncomingPayment: (req: {
    readonly minAmountSats: number
    readonly claimedPaymentIds: Set<string>
    readonly timeoutMs: number
  }) => Promise<VerifiedIncomingRealPayment>
  readonly listCompletedReceivePaymentIds?: () => Promise<ReadonlyArray<string>>
  readonly disconnect: () => Promise<void>
}

interface RawBreezPayment {
  readonly id: string
  readonly paymentType?: string
  readonly status?: string
  readonly amount: number | bigint
  readonly fees: number | bigint
  readonly timestamp: number | bigint
  readonly method?: string
  readonly details?: Record<string, unknown>
}

interface RawBreezSdk {
  getInfo: (req: Record<string, unknown>) => Promise<{ readonly balanceSats?: number | bigint }>
  syncWallet: (req: Record<string, unknown>) => Promise<unknown>
  receivePayment: (req: Record<string, unknown>) => Promise<{
    readonly paymentRequest: string
    readonly fee?: number | bigint
    readonly feeSats?: number | bigint
  }>
  prepareSendPayment: (req: Record<string, unknown>) => Promise<Record<string, unknown>>
  sendPayment: (req: Record<string, unknown>) => Promise<{ readonly payment: RawBreezPayment }>
  listPayments: (req: Record<string, unknown>) => Promise<{
    readonly payments: ReadonlyArray<RawBreezPayment>
  }>
  claimDeposit?: (req: Record<string, unknown>) => Promise<unknown>
  addEventListener?: (listener: {
    readonly onEvent: (ev: Record<string, unknown>) => void
  }) => Promise<string>
  disconnect: () => Promise<void>
}

interface RawBreezModule {
  defaultConfig: (network: "mainnet" | "regtest") => Record<string, unknown>
  connect: (req: {
    readonly config: Record<string, unknown>
    readonly seed: { readonly type: "mnemonic"; readonly mnemonic: string }
    readonly storageDir: string
  }) => Promise<RawBreezSdk>
}

function toNum(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v
  if (typeof v === "bigint") return Number(v)
  if (typeof v === "string" && v.length > 0) {
    const n = Number(v)
    return Number.isFinite(n) ? n : fallback
  }
  return fallback
}

function bolt11HasEmbeddedAmount(dest: string): boolean {
  return /^ln(bc|tb|bcrt)\d+[munp]?1/i.test(dest.trim())
}

function extractPreimageHex(details: Record<string, unknown> | undefined): string | undefined {
  if (!details) return undefined
  const htlc = details["htlcDetails"]
  if (typeof htlc === "object" && htlc !== null) {
    const pre = (htlc as Record<string, unknown>)["preimage"]
    if (typeof pre === "string" && /^[0-9a-fA-F]{64}$/.test(pre)) {
      return pre.toLowerCase()
    }
  }
  const direct = details["preimage"]
  if (typeof direct === "string" && /^[0-9a-fA-F]{64}$/.test(direct)) {
    return direct.toLowerCase()
  }
  return undefined
}

/**
 * Connects a real Bitcoin-only Breez Spark SDK `0.32.0` wallet (`mainnet` or `regtest`) using
 * `@openagentsinc/wallet` + Node >= 24's built-in `node:sqlite` (`:memory:` by default).
 */
export async function connectRealSparkSettlementRail(opts: {
  readonly network: "mainnet" | "regtest"
  readonly mnemonic: string
  readonly storageDir?: string
  readonly inMemorySqlite?: boolean
  readonly apiKey?: string
}): Promise<SovereignSettlementRail> {
  const useInMemory = opts.inMemorySqlite ?? !opts.storageDir
  installBetterSqliteNodeCompat({ forceInMemory: useInMemory })

  const breez = (await loadBreezSparkSdkModule()) as unknown as RawBreezModule
  const sparkEnv = loadSparkRailEnvConfig()
  const resolvedApiKey =
    opts.apiKey?.trim() ||
    Option.getOrUndefined(Option.map(sparkEnv.breezApiKey, Redacted.value)) ||
    Option.getOrUndefined(Option.map(sparkEnv.sparkApiKey, Redacted.value)) ||
    DEFAULT_BREEZ_SPARK_API_KEY

  const config = buildBitcoinOnlySparkConfig(breez.defaultConfig, {
    network: opts.network === "mainnet" ? "bitcoin" : "regtest",
    apiKey: resolvedApiKey,
    preferSparkOverLightning: true
  })

  const tempDir = useInMemory
    ? (opts.storageDir ?? os.tmpdir())
    : (opts.storageDir ?? (await fsPromises.mkdtemp(path.join(os.tmpdir(), "oa-sov-spark-"))))
  if (!useInMemory) {
    await fsPromises.mkdir(tempDir, { recursive: true, mode: 0o700 })
  }

  registerBreezSdkConnection()
  let tracked = true
  let sdk: RawBreezSdk
  try {
    sdk = await breez.connect({
      config,
      seed: { type: "mnemonic", mnemonic: opts.mnemonic.trim() },
      storageDir: tempDir
    })
  } catch (err) {
    tracked = false
    unregisterBreezSdkConnection()
    throw err
  }

  let cachedSparkAddress: string | null = null
  let cachedBtcAddress: string | null = null
  const eventWakeups = new Set<() => void>()

  if (sdk.addEventListener) {
    await sdk.addEventListener({
      onEvent: (ev) => {
        const evType = String(ev["type"] ?? "")
        if (evType === "unclaimedDeposits" && sdk.claimDeposit) {
          const deps =
            (ev["unclaimedDeposits"] as ReadonlyArray<Record<string, unknown>> | undefined) ?? []
          for (const d of deps) {
            const txid = String(d["txid"] ?? "")
            const vout = toNum(d["vout"], 0)
            if (txid) {
              void sdk.claimDeposit({ txid, vout }).catch((err) => {
                recordNonFatalError("sovereign/realSparkRail", err, "claimDeposit")
              })
            }
          }
        }
        if (
          evType === "paymentSucceeded" ||
          evType === "synced" ||
          evType === "claimedDeposits"
        ) {
          for (const wake of eventWakeups) wake()
        }
      }
    })
  }

  const syncAndGetBalanceSats = async (): Promise<number> => {
    try {
      await sdk.syncWallet({})
    } catch (err) {
      recordNonFatalError("sovereign/realSparkRail", err, "syncAndGetBalanceSats")
    }
    const info = await sdk.getInfo({})
    return toNum(info.balanceSats, 0)
  }

  const waitForWakeupOrTimeout = async (ms: number): Promise<void> => {
    const { promise, resolve } = makeDeferredPromise<void>()
    const wake = () => {
      timer.cancel()
      eventWakeups.delete(wake)
      resolve()
    }
    const timer = startCancellableDeadline(ms, () => {
      eventWakeups.delete(wake)
      resolve()
    })
    eventWakeups.add(wake)
    await promise
  }

  return {
    railKind: opts.network === "mainnet" ? "spark_mainnet" : "spark_regtest",

    getSparkAddress: async () => {
      if (cachedSparkAddress) return cachedSparkAddress
      const res = await sdk.receivePayment({ paymentMethod: { type: "sparkAddress" } })
      cachedSparkAddress = res.paymentRequest
      return cachedSparkAddress
    },

    getBitcoinDepositAddress: async () => {
      if (cachedBtcAddress) return cachedBtcAddress
      const res = await sdk.receivePayment({ paymentMethod: { type: "bitcoinAddress" } })
      cachedBtcAddress = res.paymentRequest
      return cachedBtcAddress
    },

    createBolt11Invoice: async (amountSats, description) => {
      const res = await sdk.receivePayment({
        paymentMethod: {
          type: "bolt11Invoice",
          description,
          amountSats
        }
      })
      return {
        bolt11: res.paymentRequest,
        feeSats: toNum(res.feeSats ?? res.fee, 0)
      }
    },

    syncAndGetBalanceSats,

    waitForBalanceAtLeast: async (minSats, timeoutMs, onObservation) => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const bal = await syncAndGetBalanceSats()
        onObservation?.(bal)
        if (bal >= minSats) return bal
        await waitForWakeupOrTimeout(2_000)
      }
      throw new Error(`Timed out waiting for real Spark balance >= ${minSats} sats`)
    },

    sendPayment: async (req) => {
      const dest = req.destination.trim()
      const hasAmount = bolt11HasEmbeddedAmount(dest)
      const prepareReq: Record<string, unknown> = {
        paymentRequest: { type: "input", input: dest },
        ...(!hasAmount && req.amountSats !== undefined ? { amount: BigInt(req.amountSats) } : {})
      }
      const prepareResponse = await sdk.prepareSendPayment(prepareReq)
      const idempotencyUuid = normalizeSparkTransferId(req.idempotencyKey)
      const sent = await sdk.sendPayment({
        prepareResponse,
        idempotencyKey: idempotencyUuid
      })
      const preimageHex = extractPreimageHex(sent.payment.details)
      return {
        paymentId: sent.payment.id,
        amountSats: toNum(sent.payment.amount, req.amountSats ?? 0),
        feeSats: toNum(sent.payment.fees, 0),
        method: String(sent.payment.method ?? "spark"),
        ...(preimageHex ? { preimageHex } : {})
      }
    },

    listCompletedReceivePaymentIds: async () => {
      try {
        await sdk.syncWallet({})
      } catch (err) {
        recordNonFatalError("sovereign/realSparkRail", err, "listCompletedReceivePaymentIds")
      }
      const listed = await sdk.listPayments({
        typeFilter: ["receive"],
        statusFilter: ["completed"],
        limit: 100
      })
      return listed.payments.map((p) => p.id)
    },

    waitForIncomingPayment: async (req) => {
      const deadline = Date.now() + req.timeoutMs
      while (Date.now() < deadline) {
        try {
          await sdk.syncWallet({})
        } catch (err) {
          recordNonFatalError("sovereign/realSparkRail", err, "waitForIncomingPayment-sync")
        }
        const listed = await sdk.listPayments({
          typeFilter: ["receive"],
          statusFilter: ["completed"],
          limit: 50
        })
        for (const p of listed.payments) {
          const amt = toNum(p.amount, 0)
          if (amt >= req.minAmountSats && !req.claimedPaymentIds.has(p.id)) {
            req.claimedPaymentIds.add(p.id)
            return {
              paymentId: p.id,
              amountSats: amt,
              timestampSec: toNum(p.timestamp, Math.floor(Date.now() / 1000))
            }
          }
        }
        await waitForWakeupOrTimeout(1_000)
      }
      throw new Error(
        `Timed out verifying incoming real mainnet payment >= ${req.minAmountSats} sats`
      )
    },

    disconnect: async () => {
      try {
        await sdk.disconnect()
      } finally {
        if (tracked) {
          tracked = false
          unregisterBreezSdkConnection()
        }
        if (!opts.storageDir && !useInMemory) {
          await fsPromises.rm(tempDir, { recursive: true, force: true })
        }
      }
    }
  }
}
