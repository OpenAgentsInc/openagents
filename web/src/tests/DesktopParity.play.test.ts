// @vitest-environment happy-dom
import type { WebSocketClient } from "@confect/js"
import { Query, Renderer, Router } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { HtmlPlay } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { assert, describe, expect, it } from "@effect/vitest"
import { Cause, Deferred, Effect, Exit, Fiber, Layer, Option, Scope, Stream } from "effect"
import { TestClock } from "effect/testing"
import { afterEach } from "vitest"
import { App } from "../client/App.ts"
import { installDesktopExternalLinkGuard } from "../client/entry.desktop.ts"
import { SettingsPage } from "../client/pages/SettingsPage.ts"
import {
  AcceptTeamInvitationCommand,
  AddLibraryCommentCommand,
  AnswerProjectThreadCommand,
  ApproveCommand,
  ArchiveProjectCommand,
  CreateConversationCommand,
  CreateTeamCommand,
  DeleteEnvironmentCommand,
  DeleteLibraryItemCommand,
  DeleteProjectCommand,
  DeleteProjectMcpConnectorCommand,
  DeleteRoutineCommand,
  DisconnectGitHubCommand,
  InviteTeamMemberCommand,
  LaunchCoordinatorPlanCommand,
  MergePullRequestCommand,
  MintDesktopTokenCommand,
  PatchProjectThreadCommand,
  PatchPullRequestCommand,
  RemoveTeamMemberCommand,
  ResetCloudSyncCommand,
  RevokeDesktopHostCommand,
  RevokeTeamInvitationCommand,
  RunRoutineNowCommand,
  SaveEnvironmentCommand,
  SaveProjectCommand,
  SendCoordinatorMessageCommand,
  SessionCommandsNoop,
  SpawnProjectThreadCommand,
  StartProjectMcpOAuthCommand,
  StartTurnCommand,
  SteerCommand,
  StopCommand,
  SyncProjectPullRequestsCommand,
  ToggleConnectorCommand,
  ToggleRoutineCommand,
  UpdateConversationMetaCommand,
  UpdateProjectMemoryCommand,
  UpdateTeamCommand,
  UpdateTeamMemberRoleCommand,
  UploadLibraryFileCommand,
  UpsertLibraryItemCommand,
  UpsertProjectMcpConnectorCommand,
  UpsertPullRequestCommand,
  UpsertRoutineCommand
} from "../client/commands/SessionCommands.ts"
import { ProviderAccountsQuery } from "../client/queries/ProviderAccountQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  classifyWorkspaceQueryFailure,
  ConversationsStreamQuery,
  DesktopHostsQuery,
  EnvironmentsQuery,
  ProjectMcpStateQuery,
  ProjectsQuery,
  ProjectWorkspaceQuery,
  TeamDetailsQuery,
  TeamsQuery,
  WorkspaceDiffQuery,
  WorkspaceFileQuery,
  WorkspaceQueriesSsr,
  WorkspaceTreeQuery
} from "../client/queries/WorkspaceQueries.ts"
import { ConvexBrowserClient } from "../client/services/ConvexClientLayer.ts"
import {
  installDesktopFetchBridge,
  invokeDesktopSyncToken,
  isDesktopHost,
  openDesktopExternalUrl,
  setDesktopBridgeTestAdapter,
  type DesktopBridgeEvent
} from "../client/services/DesktopBridge.ts"
import {
  DesktopSessionOriginRegistry,
  makeDesktopClientLayers,
  makeDesktopSessionOriginRegistry
} from "../client/services/DesktopLayers.ts"
import { LocalCache } from "../client/services/LocalCache.ts"
import { PlatformCapabilities } from "../client/services/PlatformCapabilities.ts"
import type { DesktopHostState } from "../shared/desktop-bridge.ts"
import {
  defaultModelsForProvider,
  makeManagedProviderAccount
} from "../shared/provider-accounts.ts"
import { AppRoute } from "../shared/routes.ts"
import type { ProjectRecord, ProjectThreadSummary, TeamSummary } from "../shared/teams-projects.ts"

const origFetch = globalThis.fetch
let uninstallFetchBridge: (() => void) | null = null

afterEach(() => {
  uninstallFetchBridge?.()
  uninstallFetchBridge = null
  globalThis.fetch = origFetch
  setDesktopBridgeTestAdapter(null)
})

const sampleHostState: DesktopHostState = {
  os: "macos",
  appVersion: "1.2.0",
  fullscreen: false,
  folder: "/Users/dev/work/openagents.com",
  folderLabel: "openagents.com",
  gitBranch: "main",
  gitDirty: false,
  worktreeEnabled: true,
  defaultModel: "google/gemini-4-neon",
  runningCount: 0,
  models: [
    {
      id: "google/gemini-4-neon",
      label: "Gemini 4 Neon",
      provider: "OpenAgents",
      badge: "Default"
    }
  ],
  capabilities: {
    psionicLocalModels: true,
    localCodingAgents: true,
    localFilesystem: true,
    gitWorktreesAndDiff: true,
    nativeWindowChrome: true,
    nativeUpdater: true,
    cloudSync: true
  }
}

const sampleTeam: TeamSummary = {
  id: "team_1",
  name: "Platform Team",
  slug: "platform-team",
  description: "Cloud control plane team",
  plan: "pro",
  status: "active",
  ownerAccountId: "acct_desktop_1",
  role: "owner",
  memberCount: 3,
  projectCount: 1,
  defaultModel: null,
  allowGuestAccess: false,
  createdAtMs: 1_795_000_000_000,
  updatedAtMs: 1_795_000_100_000
}

const sampleProject: ProjectRecord = {
  id: "prj_1",
  accountId: "acct_desktop_1",
  teamId: null,
  name: "OpenAgents Desktop Parity",
  slug: "openagents-desktop-parity",
  icon: "briefcase",
  description: "Projects v2 across desktop and cloud",
  goal: "Ship full desktop cloud parity",
  githubRepo: "OpenAgentsInc/openagents.com",
  repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
  instructions: "Follow monochrome @effect/ui guidelines",
  coordinatorConversationId: "coord_prj_1",
  defaultEnvironmentId: "env_cloud_1",
  defaultModel: "google/gemini-4-neon",
  coordinatorModel: "google/gemini-4-neon",
  coordinatorEffort: "low",
  threadModel: "google/gemini-4-neon",
  threadEffort: "medium",
  maxConcurrentThreads: 5,
  planBeforeStart: false,
  autoContinueOnLimitReset: true,
  paused: false,
  memoryDoc: "Always keep local chat offline-safe.",
  memoryUpdatedAtMs: 1_795_000_100_000,
  defaultTools: [],
  visibility: "private",
  pinned: false,
  archived: false,
  createdByAccountId: "acct_desktop_1",
  createdAtMs: 1_795_000_000_000,
  updatedAtMs: 1_795_000_100_000
}

const sampleThread: ProjectThreadSummary = {
  conversationId: "thr_cloud_1",
  projectId: "prj_1",
  teamId: null,
  title: "Wire Desktop Convex Sync",
  branchName: "oa/desktop-sync",
  executionTarget: "cloud",
  desktopHostId: null,
  triageState: "working",
  triageSummary: "Running verification",
  blockedQuestion: null,
  progressDone: 1,
  progressTotal: 2,
  model: "google/gemini-4-neon",
  effort: "medium",
  artifactCount: 1,
  unread: false,
  prs: [],
  createdAtMs: 1_795_000_000_000,
  updatedAtMs: 1_795_000_200_000
}

const makeFullMockConvexWs = (): WebSocketClient.WebSocketClient =>
  ({
    url: "https://convex.openagents.com",
    setAuth: () => Effect.void,
    query: (
      ref: { readonly convexFunctionName: string },
      args?: Record<string, unknown>
    ) => {
      switch (ref.convexFunctionName) {
        case "desktop:listAudit":
          return Effect.succeed([])
        case "teams:get":
          return Effect.succeed({
            team: sampleTeam,
            members: [],
            invitations: [],
            currentUserRole: "owner"
          })
        case "conversations:list":
          return Effect.succeed([
            {
              externalId: "conv_cloud_42",
              accountId: "acct_desktop_1",
              revision: 1,
              title: "Cloud Sandbox Review",
              sourceDevice: "web",
              workspace: "/workspace/openagents.com",
              pinned: false,
              archived: false,
              lastEventSeq: 2,
              createdMs: 1_795_000_000_000,
              updatedMs: 1_795_000_500_000
            }
          ])
        case "snapshots:getSessionSnapshot": {
          const cid = String(args?.["conversationId"] ?? "")
          if (cid === "uuid-cloud-deeplink-99" || cid === "coord_prj_1" || cid === "thr_cloud_1") {
            return Effect.succeed({
              conversation: {
                externalId: cid,
                accountId: "acct_desktop_1",
                title: cid === "coord_prj_1" ? "Project Coordinator" : "Cloud Deep Link Thread",
                workspace: "/workspace/openagents.com",
                sourceDevice: "web",
                lastEventSeq: 2,
                createdMs: 1_795_000_000_000,
                updatedMs: 1_795_000_500_000
              },
              events: [
                {
                  conversationId: cid,
                  turnId: "trn_1",
                  sequence: 1,
                  kind: "user_message",
                  text: "Coordinate desktop parity",
                  toolId: "",
                  toolName: "",
                  toolArgs: "",
                  diff: "",
                  failed: false,
                  approvalStatus: "",
                  compute: "sandbox",
                  model: "google/gemini-4-neon",
                  costMsat: 0,
                  sourceDevice: "web",
                  workspace: "/workspace/openagents.com",
                  usage: null,
                  stopReason: "",
                  createdMs: 1_795_000_000_000
                },
                {
                  conversationId: cid,
                  turnId: "trn_1",
                  sequence: 2,
                  kind: "completed",
                  text: "Coordinator live over Convex on Desktop.",
                  toolId: "",
                  toolName: "",
                  toolArgs: "",
                  diff: "",
                  failed: false,
                  approvalStatus: "",
                  compute: "sandbox",
                  model: "google/gemini-4-neon",
                  costMsat: 0,
                  sourceDevice: "web",
                  workspace: "/workspace/openagents.com",
                  usage: null,
                  stopReason: "finished",
                  createdMs: 1_795_000_100_000
                }
              ],
              streamDeltas: [],
              latestTurn: null
            })
          }
          return Effect.succeed({
            conversation: null,
            events: [],
            streamDeltas: [],
            latestTurn: null
          })
        }
        default:
          return Effect.succeed([])
      }
    },
    mutation: () => Effect.die("unused"),
    action: () => Effect.die("unused"),
    reactiveQuery: (
      ref: { readonly convexFunctionName: string },
      args?: Record<string, unknown>
    ) => {
      switch (ref.convexFunctionName) {
        case "conversations:list":
          return Stream.succeed([
            {
              externalId: "conv_cloud_42",
              accountId: "acct_desktop_1",
              revision: 1,
              title: "Cloud Sandbox Review",
              sourceDevice: "web",
              workspace: "/workspace/openagents.com",
              pinned: false,
              archived: false,
              lastEventSeq: 2,
              createdMs: 1_795_000_000_000,
              updatedMs: 1_795_000_500_000
            }
          ])
        case "environments:list":
          return Stream.succeed([
            {
              envId: "env_cloud_1",
              name: "Cloud Production Sandbox",
              description: "Synced cloud sandbox",
              image: "oa-sandbox:trixie-coax",
              repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
              setupCommand: "pnpm install",
              isDefault: true,
              updatedMs: 1_795_000_300_000
            }
          ])
        case "desktop:listHosts":
          return Stream.succeed([
            {
              host: {
                hostId: "host_remote_1",
                accountId: "acct_desktop_1",
                label: "Mac Pro Rack",
                hostname: "macpro.local",
                platform: "darwin",
                arch: "arm64",
                generation: 1,
                epoch: 1,
                workspaceRoots: ["/Users/dev/work"],
                capabilities: ["terminal"],
                lastSeenMs: 1_795_000_300_000,
                updatedMs: 1_795_000_300_000
              },
              online: true,
              activeGrants: []
            }
          ])
        case "teams:list":
          return Stream.succeed({
            teams: [sampleTeam],
            pendingInvitations: []
          })
        case "projects:list":
          return Stream.succeed([
            {
              projectId: sampleProject.id,
              accountId: sampleProject.accountId,
              name: sampleProject.name,
              slug: sampleProject.slug,
              icon: sampleProject.icon,
              description: sampleProject.description,
              goal: sampleProject.goal,
              githubRepo: sampleProject.githubRepo,
              repos: sampleProject.repos,
              instructions: sampleProject.instructions,
              coordinatorConversationId: sampleProject.coordinatorConversationId ?? undefined,
              defaultEnvironmentId: sampleProject.defaultEnvironmentId ?? undefined,
              memoryDoc: sampleProject.memoryDoc,
              createdMs: sampleProject.createdAtMs,
              updatedMs: sampleProject.updatedAtMs
            }
          ])
        case "projectWorkspace:getWorkspace":
          return Stream.succeed({
            project: {
              projectId: sampleProject.id,
              accountId: sampleProject.accountId,
              name: sampleProject.name,
              slug: sampleProject.slug,
              icon: sampleProject.icon,
              description: sampleProject.description,
              goal: sampleProject.goal,
              githubRepo: sampleProject.githubRepo,
              repos: sampleProject.repos,
              instructions: sampleProject.instructions,
              coordinatorConversationId: "coord_prj_1",
              defaultEnvironmentId: "env_cloud_1",
              memoryDoc: sampleProject.memoryDoc,
              createdMs: sampleProject.createdAtMs,
              updatedMs: sampleProject.updatedAtMs
            },
            coordinatorConversationId: "coord_prj_1",
            threads: [
              {
                externalId: "thr_cloud_1",
                projectId: "prj_1",
                threadRole: "project_thread",
                lastEventSeq: 2,
                title: "Wire Desktop Convex Sync",
                branchName: "oa/desktop-sync",
                executionTarget: "cloud",
                triageState: "working",
                triageSummary: "Running verification",
                createdMs: 1_795_000_000_000,
                updatedMs: 1_795_000_200_000
              }
            ],
            pullRequests: [
              {
                prId: "pr_1",
                projectId: "prj_1",
                conversationId: "thr_cloud_1",
                repoSlug: "OpenAgentsInc/openagents.com",
                prNumber: 25,
                title: "Un-stub Desktop SPA",
                url: "https://github.com/OpenAgentsInc/openagents.com/pull/25",
                branchName: "oa/desktop-sync",
                status: "open",
                additions: 420,
                deletions: 43,
                ciPassed: 4,
                ciInProgress: 0,
                ciFailed: 0,
                autoFixCi: true,
                autoMerge: false,
                createdMs: 1_795_000_000_000,
                updatedMs: 1_795_000_200_000
              }
            ],
            libraryItems: [
              {
                itemId: "lib_1",
                projectId: "prj_1",
                kind: "artifact",
                folder: "specs",
                title: "Desktop Parity Spec",
                mimeType: "text/markdown",
                content: "# Parity",
                summary: "Architecture overview",
                sourceConversationId: "thr_cloud_1",
                pinned: true,
                comments: [],
                createdByAccountId: "acct_desktop_1",
                createdMs: 1_795_000_000_000,
                updatedMs: 1_795_000_200_000
              }
            ],
            routines: [
              {
                routineId: "rtn_1",
                projectId: "prj_1",
                name: "Nightly Parity Check",
                scheduleLabel: "Daily at 9:00 AM",
                cronExpression: "0 9 * * *",
                timezone: "UTC",
                prompt: "Verify desktop builds",
                enabled: true,
                lastStatus: "ok",
                createdMs: 1_795_000_000_000,
                updatedMs: 1_795_000_200_000
              }
            ],
            connectors: [
              {
                connectorId: "conn_1",
                projectId: "prj_1",
                connectorSlug: "github",
                name: "GitHub",
                category: "Engineering",
                description: "Repository access",
                enabled: true,
                configJson: "{}",
                connectedMs: 1_795_000_000_000,
                updatedMs: 1_795_000_200_000
              }
            ],
            activity: [],
            totalTurns: 5
          })
        case "accounts:getBalance":
          return Stream.succeed({
            accountId: "acct_desktop_1",
            paidMsat: 500_000,
            promoMicros: 12_500_000,
            promoNearestExpiryMs: null,
            updatedMs: 1_795_000_300_000
          })
        case "providerAccounts:list":
          return Stream.succeed([
            {
              providerAccountId: "pa_cloud_openai",
              accountId: "acct_desktop_1",
              provider: "openai",
              label: "Cloud OpenAI",
              authKind: "oauth_subscription",
              backend: "first_party",
              executionScope: "cloud_and_local",
              identitySummary: "cloud@openagents.com",
              availableModels: [...defaultModelsForProvider("openai")],
              status: "connected",
              updatedMs: 1_795_000_300_000
            }
          ])
        case "snapshots:getSessionSnapshot": {
          const cid = String(args?.["conversationId"] ?? "")
          return Stream.succeed({
            conversation: {
              externalId: cid,
              accountId: "acct_desktop_1",
              title:
                cid === "coord_prj_1"
                  ? "Project Coordinator"
                  : cid === "uuid-cloud-deeplink-99"
                  ? "Cloud Deep Link Thread"
                  : "Cloud Thread",
              workspace: "/workspace/openagents.com",
              sourceDevice: "web",
              lastEventSeq: 2,
              createdMs: 1_795_000_000_000,
              updatedMs: 1_795_000_500_000
            },
            events: [
              {
                conversationId: cid,
                turnId: "trn_1",
                sequence: 1,
                kind: "user_message",
                text: "Coordinate desktop parity",
                toolId: "",
                toolName: "",
                toolArgs: "",
                diff: "",
                failed: false,
                approvalStatus: "",
                compute: "sandbox",
                model: "google/gemini-4-neon",
                costMsat: 0,
                sourceDevice: "web",
                workspace: "/workspace/openagents.com",
                usage: null,
                stopReason: "",
                createdMs: 1_795_000_000_000
              },
              {
                conversationId: cid,
                turnId: "trn_1",
                sequence: 2,
                kind: "completed",
                text: "Coordinator live over Convex on Desktop.",
                toolId: "",
                toolName: "",
                toolArgs: "",
                diff: "",
                failed: false,
                approvalStatus: "",
                compute: "sandbox",
                model: "google/gemini-4-neon",
                costMsat: 0,
                sourceDevice: "web",
                workspace: "/workspace/openagents.com",
                usage: null,
                stopReason: "finished",
                createdMs: 1_795_000_100_000
              }
            ],
            streamDeltas: [],
            latestTurn: null
          })
        }
        default:
          return Stream.empty
      }
    },
    reactiveQueryResult: () => Stream.empty
  }) as unknown as WebSocketClient.WebSocketClient

describe("Issue #25 — DesktopBridge Proxy, Convex Option A1, Full Non-Noop Matrix & Play Parity", () => {
  it("installDesktopFetchBridge proxies REST + SSE calls, handles downlevel hosts safely, and uninstalls cleanly", async () => {
    const listeners = new Set<(ev: DesktopBridgeEvent) => void>()
    const rpcLog: Array<{ readonly method: string; readonly params: unknown }> = []
    let baseFetchCalls = 0

    globalThis.fetch = (async () => {
      baseFetchCalls += 1
      return new Response(JSON.stringify({ via: "baseFetch" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }) as typeof fetch

    setDesktopBridgeTestAdapter({
      initMeta: { os: "macos", appVersion: "1.2.0", apiOrigin: "https://openagents.com" },
      invoke: async (method, params) => {
        rpcLog.push({ method, params })
        const rec = (params ?? {}) as Record<string, unknown>
        if (method === "http.request") {
          if (rec["path"] === "/api/binary") {
            return {
              status: 200,
              headers: { "content-type": "application/octet-stream" },
              bodyBase64: btoa("abc")
            }
          }
          if (rec["path"] === "/api/empty") {
            return { status: 204 }
          }
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              proxied: true,
              method: rec["method"],
              path: rec["path"],
              body: rec["body"] ?? null
            })
          }
        }
        if (method === "http.sseOpen") {
          const streamId = String(rec["streamId"] ?? "")
          queueMicrotask(() => {
            for (const fn of listeners) {
              fn({
                topic: "http.sseChunk",
                seq: 1,
                payload: { streamId, chunk: "data: {\"surface\":\"desktop\"}\n\n" }
              })
              fn({
                topic: "http.sseEnd",
                seq: 2,
                payload: { streamId }
              })
            }
          })
          return { status: 200 }
        }
        if (method === "http.sseClose") {
          return { ok: true }
        }
        return {}
      },
      subscribe: (fn) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      }
    })

    expect(isDesktopHost()).toBe(true)
    uninstallFetchBridge = installDesktopFetchBridge()

    // 1. Relative /api REST POST
    const restRes = await fetch("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Parity" })
    })
    expect(restRes.status).toBe(200)
    expect(await restRes.json()).toEqual({
      proxied: true,
      method: "POST",
      path: "/api/projects",
      body: JSON.stringify({ name: "Parity" })
    })

    // 2. openagents://app/api/* REST GET + base64 + 204
    const schemeRes = await fetch("openagents://app/api/binary")
    expect(await schemeRes.text()).toBe("abc")
    const emptyRes = await fetch("/api/empty")
    expect(emptyRes.status).toBe(204)

    // 3. SSE streaming through http.sseOpen + http.sseChunk + http.sseEnd
    const sseRes = await fetch("/api/sessions/conv-1/stream", {
      headers: { accept: "text/event-stream" }
    })
    expect(sseRes.status).toBe(200)
    expect(await sseRes.text()).toContain("\"surface\":\"desktop\"")
    expect(rpcLog.some((r) => r.method === "http.sseOpen")).toBe(true)

    // 4. Downlevel host ("Unknown DesktopBridge method") under http: falls back to baseFetch
    setDesktopBridgeTestAdapter({
      initMeta: { os: "macos", appVersion: "1.0.0" },
      invoke: async (method) => {
        throw new Error(`Unknown DesktopBridge method: ${method}`)
      },
      subscribe: () => () => {}
    })
    const prevHref = window.location.href
    window.history.replaceState(null, "", "http://localhost:3000/")
    const devFallbackRes = await fetch("/api/teams")
    expect(devFallbackRes.status).toBe(200)
    expect(await devFallbackRes.json()).toEqual({ via: "baseFetch" })
    expect(baseFetchCalls).toBe(1)

    // 5. Downlevel host under openagents: returns structured 503 JSON (NEVER index.html!)
    const origLocation = window.location
    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        href: "openagents://app/index.html",
        origin: "null",
        protocol: "openagents:",
        host: "app"
      }
    })
    try {
      const offlineRes = await fetch("/api/teams")
      expect(offlineRes.status).toBe(503)
      const offlineBody = (await offlineRes.json()) as { code: string; error: string }
      expect(offlineBody.code).toBe("cloud_offline")
      expect(offlineBody.error).toContain("OpenAgents Cloud proxy unavailable")
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: origLocation
      })
      window.history.replaceState(null, "", prevHref)
    }

    // 6. Clean uninstall restores original fetch
    uninstallFetchBridge()
    uninstallFetchBridge = null
    const afterUninstall = await fetch("/api/teams")
    expect(await afterUninstall.json()).toEqual({ via: "baseFetch" })
    expect(baseFetchCalls).toBe(2)
  })

  it.effect("ConvexBrowserClient.layerDesktop uses Option A1 account.getSyncToken fast-path, falls back to HTTP, short-circuits signed_out, and fences clearAuthCache by epoch", () =>
    Effect.gen(function*() {
      const rpcCalls: Array<{ readonly method: string; readonly params: unknown }> = []
      let httpTokenCalls = 0

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === "/api/auth/sync-token") {
          httpTokenCalls += 1
          return new Response(
            JSON.stringify({
              token: `http_jwt_${httpTokenCalls}`,
              expiresAtMs: Date.now() + 600_000,
              issuer: "https://openagents.com",
              audience: "openagents-sync",
              accountId: "acct_http_fallback",
              sid: "sid_http",
              convexUrl: "https://convex.openagents.com"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("{}", { status: 404 })
      }) as typeof fetch

      // 1. Native Option A1 fast-path (`account.getSyncToken`)
      setDesktopBridgeTestAdapter({
        initMeta: {
          os: "macos",
          appVersion: "1.2.0",
          convexUrl: "https://convex.openagents.com"
        },
        invoke: async (method, params) => {
          rpcCalls.push({ method, params })
          if (method === "account.getSyncToken") {
            return {
              token: "native_rs256_jwt_1",
              expiresAtMs: Date.now() + 600_000,
              issuer: "https://openagents.com",
              audience: "openagents-sync",
              accountId: "acct_native_mac",
              sid: "sid_mac",
              convexUrl: "https://convex.openagents.com"
            }
          }
          return {}
        },
        subscribe: () => () => {}
      })

      const nativeTok = yield* Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        return yield* convex.fetchSyncToken()
      }).pipe(Effect.provide(ConvexBrowserClient.layerDesktop))

      assert.strictEqual(nativeTok?.token, "native_rs256_jwt_1")
      assert.strictEqual(nativeTok?.accountId, "acct_native_mac")
      assert.strictEqual(httpTokenCalls, 0)
      assert.isTrue(rpcCalls.some((c) => c.method === "account.getSyncToken"))

      // 2. Signed-out short-circuit (returns null with ZERO HTTP calls)
      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.2.0" },
        invoke: async (method) => {
          if (method === "account.getSyncToken") return { signedIn: false }
          return {}
        },
        subscribe: () => () => {}
      })
      const signedOutRes = yield* Effect.promise(() => invokeDesktopSyncToken(false))
      assert.strictEqual(signedOutRes.kind, "signed_out")
      const signedOutTok = yield* Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        return yield* convex.fetchSyncToken()
      }).pipe(Effect.provide(ConvexBrowserClient.layerDesktop))
      assert.isNull(signedOutTok)
      assert.strictEqual(httpTokenCalls, 0)

      // 3. Fallback to POST /api/auth/sync-token when host throws Unknown DesktopBridge method
      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.0.0" },
        invoke: async (method) => {
          if (method === "account.getStatus") return { signedIn: true }
          throw new Error(`Unknown DesktopBridge method: ${method}`)
        },
        subscribe: () => () => {}
      })
      const fallbackTok = yield* Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        return yield* convex.fetchSyncToken()
      }).pipe(Effect.provide(ConvexBrowserClient.layerDesktop))
      assert.strictEqual(fallbackTok?.token, "http_jwt_1")
      assert.strictEqual(httpTokenCalls, 1)

      // 4. Epoch-fenced clearAuthCache prevents stale in-flight fetch from repopulating cache
      let resolveStale!: (value: { readonly kind: "token"; readonly token: {
        readonly token: string
        readonly expiresAtMs: number
        readonly issuer: string
        readonly audience: string
        readonly accountId: string
        readonly sid: string
        readonly convexUrl: string | null
      } }) => void
      let attempt = 0
      const epochLayer = ConvexBrowserClient.layer({
        convexUrl: "https://convex.openagents.com",
        fetchSyncTokenOverride: () => {
          attempt += 1
          if (attempt === 1) {
            return new Promise((resolve) => {
              resolveStale = resolve
            })
          }
          return Promise.resolve({
            kind: "token",
            token: {
              token: "fresh_post_logout_jwt",
              expiresAtMs: Date.now() + 600_000,
              issuer: "https://openagents.com",
              audience: "openagents-sync",
              accountId: "acct_new_user",
              sid: "sid_new",
              convexUrl: "https://convex.openagents.com"
            }
          })
        }
      })

      yield* Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        const stalePromise = Effect.runPromise(convex.fetchSyncToken())
        // Clear auth cache while attempt #1 is still in flight
        yield* convex.clearAuthCache()
        resolveStale({
          kind: "token",
          token: {
            token: "stale_pre_logout_jwt",
            expiresAtMs: Date.now() + 600_000,
            issuer: "https://openagents.com",
            audience: "openagents-sync",
            accountId: "acct_old_user",
            sid: "sid_old",
            convexUrl: "https://convex.openagents.com"
          }
        })
        const staleResult = yield* Effect.promise(() => stalePromise)
        assert.isNull(staleResult)
        // Next fetch must call attempt #2 (NOT serve the stale token)
        const fresh = yield* convex.fetchSyncToken()
        assert.strictEqual(fresh?.token, "fresh_post_logout_jwt")
        assert.strictEqual(fresh?.accountId, "acct_new_user")
      }).pipe(Effect.provide(epochLayer))
    })
  )

  it.effect("executes ALL 37 formerly-stubbed commands and ALL 6 formerly-stubbed queries + Environments/Balances/ProviderAccounts/Conversations on Desktop (ZERO no-ops)", () =>
    Effect.gen(function*() {
      const httpLog: Array<{ readonly method: string; readonly url: string }> = []
      const externalUrls: Array<string> = []

      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.2.0" },
        invoke: async (method, params) => {
          const rec = (params ?? {}) as Record<string, unknown>
          if (method === "app.getState") return sampleHostState
          if (method === "account.getStatus") {
            return {
              signedIn: true,
              email: "dev@openagents.com",
              label: "Desktop Dev",
              paidMsat: 90_000,
              promoMicros: 1_000_000
            }
          }
          if (method === "sessions.list") {
            return {
              conversations: [
                {
                  id: "local-chat-1",
                  account: "local",
                  revision: 1,
                  title: "Local Metal Shader",
                  sourceDevice: "mac-desktop",
                  workspace: "/Users/dev/work/openagents.com",
                  pinned: false,
                  archived: false,
                  lastEventId: 2,
                  createdAtMs: 1_795_000_000_000,
                  updatedAtMs: 1_795_000_400_000
                }
              ]
            }
          }
          if (method === "providers.listAccounts") {
            return {
              accounts: [
                {
                  providerAccountId: "local_cli_claude",
                  accountId: "acct_desktop_1",
                  provider: "anthropic",
                  label: "Claude CLI (Local)",
                  authKind: "local_cli_discovered",
                  executionScope: "local_only",
                  identitySummary: "local-cli",
                  availableModels: [...defaultModelsForProvider("anthropic")],
                  status: "connected",
                  updatedMs: 1_795_000_000_000
                }
              ]
            }
          }
          if (method === "shell.openExternal") {
            externalUrls.push(String(rec["url"] ?? ""))
            return { ok: true }
          }
          return {}
        },
        subscribe: () => () => {}
      })

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = (init?.method ?? "GET").toUpperCase()
        httpLog.push({ method, url })

        const json = (payload: unknown, status = 200) =>
          new Response(JSON.stringify(payload), {
            status,
            headers: { "content-type": "application/json" }
          })

        if (url === "/api/auth/me") {
          return json({
            authenticated: true,
            signedIn: true,
            isAdmin: false,
            mode: "required",
            workosEnabled: true,
            principal: { email: "dev@openagents.com", label: "Desktop Dev" },
            github: { connected: true, login: "dev", scopes: ["repo"], needsReauth: false }
          })
        }
        if (url === "/api/environments" && method === "POST") {
          return json({ environment: { id: "env_created_1" } })
        }
        if (url === "/api/desktop/token" && method === "POST") {
          return json({
            command: "node scripts/desktop-host-bridge.mjs --token tok_1",
            origin: "https://openagents.com",
            expiresAtMs: Date.now() + 86_400_000
          })
        }
        if (url === "/api/teams" && method === "POST") return json({ team: sampleTeam })
        if (url === "/api/teams/team_1" && method === "PATCH") return json({ team: sampleTeam })
        if (url === "/api/teams/team_1/members" && method === "POST") {
          return json({ kind: "invited" })
        }
        if (url === "/api/teams/invitations/inv_1/accept" && method === "POST") {
          return json({ team: sampleTeam })
        }
        if (url === "/api/projects" && method === "POST") return json({ project: sampleProject })
        if (url === "/api/projects/prj_1" && method === "PATCH") {
          return json({ project: { ...sampleProject, archived: true } })
        }
        if (url === "/api/projects/prj_1/memory" && method === "PUT") {
          return json({ project: { ...sampleProject, memoryDoc: "Updated memory" } })
        }
        if (
          url === "/api/projects/prj_1/coordinator/message" ||
          url === "/api/projects/prj_1/coordinator/launch-plan"
        ) {
          return json({
            action: "spawned_threads",
            coordinatorConversationId: "coord_prj_1",
            summary: "Spawned plan threads",
            spawnedThreadIds: ["thr_plan_1"],
            routedThreadId: null,
            routineId: null,
            mergedPrIds: []
          })
        }
        if (
          url === "/api/projects/prj_1/threads" ||
          url === "/api/projects/prj_1/routines/rtn_1/run"
        ) {
          return json({ thread: sampleThread })
        }
        if (url === "/api/projects/prj_1/mcp/connectors/mcp_1/oauth/start") {
          return json({ authorizeUrl: "https://mcp.linear.app/oauth/authorize?client_id=oa" })
        }
        if (url === "/api/projects/prj_1/mcp/connectors" && method === "GET") {
          return json({
            connectors: [
              {
                id: "mcp_1",
                name: "Linear",
                url: "https://mcp.linear.app",
                enabled: true,
                authMode: "oauth",
                status: "connected",
                toolCount: 1
              }
            ]
          })
        }
        if (url.startsWith("/api/projects/prj_1/mcp/tools")) {
          return json({
            tools: [
              {
                connectorId: "mcp_1",
                connectorName: "Linear",
                qualifiedName: "mcp_1__search",
                name: "search"
              }
            ],
            authRequired: [],
            errors: []
          })
        }
        return json({ ok: true })
      }) as typeof fetch

      const desktopLayers = makeDesktopClientLayers({
        convex: ConvexBrowserClient.layer({
          convexUrl: "https://convex.openagents.com",
          fetchSyncTokenOverride: async () => ({
            kind: "token",
            token: {
              token: "jwt_desktop_matrix",
              expiresAtMs: Date.now() + 600_000,
              issuer: "https://openagents.com",
              audience: "openagents-sync",
              accountId: "acct_desktop_1",
              sid: "sid_1",
              convexUrl: "https://convex.openagents.com"
            }
          }),
          buildWebSocketClient: () => Effect.succeed(makeFullMockConvexWs())
        }),
        cache: LocalCache.layerMemory,
        capabilities: PlatformCapabilities.layerDesktop
      })

      yield* Effect.gen(function*() {
        // --- Execute ALL 6 formerly-stubbed queries + merged Desktop queries ---
        const auth = yield* (yield* AuthStatusQuery)({ refresh: 1 })
        assert.isTrue(auth.signedIn)
        assert.strictEqual(auth.cloudStatus, "connected")
        assert.isTrue(auth.githubConnected)

        const hosts = yield* (yield* DesktopHostsQuery)({ refresh: 1 })
        assert.strictEqual(hosts.hosts[0]?.label, "Mac Pro Rack")

        const teams = yield* (yield* TeamsQuery)({ refresh: 1 })
        assert.strictEqual(teams.teams[0]?.name, "Platform Team")

        const teamDetails = yield* (yield* TeamDetailsQuery)({ teamId: "team_1", refresh: 1 })
        assert.strictEqual(teamDetails?.team.id, "team_1")

        const projectsChunk = yield* Stream.runCollect(
          Stream.take((yield* ProjectsQuery)({ refresh: 1 }), 1)
        )
        assert.strictEqual(projectsChunk[0]?.projects[0]?.id, "prj_1")

        const wsChunk = yield* Stream.runCollect(
          Stream.take((yield* ProjectWorkspaceQuery)({ projectId: "prj_1", refresh: 1 }), 1)
        )
        assert.strictEqual(wsChunk[0]?.workspace?.coordinatorConversationId, "coord_prj_1")

        // Verify ProjectWorkspaceQuery automatically registered cloud IDs in origin registry
        const registry = yield* DesktopSessionOriginRegistry
        assert.isTrue(registry.isCloudSessionId("coord_prj_1"))
        assert.isTrue(registry.isCloudSessionId("thr_cloud_1"))

        const mcpState = yield* (yield* ProjectMcpStateQuery)({ projectId: "prj_1", refresh: 1 })
        assert.strictEqual(mcpState.tools[0]?.name, "search")

        // EnvironmentsQuery merges local_mac (default!) + Cloud Convex sandbox environments
        const envs = yield* (yield* EnvironmentsQuery)({ refresh: 1 })
        assert.strictEqual(envs.environments[0]?.id, "local_mac")
        assert.isTrue(envs.environments[0]?.isDefault)
        assert.isTrue(envs.environments.some((e) => e.id === "env_cloud_1"))
        const cloudEnv = envs.environments.find((e) => e.id === "env_cloud_1")
        assert.isFalse(cloudEnv?.isDefault)

        // AccountBalancesQuery streams live Convex balance
        const balChunk = yield* Stream.runCollect(
          Stream.take((yield* AccountBalancesQuery)({ refresh: 1 }), 1)
        )
        assert.strictEqual(balChunk[0]?.balance?.paidMsat, 500_000)

        // ProviderAccountsQuery merges Convex cloud account + local DesktopBridge CLI account
        const provChunk = yield* Stream.runCollect(
          Stream.take((yield* ProviderAccountsQuery)({ refresh: 1 }), 1)
        )
        const provIds = provChunk[0]?.accounts.map((a) => a.providerAccountId) ?? []
        assert.isTrue(provIds.includes("pa_cloud_openai"))
        assert.isTrue(provIds.includes("local_cli_claude"))

        // ConversationsStreamQuery merges local + cloud conversations
        const convChunk = yield* Stream.runCollect(
          Stream.take((yield* ConversationsStreamQuery)({ refresh: 1 }), 1)
        )
        const convIds = convChunk[0]?.conversations.map((c) => c.id) ?? []
        assert.isTrue(convIds.includes("local-chat-1"))
        assert.isTrue(convIds.includes("conv_cloud_42"))
        assert.isTrue(registry.isDefinitelyLocalSessionId("local-chat-1"))
        assert.isTrue(registry.isCloudSessionId("conv_cloud_42"))

        // --- Execute ALL 37 formerly-stubbed commands and verify ZERO no-ops ---
        // Environments, GitHub & Desktop Hosts (5)
        assert.strictEqual(
          (yield* (yield* SaveEnvironmentCommand)({
            name: "Custom Env",
            repos: [{ slug: "OpenAgentsInc/openagents.com" }]
          }))._tag,
          "Saved"
        )
        assert.strictEqual((yield* (yield* DeleteEnvironmentCommand)({ id: "env_cloud_1" }))._tag, "Ok")
        assert.strictEqual((yield* (yield* DisconnectGitHubCommand)({}))._tag, "Ok")
        assert.strictEqual((yield* (yield* MintDesktopTokenCommand)({}))._tag, "Issued")
        assert.strictEqual(
          (yield* (yield* RevokeDesktopHostCommand)({ hostId: "host_remote_1" }))._tag,
          "Ok"
        )

        // Teams & Invitations (7)
        assert.strictEqual((yield* (yield* CreateTeamCommand)({ name: "Platform Team" }))._tag, "Saved")
        assert.strictEqual(
          (yield* (yield* UpdateTeamCommand)({ teamId: "team_1", name: "Platform" }))._tag,
          "Saved"
        )
        assert.strictEqual(
          (yield* (yield* InviteTeamMemberCommand)({
            teamId: "team_1",
            email: "ada@openagents.com",
            role: "member"
          }))._tag,
          "Done"
        )
        assert.strictEqual(
          (yield* (yield* UpdateTeamMemberRoleCommand)({
            teamId: "team_1",
            memberAccountId: "acct_2",
            role: "admin"
          }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* RemoveTeamMemberCommand)({
            teamId: "team_1",
            memberAccountId: "acct_2"
          }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* AcceptTeamInvitationCommand)({ inviteId: "inv_1" }))._tag,
          "Saved"
        )
        assert.strictEqual(
          (yield* (yield* RevokeTeamInvitationCommand)({ inviteId: "inv_1" }))._tag,
          "Ok"
        )

        // Projects CRUD (3)
        assert.strictEqual(
          (yield* (yield* SaveProjectCommand)({ name: "OpenAgents Desktop Parity" }))._tag,
          "Saved"
        )
        assert.strictEqual(
          (yield* (yield* ArchiveProjectCommand)({ id: "prj_1", archived: true }))._tag,
          "Saved"
        )
        assert.strictEqual((yield* (yield* DeleteProjectCommand)({ id: "prj_1" }))._tag, "Ok")

        // Coordinator & Threads (5)
        assert.strictEqual(
          (yield* (yield* SendCoordinatorMessageCommand)({
            projectId: "prj_1",
            text: "Audit desktop parity"
          }))._tag,
          "Handled"
        )
        assert.strictEqual(
          (yield* (yield* LaunchCoordinatorPlanCommand)({
            projectId: "prj_1",
            tasks: [
              {
                id: "task_1",
                title: "Verify layers",
                prompt: "Check DesktopLayers",
                branchName: "oa/verify",
                executionTarget: "cloud"
              }
            ]
          }))._tag,
          "Handled"
        )
        assert.isTrue(registry.isCloudSessionId("thr_plan_1"))
        assert.strictEqual(
          (yield* (yield* AnswerProjectThreadCommand)({
            projectId: "prj_1",
            threadId: "thr_cloud_1",
            answer: "Proceed"
          }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* SpawnProjectThreadCommand)({
            projectId: "prj_1",
            title: "Build check",
            prompt: "Run verify"
          }))._tag,
          "Spawned"
        )
        assert.strictEqual(
          (yield* (yield* PatchProjectThreadCommand)({
            projectId: "prj_1",
            threadId: "thr_cloud_1",
            triageState: "resolved"
          }))._tag,
          "Ok"
        )

        // Pull Requests (4)
        assert.strictEqual(
          (yield* (yield* UpsertPullRequestCommand)({
            projectId: "prj_1",
            conversationId: "thr_cloud_1",
            repoSlug: "OpenAgentsInc/openagents.com",
            title: "Desktop Parity"
          }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* SyncProjectPullRequestsCommand)({ projectId: "prj_1" }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* MergePullRequestCommand)({ projectId: "prj_1", prId: "pr_1" }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* PatchPullRequestCommand)({
            projectId: "prj_1",
            prId: "pr_1",
            autoFixCi: true
          }))._tag,
          "Ok"
        )

        // Library (4)
        assert.strictEqual(
          (yield* (yield* UpsertLibraryItemCommand)({
            projectId: "prj_1",
            kind: "artifact",
            title: "Parity Notes",
            content: "Notes"
          }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* UploadLibraryFileCommand)({
            projectId: "prj_1",
            fileName: "plan.txt",
            mimeType: "text/plain",
            file: new Blob(["hello desktop"], { type: "text/plain" })
          }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* AddLibraryCommentCommand)({
            projectId: "prj_1",
            itemId: "lib_1",
            text: "Looks good"
          }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* DeleteLibraryItemCommand)({
            projectId: "prj_1",
            itemId: "lib_1"
          }))._tag,
          "Ok"
        )

        // Routines (4)
        assert.strictEqual(
          (yield* (yield* UpsertRoutineCommand)({
            projectId: "prj_1",
            name: "Daily check",
            prompt: "Run checks"
          }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* ToggleRoutineCommand)({
            projectId: "prj_1",
            routineId: "rtn_1",
            enabled: false
          }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* RunRoutineNowCommand)({
            projectId: "prj_1",
            routineId: "rtn_1"
          }))._tag,
          "Spawned"
        )
        assert.strictEqual(
          (yield* (yield* DeleteRoutineCommand)({
            projectId: "prj_1",
            routineId: "rtn_1"
          }))._tag,
          "Ok"
        )

        // Connectors & Hosted MCP (4)
        assert.strictEqual(
          (yield* (yield* ToggleConnectorCommand)({
            projectId: "prj_1",
            connectorSlug: "github",
            enabled: true
          }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* UpsertProjectMcpConnectorCommand)({
            projectId: "prj_1",
            name: "Linear",
            url: "https://mcp.linear.app",
            enabled: true,
            authMode: "oauth"
          }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* DeleteProjectMcpConnectorCommand)({
            projectId: "prj_1",
            connectorId: "mcp_1"
          }))._tag,
          "Ok"
        )
        assert.strictEqual(
          (yield* (yield* StartProjectMcpOAuthCommand)({
            projectId: "prj_1",
            connectorId: "mcp_1"
          }))._tag,
          "Ok"
        )

        // Memory (1)
        assert.strictEqual(
          (yield* (yield* UpdateProjectMemoryCommand)({
            projectId: "prj_1",
            mode: "replace",
            text: "Updated memory"
          }))._tag,
          "Saved"
        )
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestHost.layer(),
            Query.layer(),
            Layer.succeed(Renderer.Refs, { lookup: () => Effect.succeed(Option.none()) }),
            Layer.succeed(Html.Host, {
              focus: () => {},
              blur: () => {},
              scrollIntoView: () => {},
              measure: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 }),
              select: () => {},
              requestSubmit: () => false,
              showPicker: () => false
            }),
            desktopLayers
          )
        )
      )

      // Assert every one of the 37 command routes was genuinely invoked over HTTP
      const hit = (method: string, url: string) =>
        httpLog.some((e) => e.method === method && e.url === url)

      const expectedRoutes: ReadonlyArray<readonly [string, string]> = [
        ["POST", "/api/environments"],
        ["DELETE", "/api/environments/env_cloud_1"],
        ["POST", "/api/auth/github/disconnect"],
        ["POST", "/api/desktop/token"],
        ["POST", "/api/desktop/hosts/host_remote_1/revoke"],
        ["POST", "/api/teams"],
        ["PATCH", "/api/teams/team_1"],
        ["POST", "/api/teams/team_1/members"],
        ["PATCH", "/api/teams/team_1/members/acct_2"],
        ["DELETE", "/api/teams/team_1/members/acct_2"],
        ["POST", "/api/teams/invitations/inv_1/accept"],
        ["DELETE", "/api/teams/invitations/inv_1"],
        ["POST", "/api/projects"],
        ["PATCH", "/api/projects/prj_1"],
        ["DELETE", "/api/projects/prj_1"],
        ["POST", "/api/projects/prj_1/coordinator/message"],
        ["POST", "/api/projects/prj_1/coordinator/launch-plan"],
        ["POST", "/api/projects/prj_1/threads/thr_cloud_1/answer"],
        ["POST", "/api/projects/prj_1/threads"],
        ["PATCH", "/api/projects/prj_1/threads/thr_cloud_1"],
        ["POST", "/api/projects/prj_1/prs"],
        ["POST", "/api/projects/prj_1/prs/sync"],
        ["POST", "/api/projects/prj_1/prs/pr_1/merge"],
        ["PATCH", "/api/projects/prj_1/prs/pr_1"],
        ["POST", "/api/projects/prj_1/library"],
        ["POST", "/api/projects/prj_1/library/upload"],
        ["POST", "/api/projects/prj_1/library/lib_1/comments"],
        ["DELETE", "/api/projects/prj_1/library/lib_1"],
        ["POST", "/api/projects/prj_1/routines"],
        ["PATCH", "/api/projects/prj_1/routines/rtn_1"],
        ["POST", "/api/projects/prj_1/routines/rtn_1/run"],
        ["DELETE", "/api/projects/prj_1/routines/rtn_1"],
        ["PUT", "/api/projects/prj_1/connectors/github"],
        ["POST", "/api/projects/prj_1/mcp/connectors"],
        ["DELETE", "/api/projects/prj_1/mcp/connectors/mcp_1"],
        ["POST", "/api/projects/prj_1/mcp/connectors/mcp_1/oauth/start"],
        ["PUT", "/api/projects/prj_1/memory"]
      ]

      expect(expectedRoutes).toHaveLength(37)
      for (const [method, url] of expectedRoutes) {
        expect(hit(method, url), `Expected ${method} ${url} to be executed`).toBe(true)
      }
      // MCP OAuth on Desktop opened via native shell.openExternal instead of hijacking WebView
      expect(externalUrls).toContain("https://mcp.linear.app/oauth/authorize?client_id=oa")
    })
  )

  it.effect("routes Cloud Coordinator/Threads + Workspace Inspector to Cloud while keeping Local sessions 100% offline-safe", () =>
    Effect.gen(function*() {
      const rpcCalls: Array<{ readonly method: string; readonly params: unknown }> = []
      const httpCalls: Array<{ readonly method: string; readonly url: string }> = []

      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.2.0" },
        invoke: async (method, params) => {
          rpcCalls.push({ method, params })
          const rec = (params ?? {}) as Record<string, unknown>
          if (method === "sessions.create") {
            return { id: "local-created-7", title: String(rec["title"] ?? "") }
          }
          if (method === "sessions.get") {
            const sid = String(rec["sessionId"] ?? "")
            if (sid === "uuid-cloud-deeplink-99") {
              return { sessionId: sid, rawChatJson: null, running: false, liveLines: [], title: "" }
            }
            return {
              sessionId: sid,
              title: "Offline Local Chat",
              cwd: "/Users/dev/work/openagents.com",
              model: "google/gemini-4-neon",
              running: false,
              rawChatJson: null
            }
          }
          if (method === "workspace.tree") {
            return { cwd: "/Users/dev/work/openagents.com", dir: "", entries: [{ name: "LOCAL.md", path: "LOCAL.md", kind: "file", size: 10 }] }
          }
          if (method === "workspace.file") {
            return { path: String(rec["path"] ?? ""), content: "local-content", truncated: false, bytes: 13, language: "text" }
          }
          if (method === "workspace.diff") {
            return { cwd: "/Users/dev/work/openagents.com", isGitRepo: true, branch: "local-branch", clean: true, files: [], rawDiff: "" }
          }
          return { ok: true }
        },
        subscribe: () => () => {}
      })

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = (init?.method ?? "GET").toUpperCase()
        httpCalls.push({ method, url })
        if (url === "/api/v1/conversations" && method === "POST") {
          return new Response(
            JSON.stringify({ conversation: { id: "cloud-conv-9", title: "Cloud Team Chat" } }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.startsWith("/api/workspace/tree")) {
          return new Response(
            JSON.stringify({ cwd: "/workspace/cloud", dir: "", entries: [{ name: "CLOUD.md", path: "CLOUD.md", kind: "file", size: 12 }] }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.startsWith("/api/workspace/file")) {
          return new Response(
            JSON.stringify({ path: "CLOUD.md", content: "cloud-content", truncated: false, bytes: 13, language: "markdown" }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.startsWith("/api/workspace/diff")) {
          return new Response(
            JSON.stringify({ cwd: "/workspace/cloud", isGitRepo: true, branch: "oa/cloud-branch", clean: true, files: [], rawDiff: "" }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }) as typeof fetch

      const desktopLayers = makeDesktopClientLayers({
        convex: ConvexBrowserClient.layer({
          convexUrl: "https://convex.openagents.com",
          fetchSyncTokenOverride: async () => ({
            kind: "token",
            token: {
              token: "jwt_hybrid",
              expiresAtMs: Date.now() + 600_000,
              issuer: "https://openagents.com",
              audience: "openagents-sync",
              accountId: "acct_desktop_1",
              sid: "sid_1",
              convexUrl: "https://convex.openagents.com"
            }
          }),
          buildWebSocketClient: () => Effect.succeed(makeFullMockConvexWs())
        }),
        cache: LocalCache.layerMemory
      })

      yield* Effect.gen(function*() {
        const streamSvc = yield* SessionStream
        const startTurn = yield* StartTurnCommand
        const approve = yield* ApproveCommand
        const steer = yield* SteerCommand
        const stop = yield* StopCommand
        const createConv = yield* CreateConversationCommand
        const updateMeta = yield* UpdateConversationMetaCommand
        const treeQ = yield* WorkspaceTreeQuery
        const fileQ = yield* WorkspaceFileQuery
        const diffQ = yield* WorkspaceDiffQuery

        // 1. Cloud Coordinator (`coord_prj_1`) routes stream, steer, stop, and workspace reads to Cloud
        const coordSnaps = yield* Stream.runCollect(
          Stream.take(streamSvc({ sessionId: "coord_prj_1" }), 1)
        )
        assert.strictEqual(coordSnaps[0]?.messages[1]?.text, "Coordinator live over Convex on Desktop.")
        yield* steer({ sessionId: "coord_prj_1", steer: "Focus on tests", turn: 1 })
        yield* stop({ sessionId: "coord_prj_1" })
        yield* approve({ sessionId: "coord_prj_1", ticket: 7, answer: true })
        const cloudTree = yield* treeQ({ sessionId: "coord_prj_1", dir: "", refresh: 1 })
        const cloudFile = yield* fileQ({ sessionId: "coord_prj_1", path: "CLOUD.md", refresh: 1 })
        const cloudDiff = yield* diffQ({ sessionId: "coord_prj_1", refresh: 1 })
        assert.strictEqual(cloudTree.entries[0]?.name, "CLOUD.md")
        assert.strictEqual(cloudFile.content, "cloud-content")
        assert.strictEqual(cloudDiff.branch, "oa/cloud-branch")

        // 2. Ambiguous deep-linked UUID checks local sessions.get then switches to Convex when cloud snapshot exists
        const deepLinkSnaps = yield* Stream.runCollect(
          Stream.take(streamSvc({ sessionId: "uuid-cloud-deeplink-99" }), 1)
        )
        assert.strictEqual(deepLinkSnaps[0]?.title, "Cloud Deep Link Thread")

        // 3. Cloud-scoped CreateConversation routes to Cloud HTTP and registers cloud origin
        const cloudCreated = yield* createConv({ title: "Cloud Team Chat", projectId: "prj_1" })
        assert.strictEqual(cloudCreated._tag, "Created")
        if (cloudCreated._tag === "Created") {
          yield* startTurn({
            sessionId: cloudCreated.id,
            task: "Cloud turn",
            model: "google/gemini-4-neon",
            effort: "low",
            gated: false
          })
          yield* updateMeta({ id: cloudCreated.id, pinned: true })
        }

        // 4. Local sessions stay 100% local via DesktopBridge (even when fetch throws offline!)
        const savedFetch = globalThis.fetch
        globalThis.fetch = (async () => {
          throw new TypeError("Failed to fetch")
        }) as typeof fetch
        try {
          const localCreated = yield* createConv({ title: "Offline Local" })
          assert.strictEqual(localCreated._tag, "Created")
          const localId = localCreated._tag === "Created" ? localCreated.id : "local-created-7"

          const localSnaps = yield* Stream.runCollect(Stream.take(streamSvc({ sessionId: localId }), 1))
          assert.strictEqual(localSnaps[0]?.title, "Offline Local Chat")
          yield* startTurn({
            sessionId: localId,
            task: "Run locally offline",
            model: "google/gemini-4-neon",
            effort: "low",
            gated: false,
            environmentId: "local_mac"
          })
          yield* steer({ sessionId: localId, steer: "Keep offline", turn: 1 })
          yield* approve({ sessionId: localId, ticket: 1, answer: true })
          yield* stop({ sessionId: localId })
          yield* updateMeta({ id: localId, pinned: true })

          const localTree = yield* treeQ({ sessionId: localId, dir: "", refresh: 1 })
          const localFile = yield* fileQ({ sessionId: localId, path: "LOCAL.md", refresh: 1 })
          const localDiff = yield* diffQ({ sessionId: localId, refresh: 1 })
          assert.strictEqual(localTree.entries[0]?.name, "LOCAL.md")
          assert.strictEqual(localFile.content, "local-content")
          assert.strictEqual(localDiff.branch, "local-branch")
        } finally {
          globalThis.fetch = savedFetch
        }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestHost.layer(),
            Query.layer(),
            Layer.succeed(Renderer.Refs, { lookup: () => Effect.succeed(Option.none()) }),
            Layer.succeed(Html.Host, {
              focus: () => {},
              blur: () => {},
              scrollIntoView: () => {},
              measure: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 }),
              select: () => {},
              requestSubmit: () => false,
              showPicker: () => false
            }),
            desktopLayers
          )
        )
      )

      expect(httpCalls.some((c) => c.url === "/api/sessions/coord_prj_1/steer")).toBe(true)
      expect(httpCalls.some((c) => c.url === "/api/sessions/coord_prj_1/stop")).toBe(true)
      expect(httpCalls.some((c) => c.url === "/api/sessions/coord_prj_1/approve")).toBe(true)
      expect(httpCalls.some((c) => c.url === "/api/sessions/cloud-conv-9/turn")).toBe(true)
      expect(httpCalls.some((c) => c.url === "/api/v1/conversations/cloud-conv-9/meta")).toBe(true)
      expect(httpCalls.some((c) => c.url.startsWith("/api/workspace/tree?dir=&sessionId=coord_prj_1"))).toBe(true)

      expect(rpcCalls.some((c) => c.method === "runs.startTurn")).toBe(true)
      expect(rpcCalls.some((c) => c.method === "runs.steer")).toBe(true)
      expect(rpcCalls.some((c) => c.method === "runs.answerPermit")).toBe(true)
      expect(rpcCalls.some((c) => c.method === "runs.stop")).toBe(true)
      expect(rpcCalls.some((c) => c.method === "sessions.updateMeta")).toBe(true)
      expect(
        rpcCalls.some(
          (c) =>
            c.method === "workspace.tree" &&
            (c.params as Record<string, unknown>)["sessionId"] === "local-created-7"
        )
      ).toBe(true)
    })
  )

  it.effect("Play: authenticated Desktop exposes Projects, Teams & Environments nav and renders live Convex Projects v2, Teams, and merged Environments", () =>
    Effect.gen(function*() {
      const httpLog: Array<{ readonly method: string; readonly url: string }> = []

      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.2.0" },
        invoke: async (method) => {
          switch (method) {
            case "app.getState":
              return sampleHostState
            case "account.getStatus":
              return { signedIn: true, email: "dev@openagents.com", label: "Desktop Dev" }
            case "sessions.list":
              return {
                conversations: [
                  {
                    id: "local-chat-1",
                    account: "local",
                    revision: 1,
                    title: "Local Metal Session",
                    sourceDevice: "mac-desktop",
                    workspace: "/Users/dev/work/openagents.com",
                    pinned: false,
                    archived: false,
                    lastEventId: 2,
                    createdAtMs: 1_795_000_000_000,
                    updatedAtMs: 1_795_000_400_000
                  }
                ]
              }
            case "sessions.get":
              return {
                sessionId: "local-chat-1",
                title: "Local Metal Session",
                cwd: "/Users/dev/work/openagents.com",
                model: "google/gemini-4-neon",
                running: false,
                rawChatJson: null
              }
            case "providers.listAccounts":
              return { accounts: [] }
            default:
              return {}
          }
        },
        subscribe: () => () => {}
      })

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = (init?.method ?? "GET").toUpperCase()
        httpLog.push({ method, url })
        if (url === "/api/auth/me") {
          return new Response(
            JSON.stringify({
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              mode: "required",
              workosEnabled: true,
              principal: { email: "dev@openagents.com", label: "Desktop Dev" },
              github: { connected: true, login: "dev", scopes: ["repo"], needsReauth: false }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url === "/api/projects/prj_1/mcp/connectors") {
          return new Response(JSON.stringify({ connectors: [] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url === "/api/projects/prj_1/coordinator/message" && method === "POST") {
          return new Response(
            JSON.stringify({
              action: "spawned_threads",
              coordinatorConversationId: "coord_prj_1",
              summary: "Dispatched from Desktop",
              spawnedThreadIds: [],
              routedThreadId: null,
              routineId: null,
              mergedPrIds: []
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }) as typeof fetch

      const desktopLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat/local-chat-1" }),
        TestHost.layer(),
        makeDesktopClientLayers({
          convex: ConvexBrowserClient.layer({
            convexUrl: "https://convex.openagents.com",
            fetchSyncTokenOverride: async () => ({
              kind: "token",
              token: {
                token: "jwt_play_auth",
                expiresAtMs: Date.now() + 600_000,
                issuer: "https://openagents.com",
                audience: "openagents-sync",
                accountId: "acct_desktop_1",
                sid: "sid_1",
                convexUrl: "https://convex.openagents.com"
              }
            }),
            buildWebSocketClient: () => Effect.succeed(makeFullMockConvexWs())
          }),
          cache: LocalCache.layerMemory
        })
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("80 millis")

        // All 3 previously-hidden Desktop cloud nav buttons exist!
        yield* play.expect(Locator.testId("sidebar-projects-btn")).toExist()
        yield* play.expect(Locator.testId("rail-teams-btn")).toExist()
        yield* play.expect(Locator.testId("header-environments-btn")).toExist()
        // Local folder picker remains intact on Desktop
        yield* play.expect(Locator.testId("sidebar-pick-folder-btn")).toExist()

        // Navigate to Projects -> open Project Workspace -> verify Convex Coordinator stream & tabs
        yield* play.click(Locator.testId("sidebar-projects-btn"))
        yield* TestClock.adjust("80 millis")
        yield* play.expect(Locator.testId("projects-page")).toExist()
        yield* play.expect(Locator.text("OpenAgents Desktop Parity")).toExist()

        yield* play.click(Locator.testId("project-use-prj_1"))
        yield* TestClock.adjust("80 millis")
        yield* play.expect(Locator.testId("project-workspace-not-found")).toBeAbsent()
        yield* play.expect(Locator.text("Coordinator live over Convex on Desktop.")).toExist()
        yield* play.expect(Locator.text("Wire Desktop Convex Sync")).toExist()

        // Navigate to Teams -> verify Convex team renders
        yield* play.click(Locator.testId("rail-teams-btn"))
        yield* TestClock.adjust("80 millis")
        yield* play.expect(Locator.testId("teams-page")).toExist()
        yield* play.expect(Locator.text("Platform Team")).toExist()

        // Navigate to Environments -> verify BOTH local_mac AND cloud sandbox + connected machine render
        yield* play.click(Locator.testId("header-environments-btn"))
        yield* TestClock.adjust("80 millis")
        yield* play.expect(Locator.testId("environments-page")).toExist()
        yield* play.expect(Locator.testId("env-card-local_mac")).toExist()
        yield* play.expect(Locator.testId("env-card-env_cloud_1")).toExist()
        yield* play.expect(Locator.testId("desktop-host-host_remote_1")).toExist()
      }).pipe(Effect.provide(desktopLayer))

      expect(httpLog.some((e) => e.url === "/api/auth/me")).toBe(true)
    })
  )

  it.effect("Play: offline/unauthenticated Desktop keeps local oa-worker chat & workspace reads 100% usable with zero /login redirect and renders monochrome sign-in/offline states on cloud pages", () =>
    Effect.gen(function*() {
      const listeners = new Set<(ev: DesktopBridgeEvent) => void>()
      const rpcCalls: Array<{ readonly method: string; readonly params: unknown }> = []
      let signedIn = false
      let cloudOnline = false

      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.2.0" },
        invoke: async (method, params) => {
          rpcCalls.push({ method, params })
          switch (method) {
            case "app.getState":
              return sampleHostState
            case "account.getStatus":
              return signedIn
                ? { signedIn: true, email: "dev@openagents.com", label: "Desktop Dev" }
                : { signedIn: false, email: null, label: "Local Workspace" }
            case "account.magicStart":
              return { ok: true, pending: "wp_1", workos: true }
            case "account.magicVerify":
              signedIn = true
              cloudOnline = true
              return { state: "ok" }
            case "account.action":
              if ((params as Record<string, unknown>)?.["action"] === "logout") {
                signedIn = false
                cloudOnline = false
              }
              return { ok: true }
            case "sessions.list":
              return {
                conversations: [
                  {
                    id: "local-offline-1",
                    account: "local",
                    revision: 1,
                    title: "Offline Local Chat",
                    sourceDevice: "mac-desktop",
                    workspace: "/Users/dev/work/openagents.com",
                    pinned: false,
                    archived: false,
                    lastEventId: 1,
                    createdAtMs: 1_795_000_000_000,
                    updatedAtMs: 1_795_000_000_000
                  }
                ]
              }
            case "sessions.get":
              return {
                sessionId: "local-offline-1",
                title: "Offline Local Chat",
                cwd: "/Users/dev/work/openagents.com",
                model: "google/gemini-4-neon",
                running: false,
                rawChatJson: null
              }
            case "runs.startTurn":
              queueMicrotask(() => {
                for (const fn of listeners) {
                  fn({
                    topic: "runs.workerLines",
                    seq: 1,
                    payload: {
                      sessionId: "local-offline-1",
                      lines: [
                        JSON.stringify({ kind: "turn", turn: 1, source: "user", id: "t1", text: "Hello offline" }),
                        JSON.stringify({ kind: "reply", text: "Local oa-worker replied offline!" }),
                        JSON.stringify({ kind: "ended", ending: "finished", text: "Local oa-worker replied offline!" })
                      ]
                    }
                  })
                }
              })
              return { ok: true }
            case "workspace.diff":
              return {
                cwd: "/Users/dev/work/openagents.com",
                isGitRepo: true,
                branch: "offline-branch",
                clean: true,
                files: [],
                rawDiff: ""
              }
            case "workspace.tree":
              return {
                cwd: "/Users/dev/work/openagents.com",
                dir: "",
                entries: [{ name: "README.md", path: "README.md", kind: "file", size: 42 }]
              }
            case "providers.listAccounts":
              return {
                accounts: [
                  makeManagedProviderAccount("desktop", 10_000),
                  {
                    providerAccountId: "local_cli_claude",
                    accountId: "desktop",
                    provider: "anthropic",
                    label: "Claude CLI (Local)",
                    authKind: "local_cli_discovered",
                    executionScope: "local_only",
                    identitySummary: "local",
                    availableModels: [...defaultModelsForProvider("anthropic")],
                    status: "connected",
                    updatedMs: 10_000
                  }
                ]
              }
            default:
              return {}
          }
        },
        subscribe: (fn) => {
          listeners.add(fn)
          return () => listeners.delete(fn)
        }
      })

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input)
        if (!cloudOnline) {
          throw new TypeError("Failed to fetch")
        }
        if (url === "/api/auth/me") {
          return new Response(
            JSON.stringify({
              authenticated: true,
              signedIn: true,
              isAdmin: false,
              mode: "required",
              workosEnabled: true,
              principal: { email: "dev@openagents.com", label: "Desktop Dev" },
              github: { connected: false, login: null, scopes: [], needsReauth: false }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.startsWith("/api/projects")) {
          return new Response(JSON.stringify({ projects: [sampleProject] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url === "/api/teams") {
          return new Response(JSON.stringify({ teams: [sampleTeam], pendingInvitations: [] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url === "/api/environments") {
          return new Response(JSON.stringify({ environments: [], cachedRepos: [] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url === "/api/desktop/hosts") {
          return new Response(JSON.stringify({ hosts: [], audit: [] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }) as typeof fetch

      let clearAuthCalls = 0
      const convexLayer = Layer.effect(
        ConvexBrowserClient,
        Effect.gen(function*() {
          const base = yield* ConvexBrowserClient.make({
            convexUrl: "https://convex.openagents.com",
            fetchSyncTokenOverride: async () =>
              signedIn && cloudOnline
                ? {
                  kind: "token",
                  token: {
                    token: "jwt_after_login",
                    expiresAtMs: Date.now() + 600_000,
                    issuer: "https://openagents.com",
                    audience: "openagents-sync",
                    accountId: "acct_desktop_1",
                    sid: "sid_1",
                    convexUrl: "https://convex.openagents.com"
                  }
                }
                : { kind: "signed_out" },
            buildWebSocketClient: () => Effect.succeed(makeFullMockConvexWs())
          })
          return ConvexBrowserClient.of({
            ...base,
            clearAuthCache: () => {
              clearAuthCalls += 1
              return base.clearAuthCache()
            }
          })
        })
      )

      // 1. Offline unauthenticated local chat + Inspector + Cloud sign-in pages
      const offlineLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/chat/local-offline-1" }),
        TestHost.layer(),
        makeDesktopClientLayers({
          convex: convexLayer,
          cache: LocalCache.layerMemory
        })
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("80 millis")

        // NEVER redirected to /login while offline/unauthenticated on Desktop!
        yield* play.expect(Locator.testId("auth-redirect-screen")).toBeAbsent()
        yield* play.expect(Locator.testId("login-page")).toBeAbsent()
        yield* play.expect(Locator.testId("composer-input")).toExist()

        // Local oa-worker chat works 100% offline
        yield* play.type(Locator.testId("composer-input"), "Hello offline")
        yield* play.click(Locator.testId("composer-send"))
        yield* TestClock.adjust("80 millis")
        yield* play.expect(Locator.text("Local oa-worker replied offline!")).toExist()

        // Local Inspector Diffs & Files work 100% offline with sessionId forwarded
        yield* play.click(Locator.testId("toggle-inspector-btn"))
        yield* TestClock.adjust("60 millis")
        yield* play.expect(Locator.text("offline-branch")).toExist()
        yield* play.click(Locator.testId("tab-files"))
        yield* TestClock.adjust("60 millis")
        yield* play.expect(Locator.testId("ws-entry-README.md")).toExist()
        expect(
          rpcCalls.some(
            (c) =>
              c.method === "workspace.tree" &&
              (c.params as Record<string, unknown>)["sessionId"] === "local-offline-1"
          )
        ).toBe(true)

        // /teams shows monochrome sign-in state
        yield* play.click(Locator.testId("rail-teams-btn"))
        yield* TestClock.adjust("60 millis")
        yield* play.expect(Locator.testId("teams-signin-state")).toExist()
        yield* play.expect(Locator.testId("teams-signin-btn")).toExist()

        // /environments keeps local_mac visible AND renders sign-in alert
        yield* play.click(Locator.testId("header-environments-btn"))
        yield* TestClock.adjust("60 millis")
        yield* play.expect(Locator.testId("env-card-local_mac")).toExist()
        yield* play.expect(Locator.testId("environments-signin-alert")).toExist()
        yield* play.expect(Locator.testId("environments-signin-btn")).toExist()

        // /projects shows monochrome sign-in state and clicking Sign in opens LoginPage
        yield* play.click(Locator.testId("sidebar-projects-btn"))
        yield* TestClock.adjust("60 millis")
        yield* play.expect(Locator.testId("projects-signin-state")).toExist()
        yield* play.click(Locator.testId("projects-signin-btn"))
        yield* TestClock.adjust("60 millis")
        yield* play.expect(Locator.testId("login-page")).toExist()

        // Sign in via magic auth on Desktop -> refreshes cloud queries -> project appears!
        yield* play.type(Locator.testId("login-email-input"), "dev@openagents.com")
        yield* play.click(Locator.testId("login-submit-email"))
        yield* TestClock.adjust("50 millis")
        yield* play.type(Locator.testId("login-code-input"), "123456")
        yield* play.click(Locator.testId("login-submit-code"))
        yield* TestClock.adjust("80 millis")
        yield* play.expect(Locator.testId("login-page")).toBeAbsent()
        expect(clearAuthCalls).toBeGreaterThanOrEqual(1)

        yield* play.click(Locator.testId("sidebar-projects-btn"))
        yield* TestClock.adjust("80 millis")
        yield* play.expect(Locator.text("OpenAgents Desktop Parity")).toExist()

        // Sign out on Desktop -> stays in-SPA, calls account.action(logout), clears Convex auth cache!
        const prevClearCalls = clearAuthCalls
        yield* play.click(Locator.testId("rail-home-btn"))
        yield* TestClock.adjust("40 millis")
        yield* play.click(Locator.testId("header-palette-btn"))
        yield* TestClock.adjust("40 millis")
        yield* play.click(Locator.testId("palette-item-open-settings"))
        yield* TestClock.adjust("60 millis")
        yield* play.expect(Locator.testId("account-modal-signout-btn")).toExist()
        yield* play.click(Locator.testId("account-modal-signout-btn"))
        yield* TestClock.adjust("80 millis")

        expect(clearAuthCalls).toBeGreaterThan(prevClearCalls)
        expect(
          rpcCalls.some(
            (c) =>
              c.method === "account.action" &&
              (c.params as Record<string, unknown>)["action"] === "logout"
          )
        ).toBe(true)
        // Stayed in-SPA on Settings and now shows settings-signin-btn!
        yield* play.expect(Locator.testId("settings-page")).toExist()
        yield* play.expect(Locator.testId("settings-signin-btn")).toExist()
        // Connected Accounts shows local CLI provider + quiet monochrome notice
        yield* play.click(Locator.testId("settings-nav-accounts"))
        yield* TestClock.adjust("60 millis")
        yield* play.expect(Locator.testId("connected-accounts-signin-alert")).toExist()
        yield* play.expect(Locator.testId("connected-account-row-local_cli_claude")).toExist()
      }).pipe(Effect.provide(offlineLayer))

      // 2. Unauthenticated direct deep link to /projects/prj_1 shows sign-in state (NEVER not-found!)
      signedIn = false
      cloudOnline = false
      const unauthWorkspaceLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/projects/prj_1" }),
        TestHost.layer(),
        makeDesktopClientLayers({
          convex: ConvexBrowserClient.layerDisabled,
          cache: LocalCache.layerMemory
        })
      )
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("80 millis")
        yield* play.expect(Locator.testId("project-workspace-signin-state")).toExist()
        yield* play.expect(Locator.testId("project-workspace-signin-btn")).toExist()
        yield* play.expect(Locator.testId("project-workspace-not-found")).toBeAbsent()
      }).pipe(Effect.provide(unauthWorkspaceLayer))

      // 3. Signed-in OFFLINE Desktop shows monochrome offline/retry states (NEVER not-found!)
      signedIn = true
      cloudOnline = false
      let retryClearCalls = 0
      const signedInOfflineLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/projects/prj_1" }),
        TestHost.layer(),
        makeDesktopClientLayers({
          convex: Layer.succeed(
            ConvexBrowserClient,
            ConvexBrowserClient.of({
              configuredUrl: "https://convex.openagents.com",
              fetchSyncToken: () => Effect.succeed(null),
              getAccountId: () => Effect.succeed(null),
              getClient: () => Effect.succeed(null),
              clearAuthCache: () =>
                Effect.sync(() => {
                  retryClearCalls += 1
                })
            })
          ),
          cache: LocalCache.layerMemory
        })
      )
      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("80 millis")
        yield* play.expect(Locator.testId("project-workspace-offline-state")).toExist()
        yield* play.expect(Locator.testId("project-workspace-retry-btn")).toExist()
        yield* play.expect(Locator.testId("project-workspace-not-found")).toBeAbsent()

        yield* play.click(Locator.testId("sidebar-projects-btn"))
        yield* TestClock.adjust("60 millis")
        yield* play.expect(Locator.testId("projects-offline-state")).toExist()
        yield* play.expect(Locator.testId("projects-retry-btn")).toExist()
        yield* play.click(Locator.testId("projects-retry-btn"))
        yield* TestClock.adjust("60 millis")
        expect(retryClearCalls).toBeGreaterThanOrEqual(1)

        yield* play.click(Locator.testId("rail-teams-btn"))
        yield* TestClock.adjust("60 millis")
        yield* play.expect(Locator.testId("teams-offline-alert")).toExist()
        yield* play.expect(Locator.testId("teams-retry-btn")).toExist()

        yield* play.click(Locator.testId("header-environments-btn"))
        yield* TestClock.adjust("60 millis")
        yield* play.expect(Locator.testId("env-card-local_mac")).toExist()
        yield* play.expect(Locator.testId("environments-offline-alert")).toExist()
        yield* play.expect(Locator.testId("environments-retry-btn")).toExist()
      }).pipe(Effect.provide(signedInOfflineLayer))
    })
  )

  it("R2 regression: installDesktopFetchBridge hardens opaque origin='null' URLs, headers, Request.signal, SSE routing/teardown, WHATWG statuses, Blob bodies & invalid base64", async () => {
    const rpcLog: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = []
    const baseFetchUrls: Array<string> = []
    const listeners = new Set<(ev: DesktopBridgeEvent) => void>()

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      baseFetchUrls.push(url)
      return new Response(JSON.stringify({ bypassed: true, url }), {
        status: 200,
        headers: { "content-type": "application/json" }
      })
    }) as typeof fetch

    setDesktopBridgeTestAdapter({
      initMeta: { os: "macos", appVersion: "1.2.0", httpProxySupported: true },
      invoke: async (method, params) => {
        const rec = (params ?? {}) as Record<string, unknown>
        rpcLog.push({ method, params: rec })
        if (method === "http.request") {
          const p = String(rec["path"] ?? "")
          if (p === "/api/status-101") return { status: 101, body: "" }
          if (p === "/api/status-999") return { status: 999, body: "" }
          if (p === "/api/bad-base64") return { status: 200, bodyBase64: "%%%not-valid-base64%%%" }
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              proxied: true,
              method: rec["method"],
              path: p,
              headers: rec["headers"],
              body: rec["body"] ?? null
            })
          }
        }
        if (method === "http.sseOpen") {
          const p = String(rec["path"] ?? "")
          const streamId = String(rec["streamId"] ?? "")
          if (p === "/api/sse-204/stream") return { status: 204 }
          if (p === "/api/sse-999/stream") return { status: 999 }
          if (p === "/api/sse-101/stream") return { status: 101 }
          if (p === "/api/sse-err/stream") {
            queueMicrotask(() => {
              for (const fn of listeners) {
                fn({ topic: "http.sseError", seq: 1, payload: { streamId, message: "boom" } })
              }
            })
            return { status: 200 }
          }
          queueMicrotask(() => {
            for (const fn of listeners) {
              fn({ topic: "http.sseChunk", seq: 1, payload: { streamId, chunk: "data: ok\n\n" } })
              fn({ topic: "http.sseEnd", seq: 2, payload: { streamId } })
            }
          })
          return { status: 200 }
        }
        if (method === "http.sseClose") {
          return { ok: true }
        }
        return {}
      },
      subscribe: (fn) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      }
    })

    const origLocation = window.location
    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        href: "openagents://app/index.html",
        origin: "null",
        protocol: "openagents:"
      }
    })

    try {
      uninstallFetchBridge = installDesktopFetchBridge()

      // 1. Disallowed URLs under real WHATWG opaque origin="null" MUST bypass to baseFetch (0 RPCs)
      const disallowed = [
        "file:///api/secrets",
        "custom://evil.com/api/auth/me",
        "//evil.example/api/secrets",
        "openagents://evil.example/api/secrets",
        "https://evil.example/api/secrets",
        "/api/../admin",
        "/api/foo\\bar",
        "/api/projects\r\nX-Injected: 1"
      ]
      for (const badUrl of disallowed) {
        await fetch(badUrl)
      }
      expect(rpcLog.length).toBe(0)
      expect(baseFetchUrls).toEqual(disallowed)

      // 2. Allowed relative & openagents://app URLs normalize cleanly and strip #hash
      const hashRes = await fetch("/api/projects?q=1#frag")
      const hashJson = (await hashRes.json()) as { path: string }
      expect(hashJson.path).toBe("/api/projects?q=1")

      const appSchemeRes = await fetch("openagents://app/api/teams#section")
      const appSchemeJson = (await appSchemeRes.json()) as { path: string }
      expect(appSchemeJson.path).toBe("/api/teams")

      // 3. Strips Authorization, Cookie, Host, Origin headers (both Request & init.headers)
      const reqWithSensitiveHeaders = new Request("openagents://app/api/projects", {
        method: "GET",
        headers: {
          Authorization: "Bearer stolen",
          Cookie: "oa_session=evil",
          "X-Custom": "keep-me"
        }
      })
      const strippedRes = await fetch(reqWithSensitiveHeaders, {
        headers: {
          authorization: "Bearer override",
          cookie: "sid=bad",
          host: "evil.example",
          origin: "https://evil.example",
          "x-trace": "trace-1"
        }
      })
      const strippedJson = (await strippedRes.json()) as { headers: Record<string, string> }
      expect(strippedJson.headers["authorization"]).toBeUndefined()
      expect(strippedJson.headers["cookie"]).toBeUndefined()
      expect(strippedJson.headers["host"]).toBeUndefined()
      expect(strippedJson.headers["origin"]).toBeUndefined()
      expect(strippedJson.headers["x-trace"]).toBe("trace-1")

      // 4. Honors Request.signal when init.signal is omitted
      const preAborted = new AbortController()
      preAborted.abort()
      const rpcCountBeforeAbort = rpcLog.length
      let threwAbort = false
      try {
        await fetch(new Request("openagents://app/api/projects", { signal: preAborted.signal }))
      } catch (err) {
        threwAbort = err instanceof DOMException && err.name === "AbortError"
      }
      expect(threwAbort).toBe(true)
      expect(rpcLog.length).toBe(rpcCountBeforeAbort)

      // 5. Tight SSE routing: query/segment containing "/stream" routes to http.request, not http.sseOpen
      const queryStreamRes = await fetch("/api/projects?q=/stream")
      expect((await queryStreamRes.json()) as { proxied: boolean }).toMatchObject({
        proxied: true,
        path: "/api/projects?q=/stream"
      })
      const segStreamRes = await fetch("/api/sessions/stream-123/metadata")
      expect((await segStreamRes.json()) as { proxied: boolean }).toMatchObject({
        proxied: true,
        path: "/api/sessions/stream-123/metadata"
      })
      expect(rpcLog.some((c) => c.method === "http.sseOpen")).toBe(false)

      // 6. Blob body serialized cleanly via text() (NEVER "[object Blob]")
      const blobRes = await fetch("/api/projects", {
        method: "POST",
        body: new Blob([JSON.stringify({ hello: "blob" })], { type: "application/json" })
      })
      const blobJson = (await blobRes.json()) as { body: string }
      expect(blobJson.body).toBe(JSON.stringify({ hello: "blob" }))

      // 7. WHATWG status clamping (101/999 -> 502) and invalid base64 -> 502 JSON
      expect((await fetch("/api/status-101")).status).toBe(502)
      expect((await fetch("/api/status-999")).status).toBe(502)
      const badB64Res = await fetch("/api/bad-base64")
      expect(badB64Res.status).toBe(502)
      expect(await badB64Res.json()).toMatchObject({ code: "invalid_proxy_response" })

      // 8. SSE status 204 (null body + sseClose), 999/101 -> 502, and ZERO leaked abort listeners
      const sharedAc = new AbortController()
      let activeAbortListeners = 0
      const origAdd = sharedAc.signal.addEventListener.bind(sharedAc.signal)
      const origRemove = sharedAc.signal.removeEventListener.bind(sharedAc.signal)
      sharedAc.signal.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
        if (type === "abort") activeAbortListeners += 1
        return origAdd(type, listener, opts)
      }) as typeof sharedAc.signal.addEventListener
      sharedAc.signal.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
        if (type === "abort") activeAbortListeners -= 1
        return origRemove(type, listener, opts)
      }) as typeof sharedAc.signal.removeEventListener

      const sseOk = await fetch("/api/sessions/c1/stream?after=2", { signal: sharedAc.signal })
      expect(sseOk.status).toBe(200)
      expect(await sseOk.text()).toContain("data: ok")
      expect(activeAbortListeners).toBe(0)

      const sse204 = await fetch("/api/sse-204/stream", { signal: sharedAc.signal })
      expect(sse204.status).toBe(204)
      expect(activeAbortListeners).toBe(0)

      const sse999 = await fetch("/api/sse-999/stream", { signal: sharedAc.signal })
      expect(sse999.status).toBe(502)
      expect(activeAbortListeners).toBe(0)

      const sse101 = await fetch("/api/sse-101/stream", { signal: sharedAc.signal })
      expect(sse101.status).toBe(502)
      expect(activeAbortListeners).toBe(0)

      const sseErr = await fetch("/api/sse-err/stream", { signal: sharedAc.signal })
      await expect(sseErr.text()).rejects.toThrow("boom")
      expect(activeAbortListeners).toBe(0)
      expect(rpcLog.some((c) => c.method === "http.sseClose")).toBe(true)
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: origLocation
      })
    }
  })

  it.effect("R2 regression: openDesktopExternalUrl, StartProjectMcpOAuthCommand & installDesktopExternalLinkGuard block dangerous/spoofed schemes while preserving blob: & #", () =>
    Effect.gen(function*() {
      const openedExternal: Array<string> = []
      const githubConnectPaths: Array<string> = []
      const origWindowOpen = window.open
      const windowOpenCalls: Array<string> = []
      window.open = ((url?: string | URL) => {
        windowOpenCalls.push(String(url ?? ""))
        return null
      }) as typeof window.open

      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.2.0" },
        invoke: async (method, params) => {
          const rec = (params ?? {}) as Record<string, unknown>
          if (method === "shell.openExternal") {
            openedExternal.push(String(rec["url"] ?? ""))
            return { ok: true }
          }
          if (method === "account.connectGitHub") {
            githubConnectPaths.push(String(rec["path"] ?? ""))
            return { ok: true }
          }
          return {}
        },
        subscribe: () => () => {}
      })

      try {
        // 1. openDesktopExternalUrl rejects malformed/CRLF/dangerous schemes
        for (const bad of [
          "",
          "https://",
          "http://evil.com\r\nX-Injected: 1",
          "javascript:alert(1)",
          "file:///etc/passwd",
          "data:text/html,<script>alert(1)</script>",
          "vbscript:msgbox(1)",
          "//evil.com"
        ]) {
          yield* Effect.promise(() => openDesktopExternalUrl(bad))
        }
        expect(openedExternal).toEqual([])
        expect(windowOpenCalls).toEqual([])

        yield* Effect.promise(() => openDesktopExternalUrl("https://openagents.com/docs?ref=desktop"))
        expect(openedExternal).toEqual(["https://openagents.com/docs?ref=desktop"])

        // 2. StartProjectMcpOAuthCommand rejects localhost.evil.com, 127.0.0.1.evil.com, userinfo@evil.com, CRLF
        let oauthUrlToReturn = ""
        globalThis.fetch = (async () =>
          new Response(JSON.stringify({ authorizeUrl: oauthUrlToReturn }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })) as typeof fetch

        const withFramework = <A, E>(layer: Layer.Layer<A, E>) =>
          Layer.mergeAll(
            TestHost.layer(),
            Query.layer(),
            Layer.succeed(Renderer.Refs, { lookup: () => Effect.succeed(Option.none()) }),
            Layer.succeed(Html.Host, {
              focus: () => {},
              blur: () => {},
              scrollIntoView: () => {},
              measure: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 }),
              select: () => {},
              requestSubmit: () => false,
              showPicker: () => false
            }),
            layer
          )

        const oauthLayer = withFramework(
          makeDesktopClientLayers({
            convex: ConvexBrowserClient.layerDisabled,
            cache: LocalCache.layerMemory
          })
        )

        const blockedOAuthUrls = [
          "http://localhost.evil.com/oauth",
          "http://127.0.0.1.evil.com/oauth",
          "http://localhost@evil.com/oauth",
          "https://user:pass@oauth.example.com/authorize",
          "https://oauth.example.com/authorize\r\nX: 1",
          "javascript:alert(1)"
        ]
        const allowedOAuthUrls = [
          "https://oauth.linear.app/authorize?state=ok",
          "http://localhost:8787/oauth",
          "http://127.0.0.1:8787/oauth",
          "http://[::1]:8787/oauth"
        ]

        yield* Effect.gen(function*() {
          const startOAuth = yield* StartProjectMcpOAuthCommand
          openedExternal.length = 0
          for (const bad of blockedOAuthUrls) {
            oauthUrlToReturn = bad
            const ack = yield* startOAuth({ projectId: "prj_1", connectorId: "conn_1" })
            expect(ack._tag).toBe("Ok")
          }
          expect(openedExternal).toEqual([])

          for (const good of allowedOAuthUrls) {
            oauthUrlToReturn = good
            const ack = yield* startOAuth({ projectId: "prj_1", connectorId: "conn_1" })
            expect(ack._tag).toBe("Ok")
          }
          expect(openedExternal).toEqual(allowedOAuthUrls)
        }).pipe(Effect.provide(oauthLayer))

        // 3. installDesktopExternalLinkGuard blocks dangerous & protocol-relative links, allows # and blob:, tightens GitHub connect
        const uninstallGuard = installDesktopExternalLinkGuard()
        try {
          const clickHref = (href: string): boolean => {
            const a = document.createElement("a")
            a.setAttribute("href", href)
            document.body.appendChild(a)
            try {
              const ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
              a.dispatchEvent(ev)
              return ev.defaultPrevented
            } finally {
              a.remove()
            }
          }

          openedExternal.length = 0
          for (const dangerous of [
            "javascript:alert(1)",
            "  javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<script>alert(1)</script>",
            "vbscript:msgbox(1)",
            "//evil.com",
            "  //evil.com/path"
          ]) {
            expect(clickHref(dangerous)).toBe(true)
          }
          expect(openedExternal).toEqual([])

          // Preserve hash navigation and blob: artifact downloads
          expect(clickHref("#/projects")).toBe(false)
          expect(clickHref("blob:openagents://app/1234-artifact")).toBe(false)

          // Strict /api/auth/github/connect matching
          expect(clickHref("/api/auth/github/connect")).toBe(true)
          expect(clickHref("/api/auth/github/connect?return_to=%2Fsettings")).toBe(true)
          expect(clickHref("/api/auth/github/connect-evil")).toBe(false)
          expect(githubConnectPaths).toEqual([
            "/api/auth/github/connect",
            "/api/auth/github/connect?return_to=%2Fsettings"
          ])
        } finally {
          uninstallGuard()
        }
      } finally {
        window.open = origWindowOpen
      }
    })
  )

  it.effect("R2 regression: initial Desktop #/chat/<uuid> promotes live to Convex on Cloud StartTurn, and deep-linked cloud UUIDs route Workspace queries & commands to Cloud BEFORE SessionStream without poisoning registry", () =>
    Effect.gen(function*() {
      // --- Part A: Initial Desktop UUID SessionStream transitions live to Convex when StartTurn targets Cloud Sandbox ---
      const initialUuid = "550e8400-e29b-41d4-a716-446655440000"
      let cloudTurnPosted = false
      let convexSnapshotSubscribed = false

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === `/api/sessions/${initialUuid}/turn`) {
          cloudTurnPosted = true
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }) as typeof fetch

      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.2.0" },
        invoke: async (method, params) => {
          const rec = (params ?? {}) as Record<string, unknown>
          if (method === "sessions.get") {
            return { sessionId: String(rec["sessionId"] ?? ""), title: "", running: false, rawChatJson: null }
          }
          return {}
        },
        subscribe: () => () => {}
      })

      const promotedWs = {
        url: "https://convex.openagents.com",
        setAuth: () => Effect.void,
        query: (
          ref: { readonly convexFunctionName: string },
          args?: Record<string, unknown>
        ) => {
          if (
            ref.convexFunctionName === "snapshots:getSessionSnapshot" &&
            args?.["conversationId"] === initialUuid
          ) {
            return Effect.succeed({
              conversation: null,
              events: [],
              streamDeltas: [],
              latestTurn: null
            })
          }
          return Effect.succeed(null)
        },
        mutation: () => Effect.die("unused"),
        action: () => Effect.die("unused"),
        reactiveQuery: (
          ref: { readonly convexFunctionName: string },
          args?: Record<string, unknown>
        ) => {
          if (
            ref.convexFunctionName === "snapshots:getSessionSnapshot" &&
            args?.["conversationId"] === initialUuid
          ) {
            convexSnapshotSubscribed = true
            return Stream.succeed({
              conversation: {
                externalId: initialUuid,
                accountId: "acct_promote",
                title: "Promoted Cloud Turn",
                workspace: "/workspace/openagents.com",
                sourceDevice: "desktop",
                lastEventSeq: 1,
                createdMs: 1000,
                updatedMs: 2000
              },
              events: [
                {
                  conversationId: initialUuid,
                  turnId: "trn_promote_1",
                  sequence: 1,
                  kind: "user_message",
                  text: "Run in cloud sandbox",
                  toolId: "",
                  toolName: "",
                  toolArgs: "",
                  diff: "",
                  failed: false,
                  approvalStatus: "",
                  compute: "sandbox",
                  model: "google/gemini-4-neon",
                  costMsat: 0,
                  sourceDevice: "desktop",
                  workspace: "/workspace/openagents.com",
                  usage: null,
                  stopReason: "",
                  createdMs: 1500
                }
              ],
              streamDeltas: [],
              latestTurn: null
            })
          }
          return Stream.empty
        },
        reactiveQueryResult: () => Stream.empty
      } as unknown as WebSocketClient.WebSocketClient

      const withFramework = <A, E>(layer: Layer.Layer<A, E>) =>
        Layer.mergeAll(
          TestHost.layer(),
          Query.layer(),
          Layer.succeed(Renderer.Refs, { lookup: () => Effect.succeed(Option.none()) }),
          Layer.succeed(Html.Host, {
            focus: () => {},
            blur: () => {},
            scrollIntoView: () => {},
            measure: () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0 }),
            select: () => {},
            requestSubmit: () => false,
            showPicker: () => false
          }),
          layer
        )

      const promoteLayer = withFramework(
        makeDesktopClientLayers({
          convex: ConvexBrowserClient.layer({
            convexUrl: "https://convex.openagents.com",
            fetchSyncTokenOverride: async () => ({
              kind: "token",
              token: {
                token: "jwt_promote",
                expiresAtMs: Date.now() + 600_000,
                issuer: "https://openagents.com",
                audience: "openagents-sync",
                accountId: "acct_promote",
                sid: "sid_promote",
                convexUrl: "https://convex.openagents.com"
              }
            }),
            buildWebSocketClient: () => Effect.succeed(promotedWs)
          }),
          cache: LocalCache.layerMemory
        })
      )

      yield* Effect.gen(function*() {
        const sessionStream = yield* SessionStream
        const startTurn = yield* StartTurnCommand
        const registry = yield* DesktopSessionOriginRegistry

        const firstEmitted = yield* Deferred.make<void>()
        const seenTitles: Array<string> = []
        const fiber = yield* Stream.take(sessionStream({ sessionId: initialUuid }), 2).pipe(
          Stream.tap((snap) =>
            Effect.gen(function*() {
              seenTitles.push(snap.title)
              yield* Deferred.succeed(firstEmitted, undefined).pipe(Effect.ignore)
            })
          ),
          Stream.runDrain,
          Effect.forkChild
        )

        yield* Deferred.await(firstEmitted)
        expect(seenTitles).toEqual([""])
        expect(registry.get(initialUuid)).toBeUndefined()

        const ack = yield* startTurn({
          sessionId: initialUuid,
          task: "Run in cloud sandbox",
          model: "google/gemini-4-neon",
          effort: "high",
          gated: false,
          environmentId: "env_openagents_default"
        })
        expect(ack._tag).toBe("Ok")
        expect(cloudTurnPosted).toBe(true)
        expect(registry.get(initialUuid)).toBe("cloud")

        yield* Fiber.join(fiber)
        expect(convexSnapshotSubscribed).toBe(true)
        expect(seenTitles).toContain("Promoted Cloud Turn")
      }).pipe(Effect.provide(promoteLayer))

      // --- Part B: Deep-linked ambiguous cloud UUID routes Workspace{Tree,File,Diff}Query + all session commands to Cloud BEFORE SessionStream runs ---
      const deepWorkspaceUuid = "770e8400-e29b-41d4-a716-446655440077"
      const deepCmdUuid = "880e8400-e29b-41d4-a716-446655440088"
      const rpcLog: Array<string> = []
      const fetchedUrls: Array<string> = []
      let convexSnapshotProbeCount = 0

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input)
        fetchedUrls.push(url)
        if (url.startsWith("/api/workspace/tree")) {
          return new Response(JSON.stringify({ cwd: "/sandbox/cloud", dir: "", entries: [] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        if (url.startsWith("/api/workspace/file")) {
          return new Response(
            JSON.stringify({
              cwd: "/sandbox/cloud",
              path: "README.md",
              content: "CLOUD SANDBOX FILE",
              size: 18,
              truncated: false,
              binary: false
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.startsWith("/api/workspace/diff")) {
          return new Response(
            JSON.stringify({
              cwd: "/sandbox/cloud",
              isGitRepo: true,
              branch: "main",
              summary: "",
              files: []
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }) as typeof fetch

      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.2.0" },
        invoke: async (method, params) => {
          rpcLog.push(method)
          const rec = (params ?? {}) as Record<string, unknown>
          if (method === "sessions.get") {
            return { sessionId: String(rec["sessionId"] ?? ""), title: "", running: false, rawChatJson: null }
          }
          if (method === "workspace.tree") {
            return { cwd: "/Users/me/local-mac", dir: "", entries: [] }
          }
          if (method === "workspace.file") {
            return { cwd: "/Users/me/local-mac", path: "README.md", content: "LOCAL MAC FILE", size: 14, truncated: false, binary: false }
          }
          if (method === "workspace.diff") {
            return { cwd: "/Users/me/local-mac", isGitRepo: true, branch: "main", summary: "", files: [] }
          }
          return {}
        },
        subscribe: () => () => {}
      })

      const deepWs = {
        url: "https://convex.openagents.com",
        setAuth: () => Effect.void,
        query: (
          ref: { readonly convexFunctionName: string },
          args?: Record<string, unknown>
        ) => {
          if (ref.convexFunctionName === "snapshots:getSessionSnapshot") {
            convexSnapshotProbeCount += 1
            const cid = String(args?.["conversationId"] ?? "")
            return Effect.succeed({
              conversation: {
                externalId: cid,
                accountId: "acct_deep",
                title: "Deep-linked Cloud Thread",
                workspace: "/workspace/openagents.com",
                sourceDevice: "web",
                lastEventSeq: 0,
                createdMs: 1000,
                updatedMs: 2000
              },
              events: [],
              streamDeltas: [],
              latestTurn: null
            })
          }
          return Effect.succeed(null)
        },
        mutation: () => Effect.die("unused"),
        action: () => Effect.die("unused"),
        reactiveQuery: (
          ref: { readonly convexFunctionName: string },
          args?: Record<string, unknown>
        ) => {
          if (ref.convexFunctionName === "snapshots:getSessionSnapshot") {
            const cid = String(args?.["conversationId"] ?? "")
            return Stream.succeed({
              conversation: {
                externalId: cid,
                accountId: "acct_deep",
                title: "Deep-linked Cloud Thread",
                workspace: "/workspace/openagents.com",
                sourceDevice: "web",
                lastEventSeq: 0,
                createdMs: 1000,
                updatedMs: 2000
              },
              events: [],
              streamDeltas: [],
              latestTurn: null
            })
          }
          return Stream.empty
        },
        reactiveQueryResult: () => Stream.empty
      } as unknown as WebSocketClient.WebSocketClient

      const deepLayer = withFramework(
        makeDesktopClientLayers({
          convex: ConvexBrowserClient.layer({
            convexUrl: "https://convex.openagents.com",
            fetchSyncTokenOverride: async () => ({
              kind: "token",
              token: {
                token: "jwt_deep",
                expiresAtMs: Date.now() + 600_000,
                issuer: "https://openagents.com",
                audience: "openagents-sync",
                accountId: "acct_deep",
                sid: "sid_deep",
                convexUrl: "https://convex.openagents.com"
              }
            }),
            buildWebSocketClient: () => Effect.succeed(deepWs)
          }),
          cache: LocalCache.layerMemory
        })
      )

      yield* Effect.gen(function*() {
        const wsTree = yield* WorkspaceTreeQuery
        const wsFile = yield* WorkspaceFileQuery
        const wsDiff = yield* WorkspaceDiffQuery
        const startTurn = yield* StartTurnCommand
        const steer = yield* SteerCommand
        const stop = yield* StopCommand
        const approve = yield* ApproveCommand
        const updateMeta = yield* UpdateConversationMetaCommand
        const sessionStream = yield* SessionStream
        const registry = yield* DesktopSessionOriginRegistry

        // Concurrent Workspace queries BEFORE SessionStream runs share ONE probe and route to Cloud!
        const [tree, file, diff] = yield* Effect.all(
          [
            wsTree({ sessionId: deepWorkspaceUuid, dir: "", refresh: 1 }),
            wsFile({ sessionId: deepWorkspaceUuid, path: "README.md", refresh: 1 }),
            wsDiff({ sessionId: deepWorkspaceUuid, refresh: 1 })
          ],
          { concurrency: "unbounded" }
        )

        expect(tree.cwd).toBe("/sandbox/cloud")
        expect(file.content).toBe("CLOUD SANDBOX FILE")
        expect(diff.cwd).toBe("/sandbox/cloud")
        expect(convexSnapshotProbeCount).toBe(1)
        expect(rpcLog.filter((m) => m.startsWith("workspace."))).toEqual([])
        expect(registry.get(deepWorkspaceUuid)).toBe("cloud")

        // Commands on another deep-linked cloud UUID BEFORE SessionStream NEVER route locally or poison registry!
        yield* startTurn({
          sessionId: deepCmdUuid,
          task: "Continue cloud thread",
          model: "google/gemini-4-neon",
          effort: "high",
          gated: false,
          environmentId: "local_mac"
        })
        yield* steer({ sessionId: deepCmdUuid, steer: "Keep going", turn: 1 })
        yield* stop({ sessionId: deepCmdUuid })
        yield* approve({ sessionId: deepCmdUuid, ticket: 7, answer: true })
        yield* updateMeta({ id: deepCmdUuid, title: "Renamed Cloud Thread" })

        expect(registry.get(deepCmdUuid)).toBe("cloud")
        expect(rpcLog.filter((m) => m.startsWith("runs.") || m === "sessions.updateMeta")).toEqual([])
        expect(fetchedUrls).toContain(`/api/sessions/${deepCmdUuid}/turn`)
        expect(fetchedUrls).toContain(`/api/sessions/${deepCmdUuid}/steer`)
        expect(fetchedUrls).toContain(`/api/sessions/${deepCmdUuid}/stop`)
        expect(fetchedUrls).toContain(`/api/sessions/${deepCmdUuid}/approve`)
        expect(fetchedUrls).toContain(`/api/v1/conversations/${deepCmdUuid}/meta`)

        const snap = yield* Stream.runHead(sessionStream({ sessionId: deepCmdUuid }))
        expect(Option.isSome(snap) && snap.value.title).toBe("Deep-linked Cloud Thread")
      }).pipe(Effect.provide(deepLayer))
    })
  )

  it.effect("R2 regression: real server /api/auth/me HTTP 200 { authenticated: false, signedIn: false } maps to cloudStatus='sign_in_required' (preserving 200 {} compatibility) & ConversationsStreamQuery filters archived local chats", () =>
    Effect.gen(function*() {
      let authMePayload: Record<string, unknown> = {
        authenticated: false,
        signedIn: false,
        isAdmin: false,
        mode: "required",
        workosEnabled: true,
        principal: null,
        github: { connected: false, needsReauth: false, login: null, scopes: [] }
      }

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url === "/api/auth/me") {
          return new Response(JSON.stringify(authMePayload), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response("{}", { status: 404 })
      }) as typeof fetch

      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.2.0" },
        invoke: async (method) => {
          if (method === "account.getStatus") {
            return { signedIn: true, email: "dev@openagents.com", label: "Dev" }
          }
          if (method === "sessions.list") {
            return {
              conversations: [
                {
                  id: "local-active",
                  account: "desktop",
                  revision: 1,
                  title: "Active Local Chat",
                  sourceDevice: "desktop",
                  workspace: "/tmp",
                  pinned: false,
                  archived: false,
                  lastEventId: 1,
                  createdAtMs: 1000,
                  updatedAtMs: 2000
                },
                {
                  id: "local-archived",
                  account: "desktop",
                  revision: 1,
                  title: "Archived Local Chat",
                  sourceDevice: "desktop",
                  workspace: "/tmp",
                  pinned: false,
                  archived: true,
                  lastEventId: 1,
                  createdAtMs: 1000,
                  updatedAtMs: 1500
                }
              ]
            }
          }
          return {}
        },
        subscribe: () => () => {}
      })

      const layer = Layer.mergeAll(
        Query.layer(),
        makeDesktopClientLayers({
          convex: ConvexBrowserClient.layerDisabled,
          cache: LocalCache.layerMemory
        })
      )

      yield* Effect.gen(function*() {
        const authQuery = yield* AuthStatusQuery
        const convStream = yield* ConversationsStreamQuery

        // 1. Production HTTP 200 { authenticated: false, signedIn: false, mode: "required" } -> sign_in_required
        const unauthStatus = yield* authQuery({ refresh: 1 })
        expect(unauthStatus.signedIn).toBe(true)
        expect(unauthStatus.cloudStatus).toBe("sign_in_required")

        // 2. Minimal mock HTTP 200 {} preserves cloudStatus: "connected"
        authMePayload = {}
        const minimalStatus = yield* authQuery({ refresh: 2 })
        expect(minimalStatus.signedIn).toBe(true)
        expect(minimalStatus.cloudStatus).toBe("connected")

        // 3. ConversationsStreamQuery filters local conversations by archived flag
        const archivedHead = yield* Stream.runHead(convStream({ archived: true }))
        expect(Option.isSome(archivedHead)).toBe(true)
        if (Option.isSome(archivedHead)) {
          expect(archivedHead.value.conversations.map((c) => c.id)).toEqual(["local-archived"])
        }
        const activeHead = yield* Stream.runHead(convStream({ archived: false }))
        expect(Option.isSome(activeHead)).toBe(true)
        if (Option.isSome(activeHead)) {
          expect(activeHead.value.conversations.map((c) => c.id)).toEqual(["local-active"])
        }
      }).pipe(Effect.provide(layer))
    })
  )

  it.effect("R2 regression: ConvexClientLayer getClient() epoch race, expired sync-token rejection/refresh, transient buildWebSocketClient recovery, makeReactiveQueryBridge relogin, native account.changed & menu new-chat scope", () =>
    Effect.gen(function*() {
      // 1. getClient() <-> clearAuthCache() slow buildWebSocketClient epoch race
      const slowClientAGate = yield* Deferred.make<void>()
      let currentAccount = "acct_userA"
      let wsBuildCalls = 0
      const createdClients: Array<{
        readonly id: number
        closed: boolean
        authTokensSeen: Array<string | null>
      }> = []

      const raceConvexLayer = ConvexBrowserClient.layer({
        convexUrl: "https://convex.openagents.com",
        fetchSyncTokenOverride: async () => ({
          kind: "token",
          token: {
            token: `tok_${currentAccount}`,
            expiresAtMs: Date.now() + 600_000,
            issuer: "https://openagents.com",
            audience: "openagents-sync",
            accountId: currentAccount,
            sid: `sid_${currentAccount}`,
            convexUrl: "https://convex.openagents.com"
          }
        }),
        buildWebSocketClient: (_url, scope) =>
          Effect.gen(function*() {
            wsBuildCalls += 1
            const id = wsBuildCalls
            const record = { id, closed: false, authTokensSeen: [] as Array<string | null> }
            createdClients.push(record)
            yield* Scope.addFinalizer(scope, Effect.sync(() => {
              record.closed = true
            }))
            if (id === 1) {
              yield* Deferred.await(slowClientAGate)
            }
            return {
              url: "https://convex.openagents.com",
              setAuth: (fetcher: (args: { forceRefreshToken: boolean }) => Effect.Effect<string | null>) =>
                fetcher({ forceRefreshToken: false }).pipe(
                  Effect.tap((tok) => Effect.sync(() => {
                    record.authTokensSeen.push(tok)
                  })),
                  Effect.asVoid
                ),
              query: () => Effect.succeed(null),
              mutation: () => Effect.die("unused"),
              action: () => Effect.die("unused"),
              reactiveQuery: () => Stream.empty,
              reactiveQueryResult: () => Stream.empty
            } as unknown as WebSocketClient.WebSocketClient
          })
      })

      yield* Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        const fiberA = yield* Effect.forkChild(convex.getClient())
        yield* Effect.yieldNow
        yield* Effect.yieldNow

        // Logout & switch to User B while User A's buildWebSocketClient is still in flight
        currentAccount = "acct_userB"
        yield* convex.clearAuthCache()

        const connB = yield* convex.getClient()
        expect(connB?.accountId).toBe("acct_userB")

        // Release User A's slow client -> must be discarded & closed, NEVER returned or cached!
        yield* Deferred.succeed(slowClientAGate, undefined)
        const connA = yield* Fiber.join(fiberA)
        expect(connA).toBeNull()
        expect(createdClients[0]?.closed).toBe(true)
        expect(createdClients[0]?.authTokensSeen).toEqual([])
        expect(createdClients[1]?.closed).toBe(false)
        expect(createdClients[1]?.authTokensSeen).toEqual(["tok_acct_userB"])

        const connBAfter = yield* convex.getClient()
        expect(connBAfter?.accountId).toBe("acct_userB")
        expect(connBAfter?.client).toBe(connB?.client)
      }).pipe(Effect.provide(raceConvexLayer))

      // 2. Expired account.getSyncToken retries once with forceRefresh: true and never caches/returns expired grants
      let syncTokenRpcParams: Array<Record<string, unknown>> = []
      let expiredMode: "refresh_succeeds" | "always_expired" = "refresh_succeeds"
      globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch

      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.2.0", convexUrl: "https://convex.openagents.com" },
        invoke: async (method, params) => {
          if (method === "account.getSyncToken") {
            const rec = (params ?? {}) as Record<string, unknown>
            syncTokenRpcParams.push(rec)
            if (expiredMode === "refresh_succeeds" && rec["forceRefresh"] === true) {
              return {
                token: "tok_refreshed_valid",
                expiresAtMs: Date.now() + 600_000,
                accountId: "acct_exp",
                sid: "sid_exp",
                convexUrl: "https://convex.openagents.com"
              }
            }
            return {
              token: "tok_expired_past",
              expiresAtMs: Date.now() - 60_000,
              accountId: "acct_exp",
              sid: "sid_exp",
              convexUrl: "https://convex.openagents.com"
            }
          }
          return {}
        },
        subscribe: () => () => {}
      })

      const retriedGrant = yield* Effect.promise(() => invokeDesktopSyncToken(false))
      expect(retriedGrant.kind).toBe("token")
      if (retriedGrant.kind === "token") {
        expect(retriedGrant.token.token).toBe("tok_refreshed_valid")
      }
      expect(syncTokenRpcParams).toEqual([{ forceRefresh: false }, { forceRefresh: true }])

      expiredMode = "always_expired"
      syncTokenRpcParams = []
      const alwaysExpiredRes = yield* Effect.promise(() => invokeDesktopSyncToken(false))
      expect(alwaysExpiredRes.kind).toBe("fallback")
      expect(syncTokenRpcParams).toEqual([{ forceRefresh: false }, { forceRefresh: true }])

      const expiredConvexTok = yield* Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        return yield* convex.fetchSyncToken()
      }).pipe(Effect.provide(ConvexBrowserClient.layerDesktop))
      expect(expiredConvexTok).toBeNull()

      // 3. Transient buildWebSocketClient failure recovers cleanly on next getClient() without clearAuthCache()
      let buildAttempt = 0
      const recoveryLayer = ConvexBrowserClient.layer({
        convexUrl: "https://convex.openagents.com",
        fetchSyncTokenOverride: async () => ({
          kind: "token",
          token: {
            token: "tok_recover",
            expiresAtMs: Date.now() + 600_000,
            issuer: "https://openagents.com",
            audience: "openagents-sync",
            accountId: "acct_recover",
            sid: "sid_recover",
            convexUrl: "https://convex.openagents.com"
          }
        }),
        buildWebSocketClient: () => {
          buildAttempt += 1
          if (buildAttempt === 1) {
            return Effect.fail(new Error("offline startup")) as unknown as Effect.Effect<WebSocketClient.WebSocketClient>
          }
          return Effect.succeed({
            url: "https://convex.openagents.com",
            setAuth: () => Effect.void,
            query: () => Effect.succeed(null),
            mutation: () => Effect.die("unused"),
            action: () => Effect.die("unused"),
            reactiveQuery: () => Stream.empty,
            reactiveQueryResult: () => Stream.empty
          } as unknown as WebSocketClient.WebSocketClient)
        }
      })

      yield* Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        const first = yield* convex.getClient()
        expect(first).toBeNull()
        const second = yield* convex.getClient()
        expect(second).not.toBeNull()
        expect(second?.accountId).toBe("acct_recover")
      }).pipe(Effect.provide(recoveryLayer))

      // 4. makeReactiveQueryBridge (TeamsQuery & DesktopHostsQuery): logout -> same-account re-login serves fresh v2 data
      let reloginPhase: "v1" | "out" | "v2" = "v1"
      const makeVersionedWs = (version: "v1" | "v2"): WebSocketClient.WebSocketClient =>
        ({
          url: "https://convex.openagents.com",
          setAuth: () => Effect.void,
          query: (ref: { readonly convexFunctionName: string }) => {
            if (ref.convexFunctionName === "desktop:listAudit") return Effect.succeed([])
            return Effect.succeed(null)
          },
          mutation: () => Effect.die("unused"),
          action: () => Effect.die("unused"),
          reactiveQuery: (ref: { readonly convexFunctionName: string }) => {
            if (ref.convexFunctionName === "teams:list") {
              return Stream.succeed({
                teams: [
                  {
                    ...sampleTeam,
                    id: `team_${version}`,
                    name: `Team ${version}`,
                    slug: `team-${version}`
                  }
                ],
                pendingInvitations: []
              })
            }
            if (ref.convexFunctionName === "desktop:listHosts") {
              return Stream.succeed([
                {
                  host: {
                    hostId: `host_${version}`,
                    accountId: "acct_same_user",
                    label: `Host ${version}`,
                    hostname: `mac-${version}.local`,
                    platform: "darwin",
                    arch: "arm64",
                    generation: 1,
                    epoch: 1,
                    workspaceRoots: ["/Users/dev/work"],
                    capabilities: ["terminal"],
                    lastSeenMs: 2000,
                    updatedMs: 2000
                  },
                  online: true,
                  activeGrants: []
                }
              ])
            }
            return Stream.empty
          },
          reactiveQueryResult: () => Stream.empty
        }) as unknown as WebSocketClient.WebSocketClient

      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.2.0" },
        invoke: async (method) => {
          if (method === "account.getStatus") {
            return { signedIn: reloginPhase !== "out" }
          }
          return {}
        },
        subscribe: () => () => {}
      })

      const reloginLayer = makeDesktopClientLayers({
        convex: ConvexBrowserClient.layer({
          convexUrl: "https://convex.openagents.com",
          fetchSyncTokenOverride: async () =>
            reloginPhase === "out"
              ? { kind: "signed_out" }
              : {
                kind: "token",
                token: {
                  token: `tok_${reloginPhase}`,
                  expiresAtMs: Date.now() + 600_000,
                  issuer: "https://openagents.com",
                  audience: "openagents-sync",
                  accountId: "acct_same_user",
                  sid: `sid_${reloginPhase}`,
                  convexUrl: "https://convex.openagents.com"
                }
              },
          buildWebSocketClient: () =>
            Effect.succeed(makeVersionedWs(reloginPhase === "v2" ? "v2" : "v1"))
        }),
        cache: LocalCache.layerMemory
      })

      yield* Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        const teamsQ = yield* TeamsQuery
        const hostsQ = yield* DesktopHostsQuery

        const teamsV1 = yield* teamsQ({ refresh: 1 })
        const hostsV1 = yield* hostsQ({ refresh: 1 })
        expect(teamsV1.teams[0]?.name).toBe("Team v1")
        expect(hostsV1.hosts[0]?.label).toBe("Host v1")

        // Logout
        reloginPhase = "out"
        yield* convex.clearAuthCache()
        const teamsOut = yield* Effect.exit(teamsQ({ refresh: 2 }))
        const hostsOut = yield* Effect.exit(hostsQ({ refresh: 2 }))
        expect(Exit.isFailure(teamsOut)).toBe(true)
        expect(Exit.isFailure(hostsOut)).toBe(true)

        // Same-account re-login -> MUST see v2 (NEVER stale v1!)
        reloginPhase = "v2"
        const teamsV2 = yield* teamsQ({ refresh: 3 })
        const hostsV2 = yield* hostsQ({ refresh: 3 })
        expect(teamsV2.teams[0]?.name).toBe("Team v2")
        expect(hostsV2.hosts[0]?.label).toBe("Host v2")
      }).pipe(Effect.provide(Layer.mergeAll(Query.layer(), reloginLayer)))

      // 5. Native account.changed clears Convex cache & session registry via ResetCloudSyncCommand + menu new-chat forwards team/project scope
      const bridgeListeners = new Set<(ev: DesktopBridgeEvent) => void>()
      let activeUser = "acct_userA"
      let tokenFetchCalls = 0
      const createdConversationPayloads: Array<Record<string, unknown>> = []

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url === "/api/auth/me") {
          return new Response(
            JSON.stringify({
              authenticated: true,
              signedIn: true,
              principal: { email: `${activeUser}@openagents.com`, label: activeUser }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url === "/api/v1/conversations" && (init?.method ?? "GET").toUpperCase() === "POST") {
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
          createdConversationPayloads.push(body)
          return new Response(
            JSON.stringify({ conversation: { id: "conv_menu_scoped", title: "Scoped Chat" } }),
            { status: 201, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }) as typeof fetch

      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.2.0" },
        invoke: async (method) => {
          if (method === "account.getStatus") {
            return { signedIn: true, email: `${activeUser}@openagents.com`, label: activeUser }
          }
          if (method === "app.getState") return sampleHostState
          if (method === "sessions.list") return { conversations: [] }
          if (method === "sessions.get") {
            return { sessionId: "local-1", title: "Local", running: false, rawChatJson: null }
          }
          if (method === "usage.getSummary") return {}
          if (method === "sessions.introspectList") return { sessions: [] }
          if (method === "providers.listAccounts") return { accounts: [] }
          return {}
        },
        subscribe: (fn) => {
          bridgeListeners.add(fn)
          return () => bridgeListeners.delete(fn)
        }
      })

      const sharedRegistry = makeDesktopSessionOriginRegistry()
      sharedRegistry.markCloud("uuid-from-user-a")

      const appAccountChangedLayer = Layer.mergeAll(
        Router.memory({ routes: AppRoute, url: "/projects" }),
        TestHost.layer(),
        makeDesktopClientLayers({
          convex: ConvexBrowserClient.layer({
            convexUrl: "https://convex.openagents.com",
            fetchSyncTokenOverride: async () => {
              tokenFetchCalls += 1
              return {
                kind: "token",
                token: {
                  token: `tok_${activeUser}_${tokenFetchCalls}`,
                  expiresAtMs: Date.now() + 600_000,
                  issuer: "https://openagents.com",
                  audience: "openagents-sync",
                  accountId: activeUser,
                  sid: `sid_${activeUser}`,
                  convexUrl: "https://convex.openagents.com"
                }
              }
            },
            buildWebSocketClient: () =>
              Effect.succeed({
                url: "https://convex.openagents.com",
                setAuth: () => Effect.void,
                query: (ref: { readonly convexFunctionName: string }) => {
                  if (ref.convexFunctionName === "desktop:listAudit") return Effect.succeed([])
                  return Effect.succeed([])
                },
                mutation: () => Effect.die("unused"),
                action: () => Effect.die("unused"),
                reactiveQuery: (ref: { readonly convexFunctionName: string }) => {
                  if (ref.convexFunctionName === "teams:list") {
                    return Stream.succeed({
                      teams: [
                        {
                          ...sampleTeam,
                          id: "team_scope_1",
                          name: "Scoped Team",
                          slug: "scoped-team"
                        }
                      ],
                      pendingInvitations: []
                    })
                  }
                  if (ref.convexFunctionName === "projects:list") {
                    return Stream.succeed([
                      {
                        projectId: "prj_scope_1",
                        accountId: activeUser,
                        teamId: "team_scope_1",
                        name: "Scoped Project",
                        slug: "scoped-project",
                        icon: "folder",
                        description: "Scoped project",
                        goal: "Test menu new-chat scope",
                        githubRepo: "OpenAgentsInc/openagents.com",
                        repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
                        instructions: "",
                        coordinatorConversationId: "coord_prj_scope_1",
                        defaultEnvironmentId: "env_cloud_1",
                        memoryDoc: "",
                        createdMs: 1000,
                        updatedMs: 2000
                      }
                    ])
                  }
                  if (ref.convexFunctionName === "projectWorkspace:getWorkspace") {
                    return Stream.succeed({
                      project: {
                        projectId: "prj_scope_1",
                        accountId: activeUser,
                        teamId: "team_scope_1",
                        name: "Scoped Project",
                        slug: "scoped-project",
                        icon: "folder",
                        description: "Scoped project",
                        goal: "Test menu new-chat scope",
                        githubRepo: "OpenAgentsInc/openagents.com",
                        repos: [{ slug: "OpenAgentsInc/openagents.com", ref: "main" }],
                        instructions: "",
                        coordinatorConversationId: "coord_prj_scope_1",
                        defaultEnvironmentId: "env_cloud_1",
                        memoryDoc: "",
                        createdMs: 1000,
                        updatedMs: 2000
                      },
                      coordinatorConversationId: "coord_prj_scope_1",
                      threads: [],
                      prs: [],
                      libraryItems: [],
                      routines: [],
                      connectors: [],
                      activity: []
                    })
                  }
                  if (ref.convexFunctionName === "conversations:list") return Stream.succeed([])
                  if (ref.convexFunctionName === "snapshots:getSessionSnapshot") {
                    return Stream.succeed({
                      conversation: {
                        externalId: "conv_menu_scoped",
                        accountId: activeUser,
                        title: "Scoped Chat",
                        workspace: "/workspace/openagents.com",
                        sourceDevice: "desktop",
                        lastEventSeq: 0,
                        createdMs: 1000,
                        updatedMs: 2000
                      },
                      events: [],
                      streamDeltas: [],
                      latestTurn: null
                    })
                  }
                  if (ref.convexFunctionName === "environments:list") return Stream.succeed([])
                  if (ref.convexFunctionName === "desktop:listHosts") return Stream.succeed([])
                  if (ref.convexFunctionName === "accounts:getBalance") return Stream.succeed(null)
                  return Stream.empty
                },
                reactiveQueryResult: () => Stream.empty
              } as unknown as WebSocketClient.WebSocketClient)
          }),
          cache: LocalCache.layerMemory,
          sessionOrigin: Layer.succeed(DesktopSessionOriginRegistry, sharedRegistry)
        })
      )

      yield* Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        const resetCmd = yield* ResetCloudSyncCommand
        expect(typeof resetCmd).toBe("function")

        const play = yield* HtmlPlay.make(App, Router.props(AppRoute))
        yield* TestClock.adjust("80 millis")

        expect(yield* convex.getAccountId()).toBe("acct_userA")
        expect(sharedRegistry.get("uuid-from-user-a")).toBe("cloud")

        // Switch user and emit native account.changed
        activeUser = "acct_userB"
        for (const fn of bridgeListeners) {
          fn({ topic: "account.changed", seq: 1, payload: {} })
        }
        yield* TestHost.settle
        yield* TestClock.adjust("80 millis")
        yield* TestHost.settle

        expect(yield* convex.getAccountId()).toBe("acct_userB")
        expect(sharedRegistry.get("uuid-from-user-a")).toBeUndefined()
        expect(tokenFetchCalls).toBeGreaterThanOrEqual(2)

        // Open project to set activeProjectId, then fire native menu.action "new-chat"
        yield* play.click(Locator.testId("project-use-prj_scope_1"))
        yield* TestClock.adjust("80 millis")
        for (const fn of bridgeListeners) {
          fn({ topic: "menu.action", seq: 2, payload: { action: "new-chat" } })
        }
        yield* TestHost.settle
        yield* TestClock.adjust("80 millis")
        yield* TestHost.settle

        expect(createdConversationPayloads.length).toBeGreaterThanOrEqual(1)
        expect(createdConversationPayloads[0]).toMatchObject({
          projectId: "prj_scope_1"
        })
      }).pipe(Effect.provide(appAccountChangedLayer))
    })
  )

  it.effect("R2 regression: SettingsPage & ConnectedAccountsPanel suppress sign-in flash while authChecked=false, and classifyWorkspaceQueryFailure respects explicit HTTP 5xx status over body regex", () =>
    Effect.gen(function*() {
      // 1. classifyWorkspaceQueryFailure status priority
      const err500With401Body = classifyWorkspaceQueryFailure(
        Cause.fail({
          _tag: "WorkspaceQueryError",
          status: 500,
          message: "Upstream GitHub returned 401"
        })
      )
      expect(err500With401Body.kind).toBe("offline")

      const err503With403Body = classifyWorkspaceQueryFailure(
        Cause.fail({
          _tag: "WorkspaceQueryError",
          status: 503,
          message: "Backend reported 403 temporarily"
        })
      )
      expect(err503With403Body.kind).toBe("offline")

      const err401 = classifyWorkspaceQueryFailure(
        Cause.fail({
          _tag: "WorkspaceQueryError",
          status: 401,
          message: "Unauthorized"
        })
      )
      expect(err401.kind).toBe("unauthenticated")

      const errNoStatusUnauth = classifyWorkspaceQueryFailure(
        Cause.fail({
          _tag: "WorkspaceQueryError",
          message: "UnauthenticatedError: sign in required"
        })
      )
      expect(errNoStatusUnauth.kind).toBe("unauthenticated")

      // 2. SettingsPage (general & accounts) with authChecked=false shows NEITHER settings-signin-btn NOR connected-accounts-signin-alert
      const baseProps = {
        theme: "dark" as const,
        executionMode: "auto" as const,
        sessionId: "local-1",
        userLabel: "Local Workspace",
        userEmail: null,
        initials: "LW",
        signedIn: false,
        workosEnabled: true,
        githubConnected: false,
        githubNeedsReauth: false,
        balance: null,
        isDesktop: true
      }

      const settingsTestLayer = Layer.mergeAll(
        TestHost.layer(),
        SessionCommandsNoop,
        WorkspaceQueriesSsr,
        ProviderAccountsQuery.toLayer(() =>
          Stream.succeed({
            accounts: [makeManagedProviderAccount("acct_settings_test", 10_000)],
            checkedAtMs: Date.now()
          })
        )
      )

      yield* Effect.gen(function*() {
        const playGeneralUnchecked = yield* HtmlPlay.make(SettingsPage, {
          ...baseProps,
          section: "general",
          authChecked: false
        })
        yield* TestClock.adjust("30 millis")
        yield* playGeneralUnchecked.expect(Locator.testId("settings-signin-btn")).toBeAbsent()

        const playAccountsUnchecked = yield* HtmlPlay.make(SettingsPage, {
          ...baseProps,
          section: "accounts",
          authChecked: false
        })
        yield* TestClock.adjust("30 millis")
        yield* playAccountsUnchecked
          .expect(Locator.testId("connected-accounts-signin-alert"))
          .toBeAbsent()

        // Once authChecked=true and signedIn=false, BOTH appear cleanly!
        const playGeneralChecked = yield* HtmlPlay.make(SettingsPage, {
          ...baseProps,
          section: "general",
          authChecked: true
        })
        yield* TestClock.adjust("30 millis")
        yield* playGeneralChecked.expect(Locator.testId("settings-signin-btn")).toExist()

        const playAccountsChecked = yield* HtmlPlay.make(SettingsPage, {
          ...baseProps,
          section: "accounts",
          authChecked: true
        })
        yield* TestClock.adjust("30 millis")
        yield* playAccountsChecked
          .expect(Locator.testId("connected-accounts-signin-alert"))
          .toExist()
      }).pipe(Effect.provide(settingsTestLayer))
    })
  )
})
