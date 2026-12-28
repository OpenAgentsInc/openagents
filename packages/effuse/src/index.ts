/**
 * `@openagentsinc/effuse` Client-Safe Isomorphic Root Entrypoint (`0` `node:*` imports, `0` server bytes).
 */
export * from "./page/index.js"
export * from "./clientValidation.js"
export * from "./liveClient.js"
export * from "./rpcClient.js"

export const PRECOGNITION_HEADER = "Precognition" as const
export const PRECOGNITION_VALIDATE_ONLY_HEADER = "Precognition-Validate-Only" as const
export const PRECOGNITION_SUCCESS_HEADER = "Precognition-Success" as const

export function buildPrecognitionHeaders(options?: {
  readonly validateOnly?: ReadonlyArray<string> | undefined
  readonly csrfToken?: string | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
}): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    [PRECOGNITION_HEADER]: "true",
    ...(options?.extraHeaders ?? {})
  }
  if (options?.validateOnly && options.validateOnly.length > 0) {
    headers[PRECOGNITION_VALIDATE_ONLY_HEADER] = options.validateOnly.join(",")
  }
  if (options?.csrfToken !== undefined && options.csrfToken.length > 0) {
    headers["X-CSRF-Token"] = options.csrfToken
  }
  return headers
}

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
