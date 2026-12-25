# Realtime Broadcasting

Coalesce's `Broadcast` subsystem (`broadcast.ts` in `@openagentsinc/coalesce/server`) delivers schema-validated WebSocket and Server-Sent Event (`SSE`) streams defined in `routes/channels.ts`, with hardened pre-upgrade middleware, memory-amplification defenses, and unified transport seams across local paired workstations (`Mode 1`) and OpenAgents Cloud (`Mode 2`).

## Channel Registration (`routes/channels.ts`)

Coalesce supports three typed channel topologies:
- **`channels.public(pattern, opts)`:** Read-only broadcast streams open to any connected client (zero client-supplied presence state).
- **`channels.private(pattern, authorize)`:** Authenticated per-tenant/per-resource streams (`accounts.{accountId}`, `runs.{runId}`).
- **`channels.presence(pattern, authorizeMember)`:** Authenticated rooms returning verified `{ id, info }` member metadata on join/leave.

```ts
import { Effect, Schema } from "effect"
import { Policy, type ChannelRegistry } from "@openagentsinc/coalesce/server"

export const BalanceUpdatedPayload = Schema.Struct({
  balanceFormatted: Schema.String
})

export const registerChannels = (channels: ChannelRegistry): void => {
  // Public system status feed
  channels.public("system.announcements", {
    events: {
      maintenance: Schema.Struct({ message: Schema.String })
    }
  })

  // Private tenant billing channel
  channels.private("accounts.{accountId}", {
    authorize: (ctx, params) =>
      Effect.gen(function* () {
        const actor = yield* ctx.auth.requireActor<{ readonly accountId: string }>()
        return actor.accountId === params["accountId"]
      }),
    events: {
      "balance.updated": BalanceUpdatedPayload
    }
  })

  // Presence workbench room
  channels.presence("workspaces.{workspaceId}", {
    authorizeMember: (ctx, params) =>
      Effect.gen(function* () {
        const actor = yield* ctx.auth.requireActor<{
          readonly id: string
          readonly handle: string
          readonly workspaceIds: ReadonlyArray<string>
        }>()
        if (!actor.workspaceIds.includes(params["workspaceId"] ?? "")) {
          return yield* Policy.denyEffect("Not a member of workspace.")
        }
        return {
          id: actor.id,
          info: { handle: actor.handle }
        }
      })
  })
}
```

## Pre-Upgrade Middleware & Untrusted `channel_data` Drop

Realtime endpoints are frequent targets for pre-auth connection exhaustion and JSON memory-amplification attacks. Coalesce enforces three mandatory transport guards:

1. **Pre-Upgrade Middleware Gate (`realtime` group):** `OriginGuard`, `TrustProxies`, IPv6 `/64` `RateLimit("realtime")`, and optional session/token authentication execute **before** completing `101 Switching Protocols` WebSocket upgrades or holding open SSE sockets. Rejected peers never allocate a socket state slot.
2. **Public Channel `channel_data` Drop:** On `channels.public(...)` subscriptions, any client-supplied `channel_data` field in a `subscribe` frame is **unconditionally discarded as raw bytes without JSON parsing** so unauthenticated clients cannot allocate server heap objects via oversized `channel_data` strings.
3. **Authorize-Before-Parse on Private & Presence Channels:** On `private` and `presence` channels, Coalesce runs the server-side `authorize` / `authorizeMember` callback **before** parsing any optional client metadata, and presence member `info` always comes from the server's `authorizeMember` return value—never trusting client-asserted `user_id` or `user_info`.

## Mode 1 (`PairedHost`) & Mode 2 (`OpenAgentsCloud`) Transport Seams

On mobile and desktop clients (`@openagentsinc/coalesce`), realtime streams open identically through `CoalesceHostPort` (`transport.openSse` / `transport.closeSse`) whether connected to:
- **Mode 1 (`PairedHost`):** Direct LAN, Tailscale, or `OA3E` v3 PQ (`X25519 + ML-KEM-768`) tunnel to the user's workstation `PsionicDaemonServer` (zero payloads traverse cloud servers).
- **Mode 2 (`OpenAgentsCloud`):** Encrypted HTTPS streams via `https://openagents.com/api/v1`.

See [Events](./events.md) for `afterCommit` broadcast triggers and [Native Host Bridge](./native-bridge.md) for `OA3E` replay-window fencing.
