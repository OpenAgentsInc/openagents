// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"
import { TestClock } from "effect/testing"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import {
  BUILTIN_SLASH_COMMANDS,
  ComposerSlashCommandName,
  parseRsiSlashCommand
} from "@openagentsinc/shared/composer-slash.ts"
import {
  buildMentionPopoverItems,
  detectComposerTrigger
} from "@openagentsinc/shared/composer.ts"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import { renderMessageRow } from "@openagentsinc/ui/ai"
import { makeInitialAppEnvironmentsState } from "../client/app/environmentsState.ts"
import { AppMsg } from "../client/app/msg.ts"
import {
  DEFAULT_APP_MODELS,
  EMPTY_APP_CREDITS,
  INITIAL_LOCAL_DICTATION_STATE,
  type AppMessage,
  type AppModel
} from "../client/app/schemas.ts"
import { INITIAL_APP_TEAMS_PROJECTS_STATE } from "../client/app/teamsProjectsState.ts"
import { INITIAL_APP_SWARM_UI_STATE } from "../client/app/swarmSchemas.ts"
import { renderAppChatInfoSidebar } from "../client/app/views/chatInfoView.ts"
import { deriveConversationRsiLoopSnapshot } from "../client/components/rsiSidebarBridge.ts"
import {
  ThreadRightSidebar,
  ThreadRightSidebarEvents
} from "../client/components/ThreadRightSidebar.ts"
import { makeInitialAppVoiceState } from "../client/services/AppVoiceRuntime.ts"
import {
  AGENTS_MD_MAX_LINES,
  buildAgentPlaybookMd,
  renderAgentsMdRouter
} from "../server/AgentOnboardingDocs.ts"
import { AgentReadyRoutes } from "../server/AgentReadyRoutes.ts"

const FORBIDDEN_CRYPTO_RE = /\b(sats?|bitcoin|btc|lightning|wallet)\b/i

const makeTestDesktopAppModel = (messages: ReadonlyArray<AppMessage>): AppModel => ({
  authState: "signed_in",
  authAccountId: "acct_rsi_test",
  authEmail: "alex@acme.dev",
  authLabel: "Alex",
  loginScreen: "email",
  loginEmail: "",
  loginSentEmail: "",
  loginCode: "",
  loginPendingAction: "none",
  loginError: null,
  loginInfo: null,
  credits: EMPTY_APP_CREDITS,
  creditsBusy: false,
  creditsError: null,
  creditsInfo: null,
  conversationId: "conv_rsi_1",
  activeTurnId: "",
  hydratedAccountId: "acct_rsi_test",
  lastSyncedSeq: 0,
  conversations: [],
  conversationsLoading: false,
  loadingConversationId: "",
  conversationLoadGen: 0,
  sidebarOpen: true,
  sidebarSearchOpen: false,
  sidebarSearchQuery: "",
  commandPaletteOpen: false,
  commandPaletteQuery: "",
  commandPaletteActiveValue: null,
  commandPalettePage: null,
  expandedProjectIds: [],
  renamingConversationId: null,
  renameConversationDraft: "",
  focusMode: false,
  preFocusSidebarOpen: true,
  chatInfoOpen: true,
  chatInfoConnectorsOpen: true,
  chatInfoFilesExpanded: false,
  chatInfoGitBranch: "main",
  chatInfoDiffFiles: [],
  chatInfoPreview: null,
  recentCollapsed: false,
  olderConversationsRevealed: 0,
  settingsOpen: false,
  recoveryModalOpen: false,
  activeView: "chat",
  tp: {
    ...INITIAL_APP_TEAMS_PROJECTS_STATE,
    activeProjectId: "prj_acme_backend",
    projects: [
      {
        id: "prj_acme_backend",
        teamId: null,
        name: "Acme Backend",
        description: "Checkout API service",
        goal: "Cut p95 latency",
        instructions: "",
        repos: ["acme/checkout-service"],
        visibility: "private",
        pinned: false,
        archived: false,
        coordinatorConversationId: null,
        updatedAtMs: 1_765_200_000_000
      }
    ]
  },
  env: makeInitialAppEnvironmentsState(),
  voice: makeInitialAppVoiceState(),
  dictation: INITIAL_LOCAL_DICTATION_STATE,
  colorTheme: "darklit",
  selectedModel: "agent-q/agent-q",
  sessionModelExplicitlyChanged: false,
  interactiveApprovals: false,
  settingsAdvancedOpen: [],
  availableModels: [...DEFAULT_APP_MODELS],
  modelPickerOpen: false,
  favoriteModels: [],
  recentModels: [],
  localModel: null,
  localSetupRequested: false,
  localModelActionBusy: false,
  localModelError: null,
  localModelHighlight: false,
  localModelHfTokenDraft: "",
  localModelPiratefaceKeyDraft: "",
  ergoStatus: null,
  ergoUrlDraft: "",
  ergoApiKeyDraft: "",
  ergoActionBusy: false,
  ergoError: null,
  subqStatus: null,
  subqApiKeyDraft: "",
  subqActionBusy: false,
  subqError: null,
  fireworksStatus: null,
  fireworksApiKeyDraft: "",
  fireworksActionBusy: false,
  fireworksError: null,
  claudeDelegateStatus: null,
  claudeDelegateBinaryPathDraft: "",
  claudeDelegateModelDraft: "",
  claudeDelegateMaxBudgetDraft: "5",
  claudeDelegatePermissionMode: "default",
  claudeDelegateWorktreeByDefault: false,
  claudeDelegateApiKeyDraft: "",
  claudeDelegateActionBusy: false,
  claudeDelegateError: null,
  tbenchTasks: [],
  mcpConnectors: [],
  mcpActionBusy: false,
  mcpActionError: null,
  swarm: INITIAL_APP_SWARM_UI_STATE,
  draft: "",
  attachments: [],
  processingImages: false,
  attachmentError: null,
  attachmentGen: 0,
  draggingImages: false,
  submitting: false,
  streaming: false,
  composerDispatchMode: "steer",
  queuedFollowUps: [],
  cwd: "/workspace/acme-checkout",
  recentCwds: ["/workspace/acme-checkout"],
  updateState: null,
  appVersion: "1.0.0",
  nextSeq: 1,
  lastDeliveryAt: -1,
  flushGen: 0,
  idleTimerArmed: false,
  idleFlushDueAt: 0,
  messages: [...messages],
  backgroundThreads: {},
  subagents: [],
  activeSubagentId: null,
  jobs: [],
  activeJobId: null,
  jobsStripExpanded: null,
  jobStoppingId: null,
  jobLoadingId: null,
  rightPaneMode: "closed",
  rightPaneExpanded: false,
  rightPaneWidthPx: 280,
  qwen4VizFocus: "overview",
  qwen4VizSelectedLayer: 1,
  qwen4VizAccent: "cyan",
  qwen4VizFrozen: false,
  qwen4VizDetailsOpen: false,
  qwen4VizPoppedOut: false,
  qwen4VizSeq: 0,
  qwen4VizNativeFrame: null,
  surgeryStudioMode: "surface",
  surgeryStudioFamily: "qwen4",
  surgeryStudioArmId: "arm3_psionic",
  surgeryStudioSelectedLayer: 3,
  surgeryStudioAccent: "cyan",
  surgeryStudioFrozen: false,
  surgeryStudioShowLabels: false,
  surgeryStudioProtectEdited: true,
  surgeryStudioDetailsOpen: false,
  surgeryStudioSubpanel: "inspector",
  surgeryStudioPoppedOut: false,
  surgeryStudioSnapshot: null,
  surgeryStudioStatusNote: null,
  surgeryStudioHotSwapBusy: false,
  subagentsStripExpanded: null,
  subagentDraft: "",
  subagentSubmitting: false,
  subagentStoppingId: null,
  subagentClockMs: 1_765_200_100_000,
  pendingWakeups: null,
  pendingQuestions: [],
  questionSubmittingId: null,
  questionErrors: {},
  toastNotice: null,
  toastGen: 0
})

let appSidebarHarnessId = 0

const renderAppSidebarHtml = (model: AppModel): Promise<string> => {
  appSidebarHarnessId += 1
  const Harness = Html.component({
    name: `AppChatInfoRsiHarness${appSidebarHarnessId}`,
    props: Schema.Struct({}),
    model: Schema.Struct({}),
    message: AppMsg,
    restore: false
  }).make({
    init: () => ({}),
    update: new Proxy(
      {},
      {
        get: () => ($: { readonly model: Record<string, never> }) => $.model
      }
    ) as never,
    view: (h) => renderAppChatInfoSidebar(h, model, false)
  })
  return Effect.runPromise(HtmlServer.renderToHtml(Harness, {})).then((r) => r.html)
}

describe("RSI Phase R5: /agents/rsi.md Playbook, /rsi Slash & 4-Primitive UI E2E (#14591)", () => {
  it("1. serves GET /AGENTS.md <= 250 lines and GET /agents/rsi.md with valid frontmatter and USD-only openagents.rsi.* onboarding commands", async () => {
    const routerMd = renderAgentsMdRouter("https://openagents.com")
    const lineCount = routerMd.split("\n").length
    expect(lineCount).toBeLessThanOrEqual(AGENTS_MD_MAX_LINES)
    expect(routerMd).toContain("/agents/rsi.md")
    expect(routerMd).toContain("Recursive Self-Improvement as a Service (OpenAgents RSI)")
    expect(routerMd).not.toMatch(FORBIDDEN_CRYPTO_RE)

    const rsiPlaybookMd = buildAgentPlaybookMd("rsi", "https://openagents.com")
    expect(rsiPlaybookMd).toMatch(/^---\ntitle: OpenAgents Agent Playbook — Recursive Self-Improvement as a Service \(OpenAgents RSI\)/)
    expect(rsiPlaybookMd).toContain("canonical: https://openagents.com/agents/rsi.md")
    expect(rsiPlaybookMd).toContain("## 1. Detect")
    expect(rsiPlaybookMd).toContain("## 2. Act")
    expect(rsiPlaybookMd).toContain("## 3. Verify")
    expect(rsiPlaybookMd).toContain("openagents.billing.summarize_tag_usage")
    expect(rsiPlaybookMd).toContain("openagents.rsi.status")
    expect(rsiPlaybookMd).toContain("openagents.rsi.synthesize_benchmark")
    expect(rsiPlaybookMd).toContain("openagents.rsi.create_loop")
    expect(rsiPlaybookMd).toContain("openagents.rsi.calibrate")
    expect(rsiPlaybookMd).toContain("openagents.rsi.start")
    expect(rsiPlaybookMd).toContain("openagents.rsi.ledger")
    expect(rsiPlaybookMd).toContain("/workspace/rsi/<slug>/lessons.md")
    expect(rsiPlaybookMd).toContain("$5.00")
    expect(rsiPlaybookMd).not.toMatch(FORBIDDEN_CRYPTO_RE)

    const MockRoot = HttpRouter.use((router) =>
      Effect.gen(function* () {
        yield* router.add(
          "GET",
          "/",
          Effect.succeed(HttpServerResponse.text("ok", { status: 200 }))
        )
      })
    )
    const { handler, dispose } = HttpRouter.toWebHandler(
      Layer.mergeAll(AgentReadyRoutes, MockRoot).pipe(Layer.provide(HttpServer.layerServices))
    )
    try {
      const agentsRes = await handler(new Request("https://openagents.com/AGENTS.md"))
      expect(agentsRes.status).toBe(200)
      const agentsText = await agentsRes.text()
      expect(agentsText.split("\n").length).toBeLessThanOrEqual(AGENTS_MD_MAX_LINES)

      const rsiRes = await handler(new Request("https://openagents.com/agents/rsi.md"))
      expect(rsiRes.status).toBe(200)
      expect(rsiRes.headers.get("content-type")).toContain("text/markdown")
      const rsiText = await rsiRes.text()
      expect(rsiText).toContain("openagents.rsi.synthesize_benchmark")
      expect(rsiText).not.toMatch(FORBIDDEN_CRYPTO_RE)
    } finally {
      await dispose()
    }
  })

  it("2. resolves /rsi composer slash command autocomplete and onboarding prompt cleanly", () => {
    expect(Schema.decodeUnknownOption(ComposerSlashCommandName)("rsi")._tag).toBe("Some")
    const slashEntry = BUILTIN_SLASH_COMMANDS.find((c) => c.command === "rsi")
    expect(slashEntry).toMatchObject({
      command: "rsi",
      label: "/rsi",
      description: "Recursively self-improve a repo, agent, operator, or workflow"
    })

    const trigger = detectComposerTrigger("/rs")
    expect(trigger?.kind).toBe("slash-command")
    const suggestions = buildMentionPopoverItems({
      trigger: trigger!,
      files: [],
      prs: [],
      threads: [],
      models: []
    })
    expect(suggestions[0]).toMatchObject({
      id: "slash:rsi",
      kind: "slash",
      label: "/rsi",
      command: "rsi"
    })

    const parsed = parseRsiSlashCommand(
      "/rsi Improve p95 latency on acme/checkout-service while keeping tests green"
    )
    expect(parsed?.kind).toBe("onboard")
    if (parsed && "prompt" in parsed) {
      expect(parsed.prompt).toContain("Dev/Confirm/Vault")
      expect(parsed.prompt).not.toMatch(FORBIDDEN_CRYPTO_RE)
    }
  })

  it("3. renders RsiOnboardingCalibrationCard & RsiPromotionReceiptCard inline in MessageRow with USD-only copy", async () => {
    const calibrateMsg: ChatMessage = {
      id: "m_cal",
      role: "assistant",
      turn: 1,
      thinking: "",
      text: "Day-Zero calibration passed across all 3 gates.",
      tools: [
        {
          id: "tc_1",
          kind: "command",
          command: "openagents.rsi.calibrate",
          path: "acme/checkout-service",
          found: true,
          exit: 0,
          timedOut: false,
          output: JSON.stringify({
            schema: "openagents.rsi.calibration.v1",
            receiptId: "rcpt_1",
            loopId: "rsi_checkout",
            benchmarkId: "rsib_checkout",
            title: "Improve Checkout API Latency",
            targetKind: "codebase",
            baselineFormatted: "142 ms",
            casesSha256: "1".repeat(64),
            scorerSha256: "2".repeat(64),
            policySha256: "3".repeat(64),
            devCaseCount: 24,
            canaryCaseCount: 8,
            confirmCaseCount: 15,
            vaultCaseCount: 12,
            nullProbeScoreBps: 0,
            nullProbeCaughtFailure: true,
            baselineScoreBps: 14200,
            baselineRepeatabilityCvBps: 180,
            maxRepeatabilityCvBps: 500,
            baselineHarnessErrors: 0,
            confirmProtected403Verified: true,
            estimatedCycleUsdMicros: 850_000,
            monthlyCapUsdMicros: 40_000_000,
            minAccountFloorUsdMicros: 5_000_000,
            confidentialityTier: "hardened_os",
            admitted: true,
            reason: "ok",
            calibratedAtMs: 1_765_200_000_000
          })
        }
      ],
      streaming: false,
      ending: "finished"
    }

    const promoteMsg: ChatMessage = {
      id: "m_promo",
      role: "assistant",
      turn: 2,
      thinking: "",
      text: "Promoted exp_014 after Confirm ABBA verification.",
      tools: [
        {
          id: "tc_2",
          kind: "command",
          command: "openagents.rsi.promote_or_rollback",
          path: "acme/checkout-service",
          found: true,
          exit: 0,
          timedOut: false,
          output: JSON.stringify({
            schema: "openagents.rsi.promotion-receipt.v1",
            promotionId: "promo_14",
            loopId: "rsi_checkout",
            claimId: "exp_014",
            lever: "L-C_repo_code_harness",
            promotionMode: "draft_pr_human_merge",
            admitted: true,
            reason: "promoted",
            baselineFormatted: "142 ms",
            championFormatted: "89 ms",
            deltaFormatted: "−37.3%",
            previousScoreBps: 14200,
            newChampionScoreBps: 8900,
            confirmDeltaBps: -5300,
            devDeltaBps: -5500,
            generalizationGapBps: 200,
            rescuesN01: 8,
            regressionsN10: 0,
            pMcNemarOneSided: 0.004,
            bootstrapLow95Bps: -6100,
            bootstrapHigh95Bps: -3900,
            efficiencyGainBps: 3730,
            spentUsdMicros: 2_600_000,
            costPerBasisPointMicros: 4905,
            promotedArtifactRef: "https://github.com/acme/checkout-service/pull/418",
            createdAtMs: 1_765_200_600_000
          })
        }
      ],
      streaming: false,
      ending: "finished"
    }

    const StreamComp = Html.component({
      name: "RsiFourPrimitiveCenterStream",
      props: Schema.Struct({}),
      model: Schema.Struct({}),
      message: AppMsg,
      restore: false
    }).make({
      init: () => ({}),
      update: new Proxy(
        {},
        {
          get: () => ($: { readonly model: Record<string, never> }) => $.model
        }
      ) as never,
      view: (h) =>
        h.div.children(
          renderMessageRow(h, calibrateMsg),
          renderMessageRow(h, promoteMsg)
        )
    })

    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(StreamComp, {}))
    expect(html).toContain("data-testid=\"rsi-onboarding-calibration-card\"")
    expect(html).toContain("Improve Checkout API Latency")
    expect(html).toContain("Confirm 403 Sealed")
    expect(html).toContain("Monthly cap $40.00")
    expect(html).toContain("$5.00 kept for chat")
    expect(html).toContain("Start RSI Loop")
    expect(html).toContain("data-testid=\"rsi-promotion-receipt-exp_014\"")
    expect(html).toContain("142 ms → 89 ms (−37.3%)")
    expect(html).toContain("Review PR #418")
    expect(html).toContain("$2.60")
    expect(html).not.toMatch(FORBIDDEN_CRYPTO_RE)
  })

  it.effect(
    "4a. renders 0 RSI DOM nodes in ThreadRightSidebar on normal chats and lights up RsiChatInfoSection on active RSI chats",
    () =>
      Effect.gen(function* () {
        const origFetch = globalThis.fetch
        let activeSessionSnapshotJson = JSON.stringify({
          messages: [
            {
              id: "m_norm",
              role: "assistant",
              text: "All unit tests passed.",
              tools: []
            }
          ]
        })

        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const rawUrl =
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.toString()
                : input.url
          const parsedUrl = new URL(rawUrl, "http://localhost")
          if (parsedUrl.pathname.endsWith("/snapshot")) {
            return new Response(activeSessionSnapshotJson, {
              status: 200,
              headers: { "content-type": "application/json" }
            })
          }
          return new Response("{}", { status: 404 })
        }) as typeof fetch

        try {
          // Normal non-RSI chat -> 0 RSI DOM nodes
          const normalPlay = yield* HtmlPlay.make(ThreadRightSidebar, {
            sessionId: "sess_normal_chat",
            signedIn: true,
            isEmptyChat: false,
            running: false,
            workerStatus: "ready",
            executionTarget: "cloud",
            environmentName: "Default",
            repoSlug: "acme/checkout-service",
            branchName: "main",
            contextPct: 14,
            outputTokens: 640,
            messageCount: 2,
            projectId: "prj_acme",
            projectName: "Acme Backend",
            messageOutputs: []
          })

          yield* TestClock.adjust("30 millis")
          yield* normalPlay.expect(Locator.testId("thread-right-sidebar")).toExist()
          yield* normalPlay.expect(Locator.testId("rsi-chat-info-section")).toBeAbsent()
          yield* normalPlay.expect(Locator.text("RSI Loop")).toBeAbsent()

          // Active RSI chat hydrated from session messages -> full RsiChatInfoSection
          activeSessionSnapshotJson = JSON.stringify({
            messages: [
              {
                id: "m_status_1",
                role: "assistant",
                text: "Shift exp_020 is running Rung 3 Blind Judge.",
                tools: [
                  {
                    command: "openagents.rsi.status",
                    path: "acme/checkout-service",
                    output: JSON.stringify({
                      loopId: "rsi_01JEYcheckout",
                      title: "Checkout API Latency",
                      status: "active",
                      metricLabel: "p95 Latency (Confirm)",
                      baselineFormatted: "142 ms",
                      championFormatted: "89 ms",
                      deltaFormatted: "−37.3%",
                      promotionsCount: 4,
                      totalRunsCount: 19,
                      activeShift: {
                        rungLabel: "Rung 3 Blind Judge",
                        experimentId: "exp_020",
                        lever: "L-C_repo_code_harness",
                        summary: "Batch SQL preloader"
                      },
                      spentUsdMicros: 14_200_000,
                      monthlyCapUsdMicros: 40_000_000,
                      promotedOutputs: [
                        {
                          id: "pr_418",
                          kind: "pr",
                          label: "PR #418",
                          prNumber: 418,
                          deltaFormatted: "−24%",
                          href: "https://github.com/acme/checkout-service/pull/418"
                        }
                      ],
                      lessonsCount: 11
                    })
                  }
                ]
              }
            ]
          })

          const rsiPlay = yield* HtmlPlay.make(ThreadRightSidebar, {
            sessionId: "sess_rsi_chat",
            signedIn: true,
            isEmptyChat: false,
            running: true,
            workerStatus: "running",
            executionTarget: "cloud",
            environmentName: "Default",
            repoSlug: "acme/checkout-service",
            branchName: "main",
            contextPct: 38,
            outputTokens: 2100,
            messageCount: 4,
            projectId: "prj_acme",
            projectName: "Acme Backend",
            messageOutputs: []
          })

          yield* TestClock.adjust("30 millis")
          yield* rsiPlay.expect(Locator.testId("rsi-chat-info-section")).toExist()
          yield* rsiPlay.expect(Locator.testId("rsi-rail-status-label")).toHaveText("Active")
          yield* rsiPlay.expect(Locator.text("142 ms → 89 ms")).toExist()
          yield* rsiPlay.expect(Locator.text("Rung 3 Blind Judge")).toExist()
          yield* rsiPlay.expect(Locator.testId("rsi-rail-budget-readout")).toHaveText(
            "$14.20 / $40.00"
          )
          yield* rsiPlay.expect(Locator.text("PR #418")).toExist()
          yield* rsiPlay.expect(Locator.text("11 notes")).toExist()

          // Clicking PR #418 emits RequestedOpenExternalUrl
          yield* rsiPlay.click(Locator.testId("rsi-rail-output-pr_418"))
          yield* TestClock.adjust("10 millis")
          expect(rsiPlay.root.emitted).toContainEqual(
            ThreadRightSidebarEvents.RequestedOpenExternalUrl({
              url: "https://github.com/acme/checkout-service/pull/418"
            })
          )

          // Clicking Pause toggles rail status to Paused
          yield* rsiPlay.click(Locator.testId("rsi-rail-toggle-pause-btn"))
          yield* TestClock.adjust("10 millis")
          yield* rsiPlay.expect(Locator.testId("rsi-rail-status-label")).toHaveText("Paused")
        } finally {
          globalThis.fetch = origFetch
        }
      }).pipe(Effect.provide(TestHost.layer()))
  )

  it("4b. renders 0 RSI DOM nodes in Desktop/Mobile chatInfoView on normal chats and renders RsiChatInfoSection on RSI chats", async () => {
    const normalModel = makeTestDesktopAppModel([
      {
        id: "app_msg_1",
        role: "assistant",
        text: "Refactored checkout handler.",
        rawText: "Refactored checkout handler.",
        activity: [],
        errorText: "",
        startedAtMs: 1_765_200_000_000,
        durationMs: 1200,
        streaming: false,
        fadeActive: false
      }
    ])

    expect(deriveConversationRsiLoopSnapshot({ messages: normalModel.messages })).toBeNull()
    const normalHtml = await renderAppSidebarHtml(normalModel)
    expect(normalHtml).toContain("Acme Backend")
    expect(normalHtml).not.toContain("rsi-chat-info-section")
    expect(normalHtml).not.toContain("RSI Loop")

    const rsiModel = makeTestDesktopAppModel([
      {
        id: "app_msg_cal",
        role: "assistant",
        text: "Calibrated checkout RSI loop.",
        rawText: "Calibrated checkout RSI loop.",
        activity: [
          {
            id: "act_cal",
            kind: "command",
            command: "openagents.rsi.calibrate",
            path: "acme/checkout-service",
            exit: 0,
            output: JSON.stringify({
              schema: "openagents.rsi.calibration.v1",
              receiptId: "rcpt_app_1",
              loopId: "rsi_app_checkout",
              title: "Checkout API Latency",
              unitLabel: "p95_ms",
              baselineFormatted: "142 ms",
              devCaseCount: 24,
              confirmCaseCount: 15,
              vaultCaseCount: 12,
              monthlyCapUsdMicros: 40_000_000,
              admitted: true,
              reason: "ok"
            })
          },
          {
            id: "act_start",
            kind: "command",
            command: "openagents.rsi.start",
            path: "acme/checkout-service",
            exit: 0,
            output: JSON.stringify({
              loopId: "rsi_app_checkout",
              status: "active",
              activeShift: {
                rung: "rung_3_confirm_abba",
                claimId: "exp_020",
                lever: "L-C_repo_code_harness",
                summary: "Batch SQL preloader"
              }
            })
          },
          {
            id: "act_promo",
            kind: "command",
            command: "openagents.rsi.promote_or_rollback",
            path: "acme/checkout-service",
            exit: 0,
            output: JSON.stringify({
              schema: "openagents.rsi.promotion-receipt.v1",
              promotionId: "promo_418",
              loopId: "rsi_app_checkout",
              claimId: "exp_014",
              lever: "L-C_repo_code_harness",
              admitted: true,
              reason: "promoted",
              championFormatted: "89 ms",
              deltaFormatted: "−37.3%",
              spentUsdMicros: 14_200_000,
              promotedArtifactRef: "https://github.com/acme/checkout-service/pull/418",
              lessonsCount: 11
            })
          }
        ],
        errorText: "",
        startedAtMs: 1_765_200_000_000,
        durationMs: 2400,
        streaming: false,
        fadeActive: false
      }
    ])

    const derived = deriveConversationRsiLoopSnapshot({ messages: rsiModel.messages })
    expect(derived).not.toBeNull()
    expect(derived?.status).toBe("active")
    expect(derived?.championFormatted).toBe("89 ms")

    const rsiHtml = await renderAppSidebarHtml(rsiModel)
    expect(rsiHtml).toContain("data-testid=\"rsi-chat-info-section\"")
    expect(rsiHtml).toContain("142 ms → 89 ms")
    expect(rsiHtml).toContain("Rung 3 Blind Judge")
    expect(rsiHtml).toContain("$14.20 / $40.00")
    expect(rsiHtml).toContain("PR #418")
    expect(rsiHtml).toContain("11 notes")
    expect(rsiHtml).not.toMatch(FORBIDDEN_CRYPTO_RE)
  })
})
