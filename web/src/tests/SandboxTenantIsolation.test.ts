import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { TestConfect as TestConfect_ } from "@confect/test"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"
import confectSchema from "../../confect/_generated/schema"
import {
  buildSessionIsolationEnv,
  SessionIsolationManager,
  SessionTenantConflictError
} from "../sandbox/session-isolation.ts"

const TestConfect = TestConfect_.TestConfect<typeof confectSchema>()

const confectModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const getFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })

const waitForBridgeReady = async (baseUrl: string, token: string, timeoutMs = 15_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  // arch-allow-timer: real child-process HTTP server startup readiness probe
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`, {
        headers: { "x-oa-sandbox-token": token }
      })
      if (res.status === 200) return
    } catch {
      // still booting
    }
    // arch-allow-timer: bounded 100ms backoff while waiting for real HTTP child process to bind
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Sandbox bridge failed to start within ${timeoutMs}ms`)
}

describe("Multi-Tenant Sandbox & Convex Authorization Isolation", () => {
  it("SessionIsolationManager allocates unique UIDs, enforces 0700 dirs, persists immutable account ownership, and reaps cleanly", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "oa-iso-unit-"))
    try {
      const wsRoot = path.join(root, "workspace")
      const homesRoot = path.join(root, "homes")
      const tmpRoot = path.join(root, "tmp")
      const metaRoot = path.join(root, "meta")

      const mgr = new SessionIsolationManager({
        workspaceRoot: wsRoot,
        homesRoot,
        tmpRoot,
        metaRoot,
        uidBase: 20_000,
        uidCount: 2,
        enableUidIsolation: true
      })

      const s1 = mgr.ensureSession("sess-alpha", { accountId: "wos_user_alice" })
      const s2 = mgr.ensureSession("sess-beta", { accountId: "wos_user_bob" })

      expect(s1.uid).toBe(20_000)
      expect(s1.gid).toBe(20_000)
      expect(s1.username).toBe("oasbx000")
      expect(s2.uid).toBe(20_001)
      expect(s2.gid).toBe(20_001)
      expect(s2.username).toBe("oasbx001")
      expect(s1.uid).not.toBe(s2.uid)

      // Strict 0700 private permissions on session workspace, HOME, and TMPDIR
      expect(fs.statSync(s1.cwd).mode & 0o777).toBe(0o700)
      expect(fs.statSync(s1.homeDir).mode & 0o777).toBe(0o700)
      expect(fs.statSync(s1.tmpDir).mode & 0o777).toBe(0o700)
      expect(fs.statSync(metaRoot).mode & 0o777).toBe(0o700)

      // Isolated env points HOME, TMPDIR, and XDG_* strictly inside per-session dirs
      const env1 = buildSessionIsolationEnv(s1)
      const env2 = buildSessionIsolationEnv(s2)
      expect(env1["HOME"]).toBe(s1.homeDir)
      expect(env1["TMPDIR"]).toBe(s1.tmpDir)
      expect(env1["XDG_DATA_HOME"]).toBe(path.join(s1.homeDir, ".local", "share"))
      expect(env1["HOME"]).not.toBe(env2["HOME"])
      expect(env1["TMPDIR"]).not.toBe(env2["TMPDIR"])

      // Immutable ownership: same account succeeds, foreign account throws 403 SessionTenantConflictError
      expect(() => mgr.bindAccount("sess-alpha", "wos_user_alice")).not.toThrow()
      expect(() => mgr.bindAccount("sess-alpha", "wos_user_bob")).toThrow(SessionTenantConflictError)
      expect(mgr.checkAccountAccess("sess-alpha", "wos_user_bob").ok).toBe(false)
      expect(mgr.checkAccountAccess("sess-alpha", "", { requireAccountWhenBound: true }).ok).toBe(false)
      expect(mgr.checkAccountAccess("sess-alpha", "wos_user_alice", { requireAccountWhenBound: true }).ok).toBe(true)

      // Ownership survives fresh manager instance (persisted meta file)
      const mgrRestarted = new SessionIsolationManager({
        workspaceRoot: wsRoot,
        homesRoot,
        tmpRoot,
        metaRoot,
        uidBase: 20_000,
        uidCount: 2,
        enableUidIsolation: true
      })
      expect(mgrRestarted.getOwnerAccount("sess-alpha")).toBe("wos_user_alice")
      expect(mgrRestarted.checkAccountAccess("sess-alpha", "wos_user_bob").ok).toBe(false)

      // Pool exhaustion throws cleanly when all 2 UIDs are in use
      expect(() => mgr.ensureSession("sess-gamma", { accountId: "wos_user_charlie" })).toThrow(/exhausted/i)

      // Reaping releases UID slot and wipes dirs + meta
      mgr.reapSession("sess-alpha")
      expect(fs.existsSync(s1.cwd)).toBe(false)
      expect(fs.existsSync(s1.homeDir)).toBe(false)
      expect(fs.existsSync(s1.tmpDir)).toBe(false)
      expect(mgr.getOwnerAccount("sess-alpha")).toBe("")

      const s3 = mgr.ensureSession("sess-gamma", { accountId: "wos_user_charlie" })
      expect(s3.uid).toBe(20_000)
      expect(mgr.healthSummary()).toEqual({
        tenantIsolation: "per_session_uid",
        uidPoolSize: 2,
        activeIsolatedSessions: 2
      })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it("live sandbox bridge enforces immutable account binding across all routes, blocks cwd sibling escapes, and scrubs secrets", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "oa-bridge-iso-"))
    const wsRoot = path.join(root, "workspace")
    const homesRoot = path.join(root, "homes")
    const tmpRoot = path.join(root, "tmp")
    const metaRoot = path.join(root, "meta")
    const token = "test-bridge-secret-token-987654"
    const port = await getFreePort()
    const baseUrl = `http://127.0.0.1:${port}`
    const bridgeScript = path.resolve(import.meta.dirname, "../sandbox/bridge-server.ts")

    let child: ChildProcessWithoutNullStreams | null = null
    try {
      child = spawn(process.execPath, ["--experimental-strip-types", bridgeScript], {
        env: {
          ...process.env,
          PORT: String(port),
          OA_SANDBOX_BRIDGE_HOST: "127.0.0.1",
          OA_SANDBOX_BRIDGE_TOKEN: token,
          OA_SANDBOX_WORKSPACE: wsRoot,
          OA_SANDBOX_HOMES_ROOT: homesRoot,
          OA_SANDBOX_TMP_ROOT: tmpRoot,
          OA_SANDBOX_META_ROOT: metaRoot,
          OA_DEFAULT_REPOS: "",
          CONVEX_URL: "",
          CONVEX_DEPLOY_KEY: "",
          OA_CONVEX_INTERNAL_SECRET: "should-never-leak-internal-secret"
        },
        stdio: ["pipe", "pipe", "pipe"]
      })

      await waitForBridgeReady(baseUrl, token)

      // 1. Health reports tenantIsolation & convexEnabled: false
      const healthRes = await fetch(`${baseUrl}/health`, {
        headers: { "x-oa-sandbox-token": token }
      })
      expect(healthRes.status).toBe(200)
      const health = (await healthRes.json()) as Record<string, unknown>
      expect(health["convexEnabled"]).toBe(false)
      expect(["per_session_uid", "per_session_dir"]).toContain(health["tenantIsolation"])

      // 2. Alice binds sess-alice-1 via POST /prepare (empty repos)
      const prepAlice = await fetch(`${baseUrl}/sessions/sess-alice-1/prepare`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": token,
          "x-oa-account-id": "wos_user_alice"
        },
        body: JSON.stringify({ accountId: "wos_user_alice", repos: [] })
      })
      expect(prepAlice.status).toBe(200)
      const prepAliceJson = (await prepAlice.json()) as { cwd: string }
      expect(prepAliceJson.cwd).toBe(path.join(wsRoot, "sess-alice-1"))

      // 3. Bob CANNOT access Alice's session across ANY route (all return 403!)
      const bobHeaders = {
        "content-type": "application/json",
        "x-oa-sandbox-token": token,
        "x-oa-account-id": "wos_user_bob"
      }

      const [
        bobStream,
        bobPrepare,
        bobTurn,
        bobTree,
        bobPty,
        bobPreview,
        bobHandoff,
        anonStream,
        mismatchPost
      ] = await Promise.all([
        fetch(`${baseUrl}/sessions/sess-alice-1/stream`, { headers: bobHeaders }),
        fetch(`${baseUrl}/sessions/sess-alice-1/prepare`, {
          method: "POST",
          headers: bobHeaders,
          body: JSON.stringify({ accountId: "wos_user_bob", repos: [] })
        }),
        fetch(`${baseUrl}/sessions/sess-alice-1/turn`, {
          method: "POST",
          headers: bobHeaders,
          body: JSON.stringify({ accountId: "wos_user_bob", task: "steal files" })
        }),
        fetch(`${baseUrl}/sessions/sess-alice-1/workspace/tree`, { headers: bobHeaders }),
        fetch(`${baseUrl}/sessions/sess-alice-1/pty`, {
          method: "POST",
          headers: bobHeaders,
          body: JSON.stringify({})
        }),
        fetch(`${baseUrl}/sessions/sess-alice-1/preview/servers`, { headers: bobHeaders }),
        fetch(`${baseUrl}/sessions/sess-alice-1/handoff/snapshot`, {
          method: "POST",
          headers: bobHeaders,
          body: JSON.stringify({ pushBranch: false })
        }),
        fetch(`${baseUrl}/sessions/sess-alice-1/stream`, {
          headers: { "x-oa-sandbox-token": token }
        }),
        fetch(`${baseUrl}/sessions/sess-alice-1/prepare`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-oa-sandbox-token": token,
            "x-oa-account-id": "wos_user_alice"
          },
          body: JSON.stringify({ accountId: "wos_user_bob", repos: [] })
        })
      ])

      expect(bobStream.status).toBe(403)
      expect(bobPrepare.status).toBe(403)
      expect(bobTurn.status).toBe(403)
      expect(bobTree.status).toBe(403)
      expect(bobPty.status).toBe(403)
      expect(bobPreview.status).toBe(403)
      expect(bobHandoff.status).toBe(403)
      expect(anonStream.status).toBe(403)
      expect(mismatchPost.status).toBe(403)

      // 4. Bob CANNOT hijack Alice's workspace via body.cwd pointing at sibling directory
      const bobEscape = await fetch(`${baseUrl}/sessions/sess-bob-1/prepare`, {
        method: "POST",
        headers: bobHeaders,
        body: JSON.stringify({
          accountId: "wos_user_bob",
          cwd: path.join(wsRoot, "sess-alice-1"),
          repos: []
        })
      })
      expect(bobEscape.status).toBe(200)
      const bobEscapeJson = (await bobEscape.json()) as { cwd: string }
      expect(bobEscapeJson.cwd).toBe(path.join(wsRoot, "sess-bob-1"))

      // 5. Alice's PTY receives isolated HOME/TMPDIR and ZERO bridge secrets
      const ptyRes = await fetch(`${baseUrl}/sessions/sess-alice-1/pty`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": token,
          "x-oa-account-id": "wos_user_alice"
        },
        body: JSON.stringify({ label: "iso-check" })
      })
      expect(ptyRes.status).toBe(201)
      const ptyJson = (await ptyRes.json()) as { terminal: { terminalId: string } }
      const tid = ptyJson.terminal.terminalId

      await fetch(`${baseUrl}/sessions/sess-alice-1/pty/${encodeURIComponent(tid)}/input`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-oa-sandbox-token": token,
          "x-oa-account-id": "wos_user_alice"
        },
        body: JSON.stringify({
          data: "printf 'ISO_HOME=%s ISO_TOK=%s ISO_INT=%s\\n' \"$HOME\" \"${OA_SANDBOX_BRIDGE_TOKEN:-NONE}\" \"${OA_CONVEX_INTERNAL_SECRET:-NONE}\"\n"
        })
      })

      let output = ""
      const pollDeadline = Date.now() + 8_000
      // arch-allow-timer: real OS PTY child process output synchronization
      while (Date.now() < pollDeadline && !output.includes("ISO_INT=NONE")) {
        const snapRes = await fetch(
          `${baseUrl}/sessions/sess-alice-1/pty/${encodeURIComponent(tid)}`,
          {
            headers: {
              "x-oa-sandbox-token": token,
              "x-oa-account-id": "wos_user_alice"
            }
          }
        )
        const snap = (await snapRes.json()) as { history?: string }
        output = snap.history ?? ""
        if (!output.includes("ISO_INT=NONE")) {
          // arch-allow-timer: bounded 150ms wait for real PTY shell stdout flush
          await new Promise((r) => setTimeout(r, 150))
        }
      }
      expect(output).toContain(`ISO_HOME=${path.join(homesRoot, "sess-alice-1")}`)
      expect(output).toContain("ISO_TOK=NONE")
      expect(output).toContain("ISO_INT=NONE")
      expect(output).not.toContain(token)
      expect(output).not.toContain("should-never-leak-internal-secret")

      await fetch(`${baseUrl}/sessions/sess-alice-1/pty/${encodeURIComponent(tid)}`, {
        method: "DELETE",
        headers: {
          "x-oa-sandbox-token": token,
          "x-oa-account-id": "wos_user_alice"
        }
      })
    } finally {
      if (child && child.exitCode === null) {
        child.kill("SIGKILL")
      }
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)

  it.effect("Convex projectWorkspace & conversations block cross-tenant conversation hijack via externalId collisions", () =>
    Effect.gen(function* () {
      const testConfect = yield* TestConfect
      const alice = testConfect.withIdentity({
        subject: "wos_user_alice_iso",
        issuer: "https://openagents.com",
        email: "alice-iso@openagents.com",
        sid: "sid_alice_iso",
        tokenIdentifier: "https://openagents.com|wos_user_alice_iso"
      })
      const bob = testConfect.withIdentity({
        subject: "wos_user_bob_iso",
        issuer: "https://openagents.com",
        email: "bob-iso@openagents.com",
        sid: "sid_bob_iso",
        tokenIdentifier: "https://openagents.com|wos_user_bob_iso"
      })

      // 1. Alice creates a private personal conversation + her own project & thread
      yield* alice.mutation(refs.public.conversations.ensure, {
        externalId: "conv-alice-private-1",
        title: "Alice Private Secrets",
        workspace: "/workspace/conv-alice-private-1"
      })

      const aliceProject = yield* alice.mutation(refs.public.projects.upsert, {
        name: "Alice Private Project",
        goal: "Only Alice",
        repos: [{ slug: "acme/alice-repo", ref: "main" }]
      })
      const aliceThread = yield* alice.mutation(refs.public.projectWorkspace.spawnThread, {
        projectId: aliceProject.projectId,
        externalId: "conv-alice-thread-1",
        title: "Alice Feature Thread",
        triageState: "working"
      })
      expect(aliceThread.externalId).toBe("conv-alice-thread-1")

      // 2. Bob creates his own project and tries to hijack Alice's private conversation by externalId
      const bobProject = yield* bob.mutation(refs.public.projects.upsert, {
        name: "Bob Project",
        goal: "Attacker project",
        repos: [{ slug: "acme/bob-repo", ref: "main" }]
      })

      const hijackPersonal = yield* bob
        .mutation(refs.public.projectWorkspace.spawnThread, {
          projectId: bobProject.projectId,
          externalId: "conv-alice-private-1",
          title: "Hijack Attempt"
        })
        .pipe(Effect.exit)
      expect(hijackPersonal._tag).toBe("Failure")

      // 3. Bob also cannot hijack Alice's existing project thread conversation
      const hijackProjectThread = yield* bob
        .mutation(refs.public.projectWorkspace.spawnThread, {
          projectId: bobProject.projectId,
          externalId: "conv-alice-thread-1",
          title: "Hijack Project Thread"
        })
        .pipe(Effect.exit)
      expect(hijackProjectThread._tag).toBe("Failure")

      // 4. Bob cannot update Alice's thread or ensure Alice's coordinator
      const bobUpdateAliceThread = yield* bob
        .mutation(refs.public.projectWorkspace.updateThreadState, {
          projectId: aliceProject.projectId,
          conversationId: "conv-alice-thread-1",
          title: "Pwned"
        })
        .pipe(Effect.exit)
      expect(bobUpdateAliceThread._tag).toBe("Failure")

      const bobCoordinatorAlice = yield* bob
        .mutation(refs.public.projectWorkspace.ensureCoordinator, {
          projectId: aliceProject.projectId
        })
        .pipe(Effect.exit)
      expect(bobCoordinatorAlice._tag).toBe("Failure")

      // 5. Bob inserting a merged PR in Bob's project referencing Alice's thread externalId
      // MUST NOT mutate Alice's thread triage state!
      yield* bob.mutation(refs.public.projectWorkspace.upsertPullRequest, {
        projectId: bobProject.projectId,
        conversationId: "conv-alice-thread-1",
        repoSlug: "acme/bob-repo",
        prNumber: 999,
        title: "Cross-project PR probe",
        status: "merged"
      })
      const aliceWs = yield* alice.query(refs.public.projectWorkspace.getWorkspace, {
        projectId: aliceProject.projectId
      })
      const aliceThrAfter = aliceWs?.threads.find((t) => t.externalId === "conv-alice-thread-1")
      expect(aliceThrAfter?.triageState).toBe("working")

      // 6. Verify Alice's private conversation is completely untouched and unreadable by Bob
      const aliceConv = yield* alice.query(refs.public.conversations.get, {
        externalId: "conv-alice-private-1"
      })
      expect(aliceConv).not.toBeNull()
      expect(aliceConv!.accountId).toBe("wos_user_alice_iso")
      expect(aliceConv!.projectId).toBeUndefined()

      const bobReadAlice = yield* bob.query(refs.public.conversations.get, {
        externalId: "conv-alice-private-1"
      })
      expect(bobReadAlice).toBeNull()

      // 7. Bob cannot auto-settle Alice's conversation via autoSettleForMergedPrInternal
      const settleAttempt = yield* testConfect.mutation(
        refs.internal.conversations.autoSettleForMergedPrInternal,
        {
          accountId: "wos_user_bob_iso",
          conversationId: "conv-alice-private-1"
        }
      )
      expect(settleAttempt.settledCount).toBe(0)
    }).pipe(Effect.provide(TestConfect_.layer(confectSchema, convexSchema, confectModules)))
  )
})
