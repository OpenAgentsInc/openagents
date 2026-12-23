import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { DARKLIT_SYNTAX_CSS, tokenizeCodeLine } from "@openagentsinc/shared/syntax"
import {
  applyColorTheme,
  applyTheme,
  ARCADE_THEME,
  ARCADE_TOKENS,
  DARKLIT_TOKENS,
  getColorThemeSpec,
  isUiColorThemeId,
  normalizeColorThemeId,
  PSIONIC_THEME,
  PSIONIC_TOKENS,
  resolveTheme
} from "../src/tokens/index.ts"

const here = path.dirname(fileURLToPath(import.meta.url))
const stylesDir = path.resolve(here, "../styles")
const readStyle = (name: string): string => readFileSync(path.join(stylesDir, name), "utf8")
const referenceCss = readFileSync(
  path.resolve(here, "../../../docs/design/tokens.limit.css"),
  "utf8"
)

const normalize = (value: string): string => value.replace(/\s+/g, " ").trim().toLowerCase()

/** Every `--oa-*` declaration in a stylesheet, last one wins. */
const oaTokens = (css: string): Map<string, string> => {
  const out = new Map<string, string>()
  for (const match of css.matchAll(/(--oa-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    out.set(match[1]!, normalize(match[2]!))
  }
  return out
}

/** Decided on 2026-12-07: muted ink is raised from the reference value for contrast. */
const DECIDED_OVERRIDES: Record<string, string> = { "--oa-ink-muted": "#78787e" }

const RETIRED_THEME_IDS = [
  "institute-noir",
  "dark",
  "dark-midnight",
  "dark-high-contrast",
  "dark-colorblind",
  "light",
  "light-high-contrast",
  "light-colorblind",
  "system",
  "",
  null,
  undefined,
  42
]

describe("Darklit & Arcade tokens", () => {
  const reference = oaTokens(referenceCss)
  const semantic = oaTokens(readStyle("variables-semantic.css"))
  const standalone = oaTokens(readStyle("tokens-standalone.css"))

  it("defines every --oa-* token from docs/design/tokens.limit.css in the kit", () => {
    expect(reference.size).toBeGreaterThan(40)
    for (const [name, referenceValue] of reference) {
      const expected = DECIDED_OVERRIDES[name] ?? referenceValue
      expect(semantic.get(name), `${name} in variables-semantic.css`).toBe(expected)
      expect(standalone.get(name), `${name} in tokens-standalone.css`).toBe(expected)
    }
  })

  it("mirrors the color tokens in DARKLIT_TOKENS for native shells", () => {
    const pairs: ReadonlyArray<readonly [string, string]> = [
      ["--oa-void", DARKLIT_TOKENS.void],
      ["--oa-surface-0", DARKLIT_TOKENS.surface0],
      ["--oa-surface-1", DARKLIT_TOKENS.surface1],
      ["--oa-surface-2", DARKLIT_TOKENS.surface2],
      ["--oa-surface-3", DARKLIT_TOKENS.surface3],
      ["--oa-hairline-subtle", DARKLIT_TOKENS.hairlineSubtle],
      ["--oa-hairline", DARKLIT_TOKENS.hairline],
      ["--oa-hairline-strong", DARKLIT_TOKENS.hairlineStrong],
      ["--oa-ink-primary", DARKLIT_TOKENS.inkPrimary],
      ["--oa-ink-body", DARKLIT_TOKENS.inkBody],
      ["--oa-ink-muted", DARKLIT_TOKENS.inkMuted],
      ["--oa-ink-faint", DARKLIT_TOKENS.inkFaint],
      ["--oa-ink-inverse", DARKLIT_TOKENS.inkInverse],
      ["--oa-sem-ok", DARKLIT_TOKENS.semOk],
      ["--oa-sem-alert", DARKLIT_TOKENS.semAlert],
      ["--oa-sem-info", DARKLIT_TOKENS.semInfo],
      ["--oa-sem-warn", DARKLIT_TOKENS.semWarn],
      ["--oa-syn-keyword", DARKLIT_TOKENS.synKeyword],
      ["--oa-syn-string", DARKLIT_TOKENS.synString],
      ["--oa-syn-number", DARKLIT_TOKENS.synNumber],
      ["--oa-syn-type", DARKLIT_TOKENS.synType],
      ["--oa-syn-fn", DARKLIT_TOKENS.synFn],
      ["--oa-syn-property", DARKLIT_TOKENS.synProperty],
      ["--oa-syn-variable", DARKLIT_TOKENS.synVariable],
      ["--oa-syn-operator", DARKLIT_TOKENS.synOperator],
      ["--oa-syn-comment", DARKLIT_TOKENS.synComment],
      ["--oa-ease", DARKLIT_TOKENS.ease],
      ["--oa-dur-fast", `${DARKLIT_TOKENS.durFastMs}ms`],
      ["--oa-dur-base", `${DARKLIT_TOKENS.durBaseMs}ms`],
      ["--oa-dur-ring", `${DARKLIT_TOKENS.durRingMs}ms`]
    ]
    for (const [name, value] of pairs) {
      expect(semantic.get(name), name).toBe(normalize(value))
    }
  })

  it("maps the old --color-* names and the focus ring onto the tokens", () => {
    const css = readStyle("variables-semantic.css")
    for (const line of [
      "--color-surface: var(--oa-void);",
      "--color-surface-secondary: var(--oa-surface-0);",
      "--color-text: var(--oa-ink-primary);",
      "--color-text-secondary: var(--oa-ink-body);",
      "--color-text-tertiary: var(--oa-ink-muted);",
      "--color-border: var(--oa-hairline);",
      "--color-ring: var(--oa-hairline-strong);",
      "--color-text-success: var(--oa-sem-ok);",
      "--color-text-danger: var(--oa-sem-alert);",
      "--color-text-info: var(--oa-sem-info);",
      "--color-text-warning: var(--oa-sem-warn);",
      "--oa-ring: var(--oa-hairline-strong);",
      "--oa-border: var(--oa-hairline);",
      "--transition-duration-basic: var(--oa-dur-fast);",
      "--transition-ease-basic: var(--oa-ease);",
      "--control-font-size-md: var(--text-ui);"
    ]) {
      expect(css, line).toContain(line)
    }
    expect(css).not.toMatch(/--font-heading-[a-z0-9]+-weight: var\(--font-weight-semibold\)/)
    expect(readStyle("globals.css")).toContain("outline: 1px solid var(--color-ring);")
  })

  it("enforces the canonical Darklit --oa-syn-* palette in components.css, oa-composer.css, and shared syntax CSS", () => {
    const componentsCss = readStyle("components.css")
    const composerCss = readStyle("oa-composer.css")
    for (const kind of [
      "keyword",
      "string",
      "number",
      "type",
      "fn",
      "property",
      "variable",
      "operator",
      "comment"
    ]) {
      const rule = `color: var(--oa-syn-${kind});`
      expect(componentsCss, `.oa-syn-${kind} in components.css`).toContain(rule)
      expect(DARKLIT_SYNTAX_CSS, `.oa-syn-${kind} in DARKLIT_SYNTAX_CSS`).toContain(rule)
    }
    expect(composerCss).toContain("color: var(--oa-syn-fn);")
    expect(composerCss).toContain("color: var(--oa-syn-variable);")

    const samples: ReadonlyArray<readonly [string, string]> = [
      ['const client = new OpenAI({ baseURL: "https://openagents.com/api/v1", timeout: 30 }) // init', "ts"],
      ['curl -sN https://openagents.com/api/v1/chat/completions -H "Authorization: Bearer $OPENAGENTS_API_KEY"', "sh"],
      ['  "model": "confidential/psionic-qwen4",', "json"],
      ['RateLimit-Policy: "default";q=120;w=60', "http"],
      ['from openai import OpenAI # sdk', "python"]
    ]
    for (const [line, lang] of samples) {
      const tokens = tokenizeCodeLine(line, lang)
      expect(tokens.map((t) => t.text).join(""), lang).toBe(line)
      expect(tokens.some((t) => t.kind !== "plain"), `${lang} should produce non-plain tokens`).toBe(true)
    }
  })

  it("puts Psionic Sans and Psionic Mono in chrome/code stacks and self-hosts Protomolecule for Arcade accents", () => {
    const css = readStyle("variables-semantic.css")
    expect(css).toContain('--font-sans: "Psionic Sans", sans-serif;')
    expect(css).toContain('--font-mono: "Psionic Mono", monospace;')
    expect(readStyle("globals.css")).toContain('font-feature-settings: "kern" 1;')
    const fontsCss = readStyle("fonts.css")
    expect(fontsCss).toContain('font-family: "Psionic Sans";')
    expect(fontsCss).toContain('font-family: "Psionic Mono";')
    expect(fontsCss).toContain('font-family: "Protomolecule";')
    expect(fontsCss).not.toContain("@fontsource")
    expect(fontsCss).not.toContain("Space Grotesk")
    const themesCss = readStyle("color-themes.css")
    expect(themesCss).toContain('--oa-font-accent: "Protomolecule", "Psionic Sans", sans-serif;')
    for (const entry of ["index.css", "app.css", "mobile.css"]) {
      expect(readStyle(entry), entry).toContain('@import "./fonts.css";')
      expect(readStyle(entry), entry).toContain('@import "./arcade.css";')
    }
    for (const step of ["display", "title", "heading", "body", "ui", "micro", "code"]) {
      expect(css, step).toMatch(new RegExp(`--text-${step}: [0-9.]+rem;`))
      expect(css, step).toMatch(new RegExp(`--tracking-${step}: -?[0-9.]+em;`))
    }
  })

  it("has no light theme, system mode or retired theme selector in any kit stylesheet", () => {
    const allowedThemes = new Set(["darklit", "arcade", "psionic"])
    for (const name of readdirSync(stylesDir).filter((file) => file.endsWith(".css"))) {
      const css = readStyle(name).replace(/\/\*[\s\S]*?\*\//g, "")
      expect(css, name).not.toMatch(/prefers-color-scheme/)
      expect(css, name).not.toMatch(/data-theme=["']?light/)
      expect(css, name).not.toMatch(/color-scheme:\s*light/)
      for (const m of css.matchAll(/data-color-theme\s*[\^$*~|]?=\s*["']?([a-z0-9-]+)["']?/gi)) {
        expect(allowedThemes.has(m[1]!), `${name}: unexpected data-color-theme="${m[1]}"`).toBe(true)
      }
    }
  })

  it("resolves retired theme values to Darklit without throwing and honors Arcade", () => {
    for (const raw of RETIRED_THEME_IDS) {
      expect(normalizeColorThemeId(raw)).toBe("darklit")
      expect(getColorThemeSpec(raw).id).toBe("darklit")
      expect(resolveTheme(raw)).toBe("dark")
      expect(applyColorTheme(raw, { persist: false }).windowBackgroundHex).toBe("#000000")
      expect(() => applyTheme(raw)).not.toThrow()
      expect(isUiColorThemeId(raw)).toBe(false)
    }
    expect(isUiColorThemeId("darklit")).toBe(true)
    expect(isUiColorThemeId("arcade")).toBe(true)
    expect(isUiColorThemeId("psionic")).toBe(true)
    expect(normalizeColorThemeId("arcade")).toBe("arcade")
    expect(normalizeColorThemeId("psionic")).toBe("psionic")
    expect(getColorThemeSpec("arcade")).toEqual(ARCADE_THEME)
    expect(getColorThemeSpec("psionic")).toEqual(PSIONIC_THEME)
    expect(applyColorTheme("arcade", { persist: false }).windowBackgroundHex).toBe(ARCADE_TOKENS.void)
    expect(applyColorTheme("psionic", { persist: false }).windowBackgroundHex).toBe(PSIONIC_TOKENS.void)
    applyColorTheme("darklit", { persist: false })
  })
})
