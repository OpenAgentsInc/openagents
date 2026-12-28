/**
 * OpenAgents Transaction Explorer HTTP API, SSE Stream & Markdown Mirrors (`#15022` `EX-05`).
 *
 * Architectural boundary (`check-architecture.mjs`):
 *   - Public routes read ONLY projected public surfaces via `ExplorerLedgerService`.
 *   - Zero direct references to sealed metadata tables; owner-scoped `/me/transactions`
 *     and `/disclosure` require authenticated `Auth` principal (`NIP-98` or session/Bearer).
 *   - Real-time SSE (`GET /api/v1/explorer/stream`) emits ONLY `L0`–`L2` `explorer.tx.settled`
 *     and closed-epoch `k >= 5` `explorer.rollup.closed` frames (`0` real-time `L3` frames).
 */
import { CoalesceApp, CoalescePage } from "@openagentsinc/coalesce/server"
import {
  EXPLORER_DISCLOSURE_LEVELS,
  EXPLORER_RAILS,
  EXPLORER_ROLLUP_GRANULARITIES,
  EXPLORER_TX_FAMILIES,
  EXPLORER_TX_KINDS,
  ExplorerDisclosureChangeV1Schema,
  ExplorerTxAttestationV1Schema,
  type ExplorerDisclosureLevel,
  type ExplorerRail,
  type ExplorerRollupGranularity,
  type ExplorerTxAttestationV1,
  type ExplorerTxFamily,
  type ExplorerTxKind
} from "@openagentsinc/shared/explorer.ts"
import { verifyNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { Clock, Duration, Effect, Option, Queue, Schedule, Schema, Stream } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth, AuthError } from "../Auth.ts"
import {
  renderExplorerActorMarkdown,
  renderExplorerArtifactMarkdown,
  renderExplorerOverviewMarkdown,
  renderExplorerTxMarkdown
} from "../explorer/explorerGraphAndMarkdown.ts"
import {
  ExplorerLedgerError,
  ExplorerLedgerService,
  type ExplorerSseEvent
} from "../explorer/ExplorerLedgerService.ts"
import { readClientIp, sseHeaders, ssePing } from "../http/apiRouteHelpers.ts"
import {
  declareRoute,
  type DeclaredRouteSpec,
  EXPLORER_ROUTE_AUTH_SPECS,
  EXPLORER_ROUTE_SPECS
} from "./routeAuth.ts"
import {
  DEFAULT_EXPLORER_COALESCE_PROPS,
  ExplorerCoalescePropsSchema,
  renderExplorerCoalesceView,
  type ExplorerCoalesceLane,
  type ExplorerCoalesceProps,
  type ExplorerCoalesceRow
} from "../../client/pages/ExplorerPage.ts"

export { EXPLORER_ROUTE_SPECS }

const ROUTE_EXPLORER_COALESCE: DeclaredRouteSpec = {
  method: "GET",
  path: "/explorer/coalesce",
  authScope: "public",
  summary: "Render the React-free CoalescePage ExplorerPage SSR and X-Coalesce JSON visit envelope"
}

export const ExplorerCoalescePage = CoalescePage.define({
  component: "ExplorerPage",
  theme: "psionic",
  title: "OpenAgents Explorer",
  propsSchema: ExplorerCoalescePropsSchema,
  render: renderExplorerCoalesceView
})

const shortTxKindTitle = (txKind: ExplorerTxKind): string => {
  switch (txKind) {
    case "earn_trace_sale":
      return "Trace sale"
    case "earn_bug_report_bounty":
      return "Bug bounty"
    case "earn_validator_replay":
      return "Validator replay"
    case "earn_zealot_rollout":
      return "Rollout batch"
    case "earn_swarm_seeding":
      return "Swarm seeding"
    case "earn_diloco_gradient":
      return "Gradient round"
    case "earn_github_bounty":
      return "Issue bounty"
    case "earn_psionic_optimization":
      return "Optimization pass"
    case "author_royalty_sweep":
      return "Royalty sweep"
    case "pylon_swarm_nleg_settlement":
      return "Swarm turn"
    case "capability_x402_split":
      return "Tool call"
    case "p2p_spark_transfer":
      return "Spark transfer"
    case "cloud_credit_grant_or_topup":
      return "Pool earmark"
    default:
      return "Settlement"
  }
}

export const buildExplorerCoalescePropsFromLedger = (
  ledger: ExplorerLedgerService["Service"],
  options?: {
    readonly signedIn?: boolean | undefined
    readonly query?: string | undefined
    readonly lane?: ExplorerCoalesceLane | undefined
  }
): Effect.Effect<ExplorerCoalesceProps, ExplorerLedgerError> =>
  Effect.gen(function* () {
    const page = yield* ledger.listTransactions({ limit: 25, includeRollups: false })
    const rows: Array<ExplorerCoalesceRow> = page.items.map((tx) => {
      const lane: ExplorerCoalesceLane =
        tx.family === "earn_lanes" ||
        tx.family === "modular_royalties" ||
        tx.family === "sovereign_commerce"
          ? tx.family
          : "all"
      const grossMsat = tx.conservation?.grossInMsat ?? 0
      const grossUsdMicros = tx.conservation?.grossInUsdMicros ?? 0
      const primarySats = Math.floor(grossMsat / 1_000)
      const amountLabel =
        tx.primaryUnit === "usd_micros"
          ? `$${(grossUsdMicros / 1_000_000).toFixed(2)}`
          : `${primarySats.toLocaleString("en-US")} sats`
      const railLabel =
        tx.rail === "spark_l2"
          ? "Spark"
          : tx.rail === "lightning_bolt11"
            ? "Lightning"
            : tx.rail === "bitcoin_l1_taproot"
              ? "Taproot"
              : "Credits"
      const creditLeg = tx.legs.find((l) => l.direction === "credit")
      const shortActor =
        creditLeg?.actorKey.startsWith("npub:")
          ? creditLeg.actorKey.slice(5, 15)
          : creditLeg?.actorKey.startsWith("pool:")
            ? "Treasury"
            : (creditLeg?.actorKey ?? "Pool")
      return {
        txId: tx.txId,
        title: shortTxKindTitle(tx.txKind),
        lane,
        railLabel,
        amountLabel,
        actorLabel: shortActor,
        realBitcoinMoved: tx.realBitcoinMoved,
        conserved: tx.conservation?.conserved ?? false,
        disclosureLevel: tx.disclosureLevel
      }
    })
    return {
      ...DEFAULT_EXPLORER_COALESCE_PROPS,
      signedIn: options?.signedIn ?? false,
      searchQuery: options?.query ?? "",
      lane: options?.lane ?? "all",
      selectedTxId: rows[0]?.txId ?? null,
      rows
    }
  })

const PUBLIC_JSON_HEADERS = {
  "cache-control": "public, max-age=5, stale-while-revalidate=30",
  "x-content-type-options": "nosniff"
} as const

const NO_STORE_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff"
} as const

const PUBLIC_MD_HEADERS = {
  "cache-control": "public, max-age=15, stale-while-revalidate=60",
  "x-content-type-options": "nosniff"
} as const

const sseEncoder = new TextEncoder()

const encodeNamedSseFrame = (eventName: string, seq: number, payload: unknown): Uint8Array =>
  sseEncoder.encode(`event: ${eventName}\nid: ${seq}\ndata: ${JSON.stringify(payload)}\n\n`)

const jsonPublic = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: PUBLIC_JSON_HEADERS
  }).pipe(Effect.orDie)

const jsonPrivate = (
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: extraHeaders ? { ...NO_STORE_HEADERS, ...extraHeaders } : NO_STORE_HEADERS
  }).pipe(Effect.orDie)

const markdownResponse = (
  markdown: string,
  canonicalPath: string,
  origin: string
): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.text(markdown, {
    status: 200,
    contentType: "text/markdown; charset=utf-8",
    headers: {
      ...PUBLIC_MD_HEADERS,
      link: `<${origin}${canonicalPath}>; rel="canonical"`
    }
  })

const resolveRequestOrigin = (req: HttpServerRequest.HttpServerRequest): string => {
  const fwdProto = req.headers["x-forwarded-proto"]
  const proto =
    typeof fwdProto === "string" && (fwdProto.trim() === "http" || fwdProto.trim() === "https")
      ? fwdProto.trim()
      : "https"
  const fwdHost = req.headers["x-forwarded-host"] ?? req.headers["host"]
  const host =
    typeof fwdHost === "string" && fwdHost.trim().length > 0 && !fwdHost.includes("/")
      ? fwdHost.trim()
      : "openagents.com"
  if (host.startsWith("localhost") || host.startsWith("127.0.0.1")) {
    return `http://${host}`
  }
  return `${proto}://${host}`
}

const parseSearchParams = (req: HttpServerRequest.HttpServerRequest): URLSearchParams => {
  try {
    return new URL(req.url, "http://localhost").searchParams
  } catch {
    return new URLSearchParams()
  }
}

const parseBoolParam = (params: URLSearchParams, key: string): boolean => {
  const raw = params.get(key)?.trim().toLowerCase()
  return raw === "1" || raw === "true" || raw === "yes"
}

const parsePositiveInt = (
  params: URLSearchParams,
  key: string,
  fallback: number,
  max: number
): number => {
  const raw = params.get(key)?.trim()
  if (!raw) return fallback
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(max, Math.max(1, Math.trunc(n)))
}

const isMemberOf = <T extends string>(
  allowed: ReadonlyArray<T>,
  candidate: string | null | undefined
): candidate is T => typeof candidate === "string" && (allowed as ReadonlyArray<string>).includes(candidate)

const decodeRequestJson = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<unknown, ExplorerLedgerError> =>
  Effect.gen(function* () {
    const raw = yield* req.text.pipe(
      Effect.mapError(
        () =>
          new ExplorerLedgerError({
            status: 400,
            code: "invalid_body",
            message: "Failed reading request body."
          })
      )
    )
    if (raw.trim().length === 0) {
      return yield* new ExplorerLedgerError({
        status: 400,
        code: "empty_body",
        message: "Request body must be non-empty JSON."
      })
    }
    return yield* Effect.try({
      try: () => JSON.parse(raw) as unknown,
      catch: () =>
        new ExplorerLedgerError({
          status: 400,
          code: "invalid_json",
          message: "Request body must be valid JSON."
        })
    })
  })

const IngestBatchBodySchema = Schema.Union([
  Schema.Array(ExplorerTxAttestationV1Schema),
  Schema.Struct({ attestations: Schema.Array(ExplorerTxAttestationV1Schema) }),
  Schema.Struct({ items: Schema.Array(ExplorerTxAttestationV1Schema) }),
  ExplorerTxAttestationV1Schema
])

const extractIngestBatch = (
  decoded: Schema.Schema.Type<typeof IngestBatchBodySchema>
): ReadonlyArray<ExplorerTxAttestationV1> => {
  if (Array.isArray(decoded)) return decoded as ReadonlyArray<ExplorerTxAttestationV1>
  if ("attestations" in decoded) return decoded.attestations as ReadonlyArray<ExplorerTxAttestationV1>
  if ("items" in decoded) return decoded.items as ReadonlyArray<ExplorerTxAttestationV1>
  return [decoded as ExplorerTxAttestationV1]
}

const mapExplorerRouteError = (
  err: unknown
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonPrivate({ error: "unauthenticated", code: "unauthenticated", message: err.message }, err.status)
  }
  if (err instanceof ExplorerLedgerError) {
    return jsonPrivate(
      { error: err.code, code: err.code, message: err.message },
      err.status,
      err.status === 429 ? { "retry-after": "60" } : undefined
    )
  }
  return jsonPrivate(
    {
      error: "explorer_error",
      code: "explorer_error",
      message: err instanceof Error ? err.message : "Explorer request failed."
    },
    500
  )
}

const decodeSegment = (raw: string): string => {
  try {
    return decodeURIComponent(raw).trim()
  } catch {
    return raw.trim()
  }
}

const extractPathSuffixAfter = (
  req: HttpServerRequest.HttpServerRequest,
  prefix: string
): string => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname
    if (!pathname.startsWith(prefix)) return ""
    return decodeSegment(pathname.slice(prefix.length))
  } catch {
    return ""
  }
}

const INGEST_WINDOW_MS = 60_000
const INGEST_MAX_REQUESTS_PER_IP = 120

export const ExplorerRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const auth = yield* Auth
    const ledger = yield* ExplorerLedgerService
    const ingestBucketByIp = new Map<string, { windowStartMs: number; count: number }>()
    let sseSeq = 0

    const enforceIngestRateLimit = (
      req: HttpServerRequest.HttpServerRequest,
      nowMs: number
    ): Effect.Effect<void, ExplorerLedgerError> =>
      Effect.suspend(() => {
        const ip = readClientIp(req) ?? "loopback"
        const bucket = ingestBucketByIp.get(ip)
        if (!bucket || nowMs - bucket.windowStartMs >= INGEST_WINDOW_MS) {
          if (ingestBucketByIp.size >= 4096) {
            ingestBucketByIp.clear()
          }
          ingestBucketByIp.set(ip, { windowStartMs: nowMs, count: 1 })
          return Effect.void
        }
        if (bucket.count >= INGEST_MAX_REQUESTS_PER_IP) {
          return Effect.fail(
            new ExplorerLedgerError({
              status: 429,
              code: "rate_limited",
              message: "Explorer ingest rate limit exceeded (120 requests/min/IP)."
            })
          )
        }
        bucket.count += 1
        return Effect.void
      })

    const serveArtifactJson = (rawArtifactKey: string) =>
      Effect.gen(function* () {
        const artifactKey = decodeSegment(rawArtifactKey)
        if (!artifactKey) {
          return yield* jsonPrivate(
            { error: "invalid_artifact_key", code: "invalid_artifact_key", message: "Missing artifactKey." },
            400
          )
        }
        const summary = yield* ledger.getArtifact(artifactKey)
        if (!summary) {
          return yield* jsonPrivate(
            { error: "not_found", code: "not_found", message: "Artifact not found." },
            404
          )
        }
        return yield* jsonPublic(summary, 200)
      }).pipe(Effect.catch(mapExplorerRouteError))

    const serveArtifactMarkdown = (
      req: HttpServerRequest.HttpServerRequest,
      rawArtifactKey: string
    ) =>
      Effect.gen(function* () {
        const cleaned = decodeSegment(rawArtifactKey.replace(/\.md$/i, ""))
        if (!cleaned) {
          return yield* jsonPrivate(
            { error: "not_found", code: "not_found", message: "Artifact not found." },
            404
          )
        }
        const artifact = yield* ledger.getArtifact(cleaned)
        if (!artifact) {
          return yield* jsonPrivate(
            { error: "not_found", code: "not_found", message: "Artifact not found." },
            404
          )
        }
        const origin = resolveRequestOrigin(req)
        return markdownResponse(
          renderExplorerArtifactMarkdown(origin, artifact),
          `/explorer/artifact/${encodeURIComponent(artifact.artifactKey)}.md`,
          origin
        )
      }).pipe(Effect.catch(mapExplorerRouteError))

    return [
      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.getStats, () =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis
          const stats = yield* ledger.getStats(nowMs)
          return yield* jsonPublic(stats, 200)
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.listTransactions, (req) =>
        Effect.gen(function* () {
          const params = parseSearchParams(req)
          const nowMs = yield* Clock.currentTimeMillis
          const limit = parsePositiveInt(params, "limit", 50, 200)
          const cursor = params.get("cursor")?.trim() || undefined
          const rawFamily = params.get("family")?.trim()
          const rawKind = params.get("txKind")?.trim() ?? params.get("kind")?.trim()
          const rawRail = params.get("rail")?.trim()
          const rawDisclosure = params.get("disclosure")?.trim()

          const family: ExplorerTxFamily | undefined = isMemberOf(EXPLORER_TX_FAMILIES, rawFamily)
            ? rawFamily
            : undefined
          const txKind: ExplorerTxKind | undefined = isMemberOf(EXPLORER_TX_KINDS, rawKind)
            ? rawKind
            : undefined
          const rail: ExplorerRail | undefined = isMemberOf(EXPLORER_RAILS, rawRail)
            ? rawRail
            : undefined
          const disclosure: ExplorerDisclosureLevel | undefined = isMemberOf(
            EXPLORER_DISCLOSURE_LEVELS,
            rawDisclosure
          )
            ? rawDisclosure
            : undefined

          const actor = params.get("actor")?.trim() || undefined
          const counterparty = params.get("counterparty")?.trim() || undefined
          const artifact = params.get("artifact")?.trim() || undefined
          const realBitcoinOnly = parseBoolParam(params, "realBitcoinOnly")
          const includeUnconfirmed = parseBoolParam(params, "includeUnconfirmed")
          const includeRollups = parseBoolParam(params, "includeRollups")

          const page = yield* ledger.listTransactions({
            limit,
            cursor,
            family,
            txKind,
            rail,
            disclosure,
            actor,
            counterparty,
            artifact,
            realBitcoinOnly,
            includeUnconfirmed,
            includeRollups,
            nowMs
          })
          return yield* jsonPublic(page, 200)
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.getTransaction, (req) =>
        Effect.gen(function* () {
          const routeParams = yield* HttpRouter.params
          const txId = decodeSegment(routeParams["txId"] ?? "")
          const searchParams = parseSearchParams(req)
          const includeUnconfirmed = parseBoolParam(searchParams, "includeUnconfirmed")
          const tx = yield* ledger.getPublicTransaction(txId, { includeUnconfirmed })
          if (!tx || tx.disclosureLevel === "L3_aggregate_only" || !tx.isPublicRowVisible) {
            return yield* jsonPrivate(
              { error: "not_found", code: "not_found", message: "Transaction not found." },
              404
            )
          }
          return yield* jsonPublic(tx, 200)
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.listRollups, (req) =>
        Effect.gen(function* () {
          const params = parseSearchParams(req)
          const nowMs = yield* Clock.currentTimeMillis
          const rawGranularity = params.get("granularity")?.trim()
          const rawFamily = params.get("family")?.trim()
          const rawRail = params.get("rail")?.trim()

          const granularity: ExplorerRollupGranularity | undefined = isMemberOf(
            EXPLORER_ROLLUP_GRANULARITIES,
            rawGranularity
          )
            ? rawGranularity
            : undefined
          const family: ExplorerTxFamily | undefined = isMemberOf(EXPLORER_TX_FAMILIES, rawFamily)
            ? rawFamily
            : undefined
          const rail: ExplorerRail | undefined = isMemberOf(EXPLORER_RAILS, rawRail)
            ? rawRail
            : undefined

          const items = yield* ledger.listRollups({
            granularity,
            family,
            rail,
            nowMs
          })
          return yield* jsonPublic({ items }, 200)
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.getActor, (req) =>
        Effect.gen(function* () {
          const routeParams = yield* HttpRouter.params
          const actorId = decodeSegment(routeParams["actorId"] ?? "")
          const params = parseSearchParams(req)
          const limit = parsePositiveInt(params, "limit", 25, 100)
          const detail = yield* ledger.getActor(actorId, { limit })
          if (!detail) {
            return yield* jsonPrivate(
              { error: "not_found", code: "not_found", message: "Actor not found." },
              404
            )
          }
          return yield* jsonPublic(detail, 200)
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.getArtifact, () =>
        Effect.gen(function* () {
          const routeParams = yield* HttpRouter.params
          return yield* serveArtifactJson(routeParams["artifactKey"] ?? "")
        })
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.getArtifactWildcard, (req) =>
        serveArtifactJson(extractPathSuffixAfter(req, "/api/v1/explorer/artifacts/"))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.getGraph, (req) =>
        Effect.gen(function* () {
          const params = parseSearchParams(req)
          const nowMs = yield* Clock.currentTimeMillis
          const rawWindow = params.get("window")?.trim()
          const window: "24h" | "7d" | "all" =
            rawWindow === "24h" || rawWindow === "7d" || rawWindow === "all"
              ? rawWindow
              : "all"
          const center = params.get("center")?.trim() || null
          const graph = yield* ledger.getGraph({ window, center, nowMs })
          return yield* jsonPublic(graph, 200)
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.streamEvents, (req) =>
        Effect.gen(function* () {
          const params = parseSearchParams(req)
          const replayLimit = params.has("replay")
            ? parsePositiveInt(params, "replay", 0, 25)
            : 0
          const once = parseBoolParam(params, "once")
          const replayPage =
            replayLimit > 0
              ? yield* ledger.listTransactions({ limit: replayLimit })
              : { items: [] }

          const readyBanner = sseEncoder.encode(": explorer-stream-ready\n\n")
          const replayFrames = replayPage.items
            .filter((tx) => tx.isPublicRowVisible && tx.disclosureLevel !== "L3_aggregate_only")
            .map((tx) =>
              encodeNamedSseFrame("explorer.tx.settled", ++sseSeq, {
                type: "explorer.tx.settled",
                tx,
                emittedAtMs: tx.settledAtMs
              })
            )

          if (once) {
            return HttpServerResponse.stream(
              Stream.fromIterable([readyBanner, ...replayFrames]),
              {
                status: 200,
                headers: sseHeaders
              }
            )
          }

          const liveFrames = Stream.callback<Uint8Array>((queue) =>
            Effect.acquireRelease(
              Effect.sync(() =>
                ledger.subscribeEvents((ev: ExplorerSseEvent) => {
                  // Hard real-time confidentiality gate: 0 real-time L3 frames ever leave SSE
                  if (
                    ev.type === "explorer.tx.settled" &&
                    (ev.tx.disclosureLevel === "L3_aggregate_only" || !ev.tx.isPublicRowVisible)
                  ) {
                    return
                  }
                  if (
                    ev.type === "explorer.rollup.closed" &&
                    !ev.bucket.isPrivateRollupPublished
                  ) {
                    return
                  }
                  Queue.offerAllUnsafe(queue, [encodeNamedSseFrame(ev.type, ++sseSeq, ev)])
                })
              ),
              (unsubscribe) =>
                Effect.sync(() => {
                  unsubscribe()
                })
            ).pipe(Effect.andThen(Effect.never))
          )

          const pings = Stream.fromSchedule(Schedule.spaced(Duration.seconds(15))).pipe(
            Stream.map(() => ssePing)
          )

          const combined: Stream.Stream<Uint8Array> = Stream.concat(
            Stream.fromIterable([readyBanner, ...replayFrames]),
            Stream.merge(liveFrames, pings)
          )

          return HttpServerResponse.stream(combined, {
            status: 200,
            headers: sseHeaders
          })
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.listMyTransactions, (req) =>
        Effect.gen(function* () {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = parseSearchParams(req)
          const limit = parsePositiveInt(params, "limit", 50, 200)
          const items = yield* ledger.listOwnerTransactions({
            accountId: principal.accountId,
            pubkeyHex: principal.nostrPubkey ?? null,
            limit
          })
          return yield* jsonPrivate({ items }, 200)
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.changeDisclosure, (req) =>
        Effect.gen(function* () {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const rawJson = yield* decodeRequestJson(req)
          const change = yield* Schema.decodeUnknownEffect(ExplorerDisclosureChangeV1Schema)(
            rawJson
          ).pipe(
            Effect.mapError(
              (err) =>
                new ExplorerLedgerError({
                  status: 400,
                  code: "schema_validation_failed",
                  message: err.message
                })
            )
          )
          const embeddedSigEvent =
            rawJson && typeof rawJson === "object" && !Array.isArray(rawJson)
              ? (rawJson as Record<string, unknown>)["nostrSigEvent"]
              : undefined
          if (embeddedSigEvent !== undefined && embeddedSigEvent !== null) {
            const evCheck = verifyNostrEvent(embeddedSigEvent)
            if (!evCheck.ok) {
              return yield* new ExplorerLedgerError({
                status: 422,
                code: "invalid_nostr_signature",
                message: `Disclosure signature verification failed: ${evCheck.reason}`
              })
            }
          }
          const updated = yield* ledger.changeDisclosure({
            accountId: principal.accountId,
            pubkeyHex: principal.nostrPubkey ?? null,
            change
          })
          return yield* jsonPrivate({ tx: updated }, 200)
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.ingestAttestations, (req) =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis
          yield* enforceIngestRateLimit(req, nowMs)
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const rawJson = yield* decodeRequestJson(req)
          const decoded = yield* Schema.decodeUnknownEffect(IngestBatchBodySchema)(rawJson).pipe(
            Effect.mapError(
              (err) =>
                new ExplorerLedgerError({
                  status: 400,
                  code: "schema_validation_failed",
                  message: err.message
                })
            )
          )
          const batch = extractIngestBatch(decoded)
          const ingested = yield* ledger.ingestAttestations(batch, {
            authenticatedAccountId: principal.accountId,
            authenticatedPubkeyHex: principal.nostrPubkey ?? null,
            ingestionSource:
              principal.authMethod === "nip98" ? "http_ingest_nip98" : "http_ingest_bearer",
            nowMs
          })
          return yield* jsonPrivate(ingested, 200)
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.getOverviewMarkdown, (req) =>
        Effect.gen(function* () {
          const origin = resolveRequestOrigin(req)
          const nowMs = yield* Clock.currentTimeMillis
          const [stats, page, rollups] = yield* Effect.all([
            ledger.getStats(nowMs),
            ledger.listTransactions({ limit: 25, nowMs }),
            ledger.listRollups({ nowMs })
          ])
          return markdownResponse(
            renderExplorerOverviewMarkdown({
              origin,
              stats,
              transactions: page.items,
              rollups
            }),
            "/explorer.md",
            origin
          )
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.getTransactionMarkdown, (req) =>
        Effect.gen(function* () {
          const routeParams = yield* HttpRouter.params
          const rawId = decodeSegment(routeParams["txId"] ?? "").replace(/\.md$/i, "")
          const tx = yield* ledger.getPublicTransaction(rawId)
          if (!tx || tx.disclosureLevel === "L3_aggregate_only" || !tx.isPublicRowVisible) {
            return yield* jsonPrivate(
              { error: "not_found", code: "not_found", message: "Transaction not found." },
              404
            )
          }
          const origin = resolveRequestOrigin(req)
          return markdownResponse(
            renderExplorerTxMarkdown(origin, tx),
            `/explorer/tx/${tx.txId}.md`,
            origin
          )
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.getActorMarkdown, (req) =>
        Effect.gen(function* () {
          const routeParams = yield* HttpRouter.params
          const rawActor = decodeSegment(routeParams["actorId"] ?? "").replace(/\.md$/i, "")
          const detail = yield* ledger.getActor(rawActor, { limit: 20 })
          if (!detail) {
            return yield* jsonPrivate(
              { error: "not_found", code: "not_found", message: "Actor not found." },
              404
            )
          }
          const origin = resolveRequestOrigin(req)
          return markdownResponse(
            renderExplorerActorMarkdown(origin, detail.actor, detail.recentTransactions),
            `/explorer/actor/${encodeURIComponent(detail.actor.slug ?? detail.actor.actorKey)}.md`,
            origin
          )
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.getArtifactMarkdown, (req) =>
        Effect.gen(function* () {
          const routeParams = yield* HttpRouter.params
          return yield* serveArtifactMarkdown(req, routeParams["artifactKey"] ?? "")
        })
      ),

      declareRoute(EXPLORER_ROUTE_AUTH_SPECS.getArtifactWildcardMarkdown, (req) =>
        Effect.gen(function* () {
          const suffix = extractPathSuffixAfter(req, "/explorer/artifact/")
          if (!suffix.toLowerCase().endsWith(".md")) {
            return yield* jsonPrivate(
              { error: "not_found", code: "not_found", message: "Artifact markdown not found." },
              404
            )
          }
          return yield* serveArtifactMarkdown(req, suffix)
        }).pipe(Effect.catch(mapExplorerRouteError))
      ),

      declareRoute(ROUTE_EXPLORER_COALESCE, (req) =>
        Effect.gen(function* () {
          const params = parseSearchParams(req)
          const rawLane = params.get("lane")?.trim()
          const lane: ExplorerCoalesceLane =
            rawLane === "earn_lanes" ||
            rawLane === "modular_royalties" ||
            rawLane === "sovereign_commerce"
              ? rawLane
              : "all"
          const rawTheme = params.get("theme")?.trim()
          const activeTheme =
            rawTheme === "darklit" || rawTheme === "arcade" ? rawTheme : "psionic"
          const principalOpt = yield* auth
            .resolveHeaders(req.headers, req.method, req.url)
            .pipe(Effect.option)
          const props = yield* buildExplorerCoalescePropsFromLedger(ledger, {
            signedIn: Option.isSome(principalOpt),
            query: params.get("q")?.trim() || "",
            lane
          })
          const coalesceApp = CoalesceApp.define({
            name: "openagents-explorer",
            config: { assetVersion: "v1" },
            routes: (router) => {
              router.get("/explorer/coalesce", (ctx) =>
                ExplorerCoalescePage.render(ctx, { ...props, activeTheme })
              )
            }
          })
          const webHeaders = new Headers()
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === "string") webHeaders.set(k, v)
          }
          const fullUrl = req.url.startsWith("http") ? req.url : `http://localhost${req.url}`
          const webRes = yield* Effect.promise(() =>
            coalesceApp.handle(new Request(fullUrl, { method: "GET", headers: webHeaders }))
          )
          const textBody = yield* Effect.promise(() => webRes.text())
          const outHeaders: Record<string, string> = {}
          webRes.headers.forEach((val, key) => {
            outHeaders[key] = val
          })
          return HttpServerResponse.text(textBody, {
            status: webRes.status,
            headers: outHeaders
          })
        }).pipe(Effect.catch(mapExplorerRouteError))
      )
    ]
  })
)
