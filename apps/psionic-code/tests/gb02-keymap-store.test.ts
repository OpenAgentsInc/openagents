import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  HelpModalController,
  createHelpModalState,
  createShortcutOverlayState
} from "../src/tui/helpOverlay.ts"
import {
  DEFAULT_KEYBINDINGS,
  KeymapDispatcher,
  isValidKeymapCommand
} from "../src/tui/keymap.ts"
import {
  finalizePlan,
  makeLine,
  nextToolExpansionMode,
  resolveEffectiveExpansionMode,
  type BackgroundTier,
  type ToolCodePreviewBlock,
  type ToolExpansionMode,
  type ToolRenderContext,
  type ToolRenderInput,
  type ToolStyledSpan
} from "../src/tui/renderers/renderShared.ts"
import { createTuiSessionStore } from "../src/tui/state/sessionStore.ts"
import { PSIONIC_DARK_THEME } from "../src/tui/theme.ts"

const tempDirs: Array<string> = []

function makeTempHome(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("GB-02 (#14858) — Shared Render Contracts (`renderShared.ts`)", () => {
  it("cycles ToolExpansionMode collapsed -> preview -> expanded -> collapsed", () => {
    const seq: Array<ToolExpansionMode> = []
    let mode: ToolExpansionMode = "collapsed"
    for (let i = 0; i < 4; i += 1) {
      mode = nextToolExpansionMode(mode)
      seq.push(mode)
    }
    expect(seq).toEqual(["preview", "expanded", "collapsed", "preview"])
  })

  it("resolves effective expansion mode from explicit override or verbose fallback", () => {
    expect(resolveEffectiveExpansionMode({ verbose: false })).toBe("collapsed")
    expect(resolveEffectiveExpansionMode({ verbose: true })).toBe("expanded")
    expect(resolveEffectiveExpansionMode({ verbose: false, expansionMode: "preview" })).toBe(
      "preview"
    )
    expect(resolveEffectiveExpansionMode({ verbose: false, expansionMode: "expanded" })).toBe(
      "expanded"
    )
    expect(resolveEffectiveExpansionMode({ verbose: true, expansionMode: "collapsed" })).toBe(
      "collapsed"
    )
    expect(resolveEffectiveExpansionMode({ verbose: true, expansionMode: "preview" })).toBe(
      "preview"
    )
  })

  it("forwards styledSpans, footer/live/fallback flags, backgroundTier, codePreview, and expansionMode through makeLine and finalizePlan", () => {
    const spans: ReadonlyArray<ToolStyledSpan> = [
      { text: "PASS", fg: "#00ff00", bold: true },
      { text: " tests/unit.test.ts", dim: true }
    ]
    const tier: BackgroundTier = "decorative"
    const line = makeLine("  └  ", "PASS tests/unit.test.ts", "secondary", {
      styledSpans: spans,
      isFooter: true,
      isLiveOnly: true,
      backgroundTier: tier,
      isCodePreviewFallback: true
    })

    expect(line.gutterSelectable).toBe(false)
    expect(line.styledSpans).toEqual(spans)
    expect(line.isFooter).toBe(true)
    expect(line.isLiveOnly).toBe(true)
    expect(line.backgroundTier).toBe("decorative")
    expect(line.isCodePreviewFallback).toBe(true)

    const input: ToolRenderInput = {
      id: "tool-read-1",
      name: "read",
      state: "success",
      outcome: "ok"
    }
    const preview: ToolCodePreviewBlock = {
      content: "export const x = 1\n",
      filePath: "/repo/src/index.ts",
      filetype: "typescript",
      startLine: 1
    }
    const ctx: ToolRenderContext = {
      theme: PSIONIC_DARK_THEME,
      verbose: false,
      expansionMode: "preview",
      suppressDecorativeBg: true
    }

    const plan = finalizePlan(input, ctx, {
      displayName: "Read",
      argSummary: "src/index.ts",
      lines: [line],
      codePreview: preview
    })

    expect(plan.codePreview).toEqual(preview)
    expect(plan.expansionMode).toBe("preview")

    const verbosePlan = finalizePlan(
      input,
      { theme: PSIONIC_DARK_THEME, verbose: true },
      { displayName: "Read", argSummary: "src/index.ts", lines: [] }
    )
    expect(verbosePlan.expansionMode).toBe("expanded")

    const compactPlan = finalizePlan(
      input,
      { theme: PSIONIC_DARK_THEME, verbose: false },
      { displayName: "Read", argSummary: "src/index.ts", lines: [] }
    )
    expect(compactPlan.expansionMode).toBe("collapsed")
  })
})

describe("GB-02 (#14858) — Session Store Expansion & Focus State (`sessionStore.ts`)", () => {
  it("initializes empty overrides and undefined focus, and supports tool/group set/get/cycle and focus updates", () => {
    const store = createTuiSessionStore()
    const initial = store.getState()
    expect(initial.toolExpansionOverrides).toEqual({})
    expect(initial.groupExpansionOverrides).toEqual({})
    expect(initial.focusedBlockId).toBeUndefined()
    expect(store.getToolExpansionMode("t1")).toBeUndefined()
    expect(store.getGroupExpansionMode("g1")).toBeUndefined()
    expect(store.getFocusedBlockId()).toBeUndefined()

    // Tool 3-state cycling: collapsed -> preview -> expanded -> collapsed (clears entry)
    expect(store.cycleToolExpansionMode("t1")).toBe("preview")
    expect(store.getToolExpansionMode("t1")).toBe("preview")
    expect(store.cycleToolExpansionMode("t1")).toBe("expanded")
    expect(store.getToolExpansionMode("t1")).toBe("expanded")
    expect(store.cycleToolExpansionMode("t1")).toBe("collapsed")
    expect(store.getToolExpansionMode("t1")).toBeUndefined()
    expect(store.getState().toolExpansionOverrides).toEqual({})

    // Explicit set/clear + reference stability on no-op
    const s1 = store.setToolExpansionMode("t2", "expanded")
    expect(store.getToolExpansionMode("t2")).toBe("expanded")
    const s1Noop = store.setToolExpansionMode("t2", "expanded")
    expect(s1Noop).toBe(s1)
    store.setToolExpansionMode("t2", "collapsed")
    expect(store.getToolExpansionMode("t2")).toBe("collapsed")
    expect(store.cycleToolExpansionMode("t2")).toBe("preview")
    const s2 = store.setToolExpansionMode("t2", undefined)
    expect(store.getToolExpansionMode("t2")).toBeUndefined()
    expect(store.setToolExpansionMode("t2", undefined)).toBe(s2)

    // Group 3-state cycling & explicit set/clear (independent from tools)
    expect(store.cycleGroupExpansionMode("burst-1")).toBe("preview")
    expect(store.getGroupExpansionMode("burst-1")).toBe("preview")
    expect(store.cycleGroupExpansionMode("burst-1")).toBe("expanded")
    expect(store.getGroupExpansionMode("burst-1")).toBe("expanded")
    expect(store.cycleGroupExpansionMode("burst-1")).toBe("collapsed")
    expect(store.getGroupExpansionMode("burst-1")).toBeUndefined()

    const g1 = store.setGroupExpansionMode("burst-2", "preview")
    expect(store.getGroupExpansionMode("burst-2")).toBe("preview")
    expect(store.setGroupExpansionMode("burst-2", "preview")).toBe(g1)
    store.setGroupExpansionMode("burst-2", undefined)
    expect(store.getGroupExpansionMode("burst-2")).toBeUndefined()

    // Focus block tracking + reference stability on no-op
    const f1 = store.setFocusedBlockId("burst-1")
    expect(store.getFocusedBlockId()).toBe("burst-1")
    expect(store.setFocusedBlockId("burst-1")).toBe(f1)
    store.setFocusedBlockId("t1")
    expect(store.getFocusedBlockId()).toBe("t1")
    const f2 = store.setFocusedBlockId(undefined)
    expect(store.getFocusedBlockId()).toBeUndefined()
    expect(store.setFocusedBlockId(undefined)).toBe(f2)
  })

  it("preserves toolExpansionOverrides, groupExpansionOverrides, and focusedBlockId across Ctrl+O setVerbose toggles", () => {
    const store = createTuiSessionStore({ verbose: false })
    store.setToolExpansionMode("tool-a", "preview")
    store.setToolExpansionMode("tool-b", "expanded")
    store.setGroupExpansionMode("burst-turn1-tool1", "preview")
    store.setFocusedBlockId("burst-turn1-tool1")

    const beforeOverrides = store.getState().toolExpansionOverrides
    const beforeGroupOverrides = store.getState().groupExpansionOverrides

    // Ctrl+O -> global verbose ON
    const verboseState = store.setVerbose(true)
    expect(verboseState.verbose).toBe(true)
    expect(verboseState.toolExpansionOverrides).toBe(beforeOverrides)
    expect(verboseState.groupExpansionOverrides).toBe(beforeGroupOverrides)
    expect(verboseState.focusedBlockId).toBe("burst-turn1-tool1")

    // Effective mode when verbose is true resolves to expanded
    const resolveForStore = (override: ToolExpansionMode | undefined): ToolExpansionMode =>
      store.getState().verbose ? "expanded" : (override ?? "collapsed")
    expect(resolveForStore(store.getToolExpansionMode("tool-a"))).toBe("expanded")
    expect(resolveForStore(store.getToolExpansionMode("tool-untouched"))).toBe("expanded")

    // Ctrl+O -> global verbose OFF restores per-item & per-group overrides cleanly
    const compactState = store.setVerbose(false)
    expect(compactState.verbose).toBe(false)
    expect(compactState.toolExpansionOverrides).toEqual({
      "tool-a": "preview",
      "tool-b": "expanded"
    })
    expect(compactState.groupExpansionOverrides).toEqual({
      "burst-turn1-tool1": "preview"
    })
    expect(compactState.focusedBlockId).toBe("burst-turn1-tool1")
    expect(resolveForStore(store.getToolExpansionMode("tool-a"))).toBe("preview")
    expect(resolveForStore(store.getToolExpansionMode("tool-b"))).toBe("expanded")
    expect(resolveForStore(store.getGroupExpansionMode("burst-turn1-tool1"))).toBe("preview")
    expect(resolveForStore(store.getToolExpansionMode("tool-untouched"))).toBe("collapsed")
  })

  it("resets expansion overrides and focusedBlockId on clearTurns/replaceTurns and clears focused tool on removeTurn", () => {
    const store = createTuiSessionStore()
    store.beginTurn({ turnId: "turn-1", turnNumber: 1, prompt: "hello" })
    store.upsertToolPart("turn-1", {
      id: "tool-1",
      name: "read",
      state: "success",
      outcome: "ok"
    })
    store.setToolExpansionMode("tool-1", "preview")
    store.setGroupExpansionMode("burst-1", "expanded")
    store.setFocusedBlockId("tool-1")

    // Removing the turn containing focused tool-1 clears focusedBlockId
    store.removeTurn("turn-1")
    expect(store.getFocusedBlockId()).toBeUndefined()

    // clearTurns resets overrides & focus
    store.setFocusedBlockId("burst-1")
    store.clearTurns()
    expect(store.getState().toolExpansionOverrides).toEqual({})
    expect(store.getState().groupExpansionOverrides).toEqual({})
    expect(store.getFocusedBlockId()).toBeUndefined()

    // replaceTurns resets overrides & focus
    store.setToolExpansionMode("tool-9", "expanded")
    store.setGroupExpansionMode("burst-9", "preview")
    store.setFocusedBlockId("tool-9")
    store.replaceTurns([], "sess-new")
    expect(store.getState().sessionId).toBe("sess-new")
    expect(store.getState().toolExpansionOverrides).toEqual({})
    expect(store.getState().groupExpansionOverrides).toEqual({})
    expect(store.getFocusedBlockId()).toBeUndefined()
  })
})

describe("GB-02 (#14858) — Keymap Transcript Block Focus & Priority (`keymap.ts`)", () => {
  it("registers the 4 transcript focus commands with zero warnings, zero ctrl+k defaults, and intact Shift+Tab", () => {
    expect(isValidKeymapCommand("transcript.focusNextBlock")).toBe(true)
    expect(isValidKeymapCommand("transcript.focusPrevBlock")).toBe(true)
    expect(isValidKeymapCommand("transcript.toggleFocusedBlock")).toBe(true)
    expect(isValidKeymapCommand("transcript.exitFocus")).toBe(true)
    expect(DEFAULT_KEYBINDINGS.some((b) => b.key.startsWith("ctrl+k"))).toBe(false)

    const homeDir = makeTempHome("psionic-gb02-km-defaults-")
    const dispatcher = new KeymapDispatcher({ homeDir })
    try {
      expect(dispatcher.getWarnings()).toEqual([])
      dispatcher.setActiveContext("composer")
      expect(dispatcher.dispatch({ name: "tab", shift: true }).command).toBe(
        "global.cyclePrimaryModel"
      )
    } finally {
      dispatcher.dispose()
    }
  })

  it("resolves global meta+[/] and ctrl+x [/] without hijacking printable [/]/space in composer mode", () => {
    const homeDir = makeTempHome("psionic-gb02-km-global-")
    const dispatcher = new KeymapDispatcher({ homeDir })
    try {
      dispatcher.setActiveContext("composer")

      // Printable characters stay completely free while typing in composer
      expect(dispatcher.dispatch({ name: "]" }).handled).toBe(false)
      expect(dispatcher.dispatch({ name: "[" }).handled).toBe(false)
      expect(dispatcher.dispatch({ name: "space" }).handled).toBe(false)

      // Global Alt/Meta + ] / [
      expect(dispatcher.dispatch({ name: "]", meta: true }).command).toBe(
        "transcript.focusNextBlock"
      )
      expect(dispatcher.dispatch({ name: "[", meta: true }).command).toBe(
        "transcript.focusPrevBlock"
      )

      // Global leader chord ctrl+x ] and ctrl+x [
      expect(dispatcher.dispatch({ name: "x", ctrl: true }).pending).toBe(true)
      expect(dispatcher.dispatch({ name: "]" }).command).toBe("transcript.focusNextBlock")

      expect(dispatcher.dispatch({ name: "x", ctrl: true }).pending).toBe(true)
      expect(dispatcher.dispatch({ name: "[" }).command).toBe("transcript.focusPrevBlock")
    } finally {
      dispatcher.dispose()
    }
  })

  it("resolves transcript mode bindings and guarantees modal/picker outrank transcript when transcript is pushed at index 0", () => {
    const homeDir = makeTempHome("psionic-gb02-km-modes-")
    const dispatcher = new KeymapDispatcher({ homeDir })
    try {
      dispatcher.setActiveContext("composer")

      let hasFocusedBlock = false
      let modalOpen = false
      let pickerOpen = false

      // Push in the exact SPEC §1.8 order: "transcript" FIRST (index 0), then "picker", then "modal"
      const disposeTranscript = dispatcher.mode.push("transcript", () => hasFocusedBlock)
      const disposePicker = dispatcher.mode.push("picker", () => pickerOpen)
      const disposeModal = dispatcher.mode.push("modal", () => modalOpen)

      // Initially in composer mode
      expect(dispatcher.getActiveContext()).toBe("composer")

      // Entering transcript focus activates "transcript" mode
      hasFocusedBlock = true
      expect(dispatcher.getActiveContext()).toBe("transcript")
      expect(dispatcher.dispatch({ name: "]" }).command).toBe("transcript.focusNextBlock")
      expect(dispatcher.dispatch({ name: "[" }).command).toBe("transcript.focusPrevBlock")
      expect(dispatcher.dispatch({ name: "down" }).command).toBe("transcript.focusNextBlock")
      expect(dispatcher.dispatch({ name: "up" }).command).toBe("transcript.focusPrevBlock")
      expect(dispatcher.dispatch({ name: "return" }).command).toBe("transcript.toggleFocusedBlock")
      expect(dispatcher.dispatch({ name: "space" }).command).toBe("transcript.toggleFocusedBlock")
      expect(dispatcher.dispatch({ name: "escape" }).command).toBe("transcript.exitFocus")

      // Picker outranks transcript even while a transcript block remains focused
      pickerOpen = true
      expect(dispatcher.getActiveContext()).toBe("picker")
      expect(dispatcher.dispatch({ name: "down" }).command).toBe("picker.next")
      expect(dispatcher.dispatch({ name: "up" }).command).toBe("picker.prev")
      expect(dispatcher.dispatch({ name: "return" }).command).toBe("picker.confirm")
      expect(dispatcher.dispatch({ name: "escape" }).command).toBe("picker.cancel")

      // Modal outranks both picker and transcript
      modalOpen = true
      expect(dispatcher.getActiveContext()).toBe("modal")
      expect(dispatcher.dispatch({ name: "return" }).command).toBe("modal.confirm")
      expect(dispatcher.dispatch({ name: "escape" }).command).toBe("modal.close")

      // Closing modal & picker returns control cleanly to transcript
      modalOpen = false
      pickerOpen = false
      expect(dispatcher.getActiveContext()).toBe("transcript")
      expect(dispatcher.dispatch({ name: "space" }).command).toBe("transcript.toggleFocusedBlock")

      // Clearing focus returns to composer
      hasFocusedBlock = false
      expect(dispatcher.getActiveContext()).toBe("composer")
      expect(dispatcher.dispatch({ name: "]" }).handled).toBe(false)

      disposeModal()
      disposePicker()
      disposeTranscript()
    } finally {
      dispatcher.dispose()
    }
  })
})

describe("GB-02 (#14858) — Help Overlay Transcript Block Focus Tips (`helpOverlay.ts`)", () => {
  it("exposes the Alt+[/] transcript block focus tip in /help General tab and Transcript group in ? overlay", () => {
    const homeDir = makeTempHome("psionic-gb02-help-")
    const dispatcher = new KeymapDispatcher({ homeDir })
    try {
      const helpState = createHelpModalState({ dispatcher })
      const focusTip = helpState.generalItems.find(
        (item) => item.kind === "tip" && item.key === "Alt+[/]"
      )
      expect(focusTip).toBeDefined()
      expect(focusTip?.label.toLowerCase()).toContain("transcript block focus")
      expect(focusTip?.detail).toContain("Enter/Space")
      expect(focusTip?.detail).toContain("Esc")

      // Search filtering surfaces the new tip
      const controller = new HelpModalController({ dispatcher })
      controller.setSearchQuery("transcript block")
      expect(
        controller.getState().filteredGeneral.some((item) => item.key === "Alt+[/]")
      ).toBe(true)

      // Compact `?` shortcut overlay includes the Transcript context bindings
      const shortcutState = createShortcutOverlayState({ dispatcher })
      const transcriptGroup = shortcutState.groups.find((g) => g.context === "transcript")
      expect(transcriptGroup).toBeDefined()
      expect(transcriptGroup?.label).toBe("Transcript")
      const transcriptCommands = new Set(transcriptGroup?.bindings.map((b) => b.command))
      expect(transcriptCommands.has("transcript.focusNextBlock")).toBe(true)
      expect(transcriptCommands.has("transcript.focusPrevBlock")).toBe(true)
      expect(transcriptCommands.has("transcript.toggleFocusedBlock")).toBe(true)
      expect(transcriptCommands.has("transcript.exitFocus")).toBe(true)
    } finally {
      dispatcher.dispose()
    }
  })
})
