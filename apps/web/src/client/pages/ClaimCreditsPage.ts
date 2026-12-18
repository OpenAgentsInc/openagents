import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  formatCreditExpiryRemaining,
  formatUsdCredits,
  STARTER_CREDIT_DOLLARS,
  STARTER_CREDIT_EXPIRY_DAYS,
  STARTER_GITHUB_MIN_AGE_DAYS
} from "@openagentsinc/shared/credits.ts"
import { AuthScreen } from "@openagentsinc/ui"
import { GitHubMark, Icon } from "@openagentsinc/ui/icons"
import { Alert, Button, CollapsiblePanel, LoadingIndicator } from "@openagentsinc/ui/primitives"
import {
  AppCreditsSnapshot,
  EMPTY_APP_CREDITS,
  parseAppCreditsPayload
} from "../app/schemas.ts"
import { NavigateLocationCommand } from "../commands/SessionCommands.ts"

export const ClaimCreditsPageProps = Schema.Struct({
  autoClaim: Schema.optional(Schema.Boolean)
})
export type ClaimCreditsPageProps = typeof ClaimCreditsPageProps.Type

export const ClaimCreditsPageEmit = UiSchema.TaggedEnum({
  Completed: {}
})
export type ClaimCreditsPageEmit = typeof ClaimCreditsPageEmit.Type

const ClaimCreditsPageModel = Schema.Struct({
  fetched: Schema.Boolean,
  credits: AppCreditsSnapshot,
  loading: Schema.Boolean,
  claiming: Schema.Boolean,
  autoClaimAttempted: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})

const ClaimCreditsPageMessage = UiSchema.TaggedEnum({
  AutoFetchTriggered: {},
  SettledStatus: {
    ok: Schema.Boolean,
    credits: Schema.NullOr(AppCreditsSnapshot),
    error: Schema.NullOr(Schema.String)
  },
  ClickedConnectGitHub: {},
  ClickedClaim: {},
  ClickedRefresh: {},
  ClickedContinue: {},
  SettledClaim: {
    ok: Schema.Boolean,
    claimed: Schema.Boolean,
    credits: Schema.NullOr(AppCreditsSnapshot),
    error: Schema.NullOr(Schema.String)
  }
})
type ClaimCreditsPageMessage = typeof ClaimCreditsPageMessage.Type

const FetchCreditStatusCommand = Command.make(
  "openagents/ClaimPageFetchStatus",
  { args: {}, mode: "switch" },
  () =>
    Effect.promise(async () => {
      try {
        const res = await fetch("/api/credits/status", {
          method: "GET",
          credentials: "same-origin",
          headers: { accept: "application/json" }
        })
        const json: unknown = await res.json().catch(() => null)
        if (!res.ok) {
          const msg =
            json && typeof json === "object" && "error" in json && typeof json.error === "string"
              ? json.error
              : `Could not load credits (${res.status}).`
          return ClaimCreditsPageMessage.SettledStatus({ ok: false, credits: null, error: msg })
        }
        const parsed = parseAppCreditsPayload(json)
        return ClaimCreditsPageMessage.SettledStatus({
          ok: parsed !== null,
          credits: parsed,
          error: parsed === null ? "Unexpected credits response." : null
        })
      } catch (err) {
        return ClaimCreditsPageMessage.SettledStatus({
          ok: false,
          credits: null,
          error: err instanceof Error ? err.message : "Could not reach server."
        })
      }
    })
)

const SubmitClaimCreditsCommand = Command.make(
  "openagents/ClaimPageSubmitClaim",
  { args: {}, mode: "switch" },
  () =>
    Effect.promise(async () => {
      try {
        const res = await fetch("/api/credits/claim", {
          method: "POST",
          credentials: "same-origin",
          headers: { accept: "application/json" }
        })
        const json: unknown = await res.json().catch(() => null)
        const parsed = parseAppCreditsPayload(json)
        if (!res.ok) {
          const msg =
            json && typeof json === "object" && "error" in json && typeof json.error === "string"
              ? json.error
              : `Could not claim credits (${res.status}).`
          return ClaimCreditsPageMessage.SettledClaim({
            ok: false,
            claimed: false,
            credits: parsed,
            error: msg
          })
        }
        const claimed =
          json !== null &&
          typeof json === "object" &&
          "claimed" in json &&
          json.claimed === true
        return ClaimCreditsPageMessage.SettledClaim({
          ok: true,
          claimed,
          credits: parsed,
          error: null
        })
      } catch (err) {
        return ClaimCreditsPageMessage.SettledClaim({
          ok: false,
          claimed: false,
          credits: null,
          error: err instanceof Error ? err.message : "Claim request failed."
        })
      }
    })
)

const autoFetchSubscription = Subscription.make(
  "openagents/ClaimPageAutoFetch",
  Stream.callback<ClaimCreditsPageMessage>((queue) =>
    Effect.sync(() => {
      Queue.offerUnsafe(queue, ClaimCreditsPageMessage.AutoFetchTriggered())
    })
  )
)

export const ClaimCreditsPage = Html.component({
  name: "ClaimCreditsPage",
  props: ClaimCreditsPageProps,
  model: ClaimCreditsPageModel,
  message: ClaimCreditsPageMessage,
  events: ClaimCreditsPageEmit
}).make({
  init: () => ({
    fetched: false,
    credits: EMPTY_APP_CREDITS,
    loading: true,
    claiming: false,
    autoClaimAttempted: false,
    notice: null,
    error: null
  }),
  subscriptions: ({ model }) => {
    if (typeof window === "undefined" || model.fetched) return []
    return [autoFetchSubscription]
  },
  update: {
    AutoFetchTriggered: ($) =>
      $.evolve({ fetched: true, loading: true }).run(FetchCreditStatusCommand.make({})),

    SettledStatus: ($, message) => {
      const nextCredits = message.credits ?? $.model.credits
      const shouldAutoClaim =
        Boolean($.props.autoClaim) &&
        !$.model.autoClaimAttempted &&
        nextCredits.loaded &&
        nextCredits.eligibleToClaim &&
        !nextCredits.starterClaimed
      const next = $.evolve({
        credits: nextCredits,
        loading: false,
        claiming: shouldAutoClaim,
        autoClaimAttempted: $.model.autoClaimAttempted || shouldAutoClaim,
        error: message.ok ? null : message.error
      })
      return shouldAutoClaim ? next.run(SubmitClaimCreditsCommand.make({})) : next
    },

    ClickedConnectGitHub: ($) =>
      $.evolve({ error: null, notice: null }).run(
        NavigateLocationCommand.make({
          href: "/api/auth/github/connect?return_to=%2Fclaim%3Fauto_claim%3D1"
        })
      ),

    ClickedClaim: ($) =>
      $.evolve({ claiming: true, error: null, notice: null }).run(
        SubmitClaimCreditsCommand.make({})
      ),

    ClickedRefresh: ($) =>
      $.evolve({ loading: true, error: null, notice: null }).run(
        FetchCreditStatusCommand.make({})
      ),

    ClickedContinue: ($) => $.emit(ClaimCreditsPageEmit.Completed()),

    SettledClaim: ($, message) => {
      const nextCredits = message.credits ?? $.model.credits
      return $.evolve({
        credits: nextCredits,
        loading: false,
        claiming: false,
        error: message.ok ? null : message.error,
        notice: message.ok
          ? message.claimed
            ? `Added $${STARTER_CREDIT_DOLLARS}.00 credits.`
            : "Credits already claimed."
          : null
      })
    }
  },
  view: (h, model) => {
    const cr = model.credits
    const busy = model.loading || model.claiming
    const claimed = cr.starterClaimed && cr.balanceUsdMicros > 0
    const expiryText = formatCreditExpiryRemaining(cr.nearestExpiryMs)
    const spotsLeft = cr.starterCapReached ? 0 : cr.starterClaimsRemaining

    const subtitle =
      model.loading && !cr.loaded
        ? "Checking eligibility"
        : claimed
          ? expiryText
            ? `${formatUsdCredits(cr.balanceUsdMicros)} · ${expiryText}`
            : formatUsdCredits(cr.balanceUsdMicros)
          : cr.githubConnected && !cr.starterCapReached && cr.githubLogin
            ? `@${cr.githubLogin} · ${spotsLeft}/${cr.starterClaimsCap} left`
            : `Connect GitHub · ${spotsLeft}/${cr.starterClaimsCap} left`

    const alertView = model.error
      ? Alert(h, { color: "danger", description: model.error, attrs: { "data-testid": "claim-error" } })
      : model.notice
        ? Alert(h, { color: "info", description: model.notice, attrs: { "data-testid": "claim-notice" } })
        : cr.starterCapReached && !claimed
          ? Alert(h, {
              color: "warning",
              description: `All ${cr.starterClaimsCap} spots claimed.`,
              attrs: { "data-testid": "claim-cap-reached" }
            })
          : cr.githubConnected && cr.githubAlreadyClaimedByOther && !claimed
            ? Alert(h, {
                color: "warning",
                description: `@${cr.githubLogin ?? "GitHub"} already claimed.`,
                attrs: { "data-testid": "claim-already-used" }
              })
            : cr.githubConnected && cr.githubAccountTooNew && !claimed
              ? Alert(h, {
                  color: "warning",
                  description: `GitHub needs ${STARTER_GITHUB_MIN_AGE_DAYS}d age.`,
                  attrs: { "data-testid": "claim-too-new" }
                })
              : null

    const skipOrRefresh = h.div.class("lw-aux").children(
      Button(h, {
        color: "secondary",
        variant: "ghost",
        size: "sm",
        disabled: busy,
        attrs: { "data-testid": "claim-skip-btn" },
        onClick: ClaimCreditsPageMessage.ClickedContinue(),
        children: "Skip"
      }),
      Button(h, {
        color: "secondary",
        variant: "ghost",
        size: "sm",
        disabled: busy,
        attrs: { "data-testid": "claim-refresh-btn" },
        onClick: ClaimCreditsPageMessage.ClickedRefresh(),
        children: [Icon(h, { name: "refresh", size: 14 }), "Refresh"]
      })
    )

    let primaryActions
    if (model.loading && !cr.loaded) {
      primaryActions = h.div.class("lw-stack").children(
        LoadingIndicator(h, { label: "Loading" })
      )
    } else if (claimed) {
      primaryActions = h.div.class("lw-stack").children(
        Button(h, {
          color: "primary",
          variant: "solid",
          size: "lg",
          block: true,
          className: "lw-primary",
          attrs: { "data-testid": "claim-start-btn" },
          onClick: ClaimCreditsPageMessage.ClickedContinue(),
          children: "Start coding"
        })
      )
    } else if (
      cr.starterCapReached ||
      (cr.githubConnected && (cr.githubAlreadyClaimedByOther || cr.githubAccountTooNew))
    ) {
      primaryActions = h.div.class("lw-stack").children(
        Button(h, {
          color: "primary",
          variant: "solid",
          size: "lg",
          block: true,
          className: "lw-primary",
          attrs: { "data-testid": "claim-continue-btn" },
          onClick: ClaimCreditsPageMessage.ClickedContinue(),
          children: "Continue"
        }),
        skipOrRefresh
      )
    } else if (!cr.githubConnected) {
      primaryActions = h.div.class("lw-stack").children(
        Button(h, {
          color: "primary",
          variant: "solid",
          size: "lg",
          block: true,
          disabled: busy,
          loading: model.claiming,
          className: "lw-primary",
          attrs: { "data-testid": "claim-connect-github-btn" },
          onClick: ClaimCreditsPageMessage.ClickedConnectGitHub(),
          children: [GitHubMark(h, { size: 16 }), "Connect GitHub"]
        }),
        skipOrRefresh
      )
    } else {
      primaryActions = h.div.class("lw-stack").children(
        Button(h, {
          color: "primary",
          variant: "solid",
          size: "lg",
          block: true,
          disabled: busy,
          loading: model.claiming,
          className: "lw-primary",
          attrs: { "data-testid": "claim-submit-btn" },
          onClick: ClaimCreditsPageMessage.ClickedClaim(),
          children: `Claim $${STARTER_CREDIT_DOLLARS}`
        }),
        skipOrRefresh
      )
    }

    const bodyView = h.div.class("lw-stack").children(
      primaryActions,
      !claimed
        ? CollapsiblePanel(h, {
            key: "claim-terms",
            props: {
              title: "Terms",
              content: `One $${STARTER_CREDIT_DOLLARS} grant per GitHub account (${STARTER_GITHUB_MIN_AGE_DAYS}d+ age). Usable on any OpenAgents Cloud model. Expires after ${STARTER_CREDIT_EXPIRY_DAYS} days.`,
              testId: "claim-terms"
            }
          })
        : null
    )

    return AuthScreen(h, {
      variant: "simple",
      brandVariant: "glyph",
      className: "lw-auth-root",
      testId: "claim-credits-page",
      brandTestId: "claim-brand",
      brandHref: "/",
      subtitleTestId: "claim-subtitle",
      heading: `$${STARTER_CREDIT_DOLLARS} credits`,
      subtitle,
      alert: alertView,
      body: bodyView
    })
  }
})
