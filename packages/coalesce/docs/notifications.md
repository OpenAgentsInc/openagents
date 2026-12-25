# Notifications

Coalesce's `Notifications` service (`notifications.ts` in `@openagentsinc/coalesce/server`) delivers schema-typed user and workspace alerts across **`database`**, **`mail`**, **`broadcast`**, and **end-to-end encrypted (`OA3E`) mobile push** (`APNs` / `FCM`) from a single definition.

## Delivery Channels

| Channel | Destination | Security & Runtime Characteristics |
| --- | --- | --- |
| `database` | `notifications` SQL table (`id`, `notifiable_type`, `notifiable_id`, `type`, `data_json`, `read_at`, `created_at`) | Queryable in-app inbox with atomic mark-as-read |
| `broadcast` | Private channel `users.{userId}.notifications` | Instant live badge update via `Broadcast` |
| `mail` | Configured `Mail` transport (`Mailable` or inline message) | Queued after SQL commit |
| `push` | iOS APNs + Android FCM via `OA3E` v3 PQ ciphertext envelope | Decrypted on-device inside iOS `NotificationServiceExtension` (`24 MB` cap, pure CPU C11 `libcoalesce_core.a` with `0` Metal symbols) |

## Defining a Multi-Channel Notification (`Notification.define`)

```ts
import { Schema } from "effect"
import { Notification } from "@openagentsinc/coalesce/server"

export interface NotifiableUser {
  readonly id: string
  readonly email: string
  readonly pushEnabled: boolean
}

export const LowCreditBalanceNotification = Notification.define<
  NotifiableUser,
  { readonly remainingFormatted: string; readonly thresholdFormatted: string }
>({
  name: "billing.low-credit-balance",
  schema: Schema.Struct({
    remainingFormatted: Schema.String,
    thresholdFormatted: Schema.String
  }),
  via: (user) =>
    user.pushEnabled
      ? ["database", "broadcast", "mail", "push"]
      : ["database", "broadcast", "mail"],
  toDatabase: (payload) => ({
    remainingFormatted: payload.remainingFormatted,
    thresholdFormatted: payload.thresholdFormatted
  }),
  toBroadcast: (payload) => ({
    title: "Low credit balance",
    body: `${payload.remainingFormatted} remaining (threshold ${payload.thresholdFormatted}).`
  }),
  toMail: (user, payload) => ({
    to: user.email,
    subject: `Credit balance below ${payload.thresholdFormatted}`,
    text: `Your OpenAgents USD credit balance is ${payload.remainingFormatted}.`
  }),
  toPush: (payload) => ({
    title: "Low credit balance",
    body: `${payload.remainingFormatted} remaining.`,
    category: "BILLING_ALERT"
  })
})
```

## Dispatching & Querying Unread Notifications

```ts
import { Effect } from "effect"
import { Notifications } from "@openagentsinc/coalesce/server"
import {
  LowCreditBalanceNotification,
  type NotifiableUser
} from "../notifications/LowCreditBalanceNotification.js"

export const notifyLowBalance = (user: NotifiableUser) =>
  Effect.gen(function* () {
    const notifications = yield* Notifications
    yield* notifications.send(user, LowCreditBalanceNotification, {
      remainingFormatted: "$4.20",
      thresholdFormatted: "$10.00"
    })
  })

export const markInboxRead = (userId: string, notificationId: string) =>
  Effect.gen(function* () {
    const notifications = yield* Notifications
    const unreadBefore = yield* notifications.unreadFor("User", userId, { limit: 20 })
    yield* notifications.markAsRead("User", userId, notificationId)
    return { unreadCountBefore: unreadBefore.length }
  })
```

## Pure-C11 `24 MB` iOS `NotificationServiceExtension` Safety

Apple enforces a strict `24 MB` memory ceiling and forbids background GPU submission inside iOS `NotificationServiceExtension` (`NSE`) targets. Coalesce's E2EE `push` channel encrypts notification payloads with `OA3E` (`X25519 + ML-KEM-768`) so the relay never sees plaintext, and the mobile `NSE` links **only** pure CPU C11 `libcoalesce_core.a` (`<= 256 KiB` verified call-DAG stack via `coax deps --stack --release`, `0` heap allocations, `0` Metal symbols) to decrypt and badge alerts reliably.

See [Mail](./mail.md) and [Realtime Broadcasting](./broadcasting.md) for configuring companion delivery drivers.
