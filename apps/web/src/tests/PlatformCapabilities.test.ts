import type { WebSocketClient } from "@confect/js"
import { Query, Renderer } from "effect/ui"
import { Html } from "effect/ui/html"
import { TestHost } from "effect/ui/testing"
import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option, Stream } from "effect"
import fs from "node:fs/promises"
import path from "node:path"
import { afterEach } from "vitest"
import { LogoutCommand } from "../client/commands/SessionCommands.ts"
import {
  AccountBalancesQuery,
  DesktopHostsQuery,
  ProjectMcpStateQuery,
  ProjectsQuery,
  ProjectWorkspaceQuery,
  TeamDetailsQuery,
  TeamsQuery
} from "../client/queries/WorkspaceQueries.ts"
import { ConvexBrowserClient } from "../client/services/ConvexClientLayer.ts"
import { setDesktopBridgeTestAdapter } from "../client/services/DesktopBridge.ts"
import { LocalCache } from "../client/services/LocalCache.ts"
import { setMobileBridgeTestAdapter } from "../client/services/MobileBridge.ts"
import {
  ALL_CLOUD_CAPABILITIES,
  detectPlatformCapabilities,
  makeDesktopCapabilities,
  makeMobileCapabilities,
  makeSsrCapabilities,
  makeWebCapabilities,
  mergeDesktopHostCapabilities,
  PlatformCapabilities,
  PlatformCapabilitiesQuery
} from "../client/services/PlatformCapabilities.ts"
import {
  makeDesktopClientLayers,
  makeMobileClientLayers,
  makeWebClientLayers
} from "../client/services/SharedCloudLayers.ts"
import type { DesktopHostState } from "@openagentsinc/shared/desktop-bridge.ts"

const origFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = origFetch
  setDesktopBridgeTestAdapter(null)
  setMobileBridgeTestAdapter(null)
})

const makeMockConvexWs = (): WebSocketClient.WebSocketClient =>
  ({
    url: "https://convex.openagents.com",
    setAuth: () => Effect.void,
    query: (ref: { readonly convexFunctionName: string }) => {
      if (ref.convexFunctionName === "desktop:listAudit") {
        return Effect.succeed([])
      }
      if (ref.convexFunctionName === "teams:get") {
        return Effect.succeed({
          team: {
            id: "team_shared_1",
            name: "Core Engineering",
            slug: "core-eng",
            description: "Shared cloud team",
            plan: "pro",
            status: "active",
            ownerAccountId: "acct_shared",
            role: "owner",
            memberCount: 2,
            projectCount: 1,
            defaultModel: null,
            allowGuestAccess: false,
            createdAtMs: 1000,
            updatedAtMs: 2000
          },
          members: [],
          invitations: [],
          currentUserRole: "owner"
        })
      }
      return Effect.succeed([])
    },
    mutation: () => Effect.die("unused"),
    action: () => Effect.die("unused"),
    reactiveQuery: (ref: { readonly convexFunctionName: string }) => {
      switch (ref.convexFunctionName) {
        case "desktop:listHosts":
          return Stream.succeed([
            {
              host: {
                hostId: "host_shared_1",
                accountId: "acct_shared",
                label: "Mac Studio",
                hostname: "studio.local",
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
        case "teams:list":
          return Stream.succeed({
            teams: [
              {
                id: "team_shared_1",
                name: "Core Engineering",
                slug: "core-eng",
                description: "Shared cloud team",
                plan: "pro",
                status: "active",
                ownerAccountId: "acct_shared",
                role: "owner",
                memberCount: 2,
                projectCount: 1,
                defaultModel: null,
                allowGuestAccess: false,
                createdAtMs: 1000,
                updatedAtMs: 2000
              }
            ],
            pendingInvitations: []
          })
        case "projects:list":
          return Stream.succeed([
            {
              projectId: "prj_shared_1",
              accountId: "acct_shared",
              name: "OpenAgents Control Plane",
              githubRepo: "OpenAgentsInc/openagents.com",
              instructions: "Use monochrome @effect/ui",
              createdMs: 1000,
              updatedMs: 2000
            }
          ])
        case "projectWorkspace:getWorkspace":
          return Stream.succeed({
            project: {
              projectId: "prj_shared_1",
              accountId: "acct_shared",
              name: "OpenAgents Control Plane",
              githubRepo: "OpenAgentsInc/openagents.com",
              instructions: "Use monochrome @effect/ui",
              createdMs: 1000,
              updatedMs: 2000
            },
            coordinatorConversationId: "coord_prj_shared_1",
            threads: [],
            pullRequests: [],
            libraryItems: [],
            routines: [],
            connectors: [],
            activity: [],
            totalTurns: 3
          })
        case "accounts:getBalance":
          return Stream.succeed({
            accountId: "acct_shared",
            paidMsat: 125_000,
            promoMicros: 7_500_000,
            promoNearestExpiryMs: null,
            updatedMs: 2000
          })
        default:
          return Stream.empty
      }
    },
    reactiveQueryResult: () => Stream.empty
  }) as unknown as WebSocketClient.WebSocketClient

describe("PlatformCapabilities & SharedCloudLayers multi-surface parity", () => {
  it("constructs accurate web, desktop, mobile, and ssr capability presets with all cloud flags enabled", () => {
    const web = makeWebCapabilities()
    expect(web.surface).toBe("web")
    expect(web.os).toBe("web")
    expect(web.local.localOaWorker).toBe(false)
    expect(web.local.nativeDesktopBridge).toBe(false)
    expect(web.local.nativeMobileBridge).toBe(false)
    expect(web.local.offlineLocalChat).toBe(false)
    expect(web.cloud).toEqual(ALL_CLOUD_CAPABILITIES)

    const ssr = makeSsrCapabilities()
    expect(ssr.surface).toBe("web")
    expect(ssr.appVersion).toBe("ssr")
    expect(ssr.cloud).toEqual(ALL_CLOUD_CAPABILITIES)

    const macDesktop = makeDesktopCapabilities({ os: "macos", appVersion: "1.2.3" })
    expect(macDesktop.surface).toBe("desktop")
    expect(macDesktop.os).toBe("macos")
    expect(macDesktop.appVersion).toBe("1.2.3")
    expect(macDesktop.local.localOaWorker).toBe(true)
    expect(macDesktop.local.localWorktrees).toBe(true)
    expect(macDesktop.local.localFilesystem).toBe(true)
    expect(macDesktop.local.psionic).toBe(true)
    expect(macDesktop.local.openInEditor).toBe(true)
    expect(macDesktop.local.ptyTerminal).toBe(true)
    expect(macDesktop.local.nativeDesktopBridge).toBe(true)
    expect(macDesktop.local.nativeWindowChrome).toBe(true)
    expect(macDesktop.local.offlineLocalChat).toBe(true)
    expect(macDesktop.local.nativeMobileBridge).toBe(false)
    expect(macDesktop.local.haptics).toBe(false)
    expect(macDesktop.local.nativeExternalLinks).toBe(true)
    expect(macDesktop.cloud).toEqual(ALL_CLOUD_CAPABILITIES)

    const linuxDesktop = makeDesktopCapabilities({ os: "linux", appVersion: "1.2.3" })
    expect(linuxDesktop.os).toBe("linux")
    expect(linuxDesktop.cloud).toEqual(ALL_CLOUD_CAPABILITIES)

    const winDesktop = makeDesktopCapabilities({ os: "windows", appVersion: "1.2.3" })
    expect(winDesktop.os).toBe("windows")
    expect(winDesktop.cloud).toEqual(ALL_CLOUD_CAPABILITIES)

    const ios = makeMobileCapabilities({ os: "ios", appVersion: "2.0.0" })
    expect(ios.surface).toBe("mobile")
    expect(ios.os).toBe("ios")
    expect(ios.local.nativeMobileBridge).toBe(true)
    expect(ios.local.haptics).toBe(true)
    expect(ios.local.nativeExternalLinks).toBe(true)
    expect(ios.local.localOaWorker).toBe(false)
    expect(ios.cloud).toEqual(ALL_CLOUD_CAPABILITIES)

    const android = makeMobileCapabilities({ os: "android", appVersion: "2.0.1" })
    expect(android.os).toBe("android")
    expect(android.cloud).toEqual(ALL_CLOUD_CAPABILITIES)
  })

  it("auto-detects active surface from DesktopBridge and MobileBridge adapters", () => {
    expect(detectPlatformCapabilities().surface).toBe("web")

    setMobileBridgeTestAdapter({
      initMeta: { os: "ios", appVersion: "1.4.0" },
      invoke: async () => ({}),
      subscribe: () => () => {}
    })
    const detectedMobile = detectPlatformCapabilities()
    expect(detectedMobile.surface).toBe("mobile")
    expect(detectedMobile.os).toBe("ios")
    expect(detectedMobile.local.haptics).toBe(true)
    setMobileBridgeTestAdapter(null)

    setDesktopBridgeTestAdapter({
      initMeta: { os: "linux", appVersion: "1.5.0" },
      invoke: async () => ({}),
      subscribe: () => () => {}
    })
    const detectedDesktop = detectPlatformCapabilities()
    expect(detectedDesktop.surface).toBe("desktop")
    expect(detectedDesktop.os).toBe("linux")
    expect(detectedDesktop.local.localOaWorker).toBe(true)
    expect(detectedDesktop.cloud.projectsV2).toBe(true)
    expect(detectedDesktop.cloud.teams).toBe(true)
    expect(detectedDesktop.cloud.environments).toBe(true)
  })

  it("mergeDesktopHostCapabilities refines local host capabilities while unconditionally keeping all cloud flags true", () => {
    const base = makeWebCapabilities()
    const hostState: DesktopHostState = {
      os: "windows",
      appVersion: "1.9.0",
      fullscreen: false,
      folder: "C:\\work\\openagents",
      folderLabel: "openagents",
      gitBranch: "main",
      gitDirty: false,
      worktreeEnabled: false,
      defaultModel: "google/gemini-4-neon",
      runningCount: 0,
      models: [],
      capabilities: {
        psionicLocalModels: false,
        localCodingAgents: true,
        localFilesystem: true,
        gitWorktreesAndDiff: false,
        nativeWindowChrome: false,
        nativeUpdater: true,
        cloudSync: false
      }
    }

    const merged = mergeDesktopHostCapabilities(base, hostState)
    expect(merged.surface).toBe("desktop")
    expect(merged.os).toBe("windows")
    expect(merged.appVersion).toBe("1.9.0")
    expect(merged.local.localOaWorker).toBe(true)
    expect(merged.local.localFilesystem).toBe(true)
    expect(merged.local.openInEditor).toBe(true)
    expect(merged.local.localWorktrees).toBe(false)
    expect(merged.local.psionic).toBe(false)
    expect(merged.local.nativeWindowChrome).toBe(false)
    expect(merged.local.offlineLocalChat).toBe(true)
    // Cloud capabilities are NEVER hidden on Desktop even if host reports cloudSync: false
    expect(merged.cloud.projectsV2).toBe(true)
    expect(merged.cloud.teams).toBe(true)
    expect(merged.cloud.environments).toBe(true)
    expect(merged.cloud.cloudSandboxes).toBe(true)
    expect(merged.cloud.remoteDesktopHosts).toBe(true)
    expect(merged.cloud.convexRealtimeSync).toBe(true)
    expect(merged.cloud.cloudControlPlane).toBe(true)
    expect(merged.cloud.providerAccounts).toBe(true)
  })

  it.effect("provides PlatformCapabilities Context.Service and PlatformCapabilitiesQuery across presets", () =>
    Effect.gen(function*() {
      const checkPreset = (
        layer: Layer.Layer<PlatformCapabilities | PlatformCapabilitiesQuery>,
        expectedSurface: "web" | "desktop" | "mobile"
      ) =>
        Effect.gen(function*() {
          const svc = yield* PlatformCapabilities
          const query = yield* PlatformCapabilitiesQuery
          const queried = yield* query({})
          assert.strictEqual(svc.surface, expectedSurface)
          assert.deepStrictEqual(queried, svc)
          assert.isTrue(queried.cloud.projectsV2)
          assert.isTrue(queried.cloud.teams)
          assert.isTrue(queried.cloud.environments)
        }).pipe(Effect.provide(Layer.mergeAll(Query.layer(), layer)))

      yield* checkPreset(
        PlatformCapabilitiesQuery.layerFromService.pipe(
          Layer.provideMerge(PlatformCapabilities.layerWeb)
        ),
        "web"
      )
      yield* checkPreset(
        PlatformCapabilitiesQuery.layerFromService.pipe(
          Layer.provideMerge(PlatformCapabilities.layerDesktop)
        ),
        "desktop"
      )
      yield* checkPreset(
        PlatformCapabilitiesQuery.layerFromService.pipe(
          Layer.provideMerge(PlatformCapabilities.layerMobile)
        ),
        "mobile"
      )
      yield* checkPreset(
        PlatformCapabilitiesQuery.layerFromService.pipe(
          Layer.provideMerge(PlatformCapabilities.layerSsr)
        ),
        "web"
      )
    })
  )

  it.effect("resolves identical cloud queries across Web, Mobile, and Desktop via SharedCloudLayers", () =>
    Effect.gen(function*() {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const rawUrl = input instanceof Request ? input.url : String(input)
        const url = rawUrl.startsWith("http")
          ? `${new URL(rawUrl).pathname}${new URL(rawUrl).search}`
          : rawUrl
        if (url === "/api/projects/prj_shared_1/mcp/connectors") {
          return new Response(
            JSON.stringify({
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
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.startsWith("/api/projects/prj_shared_1/mcp/tools")) {
          return new Response(
            JSON.stringify({
              tools: [
                {
                  connectorId: "mcp_1",
                  connectorName: "Linear",
                  qualifiedName: "mcp_1__list_issues",
                  name: "list_issues"
                }
              ],
              authRequired: [],
              errors: []
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url === "/api/auth/logout") {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        }
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
      }) as typeof fetch

      setDesktopBridgeTestAdapter({
        initMeta: { os: "macos", appVersion: "1.0.0" },
        invoke: async (method) => {
          if (method === "account.getStatus") {
            return { signedIn: true, email: "shared@openagents.com", label: "Shared" }
          }
          return {}
        },
        subscribe: () => () => {}
      })

      const makeMockConvex = () =>
        ConvexBrowserClient.layer({
          convexUrl: "https://convex.openagents.com",
          fetchSyncTokenOverride: async () => ({
            kind: "token",
            token: {
              token: "jwt_shared_rs256",
              expiresAtMs: Date.now() + 600_000,
              issuer: "https://openagents.com",
              audience: "openagents-sync",
              accountId: "acct_shared",
              sid: "sid_shared",
              convexUrl: "https://convex.openagents.com"
            }
          }),
          buildWebSocketClient: () => Effect.succeed(makeMockConvexWs())
        })

      const runSurfaceCheck = (
        surfaceLayer: ReturnType<typeof makeWebClientLayers> | ReturnType<typeof makeDesktopClientLayers>,
        expectedSurface: "web" | "mobile" | "desktop"
      ) =>
        Effect.gen(function*() {
          const caps = yield* PlatformCapabilities
          const capsQuery = yield* PlatformCapabilitiesQuery
          const projectsQuery = yield* ProjectsQuery
          const workspaceQuery = yield* ProjectWorkspaceQuery
          const teamsQuery = yield* TeamsQuery
          const teamDetailsQuery = yield* TeamDetailsQuery
          const hostsQuery = yield* DesktopHostsQuery
          const mcpQuery = yield* ProjectMcpStateQuery
          const balanceQuery = yield* AccountBalancesQuery

          const queriedCaps = yield* capsQuery({})
          assert.strictEqual(caps.surface, expectedSurface)
          assert.strictEqual(queriedCaps.surface, expectedSurface)

          const projects = yield* Stream.runCollect(Stream.take(projectsQuery({ refresh: 1 }), 1))
          const workspace = yield* Stream.runCollect(
            Stream.take(workspaceQuery({ projectId: "prj_shared_1", refresh: 1 }), 1)
          )
          const teams = yield* teamsQuery({ refresh: 1 })
          const teamDetails = yield* teamDetailsQuery({ teamId: "team_shared_1", refresh: 1 })
          const hosts = yield* hostsQuery({ refresh: 1 })
          const mcp = yield* mcpQuery({ projectId: "prj_shared_1", refresh: 1 })
          const balance = yield* Stream.runCollect(Stream.take(balanceQuery({ refresh: 1 }), 1))

          return {
            projectName: projects[0]?.projects[0]?.name,
            coordinatorId: workspace[0]?.workspace?.coordinatorConversationId,
            teamName: teams.teams[0]?.name,
            teamDetailName: teamDetails?.team.name,
            hostLabel: hosts.hosts[0]?.label,
            mcpTool: mcp.tools[0]?.name,
            paidMsat: balance[0]?.balance?.paidMsat
          }
        }).pipe(Effect.provide(Layer.mergeAll(Query.layer(), surfaceLayer)))

      const webResult = yield* runSurfaceCheck(
        makeWebClientLayers({ convex: makeMockConvex(), cache: LocalCache.layerMemory }),
        "web"
      )
      const mobileResult = yield* runSurfaceCheck(
        makeMobileClientLayers({ convex: makeMockConvex(), cache: LocalCache.layerMemory }),
        "mobile"
      )
      const desktopResult = yield* runSurfaceCheck(
        makeDesktopClientLayers({ convex: makeMockConvex(), cache: LocalCache.layerMemory }),
        "desktop"
      )

      const expected = {
        projectName: "OpenAgents Control Plane",
        coordinatorId: "coord_prj_shared_1",
        teamName: "Core Engineering",
        teamDetailName: "Core Engineering",
        hostLabel: "Mac Studio",
        mcpTool: "list_issues",
        paidMsat: 125_000
      }

      assert.deepStrictEqual(webResult, expected)
      assert.deepStrictEqual(mobileResult, expected)
      assert.deepStrictEqual(desktopResult, expected)

      // Verify LogoutCommand clears Convex auth cache and LocalCache lastAccountId on Web
      let tokenCalls = 0
      const logoutLayer = makeWebClientLayers({
        convex: ConvexBrowserClient.layer({
          convexUrl: "https://convex.openagents.com",
          fetchSyncTokenOverride: async () => {
            tokenCalls += 1
            return {
              kind: "token",
              token: {
                token: `jwt_v${tokenCalls}`,
                expiresAtMs: Date.now() + 600_000,
                issuer: "https://openagents.com",
                audience: "openagents-sync",
                accountId: "acct_shared",
                sid: "sid_shared",
                convexUrl: "https://convex.openagents.com"
              }
            }
          },
          buildWebSocketClient: () => Effect.succeed(makeMockConvexWs())
        }),
        cache: LocalCache.layerMemory
      })

      yield* Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        const cache = yield* LocalCache
        const logout = yield* LogoutCommand

        const first = yield* convex.fetchSyncToken()
        assert.strictEqual(first?.token, "jwt_v1")
        yield* cache.setLastAccountId("acct_shared")
        assert.strictEqual(yield* cache.getLastAccountId(), "acct_shared")

        const ack = yield* logout({})
        assert.strictEqual(ack._tag, "Ok")
        assert.isNull(yield* cache.getLastAccountId())

        const second = yield* convex.fetchSyncToken()
        assert.strictEqual(second?.token, "jwt_v2")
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
            logoutLayer
          )
        )
      )
    })
  )

  it("static anti-regression guard: SharedCloudLayers.ts contains ZERO .layerNoop or .layerSsr stubs and DesktopLayers.ts is retired", async () => {
    const sharedPath = path.resolve(process.cwd(), "src/client/services/SharedCloudLayers.ts")
    const content = await fs.readFile(sharedPath, "utf8")
    const matches = content.match(/\.(layerNoop|layerSsr)\b/g) ?? []
    expect(matches).toEqual([])
    const retiredPath = path.resolve(process.cwd(), "src/client/services/DesktopLayers.ts")
    await expect(fs.access(retiredPath)).rejects.toThrow()
  })
})
