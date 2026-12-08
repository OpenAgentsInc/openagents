import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  admitFileAccess,
  admitFileWriteLease,
  classifyTelemetryStatus,
  computeTelemetryLatencyBin,
  mergeHistogramSlices,
  parseKnowledgePath
} from "@openagentsinc/shared/workspace-knowledge-telemetry.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../server/WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "../server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

describe("Foundation 9 (#14496): Unified Versioned Knowledge Tree (openagents.file.*, openagents.kb.search) & 24-Bin Histograms", () => {
  it("mirrors #authority workspace-knowledge-telemetry-policy.coax path isolation, lease fencing, and 24-bin log2 histogram math", () => {
    const pWs = parseKnowledgePath("/workspace/docs/runbook.md")
    expect(pWs.ok && pWs.value.rootKind === "workspace").toBe(true)
    const pPriv = parseKnowledgePath("/private/users/acct_alice/notes.md")
    expect(pPriv.ok && pPriv.value.ownerAccountId === "acct_alice").toBe(true)
    expect(parseKnowledgePath("/workspace/../etc/passwd").ok).toBe(false)
    expect(parseKnowledgePath("/unknown/foo.md").ok).toBe(false)

    expect(
      admitFileAccess({ rootKind: "private", isOwner: false, isProtected: false })
    ).toBe("hidden_404")
    expect(
      admitFileAccess({ rootKind: "private", isOwner: true, isProtected: true })
    ).toBe("ok")

    expect(
      admitFileWriteLease({
        hasActiveLease: true,
        leaseExpired: false,
        callerHoldsLease: false,
        byteLen: 128
      })
    ).toBe("lease_held")

    expect(classifyTelemetryStatus(200)).toBe("ok_2xx_3xx")
    expect(classifyTelemetryStatus(404)).toBe("client_4xx")
    expect(classifyTelemetryStatus(503)).toBe("server_5xx")
    expect(computeTelemetryLatencyBin(1)).toBe(0)
    expect(computeTelemetryLatencyBin(2)).toBe(1)
    expect(computeTelemetryLatencyBin(45)).toBe(6) // <= 64ms

    const b1 = Array.from({ length: 24 }, () => 0)
    b1[2] = 5 // <= 4ms
    b1[6] = 4 // <= 64ms
    const b5 = Array.from({ length: 24 }, () => 0)
    b5[10] = 1 // <= 1024ms (5xx)
    const merged = mergeHistogramSlices([
      { binsOk: b1, bins4xx: Array.from({ length: 24 }, () => 0), bins5xx: b5, maxDurationMs: 980 }
    ])
    expect(merged.total_count).toBe(10)
    expect(merged.count_ok).toBe(9)
    expect(merged.count_5xx).toBe(1)
    expect(merged.rate_5xx_bps).toBe(1000)
    expect(merged.p50_ms).toBe(4)
    expect(merged.p90_ms).toBe(64)
    expect(merged.p95_ms).toBe(1024)
  })

  it("enforces /private fail-closed isolation, single-writer version_lease holds, ACL-before-rank kb.search, and automatic 24-bin span aggregation across cold restarts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-f9-kb-"))
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    const machDir = path.join(tmpDir, "machines")
    const secret = "foundation-9-kb-telemetry-secret-01234567!"

    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )
    const bobToken = signSessionToken(
      { accountId: "acct_bob", kind: "person", label: "Bob", email: "bob@openagents.com" },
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
      WorkspaceMachineService.makeMemory({ actionInvoke, storageRoot: machDir, persistence })
      WorkspaceKnowledgeAndTelemetryService.makeMemory({ actionInvoke, persistence })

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
      const serverLayer = Layer.mergeAll(ActionInvokeRoutes, HttpServer.layerServices).pipe(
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

      const invokeAs = async (bearer: string, action: string, input: Record<string, unknown> = {}) => {
        const r = await fetch(`${origin}/api/v1/invoke`, {
          method: "POST",
          headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
          body: JSON.stringify({
            action,
            scope: "project",
            scope_id: "proj_kb",
            input,
            options: { version: 1 }
          }),
          signal: AbortSignal.timeout(10_000)
        })
        return { status: r.status, body: (await r.json()) as Record<string, any> }
      }

      return {
        invokeAs,
        shutdown: async () => {
          await new Promise<void>((r) => server.close(() => r()))
          await dispose()
          persistence.close()
        }
      }
    }

    try {
      const inst1 = await bootInstance()
      try {
        // 1. Alice writes /workspace, /shared, and /private/users/acct_alice files + tags a machine
        const w1 = await inst1.invokeAs(aliceToken, "openagents.file.write", {
          path: "/workspace/ci/PLAYBOOK.md",
          text: "# Refinery CI Runbook\nAlways run prepush replay before merge.",
          provenance: { function_id: "fn_sync_1", run_id: "fnrun_99" }
        })
        expect(w1.status).toBe(200)
        expect(w1.body.result.version).toBe(1)

        await inst1.invokeAs(aliceToken, "openagents.file.write", {
          path: "/shared/architecture/SLOs.md",
          text: "Gateway P95 target <= 120ms across refinery hops."
        })

        await inst1.invokeAs(aliceToken, "openagents.file.write", {
          path: "/private/users/acct_alice/canary-notes.md",
          text: "Private refinery token rotation checklist for Alice only."
        })

        const mach = await inst1.invokeAs(aliceToken, "openagents.machine.create", {
          slug: "refinery-runner"
        })
        await inst1.invokeAs(aliceToken, "openagents.tag.assign", {
          tag: "sys:refinery",
          targets: [{ resource_type: "machine", resource_id: mach.body.result.machine.machine_id }]
        })

        // 2. Bob gets 404 on Alice's /private file and NEVER sees it in kb.search!
        const bobReadPriv = await inst1.invokeAs(bobToken, "openagents.file.read", {
          path: "/private/users/acct_alice/canary-notes.md"
        })
        expect(bobReadPriv.status).toBe(404)

        const bobSearch = await inst1.invokeAs(bobToken, "openagents.kb.search", {
          query: "refinery"
        })
        expect(bobSearch.status).toBe(200)
        const bobTitles = (bobSearch.body.result.results as Array<any>).map((r) => r.title)
        expect(bobTitles).toContain("/workspace/ci/PLAYBOOK.md")
        expect(bobTitles).toContain("/shared/architecture/SLOs.md")
        expect(bobTitles).toContain("refinery-runner")
        expect(bobTitles).not.toContain("/private/users/acct_alice/canary-notes.md")

        // Alice DOES see her own /private file in kb.search!
        const aliceSearch = await inst1.invokeAs(aliceToken, "openagents.kb.search", {
          query: "refinery"
        })
        const aliceTitles = (aliceSearch.body.result.results as Array<any>).map((r) => r.title)
        expect(aliceTitles).toContain("/private/users/acct_alice/canary-notes.md")

        // 3. Single-writer version_lease blocks concurrent unleased writes (409 lease_held)!
        const lease = await inst1.invokeAs(aliceToken, "openagents.file.acquire_lease", {
          path: "/workspace/ci/PLAYBOOK.md",
          ttl_seconds: 300
        })
        expect(lease.status).toBe(200)
        const leaseId = lease.body.result.lease_id as string

        const bobBlockedWrite = await inst1.invokeAs(bobToken, "openagents.file.write", {
          path: "/workspace/ci/PLAYBOOK.md",
          text: "Concurrent clobber attempt"
        })
        expect(bobBlockedWrite.status).toBe(409)
        expect(bobBlockedWrite.body.error.code).toBe("lease_held")

        const aliceLeasedWrite = await inst1.invokeAs(aliceToken, "openagents.file.write", {
          path: "/workspace/ci/PLAYBOOK.md",
          lease_id: leaseId,
          release_lease: true,
          text: "# Refinery CI Runbook v2\nUpdated safely under version_lease."
        })
        expect(aliceLeasedWrite.status).toBe(200)
        expect(aliceLeasedWrite.body.result.version).toBe(2)

        const versions = await inst1.invokeAs(aliceToken, "openagents.file.versions", {
          path: "/workspace/ci/PLAYBOOK.md"
        })
        expect(versions.body.result.versions).toHaveLength(2)
        expect(versions.body.result.versions[0].provenance).toEqual({
          function_id: "fn_sync_1",
          run_id: "fnrun_99"
        })

        // 4. Record explicit cross-hop spans + automatic action_bus spans!
        await inst1.invokeAs(aliceToken, "openagents.telemetry.record_span", {
          hop_kind: "http",
          duration_ms: 18,
          http_status: 200
        })
        await inst1.invokeAs(aliceToken, "openagents.telemetry.record_span", {
          hop_kind: "http",
          duration_ms: 420,
          http_status: 502
        })
      } finally {
        await inst1.shutdown()
      }

      // 5. Cold SQLite WAL restart: versioned files + 24-bin histograms persist cleanly!
      const inst2 = await bootInstance()
      try {
        const v1Read = await inst2.invokeAs(aliceToken, "openagents.file.read", {
          path: "/workspace/ci/PLAYBOOK.md",
          version: 1
        })
        expect(v1Read.body.result.text).toContain("Always run prepush replay")

        const httpTelem = await inst2.invokeAs(aliceToken, "openagents.telemetry.query_aggregate", {
          hop_kind: "http"
        })
        expect(httpTelem.status).toBe(200)
        expect(httpTelem.body.result.total_count).toBe(2)
        expect(httpTelem.body.result.count_ok).toBe(1)
        expect(httpTelem.body.result.count_5xx).toBe(1)
        expect(httpTelem.body.result.rate_5xx_bps).toBe(5000)

        const allTelem = await inst2.invokeAs(aliceToken, "openagents.telemetry.query_aggregate", {})
        // Includes automatic action_bus + machine spans recorded during inst1 + inst2!
        expect(allTelem.body.result.total_count).toBeGreaterThanOrEqual(12)
        expect(allTelem.body.result.count_4xx).toBeGreaterThanOrEqual(2) // 404 private + 409 lease_held
      } finally {
        await inst2.shutdown()
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
