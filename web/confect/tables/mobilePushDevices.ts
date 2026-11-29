import { Table } from "@confect/core";
import * as Schema from "effect/Schema";
import {
  ApsEnvironmentSchema,
  MobilePushPlatformSchema,
  NotificationPreferencesSchema,
} from "../shared/notifications";

export default Table.make(() =>
  Schema.Struct({
    accountId: Schema.String,
    deviceId: Schema.String,
    platform: MobilePushPlatformSchema,
    deviceName: Schema.optional(Schema.String),
    appVersion: Schema.optional(Schema.String),
    bundleId: Schema.optional(Schema.String),
    apsEnvironment: Schema.optional(ApsEnvironmentSchema),
    pushToken: Schema.optional(Schema.String),
    liveActivityPushToStartToken: Schema.optional(Schema.String),
    liveActivityUpdateToken: Schema.optional(Schema.String),
    liveActivityId: Schema.optional(Schema.String),
    liveActivityArmedAtMs: Schema.optional(Schema.Number),
    liveActivityEndedAtMs: Schema.optional(Schema.Number),
    lastAggregateJson: Schema.optional(Schema.String),
    lastLiveActivityDeliveryMs: Schema.optional(Schema.Number),
    preferences: NotificationPreferencesSchema,
    tokenInvalidatedAtMs: Schema.optional(Schema.Number),
    lastSeenMs: Schema.Number,
    createdMs: Schema.Number,
    updatedMs: Schema.Number,
  }),
)
  .index("by_account", ["accountId"])
  .index("by_account_device", ["accountId", "deviceId"])
  .index("by_push_token", ["pushToken"])
  .index("by_live_activity_token", ["liveActivityUpdateToken"]);
