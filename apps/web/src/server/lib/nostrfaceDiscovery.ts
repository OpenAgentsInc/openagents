/**
 * NostrFace NIP-35 (`kind:2003`) & Swarm Health (`kind:2005`) Relay Discovery (#14704).
 *
 * Provides decentralized BitTorrent BEP 52 model discovery and tracker-scrape health
 * fallback alongside PirateFace's HTTP API (`/api/mesh/pirateface/*`) over a shared
 * `btih` + `btmh` hybrid swarm.
 */
import { createHash } from "node:crypto"
import { Effect } from "effect"
import type { NostrWebSocketLike, WebSocketFactory } from "./nostrRelayPublisher.ts"

export const NOSTRFACE_MODEL_KIND = 2003 as const
export const NOSTRFACE_HEALTH_KIND = 2005 as const
export const NOSTRFACE_SCRAPE_SOURCE = "tracker-scrape" as const
export const NOSTRFACE_INTEROP_SCHEMA_ID = "openagents.nostrface.nip35-interop.v1" as const

export const DEFAULT_NOSTRFACE_RELAYS: ReadonlyArray<string> = [
  "wss://relay.nostrface.co",
  "wss://relay2.nostrface.co"
]

export const DEFAULT_NOSTRFACE_TRACKERS: ReadonlyArray<string> = [
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://open.stealth.si:80/announce",
  "udp://tracker.torrent.eu.org:451/announce",
  "udp://exodus.desync.com:6969/announce"
]

export type NostrFaceHealthClass = "endangered" | "vulnerable" | "immortal"

export interface NostrFaceFileEntry {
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
  readonly modelType: "model" | "dataset"
  readonly totalBytes: number
  readonly revision?: string | undefined
  readonly license?: string | undefined
  readonly trackers: ReadonlyArray<string>
  readonly files: ReadonlyArray<NostrFaceFileEntry>
}

export interface NostrFaceHealthReport {
  readonly eventId: string
  readonly pubkey: string
  readonly createdAt: number
  readonly btih: string
  readonly btmh?: string | undefined
  readonly repoId?: string | undefined
  readonly seeders: number
  readonly leechers: number
  readonly completed: number
  readonly health: NostrFaceHealthClass
}

export interface NostrFaceResolvedHealth {
  readonly report: NostrFaceHealthReport
  readonly trusted: boolean
}

export interface NostrFaceRelayQueryOptions {
  readonly relays?: ReadonlyArray<string> | undefined
  readonly timeoutMs?: number | undefined
  readonly limit?: number | undefined
  readonly trustedPubkeys?: ReadonlySet<string> | undefined
  readonly webSocketFactory?: WebSocketFactory | undefined
}

export interface NostrFaceDiscoverySnapshot {
  readonly listings: ReadonlyArray<NostrFaceModelListing>
  readonly healthByBtih: ReadonlyMap<string, NostrFaceResolvedHealth>
  readonly queriedRelays: number
  readonly respondedRelays: number
}

const HEX_40_RE = /^[0-9a-f]{40}$/
const HEX_64_RE = /^[0-9a-f]{64}$/
const HEX_128_RE = /^[0-9a-f]{128}$/
const UINT_RE = /^\d+$/
const REPO_ID_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export const classifyNostrFaceHealth = (seeders: number): NostrFaceHealthClass => {
  const s = Number.isFinite(seeders) ? seeders : 0
  if (s >= 10) return "immortal"
  if (s >= 3) return "vulnerable"
  return "endangered"
}

export const computeNip01EventId = (event: {
  readonly pubkey: string
  readonly created_at: number
  readonly kind: number
  readonly tags: ReadonlyArray<ReadonlyArray<string>>
  readonly content: string
}): string => {
  const preimage = JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content])
  return createHash("sha256").update(preimage, "utf8").digest("hex")
}

interface VerifiedBaseEvent {
  readonly id: string
  readonly pubkey: string
  readonly created_at: number
  readonly kind: number
  readonly tags: ReadonlyArray<ReadonlyArray<string>>
  readonly content: string
  readonly sig: string
}

const parseAndCheckNip01Base = (raw: unknown): VerifiedBaseEvent | null => {
  if (!isPlainRecord(raw)) return null
  const id = typeof raw["id"] === "string" ? raw["id"].toLowerCase() : ""
  const pubkey = typeof raw["pubkey"] === "string" ? raw["pubkey"].toLowerCase() : ""
  const sig = typeof raw["sig"] === "string" ? raw["sig"].toLowerCase() : ""
  const kind = raw["kind"]
  const createdAt = raw["created_at"]
  const content = raw["content"]
  const rawTags = raw["tags"]

  if (!HEX_64_RE.test(id) || !HEX_64_RE.test(pubkey) || !HEX_128_RE.test(sig)) return null
  if (typeof kind !== "number" || !Number.isInteger(kind)) return null
  if (typeof createdAt !== "number" || !Number.isInteger(createdAt) || createdAt < 0) return null
  if (typeof content !== "string" || !Array.isArray(rawTags)) return null

  const tags: Array<ReadonlyArray<string>> = []
  for (const row of rawTags) {
    if (!Array.isArray(row) || row.some((cell) => typeof cell !== "string")) return null
    tags.push(row as ReadonlyArray<string>)
  }

  const computed = computeNip01EventId({
    pubkey,
    created_at: createdAt,
    kind,
    tags,
    content
  })
  if (computed !== id) return null
  return { id, pubkey, created_at: createdAt, kind, tags, content, sig }
}

export const parseNostrFaceModelEvent = (raw: unknown): NostrFaceModelListing | null => {
  const ev = parseAndCheckNip01Base(raw)
  if (!ev || ev.kind !== NOSTRFACE_MODEL_KIND) return null

  let repoId = ""
  let title = ""
  let legacyTitle = ""
  let btih = ""
  let btmh: string | undefined
  let modelType: "model" | "dataset" = "model"
  let explicitSize: number | null = null
  let revision: string | undefined
  let license: string | undefined
  const trackers: Array<string> = []
  const files: Array<{ path: string; length: number; piecesRoot?: string; sha256?: string }> = []

  for (const tag of ev.tags) {
    const [k, v1, v2, v3] = tag
    if (!k || v1 === undefined) continue
    if (k === "d" && !repoId && REPO_ID_RE.test(v1)) {
      repoId = v1
    } else if (k === "title" && !title) {
      title = v1
    } else if (k === "t" && !legacyTitle) {
      legacyTitle = v1
    } else if (k === "x" && !btih && HEX_40_RE.test(v1.toLowerCase())) {
      btih = v1.toLowerCase()
    } else if (k === "i" && !btmh && v1.toLowerCase().startsWith("btmh:1220")) {
      const candidate = v1.slice(9).toLowerCase()
      if (HEX_64_RE.test(candidate)) btmh = candidate
    } else if (k === "type" && (v1 === "model" || v1 === "dataset")) {
      modelType = v1
    } else if (k === "revision" && !revision && v1.length > 0) {
      revision = v1
    } else if (k === "license" && !license && v1.length > 0) {
      license = v1
    } else if (k === "size" && explicitSize === null && UINT_RE.test(v1)) {
      const parsed = Number(v1)
      if (Number.isSafeInteger(parsed) && parsed >= 0) explicitSize = parsed
    } else if (
      k === "tracker" &&
      (v1.startsWith("udp://") || v1.startsWith("http://") || v1.startsWith("https://")) &&
      !trackers.includes(v1)
    ) {
      trackers.push(v1)
    } else if (k === "file" && v2 !== undefined && v1.length > 0 && UINT_RE.test(v2)) {
      const length = Number(v2)
      if (Number.isSafeInteger(length) && length >= 0) {
        const pr = v3 !== undefined && HEX_64_RE.test(v3.toLowerCase()) ? v3.toLowerCase() : undefined
        files.push({ path: v1, length, ...(pr ? { piecesRoot: pr } : {}) })
      }
    } else if (k === "sha256" && v2 !== undefined && HEX_64_RE.test(v2.toLowerCase())) {
      const digest = v2.toLowerCase()
      const target = files.find((f) => f.path === v1)
      if (target) target.sha256 = digest
    }
  }

  if (!repoId || !btih) return null
  const sumBytes = files.reduce((acc, f) => acc + f.length, 0)
  return {
    eventId: ev.id,
    pubkey: ev.pubkey,
    createdAt: ev.created_at,
    repoId,
    title: title || legacyTitle || repoId,
    btih,
    ...(btmh ? { btmh } : {}),
    modelType,
    totalBytes: explicitSize ?? sumBytes,
    ...(revision ? { revision } : {}),
    ...(license ? { license } : {}),
    trackers,
    files
  }
}

export const parseNostrFaceHealthEvent = (raw: unknown): NostrFaceHealthReport | null => {
  const ev = parseAndCheckNip01Base(raw)
  if (!ev || ev.kind !== NOSTRFACE_HEALTH_KIND) return null

  let hasScrapeSource = false
  let btih = ""
  let btmh: string | undefined
  let repoId: string | undefined
  let seeders = -1
  let leechers = -1
  let completed = -1

  for (const tag of ev.tags) {
    const [k, v1] = tag
    if (!k || v1 === undefined) continue
    if (k === "source" && v1 === NOSTRFACE_SCRAPE_SOURCE) {
      hasScrapeSource = true
    } else if (k === "x" && !btih && HEX_40_RE.test(v1.toLowerCase())) {
      btih = v1.toLowerCase()
    } else if (k === "i" && !btmh && v1.toLowerCase().startsWith("btmh:1220")) {
      const candidate = v1.slice(9).toLowerCase()
      if (HEX_64_RE.test(candidate)) btmh = candidate
    } else if (k === "t" && !repoId && REPO_ID_RE.test(v1)) {
      repoId = v1
    } else if (k === "seeders" && seeders < 0 && UINT_RE.test(v1)) {
      seeders = Number(v1)
    } else if (k === "leechers" && leechers < 0 && UINT_RE.test(v1)) {
      leechers = Number(v1)
    } else if (k === "completed" && completed < 0 && UINT_RE.test(v1)) {
      completed = Number(v1)
    }
  }

  if (!hasScrapeSource || !btih || seeders < 0 || leechers < 0 || completed < 0) return null
  return {
    eventId: ev.id,
    pubkey: ev.pubkey,
    createdAt: ev.created_at,
    btih,
    ...(btmh ? { btmh } : {}),
    ...(repoId ? { repoId } : {}),
    seeders,
    leechers,
    completed,
    health: classifyNostrFaceHealth(seeders)
  }
}

/** NostrFace Web-of-Trust selection: trusted followed pubkeys always beat claimed; newer wins within tier. */
export const selectLatestNostrFaceHealth = (
  reports: ReadonlyArray<NostrFaceHealthReport>,
  trustedPubkeys?: ReadonlySet<string> | undefined
): ReadonlyMap<string, NostrFaceResolvedHealth> => {
  const best = new Map<string, NostrFaceResolvedHealth>()
  for (const report of reports) {
    const trusted = trustedPubkeys !== undefined && trustedPubkeys.has(report.pubkey)
    const cur = best.get(report.btih)
    if (!cur) {
      best.set(report.btih, { report, trusted })
      continue
    }
    if (cur.trusted && !trusted) continue
    if ((!cur.trusted && trusted) || report.createdAt > cur.report.createdAt) {
      best.set(report.btih, { report, trusted })
    }
  }
  return best
}

const defaultWsFactory: WebSocketFactory | undefined =
  typeof globalThis.WebSocket === "function"
    ? (url: string) => new globalThis.WebSocket(url) as unknown as NostrWebSocketLike
    : undefined

const querySingleRelay = (
  relayUrl: string,
  limit: number,
  timeoutMs: number,
  wsFactory: WebSocketFactory
): Promise<{ readonly responded: boolean; readonly events: ReadonlyArray<unknown> }> =>
  new Promise((resolve) => {
    const events: Array<unknown> = []
    let settled = false
    let ws: NostrWebSocketLike
    try {
      ws = wsFactory(relayUrl)
    } catch {
      resolve({ responded: false, events })
      return
    }
    const subId = `oa-nf-${Math.random().toString(36).slice(2, 10)}`
    const finish = (responded: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        ws.send(JSON.stringify(["CLOSE", subId]))
      } catch {
        // ignore close send failure
      }
      try {
        ws.close()
      } catch {
        // ignore close failure
      }
      resolve({ responded, events })
    }
    const timer = setTimeout(() => finish(events.length > 0), timeoutMs)
    const onOpen = () => {
      try {
        ws.send(
          JSON.stringify([
            "REQ",
            subId,
            { kinds: [NOSTRFACE_MODEL_KIND], limit },
            { kinds: [NOSTRFACE_HEALTH_KIND], limit }
          ])
        )
      } catch {
        finish(false)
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
          finish(true)
        }
      } catch {
        // ignore malformed relay frames
      }
    }
    const onError = () => finish(events.length > 0)
    const onClose = () => finish(events.length > 0)

    if (typeof ws.addEventListener === "function") {
      ws.addEventListener("open", onOpen)
      ws.addEventListener("message", onMessage)
      ws.addEventListener("error", onError)
      ws.addEventListener("close", onClose)
    } else {
      ws.onopen = onOpen
      ws.onmessage = onMessage
      ws.onerror = onError
      ws.onclose = onClose
    }
  })

export const queryNostrFaceRelays = (
  options: NostrFaceRelayQueryOptions = {}
): Effect.Effect<NostrFaceDiscoverySnapshot> =>
  Effect.promise(async () => {
    const relays = (options.relays ?? DEFAULT_NOSTRFACE_RELAYS)
      .map((u) => u.trim())
      .filter((u) => u.startsWith("wss://") || u.startsWith("ws://127.0.0.1:") || u.startsWith("ws://localhost:"))
    const wsFactory = options.webSocketFactory ?? defaultWsFactory
    if (relays.length === 0 || !wsFactory) {
      return {
        listings: [],
        healthByBtih: new Map(),
        queriedRelays: relays.length,
        respondedRelays: 0
      }
    }
    const timeoutMs = Math.max(200, Math.min(10_000, Math.trunc(options.timeoutMs ?? 2_500)))
    const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 200)))

    const settled = await Promise.all(
      relays.map((url) => querySingleRelay(url, limit, timeoutMs, wsFactory))
    )

    const seenIds = new Set<string>()
    const listings: Array<NostrFaceModelListing> = []
    const healthReports: Array<NostrFaceHealthReport> = []
    let respondedRelays = 0

    for (const r of settled) {
      if (r.responded) respondedRelays += 1
      for (const rawEv of r.events) {
        const model = parseNostrFaceModelEvent(rawEv)
        if (model) {
          if (!seenIds.has(model.eventId)) {
            seenIds.add(model.eventId)
            listings.push(model)
          }
          continue
        }
        const health = parseNostrFaceHealthEvent(rawEv)
        if (health && !seenIds.has(health.eventId)) {
          seenIds.add(health.eventId)
          healthReports.push(health)
        }
      }
    }

    listings.sort((a, b) => b.createdAt - a.createdAt)
    return {
      listings,
      healthByBtih: selectLatestNostrFaceHealth(healthReports, options.trustedPubkeys),
      queriedRelays: relays.length,
      respondedRelays
    }
  })
