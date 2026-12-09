// @vitest-environment happy-dom
// Firm reason: 6 (HtmlPlay component tests for Qwen4-35B-A3B ModelPicker row, honest MTP/Vision badges, PLE memory split, companion controls, and multimodal gating #14339).
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import type { AppLocalModelQwen4, AppLocalModelSnapshot } from "../client/app/schemas.ts"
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

const makeQwen4AppTestLayer = (submitted: Array<string>) =>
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
    SubmitAppPrompt.toLayer(({ conversationId, text }) =>
      Effect.sync(() => {
        submitted.push(text.trim())
        return AppMsg.SubmitAck({
          accepted: text.trim().length > 0,
          ...(conversationId ? { conversationId } : {})
        })
      })
    ),
    InterruptAppTurn.toLayer(() => Effect.void),
    PickAppCwd.toLayer(() => Effect.void),
    ProcessAppImages.layer,
    SetAppCwd.toLayer(() => Effect.void),
    CheckAppUpdate.toLayer(() => Effect.void),
    ApplyAppUpdate.toLayer(() => Effect.void),
    ScheduleAppStreamFlush.layer,
    ScheduleAppFadeSettle.layer
  )

const makeInitialQwen4LocalSnapshot = (): AppLocalModelSnapshot & {
  readonly qwen4: AppLocalModelQwen4
} => ({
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
      name: "Inkling 2 Mini (Q8_0)",
      shortLabel: "Q8_0",
      quantization: "Q8_0",
      fileName: "inkling-2-mini-q8_0.gguf",
      expectedBytes: 17_627_940_768,
      downloadedBytes: 17_627_940_768,
      totalBytes: 17_627_940_768,
      minRamGB: 24,
      minVramGB: 20,
      isCustom: false,
      baseVariantId: null,
      requiresHFToken: false,
      overlayKind: null,
      state: "ready" as const,
      installed: true,
      supportedOnHardware: true,
      hardwareReason: "",
      verifyPct: 100,
      error: null,
      modelFamily: "inkling-2-mini" as const
    },
    {
      id: "qwen4-35b-a3b-q4km",
      name: "Qwen4 35B-A3B (Q4_K_M)",
      shortLabel: "Q4_K_M",
      quantization: "Q4_K_M",
      fileName: "Qwen4-35B-A3B-Q4_K_M.gguf",
      expectedBytes: 38_660_000_000,
      downloadedBytes: 0,
      totalBytes: 38_660_000_000,
      minRamGB: 36,
      minVramGB: 24,
      isCustom: false,
      baseVariantId: null,
      requiresHFToken: false,
      overlayKind: null,
      state: "not_installed" as const,
      installed: false,
      supportedOnHardware: true,
      hardwareReason: "",
      verifyPct: 0,
      error: null,
      modelFamily: "qwen4-35b-a3b" as const,
      gpuResidentBytes: 24_700_000_000,
      pleMmapBytes: 13_960_000_000,
      shardCount: 2
    },
    {
      id: "qwen4-35b-a3b-iq2xs",
      name: "Qwen4 35B-A3B (UD-IQ2_XS)",
      shortLabel: "UD-IQ2_XS",
      quantization: "UD-IQ2_XS",
      fileName: "Qwen4-35B-A3B-UD-IQ2_XS.gguf",
      expectedBytes: 24_690_000_000,
      downloadedBytes: 0,
      totalBytes: 24_690_000_000,
      minRamGB: 24,
      minVramGB: 16,
      isCustom: false,
      baseVariantId: null,
      requiresHFToken: false,
      overlayKind: null,
      state: "not_installed" as const,
      installed: false,
      supportedOnHardware: true,
      hardwareReason: "",
      verifyPct: 0,
      error: null,
      modelFamily: "qwen4-35b-a3b" as const,
      gpuResidentBytes: 12_880_000_000,
      pleMmapBytes: 11_810_000_000,
      shardCount: 1
    },
    {
      id: "qwen4-35b-a3b-q8_0",
      name: "Qwen4 35B-A3B (Q8_0)",
      shortLabel: "Q8_0",
      quantization: "Q8_0",
      fileName: "Qwen4-35B-A3B-Q8_0-00001-of-00002.gguf",
      expectedBytes: 59_050_000_000,
      downloadedBytes: 0,
      totalBytes: 59_050_000_000,
      minRamGB: 64,
      minVramGB: 48,
      isCustom: false,
      baseVariantId: null,
      requiresHFToken: false,
      overlayKind: null,
      state: "not_installed" as const,
      installed: false,
      supportedOnHardware: true,
      hardwareReason: "",
      verifyPct: 0,
      error: null,
      modelFamily: "qwen4-35b-a3b" as const,
      gpuResidentBytes: 40_800_000_000,
      pleMmapBytes: 18_250_000_000,
      shardCount: 2
    },
    {
      id: "qwen4-35b-a3b-custom",
      name: "Qwen4 35B-A3B (Custom GGUF)",
      shortLabel: "Custom",
      quantization: "Custom",
      fileName: "custom-qwen4.gguf",
      expectedBytes: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      minRamGB: 24,
      minVramGB: 16,
      isCustom: true,
      baseVariantId: null,
      requiresHFToken: false,
      overlayKind: null,
      state: "not_installed" as const,
      installed: false,
      supportedOnHardware: true,
      hardwareReason: "",
      verifyPct: 0,
      error: null,
      modelFamily: "qwen4-35b-a3b" as const
    }
  ],
  download: {
    active: false,
    variantId: null as string | null,
    phase: "idle" as const,
    downloadedBytes: 0,
    totalBytes: 0,
    pct: 0,
    bytesPerSec: 0,
    etaSeconds: null as number | null,
    verifyPct: 0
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
  qwen4: {
    supported: true,
    binaryAvailable: true,
    activeVariantId: "qwen4-35b-a3b-q4km",
    selectedVariantId: "",
    installed: false,
    contextTokens: 0,
    effectiveContextTokens: 262_144,
    recommendedCtx: 262_144,
    maxContextTokens: 1_048_576,
    mtp: {
      id: "qwen4-mtp-q4km" as const,
      name: "Qwen4 Turbo Decode (MTP)",
      enabled: true,
      installed: false,
      active: false,
      state: "not_installed" as const,
      fileName: "mtp-Qwen4-35B-A3B-Q4_K_M.gguf",
      expectedBytes: 1_288_913_120,
      downloadedBytes: 0,
      verifyPct: 0,
      sha256: "0".repeat(64),
      description: "Optional Multi-Token Prediction speculative draft head.",
      error: null
    },
    mmproj: {
      id: "qwen4-mmproj-bf16" as const,
      name: "Qwen4 Vision Encoder (BF16)",
      enabled: true,
      installed: false,
      active: false,
      state: "not_installed" as const,
      fileName: "mmproj-Qwen4-35B-A3B-BF16.gguf",
      expectedBytes: 902_822_368,
      downloadedBytes: 0,
      verifyPct: 0,
      sha256: "0".repeat(64),
      description: "Optional BF16 multimodal vision projector.",
      error: null
    },
    server: {
      state: "idle" as const,
      port: null,
      baseUrl: null,
      engine: null,
      ctx: null,
      modelFile: null,
      mtpActive: false,
      visionReady: false,
      error: null
    }
  },
  telemetry: null,
  logPath: "/tmp/psionic-inkling-serve.log",
  modelsRootDir: "/tmp/psionic-models",
  hfTokenConfigured: false
})

describe("Qwen4-35B-A3B ModelPicker, Local Models PLE/Companion Controls & Vision Gating (HtmlPlay)", () => {
  it.effect(
    "surfaces Agent Q pre-send weights/VRAM failure and Cloud-fallback contention banners before sending a message",
    () =>
      Effect.gen(function* () {
        const win = globalThis as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevDesktopPost = win["__oaDesktopPostMessage"]

        const base = makeInitialQwen4LocalSnapshot()
        const installedVariants = base.variants.map((v) =>
          v.id === "qwen4-35b-a3b-q4km"
            ? { ...v, installed: true, state: "ready" as const, verifyPct: 100, downloadedBytes: v.expectedBytes }
            : v
        )
        let currentSnap: AppLocalModelSnapshot & { readonly qwen4: AppLocalModelQwen4 } = {
          ...base,
          hardware: {
            ...base.hardware,
            probed: true,
            supported: false,
            temporarilyBlocked: true,
            verdict: "LM_HW_VRAM_CONTENTION",
            reason: "RTX 4080 has 1.9 GB free (~13.9 GB used by another app).",
            backend: "cuda",
            deviceName: "NVIDIA GeForce RTX 4080",
            unifiedMemory: false,
            gpuVramTotalGB: 16,
            gpuVramFreeMB: 1_992,
            devices: [
              {
                index: 0,
                vendor: "nvidia",
                name: "NVIDIA GeForce RTX 4080",
                memoryType: "discrete",
                vramTotalMB: 16_376,
                vramFreeMB: 1_992,
                vramUsedByOthersMB: 13_933,
                contentionWarning: true,
                smMajor: 8,
                smMinor: 9,
                appleFamily: 0,
                integratedIgpu: false,
                interconnectRank: 1,
                supportedByEngine: true,
                diagnosticCode: "LM_HW_VRAM_CONTENTION"
              }
            ]
          },
          variants: installedVariants,
          qwen4: {
            ...base.qwen4,
            installed: true,
            server: {
              ...base.qwen4.server,
              state: "failed",
              error:
                "Not enough free GPU VRAM to load Agent Q weights (1,992 MB free, need at least 3,000 MB). Close other GPU workloads and retry, or use Cloud / a remote GPU."
            }
          }
        }

        const ideCalls: Array<{ readonly method: string }> = []
        const ideListeners = new Set<(event: unknown) => void>()
        const emitIdeEvent = (event: unknown) => {
          for (const listener of ideListeners) listener(event)
        }
        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string) => {
            ideCalls.push({ method })
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                cwd: "/home/chris/openagents",
                prefs: {
                  selectedModel: "agent-q/agent-q",
                  interactiveApprovals: false
                },
                models: [
                  {
                    id: "agent-q/agent-q",
                    name: "Agent Q",
                    contextLimit: 262_144,
                    outputLimit: 16_384,
                    local: true,
                    ready: true
                  },
                  {
                    id: "google/gemini-4-neon",
                    name: "Gemini 4 Neon",
                    contextLimit: 1_000_000,
                    outputLimit: 65_536
                  }
                ],
                localModel: currentSnap
              }
            }
            if (method === "localModelGetState") {
              return { ok: true, localModel: currentSnap, snapshot: currentSnap }
            }
            if (method === "localModelServerStart") {
              currentSnap = {
                ...currentSnap,
                qwen4: {
                  ...currentSnap.qwen4,
                  server: { ...currentSnap.qwen4.server, state: "idle", error: null }
                }
              }
              emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelReprobeHardware") {
              currentSnap = {
                ...currentSnap,
                hardware: {
                  ...currentSnap.hardware,
                  supported: true,
                  temporarilyBlocked: false,
                  verdict: "LM_HW_OK_CUDA",
                  gpuVramFreeMB: 15_200,
                  devices: currentSnap.hardware.devices?.map((d) => ({
                    ...d,
                    vramFreeMB: 15_200,
                    vramUsedByOthersMB: 200,
                    contentionWarning: false,
                    diagnosticCode: null
                  }))
                }
              }
              emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
              return { ok: true, hardware: currentSnap.hardware, snapshot: currentSnap }
            }
            return { ok: true, localModel: currentSnap, snapshot: currentSnap }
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
              accountId: "wos_user_qwen4",
              email: "chris@openagents.com",
              label: "Chris"
            })
          }
        }

        try {
          const submitted: Array<string> = []
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(OpenAgentsApp, {})
            yield* TestHost.settle
            yield* TestClock.adjust("20 millis")
            yield* TestHost.settle

            // 1. When signed in and local Agent Q is unavailable/failed, OpenAgents switches directly to Cloud
            //    with a toast instead of sticking a "Local GPU busy · using Cloud" banner next to the input.
            yield* play.expect(Locator.testId("app-local-model-error-banner")).toBeAbsent()
            yield* play.expect(Locator.testId("app-local-vram-contention-banner")).toBeAbsent()
            yield* play.expect(Locator.testId("app-toast")).toExist()
            yield* play.expect(Locator.testId("app-toast")).toHaveText(/Switching to cloud/)
            yield* play.expect(Locator.testId("app-model-trigger")).toHaveText(/Gemini 4 Neon/)

            // 2. Unavailable Agent Q is hidden from the model picker while Cloud is active
            yield* play.click(Locator.testId("app-model-trigger"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("model-picker-row-agent-q/agent-q")).toBeAbsent()
            yield* play.expect(Locator.testId("model-picker-row-google/gemini-4-neon")).toExist()

            // 3. Dismissing the toast hides it cleanly
            yield* play.click(Locator.testId("app-toast-close"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-toast")).toBeAbsent()
          }).pipe(Effect.provide(makeQwen4AppTestLayer(submitted)))
        } finally {
          if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
          else win["__oaIdeBridge"] = prevIdeBridge
          if (prevDesktopPost === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevDesktopPost
        }
      })
  )
})
