import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  STARTER_CREDIT_DOLLARS,
  STARTER_CREDIT_EXPIRY_DAYS,
  STARTER_GITHUB_MIN_AGE_DAYS,
  STARTER_MAX_CLAIMS,
  TRIAL_CREDIT_DOLLARS
} from "../../shared/credits.ts"
import {
  Alert,
  Avatar,
  Button,
  ButtonLink,
  Input,
  LoadingIndicator
} from "../../ui/index.ts"
import {
  CommandAck,
  FocusLoginInputCommand,
  LoginOrgChoice,
  LogoutCommand,
  MagicVerifyAck,
  NavigateLocationCommand,
  StartMagicAuthCommand,
  VerifyMagicAuthCommand
} from "../commands/SessionCommands.ts"
import {
  DesktopAuthAck,
  DesktopOAuthLoginCommand,
  DesktopOAuthProvider,
  DesktopSelectOrgCommand
} from "../queries/DesktopQueries.ts"
import {
  NostrSignInAck,
  SignInWithNostrCommand
} from "../queries/SovereignIdentityQueries.ts"
import { AuthStatusQuery } from "../queries/WorkspaceQueries.ts"

const LoginScreen = Schema.Literals(["email", "code", "org"])

export const LoginPageProps = Schema.Struct({
  isDesktop: Schema.optional(Schema.Boolean)
})
export type LoginPageProps = typeof LoginPageProps.Type

export const LoginPageEmit = UiSchema.TaggedEnum({
  RequestedBack: {},
  SignedIn: {}
})
export type LoginPageEmit = typeof LoginPageEmit.Type

const LoginPageModel = Schema.Struct({
  screen: LoginScreen,
  email: Schema.String,
  sentEmail: Schema.String,
  code: Schema.String,
  pendingOrgToken: Schema.String,
  orgChoices: Schema.Array(LoginOrgChoice),
  nextPath: Schema.String,
  busy: Schema.Boolean,
  loggedOutLocally: Schema.Boolean,
  authRefresh: Schema.Number,
  error: Schema.NullOr(Schema.String),
  info: Schema.NullOr(Schema.String)
})

const LoginPageMessage = UiSchema.TaggedEnum({
  InitializedLocation: {
    nextPath: Schema.String,
    error: Schema.NullOr(Schema.String)
  },
  ChangedEmail: { value: Schema.String },
  ChangedCode: { value: Schema.String },
  ClickedDesktopOAuth: { provider: DesktopOAuthProvider },
  SettledDesktopAuth: { result: DesktopAuthAck },
  PickedOrganization: { organizationId: Schema.String },
  SubmittedEmail: {},
  SettledStartMagic: { result: CommandAck },
  SubmittedCode: {},
  SettledVerifyMagic: { result: MagicVerifyAck },
  ClickedResend: {},
  ClickedChangeEmail: {},
  ClickedBackToWorkspace: {},
  ClickedLogout: {},
  SettledLogout: { result: CommandAck },
  ClickedNostrSignIn: {},
  SettledNostrSignIn: { result: NostrSignInAck }
})

const isSafeNext = (raw: string): boolean => {
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return false
  if (/[\x00-\x20]/.test(raw)) return false
  if (raw === "/onboarding" || raw.startsWith("/onboarding/") || raw.startsWith("/onboarding?")) {
    return false
  }
  if (
    (raw === "/login" || raw.startsWith("/login?") || raw.startsWith("/login/")) &&
    !raw.startsWith("/login/device")
  ) {
    return false
  }
  return true
}

const isValidEmail = (raw: string): boolean => {
  const em = raw.trim()
  if (em.length < 5 || em.length > 250) return false
  const at = em.indexOf("@")
  if (at <= 0 || em.indexOf("@", at + 1) !== -1) return false
  const dot = em.lastIndexOf(".")
  if (dot <= at + 1 || dot >= em.length - 1) return false
  return !/[\s"\\]/.test(em)
}

const mapQueryError = (code: string): string | null => {
  if (code === "github_cancelled") {
    return "GitHub connection was cancelled. Connect your GitHub account to continue."
  }
  if (code === "github_link_failed") {
    return "Could not connect your GitHub account. Try again."
  }
  if (code === "oauth_failed" || code === "oauth_exchange_failed") {
    return "Log-in did not finish. Try again."
  }
  return null
}

const locationQuerySubscription = Subscription.make(
  "openagents/LoginPageLocationQuery",
  Stream.callback<typeof LoginPageMessage.Type>((queue) =>
    Effect.sync(() => {
      if (typeof window === "undefined") return
      const params = new URLSearchParams(window.location.search)
      const rawNext = (params.get("next") ?? params.get("return_to") ?? "").trim()
      const nextPath = rawNext && isSafeNext(rawNext) ? rawNext : "/chat"
      const rawErr = (params.get("error") ?? "").trim()
      const error = rawErr ? mapQueryError(rawErr) : null
      Queue.offerUnsafe(
        queue,
        LoginPageMessage.InitializedLocation({ nextPath, error })
      )
    })
  )
)

const OpenAgentsMark = <Msg>(h: Html.H<Msg>) =>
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

const GoogleMark = <Msg>(h: Html.H<Msg>) =>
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

const AppleMark = <Msg>(h: Html.H<Msg>) =>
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

/**
 * Pure Effect UI rebuild of the canonical OpenAgents `/login` page
 * (`apps/openagents-web/login-web.coax`), wired directly to WorkOS
 * Google OAuth, Apple OAuth, and 6-digit Magic Auth across Web and Desktop.
 */
export const LoginPage = Html.component({
  name: "LoginPage",
  props: LoginPageProps,
  model: LoginPageModel,
  message: LoginPageMessage,
  events: LoginPageEmit,
  queries: {
    auth: {
      query: AuthStatusQuery,
      args: ({ model }) => ({ refresh: model.authRefresh })
    }
  }
}).make({
  init: () => ({
    screen: "email" as const,
    email: "",
    sentEmail: "",
    code: "",
    pendingOrgToken: "",
    orgChoices: [],
    nextPath: "/chat",
    busy: false,
    loggedOutLocally: false,
    authRefresh: 0,
    error: null,
    info: null
  }),
  subscriptions: () => [locationQuerySubscription],
  update: {
    InitializedLocation: ($, { nextPath, error }) =>
      $.evolve({
        nextPath,
        authRefresh: $.model.authRefresh === 0 ? 1 : $.model.authRefresh,
        ...(error !== null ? { error, info: null } : {})
      }),

    ChangedEmail: ($, { value }) =>
      $.evolve({
        email: value,
        error: null
      }),

    ChangedCode: ($, { value }) =>
      $.evolve({
        code: value,
        error: null
      }),

    ClickedDesktopOAuth: ($, { provider }) => {
      if ($.model.busy) return $.model
      const emailHint = $.model.email.trim()
      return $.evolve({
        busy: true,
        error: null,
        info: null
      }).run(
        Command.map(
          DesktopOAuthLoginCommand.make({
            provider,
            ...(emailHint.length > 0 ? { emailHint } : {})
          }),
          (result) => LoginPageMessage.SettledDesktopAuth({ result })
        )
      )
    },

    PickedOrganization: ($, { organizationId }) => {
      if ($.model.busy || $.model.pendingOrgToken.length === 0) return $.model
      return $.evolve({
        busy: true,
        error: null,
        info: null
      }).run(
        Command.map(
          DesktopSelectOrgCommand.make({
            pending: $.model.pendingOrgToken,
            organizationId
          }),
          (result) => LoginPageMessage.SettledDesktopAuth({ result })
        )
      )
    },

    SettledDesktopAuth: ($, { result }) => {
      switch (result._tag) {
        case "SignedIn":
          return $.evolve({
            busy: false,
            loggedOutLocally: false,
            pendingOrgToken: "",
            orgChoices: [],
            authRefresh: $.model.authRefresh + 1,
            error: null,
            info: null
          }).emit(LoginPageEmit.SignedIn())
        case "NeedOrg":
          return $.evolve({
            busy: false,
            screen: "org" as const,
            pendingOrgToken: result.pending,
            orgChoices: [...result.organizations],
            error: null,
            info: null
          })
        case "VerifyEmail":
          return $.evolve({
            busy: false,
            screen: "code" as const,
            code: "",
            error: null,
            info: "Enter the 6-digit code we emailed you."
          }).run(
            Command.map(
              FocusLoginInputCommand.make({ testId: "login-code-input" }),
              () => Component.noop
            )
          )
        case "Cancelled":
          return $.evolve({
            busy: false,
            error: null,
            info: null
          })
        case "Failed":
          return $.evolve({
            busy: false,
            error: result.message || "Log-in did not finish. Try again.",
            info: null
          })
      }
    },

    SubmittedEmail: ($) => {
      if ($.model.busy) return $.model
      const email = $.model.email.trim().toLowerCase()
      if (!isValidEmail(email)) {
        return $.evolve({
          error: "Enter a valid email address.",
          info: null
        })
      }
      return $.evolve({
        busy: true,
        sentEmail: email,
        error: null,
        info: null
      }).run(
        Command.map(
          StartMagicAuthCommand.make({ email }),
          (result) => LoginPageMessage.SettledStartMagic({ result })
        )
      )
    },

    ClickedResend: ($) => {
      if ($.model.busy) return $.model
      const email = ($.model.sentEmail || $.model.email).trim().toLowerCase()
      if (!isValidEmail(email)) {
        return $.evolve({
          screen: "email" as const,
          error: "Enter a valid email address.",
          info: null
        })
      }
      return $.evolve({
        busy: true,
        error: null,
        info: null
      }).run(
        Command.map(
          StartMagicAuthCommand.make({ email }),
          (result) => LoginPageMessage.SettledStartMagic({ result })
        )
      )
    },

    SettledStartMagic: ($, { result }) => {
      if (result._tag === "Ok") {
        return $.evolve({
          busy: false,
          screen: "code" as const,
          code: "",
          error: null,
          info: "Enter the 6-digit code we emailed you."
        }).run(
          Command.map(
            FocusLoginInputCommand.make({ testId: "login-code-input" }),
            () => Component.noop
          )
        )
      }
      return $.evolve({
        busy: false,
        error: result.message || "Could not send log-in code. Try again.",
        info: null
      })
    },

    SubmittedCode: ($) => {
      if ($.model.busy) return $.model
      const digits = $.model.code.replace(/\D/g, "")
      if (digits.length < 4) {
        return $.evolve({
          error: "Enter the 6-digit verification code from your email.",
          info: null
        })
      }
      const email = ($.model.sentEmail || $.model.email).trim().toLowerCase()
      return $.evolve({
        busy: true,
        error: null,
        info: null
      }).run(
        Command.map(
          VerifyMagicAuthCommand.make({
            email,
            code: digits,
            next: $.model.nextPath
          }),
          (result) => LoginPageMessage.SettledVerifyMagic({ result })
        )
      )
    },

    SettledVerifyMagic: ($, { result }) => {
      if (result._tag === "Verified") {
        if ($.props.isDesktop === true) {
          return $.evolve({
            busy: false,
            loggedOutLocally: false,
            pendingOrgToken: "",
            orgChoices: [],
            authRefresh: $.model.authRefresh + 1,
            error: null,
            info: null
          }).emit(LoginPageEmit.SignedIn())
        }
        return $.evolve({
          busy: false,
          loggedOutLocally: false,
          error: null,
          info: null
        }).run(
          Command.map(
            NavigateLocationCommand.make({ href: result.next }),
            () => Component.noop
          )
        )
      }
      if (result._tag === "NeedOrg") {
        return $.evolve({
          busy: false,
          screen: "org" as const,
          pendingOrgToken: result.pending,
          orgChoices: [...result.organizations],
          error: null,
          info: null
        })
      }
      return $.evolve({
        busy: false,
        error: result.message || "That code didn't work. Check it and try again.",
        info: null
      })
    },

    ClickedChangeEmail: ($) =>
      $.evolve({
        screen: "email" as const,
        code: "",
        pendingOrgToken: "",
        orgChoices: [],
        error: null,
        info: null
      }).run(
        Command.map(
          FocusLoginInputCommand.make({ testId: "login-email-input" }),
          () => Component.noop
        )
      ),

    ClickedBackToWorkspace: ($) => $.emit(LoginPageEmit.RequestedBack()),

    ClickedLogout: ($) => {
      if ($.model.busy) return $.model
      return $.evolve({
        busy: true,
        error: null,
        info: null
      }).run(
        Command.map(
          LogoutCommand.make({}),
          (result) => LoginPageMessage.SettledLogout({ result })
        )
      )
    },

    SettledLogout: ($) =>
      $.evolve({
        busy: false,
        loggedOutLocally: true,
        screen: "email" as const,
        code: "",
        pendingOrgToken: "",
        orgChoices: [],
        authRefresh: $.model.authRefresh + 1,
        error: null,
        info: null
      }),

    ClickedNostrSignIn: ($) => {
      if ($.model.busy) return $.model
      return $.evolve({
        busy: true,
        error: null,
        info: null
      }).run(
        Command.map(
          SignInWithNostrCommand.make({ next: $.model.nextPath }),
          (result) => LoginPageMessage.SettledNostrSignIn({ result })
        )
      )
    },

    SettledNostrSignIn: ($, { result }) => {
      if (result._tag === "SignedIn") {
        if ($.props.isDesktop === true) {
          return $.evolve({
            busy: false,
            loggedOutLocally: false,
            authRefresh: $.model.authRefresh + 1,
            error: null,
            info: null
          }).emit(LoginPageEmit.SignedIn())
        }
        return $.evolve({
          busy: false,
          loggedOutLocally: false,
          error: null,
          info: null
        }).run(
          Command.map(
            NavigateLocationCommand.make({ href: result.next }),
            () => Component.noop
          )
        )
      }
      return $.evolve({
        busy: false,
        error: result.message || "Nostr sign-in did not finish. Try again.",
        info: null
      })
    }
  },
  view: (h, model) => {
    const isDesktop = h.props.isDesktop === true
    const authResult = h.queries.auth
    const authStatus = AsyncResult.isSuccess(authResult) ? authResult.value : null
    const isSignedIn = Boolean(authStatus?.signedIn) && !model.loggedOutLocally
    const dest = model.nextPath || "/chat"
    const encodedDest = encodeURIComponent(dest)

    const subtitle = isSignedIn
      ? "Your OpenAgents account is logged in"
      : model.screen === "org"
        ? "Choose an organization to continue"
        : model.screen === "code"
          ? "Enter the 6-digit code we sent to your email"
          : "Log in or create an account"

    return h.main
      .class("lw-page")
      .attrs({ "data-testid": "login-page" })
      .children(
        h.section.class("lw-box").children(
          h.header.class("lw-head").children(
            isDesktop
              ? h.div
                .class("lw-brand")
                .attrs({ "data-testid": "login-brand" })
                .children(OpenAgentsMark(h), h.span("OpenAgents"))
              : h.a
                .class("lw-brand")
                .attrs({ href: "/", "data-testid": "login-brand" })
                .children(OpenAgentsMark(h), h.span("OpenAgents")),
            h.p.class("lw-sub").children(subtitle)
          ),

          model.error !== null
            ? Alert(h, {
              color: "danger",
              variant: "soft",
              title: "Could not log in",
              description: model.error,
              attrs: { "data-testid": "login-error" }
            })
            : model.info !== null
              ? Alert(h, {
                color: "info",
                variant: "soft",
                title: "Code sent",
                description: model.info,
                attrs: { "data-testid": "login-info" }
              })
              : null,

          isSignedIn
            ? h.div.class("flex flex-col gap-[10px]").children(
              h.div.class("lw-in-card").children(
                Avatar(h, {
                  name: "Open Agents",
                  size: 36,
                  color: "secondary",
                  variant: "soft"
                }),
                h.div.class("lw-in-txt").children(
                  h.span.class("lw-in-em").children(
                    authStatus?.email || authStatus?.label || "Logged in"
                  ),
                  h.span.class("lw-in-st").children("OpenAgents Cloud session active")
                )
              ),
              isDesktop
                ? Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "lg",
                  block: true,
                  className: "lw-primary",
                  attrs: { "data-testid": "login-open-workspace" },
                  onClick: LoginPageMessage.ClickedBackToWorkspace(),
                  children: "Open Workspace"
                })
                : ButtonLink(h, {
                  href: dest,
                  native: true,
                  color: "primary",
                  variant: "solid",
                  size: "lg",
                  block: true,
                  className: "lw-primary",
                  attrs: { "data-testid": "login-open-workspace" },
                  children: "Open Workspace"
                }),
              !isDesktop && !authStatus?.githubConnected
                ? ButtonLink(h, {
                  href: `/api/auth/github/connect?return_to=${encodedDest}`,
                  color: "secondary",
                  variant: "outline",
                  size: "md",
                  block: true,
                  className: "lw-secondary-btn",
                  attrs: { "data-testid": "login-connect-github" },
                  children: "Connect GitHub"
                })
                : null,
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "md",
                block: true,
                disabled: model.busy,
                className: "lw-secondary-btn",
                attrs: { "data-testid": "login-logout-btn" },
                onClick: LoginPageMessage.ClickedLogout(),
                children: model.busy ? "Logging out…" : "Log out"
              })
            )
            : model.screen === "org"
              ? h.div.class("flex flex-col gap-[10px]").children(
                h.div.class("lw-oauth").children(
                  ...model.orgChoices.map((org) =>
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "lg",
                      block: true,
                      disabled: model.busy,
                      className: "lw-oauth-btn",
                      attrs: { "data-testid": `login-org-${org.id}` },
                      onClick: LoginPageMessage.PickedOrganization({ organizationId: org.id }),
                      children: org.name
                    }).key(org.id)
                  )
                ),
                h.div.class("lw-aux").children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "sm",
                    disabled: model.busy,
                    className: "lw-ghost-btn",
                    attrs: { "data-testid": "login-change-email-btn" },
                    onClick: LoginPageMessage.ClickedChangeEmail(),
                    children: "Back"
                  })
                )
              )
              : model.screen === "code"
                ? h.div.class("flex flex-col gap-[10px]").children(
                  model.sentEmail.length > 0
                    ? h.p.class("lw-sub").children(`Sent to ${model.sentEmail}`)
                    : null,
                  Input(h, {
                    value: model.code,
                    placeholder: "6-digit code",
                    type: "text",
                    name: "code",
                    variant: "outline",
                    size: "lg",
                    invalid: model.error !== null,
                    disabled: model.busy,
                    className: "lw-input",
                    ariaLabel: "6-digit code",
                    testId: "login-code-input",
                    attrs: {
                      autocomplete: "one-time-code",
                      inputmode: "numeric",
                      maxlength: "6"
                    },
                    onInput: (value) => LoginPageMessage.ChangedCode({ value }),
                    onKeyDown: (evt) =>
                      evt.key === "Enter" && !evt.composing
                        ? LoginPageMessage.SubmittedCode()
                        : undefined
                  }),
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "lg",
                    block: true,
                    disabled: model.busy,
                    className: "lw-primary",
                    attrs: { "data-testid": "login-submit-code" },
                    onClick: LoginPageMessage.SubmittedCode(),
                    children: model.busy
                      ? [LoadingIndicator(h, { size: 14 }), h.span("Verifying…")]
                      : h.span("Verify code")
                  }),
                  h.div.class("lw-aux").children(
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "sm",
                      disabled: model.busy,
                      className: "lw-ghost-btn",
                      attrs: { "data-testid": "login-resend-btn" },
                      onClick: LoginPageMessage.ClickedResend(),
                      children: "Resend code"
                    }),
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "sm",
                      disabled: model.busy,
                      className: "lw-ghost-btn",
                      attrs: { "data-testid": "login-change-email-btn" },
                      onClick: LoginPageMessage.ClickedChangeEmail(),
                      children: "Change email"
                    })
                  )
                )
                : h.div.class("flex flex-col gap-[10px]").children(
                  h.div.class("lw-oauth").children(
                    isDesktop
                      ? Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "lg",
                        block: true,
                        disabled: model.busy,
                        className: "lw-oauth-btn",
                        attrs: { "data-testid": "login-oauth-google" },
                        onClick: LoginPageMessage.ClickedDesktopOAuth({
                          provider: "GoogleOAuth"
                        }),
                        children: [GoogleMark(h), h.span("Continue with Google")]
                      })
                      : ButtonLink(h, {
                        href: `/api/auth/workos/oauth/start?provider=GoogleOAuth&next=${encodedDest}`,
                        color: "secondary",
                        variant: "outline",
                        size: "lg",
                        block: true,
                        className: "lw-oauth-btn",
                        attrs: { "data-testid": "login-oauth-google" },
                        children: [GoogleMark(h), h.span("Continue with Google")]
                      }),
                    isDesktop
                      ? Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "lg",
                        block: true,
                        disabled: model.busy,
                        className: "lw-oauth-btn",
                        attrs: { "data-testid": "login-oauth-apple" },
                        onClick: LoginPageMessage.ClickedDesktopOAuth({
                          provider: "AppleOAuth"
                        }),
                        children: [AppleMark(h), h.span("Continue with Apple")]
                      })
                      : ButtonLink(h, {
                        href: `/api/auth/workos/oauth/start?provider=AppleOAuth&next=${encodedDest}`,
                        color: "secondary",
                        variant: "outline",
                        size: "lg",
                        block: true,
                        className: "lw-oauth-btn",
                        attrs: { "data-testid": "login-oauth-apple" },
                        children: [AppleMark(h), h.span("Continue with Apple")]
                      })
                  ),
                  h.div.class("lw-or").children("OR"),
                  Input(h, {
                    value: model.email,
                    placeholder: "Email address",
                    type: "email",
                    name: "email",
                    variant: "outline",
                    size: "lg",
                    invalid: model.error !== null,
                    disabled: model.busy,
                    className: "lw-input",
                    ariaLabel: "Email address",
                    testId: "login-email-input",
                    attrs: {
                      autocomplete: "email",
                      inputmode: "email"
                    },
                    onInput: (value) => LoginPageMessage.ChangedEmail({ value }),
                    onKeyDown: (evt) =>
                      evt.key === "Enter" && !evt.composing
                        ? LoginPageMessage.SubmittedEmail()
                        : undefined
                  }),
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "lg",
                    block: true,
                    disabled: model.busy,
                    className: "lw-primary",
                    attrs: { "data-testid": "login-submit-email" },
                    onClick: LoginPageMessage.SubmittedEmail(),
                    children: model.busy
                      ? [LoadingIndicator(h, { size: 14 }), h.span("Sending code…")]
                      : h.span("Log in")
                  }),
                  h.div.class("flex justify-center pt-1").children(
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      disabled: model.busy,
                      className: "lw-ghost-btn",
                      attrs: { "data-testid": "login-nostr-nip98-link" },
                      onClick: LoginPageMessage.ClickedNostrSignIn(),
                      children: "Sign in with Nostr (NIP-98)"
                    })
                  ),
                  h.div
                    .class(
                      "mt-2 rounded-lg border border-border-subtle bg-surface-elevated/60 px-3 py-2.5 text-[11px] leading-relaxed text-secondary"
                    )
                    .attrs({ "data-testid": "login-credits-disclosure" })
                    .children(
                      isDesktop
                        ? `Free locally with your own API keys or local models. Sign in with Email, Google, or Apple for $${TRIAL_CREDIT_DOLLARS}.00 in non-expiring cloud trial credits (no GitHub required), plus $${STARTER_CREDIT_DOLLARS} (${STARTER_CREDIT_EXPIRY_DAYS}-day expiry, first ${STARTER_MAX_CLAIMS} testers) when you connect a ${STARTER_GITHUB_MIN_AGE_DAYS}+ day old GitHub account.`
                        : `Email, Google, and Apple accounts start with $${TRIAL_CREDIT_DOLLARS}.00 in free non-expiring cloud credits (no GitHub required). Connect a ${STARTER_GITHUB_MIN_AGE_DAYS}+ day old GitHub account anytime to unlock $${STARTER_CREDIT_DOLLARS} (${STARTER_CREDIT_EXPIRY_DAYS}-day expiry, first ${STARTER_MAX_CLAIMS} testers), or bring your own API keys (including with Nostr NIP-98).`
                    )
                ),

          isDesktop && !isSignedIn
            ? h.div.class("flex justify-center pt-1").children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "sm",
                disabled: model.busy,
                className: "lw-ghost-btn",
                attrs: { "data-testid": "login-back-btn" },
                onClick: LoginPageMessage.ClickedBackToWorkspace(),
                children: "Back to workspace"
              })
            )
            : null
        ),

        h.footer.class("lw-foot").children(
          h.span("By continuing, you agree to our "),
          h.a
            .attrs({
              href: isDesktop ? "https://openagents.com/terms" : "/terms",
              target: isDesktop ? "_blank" : undefined,
              rel: isDesktop ? "noopener noreferrer" : undefined
            })
            .children("Terms of Service"),
          h.span(" and "),
          h.a
            .attrs({
              href: isDesktop ? "https://openagents.com/privacy" : "/privacy",
              target: isDesktop ? "_blank" : undefined,
              rel: isDesktop ? "noopener noreferrer" : undefined
            })
            .children("Privacy Policy"),
          h.span(".")
        )
      )
  }
})
