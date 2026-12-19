import { describe, expect } from "vitest"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  filterAndSortCommandItems,
  navigateCommandSelection,
  resolveActiveCommandValue,
  type CommandItem
} from "../src/Command.ts"
import { commandScore } from "../src/commandScore.ts"
import {
  CONNECTOR_TREE_MAX_CHILDREN,
  CONNECTOR_TREE_MAX_LEVELS,
  CONNECTOR_TREE_MAX_ROOTS,
  connectorTreeRows,
  limitConnectorTree,
  type ConnectorTreeNode
} from "../src/ConnectorTree.ts"
import { countWords, withinWordBudget } from "../src/WordBudget.ts"

const wordToken = gen.string({ minLength: 1, maxLength: 10, charset: "alphanumeric" })

describe("packages/ui pure state & Darklit invariants PBT (@anomaly/tear/pbt/vitest)", () => {
  propTest(
    "commandScore is bounded in [0, 1], finite, and exact match returns 1",
    property(wordToken, gen.string({ minLength: 0, maxLength: 12 }), (target, query, cx) => {
      const exact = commandScore(target, target)
      const score = commandScore(target, query)
      cx.collect(score === 0 ? "miss" : score === 1 ? "exact" : "partial")
      expect(exact).toBe(1)
      expect(Number.isFinite(score)).toBe(true)
      expect(score).toBeGreaterThanOrEqual(0)
      expect(score).toBeLessThanOrEqual(1)
    })
  )

  propTest(
    "filterAndSortCommandItems + resolveActiveCommandValue + navigateCommandSelection never select a disabled item",
    property(
      gen.array(
        gen.record({
          idx: gen.int({ min: 0, max: 20 }),
          label: gen.constantFrom("New chat", "Open file", "Run tests", "Switch model", "Clear history"),
          disabled: gen.bool()
        }),
        { minLength: 0, maxLength: 10 }
      ),
      gen.constantFrom("", "new", "file", "run", "zzz"),
      gen.constantFrom("ArrowDown", "ArrowUp", "Home", "End"),
      (rawItems, query, key, cx) => {
        const items: CommandItem[] = rawItems.map((r, i) => ({
          value: `item_${i}_${r.idx}`,
          label: r.label,
          disabled: r.disabled
        }))
        const filtered = filterAndSortCommandItems({ items, query })
        expect(filtered.count).toBe(filtered.items.length)

        const enabledValues = new Set(
          filtered.items.filter((s) => !s.item.disabled).map((s) => s.item.value)
        )
        const resolved = resolveActiveCommandValue(filtered.items, null)
        cx.collect(enabledValues.size === 0 ? "none-enabled" : "enabled")
        if (enabledValues.size === 0) {
          expect(resolved).toBeNull()
        } else {
          expect(resolved).not.toBeNull()
          expect(enabledValues.has(resolved!)).toBe(true)
        }

        const nav = navigateCommandSelection({
          items: filtered.items,
          activeValue: resolved,
          key,
          loop: true
        })
        if (nav && nav.kind === "highlight" && nav.value !== null) {
          expect(enabledValues.has(nav.value)).toBe(true)
        }
      }
    )
  )

  propTest(
    "limitConnectorTree enforces <= 5 roots, <= 6 children per level, and <= 3 levels",
    property(
      gen.int({ min: 0, max: 8 }),
      gen.int({ min: 0, max: 8 }),
      gen.int({ min: 0, max: 4 }),
      (rootCount, childCount, leafCount, cx) => {
        const tree: ConnectorTreeNode[] = Array.from({ length: rootCount }, (_, r) => ({
          id: `r_${r}`,
          label: `Root ${r}`,
          children: Array.from({ length: childCount }, (_, c) => ({
            id: `r_${r}_c_${c}`,
            label: `Branch ${c}`,
            children: Array.from({ length: leafCount }, (_, l) => ({
              id: `r_${r}_c_${c}_l_${l}`,
              label: `Leaf ${l}`,
              children: [{ id: `too_deep_${r}_${c}_${l}`, label: "Deep" }]
            }))
          }))
        }))
        const limited = limitConnectorTree(tree)
        cx.collect(rootCount > CONNECTOR_TREE_MAX_ROOTS ? "clamped-roots" : "within-roots")
        expect(limited.length).toBeLessThanOrEqual(CONNECTOR_TREE_MAX_ROOTS)
        for (const r of limited) {
          expect((r.children ?? []).length).toBeLessThanOrEqual(CONNECTOR_TREE_MAX_CHILDREN)
          for (const b of r.children ?? []) {
            expect((b.children ?? []).length).toBeLessThanOrEqual(CONNECTOR_TREE_MAX_CHILDREN)
            for (const l of b.children ?? []) {
              expect(l.children).toBeUndefined()
            }
          }
        }
        const openPath = limited[0] ? [limited[0].id] : []
        const rows = connectorTreeRows(limited, openPath)
        for (const row of rows) {
          expect(row.level).toBeLessThanOrEqual(CONNECTOR_TREE_MAX_LEVELS)
        }
      }
    )
  )

  propTest(
    "countWords and withinWordBudget are non-negative, ignore bare punctuation, and monotonic under join",
    property(
      gen.array(wordToken, { minLength: 0, maxLength: 6 }),
      gen.int({ min: 0, max: 8 }),
      (words, budget, cx) => {
        const joined = words.join(" ")
        const count = countWords(joined)
        cx.collect(count <= budget ? "within" : "over")
        expect(count).toBe(words.length)
        expect(withinWordBudget(joined, budget)).toBe(count <= budget)
        expect(countWords("... --- /// !!!")).toBe(0)
      }
    )
  )
})
