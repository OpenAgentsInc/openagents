import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { ExternalLink } from "@openagentsinc/ui"
import { LandingFooter, LandingHeader } from "@openagentsinc/ui/showcase"
import changelogContent from "../content/changelog.json" with { type: "json" }
import psionicCodeChangelogContent from "../content/psionic-code-changelog.json" with { type: "json" }
import landerContent from "../content/lander.json" with { type: "json" }

export const ChangelogPage = Html.component({
  name: "ChangelogPage",
  props: Schema.Struct({
    product: Schema.optional(Schema.Literals(["openagents", "psionic-code"]))
  }),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: {},
  view: (h) => {
    const isPsionicCode = h.props.product === "psionic-code"
    const content = isPsionicCode ? psionicCodeChangelogContent : changelogContent
    const currentPath = isPsionicCode ? "/psionic-code/changelog" : "/changelog"

    return h.div
      .class("oa-landing-page")
      .attrs({
        "data-standalone": "true",
        "data-testid": isPsionicCode ? "psionic-code-changelog-page" : "changelog-page"
      })
      .children(
        LandingHeader(h, {
          brandName: landerContent.brandName,
          navLinks: landerContent.navLinks,
          loginLabel: landerContent.loginLabel,
          loginHref: landerContent.loginHref,
          navAriaLabel: landerContent.navAriaLabel,
          currentPath
        }),
        h.main.class("oa-dl-main").children(
          h.section.class("oa-landing-container oa-dl-hero").children(
            h.h1
              .class("oa-dl-title")
              .attrs({ "data-testid": "changelog-title" })
              .children(content.title),
            h.p.class("oa-cl-subtitle").children(content.subtitle),
            h.div.class("oa-dl-meta-row").children(
              isPsionicCode
                ? h.a
                    .class("oa-dl-meta-link")
                    .attrs({ href: "/psionic-code" })
                    .children("Psionic Code")
                : null,
              isPsionicCode
                ? h.a
                    .class("oa-dl-meta-link")
                    .attrs({ href: psionicCodeChangelogContent.docsHref, "data-native-nav": "true" })
                    .children(psionicCodeChangelogContent.docsLabel)
                : null,
              h.a
                .class("oa-dl-meta-link")
                .attrs({ href: "/download" })
                .children(content.downloadLabel),
              ExternalLink(h, {
                href: content.releasesHref,
                className: "oa-dl-meta-link",
                children: content.releasesLabel
              })
            )
          ),
          h.div.class("oa-landing-container oa-cl-list").children(
            ...content.releases.map((release) =>
              h.article.key(release.tag).class("oa-cl-entry").children(
                h.div.class("oa-cl-rail").children(
                  h.span.class("oa-cl-tag").children(release.tag),
                  h.time.class("oa-cl-date").children(release.date)
                ),
                h.div.class("oa-cl-body").children(
                  h.h2.class("oa-cl-entry-title").children(release.title),
                  h.p.class("oa-cl-summary").children(release.summary),
                  h.div.class("oa-cl-foot").children(
                    h.span.class("oa-cl-targets").children(release.targets),
                    ExternalLink(h, {
                      href: release.href,
                      className: "oa-dl-meta-link",
                      children: content.viewReleaseLabel
                    })
                  )
                )
              )
            )
          )
        ),
        LandingFooter(h, {
          brandName: landerContent.brandName,
          footerMission: landerContent.footerMission,
          footerBottomNote: landerContent.footerBottomNote,
          footerColumns: landerContent.footerColumns,
          footerCopy: landerContent.footerCopy,
          footerLinks: landerContent.footerLinks,
          footerAriaLabel: landerContent.footerAriaLabel,
          currentPath
        })
      )
  }
})
