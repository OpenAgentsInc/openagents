#!/usr/bin/env node
/**
 * Darklit design lint.
 *
 * Counts the measures in docs/design/2026-12-07-GAP-ANALYSIS.md §4.1 across
 * the shared styles, the web app, Gamebuilder and UI TypeScript. It doesn't
 * fix anything. It is a ratchet: with `--baseline`, it fails when a measure
 * rises above the recorded count, and passes when counts stay level or fall.
 *
 * Usage:
 *   node scripts/design-lint.mjs                      print the table
 *   node scripts/design-lint.mjs --baseline <file>    fail if any measure rises
 *   node scripts/design-lint.mjs --update             rewrite the baseline
 *   node scripts/design-lint.mjs --json               print JSON
 *   node scripts/design-lint.mjs --files <measure>    list files for one measure
 */

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_ROOT = path.resolve(__dirname, "..")
export const DEFAULT_BASELINE = "docs/audits/design-lint-baseline.json"

/** Directories the lint reads, relative to the repo root. */
export const SCAN_ROOTS = ["packages/ui/styles", "packages/ui/src", "apps/web/src"]

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  "generated",
  "_generated",
  "tests",
  "test",
  "__tests__",
  "examples",
  "evals",
  "public"
])

const SKIP_FILE_RE = /(?:\.test\.|\.spec\.|\.d\.ts$)/

/**
 * Token files define the palette, so hex literals belong there. Every other
 * file must use the tokens.
 */
export const TOKEN_FILE_RE =
  /(?:^|\/)(?:(?:color-themes|theme-bridge|variables-[\w-]+|tokens[\w.-]*|darklit[\w.-]*)\.css|Theme\.ts)$/

/** Radii the system allows, in px: 0, 8, 12, 18 to 20, and the pill. */
const RADIUS_SCALE = new Set([0, 8, 12, 18, 19, 20])

/** Every measure, in table order. `target` is the end state from the gap analysis. */
export const MEASURES = [
  { id: "dropShadows", label: "Drop box-shadow declarations (CSS)", target: 0 },
  { id: "shadowClasses", label: "shadow-* class uses (TS)", target: 0 },
  { id: "hexLiteralsCss", label: "Hex literals outside token files (CSS)", target: 0 },
  { id: "hexLiteralsTs", label: "Hex literals outside token files (TS)", target: 0 },
  { id: "monoFontFamily", label: "Monospace font-family declarations (CSS)", target: 30 },
  { id: "fontMonoClass", label: "font-mono class uses (TS)", target: null },
  { id: "smallFontSizes", label: "Font sizes under 12px", target: 0 },
  { id: "offScaleRadii", label: "Off-scale radii", target: 0 },
  { id: "uppercaseCss", label: "text-transform: uppercase (CSS)", target: 0 },
  { id: "uppercaseClass", label: "uppercase class uses (TS)", target: 0 },
  { id: "gradients", label: "Gradients", target: null },
  { id: "spinners", label: "Spinner classes", target: 0 },
  { id: "emoji", label: "Emoji and symbol glyphs in UI strings (TS)", target: 0 },
  { id: "badgeCalls", label: "Badge( calls", target: 30 },
  { id: "itemDescriptionCalls", label: "ItemDescription( calls", target: 10 },
  { id: "signInStrings", label: '"Sign in" strings', target: 0 },
  { id: "bounceEasings", label: "Bounce easings", target: 0 },
  { id: "offScaleIcons", label: "Icon sizes off 14, 16, 20 px", target: 0 },
  { id: "headerMultipleBadges", label: "More than one badge in a header", target: 0 },
  { id: "multiMidDots", label: "Two or more mid-dots in one UI string", target: 0 },
  { id: "allCapsUiStrings", label: "ALL-CAPS UI copy strings (TS)", target: 0 },
  { id: "retiredTerms", label: "Retired theme or kit terms in UI strings", target: 0 },
  { id: "nonPsionicFonts", label: "Non-Psionic font declarations or imports", target: 0 }
]

export function emptyCounts() {
  return Object.fromEntries(MEASURES.map((m) => [m.id, 0]))
}

const count = (text, re) => (text.match(re) || []).length

/** Remove CSS comments so commented-out rules don't count. */
export function stripCssComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "")
}

/**
 * Remove block comments and whole-line `//` comments from TypeScript. Trailing
 * `//` comments stay, because a cheap scan can't tell them from `https://`.
 */
export function stripTsComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
}

/** Split a CSS value on top-level commas, keeping `rgba(…)` and `var(…)` whole. */
export function splitTopLevel(value) {
  const parts = []
  let depth = 0
  let current = ""
  for (const ch of value) {
    if (ch === "(") depth++
    else if (ch === ")") depth = Math.max(0, depth - 1)
    if (ch === "," && depth === 0) {
      parts.push(current.trim())
      current = ""
    } else {
      current += ch
    }
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

/** Read every value of one CSS property. Custom properties (`--x-shadow`) don't match. */
export function declarationValues(css, property) {
  const re = new RegExp(`(?<![\\w-])${property}\\s*:\\s*([^;{}]+)`, "g")
  const values = []
  for (const m of css.matchAll(re)) values.push(m[1].replace(/!important/g, "").trim())
  return values
}

/**
 * A shadow layer is a drop shadow unless it is `inset`, a keyword, or a ring
 * (zero offset and zero blur, which draws an outline and not a shadow).
 */
export function isDropShadowLayer(layer) {
  const l = layer.trim().toLowerCase()
  if (!l || /^(?:none|inherit|initial|unset|revert|0)$/.test(l)) return false
  if (/(?<![\w-])inset(?![\w-])/.test(l)) return false
  if (/^var\(\s*--[\w-]*(?:inset|rim|specular|ring|focus)[\w-]*/.test(l)) return false
  const lengths = l
    .replace(/[a-z-]+\([^()]*(?:\([^()]*\)[^()]*)*\)/g, " ")
    .split(/\s+/)
    .filter((t) => /^-?\d*\.?\d+(?:px|rem|em)?$/.test(t))
    .map((t) => Number.parseFloat(t))
  if (lengths.length >= 2) {
    const [x, y, blur = 0] = lengths
    if (x === 0 && y === 0 && blur === 0) return false
  }
  return true
}

export function countDropShadows(css) {
  return declarationValues(css, "box-shadow").filter((v) => splitTopLevel(v).some(isDropShadowLayer)).length
}

const HEX_RE = /(?<![\w&])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g
/** In TypeScript, a hex colour must follow a quote, a space, a colon or a bracket. */
const HEX_TS_RE = /(?<=["'`\s:[(,])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})(?![\w-])/g

export function countHexLiterals(text) {
  return count(text, HEX_RE)
}

const MONO_VALUE_RE = /mono|courier|menlo|consolas/i
const FONT_FACE_BLOCK_RE = /@font-face\s*\{[^}]*\}/gi
const ALLOWED_FONT_FACE_RE = /font-family\s*:\s*["']?(?:Psionic (?:Sans|Mono)|Protomolecule)["']?/i
const BANNED_FONT_FAMILY_TOKEN_RE =
  /(?:(?<![A-Za-z0-9_-])(?:-apple-system|BlinkMacSystemFont|ui-sans-serif|ui-monospace|system-ui|SFMono(?:-Regular)?)(?![A-Za-z0-9_-])|\b(?:Inter(?:\s+Variable|\s+var)?|Geist(?:\s*Mono|\s*Sans)?|JetBrains\s*Mono|Berkeley\s*Mono|Fira\s*Code|IBM\s*Plex|Space\s*Grotesk|Plus\s*Jakarta|Monaspace|Roboto|SF\s*(?:Mono|Pro)|Menlo|Monaco|Consolas|Courier|Liberation\s*Mono|DejaVu|Segoe\s*UI|Helvetica|Arial)\b)/i

export function countMonoFontFamilies(css) {
  const withoutFontFace = css.replace(FONT_FACE_BLOCK_RE, " ")
  return declarationValues(withoutFontFace, "font-family").filter((v) => MONO_VALUE_RE.test(v)).length
}

export function countNonPsionicFontsCss(css) {
  let n = count(css, /(?:fonts\.googleapis\.com|fonts\.gstatic\.com|rsms\.me\/inter|@fontsource)/gi)
  for (const m of css.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
    if (!ALLOWED_FONT_FACE_RE.test(m[1] ?? "")) n++
  }
  const withoutFontFace = css.replace(FONT_FACE_BLOCK_RE, " ")
  for (const prop of ["font-family", "--font-sans", "--font-mono"]) {
    for (const v of declarationValues(withoutFontFace, prop)) {
      if (BANNED_FONT_FAMILY_TOKEN_RE.test(v) || /^(?:sans-serif|monospace|serif)$/i.test(v.trim())) n++
    }
  }
  return n
}

/** Font sizes under 12px, written in px or rem. */
export function countSmallFontSizes(css) {
  let n = 0
  for (const v of declarationValues(css, "font-size")) {
    const m = /^(-?\d*\.?\d+)(px|rem)\b/.exec(v)
    if (!m) continue
    const px = m[2] === "rem" ? Number.parseFloat(m[1]) * 16 : Number.parseFloat(m[1])
    if (px > 0 && px < 12) n++
  }
  return n
}

export function isOffScaleRadius(px) {
  if (px >= 999) return false
  return !RADIUS_SCALE.has(px)
}

/** Radius declarations with at least one px value off the scale. `%` and `var()` pass. */
export function countOffScaleRadii(css) {
  let n = 0
  const re = /(?<![\w-])border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius\s*:\s*([^;{}]+)/g
  for (const m of css.matchAll(re)) {
    const px = [...m[1].matchAll(/(?<![\w.-])(\d*\.?\d+)px\b/g)].map((x) => Number.parseFloat(x[1]))
    if (px.some(isOffScaleRadius)) n++
  }
  return n
}

const GRADIENT_RE = /(?:repeating-)?(?:linear|radial|conic)-gradient\(/g
const SPINNER_RE = /(?<![\w-])(?:animate-spin|(?:[a-z0-9]+-)+(?:spinner|loader)|spinner)(?![\w-])/g

/** A cubic-bezier bounces when a control point leaves the 0 to 1 range on the y axis. */
export function countBounceEasings(text) {
  let n = 0
  for (const m of text.matchAll(/cubic-bezier\(\s*([^)]+)\)/g)) {
    const p = m[1].split(",").map((s) => Number.parseFloat(s))
    if (p.length === 4 && [p[1], p[3]].some((y) => y > 1 || y < 0)) n++
  }
  return n + count(text, /(?<![\w-])animate-bounce(?![\w-])/g)
}

/** Emoji, plus the symbol and dingbat blocks (check marks, warning signs, stars) used as icons. */
const EMOJI_RE = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\u{FE0F}|[\u{2600}-\u{27BF}](?!\u{FE0F})/gu
/** Visible copy only: "Sign in" and "Sign In". Lower-case route and id names don't count. */
const SIGN_IN_RE = /\bSign[ -][Ii]n\b/g
const ICON_SIZE_RE = /Icon\s*\(\s*h\s*,\s*\{[^}]*?\bsize\s*:\s*(\d+)/g
const HEADER_BLOCK_RE = /(?:ShellHeader|PanelHeader)\s*\([^;]{0,1200}/g
const MULTI_MID_DOT_RE = /"[^"\n]* · [^"\n]* · [^"\n]*"/g
const ALL_CAPS_UI_CALL_RE =
  /(?:\.children\(\s*|(?:label|title|heading|eyebrow|kicker)\s*:\s*)"([A-Z0-9][A-Z0-9 ·/|&-]{6,}[A-Z])"/g
const ALL_CAPS_MULTI_WORD_RE = /[A-Z]{4,}\s+(?:[·/|&-]\s+)?[A-Z]{4,}/
const RETIRED_TERMS_RE = /"[^"\n]*\b(?:Institute Noir|Glass UI|Dark Midnight)\b[^"\n]*"/g

/** Count the measures in one CSS file. */
export function countCss(source, { tokenFile = false } = {}) {
  const css = stripCssComments(source)
  const c = emptyCounts()
  c.dropShadows = countDropShadows(css)
  c.hexLiteralsCss = tokenFile ? 0 : countHexLiterals(css)
  c.monoFontFamily = countMonoFontFamilies(css)
  c.smallFontSizes = countSmallFontSizes(css)
  c.offScaleRadii = countOffScaleRadii(css)
  c.uppercaseCss = declarationValues(css, "text-transform").filter((v) => /^uppercase\b/.test(v)).length
  c.gradients = count(css, GRADIENT_RE)
  c.spinners = count(css, SPINNER_RE)
  c.bounceEasings = countBounceEasings(css)
  c.nonPsionicFonts = countNonPsionicFontsCss(css)
  return c
}

/** Count the measures in one TypeScript file. */
export function countTs(source, { tokenFile = false, relPath = "" } = {}) {
  const ts = stripTsComments(source)
  const c = emptyCounts()
  c.shadowClasses = count(ts, /(?<![\w-])shadow-(?:xs|sm|md|lg|xl|2xl|\[)/g)
  c.hexLiteralsTs = tokenFile ? 0 : count(ts, HEX_TS_RE)
  c.fontMonoClass = count(ts, /(?<![\w-])font-mono(?![\w-])/g)
  for (const m of ts.matchAll(/(?<![\w-])text-\[(\d*\.?\d+)px\]/g)) {
    if (Number.parseFloat(m[1]) < 12) c.smallFontSizes++
  }
  for (const m of ts.matchAll(/(?<![\w-])rounded(?:-[a-z]{1,2})?-\[(\d*\.?\d+)px\]/g)) {
    if (isOffScaleRadius(Number.parseFloat(m[1]))) c.offScaleRadii++
  }
  c.uppercaseClass = count(ts, /(?<![\w-])uppercase(?![\w-])/g)
  c.gradients = count(ts, GRADIENT_RE) + count(ts, /(?<![\w-])bg-gradient-to-[a-z]{1,2}(?![\w-])/g)
  c.spinners = count(ts, SPINNER_RE)
  c.emoji = count(ts, EMOJI_RE)
  c.badgeCalls = count(ts, /(?<![\w.])Badge\(/g)
  c.itemDescriptionCalls = count(ts, /(?<![\w.])ItemDescription\(/g)
  c.signInStrings = count(ts, SIGN_IN_RE)
  c.bounceEasings = countBounceEasings(ts)
  for (const m of ts.matchAll(ICON_SIZE_RE)) {
    const px = Number.parseInt(m[1], 10)
    if (px !== 14 && px !== 16 && px !== 20) c.offScaleIcons++
  }
  for (const m of ts.matchAll(HEADER_BLOCK_RE)) {
    const badges = (m[0].match(/(?<![\w.])Badge\(/g) || []).length
    if (badges > 1) c.headerMultipleBadges++
  }
  if (!relPath.includes("/showcase/") && !relPath.includes("/qwen4-viz/")) {
    c.multiMidDots = count(ts, MULTI_MID_DOT_RE)
  }
  if (!relPath.includes("/qwen4-viz/") && !relPath.includes("/surgery-viz/")) {
    for (const m of ts.matchAll(ALL_CAPS_UI_CALL_RE)) {
      if (ALL_CAPS_MULTI_WORD_RE.test(m[1])) c.allCapsUiStrings++
    }
  }
  c.retiredTerms = count(ts, RETIRED_TERMS_RE)
  c.nonPsionicFonts = count(ts, /(?:fonts\.googleapis\.com|fonts\.gstatic\.com|rsms\.me\/inter|@fontsource)/gi)
  for (const m of ts.matchAll(/(?:\bfontFamily|\bfontStack|font-family|\.font)\s*[:=]\s*(["'`][^"'`\n]+["'`])/g)) {
    if (BANNED_FONT_FAMILY_TOKEN_RE.test(m[1])) c.nonPsionicFonts++
  }
  return c
}

/** Count one file by extension. Unknown extensions count nothing. */
export function countFile(relPath, source) {
  const tokenFile = TOKEN_FILE_RE.test(relPath)
  if (relPath.endsWith(".css")) return countCss(source, { tokenFile })
  if (/\.tsx?$/.test(relPath)) return countTs(source, { tokenFile, relPath })
  return emptyCounts()
}

export function collectFiles(root, scanRoots = SCAN_ROOTS) {
  const out = []
  const walk = (dir) => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(full)
      } else if (/\.(?:css|tsx?)$/.test(e.name) && !SKIP_FILE_RE.test(e.name)) {
        out.push(path.relative(root, full).split(path.sep).join("/"))
      }
    }
  }
  for (const r of scanRoots) walk(path.join(root, r))
  return out
}

/** Run the lint. Returns totals and per-file counts. */
export function runLint(root = DEFAULT_ROOT, scanRoots = SCAN_ROOTS) {
  const totals = emptyCounts()
  const files = {}
  const relPaths = collectFiles(root, scanRoots)
  for (const rel of relPaths) {
    const counts = countFile(rel, fs.readFileSync(path.join(root, rel), "utf8"))
    for (const [id, n] of Object.entries(counts)) {
      if (n === 0) continue
      totals[id] += n
      ;(files[rel] ??= {})[id] = n
    }
  }
  return { fileCount: relPaths.length, totals, files }
}

/** Measures that rose above the baseline. A measure missing from the baseline can't fail. */
export function findRegressions(totals, baselineTotals) {
  const out = []
  for (const m of MEASURES) {
    const before = baselineTotals?.[m.id]
    if (typeof before !== "number") continue
    if (totals[m.id] > before) out.push({ id: m.id, label: m.label, baseline: before, now: totals[m.id] })
  }
  return out
}

export function renderTable(totals, baselineTotals) {
  const rows = MEASURES.map((m) => {
    const before = baselineTotals?.[m.id]
    const delta = typeof before === "number" ? totals[m.id] - before : null
    return [
      m.label,
      String(totals[m.id]),
      typeof before === "number" ? String(before) : "-",
      delta === null ? "-" : delta === 0 ? "0" : delta > 0 ? `+${delta}` : String(delta),
      m.target === null ? "code only" : String(m.target)
    ]
  })
  const head = ["Measure", "Now", "Baseline", "Change", "Target"]
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)))
  const line = (cells) => cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  ")
  return [line(head), widths.map((w) => "-".repeat(w)).join("  "), ...rows.map(line)].join("\n")
}

function parseArgs(argv) {
  const opts = { baseline: null, update: false, json: false, files: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--baseline") opts.baseline = argv[++i]
    else if (a === "--update") opts.update = true
    else if (a === "--json") opts.json = true
    else if (a === "--files") opts.files = argv[++i]
    else if (a === "--help" || a === "-h") opts.help = true
    else {
      process.stderr.write(`Unknown option: ${a}\n`)
      process.exit(2)
    }
  }
  return opts
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    process.stdout.write(
      "Usage: node scripts/design-lint.mjs [--baseline <file>] [--update] [--json] [--files <measure>]\n"
    )
    process.exit(0)
  }
  const baselinePath = path.resolve(DEFAULT_ROOT, opts.baseline ?? DEFAULT_BASELINE)
  const report = runLint(DEFAULT_ROOT)
  const baseline = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, "utf8")) : null

  if (opts.baseline && !baseline) {
    process.stderr.write(`Baseline not found: ${baselinePath}\n`)
    process.exit(2)
  }

  if (opts.files) {
    const hits = Object.entries(report.files)
      .filter(([, c]) => c[opts.files])
      .sort((a, b) => b[1][opts.files] - a[1][opts.files])
    for (const [file, c] of hits) process.stdout.write(`${String(c[opts.files]).padStart(5)}  ${file}\n`)
  } else if (opts.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n")
  } else {
    process.stdout.write(`Design lint: ${report.fileCount} files\n\n${renderTable(report.totals, baseline?.totals)}\n`)
  }

  if (opts.update) {
    const out = {
      note: "Written by scripts/design-lint.mjs --update. Counts may only fall.",
      scanRoots: SCAN_ROOTS,
      fileCount: report.fileCount,
      totals: report.totals
    }
    fs.mkdirSync(path.dirname(baselinePath), { recursive: true })
    fs.writeFileSync(baselinePath, JSON.stringify(out, null, 2) + "\n")
    process.stdout.write(`\nWrote ${path.relative(DEFAULT_ROOT, baselinePath)}\n`)
  } else if (opts.baseline) {
    const regressions = findRegressions(report.totals, baseline.totals)
    if (regressions.length > 0) {
      process.stderr.write("\nDesign lint failed. These measures rose above the baseline:\n")
      for (const r of regressions) {
        process.stderr.write(`  ${r.label}: ${r.baseline} -> ${r.now} (see --files ${r.id})\n`)
      }
      process.exit(1)
    }
  }
}
