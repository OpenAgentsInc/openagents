// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest"
import { afterEach } from "vitest"
import {
  getInitialDesktopMeta,
  invokeDesktopRpc,
  isDesktopHost,
  setDesktopBridgeTestAdapter,
  subscribeDesktopEvents,
  type DesktopBridgeEvent
} from "../client/services/DesktopBridge.ts"
import {
  legacyDesktopChatToSnapshot,
  reduceWorkerEventToSnapshot,
  type DesktopHostState
} from "@openagentsinc/shared/desktop-bridge.ts"
import { DESKTOP_BRIDGE_VERSION, type OpenAgentsDesktopBridge } from "@openagentsinc/shared/desktop-host-bridge.ts"
import { parseWorkerLine, type SessionSnapshot } from "@openagentsinc/shared/wire.ts"

afterEach(() => {
  setDesktopBridgeTestAdapter(null)
  if (typeof window !== "undefined") {
    const win = window as unknown as Record<string, unknown>
    delete win["OpenAgentsDesktop"]
  }
})

describe("DesktopBridge shared reducers & Electron OpenAgentsDesktop adapter", () => {
  it("folds interleaved local oa-worker NDJSON lines into ActivityItems", () => {
    let snap: SessionSnapshot = {
      sessionId: "local-1",
      seq: 1,
      status: "ready",
      activeTurn: 0,
      title: "",
      cwd: "/Users/dev/work/openagents",
      model: "local",
      messages: [],
      pendingPermit: null,
      todos: [],
      stats: null,
      lastError: null,
      workerPid: null
    }
    const counters = { nextMsgSeq: 0, nextToolSeq: 0 }
    const lines = [
      JSON.stringify({ kind: "turn", turn: 1, source: "user", id: "t1", text: "Check git status" }),
      JSON.stringify({ kind: "thought", text: "Inspecting repository status first." }),
      JSON.stringify({ kind: "ask", command: "git status -s", ticket: 1 }),
      JSON.stringify({ kind: "command", command: "git status -s", exit: 0, timed_out: false, output: "M README.md" }),
      JSON.stringify({ kind: "thought", text: "Only README.md is modified." }),
      JSON.stringify({ kind: "reply", text: "Only `README.md` is modified." }),
      JSON.stringify({ kind: "stats", ttft_ms: 420, decode_ms: 800, output_tokens: 48 }),
      JSON.stringify({ kind: "ended", ending: "finished", text: "Only `README.md` is modified." })
    ]

    for (const raw of lines) {
      const ev = parseWorkerLine(raw)
      expect(ev).not.toBeNull()
      snap = reduceWorkerEventToSnapshot(snap, ev!, counters, 1_700_000_000_000)
    }

    expect(snap.status).toBe("ready")
    expect(snap.messages).toHaveLength(2)
    const asst = snap.messages[1]!
    expect(asst.role).toBe("assistant")
    expect(asst.text).toBe("Only `README.md` is modified.")
    expect(asst.activity?.map((a) => a.kind)).toEqual(["thought", "command", "thought"])
    expect(asst.stats?.ttftMs).toBe(420)
  })

  it("converts legacy ~/.openagents/chats/<id>.json transcripts into SessionSnapshot", () => {
    const legacy = JSON.stringify({
      model: "inkling-2-mini",
      turns: [
        {
          ask: "Explain Psionic",
          thought: "Summarizing local Metal kernels.",
          reply: "Psionic runs Inkling 2 Mini natively on Apple Silicon Metal.",
          cmds: [{ kind: "view", path: "psionic/README.md" }]
        }
      ]
    })
    const snap = legacyDesktopChatToSnapshot("legacy-42", legacy, {
      title: "Psionic overview",
      cwd: "/Users/dev/work/openagents"
    })
    expect(snap.title).toBe("Psionic overview")
    expect(snap.model).toBe("inkling-2-mini")
    expect(snap.messages).toHaveLength(2)
    expect(snap.messages[0]!.text).toBe("Explain Psionic")
    expect(snap.messages[1]!.text).toContain("Apple Silicon Metal")
    expect(snap.messages[1]!.tools).toHaveLength(1)
  })

  it("routes DesktopBridge detection, app.getState, and events through window.OpenAgentsDesktop with browser fallback", async () => {
    expect(isDesktopHost()).toBe(false)
    expect(getInitialDesktopMeta()).toBeNull()
    await expect(invokeDesktopRpc("app.getState")).rejects.toThrow(/DesktopBridge unavailable/)

    let shortcutListener: ((action: string) => void) | null =
      null as ((action: string) => void) | null
    const mockElectron: OpenAgentsDesktopBridge = {
      bridgeVersion: DESKTOP_BRIDGE_VERSION,
      initialState: {
        bridgeVersion: DESKTOP_BRIDGE_VERSION,
        origin: "https://openagents.com",
        os: "macos",
        version: "1.0.0-rc15",
        channel: "dev",
        commit: "abc1234",
        isDevBuild: true,
        appVersionLabel: "1.0.0-rc15 (abc1234)",
        cwd: "/Users/dev/work/openagents",
        recentCwds: ["/Users/dev/work/openagents"],
        theme: {
          id: "institute-noir",
          isDark: true,
          backgroundColor: "#09090a",
          symbolColor: "#f3f2ee"
        },
        nativeTheme: {
          shouldUseDarkColors: true,
          shouldUseHighContrastColors: false,
          shouldDifferentiateWithoutColor: false
        },
        navigation: { canGoBack: false, canGoForward: false },
        systemLocale: "en-US"
      },
      capabilities: {
        localAgent: true,
        localIde: true,
        localPsionic: true,
        haptics: true,
        autoUpdater: true
      },
      window: {
        updateTrafficLightPosition: () => {},
        titlebarDoubleClick: () => {},
        setFullScreen: () => {},
        openNewWindow: () => {},
        setDockBadge: () => {},
        onFocus: () => () => {},
        onFullScreenChange: () => () => {}
      },
      theme: {
        reportThemeChange: () => {},
        onNativeThemeChange: () => () => {}
      },
      navigation: {
        goBack: () => {},
        goForward: () => {},
        onNavigationStateChange: () => () => {},
        onShortcut: (fn) => {
          shortcutListener = fn
          return () => {
            shortcutListener = null
          }
        },
        onDeepLink: () => () => {}
      },
      native: {
        revealInFileManager: async () => true,
        getPathForFile: () => "",
        onSystemSuspend: () => () => {},
        onSystemResume: () => () => {}
      },
      agent: {
        postMessage: () => {},
        onEvent: () => () => {},
        onAck: () => () => {},
        onRpc: () => () => {}
      },
      ide: {
        invoke: (async (method: string) => {
          if (method === "ideGetState") {
            return {
              cwd: "/Users/dev/work/openagents",
              git: { branch: "main", files: ["README.md"] },
              prefs: { selectedModel: "google/gemini-4-neon" },
              models: [{ id: "google/gemini-4-neon", name: "Gemini 4 Neon" }]
            }
          }
          return { ok: true }
        }) as OpenAgentsDesktopBridge["ide"]["invoke"],
        onEvent: () => () => {}
      }
    }

    ;(window as unknown as Record<string, unknown>)["OpenAgentsDesktop"] = mockElectron
    expect(isDesktopHost()).toBe(true)
    expect(getInitialDesktopMeta()?.os).toBe("macos")
    expect(getInitialDesktopMeta()?.apiOrigin).toBe("https://openagents.com")

    const state = await invokeDesktopRpc<DesktopHostState>("app.getState")
    expect(state.folder).toBe("/Users/dev/work/openagents")
    expect(state.folderLabel).toBe("openagents")
    expect(state.gitBranch).toBe("main")
    expect(state.gitDirty).toBe(true)
    expect(state.defaultModel).toBe("google/gemini-4-neon")

    const events: Array<DesktopBridgeEvent> = []
    const unsub = subscribeDesktopEvents((ev) => events.push(ev))
    shortcutListener?.("new-chat")
    expect(events).toHaveLength(1)
    expect(events[0]?.topic).toBe("app.menuAction")
    expect(events[0]?.payload).toEqual({ action: "new-chat" })
    unsub()
  })
})
