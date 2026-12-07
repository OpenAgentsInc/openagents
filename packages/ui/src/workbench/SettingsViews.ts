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

export interface SettingsProviderEndpointCardOptions<Msg> {
  readonly cardKey: string
  readonly testId: string
  readonly title: string
  readonly description: string
  readonly statusLabel: string
  readonly statusColor: "secondary" | "success" | "warning" | "danger" | "info"
  readonly statusBadgeTestId: string
  readonly inputValue: string
  readonly inputPlaceholder: string
  readonly inputType?: "password" | "url" | "text" | undefined
  readonly inputAriaLabel: string
  readonly inputTestId: string
  readonly onInput: (value: string) => Msg
  readonly saveLabel: string
  readonly saveDisabled: boolean
  readonly saveTestId: string
  readonly onSave: Msg
  readonly testLabel: string
  readonly testDisabled: boolean
  readonly testTestId: string
  readonly onTest: Msg
  readonly showClear?: boolean | undefined
  readonly clearDisabled?: boolean | undefined
  readonly clearTestId?: string | undefined
  readonly onClear?: Msg | undefined
  readonly metaText?: string | null | undefined
  readonly metaTestId: string
  readonly errorText?: string | null | undefined
  readonly errorTestId: string
}

export const SettingsProviderEndpointCard = <Msg>(
  h: Html.H<Msg>,
  options: SettingsProviderEndpointCardOptions<Msg>
) =>
  h.section
    .key(options.cardKey)
    .class("oa-app-local-card")
    .attrs({ "data-testid": options.testId })
    .children(
      h.div.class("oa-app-local-header").children(
        h.div.class("flex flex-col gap-0.5 min-w-0").children(
          h.div.class("flex items-center gap-2").children(
            h.h3.class("text-sm font-semibold text-primary").children(options.title),
            Badge(h, {
              color: options.statusColor,
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": options.statusBadgeTestId },
              children: options.statusLabel
            })
          ),
          h.p.class("text-xs text-secondary").children(options.description)
        )
      ),
      h.div.class("flex flex-col gap-2 pt-1").children(
        h.div.class("flex items-center gap-2").children(
          h.div.class("flex-1 min-w-0").children(
            Input(h, {
              value: options.inputValue,
              placeholder: options.inputPlaceholder,
              type: options.inputType ?? "password",
              size: "sm",
              variant: "outline",
              ariaLabel: options.inputAriaLabel,
              testId: options.inputTestId,
              onInput: options.onInput
            })
          ),
          Button(h, {
            color: "primary",
            variant: "solid",
            size: "sm",
            disabled: options.saveDisabled,
            attrs: { "data-testid": options.saveTestId },
            onClick: options.onSave,
            children: options.saveLabel
          }),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            disabled: options.testDisabled,
            attrs: { "data-testid": options.testTestId },
            onClick: options.onTest,
            children: options.testLabel
          }),
          options.showClear && options.onClear !== undefined
            ? Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "sm",
                disabled: Boolean(options.clearDisabled),
                attrs: {
                  ...(options.clearTestId !== undefined
                    ? { "data-testid": options.clearTestId }
                    : {})
                },
                onClick: options.onClear,
                children: "Clear"
              })
            : null
        ),
        options.metaText
          ? h.div
              .class("text-xs text-secondary")
              .attrs({ "data-testid": options.metaTestId })
              .children(options.metaText)
          : null,
        options.errorText
          ? h.div
              .class("text-xs text-danger")
              .attrs({ "data-testid": options.errorTestId })
              .children(options.errorText)
          : null
      )
    )
