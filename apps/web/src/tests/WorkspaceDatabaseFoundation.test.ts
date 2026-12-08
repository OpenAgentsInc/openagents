import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { Context, Effect, Layer } from "effect"
import { McpClient, McpProtocol } from "effect/ai"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import {
  admitDatabaseExecute,
  admitDatabaseMigrate,
  admitDatabaseQuery,
  classifyParsedSqlStatement,
  isValidDatabaseSlug,
  parseAndSplitSqlStatements
} from "@openagentsinc/shared/workspace-database.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { McpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../server/WorkspaceDatabaseService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"

describe("Foundation 5 (#14471): Self-Serve Workspace SQL Databases (openagents.database.*) & #authority 3-Tier Isolation", () => {
  it("mirrors #authority workspace-database-policy.coax slug rules, SQL comment/literal lexer, and 3-tier classification", () => {
    expect(isValidDatabaseSlug("prod_watch-01")).toBe(true)
    expect(isValidDatabaseSlug("a")).toBe(false)
    expect(isValidDatabaseSlug("9bad")).toBe(false)
    expect(isValidDatabaseSlug("../escape")).toBe(false)

    const split = parseAndSplitSqlStatements(`
      -- leading comment with DROP TABLE decoy;
      SELECT id, 'a;b/*not_comment*/' AS lit FROM events WHERE kind = 'ok';
      /* block comment; ATTACH DATABASE */
      INSERT INTO events (id, kind) VALUES ('e1', 'ok');
    `)
    expect(split.ok).toBe(true)
    if (split.ok) {
      expect(split.statements).toHaveLength(2)
      expect(classifyParsedSqlStatement(split.statements[0]!)).toBe("read")
      expect(classifyParsedSqlStatement(split.statements[1]!)).toBe("dml")
    }

    const cteRead = parseAndSplitSqlStatements(
      "WITH recent AS (SELECT id FROM items) SELECT * FROM recent"
    )
    expect(cteRead.ok && classifyParsedSqlStatement(cteRead.statements[0]!)).toBe("read")

    const forbiddenAttach = parseAndSplitSqlStatements("ATTACH DATABASE '/tmp/x.db' AS x")
    expect(
      forbiddenAttach.ok && classifyParsedSqlStatement(forbiddenAttach.statements[0]!)
    ).toBe("forbidden")

    const forbiddenMeta = parseAndSplitSqlStatements("DELETE FROM _oa_migrations")
    expect(
      forbiddenMeta.ok && classifyParsedSqlStatement(forbiddenMeta.statements[0]!)
    ).toBe("forbidden")

    expect(
      admitDatabaseQuery({ sqlBytes: 64, stmtCount: 1, stmtKind: "read", maxRows: 500 })
    ).toBe(true)
    expect(
      admitDatabaseExecute({
        sqlBytes: 128,
        stmtCount: 3,
        allDml: true,
        anyForbiddenOrDdl: false
      })
    ).toBe(true)
    expect(
      admitDatabaseMigrate({
        sqlBytes: 256,
        stmtCount: 2,
        allDdlOrDml: true,
        anyForbidden: false,
        expectedVersion: 0,
        currentVersion: 1
      })
    ).toBe("conflict")
  })

  it("enforces zero connection strings, CAS migrations, atomic DML rollback, SQLITE_OPEN_READONLY queries, and read-only oa_collab1 MCP boundaries", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-f5-db-"))
    const secret = "foundation-5-workspace-db-secret-012345!"
    const storeCtx = await Effect.runPromise(Effect.scoped(Layer.build(SessionEventStore.layerMemory)))
    const storeInstance = Context.get(storeCtx, SessionEventStore)
    const actionInvoke = ActionInvokeService.makeMemory()
    WorkloadGovernanceService.makeMemory({ actionInvoke })
    WorkspaceDatabaseService.makeMemory({ actionInvoke, storageRoot: tmpDir })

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
    const aliceToken = signSessionToken(
      { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
      secret
    )

    const invokeAs = async (
      bearer: string,
      action: string,
      input: Record<string, unknown>,
      idempotencyKey?: string
    ) => {
      const res = await fetch(`${origin}/api/v1/invoke`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({
          action,
          scope: "project",
          scope_id: "proj_analytics",
          input,
          options: {
            version: 1,
            ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {})
          }
        }),
        signal: AbortSignal.timeout(10_000)
      })
      return { status: res.status, body: (await res.json()) as Record<string, any> }
    }

    try {
      // 1. Create database -> zero filesystem paths or connection strings exposed
      const created = await invokeAs(aliceToken, "openagents.database.create", {
        slug: "prod_watch",
        description: "Production regression watch ledger"
      })
      expect(created.status).toBe(200)
      expect(JSON.stringify(created.body)).not.toContain(tmpDir)
      expect(JSON.stringify(created.body)).not.toContain(".sqlite")

      // 2. CAS-fenced schema migration (`0 -> 1`)
      const mig1 = await invokeAs(aliceToken, "openagents.database.migrate", {
        database: "prod_watch",
        migration_name: "001_init_incidents",
        expected_schema_version: 0,
        sql: `
          CREATE TABLE incidents (
            id TEXT PRIMARY KEY,
            service TEXT NOT NULL,
            severity INTEGER NOT NULL
          );
          CREATE INDEX idx_incidents_service ON incidents(service);
        `
      })
      expect(mig1.status).toBe(200)
      expect(mig1.body.result.database.schema_version).toBe(1)

      // Stale expected_schema_version -> 409 conflict
      const staleMig = await invokeAs(aliceToken, "openagents.database.migrate", {
        database: "prod_watch",
        migration_name: "002_dup",
        expected_schema_version: 0,
        sql: "ALTER TABLE incidents ADD COLUMN note TEXT"
      })
      expect(staleMig.status).toBe(409)
      expect(staleMig.body.error.code).toBe("conflict")

      // Describe inspects tables, columns, indexes, and migrations cleanly
      const described = await invokeAs(aliceToken, "openagents.database.describe", {
        database: "prod_watch"
      })
      expect(described.status).toBe(200)
      expect(described.body.result.tables).toHaveLength(1)
      expect(described.body.result.tables[0].name).toBe("incidents")
      expect(described.body.result.migrations).toHaveLength(1)
      expect(JSON.stringify(described.body)).not.toContain(tmpDir)

      // 3. Atomic DML batch + idempotency + mid-batch constraint rollback!
      const exec1 = await invokeAs(
        aliceToken,
        "openagents.database.execute",
        {
          database: "prod_watch",
          statements: [
            {
              sql: "INSERT INTO incidents (id, service, severity) VALUES (?, ?, ?)",
              params: ["inc_1", "gateway", 2]
            },
            {
              sql: "INSERT INTO incidents (id, service, severity) VALUES (?, ?, ?)",
              params: ["inc_2", "worker", 1]
            }
          ]
        },
        "idem-seed-incidents-1"
      )
      expect(exec1.status).toBe(200)
      expect(exec1.body.result.changes).toBe(2)

      // Replay with same idempotency_key -> replayed without failing PRIMARY KEY!
      const exec1Replay = await invokeAs(
        aliceToken,
        "openagents.database.execute",
        {
          database: "prod_watch",
          statements: [
            {
              sql: "INSERT INTO incidents (id, service, severity) VALUES (?, ?, ?)",
              params: ["inc_1", "gateway", 2]
            },
            {
              sql: "INSERT INTO incidents (id, service, severity) VALUES (?, ?, ?)",
              params: ["inc_2", "worker", 1]
            }
          ]
        },
        "idem-seed-incidents-1"
      )
      expect(exec1Replay.status).toBe(200)
      expect(exec1Replay.body.options.replayed).toBe(true)

      // Mid-batch failure (`inc_3` succeeds, `inc_1` collides on PK) -> entire batch rolls back!
      const failedBatch = await invokeAs(aliceToken, "openagents.database.execute", {
        database: "prod_watch",
        statements: [
          {
            sql: "INSERT INTO incidents (id, service, severity) VALUES (?, ?, ?)",
            params: ["inc_3_should_rollback", "billing", 3]
          },
          {
            sql: "INSERT INTO incidents (id, service, severity) VALUES (?, ?, ?)",
            params: ["inc_1", "duplicate_pk", 3]
          }
        ]
      })
      expect(failedBatch.status).toBe(400)
      expect(failedBatch.body.error.details.outcome).toBe("not_started")

      // 4. Tier enforcement on database.query (refuses DML, DDL, ATTACH, PRAGMA, multi-stmt)
      for (const badSql of [
        "DELETE FROM incidents",
        "DROP TABLE incidents",
        "ATTACH DATABASE ':memory:' AS aux",
        "PRAGMA journal_mode = DELETE",
        "SELECT 1; SELECT 2"
      ]) {
        const refused = await invokeAs(aliceToken, "openagents.database.query", {
          database: "prod_watch",
          sql: badSql
        })
        expect(refused.status).toBe(400)
        expect(refused.body.error.code).toBe("sql_tier_violation")
      }

      // 5. Read-only `oa_collab1` analyst harness queries over live MCP while DML/DDL fail closed (403)!
      const analystMint = await invokeAs(aliceToken, "openagents.credential.create", {
        principal_kind: "collaborator",
        label: "Data Analyst Read-Only Harness",
        max_effect: "read",
        allowed_actions: ["openagents.database.*"],
        ttl_seconds: 900
      })
      const analystToken = analystMint.body.result.token as string

      const mcpLayer = McpClient.layerHttp({
        name: "analyst-mcp-client",
        version: "1.0.0",
        url: `${origin}/mcp`,
        protocol: McpProtocol.v2026_07_28,
        headers: { authorization: `Bearer ${analystToken}` }
      }).pipe(Layer.provide(FetchHttpClient.layer))

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function*() {
            const client = yield* McpClient.McpClient
            const tools = yield* client.listTools()
            const invokeTool = tools.find((t) => t.name === "invoke_workspace_action")!

            const queryCall = yield* client.callTool({
              tool: invokeTool,
              arguments: {
                action: "openagents.database.query",
                scope: "project",
                scope_id: "proj_analytics",
                input: {
                  database: "prod_watch",
                  sql: "SELECT id, service, severity FROM incidents ORDER BY id ASC"
                }
              }
            })
            expect(queryCall.isError).not.toBe(true)
            const env =
              (queryCall.structuredContent as Record<string, any> | undefined) ??
              JSON.parse(
                queryCall.content.find((c): c is { type: "text"; text: string } => c.type === "text")
                  ?.text ?? "{}"
              )
            expect(env.result.rows).toEqual([
              { id: "inc_1", service: "gateway", severity: 2 },
              { id: "inc_2", service: "worker", severity: 1 }
            ])

            // Analyst attempting database.execute ('use' > 'read') fails closed over MCP!
            const writeAttempt = yield* client.callTool({
              tool: invokeTool,
              arguments: {
                action: "openagents.database.execute",
                scope: "project",
                scope_id: "proj_analytics",
                input: {
                  database: "prod_watch",
                  sql: "DELETE FROM incidents WHERE id = 'inc_1'"
                }
              }
            })
            expect(writeAttempt.isError).toBe(true)
          }).pipe(Effect.provide(mcpLayer))
        )
      )
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
      await dispose()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
