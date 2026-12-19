// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — LastHopCredentialProxy #14918 PBD-05)
/**
 * Ephemeral `Effect` `Scope`-managed Last-Hop Credential Forwarder (`PBD-05`, `#14918`).
 *
 * Guarantees `0` plaintext secret bytes in child `env`, `/proc/self/environ`, or `ps eww`:
 * child `bash`, `webfetch`, and MCP transports hold only `⟦secret:<sessionNonce>:<name>⟧`
 * placeholders, while plaintext secrets stay strictly inside parent RAM (`SessionNonceSecretVault`).
 *
 * Supports dual loopback ingress on `127.0.0.1:<port>` TCP and `<sessionScopedTmpDir>/lasthop.sock` UDS:
 * 1. HTTP-to-HTTPS Gateway Mode (`http://127.0.0.1:<port>/https://<host>/...`, `X-Psionic-Target-Url`,
 *    or absolute-form HTTP proxy requests).
 * 2. Loopback `CONNECT` TLS Termination Mode (`HTTPS_PROXY=http://127.0.0.1:<port>`), terminating
 *    loopback TLS with an ephemeral RAM-key X.509 v3 CA (`0o444` `lasthop-ca.pem`, private key strictly
 *    in parent RAM) and exporting `CURL_CA_BUNDLE`, `SSL_CERT_FILE`, and `NODE_EXTRA_CA_CERTS`.
 *
 * Enforces strict host + TLS SNI + HTTP `Host` `allowedHosts` validation AND DNS SSRF IP pinning
 * (blocking `127.0.0.0/8`, `::1`, `169.254.0.0/16`, `fe80::/10`, `10.0.0.0/8`, `172.16.0.0/12`,
 * `192.168.0.0/16`, `fc00::/7`, and IPv4-mapped IPv6 `::ffff:` unless explicitly allowlisted in
 * test fixtures — returning `403 Forbidden` with `0` upstream packets on violation), injects real
 * secret headers only on the verified upstream socket, and scrubs echoed secrets from responses
 * via `createStreamingSecretMask`.
 */
import crypto from "node:crypto"
import dns from "node:dns/promises"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import tls from "node:tls"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import {
  createStreamingSecretMask,
  hostnameMatchesSecretAllowlist,
  SecretVault,
  SecretVaultBoundaryError
} from "./secretScrubber.ts"

export const MAX_LAST_HOP_REQUEST_BODY_BYTES = 16 * 1024 * 1024 // 16 MiB
const MAX_LEAF_CERT_CACHE_ENTRIES = 256
const MAX_UNIX_SOCKET_PATH_BYTES = 100

export class LastHopCredentialProxyError extends Schema.TaggedError<LastHopCredentialProxyError>()(
  "LastHopCredentialProxyError",
  {
    code: Schema.String,
    message: Schema.String
  }
) {}

export type LastHopDnsLookup = (
  hostname: string
) => Promise<ReadonlyArray<{ readonly address: string; readonly family?: number | undefined }>>

export interface LastHopProxyMetrics {
  readonly totalRequests: number
  readonly forwardedRequests: number
  readonly gatewayRequests: number
  readonly connectTunnels: number
  readonly blockedHostRequests: number
  readonly blockedSniRequests: number
  readonly blockedSsrfRequests: number
  readonly blockedSecretBoundaryRequests: number
  readonly redactedResponseCount: number
}

export interface LastHopCredentialProxyOptions {
  /** Session-scoped RAM secret vault holding plaintext credentials and `allowedHosts` policies. */
  readonly vault: SecretVault
  /** Root directory for session artifacts (`<sessionsRoot>/<safeSessionId>/lasthop-ca.pem`). */
  readonly sessionsRoot?: string | undefined
  /** Logical session identifier (sanitized before path construction). */
  readonly sessionId?: string | undefined
  /** Optional explicit path for the `0o444` ephemeral CA PEM bundle. */
  readonly caCertPath?: string | undefined
  /** Optional session-scoped temp dir where `lasthop.sock` is exposed for `bwrap --unshare-net` / Seatbelt. */
  readonly sessionScopedTmpDir?: string | undefined
  /** Optional explicit path for the Unix domain socket listener. */
  readonly unixSocketPath?: string | undefined
  /** Optional proxy-level host allowlist (merged with all `vault` secret `allowedHosts`). */
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  /** Allow plain `http://` upstream targets in gateway/proxy mode (default: `false`, HTTPS-only). */
  readonly allowPlainHttpTargets?: boolean | undefined
  /** Include Node's trusted public root CAs alongside the ephemeral session CA in `lasthop-ca.pem` (default: `true`). */
  readonly includeSystemRootCAs?: boolean | undefined
  /** Request timeout in milliseconds for upstream connections (default: `30_000`). */
  readonly upstreamTimeoutMs?: number | undefined
  /** Custom DNS resolver (primarily for deterministic unit/SSRF tests). */
  readonly lookupImpl?: LastHopDnsLookup | undefined
  /**
   * Explicit canonical IP literals permitted past SSRF private-range checks ONLY for local test fixtures
   * (e.g. `["127.0.0.1"]` when testing against a local HTTPS fixture server).
   */
  readonly allowedPrivateIpsForTests?: ReadonlyArray<string> | undefined
  /** Optional upstream port overrides keyed by lowercase hostname (primarily for local HTTPS test fixtures on ephemeral ports). */
  readonly upstreamPortOverridesForTests?: Readonly<Record<string, number>> | undefined
  /** Optional extra CA PEM certificate(s) trusted on the upstream TLS leg (primarily for local HTTPS test fixtures). */
  readonly upstreamCaCertPem?: string | Buffer | ReadonlyArray<string | Buffer> | undefined
}

export interface LastHopCredentialProxyHandle {
  readonly port: number
  readonly baseUrl: string
  readonly caCertPath: string
  readonly caCertPem: string
  readonly unixSocketPath?: string | undefined
  readonly boundUnixSocketPath?: string | undefined
  readonly vault: SecretVault
  readonly buildChildEnv: (
    baseEnv?: Readonly<Record<string, string | undefined>>
  ) => Record<string, string>
  readonly getMetrics: () => LastHopProxyMetrics
  readonly closeEffect: Effect.Effect<void>
  readonly close: () => Promise<void>
}

export class LastHopCredentialProxy extends Context.Service<
  LastHopCredentialProxy,
  LastHopCredentialProxyHandle
>()("@openagentsinc/agent/sandbox/LastHopCredentialProxy") {}

// ============================================================================
// SSRF & Mixed-DNS IP Pinning (`127/8`, `::1`, `169.254/16`, `fe80::/10`, RFC1918, `fc00::/7`, `::ffff:`)
// ============================================================================

function parseIpv4Part(part: string): number | undefined {
  if (part.length === 0) return undefined
  if (/^0x[0-9a-f]+$/i.test(part)) {
    const val = Number.parseInt(part.slice(2), 16)
    return Number.isSafeInteger(val) && val >= 0 ? val : undefined
  }
  if (/^0[0-7]+$/.test(part)) {
    const val = Number.parseInt(part, 8)
    return Number.isSafeInteger(val) && val >= 0 ? val : undefined
  }
  if (/^\d+$/.test(part)) {
    const val = Number.parseInt(part, 10)
    return Number.isSafeInteger(val) && val >= 0 ? val : undefined
  }
  return undefined
}

export function parseCanonicalIpv4Int(rawHost: string): number | undefined {
  const clean = rawHost.trim().replace(/^\[|\]$/g, "")
  if (clean.length === 0 || clean.includes(":")) return undefined
  const parts = clean.split(".")
  if (parts.length < 1 || parts.length > 4) return undefined
  const nums: Array<number> = []
  for (const p of parts) {
    const parsed = parseIpv4Part(p)
    if (parsed === undefined) return undefined
    nums.push(parsed)
  }
  if (nums.length === 1) {
    const n = nums[0]!
    return n <= 0xffffffff ? n >>> 0 : undefined
  }
  if (nums.length === 2) {
    const [a, b] = nums as [number, number]
    if (a > 0xff || b > 0xffffff) return undefined
    return ((a << 24) | b) >>> 0
  }
  if (nums.length === 3) {
    const [a, b, c] = nums as [number, number, number]
    if (a > 0xff || b > 0xff || c > 0xffff) return undefined
    return ((a << 24) | (b << 16) | c) >>> 0
  }
  const [a, b, c, d] = nums as [number, number, number, number]
  if (a > 0xff || b > 0xff || c > 0xff || d > 0xff) return undefined
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0
}

function ipv4IntToBytes(ipv4: number): Buffer {
  return Buffer.from([
    (ipv4 >>> 24) & 0xff,
    (ipv4 >>> 16) & 0xff,
    (ipv4 >>> 8) & 0xff,
    ipv4 & 0xff
  ])
}

function isBlockedIpv4Int(ipv4: number): boolean {
  const a = (ipv4 >>> 24) & 0xff
  const b = (ipv4 >>> 16) & 0xff
  const c = (ipv4 >>> 8) & 0xff
  // 0.0.0.0/8 (unspecified)
  if (a === 0) return true
  // 10.0.0.0/8 (RFC 1918)
  if (a === 10) return true
  // 100.64.0.0/10 (CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true
  // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 169 && b === 254) return true
  // 172.16.0.0/12 (RFC 1918)
  if (a === 172 && b >= 16 && b <= 31) return true
  // 192.0.0.0/24 & 192.0.2.0/24
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  // 192.168.0.0/16 (RFC 1918)
  if (a === 192 && b === 168) return true
  // 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24
  if (a === 198 && (b === 18 || b === 19)) return true
  if ((a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return true
  // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
  if (a >= 224) return true
  return false
}

export function parseIpv6U16Groups(rawIp: string): ReadonlyArray<number> | undefined {
  const clean = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "")
  const zoneIdx = clean.indexOf("%")
  const addr = zoneIdx >= 0 ? clean.slice(0, zoneIdx) : clean
  if (!addr.includes(":")) return undefined

  let working = addr
  const lastColon = working.lastIndexOf(":")
  const tail = working.slice(lastColon + 1)
  if (tail.includes(".")) {
    const ipv4 = parseCanonicalIpv4Int(tail)
    if (ipv4 === undefined) return undefined
    const hi = ((ipv4 >>> 16) & 0xffff).toString(16)
    const lo = (ipv4 & 0xffff).toString(16)
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`
  }

  const halves = working.split("::")
  if (halves.length > 2) return undefined
  const left = halves[0] && halves[0].length > 0 ? halves[0].split(":") : []
  const right = halves.length === 2 && halves[1] && halves[1].length > 0 ? halves[1].split(":") : []

  const parseSide = (items: ReadonlyArray<string>): Array<number> | undefined => {
    const out: Array<number> = []
    for (const item of items) {
      if (!/^[0-9a-f]{1,4}$/i.test(item)) return undefined
      out.push(Number.parseInt(item, 16))
    }
    return out
  }

  const leftNums = parseSide(left)
  const rightNums = parseSide(right)
  if (!leftNums || !rightNums) return undefined

  if (halves.length === 1) {
    return leftNums.length === 8 ? leftNums : undefined
  }
  const missing = 8 - (leftNums.length + rightNums.length)
  if (missing < 1) return undefined
  return [...leftNums, ...Array<number>(missing).fill(0), ...rightNums]
}

function ipv6GroupsToBytes(groups: ReadonlyArray<number>): Buffer {
  const buf = Buffer.alloc(16)
  for (let i = 0; i < 8; i += 1) {
    const g = groups[i] ?? 0
    buf[i * 2] = (g >>> 8) & 0xff
    buf[i * 2 + 1] = g & 0xff
  }
  return buf
}

function matchesExplicitAllowedPrivateIp(
  rawIp: string,
  allowedPrivateIpsForTests: ReadonlyArray<string> | undefined
): boolean {
  if (!allowedPrivateIpsForTests || allowedPrivateIpsForTests.length === 0) {
    return false
  }
  const v4 = parseCanonicalIpv4Int(rawIp)
  const v6 = v4 === undefined ? parseIpv6U16Groups(rawIp) : undefined
  for (const allowedRaw of allowedPrivateIpsForTests) {
    if (v4 !== undefined) {
      const allowedV4 = parseCanonicalIpv4Int(allowedRaw)
      if (allowedV4 !== undefined && allowedV4 === v4) {
        return true
      }
    } else if (v6 !== undefined) {
      const allowedV6 = parseIpv6U16Groups(allowedRaw)
      if (
        allowedV6 !== undefined &&
        allowedV6.length === 8 &&
        allowedV6.every((val, idx) => val === v6[idx])
      ) {
        return true
      }
    }
  }
  return false
}

export function isSsrfBlockedIp(
  rawIp: string,
  allowedPrivateIpsForTests?: ReadonlyArray<string>
): boolean {
  const clean = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "")
  if (clean.length === 0) return true

  if (matchesExplicitAllowedPrivateIp(clean, allowedPrivateIpsForTests)) {
    return false
  }

  const ipv4 = parseCanonicalIpv4Int(clean)
  if (ipv4 !== undefined) {
    return isBlockedIpv4Int(ipv4)
  }

  const v6 = parseIpv6U16Groups(clean)
  if (v6 !== undefined) {
    const [g0, g1, g2, g3, g4, g5, g6, g7] = v6 as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number
    ]
    // Unspecified `::` or loopback `::1`
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0) {
      if (g7 === 0 || g7 === 1) return true
    }
    // IPv4-mapped IPv6 `::ffff:0:0/96` or IPv4-compatible `::/96`
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
      const mapped = ((g6 << 16) | g7) >>> 0
      return isBlockedIpv4Int(mapped)
    }
    // NAT64 `64:ff9b::/96` & `64:ff9b:1::/48`
    if (
      g0 === 0x0064 &&
      g1 === 0xff9b &&
      ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 1)
    ) {
      const mapped = ((g6 << 16) | g7) >>> 0
      return isBlockedIpv4Int(mapped)
    }
    // Unique local `fc00::/7`
    if ((g0 & 0xfe00) === 0xfc00) return true
    // Link-local `fe80::/10` & site-local `fec0::/10`
    if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true
    // Multicast `ff00::/8`
    if ((g0 & 0xff00) === 0xff00) return true
    // Documentation `2001:db8::/32`
    if (g0 === 0x2001 && g1 === 0x0db8) return true
    return false
  }

  return true
}

const defaultDnsLookup: LastHopDnsLookup = (hostname) =>
  dns.lookup(hostname, { all: true, verbatim: true })

export type ResolvedSafeTargetResult =
  | {
      readonly ok: true
      readonly pinnedAddress: string
      readonly family: 4 | 6
    }
  | {
      readonly ok: false
      readonly reason: string
    }

export async function resolveAndPinSafeTargetIp(
  rawHostname: string,
  options?: {
    readonly lookupImpl?: LastHopDnsLookup | undefined
    readonly allowedPrivateIpsForTests?: ReadonlyArray<string> | undefined
  }
): Promise<ResolvedSafeTargetResult> {
  const cleanHost = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
  if (cleanHost.length === 0) {
    return { ok: false, reason: "empty target hostname" }
  }

  const ipv4Int = parseCanonicalIpv4Int(cleanHost)
  if (ipv4Int !== undefined) {
    const canonicalV4 = Array.from(ipv4IntToBytes(ipv4Int)).join(".")
    if (isSsrfBlockedIp(canonicalV4, options?.allowedPrivateIpsForTests)) {
      return {
        ok: false,
        reason: `blocked private/loopback/link-local IPv4 target '${canonicalV4}'`
      }
    }
    return { ok: true, pinnedAddress: canonicalV4, family: 4 }
  }

  const ipv6Groups = parseIpv6U16Groups(cleanHost)
  if (ipv6Groups !== undefined) {
    if (isSsrfBlockedIp(cleanHost, options?.allowedPrivateIpsForTests)) {
      return {
        ok: false,
        reason: `blocked private/loopback/link-local/mapped IPv6 target '${cleanHost}'`
      }
    }
    const canonicalV6 = ipv6Groups.map((g) => g.toString(16)).join(":")
    return { ok: true, pinnedAddress: canonicalV6, family: 6 }
  }

  if (
    cleanHost === "metadata.google.internal" ||
    cleanHost.endsWith(".internal") ||
    cleanHost.endsWith(".local") ||
    ((cleanHost === "localhost" || cleanHost.endsWith(".localhost")) &&
      (!options?.allowedPrivateIpsForTests || options.allowedPrivateIpsForTests.length === 0))
  ) {
    return {
      ok: false,
      reason: `blocked internal/local hostname '${cleanHost}'`
    }
  }

  const lookup = options?.lookupImpl ?? defaultDnsLookup
  let records: ReadonlyArray<{ readonly address: string; readonly family?: number | undefined }>
  try {
    records = await lookup(cleanHost)
  } catch (err) {
    return {
      ok: false,
      reason: `DNS lookup failed for '${cleanHost}': ${err instanceof Error ? err.message : String(err)}`
    }
  }

  if (!records || records.length === 0) {
    return { ok: false, reason: `DNS lookup returned zero addresses for '${cleanHost}'` }
  }

  // Validate EVERY returned DNS record so mixed A/AAAA responses containing private/mapped IPs fail closed!
  for (const rec of records) {
    if (isSsrfBlockedIp(rec.address, options?.allowedPrivateIpsForTests)) {
      return {
        ok: false,
        reason: `DNS record '${rec.address}' for '${cleanHost}' is blocked by SSRF policy`
      }
    }
  }

  const first = records[0]!
  const firstClean = first.address.trim().replace(/^\[|\]$/g, "")
  const family: 4 | 6 =
    first.family === 6 || firstClean.includes(":") ? 6 : 4
  return {
    ok: true,
    pinnedAddress: firstClean,
    family
  }
}

// ============================================================================
// Pure-Node DER X.509 v3 Ephemeral Session CA (Private Key Strictly in RAM)
// ============================================================================

function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len])
  const bytes: Array<number> = []
  let n = len
  while (n > 0) {
    bytes.unshift(n & 0xff)
    n >>>= 8
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derTlv(tag: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body])
}

function derSequence(...items: ReadonlyArray<Buffer>): Buffer {
  return derTlv(0x30, Buffer.concat(items))
}

function derSet(...items: ReadonlyArray<Buffer>): Buffer {
  return derTlv(0x31, Buffer.concat(items))
}

function derOid(oid: string): Buffer {
  const parts = oid.split(".").map((p) => Number.parseInt(p, 10))
  const first = 40 * (parts[0] ?? 0) + (parts[1] ?? 0)
  const out: Array<number> = [first]
  for (let i = 2; i < parts.length; i += 1) {
    let val = parts[i]!
    if (val === 0) {
      out.push(0)
      continue
    }
    const encoded: Array<number> = []
    while (val > 0) {
      encoded.unshift(val & 0x7f)
      val >>>= 7
    }
    for (let j = 0; j < encoded.length - 1; j += 1) {
      encoded[j]! |= 0x80
    }
    out.push(...encoded)
  }
  return derTlv(0x06, Buffer.from(out))
}

function derInteger(raw: Buffer): Buffer {
  let buf = Buffer.from(raw)
  while (buf.length > 1 && buf[0] === 0x00 && (buf[1]! & 0x80) === 0) {
    buf = buf.subarray(1)
  }
  if ((buf[0]! & 0x80) !== 0) {
    buf = Buffer.concat([Buffer.from([0x00]), buf])
  }
  return derTlv(0x02, buf)
}

function derBoolean(val: boolean): Buffer {
  return derTlv(0x01, Buffer.from([val ? 0xff : 0x00]))
}

function derOctetString(buf: Buffer): Buffer {
  return derTlv(0x04, buf)
}

function derBitString(unusedBits: number, buf: Buffer): Buffer {
  return derTlv(0x03, Buffer.concat([Buffer.from([unusedBits & 0x07]), buf]))
}

function derUtf8String(val: string): Buffer {
  return derTlv(0x0c, Buffer.from(val, "utf8"))
}

function derUtcTime(date: Date): Buffer {
  const pad = (n: number): string => String(n).padStart(2, "0")
  const utc = `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(
    date.getUTCDate()
  )}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  return derTlv(0x17, Buffer.from(utc, "ascii"))
}

function derExplicitContext(contextTag: number, inner: Buffer): Buffer {
  return derTlv(0xa0 | (contextTag & 0x1f), inner)
}

function derDistinguishedName(commonName: string, orgName: string): Buffer {
  const safeCn = commonName.slice(0, 64)
  return derSequence(
    derSet(derSequence(derOid("2.5.4.10"), derUtf8String(orgName))),
    derSet(derSequence(derOid("2.5.4.3"), derUtf8String(safeCn)))
  )
}

function derX509Extension(oid: string, critical: boolean, valueDer: Buffer): Buffer {
  return derSequence(
    derOid(oid),
    ...(critical ? [derBoolean(true)] : []),
    derOctetString(valueDer)
  )
}

function derToPemCertificate(der: Buffer): string {
  const b64 = der.toString("base64")
  const lines: Array<string> = []
  for (let i = 0; i < b64.length; i += 64) {
    lines.push(b64.slice(i, i + 64))
  }
  return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`
}

function randomPositiveSerial(): Buffer {
  const serial = crypto.randomBytes(16)
  serial[0] = (serial[0]! & 0x7f) | 0x01
  return serial
}

// RFC 5758 §3.2: ecdsa-with-SHA256 MUST omit parameters field
const ECDSA_SHA256_ALG_ID = derSequence(derOid("1.2.840.10045.4.3.2"))

class EphemeralSessionCa {
  readonly caCertPem: string
  private caPrivateKey: crypto.KeyObject | null
  private readonly caIssuerDer: Buffer
  private readonly caSki: Buffer
  private readonly leafContexts = new Map<string, tls.SecureContext>()
  private disposed = false

  constructor(sessionLabel: string) {
    const caKeys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    this.caPrivateKey = caKeys.privateKey
    const caSpki = caKeys.publicKey.export({ type: "spki", format: "der" })
    this.caSki = crypto.createHash("sha1").update(caSpki).digest()
    this.caIssuerDer = derDistinguishedName(
      `Psionic LastHop CA ${sessionLabel.slice(0, 24)}`,
      "OpenAgents Sandbox"
    )

    const now = Date.now()
    const tbs = derSequence(
      derExplicitContext(0, derInteger(Buffer.from([2]))),
      derInteger(randomPositiveSerial()),
      ECDSA_SHA256_ALG_ID,
      this.caIssuerDer,
      derSequence(
        derUtcTime(new Date(now - 5 * 60_000)),
        derUtcTime(new Date(now + 7 * 24 * 3600_000))
      ),
      this.caIssuerDer,
      caSpki,
      derExplicitContext(
        3,
        derSequence(
          // basicConstraints = critical, CA:TRUE, pathLenConstraint:0
          derX509Extension(
            "2.5.29.19",
            true,
            derSequence(derBoolean(true), derInteger(Buffer.from([0])))
          ),
          // keyUsage = critical, keyCertSign (bit 5) | cRLSign (bit 6)
          derX509Extension("2.5.29.15", true, derBitString(1, Buffer.from([0x06]))),
          // subjectKeyIdentifier
          derX509Extension("2.5.29.14", false, derOctetString(this.caSki))
        )
      )
    )
    const sig = crypto.sign("sha256", tbs, caKeys.privateKey)
    this.caCertPem = derToPemCertificate(
      derSequence(tbs, ECDSA_SHA256_ALG_ID, derBitString(0, sig))
    )
  }

  getLeafSecureContext(rawHostname: string): tls.SecureContext {
    if (this.disposed || !this.caPrivateKey) {
      throw new Error("EphemeralSessionCa has been disposed")
    }
    const cleanHost = rawHostname
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "")
    const cached = this.leafContexts.get(cleanHost)
    if (cached) {
      this.leafContexts.delete(cleanHost)
      this.leafContexts.set(cleanHost, cached)
      return cached
    }

    const leafKeys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    const leafSpki = leafKeys.publicKey.export({ type: "spki", format: "der" })
    const leafSki = crypto.createHash("sha1").update(leafSpki).digest()

    const v4Int = parseCanonicalIpv4Int(cleanHost)
    const v6Groups = v4Int === undefined ? parseIpv6U16Groups(cleanHost) : undefined
    const sanEntry =
      v4Int !== undefined
        ? derTlv(0x87, ipv4IntToBytes(v4Int))
        : v6Groups !== undefined
          ? derTlv(0x87, ipv6GroupsToBytes(v6Groups))
          : derTlv(0x82, Buffer.from(cleanHost, "ascii"))

    const now = Date.now()
    const leafTbs = derSequence(
      derExplicitContext(0, derInteger(Buffer.from([2]))),
      derInteger(randomPositiveSerial()),
      ECDSA_SHA256_ALG_ID,
      this.caIssuerDer,
      derSequence(
        derUtcTime(new Date(now - 5 * 60_000)),
        derUtcTime(new Date(now + 24 * 3600_000))
      ),
      derDistinguishedName(cleanHost, "OpenAgents Sandbox Leaf"),
      leafSpki,
      derExplicitContext(
        3,
        derSequence(
          // basicConstraints = critical, CA:FALSE
          derX509Extension("2.5.29.19", true, derSequence()),
          // keyUsage = critical, digitalSignature (bit 0)
          derX509Extension("2.5.29.15", true, derBitString(7, Buffer.from([0x80]))),
          // extendedKeyUsage = serverAuth (1.3.6.1.5.5.7.3.1)
          derX509Extension("2.5.29.37", false, derSequence(derOid("1.3.6.1.5.5.7.3.1"))),
          // subjectAltName
          derX509Extension("2.5.29.17", false, derSequence(sanEntry)),
          // authorityKeyIdentifier
          derX509Extension("2.5.29.35", false, derSequence(derTlv(0x80, this.caSki))),
          // subjectKeyIdentifier
          derX509Extension("2.5.29.14", false, derOctetString(leafSki))
        )
      )
    )
    const sig = crypto.sign("sha256", leafTbs, this.caPrivateKey)
    const leafCertPem = derToPemCertificate(
      derSequence(leafTbs, ECDSA_SHA256_ALG_ID, derBitString(0, sig))
    )
    const leafKeyPem = leafKeys.privateKey.export({ type: "pkcs8", format: "pem" })
    const secureContext = tls.createSecureContext({
      key: leafKeyPem,
      cert: `${leafCertPem}${this.caCertPem}`
    })

    if (this.leafContexts.size >= MAX_LEAF_CERT_CACHE_ENTRIES) {
      const oldest = this.leafContexts.keys().next().value as string | undefined
      if (oldest !== undefined) {
        this.leafContexts.delete(oldest)
      }
    }
    this.leafContexts.set(cleanHost, secureContext)
    return secureContext
  }

  dispose(): void {
    this.disposed = true
    this.caPrivateKey = null
    this.leafContexts.clear()
  }
}

// ============================================================================
// HTTP/HTTPS Parsing, Header Sanitization & Streaming Response Scrubbing
// ============================================================================

const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "x-psionic-target-url",
  "x-psionic-substitute-body"
])

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
])

const LATIN1_UTF8_OPEN_BRACKET = "\u00e2\u009f\u00a6"
const LATIN1_UTF8_CLOSE_BRACKET = "\u00e2\u009f\u00a7"

/**
 * Node's `http.IncomingMessage` decodes raw wire header bytes as `latin1` (`ISO-8859-1`),
 * turning UTF-8 `⟦` (`0xe2 0x9f 0xa6`) and `⟧` (`0xe2 0x9f 0xa7`) into 3-char latin1 sequences.
 * Normalize those sequences back to `⟦...⟧` before vault substitution, and ensure any remaining
 * non-Latin1 codepoints are encoded safely for Node `http.request` / `https.request`.
 */
function normalizeIncomingHeaderPlaceholders(rawHeaderVal: string): string {
  if (!rawHeaderVal.includes(LATIN1_UTF8_OPEN_BRACKET)) {
    return rawHeaderVal
  }
  return rawHeaderVal
    .replaceAll(LATIN1_UTF8_OPEN_BRACKET, "⟦")
    .replaceAll(LATIN1_UTF8_CLOSE_BRACKET, "⟧")
}

export function encodePlaceholderHeaderValue(headerVal: string): string {
  for (let i = 0; i < headerVal.length; i += 1) {
    if (headerVal.charCodeAt(i) > 0xff) {
      return Buffer.from(headerVal, "utf8").toString("latin1")
    }
  }
  return headerVal
}

const ensureOutgoingHeaderByteSafe = encodePlaceholderHeaderValue

function isSubstitutableBodyContentType(contentType: string | undefined): boolean {
  if (!contentType) return false
  const lower = contentType.toLowerCase()
  return (
    lower.startsWith("text/") ||
    lower.includes("json") ||
    lower.includes("xml") ||
    lower.includes("x-www-form-urlencoded") ||
    lower.includes("graphql") ||
    lower.includes("javascript") ||
    lower.includes("yaml")
  )
}

function isBinaryMediaContentType(contentType: string | undefined): boolean {
  if (!contentType) return false
  const lower = contentType.toLowerCase()
  return (
    lower.startsWith("image/") ||
    lower.startsWith("audio/") ||
    lower.startsWith("video/") ||
    lower.startsWith("font/") ||
    lower.includes("application/octet-stream") ||
    lower.includes("application/pdf") ||
    lower.includes("application/zip") ||
    lower.includes("application/gzip") ||
    lower.includes("application/wasm")
  )
}

function parseAuthorityHostPort(
  authority: string,
  defaultPort: number
): { readonly host: string; readonly port: number } | undefined {
  const trimmed = authority.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed.startsWith("[")) {
    const closeBracket = trimmed.indexOf("]")
    if (closeBracket <= 1) return undefined
    const host = trimmed.slice(1, closeBracket).toLowerCase()
    const rest = trimmed.slice(closeBracket + 1)
    if (rest.length === 0) return { host, port: defaultPort }
    if (!rest.startsWith(":")) return undefined
    const port = Number.parseInt(rest.slice(1), 10)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined
    return { host, port }
  }
  const colonIdx = trimmed.lastIndexOf(":")
  if (colonIdx > 0 && trimmed.indexOf(":") === colonIdx) {
    const host = trimmed.slice(0, colonIdx).toLowerCase()
    const port = Number.parseInt(trimmed.slice(colonIdx + 1), 10)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined
    return { host, port }
  }
  return { host: trimmed.toLowerCase(), port: defaultPort }
}

interface ConnectTunnelMeta {
  readonly connectHost: string
  readonly connectPort: number
  readonly pinnedAddress: string
  readonly family: 4 | 6
}

function writeJsonError(
  res: http.ServerResponse,
  status: number,
  code: string,
  message: string
): void {
  if (res.writableEnded || res.headersSent) return
  const payload = JSON.stringify({ error: code, message })
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": String(Buffer.byteLength(payload, "utf8")),
    connection: "close"
  })
  res.end(payload)
}

function writeRawConnectForbidden(
  socket: net.Socket,
  code: string,
  message: string
): void {
  try {
    const body = JSON.stringify({ error: code, message })
    socket.end(
      [
        "HTTP/1.1 403 Forbidden",
        "Content-Type: application/json; charset=utf-8",
        "Cache-Control: no-store",
        `Content-Length: ${Buffer.byteLength(body, "utf8")}`,
        "Connection: close",
        "",
        body
      ].join("\r\n")
    )
  } catch {
    socket.destroy()
  }
}

async function readBoundedRequestBody(
  req: http.IncomingMessage,
  maxBytes: number
): Promise<{ readonly ok: true; readonly body: Buffer } | { readonly ok: false }> {
  const declared = Number(req.headers["content-length"] ?? "0")
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false }
  }
  const chunks: Array<Buffer> = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.byteLength
    if (total > maxBytes) {
      return { ok: false }
    }
    chunks.push(buf)
  }
  return { ok: true, body: chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0) }
}

function writeReadOnlyCaCertBundle(
  caCertPath: string,
  ephemeralCaPem: string,
  includeSystemRootCAs: boolean
): void {
  const resolved = path.resolve(caCertPath)
  fs.mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 })
  try {
    if (fs.existsSync(resolved)) {
      fs.chmodSync(resolved, 0o600)
    }
  } catch {
    // Ignore pre-unlink chmod errors
  }
  const bundleParts = [ephemeralCaPem.trimEnd()]
  if (includeSystemRootCAs) {
    for (const rootPem of tls.rootCertificates) {
      bundleParts.push(rootPem.trimEnd())
    }
  }
  const content = `${bundleParts.join("\n")}\n`
  const tmpPath = `${resolved}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o444 })
  if (process.platform !== "win32") {
    fs.chmodSync(tmpPath, 0o444)
  }
  fs.renameSync(tmpPath, resolved)
  if (process.platform !== "win32") {
    fs.chmodSync(resolved, 0o444)
  }
}

// ============================================================================
// Core Server Lifecycle & Effect Scope Integration
// ============================================================================

async function acquireLastHopCredentialProxyAsync(
  options: LastHopCredentialProxyOptions
): Promise<LastHopCredentialProxyHandle> {
  const vault = options.vault
  const safeSid =
    (options.sessionId ?? "default").trim().replace(/[^a-zA-Z0-9._-]/g, "_") || "default"
  const sessionsRoot =
    options.sessionsRoot ?? path.join(os.tmpdir(), "psionic-lasthop-sessions")
  const sessionDir = path.join(sessionsRoot, safeSid)
  const caCertPath = path.resolve(
    options.caCertPath ?? path.join(sessionDir, "lasthop-ca.pem")
  )
  const upstreamTimeoutMs = Math.max(1_000, options.upstreamTimeoutMs ?? 30_000)

  const ephemeralCa = new EphemeralSessionCa(safeSid)
  writeReadOnlyCaCertBundle(
    caCertPath,
    ephemeralCa.caCertPem,
    options.includeSystemRootCAs !== false
  )

  const requestedUnixSocketPath =
    options.unixSocketPath ??
    (options.sessionScopedTmpDir
      ? path.join(options.sessionScopedTmpDir, "lasthop.sock")
      : undefined)

  let boundUnixSocketPath: string | undefined
  let fallbackShortSockDir: string | undefined

  if (requestedUnixSocketPath && process.platform !== "win32") {
    const resolvedRequested = path.resolve(requestedUnixSocketPath)
    fs.mkdirSync(path.dirname(resolvedRequested), { recursive: true, mode: 0o700 })
    try {
      fs.rmSync(resolvedRequested, { force: true })
    } catch {
      // Ignore stale socket removal errors
    }
    if (Buffer.byteLength(resolvedRequested, "utf8") <= MAX_UNIX_SOCKET_PATH_BYTES) {
      boundUnixSocketPath = resolvedRequested
    } else {
      fallbackShortSockDir = fs.mkdtempSync(path.join("/tmp", "oa-lh-"))
      fs.chmodSync(fallbackShortSockDir, 0o700)
      boundUnixSocketPath = path.join(fallbackShortSockDir, "lasthop.sock")
    }
  }

  let totalRequests = 0
  let forwardedRequests = 0
  let gatewayRequests = 0
  let connectTunnels = 0
  let blockedHostRequests = 0
  let blockedSniRequests = 0
  let blockedSsrfRequests = 0
  let blockedSecretBoundaryRequests = 0
  let redactedResponseCount = 0

  const getEffectiveAllowedHosts = (): ReadonlyArray<string> => {
    const combined = new Set<string>()
    for (const h of options.allowedHosts ?? []) {
      const clean = h.trim().toLowerCase()
      if (clean.length > 0) combined.add(clean)
    }
    for (const h of vault.getAllAllowedHosts()) {
      const clean = h.trim().toLowerCase()
      if (clean.length > 0) combined.add(clean)
    }
    return [...combined]
  }

  const isHostApproved = (hostname: string): boolean => {
    const effective = getEffectiveAllowedHosts()
    if (effective.length === 0) return false
    return hostnameMatchesSecretAllowlist(hostname, effective)
  }

  const tunnelMetaByTlsSocket = new WeakMap<net.Socket, ConnectTunnelMeta>()
  const openSockets = new Set<net.Socket>()

  const forwardValidatedHttpRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    tunnelMeta: ConnectTunnelMeta | undefined
  ): Promise<void> => {
    totalRequests += 1
    if (vault.isDisposed()) {
      writeJsonError(res, 503, "vault_disposed", "Session secret vault has been disposed.")
      return
    }

    let targetUrl: URL
    let pinnedAddress: string
    let pinnedFamily: 4 | 6

    if (tunnelMeta) {
      const rawPath = req.url ?? "/"
      const reqHostHeader = typeof req.headers["host"] === "string" ? req.headers["host"].trim() : ""
      if (reqHostHeader.length > 0) {
        const parsedHeaderHost = parseAuthorityHostPort(reqHostHeader, tunnelMeta.connectPort)
        if (
          !parsedHeaderHost ||
          parsedHeaderHost.host.replace(/\.$/, "") !== tunnelMeta.connectHost.replace(/\.$/, "")
        ) {
          blockedHostRequests += 1
          writeJsonError(
            res,
            403,
            "host_header_mismatch",
            `Inner HTTP Host '${reqHostHeader}' does not match CONNECT authority '${tunnelMeta.connectHost}'.`
          )
          return
        }
      }
      try {
        targetUrl = new URL(
          rawPath.startsWith("/") ? rawPath : `/${rawPath}`,
          `https://${tunnelMeta.connectHost}:${tunnelMeta.connectPort}`
        )
      } catch {
        writeJsonError(res, 400, "invalid_request_uri", "Malformed request path inside TLS tunnel.")
        return
      }
      pinnedAddress = tunnelMeta.pinnedAddress
      pinnedFamily = tunnelMeta.family
    } else {
      gatewayRequests += 1
      const rawUrl = (req.url ?? "/").trim()
      const headerTarget =
        typeof req.headers["x-psionic-target-url"] === "string"
          ? normalizeIncomingHeaderPlaceholders(req.headers["x-psionic-target-url"]).trim()
          : ""

      let candidateUrlStr = ""
      if (headerTarget.length > 0) {
        if (
          rawUrl === "/" ||
          rawUrl.length === 0 ||
          /^\/?https?:\/\//i.test(rawUrl)
        ) {
          candidateUrlStr = headerTarget
        } else {
          try {
            candidateUrlStr = new URL(rawUrl, headerTarget).toString()
          } catch {
            candidateUrlStr = headerTarget
          }
        }
      } else if (/^\/https?:\/\//i.test(rawUrl)) {
        candidateUrlStr = rawUrl.slice(1)
      } else if (/^https?:\/\//i.test(rawUrl)) {
        candidateUrlStr = rawUrl
      } else {
        writeJsonError(
          res,
          400,
          "missing_target_url",
          "Specify target URL via '/https://<host>/...' path or 'X-Psionic-Target-Url' header."
        )
        return
      }

      try {
        targetUrl = new URL(candidateUrlStr)
      } catch {
        writeJsonError(res, 400, "invalid_target_url", `Invalid target URL '${candidateUrlStr}'.`)
        return
      }

      if (targetUrl.username.length > 0 || targetUrl.password.length > 0) {
        blockedHostRequests += 1
        writeJsonError(res, 403, "userinfo_forbidden", "Embedded URL credentials are forbidden.")
        return
      }

      const isHttps = targetUrl.protocol === "https:"
      const isHttp = targetUrl.protocol === "http:"
      if (!isHttps && !(isHttp && options.allowPlainHttpTargets === true)) {
        blockedHostRequests += 1
        writeJsonError(
          res,
          403,
          "protocol_forbidden",
          `Protocol '${targetUrl.protocol}' is forbidden; HTTPS is required.`
        )
        return
      }

      const cleanTargetHost = targetUrl.hostname
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
        .replace(/\.$/, "")
      if (!isHostApproved(cleanTargetHost)) {
        blockedHostRequests += 1
        writeJsonError(
          res,
          403,
          "forbidden_host",
          `Target host '${cleanTargetHost}' is not in allowedHosts.`
        )
        return
      }

      const resolvedIp = await resolveAndPinSafeTargetIp(cleanTargetHost, {
        lookupImpl: options.lookupImpl,
        allowedPrivateIpsForTests: options.allowedPrivateIpsForTests
      })
      if (!resolvedIp.ok) {
        blockedSsrfRequests += 1
        writeJsonError(res, 403, "ssrf_blocked", resolvedIp.reason)
        return
      }
      pinnedAddress = resolvedIp.pinnedAddress
      pinnedFamily = resolvedIp.family
    }

    const cleanTargetHost = targetUrl.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "")

    const bodyRead = await readBoundedRequestBody(req, MAX_LAST_HOP_REQUEST_BODY_BYTES)
    if (!bodyRead.ok) {
      writeJsonError(res, 413, "payload_too_large", "Request body exceeded 16 MiB limit.")
      return
    }

    let finalPathAndQuery: string
    const outgoingHeaders: Record<string, string | Array<string>> = {}
    let outgoingBody: Buffer = bodyRead.body

    try {
      const decodedPathSearch = `${targetUrl.pathname}${targetUrl.search}`
        .replace(/%E2%9F%A6/gi, "⟦")
        .replace(/%E2%9F%A7/gi, "⟧")
      finalPathAndQuery = vault.substituteForApprovedHost(decodedPathSearch, cleanTargetHost)

      for (const [rawKey, rawVal] of Object.entries(req.headers)) {
        if (rawVal === undefined) continue
        const lower = rawKey.toLowerCase()
        if (HOP_BY_HOP_REQUEST_HEADERS.has(lower) || lower === "host" || lower === "content-length") {
          continue
        }
        if (Array.isArray(rawVal)) {
          outgoingHeaders[rawKey] = rawVal.map((v) =>
            ensureOutgoingHeaderByteSafe(
              vault.substituteForApprovedHost(
                normalizeIncomingHeaderPlaceholders(v),
                cleanTargetHost
              )
            )
          )
        } else {
          outgoingHeaders[rawKey] = ensureOutgoingHeaderByteSafe(
            vault.substituteForApprovedHost(
              normalizeIncomingHeaderPlaceholders(rawVal),
              cleanTargetHost
            )
          )
        }
      }

      const forceBodySub = req.headers["x-psionic-substitute-body"] === "1"
      const contentType =
        typeof req.headers["content-type"] === "string" ? req.headers["content-type"] : undefined
      if (
        outgoingBody.byteLength > 0 &&
        (forceBodySub || isSubstitutableBodyContentType(contentType))
      ) {
        const bodyStr = outgoingBody.toString("utf8")
        if (vault.extractReferencedSecretNames(bodyStr).length > 0) {
          const substituted = vault.substituteForApprovedHost(bodyStr, cleanTargetHost)
          outgoingBody = Buffer.from(substituted, "utf8")
        }
      }
    } catch (err) {
      if (err instanceof SecretVaultBoundaryError) {
        blockedSecretBoundaryRequests += 1
        writeJsonError(res, 403, "secret_boundary_denied", err.message)
        return
      }
      writeJsonError(
        res,
        400,
        "secret_substitution_error",
        err instanceof Error ? err.message : String(err)
      )
      return
    }

    const rawSecretsForScrub = vault.getScrubEntries().map((e) => e.secretValue)
    if (rawSecretsForScrub.length > 0) {
      // Request uncompressed upstream bytes so echoed credentials cannot hide inside gzip/br frames
      outgoingHeaders["accept-encoding"] = "identity"
    }

    const overriddenPort = options.upstreamPortOverridesForTests?.[cleanTargetHost]
    const defaultPort = targetUrl.protocol === "https:" ? 443 : 80
    const parsedUrlPort = targetUrl.port ? Number.parseInt(targetUrl.port, 10) : defaultPort
    const effectiveUpstreamPort = overriddenPort ?? parsedUrlPort

    outgoingHeaders["host"] =
      parsedUrlPort === defaultPort ? targetUrl.hostname : `${targetUrl.hostname}:${parsedUrlPort}`
    if (outgoingBody.byteLength > 0 || req.method === "POST" || req.method === "PUT" || req.method === "PATCH") {
      outgoingHeaders["content-length"] = String(outgoingBody.byteLength)
    }

    const pinnedLookup = (
      _hostname: string,
      lookupOpts: unknown,
      cb: (
        err: NodeJS.ErrnoException | null,
        address: string | Array<{ address: string; family: number }>,
        family?: number
      ) => void
    ): void => {
      const wantAll =
        typeof lookupOpts === "object" &&
        lookupOpts !== null &&
        (lookupOpts as { readonly all?: boolean }).all === true
      if (wantAll) {
        cb(null, [{ address: pinnedAddress, family: pinnedFamily }])
      } else {
        cb(null, pinnedAddress, pinnedFamily)
      }
    }

    const extraCa = options.upstreamCaCertPem
      ? Array.isArray(options.upstreamCaCertPem)
        ? [...tls.rootCertificates, ...options.upstreamCaCertPem]
        : [...tls.rootCertificates, options.upstreamCaCertPem]
      : undefined

    await new Promise<void>((resolve) => {
      const isHttps = targetUrl.protocol === "https:"
      const requestFn = isHttps ? https.request : http.request
      const upstreamReq = requestFn(
        {
          protocol: targetUrl.protocol,
          hostname: cleanTargetHost,
          port: effectiveUpstreamPort,
          method: req.method ?? "GET",
          path: finalPathAndQuery,
          headers: outgoingHeaders,
          lookup: pinnedLookup as net.LookupFunction,
          agent: false,
          timeout: upstreamTimeoutMs,
          ...(isHttps
            ? {
                servername:
                  parseCanonicalIpv4Int(cleanTargetHost) === undefined &&
                  parseIpv6U16Groups(cleanTargetHost) === undefined
                    ? cleanTargetHost
                    : undefined,
                ...(extraCa ? { ca: extraCa } : {})
              }
            : {})
        },
        (upstreamRes) => {
          forwardedRequests += 1
          const respContentType =
            typeof upstreamRes.headers["content-type"] === "string"
              ? upstreamRes.headers["content-type"]
              : undefined
          const shouldScrubBody =
            rawSecretsForScrub.length > 0 && !isBinaryMediaContentType(respContentType)

          const headerMask =
            rawSecretsForScrub.length > 0
              ? createStreamingSecretMask(rawSecretsForScrub, {
                  includeBuiltinPatterns: false,
                  learnKeyValueTokens: false,
                  detectEncodedSecrets: true,
                  replacement: "[REDACTED]"
                })
              : undefined

          const scrubHeaderValue = (val: string): string => {
            if (!headerMask) return val
            headerMask.reset()
            const out = `${headerMask.push(val)}${headerMask.flush()}`
            redactedResponseCount += headerMask.getRedactedCount()
            return out
          }

          const clientHeaders: Record<string, string | Array<string>> = {
            "cache-control": "no-store"
          }
          for (const [k, v] of Object.entries(upstreamRes.headers)) {
            if (v === undefined) continue
            const lower = k.toLowerCase()
            if (HOP_BY_HOP_RESPONSE_HEADERS.has(lower)) continue
            if (shouldScrubBody && lower === "content-length") continue
            if (Array.isArray(v)) {
              clientHeaders[k] = v.map(scrubHeaderValue)
            } else {
              clientHeaders[k] = scrubHeaderValue(v)
            }
          }

          res.writeHead(upstreamRes.statusCode ?? 502, clientHeaders)

          if (!shouldScrubBody) {
            upstreamRes.on("data", (chunk: Buffer) => {
              if (!res.writableEnded) res.write(chunk)
            })
            upstreamRes.on("end", () => {
              if (!res.writableEnded) res.end()
              resolve()
            })
            upstreamRes.on("error", () => {
              res.destroy()
              resolve()
            })
            return
          }

          const bodyScrubber = createStreamingSecretMask(rawSecretsForScrub, {
            includeBuiltinPatterns: false,
            learnKeyValueTokens: false,
            detectEncodedSecrets: true,
            replacement: "[REDACTED]",
            flushAtWhitespace: true
          })

          upstreamRes.on("data", (chunk: Buffer) => {
            if (res.writableEnded) return
            const safeChunk = bodyScrubber.push(chunk)
            if (safeChunk.length > 0) {
              res.write(safeChunk)
            }
          })
          upstreamRes.on("end", () => {
            const tail = bodyScrubber.flush()
            redactedResponseCount += bodyScrubber.getRedactedCount()
            if (!res.writableEnded) {
              if (tail.length > 0) {
                res.write(tail)
              }
              res.end()
            }
            resolve()
          })
          upstreamRes.on("error", () => {
            res.destroy()
            resolve()
          })
        }
      )

      upstreamReq.on("timeout", () => {
        upstreamReq.destroy(new Error("Upstream request timed out"))
      })
      upstreamReq.on("error", (err) => {
        writeJsonError(
          res,
          502,
          "upstream_unreachable",
          `Upstream request failed: ${err.message}`
        )
        resolve()
      })

      if (outgoingBody.byteLength > 0) {
        upstreamReq.write(outgoingBody)
      }
      upstreamReq.end()
    })
  }

  const innerTunnelHttpServer = http.createServer((req, res) => {
    const meta = tunnelMetaByTlsSocket.get(req.socket)
    if (!meta) {
      writeJsonError(res, 403, "missing_tunnel_context", "Missing CONNECT tunnel metadata.")
      return
    }
    void forwardValidatedHttpRequest(req, res, meta)
  })
  innerTunnelHttpServer.on("clientError", (_err, sock) => {
    sock.destroy()
  })

  const handleConnect = async (
    req: http.IncomingMessage,
    clientSocket: net.Socket,
    head: Buffer
  ): Promise<void> => {
    openSockets.add(clientSocket)
    clientSocket.on("error", () => {
      clientSocket.destroy()
    })
    clientSocket.once("close", () => {
      openSockets.delete(clientSocket)
    })

    if (vault.isDisposed()) {
      totalRequests += 1
      writeRawConnectForbidden(clientSocket, "vault_disposed", "Session secret vault is disposed.")
      return
    }

    const parsedAuth = parseAuthorityHostPort(req.url ?? "", 443)
    if (!parsedAuth) {
      totalRequests += 1
      blockedHostRequests += 1
      writeRawConnectForbidden(clientSocket, "invalid_connect_authority", "Invalid CONNECT authority.")
      return
    }

    const cleanConnectHost = parsedAuth.host.replace(/\.$/, "")
    if (!isHostApproved(cleanConnectHost)) {
      totalRequests += 1
      blockedHostRequests += 1
      writeRawConnectForbidden(
        clientSocket,
        "forbidden_host",
        `CONNECT target '${cleanConnectHost}' is not in allowedHosts.`
      )
      return
    }

    const resolvedIp = await resolveAndPinSafeTargetIp(cleanConnectHost, {
      lookupImpl: options.lookupImpl,
      allowedPrivateIpsForTests: options.allowedPrivateIpsForTests
    })
    if (!resolvedIp.ok) {
      totalRequests += 1
      blockedSsrfRequests += 1
      writeRawConnectForbidden(clientSocket, "ssrf_blocked", resolvedIp.reason)
      return
    }

    if (clientSocket.destroyed || !clientSocket.writable) {
      return
    }

    connectTunnels += 1
    clientSocket.write("HTTP/1.1 200 Connection Established\r\nProxy-Agent: psionic-lasthop\r\n\r\n")
    if (head.byteLength > 0) {
      clientSocket.unshift(head)
    }

    let baseLeafCtx: tls.SecureContext
    try {
      baseLeafCtx = ephemeralCa.getLeafSecureContext(cleanConnectHost)
    } catch {
      clientSocket.destroy()
      return
    }

    const tlsSocket = new tls.TLSSocket(clientSocket, {
      isServer: true,
      secureContext: baseLeafCtx,
      ALPNProtocols: ["http/1.1"],
      SNICallback: (servername, cb) => {
        const cleanSni = servername.trim().toLowerCase().replace(/\.$/, "")
        if (cleanSni.length > 0 && cleanSni !== cleanConnectHost) {
          blockedSniRequests += 1
          cb(
            new Error(
              `TLS SNI '${cleanSni}' does not match CONNECT authority '${cleanConnectHost}'`
            )
          )
          return
        }
        if (cleanSni.length > 0 && !isHostApproved(cleanSni)) {
          blockedSniRequests += 1
          cb(new Error(`TLS SNI '${cleanSni}' is not in allowedHosts`))
          return
        }
        cb(null, baseLeafCtx)
      }
    })

    openSockets.add(tlsSocket)
    tlsSocket.once("close", () => {
      openSockets.delete(tlsSocket)
    })
    tlsSocket.on("error", () => {
      clientSocket.destroy()
    })

    tunnelMetaByTlsSocket.set(tlsSocket, {
      connectHost: cleanConnectHost,
      connectPort: parsedAuth.port,
      pinnedAddress: resolvedIp.pinnedAddress,
      family: resolvedIp.family
    })

    innerTunnelHttpServer.emit("connection", tlsSocket)
  }

  const tcpServer = http.createServer((req, res) => {
    req.socket?.setNoDelay(true)
    void forwardValidatedHttpRequest(req, res, undefined)
  })
  tcpServer.on("clientError", (_err, sock) => {
    sock.destroy()
  })
  tcpServer.on("connection", (sock) => {
    openSockets.add(sock)
    sock.on("error", () => {
      sock.destroy()
    })
    sock.once("close", () => {
      openSockets.delete(sock)
    })
  })
  tcpServer.on("connect", (req, sock, head) => {
    if (sock instanceof net.Socket) {
      void handleConnect(req, sock, head)
    } else {
      sock.destroy()
    }
  })

  await new Promise<void>((resolve, reject) => {
    tcpServer.once("error", reject)
    tcpServer.listen(0, "127.0.0.1", () => {
      tcpServer.off("error", reject)
      resolve()
    })
  })
  const port = (tcpServer.address() as net.AddressInfo).port
  const baseUrl = `http://127.0.0.1:${port}`

  let udsServer: http.Server | undefined
  if (boundUnixSocketPath) {
    udsServer = http.createServer((req, res) => {
      void forwardValidatedHttpRequest(req, res, undefined)
    })
    udsServer.on("clientError", (_err, sock) => {
      sock.destroy()
    })
    udsServer.on("connection", (sock) => {
      openSockets.add(sock)
      sock.on("error", () => {
        sock.destroy()
      })
      sock.once("close", () => {
        openSockets.delete(sock)
      })
    })
    udsServer.on("connect", (req, sock, head) => {
      if (sock instanceof net.Socket) {
        void handleConnect(req, sock, head)
      } else {
        sock.destroy()
      }
    })
    await new Promise<void>((resolve, reject) => {
      udsServer!.once("error", reject)
      udsServer!.listen(boundUnixSocketPath!, () => {
        udsServer!.off("error", reject)
        resolve()
      })
    })
    try {
      fs.chmodSync(boundUnixSocketPath, 0o600)
    } catch {
      // Best-effort socket chmod
    }
    if (requestedUnixSocketPath && path.resolve(requestedUnixSocketPath) !== boundUnixSocketPath) {
      try {
        fs.rmSync(requestedUnixSocketPath, { force: true })
        fs.symlinkSync(boundUnixSocketPath, requestedUnixSocketPath)
      } catch {
        // Best-effort symlink when requested path exceeded sun_path limit
      }
    }
  }

  let closed = false
  const closeAsync = async (): Promise<void> => {
    if (closed) return
    closed = true
    ephemeralCa.dispose()

    for (const sock of [...openSockets]) {
      try {
        sock.destroy()
      } catch {
        // Ignore socket teardown errors
      }
    }
    openSockets.clear()

    tcpServer.closeAllConnections?.()
    await new Promise<void>((resolve) => tcpServer.close(() => resolve()))

    if (udsServer) {
      udsServer.closeAllConnections?.()
      await new Promise<void>((resolve) => udsServer!.close(() => resolve()))
    }
    if (requestedUnixSocketPath) {
      try {
        fs.rmSync(requestedUnixSocketPath, { force: true })
      } catch {
        // Best-effort cleanup
      }
    }
    if (boundUnixSocketPath) {
      try {
        fs.rmSync(boundUnixSocketPath, { force: true })
      } catch {
        // Best-effort cleanup
      }
    }
    if (fallbackShortSockDir) {
      try {
        fs.rmSync(fallbackShortSockDir, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup
      }
    }
    try {
      if (fs.existsSync(caCertPath)) {
        fs.chmodSync(caCertPath, 0o600)
        fs.rmSync(caCertPath, { force: true })
      }
    } catch {
      // Best-effort CA file cleanup
    }
  }

  const closeEffect: Effect.Effect<void> = Effect.promise(() => closeAsync())

  const buildChildEnv = (
    baseEnv?: Readonly<Record<string, string | undefined>>
  ): Record<string, string> => {
    const out: Record<string, string> = {}
    if (baseEnv) {
      for (const [k, v] of Object.entries(baseEnv)) {
        if (typeof v === "string") {
          out[k] = v
        }
      }
    }
    for (const [secretName, placeholder] of Object.entries(vault.buildPlaceholderEnv())) {
      out[secretName] = placeholder
    }
    out["HTTP_PROXY"] = baseUrl
    out["HTTPS_PROXY"] = baseUrl
    out["http_proxy"] = baseUrl
    out["https_proxy"] = baseUrl
    out["NO_PROXY"] = "127.0.0.1,localhost,::1"
    out["no_proxy"] = "127.0.0.1,localhost,::1"
    out["CURL_CA_BUNDLE"] = caCertPath
    out["SSL_CERT_FILE"] = caCertPath
    out["NODE_EXTRA_CA_CERTS"] = caCertPath
    out["GIT_SSL_CAINFO"] = caCertPath
    out["REQUESTS_CA_BUNDLE"] = caCertPath
    if (requestedUnixSocketPath) {
      out["OA_LASTHOP_UNIX_SOCKET"] = requestedUnixSocketPath
    }
    return out
  }

  return {
    port,
    baseUrl,
    caCertPath,
    caCertPem: ephemeralCa.caCertPem,
    ...(requestedUnixSocketPath ? { unixSocketPath: requestedUnixSocketPath } : {}),
    ...(boundUnixSocketPath ? { boundUnixSocketPath } : {}),
    vault,
    buildChildEnv,
    getMetrics: () => ({
      totalRequests,
      forwardedRequests,
      gatewayRequests,
      connectTunnels,
      blockedHostRequests,
      blockedSniRequests,
      blockedSsrfRequests,
      blockedSecretBoundaryRequests,
      redactedResponseCount
    }),
    closeEffect,
    close: closeAsync
  }
}

export const makeLastHopCredentialProxyEffect = (
  options: LastHopCredentialProxyOptions
): Effect.Effect<LastHopCredentialProxyHandle, LastHopCredentialProxyError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => acquireLastHopCredentialProxyAsync(options),
      catch: (err) =>
        new LastHopCredentialProxyError({
          code: "startup_failed",
          message: err instanceof Error ? err.message : String(err)
        })
    }),
    (handle) => handle.closeEffect
  )

export const makeLastHopCredentialProxyLayer = (
  options: LastHopCredentialProxyOptions
): Layer.Layer<LastHopCredentialProxy, LastHopCredentialProxyError> =>
  Layer.effect(LastHopCredentialProxy, makeLastHopCredentialProxyEffect(options))

export const startLastHopCredentialProxy = (
  options: LastHopCredentialProxyOptions
): Promise<LastHopCredentialProxyHandle> => acquireLastHopCredentialProxyAsync(options)
