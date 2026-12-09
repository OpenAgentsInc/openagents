// @vitest-environment happy-dom
import { HtmlServer } from "effect/ui/html"
import { TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { setDevWalletUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { MeshPage } from "../client/pages/MeshPage.ts"
import {
  isMeshRoute,
  meshRouteForTab,
  meshTabFromRoute,
  normalizeMeshTab
} from "../client/slices/MeshSlice.ts"
import { makeScreenTestLayer } from "./helpers/screenTestLayer.ts"

const FORBIDDEN_V1_CRYPTO_RE = /\b(sats?|bitcoin|btc|lightning|wallet)\b/i

describe("MeshWorkspaceClient: routes, tab gating, and MeshPage rendering (#14628)", () => {
  it("prints and identifies /mesh and /mesh/:tab routes cleanly", () => {
    const root = AppRoute.Mesh()
    const forge = AppRoute.MeshTab({ params: { tab: "forge" } })
    assert.strictEqual(AppRoute.print(root), "/mesh")
    assert.strictEqual(AppRoute.print(forge), "/mesh/forge")
    assert.isTrue(isMeshRoute(root))
    assert.isTrue(isMeshRoute(forge))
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

  it.live("renders unauthenticated /mesh overview with Log in CTA and zero crypto strings", () =>
    Effect.gen(function* () {
      setDevWalletUiForTests(false)
      try {
        const rendered = yield* HtmlServer.renderToHtml(MeshPage, {
          routeTab: "earn",
          authenticated: false,
          authChecked: true,
          isDesktop: false
        })
        assert.include(rendered.html, "mesh-unauthenticated-overview")
        assert.include(rendered.html, "mesh-login-cta")
        assert.include(rendered.html, "/login?next=/mesh")
        assert.isFalse(FORBIDDEN_V1_CRYPTO_RE.test(rendered.html))
      } finally {
        setDevWalletUiForTests(null)
      }
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/mesh", signedIn: false })))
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
})
