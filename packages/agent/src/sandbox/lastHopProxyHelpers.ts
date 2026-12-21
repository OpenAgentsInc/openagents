/**
 * `/mcp/up/<plugin>` Multi-Account Routing & LastHop Helper Barrel (`#14918`, `#14929`).
 *
 * Re-exports canonical TLS/SSRF primitives from `./lastHopTlsAndSsrf.ts` while extending
 * `HOP_BY_HOP_REQUEST_HEADERS` with internal plugin/account/turn control headers.
 */
import type http from "node:http"
import { isValidPluginId } from "@openagentsinc/shared/plugin-vnext.ts"
import * as Schema from "effect/Schema"
import {
  encodePlaceholderHeaderValue,
  EphemeralSessionCa,
  HOP_BY_HOP_REQUEST_HEADERS as BASE_HOP_BY_HOP_REQUEST_HEADERS,
  HOP_BY_HOP_RESPONSE_HEADERS,
  isBinaryMediaContentType,
  isSsrfBlockedIp,
  isSubstitutableBodyContentType,
  normalizeIncomingHeaderPlaceholders,
  parseAuthorityHostPort,
  parseCanonicalIpv4Int,
  parseIpv6U16Groups,
  readBoundedRequestBody,
  resolveAndPinSafeTargetIp,
  writeRawConnectForbidden,
  writeReadOnlyCaCertBundleAsync,
  type ConnectTunnelMeta,
  type LastHopDnsLookup,
  type ResolvedSafeTargetResult
} from "./lastHopTlsAndSsrf.ts"
import { PLUGIN_ACCOUNT_SWITCH_HEADERS } from "./pluginAccountBroker.ts"

export const MAX_LAST_HOP_REQUEST_BODY_BYTES = 16 * 1024 * 1024 // 16 MiB
export const MAX_UNIX_SOCKET_PATH_BYTES = 100

export class LastHopSessionCaDisposedError extends Schema.TaggedError<LastHopSessionCaDisposedError>()(
  "LastHopSessionCaDisposedError",
  {
    message: Schema.String
  }
) {}

export const HOP_BY_HOP_REQUEST_HEADERS: ReadonlySet<string> = new Set([
  ...BASE_HOP_BY_HOP_REQUEST_HEADERS,
  "x-psionic-plugin-id",
  "x-openagents-plugin-id",
  "x-openagents-turn-id",
  ...PLUGIN_ACCOUNT_SWITCH_HEADERS
])

export interface ParsedMcpUpPluginRoute {
  readonly pluginKey: string
  readonly remainderPathAndQuery: string
}

/**
 * Parses `/mcp/up/<encodeURIComponent(pluginId)>` (e.g. `/mcp/up/acme%2Flinear` or
 * `/mcp/up/acme/linear/v1/mcp?foo=1` when matching registered `<ns>/<name>` keys).
 */
export function parseMcpUpPluginRoute(
  rawUrl: string,
  knownPluginKeys: ReadonlySet<string>
): ParsedMcpUpPluginRoute | undefined {
  const prefix = "/mcp/up/"
  if (!rawUrl.startsWith(prefix)) return undefined
  const qIdx = rawUrl.indexOf("?")
  const rawPathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx)
  const rawSearch = qIdx === -1 ? "" : rawUrl.slice(qIdx)
  const afterPrefix = rawPathname.slice(prefix.length)
  if (afterPrefix.length === 0) return undefined

  const segments = afterPrefix.split("/").filter((s) => s.length > 0)
  if (segments.length === 0) return undefined

  let decodedFirst = segments[0]!
  try {
    decodedFirst = decodeURIComponent(segments[0]!).toLowerCase()
  } catch {
    decodedFirst = segments[0]!.toLowerCase()
  }
  if (knownPluginKeys.has(decodedFirst) || decodedFirst.includes("/")) {
    const restSegments = segments.slice(1)
    const restPath = restSegments.length > 0 ? `/${restSegments.join("/")}` : ""
    return {
      pluginKey: decodedFirst,
      remainderPathAndQuery: `${restPath}${rawSearch}`
    }
  }

  if (segments.length >= 2) {
    const twoSeg = `${segments[0]!.toLowerCase()}/${segments[1]!.toLowerCase()}`
    if (knownPluginKeys.has(twoSeg) || isValidPluginId(twoSeg)) {
      const restSegments = segments.slice(2)
      const restPath = restSegments.length > 0 ? `/${restSegments.join("/")}` : ""
      return {
        pluginKey: twoSeg,
        remainderPathAndQuery: `${restPath}${rawSearch}`
      }
    }
  }

  const restSegments = segments.slice(1)
  const restPath = restSegments.length > 0 ? `/${restSegments.join("/")}` : ""
  return {
    pluginKey: decodedFirst,
    remainderPathAndQuery: `${restPath}${rawSearch}`
  }
}

export type GatewayPluginHeaderInspectionResult =
  | { readonly kind: "absent" }
  | { readonly kind: "present"; readonly pluginId: string }
  | { readonly kind: "revoked"; readonly pluginId: string }
  | { readonly kind: "malformed"; readonly message: string }

/**
 * Inspects `X-OpenAgents-Plugin-Id` and `X-Psionic-Plugin-Id` headers fail-closed:
 *   - Treats empty/whitespace-only, duplicate/comma-joined, conflicting, or non-`<ns>/<name>`
 *     values as malformed (`400`) when either header is present (preventing `X-OpenAgents-Plugin-Id: ""`
 *     masking `X-Psionic-Plugin-Id: <revoked>` or duplicate header comma-join bypasses).
 *   - Immediately reports `"revoked"` (`403`) if any referenced token matches `isRevoked`.
 */
export function inspectGatewayPluginIdentityHeaders(
  headers: http.IncomingHttpHeaders,
  isRevoked: (pluginId: string) => boolean
): GatewayPluginHeaderInspectionResult {
  const rawOpenAgents = headers["x-openagents-plugin-id"]
  const rawPsionic = headers["x-psionic-plugin-id"]
  if (rawOpenAgents === undefined && rawPsionic === undefined) {
    return { kind: "absent" }
  }

  let hasMalformed = false
  let malformedMessage = "Malformed or conflicting plugin identity header."
  const validSeen = new Set<string>()

  for (const [hdrName, rawVal] of [
    ["X-OpenAgents-Plugin-Id", rawOpenAgents],
    ["X-Psionic-Plugin-Id", rawPsionic]
  ] as const) {
    if (rawVal === undefined) continue
    if (Array.isArray(rawVal)) {
      hasMalformed = true
      malformedMessage = `Duplicate '${hdrName}' headers are forbidden.`
      for (const item of rawVal) {
        for (const tok of item.split(",")) {
          const clean = tok.trim().toLowerCase()
          if (clean.length > 0 && isRevoked(clean)) {
            return { kind: "revoked", pluginId: clean }
          }
        }
      }
      continue
    }
    if (rawVal.includes(",")) {
      hasMalformed = true
      malformedMessage = `Multiple or comma-joined '${hdrName}' values are forbidden.`
      for (const tok of rawVal.split(",")) {
        const clean = tok.trim().toLowerCase()
        if (clean.length > 0 && isRevoked(clean)) {
          return { kind: "revoked", pluginId: clean }
        }
      }
      continue
    }
    const clean = rawVal.trim().toLowerCase()
    if (clean.length === 0) {
      hasMalformed = true
      malformedMessage = `Empty '${hdrName}' header is forbidden.`
      continue
    }
    if (isRevoked(clean)) {
      return { kind: "revoked", pluginId: clean }
    }
    if (!isValidPluginId(clean)) {
      hasMalformed = true
      malformedMessage = `Malformed plugin ID '${clean}' in '${hdrName}' (expected <namespace>/<name>).`
      continue
    }
    validSeen.add(clean)
  }

  if (hasMalformed) {
    return { kind: "malformed", message: malformedMessage }
  }
  if (validSeen.size !== 1) {
    return {
      kind: "malformed",
      message: "Conflicting plugin IDs across X-OpenAgents-Plugin-Id and X-Psionic-Plugin-Id."
    }
  }
  const [resolvedPluginId] = [...validSeen]
  return { kind: "present", pluginId: resolvedPluginId! }
}

export function writeJsonError(
  res: {
    readonly writableEnded: boolean
    readonly headersSent: boolean
    writeHead(statusCode: number, headers?: Record<string, string>): unknown
    end(chunk?: string): unknown
  },
  status: number,
  code: string,
  message: string
): void {
  if (res.writableEnded || res.headersSent) return
  const payload = JSON.stringify({ error: code, code, message })
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": String(Buffer.byteLength(payload, "utf8")),
    connection: "close"
  })
  res.end(payload)
}

export {
  encodePlaceholderHeaderValue,
  EphemeralSessionCa,
  HOP_BY_HOP_RESPONSE_HEADERS,
  isBinaryMediaContentType,
  isSsrfBlockedIp,
  isSubstitutableBodyContentType,
  normalizeIncomingHeaderPlaceholders,
  parseAuthorityHostPort,
  parseCanonicalIpv4Int,
  parseIpv6U16Groups,
  readBoundedRequestBody,
  resolveAndPinSafeTargetIp,
  writeRawConnectForbidden,
  writeReadOnlyCaCertBundleAsync,
  type ConnectTunnelMeta,
  type LastHopDnsLookup,
  type ResolvedSafeTargetResult
}
