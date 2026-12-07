// Firm reason: 2 (SSRF-hardened pure-Node TLS 1.3 Post-Quantum X25519MLKEM768 group probe for /sarah).
import crypto from "node:crypto"
import dns from "node:dns"
import net from "node:net"
import type { TlsProbeReceipt } from "@openagentsinc/shared/sarah-funnel.ts"

const DEFAULT_TLS_TIMEOUT_MS = 5_000

/**
 * RFC 8446 §4.1.3 special ServerHello.random value (`SHA-256("HelloRetryRequest")`)
 * distinguishing a TLS 1.3 HelloRetryRequest from a final ServerHello.
 */
export const TLS13_HELLO_RETRY_REQUEST_RANDOM_HEX =
  "cf21ad74e59a6111be1d8c021e65b891c2a211167abb8c5e079e09e2c8a8339c"
const TLS13_HELLO_RETRY_REQUEST_RANDOM = Buffer.from(
  TLS13_HELLO_RETRY_REQUEST_RANDOM_HEX,
  "hex"
)

const TLS_NAMED_GROUPS: Readonly<
  Record<number, { readonly name: string; readonly pq: boolean; readonly legacyDraftPq?: boolean }>
> = {
  0x11ec: { name: "X25519MLKEM768", pq: true },
  0x11eb: { name: "SecP256r1MLKEM768", pq: true },
  0x11ed: { name: "SecP384r1MLKEM1024", pq: true },
  0x6399: { name: "X25519Kyber768Draft00", pq: false, legacyDraftPq: true },
  0x001d: { name: "X25519", pq: false },
  0x0017: { name: "secp256r1 (P-256)", pq: false },
  0x0018: { name: "secp384r1 (P-384)", pq: false },
  0x0019: { name: "secp521r1 (P-521)", pq: false }
}

const TLS_CIPHER_SUITES: Readonly<Record<number, string>> = {
  0x1301: "TLS_AES_128_GCM_SHA256",
  0x1302: "TLS_AES_256_GCM_SHA384",
  0x1303: "TLS_CHACHA20_POLY1305_SHA256",
  0xc02f: "TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256",
  0xc02b: "TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256",
  0xc030: "TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384",
  0xc02c: "TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384"
}

export function isPublicUnicastIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase()
  const ver = net.isIP(ip)
  if (ver === 4) {
    const parts = ip.split(".").map((p) => Number(p))
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return false
    }
    const [a, b, c] = parts as [number, number, number, number]
    if (a === 0 || a === 10 || a === 127) return false
    if (a === 100 && b >= 64 && b <= 127) return false
    if (a === 169 && b === 254) return false
    if (a === 172 && b >= 16 && b <= 31) return false
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false
    if (a === 192 && b === 168) return false
    if (a === 198 && (b === 18 || b === 19)) return false
    if (a === 198 && b === 51 && c === 100) return false
    if (a === 203 && b === 0 && c === 113) return false
    if (a >= 224) return false
    return true
  }
  if (ver === 6) {
    if (ip === "::" || ip === "::1") return false
    if (ip.startsWith("::ffff:")) {
      const mapped = ip.slice("::ffff:".length)
      if (net.isIP(mapped) === 4) return isPublicUnicastIp(mapped)
      return false
    }
    if (ip.startsWith("fc") || ip.startsWith("fd")) return false
    if (
      ip.startsWith("fe8") ||
      ip.startsWith("fe9") ||
      ip.startsWith("fea") ||
      ip.startsWith("feb")
    ) {
      return false
    }
    if (ip.startsWith("ff")) return false
    if (ip.startsWith("2001:db8:")) return false
    return true
  }
  return false
}

const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i

export function normalizeAndValidateProbeDomain(
  rawInput: string
): { readonly ok: true; readonly domain: string } | { readonly ok: false; readonly error: string } {
  let candidate = rawInput.trim()
  if (!candidate) {
    return { ok: false, error: "Please enter a public domain name (e.g. openagents.com)." }
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    try {
      const parsed = new URL(candidate)
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return { ok: false, error: "Only https:// public domains on port 443 may be probed." }
      }
      if (parsed.port && parsed.port !== "443") {
        return { ok: false, error: "TLS probes are restricted strictly to standard port 443." }
      }
      candidate = parsed.hostname
    } catch {
      return { ok: false, error: "Malformed domain or URL." }
    }
  } else {
    candidate = candidate.split("/")[0]?.trim() ?? ""
    if (candidate.includes(":")) {
      const [hostPart, portPart] = candidate.split(":")
      if (portPart !== "443") {
        return { ok: false, error: "TLS probes are restricted strictly to port 443." }
      }
      candidate = hostPart ?? ""
    }
  }

  candidate = candidate.replace(/\.$/, "").toLowerCase()
  if (net.isIP(candidate) !== 0) {
    return { ok: false, error: "Direct IP addresses are refused; enter a public DNS hostname." }
  }
  if (
    candidate === "localhost" ||
    candidate.endsWith(".localhost") ||
    candidate.endsWith(".local") ||
    candidate.endsWith(".internal") ||
    candidate.endsWith(".arpa") ||
    !HOSTNAME_RE.test(candidate)
  ) {
    return { ok: false, error: "Only valid public FQDNs may be probed." }
  }
  return { ok: true, domain: candidate }
}

function u16(n: number): Buffer {
  return Buffer.from([(n >> 8) & 0xff, n & 0xff])
}
function u24(n: number): Buffer {
  return Buffer.from([(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff])
}
function tlsExt(type: number, body: Buffer): Buffer {
  return Buffer.concat([u16(type), u16(body.length), body])
}

export function buildPqProbeClientHello(servername: string): Buffer {
  const { publicKey } = crypto.generateKeyPairSync("x25519")
  const spki = publicKey.export({ type: "spki", format: "der" })
  const x25519Raw = spki.subarray(spki.length - 32)
  const mlkemEk = Buffer.concat([Buffer.alloc(1152, 0), crypto.randomBytes(32)])
  const pqShare = Buffer.concat([mlkemEk, x25519Raw])

  const hostBuf = Buffer.from(servername, "ascii")
  const sniEntry = Buffer.concat([Buffer.from([0x00]), u16(hostBuf.length), hostBuf])
  const sniExt = tlsExt(0x0000, Buffer.concat([u16(sniEntry.length), sniEntry]))
  const groups = Buffer.concat([
    u16(0x11ec),
    u16(0x11eb),
    u16(0x11ed),
    u16(0x001d),
    u16(0x0017),
    u16(0x0018)
  ])
  const groupsExt = tlsExt(0x000a, Buffer.concat([u16(groups.length), groups]))
  const sigAlgs = Buffer.concat([
    u16(0x0403),
    u16(0x0804),
    u16(0x0401),
    u16(0x0807),
    u16(0x0503),
    u16(0x0805)
  ])
  const sigExt = tlsExt(0x000d, Buffer.concat([u16(sigAlgs.length), sigAlgs]))
  const versions = tlsExt(0x002b, Buffer.from([0x04, 0x03, 0x04, 0x03, 0x03]))
  const ksModes = tlsExt(0x002d, Buffer.from([0x01, 0x01]))
  const ksEntries = Buffer.concat([
    u16(0x11ec),
    u16(pqShare.length),
    pqShare,
    u16(0x001d),
    u16(32),
    x25519Raw
  ])
  const ksExt = tlsExt(0x0033, Buffer.concat([u16(ksEntries.length), ksEntries]))
  const exts = Buffer.concat([sniExt, groupsExt, sigExt, versions, ksModes, ksExt])

  const random = crypto.randomBytes(32)
  const sessionId = crypto.randomBytes(32)
  const suites = Buffer.concat([
    u16(0x1301),
    u16(0x1302),
    u16(0x1303),
    u16(0xc02f),
    u16(0xc02b),
    u16(0xc030),
    u16(0xc02c)
  ])
  const body = Buffer.concat([
    Buffer.from([0x03, 0x03]),
    random,
    Buffer.from([sessionId.length]),
    sessionId,
    u16(suites.length),
    suites,
    Buffer.from([0x01, 0x00]),
    u16(exts.length),
    exts
  ])
  const hs = Buffer.concat([Buffer.from([0x01]), u24(body.length), body])
  return Buffer.concat([Buffer.from([0x16, 0x03, 0x01]), u16(hs.length), hs])
}

export interface DnsAddressRecord {
  readonly address: string
  readonly family: number
}

export interface ParsedServerHello {
  readonly tlsVersion: string
  readonly cipherSuite: string
  readonly groupCode: number | null
  readonly isHelloRetryRequest?: boolean | undefined
}

export interface ProbeDomainOptions {
  readonly timeoutMs?: number | undefined
  readonly lookupFn?:
    | ((hostname: string) => Promise<ReadonlyArray<DnsAddressRecord>>)
    | undefined
  readonly rawHandshakeFn?:
    | ((options: {
        readonly ip: string
        readonly family: number
        readonly servername: string
        readonly timeoutMs: number
      }) => Promise<ParsedServerHello>)
    | undefined
}

/**
 * Parses a TLS record containing a ServerHello (or TLS 1.3 HelloRetryRequest) message.
 * Returns `null` if more bytes are needed for the full record.
 * Throws if the record is a TLS Alert, non-TLS data, unexpected handshake type, or malformed.
 */
export function parseServerHelloRecord(buf: Buffer): ParsedServerHello | null {
  if (buf.length < 5) return null
  if (buf[0] === 0x15) {
    throw new Error("Peer returned TLS Alert during handshake.")
  }
  if (buf[0] !== 0x16) {
    throw new Error("Non-TLS response on port 443.")
  }
  const recLen = buf.readUInt16BE(3)
  if (buf.length < 5 + recLen) return null
  if (recLen < 4 || buf[5] !== 0x02) {
    throw new Error("Unexpected TLS handshake message type.")
  }
  const recordEnd = 5 + recLen
  let p = 5 + 4
  if (p + 2 + 32 + 1 > recordEnd) {
    throw new Error("Truncated TLS ServerHello record.")
  }
  const legacyVer = buf.readUInt16BE(p)
  const serverRandom = buf.subarray(p + 2, p + 34)
  const isHelloRetryRequest =
    serverRandom.length === 32 && serverRandom.equals(TLS13_HELLO_RETRY_REQUEST_RANDOM)
  p += 2 + 32
  const sidLen = buf[p] ?? 0
  p += 1 + sidLen
  if (p + 3 > recordEnd) {
    throw new Error("Truncated TLS ServerHello cipher suite.")
  }
  const suiteCode = buf.readUInt16BE(p)
  p += 2 + 1
  let negotiatedVer = legacyVer
  let groupCode: number | null = null
  if (p + 2 <= recordEnd) {
    const extTotal = buf.readUInt16BE(p)
    p += 2
    const end = Math.min(recordEnd, p + extTotal)
    while (p + 4 <= end) {
      const et = buf.readUInt16BE(p)
      const el = buf.readUInt16BE(p + 2)
      if (p + 4 + el > end) break
      const ed = buf.subarray(p + 4, p + 4 + el)
      if (et === 0x002b && el >= 2) negotiatedVer = ed.readUInt16BE(0)
      if (et === 0x0033 && el >= 2) groupCode = ed.readUInt16BE(0)
      p += 4 + el
    }
  }
  const tlsVersion =
    negotiatedVer === 0x0304
      ? "TLSv1.3"
      : negotiatedVer === 0x0303
        ? "TLSv1.2"
        : `0x${negotiatedVer.toString(16)}`
  const cipherSuite = TLS_CIPHER_SUITES[suiteCode] ?? `0x${suiteCode.toString(16)}`
  return {
    tlsVersion,
    cipherSuite,
    groupCode,
    isHelloRetryRequest
  }
}

async function defaultLookupAll(hostname: string): Promise<ReadonlyArray<DnsAddressRecord>> {
  return dns.promises.lookup(hostname, { all: true })
}

function defaultRawHandshake(options: {
  readonly ip: string
  readonly family: number
  readonly servername: string
  readonly timeoutMs: number
}): Promise<ParsedServerHello> {
  return new Promise((resolve, reject) => {
    let settled = false
    const sock = net.connect({
      host: options.ip,
      port: 443,
      family: options.family === 6 ? 6 : 4
    })
    const finishErr = (err: Error) => {
      if (settled) return
      settled = true
      sock.destroy()
      reject(err)
    }
    const timer = setTimeout(() => {
      finishErr(new Error(`TLS probe timed out after ${options.timeoutMs}ms.`))
    }, options.timeoutMs)

    sock.on("error", (err) => {
      clearTimeout(timer)
      finishErr(err)
    })
    sock.on("close", () => {
      clearTimeout(timer)
      if (!settled) {
        finishErr(new Error("Remote peer closed connection before TLS ServerHello."))
      }
    })
    sock.on("connect", () => {
      sock.write(buildPqProbeClientHello(options.servername))
    })

    let buf = Buffer.alloc(0)
    sock.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      let parsed: ParsedServerHello | null
      try {
        parsed = parseServerHelloRecord(buf)
      } catch (err) {
        clearTimeout(timer)
        finishErr(err instanceof Error ? err : new Error(String(err)))
        return
      }
      if (parsed === null) return
      clearTimeout(timer)
      settled = true
      sock.destroy()
      resolve(parsed)
    })
  })
}

export async function probePublicDomainPqTls(
  rawDomain: string,
  options?: ProbeDomainOptions
): Promise<TlsProbeReceipt> {
  const checkedAtIso = new Date().toISOString()
  const validated = normalizeAndValidateProbeDomain(rawDomain)
  if (!validated.ok) {
    return {
      domain: rawDomain.trim() || "invalid",
      checkedAtIso,
      reachable: false,
      tlsVersion: null,
      cipherSuite: null,
      negotiatedGroup: null,
      pqReady: false,
      latencyMs: 0,
      summary: validated.error,
      error: validated.error
    }
  }

  const domain = validated.domain
  const timeoutMs = Math.max(250, Math.min(10_000, options?.timeoutMs ?? DEFAULT_TLS_TIMEOUT_MS))
  const lookup = options?.lookupFn ?? defaultLookupAll
  const handshake = options?.rawHandshakeFn ?? defaultRawHandshake
  const t0 = Date.now()

  let records: ReadonlyArray<DnsAddressRecord>
  try {
    records = await lookup(domain)
  } catch (err) {
    return {
      domain,
      checkedAtIso,
      reachable: false,
      tlsVersion: null,
      cipherSuite: null,
      negotiatedGroup: null,
      pqReady: false,
      latencyMs: Date.now() - t0,
      summary: `DNS lookup failed for ${domain}.`,
      error: err instanceof Error ? err.message : "DNS lookup failed"
    }
  }

  if (records.length === 0) {
    return {
      domain,
      checkedAtIso,
      reachable: false,
      tlsVersion: null,
      cipherSuite: null,
      negotiatedGroup: null,
      pqReady: false,
      latencyMs: Date.now() - t0,
      summary: `No DNS A/AAAA records found for ${domain}.`,
      error: "No DNS records"
    }
  }

  for (const rec of records) {
    if (!isPublicUnicastIp(rec.address)) {
      return {
        domain,
        checkedAtIso,
        reachable: false,
        tlsVersion: null,
        cipherSuite: null,
        negotiatedGroup: null,
        pqReady: false,
        latencyMs: Date.now() - t0,
        summary: `Refused non-public or internal IP resolution for ${domain} (SSRF protection).`,
        error: "Blocked non-public IP address"
      }
    }
  }

  const target = records.find((r) => r.family === 4) ?? records[0]!
  try {
    const res = await handshake({
      ip: target.address,
      family: target.family,
      servername: domain,
      timeoutMs
    })
    const latencyMs = Date.now() - t0
    const groupInfo = res.groupCode !== null ? TLS_NAMED_GROUPS[res.groupCode] : undefined
    if (res.isHelloRetryRequest) {
      const requestedGroup =
        groupInfo?.name ??
        (res.groupCode !== null ? `Group 0x${res.groupCode.toString(16)}` : "unspecified group")
      return {
        domain,
        checkedAtIso,
        reachable: true,
        tlsVersion: res.tlsVersion,
        cipherSuite: res.cipherSuite,
        negotiatedGroup: null,
        pqReady: false,
        latencyMs,
        summary: `${domain} responded with a TLS 1.3 HelloRetryRequest requesting ${requestedGroup} instead of a final ServerHello — PQ key exchange could not be verified in a single round-trip.`,
        error: `TLS 1.3 HelloRetryRequest (${requestedGroup}); final ServerHello not completed`
      }
    }
    const negotiatedGroup =
      groupInfo?.name ??
      (res.groupCode !== null
        ? `Group 0x${res.groupCode.toString(16)}`
        : res.tlsVersion === "TLSv1.2"
          ? "Classical ECDHE (TLS 1.2)"
          : "Classical ECDH")
    const pqReady = res.tlsVersion === "TLSv1.3" && Boolean(groupInfo?.pq)
    const summary = pqReady
      ? `${domain} negotiates Hybrid Post-Quantum ${res.tlsVersion} (${negotiatedGroup}, ${res.cipherSuite}) — protected against Harvest-Now-Decrypt-Later on this ingress.`
      : groupInfo?.legacyDraftPq
        ? `${domain} negotiated ${res.tlsVersion} with deprecated draft group ${negotiatedGroup} (${res.cipherSuite}) — upgrade to standardized FIPS 203 X25519MLKEM768.`
        : `${domain} negotiated ${res.tlsVersion} with classical key exchange (${negotiatedGroup}, ${res.cipherSuite}) — enable X25519MLKEM768 to close Harvest-Now-Decrypt-Later exposure.`
    return {
      domain,
      checkedAtIso,
      reachable: true,
      tlsVersion: res.tlsVersion,
      cipherSuite: res.cipherSuite,
      negotiatedGroup,
      pqReady,
      latencyMs,
      summary,
      error: null
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : "TLS connection failed"
    return {
      domain,
      checkedAtIso,
      reachable: false,
      tlsVersion: null,
      cipherSuite: null,
      negotiatedGroup: null,
      pqReady: false,
      latencyMs: Date.now() - t0,
      summary: `Could not complete port 443 TLS probe to ${domain}: ${msg}`,
      error: msg
    }
  }
}
