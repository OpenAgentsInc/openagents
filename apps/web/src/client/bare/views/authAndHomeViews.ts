import { Html } from "effect/ui/html"
import {
  formatCreditExpiryRemaining,
  formatUsdCredits,
  STARTER_CREDIT_DOLLARS,
  STARTER_CREDIT_EXPIRY_DAYS,
  STARTER_GITHUB_MIN_AGE_DAYS
} from "@openagentsinc/shared/credits.ts"
import { Alert } from "@openagentsinc/ui/primitives"
import { Badge } from "@openagentsinc/ui/primitives"
import { Button } from "@openagentsinc/ui/primitives"
import { Icon } from "@openagentsinc/ui/icons"
import { Input } from "@openagentsinc/ui/primitives"
import { LoadingIndicator } from "@openagentsinc/ui/primitives"
import { Select } from "@openagentsinc/ui/primitives"
import { type BareModel } from "../schemas.ts"
import {
  formatContextK,
  formatLocalBytes,
  formatLocalEta,
  formatLocalHardwareSummary,
  formatLocalSpeed
} from "../helpers.ts"
import { BareMsg } from "../msg.ts"
import { isElectronLocalModelHost } from "../bridge.ts"

export const OpenAgentsMark = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .class("lw-mark")
    .attrs({
      viewBox: "0 0 64 64",
      width: "22",
      height: "22",
      fill: "none",
      "aria-hidden": "true",
      "data-no-autosize": "true"
    })
    .children(
      h.rect.attrs({ width: "64", height: "64", rx: "14", fill: "#000000" }),
      h.path.attrs({
        d: "M22 18a18 18 0 1 0 20 0",
        fill: "none",
        stroke: "#ffffff",
        "stroke-width": "5",
        "stroke-linecap": "round"
      }),
      h.path.attrs({
        d: "M32 10v22",
        fill: "none",
        stroke: "#ffffff",
        "stroke-width": "5",
        "stroke-linecap": "round"
      })
    )

export const GoogleMark = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .class("si-mark")
    .attrs({
      viewBox: "0 0 24 24",
      fill: "none",
      "aria-hidden": "true",
      "data-no-autosize": "true"
    })
    .children(
      h.g.attr("transform", "translate(1.575 2) scale(1.25)").children(
        h.path.attrs({
          "fill-rule": "evenodd",
          "clip-rule": "evenodd",
          d: "M16.18 8.1818C16.18 7.61453 16.1291 7.06908 16.0345 6.54544H8.5V9.63999H12.8055C12.62 10.64 12.0564 11.4873 11.2091 12.0545V14.0618H13.7945C15.3073 12.6691 16.18 10.6182 16.18 8.1818Z",
          fill: "#4285F4"
        }),
        h.path.attrs({
          "fill-rule": "evenodd",
          "clip-rule": "evenodd",
          d: "M8.49992 16C10.6599 16 12.4708 15.2836 13.7945 14.0618L11.209 12.0545C10.4926 12.5345 9.57629 12.8182 8.49992 12.8182C6.41629 12.8182 4.65265 11.4109 4.02356 9.51999H1.35083V11.5927C2.66719 14.2073 5.37265 16 8.49992 16Z",
          fill: "#34A853"
        }),
        h.path.attrs({
          "fill-rule": "evenodd",
          "clip-rule": "evenodd",
          d: "M4.02364 9.52001C3.86364 9.04001 3.77273 8.52729 3.77273 8.00001C3.77273 7.47274 3.86364 6.96001 4.02364 6.48001V4.40729H1.35091C0.809091 5.48729 0.5 6.70911 0.5 8.00001C0.5 9.29092 0.809091 10.5127 1.35091 11.5927L4.02364 9.52001Z",
          fill: "#FBBC05"
        }),
        h.path.attrs({
          "fill-rule": "evenodd",
          "clip-rule": "evenodd",
          d: "M8.49992 3.18182C9.67447 3.18182 10.729 3.58545 11.5581 4.37818L13.8526 2.08364C12.4672 0.792727 10.6563 0 8.49992 0C5.37265 0 2.66719 1.79273 1.35083 4.40727L4.02356 6.48C4.65265 4.58909 6.41629 3.18182 8.49992 3.18182Z",
          fill: "#EA4335"
        })
      )
    )

export const AppleMark = <Msg>(h: Html.H<Msg>) =>
  h.svg
    .class("si-mark")
    .attrs({
      viewBox: "0 0 24 24",
      fill: "currentColor",
      "aria-hidden": "true",
      "data-no-autosize": "true"
    })
    .children(
      h.g.attr("transform", "translate(3.86 0) scale(0.02)").children(
        h.path.attr(
          "d",
          "M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z"
        )
      )
    )

export const getBareAccountInitials = (who: string): string => {
  const cleaned = who.trim()
  if (cleaned.length === 0) return "OA"
  const parts = cleaned.split(/[\s@._-]+/).filter((p) => p.length > 0)
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase()
  }
  return cleaned.slice(0, 2).toUpperCase()
}

export const renderClaimCreditsGate = (h: Html.H<BareMsg>, model: BareModel) => {
  const cr = model.credits
  const expiryText = formatCreditExpiryRemaining(cr.nearestExpiryMs)
  const busy = model.creditsClaimBusy

  return h.main
    .class("lw-page")
    .attrs({ "data-testid": "bare-claim-credits-gate" })
    .children(
      h.div.class("lw-card").children(
        h.div.class("lw-brand").children(
          OpenAgentsMark(h),
          h.span.class("lw-brand-name").children("OpenAgents")
        ),
        h.h1
          .class("m-0 text-[22px] font-semibold tracking-tight text-primary")
          .attrs({ "data-testid": "bare-claim-heading" })
          .children(`Claim $${STARTER_CREDIT_DOLLARS} of credits`),
        h.p.class("m-0 text-[13px] leading-relaxed text-secondary").children(
          `Connect your GitHub account to claim $${STARTER_CREDIT_DOLLARS} in OpenAgents credits (limited to the first ${cr.starterClaimsCap} open beta testers). One $${STARTER_CREDIT_DOLLARS} batch per GitHub account (accounts must be at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old). Credits expire after ${STARTER_CREDIT_EXPIRY_DAYS} days.`
        ),
        !cr.starterClaimed
          ? h.div
              .class("flex items-center justify-between rounded-lg border border-subtle px-3 py-1.5 text-xs text-secondary")
              .attrs({ "data-testid": "bare-claim-spots-status" })
              .children(
                h.span.children("Open beta grant pool"),
                h.span.class("font-mono text-primary tabular-nums").children(
                  cr.starterCapReached
                    ? `0 of ${cr.starterClaimsCap} spots left`
                    : `${cr.starterClaimsRemaining} of ${cr.starterClaimsCap} spots left`
                )
              )
          : null,

        model.creditsClaimError !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              title: "Cannot claim credits",
              description: model.creditsClaimError,
              attrs: { "data-testid": "bare-claim-error" }
            })
          : model.creditsClaimInfo !== null
            ? Alert(h, {
                color: "info",
                variant: "soft",
                title: "Credits",
                description: model.creditsClaimInfo,
                attrs: { "data-testid": "bare-claim-info" }
              })
            : null,

        cr.starterClaimed && cr.balanceUsdMicros > 0
          ? h.div.class("flex flex-col gap-2.5").children(
              h.div.class("flex items-center justify-between rounded-lg border border-subtle px-3 py-2.5").children(
                h.span.class("font-mono text-[18px] font-semibold text-primary tabular-nums").children(
                  formatUsdCredits(cr.balanceUsdMicros)
                ),
                expiryText
                  ? h.span.class("text-xs text-tertiary").children(`Expires · ${expiryText}`)
                  : null
              ),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "lg",
                block: true,
                className: "lw-primary",
                attrs: { "data-testid": "bare-claim-continue-btn" },
                onClick: BareMsg.CreditsClickedSkip() as BareMsg,
                children: "Start coding"
              })
            )
          : cr.starterCapReached
            ? h.div.class("flex flex-col gap-2").children(
                Alert(h, {
                  color: "warning",
                  variant: "soft",
                  title: `All ${cr.starterClaimsCap} open beta spots claimed`,
                  description: `The first ${cr.starterClaimsCap} testers have claimed this $${STARTER_CREDIT_DOLLARS} open beta batch. Follow @OpenAgentsInc for the next batch.`,
                  attrs: { "data-testid": "bare-claim-cap-reached" }
                }),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "lg",
                  block: true,
                  className: "lw-primary",
                  attrs: { "data-testid": "bare-claim-skip-btn" },
                  onClick: BareMsg.CreditsClickedSkip() as BareMsg,
                  children: "Continue to app"
                })
              )
          : !cr.githubConnected
            ? h.div.class("flex flex-col gap-2").children(
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "lg",
                  block: true,
                  disabled: busy,
                  className: "lw-primary",
                  attrs: { "data-testid": "bare-claim-connect-github-btn" },
                  onClick: BareMsg.CreditsClickedConnectGitHub() as BareMsg,
                  children: busy
                    ? "Opening GitHub…"
                    : `Connect GitHub to claim $${STARTER_CREDIT_DOLLARS}`
                }),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "md",
                  block: true,
                  disabled: busy,
                  attrs: { "data-testid": "bare-claim-refresh-btn" },
                  onClick: BareMsg.CreditsClickedRefresh() as BareMsg,
                  children: "I connected GitHub — Refresh"
                }),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "sm",
                  block: true,
                  attrs: { "data-testid": "bare-claim-skip-btn" },
                  onClick: BareMsg.CreditsClickedSkip() as BareMsg,
                  children: "Skip for now"
                })
              )
            : cr.githubAlreadyClaimedByOther
              ? h.div.class("flex flex-col gap-2").children(
                  Alert(h, {
                    color: "warning",
                    variant: "soft",
                    title: "GitHub account already claimed",
                    description: `GitHub account @${cr.githubLogin ?? "connected"} has already claimed its $${STARTER_CREDIT_DOLLARS} credit batch.`,
                    attrs: { "data-testid": "bare-claim-already-used" }
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "md",
                    block: true,
                    disabled: busy,
                    attrs: { "data-testid": "bare-claim-refresh-btn" },
                    onClick: BareMsg.CreditsClickedRefresh() as BareMsg,
                    children: "Refresh status"
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "sm",
                    block: true,
                    attrs: { "data-testid": "bare-claim-skip-btn" },
                    onClick: BareMsg.CreditsClickedSkip() as BareMsg,
                    children: "Continue to app"
                  })
                )
              : cr.githubAccountTooNew
                ? h.div.class("flex flex-col gap-2").children(
                    Alert(h, {
                      color: "warning",
                      variant: "soft",
                      title: `GitHub account must be ${STARTER_GITHUB_MIN_AGE_DAYS}+ days old`,
                      description:
                        cr.githubAccountAgeDays !== null
                          ? `GitHub account @${cr.githubLogin ?? ""} is ${cr.githubAccountAgeDays} day${cr.githubAccountAgeDays === 1 ? "" : "s"} old. Starter credits require an account at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old.`
                          : `Starter credits require a GitHub account at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old.`,
                      attrs: { "data-testid": "bare-claim-too-new" }
                    }),
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "sm",
                      block: true,
                      attrs: { "data-testid": "bare-claim-skip-btn" },
                      onClick: BareMsg.CreditsClickedSkip() as BareMsg,
                      children: "Continue to app"
                    })
                  )
                : h.div.class("flex flex-col gap-2").children(
                    h.div.class("flex items-center justify-between rounded-lg border border-subtle px-3 py-2 text-xs text-secondary").children(
                      h.span.children(`GitHub: @${cr.githubLogin ?? "connected"}`),
                      h.span.class("font-mono text-primary").children(`$${STARTER_CREDIT_DOLLARS}.00 · ${STARTER_CREDIT_EXPIRY_DAYS}d`)
                    ),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "lg",
                      block: true,
                      disabled: busy,
                      className: "lw-primary",
                      attrs: { "data-testid": "bare-claim-submit-btn" },
                      onClick: BareMsg.CreditsClickedClaim() as BareMsg,
                      children: busy
                        ? "Claiming credits…"
                        : `Claim $${STARTER_CREDIT_DOLLARS} of credits`
                    }),
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "sm",
                      block: true,
                      attrs: { "data-testid": "bare-claim-skip-btn" },
                      onClick: BareMsg.CreditsClickedSkip() as BareMsg,
                      children: "Skip for now"
                    })
                  )
      )
    )
}

export const renderLoginGate = (h: Html.H<BareMsg>, model: BareModel) => {
  const pending = model.loginPendingAction
  const anyBusy = pending !== "none"
  const subtitle =
    model.loginScreen === "code"
      ? "Enter the 6-digit code we sent to your email"
      : "Log in or create an account"
  const showLocalOnlyOption = isElectronLocalModelHost()

  return h.main
    .class("lw-page")
    .attrs({ "data-testid": "bare-login-gate" })
    .children(
      h.section.class("lw-box").children(
        h.header.class("lw-head").children(
          h.div
            .class("lw-brand")
            .attrs({ "data-testid": "login-brand" })
            .children(OpenAgentsMark(h), h.span("OpenAgents")),
          h.p.class("lw-sub").children(subtitle)
        ),

        model.loginError !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              title: "Could not log in",
              description: model.loginError,
              attrs: { "data-testid": "login-error" }
            })
          : model.loginInfo !== null
            ? Alert(h, {
                color: "info",
                variant: "soft",
                title: "Code sent",
                description: model.loginInfo,
                attrs: { "data-testid": "login-info" }
              })
            : null,

        model.loginScreen === "code"
          ? h.div.class("flex flex-col gap-[10px]").children(
              model.loginSentEmail.length > 0
                ? h.p.class("lw-sub").children(`Sent to ${model.loginSentEmail}`)
                : null,
              Input(h, {
                value: model.loginCode,
                placeholder: "6-digit code",
                type: "text",
                name: "code",
                variant: "outline",
                size: "lg",
                invalid: model.loginError !== null,
                disabled: anyBusy,
                className: "lw-input",
                ariaLabel: "6-digit code",
                testId: "login-code-input",
                attrs: {
                  autocomplete: "one-time-code",
                  inputmode: "numeric",
                  maxlength: "6"
                },
                onInput: (value) => BareMsg.LoginCodeChanged({ value }),
                onKeyDown: (evt) =>
                  evt.key === "Enter" && !evt.composing
                    ? BareMsg.LoginSubmittedCode()
                    : undefined
              }),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "lg",
                block: true,
                disabled: anyBusy,
                className: "lw-primary",
                attrs: { "data-testid": "login-submit-code" },
                onClick: BareMsg.LoginSubmittedCode(),
                children:
                  pending === "verify"
                    ? [LoadingIndicator(h, { size: 14 }), h.span("Verifying…")]
                    : h.span("Verify code")
              }),
              h.div.class("lw-aux").children(
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "sm",
                  disabled: anyBusy,
                  className: "lw-ghost-btn",
                  attrs: { "data-testid": "login-resend-btn" },
                  onClick: BareMsg.LoginClickedResend(),
                  children: pending === "resend" ? "Sending…" : "Resend code"
                }),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "sm",
                  disabled: anyBusy,
                  className: "lw-ghost-btn",
                  attrs: { "data-testid": "login-change-email-btn" },
                  onClick: BareMsg.LoginClickedChangeEmail(),
                  children: "Change email"
                })
              )
            )
          : h.div.class("flex flex-col gap-[10px]").children(
              h.div.class("lw-oauth").children(
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "lg",
                  block: true,
                  disabled: anyBusy,
                  className: "lw-oauth-btn",
                  attrs: { "data-testid": "login-oauth-google" },
                  onClick: BareMsg.LoginClickedOAuth({ provider: "GoogleOAuth" }),
                  children:
                    pending === "google"
                      ? [LoadingIndicator(h, { size: 14 }), h.span("Continue with Google")]
                      : [GoogleMark(h), h.span("Continue with Google")]
                }),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "lg",
                  block: true,
                  disabled: anyBusy,
                  className: "lw-oauth-btn",
                  attrs: { "data-testid": "login-oauth-apple" },
                  onClick: BareMsg.LoginClickedOAuth({ provider: "AppleOAuth" }),
                  children:
                    pending === "apple"
                      ? [LoadingIndicator(h, { size: 14 }), h.span("Continue with Apple")]
                      : [AppleMark(h), h.span("Continue with Apple")]
                })
              ),
              h.div.class("lw-or").children("OR"),
              Input(h, {
                value: model.loginEmail,
                placeholder: "Email address",
                type: "email",
                name: "email",
                variant: "outline",
                size: "lg",
                invalid: model.loginError !== null,
                disabled: anyBusy,
                className: "lw-input",
                ariaLabel: "Email address",
                testId: "login-email-input",
                attrs: {
                  autocomplete: "email",
                  inputmode: "email"
                },
                onInput: (value) => BareMsg.LoginEmailChanged({ value }),
                onKeyDown: (evt) =>
                  evt.key === "Enter" && !evt.composing
                    ? BareMsg.LoginSubmittedEmail()
                    : undefined
              }),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "lg",
                block: true,
                disabled: anyBusy,
                className: "lw-primary",
                attrs: { "data-testid": "login-submit-email" },
                onClick: BareMsg.LoginSubmittedEmail(),
                children:
                  pending === "email"
                    ? [LoadingIndicator(h, { size: 14 }), h.span("Sending code…")]
                    : h.span("Continue")
              })
            ),
        showLocalOnlyOption
          ? h.div.class("lw-local-only-wrap").children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                disabled: anyBusy,
                className: "lw-local-only-link",
                attrs: { "data-testid": "bare-local-only-btn" },
                onClick: BareMsg.LoginClickedUseLocally(),
                children: "Skip sign-in and use local only"
              })
            )
          : null
      )
    )
}

export const renderLocalOnlyHomeWidget = (h: Html.H<BareMsg>, model: BareModel) => {
  const lm = model.localModel
  const hw = lm?.hardware ?? null
  const activeVariant =
    lm !== null
      ? (lm.variants.find((v) => v.id === lm.activeVariantId) ?? lm.variants[0] ?? null)
      : null
  const dlMatchesActive = lm !== null && activeVariant !== null && lm.download.variantId === activeVariant.id
  const isDownloading =
    activeVariant?.state === "downloading" ||
    (dlMatchesActive && lm !== null && lm.download.phase === "downloading")
  const isVerifying =
    activeVariant?.state === "verifying" ||
    (dlMatchesActive && lm !== null && lm.download.phase === "verifying")
  const isPaused =
    !isDownloading &&
    !isVerifying &&
    (activeVariant?.state === "paused" ||
      (dlMatchesActive && lm !== null && lm.download.phase === "paused"))
  const showProgress = isDownloading || isVerifying || isPaused
  const dsparkBusy =
    lm !== null &&
    (lm.dspark.state === "downloading" ||
      lm.dspark.state === "verifying" ||
      (lm.download.variantId === "dspark-mtp" &&
        (lm.download.phase === "downloading" || lm.download.phase === "verifying")))

  const variantDownloadedBytes =
    dlMatchesActive && lm !== null
      ? lm.download.downloadedBytes
      : (activeVariant?.downloadedBytes ?? 0)
  const variantTotalBytes =
    dlMatchesActive && lm !== null
      ? lm.download.totalBytes
      : (activeVariant?.expectedBytes ?? 0)
  const progressPct =
    dlMatchesActive && lm !== null
      ? Math.max(
          0,
          Math.min(100, Math.round(isVerifying ? lm.download.verifyPct : lm.download.pct))
        )
      : variantTotalBytes > 0
        ? Math.max(0, Math.min(100, Math.round((variantDownloadedBytes / variantTotalBytes) * 100)))
        : 0
  const etaText = dlMatchesActive && lm !== null ? formatLocalEta(lm.download.etaSeconds) : ""
  const progressMeta = isVerifying
    ? `Checking SHA-256 integrity… ${progressPct}%`
    : isPaused
      ? `${formatLocalBytes(variantDownloadedBytes)} of ${formatLocalBytes(variantTotalBytes)} downloaded · resumable`
      : `${formatLocalBytes(variantDownloadedBytes)} / ${formatLocalBytes(variantTotalBytes)}${lm && lm.download.bytesPerSec > 0 ? ` · ${formatLocalSpeed(lm.download.bytesPerSec)}` : ""}${etaText ? ` · ETA ${etaText}` : ""}`

  const hwProbed = hw !== null && hw.probed
  const hwSupported = hwProbed && hw.supported
  const activeError = model.localModelError ?? activeVariant?.error ?? null
  const needsHfToken =
    lm !== null &&
    activeVariant !== null &&
    activeVariant.requiresHFToken &&
    !lm.hfTokenConfigured &&
    !activeVariant.installed
  const downloadDisabled =
    !hwSupported ||
    activeVariant === null ||
    !activeVariant.supportedOnHardware ||
    activeVariant.isCustom ||
    needsHfToken ||
    dsparkBusy ||
    model.localModelActionBusy

  const step1State: "done" | "active" | "pending" = hwSupported ? "done" : "active"
  const step2State: "done" | "active" | "pending" = hwSupported ? "active" : "pending"
  const step3State: "done" | "active" | "pending" = "pending"

  const variantItems =
    lm !== null
      ? lm.variants.map((v) => {
          const sizeText = v.expectedBytes > 0 ? formatLocalBytes(v.expectedBytes) : "Local file"
          const floorText = `${v.minRamGB} GB Mac / ${v.minVramGB} GB CUDA`
          const readySuffix = v.installed ? " · Ready" : ""
          return {
            value: v.id,
            label: `${v.name} · ${sizeText} · ${floorText}${readySuffix}`
          }
        })
      : []

  const heading = !hwProbed
    ? "Checking local hardware…"
    : !hwSupported
      ? "Local model unavailable on this device"
      : isVerifying
        ? "Verifying model weights…"
        : isDownloading
          ? "Downloading local weights"
          : isPaused
            ? "Download paused"
            : "Set up local Inkling 2 Mini"

  const subtitle = !hwProbed
    ? "Detecting your GPU, memory, and available disk space."
    : !hwSupported
      ? "Local inference requires Apple Silicon with ≥ 12 GB unified memory or an NVIDIA GPU with ≥ 8 GB VRAM."
      : isVerifying
        ? "Confirming SHA-256 integrity before starting the local inference engine."
        : isDownloading
          ? "Weights are downloaded once and cached locally. You can pause and resume anytime."
          : isPaused
            ? "Progress is saved on disk. Resume whenever you're ready to finish setup."
            : "Download the weights once to code privately and offline on your machine."

  const freeDiskLabel =
    hw !== null && hw.freeDiskBytes > 0 ? `${formatLocalBytes(hw.freeDiskBytes)} free` : null
  const ctxLabel = lm !== null ? formatContextK(lm.effectiveContextTokens) : "32K ctx"
  const sizeLabel =
    activeVariant && activeVariant.expectedBytes > 0
      ? formatLocalBytes(activeVariant.expectedBytes)
      : null
  const shortVariantName =
    activeVariant !== null
      ? activeVariant.name.replace(/\s*\([^)]*\)\s*$/, "").trim() || activeVariant.name
      : "Inkling 2 Mini"

  const renderStep = (
    num: string,
    label: string,
    state: "done" | "active" | "pending"
  ) =>
    h.div
      .class("oa-bare-local-setup-step")
      .attrs({ "data-step-state": state })
      .children(
        h.span
          .class("oa-bare-local-setup-step-dot")
          .children(state === "done" ? Icon(h, { name: "check", size: 11 }) : num),
        h.span(label)
      )

  return h.div
    .key("bare-home-local-stage")
    .class("oa-bare-home-stage")
    .attrs({ "data-testid": "bare-home-local-stage" })
    .children(
      h.section
        .class("oa-bare-local-setup")
        .attrs({
          "data-testid": "bare-home-local-setup",
          "data-setup-phase": !hwProbed
            ? "probing"
            : !hwSupported
              ? "unsupported"
              : isVerifying
                ? "verifying"
                : isDownloading
                  ? "downloading"
                  : isPaused
                    ? "paused"
                    : "ready_to_download"
        })
        .children(
          // Guided 3-step progress rail
          h.div
            .class("oa-bare-local-setup-steps")
            .attrs({ "data-testid": "bare-home-local-steps", "aria-label": "Local setup steps" })
            .children(
              renderStep("1", "Hardware", step1State),
              h.span
                .class("oa-bare-local-setup-step-line")
                .attrs({ "data-done": step1State === "done" ? "true" : "false", "aria-hidden": "true" }),
              renderStep("2", "Download", step2State),
              h.span
                .class("oa-bare-local-setup-step-line")
                .attrs({ "data-done": "false", "aria-hidden": "true" }),
              renderStep("3", "Start coding", step3State)
            ),

          // Title + cost badge + concise guidance
          h.div.class("oa-bare-local-setup-head").children(
            h.div.class("oa-bare-local-setup-title-row").children(
              h.h2
                .class("oa-bare-local-setup-title")
                .attrs({ "data-testid": "bare-home-local-title" })
                .children(heading),
              Badge(h, {
                color: "secondary",
                variant: "soft",
                size: "sm",
                pill: true,
                attrs: { "data-testid": "bare-home-local-cost-badge" },
                children: "$0.00 Local"
              })
            ),
            h.p.class("oa-bare-local-setup-sub").children(subtitle)
          ),

          // Hardware summary row
          !hwProbed
            ? h.div
                .class("oa-bare-local-hw-row")
                .attrs({ "data-testid": "bare-home-local-hardware" })
                .children(
                  h.div.class("flex items-center gap-2 min-w-0").children(
                    LoadingIndicator(h, { size: 13, label: "Checking hardware" }),
                    h.span.class("text-xs text-secondary").children("Probing GPU and unified memory…")
                  )
                )
            : hwSupported && hw !== null
              ? h.div
                  .class("oa-bare-local-hw-row")
                  .attrs({ "data-testid": "bare-home-local-hardware" })
                  .children(
                    h.div.class("flex items-center gap-2 min-w-0").children(
                      Icon(h, { name: "laptop", size: 14 }),
                      h.span
                        .class("text-xs text-primary truncate")
                        .children(formatLocalHardwareSummary(hw))
                    ),
                    Badge(h, {
                      color: "success",
                      variant: "soft",
                      size: "sm",
                      pill: true,
                      children: "Compatible"
                    })
                  )
              : Alert(h, {
                  color: "warning",
                  variant: "soft",
                  title: hw && hw.deviceName ? `Detected: ${hw.deviceName}` : "Hardware requirement not met",
                  description:
                    hw?.reason && hw.reason.trim().length > 0
                      ? hw.reason
                      : "Sign in to use cloud models, or import a compatible local .gguf file.",
                  attrs: { "data-testid": "bare-home-local-unsupported" }
                }),

          // Active download / verify / paused progress panel OR model details & variant selector
          hwSupported && showProgress
            ? h.div
                .class("oa-bare-local-setup-panel")
                .attrs({ "data-testid": "bare-home-local-progress" })
                .children(
                  h.div.class("oa-bare-local-setup-progress-head").children(
                    h.div.class("flex items-center gap-2 text-xs font-medium text-primary").children(
                      isPaused
                        ? Icon(h, { name: "download", size: 13 })
                        : LoadingIndicator(h, {
                            size: 13,
                            label: isVerifying ? "Verifying weights" : "Downloading weights"
                          }),
                      h.span(
                        isVerifying
                          ? "Verifying SHA-256"
                          : isPaused
                            ? "Paused"
                            : activeVariant?.name ?? "Inkling 2 Mini"
                      )
                    ),
                    h.span
                      .class("oa-bare-local-setup-progress-pct")
                      .attrs({ "data-testid": "bare-home-local-progress-pct" })
                      .children(`${progressPct}%`)
                  ),
                  h.div
                    .class("oa-bare-local-setup-progress-track")
                    .attrs({
                      role: "progressbar",
                      "aria-valuemin": "0",
                      "aria-valuemax": "100",
                      "aria-valuenow": String(progressPct),
                      "aria-label": isVerifying ? "Verification progress" : "Download progress"
                    })
                    .children(
                      h.div
                        .class("oa-bare-local-progress-fill")
                        .style({ width: `${progressPct}%` })
                    ),
                  h.div
                    .class("oa-bare-local-progress-meta")
                    .attrs({ "data-testid": "bare-home-local-progress-meta" })
                    .children(progressMeta)
                )
            : hwSupported && activeVariant !== null && lm !== null
              ? h.div
                  .class("oa-bare-local-setup-panel")
                  .attrs({ "data-testid": "bare-home-local-model-card" })
                  .children(
                    h.div.class("oa-bare-local-setup-meta-row").children(
                      h.span.class("text-xs font-medium text-primary").children(activeVariant.name),
                      sizeLabel !== null
                        ? h.span.class("font-mono text-xs text-secondary tabular-nums").children(sizeLabel)
                        : null
                    ),
                    h.div.class("oa-bare-local-setup-specs").children(
                      h.span(activeVariant.quantization || "GGUF"),
                      h.span("·"),
                      h.span(ctxLabel || "32K ctx"),
                      ...(freeDiskLabel !== null ? [h.span("·"), h.span(freeDiskLabel)] : []),
                      h.span("·"),
                      h.span("SHA-256 verified")
                    ),
                    variantItems.length > 1
                      ? Select(h, {
                          key: "bare-home-local-variant-select",
                          props: {
                            value: lm.activeVariantId,
                            items: variantItems,
                            size: "sm",
                            variant: "outline",
                            block: true,
                            ariaLabel: "Choose local model variant",
                            testId: "bare-home-local-variant-select"
                          },
                          onEmit: {
                            Picked: ({ value }) =>
                              BareMsg.LocalModelSelectedVariant({ variantId: value })
                          }
                        })
                      : null,
                    !activeVariant.supportedOnHardware && activeVariant.hardwareReason.length > 0
                      ? h.p.class("text-xs text-tertiary").children(activeVariant.hardwareReason)
                      : null
                  )
              : null,

          // Inline Hugging Face token prompt if a gated variant is selected
          hwSupported && needsHfToken
            ? h.div
                .class("oa-bare-local-setup-hf")
                .attrs({ "data-testid": "bare-home-local-hf-prompt" })
                .children(
                  h.span
                    .class("text-xs text-secondary")
                    .children("This variant requires a Hugging Face read token:"),
                  h.div.class("oa-bare-local-setup-hf-row").children(
                    h.div.class("flex-1 min-w-0").children(
                      Input(h, {
                        value: model.localModelHfTokenDraft,
                        placeholder: "hf_…",
                        type: "password",
                        size: "sm",
                        variant: "outline",
                        ariaLabel: "Hugging Face read token",
                        testId: "bare-home-local-hf-input",
                        onInput: (value) => BareMsg.LocalModelHfTokenDraftChanged({ value })
                      })
                    ),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      disabled:
                        model.localModelActionBusy || model.localModelHfTokenDraft.trim().length === 0,
                      attrs: { "data-testid": "bare-home-local-hf-save" },
                      onClick: BareMsg.LocalModelClickedSaveHfToken(),
                      children: "Save token"
                    })
                  )
                )
            : null,

          // Error notice if a download or verification failed
          activeError !== null
            ? Alert(h, {
                color: "danger",
                variant: "soft",
                title: "Download interrupted",
                description: activeError,
                actions: Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  onClick: BareMsg.LocalModelDismissedError(),
                  children: "Dismiss"
                }),
                attrs: { "data-testid": "bare-home-local-error" }
              })
            : null,

          // Primary CTA row
          !hwProbed
            ? null
            : !hwSupported
              ? h.div.class("oa-bare-local-setup-actions").children(
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "md",
                    block: true,
                    attrs: { "data-testid": "bare-home-local-signin-primary-btn" },
                    onClick: BareMsg.RequestedSignInFromLocalOnly(),
                    children: "Sign in for cloud models"
                  })
                )
              : isDownloading
                ? h.div.class("oa-bare-local-setup-actions").children(
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "md",
                      attrs: { "data-testid": "bare-home-local-pause-btn" },
                      onClick: BareMsg.LocalModelClickedPause(),
                      children: "Pause download"
                    }),
                    Button(h, {
                      color: "danger",
                      variant: "outline",
                      size: "md",
                      attrs: { "data-testid": "bare-home-local-cancel-btn" },
                      onClick: BareMsg.LocalModelClickedCancel(),
                      children: "Cancel"
                    })
                  )
                : isVerifying
                  ? h.div.class("oa-bare-local-setup-actions").children(
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "md",
                        block: true,
                        disabled: true,
                        attrs: { "data-testid": "bare-home-local-verifying-btn" },
                        children: [
                          LoadingIndicator(h, { size: 13, label: "Verifying weights" }),
                          h.span("Verifying SHA-256…")
                        ]
                      })
                    )
                  : isPaused
                    ? h.div.class("oa-bare-local-setup-actions").children(
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "md",
                          disabled: dsparkBusy || model.localModelActionBusy,
                          attrs: { "data-testid": "bare-home-local-resume-btn" },
                          onClick: BareMsg.LocalModelClickedResume({
                            variantId: activeVariant?.id
                          }),
                          children: "Resume download"
                        }),
                        Button(h, {
                          color: "danger",
                          variant: "outline",
                          size: "md",
                          disabled: dsparkBusy || model.localModelActionBusy,
                          attrs: { "data-testid": "bare-home-local-cancel-btn" },
                          onClick: BareMsg.LocalModelClickedCancel(),
                          children: "Cancel"
                        })
                      )
                    : activeVariant?.isCustom
                      ? h.div.class("oa-bare-local-setup-actions").children(
                          Button(h, {
                            color: "primary",
                            variant: "solid",
                            size: "md",
                            block: true,
                            disabled: model.localModelActionBusy,
                            attrs: { "data-testid": "bare-home-local-import-primary-btn" },
                            onClick: BareMsg.LocalModelClickedImportGguf(),
                            children: [
                              Icon(h, { name: "upload", size: 14 }),
                              h.span("Import local .gguf…")
                            ]
                          })
                        )
                      : h.div.class("oa-bare-local-setup-actions").children(
                          Button(h, {
                            color: "primary",
                            variant: "solid",
                            size: "md",
                            block: true,
                            disabled: downloadDisabled,
                            attrs: { "data-testid": "bare-home-local-download-btn" },
                            onClick: BareMsg.LocalModelClickedDownload({
                              variantId: activeVariant?.id
                            }),
                            children: [
                              Icon(h, { name: "download", size: 14 }),
                              h.span(
                                sizeLabel !== null
                                  ? `Download ${shortVariantName} (${sizeLabel})`
                                  : `Download ${shortVariantName}`
                              )
                            ]
                          })
                        ),

          // Quiet footer text links
          h.div.class("oa-bare-local-setup-foot").children(
            !showProgress
              ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  disabled: model.localModelActionBusy,
                  className: "oa-bare-local-setup-link",
                  attrs: { "data-testid": "bare-home-local-import-link" },
                  onClick: BareMsg.LocalModelClickedImportGguf(),
                  children: "Import .gguf"
                })
              : null,
            !showProgress
              ? h.span.class("oa-bare-local-setup-sep").attrs({ "aria-hidden": "true" }).children("·")
              : null,
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              className: "oa-bare-local-setup-link",
              attrs: { "data-testid": "bare-home-local-settings-link" },
              onClick: BareMsg.RequestedOpenLocalModelsSettings(),
              children: "Local settings"
            }),
            h.span.class("oa-bare-local-setup-sep").attrs({ "aria-hidden": "true" }).children("·"),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              className: "oa-bare-local-setup-link",
              attrs: { "data-testid": "bare-home-local-signin-link" },
              onClick: BareMsg.RequestedSignInFromLocalOnly(),
              children: "Sign in instead"
            })
          )
        )
    )
}
