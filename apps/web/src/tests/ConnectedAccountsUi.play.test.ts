// @vitest-environment happy-dom
import { Query, Renderer } from "effect/ui"
import { Html } from "effect/ui/html"
import { ssr } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option, Stream } from "effect"
import { afterEach } from "vitest"
import {
  CompleteProviderOAuthCommand,
  RefreshProviderAccountCommand,
  SaveProviderCredentialCommand
} from "../client/commands/ProviderAccountCommands.ts"
import { ProviderCredentialForm } from "../client/components/ProviderCredentialForm.ts"
import { ProviderOAuthCallbackForm } from "../client/components/ProviderOAuthCallbackForm.ts"
import { ProviderAccountsQuery } from "../client/queries/ProviderAccountQueries.ts"
import { ConvexBrowserClient } from "../client/services/ConvexClientLayer.ts"
import { setDesktopBridgeTestAdapter } from "../client/services/DesktopBridge.ts"
import { LocalCache } from "../client/services/LocalCache.ts"
import { makeDesktopClientLayers } from "../client/services/SharedCloudLayers.ts"
import {
  defaultModelsForProvider,
  makeManagedProviderAccount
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
