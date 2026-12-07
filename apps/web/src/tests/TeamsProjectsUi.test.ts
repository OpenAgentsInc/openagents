// @vitest-environment happy-dom
import { Router } from "effect/ui"
import { HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { TestClock } from "effect/testing"
import { App } from "../client/App.ts"
import {
  CommandAck,
  CreateConversationAck,
  CreateConversationCommand,
  CreateTeamCommand,
  SaveEnvironmentAck,
  SaveEnvironmentCommand,
  SaveProjectAck,
  SaveProjectCommand,
  SaveTeamAck,
  SessionCommandsNoop,
  StartTurnCommand
} from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  AuthStatusQuery,
  ConversationsStreamQuery,
  EnvironmentsQuery,
  ProjectsQuery,
  TeamDetailsQuery,
  TeamsQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import {
  builtInEnvironments,
  DEFAULT_ENV_ID,
  DEFAULT_SANDBOX_IMAGE,
  ensureBuiltInEnvironments,
  filterEnvironmentsForContext,
  resolveActiveEnvironment,
  type SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type { ProjectRecord, TeamSummary } from "@openagentsinc/shared/teams-projects.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const sampleSnapshot = (
  sessionId: string,
  overrides?: Partial<SessionSnapshot>
): SessionSnapshot => ({
  sessionId,
  seq: 1,
  status: "ready",
  activeTurn: 0,
  title: sessionId === "cnv_scoped_1" || sessionId === "cnv_personal" ? "" : "Workspace Session",
  cwd: "/workspace/openagents.com",
  model: "google/gemini-4-neon",
  messages: [],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null,
  ...(sessionId === "cnv_scoped_1" || sessionId === "cnv_personal" ? { projectId: "prj_personal_1" } : {}),
  ...overrides
})

import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"

describe("Teams & Projects UI (@effect/ui Play + SSR)", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it.effect(
    "drives Sidebar context switching, clears activeProjectId on team change, and creates teams & projects via modals",
    () =>
      Effect.gen(function*() {
        const teamAlpha: TeamSummary = {
          id: "team_alpha",
          name: "Alpha Labs",
          slug: "alpha-labs",
          description: "Alpha shared workspace",
          plan: "pro",
          status: "active",
          ownerAccountId: "acct_alice",
          role: "owner",
          memberCount: 2,
          projectCount: 1,
          defaultModel: null,
          defaultEnvironmentId: "env_team_custom",
          allowGuestAccess: false,
          createdAtMs: 1000,
          updatedAtMs: 2000
        }
        const personalProj: ProjectRecord = {
          id: "prj_personal_1",
          accountId: "acct_alice",
          teamId: null,
          name: "Personal Research",
          slug: "personal-research",
          description: "Private notes",
          githubRepo: "OpenAgentsInc/openagents.com",
          repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
          instructions: "Keep output concise.",
          defaultEnvironmentId: null,
          defaultModel: null,
          defaultTools: [],
          visibility: "private",
          pinned: true,
          archived: false,
          createdByAccountId: "acct_alice",
          createdAtMs: 1000,
          updatedAtMs: 2000
        }
        const teamProj: ProjectRecord = {
          ...personalProj,
          id: "prj_team_1",
          teamId: "team_alpha",
          name: "Shared Platform",
          slug: "shared-platform",
          githubRepo: "",
          repos: [],
          defaultEnvironmentId: "env_team_custom",
          visibility: "team"
        }

        const createdTeams: Array<string> = []
        const savedProjects: Array<{ name: string; teamId: string | null | undefined }> = []
        const createdConvContexts: Array<{
          readonly teamId: string | undefined
          readonly projectId: string | undefined
        }> = []
        const startedTurns: Array<{
          readonly sessionId: string
          readonly teamId: string | undefined
          readonly projectId: string | undefined
          readonly task: string
        }> = []

        let initialSessionId: string | null = null
        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat" }),
          TestHost.layer(),
          SessionCommandsNoop,
          CreateTeamCommand.toLayer(({ name }) => {
            createdTeams.push(name)
            return Effect.succeed(
              SaveTeamAck.Saved({
                team: { ...teamAlpha, id: "team_created", name }
              })
            )
          }),
          SaveProjectCommand.toLayer((args) => {
            savedProjects.push({ name: args.name, teamId: args.teamId })
            return Effect.succeed(
              SaveProjectAck.Saved({
                project: {
                  ...personalProj,
                  id: "prj_created",
                  name: args.name,
                  teamId: args.teamId ?? null
                }
              })
            )
          }),
          CreateConversationCommand.toLayer(({ teamId, projectId }) => {
            createdConvContexts.push({ teamId, projectId })
            return Effect.succeed(
              CreateConversationAck.Created({ id: "cnv_scoped_1", title: "Scoped Thread" })
            )
          }),
          StartTurnCommand.toLayer(({ sessionId, teamId, projectId, task }) => {
            startedTurns.push({ sessionId, teamId, projectId, task })
            return Effect.succeed(CommandAck.Ok())
          }),
          SessionStream.toLayer(({ sessionId }) => {
            if (initialSessionId === null) initialSessionId = sessionId
            return Stream.succeed(
              sampleSnapshot(sessionId, {
                title: sessionId === initialSessionId ? "Workspace Session" : ""
              })
            )
          }),
          WorkspaceQueriesSsr,
          AuthStatusQuery.toLayer(() =>
            Effect.succeed({
              checked: true,
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              authRequired: false,
              workosEnabled: true,
              accountId: "acct_alice",
              label: "Alice",
              email: "alice@openagents.com",
              githubConnected: true,
              githubNeedsReauth: false,
              githubLogin: "alice",
              githubScopes: []
            })
          ),
          EnvironmentsQuery.toLayer(() =>
            Effect.succeed({
              environments: [
                ...builtInEnvironments(1000),
                {
                  id: "env_team_custom",
                  teamId: "team_alpha",
                  name: "Alpha Tri-Repo",
                  description: "Team workspace with 3 repos",
                  image: DEFAULT_SANDBOX_IMAGE,
                  repos: [
                    { slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" },
                    { slug: "OpenAgentsInc/SPLICEBOTS", ref: "main", dir: "SPLICEBOTS" },
                    { slug: "OpenAgentsInc/cakbags", ref: "main", dir: "cakbags" }
                  ],
                  setupCommand: "",
                  isDefault: false,
                  builtIn: false,
                  updatedAtMs: 2000
                }
              ],
              cachedRepos: ["OpenAgentsInc/openagents", "OpenAgentsInc/openagents.com"]
            })
          ),
          TeamsQuery.toLayer(() =>
            Effect.succeed({
              teams: [teamAlpha],
              pendingInvitations: [
                {
                  id: "inv_incoming_1",
                  teamId: "team_beta",
                  teamName: "Beta Research",
                  email: "alice@openagents.com",
                  role: "member",
                  invitedByAccountId: "acct_bob",
                  status: "pending",
                  createdAtMs: 1000,
                  expiresAtMs: Date.now() + 86_400_000,
                  acceptedAtMs: null
                }
              ]
            })
          ),
          TeamDetailsQuery.toLayer(({ teamId }) =>
            Effect.succeed(
              teamId === "team_alpha"
                ? {
                  team: teamAlpha,
                  members: [
                    {
                      teamId: "team_alpha",
                      accountId: "acct_alice",
                      role: "owner",
                      email: "alice@openagents.com",
                      displayName: "Alice",
                      joinedAtMs: 1000
                    }
                  ],
                  invitations: [],
                  currentUserRole: "owner"
                }
                : null
            )
          ),
          ProjectsQuery.toLayer(({ teamId }) =>
            Stream.succeed({
              projects: teamId === "team_alpha" ? [teamProj] : [personalProj]
            })
          ),
          ConversationsStreamQuery.toLayer(({ teamId, projectId }) =>
            Stream.succeed({
              conversations: [
                {
                  id: teamId === "team_alpha" ? "cnv_team" : "cnv_personal",
                  account: "acct_alice",
                  revision: 1,
                  title:
                    teamId === "team_alpha"
                      ? "Alpha Team Thread"
                      : projectId === "prj_personal_1"
                        ? "Personal Project Thread"
                        : "Personal Thread",
                  sourceDevice: "web",
                  workspace: "/workspace/openagents.com",
                  ...(teamId ? { teamId } : {}),
                  ...(projectId ? { projectId } : {}),
                  pinned: false,
                  archived: false,
                  lastEventId: 1,
                  createdAtMs: Date.now() - 2000,
                  updatedAtMs: Date.now() - 1000
                }
              ]
            })
          )
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // 1. Sidebar displays Projects group and clicking a project opens /projects/:id workspace
          yield* play.expect(Locator.testId("workspace-header-project")).toBeAbsent()
          yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Workspace Session")
          yield* play.expect(Locator.testId("sidebar-project-prj_personal_1")).toExist()
          yield* play.click(Locator.testId("sidebar-projects-menu"))
          yield* play.click(Locator.testId("sidebar-project-prj_personal_1"))
          yield* TestClock.adjust("30 millis")

          // Header specifies the active project in the Project Workspace view
          yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Personal Research")
          yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Personal Research")

          // Clicking New Session opens a fresh draft UUID WITHOUT saving an empty row to the DB,
          // and keeps activeProjectId in header & passes it on the first real message
          yield* play.click(Locator.testId("sidebar-new-chat"))
          yield* TestClock.adjust("40 millis")
          expect(createdConvContexts).toHaveLength(0)
          yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Personal Research")
          yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Personal Research")

          yield* play.type(Locator.testId("composer-input"), "Summarize personal notes")
          yield* play.click(Locator.testId("composer-send"))
          yield* TestClock.adjust("40 millis")
          expect(startedTurns).toHaveLength(1)
          expect(startedTurns[0]?.projectId).toBe("prj_personal_1")
          expect(startedTurns[0]?.teamId).toBeUndefined()

          // Opening a persisted project-tagged conversation still shows its project even when unfiltering the project
          yield* play.click(Locator.testId("sidebar-conv-cnv_personal-hit"))
          yield* TestClock.adjust("30 millis")
          yield* play.expect(Locator.testId("sidebar-project-all")).toBeAbsent()
          yield* play.click(Locator.testId("sidebar-projects-menu"))
          yield* play.click(Locator.testId("sidebar-project-prj_personal_1"))
          yield* TestClock.adjust("30 millis")
          yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Personal Research")

          // 2. Navigate to /teams page (no modal overlay!) and switch to Alpha Labs (clears activeProjectId!)
          yield* play.click(Locator.testId("workspace-header-menu"))
          yield* play.click(Locator.testId("sidebar-team-switcher"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("teams-page")).toExist()
          yield* play.expect(Locator.testId("team-modal")).toBeAbsent()
          yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Teams")
          yield* play.click(Locator.testId("team-map-node-team:team_alpha"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(
            Locator.inside(
              Locator.testId("team-map-inspector"),
              Locator.className("oa-inspector-card-action")
            )
          )
          yield* TestClock.adjust("50 millis")

          // Return to chat: Alpha Tri-Repo env (3 repos) & Alpha Labs' project are active
          yield* play.expect(Locator.testId("back-to-chat-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("rail-home-btn")).toExist()
          yield* play.click(Locator.testId("sidebar-new-chat"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("teams-page")).toBeAbsent()
          yield* play.expect(Locator.text("Alpha Tri-Repo")).toExist()
          yield* play.expect(Locator.text("3 repos")).toExist()
          yield* play.expect(Locator.testId("sidebar-project-prj_team_1")).toExist()
          yield* play.click(Locator.testId("sidebar-projects-menu"))
          yield* play.click(Locator.testId("sidebar-project-prj_team_1"))
          yield* TestClock.adjust("30 millis")
          yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("Shared Platform")

          // Navigate to /teams page again to create a brand new team
          yield* play.click(Locator.testId("workspace-header-menu"))
          yield* play.click(Locator.testId("sidebar-team-switcher"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("teams-page")).toExist()
          yield* play.click(Locator.testId("team-add"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("team-new-btn"))
          yield* TestClock.adjust("20 millis")
          yield* play.type(Locator.testId("team-name-input"), "Design Systems")
          yield* play.click(Locator.testId("team-save-btn"))
          yield* TestClock.adjust("30 millis")
          expect(createdTeams).toContain("Design Systems")

          // 3. Navigate to /projects screen from main sidebar (no duplicate icon in far-left rail, no modal overlay!) and create a project
          yield* play.expect(Locator.testId("rail-projects-btn")).toBeAbsent()
          yield* play.click(Locator.testId("sidebar-projects-btn"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("projects-page")).toExist()
          yield* play.expect(Locator.testId("project-modal")).toBeAbsent()
          yield* play.click(Locator.testId("project-new-btn"))
          yield* TestClock.adjust("20 millis")
          yield* play.type(Locator.testId("project-name-input"), "Mobile Sync")
          // Instructions are a technical field: they sit behind Advanced.
          yield* play.expect(Locator.testId("project-instructions-input")).toBeAbsent()
          yield* play.click(
            Locator.inside(
              Locator.testId("project-form-advanced"),
              Locator.className("oa-advanced-trigger")
            )
          )
          yield* TestClock.adjust("20 millis")
          yield* play.type(Locator.testId("project-instructions-input"), "Ship Swift Convex client")
          yield* play.click(Locator.testId("project-save-btn"))
          yield* TestClock.adjust("30 millis")
          expect(savedProjects.some((p) => p.name === "Mobile Sync")).toBe(true)

          // 4. Navigate to /environments screen via the bottom-left account flyout (no duplicate sidebar nav item)
          yield* play.expect(Locator.testId("sidebar-environments-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("header-environments-btn")).toBeAbsent()
          yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
          yield* TestClock.adjust("30 millis")
          yield* play.click(Locator.testId("account-menu-item-environments"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("environments-page")).toExist()
          yield* play.expect(Locator.testId("environment-modal")).toBeAbsent()
          yield* play.expect(Locator.testId("environments-scope-banner")).toBeAbsent()
          yield* play.expect(Locator.testId("environments-map")).toExist()
          yield* play.expect(Locator.text("oa-sandbox:trixie-coax")).toBeAbsent()
          yield* play.expect(Locator.text("NIP-HOST")).toBeAbsent()

          // 5. Navigate back to chat cleanly
          yield* play.expect(Locator.testId("back-to-chat-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("rail-home-btn")).toExist()
          yield* play.click(Locator.testId("sidebar-new-chat"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("projects-page")).toBeAbsent()
          yield* play.expect(Locator.testId("environments-page")).toBeAbsent()

          // 6. SSR renders /chat, /projects, and /environments cleanly
          const { html } = yield* ssr(App, Router.props(AppRoute))
          expect(html).toContain("sidebar-team-switcher")
          expect(html).toContain("sidebar-projects-btn")
        }).pipe(Effect.provide(testLayer))

        // Direct SSR of /teams, /projects, and /environments routes
        const teamsSsr = yield* ssr(App, Router.props(AppRoute)).pipe(
          Effect.provide(
            Layer.mergeAll(
              Router.memory({ routes: AppRoute, url: "/teams" }),
              TestHost.layer(),
              SessionCommandsNoop,
              SessionStream.layerSsr,
              WorkspaceQueriesSsr
            )
          )
        )
        expect(teamsSsr.html).toContain("teams-page")

        const projectsSsr = yield* ssr(App, Router.props(AppRoute)).pipe(
          Effect.provide(
            Layer.mergeAll(
              Router.memory({ routes: AppRoute, url: "/projects" }),
              TestHost.layer(),
              SessionCommandsNoop,
              SessionStream.layerSsr,
              WorkspaceQueriesSsr
            )
          )
        )
        expect(projectsSsr.html).toContain("projects-page")

        const envsSsr = yield* ssr(App, Router.props(AppRoute)).pipe(
          Effect.provide(
            Layer.mergeAll(
              Router.memory({ routes: AppRoute, url: "/environments" }),
              TestHost.layer(),
              SessionCommandsNoop,
              SessionStream.layerSsr,
              WorkspaceQueriesSsr
            )
          )
        )
        expect(envsSsr.html).toContain("environments-page")
      })
  )

  it.effect(
    "isolates team/project environments from Personal context and switches environments across team & project changes",
    () =>
      Effect.gen(function*() {
        const grapheneTeam: TeamSummary = {
          id: "team_graphene",
          name: "Graphene Grotto",
          slug: "graphene-grotto",
          description: "Shared Graphene Grotto workspace",
          plan: "pro",
          status: "active",
          ownerAccountId: "acct_chris",
          role: "owner",
          memberCount: 2,
          projectCount: 2,
          defaultModel: null,
          defaultEnvironmentId: null,
          allowGuestAccess: false,
          createdAtMs: 1000,
          updatedAtMs: 2000
        }
        const grapheneEnv: SandboxEnvironment = {
          id: "env_graphene_grotto",
          // Simulate legacy Convex doc where teamId was unset AND isDefault stole true
          name: "Graphene Grotto",
          description: "3-repo Graphene workspace",
          image: DEFAULT_SANDBOX_IMAGE,
          repos: [
            { slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" },
            { slug: "OpenAgentsInc/SPLICEBOTS", ref: "main", dir: "SPLICEBOTS" },
            { slug: "OpenAgentsInc/cakbags", ref: "main", dir: "cakbags" }
          ],
          setupCommand: "",
          isDefault: true,
          builtIn: false,
          updatedAtMs: 5000
        }
        const grapheneSubEnv: SandboxEnvironment = {
          id: "env_graphene_api",
          teamId: "team_graphene",
          name: "Graphene API Only",
          description: "Single-repo backend env",
          image: DEFAULT_SANDBOX_IMAGE,
          repos: [{ slug: "OpenAgentsInc/SPLICEBOTS", ref: "main", dir: "SPLICEBOTS" }],
          setupCommand: "",
          isDefault: false,
          builtIn: false,
          updatedAtMs: 4000
        }
        const personalCustomEnv: SandboxEnvironment = {
          id: "env_personal_lab",
          name: "Personal Lab",
          description: "Private sandbox",
          image: DEFAULT_SANDBOX_IMAGE,
          repos: [{ slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" }],
          setupCommand: "",
          isDefault: false,
          builtIn: false,
          updatedAtMs: 3000
        }

        // Pure helper checks: even when Convex only returned Graphene Grotto (built-ins missing),
        // Personal strictly restores OpenAgents Fullstack and excludes Graphene Grotto.
        const ensured = ensureBuiltInEnvironments([grapheneEnv], 0)
        expect(ensured.some((e) => e.id === DEFAULT_ENV_ID)).toBe(true)

        const personalScoped = filterEnvironmentsForContext({
          environments: [grapheneEnv, grapheneSubEnv, personalCustomEnv],
          activeTeamId: null,
          teams: [grapheneTeam]
        })
        expect(personalScoped.some((e) => e.id === DEFAULT_ENV_ID)).toBe(true)
        expect(personalScoped.some((e) => e.id === "env_personal_lab")).toBe(true)
        expect(personalScoped.some((e) => e.id === "env_graphene_grotto")).toBe(false)
        expect(personalScoped.some((e) => e.id === "env_graphene_api")).toBe(false)

        const personalResolved = resolveActiveEnvironment({
          environments: [grapheneEnv, grapheneSubEnv, personalCustomEnv],
          activeEnvId: "env_graphene_grotto", // stale out-of-scope override must be ignored
          activeTeam: null,
          activeProject: null,
          teams: [grapheneTeam]
        })
        expect(personalResolved.id).toBe(DEFAULT_ENV_ID)
        expect(personalResolved.name).toBe("Empty Workspace")

        const teamResolved = resolveActiveEnvironment({
          environments: [grapheneEnv, grapheneSubEnv, personalCustomEnv],
          activeEnvId: null,
          activeTeam: grapheneTeam,
          activeProject: null,
          teams: [grapheneTeam]
        })
        expect(teamResolved.id).toBe("env_graphene_grotto")

        // Play UI end-to-end check: Personal -> /environments -> Team -> Project -> Personal
        const projA: ProjectRecord = {
          id: "prj_graphene_a",
          accountId: "acct_chris",
          teamId: "team_graphene",
          name: "Graphene Core",
          slug: "graphene-core",
          description: "Main team project",
          githubRepo: "",
          repos: [],
          instructions: "",
          defaultEnvironmentId: "env_graphene_grotto",
          defaultModel: null,
          defaultTools: [],
          visibility: "team",
          pinned: true,
          archived: false,
          createdByAccountId: "acct_chris",
          createdAtMs: 1000,
          updatedAtMs: 2000
        }
        const projB: ProjectRecord = {
          ...projA,
          id: "prj_graphene_b",
          name: "Graphene API",
          slug: "graphene-api",
          defaultEnvironmentId: "env_graphene_api"
        }

        const savedEnvs: Array<{ name: string; teamId: string | null | undefined }> = []
        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: "/chat" }),
          TestHost.layer(),
          SessionCommandsNoop,
          SaveEnvironmentCommand.toLayer((args) => {
            savedEnvs.push({ name: args.name, teamId: args.teamId })
            return Effect.succeed(SaveEnvironmentAck.Saved({ id: "env_created_scoped" }))
          }),
          SessionStream.toLayer(({ sessionId }) => Stream.succeed(sampleSnapshot(sessionId))),
          WorkspaceQueriesSsr,
          AuthStatusQuery.toLayer(() =>
            Effect.succeed({
              checked: true,
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              authRequired: false,
              workosEnabled: true,
              accountId: "acct_alice",
              label: "Alice",
              email: "alice@openagents.com",
              githubConnected: true,
              githubNeedsReauth: false,
              githubLogin: "alice",
              githubScopes: []
            })
          ),
          EnvironmentsQuery.toLayer(() =>
            Effect.succeed({
              // Deliberately omit built-ins from query payload to prove recovery of OpenAgents Fullstack
              environments: [grapheneEnv, grapheneSubEnv, personalCustomEnv],
              cachedRepos: ["OpenAgentsInc/openagents", "OpenAgentsInc/openagents.com"]
            })
          ),
          TeamsQuery.toLayer(() =>
            Effect.succeed({
              teams: [grapheneTeam],
              pendingInvitations: []
            })
          ),
          TeamDetailsQuery.toLayer(() => Effect.succeed(null)),
          ProjectsQuery.toLayer(({ teamId }) =>
            Stream.succeed({
              projects: teamId === "team_graphene" ? [projA, projB] : []
            })
          ),
          ConversationsStreamQuery.toLayer(() => Stream.succeed({ conversations: [] }))
        )

        globalThis.localStorage?.clear()
        const textOf = (node: TestHost.TestNode): string => {
          if (node._tag === "Text") return node.text
          if (node._tag !== "Element") return ""
          return node.children.map(textOf).join("")
        }
        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("50 millis")

          // 1. In Personal context: Composer shows Empty Workspace (0 repos), NEVER Graphene Grotto
          yield* play.expect(Locator.testId("environment-picker-btn")).toExist()
          const personalEnvText = textOf(play.root.get(Locator.testId("environment-picker-btn")))
          expect(personalEnvText).toContain("Empty Workspace")
          expect(personalEnvText).not.toContain("Graphene Grotto")

          // 2. Open /environments in Personal via the bottom-left account flyout: Graphene Grotto cards are NOT shown
          yield* play.expect(Locator.testId("header-environments-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("rail-teams-btn")).toBeAbsent()
          yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
          yield* TestClock.adjust("30 millis")
          yield* play.click(Locator.testId("account-menu-item-environments"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId(`environments-map-node-env:${DEFAULT_ENV_ID}`)).toExist()
          yield* play.expect(Locator.testId("environments-map-node-env:env_personal_lab")).toExist()
          yield* play.expect(Locator.testId("environments-map-node-env:env_graphene_grotto")).toBeAbsent()
          yield* play.expect(Locator.testId("environments-map-node-env:env_graphene_api")).toBeAbsent()

          // 3. Switch to Graphene Grotto team via /teams from the bottom-left account flyout
          yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
          yield* TestClock.adjust("30 millis")
          yield* play.click(Locator.testId("account-menu-item-teams"))
          yield* TestClock.adjust("40 millis")
          yield* play.click(Locator.testId("team-map-node-team:team_graphene"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(
            Locator.inside(
              Locator.testId("team-map-inspector"),
              Locator.className("oa-inspector-card-action")
            )
          )
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("back-to-chat-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("rail-home-btn")).toExist()
          yield* play.click(Locator.testId("sidebar-new-chat"))
          yield* TestClock.adjust("40 millis")

          // Composer automatically switches to Graphene Grotto (3 repos)
          yield* play.expect(Locator.testId("environment-picker-btn")).toExist()
          const teamEnvText = textOf(play.root.get(Locator.testId("environment-picker-btn")))
          expect(teamEnvText).toContain("Graphene Grotto")
          // The repo count sits beside the folder chip, not inside it.
          expect(textOf(play.root.get(Locator.testId("oa-composer-subbar")))).toContain("3 repos")

          // 4. Open /environments inside Graphene Grotto team: shows team envs, hides Personal Lab,
          //    and creating a new environment scopes it to team_graphene
          yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
          yield* TestClock.adjust("30 millis")
          yield* play.click(Locator.testId("account-menu-item-environments"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("environments-map-node-env:env_graphene_grotto")).toExist()
          yield* play.expect(Locator.testId("environments-map-node-env:env_graphene_api")).toExist()
          yield* play.expect(Locator.testId("environments-map-node-env:env_personal_lab")).toBeAbsent()
          yield* play.click(Locator.testId("env-add"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("env-new-btn"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("env-form")).toExist()
          yield* play.click(Locator.testId("env-save-btn"))
          yield* TestClock.adjust("30 millis")
          expect(savedEnvs).toHaveLength(1)
          expect(savedEnvs[0]?.teamId).toBe("team_graphene")

          // 5. Switch to Project B (Graphene API) -> environment switches to Graphene API Only
          yield* play.click(Locator.testId("sidebar-projects-menu"))
          yield* play.click(Locator.testId("sidebar-project-prj_graphene_b"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("back-to-chat-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("rail-home-btn")).toExist()
          yield* play.click(Locator.testId("sidebar-new-chat"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("environment-picker-btn")).toExist()
          const projBEnvText = textOf(play.root.get(Locator.testId("environment-picker-btn")))
          expect(projBEnvText).toContain("Graphene API Only")

          // 6. Switch back to Personal -> clears project/team env and restores Empty Workspace
          yield* play.click(Locator.testId("sidebar-account-menu-trigger"))
          yield* TestClock.adjust("30 millis")
          yield* play.click(Locator.testId("account-menu-item-teams"))
          yield* TestClock.adjust("40 millis")
          yield* play.click(Locator.testId("team-map-node-personal"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(
            Locator.inside(
              Locator.testId("team-map-inspector"),
              Locator.className("oa-inspector-card-action")
            )
          )
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("back-to-chat-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("rail-home-btn")).toExist()
          yield* play.click(Locator.testId("sidebar-new-chat"))
          yield* TestClock.adjust("40 millis")
          yield* play.expect(Locator.testId("environment-picker-btn")).toExist()
          const backPersonalEnvText = textOf(play.root.get(Locator.testId("environment-picker-btn")))
          expect(backPersonalEnvText).toContain("Empty Workspace")
          expect(backPersonalEnvText).not.toContain("Graphene Grotto")
        }).pipe(Effect.provide(testLayer))
      })
  )
})
