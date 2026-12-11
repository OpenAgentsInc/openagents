// Firm reason: 6 (Unit and real-PDF tests for @openagentsinc/agent pdfReader, read_pdf tool, and Neon PDF capability, #14336).
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import {
  buildReadPdfTool,
  checkBroadOrTccScan,
  createNeonProviderPlugin,
  formatPdfSummaryForAgent,
  inspectPdfBuffer,
  inspectPdfFile,
  isToolAllowedForSpecialistRole,
  OPENAGENTS_PROVIDER_ID,
  parsePdfPageRange,
  PdfReadError,
  READ_PDF_TOOL_NAME,
  renderPdfPagesToPng,
  searchPdfFile
} from "../src/index.ts"

/**
 * Builds a standards-compliant 2-page PDF with two Type0/CIDFont subset fonts
 * (`/F1` and `/F2`) whose separate ToUnicode CMaps map the EXACT SAME glyph
 * codes `<0003><0004><0005><0006>` to different Unicode strings ("GROT" vs "SKIA"),
 * reproducing Chromium/Skia/Figma PDFs that break naive global-CMap parsers.
 */
function buildChromiumSkiaMultiFontPdf(): Buffer {
  const cmapF1 = Buffer.from(
    [
      "/CIDInit /ProcSet findresource begin",
      "12 dict begin",
      "begincmap",
      "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
      "/CMapName /Adobe-Identity-UCS def",
      "/CMapType 2 def",
      "1 begincodespacerange",
      "<0000> <FFFF>",
      "endcodespacerange",
      "4 beginbfchar",
      "<0003> <0047>",
      "<0004> <0052>",
      "<0005> <004F>",
      "<0006> <0054>",
      "endbfchar",
      "endcmap",
      "CMapName currentdict /CMap defineresource pop",
      "end",
      "end"
    ].join("\n"),
    "latin1"
  )

  const cmapF2 = Buffer.from(
    [
      "/CIDInit /ProcSet findresource begin",
      "12 dict begin",
      "begincmap",
      "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
      "/CMapName /Adobe-Identity-UCS def",
      "/CMapType 2 def",
      "1 begincodespacerange",
      "<0000> <FFFF>",
      "endcodespacerange",
      "4 beginbfchar",
      "<0003> <0053>",
      "<0004> <004B>",
      "<0005> <0049>",
      "<0006> <0041>",
      "endbfchar",
      "endcmap",
      "CMapName currentdict /CMap defineresource pop",
      "end",
      "end"
    ].join("\n"),
    "latin1"
  )

  const page1Stream = zlib.deflateSync(
    Buffer.from(
      [
        "BT",
        "/F1 18 Tf 72 720 Td <0003000400050006> Tj",
        "/F2 18 Tf 0 -28 Td <0003000400050006> Tj",
        "/F3 12 Tf 0 -28 Td (Graphene Grotto Architecture Board) Tj",
        "ET"
      ].join("\n"),
      "latin1"
    )
  )

  const page2Stream = zlib.deflateSync(
    Buffer.from(
      [
        "BT",
        "/F3 14 Tf 72 720 Td (Page Two Milestones and Ship Dates) Tj",
        "0 -24 Td (Target release window: Q4 Alpha) Tj",
        "ET"
      ].join("\n"),
      "latin1"
    )
  )

  const objects: Array<{ readonly id: number; readonly body: Buffer }> = [
    { id: 1, body: Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1") },
    { id: 2, body: Buffer.from("<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>", "latin1") },
    {
      id: 3,
      body: Buffer.from(
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 8 0 R /F3 11 0 R >> >> /Contents 12 0 R >>",
        "latin1"
      )
    },
    {
      id: 4,
      body: Buffer.from(
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F3 11 0 R >> >> /Contents 13 0 R >>",
        "latin1"
      )
    },
    {
      id: 5,
      body: Buffer.from(
        "<< /Type /Font /Subtype /Type0 /BaseFont /AAAAAA+Inter /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>",
        "latin1"
      )
    },
    {
      id: 6,
      body: Buffer.from(
        "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AAAAAA+Inter /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 600 >>",
        "latin1"
      )
    },
    {
      id: 7,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${cmapF1.length} >>\nstream\n`, "latin1"),
        cmapF1,
        Buffer.from("\nendstream", "latin1")
      ])
    },
    {
      id: 8,
      body: Buffer.from(
        "<< /Type /Font /Subtype /Type0 /BaseFont /BBBBBB+Inter /Encoding /Identity-H /DescendantFonts [9 0 R] /ToUnicode 10 0 R >>",
        "latin1"
      )
    },
    {
      id: 9,
      body: Buffer.from(
        "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /BBBBBB+Inter /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 600 >>",
        "latin1"
      )
    },
    {
      id: 10,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${cmapF2.length} >>\nstream\n`, "latin1"),
        cmapF2,
        Buffer.from("\nendstream", "latin1")
      ])
    },
    {
      id: 11,
      body: Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", "latin1")
    },
    {
      id: 12,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${page1Stream.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
        page1Stream,
        Buffer.from("\nendstream", "latin1")
      ])
    },
    {
      id: 13,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${page2Stream.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
        page2Stream,
        Buffer.from("\nendstream", "latin1")
      ])
    },
    {
      id: 14,
      body: Buffer.from(
        "<< /Title (Graphene Grotto Board) /Author (OpenAgents Team) /Producer (Skia/PDF m131 Figma) >>",
        "latin1"
      )
    }
  ]

  const parts: Array<Buffer> = [Buffer.from("%PDF-1.5\n%\xE2\xE3\xCF\xD3\n", "latin1")]
  const offsets: Array<number> = [0]
  let pos = parts[0]!.length

  for (const obj of objects) {
    offsets.push(pos)
    const entry = Buffer.concat([
      Buffer.from(`${obj.id} 0 obj\n`, "latin1"),
      obj.body,
      Buffer.from("\nendobj\n", "latin1")
    ])
    parts.push(entry)
    pos += entry.length
  }

  const xrefOffset = pos
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, "0000000000 65535 f \n"]
  for (let i = 1; i <= objects.length; i += 1) {
    xrefLines.push(`${String(offsets[i]!).padStart(10, "0")} 00000 n \n`)
  }
  xrefLines.push(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 14 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  )
  parts.push(Buffer.from(xrefLines.join(""), "latin1"))
  return Buffer.concat(parts)
}

describe("@openagentsinc/agent PDF reading, read_pdf tool & Neon multimodal capability", () => {
  it("parses page range specifications cleanly", () => {
    expect(parsePdfPageRange(undefined, 5)).toEqual([1, 2, 3, 4, 5])
    expect(parsePdfPageRange("2-4,1", 10)).toEqual([1, 2, 3, 4])
    expect(parsePdfPageRange("3-", 5)).toEqual([3, 4, 5])
    expect(parsePdfPageRange("99", 3)).toEqual([1, 2, 3])
  })

  it("extracts per-font CID/ToUnicode text, metadata, page ranges, search, and visual PNG renders", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "oa-agent-pdf-test-"))
    const pdfPath = path.join(tmpDir, "board_dec1.pdf")
    const pdfBytes = buildChromiumSkiaMultiFontPdf()
    await fs.writeFile(pdfPath, pdfBytes)

    try {
      // 1. pdfjs-dist extraction: distinct per-font ToUnicode mappings for same CID codes <0003>..<0006>
      const inspected = await inspectPdfFile(pdfPath)
      expect(inspected.engine).toBe("pdfjs")
      expect(inspected.pageCount).toBe(2)
      expect(inspected.pagesReturned).toEqual([1, 2])
      expect(inspected.text).toContain("GROT")
      expect(inspected.text).toContain("SKIA")
      expect(inspected.text).toContain("Graphene Grotto Architecture Board")
      expect(inspected.text).toContain("Page Two Milestones and Ship Dates")
      expect(inspected.metadata?.title).toBe("Graphene Grotto Board")
      expect(inspected.metadata?.author).toBe("OpenAgents Team")
      expect(inspected.metadata?.producer).toContain("Skia")
      expect(inspected.likelyVisualOrScanned).toBe(true)

      // 2. Page-range slicing
      const page2Only = await inspectPdfBuffer(new Uint8Array(pdfBytes), { pages: "2" })
      expect(page2Only.pagesReturned).toEqual([2])
      expect(page2Only.text).toContain("Milestones")
      expect(page2Only.text).not.toContain("Architecture Board")

      // 3. Full-text search
      const searchRes = await searchPdfFile(pdfPath, "Milestones")
      expect(searchRes.totalMatches).toBe(1)
      expect(searchRes.matches[0]?.page).toBe(2)
      expect(searchRes.matches[0]?.snippets[0]).toContain("Milestones")

      // 4. Summary formatting
      const summary = formatPdfSummaryForAgent(inspected, "board_dec1.pdf")
      expect(summary).toContain("Graphene Grotto Board")
      expect(summary).toContain("Visual/Diagram Notice")

      // 5. Real host pdftoppm PNG rendering (if pdftoppm is installed)
      const rendered = await renderPdfPagesToPng(pdfPath, { pages: "1", dpi: 100 })
      if (rendered.ok) {
        expect(rendered.pages).toHaveLength(1)
        const pngBuf = Buffer.from(rendered.pages[0]!.base64, "base64")
        expect(pngBuf.subarray(0, 8)).toEqual(
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        )
      }

      // 6. read_pdf tool execution across info / text / search / visual modes
      const tool = buildReadPdfTool({
        resolveSessionCwd: () => tmpDir,
        getSessionProviderId: () => OPENAGENTS_PROVIDER_ID
      })
      const fakeCtx = { sessionID: "sess_pdf_1" } as never

      const infoRes = await Effect.runPromise(
        tool.execute({ path: "board_dec1.pdf", mode: "info" }, fakeCtx)
      )
      const infoJson = JSON.parse(
        (infoRes.content as ReadonlyArray<{ readonly type: string; readonly text?: string }>)[0]!.text!
      ) as { pageCount: number; likelyVisualOrScanned: boolean; metadata?: { title?: string } }
      expect(infoJson.pageCount).toBe(2)
      expect(infoJson.likelyVisualOrScanned).toBe(true)
      expect(infoJson.metadata?.title).toBe("Graphene Grotto Board")

      const textRes = await Effect.runPromise(
        tool.execute({ path: "board_dec1.pdf", mode: "text", pages: "1" }, fakeCtx)
      )
      const textBody = (
        textRes.content as ReadonlyArray<{ readonly type: string; readonly text?: string }>
      )[0]!.text!
      expect(textBody).toContain("GROT")
      expect(textBody).toContain("SKIA")

      const searchToolRes = await Effect.runPromise(
        tool.execute({ path: "board_dec1.pdf", mode: "search", query: "Q4 Alpha" }, fakeCtx)
      )
      const searchJson = JSON.parse(
        (
          searchToolRes.content as ReadonlyArray<{ readonly type: string; readonly text?: string }>
        )[0]!.text!
      ) as { totalMatches: number; matches: Array<{ page: number }> }
      expect(searchJson.totalMatches).toBe(1)
      expect(searchJson.matches[0]?.page).toBe(2)

      const visualRes = await Effect.runPromise(
        tool.execute({ path: "board_dec1.pdf", mode: "visual", pages: "1", dpi: 96 }, fakeCtx)
      )
      const visualParts = visualRes.content as ReadonlyArray<{
        readonly type: string
        readonly mime?: string
        readonly uri?: string
      }>
      expect(
        visualParts.some(
          (p) => p.type === "file" && (p.mime === "image/png" || p.mime === "application/pdf")
        )
      ).toBe(true)

      // 7. Rejects invalid non-PDF bytes cleanly
      await expect(inspectPdfBuffer(Buffer.from("not a pdf"))).rejects.toBeInstanceOf(PdfReadError)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it("advertises native pdf input capability on OpenAgents Neon models and enforces read_pdf role/TCC policies", async () => {
    const addedModels: Array<{ readonly id?: string; readonly capabilities?: { readonly input?: ReadonlyArray<string> } }> = []
    const plugin = createNeonProviderPlugin({
      getApiOrigin: () => "https://openagents.com",
      getAuthHeader: () => "Bearer test",
      requireAuth: false
    })
    const fakeCtx = {
      provider: {
        transform: (
          fn: (editor: {
            add: (entry: {
              models: Array<{ id?: string; capabilities?: { input?: ReadonlyArray<string> } }>
            }) => void
          }) => void
        ) =>
          Effect.sync(() => {
            fn({
              add: (entry) => {
                addedModels.push(...entry.models)
              }
            })
          })
      },
      model: {
        transform: () => Effect.void
      },
      session: {
        hook: () => Effect.void
      },
      http: {
        hook: () => Effect.void
      }
    } as never

    await Effect.runPromise(Effect.scoped(plugin.effect(fakeCtx)))
    expect(addedModels.length).toBeGreaterThan(0)
    const geminiModels = addedModels.filter((m) => String(m.id ?? "").startsWith("google/"))
    expect(geminiModels.length).toBeGreaterThan(0)
    for (const model of geminiModels) {
      expect(model.capabilities?.input).toContain("pdf")
      expect(model.capabilities?.input).toContain("image")
      expect(model.capabilities?.input).toContain("text")
    }
    const confModel = addedModels.find((m) => String(m.id ?? "") === "confidential/psionic-qwen4")
    expect(confModel).toBeDefined()
    expect(confModel?.capabilities?.input).toContain("text")

    expect(isToolAllowedForSpecialistRole("explore", READ_PDF_TOOL_NAME).allowed).toBe(true)
    expect(isToolAllowedForSpecialistRole("verify", READ_PDF_TOOL_NAME).allowed).toBe(true)
    expect(isToolAllowedForSpecialistRole("coordinator", READ_PDF_TOOL_NAME).allowed).toBe(true)
    expect(isToolAllowedForSpecialistRole("worker", READ_PDF_TOOL_NAME).allowed).toBe(true)
    expect(isToolAllowedForSpecialistRole("past_chat", READ_PDF_TOOL_NAME).allowed).toBe(false)

    const cwd = "/tmp/oa-ws"
    expect(checkBroadOrTccScan(READ_PDF_TOOL_NAME, { path: "docs/board.pdf" }, cwd, "/Users/alice")).toBeNull()
    expect(
      checkBroadOrTccScan(READ_PDF_TOOL_NAME, { path: "/Users/alice/Desktop/secret.pdf" }, cwd, "/Users/alice")
    ).toContain("Refused")
  })
})
