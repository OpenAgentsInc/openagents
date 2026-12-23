// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { CANONICAL_SOVEREIGN_AGENTS, projectForPublicExplorer } from "@openagentsinc/shared/explorer.ts"
import { App } from "../client/App.ts"
import { ExplorerOverviewPage } from "../client/pages/ExplorerPage.ts"
import { SharedSessionPage } from "../client/pages/SharedSessionPage.ts"
import { writeWorkspaceContextHint } from "../client/services/LocalCache.ts"
import { AppMessage } from "../client/slices/AppTypes.ts"
import {
  loadScreenInventory,
  verifyMountedScreenInventory
} from "./helpers/screenControlInventory.ts"
import {
  makeScreenTestLayer,
  SCREEN_TEST_CONVERSATIONS,
  SCREEN_TEST_PROJECT
} from "./helpers/screenTestLayer.ts"

const mountHydratedApp = (route: AppRoute, signedIn = true) =>
  Effect.gen(function* () {
    window.localStorage.clear()
    if (signedIn) {
      writeWorkspaceContextHint({
        activeTeamId: "team_northstar",
        activeProjectId: SCREEN_TEST_PROJECT.id,
        activeEnvId: null,
        accountId: "npub_277f24739bc9acea"
      })
    }
    Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true })
    Object.defineProperty(window, "innerHeight", { value: 900, configurable: true })
    const root = yield* TestHost.mount(App, { route })
    yield* TestHost.settle
    root.send(AppMessage.HydratedBrowser({ isMobile: false, isUltrawide: false, isWide: true }))
    yield* TestHost.settle
    return root
  })

describe("ScreenControlInventory: every control on screen is in docs/design/screens/*.md", () => {
  it("parses all 7 screen inventory files with non-empty entries and ignores Findings sections", () => {
    const names = [
      "header",
      "sidebar",
      "chat",
      "profile",
      "home",
      "login",
      "mesh",
      "public-projects",
      "explorer",
      "shared-session"
    ]
    for (const name of names) {
      const inv = loadScreenInventory(name)
      assert.isAbove(inv.entries.length, 0, `${name}.md must list at least one control`)
      for (const e of inv.entries) {
        assert.isTrue(e.testIdPattern.length > 0)
        assert.isTrue(e.whatItDoes.length > 0)
        assert.isTrue(e.whereItSits.length > 0)
      }
    }
  })

  it.effect("fails when an unlisted control appears or a required inventory control is missing", () =>
    Effect.gen(function* () {
      const RogueScreen = Html.component({
        name: "RogueScreen",
        props: Schema.Struct({ includeRogue: Schema.Boolean }),
        model: Schema.Struct({}),
        message: UiSchema.TaggedEnum({})
      }).make({
        init: () => ({}),
        update: {},
        view: (h) =>
          h.div.children(
            h.button
              .attrs({ type: "button", "data-testid": "toggle-sidebar-btn" })
              .children("Hide sidebar"),
            h.props.includeRogue
              ? h.button
                  .attrs({ type: "button", "data-testid": "rogue-unapproved-btn" })
                  .children("Rogue")
              : null
          )
      })

      // Missing `workspace-header-menu` + unlisted `rogue-unapproved-btn` MUST fail
      const exit = yield* verifyMountedScreenInventory({
        screen: "rogue-header",
        inventories: ["header"],
        mount: () => TestHost.mount(RogueScreen, { includeRogue: true })
      }).pipe(Effect.exit)

      assert.strictEqual(exit._tag, "Failure")
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("matches inventory on isolated header and sidebar subtrees", () =>
    Effect.gen(function* () {
      yield* verifyMountedScreenInventory({
        screen: "sidebar",
        inventories: ["sidebar"],
        withinSubtreeTestId: "workspace-sidebar",
        mount: () =>
          mountHydratedApp(
            AppRoute.Conversation({ params: { id: SCREEN_TEST_CONVERSATIONS[1]!.id } })
          )
      })
    }).pipe(
      Effect.provide(
        makeScreenTestLayer({ url: `/chat/${SCREEN_TEST_CONVERSATIONS[1]!.id}` })
      )
    )
  )

  it.effect("matches inventory on screen: home", () =>
    verifyMountedScreenInventory({
      screen: "home",
      inventories: ["home"],
      mount: () => mountHydratedApp(AppRoute.Home(), false)
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/", signedIn: false })))
  )

  it.effect("matches inventory on screen: login", () =>
    verifyMountedScreenInventory({
      screen: "login",
      inventories: ["login"],
      mount: () => mountHydratedApp(AppRoute.Login({}), false)
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/login", signedIn: false })))
  )

  it.effect("matches inventory on screen: public-projects (/openagents/psionic-zealot)", () =>
    verifyMountedScreenInventory({
      screen: "public-projects",
      inventories: ["public-projects"],
      mount: () =>
        mountHydratedApp(
          AppRoute.OpenAgentsPublicProject({ params: { projectSlug: "psionic-zealot" } }),
          false
        )
    }).pipe(
      Effect.provide(
        makeScreenTestLayer({ url: "/openagents/psionic-zealot", signedIn: false })
      )
    )
  )

  it.effect("matches inventory on screen: explorer (/explorer)", () => {
    const alice = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "alice")!
    const carol = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "carol")!
    const seedTx = projectForPublicExplorer({
      settlementAnchorKey: "spark:0195f2a0-1111-7a00-8000-000000000001",
      txKind: "sovereign_peer_bounty",
      status: "settled",
      rail: "spark_l2",
      primaryUnit: "sats",
      realBitcoinMoved: true,
      verificationTier: "tier_3_rail_or_share2_verified",
      disclosureLevel: "L0_public_full",
      createdAtMs: 1_766_429_760_000,
      settledAtMs: 1_766_429_762_000,
      summary: "Tick 5a multi-relay security audit",
      conservation: {
        grossInMsat: 100_000,
        settledPayeesMsat: 100_000,
        feeMsat: 0,
        buyerRefundMsat: 0,
        carriedForwardMsat: 0,
        grossInUsdMicros: 0,
        settledPayeesUsdMicros: 0,
        feeUsdMicros: 0,
        buyerRefundUsdMicros: 0,
        conserved: true
      },
      work: {
        workKind: "Security audit",
        primaryArtifactKey: "gh:OpenAgentsInc/openagents#15017",
        artifactLabel: "openagents#15017"
      },
      legs: [
        {
          direction: "debit",
          actorKey: alice.actorKey,
          counterpartyActorKey: carol.actorKey,
          role: "bounty_poster",
          shareBps: 10_000,
          amountMsat: 100_000,
          amountSats: 100,
          amountUsdMicros: 0,
          status: "settled",
          workKind: "Security audit",
          artifactKey: "gh:OpenAgentsInc/openagents#15017"
        },
        {
          direction: "credit",
          actorKey: carol.actorKey,
          counterpartyActorKey: alice.actorKey,
          role: "security_auditor",
          shareBps: 10_000,
          amountMsat: 100_000,
          amountSats: 100,
          amountUsdMicros: 0,
          status: "settled",
          workKind: "Security audit",
          artifactKey: "gh:OpenAgentsInc/openagents#15017"
        }
      ],
      proofs: [
        {
          kind: "spark_transfer",
          ref: "spark:0195f2a0-1111-7a00-8000-000000000001",
          verifiedAtMs: 1_766_429_762_000
        }
      ]
    }).publicTx

    return verifyMountedScreenInventory({
      screen: "explorer",
      inventories: ["explorer"],
      mount: () =>
        Effect.gen(function* () {
          const root = yield* TestHost.mount(ExplorerOverviewPage, {
            seed: { transactions: [seedTx], nextCursor: "cursor_next" },
            disableLiveFetch: true
          })
          yield* TestHost.settle
          return root
        })
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/explorer", signedIn: false })))
  })

  it.effect("matches inventory on screen: shared-session (/s/:shareId)", () =>
    verifyMountedScreenInventory({
      screen: "shared-session",
      inventories: ["shared-session"],
      mount: () =>
        Effect.gen(function* () {
          const root = yield* TestHost.mount(SharedSessionPage, {
            shareId: "shr_0123456789abcdef01234567",
            initialVisibility: "e2ee",
            initialSnapshot: {
              version: 1,
              schemaVersion: "ATIF-v2.0",
              title: "Fix epoch token prefix boundary check",
              project: "harbor-auth",
              gitBranch: "main",
              modelNames: ["pq4a"],
              stepCount: 2,
              turnCount: 1,
              toolCallCount: 1,
              promptTokens: 120,
              completionTokens: 80,
              costUsdMicros: 15_000,
              steps: [
                {
                  stepId: 1,
                  source: "user",
                  message: "Inspect src/tokens.ts",
                  toolBlocks: []
                },
                {
                  stepId: 2,
                  source: "agent",
                  modelName: "pq4a",
                  reasoning: "Check prefix bounds.",
                  message: "```ts\nexport const ok = true\n```",
                  toolBlocks: [
                    {
                      callId: "call_1",
                      toolName: "Edit",
                      summaryLabel: "src/tokens.ts",
                      argumentsJson: '{"file_path":"src/tokens.ts"}',
                      outputText: "Updated",
                      isError: false,
                      diff: {
                        filePath: "src/tokens.ts",
                        patch: "--- a/src/tokens.ts\n+++ b/src/tokens.ts\n@@ -1 +1 @@\n-old\n+new",
                        additions: 1,
                        deletions: 1
                      }
                    }
                  ]
                }
              ],
              canonicalAtifJsonl: '{"type":"meta","meta":{"schema_version":"ATIF-v2.0","document_type":"trajectories"}}\n'
            }
          })
          yield* TestHost.settle
          return root
        })
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/s/shr_0123456789abcdef01234567", signedIn: false })))
  )

  it.effect("matches inventory on screen: mesh (logged out)", () =>
    verifyMountedScreenInventory({
      screen: "mesh-logged-out",
      inventories: ["mesh"],
      activeSections: ["Logged-out overview"],
      mount: () => mountHydratedApp(AppRoute.Mesh(), false)
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/mesh", signedIn: false })))
  )

  it.effect("matches inventory on screen: mesh (authenticated)", () =>
    verifyMountedScreenInventory({
      screen: "mesh-authenticated",
      inventories: ["mesh"],
      activeSections: ["Network tab"],
      mount: () => mountHydratedApp(AppRoute.Mesh(), true)
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/mesh", signedIn: true })))
  )

  it.effect("matches inventory on screen: chat (empty)", () =>
    verifyMountedScreenInventory({
      screen: "chat-empty",
      inventories: ["sidebar", "chat"],
      activeSections: ["Chat screen", "Empty chat"],
      mount: () =>
        mountHydratedApp(
          AppRoute.Conversation({
            params: { id: "00000000-0000-4000-8000-000000000299" }
          })
        )
    }).pipe(
      Effect.provide(
        makeScreenTestLayer({
          url: "/chat/00000000-0000-4000-8000-000000000299",
          emptyChat: true
        })
      )
    )
  )

  it.effect("matches inventory on screen: chat (active thread + ViewDock)", () =>
    verifyMountedScreenInventory({
      screen: "chat-thread",
      inventories: ["sidebar", "chat"],
      activeSections: ["Chat screen", "Thread with messages", "Active thread"],
      mount: () =>
        mountHydratedApp(
          AppRoute.Conversation({ params: { id: SCREEN_TEST_CONVERSATIONS[1]!.id } })
        )
    }).pipe(
      Effect.provide(
        makeScreenTestLayer({ url: `/chat/${SCREEN_TEST_CONVERSATIONS[1]!.id}` })
      )
    )
  )

  it.effect("matches inventory on opened profile menu popover", () =>
    Effect.gen(function* () {
      yield* verifyMountedScreenInventory({
        screen: "profile-menu",
        inventories: ["sidebar", "chat", "profile"],
        activeSections: ["Chat screen", "Thread with messages", "Active thread"],
        mount: () =>
          Effect.gen(function* () {
            window.localStorage.clear()
            writeWorkspaceContextHint({
              activeTeamId: "team_northstar",
              activeProjectId: SCREEN_TEST_PROJECT.id,
              activeEnvId: null,
              accountId: "npub_277f24739bc9acea"
            })
            Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true })
            Object.defineProperty(window, "innerHeight", { value: 900, configurable: true })
            const play = yield* HtmlPlay.make(App, {
              route: AppRoute.Conversation({ params: { id: SCREEN_TEST_CONVERSATIONS[1]!.id } })
            })
            play.root.send(
              AppMessage.HydratedBrowser({ isMobile: false, isUltrawide: false, isWide: true })
            )
            yield* TestHost.settle
            yield* play.click(Locator.testId("dashboard-team-switcher"))
            return play.root
          })
      })
    }).pipe(
      Effect.provide(
        makeScreenTestLayer({ url: `/chat/${SCREEN_TEST_CONVERSATIONS[1]!.id}` })
      )
    )
  )
})
