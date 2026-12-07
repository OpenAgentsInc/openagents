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
  Button,
  LoadingIndicator,
  Select,
  Switch
} from "@openagentsinc/ui/primitives"
import {
  SettingsAdvanced,
  SettingsNote,
  SettingsRow,
  SettingsSection,
  toggleSettingsAdvanced
} from "@openagentsinc/ui/workbench"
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
  notice: Schema.NullOr(Schema.String),
  advancedOpen: Schema.Array(Schema.String)
})

const NotificationsSettingsPanelMessage = UiSchema.TaggedEnum({
  ToggledPref: { key: NotificationToggleKey, value: Schema.Boolean },
  PickedQuietHoursStart: { minute: Schema.String },
  PickedQuietHoursEnd: { minute: Schema.String },
  ClickedSyncThisDevice: {},
  ClickedRemoveDevice: { deviceId: Schema.String },
  SettledUpdate: { result: MobilePushMutationAck },
  SettledRemoveDevice: { result: MobilePushDeviceRemoveAck },
  ToggledAdvanced: { id: Schema.String, open: Schema.Boolean }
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
  if (deltaMin < 1) return "Now"
  if (deltaMin < 60) return `${deltaMin}m ago`
  const deltaHours = Math.round(deltaMin / 60)
  if (deltaHours < 24) return `${deltaHours}h ago`
  const deltaDays = Math.round(deltaHours / 24)
  return `${deltaDays}d ago`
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
    notice: null,
    advancedOpen: []
  }),
  update: {
    ToggledAdvanced: ($, { id, open }) =>
      $.evolve({ advancedOpen: toggleSettingsAdvanced($.model.advancedOpen, id, open) }),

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
            notice: "Saved."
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
            notice: "Device removed."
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

    const toggle = (key: NotificationToggleKey) => (value: boolean) =>
      NotificationsSettingsPanelMessage.ToggledPref({ key, value })
    const alertsOff = !prefs.notificationsEnabled
    const quietTimes = h.span
      .class("oa-settings-value")
      .attrs({ "data-testid": "notif-quiet-hours-controls", "data-tight": "" })
      .children(
        Select(h, {
          key: "quiet-hours-start",
          props: {
            value: startHourValue,
            items: HOUR_OPTIONS,
            size: "xs",
            variant: "ghost",
            ariaLabel: "Quiet hours start",
            testId: "notif-quiet-start-select"
          },
          onEmit: {
            Picked: ({ value }) =>
              NotificationsSettingsPanelMessage.PickedQuietHoursStart({ minute: value })
          }
        }),
        h.span.attrs({ "aria-hidden": "true" }).children("–"),
        Select(h, {
          key: "quiet-hours-end",
          props: {
            value: endHourValue,
            items: HOUR_OPTIONS,
            size: "xs",
            variant: "ghost",
            ariaLabel: "Quiet hours end",
            testId: "notif-quiet-end-select"
          },
          onEmit: {
            Picked: ({ value }) =>
              NotificationsSettingsPanelMessage.PickedQuietHoursEnd({ minute: value })
          }
        })
      )

    const deviceName = (dev: (typeof devices)[number]) =>
      dev.deviceName?.trim() || (dev.platform === "ios" ? "iPhone" : "Android phone")
    const deviceHint = (dev: (typeof devices)[number]) => {
      const app = `${dev.platform === "ios" ? "iOS" : "Android"} app${dev.appVersion ? ` ${dev.appVersion}` : ""}`
      const push = dev.hasPushToken ? "push ready" : "no push yet"
      const live = dev.hasLiveActivityUpdateToken
        ? ", Live Activity active"
        : dev.hasLiveActivityPushToStartToken
        ? ", Live Activity armed"
        : ""
      return `${app}, ${push}${live}.`
    }

    return h.div
      .attrs({ "data-testid": "account-notifications-panel" })
      .class("oa-settings-shell-section")
      .children(
        SettingsSection(h, {
          title: "Notifications",
          hideTitle: true,
          rows: [
            SettingsRow(h, {
              key: "notif-row-push",
              icon: "bell",
              label: "Push",
              hint: {
                id: "notif-hint-push",
                sentence: "Alerts your phone when an agent needs you or finishes."
              },
              control: Switch(h, {
                checked: prefs.notificationsEnabled,
                ariaLabel: "Push notifications",
                testId: "notif-master-switch",
                onCheckedChange: toggle("notificationsEnabled")
              })
            }),
            SettingsRow(h, {
              key: "notif-row-live",
              icon: "activity",
              label: "Live Activities",
              hint: {
                id: "notif-hint-live",
                sentence: "Shows active threads on your iPhone Lock Screen."
              },
              control: Switch(h, {
                checked: prefs.liveActivitiesEnabled,
                ariaLabel: "Live Activities",
                testId: "notif-live-activity-switch",
                onCheckedChange: toggle("liveActivitiesEnabled")
              })
            }),
            SettingsRow(h, {
              key: "notif-row-approvals",
              icon: "shield",
              label: "Approvals",
              disabled: alertsOff,
              hint: { id: "notif-hint-approvals", sentence: "When an agent waits for your approval." },
              control: Switch(h, {
                checked: prefs.notifyOnApproval,
                disabled: alertsOff,
                ariaLabel: "Approvals",
                testId: "notif-approvals-switch",
                onCheckedChange: toggle("notifyOnApproval")
              })
            }),
            SettingsRow(h, {
              key: "notif-row-questions",
              icon: "message-square",
              label: "Questions",
              disabled: alertsOff,
              hint: { id: "notif-hint-questions", sentence: "When a thread waits for your answer." },
              control: Switch(h, {
                checked: prefs.notifyOnQuestion,
                disabled: alertsOff,
                ariaLabel: "Questions",
                testId: "notif-questions-switch",
                onCheckedChange: toggle("notifyOnQuestion")
              })
            }),
            SettingsRow(h, {
              key: "notif-row-completions",
              icon: "check-circle",
              label: "Completions",
              disabled: alertsOff,
              hint: {
                id: "notif-hint-completions",
                sentence: "When a run finishes or is ready for review."
              },
              control: Switch(h, {
                checked: prefs.notifyOnCompletion,
                disabled: alertsOff,
                ariaLabel: "Completions",
                testId: "notif-completions-switch",
                onCheckedChange: toggle("notifyOnCompletion")
              })
            }),
            SettingsRow(h, {
              key: "notif-row-failures",
              icon: "alert-circle",
              label: "Failures",
              disabled: alertsOff,
              hint: { id: "notif-hint-failures", sentence: "When an agent turn fails." },
              control: Switch(h, {
                checked: prefs.notifyOnFailure,
                disabled: alertsOff,
                ariaLabel: "Failures",
                testId: "notif-failures-switch",
                onCheckedChange: toggle("notifyOnFailure")
              })
            }),
            SettingsRow(h, {
              key: "notif-row-quiet",
              icon: "clock",
              label: "Quiet hours",
              hint: {
                id: "notif-hint-quiet",
                sentence: prefs.quietHoursEnabled && prefs.timezone
                  ? `Silences alerts in ${prefs.timezone}; Live Activities still update.`
                  : "Silences alerts overnight; Live Activities still update."
              },
              control: h.span.class("oa-settings-value").children(
                prefs.quietHoursEnabled ? quietTimes : null,
                Switch(h, {
                  checked: prefs.quietHoursEnabled,
                  ariaLabel: "Quiet hours",
                  testId: "notif-quiet-hours-switch",
                  onCheckedChange: toggle("quietHoursEnabled")
                })
              )
            })
          ],
          after: [
            model.error !== null
              ? SettingsNote(h, { text: model.error, tone: "alert", testId: "notif-error" })
              : model.notice !== null
              ? SettingsNote(h, { text: model.notice, testId: "notif-notice" })
              : null
          ]
        }),
        SettingsSection(h, {
          title: "Devices",
          testId: "notif-devices-list",
          rows: [
            ...(devices.length === 0
              ? [
                SettingsRow(h, {
                  key: "notif-row-no-devices",
                  ring: { size: 12 },
                  label: "No devices",
                  testId: "notif-devices-empty",
                  hint: {
                    id: "notif-hint-no-devices",
                    sentence: "Log in on the OpenAgents phone app to add one."
                  }
                })
              ]
              : devices.map((dev) =>
                SettingsRow(h, {
                  key: `push-dev-${dev.deviceId}`,
                  ring: dev.hasPushToken ? { state: "semantic", tone: "ok", size: 12 } : { size: 12 },
                  pair: { primary: deviceName(dev), muted: formatRelativeSeen(dev.lastSeenMs) },
                  testId: `notif-device-${dev.deviceId}`,
                  attrs: { "data-platform": dev.platform },
                  hint: {
                    id: `notif-hint-device-${dev.deviceId}`,
                    name: "Device",
                    icon: "smartphone",
                    sentence: deviceHint(dev)
                  },
                  control: Button(h, {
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
                })
              )),
            mobileNative
              ? SettingsRow(h, {
                key: "notif-row-this-device",
                icon: "smartphone",
                label: "This device",
                hint: { id: "notif-hint-this-device", sentence: "Sends alerts to this phone." },
                control: Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  loading: model.syncingDevice,
                  disabled: model.syncingDevice,
                  attrs: { "data-testid": "notif-register-device-btn" },
                  onClick: NotificationsSettingsPanelMessage.ClickedSyncThisDevice(),
                  children: "Register"
                })
              })
              : null
          ],
          after: devices.some((dev) => dev.pushTokenSuffix)
            ? [
              SettingsAdvanced(h, {
                id: "notif-devices",
                openIds: model.advancedOpen,
                onToggle: (id, open) => NotificationsSettingsPanelMessage.ToggledAdvanced({ id, open }),
                rows: devices
                  .filter((dev) => dev.pushTokenSuffix)
                  .map((dev) =>
                    SettingsRow(h, {
                      key: `push-token-${dev.deviceId}`,
                      pair: { primary: deviceName(dev), muted: `Push token …${(dev.pushTokenSuffix ?? "").replace(/^…+/, "")}` },
                      testId: `notif-device-token-${dev.deviceId}`
                    })
                  )
              })
            ]
            : []
        })
      )
  }
})
