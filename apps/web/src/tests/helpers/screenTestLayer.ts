import { Router } from "effect/ui"
import { TestHtmlHost } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { Effect, Layer, Stream } from "effect"
import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import type {
  ProjectRecord,
  ProjectWorkspaceBundle,
  TeamDetails,
  TeamSummary
} from "@openagentsinc/shared/teams-projects.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { SessionCommandsNoop } from "../../client/commands/SessionCommands.ts"
import { BriefingsQueriesSsr } from "../../client/queries/BriefingQueries.ts"
import { BrowserSessionQueriesSsr } from "../../client/queries/BrowserSessionQueries.ts"
import { ConsumerAppsQueriesSsr } from "../../client/queries/ConsumerAppQueries.ts"
import { DesktopQueriesWeb } from "../../client/queries/DesktopQueries.ts"
import { DiagnosticsQueriesSsr } from "../../client/queries/DiagnosticsQueries.ts"
import { MobilePushQueriesSsr } from "../../client/queries/MobilePushQueries.ts"
import { ProviderAccountQueriesSsr } from "../../client/queries/ProviderAccountQueries.ts"
import { PublicProjectQueriesSsr } from "../../client/queries/PublicProjectQueries.ts"
import { RuntimeQueriesSsr } from "../../client/queries/RuntimeQueries.ts"
import { SessionStream } from "../../client/queries/SessionStream.ts"
import { SourceControlQueriesSsr } from "../../client/queries/SourceControlQueries.ts"
import { SovereignIdentityQueriesSsr } from "../../client/queries/SovereignIdentityQueries.ts"
import {
  TeamDocQuery,
  TeamDocsListQuery,
  TeamDocsNoop
} from "../../client/queries/TeamDocsQueries.ts"
import {
  WorkspaceDiffQuery,
  WorkspaceFileQuery,
  WorkspaceTreeQuery
} from "../../client/queries/WorkspaceFileQueries.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  ConversationsQuery,
  ConversationsStreamQuery,
  DesktopHostsQuery,
  EnvironmentsQuery,
  HealthQuery,
  IntrospectQuery,
  ProjectMcpStateQuery,
  ProjectsQuery,
  ProjectWorkflowsQuery,
  ProjectWorkspaceQuery,
  TeamDetailsQuery,
  TeamsQuery,
  UsageSummaryQuery
} from "../../client/queries/WorkspaceQueries.ts"
import { PlatformCapabilitiesQuery } from "../../client/services/PlatformCapabilities.ts"

const NOW_MS = 1_796_700_000_000

export const SCREEN_TEST_TEAM: TeamSummary = {
  id: "team_northstar",
  name: "Northstar",
  slug: "northstar",
  description: "Core runtime engineering.",
  plan: "pro",
  status: "active",
  visibility: "private",
  ownerAccountId: "npub_277f24739bc9acea",
  role: "owner",
  memberCount: 2,
  projectCount: 1,
  defaultModel: null,
  defaultEnvironmentId: null,
  allowGuestAccess: false,
  createdAtMs: NOW_MS - 86_400_000,
  updatedAtMs: NOW_MS - 3_600_000
}

export const SCREEN_TEST_TEAM_DETAILS: TeamDetails = {
  team: SCREEN_TEST_TEAM,
  members: [
    {
      teamId: "team_northstar",
      accountId: "npub_277f24739bc9acea",
      displayName: "Elena Vance",
      email: null,
      role: "owner",
      joinedAtMs: NOW_MS - 86_400_000
    }
  ],
  invitations: [],
  currentUserRole: "owner"
}

export const SCREEN_TEST_PROJECT: ProjectRecord = {
  id: "00000000-0000-4000-8000-000000000101",
  accountId: "npub_277f24739bc9acea",
  teamId: "team_northstar",
  name: "Harbor",
  slug: "harbor",
  description: "Zero-downtime session rotation.",
  githubRepo: "northstar/harbor",
  repos: [{ slug: "northstar/harbor", ref: "main" }],
  instructions: "# Harbor Notes\n- Keep key rotation overlap at 24h.",
  coordinatorConversationId: "00000000-0000-4000-8000-000000000200",
  defaultEnvironmentId: null,
  defaultModel: null,
  defaultTools: [],
  visibility: "team",
  pinned: true,
  archived: false,
  createdByAccountId: "npub_277f24739bc9acea",
  createdAtMs: NOW_MS - 86_400_000,
  updatedAtMs: NOW_MS - 1_800_000
}

export const SCREEN_TEST_CONVERSATIONS: ReadonlyArray<ConversationSummary> = [
  {
    id: "00000000-0000-4000-8000-000000000201",
    account: "npub_277f24739bc9acea",
    teamId: "team_northstar",
    projectId: SCREEN_TEST_PROJECT.id,
    revision: 2,
    title: "Streamline token refresh retry",
    sourceDevice: "web",
    workspace: "/workspace/harbor",
    pinned: false,
    archived: false,
    running: true,
    activeTurnId: "turn_work_1",
    lastEventId: 4,
    createdAtMs: NOW_MS - 60_000,
    updatedAtMs: NOW_MS - 5_000
  },
  {
    id: "00000000-0000-4000-8000-000000000202",
    account: "npub_277f24739bc9acea",
    teamId: "team_northstar",
    projectId: SCREEN_TEST_PROJECT.id,
    revision: 6,
    title: "Choose session key rotation policy",
    sourceDevice: "web",
    workspace: "/workspace/harbor",
    pinned: true,
    archived: false,
    lastEventId: 18,
    createdAtMs: NOW_MS - 120_000,
    updatedAtMs: NOW_MS - 10_000
  },
  {
    id: "00000000-0000-4000-8000-000000000204",
    account: "npub_277f24739bc9acea",
    teamId: "team_northstar",
    projectId: SCREEN_TEST_PROJECT.id,
    revision: 3,
    title: "Harden webhook signature check",
    sourceDevice: "web",
    workspace: "/workspace/harbor",
    pinned: false,
    archived: false,
    settledAtMs: NOW_MS - 30_000,
    lastEventId: 6,
    createdAtMs: NOW_MS - 240_000,
    updatedAtMs: NOW_MS - 30_000
  }
]

export const SCREEN_TEST_SNAPSHOT: SessionSnapshot = {
  sessionId: "00000000-0000-4000-8000-000000000202",
  seq: 18,
  status: "waiting_approval",
  activeTurn: 2,
  title: "Choose session key rotation policy",
  cwd: "/workspace/harbor",
  model: "agent-q/agent-q",
  teamId: "team_northstar",
  projectId: SCREEN_TEST_PROJECT.id,
  executionTarget: "cloud",
  messages: [
    {
      id: "msg-1",
      role: "user",
      turn: 1,
      thinking: "",
      text: "Audit src/tokens.ts for key epoch rotation.",
      tools: [],
      activity: [],
      ending: null,
      streaming: false
    },
    {
      id: "msg-2",
      role: "assistant",
      turn: 1,
      thinking: "Inspecting src/tokens.ts.",
      text: "Added `KeyRing` epoch verification in `src/tokens.ts`.",
      tools: [],
      activity: [],
      ending: "finished",
      streaming: false
    }
  ],
  pendingPermit: {
    ticket: 7,
    kind: "permit",
    question: true,
    title: "Allow a 24-hour key overlap window during rotation, or cut over immediately?",
    command: "",
    options: ["24-hour overlap window", "Immediate cutover"]
  },
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null
}

export const SCREEN_TEST_WORKSPACE_BUNDLE: ProjectWorkspaceBundle = {
  project: SCREEN_TEST_PROJECT,
  coordinatorConversationId:
    SCREEN_TEST_PROJECT.coordinatorConversationId ?? "coord_harbor_main",
  threads: [
    {
      conversationId: "00000000-0000-4000-8000-000000000201",
      projectId: SCREEN_TEST_PROJECT.id,
      teamId: SCREEN_TEST_PROJECT.teamId,
      title: "Streamline token refresh retry",
      branchName: "feat/token-refresh",
      executionTarget: "cloud",
      desktopHostId: null,
      triageState: "working",
      triageSummary: "Running retry suite",
      blockedQuestion: null,
      progressDone: 2,
      progressTotal: 4,
      model: "agent-q/agent-q",
      effort: "medium",
      artifactCount: 0,
      unread: false,
      prs: [],
      createdAtMs: NOW_MS - 60_000,
      updatedAtMs: NOW_MS - 5_000
    },
    {
      conversationId: "00000000-0000-4000-8000-000000000202",
      projectId: SCREEN_TEST_PROJECT.id,
      teamId: SCREEN_TEST_PROJECT.teamId,
      title: "Choose session key rotation policy",
      branchName: "feat/key-rotation",
      executionTarget: "cloud",
      desktopHostId: null,
      triageState: "waiting_on_user",
      triageSummary: "Waiting on overlap window choice",
      blockedQuestion: "Allow a 24-hour key overlap window during rotation, or cut over immediately?",
      progressDone: 3,
      progressTotal: 4,
      model: "agent-q/agent-q",
      effort: "medium",
      artifactCount: 0,
      unread: true,
      prs: [],
      createdAtMs: NOW_MS - 120_000,
      updatedAtMs: NOW_MS - 10_000
    }
  ],
  pullRequests: [],
  libraryItems: [],
  routines: [
    {
      id: "rt_1",
      projectId: SCREEN_TEST_PROJECT.id,
      name: "Nightly typecheck",
      scheduleLabel: "Daily 03:00 CT",
      cronExpression: "0 3 * * *",
      timezone: "America/Chicago",
      prompt: "Run pnpm check",
      enabled: true,
      lastRunAtMs: null,
      nextRunAtMs: NOW_MS + 3_600_000,
      lastStatus: "scheduled",
      lastSpawnedConversationId: null,
      createdAtMs: NOW_MS - 86_400_000,
      updatedAtMs: NOW_MS - 3_600_000
    }
  ],
  connectors: [
    {
      id: "conn_gh",
      projectId: SCREEN_TEST_PROJECT.id,
      connectorSlug: "github",
      name: "GitHub",
      category: "Developer Tools",
      description: "Pull requests for northstar/harbor",
      enabled: true,
      configJson: "{}",
      connectedAtMs: NOW_MS - 86_400_000,
      updatedAtMs: NOW_MS - 86_400_000
    }
  ],
  activity: [],
  usage: {
    totalThreads: 2,
    workingThreads: 1,
    waitingThreads: 1,
    reviewThreads: 0,
    resolvedThreads: 0,
    openPrs: 0,
    mergedPrs: 0,
    artifactCount: 0,
    activeRoutines: 1,
    connectedServices: 1,
    totalTurns: 4
  }
}

export const makeScreenTestLayer = (opts: {
  readonly url: string
  readonly signedIn?: boolean | undefined
  readonly emptyChat?: boolean | undefined
}) => {
  const signedIn = opts.signedIn ?? true
  const emptySnapshot: SessionSnapshot = {
    sessionId: "00000000-0000-4000-8000-000000000299",
    seq: 0,
    status: "ready",
    activeTurn: 0,
    title: "",
    cwd: "/workspace/harbor",
    model: "agent-q/agent-q",
    messages: [],
    pendingPermit: null,
    todos: [],
    stats: null,
    lastError: null,
    workerPid: null
  }
  const activeSnap = opts.emptyChat ? emptySnapshot : SCREEN_TEST_SNAPSHOT

  const offlineFetchStubLayer = Layer.effectDiscard(
    Effect.acquireRelease(
      Effect.sync(() => {
        const prev = globalThis.fetch
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const url = String(input)
          const json = (body: unknown) =>
            new Response(JSON.stringify(body), {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          if (url === "/api/oauth-connections") {
            return json({ connections: [] })
          }
          if (url.startsWith("/api/workspace/diff")) {
            return json({ files: [] })
          }
          if (url.startsWith("/api/workspace/git/status")) {
            return json({ branch: "main", prUrl: null, prNumber: null })
          }
          if (url === "/api/scopes/user/me/memory") {
            return json({ facts: [] })
          }
          if (url === "/api/scopes/account/me/disclosure-policy") {
            return json({
              policy: { requireSignoffForExternal: true, redactedFields: [], maxRows: 8 }
            })
          }
          if (url.includes("/substrate-overview")) {
            return json({
              totalSpendUsdMicros: 0,
              p95Ms: 0,
              rate5xxBps: 0,
              waitingWorkflows: 0,
              schedules: [],
              functions: [],
              databases: [],
              machines: [],
              websites: [],
              tagSpends: []
            })
          }
          return json({})
        }) as typeof fetch
        return prev
      }),
      (prev) =>
        Effect.sync(() => {
          globalThis.fetch = prev
        })
    )
  )

  return Layer.mergeAll(
    offlineFetchStubLayer,
    Router.memory({ routes: AppRoute, url: opts.url }),
    TestHost.layer(),
    TestHtmlHost.layer(),
    SessionCommandsNoop,
    AuthStatusQuery.toLayer(() =>
      Effect.succeed({
        checked: true,
        authenticated: signedIn,
        signedIn,
        isAdmin: false,
        authRequired: true,
        workosEnabled: true,
        accountId: signedIn ? "npub_277f24739bc9acea" : null,
        label: signedIn ? "Elena Vance" : "",
        email: null,
        githubConnected: signedIn,
        githubNeedsReauth: false,
        githubLogin: signedIn ? "northstar-dev" : null,
        githubScopes: signedIn ? ["repo"] : []
      })
    ),
    HealthQuery.layerSsr,
    SessionStream.toLayer(({ sessionId }) =>
      Stream.succeed(
        sessionId === SCREEN_TEST_PROJECT.coordinatorConversationId ||
          sessionId.startsWith("coord_")
          ? { ...emptySnapshot, sessionId, title: "Coordinator" }
          : { ...activeSnap, sessionId }
      )
    ),
    ConversationsQuery.toLayer(() =>
      Effect.succeed({ conversations: signedIn ? [...SCREEN_TEST_CONVERSATIONS] : [] })
    ),
    ConversationsStreamQuery.toLayer(({ archived }) =>
      Stream.succeed({
        conversations: signedIn
          ? SCREEN_TEST_CONVERSATIONS.filter((c) =>
              archived === true ? c.archived === true : c.archived !== true
            )
          : [],
        confirmed: true
      })
    ),
    EnvironmentsQuery.toLayer(() =>
      Effect.succeed({
        environments: [
          {
            id: "env_harbor",
            name: "Harbor Cloud",
            image: "openagents/sandbox:latest",
            description: "Harbor cloud sandbox",
            repos: [{ slug: "northstar/harbor", ref: "main", dir: "harbor" }],
            setupCommand: "",
            isDefault: true,
            builtIn: true,
            updatedAtMs: NOW_MS
          }
        ],
        cachedRepos: ["northstar/harbor"]
      })
    ),
    TeamsQuery.toLayer(() =>
      Effect.succeed({
        teams: signedIn ? [SCREEN_TEST_TEAM] : [],
        pendingInvitations: [],
        confirmed: true
      })
    ),
    TeamDetailsQuery.toLayer(() => Effect.succeed(signedIn ? SCREEN_TEST_TEAM_DETAILS : null)),
    ProjectsQuery.toLayer(() =>
      Stream.succeed({ projects: signedIn ? [SCREEN_TEST_PROJECT] : [], confirmed: true })
    ),
    ProjectWorkspaceQuery.toLayer(() =>
      Stream.succeed({ workspace: SCREEN_TEST_WORKSPACE_BUNDLE, confirmed: true })
    ),
    ProjectMcpStateQuery.layerSsr,
    ProjectWorkflowsQuery.layerSsr,
    AccountBalancesQuery.toLayer(() =>
      Stream.succeed({
        balance: signedIn
          ? {
              accountId: "team_northstar",
              paidMsat: 0,
              promoMicros: 48_720_000,
              promoNearestExpiryMs: null,
              updatedAtMs: NOW_MS
            }
          : null
      })
    ),
    UsageSummaryQuery.layerSsr,
    IntrospectQuery.layerSsr,
    DesktopHostsQuery.layerSsr,
    WorkspaceDiffQuery.toLayer(() =>
      Effect.succeed({
        cwd: "/workspace/harbor",
        isGitRepo: true,
        branch: "main",
        clean: false,
        files: [],
        rawDiff: ""
      })
    ),
    WorkspaceTreeQuery.toLayer(() =>
      Effect.succeed({ cwd: "/workspace/harbor", dir: "", entries: [] })
    ),
    WorkspaceFileQuery.toLayer(({ path }) =>
      Effect.succeed({ path, language: "ts", bytes: 0, truncated: false, content: "" })
    ),
    TeamDocsNoop,
    TeamDocsListQuery.toLayer(() =>
      Stream.succeed({
        docs: [
          {
            docId: "doc_harbor_1",
            teamId: "team_northstar",
            title: "Harbor Release Checklist",
            access: "team" as const,
            updatedMs: NOW_MS - 600_000,
            updatedByName: "Elena Vance"
          }
        ]
      })
    ),
    TeamDocQuery.toLayer(() =>
      Effect.succeed({
        doc: {
          docId: "doc_harbor_1",
          teamId: "team_northstar",
          title: "Harbor Release Checklist",
          access: "team" as const,
          updatedMs: NOW_MS - 600_000,
          updatedByName: "Elena Vance",
          memberAccountIds: ["npub_277f24739bc9acea"],
          docJson: JSON.stringify({
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Release checks." }] }]
          }),
          version: 1,
          canWrite: true,
          archived: false,
          createdByAccountId: "npub_277f24739bc9acea",
          images: []
        }
      })
    ),
    DesktopQueriesWeb,
    DiagnosticsQueriesSsr,
    ProviderAccountQueriesSsr,
    RuntimeQueriesSsr,
    BrowserSessionQueriesSsr,
    ConsumerAppsQueriesSsr,
    BriefingsQueriesSsr,
    SovereignIdentityQueriesSsr,
    MobilePushQueriesSsr,
    SourceControlQueriesSsr,
    PublicProjectQueriesSsr,
    PlatformCapabilitiesQuery.layerWeb
  )
}
