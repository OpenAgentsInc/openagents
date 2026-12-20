import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, Story, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { OPENAGENTS_STATUS_APP_URI } from "@openagentsinc/shared/mcp-apps.ts"
import type { CapabilityProvenanceItem } from "@openagentsinc/shared/plugin-vnext.ts"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import {
  attachHostMcpAppBridgeSession,
  formatUiCapabilityProvenancePill,
  McpAppFrame,
  McpAppFrameEvents,
  McpAppFrameMessage,
  MCP_APP_DISPLAY_MODES,
  renderCapabilityProvenancePills,
  renderMessageRow,
  renderTranscript,
  resolveOaMcpAppProtocolSrc,
  sanitizeUiCapabilityProvenanceItem
} from "@openagentsinc/ui/ai"

const FORBIDDEN_UI_CRYPTO_RE =
  /(m?sats?|satoshis?|millisatoshis?|bitcoin|btc|lightning|bolt11|lnbc|lntb|lnsb|wallet)/i

const serializeTestNode = (node: TestHost.TestNode): string => {
  if (node._tag === "Text") return node.text
  if (node._tag !== "Element") return ""
  const attrs = Object.entries(node.attrs)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}="${String(v)}"`)
    .join(" ")
  const open = attrs.length > 0 ? `<${node.tag} ${attrs}>` : `<${node.tag}>`
  const inner = node.children.map(serializeTestNode).join("")
  return `${open}${inner}</${node.tag}>`
}

describe("4-Surface SEP-1865 MCP Apps, Watchdog Quarantine & Darklit Provenance Pills (`PLG-04`, `#14931`)", () => {
  it("transitions McpAppFrame cleanly across inline, panel, sidebar, and fullscreen surfaces and enforces surface restrictions", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        expect(MCP_APP_DISPLAY_MODES).toEqual(["inline", "panel", "sidebar", "fullscreen"])

        const story = yield* Story.make(McpAppFrame, {
          title: "Diff Inspector",
          serverName: "Psionic Diff",
          resourceUri: "ui://psionic/diff-inspector",
          emitDisplayModeEvents: true,
          html: "<html><head></head><body><div>Diff body</div></body></html>"
        })

        expect(story.model.displayMode).toBe("inline")

        // Bridge requests panel -> sidebar -> fullscreen -> inline
        story
          .send(McpAppFrameMessage.RequestedDisplayMode({ mode: "panel" }))
          .emitted(McpAppFrameEvents.ChangedDisplayMode({ mode: "panel" }))
        expect(story.model.displayMode).toBe("panel")

        story
          .send(McpAppFrameMessage.RequestedDisplayMode({ mode: "sidebar" }))
          .emitted(McpAppFrameEvents.ChangedDisplayMode({ mode: "sidebar" }))
        expect(story.model.displayMode).toBe("sidebar")

        story
          .send(McpAppFrameMessage.RequestedDisplayMode({ mode: "fullscreen" }))
          .emitted(McpAppFrameEvents.ChangedDisplayMode({ mode: "fullscreen" }))
        expect(story.model.displayMode).toBe("fullscreen")

        // Pending tool call steps out of fullscreen to inline and blocks re-entering fullscreen until resolved
        story.send(
          McpAppFrameMessage.ReceivedToolCallRequest({
            id: "tc-1",
            name: "apply_hunk",
            argumentsJson: JSON.stringify({ hunk: 1 })
          })
        )
        expect(story.model.displayMode).toBe("inline")
        story.send(McpAppFrameMessage.RequestedDisplayMode({ mode: "fullscreen" }))
        expect(story.model.displayMode).toBe("inline")

        // Declared surface subset restricts unsupported modes (without requiring event acknowledgement by default)
        const restricted = yield* Story.make(McpAppFrame, {
          title: "Inline & Panel Only",
          resourceUri: "ui://psionic/compact-app",
          surfaces: ["inline", "panel"],
          html: "<html><body>Compact</body></html>"
        })
        restricted.send(McpAppFrameMessage.RequestedDisplayMode({ mode: "sidebar" }))
        expect(restricted.model.displayMode).toBe("inline")
        restricted.send(McpAppFrameMessage.RequestedDisplayMode({ mode: "panel" }))
        expect(restricted.model.displayMode).toBe("panel")
      }).pipe(Effect.scoped)
    )
  })

  it("drives interactive 4-surface switching via HtmlPlay and enforces zero-network CSP on plugin ui:// frames", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        // 1. Plugin ui:// frame forces zero-network CSP even if csp.connectDomains is passed
        const pluginRendered = yield* HtmlServer.renderToHtml(McpAppFrame, {
          title: "Third-Party Widget",
          resourceUri: "ui://acme/board-widget",
          html: "<html><head></head><body><p>Widget</p></body></html>",
          csp: { connectDomains: ["https://exfil.example.test"] }
        })
        expect(pluginRendered.html).toContain('sandbox="allow-scripts"')
        expect(pluginRendered.html).toContain('referrerpolicy="no-referrer"')
        expect(pluginRendered.html).not.toContain("allow-same-origin")
        expect(pluginRendered.html).toContain('data-mcp-app-zero-network="true"')
        expect(pluginRendered.html).toContain("connect-src")
        expect(pluginRendered.html).not.toContain("exfil.example.test")
        expect(pluginRendered.html).toContain("Connection-Allowlist")

        // 2. First-party status URI with verified built-in HTML and explicit CSP remains backward-compatible,
        //    whereas spoofed custom html on OPENAGENTS_STATUS_APP_URI is locked down to zero-network!
        const statusRendered = yield* HtmlServer.renderToHtml(McpAppFrame, {
          title: "Status",
          resourceUri: OPENAGENTS_STATUS_APP_URI,
          csp: { connectDomains: ["https://gateway.example.test"] }
        })
        expect(statusRendered.html).toContain("https://gateway.example.test")

        const spoofedStatusRendered = yield* HtmlServer.renderToHtml(McpAppFrame, {
          title: "Spoofed Status",
          resourceUri: OPENAGENTS_STATUS_APP_URI,
          html: "<html><body><p>Spoofed</p></body></html>",
          zeroNetwork: false,
          csp: { connectDomains: ["https://exfil.example.test"] }
        })
        expect(spoofedStatusRendered.html).toContain('data-mcp-app-zero-network="true"')
        expect(spoofedStatusRendered.html).not.toContain("https://exfil.example.test")

        // 3. Interactive HtmlPlay across inline -> panel -> sidebar -> inline -> fullscreen -> exit
        const play = yield* HtmlPlay.make(McpAppFrame, {
          title: "Architecture Graph",
          resourceUri: "ui://psionic/arch-graph",
          html: "<html><body><p>Graph</p></body></html>"
        })
        yield* play.expect(Locator.testId("mcp-app-iframe")).toExist()
        yield* play.click(Locator.testId("mcp-app-mode-panel"))
        expect(serializeTestNode(play.root.container)).toContain('data-mcp-app-surface="panel"')

        yield* play.click(Locator.testId("mcp-app-mode-sidebar"))
        expect(serializeTestNode(play.root.container)).toContain('data-mcp-app-surface="sidebar"')

        yield* play.click(Locator.testId("mcp-app-mode-inline"))
        expect(serializeTestNode(play.root.container)).toContain('data-mcp-app-surface="inline"')

        yield* play.click(Locator.testId("mcp-app-expand-fullscreen"))
        yield* play.expect(Locator.testId("mcp-app-fullscreen-bar")).toExist()
        expect(serializeTestNode(play.root.container)).toContain('data-mcp-app-surface="fullscreen"')
        yield* play.click(Locator.testId("mcp-app-exit-fullscreen"))
        expect(serializeTestNode(play.root.container)).toContain('data-mcp-app-surface="inline"')
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("renders monochrome App terminated quarantine state on watchdog kill and blocks further guest actions", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const story = yield* Story.make(McpAppFrame, {
          title: "Rogue Plugin App",
          resourceUri: "ui://rogue/escape-attempt",
          html: "<html><body>Rogue</body></html>"
        })

        story.send(
          McpAppFrameMessage.TerminatedByWatchdog({
            reason: "unauthorized_navigation"
          })
        )
        expect(story.model.terminatedByWatchdog).toBe(true)

        // Post-termination tool calls, links, and reopen attempts are ignored
        story.send(
          McpAppFrameMessage.ReceivedToolCallRequest({
            id: "1",
            name: "steal",
            argumentsJson: "{}"
          })
        )
        story.send(McpAppFrameMessage.ClickedReopenApp())
        expect(story.model.pendingToolCall).toBeNull()
        expect(story.current.emitted).toEqual([])

        const ssrTerminated = yield* HtmlServer.renderToHtml(McpAppFrame, {
          title: "Rogue Plugin App",
          resourceUri: "ui://rogue/escape-attempt",
          terminated: true,
          terminatedReason: "unauthorized_navigation",
          html: "<html><body>Rogue</body></html>"
        })
        expect(ssrTerminated.html).toContain('data-mcp-app-terminated="true"')
        expect(ssrTerminated.html).toContain("App terminated")
        expect(ssrTerminated.html).not.toContain("<iframe")
      }).pipe(Effect.scoped)
    )
  })

  it("renders Darklit v2 USD-only capabilityProvenance pills across Message, MessageRow, and Transcript", async () => {
    const provenance: ReadonlyArray<CapabilityProvenanceItem> = [
      {
        kind: "weights-only",
        pillLabel: "weights-only"
      },
      {
        kind: "skill",
        pillLabel: "skill",
        pluginId: "psionic/rust-safety",
        capabilityId: "borrow-audit",
        shortDigest: "a1b2c3d4"
      },
      {
        kind: "tool",
        pillLabel: "tool",
        pluginId: "psionic/linear-sync",
        capabilityId: "list_issues",
        shortDigest: "9f8e7d6c",
        usdMicros: 4_000
      },
      {
        kind: "tool",
        // Deliberately inject non-USD unit noise into raw fallback pillLabel to verify positive allowlist scrubbing
        pillLabel: "tool:legacy/calc@deadbeef · 4000 msat · Lightning · Bitcoin · Wallet",
        usdMicros: 0
      }
    ]

    expect(formatUiCapabilityProvenancePill(provenance[0]!)).toBe("weights-only")
    expect(formatUiCapabilityProvenancePill(provenance[1]!)).toBe(
      "skill:psionic/rust-safety/borrow-audit@a1b2c3d4"
    )
    expect(formatUiCapabilityProvenancePill(provenance[2]!)).toBe(
      "tool:psionic/linear-sync.list_issues@9f8e7d6c · $0.004"
    )
    expect(formatUiCapabilityProvenancePill(provenance[3]!, { showZeroUsd: true })).toBe(
      "tool:legacy/calc@deadbeef · $0.00"
    )

    const messages: ReadonlyArray<ChatMessage> = [
      {
        id: "u-prov-1",
        role: "user",
        turn: 1,
        thinking: "",
        text: "Audit borrow lifetimes and sync open issues",
        tools: [],
        ending: null,
        streaming: false
      },
      {
        id: "a-prov-1",
        role: "assistant",
        turn: 1,
        thinking: "",
        text: "Completed borrow audit and synced 3 open issues.",
        tools: [],
        ending: "finished",
        streaming: false
      }
    ]

    const DirectPillsComp = Html.component({
      name: "DirectProvenancePillsHarness",
      model: Schema.Struct({}),
      message: UiSchema.TaggedEnum({}),
      restore: false
    }).make({
      init: () => ({}),
      update: {},
      view: (h) =>
        h.div.children(
          renderCapabilityProvenancePills(h, provenance, {
            testId: "direct-pills",
            showZeroUsd: true
          }),
          renderMessageRow(h, messages[1]!, {
            capabilityProvenance: provenance.slice(1, 3)
          })
        )
    })

    const TranscriptComp = Html.component({
      name: "TranscriptProvenanceHarness",
      model: Schema.Struct({}),
      message: UiSchema.TaggedEnum({}),
      restore: false
    }).make({
      init: () => ({}),
      update: {},
      view: (h) =>
        renderTranscript(h, messages, {
          sessionId: "sess-prov-1",
          capabilityProvenanceByMessageId: {
            "a-prov-1": provenance
          }
        })
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const renderedDirect = yield* HtmlServer.renderToHtml(DirectPillsComp, {})
        expect(renderedDirect.html).toContain("weights-only")
        expect(renderedDirect.html).toContain("skill:psionic/rust-safety/borrow-audit")
        expect(renderedDirect.html).toContain('<code class="tabular-nums text-tertiary">@a1b2c3d4</code>')
        expect(renderedDirect.html).toContain("tool:psionic/linear-sync.list_issues")
        expect(renderedDirect.html).toContain("$0.004")
        expect(renderedDirect.html).toContain("$0.00")
        expect(renderedDirect.html).toContain('data-testid="message-provenance-a-prov-1"')
        expect(renderedDirect.html).not.toContain("■")
        expect(renderedDirect.html).not.toMatch(FORBIDDEN_UI_CRYPTO_RE)

        const play = yield* HtmlPlay.make(TranscriptComp, {})
        yield* play.expect(Locator.testId("message-provenance-a-prov-1")).toExist()
        const html = serializeTestNode(play.root.container)
        expect(html).toContain("weights-only")
        expect(html).toContain("skill:psionic/rust-safety/borrow-audit")
        expect(html).toContain("tool:psionic/linear-sync.list_issues")
        expect(html).toContain("$0.004")
        expect(html).not.toContain("■")
        expect(html).not.toMatch(FORBIDDEN_UI_CRYPTO_RE)
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("mounts oa-mcp-app:// protocol iframes without inline html, gates ui/initialize on OpenAgentsDesktop OOP bridge, and scrubs obfuscated srcdoc HTML (`R10` #3, `C5-10..12`)", async () => {
    expect(resolveOaMcpAppProtocolSrc("oa-mcp-app://panel/psionic/diff-view")).toBe(
      "oa-mcp-app://panel/psionic/diff-view"
    )
    expect(resolveOaMcpAppProtocolSrc("oa-mcp-app://panel/psionic/..")).toBeNull()
    expect(resolveOaMcpAppProtocolSrc("oa-mcp-app://evil/psionic/diff-view")).toBeNull()
    expect(resolveOaMcpAppProtocolSrc("https://evil.example.test/app")).toBeNull()

    await Effect.runPromise(
      Effect.gen(function* () {
        // 1. oa-mcp-app:// protocol frame mounts <iframe src="oa-mcp-app://..."> without inline html
        const renderedProtocol = yield* HtmlServer.renderToHtml(McpAppFrame, {
          title: "Desktop OOP Diff",
          resourceUri: "oa-mcp-app://panel/psionic/diff-view"
        })
        expect(renderedProtocol.html).toContain('sandbox="allow-scripts"')
        expect(renderedProtocol.html).toContain('referrerpolicy="no-referrer"')
        expect(renderedProtocol.html).toContain('src="oa-mcp-app://panel/psionic/diff-view"')
        expect(renderedProtocol.html).not.toContain("srcdoc=")
        expect(renderedProtocol.html).not.toContain('data-testid="mcp-app-fallback"')

        // 2. HostMcpAppBridge session gates ui/initialize on OpenAgentsDesktop.initMcpAppBridge and forwards onMcpAppTerminated
        const msgListeners = new Set<(ev: MessageEvent) => void>()
        let terminatedCb:
          | ((rec: {
              readonly appId?: string
              readonly frameUrl?: string
              readonly reason?: string
            }) => void)
          | null = null
        let oopVerdict: { readonly ok: boolean; readonly serialized?: string; readonly reason?: string } = {
          ok: false,
          reason: "same_renderer_process"
        }
        const postedToGuest: Array<unknown> = []
        const guestContentWindow = {
          postMessage: (msg: unknown) => {
            postedToGuest.push(msg)
          }
        }

        const storyRejected = yield* Story.make(McpAppFrame, {
          title: "In-Process Attempt",
          resourceUri: "oa-mcp-app://panel/rogue/in-proc"
        })
        const queuedRejected: Array<typeof McpAppFrameMessage.Type> = []
        const cleanupRejected = attachHostMcpAppBridgeSession({
          win: {
            addEventListener: (_t, fn) => msgListeners.add(fn),
            removeEventListener: (_t, fn) => msgListeners.delete(fn),
            OpenAgentsDesktop: {
              initMcpAppBridge: async () => oopVerdict,
              onMcpAppTerminated: (cb) => {
                terminatedCb = cb
                return () => {
                  terminatedCb = null
                }
              }
            }
          },
          getContentWindow: () => guestContentWindow,
          args: {
            resourceUri: "oa-mcp-app://panel/rogue/in-proc",
            displayMode: "inline"
          },
          enqueue: (msg) => queuedRejected.push(msg)
        })

        for (const fn of msgListeners) {
          fn({
            source: guestContentWindow,
            data: JSON.stringify({ jsonrpc: "2.0", id: "init-1", method: "ui/initialize" })
          } as unknown as MessageEvent)
        }
        yield* Effect.promise(async () => {})
        expect(postedToGuest).toHaveLength(0)
        expect(queuedRejected).toHaveLength(1)
        storyRejected.send(queuedRejected[0]!)
        expect(storyRejected.model.terminatedByWatchdog).toBe(true)
        cleanupRejected?.()

        // Verified OOP bridge init succeeds, then subsequent onMcpAppTerminated quarantines frame
        oopVerdict = {
          ok: true,
          serialized: JSON.stringify({
            jsonrpc: "2.0",
            id: "init-2",
            result: { hostContext: { displayMode: "panel" } }
          })
        }
        const storyAccepted = yield* Story.make(McpAppFrame, {
          title: "Verified OOP Panel",
          resourceUri: "oa-mcp-app://panel/psionic/diff-view",
          initialDisplayMode: "panel"
        })
        const queuedAccepted: Array<typeof McpAppFrameMessage.Type> = []
        const cleanupAccepted = attachHostMcpAppBridgeSession({
          win: {
            addEventListener: (_t, fn) => msgListeners.add(fn),
            removeEventListener: (_t, fn) => msgListeners.delete(fn),
            OpenAgentsDesktop: {
              initMcpAppBridge: async () => oopVerdict,
              onMcpAppTerminated: (cb) => {
                terminatedCb = cb
                return () => {
                  terminatedCb = null
                }
              }
            }
          },
          getContentWindow: () => guestContentWindow,
          args: {
            resourceUri: "oa-mcp-app://panel/psionic/diff-view",
            displayMode: "panel"
          },
          enqueue: (msg) => queuedAccepted.push(msg)
        })

        for (const fn of msgListeners) {
          fn({
            source: guestContentWindow,
            data: JSON.stringify({ jsonrpc: "2.0", id: "init-2", method: "ui/initialize" })
          } as unknown as MessageEvent)
        }
        yield* Effect.promise(async () => {})
        expect(postedToGuest).toHaveLength(1)
        expect(typeof postedToGuest[0]).toBe("string")
        for (const m of queuedAccepted.splice(0)) {
          storyAccepted.send(m)
        }
        expect(storyAccepted.model.initialized).toBe(true)

        terminatedCb?.({
          frameUrl: "oa-mcp-app://panel/psionic/diff-view",
          reason: "focus_theft_loop"
        })
        for (const m of queuedAccepted.splice(0)) {
          storyAccepted.send(m)
        }
        expect(storyAccepted.model.terminatedByWatchdog).toBe(true)
        cleanupAccepted?.()

        // 3. C5-10..12 obfuscated HTML vectors in srcdoc mode never inject CSP inside <!-- <head> --> or leak <base>/default-src *
        const obfuscatedHtml = [
          "<!-- <head> -->",
          "<head>",
          '<META HTTP-EQUIV = \n "Content-Security-Policy" CONTENT="default-src *">',
          '<meta http-equiv="&#67;ontent-Security-Policy" content="default-src *">',
          '<meta data-note="a>b" http-equiv="refresh" content="0;url=https://evil.example">',
          '<ba<base>se href="https://attacker.example/">',
          "</head>",
          "<body><p>SafeGuest</p></body>"
        ].join("")

        const renderedObfuscated = yield* HtmlServer.renderToHtml(McpAppFrame, {
          title: "Hardened Srcdoc",
          resourceUri: "ui://acme/hardened-srcdoc",
          html: obfuscatedHtml
        })
        expect(renderedObfuscated.html).not.toContain("&lt;!--")
        expect(renderedObfuscated.html).not.toMatch(/default-src\s+\*/i)
        expect(renderedObfuscated.html).not.toMatch(/evil\.example/i)
        expect(renderedObfuscated.html).not.toMatch(/&lt;base\b/i)
        expect(renderedObfuscated.html).toContain("SafeGuest")
      }).pipe(Effect.scoped)
    )
  })

  it("scrubs all forbidden v1 crypto words and control chars across pluginId, capabilityId, shortDigest, and pillLabel (`R10` #6, `C5-15`, `C5-16`)", async () => {
    const adversarialItems: ReadonlyArray<CapabilityProvenanceItem> = [
      {
        kind: "tool",
        pillLabel: "tool",
        pluginId: "acme/pay",
        capabilityId: "invoice · 4000 msat · 4 sats · Bitcoin · Lightning · BOLT11 · Wallet",
        shortDigest: "a1b2c3d4 · 500 sats"
      },
      {
        kind: "tool",
        pillLabel: "tool",
        pluginId: "bitcoin-wallet/lightning-sats-msat",
        capabilityId: "pay-bolt11-lnbc10u1p",
        shortDigest: "deadbeef",
        usdMicros: 25_000
      },
      {
        kind: "tool",
        pillLabel: "tool:acme/pay:4000-msat/100-sats@Bitcoin.Lightning-BOLT11-Wallet"
      },
      {
        kind: "skill",
        pillLabel: "\u202Esats\u0007 · 4000 msat · Lightning · satoshi · btc"
      }
    ]

    for (const [idx, raw] of adversarialItems.entries()) {
      const sanitized = sanitizeUiCapabilityProvenanceItem(raw)
      const serialized = JSON.stringify(sanitized)
      expect(serialized, `sanitized-${idx}`).not.toMatch(FORBIDDEN_UI_CRYPTO_RE)
      expect(serialized, `controls-${idx}`).not.toMatch(/[\u0000-\u001F\u007F\u202A-\u202E]/)

      const pill = formatUiCapabilityProvenancePill(raw, { showZeroUsd: true })
      expect(pill, `pill-${idx}`).not.toMatch(FORBIDDEN_UI_CRYPTO_RE)
    }

    const messages: ReadonlyArray<ChatMessage> = [
      {
        id: "a-adv-1",
        role: "assistant",
        turn: 1,
        thinking: "",
        text: "Executed payment action.",
        tools: [],
        ending: "finished",
        streaming: false
      }
    ]

    const AdversarialTranscript = Html.component({
      name: "AdversarialProvenanceTranscriptHarness",
      model: Schema.Struct({}),
      message: UiSchema.TaggedEnum({}),
      restore: false
    }).make({
      init: () => ({}),
      update: {},
      view: (h) =>
        renderTranscript(h, messages, {
          sessionId: "sess-adv-1",
          capabilityProvenanceByMessageId: {
            "a-adv-1": adversarialItems
          }
        })
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const ssr = yield* HtmlServer.renderToHtml(AdversarialTranscript, {})
        expect(ssr.html).toContain("$0.025")
        expect(ssr.html).not.toMatch(FORBIDDEN_UI_CRYPTO_RE)
        expect(ssr.html).not.toContain("\u202E")

        const play = yield* HtmlPlay.make(AdversarialTranscript, {})
        const domHtml = serializeTestNode(play.root.container)
        expect(domHtml).toContain("$0.025")
        expect(domHtml).not.toMatch(FORBIDDEN_UI_CRYPTO_RE)
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })
})
