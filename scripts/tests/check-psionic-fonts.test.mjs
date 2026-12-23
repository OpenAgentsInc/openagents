import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import {
  checkRepositoryFonts,
  scanSourceForFontViolations
} from "../check-psionic-fonts.mjs"

test("accepts Psionic Sans and Psionic Mono @font-face and CSS variables", () => {
  const css = `
    @font-face {
      font-family: "Psionic Sans";
      src: url("/fonts/PsionicSans-Variable.woff2") format("woff2");
    }
    @font-face {
      font-family: "Psionic Mono";
      src: url("/fonts/PsionicMono-Variable.woff2") format("woff2");
    }
    @font-face {
      font-family: "Protomolecule";
      src: url("/fonts/Protomolecule.otf") format("opentype");
    }
    :root {
      --font-sans: "Psionic Sans", sans-serif;
      --font-mono: "Psionic Mono", monospace;
      --oa-font-accent: "Protomolecule", "Psionic Sans", sans-serif;
    }
    body { font-family: var(--font-sans); }
    code { font-family: var(--font-mono); }
  `
  assert.deepEqual(scanSourceForFontViolations("styles.css", css), [])
})

test("rejects non-Psionic @font-face, OS fallback stacks, bare generics, and font CDNs", () => {
  const badCss = `
    @import url("https://fonts.googleapis.com/css2?family=Inter");
    @font-face { font-family: "Inter"; src: url("/inter.woff2"); }
    :root {
      --font-sans: "Psionic Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --font-mono: "JetBrains Mono", Menlo, monospace;
    }
    body { font-family: sans-serif; }
  `
  const violations = scanSourceForFontViolations("bad.css", badCss)
  assert.ok(violations.length >= 4, `expected >= 4 violations, got ${violations.length}`)
})

test("rejects non-Psionic font binaries and @fontsource dependencies in directory scan", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-fonts-test-"))
  try {
    fs.mkdirSync(path.join(tmp, "fonts"), { recursive: true })
    fs.writeFileSync(path.join(tmp, "fonts", "PsionicSans-Variable.woff2"), "ok")
    fs.writeFileSync(path.join(tmp, "fonts", "Inter-Regular.woff2"), "bad")
    fs.writeFileSync(
      path.join(tmp, "package.json"),
      JSON.stringify({ dependencies: { "@fontsource/inter": "^5.0.0" } })
    )
    const res = checkRepositoryFonts(tmp)
    assert.equal(res.violations.length, 2)
    assert.match(res.violations[0] + "\n" + res.violations[1], /Inter-Regular\.woff2/)
    assert.match(res.violations[0] + "\n" + res.violations[1], /@fontsource\/inter/)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
