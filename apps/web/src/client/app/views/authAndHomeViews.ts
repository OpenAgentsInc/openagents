import { Html } from "effect/ui/html"
import {
  formatCreditExpiryRemaining,
  formatUsdCredits,
  STARTER_CREDIT_DOLLARS,
  STARTER_CREDIT_EXPIRY_DAYS,
  STARTER_GITHUB_MIN_AGE_DAYS
} from "@openagentsinc/shared/credits.ts"
import { InlinePair, RingGlyph, type RingGlyphOptions } from "@openagentsinc/ui"
import { Alert, Button, CollapsiblePanel, Input, MoreMenu, Select } from "@openagentsinc/ui/primitives"
import { AppleMark, GoogleMark, Icon, OpenAgentsMark } from "@openagentsinc/ui/icons"
export { AppleMark, GoogleMark, OpenAgentsMark } from "@openagentsinc/ui/icons"
import { type AppModel } from "../schemas.ts"
import { formatLocalBytes, formatLocalHardwareSummary } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import { isElectronLocalModelHost } from "../bridge.ts"

export const getAppAccountInitials = (who: string): string => {
  const cleaned = who.trim()
  if (cleaned.length === 0) return "OA"
  const parts = cleaned.split(/[\s@._-]+/).filter((p) => p.length > 0)
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase()
  }
  return cleaned.slice(0, 2).toUpperCase()
}

export const renderClaimCreditsGate = (h: Html.H<AppMsg>, model: AppModel) => {
  const cr = model.credits
  const expiryText = formatCreditExpiryRemaining(cr.nearestExpiryMs)
  const busy = model.creditsClaimBusy
  const claimed = cr.starterClaimed && cr.balanceUsdMicros > 0
  const spotsLeft = cr.starterCapReached ? 0 : cr.starterClaimsRemaining

  const skip = (label: string) =>
    Button(h, {
      color: "secondary",
      variant: "ghost",
      size: "sm",
      attrs: { "data-testid": "app-claim-skip-btn" },
      onClick: AppMsg.CreditsClickedSkip() as AppMsg,
      children: label
    })
  const refresh = Button(h, {
    color: "secondary",
    variant: "outline",
    size: "lg",
    uniform: true,
    disabled: busy,
    attrs: { "data-testid": "app-claim-refresh-btn", "aria-label": "Refresh", title: "Refresh" },
    onClick: AppMsg.CreditsClickedRefresh() as AppMsg,
    children: Icon(h, { name: "refresh", size: 16 })
  })
  const primary = (testId: string, label: string, onClick: AppMsg, loading = false) =>
    Button(h, {
      color: "primary",
      variant: "solid",
      size: "lg",
      block: true,
      disabled: busy,
      loading,
      className: "lw-primary",
      attrs: { "data-testid": testId },
      onClick,
      children: label
    })
  const warn = (testId: string, text: string) =>
    Alert(h, { color: "warning", description: text, attrs: { "data-testid": testId } })

  // One status line: what is left and for how long.
  const status = claimed
    ? InlinePair(h, {
        primary: formatUsdCredits(cr.balanceUsdMicros),
        muted: expiryText ? `expires ${expiryText}` : undefined,
        separator: expiryText ? "·" : undefined,
        size: "body"
      })
    : !cr.starterClaimed
      ? h.span.attrs({ "data-testid": "app-claim-spots-status" }).children(
          cr.githubConnected && !cr.starterCapReached && cr.githubLogin
            ? `@${cr.githubLogin} · ${spotsLeft} of ${cr.starterClaimsCap} left`
            : `${spotsLeft} of ${cr.starterClaimsCap} left · expire in ${STARTER_CREDIT_EXPIRY_DAYS} days`
        )
      : null

  const actions = claimed
    ? [primary("app-claim-continue-btn", "Start coding", AppMsg.CreditsClickedSkip() as AppMsg)]
    : cr.starterCapReached
      ? [
          warn("app-claim-cap-reached", `All ${cr.starterClaimsCap} spots are claimed.`),
          primary("app-claim-skip-btn", "Continue", AppMsg.CreditsClickedSkip() as AppMsg)
        ]
      : !cr.githubConnected
        ? [
            h.div.class("oa-gate-row").children(
              primary(
                "app-claim-connect-github-btn",
                "Connect GitHub",
                AppMsg.CreditsClickedConnectGitHub() as AppMsg,
                busy
              ),
              refresh
            ),
            skip("Skip")
          ]
        : cr.githubAlreadyClaimedByOther
          ? [
              warn(
                "app-claim-already-used",
                `@${cr.githubLogin ?? "This account"} already claimed its credits.`
              ),
              h.div.class("oa-gate-row").children(
                primary("app-claim-skip-btn", "Continue", AppMsg.CreditsClickedSkip() as AppMsg),
                refresh
              )
            ]
          : cr.githubAccountTooNew
            ? [
                warn(
                  "app-claim-too-new",
                  cr.githubAccountAgeDays !== null
                    ? `Your GitHub account is ${cr.githubAccountAgeDays} day${cr.githubAccountAgeDays === 1 ? "" : "s"} old. Credits need ${STARTER_GITHUB_MIN_AGE_DAYS}.`
                    : `Credits need a GitHub account ${STARTER_GITHUB_MIN_AGE_DAYS} days old.`
                ),
                primary("app-claim-skip-btn", "Continue", AppMsg.CreditsClickedSkip() as AppMsg)
              ]
            : [
                primary(
                  "app-claim-submit-btn",
                  `Claim $${STARTER_CREDIT_DOLLARS}`,
                  AppMsg.CreditsClickedClaim() as AppMsg,
                  busy
                ),
                skip("Skip")
              ]

  return h.main
    .class("lw-page oa-gate")
    .attrs({ "data-testid": "app-claim-credits-gate" })
    .children(
      h.div.class("lw-box oa-gate-box").children(
        OpenAgentsMark(h, { variant: "glyph", size: 28, className: "oa-gate-mark" }),
        h.h1
          .class("oa-gate-title")
          .attrs({ "data-testid": "app-claim-heading" })
          .children(`$${STARTER_CREDIT_DOLLARS} credits`),
        status !== null ? h.p.class("oa-gate-status").children(status) : null,
        model.creditsClaimError !== null
          ? Alert(h, {
              color: "danger",
              description: model.creditsClaimError,
              attrs: { "data-testid": "app-claim-error" }
            })
          : model.creditsClaimInfo !== null
            ? Alert(h, {
                color: "info",
                description: model.creditsClaimInfo,
                attrs: { "data-testid": "app-claim-info" }
              })
            : null,
        ...actions,
        // The terms of the grant, one press away.
        !claimed
          ? CollapsiblePanel(h, {
              key: "app-claim-terms",
              props: {
                title: "Terms",
                content: `One $${STARTER_CREDIT_DOLLARS} batch per GitHub account. The account must be at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old. Limited to the first ${cr.starterClaimsCap} open beta testers. Credits expire after ${STARTER_CREDIT_EXPIRY_DAYS} days.`,
                testId: "app-claim-terms"
              }
            })
          : null
      )
    )
}

export const renderLoginGate = (h: Html.H<AppMsg>, model: AppModel) => {
  const pending = model.loginPendingAction
  const anyBusy = pending !== "none"
  const title = model.loginScreen === "code" ? "Enter code" : "Log in"
  const showLocalOnlyOption = isElectronLocalModelHost()

  return h.main
    .class("lw-page")
    .attrs({ "data-testid": "app-login-gate" })
    .children(
      h.section.class("lw-box").children(
        h.header.class("lw-head").children(
          h.div
            .class("lw-brand")
            .attrs({ "data-testid": "login-brand" })
            .children(OpenAgentsMark(h, { variant: "glyph", size: 28 })),
          h.h1.class("oa-gate-title").attrs({ "data-testid": "login-title" }).children(title)
        ),

        model.loginError !== null
          ? Alert(h, {
              color: "danger",
              description: model.loginError,
              attrs: { "data-testid": "login-error" }
            })
          : model.loginInfo !== null
            ? Alert(h, {
                color: "info",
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
                onInput: (value) => AppMsg.LoginCodeChanged({ value }),
                onKeyDown: (evt) =>
                  evt.key === "Enter" && !evt.composing
                    ? AppMsg.LoginSubmittedCode()
                    : undefined
              }),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "lg",
                block: true,
                disabled: anyBusy,
                loading: pending === "verify",
                className: "lw-primary",
                attrs: { "data-testid": "login-submit-code" },
                onClick: AppMsg.LoginSubmittedCode(),
                children: "Verify"
              }),
              h.div.class("lw-aux").children(
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "sm",
                  disabled: anyBusy,
                  className: "lw-ghost-btn",
                  attrs: { "data-testid": "login-resend-btn" },
                  onClick: AppMsg.LoginClickedResend(),
                  loading: pending === "resend",
                  children: "Resend code"
                }),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "sm",
                  disabled: anyBusy,
                  className: "lw-ghost-btn",
                  attrs: { "data-testid": "login-change-email-btn" },
                  onClick: AppMsg.LoginClickedChangeEmail(),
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
                  onClick: AppMsg.LoginClickedOAuth({ provider: "GoogleOAuth" }),
                  loading: pending === "google",
                  children: [GoogleMark(h), h.span("Continue with Google")]
                }),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "lg",
                  block: true,
                  disabled: anyBusy,
                  className: "lw-oauth-btn",
                  attrs: { "data-testid": "login-oauth-apple" },
                  onClick: AppMsg.LoginClickedOAuth({ provider: "AppleOAuth" }),
                  loading: pending === "apple",
                  children: [AppleMark(h), h.span("Continue with Apple")]
                })
              ),
              h.div.class("lw-or").children("or"),
              Input(h, {
                value: model.loginEmail,
                placeholder: "Email",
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
                onInput: (value) => AppMsg.LoginEmailChanged({ value }),
                onKeyDown: (evt) =>
                  evt.key === "Enter" && !evt.composing
                    ? AppMsg.LoginSubmittedEmail()
                    : undefined
              }),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "lg",
                block: true,
                disabled: anyBusy,
                loading: pending === "email",
                className: "lw-primary",
                attrs: { "data-testid": "login-submit-email" },
                onClick: AppMsg.LoginSubmittedEmail(),
                children: "Continue"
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
                attrs: { "data-testid": "app-local-only-btn" },
                onClick: AppMsg.LoginClickedUseLocally(),
                children: "Use local"
              })
            )
          : null
      )
    )
}

export const renderLocalOnlyHomeWidget = (h: Html.H<AppMsg>, model: AppModel) => {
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
  const bytesText = `${formatLocalBytes(variantDownloadedBytes)} of ${formatLocalBytes(variantTotalBytes)}`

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

  const phase = !hwProbed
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

  const sizeLabel =
    activeVariant && activeVariant.expectedBytes > 0
      ? formatLocalBytes(activeVariant.expectedBytes)
      : null
  const shortName = (name: string) => name.replace(/\s*\([^)]*\)\s*$/, "").trim() || name
  const variantName = activeVariant !== null ? shortName(activeVariant.name) : "Inkling 2 Mini"
  const variantItems =
    lm !== null
      ? lm.variants.map((v) => ({
          value: v.id,
          label:
            v.expectedBytes > 0
              ? `${shortName(v.name)} · ${formatLocalBytes(v.expectedBytes)}`
              : shortName(v.name)
        }))
      : []

  // The one ring carries the state. A screen reader hears it as a word.
  const ring: RingGlyphOptions =
    phase === "probing"
      ? { state: "working", label: "Checking hardware" }
      : phase === "unsupported"
        ? { state: "semantic", tone: "warn", label: "Not supported" }
        : phase === "downloading"
          ? { state: "working", label: "Downloading" }
          : phase === "verifying"
            ? { state: "working", label: "Verifying" }
            : phase === "paused"
              ? { state: "semantic", tone: "warn", label: "Paused" }
              : activeError !== null
                ? { state: "semantic", tone: "alert", label: "Failed" }
                : { state: "idle", label: "Ready to download" }

  // One status line under the pair, and only when there is something to say.
  const status =
    phase === "unsupported"
      ? Alert(h, {
          color: "warning",
          description:
            hw?.reason && hw.reason.trim().length > 0
              ? hw.reason
              : "This device can't run local models.",
          attrs: { "data-testid": "app-home-local-unsupported" }
        })
      : showProgress
        ? h.p
            .class("oa-local-setup-status")
            .attrs({
              role: "progressbar",
              "aria-valuemin": "0",
              "aria-valuemax": "100",
              "aria-valuenow": String(progressPct),
              "aria-label": isVerifying ? "Verification progress" : "Download progress",
              "data-testid": "app-home-local-progress"
            })
            .children(
              h.span
                .class("oa-local-setup-pct")
                .attrs({ "data-testid": "app-home-local-progress-pct" })
                .children(`${progressPct}%`),
              h.span
                .attrs({ "data-testid": "app-home-local-progress-meta" })
                .children(isVerifying ? "Verifying" : isPaused ? `Paused · ${bytesText}` : bytesText)
            )
        : hwSupported && hw !== null
          ? h.p
              .class("oa-local-setup-status")
              .attrs({ "data-testid": "app-home-local-hardware" })
              .children(formatLocalHardwareSummary(hw))
          : null

  const primary = (testId: string, label: string, onClick: AppMsg, disabled = false) =>
    Button(h, {
      color: "primary",
      variant: "solid",
      size: "md",
      block: true,
      disabled,
      attrs: { "data-testid": testId },
      onClick,
      children: label
    })
  const action =
    phase === "probing" || phase === "verifying"
      ? null
      : phase === "unsupported"
        ? primary("app-home-local-signin-primary-btn", "Log in", AppMsg.RequestedSignInFromLocalOnly())
        : phase === "downloading"
          ? primary("app-home-local-pause-btn", "Pause", AppMsg.LocalModelClickedPause())
          : phase === "paused"
            ? primary(
                "app-home-local-resume-btn",
                "Resume",
                AppMsg.LocalModelClickedResume({ variantId: activeVariant?.id }),
                dsparkBusy || model.localModelActionBusy
              )
            : activeVariant?.isCustom
              ? primary(
                  "app-home-local-import-primary-btn",
                  "Import model",
                  AppMsg.LocalModelClickedImportGguf(),
                  model.localModelActionBusy
                )
              : primary(
                  "app-home-local-download-btn",
                  sizeLabel !== null ? `Download ${sizeLabel}` : "Download",
                  AppMsg.LocalModelClickedDownload({ variantId: activeVariant?.id }),
                  downloadDisabled
                )

  // Every other action sits behind the More menu.
  const moreItems = [
    ...(showProgress
      ? [{ value: "cancel", label: "Cancel download", disabled: dsparkBusy || model.localModelActionBusy }]
      : [{ value: "import", label: "Import model", disabled: model.localModelActionBusy }]),
    { value: "settings", label: "Local settings" },
    { value: "login", label: "Log in" }
  ]

  return h.div
    .key("app-home-local-stage")
    .class("oa-app-home-stage")
    .attrs({ "data-testid": "app-home-local-stage" })
    .children(
      h.section
        .class("oa-local-setup")
        .attrs({
          "aria-label": "Local model",
          "data-testid": "app-home-local-setup",
          "data-setup-phase": phase
        })
        .children(
          h.div.class("oa-local-setup-head").children(
            RingGlyph(h, { size: 14, ...ring }),
            // Several variants: the name is a value you can change.
            hwSupported && lm !== null && variantItems.length > 1 && !showProgress
              ? h.span.class("oa-local-setup-title").attrs({ "data-testid": "app-home-local-title" }).children(
                  Select(h, {
                    key: "app-home-local-variant-select",
                    props: {
                      value: lm.activeVariantId,
                      items: variantItems,
                      size: "sm",
                      variant: "ghost",
                      ariaLabel: "Local model",
                      testId: "app-home-local-variant-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => AppMsg.LocalModelSelectedVariant({ variantId: value })
                    }
                  }),
                  h.span.class("oa-local-setup-muted").children("Local $0")
                )
              : InlinePair(h, {
                  primary: variantName,
                  muted: "Local $0",
                  separator: "·",
                  size: "body",
                  className: "oa-local-setup-title",
                  testId: "app-home-local-title"
                }),
            h.span.class("oa-local-setup-more").children(
              MoreMenu(h, {
                key: "app-home-local-more",
                label: "More",
                size: "md",
                align: "end",
                items: moreItems,
                testId: "app-home-local-more",
                onPick: (value) =>
                  value === "cancel"
                    ? AppMsg.LocalModelClickedCancel()
                    : value === "import"
                      ? AppMsg.LocalModelClickedImportGguf()
                      : value === "settings"
                        ? AppMsg.RequestedOpenLocalModelsSettings()
                        : value === "login"
                          ? AppMsg.RequestedSignInFromLocalOnly()
                          : undefined
              })
            )
          ),
          status,
          hwSupported &&
          activeVariant !== null &&
          !activeVariant.supportedOnHardware &&
          activeVariant.hardwareReason.length > 0
            ? h.p.class("oa-local-setup-status").children(activeVariant.hardwareReason)
            : null,

          // A gated variant needs a token before it can download.
          hwSupported && needsHfToken
            ? h.div
                .class("oa-local-setup-row")
                .attrs({ "data-testid": "app-home-local-hf-prompt" })
                .children(
                  h.div.class("flex-1 min-w-0").children(
                    Input(h, {
                      value: model.localModelHfTokenDraft,
                      placeholder: "Hugging Face token",
                      type: "password",
                      size: "sm",
                      variant: "outline",
                      ariaLabel: "Hugging Face read token",
                      testId: "app-home-local-hf-input",
                      onInput: (value) => AppMsg.LocalModelHfTokenDraftChanged({ value })
                    })
                  ),
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "sm",
                    disabled:
                      model.localModelActionBusy || model.localModelHfTokenDraft.trim().length === 0,
                    attrs: { "data-testid": "app-home-local-hf-save" },
                    onClick: AppMsg.LocalModelClickedSaveHfToken(),
                    children: "Save"
                  })
                )
            : null,

          activeError !== null
            ? Alert(h, {
                color: "danger",
                description: activeError,
                actions: Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  onClick: AppMsg.LocalModelDismissedError(),
                  children: "Dismiss"
                }),
                attrs: { "data-testid": "app-home-local-error" }
              })
            : null,
          action
        )
    )
}
