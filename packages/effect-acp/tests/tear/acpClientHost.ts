/**
 * Tear `effectHost` process host: ACP Streamable HTTP/SSE client using real `AcpCookieJar`
 * and `parseJsonRpcText` against `acpServerHost` over Tear's deterministic virtual network.
 */
import { effect, effectHost } from "@anomaly/tear/host/effect"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import { HttpClient, HttpClientRequest } from "effect/http"
import { parseJsonRpcText } from "../../src/rpc.ts"
import { ACP_CONNECTION_ID_HEADER, AcpCookieJar } from "../../src/transports/http.ts"

export type AcpClientAction =
  | { readonly kind: "initialize" }
  | { readonly kind: "echo"; readonly seq: number }
  | { readonly kind: "pullSse" }
  | { readonly kind: "close" }

export interface AcpClientReply {
  readonly kind: AcpClientAction["kind"]
  readonly ok: boolean
  readonly echoed?: number | undefined
  readonly receivedEventIds?: readonly number[] | undefined
}

export interface AcpClientSnapshot {
  readonly connectionId: string | null
  readonly hasAffinityCookie: boolean
  readonly lastEventId: number
  readonly seenEventIds: readonly number[]
  readonly duplicateEventCount: number
  readonly closed: boolean
}

interface ClientMutableState {
  connectionId: string | null
  readonly jar: AcpCookieJar
  lastEventId: number
  seenEventIds: number[]
  duplicateEventCount: number
  closed: boolean
}

class AcpClientService extends Context.Service<
  AcpClientService,
  {
    readonly serverUrl: string
    readonly ref: Ref.Ref<ClientMutableState>
    readonly http: HttpClient.HttpClient
  }
>()("@openagentsinc/effect-acp/TearAcpClientService") {
  static readonly layer = Layer.effect(
    AcpClientService,
    Effect.gen(function* () {
      const serverUrl = yield* Config.String("SERVER_URL")
      const http = yield* HttpClient.HttpClient
      const jar = yield* AcpCookieJar.make()
      const ref = yield* Ref.make<ClientMutableState>({
        connectionId: null,
        jar,
        lastEventId: 0,
        seenEventIds: [],
        duplicateEventCount: 0,
        closed: false
      })
      return { serverUrl, ref, http }
    })
  )
}

function parseSseFrames(text: string): Array<{ readonly id: number; readonly data: string }> {
  const frames: Array<{ readonly id: number; readonly data: string }> = []
  for (const rawBlock of text.split("\n\n")) {
    const block = rawBlock.trim()
    if (!block) continue
    let id = 0
    let data = ""
    for (const line of block.split("\n")) {
      if (line.startsWith("id:")) id = Number(line.slice(3).trim())
      else if (line.startsWith("data:")) data = line.slice(5).trim()
    }
    if (id > 0 && data) {
      frames.push({ id, data })
    }
  }
  return frames
}

export const acpClientHost = effectHost({
  runtime: effect({ patchBuiltins: true }),
  layer: (tear) =>
    AcpClientService.layer.pipe(
      Layer.provide(tear.httpClient),
      Layer.provideMerge(tear.runtime)
    ),
  env: ({ urls }) => ({
    SERVER_URL: urls["server"] ?? ""
  }),
  act: (action: AcpClientAction): Effect.Effect<AcpClientReply, unknown, AcpClientService> =>
    Effect.gen(function* () {
      const svc = yield* AcpClientService
      const st = yield* Ref.get(svc.ref)
      const base = svc.serverUrl.replace(/\/$/, "")

      if (action.kind === "initialize") {
        const req = HttpClientRequest.post(`${base}/acp`).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: 2 }
          })
        )
        const res = yield* svc.http.execute(req)
        const connId = res.headers[ACP_CONNECTION_ID_HEADER.toLowerCase()] ?? null
        const setCookie = res.headers["set-cookie"]
        if (setCookie) {
          yield* st.jar.ingestSetCookieHeaderEffect(setCookie)
        }
        const text = yield* res.text
        const parsed = parseJsonRpcText(text)
        yield* Ref.update(svc.ref, (s) => ({ ...s, connectionId: connId, closed: false }))
        return { kind: "initialize" as const, ok: parsed.kind === "message" && connId !== null }
      }

      if (action.kind === "echo") {
        const cookieHeader = st.jar.toCookieHeader()
        let req = HttpClientRequest.post(`${base}/acp`).pipe(
          HttpClientRequest.setHeader(ACP_CONNECTION_ID_HEADER, st.connectionId ?? ""),
          HttpClientRequest.bodyJsonUnsafe({
            jsonrpc: "2.0",
            id: action.seq + 10,
            method: "test/echo",
            params: { seq: action.seq }
          })
        )
        if (cookieHeader) {
          req = HttpClientRequest.setHeader(req, "cookie", cookieHeader)
        }
        const res = yield* svc.http.execute(req)
        const text = yield* res.text
        const parsed = parseJsonRpcText(text)
        const echoed =
          parsed.kind === "message" && "result" in parsed.message
            ? Number((parsed.message.result as Record<string, unknown>)["echoed"] ?? -1)
            : -1
        return { kind: "echo" as const, ok: echoed === action.seq, echoed }
      }

      if (action.kind === "pullSse") {
        const cookieHeader = st.jar.toCookieHeader()
        let req = HttpClientRequest.get(`${base}/acp`).pipe(
          HttpClientRequest.setHeader("accept", "text/event-stream"),
          HttpClientRequest.setHeader(ACP_CONNECTION_ID_HEADER, st.connectionId ?? "")
        )
        if (cookieHeader) {
          req = HttpClientRequest.setHeader(req, "cookie", cookieHeader)
        }
        if (st.lastEventId > 0) {
          req = HttpClientRequest.setHeader(req, "last-event-id", String(st.lastEventId))
        }
        const res = yield* svc.http.execute(req)
        const body = yield* res.text
        const frames = parseSseFrames(body)
        const received: number[] = []
        yield* Ref.update(svc.ref, (s) => {
          const seen = new Set(s.seenEventIds)
          let dups = s.duplicateEventCount
          let last = s.lastEventId
          const nextIds = [...s.seenEventIds]
          for (const frame of frames) {
            const p = parseJsonRpcText(frame.data)
            if (p.kind !== "message") continue
            received.push(frame.id)
            if (seen.has(frame.id)) dups += 1
            else {
              seen.add(frame.id)
              nextIds.push(frame.id)
            }
            if (frame.id > last) last = frame.id
          }
          return {
            ...s,
            lastEventId: last,
            seenEventIds: nextIds,
            duplicateEventCount: dups
          }
        })
        return { kind: "pullSse" as const, ok: res.status === 200, receivedEventIds: received }
      }

      // close
      const req = HttpClientRequest.delete(`${base}/acp`).pipe(
        HttpClientRequest.setHeader(ACP_CONNECTION_ID_HEADER, st.connectionId ?? "")
      )
      const res = yield* svc.http.execute(req)
      yield* Ref.update(svc.ref, (s) => ({ ...s, closed: true }))
      return { kind: "close" as const, ok: res.status === 204 }
    }),
  observe: (): Effect.Effect<AcpClientSnapshot, unknown, AcpClientService> =>
    Effect.gen(function* () {
      const svc = yield* AcpClientService
      const s = yield* Ref.get(svc.ref)
      return {
        connectionId: s.connectionId,
        hasAffinityCookie: s.jar.snapshot()["acp_aff"] === "node1",
        lastEventId: s.lastEventId,
        seenEventIds: [...s.seenEventIds],
        duplicateEventCount: s.duplicateEventCount,
        closed: s.closed
      }
    })
})
