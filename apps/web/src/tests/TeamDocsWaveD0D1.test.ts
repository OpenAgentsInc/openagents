// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema, Stream } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  extractLatestDocFromAssistantMessage,
  markdownToTeamDocJson
} from "@openagentsinc/shared/team-doc-schema.ts"
import { parseLeadingSlashCommand } from "../../../../packages/ui/src/ai/composer/types.ts"
import { LoginPage } from "../client/pages/LoginPage.ts"
import { Sidebar } from "../client/components/Sidebar.ts"
import {
  computeTeamSwitchReset,
  makeInitialAppModel,
  resolveDesiredTeamId
} from "../client/slices/AppTypes.ts"
import { renderWorkspaceHeader } from "../client/slices/SessionViewSlice.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { WorkspaceQueriesSsr } from "../client/queries/WorkspaceQueries.ts"
import { API_ROUTE_AUTH_POLICY } from "../server/routes/routeAuth.ts"
import { TeamDocStore } from "../server/TeamDocStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { DocsMcpToolkit, makeDocsToolkitHandlers } from "../mcp/DocsControlPlane.ts"
import { McpCurrentAccount } from "../mcp/OAuthServer.ts"
import {
  OPENAGENTS_NAMESPACES,
  OPENAGENTS_TOOL_PATHS,
  ProgressiveGateway
} from "../mcp/ProgressiveGateway.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GoalVerifier } from "../server/GoalVerifier.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"

describe("Docs Waves D0 & D1 (#14466)", () => {
  it("registers all Team Docs REST routes (including /steps and /edit) in API_ROUTE_AUTH_POLICY", () => {
    const required = [
      "GET /api/teams/:id/docs",
      "POST /api/teams/:id/docs",
      "GET /api/teams/:id/docs/:docId",
      "PATCH /api/teams/:id/docs/:docId",
      "PUT /api/teams/:id/docs/:docId/content",
      "POST /api/teams/:id/docs/:docId/images",
      "GET /api/teams/:id/docs/:docId/steps",
      "POST /api/teams/:id/docs/:docId/steps",
      "POST /api/teams/:id/docs/:docId/edit"
    ]
    for (const key of required) {
      expect(API_ROUTE_AUTH_POLICY[key]).toBe("team_member")
    }
  })

  it.effect("renders LoginPage OAuth links with ?next= immediately on SSR before hydration (Wave D0)", () =>
    Effect.gen(function*() {
      const route = AppRoute.Login({
        search: { next: "/teams/team_1/docs/doc_1" }
      })
      expect(route.search.next).toBe("/teams/team_1/docs/doc_1")
      const rendered = yield* ssr(LoginPage, {
        initialNextPath: route.search.next
      })
      expect(rendered.html).toContain(
        "/api/auth/workos/oauth/start?provider=GoogleOAuth&amp;next=%2Fteams%2Fteam_1%2Fdocs%2Fdoc_1"
      )
      expect(rendered.html).toContain(
        "/api/auth/workos/oauth/start?provider=AppleOAuth&amp;next=%2Fteams%2Fteam_1%2Fdocs%2Fdoc_1"
      )
    }).pipe(Effect.provide(Layer.mergeAll(TestHost.layer(), WorkspaceQueriesSsr, SessionCommandsNoop)))
  )

  it.effect("shows Web Sidebar Docs row when a team is active and emits RequestedOpenDocs (Wave D0)", () =>
    Effect.gen(function*() {
      const SidebarHostMsg = UiSchema.TaggedEnum({
        OpenedDocs: {}
      })
      const SidebarHost = Html.component({
        name: "SidebarDocsHost",
        props: Schema.Struct({ activeTeamId: Schema.NullOr(Schema.String) }),
        model: Schema.Struct({ openedCount: Schema.Number }),
        message: SidebarHostMsg
      }).make({
        init: () => ({ openedCount: 0 }),
        update: {
          OpenedDocs: ($) => $.evolve({ openedCount: $.model.openedCount + 1 })
        },
        view: (h, model) =>
          h.div.children(
            h.span.attrs({ "data-testid": "opened-docs-count" }).children(String(model.openedCount)),
            Sidebar(h, {
              key: `sb-${h.props.activeTeamId ?? "personal"}`,
              props: {
                activeSessionId: "",
                refreshNonce: 0,
                activeTeamId: h.props.activeTeamId,
                activeRouteTag: "TeamDoc",
                signedIn: true,
                showTeams: true,
                showProjects: true,
                teams:
                  h.props.activeTeamId !== null
                    ? [
                        {
                          id: h.props.activeTeamId,
                          name: "Alpha",
                          slug: "alpha",
                          description: "",
                          plan: "pro",
                          status: "active",
                          role: "owner",
                          memberCount: 2,
                          projectCount: 1,
                          createdAtMs: 1,
                          updatedAtMs: 1,
                          defaultModel: null,
                          allowGuestAccess: false,
                          ownerAccountId: "acct_owner"
                        }
                      ]
                    : []
              },
              onEmit: (ev) => (ev._tag === "RequestedOpenDocs" ? SidebarHostMsg.OpenedDocs() : undefined)
            })
          )
      })

      const personal = yield* HtmlPlay.make(SidebarHost, { activeTeamId: null })
      yield* TestHost.settle
      yield* personal.expect(Locator.testId("sidebar-docs-btn")).toBeAbsent()

      const withTeam = yield* HtmlPlay.make(SidebarHost, { activeTeamId: "team_alpha" })
      yield* TestHost.settle
      yield* withTeam.expect(Locator.testId("sidebar-docs-btn")).toExist()
      yield* withTeam.click(Locator.testId("sidebar-docs-btn"))
      yield* TestHost.settle
      yield* withTeam.expect(Locator.testId("opened-docs-count")).toHaveText("1")
    }).pipe(Effect.provide(Layer.mergeAll(TestHost.layer(), WorkspaceQueriesSsr, SessionCommandsNoop)))
  )

  it.effect("does not leak another team's active chat into the sidebar and resets chat session on team switch", () =>
    Effect.gen(function*() {
      const HostMsg = UiSchema.TaggedEnum({ Noop: {} })
      const CrossTeamSidebarHost = Html.component({
        name: "CrossTeamSidebarHost",
        props: Schema.Struct({
          activeTeamId: Schema.NullOr(Schema.String),
          activeSessionTeamId: Schema.NullOr(Schema.String)
        }),
        model: Schema.Struct({}),
        message: HostMsg
      }).make({
        init: () => ({}),
        update: { Noop: ($) => $.model },
        view: (h) =>
          Sidebar(h, {
            key: `sb-cross-${h.props.activeTeamId ?? "personal"}`,
            props: {
              activeSessionId: "e4c1006e-4797-4b78-86c3-4060396a7db0",
              activeSessionTitle: "Reply to Kiki's email",
              activeSessionHasMessages: true,
              activeSessionTeamId: h.props.activeSessionTeamId,
              refreshNonce: 0,
              activeTeamId: h.props.activeTeamId,
              activeProjectId: null,
              teams: [
                {
                  id: "team_graphene",
                  name: "Graphene Grotto",
                  slug: "graphene-grotto",
                  description: "",
                  status: "active",
                  plan: "pro",
                  role: "owner",
                  memberCount: 2,
                  projectCount: 1,
                  createdAtMs: 1,
                  updatedAtMs: 1,
                  defaultModel: null,
                  allowGuestAccess: false,
                  ownerAccountId: "acct_owner"
                },
                {
                  id: "team_arena",
                  name: "Arena Hall",
                  slug: "arena-hall",
                  description: "",
                  status: "active",
                  plan: "pro",
                  role: "owner",
                  memberCount: 1,
                  projectCount: 0,
                  createdAtMs: 1,
                  updatedAtMs: 1,
                  defaultModel: null,
                  allowGuestAccess: false,
                  ownerAccountId: "acct_owner"
                }
              ]
            }
          })
      })

      // Active chat belongs to Graphene Grotto, but user switched sidebar to Arena Hall -> MUST NOT appear
      const switchedToArena = yield* HtmlPlay.make(CrossTeamSidebarHost, {
        activeTeamId: "team_arena",
        activeSessionTeamId: "team_graphene"
      })
      yield* TestHost.settle
      yield* switchedToArena.expect(Locator.text("Reply to Kiki's email")).toBeAbsent()

      // Same chat when viewing Graphene Grotto -> DOES appear
      const matchingTeam = yield* HtmlPlay.make(CrossTeamSidebarHost, {
        activeTeamId: "team_graphene",
        activeSessionTeamId: "team_graphene"
      })
      yield* TestHost.settle
      yield* matchingTeam.expect(Locator.text("Reply to Kiki's email")).toExist()

      // Team switch transition mints a fresh session and leaves the old team's active chat route
      const reset = computeTeamSwitchReset(
        {
          activeTeamId: "team_graphene",
          sessionId: "e4c1006e-4797-4b78-86c3-4060396a7db0",
          route: AppRoute.Conversation({ params: { id: "e4c1006e-4797-4b78-86c3-4060396a7db0" } })
        },
        "team_arena"
      )
      expect(reset.patch.sessionId).toBeDefined()
      expect(reset.patch.sessionId).not.toBe("e4c1006e-4797-4b78-86c3-4060396a7db0")
      expect(reset.nextRoute?._tag).toBe("Conversation")

      // Direct navigation to another team's chat URL auto-resolves active team to that chat's team
      expect(
        resolveDesiredTeamId(
          {
            route: AppRoute.Conversation({ params: { id: "e4c1006e-4797-4b78-86c3-4060396a7db0" } }),
            activeTeamId: "team_arena",
            sessionId: "e4c1006e-4797-4b78-86c3-4060396a7db0",
            unsavedDraftSessionId: null
          },
          {
            sessionId: "e4c1006e-4797-4b78-86c3-4060396a7db0",
            messages: [
              {
                id: "m1",
                role: "user",
                turn: 1,
                thinking: "",
                text: "hi",
                tools: [],
                ending: null,
                streaming: false
              }
            ],
            teamId: "team_graphene"
          }
        )
      ).toBe("team_graphene")

      // Direct navigation to a personal chat while a team is selected resolves to Personal (null)
      expect(
        resolveDesiredTeamId(
          {
            route: AppRoute.Conversation({ params: { id: "personal-chat-1" } }),
            activeTeamId: "team_arena",
            sessionId: "personal-chat-1",
            unsavedDraftSessionId: null
          },
          {
            sessionId: "personal-chat-1",
            messages: [
              {
                id: "m1",
                role: "user",
                turn: 1,
                thinking: "",
                text: "hi",
                tools: [],
                ending: null,
                streaming: false
              }
            ],
            teamId: undefined
          }
        )
      ).toBeNull()

      // While team context is still resolving, never show a provisional "Personal" label or threads
      const UnresolvedSidebarHost = Html.component({
        name: "UnresolvedSidebarHost",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: HostMsg
      }).make({
        init: () => ({}),
        update: { Noop: ($) => $.model },
        view: (h) =>
          Sidebar(h, {
            key: "sb-unresolved",
            props: {
              activeSessionId: "e4c1006e-4797-4b78-86c3-4060396a7db0",
              activeSessionTitle: "Reply to Kiki's email",
              activeSessionHasMessages: true,
              activeSessionTeamId: null,
              refreshNonce: 0,
              activeTeamId: null,
              teamContextResolved: false,
              activeProjectId: null,
              workosEnabled: true,
              authChecked: true,
              signedIn: true,
              teams: []
            }
          })
      })
      const unresolved = yield* HtmlPlay.make(UnresolvedSidebarHost, {})
      yield* TestHost.settle
      yield* unresolved.expect(Locator.testId("sidebar-team-menu")).toHaveAttribute("aria-busy", "true")
      yield* unresolved.expect(Locator.text("Personal")).toBeAbsent()
      yield* unresolved.expect(Locator.text("Reply to Kiki's email")).toBeAbsent()

      // Fresh unsaved draft keeps the user's selected team
      expect(
        resolveDesiredTeamId(
          {
            route: AppRoute.Conversation({ params: { id: "fresh-draft-1" } }),
            activeTeamId: "team_arena",
            sessionId: "fresh-draft-1",
            unsavedDraftSessionId: "fresh-draft-1"
          },
          null
        )
      ).toBe("team_arena")
    }).pipe(Effect.provide(Layer.mergeAll(TestHost.layer(), WorkspaceQueriesSsr, SessionCommandsNoop)))
  )

  it.effect("keeps Web header doc title visible even when sidebar is open and teamContextReady is false (Wave D0)", () =>
    Effect.gen(function*() {
      const HeaderMsg = UiSchema.TaggedEnum({ Noop: {} })
      const HeaderHarness = Html.component({
        name: "DocHeaderHarness",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: HeaderMsg
      }).make({
        init: () => ({}),
        update: { Noop: ($) => $.model },
        view: (h) => {
          const model = {
            ...makeInitialAppModel(AppRoute.TeamDoc({ params: { teamId: "team_1", docId: "doc_1" } })),
            sidebarOpen: true,
            teamDocTitle: "Architecture Spec"
          }
          return renderWorkspaceHeader(h as never, model, {
            extendedUi: false,
            teamsProjectsUi: true,
            teamContextReady: false,
            activeTeamId: "team_1",
            teams: [],
            projects: [],
            onChatScreen: false,
            onProjectsScreen: false,
            onProjectWorkspaceScreen: false,
            onTeamsScreen: false,
            teamDocs: { teamId: "team_1", docId: "doc_1" },
            onEnvironmentsScreen: false,
            onSettingsScreen: false,
            settingsSection: null,
            workspaceProject: null,
            headerProject: null,
            sessionTitle: "",
            teamDocTitle: "Architecture Spec",
            status: "ready",
            isEmptyChat: true,
            isLoadingConversation: false,
            isDesktop: false,
            authStatus: null,
            fullChatCopyText: "",
            effectiveCreditsMicros: 0,
            usageSummary: null,
            sessionContextPct: 0
          }) as never
        }
      })
      const rendered = yield* ssr(HeaderHarness, {})
      expect(rendered.html).toContain("Architecture Spec")
      expect(rendered.html).not.toContain("oa-shell-header-title oa-sr-only")
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it("parses /docs leading slash command for chat-native living docs (Wave D1)", () => {
    expect(parseLeadingSlashCommand("/docs")).toEqual({ command: "docs", args: "" })
    expect(parseLeadingSlashCommand("/docs Q4 Launch Spec")).toEqual({
      command: "docs",
      args: "Q4 Launch Spec"
    })
  })

  it.effect("supports non-locking step edits with agent attribution and enforces viewer ceiling via MCP tools (Wave D1)", () =>
    Effect.gen(function*() {
      const teams = TeamProjectStore.makeMemory()
      const docs = TeamDocStore.makeMemory(teams)

      const team = yield* teams.createTeam("acct_owner", {
        name: "Docs Lab",
        description: ""
      })
      const invite = yield* teams.inviteMember("acct_owner", team.id, {
        email: "viewer@example.com",
        role: "viewer"
      })
      yield* teams.acceptInvitation("acct_viewer", invite.invitation!.id, {
        email: "viewer@example.com",
        displayName: "Viewer"
      })

      const toolkit = yield* DocsMcpToolkit.pipe(
        Effect.provide(makeDocsToolkitHandlers({ docs }))
      )

      const asAccount = (accountId: string) =>
        Layer.succeed(McpCurrentAccount, {
          accountId,
          kind: "person",
          label: accountId,
          sessionId: `sess_${accountId}`,
          scopes: ["mcp:read", "mcp:write"],
          origin: "https://openagents.com"
        })

      const callTool = <K extends keyof typeof DocsMcpToolkit.tools>(
        accountId: string,
        name: K,
        params: Record<string, unknown>
      ) =>
        toolkit.handle(name, params as never).pipe(
          Effect.flatMap((stream) => Stream.runCollect(stream)),
          Effect.map((items) => items[items.length - 1]!),
          Effect.provide(asAccount(accountId))
        )

      // Owner creates a doc with Markdown via docs_create
      const created = yield* callTool("acct_owner", "docs_create", {
        teamId: team.id,
        title: "Living Spec",
        access: "team",
        markdown: "# Intro\n\nInitial paragraph."
      })
      expect(created.isFailure).toBe(false)
      const createdRes = created.result as {
        readonly docId: string
        readonly docUrl: string
      }
      expect(createdRes.docId.startsWith("doc_")).toBe(true)
      expect(createdRes.docUrl).toBe(`/teams/${team.id}/docs/${createdRes.docId}`)

      // Non-locking edit via docs_edit appends real ProseMirror steps (never "reset") with agent attribution
      const edited = yield* callTool("acct_owner", "docs_edit", {
        docId: createdRes.docId,
        markdown: "# Intro\n\nInitial paragraph.\n\n## Next Steps\n\n- Ship Wave D1",
        actorLabel: "Agent Q",
        agentRunId: "run_42"
      })
      expect(edited.isFailure).toBe(false)
      const editedRes = edited.result as {
        readonly ok: boolean
        readonly version: number
        readonly stepsApplied: number
      }
      expect(editedRes.ok).toBe(true)
      expect(editedRes.stepsApplied).toBeGreaterThan(0)
      expect(editedRes.version).toBe(editedRes.stepsApplied)

      // Steps carry actorKind: "agent" and no "reset"
      const stepsSince = yield* docs.stepsSince("acct_owner", createdRes.docId, 0)
      expect(stepsSince.steps.length).toBe(editedRes.stepsApplied)
      expect(stepsSince.steps.every((s) => s.stepJson !== "reset")).toBe(true)
      expect(stepsSince.steps[0]?.actorKind).toBe("agent")
      expect(stepsSince.steps[0]?.actorLabel).toBe("Agent Q")
      expect(stepsSince.steps[0]?.agentRunId).toBe("run_42")

      // docs_get returns clean Markdown
      const fetched = yield* callTool("acct_viewer", "docs_get", { docId: createdRes.docId })
      expect(fetched.isFailure).toBe(false)
      const fetchedRes = fetched.result as { readonly canWrite: boolean; readonly markdown: string }
      expect(fetchedRes.canWrite).toBe(false)
      expect(fetchedRes.markdown).toContain("## Next Steps")

      // Permission ceiling: viewer invoking docs_edit is strictly refused
      const viewerEdit = yield* Effect.result(
        callTool("acct_viewer", "docs_edit", {
          docId: createdRes.docId,
          markdown: "# Hijacked"
        })
      )
      expect(viewerEdit._tag).toBe("Failure")

      // Direct store applyEdit also works cleanly on ProseMirror JSON
      const applied = yield* docs.applyEdit("acct_owner", createdRes.docId, {
        docJson: markdownToTeamDocJson("# Intro\n\nUpdated directly."),
        actorKind: "agent"
      })
      expect(applied.ok).toBe(true)
      expect(applied.stepsApplied).toBeGreaterThan(0)
    })
  )

  it.effect(
    "exposes openagents.docs.* through ProgressiveGateway for Agent Q and Neon chat turns with ACL enforcement",
    () =>
      Effect.gen(function*() {
        expect(OPENAGENTS_NAMESPACES).toContain("openagents.docs")
        expect(OPENAGENTS_TOOL_PATHS["docs_list"]).toBe("openagents.docs.list")
        expect(OPENAGENTS_TOOL_PATHS["docs_get"]).toBe("openagents.docs.get")
        expect(OPENAGENTS_TOOL_PATHS["docs_create"]).toBe("openagents.docs.create")
        expect(OPENAGENTS_TOOL_PATHS["docs_edit"]).toBe("openagents.docs.edit")
        expect(OPENAGENTS_TOOL_PATHS["docs_update"]).toBe("openagents.docs.update")

        const teams = TeamProjectStore.makeMemory()
        const team = yield* teams.createTeam("acct_owner", { name: "Arena Hall", description: "" })
        const invite = yield* teams.inviteMember("acct_owner", team.id, {
          email: "viewer@example.com",
          role: "viewer"
        })
        yield* teams.acceptInvitation("acct_viewer", invite.invitation!.id, {
          email: "viewer@example.com",
          displayName: "Viewer"
        })
        const docs = TeamDocStore.makeMemory(teams)

        const baseStores = Layer.mergeAll(
          Layer.succeed(TeamProjectStore, teams),
          Layer.succeed(TeamDocStore, docs),
          SessionEventStore.layerMemory,
          GoalVerifier.layerFromEnv,
          DesktopHostHub.layerMemory,
          WorkerBackend.layerUnattached()
        )
        const hubLayer = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
        const gwLayer = ProgressiveGateway.layer.pipe(Layer.provide(hubLayer))

        yield* Effect.gen(function*() {
          const gw = yield* ProgressiveGateway
          const ownerAcct = {
            accountId: "acct_owner",
            kind: "person" as const,
            label: "acct_owner",
            sessionId: "sess_owner",
            origin: "https://openagents.com",
            scopes: ["mcp:read", "mcp:write"]
          }
          const viewerAcct = {
            accountId: "acct_viewer",
            kind: "person" as const,
            label: "acct_viewer",
            sessionId: "sess_viewer",
            origin: "https://openagents.com",
            scopes: ["mcp:read", "mcp:write"]
          }

          // 1. Agent discovers openagents.docs.* via ProgressiveGateway search
          const found = yield* gw.search(ownerAcct, { namespace: "openagents.docs" })
          const paths = found.items.map((t) => t.path)
          expect(paths).toContain("openagents.docs.list")
          expect(paths).toContain("openagents.docs.get")
          expect(paths).toContain("openagents.docs.create")
          expect(paths).toContain("openagents.docs.edit")
          expect(paths).toContain("openagents.docs.update")

          // 2. Agent creates a living doc via openagents.docs.create
          const created = yield* gw.call(ownerAcct, {
            calls: {
              path: "openagents.docs.create",
              input: {
                teamId: team.id,
                title: "Chat Co-Edited Spec",
                markdown: "# Spec\n\nDrafted from chat."
              }
            }
          })
          const createdItem = created.results[0]!
          expect(createdItem.ok).toBe(true)
          const createdVal = createdItem.value as { readonly docId: string; readonly docUrl: string }
          expect(createdVal.docId.startsWith("doc_")).toBe(true)

          // 3. Agent edits the doc non-lockingly via openagents.docs.edit
          const edited = yield* gw.call(ownerAcct, {
            calls: {
              path: "openagents.docs.edit",
              input: {
                docId: createdVal.docId,
                markdown: "# Spec\n\nDrafted from chat.\n\n## Milestones\n\n- Live in chat",
                actorLabel: "Neon"
              }
            }
          })
          const editedItem = edited.results[0]!
          expect(editedItem.ok).toBe(true)
          const editedVal = editedItem.value as { readonly stepsApplied: number; readonly version: number }
          expect(editedVal.stepsApplied).toBeGreaterThan(0)

          // 4. Viewer cannot edit via ProgressiveGateway (inherits viewer permission ceiling)
          const viewerEdited = yield* gw.call(viewerAcct, {
            calls: {
              path: "openagents.docs.edit",
              input: {
                docId: createdVal.docId,
                markdown: "# Unauthorized"
              }
            }
          })
          expect(viewerEdited.results[0]?.ok).toBe(false)
        }).pipe(Effect.provide(gwLayer))
      })
  )

  it("extracts created/edited doc references from Agent Q (oa-mcp) and Neon (MCP gateway) tool outputs", () => {
    const fromOaMcp = extractLatestDocFromAssistantMessage({
      text: "",
      tools: [
        {
          command: `oa-mcp call openagents.docs.create '{"teamId":"team_1","title":"Launch"}'`,
          output: `{"ok":true,"result":{"docId":"doc_abcdef123456","teamId":"team_1","docUrl":"/teams/team_1/docs/doc_abcdef123456"}}`
        }
      ]
    })
    expect(fromOaMcp).toEqual({
      docId: "doc_abcdef123456",
      teamId: "team_1",
      fromWriteTool: true
    })

    const fromTextLink = extractLatestDocFromAssistantMessage({
      text: "Updated the spec at /teams/arena-hall/docs/doc_11223344aabb.",
      tools: []
    })
    expect(fromTextLink).toEqual({
      docId: "doc_11223344aabb",
      teamId: "arena-hall",
      fromWriteTool: false
    })
  })
})
