import assert from "node:assert/strict"
import { test } from "node:test"
import {
  auditSheet,
  fixSheet,
  nameIsLive,
  parseCss,
  refines,
  simpleSelectors,
  selectorIsLive,
  selectorSubject,
  splitSelectorList
} from "../css-audit.mjs"

const index = {
  words: new Set(["oa-row", "oa-row-main", "data-state", "open", "oa-btn", "data-slot", "sidebar"]),
  chunks: new Set(["md:flex"]),
  prefixes: ["oa-ring-"],
  suffixes: ["--active"],
  cssRefs: new Set()
}

test("parseCss reads nested at-rules, comments and strings", () => {
  const root = parseCss(`@layer a { /* x { */ .a { color: red; content: "}"; } @media (min-width: 1px) { .b, .c { top: 0 } } }`)
  const layer = root.children[0]
  assert.equal(layer.type, "at")
  assert.equal(layer.children[0].prelude, ".a")
  assert.deepEqual(layer.children[0].decls.map((d) => d.prop), ["color", "content"])
  assert.equal(layer.children[1].children[0].prelude, ".b, .c")
})

test("splitSelectorList keeps commas inside :is() and attributes", () => {
  assert.deepEqual(splitSelectorList(`.a:is(.b, .c), [data-x="1,2"] .d`), [".a:is(.b, .c)", `[data-x="1,2"] .d`])
})

test("a class is live when source names it or builds it from a template", () => {
  assert.equal(nameIsLive(index, "oa-row"), true)
  assert.equal(nameIsLive(index, "oa-ring-working"), true)
  assert.equal(nameIsLive(index, "oa-tab--active"), true)
  assert.equal(nameIsLive(index, "md\\:flex"), true)
  assert.equal(nameIsLive(index, "oa-app-user-bubble"), false)
})

test("a selector is dead when one class it needs is never produced", () => {
  assert.equal(selectorIsLive(index, ".oa-row .oa-row-main"), true)
  assert.equal(selectorIsLive(index, ".oa-row .oa-gone"), false)
  assert.equal(selectorIsLive(index, ".oa-row:not(.oa-gone)"), true)
  assert.equal(selectorIsLive(index, ".oa-row:is(.oa-gone, .oa-btn)"), true)
  assert.equal(selectorIsLive(index, ".oa-row:is(.oa-gone, .oa-gone-too)"), false)
  assert.equal(selectorIsLive(index, `[data-slot="sidebar"]`), true)
  assert.equal(selectorIsLive(index, `[data-slot="bubble"]`), false)
  assert.equal(selectorIsLive(index, `[data-state="open"]`), true)
  assert.equal(selectorIsLive(index, "button:hover, html"), true)
})

test("selectorSubject is the first class of the last compound", () => {
  assert.equal(selectorSubject(".a .b.c:hover"), "b")
  assert.equal(selectorSubject(".a > [data-x]"), null)
})

test("auditSheet reports dead rules and dead selectors with byte counts", () => {
  const css = `.oa-row { top: 0 }\n.oa-gone { top: 0 }\n.oa-btn, .oa-gone { left: 0 }\n`
  const audit = auditSheet(css, index)
  assert.equal(audit.ruleCount, 3)
  assert.deepEqual(audit.dead.map((d) => [d.selector, d.bytes]), [[".oa-gone", 19]])
  assert.deepEqual(audit.deadSelectors.map((d) => d.selector), [".oa-gone"])
})

test("fixSheet deletes dead rules, prunes selector lists and drops empty blocks", () => {
  const css = `@layer x {\n.oa-row { top: 0 }\n.oa-gone { top: 0 }\n@media (min-width: 1px) {\n  .oa-gone { top: 1px }\n}\n.oa-btn,\n.oa-gone { left: 0 }\n}\n`
  const fixed = fixSheet(css, index)
  assert.equal(fixed.deletedRules, 2)
  assert.equal(fixed.prunedSelectors, 1)
  assert.equal(fixed.text, `@layer x {\n.oa-row { top: 0 }\n\n.oa-btn { left: 0 }\n}\n`)
})

test("refines: the narrow selector only adds to the wide one", () => {
  assert.deepEqual(simpleSelectors(`button.a[data-x="1"]:not(.b):hover::after`), ["button", ".a", `[data-x="1"]`, ":not(.b)", ":hover", "::after"])
  assert.equal(refines(".a", ".a"), true)
  assert.equal(refines(".a:hover", ".a"), true)
  assert.equal(refines(`.shell .a[data-x="1"]`, ".a"), true)
  assert.equal(refines(".a", ".a:hover"), false)
  assert.equal(refines(".a::after", ".a"), false)
  assert.equal(refines(".a-b", ".a"), false)
  assert.equal(refines(".x .a", ".y .a"), false)
})
