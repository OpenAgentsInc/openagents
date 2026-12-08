import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  admitMachineIo,
  admitMachineProfile,
  admitMachineSalvage,
  applyUnifiedDiffInMemory,
  decideMachineShutdownDance,
  isValidMachineImageDigest,
  isValidMachineSlug,
  normalizeConfinedRelativePath
} from "@openagentsinc/shared/workspace-machines.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { McpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceMachineService } from "../server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

describe("Foundation 7 (#14494): Unified Hybrid Machines (openagents.machine.*), 45s Slice Heartbeats & Disk Salvage", () => {
  it("mirrors #authority workspace-machine-policy.coax lifecycle, Shutdown Dance, salvage, and atomic patch rules", () => {
    expect(isValidMachineSlug("dev_vm-01")).toBe(true)
    expect(isValidMachineSlug("a")).toBe(false)
    expect(isValidMachineSlug("BadSlug")).toBe(false)
    expect(
      isValidMachineImageDigest(
        "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
      )
    ).toBe(true)
    expect(isValidMachineImageDigest("sha256:short")).toBe(false)

    expect(
      admitMachineProfile({
        backendKind: "gpu_worker",
        vcpu: 8,
        memoryMib: 32_768,
        idleTimeoutSec: 300,
        maxRunSec: 7_200
      })
    ).toBe(true)
    expect(
      admitMachineProfile({
        backendKind: "cloud_sandbox",
        vcpu: 2,
        memoryMib: 1_024,
        idleTimeoutSec: 600,
        maxRunSec: 300
      })
    ).toBe(false)

    expect(admitMachineIo({ opKind: "exec", payloadBytes: 120, timeoutSec: 120 })).toBe(true)
    expect(admitMachineIo({ opKind: "exec", payloadBytes: 120, timeoutSec: 121 })).toBe(false)
    expect(normalizeConfinedRelativePath("../etc/passwd").ok).toBe(false)
    expect(normalizeConfinedRelativePath("/abs/path").ok).toBe(false)
    expect(normalizeConfinedRelativePath("src/index.ts")).toEqual({
      ok: true,
      path: "src/index.ts"
    })

    expect(
      decideMachineShutdownDance({
        force: false,
        activePidAlive: true,
        inFlightExecCount: 0,
        idleStopEnabled: true,
        idleElapsedSec: 1_000,
        idleTimeoutSec: 300,
        runElapsedSec: 500,
        maxRunSec: 3_600
      })
    ).toBe("refuse_busy_pid")

    expect(
      admitMachineSalvage({
        timedOut: true,
        dirtyFileCount: 2,
        totalSalvageBytes: 4_096
      })
    ).toBe(true)

    const memFiles = new Map<string, string | null>([["src/app.ts", "const x = 1\nconst y = 2\n"]])
    const applied = applyUnifiedDiffInMemory(
      memFiles,
      [
        "--- a/src/app.ts",
        "+++ b/src/app.ts",
        "@@ -1,2 +1,2 @@",
        " const x = 1",
        "-const y = 2",
        "+const y = 42",
        "--- /dev/null",
        "+++ b/src/new.ts",
        "@@ -0,0 +1,1 @@",
        "+export const z = 99"
      ].join("\n")
    )
    expect(applied.ok).toBe(true)
    if (applied.ok) {
      expect(applied.updatedFiles.get("src/app.ts")).toBe("const x = 1\nconst y = 42\n")
      expect(applied.updatedFiles.get("src/new.ts")).toBe("export const z = 99\n")
    }
  })

  it("enforces sanitized exec, atomic apply_patch rollback, 45s Shutdown Dance, auto_wake, timeout disk salvage, and cold-restart snapshot cloning", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-f7-mach-"))
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    const machineStorage = path.join(tmpDir, "machines")
    const prevSecret = process.env["OPENAI_API_KEY"]
    process.env["OPENAI_API_KEY"] = "sk-host-secret-must-never-leak-into-machine-exec"

    const secret = "foundation-7-machine-secret-0123456789!"
    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )

    const bootInstance = async () => {
      const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })
      const storeCtx = await Effect.runPromise(
        Effect.scoped(Layer.build(SessionEventStore.layerMemory))
      )
      const storeInstance = Context.get(storeCtx, SessionEventStore)
      const actionInvoke = ActionInvokeService.makeMemory({ persistence })
      WorkloadGovernanceService.makeMemory({ actionInvoke })
      WorkspaceMachineService.makeMemory({
        actionInvoke,
        storageRoot: machineStorage,
        persistence
      })

      const auth = Auth.make({
        mode: "required",
        sessionSecret: secret,
        apiTokens: new Map(),
        defaultDevAccount: "acct_dev"
      })
      const baseStores = Layer.mergeAll(
        Layer.succeed(Auth, auth),
        Layer.succeed(SessionEventStore, storeInstance),
        Layer.succeed(ActionInvokeService, actionInvoke),
        WorkerBackend.layerUnattached(),
        DesktopHostHub.layerMemory,
        WorkspaceService.layerFromEnv
      )
      const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
      const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(controlPlane))
      const serverLayer = Layer.mergeAll(
        ActionInvokeRoutes,
        McpHttpRoutes,
        HttpServer.layerServices
      ).pipe(
        Layer.provide(Layer.mergeAll(controlPlane, bridgeLayer)),
        Layer.provide(HttpServer.layerServices)
      )

      const { handler, dispose } = HttpRouter.toWebHandler(serverLayer)
      const server = http.createServer(async (req, res) => {
        const chunks: Array<Buffer> = []
        for await (const c of req) chunks.push(Buffer.from(c))
        const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
        const addr = server.address() as { port: number }
        const init: RequestInit = {
          method: req.method ?? "GET",
          headers: req.headers as Record<string, string>,
          ...(req.method !== "GET" && req.method !== "HEAD" && body !== undefined
            ? { body: new Uint8Array(body) }
            : {})
        }
        const webRes = await handler(
          new Request(`http://127.0.0.1:${addr.port}${req.url || "/"}`, init)
        )
        res.statusCode = webRes.status
        webRes.headers.forEach((v, k) => res.setHeader(k, v))
        res.end(Buffer.from(await webRes.arrayBuffer()))
      })
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
      const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

      const invoke = async (action: string, input: Record<string, unknown> = {}) => {
        const r = await fetch(`${origin}/api/v1/invoke`, {
          method: "POST",
          headers: { authorization: `Bearer ${aliceToken}`, "content-type": "application/json" },
          body: JSON.stringify({
            action,
            scope: "project",
            scope_id: "proj_factory",
            input,
            options: { version: 1 }
          }),
          signal: AbortSignal.timeout(15_000)
        })
        return { status: r.status, body: (await r.json()) as Record<string, any> }
      }

      return {
        invoke,
        shutdown: async () => {
          await new Promise<void>((r) => server.close(() => r()))
          await dispose()
          persistence.close()
        }
      }
    }

    try {
      const inst1 = await bootInstance()
      let snapshotId = ""
      let salvageId = ""

      try {
        // 1. Import digest-pinned image & provision machine (zero host paths leaked)
        const imported = await inst1.invoke("openagents.machine_image.import", {
          name: "ubuntu-coder-base",
          digest: "sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
        })
        expect(imported.status).toBe(200)
        const imageId = imported.body.result.image.image_id as string

        const created = await inst1.invoke("openagents.machine.create", {
          slug: "coder-box",
          backend_kind: "cloud_sandbox",
          image_id: imageId,
          vcpu: 4,
          memory_mib: 8_192,
          auto_wake: true
        })
        expect(created.status).toBe(200)
        expect(JSON.stringify(created.body)).not.toContain(tmpDir)

        // 2. Write file, apply multi-file patch, and verify atomic rollback on bad hunk
        await inst1.invoke("openagents.machine.write_bytes", {
          machine: "coder-box",
          path: "src/math.ts",
          text: "export const add = (a: number, b: number) => a + b\n"
        })

        const goodPatch = await inst1.invoke("openagents.machine.apply_patch", {
          machine: "coder-box",
          patch: [
            "--- a/src/math.ts",
            "+++ b/src/math.ts",
            "@@ -1,1 +1,2 @@",
            " export const add = (a: number, b: number) => a + b",
            "+export const mul = (a: number, b: number) => a * b",
            "--- /dev/null",
            "+++ b/README.md",
            "@@ -0,0 +1,1 @@",
            "+# Factory Repo"
          ].join("\n")
        })
        expect(goodPatch.status).toBe(200)

        // Bad second hunk -> FIRST file must NOT be mutated (atomic rollback!)
        const badPatch = await inst1.invoke("openagents.machine.apply_patch", {
          machine: "coder-box",
          patch: [
            "--- a/README.md",
            "+++ b/README.md",
            "@@ -1,1 +1,2 @@",
            " # Factory Repo",
            "+Should be rolled back!",
            "--- a/src/math.ts",
            "+++ b/src/math.ts",
            "@@ -1,1 +1,1 @@",
            "-WRONG_CONTEXT_LINE",
            "+BROKEN"
          ].join("\n")
        })
        expect(badPatch.status).toBe(409)
        const readmeAfterRollback = await inst1.invoke("openagents.machine.read_bytes", {
          machine: "coder-box",
          path: "README.md"
        })
        expect(readmeAfterRollback.body.result.text).toBe("# Factory Repo\n")

        // 3. Sanitized exec: zero host OPENAI_API_KEY secret leaked
        const envCheck = await inst1.invoke("openagents.machine.exec", {
          machine: "coder-box",
          command: 'printf "%s" "${OPENAI_API_KEY:-CLEAN_NO_SECRET}"'
        })
        expect(envCheck.status).toBe(200)
        expect(envCheck.body.result.stdout).toBe("CLEAN_NO_SECRET")

        // 4. 45s Slice Heartbeat & Shutdown Dance: stop refused while PID alive, succeeds when cleared, auto_wake on exec
        const hbBusy = await inst1.invoke("openagents.machine.heartbeat", {
          machine: "coder-box",
          slice_id: "slice_45s_live",
          active_pid_alive: true
        })
        expect(hbBusy.body.result.shutdown_dance_decision).toBe("refuse_busy_pid")

        const refusedStop = await inst1.invoke("openagents.machine.stop", {
          machine: "coder-box"
        })
        expect(refusedStop.status).toBe(409)
        expect(refusedStop.body.error.code).toBe("machine_busy")

        await inst1.invoke("openagents.machine.heartbeat", {
          machine: "coder-box",
          active_pid_alive: false
        })
        const cleanStop = await inst1.invoke("openagents.machine.stop", {
          machine: "coder-box"
        })
        expect(cleanStop.status).toBe(200)
        expect(cleanStop.body.result.machine.state).toBe("stopped")

        const wokeExec = await inst1.invoke("openagents.machine.exec", {
          machine: "coder-box",
          command: "cat README.md"
        })
        expect(wokeExec.status).toBe(200)
        expect(wokeExec.body.result.auto_woke).toBe(true)
        expect(wokeExec.body.result.stdout).toBe("# Factory Repo\n")

        // 5. Snapshot before timeout salvage
        const snapped = await inst1.invoke("openagents.machine.snapshot", {
          machine: "coder-box",
          label: "golden-v1"
        })
        expect(snapped.status).toBe(200)
        snapshotId = snapped.body.result.snapshot.snapshot_id as string

        // 6. Turn-timeout Disk Salvage: write dirty files then exceed slice deadline!
        const timedOutExec = await inst1.invoke("openagents.machine.exec", {
          machine: "coder-box",
          command: 'printf "salvaged progress" > wip_fix.txt && sleep 5',
          timeout_seconds: 1,
          timeout_ms_for_test: 120
        })
        expect(timedOutExec.status).toBe(200)
        expect(timedOutExec.body.result.timed_out).toBe(true)
        salvageId = timedOutExec.body.result.salvage_id as string
        expect(salvageId).toMatch(/^salvage_/)
      } finally {
        await inst1.shutdown()
      }

      // 7. Cold SQLite WAL restart: retrieve salvage bundle & clone new machine from snapshot!
      const inst2 = await bootInstance()
      try {
        const salvaged = await inst2.invoke("openagents.machine.get_salvage", {
          salvage_id: salvageId
        })
        expect(salvaged.status).toBe(200)
        expect(salvaged.body.result.salvage.files).toEqual([
          expect.objectContaining({
            path: "wip_fix.txt",
            kind: "added",
            preview_text: "salvaged progress"
          })
        ])

        const cloned = await inst2.invoke("openagents.machine.create", {
          slug: "byo-clone",
          backend_kind: "byo_host",
          enrolled_host_id: "host_mac_studio_1",
          from_snapshot_id: snapshotId
        })
        expect(cloned.status).toBe(200)
        const clonedMath = await inst2.invoke("openagents.machine.read_bytes", {
          machine: "byo-clone",
          path: "src/math.ts"
        })
        expect(clonedMath.body.result.text).toContain("export const mul")
      } finally {
        await inst2.shutdown()
      }
    } finally {
      if (prevSecret === undefined) delete process.env["OPENAI_API_KEY"]
      else process.env["OPENAI_API_KEY"] = prevSecret
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
