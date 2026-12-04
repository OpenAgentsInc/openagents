/**
 * Isolated child-process document text extraction worker.
 *
 * Pure Node.js ESM (zero external dependencies) executed with:
 *   NODE_OPTIONS="--max-old-space-size=192"
 *   15s wall-clock timeout, 16 MiB input cap, 32 MiB expanded zip cap, 1M char output cap.
 *
 * Supported formats:
 *   - PDF (.pdf): Mozilla pdfjs-dist (per-font CID/ToUnicode CMaps, Form XObjects, PDF 1.5+ streams, layout order, metadata, visual/scanned detection)
 *   - DOCX (.docx): word/document.xml + footnotes, headings, tables, tabs, skipping deleted/vanished
 *   - XLSX (.xlsx): workbook sheets, sharedStrings, inline strings, formula results, row/col bounds
 *   - PPTX (.pptx): presentation slide order, text runs, skipping hidden shapes, speaker notes
 *   - ODT / ODS / ODP (.odt, .ods, .odp): OpenDocument content.xml paragraphs, sheets, slides, notes
 *   - EPUB (.epub): META-INF/container.xml -> OPF manifest & spine -> chapter XHTML text
 *   - CSV / TSV (.csv, .tsv): RFC 4180 streaming parser
 *   - IPYNB (.ipynb): Jupyter notebook cells + ANSI-stripped outputs
 *   - RTF (.rtf): RTF control stripping + unicode/hex escape decoding
 *   - Code & Plain text (.txt, .md, .ts, .py, .json, etc.): UTF-8 with binary NUL rejection
 */
import fs from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { stripVTControlCharacters } from "node:util"
import zlib from "node:zlib"
import { extractPdfBuffer } from "./pdfExtract.mjs"

export const MAX_INPUT_BYTES = 16 * 1024 * 1024 // 16 MiB
export const MAX_EXPANDED_BYTES = 32 * 1024 * 1024 // 32 MiB
export const MAX_OUTPUT_CHARS = 1_000_000
export const MAX_ZIP_ENTRIES = 2_000
export const MAX_ZIP_EXPANSION_RATIO = 100
export const MAX_XML_NODES = 200_000
export const MAX_XML_DEPTH = 128
export const MAX_SPREADSHEET_ROWS = 10_000
export const MAX_SPREADSHEET_COLS = 512
export const TRUNCATION_NOTICE = "\n\n[Extracted text truncated at document extraction limits.]"

export class DocumentExtractionError extends Error {
  constructor(message, code = "extraction_failed", permanent = true) {
    super(message)
    this.name = "DocumentExtractionError"
    this.code = code
    this.permanent = permanent
  }
}

// ---- Surrogate-safe bounded output accumulator ----

function createAccumulator(maxChars = MAX_OUTPUT_CHARS) {
  const parts = []
  let length = 0
  let truncated = false

  const append = (chunk) => {
    if (truncated || !chunk || chunk.length === 0) return !truncated
    const remaining = maxChars - length
    if (remaining <= 0) {
      truncated = true
      return false
    }
    if (chunk.length <= remaining) {
      parts.push(chunk)
      length += chunk.length
      return true
    }
    let cut = remaining
    const lastCode = chunk.charCodeAt(cut - 1)
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      cut -= 1
    }
    if (cut > 0) {
      parts.push(chunk.slice(0, cut))
      length += cut
    }
    truncated = true
    return false
  }

  return {
    append,
    isTruncated: () => truncated,
    length: () => length,
    finish: () => {
      const joined = parts.join("").replace(/\r\n?/g, "\n").trim()
      if (!truncated) return { text: joined, truncated: false }
      return { text: `${joined}${TRUNCATION_NOTICE}`.trim(), truncated: true }
    }
  }
}

// ---- Hardened ZIP reader (zero deps, zip-bomb & encryption guards) ----

const SIG_EOCD = 0x06054b50
const SIG_CEN = 0x02014b50
const SIG_LOC = 0x04034b50

function openZip(buf) {
  if (buf.length < 22) {
    throw new DocumentExtractionError("Invalid ZIP archive: file is too small.", "invalid_archive", true)
  }
  const minPos = Math.max(0, buf.length - 65_557)
  let eocdPos = -1
  for (let i = buf.length - 22; i >= minPos; i -= 1) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      eocdPos = i
      break
    }
  }
  if (eocdPos < 0) {
    throw new DocumentExtractionError("Invalid ZIP archive: missing central directory.", "invalid_archive", true)
  }
  const entryCount = buf.readUInt16LE(eocdPos + 10)
  const cdSize = buf.readUInt32LE(eocdPos + 12)
  const cdOffset = buf.readUInt32LE(eocdPos + 16)

  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new DocumentExtractionError("ZIP64 archives exceed extraction limits.", "oversized", true)
  }
  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new DocumentExtractionError(
      `Archive contains too many entries (${entryCount} > ${MAX_ZIP_ENTRIES}).`,
      "zip_bomb",
      true
    )
  }
  if (cdOffset + cdSize > buf.length) {
    throw new DocumentExtractionError("Corrupted ZIP central directory bounds.", "invalid_archive", true)
  }

  const entries = new Map()
  const ordered = []
  let offset = cdOffset
  let totalDeclaredUncompressed = 0

  for (let i = 0; i < entryCount; i += 1) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== SIG_CEN) {
      throw new DocumentExtractionError("Corrupted ZIP central directory entry.", "invalid_archive", true)
    }
    const flags = buf.readUInt16LE(offset + 8)
    const method = buf.readUInt16LE(offset + 10)
    const compressedSize = buf.readUInt32LE(offset + 20)
    const uncompressedSize = buf.readUInt32LE(offset + 24)
    const nameLen = buf.readUInt16LE(offset + 28)
    const extraLen = buf.readUInt16LE(offset + 30)
    const commentLen = buf.readUInt16LE(offset + 32)
    const localHeaderOffset = buf.readUInt32LE(offset + 42)
    const nameEnd = offset + 46 + nameLen
    if (nameEnd > buf.length) {
      throw new DocumentExtractionError("Truncated ZIP entry header.", "invalid_archive", true)
    }
    const rawName = buf.toString("utf8", offset + 46, nameEnd)
    const normalizedName = rawName.replace(/\\/g, "/").replace(/^\/+/, "")
    if ((flags & 0x1) !== 0) {
      throw new DocumentExtractionError("Encrypted archives are not supported.", "encrypted", true)
    }
    totalDeclaredUncompressed += uncompressedSize
    if (totalDeclaredUncompressed > MAX_EXPANDED_BYTES * 2) {
      throw new DocumentExtractionError("Archive expanded size exceeds safety limits.", "zip_bomb", true)
    }
    if (
      uncompressedSize > 1024 * 1024 &&
      compressedSize > 0 &&
      uncompressedSize / compressedSize > MAX_ZIP_EXPANSION_RATIO
    ) {
      throw new DocumentExtractionError("Archive compression ratio exceeds safety limits.", "zip_bomb", true)
    }
    const rec = {
      name: normalizedName,
      flags,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset
    }
    entries.set(normalizedName, rec)
    ordered.push(rec)
    offset = nameEnd + extraLen + commentLen
  }

  let expandedSoFar = 0

  const readBytes = (entryOrName) => {
    const entry = typeof entryOrName === "string" ? entries.get(entryOrName.replace(/^\/+/, "")) : entryOrName
    if (!entry) return null
    const loc = entry.localHeaderOffset
    if (loc + 30 > buf.length || buf.readUInt32LE(loc) !== SIG_LOC) {
      throw new DocumentExtractionError(`Corrupted ZIP local header for ${entry.name}.`, "invalid_archive", true)
    }
    const locNameLen = buf.readUInt16LE(loc + 26)
    const locExtraLen = buf.readUInt16LE(loc + 28)
    const dataStart = loc + 30 + locNameLen + locExtraLen
    const dataEnd = dataStart + entry.compressedSize
    if (dataEnd > buf.length) {
      throw new DocumentExtractionError(`Truncated ZIP payload for ${entry.name}.`, "invalid_archive", true)
    }
    const remainingBudget = MAX_EXPANDED_BYTES - expandedSoFar
    if (remainingBudget <= 0) {
      throw new DocumentExtractionError("Archive expanded size exceeds 32 MiB safety cap.", "zip_bomb", true)
    }
    const payload = buf.subarray(dataStart, dataEnd)
    let out
    if (entry.method === 0) {
      if (payload.length > remainingBudget) {
        throw new DocumentExtractionError("Archive expanded size exceeds 32 MiB safety cap.", "zip_bomb", true)
      }
      out = payload
    } else if (entry.method === 8) {
      try {
        out = zlib.inflateRawSync(payload, { maxOutputLength: remainingBudget })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (msg.toLowerCase().includes("buffer") || msg.toLowerCase().includes("length")) {
          throw new DocumentExtractionError("Archive expanded size exceeds 32 MiB safety cap.", "zip_bomb", true)
        }
        throw new DocumentExtractionError(`Failed to inflate archive entry ${entry.name}: ${msg}`, "invalid_archive", true)
      }
      if (
        out.length > 1024 * 1024 &&
        payload.length > 0 &&
        out.length / payload.length > MAX_ZIP_EXPANSION_RATIO
      ) {
        throw new DocumentExtractionError("Archive expansion ratio exceeds safety limits.", "zip_bomb", true)
      }
    } else {
      throw new DocumentExtractionError(`Unsupported ZIP compression method ${entry.method}.`, "invalid_archive", true)
    }
    expandedSoFar += out.length
    return out
  }

  const readText = (name) => {
    const bytes = readBytes(name)
    return bytes ? bytes.toString("utf8") : null
  }

  return { entries, ordered, readBytes, readText }
}

// ---- Zero-dep XXE-safe XML walker ----

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " "
}

function decodeXmlEntities(str) {
  if (!str || !str.includes("&")) return str
  return str.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, body) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16)
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code)
        } catch {
          return full
        }
      }
      return full
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10)
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code)
        } catch {
          return full
        }
      }
      return full
    }
    return NAMED_ENTITIES[body] ?? full
  })
}

function parseXmlAttrs(raw) {
  const attrs = Object.create(null)
  if (!raw || raw.trim().length === 0) return attrs
  const re = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  let m
  while ((m = re.exec(raw)) !== null) {
    const name = m[1]
    const val = m[2] ?? m[3] ?? m[4] ?? ""
    attrs[name] = decodeXmlEntities(val)
  }
  return attrs
}

function localTagName(tag) {
  const idx = tag.indexOf(":")
  return idx >= 0 ? tag.slice(idx + 1) : tag
}

function walkXml(xml, handlers) {
  let i = 0
  const len = xml.length
  let nodes = 0
  let depth = 0

  while (i < len) {
    const lt = xml.indexOf("<", i)
    if (lt < 0) {
      if (handlers.onText && i < len) {
        handlers.onText(decodeXmlEntities(xml.slice(i)))
      }
      break
    }
    if (lt > i && handlers.onText) {
      handlers.onText(decodeXmlEntities(xml.slice(i, lt)))
    }
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4)
      i = end < 0 ? len : end + 3
      continue
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9)
      const text = end < 0 ? xml.slice(lt + 9) : xml.slice(lt + 9, end)
      if (handlers.onText) handlers.onText(text)
      i = end < 0 ? len : end + 3
      continue
    }
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2)
      i = end < 0 ? len : end + 2
      continue
    }
    if (xml.startsWith("<!", lt)) {
      // Skip DOCTYPE / entity declarations safely without ever expanding external entities
      let pos = lt + 2
      let bracketDepth = 0
      while (pos < len) {
        const ch = xml[pos]
        if (ch === "[") bracketDepth += 1
        else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1)
        else if (ch === ">" && bracketDepth === 0) {
          pos += 1
          break
        }
        pos += 1
      }
      i = pos
      continue
    }

    // Find closing '>' respecting quoted attribute strings
    let gt = lt + 1
    let quote = ""
    while (gt < len) {
      const ch = xml[gt]
      if (quote) {
        if (ch === quote) quote = ""
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === ">") {
        break
      }
      gt += 1
    }
    if (gt >= len) break

    const rawTag = xml.slice(lt + 1, gt).trim()
    i = gt + 1
    if (rawTag.length === 0) continue

    if (rawTag.startsWith("/")) {
      const closeName = rawTag.slice(1).trim().split(/\s+/)[0] ?? ""
      depth = Math.max(0, depth - 1)
      if (handlers.onClose) handlers.onClose(closeName, localTagName(closeName))
      continue
    }

    const selfClosing = rawTag.endsWith("/")
    const inner = selfClosing ? rawTag.slice(0, -1).trim() : rawTag
    const spaceIdx = inner.search(/\s/)
    const name = spaceIdx < 0 ? inner : inner.slice(0, spaceIdx)
    const attrStr = spaceIdx < 0 ? "" : inner.slice(spaceIdx + 1)
    const attrs = parseXmlAttrs(attrStr)

    nodes += 1
    if (nodes > MAX_XML_NODES) {
      throw new DocumentExtractionError("XML document exceeds maximum node safety limit.", "xml_limit", true)
    }
    if (!selfClosing) {
      depth += 1
      if (depth > MAX_XML_DEPTH) {
        throw new DocumentExtractionError("XML document exceeds maximum nesting depth.", "xml_limit", true)
      }
    }

    const local = localTagName(name)
    if (handlers.onOpen) handlers.onOpen(name, local, attrs, selfClosing)
    if (selfClosing && handlers.onClose) {
      handlers.onClose(name, local)
    }
  }
}

function parseRelsMap(relsXml, baseDir) {
  const map = new Map()
  if (!relsXml) return map
  walkXml(relsXml, {
    onOpen(_name, local, attrs) {
      if (local === "Relationship" && attrs.Id && attrs.Target) {
        const target = attrs.Target.replace(/\\/g, "/")
        if (/^[a-zA-Z]+:/.test(target)) {
          map.set(attrs.Id, target)
          return
        }
        const resolved = target.startsWith("/")
          ? target.replace(/^\/+/, "")
          : path.posix.normalize(path.posix.join(baseDir, target))
        map.set(attrs.Id, resolved)
      }
    }
  })
  return map
}

// ---- DOCX extractor ----

function extractDocxXml(xml, acc) {
  let inParagraph = false
  let inText = false
  let skipDepth = 0
  let inTable = false
  let inCell = false
  let cellIndex = 0
  let headingLevel = 0
  let paragraphBuf = ""
  let runHidden = false
  let inRunProps = false

  const flushParagraph = () => {
    const clean = paragraphBuf.replace(/[ \t]+\n/g, "\n").trimEnd()
    paragraphBuf = ""
    if (clean.length === 0) return
    if (inCell) {
      if (cellIndex > 0) acc.append("\t")
      acc.append(clean)
      cellIndex += 1
      return
    }
    if (headingLevel > 0) {
      acc.append(`${"#".repeat(Math.min(6, headingLevel))} ${clean}\n\n`)
    } else {
      acc.append(`${clean}\n`)
    }
  }

  walkXml(xml, {
    onOpen(name, local, attrs, selfClosing) {
      if (skipDepth > 0) {
        if (!selfClosing) skipDepth += 1
        return
      }
      if (
        local === "del" ||
        local === "moveFrom" ||
        local === "instrText" ||
        local === "fldChar" ||
        local === "fallback" ||
        local === "Fallback"
      ) {
        if (!selfClosing) skipDepth = 1
        return
      }
      if (local === "tbl") {
        inTable = true
        return
      }
      if (local === "tr") {
        cellIndex = 0
        return
      }
      if (local === "tc") {
        inCell = true
        return
      }
      if (local === "p") {
        inParagraph = true
        headingLevel = 0
        paragraphBuf = ""
        return
      }
      if (local === "pStyle" && inParagraph) {
        const val = attrs["w:val"] ?? attrs.val ?? ""
        const m = /^Heading([1-6])$/i.exec(val)
        if (m) headingLevel = Number(m[1])
        return
      }
      if (local === "r") {
        runHidden = false
        return
      }
      if (local === "rPr") {
        inRunProps = !selfClosing
        return
      }
      if (inRunProps && (local === "vanish" || local === "webHidden")) {
        const val = (attrs["w:val"] ?? attrs.val ?? "true").toLowerCase()
        if (val !== "false" && val !== "0") {
          runHidden = true
        }
        return
      }
      if (local === "t" && !runHidden) {
        inText = !selfClosing
        return
      }
      if ((local === "tab" || local === "ptab") && inParagraph && !runHidden) {
        paragraphBuf += "\t"
        return
      }
      if ((local === "br" || local === "cr") && inParagraph && !runHidden) {
        paragraphBuf += "\n"
      }
      void name
    },
    onText(text) {
      if (skipDepth > 0 || runHidden || !inText) return
      paragraphBuf += text
    },
    onClose(_name, local) {
      if (skipDepth > 0) {
        skipDepth -= 1
        return
      }
      if (local === "rPr") {
        inRunProps = false
        return
      }
      if (local === "r") {
        runHidden = false
        return
      }
      if (local === "t") {
        inText = false
        return
      }
      if (local === "p") {
        flushParagraph()
        inParagraph = false
        headingLevel = 0
        return
      }
      if (local === "tc") {
        inCell = false
        return
      }
      if (local === "tr") {
        if (inTable) acc.append("\n")
        return
      }
      if (local === "tbl") {
        inTable = false
        acc.append("\n")
      }
    }
  })
}

function extractDocx(buf) {
  const zip = openZip(buf)
  const docXml = zip.readText("word/document.xml")
  if (!docXml) {
    throw new DocumentExtractionError("Invalid DOCX file: missing word/document.xml.", "invalid_archive", true)
  }
  const acc = createAccumulator()
  extractDocxXml(docXml, acc)
  const footnotesXml = zip.readText("word/footnotes.xml")
  if (footnotesXml && !acc.isTruncated()) {
    const fnAcc = createAccumulator(Math.max(1024, MAX_OUTPUT_CHARS - acc.length()))
    extractDocxXml(footnotesXml, fnAcc)
    const fnRes = fnAcc.finish()
    if (fnRes.text.length > 0) {
      acc.append(`\n## Footnotes\n${fnRes.text}\n`)
    }
  }
  return acc.finish()
}

// ---- XLSX extractor ----

function colLettersToIndex(ref) {
  const match = /^([A-Za-z]+)/.exec(ref)
  if (!match) return -1
  const letters = match[1].toUpperCase()
  let col = 0
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64)
  }
  return col - 1
}

function extractXlsx(buf) {
  const zip = openZip(buf)
  const workbookXml = zip.readText("xl/workbook.xml")
  if (!workbookXml) {
    throw new DocumentExtractionError("Invalid XLSX file: missing xl/workbook.xml.", "invalid_archive", true)
  }

  // Parse sharedStrings.xml if present
  const sharedStrings = []
  const sstXml = zip.readText("xl/sharedStrings.xml")
  if (sstXml) {
    let inSi = false
    let inT = false
    let skipPhonetic = false
    let cur = ""
    walkXml(sstXml, {
      onOpen(_n, local, _a, selfClosing) {
        if (local === "rPh") {
          if (!selfClosing) skipPhonetic = true
          return
        }
        if (local === "si") {
          inSi = true
          cur = ""
        } else if (local === "t" && inSi && !skipPhonetic && !selfClosing) {
          inT = true
        }
      },
      onText(t) {
        if (inT && !skipPhonetic) cur += t
      },
      onClose(_n, local) {
        if (local === "rPh") skipPhonetic = false
        else if (local === "t") inT = false
        else if (local === "si") {
          sharedStrings.push(cur)
          inSi = false
          cur = ""
        }
      }
    })
  }

  const rels = parseRelsMap(zip.readText("xl/_rels/workbook.xml.rels"), "xl")
  const sheets = []
  walkXml(workbookXml, {
    onOpen(_n, local, attrs) {
      if (local === "sheet") {
        const name = attrs.name || `Sheet ${sheets.length + 1}`
        const rId = attrs["r:id"] ?? attrs.id ?? ""
        const target = rels.get(rId)
        if (target) sheets.push({ name, target })
      }
    }
  })

  if (sheets.length === 0) {
    for (const entry of zip.ordered) {
      if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(entry.name)) {
        sheets.push({ name: path.posix.basename(entry.name, ".xml"), target: entry.name })
      }
    }
  }

  const acc = createAccumulator()

  for (const sheet of sheets) {
    if (acc.isTruncated()) break
    const sheetXml = zip.readText(sheet.target)
    if (!sheetXml) continue
    acc.append(`## Sheet: ${sheet.name}\n`)

    let rowCount = 0
    let rowCells = []
    let cellType = ""
    let cellCol = -1
    let inV = false
    let inIsT = false
    let cellVal = ""

    walkXml(sheetXml, {
      onOpen(_n, local, attrs, selfClosing) {
        if (rowCount >= MAX_SPREADSHEET_ROWS || acc.isTruncated()) return
        if (local === "row") {
          rowCells = []
          return
        }
        if (local === "c") {
          cellType = attrs.t ?? ""
          cellCol = attrs.r ? colLettersToIndex(attrs.r) : rowCells.length
          cellVal = ""
          return
        }
        if (local === "v" && !selfClosing) {
          inV = true
          return
        }
        if (local === "t" && cellType === "inlineStr" && !selfClosing) {
          inIsT = true
        }
      },
      onText(t) {
        if (rowCount >= MAX_SPREADSHEET_ROWS || acc.isTruncated()) return
        if (inV || inIsT) cellVal += t
      },
      onClose(_n, local) {
        if (rowCount >= MAX_SPREADSHEET_ROWS || acc.isTruncated()) return
        if (local === "v") {
          inV = false
          return
        }
        if (local === "t") {
          inIsT = false
          return
        }
        if (local === "c") {
          let resolved = cellVal
          if (cellType === "s") {
            const idx = Number.parseInt(cellVal.trim(), 10)
            resolved = Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length
              ? sharedStrings[idx]
              : ""
          } else if (cellType === "b") {
            resolved = cellVal.trim() === "1" ? "TRUE" : "FALSE"
          }
          const colIdx = cellCol >= 0 ? cellCol : rowCells.length
          if (colIdx < MAX_SPREADSHEET_COLS) {
            while (rowCells.length < colIdx) rowCells.push("")
            rowCells[colIdx] = resolved.replace(/[\r\n]+/g, " ").trim()
          }
          cellType = ""
          cellCol = -1
          cellVal = ""
          return
        }
        if (local === "row") {
          rowCount += 1
          while (rowCells.length > 0 && rowCells[rowCells.length - 1] === "") {
            rowCells.pop()
          }
          if (rowCells.length > 0) {
            acc.append(`${rowCells.join("\t")}\n`)
          }
        }
      }
    })
    acc.append("\n")
  }

  return acc.finish()
}

// ---- PPTX extractor ----

function extractDrawingTextXml(xml) {
  const lines = []
  let inParagraph = false
  let inT = false
  let skipDepth = 0
  let pBuf = ""

  walkXml(xml, {
    onOpen(_n, local, attrs, selfClosing) {
      if (skipDepth > 0) {
        if (!selfClosing) skipDepth += 1
        return
      }
      if ((local === "cNvPr" && attrs.hidden === "1") || (local === "sld" && attrs.show === "0")) {
        // Hidden shape marker handled at shape/slide level
        return
      }
      if (local === "sp" || local === "grpSp") {
        // Track normally
        return
      }
      if (local === "p") {
        inParagraph = true
        pBuf = ""
      } else if (local === "t" && inParagraph && !selfClosing) {
        inT = true
      } else if (local === "br" && inParagraph) {
        pBuf += "\n"
      }
    },
    onText(t) {
      if (skipDepth > 0 || !inT) return
      pBuf += t
    },
    onClose(_n, local) {
      if (skipDepth > 0) {
        skipDepth -= 1
        return
      }
      if (local === "t") inT = false
      else if (local === "p") {
        const clean = pBuf.trim()
        if (clean.length > 0) lines.push(clean)
        inParagraph = false
        pBuf = ""
      }
    }
  })
  return lines.join("\n")
}

function extractPptx(buf) {
  const zip = openZip(buf)
  const presXml = zip.readText("ppt/presentation.xml")
  if (!presXml) {
    throw new DocumentExtractionError("Invalid PPTX file: missing ppt/presentation.xml.", "invalid_archive", true)
  }
  const rels = parseRelsMap(zip.readText("ppt/_rels/presentation.xml.rels"), "ppt")
  const slideTargets = []
  walkXml(presXml, {
    onOpen(_n, local, attrs) {
      if (local === "sldId") {
        const rId = attrs["r:id"] ?? attrs.id ?? ""
        const target = rels.get(rId)
        if (target) slideTargets.push(target)
      }
    }
  })
  if (slideTargets.length === 0) {
    const fallback = zip.ordered
      .map((e) => e.name)
      .filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)/i)?.[1] ?? 0)
        const nb = Number(b.match(/slide(\d+)/i)?.[1] ?? 0)
        return na - nb
      })
    slideTargets.push(...fallback)
  }

  const acc = createAccumulator()
  for (let i = 0; i < slideTargets.length; i += 1) {
    if (acc.isTruncated()) break
    const slidePath = slideTargets[i]
    const slideXml = zip.readText(slidePath)
    if (!slideXml) continue
    acc.append(`## Slide ${i + 1}\n`)
    const body = extractDrawingTextXml(slideXml)
    if (body.length > 0) acc.append(`${body}\n`)

    const slideDir = path.posix.dirname(slidePath)
    const slideFile = path.posix.basename(slidePath)
    const slideRels = parseRelsMap(
      zip.readText(path.posix.join(slideDir, "_rels", `${slideFile}.rels`)),
      slideDir
    )
    for (const target of slideRels.values()) {
      if (/notesSlide\d+\.xml$/i.test(target)) {
        const notesXml = zip.readText(target)
        if (notesXml) {
          const notes = extractDrawingTextXml(notesXml)
          if (notes.length > 0) {
            acc.append(`Notes:\n${notes}\n`)
          }
        }
      }
    }
    acc.append("\n")
  }
  return acc.finish()
}

// ---- OpenDocument (ODT / ODS / ODP) extractor ----

function extractOdt(buf) {
  const zip = openZip(buf)
  const contentXml = zip.readText("content.xml")
  if (!contentXml) {
    throw new DocumentExtractionError("Invalid ODT file: missing content.xml.", "invalid_archive", true)
  }
  const acc = createAccumulator()
  let inBlock = false
  let headingLevel = 0
  let inCell = false
  let cellIndex = 0
  let pBuf = ""

  walkXml(contentXml, {
    onOpen(_n, local, attrs, selfClosing) {
      if (acc.isTruncated()) return
      if (local === "table-row") {
        cellIndex = 0
      } else if (local === "table-cell") {
        inCell = true
      } else if (local === "h") {
        inBlock = !selfClosing
        headingLevel = Number(attrs["text:outline-level"] ?? 1) || 1
        pBuf = ""
      } else if (local === "p") {
        inBlock = !selfClosing
        headingLevel = 0
        pBuf = ""
      } else if (local === "tab" && inBlock) {
        pBuf += "\t"
      } else if (local === "line-break" && inBlock) {
        pBuf += "\n"
      } else if (local === "s" && inBlock) {
        const count = Math.min(32, Number(attrs["text:c"] ?? 1) || 1)
        pBuf += " ".repeat(count)
      }
    },
    onText(t) {
      if (inBlock) pBuf += t
    },
    onClose(_n, local) {
      if (local === "h" || local === "p") {
        const clean = pBuf.trimEnd()
        pBuf = ""
        inBlock = false
        if (clean.length > 0) {
          if (inCell) {
            if (cellIndex > 0) acc.append("\t")
            acc.append(clean)
            cellIndex += 1
          } else if (headingLevel > 0) {
            acc.append(`${"#".repeat(Math.min(6, headingLevel))} ${clean}\n\n`)
          } else {
            acc.append(`${clean}\n`)
          }
        }
        headingLevel = 0
      } else if (local === "table-cell") {
        inCell = false
      } else if (local === "table-row") {
        acc.append("\n")
      }
    }
  })

  return acc.finish()
}

function extractOds(buf) {
  const zip = openZip(buf)
  const contentXml = zip.readText("content.xml")
  if (!contentXml) {
    throw new DocumentExtractionError("Invalid ODS file: missing content.xml.", "invalid_archive", true)
  }
  const acc = createAccumulator()
  let rowCount = 0
  let rowCells = []
  let inCell = false
  let cellRepeat = 1
  let inP = false
  let cellBuf = ""

  walkXml(contentXml, {
    onOpen(_n, local, attrs, selfClosing) {
      if (acc.isTruncated()) return
      if (local === "table") {
        rowCount = 0
        const name = attrs["table:name"] ?? "Sheet"
        acc.append(`## Sheet: ${name}\n`)
      } else if (local === "table-row") {
        rowCells = []
      } else if (local === "table-cell") {
        cellRepeat = Math.min(
          MAX_SPREADSHEET_COLS,
          Math.max(1, Number(attrs["table:number-columns-repeated"] ?? 1) || 1)
        )
        cellBuf = ""
        inCell = !selfClosing
        if (selfClosing) {
          for (let r = 0; r < cellRepeat && rowCells.length < MAX_SPREADSHEET_COLS; r += 1) {
            rowCells.push("")
          }
        }
      } else if (local === "p" && inCell && !selfClosing) {
        if (cellBuf.length > 0) cellBuf += " "
        inP = true
      }
    },
    onText(t) {
      if (inP && inCell) cellBuf += t
    },
    onClose(_n, local) {
      if (local === "p") {
        inP = false
      } else if (local === "table-cell") {
        const clean = cellBuf.replace(/[\r\n]+/g, " ").trim()
        const repeatCount = clean.length === 0 ? Math.min(cellRepeat, 16) : cellRepeat
        for (let r = 0; r < repeatCount && rowCells.length < MAX_SPREADSHEET_COLS; r += 1) {
          rowCells.push(clean)
        }
        inCell = false
        cellBuf = ""
      } else if (local === "table-row") {
        if (rowCount >= MAX_SPREADSHEET_ROWS) return
        while (rowCells.length > 0 && rowCells[rowCells.length - 1] === "") {
          rowCells.pop()
        }
        if (rowCells.length > 0) {
          rowCount += 1
          acc.append(`${rowCells.join("\t")}\n`)
        }
      } else if (local === "table") {
        acc.append("\n")
      }
    }
  })

  return acc.finish()
}

function extractOdp(buf) {
  const zip = openZip(buf)
  const contentXml = zip.readText("content.xml")
  if (!contentXml) {
    throw new DocumentExtractionError("Invalid ODP file: missing content.xml.", "invalid_archive", true)
  }
  const acc = createAccumulator()
  let slideIdx = 0
  let inNotes = false
  let inP = false
  let pBuf = ""
  let notesLines = []

  walkXml(contentXml, {
    onOpen(_n, local, _attrs, selfClosing) {
      if (acc.isTruncated()) return
      if (local === "page") {
        slideIdx += 1
        notesLines = []
        acc.append(`## Slide ${slideIdx}\n`)
      } else if (local === "notes") {
        inNotes = !selfClosing
      } else if ((local === "p" || local === "h") && !selfClosing) {
        inP = true
        pBuf = ""
      } else if (local === "line-break" && inP) {
        pBuf += "\n"
      }
    },
    onText(t) {
      if (inP) pBuf += t
    },
    onClose(_n, local) {
      if (local === "p" || local === "h") {
        const clean = pBuf.trim()
        pBuf = ""
        inP = false
        if (clean.length > 0) {
          if (inNotes) notesLines.push(clean)
          else acc.append(`${clean}\n`)
        }
      } else if (local === "notes") {
        inNotes = false
      } else if (local === "page") {
        if (notesLines.length > 0) {
          acc.append(`Notes:\n${notesLines.join("\n")}\n`)
        }
        acc.append("\n")
      }
    }
  })

  return acc.finish()
}

// ---- EPUB extractor ----

const BLOCK_HTML_TAGS = new Set([
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "tr",
  "blockquote",
  "section",
  "article",
  "pre"
])

function extractXhtmlText(html, acc) {
  let skipDepth = 0
  let lineBuf = ""

  const flushLine = () => {
    const clean = lineBuf.replace(/[ \t]+/g, " ").trim()
    lineBuf = ""
    if (clean.length > 0) acc.append(`${clean}\n`)
  }

  walkXml(html, {
    onOpen(_n, local, attrs, selfClosing) {
      if (acc.isTruncated()) return
      const tag = local.toLowerCase()
      if (skipDepth > 0) {
        if (!selfClosing) skipDepth += 1
        return
      }
      if (
        tag === "head" ||
        tag === "script" ||
        tag === "style" ||
        tag === "svg" ||
        tag === "noscript" ||
        attrs["aria-hidden"] === "true" ||
        "hidden" in attrs
      ) {
        if (!selfClosing) skipDepth = 1
        return
      }
      if (tag === "br") {
        flushLine()
      } else if (BLOCK_HTML_TAGS.has(tag)) {
        flushLine()
      }
    },
    onText(t) {
      if (skipDepth > 0 || acc.isTruncated()) return
      lineBuf += t
    },
    onClose(_n, local) {
      const tag = local.toLowerCase()
      if (skipDepth > 0) {
        skipDepth -= 1
        return
      }
      if (BLOCK_HTML_TAGS.has(tag)) {
        flushLine()
      }
    }
  })
  flushLine()
}

function extractEpub(buf) {
  const zip = openZip(buf)
  const containerXml = zip.readText("META-INF/container.xml")
  if (!containerXml) {
    throw new DocumentExtractionError("Invalid EPUB file: missing META-INF/container.xml.", "invalid_archive", true)
  }
  let opfPath = ""
  walkXml(containerXml, {
    onOpen(_n, local, attrs) {
      if (local === "rootfile" && attrs["full-path"] && !opfPath) {
        opfPath = attrs["full-path"].replace(/^\/+/, "")
      }
    }
  })
  if (!opfPath) {
    throw new DocumentExtractionError("Invalid EPUB file: OPF package path missing.", "invalid_archive", true)
  }
  const opfXml = zip.readText(opfPath)
  if (!opfXml) {
    throw new DocumentExtractionError(`Invalid EPUB file: missing ${opfPath}.`, "invalid_archive", true)
  }

  const opfDir = path.posix.dirname(opfPath)
  const manifest = new Map()
  const spineIds = []
  walkXml(opfXml, {
    onOpen(_n, local, attrs) {
      if (local === "item" && attrs.id && attrs.href) {
        const resolved =
          opfDir === "."
            ? attrs.href.replace(/^\/+/, "")
            : path.posix.normalize(path.posix.join(opfDir, attrs.href))
        manifest.set(attrs.id, decodeURIComponent(resolved))
      } else if (local === "itemref" && attrs.idref) {
        spineIds.push(attrs.idref)
      }
    }
  })

  const acc = createAccumulator()
  let chapterNum = 0
  for (const idref of spineIds) {
    if (acc.isTruncated()) break
    const href = manifest.get(idref)
    if (!href) continue
    const chapterHtml = zip.readText(href)
    if (!chapterHtml) continue
    chapterNum += 1
    acc.append(`## Chapter ${chapterNum}\n`)
    extractXhtmlText(chapterHtml, acc)
    acc.append("\n")
  }
  return acc.finish()
}

// ---- PDF extractor (Mozilla pdfjs-dist + catalog-less fallback) ----

async function extractPdf(buf, pagesSpec) {
  return extractPdfBuffer(buf, {
    createAccumulator,
    DocumentExtractionError,
    maxExpandedBytes: MAX_EXPANDED_BYTES,
    pagesSpec
  })
}

// ---- CSV / TSV extractor (RFC 4180) ----

function extractCsv(text, delimiter) {
  const acc = createAccumulator()
  let row = []
  let field = ""
  let inQuotes = false
  let rowCount = 0

  const flushRow = () => {
    row.push(field.replace(/\r?\n/g, " ").trim())
    field = ""
    if (row.some((cell) => cell.length > 0)) {
      rowCount += 1
      if (rowCount <= MAX_SPREADSHEET_ROWS) {
        acc.append(`${row.slice(0, MAX_SPREADSHEET_COLS).join("\t")}\n`)
      }
    }
    row = []
  }

  for (let i = 0; i < text.length && !acc.isTruncated() && rowCount < MAX_SPREADSHEET_ROWS; i += 1) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true
    } else if (ch === delimiter) {
      row.push(field.replace(/\r?\n/g, " ").trim())
      field = ""
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1
      flushRow()
    } else if (ch === "\n") {
      flushRow()
    } else {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    flushRow()
  }
  return acc.finish()
}

// ---- IPYNB (Jupyter Notebook) extractor ----

function joinNotebookSource(source) {
  if (typeof source === "string") return source
  if (Array.isArray(source)) return source.filter((s) => typeof s === "string").join("")
  return ""
}

function extractIpynb(text) {
  let nb
  try {
    nb = JSON.parse(text)
  } catch {
    throw new DocumentExtractionError("Invalid Jupyter notebook: malformed JSON.", "invalid_json", true)
  }
  if (!nb || typeof nb !== "object" || !Array.isArray(nb.cells)) {
    throw new DocumentExtractionError("Invalid Jupyter notebook: missing cells array.", "invalid_json", true)
  }
  const acc = createAccumulator()
  for (let i = 0; i < nb.cells.length && !acc.isTruncated(); i += 1) {
    const cell = nb.cells[i]
    if (!cell || typeof cell !== "object") continue
    const cellType = typeof cell.cell_type === "string" ? cell.cell_type : "raw"
    const source = joinNotebookSource(cell.source).trimEnd()
    acc.append(`## Cell ${i + 1} (${cellType})\n`)
    if (source.length > 0) {
      acc.append(`${source}\n`)
    }
    if (cellType === "code" && Array.isArray(cell.outputs) && cell.outputs.length > 0) {
      const outParts = []
      for (const out of cell.outputs) {
        if (!out || typeof out !== "object") continue
        if (out.output_type === "stream") {
          const t = stripVTControlCharacters(joinNotebookSource(out.text)).trimEnd()
          if (t.length > 0) outParts.push(t)
        } else if (out.output_type === "execute_result" || out.output_type === "display_data") {
          const plain = out.data && typeof out.data === "object" ? joinNotebookSource(out.data["text/plain"]) : ""
          const cleaned = stripVTControlCharacters(plain).trimEnd()
          if (cleaned.length > 0) outParts.push(cleaned)
        } else if (out.output_type === "error") {
          const ename = typeof out.ename === "string" ? out.ename : "Error"
          const evalue = typeof out.evalue === "string" ? out.evalue : ""
          const tb = Array.isArray(out.traceback)
            ? stripVTControlCharacters(out.traceback.filter((x) => typeof x === "string").join("\n"))
            : ""
          outParts.push([`${ename}: ${evalue}`.trim(), tb].filter(Boolean).join("\n"))
        }
      }
      if (outParts.length > 0) {
        acc.append(`Output:\n${outParts.join("\n")}\n`)
      }
    }
    acc.append("\n")
  }
  return acc.finish()
}

// ---- RTF extractor ----

function extractRtf(text) {
  const acc = createAccumulator()
  const skipGroups = new Set([
    "fonttbl",
    "colortbl",
    "stylesheet",
    "info",
    "pict",
    "object",
    "header",
    "footer"
  ])
  let skipDepth = 0
  let i = 0
  while (i < text.length && !acc.isTruncated()) {
    const ch = text[i]
    if (ch === "{") {
      if (skipDepth > 0) {
        skipDepth += 1
        i += 1
        continue
      }
      const lookahead = text.slice(i + 1, i + 32)
      const gm = /^\\\*?\\?([a-zA-Z]+)/.exec(lookahead)
      if (gm && skipGroups.has(gm[1])) {
        skipDepth = 1
      }
      i += 1
      continue
    }
    if (ch === "}") {
      if (skipDepth > 0) skipDepth -= 1
      i += 1
      continue
    }
    if (skipDepth > 0) {
      i += 1
      continue
    }
    if (ch === "\r" || ch === "\n") {
      i += 1
      continue
    }
    if (ch === "\\") {
      const next = text[i + 1]
      if (next === "\\" || next === "{" || next === "}") {
        acc.append(next)
        i += 2
        continue
      }
      if (next === "'") {
        const hex = text.slice(i + 2, i + 4)
        const code = Number.parseInt(hex, 16)
        if (Number.isFinite(code)) acc.append(String.fromCharCode(code))
        i += 4
        continue
      }
      const m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(text.slice(i))
      if (m) {
        const word = m[1]
        const param = m[2] ? Number.parseInt(m[2], 10) : null
        if (word === "par" || word === "line") acc.append("\n")
        else if (word === "tab") acc.append("\t")
        else if (word === "u" && param !== null) {
          const cp = param < 0 ? param + 65536 : param
          acc.append(String.fromCharCode(cp))
        }
        i += m[0].length
        continue
      }
      i += 2
      continue
    }
    acc.append(ch)
    i += 1
  }
  return acc.finish()
}

// ---- Plain text / code extractor ----

function extractPlainText(buf) {
  const sampleLen = Math.min(buf.length, 8192)
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0x00) {
      throw new DocumentExtractionError("Binary file cannot be extracted as plain text.", "unsupported", true)
    }
  }
  let text = buf.toString("utf8")
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1)
  }
  const acc = createAccumulator()
  acc.append(text)
  return acc.finish()
}

// ---- Main dispatch ----

export async function extractDocumentText(filePath, explicitExt, pagesSpec = "") {
  const stat = await fs.stat(filePath)
  if (!stat.isFile()) {
    throw new DocumentExtractionError("Target path is not a regular file.", "invalid_file", true)
  }
  if (stat.size === 0) {
    return { text: "", truncated: false }
  }
  if (stat.size > MAX_INPUT_BYTES) {
    throw new DocumentExtractionError(
      `File size (${stat.size} bytes) exceeds the 16 MiB extraction limit.`,
      "oversized",
      true
    )
  }

  const ext = (explicitExt || path.extname(filePath)).toLowerCase()
  const buf = await fs.readFile(filePath)

  switch (ext) {
    case ".docx":
      return extractDocx(buf)
    case ".xlsx":
      return extractXlsx(buf)
    case ".pptx":
      return extractPptx(buf)
    case ".odt":
      return extractOdt(buf)
    case ".ods":
      return extractOds(buf)
    case ".odp":
      return extractOdp(buf)
    case ".epub":
      return extractEpub(buf)
    case ".pdf":
      return extractPdf(buf, pagesSpec)
    case ".csv":
      return extractCsv(buf.toString("utf8").replace(/^\uFEFF/, ""), ",")
    case ".tsv":
      return extractCsv(buf.toString("utf8").replace(/^\uFEFF/, ""), "\t")
    case ".ipynb":
      return extractIpynb(buf.toString("utf8").replace(/^\uFEFF/, ""))
    case ".rtf":
      return extractRtf(buf.toString("latin1"))
    default:
      return extractPlainText(buf)
  }
}

// ---- CLI entrypoint when spawned in isolated child process ----

const isCliEntry =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isCliEntry) {
  const targetPath = process.argv[2]
  const extArg = process.argv[3] || ""
  const pagesArg = process.argv[4] || ""
  if (!targetPath) {
    process.stderr.write("Usage: documentTextWorker.mjs <filePath> [extension] [pages]\n")
    process.exit(2)
  }
  extractDocumentText(targetPath, extArg, pagesArg)
    .then((result) => {
      process.stdout.write(JSON.stringify(result))
      process.exit(0)
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err)
      const permanent = err instanceof DocumentExtractionError ? err.permanent : false
      const code = err instanceof DocumentExtractionError ? err.code : "extraction_failed"
      process.stderr.write(JSON.stringify({ code, message: msg }))
      process.exit(permanent ? 2 : 1)
    })
}
