import { Command, Component, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { AuthProviderDivider, AuthScreen, AuthShowcasePanel, RingGlyph } from "@openagentsinc/ui"
import { AppleMark, GoogleMark } from "@openagentsinc/ui/icons"
import {
  Alert,
  Button,
  ButtonLink,
  Input,
  LoadingIndicator
} from "@openagentsinc/ui/primitives"
import { SiteHeader } from "../components/SiteChrome.ts"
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
  isDesktop: Schema.optional(Schema.Boolean),
  initialNextPath: Schema.optional(Schema.String),
  initialError: Schema.optional(Schema.String)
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
    return "GitHub sign-in cancelled — connect GitHub to continue."
  }
  if (code === "github_link_failed") {
    return "GitHub connection failed — try again."
  }
  if (code === "oauth_failed" || code === "oauth_exchange_failed") {
    return "Login incomplete — try again."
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

/**
 * Pure Effect UI rebuild of the canonical OpenAgents `/login` page
 * (`metaverse/web/login-web.coax`), wired directly to WorkOS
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
  init: ({ props }) => {
    const rawNext = (props.initialNextPath ?? "").trim()
    const nextPath = rawNext.length > 0 && isSafeNext(rawNext) ? rawNext : "/chat"
    const rawErr = (props.initialError ?? "").trim()
    const error = rawErr.length > 0 ? mapQueryError(rawErr) : null
    return {
      screen: "email" as const,
      email: "",
      sentEmail: "",
      code: "",
      pendingOrgToken: "",
      orgChoices: [],
      nextPath,
      busy: false,
      loggedOutLocally: false,
      authRefresh: 0,
      error,
      info: null
    }
  },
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
            error: result.message || "Login incomplete — try again.",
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
        error: result.message || "Could not send login code — try again.",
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
        error: result.message || "Invalid verification code — check and try again.",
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
        error: result.message || "Nostr sign-in incomplete — try again.",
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

    const heading = isSignedIn
      ? "Logged in"
      : model.screen === "org"
        ? "Choose an organization"
        : model.screen === "code"
          ? "Check your inbox"
          : "Log in to OpenAgents"

    const subtitle = isSignedIn
      ? authStatus?.email || authStatus?.label || "Your account"
      : model.screen === "org"
        ? "Select a workspace to continue."
        : model.screen === "code"
          ? model.sentEmail.length > 0
            ? `Enter the code sent to ${model.sentEmail}`
            : "Enter your 6-digit code"
          : "Continue with email or provider."

    const alertView =
      model.error !== null
        ? Alert(h, {
            color: "danger",
            variant: "soft",
            description: model.error,
            attrs: { "data-testid": "login-error" }
          })
        : model.info !== null
          ? Alert(h, {
              color: "info",
              variant: "soft",
              description: model.info,
              attrs: { "data-testid": "login-info" }
            })
          : undefined

    const bodyView = h.div.class("oa-auth-form").children(
      isSignedIn
        ? h.div.class("lw-stack").children(
            h.div.class("lw-in-card").children(
              RingGlyph(h, { state: "semantic", tone: "ok", size: 10, label: "Logged in" }),
              h.span.class("lw-in-em").children(
                authStatus?.email || authStatus?.label || "Your account"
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
                  children: "Open workspace"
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
                  children: "Open workspace"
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
              loading: model.busy,
              className: "lw-secondary-btn",
              attrs: { "data-testid": "login-logout-btn" },
              onClick: LoginPageMessage.ClickedLogout(),
              children: model.busy ? "Logging out…" : "Log out"
            })
          )
        : model.screen === "org"
          ? h.div.class("lw-stack").children(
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
            ? h.div.class("oa-auth-form").children(
                h.div.class("oa-auth-field").children(
                  h.label.class("oa-auth-label").attrs({ for: "login-code-field" }).children("6-digit code"),
                  Input(h, {
                    value: model.code,
                    placeholder: "000000",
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
                      id: "login-code-field",
                      autocomplete: "one-time-code",
                      inputmode: "numeric",
                      maxlength: "6"
                    },
                    onInput: (value) => LoginPageMessage.ChangedCode({ value }),
                    onKeyDown: (evt) =>
                      evt.key === "Enter" && !evt.composing
                        ? LoginPageMessage.SubmittedCode()
                        : undefined
                  })
                ),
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
            : h.div.class("oa-auth-form").children(
                h.div.class("oa-auth-field").children(
                  h.label.class("oa-auth-label").attrs({ for: "login-email-field" }).children("Email address"),
                  Input(h, {
                    value: model.email,
                    placeholder: "you@company.com",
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
                      id: "login-email-field",
                      autocomplete: "email",
                      inputmode: "email"
                    },
                    onInput: (value) => LoginPageMessage.ChangedEmail({ value }),
                    onKeyDown: (evt) =>
                      evt.key === "Enter" && !evt.composing
                        ? LoginPageMessage.SubmittedEmail()
                        : undefined
                  })
                ),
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
                AuthProviderDivider(h, "Or continue with"),
                h.div.class("oa-auth-providers").children(
                  isDesktop
                    ? Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "lg",
                        block: true,
                        disabled: model.busy,
                        className: "lw-oauth-btn",
                        attrs: { "data-testid": "login-oauth-google", "aria-label": "Continue with Google" },
                        onClick: LoginPageMessage.ClickedDesktopOAuth({
                          provider: "GoogleOAuth"
                        }),
                        children: [GoogleMark(h), h.span("Google")]
                      })
                    : ButtonLink(h, {
                        href: `/api/auth/workos/oauth/start?provider=GoogleOAuth&next=${encodedDest}`,
                        color: "secondary",
                        variant: "outline",
                        size: "lg",
                        block: true,
                        className: "lw-oauth-btn",
                        attrs: { "data-testid": "login-oauth-google", "aria-label": "Continue with Google" },
                        children: [GoogleMark(h), h.span("Google")]
                      }),
                  isDesktop
                    ? Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "lg",
                        block: true,
                        disabled: model.busy,
                        className: "lw-oauth-btn",
                        attrs: { "data-testid": "login-oauth-apple", "aria-label": "Continue with Apple" },
                        onClick: LoginPageMessage.ClickedDesktopOAuth({
                          provider: "AppleOAuth"
                        }),
                        children: [AppleMark(h), h.span("Apple")]
                      })
                    : ButtonLink(h, {
                        href: `/api/auth/workos/oauth/start?provider=AppleOAuth&next=${encodedDest}`,
                        color: "secondary",
                        variant: "outline",
                        size: "lg",
                        block: true,
                        className: "lw-oauth-btn",
                        attrs: { "data-testid": "login-oauth-apple", "aria-label": "Continue with Apple" },
                        children: [AppleMark(h), h.span("Apple")]
                      })
                ),
                isDesktop
                  ? h.p
                      .class("lw-line")
                      .attrs({ "data-testid": "login-local-line" })
                      .children("Free with local models or your own keys.")
                  : null
              ),
      isDesktop && !isSignedIn
        ? h.div.class("lw-aux").children(
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "sm",
              disabled: model.busy,
              className: "lw-ghost-btn",
              attrs: { "data-testid": "login-back-btn" },
              onClick: LoginPageMessage.ClickedBackToWorkspace(),
              children: "Back"
            })
          )
        : null
    )

    const footerView = h.span.children(
      h.span("Continuing agrees to our "),
      h.a
        .attrs({
          href: isDesktop ? "https://openagents.com/terms" : "/terms",
          target: isDesktop ? "_blank" : undefined,
          rel: isDesktop ? "noopener noreferrer" : undefined,
          "data-native-nav": isDesktop ? undefined : "true",
          "data-testid": "login-terms-link"
        })
        .children("Terms of Service"),
      h.span(" and "),
      h.a
        .attrs({
          href: isDesktop ? "https://openagents.com/privacy" : "/privacy",
          target: isDesktop ? "_blank" : undefined,
          rel: isDesktop ? "noopener noreferrer" : undefined,
          "data-native-nav": isDesktop ? undefined : "true",
          "data-testid": "login-privacy-link"
        })
        .children("Privacy Policy"),
      h.span(".")
    )

    const asideView = isDesktop
      ? undefined
      : AuthShowcasePanel(h, {
          nodes: [
            { label: "Local Psionic", icon: "laptop" },
            { label: "Cloud Sandboxes", icon: "cloud" },
            { label: "Agent Proxy", icon: "shield" },
            { label: "Agent Q", tone: "ok" }
          ],
          statusRows: [
            { label: "Psionic Qwen 4", detail: "1M context, open weights", meta: "ready", tone: "ok" },
            { label: "Agent Proxy", detail: "zero-secret vault injection", meta: "active", tone: "ok" },
            { label: "Micro-VM", detail: "macOS and Linux isolation", meta: "isolated", tone: "info" }
          ],
          caption: "One workspace across desktop, web, iOS, and CLI."
        })

    return AuthScreen(h, {
      variant: isDesktop ? "card" : "split",
      className: "lw-auth-root",
      testId: "login-page",
      brandTestId: "login-brand",
      subtitleTestId: "login-subtitle",
      header: isDesktop ? undefined : SiteHeader(h, "/login"),
      heading,
      subtitle,
      alert: alertView,
      body: bodyView,
      footer: footerView,
      aside: asideView
    })
  }
})
