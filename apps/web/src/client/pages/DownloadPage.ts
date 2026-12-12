import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { CodeBlock, ExternalLink } from "@openagentsinc/ui"
import { LandingFooter, LandingHeader } from "@openagentsinc/ui/showcase"
import downloadContent from "../content/download.json" with { type: "json" }
import landerContent from "../content/lander.json" with { type: "json" }

interface DownloadLink {
  readonly label: string
  readonly href: string
  readonly download?: string | undefined
  readonly external?: boolean | undefined
}

interface DownloadItem {
  readonly label: string
  readonly links: ReadonlyArray<DownloadLink>
  readonly note?: string | undefined
}

interface DownloadSection {
  readonly id: string
  readonly heading: string
  readonly intro: string
  readonly items: ReadonlyArray<DownloadItem>
}

interface DownloadMetaLink {
  readonly label: string
  readonly href: string
  readonly external?: boolean | undefined
}

const renderInlineLink = <Msg>(h: Html.H<Msg>, link: DownloadLink) =>
  link.external === true
    ? ExternalLink(h, {
        key: link.label,
        href: link.href,
        className: "oa-dl-text-link",
        children: link.label
      })
    : h.a
        .key(link.label)
        .class("oa-dl-text-link")
        .attrs({
          href: link.href,
          download: link.download,
          "data-native-nav": "true"
        })
        .children(link.label)

const renderMetaLink = <Msg>(h: Html.H<Msg>, link: DownloadMetaLink) =>
  link.external === true
    ? ExternalLink(h, {
        key: link.label,
        href: link.href,
        className: "oa-dl-meta-link",
        children: link.label
      })
    : h.a
        .key(link.label)
        .class("oa-dl-meta-link")
        .attrs({ href: link.href })
        .children(link.label)

export const DownloadPage = Html.component({
  name: "DownloadPage",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: {},
  view: (h) => {
    const sections = downloadContent.sections as ReadonlyArray<DownloadSection>
    const metaLinks = downloadContent.metaLinks as ReadonlyArray<DownloadMetaLink>

    return h.div
      .class("oa-landing-page")
      .attrs({ "data-standalone": "true", "data-testid": "download-page" })
      .children(
        LandingHeader(h, {
          brandName: landerContent.brandName,
          navLinks: landerContent.navLinks,
          loginLabel: landerContent.loginLabel,
          loginHref: landerContent.loginHref,
          navAriaLabel: landerContent.navAriaLabel,
          currentPath: "/download"
        }),
        h.main.class("oa-dl-main").children(
          h.div.class("oa-landing-container").children(
            h.div.class("oa-dl-editorial").children(
              h.section.class("oa-dl-hero").children(
                h.span.class("oa-dl-version").children(downloadContent.version),
                h.h1
                  .class("oa-dl-title")
                  .attrs({ "data-testid": "download-title" })
                  .children(downloadContent.title),
                h.p.class("oa-dl-lead").children(downloadContent.lead),
                h.div.class("oa-dl-meta-row").children(
                  ...metaLinks.map((link) => renderMetaLink(h, link))
                )
              ),
              ...sections.map((section) =>
                h.section
                  .key(section.id)
                  .class("oa-dl-section")
                  .attrs({ "aria-labelledby": `dl-${section.id}` })
                  .children(
                    h.h2
                      .class("oa-dl-section-heading")
                      .attrs({ id: `dl-${section.id}` })
                      .children(section.heading),
                    h.p.class("oa-dl-section-intro").children(section.intro),
                    h.ul.class("oa-dl-list").children(
                      ...section.items.map((item) => {
                        const nodes = item.links.flatMap((link, idx) =>
                          idx === 0
                            ? [renderInlineLink(h, link)]
                            : [h.span.key(`sep-${idx}`).class("oa-dl-sep").children(" · "), renderInlineLink(h, link)]
                        )
                        return h.li.key(item.label).class("oa-dl-list-item").children(
                          h.strong.class("oa-dl-item-label").children(`${item.label}: `),
                          ...nodes,
                          item.note !== undefined
                            ? h.span.class("oa-dl-item-note").children(` — ${item.note}`)
                            : null
                        )
                      })
                    )
                  )
              ),
              h.section.class("oa-dl-section").children(
                h.h2.class("oa-dl-section-heading").children(downloadContent.cli.heading),
                h.p.class("oa-dl-section-intro").children(downloadContent.cli.intro),
                CodeBlock(h, {
                  code: downloadContent.cli.code,
                  language: downloadContent.cli.language,
                  keyPrefix: "download-cli",
                  showCopyButton: true
                })
              ),
              h.section.class("oa-dl-section").children(
                h.h2.class("oa-dl-section-heading").children(downloadContent.web.heading),
                h.p.class("oa-dl-section-intro").children(
                  downloadContent.web.before,
                  h.a
                    .class("oa-dl-text-link")
                    .attrs({ href: downloadContent.web.linkHref })
                    .children(downloadContent.web.linkLabel),
                  downloadContent.web.after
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
          currentPath: "/download"
        })
      )
  }
})
