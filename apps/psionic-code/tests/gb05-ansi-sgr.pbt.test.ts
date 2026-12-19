import { describe, expect, it } from "vitest"
import { gen, property, type Gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { TextAttributes, isStyledText } from "@opentui/core"
import {
  LIGHT_PSIONIC_THEME,
  MONO_PSIONIC_THEME,
  PSIONIC_DARK_THEME
} from "../src/tui/theme.ts"
import {
  ansiSpansToStyledText,
  hasAnsiEscape,
  parseAnsiSgrSpans,
  parseAnsiSgrToStyledText,
  stripUnsafeAnsi
} from "../src/tui/renderers/ansiSgr.ts"

const FORBIDDEN_CONTROL_RE = /[\x00-\x1f\x7f\x80-\x9f]/
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/

function relativeLuminance(hex: string): number {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex)
  if (!m?.[1]) throw new Error(`Invalid hex: ${hex}`)
  const num = Number.parseInt(m[1], 16)
  const channels = [(num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
}

function contrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexA)
  const lb = relativeLuminance(hexB)
  const lighter = Math.max(la, lb)
  const darker = Math.min(la, lb)
  return (lighter + 0.05) / (darker + 0.05)
}

function assertNoControlOrEscapeBytes(text: string): void {
  expect(text).not.toContain("\x1b")
  expect(FORBIDDEN_CONTROL_RE.test(text)).toBe(false)
}

describe("GB-05 ansiSgr — real CLI output & SGR fidelity", () => {
  it("parses real vitest pass/fail lines with 16-color fg/bg, bold, dim, and resets", () => {
    const vitestLine =
      "\x1b[30;42m PASS \x1b[0m \x1b[2mtests/gb05.test.ts\x1b[22m \x1b[1;32m(4 tests)\x1b[0m \x1b[31m×\x1b[39m 0 failed"
    const spans = parseAnsiSgrSpans(vitestLine, "#a4a4b2", PSIONIC_DARK_THEME, { env: {} })

    expect(spans.map((s) => s.text).join("")).toBe(" PASS  tests/gb05.test.ts (4 tests) × 0 failed")
    expect(spans[0]).toMatchObject({ text: " PASS ", fg: expect.stringMatching(HEX_COLOR_RE), bg: expect.stringMatching(HEX_COLOR_RE) })
    expect(spans[1]).toEqual({ text: " " })
    expect(spans[2]).toEqual({ text: "tests/gb05.test.ts", dim: true })
    expect(spans[3]).toEqual({ text: " " })
    expect(spans[4]).toMatchObject({ text: "(4 tests)", bold: true, fg: "#4ade80" })
    expect(spans[5]).toEqual({ text: " " })
    expect(spans[6]).toMatchObject({ text: "×", fg: "#f87171" })
    expect(spans[7]).toEqual({ text: " 0 failed" })

    const styled = ansiSpansToStyledText(spans, "#a4a4b2")
    expect(isStyledText(styled)).toBe(true)
    expect(styled.chunks.map((c) => c.text).join("")).toBe(" PASS  tests/gb05.test.ts (4 tests) × 0 failed")
    expect((styled.chunks[2]!.attributes ?? 0) & TextAttributes.DIM).toBe(TextAttributes.DIM)
    expect((styled.chunks[4]!.attributes ?? 0) & TextAttributes.BOLD).toBe(TextAttributes.BOLD)
  })

  it("parses real cargo and git diff ANSI lines including empty ESC[m reset and 256-color", () => {
    const cargoLine = "\x1b[1;38;5;9merror[E0308]\x1b[0m\x1b[1m: mismatched types\x1b[m"
    const cargoSpans = parseAnsiSgrSpans(cargoLine, "#a4a4b2", PSIONIC_DARK_THEME, { env: {} })
    expect(cargoSpans).toHaveLength(2)
    expect(cargoSpans[0]).toMatchObject({ text: "error[E0308]", bold: true, fg: "#fca5a5" })
    expect(cargoSpans[1]).toEqual({ text: ": mismatched types", bold: true })

    const gitLine = "\x1b[36m@@ -1,3 +1,4 @@\x1b[m \x1b[32m+export const ok = true\x1b[m"
    const gitSpans = parseAnsiSgrSpans(gitLine, "#a4a4b2", PSIONIC_DARK_THEME, { env: {} })
    expect(gitSpans.map((s) => s.text).join("")).toBe("@@ -1,3 +1,4 @@ +export const ok = true")
    expect(gitSpans[0]).toMatchObject({ text: "@@ -1,3 +1,4 @@", fg: "#22d3ee" })
    expect(gitSpans[1]).toEqual({ text: " " })
    expect(gitSpans[2]).toMatchObject({ text: "+export const ok = true", fg: "#4ade80" })
  })

  it("supports all SGR text attributes, individual resets, and maps SGR 7 to OpenTUI reverse()", () => {
    const line =
      "\x1b[1;2mBD\x1b[22mN\x1b[3;4;7;9mIUIS\x1b[23mUIS\x1b[24mIS\x1b[27mS\x1b[29mPLAIN"
    const spans = parseAnsiSgrSpans(line, "#a4a4b2", PSIONIC_DARK_THEME, { env: {} })

    expect(spans).toEqual([
      { text: "BD", bold: true, dim: true },
      { text: "N" },
      { text: "IUIS", italic: true, underline: true, inverse: true, strikethrough: true },
      { text: "UIS", underline: true, inverse: true, strikethrough: true },
      { text: "IS", inverse: true, strikethrough: true },
      { text: "S", strikethrough: true },
      { text: "PLAIN" }
    ])

    const styled = ansiSpansToStyledText(spans, "#a4a4b2")
    const iuisAttrs = styled.chunks[2]!.attributes ?? 0
    expect(iuisAttrs & TextAttributes.ITALIC).toBe(TextAttributes.ITALIC)
    expect(iuisAttrs & TextAttributes.UNDERLINE).toBe(TextAttributes.UNDERLINE)
    expect(iuisAttrs & TextAttributes.INVERSE).toBe(TextAttributes.INVERSE)
    expect(iuisAttrs & TextAttributes.STRIKETHROUGH).toBe(TextAttributes.STRIKETHROUGH)
    expect((styled.chunks[4]!.attributes ?? 0) & TextAttributes.INVERSE).toBe(TextAttributes.INVERSE)
    expect((styled.chunks[5]!.attributes ?? 0) & TextAttributes.INVERSE).toBe(0)
  })

  it("maps standard 16 foreground colors with >= 4.5:1 WCAG contrast on both dark and light themes", () => {
    const codes = [30, 31, 32, 33, 34, 35, 36, 37, 90, 91, 92, 93, 94, 95, 96, 97]
    for (const code of codes) {
      const darkSpan = parseAnsiSgrSpans(`\x1b[${code}mX\x1b[0m`, "#a4a4b2", PSIONIC_DARK_THEME, { env: {} })[0]!
      const lightSpan = parseAnsiSgrSpans(`\x1b[${code}mX\x1b[0m`, "#3f3f4a", LIGHT_PSIONIC_THEME, { env: {} })[0]!
      expect(darkSpan.fg).toMatch(HEX_COLOR_RE)
      expect(lightSpan.fg).toMatch(HEX_COLOR_RE)
      expect(contrastRatio(darkSpan.fg!, PSIONIC_DARK_THEME.surface.ground)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(lightSpan.fg!, LIGHT_PSIONIC_THEME.surface.ground)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it("parses 256-color and 24-bit TrueColor in both semicolon and ITU T.416 colon syntaxes", () => {
    const line = [
      "\x1b[38;5;196mA",
      "\x1b[38:5:46mB",
      "\x1b[48;5;232mC",
      "\x1b[48:5:255mD",
      "\x1b[38;2;12;34;56mE",
      "\x1b[38:2::255:128:0mF",
      "\x1b[38:2:1:10:20:30mG",
      "\x1b[38:2:7:8:9mH",
      "\x1b[48;2;300;0;512mI",
      "\x1b[48:2::1:2:3mJ",
      "\x1b[48:2:4:5:6mK\x1b[0m"
    ].join("")

    const spans = parseAnsiSgrSpans(line, "#a4a4b2", PSIONIC_DARK_THEME, { env: {} })
    expect(spans.map((s) => s.text).join("")).toBe("ABCDEFGHIJK")
    expect(spans[0]!.fg).toBe("#ff0000")
    expect(spans[1]!.fg).toBe("#00ff00")
    expect(spans[2]!.bg).toBe("#080808")
    expect(spans[3]!.bg).toBe("#eeeeee")
    expect(spans[4]!.fg).toBe("#0c2238")
    expect(spans[5]!.fg).toBe("#ff8000")
    expect(spans[6]!.fg).toBe("#0a141e")
    expect(spans[7]!.fg).toBe("#070809")
    expect(spans[8]!.bg).toBe("#ff00ff")
    expect(spans[9]!.bg).toBe("#010203")
    expect(spans[10]!.bg).toBe("#040506")
  })

  it("handles truncated/out-of-range extended SGR safely without corrupting text", () => {
    const line = "\x1b[38;2;10;20mA\x1b[38;5;999mB\x1b[48;5mC\x1b[38;5;196;1mD\x1b[0m"
    const spans = parseAnsiSgrSpans(line, "#a4a4b2", PSIONIC_DARK_THEME, { env: {} })
    expect(spans).toEqual([
      { text: "ABC" },
      { text: "D", fg: "#ff0000", bold: true }
    ])
  })

  it("respects mono option, mono theme, NO_COLOR env, and stripBg option", () => {
    const colored = "\x1b[1;32;44mPASS\x1b[0m\tok"

    expect(parseAnsiSgrSpans(colored, "#a4a4b2", PSIONIC_DARK_THEME, { mono: true, env: {} })).toEqual([
      { text: "PASS    ok" }
    ])
    expect(parseAnsiSgrSpans(colored, "#eeeeee", MONO_PSIONIC_THEME, { env: {} })).toEqual([
      { text: "PASS    ok" }
    ])
    expect(parseAnsiSgrSpans(colored, "#a4a4b2", PSIONIC_DARK_THEME, { env: { NO_COLOR: "1" } })).toEqual([
      { text: "PASS    ok" }
    ])
    expect(parseAnsiSgrSpans(colored, "#a4a4b2", PSIONIC_DARK_THEME, { env: { NO_COLOR: "" } })[0]!.fg).toBe("#4ade80")

    // options.mono === false explicitly overrides mono theme and NO_COLOR (including process.env.NO_COLOR)
    const prevNoColor = process.env.NO_COLOR
    try {
      process.env.NO_COLOR = "1"
      const forcedColor = parseAnsiSgrSpans(colored, "#eeeeee", MONO_PSIONIC_THEME, {
        mono: false
      })
      expect(forcedColor[0]).toMatchObject({ text: "PASS", bold: true, fg: "#4ade80", bg: "#1e3a8a" })
    } finally {
      if (prevNoColor === undefined) delete process.env.NO_COLOR
      else process.env.NO_COLOR = prevNoColor
    }

    // stripBg drops backgrounds while keeping fg + text attributes
    const noBg = parseAnsiSgrSpans(colored, "#a4a4b2", PSIONIC_DARK_THEME, {
      stripBg: true,
      tabWidth: 2,
      env: {}
    })
    expect(noBg).toEqual([
      { text: "PASS", bold: true, fg: "#4ade80" },
      { text: "  ok" }
    ])
    const noBgStyled = parseAnsiSgrToStyledText(colored, "#a4a4b2", PSIONIC_DARK_THEME, {
      stripBg: true,
      env: {}
    })
    expect(noBgStyled.chunks[0]!.bg).toBeUndefined()
  })

  it("detects 7-bit ESC and 8-bit C1 escape introducers with hasAnsiEscape", () => {
    expect(hasAnsiEscape("plain text 123 — 日本語")).toBe(false)
    expect(hasAnsiEscape("\x1b[32mgreen\x1b[0m")).toBe(true)
    expect(hasAnsiEscape("before\x9b31mred")).toBe(true)
    expect(hasAnsiEscape("before\x9d0;title\x9c")).toBe(true)
    expect(hasAnsiEscape("before\x90dcs\x9c")).toBe(true)
  })
})

describe("GB-05 ansiSgr — security hardening against terminal escape injection", () => {
  it("strips OSC-52 clipboard writes, OSC-0 titles, OSC-8 links, non-SGR CSI, DCS/APC/PM/SOS, ESC, C0/C1, and truncated tails", () => {
    const cases: ReadonlyArray<{ readonly name: string; readonly input: string; readonly expected: string }> = [
      { name: "OSC-52 BEL clipboard write", input: "a\x1b]52;c;SGVsbG8=\x07b", expected: "ab" },
      { name: "OSC-52 ST clipboard write", input: "a\x1b]52;c;SGVsbG8=\x1b\\b", expected: "ab" },
      { name: "8-bit OSC-52 clipboard write", input: "a\x9d52;c;SGVsbG8=\x9cb", expected: "ab" },
      { name: "OSC-0 title spoof", input: "\x1b]0;spoofed title\x07safe", expected: "safe" },
      { name: "OSC-8 hyperlink spoof", input: "\x1b]8;;https://evil.invalid\x07click\x1b]8;;\x07", expected: "click" },
      { name: "CSI clear screen & cursor move", input: "\x1b[2J\x1b[3J\x1b[H\x1b[10;20Hhello\x1b[?25l", expected: "hello" },
      { name: "Private CSI ending in m (XTMODKEYS)", input: "\x1b[>4;2m\x1b[?4mtext", expected: "text" },
      { name: "8-bit CSI", input: "\x9b31mred\x9b2Jdone", expected: "reddone" },
      { name: "DCS 7-bit & 8-bit", input: "x\x1bP1$r0m\x1b\\y\x90dcs-data\x9cz", expected: "xyz" },
      { name: "APC 7-bit & 8-bit", input: "x\x1b_G=1;payload\x1b\\y\x9fapc-data\x9cz", expected: "xyz" },
      { name: "PM 7-bit & 8-bit", input: "x\x1b^private\x1b\\y\x9epm-data\x9cz", expected: "xyz" },
      { name: "SOS 7-bit & 8-bit", input: "x\x1bXstart-of-str\x1b\\y\x98sos-data\x9cz", expected: "xyz" },
      { name: "2-byte & nF ESC sequences", input: "\x1b7\x1b(B\x1b#8ok\x1b8\x1bc\x1bM", expected: "ok" },
      { name: "Truncated trailing ESC", input: "tail\x1b", expected: "tail" },
      { name: "Truncated trailing CSI", input: "tail\x1b[38;2;255;", expected: "tail" },
      { name: "Truncated trailing OSC", input: "tail\x1b]52;c;SGVsbG8=", expected: "tail" },
      { name: "Truncated trailing OSC ending in ESC", input: "tail\x1b]0;title\x1b", expected: "tail" },
      { name: "Truncated trailing DCS", input: "tail\x1bP+q544e", expected: "tail" },
      { name: "Truncated trailing 8-bit CSI", input: "tail\x9b38;5;", expected: "tail" },
      { name: "Raw C0 and C1 bytes (tab expanded)", input: "\x00\x01\x07\x08\x0b\x0c\r\nA\tB\x7f\x80\x85\x9a", expected: "A    B" }
    ]

    for (const tc of cases) {
      const stripped = stripUnsafeAnsi(tc.input)
      expect(stripped, tc.name).toBe(tc.expected)
      assertNoControlOrEscapeBytes(stripped)

      const spans = parseAnsiSgrSpans(tc.input, "#a4a4b2", PSIONIC_DARK_THEME, { env: {} })
      expect(spans.map((s) => s.text).join(""), tc.name).toBe(tc.expected)
      for (const s of spans) {
        assertNoControlOrEscapeBytes(s.text)
      }

      const styled = parseAnsiSgrToStyledText(tc.input, "#a4a4b2", PSIONIC_DARK_THEME, { env: {} })
      expect(styled.chunks.map((c) => c.text).join(""), tc.name).toBe(tc.expected)
      for (const chunk of styled.chunks) {
        assertNoControlOrEscapeBytes(chunk.text)
      }
    }
  })

  it("does not misinterpret private CSI ending in m as SGR styling", () => {
    const spans = parseAnsiSgrSpans("\x1b[>4;2mplain\x1b[?4m", "#a4a4b2", PSIONIC_DARK_THEME, { env: {} })
    expect(spans).toEqual([{ text: "plain" }])
  })

  it("discards malformed CSI with intermediate bytes followed by parameter bytes (ECMA-48 CSI_IGNORE)", () => {
    expect(stripUnsafeAnsi("\x1b[38;2;-1;300;0mworld")).toBe("world")
    expect(parseAnsiSgrSpans("\x1b[38;2;-1;300;0mworld", "#eee", PSIONIC_DARK_THEME, { env: {} })).toEqual([
      { text: "world" }
    ])

    // Negative / non-numeric TrueColor with `N` (0x4E, valid ECMA-48 final byte):
    // consumes `\x1b[38;2;-1;300;N` cleanly without leaking `-1;300;` or escape bytes.
    const nanInput = "\x1b[38;2;-1;300;NaNmworld"
    expect(stripUnsafeAnsi(nanInput)).toBe("aNmworld")
    const nanSpans = parseAnsiSgrSpans(nanInput, "#eee", PSIONIC_DARK_THEME, { env: {} })
    expect(nanSpans).toEqual([{ text: "aNmworld" }])
    for (const s of nanSpans) assertNoControlOrEscapeBytes(s.text)

    // Leading/alternating intermediate+parameter bytes, embedded DEL, and ESC interruption:
    expect(stripUnsafeAnsi("\x1b[ 1;2;3mworld")).toBe("world")
    expect(stripUnsafeAnsi("\x1b[1-2-3mworld")).toBe("world")
    expect(stripUnsafeAnsi("\x1b[31\x7f;1mworld")).toBe("world")
    expect(stripUnsafeAnsi("\x1b[38;2;-1;300")).toBe("")
    expect(parseAnsiSgrSpans("\x1b[38;2;-1;300\x1b[32mok\x1b[0m", "#eee", PSIONIC_DARK_THEME, { env: {} })).toEqual([
      { text: "ok", fg: "#4ade80" }
    ])
    // Active SGR state before a malformed CSI stays intact while the malformed CSI is discarded.
    expect(
      parseAnsiSgrSpans("\x1b[32mhello\x1b[38;2;-1;300;0mworld\x1b[0m", "#eee", PSIONIC_DARK_THEME, { env: {} })
    ).toEqual([{ text: "helloworld", fg: "#4ade80" }])
  })
})

// ---------------------------------------------------------------------------
// Adversarial Property-Based Tests (@anomaly/tear/pbt/vitest)
// ---------------------------------------------------------------------------

const safeWordGen: Gen<string> = gen.constantFrom(
  "PASS",
  "FAIL",
  "src/index.ts:42",
  "ok",
  "hello world",
  "→✓✗",
  "日本語",
  "",
  "a\tb"
)

const validSgrGen: Gen<string> = gen.oneOf(
  gen.constant("\x1b[0m"),
  gen.constant("\x1b[m"),
  gen.int({ min: 0, max: 107 }).map((n) => `\x1b[${n}m`),
  gen.int({ min: 0, max: 255 }).map((n) => `\x1b[38;5;${n}m`),
  gen.int({ min: 0, max: 255 }).map((n) => `\x1b[48:5:${n}m`),
  gen.tuple(gen.int({ min: 0, max: 300 }), gen.int({ min: 0, max: 300 }), gen.int({ min: 0, max: 300 })).map(
    ([r, g, b]) => `\x1b[38;2;${r};${g};${b}m`
  ),
  gen.tuple(gen.int({ min: 0, max: 255 }), gen.int({ min: 0, max: 255 }), gen.int({ min: 0, max: 255 })).map(
    ([r, g, b]) => `\x1b[48:2::${r}:${g}:${b}m`
  ),
  gen.constant("\x1b[1;3;4;7;9;32;41m"),
  gen.constant("\x1b[22;23;24;27;29;39;49m")
)

const adversarialAtomGen: Gen<string> = gen.oneOf(
  safeWordGen,
  validSgrGen,
  // OSC-52 clipboard & OSC-0 title & OSC-8 hyperlink spoofing
  gen.constantFrom(
    "\x1b]52;c;SGVsbG8gd29ybGQ=\x07",
    "\x1b]52;c;SGVsbG8=\x1b\\",
    "\x9d52;c;SGVsbG8=\x9c",
    "\x1b]0;PWNED TERMINAL\x07",
    "\x1b]2;spoofed\x1b\\",
    "\x1b]8;;https://evil.invalid\x07",
    "\x1b]8;;\x07"
  ),
  // Non-SGR CSI: screen clear, cursor movement, private modes, malformed intermediate+param CSI, 8-bit CSI
  gen.constantFrom(
    "\x1b[2J",
    "\x1b[3J",
    "\x1b[H",
    "\x1b[99;99H",
    "\x1b[?25l",
    "\x1b[?1049h",
    "\x1b[>4;2m",
    "\x1b[0 m",
    "\x1b[38;2;-1;300;0m",
    "\x1b[38;2;-1;300;NaNm",
    "\x1b[ 1;2;3m",
    "\x1b[1-2-3m",
    "\x1b[31\x7f;1m",
    "\x9b2J",
    "\x9b31m"
  ),
  // DCS, APC, PM, SOS (7-bit & 8-bit)
  gen.constantFrom(
    "\x1bP1$r0m\x1b\\",
    "\x90dcs-payload\x9c",
    "\x1b_Ga=T,f=100;AAAA\x1b\\",
    "\x9fapc-payload\x9c",
    "\x1b^pm-secret\x1b\\",
    "\x9epm-payload\x9c",
    "\x1bXsos-data\x1b\\",
    "\x98sos-payload\x9c"
  ),
  // 2-byte and nF ESC sequences
  gen.constantFrom("\x1b7", "\x1b8", "\x1bc", "\x1bM", "\x1b(B", "\x1b#8"),
  // Truncated / malformed chunk-boundary escape fragments
  gen.constantFrom(
    "\x1b",
    "\x1b[",
    "\x1b[38;2;255;",
    "\x1b]52;c;partial",
    "\x1b]0;partial\x1b",
    "\x1bPpartial",
    "\x1b_partial",
    "\x1b(",
    "\x9b31",
    "\x9d0;partial"
  ),
  // Raw C0 & C1 control bytes
  gen.int({ min: 0, max: 0x1f }).map((c) => String.fromCharCode(c)),
  gen.constant("\x7f"),
  gen.int({ min: 0x80, max: 0x9f }).map((c) => String.fromCharCode(c))
)

const adversarialPayloadGen: Gen<string> = gen
  .array(adversarialAtomGen, { minLength: 0, maxLength: 18 })
  .map((parts) => parts.join(""))

const themeChoiceGen = gen.constantFrom(
  { name: "dark", theme: PSIONIC_DARK_THEME },
  { name: "light", theme: LIGHT_PSIONIC_THEME },
  { name: "mono", theme: MONO_PSIONIC_THEME }
)

describe("GB-05 ansiSgr — adversarial property-based tests", () => {
  propTest(
    "never leaks ESC, C0, or C1 control bytes across arbitrary adversarial payloads and options",
    property(
      adversarialPayloadGen,
      themeChoiceGen,
      gen.option(gen.bool()),
      gen.bool(),
      gen.int({ min: 0, max: 8 }),
      (payload, themeChoice, monoOpt, stripBg, tabWidth) => {
        const clean = stripUnsafeAnsi(payload, tabWidth)
        assertNoControlOrEscapeBytes(clean)

        const options = {
          ...(monoOpt !== null ? { mono: monoOpt } : {}),
          stripBg,
          tabWidth,
          env: {}
        }
        const spans = parseAnsiSgrSpans(payload, "#a4a4b2", themeChoice.theme, options)
        expect(spans.map((s) => s.text).join("")).toBe(clean)

        for (const span of spans) {
          expect(span.text.length).toBeGreaterThan(0)
          assertNoControlOrEscapeBytes(span.text)
          if (span.fg !== undefined) expect(span.fg).toMatch(HEX_COLOR_RE)
          if (span.bg !== undefined) expect(span.bg).toMatch(HEX_COLOR_RE)
          if (stripBg) expect(span.bg).toBeUndefined()
        }

        if (monoOpt === true || (monoOpt === null && themeChoice.name === "mono")) {
          expect(spans.length).toBeLessThanOrEqual(1)
          if (spans[0]) {
            expect(spans[0]).toEqual({ text: clean })
          }
        }

        const styled = parseAnsiSgrToStyledText(payload, "#a4a4b2", themeChoice.theme, options)
        expect(isStyledText(styled)).toBe(true)
        expect(styled.chunks.map((c) => c.text).join("")).toBe(clean)
        for (const chunk of styled.chunks) {
          assertNoControlOrEscapeBytes(chunk.text)
          if (stripBg) expect(chunk.bg).toBeUndefined()
        }
      }
    )
  )

  propTest(
    "truncating any adversarial payload at an arbitrary chunk boundary never leaks control bytes",
    property(
      adversarialPayloadGen,
      gen.int({ min: 0, max: 200 }),
      (payload, rawCut) => {
        const cut = payload.length === 0 ? 0 : rawCut % (payload.length + 1)
        const prefix = payload.slice(0, cut)
        const suffix = payload.slice(cut)

        for (const fragment of [prefix, suffix]) {
          const clean = stripUnsafeAnsi(fragment)
          assertNoControlOrEscapeBytes(clean)
          const spans = parseAnsiSgrSpans(fragment, "#a4a4b2", PSIONIC_DARK_THEME, { env: {} })
          expect(spans.map((s) => s.text).join("")).toBe(clean)
          for (const s of spans) {
            assertNoControlOrEscapeBytes(s.text)
          }
          const styled = ansiSpansToStyledText(spans, "#a4a4b2")
          expect(styled.chunks.map((c) => c.text).join("")).toBe(clean)
          for (const chunk of styled.chunks) {
            assertNoControlOrEscapeBytes(chunk.text)
          }
        }
      }
    )
  )

  propTest(
    "preserves plain printable text identically without altering characters",
    property(
      gen
        .array(
          gen.oneOf(
            gen.int({ min: 0x20, max: 0x7e }).map((c) => String.fromCharCode(c)),
            gen.constantFrom("é", "λ", "─", "●", "日", "🚀")
          ),
          { minLength: 0, maxLength: 40 }
        )
        .map((chars) => chars.join("")),
      (plain) => {
        expect(hasAnsiEscape(plain)).toBe(false)
        expect(stripUnsafeAnsi(plain)).toBe(plain)
        const spans = parseAnsiSgrSpans(plain, "#a4a4b2", PSIONIC_DARK_THEME, { env: {} })
        if (plain.length === 0) {
          expect(spans).toEqual([])
        } else {
          expect(spans).toEqual([{ text: plain }])
        }
      }
    )
  )

  propTest(
    "decodes arbitrary 24-bit TrueColor RGB and 256-color SGR accurately with byte clamping",
    property(
      gen.int({ min: 0, max: 320 }),
      gen.int({ min: 0, max: 320 }),
      gen.int({ min: 0, max: 320 }),
      gen.int({ min: 0, max: 255 }),
      gen.bool(),
      (r, g, b, idx256, useColon) => {
        const clampHex = (n: number): string => Math.min(255, Math.max(0, n)).toString(16).padStart(2, "0")
        const expectedRgb = `#${clampHex(r)}${clampHex(g)}${clampHex(b)}`
        const fgSeq = useColon ? `\x1b[38:2::${r}:${g}:${b}m` : `\x1b[38;2;${r};${g};${b}m`
        const bgSeq = useColon ? `\x1b[48:5:${idx256}m` : `\x1b[48;5;${idx256}m`

        const spans = parseAnsiSgrSpans(`${fgSeq}${bgSeq}cell\x1b[0m`, "#a4a4b2", PSIONIC_DARK_THEME, {
          env: {}
        })
        expect(spans).toHaveLength(1)
        expect(spans[0]!.text).toBe("cell")
        expect(spans[0]!.fg).toBe(expectedRgb)
        expect(spans[0]!.bg).toMatch(HEX_COLOR_RE)

        const styled = ansiSpansToStyledText(spans, "#a4a4b2")
        expect(styled.chunks).toHaveLength(1)
        expect(styled.chunks[0]!.text).toBe("cell")
        expect(styled.chunks[0]!.fg).toBeDefined()
        expect(styled.chunks[0]!.bg).toBeDefined()
      }
    )
  )

  propTest(
    "discards arbitrary malformed CSI sequences mixing intermediate and parameter bytes without leaking tails",
    property(
      gen.array(gen.int({ min: 0x30, max: 0x3f }).map((c) => String.fromCharCode(c)), { minLength: 0, maxLength: 6 }),
      gen.array(gen.int({ min: 0x20, max: 0x2f }).map((c) => String.fromCharCode(c)), { minLength: 1, maxLength: 4 }),
      gen.array(gen.int({ min: 0x30, max: 0x3f }).map((c) => String.fromCharCode(c)), { minLength: 1, maxLength: 8 }),
      gen.int({ min: 0x40, max: 0x7e }).map((c) => String.fromCharCode(c)),
      gen.bool(),
      (prefixParams, intermediates, suffixParams, finalChar, use8Bit) => {
        const intro = use8Bit ? "\x9b" : "\x1b["
        const payload = `${intro}${prefixParams.join("")}${intermediates.join("")}${suffixParams.join("")}${finalChar}world`
        expect(stripUnsafeAnsi(payload)).toBe("world")
        const spans = parseAnsiSgrSpans(payload, "#eee", PSIONIC_DARK_THEME, { env: {} })
        expect(spans).toEqual([{ text: "world" }])
        const styled = parseAnsiSgrToStyledText(payload, "#eee", PSIONIC_DARK_THEME, { env: {} })
        expect(styled.chunks.map((c) => c.text).join("")).toBe("world")
      }
    )
  )
})
