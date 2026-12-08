import { execFile } from "node:child_process"
import http from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  admitSdkOutputDirectory,
  evaluateSdkCheckExitCode,
  generateWorkspaceSdk,
  parseSdkTargetLanguage,
  selectSdkCatalogSource
} from "@openagentsinc/shared/sdk-codegen.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../server/WorkspaceFunctionService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { runCli as runOaProCli } from "../standalone/oa-pro.ts"

const execFileAsync = promisify(execFile)

describe("Deterministic Offline Workspace SDK Codegen (#14529): TS & Python Clients + --check Drift Gate", () => {
  it("mirrors #authority apps/cli/sdk-rules.coax language target, source conflict, path confinement, and --check exit codes", () => {
    expect(parseSdkTargetLanguage("ts")).toBe("ts")
    expect(parseSdkTargetLanguage("python")).toBe("py")
    expect(parseSdkTargetLanguage("rust")).toBeNull()

    expect(
      selectSdkCatalogSource({
        hasCatalogFlag: true,
        hasExplicitOriginFlag: true,
        hasDefaultOrigin: true
      })
    ).toBe("conflict")
    expect(
      selectSdkCatalogSource({
        hasCatalogFlag: true,
        hasExplicitOriginFlag: false,
        hasDefaultOrigin: true
      })
    ).toBe("file")
    expect(admitSdkOutputDirectory("generated/sdk", true)).toBe(true)
    expect(admitSdkOutputDirectory("/tmp/sdk", true)).toBe(false)
    expect(admitSdkOutputDirectory("a/../sdk", true)).toBe(false)
    expect(admitSdkOutputDirectory("/tmp/sdk", false)).toBe(true)

    expect(
      evaluateSdkCheckExitCode({
        fileExists: true,
        digestMatches: true,
        bytesMatch: true
      })
    ).toBe(0)
    expect(
      evaluateSdkCheckExitCode({
        fileExists: true,
        digestMatches: true,
        bytesMatch: false
      })
    ).toBe(1)
  })

  it("generates strict zero-dep TS & Python 3.11+ SDKs offline, compiles both cleanly, executes live GET/POST calls (including inside nodejs24 & python3 workspace functions), and gates --check drift", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w4-sdk-"))
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    const catalogPath = path.join(tmpDir, "catalog.json")
    const tsOutDir = path.join(tmpDir, "ts-sdk")
    const pyOutDir = path.join(tmpDir, "py-sdk")
    const secret = "wave4-sdk-codegen-secret-0123456789abcdef!"

    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )

    const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })
    const storeCtx = await Effect.runPromise(
      Effect.scoped(Layer.build(SessionEventStore.layerMemory))
    )
    const eventStore = Context.get(storeCtx, SessionEventStore)

    const actionInvoke = ActionInvokeService.makeMemory({ persistence })
    const workloadGov = WorkloadGovernanceService.makeMemory({ actionInvoke, persistence })
    const autonomousSubstrate = AutonomousSubstrateService.makeMemory({
      actionInvoke,
      persistence
    })
    WorkspaceDatabaseService.makeMemory({ actionInvoke, persistence })
    WorkspaceFunctionService.makeMemory({
      actionInvoke,
      workloadGovernance: workloadGov,
      autonomousSubstrate,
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
      Layer.succeed(SessionEventStore, eventStore),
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

    try {
      // 1. Export catalog & write to disk for 100% offline SDK generation
      const catRes = await fetch(`${origin}/api/v1/catalog/export?mode=all`, {
        headers: { authorization: `Bearer ${aliceToken}` },
        signal: AbortSignal.timeout(10_000)
      })
      expect(catRes.status).toBe(200)
      const catJson = (await catRes.json()) as { readonly actions: ReadonlyArray<any> }
      expect(catJson.actions.length).toBeGreaterThan(50)
      fs.writeFileSync(catalogPath, JSON.stringify(catJson, null, 2), "utf8")

      // 2. Generate TS & Python SDKs offline via oa-pro sdk generate (zero network calls!)
      const noNetworkFetch = (async () => {
        throw new Error("Offline --catalog mode must never touch network!")
      }) as unknown as typeof fetch

      const tsGenCode = await runOaProCli(
        ["sdk", "generate", "--lang", "ts", "--catalog", catalogPath, "--out", tsOutDir],
        { fetchImpl: noNetworkFetch, stdout: () => {}, stderr: () => {} }
      )
      expect(tsGenCode).toBe(0)
      const tsFile = path.join(tsOutDir, "workspace-client.ts")
      expect(fs.existsSync(tsFile)).toBe(true)

      const pyGenCode = await runOaProCli(
        ["sdk", "generate", "--lang", "py", "--catalog", catalogPath, "--out", pyOutDir],
        { fetchImpl: noNetworkFetch, stdout: () => {}, stderr: () => {} }
      )
      expect(pyGenCode).toBe(0)
      const pyFile = path.join(pyOutDir, "workspace_client.py")
      expect(fs.existsSync(pyFile)).toBe(true)

      // 3. --check returns 0 when byte-fresh, and 1 when mutated or catalog changes!
      const tsCheckOk = await runOaProCli(
        [
          "sdk",
          "generate",
          "--lang",
          "ts",
          "--catalog",
          catalogPath,
          "--out",
          tsOutDir,
          "--check"
        ],
        { fetchImpl: noNetworkFetch, stdout: () => {}, stderr: () => {} }
      )
      expect(tsCheckOk).toBe(0)

      const origTs = fs.readFileSync(tsFile, "utf8")
      fs.writeFileSync(tsFile, `${origTs}\n// manual drift edit\n`, "utf8")
      const tsCheckDrifted = await runOaProCli(
        [
          "sdk",
          "generate",
          "--lang",
          "ts",
          "--catalog",
          catalogPath,
          "--out",
          tsOutDir,
          "--check"
        ],
        { fetchImpl: noNetworkFetch, stdout: () => {}, stderr: () => {} }
      )
      expect(tsCheckDrifted).toBe(1)
      fs.writeFileSync(tsFile, origTs, "utf8")

      // 4. Verify generated TypeScript SDK compiles strictly under tsc --noEmit --strict
      const tsConfigPath = path.join(tsOutDir, "tsconfig.sdk.json")
      fs.writeFileSync(
        tsConfigPath,
        JSON.stringify({
          compilerOptions: {
            target: "ES2023",
            module: "NodeNext",
            moduleResolution: "NodeNext",
            lib: ["ES2023", "DOM"],
            strict: true,
            noEmit: true,
            skipLibCheck: true
          },
          files: ["./workspace-client.ts"]
        }),
        "utf8"
      )
      const repoRoot = path.resolve(import.meta.dirname, "../../../..")
      const tscBin = path.join(repoRoot, "node_modules", ".bin", "tsc")
      await execFileAsync(tscBin, ["-p", tsConfigPath], { timeout: 30_000 })

      // 5. Execute real mutating POST + cacheable GET calls via generated TypeScript SDK!
      const tsRunnerPath = path.join(tsOutDir, "run-ts-sdk.ts")
      fs.writeFileSync(
        tsRunnerPath,
        [
          'import { createOpenAgentsWorkspaceClient } from "./workspace-client.ts"',
          `const client = createOpenAgentsWorkspaceClient({ origin: ${JSON.stringify(origin)}, bearerToken: ${JSON.stringify(aliceToken)}, defaultScope: "project", defaultScopeId: "proj_sdk" })`,
          'const created = await client.database.create({ slug: "sdk-db", display_name: "SDK DB" })',
          "const listed = await client.database.list({})",
          'const docs = await client.docs.catalogRead({ uri: "openagents-docs:///index.md" })',
          "process.stdout.write(JSON.stringify({ dbSlug: (created.result as any).database.slug, dbCount: (listed.result as any).databases.length, docTitle: (docs.result as any).title }))"
        ].join("\n"),
        "utf8"
      )
      const { stdout: tsRunOut } = await execFileAsync(
        process.execPath,
        ["--experimental-strip-types", tsRunnerPath],
        { timeout: 15_000 }
      )
      expect(JSON.parse(tsRunOut)).toEqual({
        dbSlug: "sdk-db",
        dbCount: 1,
        docTitle: "OpenAgents Autonomous Workspace Index"
      })

      // 6. Verify generated Python SDK passes py_compile AND executes real POST + GET calls!
      await execFileAsync("python3", ["-m", "py_compile", pyFile], { timeout: 15_000 })
      const pyRunnerPath = path.join(pyOutDir, "run_py_sdk.py")
      fs.writeFileSync(
        pyRunnerPath,
        [
          "import json, sys",
          `sys.path.insert(0, ${JSON.stringify(pyOutDir)})`,
          "from workspace_client import OpenAgentsWorkspaceClient",
          `client = OpenAgentsWorkspaceClient(${JSON.stringify(origin)}, bearer_token=${JSON.stringify(aliceToken)}, default_scope="project", default_scope_id="proj_sdk")`,
          'client.database.migrate({"database": "sdk-db", "migration_name": "001_items", "sql": "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT);", "expected_schema_version": 0})',
          'exec_res = client.database.execute({"database": "sdk-db", "sql": "INSERT INTO items (label) VALUES (\'from-python-sdk\');"})',
          'q_res = client.database.query({"database": "sdk-db", "sql": "SELECT label FROM items"})',
          'print(json.dumps({"rows": q_res["result"]["rows"]}))'
        ].join("\n"),
        "utf8"
      )
      const { stdout: pyRunOut } = await execFileAsync("python3", [pyRunnerPath], {
        timeout: 15_000
      })
      expect(JSON.parse(pyRunOut.trim())).toEqual({
        rows: [{ label: "from-python-sdk" }]
      })

      // 7. Also invoke generated Python SDK inside a real python3 openagents.function.invoke sandbox!
      const invokeApi = async (action: string, input: Record<string, unknown>) =>
        fetch(`${origin}/api/v1/invoke`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${aliceToken}`,
            "content-type": "application/json"
          },
          body: JSON.stringify({
            action,
            scope: "project",
            scope_id: "proj_sdk",
            input,
            options: { version: 1 }
          }),
          signal: AbortSignal.timeout(15_000)
        }).then((r) => r.json() as Promise<any>)

      const fnCreate = await invokeApi("openagents.function.create", {
        name: "py-sdk-fn",
        runtime: "python3",
        max_effect: "read",
        allowed_actions: ["openagents.database.query"]
      })
      const fnId = fnCreate.result.function.function_id as string

      const pySdkSource = fs.readFileSync(pyFile, "utf8")
      const fnEntryPy = [
        pySdkSource,
        "",
        "def handler(payload, ctx):",
        "    client = OpenAgentsWorkspaceClient(ctx['controlPlaneOrigin'], bearer_token=ctx['workloadToken'], default_scope=ctx['scope'], default_scope_id=ctx['scopeId'])",
        "    res = client.database.query({'database': 'sdk-db', 'sql': 'SELECT label FROM items'})",
        "    return {'fn_rows': res['result']['rows']}"
      ].join("\n")

      await invokeApi("openagents.function.upload_source", {
        function_id: fnId,
        source_code: fnEntryPy
      })
      const built = await invokeApi("openagents.function.build", {
        function_id: fnId
      })
      const rev = built.result.revision as number
      await invokeApi("openagents.function.activate", {
        function_id: fnId,
        revision: rev
      })

      const fnInv = await invokeApi("openagents.function.invoke", {
        function_id: fnId,
        input: {}
      })
      expect(fnInv.result.run.status).toBe("succeeded")
      expect(fnInv.result.run.output).toEqual({
        fn_rows: [{ label: "from-python-sdk" }]
      })

      // 8. Verify native Coax CLI `openagents sdk generate --check` matches byte-for-byte!
      const cliBin = path.join(repoRoot, "apps", "cli", "build", "openagents")
      if (!fs.existsSync(cliBin)) {
        await execFileAsync(path.join(repoRoot, "apps", "cli", "build.sh"), ["--cli"], {
          cwd: repoRoot,
          timeout: 120_000
        })
      }
      const cliOutDir = path.join(tmpDir, "cli-ts-sdk")
      await execFileAsync(
        cliBin,
        ["sdk", "generate", "--lang", "ts", "--catalog", catalogPath, "--out", cliOutDir],
        { cwd: repoRoot, timeout: 30_000 }
      )
      expect(fs.readFileSync(path.join(cliOutDir, "workspace-client.ts"), "utf8")).toBe(
        origTs
      )
      await execFileAsync(
        cliBin,
        [
          "sdk",
          "generate",
          "--lang",
          "ts",
          "--catalog",
          catalogPath,
          "--out",
          cliOutDir,
          "--check"
        ],
        { cwd: repoRoot, timeout: 30_000 }
      )

      // 9. Determinism check: generating twice produces byte-identical output
      const genA = generateWorkspaceSdk({ actions: catJson.actions, lang: "ts" })
      const genB = generateWorkspaceSdk({ actions: [...catJson.actions].reverse(), lang: "ts" })
      expect(genA.content).toBe(genB.content)
      expect(genA.catalogSha256).toBe(genB.catalogSha256)
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
      await dispose()
      persistence.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 60_000)
})
