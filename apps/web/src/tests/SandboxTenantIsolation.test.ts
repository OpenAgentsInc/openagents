import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { bootMigratedEffuseDeps } from "../server/domains/d2-d3-e2ee-conversations/index.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import {
  buildSessionIsolationEnv,
  SessionIsolationManager,
  SessionTenantConflictError
} from "../sandbox/session-isolation.ts"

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
  it("SessionIsolationManager allocates unique UIDs, enforces 0700 dirs, persists immutable account ownership, and reaps cleanly", async () => {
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

      const s1 = await mgr.ensureSession("sess-alpha", { accountId: "wos_user_alice" })
      const s2 = await mgr.ensureSession("sess-beta", { accountId: "wos_user_bob" })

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
      await expect(mgr.bindAccount("sess-alpha", "wos_user_alice")).resolves.toBeUndefined()
      await expect(mgr.bindAccount("sess-alpha", "wos_user_bob")).rejects.toThrow(SessionTenantConflictError)
      expect((await mgr.checkAccountAccess("sess-alpha", "wos_user_bob")).ok).toBe(false)
      expect((await mgr.checkAccountAccess("sess-alpha", "", { requireAccountWhenBound: true })).ok).toBe(false)
      expect((await mgr.checkAccountAccess("sess-alpha", "wos_user_alice", { requireAccountWhenBound: true })).ok).toBe(true)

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
      expect(await mgrRestarted.getOwnerAccount("sess-alpha")).toBe("wos_user_alice")
      expect((await mgrRestarted.checkAccountAccess("sess-alpha", "wos_user_bob")).ok).toBe(false)

      // Pool exhaustion throws cleanly when all 2 UIDs are in use
      await expect(mgr.ensureSession("sess-gamma", { accountId: "wos_user_charlie" })).rejects.toThrow(/exhausted/i)

      // Reaping releases UID slot and wipes dirs + meta
      await mgr.reapSession("sess-alpha")
      expect(fs.existsSync(s1.cwd)).toBe(false)
      expect(fs.existsSync(s1.homeDir)).toBe(false)
      expect(fs.existsSync(s1.tmpDir)).toBe(false)
      expect(await mgr.getOwnerAccount("sess-alpha")).toBe("")

      const s3 = await mgr.ensureSession("sess-gamma", { accountId: "wos_user_charlie" })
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

  it("live sandbox bridge enforces immutable account binding across all routes and blocks cwd sibling escapes", async () => {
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
          OA_API_URL: "",
          OA_CLOUD_SYNC_URL: "",
          OA_CLOUD_SYNC_TOKEN: "",
          CONVEX_URL: "",
          CONVEX_DEPLOY_KEY: "",
          OA_CONVEX_INTERNAL_SECRET: "should-never-leak-internal-secret"
        },
        stdio: ["pipe", "pipe", "pipe"]
      })

      await waitForBridgeReady(baseUrl, token)

      // 1. Health reports tenantIsolation & cloudSyncEnabled: false
      const healthRes = await fetch(`${baseUrl}/health`, {
        headers: { "x-oa-sandbox-token": token }
      })
      expect(healthRes.status).toBe(200)
      const health = (await healthRes.json()) as Record<string, unknown>
      expect(health["cloudSyncEnabled"]).toBe(false)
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
    } finally {
      if (child && child.exitCode === null) {
        child.kill("SIGKILL")
      }
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)

  it("Effuse SQL SessionEventStore blocks cross-tenant conversation read/write/delete collisions across externalId", async () => {
    const booted = await Effect.runPromise(
      bootMigratedEffuseDeps({ dialect: "sqlite", writeUrl: "sqlite://:memory:" })
    )
    const { db, blobRegistry, closeAll } = booted
    try {
      const store = SessionEventStore.makeEffuseDb({ db, blobRegistry })

      await Effect.runPromise(
        Effect.gen(function* () {
          const created = yield* store.ensureConversation(
            "wos_user_alice_iso",
            "conv-alice-private-1",
            {
              title: "Alice Private Secrets",
              workspace: "/workspace/conv-alice-private-1"
            }
          )
          expect(created.id).toBe("conv-alice-private-1")
          expect(created.title).toBe("Alice Private Secrets")

          const aliceConv = yield* store.getConversation("wos_user_alice_iso", "conv-alice-private-1")
          expect(aliceConv).not.toBeNull()
          expect(aliceConv?.title).toBe("Alice Private Secrets")

          const bobReadAlice = yield* store.getConversation(
            "wos_user_bob_iso",
            "conv-alice-private-1"
          )
          expect(bobReadAlice).toBeNull()

          const bobDelete = yield* store.deleteConversation(
            "wos_user_bob_iso",
            "conv-alice-private-1"
          )
          expect(bobDelete.deleted).toBe(false)

          const stillIntact = yield* store.getConversation(
            "wos_user_alice_iso",
            "conv-alice-private-1"
          )
          expect(stillIntact?.title).toBe("Alice Private Secrets")
        })
      )
    } finally {
      await Effect.runPromise(closeAll)
    }
  })
})
