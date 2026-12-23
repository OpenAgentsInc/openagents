/**
 * Darklit v2 Mode-2 Cloud Account & Lid-Closed `Continue in Cloud` UI Views (Issue 15046).
 *
 * Enforces:
 * - `@openagentsinc/ui` primitives (`ArcadeFrame`, `ArcadeArwesButton`, `ArcadeButton`,
 *   `InlinePair`, `RingGlyph`, `Advanced`).
 * - `"Log in"` / `"Log out"` copy only; USD `$X.XX` credits only; `0` hex literals;
 *   `0` ALL-CAPS labels; `0` rest descriptions; `Button <= 3w`; `<= 35w` inspector;
 *   single solid primary button per view.
 */
import type { Html } from "effect/ui/html"
import {
  Advanced,
  ArcadeArwesButton,
  ArcadeButton,
  ArcadeFrame,
  InlinePair,
  RingGlyph
} from "@openagentsinc/ui"
import type { CloudAccountSummaryView } from "./cloudSource.ts"

export interface RenderCloudAccountSectionProps<Msg> {
  readonly account: CloudAccountSummaryView
  readonly authBusy: boolean
  readonly advancedOpen: boolean
  readonly mirroredCount: number
  readonly sandboxCount: number
  readonly primaryLogin?: boolean | undefined
  readonly showAdvanced?: boolean | undefined
  readonly onLogin: Msg
  readonly onLogout: Msg
  readonly onToggleAdvanced: (open: boolean) => Msg
}

export function renderCloudAccountSection<Msg>(
  h: Html.H<Msg>,
  props: RenderCloudAccountSectionProps<Msg>
) {
  const { account } = props
  if (!account.loggedIn) {
    const loginBtn = props.primaryLogin
      ? ArcadeArwesButton(h, {
          size: "sm",
          loading: props.authBusy,
          onClick: props.onLogin,
          testId: "pm-cloud-login-button",
          internalSquareSize: 8,
          attrs: { "data-variant": "solid" },
          label: props.authBusy ? "Logging in" : "Log in"
        })
      : ArcadeButton(h, {
          preset: "hud",
          size: "sm",
          loading: props.authBusy,
          onClick: props.onLogin,
          testId: "pm-cloud-login-button",
          attrs: { "data-variant": "ghost" },
          text: props.authBusy ? "Logging in" : "Log in"
        })

    return ArcadeFrame(h, {
      key: "cloud-account-logged-out",
      alwaysShowBackground: true,
      internalSquareSize: 12,
      className: "pm-arcade-panel",
      testId: "pm-cloud-account-card",
      children: h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              gap: "8px",
              minWidth: "0"
            })
            .children(
              RingGlyph(h, { state: "idle", size: 10, decorative: true }),
              InlinePair(h, {
                primary: "Cloud sync",
                muted: "Off"
              })
            ),
          loginBtn
        )
    })
  }

  const vaultMeta = account.e2eeVaultUnlocked
    ? `${account.usdCreditsFormatted} · Encrypted`
    : account.usdCreditsFormatted

  return ArcadeFrame(h, {
    key: "cloud-account-logged-in",
    alwaysShowBackground: true,
    internalSquareSize: 12,
    className: "pm-arcade-panel",
    testId: "pm-cloud-account-card",
    children: [
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px"
        })
        .children(
          h.div
            .style({
              display: "flex",
              alignItems: "center",
              gap: "8px",
              minWidth: "0"
            })
            .children(
              RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
              InlinePair(h, {
                primary: account.email || account.label || "Cloud",
                muted: vaultMeta
              })
            ),
          ArcadeButton(h, {
            preset: "hud",
            size: "sm",
            disabled: props.authBusy,
            onClick: props.onLogout,
            testId: "pm-cloud-logout-button",
            attrs: { "data-variant": "ghost" },
            text: "Log out"
          })
        ),
      props.showAdvanced !== false
        ? Advanced(h, {
            key: "cloud-account-advanced",
            label: "Advanced",
            open: props.advancedOpen,
            onOpenChange: props.onToggleAdvanced,
            testId: "pm-cloud-advanced",
            children: h.div
              .style({
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: "8px",
                paddingTop: "8px"
              })
              .children(
                InlinePair(h, {
                  primary: "Mirrored",
                  muted: `${props.mirroredCount}`
                }),
                InlinePair(h, {
                  primary: "Sandboxes",
                  muted: `${props.sandboxCount}`
                })
              )
          })
        : null
    ]
  })
}

export interface RenderContinueInCloudBannerProps<Msg> {
  readonly hostName: string
  readonly continuing: boolean
  readonly suppressPrimary?: boolean | undefined
  readonly continuedConversationId?: string | undefined
  readonly onContinueInCloud: Msg
  readonly onOpenCloudThread?: Msg | undefined
}

export function renderContinueInCloudBanner<Msg>(
  h: Html.H<Msg>,
  props: RenderContinueInCloudBannerProps<Msg>
) {
  const allowPrimary = props.suppressPrimary !== true

  if (props.continuedConversationId && props.onOpenCloudThread !== undefined) {
    return h.div
      .attrs({ "data-testid": "pm-continue-cloud-banner" })
      .style({
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "12px",
        padding: "10px 16px",
        borderBottom: "1px solid var(--oa-hairline-subtle)",
        background: "var(--oa-void-elevated)"
      })
      .children(
        h.div
          .style({
            display: "flex",
            alignItems: "center",
            gap: "8px",
            minWidth: "0"
          })
          .children(
            RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
            InlinePair(h, {
              primary: props.hostName,
              muted: "Cloud active"
            })
          ),
        allowPrimary
          ? ArcadeArwesButton(h, {
              size: "sm",
              onClick: props.onOpenCloudThread,
              testId: "pm-open-cloud-thread-button",
              internalSquareSize: 8,
              attrs: { "data-variant": "solid" },
              label: "Open Cloud"
            })
          : ArcadeButton(h, {
              preset: "hud",
              size: "sm",
              onClick: props.onOpenCloudThread,
              testId: "pm-open-cloud-thread-button",
              attrs: { "data-variant": "ghost" },
              text: "Open Cloud"
            })
      )
  }

  return h.div
    .attrs({ "data-testid": "pm-continue-cloud-banner" })
    .style({
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "12px",
      padding: "10px 16px",
      borderBottom: "1px solid var(--oa-hairline-subtle)",
      background: "var(--oa-void-elevated)"
    })
    .children(
      h.div
        .style({
          display: "flex",
          alignItems: "center",
          gap: "8px",
          minWidth: "0"
        })
        .children(
          RingGlyph(h, { state: "idle", size: 10, decorative: true }),
          InlinePair(h, {
            primary: props.hostName,
            muted: "Sleeping"
          })
        ),
      h.div.style({ flexShrink: "0" }).children(
        allowPrimary
          ? ArcadeArwesButton(h, {
              size: "sm",
              loading: props.continuing,
              onClick: props.onContinueInCloud,
              testId: "pm-continue-in-cloud-button",
              internalSquareSize: 8,
              attrs: { "data-variant": "solid" },
              label: props.continuing ? "Starting" : "Continue in Cloud"
            })
          : ArcadeButton(h, {
              preset: "hud",
              size: "sm",
              loading: props.continuing,
              onClick: props.onContinueInCloud,
              testId: "pm-continue-in-cloud-button",
              attrs: { "data-variant": "ghost" },
              text: props.continuing ? "Starting" : "Continue in Cloud"
            })
      )
    )
}
