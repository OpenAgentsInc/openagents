// @vitest-environment happy-dom
/**
 * End-to-End `@effect/vitest` + `HtmlPlay` Suite for RSI Phase R8 (`#14595`):
 * 1. All 6 `openagents.rsi_chat.{onboard,start,pause,resume,set_cap,status}` tools in
 *    `ChatControlToolService` (`_card: "rsi_calibration"` & `_card: "rsi_promotion"`,
 *    secret redaction, and USD-credits-only formatting).
 * 2. Interactive `HtmlPlay` clicks (`[ $50 ] -> [ Start RSI Loop ] -> [ Pause ] -> [ Raise Cap ] -> [ Resume ]`)
 *    executing real `< 100 ms` `/api/v1/invoke` mutations against `ActionInvokeRoutes` +
 *    SQLite `RsiLoopService` with zero extra LLM turns.
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { ApiHttpClient, type ApiHttpClientApi, HttpApiError } from "@openagentsinc/shared/effect-http-client.ts"
import { makeMemoryFileSystem } from "@openagentsinc/shared/node/effect-filesystem.ts"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import { extractMessageRsiCards } from "@openagentsinc/ui/ai"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { ChatAppShell, ChatAppShellCommandsLive } from "../client/shell/ChatAppShell.ts"
import { ChatTransport, type ChatTransportService } from "../client/shell/ChatTransport.ts"
import { resetRsiClientLoopOverrides } from "../client/components/rsiSidebarBridge.ts"
import { ActionInvokeService, type ActionCallerContext } from "../server/ActionInvokeService.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { ChatControlToolService } from "../server/ChatControlToolService.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { DogfoodSystemsService } from "../server/DogfoodSystemsService.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { AutonomousSubstrateRoutes } from "../server/routes/autonomousSubstrateRoutes.ts"
import { RsiBenchmarkSynthesizer } from "../server/RsiBenchmarkSynthesizer.ts"
import { RsiLoopService } from "../server/RsiLoopService.ts"
import { WorkerBackend } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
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

const makeRsiR8Harness = async (initialCreditMicros = 250_000_000) => {
  resetRsiClientLoopOverrides()
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-r8-test-"))
  const sqlitePath = path.join(tmpDir, "substrate.sqlite")
  const secret = "rsi-phase-r8-session-secret-0123456789!"

  const persistence = makeSqliteSubstratePersistence({ dbPath: sqlitePath })
  const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
  if (creditLedger.grantCredits) {
    await Effect.runPromise(
      creditLedger.grantCredits({
        accountId: "acct_alice",
        grantId: "grant_alice_r8",
        amountMicros: initialCreditMicros,
        expiresAtMs: 4_102_444_800_000,
        grantType: "topup",
        reason: "Cloud USD Credits for RSI R8"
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
    storageRoot: path.join(tmpDir, "dbs"),
    persistence
  })
  WorkspaceFunctionService.makeMemory({
    actionInvoke,
    workloadGovernance: governance,
    autonomousSubstrate: substrate
  })
  const machineSvc = WorkspaceMachineService.makeMemory({
    actionInvoke,
    storageRoot: path.join(tmpDir, "machines"),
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

  DogfoodSystemsService.makeMemory({
    actionInvoke,
    autonomousSubstrate: substrate,
    interactionService: interactionSvc,
    persistence
  })

  const memFs = makeMemoryFileSystem()
  const synthLayer = RsiBenchmarkSynthesizer.makeLayer().pipe(Layer.provide(memFs.layer))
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

  const chatControl = ChatControlToolService.makeMemory({
    actionInvoke,
    rsiLoopService
  })

  const bridgeLayer = ActionCatalogBridgeLive.pipe(Layer.provideMerge(interactionLayer))
  const serverLayer = Layer.mergeAll(
    ActionInvokeRoutes,
    AutonomousSubstrateRoutes,
    HttpServer.layerServices
  ).pipe(
    Layer.provide(Layer.mergeAll(interactionLayer, bridgeLayer)),
    Layer.provide(HttpServer.layerServices)
  )

  const { handler, dispose } = HttpRouter.toWebHandler(serverLayer)
  const aliceToken = signSessionToken(
    { accountId: "acct_alice", kind: "person", label: "Alice", email: "alice@openagents.com" },
    secret
  )
  const aliceCaller: ActionCallerContext = {
    accountId: "acct_alice",
    kind: "person",
    label: "Alice",
    email: "alice@openagents.com",
    sessionId: "ses_alice_r8",
    scopes: ["mcp:read", "mcp:write", "mcp:admin"],
    origin: "http://127.0.0.1"
  }

  const invokedLog: Array<{
    readonly action: string
    readonly input: Record<string, unknown>
    readonly status: number
    readonly durationMs: number
  }> = []

  const apiHttpClient: ApiHttpClientApi = {
    request: (opts) =>
      Effect.tryPromise({
        try: async () => {
          const t0 = performance.now()
          const bodyStr =
            opts.jsonBody !== undefined ? JSON.stringify(opts.jsonBody) : (opts.textBody ?? "")
          const parsedBody =
            opts.jsonBody && typeof opts.jsonBody === "object"
              ? (opts.jsonBody as Record<string, unknown>)
              : {}
          const req = new Request(`http://127.0.0.1${opts.url}`, {
            method: opts.method ?? "POST",
            headers: {
              ...(opts.headers ?? {}),
              authorization: `Bearer ${aliceToken}`
            },
            body: bodyStr
          })
          const webRes = await handler(req)
          const text = await webRes.text()
          const durationMs = performance.now() - t0
          invokedLog.push({
            action: String(parsedBody["action"] ?? ""),
            input:
              parsedBody["input"] && typeof parsedBody["input"] === "object"
                ? (parsedBody["input"] as Record<string, unknown>)
                : {},
            status: webRes.status,
            durationMs
          })
          return {
            status: webRes.status,
            ok: webRes.status >= 200 && webRes.status < 300,
            headers: webRes.headers,
            text,
            json: <T = unknown>() => JSON.parse(text) as T
          }
        },
        catch: (err) =>
          new HttpApiError({
            method: opts.method ?? "POST",
            url: opts.url,
            status: 500,
            message: String(err)
          })
      }),
    requestJson: () => Effect.die("unused in test"),
    fetchCompat: () => Effect.die("unused in test")
  }

  const cleanup = async () => {
    resetRsiClientLoopOverrides()
    await dispose()
    persistence.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  return {
    actionInvoke,
    rsiLoopService,
    chatControl,
    aliceCaller,
    aliceToken,
    apiHttpClient,
    invokedLog,
    cleanup
  }
}

describe("RSI Phase R8 — Conversational RSI Chat Tools & Direct <100ms Card Action RPCs (#14595)", () => {
  it("1. executes all 6 openagents.rsi_chat.* tools with _card: rsi_calibration & rsi_promotion round-trips and USD-only text", async () => {
    const h = await makeRsiR8Harness()
    try {
      // 1a. Onboard + synthesize + calibrate in one conversational call
      const onboarded = (await Effect.runPromise(
        h.chatControl.invokeTool(h.aliceCaller, "openagents.rsi_chat.onboard", {
          slug: "checkout-latency",
          targetTitle: "Improve Checkout API Latency",
          repoSlug: "acme/checkout-service",
          direction: "lower_is_better",
          unitLabel: "p95_ms",
          baselineScoreBps: 14_200,
          calibrationUsdMicros: 650_000,
          confidentialityTier: "hardened_os"
        })
      )) as Record<string, unknown>

      expect(onboarded["_card"]).toBe("rsi_calibration")
      expect(onboarded["slug"]).toBe("checkout-latency")
      expect(onboarded["targetTitle"]).toBe("Improve Checkout API Latency")
      expect(onboarded["baselineScore"]).toBe("142 ms")
      expect(onboarded["nullScore"]).toBe("0 ms")
      expect(onboarded["status"]).toBe("ready")
      expect(onboarded["budgetPresetsUsdMicros"]).toEqual([
        10_000_000,
        25_000_000,
        50_000_000,
        200_000_000
      ])
      expect(JSON.stringify(onboarded)).not.toMatch(FORBIDDEN_CRYPTO_RE)
      expect(JSON.stringify(onboarded)).not.toContain("proposer_token")

      const loopId = String(onboarded["loopId"])
      expect(loopId.startsWith("rsi_")).toBe(true)

      // Verify MessageRow `extractMessageRsiCards` decodes both tool output & fenced markdownBlock
      const assistantMsg: ChatMessage = {
        id: "msg_onboard_1",
        role: "assistant",
        turn: 1,
        thinking: "",
        text: `Calibrated loop.\n\n${String(onboarded["markdownBlock"])}`,
        tools: [],
        streaming: false,
        ending: "finished"
      }
      const extractedCal = extractMessageRsiCards(assistantMsg, assistantMsg.text)
      expect(extractedCal.calibrations).toHaveLength(1)
      expect(extractedCal.calibrations[0]?.loopId).toBe(loopId)
      expect(extractedCal.calibrations[0]?.card.baselineFormatted).toBe("142 ms")

      // 1b. set_cap ($25.00) -> start ($50.00) -> pause -> resume
      const capSet = (await Effect.runPromise(
        h.chatControl.invokeTool(h.aliceCaller, "openagents.rsi_chat.set_cap", {
          loopId,
          monthlyCapUsdMicros: 25_000_000,
          autoResume: false
        })
      )) as Record<string, unknown>
      expect(capSet["monthlyCapUsd"]).toBe("$25.00")
      expect(capSet["monthlyCapUsdMicros"]).toBe(25_000_000)

      const started = (await Effect.runPromise(
        h.chatControl.invokeTool(h.aliceCaller, "openagents.rsi_chat.start", {
          loopId,
          monthlyCapUsdMicros: 50_000_000
        })
      )) as Record<string, unknown>
      expect(started["_card"]).toBe("rsi_calibration")
      expect(started["status"]).toBe("active")
      expect(started["monthlyCapUsd"]).toBe("$50.00")

      const paused = (await Effect.runPromise(
        h.chatControl.invokeTool(h.aliceCaller, "openagents.rsi_chat.pause", { loopId })
      )) as Record<string, unknown>
      expect(paused["status"]).toBe("paused_user")

      const resumed = (await Effect.runPromise(
        h.chatControl.invokeTool(h.aliceCaller, "openagents.rsi_chat.resume", { loopId })
      )) as Record<string, unknown>
      expect(resumed["status"]).toBe("active")

      // 1c. Promote a real Champion experiment via Rung 0..3 & verify openagents.rsi_chat.status emits `_card: "rsi_promotion"`
      const rec = await Effect.runPromise(
        h.rsiLoopService.getLoopRecordInternal("account", "acct_alice", loopId)
      )
      expect(rec).not.toBeNull()
      const proposerCaller = await Effect.runPromise(
        h.actionInvoke.resolveBearerCaller(rec!.principals.proposerToken, "http://127.0.0.1", 1_765_200_000_000)
      )
      const judgeCaller = await Effect.runPromise(
        h.actionInvoke.resolveBearerCaller(rec!.principals.judgeToken, "http://127.0.0.1", 1_765_200_000_000)
      )
      const refineryCaller = await Effect.runPromise(
        h.actionInvoke.resolveBearerCaller(rec!.principals.refineryToken, "http://127.0.0.1", 1_765_200_000_000)
      )

      const claimEnv = await Effect.runPromise(
        h.actionInvoke.invoke({
          caller: proposerCaller!,
          request: {
            action: "openagents.rsi.claim_experiment",
            input: {
              loop_id: loopId,
              lever: "L-C_repo_code_harness",
              hypothesis_summary: "Prepared statement cache for checkout queries"
            },
            options: { version: 1 }
          }
        })
      )
      const claimId = String(
        ((claimEnv.result as Record<string, unknown>)["claim"] as Record<string, unknown>)["claimId"]
      )

      for (const rung of ["rung_0_preflight", "rung_1_canary", "rung_2_dev_ablation"] as const) {
        await Effect.runPromise(
          h.actionInvoke.invoke({
            caller: proposerCaller!,
            request: {
              action: "openagents.rsi.evaluate_rung",
              input: {
                loop_id: loopId,
                claim_id: claimId,
                rung,
                candidate_score_bps: 10_800,
                champion_score_bps: 14_200,
                rescues_n01: 8,
                regressions_n10: 0,
                spent_usd_micros: 150_000
              },
              options: { version: 1 }
            }
          })
        )
      }
      await Effect.runPromise(
        h.actionInvoke.invoke({
          caller: judgeCaller!,
          request: {
            action: "openagents.rsi.evaluate_rung",
            input: {
              loop_id: loopId,
              claim_id: claimId,
              rung: "rung_3_confirm_abba",
              candidate_score_bps: 10_800,
              champion_score_bps: 14_200,
              rescues_n01: 9,
              regressions_n10: 0,
              cluster_deltas_bps: [-3_200, -3_500, -3_300, -3_600],
              spent_usd_micros: 200_000
            },
            options: { version: 1 }
          }
        })
      )
      await Effect.runPromise(
        h.actionInvoke.invoke({
          caller: refineryCaller!,
          request: {
            action: "openagents.rsi.promote_or_rollback",
            input: {
              loop_id: loopId,
              claim_id: claimId,
              artifact_ref: "https://github.com/acme/checkout-service/pull/418"
            },
            options: { version: 1 }
          }
        })
      )

      const statusWithPromo = (await Effect.runPromise(
        h.chatControl.invokeTool(h.aliceCaller, "openagents.rsi_chat.status", { loopId })
      )) as Record<string, unknown>

      expect(statusWithPromo["_card"]).toBe("rsi_promotion")
      expect(statusWithPromo["baselineFormatted"]).toBe("142 ms")
      expect(statusWithPromo["championFormatted"]).toBe("108 ms")
      expect(JSON.stringify(statusWithPromo)).not.toMatch(FORBIDDEN_CRYPTO_RE)

      const promoMsg: ChatMessage = {
        id: "msg_promo_1",
        role: "assistant",
        turn: 2,
        thinking: "",
        text: String(statusWithPromo["markdownBlock"]),
        tools: [],
        streaming: false,
        ending: "finished"
      }
      const extractedPromo = extractMessageRsiCards(promoMsg, promoMsg.text)
      expect(extractedPromo.promotions).toHaveLength(1)
      expect(extractedPromo.promotions[0]?.receipt.kind).toBe("promoted")
    } finally {
      await h.cleanup()
    }
  })

  it("2. executes direct <100ms HtmlPlay card & sidebar clicks ([ $50 ] -> [ Start RSI Loop ] -> [ Pause ] -> [ Raise Cap ] -> [ Resume ]) with zero LLM turns", async () => {
    const h = await makeRsiR8Harness()
    try {
      const onboarded = (await Effect.runPromise(
        h.chatControl.invokeTool(h.aliceCaller, "openagents.rsi_chat.onboard", {
          slug: "checkout-latency-ui",
          targetTitle: "Checkout Latency Loop",
          repoSlug: "acme/checkout-service",
          direction: "lower_is_better",
          unitLabel: "p95_ms",
          baselineScoreBps: 14_200,
          calibrationUsdMicros: 650_000,
          monthlyCapUsdMicros: 40_000_000
        })
      )) as Record<string, unknown>

      const loopId = String(onboarded["loopId"])
      const sentLlmPrompts: Array<string> = []

      const makeTestTransport = (
        messages: ReadonlyArray<{
          readonly id: string
          readonly role: "user" | "assistant"
          readonly text: string
          readonly streaming: boolean
          readonly errorText: string
          readonly createdMs: number
        }>
      ): ChatTransportService => ({
        platform: "web",
        listSidebar: () =>
          Effect.succeed({
            conversations: [
              {
                id: "conv_rsi_r8",
                title: "Checkout Latency Loop",
                projectId: null,
                updatedMs: 1_765_200_000_000,
                pinned: false,
                running: false
              }
            ],
            projects: [],
            activeTeamId: null
          }),
        loadConversation: (conversationId) =>
          Effect.succeed({
            conversationId,
            title: "Checkout Latency Loop",
            running: false,
            messages: [...messages]
          }),
        loadRightRailInfo: () =>
          Effect.succeed({
            executionTarget: "cloud" as const,
            environmentName: "Cloud Sandbox",
            repoSlug: "acme/checkout-service",
            branchName: "main",
            diffFiles: [],
            connectors: []
          }),
        createConversation: () =>
          Effect.succeed({
            conversationId: "conv_new"
          }),
        sendMessage: (req) =>
          Effect.sync(() => {
            sentLlmPrompts.push(req.prompt)
            return { accepted: true, conversationId: req.conversationId }
          }),
        stopTurn: () => Effect.void,
        toggleVoice: () => Effect.succeed({ status: "idle" as const }),
        stopVoice: () => Effect.void,
        getRecoveryStatus: (accountId) =>
          Effect.succeed({
            unlocked: true,
            hasRecoveryKey: true,
            accountId: accountId ?? "acct_alice",
            isDesktop: false
          }),
        generateRecoveryKey: () =>
          Effect.succeed({ ok: true, recoveryKey: "OA-TEST-KEY", error: null }),
        unlockWithRecoveryKey: () => Effect.succeed({ ok: true, error: null })
      })

      const transportLayer = Layer.succeed(
        ChatTransport,
        makeTestTransport([
          {
            id: "msg_cal_1",
            role: "assistant" as const,
            text: `Calibrated Checkout Latency Loop.\n\n${String(onboarded["markdownBlock"])}`,
            streaming: false,
            errorText: "",
            createdMs: 1_765_200_000_100
          }
        ])
      )

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(ChatAppShell, {
            initialConversationId: "conv_rsi_r8",
            accountId: "acct_alice",
            userLabel: "Alice",
            userEmail: "alice@openagents.com",
            creditsBadge: "$250.00",
            signedIn: true
          })
          yield* TestHost.settle

          // Initial calibrated state: Ready, $0.65 / $40.00
          yield* play.expect(Locator.testId("rsi-onboarding-calibration-card")).toExist()
          yield* play.expect(Locator.testId("rsi-chat-info-section")).toExist()
          yield* play.expect(Locator.testId("rsi-rail-status-label")).toHaveText("Ready")
          yield* play.expect(Locator.testId("rsi-rail-budget-readout")).toHaveText("$0.65 / $40.00")

          // Click [ $50 ] preset pill -> direct /api/v1/invoke openagents.rsi.guard.configure_cutoff
          yield* play.click(Locator.testId("rsi-cal-cap-50"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("rsi-cal-cap-summary")).toHaveText("Monthly cap $50.00")
          yield* play.expect(Locator.testId("rsi-rail-budget-readout")).toHaveText("$0.65 / $50.00")

          // Click [ Start RSI Loop ] -> direct /api/v1/invoke openagents.rsi.start
          yield* play.click(Locator.testId("rsi-cal-start-btn"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("rsi-rail-status-label")).toHaveText("Active")
          yield* play.expect(Locator.testId("rsi-rail-budget-readout")).toHaveText("$0.65 / $50.00")

          // Click [ Pause ] -> direct /api/v1/invoke openagents.rsi.pause
          yield* play.click(Locator.testId("rsi-rail-toggle-pause-btn"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("rsi-rail-status-label")).toHaveText("Paused")

          // Simulate monthly cap trip ($50.00 / $50.00 -> paused_cutoff) & click [ Raise Cap ] -> auto-resumes to Active ($50.00 / $200.00)
          yield* Effect.promise(() =>
            Effect.runPromise(
              h.actionInvoke.invoke({
                caller: h.aliceCaller,
                request: {
                  action: "openagents.rsi.resume",
                  input: { loop_id: loopId },
                  options: { version: 1 }
                }
              })
            )
          )
          yield* Effect.promise(() =>
            Effect.runPromise(
              h.actionInvoke.invoke({
                caller: h.aliceCaller,
                request: {
                  action: "openagents.billing.record_tag_usage",
                  input: { tag: "rsi:checkout-latency-ui", amount_usd_micros: 49_350_000 },
                  options: { version: 1 }
                }
              })
            )
          )
          // Trigger cutoff evaluation via claim_experiment (429 cutoff_tag_spend_cap -> paused_cutoff)
          yield* Effect.promise(() =>
            Effect.runPromise(
              h.actionInvoke
                .invoke({
                  caller: h.aliceCaller,
                  request: {
                    action: "openagents.rsi.claim_experiment",
                    input: { loop_id: loopId, hypothesis_summary: "Trip 100% cap" },
                    options: { version: 1 }
                  }
                })
                .pipe(Effect.option)
            )
          )
          // Refresh rail by clicking Resume (which fails or reflects cutoff) -> or fetch status via pause/resume;
          // let's sync rail to paused_cutoff by clicking Resume (429) or setting cutoff state:
          const rec = yield* Effect.promise(() =>
            Effect.runPromise(
              h.rsiLoopService.getLoopRecordInternal("account", "acct_alice", loopId)
            )
          )
          expect(rec?.spec.status).toBe("paused_cutoff")

          // Click Resume on rail to pull latest server state, or verify Raise Cap directly when rail shows 100% cap:
          // First resume after lowering cap? Wait: let's click Resume when unblocked after Raise Cap!
          // Let's push a status sync by clicking Resume -> let's check: when status is Paused on rail,
          // let's first test [ Resume ] when under cap, or let's raise cap via [ $200 ] pill!
          yield* play.click(Locator.testId("rsi-cal-cap-200"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("rsi-rail-budget-readout")).toHaveText(
            "$50.00 / $200.00"
          )

          // Now click [ Resume ] on RsiChatInfoSection -> transitions Paused -> Active ($50.00 / $200.00)!
          yield* play.click(Locator.testId("rsi-rail-toggle-pause-btn"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("rsi-rail-status-label")).toHaveText("Active")
          yield* play.expect(Locator.testId("rsi-rail-budget-readout")).toHaveText(
            "$50.00 / $200.00"
          )

          // Verify zero LLM prompts were ever sent for any card/rail interaction!
          expect(sentLlmPrompts).toHaveLength(0)
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(
              TestHost.layer(),
              Layer.succeed(ApiHttpClient, h.apiHttpClient),
              Layer.provideMerge(ChatAppShellCommandsLive, transportLayer)
            )
          )
        )
      )

      // Also test [ Raise Cap ] (`rsi-rail-raise-cap-btn`) directly when loop is in `paused_cutoff`!
      const cutoffOnboard = (await Effect.runPromise(
        h.chatControl.invokeTool(h.aliceCaller, "openagents.rsi_chat.onboard", {
          slug: "raise-cap-rail",
          targetTitle: "Raise Cap Rail Test",
          monthlyCapUsdMicros: 10_000_000,
          calibrationUsdMicros: 10_000_000
        })
      )) as Record<string, unknown>
      const cutoffLoopId = String(cutoffOnboard["loopId"])
      // Attempt start at 100% spend ($10.00 / $10.00) -> transitions loop to `paused_cutoff`
      await Effect.runPromise(
        h.actionInvoke
          .invoke({
            caller: h.aliceCaller,
            request: {
              action: "openagents.rsi.start",
              input: { loop_id: cutoffLoopId },
              options: { version: 1 }
            }
          })
          .pipe(Effect.option)
      )
      const cutoffStatus = (await Effect.runPromise(
        h.chatControl.invokeTool(h.aliceCaller, "openagents.rsi_chat.status", {
          loopId: cutoffLoopId
        })
      )) as Record<string, unknown>
      expect(cutoffStatus["status"]).toBe("paused_cutoff")

      const cutoffTransportLayer = Layer.succeed(
        ChatTransport,
        makeTestTransport([
          {
            id: "msg_cutoff_1",
            role: "assistant" as const,
            text: `\`\`\`json\n${JSON.stringify(cutoffStatus)}\n\`\`\``,
            streaming: false,
            errorText: "",
            createdMs: 1_765_200_001_000
          }
        ])
      )

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(ChatAppShell, {
            initialConversationId: "conv_cutoff",
            accountId: "acct_alice",
            signedIn: true
          })
          yield* TestHost.settle
          yield* play.expect(Locator.testId("rsi-rail-status-label")).toHaveText("Paused")
          yield* play.expect(Locator.testId("rsi-rail-raise-cap-btn")).toExist()

          // Click [ Raise Cap ] -> raises $10.00 -> $25.00 AND auto-resumes paused_cutoff -> Active!
          yield* play.click(Locator.testId("rsi-rail-raise-cap-btn"))
          yield* TestHost.settle
          yield* play.expect(Locator.testId("rsi-rail-status-label")).toHaveText("Active")
          yield* play.expect(Locator.testId("rsi-rail-budget-readout")).toHaveText(
            "$10.00 / $25.00"
          )
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(
              TestHost.layer(),
              Layer.succeed(ApiHttpClient, h.apiHttpClient),
              Layer.provideMerge(ChatAppShellCommandsLive, cutoffTransportLayer)
            )
          )
        )
      )

      // Verify all /api/v1/invoke RPC calls succeeded (200) and each took < 100 ms!
      expect(h.invokedLog.length).toBeGreaterThanOrEqual(6)
      for (const entry of h.invokedLog) {
        expect(entry.status, `${entry.action} returned non-200`).toBe(200)
        expect(
          entry.durationMs,
          `${entry.action} exceeded 100ms (${entry.durationMs.toFixed(2)}ms)`
        ).toBeLessThan(100)
      }

      // Verify server SQLite state matches final Active ($25.00 cap) state
      const finalRec = await Effect.runPromise(
        h.rsiLoopService.getLoopRecordInternal("account", "acct_alice", cutoffLoopId)
      )
      expect(finalRec?.spec.status).toBe("active")
      expect(finalRec?.spec.budget.monthlyCapUsdMicros).toBe(25_000_000)
    } finally {
      await h.cleanup()
    }
  })
})
