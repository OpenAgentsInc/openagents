// Firm reason: 6 (Zero-dependency ISO/IEC 18004 Byte-mode QR code encoder & Unicode half-block terminal renderer for oa-desktop pair #14351).

// Error correction level L tables for Versions 1..10:
// [totalCodewords, ecCodewordsPerBlock, numBlocksGroup1, dataCodewordsGroup1, numBlocksGroup2, dataCodewordsGroup2]
const VERSION_EC_L: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
  [0, 0, 0, 0, 0, 0], // dummy index 0
  [26, 7, 1, 19, 0, 0], // V1 (21x21, max 17 bytes)
  [44, 10, 1, 34, 0, 0], // V2 (25x25, max 32 bytes)
  [70, 15, 1, 55, 0, 0], // V3 (29x29, max 53 bytes)
  [100, 20, 1, 80, 0, 0], // V4 (33x33, max 78 bytes)
  [134, 26, 1, 108, 0, 0], // V5 (37x37, max 106 bytes)
  [172, 18, 2, 68, 0, 0], // V6 (41x41, max 134 bytes)
  [196, 20, 2, 78, 0, 0], // V7 (45x45, max 154 bytes)
  [242, 24, 2, 97, 0, 0], // V8 (49x49, max 192 bytes)
  [292, 30, 2, 116, 0, 0], // V9 (53x53, max 230 bytes)
  [346, 18, 2, 68, 2, 69] // V10 (57x57, max 271 bytes)
]

const ALIGNMENT_POSITIONS: ReadonlyArray<ReadonlyArray<number>> = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50]
]

// Precomputed format info bits for EC level L (01) and masks 0..7 (masked with 0x5412).
const FORMAT_INFO_L: ReadonlyArray<number> = [
  0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976
]

// Version info bits for V7..V10 (18-bit BCH).
const VERSION_INFO: Readonly<Record<number, number>> = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3
}

const gfMul = (a: number, b: number): number => {
  let x = a
  let y = b
  let res = 0
  while (y > 0) {
    if ((y & 1) !== 0) res ^= x
    x <<= 1
    if ((x & 0x100) !== 0) x ^= 0x11d
    y >>= 1
  }
  return res
}

const rsGenerator = (degree: number): Uint8Array => {
  let poly = new Uint8Array([1])
  let root = 1
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]!
      next[j + 1] ^= gfMul(poly[j]!, root)
    }
    poly = next
    root = gfMul(root, 2)
  }
  return poly
}

const rsRemainder = (data: Uint8Array, ecCount: number): Uint8Array => {
  const gen = rsGenerator(ecCount)
  const buf = new Uint8Array(data.length + ecCount)
  buf.set(data, 0)
  for (let i = 0; i < data.length; i++) {
    const factor = buf[i]!
    if (factor !== 0) {
      for (let j = 0; j < gen.length; j++) {
        buf[i + j] ^= gfMul(gen[j]!, factor)
      }
    }
  }
  return buf.subarray(data.length)
}

export interface QrMatrix {
  readonly version: number
  readonly size: number
  readonly modules: ReadonlyArray<ReadonlyArray<boolean>>
}

const chooseVersion = (byteLen: number): number => {
  for (let v = 1; v <= 10; v++) {
    const spec = VERSION_EC_L[v]!
    const totalData = spec[2] * spec[3] + spec[4] * spec[5]
    const charCountBits = v <= 9 ? 8 : 16
    const overheadBits = 4 + charCountBits
    const capacityBytes = Math.floor((totalData * 8 - overheadBits) / 8)
    if (byteLen <= capacityBytes) return v
  }
  throw new Error(`QR payload too long (${byteLen} bytes; max 271 bytes)`)
}

const encodeCodewords = (bytes: Uint8Array, version: number): Uint8Array => {
  const [, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data] = VERSION_EC_L[version]!
  const totalData = g1Blocks * g1Data + g2Blocks * g2Data
  const bits: Array<number> = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1)
  }

  // Mode: Byte (0100)
  pushBits(0b0100, 4)
  pushBits(bytes.length, version <= 9 ? 8 : 16)
  for (const b of bytes) pushBits(b, 8)

  // Terminator up to 4 bits
  const maxBits = totalData * 8
  const term = Math.min(4, maxBits - bits.length)
  for (let i = 0; i < term; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const data = new Uint8Array(totalData)
  let byteIdx = 0
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]!
    data[byteIdx++] = b
  }
  let padToggle = 0
  while (byteIdx < totalData) {
    data[byteIdx++] = padToggle === 0 ? 0xec : 0x11
    padToggle ^= 1
  }

  // Split into blocks and compute RS EC
  const dataBlocks: Array<Uint8Array> = []
  const ecBlocks: Array<Uint8Array> = []
  let offset = 0
  for (let i = 0; i < g1Blocks; i++) {
    const blk = data.subarray(offset, offset + g1Data)
    offset += g1Data
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, ecPerBlock))
  }
  for (let i = 0; i < g2Blocks; i++) {
    const blk = data.subarray(offset, offset + g2Data)
    offset += g2Data
    dataBlocks.push(blk)
    ecBlocks.push(rsRemainder(blk, ecPerBlock))
  }

  // Interleave
  const out: Array<number> = []
  const maxDataLen = Math.max(g1Data, g2Data)
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]!)
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecBlocks) out.push(ec[i]!)
  }
  return Uint8Array.from(out)
}

const maskBit = (mask: number, r: number, c: number): boolean => {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0
    case 1:
      return r % 2 === 0
    case 2:
      return c % 3 === 0
    case 3:
      return (r + c) % 3 === 0
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  }
}

const penaltyScore = (grid: ReadonlyArray<ReadonlyArray<boolean>>): number => {
  const n = grid.length
  let score = 0
  // Horizontal & vertical runs >= 5
  for (let r = 0; r < n; r++) {
    let runH = 1
    let runV = 1
    for (let c = 1; c < n; c++) {
      if (grid[r]![c] === grid[r]![c - 1]) {
        runH++
        if (runH === 5) score += 3
        else if (runH > 5) score += 1
      } else {
        runH = 1
      }
      if (grid[c]![r] === grid[c - 1]![r]) {
        runV++
        if (runV === 5) score += 3
        else if (runV > 5) score += 1
      } else {
        runV = 1
      }
    }
  }
  // 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r]![c]
      if (v === grid[r]![c + 1] && v === grid[r + 1]![c] && v === grid[r + 1]![c + 1]) {
        score += 3
      }
    }
  }
  return score
}

export const encodeQrMatrix = (text: string): QrMatrix => {
  const bytes = new TextEncoder().encode(text)
  const version = chooseVersion(bytes.length)
  const size = 17 + version * 4
  const codewords = encodeCodewords(bytes, version)

  const isFunc = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const base = Array.from({ length: size }, () => Array<boolean>(size).fill(false))

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      isFunc[r]![c] = true
      base[r]![c] = dark
    }
  }

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const dark =
          inOuter &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
        setFunc(r, c, dark)
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0)
    setFunc(i, 6, i % 2 === 0)
  }

  // Alignment patterns
  const align = ALIGNMENT_POSITIONS[version]!
  for (const r of align) {
    for (const c of align) {
      if (isFunc[r]![c]) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          setFunc(r + dr, c + dc, dist === 0 || dist === 2)
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false)
      setFunc(i, 8, false)
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, size - 1 - i, false)
    setFunc(size - 1 - i, 8, false)
  }
  setFunc(size - 8, 8, true)

  // Version info (V7+)
  const vInfo = VERSION_INFO[version]
  if (vInfo !== undefined) {
    for (let i = 0; i < 18; i++) {
      const bit = ((vInfo >> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      setFunc(a, b, bit)
      setFunc(b, a, bit)
    }
  }

  // Place data bits in upward/downward 2-column zig-zag
  const dataGrid = base.map((row) => row.slice())
  let bitIndex = 0
  const totalBits = codewords.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    const upward = ((size - 1 - right) / 2) % 2 === 0
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx
        if (isFunc[r]![c]) continue
        let dark = false
        if (bitIndex < totalBits) {
          const byte = codewords[bitIndex >> 3]!
          dark = ((byte >> (7 - (bitIndex & 7))) & 1) === 1
          bitIndex++
        }
        dataGrid[r]![c] = dark
      }
    }
  }

  const writeFormat = (grid: Array<Array<boolean>>, mask: number) => {
    const bits = FORMAT_INFO_L[mask]!
    for (let i = 0; i <= 5; i++) grid[8]![i] = ((bits >> (14 - i)) & 1) === 1
    grid[8]![7] = ((bits >> 8) & 1) === 1
    grid[8]![8] = ((bits >> 7) & 1) === 1
    grid[7]![8] = ((bits >> 6) & 1) === 1
    for (let i = 0; i <= 5; i++) grid[5 - i]![8] = ((bits >> (5 - i)) & 1) === 1

    for (let i = 0; i <= 7; i++) grid[8]![size - 1 - i] = ((bits >> i) & 1) === 1
    for (let i = 0; i <= 6; i++) grid[size - 7 + i]![8] = ((bits >> (14 - i)) & 1) === 1
  }

  let bestGrid = dataGrid
  let bestScore = Number.POSITIVE_INFINITY
  for (let mask = 0; mask < 8; mask++) {
    const candidate = dataGrid.map((row, r) =>
      row.map((val, c) => (isFunc[r]![c] ? val : maskBit(mask, r, c) ? !val : val))
    )
    writeFormat(candidate, mask)
    const sc = penaltyScore(candidate)
    if (sc < bestScore) {
      bestScore = sc
      bestGrid = candidate
    }
  }

  return { version, size, modules: bestGrid }
}

/**
 * Renders a QR matrix as compact Unicode half-blocks (`▀`, `▄`, `█`, ` `) with a 2-module quiet zone.
 * Uses inverted polarity (light blocks on dark terminal background) so phone cameras scan reliably.
 */
export const renderTerminalQr = (text: string, quietZone = 2): string => {
  const { size, modules } = encodeQrMatrix(text)
  const total = size + quietZone * 2
  const isDark = (r: number, c: number): boolean => {
    const mr = r - quietZone
    const mc = c - quietZone
    if (mr < 0 || mr >= size || mc < 0 || mc >= size) return false
    return modules[mr]![mc]!
  }
  const lines: Array<string> = []
  for (let r = 0; r < total; r += 2) {
    let line = ""
    for (let c = 0; c < total; c++) {
      // On dark terminal: white/light module = lit pixel, dark QR module = unlit terminal background
      const topLight = !isDark(r, c)
      const botLight = r + 1 < total ? !isDark(r + 1, c) : true
      if (topLight && botLight) line += "█"
      else if (topLight) line += "▀"
      else if (botLight) line += "▄"
      else line += " "
    }
    lines.push(line)
  }
  return lines.join("\n")
}
