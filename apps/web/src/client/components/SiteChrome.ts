import type { Html } from "effect/ui/html"
import {
  isCurrentSiteLink,
  SITE_BOTTOM_NOTE,
  SITE_COPYRIGHT,
  SITE_FOOTER_COLUMNS,
  SITE_LOGIN_LINK,
  SITE_MARK_SIZE,
  SITE_MARK_STROKE_PX,
  SITE_MISSION,
  SITE_NAME,
  SITE_NAV_LINKS,
  type SiteLink
} from "@openagentsinc/shared/site-chrome.ts"
import { ExternalLink, Icon } from "@openagentsinc/ui"
import { OpenAgentsMark, strokeForPx } from "@openagentsinc/ui/icons"

/**
 * The public header and footer for client pages. The links and classes come
 * from `@openagentsinc/shared/site-chrome.ts`, the same source the server pages
 * write, so every public page shows one header and one footer. The CSS is
 * `styles/site-chrome.css`, a checked copy of `SITE_CHROME_CSS`.
 */

const siteLink = <Msg>(h: Html.H<Msg>, link: SiteLink, path: string) => {
  const current = isCurrentSiteLink(link.href, path)
  const testId = `site-link-${link.label.toLowerCase().replace(/\s+/g, "-")}`
  if (current && link.href === "/login") {
    return h.span
      .class("oa-site-link")
      .attrs({ "aria-current": "page", "data-testid": testId })
      .children(link.label)
  }
  if (link.external) {
    return ExternalLink(h, {
      href: link.href,
      className: "oa-site-link",
      attrs: {
        "aria-current": current ? "page" : undefined,
        "data-testid": testId
      },
      children: link.label
    })
  }
  const authIcon = link.requiresAuth
    ? Icon(h, { name: "log-in", size: 14, className: "oa-site-link-auth-icon" })
    : null
  return h.a
    .class("oa-site-link")
    .attrs({
      href: link.href,
      title: link.requiresAuth ? "Log in required" : undefined,
      "aria-label": link.requiresAuth ? `${link.label} (Log in required)` : undefined,
      "aria-current": current ? "page" : undefined,
      "data-native-nav": link.client ? undefined : "true",
      "data-requires-auth": link.requiresAuth ? "true" : undefined,
      "data-testid": testId
    })
    .children(h.span(link.label), authIcon)
}

const siteLoginButton = <Msg>(h: Html.H<Msg>, path: string) => {
  const current = isCurrentSiteLink(SITE_LOGIN_LINK.href, path)
  const testId = "site-link-log-in"
  if (current) {
    return h.span
      .class("oa-site-login-btn")
      .attrs({ "aria-current": "page", "data-testid": testId })
      .children(SITE_LOGIN_LINK.label)
  }
  return h.a
    .class("oa-site-login-btn")
    .attrs({
      href: SITE_LOGIN_LINK.href,
      "data-native-nav": "true",
      "data-testid": testId
    })
    .children(SITE_LOGIN_LINK.label)
}

/** `path` is the page's own path, which marks its navigation item as current. */
export const SiteHeader = <Msg>(h: Html.H<Msg>, path: string) =>
  h.header.class("oa-site-header").children(
    h.a
      .class("oa-site-brand")
      .attrs({
        href: "/",
        "aria-label": `${SITE_NAME} home`,
        "data-native-nav": "true",
        "data-testid": "site-brand-home"
      })
      .children(
        OpenAgentsMark(h, {
          variant: "glyph",
          size: SITE_MARK_SIZE,
          stroke: strokeForPx(SITE_MARK_STROKE_PX, SITE_MARK_SIZE),
          className: "oa-site-mark"
        }),
        h.span(SITE_NAME)
      ),
    h.div.class("oa-site-nav-group").children(
      h.nav
        .class("oa-site-nav")
        .attrs({ "aria-label": "Primary" })
        .children(...SITE_NAV_LINKS.map((link) => siteLink(h, link, path))),
      siteLoginButton(h, path)
    )
  )

export const SiteFooter = <Msg>(h: Html.H<Msg>, path: string) =>
  h.footer.class("oa-site-footer").children(
    h.div.class("oa-site-footer-inner").children(
      h.div.class("oa-site-footer-main").children(
        h.div.class("oa-site-footer-brand-col").children(
          h.span.class("oa-site-brand").children(
            OpenAgentsMark(h, {
              variant: "glyph",
              size: SITE_MARK_SIZE,
              stroke: strokeForPx(SITE_MARK_STROKE_PX, SITE_MARK_SIZE),
              className: "oa-site-mark"
            }),
            h.span(SITE_NAME)
          ),
          h.p.class("oa-site-footer-mission").children(SITE_MISSION)
        ),
        h.nav
          .class("oa-site-footer-columns")
          .attrs({ "aria-label": "Footer" })
          .children(
            ...SITE_FOOTER_COLUMNS.map((col) =>
              h.div.key(col.heading).class("oa-site-footer-col").children(
                h.h3.class("oa-site-footer-heading").children(col.heading),
                h.ul.class("oa-site-footer-list").children(
                  ...col.links.map((link) => h.li.key(link.label).children(siteLink(h, link, path)))
                )
              )
            )
          )
      ),
      h.div.class("oa-site-footer-bottom").children(
        h.span(SITE_COPYRIGHT),
        h.span(SITE_BOTTOM_NOTE)
      )
    )
  )
