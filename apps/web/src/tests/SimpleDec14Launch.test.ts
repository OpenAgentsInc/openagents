// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { Router } from "effect/ui"
import { ssr } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { LAUNCH_V1_STARTER_MICROS } from "@openagentsinc/shared/credits.ts"
import {
  CreateMeshApiKeyRequestSchema,
  DEFAULT_MESH_API_KEY_SCOPES
} from "@openagentsinc/shared/mesh.ts"
import { Schema } from "effect"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { App } from "../client/App.ts"
import {
  deriveDashboardConversationTitle,
  reconstructDashboardTurnsFromEvents
} from "../client/pages/dashboardHelpers.ts"
import { parsePlaygroundUrlQuery } from "../client/pages/PlaygroundPage.ts"
import playgroundContent from "../client/content/playground.json" with { type: "json" }
import type { PlaygroundModelSpec } from "@openagentsinc/ui/showcase"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { AuthStatusQuery, WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import {
  isSimpleDec14AllowedPath,
  isSimpleDec14SignedInOnlyPath
} from "../server/chatAuthGuard.ts"
import {
  claimLaunchV1StarterCredit,
  resolveLaunchV1CreditGateState
} from "../server/launchStarterCredits.ts"
import {
  isSimpleDec14LaunchEnabled,
  resolvePrereleaseSurfaceState
} from "../server/prereleaseGate.ts"

describe("SIMPLEDEC14LAUNCH — $5 starter credit anti-abuse & single-page console", () => {
  it.effect("grants $5.00 immediately for Google/Apple OAuth, idempotently per identity and account", () =>
    Effect.gen(function*() {
      const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })
      const first = yield* claimLaunchV1StarterCredit({
        creditLedger: ledger,
        accountId: "wos_user_google_1",
        provider: "google",
        externalId: "user_google_1",
        nowMs: 1_700_000_000_000
      })
      assert.strictEqual(first.status, "granted")
      assert.strictEqual(first.balanceUsdMicros, LAUNCH_V1_STARTER_MICROS)

      // Re-login with same account is idempotent (no second $5 grant)
      const second = yield* claimLaunchV1StarterCredit({
        creditLedger: ledger,
        accountId: "wos_user_google_1",
        provider: "google",
        externalId: "user_google_1",
        nowMs: 1_700_000_010_000
      })
      assert.strictEqual(second.status, "already_granted_self")
      assert.strictEqual(second.balanceUsdMicros, LAUNCH_V1_STARTER_MICROS)

      // Linking GitHub on the SAME account also does not double-grant
      const ghSameAccount = yield* claimLaunchV1StarterCredit({
        creditLedger: ledger,
        accountId: "wos_user_google_1",
        provider: "github",
        externalId: "gh_9999",
        githubLogin: "octocat",
        nowMs: 1_700_000_020_000
      })
      assert.strictEqual(ghSameAccount.status, "already_granted_self")
      assert.strictEqual(ghSameAccount.balanceUsdMicros, LAUNCH_V1_STARTER_MICROS)
    }))

  it.effect("gates email-only accounts until third-party link and blocks duplicate claims across accounts", () =>
    Effect.gen(function*() {
      const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })
      const emailPrincipal1 = {
        accountId: "wos_email_1",
        kind: "person" as const,
        authMethod: "session_cookie" as const,
        authProvider: "magic" as const,
        label: "a@example.com",
        email: "a@example.com"
      }
      const gateBefore = yield* resolveLaunchV1CreditGateState({
        principal: emailPrincipal1,
        githubConnected: false,
        balanceUsdMicros: 0,
        creditLedger: ledger
      })
      assert.isTrue(gateBefore.needsThirdPartyLink)
      assert.isFalse(gateBefore.thirdPartyLinked)

      // Link GitHub user 4242 -> unlocks $5.00
      const claim1 = yield* claimLaunchV1StarterCredit({
        creditLedger: ledger,
        accountId: "wos_email_1",
        provider: "github",
        externalId: "4242",
        githubLogin: "builder",
        nowMs: 1_700_000_000_000
      })
      assert.strictEqual(claim1.status, "granted")
      assert.strictEqual(claim1.balanceUsdMicros, LAUNCH_V1_STARTER_MICROS)

      const gateAfter = yield* resolveLaunchV1CreditGateState({
        principal: emailPrincipal1,
        githubConnected: true,
        balanceUsdMicros: claim1.balanceUsdMicros,
        creditLedger: ledger
      })
      assert.isFalse(gateAfter.needsThirdPartyLink)
      assert.isTrue(gateAfter.thirdPartyLinked)
      assert.isTrue(gateAfter.launchStarterClaimed)

      // Throwaway second email account tries to link the SAME GitHub user 4242 -> blocked cleanly
      const claim2 = yield* claimLaunchV1StarterCredit({
        creditLedger: ledger,
        accountId: "wos_email_2",
        provider: "github",
        externalId: "4242",
        githubLogin: "builder",
        nowMs: 1_700_000_050_000
      })
      assert.strictEqual(claim2.status, "already_claimed_other")
      assert.strictEqual(claim2.balanceUsdMicros, 0)
    }))

  it("disables prerelease gate and enables simpleDec14Launch independently via flags", () => {
    assert.isTrue(isSimpleDec14LaunchEnabled({}, true))
    assert.isFalse(isSimpleDec14LaunchEnabled({ OA_SIMPLE_DEC14_LAUNCH: "0" }, true))
    assert.isTrue(isSimpleDec14AllowedPath("/explorer"))
    assert.isTrue(isSimpleDec14AllowedPath("/explorer/"))
    assert.isTrue(isSimpleDec14AllowedPath("/explorer.md"))
    assert.isTrue(isSimpleDec14AllowedPath("/explorer/tx/tx_123"))
    assert.isTrue(isSimpleDec14AllowedPath("/explorer/actor/dave.md"))
    assert.isTrue(isSimpleDec14AllowedPath("/explorer/artifact/atif%3A123.md"))
    const surface = resolvePrereleaseSurfaceState({
      principal: null,
      env: {},
      prereleaseDefault: false,
      apiConsoleDefault: true,
      simpleDec14LaunchDefault: true
    })
    assert.isFalse(surface.prereleaseActive)
    assert.isTrue(surface.simpleDec14Launch)
    assert.isFalse(surface.apiConsoleOnly)
  })

  it("validates SimpleDec14 API key create payload against CreateMeshApiKeyRequestSchema", () => {
    const decoded = Schema.decodeUnknownSync(CreateMeshApiKeyRequestSchema)({
      label: "Production",
      minTier: "auto",
      scopes: [...DEFAULT_MESH_API_KEY_SCOPES]
    })
    assert.strictEqual(decoded.label, "Production")
    assert.include(decoded.scopes ?? [], "mesh:inference")
  })

  it.effect("renders single unauthed view on / with /status usage numbers", () =>
    Effect.gen(function*() {
      const layer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        WorkspaceQueriesSsr,
        AuthStatusQuery.toLayer(() =>
          Effect.succeed({
            checked: true,
            authenticated: false,
            signedIn: false,
            isAdmin: false,
            apiConsoleOnly: false,
            apiConsoleLaunch: false,
            simpleDec14Launch: true,
            launchStarterClaimed: false,
            thirdPartyLinked: false,
            needsThirdPartyLink: false,
            authRequired: true,
            workosEnabled: true,
            label: "",
            email: null,
            githubConnected: false,
            githubNeedsReauth: false,
            githubLogin: null,
            githubScopes: []
          })
        ),
        SessionCommandsNoop
      )
      const rendered = yield* ssr(App, Router.props(AppRoute)).pipe(Effect.provide(layer))
      assert.include(rendered.html, "data-testid=\"simple-dec14-launch-live\"")
      assert.include(rendered.html, "data-auth=\"unauthed\"")
      assert.include(rendered.html, "https://openagents.com/api/v1")
      assert.include(rendered.html, "openagents/pq4a-confidential")
      assert.include(rendered.html, "openagents/psionic-deepseek-v41-1214-confidential")
      assert.include(rendered.html, "openagents/psionic-deepseek-v41-1214")
      assert.include(rendered.html, "$0.027/$0.162/1M")
      assert.include(rendered.html, "$0.095/$0.38/1M")
      assert.include(rendered.html, "$0.09/$0.36/1M")
      assert.include(rendered.html, "data-testid=\"s14-models-more\"")
      assert.notInclude(rendered.html, "google/gemini-4-neon")
      assert.include(rendered.html, "Log in to chat")
      assert.include(rendered.html, "data-testid=\"s14-usage-strip\"")
      assert.include(rendered.html, "Network tokens")
      assert.notInclude(rendered.html, "Auto-recharge")
      assert.notInclude(rendered.html, "Redeem code")
    }))

  it.effect("renders single authed view with third-party link gate for email-only users", () =>
    Effect.gen(function*() {
      const layer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/console" }),
        TestHost.layer(),
        SessionStream.layerSsr,
        WorkspaceQueriesSsr,
        AuthStatusQuery.toLayer(() =>
          Effect.succeed({
            checked: true,
            authenticated: true,
            signedIn: true,
            isAdmin: false,
            apiConsoleOnly: false,
            apiConsoleLaunch: false,
            simpleDec14Launch: true,
            launchStarterClaimed: false,
            thirdPartyLinked: false,
            needsThirdPartyLink: true,
            authRequired: true,
            workosEnabled: true,
            accountId: "wos_email_only",
            label: "dev@company.com",
            email: "dev@company.com",
            githubConnected: false,
            githubNeedsReauth: false,
            githubLogin: null,
            githubScopes: []
          })
        ),
        SessionCommandsNoop
      )
      const rendered = yield* ssr(App, Router.props(AppRoute)).pipe(Effect.provide(layer))
      assert.include(rendered.html, "data-testid=\"simple-dec14-launch-live\"")
      assert.include(rendered.html, "data-auth=\"authed\"")
      assert.include(rendered.html, "data-testid=\"s14-link-gate\"")
      assert.include(rendered.html, "Unlock $5.00 credit")
    }))

  it.effect("strictly allowlists SIMPLEDEC14LAUNCH routes and records zero-micro token usage into todayTokens", () =>
    Effect.gen(function*() {
      for (const blocked of [
        "/pricing",
        "/pricing.md",
        "/download",
        "/contact",
        "/blog",
        "/swarm",
        "/mesh",
        "/markets",
        "/chat",
        "/projects",
        "/dashboard",
        "/settings/billing",
        "/console",
        "/playground"
      ]) {
        assert.isFalse(isSimpleDec14AllowedPath(blocked), `expected ${blocked} to be gated`)
      }
      for (const allowed of [
        "/",
        "/docs",
        "/docs.md",
        "/docs/quickstart",
        "/models",
        "/models/pq4a",
        "/status",
        "/changelog",
        "/changelog.md",
        "/changelog/psionic-code",
        "/changelog/psionic-code.md",
        "/psionic-code/changelog",
        "/openagents",
        "/openagents/psionic-zealot",
        "/openagents/psionic-zealot/index.md",
        "/p",
        "/p/zealots",
        "/p/openagents/psionic-zealot",
        "/terms",
        "/privacy",
        "/AGENTS.md",
        "/skill.md",
        "/auth.md",
        "/import.md",
        "/agents/register.md",
        "/ask",
        "/activate",
        "/api/v1/chat/completions",
        "/mcp",
        "/mcp/gateway",
        "/update/api/latest/desktop/openagents/latest-mac.yml",
        "/library"
      ]) {
        assert.isTrue(isSimpleDec14AllowedPath(allowed), `expected ${allowed} to be allowed`)
      }

      assert.isTrue(isSimpleDec14SignedInOnlyPath("/playground"))
      assert.isTrue(isSimpleDec14SignedInOnlyPath("/playground/"))
      assert.isTrue(isSimpleDec14SignedInOnlyPath("/chat"))
      assert.isTrue(isSimpleDec14SignedInOnlyPath("/chat/"))
      assert.isTrue(isSimpleDec14SignedInOnlyPath("/chat/11111111-1111-4111-8111-111111111111"))
      assert.isFalse(isSimpleDec14SignedInOnlyPath("/pricing"))

      const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })
      const nowMs = Date.now()
      const getSummary = ledger.getNetworkUsageSummary!
      const before = yield* getSummary(nowMs, "UTC")
      yield* ledger.deduct({
        accountId: "wos_free_inkling_user",
        amountMicros: 0,
        reason: "inference:openagents/inkling-2-mini-64k",
        model: "openagents/inkling-2-mini-64k",
        inputTokens: 42,
        outputTokens: 18,
        cachedTokens: 0,
        reasoningTokens: 0,
        nowMs
      })
      const after = yield* getSummary(nowMs, "UTC")
      assert.strictEqual(after.todayTokens, before.todayTokens + 60)
      assert.strictEqual(after.lifetimeTokens ?? 0, (before.lifetimeTokens ?? 0) + 60)
      assert.strictEqual(after.lifetimeRequests ?? 0, (before.lifetimeRequests ?? 0) + 1)
    }))

  it.effect("renders full /playground for signed-in SIMPLEDEC14LAUNCH users with live usage and zero dead links or neon", () =>
    Effect.gen(function*() {
      const { html } = yield* ssr(App, Router.props(AppRoute)).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestHost.layer(),
            Router.memory({ routes: AppRoute, url: "/playground" }),
            SessionStream.layerSsr,
            WorkspaceQueriesSsr,
            SessionCommandsNoop,
            AuthStatusQuery.toLayer(() =>
              Effect.succeed({
                checked: true,
                authenticated: true,
                signedIn: true,
                isAdmin: false,
                authRequired: true,
                workosEnabled: true,
                apiConsoleOnly: false,
                apiConsoleLaunch: true,
                simpleDec14Launch: true,
                launchStarterClaimed: true,
                thirdPartyLinked: true,
                needsThirdPartyLink: false,
                accountId: "wos_user_pg_1",
                label: "dev@example.com",
                email: "dev@example.com",
                githubConnected: false,
                githubNeedsReauth: false,
                githubLogin: null,
                githubScopes: []
              })
            )
          )
        )
      )
      assert.include(html, 'data-testid="model-playground"')
      assert.include(html, 'data-testid="pg-live-usage"')
      assert.include(html, 'data-testid="pg-nav-home"')
      assert.include(html, 'data-testid="pg-nav-playground"')
      assert.include(html, 'data-testid="pg-nav-models"')
      assert.include(html, 'data-testid="pg-nav-status"')
      const deepseekHydrated = parsePlaygroundUrlQuery(
        "?model=psionic-deepseek-v41-1214",
        playgroundContent.models as ReadonlyArray<PlaygroundModelSpec>
      )
      assert.strictEqual(deepseekHydrated.selectedModelId, "openagents/psionic-deepseek-v41-1214")
      assert.strictEqual(
        parsePlaygroundUrlQuery(
          "?model=psionic-deepseek-v41",
          playgroundContent.models as ReadonlyArray<PlaygroundModelSpec>
        ).selectedModelId,
        "openagents/psionic-deepseek-v41-1214"
      )
      assert.strictEqual(
        parsePlaygroundUrlQuery(
          "?model=deepseek-v4.1-flash-1214",
          playgroundContent.models as ReadonlyArray<PlaygroundModelSpec>
        ).selectedModelId,
        "openagents/psionic-deepseek-v41-1214"
      )
      assert.strictEqual(
        parsePlaygroundUrlQuery(
          "?model=benthecarman/DeepSeek-V4.1-Flash-1214-uncensored",
          playgroundContent.models as ReadonlyArray<PlaygroundModelSpec>
        ).selectedModelId,
        "openagents/psionic-deepseek-v41-1214-uncensored"
      )
      assert.strictEqual(
        parsePlaygroundUrlQuery(
          "?model=psionic-deepseek-v41-1214-uncensored",
          playgroundContent.models as ReadonlyArray<PlaygroundModelSpec>
        ).selectedModelId,
        "openagents/psionic-deepseek-v41-1214-uncensored"
      )
      assert.notInclude(html, "/settings/billing")
      assert.notInclude(html, "/settings/api-keys")
      assert.notInclude(html, "/mesh/forge")
      assert.notInclude(html, 'href="/chat"')
      assert.notInclude(html, "gemini-4-neon")
      assert.notInclude(html, 'data-testid="pg-source-tab"')
    }))

  it.effect("renders previous homepage DashboardPage chat UI at /chat for signed-in SIMPLEDEC14LAUNCH users", () =>
    Effect.gen(function*() {
      const { html } = yield* ssr(App, Router.props(AppRoute)).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestHost.layer(),
            Router.memory({ routes: AppRoute, url: "/chat" }),
            SessionStream.layerSsr,
            WorkspaceQueriesSsr,
            SessionCommandsNoop,
            AuthStatusQuery.toLayer(() =>
              Effect.succeed({
                checked: true,
                authenticated: true,
                signedIn: true,
                isAdmin: false,
                authRequired: true,
                workosEnabled: true,
                apiConsoleOnly: false,
                apiConsoleLaunch: true,
                simpleDec14Launch: true,
                launchStarterClaimed: true,
                thirdPartyLinked: true,
                needsThirdPartyLink: false,
                accountId: "wos_user_chat_1",
                label: "Chris David",
                email: "dev@example.com",
                githubConnected: true,
                githubNeedsReauth: false,
                githubLogin: "octocat",
                githubScopes: ["repo"]
              })
            )
          )
        )
      )
      assert.include(html, 'data-testid="dashboard-page"')
      assert.include(html, 'data-testid="dashboard-oa-composer"')
      assert.include(html, 'data-testid="dashboard-new-chat"')
      assert.include(html, 'data-testid="dashboard-settings-link"')
      assert.include(html, 'href="/chat"')
      assert.notInclude(html, 'data-testid="dashboard-nav-projects"')
      assert.notInclude(html, 'href="/settings/usage"')
      assert.notInclude(html, 'href="/settings/connectors"')

      const { html: convHtml } = yield* ssr(App, Router.props(AppRoute)).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestHost.layer(),
            Router.memory({
              routes: AppRoute,
              url: "/chat/11111111-1111-4111-8111-111111111111"
            }),
            SessionStream.layerSsr,
            WorkspaceQueriesSsr,
            SessionCommandsNoop,
            AuthStatusQuery.toLayer(() =>
              Effect.succeed({
                checked: true,
                authenticated: true,
                signedIn: true,
                isAdmin: false,
                authRequired: true,
                workosEnabled: true,
                apiConsoleOnly: false,
                apiConsoleLaunch: true,
                simpleDec14Launch: true,
                launchStarterClaimed: true,
                thirdPartyLinked: true,
                needsThirdPartyLink: false,
                accountId: "wos_user_chat_1",
                label: "Chris David",
                email: "dev@example.com",
                githubConnected: true,
                githubNeedsReauth: false,
                githubLogin: "octocat",
                githubScopes: ["repo"]
              })
            )
          )
        )
      )
      assert.include(convHtml, 'data-testid="dashboard-page"')

      assert.strictEqual(
        deriveDashboardConversationTitle("  How are   you today? "),
        "How are you today?"
      )
      const rebuilt = reconstructDashboardTurnsFromEvents([
        { kind: "started" },
        { kind: "user_message", text: "How are you today?" },
        { kind: "thinking_delta", text: "Thinking..." },
        { kind: "tool_call", toolId: "c1", toolName: "github_list_repos", toolArgs: "{}" },
        { kind: "tool_result", toolId: "c1", toolName: "github_list_repos", text: "ok", failed: false },
        { kind: "text_delta", text: "Doing well!" },
        { kind: "completed", stopReason: "end_turn" }
      ])
      assert.strictEqual(rebuilt.length, 2)
      assert.strictEqual(rebuilt[0]!.role, "user")
      assert.strictEqual(rebuilt[0]!.text, "How are you today?")
      assert.strictEqual(rebuilt[1]!.role, "assistant")
      assert.strictEqual(rebuilt[1]!.reasoning, "Thinking...")
      assert.strictEqual(rebuilt[1]!.text, "Doing well!")
      assert.strictEqual(rebuilt[1]!.toolCalls.length, 1)
      assert.strictEqual(rebuilt[1]!.toolCalls[0]!.output, "ok")
    }))
})
