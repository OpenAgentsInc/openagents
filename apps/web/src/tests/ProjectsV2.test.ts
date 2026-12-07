// @vitest-environment happy-dom
import { TestConfect as TestConfect_ } from "@confect/test"
import { Router } from "effect/ui"
import { HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import { App } from "../client/App.ts"
import {
  AddLibraryCommentCommand,
  CommandAck,
  CoordinatorMessageAck,
  MergePullRequestCommand,
  PatchPullRequestCommand,
  RunRoutineNowCommand,
  SaveProjectAck,
  SaveProjectCommand,
  SendCoordinatorMessageCommand,
  SessionCommandsNoop,
  SpawnProjectThreadAck,
  SyncProjectPullRequestsCommand,
  ToggleConnectorCommand,
  UpdateProjectMemoryCommand
} from "../client/commands/SessionCommands.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  EnvironmentsQuery,
  ProjectsQuery,
  ProjectWorkspaceQuery,
  TeamsQuery,
  WorkspaceQueriesSsr
} from "../client/queries/WorkspaceQueries.ts"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { EnvironmentStore } from "../server/EnvironmentStore.ts"
import { GitHubConnectionStore } from "../server/GitHubConnectionStore.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { computeGitHubWebhookSignature } from "../server/GitHubWebhookService.ts"
import {
  parseCoordinatorTaskIntents,
  parseRoutineIntent,
  ProjectCoordinator
} from "../server/ProjectCoordinator.ts"
import {
  applyMemoryInstruction,
  ProjectWorkspaceStore
} from "../server/ProjectWorkspaceStore.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkOSService } from "../server/WorkOSContract.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { builtInEnvironments } from "@openagentsinc/shared/environments.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type {
  ProjectRecord,
  ProjectWorkspaceBundle
} from "@openagentsinc/shared/teams-projects.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

const makeHttpApp = () => {
  const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
  const baseStores = Layer.mergeAll(
    Auth.layerDev(),
    SessionEventStore.layerMemory,
    EnvironmentStore.layerMemory,
    GitHubConnectionStore.layerMemory,
    WorkOSService.layerDisabled,
    WorkerBackend.layerUnattached(),
    ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
  )
  const coreHub = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
  const serverLayer = Layer.mergeAll(
    ProjectCoordinator.layer.pipe(Layer.provideMerge(coreHub)),
    DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
    WorkspaceService.layerFromEnv,
    HttpServer.layerServices
  )
  return HttpRouter.toWebHandler(ApiRoutes.pipe(Layer.provide(serverLayer)))
}

const jsonReq = async (
  handler: (req: Request, context?: any) => Promise<Response>,
  method: string,
  path: string,
  body?: unknown
) => {
  const res = await handler(
    new Request(`http://localhost${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    })
  )
  const data = (await res.json().catch(() => ({}))) as Record<string, any>
  return { status: res.status, data }
}

const sampleSnapshot = (
  sessionId: string,
  overrides?: Partial<SessionSnapshot>
): SessionSnapshot => ({
  sessionId,
  seq: 1,
  status: "ready",
  activeTurn: 1,
  title: "Project Thread",
  cwd: "/workspace/openagents.com",
  model: "google/gemini-4-neon",
  messages: [],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null,
  ...overrides
})

const sampleWorkspaceBundle = (): ProjectWorkspaceBundle => {
  const project: ProjectRecord = {
    id: "prj_splice_v2",
    accountId: "acct_alice",
    teamId: "team_grotto",
    name: "SPLICEBOTS",
    slug: "splicebots",
    icon: "sparkles",
    description: "Multi-repo autonomous workspace",
    goal: "Ship 100% parity Projects v2 across openagents, SPLICEBOTS, and cakbags.",
    githubRepo: "OpenAgentsInc/SPLICEBOTS",
    repos: [
      { slug: "OpenAgentsInc/openagents", ref: "main" },
      { slug: "OpenAgentsInc/SPLICEBOTS", ref: "main" },
      { slug: "OpenAgentsInc/cakbags", ref: "main" }
    ],
    instructions: "Always run pnpm verify before merging.",
    coordinatorConversationId: "coord_prj_splice_v2",
    defaultEnvironmentId: null,
    defaultModel: "google/gemini-4-neon",
    coordinatorModel: "google/gemini-4-neon",
    coordinatorEffort: "low",
    threadModel: "google/gemini-4-neon",
    threadEffort: "medium",
    maxConcurrentThreads: 5,
    planBeforeStart: false,
    autoContinueOnLimitReset: true,
    paused: false,
    memoryDoc: "# Project Memory\n- Use pnpm everywhere\n- Keep UI strictly inside src/ui/",
    memoryUpdatedAtMs: 1_750_000_000_000,
    defaultTools: [],
    visibility: "team",
    pinned: true,
    archived: false,
    createdByAccountId: "acct_alice",
    createdAtMs: 1_740_000_000_000,
    updatedAtMs: 1_750_000_000_000
  }

  const pr1 = {
    id: "pr_openagents_42",
    projectId: project.id,
    conversationId: "thr_auth_fix",
    repoSlug: "OpenAgentsInc/openagents",
    prNumber: 42,
    title: "Fix WorkOS redirect preservation",
    url: "https://github.com/OpenAgentsInc/openagents/pull/42",
    branchName: "oa/fix-auth-redirect",
    status: "open" as const,
    additions: 124,
    deletions: 18,
    ciPassed: 4,
    ciInProgress: 1,
    ciFailed: 0,
    autoFixCi: true,
    autoMerge: false,
    createdAtMs: 1_750_000_000_000,
    updatedAtMs: 1_750_000_001_000
  }

  const pr2 = {
    id: "pr_splicebots_11",
    projectId: project.id,
    conversationId: "thr_game_loop",
    repoSlug: "OpenAgentsInc/SPLICEBOTS",
    prNumber: 11,
    title: "Add procedural arena seed selector",
    url: "https://github.com/OpenAgentsInc/SPLICEBOTS/pull/11",
    branchName: "oa/arena-seed-selector",
    status: "merged" as const,
    additions: 210,
    deletions: 35,
    ciPassed: 5,
    ciInProgress: 0,
    ciFailed: 0,
    autoFixCi: true,
    autoMerge: true,
    createdAtMs: 1_750_000_000_000,
    updatedAtMs: 1_750_000_002_000
  }

  return {
    project,
    coordinatorConversationId: "coord_prj_splice_v2",
    threads: [
      {
        conversationId: "thr_auth_fix",
        projectId: project.id,
        teamId: project.teamId,
        title: "Fix WorkOS auth redirect",
        branchName: "oa/fix-auth-redirect",
        executionTarget: "cloud",
        desktopHostId: null,
        triageState: "ready_for_review",
        triageSummary: "PR #42 opened and passing checks",
        blockedQuestion: null,
        progressDone: 3,
        progressTotal: 3,
        model: "google/gemini-4-neon",
        effort: "medium",
        artifactCount: 1,
        unread: true,
        prs: [pr1],
        createdAtMs: 1_750_000_000_000,
        updatedAtMs: 1_750_000_003_000
      },
      {
        conversationId: "thr_waiting_q",
        projectId: project.id,
        teamId: project.teamId,
        title: "Choose billing provider webhook",
        branchName: "oa/billing-webhook",
        executionTarget: "cloud",
        desktopHostId: null,
        triageState: "waiting_on_user",
        triageSummary: "Needs confirmation on retry backoff",
        blockedQuestion: "Should failed webhooks retry with exponential backoff?",
        progressDone: 1,
        progressTotal: 3,
        model: "google/gemini-4-neon",
        effort: "medium",
        artifactCount: 0,
        unread: true,
        prs: [],
        createdAtMs: 1_750_000_000_000,
        updatedAtMs: 1_750_000_004_000
      },
      {
        conversationId: "thr_game_loop",
        projectId: project.id,
        teamId: project.teamId,
        title: "Procedural arena seed selector",
        branchName: "oa/arena-seed-selector",
        executionTarget: "desktop",
        desktopHostId: "host_mbp",
        triageState: "resolved",
        triageSummary: "Pull request merged",
        blockedQuestion: null,
        progressDone: 4,
        progressTotal: 4,
        model: "google/gemini-4-neon",
        effort: "medium",
        artifactCount: 0,
        unread: false,
        prs: [pr2],
        createdAtMs: 1_750_000_000_000,
        updatedAtMs: 1_750_000_002_000
      }
    ],
    pullRequests: [pr1, pr2],
    libraryItems: [
      {
        id: "lib_arch_plan",
        projectId: project.id,
        kind: "artifact",
        folder: "Artifacts",
        title: "Architecture Plan.md",
        mimeType: "text/markdown",
        content: "# Architecture Plan\n\n- Coordinator runs at low effort\n- Threads isolate onto `oa/*` branches",
        summary: "Coordinator runs at low effort; threads isolate onto oa/* branches.",
        sourceConversationId: "thr_auth_fix",
        pinned: true,
        comments: [
          {
            id: "cmt_1",
            authorLabel: "Christopher",
            text: "Looks solid — ship it!",
            createdAtMs: 1_750_000_005_000
          }
        ],
        createdByAccountId: "acct_alice",
        createdAtMs: 1_750_000_000_000,
        updatedAtMs: 1_750_000_005_000
      }
    ],
    routines: [
      {
        id: "rtn_morning",
        projectId: project.id,
        name: "Morning CI & Sentry Triage",
        scheduleLabel: "Weekdays at 9:00 AM",
        cronExpression: "0 9 * * 1-5",
        timezone: "UTC",
        prompt: "Check Sentry for new spikes and summarize open PR checks.",
        enabled: true,
        lastRunAtMs: null,
        nextRunAtMs: 1_750_100_000_000,
        lastStatus: "scheduled",
        lastSpawnedConversationId: null,
        createdAtMs: 1_750_000_000_000,
        updatedAtMs: 1_750_000_000_000
      }
    ],
    connectors: [
      {
        id: "con_github_1",
        projectId: project.id,
        connectorSlug: "github",
        name: "GitHub",
        category: "Developer Tools",
        description: "Inspect PRs, issues, CI checks, and code reviews.",
        enabled: true,
        configJson: "{}",
        connectedAtMs: 1_750_000_000_000,
        updatedAtMs: 1_750_000_000_000
      }
    ],
    activity: [
      {
        projectId: project.id,
        teamId: project.teamId,
        actorAccountId: "acct_alice",
        action: "pr_opened",
        summary: "Opened PR #42 (OpenAgentsInc/openagents): Fix WorkOS redirect preservation",
        createdAtMs: 1_750_000_001_000
      }
    ],
    usage: {
      totalThreads: 3,
      workingThreads: 0,
      waitingThreads: 1,
      reviewThreads: 1,
      resolvedThreads: 1,
      openPrs: 1,
      mergedPrs: 1,
      artifactCount: 1,
      activeRoutines: 1,
      connectedServices: 1,
      totalTurns: 9
    }
  }
}

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const confectModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

import { setWebExtendedWorkspaceUiForTests } from "@openagentsinc/shared/workspace-flags.ts"

describe("Projects v2 — Coordinator, Multi-Repo Workspace & Parity Suite", () => {
  beforeEach(() => setWebExtendedWorkspaceUiForTests(true))
  afterEach(() => setWebExtendedWorkspaceUiForTests(null))
  it.effect(
    "persists Coordinator, Threads, multi-repo PRs, Library/Comments, Routines, Connectors & MEMORY.md in Confect tables with team sharing",
    () =>
      Effect.gen(function*() {
        const testConfect = yield* TestConfect
        const alice = testConfect.withIdentity({
          subject: "acct_alice_v2",
          issuer: "https://openagents.com",
          email: "alice@openagents.com",
          sid: "sid_alice_v2",
          tokenIdentifier: "https://openagents.com|acct_alice_v2"
        })
        const bob = testConfect.withIdentity({
          subject: "acct_bob_v2",
          issuer: "https://openagents.com",
          email: "bob@openagents.com",
          sid: "sid_bob_v2",
          tokenIdentifier: "https://openagents.com|acct_bob_v2"
        })

        const team = yield* alice.mutation(refs.public.teams.create, {
          name: "Graphene Grotto",
          description: "Shared studio team"
        })
        const inviteOut = yield* alice.mutation(refs.public.teams.inviteMember, {
          teamId: team.id,
          email: "bob@openagents.com",
          role: "member"
        })
        if (inviteOut.invitation !== null) {
          yield* bob.mutation(refs.public.teams.acceptInvitation, {
            inviteId: inviteOut.invitation.id
          })
        }

        const proj = yield* alice.mutation(refs.public.projects.upsert, {
          teamId: team.id,
          name: "SPLICEBOTS",
          icon: "sparkles",
          goal: "Ship multi-repo autonomous orchestration",
          repos: [
            { slug: "OpenAgentsInc/openagents", ref: "main" },
            { slug: "OpenAgentsInc/SPLICEBOTS", ref: "main" }
          ],
          coordinatorEffort: "low",
          threadEffort: "medium",
          maxConcurrentThreads: 6,
          planBeforeStart: true
        })
        expect(proj.coordinatorEffort).toBe("low")
        expect(proj.threadEffort).toBe("medium")
        expect(proj.maxConcurrentThreads).toBe(6)

        const UUID_RE =
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        expect(team.id).toMatch(UUID_RE)
        expect(proj.projectId).toMatch(UUID_RE)
        expect(proj.coordinatorConversationId).toMatch(UUID_RE)

        const coordId = yield* alice.mutation(refs.public.projectWorkspace.ensureCoordinator, {
          projectId: proj.projectId
        })
        expect(coordId).toBe(proj.coordinatorConversationId)
        expect(coordId).toMatch(UUID_RE)

        const thr = yield* alice.mutation(refs.public.projectWorkspace.spawnThread, {
          projectId: proj.projectId,
          title: "Fix sidebar badge",
          branchName: "oa/fix-sidebar-badge",
          triageState: "working"
        })
        expect(thr.externalId).toMatch(UUID_RE)
        expect(thr.branchName).toBe("oa/fix-sidebar-badge")

        const pr = yield* alice.mutation(refs.public.projectWorkspace.upsertPullRequest, {
          projectId: proj.projectId,
          conversationId: thr.externalId,
          repoSlug: "OpenAgentsInc/SPLICEBOTS",
          prNumber: 77,
          title: "Fix sidebar badge",
          additions: 45,
          deletions: 9,
          ciPassed: 3
        })
        expect(pr.prId).toMatch(UUID_RE)
        expect(pr.status).toBe("open")
        // Re-upserting same (repoSlug, prNumber) preserves its UUID without duplicating
        const prUpdated = yield* alice.mutation(refs.public.projectWorkspace.upsertPullRequest, {
          projectId: proj.projectId,
          conversationId: thr.externalId,
          repoSlug: "OpenAgentsInc/SPLICEBOTS",
          prNumber: 77,
          title: "Fix sidebar badge (v2)",
          ciPassed: 4
        })
        expect(prUpdated.prId).toBe(pr.prId)

        const lib = yield* bob.mutation(refs.public.projectWorkspace.upsertLibraryItem, {
          projectId: proj.projectId,
          kind: "artifact",
          title: "Release Checklist.md",
          content: "# Release Checklist\n- Verify prod Convex",
          sourceConversationId: thr.externalId,
          pinned: true
        })
        expect(lib.itemId).toMatch(UUID_RE)
        const commented = yield* alice.mutation(refs.public.projectWorkspace.addLibraryComment, {
          projectId: proj.projectId,
          itemId: lib.itemId,
          authorLabel: "Alice",
          text: "Ready to ship!"
        })
        expect(commented?.comments).toHaveLength(1)
        expect(commented?.comments[0]?.id).toMatch(UUID_RE)

        const rtn = yield* alice.mutation(refs.public.projectWorkspace.upsertRoutine, {
          projectId: proj.projectId,
          name: "Daily PR Sweep",
          scheduleLabel: "Daily at 9:00 AM",
          cronExpression: "0 9 * * *",
          prompt: "Check open PRs and CI"
        })
        expect(rtn.routineId).toMatch(UUID_RE)
        expect(rtn.enabled).toBe(true)

        const conn = yield* bob.mutation(refs.public.projectWorkspace.toggleConnector, {
          projectId: proj.projectId,
          connectorSlug: "sentry",
          enabled: true,
          name: "Sentry",
          category: "Observability",
          description: "Inspect production issues"
        })
        expect(conn.enabled).toBe(true)

        yield* alice.mutation(refs.public.projectWorkspace.updateMemory, {
          projectId: proj.projectId,
          memoryDoc: "# Memory\n- Always run pnpm verify"
        })

        // Team member Bob sees the full shared workspace bundle
        const wsBob = yield* bob.query(refs.public.projectWorkspace.getWorkspace, {
          projectId: proj.projectId
        })
        expect(wsBob).not.toBeNull()
        expect(wsBob?.threads).toHaveLength(1)
        expect(wsBob?.threads[0]?.triageState).toBe("ready_for_review")
        expect(wsBob?.pullRequests).toHaveLength(1)
        expect(wsBob?.libraryItems).toHaveLength(1)
        expect(wsBob?.routines).toHaveLength(1)
        expect(wsBob?.connectors).toHaveLength(1)
        expect(wsBob?.project.memoryDoc).toContain("pnpm verify")

        // Merging PR automatically transitions the linked thread to resolved
        yield* bob.mutation(refs.public.projectWorkspace.updatePullRequest, {
          projectId: proj.projectId,
          prId: pr.prId,
          status: "merged"
        })
        const wsAfterMerge = yield* alice.query(refs.public.projectWorkspace.getWorkspace, {
          projectId: proj.projectId
        })
        expect(wsAfterMerge?.threads[0]?.triageState).toBe("resolved")
      }).pipe(
        Effect.provide(TestConfect_.layer(confectSchema, convexSchema, confectModules))
      )
  )

  it.effect(
    "maintenance.migrateUserFacingIdsToUuids losslessly migrates legacy prefixed IDs to UUIDs, re-chains memoryEvents, and is idempotent",
    () =>
      Effect.gen(function*() {
        const testConfect = yield* TestConfect
        const alice = testConfect.withIdentity({
          subject: "acct_uuid_mig_alice",
          issuer: "https://openagents.com",
          email: "alice@openagents.com",
          sid: "sid_uuid_mig_alice",
          tokenIdentifier: "https://openagents.com|acct_uuid_mig_alice"
        })
        const UUID_RE =
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

        // Seed legacy prefixed records across projects, coordinator, thread, PR, library, routine, turn/events, and memory ledger
        const legacyProj = yield* alice.mutation(refs.public.projects.upsert, {
          projectId: "prj_legacy_001",
          name: "Legacy Project",
          coordinatorConversationId: "coord_prj_legacy_001"
        })
        expect(legacyProj.projectId).toBe("prj_legacy_001")

        const coordId = yield* alice.mutation(refs.public.projectWorkspace.ensureCoordinator, {
          projectId: "prj_legacy_001"
        })
        expect(coordId).toBe("coord_prj_legacy_001")

        yield* alice.mutation(refs.public.sync.applySync, {
          operation: "op_legacy_coord_1",
          conversation: "coord_prj_legacy_001",
          turn: "trn_legacy_1",
          title: "Legacy Coordinator",
          events: [
            { kind: "user_message", text: "Hello coordinator" },
            { kind: "completed", text: "Hi from coordinator" }
          ]
        })

        const legacyThr = yield* alice.mutation(refs.public.projectWorkspace.spawnThread, {
          projectId: "prj_legacy_001",
          externalId: "thr_legacy_001",
          title: "Legacy Thread"
        })
        expect(legacyThr.externalId).toBe("thr_legacy_001")

        yield* alice.mutation(refs.public.projectWorkspace.upsertPullRequest, {
          projectId: "prj_legacy_001",
          prId: "pr_legacy_42",
          conversationId: "thr_legacy_001",
          repoSlug: "OpenAgentsInc/openagents",
          prNumber: 42,
          title: "Legacy PR"
        })

        const legacyLib = yield* alice.mutation(refs.public.projectWorkspace.upsertLibraryItem, {
          projectId: "prj_legacy_001",
          itemId: "lib_legacy_001",
          kind: "artifact",
          title: "Spec.md",
          content: "# Spec",
          sourceConversationId: "thr_legacy_001"
        })
        expect(legacyLib.itemId).toBe("lib_legacy_001")

        yield* alice.mutation(refs.public.projectWorkspace.upsertRoutine, {
          projectId: "prj_legacy_001",
          routineId: "rtn_legacy_001",
          name: "Legacy Routine",
          prompt: "Check CI"
        })

        yield* alice.mutation(refs.public.memory.rememberFact, {
          scope: "project",
          ownerKey: "prj_legacy_001",
          key: "deploy_rule",
          text: "Always verify before merge",
          sourceConversationId: "thr_legacy_001"
        })

        // Dry run inspects without mutating
        const dryRes = yield* testConfect.mutation(
          refs.internal.maintenance.migrateUserFacingIdsToUuids,
          { dryRun: true }
        )
        expect(dryRes.dryRun).toBe(true)
        expect(dryRes.projectsMigrated).toBe(1)
        expect(dryRes.conversationsMigrated).toBe(2)
        expect(dryRes.turnsUpdated).toBe(1)
        expect(dryRes.turnEventsUpdated).toBe(2)

        // Real migration rewrites all IDs atomically
        const migRes = yield* testConfect.mutation(
          refs.internal.maintenance.migrateUserFacingIdsToUuids,
          {}
        )
        expect(migRes.dryRun).toBe(false)
        expect(migRes.projectsMigrated).toBe(1)
        expect(migRes.projectRewrites).toHaveLength(1)
        const newProjectId = migRes.projectRewrites[0]!.newId
        expect(newProjectId).toMatch(UUID_RE)

        // Verify workspace loads cleanly at the new UUID with ALL data intact and pure UUIDs
        const ws = yield* alice.query(refs.public.projectWorkspace.getWorkspace, {
          projectId: newProjectId
        })
        expect(ws).not.toBeNull()
        expect(ws!.project.projectId).toBe(newProjectId)
        expect(ws!.coordinatorConversationId).toMatch(UUID_RE)
        expect(ws!.threads).toHaveLength(1)
        expect(ws!.threads[0]!.externalId).toMatch(UUID_RE)
        expect(ws!.pullRequests).toHaveLength(1)
        expect(ws!.pullRequests[0]!.prId).toMatch(UUID_RE)
        expect(ws!.pullRequests[0]!.conversationId).toBe(ws!.threads[0]!.externalId)
        expect(ws!.libraryItems).toHaveLength(1)
        expect(ws!.libraryItems[0]!.itemId).toMatch(UUID_RE)
        expect(ws!.libraryItems[0]!.sourceConversationId).toBe(ws!.threads[0]!.externalId)
        expect(ws!.routines).toHaveLength(1)
        expect(ws!.routines[0]!.routineId).toMatch(UUID_RE)

        // Coordinator turns & events migrated losslessly
        const coordEvents = yield* alice.query(refs.public.events.listEvents, {
          conversationId: ws!.coordinatorConversationId
        })
        expect(coordEvents).toHaveLength(2)

        // Ghost empty conversations (lastEventSeq=0, blank title, no threadRole) must NEVER appear
        // in projectWorkspace.getWorkspace.threads, and cleanupEmptyDraftConversations purges them safely.
        yield* testConfect.mutation(refs.internal.snapshots.ensureConversationInternal, {
          accountId: "alice",
          externalId: "99999999-9999-4999-8999-999999999999",
          projectId: newProjectId,
          teamId: ws!.project.teamId,
          title: "",
          sourceDevice: "web",
          workspace: ""
        })
        const wsAfterGhost = yield* alice.query(refs.public.projectWorkspace.getWorkspace, {
          projectId: newProjectId
        })
        expect(wsAfterGhost!.threads).toHaveLength(1)
        expect(
          wsAfterGhost!.threads.some((t) => t.externalId === "99999999-9999-4999-8999-999999999999")
        ).toBe(false)

        const dryClean = yield* testConfect.mutation(
          refs.internal.maintenance.cleanupEmptyDraftConversations,
          { dryRun: true }
        )
        expect(dryClean.deletedCount).toBe(1)
        const realClean = yield* testConfect.mutation(
          refs.internal.maintenance.cleanupEmptyDraftConversations,
          { dryRun: false }
        )
        expect(realClean.deletedCount).toBe(1)
        const idempotentClean = yield* testConfect.mutation(
          refs.internal.maintenance.cleanupEmptyDraftConversations,
          { dryRun: false }
        )
        expect(idempotentClean.deletedCount).toBe(0)
        // Coordinator & real thread remain completely intact after cleanup
        const wsAfterClean = yield* alice.query(refs.public.projectWorkspace.getWorkspace, {
          projectId: newProjectId
        })
        expect(wsAfterClean!.threads).toHaveLength(1)
        expect(wsAfterClean!.coordinatorConversationId).toBe(ws!.coordinatorConversationId)

        // Memory ledger hash chain remains cryptographically valid under new project UUID
        const memVerify = yield* alice.query(refs.public.memory.verifyMemoryChain, {
          scope: "project",
          ownerKey: newProjectId
        })
        expect(memVerify.ok).toBe(true)
        expect(memVerify.checkedCount).toBe(1)

        // Second run is a 100% no-op (idempotent)
        const secondRun = yield* testConfect.mutation(
          refs.internal.maintenance.migrateUserFacingIdsToUuids,
          {}
        )
        expect(secondRun.projectsMigrated).toBe(0)
        expect(secondRun.conversationsMigrated).toBe(0)
        expect(secondRun.turnsUpdated).toBe(0)
        expect(secondRun.memoryEventsUpdated).toBe(0)
      }).pipe(
        Effect.provide(TestConfect_.layer(confectSchema, convexSchema, confectModules))
      )
  )
  it("parses rapid-fire multi-intent tasks, routines, and natural-language memory edits accurately", () => {
    const intents = parseCoordinatorTaskIntents(
      "1. Fix auth redirect loop\n2. Add dark mode toggle to navbar\n3. Write E2E tests for checkout"
    )
    expect(intents).toHaveLength(3)
    expect(intents[0]!.branchName).toBe("oa/fix-auth-redirect-loop")
    expect(intents[1]!.branchName).toBe("oa/add-dark-mode-toggle-to-navbar")

    expect(parseCoordinatorTaskIntents("What is the current status of this project?")).toHaveLength(0)

    const routine = parseRoutineIntent("Every weekday at 8:30am triage Sentry errors and summarize")
    expect(routine).not.toBeNull()
    expect(routine?.scheduleLabel).toBe("Weekdays at 8:30 AM")
    expect(routine?.cronExpression).toBe("30 8 * * 1-5")

    const every15m = parseRoutineIntent("Every 15 minutes check staging health and summarize any 5xx spikes")
    expect(every15m).not.toBeNull()
    expect(every15m?.scheduleLabel).toBe("Every 15 minutes")
    expect(every15m?.cronExpression).toBe("*/15 * * * *")

    const fridayDigest = parseRoutineIntent("Every Friday at 5pm summarize all merged PRs this week")
    expect(fridayDigest).not.toBeNull()
    expect(fridayDigest?.scheduleLabel).toBe("Fridays at 5:00 PM")
    expect(fridayDigest?.cronExpression).toBe("0 17 * * 5")

    const mem1 = applyMemoryInstruction(
      "# Project Memory\n- Use Yarn for installs\n- Deploy on Vercel",
      "Forget that we use Yarn for installs"
    )
    expect(mem1).not.toContain("Yarn")
    expect(mem1).toContain("Deploy on Vercel")

    const mem2 = applyMemoryInstruction(mem1, "Remember that we always run pnpm verify before PRs")
    expect(mem2).toContain("- we always run pnpm verify before PRs")
  })

  it("drives end-to-end REST Coordinator orchestration: parallel threads, preferences, memory, routines, PR merge, follow-up routing, and pause guard", async () => {
    const { handler, dispose } = makeHttpApp()
    try {
      // 1. Create a v2 project with maxConcurrentThreads=2
      const created = await jsonReq(handler, "POST", "/api/projects", {
        name: "SPLICEBOTS",
        icon: "sparkles",
        goal: "Ship Projects v2 parity",
        repos: [
          { slug: "OpenAgentsInc/openagents", ref: "main" },
          { slug: "OpenAgentsInc/SPLICEBOTS", ref: "main" }
        ],
        coordinatorEffort: "low",
        threadEffort: "medium",
        maxConcurrentThreads: 2
      })
      expect(created.status).toBe(200)
      const projectId: string = created.data.project.id
      expect(created.data.project.coordinatorEffort).toBe("low")
      expect(created.data.project.maxConcurrentThreads).toBe(2)

      // 2. Rapid-fire multi-intent dump spawns 3 isolated threads respecting concurrency limit (2 working + 1 idle)
      const multi = await jsonReq(handler, "POST", `/api/projects/${projectId}/coordinator/message`, {
        text: "1. Fix login callback\n2. Add arena selector\n3. Update README docs"
      })
      expect(multi.status).toBe(200)
      expect(multi.data.action).toBe("spawned_threads")
      expect(multi.data.spawnedThreadIds).toHaveLength(3)

      const ws1 = await jsonReq(handler, "GET", `/api/projects/${projectId}/workspace`)
      expect(ws1.status).toBe(200)
      expect(ws1.data.workspace.threads).toHaveLength(3)
      const workingCount = ws1.data.workspace.threads.filter((t: any) => t.triageState === "working").length
      const idleCount = ws1.data.workspace.threads.filter((t: any) => t.triageState === "idle").length
      expect(workingCount).toBe(2)
      expect(idleCount).toBe(1)

      // 3. Conversational working preferences update
      const prefRes = await jsonReq(handler, "POST", `/api/projects/${projectId}/coordinator/message`, {
        text: "Don't run more than 4 threads at once and always plan before starting"
      })
      expect(prefRes.status).toBe(200)
      expect(prefRes.data.action).toBe("updated_preferences")
      const projAfterPref = await jsonReq(handler, "GET", `/api/projects/${projectId}`)
      expect(projAfterPref.data.project.maxConcurrentThreads).toBe(4)
      expect(projAfterPref.data.project.planBeforeStart).toBe(true)

      // 4. Conversational MEMORY.md update + natural-language instruction API
      const memRes = await jsonReq(handler, "POST", `/api/projects/${projectId}/coordinator/message`, {
        text: "Remember that all UI controls live inside src/ui/"
      })
      expect(memRes.status).toBe(200)
      expect(memRes.data.action).toBe("updated_memory")

      const memEdit = await jsonReq(handler, "PUT", `/api/projects/${projectId}/memory`, {
        mode: "instruction",
        text: "Remember that Convex is our realtime database"
      })
      expect(memEdit.status).toBe(200)
      expect(memEdit.data.project.memoryDoc).toContain("src/ui/")
      expect(memEdit.data.project.memoryDoc).toContain("Convex")

      // 5. Conversational Routine creation + Run Now
      const rtnMsg = await jsonReq(handler, "POST", `/api/projects/${projectId}/coordinator/message`, {
        text: "Every morning at 9am check open PRs and run smoke tests"
      })
      expect(rtnMsg.status).toBe(200)
      expect(rtnMsg.data.action).toBe("created_routine")
      const routineId: string = rtnMsg.data.routineId
      expect(routineId).toBeTruthy()

      const runRes = await jsonReq(
        handler,
        "POST",
        `/api/projects/${projectId}/routines/${routineId}/run`
      )
      expect(runRes.status).toBe(200)
      expect(runRes.data.thread.title).toContain("(Routine)")

      // 6. Track PRs across 2 repos, toggle CI monitoring, then batch-merge via Coordinator
      const t0: string = multi.data.spawnedThreadIds[0]
      const t1: string = multi.data.spawnedThreadIds[1]
      const prA = await jsonReq(handler, "POST", `/api/projects/${projectId}/prs`, {
        conversationId: t0,
        repoSlug: "OpenAgentsInc/openagents",
        prNumber: 101,
        title: "Fix login callback",
        additions: 40,
        deletions: 5
      })
      const prB = await jsonReq(handler, "POST", `/api/projects/${projectId}/prs`, {
        conversationId: t1,
        repoSlug: "OpenAgentsInc/SPLICEBOTS",
        prNumber: 22,
        title: "Add arena selector",
        additions: 90,
        deletions: 12
      })
      expect(prA.status).toBe(201)
      expect(prB.status).toBe(201)

      const ciPatch = await jsonReq(
        handler,
        "PATCH",
        `/api/projects/${projectId}/prs/${prA.data.pr.id}`,
        { autoFixCi: true, autoMerge: true }
      )
      expect(ciPatch.status).toBe(200)
      expect(ciPatch.data.pr.autoMerge).toBe(true)

      const mergeMsg = await jsonReq(handler, "POST", `/api/projects/${projectId}/coordinator/message`, {
        text: "Go ahead and merge all open PRs"
      })
      expect(mergeMsg.status).toBe(200)
      expect(mergeMsg.data.action).toBe("merged_prs")
      expect(mergeMsg.data.mergedPrIds).toHaveLength(2)

      // 7. Implicit follow-up routing to waiting thread
      const t2: string = multi.data.spawnedThreadIds[2]
      await jsonReq(handler, "PATCH", `/api/projects/${projectId}/threads/${t2}`, {
        triageState: "waiting_on_user",
        blockedQuestion: "Include screenshots in README?"
      })
      const followUp = await jsonReq(handler, "POST", `/api/projects/${projectId}/coordinator/message`, {
        text: "Yes, include screenshots"
      })
      expect(followUp.status).toBe(200)
      expect(followUp.data.action).toBe("routed_followup")
      expect(followUp.data.routedThreadId).toBe(t2)

      // 8. Shared Library item + comment + Connectors
      const lib = await jsonReq(handler, "POST", `/api/projects/${projectId}/library`, {
        kind: "artifact",
        title: "Design Spec.md",
        content: "# Design Spec\n\nDetails here.",
        pinned: true
      })
      expect(lib.status).toBe(201)
      const cmt = await jsonReq(
        handler,
        "POST",
        `/api/projects/${projectId}/library/${lib.data.item.id}/comments`,
        { text: "Approved for v2" }
      )
      expect(cmt.status).toBe(200)
      expect(cmt.data.item.comments).toHaveLength(1)

      const conn = await jsonReq(handler, "PUT", `/api/projects/${projectId}/connectors/sentry`, {
        enabled: true
      })
      expect(conn.status).toBe(200)
      expect(conn.data.connector.enabled).toBe(true)
      expect(conn.data.connector.name).toBe("Sentry")

      // 9. Pause project blocks new coordinator spawns
      await jsonReq(handler, "PATCH", `/api/projects/${projectId}`, { paused: true })
      const pausedRes = await jsonReq(
        handler,
        "POST",
        `/api/projects/${projectId}/coordinator/message`,
        { text: "Fix the footer alignment" }
      )
      expect(pausedRes.status).toBe(200)
      expect(pausedRes.data.action).toBe("paused")
    } finally {
      await dispose()
    }
  })

  it.effect(
    "drives /projects/:id split-pane Coordinator, Overview triage, Thread detail CI popover, Artifact viewer, Routines, Connectors & 5-tab Settings modal",
    () =>
      Effect.gen(function*() {
        const bundle = sampleWorkspaceBundle()
        const sentCoordinatorMsgs: Array<string> = []
        const patchedPrs: Array<{ prId: string; status?: string | undefined; autoMerge?: boolean | undefined }> = []
        const mergedPrs: Array<string> = []
        const syncedProjects: Array<string> = []
        const postedComments: Array<{ itemId: string; text: string }> = []
        const ranRoutines: Array<string> = []
        const toggledConnectors: Array<{ slug: string; enabled: boolean }> = []
        const memoryUpdates: Array<{ mode: string; text: string }> = []
        const savedSettings: Array<{ name: string; goal?: string | undefined }> = []

        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: `/projects/${bundle.project.id}` }),
          TestHost.layer(),
          SessionCommandsNoop,
          SendCoordinatorMessageCommand.toLayer(({ text }) => {
            sentCoordinatorMsgs.push(text)
            return Effect.succeed(
              CoordinatorMessageAck.Handled({
                response: {
                  action: "spawned_threads",
                  coordinatorConversationId: bundle.coordinatorConversationId,
                  summary: "Spun up 2 parallel threads.",
                  spawnedThreadIds: ["thr_new_1", "thr_new_2"],
                  routedThreadId: null,
                  routineId: null,
                  mergedPrIds: []
                }
              })
            )
          }),
          PatchPullRequestCommand.toLayer(({ prId, status, autoMerge }) => {
            patchedPrs.push({ prId, status, autoMerge })
            return Effect.succeed(CommandAck.Ok())
          }),
          MergePullRequestCommand.toLayer(({ prId }) => {
            mergedPrs.push(prId)
            return Effect.succeed(CommandAck.Ok())
          }),
          SyncProjectPullRequestsCommand.toLayer(({ projectId }) => {
            syncedProjects.push(projectId)
            return Effect.succeed(CommandAck.Ok())
          }),
          AddLibraryCommentCommand.toLayer(({ itemId, text }) => {
            postedComments.push({ itemId, text })
            return Effect.succeed(CommandAck.Ok())
          }),
          RunRoutineNowCommand.toLayer(({ routineId }) => {
            ranRoutines.push(routineId)
            return Effect.succeed(
              SpawnProjectThreadAck.Spawned({ thread: bundle.threads[0]! })
            )
          }),
          ToggleConnectorCommand.toLayer(({ connectorSlug, enabled }) => {
            toggledConnectors.push({ slug: connectorSlug, enabled })
            return Effect.succeed(CommandAck.Ok())
          }),
          UpdateProjectMemoryCommand.toLayer(({ mode, text }) => {
            memoryUpdates.push({ mode, text })
            return Effect.succeed(SaveProjectAck.Saved({ project: bundle.project }))
          }),
          SaveProjectCommand.toLayer((args) => {
            savedSettings.push({ name: args.name, goal: args.goal })
            return Effect.succeed(SaveProjectAck.Saved({ project: bundle.project }))
          }),
          SessionStream.toLayer(({ sessionId }) => Stream.succeed(sampleSnapshot(sessionId))),
          WorkspaceQueriesSsr,
          TeamsQuery.toLayer(() => Effect.succeed({ teams: [], pendingInvitations: [], confirmed: true })),
          EnvironmentsQuery.toLayer(() =>
            Effect.succeed({
              environments: [...builtInEnvironments(1000)],
              cachedRepos: ["OpenAgentsInc/openagents", "OpenAgentsInc/openagents.com"]
            })
          ),
          ProjectsQuery.toLayer(() => Stream.succeed({ projects: [bundle.project] })),
          ProjectWorkspaceQuery.toLayer(() => Stream.succeed({ workspace: bundle }))
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("60 millis")

          // 1. Split-pane workspace renders Coordinator (standard OAComposer) + Overview + project header
          yield* play.expect(Locator.testId("project-workspace-page")).toExist()
          yield* play.expect(Locator.testId("project-coordinator-pane")).toExist()
          yield* play.expect(Locator.testId("project-overview-pane")).toExist()
          yield* play.expect(Locator.testId("prompt-input-group")).toExist()
          yield* play.expect(Locator.testId("workspace-header-title")).toHaveText("SPLICEBOTS")

          // 2. Send a multi-task message to the Coordinator (appears optimistically at 0ms)
          yield* play.type(Locator.testId("coordinator-composer-input"), "1. Fix login\n2. Add search")
          yield* play.click(Locator.testId("coordinator-send-btn"))
          yield* TestClock.adjust("30 millis")
          expect(sentCoordinatorMsgs).toContain("1. Fix login\n2. Add search")
          yield* play.expect(Locator.text("1. Fix login\n2. Add search")).toExist()
          yield* play.expect(Locator.text("[OpenAgents Project Coordinator")).toBeAbsent()
          yield* play.expect(Locator.text("Coordinator · low")).toBeAbsent()

          // 3. Triage buckets show Waiting on you + Ready for review + Resolved threads
          yield* play.expect(Locator.testId("overview-thread-card-thr_waiting_q")).toExist()
          yield* play.expect(Locator.testId("overview-thread-card-thr_auth_fix")).toExist()

          // 4. Drill into thread detail, open CI monitoring popover, toggle auto-merge, merge PR, go back
          yield* play.click(Locator.testId("triage-more-thr_auth_fix"))
          yield* play.click(Locator.testId("open-thread-btn-thr_auth_fix"))
          yield* TestClock.adjust("30 millis")
          yield* play.expect(Locator.testId("project-thread-detail-thr_auth_fix")).toExist()
          yield* play.expect(Locator.testId("thread-pr-footer")).toExist()
          yield* play.click(Locator.testId("thread-ci-monitoring-btn"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("ci-autofix-switch")).toExist()
          yield* play.click(Locator.testId("ci-automerge-switch"))
          yield* TestClock.adjust("20 millis")
          expect(patchedPrs.some((p) => p.prId === "pr_openagents_42" && p.autoMerge === true)).toBe(true)
          yield* play.click(Locator.testId("thread-merge-pr-btn"))
          yield* TestClock.adjust("20 millis")
          expect(mergedPrs).toContain("pr_openagents_42")
          yield* play.click(Locator.testId("thread-detail-back-btn"))
          yield* TestClock.adjust("20 millis")

          // 5. Switch Overview tabs: Pull requests (verify Sync PRs) -> Library (verify Upload + Artifact Viewer) -> Routines -> Connectors
          yield* play.click(Locator.testId("tab-prs"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("overview-pr-card-pr_openagents_42")).toExist()
          yield* play.expect(Locator.testId("overview-pr-card-pr_splicebots_11")).toExist()
          yield* play.click(Locator.testId("overview-sync-prs-btn"))
          yield* TestClock.adjust("20 millis")
          expect(syncedProjects).toContain(bundle.project.id)

          yield* play.click(Locator.testId("tab-library"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("library-upload-btn")).toExist()
          yield* play.click(Locator.testId("open-artifact-btn-lib_arch_plan"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("artifact-viewer-dialog")).toExist()
          yield* play.type(Locator.testId("artifact-comment-input"), "Add rollback note")
          yield* play.click(Locator.testId("artifact-comment-submit-btn"))
          yield* TestClock.adjust("20 millis")
          expect(postedComments).toContainEqual({ itemId: "lib_arch_plan", text: "Add rollback note" })
          // Close artifact dialog and verify Routines
          yield* play.click(Locator.testId("oa-dialog-close-btn"))
          yield* TestClock.adjust("20 millis")

          yield* play.click(Locator.testId("tab-routines"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("routine-card-rtn_morning")).toExist()
          yield* play.click(Locator.testId("routine-row-rtn_morning"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("routine-run-btn-rtn_morning"))
          yield* TestClock.adjust("20 millis")
          expect(ranRoutines).toContain("rtn_morning")

          // Back from spawned thread detail to tabs, test Connectors
          yield* play.click(Locator.testId("thread-detail-back-btn"))
          yield* TestClock.adjust("20 millis")
          // Connectors is behind the overview's `···`.
          yield* play.click(Locator.testId("overview-more"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("tab-connectors"))
          yield* TestClock.adjust("20 millis")
          yield* play.click(Locator.testId("connector-toggle-sentry"))
          yield* TestClock.adjust("20 millis")
          expect(toggledConnectors).toContainEqual({ slug: "sentry", enabled: true })

          // 6. Open the 4-tab Project Settings modal (General, Memory, Environment, Usage)
          yield* play.click(Locator.testId("workspace-header-menu"))
          yield* play.click(Locator.testId("open-project-settings-btn"))
          yield* TestClock.adjust("30 millis")
          yield* play.expect(Locator.testId("project-settings-modal")).toExist()
          yield* play.click(Locator.testId("project-settings-save-btn"))
          yield* TestClock.adjust("20 millis")
          expect(savedSettings.some((s) => s.name === "SPLICEBOTS")).toBe(true)

          yield* play.click(Locator.testId("tab-memory"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("memory-preview")).toExist()
          yield* play.type(Locator.testId("memory-instruction-input"), "Remember to check CI logs")
          yield* play.click(Locator.testId("memory-apply-btn"))
          yield* TestClock.adjust("20 millis")
          expect(memoryUpdates).toContainEqual({
            mode: "instruction",
            text: "Remember to check CI logs"
          })

          yield* play.click(Locator.testId("tab-usage"))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.text("Total Turns")).toExist()

          // Raw project data sits in the Usage tab's Advanced fold
          yield* play.expect(Locator.testId("project-settings-debug-pre")).toBeAbsent()
          yield* play.click(Locator.inside(Locator.testId("advanced-usage"), Locator.className("oa-advanced-trigger")))
          yield* TestClock.adjust("20 millis")
          yield* play.expect(Locator.testId("project-settings-debug-pre")).toExist()
        }).pipe(Effect.provide(testLayer))

        // 7. SSR of /projects/:id succeeds cleanly
        const workspaceSsr = yield* ssr(App, Router.props(AppRoute)).pipe(
          Effect.provide(
            Layer.mergeAll(
              Router.memory({ routes: AppRoute, url: "/projects/prj_splice_v2" }),
              TestHost.layer(),
              SessionCommandsNoop,
              SessionStream.layerSsr,
              WorkspaceQueriesSsr
            )
          )
        )
        expect(workspaceSsr.html).toContain("toggle-project-overview-btn")
      })
  )

  it("wires real GitHub PR create/sync/merge, library binary/text uploads + blob download, and internal scheduled routines tick end-to-end", async () => {
    const ghCalls: Array<{ method: string; url: string }> = []
    let allowMerge = false
    const mockGitHubFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      const method = (init?.method ?? "GET").toUpperCase()
      ghCalls.push({ method, url })

      if (method === "POST" && url.endsWith("/repos/OpenAgentsInc/SPLICEBOTS/pulls")) {
        return new Response(
          JSON.stringify({
            number: 88,
            title: "Ship real GitHub PR lifecycle",
            html_url: "https://github.com/OpenAgentsInc/SPLICEBOTS/pull/88",
            state: "open",
            draft: false,
            merged: false,
            mergeable: true,
            mergeable_state: "clean",
            additions: 140,
            deletions: 22,
            head: { ref: "oa/github-pr-lifecycle", sha: "deadbeef88" },
            base: { ref: "main" }
          }),
          { status: 201, headers: { "content-type": "application/json" } }
        )
      }
      if (method === "GET" && url.endsWith("/repos/OpenAgentsInc/SPLICEBOTS/pulls/88")) {
        return new Response(
          JSON.stringify({
            number: 88,
            title: "Ship real GitHub PR lifecycle",
            html_url: "https://github.com/OpenAgentsInc/SPLICEBOTS/pull/88",
            state: "open",
            draft: false,
            merged: false,
            mergeable: true,
            mergeable_state: "clean",
            additions: 155,
            deletions: 30,
            head: { ref: "oa/github-pr-lifecycle", sha: "deadbeef88" },
            base: { ref: "main" }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (method === "GET" && url.includes("/pulls/88/reviews")) {
        return new Response(
          JSON.stringify([{ user: { login: "alice" }, state: "APPROVED", submitted_at: "2026-11-28T23:00:00Z" }]),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (method === "GET" && url.includes("/commits/deadbeef88/check-runs")) {
        return new Response(
          JSON.stringify({
            check_runs: [
              { name: "typecheck", status: "completed", conclusion: "success", html_url: "https://github.com/checks/1" },
              { name: "unit-tests", status: "completed", conclusion: "success", html_url: "https://github.com/checks/2" }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (method === "PUT" && url.endsWith("/repos/OpenAgentsInc/SPLICEBOTS/pulls/88/merge")) {
        if (!allowMerge) {
          return new Response(
            JSON.stringify({ message: "Required status check \"ci/build\" is failing." }),
            { status: 405, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(
          JSON.stringify({ merged: true, sha: "mergedsha88", message: "Pull Request successfully merged" }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      return new Response(JSON.stringify({ message: `Unhandled mock GitHub route ${method} ${url}` }), {
        status: 404,
        headers: { "content-type": "application/json" }
      })
    }

    const ghStore = GitHubConnectionStore.makeMemory()
    await Effect.runPromise(
      ghStore.save("acct_local_dev", {
        token: "gho_test_projects_runtime_token",
        login: "alice",
        name: "Alice",
        email: "alice@openagents.com",
        scopes: ["repo", "read:user"]
      })
    )

    const syncLayer = Layer.sync(SyncTokenService, () => SyncTokenService.makeEphemeral())
    const baseStores = Layer.mergeAll(
      Auth.layerDev(),
      SessionEventStore.layerMemory,
      EnvironmentStore.layerMemory,
      Layer.succeed(GitHubConnectionStore, ghStore),
      WorkOSService.layerDisabled,
      WorkerBackend.layerUnattached(),
      ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(TeamProjectStore.layerMemory))
    )
    const withGhPr = GitHubPrService.layerWith({ fetchImpl: mockGitHubFetch }).pipe(
      Layer.provideMerge(baseStores)
    )
    const coreHub = SessionHub.layer.pipe(Layer.provideMerge(withGhPr))
    const serverLayer = Layer.mergeAll(
      ProjectCoordinator.layer.pipe(Layer.provideMerge(coreHub)),
      DesktopHostHub.layerMemory.pipe(Layer.provideMerge(syncLayer)),
      WorkspaceService.layerFromEnv,
      HttpServer.layerServices
    )
    const { handler, dispose } = HttpRouter.toWebHandler(ApiRoutes.pipe(Layer.provide(serverLayer)))

    const prevSecret = process.env["OA_CONVEX_INTERNAL_SECRET"]
    process.env["OA_CONVEX_INTERNAL_SECRET"] = "test-internal-cron-secret"
    try {
      const created = await jsonReq(handler, "POST", "/api/projects", {
        name: "SPLICEBOTS Runtime",
        repos: [{ slug: "OpenAgentsInc/SPLICEBOTS", ref: "main" }]
      })
      expect(created.status).toBe(200)
      const projectId: string = created.data.project.id

      const thr = await jsonReq(handler, "POST", `/api/projects/${projectId}/threads`, {
        title: "GitHub PR lifecycle",
        prompt: "Build PR sync",
        branchName: "oa/github-pr-lifecycle",
        autoStart: false
      })
      expect(thr.status).toBe(201)

      // 1. Create PR directly on GitHub via createOnGitHub: true
      const createdPr = await jsonReq(handler, "POST", `/api/projects/${projectId}/prs`, {
        conversationId: thr.data.thread.conversationId,
        repoSlug: "OpenAgentsInc/SPLICEBOTS",
        title: "Ship real GitHub PR lifecycle",
        branchName: "oa/github-pr-lifecycle",
        createOnGitHub: true
      })
      expect(createdPr.status).toBe(201)
      expect(createdPr.data.githubCreated).toBe(true)
      expect(createdPr.data.pr.prNumber).toBe(88)
      expect(createdPr.data.pr.status).toBe("open")
      expect(createdPr.data.pr.ciPassed).toBe(2)

      // 2. Sync project PRs hydrates updated additions/deletions + reviews + check-runs
      const synced = await jsonReq(handler, "POST", `/api/projects/${projectId}/prs/sync`, {})
      expect(synced.status).toBe(200)
      expect(synced.data.syncedCount).toBe(1)
      expect(synced.data.prs[0].status).toBe("approved")
      expect(synced.data.prs[0].additions).toBe(155)
      expect(synced.data.prs[0].ciPassed).toBe(2)

      // 3. Merge PR surfaces exact GitHub 405 error without falsely marking merged
      const blockedMerge = await jsonReq(
        handler,
        "POST",
        `/api/projects/${projectId}/prs/${createdPr.data.pr.id}/merge`,
        { mergeMethod: "squash" }
      )
      expect(blockedMerge.status).toBe(405)
      expect(blockedMerge.data.error).toContain("ci/build")

      // 4. Once GitHub allows merge, merge succeeds and transitions PR to merged
      allowMerge = true
      const okMerge = await jsonReq(
        handler,
        "POST",
        `/api/projects/${projectId}/prs/${createdPr.data.pr.id}/merge`,
        { mergeMethod: "squash" }
      )
      expect(okMerge.status).toBe(200)
      expect(okMerge.data.pr.status).toBe("merged")
      expect(okMerge.data.sha).toBe("mergedsha88")
      expect(ghCalls.some((c) => c.method === "PUT" && c.url.endsWith("/pulls/88/merge"))).toBe(true)

      // 5. Library binary + text upload & blob download
      const mdUpload = await jsonReq(handler, "POST", `/api/projects/${projectId}/library/upload`, {
        fileName: "architecture-notes.md",
        mimeType: "text/markdown",
        dataBase64: Buffer.from("# Architecture\n\nAll sandboxes read `.library/`.\n", "utf8").toString("base64")
      })
      expect(mdUpload.status).toBe(201)
      expect(mdUpload.data.item.fileName).toBe("architecture-notes.md")
      expect(mdUpload.data.item.storageId).toBeTruthy()
      expect(mdUpload.data.item.content).toContain("All sandboxes read `.library/`.")

      const blobRes = await handler(
        new Request(`http://localhost/api/projects/${projectId}/library/${mdUpload.data.item.id}/blob`)
      )
      expect(blobRes.status).toBe(200)
      expect(await blobRes.text()).toContain("All sandboxes read `.library/`.")

      // 6. Internal routines cron tick rejects bad secret and dispatches valid due routines
      const routineRes = await jsonReq(handler, "POST", `/api/projects/${projectId}/routines`, {
        name: "Nightly CI Sweep",
        scheduleLabel: "Every 15 minutes",
        cronExpression: "*/15 * * * *",
        prompt: "Audit failing tests and summarize"
      })
      expect(routineRes.status).toBe(201)

      const unauthTick = await handler(
        new Request("http://localhost/api/internal/projects/routines/tick", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-oa-convex-secret": "wrong-secret"
          },
          body: JSON.stringify({ routines: [] })
        })
      )
      expect(unauthTick.status).toBe(401)

      const okTick = await handler(
        new Request("http://localhost/api/internal/projects/routines/tick", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-oa-convex-secret": "test-internal-cron-secret"
          },
          body: JSON.stringify({
            routines: [
              {
                routineId: routineRes.data.routine.id,
                projectId,
                accountId: "acct_local_dev"
              }
            ]
          })
        })
      )
      expect(okTick.status).toBe(200)
      const tickJson = (await okTick.json()) as Record<string, unknown>
      expect(tickJson["dispatched"]).toBe(1)

      // 7. Phase Next: planBeforeStart returns coalesced proposedPlan -> launch-plan spawns threads
      const planProj = await jsonReq(handler, "POST", "/api/projects", {
        name: "Plan Parity Project",
        planBeforeStart: true,
        repos: [{ slug: "OpenAgentsInc/SPLICEBOTS", ref: "main" }]
      })
      expect(planProj.status).toBe(200)
      const planProjId: string = planProj.data.project.id

      const planMsg = await jsonReq(
        handler,
        "POST",
        `/api/projects/${planProjId}/coordinator/message`,
        {
          text:
            "1. Fix checkout retry bug\n" +
            "2. Replay Stripe checkout webhook in test mode\n" +
            "3. Polish pricing CTA button\n" +
            "4. Draft release changelog once PRs are merged"
        }
      )
      expect(planMsg.status).toBe(200)
      expect(planMsg.data.action).toBe("replied_coordinator")
      expect(planMsg.data.proposedPlan).toBeTruthy()
      const approvedTasks = planMsg.data.proposedPlan.tasks.filter((t: any) => !t.deferred)
      expect(approvedTasks.length).toBeGreaterThanOrEqual(2)
      expect(planMsg.data.proposedPlan.tasks.some((t: any) => t.deferred === true)).toBe(true)

      const launched = await jsonReq(
        handler,
        "POST",
        `/api/projects/${planProjId}/coordinator/launch-plan`,
        { tasks: approvedTasks }
      )
      expect(launched.status).toBe(200)
      expect(launched.data.action).toBe("spawned_threads")
      expect(launched.data.spawnedThreadIds).toHaveLength(approvedTasks.length)

      // 8. Phase Next: inline quick-answer unblocks a waiting_on_user thread
      const blockedThreadId: string = launched.data.spawnedThreadIds[0]
      await jsonReq(handler, "PATCH", `/api/projects/${planProjId}/threads/${blockedThreadId}`, {
        triageState: "waiting_on_user",
        blockedQuestion: "Pick a variant: A, B, C",
        unread: true
      })
      const quickAns = await jsonReq(
        handler,
        "POST",
        `/api/projects/${planProjId}/threads/${blockedThreadId}/answer`,
        { answer: "Variant B" }
      )
      expect(quickAns.status).toBe(200)
      expect(quickAns.data.thread.triageState).toBe("working")
      expect(quickAns.data.thread.blockedQuestion).toBeNull()

      // 9. Phase Next: HMAC-SHA256 verified /api/webhooks/github updates tracked PR & emits rollup
      const prevWhSecret = process.env["OA_GITHUB_WEBHOOK_SECRET"]
      process.env["OA_GITHUB_WEBHOOK_SECRET"] = "test-gh-webhook-secret"
      try {
        const trackedPr = await jsonReq(handler, "POST", `/api/projects/${planProjId}/prs`, {
          conversationId: blockedThreadId,
          repoSlug: "OpenAgentsInc/SPLICEBOTS",
          prNumber: 99,
          title: "Polish pricing CTA button",
          branchName: "oa/pricing-cta",
          autoFixCi: true
        })
        expect(trackedPr.status).toBe(201)

        const rawCheckBody = JSON.stringify({
          action: "completed",
          repository: { full_name: "OpenAgentsInc/SPLICEBOTS" },
          check_run: {
            name: "vitest",
            status: "completed",
            conclusion: "failure",
            html_url: "https://github.com/OpenAgentsInc/SPLICEBOTS/runs/991",
            head_sha: "abc991",
            check_suite: { head_branch: "oa/pricing-cta" },
            pull_requests: [{ number: 99 }],
            output: { summary: "1 test failed in CTA snapshot" }
          }
        })

        const badSigRes = await handler(
          new Request("http://localhost/api/webhooks/github", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-github-event": "check_run",
              "x-github-delivery": "dlv_bad_1",
              "x-hub-signature-256": "sha256=" + "0".repeat(64)
            },
            body: rawCheckBody
          })
        )
        expect(badSigRes.status).toBe(401)

        const goodSigRes = await handler(
          new Request("http://localhost/api/webhooks/github", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-github-event": "check_run",
              "x-github-delivery": "dlv_good_99",
              "x-hub-signature-256": computeGitHubWebhookSignature(
                rawCheckBody,
                "test-gh-webhook-secret"
              )
            },
            body: rawCheckBody
          })
        )
        expect(goodSigRes.status).toBe(200)
        const whData = (await goodSigRes.json()) as Record<string, any>
        expect(whData.matchedPrCount).toBe(1)
        expect(whData.actions.some((a: any) => a.kind === "turn_dispatched")).toBe(true)
      } finally {
        if (prevWhSecret === undefined) delete process.env["OA_GITHUB_WEBHOOK_SECRET"]
        else process.env["OA_GITHUB_WEBHOOK_SECRET"] = prevWhSecret
      }
    } finally {
      if (prevSecret === undefined) delete process.env["OA_CONVEX_INTERNAL_SECRET"]
      else process.env["OA_CONVEX_INTERNAL_SECRET"] = prevSecret
      await dispose()
    }
  })

  it.effect(
    "renders Project Coordinator user bubble and live Starting status at 0ms before POST settles using standard OAComposer",
    () =>
      Effect.gen(function*() {
        const bundle = sampleWorkspaceBundle()
        const sentTexts: Array<string> = []
        const testLayer = Layer.mergeAll(
          Router.memory({ routes: AppRoute, url: `/projects/${bundle.project.id}` }),
          TestHost.layer(),
          SessionCommandsNoop,
          // Keep network command pending indefinitely to verify instant 0ms optimistic render
          SendCoordinatorMessageCommand.toLayer(({ text }) => {
            sentTexts.push(text)
            return Effect.never
          }),
          SessionStream.toLayer(({ sessionId }) =>
            Stream.succeed(sampleSnapshot(sessionId, { messages: [], status: "ready" }))
          ),
          WorkspaceQueriesSsr,
          TeamsQuery.toLayer(() => Effect.succeed({ teams: [], pendingInvitations: [], confirmed: true })),
          EnvironmentsQuery.toLayer(() =>
            Effect.succeed({
              environments: [...builtInEnvironments(1000)],
              cachedRepos: ["OpenAgentsInc/openagents"]
            })
          ),
          ProjectsQuery.toLayer(() => Stream.succeed({ projects: [bundle.project] })),
          ProjectWorkspaceQuery.toLayer(() => Stream.succeed({ workspace: bundle }))
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
          yield* TestClock.adjust("60 millis")

          yield* play.expect(Locator.testId("prompt-input-group")).toExist()
          yield* play.type(
            Locator.testId("coordinator-composer-input"),
            "tell me about the tinygrad comparisons"
          )
          yield* play.click(Locator.testId("coordinator-send-btn"))
          yield* TestClock.adjust("5 millis")

          expect(sentTexts).toEqual(["tell me about the tinygrad comparisons"])
          yield* play.expect(Locator.text("tell me about the tinygrad comparisons")).toExist()
          // A status line is plain words with no ellipsis (#14431).
          yield* play.expect(Locator.text("Starting")).toExist()
          yield* play.expect(Locator.text("[OpenAgents Project Coordinator")).toBeAbsent()
          yield* play.expect(Locator.text("Coordinator · low")).toBeAbsent()
          yield* play.expect(Locator.testId("coordinator-stop-btn")).toExist()
        }).pipe(Effect.provide(testLayer))
      })
  )
})
