/**
 * PirateFace + NostrFace Discovery, SWR Caching, Remote Swarm Control & Forge Publishing Handlers (`#14625`, `#14704`).
 */
import { Clock, Duration, Effect, Option, Ref, type Semaphore } from "effect"
import type { DesktopHostPresence } from "@openagentsinc/shared/desktop-host.ts"
import {
  PIRATEFACE_BY_SHA256_WEB_MAX_HASHES,
  redactPirateFaceText,
  sanitizePirateFaceMagnet,
  type MeshPirateFaceBySha256Match,
  type MeshPirateFaceBySha256Response,
  type MeshPirateFacePyramidResponse,
  type MeshPirateFaceSearchItem,
  type MeshPirateFaceSearchResponse
} from "@openagentsinc/shared/mesh.ts"
import { DEFAULT_NOSTRFACE_RELAYS, queryNostrFaceRelays } from "../lib/nostrfaceDiscovery.ts"
import {
  buildFallbackPyramidCategories,
  buildMagnetForPiecesRoot,
  buildPyramidResponseFromCategories,
  catalogEntryToSearchItem,
  DEFAULT_PUBLIC_PIRATEFACE_TRACKERS,
  formatByteSize,
  HEX_64_RE,
  isPlainRecord,
  MeshServiceError,
  PIRATEFACE_PINNED_CATALOG,
  putBoundedCache,
  sha256Hex,
  type MemoryMeshState,
  type MeshServiceApi,
  type MeshServiceDependencies,
  type PirateFaceCatalogEntry,
  type RawPyramidCategory
} from "./meshTypesAndCatalog.ts"

export const createMeshPirateFaceAndControlHandlers = (ctx: {
  readonly deps: MeshServiceDependencies
  readonly writeLock: Semaphore.Semaphore
  readonly stateRef: Ref.Ref<MemoryMeshState>
  readonly pfBaseUrl: string
  readonly pfFetch: typeof fetch
  readonly pfTimeoutMs: number
  readonly pfSwrFreshMs: number
  readonly pfSwrStaleMs: number
  readonly effectiveFleetEnv: Readonly<Record<string, string | undefined>>
  readonly listAccountHostsSafe: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<DesktopHostPresence>>
  readonly getForgeJob: MeshServiceApi["getForgeJob"]
}): Pick<
  MeshServiceApi,
  | "getPirateFacePyramid"
  | "searchPirateFace"
  | "lookupPirateFaceBySha256"
  | "dispatchRemoteSwarmControl"
  | "publishForgeJobToPirateFace"
> => {
  const {
    deps,
    writeLock,
    stateRef,
    pfBaseUrl,
    pfFetch,
    pfTimeoutMs,
    pfSwrFreshMs,
    pfSwrStaleMs,
    effectiveFleetEnv,
    listAccountHostsSafe,
    getForgeJob
  } = ctx

  const fetchPirateFaceJsonBounded = (
    path: string,
    init?: {
      readonly method?: "GET" | "POST"
      readonly body?: string
    }
  ): Effect.Effect<unknown | null> =>
    Effect.suspend(() => {
      const controller = new AbortController()
      const url = `${pfBaseUrl}${path}`
      return Effect.tryPromise({
        try: async () => {
          const res = await pfFetch(url, {
            method: init?.method ?? "GET",
            headers: {
              accept: "application/json",
              ...(init?.body !== undefined ? { "content-type": "application/json" } : {})
            },
            ...(init?.body !== undefined ? { body: init.body } : {}),
            redirect: "error",
            signal: controller.signal
          })
          if (!res.ok) return null
          const text = await res.text()
          return JSON.parse(text) as unknown
        },
        catch: () => null
      }).pipe(
        Effect.timeoutOption(Duration.millis(pfTimeoutMs)),
        Effect.onInterrupt(() => Effect.sync(() => controller.abort())),
        Effect.map((opt) => {
          if (Option.isNone(opt)) {
            controller.abort()
            return null
          }
          return opt.value
        }),
        Effect.orElseSucceed(() => null)
      )
    })

  const triggerSwrBackgroundRefresh = (
    inflightKey: string,
    refreshEffect: Effect.Effect<void>
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const shouldRun = yield* Ref.modify(stateRef, (cur) => {
        if (cur.pfInflightKeys.has(inflightKey)) {
          return [false, cur] as const
        }
        const nextKeys = new Set(cur.pfInflightKeys)
        nextKeys.add(inflightKey)
        return [true, { ...cur, pfInflightKeys: nextKeys }] as const
      })
      if (!shouldRun) return
      yield* refreshEffect.pipe(
        Effect.ensuring(
          Ref.update(stateRef, (cur) => {
            const nextKeys = new Set(cur.pfInflightKeys)
            nextKeys.delete(inflightKey)
            return { ...cur, pfInflightKeys: nextKeys }
          })
        ),
        Effect.ignore,
        Effect.forkDetach,
        Effect.asVoid
      )
    })

  const fetchLivePirateFacePyramid = (): Effect.Effect<MeshPirateFacePyramidResponse> =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis
      const state = yield* Ref.get(stateRef)
      const raw = yield* fetchPirateFaceJsonBounded("/api/swarm/categories")
      if (Array.isArray(raw)) {
        const categories: Array<RawPyramidCategory> = []
        const discoveredTrackers: Array<string> = []
        for (const item of raw) {
          if (!isPlainRecord(item)) continue
          const name = typeof item["name"] === "string" ? item["name"].trim() : ""
          if (name.length === 0) continue
          const seeders = Math.max(0, Math.trunc(Number(item["seeders"] ?? 0) || 0))
          const downloaders = Math.max(0, Math.trunc(Number(item["downloaders"] ?? 0) || 0))
          const topModels = Array.isArray(item["topModels"])
            ? item["topModels"].filter(
                (m): m is string => typeof m === "string" && m.trim().length > 0
              )
            : []
          if (Array.isArray(item["trackers"])) {
            for (const t of item["trackers"]) {
              if (typeof t === "string" && t.trim().length > 0) {
                discoveredTrackers.push(t.trim())
              }
            }
          }
          categories.push({ name, seeders, downloaders, topModels })
        }
        if (categories.length > 0) {
          const liveResp = buildPyramidResponseFromCategories({
            categories,
            nowMs,
            source: "live",
            cached: false,
            stale: false,
            trackers:
              discoveredTrackers.length > 0
                ? discoveredTrackers
                : DEFAULT_PUBLIC_PIRATEFACE_TRACKERS
          })
          yield* Ref.update(stateRef, (cur) => ({
            ...cur,
            pfPyramidCache: { value: liveResp, fetchedAtMs: nowMs }
          }))
          return liveResp
        }
      }
      const combinedCatalog: ReadonlyArray<PirateFaceCatalogEntry> = [
        ...PIRATEFACE_PINNED_CATALOG,
        ...Array.from(state.publishedAdaptersByJobId.values())
      ]
      const fallbackResp = buildPyramidResponseFromCategories({
        categories: buildFallbackPyramidCategories(combinedCatalog),
        nowMs,
        source: "fallback",
        cached: false,
        stale: false,
        trackers: DEFAULT_PUBLIC_PIRATEFACE_TRACKERS
      })
      yield* Ref.update(stateRef, (cur) => ({
        ...cur,
        pfPyramidCache: { value: fallbackResp, fetchedAtMs: nowMs }
      }))
      return fallbackResp
    })

  const getPirateFacePyramid: MeshServiceApi["getPirateFacePyramid"] = () =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis
      const state = yield* Ref.get(stateRef)
      const cached = state.pfPyramidCache
      if (cached !== null) {
        const ageMs = Math.max(0, nowMs - cached.fetchedAtMs)
        if (ageMs < pfSwrFreshMs) {
          return { ...cached.value, cached: true, stale: false }
        }
        if (ageMs < pfSwrStaleMs) {
          yield* triggerSwrBackgroundRefresh(
            "pyramid",
            fetchLivePirateFacePyramid().pipe(Effect.asVoid)
          )
          return { ...cached.value, cached: true, stale: true }
        }
      }
      return yield* fetchLivePirateFacePyramid()
    })

  const parseUpstreamSearchItems = (
    raw: unknown,
    fallbackCategory: string
  ): ReadonlyArray<MeshPirateFaceSearchItem> => {
    const list: ReadonlyArray<unknown> = Array.isArray(raw)
      ? raw
      : isPlainRecord(raw) && Array.isArray(raw["results"])
        ? raw["results"]
        : isPlainRecord(raw) && Array.isArray(raw["torrents"])
          ? raw["torrents"]
          : isPlainRecord(raw) && typeof raw["repoId"] === "string"
            ? [raw]
            : []
    const out: Array<MeshPirateFaceSearchItem> = []
    for (const item of list) {
      if (!isPlainRecord(item)) continue
      const repoId =
        typeof item["repoId"] === "string" && item["repoId"].trim().length > 0
          ? redactPirateFaceText(item["repoId"].trim())
          : typeof item["name"] === "string" && item["name"].trim().length > 0
            ? redactPirateFaceText(item["name"].trim())
            : ""
      if (repoId.length === 0) continue
      const rawRootCandidate =
        typeof item["piecesRoot"] === "string"
          ? item["piecesRoot"]
          : typeof item["root"] === "string"
            ? item["root"]
            : typeof item["btmh"] === "string"
              ? item["btmh"]
              : typeof item["infohashV2"] === "string"
                ? item["infohashV2"]
                : ""
      const cleanRoot = rawRootCandidate.trim().toLowerCase().replace(/^urn:btmh:1220/, "")
      const piecesRoot = HEX_64_RE.test(cleanRoot)
        ? cleanRoot
        : sha256Hex(`pirateface:bep52:${repoId}`)
      const name =
        typeof item["name"] === "string" && item["name"].trim().length > 0
          ? redactPirateFaceText(item["name"].trim())
          : repoId
      const category =
        typeof item["category"] === "string" && item["category"].trim().length > 0
          ? redactPirateFaceText(item["category"].trim().toLowerCase())
          : fallbackCategory || "reasoning"
      const expectedBytes =
        typeof item["expectedBytes"] === "number" &&
        Number.isFinite(item["expectedBytes"]) &&
        item["expectedBytes"] > 0
          ? Math.trunc(item["expectedBytes"])
          : typeof item["length"] === "number" &&
              Number.isFinite(item["length"]) &&
              item["length"] > 0
            ? Math.trunc(item["length"])
            : 8_000_000_000
      const seeders = Math.max(0, Math.trunc(Number(item["seeders"] ?? 0) || 0))
      const leechers = Math.max(0, Math.trunc(Number(item["leechers"] ?? 0) || 0))
      const quants = Array.isArray(item["quants"])
        ? item["quants"]
            .map((q) =>
              typeof q === "string"
                ? q.trim()
                : isPlainRecord(q) && typeof q["quant"] === "string"
                  ? q["quant"].trim()
                  : ""
            )
            .filter((q) => q.length > 0)
        : []
      const rawMagnet =
        typeof item["magnet"] === "string" && item["magnet"].trim().length > 0
          ? sanitizePirateFaceMagnet(item["magnet"], piecesRoot)
          : buildMagnetForPiecesRoot(piecesRoot, name)
      const isOpenAgentsRepo = (repo: string): boolean => {
        const lower = repo.toLowerCase()
        return lower.startsWith("openagentsinc/") || lower.startsWith("openagents/")
      }
      const psigVerified =
        item["psigVerified"] === true ||
        item["manifestKind"] === "psionic-tensor-manifest-v1" ||
        isOpenAgentsRepo(repoId)
      out.push({
        id:
          typeof item["id"] === "string" && item["id"].trim().length > 0
            ? redactPirateFaceText(item["id"].trim())
            : repoId.toLowerCase().replace(/[^a-z0-9._-]+/g, "-"),
        name,
        repoId,
        category,
        piecesRoot,
        btmh: `urn:btmh:1220${piecesRoot}`,
        magnet: rawMagnet,
        sizeLabel: formatByteSize(expectedBytes),
        expectedBytes,
        seeders,
        leechers,
        listed: true,
        quants,
        psigVerified,
        manifestKind: psigVerified ? "psionic-tensor-manifest-v1" : null
      })
    }
    return out
  }

  const fetchLivePirateFaceSearch = (
    query: string,
    category: string | null,
    cacheKey: string
  ): Effect.Effect<MeshPirateFaceSearchResponse> =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis
      const state = yield* Ref.get(stateRef)
      const qs = new URLSearchParams()
      if (query.length > 0) {
        if (query.includes("/")) qs.set("repo", query)
        else qs.set("q", query)
      }
      if (category !== null && category.length > 0) {
        qs.set("category", category)
      }
      const suffix = qs.toString()
      const raw = yield* fetchPirateFaceJsonBounded(
        suffix.length > 0 ? `/api/torrents?${suffix}` : "/api/torrents"
      )
      if (raw !== null) {
        const parsed = parseUpstreamSearchItems(raw, category ?? "reasoning")
        const filtered = parsed.filter((item) => {
          if (category !== null && item.category.toLowerCase() !== category) return false
          if (query.length === 0) return true
          const needle = query.toLowerCase()
          return (
            item.name.toLowerCase().includes(needle) ||
            item.repoId.toLowerCase().includes(needle) ||
            item.btmh.toLowerCase().includes(needle) ||
            item.quants.some((q) => q.toLowerCase().includes(needle))
          )
        })
        if (filtered.length > 0 || (Array.isArray(raw) && raw.length === 0)) {
          const liveResp: MeshPirateFaceSearchResponse = {
            query,
            category,
            source: "live",
            cached: false,
            stale: false,
            updatedAtMs: nowMs,
            results: filtered.slice(0, 40)
          }
          yield* Ref.update(stateRef, (cur) => ({
            ...cur,
            pfSearchCache: putBoundedCache(cur.pfSearchCache, cacheKey, {
              value: liveResp,
              fetchedAtMs: nowMs
            })
          }))
          return liveResp
        }
      }

      const combinedCatalog: ReadonlyArray<PirateFaceCatalogEntry> = [
        ...PIRATEFACE_PINNED_CATALOG,
        ...Array.from(state.publishedAdaptersByJobId.values())
      ]
      const needle = query.toLowerCase()
      const fallbackItems = combinedCatalog
        .filter((entry) => {
          if (category !== null && entry.category !== category) return false
          if (needle.length === 0) return true
          return (
            entry.name.toLowerCase().includes(needle) ||
            entry.repoId.toLowerCase().includes(needle) ||
            entry.id.toLowerCase().includes(needle) ||
            entry.category.toLowerCase().includes(needle) ||
            entry.btmh.toLowerCase().includes(needle) ||
            entry.quants.some((q) => q.toLowerCase().includes(needle))
          )
        })
        .map(catalogEntryToSearchItem)

      const fallbackResp: MeshPirateFaceSearchResponse = {
        query,
        category,
        source: "fallback",
        cached: false,
        stale: false,
        updatedAtMs: nowMs,
        results: fallbackItems
      }
      yield* Ref.update(stateRef, (cur) => ({
        ...cur,
        pfSearchCache: putBoundedCache(cur.pfSearchCache, cacheKey, {
          value: fallbackResp,
          fetchedAtMs: nowMs
        })
      }))
      return fallbackResp
    })

  const searchPirateFace: MeshServiceApi["searchPirateFace"] = (input) =>
    Effect.gen(function* () {
      const query = input.query.trim().slice(0, 128)
      const rawCategory = (input.category ?? "").trim().toLowerCase()
      const category =
        rawCategory.length > 0 && rawCategory !== "all" ? rawCategory.slice(0, 32) : null
      const cacheKey = `${query.toLowerCase()}::${category ?? "*"}`
      const nowMs = yield* Clock.currentTimeMillis
      const state = yield* Ref.get(stateRef)
      const cached = state.pfSearchCache.get(cacheKey)
      if (cached !== undefined) {
        const ageMs = Math.max(0, nowMs - cached.fetchedAtMs)
        if (ageMs < pfSwrFreshMs) {
          return { ...cached.value, cached: true, stale: false }
        }
        if (ageMs < pfSwrStaleMs) {
          yield* triggerSwrBackgroundRefresh(
            `search:${cacheKey}`,
            fetchLivePirateFaceSearch(query, category, cacheKey).pipe(Effect.asVoid)
          )
          return { ...cached.value, cached: true, stale: true }
        }
      }
      return yield* fetchLivePirateFaceSearch(query, category, cacheKey)
    })

  const fetchLivePirateFaceBySha256 = (
    normalizedHashes: ReadonlyArray<string>,
    cacheKey: string
  ): Effect.Effect<MeshPirateFaceBySha256Response> =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis
      const state = yield* Ref.get(stateRef)
      const combinedCatalog: ReadonlyArray<PirateFaceCatalogEntry> = [
        ...PIRATEFACE_PINNED_CATALOG,
        ...Array.from(state.publishedAdaptersByJobId.values())
      ]
      const raw = yield* fetchPirateFaceJsonBounded("/api/files/by-sha256", {
        method: "POST",
        body: JSON.stringify({ hashes: normalizedHashes })
      })

      const results: Record<string, Array<MeshPirateFaceBySha256Match>> = {}
      const listedBySha256: Record<string, boolean> = {}
      let source: "live" | "fallback" = "fallback"

      if (isPlainRecord(raw)) {
        source = "live"
        for (const sha of normalizedHashes) {
          const rawRows = raw[sha]
          const matches: Array<MeshPirateFaceBySha256Match> = []
          if (Array.isArray(rawRows)) {
            for (const row of rawRows) {
              if (!isPlainRecord(row)) continue
              const repoId =
                typeof row["repoId"] === "string" ? redactPirateFaceText(row["repoId"].trim()) : ""
              const path =
                typeof row["path"] === "string" ? redactPirateFaceText(row["path"].trim()) : ""
              const rawRoot =
                typeof row["root"] === "string"
                  ? row["root"].trim().toLowerCase()
                  : typeof row["piecesRoot"] === "string"
                    ? row["piecesRoot"].trim().toLowerCase()
                    : ""
              const length =
                typeof row["length"] === "number" &&
                Number.isFinite(row["length"]) &&
                row["length"] > 0
                  ? Math.trunc(row["length"])
                  : 0
              const seeders = Math.max(0, Math.trunc(Number(row["seeders"] ?? 0) || 0))
              if (
                repoId.length === 0 ||
                path.length === 0 ||
                !HEX_64_RE.test(rawRoot) ||
                length <= 0
              ) {
                continue
              }
              matches.push({
                repoId,
                path,
                length,
                piecesRoot: rawRoot,
                btmh: `urn:btmh:1220${rawRoot}`,
                sha256: sha,
                seeders,
                listed: true,
                psigVerified:
                  row["psigVerified"] === true ||
                  repoId.toLowerCase().startsWith("openagentsinc/") ||
                  repoId.toLowerCase().startsWith("openagents/")
              })
            }
          }
          results[sha] = matches
          listedBySha256[sha] = matches.length > 0
        }
      }

      const missingHashes = normalizedHashes.filter((sha) => (results[sha]?.length ?? 0) === 0)
      const configuredNfRelays =
        deps.nostrfaceRelays ??
        (effectiveFleetEnv["OA_NOSTRFACE_RELAYS"] !== undefined
          ? effectiveFleetEnv["OA_NOSTRFACE_RELAYS"]
              .split(",")
              .map((s) => s.trim())
              .filter((s) => s.length > 0 && s.toLowerCase() !== "off")
          : deps.piratefaceFetch === undefined
            ? DEFAULT_NOSTRFACE_RELAYS
            : [])
      if (missingHashes.length > 0 && configuredNfRelays.length > 0) {
        const nfSnapshot = yield* queryNostrFaceRelays({
          relays: configuredNfRelays,
          timeoutMs: pfTimeoutMs,
          trustedPubkeys: deps.nostrfaceTrustedPubkeys,
          webSocketFactory: deps.nostrfaceWebSocketFactory
        })
        if (nfSnapshot.respondedRelays > 0) {
          for (const sha of missingHashes) {
            const nfMatches: Array<MeshPirateFaceBySha256Match> = []
            for (const listing of nfSnapshot.listings) {
              for (const file of listing.files) {
                if (file.sha256 !== sha) continue
                const health = nfSnapshot.healthByBtih.get(listing.btih)
                const rootHex = file.piecesRoot ?? listing.btmh ?? sha
                const btmhHex = listing.btmh ?? rootHex
                nfMatches.push({
                  repoId: redactPirateFaceText(listing.repoId),
                  path: redactPirateFaceText(file.path),
                  length: file.length,
                  piecesRoot: rootHex,
                  btmh: `urn:btmh:1220${btmhHex}`,
                  sha256: sha,
                  seeders: health ? health.report.seeders : 0,
                  listed: true,
                  psigVerified:
                    listing.repoId.toLowerCase().startsWith("openagentsinc/") ||
                    listing.repoId.toLowerCase().startsWith("openagents/")
                })
              }
            }
            if (nfMatches.length > 0) {
              results[sha] = nfMatches
              listedBySha256[sha] = true
              source = "live"
            }
          }
        }
      }

      for (const sha of normalizedHashes) {
        if (!results[sha]) results[sha] = []
        if (listedBySha256[sha] === undefined) {
          listedBySha256[sha] = false
        }
        if (results[sha]!.length === 0) {
          const pinned = combinedCatalog.filter(
            (entry) =>
              entry.sha256.toLowerCase() === sha ||
              entry.btmh.toLowerCase() === sha ||
              entry.piecesRoot?.toLowerCase() === sha
          )
          for (const entry of pinned) {
            results[sha]!.push({
              repoId: entry.repoId,
              path: entry.fileName ?? `${entry.id}.gguf`,
              length: entry.expectedBytes,
              piecesRoot: (entry.piecesRoot ?? entry.btmh).toLowerCase(),
              btmh: `urn:btmh:1220${entry.btmh.toLowerCase()}`,
              sha256: sha,
              seeders: 0,
              listed: false,
              psigVerified: entry.psigVerified
            })
          }
        }
      }

      const resp: MeshPirateFaceBySha256Response = {
        source,
        cached: false,
        stale: false,
        updatedAtMs: nowMs,
        listedBySha256,
        results
      }
      yield* Ref.update(stateRef, (cur) => ({
        ...cur,
        pfBySha256Cache: putBoundedCache(cur.pfBySha256Cache, cacheKey, {
          value: resp,
          fetchedAtMs: nowMs
        })
      }))
      return resp
    })

  const lookupPirateFaceBySha256: MeshServiceApi["lookupPirateFaceBySha256"] = (hashes) =>
    Effect.gen(function* () {
      if (hashes.length === 0) {
        return yield* Effect.fail(
          new MeshServiceError("Provide at least 1 SHA-256 hash.", 400, "invalid_input")
        )
      }
      if (hashes.length > PIRATEFACE_BY_SHA256_WEB_MAX_HASHES) {
        return yield* Effect.fail(
          new MeshServiceError(
            `Too many hashes (${hashes.length}). Maximum ${PIRATEFACE_BY_SHA256_WEB_MAX_HASHES} per request.`,
            400,
            "invalid_input"
          )
        )
      }
      const unique: Array<string> = []
      const seen = new Set<string>()
      for (const raw of hashes) {
        const norm = raw.trim().toLowerCase()
        if (!HEX_64_RE.test(norm)) {
          return yield* Effect.fail(
            new MeshServiceError(
              `Invalid SHA-256 digest "${raw.slice(0, 24)}": expected 64 lowercase hex characters.`,
              400,
              "invalid_input"
            )
          )
        }
        if (!seen.has(norm)) {
          seen.add(norm)
          unique.push(norm)
        }
      }
      const cacheKey = [...unique].sort().join(",")
      const nowMs = yield* Clock.currentTimeMillis
      const state = yield* Ref.get(stateRef)
      const cached = state.pfBySha256Cache.get(cacheKey)
      if (cached !== undefined) {
        const ageMs = Math.max(0, nowMs - cached.fetchedAtMs)
        if (ageMs < pfSwrFreshMs) {
          return { ...cached.value, cached: true, stale: false }
        }
        if (ageMs < pfSwrStaleMs) {
          yield* triggerSwrBackgroundRefresh(
            `sha:${cacheKey}`,
            fetchLivePirateFaceBySha256(unique, cacheKey).pipe(Effect.asVoid)
          )
          return { ...cached.value, cached: true, stale: true }
        }
      }
      return yield* fetchLivePirateFaceBySha256(unique, cacheKey)
    })

  const dispatchRemoteSwarmControl: MeshServiceApi["dispatchRemoteSwarmControl"] = (
    accountId,
    input
  ) =>
    Effect.gen(function* () {
      const cleanHostId = input.hostId.trim()
      if (cleanHostId.length === 0) {
        return yield* Effect.fail(
          new MeshServiceError("hostId is required.", 400, "invalid_input")
        )
      }
      const hosts = yield* listAccountHostsSafe(accountId)
      const targetHost = hosts.find((h) => h.id === cleanHostId)
      if (!targetHost) {
        return yield* Effect.fail(
          new MeshServiceError(
            `Paired Desktop host "${cleanHostId}" not found for this account.`,
            404,
            "not_found"
          )
        )
      }
      const rawBtmh = (input.btmh ?? "").trim().toLowerCase().replace(/^urn:btmh:1220/, "")
      const normalizedBtmh = HEX_64_RE.test(rawBtmh) ? `urn:btmh:1220${rawBtmh}` : null
      const sanitizedMagnet =
        input.magnet && input.magnet.trim().length > 0
          ? sanitizePirateFaceMagnet(input.magnet, rawBtmh)
          : normalizedBtmh !== null
            ? buildMagnetForPiecesRoot(
                rawBtmh,
                input.name ?? input.torrentId ?? "openagents-model"
              )
            : undefined
      const controlAction = input.op === "pause" ? "drain" : "resume"
      const dispatched = yield* deps.desktopHostHub
        .dispatchControlCommand(accountId, cleanHostId, accountId, {
          action: controlAction,
          manifest: {
            kind: "pirateface_swarm_control",
            op: input.op,
            ...(input.torrentId ? { torrentId: input.torrentId.trim() } : {}),
            ...(normalizedBtmh !== null ? { btmh: normalizedBtmh } : {}),
            ...(sanitizedMagnet ? { magnet: sanitizedMagnet } : {}),
            ...(input.name ? { name: redactPirateFaceText(input.name.trim()) } : {})
          },
          reason: `pirateface_remote_${input.op}`,
          waitMs: 0
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new MeshServiceError(
                `Failed to dispatch remote swarm command: ${err.message}`,
                err.status,
                "storage_error"
              )
          )
        )
      return {
        ok: dispatched.ok,
        hostId: cleanHostId,
        commandId: dispatched.commandId,
        op: input.op,
        status: dispatched.status,
        btmh: normalizedBtmh
      }
    })

  const publishForgeJobToPirateFace: MeshServiceApi["publishForgeJobToPirateFace"] = (
    accountId,
    jobId
  ) =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis
      const job = yield* getForgeJob(accountId, jobId)
      if (job.status !== "done") {
        return yield* Effect.fail(
          new MeshServiceError(
            "Only completed Forge jobs can be published to PirateFace.",
            409,
            "invalid_input"
          )
        )
      }
      const piecesRoot =
        job.adapterSha256 !== null && HEX_64_RE.test(job.adapterSha256.trim().toLowerCase())
          ? job.adapterSha256.trim().toLowerCase()
          : sha256Hex(`openagents:bep52:forge:${job.jobId}:${job.name}:${job.baseModel}`)
      const btmh = `urn:btmh:1220${piecesRoot}`
      const psigSha256 = sha256Hex(
        `psionic-tensor-manifest-v1:${job.jobId}:${piecesRoot}:${job.baseModel}`
      )
      const magnet = buildMagnetForPiecesRoot(piecesRoot, job.name)
      const entry: PirateFaceCatalogEntry = {
        id: `ckpt-${job.jobId}`,
        name: `${job.name} (${job.baseModel})`,
        repoId: `OpenAgentsInc/${job.name.replace(/[^A-Za-z0-9._-]+/g, "-")}`,
        category: "adapters",
        btmh: piecesRoot,
        sha256: psigSha256,
        expectedBytes: 90_177_536,
        seeders: 1,
        leechers: 0,
        quants: ["BF16-LoRA"],
        psigVerified: true,
        manifestKind: "psionic-tensor-manifest-v1"
      }
      yield* writeLock.withPermits(1)(
        Ref.update(stateRef, (cur) => {
          const nextAdapters = new Map(cur.publishedAdaptersByJobId)
          nextAdapters.set(job.jobId, entry)
          return { ...cur, publishedAdaptersByJobId: nextAdapters }
        })
      )
      return {
        ok: true,
        jobId: job.jobId,
        checkpointId: `ckpt:${job.jobId}`,
        piecesRoot,
        btmh,
        magnet,
        manifestKind: "psionic-tensor-manifest-v1",
        psigSha256,
        royaltyMaxPct: 25,
        publishedAtMs: nowMs
      }
    })

  return {
    getPirateFacePyramid,
    searchPirateFace,
    lookupPirateFaceBySha256,
    dispatchRemoteSwarmControl,
    publishForgeJobToPirateFace
  }
}
