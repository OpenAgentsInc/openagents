import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { ExternalLink, Icon } from "@openagentsinc/ui"
import { LandingFooter, LandingHeader } from "@openagentsinc/ui/showcase"
import downloadContent from "../content/download.json" with { type: "json" }
import landerContent from "../content/lander.json" with { type: "json" }

interface DownloadArtifact {
  readonly label: string
  readonly href: string
  readonly download?: string | undefined
  readonly external?: boolean | undefined
  readonly meta: string
}

interface DownloadTarget {
  readonly name: string
  readonly arch?: string | undefined
  readonly note?: string | undefined
  readonly comingSoon?: string | undefined
  readonly primary?: DownloadArtifact | undefined
  readonly secondary?: DownloadArtifact | undefined
}

interface DownloadPlatform {
  readonly id: string
  readonly name: string
  readonly requirement?: string | undefined
  readonly targets: ReadonlyArray<DownloadTarget>
}

interface DownloadMetaLink {
  readonly label: string
  readonly href: string
  readonly external?: boolean | undefined
}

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

const renderTarget = <Msg>(h: Html.H<Msg>, target: DownloadTarget) =>
  h.div.key(target.name).class("oa-dl-arch").children(
    h.div.class("oa-dl-arch-head").children(
      h.h3.class("oa-dl-arch-title").children(target.name),
      target.arch !== undefined ? h.span.class("oa-dl-arch-code").children(target.arch) : null
    ),
    target.note !== undefined ? h.p.class("oa-dl-arch-note").children(target.note) : null,
    target.comingSoon !== undefined
      ? h.p.class("oa-dl-soon").children(target.comingSoon)
      : h.div.class("oa-dl-actions").children(
          target.primary !== undefined
            ? h.div.class("oa-dl-primary-wrap").children(
                target.primary.external === true
                  ? ExternalLink(h, {
                      href: target.primary.href,
                      className: "oa-dl-btn",
                      children: target.primary.label
                    })
                  : h.a
                      .class("oa-dl-btn")
                      .attrs({
                        href: target.primary.href,
                        download: target.primary.download,
                        "data-native-nav": "true"
                      })
                      .children(target.primary.label),
                h.span.class("oa-dl-size").children(target.primary.meta)
              )
            : null,
          target.secondary !== undefined
            ? h.div.class("oa-dl-secondary-wrap").children(
                h.a
                  .class("oa-dl-secondary-link")
                  .attrs({
                    href: target.secondary.href,
                    download: target.secondary.download,
                    "data-native-nav": "true"
                  })
                  .children(
                    h.span(target.secondary.label),
                    Icon(h, { name: "download", size: 14 })
                  ),
                h.span.class("oa-dl-size").children(target.secondary.meta)
              )
            : null
        )
  )

export const DownloadPage = Html.component({
  name: "DownloadPage",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: {},
  view: (h) => {
    const platforms = downloadContent.platforms as ReadonlyArray<DownloadPlatform>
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
          h.section.class("oa-landing-container oa-dl-hero").children(
            h.span.class("oa-dl-version").children(downloadContent.version),
            h.h1.class("oa-dl-title").attrs({ "data-testid": "download-title" }).children(downloadContent.title),
            h.div.class("oa-dl-meta-row").children(
              ...metaLinks.map((link) => renderMetaLink(h, link))
            )
          ),
          h.div.class("oa-landing-container oa-dl-platforms").children(
            ...platforms.map((platform) =>
              h.section
                .key(platform.id)
                .class("oa-dl-row")
                .attrs({ "aria-labelledby": `dl-platform-${platform.id}` })
                .children(
                  h.div.class("oa-dl-platform-label").children(
                    h.h2
                      .class("oa-dl-platform-name")
                      .attrs({ id: `dl-platform-${platform.id}` })
                      .children(platform.name),
                    platform.requirement !== undefined
                      ? h.p.class("oa-dl-platform-req").children(platform.requirement)
                      : null
                  ),
                  h.div.class("oa-dl-targets").children(
                    ...platform.targets.map((target) => renderTarget(h, target))
                  )
                )
            )
          )
        ),
        LandingFooter(h, {
          footerCopy: landerContent.footerCopy,
          footerLinks: landerContent.footerLinks,
          footerAriaLabel: landerContent.footerAriaLabel
        })
      )
  }
})
