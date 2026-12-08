import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  ApsEnvironmentSchema,
  MobilePushPlatformSchema,
  NotificationActivityPhaseSchema,
  NotificationDispatchStatusSchema,
  NotificationPreferencesPatchSchema,
  NotificationPreferencesSchema,
  NotificationTriggerKindSchema,
} from "./shared/notifications";

export class InvalidPushRegistrationError extends Schema.TaggedError<
  InvalidPushRegistrationError,
  { readonly brand: unique symbol }
>()("InvalidPushRegistrationError", {
  reason: Schema.String,
}) {}

export const MobilePushDevicePublicSchema = Schema.Struct({
  deviceId: Schema.String,
  platform: MobilePushPlatformSchema,
  deviceName: Schema.NullOr(Schema.String),
  appVersion: Schema.NullOr(Schema.String),
  bundleId: Schema.NullOr(Schema.String),
  apsEnvironment: Schema.NullOr(ApsEnvironmentSchema),
  hasPushToken: Schema.Boolean,
  pushTokenSuffix: Schema.NullOr(Schema.String),
  hasLiveActivityPushToStartToken: Schema.Boolean,
  hasLiveActivityUpdateToken: Schema.Boolean,
  liveActivityId: Schema.NullOr(Schema.String),
  preferences: NotificationPreferencesSchema,
  lastSeenMs: Schema.Number,
  updatedMs: Schema.Number,
});
export type MobilePushDevicePublic = typeof MobilePushDevicePublicSchema.Type;

export const MobilePushSettingsResultSchema = Schema.Struct({
  preferences: NotificationPreferencesSchema,
  devices: Schema.Array(MobilePushDevicePublicSchema),
  updatedAtMs: Schema.Number,
});
export type MobilePushSettingsResult =
  typeof MobilePushSettingsResultSchema.Type;

export const DispatchDeliveryReceiptSchema = Schema.Struct({
  deviceId: Schema.String,
  platform: MobilePushPlatformSchema,
  kind: Schema.Literals([
    "push_notification",
    "live_activity_start",
    "live_activity_update",
    "live_activity_end",
  ]),
  transport: Schema.Literals(["apns", "fcm", "dry_run"]),
  ok: Schema.Boolean,
  status: Schema.NullOr(Schema.Number),
  reason: Schema.NullOr(Schema.String),
  tokenInvalidated: Schema.Boolean,
  payloadJson: Schema.String,
});
export type DispatchDeliveryReceipt = typeof DispatchDeliveryReceiptSchema.Type;

export const NotificationDispatchSummarySchema = Schema.Struct({
  dispatchId: Schema.String,
  accountId: Schema.String,
  conversationId: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  turnId: Schema.NullOr(Schema.String),
  triggerKind: NotificationTriggerKindSchema,
  phase: NotificationActivityPhaseSchema,
  dedupeKey: Schema.String,
  deepLink: Schema.String,
  title: Schema.String,
  body: Schema.String,
  deliveryMode: Schema.optional(Schema.Literals(["standard", "opaque_wake"])),
  eventSeq: Schema.optional(Schema.NullOr(Schema.Number)),
  status: NotificationDispatchStatusSchema,
  suppressionReason: Schema.NullOr(Schema.String),
  coalescedCount: Schema.Number,
  alertCount: Schema.Number,
  liveActivityCount: Schema.Number,
  deliveries: Schema.Array(DispatchDeliveryReceiptSchema),
  createdMs: Schema.Number,
  updatedMs: Schema.Number,
  dispatchedMs: Schema.NullOr(Schema.Number),
});

export const DispatchExecutionOutcomeSchema = Schema.Struct({
  dispatchId: Schema.String,
  status: NotificationDispatchStatusSchema,
  suppressionReason: Schema.NullOr(Schema.String),
  alertCount: Schema.Number,
  liveActivityCount: Schema.Number,
  deliveriesCount: Schema.Number,
});
export type DispatchExecutionOutcome =
  typeof DispatchExecutionOutcomeSchema.Type;

export const DispatchWorkCompleteContextSchema = Schema.Struct({
  dispatchId: Schema.String,
  accountId: Schema.String,
  conversationId: Schema.String,
});
export type DispatchWorkCompleteContext =
  typeof DispatchWorkCompleteContextSchema.Type;

export const DispatchWorkResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("success"),
    returnValue: DispatchExecutionOutcomeSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    error: Schema.String,
    errorData: Schema.optional(Schema.Unknown),
  }),
  Schema.Struct({
    kind: Schema.Literal("canceled"),
  }),
]);

export const DispatchContextDeviceSchema = Schema.Struct({
  deviceId: Schema.String,
  platform: MobilePushPlatformSchema,
  bundleId: Schema.NullOr(Schema.String),
  apsEnvironment: Schema.NullOr(ApsEnvironmentSchema),
  pushToken: Schema.NullOr(Schema.String),
  liveActivityPushToStartToken: Schema.NullOr(Schema.String),
  liveActivityUpdateToken: Schema.NullOr(Schema.String),
  liveActivityId: Schema.NullOr(Schema.String),
  liveActivityArmedAtMs: Schema.NullOr(Schema.Number),
  lastAggregateJson: Schema.NullOr(Schema.String),
  lastLiveActivityDeliveryMs: Schema.NullOr(Schema.Number),
  preferences: NotificationPreferencesSchema,
});

export const DispatchContextActivitySchema = Schema.Struct({
  conversationId: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  threadTitle: Schema.String,
  projectTitle: Schema.NullOr(Schema.String),
  phase: NotificationActivityPhaseSchema,
  status: Schema.String,
  detail: Schema.NullOr(Schema.String),
  deepLink: Schema.String,
  updatedAtMs: Schema.Number,
});

export const DispatchContextSchema = Schema.Struct({
  dispatchId: Schema.String,
  accountId: Schema.String,
  conversationId: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  turnId: Schema.NullOr(Schema.String),
  ticket: Schema.NullOr(Schema.Number),
  threadTitle: Schema.String,
  projectTitle: Schema.NullOr(Schema.String),
  triggerKind: NotificationTriggerKindSchema,
  phase: NotificationActivityPhaseSchema,
  dedupeKey: Schema.String,
  deepLink: Schema.String,
  title: Schema.String,
  body: Schema.String,
  deliveryMode: Schema.optional(Schema.Literals(["standard", "opaque_wake"])),
  eventSeq: Schema.optional(Schema.NullOr(Schema.Number)),
  status: NotificationDispatchStatusSchema,
  workId: Schema.NullOr(Schema.String),
  devices: Schema.Array(DispatchContextDeviceSchema),
  activities: Schema.Array(DispatchContextActivitySchema),
});

const registerDeviceArgs = () => ({
  deviceId: Schema.String,
  platform: MobilePushPlatformSchema,
  deviceName: Schema.optional(Schema.String),
  appVersion: Schema.optional(Schema.String),
  bundleId: Schema.optional(Schema.String),
  apsEnvironment: Schema.optional(ApsEnvironmentSchema),
  pushToken: Schema.optional(Schema.NullOr(Schema.String)),
  liveActivityPushToStartToken: Schema.optional(Schema.NullOr(Schema.String)),
  liveActivityUpdateToken: Schema.optional(Schema.NullOr(Schema.String)),
  liveActivityId: Schema.optional(Schema.NullOr(Schema.String)),
  preferences: Schema.optional(NotificationPreferencesPatchSchema),
});

const rotateTokensArgs = () => ({
  deviceId: Schema.String,
  pushToken: Schema.optional(Schema.NullOr(Schema.String)),
  liveActivityPushToStartToken: Schema.optional(Schema.NullOr(Schema.String)),
  liveActivityUpdateToken: Schema.optional(Schema.NullOr(Schema.String)),
  liveActivityId: Schema.optional(Schema.NullOr(Schema.String)),
  apsEnvironment: Schema.optional(ApsEnvironmentSchema),
  bundleId: Schema.optional(Schema.String),
  appVersion: Schema.optional(Schema.String),
});

export default GroupSpec.make()
  // ---- Public authenticated device registration & preferences ----
  .addFunction(
    FunctionSpec.publicQuery({
      name: "getSettings",
      args: () => ({}),
      returns: () => MobilePushSettingsResultSchema,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "registerDevice",
      args: registerDeviceArgs,
      returns: () => MobilePushDevicePublicSchema,
      error: () => InvalidPushRegistrationError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "rotateTokens",
      args: rotateTokensArgs,
      returns: () => MobilePushDevicePublicSchema,
      error: () => InvalidPushRegistrationError,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "updatePreferences",
      args: () => ({
        deviceId: Schema.optional(Schema.String),
        preferences: NotificationPreferencesPatchSchema,
      }),
      returns: () => MobilePushSettingsResultSchema,
    }).middleware(RequireAccount),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "unregisterDevice",
      args: () => ({
        deviceId: Schema.String,
      }),
      returns: () => Schema.Struct({ removed: Schema.Boolean }),
    }).middleware(RequireAccount),
  )
  // ---- Internal server bridge (used by mobilePushRoutes.ts + ConvexAdminClient) ----
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getSettingsInternal",
      args: () => ({
        accountId: Schema.String,
      }),
      returns: () => MobilePushSettingsResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "registerDeviceInternal",
      args: () => ({
        accountId: Schema.String,
        ...registerDeviceArgs(),
      }),
      returns: () => MobilePushDevicePublicSchema,
      error: () => InvalidPushRegistrationError,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "rotateTokensInternal",
      args: () => ({
        accountId: Schema.String,
        ...rotateTokensArgs(),
      }),
      returns: () => MobilePushDevicePublicSchema,
      error: () => InvalidPushRegistrationError,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "updatePreferencesInternal",
      args: () => ({
        accountId: Schema.String,
        deviceId: Schema.optional(Schema.String),
        preferences: NotificationPreferencesPatchSchema,
      }),
      returns: () => MobilePushSettingsResultSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "unregisterDeviceInternal",
      args: () => ({
        accountId: Schema.String,
        deviceId: Schema.String,
      }),
      returns: () => Schema.Struct({ removed: Schema.Boolean }),
    }),
  )
  // ---- Internal Convex-driven dispatcher & Workpool workers ----
  .addFunction(
    FunctionSpec.internalMutation({
      name: "enqueueStateTransitionInternal",
      args: () => ({
        accountId: Schema.String,
        conversationId: Schema.String,
        projectId: Schema.optional(Schema.String),
        turnId: Schema.optional(Schema.String),
        ticket: Schema.optional(Schema.Number),
        threadTitle: Schema.String,
        projectTitle: Schema.optional(Schema.String),
        triggerKind: NotificationTriggerKindSchema,
        detail: Schema.optional(Schema.String),
        discriminator: Schema.optional(Schema.String),
        nowMs: Schema.optional(Schema.Number),
        coalesceWindowMs: Schema.optional(Schema.Number),
      }),
      returns: () =>
        Schema.Struct({
          action: Schema.Literals([
            "queued",
            "coalesced",
            "deduped",
            "no_devices",
          ]),
          dispatchId: Schema.NullOr(Schema.String),
          coalescedCount: Schema.Number,
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "loadDispatchContextInternal",
      args: () => ({
        dispatchId: Schema.String,
      }),
      returns: () => Schema.NullOr(DispatchContextSchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalAction({
      name: "dispatchNotificationActionInternal",
      args: () => ({
        dispatchId: Schema.String,
        nowMs: Schema.optional(Schema.Number),
      }),
      returns: () => DispatchExecutionOutcomeSchema,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "recordDispatchOutcomeInternal",
      args: () => ({
        dispatchId: Schema.String,
        status: NotificationDispatchStatusSchema,
        suppressionReason: Schema.optional(Schema.NullOr(Schema.String)),
        alertCount: Schema.Number,
        liveActivityCount: Schema.Number,
        deliveriesJson: Schema.String,
        deviceUpdates: Schema.Array(
          Schema.Struct({
            deviceId: Schema.String,
            lastAggregateJson: Schema.optional(Schema.NullOr(Schema.String)),
            lastLiveActivityDeliveryMs: Schema.optional(Schema.Number),
            liveActivityEndedAtMs: Schema.optional(Schema.Number),
            invalidatePushToken: Schema.optional(Schema.Boolean),
            invalidateLiveActivityToken: Schema.optional(Schema.Boolean),
            invalidatePushToStartToken: Schema.optional(Schema.Boolean),
          }),
        ),
        dispatchedMs: Schema.Number,
      }),
      returns: () => Schema.Null,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "onDispatchWorkCompleteInternal",
      args: () => ({
        workId: Schema.String,
        context: DispatchWorkCompleteContextSchema,
        result: DispatchWorkResultSchema,
      }),
      returns: () => Schema.Null,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listDispatchesInternal",
      args: () => ({
        accountId: Schema.String,
        conversationId: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(NotificationDispatchSummarySchema),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "cleanupStaleDispatchesInternal",
      args: () => ({
        nowMs: Schema.optional(Schema.Number),
        batchSize: Schema.optional(Schema.Number),
      }),
      returns: () =>
        Schema.Struct({
          deletedDispatches: Schema.Number,
          deletedActivities: Schema.Number,
          hasMore: Schema.Boolean,
        }),
    }),
  );
