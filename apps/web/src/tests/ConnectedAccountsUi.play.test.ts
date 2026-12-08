// @vitest-environment happy-dom
import { Query, Renderer } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { TestClock } from "effect/testing"
import { Redacted } from "effect"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option, Stream } from "effect"
import { afterEach } from "vitest"
import {
  CompleteProviderOAuthCommand,
  DisconnectProviderAccountCommand,
  RefreshProviderAccountCommand,
  SaveProviderCredentialCommand,
  StartProviderOAuthCommand
} from "../client/commands/ProviderAccountCommands.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { ConnectedAccountsPanel } from "../client/components/ConnectedAccountsPanel.ts"
import { ProviderCredentialForm } from "../client/components/ProviderCredentialForm.ts"
import { ProviderOAuthCallbackForm } from "../client/components/ProviderOAuthCallbackForm.ts"
import { ProviderAccountsQuery } from "../client/queries/ProviderAccountQueries.ts"
import { ConvexBrowserClient } from "../client/services/ConvexClientLayer.ts"
import { setDesktopBridgeTestAdapter } from "../client/services/DesktopBridge.ts"
import { LocalCache } from "../client/services/LocalCache.ts"
import { makeDesktopClientLayers } from "../client/services/SharedCloudLayers.ts"
import {
  DisconnectProviderAccountAck,
  defaultModelsForProvider,
  makeManagedProviderAccount,
  ProviderAccountMutationAck,
  type ProviderAccountPublic
} from "@openagentsinc/shared/provider-accounts.ts"

const originalFetch = globalThis.fetch

afterEach(() => {
  setDesktopBridgeTestAdapter(null)
  globalThis.fetch = originalFetch
  if (typeof window !== "undefined") {
    window.history.replaceState(null, "", "/")
  }
})

describe("Connected Accounts SSR Redaction & Desktop SharedCloudLayers (#27)", () => {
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
    "wires real ProviderAccountQueries & ProviderAccountCommands on Desktop via makeDesktopClientLayers (zero no-op stubs)",
    () =>
      Effect.gen(function*() {
        let fetchedProviderAccounts = 0
        let refreshedViaHttp = 0

        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
          const parsedUrl = new URL(rawUrl, "http://localhost")
          const url = `${parsedUrl.pathname}${parsedUrl.search}`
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
            return {}
          },
          subscribe: () => () => {}
        })

        const desktopLayer = makeDesktopClientLayers({
          convex: ConvexBrowserClient.layer({
            fetchSyncTokenOverride: async () => ({ kind: "signed_out" })
          }),
          cache: LocalCache.layerMemory
        })

        yield* Effect.gen(function*() {
          const query = yield* ProviderAccountsQuery
          const refreshCmd = yield* RefreshProviderAccountCommand
          const items = yield* Stream.runCollect(Stream.take(query({ refresh: 1 }), 1))
          const ids = (items[0]?.accounts ?? []).map((a) => a.providerAccountId)
          expect(fetchedProviderAccounts).toBeGreaterThan(0)
          expect(ids).toContain("pa_desktop_openai")
          expect(ids).toContain("local_desktop_claude")

          const ack = yield* refreshCmd({ providerAccountId: "pa_desktop_openai" })
          expect(ack._tag).toBe("Saved")
          expect(refreshedViaHttp).toBe(1)
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              TestHost.layer(),
              Query.layer(),
              Layer.succeed(Renderer.Refs, { lookup: () => Effect.succeed(Option.none()) }),
              Layer.succeed(Html.Host, {
                focus: () => {},
                blur: () => {},
                scrollIntoView: () => {},
                measure: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 }),
                select: () => {},
                requestSubmit: () => false,
                showPicker: () => false
              }),
              desktopLayer
            )
          )
        )
      })
  )
})

describe("Connected Accounts ring rail and one input (#14432)", () => {
  it.effect(
    "shows a ring rail, one key field per provider, methods behind ···, and the same connect and disconnect wiring",
    () =>
      Effect.gen(function*() {
        const openaiAccount: ProviderAccountPublic = {
          providerAccountId: "pa_rail_openai",
          accountId: "acct_rail",
          provider: "openai",
          label: "Work Codex",
          authKind: "oauth_subscription",
          backend: "first_party",
          executionScope: "cloud_and_local",
          identitySummary: "rail@openagents.com",
          availableModels: [...defaultModelsForProvider("openai")],
          status: "connected",
          updatedMs: 10_000
        }
        let accounts: Array<ProviderAccountPublic> = [
          makeManagedProviderAccount("acct_rail", 10_000),
          openaiAccount
        ]
        const saved: Array<{ provider: string; authKind: string; backend?: string | undefined; secret: string }> = []
        const disconnected: Array<string> = []
        const refreshed: Array<string> = []

        const layer = Layer.mergeAll(
          TestHost.layer(),
          SessionCommandsNoop,
          StartProviderOAuthCommand.layerNoop,
          CompleteProviderOAuthCommand.layerNoop,
          ProviderAccountsQuery.toLayer(() => Stream.succeed({ accounts: [...accounts], checkedAtMs: 10_000 })),
          SaveProviderCredentialCommand.toLayer((args) => {
            saved.push({
              provider: args.provider,
              authKind: args.authKind,
              backend: args.backend,
              secret: Redacted.value(args.secret)
            })
            const account: ProviderAccountPublic = {
              ...openaiAccount,
              providerAccountId: "pa_rail_claude",
              provider: "anthropic",
              label: "Claude API Key",
              authKind: "api_key",
              identitySummary: "sk-ant-…1234"
            }
            accounts = [...accounts, account]
            return Effect.succeed(ProviderAccountMutationAck.Saved({ account }))
          }),
          DisconnectProviderAccountCommand.toLayer(({ providerAccountId }) => {
            disconnected.push(providerAccountId)
            accounts = accounts.filter((a) => a.providerAccountId !== providerAccountId)
            return Effect.succeed(DisconnectProviderAccountAck.Disconnected({ providerAccountId }))
          }),
          RefreshProviderAccountCommand.toLayer(({ providerAccountId }) => {
            refreshed.push(providerAccountId)
            return Effect.succeed(ProviderAccountMutationAck.Saved({ account: openaiAccount }))
          })
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(ConnectedAccountsPanel, {
            workosEnabled: true,
            githubConnected: true,
            githubNeedsReauth: false,
            githubLogin: "rail-dev",
            creditsDisplay: "$48.72",
            signedIn: true
          })
          yield* TestClock.adjust("20 millis")

          // The rail: OpenAgents with credits, GitHub with the login, then the providers.
          yield* play.expect(Locator.testId("connected-account-row-managed")).toExist()
          yield* play.expect(Locator.text("$48.72")).toExist()
          yield* play.expect(Locator.text("@rail-dev")).toExist()
          yield* play.expect(Locator.testId("connected-managed-usage-btn")).toExist()

          // Claude has no account: one key field and one Connect button.
          yield* play.click(Locator.testId("connected-accounts-quick-add-anthropic"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("provider-credential-form")).toExist()
          yield* play.expect(Locator.testId("provider-credential-label-input")).toBeAbsent()
          yield* play.type(Locator.testId("provider-credential-secret-input"), "sk-ant-test-1234")
          yield* play.click(Locator.testId("provider-credential-save-btn"))
          yield* TestClock.adjust("20 millis")
          expect(saved).toEqual([
            { provider: "anthropic", authKind: "api_key", backend: "first_party", secret: "sk-ant-test-1234" }
          ])
          yield* play.expect(Locator.testId("connected-accounts-notice")).toExist()

          // Bedrock sits behind ···.
          yield* play.click(Locator.testId("connected-accounts-provider-menu"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("connect-method-anthropic-bedrock"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("provider-credential-region-input")).toExist()

          // The account name lives in Advanced.
          yield* play.click(
            Locator.inside(Locator.testId("advanced-accounts-provider"), Locator.className("oa-advanced-trigger"))
          )
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("provider-credential-label-input")).toExist()

          // OpenAI is connected: the pair and Disconnect, with a confirm step.
          yield* play.click(Locator.testId("connected-accounts-quick-add-openai"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.text("Work Codex")).toExist()
          yield* play.expect(Locator.testId("provider-credential-form")).toBeAbsent()
          yield* play.click(
            Locator.inside(Locator.testId("advanced-accounts-provider"), Locator.className("oa-advanced-trigger"))
          )
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("connected-account-refresh-btn"))
          yield* TestClock.adjust("20 millis")
          expect(refreshed).toEqual(["pa_rail_openai"])
          yield* play.click(Locator.testId("connected-account-disconnect-btn"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("connected-account-disconnect-confirm-btn"))
          yield* TestClock.adjust("20 millis")
          expect(disconnected).toEqual(["pa_rail_openai"])

          // GitHub uses the shared row.
          yield* play.click(Locator.inside(Locator.testId("connected-account-row-github"), Locator.className("oa-row-main")))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("connected-github-disconnect-btn")).toExist()
        }).pipe(Effect.provide(layer))
      })
  )
})
