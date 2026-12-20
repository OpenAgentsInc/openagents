// Firm reason: 6 (Comprehensive Vitest verification suite for #14948 ARC-05 Desktop MessageChannelMain 16ms coalescer + credit backpressure, worker_threads file search, and workspace-keyed LspStdioClient ideLspHover/ideLspDefinition IPC).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { MessageChannel } from "node:worker_threads"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("electron", () => ({
  app: {
    setBadgeCount: () => true,
    dock: { bounce: () => 0, setBadge: () => {} }
  },
  BrowserWindow: {
    getAllWindows: () => [],
    fromWebContents: () => null
  },
  Notification: {
    isSupported: () => false
  },
  shell: {
    showItemInFolder: () => {}
  },
  contextBridge: {
    exposeInMainWorld: () => {}
  },
  ipcRenderer: {
    invoke: async () => ({}),
    on: () => {},
    removeListener: () => {},
    send: () => {}
  },
  webUtils: {
    getPathForFile: () => ""
  }
}))

import {
  LspFrameDecoder,
  LspStdioClient,
  encodeLspFrame
} from "@openagentsinc/agent/lsp/lspStdioClient.ts"
import type { OpenAgentsEngine, OpenAgentsEngineEvent } from "@openagentsinc/agent"
import { attachPreloadStreamPort, type PreloadTransferablePortLike } from "../preload/index.ts"
import { OA_IPC } from "../shared/ipc.ts"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import { createDesktopEngineEventHandler } from "./engineEventBridge.ts"
import {
  disposeFilesSearchWorker,
  getFilesSearchWorkerStats,
  searchWorkspaceFiles
} from "./ide/files.ts"
import {
  createDesktopWorkspaceLspManager,
  handleFilesIdeInvoke,
  isFilesIdeMethod
} from "./ipc/files.ts"
import type { IdeInvokeContext } from "./ipc/ipcTypes.ts"
import { DEFAULT_DESKTOP_PREFS } from "./storage.ts"
import {
  createDesktopWindowBus,
  type DesktopMessagePortLike
} from "./windows/windowBus.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await disposeFilesSearchWorker()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("ARC-05 (#14948) — Desktop MessageChannelMain 16ms Stream Coalescer, Worker File Search & Shared LSP IPC", () => {
  it("transfers port2 to preload, coalesces rapid deltas in a 16ms window, flushes immediately before approvals/lifecycle events, and enforces credit/ack backpressure", async () => {
    const ipcSent: Array<{ readonly channel: string; readonly payload: unknown }> = []
    const preloadPortListeners: Array<
      (ev: { readonly ports?: ReadonlyArray<PreloadTransferablePortLike> }, meta: unknown) => void
    > = []

    const fakePreloadIpc = {
      on: (_ch: string, fn: (ev: { readonly ports?: ReadonlyArray<PreloadTransferablePortLike> }, meta: unknown) => void) => {
        preloadPortListeners.push(fn)
      },
      removeListener: (_ch: string, fn: (ev: { readonly ports?: ReadonlyArray<PreloadTransferablePortLike> }, meta: unknown) => void) => {
        const idx = preloadPortListeners.indexOf(fn)
        if (idx >= 0) preloadPortListeners.splice(idx, 1)
      }
    }

    const receivedEvents: Array<Record<string, unknown>> = []
    const receivedIdeEvents: Array<Record<string, unknown>> = []
    const detachPreload = attachPreloadStreamPort(fakePreloadIpc, {
      onEvent: (ev) => receivedEvents.push(ev),
      onIdeEvent: (ev) => receivedIdeEvents.push(ev)
    })

    const wcHandlers = new Map<string, Array<() => void>>()
    const winHandlers = new Map<string, Array<() => void>>()
    let destroyed = false
    const mockWin = {
      isDestroyed: () => destroyed,
      isFocused: () => true,
      flashFrame: () => {},
      on: (ev: string, fn: () => void) => {
        winHandlers.set(ev, [...(winHandlers.get(ev) ?? []), fn])
      },
      webContents: {
        isDestroyed: () => destroyed,
        send: (channel: string, payload: unknown) => {
          ipcSent.push({ channel, payload })
        },
        postMessage: (channel: string, meta: unknown, transfer?: Array<unknown>) => {
          if (channel === OA_IPC.STREAM_PORT && transfer?.[0]) {
            const p2 = transfer[0] as PreloadTransferablePortLike
            for (const fn of [...preloadPortListeners]) {
              fn({ ports: [p2] }, meta)
            }
          }
        },
        on: (ev: string, fn: () => void) => {
          wcHandlers.set(ev, [...(wcHandlers.get(ev) ?? []), fn])
        }
      }
    } as unknown as import("electron").BrowserWindow

    const rt = {
      activeCwd: "/tmp/ws",
      recentCwds: ["/tmp/ws"],
      authVerified: false,
      localOnlyMode: true,
      gitRefreshInFlight: null,
      lastGitSnapshot: null,
      lastGitRefreshAt: 0,
      prefs: { ...DEFAULT_DESKTOP_PREFS, notificationsEnabled: false },
      pendingApprovalIds: new Set<string>(),
      pendingQuestions: new Map<string, unknown>(),
      replyPreviewByConv: new Map<string, string>(),
      qwen4TelemetryHub: null,
      authCoordinator: {
        verifyAuthStateAsync: async () => {},
        verifyAuthStateOnRecovery: async () => {}
      }
    } as unknown as DesktopRuntime

    const windowBus = createDesktopWindowBus({
      windows: {
        register: () => {},
        all: () => [mockWin],
        getPrimary: () => mockWin,
        broadcast: (channel: string, payload: unknown) => {
          mockWin.webContents.send(channel, payload)
        }
      } as unknown as Parameters<typeof createDesktopWindowBus>[0]["windows"],
      getRuntime: () => rt,
      coalesceMs: 16,
      highWaterMark: 4,
      lowWaterMark: 2,
      createMessageChannel: () => {
        const ch = new MessageChannel()
        ch.port1.unref()
        ch.port2.unref()
        return {
          port1: ch.port1 as unknown as DesktopMessagePortLike,
          port2: ch.port2 as unknown as DesktopMessagePortLike
        }
      }
    })

    // Before did-finish-load / MessagePort handshake, events fall back cleanly to IPC send
    windowBus.attachWindowListeners(mockWin, () => {})
    windowBus.pushEventToWeb({ kind: "turn_started", conversationId: "conv_1" })
    expect(ipcSent.some((m) => m.channel === OA_IPC.EVENT)).toBe(true)

    // Trigger did-finish-load -> transfers port2 to preload -> preload replies { type: "ready" }
    for (const fn of wcHandlers.get("did-finish-load") ?? []) fn()
    await new Promise((r) => setTimeout(r, 20))
    expect(windowBus.getWindowStreamStats?.(mockWin)?.ready).toBe(true)

    receivedEvents.length = 0
    receivedIdeEvents.length = 0
    const ipcCountBeforePort = ipcSent.length

    const engine = {
      isTurnActive: () => false,
      getDiagnostics: () => ({ ok: true })
    } as unknown as OpenAgentsEngine

    const logger = {
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {}
    } as unknown as Parameters<typeof createDesktopEngineEventHandler>[0]["logger"]

    const onEngineEvent = createDesktopEngineEventHandler({
      logger,
      windowBus,
      getRuntime: () => rt,
      getEngine: () => engine
    })

    // Emit 5 rapid reply deltas in the same tick -> coalesced within 16ms window into 1 frame!
    onEngineEvent({ kind: "reply", conversationId: "conv_1", text: "Hello" } as unknown as OpenAgentsEngineEvent)
    onEngineEvent({ kind: "reply", conversationId: "conv_1", text: " " } as unknown as OpenAgentsEngineEvent)
    onEngineEvent({ kind: "reply", conversationId: "conv_1", text: "world" } as unknown as OpenAgentsEngineEvent)
    onEngineEvent({ kind: "reply", conversationId: "conv_1", text: "!" } as unknown as OpenAgentsEngineEvent)
    expect(receivedEvents).toHaveLength(0)

    await new Promise((r) => setTimeout(r, 35))
    expect(receivedEvents).toHaveLength(1)
    expect(receivedEvents[0]?.["text"]).toBe("Hello world!")
    // Zero legacy IPC sends occurred while MessagePort was active
    expect(ipcSent.length).toBe(ipcCountBeforePort)

    // Lifecycle/approval event flushes buffered delta IMMEDIATELY in causal order
    receivedEvents.length = 0
    receivedIdeEvents.length = 0
    onEngineEvent({ kind: "reply", conversationId: "conv_1", text: "Before approval..." } as unknown as OpenAgentsEngineEvent)
    onEngineEvent({
      kind: "permission_asked",
      id: "perm_99",
      action: "bash",
      resources: ["npm test"],
      message: "Run tests?"
    } as unknown as OpenAgentsEngineEvent)

    await new Promise((r) => setTimeout(r, 20))
    expect(receivedEvents.map((e) => e["text"])).toEqual(["Before approval..."])
    expect(receivedIdeEvents.some((e) => e["kind"] === "permission_asked")).toBe(true)

    // Verify credit/ack backpressure directly on DesktopStreamPortSession
    const rawCh = new MessageChannel()
    rawCh.port1.unref()
    rawCh.port2.unref()
    const manualFrames: Array<unknown> = []
    rawCh.port2.on("message", (msg) => {
      manualFrames.push(msg)
    })
    rawCh.port2.start()

    const { DesktopStreamPortSession } = await import("./windows/windowBus.ts")
    const bpSession = new DesktopStreamPortSession({
      streamId: "bp_test",
      port: rawCh.port1 as unknown as DesktopMessagePortLike,
      highWaterMark: 3,
      lowWaterMark: 1,
      autoReady: true
    })

    for (let i = 1; i <= 6; i += 1) {
      bpSession.sendOrQueue("event", { kind: "step", step: i })
    }
    // Only highWaterMark (3) frames sent; remaining 3 queued while paused!
    expect(bpSession.isPaused()).toBe(true)
    expect(bpSession.getStats().sentFrames).toBe(3)
    expect(bpSession.getStats().queuedFrames).toBe(3)

    // Renderer sends ack up to seq 2 -> inFlight drops to 1 (<= lowWaterMark) -> resumes and drains!
    rawCh.port2.postMessage({ type: "ack", seq: 2 })
    await new Promise((r) => setTimeout(r, 20))
    expect(bpSession.getStats().sentFrames).toBe(5)

    rawCh.port2.postMessage({ type: "ack", seq: 5 })
    await new Promise((r) => setTimeout(r, 20))
    expect(bpSession.getStats().sentFrames).toBe(6)
    expect(bpSession.getStats().queuedFrames).toBe(0)
    expect(manualFrames).toHaveLength(6)

    bpSession.close()
    rawCh.port2.close()
    destroyed = true
    for (const fn of winHandlers.get("closed") ?? []) fn()
    windowBus.disposeStreamPorts?.()
    detachPreload()
  })

  it("offloads searchWorkspaceFiles to node:worker_threads with fuzzy subsequence fallback and clean disposal", async () => {
    const ws = makeTempDir("arc05-files-worker-")
    fs.mkdirSync(path.join(ws, "src", "components"), { recursive: true })
    fs.mkdirSync(path.join(ws, "node_modules", "ignored-pkg"), { recursive: true })
    fs.writeFileSync(path.join(ws, "src", "index.ts"), "export const main = 1;\n", "utf8")
    fs.writeFileSync(
      path.join(ws, "src", "components", "StreamPortViewer.tsx"),
      "export const StreamPortViewer = () => null;\n",
      "utf8"
    )
    fs.writeFileSync(path.join(ws, "node_modules", "ignored-pkg", "index.ts"), "ignored\n", "utf8")

    const beforeStats = getFilesSearchWorkerStats()
    const exact = await searchWorkspaceFiles(ws, "index")
    expect(exact).toEqual(["src/index.ts"])

    const afterStats = getFilesSearchWorkerStats()
    expect(afterStats.workerExecutions).toBeGreaterThan(beforeStats.workerExecutions)

    // Fuzzy subsequence fallback when zero literal substring matches exist
    const fuzzy = await searchWorkspaceFiles(ws, "spvwr")
    expect(fuzzy).toContain("src/components/StreamPortViewer.tsx")

    // Single-thread fallback works identically
    const fallbackRes = await searchWorkspaceFiles(ws, "StreamPort", 20, { useWorker: false })
    expect(fallbackRes).toEqual(["src/components/StreamPortViewer.tsx"])

    await disposeFilesSearchWorker()
    expect(getFilesSearchWorkerStats().workerRunning).toBe(false)
  })

  it("exposes ideLspHover and ideLspDefinition over workspace-keyed shared LspStdioClient with idle shutdown", async () => {
    expect(isFilesIdeMethod("ideLspHover")).toBe(true)
    expect(isFilesIdeMethod("ideLspDefinition")).toBe(true)
    expect(typeof LspStdioClient).toBe("function")
    expect(typeof LspFrameDecoder).toBe("function")
    expect(typeof encodeLspFrame).toBe("function")

    const ws = makeTempDir("arc05-desktop-lsp-")
    const canonWs = fs.realpathSync(ws)
    fs.mkdirSync(path.join(canonWs, "src"), { recursive: true })
    const targetFile = path.join(canonWs, "src", "math.ts")
    fs.writeFileSync(
      targetFile,
      ["export function computeDelta(a: number, b: number): number {", "  return a + b", "}"].join("\n"),
      "utf8"
    )
    const targetUri = pathToFileURL(targetFile).href

    // Write a minimal real stdio JSON-RPC 2.0 LSP server script
    const serverScript = path.join(canonWs, "mock-lsp-server.cjs")
    fs.writeFileSync(
      serverScript,
      `"use strict";
let buf = Buffer.alloc(0);
function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  process.stdout.write("Content-Length: " + body.byteLength + "\\r\\n\\r\\n");
  process.stdout.write(body);
}
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const sep = buf.indexOf("\\r\\n\\r\\n");
    if (sep === -1) break;
    const header = buf.subarray(0, sep).toString("ascii");
    const m = /content-length:\\s*(\\d+)/i.exec(header);
    if (!m) { buf = buf.subarray(sep + 4); continue; }
    const len = parseInt(m[1], 10);
    if (buf.byteLength < sep + 4 + len) break;
    const msg = JSON.parse(buf.subarray(sep + 4, sep + 4 + len).toString("utf8"));
    buf = buf.subarray(sep + 4 + len);
    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { capabilities: { hoverProvider: true, definitionProvider: true } } });
    } else if (msg.method === "textDocument/hover") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          contents: { kind: "markdown", value: "function computeDelta(a: number, b: number): number" },
          range: { start: { line: 0, character: 16 }, end: { line: 0, character: 28 } }
        }
      });
    } else if (msg.method === "textDocument/definition") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: [{
          uri: ${JSON.stringify(targetUri)},
          range: { start: { line: 0, character: 16 }, end: { line: 0, character: 28 } }
        }]
      });
    } else if (msg.method === "shutdown") {
      send({ jsonrpc: "2.0", id: msg.id, result: null });
    } else if (msg.method === "exit") {
      process.exit(0);
    }
  }
});
`,
      "utf8"
    )

    const lspManager = createDesktopWorkspaceLspManager({
      idleTimeoutMs: 120,
      servers: [
        {
          id: "mock-ts-lsp",
          command: process.execPath,
          args: [serverScript],
          extensions: [".ts"]
        }
      ]
    })

    const ctx = {
      ensureRuntime: () => ({
        activeCwd: canonWs,
        authVerified: true,
        localOnlyMode: true,
        prefs: DEFAULT_DESKTOP_PREFS,
        cwdSwitcher: { requestSwitch: async () => ({ ok: true }) }
      }),
      refreshGitStatusAndPush: async () => ({}),
      pickWorkingDirectory: async () => {}
    } as unknown as IdeInvokeContext

    try {
      const hoverRes = await handleFilesIdeInvoke(
        ctx,
        "ideLspHover",
        { relPath: "src/math.ts", line: 1, column: 18 },
        { lspManager }
      )
      expect(hoverRes["ok"]).toBe(true)
      expect(hoverRes["found"]).toBe(true)
      expect(String(hoverRes["contents"])).toContain("computeDelta")

      const defRes = await handleFilesIdeInvoke(
        ctx,
        "ideLspDefinition",
        { relPath: "src/math.ts", line: 1, symbol: "computeDelta" },
        { lspManager }
      )
      expect(defRes["ok"]).toBe(true)
      const defs = defRes["definitions"] as ReadonlyArray<Record<string, unknown>>
      expect(defs).toHaveLength(1)
      expect(defs[0]?.["filePath"]).toBe("src/math.ts")
      expect(defs[0]?.["startLine"]).toBe(1)
      expect(lspManager.getActiveClientCount()).toBe(1)

      // Path traversal outside workspace is rejected fail-closed
      const outsideRes = await handleFilesIdeInvoke(
        ctx,
        "ideLspHover",
        { relPath: "../outside.ts", line: 1 },
        { lspManager }
      )
      expect(outsideRes["ok"]).toBe(false)

      // Idle timer automatically disposes client after 120ms
      await new Promise((r) => setTimeout(r, 200))
      expect(lspManager.getActiveClientCount()).toBe(0)
    } finally {
      lspManager.disposeAll()
    }
  })
})
