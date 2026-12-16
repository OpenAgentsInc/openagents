import { Schema } from "effect"
import { Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  ExternalLink,
  SciFiFrame,
  styleFrameClipOctagon
} from "@openagentsinc/ui"
import { OpenAgentsMark, strokeForPx } from "@openagentsinc/ui/icons"
import { SITE_MARK_SIZE, SITE_MARK_STROKE_PX, SITE_NAME } from "@openagentsinc/shared/site-chrome.ts"
import { AttachPsionicCodeMatrix } from "./psionicCodeMatrix.ts"

const PsionicCodeMessage = Schema.Never

const CTA_OCTAGON_CLIP = styleFrameClipOctagon({
  squareSize: 10,
  leftTop: true,
  rightTop: false,
  rightBottom: true,
  leftBottom: false
})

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
 * Combines the live printable-ASCII Matrix backdrop with Arwes-adapted Kranox,
 * Nero, and Octagon SVG panes + ASCII decipher animations, presenting only a
 * concise teaser and download/info links above the fold.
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
              SciFiFrame(h, {
                key: "psi-hero-kranox",
                variant: "kranox",
                className: "oa-psi-frame-kranox",
                testId: "psi-frame-kranox",
                padding: 2,
                strokeWidth: 2,
                bgStrokeWidth: 1,
                squareSize: 16,
                smallLineLength: 22,
                largeLineLength: 96,
                durationMs: 680
              }),
              h.div.class("oa-psi-hero-body").children(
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
                      style: `clip-path: ${CTA_OCTAGON_CLIP}`,
                      "data-testid": "psi-download-link"
                    })
                    .children(
                      SciFiFrame(h, {
                        key: "psi-btn-download-frame",
                        variant: "octagon",
                        className: "oa-psi-cta-frame oa-psi-cta-frame-primary",
                        squareSize: 10,
                        leftTop: true,
                        rightTop: false,
                        rightBottom: true,
                        leftBottom: false,
                        strokeWidth: 1.5,
                        delayMs: 260,
                        durationMs: 420
                      }),
                      h.span.class("oa-psi-btn-label").children("Download")
                    ),
                  h.a
                    .class("oa-psi-btn-secondary")
                    .attrs({
                      href: "/docs/psionic-code",
                      "data-native-nav": "true",
                      style: `clip-path: ${CTA_OCTAGON_CLIP}`,
                      "data-testid": "psi-docs-link"
                    })
                    .children(
                      SciFiFrame(h, {
                        key: "psi-btn-docs-frame",
                        variant: "octagon",
                        className: "oa-psi-cta-frame oa-psi-cta-frame-secondary",
                        squareSize: 10,
                        leftTop: true,
                        rightTop: false,
                        rightBottom: true,
                        leftBottom: false,
                        strokeWidth: 1.5,
                        delayMs: 320,
                        durationMs: 420
                      }),
                      h.span.class("oa-psi-btn-label").children("Documentation")
                    )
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
      )
})

/**
 * Ultra-minimal variant of the Psionic Code landing page (`/psionic-code/minimal`).
 *
 * Pure `#000000` Darklit void (no Matrix background), minimal monospace copy,
 * delicate Arwes corner brackets, and chamfered download/info links.
 */
export const PsionicCodeMinimalPage = Html.component({
  name: "PsionicCodeMinimalPage",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: PsionicCodeMessage
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    h.div
      .class("oa-psi-page")
      .attrs({ "data-testid": "psionic-code-minimal-page" })
      .children(
        h.header.class("oa-psi-topbar").children(
          h.a
            .class("oa-psi-brand")
            .attrs({
              href: "/",
              "aria-label": `${SITE_NAME} home`,
              "data-testid": "psi-min-home-link"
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
            .class("oa-psi-min-hero")
            .attrs({ "aria-labelledby": "psionic-code-min-title" })
            .children(
              SciFiFrame(h, {
                key: "psi-min-corners",
                variant: "corners",
                className: "oa-psi-min-corners",
                testId: "psi-min-frame-corners",
                padding: 0,
                strokeWidth: 1,
                cornerLength: 14,
                includeBg: false,
                durationMs: 480
              }),
              h.div.class("oa-psi-min-body").children(
                h.span.class("oa-psi-min-ring").attrs({ "aria-hidden": "true" }).children(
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
                          r: "3.5",
                          "stroke-width": "1.5"
                        })
                    )
                ),
                h.h1
                  .class("oa-psi-min-title")
                  .attrs({ id: "psionic-code-min-title", "data-testid": "psi-min-title" })
                  .children("Psionic Code"),
                h.p
                  .class("oa-psi-min-teaser")
                  .attrs({ "data-testid": "psi-min-teaser" })
                  .children("Cloud and local terminal coding agent."),
                h.div.class("oa-psi-min-rule").attrs({ "aria-hidden": "true" }).children(
                  h.span.class("oa-psi-min-rule-line"),
                  h.span.class("oa-psi-min-rule-node"),
                  h.span.class("oa-psi-min-rule-line")
                ),
                h.div.class("oa-psi-actions").children(
                  h.a
                    .class("oa-psi-btn-primary")
                    .attrs({
                      href: "/download",
                      style: `clip-path: ${CTA_OCTAGON_CLIP}`,
                      "data-testid": "psi-min-download-link"
                    })
                    .children(
                      SciFiFrame(h, {
                        key: "psi-min-btn-download",
                        variant: "octagon",
                        className: "oa-psi-cta-frame oa-psi-cta-frame-primary",
                        squareSize: 10,
                        leftTop: true,
                        rightTop: false,
                        rightBottom: true,
                        leftBottom: false,
                        strokeWidth: 1.5,
                        delayMs: 140,
                        durationMs: 360
                      }),
                      h.span.class("oa-psi-btn-label").children("Download")
                    ),
                  h.a
                    .class("oa-psi-btn-secondary")
                    .attrs({
                      href: "/docs/psionic-code",
                      "data-native-nav": "true",
                      style: `clip-path: ${CTA_OCTAGON_CLIP}`,
                      "data-testid": "psi-min-docs-link"
                    })
                    .children(
                      SciFiFrame(h, {
                        key: "psi-min-btn-docs",
                        variant: "octagon",
                        className: "oa-psi-cta-frame oa-psi-cta-frame-secondary",
                        squareSize: 10,
                        leftTop: true,
                        rightTop: false,
                        rightBottom: true,
                        leftBottom: false,
                        strokeWidth: 1.5,
                        delayMs: 180,
                        durationMs: 360
                      }),
                      h.span.class("oa-psi-btn-label").children("Docs")
                    )
                ),
                h.nav
                  .class("oa-psi-links")
                  .attrs({ "aria-label": "Psionic Code minimal links" })
                  .children(
                    h.a
                      .class("oa-psi-info-link")
                      .attrs({
                        href: "/docs/psionic-code/cli-and-tui-reference",
                        "data-native-nav": "true",
                        "data-testid": "psi-min-cli-link"
                      })
                      .children("CLI"),
                    h.a
                      .class("oa-psi-info-link")
                      .attrs({
                        href: "/psionic-code/changelog",
                        "data-testid": "psi-min-changelog-link"
                      })
                      .children("Changelog"),
                    ExternalLink(h, {
                      href: "https://github.com/OpenAgentsInc/openagents/tree/main/apps/psionic-code",
                      className: "oa-psi-info-link",
                      attrs: { "data-testid": "psi-min-github-link" },
                      children: "GitHub"
                    })
                  )
              )
            )
        )
      )
})
