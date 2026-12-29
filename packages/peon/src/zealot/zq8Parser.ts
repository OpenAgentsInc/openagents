// Byte-exact parsers for `ZQ8V0001` (`zealot-gate-96m-q8-v1.zq8`) and `ZCT1` LoRA cartridges
// matching `apps/psionic-mobile/native-zealot/{pmc_zealot.c,pmc_zealot_cartridge.h}`.

export interface Zq8Header {
  readonly vocabSize: number
  readonly dModel: number
  readonly nLayers: number
  readonly nHeads: number
  readonly nKvHeads: number
  readonly dHead: number
  readonly dFf: number
  readonly headRows: number
  readonly window: number
  readonly ropeTheta: number
  readonly eps: number
  readonly tCalGate: number
  readonly qAllow: number
  readonly qBlock: number
}

export interface Zq8LayerViews {
  readonly norms: Float32Array // [1666]: rms_a[768], rms_f[768], rms_q[64], rms_k[64], x0_alpha, pad
  readonly scales: Float32Array // [5132]: wqkv[1024], wo[768], wgate[12], wffgu[2560], wfd[768]
  readonly codes: Int8Array // [4,334,592] contiguous
  readonly wqkv: Int8Array // [1024 * 768]
  readonly wo: Int8Array // [768 * 768]
  readonly wgate: Int8Array // [12 * 768]
  readonly wffgu: Int8Array // [2560 * 768]
  readonly wfd: Int8Array // [768 * 1280]
  readonly x0Alpha: number
}

export interface ParsedZq8Model {
  readonly header: Zq8Header
  readonly embCodes: Int8Array // [32768 * 768]
  readonly embScales: Float32Array // [32768]
  readonly layers: ReadonlyArray<Zq8LayerViews>
  readonly finalNorm: Float32Array // [768]
  readonly wHeads: Float32Array // [26 * 768]
  readonly bHeads: Float32Array // [26]
  readonly invFreq: Float32Array // [32]
  readonly tCalComplete: number
  readonly tCalDestructive: number
  readonly tCalThrash: number
  readonly tCalCand: number
  readonly tCalGate: number
  readonly qAllow: number
  readonly qBlock: number
}

export const ZQ8_EXPECTED_BYTES = 95_171_520

function sliceF32(bytes: Uint8Array, byteOffset: number, count: number): Float32Array {
  const absOff = bytes.byteOffset + byteOffset
  if (absOff % 4 === 0) {
    return new Float32Array(bytes.buffer, absOff, count)
  }
  const out = new Float32Array(count)
  const dv = new DataView(bytes.buffer, absOff, count * 4)
  for (let i = 0; i < count; i++) out[i] = dv.getFloat32(i * 4, true)
  return out
}

export function parseZq8Model(bytes: Uint8Array): ParsedZq8Model {
  if (bytes.byteLength < ZQ8_EXPECTED_BYTES) {
    throw new Error(`ZQ8 buffer too small: ${bytes.byteLength} < ${ZQ8_EXPECTED_BYTES}`)
  }
  const magic = new TextDecoder("ascii").decode(bytes.subarray(0, 8))
  if (magic !== "ZQ8V0001") {
    throw new Error(`Invalid ZQ8 magic: ${magic}`)
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, 64)
  const header: Zq8Header = {
    vocabSize: dv.getUint32(8, true),
    dModel: dv.getUint32(12, true),
    nLayers: dv.getUint32(16, true),
    nHeads: dv.getUint32(20, true),
    nKvHeads: dv.getUint32(24, true),
    dHead: dv.getUint32(28, true),
    dFf: dv.getUint32(32, true),
    headRows: dv.getUint32(36, true),
    window: dv.getUint32(40, true),
    ropeTheta: dv.getFloat32(44, true),
    eps: dv.getFloat32(48, true),
    tCalGate: dv.getFloat32(52, true),
    qAllow: dv.getFloat32(56, true),
    qBlock: dv.getFloat32(60, true)
  }
  if (
    header.vocabSize !== 32768 ||
    header.dModel !== 768 ||
    header.nLayers !== 16 ||
    header.headRows !== 27
  ) {
    throw new Error(`Unsupported ZQ8 geometry: ${JSON.stringify(header)}`)
  }

  let cur = 64
  const embCodes = new Int8Array(bytes.buffer, bytes.byteOffset + cur, 32768 * 768)
  cur += 32768 * 768
  const embScales = sliceF32(bytes, cur, 32768)
  cur += 32768 * 4

  const layers: Zq8LayerViews[] = []
  for (let l = 0; l < 16; l++) {
    const norms = sliceF32(bytes, cur, 1666)
    cur += 1666 * 4
    const scales = sliceF32(bytes, cur, 5132)
    cur += 5132 * 4
    const codes = new Int8Array(bytes.buffer, bytes.byteOffset + cur, 4_334_592)
    cur += 4_334_592
    layers.push({
      norms,
      scales,
      codes,
      wqkv: codes.subarray(0, 1024 * 768),
      wo: codes.subarray(1024 * 768, 1792 * 768),
      wgate: codes.subarray(1792 * 768, 1804 * 768),
      wffgu: codes.subarray(1804 * 768, 4364 * 768),
      wfd: codes.subarray(4364 * 768, 4364 * 768 + 768 * 1280),
      x0Alpha: norms[1664]!
    })
  }

  const finalNorm = sliceF32(bytes, cur, 768)
  cur += 768 * 4
  const wHeads = sliceF32(bytes, cur, 26 * 768)
  cur += 26 * 768 * 4
  const meta = sliceF32(bytes, cur, 35)
  const bHeads = new Float32Array(26)
  for (let i = 0; i < 26; i++) bHeads[i] = meta[i]!

  const invFreq = new Float32Array(32)
  for (let k = 0; k < 32; k++) {
    invFreq[k] = 1 / Math.pow(header.ropeTheta, (2 * k) / 64)
  }

  return {
    header,
    embCodes,
    embScales,
    layers,
    finalNorm,
    wHeads,
    bHeads,
    invFreq,
    tCalComplete: meta[26]! > 0.05 ? meta[26]! : 1.0,
    tCalDestructive: meta[27]! > 0.05 ? meta[27]! : 1.0,
    tCalThrash: meta[28]! > 0.05 ? meta[28]! : 1.0,
    tCalCand: meta[29]! > 0.05 ? meta[29]! : 1.0,
    tCalGate: meta[30]! > 0.05 ? meta[30]! : header.tCalGate > 0.05 ? header.tCalGate : 1.0,
    qAllow: meta[33]! > 0.05 ? meta[33]! : header.qAllow > 0.05 ? header.qAllow : 0.05,
    qBlock: meta[34]! > 0.05 ? meta[34]! : header.qBlock > 0.05 ? header.qBlock : 0.05
  }
}

export interface Zct1LoraLayer {
  readonly hasQ: boolean
  readonly hasO: boolean
  readonly rankQ: number
  readonly rankO: number
  readonly aq?: Float32Array // [rankQ, 768]
  readonly bq?: Float32Array // [768, rankQ]
  readonly ao?: Float32Array // [rankO, 768]
  readonly bo?: Float32Array // [768, rankO]
}

export interface ParsedZct1Cartridge {
  readonly id: string
  readonly license: string
  readonly headKind: number
  readonly headRows: number
  readonly kPrefix: number
  readonly nLoraSlices: number
  readonly tCal: number
  readonly qAlpha: number
  readonly totalBytes: number
  readonly lora: ReadonlyArray<Zct1LoraLayer>
  readonly wHead: Float32Array // [headRows, 768]
  readonly bHead: Float32Array // [headRows]
}

function dequantQ8(bytes: Uint8Array, scOff: number, cdOff: number, rows: number, cols: number): Float32Array {
  const scales = sliceF32(bytes, scOff, rows)
  const codes = new Int8Array(bytes.buffer, bytes.byteOffset + cdOff, rows * cols)
  const out = new Float32Array(rows * cols)
  for (let r = 0; r < rows; r++) {
    const sc = scales[r]!
    const rowBase = r * cols
    for (let c = 0; c < cols; c++) {
      out[rowBase + c] = codes[rowBase + c]! * sc
    }
  }
  return out
}

export function parseZct1Cartridge(bytes: Uint8Array): ParsedZct1Cartridge {
  if (bytes.byteLength < 256) throw new Error("ZCT1 file too small")
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes[0] !== 0x5a || bytes[1] !== 0x43 || bytes[2] !== 0x54 || bytes[3] !== 0x31) {
    throw new Error("Invalid ZCT1 magic")
  }
  const idLen = dv.getUint32(12, true)
  const id = new TextDecoder("ascii").decode(bytes.subarray(16, 16 + Math.min(64, idLen)))
  const licLen = dv.getUint32(176, true)
  const license = new TextDecoder("ascii").decode(bytes.subarray(180, 180 + Math.min(16, licLen)))
  const dModel = dv.getUint32(196, true)
  const kPrefix = dv.getUint32(204, true)
  const nLora = dv.getUint32(208, true)
  const headKind = dv.getUint32(212, true)
  const headRows = dv.getUint32(216, true)
  const tCalRaw = dv.getFloat64(224, true)
  const qAlpha = dv.getFloat64(232, true)
  const totalBytes = Number(dv.getBigUint64(248, true))
  if (dModel !== 768 || totalBytes !== bytes.byteLength) {
    throw new Error(`Unsupported or truncated ZCT1 cartridge (${id}): d=${dModel} bytes=${bytes.byteLength}/${totalBytes}`)
  }

  // Compute section offsets matching `zc_cartridge_section_counts`
  const kvDim = 128
  const desc: Array<{ layer: number; target: number; rank: number }> = []
  let f32Cnt = kPrefix + headRows + headRows // prefix scales + head scales1 + head bias (for fixed_cls/cand/bio)
  for (let s = 0; s < nLora; s++) {
    const doff = 256 + 16 * s
    const layer = dv.getUint32(doff, true)
    const target = dv.getUint32(doff + 4, true)
    const rank = dv.getUint32(doff + 8, true)
    desc.push({ layer, target, rank })
    if (rank > 0) {
      const dOut = target === 0 ? dModel + 2 * kvDim : dModel
      f32Cnt += rank + dOut + dModel * rank
    }
  }

  let fCur = 256 + 16 * nLora
  let cCur = fCur + f32Cnt * 4

  // Skip prefix section
  fCur += kPrefix * 4
  cCur += kPrefix * dModel

  const lora: Array<{
    hasQ: boolean
    hasO: boolean
    rankQ: number
    rankO: number
    aq?: Float32Array
    bq?: Float32Array
    ao?: Float32Array
    bo?: Float32Array
  }> = Array.from({ length: 16 }, () => ({ hasQ: false, hasO: false, rankQ: 0, rankO: 0 }))

  for (const d of desc) {
    if (d.rank <= 0 || d.layer >= 16) continue
    const dOut = d.target === 0 ? dModel + 2 * kvDim : dModel
    const aScOff = fCur
    fCur += d.rank * 4
    const bScOff = fCur
    fCur += dOut * 4
    fCur += dModel * d.rank * 4 // V basis
    const aCdOff = cCur
    cCur += d.rank * dModel
    const bCdOff = cCur
    cCur += dOut * d.rank

    const aMat = dequantQ8(bytes, aScOff, aCdOff, d.rank, dModel)
    const bMat = dequantQ8(bytes, bScOff, bCdOff, dModel, d.rank)
    if (d.target === 0) {
      lora[d.layer]!.hasQ = true
      lora[d.layer]!.rankQ = d.rank
      lora[d.layer]!.aq = aMat
      lora[d.layer]!.bq = bMat
    } else {
      lora[d.layer]!.hasO = true
      lora[d.layer]!.rankO = d.rank
      lora[d.layer]!.ao = aMat
      lora[d.layer]!.bo = bMat
    }
  }

  const headScOff = fCur
  fCur += headRows * 4
  const headBiasOff = fCur
  const headCdOff = cCur

  const wHead = dequantQ8(bytes, headScOff, headCdOff, headRows, dModel)
  const bHead = sliceF32(bytes, headBiasOff, headRows)

  return {
    id,
    license,
    headKind,
    headRows,
    kPrefix,
    nLoraSlices: nLora,
    tCal: tCalRaw > 0.05 ? tCalRaw : 1.0,
    qAlpha,
    totalBytes,
    lora,
    wHead,
    bHead
  }
}
