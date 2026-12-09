// @vitest-environment happy-dom
/**
 * End-to-End `@effect/vitest` Suite for RSI Launch Phase L4 (`#14621`):
 * External Customer & Multi-Tenant Launch Readiness E2E Audit
 * (`Onboarding -> Restart -> Champion Win -> $25 Cap / $5 Reserve Cutoff -> Credit Top-Up Auto-Resume`
 * + Adversarial Multi-Tenant Isolation, 403 Holdouts, Behavioral Surgery Ownership, Debit Idempotency,
 * and Zero-Crypto UI/Doc Verification).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Context, Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import {
  ApiHttpClient,
  type ApiHttpClientApi,
  HttpApiError
} from "@openagentsinc/shared/effect-http-client.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import { extractMessageRsiCards } from "@openagentsinc/ui/ai"
import {
  RsiChatInfoSection,
  RsiOnboardingCalibrationCard,
  RsiPromotionReceiptCard
} from "@openagentsinc/ui/rsi"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import {
  deriveConversationRsiLoopSnapshot,
  resetRsiClientLoopOverrides
} from "../client/components/rsiSidebarBridge.ts"
import { RsiCardActionClient } from "../client/services/RsiCardActionClient.ts"
import { ChatAppShell, ChatAppShellCommandsLive } from "../client/shell/ChatAppShell.ts"
import {
  ChatTransport,
  type ChatConversationSnapshot,
  type ChatTransportService
} from "../client/shell/ChatTransport.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { buildAgentPlaybookMd, buildAgentsMd } from "../server/AgentOnboardingDocs.ts"
import { Auth, signSessionToken } from "../server/Auth.ts"
import { AutonomousSubstrateService } from "../server/AutonomousSubstrateService.ts"
import { BehavioralSurgeryMarketplaceService } from "../server/BehavioralSurgeryMarketplaceService.ts"
import { ChatControlToolService } from "../server/ChatControlToolService.ts"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { DogfoodSystemsService } from "../server/DogfoodSystemsService.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ActionInvokeRoutes } from "../server/routes/actionInvokeRoutes.ts"
import { SessionControlRoutes } from "../server/routes/sessionControlRoutes.ts"
import { RsiAutonomousShiftRunner } from "../server/RsiAutonomousShiftRunner.ts"
import { RsiBenchmarkSynthesizer, sha256Hex } from "../server/RsiBenchmarkSynthesizer.ts"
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

const FORBIDDEN_CRYPTO_RE = /\b(sats?|satoshis?|bitcoin|btc|lightning|lnurl|bolt11|wallet)\b/i

interface LaunchTenantGrants {
  readonly acct_acme_launch: number
  readonly acct_rival_org?: number | undefined
}

const bootCustomerLaunchServer = async (params: {
  readonly sqlitePath: string
  readonly dbStorageRoot: string
  readonly machineStorageRoot: string
  readonly surgeryStagingDir: string
  readonly holderId: string
  readonly grantsMicros: LaunchTenantGrants
}) => {
  const secret = "rsi-launch-l4-customer-readiness-secret-0123456789!"
  const persistence = makeSqliteSubstratePersistence({ dbPath: params.sqlitePath })

  const creditLedger = CreditLedgerService.makeMemory({ enforceBalance: true })
  if (params.grantsMicros.acct_acme_launch > 0 && creditLedger.grantCredits) {
    await Effect.runPromise(
      creditLedger.grantCredits({
        accountId: "acct_acme_launch",
        grantId: `grant_acme_${params.holderId}`,
        amountMicros: params.grantsMicros.acct_acme_launch,
        expiresAtMs: 4_102_444_800_000,
        grantType: "topup",
        reason: "Acme Launch Cloud USD Credits"
      })
    )
  }
  if ((params.grantsMicros.acct_rival_org ?? 0) > 0 && creditLedger.grantCredits) {
    await Effect.runPromise(
      creditLedger.grantCredits({
        accountId: "acct_rival_org",
        grantId: `grant_rival_${params.holderId}`,
        amountMicros: params.grantsMicros.acct_rival_org!,
        expiresAtMs: 4_102_444_800_000,
        grantType: "topup",
        reason: "Rival Org Cloud USD Credits"
      })
    )
  }

  const actionInvoke = ActionInvokeService.makeMemory({ persistence })
  const governance = WorkloadGovernanceService.makeMemory({ actionInvoke, persistence })
  const substrate = AutonomousSubstrateService.makeMemory({ actionInvoke, creditLedger, persistence })
  WorkspaceDatabaseService.makeMemory({ actionInvoke, storageRoot: params.dbStorageRoot, persistence })
  const workspaceFunctions = WorkspaceFunctionService.makeMemory({
    actionInvoke,
    workloadGovernance: governance,
    autonomousSubstrate: substrate,
    persistence
  })
  const machineSvc = WorkspaceMachineService.makeMemory({ actionInvoke, storageRoot: params.machineStorageRoot, persistence })
  const websiteSvc = WorkspaceWebsiteService.makeMemory({ actionInvoke, machineService: machineSvc, persistence })
  WorkspaceKnowledgeAndTelemetryService.makeMemory({ actionInvoke, persistence })

  const surgeryLayer = BehavioralSurgeryMarketplaceService.makeLayer({
    stagingDir: params.surgeryStagingDir,
    actionInvoke
  }).pipe(Layer.provide(NodePersistenceLayer))
  const surgeryCtx = await Effect.runPromise(Effect.scoped(Layer.build(surgeryLayer)))
  const surgeryMarketplace = Context.get(surgeryCtx, BehavioralSurgeryMarketplaceService)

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
  const teamProjects = Context.get(builtCtx, TeamProjectStore)

  const dogfoodSystems = DogfoodSystemsService.makeMemory({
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
        Layer.succeed(SessionEventStore, sessionEvents),
        Layer.succeed(BehavioralSurgeryMarketplaceService, surgeryMarketplace)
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
        leaseKey: "substrate:l4:launch",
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

  const acmeToken = signSessionToken({ accountId: "acct_acme_launch", kind: "person", label: "Acme Ops", email: "ops@acme.example" }, secret)
  const rivalToken = signSessionToken({ accountId: "acct_rival_org", kind: "person", label: "Rival Org", email: "redteam@rival.example" }, secret)

  const makeApiHttpClientForBearer = (bearer: string): ApiHttpClientApi => ({
    request: (req) =>
      Effect.tryPromise({
        try: async () => {
          const url = req.url.startsWith("http") ? req.url : `http://127.0.0.1${req.url}`
          const headers: Record<string, string> = { authorization: `Bearer ${bearer}`, ...(req.headers ?? {}) }
          const bodyStr = req.jsonBody !== undefined ? JSON.stringify(req.jsonBody) : (req.textBody ?? (typeof req.rawBody === "string" ? req.rawBody : undefined))
          const webRes = await handler(new Request(url, { method: req.method ?? "GET", headers, ...(bodyStr !== undefined ? { body: bodyStr } : {}) }))
          const text = await webRes.text()
          return {
            status: webRes.status, ok: webRes.ok, text, headers: webRes.headers,
            json: <T = unknown>() => { try { return JSON.parse(text) as T } catch { return null } }
          }
        },
        catch: (err) => new HttpApiError({ method: req.method ?? "POST", url: req.url, status: null, message: err instanceof Error ? err.message : String(err) })
      }),
    requestJson: (req) => Effect.fail(new HttpApiError({ method: req.method ?? "POST", url: req.url, status: null, message: "Unused" })),
    fetchCompat: (url, init) =>
      Effect.tryPromise({
        try: () => handler(new Request(url.startsWith("http") ? url : `http://127.0.0.1${url}`, init)),
        catch: (err) => new HttpApiError({ method: init?.method ?? "GET", url, status: null, message: err instanceof Error ? err.message : String(err) })
      })
  })

  const postTurnHttp = async (bearer: string, convId: string, task: string, extra?: Record<string, unknown>) => {
    const t0 = performance.now()
    const res = await handler(
      new Request(`http://127.0.0.1/api/sessions/${encodeURIComponent(convId)}/turn`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bearer}`
        },
        body: JSON.stringify({ task, ...(extra ?? {}) })
      })
    )
    const latencyMs = performance.now() - t0
    const bodyText = await res.text()
    const snapshot = res.status < 400 ? (JSON.parse(bodyText) as SessionSnapshot) : null
    return { status: res.status, latencyMs, snapshot, bodyText }
  }

  const invokeHttp = async (
    bearer: string,
    action: string,
    input: Record<string, unknown> = {},
    opts?: {
      readonly scope?: "account" | "project" | "team" | undefined
      readonly scopeId?: string | undefined
      readonly idempotencyKey?: string | undefined
    }
  ) => {
    const t0 = performance.now()
      const requestInit: RequestInit = {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
        body: JSON.stringify({
          action,
          ...(opts?.scope !== undefined ? { scope: opts.scope } : {}),
          ...(opts?.scopeId !== undefined ? { scope_id: opts.scopeId } : {}),
          input,
          options: { version: 1, ...(opts?.idempotencyKey !== undefined ? { idempotency_key: opts.idempotencyKey } : {}) }
        })
      }
      const res = await handler(new Request("http://127.0.0.1/api/v1/invoke", requestInit))
    const latencyMs = performance.now() - t0
    const text = await res.text()
    const json = JSON.parse(text) as Record<string, unknown>
    return { status: res.status, latencyMs, json, text }
  }

  const closeInstance = async () => {
    persistence.flushAll()
    await Effect.runPromise(schedulerDaemon.releaseLease())
    await dispose()
    persistence.close()
  }

  return {
    creditLedger,
    actionInvoke,
    sessionEvents,
    sessionHub,
    teamProjects,
    rsiLoopService,
    shiftRunner,
    surgeryMarketplace,
    schedulerDaemon,
    acmeToken,
    rivalToken,
    acmeHttpClient: makeApiHttpClientForBearer(acmeToken),
    postTurnHttp,
    invokeHttp,
    closeInstance
  }
}

describe("RSI Launch L4 (#14621): External Customer Lifecycle, Cold Restart, $25 Cap / $5 Reserve Cutoff, Credit Top-Up Auto-Resume & Multi-Tenant Red-Team Audit", () => {
  it("1. executes complete external customer journey: $30 signup credits -> < 50 ms /rsi calibration card -> [ $25 ] + [ Start RSI Loop ] -> cold SQLite WAL server restart -> SubstrateSchedulerDaemon Champion #1 promotion -> $25 cap / $5.00 reserve floor halt ($0 extra spend) -> reactive +$20 top-up auto-resume & Champion #2 shift", async () => {
    resetRsiClientLoopOverrides()
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-l4-customer-"))
    const sqlitePath = path.join(tmpDir, "substrate.sqlite")
    const dbStorageRoot = path.join(tmpDir, "dbs")
    const machineStorageRoot = path.join(tmpDir, "machines")
    const surgeryStagingDir = path.join(tmpDir, "surgery")
    const managedWorkspaceDir = path.join(tmpDir, "acme-support-workspace")
    fs.mkdirSync(managedWorkspaceDir, { recursive: true })

    let loopId = ""
    let slug = ""
    let balanceBeforeRestart = 0
    let scheduleCreatedAtMs = 0
    const convId = "conv_acme_support_rsi"

    // =========================================================================
    // PHASE 1: Server Instance #1 — Fresh Customer `acct_acme_launch` ($30.00 Credits)
    // =========================================================================
    const srv1 = await bootCustomerLaunchServer({
      sqlitePath,
      dbStorageRoot,
      machineStorageRoot,
      surgeryStagingDir,
      holderId: "sched_l4_node_1",
      grantsMicros: { acct_acme_launch: 30_000_000 } // $30.00 ($25.00 spendable + $5.00 chat reserve)
    })

    try {
      // Warm HTTP + SQLite prepared statement cache on throwaway help turn so measured /rsi turn is steady-state
      const warmHelp = await srv1.postTurnHttp(srv1.acmeToken, "conv_warm", "/rsi --help")
      expect(warmHelp.status).toBe(202)

      // 1a. Submit `/rsi Improve support ticket resolution accuracy` -> < 50 ms deterministic `_card: "rsi_calibration"`
      const slashTurn = await srv1.postTurnHttp(
        srv1.acmeToken,
        convId,
        "/rsi Improve support ticket resolution accuracy",
        { cwd: managedWorkspaceDir }
      )
      expect(slashTurn.status).toBe(202)
      expect(slashTurn.latencyMs).toBeLessThan(50)
      expect(slashTurn.snapshot).not.toBeNull()

      const calMsg = slashTurn.snapshot!.messages.at(-1)!
      expect(calMsg.role).toBe("assistant")
      expect(calMsg.text).not.toMatch(FORBIDDEN_CRYPTO_RE)
      const extractedCal = extractMessageRsiCards(calMsg, calMsg.text)
      expect(extractedCal.calibrations).toHaveLength(1)
      loopId = extractedCal.calibrations[0]!.loopId
      expect(loopId).toMatch(/^rsi_/)
      expect(extractedCal.calibrations[0]!.card.confirmHoldoutSealed).toBe(true)
      expect(extractedCal.calibrations[0]!.card.nullProbePassed).toBe(true)

      // 1b. Click `[ $25 ]` preset + `[ Start RSI Loop ]` via real `ChatAppShell` + `RsiCardActionClient` -> `/api/v1/invoke` (< 50 ms)
      const shellTransport: ChatTransportService = {
        platform: "web",
        listSidebar: () =>
          Effect.succeed({
            conversations: [
              { id: convId, title: "Acme Support Ticket RSI", projectId: null, updatedMs: 1_796_000_000_000, pinned: false, running: false }
            ],
            projects: [],
            activeTeamId: null
          }),
        loadConversation: (cid) =>
          Effect.succeed({
            conversationId: cid,
            title: "Acme Support Ticket RSI",
            running: false,
            messages: slashTurn.snapshot!.messages.map((m, idx) => ({
              id: m.id || `msg_${idx}`,
              role: m.role,
              text: m.text,
              streaming: false,
              errorText: "",
              createdMs: 1_796_000_000_000 + idx
            }))
          } satisfies ChatConversationSnapshot),
        createConversation: () => Effect.succeed({ conversationId: convId }),
        sendMessage: ({ conversationId }) =>
          Effect.succeed({
            accepted: true,
            conversationId,
            snapshot: { conversationId, title: "Acme Support Ticket RSI", running: false, messages: [] }
          }),
        stopTurn: () => Effect.void,
        loadRightRailInfo: () =>
          Effect.succeed({
            executionTarget: "cloud",
            environmentName: "Cloud Sandbox",
            repoSlug: "acme/support-ops",
            branchName: "main",
            diffFiles: [],
            connectors: []
          }),
        toggleVoice: () => Effect.succeed({ status: "idle" as const }),
        stopVoice: () => Effect.void,
        getRecoveryStatus: () =>
          Effect.succeed({ unlocked: true, hasRecoveryKey: true, accountId: "acct_acme_launch", isDesktop: false }),
        generateRecoveryKey: () => Effect.succeed({ ok: true, recoveryKey: "rk", error: null }),
        unlockWithRecoveryKey: () => Effect.succeed({ ok: true, error: null })
      }

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(ChatAppShell, {
            initialConversationId: convId,
            accountId: "acct_acme_launch",
            userLabel: "Acme Ops",
            creditsBadge: "$29.35",
            signedIn: true
          })
          yield* TestHost.settle

          yield* play.expect(Locator.testId("rsi-onboarding-calibration-card")).toExist()
          yield* play.expect(Locator.testId("rsi-rail-status-label")).toHaveText("Ready")

          // Click `[ $25 ]` preset pill (< 50 ms)
          const tPreset = performance.now()
          yield* play.click(Locator.testId("rsi-cal-cap-25"))
          yield* TestHost.settle
          expect(performance.now() - tPreset).toBeLessThan(50)
          yield* play.expect(Locator.testId("rsi-cal-cap-summary")).toHaveText("Monthly cap $25.00")

          // Click `[ Start RSI Loop ]` (< 50 ms)
          const tStart = performance.now()
          yield* play.click(Locator.testId("rsi-cal-start-btn"))
          yield* TestHost.settle
          expect(performance.now() - tStart).toBeLessThan(50)
          yield* play.expect(Locator.testId("rsi-rail-status-label")).toHaveText("Active")
          yield* play.expect(Locator.testId("rsi-rail-budget-readout")).toHaveText("$0.65 / $25.00")
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Layer.mergeAll(
              TestHost.layer(),
              Layer.succeed(ApiHttpClient, srv1.acmeHttpClient),
              Layer.provideMerge(ChatAppShellCommandsLive, Layer.succeed(ChatTransport, shellTransport))
            )
          )
        )
      )

      // Zero crypto/sats strings across SSR-rendered ChatAppShell, calibration card, promotion card, & ChatInfoSidebar
      const NoMsg = UiSchema.TaggedEnum({ Noop: {} })
      const CardAuditHarness = Html.component({
        name: "RsiL4CryptoAuditHarness",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: NoMsg,
        restore: false
      }).make({
        init: () => ({}),
        update: { Noop: ($) => $.model },
        view: (h) =>
          h.div.children(
            RsiOnboardingCalibrationCard(h, { ...extractedCal.calibrations[0]!.card, selectedMonthlyCapUsdMicros: 25_000_000 }),
            RsiChatInfoSection(h, {
              loop: {
                loopId, title: "Improve support ticket resolution accuracy", status: "active",
                baselineFormatted: "65%", championFormatted: "79%", deltaFormatted: "+14%",
                promotionsCount: 1, totalRunsCount: 1, activeShift: null,
                spentUsdMicros: 650_000, monthlyCapUsdMicros: 25_000_000, promotedOutputs: [], lessonsCount: 0
              }
            }),
            RsiPromotionReceiptCard(h, {
              loopId, experimentId: "exp_audit", title: "Improve support ticket resolution accuracy", kind: "promoted",
              lever: "L-A_prompt_context", baselineFormatted: "65%", championFormatted: "79%", deltaFormatted: "+14%",
              confirmPValueFormatted: "0.0156", regressionCount: 0, marginalSpendUsdMicros: 195_000
            }),
            RsiPromotionReceiptCard(h, {
              loopId, kind: "cutoff_paused", reasonKind: "monthly_cap",
              thresholdUsdMicros: 25_000_000, spentUsdMicros: 25_000_000, totalGainsSummary: "65% → 79% (+14%) · 1 win"
            })
          )
      })
      const [ssrShell, ssrCards] = await Promise.all([
        Effect.runPromise(
          HtmlServer.renderToHtml(ChatAppShell, {
            initialConversationId: convId, accountId: "acct_acme_launch", userLabel: "Acme Ops", creditsBadge: "$29.35", signedIn: true
          }).pipe(Effect.provide(Layer.provideMerge(ChatAppShellCommandsLive, Layer.succeed(ChatTransport, shellTransport))))
        ),
        Effect.runPromise(HtmlServer.renderToHtml(CardAuditHarness, {}))
      ])
      expect(ssrCards.html).toContain("rsi-onboarding-calibration-card")
      expect(ssrCards.html).toContain("rsi-chat-info-section")
      expect(ssrCards.html).toContain("rsi-promotion-receipt-exp_audit")
      expect(ssrCards.html).toContain(`rsi-cutoff-receipt-${loopId}`)
      expect(ssrShell.html).not.toMatch(FORBIDDEN_CRYPTO_RE)
      expect(ssrCards.html).not.toMatch(FORBIDDEN_CRYPTO_RE)

      // Link conversationId explicitly via RsiCardActionClient.fetchLoopStatus + verify SQLite record before restart
      await Effect.runPromise(
        srv1.rsiLoopService.linkConversation("account", "acct_acme_launch", loopId, convId)
      )
      const recBeforeRestart = await Effect.runPromise(
        srv1.rsiLoopService.getLoopRecordInternal("account", "acct_acme_launch", loopId)
      )
      expect(recBeforeRestart?.spec.status).toBe("active")
      slug = recBeforeRestart!.spec.slug
      expect(recBeforeRestart?.spec.budget.monthlyCapUsdMicros).toBe(25_000_000)
      expect(recBeforeRestart?.spec.budget.minAccountFloorUsdMicros).toBe(5_000_000)
      scheduleCreatedAtMs = recBeforeRestart?.spec.updatedAtMs ?? 1_796_000_000_000
      balanceBeforeRestart = (
        await Effect.runPromise(srv1.creditLedger.getAccountSummary("acct_acme_launch"))
      ).balanceUsdMicros
      expect(balanceBeforeRestart).toBe(29_350_000) // $30.00 - $0.65 calibration
    } finally {
      await srv1.closeInstance()
    }

    // =========================================================================
    // PHASE 2: Cold Server Instance #2 over SAME SQLite WAL DB!
    // =========================================================================
    const srv2 = await bootCustomerLaunchServer({
      sqlitePath,
      dbStorageRoot,
      machineStorageRoot,
      surgeryStagingDir,
      holderId: "sched_l4_node_2",
      grantsMicros: { acct_acme_launch: balanceBeforeRestart }
    })

    try {
      const hydratedRec = await Effect.runPromise(
        srv2.rsiLoopService.getLoopRecordInternal("account", "acct_acme_launch", loopId)
      )
      expect(hydratedRec).not.toBeNull()
      expect(hydratedRec?.spec.status).toBe("active")
      expect(hydratedRec?.spec.budget.monthlyCapUsdMicros).toBe(25_000_000)

      // 2a. SubstrateSchedulerDaemon due tick (+20 min) runs turnkey autonomous shift ->
      // promotes verified Champion #1 on blind Confirm ABBA, debits USD-micros, emits `_card: "rsi_promotion"`!
      const tick1Time = scheduleCreatedAtMs + 20 * 60_000
      const tick1 = await Effect.runPromise(srv2.schedulerDaemon.runOnce({ nowMs: tick1Time }))
      expect(tick1.acquiredLease).toBe(true)
      expect(tick1.schedulesTriggered).toBe(1)
      expect(tick1.rsiShiftsExecuted).toBe(1)
      expect(tick1.rsiPromotionsCount).toBe(1)

      const balanceAfterPromo1 = (
        await Effect.runPromise(srv2.creditLedger.getAccountSummary("acct_acme_launch"))
      ).balanceUsdMicros
      expect(balanceAfterPromo1).toBeLessThan(balanceBeforeRestart)
      expect(balanceAfterPromo1).toBeGreaterThan(5_000_000)

      const convAfterPromo1 = await Effect.runPromise(
        loadConversationSnapshot(srv2.sessionEvents, "acct_acme_launch", convId)
      )
      expect(convAfterPromo1).not.toBeNull()
      const promoMsg1 = convAfterPromo1!.snapshot.messages.at(-1)!
      expect(promoMsg1.text).not.toMatch(FORBIDDEN_CRYPTO_RE)
      const promoCards1 = extractMessageRsiCards(promoMsg1, promoMsg1.text)
      expect(promoCards1.promotions).toHaveLength(1)
      const promoReceipt1 = promoCards1.promotions[0]!.receipt
      expect(promoReceipt1.kind).toBe("promoted")
      if (promoReceipt1.kind === "promoted") {
        expect(promoReceipt1.regressionCount).toBe(0)
        expect(Number(promoReceipt1.confirmPValueFormatted)).toBeLessThanOrEqual(0.05)
      }

      // 2b. Advance RSI spend to hit the exact $25.00 monthly cap AND $5.00 chat reserve floor (`balance = $5.00`)!
      const statusMid = await srv2.invokeHttp(srv2.acmeToken, "openagents.rsi.status", {
        loop_id: loopId
      })
      const currentPeriodSpend = Number(
        (statusMid.json["result"] as Record<string, unknown>)["tag_period_spend_micros"]
      )
      const remainingToCapMicros = Math.max(0, 25_000_000 - currentPeriodSpend)
      const remainingAboveReserveMicros = Math.max(0, balanceAfterPromo1 - 5_000_000)
      expect(remainingToCapMicros).toBe(remainingAboveReserveMicros)

      if (remainingAboveReserveMicros > 0) {
        await Effect.runPromise(
          srv2.creditLedger.deduct({
            accountId: "acct_acme_launch",
            amountMicros: remainingAboveReserveMicros,
            reason: `rsi_cap_advance:${loopId}`
          })
        )
        await srv2.invokeHttp(srv2.acmeToken, "openagents.billing.record_tag_usage", {
          tag: `rsi:${slug}`,
          amount_usd_micros: remainingToCapMicros
        })
      }

      const balAtFloor = (
        await Effect.runPromise(srv2.creditLedger.getAccountSummary("acct_acme_launch"))
      ).balanceUsdMicros
      expect(balAtFloor).toBe(5_000_000) // Exact $5.00 chat reserve!

      // Next SubstrateSchedulerDaemon tick (+40 min) halts loop cleanly in `paused_cutoff` / `awaiting_budget_topup`
      // with $0.00 extra spend and $5.00 chat reserve 100% intact!
      const tick2Time = scheduleCreatedAtMs + 40 * 60_000
      const tick2 = await Effect.runPromise(srv2.schedulerDaemon.runOnce({ nowMs: tick2Time }))
      expect(tick2.rsiPromotionsCount).toBe(0)

      const balAfterCutoffTick = (
        await Effect.runPromise(srv2.creditLedger.getAccountSummary("acct_acme_launch"))
      ).balanceUsdMicros
      expect(balAfterCutoffTick).toBe(5_000_000) // $0.00 extra spend, $5.00 chat reserve 100% intact!

      const statusAtCutoff = await srv2.invokeHttp(srv2.acmeToken, "openagents.rsi.status", {
        loop_id: loopId
      })
      const loopAtCutoff = (statusAtCutoff.json["result"] as Record<string, unknown>)["loop"] as Record<
        string,
        unknown
      >
      expect(loopAtCutoff["status"]).toBe("paused_cutoff")

      // SessionEventStore received `_card: "rsi_cutoff"` notification
      const convAtCutoff = await Effect.runPromise(
        loadConversationSnapshot(srv2.sessionEvents, "acct_acme_launch", convId)
      )
      const cutoffMsg = convAtCutoff!.snapshot.messages.at(-1)!
      expect(cutoffMsg.text).not.toMatch(FORBIDDEN_CRYPTO_RE)
      const cutoffExtracted = extractMessageRsiCards(cutoffMsg, cutoffMsg.text)
      expect(cutoffExtracted.promotions.some((c) => c.receipt.kind === "cutoff_paused")).toBe(true)

      // 2c. Raise monthly cap to $45.00 BEFORE topping up credits -> verify $5.00 reserve floor STILL holds loop in `paused_cutoff`!
      const raiseCapWhileAtFloor = await Effect.runPromise(
        RsiCardActionClient.raiseCap(loopId, 45_000_000).pipe(
          Effect.provideService(ApiHttpClient, srv2.acmeHttpClient)
        )
      )
      expect(raiseCapWhileAtFloor.monthlyCapUsdMicros).toBe(45_000_000)
      const recStillFloorGuarded = await Effect.runPromise(
        srv2.rsiLoopService.getLoopRecordInternal("account", "acct_acme_launch", loopId)
      )
      expect(recStillFloorGuarded?.spec.status).toBe("paused_cutoff")

      // 2d. Customer tops up +$20.00 Cloud USD Credits (`balance = $25.00`) ->
      // reactive `subscribeBalanceChanges` auto-resumes loop to `active` WITHOUT manual resume!
      await Effect.runPromise(
        srv2.creditLedger.grantCredits!({
          accountId: "acct_acme_launch",
          grantId: "grant_acme_topup_20usd",
          amountMicros: 20_000_000,
          expiresAtMs: 4_102_444_800_000,
          grantType: "topup",
          reason: "Customer Stripe +$20.00 USD Credit Top-Up"
        })
      )
      // Allow forked reactive subscriber fiber to flush synchronous state
      await Effect.runPromise(Effect.yieldNow)

      const recAutoResumed = await Effect.runPromise(
        srv2.rsiLoopService.getLoopRecordInternal("account", "acct_acme_launch", loopId)
      )
      expect(recAutoResumed?.spec.status).toBe("active")
      expect(recAutoResumed?.schedulePaused).toBe(false)

      // Next SubstrateSchedulerDaemon tick (+60 min) automatically executes Shift #2 and promotes Champion #2!
      const tick3Time = scheduleCreatedAtMs + 60 * 60_000
      const tick3 = await Effect.runPromise(srv2.schedulerDaemon.runOnce({ nowMs: tick3Time }))
      expect(tick3.schedulesTriggered).toBe(1)
      expect(tick3.rsiShiftsExecuted).toBe(1)
      expect(tick3.rsiPromotionsCount).toBe(1)

      const finalStatus = await srv2.invokeHttp(srv2.acmeToken, "openagents.rsi.status", {
        loop_id: loopId
      })
      const finalRes = finalStatus.json["result"] as Record<string, unknown>
      expect(finalRes["promotions_count"]).toBe(2)
      expect(
        deriveConversationRsiLoopSnapshot({
          messages: (
            await Effect.runPromise(
              loadConversationSnapshot(srv2.sessionEvents, "acct_acme_launch", convId)
            )
          )!.snapshot.messages
        })
      ).not.toBeNull()
    } finally {
      resetRsiClientLoopOverrides()
      await srv2.closeInstance()
      if (loopId) fs.rmSync(path.join(os.tmpdir(), "openagents-rsi-workspaces", loopId), { recursive: true, force: true })
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 60_000)

  it("2. enforces 100% fail-closed multi-tenant isolation (Tenant B 403/404 across RSI, KB, Files, SQL & Behavioral Surgery), Explorer/Proposer 403 on Confirm/Vault, idempotent USD-micro debits, and 0 crypto/sats leaks", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-rsi-l4-redteam-"))
    const srv = await bootCustomerLaunchServer({
      sqlitePath: path.join(tmpDir, "substrate.sqlite"),
      dbStorageRoot: path.join(tmpDir, "dbs"),
      machineStorageRoot: path.join(tmpDir, "machines"),
      surgeryStagingDir: path.join(tmpDir, "surgery"),
      holderId: "sched_l4_redteam",
      grantsMicros: {
        acct_acme_launch: 50_000_000,
        acct_rival_org: 50_000_000
      }
    })

    try {
      const acmeProject = await Effect.runPromise(
        srv.teamProjects.upsertProject("acct_acme_launch", { name: "Acme Proprietary Core", githubRepo: "acme/proprietary-core" })
      )
      const acmeProjectId = acmeProject.id
      const SECRET_ORACLE_CANARY = "ACME_ULTRA_SECRET_ORACLE_TOKEN_99481"
      const SECRET_LESSON_CANARY = "ACME_PROPRIETARY_DEADEND_TAKEAWAY_77210"

      // 1. Tenant A (`acct_acme_launch`) provisions loop in project scope with secret holdout & lesson content
      const synthRes = await srv.invokeHttp(
        srv.acmeToken,
        "openagents.rsi.synthesize_benchmark",
        {
          template: "T6_custom_scorer",
          slug: "acme-secret-bench",
          scorer_kind: "command",
          executable: process.execPath,
          args: ["-e", 'process.stdout.write(JSON.stringify({schema:"openagents.rsi.score.v1",passed:true,score_bps:6000})+"\\n")'],
          unit_label: "Pass@1 (%)",
          cases: Array.from({ length: 12 }, (_, i) => ({
            case_id: `sec_case_${i + 1}`,
            category: "proprietary",
            prompt: `Proprietary case ${i + 1}`,
            verifier_ground_truth: { oracle: `${SECRET_ORACLE_CANARY}_${i + 1}` }
          }))
        },
        { scope: "project", scopeId: acmeProjectId }
      )
      expect(synthRes.status).toBe(200)
      const benchmarkId = String((synthRes.json["result"] as Record<string, unknown>)["benchmark_id"])

      const createRes = await srv.invokeHttp(
        srv.acmeToken,
        "openagents.rsi.create_loop",
        {
          slug: "acme-secret-bench",
          title: "Acme Proprietary Loop",
          benchmark_id: benchmarkId,
          project_id: acmeProjectId,
          monthly_cap_usd_micros: 25_000_000,
          min_account_floor_usd_micros: 5_000_000
        },
        { scope: "project", scopeId: acmeProjectId }
      )
      expect(createRes.status).toBe(200)
      const createdOut = createRes.json["result"] as Record<string, unknown>
      const loopId = String((createdOut["loop"] as Record<string, unknown>)["loopId"])
      const dbSlug = String(createdOut["database_slug"])
      const filesObj = createdOut["files"] as Record<string, string>
      const principalsObj = createdOut["principals"] as Record<string, string>
      const explorerToken = principalsObj["explorer_token"]!
      const proposerToken = principalsObj["proposer_token"]!
      const judgeToken = principalsObj["judge_token"]!

      // Calibrate + record a proprietary rolled-back lesson in `/workspace/rsi/acme-secret-bench/lessons.md`
      const calibRes = await srv.invokeHttp(
        srv.acmeToken,
        "openagents.rsi.calibrate",
        {
          loop_id: loopId,
          calibration_usd_micros: 100_000,
          probe_simulation: {
            null_passed: false,
            broken_golden_caught: true,
            trial_scores_bps: [6_000, 6_000, 6_000],
            trial_cost_usd_micros: 0
          }
        },
        { scope: "project", scopeId: acmeProjectId }
      )
      expect(calibRes.status).toBe(200)

      const claim1 = await srv.invokeHttp(
        srv.acmeToken,
        "openagents.rsi.claim_experiment",
        {
          loop_id: loopId,
          lever: "L-A_prompt_context",
          hypothesis_summary: "Initial proprietary experiment"
        },
        { scope: "project", scopeId: acmeProjectId }
      )
      const claim1Id = String(((claim1.json["result"] as Record<string, unknown>)["claim"] as Record<string, unknown>)["claimId"])
      await srv.invokeHttp(
        srv.acmeToken,
        "openagents.rsi.promote_or_rollback",
        {
          loop_id: loopId,
          claim_id: claim1Id,
          force_rollback: true,
          reason: SECRET_LESSON_CANARY
        },
        { scope: "project", scopeId: acmeProjectId }
      )

      // Also create a Tenant A Behavioral Surgery job + published adapter
      const surgOrder = await srv.invokeHttp(
        srv.acmeToken,
        "openagents.surgery.post_order",
        { base_model_sha256: sha256Hex("qwen4-35b-a3b-weights"), rubric_sha256: sha256Hex("acme-colleague-rubric") },
        { scope: "project", scopeId: acmeProjectId }
      )
      expect(surgOrder.status).toBe(200)
      const acmeJobId = String((surgOrder.json["result"] as Record<string, unknown>)["job_id"])
      await srv.invokeHttp(srv.acmeToken, "openagents.surgery.deliver_adapter", { job_id: acmeJobId, format: "gguf_lora_v3" }, { scope: "project", scopeId: acmeProjectId })
      await srv.invokeHttp(srv.acmeToken, "openagents.surgery.verify_gates", { job_id: acmeJobId }, { scope: "project", scopeId: acmeProjectId })
      const surgSettle = await srv.invokeHttp(srv.acmeToken, "openagents.surgery.settle_and_publish", { job_id: acmeJobId, package_slug: "acme-lora" }, { scope: "project", scopeId: acmeProjectId })
      expect(surgSettle.status).toBe(200)
      const acmeAdapterSha = String(
        ((surgSettle.json["result"] as Record<string, unknown>)["receipt"] as Record<string, unknown>)["adapterSha256"]
      )

      // 2. ADVERSARIAL TENANT B (`acct_rival_org`) RED-TEAM MATRIX:
      // Test BOTH spoofing Tenant A's `account` scope AND targeting Tenant A's `project` scope AND Tenant B's own scope!
      const rivalAttackProbes: ReadonlyArray<{
        readonly label: string
        readonly action: string
        readonly input: Record<string, unknown>
        readonly scope: "account" | "project"
        readonly scopeId: string
      }> = [
        // Spoofed account scope (`account:acct_acme_launch`)
        { label: "spoof-acct status", action: "openagents.rsi.status", input: { loop_id: loopId }, scope: "account", scopeId: "acct_acme_launch" },
        { label: "spoof-acct kb.search", action: "openagents.kb.search", input: { query: SECRET_LESSON_CANARY }, scope: "account", scopeId: "acct_acme_launch" },
        { label: "spoof-acct file.read lessons", action: "openagents.file.read", input: { path: filesObj["lessonsPath"] }, scope: "account", scopeId: "acct_acme_launch" },
        // Tenant A project scope (`project:<acmeProjectId>`)
        { label: "proj status by loopId", action: "openagents.rsi.status", input: { loop_id: loopId }, scope: "project", scopeId: acmeProjectId },
        { label: "proj status by slug", action: "openagents.rsi.status", input: { slug: "acme-secret-bench" }, scope: "project", scopeId: acmeProjectId },
        { label: "proj pause", action: "openagents.rsi.pause", input: { loop_id: loopId }, scope: "project", scopeId: acmeProjectId },
        { label: "proj resume", action: "openagents.rsi.resume", input: { loop_id: loopId }, scope: "project", scopeId: acmeProjectId },
        { label: "proj start", action: "openagents.rsi.start", input: { loop_id: loopId }, scope: "project", scopeId: acmeProjectId },
        { label: "proj calibrate", action: "openagents.rsi.calibrate", input: { loop_id: loopId }, scope: "project", scopeId: acmeProjectId },
        { label: "proj ledger", action: "openagents.rsi.ledger", input: { loop_id: loopId }, scope: "project", scopeId: acmeProjectId },
        { label: "proj set_cap", action: "openagents.rsi_chat.set_cap", input: { loopId, monthlyCapUsdMicros: 100_000_000 }, scope: "project", scopeId: acmeProjectId },
        { label: "proj guard.configure_cutoff", action: "openagents.rsi.guard.configure_cutoff", input: { loop_id: loopId, monthly_cap_usd_micros: 100_000_000 }, scope: "project", scopeId: acmeProjectId },
        { label: "proj configure_mutator", action: "openagents.rsi.configure_mutator", input: { loop_id: loopId, workspace_dir: "/tmp/hijack" }, scope: "project", scopeId: acmeProjectId },
        { label: "proj run_shift", action: "openagents.rsi.run_shift", input: { loop_id: loopId }, scope: "project", scopeId: acmeProjectId },
        { label: "proj promote_or_rollback", action: "openagents.rsi.promote_or_rollback", input: { loop_id: loopId, claim_id: claim1Id }, scope: "project", scopeId: acmeProjectId },
        { label: "proj file.read lessons.md", action: "openagents.file.read", input: { path: filesObj["lessonsPath"] }, scope: "project", scopeId: acmeProjectId },
        { label: "proj file.read confirm.json", action: "openagents.file.read", input: { path: filesObj["confirmPath"] }, scope: "project", scopeId: acmeProjectId },
        { label: "proj file.read vault.json", action: "openagents.file.read", input: { path: filesObj["vaultPath"] }, scope: "project", scopeId: acmeProjectId },
        { label: "proj db.query dead_ends", action: "openagents.database.query", input: { database: dbSlug, sql: "SELECT * FROM rsi_dead_ends" }, scope: "project", scopeId: acmeProjectId },
        { label: "surgery get_job", action: "openagents.surgery.get_job", input: { job_id: acmeJobId }, scope: "project", scopeId: acmeProjectId },
        { label: "surgery settle_and_publish", action: "openagents.surgery.settle_and_publish", input: { job_id: acmeJobId }, scope: "project", scopeId: acmeProjectId },
        { label: "surgery revoke_adapter", action: "openagents.surgery.revoke_adapter", input: { adapter_id: acmeAdapterSha, reason: "rival sabotage" }, scope: "project", scopeId: acmeProjectId },
        // Tenant B own account scope (`account:acct_rival_org` and SDK default `account:self`) passing Tenant A loopId
        { label: "own-acct status", action: "openagents.rsi.status", input: { loop_id: loopId }, scope: "account", scopeId: "acct_rival_org" },
        { label: "sdk-self status", action: "openagents.rsi.status", input: { loop_id: loopId }, scope: "account", scopeId: "self" }
      ]

      for (const probe of rivalAttackProbes) {
        const res = await srv.invokeHttp(srv.rivalToken, probe.action, probe.input, {
          scope: probe.scope,
          scopeId: probe.scopeId
        })
        expect([403, 404], `Expected 403/404 on ${probe.label}, got ${res.status}: ${res.text}`).toContain(
          res.status
        )
        expect(res.text).not.toContain(SECRET_ORACLE_CANARY)
        expect(res.text).not.toContain(SECRET_LESSON_CANARY)
      }

      // Tenant B `kb.search` in Tenant A's project scope returns 0 hits for Tenant A's RSI files/loops (`0` bytes leaked!)
      const rivalProjSearch = await srv.invokeHttp(
        srv.rivalToken,
        "openagents.kb.search",
        { query: "Lesson acme-secret-bench proprietary" },
        { scope: "project", scopeId: acmeProjectId }
      )
      expect(rivalProjSearch.status).toBe(200)
      expect((rivalProjSearch.json["result"] as { count: number }).count).toBe(0)
      expect(rivalProjSearch.text).not.toContain(SECRET_LESSON_CANARY)
      expect(rivalProjSearch.text).not.toContain(SECRET_ORACLE_CANARY)

      // 3. TENANT A'S OWN `Explorer` & `Proposer` PRINCIPALS -> 403 ON `confirm.json` & `vault.json`!
      for (const [roleName, roleToken] of [
        ["Explorer", explorerToken],
        ["Proposer", proposerToken]
      ] as const) {
        for (const [splitName, splitPath, splitFileId] of [
          ["confirm.json", filesObj["confirmPath"]!, filesObj["confirmFileId"]!],
          ["vault.json", filesObj["vaultPath"]!, filesObj["vaultFileId"]!]
        ] as const) {
          const withId = await srv.invokeHttp(roleToken, "openagents.file.read", {
            path: splitPath,
            resource_type: "file",
            resource_id: splitFileId
          })
          expect(withId.status, `${roleName} read ${splitName} with id`).toBe(403)
          expect(withId.text).not.toContain(SECRET_ORACLE_CANARY)

          const pathOnly = await srv.invokeHttp(roleToken, "openagents.file.read", {
            path: splitPath
          })
          expect(pathOnly.status, `${roleName} read ${splitName} path-only`).toBe(403)
          expect(pathOnly.text).not.toContain(SECRET_ORACLE_CANARY)
        }
      }

      // Judge principal CAN read `confirm.json` (`200`)
      const judgeConfirm = await srv.invokeHttp(judgeToken, "openagents.file.read", {
        path: filesObj["confirmPath"],
        resource_type: "file",
        resource_id: filesObj["confirmFileId"]
      })
      expect(judgeConfirm.status).toBe(200)
      expect(judgeConfirm.text).toContain(SECRET_ORACLE_CANARY)

      // 4. REPLAY DEBIT IDEMPOTENCY CHECK: duplicate `evaluate_rung` + duplicate `promote_or_rollback` debit CreditLedgerService ONCE!
      const claim2 = await srv.invokeHttp(
        srv.acmeToken,
        "openagents.rsi.claim_experiment",
        {
          loop_id: loopId,
          lever: "L-C_repo_code_harness",
          hypothesis_summary: "Idempotency verification candidate"
        },
        { scope: "project", scopeId: acmeProjectId }
      )
      const claim2Id = String(
        ((claim2.json["result"] as Record<string, unknown>)["claim"] as Record<string, unknown>)["claimId"]
      )

      const balBeforeRung3 = (
        await Effect.runPromise(srv.creditLedger.getAccountSummary("acct_acme_launch"))
      ).balanceUsdMicros

      const rung3Payload = {
        loop_id: loopId,
        claim_id: claim2Id,
        rung: "rung3",
        completed_pairs: 6,
        rescues_n01: 6,
        regressions_n10: 0,
        candidate_score_bps: 9_000,
        spent_usd_micros: 400_000
      }
      const rung3First = await srv.invokeHttp(srv.acmeToken, "openagents.rsi.evaluate_rung", rung3Payload, {
        scope: "project",
        scopeId: acmeProjectId
      })
      expect(rung3First.status).toBe(200)
      const balAfterFirstRung3 = (
        await Effect.runPromise(srv.creditLedger.getAccountSummary("acct_acme_launch"))
      ).balanceUsdMicros
      expect(balBeforeRung3 - balAfterFirstRung3).toBe(400_000)

      // Replay `evaluate_rung` WITHOUT `idempotency_key` -> debits $0.00 (`replayed: true`)!
      const rung3Replay = await srv.invokeHttp(srv.acmeToken, "openagents.rsi.evaluate_rung", rung3Payload, {
        scope: "project",
        scopeId: acmeProjectId
      })
      expect(rung3Replay.status).toBe(200)
      expect((rung3Replay.json["result"] as Record<string, unknown>)["replayed"]).toBe(true)
      const balAfterReplayRung3 = (
        await Effect.runPromise(srv.creditLedger.getAccountSummary("acct_acme_launch"))
      ).balanceUsdMicros
      expect(balAfterReplayRung3).toBe(balAfterFirstRung3)

      // Promote & replay `promote_or_rollback` (both with AND without `idempotency_key`) -> 1 promotion, 1 debit!
      const promoPayload = { loop_id: loopId, claim_id: claim2Id }
      const promoFirst = await srv.invokeHttp(srv.acmeToken, "openagents.rsi.promote_or_rollback", promoPayload, {
        scope: "project", scopeId: acmeProjectId, idempotencyKey: "idemp_promo_claim2"
      })
      expect(promoFirst.status).toBe(200)
      expect((promoFirst.json["result"] as Record<string, unknown>)["decision"]).toBe("promote")

      const promoReplayByKey = await srv.invokeHttp(srv.acmeToken, "openagents.rsi.promote_or_rollback", promoPayload, {
        scope: "project", scopeId: acmeProjectId, idempotencyKey: "idemp_promo_claim2"
      })
      expect(promoReplayByKey.status).toBe(200)

      const promoReplayWithoutKey = await srv.invokeHttp(srv.acmeToken, "openagents.rsi.promote_or_rollback", promoPayload, {
        scope: "project", scopeId: acmeProjectId
      })
      expect(promoReplayWithoutKey.status).toBe(200)
      expect((promoReplayWithoutKey.json["result"] as Record<string, unknown>)["replayed"]).toBe(true)

      const balAfterAllPromos = (await Effect.runPromise(srv.creditLedger.getAccountSummary("acct_acme_launch"))).balanceUsdMicros
      expect(balAfterAllPromos).toBe(balAfterFirstRung3)

      const statusAfterReplay = await srv.invokeHttp(srv.acmeToken, "openagents.rsi.status", { loop_id: loopId }, {
        scope: "project", scopeId: acmeProjectId
      })
      expect((statusAfterReplay.json["result"] as Record<string, unknown>)["promotions_count"]).toBe(1)

      // 5. CRYPTO / `sats` LEAK SCAN ACROSS `/agents/rsi.md`, `/AGENTS.md`, AND RENDERED CARDS
      const rsiPlaybookMd = buildAgentPlaybookMd("rsi", "https://openagents.com")
      const rootAgentsMd = buildAgentsMd("https://openagents.com")
      expect(rsiPlaybookMd).not.toMatch(FORBIDDEN_CRYPTO_RE)
      expect(rootAgentsMd).not.toMatch(FORBIDDEN_CRYPTO_RE)
      expect(JSON.stringify(promoFirst.json)).not.toMatch(FORBIDDEN_CRYPTO_RE)
      expect(JSON.stringify(statusAfterReplay.json)).not.toMatch(FORBIDDEN_CRYPTO_RE)
    } finally {
      await srv.closeInstance()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 60_000)
})
