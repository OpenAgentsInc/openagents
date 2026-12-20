import { EventEmitter } from "node:events"
import { describe, expect, it } from "vitest"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Stream from "effect/Stream"
import {
  SubagentRegistry,
  runSubagentFollowUp,
  type SubagentSessionLike
} from "../src/chat/subagent.ts"
import { createComposerController } from "../src/tui/composerController.ts"
import {
  SUBAGENT_STALLED_IDLE_MS,
  formatSubagentPanelLine,
  getSubagentIdleMs,
  isSubagentStalled
} from "../src/tui/layout.ts"

function makeFakeComposer(keyInput: EventEmitter, initialFocused = false) {
  let focused = initialFocused
  let text = ""
  return {
    get focused() {
      return focused
    },
    get plainText() {
      return text
    },
    get cursorOffset() {
      return text.length
    },
    focus() {
      focused = true
    },
    blur() {
      focused = false
    },
    setText(next: string) {
      text = next
    },
    insertText(next: string) {
      text += next
    },
    gotoBufferEnd() {},
    deleteRange() {},
    clear() {
      text = ""
    },
    submit() {},
    onContentChange: undefined as (() => void) | undefined,
    onPaste: undefined as ((event: { text?: string; preventDefault: () => void }) => void) | undefined,
    onKeyDown: undefined as ((event: unknown) => void) | undefined,
    keyInput
  }
}

describe("Issue #14936 — Paste focus recovery & subagent lifecycle", () => {
  it("recovers bracketed paste into composer even when textarea focus was lost, while respecting open modals", async () => {
    const keyInput = new EventEmitter()
    const fakeInput = makeFakeComposer(keyInput, false)
    let modalOpen = false

    const controller = createComposerController({
      renderer: Object.assign(new EventEmitter(), {
        keyInput,
        root: { id: "root", getChildren: () => [] },
        currentFocusedRenderable: null,
        prependInputHandler: () => {},
        removeInputHandler: () => {},
        addInputHandler: () => {},
        requestRender: () => {}
      }) as never,
      inputBox: { borderColor: "" } as never,
      promptGlyph: { content: "" } as never,
      input: fakeInput as never,
      autocompleteBox: {
        visible: false,
        height: 0,
        getChildren: () => [],
        remove: () => {},
        add: () => {}
      } as never,
      scrollBox: { scrollTop: 0, scrollHeight: 0, height: 20, scrollTo: () => {} } as never,
      subagentScrollBox: { scrollTop: 0, scrollHeight: 0, height: 20, scrollTo: () => {} } as never,
      footerRightText: { content: "" } as never,
      promptQueue: { length: 0, dequeue: () => undefined, enqueue: () => {}, clear: () => {} } as never,
      mcpManager: {} as never,
      modalCoordinator: {
        isOpen: () => modalOpen,
        stack: { attachRenderer: () => {} }
      } as never,
      transcriptSearch: { isActive: () => false } as never,
      getWave3Modals: () => ({} as never),
      getApprovalQueue: () => ({
        isActive: () => false,
        hasPending: () => false,
        setComposerFocusProbe: () => {}
      } as never),
      getSession: () => undefined,
      getTheme: () => ({ text: { accent: "#fff", muted: "#888" }, border: { focus: "#fff", subtle: "#444" } } as never),
      isClosing: () => false,
      isTurnActive: () => false,
      getActiveAbort: () => undefined,
      getTBenchAutocompleteTasks: () => [],
      getResumePickerState: () => undefined,
      getActivePickerState: () => undefined,
      getViewingSubagentId: () => undefined,
      getPanelSelectedIndex: () => undefined,
      setPanelSelectedIndex: () => {},
      getVisibleSubagents: () => [],
      getFooterRightText: () => "",
      setViewedSubagent: () => {},
      refreshAgentPanel: () => {},
      refreshPromptQueueBar: () => {},
      refreshInteractiveOverlay: () => {},
      closeInteractiveOverlay: () => {},
      syncActiveViewport: () => {},
      updateChrome: () => {},
      stopSpinner: () => {},
      pushToast: () => "toast-1",
      openModelPicker: () => {},
      openThemePicker: () => {},
      openConfigPicker: () => {},
      openMcpPicker: () => {},
      openTranscriptSearch: () => {},
      openRewindModal: () => {},
      toggleVerboseTranscript: () => false,
      checkTranscriptScrollVirtualization: () => {},
      jumpTranscriptToBottom: () => {},
      clearLastAutoCopiedSelection: () => {},
      dispatchResumePickerKey: () => {},
      dispatchActivePickerKey: () => {},
      runSuspendedExternalEditor: async () => ({ ok: false, changed: false, text: "", editor: "vi" }),
      suspendToShell: async () => {},
      finishAndExit: async () => {},
      executeBashEscapePrompt: async () => {},
      runPrompt: async () => {}
    })

    // Case 1: Composer lost focus (e.g. after scrolling/clicking), modal closed -> global paste recovers focus & inserts text
    const encoder = new TextEncoder()
    let prevented = false
    keyInput.emit("paste", {
      bytes: encoder.encode("pasted after scroll"),
      preventDefault: () => {
        prevented = true
      },
      get defaultPrevented() {
        return prevented
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(prevented).toBe(true)
    expect(fakeInput.focused).toBe(true)
    expect(fakeInput.plainText).toBe("pasted after scroll")

    // Case 2: Modal is open and composer is blurred -> global paste must NOT steal paste from modal
    fakeInput.blur()
    modalOpen = true
    let modalPrevented = false
    keyInput.emit("paste", {
      bytes: encoder.encode("for modal input"),
      preventDefault: () => {
        modalPrevented = true
      },
      get defaultPrevented() {
        return modalPrevented
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(modalPrevented).toBe(false)
    expect(fakeInput.focused).toBe(false)
    expect(fakeInput.plainText).toBe("pasted after scroll")

    // Case 3: Duplicate event already handled by textarea.onPaste (defaultPrevented === true) -> ignored
    modalOpen = false
    keyInput.emit("paste", {
      bytes: encoder.encode("duplicate"),
      preventDefault: () => {},
      defaultPrevented: true
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(fakeInput.plainText).toBe("pasted after scroll")

    controller.dispose()
  })

  it("detects stalled running subagents after idle threshold and renders stop hint even when viewed", () => {
    const start = 1_000_000
    const runningRecord = {
      status: "running",
      startTime: start,
      lastActivityAt: start + 5_000
    }
    expect(isSubagentStalled(runningRecord, start + 5_000 + SUBAGENT_STALLED_IDLE_MS - 1)).toBe(false)
    expect(isSubagentStalled(runningRecord, start + 5_000 + SUBAGENT_STALLED_IDLE_MS)).toBe(true)
    expect(getSubagentIdleMs(runningRecord, start + 65_000)).toBe(60_000)

    const line = formatSubagentPanelLine({
      subagentType: "explore",
      description: "Inspect paste pipeline",
      activity: "Running grep",
      model: "google/gemini-4-neon",
      isRunning: true,
      isStalled: true,
      idleMs: 65_000,
      elapsedMs: 90_000,
      tokenCount: 1200,
      isSelected: true,
      isViewed: true,
      maxWidth: 120
    })
    expect(line.activity).toContain("stalled")
    expect(line.activity).toContain("idle 1m 5s")
    expect(line.hint).toBe(" · x to stop")
  })

  it("SubagentRegistry.stopOrDismiss stops running subagents, fires onStop, and dismisses on second call", () => {
    const registry = new SubagentRegistry()
    let stopCallbackCalls = 0
    const dummySession: SubagentSessionLike = {
      streamTurn: () => Stream.empty
    }
    const record = registry.createRecord({
      id: "agent-14936-stop",
      subagentType: "explore",
      description: "Audit subagent cancellation",
      prompt: "Audit cancellation",
      model: "google/gemini-4-neon",
      reasoningEffort: "medium",
      permissionMode: "auto",
      startTime: Date.now() - 10_000,
      status: "running",
      progressSummary: "Working",
      session: dummySession
    })
    record.onStop = () => {
      stopCallbackCalls += 1
    }

    const first = registry.stopOrDismiss(record.id)
    expect(first).toBe("stopped")
    expect(record.status).toBe("stopped")
    expect(record.endTime).toBeTypeOf("number")
    expect(record.abortController.signal.aborted).toBe(true)
    expect(stopCallbackCalls).toBe(1)

    const second = registry.stopOrDismiss(record.id)
    expect(second).toBe("dismissed")
    expect(record.dismissed).toBe(true)
    expect(stopCallbackCalls).toBe(1)
  })

  it("runSubagentFollowUp finalizes status and open entries on fiber interruption (never leaves zombie running records)", async () => {
    const registry = new SubagentRegistry()
    let notifiedAfterInterrupt = 0
    const neverEndingSession: SubagentSessionLike = {
      streamTurn: () => Stream.never
    }
    const record = registry.createRecord({
      id: "agent-14936-zombie",
      subagentType: "general",
      description: "Long running task",
      prompt: "Hang forever",
      model: "google/gemini-4-neon",
      reasoningEffort: "medium",
      permissionMode: "auto",
      startTime: Date.now(),
      status: "running",
      progressSummary: "Running",
      session: neverEndingSession
    })
    record.entries.push(
      { kind: "thinking", text: "still thinking", startedAt: Date.now(), finalized: false },
      { kind: "reply", text: "partial reply", streaming: true }
    )
    const unsubscribe = registry.subscribe(() => {
      if (record.status !== "running") {
        notifiedAfterInterrupt += 1
      }
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          runSubagentFollowUp(record, "Hang forever", registry, {})
        )
        yield* Effect.sleep("20 millis")
        yield* Fiber.interrupt(fiber)
      })
    )
    unsubscribe()

    expect(record.status).toBe("failed")
    expect(record.endTime).toBeTypeOf("number")
    expect(record.progressSummary).toBe("Interrupted")
    expect(record.activitySummary).toBeUndefined()
    expect(notifiedAfterInterrupt).toBeGreaterThan(0)
    const thinkingEntry = record.entries.find((e) => e.kind === "thinking")
    const replyEntry = record.entries.find((e) => e.kind === "reply")
    expect(thinkingEntry && thinkingEntry.kind === "thinking" ? thinkingEntry.finalized : false).toBe(true)
    expect(replyEntry && replyEntry.kind === "reply" ? replyEntry.streaming : true).toBe(false)
  })
})
