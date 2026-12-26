import {
  EffusePage,
  EffuseResponse,
  Job,
  Policy,
  Queue,
  type RequestContext,
  type ResourceHandler,
  type RouteHandler,
  Telemetry,
  validateInput
} from "@openagentsinc/effuse/server"
import { Effect, Schema } from "effect"
import type { Html } from "effect/ui/html"
import { Chirp, ChirpPolicy, ChirpSchema, CreateChirpInput } from "../models/Chirp.ts"

export const NotifyFollowersPayload = Schema.Struct({
  chirpId: Schema.String,
  authorId: Schema.String
})
export type NotifyFollowersPayload = Schema.Schema.Type<typeof NotifyFollowersPayload>

export const NotifyFollowers = Job.define({
  name: "chirps.notify-followers",
  queue: "default",
  schema: NotifyFollowersPayload,
  tries: 3,
  backoff: ["5 seconds", "30 seconds", "120 seconds"],
  uniqueFor: "60 seconds",
  uniqueKey: (payload) => `notify:${payload.chirpId}`,
  handle: Effect.fn("NotifyFollowers.handle")(function* (_payload: NotifyFollowersPayload) {
    yield* Effect.void
  })
})

export const ChirpsIndexProps = Schema.Struct({
  chirps: Schema.Array(ChirpSchema),
  nextCursor: Schema.NullOr(Schema.String)
})
export type ChirpsIndexProps = Schema.Schema.Type<typeof ChirpsIndexProps>

export type ChirpsIndexMsg =
  | { readonly _tag: "DraftChanged"; readonly body: string }
  | { readonly _tag: "Submitted" }

export const ChirpsIndexPage = EffusePage.define({
  component: "ChirpsIndexPage",
  title: "Chirps",
  propsSchema: ChirpsIndexProps,
  render: <Msg extends ChirpsIndexMsg>(h: Html.H<Msg>, props: ChirpsIndexProps) =>
    h.main
      .class("effuse-page mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10")
      .children(
        h.header.class("flex items-center justify-between").children(
          h.h1.class("text-xl font-medium").children("Chirps"),
          h.a.class("text-sm").attrs({ href: "/login" }).children("Log in")
        ),
        h.form
          .class("flex items-center gap-3")
          .attrs({ method: "post", action: "/chirps", "data-precognitive": "true" })
          .children(
            h.input.class("flex-1").attrs({
              type: "text",
              name: "body",
              placeholder: "Share an update",
              maxlength: "280",
              required: "true"
            }),
            h.button.attrs({ type: "submit" }).children("Post chirp")
          ),
        h.ul
          .attrs({ "data-testid": "chirps-feed" })
          .class("flex flex-col gap-3")
          .children(
            ...props.chirps.map((chirp) =>
              h.li.key(chirp.id).class("flex flex-col gap-1").children(
                h.a.attrs({ href: `/chirps/${chirp.id}` }).children(chirp.body),
                h.span.class("text-sm").children(chirp.authorHandle)
              )
            )
          )
      )
})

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
      return EffuseResponse.json({ data: page.data, nextCursor: page.meta.nextCursor })
    }

    return yield* ChirpsIndexPage.render(ctx, {
      chirps: page.data,
      nextCursor: page.meta.nextCursor
    })
  }),

  store: Effect.fn("chirpsHandler.store")(function* (ctx: RequestContext) {
    const input = yield* validateInput(CreateChirpInput, ctx.body)
    const queue = yield* Queue
    const telemetry = yield* Telemetry
    const now = new Date().toISOString()

    const created = yield* Chirp.create({
      id: `chp_${crypto.randomUUID()}`,
      authorId: ctx.user?.id ?? "usr_guest",
      authorHandle: ctx.user?.handle ?? "@guest",
      body: input.body,
      createdAt: now,
      updatedAt: now
    })

    yield* queue.dispatch(NotifyFollowers, {
      chirpId: created.id,
      authorId: created.authorId
    })
    yield* telemetry.emit({
      event: "chirp.published",
      action: "chirpsHandler.store",
      id: created.id
    })

    if (ctx.wantsJson) {
      return EffuseResponse.json({ data: created }, { status: 201 })
    }

    return EffuseResponse.redirect("/chirps")
  }),

  show: Effect.fn("chirpsHandler.show")(function* (ctx: RequestContext) {
    const chirp = yield* Chirp.findOrFail(ctx.params["chirp"] ?? "")
    yield* Policy.authorize(ctx.user, ChirpPolicy, "view", chirp)
    return EffuseResponse.json({ data: chirp })
  }),

  destroy: Effect.fn("chirpsHandler.destroy")(function* (ctx: RequestContext) {
    const chirp = yield* Chirp.findOrFail(ctx.params["chirp"] ?? "")
    yield* Policy.authorize(ctx.user, ChirpPolicy, "delete", chirp)
    yield* Chirp.destroy(chirp.id)

    if (ctx.wantsJson) {
      return EffuseResponse.noContent()
    }

    return EffuseResponse.back("/chirps")
  })
}
