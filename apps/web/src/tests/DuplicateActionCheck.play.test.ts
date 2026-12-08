// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { ShellHeader } from "@openagentsinc/ui/workbench"
import { App } from "../client/App.ts"
import { CommandPalette } from "../client/components/CommandPalette.ts"
import { writeWorkspaceContextHint } from "../client/services/LocalCache.ts"
import { AppMessage } from "../client/slices/AppTypes.ts"
import {
  assertNoDuplicateActions,
  collectScreenDuplicateActions,
  loadDuplicateActionAllowlist
} from "./helpers/duplicateActionCheck.ts"
import {
  makeScreenTestLayer,
  SCREEN_TEST_CONVERSATIONS,
  SCREEN_TEST_PROJECT
} from "./helpers/screenTestLayer.ts"

// ---------------------------------------------------------------------------
// 1. Regression harness reproducing commit c034065037 (2026-12-07)
//    where ShellHeader `panelToggle` ("Hide overview") and the right pane's
//    own header button ("Hide panel") both dispatched `ToggledProjectOverview`.
// ---------------------------------------------------------------------------

const LegacyPaneMsg = UiSchema.TaggedEnum({
  ClickedCloseOverview: {},
  SelectedTab: { tab: Schema.String }
})
const LegacyPaneEmit = UiSchema.TaggedEnum({
  RequestedCloseOverview: {}
})

const LegacyProjectPane = Html.component({
  name: "LegacyProjectPane",
  props: Schema.Struct({}),
  model: Schema.Struct({ tab: Schema.String }),
  message: LegacyPaneMsg,
  events: LegacyPaneEmit
}).make({
  init: () => ({ tab: "threads" }),
  update: {
    ClickedCloseOverview: ($) => $.emit(LegacyPaneEmit.RequestedCloseOverview()),
    SelectedTab: ($, { tab }) => $.evolve({ tab })
  },
  view: (h) =>
    h.aside.attrs({ "data-testid": "project-overview-pane" }).children(
      h.button
        .attrs({
          type: "button",
          "aria-label": "Hide panel",
          "data-testid": "project-pane-collapse-btn"
        })
        .on("click", LegacyPaneMsg.ClickedCloseOverview())
        .children("×")
    )
})

const LegacyScreenMsg = UiSchema.TaggedEnum({
  ToggledProjectOverview: {},
  ClosedProjectOverview: {},
  SelectedRow: { id: Schema.String }
})

const LegacyC034065037Screen = Html.component({
  name: "LegacyC034065037Screen",
  props: Schema.Struct({
    overviewOpen: Schema.Boolean,
    separateCloseMsg: Schema.optional(Schema.Boolean)
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: LegacyScreenMsg
}).make({
  init: ($) => ({ open: $.props.overviewOpen }),
  update: {
    ToggledProjectOverview: ($) => $.evolve({ open: !$.model.open }),
    ClosedProjectOverview: ($) => $.evolve({ open: false }),
    SelectedRow: ($) => $.model
  },
  view: (h, model) =>
    h.div.children(
      ShellHeader(h, {
        title: "Harbor",
        panelToggle: {
          open: model.open,
          onToggle: LegacyScreenMsg.ToggledProjectOverview(),
          label: "overview",
          testId: "toggle-project-overview-btn"
        }
      }),
      ...["thr_1", "thr_2", "thr_3"].map((id, idx) =>
        h.button
          .key(id)
          .attrs({ type: "button", "data-testid": `row-${id}` })
          .on("click", LegacyScreenMsg.SelectedRow({ id }))
          .children(`Thread ${idx + 1}`)
      ),
      model.open
        ? LegacyProjectPane(h, {
            key: "legacy-pane",
            props: {},
            onEmit: {
              RequestedCloseOverview: () =>
                h.props.separateCloseMsg
                  ? LegacyScreenMsg.ClosedProjectOverview()
                  : LegacyScreenMsg.ToggledProjectOverview()
            }
          })
        : null
    )
})

describe("DuplicateActionCheck: one action gets one control per screen", () => {
  it("validates duplicate-actions.allow.json schema and requires non-empty one-line reasons", () => {
    const allowlist = loadDuplicateActionAllowlist()
    assert.isArray(allowlist)
    for (const entry of allowlist) {
      assert.isTrue(entry.reason.trim().length > 0)
      assert.isFalse(entry.reason.includes("\n"))
    }
  })

  it.effect(
    "catches the 2026-12-07 c034065037 / 23cddfcfa8 bug where ShellHeader toggle and pane 'Hide panel' both hid the right pane, while allowing per-row list buttons with distinct arguments",
    () =>
      Effect.gen(function* () {
        // 1. Direct same-message duplicate (`ToggledProjectOverview` === `ToggledProjectOverview`)
        const openReport = yield* collectScreenDuplicateActions({
          screen: "project-c034065037",
          allowlist: [],
          mount: () => TestHost.mount(LegacyC034065037Screen, { overviewOpen: true })
        })

        assert.strictEqual(openReport.findings.length, 1)
        const finding = openReport.findings[0]!
        assert.strictEqual(finding.kind, "same_message")
        assert.strictEqual(finding.first.testId, "toggle-project-overview-btn")
        assert.strictEqual(finding.second.testId, "project-pane-collapse-btn")
        assert.include(finding.value, "ToggledProjectOverview")

        // 2. Exact 23cddfcfa8 (`d5a64d6822^`) wiring: `ToggledProjectOverview` vs `ClosedProjectOverview`
        //    both mutating `{ open: false }` -> caught via `same_effect`!
        const effectReport = yield* collectScreenDuplicateActions({
          screen: "project-23cddfcfa8",
          allowlist: [],
          mount: () =>
            TestHost.mount(LegacyC034065037Screen, {
              overviewOpen: true,
              separateCloseMsg: true
            })
        })
        assert.strictEqual(effectReport.findings.length, 1)
        const effectFinding = effectReport.findings[0]!
        assert.strictEqual(effectFinding.kind, "same_effect")
        assert.strictEqual(effectFinding.first.testId, "toggle-project-overview-btn")
        assert.strictEqual(effectFinding.second.testId, "project-pane-collapse-btn")

        // 3. When only one control exists (pane closed or duplicate removed): passes cleanly,
        //    and the 3 list rows (`SelectedRow({ id: "thr_1" | "thr_2" | "thr_3" })`) are NOT flagged.
        const singleControlReport = yield* assertNoDuplicateActions({
          screen: "project-fixed",
          allowlist: [],
          mount: () => TestHost.mount(LegacyC034065037Screen, { overviewOpen: false })
        })
        assert.strictEqual(singleControlReport.findings.length, 0)
      }).pipe(Effect.provide(TestHost.layer()))
  )

  const mountHydratedApp = (
    route: AppRoute,
    opts?: { readonly signedIn?: boolean; readonly openPalette?: boolean }
  ) =>
    Effect.gen(function* () {
      window.localStorage.clear()
      if (opts?.signedIn !== false) {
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
      if (opts?.openPalette) {
        root.send(AppMessage.OpenedPalette())
        yield* TestHost.settle
      }
      return root
    })

  const screenCases: ReadonlyArray<{
    readonly name: string
    readonly url: string
    readonly route: AppRoute
    readonly signedIn?: boolean
    readonly emptyChat?: boolean
    readonly openPalette?: boolean
  }> = [
    {
      name: "home",
      url: "/",
      route: AppRoute.Home(),
      signedIn: false
    },
    {
      name: "login",
      url: "/login",
      route: AppRoute.Login({}),
      signedIn: false
    },
    {
      name: "chat-empty",
      url: "/chat/00000000-0000-4000-8000-000000000299",
      route: AppRoute.Conversation({
        params: { id: "00000000-0000-4000-8000-000000000299" }
      }),
      emptyChat: true
    },
    {
      name: "chat-thread",
      url: `/chat/${SCREEN_TEST_CONVERSATIONS[1]!.id}`,
      route: AppRoute.Conversation({
        params: { id: SCREEN_TEST_CONVERSATIONS[1]!.id }
      })
    },
    {
      name: "project",
      url: `/projects/${SCREEN_TEST_PROJECT.id}`,
      route: AppRoute.ProjectWorkspace({
        params: { id: SCREEN_TEST_PROJECT.id }
      })
    },
    {
      name: "projects-list",
      url: "/projects",
      route: AppRoute.Projects()
    },
    {
      name: "docs",
      url: "/teams/team_northstar/docs",
      route: AppRoute.TeamDocs({ params: { teamId: "team_northstar" } })
    },
    {
      name: "settings",
      url: "/settings",
      route: AppRoute.Settings()
    },
    {
      name: "credits",
      url: "/settings/usage",
      route: AppRoute.SettingsUsage()
    }
  ]

  for (const sc of screenCases) {
    it.effect(`has zero duplicate controls on screen: ${sc.name}`, () =>
      assertNoDuplicateActions({
        screen: sc.name,
        layer: () =>
          makeScreenTestLayer({
            url: sc.url,
            signedIn: sc.signedIn,
            emptyChat: sc.emptyChat
          }),
        mount: () =>
          mountHydratedApp(sc.route, {
            ...(sc.signedIn !== undefined ? { signedIn: sc.signedIn } : {}),
            openPalette: sc.openPalette === true
          })
      })
    )
  }

  it.effect("has zero duplicate controls on screen: command-palette", () =>
    assertNoDuplicateActions({
      screen: "command-palette",
      layer: () =>
        makeScreenTestLayer({
          url: `/chat/${SCREEN_TEST_CONVERSATIONS[1]!.id}`
        }),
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
    })
  )
})
