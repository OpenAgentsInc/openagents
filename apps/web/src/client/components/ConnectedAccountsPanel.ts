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
  scopeDisplayLabel,
  StartProviderOAuthAck
} from "@openagentsinc/shared/provider-accounts.ts"
import { formatResetCountdown } from "@openagentsinc/shared/usage.ts"
import {
  Button,
  CopyButton,
  Input,
  MoreMenu,
  RingGlyph,
  Row,
  RowList,
  type MenuActionItem,
  type RingGlyphOptions
} from "@openagentsinc/ui/primitives"
import {
  SettingsAdvanced,
  SettingsNote,
  SettingsRow,
  toggleSettingsAdvanced
} from "@openagentsinc/ui/workbench"
import {
  DisconnectProviderAccountCommand,
  OpenProviderAuthUrlCommand,
  RefreshProviderAccountCommand,
  StartProviderOAuthCommand
} from "../commands/ProviderAccountCommands.ts"
import { CommandAck, DisconnectGitHubCommand } from "../commands/SessionCommands.ts"
import { ProviderAccountsQuery } from "../queries/ProviderAccountQueries.ts"
import { gitHubState, GitHubRow, SettingsRowAction } from "../settings/settingsSections.ts"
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
  /** The rail entry: the managed account id, GitHub, or `provider:<kind>`. */
  selectedId: Schema.String,
  /** Set when a provider that has accounts shows the connect form again. */
  addingProvider: Schema.NullOr(ConnectProviderTab),
  connectMethod: ConnectMethodKey,
  /** The account name for a new key or login. Edited in Advanced. */
  oauthLabelDraft: Schema.String,
  /** An OpenAI organization id for a new key. Edited in Advanced. */
  organizationDraft: Schema.String,
  startingOAuth: Schema.Boolean,
  pendingOAuth: Schema.NullOr(PendingOAuthState),
  busyAccountId: Schema.NullOr(Schema.String),
  confirmDisconnectId: Schema.NullOr(Schema.String),
  disconnectingGitHub: Schema.Boolean,
  advancedOpen: Schema.Array(Schema.String),
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})

const ConnectedAccountsPanelMessage = UiSchema.TaggedEnum({
  SelectedEntry: { id: Schema.String },
  ClickedStartAddAccount: { provider: ConnectProviderTab },
  PickedProviderMenu: { provider: ConnectProviderTab, value: Schema.String },
  EditedOAuthLabel: { value: Schema.String },
  EditedOrganization: { value: Schema.String },
  ClickedStartOAuth: { provider: ProviderOAuthKind },
  SettledStartOAuth: { result: StartProviderOAuthAck },
  ClickedOpenOAuthUrl: { url: Schema.String },
  CancelledOAuth: {},
  CompletedOAuthAccount: { account: ProviderAccountPublic },
  SavedCredentialAccount: { account: ProviderAccountPublic },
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
  ToggledAdvanced: { id: Schema.String, open: Schema.Boolean },
  ReportedOAuthRedirectError: { message: Schema.String }
})
type ConnectedAccountsPanelMessage = typeof ConnectedAccountsPanelMessage.Type

const formatOAuthRedirectError = (code: string): string => {
  switch (code.trim()) {
    case "unsupported_provider":
      return "We don't support that login provider."
    case "invalid_oauth_state":
    case "oauth_invalid_state":
      return "The login expired."
    case "invalid_oauth_issuer":
      return "The login came from an unexpected source."
    case "oauth_not_configured":
      return "Login isn't set up on this server."
    case "oauth_exchange_failed":
      return "The provider login failed."
    default:
      return `The provider login failed (${code.trim().slice(0, 64)}).`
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
const PROVIDER_ENTRY_PREFIX = "provider:"
const PROVIDERS: ReadonlyArray<ConnectProviderTab> = ["anthropic", "openai", "google"]

const providerEntryId = (provider: ConnectProviderTab): string =>
  `${PROVIDER_ENTRY_PREFIX}${provider}`

const providerForEntry = (id: string): ConnectProviderTab | null => {
  if (!id.startsWith(PROVIDER_ENTRY_PREFIX)) return null
  const rest = id.slice(PROVIDER_ENTRY_PREFIX.length)
  return rest === "anthropic" || rest === "openai" || rest === "google" ? rest : null
}

/** One word per provider in the rail and the pane title. */
const providerName = (provider: ConnectProviderTab): string => {
  switch (provider) {
    case "anthropic":
      return "Claude"
    case "openai":
      return "OpenAI"
    case "google":
      return "Google"
  }
}

const isConnectMethod = (value: string): value is ConnectMethodKey =>
  value === "oauth" ||
  value === "api_key" ||
  value === "setup_token" ||
  value === "bedrock" ||
  value === "vertex"

const methodsForProvider = (
  provider: ConnectProviderTab
): ReadonlyArray<{ readonly value: ConnectMethodKey; readonly label: string }> =>
  provider === "openai"
    ? [
        { value: "api_key", label: "API key" },
        { value: "oauth", label: "Log in with ChatGPT" }
      ]
    : provider === "google"
      ? [
          { value: "api_key", label: "API key" },
          { value: "oauth", label: "Log in with Google" },
          { value: "vertex", label: "Vertex AI" }
        ]
      : [
          { value: "api_key", label: "API key" },
          { value: "setup_token", label: "Setup token" },
          { value: "bedrock", label: "Bedrock" },
          { value: "vertex", label: "Vertex AI" }
        ]

/** The muted line beside Connect. One mid-dot at most. */
const methodNote = (provider: ConnectProviderTab, method: ConnectMethodKey): string => {
  switch (method) {
    case "oauth":
      return provider === "openai" ? "ChatGPT login · Cloud & Local" : "Google login · Cloud & Local"
    case "api_key":
      return "API key · Cloud & Local"
    case "setup_token":
      return "Setup token · Cloud & Local"
    case "bedrock":
      return "Bedrock · Cloud & Local"
    case "vertex":
      return "Vertex AI · Cloud & Local"
  }
}

const ringForAccountStatus = (status: ProviderAccountPublic["status"]): RingGlyphOptions => {
  switch (status) {
    case "connected":
      return { state: "semantic", tone: "ok", size: 12, label: "Connected" }
    case "needs_reauth":
      return { state: "semantic", tone: "warn", size: 12, label: "Needs a new login" }
    case "rate_limited":
      return { state: "semantic", tone: "warn", size: 12, label: "Rate limited" }
    case "error":
      return { state: "semantic", tone: "alert", size: 12, label: "Failed" }
    case "disconnected":
      return { size: 12, label: "Not connected" }
  }
}

/** Green if any account works, amber if one needs a login, coral if one failed. */
const ringForProvider = (accounts: ReadonlyArray<ProviderAccountPublic>): RingGlyphOptions => {
  if (accounts.some((a) => a.status === "connected")) return ringForAccountStatus("connected")
  const waiting = accounts.find((a) => a.status === "needs_reauth" || a.status === "rate_limited")
  if (waiting !== undefined) return ringForAccountStatus(waiting.status)
  if (accounts.some((a) => a.status === "error")) return ringForAccountStatus("error")
  return { size: 12, label: "Not connected" }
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
    connectMethod: "api_key" as const,
    oauthLabelDraft: "",
    organizationDraft: "",
    startingOAuth: false,
    pendingOAuth: null,
    busyAccountId: null,
    confirmDisconnectId: null,
    disconnectingGitHub: false,
    advancedOpen: [],
    error: null,
    notice: null
  }),
  subscriptions: () => [oauthRedirectErrorSubscription],
  update: {
    SelectedEntry: ($, { id }) =>
      $.evolve({
        selectedId: id,
        addingProvider: null,
        connectMethod: "api_key",
        pendingOAuth: null,
        confirmDisconnectId: null,
        error: null,
        notice: null
      }),

    ClickedStartAddAccount: ($, { provider }) =>
      $.evolve({
        selectedId: providerEntryId(provider),
        addingProvider: provider,
        connectMethod: "api_key",
        oauthLabelDraft: "",
        pendingOAuth: null,
        confirmDisconnectId: null,
        error: null,
        notice: null
      }),

    PickedProviderMenu: ($, { provider, value }) => {
      if (value === "refresh") {
        return $.evolve({ refresh: $.model.refresh + 1, error: null, notice: null })
      }
      if (value === "add") {
        return $.evolve({
          selectedId: providerEntryId(provider),
          addingProvider: provider,
          connectMethod: "api_key",
          oauthLabelDraft: "",
          pendingOAuth: null,
          error: null,
          notice: null
        })
      }
      if (!isConnectMethod(value)) return $.model
      return $.evolve({
        selectedId: providerEntryId(provider),
        addingProvider: provider,
        connectMethod: value,
        pendingOAuth: null,
        error: null
      })
    },

    EditedOAuthLabel: ($, { value }) => $.evolve({ oauthLabelDraft: value, error: null }),

    EditedOrganization: ($, { value }) => $.evolve({ organizationDraft: value, error: null }),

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
        selectedId:
          account.provider === "openagents"
            ? MANAGED_PROVIDER_ACCOUNT_ID
            : providerEntryId(account.provider),
        refresh: $.model.refresh + 1,
        error: null,
        notice: `Connected ${account.label}.`
      }),

    SavedCredentialAccount: ($, { account }) =>
      $.evolve({
        addingProvider: null,
        oauthLabelDraft: "",
        organizationDraft: "",
        selectedId:
          account.provider === "openagents"
            ? MANAGED_PROVIDER_ACCOUNT_ID
            : providerEntryId(account.provider),
        refresh: $.model.refresh + 1,
        error: null,
        notice: `Connected ${account.label}.`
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
            refresh: $.model.refresh + 1,
            error: null,
            notice: "Account disconnected."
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

    ToggledAdvanced: ($, { id, open }) =>
      $.evolve({ advancedOpen: toggleSettingsAdvanced($.model.advancedOpen, id, open) }),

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
    const queryError = AsyncResult.isFailure(queryRes) ? "We couldn't load your accounts." : null

    const managedAccount =
      loadedAccounts.find((a) => a.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID) ?? null
    const accountsFor = (provider: ConnectProviderTab) =>
      loadedAccounts.filter(
        (a) =>
          a.provider === provider &&
          a.providerAccountId !== MANAGED_PROVIDER_ACCOUNT_ID &&
          a.authKind !== "managed_credits"
      )
    const selectedProvider = providerForEntry(model.selectedId)
    const github = gitHubState({
      connected: props.githubConnected,
      needsReauth: props.githubNeedsReauth,
      login: props.githubLogin ?? null
    })
    const githubConnectHref = `/api/auth/github/connect?return_to=${encodeURIComponent("/settings/accounts")}`
    const onToggleAdvanced = (id: string, open: boolean) =>
      ConnectedAccountsPanelMessage.ToggledAdvanced({ id, open })

    // ---------------------------------------------------------------- rail
    const railRow = (options: {
      readonly key: string
      readonly id: string
      readonly ring: RingGlyphOptions
      readonly name: string
      readonly value?: string | undefined
      readonly testId: string
      readonly mainTestId?: string | undefined
    }) =>
      Row(h, {
        key: options.key,
        size: "nav",
        ring: options.ring,
        pair: options.value !== undefined
          ? { primary: options.name, muted: options.value }
          : { primary: options.name },
        selected: model.selectedId === options.id,
        onSelect: ConnectedAccountsPanelMessage.SelectedEntry({ id: options.id }),
        testId: options.testId,
        mainTestId: options.mainTestId
      })

    const providerValue = (accounts: ReadonlyArray<ProviderAccountPublic>): string | undefined =>
      accounts.length === 0
        ? undefined
        : accounts.length === 1
          ? accounts[0]!.identitySummary || accounts[0]!.label
          : `${accounts.length} accounts`

    const rail = h.div
      .attrs({ "data-testid": "connected-accounts-list" })
      .class("flex min-w-0 flex-col gap-1 md:border-r md:border-subtle md:pr-4")
      .children(
        RowList(h, {
          label: "Accounts",
          dividers: false,
          children: [
            railRow({
              key: "rail-openagents",
              id: managedAccount?.providerAccountId ?? MANAGED_PROVIDER_ACCOUNT_ID,
              ring: { state: "semantic", tone: "ok", size: 12 },
              name: "OpenAgents",
              value: props.creditsDisplay,
              testId: "connected-account-row-managed"
            }),
            railRow({
              key: "rail-github",
              id: GITHUB_ENTRY_ID,
              ring: github.ring,
              name: "GitHub",
              value: github.value,
              testId: "connected-account-row-github"
            })
          ]
        }),
        h.div.class("mx-2 border-t border-subtle").attrs({ role: "presentation" }),
        RowList(h, {
          label: "Model providers",
          dividers: false,
          children: PROVIDERS.map((provider) => {
            const accounts = accountsFor(provider)
            return railRow({
              key: `rail-${provider}`,
              id: providerEntryId(provider),
              ring: ringForProvider(accounts),
              name: providerName(provider),
              value: providerValue(accounts),
              testId: `connected-account-provider-${provider}`,
              mainTestId: `connected-accounts-quick-add-${provider}`
            })
          })
        })
      )

    // ---------------------------------------------------------- pane parts
    const paneTitle = (options: {
      readonly ring: RingGlyphOptions
      readonly name: string
      readonly menu?: ReturnType<typeof MoreMenu<ConnectedAccountsPanelMessage>> | undefined
    }) =>
      h.div.class("flex min-h-9 items-center gap-2 px-2").children(
        RingGlyph(h, { ...options.ring, decorative: true }),
        h.h3.class("m-0 min-w-0 flex-1 truncate text-[15px] font-medium text-primary").children(
          options.name
        ),
        options.menu ?? null
      )

    const renderManagedPane = () =>
      h.div
        .attrs({
          "data-testid": "connected-account-detail",
          "data-provider-account-id": MANAGED_PROVIDER_ACCOUNT_ID
        })
        .class("flex flex-col gap-2")
        .children(
          paneTitle({ ring: { state: "semantic", tone: "ok", size: 12 }, name: "OpenAgents" }),
          RowList(h, {
            label: "OpenAgents",
            children: [
              SettingsRow(h, {
                key: "managed-credits",
                icon: "credit-card",
                pair: { primary: "Credits", muted: props.creditsDisplay },
                hint: {
                  id: "accounts-hint-credits",
                  sentence: "We bill model use against these credits."
                },
                control: SettingsRowAction(h, {
                  label: "Usage",
                  onClick: ConnectedAccountsPanelMessage.ClickedOpenUsage(),
                  testId: "connected-managed-usage-btn"
                })
              })
            ]
          }),
          managedAccount !== null && managedAccount.availableModels.length > 0
            ? SettingsAdvanced(h, {
                id: "accounts-openagents",
                openIds: model.advancedOpen,
                onToggle: onToggleAdvanced,
                rows: managedAccount.availableModels.map((m) =>
                  SettingsRow(h, { key: `managed-model-${m.id}`, label: m.label })
                )
              })
            : null
        )

    const renderGitHubPane = () =>
      h.div
        .attrs({ "data-testid": "connected-account-detail-github" })
        .class("flex flex-col gap-2")
        .children(
          paneTitle({ ring: github.ring, name: "GitHub" }),
          RowList(h, {
            label: "GitHub",
            children: [
              GitHubRow(h, {
                connected: props.githubConnected,
                needsReauth: props.githubNeedsReauth,
                login: props.githubLogin ?? null,
                busy: model.disconnectingGitHub,
                connectHref: githubConnectHref,
                onDisconnect: ConnectedAccountsPanelMessage.ClickedDisconnectGitHub(),
                hintId: "accounts-hint-github",
                testId: "connected-github-row",
                valueTestId: "connected-github-identity",
                connectTestId: "connected-github-connect-btn",
                disconnectTestId: "connected-github-disconnect-btn"
              })
            ]
          }),
          props.githubScopes !== undefined && props.githubScopes.length > 0
            ? SettingsAdvanced(h, {
                id: "accounts-github",
                openIds: model.advancedOpen,
                onToggle: onToggleAdvanced,
                rows: [
                  SettingsRow(h, {
                    key: "github-scopes",
                    pair: { primary: "Scopes", muted: props.githubScopes.join(", ") }
                  })
                ]
              })
            : null
        )

    const accountRow = (acc: ProviderAccountPublic) => {
      const isBusy = model.busyAccountId === acc.providerAccountId
      const confirming = model.confirmDisconnectId === acc.providerAccountId
      const resetCountdown =
        acc.status === "rate_limited" && acc.resetAtMs !== undefined
          ? formatResetCountdown(Math.floor(acc.resetAtMs / 1000))
          : ""
      const identity = acc.identitySummary && acc.identitySummary !== acc.label
        ? acc.identitySummary
        : undefined
      return h.div
        .key(`account-${acc.providerAccountId}`)
        .attrs({
          "data-testid": `connected-account-row-${acc.providerAccountId}`,
          "data-provider-account-id": acc.providerAccountId
        })
        .children(
          SettingsRow(h, {
            ring: { ...ringForAccountStatus(acc.status), decorative: false },
            pair: identity !== undefined
              ? { primary: acc.label, muted: identity }
              : { primary: acc.label },
            ...(resetCountdown
              ? {
                  hint: {
                    id: `accounts-hint-reset-${acc.providerAccountId}`,
                    name: "Rate limited",
                    sentence: `Resets in ${resetCountdown}.`
                  }
                }
              : {}),
            control: confirming
              ? h.span.class("inline-flex items-center gap-1").children(
                  Button(h, {
                    color: "danger",
                    variant: "outline",
                    size: "xs",
                    disabled: isBusy,
                    loading: isBusy,
                    attrs: { "data-testid": "connected-account-disconnect-confirm-btn" },
                    onClick: ConnectedAccountsPanelMessage.ClickedConfirmDisconnect({
                      providerAccountId: acc.providerAccountId
                    }),
                    children: "Disconnect"
                  }),
                  SettingsRowAction(h, {
                    label: "Cancel",
                    onClick: ConnectedAccountsPanelMessage.ClickedCancelDisconnect()
                  })
                )
              : acc.status === "needs_reauth" &&
                  (acc.provider === "openai" || acc.provider === "google" || acc.provider === "anthropic")
                ? Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "connected-account-reconnect-btn" },
                    onClick: ConnectedAccountsPanelMessage.ClickedStartAddAccount({
                      provider: acc.provider
                    }),
                    children: "Reconnect"
                  })
                : SettingsRowAction(h, {
                    label: isBusy ? "Disconnecting…" : "Disconnect",
                    disabled: isBusy,
                    onClick: ConnectedAccountsPanelMessage.ClickedRequestDisconnect({
                      providerAccountId: acc.providerAccountId
                    }),
                    testId: "connected-account-disconnect-btn"
                  })
          })
        )
    }

    const renderConnect = (provider: ConnectProviderTab) => {
      const methods = methodsForProvider(provider)
      const method = methods.some((m) => m.value === model.connectMethod)
        ? model.connectMethod
        : "api_key"
      if (method === "oauth" && (provider === "openai" || provider === "google")) {
        const pending = model.pendingOAuth !== null && model.pendingOAuth.provider === provider
          ? model.pendingOAuth
          : null
        return pending !== null
          ? h.div
              .attrs({ "data-testid": "provider-oauth-waiting-panel" })
              .class("flex flex-col gap-2 px-2")
              .children(
                h.div.class("flex flex-wrap items-center gap-2").children(
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "sm",
                    attrs: { "data-testid": "provider-oauth-open-btn" },
                    onClick: ConnectedAccountsPanelMessage.ClickedOpenOAuthUrl({
                      url: pending.authorizeUrl
                    }),
                    children: "Open login page"
                  }),
                  CopyButton(h, {
                    key: `copy-oauth-${pending.flowId}`,
                    props: {
                      copyValue: pending.authorizeUrl,
                      label: "Copy link",
                      copiedLabel: "Copied",
                      variant: "ghost",
                      size: "xs",
                      testId: "provider-oauth-copy-btn"
                    }
                  })
                ),
                ProviderOAuthCallbackForm(h, {
                  key: `oauth-callback-${pending.flowId}`,
                  props: {
                    provider,
                    flowId: pending.flowId,
                    label: pending.label,
                    redirectUri: pending.redirectUri
                  },
                  onEmit: {
                    Completed: ({ account }) =>
                      ConnectedAccountsPanelMessage.CompletedOAuthAccount({ account }),
                    Cancelled: () => ConnectedAccountsPanelMessage.CancelledOAuth()
                  }
                })
              )
          : h.div.class("flex flex-wrap items-center gap-3 px-2").children(
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "sm",
                loading: model.startingOAuth,
                disabled: model.startingOAuth,
                attrs: { "data-testid": `provider-oauth-start-${provider}-btn` },
                onClick: ConnectedAccountsPanelMessage.ClickedStartOAuth({ provider }),
                children: "Log in"
              }),
              h.span.class("text-xs text-tertiary").children(methodNote(provider, method))
            )
      }
      const formMethod = method === "oauth" ? "api_key" : method
      return h.div.class("px-2").children(
        ProviderCredentialForm(h, {
          key: `cred-form-${provider}-${formMethod}`,
          props: {
            provider,
            authKind:
              formMethod === "setup_token"
                ? "setup_token"
                : formMethod === "vertex"
                  ? "vertex_adc"
                  : "api_key",
            backend:
              formMethod === "bedrock"
                ? "bedrock"
                : formMethod === "vertex"
                  ? "vertex"
                  : "first_party",
            defaultLabel:
              formMethod === "bedrock"
                ? "Claude Bedrock"
                : formMethod === "vertex"
                  ? provider === "anthropic"
                    ? "Claude Vertex"
                    : "Gemini Vertex"
                  : formMethod === "setup_token"
                    ? "Claude Setup Token"
                    : `${providerName(provider)} API Key`,
            ...(model.oauthLabelDraft.trim().length > 0 ? { label: model.oauthLabelDraft } : {}),
            ...(provider === "openai" && model.organizationDraft.trim().length > 0
              ? { organizationId: model.organizationDraft }
              : {}),
            note: methodNote(provider, formMethod),
            ...(props.teamId !== undefined ? { teamId: props.teamId } : {})
          },
          onEmit: {
            Saved: ({ account }) =>
              ConnectedAccountsPanelMessage.SavedCredentialAccount({ account })
          }
        })
      )
    }

    const renderProviderPane = (provider: ConnectProviderTab) => {
      const accounts = accountsFor(provider)
      const showConnect = accounts.length === 0 || model.addingProvider === provider
      const methods = methodsForProvider(provider)
      const currentMethod = methods.some((m) => m.value === model.connectMethod)
        ? model.connectMethod
        : "api_key"
      const menuItems: Array<MenuActionItem> = [
        ...methods.map((m) => ({
          value: m.value,
          label: m.label,
          ...(showConnect ? { checked: m.value === currentMethod } : {}),
          testId: `connect-method-${provider}-${m.value}`
        })),
        ...(accounts.length > 0
          ? [{ value: "add", label: "Add another", testId: `connect-another-${provider}-btn` }]
          : []),
        {
          value: "refresh",
          label: "Refresh",
          separatorBefore: true,
          testId: "connected-accounts-refresh-btn"
        }
      ]
      const localCli = accounts.filter((a) => a.authKind === "local_cli_discovered")
      return h.div
        .attrs({
          "data-testid": showConnect ? "connected-accounts-add-pane" : "connected-account-detail",
          "data-provider": provider
        })
        .class("flex flex-col gap-3")
        .children(
          paneTitle({
            ring: ringForProvider(accounts),
            name: providerName(provider),
            menu: MoreMenu(h, {
              key: `accounts-menu-${provider}`,
              label: `${providerName(provider)} options`,
              align: "end",
              size: "sm",
              items: menuItems,
              testId: "connected-accounts-provider-menu",
              onPick: (value) => ConnectedAccountsPanelMessage.PickedProviderMenu({ provider, value })
            })
          }),
          accounts.length > 0
            ? RowList(h, { label: providerName(provider), children: accounts.map(accountRow) })
            : null,
          showConnect ? renderConnect(provider) : null,
          SettingsAdvanced(h, {
            id: `accounts-${provider}`,
            openIds: model.advancedOpen,
            onToggle: onToggleAdvanced,
            testId: "advanced-accounts-provider",
            rows: [
              ...accounts.map((acc) =>
                SettingsRow(h, {
                  key: `account-detail-${acc.providerAccountId}`,
                  pair: {
                    primary: acc.label,
                    muted: `${authKindDisplayLabel(acc.authKind, acc.backend)} · ${scopeDisplayLabel(acc.executionScope)}`
                  },
                  control: acc.authKind === "local_cli_discovered"
                    ? undefined
                    : SettingsRowAction(h, {
                        label: "Refresh",
                        icon: "refresh",
                        ariaLabel: `Refresh ${acc.label}`,
                        disabled: model.busyAccountId === acc.providerAccountId,
                        onClick: ConnectedAccountsPanelMessage.ClickedRefreshAccount({
                          providerAccountId: acc.providerAccountId
                        }),
                        testId: "connected-account-refresh-btn"
                      })
                })
              ),
              ...accounts
                .filter((acc) => acc.statusDetail)
                .map((acc) =>
                  SettingsRow(h, {
                    key: `account-status-${acc.providerAccountId}`,
                    pair: { primary: "Status", muted: acc.statusDetail ?? "" }
                  })
                ),
              ...localCli.map((acc) =>
                SettingsRow(h, {
                  key: `account-host-${acc.providerAccountId}`,
                  icon: "laptop",
                  pair: {
                    primary: acc.desktopHostLabel || acc.desktopHostId || "This computer",
                    muted: acc.hostOnline === false ? "Offline" : "Local only"
                  }
                })
              ),
              ...accounts.map((acc) =>
                SettingsRow(h, {
                  key: `account-models-${acc.providerAccountId}`,
                  pair: {
                    primary: "Models",
                    muted: acc.availableModels.map((m) => m.label).join(", ") || "None"
                  }
                })
              ),
              provider === "anthropic"
                ? SettingsRow(h, {
                    key: "accounts-local-cli",
                    icon: "laptop",
                    pair: { primary: "Local CLI", muted: "Local only" },
                    hint: {
                      id: "accounts-hint-local-cli",
                      sentence: "We find a logged-in Claude CLI on your computer."
                    }
                  })
                : null
            ],
            children: showConnect
              ? [
                  Input(h, {
                    value: model.oauthLabelDraft,
                    size: "md",
                    placeholder: "Work account",
                    testId: currentMethod === "oauth"
                      ? "provider-oauth-label-input"
                      : "provider-credential-label-input",
                    ariaLabel: "Account name",
                    onInput: (value) => ConnectedAccountsPanelMessage.EditedOAuthLabel({ value })
                  }),
                  provider === "openai" && currentMethod === "api_key"
                    ? Input(h, {
                        value: model.organizationDraft,
                        size: "md",
                        placeholder: "org-…",
                        testId: "provider-credential-org-input",
                        ariaLabel: "Organization",
                        onInput: (value) =>
                          ConnectedAccountsPanelMessage.EditedOrganization({ value })
                      })
                    : null
                ]
              : []
          })
        )
    }

    const pane = selectedProvider !== null
      ? renderProviderPane(selectedProvider)
      : model.selectedId === GITHUB_ENTRY_ID
        ? renderGitHubPane()
        : renderManagedPane()

    return h.div
      .attrs({ "data-testid": "account-connected-accounts-panel" })
      .class("grid grid-cols-1 gap-4 md:grid-cols-[13rem_minmax(0,1fr)] md:gap-6")
      .children(
        rail,
        h.div.class("flex min-w-0 flex-col gap-2").children(
          pane,
          props.isDesktop && props.authChecked === true && props.signedIn === false
            ? SettingsNote(h, {
                text: "Log in to sync accounts across devices.",
                testId: "connected-accounts-signin-alert"
              })
            : null,
          model.error !== null
            ? SettingsNote(h, { text: model.error, tone: "alert", testId: "connected-accounts-error" })
            : null,
          queryError !== null ? SettingsNote(h, { text: queryError, tone: "alert" }) : null,
          model.notice !== null
            ? SettingsNote(h, { text: model.notice, testId: "connected-accounts-notice" })
            : null
        )
      )
  }
})
