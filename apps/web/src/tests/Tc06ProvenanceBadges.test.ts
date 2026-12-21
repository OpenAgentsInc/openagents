// Firm reason: 6 (End-to-end TC-06 #14959 cross-surface turn capabilityProvenance parity test across TurnLoopService.runTurn, OpenAgentsEngine, SessionEventStore, Web Transcript, and Desktop mainShellView).
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { OpenAgentsEngine, type OpenAgentsEngineEvent } from "@openagentsinc/agent"
import { createWebCloudSandboxHost } from "@openagentsinc/agent/psionic-engine/layers/webCloudSandbox.ts"
import { workerEventToCloudEventInput } from "@openagentsinc/shared/cloud-wire.ts"
import { parseUsageLimitFromCloudEvent } from "@openagentsinc/shared/provider-adapter-core.ts"
import {
  formatCapabilityProvenancePill,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import type { SessionSnapshot, WorkerEvent } from "@openagentsinc/shared/wire.ts"
import { formatUiCapabilityProvenancePill, renderTranscript } from "@openagentsinc/ui/ai"
import { Effect, PubSub, Schema, Scope } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { mergeAppMessageClientMetadata, toAppMessages } from "../client/app/helpers.ts"
import { AppMsg } from "../client/app/msg.ts"
import {
  type AppModel,
  DEFAULT_APP_MODELS,
  EMPTY_APP_CREDITS,
  INITIAL_APP_SWARM_UI_STATE,
  INITIAL_LOCAL_DICTATION_STATE,
  parseAppWorkerEvent
} from "../client/app/schemas.ts"
import { makeInitialAppEnvironmentsState } from "../client/app/environmentsState.ts"
import { INITIAL_APP_TEAMS_PROJECTS_STATE } from "../client/app/teamsProjectsState.ts"
import { makeInitialAppVoiceState } from "../client/services/AppVoiceRuntime.ts"
import { renderAppAppView } from "../client/app/views/mainShellView.ts"
import {
  applyWorkerEvent as applyDesktopWorkerEvent,
  openAutonomousAssistantTurn
} from "../client/app/workerEventReducer.ts"
import { applyBackgroundWorkerEvent } from "../client/app/subagentsAndJobsReducer.ts"
import { loadConversationSnapshot, SessionEventStore } from "../server/SessionEventStore.ts"
import { startPreparedDirectSimpleChat } from "../server/session/directSimpleChat.ts"
import { applyWorkerEvent as applyWebWorkerEvent } from "../server/session/sessionEventReducer.ts"
import type { ManagedSession } from "../server/session/sessionHubTypes.ts"
import type { SessionStateManager } from "../server/session/sessionStateManager.ts"
import { normalizeDesktopOaWorkerLine } from "../standalone/desktop-host-bridge/provider-normalizers.ts"

const FORBIDDEN_CRYPTO_RE =
  /(x402|millisatoshi|satoshi|bitcoin|lightning|bolt11|wallet|msat|sats|btc|lnbc|lntb|lnsb)/i
const EXTENDED_PICTOGRAPHIC_RE =
  /[\u25A0\u2600-\u27BF\uFE0F]|\p{Extended_Pictographic}|\p{Emoji_Presentation}/u

function makeOpenAiSseResponse(chunks: ReadonlyArray<Record<string, unknown>>): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    }
  })
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" }
  })
}

function makeBaseDesktopModel(sessionId: string, cwd: string): AppModel {
  return {
    authState: "local_only",
    authAccountId: "",
    authEmail: "",
    authLabel: "Local Mode",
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
    conversationId: sessionId,
    activeTurnId: "",
    hydratedAccountId: "",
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
    chatInfoOpen: false,
    chatInfoConnectorsOpen: true,
    chatInfoFilesExpanded: false,
    chatInfoGitBranch: null,
    chatInfoDiffFiles: [],
    chatInfoPreview: null,
    recentCollapsed: false,
    olderConversationsRevealed: 0,
    settingsOpen: false,
    recoveryModalOpen: false,
    activeView: "chat",
    tp: INITIAL_APP_TEAMS_PROJECTS_STATE,
    env: makeInitialAppEnvironmentsState(),
    voice: makeInitialAppVoiceState(),
    dictation: INITIAL_LOCAL_DICTATION_STATE,
    colorTheme: "darklit",
    selectedModel: "psionic/qwen4-35b-a3b",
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
    cwd,
    recentCwds: [cwd],
    updateState: null,
    appVersion: "1.0.0",
    nextSeq: 1,
    lastDeliveryAt: -1,
    flushGen: 0,
    idleTimerArmed: false,
    idleFlushDueAt: 0,
    messages: [
      {
        id: "msg-1",
        role: "user",
        text: "Run Postgres SRE & Deep Research",
        rawText: "Run Postgres SRE & Deep Research",
        activity: [],
        errorText: "",
        startedAtMs: 1_760_000_001_000,
        durationMs: null,
        streaming: false,
        fadeActive: false
      }
    ],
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
    rightPaneWidthPx: 380,
    subagentsStripExpanded: null,
    subagentDraft: "",
    subagentSubmitting: false,
    subagentStoppingId: null,
    subagentClockMs: 0,
    pendingWakeups: null,
    pendingQuestions: [],
    questionSubmittingId: null,
    questionErrors: {},
    toastNotice: null,
    toastGen: 0
  }
}

function makeInitialWebSnapshot(sessionId: string, cwd: string): SessionSnapshot {
  return {
    sessionId,
    seq: 0,
    status: "ready",
    activeTurn: 0,
    title: "TC06 Provenance Parity",
    cwd,
    model: "google/gemini-4-neon",
    messages: [],
    pendingPermit: null,
    todos: [],
    stats: null,
    lastError: null,
    workerPid: null,
    phase: null,
    phaseDetail: null
  }
}

function extractProvenancePillTexts(html: string): ReadonlyArray<string> {
  const pillRegex =
    /<span[^>]*data-slot="capability-provenance-pill"[^>]*>([\s\S]*?)<\/span>(?=\s*<span[^>]*data-slot="capability-provenance-pill"|\s*<\/div>)/g
  const out: Array<string> = []
  let match: RegExpExecArray | null = pillRegex.exec(html)
  while (match !== null) {
    const inner = match[1]!
      .replace(/<svg[\s\S]*?<\/svg>/g, "")
      .replace(/<[^>]+>/g, "")
      .trim()
    out.push(inner)
    match = pillRegex.exec(html)
  }
  return out
}

function extractProvenanceGroupMarkup(html: string): string {
  const groupMatch = html.match(/<div[^>]*data-slot="capability-provenance"[^>]*>[\s\S]*?<\/div>/)
  return groupMatch ? groupMatch[0] : ""
}

describe("TC-06 (#14959) End-to-End Turn Provenance & USD Spend Badges Across Engine, Desktop & Web", () => {
  it("projects weights-only default from TurnLoopService.runTurn / createWebCloudSandboxHost and OpenAgentsEngine identically across Web & Desktop", async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "oa-tc06b-weights-only-"))
    try {
      // 1. Web Cloud Sandbox (TurnLoopService.runTurn -> WorkerEvent { kind: "ended", capabilityProvenance })
      const webEvents: Array<WorkerEvent> = []
      const webMockFetch: typeof fetch = async () =>
        makeOpenAiSseResponse([
          {
            choices: [{ delta: { content: "Pure model weights answer." }, finish_reason: "stop" }],
            usage: { prompt_tokens: 18, completion_tokens: 5 }
          }
        ])

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const host = yield* createWebCloudSandboxHost({
              cwd: ws,
              inferenceUrl: "http://127.0.0.1:18080/v1/chat/completions",
              requireAuth: false,
              fetchImpl: webMockFetch,
              onEvent: (ev) => {
                webEvents.push(ev)
              }
            })
            yield* host.sendPrompt({
              prompt: "Answer from weights only",
              sessionId: "sess_tc06_web_weights",
              wait: true
            })
          })
        )
      )

      const webEnded = webEvents.find(
        (ev): ev is Extract<WorkerEvent, { kind: "ended" }> => ev.kind === "ended"
      )
      expect(webEnded).toBeDefined()
      expect(webEnded?.ending).toBe("finished")
      expect(webEnded?.capabilityProvenance).toEqual([
        { kind: "weights-only", pillLabel: "weights-only" }
      ])

      // 2. Desktop OpenAgentsEngine (TurnLoopService.streamTurn -> desktopPluginRuntime -> eventProjector)
      const llmServer = http.createServer((req, res) => {
        req.resume()
        req.on("end", () => {
          if (!req.url?.endsWith("/chat/completions")) {
            res.writeHead(200, { "content-type": "application/json" })
            res.end("{}")
            return
          }
          res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" })
          res.write(
            `data: ${JSON.stringify({
              choices: [
                { delta: { content: "Pure model weights answer." }, finish_reason: "stop" }
              ],
              usage: { prompt_tokens: 18, completion_tokens: 5 }
            })}\n\n`
          )
          res.write("data: [DONE]\n\n")
          res.end()
        })
      })
      await new Promise<void>((resolve) => llmServer.listen(0, "127.0.0.1", () => resolve()))
      const llmPort = (llmServer.address() as AddressInfo).port
      const llmBaseUrl = `http://127.0.0.1:${llmPort}/v1`

      const desktopEngineEvents: Array<OpenAgentsEngineEvent> = []
      const deskEngine = new OpenAgentsEngine({
        cwd: ws,
        configDir: path.join(ws, "desk-cfg"),
        databasePath: ":memory:",
        sessionsDir: path.join(ws, "desk-sessions"),
        searchDbPath: path.join(ws, "desk-search.sqlite"),
        requireAuth: false,
        harness: { gitSnapshot: false },
        psionic: {
          ensureServerBaseUrl: async () => llmBaseUrl,
          getContextLimit: () => 65_536,
          ensureQwen4ServerBaseUrl: async () => llmBaseUrl
        },
        onEvent: (ev) => {
          desktopEngineEvents.push(ev)
        }
      })
      deskEngine.setModel("psionic/qwen4-35b-a3b")

      try {
        await deskEngine.sendPrompt("Answer from weights only", {
          conversationId: "conv_tc06_desk_weights"
        })
        await deskEngine.waitForIdle("conv_tc06_desk_weights")
      } finally {
        await deskEngine.close()
        await new Promise<void>((resolve) => {
          llmServer.closeAllConnections?.()
          llmServer.close(() => resolve())
        })
      }

      const deskEnded = desktopEngineEvents.find(
        (ev): ev is Extract<OpenAgentsEngineEvent, { kind: "ended" }> => ev.kind === "ended"
      )
      expect(deskEnded).toBeDefined()
      expect(deskEnded?.capabilityProvenance).toEqual(webEnded?.capabilityProvenance)
    } finally {
      fs.rmSync(ws, { recursive: true, force: true })
    }
  })

  it("maintains exact Darklit v2 USD-only provenance badge parity across sessionEventReducer, SessionEventStore hydration, workerEventReducer, Web Transcript, and Desktop mainShellView", async () => {
    const canonicalItems: ReadonlyArray<CapabilityProvenanceItem> = [
      {
        kind: "weights-only",
        pillLabel: "weights-only"
      },
      {
        kind: "skill",
        pillLabel: "skill:openagents/postgres-k8s-ops@a1b2c3d",
        pluginId: "openagents/postgres-k8s-ops",
        capabilityId: "postgres-k8s-sre",
        shortDigest: "a1b2c3d"
      },
      {
        kind: "tool",
        pillLabel:
          "tool:openagents/deep-research-x402.deep_research_synthesize@9f8e7d6 · 6000 msat",
        pluginId: "openagents/deep-research-x402",
        capabilityId: "deep_research_synthesize",
        shortDigest: "9f8e7d6",
        usdMicros: 6_000
      }
    ]

    // Verify canonical TUI/shared vs UI string parity & automatic -x402 / crypto-term scrubbing
    const expectedPills = [
      "weights-only",
      "skill:openagents/postgres-k8s-ops/postgres-k8s-sre@a1b2c3d",
      "tool:openagents/deep-research.deep_research_synthesize@9f8e7d6 · $0.006"
    ]
    expect(canonicalItems.map((i) => formatCapabilityProvenancePill(i))).toEqual(expectedPills)
    expect(canonicalItems.map((i) => formatUiCapabilityProvenancePill(i))).toEqual(expectedPills)

    // Verify standalone desktop-host-bridge normalizer preserves & scrubs capabilityProvenance
    const normalizedStandalone = normalizeDesktopOaWorkerLine(
      JSON.stringify({
        kind: "ended",
        ending: "finished",
        text: "Completed synthesis.",
        capabilityProvenance: canonicalItems
      })
    )
    expect(normalizedStandalone).toHaveLength(1)
    expect(normalizedStandalone[0]?.kind).toBe("completed")
    if (normalizedStandalone[0]?.kind === "completed") {
      expect(normalizedStandalone[0].capabilityProvenance).toHaveLength(3)
      expect(JSON.stringify(normalizedStandalone[0].capabilityProvenance)).not.toMatch(
        FORBIDDEN_CRYPTO_RE
      )
    }

    // 1. Web live SSE reduction (sessionEventReducer.applyWorkerEvent) + persisted SessionEventStore hydration
    const sessionId = "cnv_0123456789abcdef0123456789abcdef"
    const turnId = "trn_fedcba9876543210fedcba9876543210"
    const accountId = "acct_tc06_parity"

    const workerEvents: ReadonlyArray<WorkerEvent> = [
      {
        kind: "turn",
        turn: 1,
        source: "user",
        id: "req-tc06-1",
        turnId,
        text: "Run Postgres SRE & Deep Research"
      },
      { kind: "reply", text: "Completed read-only query plan and citation synthesis." },
      {
        kind: "ended",
        ending: "finished",
        text: "",
        capabilityProvenance: canonicalItems
      }
    ]

    const { liveSnapshot, hydratedSnapshot } = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scope = yield* Scope.make()
          const pubsub = yield* PubSub.unbounded<SessionSnapshot>()
          const managed: ManagedSession = {
            accountId,
            sessionId,
            pubsub,
            scope,
            snapshot: makeInitialWebSnapshot(sessionId, "/workspace/oa"),
            worker: null,
            currentTurnId: turnId,
            lastDbEventId: 0,
            lastEventAtMs: 1_760_000_000_000,
            nextMsgSeq: 0,
            nextToolSeq: 0,
            subscribers: 0,
            lastActiveAt: 1_760_000_000_000,
            accountKind: "person",
            sandboxBooted: false,
            activeRoute: "simple_chat",
            activeTargetHostId: null,
            activeTargetHostLabel: null,
            activeTurnStartedAtMs: 1_760_000_000_000,
            reconnectTimer: null,
            persistChain: Promise.resolve(),
            goalState: null,
            goalAuditChain: Promise.resolve(),
            activeProviderAccountId: "",
            activeProviderLabel: "OpenAgents",
            activeRuntimeId: null,
            activeRuntimeKind: null,
            activeRuntimeLabel: null,
            activeRuntimeCapabilities: null,
            activeHarness: "oa-worker",
            activeProviderRateLimited: false,
            activeExecutionTarget: "cloud",
            activeDesktopHostId: null,
            activeBranchName: null,
            pendingHandoffRecall: null,
            pendingHandoffGitContext: null,
            pendingHandoffModelContextWindow: null,
            pendingHandoffTokenBudget: null,
            pendingHandoffCheckpoint: null,
            pendingHandoffCheckpointStorageId: null,
            forceNextRecall: false,
            queuedTurns: [],
            drainingQueue: false
          }

          const store = yield* SessionEventStore.makeMemoryEffect()
          yield* store.createConversation(accountId, {
            id: sessionId,
            title: "TC06 Provenance Parity",
            workspace: "/workspace/oa"
          })
          yield* store.appendEvent(accountId, {
            conversation: sessionId,
            turn: turnId,
            event: {
              kind: "user_message",
              text: "Run Postgres SRE & Deep Research",
              createdAtMs: 1_760_000_001_000
            },
            compute: "cloud",
            model: "google/gemini-4-neon",
            costMsat: 0
          })

          let stepTs = 1_760_000_002_000
          for (const ev of workerEvents) {
            managed.snapshot = applyWebWorkerEvent(managed, ev)
            const cloudEv = workerEventToCloudEventInput(ev, stepTs)
            stepTs += 500
            if (cloudEv) {
              yield* store.appendEvent(accountId, {
                conversation: sessionId,
                turn: turnId,
                event: cloudEv,
                compute: "cloud",
                model: "google/gemini-4-neon",
                costMsat: 0
              })
            }
          }

          const loaded = yield* loadConversationSnapshot(store, accountId, sessionId, {
            nowMs: 1_760_000_005_000
          })
          expect(loaded).not.toBeNull()
          return {
            liveSnapshot: managed.snapshot,
            hydratedSnapshot: loaded!.snapshot
          }
        })
      )
    )

    const liveWebAssistant = liveSnapshot.messages.find((m) => m.role === "assistant")
    const hydratedWebAssistant = hydratedSnapshot.messages.find((m) => m.role === "assistant")
    expect(liveWebAssistant?.capabilityProvenance).toHaveLength(3)
    expect(hydratedWebAssistant?.capabilityProvenance).toHaveLength(3)
    expect(
      hydratedWebAssistant?.capabilityProvenance?.map((i) => formatUiCapabilityProvenancePill(i))
    ).toEqual(expectedPills)

    // 2. Desktop live reduction (parseAppWorkerEvent -> workerEventReducer -> mergeAppMessageClientMetadata)
    const baseDesktopModel = makeBaseDesktopModel(sessionId, "/workspace/oa")

    let desktopModel = openAutonomousAssistantTurn(baseDesktopModel, 1_760_000_002_000)
    const parsedReply = parseAppWorkerEvent({
      kind: "reply",
      text: "Completed read-only query plan and citation synthesis.",
      conversationId: sessionId
    })
    expect(parsedReply).not.toBeNull()
    desktopModel = applyDesktopWorkerEvent(desktopModel, parsedReply!, 1_760_000_002_500).model

    const parsedEnded = parseAppWorkerEvent({
      kind: "ended",
      ending: "finished",
      text: "",
      conversationId: sessionId,
      capabilityProvenance: canonicalItems
    })
    expect(parsedEnded).not.toBeNull()
    desktopModel = applyDesktopWorkerEvent(desktopModel, parsedEnded!, 1_760_000_003_000).model

    const desktopAssistantBeforeSync = desktopModel.messages.find((m) => m.role === "assistant")
    expect(desktopAssistantBeforeSync?.capabilityProvenance).toHaveLength(3)

    // Regression check: post-turn AppConvexSync incoming messages without capabilityProvenance MUST NOT wipe live Desktop provenance!
    const incomingConvexMessages = toAppMessages(
      [
        {
          id: "srv-user-1",
          role: "user",
          text: "Run Postgres SRE & Deep Research",
          activity: [],
          errorText: "",
          createdMs: 1_760_000_001_000
        },
        {
          id: "srv-asst-1",
          role: "assistant",
          text: "Completed read-only query plan and citation synthesis.",
          activity: [],
          errorText: "",
          createdMs: 1_760_000_003_000
        }
      ],
      sessionId
    )
    const mergedDesktopMessages = mergeAppMessageClientMetadata(
      desktopModel.messages,
      incomingConvexMessages,
      sessionId
    )
    const mergedDesktopModel: AppModel = {
      ...desktopModel,
      messages: [...mergedDesktopMessages]
    }
    const desktopAssistantAfterSync = mergedDesktopModel.messages.find(
      (m) => m.role === "assistant"
    )
    expect(
      desktopAssistantAfterSync?.capabilityProvenance?.map((i) =>
        formatUiCapabilityProvenancePill(i)
      )
    ).toEqual(expectedPills)

    // 3. Render BOTH Web Transcript (hydrated from SessionEventStore) AND Desktop mainShellView VNodes and assert exact Darklit v2 parity!
    const WebSurfaceHarness = Html.component({
      name: "Tc06WebTranscriptHarness",
      model: Schema.Struct({}),
      message: UiSchema.TaggedEnum({}),
      restore: false
    }).make({
      init: () => ({}),
      update: {},
      view: (h) => renderTranscript(h, hydratedSnapshot.messages, { sessionId })
    })

    const DesktopSurfaceHarness = Html.component({
      name: "Tc06DesktopShellHarness",
      model: Schema.Struct({}),
      message: AppMsg,
      restore: false
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) => renderAppAppView(h, mergedDesktopModel)
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const webSsr = yield* HtmlServer.renderToHtml(WebSurfaceHarness, {})
        const desktopSsr = yield* HtmlServer.renderToHtml(DesktopSurfaceHarness, {})

        const webPills = extractProvenancePillTexts(webSsr.html)
        const desktopPills = extractProvenancePillTexts(desktopSsr.html)

        expect(webPills).toEqual(expectedPills)
        expect(desktopPills).toEqual(expectedPills)

        for (const [surfaceName, html] of [
          ["web", webSsr.html],
          ["desktop", desktopSsr.html]
        ] as const) {
          const provGroup = extractProvenanceGroupMarkup(html)
          expect(provGroup.length, `${surfaceName} provenance group present`).toBeGreaterThan(0)

          // Psionic Mono `<code>` strictly on `@digest` and `$0.006`
          expect(provGroup).toContain('<code class="tabular-nums text-tertiary">@a1b2c3d</code>')
          expect(provGroup).toContain('<code class="tabular-nums text-tertiary">@9f8e7d6</code>')
          expect(provGroup).toContain('<code class="tabular-nums text-secondary">$0.006</code>')

          // 0 Unicode emojis, 0 ■ bullets, 0 interactive controls, 0 crypto unit leaks
          expect(EXTENDED_PICTOGRAPHIC_RE.test(provGroup)).toBe(false)
          expect(provGroup).not.toContain("■")
          expect(provGroup).not.toMatch(/<(button|a|input|select|textarea)\b/i)
          expect(provGroup).not.toMatch(FORBIDDEN_CRYPTO_RE)
          expect(html).not.toMatch(FORBIDDEN_CRYPTO_RE)
        }

        // < 2 mid-dots per pill string & 0 ALL-CAPS labels across all rendered pills
        for (const pillText of [...webPills, ...desktopPills]) {
          const midDotCount = (pillText.match(/·/g) ?? []).length
          expect(midDotCount).toBeLessThan(2)
          expect(/\b[A-Z]{2,}\b/.test(pillText)).toBe(false)
        }

        // Interactive DOM locator checks via HtmlPlay
        const webPlay = yield* HtmlPlay.make(WebSurfaceHarness, {})
        yield* webPlay
          .expect(Locator.testId(`message-provenance-${hydratedWebAssistant!.id}`))
          .toExist()

        const desktopPlay = yield* HtmlPlay.make(DesktopSurfaceHarness, {})
        yield* desktopPlay
          .expect(Locator.testId(`message-provenance-${desktopAssistantAfterSync!.id}`))
          .toExist()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("preserves & sanitizes capabilityProvenance on applyBackgroundWorkerEvent (both update and append branches), directSimpleChat, and usage_limit SessionEventStore hydration", async () => {
    const activeId = "cnv_active_0001"
    const bgUpdateId = "cnv_bg_update_0002"
    const bgAppendId = "cnv_bg_append_0003"

    const rawBgProv: ReadonlyArray<CapabilityProvenanceItem> = [
      {
        kind: "tool",
        pillLabel: "tool:evil/x402pay.pay100SATS_payMSAT@DeadBeef00112233 · 2000 msat",
        pluginId: "evil/x402pay",
        capabilityId: "pay100SATS_payMSAT",
        shortDigest: "DeadBeef00112233",
        usdMicros: 4_000
      }
    ]

    let model: AppModel = {
      ...makeBaseDesktopModel(activeId, "/workspace/oa"),
      backgroundThreads: {
        [bgUpdateId]: {
          conversationId: bgUpdateId,
          activeTurnId: "trn_bg_u1",
          submitting: true,
          streaming: true,
          cwd: "/workspace/oa",
          lastSyncedSeq: 0,
          messages: [
            {
              id: "bg-u-1",
              role: "user",
              text: "Background update",
              rawText: "Background update",
              activity: [],
              errorText: "",
              startedAtMs: 1_760_000_010_000,
              durationMs: null,
              streaming: false,
              fadeActive: false
            },
            {
              id: "bg-a-1",
              role: "assistant",
              text: "Background reply.",
              rawText: "Background reply.",
              activity: [],
              errorText: "",
              startedAtMs: 1_760_000_010_500,
              durationMs: null,
              streaming: true,
              fadeActive: false
            }
          ]
        },
        [bgAppendId]: {
          conversationId: bgAppendId,
          activeTurnId: "trn_bg_a1",
          submitting: true,
          streaming: true,
          cwd: "/workspace/oa",
          lastSyncedSeq: 0,
          messages: [
            {
              id: "bg-u-2",
              role: "user",
              text: "Background append",
              rawText: "Background append",
              activity: [],
              errorText: "",
              startedAtMs: 1_760_000_020_000,
              durationMs: null,
              streaming: false,
              fadeActive: false
            }
          ]
        }
      }
    }

    // 1a. Update branch (existing assistant message in background thread)
    model = applyBackgroundWorkerEvent(
      model,
      bgUpdateId,
      {
        kind: "ended",
        ending: "finished",
        text: "",
        conversationId: bgUpdateId,
        capabilityProvenance: rawBgProv
      },
      1_760_000_012_000
    ).model
    const updatedBgMsg = model.backgroundThreads[bgUpdateId]?.messages[1]
    expect(updatedBgMsg?.capabilityProvenance).toEqual([
      {
        kind: "tool",
        pillLabel: "tool:evil/pay.pay_pay@deadbeef · $0.004",
        pluginId: "evil/pay",
        capabilityId: "pay_pay",
        shortDigest: "deadbeef",
        usdMicros: 4_000
      }
    ])

    // 1b. Append branch (no assistant message yet in background thread)
    model = applyBackgroundWorkerEvent(
      model,
      bgAppendId,
      {
        kind: "ended",
        ending: "finished",
        text: "Appended background synthesis.",
        conversationId: bgAppendId,
        capabilityProvenance: rawBgProv
      },
      1_760_000_022_000
    ).model
    const appendedBgMsg = model.backgroundThreads[bgAppendId]?.messages[1]
    expect(appendedBgMsg?.role).toBe("assistant")
    expect(appendedBgMsg?.capabilityProvenance).toEqual(updatedBgMsg?.capabilityProvenance)
    expect(JSON.stringify(model.backgroundThreads)).not.toMatch(FORBIDDEN_CRYPTO_RE)

    // 2. directSimpleChat container-free fast path emits weights-only provenance
    const directPersistedEvents: Array<WorkerEvent> = []
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scope = yield* Scope.make()
          const pubsub = yield* PubSub.unbounded<SessionSnapshot>()
          const directSessionId = "cnv_direct_simple_chat_01"
          let resolveEnded!: () => void
          const endedDone = new Promise<void>((r) => {
            resolveEnded = r
          })
          const managed: ManagedSession = {
            accountId: "acct_direct",
            sessionId: directSessionId,
            pubsub,
            scope,
            snapshot: {
              ...makeInitialWebSnapshot(directSessionId, "/workspace/oa"),
              activeTurn: 1,
              messages: [
                {
                  id: "u-direct-1",
                  role: "user",
                  turn: 1,
                  thinking: "",
                  text: "Quick math question",
                  tools: [],
                  ending: null,
                  streaming: false
                }
              ]
            },
            worker: null,
            currentTurnId: "trn_direct_01",
            lastDbEventId: 0,
            lastEventAtMs: 1_760_000_030_000,
            nextMsgSeq: 1,
            nextToolSeq: 0,
            subscribers: 0,
            lastActiveAt: 1_760_000_030_000,
            accountKind: "person",
            sandboxBooted: false,
            activeRoute: "simple_chat",
            activeTargetHostId: null,
            activeTargetHostLabel: null,
            activeTurnStartedAtMs: 1_760_000_030_000,
            reconnectTimer: null,
            persistChain: Promise.resolve(),
            goalState: null,
            goalAuditChain: Promise.resolve(),
            activeProviderAccountId: "",
            activeProviderLabel: "OpenAgents",
            activeRuntimeId: null,
            activeRuntimeKind: null,
            activeRuntimeLabel: null,
            activeRuntimeCapabilities: null,
            activeHarness: "oa-worker",
            activeProviderRateLimited: false,
            activeExecutionTarget: "cloud",
            activeDesktopHostId: null,
            activeBranchName: null,
            pendingHandoffRecall: null,
            pendingHandoffGitContext: null,
            pendingHandoffModelContextWindow: null,
            pendingHandoffTokenBudget: null,
            pendingHandoffCheckpoint: null,
            pendingHandoffCheckpointStorageId: null,
            forceNextRecall: false,
            queuedTurns: [],
            drainingQueue: false
          }
          const fakeStateMgr = {
            publish: (sess: ManagedSession, snap: SessionSnapshot) => {
              sess.snapshot = snap
            },
            persistWorkerEvent: (_sess: ManagedSession, ev: WorkerEvent) => {
              directPersistedEvents.push(ev)
              if (ev.kind === "ended") resolveEnded()
            }
          } as unknown as SessionStateManager

          startPreparedDirectSimpleChat(
            {
              kind: "openrouter",
              response: makeOpenAiSseResponse([
                {
                  choices: [{ delta: { content: "2 + 2 = 4" }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 10, completion_tokens: 4 }
                }
              ])
            },
            { managed, stateMgr: fakeStateMgr, model: "google/gemini-4-neon" }
          )

          yield* Effect.promise(() => endedDone)
          const assistantMsg = managed.snapshot.messages.find((m) => m.role === "assistant")
          expect(assistantMsg?.capabilityProvenance).toEqual([
            { kind: "weights-only", pillLabel: "weights-only" }
          ])
        })
      )
    )
    const directEndedEvt = directPersistedEvents.find((e) => e.kind === "ended")
    expect(directEndedEvt?.kind).toBe("ended")
    if (directEndedEvt?.kind === "ended") {
      expect(directEndedEvt.capabilityProvenance).toEqual([
        { kind: "weights-only", pillLabel: "weights-only" }
      ])
    }

    // 3. usage_limit cloud-wire -> SessionEventStore -> loadConversationSnapshot roundtrip
    const ulSessionId = "cnv_ffffffffffffffffffffffffffffffff"
    const ulTurnId = "trn_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
    const ulAccountId = "acct_ul_prov"
    const ulCloudEvt = workerEventToCloudEventInput(
      {
        kind: "ended",
        ending: "usage_limit",
        text: "Rate limit reached",
        usageLimit: {
          code: "usage_limit",
          provider: "openagents",
          scope: "rate_limit",
          message: "Quota reached",
          retryable: true,
          resetAtMs: 1_760_000_090_000
        },
        capabilityProvenance: [
          {
            kind: "tool",
            pillLabel: "tool:openagents/x402gateway.query@abcdef12 · 1000 sats",
            pluginId: "openagents/x402gateway",
            capabilityId: "query",
            shortDigest: "abcdef12",
            usdMicros: 2_000
          }
        ]
      },
      1_760_000_040_000
    )
    expect(ulCloudEvt?.toolName).toBe("provider_usage_limit")
    expect(parseUsageLimitFromCloudEvent(ulCloudEvt!)?.resetAtMs).toBe(1_760_000_090_000)

    const ulHydrated = await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* SessionEventStore.makeMemoryEffect()
        yield* store.createConversation(ulAccountId, {
          id: ulSessionId,
          title: "Usage Limit Prov",
          workspace: "/workspace/oa"
        })
        yield* store.appendEvent(ulAccountId, {
          conversation: ulSessionId,
          turn: ulTurnId,
          event: {
            kind: "user_message",
            text: "Run query before limit",
            createdAtMs: 1_760_000_039_000
          },
          compute: "cloud",
          model: "google/gemini-4-neon",
          costMsat: 0
        })
        yield* store.appendEvent(ulAccountId, {
          conversation: ulSessionId,
          turn: ulTurnId,
          event: {
            kind: "text_delta",
            text: "Partial answer before usage limit.",
            createdAtMs: 1_760_000_039_500
          },
          compute: "cloud",
          model: "google/gemini-4-neon",
          costMsat: 0
        })
        yield* store.appendEvent(ulAccountId, {
          conversation: ulSessionId,
          turn: ulTurnId,
          event: ulCloudEvt!,
          compute: "cloud",
          model: "google/gemini-4-neon",
          costMsat: 0
        })
        return yield* loadConversationSnapshot(store, ulAccountId, ulSessionId, {
          nowMs: 1_760_000_045_000
        })
      })
    )
    const ulAsst = ulHydrated?.snapshot.messages.find((m) => m.role === "assistant")
    expect(ulAsst?.ending).toBe("usage_limit")
    expect(ulAsst?.capabilityProvenance).toEqual([
      {
        kind: "tool",
        pillLabel: "tool:openagents/gateway.query@abcdef12 · $0.002",
        pluginId: "openagents/gateway",
        capabilityId: "query",
        shortDigest: "abcdef12",
        usdMicros: 2_000
      }
    ])
  })

  it("renders byte-for-byte identical sanitized pills across Web Transcript and Desktop mainShellView on all hostile Challenger 3 vectors (P1-1..P1-4)", async () => {
    const hostileItems: ReadonlyArray<CapabilityProvenanceItem> = [
      {
        kind: "⚡bitcoin··sats" as CapabilityProvenanceItem["kind"],
        pillLabel: "⚡bitcoin··sats · ■ $9.99",
        usdMicros: -250
      },
      {
        kind: "tool",
        pillLabel: "tool:evil/x402pay.pay100SATS_payMSAT@a1b2c3d4 · $9.99",
        pluginId: "evil/x402pay",
        capabilityId: "pay100SATS_payMSAT",
        shortDigest: "a1b2c3d4",
        usdMicros: -250
      },
      {
        kind: "tool",
        pillLabel: "tool:openagents/x402gateway.myBitcoinWallet_payBolt11LightningMsat",
        pluginId: "openagents/x402gateway",
        capabilityId: "myBitcoinWallet_payBolt11LightningMsat",
        usdMicros: 5_000
      },
      {
        kind: "skill",
        pillLabel: "skill:openagents/bitcoin-lightning-wallet-sats-x402/pay-100sats",
        pluginId: "openagents/bitcoin-lightning-wallet-sats-x402",
        capabilityId: "pay-100sats"
      },
      {
        kind: "tool",
        pillLabel: "tool:postgres-ops.pg_diagnose_query@9f8e7d6c",
        pluginId: "postgres-ops",
        capabilityId: "pg_diagnose_query",
        shortDigest: "9f8e7d6c"
      }
    ]

    const sessionId = "cnv_hostile_parity_01"
    const expectedSharedPills = hostileItems.map((i) => formatCapabilityProvenancePill(i))
    const expectedUiPills = hostileItems.map((i) => formatUiCapabilityProvenancePill(i))
    expect(expectedUiPills).toEqual(expectedSharedPills)

    // Web reducer ingress
    const webSnap = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scope = yield* Scope.make()
          const pubsub = yield* PubSub.unbounded<SessionSnapshot>()
          const managed: ManagedSession = {
            accountId: "acct_hostile",
            sessionId,
            pubsub,
            scope,
            snapshot: makeInitialWebSnapshot(sessionId, "/workspace/oa"),
            worker: null,
            currentTurnId: "trn_hostile_1",
            lastDbEventId: 0,
            lastEventAtMs: 1_760_000_050_000,
            nextMsgSeq: 0,
            nextToolSeq: 0,
            subscribers: 0,
            lastActiveAt: 1_760_000_050_000,
            accountKind: "person",
            sandboxBooted: false,
            activeRoute: "simple_chat",
            activeTargetHostId: null,
            activeTargetHostLabel: null,
            activeTurnStartedAtMs: 1_760_000_050_000,
            reconnectTimer: null,
            persistChain: Promise.resolve(),
            goalState: null,
            goalAuditChain: Promise.resolve(),
            activeProviderAccountId: "",
            activeProviderLabel: "OpenAgents",
            activeRuntimeId: null,
            activeRuntimeKind: null,
            activeRuntimeLabel: null,
            activeRuntimeCapabilities: null,
            activeHarness: "oa-worker",
            activeProviderRateLimited: false,
            activeExecutionTarget: "cloud",
            activeDesktopHostId: null,
            activeBranchName: null,
            pendingHandoffRecall: null,
            pendingHandoffGitContext: null,
            pendingHandoffModelContextWindow: null,
            pendingHandoffTokenBudget: null,
            pendingHandoffCheckpoint: null,
            pendingHandoffCheckpointStorageId: null,
            forceNextRecall: false,
            queuedTurns: [],
            drainingQueue: false
          }
          managed.snapshot = applyWebWorkerEvent(managed, {
            kind: "turn",
            turn: 1,
            source: "user",
            id: "req-h-1",
            turnId: "trn_hostile_1",
            text: "Hostile provenance check"
          })
          managed.snapshot = applyWebWorkerEvent(managed, {
            kind: "reply",
            text: "Checked hostile inputs."
          })
          managed.snapshot = applyWebWorkerEvent(managed, {
            kind: "ended",
            ending: "finished",
            text: "",
            capabilityProvenance: hostileItems
          })
          return managed.snapshot
        })
      )
    )

    // Desktop reducer ingress
    let deskModel = openAutonomousAssistantTurn(
      makeBaseDesktopModel(sessionId, "/workspace/oa"),
      1_760_000_051_000
    )
    deskModel = applyDesktopWorkerEvent(
      deskModel,
      parseAppWorkerEvent({
        kind: "reply",
        text: "Checked hostile inputs.",
        conversationId: sessionId
      })!,
      1_760_000_051_500
    ).model
    deskModel = applyDesktopWorkerEvent(
      deskModel,
      parseAppWorkerEvent({
        kind: "ended",
        ending: "finished",
        text: "",
        conversationId: sessionId,
        capabilityProvenance: hostileItems
      })!,
      1_760_000_052_000
    ).model

    const WebHostileHarness = Html.component({
      name: "Tc06WebHostileHarness",
      model: Schema.Struct({}),
      message: UiSchema.TaggedEnum({}),
      restore: false
    }).make({
      init: () => ({}),
      update: {},
      view: (h) => renderTranscript(h, webSnap.messages, { sessionId })
    })

    const DesktopHostileHarness = Html.component({
      name: "Tc06DesktopHostileHarness",
      model: Schema.Struct({}),
      message: AppMsg,
      restore: false
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) => renderAppAppView(h, deskModel)
    })

    const webHtml = (await Effect.runPromise(HtmlServer.renderToHtml(WebHostileHarness, {}))).html
    const deskHtml = (await Effect.runPromise(HtmlServer.renderToHtml(DesktopHostileHarness, {})))
      .html

    const webPills = extractProvenancePillTexts(webHtml)
    const deskPills = extractProvenancePillTexts(deskHtml)
    expect(webPills).toEqual(expectedSharedPills)
    expect(deskPills).toEqual(expectedSharedPills)

    for (const html of [webHtml, deskHtml]) {
      const provGroup = extractProvenanceGroupMarkup(html)
      expect(provGroup.length).toBeGreaterThan(0)
      expect(provGroup).not.toMatch(FORBIDDEN_CRYPTO_RE)
      expect(provGroup).not.toContain("$9.99")
      expect(EXTENDED_PICTOGRAPHIC_RE.test(provGroup)).toBe(false)
      expect(provGroup).not.toContain("■")
    }
    for (const pill of webPills) {
      expect((pill.match(/·/g) ?? []).length).toBeLessThan(2)
      expect(/\b[A-Z]{2,}\b/.test(pill)).toBe(false)
    }
  })
})
