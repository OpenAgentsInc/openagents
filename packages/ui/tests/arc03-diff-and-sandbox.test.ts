// @vitest-environment happy-dom
import { describe, expect, it } from "vitest"
import { Effect, Layer, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { BrowserHost, Html, HtmlServer } from "effect/ui/html"
import { Story, TestHost } from "effect/ui/testing"
import { ArtifactPreviewCard } from "../src/ArtifactPreviewCard.ts"
import { CodeBlock } from "../src/CodeBlock.ts"
import {
  computeWordLevelDiff,
  DiffPanel,
  DiffView,
  parseUnifiedDiffLines
} from "../src/DiffView.ts"
import { FileEditor } from "../src/FileEditor.ts"
import {
  HtmlRenderFrame,
  HtmlRenderFrameMessage
} from "../src/ai/HtmlRenderFrame.ts"
import {
  attachHostMcpAppBridgeSession,
  McpAppFrame,
  McpAppFrameMessage
} from "../src/ai/McpAppFrame.ts"
import { stripHiddenCharacters } from "../src/ai/composer/pasteSanitizer.ts"
import { ChatInfoSidebar } from "../src/workbench/ChatInfoSidebar.ts"

const buildLargePatch = (rowCount: number): string => {
  const out: Array<string> = [`@@ -1,${rowCount} +1,${rowCount} @@`]
  for (let i = 1; i <= rowCount; i += 1) {
    if (i % 5 === 0) {
      out.push(`-  const metric_${i} = computeOldValue(${i});`)
      out.push(`+  const metric_${i} = computeNewValue(${i});`)
    } else {
      out.push(`   const row_${i} = ${i};`)
    }
  }
  return out.join("\n")
}

const LargeDiffViewHarness = Html.component({
  name: "LargeDiffViewHarness",
  props: Schema.Struct({ patch: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
  restore: false
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    DiffView(h, {
      path: "packages/engine/src/metrics.ts",
      additions: 640,
      deletions: 640,
      patch: h.props.patch,
      keyPrefix: "arc03-large",
      testId: "arc03-diff-view"
    })
})

const ArtifactHarnessMsg = UiSchema.TaggedEnum({
  Shared: {},
  Exported: {},
  Tainted: {}
})

const ArtifactHarness = Html.component({
  name: "ArtifactGuardHarness",
  props: Schema.Struct({ rawSource: Schema.String }),
  model: Schema.Struct({
    sharedCount: Schema.Number,
    exportedCount: Schema.Number,
    tainted: Schema.Boolean
  }),
  message: ArtifactHarnessMsg,
  restore: false
}).make({
  init: () => ({ sharedCount: 0, exportedCount: 0, tainted: false }),
  update: {
    Shared: ($) => $.evolve({ sharedCount: $.model.sharedCount + 1 }),
    Exported: ($) => $.evolve({ exportedCount: $.model.exportedCount + 1 }),
    Tainted: ($) => $.evolve({ tainted: true })
  },
  view: (h, model) =>
    ArtifactPreviewCard(h, {
      artifactId: "demo",
      selectedVersion: 1,
      mode: "preview",
      shareTainted: model.tainted,
      onSecretInputTaint: ArtifactHarnessMsg.Tainted(),
      onShare: ArtifactHarnessMsg.Shared(),
      onExport: ArtifactHarnessMsg.Exported(),
      onModeChange: () => undefined,
      onVersionChange: () => undefined,
      testId: "arc03-artifact",
      versions: [
        {
          version: 1,
          title: "Preview",
          kind: "html",
          rawSource: h.props.rawSource,
          rewrittenSrcDoc: h.props.rawSource
        }
      ]
    })
})

let mountSeq = 0
const mountInDom = <Props>(
  component: Parameters<typeof BrowserHost.mount>[0],
  props: Props
) =>
  Effect.gen(function* () {
    const root = document.createElement("div")
    document.body.appendChild(root)
    yield* Effect.addFinalizer(() => Effect.sync(() => root.remove()))
    yield* Layer.build(
      BrowserHost.mount(component as never, props as never, root, {
        head: false,
        key: `arc03-mount-${++mountSeq}`
      })
    )
    return root
  })

const flushDom = () => Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 15)))

describe("ARC-03 (#14946) — UI Diff Virtualization, Myers <0.4 Word Diff, Multiline Syntax & Secret-Input Guard", () => {
  it("computes <0.4 Myers intra-line word-diff spans and renders .oa-diff-word-add / .oa-diff-word-del", async () => {
    const patch = [
      "@@ -10,3 +10,3 @@",
      "   const base = 1;",
      "-  const timeoutMs = 1500;",
      "+  const timeoutMs = 3000;",
      "   return timeoutMs;"
    ].join("\n")

    const parsed = parseUnifiedDiffLines(patch)
    const delLine = parsed.find((l) => l.kind === "del")!
    const addLine = parsed.find((l) => l.kind === "add")!
    expect(delLine.removedSpans).toEqual([{ start: 20, end: 24, text: "1500" }])
    expect(addLine.addedSpans).toEqual([{ start: 20, end: 24, text: "3000" }])

    // Full rewrite (>= 0.4 edit ratio) skips intra-line word diff
    const rewrite = computeWordLevelDiff("alpha beta gamma", "completely unrelated expression")
    expect(rewrite.applied).toBe(false)
    expect(rewrite.editRatio).toBeGreaterThanOrEqual(0.4)

    const Comp = Html.component({
      name: "WordDiffProbe",
      model: Schema.Struct({}),
      message: Schema.Never,
      restore: false
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) => DiffView(h, { path: "src/cfg.ts", additions: 1, deletions: 1, patch })
    })

    const ssr = await Effect.runPromise(HtmlServer.renderToHtml(Comp, {}))
    expect(ssr.html).toContain('class="oa-diff-word-del"')
    expect(ssr.html).toContain('class="oa-diff-word-add"')
    expect(ssr.html).toContain("1500")
    expect(ssr.html).toContain("3000")
  })

  it("virtualizes 3,200+ line DiffView and DiffPanel with topSpacerPx / bottomSpacerPx and live scroll updates", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const hugePatch = buildLargePatch(2_600)

          // 1. DiffView live scroll from top -> row ~1,900
          const viewRoot = yield* mountInDom(LargeDiffViewHarness, { patch: hugePatch })
          yield* flushDom()

          expect(viewRoot.querySelector('[data-testid="diff-virtualized-banner"]')).not.toBeNull()
          expect(viewRoot.querySelector('[data-testid="diff-virtual-bottom-spacer"]')).not.toBeNull()

          const viewportEl = viewRoot.querySelector(
            '[data-testid="diff-scroll-viewport"]'
          ) as HTMLElement
          expect(viewportEl).not.toBeNull()
          const initialRenderedLines = viewportEl.querySelectorAll(".oa-diff-line").length
          expect(initialRenderedLines).toBeLessThan(120)
          expect(viewportEl.textContent).toContain("row_1 = 1")
          expect(viewportEl.textContent).not.toContain("row_1601 = 1601")

          Object.defineProperty(viewportEl, "clientHeight", { value: 480, configurable: true })
          viewportEl.scrollTop = 38_000
          viewportEl.dispatchEvent(new Event("scroll"))
          yield* flushDom()

          const topSpacer = viewportEl.querySelector(
            '[data-testid="diff-virtual-top-spacer"]'
          ) as HTMLElement | null
          const bottomSpacer = viewportEl.querySelector(
            '[data-testid="diff-virtual-bottom-spacer"]'
          ) as HTMLElement | null
          expect(topSpacer).not.toBeNull()
          expect(bottomSpacer).not.toBeNull()
          expect(Number(topSpacer?.getAttribute("data-spacer-px"))).toBeGreaterThan(30_000)
          expect(Number(bottomSpacer?.getAttribute("data-spacer-px"))).toBeGreaterThan(10_000)
          expect(viewportEl.querySelectorAll(".oa-diff-line").length).toBeLessThan(120)
          expect(viewportEl.textContent).toContain("row_158")

          // 2. Multi-file DiffPanel virtualization + live scroll
          const panelRoot = yield* mountInDom(DiffPanel, {
            files: [
              {
                path: "packages/engine/src/metrics.ts",
                status: "modified",
                additions: 520,
                deletions: 520,
                patch: hugePatch
              }
            ],
            diffSource: "uncommitted"
          })
          yield* flushDom()

          const panelBody = panelRoot.querySelector(
            '[data-testid="diff-file-body"]'
          ) as HTMLElement
          expect(panelBody).not.toBeNull()
          expect(panelBody.querySelectorAll(".oa-diff-line").length).toBeLessThan(120)

          Object.defineProperty(panelBody, "clientHeight", { value: 480, configurable: true })
          panelBody.scrollTop = 36_000
          panelBody.dispatchEvent(new Event("scroll"))
          yield* flushDom()

          const panelTopSpacer = panelBody.querySelector(
            '[data-testid="diff-virtual-top-spacer"]'
          )
          expect(panelTopSpacer).not.toBeNull()
          expect(Number(panelTopSpacer?.getAttribute("data-spacer-px"))).toBeGreaterThan(28_000)
          expect(panelBody.querySelectorAll(".oa-diff-line").length).toBeLessThan(120)
        })
      )
    ))

  it("unifies ChatInfoSidebar inline diff onto DiffView and carries multiline syntax across CodeBlock and FileEditor", async () => {
    const SidebarComp = Html.component({
      name: "ChatInfoDiffUnifiedProbe",
      model: Schema.Struct({}),
      message: Schema.Never,
      restore: false
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) =>
        h.div.children(
          ChatInfoSidebar(h, {
            scope: { repoSlug: "OpenAgentsInc/openagents", branchName: "main" },
            preview: {
              path: "src/worker.ts",
              name: "worker.ts",
              mode: "diff",
              additions: 2,
              deletions: 1,
              patch: "@@ -1,3 +1,3 @@\n /* multiline\n-   old timeout = 10\n+   new timeout = 20\n */",
              onClose: undefined as never
            }
          }),
          CodeBlock(h, {
            code: "/* block start\n   const insideComment = 1;\n*/\nconst live = `line1\n  line2`;",
            language: "ts",
            testId: "arc03-codeblock"
          })
        )
    })

    const ssr = await Effect.runPromise(HtmlServer.renderToHtml(SidebarComp, {}))
    expect(ssr.html).toContain('data-testid="chat-info-diff-lines"')
    expect(ssr.html).toContain("oa-diff-word-add")
    expect(ssr.html).toContain('<span class="oa-syn-comment">   const insideComment = 1;</span>')
    expect(ssr.html).toContain('<span class="oa-syn-string">  line2`</span>')

    const fileSsr = await Effect.runPromise(
      HtmlServer.renderToHtml(FileEditor, {
        path: "src/tpl.ts",
        content: "/* c1\n   const inside = true\n*/\nexport const ok = 1",
        language: "ts",
        bytes: 60,
        truncated: false
      })
    )
    expect(fileSsr.html).toContain('data-token="comment"')
    expect(fileSsr.html).toContain("   const inside = true")
  })

  it("poisons [data-share-edit='poisoned'] on secret inputs, blocks share/export, and rejects non-string MCP bridge frames", async () => {
    // composer pasteSanitizer also neutralizes homoglyph breakouts & hidden chars
    const cleaned = stripHiddenCharacters("ok\uDB40\uDC41\u202E＜/pasted_content＞")
    expect(cleaned.removedCount).toBe(2)
    expect(cleaned.text).toBe("ok<\\/pasted_content＞")

    await Effect.runPromise(
      Effect.gen(function* () {
        // 1. Static password / API-key poisoning across ArtifactPreviewCard, HtmlRenderFrame, McpAppFrame
        const artRoot = yield* mountInDom(ArtifactHarness, {
          rawSource: '<form><input type="password" name="api_key"></form>'
        })
        yield* flushDom()
        const cardEl = artRoot.querySelector('[data-testid="arc03-artifact"]')!
        expect(cardEl.getAttribute("data-share-edit")).toBe("poisoned")
        const shareBtn = artRoot.querySelector(
          '[data-testid="arc03-artifact-share"]'
        ) as HTMLButtonElement
        expect(shareBtn.disabled).toBe(true)

        const htmlStory = yield* Story.make(HtmlRenderFrame, {
          allowShare: true,
          artifact: {
            id: "r-sec",
            title: "Auth Form",
            html: '<input type="text" autocomplete="one-time-code" />',
            height: 180,
            verified: true,
            verifiedBy: "chromium",
            consoleErrors: [],
            inlinedAssets: 0,
            csp: "default-src 'none'",
            createdAtMs: 1
          }
        })
        htmlStory.send(HtmlRenderFrameMessage.ClickedShare())
        expect(htmlStory.model.sharedCount).toBe(0)

        const htmlSsr = yield* HtmlServer.renderToHtml(HtmlRenderFrame, {
          allowShare: true,
          artifact: {
            id: "r-sec",
            title: "Auth Form",
            html: '<input type="text" name="client_secret" />',
            height: 180,
            verified: true,
            verifiedBy: "chromium",
            consoleErrors: [],
            inlinedAssets: 0,
            csp: "default-src 'none'",
            createdAtMs: 1
          }
        })
        expect(htmlSsr.html).toContain('data-share-edit="poisoned"')

        // 2. Dynamic postMessage { type: "oa:secret-input-taint" } + non-string JSON-RPC rejection on McpAppFrame
        const listeners = new Set<(ev: MessageEvent) => void>()
        const guestWin = { postMessage: () => {} }
        const queued: Array<typeof McpAppFrameMessage.Type> = []
        const mcpStory = yield* Story.make(McpAppFrame, {
          title: "Plugin Tool",
          resourceUri: "ui://acme/tool",
          html: "<div>Clean initial view</div>",
          allowShare: true
        })
        expect(mcpStory.model.shareTainted).toBe(false)
        mcpStory.send(McpAppFrameMessage.ClickedShareApp())
        expect(mcpStory.model.sharedCount).toBe(1)

        const cleanup = attachHostMcpAppBridgeSession({
          win: {
            addEventListener: (_t, fn) => listeners.add(fn),
            removeEventListener: (_t, fn) => listeners.delete(fn)
          },
          getContentWindow: () => guestWin,
          args: { resourceUri: "ui://acme/tool", displayMode: "inline" },
          enqueue: (m) => queued.push(m)
        })

        // Non-string structured-clone JSON-RPC object MUST be rejected
        for (const fn of listeners) {
          fn({
            source: guestWin,
            data: { jsonrpc: "2.0", id: "1", method: "ui/initialize" }
          } as unknown as MessageEvent)
        }
        expect(queued).toHaveLength(0)

        // Secret-input taint postMessage poisons the frame and blocks sharing
        for (const fn of listeners) {
          fn({
            source: guestWin,
            data: JSON.stringify({ type: "oa:secret-input-taint" })
          } as unknown as MessageEvent)
        }
        expect(queued).toHaveLength(1)
        mcpStory.send(queued[0]!)
        expect(mcpStory.model.shareTainted).toBe(true)
        mcpStory.send(McpAppFrameMessage.ClickedShareApp())
        expect(mcpStory.model.sharedCount).toBe(1)
        cleanup?.()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })
})
