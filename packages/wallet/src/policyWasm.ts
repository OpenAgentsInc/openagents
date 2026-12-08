import path from "node:path"
import { fileURLToPath } from "node:url"
import { Context, Effect, FileSystem, Layer } from "effect"
import { WalletPolicyLoadError, WalletPolicyRefusedError } from "./errors.ts"
import { NodePersistenceLayer } from "./persistence.ts"
import type {
  BalanceObservationStatus,
  ExecutorDecision,
  ExecutorLeg,
  ExecutorLegCheck,
  ExecutorVerdictInput,
  MaySendInput,
  P2mrSweepInput,
  PayEvent,
  PayState,
  RpcSpendCheck,
  VerifiedBolt11,
  WalletNetwork
} from "./schema.ts"

const PAY_STATE_TO_CODE: Record<PayState, number> = {
  idle: 0,
  quoted: 1,
  sending: 2,
  succeeded: 3,
  not_sent: 4,
  unknown: 5
}

const CODE_TO_PAY_STATE: ReadonlyArray<PayState> = [
  "idle",
  "quoted",
  "sending",
  "succeeded",
  "not_sent",
  "unknown"
]

const PAY_EVENT_TO_CODE: Record<PayEvent, number> = {
  quote: 0,
  confirm: 1,
  cancel: 2,
  expire: 3,
  sent: 4,
  failed: 5,
  timed_out: 6,
  done: 7
}

const MAY_SEND_VERDICT_NAMES: ReadonlyArray<string> = [
  "send",
  "over_cap",
  "over_limit",
  "expired",
  "bad_amount",
  "busy"
]

const WRPC_VERDICT_NAMES: ReadonlyArray<string> = [
  "allow",
  "not_ready",
  "needs_approval",
  "bad_amount",
  "over_fee_cap",
  "over_daily_limit",
  "expired"
]

const BALANCE_STATUS_TO_CODE: Record<BalanceObservationStatus, number> = {
  ok: 1,
  missing: 2,
  locked: 3,
  unreadable: 4,
  unavailable: 5
}

const CODE_TO_BALANCE_STATUS: Record<number, BalanceObservationStatus> = {
  1: "ok",
  2: "missing",
  3: "locked",
  4: "unreadable",
  5: "unavailable"
}

const INV_NET_TO_WALLET_NET: Record<number, WalletNetwork> = {
  1: "bitcoin",
  2: "testnet",
  3: "signet",
  4: "regtest"
}

const LEG_TO_CODE: Record<ExecutorLeg, number> = {
  worker: 1,
  validator: 2,
  author: 3
}

const EXEC_VERDICT_TO_CODE: Record<ExecutorVerdictInput, number> = {
  exact_replay: 1,
  training_accepted: 2,
  failed: 3,
  unverified: 4
}

const CODE_TO_EXEC_DECISION: ReadonlyArray<ExecutorDecision> = [
  "release",
  "hold_owner",
  "withhold_failed",
  "refuse_duplicate",
  "refuse_bad_input"
]

const WP_VERDICT_MESSAGES: Record<number, string> = {
  0: "ok",
  1: "Fresh L2 step-up required.",
  2: "Limited email-only session cannot perform wallet sweeps.",
  3: "Invalid sweep amount, fee, or fee cap.",
  19: "After fees, that sweep leaves less than the 546-sat dust floor.",
  20: "That sweep fee exceeds the allowed emergency exit cap.",
  21: "An emergency post-quantum sweep requires a mainnet BIP-360 bc1z address."
}

interface WalletPolicyWasmExports extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory
  readonly oa_wasm_scratch_ptr: () => number
  readonly oa_wasm_scratch_cap: () => number
  readonly oa_wasm_out_s64_ptr: () => number
  readonly oa_wasm_out_u8_ptr: () => number
  readonly oa_wallet_core_version: () => bigint
  readonly oa_wallet_sat_to_msat: (sat: bigint) => bigint
  readonly oa_wallet_msat_up: (msat: bigint) => bigint
  readonly oa_wallet_msat_down: (msat: bigint) => bigint
  readonly oa_wallet_fee_high: (amount: bigint, fee: bigint) => number
  readonly oa_wallet_expiring: (now: bigint, expires: bigint) => number
  readonly oa_wallet_claim_fee_max: (fastest: bigint) => bigint
  readonly oa_wallet_may_send: (
    state: number,
    amount: bigint,
    fee: bigint,
    cap: bigint,
    left: bigint,
    now: bigint,
    expires: bigint
  ) => number
  readonly oa_wallet_flow_step: (
    state: bigint,
    quote: bigint,
    sends: bigint,
    event: bigint
  ) => bigint
  readonly oa_wallet_moonpay_page: (
    urlOff: number,
    urlLen: number,
    addrOff: number,
    addrLen: number
  ) => number
  readonly oa_wallet_cashapp_page: (
    urlOff: number,
    urlLen: number,
    amount: bigint,
    invoiceSats: bigint
  ) => number
  readonly oa_wallet_rpc_spend_admit: (
    ready: number,
    approved: number,
    amount: bigint,
    fee: bigint,
    feeCap: bigint,
    dailyRemaining: bigint,
    now: bigint,
    expires: bigint
  ) => number
  readonly oa_wallet_rpc_http_status: (verdict: number) => bigint
  readonly oa_wallet_rpc_writes_receipt: (verdict: number) => number
  readonly oa_wallet_wp_p2mr_sweep: (
    balanceSat: bigint,
    feeSat: bigint,
    maxFeeBps: bigint,
    addrOff: number,
    addrLen: number,
    l2AgeMs: bigint,
    limited: number
  ) => bigint
  readonly oa_wallet_wp_status: (verdict: bigint) => bigint
  readonly oa_wallet_wb_status: (status: bigint, sats: bigint) => bigint
  readonly oa_wallet_wb_value: (status: bigint, sats: bigint) => bigint
  readonly oa_wallet_backup_card: (
    balance: bigint,
    loggedIn: number,
    backup: number,
    counts: number,
    mine: number,
    later: number
  ) => bigint
  readonly oa_wallet_backup_newer: (seen: bigint, epoch: bigint) => number
  readonly oa_wallet_limit_local: (
    amount: bigint,
    spent: bigint,
    limit: bigint,
    loggedIn: number
  ) => bigint
  readonly oa_wallet_bolt11_verify: (textOff: number, textLen: number) => bigint
  readonly oa_wallet_es_admit_payout: (
    ownerArmed: number,
    perPayoutCapSat: bigint,
    perPubkeyDailyCapSat: bigint,
    globalDailyCapSat: bigint,
    stateUtcDay: bigint,
    globalSpentSat: bigint,
    pubkeySpentSat: bigint,
    leg: bigint,
    verdict: bigint,
    amountSat: bigint,
    reqUtcDay: bigint,
    alreadyPaidLeg: number
  ) => bigint
  readonly oa_wallet_es_admit_three_leg_split: (
    workerSat: bigint,
    validatorSat: bigint,
    authorSat: bigint,
    maxRoyaltyBps: bigint
  ) => bigint
  readonly oa_wallet_es_receipt_truthful: (
    realBitcoinMoved: number,
    settledSat: bigint,
    hasPaymentId: number
  ) => number
}

export interface WalletFlowState {
  readonly state: PayState
  readonly quote: number
  readonly sends: number
}

export interface WalletPolicyShape {
  readonly abiVersion: () => Effect.Effect<number>
  readonly satToMsat: (sat: number) => Effect.Effect<number>
  readonly msatUp: (msat: number) => Effect.Effect<number>
  readonly msatDown: (msat: number) => Effect.Effect<number>
  readonly isFeeHigh: (amountSats: number, feeSats: number) => Effect.Effect<boolean>
  readonly isExpiring: (nowSec: number, expiresAtSec: number) => Effect.Effect<boolean>
  readonly claimFeeMax: (fastestSatVb: number) => Effect.Effect<number>
  readonly maySend: (input: MaySendInput) => Effect.Effect<void, WalletPolicyRefusedError>
  readonly stepFlow: (
    flow: WalletFlowState,
    event: PayEvent
  ) => Effect.Effect<WalletFlowState, WalletPolicyRefusedError>
  readonly checkMoonpayPage: (url: string, address: string) => Effect.Effect<boolean>
  readonly checkCashappPage: (
    url: string,
    amountSats: number,
    invoiceSats: number
  ) => Effect.Effect<boolean>
  readonly admitRpcSpend: (input: RpcSpendCheck) => Effect.Effect<void, WalletPolicyRefusedError>
  readonly admitBalanceObservation: (
    status: BalanceObservationStatus,
    sats: number
  ) => Effect.Effect<{ readonly status: BalanceObservationStatus; readonly sats: number }>
  readonly verifyBolt11: (invoice: string) => Effect.Effect<VerifiedBolt11, WalletPolicyRefusedError>
  readonly verifyP2mrSweep: (input: P2mrSweepInput) => Effect.Effect<void, WalletPolicyRefusedError>
  readonly admitExecutorLeg: (input: ExecutorLegCheck) => Effect.Effect<ExecutorDecision>
  readonly admitThreeLegSplit: (
    workerSat: number,
    validatorSat: number,
    authorSat: number,
    maxRoyaltyBps: number
  ) => Effect.Effect<ExecutorDecision>
  readonly isReceiptTruthful: (
    realBitcoinMoved: boolean,
    settledSat: number,
    hasPaymentId: boolean
  ) => Effect.Effect<boolean>
  readonly backupCard: (input: {
    readonly balance: number
    readonly loggedIn: boolean
    readonly backup: boolean
    readonly counts: boolean
    readonly mine: boolean
    readonly later: boolean
  }) => Effect.Effect<number>
  readonly backupNewer: (seenEpoch: number, nextEpoch: number) => Effect.Effect<boolean>
  readonly limitLocal: (input: {
    readonly amount: number
    readonly spent: number
    readonly limit: number
    readonly loggedIn: boolean
  }) => Effect.Effect<number>
}

export class WalletPolicy extends Context.Service<WalletPolicy, WalletPolicyShape>()(
  "@openagentsinc/wallet/WalletPolicy"
) {}

export function defaultWalletPolicyWasmPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, "../generated/wallet-policy.wasm")
}

export function createWalletPolicyFromWasmBytes(
  wasmBytes: Uint8Array
): Effect.Effect<WalletPolicyShape, WalletPolicyLoadError> {
  return Effect.try({
    try: () => {
      const module = new WebAssembly.Module(Uint8Array.from(wasmBytes))
      const instance = new WebAssembly.Instance(module, {
        wasi_snapshot_preview1: {
          fd_fdstat_get: () => 0,
          fd_seek: () => 0,
          fd_write: () => 0
        }
      })
      const exp = instance.exports as WalletPolicyWasmExports
      const abi = Number(exp.oa_wallet_core_version())
      if (abi !== 1) {
        throw new Error(`Unsupported wallet-policy.wasm ABI version: ${abi}`)
      }
      const scratchPtr = exp.oa_wasm_scratch_ptr()
      const scratchCap = exp.oa_wasm_scratch_cap()
      const outS64Ptr = exp.oa_wasm_out_s64_ptr()
      const outU8Ptr = exp.oa_wasm_out_u8_ptr()
      const encoder = new TextEncoder()

      const writeScratch = (offset: number, text: string): number => {
        const bytes = encoder.encode(text)
        if (offset < 0 || offset + bytes.byteLength > scratchCap) {
          throw new Error(`Input exceeds WASM scratch buffer (${scratchCap} bytes)`)
        }
        new Uint8Array(exp.memory.buffer, scratchPtr + offset, bytes.byteLength).set(bytes)
        return bytes.byteLength
      }

      const readOutS64 = (count: number): Array<number> => {
        const view = new BigInt64Array(exp.memory.buffer, outS64Ptr, count)
        return Array.from(view, (v) => Number(v))
      }

      const readOutU8 = (count: number): Uint8Array =>
        Uint8Array.from(new Uint8Array(exp.memory.buffer, outU8Ptr, count))

      const service: WalletPolicyShape = {
        abiVersion: () => Effect.sync(() => Number(exp.oa_wallet_core_version())),

        satToMsat: (sat) => Effect.sync(() => Number(exp.oa_wallet_sat_to_msat(BigInt(sat)))),

        msatUp: (msat) => Effect.sync(() => Number(exp.oa_wallet_msat_up(BigInt(msat)))),

        msatDown: (msat) => Effect.sync(() => Number(exp.oa_wallet_msat_down(BigInt(msat)))),

        isFeeHigh: (amountSats, feeSats) =>
          Effect.sync(
            () => exp.oa_wallet_fee_high(BigInt(amountSats), BigInt(feeSats)) !== 0
          ),

        isExpiring: (nowSec, expiresAtSec) =>
          Effect.sync(
            () => exp.oa_wallet_expiring(BigInt(nowSec), BigInt(expiresAtSec)) !== 0
          ),

        claimFeeMax: (fastestSatVb) =>
          Effect.sync(() => Number(exp.oa_wallet_claim_fee_max(BigInt(fastestSatVb)))),

        maySend: (input) =>
          Effect.suspend(() => {
            const code = exp.oa_wallet_may_send(
              PAY_STATE_TO_CODE[input.state],
              BigInt(Math.trunc(input.amountSats)),
              BigInt(Math.trunc(input.feeSats)),
              BigInt(Math.trunc(input.feeCapSats)),
              BigInt(Math.trunc(input.dailyRemainingSats)),
              BigInt(Math.trunc(input.nowSec)),
              BigInt(Math.trunc(input.expiresAtSec))
            )
            if (code === 0) return Effect.void
            const verdict = MAY_SEND_VERDICT_NAMES[code] ?? `unknown(${code})`
            return Effect.fail(
              new WalletPolicyRefusedError({
                verdict,
                httpStatus: verdict === "expired" ? 409 : verdict === "bad_amount" ? 400 : 403,
                writesReceipt: true,
                message: `Coax wallet.coax may_send refused payment (${verdict})`
              })
            )
          }),

        stepFlow: (flow, event) =>
          Effect.suspend(() => {
            const nextCode = Number(
              exp.oa_wallet_flow_step(
                BigInt(PAY_STATE_TO_CODE[flow.state]),
                BigInt(flow.quote),
                BigInt(flow.sends),
                BigInt(PAY_EVENT_TO_CODE[event])
              )
            )
            if (nextCode < 0 || nextCode >= CODE_TO_PAY_STATE.length) {
              return Effect.fail(
                new WalletPolicyRefusedError({
                  verdict: "bad_flow_transition",
                  httpStatus: 400,
                  writesReceipt: false,
                  message: `Invalid flow transition from ${flow.state} on ${event}`
                })
              )
            }
            const [st, quote, sends] = readOutS64(3)
            return Effect.succeed({
              state: CODE_TO_PAY_STATE[st!] ?? "unknown",
              quote: quote ?? flow.quote,
              sends: sends ?? flow.sends
            })
          }),

        checkMoonpayPage: (url, address) =>
          Effect.sync(() => {
            const urlLen = writeScratch(0, url)
            const addrLen = writeScratch(urlLen, address)
            return exp.oa_wallet_moonpay_page(0, urlLen, urlLen, addrLen) !== 0
          }),

        checkCashappPage: (url, amountSats, invoiceSats) =>
          Effect.sync(() => {
            const urlLen = writeScratch(0, url)
            return (
              exp.oa_wallet_cashapp_page(
                0,
                urlLen,
                BigInt(Math.trunc(amountSats)),
                BigInt(Math.trunc(invoiceSats))
              ) !== 0
            )
          }),

        admitRpcSpend: (input) =>
          Effect.suspend(() => {
            const code = exp.oa_wallet_rpc_spend_admit(
              input.ready ? 1 : 0,
              input.approved ? 1 : 0,
              BigInt(Math.trunc(input.amountSats)),
              BigInt(Math.trunc(input.feeSats)),
              BigInt(Math.trunc(input.feeCapSats)),
              BigInt(Math.trunc(input.dailyRemainingSats)),
              BigInt(Math.trunc(input.nowSec)),
              BigInt(Math.trunc(input.expiresAtSec))
            )
            if (code === 0) return Effect.void
            const verdict = WRPC_VERDICT_NAMES[code] ?? `unknown(${code})`
            const httpStatus = Number(exp.oa_wallet_rpc_http_status(code))
            const writesReceipt = exp.oa_wallet_rpc_writes_receipt(code) !== 0
            return Effect.fail(
              new WalletPolicyRefusedError({
                verdict,
                httpStatus,
                writesReceipt,
                message: `Coax wallet-rpc.coax refused spend (${verdict})`
              })
            )
          }),

        admitBalanceObservation: (status, sats) =>
          Effect.sync(() => {
            const rawStatus = BigInt(BALANCE_STATUS_TO_CODE[status])
            const rawSats = sats < 0 ? 0n : BigInt(Math.trunc(sats))
            const outStatusCode = Number(exp.oa_wallet_wb_status(rawStatus, rawSats))
            const outSats = Number(exp.oa_wallet_wb_value(rawStatus, rawSats))
            return {
              status: CODE_TO_BALANCE_STATUS[outStatusCode] ?? "unavailable",
              sats: outSats
            }
          }),

        verifyBolt11: (invoice) =>
          Effect.suspend(() => {
            const trimmed = invoice.trim()
            let len: number
            try {
              len = writeScratch(0, trimmed)
            } catch {
              return Effect.fail(
                new WalletPolicyRefusedError({
                  verdict: "bolt11_too_long",
                  httpStatus: 400,
                  writesReceipt: true,
                  message: "BOLT11 invoice exceeds Coax verifier buffer"
                })
              )
            }
            const rc = Number(exp.oa_wallet_bolt11_verify(0, len))
            if (rc !== 0) {
              return Effect.fail(
                new WalletPolicyRefusedError({
                  verdict: `bolt11_invalid_${rc}`,
                  httpStatus: 400,
                  writesReceipt: true,
                  message: `Coax invoice.coax rejected BOLT11 invoice (code ${rc})`
                })
              )
            }
            const [netCode, hasAmt, amountMsat, timestampSec, expirySec] = readOutS64(5)
            const network = INV_NET_TO_WALLET_NET[netCode!]
            if (!network) {
              return Effect.fail(
                new WalletPolicyRefusedError({
                  verdict: "bolt11_unknown_network",
                  httpStatus: 400,
                  writesReceipt: true,
                  message: `Unsupported BOLT11 network code: ${netCode}`
                })
              )
            }
            const hash32 = readOutU8(32)
            return Effect.succeed({
              network,
              hasAmount: hasAmt === 1,
              amountMsat: amountMsat ?? 0,
              timestampSec: timestampSec ?? 0,
              expirySec: expirySec ?? 3600,
              expiresAtSec: (timestampSec ?? 0) + (expirySec ?? 3600),
              paymentHashHex: Buffer.from(hash32).toString("hex")
            })
          }),

        verifyP2mrSweep: (input) =>
          Effect.suspend(() => {
            const addrLen = writeScratch(0, input.destAddress.trim())
            const verdictCode = Number(
              exp.oa_wallet_wp_p2mr_sweep(
                BigInt(Math.trunc(input.balanceSat)),
                BigInt(Math.trunc(input.feeSat)),
                BigInt(Math.trunc(input.maxFeeBps)),
                0,
                addrLen,
                BigInt(Math.trunc(input.l2AgeMs)),
                input.limited ? 1 : 0
              )
            )
            if (verdictCode === 0) return Effect.void
            const httpStatus = Number(exp.oa_wallet_wp_status(BigInt(verdictCode)))
            return Effect.fail(
              new WalletPolicyRefusedError({
                verdict: `wp_${verdictCode}`,
                httpStatus,
                writesReceipt: true,
                message:
                  WP_VERDICT_MESSAGES[verdictCode] ??
                  `Coax wp_p2mr_sweep refused sweep (code ${verdictCode})`
              })
            )
          }),

        admitExecutorLeg: (input) =>
          Effect.sync(() => {
            const code = Number(
              exp.oa_wallet_es_admit_payout(
                input.ownerArmed ? 1 : 0,
                BigInt(Math.trunc(input.perPayoutCapSat)),
                BigInt(Math.trunc(input.perPubkeyDailyCapSat)),
                BigInt(Math.trunc(input.globalDailyCapSat)),
                BigInt(Math.trunc(input.stateUtcDay)),
                BigInt(Math.trunc(input.globalSpentSat)),
                BigInt(Math.trunc(input.pubkeySpentSat)),
                BigInt(LEG_TO_CODE[input.leg]),
                BigInt(EXEC_VERDICT_TO_CODE[input.verdict]),
                BigInt(Math.trunc(input.amountSat)),
                BigInt(Math.trunc(input.reqUtcDay)),
                input.alreadyPaidLeg ? 1 : 0
              )
            )
            return CODE_TO_EXEC_DECISION[code] ?? "refuse_bad_input"
          }),

        admitThreeLegSplit: (workerSat, validatorSat, authorSat, maxRoyaltyBps) =>
          Effect.sync(() => {
            const code = Number(
              exp.oa_wallet_es_admit_three_leg_split(
                BigInt(Math.trunc(workerSat)),
                BigInt(Math.trunc(validatorSat)),
                BigInt(Math.trunc(authorSat)),
                BigInt(Math.trunc(maxRoyaltyBps))
              )
            )
            return CODE_TO_EXEC_DECISION[code] ?? "refuse_bad_input"
          }),

        isReceiptTruthful: (realBitcoinMoved, settledSat, hasPaymentId) =>
          Effect.sync(
            () =>
              exp.oa_wallet_es_receipt_truthful(
                realBitcoinMoved ? 1 : 0,
                BigInt(Math.trunc(settledSat)),
                hasPaymentId ? 1 : 0
              ) !== 0
          ),

        backupCard: (input) =>
          Effect.sync(() =>
            Number(
              exp.oa_wallet_backup_card(
                BigInt(Math.trunc(input.balance)),
                input.loggedIn ? 1 : 0,
                input.backup ? 1 : 0,
                input.counts ? 1 : 0,
                input.mine ? 1 : 0,
                input.later ? 1 : 0
              )
            )
          ),

        backupNewer: (seenEpoch, nextEpoch) =>
          Effect.sync(
            () =>
              exp.oa_wallet_backup_newer(
                BigInt(Math.trunc(seenEpoch)),
                BigInt(Math.trunc(nextEpoch))
              ) !== 0
          ),

        limitLocal: (input) =>
          Effect.sync(() =>
            Number(
              exp.oa_wallet_limit_local(
                BigInt(Math.trunc(input.amount)),
                BigInt(Math.trunc(input.spent)),
                BigInt(Math.trunc(input.limit)),
                input.loggedIn ? 1 : 0
              )
            )
          )
      }

      return service
    },
    catch: (err) =>
      new WalletPolicyLoadError({
        message: err instanceof Error ? err.message : String(err)
      })
  })
}

export const makeWalletPolicyWasmEffectLayer = (
  wasmPath: string = defaultWalletPolicyWasmPath()
): Layer.Layer<WalletPolicy, WalletPolicyLoadError, FileSystem.FileSystem> =>
  Layer.effect(
    WalletPolicy,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const bytes = yield* fs.readFile(wasmPath).pipe(
        Effect.mapError(
          (err) =>
            new WalletPolicyLoadError({
              message: `Failed to read wallet-policy.wasm at ${wasmPath}: ${err instanceof Error ? err.message : String(err)}`
            })
        )
      )
      return yield* createWalletPolicyFromWasmBytes(bytes)
    })
  )

export const makeWalletPolicyWasmLayer = (
  wasmPath: string = defaultWalletPolicyWasmPath()
): Layer.Layer<WalletPolicy, WalletPolicyLoadError> =>
  makeWalletPolicyWasmEffectLayer(wasmPath).pipe(Layer.provide(NodePersistenceLayer))

export const WalletPolicyWasmLive: Layer.Layer<WalletPolicy, WalletPolicyLoadError> =
  makeWalletPolicyWasmLayer()
