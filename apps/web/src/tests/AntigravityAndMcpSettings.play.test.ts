// @vitest-environment happy-dom
// Firm reason: 6 (HtmlPlay component tests for Google Antigravity Settings UI, 1-click CLI install, quota bars, and Centralized Local MCP per-repo toggles #14345).
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import {
  ApplyAppUpdate,
  AppMsg,
  CheckAppUpdate,
  dispatchAppWorkerEvent,
  HydrateAppConvex,
  InterruptAppTurn,
  LoadAppConversation,
  OpenAgentsApp,
  PickAppCwd,
  ProcessAppImages,
  resetAppNativeBridgeForTests,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth
} from "../client/OpenAgentsApp.ts"

const makeAppPlayLayer = () =>
  Layer.mergeAll(
    TestHost.layer(),
    StartAppMagicAuth.toLayer(() =>
      Effect.succeed(AppMsg.LoginMagicStartSettled({ result: { ok: true } }))
    ),
    VerifyAppMagicAuth.toLayer(() =>
      Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))
    ),
    StartAppOAuth.toLayer(() => Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))),
    HydrateAppConvex.toLayer(({ accountId }) =>
      Effect.succeed(
        AppMsg.ConvexHydrated({
          result: { accountId, conversationId: "", conversations: [], messages: [] }
        })
      )
    ),
    LoadAppConversation.toLayer(({ accountId, conversationId, gen }) =>
      Effect.succeed(
        AppMsg.ConversationLoaded({
          result: { accountId, conversationId, gen, ok: true, messages: [] }
        })
      )
    ),
    SetAppConversation.toLayer(() => Effect.void),
    SaveAppUserMessage.toLayer(() => Effect.void),
    SaveAppAssistantTurn.toLayer(() => Effect.void),
    SubmitAppPrompt.toLayer(({ conversationId, text }) =>
      Effect.succeed(
        AppMsg.SubmitAck({
          accepted: text.trim().length > 0,
          ...(conversationId ? { conversationId } : {})
        })
      )
    ),
    InterruptAppTurn.toLayer(() => Effect.void),
    PickAppCwd.toLayer(() => Effect.void),
    ProcessAppImages.layer,
    SetAppCwd.toLayer(() => Effect.void),
    CheckAppUpdate.toLayer(() => Effect.void),
    ApplyAppUpdate.toLayer(() => Effect.void),
    ScheduleAppStreamFlush.layer,
    ScheduleAppFadeSettle.layer
  )

describe("Google Antigravity & Centralized MCP Settings UI (HtmlPlay, #14345)", () => {
  it.effect(
    "drives 1-click Antigravity CLI install, tier/quota display, Plan mode toggle, MCP catalog add, custom server add, and per-repo toggle with USD-only copy",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevDesktopPost = win["__oaDesktopPostMessage"]

        const ideCalls: Array<{ method: string; params?: Record<string, unknown> }> = []
        const ideListeners = new Set<(event: unknown) => void>()

        let agyPrefs = {
          selectedModel: "google/gemini-4-neon",
          antigravityDelegateEnabled: false,
          antigravityDelegateBinaryPath: "",
          antigravityDelegateAuthMode: "oauth_personal",
          antigravityDelegateProfileMode: "shared",
          antigravityDelegateModel: "gemini-4-neon",
          antigravityDelegateEffort: "high",
          antigravityDelegateExecutionMode: "auto",
          antigravityDelegateEnableSandbox: true,
          antigravityDelegateGcpProject: "",
          antigravityDelegateGcpLocation: "global",
          antigravityDelegateShareMcpServers: true,
          antigravityDelegateWorktreeByDefault: false,
          antigravityDelegateAutoResumeAfterUsageLimit: false,
          antigravityDelegateDisableTelemetry: true
        }

        let agyStatus: Record<string, unknown> = {
          enabled: false,
          installed: false,
          configured: true,
          ready: false,
          binaryPath: null,
          binarySource: null,
          detectedVersion: null,
          latestAvailableVersion: "1.5.23",
          minVersionMet: false,
          authMode: "oauth_personal",
          profileMode: "shared",
          hasApiKey: false,
          tierName: null,
          tierId: null,
          tierUpgradeUri: null,
          quotaBuckets: [],
          availableModels: [{ id: "gemini-4-neon", label: "Gemini 4 Neon" }],
          availableModes: ["default", "accept-edits", "auto", "plan"],
          activeRuns: 0,
          installInProgress: false,
          loginInProgress: false,
          awaitingAuthCodePaste: false,
          error: null,
          checkedAtMs: 1_700_000_000_000
        }

        const servers: Array<Record<string, unknown>> = []
        const excludedIds = new Set<string>()
        let mcpRev = 1

        const buildMcpState = () => ({
          repoRoot: "/Users/alice/work/openagents",
          servers: [...servers],
          excludedServerIds: [...excludedIds],
          catalog: [
            {
              catalogId: "github",
              name: "github",
              displayName: "GitHub",
              description: "Pull requests & issues",
              transport: "http",
              supportsOAuth: true
            },
            {
              catalogId: "linear",
              name: "linear",
              displayName: "Linear",
              description: "Issues & cycles",
              transport: "http",
              supportsOAuth: true
            }
          ],
          revision: mcpRev,
          gatewayEndpoint: "http://127.0.0.1:51234/mcp/gateway"
        })

        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string, params?: Record<string, unknown>) => {
            ideCalls.push({ method, ...(params ? { params } : {}) })
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                cwd: "/Users/alice/work/openagents",
                prefs: agyPrefs,
                antigravityDelegateStatus: agyStatus,
                mcpState: buildMcpState(),
                models: [
                  {
                    id: "google/gemini-4-neon",
                    name: "Gemini 4 Neon",
                    contextLimit: 1_000_000,
                    outputLimit: 65_536
                  }
                ]
              }
            }
            if (method === "delegateAntigravityInstallCli") {
              agyStatus = {
                ...agyStatus,
                installed: true,
                minVersionMet: true,
                binaryPath: "/Users/alice/.openagents/runtimes/antigravity/current/antigravity",
                binarySource: "managed",
                detectedVersion: "1.5.23",
                tierName: "Google AI Ultra",
                quotaBuckets: [
                  {
                    modelGroup: "Gemini 4",
                    bucketName: "5h",
                    window: "5h",
                    usedPercent: 18,
                    remainingFraction: 0.82,
                    resetsAtMs: null,
                    disabled: false
                  }
                ],
                ready: agyPrefs.antigravityDelegateEnabled
              }
              return { ok: true, antigravityDelegateStatus: agyStatus, prefs: agyPrefs }
            }
            if (method === "delegateAntigravitySetConfig") {
              if (typeof params?.["enabled"] === "boolean") {
                agyPrefs = { ...agyPrefs, antigravityDelegateEnabled: params["enabled"] }
                agyStatus = {
                  ...agyStatus,
                  enabled: params["enabled"],
                  ready: Boolean(agyStatus["installed"]) && params["enabled"]
                }
              }
              if (typeof params?.["executionMode"] === "string") {
                agyPrefs = {
                  ...agyPrefs,
                  antigravityDelegateExecutionMode: params["executionMode"]
                }
              }
              return { ok: true, antigravityDelegateStatus: agyStatus, prefs: agyPrefs }
            }
            if (method === "mcpAddFromCatalog") {
              servers.push({
                id: "mcp_gh_1",
                name: "github",
                displayName: "GitHub",
                transport: "http",
                command: null,
                url: "https://api.githubcopilot.com/mcp/",
                enabled: true,
                catalogId: "github",
                hasAccessToken: false,
                oauth: { scopes: ["repo"] }
              })
              mcpRev += 1
              return { ok: true, mcpState: buildMcpState() }
            }
            if (method === "mcpSetRepoEnabled") {
              const sid = String(params?.["serverId"] ?? "")
              if (params?.["enabled"] === false) excludedIds.add(sid)
              else excludedIds.delete(sid)
              mcpRev += 1
              return { ok: true, mcpState: buildMcpState() }
            }
            if (method === "mcpUpsertServer") {
              servers.push({
                id: "mcp_custom_1",
                name: String(params?.["name"] ?? "docs"),
                displayName: String(params?.["name"] ?? "docs"),
                transport: String(params?.["transport"] ?? "http"),
                command: null,
                url: String(params?.["url"] ?? ""),
                enabled: true,
                catalogId: null,
                hasAccessToken: false
              })
              mcpRev += 1
              return { ok: true, mcpState: buildMcpState() }
            }
            return { ok: true }
          },
          onIdeEvent: (listener: (event: unknown) => void) => {
            ideListeners.add(listener)
            return () => ideListeners.delete(listener)
          }
        }

        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          const rec = payload as Record<string, unknown>
          if (String(rec["method"] ?? "") === "getAuth") {
            dispatchAppWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_agy",
              email: "alice@openagents.com",
              label: "Alice"
            })
          }
        }

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            yield* TestHost.settle
            yield* TestClock.adjust("20 millis")
            yield* TestHost.settle

            // Open Settings pane
            yield* play.click(Locator.testId("app-model-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("model-picker-manage-btn"))
            yield* TestHost.settle

            yield* play.expect(Locator.testId("app-settings-antigravity")).toExist()
            yield* play.expect(Locator.testId("app-settings-mcp")).toExist()
            yield* play
              .expect(Locator.testId("app-antigravity-status-badge"))
              .toHaveAttribute("aria-label", "Not installed")
            // Folds start closed: only the one row per provider shows.
            yield* play.expect(Locator.testId("app-antigravity-mode-plan")).toBeAbsent()
            yield* play.expect(Locator.testId("app-mcp-custom-add-btn")).toBeAbsent()

            // 1. Install Antigravity CLI -> Enable -> Switch execution mode to Plan
            yield* play.click(Locator.testId("app-antigravity-install-btn"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-antigravity-enable-switch"))
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("app-antigravity-status-badge"))
              .toHaveAttribute("aria-label", "Ready")
            yield* play
              .expect(Locator.testId("app-antigravity-tier-badge"))
              .toHaveText("Google AI Ultra")
            yield* play.click(
              Locator.inside(
                Locator.testId("advanced-provider-antigravity"),
                Locator.className("oa-advanced-trigger")
              )
            )
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("app-antigravity-quota-list"))
              .toHaveText(/18% used/)

            yield* play.click(Locator.testId("app-antigravity-mode-plan"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "delegateAntigravitySetConfig" &&
                  c.params?.["executionMode"] === "plan"
              )
            )

            // 2. Add GitHub MCP from recommended catalog & toggle per-repository Switch
            yield* play.expect(Locator.testId("app-mcp-count-badge")).toHaveText("0 servers")
            yield* play.click(Locator.testId("app-mcp-setup-btn"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-mcp-catalog-add-github"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-mcp-count-badge")).toHaveText("1 server")
            yield* play.expect(Locator.testId("app-mcp-oauth-btn-github")).toExist()

            yield* play.click(Locator.testId("app-mcp-repo-switch-github"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "mcpSetRepoEnabled" &&
                  c.params?.["serverId"] === "mcp_gh_1" &&
                  c.params?.["enabled"] === false
              )
            )

            // 3. Add custom HTTP MCP server
            yield* play.type(Locator.testId("app-mcp-custom-name-input"), "internal-docs")
            yield* play.type(
              Locator.testId("app-mcp-custom-target-input"),
              "https://mcp.example.com/mcp"
            )
            yield* play.click(Locator.testId("app-mcp-custom-add-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-mcp-count-badge")).toHaveText("2 servers")

            // Strict USD-only v1.0 & zero competitor branding checks
            for (const banned of ["sats", "Bitcoin", "Lightning", "Wallet"]) {
              yield* play.expect(Locator.text(banned)).toBeAbsent()
            }
          }).pipe(Effect.provide(makeAppPlayLayer()))
        } finally {
          if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
          else win["__oaIdeBridge"] = prevIdeBridge
          if (prevDesktopPost === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevDesktopPost
        }
      })
  )
})
