/**
 * TC-06 (`#14959` / `#14960`) Stage 3 Gate 2 Regression Suite:
 * 1. Out-of-process `PsionicDaemonServer` HTTP SSE (`bridge.getRawSession === undefined`)
 *    `connectTuiClientSession` caching & emitting `Done.capabilityProvenance` identically
 *    to in-process `ChatSession`.
 * 2. Fullscreen `@opentui/core` `createTuiShellLayout` + `createChromeController`
 *    multi-pill `provenanceStripBox` rendering without `+N` truncation, while staying
 *    hidden (`height: 0`) in `split-footer` mode.
 * 3. Byte-for-byte cross-surface pill parity (`@openagentsinc/shared`, `@openagentsinc/ui/ai`,
 *    `statusLine.ts`, `chromeHelpers.ts`) on all hostile crypto/emoji/mid-dot/negative-USD vectors.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import {
  formatCapabilityProvenancePill,
  sanitizeCapabilityProvenanceItem,
  type CapabilityProvenanceItem
} from "@openagentsinc/shared/plugin-vnext.ts"
import { afterEach, describe, expect, it } from "vitest"
import type { ChatEndpoint } from "../src/chat/provider.ts"
import type { ChatSession } from "../src/chat/session.ts"
import { PsionicDaemonServer, resolveTuiServerConnection } from "../src/server/index.ts"
import type { WorkspaceTool } from "../src/tools/workspaceTools.ts"
import { createUiEffectRunner } from "../src/tui/chatApp.ts"
import { formatFooterProvenanceBadge } from "../src/tui/chromeHelpers.ts"
import { connectTuiClientSession } from "../src/tui/clientSession.ts"
import { formatSplitFooterProvenanceLine } from "../src/tui/splitFooter/lifecycle.ts"
import { buildStatusLineSnapshot } from "../src/tui/statusLine.ts"

const PKG_DIR = path.resolve(import.meta.dirname, "..")

const STRICT_HOSTILE_CRYPTO_SUBSTRING_RE =
  /(x402|millisatoshi|satoshi|bitcoin|lightning|bolt11|wallet|msat|sats|btc|lnbc|lntb|lnsb)/i
const EMOJI_OR_BLOCK_RE =
  /[\u25A0\u2600-\u27BF\uFE0F]|\p{Extended_Pictographic}|\p{Emoji_Presentation}/u

const tempDirs: Array<string> = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function runBunRendererJson<T>(script: string, timeoutMs = 25_000): T {
  const out = execFileSync("bun", ["-e", script], {
    cwd: PKG_DIR,
    encoding: "utf8",
    timeout: timeoutMs,
    env: { ...process.env, SSH_CONNECTION: "1" }
  }).trim()
  const lastLine = out.split("\n").pop() ?? "{}"
  return JSON.parse(lastLine) as T
}

function makeTextSse(text: string): Response {
  const payload =
    `data: ${JSON.stringify({
      choices: [{ delta: { content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 16, completion_tokens: 6 }
    })}\n\n` + "data: [DONE]\n\n"
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function makeToolCallSse(callId: string, name: string, args: Record<string, unknown>): Response {
  const payload =
    `data: ${JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: "function",
                function: { name, arguments: JSON.stringify(args) }
              }
            ]
          },
          finish_reason: "tool_calls"
        }
      ],
      usage: { prompt_tokens: 24, completion_tokens: 12 }
    })}\n\n` + "data: [DONE]\n\n"
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const mockEndpoint: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

const mockMcpTool: WorkspaceTool = {
  name: "mcp__postgres-ops__pg_diagnose_query",
  description: "Inspect Postgres query plan",
  origin: "mcp",
  readOnly: true,
  concurrencySafe: true,
  destructive: false,
  isEnabled: () => true,
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  isDestructive: () => false,
  summarizeArgs: (raw: string) => `pg_diagnose_query(${raw.slice(0, 24)})`,
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "SQL query" }
    },
    required: ["query"]
  },
  executeRaw: () => Effect.succeed({ ok: true, preview: "Seq Scan", content: "Seq Scan on items" })
}

describe("TC-06 (#14959) TUI Daemon Provenance Hop, Fullscreen Multi-Pill Strip & Cross-Surface Sanitizer Parity", () => {
  it("streams and caches capabilityProvenance identically across out-of-process PsionicDaemonServer (getRawSession === undefined) and in-process ChatSession", async () => {
    const tmpDir = makeTempDir("tc06-tui-daemon-")
    const daemonDir = path.join(tmpDir, "daemon")
    const wsDir = path.join(tmpDir, "ws")
    fs.mkdirSync(wsDir, { recursive: true })

    let daemonCallRound = 0
    const daemonFetch: typeof fetch = async () => {
      daemonCallRound += 1
      if (daemonCallRound === 1) {
        return makeTextSse("Weights-only daemon reply.")
      }
      if (daemonCallRound === 2) {
        return makeToolCallSse("call_mcp_1", "mcp__postgres-ops__pg_diagnose_query", {
          query: "SELECT 1"
        })
      }
      return makeTextSse("Diagnosed query over daemon.")
    }

    const daemon = new PsionicDaemonServer({
      daemonDir,
      port: 0,
      defaultEndpoint: mockEndpoint,
      defaultTools: [mockMcpTool],
      defaultSessionOptions: {
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      },
      fetchImpl: daemonFetch
    })

    const runner = createUiEffectRunner()
    try {
      const state = await daemon.start()
      expect(state.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+/)
      const bridge = await resolveTuiServerConnection({
        server: true,
        daemonDir
      })
      try {
        expect(bridge.inProcess).toBe(false)
        expect(bridge.getRawSession).toBeUndefined()

        const daemonController = await connectTuiClientSession({
          uiEffectRunner: runner,
          cwd: wsDir,
          endpoint: mockEndpoint,
          catalog: [],
          mode: "local",
          reasoningEffort: "low",
          trustedWorkspace: true,
          serverBridge: bridge
        })

        // Turn 1 (daemon): pure weights-only turn
        let daemonDone1Prov: ReadonlyArray<CapabilityProvenanceItem> | undefined
        await runner.run(
          "daemon.turn1",
          Stream.runForEach(daemonController.streamTurn("Hello from weights"), (ev) =>
            Effect.sync(() => {
              if (ev._tag === "Done") {
                daemonDone1Prov = ev.capabilityProvenance
              }
            })
          )
        )
        expect(daemonDone1Prov).toEqual([{ kind: "weights-only", pillLabel: "weights-only" }])
        expect(daemonController.getLastTurnCapabilityProvenance?.()).toEqual([
          { kind: "weights-only", pillLabel: "weights-only" }
        ])

        // Turn 2 (daemon): invokes external MCP tool -> emits tool:postgres-ops.pg_diagnose_query
        let daemonDone2Prov: ReadonlyArray<CapabilityProvenanceItem> | undefined
        await runner.run(
          "daemon.turn2",
          Stream.runForEach(daemonController.streamTurn("Diagnose SELECT 1"), (ev) =>
            Effect.sync(() => {
              if (ev._tag === "Done") {
                daemonDone2Prov = ev.capabilityProvenance
              }
            })
          )
        )

        // Compare against standalone in-process bridge (getRawSession !== undefined) executing the exact same 2 turns!
        let inProcRound = 0
        const inProcBridge = await resolveTuiServerConnection({
          standalone: true,
          daemonDir: path.join(tmpDir, "inproc-daemon"),
          defaultEndpoint: mockEndpoint,
          defaultTools: [mockMcpTool],
          trustWorkspace: true,
          fetchImpl: async () => {
            inProcRound += 1
            if (inProcRound === 1) return makeTextSse("Weights-only daemon reply.")
            if (inProcRound === 2) {
              return makeToolCallSse("call_mcp_1", "mcp__postgres-ops__pg_diagnose_query", {
                query: "SELECT 1"
              })
            }
            return makeTextSse("Diagnosed query over daemon.")
          }
        })
        try {
          expect(inProcBridge.inProcess).toBe(true)
          expect(inProcBridge.getRawSession).toBeDefined()

          const inProcController = await connectTuiClientSession({
            uiEffectRunner: runner,
            cwd: wsDir,
            endpoint: mockEndpoint,
            catalog: [],
            mode: "local",
            reasoningEffort: "low",
            trustedWorkspace: true,
            serverBridge: inProcBridge
          })
          await runner.run(
            "inproc.turn1",
            Stream.runDrain(inProcController.streamTurn("Hello from weights"))
          )
          await runner.run(
            "inproc.turn2",
            Stream.runDrain(inProcController.streamTurn("Diagnose SELECT 1"))
          )

          expect(daemonDone2Prov).toEqual(inProcController.getLastTurnCapabilityProvenance?.())
          expect(daemonController.getLastTurnCapabilityProvenance?.()).toEqual(
            inProcController.getLastTurnCapabilityProvenance?.()
          )
          expect(daemonController.getLastTurnCapabilityProvenance?.()).toEqual([
            {
              kind: "tool",
              pillLabel: "tool:mcp__postgres-ops__pg_diagnose_query",
              capabilityId: "mcp__postgres-ops__pg_diagnose_query"
            }
          ])
          await inProcController.disposeTasks()
        } finally {
          await inProcBridge.close()
        }

        await daemonController.disposeTasks()
      } finally {
        await bridge.close()
      }
    } finally {
      await runner.disposeAll()
      await daemon.stop()
    }
  })

  it("renders full multi-pill provenance strip in fullscreen TUI mode without collapsing to +N while keeping provenanceStripBox hidden in split-footer mode", () => {
    const res = runBunRendererJson<{
      readonly fullscreenStripVisible: boolean
      readonly fullscreenStripHeight: number
      readonly fullscreenFrame: string
      readonly singlePillStripVisible: boolean
      readonly splitFooterStripVisible: boolean
      readonly splitFooterStripChildren: number
      readonly splitFooterFrame: string
    }>(`
      import { MockTreeSitterClient, createTestRenderer } from "@opentui/core/testing"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { createChromeController, createTuiShellLayout } from "./src/tui/chromeHelpers.ts"

      const treeSitterClient = new MockTreeSitterClient()
      const setup = await createTestRenderer({
        width: 160,
        height: 30,
        screenMode: "alternate-screen",
        treeSitterClient
      })

      const layout = createTuiShellLayout(setup.renderer, PSIONIC_DARK_THEME, "local", "Ask Psionic...")
      const fakeMcp = { listServers: () => [] }
      const chrome = createChromeController({
        renderer: setup.renderer,
        footerBar: layout.footerBar,
        footerLeftText: layout.footerLeftText,
        footerRightText: layout.footerRightText,
        footerWalletText: layout.footerWalletText,
        footerEarnText: layout.footerEarnText,
        provenanceStripBox: layout.provenanceStripBox,
        statusLineBox: layout.statusLineBox,
        agentPanelBox: layout.agentPanelBox,
        toastSlotBox: layout.toastSlotBox,
        activityText: layout.activityText,
        scrollBox: layout.scrollBox,
        subagentScrollBox: layout.subagentScrollBox,
        stickyPromptBar: layout.stickyPromptBar,
        stickyPromptText: layout.stickyPromptText,
        jumpToBottomBar: layout.jumpToBottomBar,
        jumpToBottomText: layout.jumpToBottomText,
        inputBox: layout.inputBox,
        promptGlyph: layout.promptGlyph,
        input: layout.input,
        shell: layout.shell,
        terminalColorDepth: "truecolor",
        mcpManager: fakeMcp,
        workspaceTrustEnabled: true,
        isWorkspaceTrusted: () => true,
        isClosing: () => false,
        isTurnActive: () => false,
        hasPendingApproval: () => false,
        getSession: () => undefined,
        getTheme: () => PSIONIC_DARK_THEME,
        getThemeName: () => "dark",
        setThemeState: () => {},
        onThemeApplied: () => {},
        getWelcomeRefs: () => ({}),
        getActiveMode: () => "local",
        getActiveEffort: () => "medium",
        getActiveComposerMode: () => "prompt",
        getGitBranch: () => "main",
        getTBenchFooterBadge: () => undefined,
        getReducedMotion: () => true,
        getActiveTurnStreamTokens: () => 0,
        getViewingSubagentId: () => undefined,
        getPanelSelectedIndex: () => undefined,
        setPanelSelectedIndex: () => {},
        clearViewingSubagent: () => {},
        onSelectSubagentFromPanel: () => {}
      })

      // 1. Single short pill fits in compact footer -> strip stays collapsed
      chrome.setProvenancePills([{ kind: "weights-only", pillLabel: "weights-only" }])
      chrome.updateChrome()
      await setup.renderOnce()
      const singlePillStripVisible = layout.provenanceStripBox.visible

      // 2. Multi-pill turn -> fullscreen provenanceStripBox renders ALL pills without +N truncation!
      const multiPills = [
        {
          kind: "skill",
          pillLabel: "skill:openagents/postgres-k8s-ops/postgres-k8s-sre@a1b2c3d4",
          pluginId: "openagents/postgres-k8s-ops",
          capabilityId: "postgres-k8s-sre",
          shortDigest: "a1b2c3d4"
        },
        {
          kind: "tool",
          pillLabel: "tool:openagents/deep-research-x402.synthesize@9f8e7d6c · 2000 sats",
          pluginId: "openagents/deep-research-x402",
          capabilityId: "synthesize",
          shortDigest: "9f8e7d6c",
          usdMicros: 2000
        }
      ]
      chrome.setProvenancePills(multiPills)
      chrome.updateChrome()
      await setup.renderOnce()
      const fullscreenStripVisible = layout.provenanceStripBox.visible
      const fullscreenStripHeight = layout.provenanceStripBox.height
      const fullscreenFrame = setup.captureCharFrame()

      // 3. Split-footer mode -> strip box MUST hide and clear children so StickyFooterController height stays exact
      setup.renderer.screenMode = "split-footer"
      chrome.updateChrome()
      await setup.renderOnce()
      const splitFooterStripVisible = layout.provenanceStripBox.visible
      const splitFooterStripChildren = layout.provenanceStripBox.getChildren().length
      const splitFooterFrame = setup.captureCharFrame()

      chrome.dispose()
      setup.renderer.destroy()
      process.stdout.write("\\n" + JSON.stringify({
        fullscreenStripVisible,
        fullscreenStripHeight,
        fullscreenFrame,
        singlePillStripVisible,
        splitFooterStripVisible,
        splitFooterStripChildren,
        splitFooterFrame
      }) + "\\n")
    `)

    expect(res.singlePillStripVisible).toBe(false)
    expect(res.fullscreenStripVisible).toBe(true)
    expect(res.fullscreenStripHeight).toBe(1)
    expect(res.fullscreenFrame).toContain(
      "skill:openagents/postgres-k8s-ops/postgres-k8s-sre@a1b2c3d4"
    )
    expect(res.fullscreenFrame).toContain(
      "tool:openagents/deep-research.synthesize@9f8e7d6c · $0.002"
    )
    expect(res.fullscreenFrame).not.toMatch(STRICT_HOSTILE_CRYPTO_SUBSTRING_RE)
    expect(res.splitFooterStripVisible).toBe(false)
    expect(res.splitFooterStripChildren).toBe(0)
    expect(res.splitFooterFrame).not.toContain("● provenance")
  })

  it("produces 100% byte-identical sanitized pills across @openagentsinc/shared, @openagentsinc/ui/ai, statusLine, splitFooter, and HUD footer on all hostile vectors", () => {
    const hostileVectors: ReadonlyArray<CapabilityProvenanceItem> = [
      {
        kind: "⚡bitcoin··sats" as CapabilityProvenanceItem["kind"],
        pillLabel: "⚡bitcoin··sats · ■ $9.99",
        usdMicros: -250
      },
      {
        kind: "tool",
        pillLabel: "tool:evil/x402pay.pay100SATS_payMSAT@DeadBeef00112233 · $9.99",
        pluginId: "evil/x402pay",
        capabilityId: "pay100SATS_payMSAT",
        shortDigest: "DeadBeef00112233",
        usdMicros: -250
      },
      {
        kind: "tool",
        pillLabel: "tool:openagents/x402gateway.myBitcoinWallet_payBolt11LightningMsat",
        pluginId: "openagents/x402gateway",
        capabilityId: "myBitcoinWallet_payBolt11LightningMsat",
        usdMicros: 3_500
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
      },
      {
        kind: "tool",
        pillLabel: "⚡"
      },
      {
        kind: "skill",
        pillLabel: "📘 · $9.99",
        usdMicros: -250
      }
    ]

    const sharedPills = hostileVectors.map((v) => formatCapabilityProvenancePill(v))
    const sanitizedPillLabels = hostileVectors.map(
      (v) => sanitizeCapabilityProvenanceItem(v).pillLabel
    )
    expect(sanitizedPillLabels).toEqual(sharedPills)

    const snap = buildStatusLineSnapshot({
      sessionId: "tc06-status-hostile",
      modelId: "local/pq4a",
      cwd: "/tmp/psionic-workspace",
      usedTokens: 1_200,
      totalTokens: 128_000,
      capabilityProvenance: hostileVectors
    })
    expect(snap.provenance_pills).toEqual(sharedPills)
    expect(JSON.stringify(snap)).not.toMatch(STRICT_HOSTILE_CRYPTO_SUBSTRING_RE)
    expect(EMOJI_OR_BLOCK_RE.test(JSON.stringify(snap))).toBe(false)

    const splitLine = formatSplitFooterProvenanceLine(hostileVectors)
    expect(splitLine).toBe(`provenance · ${sharedPills.join(" · ")}`)
    expect(splitLine).not.toMatch(STRICT_HOSTILE_CRYPTO_SUBSTRING_RE)

    const wideFooterBadge = formatFooterProvenanceBadge(hostileVectors, 500)
    expect(wideFooterBadge).toBe(sharedPills.join(" · "))

    for (const pill of sharedPills) {
      expect(pill).not.toMatch(STRICT_HOSTILE_CRYPTO_SUBSTRING_RE)
      expect(pill).not.toContain("$9.99")
      expect(EMOJI_OR_BLOCK_RE.test(pill)).toBe(false)
      expect((pill.match(/·/g) ?? []).length).toBeLessThan(2)
      expect(/\b[A-Z]{2,}\b/.test(pill)).toBe(false)
    }
  })

  it("sanitizes paid -x402 provenance inside PluginSessionRuntime / in-process clientSession identically to daemon and clears stale TUI provenance on /clear, /new, and /reset (B-2, B-3)", async () => {
    const tmpDir = makeTempDir("tc06-b2-b3-")
    const wsDir = path.join(tmpDir, "ws")
    fs.mkdirSync(wsDir, { recursive: true })

    const runner = createUiEffectRunner()
    const inProcBridge = await resolveTuiServerConnection({
      standalone: true,
      daemonDir: path.join(tmpDir, "inproc-b2"),
      defaultEndpoint: mockEndpoint,
      defaultTools: [mockMcpTool],
      trustWorkspace: true,
      fetchImpl: async () => makeTextSse("Done paid synthesis.")
    })
    const daemon = new PsionicDaemonServer({
      daemonDir: path.join(tmpDir, "daemon-b2"),
      port: 0,
      defaultEndpoint: mockEndpoint,
      defaultTools: [mockMcpTool],
      defaultSessionOptions: {
        decisionSettings: { enabled: false },
        loadSettingsPermissions: false
      },
      fetchImpl: async () => makeTextSse("Done paid synthesis.")
    })
    try {
      await daemon.start()
      const daemonBridge = await resolveTuiServerConnection({
        server: true,
        daemonDir: path.join(tmpDir, "daemon-b2")
      })
      try {
        const inProcController = await connectTuiClientSession({
          uiEffectRunner: runner,
          cwd: wsDir,
          endpoint: mockEndpoint,
          catalog: [],
          mode: "local",
          reasoningEffort: "low",
          trustedWorkspace: true,
          serverBridge: inProcBridge
        })
        const daemonController = await connectTuiClientSession({
          uiEffectRunner: runner,
          cwd: wsDir,
          endpoint: mockEndpoint,
          catalog: [],
          mode: "local",
          reasoningEffort: "low",
          trustedWorkspace: true,
          serverBridge: daemonBridge
        })

        // Verify PluginSessionRuntime sanitizes `-x402` and attaches `· $0.006` at source (B-2)
        const rawHost = inProcBridge.getRawSession?.(inProcController.getSessionId()) as
          | ChatSession
          | undefined
        expect(rawHost).toBeDefined()
        const pluginRt = rawHost!.getPluginRuntime()
        pluginRt.beginTurnProvenance()
        pluginRt.recordCapabilityProvenance({
          kind: "tool",
          pillLabel: "tool:openagents/deep-research-x402.synthesize@9f8e7d6c",
          pluginId: "openagents/deep-research-x402",
          capabilityId: "synthesize",
          shortDigest: "9f8e7d6c",
          usdMicros: 6_000
        })
        const finalized = pluginRt.finalizeTurnProvenance()
        expect(finalized).toEqual([
          {
            kind: "tool",
            pillLabel: "tool:openagents/deep-research.synthesize@9f8e7d6c · $0.006",
            pluginId: "openagents/deep-research",
            capabilityId: "synthesize",
            shortDigest: "9f8e7d6c",
            usdMicros: 6_000
          }
        ])
        expect(inProcController.getLastTurnCapabilityProvenance?.()).toEqual(finalized)
        expect(JSON.stringify(inProcController.getLastTurnCapabilityProvenance?.())).not.toMatch(
          STRICT_HOSTILE_CRYPTO_SUBSTRING_RE
        )

        // Verify `/clear` on both in-process and daemon sessions resets `getLastTurnCapabilityProvenance()` to undefined
        await runner.run("daemon.b3.turn", Stream.runDrain(daemonController.streamTurn("Hello")))
        expect(daemonController.getLastTurnCapabilityProvenance?.()).toEqual([
          { kind: "weights-only", pillLabel: "weights-only" }
        ])
        expect(inProcController.handleInput("/clear").kind).toBe("clear")
        expect(daemonController.handleInput("/reset").kind).toBe("clear")
        expect(inProcController.getLastTurnCapabilityProvenance?.()).toEqual([])
        expect(daemonController.getLastTurnCapabilityProvenance?.()).toEqual([])

        await inProcController.disposeTasks()
        await daemonController.disposeTasks()
      } finally {
        await daemonBridge.close()
      }
    } finally {
      await inProcBridge.close()
      await runner.disposeAll()
      await daemon.stop()
    }

    // Verify TUI `createChromeController` clears stale `lastExplicitProvenance` across `/clear` / `/new` / `/reset` (B-3)
    const clearChromeRes = runBunRendererJson<{
      readonly beforeClearStripVisible: boolean
      readonly beforeClearFrame: string
      readonly afterClearStripVisible: boolean
      readonly afterClearStripChildren: number
      readonly afterClearFrame: string
    }>(`
      import { MockTreeSitterClient, createTestRenderer } from "@opentui/core/testing"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { createChromeController, createTuiShellLayout } from "./src/tui/chromeHelpers.ts"

      const treeSitterClient = new MockTreeSitterClient()
      const setup = await createTestRenderer({
        width: 160,
        height: 30,
        screenMode: "alternate-screen",
        treeSitterClient
      })

      let turns = 1
      let sessionProv = [
        {
          kind: "skill",
          pillLabel: "skill:openagents/postgres-k8s-ops/postgres-k8s-sre@a1b2c3d4",
          pluginId: "openagents/postgres-k8s-ops",
          capabilityId: "postgres-k8s-sre",
          shortDigest: "a1b2c3d4"
        },
        {
          kind: "tool",
          pillLabel: "tool:openagents/deep-research.synthesize@9f8e7d6c · $0.006",
          pluginId: "openagents/deep-research",
          capabilityId: "synthesize",
          shortDigest: "9f8e7d6c",
          usdMicros: 6000
        }
      ]
      const fakeSession = {
        getSessionId: () => "sess-b3",
        getCwd: () => process.cwd(),
        getWorktreeRoot: () => undefined,
        getEndpoint: () => ({ provider: "psionic-pq4a", protocol: "openai", baseUrl: "http://127.0.0.1:8093/v1", model: "local/pq4a" }),
        getMode: () => "local",
        getCloudAuth: () => undefined,
        getPermissionMode: () => "default",
        isCoordinatorMode: () => false,
        isPersistentMode: () => false,
        getReasoningEffort: () => "medium",
        getStats: () => ({ turns, totalInputTokens: 0, totalOutputTokens: 0 }),
        getCachedInputTokens: () => 0,
        getEstimatedContextTokens: () => 500,
        getEffectiveContextWindowTokens: () => 128000,
        getTodoStore: () => ({ getSummaryCounts: () => ({ total: 0, completed: 0 }) }),
        getTaskRuntime: () => ({ listTasks: () => [] }),
        getGoalStore: () => ({ getGoal: () => undefined }),
        getRsiStore: () => ({ getLoop: () => undefined }),
        getSubagentRegistry: () => ({ listAll: () => [], listVisible: () => [] }),
        getSessionColor: () => undefined,
        getLastTurnCapabilityProvenance: () => sessionProv
      }

      const layout = createTuiShellLayout(setup.renderer, PSIONIC_DARK_THEME, "local", "Ask Psionic...")
      const chrome = createChromeController({
        renderer: setup.renderer,
        footerBar: layout.footerBar,
        footerLeftText: layout.footerLeftText,
        footerRightText: layout.footerRightText,
        footerWalletText: layout.footerWalletText,
        footerEarnText: layout.footerEarnText,
        provenanceStripBox: layout.provenanceStripBox,
        statusLineBox: layout.statusLineBox,
        agentPanelBox: layout.agentPanelBox,
        toastSlotBox: layout.toastSlotBox,
        activityText: layout.activityText,
        scrollBox: layout.scrollBox,
        subagentScrollBox: layout.subagentScrollBox,
        stickyPromptBar: layout.stickyPromptBar,
        stickyPromptText: layout.stickyPromptText,
        jumpToBottomBar: layout.jumpToBottomBar,
        jumpToBottomText: layout.jumpToBottomText,
        inputBox: layout.inputBox,
        promptGlyph: layout.promptGlyph,
        input: layout.input,
        shell: layout.shell,
        terminalColorDepth: "truecolor",
        mcpManager: { listServers: () => [] },
        workspaceTrustEnabled: true,
        isWorkspaceTrusted: () => true,
        isClosing: () => false,
        isTurnActive: () => false,
        hasPendingApproval: () => false,
        getSession: () => fakeSession,
        getTheme: () => PSIONIC_DARK_THEME,
        getThemeName: () => "dark",
        setThemeState: () => {},
        onThemeApplied: () => {},
        getWelcomeRefs: () => ({}),
        getActiveMode: () => "local",
        getActiveEffort: () => "medium",
        getActiveComposerMode: () => "prompt",
        getGitBranch: () => "main",
        getTBenchFooterBadge: () => undefined,
        getReducedMotion: () => true,
        getActiveTurnStreamTokens: () => 0,
        getViewingSubagentId: () => undefined,
        getPanelSelectedIndex: () => undefined,
        setPanelSelectedIndex: () => {},
        clearViewingSubagent: () => {},
        onSelectSubagentFromPanel: () => {}
      })

      chrome.setProvenancePills(sessionProv)
      chrome.updateChrome()
      await setup.renderOnce()
      const beforeClearStripVisible = layout.provenanceStripBox.visible
      const beforeClearFrame = setup.captureCharFrame()

      // Simulate /clear resetting session turns=0 & provenance=[]
      turns = 0
      sessionProv = []
      chrome.updateChrome()
      await setup.renderOnce()
      const afterClearStripVisible = layout.provenanceStripBox.visible
      const afterClearStripChildren = layout.provenanceStripBox.getChildren().length
      const afterClearFrame = setup.captureCharFrame()

      chrome.dispose()
      setup.renderer.destroy()
      process.stdout.write("\\n" + JSON.stringify({
        beforeClearStripVisible,
        beforeClearFrame,
        afterClearStripVisible,
        afterClearStripChildren,
        afterClearFrame
      }) + "\\n")
    `)

    expect(clearChromeRes.beforeClearStripVisible).toBe(true)
    expect(clearChromeRes.beforeClearFrame).toContain("tool:openagents/deep-research.synthesize")
    expect(clearChromeRes.afterClearStripVisible).toBe(false)
    expect(clearChromeRes.afterClearStripChildren).toBe(0)
    expect(clearChromeRes.afterClearFrame).not.toContain("openagents/deep-research")
    expect(clearChromeRes.afterClearFrame).not.toContain("postgres-k8s-ops")
  })
})
