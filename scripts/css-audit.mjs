#!/usr/bin/env node
/**
 * CSS audit: one source of truth per component.
 *
 * The Darklit sheets (`packages/ui/styles/darklit-*.css`) were added on top of
 * the older sheets. This script finds what is left of the older sheets that
 * nothing renders, finds selectors that two sheets both style, and checks the
 * import order of the stylesheet entry points.
 *
 * A selector is dead when a class, id or attribute it needs appears in no
 * source file under apps/ and packages/ (TypeScript, JavaScript, HTML and the
 * native shells). The search is a string search, so it also accepts template
 * pieces: `oa-row-${kind}` keeps every `.oa-row-*` class alive. Comments and
 * test files don't count: a test can name a class to assert it is gone, and a
 * comment can name the class it replaced. When in doubt the selector stays.
 *
 * Usage:
 *   node scripts/css-audit.mjs                 print the per-file table
 *   node scripts/css-audit.mjs --list <file>   list the dead rules of one sheet
 *   node scripts/css-audit.mjs --overlap       list selectors styled in two sheets
 *   node scripts/css-audit.mjs --fix <file...> delete the dead rules of those sheets
 *   node scripts/css-audit.mjs --shadowed      list declarations a Darklit rule always overrides
 *   node scripts/css-audit.mjs --fix-shadowed  delete those declarations
 *   node scripts/css-audit.mjs --check         fail on new dead CSS, new overlap,
 *                                              a token reset or a wrong import order
 *   node scripts/css-audit.mjs --update        rewrite the baseline
 *   node scripts/css-audit.mjs --json          print JSON
 */

import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_ROOT = path.resolve(__dirname, "..")
export const DEFAULT_BASELINE = "docs/audits/css-audit-baseline.json"

/** Directories that hold the audited sheets. */
export const SHEET_DIRS = ["packages/ui/styles", "apps/web/src/styles", "apps/web/src"]

/** Directories searched for class names, ids and attributes. */
export const SOURCE_ROOTS = ["apps", "packages"]

/**
 * Built code of the dependencies that write DOM attributes and classes of
 * their own: the effect/ui kit (`data-popup-open`, `data-starting-style`, ...).
 */
export const DEPENDENCY_ROOTS = ["packages/ui/node_modules/effect/dist/ui"]

const SOURCE_EXT = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".html", ".htm", ".swift", ".kt", ".rs"])
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", "target", ".git", ".turbo", "Pods", "DerivedData"])
const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/

/** Drop block comments and whole-line or trailing `//` comments. URLs in strings stay. */
const stripSourceComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[\s;{}(),])\/\/[^\n]*/g, "$1")

/**
 * Import tiers, in the order the entry points must import them. A sheet may
 * only be imported after every sheet of an earlier tier.
 */
export const TIERS = ["layers", "tokens", "reset", "primitives", "components", "shell"]
export const SHEET_TIER = {
  "layers.css": "layers",
  "fonts.css": "tokens",
  "variables-primitive.css": "tokens",
  "variables-semantic.css": "tokens",
  "variables-components.css": "tokens",
  "tailwind-utilities.css": "tokens",
  "color-themes.css": "tokens",
  "base.css": "reset",
  "globals.css": "reset",
  "components.css": "primitives",
  "darklit-primitives.css": "primitives",
  "arcade.css": "primitives",
  "library.css": "components",
  "ai-elements.css": "components",
  "oa-composer.css": "components",
  "voice-funnel.css": "components",
  "desktop-kit.css": "components",
  "ide-workbench.css": "components",
  "wallet.css": "components",
  "sidebar.css": "shell",
  "darklit-shell-nav.css": "shell",
  "app-shell.css": "shell",
  "darklit-thread.css": "shell",
  "darklit-shell.css": "shell",
  "desktop-chrome.css": "shell",
  "darklit-showcase.css": "shell",
  "darklit-docs.css": "shell",
  "darklit-status.css": "shell"
}
export const ENTRY_POINTS = ["packages/ui/styles/index.css", "packages/ui/styles/app.css", "packages/ui/styles/mobile.css"]

/** Custom properties only token sheets may declare. */
const TOKEN_PROP_RE = /^--(?:text|oa|color)-/
const TOKEN_SHEETS = new Set(
  Object.entries(SHEET_TIER)
    .filter(([, tier]) => tier === "tokens")
    .map(([file]) => file)
    .concat(["tokens-standalone.css"])
)

/** The one sheet that may clear a token namespace (`--text-*: initial`), before it declares the tokens. */
const WILDCARD_RESET_SHEET = "variables-semantic.css"

/** Attributes the browser or the platform sets. They are never dead. */
const NATIVE_ATTRS = new Set([
  "type", "disabled", "hidden", "open", "href", "role", "dir", "lang", "contenteditable", "tabindex", "readonly",
  "checked", "selected", "required", "multiple", "placeholder", "name", "value", "for", "title", "alt", "src",
  "draggable", "inert", "popover", "class", "id", "style", "target", "rel", "size", "rows", "cols", "span"
])

/**
 * Class prefixes written by a dependency, not by our source: the ProseMirror
 * editor, the code highlighter and the terminal.
 */
const EXTERNAL_CLASS_RE = /^(?:ProseMirror|pm-|cm-|hljs|shiki|token\b|xterm|katex|language-)/

// ---------------------------------------------------------------- CSS parsing

/**
 * Parse a stylesheet into a tree of rules. Each node has `start` and `end`
 * offsets into the text, a `prelude` (the selector or the at-rule head), its
 * child rules and its own declarations.
 */
export function parseCss(text) {
  const root = { type: "root", start: 0, end: text.length, children: [], decls: [] }
  const stack = [root]
  let i = 0
  let segStart = 0
  const n = text.length
  const skipString = (q) => {
    i++
    while (i < n && text[i] !== q) i += text[i] === "\\" ? 2 : 1
    i++
  }
  while (i < n) {
    const c = text[i]
    if (c === "/" && text[i + 1] === "*") {
      const e = text.indexOf("*/", i + 2)
      i = e === -1 ? n : e + 2
    } else if (c === '"' || c === "'") {
      skipString(c)
    } else if (c === "{") {
      const raw = text.slice(segStart, i)
      const lead = raw.length - raw.replace(/^(?:\s|\/\*[\s\S]*?\*\/)+/, "").length
      const prelude = stripComments(raw).trim()
      const node = {
        type: prelude.startsWith("@") ? "at" : "rule",
        prelude,
        start: segStart + lead,
        end: -1,
        children: [],
        decls: [],
        parent: stack[stack.length - 1]
      }
      stack[stack.length - 1].children.push(node)
      stack.push(node)
      i++
      segStart = i
    } else if (c === "}") {
      const node = stack.pop()
      pushDecl(text, segStart, i, node)
      node.end = i + 1
      i++
      segStart = i
    } else if (c === ";") {
      pushDecl(text, segStart, i, stack[stack.length - 1])
      i++
      segStart = i
    } else {
      i++
    }
  }
  return root
}

function pushDecl(text, from, to, node) {
  const raw = text.slice(from, to)
  const decl = stripComments(raw).trim()
  if (decl.length === 0) return
  const colon = decl.indexOf(":")
  if (colon === -1 || decl.startsWith("@")) return
  // The declaration starts after any comment or blank that precedes it.
  const lead = raw.length - raw.replace(/^(?:\s|\/\*[\s\S]*?\*\/)+/, "").length
  node.decls.push({
    prop: decl.slice(0, colon).trim(),
    value: decl.slice(colon + 1).trim(),
    start: from + lead,
    end: text[to] === ";" ? to + 1 : to
  })
}

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "")

/** Split on top-level commas, outside brackets and parentheses. */
export function splitSelectorList(prelude) {
  const out = []
  let depth = 0
  let cur = ""
  for (let i = 0; i < prelude.length; i++) {
    const c = prelude[i]
    if (c === "\\") {
      cur += c + (prelude[i + 1] ?? "")
      i++
      continue
    }
    if (c === "(" || c === "[") depth++
    else if (c === ")" || c === "]") depth--
    if (c === "," && depth === 0) {
      out.push(cur.trim())
      cur = ""
    } else cur += c
  }
  if (cur.trim().length > 0) out.push(cur.trim())
  return out
}

const AT_WITH_SELECTORS = /^@(?:media|supports|layer|container|scope|starting-style|document)\b/

// ------------------------------------------------------------ source scanning

function walk(dir, out, exts = SOURCE_EXT) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".") && entry.name !== ".storybook") continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out, exts)
    } else if (exts.has(path.extname(entry.name))) out.push(full)
  }
}

/**
 * Read every source file once and index it: whole words, whitespace-delimited
 * tokens (for class names with `:` or `[`), and the fixed pieces of templates.
 */
export function indexSources(root, roots = SOURCE_ROOTS) {
  const files = []
  for (const r of roots) walk(path.join(root, r), files)
  for (const r of DEPENDENCY_ROOTS) {
    try {
      walk(fs.realpathSync(path.join(root, r)), files)
    } catch {
      // The dependency is not installed: the audit is stricter without it.
    }
  }
  const words = new Set()
  const chunks = new Set()
  const prefixes = new Set()
  const suffixes = new Set()
  const cssRefs = new Set()
  const cssFiles = []
  for (const r of roots) walk(path.join(root, r), cssFiles, new Set([".css"]))
  for (const file of cssFiles) {
    for (const m of stripComments(fs.readFileSync(file, "utf8")).matchAll(/@import\s+(?:url\()?["']([^"']+\.css)["']/g)) cssRefs.add(path.basename(m[1]))
  }
  for (const file of files) {
    if (TEST_FILE_RE.test(path.relative(root, file).split(path.sep).join("/"))) continue
    let text
    try {
      const stat = fs.statSync(file)
      if (stat.size > 4_000_000) continue
      text = fs.readFileSync(file, "utf8")
    } catch {
      continue
    }
    if (!/\.html?$/.test(file)) text = stripSourceComments(text)
    for (const m of text.matchAll(/[A-Za-z0-9_-]+/g)) words.add(m[0])
    for (const m of text.matchAll(/([A-Za-z0-9_.-]+\.css)\b/g)) cssRefs.add(m[1])
    for (const m of text.matchAll(/[^\s"'`<>]+/g)) if (/[:[\]/.!%]/.test(m[0])) chunks.add(m[0])
    // `oa-row-${kind}` and `"oa-row-" + kind`: the fixed head of a built class.
    for (const m of text.matchAll(/([A-Za-z0-9_-]*[A-Za-z0-9_][-_]+)(?:\$\{|["'`]\s*\+)/g)) prefixes.add(m[1])
    // `${base}--active` and `base + "-title"`: the fixed tail of a built class.
    for (const m of text.matchAll(/(?:\}|\+\s*["'`])([-_]+[A-Za-z0-9_][A-Za-z0-9_-]*)/g)) suffixes.add(m[1])
  }
  return { words, chunks, prefixes: [...prefixes], suffixes: [...suffixes], cssRefs, fileCount: files.length }
}

const unescapeCss = (s) => s.replace(/\\([0-9a-fA-F]{1,6}\s?|.)/g, (_, c) => (/^[0-9a-fA-F]{2,6}\s?$/.test(c) ? String.fromCodePoint(parseInt(c, 16)) : c))

/** True when source can produce this class or id name. */
export function nameIsLive(index, rawName) {
  const name = unescapeCss(rawName)
  if (EXTERNAL_CLASS_RE.test(name)) return true
  if (index.words.has(name)) return true
  if (/[^A-Za-z0-9_-]/.test(name)) {
    if (index.chunks.has(name)) return true
    for (const chunk of index.chunks) if (chunk.includes(name)) return true
    return false
  }
  for (const p of index.prefixes) if (p.length >= 4 && name.length > p.length && name.startsWith(p)) return true
  for (const s of index.suffixes) if (s.length >= 4 && name.length > s.length && name.endsWith(s)) return true
  return false
}

function attrIsLive(index, body) {
  const m = /^\s*([A-Za-z0-9_-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?/.exec(body)
  if (!m) return true
  const name = m[1]
  const value = m[3] ?? m[4] ?? m[5]
  if (!NATIVE_ATTRS.has(name) && !name.startsWith("aria-")) {
    const camel = name.replace(/^data-/, "").replace(/-([a-z])/g, (_, c) => c.toUpperCase())
    if (!index.words.has(name) && !index.words.has(camel) && !nameIsLive(index, name)) return false
  }
  if (value !== undefined && m[2] === "=" && /^[A-Za-z0-9_-]+$/.test(value) && !/^\d+$/.test(value)) {
    if (!nameIsLive(index, value)) return false
  }
  return true
}

/**
 * True when source can produce an element this complex selector matches.
 * `:not(...)` never makes a selector dead. `:is`, `:where` and `:has` are live
 * when one of their alternatives is.
 */
export function selectorIsLive(index, selector) {
  let i = 0
  const n = selector.length
  while (i < n) {
    const c = selector[i]
    if (c === "\\") {
      i += 2
    } else if (c === "." || c === "#") {
      let j = i + 1
      while (j < n && (/[A-Za-z0-9_-]/.test(selector[j]) || selector[j] === "\\" || selector.charCodeAt(j) > 127)) j += selector[j] === "\\" ? 2 : 1
      const name = selector.slice(i + 1, j)
      if (name.length > 0 && !/^\d/.test(name) && !nameIsLive(index, name)) return false
      i = Math.max(j, i + 1)
    } else if (c === "[") {
      const e = matchClose(selector, i, "[", "]")
      if (!attrIsLive(index, selector.slice(i + 1, e))) return false
      i = e + 1
    } else if (c === ":") {
      const m = /^::?([A-Za-z-]+)\(/.exec(selector.slice(i))
      if (!m) {
        i++
        continue
      }
      const open = i + m[0].length - 1
      const e = matchClose(selector, open, "(", ")")
      const inner = selector.slice(open + 1, e)
      const fn = m[1]
      if (fn === "is" || fn === "where" || fn === "has" || fn === "host" || fn === "host-context" || fn === "slotted" || fn === "matches") {
        const alts = splitSelectorList(inner)
        if (alts.length > 0 && !alts.some((alt) => selectorIsLive(index, alt))) return false
      }
      i = e + 1
    } else i++
  }
  return true
}

function matchClose(s, open, a, b) {
  let depth = 0
  for (let i = open; i < s.length; i++) {
    if (s[i] === "\\") {
      i++
      continue
    }
    if (s[i] === '"' || s[i] === "'") {
      const q = s[i]
      i++
      while (i < s.length && s[i] !== q) i += s[i] === "\\" ? 2 : 1
      continue
    }
    if (s[i] === a) depth++
    else if (s[i] === b && --depth === 0) return i
  }
  return s.length - 1
}

// ------------------------------------------------------------------ the audit

const bytes = (s) => Buffer.byteLength(s, "utf8")

/** Whitespace-normalised selector, the key for the overlap report. */
const normalizeSelector = (s) => s.replace(/\s+/g, " ").replace(/\s*([>+~])\s*/g, " $1 ").trim()

/** The subject of a selector: the first class of its last compound. */
export function selectorSubject(selector) {
  const noFn = selector.replace(/::?[A-Za-z-]+\((?:[^()]|\([^()]*\))*\)/g, "")
  const last = (noFn.replace(/\[[^\]]*\]/g, "[]").split(/[\s>+~]+/).filter(Boolean).pop() ?? "").replace(/\[\]/g, "")
  const m = /\.((?:\\.|[A-Za-z0-9_-])+)/.exec(last)
  return m ? m[1] : null
}

/**
 * Audit one sheet. Returns its size, its style rules, the rules no source can
 * match (`dead`), and the dead selectors inside rules that stay (`deadSelectors`).
 */
export function auditSheet(text, index) {
  const root = parseCss(text)
  const dead = []
  const deadSelectors = []
  const selectors = []
  const tokenDecls = []
  const liveRules = []
  let ruleCount = 0
  const visit = (node, parentDead, context) => {
    for (const child of node.children) {
      if (child.type === "at") {
        if (AT_WITH_SELECTORS.test(child.prelude)) visit(child, parentDead, context.concat(child.prelude))
        else if (/^@theme\b/.test(child.prelude)) for (const d of child.decls) if (TOKEN_PROP_RE.test(d.prop)) tokenDecls.push({ prop: d.prop, selector: child.prelude })
        continue
      }
      ruleCount++
      const list = splitSelectorList(child.prelude)
      const live = list.map((sel) => selectorIsLive(index, sel))
      const allDead = live.every((l) => !l)
      for (const d of child.decls) if (TOKEN_PROP_RE.test(d.prop)) tokenDecls.push({ prop: d.prop, selector: child.prelude })
      if (!parentDead) {
        if (allDead) dead.push({ start: child.start, end: child.end, selector: child.prelude, bytes: bytes(text.slice(child.start, child.end)), context })
        else {
          list.forEach((sel, k) => {
            if (!live[k]) deadSelectors.push({ rule: child, selector: sel })
            else selectors.push({ selector: normalizeSelector(sel), subject: selectorSubject(sel), context: context.filter((c) => !c.startsWith("@layer")).join(" ") })
          })
          if (child.children.length === 0 && !(child.parent && child.parent.type === "rule")) {
            liveRules.push({
              node: child,
              selectors: list.filter((_, k) => live[k]).map(normalizeSelector),
              layer: context.filter((c) => c.startsWith("@layer")).map((c) => c.slice(6).trim()).join("."),
              context: context.filter((c) => !c.startsWith("@layer")).join(" ")
            })
          }
        }
      }
      visit(child, parentDead || allDead, context)
    }
  }
  visit(root, false, [])
  return { root, bytes: bytes(text), ruleCount, dead, deadSelectors, selectors, tokenDecls, liveRules }
}

/**
 * Delete the dead rules of a sheet and drop dead selectors from the lists of
 * rules that stay. At-rules and comments left with nothing in them go too.
 */
export function fixSheet(text, index) {
  const audit = auditSheet(text, index)
  const edits = audit.dead.map((d) => ({ start: commentStart(text, d.start, d.end), end: d.end, replacement: "" }))
  const byRule = new Map()
  for (const ds of audit.deadSelectors) {
    if (!byRule.has(ds.rule)) byRule.set(ds.rule, new Set())
    byRule.get(ds.rule).add(ds.selector)
  }
  for (const [rule, gone] of byRule) {
    const brace = text.indexOf("{", rule.start)
    const raw = text.slice(rule.start, brace)
    const kept = splitSelectorList(stripComments(raw)).filter((sel) => !gone.has(sel))
    const indent = /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", rule.start) + 1, rule.start + 1))?.[0] ?? ""
    edits.push({ start: rule.start, end: brace, replacement: kept.join(",\n" + indent) + " " })
  }
  edits.sort((a, b) => b.start - a.start)
  let out = text
  for (const e of edits) out = out.slice(0, e.start) + e.replacement + out.slice(e.end)
  return { text: tidy(out), deletedRules: audit.dead.length, prunedSelectors: audit.deadSelectors.length }
}

/**
 * A comment that sits on the lines right above a rule, with a blank line (or
 * a brace) on both sides of the pair, describes that rule alone. It goes with
 * the rule. Returns where the deletion starts.
 */
function commentStart(text, start, end) {
  const before = text.slice(0, start)
  const m = /\/\*(?:[^*]|\*(?!\/))*\*\/[ \t]*\n[ \t]*$/.exec(before)
  if (!m) return start
  const head = before.slice(0, m.index)
  const after = text.slice(end)
  const openBefore = /(?:^|\n[ \t]*\n|\{[ \t]*\n)[ \t]*$/.test(head)
  const openAfter = /^[ \t]*(?:\n[ \t]*\n|\n?[ \t]*\}|\n?$)/.test(after)
  return openBefore && openAfter ? m.index : start
}

/** Remove at-rule blocks with nothing left in them and collapse blank runs. */
function tidy(text) {
  let prev
  let out = text
  do {
    prev = out
    out = out.replace(/@(?:media|supports|container|layer)[^{};]*\{(?:\s|\/\*(?:[^*]|\*(?!\/))*\*\/)*\}/g, (m) => (/\/\*/.test(m) && !/@layer/.test(m) ? "" : m.startsWith("@layer") ? m : ""))
  } while (out !== prev)
  // A comment that headed only deleted rules: two comments in a row keep the last.
  out = out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n")
  return out
}

/** Longhands a shorthand sets. A later shorthand hides an earlier longhand. */
const SIDES = ["top", "right", "bottom", "left"]
const SHORTHANDS = {
  border: [...SIDES.flatMap((s) => [`border-${s}`, `border-${s}-width`, `border-${s}-style`, `border-${s}-color`]), "border-width", "border-style", "border-color"],
  "border-width": SIDES.map((s) => `border-${s}-width`),
  "border-style": SIDES.map((s) => `border-${s}-style`),
  "border-color": SIDES.map((s) => `border-${s}-color`),
  ...Object.fromEntries(SIDES.map((s) => [`border-${s}`, [`border-${s}-width`, `border-${s}-style`, `border-${s}-color`]])),
  padding: SIDES.map((s) => `padding-${s}`),
  margin: SIDES.map((s) => `margin-${s}`),
  inset: SIDES,
  "border-radius": ["border-top-left-radius", "border-top-right-radius", "border-bottom-left-radius", "border-bottom-right-radius"],
  background: ["background-color", "background-image", "background-position", "background-size", "background-repeat", "background-attachment", "background-origin", "background-clip"],
  font: ["font-size", "font-weight", "font-family", "font-style", "line-height", "font-variant", "font-stretch"],
  flex: ["flex-grow", "flex-shrink", "flex-basis"],
  gap: ["row-gap", "column-gap"],
  overflow: ["overflow-x", "overflow-y"],
  outline: ["outline-width", "outline-style", "outline-color"],
  transition: ["transition-property", "transition-duration", "transition-timing-function", "transition-delay"],
  animation: ["animation-name", "animation-duration", "animation-timing-function", "animation-delay", "animation-iteration-count", "animation-direction", "animation-fill-mode", "animation-play-state"],
  "place-items": ["align-items", "justify-items"],
  "place-content": ["align-content", "justify-content"],
  "text-decoration": ["text-decoration-line", "text-decoration-style", "text-decoration-color", "text-decoration-thickness"]
}
const covers = (laterProp, earlierProp) => laterProp === earlierProp || (SHORTHANDS[laterProp]?.includes(earlierProp) ?? false)
const isImportant = (value) => /!important\s*$/.test(value)

/** Layer order from layers.css. A later layer wins. Rules in no layer win over every layer. */
export function readLayerOrder(root) {
  const text = stripComments(fs.readFileSync(path.join(root, "packages/ui/styles/layers.css"), "utf8"))
  const m = /@layer\s+([^;{]+);/.exec(text)
  return m ? m[1].split(",").map((l) => l.trim()) : []
}

/** Sheets each entry point imports, in order, by file name. */
export function readEntryImports(root) {
  const out = {}
  for (const entry of ENTRY_POINTS) {
    const abs = path.join(root, entry)
    if (!fs.existsSync(abs)) continue
    out[entry] = [...stripComments(fs.readFileSync(abs, "utf8")).matchAll(/@import\s+"\.\/([^"]+)"/g)].map((m) => m[1])
  }
  return out
}

/** Split a complex selector into what precedes its last compound and that compound. */
export function splitLastCompound(selector) {
  let depth = 0
  let cut = 0
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i]
    if (c === "\\") i++
    else if (c === "(" || c === "[") depth++
    else if (c === ")" || c === "]") depth--
    else if (depth === 0 && (c === " " || c === ">" || c === "+" || c === "~")) cut = i + 1
  }
  return { ancestors: selector.slice(0, cut).trim(), compound: selector.slice(cut).trim() }
}

/** The simple selectors of one compound: `a.b[c]:hover::after` gives `a`, `.b`, `[c]`, `:hover`, `::after`. */
export function simpleSelectors(compound) {
  const out = []
  let i = 0
  let cur = ""
  const flush = () => {
    if (cur.length > 0) out.push(cur)
    cur = ""
  }
  while (i < compound.length) {
    const c = compound[i]
    if (c === "\\") {
      cur += c + (compound[i + 1] ?? "")
      i += 2
    } else if (c === "[" || c === "(") {
      const e = matchClose(compound, i, c, c === "[" ? "]" : ")")
      if (c === "[") flush()
      cur += compound.slice(i, e + 1)
      i = e + 1
      if (c === "[") flush()
    } else if (c === "." || c === "#" || c === ":") {
      if (!(c === ":" && cur === ":")) flush()
      cur += c
      i++
    } else {
      cur += c
      i++
    }
  }
  flush()
  return out
}

/** True when every element `narrow` matches is also matched by `wide`. A textual, one-way test. */
export function refines(narrow, wide) {
  if (narrow === wide) return true
  const n = splitLastCompound(narrow)
  const w = splitLastCompound(wide)
  if (w.ancestors !== "" && w.ancestors !== n.ancestors) return false
  const ns = simpleSelectors(n.compound)
  const ws = simpleSelectors(w.compound)
  const pe = (list) => list.filter((x) => x.startsWith("::")).join("")
  if (pe(ns) !== pe(ws)) return false
  return ws.every((x) => ns.includes(x))
}

/**
 * Declarations in an older sheet that a Darklit rule always overrides, so they
 * never win and deleting them changes nothing. Two cases:
 *
 * 1. The Darklit rule has the same selector, sits in the same layer and its
 *    sheet is imported later by every entry point.
 * 2. The Darklit rule sits in a later layer and matches every element the
 *    older rule matches (same selector, or the older one only adds to it).
 *    A later layer wins whatever the specificity or media query.
 *
 * The Darklit rule must set the same property, or a shorthand of it.
 */
export function findShadowed(root, sheets) {
  const layerOrder = readLayerOrder(root)
  const entries = readEntryImports(root)
  const rank = (layer) => (layer === "" ? Infinity : layerOrder.indexOf(layer))
  // Darklit rules outside any media query, keyed by the subject of their selector.
  const darklit = new Map()
  for (const [file, audit] of Object.entries(sheets)) {
    if (!isDarklit(file)) continue
    for (const rule of audit.liveRules) {
      for (const sel of rule.selectors) {
        const key = splitLastCompound(sel).compound.replace(/::?[A-Za-z-]+\((?:[^()]|\([^()]*\))*\)|::?[A-Za-z-]+/g, "").match(/\.(?:\\.|[A-Za-z0-9_-])+|\[[^\]]*\]/)?.[0] ?? sel
        if (!darklit.has(key)) darklit.set(key, [])
        darklit.get(key).push({ file: path.basename(file), rule, sel })
      }
    }
  }
  /** "later" when the Darklit layer is later in every entry, "same" when only source order decides. */
  const relation = (dFile, dLayer, lFile, lLayer) => {
    let seen = 0
    let result = "later"
    for (const list of Object.values(entries)) {
      const li = list.indexOf(lFile)
      if (li === -1) continue
      const di = list.indexOf(dFile)
      if (di === -1) return null
      seen++
      if (rank(dLayer) < rank(lLayer)) return null
      if (rank(dLayer) === rank(lLayer)) {
        if (di < li) return null
        result = "same"
      }
    }
    return seen > 0 ? result : null
  }
  const out = []
  for (const [file, audit] of Object.entries(sheets)) {
    if (isDarklit(file) || !file.startsWith("packages/ui/styles/")) continue
    const lFile = path.basename(file)
    for (const rule of audit.liveRules) {
      const twins = rule.selectors.map((sel) => {
        const found = []
        for (const list of darklit.values()) {
          for (const d of list) {
            const rel = relation(d.file, d.rule.layer, lFile, rule.layer)
            if (rel === null) continue
            if (rel === "later" ? d.rule.context === "" && refines(sel, d.sel) : d.sel === sel && d.rule.context === rule.context) found.push(d)
          }
        }
        return found
      })
      if (twins.length === 0 || twins.some((t) => t.length === 0)) continue
      for (const decl of rule.node.decls) {
        const hidden = twins.every((list) => list.some((d) => d.rule.node.decls.some((dd) => covers(dd.prop, decl.prop) && (isImportant(dd.value) || !isImportant(decl.value)))))
        if (hidden) out.push({ file, selector: rule.node.prelude.replace(/\s+/g, " "), rule: rule.node, decl, by: [...new Set(twins.flat().map((d) => d.file))] })
      }
    }
  }
  return out
}

/** Delete the shadowed declarations of one sheet, and a rule left with none. */
export function fixShadowed(text, shadowed) {
  const edits = []
  const byRule = new Map()
  for (const s of shadowed) {
    if (!byRule.has(s.rule)) byRule.set(s.rule, [])
    byRule.get(s.rule).push(s.decl)
  }
  for (const [rule, decls] of byRule) {
    if (decls.length === rule.decls.length) edits.push({ start: rule.start, end: rule.end })
    else for (const d of decls) {
      // Take the whole line when the declaration is alone on it.
      const lineStart = text.lastIndexOf("\n", d.start - 1) + 1
      const lineEnd = text.indexOf("\n", d.end)
      const alone = text.slice(lineStart, d.start).trim() === "" && text.slice(d.end, lineEnd).trim() === ""
      edits.push(alone ? { start: lineStart, end: lineEnd + 1 } : { start: d.start, end: d.end })
    }
  }
  edits.sort((a, b) => b.start - a.start)
  let out = text
  for (const e of edits) out = out.slice(0, e.start) + out.slice(e.end)
  return tidy(out)
}

export function listSheets(root) {
  const out = []
  for (const dir of SHEET_DIRS) {
    const abs = path.join(root, dir)
    if (!fs.existsSync(abs)) continue
    for (const name of fs.readdirSync(abs).sort()) if (name.endsWith(".css")) out.push(path.posix.join(dir, name))
  }
  return out
}

const isDarklit = (file) => path.basename(file).startsWith("darklit-")

/** Import order of each entry point: every sheet has a tier and tiers never go back. */
export function checkImportOrder(root) {
  const problems = []
  for (const entry of ENTRY_POINTS) {
    const abs = path.join(root, entry)
    if (!fs.existsSync(abs)) continue
    let rank = 0
    let prevName = ""
    for (const m of stripComments(fs.readFileSync(abs, "utf8")).matchAll(/@import\s+"\.\/([^"]+)"/g)) {
      const tier = SHEET_TIER[m[1]]
      if (tier === undefined) {
        problems.push(`${entry}: ${m[1]} has no tier in scripts/css-audit.mjs`)
        continue
      }
      const r = TIERS.indexOf(tier)
      if (r < rank) problems.push(`${entry}: ${m[1]} (${tier}) is imported after ${prevName} (${TIERS[rank]})`)
      else {
        rank = r
        prevName = m[1]
      }
    }
  }
  return problems
}

export function runAudit(root = DEFAULT_ROOT) {
  const index = indexSources(root)
  const sheets = {}
  for (const file of listSheets(root)) {
    const text = fs.readFileSync(path.join(root, file), "utf8")
    sheets[file] = auditSheet(text, index)
  }
  // Selectors that a Darklit sheet and an older sheet both style.
  const bySelector = new Map()
  for (const [file, audit] of Object.entries(sheets)) {
    for (const s of audit.selectors) {
      if (s.subject === null) continue
      const key = `${s.selector}`
      if (!bySelector.has(key)) bySelector.set(key, new Set())
      bySelector.get(key).add(file)
    }
  }
  const overlap = []
  for (const [selector, files] of bySelector) {
    const list = [...files]
    if (list.some(isDarklit) && list.some((f) => !isDarklit(f))) overlap.push({ selector, files: list.sort() })
  }
  overlap.sort((a, b) => a.selector.localeCompare(b.selector))
  // A token sheet declares a token once. Any later sheet that declares the
  // same name again resets it, and so does a wildcard reset (`--text-*: initial`)
  // anywhere but the first token sheet.
  const tokenNames = new Set()
  for (const [file, audit] of Object.entries(sheets)) {
    if (TOKEN_SHEETS.has(path.basename(file))) for (const d of audit.tokenDecls) tokenNames.add(d.prop)
  }
  const tokenResets = []
  for (const [file, audit] of Object.entries(sheets)) {
    const name = path.basename(file)
    for (const d of audit.tokenDecls) {
      const wildcard = d.prop.includes("*")
      if (wildcard ? name !== WILDCARD_RESET_SHEET : !TOKEN_SHEETS.has(name) && tokenNames.has(d.prop)) {
        tokenResets.push({ file, prop: d.prop, selector: d.selector.replace(/\s+/g, " ") })
      }
    }
  }
  // Sheets that no stylesheet imports and no source file loads (excluding standalone package.json exports).
  const STANDALONE_EXPORTS = new Set(["packages/ui/styles/tokens-standalone.css", "packages/ui/styles/mobile.css"])
  const orphans = Object.keys(sheets).filter((file) => !STANDALONE_EXPORTS.has(file) && !index.cssRefs.has(path.basename(file)))
  const shadowed = findShadowed(root, sheets)
  return { index, sheets, overlap, tokenResets, orphans, shadowed, importOrder: checkImportOrder(root) }
}

function summarize(result) {
  const files = {}
  for (const [file, a] of Object.entries(result.sheets)) {
    files[file] = {
      bytes: a.bytes,
      rules: a.ruleCount,
      deadRules: a.dead.length,
      deadBytes: a.dead.reduce((s, d) => s + d.bytes, 0),
      deadSelectors: a.deadSelectors.length
    }
  }
  return {
    files,
    overlap: result.overlap.map((o) => o.selector),
    tokenResets: [...new Set(result.tokenResets.map((t) => `${t.file}: ${t.prop} in ${t.selector}`))].sort(),
    orphans: result.orphans,
    shadowed: result.shadowed.length,
    importOrder: result.importOrder
  }
}

function printTable(summary) {
  const rows = Object.entries(summary.files)
  const pad = (s, w) => String(s).padStart(w)
  process.stdout.write(`${"sheet".padEnd(46)}${pad("bytes", 9)}${pad("rules", 7)}${pad("dead", 6)}${pad("dead B", 8)}${pad("dead sel", 9)}\n`)
  let tb = 0
  let td = 0
  let tdb = 0
  for (const [file, f] of rows) {
    tb += f.bytes
    td += f.deadRules
    tdb += f.deadBytes
    process.stdout.write(`${file.padEnd(46)}${pad(f.bytes, 9)}${pad(f.rules, 7)}${pad(f.deadRules, 6)}${pad(f.deadBytes, 8)}${pad(f.deadSelectors, 9)}\n`)
  }
  process.stdout.write(`${"total".padEnd(46)}${pad(tb, 9)}${pad("", 7)}${pad(td, 6)}${pad(tdb, 8)}\n`)
  process.stdout.write(`\nSelectors styled in a Darklit sheet and an older sheet: ${summary.overlap.length}\n`)
  process.stdout.write(`Tokens declared again after the token sheets: ${summary.tokenResets.length}\n`)
  process.stdout.write(`Declarations a Darklit rule always overrides: ${summary.shadowed}\n`)
  process.stdout.write(`Sheets nothing imports: ${summary.orphans.length}${summary.orphans.length ? " (" + summary.orphans.join(", ") + ")" : ""}\n`)
  process.stdout.write(`Import order problems: ${summary.importOrder.length}\n`)
  for (const p of summary.importOrder) process.stdout.write(`  ${p}\n`)
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const argv = process.argv.slice(2)
  const has = (flag) => argv.includes(flag)
  const root = DEFAULT_ROOT
  if (has("--help") || has("-h")) {
    process.stdout.write("Usage: node scripts/css-audit.mjs [--list <file>] [--overlap] [--fix <file...>] [--check] [--update] [--json]\n")
    process.exit(0)
  }
  if (has("--fix")) {
    const targets = argv.slice(argv.indexOf("--fix") + 1).filter((a) => !a.startsWith("--"))
    const index = indexSources(root)
    for (const file of targets) {
      const abs = path.resolve(root, file)
      const before = fs.readFileSync(abs, "utf8")
      const fixed = fixSheet(before, index)
      fs.writeFileSync(abs, fixed.text)
      process.stdout.write(`${file}: ${bytes(before)} -> ${bytes(fixed.text)} bytes, ${fixed.deletedRules} rules deleted, ${fixed.prunedSelectors} selectors pruned\n`)
    }
    process.exit(0)
  }
  const result = runAudit(root)
  const summary = summarize(result)
  if (has("--list")) {
    const want = argv[argv.indexOf("--list") + 1]
    for (const [file, a] of Object.entries(result.sheets)) {
      if (want && !file.endsWith(want)) continue
      for (const d of a.dead) process.stdout.write(`${file}\t${d.bytes}\t${d.selector.replace(/\s+/g, " ")}\n`)
      for (const d of a.deadSelectors) process.stdout.write(`${file}\tsel\t${d.selector.replace(/\s+/g, " ")}\n`)
    }
  } else if (has("--shadowed")) {
    for (const sh of result.shadowed) process.stdout.write(`${path.basename(sh.file)}\t${sh.selector}\t${sh.decl.prop}: ${sh.decl.value.replace(/\s+/g, " ")}\t<- ${sh.by.join(", ")}\n`)
  } else if (has("--fix-shadowed")) {
    const byFile = new Map()
    for (const sh of result.shadowed) {
      if (!byFile.has(sh.file)) byFile.set(sh.file, [])
      byFile.get(sh.file).push(sh)
    }
    for (const [file, list] of byFile) {
      const abs = path.join(root, file)
      const before = fs.readFileSync(abs, "utf8")
      const after = fixShadowed(before, list)
      fs.writeFileSync(abs, after)
      process.stdout.write(`${file}: ${bytes(before)} -> ${bytes(after)} bytes, ${list.length} declarations deleted\n`)
    }
  } else if (has("--overlap")) {
    for (const o of result.overlap) process.stdout.write(`${o.selector}\t${o.files.map((f) => path.basename(f)).join(", ")}\n`)
  } else if (has("--resets")) {
    for (const t of summary.tokenResets) process.stdout.write(`${t}\n`)
  } else if (has("--json")) {
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n")
  } else if (has("--update")) {
    fs.writeFileSync(path.join(root, DEFAULT_BASELINE), JSON.stringify(summary, null, 2) + "\n")
    process.stdout.write(`Wrote ${DEFAULT_BASELINE}\n`)
  } else if (has("--check")) {
    const baseline = JSON.parse(fs.readFileSync(path.join(root, DEFAULT_BASELINE), "utf8"))
    const failures = []
    for (const [file, f] of Object.entries(summary.files)) {
      const b = baseline.files[file] ?? { deadRules: 0, deadSelectors: 0 }
      if (f.deadRules > b.deadRules) failures.push(`${file}: ${f.deadRules} dead rules (baseline ${b.deadRules}). Run: node scripts/css-audit.mjs --list ${path.basename(file)}`)
      if (f.deadSelectors > b.deadSelectors) failures.push(`${file}: ${f.deadSelectors} dead selectors (baseline ${b.deadSelectors})`)
    }
    const knownOverlap = new Set(baseline.overlap)
    for (const o of summary.overlap) if (!knownOverlap.has(o)) failures.push(`"${o}" is styled in a Darklit sheet and an older sheet. Keep one.`)
    const knownResets = new Set(baseline.tokenResets)
    for (const t of summary.tokenResets) if (!knownResets.has(t)) failures.push(`Token declared again after the token sheets: ${t}`)
    for (const p of summary.importOrder) failures.push(`Import order: ${p}`)
    if (summary.shadowed > (baseline.shadowed ?? 0)) failures.push(`${summary.shadowed} declarations in older sheets are always overridden by a Darklit rule (baseline ${baseline.shadowed ?? 0}). Run: node scripts/css-audit.mjs --shadowed`)
    for (const o of summary.orphans) failures.push(`${o} is imported by nothing. Import it from an entry point or delete it.`)
    if (failures.length > 0) {
      process.stderr.write(`css-audit: ${failures.length} problem(s)\n${failures.map((f) => `  ${f}`).join("\n")}\n`)
      process.exit(1)
    }
    process.stdout.write("css-audit: ok\n")
  } else printTable(summary)
}
