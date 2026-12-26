import {
  Policy,
  type RequestContext,
  type ResourceHandler,
  Response,
  type RouteHandler,
  validateInput
} from "@openagentsinc/coalesce/server"
import { Effect } from "effect"
import { CreateChirp, CreateChirpInput } from "../actions/CreateChirp.ts"
import { Chirp, ChirpPolicy } from "../models/Chirp.ts"
import { HomePage } from "../surfaces/HomePage.ts"

export const chirpsHandler: Record<
  "index" | "store" | "show" | "destroy",
  RouteHandler<unknown, unknown>
> &
  ResourceHandler<unknown, unknown> = {
  index: Effect.fn("chirpsHandler.index")(function* (ctx: RequestContext) {
    const page = yield* Chirp.query()
      .orderBy("created_at", "desc")
      .orderBy("id", "desc")
      .cursorPaginate({ limit: 25, cursor: ctx.query["cursor"] })

    if (ctx.wantsJson) {
      return Response.json({ data: page.data, nextCursor: page.meta.nextCursor })
    }

    return yield* HomePage.render(ctx, {
      chirps: page.data,
      nextCursor: page.meta.nextCursor
    })
  }),

  store: Effect.fn("chirpsHandler.store")(function* (ctx: RequestContext) {
    const input = yield* validateInput(CreateChirpInput, ctx.body)
    const createChirp = yield* CreateChirp
    const created = yield* createChirp.execute({
      authorId: ctx.user?.id ?? "usr_guest",
      authorHandle: ctx.user?.handle ?? "@guest",
      body: input.body
    })

    if (ctx.wantsJson) {
      return Response.json({ data: created }, { status: 201 })
    }

    return Response.redirect("/chirps")
  }),

  show: Effect.fn("chirpsHandler.show")(function* (ctx: RequestContext) {
    const chirp = yield* Chirp.findOrFail(ctx.params["chirp"] ?? "")
    yield* Policy.authorize(ctx.user, ChirpPolicy, "view", chirp)
    return Response.json({ data: chirp })
  }),

  destroy: Effect.fn("chirpsHandler.destroy")(function* (ctx: RequestContext) {
    const chirp = yield* Chirp.findOrFail(ctx.params["chirp"] ?? "")
    yield* Policy.authorize(ctx.user, ChirpPolicy, "delete", chirp)
    yield* Chirp.destroy(chirp.id)

    if (ctx.wantsJson) {
      return Response.noContent()
    }

    return Response.back("/chirps")
  })
}
