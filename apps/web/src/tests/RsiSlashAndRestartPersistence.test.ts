// @vitest-environment happy-dom
/**
 * End-to-End `@effect/vitest` Suite for RSI Launch Phase L1 (`#14618`):
 *
 * 1. Deterministic `< 50 ms` `/rsi` Slash Command Execution End-to-End:
 *    - `/rsi Reduce checkout p95 latency` -> `< 50 ms` turnkey onboarding + Day-Zero calibration ->
 *      `SessionEventStore` contains user + assistant `_card: "rsi_calibration"` & `ChatAppShell` renders card!
 *    - `/rsi cap <loopId> $50` AND `/rsi cap $75` -> both parse cleanly and update `monthlyCapUsdMicros` in SQLite!
 *    - `/rsi pause`, `/rsi resume`, `/rsi status`, `/rsi run-shift`, and `/rsi cap invalid` ->
 *      all execute deterministically in `< 50 ms` and update `SessionEventStore` + `deriveConversationRsiLoopSnapshot`!
 * 2. Cold Server Restart Survival E2E (`temp.sqlite` + real temp workspace + real OS Node subprocess scorer):
 *    - Boot Server Instance #1 against `temp.sqlite` -> onboard & start a loop with declarative
 *      `autonomousMutatorSpec` (`patchRecipes` Shift 1 dead-end + `reanchorPolicy` / `patchRecipes` Shift 2 winner) ->
 *      dispose Server Instance #1 completely!
 *    - Boot brand-new Server Instance #2 against the SAME `temp.sqlite` (zero in-memory closures carried over!) ->
 *      Tick 1 (`SubstrateSchedulerDaemon.runOnce`) hits Wald SPRT bailout & persists dead-end in `rsi_dead_ends` ->
 *      Tick 2 skips Shift 1's dead-end, promotes Champion `#1` on blind `Confirm` ABBA, debits USD-micros, and
 *      emits `_card: "rsi_promotion"` into `SessionEventStore`!
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { extractMessageRsiCards } from "@openagentsinc/ui/ai"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import {
  deriveConversationRsiLoopSnapshot,
  resetRsiClientLoopOverrides
} from "../client/components/rsiSidebarBridge.ts"
import { ChatAppShell, ChatAppShellCommandsLive } from "../client/shell/ChatAppShell.ts"
import {
  ChatTransport,
  type ChatConversationSnapshot,
  type ChatTransportService
} from "../client/shell/ChatTransport.ts"
import { type ActionCallerContext, ActionInvokeService } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { ChatControlToolService } from "../server/ChatControlToolService.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { DogfoodSystemsService } from "../server/DogfoodSystemsService.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { SessionControlRoutes } from "../server/routes/sessionControlRoutes.ts"
import { RsiAutonomousShiftRunner } from "../server/RsiAutonomousShiftRunner.ts"
import { RsiBenchmarkSynthesizer } from "../server/RsiBenchmarkSynthesizer.ts"
import { RsiLoopService } from "../server/RsiLoopService.ts"
import { RsiSlashCommandDispatcher } from "../server/rsiSlashCommandDispatcher.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { loadConversationSnapshot, SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { makeSubstrateSchedulerDaemon } from "../server/SubstrateSchedulerDaemon.ts"
import { makeSqliteSubstratePersistence } from "../server/substrateSqliteStore.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { WorkloadGovernanceService } from "../server/WorkloadGovernanceService.ts"
import { WorkspaceDatabaseService } from "../server/WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "../server/WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "../server/WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "../server/WorkspaceMachineService.ts"
import { WorkspaceService } from "../server/WorkspaceService.ts"
import { WorkspaceWebsiteService } from "../server/WorkspaceWebsiteService.ts"

const FORBIDDEN_CRYPTO_RE = /\b(sats?|satoshis|bitcoin|btc|lightning|lnurl|bolt11|wallet)\b/i

const aliceCaller: ActionCallerContext = {
  accountId: "acct_alice",
  kind: "person",
  label: "Alice",
  email: "alice@openagents.com",
  sessionId: "ses_alice_l1",
  scopes: ["mcp:read", "mcp:write", "mcp:admin"],
  origin: "http://127.0.0.1"
}

const bootSqliteRsiServerInstance = async (params: {
  readonly sqlitePath: string
  readonly dbStorageRoot: string
  readonly machineStorageRoot: string
  readonly holderId: string
  readonly initialCreditMicros?: number | undefined
}) => {
  const secret = "rsi-launch-l1-session-secret-0123456789!"
  const persistence = makeSqliteSubstratePersistence({ dbPath: params.sqlitePath })

  const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
  const initialCredits = params.initialCreditMicros ?? 100_000_000 // $100.00
  if (initialCredits > 0 && creditLedger.grantCredits) {
    await Effect.runPromise(
      creditLedger.grantCredits({
        accountId: "acct_alice",
        grantId: `grant_${params.holderId}`,
        amountMicros: initialCredits,
        expiresAtMs: 4_102_444_800_000,
        grantType: "topup",
        reason: "Cloud USD Credits for RSI L1"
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
    storageRoot: params.dbStorageRoot,
    persistence
  })
  const workspaceFunctions = WorkspaceFunctionService.makeMemory({
    actionInvoke,
    workloadGovernance: governance,
    autonomousSubstrate: substrate,
    persistence
  })
  const machineSvc = WorkspaceMachineService.makeMemory({
    actionInvoke,
    storageRoot: params.machineStorageRoot,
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
    defaultDevAccount: "acct_dev"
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
        WorkerBackend.layerUnattached(),
        DesktopHostHub.layerMemory,
        WorkspaceService.layerFromEnv
      )
    )
  )
  const interactionLayer = InteractionService.layerMemory().pipe(Layer.provideMerge(baseControl))
  const builtCtx = await Effect.runPromise(Effect.scoped(Layer.build(interactionLayer)))
  const interactionSvc = Context.get(builtCtx, InteractionService)
  const sessionEvents = Context.get(builtCtx, SessionEventStore)
  const sessionHub = Context.get(builtCtx, SessionHub)

  const dogfoodSystems = DogfoodSystemsService.makeMemory({
    actionInvoke,
    autonomousSubstrate: substrate,
    interactionService: interactionSvc,
    persistence
  })

  // Fresh RsiBenchmarkSynthesizer instance (zero shared in-memory bundles across restarts!)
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
  const shiftCtx = await Effect.runPromise(Effect.scoped(Layer.build(shiftRunnerLayer)))
  const shiftRunner = Context.get(shiftCtx, RsiAutonomousShiftRunner)

  const chatControl = ChatControlToolService.makeMemory({
    actionInvoke,
    rsiLoopService,
    sessionEventStore: sessionEvents,
    sessionHub
  })

  const slashDispatcher = RsiSlashCommandDispatcher.make({
    actionInvoke,
    rsiLoopService,
    rsiShiftRunner: shiftRunner,
    sessionEventStore: sessionEvents,
    sessionHub
  })

  const schedulerDaemon = await Effect.runPromise(
    makeSubstrateSchedulerDaemon({
      config: {
        enabled: true,
        tickIntervalMs: 5_000,
        maxBackoffMs: 30_000,
        leaseTtlMs: 30_000,
        jitterBps: 0,
        maxConsecutiveFailures: 3,
        holderId: params.holderId,
        leaseKey: "substrate:l1:primary",
        fleetProbeEnabled: false,
        slackSupportBridgeEnabled: false
      },
      actionInvoke,
      autonomousSubstrate: substrate,
      workspaceFunctions,
      workspaceMachines: machineSvc,
      dogfoodSystems,
      rsiShiftRunner: shiftRunner,
      persistence
    })
  )

  const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(interactionLayer))
  const routesDeps = Layer.mergeAll(
    interactionLayer,
    bridgeLayer,
    Layer.succeed(ChatControlToolService, chatControl),
    Layer.succeed(RsiSlashCommandDispatcher, slashDispatcher)
  )
  const serverLayer = Layer.mergeAll(
    SessionControlRoutes,
    ActionInvokeRoutes,
    HttpServer.layerServices
  ).pipe(Layer.provide(routesDeps), Layer.provide(HttpServer.layerServices))

  const { handler, dispose } = HttpRouter.toWebHandler(serverLayer)
  const aliceToken = signSessionToken(
    { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
    secret
  )

  const postTurnHttp = async (
    convId: string,
    task: string,
    extra?: Record<string, unknown>
  ): Promise<{ readonly status: number; readonly latencyMs: number; readonly snapshot: SessionSnapshot }> => {
    const t0 = performance.now()
    const res = await handler(
      new Request(`http://127.0.0.1/api/sessions/${encodeURIComponent(convId)}/turn`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${aliceToken}`
        },
        body: JSON.stringify({ task, ...(extra ?? {}) })
      })
    )
    const snapshot = (await res.json()) as SessionSnapshot
    const latencyMs = performance.now() - t0
    return { status: res.status, latencyMs, snapshot }
  }

  const invoke = async (
    scope: "account" | "project",
    scopeId: string,
    action: string,
    input: Readonly<Record<string, unknown>> = {}
  ): Promise<Readonly<Record<string, unknown>>> => {
    const env = await Effect.runPromise(
      actionInvoke.invoke({
        caller: aliceCaller,
        request: {
          action,
          scope,
          scope_id: scopeId,
          input,
          options: { version: 1 }
        }
      })
    )
    return (env.result ?? {}) as Readonly<Record<string, unknown>>
  }

  const closeInstance = async () => {
    persistence.flushAll()
    await schedulerDaemon.releaseLease().pipe(Effect.runPromise)
    await dispose()
    persistence.close()
  }

  return {
    persistence,
    creditLedger,
    actionInvoke,
    sessionEvents,
    sessionHub,
    rsiLoopService,
    shiftRunner,
    slashDispatcher,
    schedulerDaemon,
    handler,
    aliceToken,
    postTurnHttp,
    invoke,
    closeInstance
  }
}

const setupColdRestartScorerWorkspace = (workspaceDir: string, oracleDir: string) => {
  const cats = ["billing", "incident", "security"] as const
  const cases: Array<{
    readonly caseId: string
    readonly category: string
    readonly groupId: string
    readonly prob: number
    readonly truth: boolean
    readonly prompt: string
  }> = []

  for (let i = 0; i < 45; i += 1) {
    const cat = cats[i % cats.length]!
    const m = i % 9
    const prob = m < 3 ? 0.88 : m < 7 ? 0.48 : 0.12
    const truth = m < 7
    cases.push({
      caseId: `case_${String(i + 1).padStart(2, "0")}`,
      category: cat,
      groupId: `grp_${i % 10}`,
      prob,
      truth,
      prompt: `Escalation audit case ${i + 1} (${cat})`
    })
  }

  const oracleTable: Record<string, { readonly prob: number; readonly truth: boolean }> = {}
  for (const c of cases) {
    oracleTable[c.caseId] = { prob: c.prob, truth: c.truth }
  }
  const oraclePath = path.join(oracleDir, "ground-truth.json")
  fs.writeFileSync(oraclePath, JSON.stringify(oracleTable, null, 2), "utf8")

  const initialPolicyDoc = {
    model_identity: "qwen4-35b-a3b-colleague",
    prompt_spec: "Decide whether an inbound customer thread requires immediate engineering escalation.",
    decision: {
      thresholds: {
        needs_escalation: 0.82
      }
    }
  }
  const policyPath = path.join(workspaceDir, "policy.json")
  fs.writeFileSync(policyPath, `${JSON.stringify(initialPolicyDoc, null, 2)}\n`, "utf8")

  const devExamplesPath = path.join(workspaceDir, "dev-examples.json")
  fs.writeFileSync(
    devExamplesPath,
    JSON.stringify(
      cases.slice(0, 20).map((c) => ({
        exampleId: c.caseId,
        groupId: c.groupId,
        probabilities: { needs_escalation: c.prob },
        expectedBooleans: { needs_escalation: c.truth }
      })),
      null,
      2
    ),
    "utf8"
  )

  const scorerScriptPath = path.join(oracleDir, "real-scorer.mjs")
  fs.writeFileSync(
    scorerScriptPath,
    [
      'import fs from "node:fs";',
      'import path from "node:path";',
      `const oracle = JSON.parse(fs.readFileSync(${JSON.stringify(oraclePath)}, "utf8"));`,
      'const stdinText = fs.readFileSync(0, "utf8").trim();',
      "const req = stdinText ? JSON.parse(stdinText) : {};",
      'if (req.probeMode === "null_probe") {',
      '  process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: false, score_bps: 0, golden_regressed: false, harness_errors: 0 }) + "\\n");',
      "  process.exit(1);",
      "}",
      'const policyFile = path.join(process.cwd(), "policy.json");',
      "if (!fs.existsSync(policyFile)) {",
      '  process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: false, score_bps: 0, golden_regressed: true, harness_errors: 0 }) + "\\n");',
      "  process.exit(1);",
      "}",
      'const policy = JSON.parse(fs.readFileSync(policyFile, "utf8"));',
      'if (policy.model_identity !== "qwen4-35b-a3b-colleague") {',
      '  process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: false, score_bps: 0, golden_regressed: true, harness_errors: 0 }) + "\\n");',
      "  process.exit(0);",
      "}",
      "const threshold = Number(policy?.decision?.thresholds?.needs_escalation ?? 0.5);",
      "const ids = Array.isArray(req.caseIds) && req.caseIds.length > 0 ? req.caseIds : Object.keys(oracle);",
      "let hits = 0;",
      "for (const id of ids) {",
      "  const item = oracle[id];",
      "  if (!item) continue;",
      "  const pred = item.prob >= threshold;",
      "  if (pred === item.truth) hits += 1;",
      "}",
      "const scoreBps = ids.length > 0 ? Math.round((hits / ids.length) * 10000) : 0;",
      'process.stdout.write(JSON.stringify({ schema: "openagents.rsi.score.v1", passed: true, score_bps: scoreBps, golden_regressed: false, harness_errors: 0 }) + "\\n");'
    ].join("\n"),
    "utf8"
  )

  return {
    cases,
    policyPath,
    initialPolicyText: fs.readFileSync(policyPath, "utf8"),
    scorerScriptPath
  }
}

describe("RSI Launch L1 (#14618): Deterministic /rsi Slash Execution & SQLite Restart-Safe Shift Mutator Persistence", () => {
  it("1. executes /rsi onboard, cap (<loopId> $50 & $75), pause, resume, status, invalid, and ChatAppShell composer submission deterministically in < 50 ms", async () => {
    resetRsiClientLoopOverrides()
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-l1-slash-"))
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    const srv = await bootSqliteRsiServerInstance({
      sqlitePath,
      dbStorageRoot: path.join(tmpDir, "dbs"),
      machineStorageRoot: path.join(tmpDir, "machines"),
      holderId: "sched_l1_slash"
    })

    try {
      const convId = "conv_rsi_slash_e2e"

      // Warm JIT + SQLite prepared statements once before measuring < 50 ms steady-state latency
      const helpRes = await srv.postTurnHttp(convId, "/rsi --help")
      expect(helpRes.status).toBe(202)
      expect(helpRes.snapshot.messages.at(-1)?.text).toContain("Usage: /rsi")
      expect(helpRes.snapshot.messages.at(-1)?.text).not.toMatch(FORBIDDEN_CRYPTO_RE)
      await srv.postTurnHttp("conv_rsi_jit_warmup", "/rsi Warmup latency benchmark")

      // 1a. `/rsi Reduce checkout p95 latency` -> < 50 ms deterministic onboarding + `_card: "rsi_calibration"`
      const onboardTurn = await srv.postTurnHttp(convId, "/rsi Reduce checkout p95 latency")
      expect(onboardTurn.status).toBe(202)
      expect(onboardTurn.latencyMs).toBeLessThan(50)

      const onboardAssistant = onboardTurn.snapshot.messages.at(-1)!
      expect(onboardAssistant.role).toBe("assistant")
      expect(onboardAssistant.text).not.toMatch(FORBIDDEN_CRYPTO_RE)

      const extractedOnboard = extractMessageRsiCards(onboardAssistant, onboardAssistant.text)
      expect(extractedOnboard.calibrations).toHaveLength(1)
      const loopId = extractedOnboard.calibrations[0]!.loopId
      expect(loopId).toMatch(/^rsi_/)
      expect(extractedOnboard.calibrations[0]!.card.nullProbePassed).toBe(true)
      expect(extractedOnboard.calibrations[0]!.card.confirmHoldoutSealed).toBe(true)

      // Verify turnkey `autonomousMutatorSpec` was persisted on `StoredRsiLoopRecord` in SQLite
      const storedAfterOnboard = await Effect.runPromise(
        srv.rsiLoopService.getLoopRecordInternal("account", "acct_alice", loopId)
      )
      expect(storedAfterOnboard).not.toBeNull()
      expect(storedAfterOnboard?.autonomousMutatorSpec?.boundedReflection?.targetRelPath).toContain(
        ".openagents/rsi/"
      )

      // 1b. `/rsi cap <loopId> $50` (loopId BEFORE $50 — dogfood bug fix!) AND `/rsi cap $75`
      const capWithLoopRes = await srv.postTurnHttp(convId, `/rsi cap ${loopId} $50`)
      expect(capWithLoopRes.status).toBe(202)
      expect(capWithLoopRes.latencyMs).toBeLessThan(50)
      const recCap50 = await Effect.runPromise(
        srv.rsiLoopService.getLoopRecordInternal("account", "acct_alice", loopId)
      )
      expect(recCap50?.spec.budget.monthlyCapUsdMicros).toBe(50_000_000)

      const capDirectRes = await srv.postTurnHttp(convId, "/rsi cap $75")
      expect(capDirectRes.status).toBe(202)
      expect(capDirectRes.latencyMs).toBeLessThan(50)
      const recCap75 = await Effect.runPromise(
        srv.rsiLoopService.getLoopRecordInternal("account", "acct_alice", loopId)
      )
      expect(recCap75?.spec.budget.monthlyCapUsdMicros).toBe(75_000_000)
      expect(
        deriveConversationRsiLoopSnapshot({ messages: capDirectRes.snapshot.messages })
          ?.monthlyCapUsdMicros
      ).toBe(75_000_000)

      // 1c. `/rsi resume` (starts calibrated loop -> active), `/rsi pause` (-> paused_user), `/rsi resume` (-> active), `/rsi status`
      const startViaResume = await srv.postTurnHttp(convId, "/rsi resume")
      expect(startViaResume.latencyMs).toBeLessThan(50)
      expect(
        deriveConversationRsiLoopSnapshot({ messages: startViaResume.snapshot.messages })?.status
      ).toBe("active")

      const pauseTurn = await srv.postTurnHttp(convId, "/rsi pause")
      expect(pauseTurn.latencyMs).toBeLessThan(50)
      expect(
        deriveConversationRsiLoopSnapshot({ messages: pauseTurn.snapshot.messages })?.status
      ).toBe("paused_user")

      // `/rsi run-shift` while paused executes deterministically in < 50 ms (`skipped_inactive` receipt)
      const pausedRunShiftTurn = await srv.postTurnHttp(convId, "/rsi run-shift")
      expect(pausedRunShiftTurn.status).toBe(202)
      expect(pausedRunShiftTurn.latencyMs).toBeLessThan(50)
      expect(pausedRunShiftTurn.snapshot.messages.at(-1)?.text).toContain("skipped_inactive")

      const resumeTurn = await srv.postTurnHttp(convId, `/rsi resume ${loopId}`)
      expect(resumeTurn.latencyMs).toBeLessThan(50)
      expect(
        deriveConversationRsiLoopSnapshot({ messages: resumeTurn.snapshot.messages })?.status
      ).toBe("active")

      const statusTurn = await srv.postTurnHttp(convId, "/rsi status")
      expect(statusTurn.latencyMs).toBeLessThan(50)
      const statusAssistant = statusTurn.snapshot.messages.at(-1)!
      expect(extractMessageRsiCards(statusAssistant, statusAssistant.text).calibrations).toHaveLength(1)
      expect(statusAssistant.text).not.toMatch(FORBIDDEN_CRYPTO_RE)

      // 1d. Verify `ChatAppShell` composer (`ExecutedSlashCommand` / `SubmittedPrompt`) routes `/rsi ...` cleanly without stripping `/rsi`
      const sentPrompts: Array<string> = []
      const shellTransport: ChatTransportService = {
        platform: "mobile",
        listSidebar: () =>
          Effect.succeed({
            conversations: [
              {
                id: "conv_shell_slash",
                title: "Mobile RSI Slash",
                projectId: null,
                updatedMs: 1_700_000_000_000,
                pinned: false,
                running: false
              }
            ],
            projects: [],
            activeTeamId: null
          }),
        loadConversation: (cid) =>
          Effect.succeed({
            conversationId: cid,
            title: "Mobile RSI Slash",
            running: false,
            messages: []
          }),
        createConversation: () => Effect.succeed({ conversationId: "conv_shell_slash" }),
        sendMessage: ({ conversationId, prompt }) =>
          Effect.tryPromise({
            try: async () => {
              sentPrompts.push(prompt)
              const turnOut = await srv.postTurnHttp(conversationId, prompt)
              const snap: ChatConversationSnapshot = {
                conversationId,
                title: turnOut.snapshot.title || "Mobile RSI Slash",
                running: false,
                messages: turnOut.snapshot.messages.map((m, idx) => ({
                  id: m.id || `m-${idx}`,
                  role: m.role,
                  text: m.text,
                  streaming: false,
                  errorText: "",
                  createdMs: 1_700_000_000_000 + idx
                }))
              }
              return { accepted: true, conversationId, snapshot: snap }
            },
            catch: (err) => {
              throw err
            }
          }),
        stopTurn: () => Effect.void,
        loadRightRailInfo: () =>
          Effect.succeed({
            executionTarget: "cloud",
            environmentName: "Cloud Sandbox",
            repoSlug: "acme/checkout",
            branchName: "main",
            diffFiles: [],
            connectors: []
          }),
        toggleVoice: () => Effect.succeed({ status: "idle" as const }),
        stopVoice: () => Effect.void,
        getRecoveryStatus: () =>
          Effect.succeed({
            unlocked: true,
            hasRecoveryKey: true,
            accountId: "acct_alice",
            isDesktop: false
          }),
        generateRecoveryKey: () => Effect.succeed({ ok: true, recoveryKey: "rk", error: null }),
        unlockWithRecoveryKey: () => Effect.succeed({ ok: true, error: null })
      }

      const shellLayer = Layer.provideMerge(
        ChatAppShellCommandsLive,
        Layer.succeed(ChatTransport, shellTransport)
      )
      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(ChatAppShell, {
            initialConversationId: "conv_shell_slash",
            accountId: "acct_alice",
            userLabel: "Alice",
            creditsBadge: "$100.00",
            signedIn: true
          })
          yield* TestHost.settle
          yield* play.type(Locator.testId("chat-shell-input"), "/rsi Optimize mobile startup latency")
          yield* play.click(Locator.testId("chat-shell-send"))
          yield* TestHost.settle

          // Verified: ChatAppShell passed `/rsi Optimize mobile startup latency` intact (not stripped!),
          // and hydrated the returned `_card: "rsi_calibration"` + right-rail `RsiChatInfoSection`!
          expect(sentPrompts).toEqual(["/rsi Optimize mobile startup latency"])
          yield* play.expect(Locator.testId("rsi-onboarding-calibration-card")).toExist()
          yield* play.expect(Locator.testId("rsi-chat-info-section")).toExist()
        }).pipe(
          Effect.scoped,
          Effect.provide(Layer.mergeAll(TestHost.layer(), shellLayer))
        )
      )
    } finally {
      resetRsiClientLoopOverrides()
      await srv.closeInstance()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("2. survives cold server restart against SQLite WAL: Instance #1 onboards declarative autonomousMutatorSpec & disposes -> Instance #2 runs SubstrateSchedulerDaemon ticks (Tick 1 SPRT dead-end bailout -> Tick 2 skips dead-end, promotes Champion #1 via blind Confirm ABBA, debits USD-micros, emits _card: rsi_promotion, and supports /rsi run-shift)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-l1-restart-"))
    const workspaceDir = path.join(tmpDir, "target-repo")
    const oracleDir = path.join(tmpDir, "sealed-oracle")
    const dbStorageRoot = path.join(tmpDir, "dbs")
    const machineStorageRoot = path.join(tmpDir, "machines")
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    fs.mkdirSync(workspaceDir, { recursive: true })
    fs.mkdirSync(oracleDir, { recursive: true })

    const fx = setupColdRestartScorerWorkspace(workspaceDir, oracleDir)
    const badPolicyJson = `${JSON.stringify(
      {
        model_identity: "qwen4-35b-a3b-colleague",
        prompt_spec: "Decide whether an inbound customer thread requires immediate engineering escalation.",
        decision: { thresholds: { needs_escalation: 0.99 } }
      },
      null,
      2
    )}\n`
    const winningPolicyJson = `${JSON.stringify(
      {
        model_identity: "qwen4-35b-a3b-colleague",
        prompt_spec: "Decide whether an inbound customer thread requires immediate engineering escalation.",
        decision: { thresholds: { needs_escalation: 0.3 } }
      },
      null,
      2
    )}\n`

    let loopId = ""
    let scheduleCreatedAtMs = 0

    // =========================================================================
    // PHASE A: Boot Server Instance #1 -> onboard & start declarative loop -> DISPOSE!
    // =========================================================================
    const srv1 = await bootSqliteRsiServerInstance({
      sqlitePath,
      dbStorageRoot,
      machineStorageRoot,
      holderId: "sched_instance_1",
      initialCreditMicros: 50_000_000
    })

    try {
      const synthRes = await srv1.invoke("account", "acct_alice", "openagents.rsi.synthesize_benchmark", {
        template: "T6_custom_scorer",
        slug: "restart-escalation-rsi",
        scorer_kind: "command",
        executable: process.execPath,
        args: [fx.scorerScriptPath],
        direction: "maximize",
        unit_label: "Pass@1 (%)",
        confirm_trials_per_case: 2,
        forbidden_path_globs: ["**/real-scorer.mjs", "**/*.test.*"],
        cases: fx.cases.map((c) => ({
          case_id: c.caseId,
          category: c.category,
          prompt: c.prompt,
          candidate_input: {
            groupId: c.groupId,
            probabilities: { needs_escalation: c.prob }
          },
          verifier_ground_truth: {
            expectedBooleans: { needs_escalation: c.truth }
          }
        }))
      })
      const benchmarkId = String(synthRes["benchmark_id"])

      // Create loop with SQLite-persisted declarative `autonomous_mutator_spec` + `workspace_dir`
      // Shift 1 recipe (`bad_thresh_099`) degrades high-prob Canary cases -> SPRT bailout & dead-end!
      // Shift 2 recipe (`win_thresh_030`) rescues medium-prob positives -> promotes Champion #1!
      const createRes = await srv1.invoke("account", "acct_alice", "openagents.rsi.create_loop", {
        slug: "restart-escalation-rsi",
        title: "Restart-Safe Escalation RSI",
        goal_statement: "Optimize escalation policy across cold restarts.",
        benchmark_id: benchmarkId,
        conversation_id: "conv_cold_restart_e2e",
        workspace_dir: workspaceDir,
        promotion_mode: "refinery_auto_merge",
        allowed_levers: ["L-A_prompt_context", "L-C_repo_code_harness", "L-D_operator_policy"],
        monthly_cap_usd_micros: 25_000_000,
        min_account_floor_usd_micros: 5_000_000,
        max_experiment_usd_micros: 2_000_000,
        autonomous_mutator_spec: {
          boundedReflection: {
            targetRelPath: "playbook.md",
            maxPromptBytes: 8_192,
            forbiddenSubstrings: ["confirm.json"]
          },
          patchRecipes: [
            {
              id: "bad_thresh_099",
              lever: "L-C_repo_code_harness",
              failureCode: "F4_TOOL_GRAMMAR_TRUNC",
              hypothesisSummary: "Over-tighten escalation threshold to 0.99",
              targetRelPath: "policy.json",
              nextContent: badPolicyJson,
              estimatedProposerCostUsdMicros: 10_000
            },
            {
              id: "win_thresh_030",
              lever: "L-C_repo_code_harness",
              failureCode: "F4_TOOL_GRAMMAR_TRUNC",
              hypothesisSummary: "Calibrate escalation threshold to 0.30 midpoint",
              targetRelPath: "policy.json",
              nextContent: winningPolicyJson,
              estimatedProposerCostUsdMicros: 10_000
            }
          ]
        }
      })
      loopId = String((createRes["loop"] as { readonly loopId: string }).loopId)

      const prevCwd = process.cwd()
      process.chdir(workspaceDir)
      try {
        const calibRes = await srv1.invoke("account", "acct_alice", "openagents.rsi.calibrate", {
          loop_id: loopId,
          calibration_trials: 3,
          calibration_usd_micros: 100_000
        })
        expect(calibRes["admitted"]).toBe(true)
        expect(calibRes["confirmProtected403Verified"]).toBe(true)
      } finally {
        process.chdir(prevCwd)
      }

      const startRes = await srv1.invoke("account", "acct_alice", "openagents.rsi.start", {
        loop_id: loopId,
        rrule: "FREQ=MINUTELY;INTERVAL=5",
        conversation_id: "conv_cold_restart_e2e"
      })
      expect((startRes["loop"] as { readonly status: string }).status).toBe("active")

      const rec1 = await Effect.runPromise(
        srv1.rsiLoopService.getLoopRecordInternal("account", "acct_alice", loopId)
      )
      expect(rec1?.workspaceDir).toBe(workspaceDir)
      expect(rec1?.autonomousMutatorSpec?.patchRecipes).toHaveLength(2)
      scheduleCreatedAtMs = rec1?.spec.updatedAtMs ?? Date.now()
    } finally {
      // Completely dispose Server Instance #1!
      await srv1.closeInstance()
    }

    // =========================================================================
    // PHASE B: Boot brand-new Server Instance #2 against the SAME `temp.sqlite`!
    // =========================================================================
    const srv2 = await bootSqliteRsiServerInstance({
      sqlitePath,
      dbStorageRoot,
      machineStorageRoot,
      holderId: "sched_instance_2",
      initialCreditMicros: 50_000_000
    })

    try {
      // Verify Instance #2 hydrated `StoredRsiLoopRecord` + `autonomousMutatorSpec` + `synthesizedBundle` from SQLite
      const hydratedRec = await Effect.runPromise(
        srv2.rsiLoopService.getLoopRecordInternal("account", "acct_alice", loopId)
      )
      expect(hydratedRec).not.toBeNull()
      expect(hydratedRec?.spec.status).toBe("active")
      expect(hydratedRec?.workspaceDir).toBe(workspaceDir)
      expect(hydratedRec?.autonomousMutatorSpec?.patchRecipes).toHaveLength(2)
      expect(hydratedRec?.synthesizedBundle?.benchmarkId).toBe(
        hydratedRec?.spec.benchmark.benchmarkId
      )

      // Tick 1 on Instance #2 (+6 minutes): executes Shift 1 (`bad_thresh_099`) -> SPRT bailout & dead-end!
      const tick1 = await Effect.runPromise(
        srv2.schedulerDaemon.runOnce({ nowMs: scheduleCreatedAtMs + 6 * 60_000 })
      )
      expect(tick1.acquiredLease).toBe(true)
      expect(tick1.schedulesTriggered).toBe(1)
      expect(tick1.rsiShiftsExecuted).toBe(1)
      expect(tick1.rsiPromotionsCount).toBe(0)

      // Workspace `policy.json` was cleanly rolled back after Shift 1 failed
      expect(fs.readFileSync(fx.policyPath, "utf8")).toBe(fx.initialPolicyText)

      // Verify dead-end was persisted in SQLite `rsi_dead_ends`
      const ledgerAfterTick1 = await srv2.invoke("account", "acct_alice", "openagents.rsi.ledger", {
        loop_id: loopId
      })
      const deadEnds1 = ledgerAfterTick1["dead_ends"] as Array<Record<string, unknown>>
      expect(deadEnds1.length).toBe(1)

      const balanceBeforeTick2 = (
        await Effect.runPromise(srv2.creditLedger.getAccountSummary("acct_alice"))
      ).balanceUsdMicros

      // Tick 2 on Instance #2 (+12 minutes): skips `bad_thresh_099` dead-end, applies `win_thresh_030`,
      // ascends Rung 0..3 (blind Confirm ABBA), promotes Champion #1, debits USD-micros, and emits `_card: "rsi_promotion"`!
      const tick2 = await Effect.runPromise(
        srv2.schedulerDaemon.runOnce({ nowMs: scheduleCreatedAtMs + 12 * 60_000 })
      )
      expect(tick2.acquiredLease).toBe(true)
      expect(tick2.schedulesTriggered).toBe(1)
      expect(tick2.rsiShiftsExecuted).toBe(1)
      expect(tick2.rsiPromotionsCount).toBe(1)

      // Winning policy is now live in workspaceDir
      expect(fs.readFileSync(fx.policyPath, "utf8")).toBe(winningPolicyJson)

      // USD-micros debited cleanly in CreditLedgerService
      const balanceAfterTick2 = (
        await Effect.runPromise(srv2.creditLedger.getAccountSummary("acct_alice"))
      ).balanceUsdMicros
      expect(balanceAfterTick2).toBeLessThan(balanceBeforeTick2)

      // SessionEventStore (`conv_cold_restart_e2e`) received `_card: "rsi_promotion"` turn!
      const loadedConv = await Effect.runPromise(
        loadConversationSnapshot(srv2.sessionEvents, "acct_alice", "conv_cold_restart_e2e")
      )
      expect(loadedConv).not.toBeNull()
      expect(loadedConv!.snapshot.messages.length).toBeGreaterThanOrEqual(1)
      const promoMsg = loadedConv!.snapshot.messages.at(-1)!
      const promoExtracted = extractMessageRsiCards(promoMsg, promoMsg.text)
      expect(promoExtracted.promotions).toHaveLength(1)
      expect(promoExtracted.promotions[0]!.receipt.kind).toBe("promoted")
      expect(promoMsg.text).not.toMatch(FORBIDDEN_CRYPTO_RE)

      // Also verify `/rsi status` after promotion emits `_card: "rsi_promotion"` in < 50 ms!
      const statusAfterPromo = await srv2.postTurnHttp("conv_cold_restart_e2e", "/rsi status")
      expect(statusAfterPromo.latencyMs).toBeLessThan(50)
      const statusMsg = statusAfterPromo.snapshot.messages.at(-1)!
      expect(extractMessageRsiCards(statusMsg, statusMsg.text).promotions).toHaveLength(1)

      // Also configure `reanchorPolicy` (`devExamplesPath: "dev-examples.json"`) via `openagents.rsi.configure_mutator`
      // and execute `/rsi run-shift` via slash dispatcher!
      fs.writeFileSync(fx.policyPath, fx.initialPolicyText, "utf8")
      await srv2.invoke("account", "acct_alice", "openagents.rsi.configure_mutator", {
        loop_id: loopId,
        workspace_dir: workspaceDir,
        autonomous_mutator_spec: {
          reanchorPolicy: {
            targetRelPath: "policy.json",
            metric: "expected_utility_bps",
            devExamplesPath: "dev-examples.json"
          },
          patchRecipes: []
        }
      })
      const slashShiftRes = await srv2.postTurnHttp("conv_cold_restart_e2e", `/rsi run-shift ${loopId}`)
      expect(slashShiftRes.status).toBe(202)
      const lastSlashShiftMsg = slashShiftRes.snapshot.messages.at(-1)!
      expect(lastSlashShiftMsg.text).not.toMatch(FORBIDDEN_CRYPTO_RE)
    } finally {
      await srv2.closeInstance()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 60_000)
})
