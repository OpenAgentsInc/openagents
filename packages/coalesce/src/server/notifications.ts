/**
 * Multi-Channel Schema-Typed `Notifications` (`database`, `broadcast`, `mail`, `OA3E` E2EE `push`)
 * (`#15085`, `docs/notifications.md`).
 */
import * as crypto from "node:crypto"
import { Clock, Context, Effect, Layer, Option, Result, Schema } from "effect"
import { type InlineMailRequest, Mail } from "./mail.js"
import { Telemetry } from "./telemetry.js"

export type NotificationChannel = "database" | "broadcast" | "mail" | "push"

export class NotificationError extends Schema.TaggedError<NotificationError>()(
  "NotificationError",
  {
    code: Schema.Literals(["validation_failed", "delivery_failed"]),
    notification: Schema.String,
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface PushNotificationPayload {
  readonly title: string
  readonly body: string
  readonly category?: string | undefined
  readonly badge?: number | undefined
}

export interface SealedOa3ePushEnvelope {
  readonly schema: "oa.coalesce.oa3e-push.v3"
  readonly recipientId: string
  readonly notificationType: string
  readonly ivBase64Url: string
  readonly tagBase64Url: string
  readonly ciphertextBase64Url: string
}

export interface StoredDatabaseNotification {
  readonly id: string
  readonly notifiableType: string
  readonly notifiableId: string
  readonly type: string
  readonly dataJson: string
  readonly readAt: string | null
  readonly createdAt: string
}

export interface NotificationDefinition<
  Recipient = { readonly id: string },
  S extends Schema.Constraint = Schema.Constraint
> {
  readonly _kind: "CoalesceNotificationDefinition"
  readonly name: string
  readonly schema: S
  readonly via: (recipient: Recipient) => ReadonlyArray<NotificationChannel>
  readonly toDatabase?: ((payload: S["Type"], recipient: Recipient) => Readonly<Record<string, unknown>>) | undefined
  readonly toBroadcast?: ((payload: S["Type"], recipient: Recipient) => Readonly<Record<string, unknown>>) | undefined
  readonly toMail?: ((recipient: Recipient, payload: S["Type"]) => InlineMailRequest) | undefined
  readonly toPush?: ((payload: S["Type"], recipient: Recipient) => PushNotificationPayload) | undefined
}

export const Notification = {
  define: <
    Recipient extends { readonly id: string },
    Payload,
    S extends Schema.Constraint = Schema.Schema<Payload> & { readonly DecodingServices: never }
  >(options: {
    readonly name: string
    readonly schema: S & { readonly Type: Payload }
    readonly via: (recipient: Recipient) => ReadonlyArray<NotificationChannel>
    readonly toDatabase?: ((payload: Payload, recipient: Recipient) => Readonly<Record<string, unknown>>) | undefined
    readonly toBroadcast?: ((payload: Payload, recipient: Recipient) => Readonly<Record<string, unknown>>) | undefined
    readonly toMail?: ((recipient: Recipient, payload: Payload) => InlineMailRequest) | undefined
    readonly toPush?: ((payload: Payload, recipient: Recipient) => PushNotificationPayload) | undefined
  }): NotificationDefinition<Recipient, S> => ({
    _kind: "CoalesceNotificationDefinition",
    name: options.name,
    schema: options.schema,
    via: options.via,
    toDatabase: options.toDatabase as NotificationDefinition<Recipient, S>["toDatabase"],
    toBroadcast: options.toBroadcast as NotificationDefinition<Recipient, S>["toBroadcast"],
    toMail: options.toMail as NotificationDefinition<Recipient, S>["toMail"],
    toPush: options.toPush as NotificationDefinition<Recipient, S>["toPush"]
  })
} as const

function sealOa3ePushPayload(
  secretKeyMaterial: string,
  recipientId: string,
  notificationType: string,
  payload: PushNotificationPayload
): SealedOa3ePushEnvelope {
  const derivedKey = Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(secretKeyMaterial, "utf8"),
      Buffer.from("oa3e-push-salt-v3", "utf8"),
      Buffer.from(`oa3e-push:${recipientId}`, "utf8"),
      32
    )
  )
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv("aes-256-gcm", derivedKey, iv)
  cipher.setAAD(Buffer.from(`${recipientId}:${notificationType}`, "utf8"))
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8")
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    schema: "oa.coalesce.oa3e-push.v3",
    recipientId,
    notificationType,
    ivBase64Url: iv.toString("base64url"),
    tagBase64Url: tag.toString("base64url"),
    ciphertextBase64Url: enc.toString("base64url")
  }
}

export interface NotificationsApi {
  readonly send: <Recipient extends { readonly id: string }, S extends Schema.Constraint>(
    recipient: Recipient & { readonly notifiableType?: string | undefined },
    notification: NotificationDefinition<Recipient, S>,
    payload: S["Type"]
  ) => Effect.Effect<
    {
      readonly id: string
      readonly channels: ReadonlyArray<NotificationChannel>
    },
    NotificationError,
    S["DecodingServices"]
  >
  readonly unreadFor: (
    notifiableType: string,
    notifiableId: string,
    options?: { readonly limit?: number | undefined }
  ) => Effect.Effect<ReadonlyArray<StoredDatabaseNotification>>
  readonly markAsRead: (
    notifiableType: string,
    notifiableId: string,
    notificationId: string
  ) => Effect.Effect<boolean>
  readonly pushOutbox: Effect.Effect<ReadonlyArray<SealedOa3ePushEnvelope>>
  readonly broadcastOutbox: Effect.Effect<
    ReadonlyArray<{
      readonly channel: string
      readonly event: string
      readonly data: Readonly<Record<string, unknown>>
    }>
  >
}

export class Notifications extends Context.Service<Notifications, NotificationsApi>()(
  "@openagentsinc/coalesce/server/Notifications"
) {
  static readonly layer = (options?: {
    readonly appKey?: string | undefined
    readonly onBroadcast?:
      | ((
          channel: string,
          event: string,
          data: Readonly<Record<string, unknown>>
        ) => Effect.Effect<void>)
      | undefined
  }): Layer.Layer<Notifications> => {
    const dbRows: Array<StoredDatabaseNotification> = []
    const pushOut: Array<SealedOa3ePushEnvelope> = []
    const broadcastOut: Array<{
      readonly channel: string
      readonly event: string
      readonly data: Readonly<Record<string, unknown>>
    }> = []
    const appKey = options?.appKey ?? "coalesce-default-oa3e-push-key-32bytes"

    return Layer.succeed(
      Notifications,
      Notifications.of({
        send: Effect.fn("Notifications.send")(function* <
          Recipient extends { readonly id: string },
          S extends Schema.Constraint
        >(
          recipient: Recipient & { readonly notifiableType?: string | undefined },
          notification: NotificationDefinition<Recipient, S>,
          payload: S["Type"]
        ) {
          const decoded = yield* Effect.result(
            Schema.decodeEffect(notification.schema)(payload as S["Encoded"])
          )
          if (Result.isFailure(decoded)) {
            return yield* new NotificationError({
              code: "validation_failed",
              notification: notification.name,
              message: `Notification "${notification.name}" payload failed schema validation.`,
              cause: decoded.failure
            })
          }
          const validPayload = decoded.success
          const channels = notification.via(recipient)
          const id = `ntf_${crypto.randomUUID()}`
          const nowMs = yield* Clock.currentTimeMillis
          const nowIso = new Date(nowMs).toISOString()
          const notifiableType = recipient.notifiableType ?? "User"

          for (const ch of channels) {
            if (ch === "database") {
              const dbPayload = notification.toDatabase
                ? notification.toDatabase(validPayload, recipient)
                : (validPayload as Readonly<Record<string, unknown>>)
              dbRows.push({
                id,
                notifiableType,
                notifiableId: recipient.id,
                type: notification.name,
                dataJson: JSON.stringify(dbPayload),
                readAt: null,
                createdAt: nowIso
              })
            } else if (ch === "broadcast" && notification.toBroadcast) {
              const channelName = `users.${recipient.id}.notifications`
              const bcastData = notification.toBroadcast(validPayload, recipient)
              broadcastOut.push({
                channel: channelName,
                event: notification.name,
                data: bcastData
              })
              if (options?.onBroadcast) {
                yield* options.onBroadcast(channelName, notification.name, bcastData)
              }
            } else if (ch === "mail" && notification.toMail) {
              const mailOpt = yield* Effect.serviceOption(Mail)
              if (Option.isSome(mailOpt)) {
                const mailReq = notification.toMail(recipient, validPayload)
                const sendRes = yield* Effect.result(
                  mailOpt.value.queue({
                    ...mailReq,
                    mailable: mailReq.mailable ?? notification.name
                  })
                )
                if (Result.isFailure(sendRes)) {
                  return yield* new NotificationError({
                    code: "delivery_failed",
                    notification: notification.name,
                    message: "Notification mail delivery failed.",
                    cause: sendRes.failure
                  })
                }
              }
            } else if (ch === "push" && notification.toPush) {
              const pushPayload = notification.toPush(validPayload, recipient)
              const sealed = sealOa3ePushPayload(
                appKey,
                recipient.id,
                notification.name,
                pushPayload
              )
              pushOut.push(sealed)
            }
          }

          const telOpt = yield* Effect.serviceOption(Telemetry)
          if (Option.isSome(telOpt)) {
            // Strictly export ONLY notification `event` and `channels` transport names — NEVER PII/phone/OTP!
            yield* telOpt.value.emit({
              event: "notification.sent",
              channels: channels.join(",")
            })
          }

          return { id, channels }
        }),

        unreadFor: (notifiableType, notifiableId, queryOpts) =>
          Effect.sync(() => {
            const limit = Math.max(1, queryOpts?.limit ?? 50)
            const matched: Array<StoredDatabaseNotification> = []
            for (let i = dbRows.length - 1; i >= 0 && matched.length < limit; i--) {
              const r = dbRows[i]
              if (
                r &&
                r.notifiableType === notifiableType &&
                r.notifiableId === notifiableId &&
                r.readAt === null
              ) {
                matched.push(r)
              }
            }
            return matched
          }),

        markAsRead: Effect.fn("Notifications.markAsRead")(function* (
          notifiableType,
          notifiableId,
          notificationId
        ) {
          const nowMs = yield* Clock.currentTimeMillis
          const readIso = new Date(nowMs).toISOString()
          let updated = false
          for (let i = 0; i < dbRows.length; i++) {
            const row = dbRows[i]
            if (
              row &&
              row.id === notificationId &&
              row.notifiableType === notifiableType &&
              row.notifiableId === notifiableId &&
              row.readAt === null
            ) {
              dbRows[i] = { ...row, readAt: readIso }
              updated = true
            }
          }
          return updated
        }),

        pushOutbox: Effect.sync(() => pushOut.slice()),
        broadcastOutbox: Effect.sync(() => broadcastOut.slice())
      })
    )
  }
}
