# Realtime Broadcasting

Effuse's `Broadcast` subsystem (`broadcast.ts` in `@openagentsinc/effuse/server`) delivers schema-validated WebSocket and Server-Sent Event (`SSE`) streams defined in `src/routes/channels.ts`, with hardened pre-upgrade middleware and memory-amplification defenses.

## Channel Registration (`src/routes/channels.ts`)

Effuse supports three typed channel topologies:
- **`channels.public(pattern)`:** Read-only broadcast streams open to any connected client (zero client-supplied presence state).
- **`channels.private(pattern, authorize)`:** Authenticated per-tenant or per-resource streams (`accounts.{accountId}`, `workspaces.{workspaceId}`).
- **`channels.presence(pattern, authorizeMember)`:** Authenticated rooms returning server-verified member metadata on join/leave.

```ts
import { Effect } from "effect"
import type { EffuseAppChannelSurface } from "@openagentsinc/effuse/server"

export function registerChannels(channels: EffuseAppChannelSurface): void {
  // Public feed channel
  channels.public("chirps.public")

  // Private tenant workspace channel
  channels.private("workspaces.{workspaceId}", (ctx, params) =>
    Effect.succeed(
      ctx.user !== null &&
        Array.isArray(ctx.user.workspaceIds) &&
        ctx.user.workspaceIds.includes(params["workspaceId"] ?? "")
    )
  )

  // Presence room channel
  channels.presence("chirps.room.{roomId}", (ctx) =>
    Effect.succeed(
      ctx.user !== null
        ? { id: ctx.user.id, handle: ctx.user.handle ?? "@member" }
        : null
    )
  )
}
```

## Pre-Upgrade Middleware & Untrusted `channel_data` Drop

Realtime endpoints are frequent targets for pre-auth connection exhaustion and JSON memory-amplification attacks. Effuse enforces three mandatory transport guards:

1. **Pre-Upgrade Middleware Gate (`realtime` group):** `originGuard`, `trustProxies`, IPv6 `/64` `throttle:realtime`, and optional session/token authentication execute **before** completing `101 Switching Protocols` WebSocket upgrades or holding open SSE sockets. Rejected peers never allocate a socket state slot.
2. **Public Channel `channel_data` Drop:** On `channels.public(...)` subscriptions, any client-supplied `channel_data` field in a `subscribe` frame is **unconditionally discarded as raw bytes without JSON parsing** so unauthenticated clients cannot allocate server heap objects via oversized `channel_data` strings.
3. **Authorize-Before-Parse on Private & Presence Channels:** On `private` and `presence` channels, Effuse runs the server-side `authorize` callback **before** parsing any optional client metadata, and presence member identity always comes from the server's callback return value—never trusting client-asserted `user_id` or `user_info`.

## Publishing Broadcast Events & Testing

```ts
import { Effect } from "effect"
import { Broadcast } from "@openagentsinc/effuse/server"

export const announceNewChirp = (chirpId: string, authorHandle: string, body: string) =>
  Effect.gen(function* () {
    const broadcast = yield* Broadcast
    yield* broadcast.toPublic("chirps.public", "chirp.created", {
      id: chirpId,
      authorHandle,
      body
    })
  })
```

In tests, provide `BroadcastTestLayer` from `@openagentsinc/effuse/testing` to capture and assert published channel messages in memory without opening network sockets.

See [Events](./events.md) for `afterCommit` broadcast triggers and [Rate Limiting](./rate-limiting.md) for configuring `throttle:realtime`.
