/**
 * Process host: real `DesktopHostHub.layerMemory` + Effect `HttpRouter` SSE event bus +
 * `HttpClient` calling Tear's stand-in `llm` service. Zero Tear imports in production code.
 */
import { Config, Context, Effect, Layer, PubSub, Ref, Stream } from "effect"
import {
  HttpClient,
  HttpClientRequest,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse
} from "effect/http"
import { effect, effectHost } from "@anomaly/tear/host/effect"
import { DesktopHostHub } from "../../../server/DesktopHostHub.ts"

export const ACCOUNT_ID = "acct_tear"
export const HOST_ID = "host-tear-1"

export type HubEvent =
  | { readonly type: "host.epoch"; readonly epoch: number; readonly activeGrants: number }
  | { readonly type: "turn.busy" }
  | { readonly type: "turn.done"; readonly reply: string }
  | { readonly type: "turn.failed"; readonly reason: string }

export interface HubSessionState {
  readonly busy: boolean
  readonly transcript: readonly string[]
}

export interface HubServerSnapshot {
  readonly registered: boolean
  readonly epoch: number
  readonly activeGrants: number
  readonly busy: boolean
  readonly transcript: readonly string[]
}

class HubStreamState extends Context.Service<
  HubStreamState,
  {
    readonly session: Ref.Ref<HubSessionState>
    readonly events: PubSub.PubSub<HubEvent>
  }
>()("tear/HubStreamState") {
  static readonly layer = Layer.effect(
    HubStreamState,
    Effect.gen(function* () {
      const session = yield* Ref.make<HubSessionState>({ busy: false, transcript: [] })
      const events = yield* PubSub.unbounded<HubEvent>()
      return HubStreamState.of({ session, events })
    })
  )
}

type LlmChatResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string }

class LlmUpstream extends Context.Service<
  LlmUpstream,
  { readonly chat: (prompt: string) => Effect.Effect<LlmChatResult> }
>()("tear/LlmUpstream") {
  static readonly layer = Layer.effect(
    LlmUpstream,
    Effect.gen(function* () {
      const llmUrl = yield* Config.String("LLM_URL")
      const client = yield* HttpClient.HttpClient
      return LlmUpstream.of({
        chat: (prompt): Effect.Effect<LlmChatResult> =>
          HttpClientRequest.post(`${llmUrl}/v1/chat`).pipe(
            HttpClientRequest.bodyJsonUnsafe({ prompt }),
            client.execute,
            Effect.flatMap((res): Effect.Effect<LlmChatResult, unknown> =>
              res.status >= 200 && res.status < 300
                ? res.json.pipe(
                    Effect.map(
                      (body): LlmChatResult => ({
                        ok: true,
                        text: String((body as { text?: unknown }).text ?? "")
                      })
                    )
                  )
                : Effect.succeed<LlmChatResult>({ ok: false, reason: `http_${res.status}` })
            ),
            Effect.catch((): Effect.Effect<LlmChatResult> =>
              Effect.succeed<LlmChatResult>({ ok: false, reason: "transport_error" })
            ),
            Effect.withSpan("hub.llm.chat")
          )
      })
    })
  )
}

const encoder = new TextEncoder()

const eventsRoute = HttpRouter.add(
  "GET",
  "/events",
  Effect.gen(function* () {
    const state = yield* HubStreamState
    const stream = Stream.fromPubSub(state.events).pipe(
      Stream.map((ev) => encoder.encode(`data: ${JSON.stringify(ev)}\n\n`))
    )
    return HttpServerResponse.stream(stream, { contentType: "text/event-stream" })
  })
)

const registerRoute = HttpRouter.add(
  "POST",
  "/host/register",
  Effect.gen(function* () {
    const hub = yield* DesktopHostHub
    const state = yield* HubStreamState
    const presence = yield* hub.registerHost(ACCOUNT_ID, {
      hostId: HOST_ID,
      label: "Tear Desktop",
      workspaceRoots: ["/workspace/openagents"]
    })
    yield* hub.issueGrant(ACCOUNT_ID, HOST_ID, {
      workspaceRoots: ["/workspace/openagents"],
      ttlSeconds: 300
    })
    const listed = yield* hub.listHosts(ACCOUNT_ID)
    const hostEntry = listed.hosts.find((h) => h.id === HOST_ID)
    const epoch = hostEntry?.epoch ?? presence.epoch
    const activeGrants = hostEntry?.activeGrants.length ?? 0
    yield* PubSub.publish(state.events, { type: "host.epoch", epoch, activeGrants })
    return yield* HttpServerResponse.json({ ok: true, epoch, activeGrants })
  })
)

const revokeRoute = HttpRouter.add(
  "POST",
  "/host/revoke",
  Effect.gen(function* () {
    const hub = yield* DesktopHostHub
    const state = yield* HubStreamState
    const revoked = yield* hub.revokeHost(ACCOUNT_ID, HOST_ID, { reason: "tear-revoke" })
    yield* PubSub.publish(state.events, {
      type: "host.epoch",
      epoch: revoked.epoch,
      activeGrants: 0
    })
    return yield* HttpServerResponse.json({
      ok: true,
      epoch: revoked.epoch,
      revokedCount: revoked.revokedCount
    })
  })
)

const turnRoute = HttpRouter.add(
  "POST",
  "/turn",
  Effect.gen(function* () {
    const hub = yield* DesktopHostHub
    const state = yield* HubStreamState
    const llm = yield* LlmUpstream
    const req = yield* HttpServerRequest.HttpServerRequest
    const body = (yield* req.json) as { text: string }

    const listed = yield* hub.listHosts(ACCOUNT_ID)
    const hostEntry = listed.hosts.find((h) => h.id === HOST_ID)
    if (!hostEntry || hostEntry.activeGrants.length <= 0) {
      return yield* HttpServerResponse.json({ accepted: false, reason: "no_active_grant" }, { status: 403 })
    }

    yield* Ref.update(state.session, (s) => ({
      ...s,
      busy: true,
      transcript: [...s.transcript, `user: ${body.text}`]
    }))
    yield* PubSub.publish(state.events, { type: "turn.busy" })
    // Yield so the SSE Stream.fromPubSub fiber flushes the `turn.busy` chunk into the switch
    // concurrently with the HTTP response.
    for (let i = 0; i < 4; i++) {
      yield* Effect.yieldNow
    }

    // Upstream LLM call outlives the HTTP acceptance response, streaming completion over SSE.
    yield* Effect.forkDetach(
      Effect.gen(function* () {
        const result = yield* llm.chat(body.text)
        if (result.ok) {
          yield* Ref.update(state.session, (s) => ({
            busy: false,
            transcript: [...s.transcript, `assistant: ${result.text}`]
          }))
          yield* PubSub.publish(state.events, { type: "turn.done", reply: result.text })
        } else {
          yield* Ref.update(state.session, (s) => ({
            busy: false,
            transcript: [...s.transcript, `error: ${result.reason}`]
          }))
          yield* PubSub.publish(state.events, { type: "turn.failed", reason: result.reason })
        }
      })
    )

    return yield* HttpServerResponse.json({ accepted: true, busy: true })
  })
)

const Routes = Layer.mergeAll(eventsRoute, registerRoute, revokeRoute, turnRoute)
const AppLive = Layer.mergeAll(DesktopHostHub.layerMemory, HubStreamState.layer, LlmUpstream.layer)
const ServerLive = HttpRouter.serve(Routes, {
  disableLogger: true,
  disableListenLog: true
}).pipe(Layer.provideMerge(AppLive))

export const hubServerHost = effectHost({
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
  observe: (): Effect.Effect<HubServerSnapshot, unknown, DesktopHostHub | HubStreamState> =>
    Effect.gen(function* () {
      const hub = yield* DesktopHostHub
      const state = yield* HubStreamState
      const listed = yield* hub.listHosts(ACCOUNT_ID)
      const hostEntry = listed.hosts.find((h) => h.id === HOST_ID)
      const sess = yield* Ref.get(state.session)
      return {
        registered: hostEntry !== undefined,
        epoch: hostEntry?.epoch ?? 0,
        activeGrants: hostEntry?.activeGrants.length ?? 0,
        busy: sess.busy,
        transcript: [...sess.transcript]
      }
    })
})

if (import.meta.main) {
  await hubServerHost.serve()
}
