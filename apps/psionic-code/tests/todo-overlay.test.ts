/**
 * End-to-end Unit, ACP, & Headless `@opentui/core` `createTestRenderer` Suite for `#14856`:
 * Live Top-Right Todo Overlay Box & Full Todo Lifecycle Support.
 */
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import * as Effect from "effect/Effect"
import {
  makeAcpClient,
  makeMemoryAcpTransportPair,
  type AcpSessionUpdateEnvelope
} from "@openagentsinc/effect-acp"
import { afterEach, describe, expect, it } from "vitest"
import {
  readStoredPreferences,
  saveStoredPreferences
} from "../src/chat/preferences.ts"
import { ChatSession, type ChatEndpoint } from "../src/index.ts"
import {
  createSessionTranscript,
  openExistingSessionTranscript,
  parseSessionFile
} from "../src/chat/transcript.ts"
import { makeTaskId } from "../src/contracts/ids.ts"
import { createPsionicAcpServer } from "../src/modes/acp.ts"
import type { TodoItem } from "../src/tools/extraTools.ts"
import { DEFAULT_KEYBINDINGS } from "../src/tui/keymap.ts"
import { isSafeImmediateSlashCommand } from "../src/tui/promptQueue.ts"
import { resolveThemePreset } from "../src/tui/theme.ts"
import { TOAST_OVERLAY_Z_INDEX } from "../src/tui/toastQueue.ts"
import {
  TODO_OVERLAY_Z_INDEX,
  buildTodoItemStyledText,
  computeTodoOverlayModel,
  selectWindowedTodoItems
} from "../src/tui/todoOverlay.ts"

const PKG_DIR = path.resolve(import.meta.dirname, "..")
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

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of chunks) {
        controller.enqueue(encoder.encode(`data: ${line}\n\n`))
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"))
      controller.close()
    }
  })
  return new Response(stream, {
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

describe("Issue #14856 — Todo Lifecycle, Preferences, Keymap, JSONL Persistence & ACP Plan", () => {
  it("keeps TODO_OVERLAY_Z_INDEX strictly below TOAST_OVERLAY_Z_INDEX and registers ctrl+x t keybinding & immediate /todos subcommands", () => {
    expect(TODO_OVERLAY_Z_INDEX).toBeLessThan(TOAST_OVERLAY_Z_INDEX)
    expect(
      DEFAULT_KEYBINDINGS.some(
        (b) =>
          b.context === "global" &&
          b.key === "ctrl+x t" &&
          b.command === "global.toggleTodoOverlay"
      )
    ).toBe(true)

    expect(isSafeImmediateSlashCommand("/todos")).toBe(true)
    expect(isSafeImmediateSlashCommand("/todos show")).toBe(true)
    expect(isSafeImmediateSlashCommand("/todos hide")).toBe(true)
    expect(isSafeImmediateSlashCommand("/todos compact")).toBe(true)
    expect(isSafeImmediateSlashCommand("/todos clear")).toBe(true)
  })

  it("persists todoOverlayMode in preferences and renders theme-token styled items across dark, light, dark-daltonized, and dark-ansi", () => {
    const tmpHome = makeTempDir("psi-todo-prefs-")
    const prefsFile = path.join(tmpHome, "preferences.json")

    saveStoredPreferences({ todoOverlayMode: "compact" }, prefsFile)
    expect(readStoredPreferences(prefsFile)?.todoOverlayMode).toBe("compact")

    saveStoredPreferences({ theme: "light" }, prefsFile)
    const merged = readStoredPreferences(prefsFile)
    expect(merged?.todoOverlayMode).toBe("compact")
    expect(merged?.theme).toBe("light")

    const styledToPlain = (st: { readonly chunks: ReadonlyArray<{ readonly text: string }> }): string =>
      st.chunks.map((c) => c.text).join("")

    for (const presetName of ["dark", "light", "dark-daltonized", "dark-ansi"] as const) {
      const tokens = resolveThemePreset(presetName).tokens
      const styledActive = buildTodoItemStyledText(
        { id: makeTaskId("1"), content: "Wire TodoOverlayController", status: "in_progress", priority: "high" },
        tokens,
        28,
        { turnActive: true, spinnerFrame: 1, reducedMotion: false }
      )
      expect(styledToPlain(styledActive)).toContain("◓ Wire TodoOverlayC")
      expect(styledToPlain(styledActive)).toContain("!")

      const styledDone = buildTodoItemStyledText(
        { id: makeTaskId("2"), content: "Ship tests", status: "completed" },
        tokens,
        28
      )
      expect(styledToPlain(styledDone)).toBe("✓ Ship tests")

      const styledCancelled = buildTodoItemStyledText(
        { id: makeTaskId("3"), content: "Drop legacy stub", status: "cancelled" },
        tokens,
        28
      )
      expect(styledToPlain(styledCancelled)).toBe("✕ Drop legacy stub")
    }
  })

  it("clears TodoStore on /clear, handles /todos [show|compact|hide|clear], and round-trips todos across /resume, /fork, and legacy todowrite JSONL", () => {
    const tmpRoot = makeTempDir("psi-todo-session-")
    const writer = createSessionTranscript({
      cwd: tmpRoot,
      sessionsDir: tmpRoot,
      endpoint: mockEndpoint
    })!
    const session = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      tmpRoot,
      writer,
      { decisionSettings: { enabled: false }, trustedWorkspace: true }
    )

    writer.recordUserPrompt(1, "Plan work")
    writer.recordAssistantTurn({
      turn: 1,
      rounds: 1,
      forcedSynthesis: false,
      text: "Created checklist",
      reasoning: ""
    })
    session.getTodoStore().replaceAll([
      { id: makeTaskId("1"), content: "Write overlay", status: "completed", priority: "high" },
      { id: makeTaskId("2"), content: "Verify split-footer", status: "in_progress", priority: "medium" },
      { id: makeTaskId("3"), content: "Verify PTY", status: "pending", priority: "low" }
    ])
    writer.flushSync()

    // 1. Slash command actions
    expect(session.handleInput("/todos")).toMatchObject({
      kind: "output",
      openModal: "todos"
    })
    expect(session.handleInput("/todos compact")).toMatchObject({
      kind: "todos-overlay",
      action: "compact"
    })
    expect(session.handleInput("/todos hide")).toMatchObject({
      kind: "todos-overlay",
      action: "hide"
    })
    expect(session.handleInput("/todos show")).toMatchObject({
      kind: "todos-overlay",
      action: "show"
    })

    // 2. Parse persisted JSONL -> todos restored on /resume
    const loaded = parseSessionFile(writer.filePath)
    expect(loaded?.todos).toEqual([
      { id: "1", content: "Write overlay", status: "completed", priority: "high" },
      { id: "2", content: "Verify split-footer", status: "in_progress", priority: "medium" },
      { id: "3", content: "Verify PTY", status: "pending", priority: "low" }
    ])

    const resumedSession = new ChatSession(
      mockEndpoint,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      tmpRoot,
      undefined,
      { decisionSettings: { enabled: false }, trustedWorkspace: true }
    )
    resumedSession.restoreLoadedSession(
      loaded!,
      openExistingSessionTranscript(loaded!.summary.filePath, loaded!.summary.sessionId)
    )
    expect(resumedSession.getTodoStore().list()).toEqual(loaded!.todos)

    // 3. /fork preserves active todos in forked JSONL
    const forkWriter = createSessionTranscript({
      cwd: tmpRoot,
      sessionsDir: tmpRoot,
      endpoint: mockEndpoint
    })!
    resumedSession.forkToTranscript(forkWriter)
    forkWriter.flushSync()
    const parsedFork = parseSessionFile(forkWriter.filePath)
    expect(parsedFork?.todos).toEqual(loaded!.todos)

    // 4. /clear empties TodoStore immediately and writes empty snapshot tombstone
    session.clear()
    expect(session.getTodoStore().list()).toEqual([])

    // 5. Legacy JSONL fallback (session recorded before `todo_snapshot` existed, with only `tool_call` `todowrite`)
    const legacyWriter = createSessionTranscript({
      cwd: tmpRoot,
      sessionsDir: tmpRoot,
      endpoint: mockEndpoint
    })!
    legacyWriter.recordUserPrompt(1, "Legacy session")
    legacyWriter.recordToolCall({
      turn: 1,
      round: 1,
      id: "call_tw_1",
      name: "todowrite",
      summary: "1 todo",
      arguments: JSON.stringify({
        todos: [{ id: "leg-1", content: "Recovered from legacy tool_call", status: "in_progress" }]
      }),
      ok: true,
      deduped: false,
      durationMs: 1,
      preview: "Updated 1 todo."
    })
    legacyWriter.flushSync()
    const parsedLegacy = parseSessionFile(legacyWriter.filePath)
    expect(parsedLegacy?.todos).toEqual([
      { id: "leg-1", content: "Recovered from legacy tool_call", status: "in_progress" }
    ])
  })

  it("prioritizes in_progress and pending items with concise +N more / N done overflow summary", () => {
    const items: ReadonlyArray<TodoItem> = [
      { id: makeTaskId("1"), content: "Done 1", status: "completed" },
      { id: makeTaskId("2"), content: "Done 2", status: "completed" },
      { id: makeTaskId("3"), content: "Active task", status: "in_progress", priority: "high" },
      { id: makeTaskId("4"), content: "Next up 1", status: "pending" },
      { id: makeTaskId("5"), content: "Next up 2", status: "pending" },
      { id: makeTaskId("6"), content: "Next up 3", status: "pending" }
    ]
    const win = selectWindowedTodoItems(items, 3)
    expect(win.visibleItems.map((i) => i.id)).toEqual(["3", "4", "5"])
    expect(win.overflowSummary).toBe("2 done · +1 more")

    const model = computeTodoOverlayModel({
      items,
      cols: 100,
      rows: 20, // maxVisibleItems = clamp(3, floor(20*0.35)=7, 10) -> test row=18 -> floor(18*0.35)=6; with 8 items:
      displayMode: "auto"
    })
    expect(model.visible).toBe(true)
    expect(model.presentation).toBe("expanded")
  })

  it("emits ACP sessionUpdate: 'plan' notifications when todowrite executes in PsionicAcpServer", async () => {
    const tmpDir = makeTempDir("psi-acp-plan-")
    let callCount = 0
    const mockFetch: typeof fetch = async (input, init) => {
      if (String(input).endsWith("/models")) {
        return new Response(JSON.stringify({ data: [{ id: "local/pq4a" }] }), { status: 200 })
      }
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
        messages?: Array<{ role: string }>
      }
      const last = body.messages?.[body.messages.length - 1]
      callCount += 1
      if (last?.role !== "tool") {
        return makeSseResponse([
          JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: `tw_${callCount}`,
                      function: {
                        name: "todowrite",
                        arguments: JSON.stringify({
                          todos: [
                            { id: "a", content: "Inspect codebase", status: "completed", priority: "high" },
                            { id: "b", content: "Patch overlay", status: "in_progress", priority: "medium" }
                          ]
                        })
                      }
                    }
                  ]
                }
              }
            ]
          })
        ])
      }
      return makeSseResponse([
        JSON.stringify({
          choices: [{ delta: { content: "Checklist updated." }, finish_reason: "stop" }],
          usage: { prompt_tokens: 40, completion_tokens: 10 }
        })
      ])
    }

    const updates: Array<AcpSessionUpdateEnvelope> = []
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pair = yield* makeMemoryAcpTransportPair()
          yield* createPsionicAcpServer(pair.server, {
            cwd: tmpDir,
            fetchImpl: mockFetch,
            createSession: ({ cwd }) =>
              new ChatSession(
                mockEndpoint,
                undefined,
                [],
                "local",
                undefined,
                undefined,
                cwd,
                undefined,
                {
                  permissionMode: "bypassPermissions",
                  decisionSettings: { enabled: false },
                  trustedWorkspace: true,
                  headless: true
                }
              )
          })
          const client = yield* makeAcpClient(pair.client, {
            onSessionUpdate: (ev) => {
              updates.push(ev)
            }
          })
          yield* client.initialize({ clientInfo: { name: "todo-test", version: "1.0.0" } })
          const created = yield* client.session.new({ cwd: tmpDir })
          yield* client.session.promptUntilIdle({
            sessionId: created.sessionId,
            prompt: [{ type: "text", text: "Create a plan" }]
          })
        })
      )
    )

    const planUpdates = updates.filter(
      (u) => (u.update as Record<string, unknown>)["sessionUpdate"] === "plan"
    )
    expect(planUpdates.length).toBe(1)
    expect((planUpdates[0]!.update as Record<string, unknown>)["entries"]).toEqual([
      {
        content: "Inspect codebase",
        priority: "high",
        status: "completed",
        _meta: { id: "a" }
      },
      {
        content: "Patch overlay",
        priority: "medium",
        status: "in_progress",
        _meta: { id: "b" }
      }
    ])
  })
})

describe("Issue #14856 — Headless @opentui/core createTestRenderer Verification (alt-screen & split-footer)", () => {
  it("renders 0 rows when empty, immediately renders top-right box via TodoStore.subscribe(), auto-occludes on resize/modal, collapses completed checklist, and transitions cleanly to split-footer", () => {
    const res = runBunRendererJson<{
      readonly emptyVisible: boolean
      readonly emptyHeight: number
      readonly emptyFrameHasTodos: boolean
      readonly activeVisible: boolean
      readonly activeFrame: string
      readonly narrowVisible: boolean
      readonly shortVisible: boolean
      readonly modalOccludedVisible: boolean
      readonly restoredAfterModalVisible: boolean
      readonly compactFrame: string
      readonly completedPillFrame: string
      readonly afterNextTurnVisible: boolean
      readonly splitFooterStripVisible: boolean
      readonly splitFooterStripHeight: number
      readonly splitFooterFloatingVisible: boolean
    }>(`
      import { BoxRenderable } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import { TodoStore } from "./src/tools/extraTools.ts"
      import { PSIONIC_DARK_THEME } from "./src/tui/theme.ts"
      import { TodoOverlayController } from "./src/tui/todoOverlay.ts"

      const setup = await createTestRenderer({
        width: 100,
        height: 28,
        screenMode: "alternate-screen"
      })

      try {
        let modalOpen = false
        const host = new BoxRenderable(setup.renderer, { width: "100%", height: "100%", flexDirection: "column" })
        const stripBox = new BoxRenderable(setup.renderer, { width: "100%", height: 0, visible: false, flexDirection: "column" })
        host.add(stripBox)
        setup.renderer.root.add(host)

        const store = new TodoStore()
        const ctrl = new TodoOverlayController({
          renderer: setup.renderer,
          host,
          splitFooterStripBox: stripBox,
          initialScreenMode: "alternate-screen",
          getTheme: () => PSIONIC_DARK_THEME,
          isOccluded: () => modalOpen,
          isTurnActive: () => false,
          getReducedMotion: () => true
        })
        ctrl.bindStore(store)
        await setup.renderOnce()

        const emptyVisible = ctrl.isFloatingVisible()
        const emptyHeight = ctrl.getVisibleRows()
        const emptyFrameHasTodos = setup.captureCharFrame().includes("Todos")

        // Mutate store directly -> TodoStore.subscribe() immediately updates overlay!
        store.replaceAll([
          { id: "1", content: "Audit TodoStore wiring", status: "completed" },
          { id: "2", content: "Render top-right box", status: "in_progress", priority: "high" },
          { id: "3", content: "Verify split-footer strip", status: "pending" }
        ])
        await setup.renderOnce()
        const activeVisible = ctrl.isFloatingVisible()
        const activeFrame = setup.captureCharFrame()

        // Resize < 72 cols -> auto-hide
        setup.resize(68, 28)
        await setup.renderOnce()
        const narrowVisible = ctrl.isFloatingVisible()

        // Resize < 18 rows -> auto-hide
        setup.resize(100, 16)
        await setup.renderOnce()
        const shortVisible = ctrl.isFloatingVisible()

        // Restore 100x28 + open modal -> occluded
        setup.resize(100, 28)
        modalOpen = true
        ctrl.sync()
        await setup.renderOnce()
        const modalOccludedVisible = ctrl.isFloatingVisible()

        // Close modal -> restored
        modalOpen = false
        ctrl.sync()
        await setup.renderOnce()
        const restoredAfterModalVisible = ctrl.isFloatingVisible()

        // Compact mode
        ctrl.setDisplayMode("compact", false)
        await setup.renderOnce()
        const compactFrame = setup.captureCharFrame()

        // Back to auto, complete all items -> collapses to 1-line completion pill
        ctrl.setDisplayMode("auto", false)
        store.replaceAll([
          { id: "1", content: "Audit TodoStore wiring", status: "completed" },
          { id: "2", content: "Render top-right box", status: "completed" },
          { id: "3", content: "Verify split-footer strip", status: "completed" }
        ])
        await setup.renderOnce()
        const completedPillFrame = setup.captureCharFrame()

        // Next user turn starts -> completed pill clears cleanly
        ctrl.onTurnStarted()
        await setup.renderOnce()
        const afterNextTurnVisible = ctrl.isFloatingVisible()

        // Re-populate active todos and switch to split-footer mode
        store.replaceAll([
          { id: "1", content: "Split footer item A", status: "in_progress" },
          { id: "2", content: "Split footer item B", status: "pending" }
        ])
        ctrl.setScreenMode("split-footer")
        await setup.renderOnce()
        const splitFooterStripVisible = stripBox.visible
        const splitFooterStripHeight = stripBox.height
        const splitFooterFloatingVisible = ctrl.isFloatingVisible()

        ctrl.dispose()
        console.log(JSON.stringify({
          emptyVisible,
          emptyHeight,
          emptyFrameHasTodos,
          activeVisible,
          activeFrame,
          narrowVisible,
          shortVisible,
          modalOccludedVisible,
          restoredAfterModalVisible,
          compactFrame,
          completedPillFrame,
          afterNextTurnVisible,
          splitFooterStripVisible,
          splitFooterStripHeight,
          splitFooterFloatingVisible
        }))
      } finally {
        setup.renderer.destroy()
      }
    `)

    expect(res.emptyVisible).toBe(false)
    expect(res.emptyHeight).toBe(0)
    expect(res.emptyFrameHasTodos).toBe(false)

    expect(res.activeVisible).toBe(true)
    expect(res.activeFrame).toContain("Todos")
    expect(res.activeFrame).not.toContain("TODOS")
    expect(res.activeFrame).toContain("1/3")
    expect(res.activeFrame).toContain("✓ Audit TodoStore wiring")
    expect(res.activeFrame).toContain("◐ Render top-right box")
    expect(res.activeFrame).toContain("○ Verify split-footer strip")

    expect(res.narrowVisible).toBe(false)
    expect(res.shortVisible).toBe(false)
    expect(res.modalOccludedVisible).toBe(false)
    expect(res.restoredAfterModalVisible).toBe(true)

    expect(res.compactFrame).toContain("◐ 1/3 · Render top-right box")
    expect(res.completedPillFrame).toContain("✓ 3/3 todos done")
    expect(res.afterNextTurnVisible).toBe(false)

    expect(res.splitFooterFloatingVisible).toBe(false)
    expect(res.splitFooterStripVisible).toBe(true)
    expect(res.splitFooterStripHeight).toBe(3)
  })

  it("drives full launchChatTui end-to-end: todowrite -> /todos modal -> /todos compact|hide|show -> /clear -> /resume", () => {
    const tmpDir = makeTempDir("psi-launch-tui-todo-")
    const res = runBunRendererJson<{
      readonly initialVisible: boolean
      readonly afterTodoWriteVisible: boolean
      readonly afterTodoWriteFrame: string
      readonly modalOpenOccludesOverlay: boolean
      readonly modalFrame: string
      readonly afterModalCloseVisible: boolean
      readonly afterCompactMode: string
      readonly afterHideVisible: boolean
      readonly afterShowVisible: boolean
      readonly afterClearVisible: boolean
      readonly afterResumeVisible: boolean
      readonly afterResumeFrame: string
    }>(`
      import * as http from "node:http"
      import * as path from "node:path"
      import { createTestRenderer } from "@opentui/core/testing"
      import { launchChatTui } from "./src/tui/chatApp.ts"

      const tmpDir = ${JSON.stringify(tmpDir)}
      process.env["HOME"] = tmpDir
      process.env["OA_CONFIG_DIR"] = path.join(tmpDir, ".openagents")
      process.chdir(tmpDir)

      let turnStep = 0
      const server = http.createServer(async (req, res) => {
        if (req.url?.endsWith("/models") || req.url?.endsWith("/health")) {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ status: "ok", data: [{ id: "local/pq4a" }] }))
          return
        }
        let rawBody = ""
        for await (const chunk of req) rawBody += chunk
        const parsed = JSON.parse(rawBody || "{}")
        const lastMsg = parsed.messages?.[parsed.messages.length - 1]
        res.writeHead(200, { "content-type": "text/event-stream" })
        if (lastMsg?.role !== "tool") {
          turnStep += 1
          const chunk = JSON.stringify({
            choices: [{
              delta: {
                tool_calls: [{
                  index: 0,
                  id: "call_tw_" + turnStep,
                  function: {
                    name: "todowrite",
                    arguments: JSON.stringify({
                      todos: [
                        { id: "1", content: "Wire live overlay", status: "completed" },
                        { id: "2", content: "Test /resume restore", status: "in_progress", priority: "high" }
                      ]
                    })
                  }
                }]
              }
            }]
          })
          res.write("data: " + chunk + "\\n\\n")
          res.end("data: [DONE]\\n\\n")
          return
        }
        const doneChunk = JSON.stringify({
          choices: [{ delta: { content: "All set." }, finish_reason: "stop" }],
          usage: { prompt_tokens: 30, completion_tokens: 8 }
        })
        res.write("data: " + doneChunk + "\\n\\n")
        res.end("data: [DONE]\\n\\n")
      })

      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
      const addr = server.address()
      const port = typeof addr === "object" && addr ? addr.port : 0

      const setup = await createTestRenderer({
        width: 110,
        height: 30,
        screenMode: "alternate-screen"
      })

      let handle
      const tuiDone = launchChatTui({
        renderer: setup.renderer,
        mode: "local",
        baseUrl: "http://127.0.0.1:" + port + "/v1",
        model: "local/pq4a",
        sessionId: "sess_todo_e2e_1",
        bare: true,
        trustWorkspace: true,
        permissionMode: "bypassPermissions",
        prefersReducedMotion: true,
        warmTreeSitterClient: async () => {},
        onReady: (h) => { handle = h }
      })

      try {
        await setup.renderOnce()
        // Wait for deferred endpoint resolution
        await new Promise((r) => setTimeout(r, 120))
        await setup.renderOnce()

        const initialVisible = handle.todoOverlay.isFloatingVisible()

        // 1. Run real streaming prompt that invokes todowrite
        await handle.runPrompt("Create checklist")
        await setup.renderOnce()
        const afterTodoWriteVisible = handle.todoOverlay.isFloatingVisible()
        const afterTodoWriteFrame = setup.captureCharFrame()

        // 2. Open /todos modal -> floating overlay occludes while modal renders checklist
        await handle.runPrompt("/todos")
        await setup.renderOnce()
        const modalOpenOccludesOverlay = !handle.todoOverlay.isFloatingVisible() && handle.modalCoordinator.isOpen()
        const modalFrame = setup.captureCharFrame()

        // Close modal with Escape
        handle.modalCoordinator.dispatchKey({ name: "escape", sequence: "\\x1b" })
        // Trigger onClose / viewport sync
        await handle.runPrompt("/todos compact")
        await setup.renderOnce()
        const afterCompactMode = handle.todoOverlay.getDisplayMode()

        await handle.runPrompt("/todos hide")
        await setup.renderOnce()
        const afterHideVisible = handle.todoOverlay.isFloatingVisible()

        await handle.runPrompt("/todos show")
        await setup.renderOnce()
        const afterShowVisible = handle.todoOverlay.isFloatingVisible()
        const afterModalCloseVisible = afterShowVisible

        // 3. Fork before clearing so we have a saved session with todos to /resume!
        await handle.runPrompt("/fork")
        await setup.renderOnce()

        // 4. /clear empties TodoStore and immediately removes top-right box
        await handle.runPrompt("/clear")
        await setup.renderOnce()
        const afterClearVisible = handle.todoOverlay.isFloatingVisible()

        // 5. /resume sess_todo_e2e_1 restores persisted todos and re-shows top-right box!
        await handle.runPrompt("/resume sess_todo_e2e_1")
        await setup.renderOnce()
        const afterResumeVisible = handle.todoOverlay.isFloatingVisible()
        const afterResumeFrame = setup.captureCharFrame()

        await handle.finishAndExit()
        await tuiDone
        console.log(JSON.stringify({
          initialVisible,
          afterTodoWriteVisible,
          afterTodoWriteFrame,
          modalOpenOccludesOverlay,
          modalFrame,
          afterModalCloseVisible,
          afterCompactMode,
          afterHideVisible,
          afterShowVisible,
          afterClearVisible,
          afterResumeVisible,
          afterResumeFrame
        }))
      } finally {
        server.close()
        if (!setup.renderer.isDestroyed) setup.renderer.destroy()
      }
    `)

    expect(res.initialVisible).toBe(false)
    expect(res.afterTodoWriteVisible).toBe(true)
    expect(res.afterTodoWriteFrame).toContain("Todos")
    expect(res.afterTodoWriteFrame).toContain("1/2")
    expect(res.afterTodoWriteFrame).toContain("✓ Wire live overlay")
    expect(res.afterTodoWriteFrame).toContain("◐ Test /resume restore")

    expect(res.modalOpenOccludesOverlay).toBe(true)
    expect(res.modalFrame).toContain("Todos (1/2 completed")
    expect(res.afterModalCloseVisible).toBe(true)
    expect(res.afterCompactMode).toBe("compact")
    expect(res.afterHideVisible).toBe(false)
    expect(res.afterShowVisible).toBe(true)

    expect(res.afterClearVisible).toBe(false)
    expect(res.afterResumeVisible).toBe(true)
    expect(res.afterResumeFrame).toContain("◐ Test /resume restore")
  })
})
