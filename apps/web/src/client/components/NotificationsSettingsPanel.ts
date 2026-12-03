import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  formatMinuteOfDay,
  NotificationPreferences,
  type NotificationPreferencesPatch,
  normalizeNotificationPreferences
} from "@openagentsinc/shared/mobile-notifications.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle
} from "@openagentsinc/ui/ai"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  LoadingIndicator,
  Select,
  Switch
} from "@openagentsinc/ui/primitives"
import {
  MobilePushDeviceRemoveAck,
  MobilePushMutationAck,
  SyncMobilePushDeviceCommand,
  UnregisterPushDeviceCommand,
  UpdateNotificationPreferencesCommand
} from "../commands/MobilePushCommands.ts"
import { MobilePushSettingsQuery } from "../queries/MobilePushQueries.ts"
import { isMobileHost } from "../services/MobileBridge.ts"

export const NotificationsSettingsPanelProps = Schema.Struct({
  signedIn: Schema.Boolean,
  workosEnabled: Schema.Boolean,
  authChecked: Schema.optional(Schema.Boolean)
})
export type NotificationsSettingsPanelProps = typeof NotificationsSettingsPanelProps.Type

const NotificationToggleKey = Schema.Literals([
  "notificationsEnabled",
  "liveActivitiesEnabled",
  "notifyOnApproval",
  "notifyOnQuestion",
  "notifyOnCompletion",
  "notifyOnFailure",
  "quietHoursEnabled"
])
type NotificationToggleKey = typeof NotificationToggleKey.Type

const NotificationsSettingsPanelModel = Schema.Struct({
  refresh: Schema.Number,
  saving: Schema.Boolean,
  syncingDevice: Schema.Boolean,
  removingDeviceId: Schema.NullOr(Schema.String),
  optimisticPrefs: Schema.NullOr(NotificationPreferences),
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})

const NotificationsSettingsPanelMessage = UiSchema.TaggedEnum({
  ToggledPref: { key: NotificationToggleKey, value: Schema.Boolean },
  PickedQuietHoursStart: { minute: Schema.String },
  PickedQuietHoursEnd: { minute: Schema.String },
  ClickedSyncThisDevice: {},
  ClickedRemoveDevice: { deviceId: Schema.String },
  SettledUpdate: { result: MobilePushMutationAck },
  SettledRemoveDevice: { result: MobilePushDeviceRemoveAck }
})

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, hour) => ({
  value: String(hour * 60),
  label: formatMinuteOfDay(hour * 60)
}))

const detectLocalTimezonePatch = (): {
  readonly utcOffsetMinutes: number
  readonly timezone?: string | undefined
} => {
  const utcOffsetMinutes = -new Date().getTimezoneOffset()
  let timezone: string | undefined = undefined
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof tz === "string" && tz.trim().length > 0) {
      timezone = tz.trim()
    }
  } catch {
    // ignore
  }
  return {
    utcOffsetMinutes,
    ...(timezone !== undefined ? { timezone } : {})
  }
}

const formatRelativeSeen = (lastSeenMs: number): string => {
  if (!Number.isFinite(lastSeenMs) || lastSeenMs <= 0) return "Recently"
  const deltaMin = Math.max(0, Math.round((Date.now() - lastSeenMs) / 60_000))
  if (deltaMin < 1) return "Active just now"
  if (deltaMin < 60) return `Seen ${deltaMin}m ago`
  const deltaHours = Math.round(deltaMin / 60)
  if (deltaHours < 24) return `Seen ${deltaHours}h ago`
  const deltaDays = Math.round(deltaHours / 24)
  return `Seen ${deltaDays}d ago`
}

export const NotificationsSettingsPanel = Html.component({
  name: "NotificationsSettingsPanel",
  props: NotificationsSettingsPanelProps,
  model: NotificationsSettingsPanelModel,
  message: NotificationsSettingsPanelMessage,
  queries: {
    settings: {
      query: MobilePushSettingsQuery,
      args: ({ model }) => ({ refresh: model.refresh })
    }
  }
}).make({
  init: () => ({
    refresh: 0,
    saving: false,
    syncingDevice: false,
    removingDeviceId: null,
    optimisticPrefs: null,
    error: null,
    notice: null
  }),
  update: {
    ToggledPref: ($, { key, value }) => {
      const currentPrefs =
        $.model.optimisticPrefs ??
        (AsyncResult.isSuccess($.queries.settings)
          ? $.queries.settings.value.preferences
          : DEFAULT_NOTIFICATION_PREFERENCES)
      const tzPatch = key === "quietHoursEnabled" ? detectLocalTimezonePatch() : {}
      const patch: NotificationPreferencesPatch = {
        [key]: value,
        ...tzPatch
      }
      const nextPrefs = normalizeNotificationPreferences(currentPrefs, patch)
      return $.evolve({
        saving: true,
        optimisticPrefs: nextPrefs,
        error: null,
        notice: null
      }).run(
        Command.map(
          UpdateNotificationPreferencesCommand.make({ preferences: patch }),
          (result) => NotificationsSettingsPanelMessage.SettledUpdate({ result })
        )
      )
    },

    PickedQuietHoursStart: ($, { minute }) => {
      const parsed = Number.parseInt(minute, 10)
      if (!Number.isFinite(parsed)) return $.model
      const currentPrefs =
        $.model.optimisticPrefs ??
        (AsyncResult.isSuccess($.queries.settings)
          ? $.queries.settings.value.preferences
          : DEFAULT_NOTIFICATION_PREFERENCES)
      const patch: NotificationPreferencesPatch = {
        quietHoursStartMinute: parsed,
        ...detectLocalTimezonePatch()
      }
      const nextPrefs = normalizeNotificationPreferences(currentPrefs, patch)
      return $.evolve({
        saving: true,
        optimisticPrefs: nextPrefs,
        error: null,
        notice: null
      }).run(
        Command.map(
          UpdateNotificationPreferencesCommand.make({ preferences: patch }),
          (result) => NotificationsSettingsPanelMessage.SettledUpdate({ result })
        )
      )
    },

    PickedQuietHoursEnd: ($, { minute }) => {
      const parsed = Number.parseInt(minute, 10)
      if (!Number.isFinite(parsed)) return $.model
      const currentPrefs =
        $.model.optimisticPrefs ??
        (AsyncResult.isSuccess($.queries.settings)
          ? $.queries.settings.value.preferences
          : DEFAULT_NOTIFICATION_PREFERENCES)
      const patch: NotificationPreferencesPatch = {
        quietHoursEndMinute: parsed,
        ...detectLocalTimezonePatch()
      }
      const nextPrefs = normalizeNotificationPreferences(currentPrefs, patch)
      return $.evolve({
        saving: true,
        optimisticPrefs: nextPrefs,
        error: null,
        notice: null
      }).run(
        Command.map(
          UpdateNotificationPreferencesCommand.make({ preferences: patch }),
          (result) => NotificationsSettingsPanelMessage.SettledUpdate({ result })
        )
      )
    },

    ClickedSyncThisDevice: ($) => {
      if ($.model.syncingDevice) return $.model
      return $.evolve({
        syncingDevice: true,
        error: null,
        notice: null
      }).run(
        Command.map(SyncMobilePushDeviceCommand.make({}), (result) =>
          NotificationsSettingsPanelMessage.SettledUpdate({ result })
        )
      )
    },

    ClickedRemoveDevice: ($, { deviceId }) => {
      if ($.model.removingDeviceId !== null) return $.model
      return $.evolve({
        removingDeviceId: deviceId,
        error: null,
        notice: null
      }).run(
        Command.map(UnregisterPushDeviceCommand.make({ deviceId }), (result) =>
          NotificationsSettingsPanelMessage.SettledRemoveDevice({ result })
        )
      )
    },

    SettledUpdate: ($, { result }) =>
      result._tag === "Saved"
        ? $.evolve({
            saving: false,
            syncingDevice: false,
            optimisticPrefs: result.settings.preferences,
            refresh: $.model.refresh + 1,
            error: null,
            notice: "Notification preferences saved."
          })
        : $.evolve({
            saving: false,
            syncingDevice: false,
            optimisticPrefs: null,
            error: result.message,
            notice: null
          }),

    SettledRemoveDevice: ($, { result }) =>
      result._tag === "Removed"
        ? $.evolve({
            removingDeviceId: null,
            refresh: $.model.refresh + 1,
            error: null,
            notice: "Mobile device removed."
          })
        : $.evolve({
            removingDeviceId: null,
            error: result.message,
            notice: null
          })
  },
  view: (h, model) => {
    const res = h.queries.settings
    const loaded = AsyncResult.isSuccess(res) ? res.value : null
    const prefs =
      model.optimisticPrefs ?? loaded?.preferences ?? DEFAULT_NOTIFICATION_PREFERENCES
    const devices = loaded?.devices ?? []
    const mobileNative = isMobileHost()
    const startHourValue = String(Math.floor(prefs.quietHoursStartMinute / 60) * 60)
    const endHourValue = String(Math.floor(prefs.quietHoursEndMinute / 60) * 60)

    if (AsyncResult.isInitial(res) && model.optimisticPrefs === null) {
      return h.div
        .attrs({ "data-testid": "notifications-settings-loading" })
        .class("flex items-center justify-center py-10")
        .children(LoadingIndicator(h, { size: 16, label: "Loading notification settings" }))
    }

    return h.div
      .attrs({ "data-testid": "account-notifications-panel" })
      .class("flex flex-col gap-4")
      .children(
        model.error !== null
          ? Alert(h, { color: "danger", variant: "soft", description: model.error })
          : null,

        model.notice !== null
          ? Alert(h, { color: "success", variant: "soft", description: model.notice })
          : null,

        h.div.class("flex flex-col gap-2.5").children(
          Item(h, { variant: "outline" }).children(
            ItemMedia(h, { icon: "bell", size: 15 }),
            ItemContent(h, [
              ItemTitle(h, "Mobile push notifications"),
              ItemDescription(
                h,
                "Deliver coalesced APNs and FCM alerts when an agent needs approval, asks a question, finishes review-ready work, or fails."
              )
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: prefs.notificationsEnabled,
                ariaLabel: "Enable mobile push notifications",
                testId: "notif-master-switch",
                onCheckedChange: (value) =>
                  NotificationsSettingsPanelMessage.ToggledPref({
                    key: "notificationsEnabled",
                    value
                  })
              })
            ])
          ),

          Item(h, { variant: "outline" }).children(
            ItemMedia(h, { icon: "activity", size: 15 }),
            ItemContent(h, [
              ItemTitle(h, "iOS Live Activities"),
              ItemDescription(
                h,
                "Keep active threads and pending approvals visible on your iOS Lock Screen and Dynamic Island."
              )
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: prefs.liveActivitiesEnabled,
                ariaLabel: "Enable iOS Live Activities",
                testId: "notif-live-activity-switch",
                onCheckedChange: (value) =>
                  NotificationsSettingsPanelMessage.ToggledPref({
                    key: "liveActivitiesEnabled",
                    value
                  })
              })
            ])
          )
        ),

        h.div.class("flex flex-col gap-2").children(
          h.span.class("oa-text-12 font-medium text-secondary").children("Alert categories"),
          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Approvals"),
              ItemDescription(h, "Notify immediately when an agent is blocked on command or edit approval.")
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: prefs.notifyOnApproval,
                disabled: !prefs.notificationsEnabled,
                ariaLabel: "Notify on approvals",
                testId: "notif-approvals-switch",
                onCheckedChange: (value) =>
                  NotificationsSettingsPanelMessage.ToggledPref({
                    key: "notifyOnApproval",
                    value
                  })
              })
            ])
          ),
          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Questions & user input"),
              ItemDescription(h, "Notify when a thread moves to waiting on you for an answer.")
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: prefs.notifyOnQuestion,
                disabled: !prefs.notificationsEnabled,
                ariaLabel: "Notify on questions",
                testId: "notif-questions-switch",
                onCheckedChange: (value) =>
                  NotificationsSettingsPanelMessage.ToggledPref({
                    key: "notifyOnQuestion",
                    value
                  })
              })
            ])
          ),
          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Completions & review"),
              ItemDescription(h, "Notify when a run completes or a thread becomes ready for review.")
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: prefs.notifyOnCompletion,
                disabled: !prefs.notificationsEnabled,
                ariaLabel: "Notify on completions",
                testId: "notif-completions-switch",
                onCheckedChange: (value) =>
                  NotificationsSettingsPanelMessage.ToggledPref({
                    key: "notifyOnCompletion",
                    value
                  })
              })
            ])
          ),
          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Failures"),
              ItemDescription(h, "Notify when an agent turn fails so you can inspect and retry.")
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: prefs.notifyOnFailure,
                disabled: !prefs.notificationsEnabled,
                ariaLabel: "Notify on failures",
                testId: "notif-failures-switch",
                onCheckedChange: (value) =>
                  NotificationsSettingsPanelMessage.ToggledPref({
                    key: "notifyOnFailure",
                    value
                  })
              })
            ])
          )
        ),

        h.div.class("flex flex-col gap-2").children(
          h.span.class("oa-text-12 font-medium text-secondary").children("Quiet hours"),
          Item(h, { variant: "outline" }).children(
            ItemMedia(h, { icon: "clock", size: 15 }),
            ItemContent(h, [
              ItemTitle(h, "Suppress audible alerts during quiet hours"),
              ItemDescription(
                h,
                prefs.quietHoursEnabled
                  ? `Muted from ${formatMinuteOfDay(prefs.quietHoursStartMinute)} to ${formatMinuteOfDay(prefs.quietHoursEndMinute)}${prefs.timezone ? ` (${prefs.timezone})` : ""}. Live Activities continue updating silently.`
                  : "Silence push banners overnight while keeping Lock Screen Live Activities quietly up to date."
              ),
              prefs.quietHoursEnabled
                ? h.div
                    .attrs({ "data-testid": "notif-quiet-hours-controls" })
                    .class("mt-2.5 flex flex-wrap items-center gap-3")
                    .children(
                      h.div.class("flex items-center gap-1.5").children(
                        h.span.class("text-xs text-secondary").children("Start"),
                        Select(h, {
                          key: "quiet-hours-start",
                          props: {
                            value: startHourValue,
                            items: HOUR_OPTIONS,
                            size: "xs",
                            ariaLabel: "Quiet hours start time",
                            testId: "notif-quiet-start-select"
                          },
                          onEmit: {
                            Picked: ({ value }) =>
                              NotificationsSettingsPanelMessage.PickedQuietHoursStart({
                                minute: value
                              })
                          }
                        })
                      ),
                      h.div.class("flex items-center gap-1.5").children(
                        h.span.class("text-xs text-secondary").children("End"),
                        Select(h, {
                          key: "quiet-hours-end",
                          props: {
                            value: endHourValue,
                            items: HOUR_OPTIONS,
                            size: "xs",
                            ariaLabel: "Quiet hours end time",
                            testId: "notif-quiet-end-select"
                          },
                          onEmit: {
                            Picked: ({ value }) =>
                              NotificationsSettingsPanelMessage.PickedQuietHoursEnd({
                                minute: value
                              })
                          }
                        })
                      )
                    )
                : null
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: prefs.quietHoursEnabled,
                ariaLabel: "Enable quiet hours",
                testId: "notif-quiet-hours-switch",
                onCheckedChange: (value) =>
                  NotificationsSettingsPanelMessage.ToggledPref({
                    key: "quietHoursEnabled",
                    value
                  })
              })
            ])
          )
        ),

        h.div.class("flex flex-col gap-2").children(
          h.div.class("flex items-center justify-between gap-2").children(
            h.span.class("oa-text-12 font-medium text-secondary").children(
              `Registered mobile devices (${devices.length})`
            ),
            mobileNative
              ? Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  loading: model.syncingDevice,
                  disabled: model.syncingDevice,
                  attrs: { "data-testid": "notif-register-device-btn" },
                  onClick: NotificationsSettingsPanelMessage.ClickedSyncThisDevice(),
                  children: [Icon(h, { name: "bell", size: 12 }), h.span("Register this device")]
                })
              : null
          ),
          devices.length === 0
            ? Item(h, { variant: "muted" }).children(
                ItemContent(h, [
                  ItemTitle(h, "No mobile devices registered"),
                  ItemDescription(
                    h,
                    "Sign in to the OpenAgents iOS or Android app to register APNs/FCM tokens and iOS Live Activities for this account."
                  )
                ])
              )
            : h.div
                .attrs({ "data-testid": "notif-devices-list" })
                .class("flex flex-col gap-2")
                .children(
                  ...devices.map((dev) =>
                    Item(h, { variant: "outline" })
                      .key(`push-dev-${dev.deviceId}`)
                      .attrs({ "data-testid": `notif-device-${dev.deviceId}` })
                      .children(
                        ItemContent(h, [
                          ItemTitle(
                            h,
                            h.span.class("inline-flex flex-wrap items-center gap-2").children(
                              h.span(
                                dev.deviceName?.trim() ||
                                  (dev.platform === "ios" ? "iOS device" : "Android device")
                              ),
                              Badge(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "sm",
                                children: dev.platform === "ios" ? "iOS" : "Android"
                              }),
                              dev.hasPushToken
                                ? Badge(h, {
                                    color: "secondary",
                                    variant: "soft",
                                    size: "sm",
                                    children: dev.pushTokenSuffix
                                      ? `Push · …${dev.pushTokenSuffix}`
                                      : "Push ready"
                                  })
                                : null,
                              dev.hasLiveActivityUpdateToken || dev.hasLiveActivityPushToStartToken
                                ? Badge(h, {
                                    color: "secondary",
                                    variant: "soft",
                                    size: "sm",
                                    children: dev.hasLiveActivityUpdateToken
                                      ? "Live Activity active"
                                      : "Live Activity armed"
                                  })
                                : null
                            )
                          ),
                          ItemDescription(
                            h,
                            `${formatRelativeSeen(dev.lastSeenMs)}${dev.appVersion ? ` · v${dev.appVersion}` : ""}`
                          )
                        ]),
                        ItemActions(h, [
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "xs",
                            disabled: model.removingDeviceId === dev.deviceId,
                            loading: model.removingDeviceId === dev.deviceId,
                            attrs: { "data-testid": `notif-remove-device-${dev.deviceId}` },
                            onClick: NotificationsSettingsPanelMessage.ClickedRemoveDevice({
                              deviceId: dev.deviceId
                            }),
                            children: "Remove"
                          })
                        ])
                      )
                  )
                )
        )
      )
  }
})
