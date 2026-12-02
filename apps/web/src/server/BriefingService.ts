import { randomBytes } from "node:crypto"
import { Context, Effect, Layer, Option } from "effect"
import {
  BRIEFING_DEFAULT_MIN_SIGNAL_SCORE,
  BRIEFING_DEFAULT_NOTIFY_SCORE,
  BRIEFING_MAX_ITEMS_PER_SOURCE,
  canonicalizeBriefingUrl,
  clampSignalScoreThreshold,
  normalizeTopicList,
  normalizeTopicToken,
  parseFeedXml,
  scoreBriefingCandidate,
  validateBriefingSourceUrl,
  type BriefingItemRecord,
  type BriefingItemStatus,
  type BriefingRunSourceError,
  type BriefingRunSummary,
  type BriefingsListResponse,
  type BriefingSourceKind,
  type BriefingSubscriptionRecord,
  type MuteBriefingTopicRequest,
  type RunBriefingsRequest,
  type SubscribeBriefingSourceRequest
} from "@openagentsinc/shared/briefings.ts"
import {
  ConvexAdminClient,
  ConvexAdminError,
  resolveConvexAdminEnv,
  type ConvexAdminClientApi
} from "./ConvexAdminClient.ts"
import {
  MemoryLedgerStore,
  type MemoryLedgerStoreApi
} from "./MemoryLedgerStore.ts"
import {
  MobilePushService,
  type MobilePushServiceApi
} from "./MobilePushService.ts"

const DEFAULT_FETCH_TIMEOUT_MS = 12_000
const MAX_FEED_BODY_BYTES = 2 * 1024 * 1024
const MAX_REDIRECT_HOPS = 3

const SEEN_KEY_PREFIX = "briefing:seen:"
const MUTED_KEY_PREFIX = "briefing:muted:"
const INTEREST_KEY_PREFIX = "briefing:interest:"

export class BriefingServiceError {
  readonly _tag = "BriefingServiceError"
  readonly status: number
  readonly code: string
  readonly message: string

  constructor(message: string, status = 500, code = "briefing_error") {
    this.message = message
    this.status = status
    this.code = code
  }
}

export interface RunBriefingsNowOptions extends RunBriefingsRequest {
  readonly nowMs?: number | undefined
  readonly notifyThreshold?: number | undefined
}

export interface ListBriefingsOptions {
  readonly status?: BriefingItemStatus | undefined
  readonly includeMuted?: boolean | undefined
  readonly limit?: number | undefined
}

export interface MuteTopicResult {
  readonly topic: string
  readonly updatedSources: number
  readonly mutedItems: number
}

export interface BriefingServiceApi {
  readonly mode: "convex" | "memory"
  readonly subscribeSource: (
    accountId: string,
    input: SubscribeBriefingSourceRequest
  ) => Effect.Effect<BriefingSubscriptionRecord, BriefingServiceError>
  readonly listSources: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<BriefingSubscriptionRecord>, BriefingServiceError>
  readonly removeSource: (
    accountId: string,
    subscriptionId: string
  ) => Effect.Effect<{ readonly removed: boolean }, BriefingServiceError>
  readonly muteTopic: (
    accountId: string,
    input: MuteBriefingTopicRequest & { readonly nowMs?: number | undefined }
  ) => Effect.Effect<MuteTopicResult, BriefingServiceError>
  readonly runBriefingsNow: (
    accountId: string,
    opts?: RunBriefingsNowOptions
  ) => Effect.Effect<BriefingRunSummary, BriefingServiceError>
  readonly listBriefings: (
    accountId: string,
    opts?: ListBriefingsOptions
  ) => Effect.Effect<BriefingsListResponse, BriefingServiceError>
  readonly markBriefingStatus: (
    accountId: string,
    itemId: string,
    status: BriefingItemStatus,
    nowMs?: number
  ) => Effect.Effect<BriefingItemRecord, BriefingServiceError>
}

interface BriefingStorageAdapter {
  readonly mode: "convex" | "memory"
  readonly listSources: (
    accountId: string
  ) => Effect.Effect<ReadonlyArray<BriefingSubscriptionRecord>, BriefingServiceError>
  readonly upsertSource: (
    accountId: string,
    input: {
      readonly subscriptionId?: string | undefined
      readonly kind: BriefingSourceKind
      readonly label: string
      readonly url: string
      readonly topics: ReadonlyArray<string>
      readonly mutedTopics: ReadonlyArray<string>
      readonly minSignalScore: number
      readonly enabled: boolean
      readonly nowMs?: number | undefined
    }
  ) => Effect.Effect<BriefingSubscriptionRecord, BriefingServiceError>
  readonly removeSource: (
    accountId: string,
    subscriptionId: string
  ) => Effect.Effect<{ readonly removed: boolean }, BriefingServiceError>
  readonly muteTopic: (
    accountId: string,
    topic: string,
    subscriptionId?: string | undefined,
    nowMs?: number | undefined
  ) => Effect.Effect<MuteTopicResult, BriefingServiceError>
  readonly touchSourceLastRun: (
    accountId: string,
    subscriptionId: string,
    lastRunAtMs: number
  ) => Effect.Effect<void, BriefingServiceError>
  readonly listItems: (
    accountId: string,
    opts?: ListBriefingsOptions
  ) => Effect.Effect<ReadonlyArray<BriefingItemRecord>, BriefingServiceError>
  readonly upsertItemByDedupeKey: (
    accountId: string,
    input: {
      readonly itemId: string
      readonly subscriptionId: string
      readonly canonicalUrl: string
      readonly dedupeKey: string
      readonly title: string
      readonly sourceLabel: string
      readonly summary: string
      readonly signalScore: number
      readonly topics: ReadonlyArray<string>
      readonly status?: BriefingItemStatus | undefined
      readonly publishedAtMs: number
      readonly ingestedAtMs: number
    }
  ) => Effect.Effect<
    { readonly item: BriefingItemRecord; readonly inserted: boolean },
    BriefingServiceError
  >
  readonly updateItemStatus: (
    accountId: string,
    itemId: string,
    status: BriefingItemStatus,
    nowMs?: number | undefined
  ) => Effect.Effect<BriefingItemRecord | null, BriefingServiceError>
  readonly getAccountMutedTopics?: ((accountId: string) => ReadonlyArray<string>) | undefined
}

const makeId = (prefix: string): string => `${prefix}_${randomBytes(8).toString("hex")}`

const mapConvexErr = (err: unknown): BriefingServiceError => {
  if (err instanceof BriefingServiceError) return err
  if (err instanceof ConvexAdminError) {
    const isForbidden = /BriefingForbiddenError/i.test(err.message)
    const isInvalid = /InvalidBriefingError/i.test(err.message)
    return new BriefingServiceError(
      err.message,
      isForbidden ? 403 : isInvalid ? 400 : err.status >= 400 ? err.status : 502,
      isForbidden ? "forbidden" : isInvalid ? "invalid_input" : "storage_error"
    )
  }
  return new BriefingServiceError(
    err instanceof Error ? err.message : String(err),
    500,
    "internal_error"
  )
}

const makeMemoryStorage = (): BriefingStorageAdapter => {
  const sourcesById = new Map<string, BriefingSubscriptionRecord>()
  const itemsById = new Map<string, BriefingItemRecord>()
  const dedupeIndex = new Map<string, string>() // `${accountId}\0${dedupeKey}` -> itemId
  const accountMutedTopics = new Map<string, Set<string>>()

  const dedupeSlot = (accountId: string, dedupeKey: string): string =>
    `${accountId}\u0000${dedupeKey}`

  return {
    mode: "memory",

    getAccountMutedTopics: (accountId) =>
      Array.from(accountMutedTopics.get(accountId) ?? []),

    listSources: (accountId) =>
      Effect.sync(() =>
        Array.from(sourcesById.values())
          .filter((s) => s.accountId === accountId)
          .sort((a, b) => b.createdAtMs - a.createdAtMs)
      ),

    upsertSource: (accountId, input) =>
      Effect.suspend(() => {
        const now = input.nowMs ?? Date.now()
        const existing =
          (input.subscriptionId ? sourcesById.get(input.subscriptionId) : undefined) ??
          Array.from(sourcesById.values()).find(
            (s) => s.accountId === accountId && s.url === input.url
          )
        if (existing && existing.accountId !== accountId) {
          return Effect.fail(
            new BriefingServiceError(
              "You do not have permission to modify this briefing source.",
              403,
              "forbidden"
            )
          )
        }
        const acctMuted = Array.from(accountMutedTopics.get(accountId) ?? [])
        const mergedMuted = normalizeTopicList([
          ...(existing?.mutedTopics ?? []),
          ...input.mutedTopics,
          ...acctMuted
        ])
        const record: BriefingSubscriptionRecord = {
          subscriptionId: existing?.subscriptionId ?? input.subscriptionId ?? makeId("bsub"),
          accountId,
          kind: input.kind,
          label: input.label,
          url: input.url,
          topics: normalizeTopicList(input.topics),
          mutedTopics: mergedMuted,
          minSignalScore: clampSignalScoreThreshold(input.minSignalScore),
          enabled: input.enabled,
          lastRunAtMs: existing?.lastRunAtMs ?? null,
          createdAtMs: existing?.createdAtMs ?? now
        }
        sourcesById.set(record.subscriptionId, record)
        return Effect.succeed(record)
      }),

    removeSource: (accountId, subscriptionId) =>
      Effect.suspend((): Effect.Effect<{ readonly removed: boolean }, BriefingServiceError> => {
        const existing = sourcesById.get(subscriptionId)
        if (!existing) return Effect.succeed({ removed: false })
        if (existing.accountId !== accountId) {
          return Effect.fail(
            new BriefingServiceError(
              "You do not have permission to remove this briefing source.",
              403,
              "forbidden"
            )
          )
        }
        sourcesById.delete(subscriptionId)
        return Effect.succeed({ removed: true })
      }),

    muteTopic: (accountId, topic, subscriptionId) =>
      Effect.suspend(() => {
        const cleanTopic = normalizeTopicToken(topic)
        if (cleanTopic.length === 0) {
          return Effect.fail(
            new BriefingServiceError("Topic to mute must be non-empty.", 400, "invalid_input")
          )
        }
        let updatedSources = 0
        if (subscriptionId && subscriptionId.trim().length > 0) {
          const existing = sourcesById.get(subscriptionId.trim())
          if (existing) {
            if (existing.accountId !== accountId) {
              return Effect.fail(
                new BriefingServiceError(
                  "You do not have permission to mute topics on this source.",
                  403,
                  "forbidden"
                )
              )
            }
            sourcesById.set(existing.subscriptionId, {
              ...existing,
              mutedTopics: normalizeTopicList([...existing.mutedTopics, cleanTopic])
            })
            updatedSources = 1
          }
        } else {
          let acctSet = accountMutedTopics.get(accountId)
          if (!acctSet) {
            acctSet = new Set<string>()
            accountMutedTopics.set(accountId, acctSet)
          }
          acctSet.add(cleanTopic)
          for (const [id, sub] of sourcesById) {
            if (sub.accountId !== accountId) continue
            if (!sub.mutedTopics.includes(cleanTopic)) {
              sourcesById.set(id, {
                ...sub,
                mutedTopics: normalizeTopicList([...sub.mutedTopics, cleanTopic])
              })
              updatedSources += 1
            }
          }
        }

        let mutedItems = 0
        for (const [id, item] of itemsById) {
          if (item.accountId !== accountId || item.status !== "unread") continue
          if (subscriptionId && item.subscriptionId !== subscriptionId) continue
          const hay = `${item.title}\n${item.summary}\n${item.topics.join(" ")}`.toLowerCase()
          if (item.topics.includes(cleanTopic) || hay.includes(cleanTopic)) {
            itemsById.set(id, { ...item, status: "muted" })
            mutedItems += 1
          }
        }

        return Effect.succeed({ topic: cleanTopic, updatedSources, mutedItems })
      }),

    touchSourceLastRun: (accountId, subscriptionId, lastRunAtMs) =>
      Effect.sync(() => {
        const existing = sourcesById.get(subscriptionId)
        if (existing && existing.accountId === accountId) {
          sourcesById.set(subscriptionId, { ...existing, lastRunAtMs })
        }
      }),

    listItems: (accountId, opts) =>
      Effect.sync(() => {
        const limit = Math.max(1, Math.min(200, Math.floor(opts?.limit ?? 60)))
        return Array.from(itemsById.values())
          .filter((item) => {
            if (item.accountId !== accountId) return false
            if (opts?.status !== undefined) return item.status === opts.status
            if (opts?.includeMuted === true) return true
            return item.status !== "muted"
          })
          .sort((a, b) =>
            b.ingestedAtMs !== a.ingestedAtMs
              ? b.ingestedAtMs - a.ingestedAtMs
              : b.signalScore - a.signalScore
          )
          .slice(0, limit)
      }),

    upsertItemByDedupeKey: (accountId, input) =>
      Effect.sync(() => {
        const slot = dedupeSlot(accountId, input.dedupeKey)
        const existingId = dedupeIndex.get(slot)
        if (existingId) {
          const existing = itemsById.get(existingId)
          if (existing) {
            return { item: existing, inserted: false }
          }
        }
        const record: BriefingItemRecord = {
          itemId: input.itemId,
          accountId,
          subscriptionId: input.subscriptionId,
          canonicalUrl: input.canonicalUrl,
          dedupeKey: input.dedupeKey,
          title: input.title,
          sourceLabel: input.sourceLabel,
          summary: input.summary,
          signalScore: clampSignalScoreThreshold(input.signalScore),
          topics: normalizeTopicList(input.topics),
          status: input.status ?? "unread",
          publishedAtMs: input.publishedAtMs,
          ingestedAtMs: input.ingestedAtMs
        }
        itemsById.set(record.itemId, record)
        dedupeIndex.set(slot, record.itemId)
        return { item: record, inserted: true }
      }),

    updateItemStatus: (accountId, itemId, status) =>
      Effect.suspend(() => {
        const existing = itemsById.get(itemId)
        if (!existing) return Effect.succeed(null)
        if (existing.accountId !== accountId) {
          return Effect.fail(
            new BriefingServiceError(
              "You do not have permission to update this briefing item.",
              403,
              "forbidden"
            )
          )
        }
        const next: BriefingItemRecord = { ...existing, status }
        itemsById.set(itemId, next)
        return Effect.succeed(next)
      })
  }
}

const makeConvexStorage = (client: ConvexAdminClientApi): BriefingStorageAdapter => ({
  mode: "convex",

  listSources: (accountId) =>
    client
      .query<ReadonlyArray<BriefingSubscriptionRecord>>("briefings:listSourcesInternal", {
        accountId
      })
      .pipe(Effect.mapError(mapConvexErr)),

  upsertSource: (accountId, input) =>
    client
      .mutation<BriefingSubscriptionRecord>("briefings:upsertSourceInternal", {
        accountId,
        ...(input.subscriptionId !== undefined ? { subscriptionId: input.subscriptionId } : {}),
        kind: input.kind,
        label: input.label,
        url: input.url,
        topics: [...input.topics],
        mutedTopics: [...input.mutedTopics],
        minSignalScore: input.minSignalScore,
        enabled: input.enabled,
        ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {})
      })
      .pipe(Effect.mapError(mapConvexErr)),

  removeSource: (accountId, subscriptionId) =>
    client
      .mutation<{ readonly removed: boolean }>("briefings:removeSourceInternal", {
        accountId,
        subscriptionId
      })
      .pipe(Effect.mapError(mapConvexErr)),

  muteTopic: (accountId, topic, subscriptionId, nowMs) =>
    client
      .mutation<MuteTopicResult>("briefings:muteTopicInternal", {
        accountId,
        topic,
        ...(subscriptionId !== undefined ? { subscriptionId } : {}),
        ...(nowMs !== undefined ? { nowMs } : {})
      })
      .pipe(Effect.mapError(mapConvexErr)),

  touchSourceLastRun: (accountId, subscriptionId, lastRunAtMs) =>
    client
      .mutation("briefings:touchSourceLastRunInternal", {
        accountId,
        subscriptionId,
        lastRunAtMs
      })
      .pipe(Effect.asVoid, Effect.mapError(mapConvexErr)),

  listItems: (accountId, opts) =>
    client
      .query<ReadonlyArray<BriefingItemRecord>>("briefings:listItemsInternal", {
        accountId,
        ...(opts?.status !== undefined ? { status: opts.status } : {}),
        ...(opts?.includeMuted !== undefined ? { includeMuted: opts.includeMuted } : {}),
        ...(opts?.limit !== undefined ? { limit: opts.limit } : {})
      })
      .pipe(Effect.mapError(mapConvexErr)),

  upsertItemByDedupeKey: (accountId, input) =>
    client
      .mutation<{ readonly item: BriefingItemRecord; readonly inserted: boolean }>(
        "briefings:upsertItemByDedupeKeyInternal",
        {
          accountId,
          itemId: input.itemId,
          subscriptionId: input.subscriptionId,
          canonicalUrl: input.canonicalUrl,
          dedupeKey: input.dedupeKey,
          title: input.title,
          sourceLabel: input.sourceLabel,
          summary: input.summary,
          signalScore: input.signalScore,
          topics: [...input.topics],
          ...(input.status !== undefined ? { status: input.status } : {}),
          publishedAtMs: input.publishedAtMs,
          ingestedAtMs: input.ingestedAtMs
        }
      )
      .pipe(Effect.mapError(mapConvexErr)),

  updateItemStatus: (accountId, itemId, status, nowMs) =>
    client
      .mutation<BriefingItemRecord | null>("briefings:updateItemStatusInternal", {
        accountId,
        itemId,
        status,
        ...(nowMs !== undefined ? { nowMs } : {})
      })
      .pipe(Effect.mapError(mapConvexErr))
})

const fetchFeedTextGuarded = (
  rawUrl: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Effect.Effect<string, BriefingServiceError> =>
  Effect.tryPromise({
    try: async () => {
      let currentUrl = rawUrl
      for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
        const check = validateBriefingSourceUrl(currentUrl)
        if (!check.ok) {
          throw new BriefingServiceError(check.message, 400, "ssrf_blocked")
        }
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const res = await fetchImpl(check.url, {
            method: "GET",
            redirect: "manual",
            headers: {
              accept:
                "application/atom+xml, application/rss+xml, application/xml, text/xml, text/html;q=0.8, */*;q=0.5",
              "user-agent": "OpenAgents-Briefings/1.0 (+https://openagents.com)"
            },
            signal: controller.signal
          })

          if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get("location")
            if (!loc || hop === MAX_REDIRECT_HOPS) {
              throw new BriefingServiceError(
                "Briefing source exceeded safe redirect policy.",
                400,
                "redirect_blocked"
              )
            }
            const nextUrl = new URL(loc, check.url).toString()
            const nextCheck = validateBriefingSourceUrl(nextUrl)
            if (!nextCheck.ok) {
              throw new BriefingServiceError(
                `Redirect target blocked by SSRF guard: ${nextCheck.message}`,
                400,
                "ssrf_blocked"
              )
            }
            currentUrl = nextCheck.url
            continue
          }

          if (!res.ok) {
            throw new BriefingServiceError(
              `Feed request failed with HTTP ${res.status}`,
              502,
              "feed_fetch_failed"
            )
          }

          const contentLength = Number(res.headers.get("content-length") ?? "0")
          if (Number.isFinite(contentLength) && contentLength > MAX_FEED_BODY_BYTES) {
            throw new BriefingServiceError(
              "Feed payload exceeds 2 MiB safety limit.",
              413,
              "feed_too_large"
            )
          }
          const text = await res.text()
          if (Buffer.byteLength(text, "utf8") > MAX_FEED_BODY_BYTES) {
            return text.slice(0, MAX_FEED_BODY_BYTES)
          }
          return text
        } finally {
          clearTimeout(timer)
        }
      }
      throw new BriefingServiceError("Feed redirect loop detected.", 400, "redirect_blocked")
    },
    catch: (err) =>
      err instanceof BriefingServiceError
        ? err
        : new BriefingServiceError(
            `Failed to fetch briefing feed: ${err instanceof Error ? err.message : String(err)}`,
            502,
            "feed_fetch_failed"
          )
  })

export interface BriefingServiceOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly memoryLedger?: MemoryLedgerStoreApi | undefined
  readonly mobilePush?: MobilePushServiceApi | undefined
  readonly timeoutMs?: number | undefined
}

const buildBriefingService = (
  storage: BriefingStorageAdapter,
  options?: BriefingServiceOptions
): BriefingServiceApi => {
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch
  const memoryLedger = options?.memoryLedger
  const mobilePush = options?.mobilePush
  const timeoutMs =
    typeof options?.timeoutMs === "number" && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : DEFAULT_FETCH_TIMEOUT_MS

  const rememberLedgerFactQuietly = (
    accountId: string,
    fact: {
      readonly key: string
      readonly text: string
      readonly sourceKind: "event" | "cite"
      readonly sourceRef: string
      readonly citationRef?: string | undefined
      readonly nowMs?: number | undefined
    }
  ): Effect.Effect<void> => {
    if (!memoryLedger) return Effect.void
    return memoryLedger
      .rememberFact(accountId, {
        scope: "user",
        ownerKey: accountId,
        key: fact.key,
        text: fact.text,
        sourceKind: fact.sourceKind,
        sourceRef: fact.sourceRef,
        ...(fact.citationRef !== undefined ? { citationRef: fact.citationRef } : {}),
        ...(fact.nowMs !== undefined ? { nowMs: fact.nowMs } : {})
      })
      .pipe(Effect.asVoid, Effect.ignore)
  }

  const readLedgerContext = (
    accountId: string
  ): Effect.Effect<{
    readonly seenKeys: Set<string>
    readonly mutedTopics: Set<string>
    readonly interestTopics: Set<string>
  }> =>
    Effect.gen(function*() {
      const seenKeys = new Set<string>()
      const mutedTopics = new Set<string>()
      const interestTopics = new Set<string>()
      if (!memoryLedger) {
        return { seenKeys, mutedTopics, interestTopics }
      }
      const res = yield* memoryLedger
        .searchFacts(accountId, {
          scope: "user",
          ownerKey: accountId,
          limit: 200
        })
        .pipe(Effect.orElseSucceed(() => null))
      if (!res) {
        return { seenKeys, mutedTopics, interestTopics }
      }
      for (const ranked of res.facts) {
        const fact = ranked.fact
        if (fact.key.startsWith(SEEN_KEY_PREFIX)) {
          const dedupeKey = fact.key.slice(SEEN_KEY_PREFIX.length).trim()
          if (dedupeKey.length > 0) seenKeys.add(dedupeKey)
          if (fact.citationRef && fact.citationRef.trim().length > 0) {
            seenKeys.add(canonicalizeBriefingUrl(fact.citationRef))
          }
        } else if (fact.key.startsWith(MUTED_KEY_PREFIX)) {
          const topic = normalizeTopicToken(fact.key.slice(MUTED_KEY_PREFIX.length))
          if (topic.length > 0) mutedTopics.add(topic)
        } else if (fact.key.startsWith(INTEREST_KEY_PREFIX)) {
          const topic = normalizeTopicToken(fact.key.slice(INTEREST_KEY_PREFIX.length))
          if (topic.length > 0) interestTopics.add(topic)
        }
      }
      return { seenKeys, mutedTopics, interestTopics }
    })

  return BriefingService.of({
    mode: storage.mode,

    subscribeSource: (accountId, input) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        if (cleanAcct.length === 0) {
          return yield* Effect.fail(
            new BriefingServiceError("accountId is required.", 400, "invalid_input")
          )
        }
        const urlCheck = validateBriefingSourceUrl(input.url)
        if (!urlCheck.ok) {
          return yield* Effect.fail(
            new BriefingServiceError(urlCheck.message, 400, "ssrf_blocked")
          )
        }
        const cleanLabel =
          (input.label ?? "").replace(/[\r\n\0]+/g, " ").trim().slice(0, 120) ||
          urlCheck.host
        const topics = normalizeTopicList(input.topics)
        const mutedTopics = normalizeTopicList(input.mutedTopics)
        const minSignalScore = clampSignalScoreThreshold(
          input.minSignalScore ?? BRIEFING_DEFAULT_MIN_SIGNAL_SCORE
        )
        const saved = yield* storage.upsertSource(cleanAcct, {
          kind: input.kind,
          label: cleanLabel,
          url: urlCheck.url,
          topics,
          mutedTopics,
          minSignalScore,
          enabled: input.enabled !== false
        })

        // Persist user interest topics into provenance-backed MemoryLedgerStore
        for (const topic of topics) {
          yield* rememberLedgerFactQuietly(cleanAcct, {
            key: `${INTEREST_KEY_PREFIX}${topic}`,
            text: `Interested in briefing topic "${topic}" from ${cleanLabel}`,
            sourceKind: "event",
            sourceRef: `briefings:subscribe:${saved.subscriptionId}`
          })
        }
        for (const muted of mutedTopics) {
          yield* rememberLedgerFactQuietly(cleanAcct, {
            key: `${MUTED_KEY_PREFIX}${muted}`,
            text: `Muted briefing topic "${muted}"`,
            sourceKind: "event",
            sourceRef: `briefings:subscribe:${saved.subscriptionId}`
          })
        }

        return saved
      }),

    listSources: (accountId) => storage.listSources(accountId.trim()),

    removeSource: (accountId, subscriptionId) =>
      storage.removeSource(accountId.trim(), subscriptionId.trim()),

    muteTopic: (accountId, input) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const cleanTopic = normalizeTopicToken(input.topic)
        if (cleanTopic.length === 0) {
          return yield* Effect.fail(
            new BriefingServiceError("Topic to mute must be non-empty.", 400, "invalid_input")
          )
        }
        const res = yield* storage.muteTopic(
          cleanAcct,
          cleanTopic,
          input.subscriptionId?.trim() || undefined,
          input.nowMs
        )
        yield* rememberLedgerFactQuietly(cleanAcct, {
          key: `${MUTED_KEY_PREFIX}${cleanTopic}`,
          text: `Muted briefing topic "${cleanTopic}"`,
          sourceKind: "event",
          sourceRef: input.subscriptionId
            ? `briefings:mute:${input.subscriptionId}`
            : "briefings:mute:account",
          ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {})
        })
        return res
      }),

    runBriefingsNow: (accountId, opts) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const runAtMs = opts?.nowMs ?? Date.now()
        const maxPerSource = Math.max(
          1,
          Math.min(
            BRIEFING_MAX_ITEMS_PER_SOURCE,
            Math.floor(opts?.maxItemsPerSource ?? 25)
          )
        )
        const notifyThreshold = clampSignalScoreThreshold(
          opts?.notifyThreshold ?? BRIEFING_DEFAULT_NOTIFY_SCORE
        )

        const allSources = yield* storage.listSources(cleanAcct)
        const targetSubId = opts?.subscriptionId?.trim() || undefined
        const sourcesToCheck = allSources.filter(
          (s) => s.enabled && (targetSubId === undefined || s.subscriptionId === targetSubId)
        )

        // Hydrate seen/interest/muted state from MemoryLedgerStore + existing stored items
        const ledgerCtx = yield* readLedgerContext(cleanAcct)
        const existingItems = yield* storage.listItems(cleanAcct, {
          includeMuted: true,
          limit: 200
        })
        for (const item of existingItems) {
          ledgerCtx.seenKeys.add(item.dedupeKey)
          if (item.canonicalUrl) {
            ledgerCtx.seenKeys.add(canonicalizeBriefingUrl(item.canonicalUrl))
          }
        }
        for (const m of storage.getAccountMutedTopics?.(cleanAcct) ?? []) {
          ledgerCtx.mutedTopics.add(m)
        }

        let fetchedEntries = 0
        let ingestedCount = 0
        let dedupedCount = 0
        let filteredSlopCount = 0
        let mutedSkippedCount = 0
        const newlyIngested: Array<BriefingItemRecord> = []
        const errors: Array<BriefingRunSourceError> = []

        for (const source of sourcesToCheck) {
          const urlCheck = validateBriefingSourceUrl(source.url)
          if (!urlCheck.ok) {
            errors.push({
              subscriptionId: source.subscriptionId,
              label: source.label,
              message: urlCheck.message
            })
            continue
          }

          const fetchRes = yield* fetchFeedTextGuarded(
            urlCheck.url,
            fetchImpl,
            timeoutMs
          ).pipe(Effect.result)

          if (fetchRes._tag === "Failure") {
            errors.push({
              subscriptionId: source.subscriptionId,
              label: source.label,
              message: fetchRes.failure.message
            })
            continue
          }

          const parsedEntries = parseFeedXml(fetchRes.success, source.kind, {
            baseUrl: urlCheck.url,
            fallbackTimestampMs: runAtMs
          }).slice(0, maxPerSource)
          fetchedEntries += parsedEntries.length

          const effectiveInterests = normalizeTopicList([
            ...source.topics,
            ...Array.from(ledgerCtx.interestTopics)
          ])
          const effectiveMuted = normalizeTopicList([
            ...source.mutedTopics,
            ...Array.from(ledgerCtx.mutedTopics)
          ])

          for (const entry of parsedEntries) {
            const scored = scoreBriefingCandidate(
              {
                title: entry.title,
                summary: entry.summary,
                canonicalUrl: entry.canonicalUrl,
                dedupeKey: entry.dedupeKey,
                topics: entry.categories,
                sourceKind: source.kind
              },
              {
                interestTopics: effectiveInterests,
                mutedTopics: effectiveMuted,
                seenKeys: ledgerCtx.seenKeys
              }
            )

            if (scored.seen) {
              dedupedCount += 1
              continue
            }
            if (scored.muted) {
              mutedSkippedCount += 1
              continue
            }
            if (scored.score < source.minSignalScore) {
              filteredSlopCount += 1
              continue
            }

            const itemTopics = normalizeTopicList([
              ...scored.matchedTopics,
              ...entry.categories,
              ...source.topics.slice(0, 2)
            ])

            const upsert = yield* storage.upsertItemByDedupeKey(cleanAcct, {
              itemId: makeId("brit"),
              subscriptionId: source.subscriptionId,
              canonicalUrl: entry.canonicalUrl,
              dedupeKey: entry.dedupeKey,
              title: entry.title,
              sourceLabel: source.label,
              summary: entry.summary,
              signalScore: scored.score,
              topics: itemTopics,
              status: "unread",
              publishedAtMs: entry.publishedAtMs,
              ingestedAtMs: runAtMs
            })

            ledgerCtx.seenKeys.add(entry.dedupeKey)
            if (entry.canonicalUrl) {
              ledgerCtx.seenKeys.add(canonicalizeBriefingUrl(entry.canonicalUrl))
            }

            if (!upsert.inserted) {
              dedupedCount += 1
              continue
            }

            ingestedCount += 1
            newlyIngested.push(upsert.item)

            // Record provenance-backed seen item in MemoryLedgerStore so future runs never duplicate
            yield* rememberLedgerFactQuietly(cleanAcct, {
              key: `${SEEN_KEY_PREFIX}${entry.dedupeKey}`,
              text: `Seen briefing item "${entry.title.slice(0, 160)}" from ${source.label}`,
              sourceKind: "cite",
              sourceRef: `briefings:${source.subscriptionId}`,
              citationRef: entry.canonicalUrl,
              nowMs: runAtMs
            })
          }

          yield* storage.touchSourceLastRun(cleanAcct, source.subscriptionId, runAtMs)
        }

        // Dispatch mobile push notifications for top high-signal drops
        let notifiedCount = 0
        if (mobilePush && newlyIngested.length > 0) {
          const topDrops = [...newlyIngested]
            .filter((item) => item.signalScore >= notifyThreshold)
            .sort((a, b) => b.signalScore - a.signalScore)
            .slice(0, 3)

          for (const drop of topDrops) {
            const pushRes = yield* mobilePush
              .notifyStateTransition({
                accountId: cleanAcct,
                conversationId: "briefings",
                threadTitle: "Daily Briefing",
                triggerKind: "ready_for_review",
                detail: `${drop.sourceLabel} · ${drop.title} (${drop.signalScore}/100)`,
                discriminator: `briefing:${drop.dedupeKey}`,
                nowMs: runAtMs
              })
              .pipe(Effect.orElseSucceed(() => null))
            if (pushRes && (pushRes.action === "queued" || pushRes.action === "coalesced")) {
              notifiedCount += 1
            }
          }
        }

        return {
          runAtMs,
          sourcesChecked: sourcesToCheck.length,
          fetchedEntries,
          ingestedCount,
          dedupedCount,
          filteredSlopCount,
          mutedSkippedCount,
          notifiedCount,
          items: newlyIngested,
          errors
        }
      }),

    listBriefings: (accountId, opts) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const [items, sources, ledgerCtx] = yield* Effect.all([
          storage.listItems(cleanAcct, opts),
          storage.listSources(cleanAcct),
          readLedgerContext(cleanAcct)
        ])
        const mutedTopics = normalizeTopicList([
          ...Array.from(ledgerCtx.mutedTopics),
          ...(storage.getAccountMutedTopics?.(cleanAcct) ?? []),
          ...sources.flatMap((s) => s.mutedTopics)
        ])
        const unreadCount = items.filter((item) => item.status === "unread").length
        return {
          items: [...items],
          sources: [...sources],
          mutedTopics,
          unreadCount,
          checkedAtMs: Date.now()
        }
      }),

    markBriefingStatus: (accountId, itemId, status, nowMs) =>
      Effect.gen(function*() {
        const cleanAcct = accountId.trim()
        const cleanId = itemId.trim()
        if (cleanId.length === 0) {
          return yield* Effect.fail(
            new BriefingServiceError("itemId is required.", 400, "invalid_input")
          )
        }
        const updated = yield* storage.updateItemStatus(cleanAcct, cleanId, status, nowMs)
        if (!updated) {
          return yield* Effect.fail(
            new BriefingServiceError(`Briefing item '${cleanId}' not found.`, 404, "not_found")
          )
        }
        if (status === "read" || status === "saved" || status === "muted") {
          yield* rememberLedgerFactQuietly(cleanAcct, {
            key: `${SEEN_KEY_PREFIX}${updated.dedupeKey}`,
            text: `Marked briefing item "${updated.title.slice(0, 160)}" as ${status}`,
            sourceKind: "cite",
            sourceRef: `briefings:status:${status}`,
            citationRef: updated.canonicalUrl,
            ...(nowMs !== undefined ? { nowMs } : {})
          })
        }
        return updated
      })
  })
}

export class BriefingService extends Context.Service<
  BriefingService,
  BriefingServiceApi
>()("openagents/BriefingService") {
  static readonly makeMemory = (options?: BriefingServiceOptions): BriefingServiceApi =>
    buildBriefingService(makeMemoryStorage(), options)

  static readonly makeConvex = (
    client: ConvexAdminClientApi,
    options?: BriefingServiceOptions
  ): BriefingServiceApi => buildBriefingService(makeConvexStorage(client), options)

  static readonly layerMemory = (
    options?: BriefingServiceOptions
  ): Layer.Layer<BriefingService> =>
    Layer.effect(
      BriefingService,
      Effect.gen(function*() {
        const ledgerOpt = yield* Effect.serviceOption(MemoryLedgerStore)
        const pushOpt = yield* Effect.serviceOption(MobilePushService)
        return buildBriefingService(makeMemoryStorage(), {
          ...options,
          memoryLedger: options?.memoryLedger ?? Option.getOrUndefined(ledgerOpt),
          mobilePush: options?.mobilePush ?? Option.getOrUndefined(pushOpt)
        })
      })
    )

  static readonly layerFromEnv: Layer.Layer<BriefingService> = Layer.effect(
    BriefingService,
    Effect.gen(function*() {
      const ledgerOpt = yield* Effect.serviceOption(MemoryLedgerStore)
      const pushOpt = yield* Effect.serviceOption(MobilePushService)
      const env = resolveConvexAdminEnv()
      const storage =
        env !== null
          ? makeConvexStorage(ConvexAdminClient.make(env))
          : makeMemoryStorage()
      return buildBriefingService(storage, {
        memoryLedger: Option.getOrUndefined(ledgerOpt),
        mobilePush: Option.getOrUndefined(pushOpt)
      })
    })
  )
}
