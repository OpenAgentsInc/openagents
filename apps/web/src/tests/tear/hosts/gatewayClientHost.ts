/**
 * Tear `effectHost` process host: multi-account client submitting & retrying turns
 * against `gatewayServerHost`.
 */
import { effect, effectHost } from "@anomaly/tear/host/effect"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import { HttpClient, HttpClientRequest } from "effect/http"
import type { GatewayAccount } from "./gatewayServerHost.ts"

export type GatewayClientAction = {
  readonly kind: "submitTurn"
  readonly accountId: GatewayAccount
  readonly turnId: string
  readonly prompt: string
}

export interface GatewayClientReply {
  readonly kind: "submitTurn"
  readonly ok: boolean
  readonly httpStatus: number
  readonly alreadyDeducted?: boolean | undefined
}

export interface GatewayClientSnapshot {
  readonly submittedCount: number
  readonly succeededCount: number
  readonly failedCount: number
}

class GatewayClientSvc extends Context.Service<
  GatewayClientSvc,
  {
    readonly serverUrl: string
    readonly http: HttpClient.HttpClient
    readonly ref: Ref.Ref<{ submitted: number; succeeded: number; failed: number }>
  }
>()("tear/WebGatewayClientSvc") {
  static readonly layer = Layer.effect(
    GatewayClientSvc,
    Effect.gen(function* () {
      const serverUrl = yield* Config.String("SERVER_URL")
      const http = yield* HttpClient.HttpClient
      const ref = yield* Ref.make({ submitted: 0, succeeded: 0, failed: 0 })
      return { serverUrl, http, ref }
    })
  )
}

export const gatewayClientHost = effectHost({
  runtime: effect({ patchBuiltins: true }),
  layer: (tear) =>
    GatewayClientSvc.layer.pipe(
      Layer.provide(tear.httpClient),
      Layer.provideMerge(tear.runtime)
    ),
  env: ({ urls }) => ({ SERVER_URL: urls["gateway"] ?? "" }),
  act: (action: GatewayClientAction): Effect.Effect<GatewayClientReply, unknown, GatewayClientSvc> =>
    Effect.gen(function* () {
      const svc = yield* GatewayClientSvc
      yield* Ref.update(svc.ref, (s) => ({ ...s, submitted: s.submitted + 1 }))
      const req = HttpClientRequest.post(`${svc.serverUrl.replace(/\/$/, "")}/api/v1/turn`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          accountId: action.accountId,
          turnId: action.turnId,
          prompt: action.prompt
        })
      )
      const res = yield* svc.http.execute(req)
      const rawText = yield* res.text
      let body: { readonly ok?: boolean; readonly alreadyDeducted?: boolean } = {}
      try {
        const parsed = JSON.parse(rawText) as unknown
        if (parsed && typeof parsed === "object") {
          body = parsed as { readonly ok?: boolean; readonly alreadyDeducted?: boolean }
        }
      } catch {
        // non-JSON response
      }
      const ok = res.status === 200 && body.ok === true
      yield* Ref.update(svc.ref, (s) => ({
        ...s,
        succeeded: s.succeeded + (ok ? 1 : 0),
        failed: s.failed + (ok ? 0 : 1)
      }))
      return {
        kind: "submitTurn" as const,
        ok,
        httpStatus: res.status,
        alreadyDeducted: body.alreadyDeducted
      }
    }),
  observe: (): Effect.Effect<GatewayClientSnapshot, unknown, GatewayClientSvc> =>
    Effect.gen(function* () {
      const svc = yield* GatewayClientSvc
      const s = yield* Ref.get(svc.ref)
      return {
        submittedCount: s.submitted,
        succeededCount: s.succeeded,
        failedCount: s.failed
      }
    })
})
