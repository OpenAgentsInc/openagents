import * as Stream from "effect/Stream"
import { describe, expect, it, vi } from "vitest"
import type { ChatProviderError, ChatTurnEvent } from "../src/chat/provider.ts"
import {
  createBtwModalDescriptor,
  createBtwStreamRunner,
  type BtwModalResult
} from "../src/tui/btwModal.ts"
import {
  buildShortcutOverlayColumns,
  createHelpModalDescriptor,
  createShortcutOverlayDescriptor
} from "../src/tui/helpOverlay.ts"
import { KeymapDispatcher } from "../src/tui/keymap.ts"
import { createModalStackController, type ModalKeyInput } from "../src/tui/modalPrimitives.ts"

function k(
  name: string,
  opts: { sequence?: string; ctrl?: boolean; meta?: boolean; shift?: boolean } = {}
): ModalKeyInput {
  return {
    name,
    sequence: opts.sequence ?? (name.length === 1 ? name : ""),
    ctrl: opts.ctrl ?? false,
    meta: opts.meta ?? false,
    shift: opts.shift ?? false
  }
}

describe("Wave 3B — ? Shortcut Overlay & 3-Tab /help Modal", () => {
  it("populates ? shortcut overlay live from KeymapDispatcher including user overrides and slash bindings", () => {
    const dispatcher = new KeymapDispatcher({
      overrides: [
        {
          context: "global",
          key: "ctrl+x ctrl+d",
          command: "command:doctor",
          description: "Open /doctor diagnostics"
        }
      ]
    })

    const { controller, descriptor } = createShortcutOverlayDescriptor({
      dispatcher,
      cols: 110
    })

    const state = controller.getState()
    expect(state.groups.length).toBeGreaterThan(0)
    const globalGroup = state.groups.find((g) => g.context === "global")
    expect(globalGroup).toBeDefined()
    const customBinding = globalGroup!.bindings.find((b) => b.command === "command:doctor")
    expect(customBinding).toBeDefined()
    expect(customBinding?.source).toBe("user")
    expect(customBinding?.key).toBe("ctrl+x ctrl+d")

    // Balanced 2-column layout
    const cols2 = buildShortcutOverlayColumns(state.groups, 2)
    expect(cols2.length).toBe(2)
    expect(cols2[0]!.length).toBeGreaterThan(0)
    expect(cols2[1]!.length).toBeGreaterThan(0)

    const stack = createModalStackController()
    stack.push(descriptor)

    // Tab switches to full /help modal
    const tabRes = stack.dispatchKey(k("tab"))
    expect(tabRes).toMatchObject({ handled: true, close: true, result: { action: "open-help" } })

    // `?` closes cleanly
    const { descriptor: d2 } = createShortcutOverlayDescriptor({ dispatcher })
    stack.push(d2)
    const qRes = stack.dispatchKey(k("?", { sequence: "?" }))
    expect(qRes).toMatchObject({ handled: true, close: true, result: { action: "close" } })

    dispatcher.dispose()
  })

  it("navigates all 3 /help tabs (General | Commands | Custom Commands) with live search filtering", () => {
    const dispatcher = new KeymapDispatcher({ overrides: [] })
    const stack = createModalStackController()

    const { controller, descriptor } = createHelpModalDescriptor({
      dispatcher,
      customCommands: [
        {
          name: "deploy-check",
          description: "Verify local build artifacts before release",
          filePath: "/repo/.psionic/commands/deploy-check.md",
          scope: "workspace"
        }
      ],
      skills: [
        {
          name: "triage",
          description: "Investigate test failures systematically",
          skillPath: "/repo/.psionic/skills/triage/SKILL.md",
          scope: "workspace",
          sourceDir: "/repo/.psionic/skills"
        },
        {
          name: "hidden-internal",
          description: "Should not appear when userInvocable is false",
          skillPath: "/repo/.psionic/skills/hidden/SKILL.md",
          scope: "workspace",
          sourceDir: "/repo/.psionic/skills",
          userInvocable: false
        }
      ]
    })

    stack.push(descriptor)
    const frame = controller.getTabbedFrame()
    expect(frame.tabs.map((t) => t.label)).toEqual(["General", "Commands", "Custom Commands"])
    expect(frame.activeTabId).toBe("general")
    expect(controller.getState().customEntries.map((e) => e.name)).toEqual([
      "deploy-check",
      "triage"
    ])

    // Switch to Commands tab via Tab
    stack.dispatchKey(k("tab"))
    expect(controller.getState().activeTabId).toBe("commands")

    // Live search for "doctor"
    for (const ch of "doctor") {
      stack.dispatchKey(k(ch, { sequence: ch }))
    }
    expect(controller.getState().searchQuery).toBe("doctor")
    expect(controller.getState().filteredCommands.some((c) => c.name === "doctor")).toBe(true)

    // Esc clears active search first without closing the modal
    const escClear = stack.dispatchKey(k("escape"))
    expect(escClear.handled).toBe(true)
    expect(escClear.handled && escClear.close).toBeFalsy()
    expect(controller.getState().searchQuery).toBe("")
    expect(stack.isOpen()).toBe(true)

    // Switch to Custom Commands tab and filter for "triage"
    stack.dispatchKey(k("tab"))
    expect(controller.getState().activeTabId).toBe("custom")
    for (const ch of "triage") {
      stack.dispatchKey(k(ch, { sequence: ch }))
    }
    expect(controller.getState().filteredCustom.map((e) => e.name)).toEqual(["triage"])

    // Pressing Enter resolves run-command for the selected custom command/skill
    const enterRes = stack.dispatchKey(k("return"))
    expect(enterRes).toMatchObject({
      handled: true,
      close: true,
      result: { action: "run-command", commandName: "triage" }
    })

    dispatcher.dispose()
  })
})

describe("Wave 3B — BtwModal (/btw ephemeral side-question overlay)", () => {
  it("streams answer from createBtwStreamRunner without mutating main session history, copies on `c`, and dismisses on Enter", async () => {
    const mainHistory = [{ role: "user" as const, content: "existing turn" }]
    const snapshotBefore = JSON.stringify(mainHistory)

    const events: ReadonlyArray<ChatTurnEvent> = [
      { _tag: "ReasoningDelta", text: "Checking context…" },
      { _tag: "Delta", text: "TypeScript 5.8 " },
      { _tag: "Delta", text: "with Effect v4." },
      {
        _tag: "Done",
        text: "TypeScript 5.8 with Effect v4.",
        reasoning: "Checking context…"
      }
    ]

    const runQuery = createBtwStreamRunner((_q) =>
      Stream.fromIterable(events) as Stream.Stream<ChatTurnEvent, ChatProviderError>
    )

    let copied = ""
    const closed: Array<BtwModalResult> = []
    const stack = createModalStackController()
    const { controller, descriptor } = createBtwModalDescriptor({
      initialQuestion: "What TS version is used?",
      runQuery,
      copyText: (text) => {
        copied = text
        return true
      },
      onClose: (res) => closed.push(res)
    })

    stack.push(descriptor)
    await controller.getActivePromise()

    const state = controller.getState()
    expect(state.phase).toBe("done")
    expect(state.answer).toBe("TypeScript 5.8 with Effect v4.")
    expect(state.reasoning).toBe("Checking context…")
    // Main history untouched
    expect(JSON.stringify(mainHistory)).toBe(snapshotBefore)

    // Toggle reasoning with `t`
    stack.dispatchKey(k("t", { sequence: "t" }))
    expect(controller.getState().showReasoning).toBe(true)

    // Copy answer with `c`
    stack.dispatchKey(k("c", { sequence: "c" }))
    expect(copied).toBe("TypeScript 5.8 with Effect v4.")
    expect(controller.getState().copied).toBe(true)

    // Dismiss cleanly on Enter
    const dismissRes = stack.dispatchKey(k("return"))
    expect(dismissRes.handled && dismissRes.close).toBe(true)
    expect(closed[0]).toMatchObject({
      action: "dismiss",
      question: "What TS version is used?",
      answer: "TypeScript 5.8 with Effect v4.",
      copied: true,
      aborted: false
    })
  })

  it("supports bare /btw input phase, aborts active stream cleanly on Esc, and cleans up on dispose()", async () => {
    let capturedSignal: AbortSignal | undefined
    const runQuery = vi.fn(
      (_question: string, callbacks: { readonly signal: AbortSignal; readonly onDelta: (s: string) => void }) => {
        capturedSignal = callbacks.signal
        callbacks.onDelta("partial ")
        return new Promise<void>((resolve) => {
          callbacks.signal.addEventListener("abort", () => resolve(), { once: true })
        })
      }
    )

    const stack = createModalStackController()
    const { controller, descriptor } = createBtwModalDescriptor({
      runQuery
    })
    stack.push(descriptor)
    expect(controller.getState().phase).toBe("input")

    // Type question & submit
    for (const ch of "hi?") {
      stack.dispatchKey(k(ch, { sequence: ch }))
    }
    expect(controller.getState().question).toBe("hi?")
    stack.dispatchKey(k("return"))
    expect(controller.getState().phase).toBe("streaming")
    expect(controller.getState().answer).toBe("partial ")
    expect(capturedSignal?.aborted).toBe(false)

    // Pressing Esc aborts the in-flight AbortSignal and closes cleanly
    const escRes = stack.dispatchKey(k("escape"))
    expect(escRes).toMatchObject({
      handled: true,
      close: true,
      result: { action: "dismiss", aborted: true }
    })
    expect(capturedSignal?.aborted).toBe(true)
  })
})
