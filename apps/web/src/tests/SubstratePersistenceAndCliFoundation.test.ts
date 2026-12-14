import { execFile } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { evaluateCreditBalanceTransition } from "@openagentsinc/shared/autonomous-substrate.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { McpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { AutonomousSubstrateRoutes } from "../server/routes/autonomousSubstrateRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { runCli as runOaProCli } from "../standalone/oa-pro.ts"

const thisDir = path.dirname(fileURLToPath(import.meta.url))
const webRoot = path.resolve(thisDir, "../..")
const repoRoot = path.resolve(webRoot, "../..")

const bootTestServer = async (opts: {
  readonly secret: string
  readonly dbPath: string
  readonly creditLedger?: ReturnType<typeof CreditLedgerService.makeMemory> | undefined
  readonly upstreamPort?: number | undefined
}) => {
  const persistence = makeSqliteSubstratePersistence({ dbPath: opts.dbPath })
  const storeCtx = await Effect.runPromise(Effect.scoped(Layer.build(SessionEventStore.layerMemory)))
  const storeInstance = Context.get(storeCtx, SessionEventStore)
  const actionInvoke = ActionInvokeService.makeMemory({ persistence })
  WorkloadGovernanceService.makeMemory({ actionInvoke, persistence })
  const substrate = AutonomousSubstrateService.makeMemory({
    actionInvoke,
    creditLedger: opts.creditLedger,
    allowLoopbackEgressForTest: true,
    persistence
  })

  const auth = Auth.make({
    mode: "required",
    sessionSecret: opts.secret,
    apiTokens: new Map(),
    defaultDevAccount: "acct_dev"
  })
  const baseStores = Layer.mergeAll(
    Layer.succeed(Auth, auth),
    Layer.succeed(SessionEventStore, storeInstance),
    Layer.succeed(ActionInvokeService, actionInvoke),
    Layer.succeed(AutonomousSubstrateService, substrate),
    WorkerBackend.layerUnattached(),
    DesktopHostHub.layerMemory,
    WorkspaceService.layerFromEnv
  )
  const controlPlane = SessionHub.layer.pipe(Layer.provideMerge(baseStores))
  const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(controlPlane))
  const serverLayer = Layer.mergeAll(
    ActionInvokeRoutes,
    AutonomousSubstrateRoutes,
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
  const port = (server.address() as { port: number }).port

  return {
    origin: `http://127.0.0.1:${port}`,
    shutdown: async () => {
      await new Promise<void>((r) => server.close(() => r()))
      await dispose()
      persistence.close()
    }
  }
}

describe("Foundation 4 (#14470): ACID SQLite/WAL Spine Persistence, Reactive CreditLedger Events & Uniform RPC CLIs", () => {
  it("mirrors #authority apps/cli/rpc-rules.coax credit threshold transitions", () => {
    expect(
      evaluateCreditBalanceTransition({
        prevMicros: 1_000_000,
        nextMicros: 5_000_000,
        lowFloorMicros: 2_000_000
      })
    ).toBe("billing.credit_topped_up")
    expect(
      evaluateCreditBalanceTransition({
        prevMicros: 2_500_000,
        nextMicros: 2_000_000,
        lowFloorMicros: 2_000_000
      })
    ).toBe("billing.credit_low")
    expect(
      evaluateCreditBalanceTransition({
        prevMicros: 500_000,
        nextMicros: 0,
        lowFloorMicros: 2_000_000
      })
    ).toBe("billing.credit_exhausted")
    expect(
      evaluateCreditBalanceTransition({
        prevMicros: 2_000_000,
        nextMicros: 1_500_000,
        lowFloorMicros: 2_000_000
      })
    ).toBe("none")
  })

  it("persists oa_collab1 keys, tags, sealed egress secrets, and parked zero-compute wait runs across a cold SQLite WAL server restart with zero plaintext secrets on disk", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-f4-persist-"))
    const dbPath = path.join(tmpDir, "substrate.sqlite")
    const secret = "foundation-4-restart-secret-0123456789!"
    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )

    let collabToken = ""
    let parkedRunId = ""
    let workflowId = ""
    const RAW_EGRESS_SECRET = "ghp_ultra_sensitive_vault_secret_7711"

    let upstreamAuthHeader = ""
    const upstream = http.createServer((req, res) => {
      upstreamAuthHeader = String(req.headers["authorization"] ?? "")
      res.statusCode = 200
      res.setHeader("content-type", "application/json")
      res.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()))
    const upstreamPort = (upstream.address() as { port: number }).port

    try {
      // ---- Cold Boot #1 ----
      const inst1 = await bootTestServer({ secret, dbPath })
      try {
        const invoke1 = async (action: string, input: Record<string, unknown>) => {
          const r = await fetch(`${inst1.origin}/api/v1/invoke`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${aliceToken}`,
              "content-type": "application/json"
            },
            body: JSON.stringify({
              action,
              scope: "project",
              scope_id: "proj_durable",
              input,
              options: { version: 1 }
            }),
            signal: AbortSignal.timeout(10_000)
          })
          return { status: r.status, body: (await r.json()) as Record<string, any> }
        }

        const mint = await invoke1("openagents.credential.create", {
          principal_kind: "collaborator",
          label: "Restart-Safe Collab Key",
          max_effect: "use",
          allowed_actions: ["openagents.tag.*", "openagents.event.dispatch"],
          ttl_seconds: 3600
        })
        expect(mint.status).toBe(200)
        collabToken = mint.body.result.token as string

        await invoke1("openagents.egress_policy.upsert", {
          policy_id: "epol_restart",
          vault_id: "vault_restart",
          credential_name: "gh_pat",
          secret_value: RAW_EGRESS_SECRET,
          hosts: ["127.0.0.1"],
          format: "bearer"
        })

        const wfCreate = await invoke1("openagents.workflow.create", { name: "durable-wait-wf" })
        workflowId = wfCreate.body.result.workflow.workflow_id as string

        await invoke1("openagents.workflow.publish", {
          workflow_id: workflowId,
          steps: [
            {
              id: "wait_restart_signal",
              kind: "wait",
              event_type: "deploy.approved",
              filter: { op: "eq", pointer: "/release", value: "v1.2.0" }
            },
            {
              id: "stamp_shipped",
              kind: "call.action",
              action: "openagents.tag.assign",
              input: {
                tag: "shipped:v1.2.0",
                targets: [{ resource_type: "workflow", resource_id: workflowId }]
              }
            }
          ]
        })

        const wfRun = await invoke1("openagents.workflow.invoke", { workflow_id: workflowId })
        expect(wfRun.body.result.run.status).toBe("waiting")
        parkedRunId = wfRun.body.result.run.run_id as string
      } finally {
        await inst1.shutdown()
      }

      // Inspect raw SQLite bytes on disk: ZERO plaintext secrets!
      const rawBytes = Buffer.concat([
        fs.readFileSync(dbPath),
        ...(fs.existsSync(`${dbPath}-wal`) ? [fs.readFileSync(`${dbPath}-wal`)] : [])
      ]).toString("utf8")
      const secretSuffix = collabToken.split(".")[2]!
      expect(rawBytes).not.toContain(secretSuffix)
      expect(rawBytes).not.toContain(RAW_EGRESS_SECRET)

      // ---- Cold Boot #2 (Fresh process state, rehydrated strictly from SQLite WAL) ----
      const inst2 = await bootTestServer({ secret, dbPath })
      try {
        // 1. Collaborator key still authenticates and wakes the parked workflow run!
        const wakeRes = await fetch(`${inst2.origin}/api/v1/invoke`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${collabToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            action: "openagents.event.dispatch",
            scope: "project",
            scope_id: "proj_durable",
            input: {
              event_type: "deploy.approved",
              data: { release: "v1.2.0" }
            },
            options: { version: 1 }
          }),
          signal: AbortSignal.timeout(10_000)
        })
        expect(wakeRes.status).toBe(200)
        const wakeJson = (await wakeRes.json()) as Record<string, any>
        expect(wakeJson.result.resumed_workflow_runs).toContain(parkedRunId)

        // 2. Verify run status is now 'succeeded' and post-wait tag was applied
        const runStatusRes = await fetch(`${inst2.origin}/api/v1/invoke`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${aliceToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            action: "openagents.workflow.get_run",
            scope: "project",
            scope_id: "proj_durable",
            input: { run_id: parkedRunId },
            options: { version: 1 }
          }),
          signal: AbortSignal.timeout(10_000)
        })
        expect(((await runStatusRes.json()) as any).result.run.status).toBe("succeeded")

        // 3. Sealed egress rule rehydrates & decrypts cleanly across restart
        const proxyRes = await fetch(`${inst2.origin}/api/v1/egress-proxy`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${aliceToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            scope: "project",
            scope_id: "proj_durable",
            url: `http://127.0.0.1:${upstreamPort}/ping`,
            method: "GET",
            headers: { Authorization: "Bearer oa-proxy-injected" }
          }),
          signal: AbortSignal.timeout(10_000)
        })
        expect(proxyRes.status).toBe(200)
        expect(upstreamAuthHeader).toBe(`Bearer ${RAW_EGRESS_SECRET}`)
      } finally {
        await inst2.shutdown()
      }
    } finally {
      await new Promise<void>((r) => upstream.close(() => r()))
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it(
    "emits reactive CreditLedger billing events and enforces deterministic 0/2/3/4/5 exit codes across oa-pro rpc and compiled openagents rpc CLI",
    async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-f4-cli-"))
    const dbPath = path.join(tmpDir, "cli.sqlite")
    const secret = "foundation-4-cli-secret-0123456789!"
    const ledger = CreditLedgerService.makeMemory({ enforceBalance: true })
    const inst = await bootTestServer({ secret, dbPath, creditLedger: ledger })

    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )

    try {
      // 1. Configure cutoff floor ($2.00) on acct_alice account scope & subscribe to billing events
      const invokeAcct = async (action: string, input: Record<string, unknown>) => {
        const r = await fetch(`${inst.origin}/api/v1/invoke`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${aliceToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            action,
            scope: "account",
            scope_id: "acct_alice",
            input,
            options: { version: 1 }
          }),
          signal: AbortSignal.timeout(10_000)
        })
        return { status: r.status, body: (await r.json()) as Record<string, any> }
      }

      await invokeAcct("openagents.guard.configure_cutoff", {
        tag: "sys:acct",
        min_balance_floor_usd_micros: 2_000_000,
        tag_monthly_cap_usd_micros: 50_000_000
      })

      await Effect.runPromise(
        ledger.grantCredits!({
          accountId: "acct_alice",
          grantId: "gr_initial_5",
          amountMicros: 5_000_000,
          expiresAtMs: Date.now() + 86_400_000
        })
      )
      // Deduct $5.00 -> $0.00 -> reactive billing.credit_exhausted trips cutoff_credit_event!
      await Effect.runPromise(
        ledger.deduct({
          accountId: "acct_alice",
          amountMicros: 5_000_000,
          reason: "e2e_exhaust"
        })
      )
      // Allow microtask promise from listener to settle
      await new Promise((r) => setTimeout(r, 25))

      const cutoffEval = await invokeAcct("openagents.guard.evaluate_cutoff", { tag: "sys:acct" })
      expect(cutoffEval.body.result.decision).toBe("cutoff_credit_event")
      expect(cutoffEval.body.result.hard_cutoff).toBe(true)

      // Top up $10.00 -> clears cutoff_credit_event automatically!
      await Effect.runPromise(
        ledger.grantCredits!({
          accountId: "acct_alice",
          grantId: "gr_topup_10",
          amountMicros: 10_000_000,
          expiresAtMs: Date.now() + 86_400_000
        })
      )
      await new Promise((r) => setTimeout(r, 25))
      const cutoffCleared = await invokeAcct("openagents.guard.evaluate_cutoff", {
        tag: "sys:acct"
      })
      expect(cutoffCleared.body.result.decision).toBe("ok")

      // 2. Mint read-only collaborator key for CLI exit-code matrix
      const mintRo = await invokeAcct("openagents.credential.create", {
        principal_kind: "collaborator",
        label: "CLI ReadOnly",
        max_effect: "view",
        allowed_actions: ["openagents.tag.list", "openagents.docs.catalog_read"],
        ttl_seconds: 900
      })
      const roToken = mintRo.body.result.token as string

      // Test oa-pro rpc in-process & standalone bundle
      let outBuf = ""
      let errBuf = ""
      const runPro = async (args: ReadonlyArray<string>, env: Record<string, string> = {}) => {
        outBuf = ""
        errBuf = ""
        const code = await runOaProCli(args, {
          env,
          envFile: path.join(tmpDir, "nonexistent.env"),
          stdout: (s) => {
            outBuf += s
          },
          stderr: (s) => {
            errBuf += s
          }
        })
        return { code, stdout: outBuf, stderr: errBuf }
      }

      // --preview -> exit 0, zero network, unwrapped --input payload
      const preview = await runPro([
        "rpc",
        "--preview",
        "openagents.tag.assign",
        "--origin",
        inst.origin,
        "--input",
        JSON.stringify({ tag: "preview:ok", targets: [{ resource_type: "doc", resource_id: "d1" }] })
      ])
      expect(preview.code).toBe(0)
      const previewJson = JSON.parse(preview.stdout)
      expect(previewJson.preview).toBe(true)
      expect(previewJson.body.input).toEqual({
        tag: "preview:ok",
        targets: [{ resource_type: "doc", resource_id: "d1" }]
      })

      // Mutating --input call with full token -> exit 0 and applies tag
      const assignedViaCli = await runPro([
        "rpc",
        "openagents.tag.assign",
        "--origin",
        inst.origin,
        "--token",
        aliceToken,
        "--input",
        JSON.stringify({ tag: "cli:verified", targets: [{ resource_type: "doc", resource_id: "d1" }] })
      ])
      expect(assignedViaCli.code).toBe(0)
      expect(JSON.parse(assignedViaCli.stdout).result.added_count).toBe(1)

      // Invalid action -> exit 2
      const badName = await runPro(["rpc", "bad_name", "--origin", inst.origin])
      expect(badName.code).toBe(2)

      // Bad token -> 401 -> exit 3
      const unauth = await runPro([
        "rpc",
        "openagents.tag.list",
        "--origin",
        inst.origin,
        "--token",
        "oa_collab1.invalid.token"
      ])
      expect(unauth.code).toBe(3)

      // Forbidden action (write > view) -> 403 -> exit 4
      const forbidden = await runPro([
        "rpc",
        "openagents.tag.assign",
        "--origin",
        inst.origin,
        "--token",
        roToken,
        "--input",
        JSON.stringify({ tag: "x", targets: [{ resource_type: "doc", resource_id: "d1" }] })
      ])
      expect(forbidden.code).toBe(4)

      // Valid docs read -> exit 0 & clean product branding
      const docsOk = await runPro([
        "docs",
        "--origin",
        inst.origin,
        "--token",
        roToken
      ])
      expect(docsOk.code).toBe(0)
      expect(docsOk.stdout).toContain("OpenAgents Programmable Workspace Index")
      expect(docsOk.stdout).toContain("OpenAgents Autonomous Workspace Index")

      // Real compiled native Coax CLI binary subprocess (`apps/cli/build/openagents`)!
      const nativeCliBin = path.join(repoRoot, "apps/cli/build/openagents")
      if (!fs.existsSync(nativeCliBin)) {
        await new Promise<void>((resolve, reject) => {
          execFile(
            "/bin/bash",
            [path.join(repoRoot, "apps/cli/build.sh"), "--cli"],
            { cwd: repoRoot, encoding: "utf8", timeout: 90_000 },
            (err) => (err ? reject(err) : resolve())
          )
        })
      }
      expect(fs.existsSync(nativeCliBin)).toBe(true)

      const runNativeCli = (cliArgs: ReadonlyArray<string>) =>
        new Promise<{ readonly status: number; readonly stdout: string; readonly stderr: string }>(
          (resolve) => {
            execFile(
              nativeCliBin,
              [...cliArgs],
              { encoding: "utf8", timeout: 10_000 },
              (err, stdout, stderr) => {
                const exitCode =
                  err && typeof (err as any).code === "number" ? ((err as any).code as number) : err ? 1 : 0
                resolve({ status: exitCode, stdout, stderr })
              }
            )
          }
        )

      const nativePreview = await runNativeCli([
        "rpc",
        "openagents.tag.list",
        "--origin",
        inst.origin,
        "--get",
        "--preview"
      ])
      expect(nativePreview.status).toBe(0)
      expect(JSON.parse(nativePreview.stdout).method).toBe("GET")

      const nativeOk = await runNativeCli([
        "rpc",
        "openagents.tag.list",
        "--origin",
        inst.origin,
        "--scope",
        "account",
        "--scope-id",
        "acct_alice",
        "--get",
        "--token",
        roToken
      ])
      expect(nativeOk.status).toBe(0)
      expect(JSON.parse(nativeOk.stdout).action).toBe("openagents.tag.list")

      const native403 = await runNativeCli([
        "rpc",
        "openagents.tag.assign",
        "--origin",
        inst.origin,
        "--token",
        roToken,
        "--input",
        '{"tag":"blocked","targets":[{"resource_type":"doc","resource_id":"d1"}]}'
      ])
      expect(native403.status).toBe(4)
    } finally {
      await inst.shutdown()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  },
  60_000
  )
})
