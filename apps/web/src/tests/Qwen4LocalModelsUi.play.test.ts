// @vitest-environment happy-dom
// Firm reason: 6 (HtmlPlay component tests for Qwen4-35B-A3B ModelPicker row, honest MTP/Vision badges, PLE memory split, companion controls, and multimodal gating #14339).
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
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
    "renders model-picker-row-psionic/qwen4-35b-a3b with honest MTP/Vision badges, PLE memory split, companion IPC controls, 1M context options, and USD-only $0.00 copy",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevDesktopPost = win["__oaDesktopPostMessage"]

        let currentSnap = makeInitialQwen4LocalSnapshot()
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
                    ready: true
                  },
                  {
                    id: "psionic/ergo-e32-maya-s",
                    name: "Ergo E32 Maya-S (Local · $0.00)",
                    contextLimit: 32_768,
                    outputLimit: 8_192,
                    local: true,
                    ready: true
                  },
                  {
                    id: "psionic/qwen4-35b-a3b",
                    name: "Qwen4 35B-A3B (Local)",
                    contextLimit: 262_144,
                    outputLimit: 32_768,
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
            if (method === "localModelStartDownload") {
              const targetId = String(params?.["variantId"] ?? "qwen4-35b-a3b-q4km")
              currentSnap = {
                ...currentSnap,
                variants: currentSnap.variants.map((v) =>
                  v.id === targetId
                    ? {
                        ...v,
                        installed: true,
                        verifyPct: 100,
                        state: "ready" as const,
                        downloadedBytes: v.expectedBytes
                      }
                    : v
                ),
                qwen4: {
                  ...currentSnap.qwen4,
                  activeVariantId: targetId,
                  installed: true
                }
              }
              emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelDownloadCompanion") {
              const cid = String(params?.["companionId"] ?? "")
              if (cid === "qwen4-mtp-q4km") {
                const mtpActive =
                  currentSnap.qwen4.installed && currentSnap.qwen4.mtp.enabled
                currentSnap = {
                  ...currentSnap,
                  qwen4: {
                    ...currentSnap.qwen4,
                    mtp: {
                      ...currentSnap.qwen4.mtp,
                      installed: true,
                      active: mtpActive,
                      state: "ready" as const,
                      downloadedBytes: currentSnap.qwen4.mtp.expectedBytes,
                      verifyPct: 100
                    },
                    server: {
                      ...currentSnap.qwen4.server,
                      mtpActive
                    }
                  }
                }
              } else if (cid === "qwen4-mmproj-bf16") {
                const visionReady =
                  currentSnap.qwen4.installed && currentSnap.qwen4.mmproj.enabled
                currentSnap = {
                  ...currentSnap,
                  qwen4: {
                    ...currentSnap.qwen4,
                    mmproj: {
                      ...currentSnap.qwen4.mmproj,
                      installed: true,
                      active: visionReady,
                      state: "ready" as const,
                      downloadedBytes: currentSnap.qwen4.mmproj.expectedBytes,
                      verifyPct: 100
                    },
                    server: {
                      ...currentSnap.qwen4.server,
                      visionReady
                    }
                  }
                }
              }
              emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelDeleteCompanion") {
              const cid = String(params?.["companionId"] ?? "")
              if (cid === "qwen4-mmproj-bf16") {
                currentSnap = {
                  ...currentSnap,
                  qwen4: {
                    ...currentSnap.qwen4,
                    mmproj: {
                      ...currentSnap.qwen4.mmproj,
                      installed: false,
                      active: false,
                      state: "not_installed" as const,
                      downloadedBytes: 0,
                      verifyPct: 0
                    },
                    server: {
                      ...currentSnap.qwen4.server,
                      visionReady: false
                    }
                  }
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
              accountId: "wos_user_qwen4",
              email: "alice@openagents.com",
              label: "Alice"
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

            // 1. Open ModelPicker: Agent Q is enabled while Qwen4, Inkling 2 Mini & Ergo E32 Maya-S are visibly disabled!
            yield* play.click(Locator.testId("app-model-trigger"))
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("model-picker-row-agent-q/agent-q"))
              .toHaveAttribute("aria-selected", "true")
            yield* play
              .expect(Locator.testId("model-picker-row-psionic/inkling-2-mini"))
              .toHaveAttribute("aria-disabled", "true")
            yield* play
              .expect(Locator.testId("model-picker-row-psionic/ergo-e32-maya-s"))
              .toHaveAttribute("aria-disabled", "true")
            yield* play
              .expect(Locator.testId("model-picker-row-psionic/qwen4-35b-a3b"))
              .toHaveAttribute("aria-disabled", "true")
            yield* play
              .expect(Locator.testId("model-picker-row-psionic/qwen4-35b-a3b"))
              .toHaveText(/^Qwen4 35B-A3BDisabled/)
            yield* play
              .expect(Locator.text("Qwen4 35B-A3B (Local · Q4_K_M · MTP · Vision)"))
              .toBeAbsent()
            for (const banned of ["sats", "Bitcoin", "Lightning", "Wallet"]) {
              yield* play.expect(Locator.text(banned)).toBeAbsent()
            }

            // 2. Open Settings -> Local Models via Manage button and verify PLE memory split, $0.00 badge, variant & companion controls, and 1M context option!
            yield* play.click(Locator.testId("model-picker-manage-btn"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("app-local-model-qwen4-section")).toExist()
            yield* play
              .expect(Locator.testId("app-local-model-qwen4-cost-badge"))
              .toHaveText("Qwen4 35B-A3B38.66 GB")
            // Memory split, companions and context sit under Advanced
            yield* play.click(
              Locator.inside(
                Locator.testId("app-local-model-advanced"),
                Locator.className("oa-advanced-trigger")
              )
            )
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("app-local-model-qwen4-memory-split"))
              .toHaveText(/~23 GB GPU \+ 13 GB disk-mapped n-gram table/)
            yield* play.expect(Locator.testId("app-local-model-qwen4-ctx-row")).toExist()
            for (const banned of ["sats", "Bitcoin", "Lightning", "Wallet"]) {
              yield* play.expect(Locator.text(banned)).toBeAbsent()
            }

            // 4. Download Qwen4 base Q4_K_M, then install MTP & Vision companions via Settings UI buttons!
            yield* play.click(Locator.testId("app-local-model-qwen4-download-btn"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "localModelStartDownload" &&
                  c.params?.["variantId"] === "qwen4-35b-a3b-q4km"
              )
            )

            yield* play.click(Locator.testId("app-local-model-qwen4-mtp-install-btn"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "localModelDownloadCompanion" &&
                  c.params?.["companionId"] === "qwen4-mtp-q4km"
              )
            )

            yield* play.click(Locator.testId("app-local-model-qwen4-mmproj-install-btn"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "localModelDownloadCompanion" &&
                  c.params?.["companionId"] === "qwen4-mmproj-bf16"
              )
            )

            // 5. Back in chat, Agent Q is active and attach button is enabled (`disabled === false`) because Qwen4 Vision companion is ready!
            yield* play.click(Locator.testId("app-header-menu"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-settings-back"))
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("oa-attach-image-btn"))
              .toHaveAttribute("data-disabled", "false")

            // 6. Remove Vision companion in Settings -> Agent Q attach button disables again until Vision companion is reinstalled!
            yield* play.click(Locator.testId("app-model-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("model-picker-manage-btn"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-local-model-qwen4-mmproj-remove-btn"))
            yield* TestHost.settle
            assert.ok(
              ideCalls.some(
                (c) =>
                  c.method === "localModelDeleteCompanion" &&
                  c.params?.["companionId"] === "qwen4-mmproj-bf16"
              )
            )
            yield* play.click(Locator.testId("app-header-menu"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-settings-back"))
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("oa-attach-image-btn"))
              .toHaveAttribute("data-disabled", "true")
            yield* play.click(Locator.testId("app-model-trigger"))
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("model-picker-row-psionic/qwen4-35b-a3b"))
              .toHaveText(/^Qwen4 35B-A3BDisabled/)
            yield* play
              .expect(Locator.text("Qwen4 35B-A3B (Local · Q4_K_M · MTP · Vision)"))
              .toBeAbsent()

            // 7. Submit a prompt -> WorkingRow immediately displays detailed startup/prefill status (never bare "Working…")
            yield* play.click(Locator.testId("model-picker-row-agent-q/agent-q"))
            yield* TestHost.settle
            yield* play.type(Locator.testId("app-input"), "hi who are you")
            yield* play.click(Locator.testId("app-submit"))
            yield* TestHost.settle
            yield* play.expect(Locator.testId("working-row")).toExist()
            yield* play.expect(Locator.testId("working-row")).toHaveText(/Agent Q/)

            dispatchAppWorkerEvent(
              {
                kind: "turn_status",
                phase: "Prefilling prompt…",
                detail: "512 / 1954 tokens · 679 tok/s"
              },
              1000
            )
            yield* TestHost.settle
            // The line is plain words; the server's own phase text is the tooltip.
            yield* play.expect(Locator.testId("working-row")).toHaveText(/^Starting/)
            yield* play
              .expect(Locator.testId("working-row"))
              .toHaveAttribute("title", "Prefilling prompt · 512 / 1954 tokens · 679 tok/s")
            yield* play
              .expect(Locator.testId("working-row"))
              .toHaveText(/512 \/ 1954 tokens · 679 tok\/s/)

            dispatchAppWorkerEvent({ kind: "reply", text: "I am Qwen4 35B-A3B running locally." }, 1200)
            dispatchAppWorkerEvent({ kind: "ended", ending: "finished", text: "" }, 1400)
            yield* TestHost.settle
            yield* play.expect(Locator.testId("working-row")).toBeAbsent()
            yield* play.expect(Locator.text("I am Qwen4 35B-A3B running locally.")).toExist()
          }).pipe(Effect.provide(makeQwen4AppTestLayer(submitted)))
        } finally {
          if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
          else win["__oaIdeBridge"] = prevIdeBridge
          if (prevDesktopPost === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevDesktopPost
        }
      })
  )

  it.effect(
    "drives live VRAM contention Re-probe Hardware, bootstrap & rollback alerts, and P1–P6 Verify Capabilities badges (#14358, #14359, #14360)",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevDesktopPost = win["__oaDesktopPostMessage"]

        const base = makeInitialQwen4LocalSnapshot()
        let currentSnap: AppLocalModelSnapshot & { readonly qwen4: AppLocalModelQwen4 } = {
          ...base,
          hardware: {
            ...base.hardware,
            supported: false,
            temporarilyBlocked: true,
            verdict: "LM_HW_VRAM_CONTENTION",
            reason: "RTX 5090 has 48 GB total VRAM, but 42 GB is currently occupied by another process.",
            backend: "cuda",
            deviceName: "NVIDIA GeForce RTX 5090",
            unifiedMemory: false,
            gpuVramTotalGB: 48,
            driverVersion: "572.42",
            devices: [
              {
                index: 0,
                vendor: "nvidia",
                name: "NVIDIA GeForce RTX 5090",
                memoryType: "discrete",
                vramTotalMB: 49_152,
                vramFreeMB: 6_144,
                vramUsedByOthersMB: 43_008,
                contentionWarning: true,
                smMajor: 12,
                smMinor: 0,
                appleFamily: 0,
                integratedIgpu: false,
                interconnectRank: 2,
                supportedByEngine: true,
                diagnosticCode: null
              },
              {
                index: 1,
                vendor: "nvidia",
                name: "NVIDIA GeForce RTX 4090",
                memoryType: "discrete",
                vramTotalMB: 24_576,
                vramFreeMB: 23_000,
                vramUsedByOthersMB: 1_576,
                contentionWarning: false,
                smMajor: 8,
                smMinor: 9,
                appleFamily: 0,
                integratedIgpu: false,
                interconnectRank: 1,
                supportedByEngine: true,
                diagnosticCode: null
              }
            ]
          },
          variants: base.variants.map((v) =>
            v.id === "qwen4-35b-a3b-q4km"
              ? {
                  ...v,
                  installed: true,
                  state: "ready" as const,
                  verifyPct: 100,
                  downloadedBytes: v.expectedBytes,
                  estimatedDeviceGiB: 24.5,
                  estimatedHostGiB: 13.5
                }
              : v
          ),
          qwen4: {
            ...base.qwen4,
            installed: true,
            supported: false
          },
          bootstrap: {
            enabled: true,
            phase: "serving_starter_downloading_target",
            starterVariantId: "inkling-2-mini",
            targetVariantId: "qwen4-35b-a3b-q4km",
            statusText: "Ready now (Starter) · Upgrading to Qwen4 35B-A3B…",
            error: null
          },
          rollbackNotice: {
            failedVariantId: "qwen4-35b-a3b-custom",
            restoredVariantId: "qwen4-35b-a3b-q4km",
            reason: "Corrupt custom GGUF tensor layout",
            atMs: 1_700_000_000_000
          }
        }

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
                  selectedModel: "psionic/qwen4-35b-a3b",
                  interactiveApprovals: false
                },
                models: [
                  {
                    id: "psionic/qwen4-35b-a3b",
                    name: "Qwen4 35B-A3B",
                    contextLimit: 262_144,
                    outputLimit: 16_384,
                    local: true,
                    ready: true
                  }
                ],
                localModel: currentSnap
              }
            }
            if (method === "localModelGetState") {
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelReprobeHardware") {
              currentSnap = {
                ...currentSnap,
                hardware: {
                  ...currentSnap.hardware,
                  supported: true,
                  temporarilyBlocked: false,
                  verdict: "LM_HW_OK",
                  reason: "NVIDIA CUDA ready (RTX 5090, 48 GB VRAM)."
                },
                qwen4: {
                  ...currentSnap.qwen4,
                  supported: true
                },
                bootstrap: {
                  ...currentSnap.bootstrap!,
                  phase: "ready",
                  statusText: "Qwen4 35B-A3B active"
                }
              }
              emitIdeEvent({ kind: "local_model", snapshot: currentSnap })
              return { ok: true, snapshot: currentSnap }
            }
            if (method === "localModelQualify") {
              currentSnap = {
                ...currentSnap,
                rollbackNotice: null,
                variants: currentSnap.variants.map((v) =>
                  v.id === "qwen4-35b-a3b-q4km"
                    ? {
                        ...v,
                        measuredTokPerSec: 88.4,
                        verifiedTools: true,
                        verifiedVision: true,
                        qualificationPassed: true
                      }
                    : v
                )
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
              accountId: "wos_user_qwen4",
              email: "alice@openagents.com",
              label: "Alice"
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

            // Open ModelPicker -> Manage Local Models Settings
            yield* play.click(Locator.testId("app-model-trigger"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("model-picker-manage-btn"))
            yield* TestHost.settle

            // 1. VRAM contention alert, bootstrap banner, and rollback alert all render truthfully
            yield* play.expect(Locator.testId("app-local-model-vram-contention")).toExist()
            yield* play.expect(Locator.testId("app-local-model-bootstrap-banner")).toExist()
            yield* play.expect(Locator.testId("app-local-model-rollback-alert")).toExist()
            yield* play.click(
              Locator.inside(
                Locator.testId("app-local-model-advanced"),
                Locator.className("oa-advanced-trigger")
              )
            )
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("app-local-model-qwen4-memory-split"))
              .toHaveText(/Est\. 24\.5 GiB GPU \/ 13\.5 GiB Host/)

            // 2. Click Re-probe Hardware -> clears VRAM contention -> shows Supported (2 GPUs)
            yield* play.click(Locator.testId("app-local-model-hardware-menu"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-local-model-reprobe-btn"))
            yield* TestHost.settle
            assert.ok(ideCalls.some((c) => c.method === "localModelReprobeHardware"))
            yield* play.expect(Locator.testId("app-local-model-vram-contention")).toBeAbsent()
            yield* play
              .expect(Locator.testId("app-local-model-hardware"))
              .toHaveText(/^RTX 5090\s*2 GPUs · 48 GB memory/)

            // 3. Click Verify Capabilities (`app-local-model-qwen4-qualify-btn`) -> renders verified tok/s & badges in Settings + ModelPicker
            yield* play.click(Locator.testId("app-local-model-qwen4-qualify-btn"))
            yield* TestHost.settle
            assert.ok(ideCalls.some((c) => c.method === "localModelQualify"))
            yield* play
              .expect(Locator.testId("app-local-model-qwen4-memory-split"))
              .toHaveText(/Verified 88 tok\/s · Tools · Vision/)

            yield* play.click(Locator.testId("app-header-menu"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-settings-back"))
            yield* TestHost.settle
            yield* play.click(Locator.testId("app-model-trigger"))
            yield* TestHost.settle
            yield* play
              .expect(Locator.testId("model-picker-details"))
              .toHaveText(/88 tok\/s/)
            yield* play
              .expect(Locator.testId("model-picker-details"))
              .toHaveText(/Tools/)
          }).pipe(Effect.provide(makeQwen4AppTestLayer(submitted)))
        } finally {
          if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
          else win["__oaIdeBridge"] = prevIdeBridge
          if (prevDesktopPost === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevDesktopPost
        }
      })
  )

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

            // 1. Before sending any message, failed Agent Q startup renders exact VRAM diagnosis + Cloud fallback notice
            yield* play.expect(Locator.testId("app-local-model-error-banner")).toExist()
            yield* play
              .expect(Locator.testId("app-local-model-error-banner"))
              .toHaveText(/Local GPU busy · using Cloud/)
            yield* play
              .expect(Locator.testId("app-local-model-error-banner"))
              .toHaveText(/1,992 MB free/)

            // 2. Click Retry local -> clears server error, proactive VRAM contention banner still shows while GPU is busy
            yield* play.click(Locator.testId("app-local-error-retry-btn"))
            yield* TestHost.settle
            assert.ok(ideCalls.some((c) => c.method === "localModelServerStart"))
            yield* play.expect(Locator.testId("app-local-vram-contention-banner")).toExist()
            yield* play
              .expect(Locator.testId("app-local-vram-contention-banner"))
              .toHaveText(/NVIDIA GeForce RTX 4080 has 1\.9 GB free/)

            // 3. Click Re-check GPU once VRAM is freed -> contention banner disappears
            yield* play.click(Locator.testId("app-local-vram-reprobe-btn"))
            yield* TestHost.settle
            assert.ok(ideCalls.some((c) => c.method === "localModelReprobeHardware"))
            yield* play.expect(Locator.testId("app-local-vram-contention-banner")).toBeAbsent()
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
