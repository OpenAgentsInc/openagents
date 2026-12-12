import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { CodeBlock, ExternalLink, Icon } from "@openagentsinc/ui"
import { LandingFooter, LandingHeader } from "@openagentsinc/ui/showcase"
import landerContent from "../content/lander.json" with { type: "json" }
import modelsContent from "../content/models.json" with { type: "json" }

type ModelEntry = (typeof modelsContent.models)[number]

interface ModelAction {
  readonly label: string
  readonly href: string
  readonly primary?: boolean | undefined
  readonly native?: boolean | undefined
  readonly external?: boolean | undefined
}

const findModel = (slug: string): ModelEntry | null =>
  modelsContent.models.find((m) => m.slug === slug) ?? null

const renderAction = <Msg>(h: Html.H<Msg>, action: ModelAction) => {
  const cls = action.primary === true ? "oa-landing-btn-primary" : "oa-landing-btn-secondary"
  if (action.external === true) {
    return ExternalLink(h, {
      key: action.label,
      href: action.href,
      className: cls,
      children: action.label
    })
  }
  return h.a
    .key(action.label)
    .class(cls)
    .attrs({
      href: action.href,
      "data-native-nav": action.native === true ? "true" : undefined
    })
    .children(action.label)
}

export const ModelDetailPage = Html.component({
  name: "ModelDetailPage",
  props: Schema.Struct({
    slug: Schema.String
  }),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: {},
  view: (h) => {
    const props = h.props
    const entry = findModel(props.slug)
    const header = LandingHeader(h, {
      brandName: landerContent.brandName,
      navLinks: landerContent.navLinks,
      navAriaLabel: landerContent.navAriaLabel,
      loginLabel: landerContent.loginLabel,
      loginHref: landerContent.loginHref,
      currentPath: `/models/${props.slug}`
    })
    const footer = LandingFooter(h, {
      footerCopy: landerContent.footerCopy,
      footerLinks: landerContent.footerLinks,
      footerAriaLabel: landerContent.footerAriaLabel
    })

    if (entry === null) {
      return h.div
        .class("oa-landing-page")
        .attrs({ "data-standalone": "true", "data-testid": "model-not-found" })
        .children(
          header,
          h.main.class("oa-dl-main").children(
            h.div.class("oa-landing-container").children(
              h.section.class("oa-dl-hero").children(
                h.a.class("oa-models-back").attrs({ href: "/models" }).children(
                  Icon(h, { name: "arrow-left", size: 14 }),
                  h.span(modelsContent.ui.backLabel)
                ),
                h.h1.class("oa-dl-title").children(modelsContent.ui.notFoundTitle),
                h.p.class("oa-models-subtitle").children(modelsContent.ui.notFoundBody),
                h.div.class("oa-models-actions").children(
                  h.a
                    .class("oa-landing-btn-primary")
                    .attrs({ href: "/models" })
                    .children(modelsContent.ui.notFoundCta)
                )
              )
            )
          ),
          footer
        )
    }

    const benchmarks = "benchmarks" in entry ? entry.benchmarks : null

    return h.div
      .class("oa-landing-page")
      .attrs({ "data-standalone": "true", "data-testid": `model-detail-${entry.slug}` })
      .children(
        header,
        h.main.class("oa-dl-main").children(
          h.div.class("oa-landing-container").children(
            h.section.class("oa-models-detail-hero").children(
              h.a.class("oa-models-back").attrs({ href: "/models" }).children(
                Icon(h, { name: "arrow-left", size: 14 }),
                h.span(modelsContent.ui.backLabel)
              ),
              h.div.class("oa-models-detail-kicker").children(entry.category),
              h.h1.class("oa-dl-title").children(entry.name),
              h.p.class("oa-models-detail-lead").children(entry.tagline),
              h.p.class("oa-models-detail-body").children(entry.summary),
              h.div.class("oa-models-actions").children(
                ...entry.actions.map((action) => renderAction(h, action))
              )
            ),
            h.section.class("oa-models-section").children(
              h.h2.class("oa-models-section-heading").children(modelsContent.ui.specsHeading),
              h.dl.class("oa-models-spec-list").children(
                ...entry.specs.map((spec) =>
                  h.div.key(spec.label).class("oa-models-spec-row").children(
                    h.dt.class("oa-models-spec-label").children(spec.label),
                    h.dd.class("oa-models-spec-value").children(
                      "mono" in spec && spec.mono === true
                        ? h.code.class("oa-models-code-pill").children(spec.value)
                        : spec.value
                    )
                  )
                )
              )
            ),
            benchmarks !== null
              ? h.section.class("oa-models-section").children(
                  h.h2.class("oa-models-section-heading").children(modelsContent.ui.benchmarksHeading),
                  h.div.class("oa-models-table-wrap").children(
                    h.table.class("oa-models-table").children(
                      h.thead.children(
                        h.tr.children(
                          ...benchmarks.columns.map((col) =>
                            h.th
                              .key(col.label)
                              .attrs({
                                "data-align": "align" in col ? col.align : undefined,
                                "data-highlight":
                                  "highlight" in col && col.highlight === true ? "true" : undefined
                              })
                              .children(col.label)
                          )
                        )
                      ),
                      h.tbody.children(
                        ...benchmarks.rows.map((row, rowIdx) =>
                          h.tr.key(`b-${rowIdx}`).children(
                            ...row.map((cell, colIdx) => {
                              const col = benchmarks.columns[colIdx]
                              return h.td
                                .key(`b-${rowIdx}-${colIdx}`)
                                .attrs({
                                  "data-align": col && "align" in col ? col.align : undefined,
                                  "data-highlight":
                                    col && "highlight" in col && col.highlight === true
                                      ? "true"
                                      : undefined
                                })
                                .children(cell)
                            })
                          )
                        )
                      )
                    )
                  )
                )
              : null,
            h.section.class("oa-models-section").children(
              h.h2.class("oa-models-section-heading").children(modelsContent.ui.usageHeading),
              CodeBlock(h, {
                code: entry.usage.code,
                language: entry.usage.language,
                keyPrefix: `model-usage-${entry.slug}`,
                showCopyButton: true
              })
            ),
            h.section.class("oa-models-section").children(
              h.h2.class("oa-models-section-heading").children(modelsContent.ui.variantsHeading),
              h.div.class("oa-models-table-wrap").children(
                h.table.class("oa-models-table").children(
                  h.thead.children(
                    h.tr.children(
                      ...entry.variants.columns.map((col) =>
                        h.th.key(col).children(col)
                      )
                    )
                  ),
                  h.tbody.children(
                    ...entry.variants.rows.map((row, rowIdx) =>
                      h.tr.key(`v-${rowIdx}`).children(
                        ...row.map((cell, colIdx) =>
                          h.td.key(`v-${rowIdx}-${colIdx}`).children(
                            colIdx === 0
                              ? h.code.class("oa-models-code-pill").children(cell)
                              : cell
                          )
                        )
                      )
                    )
                  )
                )
              )
            )
          )
        ),
        footer
      )
  }
})
