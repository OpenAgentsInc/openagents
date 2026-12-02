// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Redacted, Stream } from "effect"
import { TestClock } from "effect/testing"
import { afterEach } from "vitest"
import { App } from "../client/App.ts"
import {
  CompleteProviderOAuthCommand,
  DisconnectProviderAccountCommand,
  RefreshProviderAccountCommand,
  SaveProviderCredentialCommand,
  StartProviderOAuthCommand
} from "../client/commands/ProviderAccountCommands.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { ProviderCredentialForm } from "../client/components/ProviderCredentialForm.ts"
import { ProviderOAuthCallbackForm } from "../client/components/ProviderOAuthCallbackForm.ts"
import { ProviderAccountsQuery } from "../client/queries/ProviderAccountQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import { setDesktopBridgeTestAdapter } from "../client/services/DesktopBridge.ts"
import {
  SessionCommandsDesktop,
  SessionStreamDesktopLayer,
  WorkspaceQueriesDesktop
} from "../client/services/DesktopLayers.ts"
import {
  defaultModelsForProvider,
  DisconnectProviderAccountAck,
  makeManagedProviderAccount,
  ProviderAccountMutationAck,
  StartProviderOAuthAck,
  type ProviderAccountPublic
} from "@openagentsinc/shared/provider-accounts.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"

const sampleAccounts = (): ReadonlyArray<ProviderAccountPublic> => [
  makeManagedProviderAccount("acct_ui_test", 10_000),
  {
    providerAccountId: "local_mbp_claude_default",
    accountId: "acct_ui_test",
    provider: "anthropic",
    label: "Claude CLI · MacBook Pro",
    authKind: "local_cli_discovered",
    executionScope: "local_only",
    desktopHostId: "host_mbp_1",
    desktopHostLabel: "MacBook Pro",
    hostOnline: true,
    identitySummary: "dev@openagents.com · Max",
    availableModels: [...defaultModelsForProvider("anthropic")],
    status: "connected",
    updatedMs: 9_000
  },
  {
    providerAccountId: "pa_openai_reauth",
    accountId: "acct_ui_test",
    provider: "openai",
    label: "Work ChatGPT",
    authKind: "oauth_subscription",
    backend: "first_party",
    executionScope: "cloud_and_local",
    identitySummary: "work-codex@openagents.com (Pro)",
    availableModels: [...defaultModelsForProvider("openai")],
    status: "needs_reauth",
    statusDetail: "OAuth session expired. Reconnect your account.",
    updatedMs: 8_000
  },
  {
    providerAccountId: "pa_google_limited",
    accountId: "acct_ui_test",
    provider: "google",
    label: "Gemini Lab",
    authKind: "oauth_subscription",
    backend: "first_party",
    executionScope: "cloud_and_local",
    identitySummary: "lab-gemini@openagents.com",
    availableModels: [...defaultModelsForProvider("google")],
    status: "rate_limited",
    resetAtMs: Date.now() + 2 * 60 * 60 * 1000,
    updatedMs: 7_000
  }
]

const originalFetch = globalThis.fetch

afterEach(() => {
  setDesktopBridgeTestAdapter(null)
  globalThis.fetch = originalFetch
  if (typeof window !== "undefined") {
    window.history.replaceState(null, "", "/")
  }
})

describe("Settings → Connected Accounts Monochrome @effect/ui Play, SSR & Redaction (#27)", () => {
  it.effect(
    "renders all 5 providers with honest scope badges, RedactedText reveal, OAuth paste fallback, credential saving, refresh, disconnect, and zero top-bar chrome",
    () =>
      Effect.gen(function*() {
        let accounts = [...sampleAccounts()]
        let capturedOAuthCallbackSecret = ""
        let capturedCredentialSecret = ""
        let capturedCredentialProvider = ""
        let capturedCredentialAuthKind = ""
        let refreshCalls = 0
        let disconnectCalls = 0

        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/settings/accounts" }),
          TestHost.layer(),
          SessionCommandsNoop,
          SessionStream.layerSsr,
          WorkspaceQueriesSsr,
          AuthStatusQuery.toLayer(() =>
            Effect.succeed({
              checked: true,
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              authRequired: false,
              workosEnabled: true,
              label: "Alice Dev",
              email: "alice@openagents.com",
              githubConnected: true,
              githubNeedsReauth: false,
              githubLogin: "alice-dev",
              githubScopes: ["repo", "read:user"]
            })
          ),
          AccountBalancesQuery.toLayer(() =>
            Stream.succeed({
              balance: {
                accountId: "acct_ui_test",
                paidMsat: 0,
                promoMicros: 25_000_000,
                promoNearestExpiryMs: null,
                updatedAtMs: 10_000
              }
            })
          ),
          ProviderAccountsQuery.toLayer(() =>
            Stream.succeed({
              accounts: [...accounts],
              checkedAtMs: Date.now()
            })
          ),
          StartProviderOAuthCommand.toLayer(({ provider }) =>
            Effect.succeed(
              StartProviderOAuthAck.Started({
                flowId: "poa_play_flow_1",
                provider,
                authorizeUrl: `https://auth.openai.com/oauth/authorize?state=poa_play_flow_1.xyz`,
                redirectUri: "http://127.0.0.1:1455/auth/callback",
                callbackMode: "paste",
                expiresAtMs: Date.now() + 600_000
              })
            )
          ),
          CompleteProviderOAuthCommand.toLayer(({ callbackInput, provider }) => {
            // Proves command receives Redacted<string>
            expect(Redacted.isRedacted(callbackInput)).toBe(true)
            capturedOAuthCallbackSecret = Redacted.value(callbackInput)
            const newAcc: ProviderAccountPublic = {
              providerAccountId: "pa_openai_pasted_1",
              accountId: "acct_ui_test",
              provider,
              label: "Pasted Codex",
              authKind: "oauth_subscription",
              backend: "first_party",
              executionScope: "cloud_and_local",
              identitySummary: "pasted@openagents.com (Plus)",
              availableModels: [...defaultModelsForProvider(provider)],
              status: "connected",
              updatedMs: Date.now()
            }
            accounts = [...accounts, newAcc]
            return Effect.succeed(ProviderAccountMutationAck.Saved({ account: newAcc }))
          }),
          SaveProviderCredentialCommand.toLayer(({ authKind, label, provider, secret }) => {
            expect(Redacted.isRedacted(secret)).toBe(true)
            capturedCredentialSecret = Redacted.value(secret)
            capturedCredentialProvider = provider
            capturedCredentialAuthKind = authKind
            const newAcc: ProviderAccountPublic = {
              providerAccountId: `pa_${provider}_saved_1`,
              accountId: "acct_ui_test",
              provider,
              label: label || "Saved Claude",
              authKind,
              backend: "first_party",
              executionScope: "cloud_and_local",
              identitySummary: "Claude Setup Token (sk-ant…9999)",
              availableModels: [...defaultModelsForProvider(provider)],
              status: "connected",
              updatedMs: Date.now()
            }
            accounts = [...accounts, newAcc]
            return Effect.succeed(ProviderAccountMutationAck.Saved({ account: newAcc }))
          }),
          RefreshProviderAccountCommand.toLayer(({ providerAccountId }) => {
            refreshCalls += 1
            const found = accounts.find((a) => a.providerAccountId === providerAccountId)!
            return Effect.succeed(
              ProviderAccountMutationAck.Saved({
                account: { ...found, status: "connected", updatedMs: Date.now() }
              })
            )
          }),
          DisconnectProviderAccountCommand.toLayer(({ providerAccountId }) => {
            disconnectCalls += 1
            accounts = accounts.filter((a) => a.providerAccountId !== providerAccountId)
            return Effect.succeed(
              DisconnectProviderAccountAck.Disconnected({ providerAccountId })
            )
          })
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // 1. Settings → Connected Accounts renders cleanly with zero top-bar badges/pills
          yield* play.expect(Locator.testId("settings-nav-accounts")).toExist()
          yield* play.expect(Locator.testId("account-connected-accounts-panel")).toExist()
          yield* play.expect(Locator.testId("settings-nav-automation")).toBeAbsent()
          yield* play.expect(Locator.testId("header-full-auto-pill")).toBeAbsent()

          // All 5 provider families visible in master list (Managed, Claude, OpenAI, Google, GitHub)
          yield* play.expect(Locator.testId("connected-account-row-managed")).toExist()
          yield* play.expect(Locator.testId("connected-account-row-local_mbp_claude_default")).toExist()
          yield* play.expect(Locator.testId("connected-account-row-pa_openai_reauth")).toExist()
          yield* play.expect(Locator.testId("connected-account-row-pa_google_limited")).toExist()
          yield* play.expect(Locator.testId("connected-account-row-github")).toExist()

          // 2. Select Local Claude CLI -> honest "Local only" scope badge + RedactedText click-to-reveal
          yield* play.click(Locator.testId("connected-account-row-local_mbp_claude_default"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("connected-account-scope-badge")).toHaveText("Local only")
          yield* play
            .expect(Locator.testId("connected-account-identity"))
            .toHaveAttribute("data-revealed", "false")
          yield* play.click(Locator.testId("connected-account-identity"))
          yield* TestClock.adjust("20 millis")
          yield* play
            .expect(Locator.testId("connected-account-identity"))
            .toHaveAttribute("data-revealed", "true")
          yield* play
            .expect(Locator.testId("connected-account-identity"))
            .toHaveText("dev@openagents.com · Max")

          // 3. Select needs_reauth OpenAI account -> shows Reconnect CTA + Cloud + Local scope
          yield* play.click(Locator.testId("connected-account-row-pa_openai_reauth"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("connected-account-scope-badge")).toHaveText("Cloud + Local")
          yield* play.expect(Locator.testId("connected-account-status-badge")).toHaveText("Needs reconnect")
          yield* play.expect(Locator.testId("connected-account-reconnect-btn")).toExist()

          // 4. Select rate_limited Google account -> shows countdown
          yield* play.click(Locator.testId("connected-account-row-pa_google_limited"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("connected-account-status-badge")).toHaveText(/Rate limited/)

          // 5. Select GitHub row -> shows GitHub details & RedactedText handle
          yield* play.click(Locator.testId("connected-account-row-github"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("connected-account-detail-github")).toExist()
          yield* play.expect(Locator.testId("connected-github-identity")).toExist()

          // 6. OpenAI PKCE OAuth start -> waiting state -> paste redirect URL fallback
          yield* play.click(Locator.testId("connected-accounts-quick-add-openai"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("provider-oauth-start-openai-btn"))
          yield* TestClock.adjust("30 millis")
          yield* play.expect(Locator.testId("provider-oauth-waiting-panel")).toExist()
          yield* play.expect(Locator.testId("provider-oauth-open-btn")).toExist()
          yield* play.expect(Locator.testId("provider-oauth-copy-btn")).toExist()
          yield* play.expect(Locator.testId("provider-oauth-callback-form")).toExist()

          const secretRedirectUrl =
            "http://127.0.0.1:1455/auth/callback?code=SECRET_OAUTH_CODE_9876&state=poa_play_flow_1.xyz&client_id=oaiapp_ui1"
          yield* play.type(Locator.testId("provider-oauth-callback-input"), secretRedirectUrl)
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("provider-oauth-callback-submit-btn"))
          yield* TestClock.adjust("40 millis")
          expect(capturedOAuthCallbackSecret).toBe(secretRedirectUrl)

          // 7. Claude Setup Token credential leaf form -> verifies Redacted command payload
          yield* play.click(Locator.testId("connected-accounts-quick-add-anthropic"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("provider-credential-form")).toExist()
          const secretAnthropicKey = "sk-ant-api03-SUPERSECRETUIKEY123456"
          yield* play.type(Locator.testId("provider-credential-secret-input"), secretAnthropicKey)
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("provider-credential-save-btn"))
          yield* TestClock.adjust("40 millis")
          expect(capturedCredentialProvider).toBe("anthropic")
          expect(capturedCredentialAuthKind).toBe("api_key")
          expect(capturedCredentialSecret).toBe(secretAnthropicKey)

          // 8. Refresh & 2-step Disconnect confirmation
          yield* play.click(Locator.testId("connected-account-refresh-btn"))
          yield* TestClock.adjust("30 millis")
          expect(refreshCalls).toBe(1)

          yield* play.click(Locator.testId("connected-account-disconnect-btn"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("connected-account-disconnect-confirm-btn"))
          yield* TestClock.adjust("40 millis")
          expect(disconnectCalls).toBe(1)
        }).pipe(Effect.provide(testLayer))
      })
  )

  it.effect(
    "excludes Schema.Redacted leaf form components from SSR serialized page state so secrets never leak",
    () =>
      Effect.gen(function*() {
        const credSsr = yield* ssr(ProviderCredentialForm, {
          provider: "anthropic",
          authKind: "api_key",
          backend: "first_party",
          defaultLabel: "Claude Key"
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              TestHost.layer(),
              SaveProviderCredentialCommand.layerNoop
            )
          )
        )
        expect(credSsr.html).toContain("provider-credential-form")
        expect(credSsr.html).toContain('type="password"')
        expect(credSsr.html).toContain('autocomplete="off"')
        // Because ProviderCredentialForm's Model holds Schema.Redacted, @effect/ui excludes
        // its state from serialized SSR hydration state!
        expect(JSON.stringify(credSsr.state)).not.toContain('"secret"')

        const oauthSsr = yield* ssr(ProviderOAuthCallbackForm, {
          provider: "openai",
          flowId: "poa_ssr_1",
          label: "Codex",
          redirectUri: "http://127.0.0.1:1455/auth/callback"
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              TestHost.layer(),
              CompleteProviderOAuthCommand.layerNoop
            )
          )
        )
        expect(oauthSsr.html).toContain("provider-oauth-callback-form")
        expect(oauthSsr.html).toContain('type="password"')
        expect(JSON.stringify(oauthSsr.state)).not.toContain('"callbackInput"')
      })
  )

  it.effect(
    "wires real ProviderAccountQueriesDesktop & ProviderAccountCommandsDesktop on Desktop (zero no-op stubs)",
    () =>
      Effect.gen(function*() {
        let fetchedProviderAccounts = 0
        let refreshedViaHttp = 0

        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          if (url === "/api/provider-accounts") {
            fetchedProviderAccounts += 1
            return new Response(
              JSON.stringify({
                accounts: [
                  makeManagedProviderAccount("acct_desktop", 10_000),
                  {
                    providerAccountId: "pa_desktop_openai",
                    accountId: "acct_desktop",
                    provider: "openai",
                    label: "Desktop Cloud Codex",
                    authKind: "oauth_subscription",
                    backend: "first_party",
                    executionScope: "cloud_and_local",
                    identitySummary: "desktop@openagents.com",
                    availableModels: [...defaultModelsForProvider("openai")],
                    status: "connected",
                    updatedMs: 10_000
                  }
                ],
                checkedAtMs: Date.now()
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          if (url === "/api/provider-accounts/pa_desktop_openai/refresh" && init?.method === "POST") {
            refreshedViaHttp += 1
            return new Response(
              JSON.stringify({
                ok: true,
                account: {
                  providerAccountId: "pa_desktop_openai",
                  accountId: "acct_desktop",
                  provider: "openai",
                  label: "Desktop Cloud Codex",
                  authKind: "oauth_subscription",
                  backend: "first_party",
                  executionScope: "cloud_and_local",
                  identitySummary: "desktop@openagents.com",
                  availableModels: [...defaultModelsForProvider("openai")],
                  status: "connected",
                  updatedMs: Date.now()
                }
              }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
          return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
        }) as typeof fetch

        setDesktopBridgeTestAdapter({
          invoke: async (method) => {
            if (method === "account.getStatus") {
              return { signedIn: true, email: "desktop@openagents.com", label: "Desktop User" }
            }
            if (method === "providers.listAccounts") {
              return {
                accounts: [
                  {
                    providerAccountId: "local_desktop_claude",
                    accountId: "acct_desktop",
                    provider: "anthropic",
                    label: "Claude CLI (Local)",
                    authKind: "local_cli_discovered",
                    executionScope: "local_only",
                    desktopHostId: "host_local_desktop",
                    identitySummary: "local-claude@openagents.com",
                    availableModels: [...defaultModelsForProvider("anthropic")],
                    status: "connected",
                    updatedMs: 10_000
                  }
                ]
              }
            }
            if (method === "app.getState") {
              return {
                os: "macos",
                appVersion: "1.0.0",
                fullscreen: false,
                folder: "/Users/dev/work/openagents.com",
                folderLabel: "openagents.com",
                gitBranch: "main",
                gitDirty: false,
                worktreeEnabled: true,
                defaultModel: "google/gemini-4-neon",
                runningCount: 0,
                models: [],
                capabilities: {
                  localCodingAgents: true,
                  localFilesystem: true,
                  gitWorktreesAndDiff: true,
                  nativeWindowChrome: true,
                  nativeUpdater: true,
                  cloudSync: true
                }
              }
            }
            return {}
          },
          subscribe: () => () => {}
        })

        const desktopLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/settings/accounts" }),
          TestHost.layer(),
          SessionStreamDesktopLayer,
          WorkspaceQueriesDesktop,
          SessionCommandsDesktop
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("80 millis")

          expect(fetchedProviderAccounts).toBeGreaterThan(0)
          yield* play.expect(Locator.testId("connected-account-row-pa_desktop_openai")).toExist()
          yield* play.expect(Locator.testId("connected-account-row-local_desktop_claude")).toExist()

          // Trigger real HTTP refresh command on Desktop (proves ZERO .layerNoop!)
          yield* play.click(Locator.testId("connected-account-row-pa_desktop_openai"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("connected-account-refresh-btn"))
          yield* TestClock.adjust("50 millis")
          expect(refreshedViaHttp).toBe(1)
        }).pipe(Effect.provide(desktopLayer))
      })
  )

  it.effect(
    "surfaces oauth_error redirect query parameter cleanly in the alert banner on /settings/accounts",
    () =>
      Effect.gen(function*() {
        window.history.replaceState(
          null,
          "",
          "/settings/accounts?oauth_error=invalid_oauth_state"
        )

        const errLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/settings/accounts" }),
          TestHost.layer(),
          SessionCommandsNoop,
          SessionStream.layerSsr,
          WorkspaceQueriesSsr,
          AuthStatusQuery.toLayer(() =>
            Effect.succeed({
              checked: true,
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              authRequired: false,
              workosEnabled: true,
              label: "Alice Dev",
              email: "alice@openagents.com",
              githubConnected: false,
              githubNeedsReauth: false,
              githubLogin: null,
              githubScopes: []
            })
          ),
          ProviderAccountsQuery.toLayer(() =>
            Stream.succeed({
              accounts: [makeManagedProviderAccount("acct_ui_test", 10_000)],
              checkedAtMs: Date.now()
            })
          )
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("connected-accounts-error")).toExist()
          yield* play
            .expect(Locator.testId("connected-accounts-error"))
            .toHaveText(/Sign-in state could not be verified/)
        }).pipe(Effect.provide(errLayer))
      })
  )
})
