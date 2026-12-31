/**
 * `@openagentsinc/server-core` Client-Safe Isomorphic Root Entrypoint (`0` `node:*` imports, `0` server bytes).
 */
export * from "./page/index.js"
export * from "./liveClient.js"
export * from "./rpcClient.js"

export type EffuseChannelKind = "public" | "private" | "presence"

export interface EffusePresenceMember<
  Info extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>
> {
  readonly id: string
  readonly info: Info
}

export interface EffuseBroadcastClientEnvelope<Payload = unknown> {
  readonly channel: string
  readonly event: string
  readonly payload: Payload
  readonly sentAtIso: string
}

export interface EffuseChannelSubscribeRequest {
  readonly channel: string
  readonly socketId: string
  readonly channelData?: Readonly<Record<string, unknown>> | undefined
}

export interface EffuseChannelClientSubscription<Payload = unknown> {
  readonly channel: string
  readonly kind: EffuseChannelKind
  readonly unsubscribe: () => void
  readonly onEvent: (event: string, listener: (payload: Payload) => void) => () => void
}
