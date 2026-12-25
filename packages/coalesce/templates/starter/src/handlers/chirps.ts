import {
  Policy,
  type RequestContext,
  Response,
  type ResourceHandler,
  validateInput
} from "@openagentsinc/coalesce/server"
import { Effect } from "effect"
import { CreateChirp, CreateChirpInput } from "../actions/CreateChirp.ts"
import { Chirp } from "../models/Chirp.ts"
import { HomePage } from "../surfaces/HomePage.ts"

export const chirpsHandler = {
  index: Effect.fn("chirpsHandler.index")(function* (ctx: RequestContext) {
    const page = yield* Chirp.query()
      .orderByDesc("created_at")
      .orderByDesc("id")
      .cursorPaginate({ limit: 25, cursor: ctx.query["cursor"] })

    if (ctx.wantsJson) {
      return Response.json({ data: page.items, nextCursor: page.nextCursor })
    }

    return yield* HomePage.render(ctx, {
      chirps: page.items,
      nextCursor: page.nextCursor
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
    yield* Policy.authorize(ctx, "view", chirp)
    return Response.json({ data: chirp })
  }),

  destroy: Effect.fn("chirpsHandler.destroy")(function* (ctx: RequestContext) {
    const chirp = yield* Chirp.findOrFail(ctx.params["chirp"] ?? "")
    yield* Policy.authorize(ctx, "delete", chirp)
    yield* Chirp.deleteById(chirp.id)

    if (ctx.wantsJson) {
      return Response.noContent()
    }

    return Response.back("/chirps")
  })
} satisfies Partial<ResourceHandler>
