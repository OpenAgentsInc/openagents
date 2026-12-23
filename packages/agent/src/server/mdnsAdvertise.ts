/**
 * Zero-Dependency RFC 6762 / RFC 6763 `_psionic._tcp.local.` mDNS/Bonjour Responder & Querier (`#15048`).
 *
 * Advertises active `PairedNetworkGateway` listeners over UDP multicast (`224.0.0.251:5353` IPv4 and
 * `[ff02::fb]:5353` IPv6 via `node:dgram`) with:
 * - Strict zero-secret TXT enforcement (`sid=<serverId>`, `v=<version>`, `name=<sanitizedHostName>` ONLY —
 *   never tokens, master secrets, or pairing codes).
 * - Unsolicited RFC 6762 §8.3 startup announcements (`TTL = 120s`) and clean RFC 6762 §10.1
 *   goodbye packets (`TTL = 0`) on `close()` / `SIGINT` / `SIGTERM`.
 * - Bounds-checked DNS wire parser (RFC 1035 §4.1.4 pointer compression with strict hop cap)
 *   immune to malformed LAN packets and pointer loops.
 */
import { spawn, type ChildProcess } from "node:child_process"
import dgram from "node:dgram"
import os from "node:os"
import { sanitizePairingHostName } from "./pairingAuth.ts"

export const MDNS_MULTICAST_IPV4 = "224.0.0.251" as const
export const MDNS_MULTICAST_IPV6 = "ff02::fb" as const
export const MDNS_PORT = 5353 as const
export const PSIONIC_MDNS_SERVICE_TYPE = "_psionic._tcp.local" as const
export const DNS_SD_META_QUERY = "_services._dns-sd._udp.local" as const
export const DEFAULT_MDNS_TTL_SECONDS = 120 as const

export const DNS_TYPE_A = 1 as const
export const DNS_TYPE_PTR = 12 as const
export const DNS_TYPE_TXT = 16 as const
export const DNS_TYPE_AAAA = 28 as const
export const DNS_TYPE_SRV = 33 as const
export const DNS_TYPE_ANY = 255 as const

const DNS_CLASS_IN = 1
const DNS_CLASS_CACHE_FLUSH_IN = 0x8001
const MAX_DNS_COMPRESSION_HOPS = 16

const FORBIDDEN_TXT_VALUE_PATTERNS: ReadonlyArray<RegExp> = [
  /^pss1\./i,
  /^psf1\./i,
  /^pst1\./i,
  /^sec_[0-9a-f]{16,}/i,
  /bearer\s+/i
]

export interface PsionicMdnsServiceAdvertisement {
  readonly serverId: string
  readonly version?: string | undefined
  readonly hostName?: string | undefined
  readonly port: number
  readonly hostLabel?: string | undefined
  readonly ipv4Addresses?: ReadonlyArray<string> | undefined
  readonly ipv6Addresses?: ReadonlyArray<string> | undefined
  readonly ttlSeconds?: number | undefined
}

export interface DecodedDnsQuestion {
  readonly name: string
  readonly qtype: number
  readonly qclass: number
  readonly unicastResponse: boolean
}

export interface DecodedDnsResourceRecord {
  readonly name: string
  readonly rtype: number
  readonly rclass: number
  readonly cacheFlush: boolean
  readonly ttl: number
  readonly rdata: Buffer
}

export interface DecodedMdnsPacket {
  readonly id: number
  readonly flags: number
  readonly isResponse: boolean
  readonly questions: ReadonlyArray<DecodedDnsQuestion>
  readonly answers: ReadonlyArray<DecodedDnsResourceRecord>
  readonly additionals: ReadonlyArray<DecodedDnsResourceRecord>
}

export interface DiscoveredLanMdnsHost {
  readonly serverId: string
  readonly hostName: string
  readonly version: string
  readonly instanceName: string
  readonly targetHost: string
  readonly host: string
  readonly port: number
  readonly url: string
  readonly txt: Readonly<Record<string, string>>
}

export interface StartedPsionicMdnsResponder {
  readonly instanceFqdn: string
  readonly hostFqdn: string
  readonly boundPort: number
  readonly txtEntries: ReadonlyArray<string>
  readonly sendAnnouncement: (ttlSeconds?: number) => Promise<void>
  readonly close: () => Promise<void>
}

export function resolveMdnsLocalHostnameLabel(rawHostname: string = os.hostname()): string | undefined {
  let candidate = rawHostname.trim().replace(/\.+$/, "")
  if (candidate.toLowerCase().endsWith(".local")) {
    candidate = candidate.slice(0, -".local".length)
  }
  const firstLabel = candidate.split(".")[0]?.trim().toLowerCase() ?? ""
  if (!firstLabel) return undefined
  if (
    firstLabel === "localhost" ||
    firstLabel === "broadcasthost" ||
    /^\d+$/.test(firstLabel) ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(firstLabel)
  ) {
    return undefined
  }
  return firstLabel
}

export function discoverLanInterfaceAddresses(): {
  readonly ipv4: ReadonlyArray<string>
  readonly ipv6: ReadonlyArray<string>
} {
  const ifaces = os.networkInterfaces()
  const ipv4: Array<string> = []
  const ipv6: Array<string> = []
  const seenV4 = new Set<string>()
  const seenV6 = new Set<string>()

  for (const entries of Object.values(ifaces)) {
    if (!entries) continue
    for (const addr of entries) {
      if (addr.internal) continue
      if (addr.family === "IPv4") {
        if (addr.address.startsWith("169.254.") || addr.address.startsWith("100.")) continue
        if (!seenV4.has(addr.address)) {
          seenV4.add(addr.address)
          ipv4.push(addr.address)
        }
      } else if (addr.family === "IPv6") {
        const cleanV6 = addr.address.split("%")[0]?.trim() ?? ""
        if (!cleanV6 || cleanV6 === "::1") continue
        if (!seenV6.has(cleanV6)) {
          seenV6.add(cleanV6)
          ipv6.push(cleanV6)
        }
      }
    }
  }
  return { ipv4, ipv6 }
}

function assertNonSecretTxtField(fieldName: string, value: string): void {
  for (const pattern of FORBIDDEN_TXT_VALUE_PATTERNS) {
    if (pattern.test(value)) {
      throw new Error(`Refusing secret-shaped value in mDNS TXT field '${fieldName}'`)
    }
  }
}

/**
 * Builds the strict 3-field non-secret TXT record (`sid`, `v`, `name`) for `_psionic._tcp`.
 * Rejects any token/secret-shaped `serverId` or `version`.
 */
export function buildSafePsionicMdnsTxtEntries(input: {
  readonly serverId: string
  readonly version?: string | undefined
  readonly hostName?: string | undefined
}): ReadonlyArray<string> {
  const sid = input.serverId.trim()
  if (!/^[A-Za-z0-9_-]{3,80}$/.test(sid)) {
    throw new Error(`Invalid mDNS serverId '${sid}'`)
  }
  assertNonSecretTxtField("sid", sid)

  const version = (input.version?.trim() || "0.6.0").slice(0, 32)
  if (!/^[0-9A-Za-z._+-]{1,32}$/.test(version)) {
    throw new Error(`Invalid mDNS version '${version}'`)
  }
  assertNonSecretTxtField("v", version)

  const cleanName = sanitizePairingHostName(input.hostName ?? os.hostname())
  assertNonSecretTxtField("name", cleanName)

  return [`sid=${sid}`, `v=${version}`, `name=${cleanName}`]
}

export function sanitizeMdnsInstanceLabel(serverId: string): string {
  const cleaned = serverId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
  return cleaned.length > 0 ? cleaned : "psionic-host"
}

export function encodeDnsName(fqdn: string): Buffer {
  const normalized = fqdn.trim().replace(/\.+$/, "")
  if (!normalized) return Buffer.from([0])
  const labels = normalized.split(".")
  const chunks: Array<Buffer> = []
  for (const label of labels) {
    const bytes = Buffer.from(label, "utf8")
    if (bytes.byteLength === 0 || bytes.byteLength > 63) {
      throw new Error(`Invalid DNS label length (${bytes.byteLength}) in '${fqdn}'`)
    }
    chunks.push(Buffer.from([bytes.byteLength]), bytes)
  }
  chunks.push(Buffer.from([0]))
  return Buffer.concat(chunks)
}

export function decodeDnsName(
  buf: Buffer,
  startOffset: number
): { readonly name: string; readonly nextOffset: number } | undefined {
  if (startOffset < 0 || startOffset >= buf.byteLength) return undefined
  const labels: Array<string> = []
  let offset = startOffset
  let nextOffsetAfterFirstPointer = -1
  let hops = 0
  let totalChars = 0

  while (offset < buf.byteLength) {
    const len = buf[offset]!
    if (len === 0) {
      const finalNext = nextOffsetAfterFirstPointer >= 0 ? nextOffsetAfterFirstPointer : offset + 1
      return { name: labels.join("."), nextOffset: finalNext }
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= buf.byteLength) return undefined
      if (hops >= MAX_DNS_COMPRESSION_HOPS) return undefined
      hops += 1
      const ptr = ((len & 0x3f) << 8) | buf[offset + 1]!
      if (ptr >= buf.byteLength || ptr === offset) return undefined
      if (nextOffsetAfterFirstPointer < 0) {
        nextOffsetAfterFirstPointer = offset + 2
      }
      offset = ptr
      continue
    }
    if ((len & 0xc0) !== 0) {
      return undefined
    }
    if (offset + 1 + len > buf.byteLength) return undefined
    const label = buf.subarray(offset + 1, offset + 1 + len).toString("utf8")
    totalChars += label.length + 1
    if (totalChars > 255) return undefined
    labels.push(label)
    offset += 1 + len
  }
  return undefined
}

export function encodeTxtRdata(entries: ReadonlyArray<string>): Buffer {
  if (entries.length === 0) return Buffer.from([0])
  const parts: Array<Buffer> = []
  for (const entry of entries) {
    const bytes = Buffer.from(entry, "utf8")
    const bounded = bytes.byteLength > 255 ? bytes.subarray(0, 255) : bytes
    parts.push(Buffer.from([bounded.byteLength]), bounded)
  }
  return Buffer.concat(parts)
}

export function decodeTxtRdata(rdata: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  let offset = 0
  while (offset < rdata.byteLength) {
    const len = rdata[offset]!
    offset += 1
    if (len === 0) continue
    if (offset + len > rdata.byteLength) break
    const kv = rdata.subarray(offset, offset + len).toString("utf8")
    offset += len
    const eq = kv.indexOf("=")
    if (eq > 0) {
      out[kv.slice(0, eq)] = kv.slice(eq + 1)
    }
  }
  return out
}

export function encodeIpv4Rdata(ipv4: string): Buffer | undefined {
  const parts = ipv4.trim().split(".")
  if (parts.length !== 4) return undefined
  const bytes = Buffer.allocUnsafe(4)
  for (let i = 0; i < 4; i += 1) {
    if (!/^\d{1,3}$/.test(parts[i]!)) return undefined
    const n = Number.parseInt(parts[i]!, 10)
    if (n < 0 || n > 255) return undefined
    bytes[i] = n
  }
  return bytes
}

export function decodeIpv4Rdata(rdata: Buffer): string | undefined {
  if (rdata.byteLength !== 4) return undefined
  return `${rdata[0]}.${rdata[1]}.${rdata[2]}.${rdata[3]}`
}

export function encodeIpv6Rdata(ipv6: string): Buffer | undefined {
  const clean = ipv6.split("%")[0]?.trim() ?? ""
  if (!clean || !clean.includes(":")) return undefined
  const halves = clean.split("::")
  if (halves.length > 2) return undefined
  const parseGroups = (part: string): Array<number> | undefined => {
    if (!part) return []
    const groups = part.split(":")
    const nums: Array<number> = []
    for (const g of groups) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return undefined
      nums.push(Number.parseInt(g, 16))
    }
    return nums
  }
  const left = parseGroups(halves[0]!)
  if (!left) return undefined
  let allGroups: Array<number>
  if (halves.length === 2) {
    const right = parseGroups(halves[1]!)
    if (!right) return undefined
    const missing = 8 - (left.length + right.length)
    if (missing < 1) return undefined
    allGroups = [...left, ...new Array<number>(missing).fill(0), ...right]
  } else {
    if (left.length !== 8) return undefined
    allGroups = left
  }
  const out = Buffer.allocUnsafe(16)
  for (let i = 0; i < 8; i += 1) {
    out.writeUInt16BE(allGroups[i]!, i * 2)
  }
  return out
}

function encodeResourceRecord(input: {
  readonly name: string
  readonly rtype: number
  readonly rclass: number
  readonly ttlSeconds: number
  readonly rdata: Buffer
}): Buffer {
  const nameBuf = encodeDnsName(input.name)
  const header = Buffer.allocUnsafe(10)
  header.writeUInt16BE(input.rtype, 0)
  header.writeUInt16BE(input.rclass, 2)
  header.writeUInt32BE(Math.max(0, Math.trunc(input.ttlSeconds)), 4)
  header.writeUInt16BE(input.rdata.byteLength, 8)
  return Buffer.concat([nameBuf, header, input.rdata])
}

export function encodePsionicMdnsResponsePacket(
  adv: PsionicMdnsServiceAdvertisement,
  options?: {
    readonly includeMetaDnsSdPtr?: boolean | undefined
    /**
     * Whether to include `A` / `AAAA` address records for `hostFqdn`.
     * MUST be `false` on live multicast port `5353` so this responder NEVER collides
     * with the OS mDNS daemon (`mDNSResponder` / `avahi-daemon` / `dnscache`) or
     * triggers an RFC 6762 §9 hostname rename.
     */
    readonly includeAddressRecords?: boolean | undefined
  }
): Buffer {
  if (!Number.isInteger(adv.port) || adv.port <= 0 || adv.port > 65535) {
    throw new Error(`Invalid mDNS service port '${adv.port}'`)
  }
  const ttl = adv.ttlSeconds ?? DEFAULT_MDNS_TTL_SECONDS
  const instanceLabel = sanitizeMdnsInstanceLabel(adv.serverId)
  const instanceFqdn = `${instanceLabel}.${PSIONIC_MDNS_SERVICE_TYPE}`
  const hostLabel =
    resolveMdnsLocalHostnameLabel(adv.hostLabel) ??
    resolveMdnsLocalHostnameLabel() ??
    instanceLabel
  const hostFqdn = `${hostLabel}.local`
  const txtEntries = buildSafePsionicMdnsTxtEntries({
    serverId: adv.serverId,
    version: adv.version,
    hostName: adv.hostName
  })

  const answers: Array<Buffer> = []
  const additionals: Array<Buffer> = []

  if (options?.includeMetaDnsSdPtr && ttl > 0) {
    answers.push(
      encodeResourceRecord({
        name: DNS_SD_META_QUERY,
        rtype: DNS_TYPE_PTR,
        rclass: DNS_CLASS_IN,
        ttlSeconds: ttl,
        rdata: encodeDnsName(PSIONIC_MDNS_SERVICE_TYPE)
      })
    )
  }

  // Shared PTR record (_psionic._tcp.local -> <instance>._psionic._tcp.local)
  answers.push(
    encodeResourceRecord({
      name: PSIONIC_MDNS_SERVICE_TYPE,
      rtype: DNS_TYPE_PTR,
      rclass: DNS_CLASS_IN,
      ttlSeconds: ttl,
      rdata: encodeDnsName(instanceFqdn)
    })
  )

  // Unique SRV record (<instance>._psionic._tcp.local -> port + <hostLabel>.local)
  const srvTargetBuf = encodeDnsName(hostFqdn)
  const srvRdata = Buffer.allocUnsafe(6 + srvTargetBuf.byteLength)
  srvRdata.writeUInt16BE(0, 0) // priority
  srvRdata.writeUInt16BE(0, 2) // weight
  srvRdata.writeUInt16BE(adv.port, 4)
  srvTargetBuf.copy(srvRdata, 6)
  answers.push(
    encodeResourceRecord({
      name: instanceFqdn,
      rtype: DNS_TYPE_SRV,
      rclass: DNS_CLASS_CACHE_FLUSH_IN,
      ttlSeconds: ttl,
      rdata: srvRdata
    })
  )

  // Unique TXT record
  answers.push(
    encodeResourceRecord({
      name: instanceFqdn,
      rtype: DNS_TYPE_TXT,
      rclass: DNS_CLASS_CACHE_FLUSH_IN,
      ttlSeconds: ttl,
      rdata: encodeTxtRdata(txtEntries)
    })
  )

  // Address records in Additional section (when ttl > 0 and explicitly allowed — NEVER on live multicast 5353)
  if (ttl > 0 && options?.includeAddressRecords !== false) {
    for (const ip of adv.ipv4Addresses ?? []) {
      const rdata = encodeIpv4Rdata(ip)
      if (rdata) {
        additionals.push(
          encodeResourceRecord({
            name: hostFqdn,
            rtype: DNS_TYPE_A,
            rclass: DNS_CLASS_CACHE_FLUSH_IN,
            ttlSeconds: ttl,
            rdata
          })
        )
      }
    }
    for (const ip6 of adv.ipv6Addresses ?? []) {
      const rdata = encodeIpv6Rdata(ip6)
      if (rdata) {
        additionals.push(
          encodeResourceRecord({
            name: hostFqdn,
            rtype: DNS_TYPE_AAAA,
            rclass: DNS_CLASS_CACHE_FLUSH_IN,
            ttlSeconds: ttl,
            rdata
          })
        )
      }
    }
  }

  const header = Buffer.allocUnsafe(12)
  header.writeUInt16BE(0, 0) // ID = 0 per RFC 6762 §18.1
  header.writeUInt16BE(0x8400, 2) // QR=1, AA=1
  header.writeUInt16BE(0, 4) // QDCOUNT
  header.writeUInt16BE(answers.length, 6) // ANCOUNT
  header.writeUInt16BE(0, 8) // NSCOUNT
  header.writeUInt16BE(additionals.length, 10) // ARCOUNT

  return Buffer.concat([header, ...answers, ...additionals])
}

export function encodeMdnsPtrQueryPacket(
  serviceType: string = PSIONIC_MDNS_SERVICE_TYPE,
  options?: { readonly unicastResponse?: boolean | undefined }
): Buffer {
  const header = Buffer.allocUnsafe(12)
  header.writeUInt16BE(0, 0)
  header.writeUInt16BE(0x0000, 2)
  header.writeUInt16BE(1, 4) // 1 question
  header.writeUInt16BE(0, 6)
  header.writeUInt16BE(0, 8)
  header.writeUInt16BE(0, 10)

  const qname = encodeDnsName(serviceType)
  const qtail = Buffer.allocUnsafe(4)
  qtail.writeUInt16BE(DNS_TYPE_PTR, 0)
  qtail.writeUInt16BE(options?.unicastResponse ? 0x8001 : DNS_CLASS_IN, 2)
  return Buffer.concat([header, qname, qtail])
}

export function decodeMdnsPacket(buf: Buffer): DecodedMdnsPacket | undefined {
  if (buf.byteLength < 12) return undefined
  const id = buf.readUInt16BE(0)
  const flags = buf.readUInt16BE(2)
  const qdCount = buf.readUInt16BE(4)
  const anCount = buf.readUInt16BE(6)
  const nsCount = buf.readUInt16BE(8)
  const arCount = buf.readUInt16BE(10)

  if (qdCount > 64 || anCount > 128 || nsCount > 64 || arCount > 128) {
    return undefined
  }

  let offset = 12
  const questions: Array<DecodedDnsQuestion> = []
  for (let i = 0; i < qdCount; i += 1) {
    const decoded = decodeDnsName(buf, offset)
    if (!decoded || decoded.nextOffset + 4 > buf.byteLength) return undefined
    offset = decoded.nextOffset
    const qtype = buf.readUInt16BE(offset)
    const rawClass = buf.readUInt16BE(offset + 2)
    offset += 4
    questions.push({
      name: decoded.name.toLowerCase(),
      qtype,
      qclass: rawClass & 0x7fff,
      unicastResponse: (rawClass & 0x8000) !== 0
    })
  }

  const parseRecords = (count: number): Array<DecodedDnsResourceRecord> | undefined => {
    const out: Array<DecodedDnsResourceRecord> = []
    for (let i = 0; i < count; i += 1) {
      const decoded = decodeDnsName(buf, offset)
      if (!decoded || decoded.nextOffset + 10 > buf.byteLength) return undefined
      offset = decoded.nextOffset
      const rtype = buf.readUInt16BE(offset)
      const rawClass = buf.readUInt16BE(offset + 2)
      const ttl = buf.readUInt32BE(offset + 4)
      const rdlen = buf.readUInt16BE(offset + 8)
      offset += 10
      if (offset + rdlen > buf.byteLength) return undefined
      const rdata = Buffer.from(buf.subarray(offset, offset + rdlen))
      offset += rdlen
      out.push({
        name: decoded.name.toLowerCase(),
        rtype,
        rclass: rawClass & 0x7fff,
        cacheFlush: (rawClass & 0x8000) !== 0,
        ttl,
        rdata
      })
    }
    return out
  }

  const answers = parseRecords(anCount)
  if (!answers) return undefined
  const authorities = parseRecords(nsCount)
  if (!authorities) return undefined
  const additionals = parseRecords(arCount)
  if (!additionals) return undefined

  return {
    id,
    flags,
    isResponse: (flags & 0x8000) !== 0,
    questions,
    answers,
    additionals
  }
}

export function extractPsionicServiceFromPacket(
  packetBuf: Buffer,
  senderAddress?: string
): { readonly goodbye: boolean; readonly host: DiscoveredLanMdnsHost } | undefined {
  const pkt = decodeMdnsPacket(packetBuf)
  if (!pkt || !pkt.isResponse) return undefined
  const allRecords = [...pkt.answers, ...pkt.additionals]

  const ptr = allRecords.find(
    (r) => r.rtype === DNS_TYPE_PTR && r.name === PSIONIC_MDNS_SERVICE_TYPE
  )
  if (!ptr) return undefined

  const ptrTarget = decodeDnsName(ptr.rdata, 0)?.name.toLowerCase()
  if (!ptrTarget || !ptrTarget.endsWith(`.${PSIONIC_MDNS_SERVICE_TYPE}`)) return undefined

  const srv = allRecords.find((r) => r.rtype === DNS_TYPE_SRV && r.name === ptrTarget)
  const txt = allRecords.find((r) => r.rtype === DNS_TYPE_TXT && r.name === ptrTarget)
  if (!srv || srv.rdata.byteLength < 7 || !txt) return undefined

  const port = srv.rdata.readUInt16BE(4)
  const srvTarget = decodeDnsName(srv.rdata, 6)?.name.toLowerCase() ?? ""
  const txtMap = decodeTxtRdata(txt.rdata)
  const serverId = txtMap["sid"]?.trim() ?? ""
  if (!serverId || !/^[A-Za-z0-9_-]{3,80}$/.test(serverId)) return undefined

  const aRec = allRecords.find((r) => r.rtype === DNS_TYPE_A && r.name === srvTarget)
  const resolvedIpv4 = aRec ? decodeIpv4Rdata(aRec.rdata) : undefined
  const effectiveHost = resolvedIpv4 || senderAddress || srvTarget
  if (!effectiveHost || port <= 0 || port > 65535) return undefined

  const goodbye = ptr.ttl === 0 || srv.ttl === 0 || txt.ttl === 0
  const hostName = sanitizePairingHostName(txtMap["name"] ?? serverId)
  const version = (txtMap["v"]?.trim() || "0.6.0").slice(0, 32)
  const instanceName = ptrTarget.slice(0, -`.${PSIONIC_MDNS_SERVICE_TYPE}`.length)

  return {
    goodbye,
    host: {
      serverId,
      hostName,
      version,
      instanceName,
      targetHost: srvTarget || effectiveHost,
      host: effectiveHost,
      port,
      url: `http://${effectiveHost}:${port}`,
      txt: txtMap
    }
  }
}

export async function startPsionicMdnsResponder(options: {
  readonly serverId: string
  readonly port: number
  readonly hostName?: string | undefined
  readonly version?: string | undefined
  readonly hostLabel?: string | undefined
  readonly bindPort?: number | undefined
  readonly announcePort?: number | undefined
  readonly bindAddress?: string | undefined
  readonly multicastIpv4?: string | undefined
  readonly enableIpv6?: boolean | undefined
  readonly ipv4Addresses?: ReadonlyArray<string> | undefined
  readonly ipv6Addresses?: ReadonlyArray<string> | undefined
  readonly ttlSeconds?: number | undefined
}): Promise<StartedPsionicMdnsResponder> {
  const discoveredIfaces = discoverLanInterfaceAddresses()
  const ipv4List =
    options.ipv4Addresses ??
    (discoveredIfaces.ipv4.length > 0 ? discoveredIfaces.ipv4 : ["127.0.0.1"])
  const ipv6List = options.ipv6Addresses ?? discoveredIfaces.ipv6
  const instanceLabel = sanitizeMdnsInstanceLabel(options.serverId)
  const instanceFqdn = `${instanceLabel}.${PSIONIC_MDNS_SERVICE_TYPE}`
  const hostLabel =
    resolveMdnsLocalHostnameLabel(options.hostLabel) ??
    resolveMdnsLocalHostnameLabel() ??
    instanceLabel
  const hostFqdn = `${hostLabel}.local`
  const txtEntries = buildSafePsionicMdnsTxtEntries({
    serverId: options.serverId,
    version: options.version,
    hostName: options.hostName
  })
  const defaultTtl = options.ttlSeconds ?? DEFAULT_MDNS_TTL_SECONDS
  const bindPort = options.bindPort ?? MDNS_PORT
  const bindAddress = options.bindAddress ?? "0.0.0.0"
  const mcastV4 = options.multicastIpv4 ?? MDNS_MULTICAST_IPV4
  const isMulticastV4 = mcastV4.startsWith("224.") || mcastV4.startsWith("239.")
  const isLiveMulticast5353 = bindPort === MDNS_PORT && isMulticastV4

  // On macOS, NEVER bind raw UDP 5353 or broadcast A/AAAA records for `<hostname>.local`:
  // macOS's built-in `mDNSResponder` exclusively owns `<hostname>.local`, and any competing
  // raw UDP responder triggers RFC 6762 §9 conflict resolution ("hostname already in use -> -N.local").
  // Register `_psionic._tcp` strictly via native `/usr/bin/dns-sd -R`.
  if (process.platform === "darwin" && isLiveMulticast5353) {
    let closed = false
    let child: ChildProcess | undefined
    try {
      child = spawn(
        "/usr/bin/dns-sd",
        ["-R", instanceLabel, "_psionic._tcp", "local", String(options.port), ...txtEntries],
        { stdio: "ignore" }
      )
      child.on("error", () => undefined)
      child.unref()
    } catch {
      child = undefined
    }
    return {
      instanceFqdn,
      hostFqdn,
      boundPort: MDNS_PORT,
      txtEntries,
      sendAnnouncement: async () => undefined,
      close: async () => {
        if (closed) return
        closed = true
        const proc = child
        child = undefined
        if (!proc || proc.exitCode !== null || proc.killed) return
        await new Promise<void>((resolve) => {
          let done = false
          const finish = (): void => {
            if (done) return
            done = true
            clearTimeout(killTimer)
            resolve()
          }
          proc.once("exit", finish)
          const killTimer = setTimeout(() => {
            try {
              proc.kill("SIGKILL")
            } catch {
              // ignore
            }
            finish()
          }, 250)
          killTimer.unref()
          try {
            proc.kill("SIGTERM")
          } catch {
            finish()
          }
        })
      }
    }
  }

  // On non-macOS live multicast 5353 (e.g. Linux Avahi / Windows dnscache), NEVER emit
  // A/AAAA records for the OS `<hostname>.local` or answer A/AAAA queries for it.
  const allowHostAddressRecords = !isLiveMulticast5353

  const buildPacket = (ttlSeconds: number, includeMeta = false): Buffer =>
    encodePsionicMdnsResponsePacket(
      {
        serverId: options.serverId,
        version: options.version,
        hostName: options.hostName,
        port: options.port,
        hostLabel,
        ipv4Addresses: ipv4List,
        ipv6Addresses: ipv6List,
        ttlSeconds
      },
      {
        includeMetaDnsSdPtr: includeMeta,
        includeAddressRecords: allowHostAddressRecords
      }
    )

  const sock4 = dgram.createSocket({ type: "udp4", reuseAddr: true })
  let sock6: dgram.Socket | undefined

  const shouldAnswerPacket = (msg: Buffer): { answer: boolean; includeMeta: boolean; unicastOnly: boolean } => {
    const pkt = decodeMdnsPacket(msg)
    if (!pkt || pkt.isResponse || pkt.questions.length === 0) {
      return { answer: false, includeMeta: false, unicastOnly: false }
    }
    let answer = false
    let includeMeta = false
    let unicastOnly = false
    for (const q of pkt.questions) {
      if (q.name === DNS_SD_META_QUERY && (q.qtype === DNS_TYPE_PTR || q.qtype === DNS_TYPE_ANY)) {
        answer = true
        includeMeta = true
        if (q.unicastResponse) unicastOnly = true
      } else if (
        q.name === PSIONIC_MDNS_SERVICE_TYPE &&
        (q.qtype === DNS_TYPE_PTR || q.qtype === DNS_TYPE_ANY)
      ) {
        answer = true
        if (q.unicastResponse) unicastOnly = true
      } else if (
        q.name === instanceFqdn &&
        (q.qtype === DNS_TYPE_SRV || q.qtype === DNS_TYPE_TXT || q.qtype === DNS_TYPE_ANY)
      ) {
        answer = true
        if (q.unicastResponse) unicastOnly = true
      } else if (
        allowHostAddressRecords &&
        q.name === hostFqdn &&
        (q.qtype === DNS_TYPE_A || q.qtype === DNS_TYPE_AAAA || q.qtype === DNS_TYPE_ANY)
      ) {
        answer = true
        if (q.unicastResponse) unicastOnly = true
      }
    }
    return { answer, includeMeta, unicastOnly }
  }

  let closed = false

  sock4.on("error", () => {
    // Ignore transient EHOSTUNREACH/ENETDOWN multicast interface transitions
  })

  await new Promise<void>((resolve, reject) => {
    const onErr = (err: Error): void => reject(err)
    sock4.once("error", onErr)
    sock4.bind(bindPort, bindAddress, () => {
      sock4.off("error", onErr)
      resolve()
    })
  })

  const boundPort = sock4.address().port
  const targetAnnouncePort = options.announcePort ?? boundPort

  if (isMulticastV4) {
    try {
      sock4.setMulticastTTL(255)
      sock4.setMulticastLoopback(true)
    } catch {
      // Ignore if unsupported in restricted network namespace
    }
    let joinedAny = false
    for (const ifaceIp of discoveredIfaces.ipv4) {
      try {
        sock4.addMembership(mcastV4, ifaceIp)
        joinedAny = true
      } catch {
        // Ignore non-multicast interface
      }
    }
    if (!joinedAny) {
      try {
        sock4.addMembership(mcastV4)
      } catch {
        // Best-effort fallback when offline / loopback-only
      }
    }
  }

  if (options.enableIpv6 !== false && bindPort === MDNS_PORT && bindAddress === "0.0.0.0") {
    try {
      const candidate6 = dgram.createSocket({ type: "udp6", reuseAddr: true, ipv6Only: true })
      candidate6.on("error", () => undefined)
      await new Promise<void>((resolve, reject) => {
        const onErr = (err: Error): void => reject(err)
        candidate6.once("error", onErr)
        candidate6.bind(MDNS_PORT, "::", () => {
          candidate6.off("error", onErr)
          resolve()
        })
      })
      try {
        candidate6.setMulticastTTL(255)
        candidate6.setMulticastLoopback(true)
        candidate6.addMembership(MDNS_MULTICAST_IPV6)
      } catch {
        // Ignore if IPv6 multicast group unavailable
      }
      sock6 = candidate6
    } catch {
      sock6 = undefined
    }
  }

  sock4.on("message", (msg, rinfo) => {
    if (closed) return
    const check = shouldAnswerPacket(msg)
    if (!check.answer) return
    const resp = buildPacket(defaultTtl, check.includeMeta)
    // Always reply directly to querier if non-5353 port or QU requested; multicast if standard mDNS port
    if (check.unicastOnly || rinfo.port !== MDNS_PORT || !isMulticastV4) {
      sock4.send(resp, rinfo.port, rinfo.address, () => undefined)
    } else {
      sock4.send(resp, boundPort, mcastV4, () => undefined)
      sock4.send(resp, rinfo.port, rinfo.address, () => undefined)
    }
  })

  if (sock6) {
    sock6.on("message", (msg, rinfo) => {
      if (closed || !sock6) return
      const check = shouldAnswerPacket(msg)
      if (!check.answer) return
      const resp = buildPacket(defaultTtl, check.includeMeta)
      if (check.unicastOnly || rinfo.port !== MDNS_PORT) {
        sock6.send(resp, rinfo.port, rinfo.address, () => undefined)
      } else {
        sock6.send(resp, MDNS_PORT, MDNS_MULTICAST_IPV6, () => undefined)
      }
    })
  }

  const sendAnnouncement = async (ttlSeconds: number = defaultTtl): Promise<void> => {
    if (closed) return
    const pkt = buildPacket(ttlSeconds, ttlSeconds > 0)
    await new Promise<void>((resolve) => {
      sock4.send(pkt, targetAnnouncePort, mcastV4, () => resolve())
    })
    if (sock6) {
      await new Promise<void>((resolve) => {
        sock6!.send(pkt, MDNS_PORT, MDNS_MULTICAST_IPV6, () => resolve())
      })
    }
  }

  await sendAnnouncement(defaultTtl)
  const followupTimer = setTimeout(() => {
    void sendAnnouncement(defaultTtl).catch(() => undefined)
  }, 1_000)
  followupTimer.unref()

  return {
    instanceFqdn,
    hostFqdn,
    boundPort,
    txtEntries,
    sendAnnouncement,
    close: async () => {
      if (closed) return
      closed = true
      clearTimeout(followupTimer)
      // Broadcast RFC 6762 §10.1 goodbye packet (TTL = 0) before closing sockets
      const goodbye = buildPacket(0, false)
      await new Promise<void>((resolve) => {
        sock4.send(goodbye, targetAnnouncePort, mcastV4, () => resolve())
      })
      if (sock6) {
        const s6 = sock6
        sock6 = undefined
        await new Promise<void>((resolve) => {
          s6.send(goodbye, MDNS_PORT, MDNS_MULTICAST_IPV6, () => {
            s6.close(() => resolve())
          })
        })
      }
      await new Promise<void>((resolve) => {
        sock4.close(() => resolve())
      })
    }
  }
}

export async function discoverPsionicLanHostsViaMdns(options?: {
  readonly targetHost?: string | undefined
  readonly targetPort?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly targetServerId?: string | undefined
}): Promise<ReadonlyArray<DiscoveredLanMdnsHost>> {
  const targetHost = options?.targetHost ?? MDNS_MULTICAST_IPV4
  const targetPort = options?.targetPort ?? MDNS_PORT
  const timeoutMs = Math.max(80, Math.min(10_000, options?.timeoutMs ?? 1_200))
  const wantSid = options?.targetServerId?.trim()

  const found = new Map<string, DiscoveredLanMdnsHost>()
  const sock = dgram.createSocket({ type: "udp4", reuseAddr: true })

  return await new Promise<ReadonlyArray<DiscoveredLanMdnsHost>>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      try {
        sock.close()
      } catch {
        // ignore
      }
      resolve([...found.values()])
    }

    sock.on("error", () => finish())
    sock.on("message", (msg, rinfo) => {
      const parsed = extractPsionicServiceFromPacket(msg, rinfo.address)
      if (!parsed) return
      if (parsed.goodbye) {
        found.delete(parsed.host.serverId)
        return
      }
      found.set(parsed.host.serverId, parsed.host)
      if (wantSid && parsed.host.serverId === wantSid) {
        finish()
      }
    })

    sock.bind(0, "0.0.0.0", () => {
      const query = encodeMdnsPtrQueryPacket(PSIONIC_MDNS_SERVICE_TYPE, {
        unicastResponse: true
      })
      sock.send(query, targetPort, targetHost, () => undefined)
      timer = setTimeout(finish, timeoutMs)
      timer.unref()
    })
  })
}
