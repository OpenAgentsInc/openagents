import { Schema } from "effect"
import { Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import { ExternalLink } from "@openagentsinc/ui"
import { OpenAgentsMark, strokeForPx } from "@openagentsinc/ui/icons"
import { SITE_MARK_SIZE, SITE_MARK_STROKE_PX, SITE_NAME } from "@openagentsinc/shared/site-chrome.ts"
import { AttachPsionicCodeMatrix } from "./psionicCodeMatrix.ts"

const PsionicCodeMessage = Schema.Never

const PsionicEmblem = <Msg>(h: Html.H<Msg>) =>
  h.span.class("oa-psi-emblem").attrs({ "aria-hidden": "true" }).children(
    h.svg
      .class("oa-psi-emblem-svg")
      .attrs({ viewBox: "0 0 24 24", fill: "none" })
      .children(
        h.circle
          .class("oa-psi-emblem-outer")
          .attrs({
            cx: "12",
            cy: "12",
            r: "9.25",
            "stroke-width": "1.5",
            "stroke-dasharray": "42 16",
            "stroke-linecap": "round"
          }),
        h.circle
          .class("oa-psi-emblem-inner")
          .attrs({
            cx: "12",
            cy: "12",
            r: "4",
            "stroke-width": "1.5"
          })
      )
  )

/**
 * Dedicated single-viewport Darklit landing page for Psionic Code (`/psionic-code`).
 *
 * Shows only the Matrix ASCII code backdrop (Darklit black/white + Psionic electric
 * blue), a concise teaser, and direct download/info page links above the fold.
 */
export const PsionicCodePage = Html.component({
  name: "PsionicCodePage",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: PsionicCodeMessage
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    h.div
      .class("oa-psi-page")
      .attrs({ "data-testid": "psionic-code-page" })
      .children(
        h.div
          .key("psionic-code-matrix")
          .class("oa-psi-matrix-host")
          .attrs({ "data-testid": "psionic-code-matrix" })
          .onMount(AttachPsionicCodeMatrix({}).pipe(Mount.map((never) => never))),
        h.header.class("oa-psi-topbar").children(
          h.a
            .class("oa-psi-brand")
            .attrs({
              href: "/",
              "aria-label": `${SITE_NAME} home`,
              "data-testid": "psi-home-link"
            })
            .children(
              OpenAgentsMark(h, {
                variant: "glyph",
                size: SITE_MARK_SIZE,
                stroke: strokeForPx(SITE_MARK_STROKE_PX, SITE_MARK_SIZE)
              }),
              h.span(SITE_NAME)
            )
        ),
        h.main.class("oa-psi-stage").children(
          h.section
            .class("oa-psi-hero")
            .attrs({ "aria-labelledby": "psionic-code-title" })
            .children(
              PsionicEmblem(h),
              h.h1
                .class("oa-psi-title")
                .attrs({ id: "psionic-code-title", "data-testid": "psi-title" })
                .children("Psionic Code"),
              h.p
                .class("oa-psi-teaser")
                .attrs({ "data-testid": "psi-teaser" })
                .children("Terminal coding agent for cloud and local Apple Silicon models."),
              h.div.class("oa-psi-actions").children(
                h.a
                  .class("oa-psi-btn-primary")
                  .attrs({
                    href: "/download",
                    "data-testid": "psi-download-link"
                  })
                  .children("Download"),
                h.a
                  .class("oa-psi-btn-secondary")
                  .attrs({
                    href: "/docs/psionic-code",
                    "data-native-nav": "true",
                    "data-testid": "psi-docs-link"
                  })
                  .children("Documentation")
              ),
              h.nav
                .class("oa-psi-links")
                .attrs({ "aria-label": "Psionic Code links" })
                .children(
                  h.a
                    .class("oa-psi-info-link")
                    .attrs({
                      href: "/docs/psionic-code/cli-and-tui-reference",
                      "data-native-nav": "true",
                      "data-testid": "psi-cli-link"
                    })
                    .children("CLI reference"),
                  h.a
                    .class("oa-psi-info-link")
                    .attrs({
                      href: "/psionic-code/changelog",
                      "data-native-nav": "true",
                      "data-testid": "psi-changelog-link"
                    })
                    .children("Changelog"),
                  ExternalLink(h, {
                    href: "https://github.com/OpenAgentsInc/openagents/tree/main/apps/psionic-code",
                    className: "oa-psi-info-link",
                    attrs: { "data-testid": "psi-github-link" },
                    children: "GitHub"
                  })
                )
            )
        )
      )
})
