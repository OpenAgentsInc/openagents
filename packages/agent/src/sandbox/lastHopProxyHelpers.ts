/**
 * `/mcp/up/<plugin>` Multi-Account Routing & LastHop Helper Barrel (`#14918`, `#14929`).
 *
 * Re-exports canonical TLS/SSRF primitives from `./lastHopTlsAndSsrf.ts` while extending
 * `HOP_BY_HOP_REQUEST_HEADERS` with internal plugin/account/turn control headers.
 */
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
    if (knownPluginKeys.has(twoSeg)) {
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
