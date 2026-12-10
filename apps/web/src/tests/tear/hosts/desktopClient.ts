/**
 * Process host: Effect 4 desktop client subscribing to `GET /events` SSE on the
 * `DesktopHostHub` server and driving host registration, turn submission, and revocation.
 */
import { Config, Context, Effect, Layer, Ref, Stream } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import { effect, effectHost } from "@anomaly/tear/host/effect"
import type { HubEvent } from "./hubServer.ts"

export type DesktopClientAction =
  | { readonly kind: "register" }
  | { readonly kind: "submit"; readonly text: string }
  | { readonly kind: "revoke" }

export type DesktopClientReply =
  | { readonly kind: "register"; readonly epoch: number; readonly activeGrants: number }
  | { readonly kind: "submit"; readonly accepted: boolean; readonly reason?: string }
  | { readonly kind: "revoke"; readonly epoch: number; readonly revokedCount: number }

export interface DesktopClientSnapshot {
  readonly registered: boolean
  readonly epoch: number
  readonly activeGrants: number
  readonly busy: boolean
  readonly inFlight: number
  readonly transcript: readonly string[]
}

const applyHubEvent = (snap: DesktopClientSnapshot, ev: HubEvent): DesktopClientSnapshot => {
  switch (ev.type) {
    case "host.epoch":
      return {
        ...snap,
        registered: true,
        epoch: ev.epoch,
        activeGrants: ev.activeGrants
      }
    case "turn.busy":
      return { ...snap, busy: true }
    case "turn.done":
      return {
        ...snap,
        busy: false,
        transcript: [...snap.transcript, `assistant: ${ev.reply}`]
      }
    case "turn.failed":
      return {
        ...snap,
        busy: false,
        transcript: [...snap.transcript, `error: ${ev.reason}`]
      }
  }
}

const followHubEvents = (url: string, onEvent: (ev: HubEvent) => Effect.Effect<void>) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const res = yield* client.get(url)
    let buffer = ""
    yield* res.stream.pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) =>
        Effect.gen(function* () {
          buffer += chunk
          let idx = buffer.indexOf("\n\n")
          while (idx !== -1) {
            const frame = buffer.slice(0, idx)
            buffer = buffer.slice(idx + 2)
            for (const line of frame.split("\n")) {
              if (line.startsWith("data: ")) {
                yield* onEvent(JSON.parse(line.slice(6)) as HubEvent)
              }
            }
            idx = buffer.indexOf("\n\n")
          }
        })
      )
    )
  })

class DesktopStreamClient extends Context.Service<
  DesktopStreamClient,
  {
    readonly act: (action: DesktopClientAction) => Effect.Effect<DesktopClientReply, unknown>
    readonly snapshot: Effect.Effect<DesktopClientSnapshot>
  }
>()("tear/DesktopStreamClient") {
  static readonly layer = Layer.effect(
    DesktopStreamClient,
    Effect.gen(function* () {
      const serverUrl = yield* Config.String("SERVER_URL")
      const plantedBug = yield* Config.String("PLANTED_BUG").pipe(Config.withDefault(""))
      const client = yield* HttpClient.HttpClient
      const snap = yield* Ref.make<DesktopClientSnapshot>({
        registered: false,
        epoch: 0,
        activeGrants: 0,
        busy: false,
        inFlight: 0,
        transcript: []
      })

      yield* Effect.forkScoped(
        followHubEvents(`${serverUrl}/events`, (ev) =>
          Ref.update(snap, (cur) => applyHubEvent(cur, ev))
        )
      )

      const act = (action: DesktopClientAction): Effect.Effect<DesktopClientReply, unknown> => {
        switch (action.kind) {
          case "register":
            return Effect.gen(function* () {
              const res = yield* HttpClientRequest.post(`${serverUrl}/host/register`).pipe(
                client.execute
              )
              const body = (yield* res.json) as { epoch: number; activeGrants: number }
              yield* Ref.update(snap, (cur) => ({
                ...cur,
                registered: true,
                epoch: Math.max(cur.epoch, body.epoch),
                activeGrants: body.activeGrants
              }))
              return { kind: "register" as const, epoch: body.epoch, activeGrants: body.activeGrants }
            })

          case "revoke":
            return Effect.gen(function* () {
              const res = yield* HttpClientRequest.post(`${serverUrl}/host/revoke`).pipe(
                client.execute
              )
              const body = (yield* res.json) as { epoch: number; revokedCount: number }
              yield* Ref.update(snap, (cur) => ({
                ...cur,
                epoch: Math.max(cur.epoch, body.epoch),
                activeGrants: 0
              }))
              return { kind: "revoke" as const, epoch: body.epoch, revokedCount: body.revokedCount }
            })

          case "submit":
            return Effect.gen(function* () {
              yield* Ref.update(snap, (cur) => ({ ...cur, inFlight: cur.inFlight + 1 }))
              const res = yield* HttpClientRequest.post(`${serverUrl}/turn`).pipe(
                HttpClientRequest.bodyJsonUnsafe({ text: action.text }),
                client.execute
              )
              const body = (yield* res.json) as {
                accepted: boolean
                busy?: boolean
                reason?: string
              }
              if (!body.accepted) {
                yield* Ref.update(snap, (cur) => ({ ...cur, inFlight: cur.inFlight - 1 }))
                return {
                  kind: "submit" as const,
                  accepted: false,
                  ...(body.reason !== undefined ? { reason: body.reason } : {})
                }
              }
              yield* Ref.update(snap, (cur) => ({
                ...cur,
                inFlight: cur.inFlight - 1,
                transcript: [...cur.transcript, `user: ${action.text}`],
                // Planted race: clobber `busy = false` on HTTP response when SSE `turn.busy` arrived first.
                busy: plantedBug === "response-clobbers-sse" ? false : true
              }))
              return { kind: "submit" as const, accepted: true }
            })
        }
      }

      return DesktopStreamClient.of({
        act,
        snapshot: Ref.get(snap)
      })
    })
  )
}

export const desktopClientHost = effectHost({
  runtime: effect({ patchBuiltins: true }),
  layer: (tear) =>
    DesktopStreamClient.layer.pipe(
      Layer.provide(tear.httpClient),
      Layer.provideMerge(tear.runtime)
    ),
  env: ({ urls, bug }) => ({
    SERVER_URL: urls["server"] ?? "",
    PLANTED_BUG: bug ?? ""
  }),
  act: (action: DesktopClientAction) => DesktopStreamClient.use((c) => c.act(action)),
  observe: () => DesktopStreamClient.use((c) => c.snapshot)
})

if (import.meta.main) {
  await desktopClientHost.serve()
}
