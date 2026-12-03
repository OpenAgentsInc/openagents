import crypto from "node:crypto"
import dns from "node:dns"
import net from "node:net"
import { Context, Effect, Layer } from "effect"
import {
  INITIAL_EXPOSURE_PROFILE,
  SARAH_SERVICE_CATALOG,
  SarahOfferId,
  computeQuantumExposureScorecard,
  evaluateSarahDealRules,
  mergeExposureProfile,
  renderQuantumExposureBriefMarkdown,
  type DealEvaluationResult,
  type ExposureProfile,
  type QuantumExposureScorecard,
  type SarahTlsPosture,
  type TlsProbeReceipt
} from "@openagentsinc/shared/sarah-funnel.ts"
import { PQC_KNOWLEDGE_FACTS, lookupPqcKnowledge } from "@openagentsinc/shared/sarah-pqc.ts"
import { SarahHostedBroker } from "./hosted/HostedSeams.ts"

/**
 * Server-side session authority, SSRF-hardened pure-Node TLS 1.3 Post-Quantum
 * group probe, deterministic tool executor, and text-turn advisor for
 * `https://openagents.com/sarah`.
 */

export const SARAH_PROSPECT_COOKIE_NAME = "oa_sarah_prospect"
const MAX_STORED_SESSIONS = 1_000
const TLS_CACHE_TTL_MS = 5 * 60_000
const DEFAULT_TLS_TIMEOUT_MS = 5_000

const TLS_NAMED_GROUPS: Readonly<Record<number, { readonly name: string; readonly pq: boolean }>> = {
  0x11ec: { name: "X25519MLKEM768", pq: true },
  0x11eb: { name: "SecP256r1MLKEM768", pq: true },
  0x11ed: { name: "SecP384r1MLKEM1024", pq: true },
  0x6399: { name: "X25519Kyber768Draft00", pq: true },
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
    if (a === 100 && b >= 64 && b <= 127) return false // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return false // Link-local & cloud metadata 169.254.169.254
    if (a === 172 && b >= 16 && b <= 31) return false // RFC1918 172.16.0.0/12
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false
    if (a === 192 && b === 168) return false // RFC1918 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return false // Benchmarking
    if (a === 198 && b === 51 && c === 100) return false
    if (a === 203 && b === 0 && c === 113) return false
    if (a >= 224) return false // Multicast & reserved
    return true
  }
  if (ver === 6) {
    if (ip === "::" || ip === "::1") return false
    if (ip.startsWith("::ffff:")) {
      const mapped = ip.slice("::ffff:".length)
      if (net.isIP(mapped) === 4) return isPublicUnicastIp(mapped)
      return false
    }
    if (ip.startsWith("fc") || ip.startsWith("fd")) return false // ULA fc00::/7
    if (
      ip.startsWith("fe8") ||
      ip.startsWith("fe9") ||
      ip.startsWith("fea") ||
      ip.startsWith("feb")
    ) {
      return false // Link-local fe80::/10
    }
    if (ip.startsWith("ff")) return false // Multicast
    if (ip.startsWith("2001:db8:")) return false // Documentation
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
  // Valid FIPS 203 ML-KEM-768 encapsulation key (1152 zero coeff bytes < 3329 + 32 random rho bytes = 1184B)
  // concatenated with 32B X25519 share = 1216B X25519MLKEM768 key_share.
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
      }) => Promise<{
        readonly tlsVersion: string
        readonly cipherSuite: string
        readonly groupCode: number | null
      }>)
    | undefined
}

async function defaultLookupAll(hostname: string): Promise<ReadonlyArray<DnsAddressRecord>> {
  return dns.promises.lookup(hostname, { all: true })
}

function defaultRawHandshake(options: {
  readonly ip: string
  readonly family: number
  readonly servername: string
  readonly timeoutMs: number
}): Promise<{
  readonly tlsVersion: string
  readonly cipherSuite: string
  readonly groupCode: number | null
}> {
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
      if (buf.length < 5) return
      if (buf[0] === 0x15) {
        clearTimeout(timer)
        finishErr(new Error("Peer returned TLS Alert during handshake."))
        return
      }
      if (buf[0] !== 0x16) {
        clearTimeout(timer)
        finishErr(new Error("Non-TLS response on port 443."))
        return
      }
      const recLen = buf.readUInt16BE(3)
      if (buf.length < 5 + recLen) return
      if (buf[5] !== 0x02) {
        clearTimeout(timer)
        finishErr(new Error("Unexpected TLS handshake message type."))
        return
      }
      let p = 5 + 4
      const legacyVer = buf.readUInt16BE(p)
      p += 2 + 32
      const sidLen = buf[p] ?? 0
      p += 1 + sidLen
      const suiteCode = buf.readUInt16BE(p)
      p += 2 + 1
      let negotiatedVer = legacyVer
      let groupCode: number | null = null
      if (p + 2 <= 5 + recLen) {
        const extTotal = buf.readUInt16BE(p)
        p += 2
        const end = Math.min(5 + recLen, p + extTotal)
        while (p + 4 <= end) {
          const et = buf.readUInt16BE(p)
          const el = buf.readUInt16BE(p + 2)
          const ed = buf.subarray(p + 4, p + 4 + el)
          if (et === 0x002b && el >= 2) negotiatedVer = ed.readUInt16BE(0)
          if (et === 0x0033 && el >= 2) groupCode = ed.readUInt16BE(0)
          p += 4 + el
        }
      }
      clearTimeout(timer)
      settled = true
      sock.destroy()
      const tlsVersion =
        negotiatedVer === 0x0304 ? "TLSv1.3" : negotiatedVer === 0x0303 ? "TLSv1.2" : `0x${negotiatedVer.toString(16)}`
      const cipherSuite = TLS_CIPHER_SUITES[suiteCode] ?? `0x${suiteCode.toString(16)}`
      resolve({ tlsVersion, cipherSuite, groupCode })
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
    const negotiatedGroup =
      groupInfo?.name ??
      (res.groupCode !== null ? `Group 0x${res.groupCode.toString(16)}` : res.tlsVersion === "TLSv1.2" ? "Classical ECDHE (TLS 1.2)" : "Classical ECDH")
    const pqReady = res.tlsVersion === "TLSv1.3" && Boolean(groupInfo?.pq)
    return {
      domain,
      checkedAtIso,
      reachable: true,
      tlsVersion: res.tlsVersion,
      cipherSuite: res.cipherSuite,
      negotiatedGroup,
      pqReady,
      latencyMs,
      summary: pqReady
        ? `${domain} negotiates Hybrid Post-Quantum ${res.tlsVersion} (${negotiatedGroup}, ${res.cipherSuite}) — protected against Harvest-Now-Decrypt-Later on this ingress.`
        : `${domain} negotiated ${res.tlsVersion} with classical key exchange (${negotiatedGroup}, ${res.cipherSuite}) — enable X25519MLKEM768 to close Harvest-Now-Decrypt-Later exposure.`,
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

export interface SarahLeadInfo {
  readonly name: string | null
  readonly email: string | null
  readonly company: string | null
  readonly role: string | null
  readonly notes: string | null
}

export interface SarahSessionState {
  readonly prospectRef: string
  readonly sessionToken: string
  readonly createdAtIso: string
  readonly updatedAtIso: string
  profile: ExposureProfile
  probes: Array<TlsProbeReceipt>
  lead: SarahLeadInfo
  lastQuote: DealEvaluationResult | null
  paymentUrl: string | null
  paymentMode: "live" | "dry_run" | null
  escalated: boolean
  transcripts: Array<{ readonly role: "user" | "assistant"; readonly text: string; readonly atIso: string }>
  moments: Array<{ readonly kind: string; readonly detail: string; readonly atIso: string }>
}

export interface SarahPublicSnapshot {
  readonly sessionToken: string
  readonly voiceConfigured: boolean
  readonly profile: ExposureProfile
  readonly probes: ReadonlyArray<TlsProbeReceipt>
  readonly scorecard: QuantumExposureScorecard
  readonly lead: SarahLeadInfo
  readonly activeQuote: DealEvaluationResult | null
  readonly paymentUrl: string | null
  readonly paymentMode: "live" | "dry_run" | null
  readonly escalated: boolean
  readonly transcripts: ReadonlyArray<{ readonly role: "user" | "assistant"; readonly text: string; readonly atIso: string }>
}

function extractHeuristicStackPatch(text: string): {
  readonly patch: Partial<{
    industry: string | null
    dataRetentionYears: number | null
    cloudAndEdge: ReadonlyArray<string>
    authAndTokens: ReadonlyArray<string>
    databasesAndSchemas: ReadonlyArray<string>
    languagesAndRuntimes: ReadonlyArray<string>
    signedArtifacts: ReadonlyArray<string>
    atRestAndCustody: ReadonlyArray<string>
    complianceRegimes: ReadonlyArray<string>
  }>
  readonly candidateDomain: string | null
} {
  const lower = text.toLowerCase()
  const cloudAndEdge: Array<string> = []
  const authAndTokens: Array<string> = []
  const databasesAndSchemas: Array<string> = []
  const languagesAndRuntimes: Array<string> = []
  const signedArtifacts: Array<string> = []
  const atRestAndCustody: Array<string> = []
  const complianceRegimes: Array<string> = []

  if (/\baws\b|\balb\b|cloudfront/.test(lower)) cloudAndEdge.push("AWS ALB / CloudFront")
  if (/\bcloudflare\b/.test(lower)) cloudAndEdge.push("Cloudflare")
  if (/\bgcp\b|cloud run|google cloud/.test(lower)) cloudAndEdge.push("GCP Cloud Load Balancing")
  if (/\bnginx\b/.test(lower)) cloudAndEdge.push("nginx")
  if (/\benvoy\b|\bistio\b|\bmtls\b/.test(lower)) cloudAndEdge.push("Envoy / mTLS")
  if (/\bwireguard\b|\bvpn\b|\bipsec\b/.test(lower)) cloudAndEdge.push("VPN / WireGuard")

  if (/\bjwt\b|\brs256\b|\bes256\b/.test(lower)) {
    authAndTokens.push(/\bcookie/.test(lower) ? "RS256/ES256 JWT in cookies" : "RS256/ES256 JWT")
  } else if (/\bcookie/.test(lower) && /\bopaque\b|\bsession\b/.test(lower)) {
    authAndTokens.push("Opaque session cookie")
  }
  if (/\bsaml\b|\bokta\b|\bworkos\b|\boidc\b/.test(lower)) authAndTokens.push("OIDC / SAML SSO")
  if (/\bwebauthn\b|\bpasskey/.test(lower)) authAndTokens.push("WebAuthn P-256")
  if (/\bssh\b/.test(lower)) authAndTokens.push("SSH Ed25519/RSA")

  if (/\bpostgres\b|\bpostgresql\b|\bsql\b|\bmysql\b/.test(lower)) {
    databasesAndSchemas.push(/\bvarchar/.test(lower) ? "Postgres VARCHAR key columns" : "SQL / Postgres")
  }
  if (/\bprotobuf\b|\bgrpc\b/.test(lower)) databasesAndSchemas.push("Protobuf / gRPC")
  if (/\bquic\b|\budp\b|\bdnssec\b/.test(lower)) databasesAndSchemas.push("QUIC / UDP")

  if (/\bgo\b|\bgolang\b/.test(lower)) languagesAndRuntimes.push("Go")
  if (/\brust\b/.test(lower)) languagesAndRuntimes.push("Rust")
  if (/\btypescript\b|\bnode\b|\bjavascript\b/.test(lower)) languagesAndRuntimes.push("TypeScript / Node")
  if (/\bpython\b/.test(lower)) languagesAndRuntimes.push("Python")
  if (/\bjava\b|\bkotlin\b/.test(lower)) languagesAndRuntimes.push("Java / JVM")

  if (/\belectron\b|\bdesktop\b|\bauto-?updat|\bdmg\b|\bexe\b/.test(lower)) {
    signedArtifacts.push("Desktop auto-updater")
  }
  if (/\bdocker\b|\bcontainer|\boci\b/.test(lower)) signedArtifacts.push("Container images")
  if (/\bfirmware\b|\biot\b/.test(lower)) signedArtifacts.push("Embedded firmware")
  if (/\bwebhook/.test(lower)) signedArtifacts.push("Signed webhooks")

  if (/\baes-?256\b/.test(lower)) atRestAndCustody.push("AES-256-GCM")
  if (/\bchacha20\b|\bxchacha20\b/.test(lower)) atRestAndCustody.push("XChaCha20-Poly1305")
  if (/\bbitcoin\b|\bbtc\b|\btaproot\b|\bbc1p|\bsecp256k1\b|\bmultisig\b/.test(lower)) {
    atRestAndCustody.push(/\btaproot\b|\bbc1p/.test(lower) ? "Bitcoin Taproot (secp256k1)" : "Bitcoin / secp256k1")
  }
  if (/\bnostr\b/.test(lower)) atRestAndCustody.push("Nostr relays")

  if (/\bhipaa\b/.test(lower)) complianceRegimes.push("HIPAA")
  if (/\bsoc\s?2\b/.test(lower)) complianceRegimes.push("SOC 2")
  if (/\bpci\b/.test(lower)) complianceRegimes.push("PCI-DSS")
  if (/\bfedramp\b/.test(lower)) complianceRegimes.push("FedRAMP")
  if (/\bfips\s?140/.test(lower)) complianceRegimes.push("FIPS 140-3")
  if (/\beo\s?14412\b/.test(lower)) complianceRegimes.push("EO 14412")
  if (/\bcnsa/.test(lower)) complianceRegimes.push("CNSA 2.0")

  let industry: string | undefined
  if (/\bhealth|\bmed|\bclinic|\bhipaa/.test(lower)) industry = "Healthcare"
  else if (/\bfintech|\bbank|\bpayment|\bfinanc/.test(lower)) industry = "Fintech"
  else if (/\bdefen|\bgov|\bfed/.test(lower)) industry = "Defense / Public Sector"
  else if (/\bcrypto|\bcustod|\bexchange|\bwallet/.test(lower)) industry = "Digital Asset Custody"
  else if (/\bsaas\b|\bb2b\b/.test(lower)) industry = "B2B SaaS"

  const yearsMatch = /(\d{1,2})\s*(?:\+\s*)?(?:years?|yrs?)/i.exec(text)
  const dataRetentionYears = yearsMatch ? Number(yearsMatch[1]) : undefined

  let tlsPosture: SarahTlsPosture | undefined
  if (/x25519mlkem768|ml-kem|pq[\s-]tls|hybrid[\s-]pq/.test(lower)) {
    tlsPosture = "pq_hybrid_verified"
  } else if (/classical[- ]only|classical tls|rsa tls|no pq/.test(lower)) {
    tlsPosture = "classical_only"
  }

  const probeIntent = /\b(check|probe|scan|test|verify)\b/.test(lower)
  const domainMatch = /\b((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})\b/i.exec(text)
  const candidateDomain =
    probeIntent && domainMatch && !/\.(js|ts|rs|go|md|json)$/i.test(domainMatch[1]!)
      ? domainMatch[1]!.toLowerCase()
      : null

  return {
    patch: {
      ...(industry ? { industry } : {}),
      ...(dataRetentionYears !== undefined ? { dataRetentionYears } : {}),
      ...(tlsPosture ? { tlsPosture } : {}),
      ...(cloudAndEdge.length > 0 ? { cloudAndEdge } : {}),
      ...(authAndTokens.length > 0 ? { authAndTokens } : {}),
      ...(databasesAndSchemas.length > 0 ? { databasesAndSchemas } : {}),
      ...(languagesAndRuntimes.length > 0 ? { languagesAndRuntimes } : {}),
      ...(signedArtifacts.length > 0 ? { signedArtifacts } : {}),
      ...(atRestAndCustody.length > 0 ? { atRestAndCustody } : {}),
      ...(complianceRegimes.length > 0 ? { complianceRegimes } : {})
    },
    candidateDomain
  }
}

function buildCalibratedDeterministicReply(options: {
  readonly isFirstAssistantTurn: boolean
  readonly message: string
  readonly scorecard: QuantumExposureScorecard
  readonly latestProbe: TlsProbeReceipt | null
}): string {
  const { isFirstAssistantTurn, message, scorecard, latestProbe } = options
  const intro = isFirstAssistantTurn ? "Hi — I'm Sarah, OpenAgents' AI security and sales advisor. " : ""
  const kbHits = lookupPqcKnowledge(message)
  const recOffer =
    SARAH_SERVICE_CATALOG.find((o) => o.id === scorecard.recommendedOfferId) ?? SARAH_SERVICE_CATALOG[1]!

  if (latestProbe) {
    return `${intro}${latestProbe.summary} I've updated your Exposure Scorecard on the right — how are you currently handling session tokens or API auth behind ${latestProbe.domain} (for example, RS256 JWTs in cookies vs. opaque sessions)?`
  }

  if (/\bprice|\bcost|\boffer|\bservice|\bsprint|\baudit|\bhire\b/i.test(message)) {
    return `${intro}For your profile, I recommend starting with ${recOffer.title} (${recOffer.priceDisplayUsd} USD, ${recOffer.turnaround}) — our agent fleet plus human cryptographic verification ships a full CycloneDX 1.6 CBOM and vetted-library PRs 10x–100x faster than legacy consultancies. We also run broader OpenAgents Quick Wins ($3,500 USD) and 1-Week Fleet Sprints ($7,500 USD). Would you like me to email your custom Exposure Brief or lock in a quote?`
  }

  if (scorecard.overallTier !== "insufficient_info") {
    const trapNote =
      scorecard.triggeredBreakageTraps.length > 0
        ? ` Watch out especially for Trap #${scorecard.triggeredBreakageTraps[0]!.number} (${scorecard.triggeredBreakageTraps[0]!.title}).`
        : ""
    const nextQuestion =
      scorecard.completenessPct < 60
        ? " Do you also have a public domain you'd like me to probe live for X25519MLKEM768 TLS 1.3, or any signed desktop/container artifacts?"
        : ` Based on that, ${recOffer.title} (${recOffer.priceDisplayUsd} USD, ${recOffer.turnaround}) is your cleanest next move — want me to generate your downloadable Exposure Brief or check your live domain TLS?`
    return `${intro}Good news first: classical RSA/ECC isn't broken tonight and symmetric AES-256 / SHA-256 at rest stay safe, though your profile scores as ${scorecard.overallTier.replace("_", " ").toUpperCase()} because of Harvest-Now-Decrypt-Later and migration sizing.${trapNote}${nextQuestion}`
  }

  const topFact = kbHits[0] ?? PQC_KNOWLEDGE_FACTS[0]!
  return `${intro}${topFact.summary} Tell me a bit about your stack — like where TLS terminates, how you sign tokens, and how long your data stays confidential — and I'll map your exact exposure live.`
}

export interface SarahFunnelServiceApi {
  readonly getOrCreateSession: (options: {
    readonly cookieToken: string | null
    readonly routeSessionToken?: string | null | undefined
  }) => { readonly session: SarahSessionState; readonly setCookieHeader: string | null; readonly snapshot: SarahPublicSnapshot }
  readonly resolveSessionByToken: (token: string | null) => SarahSessionState | null
  readonly probeDomainForSession: (
    session: SarahSessionState,
    rawDomain: string
  ) => Effect.Effect<{ readonly probe: TlsProbeReceipt; readonly snapshot: SarahPublicSnapshot }>
  readonly executeToolForSession: (options: {
    readonly session: SarahSessionState
    readonly origin: string
    readonly toolName: string
    readonly args: Record<string, unknown>
  }) => Effect.Effect<{
    readonly ok: boolean
    readonly result: Record<string, unknown>
    readonly snapshot: SarahPublicSnapshot
  }>
  readonly handleTextTurn: (options: {
    readonly session: SarahSessionState
    readonly message: string
  }) => Effect.Effect<{
    readonly reply: string
    readonly mode: "live" | "deterministic"
    readonly snapshot: SarahPublicSnapshot
  }>
  readonly renderSessionBriefMarkdown: (session: SarahSessionState) => string
}

export class SarahFunnelService extends Context.Service<
  SarahFunnelService,
  SarahFunnelServiceApi
>()("openagents/SarahFunnelService") {
  static readonly make = (
    broker: Context.Service.Shape<typeof SarahHostedBroker>,
    options?: {
      readonly signingSecret?: string | undefined
      readonly probeOpts?: ProbeDomainOptions | undefined
    }
  ): SarahFunnelServiceApi => {
    const secret =
      (
        options?.signingSecret ??
        process.env["OA_SARAH_COOKIE_SECRET"] ??
        process.env["OA_SESSION_SECRET"] ??
        ""
      ).trim() || crypto.randomBytes(32).toString("hex")

    const sessions = new Map<string, SarahSessionState>()
    const tlsCache = new Map<string, { readonly expiresAtMs: number; readonly receipt: TlsProbeReceipt }>()

    const signProspectRef = (prospectRef: string): string => {
      const mac = crypto
        .createHmac("sha256", secret)
        .update(`sarah.prospect.v1:${prospectRef}`)
        .digest("base64url")
      return `sp1.${prospectRef}.${mac}`
    }

    const verifyToken = (raw: string | null | undefined): string | null => {
      if (!raw) return null
      const parts = raw.trim().split(".")
      if (parts.length !== 3 || parts[0] !== "sp1") return null
      const prospectRef = parts[1]!
      const sig = parts[2]!
      if (!/^[0-9a-f-]{16,64}$/i.test(prospectRef)) return null
      const expected = crypto
        .createHmac("sha256", secret)
        .update(`sarah.prospect.v1:${prospectRef}`)
        .digest("base64url")
      const a = Buffer.from(sig)
      const b = Buffer.from(expected)
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null
      return prospectRef
    }

    const buildCookieHeader = (sessionToken: string): string => {
      const secure = process.env["NODE_ENV"] === "production" ? "; Secure" : ""
      return `${SARAH_PROSPECT_COOKIE_NAME}=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`
    }

    const toSnapshot = (s: SarahSessionState): SarahPublicSnapshot => ({
      sessionToken: s.sessionToken,
      voiceConfigured: broker.isVoiceConfigured(),
      profile: s.profile,
      probes: [...s.probes],
      scorecard: computeQuantumExposureScorecard(s.profile, s.probes),
      lead: s.lead,
      activeQuote: s.lastQuote,
      paymentUrl: s.paymentUrl,
      paymentMode: s.paymentMode,
      escalated: s.escalated,
      transcripts: [...s.transcripts]
    })

    const createFreshSession = (): SarahSessionState => {
      if (sessions.size >= MAX_STORED_SESSIONS) {
        const oldestKey = sessions.keys().next().value
        if (oldestKey) sessions.delete(oldestKey)
      }
      const prospectRef = crypto.randomUUID()
      const sessionToken = signProspectRef(prospectRef)
      const nowIso = new Date().toISOString()
      const state: SarahSessionState = {
        prospectRef,
        sessionToken,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
        profile: INITIAL_EXPOSURE_PROFILE,
        probes: [],
        lead: { name: null, email: null, company: null, role: null, notes: null },
        lastQuote: null,
        paymentUrl: null,
        paymentMode: null,
        escalated: false,
        transcripts: [],
        moments: []
      }
      sessions.set(prospectRef, state)
      return state
    }

    const resolveSessionByToken = (token: string | null): SarahSessionState | null => {
      const prospectRef = verifyToken(token)
      if (!prospectRef) return null
      let existing = sessions.get(prospectRef)
      if (!existing) {
        const nowIso = new Date().toISOString()
        existing = {
          prospectRef,
          sessionToken: signProspectRef(prospectRef),
          createdAtIso: nowIso,
          updatedAtIso: nowIso,
          profile: INITIAL_EXPOSURE_PROFILE,
          probes: [],
          lead: { name: null, email: null, company: null, role: null, notes: null },
          lastQuote: null,
          paymentUrl: null,
          paymentMode: null,
          escalated: false,
          transcripts: [],
          moments: []
        }
        sessions.set(prospectRef, existing)
      }
      return existing
    }

    const renderBrief = (session: SarahSessionState): string => {
      const scorecard = computeQuantumExposureScorecard(session.profile, session.probes)
      return renderQuantumExposureBriefMarkdown({
        generatedAtIso: new Date().toISOString(),
        company: session.lead.company,
        contactName: session.lead.name,
        profile: session.profile,
        probes: session.probes,
        scorecard,
        quote: session.lastQuote
      })
    }

    const runCachedProbe = async (rawDomain: string): Promise<TlsProbeReceipt> => {
      const norm = normalizeAndValidateProbeDomain(rawDomain)
      if (norm.ok) {
        const cached = tlsCache.get(norm.domain)
        if (cached && cached.expiresAtMs > Date.now()) {
          return cached.receipt
        }
      }
      const receipt = await probePublicDomainPqTls(rawDomain, options?.probeOpts)
      if (norm.ok && receipt.reachable) {
        tlsCache.set(norm.domain, { expiresAtMs: Date.now() + TLS_CACHE_TTL_MS, receipt })
      }
      return receipt
    }

    const recordProbeOnSession = (session: SarahSessionState, receipt: TlsProbeReceipt) => {
      session.probes = [receipt, ...session.probes.filter((p) => p.domain !== receipt.domain)].slice(0, 8)
      if (receipt.reachable) {
        session.profile = mergeExposureProfile(session.profile, {
          tlsPosture: receipt.pqReady ? "pq_hybrid_verified" : "classical_only"
        })
      }
    }

    return SarahFunnelService.of({
      getOrCreateSession: ({ cookieToken, routeSessionToken }) => {
        const fromRoute = routeSessionToken ? resolveSessionByToken(routeSessionToken) : null
        if (fromRoute) {
          return {
            session: fromRoute,
            setCookieHeader: buildCookieHeader(fromRoute.sessionToken),
            snapshot: toSnapshot(fromRoute)
          }
        }
        const fromCookie = resolveSessionByToken(cookieToken)
        if (fromCookie) {
          return {
            session: fromCookie,
            setCookieHeader: null,
            snapshot: toSnapshot(fromCookie)
          }
        }
        const fresh = createFreshSession()
        return {
          session: fresh,
          setCookieHeader: buildCookieHeader(fresh.sessionToken),
          snapshot: toSnapshot(fresh)
        }
      },

      resolveSessionByToken,

      probeDomainForSession: (session, rawDomain) =>
        Effect.promise(async () => {
          const probe = await runCachedProbe(rawDomain)
          recordProbeOnSession(session, probe)
          return { probe, snapshot: toSnapshot(session) }
        }),

      executeToolForSession: ({ session, origin, toolName, args }) =>
        Effect.gen(function*() {
          const str = (k: string): string | null =>
            typeof args[k] === "string" && (args[k] as string).trim().length > 0
              ? (args[k] as string).trim()
              : null
          const strArr = (k: string): ReadonlyArray<string> | undefined =>
            Array.isArray(args[k])
              ? (args[k] as Array<unknown>).filter((x): x is string => typeof x === "string")
              : undefined

          switch (toolName) {
            case "update_exposure_profile": {
              const tlsPostureRaw = str("tlsPosture")
              const tlsPosture: SarahTlsPosture | undefined =
                tlsPostureRaw === "pq_hybrid_verified" ||
                tlsPostureRaw === "classical_only" ||
                tlsPostureRaw === "mixed" ||
                tlsPostureRaw === "unknown"
                  ? tlsPostureRaw
                  : undefined
              session.profile = mergeExposureProfile(session.profile, {
                ...(args["industry"] !== undefined ? { industry: str("industry") } : {}),
                ...(typeof args["dataRetentionYears"] === "number"
                  ? { dataRetentionYears: args["dataRetentionYears"] }
                  : {}),
                ...(strArr("cloudAndEdge") ? { cloudAndEdge: strArr("cloudAndEdge")! } : {}),
                ...(tlsPosture ? { tlsPosture } : {}),
                ...(strArr("authAndTokens") ? { authAndTokens: strArr("authAndTokens")! } : {}),
                ...(strArr("databasesAndSchemas")
                  ? { databasesAndSchemas: strArr("databasesAndSchemas")! }
                  : {}),
                ...(strArr("languagesAndRuntimes")
                  ? { languagesAndRuntimes: strArr("languagesAndRuntimes")! }
                  : {}),
                ...(strArr("signedArtifacts") ? { signedArtifacts: strArr("signedArtifacts")! } : {}),
                ...(strArr("atRestAndCustody") ? { atRestAndCustody: strArr("atRestAndCustody")! } : {}),
                ...(strArr("complianceRegimes")
                  ? { complianceRegimes: strArr("complianceRegimes")! }
                  : {}),
                ...(args["notes"] !== undefined ? { notes: str("notes") } : {})
              })
              const snap = toSnapshot(session)
              return {
                ok: true,
                result: {
                  ok: true,
                  overallTier: snap.scorecard.overallTier,
                  completenessPct: snap.scorecard.completenessPct,
                  recommendedOfferId: snap.scorecard.recommendedOfferId,
                  triggeredTraps: snap.scorecard.triggeredBreakageTraps.map((t) => t.title)
                },
                snapshot: snap
              }
            }

            case "probe_domain_pq_tls": {
              const domain = str("domain") ?? ""
              const probe = yield* Effect.promise(() => runCachedProbe(domain))
              recordProbeOnSession(session, probe)
              const snap = toSnapshot(session)
              return {
                ok: probe.reachable,
                result: {
                  ok: probe.reachable,
                  domain: probe.domain,
                  pqReady: probe.pqReady,
                  tlsVersion: probe.tlsVersion,
                  negotiatedGroup: probe.negotiatedGroup,
                  cipherSuite: probe.cipherSuite,
                  latencyMs: probe.latencyMs,
                  summary: probe.summary,
                  error: probe.error
                },
                snapshot: snap
              }
            }

            case "lookup_pqc_reference": {
              const query = str("query") ?? ""
              const facts = lookupPqcKnowledge(query)
              return {
                ok: true,
                result: {
                  ok: true,
                  facts: facts.map((f) => ({
                    id: f.id,
                    title: f.title,
                    summary: f.summary,
                    keyPoints: f.keyPoints,
                    citations: f.citations
                  }))
                },
                snapshot: toSnapshot(session)
              }
            }

            case "deal_rules_evaluate": {
              const rawOfferId = str("offerId") ?? "pqc-readiness-cbom"
              const isValidOffer = SARAH_SERVICE_CATALOG.some((o) => o.id === rawOfferId)
              const offerId = (isValidOffer ? rawOfferId : "pqc-full-migration") as SarahOfferId
              const rawBundles = (strArr("bundleOfferIds") ?? []).filter((b): b is SarahOfferId =>
                SARAH_SERVICE_CATALOG.some((o) => o.id === b)
              )
              const quote = evaluateSarahDealRules({
                offerId,
                ...(rawBundles.length > 0 ? { bundleOfferIds: [...rawBundles] } : {}),
                applyAuditCredit14d: Boolean(args["applyAuditCredit14d"]),
                customScopeRequested: !isValidOffer || Boolean(args["customScopeRequested"])
              })
              session.lastQuote = quote
              return {
                ok: true,
                result: { ok: true, ...quote },
                snapshot: toSnapshot(session)
              }
            }

            case "save_lead": {
              session.lead = {
                name: str("name") ?? session.lead.name,
                email: str("email") ?? session.lead.email,
                company: str("company") ?? session.lead.company,
                role: str("role") ?? session.lead.role,
                notes: str("notes") ?? session.lead.notes
              }
              const notify = yield* broker.sendLeadOrBriefNotification({
                kind: "lead_saved",
                prospectRef: session.prospectRef,
                name: session.lead.name,
                email: session.lead.email,
                company: session.lead.company,
                summary: session.lead.notes ?? "Lead captured on /sarah",
                briefMarkdown: renderBrief(session)
              })
              return {
                ok: true,
                result: {
                  ok: true,
                  mode: notify.mode,
                  saved: session.lead
                },
                snapshot: toSnapshot(session)
              }
            }

            case "send_exposure_brief": {
              const nextEmail = str("email") ?? session.lead.email
              const nextCompany = str("company") ?? session.lead.company
              const nextName = str("name") ?? session.lead.name
              session.lead = {
                ...session.lead,
                name: nextName,
                email: nextEmail,
                company: nextCompany
              }
              if (!nextEmail || !nextEmail.includes("@")) {
                return {
                  ok: false,
                  result: {
                    ok: false,
                    error: "Ask for a valid work email first before emailing the brief (the visitor can also click Download Brief (.md) anytime)."
                  },
                  snapshot: toSnapshot(session)
                }
              }
              const briefMd = renderBrief(session)
              const notify = yield* broker.sendLeadOrBriefNotification({
                kind: "brief_requested",
                prospectRef: session.prospectRef,
                name: session.lead.name,
                email: nextEmail,
                company: nextCompany,
                summary: `Quantum Exposure Brief requested by ${nextEmail}`,
                briefMarkdown: briefMd
              })
              return {
                ok: true,
                result: {
                  ok: true,
                  mode: notify.mode,
                  emailedVisitor: notify.emailedVisitor,
                  downloadUrl: `/api/public/sarah/brief/${encodeURIComponent(session.sessionToken)}`
                },
                snapshot: toSnapshot(session)
              }
            }

            case "create_payment_link": {
              if (!session.lead.name || !session.lead.email || !session.lead.email.includes("@")) {
                return {
                  ok: false,
                  result: {
                    ok: false,
                    error: "Capture and save the buyer's name and work email (save_lead) before creating a checkout link."
                  },
                  snapshot: toSnapshot(session)
                }
              }
              const requestedQuoteRef = str("quoteRef")
              const requestedOfferId = (str("offerId") ??
                session.lastQuote?.offerId ??
                "pqc-readiness-cbom") as SarahOfferId
              const quote =
                session.lastQuote && (!requestedQuoteRef || session.lastQuote.quoteRef === requestedQuoteRef)
                  ? session.lastQuote
                  : evaluateSarahDealRules({ offerId: requestedOfferId })
              session.lastQuote = quote
              if (quote.status !== "approved") {
                return {
                  ok: false,
                  result: {
                    ok: false,
                    error:
                      quote.escalationReason ??
                      "Quote exceeds self-close authority — call escalate_to_founder instead."
                  },
                  snapshot: toSnapshot(session)
                }
              }
              const link = yield* broker.createPaymentLink({
                prospectRef: session.prospectRef,
                sessionToken: session.sessionToken,
                origin,
                quote,
                name: session.lead.name,
                email: session.lead.email,
                company: session.lead.company
              })
              if (!link.ok) {
                return {
                  ok: false,
                  result: { ok: false, error: link.error },
                  snapshot: toSnapshot(session)
                }
              }
              session.paymentUrl = link.url
              session.paymentMode = link.mode
              yield* broker.sendLeadOrBriefNotification({
                kind: "payment_link",
                prospectRef: session.prospectRef,
                name: session.lead.name,
                email: session.lead.email,
                company: session.lead.company,
                summary: `Created ${link.mode} USD checkout link (${quote.quoteRef}) for ${quote.offerTitle}`,
                briefMarkdown: renderBrief(session)
              })
              return {
                ok: true,
                result: {
                  ok: true,
                  mode: link.mode,
                  paymentUrl: link.url,
                  currency: "USD",
                  amountUsd: quote.amountUsd,
                  quoteRef: quote.quoteRef
                },
                snapshot: toSnapshot(session)
              }
            }

            case "escalate_to_founder": {
              const reason = str("reason") ?? "Enterprise / >$10k scope"
              const summary = str("summary") ?? "Escalated from /sarah conversation"
              session.escalated = true
              const notify = yield* broker.sendLeadOrBriefNotification({
                kind: "founder_escalation",
                prospectRef: session.prospectRef,
                name: session.lead.name,
                email: session.lead.email,
                company: session.lead.company,
                summary: `Reason: ${reason}\nSummary: ${summary}`,
                briefMarkdown: renderBrief(session)
              })
              return {
                ok: true,
                result: {
                  ok: true,
                  mode: notify.mode,
                  notifiedFounder: notify.notifiedFounder,
                  founderContact: "chris@openagents.com"
                },
                snapshot: toSnapshot(session)
              }
            }

            case "log_moment": {
              session.moments.push({
                kind: str("kind") ?? "question",
                detail: str("detail") ?? "",
                atIso: new Date().toISOString()
              })
              return {
                ok: true,
                result: { ok: true, recorded: true },
                snapshot: toSnapshot(session)
              }
            }

            default:
              return {
                ok: false,
                result: { ok: false, error: `Unknown Sarah tool: ${toolName}` },
                snapshot: toSnapshot(session)
              }
          }
        }),

      handleTextTurn: ({ session, message }) =>
        Effect.gen(function*() {
          const trimmed = message.trim().slice(0, 4_000)
          const isFirstAssistantTurn = !session.transcripts.some((t) => t.role === "assistant")
          session.transcripts.push({
            role: "user",
            text: trimmed,
            atIso: new Date().toISOString()
          })

          const { patch, candidateDomain } = extractHeuristicStackPatch(trimmed)
          session.profile = mergeExposureProfile(session.profile, patch)

          let latestProbe: TlsProbeReceipt | null = null
          if (candidateDomain) {
            latestProbe = yield* Effect.promise(() => runCachedProbe(candidateDomain))
            recordProbeOnSession(session, latestProbe)
          }

          const scorecard = computeQuantumExposureScorecard(session.profile, session.probes)
          let replyText: string | null = null
          let mode: "live" | "deterministic" = "deterministic"

          if (broker.generateTextReply) {
            const hostedReply = yield* broker.generateTextReply({
              prospectRef: session.prospectRef,
              message: trimmed,
              history: session.transcripts,
              profile: session.profile,
              probes: session.probes,
              scorecard
            })
            if (hostedReply && hostedReply.reply.trim().length > 0) {
              replyText = hostedReply.reply.trim()
              mode = hostedReply.mode
            }
          }

          if (!replyText) {
            replyText = buildCalibratedDeterministicReply({
              isFirstAssistantTurn,
              message: trimmed,
              scorecard,
              latestProbe
            })
          }

          session.transcripts.push({
            role: "assistant",
            text: replyText,
            atIso: new Date().toISOString()
          })

          return {
            reply: replyText,
            mode,
            snapshot: toSnapshot(session)
          }
        }),

      renderSessionBriefMarkdown: renderBrief
    })
  }

  static readonly layerLive = Layer.effect(
    SarahFunnelService,
    Effect.gen(function*() {
      const broker = yield* SarahHostedBroker
      return SarahFunnelService.make(broker)
    })
  )
}
