/**
 * Stage 6 (`PLG-06`, `#14933`) & Wave 3 (`TC-06`, `#14959`) — `LastHopCredentialProxy`
 * Paid Post-`402` Retry Refund Guard & Settled `CapabilityReceiptV1` Notification Bridge.
 *
 * Guarantees buyer zero-loss conservation (`buyer_refund_msat === price_msat`, `0` royalty splits,
 * `refund_usd_micros === hold_usd_micros`) whenever a retried paid upstream request throws,
 * fails `mcpWireGuard`, or returns HTTP `>= 500` / `402` before answer delivery, and emits
 * `onReceiptSettled` strictly when `receipt.outcome === "served"`.
 */
import crypto from "node:crypto"
import type http from "node:http"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type {
  CapabilityClearingHandler,
  CapabilityReceiptOutcome,
  CapabilityReceiptV1,
  PluginGrantRecord,
  X402SettlementResult
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Schema from "effect/Schema"
import type { SettledX402CallRecord } from "./x402Broker.ts"

export class LastHopResponseTooLargeError extends Schema.TaggedError<LastHopResponseTooLargeError>()(
  "LastHopResponseTooLargeError",
  {
    maxBytes: Schema.Number,
    observedBytes: Schema.Number,
    message: Schema.String
  }
) {}

export interface LastHopReceiptSettledEvent {
  readonly pluginId: string
  readonly receipt: CapabilityReceiptV1
  readonly debitedUsdMicros: number
}

export type LastHopReceiptSettledCallback = (event: LastHopReceiptSettledEvent) => void

export interface RefundableTurnSpendTracker {
  readonly refundTurnSpend: (
    deltaUsdMicros: number,
    turnId?: string | undefined,
    pluginId?: string | undefined
  ) => void
}

export interface RefundAndInspectCapableClearingHandler extends CapabilityClearingHandler {
  readonly refundOrFailCall?: (
    receiptId: string,
    outcome?: Exclude<CapabilityReceiptOutcome, "served">
  ) => unknown
  readonly confirmCallServed?: (receiptId: string) => SettledX402CallRecord
  readonly getRecordByReceiptId?: (receiptId: string) => SettledX402CallRecord | undefined
}

export interface ActivePaidLastHopSettlement {
  readonly settlement: X402SettlementResult & { readonly deduplicated?: boolean | undefined }
  readonly pluginId: string
  readonly turnId: string
  rolledBack: boolean
  finalized: boolean
}

interface SharedReceiptSettlementGroup {
  readonly receiptId: string
  readonly pluginId: string
  readonly turnId: string
  totalHeldUsdMicros: number
  inFlightCount: number
  anyServed: boolean
  refundExecuted: boolean
  settledNotified: boolean
}

const MAX_TRACKED_RECEIPT_GROUPS = 1_024
const receiptGroupsByHandler = new WeakMap<
  CapabilityClearingHandler,
  Map<string, SharedReceiptSettlementGroup>
>()
const fallbackReceiptGroups = new Map<string, SharedReceiptSettlementGroup>()

function getReceiptGroupMap(
  clearingHandler: CapabilityClearingHandler | undefined
): Map<string, SharedReceiptSettlementGroup> {
  if (!clearingHandler) {
    return fallbackReceiptGroups
  }
  let map = receiptGroupsByHandler.get(clearingHandler)
  if (!map) {
    map = new Map()
    receiptGroupsByHandler.set(clearingHandler, map)
  }
  return map
}

function registerActiveReceiptAttempt(
  clearingHandler: CapabilityClearingHandler | undefined,
  state: ActivePaidLastHopSettlement
): void {
  const receiptId = state.settlement.receiptId?.trim()
  if (!receiptId) return
  const map = getReceiptGroupMap(clearingHandler)
  let group = map.get(receiptId)
  if (!group) {
    if (map.size >= MAX_TRACKED_RECEIPT_GROUPS) {
      for (const [oldKey, oldGroup] of map.entries()) {
        if (oldGroup.inFlightCount <= 0) {
          map.delete(oldKey)
          break
        }
      }
    }
    const inspectable = clearingHandler as RefundAndInspectCapableClearingHandler | undefined
    const existingRec = inspectable?.getRecordByReceiptId?.(receiptId)
    const alreadyConfirmedServed = existingRec?.confirmedServed === true
    group = {
      receiptId,
      pluginId: state.pluginId,
      turnId: state.turnId,
      totalHeldUsdMicros: 0,
      inFlightCount: 0,
      anyServed: alreadyConfirmedServed,
      refundExecuted: false,
      settledNotified: alreadyConfirmedServed
    }
    map.set(receiptId, group)
  }
  group.totalHeldUsdMicros += Math.max(0, Math.round(state.settlement.debitedUsdMicros))
  group.inFlightCount += 1
}

export async function readBoundedIncomingMessage(
  msg: http.IncomingMessage,
  maxBytes: number,
  options?: { readonly throwOnOverflow?: boolean | undefined }
): Promise<Buffer> {
  const throwOnOverflow = options?.throwOnOverflow !== false
  const chunks: Array<Buffer> = []
  let total = 0
  for await (const chunk of msg) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    const prevTotal = total
    total += buf.byteLength
    if (total <= maxBytes) {
      chunks.push(buf)
      continue
    }
    if (!throwOnOverflow) {
      const remaining = maxBytes - prevTotal
      if (remaining > 0) {
        chunks.push(buf.subarray(0, remaining))
      }
      msg.destroy()
      break
    }
    const overflowErr = new LastHopResponseTooLargeError({
      maxBytes,
      observedBytes: total,
      message: `Upstream response body exceeded ${maxBytes} byte limit.`
    })
    msg.destroy()
    throw overflowErr
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0)
}

export async function rollbackLastHopPaidSettlementAsync(input: {
  readonly state: ActivePaidLastHopSettlement
  readonly clearingHandler: CapabilityClearingHandler | undefined
  readonly spendTracker: RefundableTurnSpendTracker
  readonly outcome?: Exclude<CapabilityReceiptOutcome, "served"> | undefined
}): Promise<void> {
  if (input.state.rolledBack || input.state.finalized) {
    return
  }
  input.state.rolledBack = true

  const receiptId = input.state.settlement.receiptId?.trim()
  if (receiptId) {
    const map = getReceiptGroupMap(input.clearingHandler)
    const group = map.get(receiptId)
    if (group) {
      group.inFlightCount = Math.max(0, group.inFlightCount - 1)
      if (group.anyServed || group.inFlightCount > 0 || group.refundExecuted) {
        return
      }
      group.refundExecuted = true
      if (group.totalHeldUsdMicros > 0) {
        input.spendTracker.refundTurnSpend(group.totalHeldUsdMicros, group.turnId, group.pluginId)
        group.totalHeldUsdMicros = 0
      }
    } else {
      const cleanDebit = Math.max(0, Math.round(input.state.settlement.debitedUsdMicros))
      if (cleanDebit > 0) {
        input.spendTracker.refundTurnSpend(cleanDebit, input.state.turnId, input.state.pluginId)
      }
    }
  } else {
    const cleanDebit = Math.max(0, Math.round(input.state.settlement.debitedUsdMicros))
    if (cleanDebit > 0) {
      input.spendTracker.refundTurnSpend(cleanDebit, input.state.turnId, input.state.pluginId)
    }
  }

  const refundable = input.clearingHandler as RefundAndInspectCapableClearingHandler | undefined
  if (!receiptId || typeof refundable?.refundOrFailCall !== "function") {
    return
  }

  try {
    const out = refundable.refundOrFailCall(receiptId, input.outcome ?? "failed_before_answer")
    if (out instanceof Promise) {
      await out
    }
  } catch (err) {
    recordNonFatalError("lastHopProxy.refundOrFailCall", err)
  }
}

export function finalizeLastHopServedSettlement(input: {
  readonly state: ActivePaidLastHopSettlement
  readonly clearingHandler: CapabilityClearingHandler | undefined
  readonly onReceiptSettled?: LastHopReceiptSettledCallback | undefined
}): void {
  if (input.state.rolledBack || input.state.finalized) {
    return
  }
  input.state.finalized = true

  const receiptId = input.state.settlement.receiptId?.trim()
  if (!input.state.settlement.approved || !receiptId) {
    return
  }

  const map = getReceiptGroupMap(input.clearingHandler)
  const group = map.get(receiptId)
  if (group) {
    group.anyServed = true
    group.inFlightCount = Math.max(0, group.inFlightCount - 1)
  }

  const handler = input.clearingHandler as RefundAndInspectCapableClearingHandler | undefined
  let record: SettledX402CallRecord | undefined
  try {
    if (typeof handler?.confirmCallServed === "function") {
      record = handler.confirmCallServed(receiptId)
    } else if (typeof handler?.getRecordByReceiptId === "function") {
      record = handler.getRecordByReceiptId(receiptId)
    }
  } catch (err) {
    recordNonFatalError("lastHopProxy.confirmCallServed", err)
  }

  const receipt = record?.receiptEnvelope.receipt
  if (!receipt || receipt.outcome !== "served") {
    return
  }

  if (group?.settledNotified) {
    return
  }
  if (group) {
    group.settledNotified = true
  }

  const effectiveDebitedUsdMicros =
    record?.debitedUsdMicros !== undefined && record.debitedUsdMicros > 0
      ? Math.round(record.debitedUsdMicros)
      : group && group.totalHeldUsdMicros > 0
        ? group.totalHeldUsdMicros
        : Math.max(0, Math.round(input.state.settlement.debitedUsdMicros))

  if (input.onReceiptSettled) {
    try {
      input.onReceiptSettled({
        pluginId: input.state.pluginId,
        receipt,
        debitedUsdMicros: effectiveDebitedUsdMicros
      })
    } catch (err) {
      recordNonFatalError("lastHopProxy.onReceiptSettled", err)
    }
  }
}

export type SettleAndRetryX402Outcome =
  | {
      readonly kind: "settled_retry_ok"
      readonly upstreamRes: http.IncomingMessage
      readonly activePaidSettlement: ActivePaidLastHopSettlement
    }
  | {
      readonly kind: "refused_402"
      readonly errorCode: string
      readonly errorMessage: string
    }
  | {
      readonly kind: "retry_failed_refunded"
      readonly errorMessage: string
    }

export async function settleAndRetryLastHopX402Challenge(input: {
  readonly initialUpstreamRes: http.IncomingMessage
  readonly activePluginId: string
  readonly hostTurnId: string
  readonly method: string
  readonly targetUrlString: string
  readonly outgoingBody: Buffer
  readonly outgoingHeaders: Readonly<Record<string, string | Array<string>>>
  readonly grantOverride?: PluginGrantRecord | undefined
  readonly clearingHandler?: CapabilityClearingHandler | undefined
  readonly spendTracker: RefundableTurnSpendTracker
  readonly parseQuote: (
    headers: http.IncomingHttpHeaders,
    bodyText: string
  ) =>
    | {
        readonly challengeHeader: string
        readonly quotedMsat: number
        readonly quotedUsdMicros: number
      }
    | undefined
  readonly settleChallenge: (challenge: {
    readonly pluginId: string
    readonly requestDigest: string
    readonly challengeHeader: string
    readonly quotedMsat: number
    readonly quotedUsdMicros: number
    readonly turnId: string
    readonly grantOverride?: PluginGrantRecord | undefined
    readonly clearingHandler?: CapabilityClearingHandler | undefined
  }) => Promise<X402SettlementResult>
  readonly encodeHeaderValue: (value: string) => string
  readonly retryRoundTrip: (
    retryHeaders: Record<string, string | Array<string>>
  ) => Promise<http.IncomingMessage>
  readonly resolveBudgetErrorCode: (err: unknown) => string
  readonly scrubErrorMessage: (rawMessage: string) => string
}): Promise<SettleAndRetryX402Outcome> {
  const challengeBodyBuf = await readBoundedIncomingMessage(input.initialUpstreamRes, 64 * 1024, {
    throwOnOverflow: false
  })
  const parsedQuote = input.parseQuote(
    input.initialUpstreamRes.headers,
    challengeBodyBuf.toString("utf8")
  )
  const reqDigest = crypto
    .createHash("sha256")
    .update(input.method)
    .update("\0")
    .update(input.targetUrlString)
    .update("\0")
    .update(input.outgoingBody)
    .digest("hex")

  let settlement: X402SettlementResult
  try {
    settlement = await input.settleChallenge({
      pluginId: input.activePluginId,
      requestDigest: reqDigest,
      challengeHeader: parsedQuote?.challengeHeader ?? "x402",
      quotedMsat: parsedQuote?.quotedMsat ?? 0,
      quotedUsdMicros: parsedQuote?.quotedUsdMicros ?? 0,
      turnId: input.hostTurnId,
      grantOverride: input.grantOverride,
      clearingHandler: input.clearingHandler
    })
  } catch (x402Err) {
    const rawMsg = x402Err instanceof Error ? x402Err.message : String(x402Err)
    return {
      kind: "refused_402",
      errorCode: input.resolveBudgetErrorCode(x402Err),
      errorMessage: input.scrubErrorMessage(rawMsg)
    }
  }

  const activePaidSettlement: ActivePaidLastHopSettlement = {
    settlement,
    pluginId: input.activePluginId,
    turnId: input.hostTurnId,
    rolledBack: false,
    finalized: false
  }
  registerActiveReceiptAttempt(input.clearingHandler, activePaidSettlement)

  const retryHeaders: Record<string, string | Array<string>> = {
    ...input.outgoingHeaders
  }
  if (settlement.paymentHeader) {
    retryHeaders["x-payment"] = input.encodeHeaderValue(settlement.paymentHeader)
  }
  if (settlement.receiptId) {
    retryHeaders["x-openagents-receipt-id"] = settlement.receiptId
  }

  try {
    const upstreamRes = await input.retryRoundTrip(retryHeaders)
    return {
      kind: "settled_retry_ok",
      upstreamRes,
      activePaidSettlement
    }
  } catch (retryErr) {
    await rollbackLastHopPaidSettlementAsync({
      state: activePaidSettlement,
      clearingHandler: input.clearingHandler,
      spendTracker: input.spendTracker
    })
    return {
      kind: "retry_failed_refunded",
      errorMessage: `Paid upstream retry failed before answer: ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`
    }
  }
}

export interface StreamingMaskLike {
  readonly push: (chunk: Buffer | string) => string
  readonly flush: () => string
  readonly getRedactedCount: () => number
}

export async function deliverUpstreamResponseWithSettlementGuard(input: {
  readonly res: http.ServerResponse
  readonly upstreamRes: http.IncomingMessage
  readonly finalStatus: number
  readonly clientHeaders: Record<string, string | Array<string>>
  readonly bufferedBodyText?: string | undefined
  readonly scrubBufferedBody?:
    | ((rawText: string) => { readonly text: string; readonly redactedCount: number })
    | undefined
  readonly createBodyScrubber?: (() => StreamingMaskLike) | undefined
  readonly activePaidSettlement?: ActivePaidLastHopSettlement | undefined
  readonly clearingHandler?: CapabilityClearingHandler | undefined
  readonly spendTracker: RefundableTurnSpendTracker
  readonly onReceiptSettled?: LastHopReceiptSettledCallback | undefined
  readonly onPaidRollback: () => void
  readonly onRedactedDelta: (count: number) => void
}): Promise<void> {
  const { activePaidSettlement, finalStatus } = input
  if (activePaidSettlement && (finalStatus >= 500 || finalStatus === 402)) {
    input.onPaidRollback()
    await rollbackLastHopPaidSettlementAsync({
      state: activePaidSettlement,
      clearingHandler: input.clearingHandler,
      spendTracker: input.spendTracker
    })
  }

  if (input.bufferedBodyText !== undefined) {
    const scrubbed = input.scrubBufferedBody
      ? input.scrubBufferedBody(input.bufferedBodyText)
      : { text: input.bufferedBodyText, redactedCount: 0 }
    input.onRedactedDelta(scrubbed.redactedCount)
    const outBytes = Buffer.from(scrubbed.text, "utf8")
    input.clientHeaders["content-length"] = String(outBytes.byteLength)
    if (activePaidSettlement && finalStatus < 500 && finalStatus !== 402) {
      finalizeLastHopServedSettlement({
        state: activePaidSettlement,
        clearingHandler: input.clearingHandler,
        onReceiptSettled: input.onReceiptSettled
      })
    }
    input.res.writeHead(finalStatus, input.clientHeaders)
    input.res.end(outBytes)
    return
  }

  input.res.writeHead(finalStatus, input.clientHeaders)

  if (!input.createBodyScrubber) {
    try {
      for await (const chunk of input.upstreamRes) {
        if (!input.res.writableEnded) {
          input.res.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        }
      }
      if (activePaidSettlement && finalStatus < 500 && finalStatus !== 402) {
        finalizeLastHopServedSettlement({
          state: activePaidSettlement,
          clearingHandler: input.clearingHandler,
          onReceiptSettled: input.onReceiptSettled
        })
      }
      if (!input.res.writableEnded) input.res.end()
    } catch (err) {
      if (activePaidSettlement && !activePaidSettlement.rolledBack) {
        input.onPaidRollback()
        await rollbackLastHopPaidSettlementAsync({
          state: activePaidSettlement,
          clearingHandler: input.clearingHandler,
          spendTracker: input.spendTracker
        })
      }
      recordNonFatalError("lastHopProxy.streamRaw", err)
      input.res.destroy()
    }
    return
  }

  const bodyScrubber = input.createBodyScrubber()
  try {
    for await (const chunk of input.upstreamRes) {
      if (input.res.writableEnded) break
      const safeChunk = bodyScrubber.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      if (safeChunk.length > 0) {
        input.res.write(safeChunk)
      }
    }
    const tail = bodyScrubber.flush()
    input.onRedactedDelta(bodyScrubber.getRedactedCount())
    if (activePaidSettlement && finalStatus < 500 && finalStatus !== 402) {
      finalizeLastHopServedSettlement({
        state: activePaidSettlement,
        clearingHandler: input.clearingHandler,
        onReceiptSettled: input.onReceiptSettled
      })
    }
    if (!input.res.writableEnded) {
      if (tail.length > 0) {
        input.res.write(tail)
      }
      input.res.end()
    }
  } catch (err) {
    if (activePaidSettlement && !activePaidSettlement.rolledBack) {
      input.onPaidRollback()
      await rollbackLastHopPaidSettlementAsync({
        state: activePaidSettlement,
        clearingHandler: input.clearingHandler,
        spendTracker: input.spendTracker
      })
    }
    recordNonFatalError("lastHopProxy.streamScrubbed", err)
    input.res.destroy()
  }
}
