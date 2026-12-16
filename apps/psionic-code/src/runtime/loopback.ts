/**
 * Layer 1 — Strict loopback host and URL validation for local Psionic inference & IPC.
 *
 * Accepts ONLY:
 * - `localhost`
 * - IPv6 loopback `::1` / `[::1]`
 * - IPv4-mapped IPv6 loopback `::ffff:127.0.0.1` / `[::ffff:127.0.0.1]` / `::ffff:7f00:1`
 * - Strict dotted-quad IPv4 `127.0.0.0/8` (decimal octets `0..255`, no leading zeros)
 *
 * Rejects `0.0.0.0`, octal (`0177.0.0.1`), hex (`0x7f000001`), shorthand (`127.1`),
 * integer (`2130706433`), userinfo (`user:pass@127.0.0.1`), non-`http:` protocols,
 * and all remote/cloud hostnames.
 */

const STRICT_IPV4_LOOPBACK_RE =
  /^127\.(?:0|[1-9]\d?|1\d{2}|2[0-4]\d|25[0-5])\.(?:0|[1-9]\d?|1\d{2}|2[0-4]\d|25[0-5])\.(?:0|[1-9]\d?|1\d{2}|2[0-4]\d|25[0-5])$/

function stripBrackets(host: string): string {
  if (host.startsWith("[") && host.endsWith("]")) {
    return host.slice(1, -1)
  }
  return host
}

function isMappedIpv4Loopback(unbracketedLower: string): boolean {
  if (!unbracketedLower.startsWith("::ffff:")) return false
  const tail = unbracketedLower.slice("::ffff:".length)
  if (STRICT_IPV4_LOOPBACK_RE.test(tail)) return true
  // URL parser canonicalizes `::ffff:127.0.0.1` -> `::ffff:7f00:1` (or `::ffff:7fxx:yyyy`)
  const hexPair = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail)
  if (!hexPair) return false
  const hi = Number.parseInt(hexPair[1]!, 16)
  const firstOctet = (hi >> 8) & 0xff
  return firstOctet === 127
}

/**
 * Extract the raw authority host substring directly from an `http://...` URL
 * BEFORE `new URL()` normalizes octal/hex/decimal/shorthand IPv4 tricks.
 */
function extractRawAuthority(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim()
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(trimmed)
  if (!schemeMatch) return undefined
  const afterScheme = trimmed.slice(schemeMatch[0].length)
  const endIdx = afterScheme.search(/[/?#\\]/)
  return endIdx === -1 ? afterScheme : afterScheme.slice(0, endIdx)
}

function extractRawHostFromAuthority(authority: string): string | undefined {
  if (authority.length === 0) return undefined
  // Reject any userinfo (`@`) directly
  if (authority.includes("@")) return undefined
  if (authority.startsWith("[")) {
    const closeIdx = authority.indexOf("]")
    if (closeIdx === -1) return undefined
    const afterClose = authority.slice(closeIdx + 1)
    if (afterClose.length > 0 && !/^:\d*$/.test(afterClose)) return undefined
    return authority.slice(0, closeIdx + 1)
  }
  const colonIdx = authority.indexOf(":")
  if (colonIdx !== -1) {
    const portPart = authority.slice(colonIdx + 1)
    if (!/^\d*$/.test(portPart)) return undefined
    return authority.slice(0, colonIdx)
  }
  return authority
}

/**
 * Validate whether a bare hostname (optionally bracketed IPv6) is strictly local loopback.
 */
export function isStrictLoopbackHost(rawHost: string): boolean {
  const trimmed = rawHost.trim().toLowerCase()
  if (trimmed.length === 0) return false
  const unbracketed = stripBrackets(trimmed)
  if (unbracketed === "localhost") return true
  if (unbracketed === "::1" || unbracketed === "0:0:0:0:0:0:0:1") return true
  if (STRICT_IPV4_LOOPBACK_RE.test(unbracketed)) return true
  if (isMappedIpv4Loopback(unbracketed)) return true
  return false
}

/**
 * Validate whether a URL targets strictly local loopback over plain `http:` with
 * zero userinfo and no octal/hex/shorthand IP obfuscation.
 */
export function isStrictLoopbackUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) return false
  const rawAuthority = extractRawAuthority(trimmed)
  if (!rawAuthority) return false
  const rawHost = extractRawHostFromAuthority(rawAuthority)
  if (!rawHost) return false

  // Reject octal/hex/integer/shorthand IPv4 tricks BEFORE URL canonicalization
  if (!isStrictLoopbackHost(rawHost)) return false

  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "http:") return false
    if (parsed.username !== "" || parsed.password !== "") return false
    if (!isStrictLoopbackHost(parsed.hostname)) return false
    return true
  } catch {
    return false
  }
}
