/**
 * Tear `effectHost` process host: ACP Streamable HTTP/SSE agent server (`/acp`)
 * exercising `Acp-Connection-Id`, sticky-affinity `Set-Cookie`, `Last-Event-ID` SSE resumption,
 * JSON-RPC 2.0 request/response handling, and `DELETE /acp` clean connection termination.
 */
import { effect, effectHost } from "@anomaly/tear/host/effect"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as Stream from "effect/Stream"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { ACP_CONNECTION_ID_HEADER } from "../../src/transports/http.ts"

export interface AcpServerSnapshot {
  readonly initialized: boolean
  readonly closed: boolean
  readonly echoRequestsHandled: number
  readonly totalEventsEmitted: number
  readonly cookieHeaderSeenCount: number
  readonly lastEventIdResumes: number
}

interface ServerMutableState {
  initialized: boolean
  closed: boolean
  connectionId: string
  echoRequestsHandled: number
  nextEventId: number
  events: Array<{ readonly id: number; readonly payload: string }>
  cookieHeaderSeenCount: number
  lastEventIdResumes: number
}

class AcpServerState extends Context.Service<
  AcpServerState,
  {
    readonly ref: Ref.Ref<ServerMutableState>
    readonly dropResumption: boolean
  }
>()("@openagentsinc/effect-acp/TearAcpServerState") {
  static readonly layer = Layer.effect(
    AcpServerState,
    Effect.gen(function* () {
      const plantedBug = yield* Config.String("PLANTED_BUG").pipe(Config.withDefault(""))
      const ref = yield* Ref.make<ServerMutableState>({
        initialized: false,
        closed: false,
        connectionId: "conn_tear_1",
        echoRequestsHandled: 0,
        nextEventId: 1,
        events: [],
        cookieHeaderSeenCount: 0,
        lastEventIdResumes: 0
      })
      return { ref, dropResumption: plantedBug === "drop-sse-resumption" }
    })
  )
}

const enc = new TextEncoder()

const postAcpRoute = HttpRouter.add(
  "POST",
  "/acp",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const state = yield* AcpServerState
    const body = (yield* req.json) as {
      readonly jsonrpc: "2.0"
      readonly id?: string | number
      readonly method?: string
      readonly params?: Record<string, unknown>
    }

    const cookie = req.headers["cookie"] ?? ""
    if (cookie.includes("acp_aff=node1")) {
      yield* Ref.update(state.ref, (s) => ({
        ...s,
        cookieHeaderSeenCount: s.cookieHeaderSeenCount + 1
      }))
    }

    if (body.method === "initialize") {
      yield* Ref.update(state.ref, (s) => ({ ...s, initialized: true, closed: false }))
      return yield* HttpServerResponse.json(
        {
          jsonrpc: "2.0",
          id: body.id ?? 1,
          result: { protocolVersion: 2, info: { name: "tear-acp-server", version: "1.0.0" } }
        },
        {
          status: 200,
          headers: {
            [ACP_CONNECTION_ID_HEADER]: "conn_tear_1",
            "set-cookie": "acp_aff=node1; Path=/; HttpOnly"
          }
        }
      )
    }

    if (body.method === "test/echo") {
      const seq = Number(body.params?.["seq"] ?? 0)
      const eventId = yield* Ref.modify(state.ref, (s) => {
        const id = s.nextEventId
        const notif = JSON.stringify({
          jsonrpc: "2.0",
          method: "session/update",
          params: { seq, eventId: id }
        })
        return [
          id,
          {
            ...s,
            echoRequestsHandled: s.echoRequestsHandled + 1,
            nextEventId: id + 1,
            events: [...s.events, { id, payload: notif }]
          }
        ] as const
      })
      return yield* HttpServerResponse.json(
        {
          jsonrpc: "2.0",
          id: body.id ?? 0,
          result: { echoed: seq, eventId }
        },
        { status: 200 }
      )
    }

    return yield* HttpServerResponse.json(
      { jsonrpc: "2.0", id: body.id ?? null, error: { code: -32601, message: "Method not found" } },
      { status: 200 }
    )
  })
)

const getAcpSseRoute = HttpRouter.add(
  "GET",
  "/acp",
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const state = yield* AcpServerState
    const lastIdRaw = req.headers["last-event-id"]
    const lastId = lastIdRaw ? Number(lastIdRaw) : 0
    const cookie = req.headers["cookie"] ?? ""

    const snap = yield* Ref.modify(state.ref, (s) => [
      s,
      {
        ...s,
        cookieHeaderSeenCount:
          s.cookieHeaderSeenCount + (cookie.includes("acp_aff=node1") ? 1 : 0),
        lastEventIdResumes: s.lastEventIdResumes + (lastId > 0 ? 1 : 0)
      }
    ] as const)

    const toSend = state.dropResumption
      ? []
      : snap.events.filter((ev) => ev.id > lastId)

    const chunks = toSend.map((ev) => enc.encode(`id: ${ev.id}\ndata: ${ev.payload}\n\n`))
    return HttpServerResponse.stream(Stream.fromIterable(chunks), {
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache"
      }
    })
  })
)

const deleteAcpRoute = HttpRouter.add(
  "DELETE",
  "/acp",
  Effect.gen(function* () {
    const state = yield* AcpServerState
    yield* Ref.update(state.ref, (s) => ({ ...s, closed: true }))
    return HttpServerResponse.empty({ status: 204 })
  })
)

const Routes = Layer.mergeAll(postAcpRoute, getAcpSseRoute, deleteAcpRoute)
const ServerLive = HttpRouter.serve(Routes, {
  disableLogger: true,
  disableListenLog: true
}).pipe(Layer.provideMerge(AcpServerState.layer))

export const acpServerHost = effectHost({
  runtime: effect({ patchBuiltins: true }),
  layer: (tear) =>
    ServerLive.pipe(
      Layer.provide(tear.httpServer),
      Layer.provide(tear.httpClient),
      Layer.provideMerge(tear.runtime)
    ),
  env: ({ bug }) => ({ PLANTED_BUG: bug ?? "" }),
  observe: (): Effect.Effect<AcpServerSnapshot, unknown, AcpServerState> =>
    Effect.gen(function* () {
      const state = yield* AcpServerState
      const s = yield* Ref.get(state.ref)
      return {
        initialized: s.initialized,
        closed: s.closed,
        echoRequestsHandled: s.echoRequestsHandled,
        totalEventsEmitted: s.events.length,
        cookieHeaderSeenCount: s.cookieHeaderSeenCount,
        lastEventIdResumes: s.lastEventIdResumes
      }
    })
})
