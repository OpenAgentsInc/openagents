/**
 * Live Loopback HTTP + SQLite Restart Harness for OpenAgents RSI Dogfood Run #2 (`#14620`).
 */
import http from "node:http"
import path from "node:path"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { NodePersistenceLayer } from "../../packages/shared/src/node/effect-filesystem.ts"
import {
  type ActionCallerContext,
  ActionInvokeService
} from "../../apps/web/src/server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../../apps/web/src/server/Auth.ts"
import { AutonomousSubstrateService } from "../../apps/web/src/server/AutonomousSubstrateService.ts"
import { ChatControlToolService } from "../../apps/web/src/server/ChatControlToolService.ts"
import { CreditLedgerService } from "../../apps/web/src/server/CreditLedgerService.ts"
import { DesktopHostHub } from "../../apps/web/src/server/DesktopHostHub.ts"
import { DogfoodSystemsService } from "../../apps/web/src/server/DogfoodSystemsService.ts"
import { InteractionService } from "../../apps/web/src/server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../../apps/web/src/server/ProjectWorkspaceStore.ts"
import { RsiAutonomousShiftRunner } from "../../apps/web/src/server/RsiAutonomousShiftRunner.ts"
import { RsiBenchmarkSynthesizer } from "../../apps/web/src/server/RsiBenchmarkSynthesizer.ts"
import { RsiLoopService } from "../../apps/web/src/server/RsiLoopService.ts"
import { RsiSlashCommandDispatcher } from "../../apps/web/src/server/RsiSlashCommandDispatcher.ts"
import { ActionInvokeRoutes } from "../../apps/web/src/server/routes/actionInvokeRoutes.ts"
import { WorkerBackend } from "../../apps/web/src/server/SandboxBridge.ts"
import { SessionEventStore } from "../../apps/web/src/server/SessionEventStore.ts"
import { SessionHub } from "../../apps/web/src/server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../../apps/web/src/server/substrateSqliteStore.ts"
import { TeamProjectStore } from "../../apps/web/src/server/TeamProjectStore.ts"
import { WorkloadGovernanceService } from "../../apps/web/src/server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../../apps/web/src/server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../../apps/web/src/server/WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../../apps/web/src/server/WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "../../apps/web/src/server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../../apps/web/src/server/WorkspaceService.ts"
import { WorkspaceWebsiteService } from "../../apps/web/src/server/WorkspaceWebsiteService.ts"
import { runCli as runOaProCli } from "../../apps/web/src/standalone/oa-pro.ts"

const SESSION_SECRET = "rsi-dogfood-l3-14620-session-secret-012345!"

export const dogfoodRun2OwnerCaller: ActionCallerContext = {
  accountId: "acct_openagents_dogfood_l3",
  kind: "person",
  label: "OpenAgents Dogfood L3",
  email: "dogfood-l3@openagents.com",
  sessionId: "ses_dogfood_l3_14620",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
}

export const bootLiveHttpNode = async (params: {
  readonly sqlitePath: string
  readonly storageDir: string
  readonly creditLedger: ReturnType<typeof CreditLedgerService.makeMemory>
  readonly existingProjectId?: string | undefined
}) => {
  const persistence = makeSqliteSubstratePersistence({ dbPath: params.sqlitePath })
  const actionInvoke = ActionInvokeService.makeMemory({ persistence })
  const governance = WorkloadGovernanceService.makeMemory({ actionInvoke, persistence })
  const substrate = AutonomousSubstrateService.makeMemory({
    actionInvoke,
    creditLedger: params.creditLedger,
    persistence
  })
  WorkspaceDatabaseService.makeMemory({
    actionInvoke,
    storageRoot: path.join(params.storageDir, "dbs"),
    persistence
  })
  WorkspaceFunctionService.makeMemory({
    actionInvoke,
    workloadGovernance: governance,
    autonomousSubstrate: substrate,
    persistence
  })
  const machineSvc = WorkspaceMachineService.makeMemory({
    actionInvoke,
    storageRoot: path.join(params.storageDir, "machines"),
    persistence
  })
  const websiteSvc = WorkspaceWebsiteService.makeMemory({
    actionInvoke,
    machineService: machineSvc,
    persistence
  })
  WorkspaceKnowledgeAndTelemetryService.makeMemory({ actionInvoke, persistence })

  const auth = Auth.make({
    mode: "required",
    sessionSecret: SESSION_SECRET,
    apiTokens: new Map(),
    defaultDevAccount: dogfoodRun2OwnerCaller.accountId
  })
  const storeLayer = Layer.mergeAll(SessionEventStore.layerMemory, TeamProjectStore.layerMemory)
  const wsStoreLayer = ProjectWorkspaceStore.layerMemory.pipe(Layer.provideMerge(storeLayer))
  const baseControl = SessionHub.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        wsStoreLayer,
        Layer.succeed(Auth, auth),
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(AutonomousSubstrateService, substrate),
        Layer.succeed(WorkspaceMachineService, machineSvc),
        Layer.succeed(WorkspaceWebsiteService, websiteSvc),
        Layer.succeed(CreditLedgerService, params.creditLedger),
        WorkerBackend.layerUnattached(),
        DesktopHostHub.layerMemory,
        WorkspaceService.layerFromEnv
      )
    )
  )
  const interactionLayer = InteractionService.layerMemory().pipe(Layer.provideMerge(baseControl))
  const builtCtx = await Effect.runPromise(Effect.scoped(Layer.build(interactionLayer)))
  const interactionSvc = Context.get(builtCtx, InteractionService)
  const teamProjects = Context.get(builtCtx, TeamProjectStore)
  const sessionEvents = Context.get(builtCtx, SessionEventStore)
  const sessionHub = Context.get(builtCtx, SessionHub)

  let projectId = params.existingProjectId
  if (!projectId) {
    const proj = await Effect.runPromise(
      teamProjects.upsertProject(dogfoodRun2OwnerCaller.accountId, {
        name: "OpenAgents Core Dogfood L3",
        githubRepo: "OpenAgentsInc/openagents"
      })
    )
    projectId = proj.id
  }

  DogfoodSystemsService.makeMemory({
    actionInvoke,
    autonomousSubstrate: substrate,
    interactionService: interactionSvc,
    persistence
  })

  const synthLayer = RsiBenchmarkSynthesizer.Live.pipe(Layer.provide(NodePersistenceLayer))
  const synthCtx = await Effect.runPromise(Effect.scoped(Layer.build(synthLayer)))
  const benchmarkSynthesizer = Context.get(synthCtx, RsiBenchmarkSynthesizer)

  const rsiLoopLayer = RsiLoopService.layerFromEnv.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
        Layer.succeed(CreditLedgerService, params.creditLedger)
      )
    )
  )
  const rsiCtx = await Effect.runPromise(Effect.scoped(Layer.build(rsiLoopLayer)))
  const rsiService = Context.get(rsiCtx, RsiLoopService)

  const shiftRunnerLayer = RsiAutonomousShiftRunner.makeLayer().pipe(
    Layer.provide(
      Layer.mergeAll(
        NodePersistenceLayer,
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(RsiLoopService, rsiService),
        Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
        Layer.succeed(CreditLedgerService, params.creditLedger),
        Layer.succeed(SessionEventStore, sessionEvents)
      )
    )
  )
  const shiftCtx = await Effect.runPromise(Effect.scoped(Layer.build(shiftRunnerLayer)))
  const shiftRunner = Context.get(shiftCtx, RsiAutonomousShiftRunner)

  const chatControl = ChatControlToolService.makeMemory({
    actionInvoke,
    rsiLoopService: rsiService,
    sessionEventStore: sessionEvents,
    sessionHub
  })
  const slashDispatcher = RsiSlashCommandDispatcher.make({
    actionInvoke,
    rsiLoopService: rsiService,
    rsiShiftRunner: shiftRunner,
    sessionEventStore: sessionEvents,
    sessionHub
  })

  const routesDeps = Layer.mergeAll(
    interactionLayer,
    Layer.succeed(ChatControlToolService, chatControl)
  )
  const serverLayer = Layer.mergeAll(ActionInvokeRoutes, HttpServer.layerServices).pipe(
    Layer.provide(routesDeps),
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
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as { port: number }).port
  const origin = `http://127.0.0.1:${port}`
  const token = signSessionToken(
    {
      accountId: dogfoodRun2OwnerCaller.accountId,
      kind: "person",
      label: dogfoodRun2OwnerCaller.label,
      email: dogfoodRun2OwnerCaller.email
    },
    SESSION_SECRET
  )

  const runCliJson = async (args: ReadonlyArray<string>): Promise<Record<string, unknown>> => {
    const outChunks: Array<string> = []
    const errChunks: Array<string> = []
    const code = await runOaProCli(
      ["rsi", ...args, "--scope", "project", "--scope-id", projectId!, "--json"],
      {
        env: { OA_CONTROL_PLANE_ORIGIN: origin, OA_DESKTOP_TOKEN: token },
        stdout: (s: string) => {
          outChunks.push(s)
        },
        stderr: (s: string) => {
          errChunks.push(s)
        }
      }
    )
    if (code !== 0) {
      throw new Error(
        `oa-pro rsi ${args.join(" ")} exited ${code}: ${errChunks.join("") || outChunks.join("")}`
      )
    }
    return JSON.parse(outChunks.join("").trim()) as Record<string, unknown>
  }

  const invoke = async (caller: ActionCallerContext, action: string, input: Record<string, unknown>) => {
    const res = await Effect.runPromise(
      actionInvoke.invoke({
        caller,
        request: {
          action,
          scope: "project",
          scope_id: projectId!,
          input,
          options: {
            version: 1,
            idempotency_key: `idem_l3_${action}_${Math.random().toString(36).slice(2, 10)}`
          }
        }
      })
    )
    return (res.result ?? {}) as Record<string, unknown>
  }

  const close = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await dispose()
    persistence.close()
  }

  return {
    projectId: projectId!,
    origin,
    token,
    actionInvoke,
    rsiService,
    shiftRunner,
    slashDispatcher,
    sessionEvents,
    runCliJson,
    invoke,
    close
  }
}
