import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import { FileStateCache } from "../fileStateCache.ts"
import {
  applyHashlineEdits,
  computeLineHash,
  createWorkspaceTools,
  formatHashline,
  hasUtf8Bom,
  parseHashlineAnchor,
  resolveHashlineAnchor
} from "../workspaceTools.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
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

describe("Hashline Anchors & Atomic Multi-Hunk Edits (#14886 / OMP-03)", () => {
  it("emits <line>#<2-char-hash> | <content> on read with < 3% token overhead and whitespace-invariant hashes", async () => {
    expect(computeLineHash("  const alpha = 42;   ")).toBe(computeLineHash("const alpha = 42;"))
    expect(computeLineHash("  const alpha = 'ok'")).toBe(computeLineHash("const alpha = \u2018ok\u2019"))
    expect(parseHashlineAnchor("42#9f | const x = 1")).toEqual({ line: 42, hash: "9f" })

    const ws = makeTempDir("oa-hashline-overhead-")
    const realisticLines = Array.from(
      { length: 80 },
      (_, idx) =>
        `  export const computeSegmentMetric_${idx + 1} = (input: ReadonlyArray<number>): number => input.reduce((acc, v) => acc + v * ${idx + 1}, 0)`
    )
    fs.writeFileSync(path.join(ws, "metrics.ts"), `${realisticLines.join("\n")}\n`, "utf8")

    const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
    const read = tools.get("read")!

    const hashRead = await Effect.runPromise(
      read.executeRaw(JSON.stringify({ filePath: "metrics.ts", offset: 1, limit: 80 }), {
        cwd: ws,
        sessionId: "s-hash",
        agentId: "a-hash"
      })
    )
    const legacyRead = await Effect.runPromise(
      read.executeRaw(JSON.stringify({ filePath: "metrics.ts", offset: 1, limit: 80 }), {
        cwd: ws,
        sessionId: "s-legacy",
        agentId: "a-legacy",
        enableHashlines: false
      })
    )

    expect(hashRead.ok).toBe(true)
    expect(hashRead.content).toMatch(/\n\s*1#[0-9a-z]{2} \|   export const computeSegmentMetric_1/)
    expect(hashRead.content).toMatch(/\n80#[0-9a-z]{2} \|   export const computeSegmentMetric_80/)

    const approxTokens = (text: string): number => Math.ceil(text.length / 4)
    const overheadRatio =
      (approxTokens(hashRead.content) - approxTokens(legacyRead.content)) /
      approxTokens(legacyRead.content)
    expect(overheadRatio).toBeLessThan(0.03)
  })

  it("edits duplicate blocks cleanly via startAnchor/endAnchor where oldString fails with 'matched 2 locations'", async () => {
    const ws = makeTempDir("oa-hashline-dup-")
    const dupSource = [
      "// import section",
      "export const DEFAULT_TOOL_REPAIR_MAX_DEPTH = 6",
      "export const formatToolRepairNote = true",
      "export const middleMarker = 'separator'",
      "// re-export section",
      "export const DEFAULT_TOOL_REPAIR_MAX_DEPTH = 6",
      "export const formatToolRepairNote = true",
      ""
    ].join("\n")
    fs.writeFileSync(path.join(ws, "workspaceTools.ts"), dupSource, "utf8")

    const cache = new FileStateCache()
    const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
    const read = tools.get("read")!
    const edit = tools.get("edit")!
    const ctx = { cwd: ws, sessionId: "s-dup", agentId: "a-dup", fileStateCache: cache }

    const readOut = await Effect.runPromise(
      read.executeRaw(JSON.stringify({ filePath: "workspaceTools.ts" }), ctx)
    )
    expect(readOut.ok).toBe(true)

    // Legacy oldString fails with ambiguous 2-location match
    const legacyAmbiguous = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "workspaceTools.ts",
          oldString:
            "export const DEFAULT_TOOL_REPAIR_MAX_DEPTH = 6\nexport const formatToolRepairNote = true",
          newString:
            "export const DEFAULT_TOOL_REPAIR_MAX_DEPTH = 8\nexport const formatToolRepairNote = true"
        }),
        ctx
      )
    )
    expect(legacyAmbiguous.ok).toBe(false)
    expect(legacyAmbiguous.content).toContain("oldString matched 2 locations")

    // Hashline anchor targets ONLY the second duplicate block (lines 6-7) unambiguously
    const lines = dupSource.split("\n")
    const anchor6 = `6#${computeLineHash(lines[5]!)}`
    const anchor7 = `7#${computeLineHash(lines[6]!)}`

    const anchorEdit = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "workspaceTools.ts",
          edits: [
            {
              startAnchor: anchor6,
              endAnchor: anchor7,
              op: "replace",
              content:
                "export const DEFAULT_TOOL_REPAIR_MAX_DEPTH = 8\nexport const formatToolRepairNote = false"
            }
          ]
        }),
        ctx
      )
    )
    expect(anchorEdit.ok).toBe(true)
    expect(anchorEdit.mutated).toBe(true)
    const updated = fs.readFileSync(path.join(ws, "workspaceTools.ts"), "utf8").split("\n")
    // First block untouched:
    expect(updated[1]).toBe("export const DEFAULT_TOOL_REPAIR_MAX_DEPTH = 6")
    expect(updated[2]).toBe("export const formatToolRepairNote = true")
    // Second block updated:
    expect(updated[5]).toBe("export const DEFAULT_TOOL_REPAIR_MAX_DEPTH = 8")
    expect(updated[6]).toBe("export const formatToolRepairNote = false")
  })

  it("relocates shifted anchors within ±10 lines and returns refreshed ±6-line hashline window on stale anchors", async () => {
    const ws = makeTempDir("oa-hashline-stale-")
    const initialLines = Array.from({ length: 30 }, (_, i) => `export const line_${i + 1} = ${i + 1}`)
    // Suppose the model remembered anchor at line 12, then 4 header lines were inserted above it
    const oldLine12 = initialLines[11]!
    const staleAnchorFromBeforeShift = `12#${computeLineHash(oldLine12)}`
    const shiftedLines = [
      "// banner 1",
      "// banner 2",
      "// banner 3",
      "// banner 4",
      ...initialLines
    ]
    const relocCheck = resolveHashlineAnchor(shiftedLines, staleAnchorFromBeforeShift)
    expect(relocCheck).toEqual({ ok: true, line: 16, relocated: true })

    // Now test stale anchor failure (> ±10 or modified line) returning exact ±6 refreshed window
    const targetPath = path.join(ws, "service.ts")
    fs.writeFileSync(targetPath, `${initialLines.join("\n")}\n`, "utf8")

    const cache = new FileStateCache()
    const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
    const read = tools.get("read")!
    const edit = tools.get("edit")!
    const ctx = { cwd: ws, sessionId: "s-stale", agentId: "a-stale", fileStateCache: cache }

    await Effect.runPromise(read.executeRaw(JSON.stringify({ filePath: "service.ts" }), ctx))

    const wrongHash = computeLineHash("completely different line") === computeLineHash(initialLines[14]!)
      ? "zz"
      : computeLineHash("completely different line")
    const staleRes = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "service.ts",
          edits: [{ startAnchor: `15#${wrongHash}`, op: "replace", content: "export const line_15 = 999" }]
        }),
        ctx
      )
    )
    expect(staleRes.ok).toBe(false)
    // Exact ±6 window around line 15 => lines 9..21
    expect(staleRes.content).toContain("Refreshed lines 9-21 (of 31):")
    expect(staleRes.content).toContain(formatHashline(15, initialLines[14]!, 2))

    // Also verify compaction-evicted cache recovery: clear cache, try stale edit -> gets ±6 window AND records read so immediate retry succeeds without calling read!
    cache.clear()
    const evictedAttempt = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "service.ts",
          edits: [{ startAnchor: `15#${wrongHash}`, op: "replace", content: "export const line_15 = 999" }]
        }),
        ctx
      )
    )
    expect(evictedAttempt.ok).toBe(false)
    expect(evictedAttempt.content).toContain("File must be read before editing")
    expect(evictedAttempt.content).toContain("Refreshed lines 9-21")

    const freshAnchor15 = `15#${computeLineHash(initialLines[14]!)}`
    const immediateRecovery = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "service.ts",
          edits: [{ startAnchor: freshAnchor15, op: "replace", content: "export const line_15 = 999" }]
        }),
        ctx
      )
    )
    expect(immediateRecovery.ok).toBe(true)
    expect(fs.readFileSync(targetPath, "utf8")).toContain("export const line_15 = 999")
  })

  it("applies multi-hunk replace + insert_after + delete atomically bottom-up while preserving CRLF and UTF-8 BOM", async () => {
    const ws = makeTempDir("oa-hashline-multihunk-")
    const targetPath = path.join(ws, "crlfBom.ts")
    const bodyLines = [
      "export const a = 1",
      "export const removeMe1 = true",
      "export const removeMe2 = true",
      "export const middle = 'keep'",
      "export const tail = 5"
    ]
    const rawCrlfBom = `\uFEFF${bodyLines.join("\r\n")}\r\n`
    fs.writeFileSync(targetPath, Buffer.from(rawCrlfBom, "utf8"))

    const cache = new FileStateCache()
    const tools = new Map(createWorkspaceTools().map((t) => [t.name, t]))
    const read = tools.get("read")!
    const edit = tools.get("edit")!
    const ctx = { cwd: ws, sessionId: "s-multi", agentId: "a-multi", fileStateCache: cache }

    await Effect.runPromise(read.executeRaw(JSON.stringify({ filePath: "crlfBom.ts" }), ctx))

    const res = await Effect.runPromise(
      edit.executeRaw(
        JSON.stringify({
          filePath: "crlfBom.ts",
          edits: [
            {
              startAnchor: "0#00",
              op: "insert_after",
              content: "// top header"
            },
            {
              startAnchor: `1#${computeLineHash(bodyLines[0]!)}`,
              op: "replace",
              // Deliberately include echoed hashline gutter to verify automatic stripping
              content: "1#aa | export const a = 10\n2#bb | export const aExtra = 11"
            },
            {
              startAnchor: `2#${computeLineHash(bodyLines[1]!)}`,
              endAnchor: `3#${computeLineHash(bodyLines[2]!)}`,
              op: "delete"
            },
            {
              startAnchor: `4#${computeLineHash(bodyLines[3]!)}`,
              op: "insert_after",
              content: "export const afterMiddle = 'inserted'"
            }
          ]
        }),
        ctx
      )
    )

    expect(res.ok).toBe(true)
    const postBuf = fs.readFileSync(targetPath)
    expect(hasUtf8Bom(postBuf)).toBe(true)
    const postText = postBuf.toString("utf8").slice(1)
    expect(postText).toBe(
      [
        "// top header",
        "export const a = 10",
        "export const aExtra = 11",
        "export const middle = 'keep'",
        "export const afterMiddle = 'inserted'",
        "export const tail = 5",
        ""
      ].join("\r\n")
    )

    // Verify overlapping hunks fail closed without touching the file
    const overlapCheck = applyHashlineEdits(bodyLines.join("\n"), [
      {
        startAnchor: `2#${computeLineHash(bodyLines[1]!)}`,
        endAnchor: `4#${computeLineHash(bodyLines[3]!)}`,
        op: "replace",
        content: "export const x = 1"
      },
      {
        startAnchor: `3#${computeLineHash(bodyLines[2]!)}`,
        op: "delete"
      }
    ])
    expect(overlapCheck.ok).toBe(false)
    if (!overlapCheck.ok) {
      expect(overlapCheck.error).toContain("Overlapping edit hunks")
    }
  })
})
