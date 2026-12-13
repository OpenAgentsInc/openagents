/**
 * Zero-Native-Dependency Canonical RGB Image Decoder & PNG Encoder (`OO-19`).
 *
 * Runs identically in Node 24, Bun, Electron, and Vercel Serverless Functions
 * without native `sharp` / `libvips` binary bindings:
 *   - PNG (`IHDR` + `PLTE` + `tRNS` + `IDAT` `zlib.inflateSync` + RFC 2083 scanline
 *     unfiltering None/Sub/Up/Average/Paeth across Grayscale/RGB/Indexed/GrayAlpha/RGBA,
 *     1/2/4/8/16-bit, standard & Adam7 interlaced)
 *   - Baseline JPEG (`SOF0` + `DQT` + `DHT` + `DRI` + `SOS` Huffman + 2D IDCT + BT.601 YCbCr->RGB)
 *   - Uncompressed 24-bit / 32-bit BMP (top-down & bottom-up)
 *   - Binary PPM (`P6`)
 */
import zlib from "node:zlib"

export type DecodedImageFormat = "png" | "jpeg" | "bmp" | "ppm"

export interface DecodedCanonicalRgbImage {
  readonly format: DecodedImageFormat
  readonly width: number
  readonly height: number
  readonly rgb: Uint8Array
}

const MAX_IMAGE_DIM = 16_384
const MAX_INFLATED_PNG_BYTES = 128 * 1024 * 1024

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const readU32BE = (b: Uint8Array, off: number): number =>
  (((b[off] ?? 0) << 24) | ((b[off + 1] ?? 0) << 16) | ((b[off + 2] ?? 0) << 8) | (b[off + 3] ?? 0)) >>> 0

const readU16BE = (b: Uint8Array, off: number): number =>
  (((b[off] ?? 0) << 8) | (b[off + 1] ?? 0)) >>> 0

const readU16LE = (b: Uint8Array, off: number): number =>
  ((b[off] ?? 0) | ((b[off + 1] ?? 0) << 8)) >>> 0

const readI32LE = (b: Uint8Array, off: number): number =>
  (b[off] ?? 0) | ((b[off + 1] ?? 0) << 8) | ((b[off + 2] ?? 0) << 16) | ((b[off + 3] ?? 0) << 24)

const paethPredictor = (a: number, b: number, c: number): number => {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

const unfilterPngPass = (
  src: Uint8Array,
  srcOffset: number,
  passW: number,
  passH: number,
  samplesPerPixel: number,
  bitDepth: number
): { readonly rows: Uint8Array; readonly rowStride: number; readonly nextOffset: number } | null => {
  if (passW === 0 || passH === 0) {
    return { rows: new Uint8Array(0), rowStride: 0, nextOffset: srcOffset }
  }
  const rowBits = passW * samplesPerPixel * bitDepth
  const stride = Math.ceil(rowBits / 8)
  const bpp = Math.max(1, Math.ceil((samplesPerPixel * bitDepth) / 8))
  const needed = passH * (1 + stride)
  if (srcOffset + needed > src.byteLength) return null

  const out = new Uint8Array(passH * stride)
  let inPos = srcOffset
  for (let y = 0; y < passH; y++) {
    const filterType = src[inPos] ?? 0
    inPos += 1
    const rowStart = y * stride
    const prevStart = (y - 1) * stride
    for (let i = 0; i < stride; i++) {
      const raw = src[inPos + i] ?? 0
      const left = i >= bpp ? (out[rowStart + i - bpp] ?? 0) : 0
      const up = y > 0 ? (out[prevStart + i] ?? 0) : 0
      const upLeft = y > 0 && i >= bpp ? (out[prevStart + i - bpp] ?? 0) : 0
      let recon = raw
      if (filterType === 1) {
        recon = (raw + left) & 0xff
      } else if (filterType === 2) {
        recon = (raw + up) & 0xff
      } else if (filterType === 3) {
        recon = (raw + ((left + up) >>> 1)) & 0xff
      } else if (filterType === 4) {
        recon = (raw + paethPredictor(left, up, upLeft)) & 0xff
      } else if (filterType !== 0) {
        return null
      }
      out[rowStart + i] = recon
    }
    inPos += stride
  }
  return { rows: out, rowStride: stride, nextOffset: inPos }
}

const writeRgbPixelFromPngSample = (
  rgbOut: Uint8Array,
  dstPixelIdx: number,
  colorType: number,
  bitDepth: number,
  row: Uint8Array,
  rowStart: number,
  pxInPass: number,
  palette: Uint8Array | null,
  trns: Uint8Array | null
): void => {
  const dstOff = dstPixelIdx * 3
  const blendAlpha = (c: number, a: number): number =>
    a >= 255 ? c : Math.floor((c * a + 127) / 255)

  if (bitDepth === 8) {
    if (colorType === 2) {
      const s = rowStart + pxInPass * 3
      rgbOut[dstOff] = row[s] ?? 0
      rgbOut[dstOff + 1] = row[s + 1] ?? 0
      rgbOut[dstOff + 2] = row[s + 2] ?? 0
      return
    }
    if (colorType === 6) {
      const s = rowStart + pxInPass * 4
      const a = row[s + 3] ?? 255
      rgbOut[dstOff] = blendAlpha(row[s] ?? 0, a)
      rgbOut[dstOff + 1] = blendAlpha(row[s + 1] ?? 0, a)
      rgbOut[dstOff + 2] = blendAlpha(row[s + 2] ?? 0, a)
      return
    }
    if (colorType === 0) {
      const g = row[rowStart + pxInPass] ?? 0
      rgbOut[dstOff] = g
      rgbOut[dstOff + 1] = g
      rgbOut[dstOff + 2] = g
      return
    }
    if (colorType === 4) {
      const s = rowStart + pxInPass * 2
      const g = blendAlpha(row[s] ?? 0, row[s + 1] ?? 255)
      rgbOut[dstOff] = g
      rgbOut[dstOff + 1] = g
      rgbOut[dstOff + 2] = g
      return
    }
    if (colorType === 3) {
      const idx = row[rowStart + pxInPass] ?? 0
      const pOff = idx * 3
      const a = trns && idx < trns.byteLength ? (trns[idx] ?? 255) : 255
      rgbOut[dstOff] = blendAlpha(palette && pOff < palette.byteLength ? (palette[pOff] ?? 0) : 0, a)
      rgbOut[dstOff + 1] = blendAlpha(
        palette && pOff + 1 < palette.byteLength ? (palette[pOff + 1] ?? 0) : 0,
        a
      )
      rgbOut[dstOff + 2] = blendAlpha(
        palette && pOff + 2 < palette.byteLength ? (palette[pOff + 2] ?? 0) : 0,
        a
      )
      return
    }
  }

  if (bitDepth === 16) {
    const scale16 = (hi: number, lo: number): number => Math.round((((hi << 8) | lo) * 255) / 65_535)
    if (colorType === 2) {
      const s = rowStart + pxInPass * 6
      rgbOut[dstOff] = scale16(row[s] ?? 0, row[s + 1] ?? 0)
      rgbOut[dstOff + 1] = scale16(row[s + 2] ?? 0, row[s + 3] ?? 0)
      rgbOut[dstOff + 2] = scale16(row[s + 4] ?? 0, row[s + 5] ?? 0)
      return
    }
    if (colorType === 6) {
      const s = rowStart + pxInPass * 8
      const a = scale16(row[s + 6] ?? 255, row[s + 7] ?? 255)
      rgbOut[dstOff] = blendAlpha(scale16(row[s] ?? 0, row[s + 1] ?? 0), a)
      rgbOut[dstOff + 1] = blendAlpha(scale16(row[s + 2] ?? 0, row[s + 3] ?? 0), a)
      rgbOut[dstOff + 2] = blendAlpha(scale16(row[s + 4] ?? 0, row[s + 5] ?? 0), a)
      return
    }
    if (colorType === 0) {
      const s = rowStart + pxInPass * 2
      const g = scale16(row[s] ?? 0, row[s + 1] ?? 0)
      rgbOut[dstOff] = g
      rgbOut[dstOff + 1] = g
      rgbOut[dstOff + 2] = g
      return
    }
    if (colorType === 4) {
      const s = rowStart + pxInPass * 4
      const a = scale16(row[s + 2] ?? 255, row[s + 3] ?? 255)
      const g = blendAlpha(scale16(row[s] ?? 0, row[s + 1] ?? 0), a)
      rgbOut[dstOff] = g
      rgbOut[dstOff + 1] = g
      rgbOut[dstOff + 2] = g
      return
    }
  }

  if (bitDepth === 1 || bitDepth === 2 || bitDepth === 4) {
    const bitPos = pxInPass * bitDepth
    const byteIdx = rowStart + (bitPos >>> 3)
    const shift = 8 - bitDepth - (bitPos & 7)
    const mask = (1 << bitDepth) - 1
    const sample = ((row[byteIdx] ?? 0) >>> shift) & mask
    if (colorType === 0) {
      const g = Math.round((sample * 255) / mask)
      rgbOut[dstOff] = g
      rgbOut[dstOff + 1] = g
      rgbOut[dstOff + 2] = g
    } else if (colorType === 3) {
      const pOff = sample * 3
      const a = trns && sample < trns.byteLength ? (trns[sample] ?? 255) : 255
      rgbOut[dstOff] = blendAlpha(palette && pOff < palette.byteLength ? (palette[pOff] ?? 0) : 0, a)
      rgbOut[dstOff + 1] = blendAlpha(
        palette && pOff + 1 < palette.byteLength ? (palette[pOff + 1] ?? 0) : 0,
        a
      )
      rgbOut[dstOff + 2] = blendAlpha(
        palette && pOff + 2 < palette.byteLength ? (palette[pOff + 2] ?? 0) : 0,
        a
      )
    }
  }
}

export const decodePngToRgb = (bytes: Uint8Array): DecodedCanonicalRgbImage | null => {
  if (bytes.byteLength < 33) return null
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIG[i]) return null
  }

  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  let sawIhdr = false
  let palette: Uint8Array | null = null
  let trns: Uint8Array | null = null
  const idatParts: Array<Uint8Array> = []
  let totalIdatBytes = 0

  let pos = 8
  while (pos + 12 <= bytes.byteLength) {
    const chunkLen = readU32BE(bytes, pos)
    const type0 = bytes[pos + 4] ?? 0
    const type1 = bytes[pos + 5] ?? 0
    const type2 = bytes[pos + 6] ?? 0
    const type3 = bytes[pos + 7] ?? 0
    const dataStart = pos + 8
    const dataEnd = dataStart + chunkLen
    if (dataEnd + 4 > bytes.byteLength) break
    const chunkType = String.fromCharCode(type0, type1, type2, type3)

    if (chunkType === "IHDR") {
      if (chunkLen < 13) return null
      width = readU32BE(bytes, dataStart)
      height = readU32BE(bytes, dataStart + 4)
      bitDepth = bytes[dataStart + 8] ?? 0
      colorType = bytes[dataStart + 9] ?? 0
      const compression = bytes[dataStart + 10] ?? 0
      const filter = bytes[dataStart + 11] ?? 0
      interlace = bytes[dataStart + 12] ?? 0
      if (
        width < 1 ||
        height < 1 ||
        width > MAX_IMAGE_DIM ||
        height > MAX_IMAGE_DIM ||
        compression !== 0 ||
        filter !== 0 ||
        (interlace !== 0 && interlace !== 1)
      ) {
        return null
      }
      sawIhdr = true
    } else if (chunkType === "PLTE") {
      palette = bytes.subarray(dataStart, dataEnd)
    } else if (chunkType === "tRNS") {
      trns = bytes.subarray(dataStart, dataEnd)
    } else if (chunkType === "IDAT") {
      idatParts.push(bytes.subarray(dataStart, dataEnd))
      totalIdatBytes += chunkLen
    } else if (chunkType === "IEND") {
      break
    }
    pos = dataEnd + 4
  }

  if (!sawIhdr || totalIdatBytes === 0) return null
  const samplesPerPixel =
    colorType === 0
      ? 1
      : colorType === 2
        ? 3
        : colorType === 3
          ? 1
          : colorType === 4
            ? 2
            : colorType === 6
              ? 4
              : 0
  if (samplesPerPixel === 0) return null
  if (colorType === 3 && palette === null) return null

  const compressed = new Uint8Array(totalIdatBytes)
  let copyOff = 0
  for (const part of idatParts) {
    compressed.set(part, copyOff)
    copyOff += part.byteLength
  }

  let inflated: Uint8Array
  try {
    inflated = new Uint8Array(
      zlib.inflateSync(compressed, { maxOutputLength: MAX_INFLATED_PNG_BYTES })
    )
  } catch (err) {
    if (err instanceof Error) return null
    return null
  }

  const rgb = new Uint8Array(width * height * 3)

  if (interlace === 0) {
    const pass = unfilterPngPass(inflated, 0, width, height, samplesPerPixel, bitDepth)
    if (!pass) return null
    for (let y = 0; y < height; y++) {
      const rowStart = y * pass.rowStride
      for (let x = 0; x < width; x++) {
        writeRgbPixelFromPngSample(
          rgb,
          y * width + x,
          colorType,
          bitDepth,
          pass.rows,
          rowStart,
          x,
          palette,
          trns
        )
      }
    }
    return { format: "png", width, height, rgb }
  }

  const x0 = [0, 4, 0, 2, 0, 1, 0]
  const dx = [8, 8, 4, 4, 2, 2, 1]
  const y0 = [0, 0, 4, 0, 2, 0, 1]
  const dy = [8, 8, 8, 4, 4, 2, 2]
  let srcOff = 0
  for (let p = 0; p < 7; p++) {
    const ox = x0[p] ?? 0
    const sx = dx[p] ?? 1
    const oy = y0[p] ?? 0
    const sy = dy[p] ?? 1
    const passW = width > ox ? Math.ceil((width - ox) / sx) : 0
    const passH = height > oy ? Math.ceil((height - oy) / sy) : 0
    if (passW === 0 || passH === 0) continue
    const pass = unfilterPngPass(inflated, srcOff, passW, passH, samplesPerPixel, bitDepth)
    if (!pass) return null
    srcOff = pass.nextOffset
    for (let py = 0; py < passH; py++) {
      const rowStart = py * pass.rowStride
      const imgY = oy + py * sy
      for (let px = 0; px < passW; px++) {
        const imgX = ox + px * sx
        writeRgbPixelFromPngSample(
          rgb,
          imgY * width + imgX,
          colorType,
          bitDepth,
          pass.rows,
          rowStart,
          px,
          palette,
          trns
        )
      }
    }
  }
  return { format: "png", width, height, rgb }
}

/* ---- Zero-Dep RFC 2083 PNG Encoder (CRC32 + configurable filter & zlib level) ---- */

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    tbl[n] = c >>> 0
  }
  return tbl
})()

const crc32Png = (typeBytes: Uint8Array, data: Uint8Array): number => {
  let c = 0xffffffff
  for (let i = 0; i < typeBytes.byteLength; i++) {
    c = (CRC32_TABLE[(c ^ (typeBytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8)
  }
  for (let i = 0; i < data.byteLength; i++) {
    c = (CRC32_TABLE[(c ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

const makePngChunk = (type: string, data: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + data.byteLength)
  const len = data.byteLength >>> 0
  out[0] = (len >>> 24) & 0xff
  out[1] = (len >>> 16) & 0xff
  out[2] = (len >>> 8) & 0xff
  out[3] = len & 0xff
  const typeBytes = new Uint8Array([
    type.charCodeAt(0),
    type.charCodeAt(1),
    type.charCodeAt(2),
    type.charCodeAt(3)
  ])
  out.set(typeBytes, 4)
  out.set(data, 8)
  const crc = crc32Png(typeBytes, data)
  const crcOff = 8 + data.byteLength
  out[crcOff] = (crc >>> 24) & 0xff
  out[crcOff + 1] = (crc >>> 16) & 0xff
  out[crcOff + 2] = (crc >>> 8) & 0xff
  out[crcOff + 3] = crc & 0xff
  return out
}

export const encodeCanonicalRgbToPng = (input: {
  readonly width: number
  readonly height: number
  readonly rgb: Uint8Array
  readonly filterType?: 0 | 1 | 2 | 3 | 4 | undefined
  readonly compressionLevel?: number | undefined
}): Uint8Array => {
  const { width, height, rgb } = input
  const filterType = input.filterType ?? 4
  const stride = width * 3
  const bpp = 3
  const rawScanlines = new Uint8Array(height * (1 + stride))

  for (let y = 0; y < height; y++) {
    const outRow = y * (1 + stride)
    rawScanlines[outRow] = filterType
    const srcRow = y * stride
    const prevRow = (y - 1) * stride
    for (let i = 0; i < stride; i++) {
      const x = rgb[srcRow + i] ?? 0
      const a = i >= bpp ? (rgb[srcRow + i - bpp] ?? 0) : 0
      const b = y > 0 ? (rgb[prevRow + i] ?? 0) : 0
      const c = y > 0 && i >= bpp ? (rgb[prevRow + i - bpp] ?? 0) : 0
      let filtered = x
      if (filterType === 1) filtered = (x - a) & 0xff
      else if (filterType === 2) filtered = (x - b) & 0xff
      else if (filterType === 3) filtered = (x - ((a + b) >>> 1)) & 0xff
      else if (filterType === 4) filtered = (x - paethPredictor(a, b, c)) & 0xff
      rawScanlines[outRow + 1 + i] = filtered
    }
  }

  const ihdr = new Uint8Array(13)
  ihdr[0] = (width >>> 24) & 0xff
  ihdr[1] = (width >>> 16) & 0xff
  ihdr[2] = (width >>> 8) & 0xff
  ihdr[3] = width & 0xff
  ihdr[4] = (height >>> 24) & 0xff
  ihdr[5] = (height >>> 16) & 0xff
  ihdr[6] = (height >>> 8) & 0xff
  ihdr[7] = height & 0xff
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB truecolor
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const compressed = new Uint8Array(
    zlib.deflateSync(rawScanlines, { level: input.compressionLevel ?? 6 })
  )
  const ihdrChunk = makePngChunk("IHDR", ihdr)
  const idatChunk = makePngChunk("IDAT", compressed)
  const iendChunk = makePngChunk("IEND", new Uint8Array(0))
  const png = new Uint8Array(
    PNG_SIG.byteLength + ihdrChunk.byteLength + idatChunk.byteLength + iendChunk.byteLength
  )
  let off = 0
  png.set(PNG_SIG, off)
  off += PNG_SIG.byteLength
  png.set(ihdrChunk, off)
  off += ihdrChunk.byteLength
  png.set(idatChunk, off)
  off += idatChunk.byteLength
  png.set(iendChunk, off)
  return png
}

/* ---- BMP (24-bit BGR / 32-bit BGRA) & PPM (P6) Decoders ---- */

export const decodeBmpToRgb = (bytes: Uint8Array): DecodedCanonicalRgbImage | null => {
  if (bytes.byteLength < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null
  const pixelOffset = readU32BE(
    new Uint8Array([bytes[13] ?? 0, bytes[12] ?? 0, bytes[11] ?? 0, bytes[10] ?? 0]),
    0
  )
  const width = readI32LE(bytes, 18)
  const signedHeight = readI32LE(bytes, 22)
  const topDown = signedHeight < 0
  const height = Math.abs(signedHeight)
  const bpp = readU16LE(bytes, 28)
  const compression = readI32LE(bytes, 30)
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_IMAGE_DIM ||
    height > MAX_IMAGE_DIM ||
    (bpp !== 24 && bpp !== 32) ||
    (compression !== 0 && compression !== 3)
  ) {
    return null
  }
  const bytesPerPx = bpp === 32 ? 4 : 3
  const rowStride = (width * bytesPerPx + 3) & ~3
  if (pixelOffset + rowStride * height > bytes.byteLength) return null

  const rgb = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++) {
    const srcY = topDown ? y : height - 1 - y
    const srcRow = pixelOffset + srcY * rowStride
    for (let x = 0; x < width; x++) {
      const s = srcRow + x * bytesPerPx
      const d = (y * width + x) * 3
      const b = bytes[s] ?? 0
      const g = bytes[s + 1] ?? 0
      const r = bytes[s + 2] ?? 0
      const a = bpp === 32 ? (bytes[s + 3] ?? 255) : 255
      rgb[d] = a === 255 ? r : Math.floor((r * a + 127) / 255)
      rgb[d + 1] = a === 255 ? g : Math.floor((g * a + 127) / 255)
      rgb[d + 2] = a === 255 ? b : Math.floor((b * a + 127) / 255)
    }
  }
  return { format: "bmp", width, height, rgb }
}

export const decodePpmToRgb = (bytes: Uint8Array): DecodedCanonicalRgbImage | null => {
  if (bytes.byteLength < 11 || bytes[0] !== 0x50 || bytes[1] !== 0x36) return null
  const tokens: Array<number> = []
  let i = 2
  while (i < bytes.byteLength && tokens.length < 3) {
    const ch = bytes[i] ?? 0
    if (ch === 0x23) {
      while (i < bytes.byteLength && bytes[i] !== 0x0a) i += 1
      continue
    }
    if (ch <= 0x20) {
      i += 1
      continue
    }
    let val = 0
    let digits = 0
    while (i < bytes.byteLength) {
      const d = bytes[i] ?? 0
      if (d < 0x30 || d > 0x39) break
      val = val * 10 + (d - 0x30)
      digits += 1
      i += 1
    }
    if (digits === 0) return null
    tokens.push(val)
  }
  if (tokens.length < 3 || i >= bytes.byteLength) return null
  if ((bytes[i] ?? 0) <= 0x20) i += 1
  const width = tokens[0] ?? 0
  const height = tokens[1] ?? 0
  const maxVal = tokens[2] ?? 0
  if (width < 1 || height < 1 || width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM || maxVal !== 255) {
    return null
  }
  const pixelBytes = width * height * 3
  if (i + pixelBytes > bytes.byteLength) return null
  return {
    format: "ppm",
    width,
    height,
    rgb: new Uint8Array(bytes.subarray(i, i + pixelBytes))
  }
}

/* ---- Baseline JPEG (SOF0) Decoder ---- */

const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63
])

const IDCT_COS = (() => {
  const tbl = new Float32Array(64)
  for (let x = 0; x < 8; x++) {
    for (let u = 0; u < 8; u++) {
      const cu = u === 0 ? Math.SQRT1_2 : 1
      tbl[x * 8 + u] = cu * Math.cos(((2 * x + 1) * u * Math.PI) / 16)
    }
  }
  return tbl
})()

const idct8x8 = (coeff: Int32Array, out: Uint8Array): void => {
  const tmp = new Float32Array(64)
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      let sum = 0
      for (let u = 0; u < 8; u++) {
        sum += (coeff[y * 8 + u] ?? 0) * (IDCT_COS[x * 8 + u] ?? 0)
      }
      tmp[y * 8 + x] = sum * 0.5
    }
  }
  for (let x = 0; x < 8; x++) {
    for (let y = 0; y < 8; y++) {
      let sum = 0
      for (let v = 0; v < 8; v++) {
        sum += (tmp[v * 8 + x] ?? 0) * (IDCT_COS[y * 8 + v] ?? 0)
      }
      const sample = Math.round(sum * 0.5 + 128)
      out[y * 8 + x] = sample < 0 ? 0 : sample > 255 ? 255 : sample
    }
  }
}

interface JpegHuffTable {
  readonly minCode: Int32Array
  readonly maxCode: Int32Array
  readonly valPtr: Int32Array
  readonly values: Uint8Array
}

const buildHuffTable = (counts: Uint8Array, values: Uint8Array): JpegHuffTable => {
  const minCode = new Int32Array(17)
  const maxCode = new Int32Array(17).fill(-1)
  const valPtr = new Int32Array(17)
  let code = 0
  let k = 0
  for (let bits = 1; bits <= 16; bits++) {
    const cnt = counts[bits - 1] ?? 0
    if (cnt > 0) {
      valPtr[bits] = k
      minCode[bits] = code
      code += cnt - 1
      maxCode[bits] = code
      k += cnt
      code += 1
    }
    code <<= 1
  }
  return { minCode, maxCode, valPtr, values }
}

export const decodeJpegToRgb = (bytes: Uint8Array): DecodedCanonicalRgbImage | null => {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null

  const quantTables: Array<Uint16Array | null> = [null, null, null, null]
  const dcTables: Array<JpegHuffTable | null> = [null, null, null, null]
  const acTables: Array<JpegHuffTable | null> = [null, null, null, null]

  let width = 0
  let height = 0
  let maxH = 1
  let maxV = 1
  let restartInterval = 0
  interface JpegComp {
    readonly id: number
    readonly h: number
    readonly v: number
    readonly qt: number
    dcTd: number
    acTa: number
    pred: number
    blocks: Uint8Array
    blocksW: number
    blocksH: number
  }
  const comps: Array<JpegComp> = []
  let sosOffset = -1

  let pos = 2
  while (pos + 2 <= bytes.byteLength) {
    if (bytes[pos] !== 0xff) {
      pos += 1
      continue
    }
    while (pos < bytes.byteLength && bytes[pos] === 0xff) pos += 1
    if (pos >= bytes.byteLength) break
    const marker = bytes[pos] ?? 0
    pos += 1
    if (marker === 0xd9) break
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue
    if (pos + 2 > bytes.byteLength) return null
    const segLen = readU16BE(bytes, pos)
    if (segLen < 2 || pos + segLen > bytes.byteLength) return null
    const segStart = pos + 2
    const segEnd = pos + segLen

    if (marker === 0xdb) {
      let qPos = segStart
      while (qPos < segEnd) {
        const pqTq = bytes[qPos] ?? 0
        qPos += 1
        const precision = pqTq >>> 4
        const tq = pqTq & 0x0f
        if (tq > 3) return null
        const qt = new Uint16Array(64)
        for (let i = 0; i < 64; i++) {
          if (precision === 0) {
            if (qPos >= segEnd) return null
            qt[i] = bytes[qPos] ?? 1
            qPos += 1
          } else {
            if (qPos + 1 >= segEnd) return null
            qt[i] = readU16BE(bytes, qPos)
            qPos += 2
          }
        }
        quantTables[tq] = qt
      }
    } else if (marker === 0xc0) {
      const precision = bytes[segStart] ?? 0
      height = readU16BE(bytes, segStart + 1)
      width = readU16BE(bytes, segStart + 3)
      const nComp = bytes[segStart + 5] ?? 0
      if (
        precision !== 8 ||
        width < 1 ||
        height < 1 ||
        width > MAX_IMAGE_DIM ||
        height > MAX_IMAGE_DIM ||
        (nComp !== 1 && nComp !== 3)
      ) {
        return null
      }
      comps.length = 0
      maxH = 1
      maxV = 1
      for (let i = 0; i < nComp; i++) {
        const cOff = segStart + 6 + i * 3
        const id = bytes[cOff] ?? 0
        const hv = bytes[cOff + 1] ?? 0x11
        const h = Math.max(1, hv >>> 4)
        const v = Math.max(1, hv & 0x0f)
        const qt = (bytes[cOff + 2] ?? 0) & 0x03
        if (h > 4 || v > 4) return null
        if (h > maxH) maxH = h
        if (v > maxV) maxV = v
        comps.push({
          id,
          h,
          v,
          qt,
          dcTd: 0,
          acTa: 0,
          pred: 0,
          blocks: new Uint8Array(0),
          blocksW: 0,
          blocksH: 0
        })
      }
    } else if (marker === 0xc2) {
      // Progressive JPEG unsupported by baseline scan decoder; allow caller fallback
      return null
    } else if (marker === 0xc4) {
      let hPos = segStart
      while (hPos + 17 <= segEnd) {
        const tcTh = bytes[hPos] ?? 0
        hPos += 1
        const tc = tcTh >>> 4
        const th = tcTh & 0x0f
        if (th > 3 || (tc !== 0 && tc !== 1)) return null
        const counts = bytes.subarray(hPos, hPos + 16)
        hPos += 16
        let totalSyms = 0
        for (let i = 0; i < 16; i++) totalSyms += counts[i] ?? 0
        if (hPos + totalSyms > segEnd) return null
        const values = bytes.subarray(hPos, hPos + totalSyms)
        hPos += totalSyms
        const tbl = buildHuffTable(counts, values)
        if (tc === 0) dcTables[th] = tbl
        else acTables[th] = tbl
      }
    } else if (marker === 0xdd) {
      restartInterval = readU16BE(bytes, segStart)
    } else if (marker === 0xda) {
      if (comps.length === 0) return null
      const ns = bytes[segStart] ?? 0
      if (ns !== comps.length) return null
      for (let i = 0; i < ns; i++) {
        const cs = bytes[segStart + 1 + i * 2] ?? 0
        const tdTa = bytes[segStart + 2 + i * 2] ?? 0
        const comp = comps.find((c) => c.id === cs) ?? comps[i]
        if (!comp) return null
        comp.dcTd = (tdTa >>> 4) & 0x03
        comp.acTa = tdTa & 0x03
      }
      sosOffset = segEnd
      break
    }
    pos = segEnd
  }

  if (sosOffset < 0 || width < 1 || height < 1 || comps.length === 0) return null
  const mcuCols = Math.ceil(width / (maxH * 8))
  const mcuRows = Math.ceil(height / (maxV * 8))
  for (const c of comps) {
    c.blocksW = mcuCols * c.h
    c.blocksH = mcuRows * c.v
    c.blocks = new Uint8Array(c.blocksW * c.blocksH * 64)
  }

  let bytePos = sosOffset
  let bitBuf = 0
  let bitCount = 0

  const nextScanByte = (): number => {
    while (bytePos < bytes.byteLength) {
      const b = bytes[bytePos] ?? 0
      bytePos += 1
      if (b !== 0xff) return b
      let ffNext = bytes[bytePos] ?? 0
      while (bytePos < bytes.byteLength && ffNext === 0xff) {
        bytePos += 1
        ffNext = bytes[bytePos] ?? 0
      }
      bytePos += 1
      if (ffNext === 0x00) return 0xff
      if (ffNext >= 0xd0 && ffNext <= 0xd7) {
        bitBuf = 0
        bitCount = 0
        continue
      }
      return -1
    }
    return -1
  }

  const readBits = (n: number): number => {
    if (n === 0) return 0
    while (bitCount < n) {
      const nb = nextScanByte()
      if (nb < 0) return -1
      bitBuf = (bitBuf << 8) | nb
      bitCount += 8
    }
    bitCount -= n
    return (bitBuf >>> bitCount) & ((1 << n) - 1)
  }

  const decodeHuff = (tbl: JpegHuffTable): number => {
    let code = 0
    for (let bits = 1; bits <= 16; bits++) {
      const bit = readBits(1)
      if (bit < 0) return -1
      code = (code << 1) | bit
      const maxC = tbl.maxCode[bits] ?? -1
      if (maxC >= 0 && code <= maxC) {
        const idx = (tbl.valPtr[bits] ?? 0) + (code - (tbl.minCode[bits] ?? 0))
        return tbl.values[idx] ?? 0
      }
    }
    return -1
  }

  const receiveExtend = (nBits: number): number => {
    if (nBits === 0) return 0
    const v = readBits(nBits)
    if (v < 0) return 0
    const vt = 1 << (nBits - 1)
    return v < vt ? v - ((1 << nBits) - 1) : v
  }

  const coeff = new Int32Array(64)
  const blockPixels = new Uint8Array(64)
  let mcuCounter = 0

  for (let my = 0; my < mcuRows; my++) {
    for (let mx = 0; mx < mcuCols; mx++) {
      if (restartInterval > 0 && mcuCounter > 0 && mcuCounter % restartInterval === 0) {
        bitBuf = 0
        bitCount = 0
        for (const c of comps) c.pred = 0
      }
      mcuCounter += 1

      for (const comp of comps) {
        const dcTbl = dcTables[comp.dcTd]
        const acTbl = acTables[comp.acTa]
        const qt = quantTables[comp.qt]
        if (!dcTbl || !acTbl || !qt) return null

        for (let vy = 0; vy < comp.v; vy++) {
          for (let hx = 0; hx < comp.h; hx++) {
            coeff.fill(0)
            const dcSym = decodeHuff(dcTbl)
            if (dcSym < 0) return null
            const diff = receiveExtend(dcSym & 0x0f)
            comp.pred += diff
            coeff[0] = comp.pred * (qt[0] ?? 1)

            let k = 1
            while (k < 64) {
              const acSym = decodeHuff(acTbl)
              if (acSym < 0) return null
              if (acSym === 0x00) break
              if (acSym === 0xf0) {
                k += 16
                continue
              }
              const run = acSym >>> 4
              const sz = acSym & 0x0f
              k += run
              if (k >= 64) break
              const val = receiveExtend(sz)
              const zz = ZIGZAG[k] ?? k
              coeff[zz] = val * (qt[k] ?? 1)
              k += 1
            }

            idct8x8(coeff, blockPixels)
            const bx = mx * comp.h + hx
            const by = my * comp.v + vy
            const dstOff = (by * comp.blocksW + bx) * 64
            comp.blocks.set(blockPixels, dstOff)
          }
        }
      }
    }
  }

  const sampleComponent = (comp: JpegComp, x: number, y: number): number => {
    const cx = Math.min(comp.blocksW * 8 - 1, Math.floor((x * comp.h) / maxH))
    const cy = Math.min(comp.blocksH * 8 - 1, Math.floor((y * comp.v) / maxV))
    const bx = cx >>> 3
    const by = cy >>> 3
    const px = cx & 7
    const py = cy & 7
    return comp.blocks[(by * comp.blocksW + bx) * 64 + py * 8 + px] ?? 0
  }

  const rgb = new Uint8Array(width * height * 3)
  const c0 = comps[0]!
  const c1 = comps[1]
  const c2 = comps[2]
  const clampByte = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v))

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 3
      const lum = sampleComponent(c0, x, y)
      if (!c1 || !c2) {
        rgb[dst] = lum
        rgb[dst + 1] = lum
        rgb[dst + 2] = lum
      } else {
        const cb = sampleComponent(c1, x, y) - 128
        const cr = sampleComponent(c2, x, y) - 128
        rgb[dst] = clampByte(lum + 1.402 * cr)
        rgb[dst + 1] = clampByte(lum - 0.344136 * cb - 0.714136 * cr)
        rgb[dst + 2] = clampByte(lum + 1.772 * cb)
      }
    }
  }

  return { format: "jpeg", width, height, rgb }
}

/**
 * Decode PNG, baseline JPEG, BMP, or PPM (`P6`) bytes into canonical 3-channel RGB pixels.
 * Returns `null` when input is not a recognized image container (allowing raw-byte fallback).
 */
export const decodeImageToCanonicalRgb = (bytes: Uint8Array): DecodedCanonicalRgbImage | null => {
  if (bytes.byteLength < 4) return null
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return decodePngToRgb(bytes)
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    return decodeJpegToRgb(bytes)
  }
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return decodeBmpToRgb(bytes)
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x36) {
    return decodePpmToRgb(bytes)
  }
  return null
}
