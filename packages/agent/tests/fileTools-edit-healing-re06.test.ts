import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { FileStateCache } from "../src/tools/fileStateCache.ts"
import {
  buildPostEditDiffSnippet,
  computeTrigramDiceSimilarity,
  detectIndentationMismatch,
  editTool,
  FILE_MUTATION_NOTE,
  findBestTrigramDiceWindow,
  MAX_BATCH_READ_PATHS,
  missHint,
  readTool,
  unescapeHtmlEntities,
  writeTool
} from "../src/tools/workspace/fileTools.ts"
import { computeLineHash } from "../src/tools/workspace/hashline.ts"
import { createWorkspaceTools } from "../src/tools/workspaceTools.ts"

const tempDirs: Array<string> = []

function makeTempWorkspace(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe("RE-06 (#14905) — 3-Gram Dice Hints, HTML-Entity Self-Healing, FILE_MUTATION_NOTE & Batch Read", () => {
  it("emits O(N) 3-gram Sørensen–Dice 'Did you mean lines X–Y?' hints + tab-vs-space diagnostics on edit misses", async () => {
    const ws = makeTempWorkspace("oa-re06-dice-")
    const target = path.join(ws, "pricing.ts")
    const sourceLines = [
      "export interface OrderItem {",
      "  readonly sku: string",
      "  readonly unitCents: number",
      "  readonly qty: number",
      "}",
      "",
      "export function computeSubtotalCents(items: ReadonlyArray<OrderItem>): number {",
      "  let subtotal = 0",
      "  for (const item of items) {",
      "    subtotal += item.unitCents * item.qty",
      "  }",
      "  return subtotal",
      "}",
      ""
    ]
    fs.writeFileSync(target, sourceLines.join("\n"), "utf8")

    const cache = new FileStateCache()
    const ctx = { cwd: ws, sessionId: "re06-dice", agentId: "main", fileStateCache: cache }

    await Effect.runPromise(readTool.executeRaw(JSON.stringify({ filePath: "pricing.ts" }), ctx))

    // 1. Single-token typo in `oldString` (`item.priceCents` instead of `item.unitCents`)
    const missRes = await Effect.runPromise(
      editTool.executeRaw(
        JSON.stringify({
          filePath: "pricing.ts",
          oldString: [
            "  for (const item of items) {",
            "    subtotal += item.priceCents * item.qty",
            "  }"
          ].join("\n"),
          newString: [
            "  for (const item of items) {",
            "    subtotal += Math.max(0, item.unitCents) * item.qty",
            "  }"
          ].join("\n")
        }),
        ctx
      )
    )
    expect(missRes.ok).toBe(false)
    expect(missRes.content).toContain("Did you mean lines 9–11?")
    expect(missRes.content).toContain("Closest match at lines 9-11 (similarity ")
    expect(missRes.content).toContain("[anchors 9#")
    expect(missRes.content).toContain("  10 |     subtotal += item.unitCents * item.qty")
    // File on disk must remain 100% untouched on deterministic miss
    expect(fs.readFileSync(target, "utf8")).toBe(sourceLines.join("\n"))

    // 2. Tab-vs-space indentation mismatch diagnostics (spaces in oldString vs tabs in file, and vice versa)
    const goFile = path.join(ws, "handler.go")
    const tabIndentedGo = [
      "package main",
      "",
      "func add(a int, b int) int {",
      "\tsum := a + b",
      "\treturn sum",
      "}",
      ""
    ].join("\n")
    fs.writeFileSync(goFile, tabIndentedGo, "utf8")
    await Effect.runPromise(readTool.executeRaw(JSON.stringify({ filePath: "handler.go" }), ctx))

    const spaceVsTabMiss = await Effect.runPromise(
      editTool.executeRaw(
        JSON.stringify({
          filePath: "handler.go",
          oldString: "    sum := a + b\n    return sum",
          newString: "    sum := a + b + 1\n    return sum"
        }),
        ctx
      )
    )
    expect(spaceVsTabMiss.ok).toBe(false)
    expect(spaceVsTabMiss.content).toContain("Did you mean lines 4–5?")
    expect(spaceVsTabMiss.content).toContain(
      "Indentation mismatch: oldString uses spaces for indentation, whereas the file uses tabs (\\t)."
    )

    expect(
      detectIndentationMismatch(
        "  const x = 1\n  return x\n",
        "\tconst x = 1\n\treturn x"
      )
    ).toContain("oldString uses tabs (\\t) for indentation, whereas the file uses spaces")

    // 3. Unrelated query below threshold returns undefined from findBestTrigramDiceWindow
    expect(
      findBestTrigramDiceWindow(
        sourceLines.join("\n"),
        "zzzz_completely_unrelated_symbol_987654321()"
      )
    ).toBeUndefined()

    // 4. Huge >512 KB file is skipped cleanly in O(1) without stalling
    const hugeSource = `${"const line_padding = 1234567890;\n".repeat(18_000)}`
    expect(Buffer.byteLength(hugeSource, "utf8")).toBeGreaterThan(512 * 1024)
    expect(findBestTrigramDiceWindow(hugeSource, "const line_padding = 9999;")).toBeUndefined()
    expect(missHint("export const val = 42;\n", "export const val = 99;", "export const val = 0;")).toContain(
      "Did you mean lines 1–1?"
    )
  })

  it("conditionally unescapes XML/HTML entities only when absent from file and strictly unique, preserving literal entities otherwise", async () => {
    const ws = makeTempWorkspace("oa-re06-entities-")
    const tsPath = path.join(ws, "guard.ts")
    const initialTs = [
      "export function inBounds(val: number, label: string, quote: string): boolean {",
      '  return val < 100 && val > 0 && label !== "none" && quote !== \'raw\'',
      "}",
      ""
    ].join("\n")
    fs.writeFileSync(tsPath, initialTs, "utf8")

    const cache = new FileStateCache()
    const ctx = { cwd: ws, sessionId: "re06-ent", agentId: "main", fileStateCache: cache }
    await Effect.runPromise(readTool.executeRaw(JSON.stringify({ filePath: "guard.ts" }), ctx))

    // 1. XML-tool over-escaped oldString + newString self-heals and symmetrically unescapes newString
    const healed = await Effect.runPromise(
      editTool.executeRaw(
        JSON.stringify({
          filePath: "guard.ts",
          oldString:
            "  return val &lt; 100 &amp;&amp; val &gt; 0 &amp;&amp; label !== &quot;none&quot; &amp;&amp; quote !== &#39;raw&#39;",
          newString:
            "  return val &lt;= 200 &amp;&amp; val &gt;= 1 &amp;&amp; label !== &quot;empty&quot; &amp;&amp; quote !== &apos;clean&apos;"
        }),
        ctx
      )
    )
    expect(healed.ok).toBe(true)
    const afterTs = fs.readFileSync(tsPath, "utf8")
    expect(afterTs).toContain(
      '  return val <= 200 && val >= 1 && label !== "empty" && quote !== \'clean\''
    )
    expect(afterTs).not.toContain("&lt;")
    expect(afterTs).not.toContain("&amp;")

    // 2. When oldString matches directly WITHOUT entity unescaping, entities in newString are preserved verbatim!
    const htmlPath = path.join(ws, "template.html")
    fs.writeFileSync(htmlPath, "<p>Hello world</p>\n", "utf8")
    await Effect.runPromise(readTool.executeRaw(JSON.stringify({ filePath: "template.html" }), ctx))

    const directMatchHtml = await Effect.runPromise(
      editTool.executeRaw(
        JSON.stringify({
          filePath: "template.html",
          oldString: "<p>Hello world</p>",
          newString: "<p>A &amp; B &lt;3</p>"
        }),
        ctx
      )
    )
    expect(directMatchHtml.ok).toBe(true)
    expect(fs.readFileSync(htmlPath, "utf8")).toBe("<p>A &amp; B &lt;3</p>\n")

    // 3. Partial entity presence: `<p>A &amp; B</p>` has `&amp;` in file, while `&lt;` and `&gt;` are absent
    fs.writeFileSync(htmlPath, "<p>Tom &amp; Jerry</p>\n", "utf8")
    await Effect.runPromise(readTool.executeRaw(JSON.stringify({ filePath: "template.html" }), ctx))
    const partialEntityHeal = await Effect.runPromise(
      editTool.executeRaw(
        JSON.stringify({
          filePath: "template.html",
          oldString: "&lt;p&gt;Tom &amp; Jerry&lt;/p&gt;",
          newString: "&lt;span&gt;Tom &amp; Jerry&lt;/span&gt;"
        }),
        ctx
      )
    )
    expect(partialEntityHeal.ok).toBe(true)
    expect(fs.readFileSync(htmlPath, "utf8")).toBe("<span>Tom &amp; Jerry</span>\n")

    // 4. When ALL entities in oldString already appear in the target file, never unescape!
    const entityFixturePath = path.join(ws, "entities.txt")
    fs.writeFileSync(
      entityFixturePath,
      "Header: &lt;tag&gt;\nActual: <missing>\n",
      "utf8"
    )
    await Effect.runPromise(
      readTool.executeRaw(JSON.stringify({ filePath: "entities.txt" }), ctx)
    )
    const refusedWhenEntitiesPresent = await Effect.runPromise(
      editTool.executeRaw(
        JSON.stringify({
          filePath: "entities.txt",
          oldString: "Actual: &lt;missing&gt;",
          newString: "Actual: <replaced>"
        }),
        ctx
      )
    )
    expect(refusedWhenEntitiesPresent.ok).toBe(false)
    expect(fs.readFileSync(entityFixturePath, "utf8")).toBe(
      "Header: &lt;tag&gt;\nActual: <missing>\n"
    )

    // 5. Ambiguous (>1 occurrences) after HTML-entity unescaping MUST fail with line numbers even with replaceAll: true!
    const dupPath = path.join(ws, "dup.ts")
    fs.writeFileSync(
      dupPath,
      ["function a(x: number) {", "  return x < 10", "}", "function b(x: number) {", "  return x < 10", "}", ""].join(
        "\n"
      ),
      "utf8"
    )
    await Effect.runPromise(readTool.executeRaw(JSON.stringify({ filePath: "dup.ts" }), ctx))
    const ambiguousEntityRes = await Effect.runPromise(
      editTool.executeRaw(
        JSON.stringify({
          filePath: "dup.ts",
          oldString: "  return x &lt; 10",
          newString: "  return x &lt; 20",
          replaceAll: true
        }),
        ctx
      )
    )
    expect(ambiguousEntityRes.ok).toBe(false)
    expect(ambiguousEntityRes.content).toContain("matched 2 locations")
    expect(ambiguousEntityRes.content).toContain("lines 2, 5")
  })

  it("appends 5-line diff context + FILE_MUTATION_NOTE on edit and surfaces external disk mutations", async () => {
    const ws = makeTempWorkspace("oa-re06-mutnote-")
    const filePath = path.join(ws, "config.ts")
    const initial = [
      "export const LINE_1 = 1",
      "export const LINE_2 = 2",
      "export const TARGET = 'before'",
      "export const LINE_4 = 4",
      "export const LINE_5 = 5",
      ""
    ].join("\n")
    fs.writeFileSync(filePath, initial, "utf8")

    const cache = new FileStateCache()
    const ctx = { cwd: ws, sessionId: "re06-mut", agentId: "main", fileStateCache: cache }
    await Effect.runPromise(readTool.executeRaw(JSON.stringify({ filePath: "config.ts" }), ctx))

    // 1. Classic oldString/newString edit includes 5-line diff context + FILE_MUTATION_NOTE
    const editRes = await Effect.runPromise(
      editTool.executeRaw(
        JSON.stringify({
          filePath: "config.ts",
          oldString: "export const TARGET = 'before'",
          newString: "export const TARGET = 'after'"
        }),
        ctx
      )
    )
    expect(editRes.ok).toBe(true)
    expect(editRes.content).toContain("@@ -1,5 +1,5 @@")
    expect(editRes.content).toContain("- export const TARGET = 'before'")
    expect(editRes.content).toContain("+ export const TARGET = 'after'")
    expect(editRes.content).toContain("  export const LINE_2 = 2")
    expect(editRes.content).toContain("  export const LINE_4 = 4")
    expect(editRes.content).toContain(FILE_MUTATION_NOTE)

    // 2. Hashline anchor edit also includes 5-line diff context + FILE_MUTATION_NOTE
    const anchor3 = `3#${computeLineHash("export const TARGET = 'after'")}`
    const hashEditRes = await Effect.runPromise(
      editTool.executeRaw(
        JSON.stringify({
          filePath: "config.ts",
          edits: [{ startAnchor: anchor3, op: "replace", content: "export const TARGET = 'anchored'" }]
        }),
        ctx
      )
    )
    expect(hashEditRes.ok).toBe(true)
    expect(hashEditRes.content).toContain("+ export const TARGET = 'anchored'")
    expect(hashEditRes.content).toContain(FILE_MUTATION_NOTE)

    // 3. External disk modification with FileStateCache rejects blind edit AND shows [FILE_MUTATION_NOTE] external diff
    fs.writeFileSync(
      filePath,
      initial.replace("export const TARGET = 'before'", "export const TARGET = 'external-change'"),
      "utf8"
    )
    const staleEdit = await Effect.runPromise(
      editTool.executeRaw(
        JSON.stringify({
          filePath: "config.ts",
          oldString: "export const LINE_1 = 1",
          newString: "export const LINE_1 = 10"
        }),
        ctx
      )
    )
    expect(staleEdit.ok).toBe(false)
    expect(staleEdit.preview).toBe("file modified on disk")
    expect(staleEdit.content).toContain("[FILE_MUTATION_NOTE]")
    expect(staleEdit.content).toContain("+ export const TARGET = 'external-change'")

    const staleWrite = await Effect.runPromise(
      writeTool.executeRaw(
        JSON.stringify({
          filePath: "config.ts",
          content: "export const OVERWRITTEN = true\n"
        }),
        ctx
      )
    )
    expect(staleWrite.ok).toBe(false)
    expect(staleWrite.preview).toBe("file modified on disk")
    expect(staleWrite.content).toContain("[FILE_MUTATION_NOTE]")

    // 4. Standalone context (without FileStateCache) also tracks session mtime/hash and surfaces [FILE_MUTATION_NOTE]
    const bareCtx = { cwd: ws, sessionId: "re06-bare-session", agentId: "main" }
    await Effect.runPromise(readTool.executeRaw(JSON.stringify({ filePath: "config.ts" }), bareCtx))
    fs.writeFileSync(
      filePath,
      initial.replace("export const TARGET = 'before'", "export const TARGET = 'external-bare'"),
      "utf8"
    )
    const bareEdit = await Effect.runPromise(
      editTool.executeRaw(
        JSON.stringify({
          filePath: "config.ts",
          oldString: "export const LINE_5 = 5",
          newString: "export const LINE_5 = 50"
        }),
        bareCtx
      )
    )
    expect(bareEdit.ok).toBe(true)
    expect(bareEdit.content).toContain("[FILE_MUTATION_NOTE]")
    expect(bareEdit.content).toContain("+ export const TARGET = 'external-bare'")
  })

  it("supports batched paths[] reads (<= 16 files), primes FileStateCache for edits, and enforces workspace confinement", async () => {
    const ws = makeTempWorkspace("oa-re06-batchread-")
    const outsideDir = makeTempWorkspace("oa-re06-outside-")
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "top-secret\n", "utf8")

    for (let i = 1; i <= 4; i += 1) {
      fs.writeFileSync(path.join(ws, `mod_${i}.ts`), `export const VAL_${i} = ${i}\n`, "utf8")
    }

    const cache = new FileStateCache()
    const tools = new Map(createWorkspaceTools({ confineWorkspace: true }).map((t) => [t.name, t]))
    const read = tools.get("read")!
    const edit = tools.get("edit")!
    const ctx = {
      cwd: ws,
      sessionId: "re06-batch",
      agentId: "main",
      confineWorkspace: true,
      fileStateCache: cache
    }

    // 1. Batch read 4 files in a single tool call
    const batchOut = await Effect.runPromise(
      read.executeRaw(
        JSON.stringify({ paths: ["mod_1.ts", "mod_2.ts", "mod_3.ts", "mod_4.ts"] }),
        ctx
      )
    )
    expect(batchOut.ok).toBe(true)
    expect(batchOut.preview).toBe("4 files")
    for (let i = 1; i <= 4; i += 1) {
      expect(batchOut.content).toContain(`File: mod_${i}.ts`)
      expect(batchOut.content).toContain(`export const VAL_${i} = ${i}`)
    }

    // All 4 files are now warm in FileStateCache -> direct edit succeeds without individual reads!
    const editMod3 = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "mod_3.ts",
          oldString: "export const VAL_3 = 3",
          newString: "export const VAL_3 = 300"
        }),
        ctx
      )
    )
    expect(editMod3.ok).toBe(true)
    expect(fs.readFileSync(path.join(ws, "mod_3.ts"), "utf8")).toBe("export const VAL_3 = 300\n")

    // 2. Rejects > 16 paths
    const seventeenPaths = Array.from({ length: MAX_BATCH_READ_PATHS + 1 }, (_, i) => `f_${i}.ts`)
    expect(read.validateInput?.({ paths: seventeenPaths }, ctx).ok).toBe(false)
    const tooManyRes = await Effect.runPromise(
      read.executeRaw(JSON.stringify({ paths: seventeenPaths }), ctx)
    )
    expect(tooManyRes.ok).toBe(false)
    expect(tooManyRes.content).toContain(`at most ${MAX_BATCH_READ_PATHS} files`)

    // 3. Rejects path escaping confined workspace inside paths[]
    const escapeRes = await Effect.runPromise(
      read.executeRaw(
        JSON.stringify({ paths: ["mod_1.ts", path.join(outsideDir, "secret.txt")] }),
        ctx
      )
    )
    expect(escapeRes.ok).toBe(false)
    expect(escapeRes.content).not.toContain("top-secret")
  })

  // --- Tear Property-Based Tests (`@anomaly/tear/pbt/vitest`) ---

  const codeLineGen = gen
    .tuple(
      gen.constantFrom("const ", "let ", "return ", "export const "),
      gen.constantFrom("alpha", "beta", "gamma", "delta", "total", "count"),
      gen.int({ min: 0, max: 50 })
    )
    .map(([kw, ident, n]) => `${kw}${ident} = ${n};`)

  propTest(
    "computeTrigramDiceSimilarity is symmetric in [0,1] and O(N) two-pointer window matches exact brute-force max",
    property(
      gen.array(codeLineGen, { minLength: 2, maxLength: 16 }),
      gen.array(codeLineGen, { minLength: 1, maxLength: 4 }),
      (docLines, queryLines, cx) => {
        const doc = docLines.join("\n")
        const query = queryLines.join("\n")

        // Symmetry, identity, and [0, 1] bounds
        const forward = computeTrigramDiceSimilarity(doc, query)
        const backward = computeTrigramDiceSimilarity(query, doc)
        expect(forward).toBeGreaterThanOrEqual(0)
        expect(forward).toBeLessThanOrEqual(1)
        expect(Math.abs(forward - backward)).toBeLessThan(1e-12)
        expect(computeTrigramDiceSimilarity(query, query)).toBe(1)

        // Compare O(N) sliding window against brute-force across all W-line windows
        const w = Math.min(docLines.length, queryLines.length)
        let bruteBest = 0
        for (let i = 0; i + w <= docLines.length; i += 1) {
          const candidate = docLines.slice(i, i + w).join("\n")
          bruteBest = Math.max(bruteBest, computeTrigramDiceSimilarity(candidate, query))
        }

        const fastMatch = findBestTrigramDiceWindow(doc, query, { minSimilarity: 0 })
        expect(fastMatch).toBeDefined()
        cx.collect(fastMatch!.similarity >= 0.6 ? "high-sim" : "low-sim")
        // Reranking only switches to ±1 boundary trim if weighted 0.95 beats exact W-window, so raw similarity >= 0.95 * bruteBest (and >= bruteBest when W-window wins)
        expect(fastMatch!.similarity + 1e-12).toBeGreaterThanOrEqual(bruteBest)
      }
    )
  )

  propTest(
    "unescapeHtmlEntities decodes XML/HTML entities in a single pass without double-unescaping &amp;lt;",
    property(
      gen.array(
        gen.constantFrom("a", "<", ">", "&", '"', "'", "&amp;lt;", "&amp;quot;", "x = 1"),
        { minLength: 1, maxLength: 12 }
      ),
      (tokens) => {
        const raw = tokens.join("")
        const xmlEscaped = raw
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
          .replaceAll('"', "&quot;")
          .replaceAll("'", "&#39;")

        // Single-pass decode restores exact original string, including literal `&amp;lt;`!
        expect(unescapeHtmlEntities(xmlEscaped)).toBe(raw)

        // Diff snippet helper never throws on arbitrary text changes
        const snippet = buildPostEditDiffSnippet(raw, `${raw}\n// updated`)
        expect(snippet).toContain("@@")
      }
    )
  )
})
