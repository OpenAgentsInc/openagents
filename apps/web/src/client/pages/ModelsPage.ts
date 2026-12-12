import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { ExternalLink, Icon, RingGlyph } from "@openagentsinc/ui"
import { LandingFooter, LandingHeader } from "@openagentsinc/ui/showcase"
import landerContent from "../content/lander.json" with { type: "json" }
import modelsContent from "../content/models.json" with { type: "json" }

const shortBtmh = (btmh: string): string =>
  btmh.length > 26 ? `${btmh.slice(0, 22)}...${btmh.slice(-4)}` : btmh

interface ModelMetaLink {
  readonly label: string
  readonly href: string
  readonly native?: boolean | undefined
  readonly external?: boolean | undefined
}

const renderMetaLink = <Msg>(h: Html.H<Msg>, link: ModelMetaLink) => {
  if (link.external === true) {
    return ExternalLink(h, {
      key: link.label,
      href: link.href,
      className: "oa-dl-meta-link",
      children: link.label
    })
  }
  return h.a
    .key(link.label)
    .class("oa-dl-meta-link")
    .attrs({
      href: link.href,
      "data-native-nav": link.native === true ? "true" : undefined
    })
    .children(link.label)
}

export const ModelsPage = Html.component({
  name: "ModelsPage",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: {},
  view: (h) =>
    h.div
      .class("oa-landing-page")
      .attrs({ "data-standalone": "true", "data-testid": "models-page" })
      .children(
        LandingHeader(h, {
          brandName: landerContent.brandName,
          navLinks: landerContent.navLinks,
          navAriaLabel: landerContent.navAriaLabel,
          loginLabel: landerContent.loginLabel,
          loginHref: landerContent.loginHref,
          currentPath: "/models"
        }),
        h.main.class("oa-dl-main").children(
          h.div.class("oa-landing-container").children(
            h.section.class("oa-dl-hero").children(
              h.h1.class("oa-dl-title").children(modelsContent.title),
              h.p.class("oa-models-subtitle").children(modelsContent.subtitle),
              h.nav
                .class("oa-dl-meta-row")
                .attrs({ "aria-label": modelsContent.title })
                .children(
                  ...modelsContent.metaLinks.map((link) => renderMetaLink(h, link))
                )
            ),
            h.div.class("oa-models-list").children(
              ...modelsContent.models.map((entry) =>
                h.a
                  .key(entry.slug)
                  .class("oa-models-row")
                  .attrs({
                    href: `/models/${entry.slug}`,
                    "data-testid": `model-row-${entry.slug}`
                  })
                  .children(
                    h.div.class("oa-models-row-lead").children(
                      h.div.class("oa-models-row-head").children(
                        h.h2.class("oa-models-row-name").children(entry.name),
                        h.span.class("oa-models-row-cat").children(entry.category)
                      ),
                      h.p.class("oa-models-row-desc").children(entry.tagline),
                      h.div.class("oa-models-row-id flex flex-wrap items-center gap-2").children(
                        h.code.class("oa-models-code-pill").children(entry.primaryId),
                        "swarm" in entry && entry.swarm !== undefined
                          ? h.span
                              .class("inline-flex items-center gap-1.5 text-[12px] text-[var(--oa-ink-muted)]")
                              .attrs({
                                title: entry.swarm.btmh,
                                "data-testid": `model-row-bep52-${entry.slug}`
                              })
                              .children(
                                RingGlyph(h, {
                                  state: "semantic",
                                  tone: "ok",
                                  size: 10,
                                  decorative: true
                                }),
                                h.code.class("oa-models-code-pill").children(shortBtmh(entry.swarm.btmh))
                              )
                          : null
                      )
                    ),
                    h.div.class("oa-models-row-meta").children(
                      h.dl.class("oa-models-stats").children(
                        ...entry.highlights.map((stat) =>
                          h.div.key(stat.label).class("oa-models-stat").children(
                            h.dt.class("oa-models-stat-label").children(stat.label),
                            h.dd.class("oa-models-stat-value").children(stat.value)
                          )
                        )
                      ),
                      h.span.class("oa-models-row-cta").children(
                        h.span(modelsContent.ui.detailsLabel),
                        Icon(h, { name: "arrow-right", size: 14 })
                      )
                    )
                  )
              )
            ),
            h.section.class("oa-models-deployments").children(
              h.h2.class("oa-models-section-heading").children(modelsContent.ui.deploymentsHeading),
              h.div.class("oa-models-deploy-grid").children(
                ...modelsContent.deployments.map((dep) =>
                  h.div.key(dep.name).class("oa-models-deploy-item").children(
                    h.h3.class("oa-models-deploy-name").children(dep.name),
                    h.p.class("oa-models-deploy-detail").children(dep.detail)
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
          currentPath: "/models"
        })
      )
})
