import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import RequireAccount from "./middleware/RequireAccount.spec";
import { BriefingItemStatusSchema } from "./tables/briefingItems";
import { BriefingSourceKindSchema } from "./tables/briefingSubscriptions";

export class BriefingForbiddenError extends Schema.TaggedError<
  BriefingForbiddenError,
  { readonly brand: unique symbol }
>()("BriefingForbiddenError", {
  reason: Schema.String,
}) {}

export class InvalidBriefingError extends Schema.TaggedError<
  InvalidBriefingError,
  { readonly brand: unique symbol }
>()("InvalidBriefingError", {
  reason: Schema.String,
}) {}

const BriefingErrorUnion = Schema.Union([
  BriefingForbiddenError,
  InvalidBriefingError,
]);

export const BriefingSubscriptionPublicSchema = Schema.Struct({
  subscriptionId: Schema.String,
  accountId: Schema.String,
  kind: BriefingSourceKindSchema,
  label: Schema.String,
  url: Schema.String,
  topics: Schema.Array(Schema.String),
  mutedTopics: Schema.Array(Schema.String),
  minSignalScore: Schema.Number,
  enabled: Schema.Boolean,
  lastRunAtMs: Schema.NullOr(Schema.Number),
  createdAtMs: Schema.Number,
});
export type BriefingSubscriptionPublic =
  typeof BriefingSubscriptionPublicSchema.Type;

export const BriefingItemPublicSchema = Schema.Struct({
  itemId: Schema.String,
  accountId: Schema.String,
  subscriptionId: Schema.String,
  canonicalUrl: Schema.String,
  dedupeKey: Schema.String,
  title: Schema.String,
  sourceLabel: Schema.String,
  summary: Schema.String,
  signalScore: Schema.Number,
  topics: Schema.Array(Schema.String),
  status: BriefingItemStatusSchema,
  publishedAtMs: Schema.Number,
  ingestedAtMs: Schema.Number,
});
export type BriefingItemPublic = typeof BriefingItemPublicSchema.Type;

export const UpsertItemResultSchema = Schema.Struct({
  item: BriefingItemPublicSchema,
  inserted: Schema.Boolean,
});
export type UpsertItemResult = typeof UpsertItemResultSchema.Type;

export const MuteTopicResultSchema = Schema.Struct({
  topic: Schema.String,
  updatedSources: Schema.Number,
  mutedItems: Schema.Number,
});
export type MuteTopicResult = typeof MuteTopicResultSchema.Type;

const UpsertSourceFields = {
  subscriptionId: Schema.optional(Schema.String),
  kind: BriefingSourceKindSchema,
  label: Schema.String,
  url: Schema.String,
  topics: Schema.Array(Schema.String),
  mutedTopics: Schema.Array(Schema.String),
  minSignalScore: Schema.Number,
  enabled: Schema.Boolean,
  nowMs: Schema.optional(Schema.Number),
};

const UpsertItemFields = {
  itemId: Schema.String,
  subscriptionId: Schema.String,
  canonicalUrl: Schema.String,
  dedupeKey: Schema.String,
  title: Schema.String,
  sourceLabel: Schema.String,
  summary: Schema.String,
  signalScore: Schema.Number,
  topics: Schema.Array(Schema.String),
  status: Schema.optional(BriefingItemStatusSchema),
  publishedAtMs: Schema.Number,
  ingestedAtMs: Schema.optional(Schema.Number),
};

export default GroupSpec.make()
  // ---- Authenticated Public Functions (RequireAccount) ----
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listSources",
      args: () => ({}),
      returns: () => Schema.Array(BriefingSubscriptionPublicSchema),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "upsertSource",
      args: () => UpsertSourceFields,
      returns: () => BriefingSubscriptionPublicSchema,
      error: () => BriefingErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "removeSource",
      args: () => ({
        subscriptionId: Schema.String,
      }),
      returns: () => Schema.Struct({ removed: Schema.Boolean }),
      error: () => BriefingForbiddenError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "muteTopic",
      args: () => ({
        topic: Schema.String,
        subscriptionId: Schema.optional(Schema.String),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => MuteTopicResultSchema,
      error: () => BriefingErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listItems",
      args: () => ({
        status: Schema.optional(BriefingItemStatusSchema),
        includeMuted: Schema.optional(Schema.Boolean),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(BriefingItemPublicSchema),
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "upsertItemByDedupeKey",
      args: () => UpsertItemFields,
      returns: () => UpsertItemResultSchema,
      error: () => BriefingErrorUnion,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "updateItemStatus",
      args: () => ({
        itemId: Schema.String,
        status: BriefingItemStatusSchema,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(BriefingItemPublicSchema),
      error: () => BriefingForbiddenError,
    }).middleware(RequireAccount),
  )
  // ---- Server-Internal Functions (BriefingService / ConvexAdminClient Only) ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listSourcesInternal",
      args: () => ({
        accountId: Schema.String,
      }),
      returns: () => Schema.Array(BriefingSubscriptionPublicSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertSourceInternal",
      args: () => ({
        accountId: Schema.String,
        ...UpsertSourceFields,
      }),
      returns: () => BriefingSubscriptionPublicSchema,
      error: () => BriefingErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "removeSourceInternal",
      args: () => ({
        accountId: Schema.String,
        subscriptionId: Schema.String,
      }),
      returns: () => Schema.Struct({ removed: Schema.Boolean }),
      error: () => BriefingForbiddenError,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "muteTopicInternal",
      args: () => ({
        accountId: Schema.String,
        topic: Schema.String,
        subscriptionId: Schema.optional(Schema.String),
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => MuteTopicResultSchema,
      error: () => BriefingErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "touchSourceLastRunInternal",
      args: () => ({
        accountId: Schema.String,
        subscriptionId: Schema.String,
        lastRunAtMs: Schema.Number,
      }),
      returns: () => Schema.NullOr(BriefingSubscriptionPublicSchema),
      error: () => BriefingForbiddenError,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listItemsInternal",
      args: () => ({
        accountId: Schema.String,
        status: Schema.optional(BriefingItemStatusSchema),
        includeMuted: Schema.optional(Schema.Boolean),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(BriefingItemPublicSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertItemByDedupeKeyInternal",
      args: () => ({
        accountId: Schema.String,
        ...UpsertItemFields,
      }),
      returns: () => UpsertItemResultSchema,
      error: () => BriefingErrorUnion,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updateItemStatusInternal",
      args: () => ({
        accountId: Schema.String,
        itemId: Schema.String,
        status: BriefingItemStatusSchema,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.NullOr(BriefingItemPublicSchema),
      error: () => BriefingForbiddenError,
    }),
  );
