import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { TurnSnapshotStore } from "../src/chat/turnSnapshots.ts"
import { resolveWorkspaceTrustGate } from "../src/runtime/trust.ts"
import { createModalStackController } from "../src/tui/modalPrimitives.ts"
import {
  DoubleEscDetector,
  createRewindModalDescriptor,
  type RewindModalResult
} from "../src/tui/rewindModal.ts"
import {
  createTrustDialogDescriptor,
  createWorkspaceTrustPrompter,
  inspectTrustDialogRisks,
  type TrustDialogResult
} from "../src/tui/trustDialog.ts"

describe("Wave 1H — Blocking OpenTUI TrustDialog", () => {
  it("detects .mcp.json servers, .psionic/.claude settings, hooks, and skills", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1h-trust-"))
    try {
      fs.writeFileSync(
        path.join(tmpDir, ".mcp.json"),
        JSON.stringify({
          mcpServers: {
            github: { command: "npx", args: ["-y", "mcp-github"] },
            postgres: { url: "http://127.0.0.1:4444/mcp" }
          }
        }),
        "utf8"
      )
      fs.mkdirSync(path.join(tmpDir, ".psionic", "hooks"), { recursive: true })
      fs.writeFileSync(
        path.join(tmpDir, ".psionic", "settings.json"),
        JSON.stringify({
          permissions: { allow: ["bash:git *"] },
          env: { FOO: "bar" }
        }),
        "utf8"
      )
      fs.mkdirSync(path.join(tmpDir, ".claude", "skills"), { recursive: true })
      fs.writeFileSync(
        path.join(tmpDir, ".claude", "settings.json"),
        JSON.stringify({ hooks: { PreToolUse: [] } }),
        "utf8"
      )

      const inspection = inspectTrustDialogRisks(tmpDir)
      expect(inspection.artifacts.hasRepoMcpConfig).toBe(true)
      expect(inspection.artifacts.hasRepoSettings).toBe(true)
      expect(inspection.artifacts.hasRepoHooks).toBe(true)
      expect(inspection.mcpServers).toEqual(["github", "postgres"])
      expect(inspection.items.some((i) => i.category === "mcp" && i.detail?.includes("github"))).toBe(true)
      expect(inspection.items.some((i) => i.relativePath === ".psionic/settings.json")).toBe(true)
      expect(inspection.items.some((i) => i.relativePath === ".claude/settings.json")).toBe(true)
      expect(inspection.items.some((i) => i.category === "hooks")).toBe(true)
      expect(inspection.items.some((i) => i.category === "skills")).toBe(true)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("mounts as a blocking non-dismissible modal on ModalStackController and bridges resolveWorkspaceTrustGate", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1h-trust-gate-"))
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1h-trust-home-"))
    try {
      fs.writeFileSync(path.join(tmpDir, ".mcp.json"), '{"mcpServers":{"demo":{}}}', "utf8")

      const stack = createModalStackController()
      let resolved: TrustDialogResult | undefined
      const { descriptor } = createTrustDialogDescriptor({
        cwd: tmpDir,
        onResolve: (r) => {
          resolved = r
        }
      })

      expect(descriptor.priority).toBe("blocking")
      expect(descriptor.dismissible).toBe(false)
      stack.push(descriptor)
      expect(stack.hasBlocking()).toBe(true)

      // Navigate down to safe-mode (index 1), then confirm with Enter
      stack.dispatchKey({ name: "down", sequence: "", ctrl: false, meta: false, shift: false })
      const outcome = stack.dispatchKey({
        name: "return",
        sequence: "\r",
        ctrl: false,
        meta: false,
        shift: false
      })
      expect(outcome.handled).toBe(true)
      expect(stack.isOpen()).toBe(false)
      expect(resolved?.action).toBe("safe-mode")
      expect(resolved?.trusted).toBe(false)

      // Esc resolves explicit exit result
      const { descriptor: escDesc } = createTrustDialogDescriptor({ cwd: tmpDir })
      stack.push(escDesc)
      const escRes = stack.dispatchKey({
        name: "escape",
        sequence: "\x1b",
        ctrl: false,
        meta: false,
        shift: false
      })
      expect(escRes.handled).toBe(true)
      if (escRes.handled && escRes.close) {
        expect((escRes.result as TrustDialogResult).action).toBe("exit")
      }

      // Bridge into resolveWorkspaceTrustGate (`promptForTrust`)
      const prompter = createWorkspaceTrustPrompter(async (desc) => {
        const keyRes = desc.handleKey({
          name: "1",
          sequence: "1",
          ctrl: false,
          meta: false,
          shift: false
        })
        return keyRes.handled && keyRes.close ? keyRes.result : undefined
      })
      const gate = await resolveWorkspaceTrustGate(tmpDir, {
        homeDir: tmpHome,
        env: {},
        workspaceTrustEnabled: true,
        promptForTrust: prompter
      })
      expect(gate.trusted).toBe(true)
      expect(gate.source).toBe("interactive")
      expect(gate.phase).toBe(2)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})

describe("Wave 1H — TurnSnapshotStore.getDiffStatsSinceTurn() & 2-Step RewindModal", () => {
  it("computes accurate +N -M diff stats across modified, created, deleted, and binary files", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1h-snap-"))
    const snapDir = path.join(tmpDir, ".snapshots")
    try {
      const store = new TurnSnapshotStore({ sessionId: "s-diff", snapshotDir: snapDir })
      const appPath = path.join(tmpDir, "app.ts")
      const newPath = path.join(tmpDir, "created.ts")
      const delPath = path.join(tmpDir, "removed.ts")
      const binPath = path.join(tmpDir, "blob.bin")

      fs.writeFileSync(appPath, "line1\nline2\nline3\n", "utf8")
      fs.writeFileSync(delPath, "oldA\noldB\n", "utf8")
      fs.writeFileSync(binPath, Buffer.from([0x00, 0x01, 0x02]))

      // Turn 1: modifies app.ts (+2 -1) and creates created.ts (+3 -0)
      store.beginTurn({
        turn: 1,
        historyLengthBefore: 0,
        turnsBefore: 0,
        transcriptHeadUuid: null,
        promptPreview: "Refactor app and add helper"
      })
      const preApp1 = store.preparePreEditSnapshot(1, appPath)!
      fs.writeFileSync(appPath, "line1\nline2-edited\nline3\nline4\n", "utf8")
      store.commitPreEditSnapshot(1, preApp1)

      const preNew = store.preparePreEditSnapshot(1, newPath)!
      fs.writeFileSync(newPath, "export const a = 1\nexport const b = 2\nexport const c = 3\n", "utf8")
      store.commitPreEditSnapshot(1, preNew)
      store.finishTurn(1)

      // Turn 2: deletes removed.ts (-2) and modifies blob.bin (binary)
      store.beginTurn({
        turn: 2,
        historyLengthBefore: 2,
        turnsBefore: 1,
        transcriptHeadUuid: "u1",
        promptPreview: "Delete old file and update binary"
      })
      const preDel = store.preparePreEditSnapshot(2, delPath)!
      fs.rmSync(delPath)
      store.commitPreEditSnapshot(2, preDel)

      const preBin = store.preparePreEditSnapshot(2, binPath)!
      fs.writeFileSync(binPath, Buffer.from([0x00, 0xff, 0xfe]))
      store.commitPreEditSnapshot(2, preBin)
      store.finishTurn(2)

      // Since Turn 1 (inclusive): all 4 files changed; +5 -3 lines (app +2 -1, created +3, deleted -2, bin 0/0)
      const since1 = store.getDiffStatsSinceTurn(1, { cwd: tmpDir })
      expect(since1.turnsCount).toBe(2)
      expect(since1.filesChanged).toBe(4)
      expect(since1.addedLines).toBe(5)
      expect(since1.removedLines).toBe(3)
      expect(since1.summary).toBe("4 files · +5 -3")
      expect(since1.files.find((f) => f.displayPath === "created.ts")?.status).toBe("created")
      expect(since1.files.find((f) => f.displayPath === "removed.ts")?.status).toBe("deleted")
      expect(since1.files.find((f) => f.displayPath === "blob.bin")?.status).toBe("binary")

      // Strictly after Turn 1 (inclusive: false) == Turn 2 only
      const after1 = store.getDiffStatsSinceTurn(1, { cwd: tmpDir, inclusive: false })
      expect(after1.turnsCount).toBe(1)
      expect(after1.filesChanged).toBe(2)
      expect(after1.addedLines).toBe(0)
      expect(after1.removedLines).toBe(2)

      // Selector helper
      const bySteps = store.getDiffStatsForSelector({ kind: "steps", steps: 1 }, { cwd: tmpDir })
      expect(bySteps.filesChanged).toBe(2)
      expect(bySteps.removedLines).toBe(2)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("drives 2-step RewindModal (timeline -> restore modes / Summarize from here / Esc back) and DoubleEscDetector", () => {
    // DoubleEscDetector
    const detector = new DoubleEscDetector({ windowMs: 450 })
    expect(detector.recordEscape(1000)).toBe(false)
    expect(detector.recordEscape(1300)).toBe(true)
    expect(detector.recordEscape(1400)).toBe(false) // reset after trigger
    expect(detector.recordEscape(2000)).toBe(false) // > 450ms expired

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1h-rewind-modal-"))
    try {
      const store = new TurnSnapshotStore({
        sessionId: "s-rewind",
        snapshotDir: path.join(tmpDir, ".snapshots")
      })
      const fileA = path.join(tmpDir, "a.ts")
      fs.writeFileSync(fileA, "const x = 1\n", "utf8")

      // Turn 1: edits fileA
      store.beginTurn({
        turn: 1,
        historyLengthBefore: 0,
        turnsBefore: 0,
        transcriptHeadUuid: null,
        promptPreview: "Update constant x"
      })
      const pre = store.preparePreEditSnapshot(1, fileA)!
      fs.writeFileSync(fileA, "const x = 42\nconst y = 99\n", "utf8")
      store.commitPreEditSnapshot(1, pre)
      store.finishTurn(1)

      // Turn 2: conversation only (no file edits)
      store.beginTurn({
        turn: 2,
        historyLengthBefore: 2,
        turnsBefore: 1,
        transcriptHeadUuid: "u1",
        promptPreview: "Explain why x is 42"
      })
      store.finishTurn(2)

      const { controller, descriptor } = createRewindModalDescriptor({ store, cwd: tmpDir })
      // Starts on Step 1 at newest turn (index 1 = turn-2)
      expect(controller.getState().step).toBe("select-turn")
      expect(controller.getSelectedTurnItem()?.snapshot.turn).toBe(2)

      // Enter Turn 2 -> code-only must be disabled since Turn 2 had no file changes
      controller.handleKey({ name: "return", sequence: "\r", ctrl: false, meta: false, shift: false })
      expect(controller.getState().step).toBe("select-action")
      expect(controller.getState().actionOptions[2]?.disabled).toBe(true)

      // Pressing `3` shows warning instead of closing
      const disabledPick = controller.handleKey({
        name: "3",
        sequence: "3",
        ctrl: false,
        meta: false,
        shift: false
      })
      expect(disabledPick.handled).toBe(true)
      expect("close" in disabledPick && disabledPick.close).toBe(false)
      expect(controller.getState().notice).toContain("No file changes")

      // Esc returns to Step 1
      controller.handleKey({ name: "escape", sequence: "\x1b", ctrl: false, meta: false, shift: false })
      expect(controller.getState().step).toBe("select-turn")

      // Move up to Turn 1 (has +2 -1 changes), enter Step 2
      controller.handleKey({ name: "up", sequence: "", ctrl: false, meta: false, shift: false })
      expect(controller.getSelectedTurnItem()?.snapshot.turn).toBe(1)
      controller.handleKey({ name: "return", sequence: "\r", ctrl: false, meta: false, shift: false })
      expect(controller.getState().actionOptions[2]?.disabled).toBe(false)

      // Toggle file preview with `p`
      expect(controller.getState().showFilePreview).toBe(true)
      controller.handleKey({ name: "p", sequence: "p", ctrl: false, meta: false, shift: false })
      expect(controller.getState().showFilePreview).toBe(false)

      // Press Tab to enter "Summarize from here" focus note, type note, and submit
      controller.handleKey({ name: "tab", sequence: "\t", ctrl: false, meta: false, shift: false })
      expect(controller.getState().summarizeNoteMode).toBe(true)
      for (const ch of "keep API changes") {
        controller.handleKey({ name: ch, sequence: ch, ctrl: false, meta: false, shift: false })
      }
      const res = descriptor.handleKey({
        name: "return",
        sequence: "\r",
        ctrl: false,
        meta: false,
        shift: false
      })
      expect(res.handled && res.close).toBe(true)
      if (res.handled && res.close) {
        const result = res.result as RewindModalResult
        expect(result.action).toBe("summarize")
        expect(result.targetTurn?.turn).toBe(1)
        expect(result.diffStats?.addedLines).toBe(2)
        expect(result.diffStats?.removedLines).toBe(1)
        expect(result.summarizeNote).toBe("keep API changes")
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
