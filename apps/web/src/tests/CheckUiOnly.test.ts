import { describe, expect, it } from "vitest"
// @ts-expect-error ESM script module outside src/
import * as checkUiMod from "../../scripts/check-ui-only.mjs"

const {
  auditBrandFile,
  auditClientFile,
  auditSubmitButtonLoading,
  FORBIDDEN_BRANDS,
  FORBIDDEN_CONTROLS,
  FORBIDDEN_PALETTES,
  runUiCheck
} = checkUiMod as {
  readonly FORBIDDEN_BRANDS: RegExp
  readonly FORBIDDEN_CONTROLS: RegExp
  readonly FORBIDDEN_PALETTES: RegExp
  readonly auditBrandFile: (rel: string, content: string) => ReadonlyArray<string>
  readonly auditClientFile: (rel: string, content: string) => ReadonlyArray<string>
  readonly auditSubmitButtonLoading: (rel: string, content: string) => ReadonlyArray<string>
  readonly runUiCheck: (rootDir?: string) => Promise<{
    readonly ok: boolean
    readonly clientFileCount: number
    readonly brandFileCount: number
    readonly violations: ReadonlyArray<string>
  }>
}

describe("scripts/check-ui-only.mjs design system and branding policy", () => {
  it("permits legitimate BYO provider identifiers and labels (OpenAI, ChatGPT, Claude, Gemini)", () => {
    const allowedContent = [
      'const label = "OpenAI / Codex"',
      'const cta = "Connect with ChatGPT / OpenAI"',
      'const discovery = "https://auth.openai.com/.well-known/openid-configuration"',
      'const apiBase = "https://api.openai.com/v1"',
      'const claude = "Anthropic Claude"',
      'const gemini = "Google / Gemini"'
    ].join("\n")

    expect(auditBrandFile("src/client/components/ConnectedAccountsPanel.ts", allowedContent)).toEqual([])
    FORBIDDEN_BRANDS.lastIndex = 0
    expect(FORBIDDEN_BRANDS.test(allowedContent)).toBe(false)
  })

  it("blocks unauthorized and retired third-party trademarks across src/ and HTML files", () => {
    // Construct forbidden tokens dynamically so this test file itself contains zero literal matches.
    const bannedTokens = [
      ["Apps", "SDK"].join(""),
      ["Apps", "-SDK"].join(""),
      ["Apps", " SDK"].join(""),
      ["Ze", "ron"].join(""),
      ["t3", "code"].join(""),
      ["T3 ", "Code"].join(""),
      ["T3", "-Code"].join("")
    ]

    for (const token of bannedTokens) {
      const violations = auditBrandFile("src/client/example.ts", `const heading = "${token}"`)
      expect(violations.length).toBeGreaterThan(0)
      expect(violations[0]).toContain("forbidden third-party branding reference")
    }
  })

  it("blocks raw HTML controls and non-design-system Tailwind palettes inside src/client/", () => {
    const badClientCode = [
      'const rawBtn = h.button.class("bg-zinc-900 text-amber-400").children("Save")',
      'const rawInput = h.input.class("border-slate-700")',
      'const rawArea = h.textarea.class("bg-emerald-500")',
      'const rawSelect = h.select.class("text-sky-300")'
    ].join("\n")

    const violations = auditClientFile("src/client/bad.ts", badClientCode)
    expect(violations.some((v) => v.includes('raw HTML control "h.button"'))).toBe(true)
    expect(violations.some((v) => v.includes('raw HTML control "h.input"'))).toBe(true)
    expect(violations.some((v) => v.includes('raw HTML control "h.textarea"'))).toBe(true)
    expect(violations.some((v) => v.includes('raw HTML control "h.select"'))).toBe(true)
    expect(violations.some((v) => v.includes('Tailwind palette class "bg-zinc-900"'))).toBe(true)
    expect(violations.some((v) => v.includes('Tailwind palette class "text-amber-400"'))).toBe(true)
    expect(violations.some((v) => v.includes('Tailwind palette class "border-slate-700"'))).toBe(true)
    expect(violations.some((v) => v.includes('Tailwind palette class "bg-emerald-500"'))).toBe(true)
    expect(violations.some((v) => v.includes('Tailwind palette class "text-sky-300"'))).toBe(true)

    FORBIDDEN_CONTROLS.lastIndex = 0
    FORBIDDEN_PALETTES.lastIndex = 0
    expect(FORBIDDEN_CONTROLS.test("h.button")).toBe(true)
    expect(FORBIDDEN_PALETTES.test("bg-zinc-900")).toBe(true)
  })

  it("passes on clean semantic monochrome @effect/ui client code", () => {
    const cleanClientCode = [
      'const btn = Button(h, { variant: "outline", color: "secondary", children: "Connect" })',
      'const card = h.div.class("bg-surface border border-default text-primary")'
    ].join("\n")

    expect(auditClientFile("src/client/clean.ts", cleanClientCode)).toEqual([])
  })

  it("enforces loading spinner binding on submit and async action buttons globally", () => {
    const badButtons = [
      'Button(h, { type: "submit", color: "primary", children: "Approve" })',
      'Button(h, { color: "primary", variant: "solid", disabled: model.submitting, children: "Approve" })',
      'Button(h, { color: "secondary", variant: "outline", disabled: busy, children: busy ? "Saving…" : "Save" })',
      'Button(h, { color: "secondary", variant: "outline", disabled: busy, children: busy ? "…" : "Sync" })'
    ].join("\n")

    const violations = auditSubmitButtonLoading("src/client/bad-submit.ts", badButtons)
    expect(violations).toHaveLength(4)

    const goodButtons = [
      'SubmitButton(h, { loading: model.submitting, children: "Approve" })',
      'Button(h, { type: "submit", color: "primary", loading: model.submitting, children: "Approve" })',
      'Button(h, { color: "primary", variant: "solid", disabled: model.busy, loading: model.busy, children: "Save" })',
      'Button(h, { color: "secondary", variant: "outline", disabled: model.busy, children: "Cancel" })',
      'Button(h, { color: "primary", disabled: model.busy, children: model.busy ? LoadingIndicator(h, { size: 14 }) : "Continue" })',
      '// ui-allow-no-spinner: opens inline form rather than submitting\nButton(h, { color: "primary", disabled: model.busy, children: "New" })'
    ].join("\n")

    expect(auditSubmitButtonLoading("src/client/good-submit.ts", goodButtons)).toEqual([])
  })

  it("passes full workspace check cleanly", async () => {
    const result = await runUiCheck(process.cwd())
    expect(result.violations).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.clientFileCount).toBeGreaterThan(0)
  }, 30_000)
})
