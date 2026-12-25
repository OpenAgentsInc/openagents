import type { ChannelRegistry } from "@openagentsinc/coalesce/server"
import { Effect } from "effect"

export function registerChannels(channels: ChannelRegistry): void {
  channels.public("chirps.public")

  channels.private("workspaces.{workspaceId}", (ctx, params) =>
    Effect.succeed(
      ctx.user !== null && ctx.user.workspaceIds.includes(params["workspaceId"] ?? "")
    )
  )

  channels.presence("chirps.room.{roomId}", (ctx) =>
    Effect.succeed(
      ctx.user !== null
        ? { id: ctx.user.id, handle: ctx.user.handle }
        : null
    )
  )
}
