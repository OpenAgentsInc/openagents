import { Command, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  MobilePushSettingsResult,
  normalizeNotificationPreferences,
  NotificationPreferencesPatch
} from "@openagentsinc/shared/mobile-notifications.ts"
import { MobilePushSettingsTag } from "../queries/MobilePushQueries.ts"
import {
  getInitialMobileMeta,
  isMobileHost,
  requestMobilePushRegistration,
  syncMobilePushRegistrationToServer
} from "../services/MobileBridge.ts"

export const MobilePushMutationAck = UiSchema.TaggedEnum({
  Saved: { settings: MobilePushSettingsResult },
  Failed: { message: Schema.String }
})
export type MobilePushMutationAck = typeof MobilePushMutationAck.Type

export const MobilePushDeviceRemoveAck = UiSchema.TaggedEnum({
  Removed: { deviceId: Schema.String },
  Failed: { message: Schema.String }
})
export type MobilePushDeviceRemoveAck = typeof MobilePushDeviceRemoveAck.Type

const extractError = async (res: Response, fallback: string): Promise<string> => {
  try {
    const json = (await res.json()) as { error?: unknown; message?: unknown }
    if (typeof json.error === "string" && json.error.trim().length > 0) return json.error.trim()
    if (typeof json.message === "string" && json.message.trim().length > 0) {
      return json.message.trim()
    }
  } catch {
    // ignore
  }
  return `${fallback} (HTTP ${res.status})`
}

export class UpdateNotificationPreferencesCommand extends Command.Service<UpdateNotificationPreferencesCommand>()(
  "openagents/UpdateNotificationPreferences",
  {
    args: {
      deviceId: Schema.optional(Schema.String),
      preferences: NotificationPreferencesPatch
    },
    success: MobilePushMutationAck,
    mode: "switch",
    invalidates: () => [MobilePushSettingsTag]
  }
) {
  static readonly runHttp = (args: {
    readonly deviceId?: string | undefined
    readonly preferences: NotificationPreferencesPatch
  }): Effect.Effect<MobilePushMutationAck> =>
    Effect.promise(async (): Promise<MobilePushMutationAck> => {
      try {
        const res = await fetch("/api/mobile/push/preferences", {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          credentials: "same-origin",
          body: JSON.stringify({
            ...(args.deviceId ? { deviceId: args.deviceId } : {}),
            preferences: args.preferences
          })
        })
        if (!res.ok) {
          return MobilePushMutationAck.Failed({
            message: await extractError(res, "Could not save notification preferences")
          })
        }
        const data = (await res.json()) as Partial<MobilePushSettingsResult>
        return MobilePushMutationAck.Saved({
          settings: {
            preferences: normalizeNotificationPreferences(
              DEFAULT_NOTIFICATION_PREFERENCES,
              data.preferences
            ),
            devices: Array.isArray(data.devices) ? [...data.devices] : [],
            updatedAtMs: typeof data.updatedAtMs === "number" ? data.updatedAtMs : Date.now()
          }
        })
      } catch (err) {
        return MobilePushMutationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) =>
    UpdateNotificationPreferencesCommand.runHttp(args)
  )
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(
      MobilePushMutationAck.Saved({
        settings: {
          preferences: DEFAULT_NOTIFICATION_PREFERENCES,
          devices: [],
          updatedAtMs: 0
        }
      })
    )
  )
}

export class UnregisterPushDeviceCommand extends Command.Service<UnregisterPushDeviceCommand>()(
  "openagents/UnregisterPushDevice",
  {
    args: {
      deviceId: Schema.String
    },
    success: MobilePushDeviceRemoveAck,
    mode: "queue",
    invalidates: () => [MobilePushSettingsTag]
  }
) {
  static readonly runHttp = ({
    deviceId
  }: {
    readonly deviceId: string
  }): Effect.Effect<MobilePushDeviceRemoveAck> =>
    Effect.promise(async (): Promise<MobilePushDeviceRemoveAck> => {
      try {
        const res = await fetch(
          `/api/mobile/push/devices/${encodeURIComponent(deviceId.trim())}`,
          {
            method: "DELETE",
            headers: { accept: "application/json" },
            credentials: "same-origin"
          }
        )
        if (!res.ok) {
          return MobilePushDeviceRemoveAck.Failed({
            message: await extractError(res, "Could not remove device")
          })
        }
        return MobilePushDeviceRemoveAck.Removed({ deviceId })
      } catch (err) {
        return MobilePushDeviceRemoveAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })

  static readonly layerBrowser = this.toLayer((args) =>
    UnregisterPushDeviceCommand.runHttp(args)
  )
  static readonly layerNoop = this.toLayer(({ deviceId }) =>
    Effect.succeed(MobilePushDeviceRemoveAck.Removed({ deviceId }))
  )
}

export class SyncMobilePushDeviceCommand extends Command.Service<SyncMobilePushDeviceCommand>()(
  "openagents/SyncMobilePushDevice",
  {
    args: {},
    success: MobilePushMutationAck,
    mode: "switch",
    invalidates: () => [MobilePushSettingsTag]
  }
) {
  static readonly runHttp = (): Effect.Effect<MobilePushMutationAck> =>
    Effect.promise(async (): Promise<MobilePushMutationAck> => {
      if (!isMobileHost()) {
        return MobilePushMutationAck.Failed({
          message: "Open OpenAgents on iOS or Android to register device push tokens."
        })
      }
      const tokens = await requestMobilePushRegistration({ requestPermission: true })
      if (!tokens) {
        return MobilePushMutationAck.Failed({
          message: "Could not obtain native push tokens from this device."
        })
      }
      const meta = getInitialMobileMeta()
      const registered = await syncMobilePushRegistrationToServer({
        deviceId: tokens.deviceId,
        platform: tokens.platform ?? meta?.os ?? "ios",
        ...(tokens.deviceName !== undefined ? { deviceName: tokens.deviceName } : {}),
        ...(tokens.appVersion !== undefined ? { appVersion: tokens.appVersion } : {}),
        ...(tokens.bundleId !== undefined ? { bundleId: tokens.bundleId } : {}),
        ...(tokens.apsEnvironment !== undefined
          ? { apsEnvironment: tokens.apsEnvironment }
          : {}),
        ...(tokens.pushToken !== undefined ? { pushToken: tokens.pushToken } : {}),
        ...(tokens.liveActivityPushToStartToken !== undefined
          ? { liveActivityPushToStartToken: tokens.liveActivityPushToStartToken }
          : {}),
        ...(tokens.liveActivityUpdateToken !== undefined
          ? { liveActivityUpdateToken: tokens.liveActivityUpdateToken }
          : {}),
        ...(tokens.liveActivityId !== undefined ? { liveActivityId: tokens.liveActivityId } : {})
      })
      if (!registered) {
        return MobilePushMutationAck.Failed({
          message: "Failed to register push tokens with the server."
        })
      }
      const res = await fetch("/api/mobile/push/devices", {
        method: "GET",
        headers: { accept: "application/json" },
        credentials: "same-origin"
      }).catch(() => null)
      if (res && res.ok) {
        const data = (await res.json()) as Partial<MobilePushSettingsResult>
        return MobilePushMutationAck.Saved({
          settings: {
            preferences: normalizeNotificationPreferences(
              DEFAULT_NOTIFICATION_PREFERENCES,
              data.preferences
            ),
            devices: Array.isArray(data.devices) ? [...data.devices] : [registered],
            updatedAtMs: typeof data.updatedAtMs === "number" ? data.updatedAtMs : Date.now()
          }
        })
      }
      return MobilePushMutationAck.Saved({
        settings: {
          preferences: registered.preferences,
          devices: [registered],
          updatedAtMs: registered.updatedMs
        }
      })
    })

  static readonly layerBrowser = this.toLayer(() => SyncMobilePushDeviceCommand.runHttp())
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(
      MobilePushMutationAck.Saved({
        settings: {
          preferences: DEFAULT_NOTIFICATION_PREFERENCES,
          devices: [],
          updatedAtMs: 0
        }
      })
    )
  )
}

export const MobilePushCommandsBrowser = Layer.mergeAll(
  UpdateNotificationPreferencesCommand.layerBrowser,
  UnregisterPushDeviceCommand.layerBrowser,
  SyncMobilePushDeviceCommand.layerBrowser
)

export const MobilePushCommandsNoop = Layer.mergeAll(
  UpdateNotificationPreferencesCommand.layerNoop,
  UnregisterPushDeviceCommand.layerNoop,
  SyncMobilePushDeviceCommand.layerNoop
)
