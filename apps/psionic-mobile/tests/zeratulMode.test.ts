import http from "node:http"
import type net from "node:net"
import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "vitest"
import { getZeratulVoiceDictationController, PsionicMobileApp } from "../src/App.ts"
import {
  resetBrowserVoiceFallback,
  setBrowserVoiceFixtureForTests,
  VOICE_MODEL_WHISPER_TINY_ID
} from "../src/bridge.ts"
import {
  collectVoiceWorkspaceVocabulary,
  loadPersistedVoiceSettings,
  VOICE_SETTINGS_STORAGE_KEY
} from "../src/voiceDictationController.ts"
import {
  DEFAULT_MOBILE_UI_MODE,
  formatZeratulWorkingLabel,
  loadPersistedUiMode,
  savePersistedUiMode,
  selectZeratulRecentChats,
  UI_MODE_STORAGE_KEY,
  ZERATUL_EMPTY_STATE_COPY,
  ZERATUL_MODE_MODEL_ID,
  ZERATUL_MODE_PERMISSION_WIRE
} from "../src/zeratulMode.ts"

interface MemoryStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  clear(): void
}

function createMemoryStorage(): MemoryStorage {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
    clear: () => {
      map.clear()
    }
  }
}

interface RecordedSessionCreate {
  readonly model?: unknown
  readonly reasoningEffort?: unknown
  readonly permissionMode?: unknown
  readonly title?: unknown
}

interface RecordedPromptPost {
  readonly sessionId: string
  readonly prompt?: unknown
  readonly model?: unknown
  readonly permissionMode?: unknown
}

async function startMockZeratulDaemon(initialSessions: ReadonlyArray<Record<string, unknown>> = []): Promise<{
  readonly origin: string
  readonly createdSessions: Array<RecordedSessionCreate>
  readonly postedPrompts: Array<RecordedPromptPost>
  readonly close: () => Promise<void>
}> {
  const createdSessions: Array<RecordedSessionCreate> = []
  const postedPrompts: Array<RecordedPromptPost> = []
  const sessions = [...initialSessions]
  const logsBySession = new Map<string, Array<Record<string, unknown>>>()

  for (const s of initialSessions) {
    const id = String(s["id"] ?? "")
    if (id) {
      logsBySession.set(id, [
        { seq: 1, type: "turn_start", turnNumber: 1, prompt: "Previous Zeratul prompt" },
        {
          seq: 2,
          type: "turn_event",
          turnNumber: 1,
          event: { _tag: "Done", turnId: "t_prev", text: "Previous Zeratul reply" }
        },
        { seq: 3, type: "turn_complete", turnNumber: 1, status: "idle" }
      ])
    }
  }

  const readJson = (req: http.IncomingMessage): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c) => chunks.push(Buffer.from(c)))
      req.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>)
        } catch {
          resolve({})
        }
      })
    })

  const server = http.createServer(async (req, res) => {
    const url = req.url ?? "/"
    res.setHeader("content-type", "application/json")

    if (url.startsWith("/auth/connect/")) {
      res.writeHead(200)
      res.end(
        JSON.stringify({
          ok: true,
          hostName: "Studio Mac",
          confirmationCode: "ZR1024"
        })
      )
      return
    }

    if (url === "/api/pair/redeem" && req.method === "POST") {
      res.writeHead(200)
      res.end(
        JSON.stringify({
          ok: true,
          serverId: "srv_zeratul_1",
          hostName: "Studio Mac",
          deviceId: "dev_ios_z1",
          sessionToken: "pss1.zeratul_token",
          expiresAt: "2028-01-01T00:00:00Z"
        })
      )
      return
    }

    if (url === "/api/health") {
      res.writeHead(200)
      res.end(JSON.stringify({ ok: true, id: "srv_zeratul_1" }))
      return
    }

    if (url === "/api/session" && req.method === "GET") {
      res.writeHead(200)
      res.end(JSON.stringify({ sessions }))
      return
    }

    if (url === "/api/session" && req.method === "POST") {
      const body = await readJson(req)
      createdSessions.push({
        model: body["model"],
        reasoningEffort: body["reasoningEffort"],
        permissionMode: body["permissionMode"],
        title: body["title"]
      })
      const id = typeof body["sessionID"] === "string" ? body["sessionID"] : `ses_z_${sessions.length + 1}`
      sessions.unshift({
        id,
        title: typeof body["title"] === "string" ? body["title"] : "Zeratul",
        status: "idle",
        model: body["model"] ?? ZERATUL_MODE_MODEL_ID,
        cwd: "~/work/openagents",
        updatedAt: "Just now",
        updatedAtMs: Date.now(),
        turns: 1,
        latestSeq: 0,
        pendingApprovals: []
      })
      logsBySession.set(id, [])
      res.writeHead(200)
      res.end(JSON.stringify({ id }))
      return
    }

    const promptMatch = url.match(/^\/api\/session\/([^/]+)\/prompt$/)
    if (promptMatch && req.method === "POST") {
      const sessionId = decodeURIComponent(promptMatch[1]!)
      const body = await readJson(req)
      const meta = (body["metadata"] ?? {}) as Record<string, unknown>
      postedPrompts.push({
        sessionId,
        prompt: body["prompt"],
        model: body["model"] ?? meta["model"],
        permissionMode: body["permissionMode"] ?? meta["permissionMode"]
      })
      const log = logsBySession.get(sessionId) ?? []
      const baseSeq = log.length
      log.push(
        { seq: baseSeq + 1, type: "turn_start", turnNumber: 1, prompt: String(body["prompt"] ?? "") },
        {
          seq: baseSeq + 2,
          type: "turn_event",
          turnNumber: 1,
          event: { _tag: "Done", turnId: `turn_${baseSeq + 2}`, text: "Zeratul acted cleanly." }
        },
        { seq: baseSeq + 3, type: "turn_complete", turnNumber: 1, status: "idle" }
      )
      logsBySession.set(sessionId, log)
      res.writeHead(200)
      res.end(JSON.stringify({ ok: true }))
      return
    }

    const sessionDetailMatch = url.match(/^\/api\/session\/([^/?]+)$/)
    if (sessionDetailMatch && req.method === "GET") {
      const sessionId = decodeURIComponent(sessionDetailMatch[1]!)
      const found = sessions.find((s) => s["id"] === sessionId)
      res.writeHead(200)
      res.end(
        JSON.stringify({
          session: found ?? {
            id: sessionId,
            title: "Zeratul",
            status: "idle",
            model: ZERATUL_MODE_MODEL_ID,
            permissionMode: ZERATUL_MODE_PERMISSION_WIRE,
            reasoningEffort: "medium",
            pendingApprovals: []
          },
          availableModels: [ZERATUL_MODE_MODEL_ID, "google/gemini-4-carbon"]
        })
      )
      return
    }

    const logMatch = url.match(/^\/api\/session\/([^/?]+)\/log/)
    if (logMatch && req.method === "GET") {
      const sessionId = decodeURIComponent(logMatch[1]!)
      const entries = logsBySession.get(sessionId) ?? []
      res.setHeader("content-type", "text/event-stream")
      res.writeHead(200)
      res.end(entries.map((entry) => `data: ${JSON.stringify(entry)}\n\n`).join(""))
      return
    }

    const diffMatch = url.match(/^\/api\/session\/([^/?]+)\/diff/)
    if (diffMatch && req.method === "GET") {
      res.writeHead(200)
      res.end(JSON.stringify({ branch: "main", diffs: [] }))
      return
    }

    if (url.startsWith("/api/catalog/session")) {
      res.writeHead(200)
      res.end(JSON.stringify({ sessions: [] }))
      return
    }

    res.writeHead(404)
    res.end(JSON.stringify({ message: "Not found" }))
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => resolve())
  })
  const port = (server.address() as net.AddressInfo).port
  return {
    origin: `http://127.0.0.1:${port}`,
    createdSessions,
    postedPrompts,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

const origWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
const origDocument = Object.getOwnPropertyDescriptor(globalThis, "document")

afterEach(() => {
  setBrowserVoiceFixtureForTests(undefined)
  resetBrowserVoiceFallback()
  if (origWindow) {
    Object.defineProperty(globalThis, "window", origWindow)
  } else {
    delete (globalThis as Record<string, unknown>)["window"]
  }
  if (origLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", origLocalStorage)
  } else {
    delete (globalThis as Record<string, unknown>)["localStorage"]
  }
  if (origDocument) {
    Object.defineProperty(globalThis, "document", origDocument)
  } else {
    delete (globalThis as Record<string, unknown>)["document"]
  }
})

describe("Zeratul Mode (default) & Full Mode toggle", () => {
  it("defaults to zeratul mode on cold boot with pure minimal Pair screen and zero extra chrome", async () => {
    const storage = createMemoryStorage()
    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true })

    expect(DEFAULT_MOBILE_UI_MODE).toBe("zeratul")
    expect(loadPersistedUiMode()).toBe("zeratul")
    expect(formatZeratulWorkingLabel("Thinking · S1 344ms, 587 ctx")).toBe("Thinking…")
    expect(formatZeratulWorkingLabel("Running bash · S1 12ms, 200 ctx")).toBe("Running bash…")
    expect(
      selectZeratulRecentChats(
        Array.from({ length: 14 }, (_, i) => ({
          hostId: "h1",
          sessionId: `ses_${i}`,
          title: `Chat ${i}`,
          updatedAt: `${i}m`,
          updatedAtMs: i * 1000
        }))
      )
    ).toHaveLength(10)

    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileApp, {})
        yield* play
          .expect(Locator.testId("psionic-mobile-root"))
          .toHaveAttribute("data-ui-mode", "zeratul")
        yield* play.expect(Locator.testId("pairing-gate")).toHaveText(/Pair/)
        yield* play.expect(Locator.testId("scan-qr-btn")).toHaveText("Scan QR")
        yield* play.expect(Locator.testId("pair-uri-input")).toHaveAttribute("placeholder", "Paste pair link")
        yield* play.expect(Locator.testId("preview-pair-btn")).toHaveText("Connect")

        // Strict Zeratul Mode minimalism: NO nav tabs, NO Zealot Gym card, NO Cloud Sync
        yield* play.expect(Locator.testId("mobile-nav")).toBeAbsent()
        yield* play.expect(Locator.testId("open-zealot-gym-btn")).toBeAbsent()
        yield* play.expect(Locator.testId("pm-cloud-login-button")).toBeAbsent()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("pairs directly into armed Zeratul chat, enforces psionic/zeratul + bypassPermissions, and persists Zeratul <-> Full toggle", async () => {
    const daemon = await startMockZeratulDaemon()
    try {
      const storage = createMemoryStorage()
      const pairUri = `psioniccode://pair?c=code999&cc=ZR1024&n=Studio%20Mac&u=${encodeURIComponent(daemon.origin)}`
      Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true })
      Object.defineProperty(globalThis, "window", {
        value: {
          location: { hash: "", origin: "http://127.0.0.1:5184" },
          __PSIONIC_MOBILE_INIT__: { pendingPairUri: pairUri }
        },
        configurable: true
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, {})

          // 1. Confirm host card swaps in-place
          yield* play.expect(Locator.testId("pair-confirm-card")).toHaveText(/Confirm host/)
          yield* play.click(Locator.testId("confirm-pair-btn"))

          // 2. Lands DIRECTLY on Screen B (armed Zeratul chat), NOT Inbox or Hosts
          yield* play
            .expect(Locator.testId("psionic-mobile-root"))
            .toHaveAttribute("data-ui-mode", "zeratul")
          yield* play.expect(Locator.testId("zeratul-header")).toHaveText(/Zeratul/)
          yield* play.expect(Locator.testId("zeratul-status-dot")).toExist()
          yield* play.expect(Locator.testId("zeratul-new-chat-btn")).toExist()
          yield* play.expect(Locator.testId("zeratul-menu-btn")).toExist()
          yield* play
            .expect(Locator.testId("zeratul-empty-state"))
            .toHaveText(ZERATUL_EMPTY_STATE_COPY)
          yield* play.expect(Locator.testId("zeratul-composer")).toExist()
          yield* play
            .expect(Locator.testId("composer-input"))
            .toHaveAttribute("placeholder", "Ask or hold mic…")
          // Empty draft shows trailing 44x44 Mic button instead of disabled Send
          yield* play
            .expect(Locator.testId("zeratul-composer-mic"))
            .toHaveAttribute("aria-label", "Dictate")
          yield* play.expect(Locator.testId("zeratul-composer-action")).toBeAbsent()

          // Zero Full Mode chrome in Zeratul Mode
          yield* play.expect(Locator.testId("mobile-nav")).toBeAbsent()
          yield* play.expect(Locator.testId("inbox-pane")).toBeAbsent()
          yield* play.expect(Locator.testId("hosts-pane")).toBeAbsent()
          yield* play.expect(Locator.testId("composer-shell-mode")).toBeAbsent()
          yield* play.expect(Locator.testId("composer-shell-model")).toBeAbsent()
          yield* play.expect(Locator.testId("composer-attach-btn")).toBeAbsent()
          yield* play.expect(Locator.testId("composer-voice-btn")).toBeAbsent()

          // 3. Typing non-empty draft reveals inline cursor-append Mic + primary Send action
          yield* play.type(Locator.testId("composer-input"), "Summarize your environment")
          yield* play.expect(Locator.testId("zeratul-composer-mic-inline")).toExist()
          yield* play
            .expect(Locator.testId("zeratul-composer-action"))
            .toHaveAttribute("aria-label", "Send")
          yield* play.click(Locator.testId("zeratul-composer-action"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 120)))

          expect(daemon.createdSessions).toHaveLength(1)
          expect(daemon.createdSessions[0]?.model).toBe(ZERATUL_MODE_MODEL_ID)
          expect(daemon.createdSessions[0]?.reasoningEffort).toBe("medium")
          expect(daemon.createdSessions[0]?.permissionMode).toBe(ZERATUL_MODE_PERMISSION_WIRE)
          expect(daemon.postedPrompts).toHaveLength(1)
          expect(daemon.postedPrompts[0]?.model).toBe(ZERATUL_MODE_MODEL_ID)
          expect(daemon.postedPrompts[0]?.permissionMode).toBe(ZERATUL_MODE_PERMISSION_WIRE)

          // 4. Tap New Chat -> clears back to fresh armed Zeratul chat
          yield* play.click(Locator.testId("zeratul-new-chat-btn"))
          yield* play
            .expect(Locator.testId("zeratul-empty-state"))
            .toHaveText(ZERATUL_EMPTY_STATE_COPY)

          // 5. Open Menu drawer -> verify Zeratul | Full toggle, Voice row, Host, Updates
          yield* play.click(Locator.testId("zeratul-menu-btn"))
          yield* play.expect(Locator.testId("zeratul-menu-drawer")).toExist()
          yield* play.expect(Locator.testId("ui-mode-zeratul")).toHaveText("Zeratul")
          yield* play.expect(Locator.testId("ui-mode-full")).toHaveText("Full")
          yield* play.expect(Locator.testId("zeratul-menu-voice")).toHaveText(/Voice/)
          yield* play.expect(Locator.testId("zeratul-reconnect-btn")).toHaveText("Reconnect")
          yield* play.expect(Locator.testId("zeratul-pair-new-btn")).toHaveText("Pair new Mac")
          yield* play.expect(Locator.testId("zeratul-unpair-btn")).toHaveText("Unpair")
          yield* play.expect(Locator.testId("zeratul-ota-row")).toHaveText(/gen 1/)

          // 6. Toggle to Full Mode -> immediately reveals full multi-tab UI and persists
          yield* play.click(Locator.testId("ui-mode-full"))
          expect(storage.getItem(UI_MODE_STORAGE_KEY)).toBe("full")
          yield* play
            .expect(Locator.testId("psionic-mobile-root"))
            .toHaveAttribute("data-ui-mode", "full")
          yield* play.expect(Locator.testId("mobile-nav")).toHaveText(/Inbox/)
          yield* play.expect(Locator.testId("mobile-nav")).toHaveText(/Thread/)
          yield* play.expect(Locator.testId("mobile-nav")).toHaveText(/Hosts/)
          yield* play.expect(Locator.testId("mobile-nav")).toHaveText(/Gym/)

          // 7. Toggle back to Zeratul Mode from Hosts -> returns straight to Screen B
          yield* play.click("Hosts")
          yield* play.expect(Locator.testId("hosts-ui-mode-row")).toExist()
          yield* play.click(Locator.testId("ui-mode-zeratul"))
          expect(storage.getItem(UI_MODE_STORAGE_KEY)).toBe("zeratul")
          yield* play
            .expect(Locator.testId("psionic-mobile-root"))
            .toHaveAttribute("data-ui-mode", "zeratul")
          yield* play.expect(Locator.testId("zeratul-header")).toHaveText(/Zeratul/)
          yield* play.expect(Locator.testId("mobile-nav")).toBeAbsent()

          // 8. Unpair from Menu -> returns to Screen A (Pair screen)
          yield* play.click(Locator.testId("zeratul-menu-btn"))
          yield* play.click(Locator.testId("zeratul-unpair-btn"))
          yield* play.expect(Locator.testId("pairing-gate")).toHaveText(/Pair/)
          yield* play.expect(Locator.testId("zeratul-header")).toBeAbsent()
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )

      // 9. Verify persisted "full" survives reload cleanly
      savePersistedUiMode("full")
      expect(loadPersistedUiMode()).toBe("full")
      Object.defineProperty(globalThis, "window", {
        value: { location: { hash: "", origin: "http://127.0.0.1:5184" } },
        configurable: true
      })
      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, {})
          yield* play
            .expect(Locator.testId("psionic-mobile-root"))
            .toHaveAttribute("data-ui-mode", "full")
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await daemon.close()
    }
  })

  it("opens directly into the most recent Zeratul thread on cold launch when already paired", async () => {
    const daemon = await startMockZeratulDaemon([
      {
        id: "ses_recent_zeratul",
        title: "Recent Zeratul Chat",
        status: "idle",
        model: ZERATUL_MODE_MODEL_ID,
        cwd: "~/work/openagents",
        updatedAt: "2m",
        updatedAtMs: Date.now() - 120_000,
        turns: 1,
        latestSeq: 3,
        pendingApprovals: []
      }
    ])
    try {
      const storage = createMemoryStorage()
      storage.setItem(
        "oa_mobile_dev_hosts",
        JSON.stringify([
          {
            hostId: "srv_zeratul_1",
            displayName: "Studio Mac",
            authority: daemon.origin.replace(/^https?:\/\//, ""),
            platform: "darwin-arm64",
            version: "0.7.0",
            deviceId: "dev_ios_z1",
            sessionToken: "pss1.zeratul_token",
            expiresAt: "2028-01-01T00:00:00Z",
            activeUrl: daemon.origin,
            activeRouteKind: "lan",
            rttMs: 2,
            reachability: "connected",
            candidateUrls: [{ kind: "lan", url: daemon.origin }]
          }
        ])
      )
      Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true })

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, {})
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 120)))
          yield* play
            .expect(Locator.testId("psionic-mobile-root"))
            .toHaveAttribute("data-ui-mode", "zeratul")
          yield* play.expect(Locator.testId("zeratul-header")).toHaveText(/Zeratul/)
          yield* play.expect(Locator.testId("thread-scroll")).toHaveText(/Previous Zeratul reply/)
          yield* play.expect(Locator.testId("mobile-nav")).toBeAbsent()
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await daemon.close()
    }
  })

  it("supports Zeratul tap/hold voice dictation, 16-bar Dot-Scope bar, mid-decode Cancel, 1-tap Undo, Voice Sheet <= 35 words, and sendOnRelease", async () => {
    const daemon = await startMockZeratulDaemon()
    try {
      const storage = createMemoryStorage()
      storage.setItem(
        "oa_mobile_dev_hosts",
        JSON.stringify([
          {
            hostId: "srv_zeratul_1",
            displayName: "Studio Mac",
            authority: daemon.origin.replace(/^https?:\/\//, ""),
            platform: "darwin-arm64",
            version: "0.7.0",
            deviceId: "dev_ios_z1",
            sessionToken: "pss1.zeratul_token",
            expiresAt: "2028-01-01T00:00:00Z",
            activeUrl: daemon.origin,
            activeRouteKind: "lan",
            rttMs: 2,
            reachability: "connected",
            candidateUrls: [{ kind: "lan", url: daemon.origin }]
          }
        ])
      )
      Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true })

      // Verify workspace vocabulary harvester caps at <= 64 prioritized terms
      const vocab = collectVoiceWorkspaceVocabulary({
        workspaceFiles: Array.from({ length: 80 }, (_, idx) => `src/mod_${idx}/handler_${idx}.ts`),
        messages: [{ text: "Update `renderZeratulComposer` and `voiceDictationController`." }]
      })
      expect(vocab.repoTerms.length).toBeLessThanOrEqual(64)
      expect(vocab.repoTerms).toContain("Zeratul")
      expect(vocab.repoTerms).toContain("bypassPermissions")

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, {})
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 80)))

          // 1. Quick tap (< 300ms) on Mic latches hands-free tap mode and morphs into Active Dictation Bar
          setBrowserVoiceFixtureForTests({
            rawText: "slash plan",
            partials: [{ stable: "/plan" }],
            durationMs: 700,
            peakRmsQ15: 1_900,
            noiseFloorQ15: 180
          })
          yield* play.click(Locator.testId("zeratul-composer-mic"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 30)))

          yield* play
            .expect(Locator.testId("zeratul-dictation-bar"))
            .toHaveAttribute("data-dictation-mode", "tap")
          yield* play.expect(Locator.testId("zeratul-dictation-waveform")).toExist()
          yield* play.expect(Locator.testId("zeratul-dictation-cancel")).toExist()
          yield* play.expect(Locator.testId("zeratul-dictation-done")).toExist()
          yield* play.expect(Locator.testId("zeratul-dictation-preview")).toHaveText("/plan")

          // 2. Tap ✓ Done -> transcribes "/plan", inserts into composer, and shows 1-tap Undo pill
          yield* play.click(Locator.testId("zeratul-dictation-done"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 40)))

          yield* play.expect(Locator.testId("zeratul-composer")).toExist()
          yield* play.expect(Locator.testId("zeratul-dictation-undo")).toHaveText("Undo")
          yield* play.expect(Locator.testId("zeratul-composer-mic-inline")).toExist()
          expect(getZeratulVoiceDictationController().getExpectedPostInsertDraft()).toBe("/plan")

          // 3. Tap Undo -> restores exact pre-dictation empty draft and hides Undo pill
          yield* play.click(Locator.testId("zeratul-dictation-undo"))
          yield* play.expect(Locator.testId("zeratul-dictation-undo")).toBeAbsent()
          yield* play.expect(Locator.testId("zeratul-composer-mic")).toExist()

          // 4. Mid-decode ✕ Cancel fences epoch so delayed decode NEVER mutates draft
          setBrowserVoiceFixtureForTests({
            rawText: "never insert cancelled decode",
            decodeDelayMs: 90,
            durationMs: 600,
            peakRmsQ15: 1_900,
            noiseFloorQ15: 180
          })
          yield* play.click(Locator.testId("zeratul-composer-mic"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 25)))
          yield* play.click(Locator.testId("zeratul-dictation-done"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 15)))
          yield* play
            .expect(Locator.testId("zeratul-dictation-bar"))
            .toHaveAttribute("data-dictation-state", "transcribing")
          // Cancel while transcribing!
          yield* play.click(Locator.testId("zeratul-dictation-cancel"))
          yield* play.expect(Locator.testId("zeratul-composer")).toExist()
          // Wait past decodeDelayMs -> draft must remain completely empty!
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 120)))
          yield* play.expect(Locator.testId("zeratul-composer-mic")).toExist()
          yield* play.expect(Locator.testId("zeratul-dictation-undo")).toBeAbsent()

          // 5. Silent utterance shows "No speech heard" transient pill
          setBrowserVoiceFixtureForTests({
            rawText: "silence",
            durationMs: 500,
            noiseFloorQ15: 200,
            peakRmsQ15: 300
          })
          yield* play.click(Locator.testId("zeratul-composer-mic"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 20)))
          yield* play.click(Locator.testId("zeratul-dictation-done"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 30)))
          yield* play
            .expect(Locator.testId("zeratul-dictation-status"))
            .toHaveText("No speech heard")

          // 6. Open Menu -> tap Voice -> opens Zeratul Voice Sheet (<= 35 words), download Whisper Tiny, toggle sendOnRelease
          yield* play.click(Locator.testId("zeratul-menu-btn"))
          yield* play.click(Locator.testId("zeratul-menu-voice"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 30)))

          yield* play.expect(Locator.testId("zeratul-voice-sheet")).toExist()
          yield* play
            .expect(Locator.testId("zeratul-voice-sheet"))
            .toHaveText(/Voice/)
          yield* play
            .expect(Locator.testId("zeratul-voice-sheet"))
            .toHaveText(/Whisper Tiny/)
          yield* play
            .expect(Locator.testId("zeratul-voice-sheet"))
            .toHaveText(/Send on release/)
          // Enforce strictly <= 35 visible/rendered words across the entire Voice Sheet
          yield* play
            .expect(Locator.testId("zeratul-voice-sheet"))
            .toHaveText(/^\s*(?:\S+\s+){0,34}\S+\s*$/)

          yield* play.click(
            Locator.testId(`zeratul-voice-download-${VOICE_MODEL_WHISPER_TINY_ID}`)
          )
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 40)))
          yield* play
            .expect(Locator.testId(`zeratul-voice-ready-${VOICE_MODEL_WHISPER_TINY_ID}`))
            .toHaveText("Ready")

          yield* play.click(Locator.testId("zeratul-voice-style-prose"))
          yield* play.click(Locator.testId("zeratul-voice-send-on-release"))
          expect(loadPersistedVoiceSettings()).toEqual({
            modelId: VOICE_MODEL_WHISPER_TINY_ID,
            language: "en",
            style: "prose",
            sendOnRelease: true
          })
          expect(storage.getItem(VOICE_SETTINGS_STORAGE_KEY)).toBeTruthy()

          yield* play.click(Locator.testId("oa-drawer-close-btn"))

          // 7. Dictating with sendOnRelease === true auto-submits immediately under bypassPermissions!
          setBrowserVoiceFixtureForTests({
            rawText: "ship mobile voice",
            durationMs: 750,
            peakRmsQ15: 2_000,
            noiseFloorQ15: 180
          })
          yield* play.click(Locator.testId("zeratul-composer-mic"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 25)))
          yield* play.click(Locator.testId("zeratul-dictation-done"))
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 140)))

          expect(daemon.postedPrompts).toHaveLength(1)
          expect(daemon.postedPrompts[0]?.prompt).toBe("Ship mobile voice")
          expect(daemon.postedPrompts[0]?.model).toBe(ZERATUL_MODE_MODEL_ID)
          expect(daemon.postedPrompts[0]?.permissionMode).toBe(ZERATUL_MODE_PERMISSION_WIRE)
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await daemon.close()
    }
  })
})
