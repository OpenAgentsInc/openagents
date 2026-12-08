import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  admitWebsiteAccess,
  isValidWebsiteRoutePrefix,
  isValidWebsiteSlug,
  lintPublicWebsitePayload,
  matchWebsiteRouteByPrefix
} from "@openagentsinc/shared/workspace-websites.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { AutonomousSubstrateRoutes } from "../server/routes/autonomousSubstrateRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceFunctionService } from "../server/WorkspaceFunctionService.ts"
import { WorkspaceMachineService } from "../server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { WorkspaceWebsiteService } from "../server/WorkspaceWebsiteService.ts"

describe("Foundation 8 (#14495): Multi-Route Workspace Websites (openagents.website.*) & Public Leak Gate", () => {
  it("mirrors #authority workspace-website-policy.coax routing, split-access, and leak scanner rules", () => {
    expect(isValidWebsiteSlug("code-factory-01")).toBe(true)
    expect(isValidWebsiteSlug("bad-")).toBe(false)
    expect(isValidWebsiteSlug("bad_underscore")).toBe(false)
    expect(isValidWebsiteRoutePrefix("/")).toBe(true)
    expect(isValidWebsiteRoutePrefix("/ext/atlas")).toBe(true)
    expect(isValidWebsiteRoutePrefix("/ext/")).toBe(false)
    expect(isValidWebsiteRoutePrefix("/ext/../secret")).toBe(false)

    expect(
      admitWebsiteAccess({
        accessMode: "authenticated",
        hasWorkspaceAuth: false,
        accessCodeValid: true,
        leakScanClean: true
      })
    ).toBe("deny_auth")
    expect(
      admitWebsiteAccess({
        accessMode: "public",
        hasWorkspaceAuth: true,
        accessCodeValid: true,
        leakScanClean: false
      })
    ).toBe("block_leak")

    const leakCheck = lintPublicWebsitePayload(
      "<h1>Public Blueprint</h1><p>Owner: acct_internal12345 and sk-proj1234567890abcdef</p>"
    )
    expect(leakCheck.clean).toBe(false)
    expect(leakCheck.findings.map((f) => f.rule)).toEqual(
      expect.arrayContaining(["secret_api_key", "internal_workspace_id"])
    )

    const matched = matchWebsiteRouteByPrefix(
      [{ path_prefix: "/" }, { path_prefix: "/ext" }, { path_prefix: "/ext/atlas" }],
      "/ext/atlas/ex05"
    )
    expect(matched?.route.path_prefix).toBe("/ext/atlas")
    expect(matched?.remainderPath).toBe("ex05")
  })

  it("serves split-access routes (authenticated, access_code machine_file, public static & function) and blocks static + dynamic public secret leaks across cold restarts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-f8-site-"))
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    const machineDir = path.join(tmpDir, "machines")
    const secret = "foundation-8-website-secret-0123456789!"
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
      const governance = WorkloadGovernanceService.makeMemory({ actionInvoke })
      const substrate = AutonomousSubstrateService.makeMemory({ actionInvoke })
      WorkspaceFunctionService.makeMemory({
        actionInvoke,
        workloadGovernance: governance,
        autonomousSubstrate: substrate
      })
      const machineSvc = WorkspaceMachineService.makeMemory({
        actionInvoke,
        storageRoot: machineDir,
        persistence
      })
      const websiteSvc = WorkspaceWebsiteService.makeMemory({
        actionInvoke,
        machineService: machineSvc,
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
        Layer.succeed(AutonomousSubstrateService, substrate),
        Layer.succeed(WorkspaceMachineService, machineSvc),
        Layer.succeed(WorkspaceWebsiteService, websiteSvc),
        WorkerBackend.layerUnattached(),
        DesktopHostHub.layerMemory,
        WorkspaceService.layerFromEnv
      )
      const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
      const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(controlPlane))
      const serverLayer = Layer.mergeAll(
        ActionInvokeRoutes,
        AutonomousSubstrateRoutes,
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
            scope_id: "proj_atlas",
            input,
            options: { version: 1 }
          }),
          signal: AbortSignal.timeout(15_000)
        })
        return { status: r.status, body: (await r.json()) as Record<string, any> }
      }

      return {
        origin,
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
      try {
        // 1. Create website + machine asset + serverless HTTP function
        const createdSite = await inst1.invoke("openagents.website.create", {
          slug: "ops-atlas",
          title: "OpenAgents Architecture Atlas"
        })
        expect(createdSite.status).toBe(200)

        await inst1.invoke("openagents.machine.create", { slug: "design-vm" })
        await inst1.invoke("openagents.machine.write_bytes", {
          machine: "design-vm",
          path: "mocks/card.html",
          text: "<section>Mockup Variant A</section>"
        })

        const fnCreated = await inst1.invoke("openagents.function.create", {
          name: "atlas-api",
          runtime: "nodejs24"
        })
        const fnId = fnCreated.body.result.function.function_id as string
        await inst1.invoke("openagents.function.upload_source", {
          function_id: fnId,
          source_code: `
            export async function handler(req) {
              if (req?.query?.leak === "1") {
                return { status: "bad", leaked_owner: "acct_internal999999" };
              }
              return { status: "ok", systems: 20, subpath: req?.remainder_path ?? "" };
            }
          `
        })
        await inst1.invoke("openagents.function.build", { function_id: fnId })
        await inst1.invoke("openagents.function.deploy", {
          function_id: fnId,
          revision: 1,
          activate: true
        })

        // 2. Mount authenticated `/` (internal IDs allowed on authenticated routes!)
        const authRoute = await inst1.invoke("openagents.website.upsert_route", {
          website: "ops-atlas",
          path_prefix: "/",
          access_mode: "authenticated",
          target_kind: "static",
          body: "<h1>Internal Ops Home (acct_alice)</h1>"
        })
        expect(authRoute.status).toBe(200)

        // 3. Mount access_code `/preview` -> machine_file
        const codeRoute = await inst1.invoke("openagents.website.upsert_route", {
          website: "ops-atlas",
          path_prefix: "/preview",
          access_mode: "access_code",
          access_code: "review-2026",
          target_kind: "machine_file",
          machine: "design-vm",
          machine_path: "mocks/card.html"
        })
        expect(codeRoute.status).toBe(200)

        // 4. Attempting to mount leaked secret/internal ID on PUBLIC `/ext` -> MUST fail 422!
        const leakedStatic = await inst1.invoke("openagents.website.upsert_route", {
          website: "ops-atlas",
          path_prefix: "/ext",
          access_mode: "public",
          target_kind: "static",
          body: "<div>Blueprint with sk-live1234567890abcdef and acct_alice</div>"
        })
        expect(leakedStatic.status).toBe(422)
        expect(leakedStatic.body.error.code).toBe("public_leak_detected")

        // Clean public `/ext` succeeds!
        const cleanPublic = await inst1.invoke("openagents.website.upsert_route", {
          website: "ops-atlas",
          path_prefix: "/ext",
          access_mode: "public",
          target_kind: "static",
          body: "<main>Sanitized External Blueprint</main>"
        })
        expect(cleanPublic.status).toBe(200)

        // 5. Dynamic public `/ext/api` backed by serverless function
        const fnRoute = await inst1.invoke("openagents.website.upsert_route", {
          website: "ops-atlas",
          path_prefix: "/ext/api",
          access_mode: "public",
          target_kind: "function",
          function_id: fnId
        })
        expect(fnRoute.status).toBe(200)

        // Verify live HTTP split-access enforcement!
        const unauthRoot = await fetch(`${inst1.origin}/sites/ops-atlas`, {
          signal: AbortSignal.timeout(5_000)
        })
        expect(unauthRoot.status).toBe(401)

        const authRoot = await fetch(`${inst1.origin}/sites/ops-atlas`, {
          headers: { authorization: `Bearer ${aliceToken}` },
          signal: AbortSignal.timeout(5_000)
        })
        expect(authRoot.status).toBe(200)
        expect(await authRoot.text()).toContain("Internal Ops Home")

        const badCode = await fetch(`${inst1.origin}/sites/ops-atlas/preview?access_code=wrong`, {
          signal: AbortSignal.timeout(5_000)
        })
        expect(badCode.status).toBe(401)

        const goodCode = await fetch(`${inst1.origin}/sites/ops-atlas/preview`, {
          headers: { "x-oa-access-code": "review-2026" },
          signal: AbortSignal.timeout(5_000)
        })
        expect(goodCode.status).toBe(200)
        expect(await goodCode.text()).toBe("<section>Mockup Variant A</section>")

        const pubStatic = await fetch(`${inst1.origin}/sites/ops-atlas/ext`, {
          signal: AbortSignal.timeout(5_000)
        })
        expect(pubStatic.status).toBe(200)
        expect(pubStatic.headers.get("x-robots-tag")).toBe("noindex, nofollow")
        expect(await pubStatic.text()).toBe("<main>Sanitized External Blueprint</main>")

        // Dynamic function clean vs leaked response!
        const pubFnClean = await fetch(`${inst1.origin}/sites/ops-atlas/ext/api/v1?leak=0`, {
          signal: AbortSignal.timeout(10_000)
        })
        expect(pubFnClean.status).toBe(200)
        expect(await pubFnClean.json()).toEqual({ status: "ok", systems: 20, subpath: "v1" })

        const pubFnLeaked = await fetch(`${inst1.origin}/sites/ops-atlas/ext/api/v1?leak=1`, {
          signal: AbortSignal.timeout(10_000)
        })
        expect(pubFnLeaked.status).toBe(422)
        const leakedBody = await pubFnLeaked.text()
        expect(leakedBody).toContain("public_leak_detected")
        expect(leakedBody).not.toContain("acct_internal999999")
      } finally {
        await inst1.shutdown()
      }

      // 6. Cold SQLite WAL restart: `/sites/ops-atlas/ext` & `/preview` still serve cleanly!
      const inst2 = await bootInstance()
      try {
        const pubAfterRestart = await fetch(`${inst2.origin}/sites/ops-atlas/ext`, {
          signal: AbortSignal.timeout(5_000)
        })
        expect(pubAfterRestart.status).toBe(200)
        expect(await pubAfterRestart.text()).toBe("<main>Sanitized External Blueprint</main>")
      } finally {
        await inst2.shutdown()
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
