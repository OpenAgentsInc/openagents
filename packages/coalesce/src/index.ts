/**
 * `@openagentsinc/coalesce` Client-Safe Root Entrypoint (`0` `node:*` imports, `0` server bytes).
 *
 * Exports 100% of Coalesce's client/bridge/ML/GPU ports (`PsionicService`, `AppleFmRecap`,
 * `CoalesceBinaryPort`, `CoalesceHostPort`, `CoalesceSurfacePort`, `ZeratulWorkbenchModel`,
 * `CoalesceTearTestLayer`) and re-exports client-safe `@openagentsinc/server-core` /
 * `@openagentsinc/server-core/page` helpers configured for `__COALESCE_PAGE__` + `X-Coalesce`.
 */
import type { Option } from "effect"
import {
  type BuildEffuseVisitHeadersOptions,
  buildEffuseVisitHeaders,
  createEffuseLiveClient,
  createEffuseRpcClient,
  type DocumentScriptLookupLike,
  type EffuseBroadcastClientEnvelope,
  type EffuseChannelClientSubscription,
  type EffuseChannelKind,
  type EffuseChannelSubscribeRequest,
  EffusePageClientError,
  type EffusePageProtocolClientOptions,
  type EffusePageVisitEnvelope,
  type EffusePresenceMember,
  EffuseRpcClientError,
  type FetchEffusePageVisitOptions,
  fetchEffusePageVisit,
  mergeEffusePageProps,
  mergePartialEffuseProps,
  readEmbeddedEffusePage
} from "@openagentsinc/server-core"

export * from "@openagentsinc/server-core"
export * from "./PsionicService.js"
export * from "./CoalesceBinaryPort.js"
export * from "./CoalesceHostPort.js"
export * from "./CoalesceSurfacePort.js"
export * from "./ZeratulWorkbenchModel.js"
export * from "./gpu/index.js"
export * from "./testing/CoalesceTearTestLayer.js"

export const COALESCE_PAGE_SCRIPT_ID = "__COALESCE_PAGE__" as const
export const COALESCE_HEADER = "X-Coalesce" as const
export const COALESCE_VERSION_HEADER = "X-Coalesce-Version" as const
export const COALESCE_LOCATION_HEADER = "X-Coalesce-Location" as const
export const COALESCE_PARTIAL_DATA_HEADER = "X-Coalesce-Partial-Data" as const
export const COALESCE_PARTIAL_EXCEPT_HEADER = "X-Coalesce-Partial-Except" as const
export const COALESCE_PARTIAL_COMPONENT_HEADER = "X-Coalesce-Partial-Component" as const

export type CoalescePageVisitEnvelope<
  Props extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>
> = EffusePageVisitEnvelope<Props>

export const CoalescePageClientError = EffusePageClientError
export type CoalescePageClientError = EffusePageClientError

export type CoalesceChannelKind = EffuseChannelKind
export type CoalescePresenceMember<
  Info extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>
> = EffusePresenceMember<Info>
export type CoalesceBroadcastClientEnvelope<Payload = unknown> =
  EffuseBroadcastClientEnvelope<Payload>
export type CoalesceChannelSubscribeRequest = EffuseChannelSubscribeRequest
export type CoalesceChannelClientSubscription<Payload = unknown> =
  EffuseChannelClientSubscription<Payload>

/**
 * Reads and validates the embedded `<script id="__COALESCE_PAGE__" type="application/json">`
 * envelope from an SSR HTML string or a browser `Document`-like root.
 */
export function readEmbeddedCoalescePage(
  source: string | DocumentScriptLookupLike,
  options?: EffusePageProtocolClientOptions | undefined
): Option.Option<CoalescePageVisitEnvelope> {
  return readEmbeddedEffusePage(source, {
    scriptId: options?.scriptId ?? COALESCE_PAGE_SCRIPT_ID,
    headerPrefix: options?.headerPrefix ?? COALESCE_HEADER
  })
}

/**
 * Builds protocol headers for an `X-Coalesce: true` client navigation or partial/deferred reload.
 */
export function buildCoalesceVisitHeaders(
  options: BuildEffuseVisitHeadersOptions = {}
): Record<string, string> {
  return buildEffuseVisitHeaders({
    ...options,
    scriptId: options.scriptId ?? COALESCE_PAGE_SCRIPT_ID,
    headerPrefix: options.headerPrefix ?? COALESCE_HEADER
  })
}

/**
 * Executes an `X-Coalesce: true` client page visit, returning either the decoded JSON page envelope
 * or a `409` `X-Coalesce-Location` asset/OTA version reload instruction.
 */
export const fetchCoalescePageVisit = (
  url: string,
  options: FetchEffusePageVisitOptions = {}
) =>
  fetchEffusePageVisit(url, {
    ...options,
    scriptId: options.scriptId ?? COALESCE_PAGE_SCRIPT_ID,
    headerPrefix: options.headerPrefix ?? COALESCE_HEADER
  })

export const mergePartialCoalesceProps = mergePartialEffuseProps
export const mergeCoalescePageProps = mergeEffusePageProps
export const createCoalesceLiveClient = createEffuseLiveClient
export const createCoalesceRpcClient = createEffuseRpcClient
export const CoalesceRpcClientError = EffuseRpcClientError
export type CoalesceRpcClientError = EffuseRpcClientError
