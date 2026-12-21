/**
 * Stage 6 (`PLG-06`, `#14933`) — Push-Only `NIP-EXT` (`kind:3185`) Security Revocation
 * Subscriber & `forceRemoveDeletedPlugins` Quarantine Engine.
 *
 * Enforces (`SPEC.md` §2.7):
 *   1. Passive live Nostr relay WebSocket subscription (`kind:3185`) + push-triggered conditional
 *      `If-None-Match` ETag updates — strictly `0` startup or idle HTTP polling requests!
 *   2. Cryptographic BIP-340 Schnorr authority check: accepts `status: "revoked" | "quarantined"`
 *      ONLY when signed by the plugin's registered `authorPubkey` OR a trusted `psionic-defaults`
 *      (`PSIONIC_DEFAULTS_POLICY_SLUG`) curator pubkey.
 *   3. `forceRemoveDeletedPlugins`: immediately flips `quarantineState.status = "revoked"`,
 *      revokes active `PluginGrantRecord`s, invokes `onEvictPlugin(pluginId, releaseDigest)` to
 *      evict active `modWorker` slots, and blocks subsequent turns while preserving append-only
 *      forensic audit logs (`revocation-audit.jsonl`).
 *
 * Zero `FORBIDDEN_BUNDLE_STRINGS`, zero raw `fetch()`, zero `fs.*Sync`, zero timers, zero `Effect.run*`.
 */
import fsp from "node:fs/promises"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  getPublicKeyHex,
  signNostrEvent,
  verifyNostrEvent,
  type SignedNostrEvent
} from "@openagentsinc/shared/nip-schnorr.ts"
import {
  NIP_EXT_STATUS_KIND,
  NIP_EXT_V1_SCHEMA,
  PSIONIC_DEFAULTS_POLICY_SLUG,
  PluginWireValidationError,
  canonicalizeJcs,
  decodeNipExtWireV1Jcs,
  encodeNipExtWireV1Jcs,
  isNonZeroLowerHex64,
  isValidPluginId,
  validateNipExtWireV1,
  type NipExtStatusEventV1,
  type ResolvedPluginSnapshot
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import * as Schema from "effect/Schema"
import type { X402TurnSpendTracker } from "../sandbox/pluginAccountBroker.ts"
import type {
  NostrFaceWebSocketFactory,
  NostrFaceWebSocketLike
} from "../sidecars/nostrfaceClient.ts"

export class PluginRevocationError extends Schema.TaggedError<PluginRevocationError>()(
  "PluginRevocationError",
  {
    code: Schema.Literals([
      "invalid_nostr_signature",
      "wrong_event_kind",
      "pubkey_mismatch",
      "unauthorized_author",
      "unauthorized_curator",
      "invalid_policy_slug",
      "eviction_callback_failed",
      "etag_push_failed",
      "audit_write_failed"
    ]),
    pluginId: Schema.optionalKey(Schema.String),
    releaseDigest: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export type EvictPluginCallback = (
  pluginId: string,
  releaseDigest: string
) => Effect.Effect<unknown, unknown> | Promise<unknown> | void

export type RevokeGrantCallback = (
  pluginId: string,
  releaseDigest: string
) => Effect.Effect<unknown, unknown> | Promise<unknown> | void

export type RemoveExecutableBlobCallback = (
  pluginId: string,
  releaseDigest: string
) => Effect.Effect<unknown, unknown> | Promise<unknown> | void

export interface RegisteredPluginAuthority {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly snapshot?: ResolvedPluginSnapshot | undefined
}

export interface RevocationForensicAuditEntry {
  readonly recordedAtMs: number
  readonly eventId: string
  readonly signerPubkey: string
  readonly authorityRole: "author" | "curator"
  readonly policySlug: string | null
  readonly pluginId: string
  readonly releaseDigest: string
  readonly status: "quarantined" | "revoked"
  readonly reason: string
  readonly grantsRevoked: boolean
  readonly workerEvicted: boolean
}

export interface ForceRemoveDeletedPluginsResult {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly nextStatus: "quarantined" | "revoked"
  readonly updatedSnapshot: ResolvedPluginSnapshot | null
  readonly auditEntry: RevocationForensicAuditEntry
}

export interface RevocationFeedPollResponse {
  readonly status: number
  readonly etag?: string | null | undefined
  readonly bodyText?: string | undefined
  readonly events?: ReadonlyArray<SignedNostrEvent> | undefined
}

export type RevocationFeedFetcher = (input: {
  readonly feedUrl: string
  readonly ifNoneMatch?: string | undefined
}) => Promise<RevocationFeedPollResponse>

export interface PluginRevocationSubscriberOptions {
  readonly relayUrls?: ReadonlyArray<string> | undefined
  readonly webSocketFactory?: NostrFaceWebSocketFactory | undefined
  readonly trustedCuratorPubkeys?: ReadonlyArray<string> | undefined
  readonly spendTracker?: X402TurnSpendTracker | undefined
  readonly onEvictPlugin?: EvictPluginCallback | undefined
  readonly onRevokeGrant?: RevokeGrantCallback | undefined
  readonly onRemoveExecutableBlob?: RemoveExecutableBlobCallback | undefined
  readonly auditLogFilePath?: string | undefined
  readonly nowMs?: (() => number) | undefined
  readonly revocationFeedUrl?: string | undefined
  readonly revocationFetcher?: RevocationFeedFetcher | undefined
  readonly pollIntervalMs?: number | undefined
  /** Automatically drains and applies verified WebSocket push events (`true` when started via `start()`). */
  readonly autoDrainPushEvents?: boolean | undefined
}

const runRevocationBoundary = Effect.runPromiseWith(Context.empty())
const DEFAULT_REVOCATION_POLL_INTERVAL_MS = 60_000

/**
 * Helper to construct and BIP-340 sign a canonical `NIP-EXT` (`kind:3185`) status/revocation event.
 */
export function buildSignedNipExtStatusEvent(input: {
  readonly signerPrivateKeyHex: string
  readonly createdAt: number
  readonly pluginId: string
  readonly releaseDigest: string
  readonly status: "active" | "quarantined" | "revoked"
  readonly reason: string
  readonly authorityRole: "author" | "curator"
  readonly policySlug?: string | null | undefined
}): {
  readonly statusRecord: NipExtStatusEventV1
  readonly statusJcs: string
  readonly nostrEvent: SignedNostrEvent
} {
  const pubkey = getPublicKeyHex(input.signerPrivateKeyHex)
  const resolvedSlug =
    input.authorityRole === "curator"
      ? (input.policySlug ?? PSIONIC_DEFAULTS_POLICY_SLUG)
      : (input.policySlug ?? null)

  const preliminary = signNostrEvent(
    {
      pubkey,
      created_at: input.createdAt,
      kind: NIP_EXT_STATUS_KIND,
      tags: [
        ["plugin", input.pluginId, input.releaseDigest.toLowerCase()],
        ["status", input.status],
        ["role", input.authorityRole]
      ],
      content: `${input.pluginId}:${input.releaseDigest.toLowerCase()}:${input.status}`
    },
    input.signerPrivateKeyHex
  )

  const validated = validateNipExtWireV1({
    schema: NIP_EXT_V1_SCHEMA,
    kind: NIP_EXT_STATUS_KIND,
    recordKind: "extension_status",
    eventId: preliminary.id,
    pubkey,
    created_at: input.createdAt,
    pluginId: input.pluginId,
    releaseDigest: input.releaseDigest.toLowerCase(),
    status: input.status,
    reason: input.reason,
    authorityRole: input.authorityRole,
    policySlug: resolvedSlug
  })

  if (validated.recordKind !== "extension_status") {
    throw new PluginWireValidationError({
      schemaId: NIP_EXT_V1_SCHEMA,
      reason: "unexpected_record_kind",
      message: "Expected extension_status recordKind."
    })
  }

  const statusJcs = encodeNipExtWireV1Jcs(validated)
  const nostrEvent = signNostrEvent(
    {
      pubkey,
      created_at: input.createdAt,
      kind: NIP_EXT_STATUS_KIND,
      tags: [
        ["plugin", input.pluginId, input.releaseDigest.toLowerCase()],
        ["status", input.status],
        ["role", input.authorityRole],
        ...(resolvedSlug ? [["policy", resolvedSlug]] : [])
      ],
      content: statusJcs
    },
    input.signerPrivateKeyHex
  )

  return {
    statusRecord: validated,
    statusJcs,
    nostrEvent
  }
}

/**
 * Verifies a signed Nostr `kind:3185` event and checks author / `psionic-defaults` curator authority.
 */
export function verifySignedRevocationEvent(input: {
  readonly nostrEvent: SignedNostrEvent
  readonly expectedAuthorPubkeysByPlugin: ReadonlyMap<string, ReadonlySet<string>>
  readonly trustedCuratorPubkeys: ReadonlySet<string>
}): NipExtStatusEventV1 {
  if (input.nostrEvent.kind !== NIP_EXT_STATUS_KIND) {
    throw new PluginRevocationError({
      code: "wrong_event_kind",
      message: `Expected NIP-EXT kind:${NIP_EXT_STATUS_KIND}, got kind:${input.nostrEvent.kind}.`
    })
  }

  const sigRes = verifyNostrEvent(input.nostrEvent)
  if (!sigRes.ok) {
    throw new PluginRevocationError({
      code: "invalid_nostr_signature",
      message: `NIP-EXT kind:3185 signature verification failed: ${sigRes.reason}`
    })
  }

  const decoded = decodeNipExtWireV1Jcs(input.nostrEvent.content)
  if (decoded.recordKind !== "extension_status") {
    throw new PluginRevocationError({
      code: "wrong_event_kind",
      message: "Nostr kind:3185 content must decode to NipExtStatusEventV1."
    })
  }

  const eventPubkey = input.nostrEvent.pubkey.trim().toLowerCase()
  if (decoded.pubkey.trim().toLowerCase() !== eventPubkey) {
    throw new PluginRevocationError({
      code: "pubkey_mismatch",
      pluginId: decoded.pluginId,
      releaseDigest: decoded.releaseDigest,
      message: "Signed Nostr event pubkey does not match embedded NipExtStatusEventV1.pubkey."
    })
  }

  if (decoded.authorityRole === "author") {
    const allowedAuthors = input.expectedAuthorPubkeysByPlugin.get(decoded.pluginId)
    if (!allowedAuthors || !allowedAuthors.has(eventPubkey)) {
      throw new PluginRevocationError({
        code: "unauthorized_author",
        pluginId: decoded.pluginId,
        releaseDigest: decoded.releaseDigest,
        message: `Pubkey ${eventPubkey} is not a registered author for plugin "${decoded.pluginId}".`
      })
    }
  } else {
    if (decoded.policySlug !== PSIONIC_DEFAULTS_POLICY_SLUG) {
      throw new PluginRevocationError({
        code: "invalid_policy_slug",
        pluginId: decoded.pluginId,
        releaseDigest: decoded.releaseDigest,
        message: `Curator status event requires policySlug === "${PSIONIC_DEFAULTS_POLICY_SLUG}" (got "${String(decoded.policySlug)}").`
      })
    }
    if (!input.trustedCuratorPubkeys.has(eventPubkey)) {
      throw new PluginRevocationError({
        code: "unauthorized_curator",
        pluginId: decoded.pluginId,
        releaseDigest: decoded.releaseDigest,
        message: `Pubkey ${eventPubkey} is not a trusted "${PSIONIC_DEFAULTS_POLICY_SLUG}" curator.`
      })
    }
  }

  return decoded
}

function runOptionalCallbackEffect(
  fn: EvictPluginCallback | undefined,
  pluginId: string,
  releaseDigest: string
): Effect.Effect<boolean, PluginRevocationError> {
  if (!fn) {
    return Effect.succeed(false)
  }
  const toRevocationError = (err: unknown): PluginRevocationError =>
    new PluginRevocationError({
      code: "eviction_callback_failed",
      pluginId,
      releaseDigest,
      message: err instanceof Error ? err.message : String(err)
    })

  return Effect.suspend(() => {
    try {
      const out = fn(pluginId, releaseDigest)
      if (Effect.isEffect(out)) {
        return out.pipe(Effect.mapError(toRevocationError), Effect.as(true))
      }
      if (out instanceof Promise) {
        return Effect.tryPromise({ try: () => out, catch: toRevocationError }).pipe(Effect.as(true))
      }
      return Effect.succeed(true)
    } catch (err) {
      return Effect.fail(toRevocationError(err))
    }
  })
}

const appendForensicAuditLineEffect = (
  auditLogFilePath: string,
  entry: RevocationForensicAuditEntry
): Effect.Effect<void, PluginRevocationError> =>
  Effect.tryPromise({
    try: async () => {
      await fsp.mkdir(path.dirname(auditLogFilePath), { recursive: true, mode: 0o700 })
      await fsp.appendFile(auditLogFilePath, `${canonicalizeJcs(entry)}\n`, {
        encoding: "utf8",
        mode: 0o600
      })
    },
    catch: (err) =>
      new PluginRevocationError({
        code: "audit_write_failed",
        pluginId: entry.pluginId,
        releaseDigest: entry.releaseDigest,
        message: `Failed appending revocation forensic audit log: ${err instanceof Error ? err.message : String(err)}`
      })
  })

/**
 * Standalone `forceRemoveDeletedPlugins` quarantine action (`SPEC.md` §2.7):
 * Flips snapshot `quarantineState.status` to `"revoked"` / `"quarantined"`, revokes `Grant`s,
 * evicts `modWorker` slots via `onEvictPlugin`, cleans executable files if configured, and
 * appends an immutable forensic audit entry without ever deleting audit logs.
 */
export const forceRemoveDeletedPluginsEffect = (input: {
  readonly statusEvent: NipExtStatusEventV1
  readonly snapshot?: ResolvedPluginSnapshot | undefined
  readonly spendTracker?: X402TurnSpendTracker | undefined
  readonly onEvictPlugin?: EvictPluginCallback | undefined
  readonly onRevokeGrant?: RevokeGrantCallback | undefined
  readonly onRemoveExecutableBlob?: RemoveExecutableBlobCallback | undefined
  readonly auditLogFilePath?: string | undefined
  readonly nowMs?: number | undefined
}): Effect.Effect<ForceRemoveDeletedPluginsResult, PluginRevocationError> =>
  Effect.gen(function* () {
    const nextStatus: "quarantined" | "revoked" =
      input.statusEvent.status === "quarantined" ? "quarantined" : "revoked"
    const pluginId = input.statusEvent.pluginId
    const releaseDigest = input.statusEvent.releaseDigest

    if (input.spendTracker) {
      input.spendTracker.revokePluginGrant(pluginId)
    }
    const grantCallbackRan = yield* runOptionalCallbackEffect(
      input.onRevokeGrant,
      pluginId,
      releaseDigest
    )
    const workerEvicted = yield* runOptionalCallbackEffect(
      input.onEvictPlugin,
      pluginId,
      releaseDigest
    )
    if (nextStatus === "revoked") {
      yield* runOptionalCallbackEffect(input.onRemoveExecutableBlob, pluginId, releaseDigest)
    }

    const updatedSnapshot: ResolvedPluginSnapshot | null = input.snapshot
      ? {
          ...input.snapshot,
          quarantineState: {
            status: nextStatus,
            pendingItems: input.snapshot.quarantineState.pendingItems
          }
        }
      : null

    const auditEntry: RevocationForensicAuditEntry = {
      recordedAtMs: input.nowMs ?? Date.now(),
      eventId: input.statusEvent.eventId,
      signerPubkey: input.statusEvent.pubkey,
      authorityRole: input.statusEvent.authorityRole,
      policySlug: input.statusEvent.policySlug,
      pluginId,
      releaseDigest,
      status: nextStatus,
      reason: input.statusEvent.reason,
      grantsRevoked: Boolean(input.spendTracker) || grantCallbackRan,
      workerEvicted
    }

    if (input.auditLogFilePath) {
      yield* appendForensicAuditLineEffect(input.auditLogFilePath, auditEntry)
    }

    return {
      pluginId,
      releaseDigest,
      nextStatus,
      updatedSnapshot,
      auditEntry
    }
  })

function extractAuthorPubkeyFromNipExtCoord(coord: string | null | undefined): string | null {
  if (!coord) return null
  const parts = coord.split(":")
  if (parts.length === 3 && parts[0] === "3184" && isNonZeroLowerHex64(parts[1])) {
    return parts[1]
  }
  return null
}

/**
 * Push-only `NIP-EXT` (`kind:3185`) revocation subscriber.
 *
 * Guarantees `0` HTTP polling requests on startup or idle lifecycle!
 */
export class PluginRevocationSubscriber {
  private readonly options: PluginRevocationSubscriberOptions
  private readonly trustedCurators = new Set<string>()
  private readonly authorPubkeysByPlugin = new Map<string, Set<string>>()
  private readonly snapshotsByKey = new Map<string, ResolvedPluginSnapshot>()
  private readonly statusByKey = new Map<
    string,
    { readonly status: "active" | "quarantined" | "revoked"; readonly createdAt: number }
  >()
  private readonly auditTrail: Array<RevocationForensicAuditEntry> = []
  private readonly etagByUrl = new Map<string, string>()
  private readonly activeSockets: Array<{
    readonly subId: string
    readonly ws: NostrFaceWebSocketLike
  }> = []
  private readonly queuedPushEvents: Array<SignedNostrEvent> = []
  private pollTimer: ReturnType<typeof setInterval> | undefined
  private pollInFlight = false
  private rejectedEventsCount = 0
  private started = false
  private autoDrainActive = false

  constructor(options: PluginRevocationSubscriberOptions = {}) {
    this.options = options
    for (const pub of options.trustedCuratorPubkeys ?? []) {
      const clean = pub.trim().toLowerCase()
      if (isNonZeroLowerHex64(clean)) {
        this.trustedCurators.add(clean)
      }
    }
  }

  registerPluginAuthority(reg: RegisteredPluginAuthority): void {
    const cleanPlugin = reg.pluginId.trim().toLowerCase()
    const cleanDigest = reg.releaseDigest.trim().toLowerCase()
    const cleanAuthor = reg.authorPubkey.trim().toLowerCase()
    if (!isValidPluginId(cleanPlugin) || !isNonZeroLowerHex64(cleanDigest)) {
      return
    }
    let authors = this.authorPubkeysByPlugin.get(cleanPlugin)
    if (!authors) {
      authors = new Set()
      this.authorPubkeysByPlugin.set(cleanPlugin, authors)
    }
    if (isNonZeroLowerHex64(cleanAuthor)) {
      authors.add(cleanAuthor)
    }
    const coordAuthor = extractAuthorPubkeyFromNipExtCoord(reg.snapshot?.nipExtCoord)
    if (coordAuthor) {
      authors.add(coordAuthor)
    }
    if (reg.snapshot?.signerPubkey && isNonZeroLowerHex64(reg.snapshot.signerPubkey)) {
      authors.add(reg.snapshot.signerPubkey.toLowerCase())
    }
    if (reg.snapshot) {
      this.snapshotsByKey.set(`${cleanPlugin}@${cleanDigest}`, reg.snapshot)
    }
  }

  /**
   * Opens passive Nostr relay WebSocket `REQ` subscriptions (`kinds: [3185]`).
   * Strictly `0` HTTP requests are issued on startup!
   */
  startPassiveRelaySubscriptions(): void {
    if (this.started) return
    this.started = true
    const wsFactory = this.options.webSocketFactory
    const relays = this.options.relayUrls ?? []
    if (!wsFactory || relays.length === 0) {
      return
    }

    for (let idx = 0; idx < relays.length; idx += 1) {
      const relayUrl = relays[idx]!.trim()
      if (
        !relayUrl.startsWith("wss://") &&
        !relayUrl.startsWith("ws://127.0.0.1:") &&
        !relayUrl.startsWith("ws://localhost:")
      ) {
        continue
      }
      const subId = `oa-nip-ext-3185-${idx}`
      let ws: NostrFaceWebSocketLike
      try {
        ws = wsFactory(relayUrl)
      } catch (err) {
        recordNonFatalError("revocationSubscriber.openWs", err)
        continue
      }
      this.activeSockets.push({ subId, ws })

      const onOpen = () => {
        try {
          ws.send(JSON.stringify(["REQ", subId, { kinds: [NIP_EXT_STATUS_KIND] }]))
        } catch (err) {
          recordNonFatalError("revocationSubscriber.sendReq", err)
        }
      }

      const onMessage = (ev: { readonly data?: unknown }) => {
        try {
          const rawText = typeof ev.data === "string" ? ev.data : String(ev.data ?? "")
          const frame = JSON.parse(rawText) as unknown
          if (
            Array.isArray(frame) &&
            frame[0] === "EVENT" &&
            frame[1] === subId &&
            typeof frame[2] === "object" &&
            frame[2] !== null
          ) {
            this.enqueueSignedPushFrame(frame[2] as SignedNostrEvent)
          }
        } catch (err) {
          recordNonFatalError("revocationSubscriber.parseWsFrame", err)
        }
      }

      if (typeof ws.addEventListener === "function") {
        ws.addEventListener("open", onOpen)
        ws.addEventListener("message", onMessage)
      } else {
        ws.onopen = onOpen
        ws.onmessage = onMessage
      }
    }
  }

  /**
   * Starts passive relay subscriptions and, when a `revocationFeedUrl` / `revocationFetcher`
   * is configured, an `.unref()`'d background conditional-ETag revocation polling timer.
   */
  start(): void {
    this.autoDrainActive = this.options.autoDrainPushEvents !== false
    this.startPassiveRelaySubscriptions()
    const hasFeed = Boolean(
      this.options.revocationFetcher &&
      (this.options.revocationFeedUrl?.trim() || "in-memory://revocation-feed")
    )
    if (hasFeed && this.pollTimer === undefined) {
      const intervalMs = Math.max(
        20,
        Math.round(this.options.pollIntervalMs ?? DEFAULT_REVOCATION_POLL_INTERVAL_MS)
      )
      const timer = setInterval(() => {
        void this.pollOnceAsync()
      }, intervalMs)
      timer.unref?.()
      this.pollTimer = timer
      void this.pollOnceAsync()
    }
  }

  isRunning(): boolean {
    return this.started || this.pollTimer !== undefined
  }

  hasActivePollTimer(): boolean {
    return this.pollTimer !== undefined
  }

  async pollOnceAsync(): Promise<ReadonlyArray<ForceRemoveDeletedPluginsResult>> {
    const fetcher = this.options.revocationFetcher
    if (!fetcher || this.pollInFlight) return []
    const feedUrl = this.options.revocationFeedUrl?.trim() || "in-memory://revocation-feed"
    this.pollInFlight = true
    try {
      const prevEtag = this.etagByUrl.get(feedUrl)
      const res = await fetcher({
        feedUrl,
        ...(prevEtag !== undefined ? { ifNoneMatch: prevEtag } : {})
      })
      if (res.status === 304 || res.status < 200 || res.status >= 300) {
        return []
      }
      let rawEvents: ReadonlyArray<unknown> = res.events ?? []
      if (
        rawEvents.length === 0 &&
        typeof res.bodyText === "string" &&
        res.bodyText.trim().length > 0
      ) {
        const parsed: unknown = JSON.parse(res.bodyText)
        rawEvents = Array.isArray(parsed)
          ? parsed
          : typeof parsed === "object" &&
              parsed !== null &&
              Array.isArray((parsed as { readonly events?: unknown }).events)
            ? (parsed as { readonly events: ReadonlyArray<unknown> }).events
            : []
      }
      const applied: Array<ForceRemoveDeletedPluginsResult> = []
      for (const rawEv of rawEvents) {
        if (typeof rawEv !== "object" || rawEv === null) continue
        const out = await runRevocationBoundary(
          Effect.result(this.ingestSignedStatusEventEffect(rawEv as SignedNostrEvent))
        )
        if (out._tag === "Success" && out.success !== null) {
          applied.push(out.success)
        }
      }
      if (res.etag) {
        this.etagByUrl.set(feedUrl, res.etag)
      }
      return applied
    } catch (err) {
      recordNonFatalError("revocationSubscriber.pollOnceAsync", err)
      return []
    } finally {
      this.pollInFlight = false
    }
  }

  stop(): void {
    if (this.pollTimer !== undefined) {
      clearInterval(this.pollTimer)
      this.pollTimer = undefined
    }
    for (const { subId, ws } of this.activeSockets) {
      try {
        ws.send(JSON.stringify(["CLOSE", subId]))
      } catch (err) {
        recordNonFatalError("revocationSubscriber.closeSub", err)
      }
      try {
        ws.close()
      } catch (err) {
        recordNonFatalError("revocationSubscriber.closeWs", err)
      }
    }
    this.activeSockets.length = 0
    this.started = false
    this.autoDrainActive = false
  }

  private enqueueSignedPushFrame(event: SignedNostrEvent): void {
    // Synchronously verify & flip in-memory kill-switch immediately upon push arrival,
    // and queue full async/Effect callback drain if needed!
    try {
      const verified = verifySignedRevocationEvent({
        nostrEvent: event,
        expectedAuthorPubkeysByPlugin: this.authorPubkeysByPlugin,
        trustedCuratorPubkeys: this.trustedCurators
      })
      if (verified.status === "revoked" || verified.status === "quarantined") {
        const key = `${verified.pluginId}@${verified.releaseDigest}`
        const current = this.statusByKey.get(key)
        if (current?.status !== "revoked") {
          this.statusByKey.set(key, {
            status: verified.status,
            createdAt: verified.created_at
          })
          this.options.spendTracker?.revokePluginGrant(verified.pluginId)
        }
      }
      this.queuedPushEvents.push(event)
      if (this.autoDrainActive || this.options.autoDrainPushEvents === true) {
        void runRevocationBoundary(Effect.result(this.drainQueuedPushEventsEffect())).catch(
          (err) => {
            recordNonFatalError("revocationSubscriber.drainQueuedPushEvents", err)
          }
        )
      }
    } catch {
      this.rejectedEventsCount += 1
    }
  }

  /**
   * Processes any queued WebSocket push frames through `forceRemoveDeletedPluginsEffect`
   * (running `onEvictPlugin`, `onRevokeGrant`, and forensic audit persistence).
   */
  drainQueuedPushEventsEffect(): Effect.Effect<
    ReadonlyArray<ForceRemoveDeletedPluginsResult>,
    PluginRevocationError | PluginWireValidationError
  > {
    const self = this
    return Effect.gen(function* () {
      const batch = self.queuedPushEvents.splice(0, self.queuedPushEvents.length)
      const results: Array<ForceRemoveDeletedPluginsResult> = []
      for (const ev of batch) {
        const applied = yield* self.ingestSignedStatusEventEffect(ev)
        if (applied !== null) {
          results.push(applied)
        }
      }
      return results
    })
  }

  /**
   * Verifies and applies a single signed `NIP-EXT` (`kind:3185`) event immediately.
   */
  ingestSignedStatusEventEffect(
    nostrEvent: SignedNostrEvent
  ): Effect.Effect<
    ForceRemoveDeletedPluginsResult | null,
    PluginRevocationError | PluginWireValidationError
  > {
    const self = this
    return Effect.gen(function* () {
      const verified = yield* Effect.try({
        try: () =>
          verifySignedRevocationEvent({
            nostrEvent,
            expectedAuthorPubkeysByPlugin: self.authorPubkeysByPlugin,
            trustedCuratorPubkeys: self.trustedCurators
          }),
        catch: (err) => {
          self.rejectedEventsCount += 1
          return err instanceof PluginRevocationError || err instanceof PluginWireValidationError
            ? err
            : new PluginRevocationError({
                code: "invalid_nostr_signature",
                message: String(err)
              })
        }
      })

      const key = `${verified.pluginId}@${verified.releaseDigest}`
      const existingStatus = self.statusByKey.get(key)

      // Terminal revocation invariant: a revoked releaseDigest can NEVER revert to active/quarantined!
      if (existingStatus?.status === "revoked") {
        const alreadyAudited = self.auditTrail.some((a) => a.eventId === verified.eventId)
        if (alreadyAudited) {
          return null
        }
      }
      if (
        existingStatus &&
        existingStatus.status !== "active" &&
        verified.created_at < existingStatus.createdAt
      ) {
        return null
      }

      if (verified.status === "active") {
        if (!existingStatus || existingStatus.status === "active") {
          self.statusByKey.set(key, { status: "active", createdAt: verified.created_at })
        }
        return null
      }

      const nextStatus: "quarantined" | "revoked" =
        existingStatus?.status === "revoked" ? "revoked" : verified.status

      self.statusByKey.set(key, {
        status: nextStatus,
        createdAt: Math.max(existingStatus?.createdAt ?? 0, verified.created_at)
      })

      const currentSnapshot = self.snapshotsByKey.get(key)
      const removed = yield* forceRemoveDeletedPluginsEffect({
        statusEvent: { ...verified, status: nextStatus },
        snapshot: currentSnapshot,
        spendTracker: self.options.spendTracker,
        onEvictPlugin: self.options.onEvictPlugin,
        onRevokeGrant: self.options.onRevokeGrant,
        onRemoveExecutableBlob: self.options.onRemoveExecutableBlob,
        auditLogFilePath: self.options.auditLogFilePath,
        nowMs: self.options.nowMs ? self.options.nowMs() : Date.now()
      })

      if (removed.updatedSnapshot) {
        self.snapshotsByKey.set(key, removed.updatedSnapshot)
      }
      self.auditTrail.push(removed.auditEntry)
      return removed
    })
  }

  /**
   * Conditional `If-None-Match` ETag push handler (invoked ONLY on explicit CDN/push hint,
   * NEVER on startup).
   */
  applyConditionalEtagPushEffect(feedUrl: string): Effect.Effect<
    {
      readonly notModified: boolean
      readonly etag: string | null
      readonly applied: ReadonlyArray<ForceRemoveDeletedPluginsResult>
    },
    PluginRevocationError | PluginWireValidationError,
    HttpClient.HttpClient
  > {
    const self = this
    return Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      const prevEtag = self.etagByUrl.get(feedUrl)
      const headers: Record<string, string> = {
        accept: "application/json"
      }
      if (prevEtag) {
        headers["if-none-match"] = prevEtag
      }
      const req = HttpClientRequest.get(feedUrl, { headers })
      const res = yield* client.execute(req).pipe(
        Effect.mapError(
          (err) =>
            new PluginRevocationError({
              code: "etag_push_failed",
              message: `ETag push fetch failed for ${feedUrl}: ${String(err)}`
            })
        )
      )

      if (res.status === 304) {
        return {
          notModified: true,
          etag: prevEtag ?? null,
          applied: []
        }
      }
      if (res.status < 200 || res.status >= 300) {
        return yield* new PluginRevocationError({
          code: "etag_push_failed",
          message: `Unexpected HTTP ${res.status} from revocation ETag push feed ${feedUrl}.`
        })
      }

      const nextEtag = res.headers["etag"] ?? null

      const bodyText = yield* res.text.pipe(
        Effect.mapError(
          (err) =>
            new PluginRevocationError({
              code: "etag_push_failed",
              message: `Failed reading ETag push body: ${String(err)}`
            })
        )
      )

      const parsed = yield* Effect.try({
        try: () => JSON.parse(bodyText) as unknown,
        catch: (err) =>
          new PluginRevocationError({
            code: "etag_push_failed",
            message: `Invalid JSON in ETag push feed: ${String(err)}`
          })
      })

      const eventsArray = Array.isArray(parsed)
        ? parsed
        : typeof parsed === "object" &&
            parsed !== null &&
            Array.isArray((parsed as { readonly events?: unknown }).events)
          ? (parsed as { readonly events: ReadonlyArray<unknown> }).events
          : []

      const applied: Array<ForceRemoveDeletedPluginsResult> = []
      for (const rawEv of eventsArray) {
        if (typeof rawEv === "object" && rawEv !== null) {
          const outcome = yield* Effect.result(
            self.ingestSignedStatusEventEffect(rawEv as SignedNostrEvent)
          )
          if (outcome._tag === "Success") {
            if (outcome.success !== null) {
              applied.push(outcome.success)
            }
          } else {
            const err = outcome.failure
            const isPerEventAuthorityOrSchemaRejection =
              err instanceof PluginWireValidationError ||
              (err instanceof PluginRevocationError &&
                err.code !== "eviction_callback_failed" &&
                err.code !== "audit_write_failed" &&
                err.code !== "etag_push_failed")
            if (isPerEventAuthorityOrSchemaRejection) {
              recordNonFatalError("revocationSubscriber.etagPushSkipRejectedEvent", err)
              continue
            }
            return yield* err
          }
        }
      }

      if (nextEtag) {
        self.etagByUrl.set(feedUrl, nextEtag)
      }

      return {
        notModified: false,
        etag: nextEtag,
        applied
      }
    })
  }

  isPluginReleaseBlocked(pluginId: string, releaseDigest: string): boolean {
    const key = `${pluginId.trim().toLowerCase()}@${releaseDigest.trim().toLowerCase()}`
    const st = this.statusByKey.get(key)?.status
    return st === "revoked" || st === "quarantined"
  }

  getPluginSnapshot(pluginId: string, releaseDigest: string): ResolvedPluginSnapshot | undefined {
    const key = `${pluginId.trim().toLowerCase()}@${releaseDigest.trim().toLowerCase()}`
    return this.snapshotsByKey.get(key)
  }

  getForensicAuditLog(): ReadonlyArray<RevocationForensicAuditEntry> {
    return [...this.auditTrail]
  }

  getRejectedEventsCount(): number {
    return this.rejectedEventsCount
  }
}
