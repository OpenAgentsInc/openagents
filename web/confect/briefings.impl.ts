import { FunctionImpl, GroupImpl } from "@confect/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type {
  BriefingItemsDoc,
  BriefingSubscriptionsDoc,
} from "./_generated/docs";
import schema from "./_generated/schema";
import { DatabaseReader, DatabaseWriter } from "./_generated/services";
import briefingsSpec, {
  BriefingForbiddenError,
  type BriefingItemPublic,
  type BriefingSubscriptionPublic,
  InvalidBriefingError,
  type MuteTopicResult,
  type UpsertItemResult,
} from "./briefings.spec";
import RequireAccount from "./middleware/RequireAccount.impl";
import { CurrentAccount } from "./middleware/RequireAccount.spec";
import type { BriefingItemStatus } from "./tables/briefingItems";
import type { BriefingSourceKind } from "./tables/briefingSubscriptions";

const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,127}$/;

const normalizeTopic = (raw: string): string =>
  raw
    .replace(/[\r\n\0]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 80);

const normalizeTopics = (values: ReadonlyArray<string>): Array<string> => {
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const v of values) {
    const clean = normalizeTopic(v);
    if (clean.length === 0 || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 24) break;
  }
  return out;
};

const clampScore = (raw: number): number =>
  Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : 55;

const toPublicSubscription = (
  doc: BriefingSubscriptionsDoc,
): BriefingSubscriptionPublic => ({
  subscriptionId: doc.subscriptionId,
  accountId: doc.accountId,
  kind: doc.kind,
  label: doc.label,
  url: doc.url,
  topics: [...doc.topics],
  mutedTopics: [...doc.mutedTopics],
  minSignalScore: doc.minSignalScore,
  enabled: doc.enabled,
  lastRunAtMs: doc.lastRunAtMs ?? null,
  createdAtMs: doc.createdAtMs,
});

const toPublicItem = (doc: BriefingItemsDoc): BriefingItemPublic => ({
  itemId: doc.itemId,
  accountId: doc.accountId,
  subscriptionId: doc.subscriptionId,
  canonicalUrl: doc.canonicalUrl,
  dedupeKey: doc.dedupeKey,
  title: doc.title,
  sourceLabel: doc.sourceLabel,
  summary: doc.summary,
  signalScore: doc.signalScore,
  topics: [...doc.topics],
  status: doc.status,
  publishedAtMs: doc.publishedAtMs,
  ingestedAtMs: doc.ingestedAtMs,
});

const listSourcesForAccount = (
  accountId: string,
): Effect.Effect<Array<BriefingSubscriptionPublic>, never, DatabaseReader> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const docs = yield* reader
      .table("briefingSubscriptions")
      .index("by_accountId", (q) => q.eq("accountId", accountId))
      .collect()
      .pipe(Effect.orDie);
    return [...docs]
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .map(toPublicSubscription);
  });

interface UpsertSourceInput {
  readonly accountId: string;
  readonly subscriptionId?: string | undefined;
  readonly kind: BriefingSourceKind;
  readonly label: string;
  readonly url: string;
  readonly topics: ReadonlyArray<string>;
  readonly mutedTopics: ReadonlyArray<string>;
  readonly minSignalScore: number;
  readonly enabled: boolean;
  readonly nowMs?: number | undefined;
}

const upsertSourceRecord = (
  input: UpsertSourceInput,
): Effect.Effect<
  BriefingSubscriptionPublic,
  BriefingForbiddenError | InvalidBriefingError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const cleanUrl = input.url.trim();
    if (!cleanUrl.startsWith("https://") || cleanUrl.length > 2048) {
      return yield* InvalidBriefingError.make({
        reason: "Briefing source URL must use https://.",
      });
    }
    const cleanLabel = input.label
      .replace(/[\r\n\0]+/g, " ")
      .trim()
      .slice(0, 120);
    if (cleanLabel.length === 0) {
      return yield* InvalidBriefingError.make({
        reason: "Briefing source label must be non-empty.",
      });
    }

    const now = input.nowMs ?? Date.now();
    const cleanTopics = normalizeTopics(input.topics);
    const cleanMuted = normalizeTopics(input.mutedTopics);
    const minSignalScore = clampScore(input.minSignalScore);

    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const requestedId = input.subscriptionId?.trim();
    if (requestedId !== undefined && requestedId.length > 0 && !ID_RE.test(requestedId)) {
      return yield* InvalidBriefingError.make({
        reason: "Invalid briefing subscriptionId.",
      });
    }

    let existing: Option.Option<BriefingSubscriptionsDoc> = Option.none();
    if (requestedId && requestedId.length > 0) {
      existing = yield* reader
        .table("briefingSubscriptions")
        .index("by_subscriptionId", (q) => q.eq("subscriptionId", requestedId))
        .first()
        .pipe(Effect.orDie);
    }
    if (Option.isNone(existing)) {
      existing = yield* reader
        .table("briefingSubscriptions")
        .index("by_account_url", (q) =>
          q.eq("accountId", input.accountId).eq("url", cleanUrl),
        )
        .first()
        .pipe(Effect.orDie);
    }

    if (Option.isSome(existing)) {
      if (existing.value.accountId !== input.accountId) {
        return yield* BriefingForbiddenError.make({
          reason: "You do not have permission to modify this briefing source.",
        });
      }
      const mergedMuted = normalizeTopics([
        ...existing.value.mutedTopics,
        ...cleanMuted,
      ]);
      yield* writer
        .table("briefingSubscriptions")
        .patch(existing.value._id, {
          kind: input.kind,
          label: cleanLabel,
          url: cleanUrl,
          topics: cleanTopics,
          mutedTopics: mergedMuted,
          minSignalScore,
          enabled: input.enabled,
          updatedAtMs: now,
        })
        .pipe(Effect.orDie);
      const reloaded = yield* reader
        .table("briefingSubscriptions")
        .get(existing.value._id)
        .pipe(Effect.orDie);
      return toPublicSubscription(reloaded);
    }

    const subId =
      requestedId && requestedId.length > 0
        ? requestedId
        : `bsub_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

    const insertedId = yield* writer
      .table("briefingSubscriptions")
      .insert({
        subscriptionId: subId,
        accountId: input.accountId,
        kind: input.kind,
        label: cleanLabel,
        url: cleanUrl,
        topics: cleanTopics,
        mutedTopics: cleanMuted,
        minSignalScore,
        enabled: input.enabled,
        createdAtMs: now,
        updatedAtMs: now,
      })
      .pipe(Effect.orDie);
    const inserted = yield* reader
      .table("briefingSubscriptions")
      .get(insertedId)
      .pipe(Effect.orDie);
    return toPublicSubscription(inserted);
  });

const removeSourceRecord = (
  accountId: string,
  subscriptionId: string,
): Effect.Effect<
  { readonly removed: boolean },
  BriefingForbiddenError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const cleanId = subscriptionId.trim();
    if (cleanId.length === 0) return { removed: false };
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const existing = yield* reader
      .table("briefingSubscriptions")
      .index("by_subscriptionId", (q) => q.eq("subscriptionId", cleanId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(existing)) return { removed: false };
    if (existing.value.accountId !== accountId) {
      return yield* BriefingForbiddenError.make({
        reason: "You do not have permission to remove this briefing source.",
      });
    }
    yield* writer.table("briefingSubscriptions").delete(existing.value._id);
    return { removed: true };
  });

const muteTopicRecord = (
  accountId: string,
  rawTopic: string,
  subscriptionId?: string,
  nowMs?: number,
): Effect.Effect<
  MuteTopicResult,
  BriefingForbiddenError | InvalidBriefingError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const cleanTopic = normalizeTopic(rawTopic);
    if (cleanTopic.length === 0) {
      return yield* InvalidBriefingError.make({
        reason: "Topic to mute must be non-empty.",
      });
    }
    const now = nowMs ?? Date.now();
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    let updatedSources = 0;
    const targetSubId = subscriptionId?.trim();
    if (targetSubId && targetSubId.length > 0) {
      const subOpt = yield* reader
        .table("briefingSubscriptions")
        .index("by_subscriptionId", (q) => q.eq("subscriptionId", targetSubId))
        .first()
        .pipe(Effect.orDie);
      if (Option.isSome(subOpt)) {
        if (subOpt.value.accountId !== accountId) {
          return yield* BriefingForbiddenError.make({
            reason: "You do not have permission to mute topics on this source.",
          });
        }
        const nextMuted = normalizeTopics([
          ...subOpt.value.mutedTopics,
          cleanTopic,
        ]);
        yield* writer
          .table("briefingSubscriptions")
          .patch(subOpt.value._id, {
            mutedTopics: nextMuted,
            updatedAtMs: now,
          })
          .pipe(Effect.orDie);
        updatedSources = 1;
      }
    } else {
      const subs = yield* reader
        .table("briefingSubscriptions")
        .index("by_accountId", (q) => q.eq("accountId", accountId))
        .collect()
        .pipe(Effect.orDie);
      for (const sub of subs) {
        if (!sub.mutedTopics.includes(cleanTopic)) {
          const nextMuted = normalizeTopics([...sub.mutedTopics, cleanTopic]);
          yield* writer
            .table("briefingSubscriptions")
            .patch(sub._id, {
              mutedTopics: nextMuted,
              updatedAtMs: now,
            })
            .pipe(Effect.orDie);
          updatedSources += 1;
        }
      }
    }

    // Mute existing unread briefing items matching this topic for this account
    const unreadDocs = yield* reader
      .table("briefingItems")
      .index("by_account_status", (q) =>
        q.eq("accountId", accountId).eq("status", "unread"),
      )
      .collect()
      .pipe(Effect.orDie);

    let mutedItems = 0;
    for (const item of unreadDocs) {
      if (targetSubId && item.subscriptionId !== targetSubId) continue;
      const haystack = `${item.title}\n${item.summary}\n${item.topics.join(" ")}`.toLowerCase();
      if (
        item.topics.includes(cleanTopic) ||
        haystack.includes(cleanTopic)
      ) {
        yield* writer
          .table("briefingItems")
          .patch(item._id, {
            status: "muted",
            updatedAtMs: now,
          })
          .pipe(Effect.orDie);
        mutedItems += 1;
      }
    }

    return {
      topic: cleanTopic,
      updatedSources,
      mutedItems,
    };
  });

const touchSourceLastRunRecord = (
  accountId: string,
  subscriptionId: string,
  lastRunAtMs: number,
): Effect.Effect<
  BriefingSubscriptionPublic | null,
  BriefingForbiddenError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const cleanId = subscriptionId.trim();
    if (cleanId.length === 0) return null;
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const existing = yield* reader
      .table("briefingSubscriptions")
      .index("by_subscriptionId", (q) => q.eq("subscriptionId", cleanId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(existing)) return null;
    if (existing.value.accountId !== accountId) {
      return yield* BriefingForbiddenError.make({
        reason: "You do not have permission to update this briefing source.",
      });
    }
    yield* writer
      .table("briefingSubscriptions")
      .patch(existing.value._id, {
        lastRunAtMs,
        updatedAtMs: lastRunAtMs,
      })
      .pipe(Effect.orDie);
    const reloaded = yield* reader
      .table("briefingSubscriptions")
      .get(existing.value._id)
      .pipe(Effect.orDie);
    return toPublicSubscription(reloaded);
  });

const listItemsForAccount = (
  accountId: string,
  opts?: {
    readonly status?: BriefingItemStatus | undefined;
    readonly includeMuted?: boolean | undefined;
    readonly limit?: number | undefined;
  },
): Effect.Effect<Array<BriefingItemPublic>, never, DatabaseReader> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const maxItems = Math.max(
      1,
      Math.min(200, Math.floor(opts?.limit ?? 60)),
    );
    const docs =
      opts?.status !== undefined
        ? yield* reader
            .table("briefingItems")
            .index("by_account_status", (q) =>
              q.eq("accountId", accountId).eq("status", opts.status!),
            )
            .collect()
            .pipe(Effect.orDie)
        : yield* reader
            .table("briefingItems")
            .index("by_accountId", (q) => q.eq("accountId", accountId))
            .collect()
            .pipe(Effect.orDie);

    const filtered =
      opts?.status !== undefined || opts?.includeMuted === true
        ? [...docs]
        : docs.filter((d) => d.status !== "muted");

    return filtered
      .sort((a, b) =>
        b.ingestedAtMs !== a.ingestedAtMs
          ? b.ingestedAtMs - a.ingestedAtMs
          : b.signalScore - a.signalScore,
      )
      .slice(0, maxItems)
      .map(toPublicItem);
  });

interface UpsertItemInput {
  readonly accountId: string;
  readonly itemId: string;
  readonly subscriptionId: string;
  readonly canonicalUrl: string;
  readonly dedupeKey: string;
  readonly title: string;
  readonly sourceLabel: string;
  readonly summary: string;
  readonly signalScore: number;
  readonly topics: ReadonlyArray<string>;
  readonly status?: BriefingItemStatus | undefined;
  readonly publishedAtMs: number;
  readonly ingestedAtMs?: number | undefined;
}

const upsertItemByDedupeKeyRecord = (
  input: UpsertItemInput,
): Effect.Effect<
  UpsertItemResult,
  BriefingForbiddenError | InvalidBriefingError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const cleanItemId = input.itemId.trim();
    const cleanDedupeKey = input.dedupeKey.trim();
    const cleanTitle = input.title.replace(/[\r\n\0]+/g, " ").trim().slice(0, 280);
    if (!ID_RE.test(cleanItemId)) {
      return yield* InvalidBriefingError.make({
        reason: "Invalid briefing itemId.",
      });
    }
    if (cleanDedupeKey.length === 0 || cleanDedupeKey.length > 160) {
      return yield* InvalidBriefingError.make({
        reason: "Invalid briefing dedupeKey.",
      });
    }
    if (cleanTitle.length === 0) {
      return yield* InvalidBriefingError.make({
        reason: "Briefing item title must be non-empty.",
      });
    }

    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;

    const existing = yield* reader
      .table("briefingItems")
      .index("by_account_dedupeKey", (q) =>
        q.eq("accountId", input.accountId).eq("dedupeKey", cleanDedupeKey),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(existing)) {
      return {
        item: toPublicItem(existing.value),
        inserted: false,
      };
    }

    const now = input.ingestedAtMs ?? Date.now();
    const insertedId = yield* writer
      .table("briefingItems")
      .insert({
        itemId: cleanItemId,
        accountId: input.accountId,
        subscriptionId: input.subscriptionId.trim(),
        canonicalUrl: input.canonicalUrl.trim().slice(0, 2048),
        dedupeKey: cleanDedupeKey,
        title: cleanTitle,
        sourceLabel: input.sourceLabel.replace(/[\r\n\0]+/g, " ").trim().slice(0, 120) || "Feed",
        summary: input.summary.replace(/[\r\n\0]+/g, " ").trim().slice(0, 600),
        signalScore: clampScore(input.signalScore),
        topics: normalizeTopics(input.topics),
        status: input.status ?? "unread",
        publishedAtMs: input.publishedAtMs,
        ingestedAtMs: now,
        updatedAtMs: now,
      })
      .pipe(Effect.orDie);

    const inserted = yield* reader
      .table("briefingItems")
      .get(insertedId)
      .pipe(Effect.orDie);
    return {
      item: toPublicItem(inserted),
      inserted: true,
    };
  });

const updateItemStatusRecord = (
  accountId: string,
  itemId: string,
  status: BriefingItemStatus,
  nowMs?: number,
): Effect.Effect<
  BriefingItemPublic | null,
  BriefingForbiddenError,
  DatabaseReader | DatabaseWriter
> =>
  Effect.gen(function* () {
    const cleanId = itemId.trim();
    if (cleanId.length === 0) return null;
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const existing = yield* reader
      .table("briefingItems")
      .index("by_itemId", (q) => q.eq("itemId", cleanId))
      .first()
      .pipe(Effect.orDie);
    if (Option.isNone(existing)) return null;
    if (existing.value.accountId !== accountId) {
      return yield* BriefingForbiddenError.make({
        reason: "You do not have permission to update this briefing item.",
      });
    }
    const now = nowMs ?? Date.now();
    yield* writer
      .table("briefingItems")
      .patch(existing.value._id, {
        status,
        updatedAtMs: now,
      })
      .pipe(Effect.orDie);
    const reloaded = yield* reader
      .table("briefingItems")
      .get(existing.value._id)
      .pipe(Effect.orDie);
    return toPublicItem(reloaded);
  });

// ---- Public handlers ----

const listSources = FunctionImpl.make(
  schema,
  briefingsSpec,
  "listSources",
  () =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* listSourcesForAccount(account.accountId);
    }),
);

const upsertSource = FunctionImpl.make(
  schema,
  briefingsSpec,
  "upsertSource",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* upsertSourceRecord({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const removeSource = FunctionImpl.make(
  schema,
  briefingsSpec,
  "removeSource",
  ({ subscriptionId }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* removeSourceRecord(account.accountId, subscriptionId);
    }),
);

const muteTopic = FunctionImpl.make(
  schema,
  briefingsSpec,
  "muteTopic",
  ({ nowMs, subscriptionId, topic }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* muteTopicRecord(
        account.accountId,
        topic,
        subscriptionId,
        nowMs,
      );
    }),
);

const listItems = FunctionImpl.make(
  schema,
  briefingsSpec,
  "listItems",
  ({ includeMuted, limit, status }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* listItemsForAccount(account.accountId, {
        status,
        includeMuted,
        limit,
      });
    }),
);

const upsertItemByDedupeKey = FunctionImpl.make(
  schema,
  briefingsSpec,
  "upsertItemByDedupeKey",
  (args) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* upsertItemByDedupeKeyRecord({
        accountId: account.accountId,
        ...args,
      });
    }),
);

const updateItemStatus = FunctionImpl.make(
  schema,
  briefingsSpec,
  "updateItemStatus",
  ({ itemId, nowMs, status }) =>
    Effect.gen(function* () {
      const account = yield* CurrentAccount;
      return yield* updateItemStatusRecord(
        account.accountId,
        itemId,
        status,
        nowMs,
      );
    }),
);

// ---- Internal handlers ----

const listSourcesInternal = FunctionImpl.make(
  schema,
  briefingsSpec,
  "listSourcesInternal",
  ({ accountId }) => listSourcesForAccount(accountId),
);

const upsertSourceInternal = FunctionImpl.make(
  schema,
  briefingsSpec,
  "upsertSourceInternal",
  (args) => upsertSourceRecord(args),
);

const removeSourceInternal = FunctionImpl.make(
  schema,
  briefingsSpec,
  "removeSourceInternal",
  ({ accountId, subscriptionId }) =>
    removeSourceRecord(accountId, subscriptionId),
);

const muteTopicInternal = FunctionImpl.make(
  schema,
  briefingsSpec,
  "muteTopicInternal",
  ({ accountId, nowMs, subscriptionId, topic }) =>
    muteTopicRecord(accountId, topic, subscriptionId, nowMs),
);

const touchSourceLastRunInternal = FunctionImpl.make(
  schema,
  briefingsSpec,
  "touchSourceLastRunInternal",
  ({ accountId, lastRunAtMs, subscriptionId }) =>
    touchSourceLastRunRecord(accountId, subscriptionId, lastRunAtMs),
);

const listItemsInternal = FunctionImpl.make(
  schema,
  briefingsSpec,
  "listItemsInternal",
  ({ accountId, includeMuted, limit, status }) =>
    listItemsForAccount(accountId, { status, includeMuted, limit }),
);

const upsertItemByDedupeKeyInternal = FunctionImpl.make(
  schema,
  briefingsSpec,
  "upsertItemByDedupeKeyInternal",
  (args) => upsertItemByDedupeKeyRecord(args),
);

const updateItemStatusInternal = FunctionImpl.make(
  schema,
  briefingsSpec,
  "updateItemStatusInternal",
  ({ accountId, itemId, nowMs, status }) =>
    updateItemStatusRecord(accountId, itemId, status, nowMs),
);

export default GroupImpl.make(schema, briefingsSpec).pipe(
  Layer.provide(listSources),
  Layer.provide(upsertSource),
  Layer.provide(removeSource),
  Layer.provide(muteTopic),
  Layer.provide(listItems),
  Layer.provide(upsertItemByDedupeKey),
  Layer.provide(updateItemStatus),
  Layer.provide(listSourcesInternal),
  Layer.provide(upsertSourceInternal),
  Layer.provide(removeSourceInternal),
  Layer.provide(muteTopicInternal),
  Layer.provide(touchSourceLastRunInternal),
  Layer.provide(listItemsInternal),
  Layer.provide(upsertItemByDedupeKeyInternal),
  Layer.provide(updateItemStatusInternal),
  Layer.provide(RequireAccount),
  GroupImpl.finalize,
);
