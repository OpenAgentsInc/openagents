import crypto from "node:crypto"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  executeSovereignFetch,
  makeDeferredPromise,
  startCancellableDeadline
} from "./asyncRuntime.ts"
import { bytesToHex, hexToBytes, sha256Bytes, type SignedNostrEvent } from "./credentials.ts"
import { SovereignRelayError } from "./errors.ts"
import {
  isNostrRelayLike,
  NostrRelayClient,
  type NostrFilter,
  type NostrPublishResult,
  type NostrRelayLike,
  type NostrRelayTarget,
  type NostrSubscriptionHandle
} from "./nostrRelayClient.ts"
import type { SovereignCoreEngine } from "./sovereignCoreWasm.ts"

export const NIP65_KIND_RELAY_LIST = 10002
export const NIP66_KIND_RELAY_DISCOVERY = 30166
export const NIP_VAULT_SEED_KIND = 38005

/**
 * Curated operator- and geography-diverse independent Nostr relays verified live via
 * NIP-11 (`!payment_required && !restricted_writes && min_pow_difficulty == 0`) + EOSE RTT.
 */
export const CURATED_INDEPENDENT_RELAYS: ReadonlyArray<string> = [
  "wss://offchain.pub",
  "wss://relay.primal.net",
  "wss://bitcoiner.social",
  "wss://nos.lol",
  "wss://nostr.oxtr.dev"
]

export const OPENAGENTS_PEER_RELAY = "wss://relay.openagents.com"

/**
 * Default Sovereign Agent multi-relay pool: 5 independent public relays + OpenAgents peer
 * (treated strictly as 1-of-6 peer, never a single point of failure).
 */
export const DEFAULT_SOVEREIGN_RELAY_URLS: ReadonlyArray<string> = [
  ...CURATED_INDEPENDENT_RELAYS,
  OPENAGENTS_PEER_RELAY
]

export const OUTBOX_INDEXER_RELAYS: ReadonlyArray<string> = ["wss://purplepag.es"]

export function normalizeRelayUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed.startsWith("ws://") && !trimmed.startsWith("wss://")) {
    throw new SovereignRelayError({
      relayUrl: rawUrl,
      code: "invalid_relay_scheme",
      message: `Relay URL must start with ws:// or wss://: ${rawUrl}`
    })
  }
  const u = new URL(trimmed)
  if (u.username || u.password || u.hash) {
    throw new SovereignRelayError({
      relayUrl: rawUrl,
      code: "invalid_relay_uri",
      message: `Relay URL cannot include credentials or fragments: ${rawUrl}`
    })
  }
  const pathname = u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "")
  return `${u.protocol}//${u.host.toLowerCase()}${pathname}`
}

export function isOpenAgentsOperatedRelay(relayUrl: string): boolean {
  try {
    const u = new URL(relayUrl.trim())
    const host = u.hostname.toLowerCase()
    return host === "relay.openagents.com" || host.endsWith(".openagents.com")
  } catch {
    return false
  }
}

export function isLocalLoopbackRelay(relayUrl: string): boolean {
  try {
    const u = new URL(relayUrl.trim())
    const host = u.hostname.toLowerCase()
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]"
  } catch {
    return false
  }
}

export interface Nip11RelayDocument {
  readonly name?: string | undefined
  readonly software?: string | undefined
  readonly version?: string | undefined
  readonly supportedNips?: ReadonlyArray<number> | undefined
  readonly authRequired: boolean
  readonly paymentRequired: boolean
  readonly restrictedWrites: boolean
  readonly minPowDifficulty: number
}

export interface RelayHealthProbeResult {
  readonly relayUrl: string
  readonly healthy: boolean
  readonly isOpenAgentsRelay: boolean
  readonly rttOpenMs: number
  readonly rttReadMs: number
  readonly nip11: Nip11RelayDocument | null
  readonly reason?: string | undefined
}

/**
 * Probes a relay's NIP-11 Information Document + live WebSocket REQ/EOSE round-trip,
 * rejecting paid-only, write-restricted, PoW-gated, or stalling endpoints.
 */
export async function probeRelayHealth(
  rawUrl: string,
  opts?: {
    readonly timeoutMs?: number | undefined
    readonly skipNip11?: boolean | undefined
  }
): Promise<RelayHealthProbeResult> {
  const relayUrl = normalizeRelayUrl(rawUrl)
  const timeoutMs = opts?.timeoutMs ?? 5_000
  const isOa = isOpenAgentsOperatedRelay(relayUrl)
  const isLocal = isLocalLoopbackRelay(relayUrl)

  let nip11: Nip11RelayDocument | null = null
  if (!isLocal && !opts?.skipNip11) {
    try {
      const httpUrl = relayUrl.replace(/^wss:/, "https:").replace(/^ws:/, "http:")
      const res = await executeSovereignFetch(httpUrl, {
        headers: { Accept: "application/nostr+json" },
        signal: AbortSignal.timeout(Math.min(3_500, timeoutMs))
      })
      if (res.ok) {
        const body = (await res.json()) as Record<string, unknown>
        const lim =
          typeof body["limitation"] === "object" && body["limitation"] !== null
            ? (body["limitation"] as Record<string, unknown>)
            : {}
        nip11 = {
          name: typeof body["name"] === "string" ? body["name"] : undefined,
          software: typeof body["software"] === "string" ? body["software"] : undefined,
          version: typeof body["version"] === "string" ? body["version"] : undefined,
          supportedNips: Array.isArray(body["supported_nips"])
            ? body["supported_nips"].filter((n): n is number => typeof n === "number")
            : undefined,
          authRequired: lim["auth_required"] === true,
          paymentRequired: lim["payment_required"] === true,
          restrictedWrites: lim["restricted_writes"] === true,
          minPowDifficulty:
            typeof lim["min_pow_difficulty"] === "number" ? lim["min_pow_difficulty"] : 0
        }
        if (nip11.paymentRequired) {
          return {
            relayUrl,
            healthy: false,
            isOpenAgentsRelay: isOa,
            rttOpenMs: -1,
            rttReadMs: -1,
            nip11,
            reason: "payment_required"
          }
        }
        if (nip11.restrictedWrites) {
          return {
            relayUrl,
            healthy: false,
            isOpenAgentsRelay: isOa,
            rttOpenMs: -1,
            rttReadMs: -1,
            nip11,
            reason: "restricted_writes"
          }
        }
        if (nip11.minPowDifficulty > 0) {
          return {
            relayUrl,
            healthy: false,
            isOpenAgentsRelay: isOa,
            rttOpenMs: -1,
            rttReadMs: -1,
            nip11,
            reason: `pow_required_${nip11.minPowDifficulty}`
          }
        }
      }
    } catch (err) {
      recordNonFatalError("sovereign/multiRelayPool", err, `nip11-probe:${relayUrl}`)
    }
  }

  const t0 = Date.now()
  let rttOpenMs = -1
  let rttReadMs = -1
  try {
    const { promise, resolve, reject } = makeDeferredPromise<void>()
    const ws = new WebSocket(relayUrl)
    const subId = `probe-${crypto.randomUUID().slice(0, 8)}`
    const timer = startCancellableDeadline(timeoutMs, () => {
      try {
        ws.close()
      } catch (closeErr) {
        recordNonFatalError("sovereign/multiRelayPool", closeErr, "ws-probe-timeout-close")
      }
      reject(new Error("ws_probe_timeout"))
    })

    ws.addEventListener("open", () => {
      rttOpenMs = Date.now() - t0
      ws.send(JSON.stringify(["REQ", subId, { kinds: [NIP65_KIND_RELAY_LIST], limit: 1 }]))
    })

    ws.addEventListener("message", (m) => {
      try {
        const parsed = JSON.parse(String(m.data)) as ReadonlyArray<unknown>
        if (parsed[0] === "EOSE" && parsed[1] === subId) {
          rttReadMs = Date.now() - t0
          timer.cancel()
          ws.send(JSON.stringify(["CLOSE", subId]))
          ws.close()
          resolve()
        }
      } catch (parseErr) {
        recordNonFatalError("sovereign/multiRelayPool", parseErr, "ws-probe-parse")
      }
    })

    ws.addEventListener("error", () => {
      timer.cancel()
      reject(new Error("ws_probe_error"))
    })
    await promise

    return {
      relayUrl,
      healthy: true,
      isOpenAgentsRelay: isOa,
      rttOpenMs,
      rttReadMs,
      nip11
    }
  } catch (err) {
    return {
      relayUrl,
      healthy: false,
      isOpenAgentsRelay: isOa,
      rttOpenMs,
      rttReadMs,
      nip11,
      reason: err instanceof Error ? err.message : String(err)
    }
  }
}

export interface Nip65RelayEntry {
  readonly url: string
  readonly read: boolean
  readonly write: boolean
}

export function buildNip65RelayTags(
  entries: ReadonlyArray<Nip65RelayEntry>
): ReadonlyArray<Array<string>> {
  const merged = new Map<string, { read: boolean; write: boolean }>()
  for (const entry of entries) {
    const norm = normalizeRelayUrl(entry.url)
    const prev = merged.get(norm)
    merged.set(norm, {
      read: (prev?.read ?? false) || entry.read,
      write: (prev?.write ?? false) || entry.write
    })
  }
  const tags: Array<Array<string>> = []
  for (const [url, flags] of merged.entries()) {
    if (!flags.read && !flags.write) continue
    if (flags.read && flags.write) {
      tags.push(["r", url])
    } else if (flags.read) {
      tags.push(["r", url, "read"])
    } else {
      tags.push(["r", url, "write"])
    }
  }
  return tags
}

export function parseNip65RelayList(ev: SignedNostrEvent): ReadonlyArray<Nip65RelayEntry> {
  if (ev.kind !== NIP65_KIND_RELAY_LIST) return []
  const merged = new Map<string, { read: boolean; write: boolean }>()
  for (const tag of ev.tags) {
    if (tag[0] !== "r" || typeof tag[1] !== "string") continue
    let url: string
    try {
      url = normalizeRelayUrl(tag[1])
    } catch {
      continue
    }
    const marker = tag[2]
    let read = true
    let write = true
    if (marker === "read") write = false
    else if (marker === "write") read = false
    else if (marker !== undefined) continue

    const prev = merged.get(url)
    merged.set(url, {
      read: (prev?.read ?? false) || read,
      write: (prev?.write ?? false) || write
    })
    if (merged.size >= 16) break
  }
  return Array.from(merged.entries()).map(([url, flags]) => ({
    url,
    read: flags.read,
    write: flags.write
  }))
}

/**
 * Computes the canonical `ch103` event-set equality digest:
 * sorts distinct verified events by `(created_at ASC, id ASC)` and hashes
 * `uint64_be(created_at) || bytes32(id)` with SHA-256.
 */
export function computeEventSetDigest(events: ReadonlyArray<SignedNostrEvent>): string {
  const byId = new Map<string, SignedNostrEvent>()
  for (const ev of events) {
    byId.set(ev.id.toLowerCase(), ev)
  }
  const sorted = Array.from(byId.values()).sort((a, b) =>
    a.created_at !== b.created_at
      ? a.created_at - b.created_at
      : a.id.toLowerCase().localeCompare(b.id.toLowerCase())
  )
  const buf = new Uint8Array(sorted.length * 40)
  let off = 0
  for (const ev of sorted) {
    const ts = BigInt(ev.created_at)
    for (let k = 0; k < 8; k++) {
      buf[off + k] = Number((ts >> BigInt(56 - 8 * k)) & 0xffn)
    }
    buf.set(hexToBytes(ev.id), off + 8)
    off += 40
  }
  return bytesToHex(sha256Bytes(buf))
}

export interface MultiRelayPoolOptions {
  readonly relayUrls: ReadonlyArray<string>
  readonly core: SovereignCoreEngine
  readonly authSecretHex?: string | undefined
  readonly connectTimeoutMs?: number | undefined
  /** Minimum total relay `OK: true` confirmations required per write (defaults to `ceil(active/2)`). */
  readonly writeQuorum?: number | undefined
  /** Require at least N confirmations from non-OpenAgents relays when external relays are configured. */
  readonly minIndependentConfirmations?: number | undefined
  /** Allows local/in-memory unit tests to store `kind: 38005`; strictly `false` by default on public relays. */
  readonly allowNipVaultOnLoopbackOnly?: boolean | undefined
}

/**
 * Unstoppable Multi-Relay Pool (`NIP-01` + `NIP-42` + `NIP-65` Outbox):
 * - Maintains independent `NostrRelayClient` connections across diverse operators.
 * - Enforces quorum writes (`W >= ceil(N/2)` + non-OpenAgents diversity), deduplicated
 *   signature-verified reads, live reconnects, blackhole relay isolation for failover tests,
 *   and hard public-egress blocking of `kind: 38005` (`NIP-VAULT` seed backups).
 */
export class MultiRelayPool implements NostrRelayLike {
  readonly isMultiRelayPool = true
  private readonly core: SovereignCoreEngine
  private readonly authSecretHex: string | undefined
  private readonly connectTimeoutMs: number
  private readonly explicitWriteQuorum: number | undefined
  private readonly minIndependentConfirmations: number
  private readonly allowNipVaultOnLoopbackOnly: boolean
  private readonly configuredUrls: ReadonlyArray<string>
  private readonly clients = new Map<string, NostrRelayClient>()
  private readonly blackholedUrls = new Set<string>()
  private readonly activeSubscriptions = new Map<
    string,
    {
      readonly filters: ReadonlyArray<NostrFilter>
      readonly onEvent: (ev: SignedNostrEvent) => void
      readonly seenEventIds: Set<string>
      readonly handlesByUrl: Map<string, NostrSubscriptionHandle>
    }
  >()
  private closed = false

  private constructor(opts: MultiRelayPoolOptions, normalizedUrls: ReadonlyArray<string>) {
    this.core = opts.core
    this.authSecretHex = opts.authSecretHex
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 6_000
    this.explicitWriteQuorum = opts.writeQuorum
    const nonOaCount = normalizedUrls.filter(
      (u) => !isOpenAgentsOperatedRelay(u) && !isLocalLoopbackRelay(u)
    ).length
    this.minIndependentConfirmations =
      opts.minIndependentConfirmations ?? (nonOaCount >= 2 ? 2 : nonOaCount >= 1 ? 1 : 0)
    this.allowNipVaultOnLoopbackOnly = opts.allowNipVaultOnLoopbackOnly ?? true
    this.configuredUrls = normalizedUrls
  }

  static async connect(opts: MultiRelayPoolOptions): Promise<MultiRelayPool> {
    const normalized = Array.from(new Set(opts.relayUrls.map(normalizeRelayUrl)))
    if (normalized.length === 0) {
      throw new SovereignRelayError({
        relayUrl: "pool:empty",
        code: "empty_relay_pool",
        message: "MultiRelayPool requires at least 1 relay URL"
      })
    }
    const pool = new MultiRelayPool(opts, normalized)
    await pool.ensureConnectedRelays()
    if (pool.activeRelayUrls.length === 0) {
      throw new SovereignRelayError({
        relayUrl: normalized.join(","),
        code: "all_relays_unreachable",
        message: `Failed to connect to any relay in pool (${normalized.join(", ")})`
      })
    }
    return pool
  }

  get relayUrl(): string {
    return this.activeRelayUrls[0] ?? this.configuredUrls[0]!
  }

  get relayUrls(): ReadonlyArray<string> {
    return this.activeRelayUrls
  }

  get allConfiguredRelayUrls(): ReadonlyArray<string> {
    return this.configuredUrls
  }

  get activeRelayUrls(): ReadonlyArray<string> {
    return this.configuredUrls.filter((u) => {
      if (this.blackholedUrls.has(u)) return false
      const c = this.clients.get(u)
      return c !== undefined && c.isOpen
    })
  }

  /**
   * Simulates complete network loss / censorship of a relay (e.g. `wss://relay.openagents.com`)
   * by closing its socket and blocking reconnects until `restoreRelay(url)` is called.
   */
  blackholeRelay(rawUrl: string): void {
    const norm = normalizeRelayUrl(rawUrl)
    this.blackholedUrls.add(norm)
    const existing = this.clients.get(norm)
    if (existing) {
      existing.close()
      this.clients.delete(norm)
    }
  }

  async restoreRelay(rawUrl: string): Promise<void> {
    const norm = normalizeRelayUrl(rawUrl)
    this.blackholedUrls.delete(norm)
    await this.ensureConnectedRelays()
  }

  async ensureConnectedRelays(): Promise<void> {
    if (this.closed) return
    const missing = this.configuredUrls.filter((u) => {
      if (this.blackholedUrls.has(u)) return false
      const c = this.clients.get(u)
      return !c || !c.isOpen
    })
    if (missing.length === 0) return

    await Promise.all(
      missing.map(async (url) => {
        try {
          const client = await NostrRelayClient.connect(url, this.core, {
            timeoutMs: this.connectTimeoutMs,
            ...(this.authSecretHex ? { authSecretHex: this.authSecretHex } : {})
          })
          if (this.closed || this.blackholedUrls.has(url)) {
            client.close()
            return
          }
          this.clients.set(url, client)
          this.reattachSubscriptionsForRelay(url, client)
        } catch {
          this.clients.delete(url)
        }
      })
    )
  }

  private reattachSubscriptionsForRelay(url: string, client: NostrRelayClient): void {
    const reconnectSince = Math.floor(Date.now() / 1000) - 60
    for (const sub of this.activeSubscriptions.values()) {
      const prev = sub.handlesByUrl.get(url)
      if (prev) {
        try {
          prev.close()
        } catch {
          // ignore stale handle close
        }
        sub.handlesByUrl.delete(url)
      }
      try {
        const reconnectFilters = sub.filters.map((f) =>
          f.since !== undefined ? { ...f, since: Math.max(f.since, reconnectSince) } : f
        )
        const h = client.subscribe(reconnectFilters, (ev) => {
          if (sub.seenEventIds.has(ev.id)) return
          sub.seenEventIds.add(ev.id)
          if (sub.seenEventIds.size > 4_096) {
            const oldest = sub.seenEventIds.values().next().value
            if (oldest) sub.seenEventIds.delete(oldest)
          }
          sub.onEvent(ev)
        })
        sub.handlesByUrl.set(url, h)
      } catch (err) {
        recordNonFatalError("sovereign/multiRelayPool", err, `resubscribe:${url}`)
      }
    }
  }

  private assertPublicEgressAllowed(ev: SignedNostrEvent, targetUrls: ReadonlyArray<string>): void {
    if (ev.kind !== NIP_VAULT_SEED_KIND) return
    const hasPublicExternalRelay = targetUrls.some(
      (u) => !isLocalLoopbackRelay(u) && !isOpenAgentsOperatedRelay(u)
    )
    if (hasPublicExternalRelay || !this.allowNipVaultOnLoopbackOnly) {
      throw new SovereignRelayError({
        relayUrl: targetUrls.join(","),
        code: "nip_vault_public_egress_forbidden",
        message:
          "Security policy forbids broadcasting kind:38005 (NIP-VAULT seed/vault ciphertext) to third-party public relays."
      })
    }
  }

  async publishEvent(ev: SignedNostrEvent, timeoutMs = 8_000): Promise<NostrPublishResult> {
    await this.ensureConnectedRelays()
    const targets = this.configuredUrls.filter((u) => !this.blackholedUrls.has(u) && this.clients.has(u))
    this.assertPublicEgressAllowed(ev, targets)

    if (targets.length === 0) {
      return {
        accepted: false,
        message: "no_healthy_relays_in_pool",
        confirmedRelays: [],
        independentConfirmedCount: 0,
        relayReceipts: []
      }
    }

    const receipts = await Promise.all(
      targets.map(async (url) => {
        const client = this.clients.get(url)!
        const t0 = Date.now()
        try {
          const res = await client.publishEvent(ev, timeoutMs)
          return {
            relayUrl: url,
            accepted: res.accepted || res.message.startsWith("duplicate:"),
            message: res.message,
            latencyMs: Date.now() - t0
          }
        } catch (err) {
          return {
            relayUrl: url,
            accepted: false,
            message: err instanceof Error ? err.message : String(err),
            latencyMs: Date.now() - t0
          }
        }
      })
    )

    const confirmedRelays = receipts.filter((r) => r.accepted).map((r) => r.relayUrl)
    const independentConfirmedCount = confirmedRelays.filter(
      (u) => !isOpenAgentsOperatedRelay(u)
    ).length
    const requiredQuorum = Math.min(
      targets.length,
      this.explicitWriteQuorum ?? Math.max(1, Math.ceil(targets.length / 2))
    )
    const nonOaTargetsAvailable = targets.filter(
      (u) => !isOpenAgentsOperatedRelay(u) && !isLocalLoopbackRelay(u)
    ).length
    const requiredIndependent = Math.min(this.minIndependentConfirmations, nonOaTargetsAvailable)

    const accepted =
      confirmedRelays.length >= requiredQuorum && independentConfirmedCount >= requiredIndependent

    return {
      accepted,
      message: accepted
        ? `quorum_ok:${confirmedRelays.length}/${targets.length}`
        : `quorum_failed:${confirmedRelays.length}/${requiredQuorum} (independent=${independentConfirmedCount}/${requiredIndependent}): ${receipts
            .filter((r) => !r.accepted)
            .map((r) => `${r.relayUrl}=${r.message}`)
            .join("; ")}`,
      confirmedRelays,
      independentConfirmedCount,
      relayReceipts: receipts
    }
  }

  /**
   * Low-latency broadcast for ephemeral/interactive frames (such as FROSTR Bifrost `kind: 3188`):
   * fans out to all healthy relays in parallel and resolves as soon as `minAccepts` (default 1)
   * confirms `OK: true`, while letting remaining relays finish in the background for redundancy.
   */
  async publishFastAny(
    ev: SignedNostrEvent,
    minAccepts = 1,
    timeoutMs = 6_000
  ): Promise<NostrPublishResult> {
    await this.ensureConnectedRelays()
    const targets = this.configuredUrls.filter((u) => !this.blackholedUrls.has(u) && this.clients.has(u))
    this.assertPublicEgressAllowed(ev, targets)

    if (targets.length === 0) {
      return { accepted: false, message: "no_healthy_relays_in_pool", confirmedRelays: [] }
    }

    const needed = Math.min(minAccepts, targets.length)
    const { promise, resolve } = makeDeferredPromise<NostrPublishResult>()
    let settled = false
    let pending = targets.length
    const confirmed: Array<string> = []
    const errors: Array<string> = []

    for (const url of targets) {
      const client = this.clients.get(url)!
      client
        .publishEvent(ev, timeoutMs)
        .then((res) => {
          if (res.accepted || res.message.startsWith("duplicate:")) {
            confirmed.push(url)
            if (!settled && confirmed.length >= needed) {
              settled = true
              resolve({
                accepted: true,
                message: `fast_ok:${confirmed.join(",")}`,
                confirmedRelays: [...confirmed],
                independentConfirmedCount: confirmed.filter((u) => !isOpenAgentsOperatedRelay(u)).length
              })
            }
          } else {
            errors.push(`${url}:${res.message}`)
          }
        })
        .catch((err) => {
          errors.push(`${url}:${err instanceof Error ? err.message : String(err)}`)
        })
        .finally(() => {
          pending -= 1
          if (!settled && pending === 0) {
            settled = true
            resolve({
              accepted: confirmed.length >= needed,
              message:
                confirmed.length >= needed
                  ? `fast_ok:${confirmed.join(",")}`
                  : `fast_failed:${errors.join("; ")}`,
              confirmedRelays: [...confirmed],
              independentConfirmedCount: confirmed.filter((u) => !isOpenAgentsOperatedRelay(u)).length
            })
          }
        })
    }
    return await promise
  }

  subscribe(
    filters: ReadonlyArray<NostrFilter>,
    onEvent: (ev: SignedNostrEvent) => void,
    onEose?: () => void
  ): NostrSubscriptionHandle {
    const subGroupId = `mp-${crypto.randomUUID().slice(0, 12)}`
    const seenEventIds = new Set<string>()
    const handlesByUrl = new Map<string, NostrSubscriptionHandle>()
    this.activeSubscriptions.set(subGroupId, {
      filters,
      onEvent,
      seenEventIds,
      handlesByUrl
    })
    const activeUrls = this.configuredUrls.filter(
      (u) => !this.blackholedUrls.has(u) && this.clients.get(u)?.isOpen
    )

    let remainingEose = activeUrls.length
    let eoseFired = false
    const fireEoseOnce = () => {
      if (eoseFired) return
      eoseFired = true
      onEose?.()
    }

    if (activeUrls.length === 0) {
      queueMicrotask(fireEoseOnce)
    } else {
      for (const url of activeUrls) {
        const client = this.clients.get(url)!
        try {
          const h = client.subscribe(
            filters,
            (ev) => {
              if (seenEventIds.has(ev.id)) return
              seenEventIds.add(ev.id)
              if (seenEventIds.size > 4_096) {
                const oldest = seenEventIds.values().next().value
                if (oldest) seenEventIds.delete(oldest)
              }
              onEvent(ev)
            },
            () => {
              remainingEose -= 1
              if (remainingEose <= 0) {
                fireEoseOnce()
              }
            }
          )
          handlesByUrl.set(url, h)
        } catch {
          remainingEose -= 1
          if (remainingEose <= 0) {
            queueMicrotask(fireEoseOnce)
          }
        }
      }
    }

    return {
      subId: subGroupId,
      close: () => {
        this.activeSubscriptions.delete(subGroupId)
        for (const h of handlesByUrl.values()) {
          try {
            h.close()
          } catch (err) {
            recordNonFatalError("sovereign/multiRelayPool", err, "sub-close")
          }
        }
        handlesByUrl.clear()
      }
    }
  }

  async queryEvents(
    filters: ReadonlyArray<NostrFilter>,
    timeoutMs = 8_000
  ): Promise<ReadonlyArray<SignedNostrEvent>> {
    await this.ensureConnectedRelays()
    const targets = this.configuredUrls.filter((u) => !this.blackholedUrls.has(u) && this.clients.has(u))
    if (targets.length === 0) return []

    const perRelayTimeout = Math.max(1_500, Math.min(timeoutMs, 6_000))
    const merged = new Map<string, SignedNostrEvent>()
    let succeededRelays = 0

    await Promise.all(
      targets.map(async (url) => {
        const client = this.clients.get(url)!
        try {
          const evs = await client.queryEvents(filters, perRelayTimeout)
          succeededRelays += 1
          for (const ev of evs) {
            if (!merged.has(ev.id)) {
              merged.set(ev.id, ev)
            }
          }
        } catch (err) {
          recordNonFatalError("sovereign/multiRelayPool", err, `queryEvents:${url}`)
        }
      })
    )

    if (succeededRelays === 0) {
      throw new SovereignRelayError({
        relayUrl: targets.join(","),
        code: "all_relays_query_failed",
        message: `All ${targets.length} relays failed or timed out answering queryEvents`
      })
    }

    return Array.from(merged.values()).sort((a, b) =>
      b.created_at !== a.created_at ? b.created_at - a.created_at : b.id.localeCompare(a.id)
    )
  }

  /**
   * Queries each active relay individually for `filters` and returns per-relay event counts +
   * `ch103` event-set digests for transparent multi-relay verification receipts.
   */
  async verifyReplicationAcrossRelays(
    filters: ReadonlyArray<NostrFilter>,
    timeoutMs = 6_000
  ): Promise<
    ReadonlyArray<{
      readonly relayUrl: string
      readonly isOpenAgentsRelay: boolean
      readonly reachable: boolean
      readonly eventCount: number
      readonly eventIds: ReadonlyArray<string>
      readonly setDigest: string
    }>
  > {
    await this.ensureConnectedRelays()
    const targets = this.configuredUrls.filter((u) => !this.blackholedUrls.has(u))
    return await Promise.all(
      targets.map(async (url) => {
        const client = this.clients.get(url)
        if (!client || !client.isOpen) {
          return {
            relayUrl: url,
            isOpenAgentsRelay: isOpenAgentsOperatedRelay(url),
            reachable: false,
            eventCount: 0,
            eventIds: [],
            setDigest: computeEventSetDigest([])
          }
        }
        try {
          const evs = await client.queryEvents(filters, timeoutMs)
          return {
            relayUrl: url,
            isOpenAgentsRelay: isOpenAgentsOperatedRelay(url),
            reachable: true,
            eventCount: evs.length,
            eventIds: evs.map((e) => e.id),
            setDigest: computeEventSetDigest(evs)
          }
        } catch {
          return {
            relayUrl: url,
            isOpenAgentsRelay: isOpenAgentsOperatedRelay(url),
            reachable: false,
            eventCount: 0,
            eventIds: [],
            setDigest: computeEventSetDigest([])
          }
        }
      })
    )
  }

  close(): void {
    this.closed = true
    this.activeSubscriptions.clear()
    for (const [, c] of this.clients) {
      c.close()
    }
    this.clients.clear()
  }
}

/**
 * Connects to a single relay URL, a multi-relay URL array, or borrows an already-open
 * `NostrRelayLike` (`owned: false` so callers never accidentally close a shared pool).
 */
export async function resolveNostrRelayTarget(
  target: NostrRelayTarget,
  core: SovereignCoreEngine,
  opts?: {
    readonly timeoutMs?: number | undefined
    readonly authSecretHex?: string | undefined
    readonly writeQuorum?: number | undefined
  }
): Promise<{ readonly relay: NostrRelayLike; readonly owned: boolean }> {
  if (isNostrRelayLike(target)) {
    return { relay: target, owned: false }
  }
  if (typeof target === "string") {
    const parts = target
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
    if (parts.length === 1) {
      const single = await NostrRelayClient.connect(parts[0]!, core, {
        ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
        ...(opts?.authSecretHex ? { authSecretHex: opts.authSecretHex } : {})
      })
      return { relay: single, owned: true }
    }
    const pool = await MultiRelayPool.connect({
      relayUrls: parts,
      core,
      ...(opts?.authSecretHex ? { authSecretHex: opts.authSecretHex } : {}),
      ...(opts?.timeoutMs !== undefined ? { connectTimeoutMs: opts.timeoutMs } : {}),
      ...(opts?.writeQuorum !== undefined ? { writeQuorum: opts.writeQuorum } : {})
    })
    return { relay: pool, owned: true }
  }
  if (target.length === 1) {
    const single = await NostrRelayClient.connect(target[0]!, core, {
      ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      ...(opts?.authSecretHex ? { authSecretHex: opts.authSecretHex } : {})
    })
    return { relay: single, owned: true }
  }
  const pool = await MultiRelayPool.connect({
    relayUrls: target,
    core,
    ...(opts?.authSecretHex ? { authSecretHex: opts.authSecretHex } : {}),
    ...(opts?.timeoutMs !== undefined ? { connectTimeoutMs: opts.timeoutMs } : {}),
    ...(opts?.writeQuorum !== undefined ? { writeQuorum: opts.writeQuorum } : {})
  })
  return { relay: pool, owned: true }
}

/**
 * Replicates canonical verified events (excluding `kind: 38005` `NIP-VAULT` and legacy `NIP-90`
 * `5000..7000` / `9736` noise) from a source relay/pool across a target `MultiRelayPool` in
 * chronological order so replaceable/addressable replacements land deterministically.
 */
export async function backfillCanonicalEventsToPool(opts: {
  readonly events: ReadonlyArray<SignedNostrEvent>
  readonly targetPool: MultiRelayPool
  readonly timeoutMs?: number | undefined
}): Promise<{
  readonly attempted: number
  readonly replicated: number
  readonly skippedForbiddenOrLegacy: number
  readonly results: ReadonlyArray<{
    readonly eventId: string
    readonly kind: number
    readonly accepted: boolean
    readonly confirmedRelays: ReadonlyArray<string>
  }>
}> {
  const ordered = [...opts.events].sort((a, b) =>
    a.created_at !== b.created_at ? a.created_at - b.created_at : a.id.localeCompare(b.id)
  )
  let skippedForbiddenOrLegacy = 0
  let replicated = 0
  const results: Array<{
    readonly eventId: string
    readonly kind: number
    readonly accepted: boolean
    readonly confirmedRelays: ReadonlyArray<string>
  }> = []

  for (const ev of ordered) {
    if (
      ev.kind === NIP_VAULT_SEED_KIND ||
      (ev.kind >= 5000 && ev.kind <= 7000) ||
      ev.kind === 9736
    ) {
      skippedForbiddenOrLegacy += 1
      continue
    }
    const pub = await opts.targetPool.publishEvent(ev, opts.timeoutMs ?? 8_000)
    if (pub.accepted) replicated += 1
    results.push({
      eventId: ev.id,
      kind: ev.kind,
      accepted: pub.accepted,
      confirmedRelays: pub.confirmedRelays ?? []
    })
  }

  return {
    attempted: ordered.length - skippedForbiddenOrLegacy,
    replicated,
    skippedForbiddenOrLegacy,
    results
  }
}
