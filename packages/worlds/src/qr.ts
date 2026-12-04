/**
 * Compact zero-dependency QR Code (ISO/IEC 18004 Byte mode, ECC Level L, Versions 1..8)
 * matrix & SVG renderer for scannable invite links.
 */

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
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!
}

const gfMul = (a: number, b: number): number =>
  a === 0 || b === 0 ? 0 : GF_EXP[(GF_LOG[a]! + GF_LOG[b]!) % 255]!

const rsGeneratorPoly = (degree: number): Uint8Array => {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const factor = GF_EXP[i]!
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j] ?? 0) ^ poly[j]!
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(poly[j]!, factor)
    }
    poly = next
  }
  return poly
}

const rsComputeRemainder = (data: Uint8Array, ecCount: number): Uint8Array => {
  const gen = rsGeneratorPoly(ecCount)
  const rem = new Uint8Array(ecCount)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!
    rem.copyWithin(0, 1)
    rem[ecCount - 1] = 0
    for (let j = 0; j < ecCount; j++) {
      rem[j] = (rem[j] ?? 0) ^ gfMul(gen[j + 1]!, factor)
    }
  }
  return rem
}

interface QrVersionSpec {
  readonly version: number
  readonly size: number
  readonly totalCodewords: number
  readonly ecPerBlock: number
  readonly blocks: number
  readonly alignment: ReadonlyArray<number>
}

const VERSION_SPECS: ReadonlyArray<QrVersionSpec> = [
  { version: 1, size: 21, totalCodewords: 26, ecPerBlock: 7, blocks: 1, alignment: [] },
  { version: 2, size: 25, totalCodewords: 44, ecPerBlock: 10, blocks: 1, alignment: [6, 18] },
  { version: 3, size: 29, totalCodewords: 70, ecPerBlock: 15, blocks: 1, alignment: [6, 22] },
  { version: 4, size: 33, totalCodewords: 100, ecPerBlock: 20, blocks: 1, alignment: [6, 26] },
  { version: 5, size: 37, totalCodewords: 134, ecPerBlock: 26, blocks: 1, alignment: [6, 30] },
  { version: 6, size: 41, totalCodewords: 172, ecPerBlock: 18, blocks: 2, alignment: [6, 34] },
  { version: 7, size: 45, totalCodewords: 196, ecPerBlock: 20, blocks: 2, alignment: [6, 22, 38] },
  { version: 8, size: 49, totalCodewords: 242, ecPerBlock: 24, blocks: 2, alignment: [6, 24, 42] }
]

const pushBits = (bits: Array<number>, value: number, count: number) => {
  for (let i = count - 1; i >= 0; i--) {
    bits.push((value >>> i) & 1)
  }
}

export interface QrMatrix {
  readonly size: number
  readonly modules: ReadonlyArray<boolean>
}

export const encodeQrMatrix = (text: string): QrMatrix => {
  const bytes = new TextEncoder().encode(text)
  const spec =
    VERSION_SPECS.find((s) => s.totalCodewords - s.ecPerBlock * s.blocks >= bytes.length + 2) ??
    VERSION_SPECS[VERSION_SPECS.length - 1]!

  const dataCapacity = spec.totalCodewords - spec.ecPerBlock * spec.blocks
  const payload = bytes.slice(0, Math.max(0, dataCapacity - 2))

  const bits: Array<number> = []
  pushBits(bits, 0b0100, 4)
  pushBits(bits, payload.length, 8)
  for (let i = 0; i < payload.length; i++) {
    pushBits(bits, payload[i]!, 8)
  }
  const maxBits = dataCapacity * 8
  const terminator = Math.min(4, maxBits - bits.length)
  pushBits(bits, 0, terminator)
  while (bits.length % 8 !== 0) bits.push(0)

  const dataCodewords = new Uint8Array(dataCapacity)
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k]!
    dataCodewords[i] = b
  }
  let padIdx = 0
  for (let i = bits.length / 8; i < dataCapacity; i++) {
    dataCodewords[i] = padIdx % 2 === 0 ? 0xec : 0x11
    padIdx += 1
  }

  const blockLen = Math.floor(dataCapacity / spec.blocks)
  const dataBlocks: Array<Uint8Array> = []
  const ecBlocks: Array<Uint8Array> = []
  let offset = 0
  for (let b = 0; b < spec.blocks; b++) {
    const slice = dataCodewords.subarray(offset, offset + blockLen)
    offset += blockLen
    dataBlocks.push(slice)
    ecBlocks.push(rsComputeRemainder(slice, spec.ecPerBlock))
  }

  const finalCodewords: Array<number> = []
  for (let i = 0; i < blockLen; i++) {
    for (let b = 0; b < spec.blocks; b++) finalCodewords.push(dataBlocks[b]![i]!)
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) finalCodewords.push(ecBlocks[b]![i]!)
  }

  const size = spec.size
  const modules = new Array<boolean>(size * size).fill(false)
  const isFunc = new Array<boolean>(size * size).fill(false)
  const setFunc = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return
    modules[y * size + x] = dark
    isFunc[y * size + x] = true
  }

  const drawFinder = (cx: number, cy: number) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy))
        const dark = dist !== 2 && dist !== 4
        setFunc(cx + dx, cy + dy, dark)
      }
    }
  }
  drawFinder(3, 3)
  drawFinder(size - 4, 3)
  drawFinder(3, size - 4)

  for (let i = 0; i < size; i++) {
    if (!isFunc[6 * size + i]) setFunc(i, 6, i % 2 === 0)
    if (!isFunc[i * size + 6]) setFunc(6, i, i % 2 === 0)
  }

  for (const ay of spec.alignment) {
    for (const ax of spec.alignment) {
      if ((ax === 6 && ay === 6) || (ax === 6 && ay === size - 7) || (ax === size - 7 && ay === 6)) {
        continue
      }
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunc(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
        }
      }
    }
  }

  for (let i = 0; i <= 8; i++) {
    if (!isFunc[8 * size + i]) setFunc(i, 8, false)
    if (!isFunc[i * size + 8]) setFunc(8, i, false)
  }
  for (let i = 0; i < 8; i++) {
    setFunc(size - 1 - i, 8, false)
    setFunc(8, size - 1 - i, false)
  }
  setFunc(8, size - 8, true)

  if (spec.version >= 7) {
    let rem = spec.version
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
    const verBits = (spec.version << 12) | rem
    for (let i = 0; i < 18; i++) {
      const bit = ((verBits >>> i) & 1) !== 0
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      setFunc(a, b, bit)
      setFunc(b, a, bit)
    }
  }

  let bitIdx = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vert : vert
        if (isFunc[y * size + x]) continue
        let dark = false
        if (bitIdx < finalCodewords.length * 8) {
          dark = ((finalCodewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1) !== 0
        }
        bitIdx += 1
        if ((x + y) % 2 === 0) dark = !dark
        modules[y * size + x] = dark
      }
    }
  }

  const fmtData = (0b01 << 3) | 0
  let fmtRem = fmtData
  for (let i = 0; i < 10; i++) fmtRem = (fmtRem << 1) ^ ((fmtRem >>> 9) * 0x537)
  const fmtBits = ((fmtData << 10) | fmtRem) ^ 0x5412

  const fmtBit = (i: number) => ((fmtBits >>> i) & 1) !== 0
  for (let i = 0; i <= 5; i++) modules[i * size + 8] = fmtBit(i)
  modules[7 * size + 8] = fmtBit(6)
  modules[8 * size + 8] = fmtBit(7)
  modules[8 * size + 7] = fmtBit(8)
  for (let i = 9; i < 15; i++) modules[8 * size + (14 - i)] = fmtBit(i)

  for (let i = 0; i < 8; i++) modules[8 * size + (size - 1 - i)] = fmtBit(i)
  for (let i = 8; i < 15; i++) modules[(size - 15 + i) * size + 8] = fmtBit(i)

  return { size, modules }
}

export const renderQrSvg = (text: string, pixelSize = 180): string => {
  const { size, modules } = encodeQrMatrix(text)
  const quiet = 4
  const full = size + quiet * 2
  const rects: Array<string> = []
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (modules[y * size + x]) {
        rects.push(`<rect x="${x + quiet}" y="${y + quiet}" width="1" height="1"/>`)
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixelSize}" height="${pixelSize}" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges"><rect width="${full}" height="${full}" fill="#ffffff"/><g fill="#090a0f">${rects.join("")}</g></svg>`
}
