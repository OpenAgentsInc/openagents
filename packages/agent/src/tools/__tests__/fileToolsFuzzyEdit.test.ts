import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import { afterEach, describe, expect, it } from "vitest"
import { FileStateCache } from "../fileStateCache.ts"
import { makeKeyedMutex, makeUnsafeKeyedMutex } from "../keyedMutex.ts"
import {
  around,
  byteBoundary,
  createWorkspaceTools,
  fileMutationMutex,
  graphemeTailStart,
  hasUtf8Bom,
  isUtf8,
  missHint,
  previewRipgrepLineText,
  withRegionEndings
} from "../workspaceTools.ts"

const tempDirs: Array<string> = []

function hasNoLoneSurrogates(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false
    }
  }
  return true
}

function makeTempWorkspace(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("EditTool UTF-8/CRLF/BOM/3-Tier Matching, missHint, KeyedMutex, byteBoundary & ripgrep around()", () => {
  it("strictly enforces FileStateCache read-before-edit and mtimeMs+SHA256 staleness while allowing sequential edits", async () => {
    const ws = makeTempWorkspace("oa-edit-fscache-")
    const target = path.join(ws, "service.ts")
    fs.writeFileSync(target, "export const v = 1\n", "utf8")

    const cache = new FileStateCache()
    const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
    const read = tools.get("read")!
    const edit = tools.get("edit")!
    const write = tools.get("write")!
    const ctx = { cwd: ws, sessionId: "s-fsc", agentId: "a-fsc", fileStateCache: cache }

    // 1. Unread edit & write rejected
    const unreadEdit = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "service.ts",
          oldString: "export const v = 1",
          newString: "export const v = 2"
        }),
        ctx
      )
    )
    expect(unreadEdit.ok).toBe(false)
    expect(unreadEdit.preview).toBe("read required before edit")
    expect(unreadEdit.content).toContain("File must be read before editing")

    const unreadWrite = await Effect.runPromise(
      write.executeRaw(
        JSON.stringify({ filePath: "service.ts", content: "export const v = 9\n" }),
        ctx
      )
    )
    expect(unreadWrite.ok).toBe(false)
    expect(unreadWrite.preview).toBe("read required before write")

    // 2. Read -> sequential edits succeed without re-reading
    const r1 = await Effect.runPromise(
      read.executeRaw(JSON.stringify({ filePath: "service.ts" }), ctx)
    )
    expect(r1.ok).toBe(true)

    const e1 = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "service.ts",
          oldString: "export const v = 1",
          newString: "export const v = 2"
        }),
        ctx
      )
    )
    expect(e1.ok).toBe(true)

    const e2 = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "service.ts",
          oldString: "export const v = 2",
          newString: "export const v = 3"
        }),
        ctx
      )
    )
    expect(e2.ok).toBe(true)
    expect(fs.readFileSync(target, "utf8")).toBe("export const v = 3\n")

    // 3. External disk mutation triggers SHA-256 / mtime staleness guard
    fs.writeFileSync(target, "export const v = 999\n", "utf8")
    const staleEdit = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "service.ts",
          oldString: "export const v = 999",
          newString: "export const v = 1000"
        }),
        ctx
      )
    )
    expect(staleEdit.ok).toBe(false)
    expect(staleEdit.preview).toBe("file modified on disk")
    expect(staleEdit.content).toContain("File modified on disk since last read")
  })

  it("refuses editing invalid UTF-8 / Latin-1 files via fatal TextDecoder without corrupting bytes into U+FFFD", async () => {
    const ws = makeTempWorkspace("oa-edit-utf8-")
    const target = path.join(ws, "latin1.txt")
    // Valid ASCII prefix + invalid lone Latin-1 byte 0xe9 ("café" in ISO-8859-1) + newline
    const rawLatin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x76, 0x31, 0x0a])
    fs.writeFileSync(target, rawLatin1)
    expect(isUtf8(rawLatin1)).toBe(false)

    const cache = new FileStateCache()
    const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
    const read = tools.get("read")!
    const edit = tools.get("edit")!
    const ctx = { cwd: ws, sessionId: "s-utf8", agentId: "a-utf8", fileStateCache: cache }

    await Effect.runPromise(read.executeRaw(JSON.stringify({ filePath: "latin1.txt" }), ctx))

    const editRes = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "latin1.txt",
          oldString: "v1",
          newString: "v2"
        }),
        ctx
      )
    )
    expect(editRes.ok).toBe(false)
    expect(editRes.preview).toBe("invalid utf-8")
    expect(editRes.content).toContain("not valid UTF-8")
    // Disk bytes MUST remain 100% identical (no U+FFFD replacement bytes written!)
    expect(fs.readFileSync(target).equals(rawLatin1)).toBe(true)
  })

  it("matches across Tier 1 (exact LF/CRLF), Tier 2 (curly quotes/dashes/NBSP), and Tier 3 (trailing whitespace) while preserving BOM and mixed CRLF", async () => {
    const ws = makeTempWorkspace("oa-edit-tiers-")
    const target = path.join(ws, "typography.ts")
    // UTF-8 BOM + CRLF lines + curly quotes + em-dash + NBSP + trailing spaces
    const initialBody = [
      "export const greeting = \u201Chello\u00A0world\u201D;   ",
      "export const range = '10\u201420';\t  ",
      "export const untouched = true;"
    ].join("\r\n") + "\r\n"
    const initialBuf = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(initialBody, "utf8")
    ])
    fs.writeFileSync(target, initialBuf)

    const cache = new FileStateCache()
    const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
    const read = tools.get("read")!
    const edit = tools.get("edit")!
    const ctx = { cwd: ws, sessionId: "s-tiers", agentId: "a-tiers", fileStateCache: cache }

    await Effect.runPromise(read.executeRaw(JSON.stringify({ filePath: "typography.ts" }), ctx))

    // Model sends plain ASCII straight quotes, ASCII hyphen, regular space, LF `\n`, and omits trailing spaces
    const editRes = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "typography.ts",
          oldString: "export const greeting = \"hello world\";\nexport const range = '10-20';",
          newString: "export const greeting = \"hi there\";\nexport const range = '10-30';"
        }),
        ctx
      )
    )
    expect(editRes.ok).toBe(true)

    const updatedBytes = fs.readFileSync(target)
    // Preserved single UTF-8 BOM
    expect(hasUtf8Bom(updatedBytes)).toBe(true)
    expect(updatedBytes[3]).not.toBe(0xef)
    const updatedText = updatedBytes.subarray(3).toString("utf8")
    expect(updatedText).toBe(
      [
        'export const greeting = "hi there";',
        "export const range = '10-30';",
        "export const untouched = true;"
      ].join("\r\n") + "\r\n"
    )
  })

  it("emits missHint reporting 'new_string is already present at line N' or up to 12 numbered closest lines", async () => {
    const ws = makeTempWorkspace("oa-edit-misshint-")
    const target = path.join(ws, "handler.ts")
    const lines = [
      "import * as Effect from 'effect/Effect'",
      "",
      "export function computeInvoiceTotal(subtotal: number, taxRate: number): number {",
      "  const taxAmount = Math.round(subtotal * taxRate)",
      "  const shippingFee = subtotal >= 5000 ? 0 : 499",
      "  return subtotal + taxAmount + shippingFee",
      "}",
      ""
    ]
    fs.writeFileSync(target, lines.join("\n"), "utf8")

    const cache = new FileStateCache()
    const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
    const read = tools.get("read")!
    const edit = tools.get("edit")!
    const ctx = { cwd: ws, sessionId: "s-hint", agentId: "a-hint", fileStateCache: cache }

    await Effect.runPromise(read.executeRaw(JSON.stringify({ filePath: "handler.ts" }), ctx))

    // Case A: `new_string` is already applied at line 5
    const alreadyApplied = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "handler.ts",
          oldString: "  const shippingFee = 999",
          newString: "  const shippingFee = subtotal >= 5000 ? 0 : 499"
        }),
        ctx
      )
    )
    expect(alreadyApplied.ok).toBe(false)
    expect(alreadyApplied.content).toContain("new_string is already present at line 5")

    // Case B: Multi-line miss where context lines match but middle line has wrong threshold (`10000` vs `5000`)
    const nearMiss = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "handler.ts",
          oldString: [
            "  const taxAmount = Math.round(subtotal * taxRate)",
            "  const shippingFee = subtotal >= 10000 ? 0 : 499",
            "  return subtotal + taxAmount + shippingFee"
          ].join("\n"),
          newString: [
            "  const taxAmount = Math.round(subtotal * taxRate)",
            "  const shippingFee = subtotal >= 7500 ? 0 : 499",
            "  return subtotal + taxAmount + shippingFee"
          ].join("\n")
        }),
        ctx
      )
    )
    expect(nearMiss.ok).toBe(false)
    expect(nearMiss.content).toContain("Closest matching lines in file:")
    expect(nearMiss.content).toContain("   4 |   const taxAmount = Math.round(subtotal * taxRate)")
    expect(nearMiss.content).toContain("   5 |   const shippingFee = subtotal >= 5000 ? 0 : 499")

    // Direct check: missHint never returns > 12 numbered lines even when oldString spans 25 lines
    const thirtyLineSource = Array.from({ length: 30 }, (_, i) => `const item_${i + 1} = ${i + 1}`).join("\n")
    const twentyLineSearch = Array.from({ length: 20 }, (_, i) =>
      i === 5 ? `const item_6 = 99999` : `const item_${i + 1} = ${i + 1}`
    ).join("\n")
    const hint = missHint(thirtyLineSource, twentyLineSearch, "const replaced = true")
    expect(hint).toBeDefined()
    const numberedLines = hint!.split("\n").slice(1)
    expect(numberedLines.length).toBeLessThanOrEqual(12)
  })

  it("serializes concurrent same-key Effect fibers & symlinked file edits via KeyedMutex while running distinct keys in parallel", async () => {
    const mutex = await Effect.runPromise(makeKeyedMutex<string>())
    const order: Array<string> = []
    let activeOnSameKey = 0
    let maxActiveOnSameKey = 0

    // Same key queues strictly FIFO with max concurrency 1
    await Effect.runPromise(
      Effect.all(
        [1, 2, 3].map((id) =>
          mutex.withLock("same.ts")(
            Effect.gen(function* () {
              activeOnSameKey += 1
              maxActiveOnSameKey = Math.max(maxActiveOnSameKey, activeOnSameKey)
              order.push(`enter-${id}`)
              yield* Effect.promise(() => new Promise((r) => setTimeout(r, 15)))
              order.push(`exit-${id}`)
              activeOnSameKey -= 1
            })
          )
        ),
        { concurrency: "unbounded" }
      )
    )
    expect(maxActiveOnSameKey).toBe(1)
    expect(order).toEqual(["enter-1", "exit-1", "enter-2", "exit-2", "enter-3", "exit-3"])
    expect(await Effect.runPromise(mutex.size)).toBe(0)

    // Different keys run in parallel (barrier proves simultaneous lock hold)
    const parallelMutex = makeUnsafeKeyedMutex<string>()
    await Effect.runPromise(
      Effect.gen(function* () {
        const enteredA = yield* Deferred.make<void>()
        const enteredB = yield* Deferred.make<void>()
        const fA = yield* Effect.forkChild(
          parallelMutex.withLock("a.ts")(
            Effect.gen(function* () {
              yield* Deferred.succeed(enteredA, undefined)
              yield* Deferred.await(enteredB)
            })
          )
        )
        const fB = yield* Effect.forkChild(
          parallelMutex.withLock("b.ts")(
            Effect.gen(function* () {
              yield* Deferred.succeed(enteredB, undefined)
              yield* Deferred.await(enteredA)
            })
          )
        )
        yield* Fiber.join(fA)
        yield* Fiber.join(fB)
      })
    )
    expect(parallelMutex.activeKeyCount()).toBe(0)

    // Symlink + canonical target serialize through `fileMutationMutex` without losing edits
    const ws = makeTempWorkspace("oa-edit-symlink-mutex-")
    const realFile = path.join(ws, "real.ts")
    const linkFile = path.join(ws, "alias.ts")
    fs.writeFileSync(realFile, "export const a = 1\nexport const b = 2\n", "utf8")
    fs.symlinkSync(realFile, linkFile)

    const sharedCache = new FileStateCache()
    const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
    const read = tools.get("read")!
    const edit = tools.get("edit")!
    const ctx = { cwd: ws, sessionId: "s-mtx", agentId: "a-mtx", fileStateCache: sharedCache }

    await Effect.runPromise(read.executeRaw(JSON.stringify({ filePath: "real.ts" }), ctx))

    const [res1, res2] = await Promise.all([
      Effect.runPromise(
        edit.executeRaw(
          JSON.stringify({
            filePath: "real.ts",
            oldString: "export const a = 1",
            newString: "export const a = 10"
          }),
          ctx
        )
      ),
      Effect.runPromise(
        edit.executeRaw(
          JSON.stringify({
            filePath: "alias.ts",
            oldString: "export const b = 2",
            newString: "export const b = 20"
          }),
          ctx
        )
      )
    ])

    expect(res1.ok).toBe(true)
    expect(res2.ok).toBe(true)
    expect(fs.readFileSync(realFile, "utf8")).toBe("export const a = 10\nexport const b = 20\n")
    expect(fileMutationMutex.activeKeyCount()).toBe(0)
  })

  it("centers ripgrep grep snippets around matches on minified >4000-char lines (including multi-byte UTF-8 prefixes)", async () => {
    const ws = makeTempWorkspace("oa-grep-minified-")
    const bundlePath = path.join(ws, "bundle.min.js")
    const prefix = `/* 日本語ヘッダー 🚀 */${"var _pad=0;".repeat(220)}`
    const needle = "SECRET_MINIFIED_SYMBOL_14802(42)"
    const suffix = ";return _pad;".repeat(180)
    fs.writeFileSync(bundlePath, `${prefix}${needle}${suffix}\n`, "utf8")

    const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
    const grep = tools.get("grep")!
    const res = await Effect.runPromise(
      grep.executeRaw(
        JSON.stringify({ pattern: "SECRET_MINIFIED_SYMBOL_14802", path: "bundle.min.js" }),
        { cwd: ws, sessionId: "s-rg", agentId: "a-rg" }
      )
    )

    expect(res.ok).toBe(true)
    expect(res.content).toContain(needle)
    expect(res.content).toContain("...")
    // Column 0 header was far before the match so it was trimmed cleanly
    expect(res.content).not.toContain("日本語ヘッダー")
  })

  // --- Tear Property-Based Tests (`@anomaly/tear/pbt/vitest`) ---

  const lineEndingGen = gen.constantFrom("\n", "\r\n")
  const quoteVariantGen = gen.constantFrom(
    { fileOpen: "\u201C", fileClose: "\u201D", searchQuote: '"' },
    { fileOpen: "\u2018", fileClose: "\u2019", searchQuote: "'" },
    { fileOpen: '"', fileClose: '"', searchQuote: '"' }
  )
  const dashVariantGen = gen.constantFrom(
    { fileDash: "\u2014", searchDash: "-" },
    { fileDash: "\u2013", searchDash: "-" },
    { fileDash: "-", searchDash: "-" }
  )
  const spaceVariantGen = gen.constantFrom("\u00A0", "\u202F", " ")
  const trailingWsGen = gen.constantFrom("", "   ", "\t ")

  const mixedFileEditCaseGen = gen.record({
    bom: gen.bool(),
    prefixEndings: gen.array(lineEndingGen, { minLength: 0, maxLength: 3 }),
    regionEndings: gen.tuple(lineEndingGen, lineEndingGen, lineEndingGen),
    suffixEndings: gen.array(lineEndingGen, { minLength: 1, maxLength: 3 }),
    quote: quoteVariantGen,
    dash: dashVariantGen,
    space: spaceVariantGen,
    trailing0: trailingWsGen,
    trailing1: trailingWsGen,
    newToken: gen.int({ min: 100, max: 999 })
  })

  propTest(
    "EditTool preserves UTF-8 BOM, untouched prefix/suffix bytes, and per-line mixed CRLF/LF endings via LCS across all 3 match tiers",
    property(mixedFileEditCaseGen, async (spec, cx) => {
      cx.collect(spec.bom ? "with-bom" : "no-bom")
      const allEndings = [...spec.prefixEndings, ...spec.regionEndings, ...spec.suffixEndings]
      const hasLf = allEndings.includes("\n")
      const hasCrlf = allEndings.includes("\r\n")
      cx.collect(hasLf && hasCrlf ? "mixed-crlf-lf" : hasCrlf ? "pure-crlf" : "pure-lf")

      const prefixStr = spec.prefixEndings
        .map((ending, idx) => `const prefix_${idx} = ${idx};${ending}`)
        .join("")
      const regionLine0 = `const label = ${spec.quote.fileOpen}hello${spec.space}world${spec.quote.fileClose};${spec.trailing0}`
      const regionLine1 = `const span = ${spec.quote.fileOpen}10${spec.dash.fileDash}20${spec.quote.fileClose};${spec.trailing1}`
      const regionLine2 = "const keptAnchor = true;"
      const regionStr =
        `${regionLine0}${spec.regionEndings[0]}` +
        `${regionLine1}${spec.regionEndings[1]}` +
        `${regionLine2}${spec.regionEndings[2]}`
      const suffixStr = spec.suffixEndings
        .map((ending, idx) => `const suffix_${idx} = ${idx};${ending}`)
        .join("")

      const fullText = `${spec.bom ? "\uFEFF" : ""}${prefixStr}${regionStr}${suffixStr}`
      const ws = fs.mkdtempSync(path.join(os.tmpdir(), "oa-pbt-edit-"))
      try {
        const filePath = path.join(ws, "sample.ts")
        fs.writeFileSync(filePath, Buffer.from(fullText, "utf8"))

        const cache = new FileStateCache()
        const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
        const read = tools.get("read")!
        const edit = tools.get("edit")!
        const ctx = { cwd: ws, sessionId: "pbt-s", agentId: "pbt-a", fileStateCache: cache }

        const readRes = await Effect.runPromise(
          read.executeRaw(JSON.stringify({ filePath: "sample.ts" }), ctx)
        )
        expect(readRes.ok).toBe(true)

        const q = spec.quote.searchQuote
        const oldString = [
          `const label = ${q}hello world${q};`,
          `const span = ${q}10${spec.dash.searchDash}20${q};`,
          "const keptAnchor = true;"
        ].join("\n")

        // Keep line 0 and line 2 context semantically aligned; mutate line 1 in place
        const newString = [
          `const label = ${q}hello world${q};`,
          `const span = ${q}10-${spec.newToken}${q};`,
          "const keptAnchor = true;"
        ].join("\n")

        const editRes = await Effect.runPromise(
          edit.executeRaw(
            JSON.stringify({ filePath: "sample.ts", oldString, newString }),
            ctx
          )
        )
        expect(editRes.ok).toBe(true)

        const afterBytes = fs.readFileSync(filePath)
        expect(isUtf8(afterBytes)).toBe(true)
        expect(hasUtf8Bom(afterBytes)).toBe(spec.bom)
        if (spec.bom) {
          // Never emit duplicate BOMs
          expect(hasUtf8Bom(afterBytes.subarray(3))).toBe(false)
        }

        const bodyAfter = (spec.bom ? afterBytes.subarray(3) : afterBytes).toString("utf8")
        const expectedRegion =
          `const label = ${q}hello world${q};${spec.regionEndings[0]}` +
          `const span = ${q}10-${spec.newToken}${q};${spec.regionEndings[1]}` +
          `const keptAnchor = true;${spec.regionEndings[2]}`

        expect(bodyAfter).toBe(`${prefixStr}${expectedRegion}${suffixStr}`)
        expect(cache.checkFreshness(filePath).status).toBe("fresh")
      } finally {
        fs.rmSync(ws, { recursive: true, force: true })
      }
    }).example([
      {
        bom: true,
        prefixEndings: [],
        regionEndings: ["\n", "\n", "\n"],
        suffixEndings: ["\n"],
        quote: { fileOpen: "\u201C", fileClose: "\u201D", searchQuote: '"' },
        dash: { fileDash: "\u2014", searchDash: "-" },
        space: "\u00A0",
        trailing0: "",
        trailing1: "   ",
        newToken: 100
      }
    ])
  )

  // Also test pure synchronous `withRegionEndings` LCS property across arbitrary insertions/deletions
  propTest(
    "withRegionEndings preserves exact per-line endings for kept LCS lines in mixed-ending regions",
    property(
      gen.array(lineEndingGen, { minLength: 2, maxLength: 6 }),
      lineEndingGen,
      (endings, fallback) => {
        const beforeLines = endings.map((_, i) => `line_${i}`)
        const region = beforeLines
          .map((l, i) => (i < beforeLines.length - 1 ? `${l}${endings[i]}` : l))
          .join("")
        const afterLines = [beforeLines[0]!, "inserted_middle", ...beforeLines.slice(1)]
        const joined = withRegionEndings(region, afterLines.join("\n"), fallback)
        expect(joined).toContain(`line_0${endings[0]}`)
        expect(joined).toContain(`inserted_middle${fallback}`)
      }
    )
  )

  const graphemeAtomGen = gen.constantFrom(
    "a",
    "Z",
    "\n",
    "\r\n",
    "é",
    "e\u0301", // decomposed combining acute accent
    "日",
    "🚀", // surrogate pair (4 UTF-8 bytes)
    "🇺🇸", // regional indicator flag pair (8 UTF-8 bytes)
    "👨‍👩‍👧‍👦", // ZWJ family cluster (25 UTF-8 bytes, 11 UTF-16 units)
    "👩🏽‍💻" // skin-tone + ZWJ technologist cluster
  )

  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })

  propTest(
    "byteBoundary and graphemeTailStart never split UTF-16 surrogates, CRLF, or Unicode grapheme clusters",
    property(
      gen.array(graphemeAtomGen, { minLength: 1, maxLength: 16 }),
      gen.int({ min: 0, max: 64 }),
      (atoms, budget, cx) => {
        const text = atoms.join("")
        const cutIdx = byteBoundary(text, budget)
        const prefix = text.slice(0, cutIdx)

        cx.collect(cutIdx === 0 ? "empty" : cutIdx === text.length ? "full" : "partial")

        // 1. Strict UTF-8 byte budget respected
        expect(Buffer.byteLength(prefix, "utf8")).toBeLessThanOrEqual(budget)

        // 2. Zero broken lone surrogates in prefix or remainder
        expect(hasNoLoneSurrogates(prefix)).toBe(true)
        expect(hasNoLoneSurrogates(text.slice(cutIdx))).toBe(true)

        // 3. Never splits `\r\n` into `\r` + `\n`
        expect(prefix.endsWith("\r") && text.startsWith("\n", cutIdx)).toBe(false)

        // 4. Every grapheme cluster in `prefix` is a complete grapheme cluster of `text`
        const fullClusters = [...segmenter.segment(text)].map((s) => s.segment)
        const prefixClusters = [...segmenter.segment(prefix)].map((s) => s.segment)
        expect(fullClusters.slice(0, prefixClusters.length)).toEqual(prefixClusters)

        // 5. graphemeTailStart snaps any arbitrary code-unit index to a clean grapheme boundary
        const rawMid = Math.min(text.length, Math.floor(cutIdx / 2) + 1)
        const tailIdx = graphemeTailStart(text, rawMid)
        const tail = text.slice(tailIdx)
        expect(hasNoLoneSurrogates(tail)).toBe(true)
        expect(text.slice(0, tailIdx).endsWith("\r") && tail.startsWith("\n")).toBe(false)
        const tailClusters = [...segmenter.segment(tail)].map((s) => s.segment)
        if (tailClusters.length > 0) {
          expect(fullClusters.slice(fullClusters.length - tailClusters.length)).toEqual(tailClusters)
        }
      }
    )
  )

  propTest(
    "around() and previewRipgrepLineText always keep the matched token visible and surrogate-safe on long lines",
    property(
      gen.int({ min: 0, max: 350 }),
      gen.int({ min: 0, max: 350 }),
      gen.constantFrom("x", "日", "🚀"),
      (leftCount, rightCount, padAtom) => {
        const needle = "MATCH_TOKEN_14802"
        const left = padAtom.repeat(leftCount)
        const right = padAtom.repeat(rightCount)
        const line = `${left}${needle}${right}`
        const matchByteOffset = Buffer.byteLength(left, "utf8")

        const snippet = previewRipgrepLineText(line, matchByteOffset)
        expect(hasNoLoneSurrogates(snippet)).toBe(true)
        expect(snippet).toContain(needle)

        const direct = around(line, left.length)
        expect(hasNoLoneSurrogates(direct)).toBe(true)
        expect(direct).toContain(needle)
      }
    )
  )
})
