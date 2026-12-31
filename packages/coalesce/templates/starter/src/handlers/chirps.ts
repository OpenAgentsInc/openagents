import {
  CoalesceResponse,
  Policy,
  type RequestContext,
  type ResourceHandler,
  RouteModelNotFoundError,
  type RouteHandler
} from "@openagentsinc/coalesce/server"
import { Effect, Result, Schema } from "effect"
import { CreateChirp, CreateChirpInput } from "../actions/CreateChirp.ts"
import {
  ChirpPolicy,
  deleteChirpById,
  findChirpById,
  listChirps
} from "../models/Chirp.ts"
import { HomePage } from "../surfaces/HomePage.ts"

export const chirpsHandler: Record<
  "index" | "store" | "show" | "destroy",
  RouteHandler<unknown, unknown>
> &
  ResourceHandler<unknown, unknown> = {
  index: Effect.fn("chirpsHandler.index")(function* (ctx: RequestContext) {
    const chirps = yield* listChirps(25)

    if (ctx.wantsJson) {
      return CoalesceResponse.json({ data: chirps, nextCursor: null })
    }

    return yield* HomePage.render(ctx, {
      chirps,
      nextCursor: null
    })
  }),

  store: Effect.fn("chirpsHandler.store")(function* (ctx: RequestContext) {
    const decoded = Schema.decodeUnknownResult(CreateChirpInput)(ctx.body)
    if (Result.isFailure(decoded)) {
      return CoalesceResponse.json(
        { message: "Validation failed.", errors: { body: ["Must be 1..280 characters."] } },
        { status: 422 }
      )
    }

    const createChirp = yield* CreateChirp
    const created = yield* createChirp.execute({
      authorId: ctx.user?.id ?? "usr_guest",
      authorHandle: ctx.user?.handle ?? "@guest",
      body: decoded.success.body
    })

    if (ctx.wantsJson) {
      return CoalesceResponse.json({ data: created }, { status: 201 })
    }

    return CoalesceResponse.redirect("/chirps")
  }),

  show: Effect.fn("chirpsHandler.show")(function* (ctx: RequestContext) {
    const id = ctx.params["chirp"] ?? ""
    const chirp = yield* findChirpById(id)
    if (!chirp) {
      return yield* new RouteModelNotFoundError({ param: "chirp", message: "Chirp not found." })
    }
    yield* Policy.authorize(ctx.user, ChirpPolicy, "view", chirp)
    return CoalesceResponse.json({ data: chirp })
  }),

  destroy: Effect.fn("chirpsHandler.destroy")(function* (ctx: RequestContext) {
    const id = ctx.params["chirp"] ?? ""
    const chirp = yield* findChirpById(id)
    if (!chirp) {
      return yield* new RouteModelNotFoundError({ param: "chirp", message: "Chirp not found." })
    }
    yield* Policy.authorize(ctx.user, ChirpPolicy, "delete", chirp)
    yield* deleteChirpById(chirp.id)

    if (ctx.wantsJson) {
      return CoalesceResponse.noContent()
    }

    return CoalesceResponse.back("/chirps")
  })
}
