import { Effect, Layer, Option, Schema } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import {
  BriefingService,
  type BriefingServiceApi
} from "../server/BriefingService.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { MobilePushService } from "../server/MobilePushService.ts"
import {
  BriefingItemRecord,
  BriefingItemStatus,
  BriefingRunSummary,
  BriefingSourceKind,
  BriefingSubscriptionRecord
} from "@openagentsinc/shared/briefings.ts"
import { BRIEFINGS_MCP_WRITE_TOOLS, McpCurrentAccount } from "./OAuthServer.ts"
import { withMcpSpan } from "./Telemetry.ts"

export { BRIEFINGS_MCP_WRITE_TOOLS }

/**
 * Signal-over-Slop Daily Briefings MCP Control-Plane Surface (#52 / ADE-4):
 *  - `briefings_subscribe`    (`openagents.briefings.subscribe`)    — write (`mcp:write`); subscribe a public HTTPS RSS/Atom/arXiv/HN/web feed
 *  - `briefings_list_sources` (`openagents.briefings.list_sources`) — read  (`mcp:read`); list subscribed feeds & topics
 *  - `briefings_mute`         (`openagents.briefings.mute`)         — write (`mcp:write`); mute a topic across sources & filter matching unread items
 *  - `briefings_run_now`      (`openagents.briefings.run_now`)      — write (`mcp:write`); fetch feeds, filter slop, deduplicate via MemoryLedgerStore, and notify
 *  - `briefings_mark_read`    (`openagents.briefings.mark_read`)    — write (`mcp:write`); mark a briefing item read/saved/muted/unread
 */

export const BRIEFINGS_MCP_TOOL_NAMES = [
  "briefings_subscribe",
  "briefings_list_sources",
  "briefings_mute",
  "briefings_run_now",
  "briefings_mark_read"
] as const

const BriefingsSubscribeTool = Tool.make("briefings_subscribe", {
  description:
    "Subscribe a public HTTPS RSS, Atom, arXiv, Hacker News, web, or email digest source for signal-over-slop daily briefings. Enforces strict SSRF validation (blocks private/loopback/metadata hosts).",
  parameters: Schema.Struct({
    kind: BriefingSourceKind,
    url: Schema.String,
    label: Schema.optional(Schema.String),
    topics: Schema.optional(Schema.Array(Schema.String)),
    muted_topics: Schema.optional(Schema.Array(Schema.String)),
    min_signal_score: Schema.optional(Schema.Number),
    enabled: Schema.optional(Schema.Boolean)
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    source: BriefingSubscriptionRecord
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)

const BriefingsListSourcesTool = Tool.make("briefings_list_sources", {
  description:
    "List all configured daily briefing feed subscriptions, watched interest topics, and muted topics for the current account.",
  parameters: Tool.EmptyParams,
  success: Schema.Struct({
    sources: Schema.Array(BriefingSubscriptionRecord),
    count: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const BriefingsMuteTool = Tool.make("briefings_mute", {
  description:
    "Mute a topic across briefing subscriptions (or one specific subscription_id), persisting it in the user's provenance memory ledger and muting matching unread cards.",
  parameters: Schema.Struct({
    topic: Schema.String,
    subscription_id: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    topic: Schema.String,
    updatedSources: Schema.Number,
    mutedItems: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

const BriefingsRunNowTool = Tool.make("briefings_run_now", {
  description:
    "Run signal-over-slop daily briefings now: fetches enabled public HTTPS feeds, scores entries against watched/muted topics, drops slop and previously seen items via MemoryLedgerStore, persists high-signal items idempotently, and pushes mobile alerts for top drops.",
  parameters: Schema.Struct({
    subscription_id: Schema.optional(Schema.String),
    max_items_per_source: Schema.optional(Schema.Number)
  }),
  success: BriefingRunSummary,
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)

const BriefingsMarkReadTool = Tool.make("briefings_mark_read", {
  description:
    "Update a daily briefing item's status (defaults to 'read'; also supports 'saved', 'muted', or 'unread') and records seen state in the Memory Ledger.",
  parameters: Schema.Struct({
    item_id: Schema.String,
    status: Schema.optional(BriefingItemStatus)
  }),
  success: Schema.Struct({
    ok: Schema.Boolean,
    item: BriefingItemRecord
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)

export const BriefingsMcpToolkit = Toolkit.make(
  BriefingsSubscribeTool,
  BriefingsListSourcesTool,
  BriefingsMuteTool,
  BriefingsRunNowTool,
  BriefingsMarkReadTool
)

export interface BriefingsToolkitDeps {
  readonly briefings: BriefingServiceApi
}

export const makeBriefingsToolkitHandlers = (deps: BriefingsToolkitDeps) =>
  BriefingsMcpToolkit.toLayer({
    briefings_subscribe: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const source = yield* deps.briefings
          .subscribeSource(account.accountId, {
            kind: params.kind,
            url: params.url,
            ...(params.label !== undefined ? { label: params.label } : {}),
            ...(params.topics !== undefined ? { topics: [...params.topics] } : {}),
            ...(params.muted_topics !== undefined
              ? { mutedTopics: [...params.muted_topics] }
              : {}),
            ...(params.min_signal_score !== undefined
              ? { minSignalScore: params.min_signal_score }
              : {}),
            ...(params.enabled !== undefined ? { enabled: params.enabled } : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return { ok: true, source }
      }).pipe(withMcpSpan({ method: "tools/call", target: "briefings_subscribe" })),

    briefings_list_sources: () =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const sources = yield* deps.briefings
          .listSources(account.accountId)
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return { sources: [...sources], count: sources.length }
      }).pipe(withMcpSpan({ method: "tools/call", target: "briefings_list_sources" })),

    briefings_mute: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const res = yield* deps.briefings
          .muteTopic(account.accountId, {
            topic: params.topic,
            ...(params.subscription_id !== undefined
              ? { subscriptionId: params.subscription_id }
              : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return {
          ok: true,
          topic: res.topic,
          updatedSources: res.updatedSources,
          mutedItems: res.mutedItems
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "briefings_mute" })),

    briefings_run_now: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.briefings
          .runBriefingsNow(account.accountId, {
            ...(params.subscription_id !== undefined
              ? { subscriptionId: params.subscription_id }
              : {}),
            ...(params.max_items_per_source !== undefined
              ? { maxItemsPerSource: params.max_items_per_source }
              : {})
          })
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
      }).pipe(withMcpSpan({ method: "tools/call", target: "briefings_run_now" })),

    briefings_mark_read: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const item = yield* deps.briefings
          .markBriefingStatus(account.accountId, params.item_id, params.status ?? "read")
          .pipe(Effect.mapError((e) => `${e.code}: ${e.message}`))
        return { ok: true, item }
      }).pipe(withMcpSpan({ method: "tools/call", target: "briefings_mark_read" }))
  })

export const makeBriefingsControlPlaneRegistrations = () =>
  Layer.unwrap(
    Effect.gen(function*() {
      const serviceOpt = yield* Effect.serviceOption(BriefingService)
      const ledgerOpt = yield* Effect.serviceOption(MemoryLedgerStore)
      const pushOpt = yield* Effect.serviceOption(MobilePushService)
      const briefings =
        serviceOpt._tag === "Some"
          ? serviceOpt.value
          : BriefingService.makeMemory({
              memoryLedger: Option.getOrUndefined(ledgerOpt),
              mobilePush: Option.getOrUndefined(pushOpt)
            })
      const handlers = makeBriefingsToolkitHandlers({ briefings })
      return McpServer.toolkit(BriefingsMcpToolkit).pipe(Layer.provide(handlers))
    })
  )
