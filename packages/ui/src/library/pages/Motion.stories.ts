import { Button } from "../../Button.ts"
import { RingGlyph } from "../../RingGlyph.ts"
import { control, defineStories } from "../story.ts"
import { easeToken, motionTokens } from "../tokens.ts"

/**
 * Motion: the curve, the three durations, dim, skeleton fill, and the still
 * form. Turn on reduced motion in the bar to see every sample hold still.
 */
export default defineStories({
  group: "Foundations",
  title: "Motion",
  spec: "DESIGN-BIBLE.md#33-space-shape-motion",
  status: "stable",
  layout: "fill",
  args: {
    moved: control.boolean(false),
    dimmed: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.class("oa-lib-page").attrs({ "data-testid": "library-page-motion" }).children(
      h.section.class("oa-lib-section").children(
        h.h3("Duration"),
        h.ul.class("oa-lib-rows").children(
          motionTokens.map((step) =>
            h.li.key(step.name).class("oa-lib-row").children(
              h.p.class("oa-lib-pair").attrs({ style: "flex: none; width: 240px" }).children(
                h.span(step.role),
                h.span(ctx.tokens[step.name] ?? `${step.ms}ms`)
              ),
              h.span
                .class("oa-lib-motion-track")
                .attrs({ "aria-hidden": "true", "data-moved": args.moved ? "true" : "false" })
                .children(
                  h.span
                    .class("oa-lib-motion-dot")
                    .attrs({ style: `transition-duration: var(${step.name}, ${step.ms}ms)` })
                )
            )
          )
        ),
        h.div.children(
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            onClick: ctx.set("moved", !args.moved),
            attrs: { "data-testid": "library-motion-play" },
            children: "Play"
          })
        )
      ),
      h.section.class("oa-lib-section").children(
        h.h3("Curve"),
        h.p.class("oa-lib-pair").children(
          h.span(easeToken.role),
          h.code(ctx.tokens[easeToken.name] ?? "cubic-bezier(0.22, 1, 0.36, 1)")
        )
      ),
      h.section.class("oa-lib-section").children(
        h.h3("Ring"),
        h.div.class("oa-lib-row").children(
          RingGlyph(h, { state: ctx.reducedMotion ? "idle" : "working", size: 14 }),
          h.p.class("oa-lib-pair").children(h.span("Working"), h.span(ctx.reducedMotion ? "Still" : "Turning"))
        )
      ),
      h.section.class("oa-lib-section").children(
        h.h3("Dim"),
        h.div.class("oa-lib-row").children(
          h.p
            .class(args.dimmed ? "oa-lib-sample oa-lib-dim" : "oa-lib-sample")
            .attrs({ style: "flex: 1; transition: opacity var(--oa-dur-base, 220ms) var(--oa-ease, ease-out)" })
            .children("Login redirect"),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            onClick: ctx.set("dimmed", !args.dimmed),
            attrs: { "data-testid": "library-motion-dim" },
            children: "Menu"
          })
        )
      ),
      h.section.class("oa-lib-section").children(
        h.h3("Skeleton"),
        h.div.class("oa-lib-row").children(
          h.span.key(args.moved ? "b" : "a").class("oa-lib-skeleton").attrs({ "aria-hidden": "true" })
        )
      )
    ),
  stories: { Default: {} }
})
