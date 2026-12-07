import { TestConfect as TestConfect_ } from "@confect/test"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Result } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { ProjectAccessDeniedError } from "../../confect/projects.spec"
import {
  InvalidTeamError,
  TeamAccessDeniedError
} from "../../confect/teams.spec"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { renderTeamMembershipEmail, TeamEmailService } from "../server/TeamEmailService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { parseAppProjectItem } from "../client/components/AppTeamsProjects.ts"
import type { ProjectRecord, TeamSummary } from "@openagentsinc/shared/teams-projects.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const modules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeConfectLayer = () =>
  TestConfect_.layer(confectSchema, convexSchema, modules)

const aliceIdentity = {
  subject: "acct_alice_tp",
  issuer: "https://openagents.com",
  email: "alice@openagents.com",
  sid: "sid_alice_tp",
  trust: "L2"
}

const bobIdentity = {
  subject: "acct_bob_tp",
  issuer: "https://openagents.com",
  email: "bob@openagents.com",
  sid: "sid_bob_tp",
  trust: "L2"
}

const carolIdentity = {
  subject: "acct_carol_tp",
  issuer: "https://openagents.com",
  email: "carol@openagents.com",
  sid: "sid_carol_tp",
  trust: "L1"
}

const expectFailure = <A, E>(result: Result.Result<A, E>): E => {
  const isFail = Result.isFailure(result)
  assert(isFail)
  return result.failure
}

describe("Teams & Projects (Confect Domain + REST API)", () => {
  it.layer(makeConfectLayer(), { buildPerTest: true })(
    "Confect teams, RBAC, email invitations, projects, and creator-agnostic team thread sharing",
    (test) => {
      test.effect(
        "creates teams, enforces RBAC/last-owner guard, supports invite/accept + direct add, and isolates Personal vs Team threads",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const alice = c.withIdentity(aliceIdentity)
            const bob = c.withIdentity(bobIdentity)
            const carol = c.withIdentity(carolIdentity)

            // 1. Alice creates a team
            const team = yield* alice.mutation(refs.public.teams.create, {
              name: "Core Engineering",
              description: "Shared OpenAgents engineering team",
              plan: "pro"
            })
            expect(team.name).toBe("Core Engineering")
            expect(team.slug).toBe("core-engineering")
            expect(team.role).toBe("owner")
            expect(team.memberCount).toBe(1)

            // Duplicate team name gets a unique slug suffix
            const team2 = yield* alice.mutation(refs.public.teams.create, {
              name: "Core Engineering"
            })
            expect(team2.slug).not.toBe(team.slug)
            expect(team2.slug.startsWith("core-engineering-")).toBe(true)

            // 2. Last owner cannot be demoted or removed
            const demoteLastOwner = yield* Effect.result(
              alice.mutation(refs.public.teams.updateMemberRole, {
                teamId: team.id,
                memberAccountId: aliceIdentity.subject,
                role: "admin"
              })
            )
            expect(expectFailure(demoteLastOwner)).toBeInstanceOf(InvalidTeamError)

            const removeLastOwner = yield* Effect.result(
              alice.mutation(refs.public.teams.removeMember, {
                teamId: team.id,
                memberAccountId: aliceIdentity.subject
              })
            )
            expect(expectFailure(removeLastOwner)).toBeInstanceOf(InvalidTeamError)

            // 3. Alice invites Bob (not yet in accounts table) -> creates pending invite
            const bobInviteOutcome = yield* alice.mutation(refs.public.teams.inviteMember, {
              teamId: team.id,
              email: "bob@openagents.com",
              role: "member"
            })
            expect(bobInviteOutcome.kind).toBe("invited")
            expect(bobInviteOutcome.invitation?.email).toBe("bob@openagents.com")
            expect(bobInviteOutcome.invitation?.role).toBe("member")

            // Bob sees pending invitation in teams:list and accepts it
            const bobBefore = yield* bob.query(refs.public.teams.list)
            expect(bobBefore.teams).toHaveLength(0)
            expect(bobBefore.pendingInvitations).toHaveLength(1)
            const joined = yield* bob.mutation(refs.public.teams.acceptInvitation, {
              inviteId: bobInviteOutcome.invitation!.id
            })
            expect(joined.id).toBe(team.id)
            expect(joined.role).toBe("member")
            expect(joined.memberCount).toBe(2)

            // 4. Carol creates her account profile first -> inviting Carol directly adds her as viewer!
            yield* carol.mutation(refs.public.accounts.upsertProfile, {
              displayName: "Carol Viewer"
            })
            const carolAdd = yield* alice.mutation(refs.public.teams.inviteMember, {
              teamId: team.id,
              email: "carol@openagents.com",
              role: "viewer"
            })
            expect(carolAdd.kind).toBe("added")
            expect(carolAdd.member?.role).toBe("viewer")

            // 5. Alice creates a team project (with multi-repo + instructions + defaults)
            const teamProject = yield* alice.mutation(refs.public.projects.upsert, {
              teamId: team.id,
              name: "Control Plane",
              description: "Effect v4 web + Convex backend",
              repos: [
                { slug: "OpenAgentsInc/openagents.com", ref: "main" },
                { slug: "OpenAgentsInc/openagents", ref: "main" }
              ],
              instructions: "Always run pnpm verify before pushing.",
              defaultModel: "google/gemini-4-neon",
              pinned: true
            })
            expect(teamProject.teamId).toBe(team.id)
            expect(teamProject.githubRepo).toBe("OpenAgentsInc/openagents.com")
            expect(teamProject.repos).toHaveLength(2)

            // Viewer (Carol) can read team projects, but CANNOT create or edit them
            const carolTeamProjects = yield* carol.query(refs.public.projects.list, {
              teamId: team.id
            })
            expect(carolTeamProjects).toHaveLength(1)
            const viewerWriteAttempt = yield* Effect.result(
              carol.mutation(refs.public.projects.upsert, {
                teamId: team.id,
                name: "Blocked Viewer Project"
              })
            )
            expect(expectFailure(viewerWriteAttempt)).toBeInstanceOf(ProjectAccessDeniedError)

            // Member (Bob) sees Alice's team project and its activity log
            const bobDetails = yield* bob.query(refs.public.projects.getDetails, {
              projectId: teamProject.projectId
            })
            expect(bobDetails?.project.name).toBe("Control Plane")
            expect(bobDetails?.activity.length).toBeGreaterThanOrEqual(1)

            // 6. Creator-agnostic team thread sharing + Personal isolation
            const teamConv = yield* alice.mutation(refs.public.conversations.ensure, {
              externalId: "cnv_team_shared_1",
              title: "Deploy Convex Prod",
              teamId: team.id,
              projectId: teamProject.projectId
            })
            expect(teamConv.teamId).toBe(team.id)
            expect(teamConv.projectId).toBe(teamProject.projectId)

            yield* alice.mutation(refs.public.events.appendEvent, {
              conversationId: teamConv.externalId,
              turnId: "trn_team_1",
              kind: "user_message",
              text: "Check GCP staging health",
              compute: "sandbox",
              model: "google/gemini-4-neon"
            })

            const personalConv = yield* alice.mutation(refs.public.conversations.ensure, {
              externalId: "cnv_alice_private_1",
              title: "Alice Private Scratchpad"
            })
            expect(personalConv.teamId).toBeUndefined()

            // Personal list shows ONLY Alice's personal conversation (no team leakage)
            const alicePersonalList = yield* alice.query(refs.public.conversations.list, {})
            expect(alicePersonalList.map((x) => x.externalId)).toEqual(["cnv_alice_private_1"])

            // Team list shows Alice's team conversation to BOTH Alice and Bob (creator-agnostic!)
            const bobTeamList = yield* bob.query(refs.public.conversations.list, {
              teamId: team.id,
              projectId: teamProject.projectId
            })
            expect(bobTeamList.map((x) => x.externalId)).toEqual(["cnv_team_shared_1"])

            // Bob can read Alice's team conversation snapshot & events seamlessly!
            const bobSnap = yield* bob.query(refs.public.snapshots.getSessionSnapshot, {
              conversationId: teamConv.externalId
            })
            expect(bobSnap.conversation?.title).toBe("Deploy Convex Prod")
            expect(bobSnap.events).toHaveLength(1)
            expect(bobSnap.events[0]!.text).toBe("Check GCP staging health")

            // Bob CANNOT read Alice's private conversation snapshot
            const bobPrivateSnap = yield* bob.query(refs.public.snapshots.getSessionSnapshot, {
              conversationId: personalConv.externalId
            })
            expect(bobPrivateSnap.conversation).toBeNull()

            // Non-admin Bob cannot update team settings
            const bobUpdateTeam = yield* Effect.result(
              bob.mutation(refs.public.teams.update, {
                teamId: team.id,
                name: "Hijacked"
              })
            )
            expect(expectFailure(bobUpdateTeam)).toBeInstanceOf(TeamAccessDeniedError)

            // Archive & restore project + verify threadCount & activity trail
            const archivedProj = yield* alice.mutation(refs.public.projects.setArchived, {
              projectId: teamProject.projectId,
              archived: true
            })
            expect(archivedProj.archived).toBe(true)
            const activeAfterArchive = yield* bob.query(refs.public.projects.list, {
              teamId: team.id
            })
            expect(activeAfterArchive).toHaveLength(0)
            const withArchived = yield* bob.query(refs.public.projects.list, {
              teamId: team.id,
              includeArchived: true
            })
            expect(withArchived).toHaveLength(1)

            // Carol leaves team on her own (self-leave allowed)
            const left = yield* carol.mutation(refs.public.teams.removeMember, {
              teamId: team.id,
              memberAccountId: carolIdentity.subject
            })
            expect(left).toBe(true)

            // 7. WorkOS (`wos_user_...`) identities pass RequireAccount and support direct targetAccountId provisioning
            const wosOwner = c.withIdentity({
              subject: "wos_user_01OWNER",
              issuer: "https://openagents.com",
              email: "owner@openagents.com",
              sid: "sid_wos_owner",
              trust: "L2"
            })
            const wosMember = c.withIdentity({
              subject: "wos_user_01MEMBER",
              issuer: "https://openagents.com",
              email: "member@openagents.com",
              sid: "sid_wos_member",
              trust: "L2"
            })
            const wosTeam = yield* wosOwner.mutation(refs.public.teams.create, {
              name: "WorkOS Shared Team"
            })
            const directAdd = yield* c.mutation(refs.internal.teams.inviteMemberInternal, {
              accountId: "wos_user_01OWNER",
              teamId: wosTeam.id,
              email: "member@openagents.com",
              role: "member",
              targetAccountId: "wos_user_01MEMBER",
              targetDisplayName: "Member User"
            })
            expect(directAdd.kind).toBe("added")
            expect(directAdd.member?.accountId).toBe("wos_user_01MEMBER")
            const wosProj = yield* wosOwner.mutation(refs.public.projects.upsert, {
              teamId: wosTeam.id,
              name: "Shared WorkOS Project"
            })
            // Create a personal default first, then create a team-scoped default environment
            yield* wosOwner.mutation(refs.public.environments.upsert, {
              envId: "env_openagents_default",
              name: "OpenAgents Fullstack",
              repos: [
                { slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" },
                { slug: "OpenAgentsInc/openagents.com", ref: "main", dir: "openagents.com" }
              ],
              isDefault: true
            })
            // Create a team-scoped environment and set it as default on team + project
            const teamEnv = yield* wosOwner.mutation(refs.public.environments.upsert, {
              envId: "env_wos_shared",
              teamId: wosTeam.id,
              name: "Shared Team Env",
              repos: [
                { slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" },
                { slug: "OpenAgentsInc/SPLICEBOTS", ref: "main", dir: "SPLICEBOTS" },
                { slug: "OpenAgentsInc/cakbags", ref: "main", dir: "cakbags" }
              ],
              isDefault: true
            })
            expect(teamEnv.teamId).toBe(wosTeam.id)
            expect(teamEnv.repos).toHaveLength(3)
            // Team default must NOT clobber Personal's default environment
            const ownerEnvsAfterTeamDefault = yield* wosOwner.query(refs.public.environments.list)
            expect(
              ownerEnvsAfterTeamDefault.find((e) => e.envId === "env_openagents_default")?.isDefault
            ).toBe(true)
            expect(
              ownerEnvsAfterTeamDefault.find((e) => e.envId === "env_wos_shared")?.isDefault
            ).toBe(true)

            const updatedTeam = yield* wosOwner.mutation(refs.public.teams.update, {
              teamId: wosTeam.id,
              settings: { defaultEnvironmentId: teamEnv.envId }
            })
            expect(updatedTeam.defaultEnvironmentId).toBe("env_wos_shared")

            const updatedProj = yield* wosOwner.mutation(refs.public.projects.upsert, {
              projectId: wosProj.projectId,
              teamId: wosTeam.id,
              name: "Shared WorkOS Project",
              defaultEnvironmentId: teamEnv.envId
            })
            expect(updatedProj.defaultEnvironmentId).toBe("env_wos_shared")

            // Team member automatically sees team defaultEnvironmentId and shared team environment
            const memberTeams = yield* wosMember.query(refs.public.teams.list)
            const memberTeam = memberTeams.teams.find((t) => t.id === wosTeam.id)
            expect(memberTeam?.defaultEnvironmentId).toBe("env_wos_shared")
            const memberEnvs = yield* wosMember.query(refs.public.environments.list)
            expect(memberEnvs.some((e) => e.envId === "env_wos_shared")).toBe(true)
            const memberEnvGet = yield* wosMember.query(refs.public.environments.get, {
              envId: "env_wos_shared"
            })
            expect(memberEnvGet?.repos).toHaveLength(3)
            const memberProjects = yield* wosMember.query(refs.public.projects.list, {
              teamId: wosTeam.id
            })
            expect(memberProjects.some((p) => p.projectId === wosProj.projectId)).toBe(true)
          })
      )
    }
  )

  it("serves full REST endpoints for Teams, Members, Invitations, Projects, and scoped Conversations", async () => {
    const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
    const serverLayer = Layer.mergeAll(
      SessionHub.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Auth.layerDev(),
            SessionEventStore.layerMemory,
            EnvironmentStore.layerMemory,
            TeamProjectStore.layerMemory,
            GitHubConnectionStore.layerMemory,
            WorkOSService.layerDisabled,
            WorkerBackend.layerUnattached()
          )
        )
      ),
      DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
      WorkspaceService.layerFromEnv,
      HttpServer.layerServices
    )

    const { handler, dispose } = HttpRouter.toWebHandler(
      ApiRoutes.pipe(Layer.provide(serverLayer))
    )

    try {
      // 1. Create team via POST /api/teams
      const createTeamRes = await handler(
        new Request("http://localhost/api/teams", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "Platform Team",
            description: "Cloud & Convex infra",
            plan: "pro"
          })
        })
      )
      expect(createTeamRes.status).toBe(201)
      const createdTeamBody = (await createTeamRes.json()) as { team: TeamSummary }
      expect(createdTeamBody.team.name).toBe("Platform Team")
      const teamId = createdTeamBody.team.id

      // 2. List teams via GET /api/teams
      const listTeamsRes = await handler(new Request("http://localhost/api/teams"))
      expect(listTeamsRes.status).toBe(200)
      const listTeamsBody = (await listTeamsRes.json()) as { teams: ReadonlyArray<TeamSummary> }
      expect(listTeamsBody.teams.some((t) => t.id === teamId)).toBe(true)

      // 3. Invite member via POST /api/teams/:id/members
      const inviteRes = await handler(
        new Request(`http://localhost/api/teams/${teamId}/members`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "teammate@openagents.com", role: "admin" })
        })
      )
      expect(inviteRes.status).toBe(201)
      const inviteBody = (await inviteRes.json()) as {
        kind: string
        invitation: { id: string } | null
      }
      expect(inviteBody.kind).toBe("invited")
      expect(inviteBody.invitation?.id).toBeTruthy()

      // 4. Create project inside team via POST /api/projects with multiple linked repos
      const createProjRes = await handler(
        new Request("http://localhost/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId,
            name: "Web UI",
            githubRepo: "OpenAgentsInc/openagents.com",
            repos: [
              { slug: "OpenAgentsInc/openagents.com" },
              { slug: "OpenAgentsInc/openagents" }
            ],
            instructions: "Use @effect/ui and src/ui/ tokens only."
          })
        })
      )
      expect(createProjRes.status).toBe(200)
      const createdProjBody = (await createProjRes.json()) as { project: ProjectRecord }
      const projectId = createdProjBody.project.id
      expect(createdProjBody.project.teamId).toBe(teamId)
      expect(createdProjBody.project.repos.map((r) => r.slug)).toEqual([
        "OpenAgentsInc/openagents.com",
        "OpenAgentsInc/openagents"
      ])
      const parsedBare = parseAppProjectItem(createdProjBody.project)
      expect(parsedBare?.repos).toEqual([
        "OpenAgentsInc/openagents.com",
        "OpenAgentsInc/openagents"
      ])

      // 5. Create scoped conversation & filter via GET /api/v1/conversations?teamId=&projectId=
      const createConvRes = await handler(
        new Request("http://localhost/api/v1/conversations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: "Ship Teams & Projects UI",
            teamId,
            projectId
          })
        })
      )
      expect(createConvRes.status).toBe(201)

      const filteredConvsRes = await handler(
        new Request(
          `http://localhost/api/v1/conversations?teamId=${encodeURIComponent(teamId)}&projectId=${encodeURIComponent(projectId)}`
        )
      )
      expect(filteredConvsRes.status).toBe(200)
      const filteredBody = (await filteredConvsRes.json()) as {
        conversations: ReadonlyArray<{ title: string; teamId?: string; projectId?: string }>
      }
      expect(filteredBody.conversations).toHaveLength(1)
      expect(filteredBody.conversations[0]!.title).toBe("Ship Teams & Projects UI")

      // Personal list does not include the team conversation
      const personalConvsRes = await handler(new Request("http://localhost/api/v1/conversations"))
      const personalBody = (await personalConvsRes.json()) as {
        conversations: ReadonlyArray<{ title: string }>
      }
      expect(personalBody.conversations.some((c) => c.title === "Ship Teams & Projects UI")).toBe(
        false
      )

      // 6. Archive & delete project via PATCH / DELETE /api/projects/:id
      const archiveRes = await handler(
        new Request(`http://localhost/api/projects/${projectId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ archived: true })
        })
      )
      expect(archiveRes.status).toBe(200)
      const delRes = await handler(
        new Request(`http://localhost/api/projects/${projectId}`, { method: "DELETE" })
      )
      expect(delRes.status).toBe(200)
    } finally {
      await dispose()
    }
  })

  it.layer(makeConfectLayer(), { buildPerTest: true })(
    "Multi-user shared team/project chat visibility, anti-shadowing on colliding externalId, and full collaboration",
    (test) => {
      test.effect(
        "resolves shared team chat even when older unrelated doc and empty personal shadow share externalId, and lets teammates collaborate seamlessly",
        () =>
          Effect.gen(function*() {
            const c = yield* TestConfect
            const chrisId = "wos_user_01CHRIS_SHARED"
            const kikiId = "wos_user_01KIKI_SHARED"
            const viewerId = "wos_user_01VIEWER_SHARED"
            const outsiderId = "wos_user_01OUTSIDER_SHARED"

            const chris = c.withIdentity({
              subject: chrisId,
              issuer: "https://openagents.com",
              email: "chris@openagents.com",
              sid: "sid_chris_shared",
              trust: "L2"
            })
            const kiki = c.withIdentity({
              subject: kikiId,
              issuer: "https://openagents.com",
              email: "kikidesignsfun@gmail.com",
              sid: "sid_kiki_shared",
              trust: "L2"
            })
            const viewer = c.withIdentity({
              subject: viewerId,
              issuer: "https://openagents.com",
              email: "viewer@openagents.com",
              sid: "sid_viewer_shared",
              trust: "L1"
            })
            const outsider = c.withIdentity({
              subject: outsiderId,
              issuer: "https://openagents.com",
              email: "outsider@example.com",
              sid: "sid_outsider_shared",
              trust: "L1"
            })

            // 1. Reproduce exact prod collision: an older unrelated `acct_local_dev` row with externalId="demo"
            yield* c.mutation(refs.internal.snapshots.ensureConversationInternal, {
              accountId: "acct_local_dev",
              externalId: "demo",
              title: "Old Local Dev Scratchpad"
            })
            yield* c.mutation(refs.internal.snapshots.appendEventInternal, {
              accountId: "acct_local_dev",
              conversationId: "demo",
              turnId: "trn_local_dev_1",
              kind: "user_message",
              text: "SECRET_LOCAL_DEV_PROMPT",
              compute: "local",
              model: "local"
            })

            // 2. Chris creates shared team + project and adds Kiki (member) and Viewer (viewer)
            const team = yield* chris.mutation(refs.public.teams.create, {
              name: "Graphene Grotto"
            })
            yield* c.mutation(refs.internal.teams.inviteMemberInternal, {
              accountId: chrisId,
              teamId: team.id,
              email: "kikidesignsfun@gmail.com",
              role: "member",
              targetAccountId: kikiId,
              targetDisplayName: "Kiki"
            })
            yield* c.mutation(refs.internal.teams.inviteMemberInternal, {
              accountId: chrisId,
              teamId: team.id,
              email: "viewer@openagents.com",
              role: "viewer",
              targetAccountId: viewerId,
              targetDisplayName: "Viewer"
            })
            const project = yield* chris.mutation(refs.public.projects.upsert, {
              teamId: team.id,
              name: "SPLICEBOTS"
            })

            // 3. Chris creates a team/project chat whose externalId collides with "demo"
            yield* c.mutation(refs.internal.snapshots.ensureConversationInternal, {
              accountId: chrisId,
              externalId: "demo",
              teamId: team.id,
              projectId: project.projectId,
              title: "Can you start ideating on how Splicebots"
            })
            yield* c.mutation(refs.internal.snapshots.recordTurnStartInternal, {
              accountId: chrisId,
              turnId: "trn_chris_1",
              conversationId: "demo",
              request: { task: "Ideate on Splicebots", cwd: "/workspace/demo" },
              model: "google/gemini-4-neon",
              compute: "sandbox"
            })
            yield* c.mutation(refs.internal.snapshots.appendEventInternal, {
              accountId: chrisId,
              conversationId: "demo",
              turnId: "trn_chris_1",
              kind: "user_message",
              text: "Ideate on Splicebots",
              compute: "sandbox",
              model: "google/gemini-4-neon"
            })
            yield* c.mutation(refs.internal.snapshots.applySyncInternal, {
              accountId: chrisId,
              operation: "op_chris_done_1",
              conversation: "demo",
              turn: "trn_chris_1",
              compute: "sandbox",
              model: "google/gemini-4-neon",
              events: [{ kind: "completed", text: "Here are 5 Splicebots ideas!", stopReason: "finished" }]
            })

            // 4. Even if Kiki had a legacy empty personal shadow row with externalId="demo",
            //    anti-shadowing ranking MUST still resolve Chris's populated team chat!
            yield* c.mutation(refs.internal.snapshots.ensureConversationInternal, {
              accountId: "acct_kiki_shadow_test",
              externalId: "demo",
              title: ""
            })

            const kikiSnap = yield* kiki.query(refs.public.snapshots.getSessionSnapshot, {
              conversationId: "demo"
            })
            expect(kikiSnap.conversation?.title).toBe("Can you start ideating on how Splicebots")
            expect(kikiSnap.conversation?.teamId).toBe(team.id)
            expect(kikiSnap.events.map((e) => e.text)).toEqual([
              "Ideate on Splicebots",
              "Here are 5 Splicebots ideas!"
            ])
            expect(kikiSnap.events.some((e) => e.text.includes("SECRET_LOCAL_DEV"))).toBe(false)

            // Server bridge internal reads as Kiki MUST return Chris's exact conversation + events
            const kikiInternalConv = yield* c.query(
              refs.internal.snapshots.getConversationInternal,
              { accountId: kikiId, externalId: "demo" }
            )
            expect(kikiInternalConv?.title).toBe("Can you start ideating on how Splicebots")
            const kikiInternalEvents = yield* c.query(
              refs.internal.snapshots.listEventsInternal,
              { accountId: kikiId, conversationId: "demo", afterSeq: 0, limit: 100 }
            )
            expect(kikiInternalEvents).toHaveLength(2)
            expect(kikiInternalEvents[1]!.text).toBe("Here are 5 Splicebots ideas!")

            // Public events & turns queries as Kiki also work seamlessly
            const kikiPublicEvents = yield* kiki.query(refs.public.events.listEvents, {
              conversationId: "demo"
            })
            expect(kikiPublicEvents).toHaveLength(2)
            const kikiTurns = yield* kiki.query(refs.public.turns.listByConversation, {
              conversationId: "demo"
            })
            expect(kikiTurns).toHaveLength(1)
            expect(kikiTurns[0]!.turnId).toBe("trn_chris_1")

            // 5. Kiki collaborates by sending a follow-up turn (public + sandbox applySyncInternal + stop/checkpoint)
            yield* kiki.mutation(refs.public.turns.recordStart, {
              turnId: "trn_kiki_2",
              conversationId: "demo",
              request: { task: "Let's flesh out idea #2", cwd: "/workspace/demo" },
              model: "google/gemini-4-neon",
              compute: "sandbox"
            })
            yield* kiki.mutation(refs.public.events.appendEvent, {
              conversationId: "demo",
              turnId: "trn_kiki_2",
              kind: "user_message",
              text: "Let's flesh out idea #2",
              compute: "sandbox",
              model: "google/gemini-4-neon"
            })
            yield* kiki.mutation(refs.public.events.appendStreamDelta, {
              conversationId: "demo",
              turnId: "trn_kiki_2",
              kind: "text_delta",
              text: "Expanding idea #2 live..."
            })

            // Chris sees Kiki's live stream delta in real time!
            const chrisLiveSnap = yield* chris.query(refs.public.snapshots.getSessionSnapshot, {
              conversationId: "demo"
            })
            expect(chrisLiveSnap.streamDeltas.map((d) => d.text)).toEqual([
              "Expanding idea #2 live..."
            ])

            // Sandbox callback posts Kiki's completion via applySyncInternal (acting as kikiId)
            const kikiSyncRes = yield* c.mutation(refs.internal.snapshots.applySyncInternal, {
              accountId: kikiId,
              operation: "op_kiki_done_2",
              conversation: "demo",
              turn: "trn_kiki_2",
              compute: "sandbox",
              model: "google/gemini-4-neon",
              events: [{ kind: "completed", text: "Idea #2 full blueprint!", stopReason: "finished" }]
            })
            expect(kikiSyncRes.ok).toBe(true)

            // BOTH Chris and Kiki see ALL 4 messages in exact order!
            const chrisFinal = yield* chris.query(refs.public.snapshots.getSessionSnapshot, {
              conversationId: "demo"
            })
            const kikiFinal = yield* kiki.query(refs.public.snapshots.getSessionSnapshot, {
              conversationId: "demo"
            })
            expect(chrisFinal.events.map((e) => e.text)).toEqual([
              "Ideate on Splicebots",
              "Here are 5 Splicebots ideas!",
              "Let's flesh out idea #2",
              "Idea #2 full blueprint!"
            ])
            expect(kikiFinal.events.map((e) => e.text)).toEqual(
              chrisFinal.events.map((e) => e.text)
            )

            // Kiki can stop / query latest turn on the shared chat
            const kikiLatestTurn = yield* c.query(refs.internal.snapshots.getLatestTurnInternal, {
              accountId: kikiId,
              conversationId: "demo"
            })
            expect(kikiLatestTurn?.turnId).toBe("trn_kiki_2")

            // 6. Project-only creation (projectId without teamId) auto-inherits project's teamId
            const projOnlyConv = yield* c.mutation(
              refs.internal.snapshots.ensureConversationInternal,
              {
                accountId: chrisId,
                externalId: "cnv_proj_only_1",
                projectId: project.projectId,
                title: "Auto-inherited Team Thread"
              }
            )
            expect(projOnlyConv.teamId).toBe(team.id)
            const kikiProjList = yield* c.query(
              refs.internal.snapshots.listConversationsInternal,
              { accountId: kikiId, projectId: project.projectId }
            )
            expect(kikiProjList.some((x) => x.externalId === "cnv_proj_only_1")).toBe(true)

            // 7. Strict RBAC: Viewer can read, Outsider sees NOTHING
            const viewerSnap = yield* viewer.query(refs.public.snapshots.getSessionSnapshot, {
              conversationId: "demo"
            })
            expect(viewerSnap.events).toHaveLength(4)
            const viewerWrite = yield* Effect.result(
              viewer.mutation(refs.public.events.appendEvent, {
                conversationId: "demo",
                turnId: "trn_viewer_blocked",
                kind: "user_message",
                text: "Viewer should not write",
                compute: "sandbox",
                model: "google/gemini-4-neon"
              })
            )
            expect(viewerWrite._tag).toBe("Failure")

            const outsiderSnap = yield* outsider.query(refs.public.snapshots.getSessionSnapshot, {
              conversationId: "demo"
            })
            expect(outsiderSnap.conversation).toBeNull()
            expect(outsiderSnap.events).toHaveLength(0)

            const outsiderInternalEvents = yield* c.query(
              refs.internal.snapshots.listEventsInternal,
              { accountId: outsiderId, conversationId: "demo" }
            )
            expect(outsiderInternalEvents).toHaveLength(0)

            // 8. pruneEmptyShadowConversationInternal refuses to prune non-empty conversations
            const refusePrune = yield* c.mutation(
              refs.internal.snapshots.pruneEmptyShadowConversationInternal,
              { accountId: chrisId, externalId: "demo" }
            )
            expect(refusePrune.deleted).toBe(false)
            expect(refusePrune.reason).toBe("not_empty_shadow")
          })
      )
    }
  )

  it.effect(
    "SessionHub + SessionEventStore.layerMemory shares team chats across accounts and never creates shadow rows on passive snapshot reads",
    () =>
      Effect.gen(function*() {
        const layer = SessionHub.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              SessionEventStore.layerMemory,
              EnvironmentStore.layerMemory,
              TeamProjectStore.layerMemory,
              GitHubConnectionStore.layerMemory,
              WorkOSService.layerDisabled,
              WorkerBackend.layerUnattached()
            )
          )
        )

        yield* Effect.gen(function*() {
          const store = yield* SessionEventStore
          const hub = yield* SessionHub

          // Passive read of a brand-new session ID must NOT create an empty DB row
          const emptySnap = yield* hub.getSnapshot("brand-new-unused-id", {
            accountId: "wos_user_kiki"
          })
          expect(emptySnap.messages).toHaveLength(0)
          expect(yield* store.getConversation("wos_user_kiki", "brand-new-unused-id")).toBeNull()

          // Chris creates a team conversation and records a full turn
          yield* store.createConversation("wos_user_chris", {
            id: "shared-team-conv",
            title: "Splicebots Ideation",
            teamId: "team_grotto",
            projectId: "prj_splicebots"
          })
          yield* store.appendEvent("wos_user_chris", {
            conversation: "shared-team-conv",
            turn: "trn_1",
            event: { kind: "user_message", text: "Let's design Splicebots" },
            compute: "sandbox",
            model: "google/gemini-4-neon"
          })
          yield* store.appendEvent("wos_user_chris", {
            conversation: "shared-team-conv",
            turn: "trn_1",
            event: { kind: "completed", text: "Splicebots architecture ready!", stopReason: "finished" },
            compute: "sandbox",
            model: "google/gemini-4-neon"
          })

          // Kiki opens the shared conversation via SessionHub -> sees full history immediately!
          const kikiSnap = yield* hub.getSnapshot("shared-team-conv", {
            accountId: "wos_user_kiki"
          })
          expect(kikiSnap.title).toBe("Splicebots Ideation")
          expect(kikiSnap.messages).toHaveLength(2)
          expect(kikiSnap.messages[0]!.text).toBe("Let's design Splicebots")
          expect(kikiSnap.messages[1]!.text).toBe("Splicebots architecture ready!")

          // Kiki appends a follow-up -> Chris sees it too!
          yield* store.appendEvent("wos_user_kiki", {
            conversation: "shared-team-conv",
            turn: "trn_2",
            event: { kind: "user_message", text: "Add neon shaders!" },
            compute: "sandbox",
            model: "google/gemini-4-neon"
          })
          const chrisSnap = yield* hub.getSnapshot("shared-team-conv", {
            accountId: "wos_user_chris"
          })
          expect(chrisSnap.messages).toHaveLength(3)
          expect(chrisSnap.messages[2]!.text).toBe("Add neon shaders!")
        }).pipe(Effect.provide(layer))
      })
  )

  it.effect(
    "isolates Personal vs Team environments in EnvironmentStore and GET /api/environments?teamId=",
    () =>
      Effect.gen(function*() {
        const store = EnvironmentStore.makeMemory()
        const acct = "acct_scope_test"

        // Upsert a team-scoped environment marked as default
        const teamEnv = yield* store.upsert(acct, {
          id: "env_grotto",
          teamId: "team_grotto",
          name: "Graphene Grotto",
          repos: [
            { slug: "OpenAgentsInc/openagents", ref: "main", dir: "openagents" },
            { slug: "OpenAgentsInc/SPLICEBOTS", ref: "main", dir: "SPLICEBOTS" },
            { slug: "OpenAgentsInc/cakbags", ref: "main", dir: "cakbags" }
          ],
          isDefault: true
        })
        expect(teamEnv.teamId).toBe("team_grotto")
        expect(teamEnv.isDefault).toBe(true)

        // Personal default MUST remain Empty Workspace (env_empty, zero repos), never Graphene Grotto
        const personalDefault = yield* store.getDefault(acct, null)
        expect(personalDefault.id).toBe("env_empty")
        expect(personalDefault.name).toBe("Empty Workspace")
        expect(personalDefault.repos).toEqual([])
        expect(personalDefault.isDefault).toBe(true)

        // Team default resolves to Graphene Grotto
        const teamDefault = yield* store.getDefault(acct, "team_grotto")
        expect(teamDefault.id).toBe("env_grotto")

        // Scoped list queries strictly isolate Personal vs Team
        const personalList = yield* store.list(acct, { teamId: null })
        expect(personalList.some((e) => e.id === "env_empty")).toBe(true)
        expect(personalList.some((e) => e.id === "env_openagents_default")).toBe(false)
        expect(personalList.some((e) => e.id === "env_grotto")).toBe(false)

        const teamList = yield* store.list(acct, { teamId: "team_grotto" })
        expect(teamList[0]?.id).toBe("env_grotto")
        expect(teamList.some((e) => e.id === "env_empty")).toBe(true)

        // Moving back to Personal via teamId: null clears teamId cleanly
        const moved = yield* store.upsert(acct, {
          id: "env_grotto",
          teamId: null,
          name: "Graphene Grotto",
          repos: teamEnv.repos,
          isDefault: false
        })
        expect(moved.teamId).toBeUndefined()
      })
  )

  it("reaps 4-hour-old stale activeTurnId turns across /api/v1/usage/summary, /api/v1/control/sessions, and /api/v1/conversations", async () => {
    const storeApi = await Effect.runPromise(
      SessionEventStore.pipe(Effect.provide(SessionEventStore.layerMemory))
    )
    const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
    const serverLayer = Layer.mergeAll(
      SessionHub.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Auth.layerDev(),
            Layer.succeed(SessionEventStore, storeApi),
            EnvironmentStore.layerMemory,
            TeamProjectStore.layerMemory,
            GitHubConnectionStore.layerMemory,
            WorkOSService.layerDisabled,
            WorkerBackend.layerUnattached()
          )
        )
      ),
      DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
      WorkspaceService.layerFromEnv,
      HttpServer.layerServices
    )

    const { handler, dispose } = HttpRouter.toWebHandler(
      ApiRoutes.pipe(Layer.provide(serverLayer))
    )

    try {
      const nowMs = Date.now()
      const fourHoursAgo = nowMs - 4 * 60 * 60_000
      const devAcct = "acct_local_dev"

      // Seed one 4-hour-old zombie turn and one genuinely fresh running turn
      await Effect.runPromise(
        Effect.gen(function*() {
          yield* storeApi.recordTurnStart(devAcct, {
            id: "trn_zombie_4h",
            conversation: "conv_zombie_4h",
            request: { task: "Stuck task", cwd: "/workspace/conv_zombie_4h" },
            createdAtMs: fourHoursAgo
          })
          yield* storeApi.recordTurnStart(devAcct, {
            id: "trn_live_now",
            conversation: "conv_live_now",
            request: { task: "Fresh task", cwd: "/workspace/conv_live_now" },
            createdAtMs: nowMs - 10_000
          })
        })
      )

      // 1. /api/v1/usage/summary counts only the fresh turn (1 live, NOT 2) and reaps the 4h zombie
      const usageRes = await handler(new Request("http://localhost/api/v1/usage/summary"))
      expect(usageRes.status).toBe(200)
      const usageBody = (await usageRes.json()) as { activeRuns: number }
      expect(usageBody.activeRuns).toBe(1)

      // 2. /api/v1/control/sessions marks the 4h zombie idle and the fresh turn running
      const ctrlRes = await handler(new Request("http://localhost/api/v1/control/sessions"))
      expect(ctrlRes.status).toBe(200)
      const ctrlBody = (await ctrlRes.json()) as {
        sessions: ReadonlyArray<{ conversationId?: string; status: string }>
      }
      expect(ctrlBody.sessions.find((s) => s.conversationId === "conv_zombie_4h")?.status).toBe("idle")
      expect(ctrlBody.sessions.find((s) => s.conversationId === "conv_live_now")?.status).toBe("running")

      // 3. Reaping cleared activeTurnId durably in the store WITHOUT bumping updatedAtMs to "now"
      const storedAfter = await Effect.runPromise(storeApi.listConversations(devAcct))
      const zombieConv = storedAfter.find((c) => c.id === "conv_zombie_4h")
      const liveConv = storedAfter.find((c) => c.id === "conv_live_now")
      expect(zombieConv?.activeTurnId).toBeUndefined()
      expect(zombieConv?.updatedAtMs).toBe(fourHoursAgo)
      expect(liveConv?.activeTurnId).toBe("trn_live_now")
    } finally {
      await dispose()
    }
  })

  it("delivers Resend transactional emails for both pending team invitations and direct WorkOS member additions, and reports failures honestly", async () => {
    const resendPayloads: Array<Record<string, unknown>> = []
    let simulateProviderFailure = false

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      expect(url).toBe("https://api.resend.com/emails")
      const headers = new Headers(init?.headers)
      expect(headers.get("authorization")).toBe("Bearer re_test_key_123")
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      resendPayloads.push(parsed)
      if (simulateProviderFailure) {
        return new Response(JSON.stringify({ message: "Rate limit exceeded" }), {
          status: 429,
          headers: { "content-type": "application/json" }
        })
      }
      return new Response(JSON.stringify({ id: `email_${resendPayloads.length}` }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }

    const emailLayer = Layer.succeed(
      TeamEmailService,
      TeamEmailService.makeFromEnv(
        {
          RESEND_API_KEY: "re_test_key_123",
          OA_PUBLIC_ORIGIN: "https://openagents.com"
        },
        mockFetch
      )
    )

    const workosWithExistingUser = Layer.succeed(
      WorkOSService,
      WorkOSService.of({
        ...WorkOSService.makeDisabled(),
        enabled: true,
        clientId: "client_test",
        findUserByEmail: (email) =>
          email.trim().toLowerCase() === "chris@openagents.com"
            ? Effect.succeed({
                id: "user_existing_chris",
                email: "chris@openagents.com",
                firstName: "Christopher",
                lastName: "David",
                profilePictureUrl: null,
                organizationId: null
              })
            : Effect.succeed(null)
      })
    )

    const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
    const serverLayer = Layer.mergeAll(
      SessionHub.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Auth.layerDev(),
            SessionEventStore.layerMemory,
            EnvironmentStore.layerMemory,
            TeamProjectStore.layerMemory,
            GitHubConnectionStore.layerMemory,
            emailLayer,
            workosWithExistingUser,
            WorkerBackend.layerUnattached()
          )
        )
      ),
      DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
      WorkspaceService.layerFromEnv,
      HttpServer.layerServices
    )

    const { handler, dispose } = HttpRouter.toWebHandler(
      ApiRoutes.pipe(Layer.provide(serverLayer))
    )

    try {
      const createRes = await handler(
        new Request("https://openagents.com/api/teams", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Arena Hall", plan: "free" })
        })
      )
      expect(createRes.status).toBe(201)
      const { team } = (await createRes.json()) as { team: TeamSummary }

      // 1. Inviting a new/unregistered email sends an invitation email with deep link to /teams?tab=invitations&invite=<id>
      const inviteNewRes = await handler(
        new Request(`https://openagents.com/api/teams/${team.id}/members`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "newperson@arenahall.com", role: "admin" })
        })
      )
      expect(inviteNewRes.status).toBe(201)
      const inviteNewBody = (await inviteNewRes.json()) as {
        kind: string
        emailDelivered?: boolean
        invitation: { id: string } | null
      }
      expect(inviteNewBody.kind).toBe("invited")
      expect(inviteNewBody.emailDelivered).toBe(true)
      expect(resendPayloads).toHaveLength(1)
      expect(resendPayloads[0]!["from"]).toBe("OpenAgents <no-reply@openagents.com>")
      expect(resendPayloads[0]!["to"]).toEqual(["newperson@arenahall.com"])
      expect(String(resendPayloads[0]!["subject"])).toContain("Arena Hall")
      expect(String(resendPayloads[0]!["html"])).toContain(
        `https://openagents.com/teams?tab=invitations&amp;invite=${encodeURIComponent(inviteNewBody.invitation!.id)}`
      )

      // 2. Inviting an existing WorkOS/OpenAgents account adds them AND sends a membership notification email
      const addExistingRes = await handler(
        new Request(`https://openagents.com/api/teams/${team.id}/members`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "chris@openagents.com", role: "member" })
        })
      )
      expect(addExistingRes.status).toBe(201)
      const addExistingBody = (await addExistingRes.json()) as {
        kind: string
        emailDelivered?: boolean
        member: { accountId: string; email: string | null } | null
      }
      expect(addExistingBody.kind).toBe("added")
      expect(addExistingBody.emailDelivered).toBe(true)
      expect(addExistingBody.member?.accountId).toBe("wos_user_existing_chris")
      expect(resendPayloads).toHaveLength(2)
      expect(resendPayloads[1]!["to"]).toEqual(["chris@openagents.com"])
      expect(String(resendPayloads[1]!["subject"])).toContain("added you to Arena Hall")
      expect(String(resendPayloads[1]!["html"])).toContain(
        `https://openagents.com/teams?team=${encodeURIComponent(team.id)}`
      )

      // 3. Provider failure keeps invitation persisted (201) while reporting emailDelivered=false + emailError honestly
      simulateProviderFailure = true
      const failEmailRes = await handler(
        new Request(`https://openagents.com/api/teams/${team.id}/members`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "second@arenahall.com", role: "member" })
        })
      )
      expect(failEmailRes.status).toBe(201)
      const failEmailBody = (await failEmailRes.json()) as {
        kind: string
        emailDelivered?: boolean
        emailError?: string
      }
      expect(failEmailBody.kind).toBe("invited")
      expect(failEmailBody.emailDelivered).toBe(false)
      expect(failEmailBody.emailError).toContain("Rate limit exceeded")

      // 4. HTML & CR/LF sanitization check
      const escaped = renderTeamMembershipEmail({
        kind: "invited",
        recipientEmail: "bob@example.com",
        teamId: "team_1",
        teamName: "Evil\r\n<script>alert(1)</script>",
        role: "member",
        inviterLabel: "Alice\n<b>Admin</b>",
        inviterEmail: "alice@example.com",
        inviteId: "inv_123",
        origin: "https://openagents.com"
      })
      expect(escaped.subject).not.toContain("\r")
      expect(escaped.subject).not.toContain("\n")
      expect(escaped.html).not.toContain("<script>")
      expect(escaped.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
      expect(escaped.html).toContain('<meta name="color-scheme" content="dark">')
      expect(escaped.html).toContain("https://openagents.com/email/mark.png")
      expect(escaped.html).toContain("Accept invite")
      expect(escaped.html).not.toContain("text-transform")
      expect(escaped.html).not.toContain("Sign in")
      expect(escaped.text).toContain("Log in with bob@example.com within 7 days.")
      expect(escaped.text).toContain("https://openagents.com/teams?tab=invitations&invite=inv_123")
    } finally {
      await dispose()
    }
  })
})
