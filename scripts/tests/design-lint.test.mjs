import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import {
  MEASURES,
  TOKEN_FILE_RE,
  countCss,
  countFile,
  countTs,
  findRegressions,
  isDropShadowLayer,
  renderTable,
  runLint
} from "../design-lint.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CLI_PATH = path.resolve(__dirname, "../design-lint.mjs")
const REPO_ROOT = path.resolve(__dirname, "../..")

test("drop shadows count, but inset, ring and none don't", () => {
  assert.equal(isDropShadowLayer("0 8px 24px rgba(0, 0, 0, 0.4)"), true)
  assert.equal(isDropShadowLayer("var(--shadow)"), true)
  assert.equal(isDropShadowLayer("inset 0 0 0 1px #404040"), false)
  assert.equal(isDropShadowLayer("0 0 0 1px var(--border) inset"), false)
  assert.equal(isDropShadowLayer("0 0 0 2px var(--color-surface)"), false)
  assert.equal(isDropShadowLayer("none"), false)
  const css = `
    .a { box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4); }
    .b { box-shadow: inset 0 0 0 1px #404040; }
    .c { box-shadow: none; }
    .d { box-shadow: inset 0 0 0 2px red, var(--shadow-100); }
    .e { --my-box-shadow: 0 1px 2px black; }
    /* .f { box-shadow: 0 1px 2px black; } */
  `
  assert.equal(countCss(css).dropShadows, 2)
})

test("hex literals count outside token files only", () => {
  const css = ".a { color: #fff; background: #0a0a0c; border-color: #11223344; } .b { color: var(--oa-ink-primary); }"
  assert.equal(countCss(css).hexLiteralsCss, 3)
  assert.equal(countCss(css, { tokenFile: true }).hexLiteralsCss, 0)
  assert.equal(TOKEN_FILE_RE.test("packages/ui/styles/color-themes.css"), true)
  assert.equal(TOKEN_FILE_RE.test("packages/ui/styles/variables-semantic.css"), true)
  assert.equal(TOKEN_FILE_RE.test("packages/ui/src/Theme.ts"), true)
  assert.equal(TOKEN_FILE_RE.test("packages/ui/styles/components.css"), false)
  assert.equal(countFile("packages/ui/styles/color-themes.css", css).hexLiteralsCss, 0)
  assert.equal(countFile("packages/ui/styles/components.css", css).hexLiteralsCss, 3)
  const ts = 'const a = "#F5F5F7"; const href = "/gap#areas"; const b = { color: "#000" }'
  assert.equal(countTs(ts).hexLiteralsTs, 2)
})

test("monospace families and font-mono classes", () => {
  const css = `
    @font-face { font-family: "Psionic Mono"; src: url(/fonts/PsionicMono-Variable.woff2) format("woff2"); }
    .a { font-family: var(--font-mono); }
    .b { font-family: "Psionic Mono", monospace; }
    .c { font-family: "Psionic Sans", sans-serif; }
  `
  assert.equal(countCss(css).monoFontFamily, 2)
  assert.equal(countCss(css).nonPsionicFonts, 0)
  assert.equal(countCss('.x { font-family: "Inter", -apple-system, sans-serif; }').nonPsionicFonts, 1)
  const ts = 'div([Class("font-mono text-xs")], []); const v = "var(--font-mono)"'
  assert.equal(countTs(ts).fontMonoClass, 1)
})

test("font sizes under 12px in px, rem and arbitrary classes", () => {
  const css = ".a { font-size: 11px; } .b { font-size: 12px; } .c { font-size: 0.6875rem; } .d { font-size: 10.5px !important; }"
  assert.equal(countCss(css).smallFontSizes, 3)
  assert.equal(countTs('Class("text-[11px] text-[13px] text-[9.5px]")').smallFontSizes, 2)
})

test("radii off the 0, 8, 12, 18 to 20, pill scale", () => {
  const css = `
    .a { border-radius: 6px; }
    .b { border-radius: 8px; }
    .c { border-radius: 9999px; }
    .d { border-radius: 50%; }
    .e { border-radius: var(--oa-radius-md); }
    .f { border-top-left-radius: 10px; }
    .g { border-radius: 12px 12px 4px 4px; }
    .h { border-radius: 0; }
  `
  assert.equal(countCss(css).offScaleRadii, 3)
  assert.equal(countTs('Class("rounded-[6px] rounded-[12px] rounded-t-[10px]")').offScaleRadii, 2)
})

test("uppercase, gradients, spinners and bounce easings", () => {
  const css = `
    .a { text-transform: uppercase; }
    .b { text-transform: none; }
    .c { background: linear-gradient(#000, #111), radial-gradient(circle, #000, #111); }
    .oa-spinner { animation: spin 1s linear infinite; }
    .oa-btn-loader { --oa-spinner-epoch-ms: 0; }
    .d { transition: transform 200ms cubic-bezier(0.34, 1.3, 0.64, 1); }
    .e { transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1); }
  `
  const c = countCss(css)
  assert.equal(c.uppercaseCss, 1)
  assert.equal(c.gradients, 2)
  assert.equal(c.spinners, 2)
  assert.equal(c.bounceEasings, 1)
  const t = countTs('Class("uppercase animate-spin bg-gradient-to-r animate-bounce"); x.toUpperCase()')
  assert.equal(t.uppercaseClass, 1)
  assert.equal(t.spinners, 1)
  assert.equal(t.gradients, 1)
  assert.equal(t.bounceEasings, 1)
})

test("emoji, Badge, ItemDescription and Sign in", () => {
  const ts = `
    // Badge("a comment doesn't count")
    const a = Badge({ variant: "outline" }, ["New"])
    const b = Ui.Badge({}, [])
    const BadgeLike = (x) => x
    const c = ItemDescription({}, ["One line"])
    const d = "Sign in to continue"
    const e = "Sign In"
    const route = "/api/sign-in"
    const f = "Shipped \u{1F680}"
    const g = "✓ Done"
    const h = "Log in"
  `
  const c = countTs(ts)
  assert.equal(c.badgeCalls, 1)
  assert.equal(c.itemDescriptionCalls, 1)
  assert.equal(c.signInStrings, 2)
  assert.equal(c.emoji, 2)
  assert.equal(
    countTs('h.span.children("EXPOSURE POSTURE"); Row(h, { label: "Calm label" })').allCapsUiStrings,
    1
  )
})

test("findRegressions fails on a rise only", () => {
  const baseline = Object.fromEntries(MEASURES.map((m) => [m.id, 5]))
  const level = { ...baseline }
  assert.deepEqual(findRegressions(level, baseline), [])
  assert.deepEqual(findRegressions({ ...baseline, badgeCalls: 2 }, baseline), [])
  const up = findRegressions({ ...baseline, badgeCalls: 6 }, baseline)
  assert.equal(up.length, 1)
  assert.equal(up[0].id, "badgeCalls")
  assert.equal(up[0].baseline, 5)
  assert.equal(up[0].now, 6)
  // A measure the baseline doesn't know can't fail.
  const { emoji: _dropped, ...partial } = baseline
  assert.deepEqual(findRegressions({ ...baseline, emoji: 99 }, partial), [])
  assert.match(renderTable(level, baseline), /Badge\( calls/)
})

test("runLint walks a tree and skips tests and node_modules", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "design-lint-"))
  try {
    const mk = (rel, body) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
      fs.writeFileSync(path.join(root, rel), body)
    }
    mk("packages/ui/styles/components.css", ".a { color: #fff; border-radius: 6px; }")
    mk("packages/ui/styles/color-themes.css", ":root { --x: #fff; }")
    mk("packages/ui/src/Row.ts", 'export const row = Badge({}, ["Sign in"])')
    mk("packages/ui/src/Row.test.ts", 'Badge({}, ["Sign in"])')
    mk("packages/ui/src/node_modules/x/index.ts", "Badge()")
    const report = runLint(root)
    assert.equal(report.fileCount, 3)
    assert.equal(report.totals.hexLiteralsCss, 1)
    assert.equal(report.totals.offScaleRadii, 1)
    assert.equal(report.totals.badgeCalls, 1)
    assert.equal(report.totals.signInStrings, 1)
    assert.deepEqual(report.files["packages/ui/src/Row.ts"], { badgeCalls: 1, signInStrings: 1 })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test("CLI prints the table and the ratchet fails only above the baseline", () => {
  const out = execFileSync("node", [CLI_PATH], { encoding: "utf8" })
  assert.match(out, /Design lint: \d+ files/)
  assert.match(out, /Off-scale radii/)

  const { totals } = runLint(REPO_ROOT)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "design-lint-baseline-"))
  try {
    const same = path.join(dir, "same.json")
    fs.writeFileSync(same, JSON.stringify({ totals }))
    assert.equal(spawnSync("node", [CLI_PATH, "--baseline", same], { encoding: "utf8" }).status, 0)

    const higher = path.join(dir, "higher.json")
    fs.writeFileSync(higher, JSON.stringify({ totals: { ...totals, badgeCalls: totals.badgeCalls + 10 } }))
    assert.equal(spawnSync("node", [CLI_PATH, "--baseline", higher], { encoding: "utf8" }).status, 0)

    const lower = path.join(dir, "lower.json")
    fs.writeFileSync(lower, JSON.stringify({ totals: { ...totals, badgeCalls: totals.badgeCalls - 1 } }))
    const failed = spawnSync("node", [CLI_PATH, "--baseline", lower], { encoding: "utf8" })
    assert.equal(failed.status, 1)
    assert.match(failed.stderr, /Badge\( calls/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
