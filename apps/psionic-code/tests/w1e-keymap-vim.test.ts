import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_KEYBINDINGS,
  KEYMAP_CONTEXTS,
  KeymapDispatcher,
  findRawJsonDuplicateKeys,
  getDefaultKeybindingsTemplate,
  isValidKeymapCommand,
  parseSlashKeyCommand,
  resolveKeybindingsFilePath,
  validateReservedShortcut
} from "../src/tui/keymap.ts"

describe("Wave 1E — Keymap (`ctrl+x` chords, expanded contexts, `command:<slash>`, reserved validation)", () => {
  it("moves global picker chords off ctrl+k onto ctrl+x so ctrl+k stays free for readline kill-to-EOL", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1e-keymap-ctrlx-"))
    const dispatcher = new KeymapDispatcher({ homeDir: tmpHome })
    try {
      dispatcher.setActiveContext("composer")

      // Ctrl+K must NOT be hijacked by any global chord
      const ctrlK = dispatcher.dispatch({ name: "k", ctrl: true })
      expect(ctrlK.handled).toBe(false)
      expect(ctrlK.pending).toBe(false)
      expect(DEFAULT_KEYBINDINGS.some((b) => b.key.startsWith("ctrl+k"))).toBe(false)

      // All 4 global pickers live on ctrl+x ctrl+{m,t,c,p}
      const pairs: ReadonlyArray<readonly [string, string]> = [
        ["m", "global.openModelPicker"],
        ["t", "global.openThemePicker"],
        ["c", "global.openConfigPicker"],
        ["p", "global.openMcpPicker"]
      ]
      for (const [secondKey, expectedCmd] of pairs) {
        const first = dispatcher.dispatch({ name: "x", ctrl: true })
        expect(first.pending).toBe(true)
        const second = dispatcher.dispatch({ name: secondKey, ctrl: true })
        expect(second.handled).toBe(true)
        expect(second.pending).toBe(false)
        expect(second.command).toBe(expectedCmd)
      }

      // Composer readline undo & kill-ring bindings
      expect(dispatcher.dispatch({ name: "_", ctrl: true }).command).toBe("composer.undo")
      expect(dispatcher.dispatch({ name: "y", ctrl: true }).command).toBe("composer.yank")
      expect(dispatcher.dispatch({ name: "y", meta: true }).command).toBe("composer.yankPop")
      expect(dispatcher.dispatch({ name: "v", meta: true }).command).toBe("composer.pasteImage")
      expect(dispatcher.getKeyForCommand("global.openModelPicker")).toBe("ctrl+x ctrl+m")
    } finally {
      dispatcher.dispose()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("supports expanded keymap contexts and `command:<slashName>` custom slash bindings", () => {
    expect(KEYMAP_CONTEXTS).toContain("autocomplete")
    expect(KEYMAP_CONTEXTS).toContain("historySearch")
    expect(KEYMAP_CONTEXTS).toContain("search")
    expect(KEYMAP_CONTEXTS).toContain("modal")
    expect(KEYMAP_CONTEXTS).toContain("tabs")
    expect(KEYMAP_CONTEXTS).toContain("help")
    expect(KEYMAP_CONTEXTS).toContain("confirmation")

    expect(parseSlashKeyCommand("command:diff")).toBe("diff")
    expect(parseSlashKeyCommand("command:team:lint-all")).toBe("team:lint-all")
    expect(parseSlashKeyCommand("command:bad space")).toBeUndefined()
    expect(isValidKeymapCommand("command:diff")).toBe(true)
    expect(isValidKeymapCommand("global.clear")).toBe(true)
    expect(isValidKeymapCommand("bogus.cmd")).toBe(false)

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1e-keymap-slash-"))
    const firedSlash: Array<string> = []
    const dispatcher = new KeymapDispatcher({
      homeDir: tmpHome,
      overrides: [
        { context: "global", key: "ctrl+x ctrl+d", command: "command:diff" },
        { context: "composer", key: "meta+c", command: "command:compact" }
      ],
      onSlashCommand: (name) => {
        firedSlash.push(name)
        return true
      }
    })
    try {
      expect(dispatcher.getWarnings()).toEqual([])

      dispatcher.setActiveContext("composer")
      expect(dispatcher.dispatch({ name: "x", ctrl: true }).pending).toBe(true)
      const diffRes = dispatcher.dispatch({ name: "d", ctrl: true })
      expect(diffRes.handled).toBe(true)
      expect(diffRes.command).toBe("command:diff")
      expect(diffRes.slashCommand).toBe("diff")

      const compactRes = dispatcher.dispatch({ name: "c", meta: true })
      expect(compactRes.slashCommand).toBe("compact")
      expect(firedSlash).toEqual(["diff", "compact"])

      // Context isolation across newly added layers
      dispatcher.setActiveContext("autocomplete")
      expect(dispatcher.dispatch({ name: "tab" }).command).toBe("autocomplete.completeLcp")
      expect(dispatcher.dispatch({ name: "return" }).command).toBe("autocomplete.accept")

      dispatcher.setActiveContext("historySearch")
      expect(dispatcher.dispatch({ name: "tab" }).command).toBe("historySearch.edit")
      expect(dispatcher.dispatch({ name: "r", ctrl: true }).command).toBe("historySearch.next")

      dispatcher.setActiveContext("tabs")
      expect(dispatcher.dispatch({ name: "tab" }).command).toBe("tabs.next")
      expect(dispatcher.dispatch({ name: "tab", shift: true }).command).toBe("tabs.prev")

      expect(getDefaultKeybindingsTemplate()).toContain("command:diff")
    } finally {
      dispatcher.dispose()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("validates reserved shortcuts and scans raw JSON for duplicate keys before JSON.parse", () => {
    expect(validateReservedShortcut("ctrl+c", "linux")).toMatchObject({
      reserved: true,
      severity: "error"
    })
    expect(validateReservedShortcut("ctrl+d", "darwin")).toMatchObject({
      reserved: true,
      severity: "error"
    })
    expect(validateReservedShortcut("ctrl+m", "darwin")).toMatchObject({
      reserved: true,
      severity: "error"
    })
    expect(validateReservedShortcut("ctrl+z", "linux")).toMatchObject({
      reserved: true,
      severity: "warning"
    })
    expect(validateReservedShortcut("cmd+q", "darwin")).toMatchObject({
      reserved: true,
      severity: "warning"
    })
    expect(validateReservedShortcut("cmd+q", "linux")).toEqual({ reserved: false })

    const dupJson = `{
      "global": {
        "ctrl+f": "global.transcriptSearch",
        "ctrl+f": "global.clear"
      }
    }`
    expect(findRawJsonDuplicateKeys(dupJson)).toEqual([{ key: "ctrl+f", path: "global.ctrl+f" }])

    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1e-keymap-res-"))
    const kbPath = resolveKeybindingsFilePath(tmpHome)
    fs.mkdirSync(path.dirname(kbPath), { recursive: true })
    fs.writeFileSync(
      kbPath,
      `{
        "global": {
          "ctrl+c": "global.clear",
          "ctrl+z": "global.clear",
          "ctrl+f": "global.transcriptSearch",
          "ctrl+f": "global.toggleThinking"
        }
      }`,
      "utf8"
    )
    const dispatcher = new KeymapDispatcher({ homeDir: tmpHome, platform: "darwin" })
    try {
      const codes = dispatcher.getWarnings().map((w) => w.code)
      expect(codes).toContain("reserved_shortcut")
      expect(codes).toContain("duplicate_key")
      // Non-rebindable `ctrl+c` remains bound to `global.interruptOrExit`, NOT `global.clear`
      expect(dispatcher.dispatch({ name: "c", ctrl: true }).command).toBe("global.interruptOrExit")
    } finally {
      dispatcher.dispose()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})
