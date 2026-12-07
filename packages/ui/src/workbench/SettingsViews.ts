import { Html } from "effect/ui/html"
import { Badge } from "../Badge.ts"
import { Button, ButtonLink } from "../Button.ts"
import { Icon, type IconName } from "../Icon.ts"
import { Input } from "../Input.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle
} from "../ai/Confirmation.ts"

export const SettingsSectionHeader = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly title: string
    /** Off by default: a section needs a subtitle only when the title can't say it. */
    readonly description?: string | undefined
  }
) =>
  h.div.class("flex flex-col gap-1").children(
    h.h2.class("text-heading font-medium text-primary").children(options.title),
    options.description !== undefined && options.description !== ""
      ? h.p.class("text-xs text-secondary").children(options.description)
      : null
  )

export interface SettingsAccountCardOptions<Msg> {
  readonly initials: string
  readonly label: string
  readonly description?: string | null | undefined
  readonly signedIn: boolean
  readonly showSignInWhenSignedOut?: boolean | undefined
  readonly signInLabel?: string | undefined
  readonly signInIcon?: IconName | undefined
  readonly signInHref?: string | undefined
  readonly signInTestId?: string | undefined
  readonly onSignIn?: Msg | undefined
  readonly signOutLabel?: string | undefined
  readonly signOutIcon?: IconName | undefined
  readonly signOutTestId?: string | undefined
  readonly onSignOut?: Msg | undefined
  readonly testId?: string | undefined
}

export const SettingsAccountCard = <Msg>(
  h: Html.H<Msg>,
  options: SettingsAccountCardOptions<Msg>
) =>
  Item(h, {
    variant: "outline",
    ...(options.testId !== undefined ? { attrs: { "data-testid": options.testId } } : {})
  }).children(
    h.span.class("oa-sidebar-avatar").children(options.initials),
    ItemContent(h, [
      ItemTitle(h, options.label),
      options.description ? ItemDescription(h, options.description) : null
    ]),
    options.signedIn && options.onSignOut !== undefined
      ? ItemActions(h, [
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "xs",
            attrs: {
              ...(options.signOutTestId !== undefined
                ? { "data-testid": options.signOutTestId }
                : {})
            },
            onClick: options.onSignOut,
            children: options.signOutIcon
              ? [
                  Icon(h, { name: options.signOutIcon, size: 12 }),
                  h.span(options.signOutLabel ?? "Log out")
                ]
              : (options.signOutLabel ?? "Log out")
          })
        ])
      : !options.signedIn &&
          options.showSignInWhenSignedOut !== false &&
          (options.onSignIn !== undefined || options.signInHref !== undefined)
        ? ItemActions(h, [
            options.signInHref !== undefined
              ? ButtonLink(h, {
                  href: options.signInHref,
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  attrs: {
                    ...(options.signInTestId !== undefined
                      ? { "data-testid": options.signInTestId }
                      : {})
                  },
                  children: options.signInIcon
                    ? [
                        Icon(h, { name: options.signInIcon, size: 12 }),
                        h.span(options.signInLabel ?? "Log in")
                      ]
                    : (options.signInLabel ?? "Log in")
                })
              : Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  attrs: {
                    ...(options.signInTestId !== undefined
                      ? { "data-testid": options.signInTestId }
                      : {})
                  },
                  ...(options.onSignIn !== undefined ? { onClick: options.onSignIn } : {}),
                  children: options.signInIcon
                    ? [
                        Icon(h, { name: options.signInIcon, size: 12 }),
                        h.span(options.signInLabel ?? "Log in")
                      ]
                    : (options.signInLabel ?? "Log in")
                })
          ])
        : null
  )

export interface SettingsCreditsSummaryCardOptions<Msg> {
  readonly title?: string | undefined
  readonly layout?: "inline" | "hero" | undefined
  readonly showUsdBadge?: boolean | undefined
  readonly usdBadgeActive?: boolean | undefined
  readonly amountDisplay: string
  readonly description: string
  readonly amountTestId: string
  readonly canClaim?: boolean | undefined
  readonly claimLabel?: string | undefined
  readonly claimTestId?: string | undefined
  readonly onClaim?: Msg | undefined
  readonly showRefresh?: boolean | undefined
  readonly refreshWithIcon?: boolean | undefined
  readonly refreshTestId?: string | undefined
  readonly refreshAriaLabel?: string | undefined
  readonly onRefresh?: Msg | undefined
}

export const SettingsCreditsSummaryCard = <Msg>(
  h: Html.H<Msg>,
  options: SettingsCreditsSummaryCardOptions<Msg>
) => {
  const isHero = options.layout === "hero"
  return Item(h, { variant: "outline" }).children(
    isHero ? ItemMedia(h, { icon: "credit-card", size: 16 }) : null,
    ItemContent(h, [
      ItemTitle(
        h,
        options.showUsdBadge
          ? h.span.class("inline-flex flex-wrap items-center gap-2").children(
              h.span(options.title ?? "OpenAgents Credits"),
              Badge(h, {
                color: options.usdBadgeActive ? "success" : "secondary",
                variant: "soft",
                size: "sm",
                children: "USD"
              })
            )
          : (options.title ?? "Usage & Credits")
      ),
      isHero
        ? h.div
            .class(
              "mt-1 text-2xl font-semibold tracking-tight text-primary tabular-nums"
            )
            .attrs({ "data-testid": options.amountTestId })
            .children(options.amountDisplay)
        : null,
      ItemDescription(h, options.description)
    ]),
    ItemActions(h, [
      !isHero
        ? h.span
            .class("text-sm font-semibold text-primary tabular-nums")
            .attrs({ "data-testid": options.amountTestId })
            .children(options.amountDisplay)
        : null,
      options.canClaim && options.onClaim !== undefined
        ? Button(h, {
            color: "primary",
            variant: "solid",
            size: "xs",
            attrs: {
              ...(options.claimTestId !== undefined
                ? { "data-testid": options.claimTestId }
                : {})
            },
            onClick: options.onClaim,
            children: options.claimLabel ?? "Claim $100"
          })
        : null,
      options.showRefresh !== false && options.onRefresh !== undefined
        ? Button(h, {
            color: "secondary",
            variant: "outline",
            size: "xs",
            attrs: {
              ...(options.refreshTestId !== undefined
                ? { "data-testid": options.refreshTestId }
                : {}),
              ...(options.refreshAriaLabel !== undefined
                ? { "aria-label": options.refreshAriaLabel }
                : {})
            },
            onClick: options.onRefresh,
            children: options.refreshWithIcon
              ? [Icon(h, { name: "refresh", size: 12 }), h.span("Refresh")]
              : "Refresh"
          })
        : null
    ])
  )
}
