// @vitest-environment happy-dom
// Firm reason: 6 (HtmlPlay UI tests verifying PirateFace Swarm Distribution status badges, download source telemetry, battery pause, bandwidth/HF-first controls, attribution key IPC, and zero crypto leaks #14369).
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import type { AppLocalModelSnapshot } from "../client/app/schemas.ts"
import {
  ApplyAppUpdate,
  AppMsg,
  CheckAppUpdate,
  dispatchAppWorkerEvent,
  HydrateAppConvex,
  InterruptAppTurn,
  LoadAppConversation,
  OpenAgentsApp,
  PickAppCwd,
  ProcessAppImages,
  resetAppNativeBridgeForTests,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth
} from "../client/OpenAgentsApp.ts"

const makeSwarmUiTestLayer = () =>
  Layer.mergeAll(
    TestHost.layer(),
    StartAppMagicAuth.toLayer(() =>
      Effect.succeed(AppMsg.LoginMagicStartSettled({ result: { ok: true } }))
    ),
    VerifyAppMagicAuth.toLayer(() =>
      Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))
    ),
    StartAppOAuth.toLayer(() => Effect.succeed(AppMsg.LoginAuthSettled({ result: { ok: true } }))),
    HydrateAppConvex.toLayer(({ accountId }) =>
      Effect.succeed(
        AppMsg.ConvexHydrated({
          result: {
            accountId,
            conversationId: "",
            conversations: [],
            messages: []
          }
        })
      )
    ),
    LoadAppConversation.toLayer(({ accountId, conversationId, gen }) =>
      Effect.succeed(
        AppMsg.ConversationLoaded({
          result: {
            accountId,
            conversationId,
            gen,
            ok: true,
            messages: []
          }
        })
      )
    ),
    SetAppConversation.toLayer(() => Effect.void),
    SaveAppUserMessage.toLayer(() => Effect.void),
    SaveAppAssistantTurn.toLayer(() => Effect.void),
    SubmitAppPrompt.toLayer(() => Effect.succeed(AppMsg.SubmitAck({ accepted: true }))),
    InterruptAppTurn.toLayer(() => Effect.void),
    PickAppCwd.toLayer(() => Effect.void),
    ProcessAppImages.layer,
    SetAppCwd.toLayer(() => Effect.void),
    CheckAppUpdate.toLayer(() => Effect.void),
    ApplyAppUpdate.toLayer(() => Effect.void),
    ScheduleAppStreamFlush.layer,
    ScheduleAppFadeSettle.layer
  )

const makeInitialSwarmSnapshot = (): AppLocalModelSnapshot => ({
  activeVariantId: "inkling-2-mini",
  selectedVariantId: "inkling-2-mini",
  contextTokens: 0,
  effectiveContextTokens: 32_768,
  reasoningEffort: "medium" as const,
  prewarm: true,
  hardware: {
    probed: true,
    supported: true,
    verdict: "LM_HW_OK",
    reason: "Apple Silicon Metal ready (64 GB unified memory).",
    backend: "metal" as const,
    deviceName: "Apple M4 Max",
    unifiedMemory: true,
    systemRamGB: 64,
    gpuVramTotalGB: 0,
    appleFamily: 9,
    smMajor: 0,
    smMinor: 0,
    recommendedCtx: 32_768,
    recommendedVariantId: "inkling-2-mini",
    freeDiskBytes: 250_000_000_000,
    binaryAvailable: true,
    probeError: null
  },
  variants: [
    {
      id: "inkling-2-mini",
      name: "Inkling 2 Mini (IQ4_NL)",
      shortLabel: "IQ4_NL",
      quantization: "IQ4_NL",
      fileName: "Inkling-2-Mini-IQ4_NL.gguf",
      expectedBytes: 17_627_940_768,
      downloadedBytes: 8_813_970_384,
      totalBytes: 17_627_940_768,
      minRamGB: 32,
      minVramGB: 8,
      isCustom: false,
      baseVariantId: null,
      requiresHFToken: false,
      overlayKind: null,
      state: "downloading" as const,
      installed: false,
      supportedOnHardware: true,
      hardwareReason: "",
      verifyPct: 0,
      error: null,
      modelFamily: "inkling-2-mini" as const
    }
  ],
  download: {
    active: true,
    variantId: "inkling-2-mini",
    phase: "downloading" as const,
    downloadedBytes: 8_813_970_384,
    totalBytes: 17_627_940_768,
    pct: 50,
    bytesPerSec: 125_829_120,
    etaSeconds: 70,
    verifyPct: 0,
    source: "lan" as const,
    connectedPeers: 3,
    lanPeers: 2,
    seeders: 5,
    swarmBytes: 8_813_970_384,
    hfBytes: 0
  },
  verifyPct: 0,
  server: {
    state: "idle" as const,
    port: null,
    baseUrl: null,
    engine: null,
    ctx: null,
    modelId: null,
    modelFile: null,
    loraFile: "",
    dsparkActive: false,
    error: null
  },
  dspark: {
    enabled: true,
    installed: false,
    active: false,
    state: "not_installed" as const,
    fileName: "mtp.safetensors",
    expectedBytes: 635_801_416,
    downloadedBytes: 0,
    verifyPct: 0,
    sha256: "0".repeat(64),
    description: "Optional DSpark MTP speculative draft head.",
    error: null
  },
  swarmSeeding: {
    enabled: true,
    pausedOnBattery: false,
    activeTorrents: 2,
    connectedPeers: 4,
    uploadBytesPerSec: 4_500_000,
    uploadedBytesTotal: 128 * 1024 * 1024,
    maxUploadMbps: 10,
    hfFirst: false,
    piratefaceKeyConfigured: false,
    binaryAvailable: true
  },
  telemetry: null,
  logPath: "/tmp/psionic-inkling-serve.log",
  modelsRootDir: "/tmp/psionic-models",
  hfTokenConfigured: false
})

describe("PirateFace Swarm Distribution Local Models UI & IPC Controls (HtmlPlay #14369)", () => {
  it.effect(
    "renders live download source badges, seeding telemetry, battery pause, seed/HF-first switches, PirateFace key controls, and zero crypto strings",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevDesktopPost = win["__oaDesktopPostMessage"]

        let currentSnap = makeInitialSwarmSnapshot()
        const ideCalls: Array<{ method: string; params?: Record<string, unknown> }> = []
        const ideListeners = new Set<(event: unknown) => void>()
        const emitIdeEvent = (event: unknown) => {
          for (const fn of ideListeners) fn(event)
        }

        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string, params?: Record<string, unknown>) => {
            ideCalls.push({ method, ...(params ? { params } : {}) })
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                cwd: "/Users/alice/work/openagents",
                prefs: {
                  selectedModel: "google/gemini-4-neon",
                  interactiveApprovals: false
                },
                models: [
                  {
                    id: "google/gemini-4-neon",
                    name: "Gemini 4 Neon",
                    contextLimit: 1_000_000,
                    outputLimit: 65_536
                  },
                  {
                    id: "psionic/inkling-2-mini",
                    name: "Inkling 2 Mini (Local · $0.00)",
                    contextLimit: 32_768,
                    outputLimit: 8_192,
                    local: true,
                    ready: false
                  }
                ],
                localModel: currentSnap
              }
            }
            if (method === "localModelGetState") {
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelSetSwarmConfig") {
              const prevSwarm = currentSnap.swarmSeeding!
              const nextEnabled =
                typeof params?.["seedEnabled"] === "boolean"
                  ? params["seedEnabled"]
                  : prevSwarm.enabled
              const nextMaxMbps =
                typeof params?.["maxUploadMbps"] === "number"
                  ? params["maxUploadMbps"]
                  : prevSwarm.maxUploadMbps
              const nextHfFirst =
                typeof params?.["hfFirst"] === "boolean" ? params["hfFirst"] : prevSwarm.hfFirst
              currentSnap = {
                ...currentSnap,
                swarmSeeding: {
                  ...prevSwarm,
                  enabled: nextEnabled,
                  activeTorrents: nextEnabled ? prevSwarm.activeTorrents : 0,
                  uploadBytesPerSec: nextEnabled ? prevSwarm.uploadBytesPerSec : 0,
                  maxUploadMbps: nextMaxMbps,
                  hfFirst: nextHfFirst
                }
              }
              emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelSetPiratefaceKey") {
              currentSnap = {
                ...currentSnap,
                swarmSeeding: {
                  ...currentSnap.swarmSeeding!,
                  piratefaceKeyConfigured: true
                }
              }
              emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelClearPiratefaceKey") {
              currentSnap = {
                ...currentSnap,
                swarmSeeding: {
                  ...currentSnap.swarmSeeding!,
                  piratefaceKeyConfigured: false
                }
              }
              emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
              return { ok: true, snapshot: currentSnap }
            }
            return { ok: true, snapshot: currentSnap }
          },
          onIdeEvent: (listener: (event: unknown) => void) => {
            ideListeners.add(listener)
            return () => ideListeners.delete(listener)
          }
        }

        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          const rec = payload as Record<string, unknown>
          if (String(rec["method"] ?? "") === "getAuth") {
            dispatchAppWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_swarm",
              email: "alice@openagents.com",
              label: "Alice"
            })
          }
        }

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            yield* TestHost.settle
            yield* TestClock.adjust("20 millis")
            yield* TestHost.settle

            // Open Settings -> Local Models
            yield* play.click(Locator.testId("app-model-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("model-picker-manage-btn"))
            yield* TestHost.settle
            // Download source, swarm and key controls sit under Advanced
            yield* play.click(
              Locator.inside(
                Locator.testId("app-local-model-advanced"),
                Locator.className("oa-advanced-trigger")
              )
            )
            yield* TestHost.settle

            // 1. Live download source badge transitions: LAN Peer -> PirateFace Swarm -> Swarm + HF Fallback -> Hugging Face Fallback
            yield* play
              .expect(Locator.testId("app-local-model-download-source-badge"))
              .toHaveText(/LAN Peer/)

            currentSnap = {
              ...currentSnap,
              download: { ...currentSnap.download, source: "swarm", lanPeers: 0, connectedPeers: 6 }
            }
            emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("app-local-model-download-source-badge"))
              .toHaveText(/PirateFace Swarm/)

            currentSnap = {
              ...currentSnap,
              download: { ...currentSnap.download, source: "swarm+hf", connectedPeers: 2 }
            }
            emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("app-local-model-download-source-badge"))
              .toHaveText(/Swarm \+ HF Fallback/)

            currentSnap = {
              ...currentSnap,
              download: { ...currentSnap.download, source: "huggingface", connectedPeers: 0 }
            }
            emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("app-local-model-download-source-badge"))
              .toHaveText(/Hugging Face Fallback/)

            // 2. Seeding telemetry row & battery pause state
            yield* play.expect(Locator.testId("app-local-model-swarm-section")).toExist()
            yield* play
              .expect(Locator.testId("app-local-model-swarm-status-badge"))
              .toHaveText(/Seeding · 2 models · 4\.5 MB\/s up/)

            currentSnap = {
              ...currentSnap,
              swarmSeeding: { ...currentSnap.swarmSeeding!, pausedOnBattery: true }
            }
            emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("app-local-model-swarm-status-badge"))
              .toHaveText("Paused on battery")

            // Resume AC & toggle background seeding off
            currentSnap = {
              ...currentSnap,
              swarmSeeding: { ...currentSnap.swarmSeeding!, pausedOnBattery: false }
            }
            emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
            yield* TestHost.settle

            yield* play.click(Locator.testId("app-local-model-swarm-seed-switch"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "localModelSetSwarmConfig" && c.params?.["seedEnabled"] === false
              )
            )
            yield* play
              .expect(Locator.testId("app-local-model-swarm-status-badge"))
              .toHaveText("Seeding off")

            // 3. Toggle direct download & save/clear PirateFace Attribution Key (the fold is still open)

            yield* play.click(Locator.testId("app-local-model-swarm-hffirst-switch"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) => c.method === "localModelSetSwarmConfig" && c.params?.["hfFirst"] === true
              )
            )

            yield* play.type(Locator.testId("app-local-model-pf-key-input"), "pf_attr_key_live")
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-local-model-pf-key-save"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "localModelSetPiratefaceKey" &&
                  c.params?.["key"] === "pf_attr_key_live"
              )
            )
            yield* play.expect(Locator.testId("app-local-model-pf-saved-badge")).toHaveText("Configured")

            yield* play.click(Locator.testId("app-local-model-pf-key-clear"))
            yield* TestHost.settle
            assert.ok(ideCalls.some((c) => c.method === "localModelClearPiratefaceKey"))
            yield* play.expect(Locator.testId("app-local-model-pf-saved-badge")).toBeAbsent()

            // 4. Zero Bitcoin/Lightning/sats/Wallet strings in v1.0 UI
            for (const banned of ["sats", "Bitcoin", "Lightning", "Wallet"]) {
              yield* play.expect(Locator.text(banned)).toBeAbsent()
            }
          }).pipe(Effect.provide(makeSwarmUiTestLayer()))
        } finally {
          win["__oaIdeBridge"] = prevIdeBridge
          win["__oaDesktopPostMessage"] = prevDesktopPost
          resetAppNativeBridgeForTests()
        }
      })
  )
})
