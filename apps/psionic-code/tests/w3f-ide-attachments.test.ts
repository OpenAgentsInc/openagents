import { describe, expect, it } from "vitest"
import {
  IdeContextTracker,
  buildIdeTurnAttachments,
  createIdeAttachmentState,
  formatIdeDiagnosticsBlock,
  formatIdeOpenedFileBlock,
  formatIdeSelectionBlock,
  resetIdeAttachmentState
} from "../src/ide/ideAttachments.ts"
import type {
  IdeBridgeClient,
  IdeFileDiagnostics,
  IdeOpenEditor,
  IdeSelection
} from "../src/ide/ideBridgeClient.ts"

describe("Wave 3F — IDE Context Attachments & Deduplication", () => {
  const cwd = "/workspace/project"

  it("formats <ide_selection> with relative path, line range, and bounded truncation", () => {
    const selection: IdeSelection = {
      filePath: "/workspace/project/src/server.ts",
      text: "function start() {\n  return 42\n}",
      range: {
        start: { line: 12, character: 1 },
        end: { line: 14, character: 2 }
      },
      isEmpty: false,
      languageId: "typescript",
      updatedAtMs: Date.now()
    }

    const block = formatIdeSelectionBlock(selection, {
      cwd,
      ideName: "Cursor"
    })
    expect(block).toContain('<ide_selection file="src/server.ts" lines="12-14" cols="1-2" language="typescript" ide="Cursor">')
    expect(block).toContain("function start()")
    expect(block).toContain("</ide_selection>")

    // Safely escapes embedded closing tags
    const tricky: IdeSelection = {
      ...selection,
      text: "const s = '</ide_selection>'"
    }
    const safeBlock = formatIdeSelectionBlock(tricky, { cwd })
    expect(safeBlock.match(/<\/ide_selection>/g)?.length).toBe(1)
  })

  it("deduplicates unchanged selections across consecutive turns and re-emits only on change or reset", () => {
    const state = createIdeAttachmentState()
    const selection: IdeSelection = {
      filePath: "/workspace/project/src/index.ts",
      text: "export const x = 1",
      range: { start: { line: 1, character: 1 }, end: { line: 1, character: 19 } },
      isEmpty: false,
      updatedAtMs: Date.now()
    }

    // Turn 1: emits selection
    const turn1 = buildIdeTurnAttachments(state, { cwd, selection, ideName: "VS Code" })
    expect(turn1.attachments).toHaveLength(1)
    expect(turn1.attachments[0]!.kind).toBe("ide_selection")
    expect(turn1.formattedBlock).toContain("<ide_selection")

    // Turn 2: identical selection -> suppressed!
    const turn2 = buildIdeTurnAttachments(state, { cwd, selection, ideName: "VS Code" })
    expect(turn2.attachments).toHaveLength(0)
    expect(turn2.formattedBlock).toBe("")

    // Turn 3: user changes selection -> re-emits
    const turn3 = buildIdeTurnAttachments(state, {
      cwd,
      selection: { ...selection, text: "export const x = 2" },
      ideName: "VS Code"
    })
    expect(turn3.attachments).toHaveLength(1)
    expect(turn3.formattedBlock).toContain("export const x = 2")

    // Reset allows re-emitting same selection (e.g. post-compaction)
    resetIdeAttachmentState(state)
    const turn4 = buildIdeTurnAttachments(state, {
      cwd,
      selection: { ...selection, text: "export const x = 2" },
      ideName: "VS Code"
    })
    expect(turn4.attachments).toHaveLength(1)
  })

  it("emits <ide_opened_file> with open tabs when no text is selected, and deduplicates unchanged tabs", () => {
    const state = createIdeAttachmentState()
    const openEditors: ReadonlyArray<IdeOpenEditor> = [
      { filePath: "/workspace/project/src/main.ts", isActive: true, isDirty: true },
      { filePath: "/workspace/project/package.json", isActive: false, isDirty: false }
    ]

    const first = buildIdeTurnAttachments(state, {
      cwd,
      selection: {
        filePath: "/workspace/project/src/main.ts",
        text: "",
        range: { start: { line: 24, character: 1 }, end: { line: 24, character: 1 } },
        isEmpty: true,
        updatedAtMs: Date.now()
      },
      openEditors,
      ideName: "Antigravity"
    })

    expect(first.attachments).toHaveLength(1)
    expect(first.attachments[0]!.kind).toBe("ide_opened_file")
    expect(first.formattedBlock).toContain('<ide_opened_file file="src/main.ts" line="24" ide="Antigravity">')
    expect(first.formattedBlock).toContain("Other open tabs: package.json")

    // Standalone helper sanity check
    const standalone = formatIdeOpenedFileBlock("/workspace/project/src/main.ts", {
      cwd,
      openEditors
    })
    expect(standalone).toContain("</ide_opened_file>")

    // Turn 2 identical -> deduplicated
    const second = buildIdeTurnAttachments(state, {
      cwd,
      selection: {
        filePath: "/workspace/project/src/main.ts",
        text: "",
        range: { start: { line: 24, character: 1 }, end: { line: 24, character: 1 } },
        isEmpty: true,
        updatedAtMs: Date.now()
      },
      openEditors,
      ideName: "Antigravity"
    })
    expect(second.attachments).toHaveLength(0)
  })

  it("computes incremental <ide_diagnostics> deltas (added, unchanged suppression, resolved, severity filtering)", () => {
    const state = createIdeAttachmentState()
    const initialDiag: ReadonlyArray<IdeFileDiagnostics> = [
      {
        filePath: "/workspace/project/src/a.ts",
        diagnostics: [
          { message: "Type 'string' is not assignable to 'number'", severity: "error", line: 5, character: 3, source: "ts", code: "2322" },
          { message: "Consider const", severity: "hint", line: 9, character: 1, source: "eslint" }
        ]
      }
    ]

    // Turn 1: error included, hint filtered by default minSeverity="warning"
    const t1 = buildIdeTurnAttachments(state, { cwd, diagnostics: initialDiag, ideName: "JetBrains" })
    expect(t1.attachments).toHaveLength(1)
    expect(t1.attachments[0]!.kind).toBe("ide_diagnostics")
    expect(t1.diagnosticsDelta.added).toHaveLength(1)
    expect(t1.diagnosticsDelta.resolved).toHaveLength(0)
    expect(t1.formattedBlock).toContain('added="1" resolved="0" active="1"')
    expect(t1.formattedBlock).toContain("[ts:2322]")
    expect(t1.formattedBlock).not.toContain("Consider const")

    // Turn 2: identical diagnostics -> ZERO emission!
    const t2 = buildIdeTurnAttachments(state, { cwd, diagnostics: initialDiag, ideName: "JetBrains" })
    expect(t2.attachments).toHaveLength(0)
    expect(t2.diagnosticsDelta.added).toHaveLength(0)
    expect(t2.diagnosticsDelta.unchangedCount).toBe(1)

    // Turn 3: original error resolved, new warning added in b.ts
    const updatedDiag: ReadonlyArray<IdeFileDiagnostics> = [
      {
        filePath: "/workspace/project/src/b.ts",
        diagnostics: [
          { message: "Unused import", severity: "warning", line: 1, character: 10, source: "ts", code: "6133" }
        ]
      }
    ]
    const t3 = buildIdeTurnAttachments(state, { cwd, diagnostics: updatedDiag, ideName: "JetBrains" })
    expect(t3.attachments).toHaveLength(1)
    expect(t3.diagnosticsDelta.added).toHaveLength(1)
    expect(t3.diagnosticsDelta.resolved).toHaveLength(1)
    expect(t3.formattedBlock).toContain("src/b.ts:")
    expect(t3.formattedBlock).toContain("Unused import")
    expect(t3.formattedBlock).toContain("Resolved diagnostics: src/a.ts (1)")

    // Format helper direct check
    const block = formatIdeDiagnosticsBlock(t3.diagnosticsDelta, { ideName: "JetBrains" })
    expect(block).toContain("</ide_diagnostics>")
  })

  it("tracks live selection_changed and diagnostics_changed events via IdeContextTracker", async () => {
    let selListener: ((s: IdeSelection) => void) | undefined
    let diagListener: ((d: ReadonlyArray<IdeFileDiagnostics>) => void) | undefined

    const fakeClient = {
      isConnected: () => true,
      getLastSelection: () => null,
      getLastDiagnostics: () => [],
      onSelectionChanged: (fn: (s: IdeSelection) => void) => {
        selListener = fn
        return () => {
          selListener = undefined
        }
      },
      onDiagnosticsChanged: (fn: (d: ReadonlyArray<IdeFileDiagnostics>) => void) => {
        diagListener = fn
        return () => {
          diagListener = undefined
        }
      },
      getCurrentSelection: async () => ({
        filePath: "/workspace/project/src/polled.ts",
        text: "const polled = true",
        range: { start: { line: 2, character: 1 }, end: { line: 2, character: 20 } },
        isEmpty: false,
        updatedAtMs: Date.now()
      }),
      getOpenEditors: async () => [],
      getDiagnostics: async () => []
    } as unknown as IdeBridgeClient

    const tracker = new IdeContextTracker({ cwd, ideName: "Cursor" })
    tracker.attach(fakeClient)

    // Push live events before turn start
    selListener?.({
      filePath: "/workspace/project/src/pushed.ts",
      text: "return ok()",
      range: { start: { line: 8, character: 3 }, end: { line: 8, character: 14 } },
      isEmpty: false,
      updatedAtMs: Date.now()
    })
    diagListener?.([
      {
        filePath: "/workspace/project/src/pushed.ts",
        diagnostics: [{ message: "Missing semicolon", severity: "warning", line: 8, character: 14 }]
      }
    ])

    const turn1 = await tracker.collectTurnAttachments()
    expect(turn1.attachments).toHaveLength(2)
    expect(turn1.formattedBlock).toContain("<ide_selection")
    expect(turn1.formattedBlock).toContain("<ide_diagnostics")

    // Unchanged turn emits nothing
    const turn2 = await tracker.collectTurnAttachments()
    expect(turn2.attachments).toHaveLength(0)

    // Polling picks up updated selection
    const turn3 = await tracker.collectTurnAttachments({ poll: true })
    expect(turn3.attachments).toHaveLength(2) // new selection + resolved diagnostics
    expect(turn3.formattedBlock).toContain("const polled = true")
    expect(turn3.diagnosticsDelta.resolved).toHaveLength(1)

    tracker.detach()
    expect(selListener).toBeUndefined()
    expect(diagListener).toBeUndefined()
  })
})
