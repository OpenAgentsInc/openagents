# Notifications

Effuse's `Notifications` service (`notifications.ts` in `@openagentsinc/effuse/server`) delivers schema-typed user and workspace alerts across **`database`**, **`mail`**, **`broadcast`**, and **`webhook` / `push`** channels from a single definition.

## Delivery Channels

| Channel | Destination | Security & Runtime Characteristics |
| --- | --- | --- |
| `database` | `notifications` SQL table (`id`, `notifiable_type`, `notifiable_id`, `type`, `data_json`, `read_at`, `created_at`) | Queryable in-app inbox with atomic mark-as-read |
| `broadcast` | Private channel `users.{userId}.notifications` | Instant live badge update via `Broadcast` |
| `mail` | Configured `Mail` transport (`Mailable` or inline message) | Queued after SQL commit |
| `push` | Registered push/webhook adapter (`HMAC-SHA256` signed envelope) | Retried with exponential backoff on worker pool |

## Defining a Multi-Channel Notification (`Notification.define`)

```ts
import { Schema } from "effect"
import { Notification } from "@openagentsinc/effuse/server"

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
    text: `Your USD credit balance is ${payload.remainingFormatted}.`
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
import { Notifications } from "@openagentsinc/effuse/server"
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

## Testing with `NotificationTestLayer`

Provide `NotificationTestLayer` from `@openagentsinc/effuse/testing` in Vitest suites to capture dispatched notifications and assert target recipients and channels in memory without sending emails or socket broadcasts.

See [Mail](./mail.md) and [Realtime Broadcasting](./broadcasting.md) for configuring companion delivery drivers.
