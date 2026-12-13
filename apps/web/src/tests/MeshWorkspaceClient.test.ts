// @vitest-environment happy-dom
import { HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema, Stream } from "effect"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { setDevWalletUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import {
  dispatchAppRpc,
  dispatchAppWorkerEvent,
  resetAppNativeBridgeForTests
} from "../client/app/bridge.ts"
import {
  ApplyAppUpdate,
  AppMsg,
  CheckAppUpdate,
  HydrateAppConvex,
  InterruptAppTurn,
  LoadAppConversation,
  OpenAgentsApp,
  PickAppCwd,
  ProcessAppImages,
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
import { MeshPage } from "../client/pages/MeshPage.ts"
import {
  buildPlaygroundDeepLink,
  isMeshPlaygroundAlias,
  isMeshRoute,
  meshRequestSchemaJsonEffect,
  meshRouteForTab,
  meshTabFromRoute,
  normalizeMeshTab,
  shouldUseNativeCloudApi,
  streamPlaygroundCompletion
} from "../client/slices/MeshSlice.ts"
import { MeshWorkspaceView } from "@openagentsinc/ui/desktop-kit"
import { Html } from "effect/ui/html"
import { UiSchema } from "effect/ui"
import { makeScreenTestLayer } from "./helpers/screenTestLayer.ts"

const makeOpenAgentsAppTestLayer = () =>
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
          result: {
            accountId,
            conversationId: "",
            conversations: [],
            messages: []
          }
        })
      )
    ),
    LoadAppConversation.toLayer(({ accountId, conversationId, gen }) =>
      Effect.succeed(
        AppMsg.ConversationLoaded({
          result: {
            accountId,
            conversationId,
            gen,
            ok: true,
            messages: []
          }
        })
      )
    ),
    SetAppConversation.toLayer(() => Effect.void),
    SaveAppUserMessage.toLayer(() => Effect.void),
    SaveAppAssistantTurn.toLayer(() => Effect.void),
    SubmitAppPrompt.toLayer(() => Effect.succeed(AppMsg.SubmitAck({ accepted: true }))),
    InterruptAppTurn.toLayer(() => Effect.void),
    PickAppCwd.toLayer(() => Effect.void),
    ProcessAppImages.layer,
    SetAppCwd.toLayer(() => Effect.void),
    CheckAppUpdate.toLayer(() => Effect.void),
    ApplyAppUpdate.toLayer(() => Effect.void),
    ScheduleAppStreamFlush.layer,
    ScheduleAppFadeSettle.layer
  )

const FORBIDDEN_V1_CRYPTO_RE = /\b(sats?|bitcoin|btc|lightning|wallet)\b/i

describe("MeshWorkspaceClient: routes, tab gating, and MeshPage rendering (#14628)", () => {
  it("prints and identifies /mesh, /mesh/:tab, and /earn routes cleanly", () => {
    const root = AppRoute.Mesh()
    const earn = AppRoute.Earn()
    const forge = AppRoute.MeshTab({ params: { tab: "forge" } })
    assert.strictEqual(AppRoute.print(root), "/mesh")
    assert.strictEqual(AppRoute.print(earn), "/earn")
    assert.strictEqual(AppRoute.print(forge), "/mesh/forge")
    assert.isTrue(isMeshRoute(root))
    assert.isTrue(isMeshRoute(earn))
    assert.isTrue(isMeshRoute(forge))
    assert.strictEqual(meshTabFromRoute(earn, false).tab, "earn")
    assert.isFalse(isMeshRoute(AppRoute.ChatIndex()))
    assert.strictEqual(AppRoute.print(meshRouteForTab("earn")), "/mesh")
    assert.strictEqual(AppRoute.print(meshRouteForTab("credits")), "/mesh/credits")
  })

  it("redirects /mesh/wallet to credits when dev wallet flag is disabled, and allows it when enabled", () => {
    const disabled = normalizeMeshTab("wallet", false)
    assert.strictEqual(disabled.tab, "credits")
    assert.isTrue(disabled.redirectedFromWallet)

    const enabled = normalizeMeshTab("wallet", true)
    assert.strictEqual(enabled.tab, "wallet")
    assert.isFalse(enabled.redirectedFromWallet)

    const fromRoute = meshTabFromRoute(AppRoute.MeshTab({ params: { tab: "wallet" } }), false)
    assert.strictEqual(fromRoute.tab, "credits")
    assert.isTrue(fromRoute.redirectedFromWallet)
  })

  it.live("renders unauthenticated /mesh via SwarmShowcasePage with Log in CTA and zero crypto strings (SWUI-05)", () =>
    Effect.gen(function* () {
      setDevWalletUiForTests(false)
      try {
        const rendered = yield* HtmlServer.renderToHtml(MeshPage, {
          routeTab: "earn",
          authenticated: false,
          authChecked: true,
          isDesktop: false
        })
        assert.include(rendered.html, "swarm-showcase-page")
        assert.include(rendered.html, "landing-login")
        assert.include(rendered.html, "Log in")
        assert.isFalse(FORBIDDEN_V1_CRYPTO_RE.test(rendered.html))
      } finally {
        setDevWalletUiForTests(null)
      }
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/mesh", signedIn: false })))
  )

  it("builds canonical /playground redirects preserving ?model= and ?tier= for /mesh/playground and Forge checkpoints (SWUI-05)", () => {
    assert.isTrue(isMeshPlaygroundAlias("playground"))
    assert.isTrue(isMeshPlaygroundAlias("Playground"))
    assert.isFalse(isMeshPlaygroundAlias("earn"))
    assert.strictEqual(
      buildPlaygroundDeepLink({ currentSearch: "?model=psionic-qwen4&tier=tee&extra=ignored" }),
      "/playground?model=psionic-qwen4&tier=tee"
    )
    assert.strictEqual(
      buildPlaygroundDeepLink({ model: "ckpt:forge_abc123" }),
      "/playground?model=ckpt%3Aforge_abc123"
    )
  })

  it.live("renders authenticated /mesh/network PirateFace lens (zero 'No desktops' dead end) and completed Forge Test + Publish actions (SWUI-05)", () =>
    Effect.gen(function* () {
      setDevWalletUiForTests(false)
      try {
        const netRendered = yield* HtmlServer.renderToHtml(MeshPage, {
          routeTab: "network",
          authenticated: true,
          authChecked: true,
          isDesktop: false,
          initialNetworkSubView: "swarm"
        })
        assert.notInclude(netRendered.html, "No desktops")
        assert.include(netRendered.html, "swarm-readonly-pyramid")
        assert.include(netRendered.html, "swarm-readonly-search-sheet")
        assert.isFalse(FORBIDDEN_V1_CRYPTO_RE.test(netRendered.html))

        const ForgeMsg = UiSchema.TaggedEnum({ Noop: {} })
        const ForgeDoneHarness = Html.component({
          name: "ForgeDoneHarness",
          props: Schema.Struct({}),
          model: Schema.Struct({}),
          message: ForgeMsg
        }).make({
          init: () => ({}),
          update: { Noop: ($) => $.model },
          view: (h) =>
            MeshWorkspaceView(h, {
              authenticated: true,
              tab: "forge",
              onlineNodes: 4,
              balanceCents: 1500,
              earning: true,
              forge: {
                filter: "all",
                jobs: [
                  {
                    id: "forge_done_01",
                    name: "qwen4-v15-coder",
                    baseModel: "confidential/psionic-qwen4",
                    mode: "Surgical LoRA",
                    status: "done",
                    tokens: "120k",
                    epochs: 3,
                    created: "2m",
                    manifest: "qwen4-v15-coder.surgery.json"
                  }
                ],
                selectedJobId: "forge_done_01",
                newJobOpen: false,
                newJobName: "",
                newJobMode: "Surgical LoRA"
              },
              forgeActions: {
                testJobHref: (id) => buildPlaygroundDeepLink({ model: `ckpt:${id}` }),
                onPublishJob: () => ForgeMsg.Noop(),
                publishedByJobId: {
                  forge_done_01: {
                    btmh: "urn:btmh:1220" + "a".repeat(64),
                    magnet: "magnet:?xt=urn:btmh:1220" + "a".repeat(64),
                    manifestKind: "psionic-tensor-manifest-v1",
                    psigSha256: "b".repeat(64),
                    royaltyMaxPct: 25
                  }
                }
              }
            })
        })
        const forgeRendered = yield* HtmlServer.renderToHtml(ForgeDoneHarness, {})
        assert.include(forgeRendered.html, "mesh-forge-test")
        assert.include(forgeRendered.html, "/playground?model=ckpt%3Aforge_done_01")
        assert.include(forgeRendered.html, "mesh-forge-publish")
        assert.include(forgeRendered.html, "mesh-forge-published-receipt")
        assert.include(forgeRendered.html, "psionic-tensor-manifest-v1")
        assert.isFalse(FORBIDDEN_V1_CRYPTO_RE.test(forgeRendered.html))
      } finally {
        setDevWalletUiForTests(null)
      }
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/mesh/network", signedIn: true })))
  )

  it.live("hides Wallet tab in v1.0 default mode and mounts MeshWalletView when OA_DEV_WALLET is enabled", () =>
    Effect.gen(function* () {
      // 1. Default v1.0 mode: /mesh/wallet falls back to Credits with zero wallet strings
      setDevWalletUiForTests(false)
      try {
        const defaultRendered = yield* HtmlServer.renderToHtml(MeshPage, {
          routeTab: "wallet",
          authenticated: true,
          authChecked: true,
          isDesktop: false
        })
        assert.include(defaultRendered.html, "mesh-tab-credits")
        assert.notInclude(defaultRendered.html, "mesh-wallet-view")
        assert.isFalse(FORBIDDEN_V1_CRYPTO_RE.test(defaultRendered.html))

        const rootDefault = yield* TestHost.mount(MeshPage, {
          routeTab: "wallet",
          authenticated: true,
          authChecked: true,
          isDesktop: false
        })
        yield* TestHost.settle
        assert.strictEqual(rootDefault.model()?.tab, "credits")
      } finally {
        setDevWalletUiForTests(null)
      }

      // 2. Dev wallet opt-in mode: /mesh/wallet renders MeshWalletView
      setDevWalletUiForTests(true)
      try {
        const devRendered = yield* HtmlServer.renderToHtml(MeshPage, {
          routeTab: "wallet",
          authenticated: true,
          authChecked: true,
          isDesktop: false
        })
        assert.include(devRendered.html, "mesh-wallet-view")
        assert.include(devRendered.html, "Wallet")
      } finally {
        setDevWalletUiForTests(null)
      }
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/mesh/wallet", signedIn: true })))
  )

  it.live("routes MeshSlice JSON & Playground requests via native cloudApi bridge on Desktop/Mobile with error fidelity", () =>
    Effect.gen(function* () {
      resetAppNativeBridgeForTests()
      const win = window as unknown as Record<string, unknown>
      const prevPost = win["__oaDesktopPostMessage"]
      const prevIde = win["__oaIdeBridge"]
      const seenRpcs: Array<Record<string, unknown>> = []

      win["__oaIdeBridge"] = {
        platform: "electron",
        invokeIde: async () => ({ ok: true })
      }
      win["__oaDesktopPostMessage"] = (raw: unknown) => {
        const rec = raw as Record<string, unknown>
        if (rec["method"] !== "cloudApi") return
        seenRpcs.push(rec)
        const id = String(rec["id"] ?? "")
        const reqPath = String(rec["path"] ?? "")
        queueMicrotask(() => {
          if (reqPath === "/api/mesh/overview") {
            dispatchAppRpc(id, { ok: true, status: 200, data: { onlineNodes: 7 } })
          } else if (reqPath === "/api/mesh/unauthorized") {
            dispatchAppRpc(id, {
              ok: false,
              status: 401,
              error: "Session expired.",
              data: { code: "session_expired" }
            })
          } else if (reqPath === "/api/mesh/server-boom") {
            dispatchAppRpc(id, { ok: false, status: 503, error: "Upstream unavailable" })
          } else if (reqPath === "/api/v1/chat/completions") {
            const payload = rec["payload"] as Record<string, unknown>
            assert.strictEqual(payload["stream"], false)
            dispatchAppRpc(id, {
              ok: true,
              status: 200,
              data: {
                model: "openagents",
                choices: [{ message: { content: "Hello from native Mesh Playground" } }],
                usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }
              }
            })
          }
        })
      }

      try {
        assert.isTrue(shouldUseNativeCloudApi())

        const okRes = yield* meshRequestSchemaJsonEffect(
          "GET",
          "/api/mesh/overview",
          Schema.Struct({ onlineNodes: Schema.Number }),
          { errorFallback: "Overview failed" }
        )
        assert.strictEqual(okRes.onlineNodes, 7)

        const unauthExit = yield* Effect.exit(
          meshRequestSchemaJsonEffect("GET", "/api/mesh/unauthorized", Schema.Unknown, {
            errorFallback: "Auth failed"
          })
        )
        assert.strictEqual(unauthExit._tag, "Failure")
        if (unauthExit._tag === "Failure") {
          const err = unauthExit.cause.reasons[0]
          assert.isDefined(err)
          if (err && err._tag === "Fail") {
            assert.strictEqual(err.error.status, 401)
            assert.isTrue(err.error.isUnauthorized)
            assert.strictEqual(err.error.code, "session_expired")
          }
        }

        const serverExit = yield* Effect.exit(
          meshRequestSchemaJsonEffect("GET", "/api/mesh/server-boom", Schema.Unknown, {
            errorFallback: "Server failed"
          })
        )
        assert.strictEqual(serverExit._tag, "Failure")
        if (serverExit._tag === "Failure") {
          const err = serverExit.cause.reasons[0]
          if (err && err._tag === "Fail") {
            assert.strictEqual(err.error.status, 503)
            assert.isTrue(err.error.isServerError)
          }
        }

        const events = yield* Stream.runCollect(
          streamPlaygroundCompletion({
            model: "openagents",
            tier: "private",
            temperature: 0.4,
            maxTokens: 256,
            prompt: "Ping"
          })
        )
        const list = [...events]
        assert.strictEqual(list.length, 2)
        assert.strictEqual(list[0]?._tag, "Delta")
        if (list[0]?._tag === "Delta") {
          assert.strictEqual(list[0].text, "Hello from native Mesh Playground")
        }
        assert.strictEqual(list[1]?._tag, "Done")
        assert.strictEqual(seenRpcs.length, 4)
      } finally {
        if (prevPost === undefined) delete win["__oaDesktopPostMessage"]
        else win["__oaDesktopPostMessage"] = prevPost
        if (prevIde === undefined) delete win["__oaIdeBridge"]
        else win["__oaIdeBridge"] = prevIde
        resetAppNativeBridgeForTests()
      }
    })
  )

  it.live("mounts embedded Mesh workspace inside OpenAgentsApp and switches tabs without Router.push", () =>
    Effect.gen(function* () {
      resetAppNativeBridgeForTests()
      const win = window as unknown as Record<string, unknown>
      const prevPost = win["__oaDesktopPostMessage"]
      const prevIde = win["__oaIdeBridge"]
      const cloudPaths: Array<string> = []

      win["__oaIdeBridge"] = {
        platform: "electron",
        invokeIde: async () => ({ ok: true })
      }
      win["__oaDesktopPostMessage"] = (raw: unknown) => {
        const rec = raw as Record<string, unknown>
        const method = String(rec["method"] ?? "")
        if (method === "getAuth") {
          queueMicrotask(() => {
            dispatchAppWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "acct_mesh_desktop",
              email: "desktop@openagents.com",
              label: "Desktop User"
            })
          })
          return
        }
        if (method === "cloudApi") {
          const id = String(rec["id"] ?? "")
          const reqPath = String(rec["path"] ?? "")
          cloudPaths.push(reqPath)
          queueMicrotask(() => {
            if (reqPath === "/api/mesh/overview") {
              dispatchAppRpc(id, {
                ok: true,
                status: 200,
                data: {
                  onlineNodes: 4,
                  seededModels: 2,
                  supportedModels: [
                    {
                      id: "openagents",
                      label: "OpenAgents Cloud",
                      minTier: "auto",
                      contextWindow: 131072
                    }
                  ],
                  account: { earning: true, balanceCents: 1250 }
                }
              })
            } else if (reqPath === "/api/credits/status") {
              dispatchAppRpc(id, {
                ok: true,
                status: 200,
                data: { balanceUsdMicros: 12_500_000 }
              })
            } else if (reqPath.startsWith("/api/v1/credits/ledger")) {
              dispatchAppRpc(id, {
                ok: true,
                status: 200,
                data: { balanceUsdMicros: 12_500_000, entries: [] }
              })
            } else if (reqPath === "/api/mesh/api-keys") {
              dispatchAppRpc(id, { ok: true, status: 200, data: { keys: [] } })
            } else {
              dispatchAppRpc(id, { ok: false, status: 404, error: "Not found" })
            }
          })
        }
      }

      try {
        const play = yield* HtmlPlay.make(OpenAgentsApp, {})
        yield* TestHost.settle

        yield* play.expect(Locator.testId("app-sidebar-mesh")).toExist()
        yield* play.click(Locator.testId("app-sidebar-mesh"))
        yield* TestHost.settle

        yield* play.expect(Locator.testId("app-mesh-shell")).toExist()
        yield* play.expect(Locator.testId("app-header-title")).toHaveText("Mesh")
        yield* play.expect(Locator.testId("mesh-workspace")).toExist()
        yield* play.expect(Locator.testId("mesh-back-chat")).toBeAbsent()

        // Switch to API tab inside embedded OpenAgentsApp without URL router mutation
        yield* play.click(Locator.testId("mesh-workspace-nav-api"))
        yield* TestHost.settle

        yield* play.expect(Locator.testId("mesh-tab-api")).toExist()
        assert.isTrue(cloudPaths.includes("/api/mesh/overview"))
        assert.isTrue(cloudPaths.includes("/api/mesh/api-keys"))
      } finally {
        if (prevPost === undefined) delete win["__oaDesktopPostMessage"]
        else win["__oaDesktopPostMessage"] = prevPost
        if (prevIde === undefined) delete win["__oaIdeBridge"]
        else win["__oaIdeBridge"] = prevIde
        resetAppNativeBridgeForTests()
      }
    }).pipe(Effect.provide(makeOpenAgentsAppTestLayer()))
  )
})
