import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  formatCreditExpiryRemaining,
  formatUsdCredits,
  STARTER_CREDIT_DOLLARS,
  STARTER_CREDIT_EXPIRY_DAYS,
  STARTER_GITHUB_MIN_AGE_DAYS,
  STARTER_MAX_CLAIMS,
  TRIAL_CREDIT_DOLLARS
} from "../../shared/credits.ts"
import { Alert, Button, ButtonLink, Icon, LoadingIndicator } from "../../ui/index.ts"

const ClaimCreditsStatusSchema = Schema.Struct({
  loaded: Schema.Boolean,
  signedIn: Schema.Boolean,
  balanceUsdMicros: Schema.Number,
  starterClaimed: Schema.Boolean,
  eligibleToClaim: Schema.Boolean,
  starterClaimsUsed: Schema.Number,
  starterClaimsCap: Schema.Number,
  starterClaimsRemaining: Schema.Number,
  starterCapReached: Schema.Boolean,
  githubConnected: Schema.Boolean,
  githubLogin: Schema.NullOr(Schema.String),
  githubAlreadyClaimedByOther: Schema.Boolean,
  githubAccountTooNew: Schema.Boolean,
  githubAccountAgeDays: Schema.NullOr(Schema.Number),
  nearestExpiryMs: Schema.NullOr(Schema.Number),
  expired: Schema.Boolean
})

export const ClaimCreditsPageProps = Schema.Struct({})
export type ClaimCreditsPageProps = typeof ClaimCreditsPageProps.Type

export const ClaimCreditsPageEmit = UiSchema.TaggedEnum({
  RequestedWorkspace: {},
  ClaimedCredits: {}
})
export type ClaimCreditsPageEmit = typeof ClaimCreditsPageEmit.Type

const ClaimCreditsModel = Schema.Struct({
  status: ClaimCreditsStatusSchema,
  autoClaimPending: Schema.Boolean,
  busy: Schema.Boolean,
  disconnectBusy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  info: Schema.NullOr(Schema.String)
})

const ClaimCreditsMessage = UiSchema.TaggedEnum({
  LoadedStatus: {
    status: ClaimCreditsStatusSchema,
    autoClaim: Schema.Boolean
  },
  FailedStatus: { message: Schema.String },
  ClickedClaim: {},
  SettledClaim: {
    ok: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    status: Schema.NullOr(ClaimCreditsStatusSchema)
  },
  ClickedDisconnectGitHub: {},
  SettledDisconnectGitHub: { ok: Schema.Boolean },
  ClickedRefresh: {},
  ClickedOpenWorkspace: {}
})

const parseStatusPayload = (raw: unknown): typeof ClaimCreditsStatusSchema.Type => {
  const rec =
    typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {}
  const starterGrant =
    typeof rec["starterGrant"] === "object" && rec["starterGrant"] !== null
      ? (rec["starterGrant"] as Record<string, unknown>)
      : null
  const starterClaimsCap =
    typeof rec["starterClaimsCap"] === "number" &&
    Number.isFinite(rec["starterClaimsCap"]) &&
    rec["starterClaimsCap"] > 0
      ? Math.trunc(rec["starterClaimsCap"])
      : STARTER_MAX_CLAIMS
  const starterClaimsUsed =
    typeof rec["starterClaimsUsed"] === "number" && Number.isFinite(rec["starterClaimsUsed"])
      ? Math.max(0, Math.trunc(rec["starterClaimsUsed"]))
      : 0
  const starterClaimsRemaining =
    typeof rec["starterClaimsRemaining"] === "number" &&
    Number.isFinite(rec["starterClaimsRemaining"])
      ? Math.max(0, Math.trunc(rec["starterClaimsRemaining"]))
      : Math.max(0, starterClaimsCap - starterClaimsUsed)
  const starterCapReached =
    rec["starterCapReached"] === true || starterClaimsUsed >= starterClaimsCap
  return {
    loaded: true,
    signedIn: true,
    balanceUsdMicros:
      typeof rec["balanceUsdMicros"] === "number" && Number.isFinite(rec["balanceUsdMicros"])
        ? rec["balanceUsdMicros"]
        : 0,
    starterClaimed: rec["starterClaimed"] === true,
    eligibleToClaim: rec["eligibleToClaim"] === true && !starterCapReached,
    starterClaimsUsed,
    starterClaimsCap,
    starterClaimsRemaining,
    starterCapReached,
    githubConnected: rec["githubConnected"] === true,
    githubLogin: typeof rec["githubLogin"] === "string" && rec["githubLogin"].trim().length > 0
      ? rec["githubLogin"].trim()
      : null,
    githubAlreadyClaimedByOther: rec["githubAlreadyClaimedByOther"] === true,
    githubAccountTooNew: rec["githubAccountTooNew"] === true,
    githubAccountAgeDays:
      typeof rec["githubAccountAgeDays"] === "number" &&
      Number.isFinite(rec["githubAccountAgeDays"])
        ? rec["githubAccountAgeDays"]
        : null,
    nearestExpiryMs:
      typeof rec["nearestExpiryMs"] === "number" && Number.isFinite(rec["nearestExpiryMs"])
        ? rec["nearestExpiryMs"]
        : null,
    expired: starterGrant?.["expired"] === true
  }
}

const fetchCreditsStatusCmd = Command.make(
  "openagents/ClaimFetchStatus",
  { args: { autoClaim: Schema.Boolean } },
  ({ autoClaim }) =>
    Effect.tryPromise({
      try: async () => {
        const res = await fetch("/api/credits/status", {
          method: "GET",
          credentials: "same-origin",
          headers: { accept: "application/json" }
        })
        if (res.status === 401 || res.status === 403) {
          return ClaimCreditsMessage.LoadedStatus({
            status: {
              loaded: true,
              signedIn: false,
              balanceUsdMicros: 0,
              starterClaimed: false,
              eligibleToClaim: false,
              starterClaimsUsed: 0,
              starterClaimsCap: STARTER_MAX_CLAIMS,
              starterClaimsRemaining: STARTER_MAX_CLAIMS,
              starterCapReached: false,
              githubConnected: false,
              githubLogin: null,
              githubAlreadyClaimedByOther: false,
              githubAccountTooNew: false,
              githubAccountAgeDays: null,
              nearestExpiryMs: null,
              expired: false
            },
            autoClaim: false
          })
        }
        const json = await res.json().catch(() => null)
        if (!res.ok) {
          return ClaimCreditsMessage.FailedStatus({
            message:
              typeof (json as Record<string, unknown> | null)?.["error"] === "string"
                ? String((json as Record<string, unknown>)["error"])
                : `Could not load credit status (HTTP ${res.status}).`
          })
        }
        return ClaimCreditsMessage.LoadedStatus({
          status: parseStatusPayload(json),
          autoClaim
        })
      },
      catch: () => new Error("Network error loading credit status.")
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(
          ClaimCreditsMessage.FailedStatus({
            message: "Unable to check your credit balance right now."
          })
        )
      )
    )
)

const submitClaimCmd = Command.make("openagents/ClaimSubmitStarter", {}, () =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch("/api/credits/claim", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          accept: "application/json",
          "content-type": "application/json"
        },
        body: "{}"
      })
      const json = (await res.json().catch(() => null)) as Record<string, unknown> | null
      const status = json && json["status"] ? parseStatusPayload(json["status"]) : null
      if (!res.ok || json?.["ok"] !== true) {
        return ClaimCreditsMessage.SettledClaim({
          ok: false,
          error:
            typeof json?.["error"] === "string"
              ? json["error"]
              : `Could not claim credits (HTTP ${res.status}).`,
          status
        })
      }
      return ClaimCreditsMessage.SettledClaim({
        ok: true,
        error: null,
        status
      })
    },
    catch: () => new Error("Network error claiming credits.")
  }).pipe(
    Effect.catch(() =>
      Effect.succeed(
        ClaimCreditsMessage.SettledClaim({
          ok: false,
          error: "Network error while claiming credits. Try again.",
          status: null
        })
      )
    )
  )
)

const disconnectGitHubCmd = Command.make("openagents/ClaimDisconnectGitHub", {}, () =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch("/api/auth/github/disconnect", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: "{}"
      })
      return ClaimCreditsMessage.SettledDisconnectGitHub({ ok: res.ok })
    },
    catch: () => new Error("Disconnect failed")
  }).pipe(
    Effect.catch(() =>
      Effect.succeed(ClaimCreditsMessage.SettledDisconnectGitHub({ ok: false }))
    )
  )
)

const ClaimInitSubscription = Subscription.make(
  "claim-credits-init",
  Stream.callback<typeof ClaimCreditsMessage.Type>((queue) =>
    Effect.sync(() => {
      if (typeof window === "undefined") return
      const params = new URLSearchParams(window.location.search)
      const autoClaim = params.get("auto_claim") === "1"
      if (autoClaim) {
        try {
          const url = new URL(window.location.href)
          url.searchParams.delete("auto_claim")
          window.history.replaceState({}, "", url.pathname + url.search)
        } catch {
          // ignore
        }
      }
      void Effect.runPromise(
        Effect.tryPromise({
          try: async () => {
            const res = await fetch("/api/credits/status", {
              method: "GET",
              credentials: "same-origin",
              headers: { accept: "application/json" }
            })
            if (res.status === 401 || res.status === 403) {
              Queue.offerUnsafe(
                queue,
                ClaimCreditsMessage.LoadedStatus({
                  status: {
                    loaded: true,
                    signedIn: false,
                    balanceUsdMicros: 0,
                    starterClaimed: false,
                    eligibleToClaim: false,
                    starterClaimsUsed: 0,
                    starterClaimsCap: STARTER_MAX_CLAIMS,
                    starterClaimsRemaining: STARTER_MAX_CLAIMS,
                    starterCapReached: false,
                    githubConnected: false,
                    githubLogin: null,
                    githubAlreadyClaimedByOther: false,
                    githubAccountTooNew: false,
                    githubAccountAgeDays: null,
                    nearestExpiryMs: null,
                    expired: false
                  },
                  autoClaim: false
                })
              )
              return
            }
            const json = await res.json().catch(() => null)
            if (!res.ok) {
              Queue.offerUnsafe(
                queue,
                ClaimCreditsMessage.FailedStatus({
                  message:
                    typeof (json as Record<string, unknown> | null)?.["error"] === "string"
                      ? String((json as Record<string, unknown>)["error"])
                      : `Could not load credit status (HTTP ${res.status}).`
                })
              )
              return
            }
            Queue.offerUnsafe(
              queue,
              ClaimCreditsMessage.LoadedStatus({
                status: parseStatusPayload(json),
                autoClaim
              })
            )
          },
          catch: () => new Error("init failed")
        }).pipe(
          Effect.catch(() =>
            Effect.sync(() => {
              Queue.offerUnsafe(
                queue,
                ClaimCreditsMessage.FailedStatus({
                  message: "Unable to load credit status right now."
                })
              )
            })
          )
        )
      )
    })
  )
)

const EMPTY_STATUS: typeof ClaimCreditsStatusSchema.Type = {
  loaded: false,
  signedIn: true,
  balanceUsdMicros: 0,
  starterClaimed: false,
  eligibleToClaim: false,
  starterClaimsUsed: 0,
  starterClaimsCap: STARTER_MAX_CLAIMS,
  starterClaimsRemaining: STARTER_MAX_CLAIMS,
  starterCapReached: false,
  githubConnected: false,
  githubLogin: null,
  githubAlreadyClaimedByOther: false,
  githubAccountTooNew: false,
  githubAccountAgeDays: null,
  nearestExpiryMs: null,
  expired: false
}

export const ClaimCreditsPage = Html.component({
  name: "ClaimCreditsPage",
  props: ClaimCreditsPageProps,
  model: ClaimCreditsModel,
  message: ClaimCreditsMessage,
  events: ClaimCreditsPageEmit
}).make({
  init: () => ({
    status: EMPTY_STATUS,
    autoClaimPending: false,
    busy: false,
    disconnectBusy: false,
    error: null,
    info: null
  }),
  subscriptions: () => [ClaimInitSubscription],
  update: {
    LoadedStatus: ($, { autoClaim, status }) => {
      if (
        status.signedIn &&
        (status.starterClaimed || status.balanceUsdMicros > 0) &&
        $.model.info === null
      ) {
        return $.evolve({
          status,
          autoClaimPending: false,
          busy: false
        }).emit(ClaimCreditsPageEmit.RequestedWorkspace())
      }
      if (autoClaim && status.signedIn && status.eligibleToClaim && !status.starterClaimed) {
        return $.evolve({
          status,
          autoClaimPending: false,
          busy: true,
          error: null,
          info: null
        }).run(submitClaimCmd.make())
      }
      return $.evolve({
        status,
        autoClaimPending: false,
        busy: false
      })
    },
    FailedStatus: ($, { message }) =>
      $.evolve({
        status: { ...$.model.status, loaded: true },
        busy: false,
        error: message
      }),
    ClickedClaim: ($) =>
      $.evolve({
        busy: true,
        error: null,
        info: null
      }).run(submitClaimCmd.make()),
    SettledClaim: ($, { error, ok, status }) => {
      const nextStatus = status ?? $.model.status
      const next = $.evolve({
        status: nextStatus,
        busy: false,
        error: ok ? null : error,
        info: ok
          ? `$${STARTER_CREDIT_DOLLARS}.00 in credits added to your account (valid for ${STARTER_CREDIT_EXPIRY_DAYS} days).`
          : null
      })
      return ok ? next.emit(ClaimCreditsPageEmit.ClaimedCredits()) : next
    },
    ClickedDisconnectGitHub: ($) =>
      $.evolve({
        disconnectBusy: true,
        error: null,
        info: null
      }).run(disconnectGitHubCmd.make()),
    SettledDisconnectGitHub: ($) =>
      $.evolve({
        disconnectBusy: false,
        info: "GitHub disconnected. Connect an eligible GitHub account to claim credits."
      }).run(fetchCreditsStatusCmd.make({ autoClaim: false })),
    ClickedRefresh: ($) =>
      $.evolve({
        busy: true,
        error: null
      }).run(fetchCreditsStatusCmd.make({ autoClaim: false })),
    ClickedOpenWorkspace: ($) => $.emit(ClaimCreditsPageEmit.RequestedWorkspace())
  },
  view: (h, model) => {
    const st = model.status
    const expiryText = formatCreditExpiryRemaining(st.nearestExpiryMs)
    const connectHref = `/api/auth/github/connect?return_to=${encodeURIComponent("/claim?auto_claim=1")}`

    return h.div
      .class("lw-page")
      .attrs({ "data-testid": "claim-credits-page" })
      .children(
        h.div.class("lw-card").children(
          h.div.class("lw-brand").children(
            h.span.class("lw-brand-name").children("OpenAgents")
          ),
          h.h1
            .class("m-0 text-[24px] font-semibold tracking-tight text-primary")
            .attrs({ "data-testid": "claim-credits-heading" })
            .children(`Claim $${STARTER_CREDIT_DOLLARS} of credits`),
          h.p.class("m-0 text-[13.5px] leading-relaxed text-secondary").children(
            `Email, Google, and Apple accounts start with $${TRIAL_CREDIT_DOLLARS}.00 in non-expiring trial credits (no GitHub required). Connect your GitHub account to add $${STARTER_CREDIT_DOLLARS} in OpenAgents credits (limited to the first ${st.starterClaimsCap} open beta testers; one $${STARTER_CREDIT_DOLLARS} batch per GitHub account at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old; expires after ${STARTER_CREDIT_EXPIRY_DAYS} days).`
          ),
          st.loaded && !st.starterClaimed
            ? h.div
                .class("flex items-center justify-between rounded-lg border border-subtle px-3 py-1.5 text-xs text-secondary")
                .attrs({ "data-testid": "claim-spots-status" })
                .children(
                  h.span.children("Open beta grant pool"),
                  h.span.class("font-mono text-primary tabular-nums").children(
                    st.starterCapReached
                      ? `0 of ${st.starterClaimsCap} spots left`
                      : `${st.starterClaimsRemaining} of ${st.starterClaimsCap} spots left`
                  )
                )
            : null,

          model.error !== null
            ? Alert(h, {
                color: "danger",
                variant: "soft",
                title: "Cannot claim credits",
                description: model.error,
                attrs: { "data-testid": "claim-credits-error" }
              })
            : model.info !== null
              ? Alert(h, {
                  color: "success",
                  variant: "soft",
                  title: "Credits claimed",
                  description: model.info,
                  attrs: { "data-testid": "claim-credits-info" }
                })
              : null,

          !st.loaded
            ? h.div.class("flex items-center justify-center py-6").children(
                LoadingIndicator(h, { size: 18 })
              )
            : !st.signedIn
              ? h.div.class("flex flex-col gap-2.5").children(
                  ButtonLink(h, {
                    href: `/login?next=${encodeURIComponent("/claim")}`,
                    native: true,
                    color: "primary",
                    variant: "solid",
                    size: "lg",
                    block: true,
                    className: "lw-primary",
                    attrs: { "data-testid": "claim-sign-in-btn" },
                    children: `Sign in to claim $${STARTER_CREDIT_DOLLARS}`
                  })
                )
              : st.starterClaimed && st.balanceUsdMicros > 0
                ? h.div.class("flex flex-col gap-3").children(
                    h.div
                      .class("flex items-center justify-between rounded-lg border border-subtle bg-surface-elevated px-3.5 py-3")
                      .attrs({ "data-testid": "claim-balance-card" })
                      .children(
                        h.div.class("flex flex-col gap-0.5").children(
                          h.span.class("text-[11px] uppercase tracking-wider text-tertiary").children("Available credits"),
                          h.span
                            .class("font-mono text-[22px] font-semibold text-primary tabular-nums")
                            .attrs({ "data-testid": "claim-balance-amount" })
                            .children(formatUsdCredits(st.balanceUsdMicros))
                        ),
                        h.div.class("flex flex-col items-end gap-0.5 text-right").children(
                          st.githubLogin
                            ? h.span.class("font-mono text-xs text-secondary").children(`@${st.githubLogin}`)
                            : null,
                          expiryText
                            ? h.span
                                .class("text-xs text-tertiary")
                                .attrs({ "data-testid": "claim-expiry-label" })
                                .children(`Expires · ${expiryText}`)
                            : null
                        )
                      ),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "lg",
                      block: true,
                      className: "lw-primary",
                      attrs: { "data-testid": "claim-open-workspace-btn" },
                      onClick: ClaimCreditsMessage.ClickedOpenWorkspace(),
                      children: "Open Workspace"
                    })
                  )
                : st.starterClaimed && st.balanceUsdMicros <= 0
                  ? h.div.class("flex flex-col gap-3").children(
                      Alert(h, {
                        color: "warning",
                        variant: "soft",
                        title: st.expired ? "Starter credits expired" : "Starter credits used",
                        description: st.expired
                          ? `Your $${STARTER_CREDIT_DOLLARS} starter credits expired after ${STARTER_CREDIT_EXPIRY_DAYS} days.`
                          : `You have used your $${STARTER_CREDIT_DOLLARS} starter credit grant.`
                      }),
                      Button(h, {
                        color: "primary",
                        variant: "solid",
                        size: "lg",
                        block: true,
                        className: "lw-primary",
                        attrs: { "data-testid": "claim-open-workspace-btn" },
                        onClick: ClaimCreditsMessage.ClickedOpenWorkspace(),
                        children: "Continue to Workspace"
                      })
                    )
                  : st.starterCapReached
                    ? h.div.class("flex flex-col gap-3").children(
                        Alert(h, {
                          color: "warning",
                          variant: "soft",
                          title: `All ${st.starterClaimsCap} open beta spots claimed`,
                          description: `The first ${st.starterClaimsCap} testers have claimed this $${STARTER_CREDIT_DOLLARS} open beta batch. Follow @OpenAgentsInc for the next batch.`,
                          attrs: { "data-testid": "claim-cap-reached" }
                        }),
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "lg",
                          block: true,
                          className: "lw-primary",
                          attrs: { "data-testid": "claim-open-workspace-btn" },
                          onClick: ClaimCreditsMessage.ClickedOpenWorkspace(),
                          children: "Continue to Workspace"
                        })
                      )
                  : !st.githubConnected
                    ? h.div.class("flex flex-col gap-2.5").children(
                        ButtonLink(h, {
                          href: connectHref,
                          native: true,
                          color: "primary",
                          variant: "solid",
                          size: "lg",
                          block: true,
                          className: "lw-primary",
                          attrs: { "data-testid": "claim-connect-github-btn" },
                          children: h.span.class("inline-flex items-center gap-2").children(
                            Icon(h, { name: "git-branch", size: 15 }),
                            h.span.children(`Connect GitHub to claim $${STARTER_CREDIT_DOLLARS}`)
                          )
                        }),
                        Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "sm",
                          block: true,
                          attrs: { "data-testid": "claim-skip-btn" },
                          onClick: ClaimCreditsMessage.ClickedOpenWorkspace(),
                          children: "Skip for now"
                        })
                      )
                    : st.githubAlreadyClaimedByOther
                      ? h.div.class("flex flex-col gap-2.5").children(
                          Alert(h, {
                            color: "warning",
                            variant: "soft",
                            title: "GitHub account already claimed",
                            description: `GitHub account @${st.githubLogin ?? "connected"} has already claimed its $${STARTER_CREDIT_DOLLARS} credit batch on another OpenAgents account.`,
                            attrs: { "data-testid": "claim-github-already-used" }
                          }),
                          Button(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "md",
                            block: true,
                            disabled: model.disconnectBusy,
                            attrs: { "data-testid": "claim-disconnect-github-btn" },
                            onClick: ClaimCreditsMessage.ClickedDisconnectGitHub(),
                            children: model.disconnectBusy
                              ? "Disconnecting GitHub…"
                              : "Disconnect & use another GitHub account"
                          }),
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "sm",
                            block: true,
                            attrs: { "data-testid": "claim-skip-btn" },
                            onClick: ClaimCreditsMessage.ClickedOpenWorkspace(),
                            children: "Continue to Workspace"
                          })
                        )
                      : st.githubAccountTooNew
                        ? h.div.class("flex flex-col gap-2.5").children(
                            Alert(h, {
                              color: "warning",
                              variant: "soft",
                              title: `GitHub account must be at least ${STARTER_GITHUB_MIN_AGE_DAYS} days old`,
                              description:
                                st.githubAccountAgeDays !== null
                                  ? `Connected GitHub account @${st.githubLogin ?? ""} is ${st.githubAccountAgeDays} day${st.githubAccountAgeDays === 1 ? "" : "s"} old. Starter credits require a GitHub account created at least ${STARTER_GITHUB_MIN_AGE_DAYS} days ago.`
                                  : `Starter credits require a GitHub account created at least ${STARTER_GITHUB_MIN_AGE_DAYS} days ago.`,
                              attrs: { "data-testid": "claim-github-too-new" }
                            }),
                            Button(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "md",
                              block: true,
                              disabled: model.disconnectBusy,
                              attrs: { "data-testid": "claim-disconnect-github-btn" },
                              onClick: ClaimCreditsMessage.ClickedDisconnectGitHub(),
                              children: model.disconnectBusy
                                ? "Disconnecting GitHub…"
                                : "Disconnect & try another GitHub account"
                            }),
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "sm",
                              block: true,
                              attrs: { "data-testid": "claim-skip-btn" },
                              onClick: ClaimCreditsMessage.ClickedOpenWorkspace(),
                              children: "Continue to Workspace"
                            })
                          )
                        : h.div.class("flex flex-col gap-2.5").children(
                            h.div.class("flex items-center justify-between rounded-lg border border-subtle px-3 py-2 text-xs text-secondary").children(
                              h.span.class("inline-flex items-center gap-1.5").children(
                                Icon(h, { name: "git-branch", size: 13 }),
                                h.span.children(`Connected as @${st.githubLogin ?? "github"}`)
                              ),
                              h.span.class("font-mono text-primary").children(`$${STARTER_CREDIT_DOLLARS}.00 · ${STARTER_CREDIT_EXPIRY_DAYS}d`)
                            ),
                            Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "lg",
                              block: true,
                              disabled: model.busy,
                              className: "lw-primary",
                              attrs: { "data-testid": "claim-submit-btn" },
                              onClick: ClaimCreditsMessage.ClickedClaim(),
                              children: model.busy
                                ? "Claiming credits…"
                                : `Claim $${STARTER_CREDIT_DOLLARS} of credits`
                            }),
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "sm",
                              block: true,
                              attrs: { "data-testid": "claim-skip-btn" },
                              onClick: ClaimCreditsMessage.ClickedOpenWorkspace(),
                              children: "Skip for now"
                            })
                          )
        )
      )
  }
})
