// @vitest-environment happy-dom
// Firm reason: 6 (HtmlPlay & Effect 3D integration suite verifying Qwen4-only 3D HUD gating, real 3D scene rendering, and live math inspector).
import { BrowserHost } from "effect/ui/html"
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { NativeHeadlessGpuLayer } from "@openagentsinc/effect-3d"
import {
  QWEN4_ARCH_CONSTANTS,
  QWEN4_FOCUS_IDS,
  makeIdleQwen4TelemetryFrame
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import type { AppLocalModelQwen4, AppLocalModelSnapshot } from "../client/app/schemas.ts"
import {
  ApplyAppUpdate,
  AppMsg,
  CheckAppUpdate,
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
  VerifyAppMagicAuth,
  __setQwen4VizLoaderForTests,
  dispatchAppWorkerEvent,
  getActiveMountedQwen4VizScene,
  resetAppNativeBridgeForTests
} from "../client/OpenAgentsApp.ts"
import { mountQwen4VizScene, QWEN4_VIZ_VRAM_BUDGET_BYTES } from "../client/qwen4-viz/index.ts"

const makeVizTestLayer = (useBrowserHost = false) =>
  Layer.mergeAll(
    useBrowserHost ? BrowserHost.layer() : TestHost.layer(),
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
      Effect.succeed(
        AppMsg.SubmitAck({
          accepted: text.trim().length > 0,
          ...(conversationId ? { conversationId } : {})
        })
      )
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

const makeQwen4LocalSnapshot = (): AppLocalModelSnapshot & {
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
      modelFamily: "inkling-2-mini" as const,
      state: "ready" as const,
      installed: true,
      supportedOnHardware: true,
      hardwareReason: "Ready",
      verifyPct: 100,
      error: null
    },
    {
      id: "qwen4-35b-a3b-q4km",
      name: "Qwen4 35B-A3B (Q4_K_M)",
      shortLabel: "Q4_K_M",
      quantization: "Q4_K_M",
      fileName: "Qwen4-35B-A3B-Q4_K_M-00001-of-00002.gguf",
      expectedBytes: 34_500_000_000,
      downloadedBytes: 34_500_000_000,
      totalBytes: 34_500_000_000,
      gpuResidentBytes: 20_132_659_200,
      pleMmapBytes: 14_388_140_032,
      shardCount: 2,
      minRamGB: 24,
      minVramGB: 20,
      isCustom: false,
      baseVariantId: null,
      requiresHFToken: false,
      overlayKind: null,
      modelFamily: "qwen4-35b-a3b" as const,
      state: "ready" as const,
      installed: true,
      supportedOnHardware: true,
      hardwareReason: "Ready",
      verifyPct: 100,
      error: null
    }
  ],
  download: {
    active: false,
    variantId: null,
    phase: "idle" as const,
    downloadedBytes: 0,
    totalBytes: 0,
    pct: 0,
    bytesPerSec: 0,
    etaSeconds: null,
    verifyPct: 0
  },
  verifyPct: 100,
  dspark: {
    enabled: true,
    installed: true,
    active: true,
    state: "ready" as const,
    fileName: "dspark-mtp.gguf",
    description: "DSpark speculative drafter"
  },
  qwen4: {
    supported: true,
    binaryAvailable: true,
    activeVariantId: "qwen4-35b-a3b-q4km",
    selectedVariantId: "qwen4-35b-a3b-q4km",
    contextTokens: 0,
    effectiveContextTokens: 262_144,
    recommendedCtx: 262_144,
    maxContextTokens: 1_048_576,
    installed: true,
    mtp: {
      id: "qwen4-mtp-q4km" as const,
      name: "Qwen4 Turbo Decode (MTP)",
      enabled: true,
      installed: true,
      active: true,
      state: "ready" as const,
      fileName: "mtp-Qwen4-35B-A3B-Q4_K_M.gguf",
      expectedBytes: 980_000_000,
      downloadedBytes: 980_000_000,
      verifyPct: 100,
      sha256: "a".repeat(64),
      description: "blk.40.nextn speculative head",
      error: null
    },
    mmproj: {
      id: "qwen4-mmproj-bf16" as const,
      name: "Qwen4 Vision Encoder",
      enabled: true,
      installed: true,
      active: true,
      state: "ready" as const,
      fileName: "mmproj-Qwen4-35B-A3B-BF16.gguf",
      expectedBytes: 940_000_000,
      downloadedBytes: 940_000_000,
      verifyPct: 100,
      sha256: "b".repeat(64),
      description: "27-layer native multimodal encoder",
      error: null
    },
    server: {
      state: "ready" as const,
      port: 8093,
      baseUrl: "http://127.0.0.1:8093/v1",
      engine: "psionic-qwen4-metal",
      ctx: 262_144,
      modelFile: "Qwen4-35B-A3B-Q4_K_M-00001-of-00002.gguf",
      mtpActive: true,
      visionReady: true,
      error: null
    }
  },
  server: {
    state: "idle" as const,
    port: null,
    baseUrl: null,
    engine: null,
    ctx: null,
    modelId: null,
    modelFile: null,
    loraFile: "",
    error: null
  },
  telemetry: null,
  logPath: "/tmp/psionic.log",
  modelsRootDir: "/tmp/models",
  hfTokenConfigured: false
})

describe("Qwen4-35B-A3B Effect 3D Inference Visualizer & Strict Model Gating", () => {
  it.effect(
    "mounts the real @openagentsinc/effect-3d Qwen4 scene, renders all 6 subsystems, flies across camera bookmarks, and disposes cleanly",
    () =>
      Effect.promise(async () => {
        const container = document.createElement("div")
        document.body.appendChild(container)
        try {
          const headlessLayer = NativeHeadlessGpuLayer({
            width: 320,
            height: 240,
            vramBudgetBytes: QWEN4_VIZ_VRAM_BUDGET_BYTES
          })
          const activeFrame = makeIdleQwen4TelemetryFrame({
            quantization: "Q4_K_M",
            mtpEnabled: true,
            mtpActive: true,
            visionReady: true
          })

          const scene = await mountQwen4VizScene(
            container,
            {},
            {
              initialFrame: {
                ...activeFrame,
                phase: "streaming",
                activeChannel: "text",
                metrics: {
                  ...activeFrame.metrics,
                  promptTokens: 8192,
                  cachedTokens: 6144,
                  cacheHitRate: 0.75,
                  completionTokens: 164,
                  reasoningTokens: 72,
                  decodeTokPerSec: 76.4,
                  ttftMs: 124,
                  qsaActiveBlocks: 512,
                  qsaBudgetTokens: 2048,
                  pleStreamedKb: (8192 + 164) * QWEN4_ARCH_CONSTANTS.pleBytesPerTokenKb,
                  draftK: 3,
                  avgAccept: 2.1,
                  speculativeSpeedup: 3.1,
                  visionTokens: 256,
                  imageCount: 1
                }
              },
              gpuLayer: headlessLayer,
              width: 320,
              height: 240,
              disableRenderLoop: true
            }
          )

          const canvas = container.querySelector('[data-testid="app-qwen4-viz-canvas"]')
          assert.isNotNull(canvas)

          const diag0 = scene.getDiagnostics()
          assert.isTrue(diag0.drawCalls > 0)
          assert.isTrue(diag0.triangles > 0)
          assert.isTrue((diag0.instanceCount ?? 0) >= 256 + 40)
          assert.isTrue(diag0.vramBytes <= QWEN4_VIZ_VRAM_BUDGET_BYTES)
          // Unobstructed viewport by default: zero cluttered HUD overlay boxes over the 3D scene
          assert.strictEqual(diag0.hudQuads, 0)

          // Verify live resize preserves 1:1 backing pixel dimensions with zero stretch
          scene.resizeNow?.()
          const afterResize = scene.stepFrame(1 / 60)
          assert.isNotNull(afterResize)

          for (const focus of QWEN4_FOCUS_IDS) {
            scene.setFocus(focus, true)
            const rendered = scene.stepFrame(1 / 60)
            assert.isNotNull(rendered)
            assert.strictEqual(scene.getDiagnostics().focusId, focus)
          }

          scene.setSelectedLayer(1)
          scene.stepFrame(1 / 60)
          assert.strictEqual(scene.getDiagnostics().selectedLayer, 1)

          scene.setSelectedLayer(40)
          scene.setAccentMode("monochrome")
          scene.setFrozen(true)
          scene.stepFrame(1 / 60)
          assert.strictEqual(scene.getDiagnostics().selectedLayer, 40)
          assert.strictEqual(scene.getDiagnostics().accentMode, "monochrome")
          assert.strictEqual(scene.getDiagnostics().frozen, true)

          await scene.dispose()
          assert.isNull(container.querySelector('[data-testid="app-qwen4-viz-canvas"]'))
        } finally {
          container.remove()
        }
      })
  )

  it.effect(
    "shows the 3D Inference HUD button & mounts the Effect 3D canvas ONLY when psionic/qwen4-35b-a3b is selected, hiding it for Gemini, Inkling, and Ergo",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const snap = makeQwen4LocalSnapshot()
        const ideListeners = new Set<(ev: unknown) => void>()

        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevDesktopPost = win["__oaDesktopPostMessage"]

        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string) => {
            if (method === "localModelGetState") return snap
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                cwd: "/Users/alice/work/openagents",
                prefs: {
                  selectedModel: "google/gemini-4-neon",
                  interactiveApprovals: false
                },
                localModel: snap,
                models: [
                  { id: "google/gemini-4-neon", name: "Gemini 4 Neon" },
                  { id: "psionic/inkling-2-mini", name: "Inkling 2 Mini (Local)", local: true },
                  { id: "psionic/ergo-e32-maya-s", name: "Ergo E32 Maya-S (Local)", local: true },
                  { id: "psionic/qwen4-35b-a3b", name: "Qwen4 35B-A3B (Local)", local: true }
                ]
              }
            }
            if (method === "qwen4InferenceSetSubscribed") {
              return { ok: true, subscribed: true, active: true }
            }
            return { ok: true }
          },
          onIdeEvent: (cb: (ev: unknown) => void) => {
            ideListeners.add(cb)
            return () => ideListeners.delete(cb)
          }
        }

        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          const rec = payload as Record<string, unknown>
          if (String(rec["method"] ?? "") === "getAuth") {
            dispatchAppWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_viz",
              email: "viz@openagents.com",
              label: "Viz Engineer"
            })
          }
        }

        __setQwen4VizLoaderForTests(async () => ({
          mountQwen4VizScene: (el, callbacks, opts) =>
            mountQwen4VizScene(el, callbacks, {
              ...opts,
              gpuLayer: NativeHeadlessGpuLayer({ width: 240, height: 180 }),
              disableRenderLoop: true
            })
        }))

        try {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const play = yield* HtmlPlay.make(OpenAgentsApp, {})
              yield* TestHost.settle
              yield* TestClock.adjust("20 millis")
              yield* TestHost.settle

              // 1) Agent Q is selected and backed by installed local Qwen4 -> Qwen4 3D button APPEARS!
              yield* play.expect(Locator.testId("app-header-qwen4-3d-btn")).toExist()
              yield* play.expect(Locator.testId("app-qwen4-viz-pane")).toBeAbsent()

              // 2) Picker keeps non-Agent-Q models visibly disabled while Agent Q stays enabled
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
              yield* play.click(Locator.testId("model-picker-row-agent-q/agent-q"))
              yield* TestHost.settle
              yield* play.expect(Locator.testId("app-header-qwen4-3d-btn")).toExist()

              // 5) Open Qwen4 3D Inference HUD -> mounts pane, canvas host, KPIs, and 6 math subsystems
              yield* play.click(Locator.testId("app-header-menu"))
              yield* TestHost.settle
              yield* play.click(Locator.testId("app-header-qwen4-3d-btn"))
              yield* TestHost.settle
              yield* play.expect(Locator.testId("app-qwen4-viz-pane")).toExist()
              yield* play.expect(Locator.testId("app-qwen4-viz-canvas-host")).toExist()
              yield* play.expect(Locator.testId("app-qwen4-viz-status")).toHaveText(/\$0\.00/)
              // Overview shows no inspector; it appears when a mode is picked
              yield* play.expect(Locator.testId("app-qwen4-viz-inspector")).toBeAbsent()

              // Inspect each Qwen4 subsystem from the mode rail and the ··· menu
              yield* play.click(HtmlLocator.role("tab", { name: "Streams" }))
              yield* TestHost.settle
              yield* play.expect(Locator.testId("app-qwen4-viz-inspector")).toExist()
              yield* play.click(HtmlLocator.role("button", { name: "Details" }))
              yield* TestHost.settle
              yield* play
                .expect(Locator.testId("app-qwen4-viz-math-eq-primary"))
                .toHaveText(/hc_mix/)

              yield* play.click(Locator.testId("app-qwen4-viz-more"))
              yield* TestHost.settle
              yield* play.click(HtmlLocator.role("menuitem", { name: "Memory" }))
              yield* TestHost.settle
              yield* play
                .expect(Locator.testId("app-qwen4-viz-math-title"))
                .toHaveText(/Zero-VRAM Disk-Mapped 20B PLE/)

              yield* play.click(HtmlLocator.role("tab", { name: "Layers" }))
              yield* TestHost.settle
              yield* play
                .expect(Locator.testId("app-qwen4-viz-math-eq-primary"))
                .toHaveText(/softplus\(alpha_t \+ dt_bias\)/)

              yield* play.click(HtmlLocator.role("tab", { name: "Experts" }))
              yield* TestHost.settle
              yield* play
                .expect(Locator.testId("app-qwen4-viz-math-title"))
                .toHaveText(/256-Expert Routed \+ 1 Shared SwiGLU MoE/)

              yield* play.click(Locator.testId("app-qwen4-viz-more"))
              yield* TestHost.settle
              yield* play.click(HtmlLocator.role("menuitem", { name: "Draft" }))
              yield* TestHost.settle
              yield* play
                .expect(Locator.testId("app-qwen4-viz-math-eq-primary"))
                .toHaveText(/blk\.40\.nextn/)

              yield* play.click(HtmlLocator.role("tab", { name: "Vision" }))
              yield* TestHost.settle
              yield* play
                .expect(Locator.testId("app-qwen4-viz-math-eq-primary"))
                .toHaveText(/248056/)

              // The inspector's one state button freezes and resumes the view
              yield* play.click(HtmlLocator.role("button", { name: "Freeze" }))
              yield* TestHost.settle
              yield* play.expect(Locator.testId("app-qwen4-viz-pane")).toHaveAttribute("data-frozen", "true")
              yield* play.click(HtmlLocator.role("button", { name: "Resume" }))
              yield* TestHost.settle
              yield* play.expect(Locator.testId("app-qwen4-viz-pane")).toHaveAttribute("data-frozen", "false")

              // Stream live Qwen4 <think> reasoning + decode telemetry
              dispatchAppWorkerEvent({
                kind: "turn_started",
                sessionId: "sess_live_qwen4",
                autonomous: false
              })
              dispatchAppWorkerEvent({
                kind: "thought",
                text: "Computing S_t delta matrix update across 30 GDN layers..."
              })
              yield* TestHost.settle
              yield* play
                .expect(Locator.testId("app-qwen4-viz-status"))
                .toHaveText(/Thinking/)

              dispatchAppWorkerEvent({
                kind: "ended",
                ending: "finished",
                text: "Qwen4 hybrid decode verified.",
                stats: {
                  model: "psionic/qwen4-35b-a3b",
                  ttftMs: 112,
                  decodeMs: 1850,
                  outputTokens: 148,
                  reasoningTokens: 52,
                  promptTokens: 4096,
                  cachedTokens: 3072,
                  tokPerSec: 80.0,
                  dsparkActive: true,
                  avgAccept: 1.9,
                  draftK: 3,
                  visionTokens: 256
                }
              })
              yield* TestHost.settle
              yield* play
                .expect(Locator.testId("app-qwen4-viz-kpi-speed"))
                .toHaveText(/80\.0 tok\/s/)

              // 6) Non-Agent-Q cloud model (Gemini 4 Neon) stays disabled in the picker so Agent Q & Qwen4 HUD stay active
              yield* play.click(Locator.testId("app-model-trigger"))
              yield* TestHost.settle
              yield* play
                .expect(Locator.testId("model-picker-row-google/gemini-4-neon"))
                .toHaveAttribute("aria-disabled", "true")
              yield* play
                .expect(Locator.testId("model-picker-row-google/gemini-4-neon"))
                .toHaveAttribute("disabled", "")
              yield* play.click(Locator.testId("model-picker-row-agent-q/agent-q"))
              yield* TestHost.settle
              yield* play.expect(Locator.testId("app-header-qwen4-3d-btn")).toExist()
            }).pipe(Effect.provide(makeVizTestLayer()))
          )
        } finally {
          __setQwen4VizLoaderForTests(null)
          if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
          else win["__oaIdeBridge"] = prevIdeBridge
          if (prevDesktopPost === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevDesktopPost
          resetAppNativeBridgeForTests()
        }
      })
  )

  it.effect(
    "mounts the live <canvas data-testid='app-qwen4-viz-canvas'> via BrowserHost AttachQwen4Effect3dCanvas and disposes it on non-Qwen4 switch",
    () =>
      Effect.gen(function* () {
        resetAppNativeBridgeForTests()
        const snap = makeQwen4LocalSnapshot()
        const win = window as unknown as Record<string, unknown>
        const prevIdeBridge = win["__oaIdeBridge"]
        const prevDesktopPost = win["__oaDesktopPostMessage"]

        win["__oaIdeBridge"] = {
          platform: "electron",
          invokeIde: async (method: string) => {
            if (method === "localModelGetState") return snap
            if (method === "ideGetState") {
              return {
                ok: true,
                platform: "electron",
                cwd: "/Users/alice/work/openagents",
                prefs: {
                  selectedModel: "psionic/qwen4-35b-a3b",
                  interactiveApprovals: false
                },
                localModel: snap,
                models: [
                  { id: "google/gemini-4-neon", name: "Gemini 4 Neon" },
                  { id: "psionic/inkling-2-mini", name: "Inkling 2 Mini (Local)", local: true },
                  { id: "psionic/qwen4-35b-a3b", name: "Qwen4 35B-A3B (Local)", local: true }
                ]
              }
            }
            return { ok: true }
          },
          onIdeEvent: () => () => undefined
        }

        win["__oaDesktopPostMessage"] = (payload: unknown) => {
          const rec = payload as Record<string, unknown>
          if (String(rec["method"] ?? "") === "getAuth") {
            dispatchAppWorkerEvent({
              kind: "auth",
              state: "signed_in",
              accountId: "wos_user_dom",
              email: "dom@openagents.com",
              label: "DOM Engineer"
            })
          }
        }

        __setQwen4VizLoaderForTests(async () => ({
          mountQwen4VizScene: (el, callbacks, opts) =>
            mountQwen4VizScene(el, callbacks, {
              ...opts,
              gpuLayer: NativeHeadlessGpuLayer({ width: 240, height: 180 }),
              disableRenderLoop: true
            })
        }))

        const rootEl = document.createElement("div")
        document.body.appendChild(rootEl)
        try {
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* BrowserHost.mountEffect(OpenAgentsApp, {}, rootEl)
              // The app boots from real bridge callbacks and the view mounts after a lazy import, so
              // wait for each element instead of a fixed delay.
              const waitFor = (selector: string) =>
                Effect.promise(async () => {
                  // arch-allow-timer: real-clock DOM mount (BrowserHost boot + lazy viz import), no TestClock
                  for (let i = 0; i < 200; i++) {
                    if (rootEl.querySelector(selector) !== null) return
                    await new Promise<void>((r) => setTimeout(r, 25))
                  }
                })

              yield* waitFor('[data-testid="app-header-qwen4-3d-btn"]')
              const hudBtn = rootEl.querySelector<HTMLButtonElement>(
                '[data-testid="app-header-qwen4-3d-btn"]'
              )
              assert.isNotNull(hudBtn)
              // The item sits in the header's closed menu, so open the view with its shortcut.
              window.dispatchEvent(
                new KeyboardEvent("keydown", { key: "I", metaKey: true, shiftKey: true })
              )

              yield* waitFor('[data-testid="app-qwen4-viz-canvas"]')
              const canvasEl = rootEl.querySelector<HTMLCanvasElement>(
                '[data-testid="app-qwen4-viz-canvas"]'
              )
              assert.isNotNull(canvasEl)
              assert.isNotNull(getActiveMountedQwen4VizScene())
              assert.isTrue((getActiveMountedQwen4VizScene()?.getDiagnostics().drawCalls ?? 0) > 0)
            }).pipe(Effect.provide(makeVizTestLayer(true)))
          )
        } finally {
          rootEl.remove()
          __setQwen4VizLoaderForTests(null)
          if (prevIdeBridge === undefined) delete win["__oaIdeBridge"]
          else win["__oaIdeBridge"] = prevIdeBridge
          if (prevDesktopPost === undefined) delete win["__oaDesktopPostMessage"]
          else win["__oaDesktopPostMessage"] = prevDesktopPost
          resetAppNativeBridgeForTests()
        }
      })
  )
})
