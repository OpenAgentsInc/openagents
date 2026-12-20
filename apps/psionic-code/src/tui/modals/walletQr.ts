/**
 * Pure, zero-dependency ISO/IEC 18004 Byte-mode QR Code encoder (ECC Level L)
 * rendered as compact UTF-8 half-block terminal art (`▀`, `▄`, `█`, ` `).
 *
 * Uses 2 QR module rows per terminal line with an inverted light quiet zone
 * (bright foreground blocks representing quiet/light modules and dark cells
 * representing dark QR modules on dark terminals) so standard Bitcoin /
 * Lightning phone wallets scan cleanly off Darklit terminals.
 */

interface QrVersionSpec {
  readonly version: number
  readonly totalCodewords: number
  readonly eccPerBlock: number
  readonly blocksGroup1: number
  readonly dataPerBlock1: number
  readonly blocksGroup2: number
  readonly dataPerBlock2: number
  readonly alignments: ReadonlyArray<number>
}

const VERSION_SPECS: ReadonlyArray<QrVersionSpec> = [
  { version: 1, totalCodewords: 26, eccPerBlock: 7, blocksGroup1: 1, dataPerBlock1: 19, blocksGroup2: 0, dataPerBlock2: 0, alignments: [] },
  { version: 2, totalCodewords: 44, eccPerBlock: 10, blocksGroup1: 1, dataPerBlock1: 34, blocksGroup2: 0, dataPerBlock2: 0, alignments: [6, 18] },
  { version: 3, totalCodewords: 70, eccPerBlock: 15, blocksGroup1: 1, dataPerBlock1: 55, blocksGroup2: 0, dataPerBlock2: 0, alignments: [6, 22] },
  { version: 4, totalCodewords: 100, eccPerBlock: 20, blocksGroup1: 1, dataPerBlock1: 80, blocksGroup2: 0, dataPerBlock2: 0, alignments: [6, 26] },
  { version: 5, totalCodewords: 134, eccPerBlock: 26, blocksGroup1: 1, dataPerBlock1: 108, blocksGroup2: 0, dataPerBlock2: 0, alignments: [6, 30] },
  { version: 6, totalCodewords: 172, eccPerBlock: 18, blocksGroup1: 2, dataPerBlock1: 68, blocksGroup2: 0, dataPerBlock2: 0, alignments: [6, 34] },
  { version: 7, totalCodewords: 196, eccPerBlock: 20, blocksGroup1: 2, dataPerBlock1: 78, blocksGroup2: 0, dataPerBlock2: 0, alignments: [6, 22, 38] },
  { version: 8, totalCodewords: 242, eccPerBlock: 24, blocksGroup1: 2, dataPerBlock1: 97, blocksGroup2: 0, dataPerBlock2: 0, alignments: [6, 24, 42] },
  { version: 9, totalCodewords: 292, eccPerBlock: 30, blocksGroup1: 2, dataPerBlock1: 116, blocksGroup2: 0, dataPerBlock2: 0, alignments: [6, 26, 46] },
  { version: 10, totalCodewords: 346, eccPerBlock: 18, blocksGroup1: 2, dataPerBlock1: 68, blocksGroup2: 2, dataPerBlock2: 69, alignments: [6, 28, 50] },
  { version: 11, totalCodewords: 404, eccPerBlock: 20, blocksGroup1: 4, dataPerBlock1: 81, blocksGroup2: 0, dataPerBlock2: 0, alignments: [6, 30, 54] },
  { version: 12, totalCodewords: 466, eccPerBlock: 24, blocksGroup1: 2, dataPerBlock1: 92, blocksGroup2: 2, dataPerBlock2: 93, alignments: [6, 32, 58] },
  { version: 13, totalCodewords: 532, eccPerBlock: 26, blocksGroup1: 4, dataPerBlock1: 107, blocksGroup2: 0, dataPerBlock2: 0, alignments: [6, 34, 62] },
  { version: 14, totalCodewords: 581, eccPerBlock: 30, blocksGroup1: 3, dataPerBlock1: 115, blocksGroup2: 1, dataPerBlock2: 116, alignments: [6, 26, 46, 66] }
]

const VERSION_INFO_BITS: Readonly<Record<number, number>> = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
  11: 0x0bbf6,
  12: 0x0c762,
  13: 0x0d847,
  14: 0x0e60d
}

// ECC Level L (01), mask 0 (000)
const FORMAT_INFO_L_MASK0 = 0x77c4

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!
  }
}

const gfMul = (a: number, b: number): number =>
  a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!

const rsComputeRemainder = (data: Uint8Array, eccCount: number): Uint8Array => {
  let gen = new Uint8Array([1])
  for (let i = 0; i < eccCount; i++) {
    const next = new Uint8Array(gen.length + 1)
    const root = GF_EXP[i]!
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j]!
      next[j + 1] ^= gfMul(gen[j]!, root)
    }
    gen = next
  }
  const rem = new Uint8Array(eccCount)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!
    rem.copyWithin(0, 1)
    rem[eccCount - 1] = 0
    if (factor !== 0) {
      for (let j = 0; j < eccCount; j++) {
        rem[j] ^= gfMul(gen[j + 1]!, factor)
      }
    }
  }
  return rem
}

const selectVersion = (byteLen: number): QrVersionSpec => {
  for (const spec of VERSION_SPECS) {
    const totalData = spec.blocksGroup1 * spec.dataPerBlock1 + spec.blocksGroup2 * spec.dataPerBlock2
    const charCountBits = spec.version >= 10 ? 16 : 8
    if (4 + charCountBits + byteLen * 8 <= totalData * 8) {
      return spec
    }
  }
  return VERSION_SPECS[VERSION_SPECS.length - 1]!
}

const buildCodewords = (rawBytes: Uint8Array, spec: QrVersionSpec): Uint8Array => {
  const totalData = spec.blocksGroup1 * spec.dataPerBlock1 + spec.blocksGroup2 * spec.dataPerBlock2
  const charCountBits = spec.version >= 10 ? 16 : 8
  const maxBytes = Math.floor((totalData * 8 - 4 - charCountBits) / 8)
  const payload = rawBytes.length > maxBytes ? rawBytes.subarray(0, maxBytes) : rawBytes

  const bits: Array<number> = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }

  pushBits(0b0100, 4)
  pushBits(payload.length, charCountBits)
  for (let i = 0; i < payload.length; i++) pushBits(payload[i]!, 8)

  const maxBits = totalData * 8
  pushBits(0, Math.min(4, maxBits - bits.length))
  while (bits.length % 8 !== 0) bits.push(0)

  const dataBytes = new Uint8Array(totalData)
  let byteIdx = 0
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]!
    dataBytes[byteIdx++] = b
  }
  const padBytes = [0xec, 0x11]
  let padIdx = 0
  while (byteIdx < totalData) {
    dataBytes[byteIdx++] = padBytes[padIdx++ % 2]!
  }

  const dataBlocks: Array<Uint8Array> = []
  const eccBlocks: Array<Uint8Array> = []
  let offset = 0
  for (let i = 0; i < spec.blocksGroup1; i++) {
    const block = dataBytes.subarray(offset, offset + spec.dataPerBlock1)
    offset += spec.dataPerBlock1
    dataBlocks.push(block)
    eccBlocks.push(rsComputeRemainder(block, spec.eccPerBlock))
  }
  for (let i = 0; i < spec.blocksGroup2; i++) {
    const block = dataBytes.subarray(offset, offset + spec.dataPerBlock2)
    offset += spec.dataPerBlock2
    dataBlocks.push(block)
    eccBlocks.push(rsComputeRemainder(block, spec.eccPerBlock))
  }

  const out = new Uint8Array(spec.totalCodewords)
  let outIdx = 0
  const maxDataLen = Math.max(spec.dataPerBlock1, spec.dataPerBlock2)
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) out[outIdx++] = block[i]!
    }
  }
  for (let i = 0; i < spec.eccPerBlock; i++) {
    for (const ecc of eccBlocks) {
      out[outIdx++] = ecc[i]!
    }
  }
  return out
}

export interface TerminalQrMatrix {
  readonly version: number
  readonly size: number
  readonly modules: ReadonlyArray<ReadonlyArray<boolean>>
}

export function encodeTerminalQrMatrix(input: string): TerminalQrMatrix {
  const text = input.trim().length > 0 ? input.trim() : "bitcoin:"
  const rawBytes = new TextEncoder().encode(text)
  const spec = selectVersion(rawBytes.length)
  const codewords = buildCodewords(rawBytes, spec)
  const size = spec.version * 4 + 17

  const modules: Array<Array<boolean>> = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  )
  const isFunction: Array<Array<boolean>> = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  )

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    modules[r]![c] = dark
    isFunction[r]![c] = true
  }

  const drawFinder = (top: number, left: number) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const r = top + dy
        const c = left + dx
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inBorder = dy === 0 || dy === 6 || dx === 0 || dx === 6
        const inCore = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4
        const inFrame = dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6
        setFunc(r, c, inFrame && (inBorder || inCore))
      }
    }
  }

  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0)
    setFunc(i, 6, i % 2 === 0)
  }

  const alignCoords = spec.alignments
  for (const r of alignCoords) {
    for (const c of alignCoords) {
      const overlaps =
        (r === 6 && c === 6) ||
        (r === 6 && c === alignCoords[alignCoords.length - 1]) ||
        (r === alignCoords[alignCoords.length - 1] && c === 6)
      if (overlaps) continue
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunc(r + dy, c + dx, Math.max(Math.abs(dy), Math.abs(dx)) !== 1)
        }
      }
    }
  }

  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false)
      setFunc(i, 8, false)
    }
  }
  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, false)
  for (let i = 0; i < 7; i++) setFunc(size - 1 - i, 8, false)
  setFunc(size - 8, 8, true)

  const versionBits = VERSION_INFO_BITS[spec.version]
  if (versionBits !== undefined) {
    for (let i = 0; i < 18; i++) {
      const bit = ((versionBits >>> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      setFunc(a, b, bit)
      setFunc(b, a, bit)
    }
  }

  let bitIdx = 0
  const totalBits = codewords.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    const upward = ((right + 1) & 2) === 0
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert
      for (let j = 0; j < 2; j++) {
        const c = right - j
        if (isFunction[r]![c]) continue
        const dark =
          bitIdx < totalBits
            ? ((codewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1) === 1
            : false
        bitIdx++
        modules[r]![c] = dark
      }
    }
  }

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!isFunction[r]![c] && (r + c) % 2 === 0) {
        modules[r]![c] = !modules[r]![c]
      }
    }
  }

  for (let i = 0; i <= 5; i++) setFunc(8, i, ((FORMAT_INFO_L_MASK0 >>> (14 - i)) & 1) === 1)
  setFunc(8, 7, ((FORMAT_INFO_L_MASK0 >>> 8) & 1) === 1)
  setFunc(8, 8, ((FORMAT_INFO_L_MASK0 >>> 7) & 1) === 1)
  setFunc(7, 8, ((FORMAT_INFO_L_MASK0 >>> 6) & 1) === 1)
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, ((FORMAT_INFO_L_MASK0 >>> (14 - i)) & 1) === 1)
  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, ((FORMAT_INFO_L_MASK0 >>> i) & 1) === 1)
  for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, ((FORMAT_INFO_L_MASK0 >>> i) & 1) === 1)

  return { version: spec.version, size, modules }
}

/**
 * Renders a QR payload as compact UTF-8 half-block lines suitable for dark
 * terminals (inverted: bright block = light module/quiet zone, space = dark module).
 */
export function renderTerminalQrLines(
  input: string,
  options?: { readonly quietZone?: number | undefined }
): ReadonlyArray<string> {
  const matrix = encodeTerminalQrMatrix(input)
  const quiet = options?.quietZone ?? 1
  const total = matrix.size + quiet * 2

  const isLight = (r: number, c: number): boolean => {
    const mr = r - quiet
    const mc = c - quiet
    if (mr < 0 || mr >= matrix.size || mc < 0 || mc >= matrix.size) return true
    return !matrix.modules[mr]![mc]
  }

  const lines: Array<string> = []
  for (let r = 0; r < total; r += 2) {
    let line = ""
    for (let c = 0; c < total; c++) {
      const top = isLight(r, c)
      const bottom = r + 1 < total ? isLight(r + 1, c) : true
      if (top && bottom) line += "█"
      else if (top && !bottom) line += "▀"
      else if (!top && bottom) line += "▄"
      else line += " "
    }
    lines.push(line)
  }
  return lines
}
