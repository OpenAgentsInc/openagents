/**
 * Self-contained ISO/IEC 18004 QR Code (ECC Level L, Byte Mode, Versions 1..10)
 * Unicode half-block terminal renderer (`0` runtime dependencies).
 */

interface QrVersionSpec {
  readonly version: number
  readonly totalDataCodewords: number
  readonly ecCodewordsPerBlock: number
  readonly group1Blocks: number
  readonly group1DataCw: number
  readonly group2Blocks: number
  readonly group2DataCw: number
  readonly alignCenters: ReadonlyArray<number>
}

const QR_VERSION_L_SPECS: ReadonlyArray<QrVersionSpec> = [
  { version: 1, totalDataCodewords: 19, ecCodewordsPerBlock: 7, group1Blocks: 1, group1DataCw: 19, group2Blocks: 0, group2DataCw: 0, alignCenters: [] },
  { version: 2, totalDataCodewords: 34, ecCodewordsPerBlock: 10, group1Blocks: 1, group1DataCw: 34, group2Blocks: 0, group2DataCw: 0, alignCenters: [6, 18] },
  { version: 3, totalDataCodewords: 55, ecCodewordsPerBlock: 15, group1Blocks: 1, group1DataCw: 55, group2Blocks: 0, group2DataCw: 0, alignCenters: [6, 22] },
  { version: 4, totalDataCodewords: 80, ecCodewordsPerBlock: 20, group1Blocks: 1, group1DataCw: 80, group2Blocks: 0, group2DataCw: 0, alignCenters: [6, 26] },
  { version: 5, totalDataCodewords: 108, ecCodewordsPerBlock: 26, group1Blocks: 1, group1DataCw: 108, group2Blocks: 0, group2DataCw: 0, alignCenters: [6, 30] },
  { version: 6, totalDataCodewords: 136, ecCodewordsPerBlock: 18, group1Blocks: 2, group1DataCw: 68, group2Blocks: 0, group2DataCw: 0, alignCenters: [6, 34] },
  { version: 7, totalDataCodewords: 156, ecCodewordsPerBlock: 20, group1Blocks: 2, group1DataCw: 78, group2Blocks: 0, group2DataCw: 0, alignCenters: [6, 22, 38] },
  { version: 8, totalDataCodewords: 194, ecCodewordsPerBlock: 24, group1Blocks: 2, group1DataCw: 97, group2Blocks: 0, group2DataCw: 0, alignCenters: [6, 24, 42] },
  { version: 9, totalDataCodewords: 232, ecCodewordsPerBlock: 30, group1Blocks: 2, group1DataCw: 116, group2Blocks: 0, group2DataCw: 0, alignCenters: [6, 26, 46] },
  { version: 10, totalDataCodewords: 274, ecCodewordsPerBlock: 18, group1Blocks: 2, group1DataCw: 68, group2Blocks: 2, group2DataCw: 69, alignCenters: [6, 28, 50] },
  { version: 11, totalDataCodewords: 324, ecCodewordsPerBlock: 20, group1Blocks: 4, group1DataCw: 81, group2Blocks: 0, group2DataCw: 0, alignCenters: [6, 30, 54] },
  { version: 12, totalDataCodewords: 370, ecCodewordsPerBlock: 24, group1Blocks: 2, group1DataCw: 92, group2Blocks: 2, group2DataCw: 93, alignCenters: [6, 32, 58] },
  { version: 13, totalDataCodewords: 428, ecCodewordsPerBlock: 26, group1Blocks: 4, group1DataCw: 107, group2Blocks: 0, group2DataCw: 0, alignCenters: [6, 34, 62] },
  { version: 14, totalDataCodewords: 461, ecCodewordsPerBlock: 30, group1Blocks: 3, group1DataCw: 115, group2Blocks: 1, group2DataCw: 116, alignCenters: [6, 26, 46, 66] }
]

export const QR_MAX_BYTE_LENGTH = 458 as const

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
;(() => {
  let x = 1
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]!
  }
})()

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]!
    for (let j = 0; j < poly.length; j += 1) {
      next[j]! ^= poly[j]!
      next[j + 1]! ^= gfMul(poly[j]!, root)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen)
  const rem = new Uint8Array(ecLen)
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i]! ^ rem[0]!
    rem.copyWithin(0, 1)
    rem[ecLen - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j += 1) {
        rem[j]! ^= gfMul(gen[j + 1]!, factor)
      }
    }
  }
  return rem
}

function selectVersion(byteLen: number): QrVersionSpec {
  for (const spec of QR_VERSION_L_SPECS) {
    const headerBytes = spec.version <= 9 ? 2 : 3
    if (byteLen + headerBytes <= spec.totalDataCodewords) {
      return spec
    }
  }
  throw new Error(`QR payload too long (${byteLen} bytes > ${QR_MAX_BYTE_LENGTH} max for v14-L)`)
}

function encodeDataCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const bits: Array<number> = []
  const pushBits = (val: number, count: number): void => {
    for (let i = count - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1)
    }
  }
  pushBits(0b0100, 4) // Byte mode
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16)
  for (const b of bytes) pushBits(b, 8)

  const capBits = spec.totalDataCodewords * 8
  const term = Math.min(4, capBits - bits.length)
  pushBits(0, term)
  while (bits.length % 8 !== 0) bits.push(0)

  const out = new Uint8Array(spec.totalDataCodewords)
  const written = bits.length / 8
  for (let i = 0; i < written; i += 1) {
    let v = 0
    for (let b = 0; b < 8; b += 1) v = (v << 1) | bits[i * 8 + b]!
    out[i] = v
  }
  const pads = [0xec, 0x11]
  for (let i = written; i < spec.totalDataCodewords; i += 1) {
    out[i] = pads[(i - written) % 2]!
  }
  return out
}

function interleaveCodewords(data: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const dataBlocks: Array<Uint8Array> = []
  const ecBlocks: Array<Uint8Array> = []
  let offset = 0
  for (let i = 0; i < spec.group1Blocks; i += 1) {
    const blk = data.subarray(offset, offset + spec.group1DataCw)
    offset += spec.group1DataCw
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, spec.ecCodewordsPerBlock))
  }
  for (let i = 0; i < spec.group2Blocks; i += 1) {
    const blk = data.subarray(offset, offset + spec.group2DataCw)
    offset += spec.group2DataCw
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, spec.ecCodewordsPerBlock))
  }
  const out: Array<number> = []
  const maxDataLen = Math.max(spec.group1DataCw, spec.group2DataCw)
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]!)
    }
  }
  for (let i = 0; i < spec.ecCodewordsPerBlock; i += 1) {
    for (const ec of ecBlocks) {
      out.push(ec[i]!)
    }
  }
  return Uint8Array.from(out)
}

const utf8Encoder = new TextEncoder()

export function encodeQrMatrix(text: string): ReadonlyArray<ReadonlyArray<boolean>> {
  const bytes = utf8Encoder.encode(text)
  const spec = selectVersion(bytes.byteLength)
  const size = spec.version * 4 + 17
  const modules: Array<Array<boolean>> = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false)
  )
  const isFunc: Array<Array<boolean>> = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false)
  )

  const setFunc = (r: number, c: number, dark: boolean): void => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    modules[r]![c] = dark
    isFunc[r]![c] = true
  }

  // Finder patterns + separators
  const drawFinder = (top: number, left: number): void => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const dist = Math.max(Math.abs(dx - 3), Math.abs(dy - 3))
        const dark = dist !== 2 && dist !== 4
        setFunc(top + dy, left + dx, dark)
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFunc(6, i, i % 2 === 0)
    setFunc(i, 6, i % 2 === 0)
  }

  // Alignment patterns
  for (const cy of spec.alignCenters) {
    for (const cx of spec.alignCenters) {
      if (
        (cy === 6 && cx === 6) ||
        (cy === 6 && cx === size - 7) ||
        (cy === size - 7 && cx === 6)
      ) {
        continue
      }
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          setFunc(cy + dy, cx + dx, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
        }
      }
    }
  }

  // Reserve format bits & dark module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunc(8, i, false)
      setFunc(i, 8, false)
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFunc(8, size - 1 - i, false)
    setFunc(size - 1 - i, 8, false)
  }
  setFunc(size - 8, 8, true)

  // Version bits for version >= 7
  if (spec.version >= 7) {
    let rem = spec.version
    for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
    const verBits = (spec.version << 12) | rem
    for (let i = 0; i < 18; i += 1) {
      const bit = ((verBits >>> i) & 1) !== 0
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      setFunc(a, b, bit)
      setFunc(b, a, bit)
    }
  }

  // Zigzag codeword placement + Mask 0 (`(r + c) % 2 === 0`)
  const codewords = interleaveCodewords(encodeDataCodewords(bytes, spec), spec)
  let bitIdx = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert += 1) {
      const r = upward ? size - 1 - vert : vert
      for (let j = 0; j < 2; j += 1) {
        const c = right - j
        if (isFunc[r]![c]) continue
        let dark = false
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1) !== 0
          bitIdx += 1
        }
        if ((r + c) % 2 === 0) dark = !dark
        modules[r]![c] = dark
      }
    }
    upward = !upward
  }

  // Write Format bits for ECC-L (01) + Mask 0 (000) -> BCH(15,5) masked = 0x77c4 (ISO/IEC 18004 Fig. 25)
  const formatBits = 0x77c4
  const fmtBit = (i: number): boolean => ((formatBits >>> i) & 1) !== 0
  // Copy 1 (top-left): horizontal (8, 0..5, 7, 8) = MSB bits 14..7; vertical (0..5, 7, 8) = LSB bits 0..6
  for (let i = 0; i <= 5; i += 1) setFunc(8, i, fmtBit(14 - i))
  setFunc(8, 7, fmtBit(8))
  setFunc(8, 8, fmtBit(7))
  setFunc(7, 8, fmtBit(6))
  for (let i = 9; i < 15; i += 1) setFunc(14 - i, 8, fmtBit(14 - i))
  // Copy 2 (bottom-left vertical bits 14..8; top-right horizontal bits 7..0)
  for (let i = 0; i < 7; i += 1) setFunc(size - 1 - i, 8, fmtBit(14 - i))
  for (let i = 0; i < 8; i += 1) setFunc(8, size - 8 + i, fmtBit(7 - i))
  setFunc(size - 8, 8, true)

  return modules
}

export function renderQrUnicodeHalfBlocks(text: string, margin = 2): string {
  const mat = encodeQrMatrix(text)
  const n = mat.length
  const total = n + margin * 2
  const get = (r: number, c: number): boolean => {
    const mr = r - margin
    const mc = c - margin
    if (mr < 0 || mr >= n || mc < 0 || mc >= n) return false
    return mat[mr]![mc]!
  }

  const lines: Array<string> = []
  for (let r = 0; r < total; r += 2) {
    let row = ""
    for (let c = 0; c < total; c += 1) {
      const top = get(r, c)
      const bot = r + 1 < total ? get(r + 1, c) : false
      // Dark background terminal convention: light quiet zone / light modules = full block, dark modules = space
      if (!top && !bot) row += "█"
      else if (!top && bot) row += "▀"
      else if (top && !bot) row += "▄"
      else row += " "
    }
    lines.push(row)
  }
  return lines.join("\n")
}

export interface QrSvgSpec {
  readonly viewBoxSize: number
  readonly pathData: string
}

/**
 * Builds a zero-hex vector SVG path (`M<x> <y>h1v1h-1z`) for QR dark modules
 * inside a quiet-zone `viewBox="0 0 <viewBoxSize> <viewBoxSize>"`.
 */
export function buildQrSvgSpec(text: string, margin = 2): QrSvgSpec {
  const mat = encodeQrMatrix(text)
  const n = mat.length
  const viewBoxSize = n + margin * 2
  const segments: Array<string> = []
  for (let r = 0; r < n; r += 1) {
    const row = mat[r]!
    for (let c = 0; c < n; c += 1) {
      if (row[c]) {
        segments.push(`M${c + margin} ${r + margin}h1v1h-1z`)
      }
    }
  }
  return {
    viewBoxSize,
    pathData: segments.join("")
  }
}
