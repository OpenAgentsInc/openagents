import { Data, Effect, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientRequest } from "effect/http"
import type { ProviderVaultKeyRing } from "../ProviderVaultCrypto.ts"
import {
  CredentialPlacementsSchema,
  renderPlacement,
  type CredentialPlacement
} from "./CredentialPlacement.ts"

export const isLoopbackHost = (hostname: string): boolean => {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  return (
    lower === "localhost" ||
    lower === "::1" ||
    lower === "0.0.0.0" ||
    lower.startsWith("127.")
  )
}

export const isPrivateOrMetadataHost = (hostname: string): boolean => {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  if (
    lower === "metadata.google.internal" ||
    lower === "metadata.goog" ||
    lower === "169.254.169.254" ||
    lower.endsWith(".internal") ||
    lower.endsWith(".local")
  ) {
    return true
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower)
  if (ipv4) {
    const a = Number(ipv4[1])
    const b = Number(ipv4[2])
    if (a === 10) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 169 && b === 254) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a === 0) return true
  }
  if (lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:")) {
    return true
  }
  return false
}

/**
 * Short-lived HKDF + AES-256-GCM Sealed Credential Handles (`exsec2_*`) and
 * Host-Enforced Effect `HttpClient` Egress Proxy (#14677).
 *
 * Adapted from MIT-licensed `UsefulSoftwareCo/executor` (`v2`, commit `39fbe4c1b`,
 * `packages/sdk/src/implementation/credential-handles.ts`).
 *
 * Security invariants:
 *  - Compiled OpenAPI / custom connector request builders NEVER see raw plaintext secrets;
 *    they only receive opaque short-lived handles (`exsec2_<hex>_`) bound to
 *    `(connectorId, connectionId, allowedHosts, placements, expiresAt)`.
 *  - Outbound HTTP egress unseals a handle ONLY when:
 *    1. AES-256-GCM tag & AAD verify and `now < expiresAt`,
 *    2. Destination hostname matches `allowedHosts` (and passes SSRF/private-IP checks),
 *    3. The handle appears in the EXACT declared `Placement` (header name or query key
 *       with exact template structure—never in request bodies or unauthorized locations),
 *    4. Cross-origin redirects never forward unsealed credentials (`redirect_refused`).
 */

export const CREDENTIAL_HANDLE_PREFIX = "exsec2_"
const HANDLE_AAD = new TextEncoder().encode("openagents.credential-handle.v2")
const HANDLE_RE = /exsec2_[0-9a-f]+_/gu
const DEFAULT_HANDLE_TTL_MS = 60 * 60 * 1000

export class CredentialHandleError extends Data.TaggedError("CredentialHandleError")<{
  readonly code:
    | "malformed"
    | "invalid_key"
    | "expired"
    | "host_refused"
    | "placement_refused"
    | "body_leak_refused"
    | "redirect_refused"
    | "network_refused"
  readonly message: string
}> {}

const SealedPayloadSchema = Schema.Struct({
  connectorId: Schema.String,
  connectionId: Schema.String,
  provider: Schema.String,
  allowedHosts: Schema.Array(Schema.String),
  placements: CredentialPlacementsSchema,
  field: Schema.String,
  expiresAt: Schema.Number,
  value: Schema.String
})
export type SealedCredentialPayload = typeof SealedPayloadSchema.Type

const SealedPayloadJson = Schema.fromJsonString(SealedPayloadSchema)

/** Derive an AES-256-GCM CryptoKey for sealing/unsealing handles using HKDF-SHA256. */
export const deriveCredentialHandleKey = (
  secretOrRing: string | ProviderVaultKeyRing
): Effect.Effect<CryptoKey> =>
  Effect.promise(async () => {
    const rawBytes =
      typeof secretOrRing === "string"
        ? new TextEncoder().encode(secretOrRing)
        : new Uint8Array(
            secretOrRing.keys.get(secretOrRing.activeVersion) ??
              new TextEncoder().encode("oa-ephemeral-handle-fallback")
          )
    const material = await crypto.subtle.importKey("raw", rawBytes, "HKDF", false, ["deriveKey"])
    return crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: new Uint8Array(),
        info: HANDLE_AAD
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    )
  })

/** Seal a credential field into a short-lived opaque `exsec2_<hex>_` handle. */
export const sealCredentialHandle = (
  key: CryptoKey,
  params: {
    readonly connectorId: string
    readonly connectionId: string
    readonly provider: string
    readonly allowedHosts: ReadonlyArray<string>
    readonly placements: ReadonlyArray<CredentialPlacement>
    readonly field: string
    readonly value: string
    readonly ttlMs?: number | undefined
    readonly nowMs?: number | undefined
  }
): Effect.Effect<string, CredentialHandleError> =>
  Effect.gen(function*() {
    const now = params.nowMs ?? Date.now()
    const payload: SealedCredentialPayload = {
      connectorId: params.connectorId,
      connectionId: params.connectionId,
      provider: params.provider,
      allowedHosts: params.allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean),
      placements: [...params.placements],
      field: params.field,
      expiresAt: now + Math.max(100, params.ttlMs ?? DEFAULT_HANDLE_TTL_MS),
      value: params.value
    }
    const json = yield* Schema.encodeUnknownEffect(SealedPayloadJson)(payload).pipe(
      Effect.mapError((err) =>
        new CredentialHandleError({
          code: "malformed",
          message: `Failed encoding sealed handle payload: ${String(err)}`
        })
      )
    )
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const encrypted = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.encrypt(
          { name: "AES-GCM", iv, additionalData: HANDLE_AAD },
          key,
          new TextEncoder().encode(json)
        ),
      catch: () =>
        new CredentialHandleError({
          code: "invalid_key",
          message: "Failed encrypting credential handle."
        })
    })
    const combined = new Uint8Array(iv.byteLength + encrypted.byteLength)
    combined.set(iv, 0)
    combined.set(new Uint8Array(encrypted), iv.byteLength)
    const hex = Buffer.from(combined).toString("hex")
    return `${CREDENTIAL_HANDLE_PREFIX}${hex}_`
  })

/** Unseal and verify an opaque `exsec2_<hex>_` handle. Fails closed on tamper, wrong key, or expiry. */
export const unsealCredentialHandle = (
  key: CryptoKey,
  handle: string,
  nowMs?: number
): Effect.Effect<SealedCredentialPayload, CredentialHandleError> =>
  Effect.gen(function*() {
    if (!handle.startsWith(CREDENTIAL_HANDLE_PREFIX) || !handle.endsWith("_")) {
      return yield* Effect.fail(
        new CredentialHandleError({ code: "malformed", message: "Malformed credential handle format." })
      )
    }
    const hex = handle.slice(CREDENTIAL_HANDLE_PREFIX.length, -1)
    if (hex.length < 56 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) {
      return yield* Effect.fail(
        new CredentialHandleError({ code: "malformed", message: "Invalid credential handle hex encoding." })
      )
    }
    const combined = Buffer.from(hex, "hex")
    const iv = combined.subarray(0, 12)
    const ciphertext = combined.subarray(12)

    const plainBuf = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.decrypt(
          { name: "AES-GCM", iv, additionalData: HANDLE_AAD },
          key,
          ciphertext
        ),
      catch: () =>
        new CredentialHandleError({
          code: "invalid_key",
          message: "Credential handle failed AES-GCM authentication."
        })
    })
    const jsonText = new TextDecoder().decode(plainBuf)
    const payload = yield* Schema.decodeUnknownEffect(SealedPayloadJson)(jsonText).pipe(
      Effect.mapError(() =>
        new CredentialHandleError({
          code: "malformed",
          message: "Decrypted credential handle payload is invalid."
        })
      )
    )
    const current = nowMs ?? Date.now()
    if (payload.expiresAt <= current) {
      return yield* Effect.fail(
        new CredentialHandleError({
          code: "expired",
          message: `Credential handle for '${payload.provider}' has expired.`
        })
      )
    }
    return payload
  })

/** Scrub any `exsec2_*` handle tokens from logs, errors, or diagnostic strings. */
export const scrubCredentialHandles = (text: string): string =>
  text.replace(HANDLE_RE, "[redacted-credential-handle]")

export const containsCredentialHandle = (text: string): boolean => {
  HANDLE_RE.lastIndex = 0
  return HANDLE_RE.test(text)
}

const matchesAllowedHost = (hostname: string, allowedHosts: ReadonlyArray<string>): boolean => {
  const host = hostname.toLowerCase()
  return allowedHosts.some((raw) => {
    const allowed = raw.toLowerCase()
    if (allowed.startsWith("*.")) {
      const suffix = allowed.slice(1) // ".example.com"
      return host === allowed.slice(2) || host.endsWith(suffix)
    }
    return host === allowed
  })
}

const extractHandles = (text: string): ReadonlyArray<string> => {
  HANDLE_RE.lastIndex = 0
  const matches = text.match(HANDLE_RE)
  return matches ? Array.from(new Set(matches)) : []
}

const unsealSlotValue = (
  key: CryptoKey,
  slotIn: "header" | "query",
  slotName: string,
  rawValue: string,
  targetHost: string,
  nowMs: number
): Effect.Effect<{ readonly value: string; readonly unsealedAny: boolean }, CredentialHandleError> =>
  Effect.gen(function*() {
    const handles = extractHandles(rawValue)
    if (handles.length === 0) {
      return { value: rawValue, unsealedAny: false }
    }
    const cleanSlotName = slotIn === "header" ? slotName.toLowerCase() : slotName

    const unsealedByHandle = new Map<string, SealedCredentialPayload>()
    const fieldValues: Record<string, string> = {}
    const handleValues: Record<string, string> = {}
    let candidatePlacements: ReadonlyArray<CredentialPlacement> | undefined

    for (const h of handles) {
      const sealed = yield* unsealCredentialHandle(key, h, nowMs)
      if (!matchesAllowedHost(targetHost, sealed.allowedHosts)) {
        return yield* Effect.fail(
          new CredentialHandleError({
            code: "host_refused",
            message: `Refused credential egress for '${sealed.provider}' to disallowed host '${targetHost}'.`
          })
        )
      }
      unsealedByHandle.set(h, sealed)
      fieldValues[sealed.field] = sealed.value
      handleValues[sealed.field] = h
      if (!candidatePlacements) {
        candidatePlacements = sealed.placements
      }
    }

    // Verify exact placement match (in + name + rendered template structure) for every handle!
    for (const sealed of unsealedByHandle.values()) {
      const matchingPlacement = sealed.placements.find(
        (p) => p.in === slotIn && (slotIn === "header" ? p.name.toLowerCase() : p.name) === cleanSlotName
      )
      if (!matchingPlacement) {
        return yield* Effect.fail(
          new CredentialHandleError({
            code: "placement_refused",
            message: `Credential for '${sealed.provider}' is not permitted in ${slotIn} '${cleanSlotName}'.`
          })
        )
      }
      // Verify the raw value matches the placement template with handles substituted (no arbitrary concatenation/leakage)
      // For base64 placements (e.g. Basic auth), renderPlacement with handles won't contain raw handle verbatim
      // unless encoded, so check both direct template match and single-handle exact value match.
      let templateMatches = false
      try {
        const expectedWithHandles = renderPlacement(matchingPlacement, handleValues)
        if (rawValue === expectedWithHandles) templateMatches = true
      } catch {
        // Multi-field template where only a subset of fields are handles
      }
      if (!templateMatches) {
        return yield* Effect.fail(
          new CredentialHandleError({
            code: "placement_refused",
            message: `Credential value in ${slotIn} '${cleanSlotName}' for '${sealed.provider}' does not match its declared placement template.`
          })
        )
      }
    }

    // Substitute handles using the verified placement
    const verifiedPlacement = candidatePlacements!.find(
      (p) => p.in === slotIn && (slotIn === "header" ? p.name.toLowerCase() : p.name) === cleanSlotName
    )!
    const rendered = renderPlacement(verifiedPlacement, fieldValues)
    return { value: rendered, unsealedAny: true }
  })

const toHttpTransportError = (
  request: HttpClientRequest.HttpClientRequest,
  err: CredentialHandleError
): HttpClientError.HttpClientError =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request,
      cause: err,
      description: `${err.code}: ${scrubCredentialHandles(err.message)}`
    })
  })

export interface SealedEgressClientOptions {
  readonly key: CryptoKey
  readonly allowLoopback?: boolean | undefined
  readonly now?: (() => number) | undefined
}

/**
 * Wrap an Effect `HttpClient` with strict sealed-credential egress enforcement:
 *  - Refuses handles leaked into request bodies (`body_leak_refused`).
 *  - Enforces SSRF/private-IP URL checks and `allowedHosts` per handle (`host_refused`).
 *  - Enforces exact `CredentialPlacement` slot & template match (`placement_refused`).
 *  - Refuses cross-origin redirects when credentials were injected (`redirect_refused`).
 */
export const wrapHttpClientWithSealedCredentials = (
  baseClient: HttpClient.HttpClient,
  options: SealedEgressClientOptions
): HttpClient.HttpClient =>
  HttpClient.make((request) =>
    Effect.gen(function*() {
      const nowMs = options.now ? options.now() : Date.now()
      let parsedUrl: URL
      try {
        parsedUrl = new URL(request.url)
      } catch {
        return yield* Effect.fail(
          toHttpTransportError(
            request,
            new CredentialHandleError({
              code: "network_refused",
              message: `Invalid outbound URL '${scrubCredentialHandles(request.url)}'`
            })
          )
        )
      }

      const host = parsedUrl.hostname.toLowerCase()
      const loopback = isLoopbackHost(host)

      // 1. Refuse handles leaked into request body
      if (request.body._tag === "Uint8Array") {
        const bodyText = new TextDecoder().decode(request.body.body)
        if (containsCredentialHandle(bodyText)) {
          return yield* Effect.fail(
            toHttpTransportError(
              request,
              new CredentialHandleError({
                code: "body_leak_refused",
                message: "Refused outbound request: sealed credential handle detected in request body."
              })
            )
          )
        }
      }

      // 2. Scan URL query parameters and HTTP headers for handles
      let injectedAny = false
      const newSearchParams = new URLSearchParams()
      for (const [k, v] of parsedUrl.searchParams.entries()) {
        const slot = yield* unsealSlotValue(options.key, "query", k, v, host, nowMs).pipe(
          Effect.mapError((err) => toHttpTransportError(request, err))
        )
        if (slot.unsealedAny) injectedAny = true
        newSearchParams.append(k, slot.value)
      }

      let nextReq = request
      if (injectedAny) {
        parsedUrl.search = newSearchParams.toString()
        nextReq = HttpClientRequest.setUrl(nextReq, parsedUrl.toString())
      }

      for (const [k, v] of Object.entries(request.headers)) {
        if (typeof v !== "string") continue
        const slot = yield* unsealSlotValue(options.key, "header", k, v, host, nowMs).pipe(
          Effect.mapError((err) => toHttpTransportError(request, err))
        )
        if (slot.unsealedAny) {
          injectedAny = true
          nextReq = HttpClientRequest.setHeader(nextReq, k, slot.value)
        }
      }

      // 3. Enforce SSRF / HTTPS policy when credentials are present
      if (injectedAny) {
        if (parsedUrl.protocol !== "https:" && !(parsedUrl.protocol === "http:" && loopback && options.allowLoopback)) {
          return yield* Effect.fail(
            toHttpTransportError(
              request,
              new CredentialHandleError({
                code: "network_refused",
                message: `Refused sending credentials over non-HTTPS protocol '${parsedUrl.protocol}'.`
              })
            )
          )
        }
        if (loopback && !options.allowLoopback) {
          return yield* Effect.fail(
            toHttpTransportError(
              request,
              new CredentialHandleError({
                code: "host_refused",
                message: `Refused sending credentials to loopback host '${host}'.`
              })
            )
          )
        }
        if (!loopback && isPrivateOrMetadataHost(host)) {
          return yield* Effect.fail(
            toHttpTransportError(
              request,
              new CredentialHandleError({
                code: "host_refused",
                message: `Refused sending credentials to private/metadata host '${host}'.`
              })
            )
          )
        }
      }

      // 4. Execute via baseClient with redirect: "manual" when credentials are present
      //    so cross-origin redirects NEVER receive unsealed credentials
      const executeEff = injectedAny
        ? baseClient.execute(nextReq).pipe(
            Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })
          )
        : baseClient.execute(nextReq)
      const response = yield* executeEff
      if (
        injectedAny &&
        response.status >= 300 &&
        response.status < 400 &&
        typeof response.headers["location"] === "string"
      ) {
        try {
          const redirectUrl = new URL(response.headers["location"], parsedUrl)
          if (redirectUrl.origin !== parsedUrl.origin) {
            return yield* Effect.fail(
              toHttpTransportError(
                request,
                new CredentialHandleError({
                  code: "redirect_refused",
                  message: `Refused cross-origin redirect from '${parsedUrl.origin}' to '${redirectUrl.origin}' on credentialed request.`
                })
              )
            )
          }
        } catch {
          return yield* Effect.fail(
            toHttpTransportError(
              request,
              new CredentialHandleError({
                code: "redirect_refused",
                message: "Refused malformed redirect on credentialed request."
              })
            )
          )
        }
      }
      return response
    })
  )

/**
 * Helper to seal an entire `{ headers, query }` auth block into declarative placements +
 * sealed `exsec2_*` handle injection, ensuring request builders never see raw secrets.
 */
export const sealAuthInjection = (
  key: CryptoKey,
  params: {
    readonly connectorId: string
    readonly connectionId: string
    readonly provider: string
    readonly allowedHosts: ReadonlyArray<string>
    readonly headers?: Readonly<Record<string, string>> | undefined
    readonly query?: Readonly<Record<string, string>> | undefined
    readonly ttlMs?: number | undefined
    readonly nowMs?: number | undefined
  }
): Effect.Effect<
  {
    readonly headers: Record<string, string>
    readonly query: Record<string, string>
  },
  CredentialHandleError
> =>
  Effect.gen(function*() {
    const sealedHeaders: Record<string, string> = {}
    const sealedQuery: Record<string, string> = {}

    if (params.headers) {
      for (const [rawName, rawVal] of Object.entries(params.headers)) {
        const lowerName = rawName.toLowerCase()
        const isBearer = lowerName === "authorization" && rawVal.startsWith("Bearer ")
        const fieldName = isBearer ? "access_token" : `header_${lowerName}`
        const secretValue = isBearer ? rawVal.slice("Bearer ".length) : rawVal
        const placement: CredentialPlacement = isBearer
          ? { in: "header", name: "authorization", value: ["Bearer ", { field: fieldName }] }
          : { in: "header", name: lowerName, value: [{ field: fieldName }] }
        const handle = yield* sealCredentialHandle(key, {
          connectorId: params.connectorId,
          connectionId: params.connectionId,
          provider: params.provider,
          allowedHosts: params.allowedHosts,
          placements: [placement],
          field: fieldName,
          value: secretValue,
          ttlMs: params.ttlMs,
          nowMs: params.nowMs
        })
        sealedHeaders[rawName] = isBearer ? `Bearer ${handle}` : handle
      }
    }

    if (params.query) {
      for (const [paramName, rawVal] of Object.entries(params.query)) {
        const fieldName = `query_${paramName}`
        const placement: CredentialPlacement = {
          in: "query",
          name: paramName,
          value: [{ field: fieldName }]
        }
        const handle = yield* sealCredentialHandle(key, {
          connectorId: params.connectorId,
          connectionId: params.connectionId,
          provider: params.provider,
          allowedHosts: params.allowedHosts,
          placements: [placement],
          field: fieldName,
          value: rawVal,
          ttlMs: params.ttlMs,
          nowMs: params.nowMs
        })
        sealedQuery[paramName] = handle
      }
    }

    return { headers: sealedHeaders, query: sealedQuery }
  })

/**
 * Seal credentials described by declarative `CredentialPlacement`s (`bearer`, `basic`,
 * `header`, `query`, `t`, `base64`) into opaque `exsec2_*` handles ready for `OpenApiExecutor`.
 */
export const sealDeclaredPlacements = (
  key: CryptoKey,
  params: {
    readonly connectorId: string
    readonly connectionId: string
    readonly provider: string
    readonly allowedHosts: ReadonlyArray<string>
    readonly placements: ReadonlyArray<CredentialPlacement>
    readonly fields: Readonly<Record<string, string>>
    readonly ttlMs?: number | undefined
    readonly nowMs?: number | undefined
  }
): Effect.Effect<
  {
    readonly headers: Record<string, string>
    readonly query: Record<string, string>
  },
  CredentialHandleError
> =>
  Effect.gen(function*() {
    const headersOut: Record<string, string> = {}
    const queryOut: Record<string, string> = {}

    for (let idx = 0; idx < params.placements.length; idx++) {
      const placement = params.placements[idx]!
      const hasBase64 = placement.value.some((p) => typeof p === "object" && "base64" in p)

      if (hasBase64) {
        // Seal the rendered placement value (e.g. Basic <base64(user:pass)>) under an exact slot placement
        let renderedSecret: string
        try {
          renderedSecret = renderPlacement(placement, params.fields)
        } catch (err) {
          return yield* Effect.fail(
            new CredentialHandleError({
              code: "malformed",
              message: err instanceof Error ? err.message : String(err)
            })
          )
        }
        const synthField = `sealed_slot_${idx}`
        const synthPlacement: CredentialPlacement = {
          in: placement.in,
          name: placement.name,
          value: [{ field: synthField }]
        }
        const handle = yield* sealCredentialHandle(key, {
          connectorId: params.connectorId,
          connectionId: params.connectionId,
          provider: params.provider,
          allowedHosts: params.allowedHosts,
          placements: [synthPlacement],
          field: synthField,
          value: renderedSecret,
          ttlMs: params.ttlMs,
          nowMs: params.nowMs
        })
        if (placement.in === "header") headersOut[placement.name] = handle
        else queryOut[placement.name] = handle
        continue
      }

      // Non-base64 placement: seal each referenced field individually and render template with handles
      const handleMap: Record<string, string> = {}
      for (const part of placement.value) {
        if (typeof part === "string" || "base64" in part) continue
        if (handleMap[part.field] !== undefined) continue
        const rawVal = params.fields[part.field]
        if (rawVal === undefined) {
          return yield* Effect.fail(
            new CredentialHandleError({
              code: "malformed",
              message: `Missing credential field '${part.field}' for placement '${placement.in}:${placement.name}'.`
            })
          )
        }
        handleMap[part.field] = yield* sealCredentialHandle(key, {
          connectorId: params.connectorId,
          connectionId: params.connectionId,
          provider: params.provider,
          allowedHosts: params.allowedHosts,
          placements: [placement],
          field: part.field,
          value: rawVal,
          ttlMs: params.ttlMs,
          nowMs: params.nowMs
        })
      }
      const renderedWithHandles = renderPlacement(placement, handleMap)
      if (placement.in === "header") headersOut[placement.name] = renderedWithHandles
      else queryOut[placement.name] = renderedWithHandles
    }

    return { headers: headersOut, query: queryOut }
  })
