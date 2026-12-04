import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import zlib from "node:zlib"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { DocumentText } from "../server/DocumentText.ts"
import { WorkerBackend, type AttachedWorkerSession } from "../server/SandboxBridge.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import {
  assertStorageRootOutsideGitTree,
  SessionUploadStore
} from "../server/SessionUploadStore.ts"
import { MAX_DOCUMENT_UPLOAD_BYTES } from "@openagentsinc/shared/composer.ts"

// ---- Zero-dep CRC32 + ZIP builder for real binary OOXML/ODF/EPUB test fixtures ----

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

const crc32 = (buf: Buffer): number => {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

const buildZip = (
  files: ReadonlyArray<{
    readonly name: string
    readonly content: string | Buffer
    readonly deflate?: boolean | undefined
    readonly encryptedFlag?: boolean | undefined
  }>
): Buffer => {
  const localParts: Array<Buffer> = []
  const centralParts: Array<Buffer> = []
  let offset = 0

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8")
    const raw = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, "utf8")
    const useDeflate = file.deflate !== false
    const compressed = useDeflate ? zlib.deflateRawSync(raw) : raw
    const method = useDeflate ? 8 : 0
    const flags = file.encryptedFlag ? 1 : 0
    const checksum = crc32(raw)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(flags, 6)
    localHeader.writeUInt16LE(method, 8)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(raw.length, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, compressed)

    const cenHeader = Buffer.alloc(46)
    cenHeader.writeUInt32LE(0x02014b50, 0)
    cenHeader.writeUInt16LE(20, 4)
    cenHeader.writeUInt16LE(20, 6)
    cenHeader.writeUInt16LE(flags, 8)
    cenHeader.writeUInt16LE(method, 10)
    cenHeader.writeUInt32LE(checksum, 16)
    cenHeader.writeUInt32LE(compressed.length, 20)
    cenHeader.writeUInt32LE(raw.length, 24)
    cenHeader.writeUInt16LE(nameBuf.length, 28)
    cenHeader.writeUInt32LE(offset, 42)

    centralParts.push(cenHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + compressed.length
  }

  const centralDir = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralDir.length, 12)
  eocd.writeUInt32LE(offset, 16)

  return Buffer.concat([...localParts, centralDir, eocd])
}

// ---- Minimal real PDF fixture builder (raw + FlateDecode + ToUnicode CMap) ----

const buildMinimalPdf = (opts: {
  readonly streams: ReadonlyArray<{ readonly dict: string; readonly data: Buffer }>
  readonly encrypted?: boolean | undefined
}): Buffer => {
  const parts: Array<Buffer> = [Buffer.from("%PDF-1.4\n", "latin1")]
  let objId = 1
  for (const s of opts.streams) {
    parts.push(
      Buffer.from(`${objId} 0 obj\n<< /Length ${s.data.length} ${s.dict} >>\nstream\n`, "latin1"),
      s.data,
      Buffer.from("\nendstream\nendobj\n", "latin1")
    )
    objId += 1
  }
  const trailer = opts.encrypted
    ? "trailer\n<< /Encrypt 99 0 R >>\n%%EOF\n"
    : "trailer\n<< /Size 5 >>\n%%EOF\n"
  parts.push(Buffer.from(trailer, "latin1"))
  return Buffer.concat(parts)
}

describe("Isolated Document Extraction & Multi-Format Uploads", () => {
  const docText = DocumentText.make()

  it.effect("extracts text from PDF (FlateDecode + ToUnicode CMap) and rejects encrypted PDFs", () =>
    Effect.gen(function*() {
      const cmapStream = Buffer.from(
        `begincmap\n2 beginbfchar\n<01> <004F>\n<02> <0041>\nendbfchar\nendcmap\n`,
        "latin1"
      )
      const contentStream = zlib.deflateSync(
        Buffer.from("BT /F1 12 Tf (Hello PDF World) Tj T* <0102> Tj ET", "latin1")
      )
      const pdf = buildMinimalPdf({
        streams: [
          { dict: "", data: cmapStream },
          { dict: "/Filter /FlateDecode", data: contentStream }
        ]
      })

      const res = yield* docText.extractBuffer(pdf, "spec.pdf")
      assert.isTrue(res.text.includes("Hello PDF World"))
      assert.isTrue(res.text.includes("OA"))
      assert.isFalse(res.truncated)

      const encryptedPdf = buildMinimalPdf({
        streams: [{ dict: "", data: Buffer.from("BT (Secret) Tj ET", "latin1") }],
        encrypted: true
      })
      const encResult = yield* docText.extractBuffer(encryptedPdf, "locked.pdf").pipe(Effect.result)
      assert.strictEqual(encResult._tag, "Failure")
      if (encResult._tag === "Failure") {
        assert.strictEqual(encResult.failure.code, "encrypted")
      }
    }))

  it.effect("extracts multi-font Chromium/Skia CID ToUnicode PDFs with page count, metadata, visual hint, and page ranges", () =>
    Effect.gen(function*() {
      const cmap1 = Buffer.from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n4 beginbfchar\n<0003> <0047>\n<0004> <0052>\n<0005> <004F>\n<0006> <0054>\nendbfchar\nendcmap\nend\nend\n",
        "latin1"
      )
      const cmap2 = Buffer.from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n4 beginbfchar\n<0003> <0053>\n<0004> <004B>\n<0005> <0049>\n<0006> <0041>\nendbfchar\nendcmap\nend\nend\n",
        "latin1"
      )
      const p1 = zlib.deflateSync(
        Buffer.from("BT /F1 18 Tf 72 720 Td <0003000400050006> Tj /F2 18 Tf 0 -24 Td <0003000400050006> Tj ET", "latin1")
      )
      const p2 = zlib.deflateSync(
        Buffer.from("BT /F3 14 Tf 72 720 Td (Second Page Details) Tj ET", "latin1")
      )
      const objs: Array<Buffer> = [
        Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1"),
        Buffer.from("<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>", "latin1"),
        Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 8 0 R /F3 11 0 R >> >> /Contents 12 0 R >>", "latin1"),
        Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F3 11 0 R >> >> /Contents 13 0 R >>", "latin1"),
        Buffer.from("<< /Type /Font /Subtype /Type0 /BaseFont /AAA+Inter /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>", "latin1"),
        Buffer.from("<< /Type /Font /Subtype /CIDFontType2 /BaseFont /AAA+Inter /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 600 >>", "latin1"),
        Buffer.concat([Buffer.from(`<< /Length ${cmap1.length} >>\nstream\n`, "latin1"), cmap1, Buffer.from("\nendstream", "latin1")]),
        Buffer.from("<< /Type /Font /Subtype /Type0 /BaseFont /BBB+Inter /Encoding /Identity-H /DescendantFonts [9 0 R] /ToUnicode 10 0 R >>", "latin1"),
        Buffer.from("<< /Type /Font /Subtype /CIDFontType2 /BaseFont /BBB+Inter /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 600 >>", "latin1"),
        Buffer.concat([Buffer.from(`<< /Length ${cmap2.length} >>\nstream\n`, "latin1"), cmap2, Buffer.from("\nendstream", "latin1")]),
        Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", "latin1"),
        Buffer.concat([Buffer.from(`<< /Length ${p1.length} /Filter /FlateDecode >>\nstream\n`, "latin1"), p1, Buffer.from("\nendstream", "latin1")]),
        Buffer.concat([Buffer.from(`<< /Length ${p2.length} /Filter /FlateDecode >>\nstream\n`, "latin1"), p2, Buffer.from("\nendstream", "latin1")]),
        Buffer.from("<< /Title (Graphene Grotto Board) /Author (Design) /Producer (Skia/PDF Figma) >>", "latin1")
      ]
      const chunks: Array<Buffer> = [Buffer.from("%PDF-1.5\n", "latin1")]
      const offs: Array<number> = [0]
      let cursor = chunks[0]!.length
      for (let i = 0; i < objs.length; i += 1) {
        offs.push(cursor)
        const entry = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), objs[i]!, Buffer.from("\nendobj\n", "latin1")])
        chunks.push(entry)
        cursor += entry.length
      }
      const xrefLines = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`]
      for (let i = 1; i <= objs.length; i += 1) {
        xrefLines.push(`${String(offs[i]!).padStart(10, "0")} 00000 n \n`)
      }
      xrefLines.push(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 14 0 R >>\nstartxref\n${cursor}\n%%EOF\n`)
      chunks.push(Buffer.from(xrefLines.join(""), "latin1"))
      const pdfBytes = Buffer.concat(chunks)

      const full = yield* docText.extractBuffer(pdfBytes, "board_dec1.pdf")
      assert.strictEqual(full.pageCount, 2)
      assert.deepStrictEqual(full.pagesReturned, [1, 2])
      assert.isTrue(full.text.includes("GROT"))
      assert.isTrue(full.text.includes("SKIA"))
      assert.isTrue(full.text.includes("Second Page Details"))
      assert.strictEqual(full.metadata?.title, "Graphene Grotto Board")
      assert.strictEqual(full.likelyVisualOrScanned, true)

      const page2 = yield* docText.extractBuffer(pdfBytes, "board_dec1.pdf", { pages: "2" })
      assert.strictEqual(page2.pageCount, 2)
      assert.deepStrictEqual(page2.pagesReturned, [2])
      assert.isTrue(page2.text.includes("Second Page Details"))
      assert.isFalse(page2.text.includes("GROT"))
    }))

  it.effect("extracts DOCX headings, paragraphs, tables, footnotes while skipping deleted & hidden runs", () =>
    Effect.gen(function*() {
      const docx = buildZip([
        {
          name: "word/document.xml",
          content: `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Design Spec</w:t></w:r></w:p>
    <w:p>
      <w:r><w:t>Visible body copy.</w:t></w:r>
      <w:del><w:r><w:t>DELETED_TEXT</w:t></w:r></w:del>
      <w:r><w:rPr><w:vanish/></w:rPr><w:t>HIDDEN_TEXT</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>ColA</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>ColB</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`
        },
        {
          name: "word/footnotes.xml",
          content: `<?xml version="1.0" encoding="UTF-8"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:footnote w:id="1"><w:p><w:r><w:t>Footnote detail</w:t></w:r></w:p></w:footnote>
</w:footnotes>`
        }
      ])

      const res = yield* docText.extractBuffer(docx, "architecture.docx")
      assert.isTrue(res.text.includes("# Design Spec"))
      assert.isTrue(res.text.includes("Visible body copy."))
      assert.isTrue(res.text.includes("ColA\tColB"))
      assert.isTrue(res.text.includes("Footnote detail"))
      assert.isFalse(res.text.includes("DELETED_TEXT"))
      assert.isFalse(res.text.includes("HIDDEN_TEXT"))
    }))

  it.effect("extracts XLSX sheets, shared strings, inline strings, booleans, and numbers", () =>
    Effect.gen(function*() {
      const xlsx = buildZip([
        {
          name: "xl/workbook.xml",
          content: `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
            <sheets><sheet name="Metrics" sheetId="1" r:id="rId1"/></sheets>
          </workbook>`
        },
        {
          name: "xl/_rels/workbook.xml.rels",
          content: `<Relationships>
            <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
          </Relationships>`
        },
        {
          name: "xl/sharedStrings.xml",
          content: `<sst><si><t>Latency</t></si><si><t>Passed</t></si></sst>`
        },
        {
          name: "xl/worksheets/sheet1.xml",
          content: `<worksheet><sheetData>
            <row r="1">
              <c r="A1" t="s"><v>0</v></c>
              <c r="B1" t="s"><v>1</v></c>
              <c r="C1" t="inlineStr"><is><t>Notes</t></is></c>
            </row>
            <row r="2">
              <c r="A2"><v>42.5</v></c>
              <c r="B2" t="b"><v>1</v></c>
              <c r="C2" t="inlineStr"><is><t>Green</t></is></c>
            </row>
          </sheetData></worksheet>`
        }
      ])

      const res = yield* docText.extractBuffer(xlsx, "report.xlsx")
      assert.isTrue(res.text.includes("## Sheet: Metrics"))
      assert.isTrue(res.text.includes("Latency\tPassed\tNotes"))
      assert.isTrue(res.text.includes("42.5\tTRUE\tGreen"))
    }))

  it.effect("extracts PPTX slides + speaker notes, ODT/ODS/ODP, EPUB, CSV, and IPYNB", () =>
    Effect.gen(function*() {
      // PPTX
      const pptx = buildZip([
        {
          name: "ppt/presentation.xml",
          content: `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
            <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
          </p:presentation>`
        },
        {
          name: "ppt/_rels/presentation.xml.rels",
          content: `<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>`
        },
        {
          name: "ppt/slides/slide1.xml",
          content: `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
            <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Q4 Roadmap</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
          </p:sld>`
        },
        {
          name: "ppt/slides/_rels/slide1.xml.rels",
          content: `<Relationships><Relationship Id="rId2" Target="../notesSlides/notesSlide1.xml"/></Relationships>`
        },
        {
          name: "ppt/notesSlides/notesSlide1.xml",
          content: `<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
            <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Mention zero dependencies</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
          </p:notes>`
        }
      ])
      const pptxRes = yield* docText.extractBuffer(pptx, "deck.pptx")
      assert.isTrue(pptxRes.text.includes("## Slide 1"))
      assert.isTrue(pptxRes.text.includes("Q4 Roadmap"))
      assert.isTrue(pptxRes.text.includes("Mention zero dependencies"))

      // ODT / ODS / ODP
      const odt = buildZip([
        {
          name: "content.xml",
          content: `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
            <office:body><office:text><text:h text:outline-level="2">Overview</text:h><text:p>OpenDocument text body</text:p></office:text></office:body>
          </office:document-content>`
        }
      ])
      const odtRes = yield* docText.extractBuffer(odt, "notes.odt")
      assert.isTrue(odtRes.text.includes("## Overview"))
      assert.isTrue(odtRes.text.includes("OpenDocument text body"))

      const ods = buildZip([
        {
          name: "content.xml",
          content: `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
            <office:body><office:spreadsheet><table:table table:name="Budget">
              <table:table-row><table:table-cell><text:p>Item</text:p></table:table-cell><table:table-cell><text:p>Cost</text:p></table:table-cell></table:table-row>
              <table:table-row><table:table-cell><text:p>Compute</text:p></table:table-cell><table:table-cell><text:p>120</text:p></table:table-cell></table:table-row>
            </table:table></office:spreadsheet></office:body>
          </office:document-content>`
        }
      ])
      const odsRes = yield* docText.extractBuffer(ods, "budget.ods")
      assert.isTrue(odsRes.text.includes("## Sheet: Budget"))
      assert.isTrue(odsRes.text.includes("Compute\t120"))

      const odp = buildZip([
        {
          name: "content.xml",
          content: `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:presentation="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
            <office:body><office:presentation><draw:page><text:p>ODP Slide Headline</text:p><presentation:notes><text:p>Speaker tip</text:p></presentation:notes></draw:page></office:presentation></office:body>
          </office:document-content>`
        }
      ])
      const odpRes = yield* docText.extractBuffer(odp, "slides.odp")
      assert.isTrue(odpRes.text.includes("## Slide 1"))
      assert.isTrue(odpRes.text.includes("ODP Slide Headline"))
      assert.isTrue(odpRes.text.includes("Speaker tip"))

      // EPUB
      const epub = buildZip([
        {
          name: "META-INF/container.xml",
          content: `<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>`
        },
        {
          name: "OEBPS/content.opf",
          content: `<package><manifest><item id="ch1" href="ch1.xhtml"/></manifest><spine><itemref idref="ch1"/></spine></package>`
        },
        {
          name: "OEBPS/ch1.xhtml",
          content: `<html><head><title>Ignored Head</title><style>body{}</style></head><body><h1>Chapter One</h1><p>Readable prose.</p><script>alert(1)</script><p hidden="true">SECRET_HIDDEN</p></body></html>`
        }
      ])
      const epubRes = yield* docText.extractBuffer(epub, "book.epub")
      assert.isTrue(epubRes.text.includes("## Chapter 1"))
      assert.isTrue(epubRes.text.includes("Readable prose."))
      assert.isFalse(epubRes.text.includes("alert(1)"))
      assert.isFalse(epubRes.text.includes("SECRET_HIDDEN"))

      // CSV (RFC 4180 quotes + escaped quotes + multiline)
      const csvBytes = Buffer.from(
        `name,note,score\n"Alice","Said ""hello"",\nworld",98\nBob,Simple,87\n`,
        "utf8"
      )
      const csvRes = yield* docText.extractBuffer(csvBytes, "data.csv")
      assert.isTrue(csvRes.text.includes("name\tnote\tscore"))
      assert.isTrue(csvRes.text.includes('Alice\tSaid "hello", world\t98'))

      // IPYNB (Markdown + Code + ANSI-stripped output)
      const ipynbBytes = Buffer.from(
        JSON.stringify({
          nbformat: 4,
          cells: [
            { cell_type: "markdown", source: ["# Notebook Title\n", "Analysis summary"] },
            {
              cell_type: "code",
              source: ["print(2 + 2)"],
              outputs: [
                { output_type: "stream", text: ["\u001b[32m4\u001b[0m\n"] }
              ]
            }
          ]
        }),
        "utf8"
      )
      const ipynbRes = yield* docText.extractBuffer(ipynbBytes, "analysis.ipynb")
      assert.isTrue(ipynbRes.text.includes("## Cell 1 (markdown)"))
      assert.isTrue(ipynbRes.text.includes("## Cell 2 (code)"))
      assert.isTrue(ipynbRes.text.includes("print(2 + 2)"))
      assert.isTrue(ipynbRes.text.includes("Output:\n4"))
      assert.isFalse(ipynbRes.text.includes("\u001b[32m"))
    }))

  it.effect("rejects oversized files (> 16 MiB), encrypted archives, and kills timed-out worker child processes", () =>
    Effect.gen(function*() {
      // 1. Oversized file (> 16 MiB) rejected before spawning
      const oversized = new Uint8Array(MAX_DOCUMENT_UPLOAD_BYTES + 1)
      const overRes = yield* docText.extractBuffer(oversized, "huge.txt").pipe(Effect.result)
      assert.strictEqual(overRes._tag, "Failure")
      if (overRes._tag === "Failure") {
        assert.strictEqual(overRes.failure.code, "oversized")
        assert.strictEqual(overRes.failure.status, 413)
      }

      // 2. Encrypted ZIP archive rejected
      const encryptedDocx = buildZip([
        { name: "word/document.xml", content: "<w:document/>", encryptedFlag: true }
      ])
      const encZipRes = yield* docText.extractBuffer(encryptedDocx, "locked.docx").pipe(Effect.result)
      assert.strictEqual(encZipRes._tag, "Failure")
      if (encZipRes._tag === "Failure") {
        assert.strictEqual(encZipRes.failure.code, "encrypted")
      }

      // 3. Timeout enforcement kills hung isolated child process cleanly
      const tmpDir = yield* Effect.promise(() => fs.mkdtemp(path.join(os.tmpdir(), "oa-timeout-test-")))
      const slowWorker = path.join(tmpDir, "slow-worker.mjs")
      const sampleFile = path.join(tmpDir, "sample.txt")
      yield* Effect.promise(async () => {
        await fs.writeFile(slowWorker, "setTimeout(() => process.stdout.write('late'), 10_000);\n")
        await fs.writeFile(sampleFile, "hello")
      })
      try {
        const timeoutRes = yield* docText
          .extractFile(sampleFile, { timeoutMs: 120, workerPath: slowWorker })
          .pipe(Effect.result)
        assert.strictEqual(timeoutRes._tag, "Failure")
        if (timeoutRes._tag === "Failure") {
          assert.strictEqual(timeoutRes.failure.code, "timeout")
          assert.strictEqual(timeoutRes.failure.status, 408)
        }
      } finally {
        yield* Effect.promise(() => fs.rm(tmpDir, { recursive: true, force: true }))
      }
    }))

  it.effect("SessionUploadStore keeps files strictly outside git tree and enriches SessionHub turns", () =>
    Effect.gen(function*() {
      // Attempting to store uploads inside the project git working tree MUST throw!
      assert.throws(() => assertStorageRootOutsideGitTree(path.join(process.cwd(), "tmp-uploads")))

      const uploadRoot = yield* Effect.promise(() =>
        fs.mkdtemp(path.join(os.tmpdir(), "oa-upload-store-test-"))
      )
      const uploadStore = SessionUploadStore.make({ storageRoot: uploadRoot, documentText: docText })
      const forwardedTasks: Array<string> = []

      const fakeBackend = WorkerBackend.of({
        mode: "remote_sandbox",
        health: () =>
          Effect.succeed({
            mode: "remote_sandbox",
            controlPlaneOk: true,
            worker: { binary: "fake", source: "remote_sandbox", ready: true, label: "Fake" }
          }),
        attach: () =>
          Effect.succeed<AttachedWorkerSession>({
            mode: "remote_sandbox",
            pid: null,
            sandboxId: "sbx_doc",
            sendTask: (req) =>
              Effect.sync(() => {
                forwardedTasks.push(req.task)
              }),
            sendAnswer: () => Effect.void,
            sendSteer: () => Effect.void,
            sendStop: () => Effect.void
          })
      })

      const storeLayer = SessionEventStore.layerMemory
      const hubLayer = SessionHub.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(WorkerBackend, fakeBackend),
            Layer.succeed(SessionUploadStore, uploadStore),
            storeLayer
          )
        )
      )

      try {
        const saved = yield* uploadStore.saveUpload({
          accountId: "acct_doc",
          sessionId: "sess_doc_1",
          fileName: "metrics.csv",
          mimeType: "text/csv",
          bytes: Buffer.from("metric,value\nlatency_ms,14\n", "utf8")
        })

        assert.isFalse(saved.diskPath.startsWith(process.cwd()))
        assert.isTrue(saved.diskPath.startsWith(uploadRoot))
        assert.strictEqual(saved.attachment.status, "ready")
        assert.isTrue(saved.attachment.extractedText?.includes("latency_ms\t14") ?? false)

        // Start a turn referencing ONLY uploadId (without inline extractedText) -> SessionHub hydrates it!
        yield* Effect.gen(function*() {
          const hub = yield* SessionHub
          const snap = yield* hub.startTurn(
            "sess_doc_1",
            {
              task: "Summarize these metrics",
              fileAttachments: [
                {
                  id: saved.uploadId,
                  uploadId: saved.uploadId,
                  name: "metrics.csv",
                  mimeType: "text/csv",
                  sizeBytes: saved.attachment.sizeBytes,
                  category: "csv",
                  status: "ready"
                }
              ],
              contextChips: [
                {
                  id: "file:src/server/SessionHub.ts",
                  kind: "file",
                  label: "SessionHub.ts",
                  detail: "src/server/SessionHub.ts",
                  refId: "src/server/SessionHub.ts"
                }
              ]
            },
            { accountId: "acct_doc", accountKind: "person" }
          )

          assert.strictEqual(forwardedTasks.length, 1)
          assert.isTrue(forwardedTasks[0]!.includes("Summarize these metrics"))
          assert.isTrue(forwardedTasks[0]!.includes("latency_ms\t14"))
          assert.isTrue(forwardedTasks[0]!.includes("src/server/SessionHub.ts"))
          assert.strictEqual(snap.messages[0]?.text, "Summarize these metrics")
          assert.strictEqual(snap.messages[0]?.fileAttachments?.length, 1)
          assert.strictEqual(snap.messages[0]?.contextChips?.length, 1)
        }).pipe(Effect.provide(Layer.merge(hubLayer, storeLayer)))
      } finally {
        yield* Effect.promise(() => fs.rm(uploadRoot, { recursive: true, force: true }))
      }
    }))
})
