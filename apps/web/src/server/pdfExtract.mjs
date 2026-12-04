// Firm reason: 6 (Real PDF.js extraction module for isolated DocumentText worker in apps/web, #14336).
/**
 * Standards-compliant PDF text, layout, metadata, and visual-density extractor
 * powered by Mozilla `pdfjs-dist`, with a hardened fallback for catalog-less
 * or damaged synthetic PDFs.
 *
 * Handles Chromium/Skia/Figma CID-keyed subset fonts with per-font ToUnicode CMaps,
 * PDF 1.5+ compressed Object Streams & XRef streams, Form XObjects, true `/Pages`
 * tree order, coordinate-aware reading order, page-range selection, and scanned /
 * visual-diagram detection.
 */
import { createRequire } from "node:module"
import path from "node:path"
import { pathToFileURL } from "node:url"
import zlib from "node:zlib"

const require = createRequire(import.meta.url)

const MAX_PDF_PAGES_EXTRACT = 500
const MAX_VISUAL_INSPECT_PAGES = 12

let pdfjsReadyPromise = null

async function loadPdfJs() {
  if (!pdfjsReadyPromise) {
    pdfjsReadyPromise = (async () => {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs")
      let pkgDir = ""
      try {
        pkgDir = path.dirname(require.resolve("pdfjs-dist/package.json"))
      } catch {
        pkgDir = ""
      }
      if (pkgDir && pdfjs.GlobalWorkerOptions) {
        const workerPath = path.join(pkgDir, "legacy", "build", "pdf.worker.mjs")
        pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href
      }
      return {
        pdfjs,
        cMapUrl: pkgDir ? `${pathToFileURL(path.join(pkgDir, "cmaps")).href}/` : undefined,
        standardFontDataUrl: pkgDir
          ? `${pathToFileURL(path.join(pkgDir, "standard_fonts")).href}/`
          : undefined
      }
    })()
  }
  return pdfjsReadyPromise
}

/**
 * Parses a human-friendly 1-based page range specification (e.g. `"1-5"`, `"1,3,7-9"`, `"all"`)
 * into a sorted, deduplicated array of valid page numbers within `[1, totalPages]`.
 */
export function parsePdfPageRange(spec, totalPages, maxPages = MAX_PDF_PAGES_EXTRACT) {
  const safeTotal = Math.max(0, Math.floor(totalPages))
  if (safeTotal === 0) return []
  const raw = typeof spec === "string" ? spec.trim().toLowerCase() : ""
  if (!raw || raw === "all" || raw === "*") {
    const cap = Math.min(safeTotal, maxPages)
    return Array.from({ length: cap }, (_, i) => i + 1)
  }

  const picked = new Set()
  for (const token of raw.split(/[\s,;]+/)) {
    if (!token) continue
    const rangeMatch = /^(\d+)-(\d+)$/.exec(token)
    if (rangeMatch) {
      let start = Number.parseInt(rangeMatch[1], 10)
      let end = Number.parseInt(rangeMatch[2], 10)
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue
      if (start > end) [start, end] = [end, start]
      const lo = Math.max(1, start)
      const hi = Math.min(safeTotal, end)
      for (let p = lo; p <= hi && picked.size < maxPages; p += 1) {
        picked.add(p)
      }
      continue
    }
    const single = Number.parseInt(token, 10)
    if (Number.isFinite(single) && single >= 1 && single <= safeTotal && picked.size < maxPages) {
      picked.add(single)
    }
  }
  if (picked.size === 0) {
    const cap = Math.min(safeTotal, maxPages)
    return Array.from({ length: cap }, (_, i) => i + 1)
  }
  return Array.from(picked).sort((a, b) => a - b)
}

/**
 * Reconstructs clean, readable lines & paragraphs from pdf.js `TextContent.items`
 * using baseline Y coordinates, font height, horizontal gap spacing, and `hasEOL`.
 */
export function reconstructPdfPageText(items) {
  if (!Array.isArray(items) || items.length === 0) return ""
  const lines = []
  let currentLine = ""
  let prevY = null
  let prevEndX = null
  let prevHeight = 10

  const flushLine = () => {
    const cleaned = currentLine.replace(/[ \t]+$/g, "")
    currentLine = ""
    if (cleaned.length > 0) {
      lines.push(cleaned)
    }
  }

  for (const item of items) {
    if (!item || typeof item.str !== "string") continue
    const str = item.str
    const tr = Array.isArray(item.transform) && item.transform.length >= 6 ? item.transform : null
    const x = tr ? Number(tr[4]) || 0 : 0
    const y = tr ? Number(tr[5]) || 0 : prevY ?? 0
    const rawHeight = tr ? Math.hypot(Number(tr[2]) || 0, Number(tr[3]) || 0) : 0
    const height = rawHeight > 1 ? rawHeight : prevHeight
    const width = typeof item.width === "number" && Number.isFinite(item.width) ? item.width : 0

    if (prevY !== null) {
      const dy = Math.abs(y - prevY)
      const lineTol = Math.max(2.5, Math.min(height, prevHeight) * 0.45)
      if (dy > lineTol) {
        flushLine()
        if (dy > Math.max(height, prevHeight) * 1.75 && lines.length > 0 && lines[lines.length - 1] !== "") {
          lines.push("")
        }
        prevEndX = null
      } else if (prevEndX !== null && str.length > 0) {
        const gap = x - prevEndX
        const avgCharW = str.length > 0 && width > 0 ? width / str.length : height * 0.45
        if (
          gap > Math.max(1.5, avgCharW * 0.25) &&
          currentLine.length > 0 &&
          !currentLine.endsWith(" ") &&
          !str.startsWith(" ")
        ) {
          currentLine += gap > Math.max(16, avgCharW * 3.2) ? "  " : " "
        }
      }
    }

    currentLine += str
    if (item.hasEOL) {
      flushLine()
      prevY = null
      prevEndX = null
    } else {
      prevY = y
      prevEndX = width > 0 ? x + width : null
      prevHeight = height
    }
  }
  flushLine()

  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

function cleanMetaString(value) {
  if (typeof value !== "string") return undefined
  const trimmed = value.replace(/\u0000/g, "").trim()
  return trimmed.length > 0 ? trimmed.slice(0, 300) : undefined
}

function detectVisualOrScanned({
  pagesRead,
  totalChars,
  imageCount,
  pagesInspectedForImages,
  creator,
  producer
}) {
  if (pagesRead <= 0) return false
  const avgChars = totalChars / pagesRead
  if (totalChars === 0) return true
  if (avgChars < 120 && imageCount > 0) return true
  if (pagesInspectedForImages > 0 && imageCount >= pagesInspectedForImages && avgChars < 350) {
    return true
  }
  const toolSig = `${creator ?? ""} ${producer ?? ""}`.toLowerCase()
  const isDesignOrBoardTool =
    toolSig.includes("figma") ||
    toolSig.includes("illustrator") ||
    toolSig.includes("sketch") ||
    toolSig.includes("miro") ||
    toolSig.includes("keynote") ||
    toolSig.includes("canva")
  if (isDesignOrBoardTool && avgChars < 900) return true
  if (toolSig.includes("skia") && imageCount > 0 && avgChars < 500) return true
  return false
}

// ---- Lightweight raw-stream fallback for damaged / catalog-less synthetic PDFs ----

function decodePdfLiteralString(raw) {
  let out = ""
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch !== "\\") {
      out += ch
      continue
    }
    i += 1
    if (i >= raw.length) break
    const next = raw[i]
    if (next === "n") out += "\n"
    else if (next === "r") out += "\r"
    else if (next === "t") out += "\t"
    else if (next === "b") out += "\b"
    else if (next === "f") out += "\f"
    else if (next === "(" || next === ")" || next === "\\") out += next
    else if (next === "\r") {
      if (raw[i + 1] === "\n") i += 1
    } else if (next === "\n") {
      // line continuation
    } else if (next >= "0" && next <= "7") {
      let oct = next
      for (let k = 0; k < 2 && i + 1 < raw.length; k += 1) {
        const d = raw[i + 1]
        if (d >= "0" && d <= "7") {
          oct += d
          i += 1
        } else {
          break
        }
      }
      out += String.fromCharCode(Number.parseInt(oct, 8) & 0xff)
    } else {
      out += next
    }
  }
  return out
}

function decodeHexToBytes(hex) {
  const clean = hex.replace(/\s+/g, "")
  const padded = clean.length % 2 === 1 ? `${clean}0` : clean
  const bytes = new Uint8Array(padded.length / 2)
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16) || 0
  }
  return bytes
}

function decodeUnicodeHexValue(hex) {
  const bytes = decodeHexToBytes(hex)
  if (bytes.length === 0) return ""
  if (bytes.length === 1) return String.fromCharCode(bytes[0])
  let out = ""
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1])
  }
  return out
}

function parseToUnicodeCMap(text, cmap) {
  const bfcharRe = /beginbfchar([\s\S]*?)endbfchar/g
  let m
  while ((m = bfcharRe.exec(text)) !== null) {
    const pairRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g
    let pm
    while ((pm = pairRe.exec(m[1])) !== null) {
      cmap.set(pm[1].toLowerCase(), decodeUnicodeHexValue(pm[2]))
    }
  }
  const bfrangeRe = /beginbfrange([\s\S]*?)endbfrange/g
  while ((m = bfrangeRe.exec(text)) !== null) {
    const lineRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]+)\])/g
    let rm
    while ((rm = lineRe.exec(m[1])) !== null) {
      const start = Number.parseInt(rm[1], 16)
      const end = Number.parseInt(rm[2], 16)
      const hexLen = rm[1].length
      if (!Number.isFinite(start) || !Number.isFinite(end) || end - start > 512) continue
      if (rm[3]) {
        let dst = Number.parseInt(rm[3], 16)
        for (let code = start; code <= end; code += 1) {
          cmap.set(code.toString(16).padStart(hexLen, "0"), String.fromCodePoint(dst))
          dst += 1
        }
      } else if (rm[4]) {
        const arrRe = /<([0-9a-fA-F]+)>/g
        let idx = 0
        let am
        while ((am = arrRe.exec(rm[4])) !== null && start + idx <= end) {
          cmap.set((start + idx).toString(16).padStart(hexLen, "0"), decodeUnicodeHexValue(am[1]))
          idx += 1
        }
      }
    }
  }
}

function decodePdfHexString(hex, cmap) {
  const bytes = decodeHexToBytes(hex)
  if (bytes.length === 0) return ""
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = ""
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1])
    }
    return out
  }
  if (cmap && cmap.size > 0) {
    let out = ""
    let matched = 0
    if (bytes.length % 2 === 0) {
      for (let i = 0; i < bytes.length; i += 2) {
        const key = ((bytes[i] << 8) | bytes[i + 1]).toString(16).padStart(4, "0")
        const mapped = cmap.get(key)
        if (mapped !== undefined) {
          out += mapped
          matched += 1
        } else {
          out += String.fromCharCode(bytes[i], bytes[i + 1])
        }
      }
      if (matched > 0) return out
    }
    out = ""
    for (let i = 0; i < bytes.length; i += 1) {
      const key = bytes[i].toString(16).padStart(2, "0")
      out += cmap.get(key) ?? String.fromCharCode(bytes[i])
    }
    return out
  }
  let out = ""
  for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i])
  return out
}

function extractFallbackPdfStreams(buf, createAccumulator, maxExpandedBytes) {
  const latin = buf.toString("latin1")
  const streams = []
  const cmap = new Map()
  let searchPos = 0
  let expandedTotal = 0

  while (searchPos < latin.length) {
    const streamKw = latin.indexOf("stream", searchPos)
    if (streamKw < 0) break
    let dataStart = streamKw + 6
    if (latin[dataStart] === "\r" && latin[dataStart + 1] === "\n") dataStart += 2
    else if (latin[dataStart] === "\n") dataStart += 1
    else {
      searchPos = streamKw + 6
      continue
    }
    const endStream = latin.indexOf("endstream", dataStart)
    if (endStream < 0) break
    searchPos = endStream + 9

    const dictSlice = latin.slice(Math.max(0, streamKw - 512), streamKw)
    if (/\/Subtype\s*\/Image\b/.test(dictSlice)) continue
    const isFlate = /\/FlateDecode\b/.test(dictSlice)

    let rawEnd = endStream
    while (rawEnd > dataStart && (buf[rawEnd - 1] === 0x0a || buf[rawEnd - 1] === 0x0d)) {
      rawEnd -= 1
    }
    const slice = buf.subarray(dataStart, rawEnd)
    let decodedBytes = null
    if (isFlate) {
      const remaining = maxExpandedBytes - expandedTotal
      if (remaining <= 0) break
      try {
        decodedBytes = zlib.inflateSync(slice, { maxOutputLength: remaining })
      } catch {
        try {
          decodedBytes = zlib.inflateRawSync(slice, { maxOutputLength: remaining })
        } catch {
          decodedBytes = null
        }
      }
      if (decodedBytes) expandedTotal += decodedBytes.length
    } else if (!/\/Filter\s*\//.test(dictSlice)) {
      decodedBytes = slice
    }
    if (!decodedBytes || decodedBytes.length === 0) continue

    const text = decodedBytes.toString("latin1")
    if (text.includes("beginbfchar") || text.includes("beginbfrange")) {
      parseToUnicodeCMap(text, cmap)
    } else if (text.includes("BT") && (text.includes("Tj") || text.includes("TJ") || text.includes("'"))) {
      streams.push(text)
    }
  }

  const acc = createAccumulator()
  const extractBlock = (content) => {
    let pos = 0
    const len = content.length
    while (pos < len && !acc.isTruncated()) {
      const btIdx = content.indexOf("BT", pos)
      if (btIdx < 0) break
      const prevCh = btIdx > 0 ? content[btIdx - 1] : " "
      const nextCh = btIdx + 2 < len ? content[btIdx + 2] : " "
      if (!/[\s\r\n\]>)]/.test(prevCh) || !/[\s\r\n/<(\[]/.test(nextCh)) {
        pos = btIdx + 2
        continue
      }
      const etIdx = content.indexOf("ET", btIdx + 2)
      const block = content.slice(btIdx + 2, etIdx < 0 ? len : etIdx)
      pos = etIdx < 0 ? len : etIdx + 2

      const stack = []
      let bi = 0
      let blockText = ""
      while (bi < block.length) {
        const ch = block[bi]
        if (/\s/.test(ch)) {
          bi += 1
          continue
        }
        if (ch === "(") {
          let depth = 1
          const start = bi + 1
          bi += 1
          while (bi < block.length && depth > 0) {
            if (block[bi] === "\\") {
              bi += 2
              continue
            }
            if (block[bi] === "(") depth += 1
            else if (block[bi] === ")") depth -= 1
            bi += 1
          }
          stack.push({ type: "str", value: decodePdfLiteralString(block.slice(start, bi - 1)) })
          continue
        }
        if (ch === "<") {
          if (block[bi + 1] === "<") {
            bi += 2
            continue
          }
          const close = block.indexOf(">", bi + 1)
          if (close < 0) break
          stack.push({ type: "str", value: decodePdfHexString(block.slice(bi + 1, close), cmap) })
          bi = close + 1
          continue
        }
        if (ch === "[") {
          const arr = []
          bi += 1
          while (bi < block.length && block[bi] !== "]") {
            const ac = block[bi]
            if (/\s/.test(ac)) {
              bi += 1
              continue
            }
            if (ac === "(") {
              let depth = 1
              const start = bi + 1
              bi += 1
              while (bi < block.length && depth > 0) {
                if (block[bi] === "\\") {
                  bi += 2
                  continue
                }
                if (block[bi] === "(") depth += 1
                else if (block[bi] === ")") depth -= 1
                bi += 1
              }
              arr.push({ type: "str", value: decodePdfLiteralString(block.slice(start, bi - 1)) })
              continue
            }
            if (ac === "<") {
              const close = block.indexOf(">", bi + 1)
              if (close < 0) break
              arr.push({ type: "str", value: decodePdfHexString(block.slice(bi + 1, close), cmap) })
              bi = close + 1
              continue
            }
            const numStart = bi
            while (bi < block.length && !/[\s\]()<>]/.test(block[bi])) bi += 1
            const numVal = Number.parseFloat(block.slice(numStart, bi))
            if (Number.isFinite(numVal)) arr.push({ type: "num", value: numVal })
          }
          if (block[bi] === "]") bi += 1
          stack.push({ type: "arr", value: arr })
          continue
        }
        const start = bi
        while (bi < block.length && !/[\s()<>[\]/%]/.test(block[bi])) bi += 1
        if (bi === start) {
          bi += 1
          continue
        }
        const word = block.slice(start, bi)
        if (word === "Tj") {
          const top = stack.pop()
          if (top && top.type === "str") blockText += top.value
          stack.length = 0
        } else if (word === "'" || word === '"') {
          const top = stack.pop()
          if (top && top.type === "str") blockText += `\n${top.value}`
          stack.length = 0
        } else if (word === "TJ") {
          const top = stack.pop()
          if (top && top.type === "arr") {
            for (const part of top.value) {
              if (part.type === "str") blockText += part.value
              else if (part.type === "num" && part.value < -150) blockText += " "
            }
          }
          stack.length = 0
        } else if (word === "T*" || word === "Td" || word === "TD" || word === "Tm") {
          if (blockText.length > 0 && !blockText.endsWith("\n")) blockText += "\n"
          stack.length = 0
        }
      }
      const cleaned = blockText.replace(/[ \t]+\n/g, "\n").trim()
      if (cleaned.length > 0) acc.append(`${cleaned}\n`)
    }
  }

  for (const s of streams) {
    if (acc.isTruncated()) break
    extractBlock(s)
  }
  if (acc.length() === 0 && latin.includes("BT")) {
    extractBlock(latin)
  }
  return acc.finish()
}

/**
 * Extracts text, page count, metadata, and visual-density flags from a PDF Buffer.
 */
export async function extractPdfBuffer(buf, opts) {
  const { createAccumulator, DocumentExtractionError, maxExpandedBytes, pagesSpec } = opts
  const headerSlice = buf.subarray(0, Math.min(1024, buf.length)).toString("latin1")
  if (!headerSlice.includes("%PDF-")) {
    throw new DocumentExtractionError("Invalid PDF file: missing %PDF- header.", "invalid_pdf", true)
  }
  const latin = buf.toString("latin1")
  if (/\/Encrypt\s+(?:\d+\s+\d+\s+R|<<)/.test(latin)) {
    throw new DocumentExtractionError("Encrypted PDF files are not supported.", "encrypted", true)
  }

  let loadingTask = null
  try {
    const { pdfjs, cMapUrl, standardFontDataUrl } = await loadPdfJs()
    // Copy into an isolated Uint8Array so pdfjs transfer never detaches caller's Buffer.
    const data = new Uint8Array(buf.byteLength)
    data.set(buf)

    loadingTask = pdfjs.getDocument({
      data,
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
      verbosity: pdfjs.VerbosityLevel?.ERRORS ?? 0,
      ...(cMapUrl ? { cMapUrl, cMapPacked: true } : {}),
      ...(standardFontDataUrl ? { standardFontDataUrl } : {})
    })

    const doc = await loadingTask.promise
    const pageCount = doc.numPages
    const pagesToRead = parsePdfPageRange(pagesSpec, pageCount, MAX_PDF_PAGES_EXTRACT)

    let metadata = {}
    try {
      const metaRes = await doc.getMetadata()
      const info = metaRes?.info && typeof metaRes.info === "object" ? metaRes.info : {}
      const title = cleanMetaString(info.Title)
      const author = cleanMetaString(info.Author)
      const subject = cleanMetaString(info.Subject)
      const creator = cleanMetaString(info.Creator)
      const producer = cleanMetaString(info.Producer)
      metadata = {
        ...(title ? { title } : {}),
        ...(author ? { author } : {}),
        ...(subject ? { subject } : {}),
        ...(creator ? { creator } : {}),
        ...(producer ? { producer } : {})
      }
    } catch {
      // ignore missing/corrupt metadata dictionaries
    }

    const acc = createAccumulator()
    const pagesReturned = []
    let totalTextChars = 0
    let imageCount = 0
    let pagesInspectedForImages = 0
    const showPageHeaders = pageCount > 1 || (typeof pagesSpec === "string" && pagesSpec.trim().length > 0)
    const imgOps = new Set([
      pdfjs.OPS?.paintImageXObject,
      pdfjs.OPS?.paintInlineImageXObject,
      pdfjs.OPS?.paintImageMaskXObject,
      pdfjs.OPS?.paintImageXObjectRepeat
    ].filter((v) => typeof v === "number"))

    for (const pageNum of pagesToRead) {
      if (acc.isTruncated()) break
      const page = await doc.getPage(pageNum)
      try {
        const textContent = await page.getTextContent({ includeMarkedContent: false })
        const pageText = reconstructPdfPageText(textContent.items)
        totalTextChars += pageText.length

        if (pagesInspectedForImages < MAX_VISUAL_INSPECT_PAGES && imgOps.size > 0) {
          pagesInspectedForImages += 1
          try {
            const opList = await page.getOperatorList()
            const fnArray = opList?.fnArray
            if (fnArray && typeof fnArray.length === "number") {
              for (let i = 0; i < fnArray.length; i += 1) {
                if (imgOps.has(fnArray[i])) imageCount += 1
              }
            }
          } catch {
            // operator list inspection is best-effort
          }
        }

        pagesReturned.push(pageNum)
        if (showPageHeaders) {
          acc.append(`--- Page ${pageNum} of ${pageCount} ---\n`)
        }
        if (pageText.length > 0) {
          acc.append(`${pageText}\n\n`)
        } else if (showPageHeaders) {
          acc.append("[No extractable text on this page — likely visual/diagram/scanned content.]\n\n")
        }
      } finally {
        try {
          page.cleanup()
        } catch {
          // ignore
        }
      }
    }

    const finished = acc.finish()
    const truncatedByPageCap =
      (!pagesSpec || pagesSpec.trim() === "" || pagesSpec.trim().toLowerCase() === "all") &&
      pageCount > pagesToRead.length
    const likelyVisualOrScanned = detectVisualOrScanned({
      pagesRead: pagesReturned.length,
      totalChars: totalTextChars,
      imageCount,
      pagesInspectedForImages,
      creator: metadata.creator,
      producer: metadata.producer
    })

    return {
      text: finished.text,
      truncated: finished.truncated || truncatedByPageCap,
      pageCount,
      pagesReturned,
      likelyVisualOrScanned,
      imageCount,
      ...(Object.keys(metadata).length > 0 ? { metadata } : {})
    }
  } catch (err) {
    const errName = err && typeof err === "object" && "name" in err ? String(err.name) : ""
    const errMsg = err instanceof Error ? err.message : String(err)
    if (err instanceof DocumentExtractionError) throw err
    if (errName === "PasswordException" || /password/i.test(errMsg)) {
      throw new DocumentExtractionError("Encrypted PDF files are not supported.", "encrypted", true)
    }

    // Fallback for damaged or catalog-less synthetic PDFs that still have valid %PDF- streams
    const fallback = extractFallbackPdfStreams(buf, createAccumulator, maxExpandedBytes)
    if (fallback.text.length > 0) {
      return {
        text: fallback.text,
        truncated: fallback.truncated,
        pageCount: 1,
        pagesReturned: [1],
        likelyVisualOrScanned: false,
        imageCount: 0
      }
    }
    throw new DocumentExtractionError(
      `Invalid or unreadable PDF file: ${errMsg.slice(0, 200)}`,
      "invalid_pdf",
      true
    )
  } finally {
    if (loadingTask) {
      try {
        await loadingTask.destroy()
      } catch {
        // ignore cleanup failure
      }
    }
  }
}
