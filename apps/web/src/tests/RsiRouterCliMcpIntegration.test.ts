/**
 * End-to-End Integration Suite for RSI Launch Phase L2 (`#14619`):
 *
 * 1. One Router (`OpenAgentsCloudRouter` + `/v1/chat/completions`) routes plain-English
 *    RSI prompts + `/rsi` hints deterministically to `capabilityRoute: "rsi_service"`
 *    with `Cloud · Routed -> RSI Service` receipt metadata, `/agents/rsi.md` onboarding doc,
 *    and `openagents.rsi_chat.*` tool hints while preserving all existing Episode 289 routes.
 * 2. Live `oa-pro rsi` (`runOaProCli` + packaged `public/oa-pro.cjs`) executes
 *    `onboard` -> `calibrate` -> `start` -> `run-shift` -> `status` -> `cap --usd 50` ->
 *    `pause` -> `resume` -> `scorecard` end-to-end against real `ActionInvokeService` HTTP routes.
 * 3. `openagents-mcp` (`src/standalone/openagents-mcp.ts` + packaged `public/openagents-mcp.mjs`)
 *    lists all 7 `rsi_*` tools in `tools/list` and executes `tools/call` across
 *    `rsi_onboard`, `rsi_start`, `rsi_run_shift`, `rsi_status`, `rsi_set_cap`, `rsi_pause`,
 *    and `rsi_resume` end-to-end over loopback HTTP.
 */
import { execFile as execFileCb } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFileCb)
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { afterEach, describe, expect, it } from "vitest"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { CapabilityGrantService } from "../server/CapabilityGrantService.ts"
import { ChatControlToolService } from "../server/ChatControlToolService.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { InteractionService } from "../server/InteractionService.ts"
import {
  makeOpenAgentsCloudRouter,
  OpenAgentsCloudRouter,
  RSI_SERVICE_ONBOARDING_DOC_PATH,
  RSI_SERVICE_TOOL_HINTS
} from "../server/OpenAgentsCloudRouter.ts"
import { PlatformV1CoreService } from "../server/PlatformV1CoreService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { RsiAutonomousShiftRunner } from "../server/RsiAutonomousShiftRunner.ts"
import { RsiBenchmarkSynthesizer } from "../server/RsiBenchmarkSynthesizer.ts"
import { RsiLoopService } from "../server/RsiLoopService.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { TestTimeCapabilityService } from "../server/TestTimeCapabilityService.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../server/WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../server/WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "../server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { WorkspaceWebsiteService } from "../server/WorkspaceWebsiteService.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { PlatformV1CoreRoutes } from "../server/routes/platformV1CoreRoutes.ts"
import { runCli as runOaProCli } from "../standalone/oa-pro.ts"
import { handleJsonRpcMessage } from "../standalone/openagents-mcp.ts"

const FORBIDDEN_CRYPTO_RE = /\b(sats?|satoshis|bitcoin|btc|lightning|lnurl|bolt11|wallet)\b/i

const tempDirs: Array<string> = []
const makeTempDir = (prefix: string): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

const bootLiveRsiL2Server = async () => {
  const tmpRoot = makeTempDir("oa-rsi-l2-srv-")
  const sqlitePath = path.join(tmpRoot, "substrate.sqlite")
  const dbStorageRoot = path.join(tmpRoot, "dbs")
  const machineStorageRoot = path.join(tmpRoot, "machines")
  const secret = "rsi-launch-l2-session-secret-0123456789!"

  const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })
  const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
  if (creditLedger.grantCredits) {
    await Effect.runPromise(
      creditLedger.grantCredits({
        accountId: "acct_l2_alice",
        grantId: "grant_l2_alice",
        amountMicros: 100_000_000, // $100.00 USD
        expiresAtMs: 4_102_444_800_000,
        grantType: "topup",
        reason: "Cloud USD Credits for RSI L2 verification"
      })
    )
  }

  const actionInvoke = ActionInvokeService.makeMemory({ persistence })
  const governance = WorkloadGovernanceService.makeMemory({ actionInvoke, persistence })
  const substrate = AutonomousSubstrateService.makeMemory({
    actionInvoke,
    creditLedger,
    persistence
  })
  WorkspaceDatabaseService.makeMemory({
    actionInvoke,
    storageRoot: dbStorageRoot,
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
    storageRoot: machineStorageRoot,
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
    sessionSecret: secret,
    apiTokens: new Map(),
    defaultDevAccount: "acct_l2_alice"
  })

  const grantService = CapabilityGrantService.makeMemory()
  const capabilityService = TestTimeCapabilityService.make({ grantService })
  const cloudRouter = makeOpenAgentsCloudRouter({
    capabilityService,
    doorAdapter: () => Effect.fail({ reason: "offline_l2_deterministic" })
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
        Layer.succeed(CreditLedgerService, creditLedger),
        Layer.succeed(OpenAgentsCloudRouter, cloudRouter),
        WorkerBackend.layerUnattached(),
        DesktopHostHub.layerMemory,
        WorkspaceService.layerFromEnv
      )
    )
  )

  const interactionLayer = InteractionService.layerMemory().pipe(Layer.provideMerge(baseControl))
  const builtCtx = await Effect.runPromise(Effect.scoped(Layer.build(interactionLayer)))
  const sessionEvents = Context.get(builtCtx, SessionEventStore)
  const sessionHub = Context.get(builtCtx, SessionHub)

  const synthLayer = RsiBenchmarkSynthesizer.Live.pipe(Layer.provide(NodePersistenceLayer))
  const synthCtx = await Effect.runPromise(Effect.scoped(Layer.build(synthLayer)))
  const benchmarkSynthesizer = Context.get(synthCtx, RsiBenchmarkSynthesizer)

  const rsiLoopLayer = RsiLoopService.layerFromEnv.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
        Layer.succeed(CreditLedgerService, creditLedger)
      )
    )
  )
  const rsiCtx = await Effect.runPromise(Effect.scoped(Layer.build(rsiLoopLayer)))
  const rsiLoopService = Context.get(rsiCtx, RsiLoopService)

  const shiftRunnerLayer = RsiAutonomousShiftRunner.makeLayer().pipe(
    Layer.provide(
      Layer.mergeAll(
        NodePersistenceLayer,
        Layer.succeed(ActionInvokeService, actionInvoke),
        Layer.succeed(RsiLoopService, rsiLoopService),
        Layer.succeed(RsiBenchmarkSynthesizer, benchmarkSynthesizer),
        Layer.succeed(CreditLedgerService, creditLedger),
        Layer.succeed(SessionEventStore, sessionEvents)
      )
    )
  )
  await Effect.runPromise(Effect.scoped(Layer.build(shiftRunnerLayer)))

  const chatControl = ChatControlToolService.makeMemory({
    actionInvoke,
    rsiLoopService,
    sessionEventStore: sessionEvents,
    sessionHub
  })

  const v1CoreLayer = PlatformV1CoreService.layerMemory({ cloudRouter }).pipe(
    Layer.provideMerge(interactionLayer)
  )
  const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(interactionLayer))
  const routesDeps = Layer.mergeAll(
    interactionLayer,
    v1CoreLayer,
    bridgeLayer,
    Layer.succeed(ChatControlToolService, chatControl)
  )
  const serverLayer = Layer.mergeAll(
    ActionInvokeRoutes,
    PlatformV1CoreRoutes,
    HttpServer.layerServices
  ).pipe(Layer.provide(routesDeps), Layer.provide(HttpServer.layerServices))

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
    const webRes = await handler(new Request(`http://127.0.0.1:${addr.port}${req.url || "/"}`, init))
    res.statusCode = webRes.status
    webRes.headers.forEach((v, k) => res.setHeader(k, v))
    res.end(Buffer.from(await webRes.arrayBuffer()))
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as { port: number }).port
  const origin = `http://127.0.0.1:${port}`
  const token = signSessionToken(
    {
      accountId: "acct_l2_alice",
      kind: "person",
      label: "Alice",
      email: "alice@openagents.com"
    },
    secret
  )

  return {
    tmpRoot,
    origin,
    token,
    handler,
    cloudRouter,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await dispose()
      persistence.close()
    }
  }
}

describe("RSI Launch Phase L2 — One Router rsi_service + oa-pro rsi + openagents-mcp (#14619)", () => {
  it("routes plain-English RSI prompts and /rsi hints to rsi_service with Cloud · Routed -> RSI Service receipt metadata while preserving all Episode 289 routes", async () => {
    const srv = await bootLiveRsiL2Server()
    try {
      const rsiPrompts = [
        "/rsi onboard --goal Improve checkout p95 latency",
        "Recursively self-improve our support triage benchmark suite with $25 monthly cap",
        "Hillclimb our terminal benchmark overnight with autonomous shifts",
        "Run Day-Zero calibration and ReAnchor policy tuning on our operator loop"
      ]

      for (const prompt of rsiPrompts) {
        const routed = await Effect.runPromise(
          srv.cloudRouter.routeTurn("acct_l2_alice", { prompt })
        )
        expect(routed.capabilityRoute).toBe("rsi_service")
        expect(routed.chosenEngine).toBe("rsi-service")
        expect(routed.receipt.line).toBe("Cloud · Routed -> RSI Service")
        expect(routed.receipt.target).toBe("RSI Service")
        expect(routed.receipt.onboardingDocPath).toBe(RSI_SERVICE_ONBOARDING_DOC_PATH)
        expect(routed.receipt.toolHints).toEqual(RSI_SERVICE_TOOL_HINTS)
      }

      // Live /v1/chat/completions HTTP call exposes `x-openagents-route` + `openagents_route` RSI hints
      const v1Res = await srv.handler(
        new Request(`${srv.origin}/v1/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${srv.token}`
          },
          body: JSON.stringify({
            model: "openagents",
            messages: [
              {
                role: "user",
                content: "Set up a recursive self-improvement loop with Day-Zero calibration"
              }
            ]
          })
        })
      )
      expect(v1Res.status).toBe(200)
      expect(v1Res.headers.get("x-openagents-route")).toBe("Cloud · Routed -> RSI Service")
      const v1Body = (await v1Res.json()) as {
        openagents_route: {
          receipt: string
          chosen_capability: string
          chosen_engine: string
          onboarding_doc_path: string
          tool_hints: Array<string>
        }
      }
      expect(v1Body.openagents_route.receipt).toBe("Cloud · Routed -> RSI Service")
      expect(v1Body.openagents_route.chosen_capability).toBe("rsi_service")
      expect(v1Body.openagents_route.chosen_engine).toBe("rsi-service")
      expect(v1Body.openagents_route.onboarding_doc_path).toBe("/agents/rsi.md")
      expect(v1Body.openagents_route.tool_hints).toContain("openagents.rsi_chat.onboard")

      // Existing Episode 289 non-RSI classifications remain intact
      const staticEval = await Effect.runPromise(
        srv.cloudRouter.routeTurn("acct_l2_alice", {
          prompt: "Draft an eval suite with holdout split and grading rubric for customer triage"
        })
      )
      expect(staticEval.capabilityRoute).toBe("eval_authoring")
      expect(staticEval.receipt.line).toBe("Cloud · Routed -> Eval Authoring")

      const knowledge = await Effect.runPromise(
        srv.cloudRouter.routeTurn("acct_l2_alice", {
          prompt: "Summarize the System One router architecture from our docs"
        })
      )
      expect(knowledge.capabilityRoute).toBe("knowledge_rag")
    } finally {
      await srv.close()
    }
  })

  it("executes full oa-pro rsi lifecycle (onboard -> calibrate -> start -> run-shift -> status -> cap -> pause -> resume -> scorecard) against live ActionInvokeService HTTP routes and built public/oa-pro.cjs", async () => {
    const srv = await bootLiveRsiL2Server()
    const wsDir = makeTempDir("oa-rsi-cli-ws-")
    try {
      const execPro = async (args: ReadonlyArray<string>) => {
        let out = ""
        let err = ""
        const code = await runOaProCli(args, {
          cwd: wsDir,
          env: {
            OA_CONTROL_PLANE_ORIGIN: srv.origin,
            OA_DESKTOP_TOKEN: srv.token
          },
          fetchImpl: (input, init) =>
            srv.handler(new Request(typeof input === "string" ? input : input.toString(), init)),
          stdout: (s) => {
            out += s
          },
          stderr: (s) => {
            err += s
          }
        })
        return { code, out, err }
      }

      // 1. onboard
      const onboard = await execPro([
        "rsi",
        "onboard",
        "--goal",
        "Improve checkout p95 latency",
        "--slug",
        "checkout-lat",
        "--template",
        "T1",
        "--cap-usd",
        "25",
        "--workspace",
        wsDir,
        "--json"
      ])
      expect(onboard.code).toBe(0)
      expect(onboard.err).toBe("")
      const onboardJson = JSON.parse(onboard.out) as Record<string, unknown>
      const loopId = String(onboardJson["loopId"] ?? "")
      expect(loopId).toMatch(/^rsi_/)
      expect(onboardJson["slug"]).toBe("checkout-lat")
      expect(onboardJson["currency"]).toBe("USD")
      expect(onboardJson["monthlyCapUsd"]).toBe("$25.00")
      expect(onboard.out).not.toMatch(FORBIDDEN_CRYPTO_RE)

      // 1b. calibrate (create uncalibrated loop via rpc, then calibrate via `oa-pro rsi calibrate` with simulated probe or verify calibrate on freshly created loop)
      const synthRpc = await execPro([
        "rpc",
        "openagents.rsi.synthesize_benchmark",
        "--input",
        JSON.stringify({
          template: "T1_repo_performance",
          slug: "calib-check-bench",
          repo_slug: "openagents/workspace",
          golden_test_cmd: "node -e 'process.exit(0)'",
          bench_cmd: "node -e 'process.stdout.write(\"{\\\"score_bps\\\":7500}\")'",
          direction: "maximize",
          unit_label: "score_bps",
          workload_count: 20
        })
      ])
      expect(synthRpc.code).toBe(0)
      const synthBenchId = String(
        ((JSON.parse(synthRpc.out) as Record<string, unknown>)["result"] as Record<string, unknown>)[
          "benchmark_id"
        ]
      )
      const createRpc = await execPro([
        "rpc",
        "openagents.rsi.create_loop",
        "--input",
        JSON.stringify({
          benchmark_id: synthBenchId,
          slug: "calib-check-loop",
          title: "Calibrate CLI Check Loop",
          monthly_cap_usd_micros: 15_000_000
        })
      ])
      expect(createRpc.code).toBe(0)
      const calibratedCli = await execPro([
        "rsi",
        "calibrate",
        "--loop",
        "calib-check-loop",
        "--trials",
        "3",
        "--json"
      ])
      expect(calibratedCli.code).toBe(0)
      const calibratedJson = JSON.parse(calibratedCli.out) as Record<string, unknown>
      expect((calibratedJson["loop"] as Record<string, unknown>)?.["status"]).toBe("ready")

      // 2. start
      const started = await execPro([
        "rsi",
        "start",
        "--loop",
        "checkout-lat",
        "--cap-usd",
        "30",
        "--json"
      ])
      expect(started.code).toBe(0)
      const startedJson = JSON.parse(started.out) as Record<string, unknown>
      expect(startedJson["status"]).toBe("active")
      expect(startedJson["monthlyCapUsd"]).toBe("$30.00")

      // 3. run-shift
      const shift = await execPro([
        "rsi",
        "run-shift",
        "--loop",
        loopId,
        "--workspace",
        wsDir,
        "--json"
      ])
      expect(shift.code).toBe(0)
      const shiftJson = JSON.parse(shift.out) as Record<string, unknown>
      expect(shiftJson["shift"]).toBeDefined()

      // 4. status (with & without --loop, JSON & human text)
      const statusDefault = await execPro(["rsi", "status", "--json"])
      expect(statusDefault.code).toBe(0)
      const statusObj = JSON.parse(statusDefault.out) as Record<string, unknown>
      expect(statusObj["loopId"]).toBe(loopId)
      expect(statusObj["currency"]).toBe("USD")

      const statusText = await execPro(["rsi", "status", "--loop", "checkout-lat"])
      expect(statusText.code).toBe(0)
      expect(statusText.out).toContain("USD")
      expect(statusText.out).not.toMatch(FORBIDDEN_CRYPTO_RE)

      // 5. cap --usd 50
      const capped = await execPro([
        "rsi",
        "cap",
        "--loop",
        "checkout-lat",
        "--usd",
        "50",
        "--json"
      ])
      expect(capped.code).toBe(0)
      const cappedJson = JSON.parse(capped.out) as Record<string, unknown>
      expect(cappedJson["monthlyCapUsdMicros"]).toBe(50_000_000)
      expect(cappedJson["monthlyCapUsd"]).toBe("$50.00")

      // 6. pause -> resume
      const paused = await execPro(["rsi", "pause", "--loop", "checkout-lat", "--json"])
      expect(paused.code).toBe(0)
      expect((JSON.parse(paused.out) as Record<string, unknown>)["status"]).toBe("paused_user")

      const resumed = await execPro(["rsi", "resume", "--loop", "checkout-lat", "--json"])
      expect(resumed.code).toBe(0)
      expect((JSON.parse(resumed.out) as Record<string, unknown>)["status"]).toBe("active")

      // 7. scorecard (Markdown & JSON)
      const scorecardMd = await execPro(["rsi", "scorecard", "--loop", "checkout-lat"])
      expect(scorecardMd.code).toBe(0)
      expect(scorecardMd.out).toContain("# RSI Scorecard")
      expect(scorecardMd.out).toContain("$50.00")
      expect(scorecardMd.out).not.toMatch(FORBIDDEN_CRYPTO_RE)

      const scorecardJsonRes = await execPro(["rsi", "scorecard", "--json"])
      expect(scorecardJsonRes.code).toBe(0)
      const scorecardJson = JSON.parse(scorecardJsonRes.out) as Record<string, unknown>
      expect(scorecardJson["schema"]).toBe("openagents.rsi.scorecard.v1")
      expect(scorecardJson["loopId"]).toBe(loopId)
      expect(scorecardJson["currency"]).toBe("USD")
      expect(scorecardJson["monthlyCapUsd"]).toBe("$50.00")

      // 8. Verify packaged standalone `public/oa-pro.cjs` binary over real loopback TCP!
      const builtProCjs = path.resolve(process.cwd(), "public/oa-pro.cjs")
      const { stdout: binOut } = await execFileAsync(
        process.execPath,
        [builtProCjs, "rsi", "scorecard", "--loop", "checkout-lat", "--json"],
        {
          cwd: wsDir,
          env: {
            ...process.env,
            OA_CONTROL_PLANE_ORIGIN: srv.origin,
            OA_DESKTOP_TOKEN: srv.token
          },
          encoding: "utf8",
          timeout: 15_000
        }
      )
      const binScorecard = JSON.parse(binOut) as Record<string, unknown>
      expect(binScorecard["loopId"]).toBe(loopId)
      expect(binScorecard["monthlyCapUsd"]).toBe("$50.00")
    } finally {
      await srv.close()
    }
  }, 30_000)

  it("exposes all 7 rsi_* tools in openagents-mcp tools/list and executes tools/call end-to-end via packaged public/openagents-mcp.mjs", async () => {
    const srv = await bootLiveRsiL2Server()
    const wsDir = makeTempDir("oa-rsi-mcp-ws-")
    try {
      // Test both TypeScript entrypoint AND packaged `public/openagents-mcp.mjs`
      // @ts-expect-error standalone ESM bundle in public/
      const builtMcp = await import("../../public/openagents-mcp.mjs")
      const cfg = { origin: srv.origin, token: srv.token, httpOnly: true }

      const listRes = await handleJsonRpcMessage(
        { jsonrpc: "2.0", id: "list-1", method: "tools/list" },
        cfg
      )
      const tools = ((listRes?.["result"] as Record<string, unknown>)?.["tools"] ?? []) as Array<{
        name: string
      }>
      const names = tools.map((t) => t.name)
      const expectedRsiTools = [
        "rsi_onboard",
        "rsi_start",
        "rsi_run_shift",
        "rsi_status",
        "rsi_pause",
        "rsi_resume",
        "rsi_set_cap"
      ]
      for (const expected of expectedRsiTools) {
        expect(names).toContain(expected)
      }

      const callBuiltMcp = async (toolName: string, args: Record<string, unknown>) => {
        const rpcRes = (await builtMcp.handleJsonRpcMessage(
          {
            jsonrpc: "2.0",
            id: `call-${toolName}`,
            method: "tools/call",
            params: { name: toolName, arguments: args }
          },
          cfg
        )) as {
          result: {
            isError: boolean
            structuredContent: Record<string, unknown>
            content: Array<{ text: string }>
          }
        }
        expect(rpcRes.result.isError).toBe(false)
        return rpcRes.result.structuredContent
      }

      const onboardOut = await callBuiltMcp("rsi_onboard", {
        goal_statement: "Improve repo test latency",
        slug: "mcp-triage-rsi",
        template: "T1",
        monthly_cap_usd: 20,
        workspace_dir: wsDir
      })
      const loopId = String(onboardOut["loopId"] ?? "")
      expect(loopId).toMatch(/^rsi_/)
      expect(onboardOut["currency"]).toBe("USD")
      expect(onboardOut["monthlyCapUsd"]).toBe("$20.00")

      const startOut = await callBuiltMcp("rsi_start", {
        loop_id: loopId,
        monthly_cap_usd: 25
      })
      expect(startOut["status"]).toBe("active")

      const shiftOut = await callBuiltMcp("rsi_run_shift", {
        loop_id: loopId,
        workspace_dir: wsDir
      })
      expect(shiftOut["shift"]).toBeDefined()

      const capOut = await callBuiltMcp("rsi_set_cap", {
        loop_id: loopId,
        monthly_cap_usd: 50
      })
      expect(capOut["monthlyCapUsdMicros"]).toBe(50_000_000)

      const pauseOut = await callBuiltMcp("rsi_pause", { loop_id: loopId })
      expect(pauseOut["status"]).toBe("paused_user")

      const resumeOut = await callBuiltMcp("rsi_resume", { loop_id: loopId })
      expect(resumeOut["status"]).toBe("active")

      const statusOut = await callBuiltMcp("rsi_status", {})
      expect(statusOut["loopId"]).toBe(loopId)
      expect(statusOut["currency"]).toBe("USD")
      expect(JSON.stringify(statusOut)).not.toMatch(FORBIDDEN_CRYPTO_RE)
    } finally {
      await srv.close()
    }
  }, 30_000)
})
