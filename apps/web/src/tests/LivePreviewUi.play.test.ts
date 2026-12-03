// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlPlay, ssr } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import { InspectorPane } from "../client/components/InspectorPane.ts"
import { renderMessageRow } from "../client/components/MessageRow.ts"
import {
  WorkspaceDiffQuery,
  WorkspaceFileQuery,
  WorkspaceTreeQuery
} from "../client/queries/WorkspaceQueries.ts"
import {
  buildHtmlRenderCsp,
  formatHtmlRenderBlock,
  type DiscoveredPreviewServer,
  type PreviewSessionSnapshot
} from "@openagentsinc/shared/preview.ts"
import { buildTaskWithComposerContext } from "@openagentsinc/shared/composer.ts"
import type { ChatMessage, ContextChipRecord, ImageAttachment } from "@openagentsinc/shared/wire.ts"
import { HtmlRenderFrame } from "@openagentsinc/ui/ai"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import {
  PreviewMiniPlayer,
  PreviewPane
} from "@openagentsinc/ui/workbench"

const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII="

const makePreviewSession = (
  overrides?: Partial<PreviewSessionSnapshot>
): PreviewSessionSnapshot => ({
  id: "prev_demo_1",
  sessionId: "sess_preview_ui",
  url: "http://localhost:3000/",
  title: "OpenAgents Demo App",
  status: "ready",
  canGoBack: true,
  canGoForward: false,
  viewport: {
    mode: "desktop",
    width: 1280,
    height: 800,
    rotated: false
  },
  controlOwner: "agent",
  controllerId: null,
  controlGeneration: 1,
  agentCursor: {
    x: 420,
    y: 260,
    phase: "click",
    label: "Clicking Save",
    sequence: 3,
    updatedAtMs: 1000
  },
  backend: "cdp",
  frame: {
    dataBase64: SAMPLE_PNG_BASE64,
    mimeType: "image/png",
    width: 1280,
    height: 800,
    seq: 4,
    timestampMs: 1000
  },
  consoleLogs: [
    { id: "c1", level: "log", text: "app mounted", timestampMs: 1000 },
    { id: "c2", level: "error", text: "Failed to load widget", timestampMs: 1001 }
  ],
  networkLogs: [
    { id: "n1", method: "GET", url: "http://localhost:3000/api/status", status: 200, timestampMs: 1000 }
  ],
  updatedAtMs: 1000,
  ...overrides
})

const SAMPLE_SERVERS: ReadonlyArray<DiscoveredPreviewServer> = [
  {
    port: 3000,
    host: "127.0.0.1",
    url: "http://127.0.0.1:3000",
    pid: 101,
    processName: "next-server",
    title: "Next Dev",
    protocol: "http",
    source: "local"
  },
  {
    port: 5173,
    host: "127.0.0.1",
    url: "http://127.0.0.1:5173",
    pid: 102,
    processName: "vite",
    title: "Vite App",
    protocol: "http",
    source: "local"
  },
  {
    port: 11434,
    host: "127.0.0.1",
    url: "http://127.0.0.1:11434",
    pid: 103,
    processName: "ollama",
    protocol: "http",
    source: "local"
  },
  {
    port: 5000,
    host: "127.0.0.1",
    url: "http://127.0.0.1:5000",
    pid: 104,
    processName: "ControlCenter",
    protocol: "http",
    source: "local"
  },
  {
    port: 51200,
    host: "127.0.0.1",
    url: "http://127.0.0.1:51200",
    pid: 105,
    processName: "language_server",
    protocol: "http",
    source: "local"
  }
]

describe("WP-4.1 Monochrome PreviewPane, Element Picker -> Composer ContextChip & Inline HtmlRenderFrame UI (#35)", () => {
  it.effect("switches viewports, rotates dimensions, toggles Take/Release control, shows Agent Cursor, and attaches Element Picker + Region/Stroke ContextChips into OAComposer", () =>
    Effect.gen(function*() {
      const submittedPayloads: Array<{
        readonly prompt: string
        readonly attachments: ReadonlyArray<ImageAttachment>
        readonly chips: ReadonlyArray<ContextChipRecord>
      }> = []

      const HarnessMessage = UiSchema.TaggedEnum({
        ComposerSubmitted: {
          prompt: Schema.String,
          attachmentCount: Schema.Number
        }
      })

      const Harness = Html.component({
        name: "PreviewComposerHarness",
        props: Schema.Struct({}),
        model: Schema.Struct({ lastPrompt: Schema.String, lastAttachments: Schema.Number }),
        message: HarnessMessage
      }).make({
        init: () => ({ lastPrompt: "", lastAttachments: 0 }),
        update: {
          ComposerSubmitted: ($, { prompt, attachmentCount }) =>
            $.evolve({ lastPrompt: prompt, lastAttachments: attachmentCount })
        },
        view: (h, model) =>
          h.div.class("flex flex-col gap-4").children(
            PreviewPane(h, {
              key: "test-preview-pane",
              props: {
                sessionId: "sess_preview_ui",
                disableAutoFetch: true,
                initialServers: [...SAMPLE_SERVERS],
                initialSession: makePreviewSession()
              }
            }),
            OAComposer(h, {
              key: "test-composer",
              props: {
                running: false
              },
              onEmit: {
                Submitted: ({ prompt, attachments, chips }) => {
                  submittedPayloads.push({ prompt, attachments, chips: chips ?? [] })
                  return HarnessMessage.ComposerSubmitted({
                    prompt,
                    attachmentCount: attachments.length
                  })
                },
                ChangedDraft: () => undefined,
                Stopped: () => undefined,
                ChangedModel: () => undefined,
                ChangedEffort: () => undefined,
                ChangedRuntimeMode: () => undefined,
                ChangedDispatchMode: () => undefined,
                RequestedSendQueuedNow: () => undefined,
                RequestedRemoveQueued: () => undefined,
                SavedQueuedEdit: () => undefined,
                ExecutedSlashCommand: () => undefined,
                UpdatedStashEntries: () => undefined,
                RequestedOpenEnvironments: () => undefined,
                RequestedIngestUrl: () => undefined,
                ToggledDictation: () => undefined,
                ToggledLiveVoice: () => undefined,
                StoppedVoice: () => undefined,
                SubmittedMultiModel: () => undefined,
                RequestedTargetHandoff: () => undefined
              }
            }),
            h.div
              .attrs({ "data-testid": "submitted-summary" })
              .children(`${model.lastAttachments}:${model.lastPrompt}`)
          )
      })

      const play = yield* HtmlPlay.make(Harness, {})
      yield* TestClock.adjust("20 millis")

      // 1. Compact URL-bar Servers dropdown filters noisy system ports by default
      yield* play.expect(Locator.testId("preview-servers-trigger")).toHaveText(/Servers \(2\)/)
      yield* play.expect(Locator.testId("preview-servers-menu")).toBeAbsent()
      yield* play.click(Locator.testId("preview-servers-trigger"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-servers-menu")).toExist()
      yield* play.expect(Locator.testId("preview-server-3000")).toExist()
      yield* play.expect(Locator.testId("preview-server-5173")).toExist()
      yield* play.expect(Locator.testId("preview-server-11434")).toBeAbsent()
      yield* play.expect(Locator.testId("preview-server-5000")).toBeAbsent()

      // Expanding "Show all system ports (3)" reveals hidden system/daemon ports
      yield* play
        .expect(Locator.testId("preview-show-system-ports-toggle"))
        .toHaveText(/Show all system ports \(3\)/)
      yield* play.click(Locator.testId("preview-show-system-ports-toggle"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-system-ports-list")).toExist()
      yield* play.expect(Locator.testId("preview-server-11434")).toExist()
      yield* play.expect(Locator.testId("preview-server-5000")).toExist()

      // Selecting a dev server navigates and closes the dropdown
      yield* play.click(Locator.testId("preview-server-5173"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-servers-menu")).toBeAbsent()

      // 2. Visible Agent Cursor renders with click phase
      yield* play.expect(Locator.testId("agent-browser-cursor")).toHaveText(/Clicking Save/)

      // 3. Viewport preset switcher & rotation
      yield* play.expect(Locator.testId("preview-viewport-dims")).toHaveText("1280 × 800")
      yield* play.click(Locator.testId("preview-viewport-mobile"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-viewport-dims")).toHaveText("390 × 844")
      yield* play.click(Locator.testId("preview-rotate-btn"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-viewport-dims")).toHaveText("844 × 390")
      yield* play.click(Locator.testId("preview-viewport-tablet"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-viewport-dims")).toHaveText("768 × 1024")

      // 4. Take control / Release control handoff
      yield* play.expect(Locator.testId("preview-control-status")).toHaveText("Agent controlling")
      yield* play.expect(Locator.testId("preview-control-toggle")).toHaveText(/Take control/)
      yield* play.click(Locator.testId("preview-control-toggle"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-control-status")).toHaveText("You have control")
      yield* play.expect(Locator.testId("preview-control-toggle")).toHaveText(/Release control/)
      yield* play.click(Locator.testId("preview-control-toggle"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-control-status")).toHaveText("Agent controlling")

      // 5. Console & Network drawer toggles
      yield* play.click(Locator.testId("preview-drawer-console"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-console-list")).toHaveText(/Failed to load widget/)
      yield* play.click(Locator.testId("preview-drawer-network"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-network-list")).toHaveText(/\/api\/status/)

      // 6. Element Picker -> pick element on stage -> note -> Attach to Composer -> ContextChip pill -> Submit
      yield* play.click(Locator.testId("preview-pick-toggle"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-annotation-bar")).toExist()
      yield* play.click(Locator.testId("preview-stage"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-picked-highlight")).toExist()
      yield* play.type(Locator.testId("preview-annotation-note"), "Tighten button spacing")
      yield* play.click(Locator.testId("preview-attach-chip-btn"))
      yield* TestClock.adjust("20 millis")

      // ContextChip appears in OAComposer!
      yield* play.expect(Locator.testId("composer-context-chip")).toExist()
      yield* play.type(Locator.testId("oa-composer-textarea"), "Apply this monochrome style")
      yield* play.click(Locator.testId("oa-send-btn"))
      yield* TestClock.adjust("20 millis")

      assert.strictEqual(submittedPayloads.length, 1)
      const submitted = submittedPayloads[0]!
      assert.strictEqual(submitted.prompt, "Apply this monochrome style")
      assert.strictEqual(submitted.chips.length, 1)
      assert.strictEqual(submitted.chips[0]!.kind, "preview-element")
      assert.strictEqual(submitted.chips[0]!.meta?.["note"], "Tighten button spacing")
      assert.isDefined(submitted.chips[0]!.refId)
      const enrichedTask = buildTaskWithComposerContext({
        prompt: submitted.prompt,
        contextChips: submitted.chips
      })
      assert.include(enrichedTask, "[Attached Preview Context]")
      assert.include(enrichedTask, "Selector:")
      assert.include(enrichedTask, "Tighten button spacing")
      assert.include(enrichedTask, "Apply this monochrome style")
      assert.strictEqual(submitted.attachments.length, 1)
      assert.strictEqual(submitted.attachments[0]!.mimeType, "image/png")

      // 7. Region & Stroke annotation modes draw overlays and attach a region ContextChip
      yield* play.click(Locator.testId("preview-annotate-toggle"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-mode-region")).toExist()
      yield* play.fire(Locator.testId("preview-stage"), "pointerdown", {})
      yield* play.fire(Locator.testId("preview-stage"), "pointermove", {})
      yield* play.fire(Locator.testId("preview-stage"), "pointerup", {})
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-region-overlay")).toExist()

      yield* play.click(Locator.testId("preview-mode-stroke"))
      yield* TestClock.adjust("20 millis")
      yield* play.fire(Locator.testId("preview-stage"), "pointerdown", {})
      yield* play.fire(Locator.testId("preview-stage"), "pointermove", {})
      yield* play.fire(Locator.testId("preview-stage"), "pointerup", {})
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("preview-stroke-overlay")).toExist()
      yield* play.click(Locator.testId("preview-attach-chip-btn"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("composer-context-chip")).toExist()
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("renders inline HtmlRenderFrame inside MessageRow with strict sandbox/CSP and fullscreen zoom dialog", () =>
    Effect.gen(function*() {
      const artifact = {
        id: "hr_ui_1",
        title: "Architecture Diagram",
        html: '<div id="diagram"><h2>Gateway</h2><svg width="80" height="40"><rect width="80" height="40"/></svg></div>',
        height: 260,
        verified: true,
        verifiedBy: "chromium" as const,
        consoleErrors: [],
        inlinedAssets: 0,
        csp: buildHtmlRenderCsp(),
        createdAtMs: 1000
      }

      const assistantMsg: ChatMessage = {
        id: "msg_visual_1",
        role: "assistant",
        turn: 1,
        thinking: "",
        text: `Here is the live architecture:\n\n${formatHtmlRenderBlock(artifact)}`,
        tools: [],
        ending: "finished",
        streaming: false
      }

      const RowHarness = Html.component({
        name: "MessageRowHtmlRenderHarness",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: Schema.Never
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => renderMessageRow(h, assistantMsg, { theme: "dark" })
      })

      // 1. SSR verification of strict iframe sandboxing (NEVER allow-same-origin) & CSP srcdoc
      const rendered = yield* ssr(RowHarness, {})
      assert.include(rendered.html, 'sandbox="allow-scripts"')
      assert.notInclude(rendered.html, "allow-same-origin")
      assert.include(rendered.html, 'referrerpolicy="no-referrer"')
      assert.include(rendered.html, "default-src")
      assert.include(rendered.html, "connect-src")
      assert.include(rendered.html, "--bg-surface:#09090a")
      assert.include(rendered.html, "Gateway")
      assert.notInclude(rendered.html, "openagents-html-render")

      // 2. Interactive TestHost Play check: header, fullscreen Dialog, and zoom controls
      const play = yield* HtmlPlay.make(RowHarness, {})
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("html-render-frame")).toExist()
      yield* play.expect(Locator.testId("html-render-title")).toHaveText("Architecture Diagram")
      yield* play.expect(Locator.testId("html-render-status")).toHaveText("verified")

      yield* play.click(Locator.testId("html-render-fullscreen-btn"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("html-render-dialog")).toExist()
      yield* play.expect(Locator.testId("html-render-zoom-reset")).toHaveText("100%")
      yield* play.click(Locator.testId("html-render-zoom-in"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("html-render-zoom-reset")).toHaveText("125%")
      yield* play.click(Locator.testId("html-render-zoom-reset"))
      yield* TestClock.adjust("20 millis")
      yield* play.expect(Locator.testId("html-render-zoom-reset")).toHaveText("100%")

      // 3. Standalone HtmlRenderFrame light theme check
      const lightRendered = yield* ssr(HtmlRenderFrame, {
        artifact,
        theme: "light",
        testId: "html-render-light"
      })
      assert.include(lightRendered.html, "--bg-surface:#ffffff")
      assert.include(lightRendered.html, 'sandbox="allow-scripts"')
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("renders Preview tab in InspectorPane and Floating PreviewMiniPlayer controls", () =>
    Effect.gen(function*() {
      const inspectorPlay = yield* HtmlPlay.make(InspectorPane, {
        sessionId: "",
        activeTab: "preview",
        snapshot: null
      })
      yield* TestClock.adjust("20 millis")
      yield* inspectorPlay.expect(Locator.testId("tab-preview")).toExist()
      yield* inspectorPlay.expect(Locator.testId("preview-pane")).toExist()

      let expanded = false
      let closed = false
      let toggledControl = false

      const MiniHarness = Html.component({
        name: "MiniPlayerHarness",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: Schema.Never
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) =>
          PreviewMiniPlayer(h, {
            key: "mini-player-test",
            props: { session: makePreviewSession() },
            onEmit: {
              RequestedExpand: () => {
                expanded = true
                return undefined
              },
              RequestedClose: () => {
                closed = true
                return undefined
              },
              RequestedToggleControl: () => {
                toggledControl = true
                return undefined
              }
            }
          })
      })

      const miniPlay = yield* HtmlPlay.make(MiniHarness, {})
      yield* TestClock.adjust("20 millis")
      yield* miniPlay.expect(Locator.testId("preview-mini-player")).toExist()
      yield* miniPlay.expect(Locator.testId("mini-player-agent-cursor")).toExist()
      yield* miniPlay.click(Locator.testId("mini-player-control-btn"))
      yield* miniPlay.click(Locator.testId("mini-player-expand-btn"))
      yield* miniPlay.click(Locator.testId("mini-player-close-btn"))
      yield* TestClock.adjust("20 millis")

      assert.isTrue(toggledControl)
      assert.isTrue(expanded)
      assert.isTrue(closed)
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestHost.layer(),
          WorkspaceDiffQuery.toLayer(() =>
            Effect.succeed({ cwd: "/tmp", isGitRepo: false, branch: "", clean: true, files: [], rawDiff: "" })
          ),
          WorkspaceTreeQuery.toLayer(() => Effect.succeed({ cwd: "/tmp", dir: "", entries: [] })),
          WorkspaceFileQuery.toLayer(() =>
            Effect.succeed({ path: "a.ts", content: "", bytes: 0, language: "ts", truncated: false })
          )
        )
      )
    )
  )
})
