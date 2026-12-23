/**
 * Stateless Blind TLS SNI Passthrough Edge Control Plane (`#15035`):
 * - Zero-dep ASN.1 DER PKCS-10 CSR parser & self-signature verifier confining SANs strictly
 *   to `<routeId>.<baseDomain>` + `*.<routeId>.<baseDomain>` (`0` private keys on server!).
 * - RFC 8555 ACME v2 `dns-01` wildcard CSR signer (`ES256` IEEE P1363 JWS + RFC 7638 thumbprint).
 * - Grey-cloud (`proxied: false`) `*.<routeId>.<baseDomain>` DNS `A`-record manager with
 *   automatic TTL/idle DNS cleanup so 2-level `<subId>.<routeId>.<baseDomain>` resolves
 *   without DNS zone bloat.
 * - Stateless HMAC route capability (`pst1.<routeId>.<mac>`) + claimed-route anti-hijack guard.
 *
 * Zero hardcoded cloud domain literals; all domains and credentials come from explicit options.
 */
import crypto from "node:crypto"
import { Resolver } from "node:dns/promises"
import fs from "node:fs"
import type http from "node:http"
import path from "node:path"
import {
  generateTunnelKeyAndCsr,
  isValidTunnelId,
  startBlindTlsRelay,
  type StartedBlindTlsRelay
} from "./blindTlsTunnel.ts"

const ROUTE_CAPABILITY_LABEL = "psionic-tunnel-route-v1"
const EDGE_ROUTE_ID_RE = /^[a-z0-9]{6,32}$/
const OID_EXTENSION_REQUEST = Buffer.from([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x0e])
const OID_SUBJECT_ALT_NAME = Buffer.from([0x55, 0x1d, 0x11])
const OID_COMMON_NAME = Buffer.from([0x55, 0x04, 0x03])

interface DerElement {
  readonly tag: number
  readonly headerBytes: number
  readonly content: Buffer
  readonly raw: Buffer
  readonly nextOffset: number
}

function readDerElement(buf: Buffer, offset: number): DerElement {
  if (offset >= buf.byteLength) {
    throw new Error("Unexpected EOF reading ASN.1 DER tag")
  }
  const tag = buf[offset]!
  if (offset + 1 >= buf.byteLength) {
    throw new Error("Unexpected EOF reading ASN.1 DER length")
  }
  const lenByte = buf[offset + 1]!
  let contentLen = 0
  let headerBytes = 2
  if ((lenByte & 0x80) === 0) {
    contentLen = lenByte
  } else {
    const numOctets = lenByte & 0x7f
    if (numOctets === 0 || numOctets > 4 || offset + 2 + numOctets > buf.byteLength) {
      throw new Error("Invalid ASN.1 DER multi-byte length")
    }
    for (let i = 0; i < numOctets; i += 1) {
      contentLen = (contentLen << 8) | buf[offset + 2 + i]!
    }
    headerBytes = 2 + numOctets
  }
  const end = offset + headerBytes + contentLen
  if (end > buf.byteLength) {
    throw new Error("ASN.1 DER element exceeds buffer bounds")
  }
  return {
    tag,
    headerBytes,
    content: buf.subarray(offset + headerBytes, end),
    raw: buf.subarray(offset, end),
    nextOffset: end
  }
}

function readDerChildren(buf: Buffer): ReadonlyArray<DerElement> {
  const items: Array<DerElement> = []
  let off = 0
  while (off < buf.byteLength) {
    const elem = readDerElement(buf, off)
    items.push(elem)
    off = elem.nextOffset
  }
  return items
}

function decodePemToDer(pem: string, expectedLabel: string): Buffer {
  const header = `-----BEGIN ${expectedLabel}-----`
  const footer = `-----END ${expectedLabel}-----`
  const start = pem.indexOf(header)
  const end = pem.indexOf(footer)
  if (start < 0 || end <= start) {
    throw new Error(`Missing PEM ${expectedLabel} boundaries`)
  }
  const b64 = pem.slice(start + header.length, end).replace(/\s+/g, "")
  if (!b64 || !/^[A-Za-z0-9+/=]+$/.test(b64)) {
    throw new Error(`Malformed base64 body in ${expectedLabel}`)
  }
  return Buffer.from(b64, "base64")
}

export interface VerifiedTunnelCsr {
  readonly csrDer: Buffer
  readonly spkiDer: Buffer
  readonly spkiSha256Hex: string
  readonly commonName: string | undefined
  readonly dnsNames: ReadonlyArray<string>
}

/**
 * Verifies a PKCS-10 CSR DER/PEM self-signature using `node:crypto` and enforces that
 * its SubjectAltName `dNSName` list strictly equals `[<routeId>.<baseDomain>, *.<routeId>.<baseDomain>]`.
 */
export function parseAndVerifyTunnelCsrPem(options: {
  readonly csrPem: string
  readonly expectedTunnelId: string
  readonly expectedBaseDomain: string
}): VerifiedTunnelCsr {
  const tunnelId = options.expectedTunnelId.trim().toLowerCase()
  const baseDomain = options.expectedBaseDomain.trim().toLowerCase()
  if (!isValidTunnelId(tunnelId) || !/^[a-z0-9.-]+$/.test(baseDomain)) {
    throw new Error("Invalid tunnelId or baseDomain")
  }
  const csrDer = decodePemToDer(options.csrPem, "CERTIFICATE REQUEST")
  if (csrDer.byteLength > 16_384) {
    throw new Error("CSR exceeds maximum 16 KiB size")
  }
  const outer = readDerElement(csrDer, 0)
  if (outer.tag !== 0x30 || outer.nextOffset !== csrDer.byteLength) {
    throw new Error("Invalid outer PKCS-10 SEQUENCE")
  }
  const outerKids = readDerChildren(outer.content)
  if (outerKids.length !== 3) {
    throw new Error("PKCS-10 CertificationRequest must have 3 fields")
  }
  const [certReqInfo, _sigAlg, sigBitStr] = outerKids as [DerElement, DerElement, DerElement]
  if (certReqInfo.tag !== 0x30 || sigBitStr.tag !== 0x03 || sigBitStr.content.byteLength < 2) {
    throw new Error("Malformed CertificationRequestInfo or signature BIT STRING")
  }
  if (sigBitStr.content[0] !== 0x00) {
    throw new Error("Unsupported non-octet-aligned CSR signature")
  }

  const infoKids = readDerChildren(certReqInfo.content)
  if (infoKids.length < 3) {
    throw new Error("Incomplete CertificationRequestInfo")
  }
  const subjectSeq = infoKids[1]!
  const spkiElem = infoKids[2]!
  const pubKey = crypto.createPublicKey({ key: spkiElem.raw, format: "der", type: "spki" })
  if (pubKey.asymmetricKeyType !== "ec") {
    throw new Error(`Unsupported CSR public key type '${pubKey.asymmetricKeyType ?? "unknown"}' (expected EC P-256)`)
  }
  const sigBytes = sigBitStr.content.subarray(1)
  if (!crypto.verify("sha256", certReqInfo.raw, pubKey, sigBytes)) {
    throw new Error("CSR self-signature verification failed")
  }

  let commonName: string | undefined
  for (const rdn of readDerChildren(subjectSeq.content)) {
    if (rdn.tag !== 0x31) continue
    for (const atv of readDerChildren(rdn.content)) {
      if (atv.tag !== 0x30) continue
      const atvKids = readDerChildren(atv.content)
      if (
        atvKids.length === 2 &&
        atvKids[0]!.tag === 0x06 &&
        atvKids[0]!.content.equals(OID_COMMON_NAME)
      ) {
        commonName = atvKids[1]!.content.toString("utf8").trim().toLowerCase()
      }
    }
  }

  const dnsNames: Array<string> = []
  for (let idx = 3; idx < infoKids.length; idx += 1) {
    const attrCtx = infoKids[idx]!
    if (attrCtx.tag !== 0xa0) continue
    for (const attrSeq of readDerChildren(attrCtx.content)) {
      if (attrSeq.tag !== 0x30) continue
      const attrKids = readDerChildren(attrSeq.content)
      if (
        attrKids.length !== 2 ||
        attrKids[0]!.tag !== 0x06 ||
        !attrKids[0]!.content.equals(OID_EXTENSION_REQUEST) ||
        attrKids[1]!.tag !== 0x31
      ) {
        continue
      }
      for (const extListSeq of readDerChildren(attrKids[1]!.content)) {
        if (extListSeq.tag !== 0x30) continue
        for (const extSeq of readDerChildren(extListSeq.content)) {
          if (extSeq.tag !== 0x30) continue
          const extKids = readDerChildren(extSeq.content)
          if (extKids.length < 2 || extKids[0]!.tag !== 0x06) continue
          if (!extKids[0]!.content.equals(OID_SUBJECT_ALT_NAME)) continue
          const octetElem = extKids[extKids.length - 1]!
          if (octetElem.tag !== 0x04) {
            throw new Error("Malformed SubjectAltName OCTET STRING")
          }
          const sanSeq = readDerElement(octetElem.content, 0)
          if (sanSeq.tag !== 0x30) {
            throw new Error("Malformed GeneralNames SEQUENCE")
          }
          for (const gn of readDerChildren(sanSeq.content)) {
            if (gn.tag !== 0x82) {
              throw new Error(`Forbidden non-dNSName SAN entry (tag 0x${gn.tag.toString(16)})`)
            }
            dnsNames.push(gn.content.toString("ascii").trim().toLowerCase())
          }
        }
      }
    }
  }

  const expectedApex = `${tunnelId}.${baseDomain}`
  const expectedWildcard = `*.${expectedApex}`
  if (commonName && commonName !== expectedApex && commonName !== expectedWildcard) {
    throw new Error(`CSR Subject CN '${commonName}' does not match '${expectedApex}'`)
  }
  const uniqueSans = [...new Set(dnsNames)].sort()
  const expectedSans = [expectedApex, expectedWildcard].sort()
  if (
    uniqueSans.length !== expectedSans.length ||
    uniqueSans[0] !== expectedSans[0] ||
    uniqueSans[1] !== expectedSans[1]
  ) {
    throw new Error(
      `CSR SANs [${uniqueSans.join(", ")}] must match [${expectedSans.join(", ")}]`
    )
  }

  return {
    csrDer,
    spkiDer: Buffer.from(spkiElem.raw),
    spkiSha256Hex: crypto.createHash("sha256").update(spkiElem.raw).digest("hex"),
    commonName,
    dnsNames: uniqueSans
  }
}

export function issueTunnelRouteCapability(options: {
  readonly relayHmacSecret: string
  readonly tunnelId: string
}): string {
  const id = options.tunnelId.trim().toLowerCase()
  if (!EDGE_ROUTE_ID_RE.test(id)) {
    throw new Error(`Invalid tunnelId '${options.tunnelId}'`)
  }
  const key = crypto
    .createHmac("sha256", Buffer.from(options.relayHmacSecret, "utf8"))
    .update(ROUTE_CAPABILITY_LABEL, "utf8")
    .digest()
  const mac = crypto.createHmac("sha256", key).update(id, "utf8").digest("base64url")
  return `pst1.${id}.${mac}`
}

export function verifyTunnelRouteCapability(options: {
  readonly tokenOrHeader: string | undefined
  readonly relayHmacSecret: string
  readonly expectedTunnelId: string
}): boolean {
  if (!options.tokenOrHeader) return false
  const raw = options.tokenOrHeader.trim()
  const token = raw.toLowerCase().startsWith("bearer ") ? raw.slice(7).trim() : raw
  if (!token.startsWith("pst1.")) return false
  const parts = token.split(".")
  if (parts.length !== 3) return false
  const [, id, providedMac] = parts as [string, string, string]
  if (id !== options.expectedTunnelId.trim().toLowerCase() || !providedMac) return false
  const expectedToken = issueTunnelRouteCapability({
    relayHmacSecret: options.relayHmacSecret,
    tunnelId: id
  })
  const expectedMac = expectedToken.split(".")[2] ?? ""
  const a = crypto.createHash("sha256").update(providedMac, "utf8").digest()
  const b = crypto.createHash("sha256").update(expectedMac, "utf8").digest()
  return crypto.timingSafeEqual(a, b)
}

export function extractRouteIdFromBridgeHost(
  routeHost: string,
  baseDomain: string
): { readonly subId: string; readonly routeId: string } | undefined {
  const hostLower = routeHost.trim().toLowerCase()
  const suffix = `.${baseDomain.trim().toLowerCase()}`
  if (!hostLower.endsWith(suffix)) return undefined
  const prefix = hostLower.slice(0, hostLower.length - suffix.length)
  const labels = prefix.split(".")
  if (labels.length !== 2) return undefined
  const [subId, routeId] = labels as [string, string]
  if (!/^[a-z0-9-]{4,63}$/.test(subId) || !EDGE_ROUTE_ID_RE.test(routeId)) {
    return undefined
  }
  return { subId, routeId }
}

export interface ManagedRouteDnsRecord {
  readonly id: string
  readonly name: string
  readonly routeId: string
  readonly modifiedAtMs: number
}

export interface BlindTlsDnsProvider {
  createTxtRecord(fqdn: string, value: string): Promise<string>
  deleteRecord(recordId: string): Promise<void>
  upsertWildcardRouteARecord(wildcardFqdn: string, ipv4: string, routeId: string): Promise<string>
  listManagedRouteARecords(baseDomain: string): Promise<ReadonlyArray<ManagedRouteDnsRecord>>
}

const ROUTE_DNS_COMMENT_PREFIX = "psionic-tunnel-route:"

export function createCloudflareBlindTlsDnsProvider(options: {
  readonly apiToken: string
  readonly zoneName: string
  readonly zoneId?: string | undefined
  readonly ttlSeconds?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): BlindTlsDnsProvider {
  const fetchFn = options.fetchImpl ?? fetch
  const ttl = Math.max(60, options.ttlSeconds ?? 120)
  let cachedZoneId = options.zoneId?.trim() || undefined

  const cfRequest = async <T>(
    method: string,
    apiPath: string,
    body?: Record<string, unknown>
  ): Promise<T> => {
    const resp = await fetchFn(`https://api.cloudflare.com/client/v4${apiPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${options.apiToken}`,
        "Content-Type": "application/json"
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    })
    const json = (await resp.json()) as {
      readonly success?: boolean
      readonly result?: T
      readonly errors?: ReadonlyArray<{ readonly message?: string }>
    }
    if (!resp.ok || json.success === false || json.result === undefined) {
      const detail = json.errors?.map((e) => e.message).filter(Boolean).join("; ") ?? `HTTP ${resp.status}`
      throw new Error(`Cloudflare DNS API ${method} ${apiPath} failed: ${detail}`)
    }
    return json.result
  }

  const resolveZoneId = async (): Promise<string> => {
    if (cachedZoneId) return cachedZoneId
    const zones = await cfRequest<ReadonlyArray<{ readonly id: string; readonly name: string }>>(
      "GET",
      `/zones?name=${encodeURIComponent(options.zoneName)}`
    )
    const first = zones[0]
    if (!first?.id) {
      throw new Error(`Cloudflare zone not found for '${options.zoneName}'`)
    }
    cachedZoneId = first.id
    return first.id
  }

  return {
    async createTxtRecord(fqdn, value) {
      const zoneId = await resolveZoneId()
      const created = await cfRequest<{ readonly id: string }>(
        "POST",
        `/zones/${zoneId}/dns_records`,
        {
          type: "TXT",
          name: fqdn,
          content: value,
          ttl: 60,
          comment: "psionic-acme-dns01"
        }
      )
      return created.id
    },

    async deleteRecord(recordId) {
      const zoneId = await resolveZoneId()
      await fetchFn(`https://api.cloudflare.com/client/v4/zones/${zoneId}/dns_records/${recordId}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${options.apiToken}`,
          "Content-Type": "application/json"
        }
      }).catch(() => undefined)
    },

    async upsertWildcardRouteARecord(wildcardFqdn, ipv4, routeId) {
      const zoneId = await resolveZoneId()
      const normalizedName = wildcardFqdn.trim().toLowerCase()
      const comment = `${ROUTE_DNS_COMMENT_PREFIX}${routeId}`
      const existing = await cfRequest<
        ReadonlyArray<{
          readonly id: string
          readonly content: string
          readonly proxied?: boolean
        }>
      >(
        "GET",
        `/zones/${zoneId}/dns_records?type=A&name=${encodeURIComponent(normalizedName)}`
      )
      const first = existing[0]
      if (first) {
        if (first.content === ipv4 && first.proxied === false) {
          return first.id
        }
        const updated = await cfRequest<{ readonly id: string }>(
          "PUT",
          `/zones/${zoneId}/dns_records/${first.id}`,
          {
            type: "A",
            name: normalizedName,
            content: ipv4,
            ttl,
            proxied: false,
            comment
          }
        )
        return updated.id
      }
      const created = await cfRequest<{ readonly id: string }>(
        "POST",
        `/zones/${zoneId}/dns_records`,
        {
          type: "A",
          name: normalizedName,
          content: ipv4,
          ttl,
          proxied: false,
          comment
        }
      )
      return created.id
    },

    async listManagedRouteARecords(baseDomain) {
      const zoneId = await resolveZoneId()
      const records = await cfRequest<
        ReadonlyArray<{
          readonly id: string
          readonly name: string
          readonly comment?: string | null
          readonly modified_on?: string
          readonly created_on?: string
        }>
      >(
        "GET",
        `/zones/${zoneId}/dns_records?type=A&per_page=100&search=${encodeURIComponent(baseDomain)}`
      )
      const out: Array<ManagedRouteDnsRecord> = []
      const suffix = `.${baseDomain.trim().toLowerCase()}`
      for (const rec of records) {
        const comment = rec.comment ?? ""
        if (!comment.startsWith(ROUTE_DNS_COMMENT_PREFIX)) continue
        const routeId = comment.slice(ROUTE_DNS_COMMENT_PREFIX.length).trim().toLowerCase()
        if (!rec.name.toLowerCase().endsWith(suffix) || !EDGE_ROUTE_ID_RE.test(routeId)) continue
        const ts = Date.parse(rec.modified_on ?? rec.created_on ?? "")
        out.push({
          id: rec.id,
          name: rec.name.toLowerCase(),
          routeId,
          modifiedAtMs: Number.isFinite(ts) ? ts : 0
        })
      }
      return out
    }
  }
}

interface PersistedAcmeAccount {
  readonly privateKeyPem: string
  readonly accountUrl: string
}

interface AcmeDirectory {
  readonly newNonce: string
  readonly newAccount: string
  readonly newOrder: string
}

function writeAtomicFile0600(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
  fs.writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 })
  try {
    fs.chmodSync(tmp, 0o600)
  } catch {
    // Ignore on non-POSIX
  }
  fs.renameSync(tmp, filePath)
}

async function defaultWaitForDnsTxtPropagation(
  fqdn: string,
  expectedValues: ReadonlyArray<string>,
  timeoutMs: number
): Promise<void> {
  const resolver = new Resolver()
  resolver.setServers(["1.1.1.1", "8.8.8.8"])
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const records = await resolver.resolveTxt(fqdn)
      const flattened = new Set(records.map((chunks) => chunks.join("")))
      if (expectedValues.every((v) => flattened.has(v))) {
        await new Promise<void>((r) => setTimeout(r, 1_500))
        return
      }
    } catch {
      // NXDOMAIN / transient before propagation
    }
    await new Promise<void>((r) => setTimeout(r, 1_500))
  }
}

export class AcmeDns01Signer {
  private readonly directoryUrl: string
  private readonly dnsProvider: BlindTlsDnsProvider
  private readonly accountFilePath: string | undefined
  private readonly contactEmail: string | undefined
  private readonly fetchFn: typeof fetch
  private readonly waitForTxt: (
    fqdn: string,
    expectedValues: ReadonlyArray<string>,
    timeoutMs: number
  ) => Promise<void>
  private readonly pollIntervalMs: number
  private readonly dnsTimeoutMs: number
  private directoryCache: AcmeDirectory | undefined
  private accountState:
    | {
        readonly privateKey: crypto.KeyObject
        readonly publicJwk: { kty: "EC"; crv: "P-256"; x: string; y: string }
        readonly thumbprint: string
        accountUrl: string | undefined
      }
    | undefined
  private noncePool: Array<string> = []

  constructor(options: {
    readonly directoryUrl: string
    readonly dnsProvider: BlindTlsDnsProvider
    readonly accountFilePath?: string | undefined
    readonly contactEmail?: string | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly waitForTxtPropagation?:
      | ((fqdn: string, expectedValues: ReadonlyArray<string>, timeoutMs: number) => Promise<void>)
      | undefined
    readonly pollIntervalMs?: number | undefined
    readonly dnsTimeoutMs?: number | undefined
  }) {
    this.directoryUrl = options.directoryUrl
    this.dnsProvider = options.dnsProvider
    this.accountFilePath = options.accountFilePath
    this.contactEmail = options.contactEmail
    this.fetchFn = options.fetchImpl ?? fetch
    this.waitForTxt = options.waitForTxtPropagation ?? defaultWaitForDnsTxtPropagation
    this.pollIntervalMs = Math.max(50, options.pollIntervalMs ?? 2_000)
    this.dnsTimeoutMs = Math.max(200, options.dnsTimeoutMs ?? 45_000)
  }

  private async getDirectory(): Promise<AcmeDirectory> {
    if (this.directoryCache) return this.directoryCache
    const resp = await this.fetchFn(this.directoryUrl, {
      headers: { Accept: "application/json" }
    })
    if (!resp.ok) {
      throw new Error(`ACME directory fetch failed: HTTP ${resp.status}`)
    }
    const dir = (await resp.json()) as AcmeDirectory
    this.directoryCache = dir
    return dir
  }

  private async nextNonce(): Promise<string> {
    const cached = this.noncePool.pop()
    if (cached) return cached
    const dir = await this.getDirectory()
    const resp = await this.fetchFn(dir.newNonce, { method: "HEAD" })
    const nonce = resp.headers.get("replay-nonce")
    if (!nonce) {
      throw new Error("ACME server did not return Replay-Nonce header")
    }
    return nonce
  }

  private loadOrCreateKeyMaterial() {
    if (this.accountState) return this.accountState
    let privateKey: crypto.KeyObject | undefined
    let accountUrl: string | undefined
    if (this.accountFilePath && fs.existsSync(this.accountFilePath)) {
      try {
        const parsed = JSON.parse(
          fs.readFileSync(this.accountFilePath, "utf8")
        ) as Partial<PersistedAcmeAccount>
        if (typeof parsed.privateKeyPem === "string") {
          privateKey = crypto.createPrivateKey(parsed.privateKeyPem)
          accountUrl = typeof parsed.accountUrl === "string" ? parsed.accountUrl : undefined
        }
      } catch {
        privateKey = undefined
      }
    }
    if (!privateKey) {
      const generated = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      privateKey = generated.privateKey
    }
    const pubKey = crypto.createPublicKey(privateKey)
    const exported = pubKey.export({ format: "jwk" }) as { x?: string; y?: string }
    if (!exported.x || !exported.y) {
      throw new Error("Failed to export EC P-256 JWK coordinates")
    }
    const publicJwk = {
      crv: "P-256" as const,
      kty: "EC" as const,
      x: exported.x,
      y: exported.y
    }
    const canonicalJwkJson = JSON.stringify({
      crv: publicJwk.crv,
      kty: publicJwk.kty,
      x: publicJwk.x,
      y: publicJwk.y
    })
    const thumbprint = crypto.createHash("sha256").update(canonicalJwkJson, "utf8").digest("base64url")
    this.accountState = { privateKey, publicJwk, thumbprint, accountUrl }
    return this.accountState
  }

  private async signedPost(
    url: string,
    payload: Record<string, unknown> | null,
    options?: { readonly useJwk?: boolean; readonly accept?: string }
  ): Promise<{ readonly status: number; readonly headers: Headers; readonly text: string }> {
    const acct = this.loadOrCreateKeyMaterial()
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const nonce = await this.nextNonce()
      const protectedObj: Record<string, unknown> = {
        alg: "ES256",
        nonce,
        url,
        ...(options?.useJwk
          ? { jwk: acct.publicJwk }
          : { kid: acct.accountUrl })
      }
      const protectedB64 = Buffer.from(JSON.stringify(protectedObj), "utf8").toString("base64url")
      const payloadB64 =
        payload === null
          ? ""
          : Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")
      const signingInput = Buffer.from(`${protectedB64}.${payloadB64}`, "ascii")
      const sig = crypto.sign("sha256", signingInput, {
        key: acct.privateKey,
        dsaEncoding: "ieee-p1363"
      })
      const resp = await this.fetchFn(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/jose+json",
          Accept: options?.accept ?? "application/json"
        },
        body: JSON.stringify({
          protected: protectedB64,
          payload: payloadB64,
          signature: sig.toString("base64url")
        })
      })
      const replayNonce = resp.headers.get("replay-nonce")
      if (replayNonce) {
        this.noncePool.push(replayNonce)
      }
      const text = await resp.text()
      if (resp.status === 400 && text.includes("badNonce") && attempt < 2) {
        continue
      }
      return { status: resp.status, headers: resp.headers, text }
    }
    throw new Error(`ACME request to ${url} exhausted badNonce retries`)
  }

  private async ensureAccount(): Promise<void> {
    const acct = this.loadOrCreateKeyMaterial()
    if (acct.accountUrl) return
    const dir = await this.getDirectory()
    const res = await this.signedPost(
      dir.newAccount,
      {
        termsOfServiceAgreed: true,
        ...(this.contactEmail ? { contact: [`mailto:${this.contactEmail}`] } : {})
      },
      { useJwk: true }
    )
    if (res.status !== 200 && res.status !== 201) {
      throw new Error(`ACME newAccount failed (${res.status}): ${res.text.slice(0, 240)}`)
    }
    const loc = res.headers.get("location")
    if (!loc) {
      throw new Error("ACME newAccount response missing Location header")
    }
    acct.accountUrl = loc
    if (this.accountFilePath) {
      const pem = acct.privateKey.export({ type: "pkcs8", format: "pem" }).toString()
      writeAtomicFile0600(
        this.accountFilePath,
        `${JSON.stringify({ privateKeyPem: pem, accountUrl: loc }, null, 2)}\n`
      )
    }
  }

  async signCsrDer(options: {
    readonly csrDer: Buffer
    readonly dnsNames: ReadonlyArray<string>
  }): Promise<{ readonly certificatePem: string; readonly expiresAt: string }> {
    await this.ensureAccount()
    const acct = this.loadOrCreateKeyMaterial()
    const dir = await this.getDirectory()

    const orderRes = await this.signedPost(dir.newOrder, {
      identifiers: options.dnsNames.map((value) => ({ type: "dns", value }))
    })
    if (orderRes.status !== 201 && orderRes.status !== 200) {
      throw new Error(`ACME newOrder failed (${orderRes.status}): ${orderRes.text.slice(0, 240)}`)
    }
    const orderUrl = orderRes.headers.get("location")
    const order = JSON.parse(orderRes.text) as {
      readonly status: string
      readonly authorizations: ReadonlyArray<string>
      readonly finalize: string
      readonly certificate?: string
    }

    const createdTxtRecordIds: Array<string> = []
    try {
      const pendingChallenges: Array<{ readonly url: string; readonly fqdn: string; readonly txt: string }> = []
      const expectedByFqdn = new Map<string, Array<string>>()

      for (const authzUrl of order.authorizations) {
        const authzRes = await this.signedPost(authzUrl, null)
        if (authzRes.status !== 200) {
          throw new Error(`ACME authorization fetch failed (${authzRes.status})`)
        }
        const authz = JSON.parse(authzRes.text) as {
          readonly status: string
          readonly identifier: { readonly value: string }
          readonly challenges: ReadonlyArray<{
            readonly type: string
            readonly status: string
            readonly url: string
            readonly token: string
          }>
        }
        if (authz.status === "valid") continue
        const dnsChal = authz.challenges.find((c) => c.type === "dns-01")
        if (!dnsChal) {
          throw new Error(`ACME authorization for ${authz.identifier.value} offered no dns-01 challenge`)
        }
        const cleanDomain = authz.identifier.value.replace(/^\*\./, "").toLowerCase()
        const fqdn = `_acme-challenge.${cleanDomain}`
        const keyAuth = `${dnsChal.token}.${acct.thumbprint}`
        const txtValue = crypto.createHash("sha256").update(keyAuth, "utf8").digest("base64url")
        const recId = await this.dnsProvider.createTxtRecord(fqdn, txtValue)
        createdTxtRecordIds.push(recId)
        pendingChallenges.push({ url: dnsChal.url, fqdn, txt: txtValue })
        const list = expectedByFqdn.get(fqdn) ?? []
        list.push(txtValue)
        expectedByFqdn.set(fqdn, list)
      }

      for (const [fqdn, values] of expectedByFqdn.entries()) {
        await this.waitForTxt(fqdn, values, this.dnsTimeoutMs)
      }

      for (const ch of pendingChallenges) {
        const trig = await this.signedPost(ch.url, {})
        if (trig.status !== 200) {
          throw new Error(`ACME challenge trigger failed (${trig.status}): ${trig.text.slice(0, 200)}`)
        }
      }

      for (const authzUrl of order.authorizations) {
        const deadline = Date.now() + 90_000
        let valid = false
        while (Date.now() < deadline) {
          const poll = await this.signedPost(authzUrl, null)
          const body = JSON.parse(poll.text) as { readonly status: string }
          if (body.status === "valid") {
            valid = true
            break
          }
          if (body.status === "invalid") {
            throw new Error(`ACME DNS-01 validation failed: ${poll.text.slice(0, 280)}`)
          }
          await new Promise<void>((r) => setTimeout(r, this.pollIntervalMs))
        }
        if (!valid) {
          throw new Error("Timed out waiting for ACME authorization to become valid")
        }
      }

      const finRes = await this.signedPost(order.finalize, {
        csr: options.csrDer.toString("base64url")
      })
      if (finRes.status !== 200) {
        throw new Error(`ACME finalize failed (${finRes.status}): ${finRes.text.slice(0, 240)}`)
      }
      let currentOrder = JSON.parse(finRes.text) as {
        readonly status: string
        readonly certificate?: string
      }
      const pollTarget = orderUrl ?? finRes.headers.get("location")
      const certDeadline = Date.now() + 60_000
      while (!currentOrder.certificate && pollTarget && Date.now() < certDeadline) {
        if (currentOrder.status === "invalid") {
          throw new Error("ACME order transitioned to invalid during finalization")
        }
        await new Promise<void>((r) => setTimeout(r, this.pollIntervalMs))
        const polled = await this.signedPost(pollTarget, null)
        currentOrder = JSON.parse(polled.text) as {
          readonly status: string
          readonly certificate?: string
        }
      }
      if (!currentOrder.certificate) {
        throw new Error("ACME order finalized without a certificate download URL")
      }

      const certRes = await this.signedPost(currentOrder.certificate, null, {
        accept: "application/pem-certificate-chain"
      })
      if (certRes.status !== 200 || !certRes.text.includes("BEGIN CERTIFICATE")) {
        throw new Error(`ACME certificate download failed (${certRes.status})`)
      }
      const leaf = new crypto.X509Certificate(certRes.text)
      const expiresAt = new Date(Date.parse(leaf.validTo)).toISOString()
      return {
        certificatePem: `${certRes.text.trim()}\n`,
        expiresAt
      }
    } finally {
      for (const recId of createdTxtRecordIds) {
        await this.dnsProvider.deleteRecord(recId).catch(() => undefined)
      }
    }
  }
}

export async function ensureControlPlaneTlsCert(options: {
  readonly stateDir: string
  readonly hostname: string
  readonly acmeSigner: AcmeDns01Signer
  readonly renewalLeadMs?: number | undefined
}): Promise<{ readonly keyPem: string; readonly certPem: string }> {
  const keyPath = path.join(options.stateDir, "control-plane-key.pem")
  const certPath = path.join(options.stateDir, "control-plane-cert.pem")
  const leadMs = options.renewalLeadMs ?? 14 * 24 * 60 * 60 * 1000
  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    try {
      const keyPem = fs.readFileSync(keyPath, "utf8")
      const certPem = fs.readFileSync(certPath, "utf8")
      const cert = new crypto.X509Certificate(certPem)
      if (
        cert.checkPrivateKey(crypto.createPrivateKey(keyPem)) &&
        Date.parse(cert.validTo) - Date.now() > leadMs
      ) {
        return { keyPem, certPem }
      }
    } catch {
      // Fall through and renew
    }
  }
  const hostLower = options.hostname.trim().toLowerCase()
  const dotIdx = hostLower.indexOf(".")
  if (dotIdx <= 0) {
    throw new Error(`Expected multi-label control plane hostname, got '${options.hostname}'`)
  }
  const firstLabel = hostLower.slice(0, dotIdx).replace(/[^a-z0-9]/g, "0").padEnd(6, "0")
  const generated = generateTunnelKeyAndCsr({
    tunnelId: firstLabel.slice(0, 32),
    baseDomain: hostLower.slice(dotIdx + 1)
  })
  // Build single-SAN CSR for exact control hostname
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const keyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  const spkiDer = Buffer.from(publicKey.export({ type: "spki", format: "der" }))
  const derLen = (n: number): Buffer => {
    if (n < 0x80) return Buffer.from([n])
    const b: Array<number> = []
    let r = n
    while (r > 0) {
      b.unshift(r & 0xff)
      r >>= 8
    }
    return Buffer.from([0x80 | b.length, ...b])
  }
  const derT = (t: number, c: Uint8Array): Buffer =>
    Buffer.concat([Buffer.from([t]), derLen(c.byteLength), Buffer.from(c)])
  const cn = derT(0x30, Buffer.concat([derT(0x06, OID_COMMON_NAME), derT(0x0c, Buffer.from(hostLower, "utf8"))]))
  const subj = derT(0x30, derT(0x31, cn))
  const sanSeq = derT(0x30, derT(0x82, Buffer.from(hostLower, "ascii")))
  const sanExt = derT(0x30, Buffer.concat([derT(0x06, OID_SUBJECT_ALT_NAME), derT(0x04, sanSeq)]))
  const extReq = derT(
    0x30,
    Buffer.concat([derT(0x06, OID_EXTENSION_REQUEST), derT(0x31, derT(0x30, sanExt))])
  )
  const reqInfo = derT(
    0x30,
    Buffer.concat([Buffer.from([0x02, 0x01, 0x00]), subj, spkiDer, derT(0xa0, extReq)])
  )
  const sigDer = crypto.sign("sha256", reqInfo, privateKey)
  const sigAlg = derT(0x30, derT(0x06, Buffer.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])))
  const csrDer = derT(
    0x30,
    Buffer.concat([reqInfo, sigAlg, derT(0x03, Buffer.concat([Buffer.from([0x00]), sigDer]))])
  )
  void generated

  const signed = await options.acmeSigner.signCsrDer({
    csrDer,
    dnsNames: [hostLower]
  })
  writeAtomicFile0600(keyPath, keyPem)
  writeAtomicFile0600(certPath, signed.certificatePem)
  return { keyPem, certPem: signed.certificatePem }
}

export interface StartedBlindTlsEdgeService {
  readonly tlsPort: number
  readonly controlPort: number
  readonly activeRouteCount: () => number
  readonly reapIdleDnsNow: () => Promise<number>
  readonly close: () => Promise<void>
}

export async function startBlindTlsEdgeService(options: {
  readonly baseDomain: string
  readonly relayHmacSecret: string
  readonly acmeSigner: AcmeDns01Signer
  readonly dnsProvider?: BlindTlsDnsProvider | undefined
  readonly edgePublicIpv4?: string | undefined
  readonly stateDir?: string | undefined
  readonly bindHost?: string | undefined
  readonly tlsPort?: number | undefined
  readonly controlPort?: number | undefined
  readonly controlTls?:
    | { readonly keyPem: string; readonly certPem: string }
    | (() => { readonly keyPem: string; readonly certPem: string })
    | undefined
  readonly maxProvisionsPerIpPerHour?: number | undefined
  readonly maxRegistrationsPerIpPerMinute?: number | undefined
  readonly maxStreamsPerRoute?: number | undefined
  readonly streamIdleTimeoutMs?: number | undefined
  readonly idleRouteDnsTtlMs?: number | undefined
  readonly dnsReapIntervalMs?: number | undefined
}): Promise<StartedBlindTlsEdgeService> {
  const baseDomain = options.baseDomain.trim().toLowerCase()
  const maxProvPerHour = Math.max(1, options.maxProvisionsPerIpPerHour ?? 12)
  const idleDnsTtlMs = Math.max(5_000, options.idleRouteDnsTtlMs ?? 30 * 60 * 1000)

  const claimedRoutes = new Set<string>()
  const claimedFilePath = options.stateDir
    ? path.join(path.resolve(options.stateDir), "claimed-routes.json")
    : undefined
  if (claimedFilePath && fs.existsSync(claimedFilePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(claimedFilePath, "utf8")) as unknown
      if (Array.isArray(parsed)) {
        for (const id of parsed) {
          if (typeof id === "string" && EDGE_ROUTE_ID_RE.test(id)) claimedRoutes.add(id)
        }
      }
    } catch {
      // Ignore corrupt cache
    }
  }
  const persistClaimedRoutes = (): void => {
    if (!claimedFilePath) return
    try {
      const list = [...claimedRoutes]
      const bounded = list.length > 50_000 ? list.slice(list.length - 50_000) : list
      writeAtomicFile0600(claimedFilePath, `${JSON.stringify(bounded)}\n`)
    } catch {
      // Best-effort
    }
  }

  const provisionRateBuckets = new Map<string, { count: number; resetAtMs: number }>()
  const allowIpProvision = (ip: string): boolean => {
    const now = Date.now()
    const windowMs = 60 * 60 * 1000
    if (provisionRateBuckets.size > 4096) {
      for (const [k, v] of provisionRateBuckets.entries()) {
        if (v.resetAtMs <= now) provisionRateBuckets.delete(k)
      }
    }
    const cur = provisionRateBuckets.get(ip)
    if (!cur || cur.resetAtMs <= now) {
      provisionRateBuckets.set(ip, { count: 1, resetAtMs: now + windowMs })
      return true
    }
    if (cur.count >= maxProvPerHour) return false
    cur.count += 1
    return true
  }

  const routeDnsState = new Map<
    string,
    {
      recordId?: string | undefined
      activeConnections: number
      lastActiveAtMs: number
    }
  >()

  const ensureRouteWildcardDns = async (routeId: string): Promise<void> => {
    if (!options.dnsProvider || !options.edgePublicIpv4) return
    const existing = routeDnsState.get(routeId)
    if (existing?.recordId) {
      existing.lastActiveAtMs = Date.now()
      return
    }
    const wildcardFqdn = `*.${routeId}.${baseDomain}`
    const recId = await options.dnsProvider.upsertWildcardRouteARecord(
      wildcardFqdn,
      options.edgePublicIpv4,
      routeId
    )
    const cur = routeDnsState.get(routeId)
    if (cur) {
      cur.recordId = recId
      cur.lastActiveAtMs = Date.now()
    } else {
      routeDnsState.set(routeId, {
        recordId: recId,
        activeConnections: 0,
        lastActiveAtMs: Date.now()
      })
    }
  }

  const reapIdleDnsNow = async (): Promise<number> => {
    if (!options.dnsProvider) return 0
    const now = Date.now()
    let deleted = 0

    for (const [routeId, state] of routeDnsState.entries()) {
      if (state.activeConnections > 0) continue
      if (now - state.lastActiveAtMs < idleDnsTtlMs) continue
      if (state.recordId) {
        await options.dnsProvider.deleteRecord(state.recordId).catch(() => undefined)
        deleted += 1
      }
      routeDnsState.delete(routeId)
    }

    try {
      const remoteRecords = await options.dnsProvider.listManagedRouteARecords(baseDomain)
      for (const rec of remoteRecords) {
        const local = routeDnsState.get(rec.routeId)
        if (local && (local.activeConnections > 0 || now - local.lastActiveAtMs < idleDnsTtlMs)) {
          local.recordId = rec.id
          continue
        }
        if (rec.modifiedAtMs > 0 && now - rec.modifiedAtMs < idleDnsTtlMs) {
          continue
        }
        await options.dnsProvider.deleteRecord(rec.id).catch(() => undefined)
        routeDnsState.delete(rec.routeId)
        deleted += 1
      }
    } catch {
      // Best-effort remote zone sweep
    }
    return deleted
  }

  const sendJson = (res: http.ServerResponse, status: number, body: unknown): void => {
    const payload = JSON.stringify(body)
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    })
    res.end(payload)
  }

  let relayRef: StartedBlindTlsRelay | undefined

  const controlHandler = async (
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1")
    if ((url.pathname === "/healthz" || url.pathname === "/api/health") && req.method === "GET") {
      sendJson(res, 200, {
        ok: true,
        service: "psionic-blind-tls-edge",
        baseDomain,
        tlsTerminationOn443: false,
        activeRoutes: relayRef?.activeRouteCount() ?? 0
      })
      return
    }

    if (url.pathname === "/v1/tunnel/provision" && req.method === "POST") {
      const rawIp = req.socket.remoteAddress ?? "unknown"
      const clientIp = rawIp.startsWith("::ffff:") ? rawIp.slice(7) : rawIp
      if (!allowIpProvision(clientIp)) {
        sendJson(res, 429, { error: "Provisioning rate limit exceeded for IP" })
        return
      }

      const chunks: Array<Buffer> = []
      let total = 0
      for await (const chunk of req) {
        const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer)
        total += buf.byteLength
        if (total > 64 * 1024) {
          sendJson(res, 413, { error: "Provision payload too large" })
          return
        }
        chunks.push(buf)
      }

      let body: Record<string, unknown>
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>
      } catch {
        sendJson(res, 400, { error: "Malformed JSON body" })
        return
      }

      const tunnelId =
        typeof body["tunnelId"] === "string" ? body["tunnelId"].trim().toLowerCase() : ""
      const csrPem = typeof body["csrPem"] === "string" ? body["csrPem"] : ""
      if (!EDGE_ROUTE_ID_RE.test(tunnelId) || !csrPem.includes("BEGIN CERTIFICATE REQUEST")) {
        sendJson(res, 400, { error: "Valid tunnelId and PKCS-10 csrPem are required" })
        return
      }

      if (claimedRoutes.has(tunnelId)) {
        const providedAuth =
          (typeof req.headers["authorization"] === "string"
            ? req.headers["authorization"]
            : undefined) ??
          (typeof body["relayToken"] === "string" ? body["relayToken"] : undefined)
        if (
          !verifyTunnelRouteCapability({
            tokenOrHeader: providedAuth,
            relayHmacSecret: options.relayHmacSecret,
            expectedTunnelId: tunnelId
          })
        ) {
          sendJson(res, 401, {
            error: "Existing routeId requires matching relayToken capability to renew"
          })
          return
        }
      }

      let verifiedCsr: VerifiedTunnelCsr
      try {
        verifiedCsr = parseAndVerifyTunnelCsrPem({
          csrPem,
          expectedTunnelId: tunnelId,
          expectedBaseDomain: baseDomain
        })
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : "Invalid CSR"
        })
        return
      }

      try {
        await ensureRouteWildcardDns(tunnelId)
        const signed = await options.acmeSigner.signCsrDer({
          csrDer: verifiedCsr.csrDer,
          dnsNames: verifiedCsr.dnsNames
        })
        claimedRoutes.add(tunnelId)
        persistClaimedRoutes()
        const relayToken = issueTunnelRouteCapability({
          relayHmacSecret: options.relayHmacSecret,
          tunnelId
        })
        sendJson(res, 200, {
          ok: true,
          tunnelId,
          baseDomain,
          certificatePem: signed.certificatePem,
          expiresAt: signed.expiresAt,
          relayToken
        })
      } catch (err) {
        sendJson(res, 502, {
          error: err instanceof Error ? err.message : "ACME DNS-01 signing failed"
        })
      }
      return
    }

    sendJson(res, 404, { error: "Not Found" })
  }

  const relay = await startBlindTlsRelay({
    bindHost: options.bindHost,
    tlsPort: options.tlsPort,
    bridgePort: options.controlPort,
    bridgeTls: options.controlTls,
    controlHandler,
    maxRegistrationsPerIpPerWindow: options.maxRegistrationsPerIpPerMinute ?? 30,
    rateLimitWindowMs: 60_000,
    maxStreamsPerRoute: options.maxStreamsPerRoute ?? 128,
    streamIdleTimeoutMs: options.streamIdleTimeoutMs ?? 120_000,
    authorizeBridgeUpgrade: ({ routeHost, authorizationHeader }) => {
      const parsed = extractRouteIdFromBridgeHost(routeHost, baseDomain)
      if (!parsed) return false
      return verifyTunnelRouteCapability({
        tokenOrHeader: authorizationHeader,
        relayHmacSecret: options.relayHmacSecret,
        expectedTunnelId: parsed.routeId
      })
    },
    onBridgeConnected: async (routeHost) => {
      const parsed = extractRouteIdFromBridgeHost(routeHost, baseDomain)
      if (!parsed) return
      const cur = routeDnsState.get(parsed.routeId)
      if (cur) {
        cur.activeConnections += 1
        cur.lastActiveAtMs = Date.now()
      } else {
        routeDnsState.set(parsed.routeId, {
          activeConnections: 1,
          lastActiveAtMs: Date.now()
        })
      }
      await ensureRouteWildcardDns(parsed.routeId)
    },
    onBridgeDisconnected: (routeHost) => {
      const parsed = extractRouteIdFromBridgeHost(routeHost, baseDomain)
      if (!parsed) return
      const cur = routeDnsState.get(parsed.routeId)
      if (cur) {
        cur.activeConnections = Math.max(0, cur.activeConnections - 1)
        cur.lastActiveAtMs = Date.now()
      }
    }
  })
  relayRef = relay

  const reapIntervalMs = Math.max(1_000, options.dnsReapIntervalMs ?? 5 * 60 * 1000)
  const reapTimer = setInterval(() => {
    void reapIdleDnsNow().catch(() => undefined)
  }, reapIntervalMs)
  reapTimer.unref()

  return {
    tlsPort: relay.tlsPort,
    controlPort: relay.bridgePort,
    activeRouteCount: () => relay.activeRouteCount(),
    reapIdleDnsNow,
    close: async () => {
      clearInterval(reapTimer)
      await relay.close()
    }
  }
}
