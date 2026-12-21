/**
 * NostrFace NIP-35 (`kind:2003`) & Swarm Health (`kind:2005`) Client Discovery
 * + Unified PirateFace -> NostrFace SwarmLocator fallback resolver.
 *
 * Shared by `@openagentsinc/agent` (`PsionicModelStore`), Psionic Code, and OpenAgents Desktop
 * so model downloads resolve BEP 52 locators from PirateFace REST first, then fall back to
 * decentralized NostrFace relays (`wss://relay.nostrface.co`, `wss://relay2.nostrface.co`).
 */
import { createHash } from "node:crypto"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { Effect } from "effect"
import { makeDeferredPromise, startCancellableDeadline } from "../sovereign/asyncRuntime.ts"
import type { SwarmLocator } from "./catalog.ts"
import { PirateFaceClient } from "./piratefaceClient.ts"

export const NOSTRFACE_MODEL_KIND = 2003 as const
export const NOSTRFACE_HEALTH_KIND = 2005 as const
export const NOSTRFACE_SCRAPE_SOURCE = "tracker-scrape" as const

export const DEFAULT_NOSTRFACE_RELAYS: readonly string[] = [
  "wss://relay.nostrface.co",
  "wss://relay2.nostrface.co"
]

export const DEFAULT_NOSTRFACE_TRACKERS: readonly string[] = [
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://exodus.desync.com:6969/announce"
]

export interface NostrFaceWebSocketLike {
  send(data: string): void
  close(): void
  addEventListener?:
    | ((type: string, listener: (ev: { readonly data?: unknown }) => void) => void)
    | undefined
  onopen?: ((ev: { readonly data?: unknown }) => void) | null | undefined
  onmessage?: ((ev: { readonly data?: unknown }) => void) | null | undefined
  onerror?: ((ev: { readonly data?: unknown }) => void) | null | undefined
  onclose?: ((ev: { readonly data?: unknown }) => void) | null | undefined
}

export type NostrFaceWebSocketFactory = (url: string) => NostrFaceWebSocketLike

export interface NostrFaceFileTag {
  readonly path: string
  readonly length: number
  readonly piecesRoot?: string | undefined
  readonly sha256?: string | undefined
}

export interface NostrFaceModelListing {
  readonly eventId: string
  readonly pubkey: string
  readonly createdAt: number
  readonly repoId: string
  readonly title: string
  readonly btih: string
  readonly btmh?: string | undefined
  readonly totalBytes: number
  readonly trackers: readonly string[]
  readonly files: readonly NostrFaceFileTag[]
}

export interface NostrFaceLookupOptions {
  readonly relays?: readonly string[] | undefined
  readonly timeoutMs?: number | undefined
  readonly limit?: number | undefined
  readonly webSocketFactory?: NostrFaceWebSocketFactory | undefined
}

const HEX_40_RE = /^[0-9a-f]{40}$/
const HEX_64_RE = /^[0-9a-f]{64}$/
const HEX_128_RE = /^[0-9a-f]{128}$/
const UINT_RE = /^\d+$/
const REPO_ID_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export function computeNip01EventId(event: {
  readonly pubkey: string
  readonly created_at: number
  readonly kind: number
  readonly tags: readonly (readonly string[])[]
  readonly content: string
}): string {
  const preimage = JSON.stringify([
    0,
    event.pubkey,
    event.created_at,
    event.kind,
    event.tags,
    event.content
  ])
  return createHash("sha256").update(preimage, "utf8").digest("hex")
}

export function parseNostrFaceKind2003Event(raw: unknown): NostrFaceModelListing | null {
  if (!isRecord(raw)) return null
  const id = typeof raw["id"] === "string" ? raw["id"].toLowerCase() : ""
  const pubkey = typeof raw["pubkey"] === "string" ? raw["pubkey"].toLowerCase() : ""
  const sig = typeof raw["sig"] === "string" ? raw["sig"].toLowerCase() : ""
  const kind = raw["kind"]
  const createdAt = raw["created_at"]
  const content = raw["content"]
  const rawTags = raw["tags"]

  if (
    kind !== NOSTRFACE_MODEL_KIND ||
    !HEX_64_RE.test(id) ||
    !HEX_64_RE.test(pubkey) ||
    !HEX_128_RE.test(sig) ||
    typeof createdAt !== "number" ||
    !Number.isInteger(createdAt) ||
    createdAt < 0 ||
    typeof content !== "string" ||
    !Array.isArray(rawTags)
  ) {
    return null
  }

  const tags: Array<readonly string[]> = []
  for (const row of rawTags) {
    if (!Array.isArray(row) || row.some((c) => typeof c !== "string")) return null
    tags.push(row as readonly string[])
  }

  if (computeNip01EventId({ pubkey, created_at: createdAt, kind, tags, content }) !== id) {
    return null
  }

  let repoId = ""
  let title = ""
  let btih = ""
  let btmh: string | undefined
  let explicitSize: number | null = null
  const trackers: string[] = []
  const files: Array<{ path: string; length: number; piecesRoot?: string; sha256?: string }> = []

  for (const tag of tags) {
    const [k, v1, v2, v3] = tag
    if (!k || v1 === undefined) continue
    if (k === "d" && !repoId && REPO_ID_RE.test(v1)) {
      repoId = v1
    } else if ((k === "title" || k === "t") && !title) {
      title = v1
    } else if (k === "x" && !btih && HEX_40_RE.test(v1.toLowerCase())) {
      btih = v1.toLowerCase()
    } else if (k === "i" && !btmh && v1.toLowerCase().startsWith("btmh:1220")) {
      const candidate = v1.slice(9).toLowerCase()
      if (HEX_64_RE.test(candidate)) btmh = candidate
    } else if (k === "size" && explicitSize === null && UINT_RE.test(v1)) {
      const n = Number(v1)
      if (Number.isSafeInteger(n) && n >= 0) explicitSize = n
    } else if (
      k === "tracker" &&
      (v1.startsWith("udp://") || v1.startsWith("http://") || v1.startsWith("https://")) &&
      !trackers.includes(v1)
    ) {
      trackers.push(v1)
    } else if (k === "file" && v2 !== undefined && v1.length > 0 && UINT_RE.test(v2)) {
      const length = Number(v2)
      if (Number.isSafeInteger(length) && length >= 0) {
        const pr =
          v3 !== undefined && HEX_64_RE.test(v3.toLowerCase()) ? v3.toLowerCase() : undefined
        files.push({ path: v1, length, ...(pr ? { piecesRoot: pr } : {}) })
      }
    } else if (k === "sha256" && v2 !== undefined && HEX_64_RE.test(v2.toLowerCase())) {
      const target = files.find((f) => f.path === v1)
      if (target) target.sha256 = v2.toLowerCase()
    }
  }

  if (!repoId || !btih) return null
  const sumBytes = files.reduce((acc, f) => acc + f.length, 0)
  return {
    eventId: id,
    pubkey,
    createdAt,
    repoId,
    title: title || repoId,
    btih,
    ...(btmh ? { btmh } : {}),
    totalBytes: explicitSize ?? sumBytes,
    trackers,
    files
  }
}

const defaultWsFactory: NostrFaceWebSocketFactory | undefined =
  typeof globalThis.WebSocket === "function"
    ? (url: string) => new globalThis.WebSocket(url) as unknown as NostrFaceWebSocketLike
    : undefined

function queryRelayForKind2003(
  relayUrl: string,
  limit: number,
  timeoutMs: number,
  wsFactory: NostrFaceWebSocketFactory
): Promise<readonly unknown[]> {
  const { promise, resolve } = makeDeferredPromise<readonly unknown[]>()
  const events: unknown[] = []
  let settled = false
  let ws: NostrFaceWebSocketLike
  try {
    ws = wsFactory(relayUrl)
  } catch (err) {
    recordNonFatalError("sidecars/nostrfaceClient", err, `wsFactory:${relayUrl}`)
    resolve(events)
    return promise
  }
  const subId = `oa-nf-${Math.random().toString(36).slice(2, 10)}`
  const finish = () => {
    if (settled) return
    settled = true
    timer.cancel()
    try {
      ws.send(JSON.stringify(["CLOSE", subId]))
    } catch (err) {
      recordNonFatalError("sidecars/nostrfaceClient", err, "ws-send-close")
    }
    try {
      ws.close()
    } catch (err) {
      recordNonFatalError("sidecars/nostrfaceClient", err, "ws-close")
    }
    resolve(events)
  }
  const timer = startCancellableDeadline(timeoutMs, finish)
  const onOpen = () => {
    try {
      ws.send(JSON.stringify(["REQ", subId, { kinds: [NOSTRFACE_MODEL_KIND], limit }]))
    } catch (err) {
      recordNonFatalError("sidecars/nostrfaceClient", err, "ws-send-req")
      finish()
    }
  }
  const onMessage = (ev: { readonly data?: unknown }) => {
    try {
      const text = typeof ev.data === "string" ? ev.data : String(ev.data ?? "")
      const frame = JSON.parse(text) as unknown
      if (!Array.isArray(frame)) return
      if (frame[0] === "EVENT" && frame[1] === subId && frame[2] !== undefined) {
        events.push(frame[2])
      } else if (frame[0] === "EOSE" && frame[1] === subId) {
        finish()
      }
    } catch (err) {
      recordNonFatalError("sidecars/nostrfaceClient", err, "ws-message-parse")
    }
  }
  if (typeof ws.addEventListener === "function") {
    ws.addEventListener("open", onOpen)
    ws.addEventListener("message", onMessage)
    ws.addEventListener("error", finish)
    ws.addEventListener("close", finish)
  } else {
    ws.onopen = onOpen
    ws.onmessage = onMessage
    ws.onerror = finish
    ws.onclose = finish
  }
  return promise
}

async function queryNostrFaceModelListingsAsync(
  opts: NostrFaceLookupOptions = {}
): Promise<readonly NostrFaceModelListing[]> {
  const relays = (opts.relays ?? DEFAULT_NOSTRFACE_RELAYS)
    .map((u) => u.trim())
    .filter(
      (u) =>
        u.startsWith("wss://") || u.startsWith("ws://127.0.0.1:") || u.startsWith("ws://localhost:")
    )
  const wsFactory = opts.webSocketFactory ?? defaultWsFactory
  if (relays.length === 0 || !wsFactory) return []

  const timeoutMs = Math.max(200, Math.min(8_000, Math.trunc(opts.timeoutMs ?? 2_000)))
  const limit = Math.max(1, Math.min(500, Math.trunc(opts.limit ?? 200)))
  const batches = await Promise.all(
    relays.map((u) => queryRelayForKind2003(u, limit, timeoutMs, wsFactory))
  )

  const seen = new Set<string>()
  const listings: NostrFaceModelListing[] = []
  for (const batch of batches) {
    for (const raw of batch) {
      const parsed = parseNostrFaceKind2003Event(raw)
      if (parsed && !seen.has(parsed.eventId)) {
        seen.add(parsed.eventId)
        listings.push(parsed)
      }
    }
  }
  listings.sort((a, b) => b.createdAt - a.createdAt)
  return listings
}

function matchSwarmLocatorInListings(
  normalizedSha256: string,
  listings: readonly NostrFaceModelListing[]
): SwarmLocator | undefined {
  for (const listing of listings) {
    for (const file of listing.files) {
      if (file.sha256 !== normalizedSha256) continue
      const piecesRoot = file.piecesRoot ?? listing.btmh
      if (!piecesRoot || !HEX_64_RE.test(piecesRoot)) continue
      return {
        piecesRoot,
        ...(listing.btmh ? { infohashV2: listing.btmh } : {}),
        repoInfohashV1: listing.btih,
        pathInRepoTorrent: file.path
      } satisfies SwarmLocator
    }
  }
  return undefined
}

export function queryNostrFaceModelListings(
  opts: NostrFaceLookupOptions = {}
): Effect.Effect<readonly NostrFaceModelListing[]> {
  return Effect.promise(() => queryNostrFaceModelListingsAsync(opts))
}

export const resolveSwarmLocatorViaNostrFaceEffect = Effect.fn("NostrFace.resolveSwarmLocator")(
  function* (sha256: string, opts: NostrFaceLookupOptions = {}) {
    const normalized = sha256.trim().toLowerCase()
    if (!HEX_64_RE.test(normalized)) return undefined

    const listings = yield* queryNostrFaceModelListings(opts)
    return matchSwarmLocatorInListings(normalized, listings)
  }
)

/**
 * Resolve a BEP 52 `SwarmLocator` for a file SHA-256 directly from NostrFace `kind:2003` relays.
 */
export async function resolveSwarmLocatorViaNostrFace(
  sha256: string,
  opts: NostrFaceLookupOptions = {}
): Promise<SwarmLocator | undefined> {
  const normalized = sha256.trim().toLowerCase()
  if (!HEX_64_RE.test(normalized)) return undefined

  const listings = await queryNostrFaceModelListingsAsync(opts)
  return matchSwarmLocatorInListings(normalized, listings)
}

export interface UnifiedSwarmLocatorOptions {
  readonly sha256?: string | undefined
  readonly existingSwarm?: SwarmLocator | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly fetchFn?: typeof fetch | undefined
  readonly nostrfaceRelays?: readonly string[] | undefined
  readonly nostrfaceWebSocketFactory?: NostrFaceWebSocketFactory | undefined
  readonly timeoutMs?: number | undefined
}

/**
 * Resolve a BEP 52 `SwarmLocator` using the 3-tier decentralized chain:
 * 1. Pinned catalog `existingSwarm` (0 ms, offline-safe)
 * 2. PirateFace REST `POST /api/files/by-sha256` + `GET /api/files/<piecesRoot>`
 * 3. NostrFace NIP-35 `kind:2003` WebSocket relays (`wss://relay.nostrface.co`, `wss://relay2.nostrface.co`)
 */
export async function resolveSwarmLocatorWithFallback(
  opts: UnifiedSwarmLocatorOptions
): Promise<SwarmLocator | undefined> {
  if (opts.existingSwarm?.piecesRoot && HEX_64_RE.test(opts.existingSwarm.piecesRoot)) {
    return opts.existingSwarm
  }
  const sha = opts.sha256?.trim().toLowerCase()
  if (!sha || !HEX_64_RE.test(sha)) return undefined

  const env = opts.env ?? process.env
  if (env["OPENAGENTS_SWARM_DISABLE"] === "1") return undefined

  const timeoutMs = opts.timeoutMs ?? 2_500

  // Tier 2: PirateFace REST lookup
  try {
    const pfBase = env["PIRATEFACE_API_URL"]?.trim()
    const client = new PirateFaceClient({
      ...(pfBase ? { baseUrl: pfBase } : {}),
      ...(opts.fetchFn ? { fetchImpl: opts.fetchFn } : {}),
      lookupTimeoutMs: timeoutMs
    })
    const bySha = await client.lookupBySha256([sha])
    const hits = bySha[sha] ?? []
    const first = hits[0]
    if (first?.root && HEX_64_RE.test(first.root.toLowerCase())) {
      const piecesRoot = first.root.toLowerCase()
      let infohashV2: string | undefined
      try {
        const detail = await client.lookupFileSwarm(piecesRoot)
        if (detail?.infohashV2 && HEX_64_RE.test(detail.infohashV2.toLowerCase())) {
          infohashV2 = detail.infohashV2.toLowerCase()
        }
      } catch {
        // piecesRoot + repoInfohashV1 still sufficient
      }
      return {
        piecesRoot,
        ...(infohashV2 ? { infohashV2 } : {}),
        ...(first.infohash && HEX_40_RE.test(first.infohash.toLowerCase())
          ? { repoInfohashV1: first.infohash.toLowerCase() }
          : {}),
        ...(first.path ? { pathInRepoTorrent: first.path } : {})
      }
    }
  } catch {
    // PirateFace offline/unreachable -> fall through to NostrFace relays
  }

  // Tier 3: NostrFace NIP-35 kind:2003 relay discovery
  const envRelays = env["OA_NOSTRFACE_RELAYS"]?.trim()
  if (envRelays?.toLowerCase() === "off") return undefined
  const relays =
    opts.nostrfaceRelays ??
    (envRelays
      ? envRelays
          .split(",")
          .map((r) => r.trim())
          .filter(Boolean)
      : DEFAULT_NOSTRFACE_RELAYS)

  try {
    return await resolveSwarmLocatorViaNostrFace(sha, {
      relays,
      timeoutMs,
      webSocketFactory: opts.nostrfaceWebSocketFactory
    })
  } catch {
    return undefined
  }
}
