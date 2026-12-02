import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { assert } from "vitest"
import { ApiRoutes } from "../server/apiRoutes.ts"
import { Auth, resolvePrincipalSessionId, SESSION_COOKIE_NAME, signSessionToken } from "../server/Auth.ts"
import { ConvexAdminClient } from "../server/ConvexAdminClient.ts"
import { DesktopHostHub, type DesktopHostHubApi } from "../server/DesktopHostHub.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { isValidRouteAuthScope } from "../server/routes/routeAuth.ts"
import { WORKSPACE_PROXY_ROUTE_SPECS, WorkspaceProxyRoutes } from "../server/routes/workspaceProxyRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

const SESSION_SECRET = "workspace-proxy-test-session-secret-012345"

const makeCookieFor = (accountId: string, label: string): string => {
  const token = signSessionToken(
    {
      accountId,
      kind: "person",
      label,
      email: `${label.toLowerCase()}@openagents.com`
    },
    SESSION_SECRET
  )
  return `${SESSION_COOKIE_NAME}=${token}`
}

const withVercelEnv = async <A>(value: string | undefined, fn: () => Promise<A>): Promise<A> => {
  const prevVercel = process.env["VERCEL"]
  const prevCwd = process.env["OA_SPIKE_CWD"]
  if (value === undefined) delete process.env["VERCEL"]
  else process.env["VERCEL"] = value
  delete process.env["OA_SPIKE_CWD"]
  try {
    return await fn()
  } finally {
    if (prevVercel === undefined) delete process.env["VERCEL"]
    else process.env["VERCEL"] = prevVercel
    if (prevCwd === undefined) delete process.env["OA_SPIKE_CWD"]
    else process.env["OA_SPIKE_CWD"] = prevCwd
  }
}

const makeTestApp = async (opts: {
  readonly authMode?: "required" | "dev"
  readonly backendLayer: Layer.Layer<WorkerBackend>
  readonly workspaceLayer?: Layer.Layer<WorkspaceService>
  readonly teamStore?: ReturnType<typeof TeamProjectStore.makeMemory>
  readonly desktopHub?: DesktopHostHubApi
  readonly syncTokens?: ReturnType<typeof SyncTokenService.makeEphemeral>
}) => {
  const store = await Effect.runPromise(
    Effect.gen(function*() {
      return yield* SessionEventStore
    }).pipe(Effect.provide(SessionEventStore.layerMemory))
  )
  const teamStore = opts.teamStore ?? TeamProjectStore.makeMemory()
  const projectWorkspaceStore = ProjectWorkspaceStore.makeMemory(teamStore)
  const desktopHub = opts.desktopHub ?? DesktopHostHub.makeMemory()
  const syncTokens = opts.syncTokens ?? SyncTokenService.makeEphemeral()

  const authLayer = Layer.succeed(
    Auth,
    Auth.make({
      mode: opts.authMode ?? "required",
      sessionSecret: SESSION_SECRET,
      apiTokens: new Map(),
      defaultDevAccount: "acct_dev"
    })
  )

  const baseLayer = Layer.mergeAll(
    authLayer,
    Layer.succeed(SessionEventStore, store),
    Layer.succeed(TeamProjectStore, teamStore),
    Layer.succeed(ProjectWorkspaceStore, projectWorkspaceStore),
    Layer.succeed(DesktopHostHub, desktopHub),
    Layer.succeed(SyncTokenService, syncTokens),
    opts.backendLayer,
    opts.workspaceLayer ?? WorkspaceService.layerFromEnv
  )

  const servicesLayer = SessionHub.layer.pipe(Layer.provideMerge(baseLayer))
  const routerLayer = Layer.mergeAll(
    WorkspaceProxyRoutes,
    ApiRoutes,
    HttpServer.layerServices
  ).pipe(Layer.provide(servicesLayer))

  const { handler, dispose } = HttpRouter.toWebHandler(routerLayer)
  return { handler, dispose, store, teamStore, projectWorkspaceStore, desktopHub, syncTokens }
}

describe("WP-0.2 Tenant-Scoped /api/workspace/* Proxy Routes", () => {
  it("exports canonical DeclaredRouteSpec entries via declareRoute for all 3 workspace proxy endpoints", () => {
    assert.strictEqual(WORKSPACE_PROXY_ROUTE_SPECS.length, 3)
    const paths = WORKSPACE_PROXY_ROUTE_SPECS.map((r) => `${r.method} ${r.path}`)
    assert.deepEqual(paths, [
      "GET /api/workspace/tree",
      "GET /api/workspace/file",
      "GET /api/workspace/diff"
    ])
    for (const spec of WORKSPACE_PROXY_ROUTE_SPECS) {
      assert.isTrue(isValidRouteAuthScope(spec.authScope))
      assert.strictEqual(spec.authScope, "authenticated")
      assert.isAbove(spec.summary.trim().length, 10)
    }
  })

  it("proxies /api/workspace/{tree,file,diff} to mock oa-sandbox-bridge under VERCEL=1 with x-oa-sandbox-token", async () => {
    await withVercelEnv("1", async () => {
      const seenCalls: Array<{ readonly url: string; readonly token: string | null }> = []
      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        const headers = new Headers(init?.headers)
        seenCalls.push({ url, token: headers.get("x-oa-sandbox-token") })
        if (url.includes("/sessions/sess_unbooted/workspace/tree")) {
          return new Response(
            JSON.stringify({ error: "Workspace session not found", code: "session_not_found" }),
            { status: 404, headers: { "content-type": "application/json" } }
          )
        }
        if (url.includes("/workspace/tree")) {
          return new Response(
            JSON.stringify({
              cwd: "/workspace/sess_cloud_1",
              dir: "src",
              entries: [{ name: "index.ts", path: "src/index.ts", kind: "file", size: 42 }],
              source: "cloud_sandbox"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.includes("/workspace/file")) {
          return new Response(
            JSON.stringify({
              path: "src/index.ts",
              content: "export const ok = true\n",
              truncated: false,
              bytes: 23,
              language: "typescript",
              source: "cloud_sandbox"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.includes("/workspace/diff")) {
          return new Response(
            JSON.stringify({
              cwd: "/workspace/sess_cloud_1",
              isGitRepo: true,
              branch: "main",
              clean: false,
              files: [
                {
                  path: "src/index.ts",
                  status: "modified",
                  additions: 1,
                  deletions: 0,
                  patch: "diff --git a/src/index.ts b/src/index.ts\n+export const ok = true"
                }
              ],
              rawDiff: "diff --git a/src/index.ts b/src/index.ts\n+export const ok = true",
              source: "cloud_sandbox"
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(JSON.stringify({ error: "Not found" }), { status: 404 })
      }

      const remoteBackend = Layer.succeed(
        WorkerBackend,
        WorkerBackend.makeRemote({
          baseUrl: "http://mock-bridge.internal",
          token: "bridge-secret-tok",
          fetchImpl: mockFetch
        })
      )
      const app = await makeTestApp({ backendLayer: remoteBackend })
      try {
        await Effect.runPromise(
          app.store.createConversation("acct_alice", { id: "sess_cloud_1", title: "Cloud Thread" })
        )
        const aliceCookie = makeCookieFor("acct_alice", "Alice")

        const treeRes = await app.handler(
          new Request("http://localhost/api/workspace/tree?sessionId=sess_cloud_1&dir=src", {
            headers: { cookie: aliceCookie }
          })
        )
        assert.strictEqual(treeRes.status, 200)
        assert.strictEqual(treeRes.headers.get("cache-control"), "no-store")
        const treeJson = (await treeRes.json()) as { dir: string; entries: Array<{ name: string }> }
        assert.strictEqual(treeJson.dir, "src")
        assert.strictEqual(treeJson.entries[0]!.name, "index.ts")

        const fileRes = await app.handler(
          new Request("http://localhost/api/workspace/file?sessionId=sess_cloud_1&path=src/index.ts", {
            headers: { cookie: aliceCookie }
          })
        )
        assert.strictEqual(fileRes.status, 200)
        const fileJson = (await fileRes.json()) as { content: string; language: string }
        assert.include(fileJson.content, "export const ok = true")
        assert.strictEqual(fileJson.language, "typescript")

        const diffRes = await app.handler(
          new Request("http://localhost/api/workspace/diff?sessionId=sess_cloud_1", {
            headers: { cookie: aliceCookie }
          })
        )
        assert.strictEqual(diffRes.status, 200)
        const diffJson = (await diffRes.json()) as { isGitRepo: boolean; files: Array<{ path: string }> }
        assert.isTrue(diffJson.isGitRepo)
        assert.strictEqual(diffJson.files[0]!.path, "src/index.ts")

        assert.strictEqual(seenCalls.length, 3)
        assert.strictEqual(
          seenCalls[0]!.url,
          "http://mock-bridge.internal/sessions/sess_cloud_1/workspace/tree?dir=src"
        )
        assert.strictEqual(seenCalls[0]!.token, "bridge-secret-tok")
        assert.strictEqual(
          seenCalls[1]!.url,
          "http://mock-bridge.internal/sessions/sess_cloud_1/workspace/file?path=src%2Findex.ts"
        )

        // Owned session whose cloud sandbox hasn't booted yet (bridge 404 session_not_found)
        // must cleanly return 200 empty tree instead of a red 404 console error (#14204).
        await Effect.runPromise(
          app.store.createConversation("acct_alice", { id: "sess_unbooted", title: "Empty Chat" })
        )
        const emptyTreeRes = await app.handler(
          new Request("http://localhost/api/workspace/tree?sessionId=sess_unbooted&dir=", {
            headers: { cookie: aliceCookie }
          })
        )
        assert.strictEqual(emptyTreeRes.status, 200)
        const emptyTreeJson = (await emptyTreeRes.json()) as { cwd: string; dir: string; entries: Array<unknown> }
        assert.deepStrictEqual(emptyTreeJson, { cwd: "", dir: "", entries: [] })
        assert.strictEqual(
          seenCalls[2]!.url,
          "http://mock-bridge.internal/sessions/sess_cloud_1/workspace/diff"
        )

        // Path traversal is rejected BEFORE contacting mock bridge
        const prevCalls = seenCalls.length
        for (const badPath of [
          "../secret.txt",
          "..%2F..%2Fetc%2Fpasswd",
          "%252e%252e%252fetc%252fpasswd",
          "/etc/passwd",
          "a%5cb",
          "a%00b",
          ".git/config"
        ]) {
          const r = await app.handler(
            new Request(
              `http://localhost/api/workspace/file?sessionId=sess_cloud_1&path=${badPath}`,
              { headers: { cookie: aliceCookie } }
            )
          )
          assert.isTrue(r.status === 400 || r.status === 403, `expected 400/403 for ${badPath}, got ${r.status}`)
        }
        assert.strictEqual(seenCalls.length, prevCalls, "mock bridge must receive 0 calls for traversal payloads")
      } finally {
        await app.dispose()
      }
    })
  })

  it("proxies desktop sessions under VERCEL=1 via DesktopHostHub + desktop-host-bridge.mjs and maps offline/timeout/upgrade-required cleanly", async () => {
    await withVercelEnv("1", async () => {
      // @ts-expect-error ESM script module outside src/
      const bridge = await import("../../scripts/desktop-host-bridge.mjs")
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oa-proxy-dt-"))
      const worktreeRoot = path.join(tmp, "worktrees")
      const mainRepo = path.join(tmp, "main-repo")
      const wtRepo = path.join(worktreeRoot, "sess_desktop_1", "app")

      const initGit = (dir: string) => {
        fs.mkdirSync(dir, { recursive: true })
        execFileSync("git", ["init", "-b", "feature-desktop"], { cwd: dir })
        execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: dir })
        execFileSync("git", ["config", "user.name", "Test"], { cwd: dir })
        fs.writeFileSync(path.join(dir, "hello.ts"), "export const v = 1\n", "utf8")
        execFileSync("git", ["add", "hello.ts"], { cwd: dir })
        execFileSync("git", ["commit", "-m", "init"], { cwd: dir })
      }

      try {
        initGit(mainRepo)
        initGit(wtRepo)
        fs.writeFileSync(path.join(wtRepo, "hello.ts"), "export const v = 2\n", "utf8")
        fs.writeFileSync(path.join(wtRepo, "extra.md"), "# Desktop Untracked\n", "utf8")

        let sandboxCalls = 0
        const remoteBackend = Layer.succeed(
          WorkerBackend,
          WorkerBackend.makeRemote({
            baseUrl: "http://mock-bridge.internal",
            token: "tok",
            fetchImpl: async () => {
              sandboxCalls += 1
              return new Response("{}", { status: 200 })
            }
          })
        )
        const app = await makeTestApp({ backendLayer: remoteBackend })
        const aliceCookie = makeCookieFor("acct_alice", "Alice")

        try {
          // 1. Register online desktop host with workspace_read capability + terminal grant
          const realMain = fs.realpathSync(mainRepo)
          await Effect.runPromise(
            app.desktopHub.registerHost("acct_alice", {
              hostId: "host_mac_1",
              label: "MacBook Pro",
              hostname: "mbp.local",
              platform: "darwin",
              arch: "arm64",
              workspaceRoots: [realMain],
              capabilities: ["terminal", "worktree_iso", "workspace_read"]
            })
          )
          await Effect.runPromise(
            app.desktopHub.issueGrant("acct_alice", "host_mac_1", {
              rights: ["terminal"],
              workspaceRoots: [realMain]
            })
          )
          await Effect.runPromise(
            app.store.createConversation("acct_alice", {
              id: "sess_desktop_1",
              title: "Desktop Thread",
              executionTarget: "desktop",
              desktopHostId: "host_mac_1"
            })
          )

          // Background single-shot poller executing real desktop-host-bridge.mjs handler
          const runPollerOnce = () =>
            Effect.runPromise(
              app.desktopHub.pollPendingExec("acct_alice", "host_mac_1", { waitMs: 3000 })
            ).then(async (polled) => {
              if (!polled.request) return
              const outcome = await bridge.executeDesktopWorkspaceCommand(polled.request.command, {
                realRoots: [realMain],
                worktreeOpts: { worktreeRoot }
              })
              await Effect.runPromise(
                app.desktopHub.submitExecResult("acct_alice", "host_mac_1", polled.request.requestId, {
                  status: "completed",
                  exitCode: outcome!.exitCode,
                  signal: null,
                  stdout: outcome!.stdout,
                  stderr: outcome!.stderr,
                  truncated: false,
                  durationMs: outcome!.durationMs
                })
              )
            })

          const [treeRes] = await Promise.all([
            app.handler(
              new Request("http://localhost/api/workspace/tree?sessionId=sess_desktop_1", {
                headers: { cookie: aliceCookie }
              })
            ),
            runPollerOnce()
          ])
          assert.strictEqual(treeRes.status, 200)
          const treeJson = (await treeRes.json()) as { entries: Array<{ name: string }>; source: string }
          assert.strictEqual(treeJson.source, "desktop_host")
          assert.include(treeJson.entries.map((e) => e.name), "hello.ts")

          const [fileRes] = await Promise.all([
            app.handler(
              new Request("http://localhost/api/workspace/file?sessionId=sess_desktop_1&path=hello.ts", {
                headers: { cookie: aliceCookie }
              })
            ),
            runPollerOnce()
          ])
          assert.strictEqual(fileRes.status, 200)
          const fileJson = (await fileRes.json()) as { content: string }
          assert.include(fileJson.content, "export const v = 2")

          const [diffRes] = await Promise.all([
            app.handler(
              new Request("http://localhost/api/workspace/diff?sessionId=sess_desktop_1", {
                headers: { cookie: aliceCookie }
              })
            ),
            runPollerOnce()
          ])
          assert.strictEqual(diffRes.status, 200)
          const diffJson = (await diffRes.json()) as {
            branch: string
            files: Array<{ path: string; status: string }>
          }
          assert.strictEqual(diffJson.branch, "feature-desktop")
          assert.isTrue(diffJson.files.some((f) => f.path === "hello.ts" && f.status === "modified"))
          assert.isTrue(diffJson.files.some((f) => f.path === "extra.md" && f.status === "untracked"))

          // Must NEVER touch Cloud Sandbox bridge for desktop sessions
          assert.strictEqual(sandboxCalls, 0)

          // 2. Downlevel desktop bridge WITHOUT workspace_read -> 503 desktop_host_upgrade_required (zero exec enqueued!)
          await Effect.runPromise(
            app.desktopHub.registerHost("acct_alice", {
              hostId: "host_old_1",
              label: "Old Bridge",
              hostname: "old.local",
              platform: "darwin",
              arch: "arm64",
              workspaceRoots: [realMain],
              capabilities: ["terminal"]
            })
          )
          await Effect.runPromise(
            app.store.createConversation("acct_alice", {
              id: "sess_old_desktop",
              title: "Old Desktop Thread",
              executionTarget: "desktop",
              desktopHostId: "host_old_1"
            })
          )
          const upgradeRes = await app.handler(
            new Request("http://localhost/api/workspace/tree?sessionId=sess_old_desktop", {
              headers: { cookie: aliceCookie }
            })
          )
          assert.strictEqual(upgradeRes.status, 503)
          const upgradeBody = (await upgradeRes.json()) as { code: string }
          assert.strictEqual(upgradeBody.code, "desktop_host_upgrade_required")
          // Confirm nothing was enqueued on the downlevel daemon
          const polledOld = await Effect.runPromise(
            app.desktopHub.pollPendingExec("acct_alice", "host_old_1", { waitMs: 50 })
          )
          assert.isNull(polledOld.request)

          // 3. Offline / missing desktop host -> 503 desktop_host_offline
          await Effect.runPromise(
            app.store.createConversation("acct_alice", {
              id: "sess_offline_desktop",
              title: "Offline Desktop Thread",
              executionTarget: "desktop",
              desktopHostId: "host_nonexistent"
            })
          )
          const offlineRes = await app.handler(
            new Request("http://localhost/api/workspace/diff?sessionId=sess_offline_desktop", {
              headers: { cookie: aliceCookie }
            })
          )
          assert.strictEqual(offlineRes.status, 503)
          assert.strictEqual(offlineRes.headers.get("cache-control"), "no-store")
          const offlineBody = (await offlineRes.json()) as { code: string }
          assert.strictEqual(offlineBody.code, "desktop_host_offline")

          // 4. Desktop host timeout -> 504 desktop_host_timeout over HTTP (via Convex watchExec null timeout)
          const timeoutHub = DesktopHostHub.makeConvex(
            ConvexAdminClient.make({
              convexUrl: "https://convex.local",
              deployKey: "test-key",
              fetchImpl: async (_input, init) => {
                const body = JSON.parse(String(init?.body ?? "{}")) as { path?: string }
                if (body.path === "snapshots:listDesktopHostsInternal") {
                  return new Response(
                    JSON.stringify({
                      status: "success",
                      value: {
                        hosts: [
                          {
                            online: true,
                            host: {
                              accountId: "acct_alice",
                              hostId: "host_timeout_1",
                              label: "Slow Studio",
                              hostname: "studio.local",
                              platform: "darwin",
                              arch: "arm64",
                              generation: 1,
                              epoch: 1,
                              workspaceRoots: [realMain],
                              capabilities: ["terminal", "workspace_read"],
                              lastSeenMs: Date.now(),
                              updatedMs: Date.now()
                            },
                            activeGrants: [
                              {
                                grantId: "grant_t1",
                                accountId: "acct_alice",
                                hostId: "host_timeout_1",
                                epoch: 1,
                                rights: ["terminal"],
                                workspaceRoots: [realMain],
                                issuedMs: Date.now() - 1000,
                                expiresMs: Date.now() + 60_000,
                                revokedMs: null
                              }
                            ]
                          }
                        ],
                        audit: []
                      }
                    }),
                    { status: 200, headers: { "content-type": "application/json" } }
                  )
                }
                if (body.path === "snapshots:enqueueDesktopExecInternal") {
                  return new Response(
                    JSON.stringify({
                      status: "success",
                      value: {
                        ok: true,
                        status: 200,
                        message: "enqueued",
                        exec: {
                          accountId: "acct_alice",
                          hostId: "host_timeout_1",
                          execId: "exec_t1",
                          grantId: "grant_t1",
                          epoch: 1,
                          status: "pending",
                          command: "__oa_workspace__ ...",
                          cwd: realMain,
                          timeoutMs: 12_000,
                          exitCode: null,
                          signal: null,
                          stdout: "",
                          stderr: "",
                          truncated: false,
                          createdMs: Date.now()
                        }
                      }
                    }),
                    { status: 200, headers: { "content-type": "application/json" } }
                  )
                }
                return new Response(
                  JSON.stringify({ status: "success", value: { ok: true } }),
                  { status: 200, headers: { "content-type": "application/json" } }
                )
              },
              watchExecImpl: () => Effect.succeed(null)
            })
          )
          const timeoutApp = await makeTestApp({
            backendLayer: remoteBackend,
            desktopHub: timeoutHub
          })
          try {
            await Effect.runPromise(
              timeoutApp.store.createConversation("acct_alice", {
                id: "sess_timeout_desktop",
                title: "Timeout Desktop Thread",
                executionTarget: "desktop",
                desktopHostId: "host_timeout_1"
              })
            )
            const timeoutRes = await timeoutApp.handler(
              new Request("http://localhost/api/workspace/diff?sessionId=sess_timeout_desktop", {
                headers: { cookie: aliceCookie }
              })
            )
            assert.strictEqual(timeoutRes.status, 504)
            assert.strictEqual(timeoutRes.headers.get("cache-control"), "no-store")
            const timeoutBody = (await timeoutRes.json()) as { code: string }
            assert.strictEqual(timeoutBody.code, "desktop_host_timeout")
          } finally {
            await timeoutApp.dispose()
          }
        } finally {
          await app.dispose()
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    })
  })

  it("enforces VERCEL=1 unattached 503 and missing sessionId 400 (zero /var/task leakage)", async () => {
    await withVercelEnv("1", async () => {
      const app = await makeTestApp({
        backendLayer: WorkerBackend.layerUnattached(),
        workspaceLayer: WorkspaceService.layerFromEnv
      })
      const aliceCookie = makeCookieFor("acct_alice", "Alice")
      try {
        // Missing sessionId -> 400 session_required
        const noSid = await app.handler(
          new Request("http://localhost/api/workspace/tree", { headers: { cookie: aliceCookie } })
        )
        assert.strictEqual(noSid.status, 400)
        const noSidJson = (await noSid.json()) as { code: string }
        assert.strictEqual(noSidJson.code, "session_required")

        // Owned session with no sandbox bridge -> 503 workspace_unattached on all 3 endpoints
        await Effect.runPromise(
          app.store.createConversation("acct_alice", { id: "sess_unattached_1", title: "Cloud" })
        )
        for (const url of [
          "http://localhost/api/workspace/tree?sessionId=sess_unattached_1",
          "http://localhost/api/workspace/file?sessionId=sess_unattached_1&path=package.json",
          "http://localhost/api/workspace/diff?sessionId=sess_unattached_1"
        ]) {
          const r = await app.handler(new Request(url, { headers: { cookie: aliceCookie } }))
          assert.strictEqual(r.status, 503)
          const body = (await r.json()) as { code: string }
          assert.strictEqual(body.code, "workspace_unattached")
        }
      } finally {
        await app.dispose()
      }
    })
  })

  it("enforces strict cross-tenant isolation across personal, team, isShared, and desktop-owner sessions with zero existence oracle", async () => {
    await withVercelEnv("1", async () => {
      let bridgeCalls = 0
      const remoteBackend = Layer.succeed(
        WorkerBackend,
        WorkerBackend.makeRemote({
          baseUrl: "http://mock-bridge.internal",
          token: "tok",
          fetchImpl: async () => {
            bridgeCalls += 1
            return new Response(
              JSON.stringify({ cwd: "/workspace/x", dir: "", entries: [], source: "cloud_sandbox" }),
              { status: 200, headers: { "content-type": "application/json" } }
            )
          }
        })
      )
      const app = await makeTestApp({ backendLayer: remoteBackend })
      const aliceCookie = makeCookieFor("acct_alice", "Alice")
      const carolCookie = makeCookieFor("acct_carol", "Carol")
      const bobCookie = makeCookieFor("acct_bob", "Bob")

      try {
        // Unauthenticated -> 401 (code must be authentication_required, never forbidden)
        const unauth = await app.handler(
          new Request("http://localhost/api/workspace/tree?sessionId=sess_alice_priv")
        )
        assert.strictEqual(unauth.status, 401)
        const unauthBody = (await unauth.json()) as { code: string; error: string }
        assert.strictEqual(unauthBody.code, "authentication_required")

        // Create team T with Alice + Carol (NOT Bob)
        const team = await Effect.runPromise(
          app.teamStore.createTeam("acct_alice", { name: "Core Team" })
        )
        await Effect.runPromise(
          app.teamStore.inviteMember(
            "acct_alice",
            team.id,
            { email: "carol@openagents.com", role: "member" },
            { accountId: "acct_carol", displayName: "Carol" }
          )
        )

        // 1. Alice private cloud session
        await Effect.runPromise(
          app.store.createConversation("acct_alice", { id: "sess_alice_priv", title: "Private" })
        )
        // 2. Alice personal session with isShared: true (must STILL reject non-owner!)
        await Effect.runPromise(
          app.store.createConversation("acct_alice", {
            id: "sess_alice_shared",
            title: "Shared Link",
            isShared: true
          })
        )
        // 3. Team cloud session (with isShared: true too)
        await Effect.runPromise(
          app.store.createConversation("acct_alice", {
            id: "sess_team_cloud",
            title: "Team Cloud",
            teamId: team.id,
            isShared: true
          })
        )
        // 4. Team desktop session owned by Alice (Carol is teammate, must get 403!)
        await Effect.runPromise(
          app.store.createConversation("acct_alice", {
            id: "sess_team_desktop",
            title: "Alice Workstation",
            teamId: team.id,
            executionTarget: "desktop",
            desktopHostId: "host_alice_1"
          })
        )

        // Bob (outsider) queries private, isShared, team, and nonexistent -> uniform 404 session_not_found, 0 bridge calls
        for (const sid of ["sess_alice_priv", "sess_alice_shared", "sess_team_cloud", "sess_does_not_exist"]) {
          for (const endpoint of [
            `tree?sessionId=${sid}`,
            `file?sessionId=${sid}&path=README.md`,
            `diff?sessionId=${sid}`
          ]) {
            const r = await app.handler(
              new Request(`http://localhost/api/workspace/${endpoint}`, {
                headers: { cookie: bobCookie }
              })
            )
            assert.strictEqual(r.status, 404, `Bob should get 404 on ${endpoint}`)
            const body = (await r.json()) as { error: string; code: string }
            assert.strictEqual(body.code, "session_not_found")
            assert.strictEqual(body.error, "Workspace session not found")
          }
        }
        assert.strictEqual(bridgeCalls, 0, "outsider Bob must trigger 0 sandbox bridge calls")

        // Carol (verified teammate) CAN inspect team cloud session -> 200
        const carolCloud = await app.handler(
          new Request("http://localhost/api/workspace/tree?sessionId=sess_team_cloud", {
            headers: { cookie: carolCookie }
          })
        )
        assert.strictEqual(carolCloud.status, 200)
        assert.strictEqual(bridgeCalls, 1)

        // Carol CANNOT inspect Alice's personal isShared session -> 404
        const carolShared = await app.handler(
          new Request("http://localhost/api/workspace/tree?sessionId=sess_alice_shared", {
            headers: { cookie: carolCookie }
          })
        )
        assert.strictEqual(carolShared.status, 404)

        // Carol CANNOT inspect Alice's desktop workstation session -> 403 forbidden
        const carolDesktop = await app.handler(
          new Request("http://localhost/api/workspace/tree?sessionId=sess_team_desktop", {
            headers: { cookie: carolCookie }
          })
        )
        assert.strictEqual(carolDesktop.status, 403)
        const carolDesktopBody = (await carolDesktop.json()) as { code: string }
        assert.strictEqual(carolDesktopBody.code, "forbidden")

        // Alice CAN inspect her own private cloud session -> 200
        const aliceOwn = await app.handler(
          new Request("http://localhost/api/workspace/tree?sessionId=sess_alice_priv", {
            headers: { cookie: aliceCookie }
          })
        )
        assert.strictEqual(aliceOwn.status, 200)

        // Revoked session cookie -> 401
        const revokedCookie = makeCookieFor("acct_alice", "Alice")
        const rawTok = revokedCookie.slice(`${SESSION_COOKIE_NAME}=`.length)
        const principal = await Effect.runPromise(
          Auth.make({
            mode: "required",
            sessionSecret: SESSION_SECRET,
            apiTokens: new Map(),
            defaultDevAccount: "acct_dev"
          }).resolveHeaders({ cookie: `${SESSION_COOKIE_NAME}=${rawTok}` }, "GET")
        )
        await Effect.runPromise(
          app.syncTokens.revokeSession(
            principal.accountId,
            resolvePrincipalSessionId(principal)
          )
        )
        const revokedRes = await app.handler(
          new Request("http://localhost/api/workspace/tree?sessionId=sess_alice_priv", {
            headers: { cookie: revokedCookie }
          })
        )
        assert.strictEqual(revokedRes.status, 401)
      } finally {
        await app.dispose()
      }
    })
  })

  it("supports local pnpm dev unsaved draft sessions while rejecting traversal and symlink escapes", async () => {
    await withVercelEnv(undefined, async () => {
      const base = fs.mkdtempSync(path.join(os.tmpdir(), "oa-local-dev-ws-"))
      const wsDir = path.join(base, "repo")
      const outside = path.join(base, "outside")
      fs.mkdirSync(wsDir, { recursive: true })
      fs.mkdirSync(outside, { recursive: true })
      fs.writeFileSync(path.join(wsDir, "README.md"), "# Local Dev Repo\n", "utf8")
      fs.writeFileSync(path.join(outside, "secret.txt"), "LOCAL_OUTSIDE_SECRET\n", "utf8")
      fs.symlinkSync(path.join(outside, "secret.txt"), path.join(wsDir, "escape.txt"))

      const app = await makeTestApp({
        authMode: "dev",
        backendLayer: WorkerBackend.layerUnattached(),
        workspaceLayer: WorkspaceService.layerAt(wsDir)
      })
      try {
        // Unsaved draft sessionId works in local dev
        const treeRes = await app.handler(
          new Request("http://localhost/api/workspace/tree?sessionId=unsaved-draft-uuid")
        )
        assert.strictEqual(treeRes.status, 200)
        const tree = (await treeRes.json()) as { entries: Array<{ name: string }> }
        assert.include(tree.entries.map((e) => e.name), "README.md")
        assert.notInclude(tree.entries.map((e) => e.name), "escape.txt")

        // Omitted sessionId also works in local dev
        const noSidRes = await app.handler(new Request("http://localhost/api/workspace/file?path=README.md"))
        assert.strictEqual(noSidRes.status, 200)
        const file = (await noSidRes.json()) as { content: string }
        assert.include(file.content, "# Local Dev Repo")

        // Traversal and symlink escape still blocked
        const escRes = await app.handler(
          new Request("http://localhost/api/workspace/file?sessionId=unsaved-draft-uuid&path=escape.txt")
        )
        assert.strictEqual(escRes.status, 403)
        const escBody = (await escRes.json()) as { code: string }
        assert.strictEqual(escBody.code, "symlink_escape")
      } finally {
        await app.dispose()
        fs.rmSync(base, { recursive: true, force: true })
      }
    })
  })

  it("propagates executionTarget, desktopHostId, and branchName in SessionEventStore.makeConvex", async () => {
    const convexStore = SessionEventStore.makeConvex(
      ConvexAdminClient.make({
        convexUrl: "https://convex.local",
        deployKey: "test-key",
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              status: "success",
              value: {
                accountId: "acct_alice",
                externalId: "sess_conv_dt",
                revision: 2,
                title: "Desktop Convex Thread",
                sourceDevice: "web",
                workspace: "/Users/alice/repo",
                executionTarget: "desktop",
                desktopHostId: "host_studio_1",
                branchName: "feat/ws-proxy",
                pinned: false,
                archived: false,
                lastEventSeq: 1,
                createdMs: 100,
                updatedMs: 200
              }
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
      })
    )
    const conv = await Effect.runPromise(convexStore.getConversation("acct_alice", "sess_conv_dt"))
    assert.isNotNull(conv)
    assert.strictEqual(conv!.executionTarget, "desktop")
    assert.strictEqual(conv!.desktopHostId, "host_studio_1")
    assert.strictEqual(conv!.branchName, "feat/ws-proxy")
  })

  it("does not forward Cloud Sandbox /workspace/... cwd when a Cloud-transitioned session routes to DesktopHostHub", async () => {
    await withVercelEnv("1", async () => {
      const seenCwds: Array<string | undefined> = []
      const stubDesktopHub: DesktopHostHubApi = {
        ...DesktopHostHub.makeMemory(),
        readWorkspaceTree: (_accountId, opts) => {
          seenCwds.push(opts.cwd)
          return Effect.succeed({
            cwd: "/Users/alice/work/repo",
            dir: opts.dir ?? "",
            entries: [],
            source: "desktop_host"
          })
        }
      }
      const app = await makeTestApp({
        backendLayer: WorkerBackend.layerUnattached(),
        desktopHub: stubDesktopHub
      })
      const aliceCookie = makeCookieFor("acct_alice", "Alice")
      try {
        await Effect.runPromise(
          app.store.createConversation("acct_alice", {
            id: "sess_cloud_to_dt",
            title: "Cloud to Desktop Thread",
            workspace: "/workspace/sess_cloud_to_dt/openagents.com",
            executionTarget: "desktop",
            desktopHostId: "host_mac_1"
          })
        )
        const res = await app.handler(
          new Request("http://localhost/api/workspace/tree?sessionId=sess_cloud_to_dt", {
            headers: { cookie: aliceCookie }
          })
        )
        assert.strictEqual(res.status, 200)
        assert.deepEqual(seenCwds, [undefined])

        await Effect.runPromise(
          app.store.createConversation("acct_alice", {
            id: "sess_real_dt_cwd",
            title: "Real Desktop CWD Thread",
            workspace: "/Users/alice/work/openagents.com",
            executionTarget: "desktop",
            desktopHostId: "host_mac_1"
          })
        )
        const res2 = await app.handler(
          new Request("http://localhost/api/workspace/tree?sessionId=sess_real_dt_cwd", {
            headers: { cookie: aliceCookie }
          })
        )
        assert.strictEqual(res2.status, 200)
        assert.deepEqual(seenCwds, [undefined, "/Users/alice/work/openagents.com"])
      } finally {
        await app.dispose()
      }
    })
  })

  it("hydrates offloaded stdoutStorageId blobs in ConvexAdminClient.watchDesktopExec with acting-as account identity", async () => {
    const offloadedJson = JSON.stringify({
      ok: true,
      action: "file",
      data: { path: "big.ts", content: "const x = 1", truncated: false, bytes: 11, language: "typescript" }
    })
    const seenAuthHeaders: Array<{ readonly path: string; readonly authorization: string }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url.endsWith("/api/query")) {
        const headers = new Headers(init?.headers)
        const authHeader = headers.get("authorization") ?? ""
        const body = JSON.parse(String(init?.body ?? "{}")) as { path?: string }
        seenAuthHeaders.push({ path: body.path ?? "", authorization: authHeader })

        // Mimic real Convex RequireAccount middleware on `events:getBlobUrl`:
        // bare `Convex <deployKey>` MUST be rejected with UnauthenticatedError!
        if (body.path === "events:getBlobUrl") {
          if (authHeader === "Convex test-key" || !authHeader.startsWith("Convex test-key:")) {
            return new Response(
              JSON.stringify({
                status: "error",
                errorMessage: "UnauthenticatedError: missing_identity"
              }),
              { status: 560, headers: { "content-type": "application/json" } }
            )
          }
          const encodedIdentity = authHeader.slice("Convex test-key:".length)
          const decodedIdentity = JSON.parse(
            Buffer.from(encodedIdentity, "base64").toString("utf8")
          ) as {
            readonly subject?: string
            readonly issuer?: string
            readonly tokenIdentifier?: string
            readonly sid?: string
            readonly trust?: string
          }
          assert.strictEqual(decodedIdentity.subject, "acct_1")
          assert.strictEqual(decodedIdentity.issuer, "https://openagents.com")
          assert.strictEqual(decodedIdentity.tokenIdentifier, "https://openagents.com|acct_1")
          assert.strictEqual(decodedIdentity.sid, "")
          assert.strictEqual(decodedIdentity.trust, "L1")
          return new Response(
            JSON.stringify({ status: "success", value: "https://convex.local/storage/blob_1" }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response(
          JSON.stringify({ status: "success", value: { ok: true } }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url === "https://convex.local/storage/blob_1") {
        return new Response(JSON.stringify({ stdout: offloadedJson, stderr: "" }), { status: 200 })
      }
      return new Response("not found", { status: 404 })
    }

    const client = ConvexAdminClient.make({
      convexUrl: "https://convex.local",
      deployKey: "test-key",
      fetchImpl: mockFetch,
      watchExecImpl: () =>
        Effect.succeed({
          accountId: "acct_1",
          hostId: "host_1",
          execId: "exec_1",
          grantId: "grant_1",
          epoch: 1,
          status: "completed",
          command: "__oa_workspace__ ...",
          cwd: "/repo",
          timeoutMs: 12_000,
          exitCode: 0,
          signal: null,
          stdout: "(preview truncated)",
          stdoutStorageId: "storage_blob_1",
          stderr: "",
          truncated: false,
          createdMs: 1
        })
    })

    const hydrated = await Effect.runPromise(
      client.watchDesktopExec({ accountId: "acct_1", execId: "exec_1", timeoutMs: 5000 })
    )
    assert.isNotNull(hydrated)
    assert.strictEqual(hydrated!.stdout, offloadedJson)
    assert.strictEqual(seenAuthHeaders.length, 1)
    assert.strictEqual(seenAuthHeaders[0]!.path, "events:getBlobUrl")
    assert.isTrue(seenAuthHeaders[0]!.authorization.startsWith("Convex test-key:"))

    // Queries without actingAsAccountId still send bare admin deploy key
    await Effect.runPromise(client.query("snapshots:getDesktopExecInternal", { execId: "exec_1" }))
    assert.strictEqual(seenAuthHeaders[1]!.authorization, "Convex test-key")
  })
})
