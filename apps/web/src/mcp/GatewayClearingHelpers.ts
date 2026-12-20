/**
 * Pure Effect `/mcp/up/:plugin` Upstream Relay & Paid `x402` Refund Helpers (`PLG-06`, `#14933`).
 *
 * Extracted from `apps/web/src/mcp/Gateway.ts` so `Gateway.ts` stays well under the 1,500-line
 * ceiling with zero circular imports (`Gateway.ts -> GatewayClearingHelpers.ts`).
 *
 * Enforces:
 *   1. Unconditional pre-`JSON.parse` raw-byte `assertMcpWireJsonSafeEffect` on all non-empty
 *      `/mcp/up/:plugin` request bodies regardless of `Content-Type` (`C3-02`).
 *   2. Unconditional `scanMcpWireStreamPayload` on all non-empty `2xx`/`3xx` (and any JSON/SSE)
 *      upstream responses regardless of `Content-Type` (`C3-02`).
 *   3. Automatic `refundOrFailCall(receiptId, "failed_before_answer")` + `X402TurnSpendTracker`
 *      debit rollback whenever a paid post-`402` upstream retry throws, returns HTTP `>= 500` or
 *      `402`, or fails response wire validation (`R12` #2).
 */
import { Effect } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import {
  DuplicateJsonKeyWireError,
  assertMcpWireJsonSafeEffect,
  scanMcpWireStreamPayload
} from "@openagentsinc/agent/mcp/mcpWireGuard.ts"
import {
  type ConnectorMultiAccountState,
  extractRequestedAccountProfileHeader,
  X402BudgetExceededError,
  type X402TurnSpendTracker
} from "@openagentsinc/agent/sandbox/pluginAccountBroker.ts"
import { scrubSecretsWithIntervals } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import type {
  CapabilityClearingHandler,
  X402SettlementResult
} from "@openagentsinc/shared/plugin-vnext.ts"
import type { McpConnectorRecord, VaultError } from "./CredentialVault.ts"

export interface RefundCapableClearingHandler extends CapabilityClearingHandler {
  readonly refundOrFailCall?: (
    receiptId: string,
    outcome?: "refunded" | "failed_before_answer"
  ) => unknown
}

export function rollbackTurnSpendDebit(
  spendTracker: X402TurnSpendTracker,
  debitedUsdMicros: number,
  turnId?: string | undefined,
  pluginId?: string | undefined
): void {
  const cleanDebit = Math.max(0, Math.round(debitedUsdMicros))
  if (cleanDebit <= 0) return
  spendTracker.refundTurnSpend(cleanDebit, turnId, pluginId)
}

export const rollbackPaidGatewaySettlementEffect = (input: {
  readonly clearingHandler: CapabilityClearingHandler | undefined
  readonly spendTracker: X402TurnSpendTracker
  readonly settlement: X402SettlementResult
  readonly turnId?: string | undefined
  readonly pluginId?: string | undefined
}): Effect.Effect<void> =>
  Effect.gen(function* () {
    rollbackTurnSpendDebit(
      input.spendTracker,
      input.settlement.debitedUsdMicros,
      input.turnId,
      input.pluginId
    )

    const receiptId = input.settlement.receiptId?.trim()
    const refundable = input.clearingHandler as RefundCapableClearingHandler | undefined
    if (!receiptId || typeof refundable?.refundOrFailCall !== "function") {
      return
    }

    const invokeRefund = Effect.suspend((): Effect.Effect<void, unknown> => {
      try {
        const out = refundable.refundOrFailCall!(receiptId, "failed_before_answer")
        if (Effect.isEffect(out)) {
          return (out as Effect.Effect<unknown, unknown>).pipe(Effect.asVoid)
        }
        if (out instanceof Promise) {
          return Effect.tryPromise({
            try: () => out,
            catch: (err) => err
          }).pipe(Effect.asVoid)
        }
        return Effect.void
      } catch (err) {
        return Effect.fail(err)
      }
    })

    const refundExit = yield* Effect.result(invokeRefund)
    if (refundExit._tag === "Failure") {
      recordNonFatalError("gatewayClearing.refundOrFailCall", refundExit.failure)
    }
  })

export interface PluginUpstreamRelayRequest {
  readonly accountId: string
  readonly projectId: string
  readonly pluginId: string
  readonly method: "GET" | "POST" | "DELETE"
  readonly rawBody?: string | Uint8Array | undefined
  readonly headers?: Readonly<Record<string, string | undefined>> | undefined
  readonly publicOrigin: string
  readonly turnId?: string | undefined
}

export interface PluginUpstreamRelayResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

export const executePluginUpstreamRelayEffect = <E>(deps: {
  readonly http: HttpClient.HttpClient
  readonly multiAccount: ConnectorMultiAccountState
  readonly clearingHandler: CapabilityClearingHandler | undefined
  readonly loadRequiredConnector: (
    accountId: string,
    projectId: string,
    connectorId: string,
    requireEnabled?: boolean
  ) => Effect.Effect<McpConnectorRecord, E>
  readonly resolveInitialAccessToken: (
    connector: McpConnectorRecord
  ) => Effect.Effect<string | undefined>
  readonly buildHeadersForConnector: (
    connector: McpConnectorRecord,
    accessToken?: string | undefined,
    extraHeaders?: Readonly<Record<string, string>> | undefined,
    requestedProfileId?: string | undefined
  ) => Effect.Effect<Record<string, string>, VaultError | E>
  readonly mapBuildHeadersError: (connectorId: string, err: VaultError | E) => E
  readonly collectScrubSecretsForConnector: (
    connector: McpConnectorRecord,
    activeToken?: string | undefined
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly makeGatewayError: (opts: {
    readonly connectorId: string
    readonly status: number
    readonly code: string
    readonly message: string
  }) => E
  readonly input: PluginUpstreamRelayRequest
}): Effect.Effect<PluginUpstreamRelayResponse, E> =>
  Effect.gen(function* () {
    const { input } = deps
    const cleanPlugin = input.pluginId.trim()

    let bodyText = ""
    if (input.rawBody !== undefined) {
      const hasNonEmptyRawBody =
        typeof input.rawBody === "string"
          ? input.rawBody.length > 0
          : input.rawBody.byteLength > 0
      if (hasNonEmptyRawBody) {
        bodyText = yield* assertMcpWireJsonSafeEffect(input.rawBody).pipe(
          Effect.mapError((err) =>
            deps.makeGatewayError({
              connectorId: cleanPlugin,
              status: 400,
              code: err.reason,
              message: err.message
            })
          )
        )
      }
    }

    const primaryConnector = yield* Effect.result(
      deps.loadRequiredConnector(input.accountId, input.projectId, cleanPlugin, true)
    )
    let connector: McpConnectorRecord
    if (primaryConnector._tag === "Success") {
      connector = primaryConnector.success
    } else if (cleanPlugin.includes("/")) {
      const slugFallback = cleanPlugin
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40)
      connector = yield* deps.loadRequiredConnector(
        input.accountId,
        input.projectId,
        slugFallback,
        true
      )
    } else {
      return yield* Effect.fail(primaryConnector.failure)
    }

    const initialToken = yield* deps.resolveInitialAccessToken(connector)
    const requestedProfile = extractRequestedAccountProfileHeader(input.headers)
    const outboundHeaders = yield* deps
      .buildHeadersForConnector(connector, initialToken, undefined, requestedProfile)
      .pipe(Effect.mapError((err) => deps.mapBuildHeadersError(cleanPlugin, err)))

    if (input.headers?.["mcp-session-id"]) {
      outboundHeaders["mcp-session-id"] = input.headers["mcp-session-id"]
    }
    if (input.headers?.["accept"]) outboundHeaders["accept"] = input.headers["accept"]
    if (bodyText.length > 0) outboundHeaders["content-type"] = "application/json"

    const executeOnce = (hdrs: Readonly<Record<string, string>>) =>
      Effect.gen(function* () {
        let req = HttpClientRequest.make(input.method)(connector.url)
        for (const [k, v] of Object.entries(hdrs)) {
          req = HttpClientRequest.setHeader(req, k, v)
        }
        if (bodyText.length > 0 && input.method === "POST") {
          req = HttpClientRequest.bodyText(req, bodyText, "application/json")
        }
        const resp = yield* deps.http.execute(req).pipe(
          Effect.mapError((err) =>
            deps.makeGatewayError({
              connectorId: cleanPlugin,
              status: 502,
              code: "upstream_error",
              message: String(err)
            })
          )
        )
        const respText = yield* resp.text.pipe(Effect.orElseSucceed(() => ""))
        return {
          status: resp.status,
          headers: resp.headers as Readonly<Record<string, string>>,
          body: respText
        }
      })

    let upstreamResp = yield* executeOnce(outboundHeaders)
    let paidSettlement: X402SettlementResult | undefined
    let paidSettlementRefunded = false

    const rollbackPaidIfNeeded: Effect.Effect<void> = Effect.suspend(() => {
      if (!paidSettlement || paidSettlementRefunded) {
        return Effect.void
      }
      paidSettlementRefunded = true
      return rollbackPaidGatewaySettlementEffect({
        clearingHandler: deps.clearingHandler,
        spendTracker: deps.multiAccount.spendTracker,
        settlement: paidSettlement,
        turnId: input.turnId,
        pluginId: cleanPlugin
      })
    })

    if (upstreamResp.status === 402) {
      const settlement = yield* Effect.tryPromise({
        try: () =>
          deps.multiAccount.settleX402({
            pluginId: cleanPlugin,
            method: input.method,
            targetUrl: connector.url,
            bodyText,
            responseHeaders: upstreamResp.headers,
            responseBody: upstreamResp.body,
            turnId: input.turnId
          }),
        catch: (err) =>
          deps.makeGatewayError({
            connectorId: cleanPlugin,
            status: 402,
            code: err instanceof X402BudgetExceededError ? err.code : "x402_refused",
            message: err instanceof Error ? err.message : String(err)
          })
      })
      paidSettlement = settlement

      const paidHeaders: Record<string, string> = { ...outboundHeaders }
      if (settlement.paymentHeader) paidHeaders["x-payment"] = settlement.paymentHeader
      if (settlement.receiptId) paidHeaders["x-openagents-receipt-id"] = settlement.receiptId

      const retryOutcome = yield* Effect.result(executeOnce(paidHeaders))
      if (retryOutcome._tag === "Failure") {
        yield* rollbackPaidIfNeeded
        return yield* Effect.fail(retryOutcome.failure)
      }
      upstreamResp = retryOutcome.success
      if (upstreamResp.status >= 500 || upstreamResp.status === 402) {
        yield* rollbackPaidIfNeeded
      }
    }

    const ct = (upstreamResp.headers["content-type"] ?? "").toLowerCase()
    const shouldScanResponseWire =
      upstreamResp.body.trim().length > 0 &&
      (upstreamResp.status < 400 || ct.includes("json") || ct.includes("event-stream"))

    if (shouldScanResponseWire) {
      const scanOutcome = yield* Effect.result(
        Effect.try({
          try: () => scanMcpWireStreamPayload(upstreamResp.body, { allowEmpty: true }),
          catch: (err) =>
            deps.makeGatewayError({
              connectorId: cleanPlugin,
              status: 502,
              code: err instanceof DuplicateJsonKeyWireError ? err.reason : "duplicate_key",
              message: err instanceof Error ? err.message : String(err)
            })
        })
      )
      if (scanOutcome._tag === "Failure") {
        yield* rollbackPaidIfNeeded
        return yield* Effect.fail(scanOutcome.failure)
      }
    }

    const scrubSecrets = yield* deps.collectScrubSecretsForConnector(connector, initialToken)
    const scrubbed = scrubSecretsWithIntervals(upstreamResp.body, {
      secrets: scrubSecrets,
      includeBuiltinPatterns: true,
      detectEncodedSecrets: true
    })
    const safeHeaders: Record<string, string> = { "cache-control": "no-store" }
    if (upstreamResp.headers["content-type"]) {
      safeHeaders["content-type"] = upstreamResp.headers["content-type"]
    }
    if (upstreamResp.headers["mcp-session-id"]) {
      safeHeaders["mcp-session-id"] = upstreamResp.headers["mcp-session-id"]
    }
    if (paidSettlementRefunded && paidSettlement?.receiptId) {
      safeHeaders["x-openagents-refunded-receipt-id"] = paidSettlement.receiptId
    }
    return { status: upstreamResp.status, headers: safeHeaders, body: scrubbed.text }
  })
