import { CoalescePage } from "@openagentsinc/coalesce/server"
import { Button, InlinePair, RingGlyph, Row, RowList } from "@openagentsinc/ui/primitives"
import { Schema } from "effect"
import type { Html } from "effect/ui/html"
import { ChirpSchema } from "../models/Chirp.ts"

export const HomePageProps = Schema.Struct({
  chirps: Schema.Array(ChirpSchema),
  nextCursor: Schema.NullOr(Schema.String)
})
export type HomePageProps = Schema.Schema.Type<typeof HomePageProps>

export type HomePageMsg =
  | { readonly _tag: "DraftChanged"; readonly body: string }
  | { readonly _tag: "Submitted" }

export const HomePage = CoalescePage.define({
  component: "HomePage",
  theme: "psionic",
  propsSchema: HomePageProps,
  render: <Msg extends HomePageMsg>(h: Html.H<Msg>, props: HomePageProps) =>
    h.main
      .class("oa-page mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10")
      .attrs({ "data-color-theme": "psionic" })
      .children(
        h.header.class("flex items-center justify-between").children(
          h.div.class("flex items-center gap-2").children(
            RingGlyph(h, { state: "active" }),
            h.h1.class("text-xl font-medium").children("Chirps")
          ),
          h.a.class("oa-link text-sm").attrs({ href: "/login" }).children("Log in")
        ),
        h.form
          .class("flex items-center gap-3")
          .attrs({ method: "post", action: "/chirps", "data-precognitive": "true" })
          .children(
            h.input.class("oa-input flex-1").attrs({
              type: "text",
              name: "body",
              placeholder: "Share an update",
              maxlength: "280",
              required: "true"
            }),
            Button(h, {
              type: "submit",
              loading: false,
              variant: "solid",
              color: "primary",
              children: "Post chirp"
            })
          ),
        RowList(h, {
          label: "Recent chirps",
          testId: "chirps-feed",
          children: props.chirps.map((chirp) =>
            Row(h, {
              key: chirp.id,
              title: chirp.body,
              subtitle: chirp.authorHandle,
              ring: { state: "active" },
              href: `/chirps/${chirp.id}`
            })
          )
        }),
        InlinePair(h, {
          primary: "Preset",
          muted: "fullstack"
        })
      )
})
