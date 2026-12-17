/**
 * Wave 3A (`#14804`) — Context-bound single-boundary `UiEffectRunner`,
 * immutable `SubscriptionRef<TuiSessionState>` `TurnPart[]` store,
 * `RenderSlot` / `KeyedListSlot` Yoga-node eviction lifecycle, lazy modal
 * `import()` boundaries, and `<30ms` Frame #1 cold boot + `50ms` post-`FRAME`
 * Tree-sitter warmup.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import { afterEach, describe, expect, it } from "vitest"
import type { LoadedSession } from "../src/chat/transcript.ts"
import { makeSessionId, makeToolCallId } from "../src/contracts/ids.ts"
import { KeymapDispatcher } from "../src/tui/keymap.ts"
import {
  KeyedListSlot,
  RenderSlot,
  createChatAppModalCoordinator,
  createTuiSessionStore,
  createUiEffectRunner,
  createWave3ModalDispatcher,
  getLoadedModalModuleKeys,
  makeTuiSessionStore,
  planStaticTurnSegments,
  preloadAllModalModules,
  projectTurnPartsToSegments,
  registerNodeCleanup,
  replayLoadedSessionToTurnRecords,
  resetModalModuleCacheForTests,
  type SlotChildLike,
  type SlotContainerLike
} from "../src/tui/chatApp.ts"

const PKG_DIR = path.resolve(import.meta.dirname, "..")
const TUI_SRC_DIR = path.join(PKG_DIR, "src/tui")

const tempDirs: Array<string> = []

function makeTempDir(prefix = "psionic-w3a-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function collectTsFiles(dir: string): ReadonlyArray<string> {
  const results: Array<string> = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) results.push(...collectTsFiles(full))
    else if (entry.isFile() && entry.name.endsWith(".ts")) results.push(full)
  }
  return results
}

afterEach(async () => {
  if (process.env["VITEST"] === "true") {
    await preloadAllModalModules()
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) fs.rmSync(d, { recursive: true, force: true })
  }
})

class CliGreetingService extends Context.Service<
  CliGreetingService,
  { readonly prefix: string; readonly format: (subject: string) => Effect.Effect<string> }
>()("test/CliGreetingService") {}

describe("Wave 3A (#14804): Context-bound UiEffectRunner, TurnPart[] SubscriptionRef store, RenderSlot & <30ms cold boot", () => {
  describe("1. Context-bound single-boundary UiEffectRunner & zero bare Effect.runPromise", () => {
    it("executes Effects with captured CLI Context via runPromiseWith/runForkWith and defaults to Context.empty()", async () => {
      const context = Context.make(CliGreetingService, {
        prefix: "psionic",
        format: (subject) => Effect.succeed(`psionic:${subject}`)
      })
      const errors: Array<string> = []
      const runner = createUiEffectRunner({
        context,
        onError: (rec) => errors.push(`${rec.label}:${rec.message}`)
      })

      const formatted = await runner.run(
        "greet.run",
        Effect.gen(function* () {
          const svc = yield* CliGreetingService
          return yield* svc.format("wave3a")
        })
      )
      expect(formatted).toBe("psionic:wave3a")

      let backgroundObserved = ""
      const doneLatch = Effect.runSync(Deferred.make<void>())
      const bgFiber = runner.runFireAndForget(
        "greet.bg",
        Effect.gen(function* () {
          const svc = yield* CliGreetingService
          backgroundObserved = `${svc.prefix}:bg`
          yield* Deferred.succeed(doneLatch, undefined)
        })
      )
      expect(bgFiber).toBeDefined()
      await runner.run("wait.bg", Deferred.await(doneLatch))
      expect(backgroundObserved).toBe("psionic:bg")
      expect(errors).toEqual([])

      // Default runner (omitted context) uses Context.empty() cleanly
      const defaultRunner = createUiEffectRunner()
      expect(await defaultRunner.run("pure.add", Effect.succeed(21 + 21))).toBe(42)
      await defaultRunner.disposeAll()
      await runner.disposeAll()
    })

    it("interrupts all active tracked fibers cleanly on disposeAll() without recording interrupt causes as errors", async () => {
      const errors: Array<string> = []
      const runner = createUiEffectRunner({
        onError: (rec) => errors.push(rec.message)
      })
      let finalizerRan = 0
      const started = Effect.runSync(Deferred.make<void>())

      const pendingPromise = runner.run(
        "long.fiber",
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined)
          return yield* Effect.never
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              finalizerRan += 1
            })
          )
        )
      )

      await Effect.runPromiseWith(Context.empty())(Deferred.await(started))
      expect(runner.getActiveCount()).toBe(1)

      await runner.disposeAll()
      await expect(pendingPromise).rejects.toThrow()
      expect(finalizerRan).toBe(1)
      expect(runner.getActiveCount()).toBe(0)
      expect(runner.isDisposed()).toBe(true)
      expect(runner.getErrorHistory()).toEqual([])
      expect(errors).toEqual([])
      await expect(runner.run("after.dispose", Effect.succeed(1))).rejects.toThrow(
        /UiEffectRunner is disposed/
      )
    })

    it("leaves 0 bare Effect.runPromise(...) calls anywhere under apps/psionic-code/src/tui/**", () => {
      const files = collectTsFiles(TUI_SRC_DIR)
      expect(files.length).toBeGreaterThan(20)

      const hits: Array<string> = []
      for (const filePath of files) {
        const source = fs.readFileSync(filePath, "utf8")
        const lines = source.split(/\r?\n/)
        for (let idx = 0; idx < lines.length; idx += 1) {
          const line = lines[idx]!
          const trimmed = line.trim()
          if (trimmed.startsWith("//") || trimmed.startsWith("*")) continue
          if (/\bEffect\.runPromise\s*\(/.test(line)) {
            hits.push(`${path.relative(PKG_DIR, filePath)}:${idx + 1}: ${trimmed}`)
          }
        }
      }
      expect(hits).toEqual([])
    })
  })

  describe("2. Immutable TurnPart[] SubscriptionRef Session Store & Lossless Projection", () => {
    it("streams state updates via SubscriptionRef.changes and projects multi-round think -> prose -> tool -> notice -> prose -> metrics losslessly", async () => {
      const program = Effect.gen(function* () {
        const store = yield* makeTuiSessionStore({ sessionId: "s-wave3a", verbose: false, showThinking: true })
        const ready = yield* Deferred.make<void>()

        const collectFiber = yield* SubscriptionRef.changes(store.ref).pipe(
          Stream.tap(() => Deferred.succeed(ready, undefined)),
          Stream.take(6),
          Stream.runCollect,
          Effect.forkChild
        )

        yield* Deferred.await(ready)
        store.beginTurn({ turnId: "t-1", turnNumber: 1, prompt: "Fix multi-round drift" })
        store.appendThinkingDelta("t-1", "Round 0 thought. ")
        store.appendThinkingDelta("t-1", "Checking files.")
        store.finalizeThinking("t-1", 840)
        store.appendProseDelta("t-1", "Reading source files first.")

        const snapshots = yield* Fiber.join(collectFiber)
        expect(snapshots.length).toBe(6)

        // Round 0 tools (read burst) + mid-turn SystemOne notice
        store.upsertToolPart("t-1", { id: "tc-1", name: "read", summary: "a.ts", state: "running", preview: "Running…" })
        store.upsertToolPart("t-1", { id: "tc-2", name: "grep", summary: "TurnPart", state: "running", preview: "Running…" })
        store.upsertToolPart("t-1", { id: "tc-1", name: "read", summary: "a.ts", state: "success", outcome: "ok", preview: "120 lines", durationMs: 4 })
        store.upsertToolPart("t-1", { id: "tc-2", name: "grep", summary: "TurnPart", state: "success", outcome: "ok", preview: "3 hits", durationMs: 6 })
        store.appendNoticePart("t-1", "Micro-compacted 2 older tool outputs", "#888888")

        // Round 1 thinking -> prose -> tool -> Round 2 final prose + metrics
        store.appendThinkingDelta("t-1", "Round 1 synthesis after read.")
        store.finalizeThinking("t-1", 420)
        store.appendProseDelta("t-1", "Applying targeted edit now.")
        store.upsertToolPart("t-1", { id: "tc-3", name: "edit", summary: "a.ts", state: "success", outcome: "ok", preview: "patched", durationMs: 9 })
        store.appendThinkingDelta("t-1", "Final verification complete.")
        store.finalizeThinking("t-1", 210)
        store.appendProseDelta("t-1", "All Wave 3A invariants verified.")
        const completed = store.completeTurn("t-1", {
          finalText: "All Wave 3A invariants verified.",
          metrics: { elapsedMs: 1_950, outputTokens: 180, tokensPerSecond: 92.3, estimated: false }
        })

        expect(completed?.status).toBe("completed")
        expect(store.getState().activeTurnId).toBeUndefined()

        const fullSegments = projectTurnPartsToSegments(completed!.parts, { showThinking: true })
        expect(fullSegments.map((s) => s.kind)).toEqual([
          "thinking",
          "prose",
          "tools",
          "notice",
          "thinking",
          "prose",
          "tools",
          "thinking",
          "prose",
          "metrics"
        ])

        // Even with showThinking: false, round-scoped tool batches remain separated across rounds
        const noThinkSegments = projectTurnPartsToSegments(completed!.parts, { showThinking: false })
        expect(noThinkSegments.map((s) => s.kind)).toEqual([
          "prose",
          "tools",
          "notice",
          "prose",
          "tools",
          "prose",
          "metrics"
        ])

        // Ctrl+O verbose toggle updates SubscriptionRef without mutating or losing TurnPart[]
        store.setVerbose(true)
        expect(SubscriptionRef.getUnsafe(store.ref).verbose).toBe(true)
        expect(planStaticTurnSegments({
          parts: store.getTurn("t-1")!.parts,
          reasoning: "",
          tools: [],
          reply: ""
        }).map((s) => s.kind)).toEqual(fullSegments.map((s) => s.kind))
      })

      await Effect.runPromiseWith(Context.empty())(program)
    })

    it("reconstructs multi-round TurnPart[] losslessly on --resume JSONL LoadedSession replay", () => {
      const loaded: LoadedSession = {
        summary: {
          sessionId: makeSessionId("sess-resume-1"),
          filePath: "/tmp/sess-resume-1.jsonl",
          cwd: "/workspace/app",
          model: "local/pq4a",
          provider: "psionic-pq4a",
          startedAt: "2026-12-17T00:00:00.000Z",
          updatedAt: "2026-12-17T00:05:00.000Z",
          turns: 1,
          totalTokens: 700,
          firstPrompt: "Audit sessionStore"
        },
        totalInputTokens: 500,
        totalOutputTokens: 200,
        history: [
          { role: "user", content: "Audit sessionStore" },
          {
            role: "assistant",
            reasoningContent: "First inspect existing transcriptController.",
            content: "Checking `transcriptController.ts`.",
            toolCalls: [{ id: "call-a", name: "read", arguments: '{"filePath":"src/tui/transcriptController.ts"}' }]
          },
          { role: "tool", toolCallId: "call-a", content: "1: export function createTranscriptController..." },
          {
            role: "assistant",
            reasoningContent: "Now run tests to verify.",
            content: "Running local tests.",
            toolCalls: [{ id: "call-b", name: "bash", arguments: '{"command":"vitest run"}' }]
          },
          { role: "tool", toolCallId: "call-b", content: "Tests 10 passed" },
          {
            role: "assistant",
            reasoningContent: "Everything passed cleanly.",
            content: "Audit complete — zero drift."
          }
        ],
        restoredTurns: [
          {
            turn: 1,
            prompt: "Audit sessionStore",
            reasoning: "Everything passed cleanly.",
            tools: [
              {
                id: makeToolCallId("call-a"),
                name: "read",
                summary: "src/tui/transcriptController.ts",
                ok: true,
                preview: "1245 lines",
                durationMs: 7,
                arguments: '{"filePath":"src/tui/transcriptController.ts"}'
              },
              {
                id: makeToolCallId("call-b"),
                name: "bash",
                summary: "vitest run",
                ok: true,
                preview: "Tests 10 passed",
                durationMs: 310,
                arguments: '{"command":"vitest run"}'
              }
            ],
            reply: "Audit complete — zero drift.",
            metrics: { elapsedMs: 1_500, outputTokens: 120, tokensPerSecond: 80, estimated: false }
          }
        ]
      }

      const store = createTuiSessionStore()
      const records = store.replaceFromLoadedSession(loaded)
      expect(records.length).toBe(1)
      const segments = projectTurnPartsToSegments(records[0]!.parts)
      expect(segments.map((s) => s.kind)).toEqual([
        "thinking",
        "prose",
        "tools",
        "thinking",
        "prose",
        "tools",
        "thinking",
        "prose",
        "metrics"
      ])
      expect(segments[2]?.kind === "tools" ? segments[2].calls[0]?.preview : "").toBe("1245 lines")
      expect(segments[5]?.kind === "tools" ? segments[5].calls[0]?.durationMs : 0).toBe(310)
      expect(replayLoadedSessionToTurnRecords(loaded)[0]?.parts.length).toBe(records[0]!.parts.length)
    })
  })

  describe("3. RenderSlot & KeyedListSlot Safe Lifecycle (Use-After-Free & Yoga Leak Prevention)", () => {
    interface FakeChild extends SlotChildLike {
      readonly id: string
      label: string
      isDestroyed: boolean
      destroyedCount: number
      destroyRecursively(): void
    }

    function createFakeContainer() {
      const children: Array<FakeChild> = []
      const events: Array<string> = []
      const makeChild = (id: string, label = id): FakeChild => ({
        id,
        label,
        isDestroyed: false,
        destroyedCount: 0,
        destroyRecursively() {
          events.push(`destroy:${id}`)
          this.isDestroyed = true
          this.destroyedCount += 1
        }
      })
      const container: SlotContainerLike<FakeChild> = {
        isDestroyed: false,
        add(child, index) {
          const existing = children.indexOf(child)
          if (existing !== -1) children.splice(existing, 1)
          if (index !== undefined && index >= 0 && index <= children.length) {
            children.splice(index, 0, child)
          } else {
            children.push(child)
          }
        },
        insertBefore(child, anchor) {
          const existing = children.indexOf(child)
          if (existing !== -1) children.splice(existing, 1)
          const idx = anchor ? children.indexOf(anchor) : -1
          if (idx === -1) children.push(child)
          else children.splice(idx, 0, child)
        },
        remove(child) {
          events.push(`remove:${child.id}`)
          const idx = children.indexOf(child)
          if (idx !== -1) children.splice(idx, 1)
        },
        getChildren: () => children
      }
      return { children, events, makeChild, container }
    }

    it("runs registered child cleanups strictly BEFORE remove & destroyRecursively() and preserves matching keys", () => {
      const h = createFakeContainer()
      const slot = new RenderSlot<FakeChild>(h.container)

      const first = slot.mount("modal-a", () => {
        const node = h.makeChild("node-a")
        registerNodeCleanup(node, () => h.events.push("registeredCleanup:node-a"))
        return {
          node,
          cleanup: () => {
            // Node must still be alive when cleanup cancels timers/spinners
            expect(node.isDestroyed).toBe(false)
            h.events.push("slotCleanup:node-a")
          }
        }
      })

      // Mounting same key keeps existing node without eviction
      const same = slot.mount("modal-a", () => h.makeChild("node-a-dup"))
      expect(same).toBe(first)
      expect(first.isDestroyed).toBe(false)
      expect(slot.getEvictedCount()).toBe(0)

      // Mounting new key evicts node-a in exact order: slotCleanup -> registeredCleanup -> remove -> destroy
      const second = slot.mount("modal-b", () => h.makeChild("node-b"))
      expect(first.isDestroyed).toBe(true)
      expect(first.destroyedCount).toBe(1)
      expect(second.isDestroyed).toBe(false)
      expect(slot.getEvictedCount()).toBe(1)
      expect(h.events).toEqual([
        "slotCleanup:node-a",
        "registeredCleanup:node-a",
        "remove:node-a",
        "destroy:node-a"
      ])

      slot.clear()
      expect(second.isDestroyed).toBe(true)
      expect(h.children).toEqual([])
    })

    it("reconciles KeyedListSlot in-place by key without remounting surviving items and destroys evicted items", () => {
      const h = createFakeContainer()
      const list = new KeyedListSlot<string, FakeChild>(h.container)

      const initial = list.reconcile([
        { key: "k1", item: "One", create: (v) => h.makeChild("k1", v) },
        { key: "k2", item: "Two", create: (v) => h.makeChild("k2", v) },
        { key: "k3", item: "Three", create: (v) => h.makeChild("k3", v) }
      ])
      const [n1, n2, n3] = initial

      // Reorder k3 before k1, update k1 in-place, evict k2, insert k4
      list.reconcile([
        { key: "k3", item: "Three", create: (v) => h.makeChild("k3-new", v) },
        {
          key: "k1",
          item: "One-Updated",
          create: (v) => h.makeChild("k1-new", v),
          update: (node, next) => {
            node.label = next
          }
        },
        { key: "k4", item: "Four", create: (v) => h.makeChild("k4", v) }
      ])

      expect(n2!.isDestroyed).toBe(true)
      expect(n1!.isDestroyed).toBe(false)
      expect(n3!.isDestroyed).toBe(false)
      expect(n1!.label).toBe("One-Updated")
      expect(h.children.map((c) => c.id)).toEqual(["k3", "k1", "k4"])
      expect(list.getEvictedCount()).toBe(1)

      list.clear()
      expect(n1!.isDestroyed).toBe(true)
      expect(n3!.isDestroyed).toBe(true)
      expect(h.children).toEqual([])
    })
  })

  describe("4. Lazy Modal import() Boundaries, <30ms Frame #1 Cold Boot & 50ms Post-FRAME Warmup", () => {
    it("keeps chatApp.ts & modalDispatcher.ts free of static modal/session imports and loads modals lazily on demand", async () => {
      const chatAppSrc = fs.readFileSync(path.join(TUI_SRC_DIR, "chatApp.ts"), "utf8")
      const modalDispSrc = fs.readFileSync(path.join(TUI_SRC_DIR, "modalDispatcher.ts"), "utf8")

      const staticImportsOf = (src: string) =>
        src
          .split(/\r?\n/)
          .filter((l) => /^\s*import\s+(?!type\b)/.test(l))

      for (const forbidden of [
        "./modals/",
        "./diffModal.ts",
        "./doctorModal.ts",
        "./statsModal.ts",
        "./rewindModal.ts",
        "./contextModal.ts",
        "./mcpManagerModal.ts",
        "./permissionsModal.ts",
        "./tasksModal.ts",
        "./historySearchModal.ts",
        "./globalSearchModal.ts",
        "./btwModal.ts",
        "./copyPicker.ts",
        "./helpOverlay.ts",
        "./planApprovalModal.ts",
        "./questionModal.ts",
        "./terminalSetupModal.ts",
        "./trustDialog.ts",
        "./elicitationModal.ts"
      ]) {
        expect(
          staticImportsOf(chatAppSrc).some((l) => l.includes(forbidden)),
          `chatApp.ts must not statically import ${forbidden}`
        ).toBe(false)
        expect(
          staticImportsOf(modalDispSrc).some((l) => l.includes(forbidden)),
          `modalDispatcher.ts must not statically import ${forbidden}`
        ).toBe(false)
      }

      expect(
        staticImportsOf(chatAppSrc).some(
          (l) => l.includes("../chat/session.ts") || l.includes("../mcp/client.ts")
        )
      ).toBe(false)

      resetModalModuleCacheForTests()
      expect(getLoadedModalModuleKeys()).toEqual([])

      const tmpDir = makeTempDir("psionic-w3a-lazy-")
      const coordinator = createChatAppModalCoordinator()
      const fakeMcp = { listServers: () => [] } as unknown as Parameters<
        typeof createWave3ModalDispatcher
      >[0]["getMcpManager"] extends () => infer R
        ? R
        : never
      const dispatcher = createWave3ModalDispatcher({
        modalCoordinator: coordinator,
        getSession: () => undefined,
        getMcpManager: () => fakeMcp,
        getKeymapDispatcher: () => new KeymapDispatcher({ homeDir: tmpDir }),
        getCwd: () => tmpDir,
        getHomeDir: () => tmpDir,
        getThemeName: () => "dark",
        getScreenMode: () => "fullscreen",
        getEffort: () => "auto",
        getReducedMotion: () => false
      })

      expect(await dispatcher.openModalAsync("context")).toBe(true)
      expect(getLoadedModalModuleKeys()).toEqual(["context"])
      expect(coordinator.stack.top()?.descriptor.kind).toBe("context")
      coordinator.clear()

      // Cold synchronous openModal pushes pending proxy synchronously (`isOpen() === true`) and swaps in real modal
      expect(dispatcher.openModal("permissions")).toBe(true)
      expect(coordinator.isOpen()).toBe(true)
      await new Promise((r) => setTimeout(r, 25))
      expect(getLoadedModalModuleKeys()).toContain("permissions")
      coordinator.clear()
    })

    it("boots WelcomeCard + interactive composer Frame #1 in <30ms, destroys evicted modal Yoga nodes, and warms Tree-sitter 50ms after CliRenderEvents.FRAME (Bun/OpenTUI)", () => {
      const script = `
        import * as Context from "effect/Context"
        import * as Effect from "effect/Effect"
        import { BoxRenderable, TextRenderable, type Renderable } from "@opentui/core"
        import { createTestRenderer } from "@opentui/core/testing"
        import { StartupProfiler } from "./src/telemetry/startupProfiler.ts"

        const tImport0 = performance.now()
        const {
          KeyedListSlot,
          createChatAppModalCoordinator,
          getLoadedModalModuleKeys,
          launchChatTui
        } = await import("./src/tui/chatApp.ts")
        const importChatAppMs = performance.now() - tImport0

        // Non-VITEST CLI process must load 0 modal modules on import("./tui/chatApp.ts")
        if (getLoadedModalModuleKeys().length !== 0) {
          throw new Error("Expected 0 modal modules loaded at cold import, got: " + getLoadedModalModuleKeys().join(","))
        }

        class BoundaryTag extends Context.Service()("w3a/BoundaryTag") {}
        const cliContext = Context.make(BoundaryTag, { token: "cli-scope-ok" })

        // Warm JIT once, then assert strict <30ms Frame #1 budget + 50ms post-FRAME warmup
        let warmFirstFrameMs = -1
        let coldFirstFrameMs = -1
        let warmupFiredBeforeFrame = false
        let warmupFiredAfter50ms = false

        for (const pass of ["cold", "warm"]) {
          const setup = await createTestRenderer({ width: 120, height: 36 })
          const profiler = new StartupProfiler({ enabled: true })
          let firstFrameAt = -1
          let framePainted = false
          let warmupCalls = 0
          let handle: any

          const tuiPromise = launchChatTui({
            renderer: setup.renderer,
            context: cliContext as Context.Context<never>,
            profiler,
            bare: false,
            themeName: "dark",
            noSessionPersistence: true,
            baseUrl: "http://127.0.0.1:9/v1",
            onFirstFrame: (ms) => {
              firstFrameAt = ms
              framePainted = true
            },
            warmTreeSitterClient: async () => {
              if (!framePainted) warmupFiredBeforeFrame = true
              warmupCalls += 1
            },
            onReady: (h) => {
              handle = h
            }
          })

          // Queue early user input BEFORE :8093 discovery or Tree-sitter warmup completes
          handle.setComposerText("early prompt before connect")
          await setup.renderOnce()
          const frameChars = setup.captureCharFrame()
          if (!frameChars.includes("Psionic Code")) {
            throw new Error("Frame #1 missing WelcomeCard title")
          }
          if (warmupCalls !== 0) {
            warmupFiredBeforeFrame = true
          }

          if (pass === "cold") {
            coldFirstFrameMs = firstFrameAt
          } else {
            warmFirstFrameMs = firstFrameAt
            // Verify CLI Context was bound into launchChatTui's single-boundary UiEffectRunner
            const token = await handle.uiEffectRunner.run(
              "verify.context",
              Effect.contextWith((ctx) =>
                Effect.succeed((Context.getUnsafe(ctx, BoundaryTag) as { token: string }).token)
              )
            )
            if (token !== "cli-scope-ok") {
              throw new Error("Unexpected context token: " + String(token))
            }

            // Wait >50ms to confirm post-FRAME Tree-sitter warmup fires asynchronously
            await new Promise((r) => setTimeout(r, 70))
            warmupFiredAfter50ms = warmupCalls === 1

            // Verify ChatAppModalCoordinator + RenderSlot calls destroyRecursively() on real OpenTUI nodes
            const modalHost = new BoxRenderable(setup.renderer, { width: 80, height: 20 })
            setup.renderer.root.add(modalHost)
            let createdModalChild: BoxRenderable | undefined
            const coord = createChatAppModalCoordinator()
            coord.pushDescriptor(
              {
                id: "slot-test",
                kind: "slot-test",
                title: "Slot Test",
                priority: "modal",
                dismissible: true,
                getState: () => ({ step: 1 }),
                handleKey: () => ({ handled: true, close: true, result: undefined })
              },
              (r, c) => {
                const box = new BoxRenderable(r, { width: 40, height: 5 })
                box.add(new TextRenderable(r, { content: "Modal frame" }))
                createdModalChild = box
                c.add(box)
              }
            )
            coord.renderTop(setup.renderer, modalHost, (await import("./src/tui/theme.ts")).PSIONIC_DARK_THEME)
            const firstMounted = createdModalChild!
            if (firstMounted.isDestroyed) throw new Error("Mounted modal node destroyed prematurely")

            // Re-render modal (simulating keypress) -> previous Yoga subtree must be destroyRecursively()'d
            coord.renderTop(setup.renderer, modalHost, (await import("./src/tui/theme.ts")).PSIONIC_DARK_THEME)
            if (!firstMounted.isDestroyed) {
              throw new Error("Evicted modal Yoga node was NOT destroyRecursively()'d on re-render")
            }
            const secondMounted = createdModalChild!
            coord.clear()
            if (!secondMounted.isDestroyed) {
              throw new Error("Modal Yoga node was NOT destroyRecursively()'d on clear()")
            }

            // Also verify KeyedListSlot on real OpenTUI Renderables
            const listHost = new BoxRenderable(setup.renderer, { width: 80, height: 10, flexDirection: "column" })
            setup.renderer.root.add(listHost)
            const keyed = new KeyedListSlot<string, Renderable>(listHost)
            const [rA, rB] = keyed.reconcile([
              { key: "a", item: "Alpha", create: (txt) => new TextRenderable(setup.renderer, { content: txt }) },
              { key: "b", item: "Beta", create: (txt) => new TextRenderable(setup.renderer, { content: txt }) }
            ])
            keyed.reconcile([
              { key: "b", item: "Beta", create: (txt) => new TextRenderable(setup.renderer, { content: txt }) }
            ])
            if (!rA!.isDestroyed || rB!.isDestroyed) {
              throw new Error("KeyedListSlot failed real OpenTUI destroyRecursively() invariant")
            }
            keyed.clear()
            if (!rB!.isDestroyed) {
              throw new Error("KeyedListSlot.clear() did not destroy remaining OpenTUI node")
            }
          }

          await handle.finishAndExit()
          await tuiPromise
        }

        if (warmupFiredBeforeFrame) {
          throw new Error("Tree-sitter warmup fired synchronously before/during Frame #1")
        }
        if (!warmupFiredAfter50ms) {
          throw new Error("Tree-sitter warmup did not fire 50ms after CliRenderEvents.FRAME")
        }
        if (warmFirstFrameMs <= 0 || warmFirstFrameMs >= 30) {
          throw new Error("Expected Frame #1 < 30ms, got " + warmFirstFrameMs.toFixed(2) + "ms")
        }

        console.log(
          JSON.stringify({
            ok: true,
            importChatAppMs: Number(importChatAppMs.toFixed(2)),
            coldFirstFrameMs: Number(coldFirstFrameMs.toFixed(2)),
            warmFirstFrameMs: Number(warmFirstFrameMs.toFixed(2))
          })
        )
      `

      const rawOut = execFileSync("bun", ["-e", script], {
        cwd: PKG_DIR,
        encoding: "utf8",
        timeout: 30_000,
        env: { ...process.env, VITEST: "", SSH_CONNECTION: "1" }
      })
      const jsonLine = rawOut
        .trim()
        .split(/\r?\n/)
        .reverse()
        .find((l) => l.startsWith("{"))
      expect(jsonLine).toBeDefined()
      const parsed: {
        readonly ok: boolean
        readonly importChatAppMs: number
        readonly coldFirstFrameMs: number
        readonly warmFirstFrameMs: number
      } = JSON.parse(jsonLine!)
      expect(parsed.ok).toBe(true)
      expect(parsed.warmFirstFrameMs).toBeLessThan(30)
    })
  })
})
