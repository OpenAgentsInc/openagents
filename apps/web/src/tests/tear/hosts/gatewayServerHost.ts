/**
 * Tear `effectHost` process host: `apps/web` Gateway + SessionEventStore + CreditLedgerService
 * wired to a Tear fake `llm` SSE stand-in service.
 *
 * Tests multi-account tenant isolation, SSE chunked upstream streaming (including mid-stream
 * `reply.cut()` drops), and exact once-per-turn USD credit settlement via `CreditLedgerService`.
 */
import { effect, effectHost } from "@anomaly/tear/host/effect"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import { HttpClient, HttpClientRequest, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  CreditLedgerService,
  type CreditLedgerServiceApi
} from "../../../server/CreditLedgerService.ts"
import {
  loadAllConversationEvents,
  SessionEventStore,
  type SessionEventStoreApi
} from "../../../server/SessionEventStore.ts"

export const GATEWAY_ACCOUNTS = ["acct_alpha", "acct_beta"] as const
export type GatewayAccount = (typeof GATEWAY_ACCOUNTS)[number]
export const INITIAL_GRANT_MICROS = 1_000_000
export const TURN_COST_MICROS = 100_000
const NOW_MS = 1_750_000_000_000

export interface GatewayServerSnapshot {
  readonly balances: Readonly<Record<GatewayAccount, number>>
  readonly settledTurnsByAccount: Readonly<Record<GatewayAccount, number>>
  readonly eventCountByAccount: Readonly<Record<GatewayAccount, number>>
  readonly crossTenantEventBleed: number
  readonly inFlightTurns: number
}

interface GatewayMutableState {
  readonly settledTurnIds: Record<GatewayAccount, Set<string>>
  inFlightTurns: number
  crossTenantEventBleed: number
  bugSeq: number
}

class GatewayServices extends Context.Service<
  GatewayServices,
  {
    readonly llmUrl: string
    readonly doubleBillBug: boolean
    readonly ledger: CreditLedgerServiceApi
    readonly store: SessionEventStoreApi
    readonly http: HttpClient.HttpClient
    readonly stateRef: Ref.Ref<GatewayMutableState>
  }
>()("tear/WebGatewayServices") {
  static readonly layer = Layer.effect(
    GatewayServices,
    Effect.gen(function* () {
      const llmUrl = yield* Config.String("LLM_URL")
      const plantedBug = yield* Config.String("PLANTED_BUG").pipe(Config.withDefault(""))
      const http = yield* HttpClient.HttpClient
      const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })
      const store = yield* SessionEventStore.makeMemoryEffect()

      for (const acct of GATEWAY_ACCOUNTS) {
        yield* ledger.grantCredits!({
          accountId: acct,
          grantId: `seed_${acct}`,
          amountMicros: INITIAL_GRANT_MICROS,
          expiresAtMs: NOW_MS + 365 * 24 * 60 * 60 * 1000,
          reason: "tear_seed",
          nowMs: NOW_MS
        })
      }

      const stateRef = yield* Ref.make<GatewayMutableState>({
        settledTurnIds: { acct_alpha: new Set(), acct_beta: new Set() },
        inFlightTurns: 0,
        crossTenantEventBleed: 0,
        bugSeq: 0
      })

      return {
        llmUrl,
        doubleBillBug: plantedBug === "double-bill-turn",
        ledger,
        store,
        http,
        stateRef
      }
    })
  )
}

const turnRoute = HttpRouter.add(
  "POST",
  "/api/v1/turn",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const body = (yield* req.json) as {
      readonly accountId: GatewayAccount
      readonly turnId: string
      readonly prompt: string
    }
    const svc = yield* GatewayServices

    const summaryBefore = yield* svc.ledger.getAccountSummary(body.accountId, NOW_MS)
    if (summaryBefore.balanceUsdMicros < TURN_COST_MICROS) {
      return yield* HttpServerResponse.json(
        { ok: false, reason: "insufficient_credits" },
        { status: 402 }
      )
    }

    yield* Ref.update(svc.stateRef, (s) => ({ ...s, inFlightTurns: s.inFlightTurns + 1 }))

    const llmOutcome = yield* HttpClientRequest.post(`${svc.llmUrl}/v1/chat/completions`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ accountId: body.accountId, prompt: body.prompt }),
      svc.http.execute,
      Effect.flatMap((res): Effect.Effect<{ readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string }, unknown> =>
        res.status >= 200 && res.status < 300
          ? res.text.pipe(Effect.map((text) => ({ ok: true as const, text })))
          : Effect.succeed({ ok: false as const, reason: `http_${res.status}` })
      ),
      Effect.catch(() => Effect.succeed({ ok: false as const, reason: "transport_cut" }))
    )

    yield* Ref.update(svc.stateRef, (s) => ({
      ...s,
      inFlightTurns: Math.max(0, s.inFlightTurns - 1)
    }))

    if (!llmOutcome.ok) {
      return yield* HttpServerResponse.json(
        { ok: false, reason: llmOutcome.reason },
        { status: 502 }
      )
    }

    const parsedText = llmOutcome.text.trim()
    if (!parsedText.includes("DONE")) {
      return yield* HttpServerResponse.json(
        { ok: false, reason: "incomplete_stream" },
        { status: 502 }
      )
    }

    const idempotencyKey = yield* Ref.modify(svc.stateRef, (s) => {
      if (svc.doubleBillBug) {
        const nextSeq = s.bugSeq + 1
        return [`${body.turnId}_bug_${nextSeq}`, { ...s, bugSeq: nextSeq }] as const
      }
      return [`turn_bill:${body.accountId}:${body.turnId}`, s] as const
    })

    const deductRes = yield* svc.ledger.deduct({
      accountId: body.accountId,
      amountMicros: TURN_COST_MICROS,
      reason: "gateway_turn",
      turnId: svc.doubleBillBug ? idempotencyKey : body.turnId,
      idempotencyKey,
      nowMs: NOW_MS
    })

    if (!deductRes.alreadyDeducted) {
      yield* svc.store.appendEvent(body.accountId, {
        conversation: `conv_${body.accountId}`,
        turn: body.turnId,
        event: {
          kind: "text_delta",
          text: `${body.accountId}:${body.turnId}:ok`
        },
        compute: "cloud",
        costMsat: 0
      })
    }

    yield* Ref.update(svc.stateRef, (s) => {
      s.settledTurnIds[body.accountId].add(body.turnId)
      return s
    })

    return yield* HttpServerResponse.json({
      ok: true,
      turnId: body.turnId,
      alreadyDeducted: Boolean(deductRes.alreadyDeducted),
      balanceUsdMicros: deductRes.balanceUsdMicros
    })
  })
)

const Routes = Layer.mergeAll(turnRoute)
const ServerLive = HttpRouter.serve(Routes, {
  disableLogger: true,
  disableListenLog: true
}).pipe(Layer.provideMerge(GatewayServices.layer))

export const gatewayServerHost = effectHost({
  runtime: effect({ patchBuiltins: true }),
  layer: (tear) =>
    ServerLive.pipe(
      Layer.provide(tear.httpServer),
      Layer.provide(tear.httpClient),
      Layer.provideMerge(tear.runtime)
    ),
  env: ({ urls, bug }) => ({
    LLM_URL: urls["llm"] ?? "",
    PLANTED_BUG: bug ?? ""
  }),
  observe: (): Effect.Effect<GatewayServerSnapshot, unknown, GatewayServices> =>
    Effect.gen(function* () {
      const svc = yield* GatewayServices
      const st = yield* Ref.get(svc.stateRef)
      const alphaSum = yield* svc.ledger.getAccountSummary("acct_alpha", NOW_MS)
      const betaSum = yield* svc.ledger.getAccountSummary("acct_beta", NOW_MS)
      const alphaEvents = yield* loadAllConversationEvents(svc.store, "acct_alpha", "conv_acct_alpha")
      const betaEvents = yield* loadAllConversationEvents(svc.store, "acct_beta", "conv_acct_beta")

      let bleed = st.crossTenantEventBleed
      for (const ev of alphaEvents) {
        const text = "text" in ev && typeof ev.text === "string" ? ev.text : ""
        if (text.startsWith("acct_beta:")) bleed += 1
      }
      for (const ev of betaEvents) {
        const text = "text" in ev && typeof ev.text === "string" ? ev.text : ""
        if (text.startsWith("acct_alpha:")) bleed += 1
      }

      return {
        balances: {
          acct_alpha: alphaSum.balanceUsdMicros,
          acct_beta: betaSum.balanceUsdMicros
        },
        settledTurnsByAccount: {
          acct_alpha: st.settledTurnIds.acct_alpha.size,
          acct_beta: st.settledTurnIds.acct_beta.size
        },
        eventCountByAccount: {
          acct_alpha: alphaEvents.length,
          acct_beta: betaEvents.length
        },
        crossTenantEventBleed: bleed,
        inFlightTurns: st.inFlightTurns
      }
    })
})
