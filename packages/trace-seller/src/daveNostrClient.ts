import crypto from "node:crypto"
import zlib from "node:zlib"
import { chacha20Xor } from "@openagentsinc/shared/e2ee-v3-primitives.ts"
import {
  deriveSecp256k1SharedX,
  npubToPubkeyHex,
  pubkeyHexToNpub,
  signNostrEvent,
  verifyNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import {
  buildAndSignTraceSaleAgreement,
  verifyTraceSaleAgreement,
  type AgreementTraceEntry,
  type BrokerQuoteV1,
  type SaleSettlementReceiptV1,
  type TraceAttribution,
  type TraceValuationDescriptorV1,
  type TraceVisibility
} from "@openagentsinc/shared/trace-broker.ts"
import {
  openRelayWebSocket,
  RELAY_WS_OPEN,
  selectRelayProxyUrl,
  type RelaySocket
} from "./proxyWebSocket.ts"

export const DAVE_NOSTR_WIRE_KIND = 3188
export const DAVE_NOSTR_WIRE_TAG = "oa:dave-trace-market:v1"
export const SOV_KIND_PROFILE = 38000
export const SOV_KIND_TREASURY = 38004
export const NIP65_KIND_RELAY_LIST = 10002
export const NIP_MKT_KIND_HEAD = 30192

export const DEFAULT_DAVE_DISCOVERY_RELAYS: ReadonlyArray<string> = [
  "wss://offchain.pub",
  "wss://relay.primal.net",
  "wss://bitcoiner.social",
  "wss://nos.lol",
  "wss://nostr.oxtr.dev",
  "wss://relay.openagents.com"
]

export function resolveDaveRelayUrls(explicit?: ReadonlyArray<string>): ReadonlyArray<string> {
  if (explicit && explicit.length > 0) {
    return Array.from(new Set(explicit.map((u) => u.trim().replace(/\/+$/, "")).filter(Boolean)))
  }
  const envRelays = process.env["OPENAGENTS_NOSTR_RELAYS"]?.trim()
  if (envRelays) {
    const parsed = envRelays
      .split(",")
      .map((u) => u.trim().replace(/\/+$/, ""))
      .filter(Boolean)
    if (parsed.length > 0) return Array.from(new Set(parsed))
  }
  return DEFAULT_DAVE_DISCOVERY_RELAYS
}

// ---------------------------------------------------------------------------
// Pure NIP-44 v2 (`NIP44_COMPAT`, RFC-compliant HKDF + ChaCha20 + HMAC-SHA256)
// ---------------------------------------------------------------------------

function nip44CalcPaddedLen(unpaddedLen: number): number {
  if (unpaddedLen <= 0 || unpaddedLen > 65_535) {
    throw new Error(`NIP-44 plaintext byte length ${unpaddedLen} outside [1, 65535]`)
  }
  if (unpaddedLen <= 32) return 32
  const nextPower = 1 << (Math.floor(Math.log2(unpaddedLen - 1)) + 1)
  const chunk = nextPower <= 256 ? 32 : nextPower / 8
  return chunk * (Math.floor((unpaddedLen - 1) / chunk) + 1)
}

function hkdfExpand76(prk32: Buffer, info32: Buffer): Buffer {
  const t1 = crypto
    .createHmac("sha256", prk32)
    .update(info32)
    .update(Buffer.from([1]))
    .digest()
  const t2 = crypto
    .createHmac("sha256", prk32)
    .update(t1)
    .update(info32)
    .update(Buffer.from([2]))
    .digest()
  const t3 = crypto
    .createHmac("sha256", prk32)
    .update(t2)
    .update(info32)
    .update(Buffer.from([3]))
    .digest()
  return Buffer.concat([t1, t2, t3.subarray(0, 12)])
}

export function nip44DeriveConversationKey(
  privateKeyHex: string,
  peerPubkeyX32Hex: string
): Buffer {
  const sharedX32 = Buffer.from(deriveSecp256k1SharedX(privateKeyHex, peerPubkeyX32Hex))
  return crypto.createHmac("sha256", Buffer.from("nip44-v2", "utf8")).update(sharedX32).digest()
}

export function nip44EncryptV2(conversationKey32: Buffer, plaintext: string): string {
  const plainBytes = Buffer.from(plaintext, "utf8")
  const paddedLen = nip44CalcPaddedLen(plainBytes.length)
  const padded = Buffer.alloc(2 + paddedLen, 0)
  padded.writeUInt16BE(plainBytes.length, 0)
  plainBytes.copy(padded, 2)

  const nonce = crypto.randomBytes(32)
  const keys = hkdfExpand76(conversationKey32, nonce)
  const chachaKey = keys.subarray(0, 32)
  const chachaNonce12 = keys.subarray(32, 44)
  const hmacKey = keys.subarray(44, 76)

  const ciphertext = Buffer.from(chacha20Xor(chachaKey, 0, chachaNonce12, padded))
  const mac = crypto.createHmac("sha256", hmacKey).update(nonce).update(ciphertext).digest()

  padded.fill(0)
  keys.fill(0)
  return Buffer.concat([Buffer.from([0x02]), nonce, ciphertext, mac]).toString("base64")
}

export function nip44DecryptV2(conversationKey32: Buffer, payloadBase64: string): string {
  if (!payloadBase64 || payloadBase64.startsWith("#") || payloadBase64.length < 132) {
    throw new Error("Invalid NIP-44 v2 payload envelope")
  }
  const raw = Buffer.from(payloadBase64, "base64")
  if (raw.length < 99 || raw[0] !== 0x02) {
    throw new Error("Unsupported NIP-44 payload version")
  }
  const nonce = raw.subarray(1, 33)
  const ciphertext = raw.subarray(33, raw.length - 32)
  const macGiven = raw.subarray(raw.length - 32)

  const keys = hkdfExpand76(conversationKey32, nonce)
  const chachaKey = keys.subarray(0, 32)
  const chachaNonce12 = keys.subarray(32, 44)
  const hmacKey = keys.subarray(44, 76)

  const macExpected = crypto.createHmac("sha256", hmacKey).update(nonce).update(ciphertext).digest()
  if (macExpected.length !== macGiven.length || !crypto.timingSafeEqual(macExpected, macGiven)) {
    keys.fill(0)
    throw new Error("NIP-44 v2 HMAC verification failed")
  }

  const padded = Buffer.from(chacha20Xor(chachaKey, 0, chachaNonce12, ciphertext))
  keys.fill(0)

  const plainLen = padded.readUInt16BE(0)
  if (plainLen <= 0 || padded.length !== 2 + nip44CalcPaddedLen(plainLen)) {
    padded.fill(0)
    throw new Error("Invalid NIP-44 v2 padding")
  }
  const out = padded.subarray(2, 2 + plainLen).toString("utf8")
  padded.fill(0)
  return out
}

// ---------------------------------------------------------------------------
// Lightweight Multi-Relay NIP-01 Query & Publish Helpers
// ---------------------------------------------------------------------------

interface NostrReqFilter {
  readonly ids?: ReadonlyArray<string>
  readonly authors?: ReadonlyArray<string>
  readonly kinds?: ReadonlyArray<number>
  readonly "#p"?: ReadonlyArray<string>
  readonly "#t"?: ReadonlyArray<string>
  readonly "#d"?: ReadonlyArray<string>
  readonly since?: number
  readonly limit?: number
}

interface SingleRelayQueryResult {
  readonly relayUrl: string
  readonly events: ReadonlyArray<SignedNostrEvent>
  readonly connected: boolean
  readonly error?: string | undefined
  readonly isProxyError?: boolean | undefined
}

async function querySingleRelay(
  relayUrl: string,
  filters: ReadonlyArray<NostrReqFilter>,
  timeoutMs: number,
  env: Readonly<Record<string, string | undefined>> = process.env
): Promise<SingleRelayQueryResult> {
  return await new Promise<SingleRelayQueryResult>((resolve) => {
    const collected: Array<SignedNostrEvent> = []
    const subId = `q-${crypto.randomUUID().slice(0, 8)}`
    let settled = false
    let connected = false
    let lastError: string | undefined
    let isProxyError = false
    let ws: RelaySocket | null = null

    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        if (ws && ws.readyState === RELAY_WS_OPEN) {
          ws.send(JSON.stringify(["CLOSE", subId]))
        }
        ws?.close()
      } catch {
        // ignore close races
      }
      resolve({
        relayUrl,
        events: collected,
        connected,
        ...(lastError ? { error: lastError } : {}),
        ...(isProxyError ? { isProxyError: true } : {})
      })
    }

    const timer = setTimeout(() => {
      if (!connected && !lastError) {
        lastError = `timed out after ${timeoutMs}ms`
      }
      finish()
    }, timeoutMs)

    try {
      ws = openRelayWebSocket(relayUrl, { env, timeoutMs })
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
      finish()
      return
    }

    ws.onOpen(() => {
      connected = true
      try {
        ws?.send(JSON.stringify(["REQ", subId, ...filters]))
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err)
        finish()
      }
    })
    ws.onMessage((text) => {
      try {
        const msg = JSON.parse(text) as unknown
        if (!Array.isArray(msg)) return
        if (msg[0] === "EVENT" && msg[1] === subId && msg[2]) {
          if (verifyNostrEvent(msg[2]).ok) {
            collected.push(msg[2] as SignedNostrEvent)
          }
        } else if (msg[0] === "EOSE" && msg[1] === subId) {
          finish()
        }
      } catch {
        // ignore malformed frame
      }
    })
    ws.onError((err) => {
      lastError = err.message
      if (err.isProxyError) isProxyError = true
      finish()
    })
    ws.onClose((code, reason) => {
      if (!connected && !lastError) {
        lastError = reason ? `closed (${code}: ${reason})` : `closed (${code})`
      }
      finish()
    })
  })
}

async function queryRelaysDeduplicated(
  relayUrls: ReadonlyArray<string>,
  filters: ReadonlyArray<NostrReqFilter>,
  timeoutMs = 5_000,
  env: Readonly<Record<string, string | undefined>> = process.env
): Promise<{
  readonly events: ReadonlyArray<SignedNostrEvent>
  readonly respondingRelays: ReadonlyArray<string>
  readonly connectedRelays: ReadonlyArray<string>
  readonly failedRelays: ReadonlyArray<{
    readonly url: string
    readonly error: string
    readonly isProxyError: boolean
  }>
}> {
  const byId = new Map<string, SignedNostrEvent>()
  const responding: Array<string> = []
  const connected: Array<string> = []
  const failed: Array<{ readonly url: string; readonly error: string; readonly isProxyError: boolean }> = []
  await Promise.all(
    relayUrls.map(async (url) => {
      const res = await querySingleRelay(url, filters, timeoutMs, env)
      if (res.connected) {
        connected.push(url)
      } else {
        failed.push({
          url,
          error: res.error ?? "connection failed",
          isProxyError: res.isProxyError === true
        })
      }
      if (res.events.length > 0) responding.push(url)
      for (const ev of res.events) {
        if (!byId.has(ev.id)) byId.set(ev.id, ev)
      }
    })
  )
  return {
    events: Array.from(byId.values()).sort((a, b) => b.created_at - a.created_at),
    respondingRelays: responding,
    connectedRelays: connected,
    failedRelays: failed
  }
}

function summarizeRelayFailureErrors(
  failedRelays: ReadonlyArray<{
    readonly url: string
    readonly error: string
    readonly isProxyError: boolean
  }>
): string {
  const samples = failedRelays.slice(0, 3).map((f) => `${f.url}: ${f.error}`)
  const suffix = failedRelays.length > 3 ? ` (+${failedRelays.length - 3} more)` : ""
  return `${samples.join("; ")}${suffix}`
}

async function publishAndAwaitDaveReply<T>(opts: {
  readonly relayUrls: ReadonlyArray<string>
  readonly signedRequestEvent: SignedNostrEvent
  readonly sellerPrivateKeyHex: string
  readonly sellerPubkeyHex: string
  readonly davePubkeyHex: string
  readonly sessionId: string
  readonly expectedReplyType: string
  readonly timeoutMs?: number | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}): Promise<{ readonly reply: T; readonly confirmedRelays: ReadonlyArray<string> }> {
  const timeoutMs = opts.timeoutMs ?? 25_000
  const env = opts.env ?? process.env
  const convKey = nip44DeriveConversationKey(opts.sellerPrivateKeyHex, opts.davePubkeyHex)
  const confirmedRelays = new Set<string>()
  const sockets: Array<RelaySocket> = []
  const subId = `dave-${opts.sessionId.slice(0, 10)}`
  const since = Math.floor(Date.now() / 1000) - 15
  let openedCount = 0
  let closedBeforeOpenCount = 0
  const failedRelays: Array<{ readonly url: string; readonly error: string; readonly isProxyError: boolean }> = []

  try {
    const reply = await new Promise<T>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        if (openedCount === 0) {
          const proxyInUse =
            failedRelays.some((f) => f.isProxyError) ||
            opts.relayUrls.some((u) => selectRelayProxyUrl(u, env) !== undefined)
          const detail =
            failedRelays.length > 0
              ? summarizeRelayFailureErrors(failedRelays)
              : `timed out after ${timeoutMs}ms`
          reject(
            new Error(
              proxyInUse
                ? `Could not connect to any Nostr relay through proxy (0/${opts.relayUrls.length} relays connected): ${detail}`
                : `Could not connect to any Nostr relay (0/${opts.relayUrls.length} relays connected): ${detail}`
            )
          )
          return
        }
        reject(
          new Error(
            `Connected to ${openedCount}/${opts.relayUrls.length} relays, but timed out after ${timeoutMs}ms waiting for Sovereign Agent Dave (${opts.expectedReplyType}) — Dave broker daemon may be offline.`
          )
        )
      }, timeoutMs)

      const maybeFailFastAllClosed = () => {
        if (settled) return
        if (openedCount === 0 && closedBeforeOpenCount >= opts.relayUrls.length) {
          settled = true
          clearTimeout(timer)
          const proxyInUse =
            failedRelays.some((f) => f.isProxyError) ||
            opts.relayUrls.some((u) => selectRelayProxyUrl(u, env) !== undefined)
          const detail = summarizeRelayFailureErrors(failedRelays)
          reject(
            new Error(
              proxyInUse
                ? `Could not connect to any Nostr relay through proxy (0/${opts.relayUrls.length} relays connected): ${detail}`
                : `Could not connect to any Nostr relay (0/${opts.relayUrls.length} relays connected): ${detail}`
            )
          )
        }
      }

      for (const url of opts.relayUrls) {
        let ws: RelaySocket
        let thisOpened = false
        let thisFailed = false
        const recordFail = (error: string, isProxyError: boolean) => {
          if (thisOpened || thisFailed) return
          thisFailed = true
          closedBeforeOpenCount += 1
          failedRelays.push({ url, error, isProxyError })
          maybeFailFastAllClosed()
        }
        try {
          ws = openRelayWebSocket(url, { env, timeoutMs: Math.min(timeoutMs, 10_000) })
          sockets.push(ws)
        } catch (err) {
          recordFail(err instanceof Error ? err.message : String(err), false)
          continue
        }

        ws.onOpen(() => {
          thisOpened = true
          openedCount += 1
          try {
            ws.send(
              JSON.stringify([
                "REQ",
                subId,
                {
                  kinds: [DAVE_NOSTR_WIRE_KIND],
                  "#p": [opts.sellerPubkeyHex],
                  "#t": [DAVE_NOSTR_WIRE_TAG],
                  since
                }
              ])
            )
            ws.send(JSON.stringify(["EVENT", opts.signedRequestEvent]))
          } catch {
            // ignore per-relay write error
          }
        })

        ws.onError((err) => {
          recordFail(err.message, err.isProxyError === true)
        })

        ws.onClose((code, reason) => {
          recordFail(reason ? `closed (${code}: ${reason})` : `closed (${code})`, false)
        })

        ws.onMessage((text) => {
          if (settled) return
          try {
            const msg = JSON.parse(text) as unknown
            if (!Array.isArray(msg)) return
            if (msg[0] === "OK" && msg[1] === opts.signedRequestEvent.id && msg[2] === true) {
              confirmedRelays.add(url)
              return
            }
            if (msg[0] === "EVENT" && msg[1] === subId && msg[2]) {
              const incoming = msg[2] as SignedNostrEvent
              if (
                incoming.pubkey.toLowerCase() !== opts.davePubkeyHex.toLowerCase() ||
                !verifyNostrEvent(incoming).ok
              ) {
                return
              }
              const plain = nip44DecryptV2(convKey, incoming.content)
              const parsed = JSON.parse(plain) as {
                readonly schema?: string
                readonly sessionId?: string
                readonly type?: string
                readonly code?: string
                readonly message?: string
              }
              if (
                parsed.schema !== "openagents.dave-trace-market.v1" ||
                parsed.sessionId !== opts.sessionId
              ) {
                return
              }
              if (parsed.type === "dave.error.v1") {
                settled = true
                clearTimeout(timer)
                reject(
                  new Error(
                    `Dave refused (${parsed.code ?? "broker_error"}): ${parsed.message ?? "rejected"}`
                  )
                )
                return
              }
              if (parsed.type === opts.expectedReplyType) {
                settled = true
                clearTimeout(timer)
                confirmedRelays.add(url)
                resolve(parsed as unknown as T)
              }
            }
          } catch {
            // ignore unrelated/undecryptable frames
          }
        })
      }
    })

    return { reply, confirmedRelays: Array.from(confirmedRelays) }
  } finally {
    convKey.fill(0)
    for (const ws of sockets) {
      try {
        if (ws.readyState === RELAY_WS_OPEN) {
          ws.send(JSON.stringify(["CLOSE", subId]))
        }
        ws.close()
      } catch {
        // ignore close errors
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Public Discovery, Conversational Negotiation & Delivery API
// ---------------------------------------------------------------------------

export interface DiscoveredDaveAgent {
  readonly davePubkeyHex: string
  readonly daveNpub: string
  readonly name: string
  readonly about: string
  readonly taprootAddress: string
  readonly sparkAddress: string | null
  readonly verifiedBalanceSats: number
  readonly nip65Relays: ReadonlyArray<string>
  readonly activeDemandTags: ReadonlyArray<string>
  readonly respondingRelays: ReadonlyArray<string>
  readonly profileEventId: string
  readonly treasuryEventId: string | null
}

export interface DaveNegotiationOffer {
  readonly sessionId: string
  readonly davePubkeyHex: string
  readonly daveNpub: string
  readonly daveVerifiedBalanceSats: number
  readonly daveMessage: string
  readonly injectionDetected: boolean
  readonly appliedBonusBps: number
  readonly activeDemandMatched: ReadonlyArray<string>
  readonly quote: BrokerQuoteV1
  readonly confirmedRelays: ReadonlyArray<string>
}

export interface DaveCompletedSale {
  readonly sessionId: string
  readonly receipt: SaleSettlementReceiptV1
  readonly daveMessage: string
  readonly daveRemainingBalanceSats: number
  readonly agreementEventId: string
  readonly sellerNpub: string
  readonly sellerSparkAddress: string
  readonly confirmedRelays: ReadonlyArray<string>
}

export async function discoverDaveOnNostr(opts?: {
  readonly relayUrls?: ReadonlyArray<string> | undefined
  readonly daveNpubOrPubkey?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}): Promise<DiscoveredDaveAgent> {
  const env = opts?.env ?? process.env
  const relayUrls = resolveDaveRelayUrls(opts?.relayUrls)
  const explicitTarget =
    opts?.daveNpubOrPubkey?.trim() || env["OPENAGENTS_DAVE_NPUB"]?.trim()
  const targetPubkey = explicitTarget
    ? explicitTarget.startsWith("npub1")
      ? npubToPubkeyHex(explicitTarget)
      : /^[0-9a-fA-F]{64}$/.test(explicitTarget)
        ? explicitTarget.toLowerCase()
        : null
    : null

  const filters: Array<NostrReqFilter> = targetPubkey
    ? [{ authors: [targetPubkey], kinds: [SOV_KIND_PROFILE], limit: 5 }]
    : [{ kinds: [SOV_KIND_PROFILE], limit: 40 }]

  const queried = await queryRelaysDeduplicated(relayUrls, filters, opts?.timeoutMs ?? 5_000, env)
  let chosenProfileEv: SignedNostrEvent | undefined
  let parsedProf: Record<string, unknown> | undefined

  for (const ev of queried.events) {
    try {
      const p = JSON.parse(ev.content) as Record<string, unknown>
      if (
        p["schema"] !== "openagents.sovereign-profile.v2" &&
        p["schema"] !== "openagents.sovereign-profile.v1"
      ) {
        continue
      }
      if (targetPubkey && ev.pubkey === targetPubkey) {
        chosenProfileEv = ev
        parsedProf = p
        break
      }
      const role = String(p["role"] ?? "").toLowerCase()
      const name = String(p["name"] ?? "").toLowerCase()
      if (!targetPubkey && (role === "trace_data_broker" || name === "dave")) {
        chosenProfileEv = ev
        parsedProf = p
        break
      }
    } catch {
      continue
    }
  }

  if (!chosenProfileEv || !parsedProf) {
    if (queried.connectedRelays.length === 0) {
      const proxyInUse =
        queried.failedRelays.some((f) => f.isProxyError) ||
        relayUrls.some((u) => selectRelayProxyUrl(u, env) !== undefined)
      const detail = summarizeRelayFailureErrors(queried.failedRelays)
      throw new Error(
        proxyInUse
          ? `Could not connect to any Nostr relay through proxy (0/${relayUrls.length} relays connected; check HTTPS_PROXY / proxy allowlist): ${detail}`
          : `Could not connect to any Nostr relay (0/${relayUrls.length} relays connected): ${detail}`
      )
    }
    throw new Error(
      `Connected to ${queried.connectedRelays.length}/${relayUrls.length} Nostr relays (${queried.connectedRelays.join(", ")}), but Sovereign Agent Dave (kind:38000 trace_data_broker) is not announcing on any connected relay.`
    )
  }

  const davePubkeyHex = chosenProfileEv.pubkey
  const followUp = await queryRelaysDeduplicated(
    relayUrls,
    [
      { kinds: [SOV_KIND_TREASURY], "#p": [davePubkeyHex], limit: 5 },
      { authors: [davePubkeyHex], kinds: [NIP65_KIND_RELAY_LIST, NIP_MKT_KIND_HEAD], limit: 10 }
    ],
    opts?.timeoutMs ?? 5_000,
    env
  )

  const treasuryEv = followUp.events.find((e) => e.kind === SOV_KIND_TREASURY)
  let verifiedBalanceSats = 0
  let sparkAddress: string | null =
    typeof parsedProf["sparkAddress"] === "string" ? parsedProf["sparkAddress"] : null
  if (treasuryEv) {
    try {
      const stmt = JSON.parse(treasuryEv.content) as Record<string, unknown>
      if (typeof stmt["balanceSats"] === "number") verifiedBalanceSats = stmt["balanceSats"]
      if (typeof stmt["sparkAddress"] === "string") sparkAddress = stmt["sparkAddress"]
    } catch {
      // ignore malformed statement
    }
  }

  const nip65Ev = followUp.events.find((e) => e.kind === NIP65_KIND_RELAY_LIST)
  const nip65Relays = nip65Ev
    ? nip65Ev.tags
        .filter((t) => t[0] === "r" && typeof t[1] === "string")
        .map((t) => t[1]!.replace(/\/+$/, ""))
    : []

  const mktEv = followUp.events.find((e) => e.kind === NIP_MKT_KIND_HEAD)
  const activeDemandTags = mktEv
    ? mktEv.tags.filter((t) => t[0] === "t" && typeof t[1] === "string").map((t) => t[1]!)
    : []

  return {
    davePubkeyHex,
    daveNpub: pubkeyHexToNpub(davePubkeyHex),
    name: String(parsedProf["name"] ?? "Dave"),
    about: String(parsedProf["about"] ?? "Autonomous Bitcoin Trace Data Broker"),
    taprootAddress: String(parsedProf["taprootAddress"] ?? ""),
    sparkAddress,
    verifiedBalanceSats,
    nip65Relays: nip65Relays.length > 0 ? nip65Relays : relayUrls,
    activeDemandTags,
    respondingRelays: Array.from(new Set([...queried.respondingRelays, ...followUp.respondingRelays])),
    profileEventId: chosenProfileEv.id,
    treasuryEventId: treasuryEv?.id ?? null
  }
}

export async function negotiateWithDaveOnNostr(opts: {
  readonly sellerPrivateKeyHex: string
  readonly sellerPubkeyHex: string
  readonly sellerSparkAddress?: string | undefined
  readonly sellerMessage: string
  readonly visibility: TraceVisibility
  readonly attribution?: TraceAttribution | undefined
  readonly traces: ReadonlyArray<TraceValuationDescriptorV1>
  readonly davePubkeyHex?: string | undefined
  readonly relayUrls?: ReadonlyArray<string> | undefined
  readonly timeoutMs?: number | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}): Promise<DaveNegotiationOffer> {
  const baseRelays = resolveDaveRelayUrls(opts.relayUrls)
  const discovered = opts.davePubkeyHex
    ? { davePubkeyHex: opts.davePubkeyHex.toLowerCase(), nip65Relays: baseRelays }
    : await discoverDaveOnNostr({ relayUrls: baseRelays, timeoutMs: 5_000, env: opts.env })

  const activeRelays = Array.from(new Set([...discovered.nip65Relays, ...baseRelays]))
  const sessionId = `davesess_${crypto.randomUUID().slice(0, 12)}`
  const convKey = nip44DeriveConversationKey(opts.sellerPrivateKeyHex, discovered.davePubkeyHex)
  const reqPlain = JSON.stringify({
    schema: "openagents.dave-trace-market.v1",
    type: "dave.negotiate.req.v1",
    sessionId,
    sellerMessage: opts.sellerMessage,
    visibility: opts.visibility,
    ...(opts.attribution ? { attribution: opts.attribution } : {}),
    ...(opts.sellerSparkAddress ? { sellerSparkAddress: opts.sellerSparkAddress } : {}),
    traces: opts.traces
  })
  const ciphertext = nip44EncryptV2(convKey, reqPlain)
  convKey.fill(0)

  const signedReq = signNostrEvent(
    {
      pubkey: opts.sellerPubkeyHex,
      created_at: Math.floor(Date.now() / 1000),
      kind: DAVE_NOSTR_WIRE_KIND,
      tags: [
        ["p", discovered.davePubkeyHex],
        ["t", DAVE_NOSTR_WIRE_TAG]
      ],
      content: ciphertext
    },
    opts.sellerPrivateKeyHex
  )

  const { reply, confirmedRelays } = await publishAndAwaitDaveReply<{
    readonly sessionId: string
    readonly daveAgentPubkeyHex: string
    readonly daveNpub: string
    readonly daveVerifiedBalanceSats: number
    readonly daveMessage: string
    readonly injectionDetected: boolean
    readonly appliedBonusBps: number
    readonly activeDemandMatched: ReadonlyArray<string>
    readonly quote: BrokerQuoteV1
  }>({
    relayUrls: activeRelays,
    signedRequestEvent: signedReq,
    sellerPrivateKeyHex: opts.sellerPrivateKeyHex,
    sellerPubkeyHex: opts.sellerPubkeyHex,
    davePubkeyHex: discovered.davePubkeyHex,
    sessionId,
    expectedReplyType: "dave.negotiate.res.v1",
    timeoutMs: opts.timeoutMs ?? 25_000,
    env: opts.env
  })

  return {
    sessionId: reply.sessionId,
    davePubkeyHex: reply.daveAgentPubkeyHex,
    daveNpub: reply.daveNpub,
    daveVerifiedBalanceSats: reply.daveVerifiedBalanceSats,
    daveMessage: reply.daveMessage,
    injectionDetected: reply.injectionDetected,
    appliedBonusBps: reply.appliedBonusBps,
    activeDemandMatched: reply.activeDemandMatched,
    quote: reply.quote,
    confirmedRelays
  }
}

export async function deliverTracesToDaveOnNostr(opts: {
  readonly sellerPrivateKeyHex: string
  readonly sellerPubkeyHex: string
  readonly sellerSparkAddress: string
  readonly davePubkeyHex: string
  readonly sessionId: string
  readonly quote: BrokerQuoteV1
  readonly agreementTraces: ReadonlyArray<AgreementTraceEntry>
  readonly artifacts: ReadonlyArray<{ readonly stepsDigest: string; readonly rawAtif: string }>
  readonly relayUrls?: ReadonlyArray<string> | undefined
  readonly timeoutMs?: number | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}): Promise<DaveCompletedSale> {
  const activeRelays = resolveDaveRelayUrls(opts.relayUrls)
  const signedBundle = buildAndSignTraceSaleAgreement({
    quote: opts.quote,
    sparkAddress: opts.sellerSparkAddress,
    buyerAgentPubkey: opts.davePubkeyHex,
    traces: opts.agreementTraces,
    privateKeyHex: opts.sellerPrivateKeyHex
  })
  const selfVerify = verifyTraceSaleAgreement(signedBundle.signedEvent, opts.quote)
  if (!selfVerify.ok) {
    throw new Error(`Local kind:31920 agreement verification failed: ${selfVerify.reason}`)
  }

  const wireArtifacts = opts.artifacts.map((a) => ({
    stepsDigest: a.stepsDigest,
    rawAtif:
      Buffer.byteLength(a.rawAtif, "utf8") > 16_384
        ? `oa-gzip-b64:${zlib.gzipSync(Buffer.from(a.rawAtif, "utf8")).toString("base64")}`
        : a.rawAtif
  }))

  const retryBackoffMs = [400, 1_000] as const
  let lastError: unknown
  for (let attempt = 0; attempt <= retryBackoffMs.length; attempt++) {
    const attemptSessionId = attempt === 0 ? opts.sessionId : `${opts.sessionId}:r${attempt}`
    const convKey = nip44DeriveConversationKey(opts.sellerPrivateKeyHex, opts.davePubkeyHex)
    const deliverPlain = JSON.stringify({
      schema: "openagents.dave-trace-market.v1",
      type: "dave.deliver.req.v1",
      sessionId: attemptSessionId,
      quoteId: opts.quote.quoteId,
      brokerSignature: opts.quote.brokerSignature,
      agreementEvent: signedBundle.signedEvent,
      artifacts: wireArtifacts
    })
    const deliverPlainBytes = Buffer.byteLength(deliverPlain, "utf8")
    if (deliverPlainBytes > 46_000) {
      convKey.fill(0)
      throw new Error(
        `Compressed trace delivery envelope (${deliverPlainBytes} bytes) exceeds 46,000-byte single-event Nostr NIP-44 ceiling; select a smaller trajectory or sell one trace per message.`
      )
    }
    const ciphertext = nip44EncryptV2(convKey, deliverPlain)
    convKey.fill(0)

    const signedDeliver = signNostrEvent(
      {
        pubkey: opts.sellerPubkeyHex,
        created_at: Math.floor(Date.now() / 1000),
        kind: DAVE_NOSTR_WIRE_KIND,
        tags: [
          ["p", opts.davePubkeyHex.toLowerCase()],
          ["t", DAVE_NOSTR_WIRE_TAG]
        ],
        content: ciphertext
      },
      opts.sellerPrivateKeyHex
    )

    try {
      const { reply, confirmedRelays } = await publishAndAwaitDaveReply<{
        readonly sessionId: string
        readonly ok: true
        readonly daveMessage: string
        readonly receipt: SaleSettlementReceiptV1
        readonly daveRemainingBalanceSats: number
      }>({
        relayUrls: activeRelays,
        signedRequestEvent: signedDeliver,
        sellerPrivateKeyHex: opts.sellerPrivateKeyHex,
        sellerPubkeyHex: opts.sellerPubkeyHex,
        davePubkeyHex: opts.davePubkeyHex.toLowerCase(),
        sessionId: attemptSessionId,
        expectedReplyType: "dave.deliver.res.v1",
        timeoutMs: opts.timeoutMs ?? 35_000,
        env: opts.env
      })

      return {
        sessionId: reply.sessionId,
        receipt: reply.receipt,
        daveMessage: reply.daveMessage,
        daveRemainingBalanceSats: reply.daveRemainingBalanceSats,
        agreementEventId: signedBundle.signedEvent.id,
        sellerNpub: signedBundle.sellerNpub,
        sellerSparkAddress: opts.sellerSparkAddress,
        confirmedRelays
      }
    } catch (err) {
      lastError = err
      const msg = err instanceof Error ? err.message : String(err)
      const isTransientSighashRace = /spend_sighash_mismatch/i.test(msg)
      if (!isTransientSighashRace || attempt >= retryBackoffMs.length) {
        throw err
      }
      await new Promise((resolve) => setTimeout(resolve, retryBackoffMs[attempt]))
    }
  }
  throw lastError
}

export function formatDaveOfferCard(offer: DaveNegotiationOffer): string {
  const accepted = offer.quote.perTraceOffers.filter((o) => o.accepted)
  return [
    `╭─ Sovereign Agent #4 · Dave (Trace Data Broker) ──────────────────`,
    `│ Dave npub:         ${offer.daveNpub}`,
    `│ Verified Treasury: ₿ ${offer.daveVerifiedBalanceSats} sats (2-of-3 FROSTR + Spark L2)`,
    `│ Quote ID:          ${offer.quote.quoteId}`,
    `│ Traces Accepted:   ${accepted.length}/${offer.quote.perTraceOffers.length} (ATIF-v2.0 tripwire clean)`,
    `│ License Terms:     ${offer.quote.visibility} (${offer.quote.visibility === "public" ? "CC-BY-4.0 +25%" : "OpenAgents private training/eval"}) · ${offer.quote.termsVersion}`,
    `│ Negotiated Offer:  ₿ ${offer.quote.totalPayoutSats} sats (0 Spark L2 fees · +${(offer.appliedBonusBps / 100).toFixed(0)}% demand bonus)`,
    `│ Relays Confirmed:  ${offer.confirmedRelays.join(", ") || "connected pool"}`,
    `╰─ Dave: "${offer.daveMessage}"`
  ].join("\n")
}
