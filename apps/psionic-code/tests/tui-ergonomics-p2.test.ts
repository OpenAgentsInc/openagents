import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { isCloudFeatureEnabled } from "../src/features.ts"
import {
  BUILTIN_COMMAND_HANDLERS,
  BUILTIN_COMMANDS,
  BUILTIN_SLASH_COMMANDS,
  ChatSession,
  CommandRegistry,
  ComposerUndoStack,
  DARKLIT_PSIONIC_THEME,
  ImageAttachmentRegistry,
  KeymapDispatcher,
  LIGHT_PSIONIC_THEME,
  PasteRegistry,
  PromptStash,
  ReverseHistorySearch,
  TranscriptSearchController,
  WorkspaceFileIndex,
  computeAutocompleteItems,
  computeCacheHitRate,
  createConfigPickerState,
  createMcpPickerState,
  createModelPickerState,
  createThemePickerState,
  createVimState,
  detectOsColorScheme,
  estimateSessionUsdSpend,
  filterInteractivePickerItems,
  formatFooterLeft,
  formatFooterUsageMetrics,
  formatVimModeBadge,
  getVimVisualRange,
  highlightTranscriptMatch,
  openInExternalEditor,
  readStoredPreferences,
  reduceInteractivePickerKey,
  reduceVimKey,
  resolveKeybindingsFilePath,
  resolveThemePreset,
  saveStoredPreferences,
  serializeAnthropicMessages,
  serializeOpenAiMessages,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatMessage,
  type McpServerState,
  type VimKeyInput,
  type VimState
} from "../src/index.ts"

function feedVim(initial: VimState, keys: ReadonlyArray<string | VimKeyInput>): VimState {
  let state = initial
  for (const k of keys) {
    const input: VimKeyInput =
      typeof k === "string"
        ? k === "<Esc>"
          ? { name: "escape" }
          : k === "<CR>"
            ? { name: "return" }
            : k === "<BS>"
              ? { name: "backspace" }
              : { name: k.toLowerCase(), sequence: k, shift: k !== k.toLowerCase() }
        : k
    state = reduceVimKey(state, input).state
  }
  return state
}

function feedVimChars(initial: VimState, seq: string): VimState {
  return feedVim(initial, Array.from(seq))
}

describe("Pillar 1 — @opentui/keymap Layered Contexts, Chords & User Overrides", () => {
  it("resolves layered context priority across global, composer, approval, picker, and subagent", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-keymap-layers-"))
    const fired: Array<string> = []
    const dispatcher = new KeymapDispatcher({
      homeDir: tmpHome,
      onCommand: (cmd) => {
        fired.push(cmd)
        return true
      }
    })
    try {
      // Approval context shadows Escape/Enter/y/a/n
      dispatcher.setActiveContext("approval")
      expect(dispatcher.dispatch({ name: "y" }).command).toBe("approval.allow")
      expect(dispatcher.dispatch({ name: "a" }).command).toBe("approval.allowSession")
      expect(dispatcher.dispatch({ name: "escape" }).command).toBe("approval.deny")

      // Picker context handles arrow/enter/escape navigation
      dispatcher.setActiveContext("picker")
      expect(dispatcher.dispatch({ name: "down" }).command).toBe("picker.next")
      expect(dispatcher.dispatch({ name: "up" }).command).toBe("picker.prev")
      expect(dispatcher.dispatch({ name: "return" }).command).toBe("picker.confirm")
      expect(dispatcher.dispatch({ name: "escape" }).command).toBe("picker.cancel")

      // Subagent panel context handles x / enter / escape
      dispatcher.setActiveContext("subagent")
      expect(dispatcher.dispatch({ name: "x" }).command).toBe("subagent.stopOrDismiss")
      expect(dispatcher.dispatch({ name: "return" }).command).toBe("subagent.view")
      expect(dispatcher.dispatch({ name: "escape" }).command).toBe("subagent.exitPanel")

      // Composer context handles Ctrl+G, Ctrl+S, Ctrl+R, Ctrl+Z + inherits global Ctrl+O / Shift+Tab
      dispatcher.setActiveContext("composer")
      expect(dispatcher.dispatch({ name: "g", ctrl: true }).command).toBe(
        "composer.openExternalEditor"
      )
      expect(dispatcher.dispatch({ name: "s", ctrl: true }).command).toBe("composer.stashToggle")
      expect(dispatcher.dispatch({ name: "r", ctrl: true }).command).toBe(
        "composer.reverseHistorySearch"
      )
      expect(dispatcher.dispatch({ name: "o", ctrl: true }).command).toBe("global.toggleThinking")
      expect(dispatcher.dispatch({ name: "tab", shift: true }).command).toBe(
        "global.cyclePermissionMode"
      )
      // Unbound plain printable key in composer is NOT consumed
      expect(dispatcher.dispatch({ name: "a" }).handled).toBe(false)
      expect(fired.length).toBeGreaterThanOrEqual(12)
    } finally {
      dispatcher.dispose()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("supports multi-key chords, Escape clearing pending chord, and live user keybindings.json overrides + hot-reload", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-keymap-chords-"))
    const kbPath = resolveKeybindingsFilePath(tmpHome)
    fs.mkdirSync(path.dirname(kbPath), { recursive: true })
    fs.writeFileSync(
      kbPath,
      JSON.stringify({
        bindings: [
          { context: "global", key: "ctrl+t", command: "global.toggleThinking" },
          { context: "composer", key: "ctrl+x ctrl+s", command: "composer.stashToggle" },
          { context: "global", key: "ctrl+l", command: null }
        ]
      }),
      "utf8"
    )

    const dispatcher = new KeymapDispatcher({ homeDir: tmpHome })
    try {
      expect(dispatcher.getWarnings()).toEqual([])
      dispatcher.setActiveContext("composer")

      // Default chord `ctrl+x ctrl+m` opens model picker (`ctrl+k` is free for readline kill-to-EOL)
      const first = dispatcher.dispatch({ name: "x", ctrl: true })
      expect(first.handled).toBe(true)
      expect(first.pending).toBe(true)
      expect(first.pendingSequence.length).toBe(1)

      const second = dispatcher.dispatch({ name: "m", ctrl: true })
      expect(second.handled).toBe(true)
      expect(second.pending).toBe(false)
      expect(second.command).toBe("global.openModelPicker")

      // Escape clears a pending chord cleanly
      const pending = dispatcher.dispatch({ name: "x", ctrl: true })
      expect(pending.pending).toBe(true)
      dispatcher.dispatch({ name: "escape" })
      expect(dispatcher.hasPendingSequence()).toBe(false)

      // User override `ctrl+t` and custom chord `ctrl+x ctrl+s` work; `ctrl+l` was unbound
      expect(dispatcher.dispatch({ name: "t", ctrl: true }).command).toBe("global.toggleThinking")
      expect(dispatcher.dispatch({ name: "l", ctrl: true }).handled).toBe(false)

      expect(dispatcher.dispatch({ name: "x", ctrl: true }).pending).toBe(true)
      expect(dispatcher.dispatch({ name: "s", ctrl: true }).command).toBe("composer.stashToggle")

      // Hot-reload after editing keybindings.json on disk
      fs.writeFileSync(
        kbPath,
        JSON.stringify({
          global: {
            "ctrl+f": "global.transcriptSearch"
          }
        }),
        "utf8"
      )
      const reloaded = dispatcher.reloadKeybindings()
      expect(reloaded.loadedFromFile).toBe(true)
      expect(reloaded.warnings).toEqual([])
      expect(dispatcher.dispatch({ name: "f", ctrl: true }).command).toBe("global.transcriptSearch")
    } finally {
      dispatcher.dispose()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("surfaces structured validation warnings for conflicts, chord shadows, unknown commands/contexts, and bad JSON", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-keymap-warn-"))
    const kbPath = resolveKeybindingsFilePath(tmpHome)
    fs.mkdirSync(path.dirname(kbPath), { recursive: true })
    fs.writeFileSync(
      kbPath,
      JSON.stringify({
        bindings: [
          { context: "bogus_ctx", key: "ctrl+a", command: "global.clear" },
          { context: "global", key: "ctrl+a", command: "global.doesNotExist" },
          { context: "global", key: "bogusmod+a", command: "global.clear" },
          { context: "global", key: "ctrl+u", command: "global.clear" },
          { context: "global", key: "ctrl+u", command: "global.toggleThinking" },
          { context: "global", key: "ctrl+x", command: "global.clear" }
        ]
      }),
      "utf8"
    )

    const dispatcher = new KeymapDispatcher({ homeDir: tmpHome })
    try {
      const codes = dispatcher.getWarnings().map((w) => w.code)
      expect(codes).toContain("unknown_context")
      expect(codes).toContain("unknown_command")
      expect(codes).toContain("invalid_key")
      expect(codes).toContain("conflict")
      expect(codes).toContain("chord_shadow")

      // Malformed JSON never throws — emits warning and preserves defaults
      fs.writeFileSync(kbPath, "{not valid json", "utf8")
      const badReload = dispatcher.reloadKeybindings()
      expect(badReload.warnings.some((w) => w.code === "malformed_json")).toBe(true)
      expect(dispatcher.dispatch({ name: "o", ctrl: true }).command).toBe("global.toggleThinking")
    } finally {
      dispatcher.dispose()
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})

describe("Pillar 2 — Pure-Functional Vim Editor Mode", () => {
  it("supports h/j/k/l, w/b/e, 0/^/$, gg/G motions with numeric counts", () => {
    const text = "  alpha beta gamma\nsecond line here\nthird line"
    let s = createVimState({ text, cursor: 0, mode: "normal" })

    s = feedVimChars(s, "^")
    expect(s.cursor).toBe(2) // 'a' of alpha

    s = feedVimChars(s, "2w")
    expect(s.text.slice(s.cursor, s.cursor + 5)).toBe("gamma")

    s = feedVimChars(s, "b")
    expect(s.text.slice(s.cursor, s.cursor + 4)).toBe("beta")

    s = feedVimChars(s, "e")
    expect(s.text[s.cursor]).toBe("a") // end of 'beta'

    s = feedVimChars(s, "0")
    expect(s.cursor).toBe(0)

    s = feedVimChars(s, "$")
    expect(s.text[s.cursor]).toBe("a") // end of 'gamma'

    s = feedVimChars(s, "j")
    expect(s.text.slice(s.cursor)).toContain("e") // on line 2

    s = feedVimChars(s, "G")
    expect(s.text.slice(s.cursor)).toBe("third line")

    s = feedVimChars(s, "gg")
    expect(s.cursor).toBe(2)

    s = feedVimChars(s, "3l")
    expect(s.cursor).toBe(5)

    s = feedVimChars(s, "2h")
    expect(s.cursor).toBe(3)
  })

  it("supports operators (dw, d$, diw, dd, 2dd, cw, ciw, cc, yy, yw, x, p), visual delete, undo, and dot-repeat", () => {
    // 1. dw & dot-repeat & undo
    let s = createVimState({ text: "one two three four", cursor: 0, mode: "normal" })
    s = feedVimChars(s, "dw")
    expect(s.text).toBe("two three four")
    s = feedVimChars(s, ".")
    expect(s.text).toBe("three four")
    s = feedVimChars(s, "u")
    expect(s.text).toBe("two three four")
    s = feedVimChars(s, "u")
    expect(s.text).toBe("one two three four")

    // 2. 2dd, yy, p (linewise yank/delete/paste)
    let lines = createVimState({ text: "L1\nL2\nL3\nL4", cursor: 0, mode: "normal" })
    lines = feedVimChars(lines, "2dd")
    expect(lines.text).toBe("L3\nL4")
    lines = feedVimChars(lines, "p")
    expect(lines.text).toBe("L3\nL1\nL2\nL4")

    lines = feedVimChars(lines, "ggyyGp")
    expect(lines.text).toBe("L3\nL1\nL2\nL4\nL3")

    // 3. cw + typed text + Esc + dot-repeat
    let ch = createVimState({ text: "foo bar baz", cursor: 0, mode: "normal" })
    ch = feedVim(ch, ["c", "w", "q", "u", "x", "<Esc>"])
    expect(ch.mode).toBe("normal")
    expect(ch.text).toBe("qux bar baz")
    ch = feedVimChars(ch, "w.")
    expect(ch.text).toBe("qux qux baz")

    // 4. ciw & diw from middle of word
    let iw = createVimState({ text: "hello world test", cursor: 8, mode: "normal" }) // inside 'world'
    iw = feedVim(iw, ["c", "i", "w", "p", "s", "i", "<Esc>"])
    expect(iw.text).toBe("hello psi test")
    iw = feedVimChars(iw, "wdiw")
    expect(iw.text).toBe("hello psi ")

    // 5. d$, x, and visual mode delete
    let vis = createVimState({ text: "abcdefg", cursor: 1, mode: "normal" })
    vis = feedVimChars(vis, "vll")
    expect(vis.mode).toBe("visual")
    expect(formatVimModeBadge(vis.mode)).toBe("VISUAL")
    expect(getVimVisualRange(vis)).toEqual({ start: 1, end: 4 })
    vis = feedVimChars(vis, "d")
    expect(vis.mode).toBe("normal")
    expect(vis.text).toBe("aefg")
    vis = feedVimChars(vis, "x")
    expect(vis.text).toBe("afg")
    vis = feedVimChars(vis, "d$")
    expect(vis.text).toBe("a")

    // 6. Mode switches: i, a, I, A, o, O
    let m = createVimState({ text: "hi", cursor: 0, mode: "normal" })
    m = feedVim(m, ["A", "!", "<Esc>", "o", "2", "<Esc>", "O", "1", "<Esc>"])
    expect(m.text).toBe("hi!\n1\n2")
  })

  it("persists editorMode and screenMode preferences and dispatches /vim and /config commands", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-vim-prefs-"))
    try {
      saveStoredPreferences(
        { editorMode: "vim", screenMode: "inline", theme: "auto" },
        tmpHome
      )
      const loaded = readStoredPreferences(tmpHome)
      expect(loaded?.editorMode).toBe("vim")
      expect(loaded?.screenMode).toBe("inline")
      expect(loaded?.theme).toBe("auto")

      const mockEndpoint: ChatEndpoint = {
        provider: "openai",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        model: "test-model"
      }
      const session = new ChatSession(mockEndpoint, undefined, [], "local")
      expect(session.handleInput("/vim")).toEqual({ kind: "vim", action: "toggle" })
      expect(session.handleInput("/vim on")).toEqual({ kind: "vim", action: "on" })
      expect(session.handleInput("/vim off")).toEqual({ kind: "vim", action: "off" })
      expect(session.handleInput("/vim status")).toEqual({ kind: "vim", action: "status" })
      expect(session.handleInput("/config")).toEqual({ kind: "config", action: "open" })
      expect(session.handleInput("/settings")).toEqual({ kind: "config", action: "open" })
      expect(session.handleInput("/config editorMode vim")).toEqual({
        kind: "config",
        action: "set",
        key: "editorMode",
        value: "vim"
      })
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})

describe("Pillar 3 — Async @file Indexing & Composer Ergonomics", () => {
  it("indexes files asynchronously via git ls-files and fs.promises fallback without blocking UI thread", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-async-idx-"))
    try {
      fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true })
      fs.mkdirSync(path.join(tmpDir, "node_modules/pkg"), { recursive: true })
      fs.writeFileSync(path.join(tmpDir, "src/index.ts"), "export const x = 1\n")
      fs.writeFileSync(path.join(tmpDir, "src/vim.ts"), "export const y = 2\n")
      fs.writeFileSync(path.join(tmpDir, "node_modules/pkg/ignored.js"), "ignored")

      // 1. Plain non-git directory uses fs.promises fallback asynchronously
      const fsIndex = new WorkspaceFileIndex(tmpDir, { useGit: false })
      expect(fsIndex.isWarm()).toBe(false)
      let notified = false
      const coldResult = fsIndex.querySync("vim", {
        onUpdated: () => {
          notified = true
        }
      })
      // Cold query returns immediately without blocking
      expect(coldResult).toEqual([])
      expect(fsIndex.isRefreshing()).toBe(true)

      const files = await fsIndex.warmAsync()
      expect(notified).toBe(true)
      expect(fsIndex.isWarm()).toBe(true)
      expect(files).toContain("src/vim.ts")
      expect(files).toContain("src/index.ts")
      expect(files.some((f) => f.includes("node_modules"))).toBe(false)

      const items = computeAutocompleteItems("inspect @vim", {
        workspaceFiles: fsIndex.querySync()
      })
      expect(items[0]?.label).toBe("@src/vim.ts")

      // 2. Git repo uses async `git ls-files`
      execFileSync("git", ["init", "-q"], { cwd: tmpDir })
      execFileSync("git", ["add", "src/index.ts", "src/vim.ts"], { cwd: tmpDir })
      const gitIndex = new WorkspaceFileIndex(tmpDir, { useGit: true })
      const gitFiles = await gitIndex.warmAsync()
      expect(gitFiles).toContain("src/index.ts")
      expect(gitFiles).toContain("src/vim.ts")
      expect(gitIndex.querySync("index")).toEqual(["src/index.ts"])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("collapses large pastes (>800 chars or >2 lines) into tokens and expands them cleanly on submit", () => {
    const registry = new PasteRegistry()

    const small = registry.registerPaste("short line 1\nshort line 2")
    expect(small.collapsed).toBe(false)
    expect(small.textToInsert).toBe("short line 1\nshort line 2")

    const multiLine = "line 1\nline 2\nline 3\nline 4"
    const p1 = registry.registerPaste(multiLine)
    expect(p1.collapsed).toBe(true)
    expect(p1.textToInsert).toBe("[Pasted text #1 (4 lines)]")
    expect(registry.inspect(1)?.content).toBe(multiLine)

    const longSingle = "a".repeat(850)
    const p2 = registry.registerPaste(longSingle)
    expect(p2.collapsed).toBe(true)
    expect(p2.textToInsert).toBe("[Pasted text #2 (1 line)]")

    const composerText = `Please analyze ${p1.textToInsert} and ${p2.textToInsert}`
    expect(registry.hasTokens(composerText)).toBe(true)
    const expanded = registry.expandText(composerText)
    expect(expanded).toBe(`Please analyze ${multiLine} and ${longSingle}`)
  })

  it("attaches clipboard images as [Image #N] tokens and serializes multimodal OpenAI & Anthropic blocks", async () => {
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02])
    const imageReg = new ImageAttachmentRegistry({
      reader: async () => ({ mediaType: "image/png", data: fakePng, source: "mock" })
    })

    const res = await imageReg.pasteFromClipboard()
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.attachment.token).toBe("[Image #1]")
    expect(res.attachment.dataBase64).toBe(Buffer.from(fakePng).toString("base64"))

    const extracted = imageReg.extractReferencedAttachments("Explain this screenshot [Image #1]")
    expect(extracted).toHaveLength(1)
    expect(extracted[0]?.mediaType).toBe("image/png")

    const msgs: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "Explain this screenshot [Image #1]", images: [...extracted] }
    ]
    const openaiWire = serializeOpenAiMessages(msgs, false) as Array<{
      role: string
      content: Array<{ type: string; image_url?: { url: string } }>
    }>
    expect(Array.isArray(openaiWire[0]?.content)).toBe(true)
    expect(openaiWire[0]?.content[1]?.type).toBe("image_url")
    expect(openaiWire[0]?.content[1]?.image_url?.url).toContain("data:image/png;base64,")

    const anthropicWire = serializeAnthropicMessages(msgs) as Array<{
      role: string
      content: Array<{ type: string; source?: { type: string; media_type: string; data: string } }>
    }>
    expect(anthropicWire[0]?.content[0]?.type).toBe("image")
    expect(anthropicWire[0]?.content[0]?.source?.media_type).toBe("image/png")
    expect(anthropicWire[0]?.content[0]?.source?.data).toBe(extracted[0]?.dataBase64)
  })

  it("supports $EDITOR handoff, Ctrl+S PromptStash, ComposerUndoStack, and Ctrl+R ReverseHistorySearch", () => {
    // 1. $EDITOR handoff with mocked runner
    let seenEditor = ""
    let seenPath = ""
    const editorRes = openInExternalEditor("initial draft", {
      env: { EDITOR: "nvim -u NONE" },
      runner: (editor, filePath) => {
        seenEditor = editor
        seenPath = filePath
        expect(fs.readFileSync(filePath, "utf8")).toBe("initial draft")
        fs.writeFileSync(filePath, "edited in external editor\n", "utf8")
        return { exitCode: 0 }
      }
    })
    expect(editorRes.ok).toBe(true)
    expect(editorRes.changed).toBe(true)
    expect(seenEditor).toBe("nvim -u NONE")
    expect(editorRes.text).toBe("edited in external editor")
    expect(fs.existsSync(seenPath)).toBe(false)

    // 2. PromptStash (Ctrl+S)
    const stash = new PromptStash()
    expect(stash.toggle("")).toEqual({ action: "empty", text: "" })
    const s1 = stash.toggle("work in progress")
    expect(s1).toEqual({ action: "stashed", text: "", stashed: "work in progress" })
    expect(stash.hasStash()).toBe(true)
    const s2 = stash.toggle("urgent fix")
    expect(s2).toEqual({ action: "swapped", text: "work in progress", stashed: "urgent fix" })
    const s3 = stash.toggle("")
    expect(s3).toEqual({ action: "restored", text: "urgent fix" })
    expect(stash.hasStash()).toBe(false)

    // 3. ComposerUndoStack
    const undo = new ComposerUndoStack()
    undo.record("h", 1)
    undo.record("he", 2)
    undo.record("he", 2) // duplicate coalesced
    const u1 = undo.undo("hel", 3)
    expect(u1).toEqual({ text: "he", cursor: 2 })
    const u2 = undo.undo("he", 2)
    expect(u2).toEqual({ text: "h", cursor: 1 })
    const r1 = undo.redo("h", 1)
    expect(r1).toEqual({ text: "he", cursor: 2 })

    // 4. ReverseHistorySearch (Ctrl+R)
    const search = new ReverseHistorySearch()
    search.start(
      ["git status", "fix vitest timeout", "run pnpm check", "fix vim dot repeat"],
      "partial draft"
    )
    expect(search.isActive()).toBe(true)
    search.appendChar("f")
    search.appendChar("i")
    search.appendChar("x")
    expect(search.getState().matches).toEqual(["fix vim dot repeat", "fix vitest timeout"])
    expect(search.getState().currentMatch).toBe("fix vim dot repeat")
    search.nextMatch()
    expect(search.getState().currentMatch).toBe("fix vitest timeout")
    expect(search.formatPromptBar()).toContain("[2/2]")
    expect(search.accept()).toBe("fix vitest timeout")
    expect(search.isActive()).toBe(false)

    // Cancel restores original draft
    search.start(["old cmd"], "my unsent draft")
    search.setQuery("old")
    expect(search.cancel()).toBe("my unsent draft")
  })
})

describe("Pillar 4 — Interactive Overlays, Transcript Search, Auto-Theme & Footer Polish", () => {
  it("drives /model, /theme, /config, and /mcp interactive picker controllers cleanly", () => {
    // 1. /model picker
    const models: ReadonlyArray<AvailableModelOption> = [
      {
        id: "google/gemini-4-neon",
        label: "Gemini 4 Neon",
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        status: "cloud"
      },
      {
        id: "local/pq4a",
        label: "PQ4A Local",
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        status: "local-installed"
      }
    ]
    let modelPicker = createModelPickerState({
      models,
      activeModel: { id: "google/gemini-4-neon", baseUrl: "https://openagents.com/api/v1" }
    })
    expect(modelPicker.items).toHaveLength(isCloudFeatureEnabled() ? 2 : 1)
    if (isCloudFeatureEnabled()) {
      expect(modelPicker.items[0]?.active).toBe(true)
    }
    modelPicker = reduceInteractivePickerKey(modelPicker, { name: "p", sequence: "p" }).state
    modelPicker = reduceInteractivePickerKey(modelPicker, { name: "q", sequence: "q" }).state
    const filteredModels = filterInteractivePickerItems(modelPicker.items, modelPicker.searchQuery)
    expect(filteredModels).toHaveLength(1)
    const modelSel = reduceInteractivePickerKey(modelPicker, { name: "return" })
    expect(modelSel.action.type).toBe("select")
    if (modelSel.action.type === "select") {
      expect(modelSel.action.item.payload.id).toBe("local/pq4a")
    }

    // 2. /theme picker + live focus preview
    let themePicker = createThemePickerState({ activeTheme: "dark", osScheme: "light" })
    expect(themePicker.items.map((i) => i.id)).toEqual(["dark", "light", "none", "auto"])
    const themeMove = reduceInteractivePickerKey(themePicker, { name: "down" })
    expect(themeMove.action.type).toBe("focus-changed")
    if (themeMove.action.type === "focus-changed") {
      expect(themeMove.action.item.payload.name).toBe("light")
    }
    const themeSel = reduceInteractivePickerKey(themeMove.state, { name: "return" })
    expect(themeSel.action.type).toBe("select")

    // 3. /config picker (Space/Enter toggle)
    const configPicker = createConfigPickerState({
      editorMode: "normal",
      theme: "dark",
      screenMode: "alternate-screen",
      executionMode: "auto",
      permissionMode: "auto",
      reasoningEffort: "auto",
      decoderHarness: "auto",
      showThinking: true
    })
    expect(configPicker.items.some((i) => i.id === "editorMode")).toBe(true)
    expect(configPicker.items.some((i) => i.id === "screenMode")).toBe(true)
    const cfgToggle = reduceInteractivePickerKey(configPicker, { name: "space" })
    expect(cfgToggle.action.type).toBe("select")
    if (cfgToggle.action.type === "select") {
      expect(cfgToggle.action.item.payload.key).toBe("editorMode")
      expect(cfgToggle.action.item.payload.nextValue).toBe("vim")
    }

    // 4. /mcp picker (connect/disconnect/refresh shortcuts)
    const mcpServers: ReadonlyArray<McpServerState> = [
      {
        spec: {
          key: "github",
          name: "github",
          transport: "stdio",
          command: "npx",
          args: ["-y", "mcp-github"],
          valuesToEnter: [],
          dropped: [],
          disabled: false,
          sources: []
        },
        status: "disconnected",
        tools: []
      },
      {
        spec: {
          key: "linear",
          name: "linear",
          transport: "http",
          url: "https://mcp.linear.app",
          valuesToEnter: [],
          dropped: [],
          disabled: false,
          sources: []
        },
        status: "connected",
        tools: [{ name: "list_issues" }]
      }
    ]
    const mcpPicker = createMcpPickerState(mcpServers)
    expect(mcpPicker.items).toHaveLength(2)
    expect(reduceInteractivePickerKey(mcpPicker, { name: "k", ctrl: true }).action).toMatchObject({
      type: "custom",
      verb: "connect"
    })
    expect(reduceInteractivePickerKey(mcpPicker, { name: "d", ctrl: true }).action).toMatchObject({
      type: "custom",
      verb: "disconnect"
    })
    expect(reduceInteractivePickerKey(mcpPicker, { name: "r", ctrl: true }).action).toMatchObject({
      type: "custom",
      verb: "refresh"
    })
  })

  it("navigates transcript matches with highlighting and computes OS auto-theme + footer cache/USD metrics", () => {
    const history: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "Check the keymap dispatcher" },
      { role: "assistant", content: "The KeymapDispatcher handles chords.\nKeymap layers work." }
    ]
    const search = new TranscriptSearchController()
    search.open(history, "keymap")
    expect(search.getState().matches).toHaveLength(3)
    expect(search.formatMatchCounter()).toBe("1/3 matches")

    search.handleKey({ name: "return" })
    expect(search.formatMatchCounter()).toBe("2/3 matches")
    search.handleKey({ name: "return", shift: true })
    expect(search.formatMatchCounter()).toBe("1/3 matches")
    search.handleKey({ name: "escape" })
    expect(search.isActive()).toBe(false)

    const segs = highlightTranscriptMatch("Check the keymap dispatcher", "keymap")
    expect(segs).toEqual([
      { text: "Check the ", matched: false },
      { text: "keymap", matched: true },
      { text: " dispatcher", matched: false }
    ])

    // OS dark/light auto-theme detection
    expect(detectOsColorScheme({ env: { COLORFGBG: "0;15" }, platform: "linux" })).toBe("light")
    expect(detectOsColorScheme({ env: { COLORFGBG: "15;0" }, platform: "linux" })).toBe("dark")
    expect(
      detectOsColorScheme({ env: {}, platform: "darwin", probeMacOsDark: () => false })
    ).toBe("light")
    expect(
      detectOsColorScheme({ env: {}, platform: "darwin", probeMacOsDark: () => true })
    ).toBe("dark")
    expect(
      resolveThemePreset("auto", {}, { platform: "darwin", probeMacOsDark: () => false }).tokens
    ).toBe(LIGHT_PSIONIC_THEME)
    expect(
      resolveThemePreset("auto", {}, { platform: "darwin", probeMacOsDark: () => true }).tokens
    ).toBe(DARKLIT_PSIONIC_THEME)

    // Footer cache-hit-rate + estimated USD spend (USD only)
    expect(computeCacheHitRate(10_000, 8_000)).toBeCloseTo(0.8)
    const cloudUsd = estimateSessionUsdSpend({
      model: "google/gemini-4-neon",
      provider: "openagents",
      inputTokens: 100_000,
      cachedInputTokens: 80_000,
      outputTokens: 5_000
    })
    const badge = formatFooterUsageMetrics({
      model: "google/gemini-4-neon",
      provider: "openagents",
      inputTokens: 100_000,
      cachedInputTokens: 80_000,
      outputTokens: 5_000
    })
    if (isCloudFeatureEnabled()) {
      expect(cloudUsd).toBeDefined()
      expect(cloudUsd!).toBeGreaterThan(0)
      expect(badge).toMatch(/^cache 80% · ~\$0\.\d{2}$/)
    } else {
      expect(cloudUsd).toBeUndefined()
      expect(badge).toBe("cache 80%")
    }

    // Local models show cache hit rate without fake cloud USD spend
    const localBadge = formatFooterUsageMetrics({
      model: "local/pq4a",
      provider: "psionic-pq4a",
      inputTokens: 10_000,
      cachedInputTokens: 7_500,
      outputTokens: 500
    })
    expect(localBadge).toBe("cache 75%")

    const footerLine = formatFooterLeft({
      endpoint: {
        provider: "openagents",
        protocol: "openai",
        baseUrl: "https://openagents.com/api/v1",
        model: "google/gemini-4-neon"
      },
      mode: "auto",
      vimBadge: "NORMAL",
      usageBadge: badge
    })
    expect(footerLine).toContain("NORMAL")
    expect(footerLine).toContain("cache 80%")
  })

  it("maintains strict 1:1 BUILTIN_COMMANDS parity including /config and /vim", () => {
    const builtinNames = BUILTIN_COMMANDS.map((c) => c.name).sort()
    const handlerNames = Object.keys(BUILTIN_COMMAND_HANDLERS).sort()
    const autocompleteNames = BUILTIN_SLASH_COMMANDS.map((c) => c.name).sort()

    expect(builtinNames).toContain("config")
    expect(builtinNames).toContain("vim")
    expect(handlerNames).toEqual(builtinNames)
    expect(autocompleteNames).toEqual(builtinNames)

    const registry = new CommandRegistry()
    expect(registry.resolve("config")?.descriptor.name).toBe("config")
    expect(registry.resolve("settings")?.descriptor.name).toBe("config")
    expect(registry.resolve("vim")?.descriptor.name).toBe("vim")
  })
})
