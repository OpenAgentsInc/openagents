/**
 * React-Free `EffusePage` Client Protocol Constants & Helpers (`@openagentsinc/server-core/page`).
 *
 * HARD INVARIANT: `0` `node:*` imports and `0` server imports — safe for Browser, WebView,
 * and Desktop renderers with zero server bytes in client bundles.
 */
import { Effect, Option, Schema } from "effect"

export const EFFUSE_PAGE_SCRIPT_ID = "__EFFUSE_PAGE__" as const
export const EFFUSE_HEADER = "X-Effuse" as const
export const EFFUSE_VERSION_HEADER = "X-Effuse-Version" as const
export const EFFUSE_LOCATION_HEADER = "X-Effuse-Location" as const
export const EFFUSE_PARTIAL_DATA_HEADER = "X-Effuse-Partial-Data" as const
export const EFFUSE_PARTIAL_EXCEPT_HEADER = "X-Effuse-Partial-Except" as const
export const EFFUSE_PARTIAL_COMPONENT_HEADER = "X-Effuse-Partial-Component" as const

export interface EffusePageProtocolClientOptions {
  readonly scriptId?: string | undefined
  readonly headerPrefix?: string | undefined
}

export interface EffusePageVisitEnvelope<
  Props extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>
> {
  readonly component: string
  readonly props: Props
  readonly url: string
  readonly version: string
  readonly deferredProps?: Readonly<Record<string, ReadonlyArray<string>>> | undefined
}

export class EffusePageClientError extends Schema.TaggedError<EffusePageClientError>()(
  "EffusePageClientError",
  {
    code: Schema.Literals([
      "missing_script_element",
      "invalid_page_json",
      "network_error",
      "unexpected_response"
    ]),
    status: Schema.optional(Schema.Number),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface DocumentScriptLookupLike {
  readonly getElementById: (id: string) => { readonly textContent: string | null } | null
}

function escapeRegExpLiteral(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function parseEnvelopeJson(rawJson: string): Option.Option<EffusePageVisitEnvelope> {
  try {
    const parsed: unknown = JSON.parse(rawJson)
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as { readonly component?: unknown }).component !== "string" ||
      typeof (parsed as { readonly props?: unknown }).props !== "object" ||
      (parsed as { readonly props?: unknown }).props === null ||
      typeof (parsed as { readonly url?: unknown }).url !== "string" ||
      typeof (parsed as { readonly version?: unknown }).version !== "string"
    ) {
      return Option.none()
    }
    return Option.some(parsed as EffusePageVisitEnvelope)
  } catch {
    return Option.none()
  }
}

/**
 * Reads and validates the embedded `<script id="__EFFUSE_PAGE__" type="application/json">`
 * envelope from an SSR HTML string or a browser `Document`-like root.
 */
export function readEmbeddedEffusePage(
  source: string | DocumentScriptLookupLike,
  options?: EffusePageProtocolClientOptions | undefined
): Option.Option<EffusePageVisitEnvelope> {
  const scriptId = options?.scriptId ?? EFFUSE_PAGE_SCRIPT_ID
  if (typeof source !== "string") {
    const el = source.getElementById(scriptId)
    if (!el || !el.textContent) return Option.none()
    return parseEnvelopeJson(el.textContent)
  }

  const escapedId = escapeRegExpLiteral(scriptId)
  const re = new RegExp(
    `<script[^>]*\\bid=["']${escapedId}["'][^>]*>([\\s\\S]*?)<\\/script>`,
    "i"
  )
  const match = re.exec(source)
  const body = match?.[1]?.trim()
  if (!body) return Option.none()
  return parseEnvelopeJson(body)
}

export interface BuildEffuseVisitHeadersOptions extends EffusePageProtocolClientOptions {
  readonly version?: string | undefined
  readonly partialComponent?: string | undefined
  readonly only?: ReadonlyArray<string> | undefined
  readonly except?: ReadonlyArray<string> | undefined
  readonly csrfToken?: string | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
}

/**
 * Builds protocol headers for an `X-Effuse: true` client navigation or partial/deferred reload.
 */
export function buildEffuseVisitHeaders(
  options: BuildEffuseVisitHeadersOptions = {}
): Record<string, string> {
  const prefix = options.headerPrefix ?? EFFUSE_HEADER
  const headers: Record<string, string> = {
    Accept: "text/html, application/xhtml+xml",
    "X-Requested-With": "XMLHttpRequest",
    [prefix]: "true",
    ...(options.extraHeaders ?? {})
  }
  if (options.version !== undefined && options.version.length > 0) {
    headers[`${prefix}-Version`] = options.version
  }
  if (options.partialComponent !== undefined && options.partialComponent.length > 0) {
    headers[`${prefix}-Partial-Component`] = options.partialComponent
  }
  if (options.only && options.only.length > 0) {
    headers[`${prefix}-Partial-Data`] = options.only.join(",")
  }
  if (options.except && options.except.length > 0) {
    headers[`${prefix}-Partial-Except`] = options.except.join(",")
  }
  if (options.csrfToken !== undefined && options.csrfToken.length > 0) {
    headers["X-CSRF-Token"] = options.csrfToken
  }
  return headers
}

export type EffusePageVisitResult =
  | {
      readonly kind: "page"
      readonly status: number
      readonly page: EffusePageVisitEnvelope
    }
  | {
      readonly kind: "location"
      readonly status: 409
      readonly location: string
    }

export interface FetchEffusePageVisitOptions extends BuildEffuseVisitHeadersOptions {
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | undefined
  readonly body?: unknown
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
}

/**
 * Executes an `X-Effuse: true` client page visit, returning either the decoded JSON page envelope
 * or a `409` `X-Effuse-Location` asset-version reload instruction.
 */
export const fetchEffusePageVisit = Effect.fn("EffusePage.fetchVisit")(function* (
  url: string,
  options: FetchEffusePageVisitOptions = {}
) {
  const prefix = options.headerPrefix ?? EFFUSE_HEADER
  const locationHeaderName = `${prefix}-Location`
  const method = options.method ?? "GET"
  const headers = buildEffuseVisitHeaders(options)
  let serializedBody: string | undefined
  if (options.body !== undefined && method !== "GET") {
    headers["Content-Type"] = headers["Content-Type"] ?? "application/json"
    serializedBody =
      typeof options.body === "string" ? options.body : JSON.stringify(options.body)
  }

  const doFetch = options.fetchImpl ?? globalThis.fetch
  const response = yield* Effect.tryPromise({
    try: () =>
      doFetch(url, {
        method,
        headers,
        ...(serializedBody !== undefined ? { body: serializedBody } : {}),
        ...(options.signal !== undefined ? { signal: options.signal } : {})
      }),
    catch: (cause) =>
      new EffusePageClientError({
        code: "network_error",
        message: `Effuse page visit to "${url}" failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause
      })
  })

  if (response.status === 409) {
    const loc = response.headers.get(locationHeaderName) ?? url
    return {
      kind: "location" as const,
      status: 409 as const,
      location: loc
    } satisfies EffusePageVisitResult
  }

  const rawText = yield* Effect.tryPromise({
    try: () => response.text(),
    catch: (cause) =>
      new EffusePageClientError({
        code: "network_error",
        status: response.status,
        message: "Failed reading Effuse page visit response body.",
        cause
      })
  })

  const parsedOpt = parseEnvelopeJson(rawText)
  if (Option.isNone(parsedOpt)) {
    return yield* new EffusePageClientError({
      code: "invalid_page_json",
      status: response.status,
      message: `Response from "${url}" did not contain a valid EffusePage JSON envelope.`
    })
  }

  return {
    kind: "page" as const,
    status: response.status,
    page: parsedOpt.value
  } satisfies EffusePageVisitResult
})

/**
 * Merges incoming partial/deferred page props onto an existing client `EffusePageVisitEnvelope`
 * when the component matches, or replaces the envelope cleanly when navigating to a new component.
 */
export function mergePartialEffuseProps(
  currentProps: Readonly<Record<string, unknown>>,
  incomingProps: Readonly<Record<string, unknown>>,
  options?: {
    readonly only?: ReadonlyArray<string> | undefined
    readonly except?: ReadonlyArray<string> | undefined
  }
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...currentProps }
  const onlySet = options?.only && options.only.length > 0 ? new Set(options.only) : null
  const exceptSet = options?.except && options.except.length > 0 ? new Set(options.except) : null

  for (const [k, v] of Object.entries(incomingProps)) {
    if (exceptSet !== null && exceptSet.has(k)) continue
    if (onlySet !== null && !onlySet.has(k)) continue
    merged[k] = v
  }
  return merged
}

export function mergeEffusePageProps(
  previous: EffusePageVisitEnvelope,
  incoming: EffusePageVisitEnvelope,
  options?: {
    readonly isPartial?: boolean | undefined
    readonly only?: ReadonlyArray<string> | undefined
    readonly except?: ReadonlyArray<string> | undefined
  }
): EffusePageVisitEnvelope {
  if (!options?.isPartial || previous.component !== incoming.component) {
    return incoming
  }
  const nextProps = mergePartialEffuseProps(previous.props, incoming.props, {
    only: options.only,
    except: options.except
  })
  const loadedKeys = new Set(Object.keys(incoming.props))
  const remainingDeferred: Record<string, ReadonlyArray<string>> = {}
  for (const [group, keys] of Object.entries(previous.deferredProps ?? {})) {
    const stillPending = keys.filter((k) => !loadedKeys.has(k))
    if (stillPending.length > 0) {
      remainingDeferred[group] = stillPending
    }
  }
  return {
    component: incoming.component,
    props: nextProps,
    url: incoming.url,
    version: incoming.version,
    ...(Object.keys(remainingDeferred).length > 0 ? { deferredProps: remainingDeferred } : {})
  }
}

/**
 * Lists ordered `{ group, keys }` batches advertised in `envelope.deferredProps` for post-paint
 * partial reloads.
 */
export function pendingDeferredPropGroups(
  envelope: EffusePageVisitEnvelope
): ReadonlyArray<{ readonly group: string; readonly keys: ReadonlyArray<string> }> {
  if (!envelope.deferredProps) return []
  const groups: Array<{ readonly group: string; readonly keys: ReadonlyArray<string> }> = []
  for (const [group, keys] of Object.entries(envelope.deferredProps)) {
    if (keys.length > 0) {
      groups.push({ group, keys })
    }
  }
  return groups
}
