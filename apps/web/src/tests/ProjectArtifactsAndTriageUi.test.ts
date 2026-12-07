// @vitest-environment happy-dom
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay, HtmlScene } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import {
  detectArtifactInteractiveHtml,
  isImageLibraryItem,
  isPdfLibraryItem,
  ProjectArtifactViewer,
  ProjectArtifactViewerEvents
} from "@openagentsinc/ui/workbench"
import {
  extractQuickAnswerOptions,
  ProjectTriage
} from "@openagentsinc/ui/workbench"
import type {
  ProjectLibraryItem,
  ProjectPullRequest,
  ProjectThreadSummary
} from "@openagentsinc/shared/teams-projects.ts"
import {
  McpAppFrame,
  McpAppFrameEvents
} from "@openagentsinc/ui/ai"

const makeLibraryItem = (overrides?: Partial<ProjectLibraryItem>): ProjectLibraryItem => ({
  id: "lib_item_1",
  projectId: "prj_demo",
  kind: "artifact",
  folder: "Artifacts",
  title: "Architecture Plan.md",
  mimeType: "text/markdown",
  content: "# Architecture Plan\n\nAll services are cleanly isolated.",
  summary: "Architecture overview",
  sourceConversationId: "thr_source_1",
  storageId: null,
  byteLength: null,
  fileName: null,
  pinned: false,
  comments: [
    {
      id: "cmt_1",
      authorLabel: "Alice",
      text: "Initial review looks good.",
      createdAtMs: 1_750_000_000_000
    }
  ],
  createdByAccountId: "acct_alice",
  createdAtMs: 1_750_000_000_000,
  updatedAtMs: 1_750_000_001_000,
  ...overrides
})

const makePr = (overrides?: Partial<ProjectPullRequest>): ProjectPullRequest => ({
  id: "pr_42",
  projectId: "prj_demo",
  conversationId: "thr_review",
  repoSlug: "OpenAgentsInc/openagents.com",
  prNumber: 42,
  title: "Ship interactive artifact viewer",
  url: "https://github.com/OpenAgentsInc/openagents.com/pull/42",
  branchName: "oa/artifact-viewer",
  status: "open",
  additions: 128,
  deletions: 14,
  ciPassed: 3,
  ciInProgress: 0,
  ciFailed: 0,
  autoFixCi: true,
  autoMerge: false,
  createdAtMs: 1_750_000_000_000,
  updatedAtMs: 1_750_000_001_000,
  ...overrides
})

const makeThread = (overrides?: Partial<ProjectThreadSummary>): ProjectThreadSummary => ({
  conversationId: "thr_wait_1",
  projectId: "prj_demo",
  teamId: null,
  title: "Configure webhook retries",
  branchName: "oa/webhook-retries",
  executionTarget: "cloud",
  desktopHostId: null,
  triageState: "waiting_on_user",
  triageSummary: "Waiting on retry policy confirmation",
  blockedQuestion: "Pick a variant: A, B, C",
  progressDone: 1,
  progressTotal: 3,
  model: "google/gemini-4-neon",
  effort: "medium",
  artifactCount: 1,
  unread: true,
  prs: [],
  createdAtMs: 1_750_000_000_000,
  updatedAtMs: 1_750_000_002_000,
  ...overrides
})

describe("ProjectArtifactViewer helpers & component", () => {
  it("detectArtifactInteractiveHtml classifies html, mcp-app, svg, embedded markdown fences, and plain markdown", () => {
    const htmlItem = makeLibraryItem({
      title: "Interactive Chart.html",
      mimeType: "text/html",
      content: "<!doctype html><html><body><h1>Live Chart</h1></body></html>"
    })
    expect(detectArtifactInteractiveHtml(htmlItem)).toEqual({
      html: htmlItem.content,
      kind: "html"
    })

    const mcpAppItem = makeLibraryItem({
      title: "Control Plane App",
      mimeType: "text/html;profile=mcp-app",
      content: "<html><body><button>Inspect</button></body></html>"
    })
    expect(detectArtifactInteractiveHtml(mcpAppItem)).toEqual({
      html: mcpAppItem.content,
      kind: "mcp-app"
    })

    const svgItem = makeLibraryItem({
      title: "System Diagram.svg",
      mimeType: "image/svg+xml",
      content: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" /></svg>'
    })
    const svgDetected = detectArtifactInteractiveHtml(svgItem)
    expect(svgDetected?.kind).toBe("svg")
    expect(svgDetected?.html).toContain("<!doctype html>")
    expect(svgDetected?.html).toContain('<svg viewBox="0 0 100 100">')

    const embeddedHtmlMd = makeLibraryItem({
      title: "Mockup Notes.md",
      mimeType: "text/markdown",
      content: [
        "# Pricing Mockup",
        "",
        "```html artifact",
        "<section><h2>Interactive Pricing</h2></section>",
        "```",
        "",
        "Notes below the preview."
      ].join("\n")
    })
    expect(detectArtifactInteractiveHtml(embeddedHtmlMd)).toEqual({
      html: "<section><h2>Interactive Pricing</h2></section>",
      kind: "html"
    })

    const embeddedMcpMd = makeLibraryItem({
      title: "Widget Doc.md",
      mimeType: "text/markdown",
      content: "# Widget\n\n```mcp-app\n<div>MCP App Body</div>\n```"
    })
    expect(detectArtifactInteractiveHtml(embeddedMcpMd)).toEqual({
      html: "<div>MCP App Body</div>",
      kind: "mcp-app"
    })

    const plainMarkdown = makeLibraryItem({
      title: "README.md",
      mimeType: "text/markdown",
      content: "# Overview\n\n```html\n<div>Regular code example only</div>\n```"
    })
    expect(detectArtifactInteractiveHtml(plainMarkdown)).toBeNull()
  })

  it("isImageLibraryItem matches supported raster image MIME types only when storageId is present", () => {
    expect(
      isImageLibraryItem(
        makeLibraryItem({ mimeType: "image/png", storageId: "stor_png_1" })
      )
    ).toBe(true)
    expect(
      isImageLibraryItem(
        makeLibraryItem({ mimeType: "image/jpeg", storageId: "stor_jpg_1" })
      )
    ).toBe(true)
    expect(
      isImageLibraryItem(
        makeLibraryItem({ mimeType: "image/webp", storageId: "stor_webp_1" })
      )
    ).toBe(true)
    expect(
      isImageLibraryItem(
        makeLibraryItem({ mimeType: "image/gif", storageId: "stor_gif_1" })
      )
    ).toBe(true)
    expect(
      isImageLibraryItem(makeLibraryItem({ mimeType: "image/png", storageId: null }))
    ).toBe(false)
    expect(
      isImageLibraryItem(
        makeLibraryItem({ mimeType: "image/svg+xml", storageId: "stor_svg_1" })
      )
    ).toBe(false)
    expect(
      isImageLibraryItem(
        makeLibraryItem({ mimeType: "application/pdf", storageId: "stor_pdf_1" })
      )
    ).toBe(false)
    expect(
      isPdfLibraryItem(
        makeLibraryItem({ mimeType: "application/pdf", storageId: "stor_pdf_1" })
      )
    ).toBe(true)
    expect(
      isPdfLibraryItem(makeLibraryItem({ mimeType: "application/pdf", storageId: null }))
    ).toBe(false)
  })

  it.effect(
    "renders inline PDF iframe preview and toggles cleanly to Extracted Text in ProjectArtifactViewer",
    () =>
      Effect.gen(function*() {
        const pdfItem = makeLibraryItem({
          id: "lib_pdf_1",
          title: "board_dec1.pdf",
          mimeType: "application/pdf",
          storageId: "stor_pdf_board",
          content: "--- Page 1 ---\nGraphene Grotto Architecture Board"
        })

        const PdfHarness = Html.component({
          name: "ArtifactViewerPdfHarness",
          model: Schema.Struct({ ok: Schema.Boolean }),
          message: UiSchema.TaggedEnum({ Noop: {} }),
          restore: false
        }).make({
          init: () => ({ ok: true }),
          update: { Noop: ($) => $.model },
          view: (h) =>
            ProjectArtifactViewer(h, {
              props: { projectId: "prj_demo", item: pdfItem },
              onEmit: {
                RequestedClose: () => undefined,
                RequestedOpenSourceThread: () => undefined,
                SubmittedComment: () => undefined,
                RequestedMcpAppMessage: () => undefined
              }
            })
        })

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(PdfHarness, {})
          yield* play.expect(Locator.testId("artifact-viewer-pdf")).toExist()
          yield* play.expect(Locator.testId("artifact-viewer-mode-toggle")).toExist()
          yield* play.expect(Locator.testId("artifact-viewer-download-link")).toExist()
          yield* play.click(Locator.text("Extracted Text"))
          yield* play.expect(Locator.testId("artifact-viewer-pdf")).toBeAbsent()
          yield* play.expect(Locator.text("Graphene Grotto Architecture Board")).toExist()
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "renders sandboxed McpAppFrame for HTML artifacts, switches to Source cleanly, and emits comments & source thread events",
    () =>
      Effect.gen(function*() {
        const htmlItem = makeLibraryItem({
          id: "lib_html_1",
          title: "Interactive Dashboard.html",
          mimeType: "text/html",
          content: "<!doctype html><html><body><h1>Live Metrics</h1></body></html>",
          sourceConversationId: "thr_metrics_9"
        })

        const emitted: Array<{
          readonly _tag: string
          readonly itemId?: string
          readonly text?: string
          readonly conversationId?: string
        }> = []

        const HarnessMessage = UiSchema.TaggedEnum({
          ClosedViewer: {},
          OpenedSourceThread: { conversationId: Schema.String },
          PostedComment: { itemId: Schema.String, text: Schema.String },
          ForwardedAppMessage: { text: Schema.String }
        })

        const Harness = Html.component({
          name: "ArtifactViewerHtmlHarness",
          model: Schema.Struct({ count: Schema.Number }),
          message: HarnessMessage,
          restore: false
        }).make({
          init: () => ({ count: 0 }),
          update: {
            ClosedViewer: ($) => {
              emitted.push({ _tag: "RequestedClose" })
              return $.evolve({ count: (n) => n + 1 })
            },
            OpenedSourceThread: ($, { conversationId }) => {
              emitted.push({ _tag: "RequestedOpenSourceThread", conversationId })
              return $.evolve({ count: (n) => n + 1 })
            },
            PostedComment: ($, { itemId, text }) => {
              emitted.push({ _tag: "SubmittedComment", itemId, text })
              return $.evolve({ count: (n) => n + 1 })
            },
            ForwardedAppMessage: ($, { text }) => {
              emitted.push({ _tag: "RequestedMcpAppMessage", text })
              return $.evolve({ count: (n) => n + 1 })
            }
          },
          view: (h) =>
            ProjectArtifactViewer(h, {
              props: {
                projectId: "prj_demo",
                item: htmlItem
              },
              onEmit: {
                RequestedClose: () => HarnessMessage.ClosedViewer(),
                RequestedOpenSourceThread: ({ conversationId }) =>
                  HarnessMessage.OpenedSourceThread({ conversationId }),
                SubmittedComment: ({ itemId, text }) =>
                  HarnessMessage.PostedComment({ itemId, text }),
                RequestedMcpAppMessage: ({ text }) =>
                  HarnessMessage.ForwardedAppMessage({ text })
              }
            })
        })

        // 1. HtmlPlay interaction: Preview -> Source -> Comment -> View source thread -> Close
        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(Harness, {})
          yield* play.expect(Locator.testId("artifact-viewer-dialog")).toExist()
          yield* play.expect(Locator.testId("artifact-viewer-mcp-app")).toExist()
          yield* play.expect(Locator.testId("artifact-viewer-mode-toggle")).toExist()

          // Switch to Source tab
          yield* play.click(Locator.text("Source"))
          yield* play.expect(Locator.testId("artifact-viewer-mcp-app")).toBeAbsent()
          yield* play.expect(Locator.testId("artifact-viewer-markdown")).toExist()
          yield* play.expect(Locator.text("Live Metrics")).toExist()

          // Switch back to Preview tab
          yield* play.click(Locator.text("Preview"))
          yield* play.expect(Locator.testId("artifact-viewer-mcp-app")).toExist()

          // Submit a comment
          yield* play.type(Locator.testId("artifact-comment-input"), "Looks awesome!")
          yield* play.click(Locator.testId("artifact-comment-submit-btn"))
          expect(emitted).toContainEqual({
            _tag: "SubmittedComment",
            itemId: "lib_html_1",
            text: "Looks awesome!"
          })

          // Open source thread
          yield* play.click(Locator.testId("artifact-viewer-source-thread-btn"))
          expect(emitted).toContainEqual({
            _tag: "RequestedOpenSourceThread",
            conversationId: "thr_metrics_9"
          })

          // Close dialog
          yield* play.click(Locator.testId("oa-dialog-close-btn"))
          expect(emitted).toContainEqual({ _tag: "RequestedClose" })
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))

        // 2. Verify strict iframe sandbox attributes via SSR
        const rendered = yield* HtmlServer.renderToHtml(ProjectArtifactViewer, {
          projectId: "prj_demo",
          item: htmlItem
        })
        expect(rendered.html).toContain('sandbox="allow-scripts"')
        expect(rendered.html).not.toContain("allow-same-origin")
        expect(rendered.html).toContain("Content-Security-Policy")

        // 3. Verify McpAppFrame SentAppMessage forwards to RequestedMcpAppMessage via HtmlScene
        const scene = yield* HtmlScene.make(ProjectArtifactViewer, {
          projectId: "prj_demo",
          item: htmlItem
        })
        scene
          .childEmit(
            McpAppFrame,
            `artifact-mcp-app-${htmlItem.id}`,
            McpAppFrameEvents.SentAppMessage({ text: "Approve chart layout" })
          )
          .emitted(
            ProjectArtifactViewerEvents.RequestedMcpAppMessage({
              text: "Approve chart layout"
            })
          )
      })
  )

  it.effect(
    "renders image preview and blob download link for uploaded PNG with storageId",
    () =>
      Effect.gen(function*() {
        const pngItem = makeLibraryItem({
          id: "lib_img_7",
          kind: "upload",
          folder: "Uploads",
          title: "architecture-diagram.png",
          mimeType: "image/png",
          content: "",
          storageId: "stor_img_7",
          fileName: "architecture-diagram.png",
          byteLength: 42_000,
          sourceConversationId: null
        })

        const Harness = Html.component({
          name: "ArtifactViewerImageHarness",
          model: Schema.Struct({}),
          message: Schema.Never,
          restore: false
        }).make({
          init: () => ({}),
          update: {},
          view: (h) =>
            ProjectArtifactViewer(h, {
              props: {
                projectId: "prj_alpha/1",
                item: pngItem
              },
              onEmit: {
                RequestedClose: () => undefined,
                RequestedOpenSourceThread: () => undefined,
                SubmittedComment: () => undefined,
                RequestedMcpAppMessage: () => undefined
              }
            })
        })

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(Harness, {})
          yield* play.expect(Locator.testId("artifact-viewer-dialog")).toExist()
          yield* play.expect(Locator.testId("artifact-viewer-image")).toExist()
          yield* play.expect(Locator.testId("artifact-viewer-download-link")).toExist()
          yield* play.expect(Locator.testId("artifact-viewer-mcp-app")).toBeAbsent()
          yield* play.expect(Locator.testId("artifact-viewer-source-thread-btn")).toBeAbsent()
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))

        const rendered = yield* HtmlServer.renderToHtml(ProjectArtifactViewer, {
          projectId: "prj_alpha/1",
          item: pngItem
        })
        const expectedUrl = "/api/projects/prj_alpha%2F1/library/lib_img_7/blob"
        expect(rendered.html).toContain(`src="${expectedUrl}"`)
        expect(rendered.html).toContain(`href="${expectedUrl}"`)
        expect(rendered.html).toContain('target="_blank"')
      })
  )

  it.effect(
    "renders embedded markdown artifact fence in Preview via McpAppFrame and preserves full markdown in Source",
    () =>
      Effect.gen(function*() {
        const embeddedItem = makeLibraryItem({
          id: "lib_embedded_3",
          title: "Pricing Mockup.md",
          mimeType: "text/markdown",
          content: [
            "# Pricing Mockup",
            "",
            "```html artifact",
            "<main><h2>Interactive Tiers</h2></main>",
            "```",
            "",
            "Full markdown notes preserved in Source mode."
          ].join("\n"),
          storageId: "stor_md_3",
          fileName: "pricing-mockup.md"
        })

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(ProjectArtifactViewer, {
            projectId: "prj_demo",
            item: embeddedItem
          })
          yield* play.expect(Locator.testId("artifact-viewer-mcp-app")).toExist()
          yield* play.expect(Locator.testId("artifact-viewer-download-link")).toExist()

          yield* play.click(Locator.text("Source"))
          yield* play.expect(Locator.testId("artifact-viewer-mcp-app")).toBeAbsent()
          yield* play.expect(Locator.text("Full markdown notes preserved in Source mode.")).toExist()
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      })
  )
})

describe("ProjectTriage helpers & component", () => {
  it("extractQuickAnswerOptions parses inline choices, numbered options, yes/no prompts, and rejects non-choice text", () => {
    expect(extractQuickAnswerOptions("Pick a variant: A, B, C")).toEqual(["A", "B", "C"])

    expect(
      extractQuickAnswerOptions("Choose option 1) Stripe, 2) Paddle, 3) Manual")
    ).toEqual(["Stripe", "Paddle", "Manual"])

    expect(extractQuickAnswerOptions("Should we use Option A or Option B?")).toEqual([
      "Option A",
      "Option B"
    ])

    expect(extractQuickAnswerOptions("Should failed webhooks retry?")).toEqual([
      "Yes, proceed",
      "No, hold off"
    ])

    expect(extractQuickAnswerOptions("Do you want to enable auto-merge?")).toEqual([
      "Yes, proceed",
      "No, hold off"
    ])

    expect(extractQuickAnswerOptions("Confirm deploying to production?")).toEqual([
      "Yes, proceed",
      "No, hold off"
    ])

    // Caps at 4 options and max 40 chars each
    const capped = extractQuickAnswerOptions(
      "1) First very long option description that exceeds forty characters easily, 2) Beta, 3) Gamma, 4) Delta, 5) Epsilon"
    )
    expect(capped.length).toBe(4)
    for (const opt of capped) {
      expect(opt.length).toBeLessThanOrEqual(40)
    }

    // Non-choice text returns empty array
    expect(
      extractQuickAnswerOptions("Please share the staging webhook signing secret.")
    ).toEqual([])
    expect(extractQuickAnswerOptions("Waiting for API credentials.")).toEqual([])
    expect(extractQuickAnswerOptions(null)).toEqual([])
    expect(extractQuickAnswerOptions(undefined)).toEqual([])
    expect(extractQuickAnswerOptions("   ")).toEqual([])
  })

  it.effect(
    "emits SubmittedQuickAnswer from option pills and custom reply, SelectedThread on Open, and ClickedMergePr on ready_for_review cards",
    () =>
      Effect.gen(function*() {
        const waitingThread = makeThread({
          conversationId: "thr_wait_1",
          title: "Pick billing provider",
          triageState: "waiting_on_user",
          blockedQuestion: "Choose option 1) Stripe, 2) Paddle, 3) Manual",
          executionTarget: "cloud"
        })

        const reviewPr = makePr({
          id: "pr_ready_42",
          conversationId: "thr_ready_2",
          prNumber: 42,
          status: "approved",
          additions: 128,
          deletions: 14
        })

        const reviewThread = makeThread({
          conversationId: "thr_ready_2",
          title: "Desktop relay sync",
          branchName: "oa/desktop-sync",
          triageState: "ready_for_review",
          triageSummary: "PR #42 approved and ready to merge",
          blockedQuestion: null,
          executionTarget: "desktop",
          desktopHostId: "host_mbp",
          progressDone: 3,
          progressTotal: 3,
          unread: false,
          prs: [reviewPr]
        })

        const emitted: Array<{
          readonly _tag: string
          readonly conversationId?: string
          readonly answer?: string
          readonly prId?: string
        }> = []

        const HarnessMessage = UiSchema.TaggedEnum({
          PickedThread: { conversationId: Schema.String },
          AnsweredQuick: { conversationId: Schema.String, answer: Schema.String },
          MergedPr: { prId: Schema.String }
        })

        const Harness = Html.component({
          name: "ProjectTriageHarness",
          model: Schema.Struct({ eventsCount: Schema.Number }),
          message: HarnessMessage,
          restore: false
        }).make({
          init: () => ({ eventsCount: 0 }),
          update: {
            PickedThread: ($, { conversationId }) => {
              emitted.push({ _tag: "SelectedThread", conversationId })
              return $.evolve({ eventsCount: (n) => n + 1 })
            },
            AnsweredQuick: ($, { conversationId, answer }) => {
              emitted.push({ _tag: "SubmittedQuickAnswer", conversationId, answer })
              return $.evolve({ eventsCount: (n) => n + 1 })
            },
            MergedPr: ($, { prId }) => {
              emitted.push({ _tag: "ClickedMergePr", prId })
              return $.evolve({ eventsCount: (n) => n + 1 })
            }
          },
          view: (h) =>
            h.div.children(
              ProjectTriage(h, {
                key: "triage",
                props: {
                  projectName: "Billing",
                  threads: [waitingThread, reviewThread]
                },
                onEmit: {
                  SelectedThread: ({ conversationId }) =>
                    HarnessMessage.PickedThread({ conversationId }),
                  SubmittedQuickAnswer: ({ conversationId, answer }) =>
                    HarnessMessage.AnsweredQuick({ conversationId, answer }),
                  ClickedMergePr: ({ prId }) => HarnessMessage.MergedPr({ prId }),
                  RequestedSettleThread: () => undefined,
                  RequestedSnoozeThread: () => undefined,
                  RequestedUnsnoozeThread: () => undefined
                }
              })
            )
        })

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(Harness, {})

          const rowMain = (id: string) =>
            Locator.inside(
              Locator.testId(`overview-thread-card-${id}`),
              Locator.className("oa-row-main")
            )
          const cardAction = (id: string) =>
            Locator.inside(
              Locator.testId(`triage-inspector-card-${id}`),
              Locator.className("oa-inspector-card-action")
            )

          // 1. Threads are ring rows. Nothing is inspected until a row is selected.
          yield* play.expect(Locator.testId("overview-thread-card-thr_wait_1")).toExist()
          yield* play.expect(Locator.testId("triage-inspector-thr_wait_1")).toBeAbsent()
          yield* play.expect(Locator.testId("triage-quick-opt-thr_wait_1-0")).toBeAbsent()

          // Selecting the waiting thread shows its question, option buttons and one Open button.
          yield* play.click(rowMain("thr_wait_1"))
          yield* play.expect(Locator.testId("triage-inspector-thr_wait_1")).toExist()
          yield* play.expect(Locator.testId("triage-quick-opt-thr_wait_1-0")).toExist()
          yield* play.expect(Locator.testId("triage-quick-opt-thr_wait_1-1")).toExist()
          yield* play.expect(Locator.testId("triage-quick-opt-thr_wait_1-2")).toExist()
          yield* play.expect(
            Locator.inside(Locator.testId("triage-inspector-thr_wait_1"), Locator.text("Desktop"))
          ).toBeAbsent()

          yield* play.click(Locator.testId("triage-quick-opt-thr_wait_1-1"))
          expect(emitted).toContainEqual({
            _tag: "SubmittedQuickAnswer",
            conversationId: "thr_wait_1",
            answer: "Paddle"
          })

          // 2. Toggle the reply field, type a custom answer, and send
          yield* play.click(Locator.testId("triage-quick-reply-toggle-thr_wait_1"))
          yield* play.expect(Locator.testId("triage-quick-reply-input-thr_wait_1")).toExist()
          yield* play.type(
            Locator.testId("triage-quick-reply-input-thr_wait_1"),
            "Use Stripe in test mode first"
          )
          yield* play.click(Locator.testId("triage-quick-reply-send-thr_wait_1"))
          expect(emitted).toContainEqual({
            _tag: "SubmittedQuickAnswer",
            conversationId: "thr_wait_1",
            answer: "Use Stripe in test mode first"
          })

          // 3. The inspector's one button opens the thread
          yield* play.click(cardAction("thr_wait_1"))
          expect(emitted).toContainEqual({
            _tag: "SelectedThread",
            conversationId: "thr_wait_1"
          })

          // 4. The ready-for-review desktop thread lists Desktop and its PR, and its one button merges
          yield* play.click(rowMain("thr_ready_2"))
          yield* play.expect(Locator.testId("triage-inspector-thr_wait_1")).toBeAbsent()
          yield* play.expect(Locator.testId("triage-inspector-thr_ready_2")).toExist()
          yield* play.expect(
            Locator.inside(Locator.testId("triage-inspector-thr_ready_2"), Locator.text("Desktop"))
          ).toExist()
          yield* play.expect(Locator.text("#42 +128 -14")).toExist()
          yield* play.expect(Locator.testId("triage-quick-actions-thr_ready_2")).toBeAbsent()

          yield* play.click(cardAction("thr_ready_2"))
          expect(emitted).toContainEqual({
            _tag: "ClickedMergePr",
            prId: "pr_ready_42"
          })

          // 5. Open stays reachable from the row's menu when the button merges
          emitted.length = 0
          yield* play.click(Locator.testId("triage-more-thr_ready_2"))
          yield* play.click(Locator.testId("open-thread-btn-thr_ready_2"))
          expect(emitted).toContainEqual({
            _tag: "SelectedThread",
            conversationId: "thr_ready_2"
          })

          // 6. The same threads draw as a graph around the project
          yield* play.click(Locator.testId("triage-view-graph"))
          yield* play.expect(Locator.testId("triage-graph-canvas")).toExist()
          yield* play.expect(Locator.testId("triage-graph-node-thr_wait_1")).toHaveAttribute(
            "aria-label",
            "Pick billing provider, Waiting on you"
          )
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      })
  )

  it.effect(
    "shows direct inline reply input for open-ended waiting_on_user questions and supports Enter submit",
    () =>
      Effect.gen(function*() {
        const openEndedThread = makeThread({
          conversationId: "thr_open_q",
          title: "Provide staging API endpoint",
          triageState: "waiting_on_user",
          blockedQuestion: "Please provide the staging webhook URL.",
          progressDone: 0,
          progressTotal: 0,
          artifactCount: 0
        })

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(ProjectTriage, {
            projectName: "Staging",
            threads: [openEndedThread]
          })
          yield* play.click(
            Locator.inside(
              Locator.testId("overview-thread-card-thr_open_q"),
              Locator.className("oa-row-main")
            )
          )
          yield* play.expect(Locator.testId("triage-quick-opt-thr_open_q-0")).toBeAbsent()
          yield* play.expect(Locator.testId("triage-quick-reply-input-thr_open_q")).toExist()

          yield* play.type(
            Locator.testId("triage-quick-reply-input-thr_open_q"),
            "https://staging.example.com/hook"
          )
          yield* play.keydown(
            Locator.testId("triage-quick-reply-input-thr_open_q"),
            "Enter"
          )
          expect(play.root.emitted).toEqual([
            {
              _tag: "SubmittedQuickAnswer",
              conversationId: "thr_open_q",
              answer: "https://staging.example.com/hook"
            }
          ])
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      })
  )
})
