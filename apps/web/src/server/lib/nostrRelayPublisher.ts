/**
 * Outbound Nostr WSS Relay Publisher & NIP-PYLON (`kind: 30200`) Swarm Discovery
 * (`OO-22` / `NIP-XP` / `PLANE_3_PYLON_SWARM`).
 *
 * - Publishes BIP-340 Schnorr-signed events (`["EVENT", event]` -> `["OK", id, ...]`)
 *   for `kind: 3193` (NIP-XP award), `kind: 3194` (NIP-XP revocation),
 *   `kind: 30193` (NIP-XP quest head), and `kind: 31991` (`OO-22` standby wakeup beacon).
 * - Subscribes (`["REQ", subId, { kinds: [30200], "#t": ["oa:pylon-beacon:v1", "oa:pylon-beacon:v2"], since, limit: 128 }]`
 *   -> `EOSE`) to discover active `PLANE_3` Pylons, verifying Schnorr signatures and
 *   projecting into `FleetPylonSwarmCandidate`.
 *
 * Strict Effect v4 (`0` `process.env`, `0` `new Promise`, `0` `setTimeout`, `0` raw `fetch`, `0` `console.*`).
 */
import crypto from "node:crypto"
import { Clock, Config, Context, Data, Duration, Effect, Layer, Option } from "effect"
import { verifyNostrEvent, type SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import type {
  FleetAtLevel,
  FleetModelFamily,
  FleetPylonSwarmCandidate,
  FleetSwarmMode
} from "./inferenceUpstreamDispatch.ts"

export const DEFAULT_OPENAGENTS_NOSTR_RELAY_URL = "wss://relay.openagents.com" as const
export const DEFAULT_NOSTR_WSS_TIMEOUT_MS = 4_000 as const
export const ALLOWED_OUTBOUND_NOSTR_KINDS: ReadonlySet<number> = new Set([
  2003,
  2005,
  3193,
  3194,
  30193,
  31991
])
export const PYLON_BEACON_KIND = 30200 as const
export const PYLON_BEACON_TAGS = ["oa:pylon-beacon:v1", "oa:pylon-beacon:v2"] as const

const HEX_64_RE = /^[0-9a-f]{64}$/i

export class NostrRelayPublisherError extends Data.TaggedError("NostrRelayPublisherError")<{
  readonly code: "unsupported_kind" | "invalid_signature" | "invalid_relay_url" | "relay_failed"
  readonly message: string
}> {}

export interface NostrWebSocketMessageEventLike {
  readonly data: unknown
}

export interface NostrWebSocketLike {
  readonly send: (data: string) => void
  readonly close: (code?: number, reason?: string) => void
  readonly addEventListener?: (
    type: "open" | "message" | "error" | "close",
    listener: (ev: NostrWebSocketMessageEventLike) => void
  ) => void
  onopen?: ((ev: unknown) => void) | null
  onmessage?: ((ev: NostrWebSocketMessageEventLike) => void) | null
  onerror?: ((ev: unknown) => void) | null
  onclose?: ((ev: unknown) => void) | null
}

export type WebSocketFactory = (url: string) => NostrWebSocketLike

export interface NostrRelayAck {
  readonly relayUrl: string
  readonly ok: boolean
  readonly accepted: boolean
  readonly message: string
  readonly timedOut: boolean
}

export interface NostrPublishResult {
  readonly eventId: string
  readonly kind: number
  readonly relaysAttempted: number
  readonly relaysAcked: number
  readonly results: ReadonlyArray<NostrRelayAck>
}

export interface FetchActivePylonBeaconsOptions {
  readonly sinceSec?: number | undefined
  readonly limit?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly defaultModelMerkleRoot?: string | undefined
}

export interface NostrRelayPublisherConfig {
  readonly relayUrls?: ReadonlyArray<string> | undefined
  readonly enabled?: boolean | undefined
  readonly timeoutMs?: number | undefined
  readonly webSocketFactory?: WebSocketFactory | undefined
  readonly defaultModelMerkleRoot?: string | undefined
}

export interface NostrRelayPublisherApi {
  readonly getRelayUrls: () => ReadonlyArray<string>
  readonly publishSignedEvent: (
    event: SignedNostrEvent
  ) => Effect.Effect<NostrPublishResult, NostrRelayPublisherError>
  readonly fetchActivePylonBeacons: (
    opts?: FetchActivePylonBeaconsOptions
  ) => Effect.Effect<ReadonlyArray<FleetPylonSwarmCandidate>, NostrRelayPublisherError>
}

export class NostrRelayPublisher extends Context.Service<
  NostrRelayPublisher,
  NostrRelayPublisherApi
>()("openagents/NostrRelayPublisher") {}

export const parseConfiguredNostrRelays = (
  rawPrimary: string | undefined,
  rawFallback: string | undefined,
  enabledFlag: boolean
): ReadonlyArray<string> => {
  const combined = (rawPrimary ?? rawFallback ?? "").trim()
  if (
    combined.toLowerCase() === "none" ||
    combined.toLowerCase() === "disabled" ||
    combined === "0" ||
    combined.toLowerCase() === "false"
  ) {
    return []
  }
  if (combined.length > 0) {
    const urls = combined
      .split(",")
      .map((u) => u.trim())
      .filter((u) => u.startsWith("wss://") || u.startsWith("ws://"))
    return Array.from(new Set(urls))
  }
  return enabledFlag ? [DEFAULT_OPENAGENTS_NOSTR_RELAY_URL] : []
}

export const resolveNostrRelayConfigEffect: Effect.Effect<{
  readonly relayUrls: ReadonlyArray<string>
  readonly enabled: boolean
}> = Effect.gen(function*() {
  const oaRelaysOpt = yield* Config.option(Config.String("OA_NOSTR_RELAYS")).pipe(
    Effect.orElseSucceed(() => Option.none<string>())
  )
  const openagentsRelaysOpt = yield* Config.option(Config.String("OPENAGENTS_NOSTR_RELAYS")).pipe(
    Effect.orElseSucceed(() => Option.none<string>())
  )
  const enabledOpt = yield* Config.option(Config.String("OA_NOSTR_RELAY_ENABLED")).pipe(
    Effect.orElseSucceed(() => Option.none<string>())
  )
  const rawPrimary = Option.getOrUndefined(oaRelaysOpt)
  const rawFallback = Option.getOrUndefined(openagentsRelaysOpt)
  const explicitEnabledRaw = Option.getOrUndefined(enabledOpt)?.trim().toLowerCase()
  const enabled =
    explicitEnabledRaw === "1" ||
    explicitEnabledRaw === "true" ||
    Boolean((rawPrimary ?? rawFallback ?? "").trim().length > 0)
  return {
    relayUrls: parseConfiguredNostrRelays(rawPrimary, rawFallback, enabled),
    enabled
  }
})

const defaultWebSocketFactory: WebSocketFactory | undefined =
  typeof globalThis.WebSocket === "function"
    ? (url: string) => new globalThis.WebSocket(url) as unknown as NostrWebSocketLike
    : undefined

const attachWsHandlers = (
  ws: NostrWebSocketLike,
  handlers: {
    readonly onOpen: () => void
    readonly onMessage: (text: string) => void
    readonly onError: () => void
    readonly onClose: () => void
  }
): void => {
  const decodeData = (raw: unknown): string | null => {
    if (typeof raw === "string") return raw
    if (raw instanceof Uint8Array) return new TextDecoder().decode(raw)
    if (raw instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(raw))
    return null
  }
  if (typeof ws.addEventListener === "function") {
    ws.addEventListener("open", () => handlers.onOpen())
    ws.addEventListener("message", (ev) => {
      const text = decodeData(ev?.data)
      if (text !== null) handlers.onMessage(text)
    })
    ws.addEventListener("error", () => handlers.onError())
    ws.addEventListener("close", () => handlers.onClose())
    return
  }
  ws.onopen = () => handlers.onOpen()
  ws.onmessage = (ev) => {
    const text = decodeData(ev?.data)
    if (text !== null) handlers.onMessage(text)
  }
  ws.onerror = () => handlers.onError()
  ws.onclose = () => handlers.onClose()
}

const closeWsSafely = (ws: NostrWebSocketLike): void => {
  try {
    ws.close()
  } catch {
    return
  }
}

const parseAtLevel = (raw: unknown): FleetAtLevel => {
  if (raw === 4 || raw === "4" || raw === "tee" || raw === "tee-gpu" || raw === "tee-cloud") return 4
  if (raw === 3 || raw === "3" || raw === "measured-bare-metal" || raw === "bare-metal") return 3
  if (raw === 2 || raw === "2" || raw === "hardened-os") return 2
  return 1
}

const parseModelFamily = (raw: unknown, modelStr: string): FleetModelFamily | undefined => {
  if (
    raw === "qwen4" ||
    raw === "inkling2_mini" ||
    raw === "inkling2_mini_base" ||
    raw === "muse_glimmer"
  ) {
    return raw
  }
  const lower = modelStr.toLowerCase()
  if (lower.includes("inkling-2-mini-base") || lower.includes("inkling2_mini_base")) {
    return "inkling2_mini_base"
  }
  if (lower.includes("inkling")) return "inkling2_mini"
  if (lower.includes("glimmer")) return "muse_glimmer"
  if (lower.includes("qwen4")) return "qwen4"
  return undefined
}

const extractSha256Artifact = (raw: string): string | null => {
  const m = /(?:^|@)sha256:([0-9a-f]{64})$/i.exec(raw.trim())
  if (m && m[1]) return m[1].toLowerCase()
  if (HEX_64_RE.test(raw.trim())) return raw.trim().toLowerCase()
  return null
}

/**
 * Verifies a BIP-340 Schnorr-signed `NIP-PYLON` `kind: 30200` beacon event
 * (`oa:pylon-beacon:v1` / `oa:pylon-beacon:v2`) and projects it into a
 * `FleetPylonSwarmCandidate` when online and unexpired.
 */
export const projectPylonBeaconToSwarmCandidate = (
  event: SignedNostrEvent,
  opts?: {
    readonly nowMs?: number | undefined
    readonly endpointOverride?: string | undefined
    readonly defaultModelMerkleRoot?: string | undefined
  }
): FleetPylonSwarmCandidate | null => {
  if (event.kind !== PYLON_BEACON_KIND) return null
  if (!verifyNostrEvent(event).ok) return null

  const tTag = event.tags.find((t) => t[0] === "t")?.[1]
  if (tTag !== "oa:pylon-beacon:v1" && tTag !== "oa:pylon-beacon:v2") return null

  const xTag = event.tags.find((t) => t[0] === "x")?.[1]
  if (xTag !== undefined) {
    const contentSha = crypto.createHash("sha256").update(event.content, "utf8").digest("hex")
    if (contentSha !== xTag.trim().toLowerCase()) return null
  }

  let body: Record<string, unknown>
  try {
    const parsed = JSON.parse(event.content)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
    body = parsed as Record<string, unknown>
  } catch {
    return null
  }

  const version = body["v"]
  if (version !== "openagents.pylon-beacon.v1" && version !== "openagents.pylon-beacon.v2") {
    return null
  }
  const pubkey = event.pubkey.trim().toLowerCase()
  if (typeof body["provider"] === "string" && body["provider"].trim().toLowerCase() !== pubkey) {
    return null
  }
  if (body["status"] !== "online") return null

  if (opts?.nowMs !== undefined) {
    const nowSec = Math.floor(opts.nowMs / 1000)
    const expTag = Number(event.tags.find((t) => t[0] === "expiration")?.[1])
    const validUntil = typeof body["valid_until"] === "number" ? body["valid_until"] : expTag
    if (Number.isFinite(validUntil) && validUntil > 0 && nowSec > validUntil) {
      return null
    }
  }

  const groupRaw =
    body["group"] && typeof body["group"] === "object" && !Array.isArray(body["group"])
      ? (body["group"] as Record<string, unknown>)
      : null
  if (groupRaw !== null) {
    if (groupRaw["role"] !== "head" || groupRaw["readiness"] !== "ready") {
      return null
    }
  }

  const dTag = event.tags.find((t) => t[0] === "d")?.[1]?.trim() ?? ""
  const pylonSlug =
    typeof body["pylon"] === "string" && body["pylon"].trim().length > 0
      ? body["pylon"].trim()
      : dTag
  if (pylonSlug.length === 0) return null

  const meta =
    body["meta"] && typeof body["meta"] === "object" && !Array.isArray(body["meta"])
      ? (body["meta"] as Record<string, unknown>)
      : {}

  const explicitEndpointTag =
    event.tags.find((t) => (t[0] === "endpoint" || t[0] === "r") && typeof t[1] === "string")?.[1]?.trim() ??
    ""
  const metaEndpoint =
    typeof meta["endpoint_url"] === "string"
      ? meta["endpoint_url"].trim()
      : typeof meta["oaci_url"] === "string"
        ? meta["oaci_url"].trim()
        : ""
  const endpointUrl =
    (opts?.endpointOverride ?? "").trim() ||
    metaEndpoint ||
    explicitEndpointTag ||
    `https://pylon.openagents.com/oaci/${pubkey}/${encodeURIComponent(pylonSlug)}`

  const services = Array.isArray(body["services"])
    ? (body["services"] as ReadonlyArray<Record<string, unknown>>)
    : []
  const firstModel = typeof services[0]?.["model"] === "string" ? (services[0]["model"] as string) : ""
  const groupArtifact = typeof groupRaw?.["artifact"] === "string" ? (groupRaw["artifact"] as string) : ""
  const metaMerkle = typeof meta["model_merkle_root"] === "string" ? meta["model_merkle_root"].trim() : ""

  const modelMerkleRoot =
    extractSha256Artifact(firstModel) ??
    extractSha256Artifact(groupArtifact) ??
    (metaMerkle.length > 0 ? metaMerkle : undefined) ??
    opts?.defaultModelMerkleRoot ??
    "psionic-qwen4-v15-canonical"

  const slotsObj =
    body["slots"] && typeof body["slots"] === "object" && !Array.isArray(body["slots"])
      ? (body["slots"] as Record<string, unknown>)
      : {}
  const totalSlots =
    typeof slotsObj["total"] === "number" && Number.isFinite(slotsObj["total"]) && slotsObj["total"] >= 1
      ? Math.min(64, Math.trunc(slotsObj["total"]))
      : 1
  const freeSlots =
    typeof slotsObj["free"] === "number" && Number.isFinite(slotsObj["free"]) && slotsObj["free"] >= 0
      ? Math.min(totalSlots, Math.trunc(slotsObj["free"]))
      : totalSlots

  const atLevel = parseAtLevel(meta["at_level"])
  const zdrCapable =
    typeof meta["zdr_capable"] === "boolean" ? meta["zdr_capable"] : atLevel === 4
  const maxInputBytes =
    typeof meta["max_input_bytes"] === "number" && Number.isFinite(meta["max_input_bytes"])
      ? Math.max(16_384, Math.trunc(meta["max_input_bytes"]))
      : 98_304
  const maxCtxTokens =
    typeof meta["max_ctx_tokens"] === "number" && Number.isFinite(meta["max_ctx_tokens"])
      ? Math.max(4_096, Math.trunc(meta["max_ctx_tokens"]))
      : Math.max(32_768, Math.floor(maxInputBytes / 3))

  const answerProfile =
    meta["answer_profile"] &&
    typeof meta["answer_profile"] === "object" &&
    !Array.isArray(meta["answer_profile"])
      ? (meta["answer_profile"] as Record<string, unknown>)
      : {}
  const estimatedTtftMs =
    typeof answerProfile["first_token_ms"] === "number" && Number.isFinite(answerProfile["first_token_ms"])
      ? Math.max(1, Math.trunc(answerProfile["first_token_ms"]))
      : typeof meta["estimated_ttft_ms"] === "number" && Number.isFinite(meta["estimated_ttft_ms"])
        ? Math.max(1, Math.trunc(meta["estimated_ttft_ms"]))
        : 220

  const swarmMode: FleetSwarmMode =
    meta["swarm_mode"] === "S1_whole" ||
    meta["swarm_mode"] === "S2_split" ||
    meta["swarm_mode"] === "S3_moa"
      ? meta["swarm_mode"]
      : groupRaw !== null
        ? "S2_split"
        : "S1_whole"

  const productMask =
    typeof meta["product_mask"] === "number" && Number.isFinite(meta["product_mask"])
      ? Math.max(1, Math.trunc(meta["product_mask"]))
      : groupRaw !== null
        ? 2
        : 1

  const modelFamily = parseModelFamily(meta["model_family"], firstModel)
  const oaciKeysUrl =
    typeof meta["oaci_keys_url"] === "string" && meta["oaci_keys_url"].trim().length > 0
      ? meta["oaci_keys_url"].trim()
      : undefined
  const oaciEnabled =
    typeof meta["oaci_enabled"] === "boolean"
      ? meta["oaci_enabled"]
      : oaciKeysUrl !== undefined
        ? true
        : undefined
  const rawLora = meta["lora_sha256"]
  const loraSha256 =
    typeof rawLora === "string" && HEX_64_RE.test(rawLora.trim())
      ? rawLora.trim().toLowerCase()
      : null

  const pylonId =
    typeof meta["pylon_id"] === "string" && meta["pylon_id"].trim().length > 0
      ? meta["pylon_id"].trim()
      : pylonSlug

  return {
    pylonId,
    pylonPubkey: pubkey,
    ...(typeof body["label"] === "string" && body["label"].trim().length > 0
      ? { label: body["label"].trim() }
      : {}),
    endpointUrl,
    ...(oaciKeysUrl !== undefined ? { oaciKeysUrl } : {}),
    ...(oaciEnabled !== undefined ? { oaciEnabled } : {}),
    region:
      typeof meta["region"] === "string" && meta["region"].trim().length > 0
        ? meta["region"].trim()
        : "global",
    healthy: freeSlots > 0 || totalSlots > 0,
    atLevel,
    zdrCapable,
    pylonXpLevel:
      typeof meta["pylon_xp_level"] === "number" && Number.isFinite(meta["pylon_xp_level"])
        ? Math.max(1, Math.trunc(meta["pylon_xp_level"]))
        : 1,
    strikes: 0,
    maxCtxTokens,
    productMask,
    swarmMode,
    ...(typeof meta["rtt_ms"] === "number" && Number.isFinite(meta["rtt_ms"])
      ? { rttMs: Math.max(0, Math.trunc(meta["rtt_ms"])) }
      : {}),
    estimatedTtftMs,
    modelMerkleRoot,
    loraSha256,
    ...(modelFamily !== undefined ? { modelFamily } : {}),
    activeSlots: Math.max(0, totalSlots - freeSlots),
    maxSlots: totalSlots
  }
}

export const makeNostrRelayPublisher = (
  config: NostrRelayPublisherConfig = {}
): Effect.Effect<NostrRelayPublisherApi> =>
  Effect.gen(function*() {
    const envConfig =
      config.relayUrls !== undefined
        ? {
            relayUrls: config.relayUrls.filter(
              (u) => u.startsWith("wss://") || u.startsWith("ws://")
            ),
            enabled: config.enabled ?? config.relayUrls.length > 0
          }
        : yield* resolveNostrRelayConfigEffect

    const relayUrls =
      config.enabled === true && envConfig.relayUrls.length === 0
        ? [DEFAULT_OPENAGENTS_NOSTR_RELAY_URL]
        : envConfig.relayUrls

    const defaultTimeoutMs = Math.max(
      250,
      Math.trunc(config.timeoutMs ?? DEFAULT_NOSTR_WSS_TIMEOUT_MS)
    )
    const wsFactory = config.webSocketFactory ?? defaultWebSocketFactory

    const publishToSingleRelay = (
      relayUrl: string,
      event: SignedNostrEvent
    ): Effect.Effect<NostrRelayAck> => {
      if (!wsFactory) {
        return Effect.succeed({
          relayUrl,
          ok: false,
          accepted: false,
          message: "WebSocket implementation unavailable",
          timedOut: false
        })
      }
      return Effect.callback<NostrRelayAck>((resume) => {
        let settled = false
        let ws: NostrWebSocketLike
        try {
          ws = wsFactory(relayUrl)
        } catch (err) {
          resume(
            Effect.succeed({
              relayUrl,
              ok: false,
              accepted: false,
              message: err instanceof Error ? err.message : "Failed to construct WebSocket",
              timedOut: false
            })
          )
          return
        }

        const finish = (ack: NostrRelayAck) => {
          if (settled) return
          settled = true
          closeWsSafely(ws)
          resume(Effect.succeed(ack))
        }

        attachWsHandlers(ws, {
          onOpen: () => {
            try {
              ws.send(JSON.stringify(["EVENT", event]))
            } catch (err) {
              finish({
                relayUrl,
                ok: false,
                accepted: false,
                message: err instanceof Error ? err.message : "WebSocket send failed",
                timedOut: false
              })
            }
          },
          onMessage: (text) => {
            let parsed: unknown
            try {
              parsed = JSON.parse(text)
            } catch {
              return
            }
            if (!Array.isArray(parsed) || parsed[0] !== "OK" || parsed[1] !== event.id) {
              return
            }
            const accepted = parsed[2] === true
            const message = typeof parsed[3] === "string" ? parsed[3] : ""
            finish({
              relayUrl,
              ok: accepted,
              accepted,
              message,
              timedOut: false
            })
          },
          onError: () =>
            finish({
              relayUrl,
              ok: false,
              accepted: false,
              message: "WebSocket transport error",
              timedOut: false
            }),
          onClose: () =>
            finish({
              relayUrl,
              ok: false,
              accepted: false,
              message: "WebSocket closed before OK ack",
              timedOut: false
            })
        })

        return Effect.sync(() => {
          settled = true
          closeWsSafely(ws)
        })
      }).pipe(
        Effect.timeoutOption(Duration.millis(defaultTimeoutMs)),
        Effect.map((opt) =>
          Option.isSome(opt)
            ? opt.value
            : {
                relayUrl,
                ok: false,
                accepted: false,
                message: "Timed out waiting for relay OK ack",
                timedOut: true
              }
        )
      )
    }

    const publishSignedEvent: NostrRelayPublisherApi["publishSignedEvent"] = Effect.fn(
      "NostrRelayPublisher.publishSignedEvent"
    )(function*(event) {
      if (!ALLOWED_OUTBOUND_NOSTR_KINDS.has(event.kind)) {
        return yield* Effect.fail(
          new NostrRelayPublisherError({
            code: "unsupported_kind",
            message: `Unsupported outbound Nostr event kind ${event.kind}.`
          })
        )
      }
      if (!verifyNostrEvent(event).ok) {
        return yield* Effect.fail(
          new NostrRelayPublisherError({
            code: "invalid_signature",
            message: `Invalid BIP-340 Schnorr signature on kind ${event.kind} event ${event.id}.`
          })
        )
      }
      if (relayUrls.length === 0) {
        return {
          eventId: event.id,
          kind: event.kind,
          relaysAttempted: 0,
          relaysAcked: 0,
          results: []
        }
      }
      const results = yield* Effect.all(
        relayUrls.map((url) => publishToSingleRelay(url, event)),
        { concurrency: "unbounded" }
      )
      const relaysAcked = results.filter((r) => r.ok && r.accepted).length
      return {
        eventId: event.id,
        kind: event.kind,
        relaysAttempted: relayUrls.length,
        relaysAcked,
        results
      }
    })

    const fetchFromSingleRelay = (
      relayUrl: string,
      sinceSec: number,
      limit: number,
      timeoutMs: number
    ): Effect.Effect<ReadonlyArray<SignedNostrEvent>> => {
      if (!wsFactory) return Effect.succeed([])
      const subId = `pylons-${crypto.randomBytes(6).toString("hex")}`
      return Effect.callback<ReadonlyArray<SignedNostrEvent>>((resume) => {
        let settled = false
        const events: Array<SignedNostrEvent> = []
        let ws: NostrWebSocketLike
        try {
          ws = wsFactory(relayUrl)
        } catch {
          resume(Effect.succeed([]))
          return
        }

        const finish = () => {
          if (settled) return
          settled = true
          closeWsSafely(ws)
          resume(Effect.succeed(events))
        }

        attachWsHandlers(ws, {
          onOpen: () => {
            try {
              ws.send(
                JSON.stringify([
                  "REQ",
                  subId,
                  {
                    kinds: [PYLON_BEACON_KIND],
                    "#t": [...PYLON_BEACON_TAGS],
                    since: sinceSec,
                    limit
                  }
                ])
              )
            } catch {
              finish()
            }
          },
          onMessage: (text) => {
            let parsed: unknown
            try {
              parsed = JSON.parse(text)
            } catch {
              return
            }
            if (!Array.isArray(parsed)) return
            if (parsed[0] === "EVENT" && parsed[1] === subId && parsed[2] && typeof parsed[2] === "object") {
              events.push(parsed[2] as SignedNostrEvent)
            } else if (parsed[0] === "EOSE" && parsed[1] === subId) {
              try {
                ws.send(JSON.stringify(["CLOSE", subId]))
              } catch {
                closeWsSafely(ws)
              }
              finish()
            } else if (parsed[0] === "CLOSED" && parsed[1] === subId) {
              finish()
            }
          },
          onError: () => finish(),
          onClose: () => finish()
        })

        return Effect.sync(() => {
          settled = true
          closeWsSafely(ws)
        })
      }).pipe(
        Effect.timeoutOption(Duration.millis(timeoutMs)),
        Effect.map((opt) => (Option.isSome(opt) ? opt.value : []))
      )
    }

    const fetchActivePylonBeacons: NostrRelayPublisherApi["fetchActivePylonBeacons"] = Effect.fn(
      "NostrRelayPublisher.fetchActivePylonBeacons"
    )(function*(opts) {
      if (relayUrls.length === 0) return []
      const nowMs = yield* Clock.currentTimeMillis
      const nowSec = Math.floor(nowMs / 1000)
      const sinceSec = opts?.sinceSec !== undefined ? Math.max(0, Math.trunc(opts.sinceSec)) : Math.max(0, nowSec - 300)
      const limit = Math.min(256, Math.max(1, Math.trunc(opts?.limit ?? 128)))
      const timeoutMs = Math.max(250, Math.trunc(opts?.timeoutMs ?? defaultTimeoutMs))

      const batches = yield* Effect.all(
        relayUrls.map((url) => fetchFromSingleRelay(url, sinceSec, limit, timeoutMs)),
        { concurrency: "unbounded" }
      )

      const newestByCoord = new Map<string, SignedNostrEvent>()
      for (const batch of batches) {
        for (const ev of batch) {
          if (!ev || ev.kind !== PYLON_BEACON_KIND || typeof ev.pubkey !== "string") continue
          const dTag = Array.isArray(ev.tags) ? (ev.tags.find((t) => t[0] === "d")?.[1] ?? "") : ""
          const coord = `${ev.pubkey.toLowerCase()}:${dTag}`
          const prior = newestByCoord.get(coord)
          if (!prior || ev.created_at > prior.created_at) {
            newestByCoord.set(coord, ev)
          }
        }
      }

      const candidates: Array<FleetPylonSwarmCandidate> = []
      for (const ev of newestByCoord.values()) {
        const projected = projectPylonBeaconToSwarmCandidate(ev, {
          nowMs,
          defaultModelMerkleRoot: opts?.defaultModelMerkleRoot ?? config.defaultModelMerkleRoot
        })
        if (projected !== null) {
          candidates.push(projected)
        }
      }
      return candidates
    })

    return {
      getRelayUrls: () => relayUrls,
      publishSignedEvent,
      fetchActivePylonBeacons
    }
  })

export const makeNostrRelayPublisherLayer = (
  config: NostrRelayPublisherConfig = {}
): Layer.Layer<NostrRelayPublisher> =>
  Layer.effect(NostrRelayPublisher, makeNostrRelayPublisher(config))
