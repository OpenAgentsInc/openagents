import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  authKindDisplayLabel,
  DisconnectProviderAccountAck,
  MANAGED_PROVIDER_ACCOUNT_ID,
  ProviderAccountMutationAck,
  ProviderAccountPublic,
  ProviderOAuthCallbackMode,
  ProviderOAuthKind,
  providerDisplayName,
  scopeDisplayLabel,
  StartProviderOAuthAck,
  statusDisplayLabel,
  type ProviderKind
} from "@openagentsinc/shared/provider-accounts.ts"
import { formatResetCountdown } from "@openagentsinc/shared/usage.ts"
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle
} from "@openagentsinc/ui/ai"
import {
  Icon,
  type IconName
} from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  ButtonLink,
  CopyButton,
  Input,
  RedactedText,
  SegmentedControl,
  StatusDot
} from "@openagentsinc/ui/primitives"
import {
  DisconnectProviderAccountCommand,
  OpenProviderAuthUrlCommand,
  RefreshProviderAccountCommand,
  StartProviderOAuthCommand
} from "../commands/ProviderAccountCommands.ts"
import { CommandAck, DisconnectGitHubCommand } from "../commands/SessionCommands.ts"
import { ProviderAccountsQuery } from "../queries/ProviderAccountQueries.ts"
import { ProviderCredentialForm } from "./ProviderCredentialForm.ts"
import { ProviderOAuthCallbackForm } from "./ProviderOAuthCallbackForm.ts"

export const ConnectedAccountsPanelProps = Schema.Struct({
  workosEnabled: Schema.Boolean,
  githubConnected: Schema.Boolean,
  githubNeedsReauth: Schema.Boolean,
  githubLogin: Schema.optional(Schema.NullOr(Schema.String)),
  githubScopes: Schema.optional(Schema.Array(Schema.String)),
  creditsDisplay: Schema.String,
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  signedIn: Schema.optional(Schema.Boolean),
  isDesktop: Schema.optional(Schema.Boolean),
  authChecked: Schema.optional(Schema.Boolean)
})
export type ConnectedAccountsPanelProps = typeof ConnectedAccountsPanelProps.Type

export const ConnectedAccountsPanelEvents = UiSchema.TaggedEnum({
  ChangedAuth: {},
  RequestedOpenUsage: {}
})
export type ConnectedAccountsPanelEvents = typeof ConnectedAccountsPanelEvents.Type

const ConnectProviderTab = Schema.Literals(["anthropic", "openai", "google"])
type ConnectProviderTab = typeof ConnectProviderTab.Type

const ConnectMethodKey = Schema.Literals([
  "oauth",
  "api_key",
  "setup_token",
  "bedrock",
  "vertex"
])
type ConnectMethodKey = typeof ConnectMethodKey.Type

const PendingOAuthState = Schema.Struct({
  flowId: Schema.String,
  provider: ProviderOAuthKind,
  label: Schema.String,
  authorizeUrl: Schema.String,
  redirectUri: Schema.String,
  callbackMode: ProviderOAuthCallbackMode,
  expiresAtMs: Schema.Number
})

const ConnectedAccountsPanelModel = Schema.Struct({
  refresh: Schema.Number,
  selectedId: Schema.String,
  addingProvider: Schema.NullOr(ConnectProviderTab),
  connectMethod: ConnectMethodKey,
  oauthLabelDraft: Schema.String,
  startingOAuth: Schema.Boolean,
  pendingOAuth: Schema.NullOr(PendingOAuthState),
  busyAccountId: Schema.NullOr(Schema.String),
  confirmDisconnectId: Schema.NullOr(Schema.String),
  disconnectingGitHub: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})

const ConnectedAccountsPanelMessage = UiSchema.TaggedEnum({
  SelectedEntry: { id: Schema.String },
  ClickedStartAddAccount: { provider: ConnectProviderTab },
  PickedConnectProvider: { provider: Schema.String },
  PickedConnectMethod: { method: Schema.String },
  EditedOAuthLabel: { value: Schema.String },
  ClickedStartOAuth: { provider: ProviderOAuthKind },
  SettledStartOAuth: { result: StartProviderOAuthAck },
  ClickedOpenOAuthUrl: { url: Schema.String },
  CancelledOAuth: {},
  CompletedOAuthAccount: { account: ProviderAccountPublic },
  SavedCredentialAccount: { account: ProviderAccountPublic },
  CancelledCredentialForm: {},
  ClickedRefreshAll: {},
  ClickedRefreshAccount: { providerAccountId: Schema.String },
  SettledRefreshAccount: { result: ProviderAccountMutationAck },
  ClickedRequestDisconnect: { providerAccountId: Schema.String },
  ClickedCancelDisconnect: {},
  ClickedConfirmDisconnect: { providerAccountId: Schema.String },
  SettledDisconnect: { result: DisconnectProviderAccountAck },
  ClickedDisconnectGitHub: {},
  SettledDisconnectGitHub: { result: CommandAck },
  ClickedOpenUsage: {},
  ReportedOAuthRedirectError: { message: Schema.String }
})
type ConnectedAccountsPanelMessage = typeof ConnectedAccountsPanelMessage.Type

const formatOAuthRedirectError = (code: string): string => {
  switch (code.trim()) {
    case "unsupported_provider":
      return "Unsupported OAuth provider."
    case "invalid_oauth_state":
    case "oauth_invalid_state":
      return "Sign-in state could not be verified or expired. Please try connecting again."
    case "invalid_oauth_issuer":
      return "Sign-in response came from an unexpected issuer. Please try again."
    case "oauth_not_configured":
      return "OAuth sign-in is not configured on this server."
    case "oauth_exchange_failed":
      return "Provider sign-in failed while exchanging the authorization code. Please try again."
    default:
      return `Provider sign-in failed (${code.trim().slice(0, 64)}). Please try again.`
  }
}

const oauthRedirectErrorSubscription = Subscription.make(
  "openagents/ConnectedAccountsOAuthError",
  Stream.callback<ConnectedAccountsPanelMessage>((queue) =>
    Effect.sync(() => {
      if (typeof window === "undefined") return
      try {
        const search = window.location?.search ?? ""
        if (!search) return
        const code = new URLSearchParams(search).get("oauth_error")?.trim() ?? ""
        if (code.length > 0) {
          Queue.offerUnsafe(
            queue,
            ConnectedAccountsPanelMessage.ReportedOAuthRedirectError({
              message: formatOAuthRedirectError(code)
            })
          )
        }
      } catch {
        // Ignore malformed browser query string
      }
    })
  )
)

const GITHUB_ENTRY_ID = "__github__"

const defaultMethodForProvider = (provider: ConnectProviderTab): ConnectMethodKey =>
  provider === "anthropic" ? "api_key" : "oauth"

const iconForProvider = (provider: ProviderKind | "github"): IconName => {
  switch (provider) {
    case "anthropic":
      return "sparkles"
    case "openai":
      return "bot"
    case "google":
      return "globe"
    case "openagents":
      return "credit-card"
    case "github":
      return "git-branch"
  }
}

const formatContextWindow = (tokens: number): string => {
  if (!Number.isFinite(tokens) || tokens <= 0) return ""
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`
  return `${Math.round(tokens / 1_000)}k`
}

const badgeColorForStatus = (
  status: ProviderAccountPublic["status"]
): "success" | "warning" | "danger" | "secondary" => {
  switch (status) {
    case "connected":
      return "success"
    case "needs_reauth":
    case "rate_limited":
      return "warning"
    case "error":
      return "danger"
    case "disconnected":
      return "secondary"
  }
}

const dotStatusForAccount = (
  status: ProviderAccountPublic["status"]
): "ready" | "error" | "idle" => {
  if (status === "connected") return "ready"
  if (status === "error" || status === "needs_reauth" || status === "rate_limited") return "error"
  return "idle"
}

export const ConnectedAccountsPanel = Html.component({
  name: "ConnectedAccountsPanel",
  props: ConnectedAccountsPanelProps,
  model: ConnectedAccountsPanelModel,
  message: ConnectedAccountsPanelMessage,
  events: ConnectedAccountsPanelEvents,
  queries: {
    providerAccounts: {
      query: ProviderAccountsQuery,
      args: ({ model, props }) => ({
        refresh: model.refresh,
        ...(props.teamId !== undefined ? { teamId: props.teamId } : {})
      })
    }
  },
  restore: (model) => ({
    ...model,
    busyAccountId: null,
    startingOAuth: false,
    confirmDisconnectId: null,
    pendingOAuth: null,
    disconnectingGitHub: false,
    error: null,
    notice: null
  })
}).make({
  init: () => ({
    refresh: 0,
    selectedId: MANAGED_PROVIDER_ACCOUNT_ID,
    addingProvider: null,
    connectMethod: "oauth" as const,
    oauthLabelDraft: "",
    startingOAuth: false,
    pendingOAuth: null,
    busyAccountId: null,
    confirmDisconnectId: null,
    disconnectingGitHub: false,
    error: null,
    notice: null
  }),
  subscriptions: () => [oauthRedirectErrorSubscription],
  update: {
    SelectedEntry: ($, { id }) =>
      $.evolve({
        selectedId: id,
        addingProvider: null,
        pendingOAuth: null,
        confirmDisconnectId: null,
        error: null,
        notice: null
      }),

    ClickedStartAddAccount: ($, { provider }) =>
      $.evolve({
        addingProvider: provider,
        connectMethod: defaultMethodForProvider(provider),
        oauthLabelDraft: "",
        pendingOAuth: null,
        confirmDisconnectId: null,
        error: null,
        notice: null
      }),

    PickedConnectProvider: ($, { provider }) => {
      const next: ConnectProviderTab =
        provider === "anthropic" || provider === "openai" || provider === "google"
          ? provider
          : "openai"
      return $.evolve({
        addingProvider: next,
        connectMethod: defaultMethodForProvider(next),
        oauthLabelDraft: "",
        pendingOAuth: null,
        error: null
      })
    },

    PickedConnectMethod: ($, { method }) => {
      const next: ConnectMethodKey =
        method === "oauth" ||
        method === "api_key" ||
        method === "setup_token" ||
        method === "bedrock" ||
        method === "vertex"
          ? method
          : "api_key"
      return $.evolve({
        connectMethod: next,
        pendingOAuth: null,
        error: null
      })
    },

    EditedOAuthLabel: ($, { value }) => $.evolve({ oauthLabelDraft: value, error: null }),

    ClickedStartOAuth: ($, { provider }) => {
      if ($.model.startingOAuth) return $.model
      const labelTrimmed = $.model.oauthLabelDraft.trim()
      return $.evolve({ startingOAuth: true, error: null, notice: null }).run(
        Command.map(
          StartProviderOAuthCommand.make({
            provider,
            ...(labelTrimmed.length > 0 ? { label: labelTrimmed } : {}),
            ...($.props.teamId !== undefined ? { teamId: $.props.teamId } : {}),
            returnTo: "/settings/accounts"
          }),
          (result) => ConnectedAccountsPanelMessage.SettledStartOAuth({ result })
        )
      )
    },

    SettledStartOAuth: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({
          startingOAuth: false,
          error: result.message
        })
      }
      const label =
        $.model.oauthLabelDraft.trim() ||
        (result.provider === "openai" ? "OpenAI / Codex" : "Google / Gemini")
      return $.evolve({
        startingOAuth: false,
        error: null,
        pendingOAuth: {
          flowId: result.flowId,
          provider: result.provider,
          label,
          authorizeUrl: result.authorizeUrl,
          redirectUri: result.redirectUri,
          callbackMode: result.callbackMode,
          expiresAtMs: result.expiresAtMs
        }
      })
    },

    ClickedOpenOAuthUrl: ($, { url }) =>
      $.run(OpenProviderAuthUrlCommand.make({ url })),

    CancelledOAuth: ($) => $.evolve({ pendingOAuth: null, error: null }),

    CompletedOAuthAccount: ($, { account }) =>
      $.evolve({
        addingProvider: null,
        pendingOAuth: null,
        oauthLabelDraft: "",
        selectedId: account.providerAccountId,
        refresh: $.model.refresh + 1,
        error: null,
        notice: `Connected ${account.label}.`
      }),

    SavedCredentialAccount: ($, { account }) =>
      $.evolve({
        addingProvider: null,
        selectedId: account.providerAccountId,
        refresh: $.model.refresh + 1,
        error: null,
        notice: `Connected ${account.label}.`
      }),

    CancelledCredentialForm: ($) =>
      $.evolve({
        addingProvider: null,
        error: null
      }),

    ClickedRefreshAll: ($) =>
      $.evolve({
        refresh: $.model.refresh + 1,
        error: null,
        notice: null
      }),

    ClickedRefreshAccount: ($, { providerAccountId }) => {
      if ($.model.busyAccountId !== null) return $.model
      return $.evolve({
        busyAccountId: providerAccountId,
        error: null,
        notice: null
      }).run(
        Command.map(
          RefreshProviderAccountCommand.make({ providerAccountId, force: true }),
          (result) => ConnectedAccountsPanelMessage.SettledRefreshAccount({ result })
        )
      )
    },

    SettledRefreshAccount: ($, { result }) =>
      result._tag === "Saved"
        ? $.evolve({
            busyAccountId: null,
            refresh: $.model.refresh + 1,
            error: null,
            notice: `Refreshed ${result.account.label}.`
          })
        : $.evolve({
            busyAccountId: null,
            error: result.message
          }),

    ClickedRequestDisconnect: ($, { providerAccountId }) =>
      $.evolve({ confirmDisconnectId: providerAccountId, error: null, notice: null }),

    ClickedCancelDisconnect: ($) => $.evolve({ confirmDisconnectId: null }),

    ClickedConfirmDisconnect: ($, { providerAccountId }) => {
      if ($.model.busyAccountId !== null) return $.model
      return $.evolve({
        busyAccountId: providerAccountId,
        confirmDisconnectId: null,
        error: null,
        notice: null
      }).run(
        Command.map(
          DisconnectProviderAccountCommand.make({ providerAccountId }),
          (result) => ConnectedAccountsPanelMessage.SettledDisconnect({ result })
        )
      )
    },

    SettledDisconnect: ($, { result }) =>
      result._tag === "Disconnected"
        ? $.evolve({
            busyAccountId: null,
            selectedId: MANAGED_PROVIDER_ACCOUNT_ID,
            refresh: $.model.refresh + 1,
            error: null,
            notice: "Provider account disconnected."
          })
        : $.evolve({
            busyAccountId: null,
            error: result.message
          }),

    ClickedDisconnectGitHub: ($) => {
      if ($.model.disconnectingGitHub) return $.model
      return $.evolve({ disconnectingGitHub: true, error: null, notice: null }).run(
        Command.map(
          DisconnectGitHubCommand.make({}),
          (result) => ConnectedAccountsPanelMessage.SettledDisconnectGitHub({ result })
        )
      )
    },

    SettledDisconnectGitHub: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({
            disconnectingGitHub: false,
            error: null,
            notice: "GitHub disconnected."
          }).emit(ConnectedAccountsPanelEvents.ChangedAuth())
        : $.evolve({
            disconnectingGitHub: false,
            error: result.message
          }),

    ClickedOpenUsage: ($) => $.emit(ConnectedAccountsPanelEvents.RequestedOpenUsage()),

    ReportedOAuthRedirectError: ($, { message }) =>
      $.evolve({
        error: message,
        notice: null
      })
  },
  view: (h, model) => {
    const props = h.props
    const queryRes = h.queries.providerAccounts
    const loadedAccounts: ReadonlyArray<ProviderAccountPublic> = AsyncResult.isSuccess(queryRes)
      ? queryRes.value.accounts
      : []
    const isLoading = AsyncResult.isInitial(queryRes) && !AsyncResult.isSuccess(queryRes)
    const queryError = AsyncResult.isFailure(queryRes) ? "Could not load connected provider accounts." : null

    const managedAccount =
      loadedAccounts.find((a) => a.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID) ?? null
    const byoAccounts = loadedAccounts.filter(
      (a) => a.providerAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
    )
    const selectedAccount =
      model.addingProvider === null && model.selectedId !== GITHUB_ENTRY_ID
        ? (loadedAccounts.find((a) => a.providerAccountId === model.selectedId) ??
          loadedAccounts[0] ??
          null)
        : null

    const githubConnectHref = `/api/auth/github/connect?return_to=${encodeURIComponent("/settings/accounts")}`

    const renderMasterRow = (opts: {
      readonly key: string
      readonly id: string
      readonly icon: IconName
      readonly title: string
      readonly subtitle: string
      readonly dotStatus: "ready" | "error" | "idle"
      readonly scopeTag?: string | undefined
      readonly testId: string
      readonly onClick: ConnectedAccountsPanelMessage
    }) => {
      const isSelected = model.addingProvider === null && model.selectedId === opts.id
      return Button(h, {
        key: opts.key,
        color: "secondary",
        variant: isSelected ? "soft" : "ghost",
        size: "sm",
        className: "w-full !h-auto !justify-start !px-2.5 !py-2 text-left",
        attrs: {
          "data-testid": opts.testId,
          "data-selected": isSelected ? "true" : "false"
        },
        onClick: opts.onClick,
        children: h.div.class("flex w-full min-w-0 items-start gap-2").children(
          h.span.class("mt-0.5 shrink-0 text-secondary").children(
            Icon(h, { name: opts.icon, size: 14 })
          ),
          h.div.class("flex min-w-0 flex-1 flex-col gap-0.5").children(
            h.div.class("flex items-center justify-between gap-1.5").children(
              h.span.class("truncate text-xs font-medium text-primary").children(opts.title),
              StatusDot(h, { status: opts.dotStatus })
            ),
            h.div.class("flex items-center justify-between gap-1 text-[11px] text-tertiary").children(
              h.span.class("truncate").children(opts.subtitle),
              opts.scopeTag
                ? h.span.class("shrink-0 font-mono text-[10px] text-secondary").children(opts.scopeTag)
                : null
            )
          )
        )
      })
    }

    const renderAddAccountView = (provider: ConnectProviderTab) => {
      const methodOptions =
        provider === "openai"
          ? [
              { value: "oauth", label: "ChatGPT / OpenAI OAuth" },
              { value: "api_key", label: "OpenAI API Key" }
            ]
          : provider === "google"
            ? [
                { value: "oauth", label: "Google OAuth" },
                { value: "api_key", label: "Gemini API Key" },
                { value: "vertex", label: "Vertex AI" }
              ]
            : [
                { value: "api_key", label: "API Key" },
                { value: "setup_token", label: "Setup Token" },
                { value: "bedrock", label: "Bedrock" },
                { value: "vertex", label: "Vertex AI" }
              ]

      const effectiveMethod = methodOptions.some((o) => o.value === model.connectMethod)
        ? model.connectMethod
        : defaultMethodForProvider(provider)

      const isOAuth =
        (provider === "openai" || provider === "google") && effectiveMethod === "oauth"

      return h.div
        .attrs({ "data-testid": "connected-accounts-add-pane" })
        .class("flex flex-col gap-4")
        .children(
          h.div.class("flex flex-col gap-1").children(
            h.h3.class("text-sm font-semibold text-primary").children(
              `Connect ${providerDisplayName(provider)}`
            ),
            h.p.class("text-xs text-secondary").children(
              provider === "anthropic"
                ? "Connect an Anthropic API key, Claude setup-token, Amazon Bedrock, or Vertex AI for Cloud + Local execution. Local `claude auth login` CLI sessions appear automatically as Local only."
                : provider === "openai"
                  ? "Sign in with your ChatGPT / OpenAI account (PKCE OAuth) or enter an OpenAI API key for Cloud + Local execution."
                  : "Sign in with Google OAuth, enter a Gemini API key, or configure Vertex AI for Cloud + Local execution."
            )
          ),

          SegmentedControl(h, {
            key: "connect-provider-selector",
            value: provider,
            size: "sm",
            ariaLabel: "Choose provider",
            testId: "connect-provider-selector",
            options: [
              { value: "anthropic", label: "Claude" },
              { value: "openai", label: "OpenAI / Codex" },
              { value: "google", label: "Google / Gemini" }
            ],
            onChange: (value) =>
              ConnectedAccountsPanelMessage.PickedConnectProvider({ provider: value })
          }),

          SegmentedControl(h, {
            key: `connect-method-${provider}`,
            value: effectiveMethod,
            size: "sm",
            ariaLabel: "Authentication method",
            testId: "connect-method-selector",
            options: methodOptions,
            onChange: (value) =>
              ConnectedAccountsPanelMessage.PickedConnectMethod({ method: value })
          }),

          isOAuth
            ? model.pendingOAuth !== null && model.pendingOAuth.provider === provider
              ? h.div
                  .attrs({ "data-testid": "provider-oauth-waiting-panel" })
                  .class("flex flex-col gap-3 rounded-lg border border-default bg-surface-secondary p-3.5")
                  .children(
                    h.div.class("flex items-center justify-between gap-2").children(
                      h.div.class("flex flex-col gap-0.5").children(
                        h.span.class("text-xs font-medium text-primary").children(
                          `Waiting for ${providerDisplayName(provider)} sign-in`
                        ),
                        h.span.class("text-[11px] text-secondary").children(
                          "Complete sign-in in your browser, then return here or paste the redirect URL below."
                        )
                      ),
                      Badge(h, {
                        color: "secondary",
                        variant: "soft",
                        size: "sm",
                        children: "Cloud + Local"
                      })
                    ),

                    h.div.class("flex flex-wrap items-center gap-2").children(
                      Button(h, {
                        color: "primary",
                        variant: "solid",
                        size: "xs",
                        attrs: { "data-testid": "provider-oauth-open-btn" },
                        onClick: ConnectedAccountsPanelMessage.ClickedOpenOAuthUrl({
                          url: model.pendingOAuth.authorizeUrl
                        }),
                        children: [
                          Icon(h, { name: "external-link", size: 12 }),
                          h.span("Open sign-in page")
                        ]
                      }),
                      CopyButton(h, {
                        key: `copy-oauth-${model.pendingOAuth.flowId}`,
                        props: {
                          copyValue: model.pendingOAuth.authorizeUrl,
                          label: "Copy sign-in link",
                          copiedLabel: "Copied link",
                          variant: "outline",
                          size: "xs",
                          testId: "provider-oauth-copy-btn"
                        }
                      })
                    ),

                    ProviderOAuthCallbackForm(h, {
                      key: `oauth-callback-${model.pendingOAuth.flowId}`,
                      props: {
                        provider,
                        flowId: model.pendingOAuth.flowId,
                        label: model.pendingOAuth.label,
                        redirectUri: model.pendingOAuth.redirectUri
                      },
                      onEmit: {
                        Completed: ({ account }) =>
                          ConnectedAccountsPanelMessage.CompletedOAuthAccount({ account }),
                        Cancelled: () => ConnectedAccountsPanelMessage.CancelledOAuth()
                      }
                    })
                  )
              : h.div
                  .class("flex flex-col gap-3 rounded-lg border border-subtle bg-surface p-3.5")
                  .children(
                    h.div.class("flex flex-col gap-1").children(
                      h.label.class("text-xs font-medium text-secondary").children(
                        "Account label (optional)"
                      ),
                      Input(h, {
                        value: model.oauthLabelDraft,
                        size: "sm",
                        placeholder:
                          provider === "openai" ? "Personal ChatGPT / Work Codex" : "Personal Google / Work GCP",
                        disabled: model.startingOAuth,
                        testId: "provider-oauth-label-input",
                        ariaLabel: "Account label",
                        onInput: (value) =>
                          ConnectedAccountsPanelMessage.EditedOAuthLabel({ value })
                      })
                    ),
                    h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                      Badge(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "sm",
                        children: "PKCE S256 · Cloud + Local"
                      }),
                      Button(h, {
                        color: "primary",
                        variant: "solid",
                        size: "xs",
                        loading: model.startingOAuth,
                        disabled: model.startingOAuth,
                        attrs: { "data-testid": `provider-oauth-start-${provider}-btn` },
                        onClick: ConnectedAccountsPanelMessage.ClickedStartOAuth({ provider }),
                        children: [
                          Icon(h, { name: "external-link", size: 12 }),
                          h.span(
                            provider === "openai"
                              ? "Connect with ChatGPT / OpenAI"
                              : "Connect with Google"
                          )
                        ]
                      })
                    )
                  )
            : ProviderCredentialForm(h, {
                key: `cred-form-${provider}-${effectiveMethod}`,
                props: {
                  provider,
                  authKind:
                    effectiveMethod === "setup_token"
                      ? "setup_token"
                      : effectiveMethod === "vertex"
                        ? "vertex_adc"
                        : "api_key",
                  backend:
                    effectiveMethod === "bedrock"
                      ? "bedrock"
                      : effectiveMethod === "vertex"
                        ? "vertex"
                        : "first_party",
                  defaultLabel:
                    effectiveMethod === "bedrock"
                      ? "Claude Bedrock"
                      : effectiveMethod === "vertex"
                        ? provider === "anthropic"
                          ? "Claude Vertex"
                          : "Gemini Vertex"
                        : effectiveMethod === "setup_token"
                          ? "Claude Setup Token"
                          : `${providerDisplayName(provider)} API Key`,
                  ...(props.teamId !== undefined ? { teamId: props.teamId } : {})
                },
                onEmit: {
                  Saved: ({ account }) =>
                    ConnectedAccountsPanelMessage.SavedCredentialAccount({ account }),
                  Cancelled: () => ConnectedAccountsPanelMessage.CancelledCredentialForm()
                }
              }),

          provider === "anthropic"
            ? Item(h, { variant: "muted" }).children(
                ItemMedia(h, { icon: "laptop", size: 15 }),
                ItemContent(h, [
                  ItemTitle(h, "Local Claude CLI discovery"),
                  ItemDescription(
                    h,
                    "Consumer `claude auth login` profiles detected by your local workstation bridge are labeled Local only and never run in cloud sandboxes."
                  )
                ])
              )
            : null
        )
    }

    const renderGitHubDetail = () =>
      h.div
        .attrs({ "data-testid": "connected-account-detail-github" })
        .class("flex flex-col gap-4")
        .children(
          h.div.class("flex flex-wrap items-start justify-between gap-3").children(
            h.div.class("flex flex-col gap-1").children(
              h.div.class("flex flex-wrap items-center gap-2").children(
                Icon(h, { name: "git-branch", size: 15 }),
                h.h3.class("text-sm font-semibold text-primary").children("GitHub"),
                Badge(h, {
                  color: props.githubConnected
                    ? props.githubNeedsReauth
                      ? "warning"
                      : "success"
                    : "secondary",
                  variant: "soft",
                  size: "sm",
                  children: props.githubConnected
                    ? props.githubNeedsReauth
                      ? "Needs reconnect"
                      : "Connected"
                    : "Not connected"
                }),
                Badge(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  children: "Cloud + Local"
                })
              ),
              h.p.class("text-xs text-secondary").children(
                "Used to clone private repositories, open pull requests, and sync branches across cloud sandboxes and local workstations."
              )
            ),
            h.div.class("flex items-center gap-2").children(
              props.githubConnected && !props.githubNeedsReauth
                ? Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    disabled: model.disconnectingGitHub,
                    attrs: { "data-testid": "connected-github-disconnect-btn" },
                    onClick: ConnectedAccountsPanelMessage.ClickedDisconnectGitHub(),
                    children: model.disconnectingGitHub ? "Disconnecting…" : "Disconnect"
                  })
                : ButtonLink(h, {
                    href: githubConnectHref,
                    color: "primary",
                    variant: "soft",
                    size: "xs",
                    attrs: { "data-testid": "connected-github-connect-btn" },
                    children: props.githubNeedsReauth ? "Reconnect GitHub" : "Connect GitHub"
                  })
            )
          ),

          props.githubConnected && props.githubLogin
            ? Item(h, { variant: "muted" }).children(
                ItemContent(h, [
                  ItemDescription(h, "Signed-in GitHub handle"),
                  RedactedText(h, {
                    key: "github-login-redacted",
                    props: {
                      value: `@${props.githubLogin}`,
                      ariaLabel: "Reveal GitHub handle",
                      testId: "connected-github-identity"
                    }
                  })
                ])
              )
            : null,

          props.githubScopes && props.githubScopes.length > 0
            ? h.div.class("flex flex-wrap items-center gap-1.5").children(
                h.span.class("text-[11px] text-tertiary").children("Scopes:"),
                ...props.githubScopes.map((scope) =>
                  Badge(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "sm",
                    children: scope
                  }).key(`gh-scope-${scope}`)
                )
              )
            : null
        )

    const renderAccountDetail = (acc: ProviderAccountPublic) => {
      const isManaged =
        acc.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID ||
        acc.authKind === "managed_credits"
      const isBusy = model.busyAccountId === acc.providerAccountId
      const confirmingDisconnect = model.confirmDisconnectId === acc.providerAccountId
      const resetCountdown =
        acc.status === "rate_limited" && acc.resetAtMs !== undefined
          ? formatResetCountdown(Math.floor(acc.resetAtMs / 1000))
          : ""
      const statusText =
        acc.status === "rate_limited" && resetCountdown
          ? `Rate limited · resets in ${resetCountdown}`
          : statusDisplayLabel(acc.status)

      return h.div
        .attrs({
          "data-testid": "connected-account-detail",
          "data-provider-account-id": acc.providerAccountId
        })
        .class("flex flex-col gap-4")
        .children(
          h.div.class("flex flex-wrap items-start justify-between gap-3").children(
            h.div.class("flex min-w-0 flex-col gap-1").children(
              h.div.class("flex flex-wrap items-center gap-2").children(
                Icon(h, { name: iconForProvider(acc.provider), size: 15 }),
                h.h3.class("text-sm font-semibold text-primary").children(acc.label),
                Badge(h, {
                  color: badgeColorForStatus(acc.status),
                  variant: "soft",
                  size: "sm",
                  attrs: { "data-testid": "connected-account-status-badge" },
                  children: statusText
                }),
                Badge(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  attrs: { "data-testid": "connected-account-scope-badge" },
                  children: scopeDisplayLabel(acc.executionScope)
                }),
                Badge(h, {
                  color: "secondary",
                  variant: "soft",
                  size: "sm",
                  children: authKindDisplayLabel(acc.authKind, acc.backend)
                })
              ),
              acc.statusDetail
                ? h.p.class("text-xs text-secondary").children(acc.statusDetail)
                : null
            ),

            h.div.class("flex flex-wrap items-center gap-1.5").children(
              isManaged
                ? Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "connected-managed-usage-btn" },
                    onClick: ConnectedAccountsPanelMessage.ClickedOpenUsage(),
                    children: "Usage & Credits"
                  })
                : [
                    Button(h, {
                      key: "refresh-one",
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      loading: isBusy,
                      disabled: isBusy,
                      attrs: { "data-testid": "connected-account-refresh-btn" },
                      onClick: ConnectedAccountsPanelMessage.ClickedRefreshAccount({
                        providerAccountId: acc.providerAccountId
                      }),
                      children: [Icon(h, { name: "refresh", size: 12 }), h.span("Refresh")]
                    }),
                    acc.status === "needs_reauth" &&
                    (acc.provider === "openai" ||
                      acc.provider === "google" ||
                      acc.provider === "anthropic")
                      ? Button(h, {
                          key: "reconnect-one",
                          color: "primary",
                          variant: "soft",
                          size: "xs",
                          attrs: { "data-testid": "connected-account-reconnect-btn" },
                          onClick: ConnectedAccountsPanelMessage.ClickedStartAddAccount({
                            provider: acc.provider
                          }),
                          children: "Reconnect"
                        })
                      : null,
                    confirmingDisconnect
                      ? h.div.key("confirm-disconnect").class("flex items-center gap-1").children(
                          Button(h, {
                            color: "danger",
                            variant: "solid",
                            size: "xs",
                            disabled: isBusy,
                            attrs: { "data-testid": "connected-account-disconnect-confirm-btn" },
                            onClick: ConnectedAccountsPanelMessage.ClickedConfirmDisconnect({
                              providerAccountId: acc.providerAccountId
                            }),
                            children: "Confirm disconnect"
                          }),
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "xs",
                            onClick: ConnectedAccountsPanelMessage.ClickedCancelDisconnect(),
                            children: "Cancel"
                          })
                        )
                      : Button(h, {
                          key: "disconnect-one",
                          color: "secondary",
                          variant: "ghost",
                          size: "xs",
                          disabled: isBusy,
                          attrs: { "data-testid": "connected-account-disconnect-btn" },
                          onClick: ConnectedAccountsPanelMessage.ClickedRequestDisconnect({
                            providerAccountId: acc.providerAccountId
                          }),
                          children: "Disconnect"
                        })
                  ]
            )
          ),

          Item(h, { variant: "muted" }).children(
            ItemContent(h, [
              ItemDescription(h, isManaged ? "Credits balance" : "Account identity (click to reveal)"),
              isManaged
                ? h.div
                    .class("font-mono text-sm font-semibold text-primary tabular-nums")
                    .children(`${props.creditsDisplay} · ${acc.identitySummary}`)
                : RedactedText(h, {
                    key: `identity-${acc.providerAccountId}`,
                    props: {
                      value: acc.identitySummary || acc.label,
                      ariaLabel: `Reveal identity for ${acc.label}`,
                      testId: "connected-account-identity"
                    }
                  })
            ])
          ),

          acc.authKind === "local_cli_discovered"
            ? Item(h, { variant: "outline" }).children(
                ItemMedia(h, { icon: "laptop", size: 15 }),
                ItemContent(h, [
                  ItemTitle(
                    h,
                    h.span.class("inline-flex items-center gap-2").children(
                      h.span(acc.desktopHostLabel || acc.desktopHostId || "Local workstation"),
                      Badge(h, {
                        color: acc.hostOnline === false ? "warning" : "success",
                        variant: "soft",
                        size: "sm",
                        children: acc.hostOnline === false ? "Host offline" : "Local only"
                      })
                    )
                  ),
                  ItemDescription(
                    h,
                    "Discovered passively from your workstation CLI. Credentials remain on your machine and only run on local workstation threads."
                  )
                ])
              )
            : null,

          h.div.class("flex flex-col gap-2").children(
            h.span.class("text-xs font-medium text-secondary").children(
              `Available models (${acc.availableModels.length})`
            ),
            h.div.class("flex flex-wrap gap-1.5").children(
              ...acc.availableModels.map((m) => {
                const ctx = formatContextWindow(m.contextWindow)
                return Badge(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  children: ctx ? `${m.label} · ${ctx}` : m.label
                }).key(`${acc.providerAccountId}-${m.id}`)
              })
            )
          ),

          !isManaged &&
          (acc.provider === "anthropic" ||
            acc.provider === "openai" ||
            acc.provider === "google")
            ? h.div.class("flex items-center justify-between border-t border-subtle pt-3").children(
                h.span.class("text-[11px] text-tertiary").children(
                  "Sensitive credentials are encrypted at rest and never returned to this app."
                ),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  attrs: { "data-testid": `connect-another-${acc.provider}-btn` },
                  onClick: ConnectedAccountsPanelMessage.ClickedStartAddAccount({
                    provider: acc.provider
                  }),
                  children: [
                    Icon(h, { name: "plus", size: 12 }),
                    h.span(`Connect another ${providerDisplayName(acc.provider)}`)
                  ]
                })
              )
            : null
        )
    }

    return h.div
      .attrs({ "data-testid": "account-connected-accounts-panel" })
      .class("flex flex-col gap-4")
      .children(
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.div.class("flex items-center gap-2 text-xs text-secondary").children(
            h.span(
              `${byoAccounts.length} custom ${byoAccounts.length === 1 ? "account" : "accounts"} · OpenAgents Managed active`
            )
          ),
          h.div.class("flex items-center gap-2").children(
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              attrs: { "data-testid": "connected-accounts-refresh-btn" },
              onClick: ConnectedAccountsPanelMessage.ClickedRefreshAll(),
              children: [Icon(h, { name: "refresh", size: 12 }), h.span("Refresh")]
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              attrs: { "data-testid": "connected-accounts-add-btn" },
              onClick: ConnectedAccountsPanelMessage.ClickedStartAddAccount({
                provider: "openai"
              }),
              children: [Icon(h, { name: "plus", size: 12 }), h.span("Add account")]
            })
          )
        ),

        props.isDesktop && props.authChecked === true && props.signedIn === false
          ? Alert(h, {
              color: "info",
              variant: "soft",
              description:
                "Local workstation providers remain available offline. Sign in to sync cloud provider accounts and API credentials across devices.",
              attrs: { "data-testid": "connected-accounts-signin-alert" }
            })
          : null,

        model.error !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: model.error,
              attrs: { "data-testid": "connected-accounts-error" }
            })
          : null,

        queryError !== null
          ? Alert(h, {
              color: "warning",
              variant: "soft",
              description: queryError
            })
          : null,

        model.notice !== null
          ? Alert(h, {
              color: "success",
              variant: "soft",
              description: model.notice,
              attrs: { "data-testid": "connected-accounts-notice" }
            })
          : null,

        // Master-detail split card adapted to monochrome @effect/ui
        h.div
          .class(
            "grid grid-cols-1 overflow-hidden rounded-xl border border-default bg-surface md:grid-cols-[15.5rem_minmax(0,1fr)]"
          )
          .children(
            // Left provider & account list
            h.div
              .attrs({ "data-testid": "connected-accounts-list" })
              .class("flex flex-col gap-1 border-b border-subtle bg-surface-secondary p-2.5 md:border-r md:border-b-0")
              .children(
                h.span
                  .class("px-2 pb-1 text-[10px] font-medium uppercase tracking-wider text-tertiary")
                  .children("Providers"),

                managedAccount
                  ? renderMasterRow({
                      key: `row-${managedAccount.providerAccountId}`,
                      id: managedAccount.providerAccountId,
                      icon: "credit-card",
                      title: "OpenAgents Managed",
                      subtitle: props.creditsDisplay,
                      dotStatus: "ready",
                      scopeTag: "Cloud + Local",
                      testId: "connected-account-row-managed",
                      onClick: ConnectedAccountsPanelMessage.SelectedEntry({
                        id: managedAccount.providerAccountId
                      })
                    })
                  : null,

                ...byoAccounts.map((acc) =>
                  renderMasterRow({
                    key: `row-${acc.providerAccountId}`,
                    id: acc.providerAccountId,
                    icon: iconForProvider(acc.provider),
                    title: acc.label,
                    subtitle: `${providerDisplayName(acc.provider)} · ${statusDisplayLabel(acc.status)}`,
                    dotStatus: dotStatusForAccount(acc.status),
                    scopeTag: scopeDisplayLabel(acc.executionScope),
                    testId: `connected-account-row-${acc.providerAccountId}`,
                    onClick: ConnectedAccountsPanelMessage.SelectedEntry({
                      id: acc.providerAccountId
                    })
                  })
                ),

                renderMasterRow({
                  key: "row-github",
                  id: GITHUB_ENTRY_ID,
                  icon: "git-branch",
                  title: "GitHub",
                  subtitle: props.githubConnected
                    ? props.githubNeedsReauth
                      ? "Needs reconnect"
                      : props.githubLogin
                        ? `@${props.githubLogin}`
                        : "Connected"
                    : "Not connected",
                  dotStatus: props.githubConnected
                    ? props.githubNeedsReauth
                      ? "error"
                      : "ready"
                    : "idle",
                  scopeTag: "Repos",
                  testId: "connected-account-row-github",
                  onClick: ConnectedAccountsPanelMessage.SelectedEntry({ id: GITHUB_ENTRY_ID })
                }),

                h.div.class("mt-2 border-t border-subtle pt-2 flex flex-col gap-1").children(
                  h.span
                    .class("px-2 text-[10px] font-medium uppercase tracking-wider text-tertiary")
                    .children("Connect account"),
                  ...(["anthropic", "openai", "google"] as const).map((prov) =>
                    Button(h, {
                      key: `quick-add-${prov}`,
                      color: "secondary",
                      variant: model.addingProvider === prov ? "soft" : "ghost",
                      size: "xs",
                      className: "w-full !justify-start",
                      attrs: { "data-testid": `connected-accounts-quick-add-${prov}` },
                      onClick: ConnectedAccountsPanelMessage.ClickedStartAddAccount({
                        provider: prov
                      }),
                      children: [
                        Icon(h, { name: "plus", size: 12 }),
                        h.span(providerDisplayName(prov))
                      ]
                    })
                  )
                )
              ),

            // Right detail pane
            h.div.class("min-w-0 p-4 sm:p-5").children(
              model.addingProvider !== null
                ? renderAddAccountView(model.addingProvider)
                : model.selectedId === GITHUB_ENTRY_ID
                  ? renderGitHubDetail()
                  : selectedAccount !== null
                    ? renderAccountDetail(selectedAccount)
                    : isLoading
                      ? h.div.class("py-6 text-xs text-secondary").children("Loading connected accounts…")
                      : renderAddAccountView("openai")
            )
          )
      )
  }
})
