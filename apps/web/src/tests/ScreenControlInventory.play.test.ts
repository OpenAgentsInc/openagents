// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { App } from "../client/App.ts"
import { CommandPalette } from "../client/components/CommandPalette.ts"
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
  it("parses all 13 screen inventory files with non-empty entries and ignores Findings sections", () => {
    const names = [
      "header",
      "sidebar",
      "chat",
      "project",
      "projects-list",
      "docs",
      "settings",
      "credits",
      "profile",
      "command-palette",
      "model-picker",
      "home",
      "login"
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

  it.effect("matches inventory on screen: chat (empty)", () =>
    verifyMountedScreenInventory({
      screen: "chat-empty",
      inventories: ["sidebar", "header", "chat"],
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
      inventories: ["sidebar", "header", "chat"],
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

  it.effect("matches inventory on screen: project (right pane open — Context & Scheduled tabs)", () =>
    Effect.gen(function* () {
      yield* verifyMountedScreenInventory({
        screen: "project-context",
        inventories: ["sidebar", "header", "project"],
        activeSections: ["Project page", "Right pane open", "Context tab"],
        mount: () =>
          mountHydratedApp(
            AppRoute.ProjectWorkspace({ params: { id: SCREEN_TEST_PROJECT.id } })
          )
      })

      yield* verifyMountedScreenInventory({
        screen: "project-scheduled",
        inventories: ["sidebar", "header", "project"],
        activeSections: ["Project page", "Right pane open", "Scheduled tab"],
        mount: () =>
          Effect.gen(function* () {
            const root = yield* mountHydratedApp(
              AppRoute.ProjectWorkspace({ params: { id: SCREEN_TEST_PROJECT.id } })
            )
            Locator.fire(root.get(Locator.testId("project-tab-scheduled")), "click")
            yield* TestHost.settle
            return root
          })
      })
    }).pipe(
      Effect.provide(
        makeScreenTestLayer({ url: `/projects/${SCREEN_TEST_PROJECT.id}` })
      )
    )
  )

  it.effect("matches inventory on screen: projects-list", () =>
    verifyMountedScreenInventory({
      screen: "projects-list",
      inventories: ["sidebar", "header", "projects-list"],
      mount: () => mountHydratedApp(AppRoute.Projects())
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/projects" })))
  )

  it.effect("matches inventory on screen: docs", () =>
    verifyMountedScreenInventory({
      screen: "docs",
      inventories: ["sidebar", "header", "docs"],
      mount: () =>
        mountHydratedApp(AppRoute.TeamDocs({ params: { teamId: "team_northstar" } }))
    }).pipe(
      Effect.provide(makeScreenTestLayer({ url: "/teams/team_northstar/docs" }))
    )
  )

  it.effect("matches inventory on screen: settings", () =>
    verifyMountedScreenInventory({
      screen: "settings",
      inventories: ["sidebar", "header", "settings"],
      mount: () => mountHydratedApp(AppRoute.Settings())
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/settings" })))
  )

  it.effect("matches inventory on screen: credits", () =>
    verifyMountedScreenInventory({
      screen: "credits",
      inventories: ["sidebar", "header", "credits"],
      mount: () => mountHydratedApp(AppRoute.SettingsUsage())
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/settings/usage" })))
  )

  it.effect("matches inventory on screen: command-palette", () =>
    verifyMountedScreenInventory({
      screen: "command-palette",
      inventories: ["command-palette"],
      mount: () =>
        TestHost.mount(CommandPalette, {
          open: true,
          theme: "dark",
          sidebarOpen: true,
          executionMode: "auto",
          activityLogMode: "show_all",
          isDesktop: false,
          canPickLocalFolder: false
        })
    }).pipe(Effect.provide(makeScreenTestLayer({ url: "/chat" })))
  )

  it.effect("matches inventory on opened profile menu and model picker popovers", () =>
    Effect.gen(function* () {
      yield* verifyMountedScreenInventory({
        screen: "profile-menu",
        inventories: ["sidebar", "header", "chat", "profile"],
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
            yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
            return play.root
          })
      })

      yield* verifyMountedScreenInventory({
        screen: "model-picker",
        inventories: ["model-picker"],
        withinSubtreeTestId: "oa-model-picker-popover",
        mount: () =>
          Effect.gen(function* () {
            const root = yield* mountHydratedApp(
              AppRoute.Conversation({ params: { id: SCREEN_TEST_CONVERSATIONS[1]!.id } })
            )
            Locator.fire(root.get(Locator.testId("oa-model-picker-trigger")), "click")
            yield* TestHost.settle
            return root
          })
      })
    }).pipe(
      Effect.provide(
        makeScreenTestLayer({ url: `/chat/${SCREEN_TEST_CONVERSATIONS[1]!.id}` })
      )
    )
  )
})
