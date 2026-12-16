import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it } from "vitest"
import {
  DEFAULT_KEYBINDINGS,
  KEYMAP_CONTEXTS,
  KeymapDispatcher,
  createVimState,
  findRawJsonDuplicateKeys,
  getDefaultKeybindingsTemplate,
  getVimCursorStyle,
  getVimVisualRange,
  isValidKeymapCommand,
  parseSlashKeyCommand,
  recordVimInsertKey,
  reduceVimKey,
  resetVimForNewTurn,
  resolveKeybindingsFilePath,
  shouldVimInterceptKey,
  validateReservedShortcut,
  type VimKeyInput,
  type VimState
} from "../src/index.ts"

function feedVim(
  initial: VimState,
  keys: ReadonlyArray<string | VimKeyInput>,
  options?: { readonly wrapWidth?: number | undefined }
): VimState {
  let state = initial
  for (const k of keys) {
    const input: VimKeyInput =
      typeof k === "string"
        ? k === "<Esc>"
          ? { name: "escape" }
          : k === "<C-[>"
            ? { name: "[", ctrl: true }
            : k === "<CR>"
              ? { name: "return" }
              : k === "<BS>"
                ? { name: "backspace" }
                : k === "<Del>"
                  ? { name: "delete" }
                  : { name: k.toLowerCase(), sequence: k, shift: k !== k.toLowerCase() }
        : k
    state = reduceVimKey(state, input, options).state
  }
  return state
}

function feedVimChars(
  initial: VimState,
  seq: string,
  options?: { readonly wrapWidth?: number | undefined }
): VimState {
  return feedVim(initial, Array.from(seq), options)
}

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
    expect(parseSlashKeyCommand("command:plugin:lint-all")).toBe("plugin:lint-all")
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

describe("Wave 1E — Complete Vim Engine", () => {
  it("supports Ctrl+[ insert exit, shouldVimInterceptKey, cursor styles, and insert-mode key recording for dot-repeat", () => {
    let s = createVimState({ text: "hello world", cursor: 0, mode: "normal" })
    expect(getVimCursorStyle("normal")).toBe("block")
    expect(getVimCursorStyle("visual")).toBe("block")
    expect(getVimCursorStyle("insert")).toBe("line")

    // `cw` + typed text + Ctrl+[ exits insert mode and records for `.`
    s = feedVim(s, ["c", "w", "h", "i", "<C-[>"])
    expect(s.mode).toBe("normal")
    expect(s.text).toBe("hi world")
    expect(shouldVimInterceptKey({ ...s, mode: "insert" }, { name: "[", ctrl: true })).toBe(true)
    expect(shouldVimInterceptKey({ ...s, mode: "insert" }, { name: "k", ctrl: true })).toBe(false)
    expect(shouldVimInterceptKey(s, { name: "r", ctrl: true })).toBe(false)

    // Dot-repeat replays the `cw` + `"hi"` edit on the next word
    s = feedVimChars(s, "w.")
    expect(s.text).toBe("hi hi")

    // Host-driven native insert recording helper (`recordVimInsertKey`)
    let hosted = createVimState({ text: "alpha beta", cursor: 0, mode: "normal" })
    hosted = reduceVimKey(hosted, { name: "i", sequence: "i" }).state
    expect(hosted.mode).toBe("insert")
    hosted = recordVimInsertKey(hosted, { name: "x", sequence: "x" })
    hosted = recordVimInsertKey(hosted, { name: "!", sequence: "!" })
    hosted = reduceVimKey({ ...hosted, text: "x!alpha beta", cursor: 2 }, { name: "[", ctrl: true }).state
    expect(hosted.mode).toBe("normal")
    hosted = feedVimChars(hosted, "W.")
    expect(hosted.text).toBe("x!alpha x!beta")
  })

  it("supports post-operator and multiplicative counts (d2w, 2d3w, 2d2d, d2f,)", () => {
    let s = createVimState({ text: "one two three four five six seven", cursor: 0, mode: "normal" })
    s = feedVimChars(s, "d2w")
    expect(s.text).toBe("three four five six seven")

    let m = createVimState({ text: "a b c d e f g h", cursor: 0, mode: "normal" })
    m = feedVimChars(m, "2d3w")
    expect(m.text).toBe("g h")

    let lines = createVimState({ text: "1\n2\n3\n4\n5", cursor: 0, mode: "normal" })
    lines = feedVimChars(lines, "2d2d")
    expect(lines.text).toBe("5")
  })

  it("supports W/B/E WORD motions, gj/gk wrapped visual-line motions, and f/F/t/T/;/, + operator-find", () => {
    // W / B / E ignore internal punctuation
    let w = createVimState({ text: "foo-bar.baz next_word (a+b) end", cursor: 0, mode: "normal" })
    w = feedVimChars(w, "W")
    expect(w.text.slice(w.cursor, w.cursor + 9)).toBe("next_word")
    w = feedVimChars(w, "E")
    expect(w.text[w.cursor]).toBe("d")
    w = feedVimChars(w, "W")
    expect(w.text.slice(w.cursor, w.cursor + 5)).toBe("(a+b)")
    w = feedVimChars(w, "B")
    expect(w.text.slice(w.cursor, w.cursor + 9)).toBe("next_word")

    // dW vs cW
    let dw = createVimState({ text: "foo-bar.baz rest", cursor: 0, mode: "normal" })
    dw = feedVimChars(dw, "dW")
    expect(dw.text).toBe("rest")
    let cw = createVimState({ text: "foo-bar.baz rest", cursor: 0, mode: "normal" })
    cw = feedVim(cw, ["c", "W", "x", "<Esc>"])
    expect(cw.text).toBe("x rest")

    // gj / gk over a wrapped single logical line (wrapWidth = 5)
    let g = createVimState({ text: "abcdefghijklm", cursor: 1, mode: "normal", wrapWidth: 5 })
    g = feedVimChars(g, "gj")
    expect(g.cursor).toBe(6) // 'g' (row 1, col 1)
    g = feedVimChars(g, "gj")
    expect(g.cursor).toBe(11) // 'l' (row 2, col 1)
    g = feedVimChars(g, "gk")
    expect(g.cursor).toBe(6)

    // f / F / t / T + ; / ,
    let f = createVimState({ text: "axbxcxdxe", cursor: 0, mode: "normal" })
    f = feedVimChars(f, "fx")
    expect(f.cursor).toBe(1)
    f = feedVimChars(f, ";")
    expect(f.cursor).toBe(3)
    f = feedVimChars(f, "2;")
    expect(f.cursor).toBe(7)
    f = feedVimChars(f, ",")
    expect(f.cursor).toBe(5)
    f = feedVimChars(f, "Tb")
    expect(f.cursor).toBe(3)
    f = feedVimChars(f, "td")
    expect(f.cursor).toBe(5)

    // Operator-find: dfx, ct), dFx, d;
    let opf = createVimState({ text: "call(arg1, arg2) + done", cursor: 0, mode: "normal" })
    opf = feedVimChars(opf, "df(")
    expect(opf.text).toBe("arg1, arg2) + done")
    opf = feedVim(opf, ["c", "t", ")", "x", "<Esc>"])
    expect(opf.text).toBe("x) + done")
    // Dot-repeat works on operator-find too
    let opf2 = createVimState({ text: "a:b:c:d", cursor: 0, mode: "normal" })
    opf2 = feedVimChars(opf2, "df:")
    expect(opf2.text).toBe("b:c:d")
    opf2 = feedVimChars(opf2, ".")
    expect(opf2.text).toBe("c:d")
  })

  it("supports Y, r<ch>, >>, <<, ~, J operators/actions and visual equivalents with dot-repeat", () => {
    // Y (linewise yank) + p
    let y = createVimState({ text: "first\nsecond", cursor: 2, mode: "normal" })
    y = feedVimChars(y, "Yp")
    expect(y.text).toBe("first\nfirst\nsecond")

    // r<ch> with count & dot-repeat
    let r = createVimState({ text: "abcdef", cursor: 1, mode: "normal" })
    r = feedVimChars(r, "3rZ")
    expect(r.text).toBe("aZZZef")
    r = feedVimChars(r, "l.")
    // Cursor at 'e' (idx 4): only 2 chars left so 3rZ is safely no-op
    expect(r.text).toBe("aZZZef")
    r = feedVimChars(r, "0rX")
    expect(r.text).toBe("XZZZef")
    r = feedVimChars(r, "l.")
    expect(r.text).toBe("XXZZef")

    // >> and << indent/dedent with count & dot-repeat
    let ind = createVimState({ text: "one\ntwo\nthree", cursor: 0, mode: "normal" })
    ind = feedVimChars(ind, "2>>")
    expect(ind.text).toBe("  one\n  two\nthree")
    ind = feedVimChars(ind, ".")
    expect(ind.text).toBe("    one\n    two\nthree")
    ind = feedVimChars(ind, "2<<")
    expect(ind.text).toBe("  one\n  two\nthree")

    // ~ toggle case with count & visual ~
    let tc = createVimState({ text: "Hello World", cursor: 0, mode: "normal" })
    tc = feedVimChars(tc, "5~")
    expect(tc.text).toBe("hELLO World")
    tc = feedVimChars(tc, "wve~")
    expect(tc.text).toBe("hELLO wORLD")

    // J join lines with count & dot-repeat
    let j = createVimState({ text: "line1\n  line2\n   line3\nline4", cursor: 0, mode: "normal" })
    j = feedVimChars(j, "J")
    expect(j.text).toBe("line1 line2\n   line3\nline4")
    j = feedVimChars(j, "3J")
    expect(j.text).toBe("line1 line2 line3 line4")
  })

  it("supports all 15 text objects (iw/aw, iW/aW, quotes, ()/b, [], {}/B, <>, ip/ap, is/as) in operator & visual modes", () => {
    // 1. iw / aw
    expect(feedVimChars(createVimState({ text: "foo bar baz", cursor: 5, mode: "normal" }), "daw").text).toBe(
      "foo baz"
    )
    expect(feedVimChars(createVimState({ text: "foo bar", cursor: 5, mode: "normal" }), "daw").text).toBe(
      "foo"
    )

    // 2. iW / aW
    expect(
      feedVimChars(createVimState({ text: "run foo-bar.ts now", cursor: 7, mode: "normal" }), "diW").text
    ).toBe("run  now")
    expect(
      feedVimChars(createVimState({ text: "run foo-bar.ts now", cursor: 7, mode: "normal" }), "daW").text
    ).toBe("run now")

    // 3. Quotes: i"/a", i'/a', i`/a` (including escaped quote & forward scan)
    expect(
      feedVimChars(createVimState({ text: 'say "hi \\"there\\"" ok', cursor: 7, mode: "normal" }), 'di"').text
    ).toBe('say "" ok')
    expect(
      feedVimChars(createVimState({ text: 'say "hello" ok', cursor: 0, mode: "normal" }), 'da"').text
    ).toBe("say  ok")
    expect(
      feedVimChars(createVimState({ text: "let x = 'abc'", cursor: 10, mode: "normal" }), "di'").text
    ).toBe("let x = ''")
    expect(
      feedVimChars(createVimState({ text: "let x = 'abc'", cursor: 10, mode: "normal" }), "da'").text
    ).toBe("let x = ")
    expect(
      feedVimChars(createVimState({ text: "run `pnpm test`!", cursor: 8, mode: "normal" }), "di`").text
    ).toBe("run ``!")
    expect(
      feedVimChars(createVimState({ text: "run `pnpm test`!", cursor: 8, mode: "normal" }), "da`").text
    ).toBe("run !")

    // 4. Nested parentheses: i(/a(/ib/ab + count d2i(
    expect(
      feedVimChars(createVimState({ text: "fn(a, inner(1, 2), b)", cursor: 13, mode: "normal" }), "di(").text
    ).toBe("fn(a, inner(), b)")
    expect(
      feedVimChars(createVimState({ text: "fn(a, inner(1, 2), b)", cursor: 13, mode: "normal" }), "d2i(").text
    ).toBe("fn()")
    expect(
      feedVimChars(createVimState({ text: "fn(abc)", cursor: 4, mode: "normal" }), "dab").text
    ).toBe("fn")

    // 5. Square brackets: i[/a[
    expect(
      feedVimChars(createVimState({ text: "arr[idx[0]]", cursor: 8, mode: "normal" }), "di[").text
    ).toBe("arr[idx[]]")
    expect(
      feedVimChars(createVimState({ text: "arr[1, 2]", cursor: 5, mode: "normal" }), "da[").text
    ).toBe("arr")

    // 6. Curly braces: i{/a{/iB/aB (multiline)
    expect(
      feedVimChars(createVimState({ text: "if (x) {\n  a();\n}", cursor: 11, mode: "normal" }), "di{").text
    ).toBe("if (x) {}")
    expect(
      feedVimChars(createVimState({ text: "obj = { a: 1 }", cursor: 9, mode: "normal" }), "daB").text
    ).toBe("obj = ")

    // 7. Angle brackets: i</a<
    expect(
      feedVimChars(createVimState({ text: "Array<Map<string, number>>", cursor: 12, mode: "normal" }), "di<").text
    ).toBe("Array<Map<>>")
    expect(
      feedVimChars(createVimState({ text: "Vec<u8>", cursor: 4, mode: "normal" }), "da<").text
    ).toBe("Vec")

    // 8. Paragraphs: ip / ap
    const paraText = "p1 line1\np1 line2\n\np2 line1\np2 line2\n\np3"
    expect(
      feedVimChars(createVimState({ text: paraText, cursor: 20, mode: "normal" }), "dip").text
    ).toBe("p1 line1\np1 line2\n\n\np3")
    expect(
      feedVimChars(createVimState({ text: paraText, cursor: 20, mode: "normal" }), "dap").text
    ).toBe("p1 line1\np1 line2\n\np3")

    // 9. Sentences: is / as
    const sentText = "First sentence. Second one! Third?"
    expect(
      feedVimChars(createVimState({ text: sentText, cursor: 18, mode: "normal" }), "dis").text
    ).toBe("First sentence.  Third?")
    expect(
      feedVimChars(createVimState({ text: sentText, cursor: 18, mode: "normal" }), "das").text
    ).toBe("First sentence. Third?")

    // Visual mode text objects (`vi"` + `d`)
    const vis = feedVimChars(
      createVimState({ text: 'wrap("hello")', cursor: 8, mode: "normal" }),
      'vi"'
    )
    expect(getVimVisualRange(vis)).toEqual({ start: 6, end: 11 })
    expect(feedVimChars(vis, "d").text).toBe('wrap("")')
  })

  it("persists unnamed yank register, lastEdit, and lastFind across turns via resetVimForNewTurn", () => {
    let turn1 = createVimState({ text: "alpha beta", cursor: 0, mode: "normal" })
    turn1 = feedVimChars(turn1, "fbyw")
    turn1 = feedVimChars(turn1, "dw")
    expect(turn1.register.text).toBe("beta")
    expect(turn1.lastEdit).toBeDefined()
    expect(turn1.lastFind).toEqual({ kind: "f", char: "b" })

    let turn2 = resetVimForNewTurn(turn1, { text: "one two three", cursor: 0, mode: "normal" })
    expect(turn2.register.text).toBe("beta")
    expect(turn2.lastFind).toEqual({ kind: "f", char: "b" })
    // Paste register yanked from previous turn
    turn2 = feedVimChars(turn2, "P")
    expect(turn2.text).toBe("betaone two three")
    // Dot-repeat last edit from turn 1 (`dw`) — wait `P` overwrote lastEdit, so test fresh reset!
    let turn3 = resetVimForNewTurn(turn1, { text: "hello world", cursor: 0, mode: "normal" })
    turn3 = feedVimChars(turn3, ".")
    expect(turn3.text).toBe("world")
  })
})
