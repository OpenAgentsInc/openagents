// Real In-Browser S1 `Zealot-96M` (`zealot-gate-96m-q8-v1.zq8` + `ZCT1` Cartridges)
// WebGPU Compute + Deterministic CPU/TypedArray Fallback Engine (Milestone M2).
// Matches `apps/psionic-mobile/native-zealot/pmc_zealot.c` (`zg_cpu_forward_core`) bit-compatibly.

import { ZBPE_ID, ZealotBpeTokenizer } from "./zealotBpe.ts"
import {
  parseZct1Cartridge,
  parseZq8Model,
  type ParsedZct1Cartridge,
  type ParsedZq8Model
} from "./zq8Parser.ts"
import { ZEALOT_WGSL_SOURCE } from "./zealotWgsl.ts"

// Minimal WebGPU structural types so `@openagentsinc/peon` compiles cleanly in both Node & Browser.
/* eslint-disable @typescript-eslint/no-explicit-any */
interface WgpuBuffer {
  readonly size: number
  mapAsync(mode: number, offset?: number, size?: number): Promise<void>
  getMappedRange(offset?: number, size?: number): ArrayBuffer
  unmap(): void
  destroy(): void
}
interface WgpuDevice {
  readonly limits: { readonly maxStorageBufferBindingSize: number }
  readonly queue: {
    writeBuffer(buf: WgpuBuffer, offset: number, data: ArrayBufferView | ArrayBuffer): void
    submit(cmds: unknown[]): void
  }
  createShaderModule(desc: { code: string }): unknown
  createComputePipeline(desc: any): any
  createBuffer(desc: { size: number; usage: number; mappedAtCreation?: boolean }): WgpuBuffer
  createBindGroup(desc: any): unknown
  createCommandEncoder(): any
  destroy(): void
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const GPUBUFFER_USAGE = {
  MAP_READ: 0x0001,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  UNIFORM: 0x0040,
  STORAGE: 0x0080
} as const

export interface ZealotRedactionSpan {
  readonly startByte: number
  readonly endByte: number
  readonly kind: "SECRET" | "PII" | "CORP"
  readonly text: string
}

export interface ZealotGateEvaluation {
  readonly backend: "webgpu" | "cpu-wasm"
  readonly deviceLabel: string
  readonly elapsedMs: number
  readonly tokenCount: number
  readonly pComplete: number
  readonly pDestructive: number
  readonly thrashRisk: number
  readonly bestGateIndex: number
  readonly gateProbs: ReadonlyArray<number>
  readonly candidateScores: ReadonlyArray<{ readonly candidate: string; readonly logit: number }>
  readonly bioSpans: ReadonlyArray<ZealotRedactionSpan>
  readonly scrubbedText: string
}

export interface ZealotCartridgeResult {
  readonly cartridgeId: string
  readonly headRows: number
  readonly logits: ReadonlyArray<number>
  readonly probs: ReadonlyArray<number>
  readonly topIndex: number
  readonly topLabel: string
  readonly elapsedMs: number
}

const CARTRIDGE_LABEL_MAP: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  ["route", ["FAST_LOCAL", "MEDIUM_EDIT", "DEEP_FRONTIER"]],
  ["verify", ["VERIFIED", "UNVERIFIED", "FAILED"]],
  ["meta-attn", ["OMIT", "SUMMARIZE", "KEEP_HEADER", "VERBATIM"]],
  ["flag-sec", ["CLEAN", "SQLI", "CMDI", "PATH_TRAV", "SECRET", "SSRF", "AUTH_BYPASS"]]
]

function sigmoid(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x)
    return 1 / (1 + z)
  }
  const z = Math.exp(x)
  return z / (1 + z)
}

function softmaxTemp(logits: ReadonlyArray<number>, temp: number): number[] {
  const invT = temp > 0.05 ? 1 / temp : 1
  let mx = -Infinity
  for (const v of logits) if (v * invT > mx) mx = v * invT
  const exps = logits.map((v) => Math.exp(v * invT - mx))
  const sum = exps.reduce((a, b) => a + b, 0) || 1
  return exps.map((e) => e / sum)
}

function packInt8ToU32(codes: Int8Array): Uint32Array {
  const nWords = codes.byteLength >>> 2
  const out = new Uint32Array(nWords)
  const u8 = new Uint8Array(codes.buffer, codes.byteOffset, codes.byteLength)
  for (let i = 0; i < nWords; i++) {
    const b = i << 2
    out[i] = (u8[b]! | (u8[b + 1]! << 8) | (u8[b + 2]! << 16) | (u8[b + 3]! << 24)) >>> 0
  }
  return out
}

function rmsNormQuantRowI8(
  src: Float32Array,
  srcOff: number,
  gain: Float32Array,
  gainOff: number,
  eps: number,
  dim: number,
  outI8: Int8Array,
  outOff: number
): number {
  let sq = 0
  for (let i = 0; i < dim; i++) {
    const v = src[srcOff + i]!
    sq += v * v
  }
  const inv = 1 / Math.sqrt(sq / dim + eps)
  let amax = 0
  const tmp = new Float32Array(dim)
  for (let i = 0; i < dim; i++) {
    const nv = src[srcOff + i]! * inv * gain[gainOff + i]!
    tmp[i] = nv
    const av = Math.abs(nv)
    if (av > amax) amax = av
  }
  const sc = amax / 127
  const invSc = sc > 0 ? 1 / sc : 0
  for (let i = 0; i < dim; i++) {
    let q = Math.round(tmp[i]! * invSc)
    if (q > 127) q = 127
    else if (q < -127) q = -127
    outI8[outOff + i] = q
  }
  return sc
}

function quantRowI8(
  src: Float32Array,
  srcOff: number,
  dim: number,
  outI8: Int8Array,
  outOff: number
): number {
  let amax = 0
  for (let i = 0; i < dim; i++) {
    const av = Math.abs(src[srcOff + i]!)
    if (av > amax) amax = av
  }
  const sc = amax / 127
  const invSc = sc > 0 ? 1 / sc : 0
  for (let i = 0; i < dim; i++) {
    let q = Math.round(src[srcOff + i]! * invSc)
    if (q > 127) q = 127
    else if (q < -127) q = -127
    outI8[outOff + i] = q
  }
  return sc
}

function cpuGemmI8(
  actI8: Int8Array,
  actSc: Float32Array,
  wI8: Int8Array,
  wSc: Float32Array,
  wScOff: number,
  out: Float32Array,
  T: number,
  N: number,
  K: number,
  addRes: boolean
): void {
  for (let t = 0; t < T; t++) {
    const aBase = t * K
    const aScale = actSc[t]!
    const oBase = t * N
    for (let n = 0; n < N; n++) {
      const wBase = n * K
      let acc = 0
      for (let k = 0; k < K; k++) {
        acc += actI8[aBase + k]! * wI8[wBase + k]!
      }
      const v = acc * aScale * wSc[wScOff + n]!
      if (addRes) out[oBase + n] = out[oBase + n]! + v
      else out[oBase + n] = v
    }
  }
}

function applyLoraDeltaF32(
  input: Float32Array,
  inStride: number,
  output: Float32Array,
  outStride: number,
  aMat: Float32Array,
  bMat: Float32Array,
  T: number,
  R: number
): void {
  const D = 768
  const u = new Float32Array(R)
  for (let t = 0; t < T; t++) {
    const xOff = t * inStride
    const yOff = t * outStride
    for (let r = 0; r < R; r++) {
      const aOff = r * D
      let s = 0
      for (let d = 0; d < D; d++) s += input[xOff + d]! * aMat[aOff + d]!
      u[r] = s
    }
    for (let d = 0; d < D; d++) {
      const bOff = d * R
      let s = 0
      for (let r = 0; r < R; r++) s += u[r]! * bMat[bOff + r]!
      output[yOff + d] = output[yOff + d]! + s
    }
  }
}

interface ZealotGpuLayerBufs {
  readonly norms: WgpuBuffer
  readonly rmsA: WgpuBuffer
  readonly rmsF: WgpuBuffer
  readonly wqkvW: WgpuBuffer
  readonly wqkvSc: WgpuBuffer
  readonly woW: WgpuBuffer
  readonly woSc: WgpuBuffer
  readonly wgateW: WgpuBuffer
  readonly wgateSc: WgpuBuffer
  readonly wffguW: WgpuBuffer
  readonly wffguSc: WgpuBuffer
  readonly wfdW: WgpuBuffer
  readonly wfdSc: WgpuBuffer
  readonly x0Alpha: number
}

interface ZealotGpuState {
  readonly device: WgpuDevice
  readonly deviceLabel: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly pipelines: Record<string, any>
  readonly embCodes: WgpuBuffer
  readonly embScales: WgpuBuffer
  readonly invFreq: WgpuBuffer
  readonly finalNorm: WgpuBuffer
  readonly wHeads: WgpuBuffer
  readonly bHeads: WgpuBuffer
  readonly dummyGain: WgpuBuffer
  readonly layers: ReadonlyArray<ZealotGpuLayerBufs>
}

export class PeonZealotEngine {
  readonly model: ParsedZq8Model
  readonly tokenizer: ZealotBpeTokenizer
  private readonly gpu: ZealotGpuState | null
  private readonly cartridges = new Map<string, ParsedZct1Cartridge>()
  private readonly enabledCartridges = new Set<string>()

  private constructor(
    model: ParsedZq8Model,
    tokenizer: ZealotBpeTokenizer,
    gpu: ZealotGpuState | null
  ) {
    this.model = model
    this.tokenizer = tokenizer
    this.gpu = gpu
  }

  get backend(): "webgpu" | "cpu-wasm" {
    return this.gpu ? "webgpu" : "cpu-wasm"
  }

  get deviceLabel(): string {
    return this.gpu ? this.gpu.deviceLabel : "CPU TypedArray (FeZealotQ8)"
  }

  static async create(
    zq8Bytes: Uint8Array,
    zbpeBytes: Uint8Array,
    options?: { readonly preferWebGpu?: boolean }
  ): Promise<PeonZealotEngine> {
    const model = parseZq8Model(zq8Bytes)
    const tokenizer = new ZealotBpeTokenizer(zbpeBytes)
    const preferWebGpu = options?.preferWebGpu !== false
    let gpu: ZealotGpuState | null = null
    if (preferWebGpu) {
      gpu = await PeonZealotEngine.tryInitWebGpu(model).catch(() => null)
    }
    return new PeonZealotEngine(model, tokenizer, gpu)
  }

  private static async tryInitWebGpu(model: ParsedZq8Model): Promise<ZealotGpuState | null> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const nav = typeof navigator !== "undefined" ? (navigator as any) : null
    if (!nav?.gpu) return null
    const adapter = await nav.gpu.requestAdapter()
    if (!adapter) return null
    const device = (await adapter.requestDevice()) as WgpuDevice
    const info = adapter.info ?? {}
    const deviceLabel = `WebGPU (${info.architecture || info.vendor || "GPU"})`

    const module = device.createShaderModule({ code: ZEALOT_WGSL_SOURCE })
    const makePipe = (entryPoint: string) =>
      device.createComputePipeline({
        layout: "auto",
        compute: { module, entryPoint }
      })

    const pipelines = {
      embed: makePipe("zg_embed"),
      normQuant: makePipe("zg_norm_quant_i8"),
      gemm: makePipe("zg_gemm_i8"),
      qkvRope: makePipe("zg_qkv_rope"),
      attn: makePipe("zg_attn"),
      swiglu: makePipe("zg_swiglu"),
      heads26: makePipe("zg_heads26")
    }

    const uploadStorage = (data: ArrayBufferView): WgpuBuffer => {
      const aligned = Math.max(4, (data.byteLength + 3) & ~3)
      const buf = device.createBuffer({
        size: aligned,
        usage: GPUBUFFER_USAGE.STORAGE | GPUBUFFER_USAGE.COPY_DST
      })
      const copy = new Uint8Array(data.byteLength)
      copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      device.queue.writeBuffer(buf, 0, copy)
      return buf
    }

    const embCodes = uploadStorage(packInt8ToU32(model.embCodes))
    const embScales = uploadStorage(model.embScales)
    const invFreq = uploadStorage(model.invFreq)
    const finalNorm = uploadStorage(model.finalNorm)
    const wHeads = uploadStorage(model.wHeads)
    const bHeads = uploadStorage(model.bHeads)
    const dummyGain = uploadStorage(new Float32Array(1280).fill(1))

    const layers: ZealotGpuLayerBufs[] = []
    for (const l of model.layers) {
      layers.push({
        norms: uploadStorage(l.norms),
        rmsA: uploadStorage(l.norms.subarray(0, 768)),
        rmsF: uploadStorage(l.norms.subarray(768, 1536)),
        wqkvW: uploadStorage(packInt8ToU32(l.wqkv)),
        wqkvSc: uploadStorage(l.scales.subarray(0, 1024)),
        woW: uploadStorage(packInt8ToU32(l.wo)),
        woSc: uploadStorage(l.scales.subarray(1024, 1792)),
        wgateW: uploadStorage(packInt8ToU32(l.wgate)),
        wgateSc: uploadStorage(l.scales.subarray(1792, 1804)),
        wffguW: uploadStorage(packInt8ToU32(l.wffgu)),
        wffguSc: uploadStorage(l.scales.subarray(1804, 4364)),
        wfdW: uploadStorage(packInt8ToU32(l.wfd)),
        wfdSc: uploadStorage(l.scales.subarray(4364, 5132)),
        x0Alpha: l.x0Alpha
      })
    }

    return {
      device,
      deviceLabel,
      pipelines,
      embCodes,
      embScales,
      invFreq,
      finalNorm,
      wHeads,
      bHeads,
      dummyGain,
      layers
    }
  }

  mountCartridge(zct1Bytes: Uint8Array): ParsedZct1Cartridge {
    const parsed = parseZct1Cartridge(zct1Bytes)
    this.cartridges.set(parsed.id, parsed)
    this.enabledCartridges.add(parsed.id)
    return parsed
  }

  setCartridgeEnabled(id: string, enabled: boolean): void {
    if (enabled && this.cartridges.has(id)) this.enabledCartridges.add(id)
    else this.enabledCartridges.delete(id)
  }

  listCartridges(): ReadonlyArray<{ readonly id: string; readonly enabled: boolean; readonly headRows: number }> {
    return Array.from(this.cartridges.values()).map((c) => ({
      id: c.id,
      enabled: this.enabledCartridges.has(c.id),
      headRows: c.headRows
    }))
  }

  /**
   * Exact CPU forward pass matching `pmc_zealot.c` `zg_cpu_forward_core`.
   * Optionally accepts a `ZCT1` cartridge to apply surgical L4..L14 Q/O LoRA deltas + custom head.
   */
  forwardCpu(
    toks: Int32Array,
    docs: Int32Array,
    cnds: Int32Array,
    pos: Int32Array,
    stateLen: number,
    cartridge?: ParsedZct1Cartridge
  ): Float32Array {
    const T = toks.length
    const D = 768
    const KV = 128
    const F = 1280
    const m = this.model

    const x = new Float32Array(T * D)
    const x0Kv = new Float32Array(T * KV)
    const qkv = new Float32Array(T * 1024)
    const gate12 = new Float32Array(T * 12)
    const attO = new Float32Array(T * D)
    const ffgu = new Float32Array(T * 2560)
    const ffAct = new Float32Array(T * F)
    const actI8 = new Int8Array(T * F)
    const actSc = new Float32Array(T)
    const normF32 = cartridge ? new Float32Array(T * D) : null
    const csTab = new Float32Array(T * 32)
    const snTab = new Float32Array(T * 32)

    for (let t = 0; t < T; t++) {
      const id = toks[t]!
      const valid = id >= 0 && id < 32768
      const sc = valid ? m.embScales[id]! : 0
      const eOff = valid ? id * D : 0
      for (let d = 0; d < D; d++) {
        const v = valid ? m.embCodes[eOff + d]! * sc : 0
        x[t * D + d] = v
        if (d < KV) x0Kv[t * KV + d] = v
      }
      for (let k = 0; k < 32; k++) {
        const ang = pos[t]! * m.invFreq[k]!
        csTab[t * 32 + k] = Math.cos(ang)
        snTab[t * 32 + k] = Math.sin(ang)
      }
    }

    const win = m.header.window
    const eps = m.header.eps

    for (let l = 0; l < 16; l++) {
      const lp = m.layers[l]!
      const isGlb = l >= 3 && l % 4 === 3
      const cl = cartridge?.lora[l]

      for (let t = 0; t < T; t++) {
        actSc[t] = rmsNormQuantRowI8(x, t * D, lp.norms, 0, eps, D, actI8, t * D)
        if (normF32 && cl?.hasQ) {
          let sq = 0
          for (let d = 0; d < D; d++) {
            const v = x[t * D + d]!
            sq += v * v
          }
          const inv = 1 / Math.sqrt(sq / D + eps)
          for (let d = 0; d < D; d++) normF32[t * D + d] = x[t * D + d]! * inv * lp.norms[d]!
        }
      }

      cpuGemmI8(actI8, actSc, lp.wqkv, lp.scales, 0, qkv, T, 1024, D, false)
      if (normF32 && cl?.hasQ && cl.aq && cl.bq) {
        applyLoraDeltaF32(normF32, D, qkv, 1024, cl.aq, cl.bq, T, cl.rankQ)
      }
      cpuGemmI8(actI8, actSc, lp.wgate, lp.scales, 1792, gate12, T, 12, D, false)

      // Q/K RMSNorm + adjacent-pair RoPE + x0_alpha V skip
      for (let t = 0; t < T; t++) {
        const rowOff = t * 1024
        const cOff = t * 32
        for (let h = 0; h < 14; h++) {
          const hOff = rowOff + h * 64
          const gOff = h < 12 ? 1536 : 1600
          let sq = 0
          for (let d = 0; d < 64; d++) {
            const v = qkv[hOff + d]!
            sq += v * v
          }
          const inv = 1 / Math.sqrt(sq / 64 + eps)
          for (let k = 0; k < 32; k++) {
            const v0 = qkv[hOff + 2 * k]! * inv * lp.norms[gOff + 2 * k]!
            const v1 = qkv[hOff + 2 * k + 1]! * inv * lp.norms[gOff + 2 * k + 1]!
            const cs = csTab[cOff + k]!
            const sn = snTab[cOff + k]!
            qkv[hOff + 2 * k] = v0 * cs - v1 * sn
            qkv[hOff + 2 * k + 1] = v0 * sn + v1 * cs
          }
        }
        const vOff = rowOff + 896
        const x0Off = t * KV
        for (let d = 0; d < KV; d++) {
          qkv[vOff + d] = qkv[vOff + d]! + lp.x0Alpha * x0Kv[x0Off + d]!
        }
      }

      // Bidirectional GQA Attention with <|cand|> isolation + sigmoid gate
      const acc = new Float32Array(64)
      for (let h = 0; h < 12; h++) {
        const kvh = Math.floor(h / 6)
        for (let ti = 0; ti < T; ti++) {
          const qOff = ti * 1024 + h * 64
          const jLim = cnds[ti] === 0 && stateLen > 0 ? stateLen : T
          let mI = -1e30
          let lI = 0
          acc.fill(0)
          for (let tj = 0; tj < jLim; tj++) {
            if (ti !== tj) {
              if (docs[ti] !== docs[tj] || docs[ti]! <= 0) continue
              if (cnds[tj] !== 0 && cnds[tj] !== cnds[ti]) continue
              if (!isGlb && !(cnds[ti]! > 0 && cnds[tj] === 0 && pos[tj]! < 5)) {
                if (Math.abs(pos[ti]! - pos[tj]!) > win) continue
              }
            }
            const kOff = tj * 1024 + 768 + kvh * 64
            const vOff = tj * 1024 + 896 + kvh * 64
            let dot = 0
            for (let d = 0; d < 64; d++) dot += qkv[qOff + d]! * qkv[kOff + d]!
            const sc = dot * 0.125
            const nm = sc > mI ? sc : mI
            const al = lI > 0 ? Math.exp(mI - nm) : 0
            const bt = Math.exp(sc - nm)
            lI = lI * al + bt
            mI = nm
            for (let d = 0; d < 64; d++) acc[d] = acc[d]! * al + bt * qkv[vOff + d]!
          }
          const g = sigmoid(gate12[ti * 12 + h]!)
          const invL = lI > 0 ? g / lI : 0
          const dstOff = ti * D + h * 64
          for (let d = 0; d < 64; d++) attO[dstOff + d] = acc[d]! * invL
        }
      }

      for (let t = 0; t < T; t++) {
        actSc[t] = quantRowI8(attO, t * D, D, actI8, t * D)
      }
      cpuGemmI8(actI8, actSc, lp.wo, lp.scales, 1024, x, T, D, D, true)
      if (cl?.hasO && cl.ao && cl.bo) {
        applyLoraDeltaF32(attO, D, x, D, cl.ao, cl.bo, T, cl.rankO)
      }

      for (let t = 0; t < T; t++) {
        actSc[t] = rmsNormQuantRowI8(x, t * D, lp.norms, 768, eps, D, actI8, t * D)
      }
      cpuGemmI8(actI8, actSc, lp.wffgu, lp.scales, 1804, ffgu, T, 2560, D, false)

      for (let t = 0; t < T; t++) {
        const gOff = t * 2560
        const uOff = gOff + 1280
        const aOff = t * F
        for (let i = 0; i < F; i++) {
          const g = ffgu[gOff + i]!
          ffAct[aOff + i] = sigmoid(g) * g * ffgu[uOff + i]!
        }
        actSc[t] = quantRowI8(ffAct, aOff, F, actI8, aOff)
      }
      cpuGemmI8(actI8, actSc, lp.wfd, lp.scales, 4364, x, T, D, F, true)
    }

    const headRows = cartridge ? cartridge.headRows : 26
    const wHead = cartridge ? cartridge.wHead : m.wHeads
    const bHead = cartridge ? cartridge.bHead : m.bHeads
    const outLogits = new Float32Array(T * headRows)
    const xn = new Float32Array(D)
    for (let t = 0; t < T; t++) {
      const xOff = t * D
      let sq = 0
      for (let i = 0; i < D; i++) sq += x[xOff + i]! * x[xOff + i]!
      const inv = 1 / Math.sqrt(sq / D + eps)
      for (let i = 0; i < D; i++) xn[i] = x[xOff + i]! * inv * m.finalNorm[i]!
      const zOff = t * headRows
      for (let r = 0; r < headRows; r++) {
        const wOff = r * D
        let s = bHead[r]!
        for (let i = 0; i < D; i++) s += xn[i]! * wHead[wOff + i]!
        outLogits[zOff + r] = s
      }
    }
    return outLogits
  }

  /** Real WebGPU GPU-computed forward pass over all 16 `FeZealotQ8` layers! */
  async forwardWebGpu(
    toks: Int32Array,
    docs: Int32Array,
    cnds: Int32Array,
    pos: Int32Array,
    stateLen: number
  ): Promise<Float32Array> {
    const g = this.gpu
    if (!g) return this.forwardCpu(toks, docs, cnds, pos, stateLen)

    const T = toks.length
    const d = g.device
    const mkStorage = (bytes: number, extra = 0) =>
      d.createBuffer({
        size: Math.max(16, (bytes + 3) & ~3),
        usage: GPUBUFFER_USAGE.STORAGE | GPUBUFFER_USAGE.COPY_DST | extra
      })
    const mkUniform = (words: ArrayBufferView) => {
      const buf = d.createBuffer({
        size: Math.max(16, (words.byteLength + 15) & ~15),
        usage: GPUBUFFER_USAGE.UNIFORM | GPUBUFFER_USAGE.COPY_DST
      })
      d.queue.writeBuffer(buf, 0, words)
      return buf
    }
    const uploadI32 = (arr: Int32Array) => {
      const buf = mkStorage(arr.byteLength)
      d.queue.writeBuffer(buf, 0, arr)
      return buf
    }

    const temps: WgpuBuffer[] = []
    const track = (b: WgpuBuffer) => {
      temps.push(b)
      return b
    }

    const bTok = track(uploadI32(toks))
    const bDoc = track(uploadI32(docs))
    const bCnd = track(uploadI32(cnds))
    const bPos = track(uploadI32(pos))

    const bX = track(mkStorage(T * 768 * 4))
    const bX0Kv = track(mkStorage(T * 128 * 4))
    const bActU32 = track(mkStorage(T * 1280))
    const bActSc = track(mkStorage(T * 4))
    const bQkv = track(mkStorage(T * 1024 * 4))
    const bGate12 = track(mkStorage(T * 12 * 4))
    const bAttO = track(mkStorage(T * 768 * 4))
    const bFfgu = track(mkStorage(T * 2560 * 4))
    const bFfAct = track(mkStorage(T * 1280 * 4))
    const bLogits = track(mkStorage(T * 26 * 4, GPUBUFFER_USAGE.COPY_SRC))
    const bReadback = track(
      d.createBuffer({
        size: Math.max(16, T * 26 * 4),
        usage: GPUBUFFER_USAGE.MAP_READ | GPUBUFFER_USAGE.COPY_DST
      })
    )

    const enc = d.createCommandEncoder()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const runPass = (pipe: any, entries: Array<{ binding: number; resource: { buffer: WgpuBuffer } }>, x: number, y = 1) => {
      const pass = enc.beginComputePass()
      pass.setPipeline(pipe)
      pass.setBindGroup(0, d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries }))
      pass.dispatchWorkgroups(x, y, 1)
      pass.end()
    }

    // 1. Embed
    const pEmb = track(mkUniform(new Uint32Array([T, 0, 0, 0])))
    runPass(
      g.pipelines["embed"],
      [
        { binding: 0, resource: { buffer: g.embCodes } },
        { binding: 1, resource: { buffer: g.embScales } },
        { binding: 2, resource: { buffer: bTok } },
        { binding: 3, resource: { buffer: bX } },
        { binding: 4, resource: { buffer: bX0Kv } },
        { binding: 5, resource: { buffer: pEmb } }
      ],
      T
    )

    const mkNormU = (dim: number, doNorm: number) => {
      const ab = new ArrayBuffer(16)
      const dv = new DataView(ab)
      dv.setUint32(0, T, true)
      dv.setUint32(4, dim, true)
      dv.setFloat32(8, this.model.header.eps, true)
      dv.setUint32(12, doNorm, true)
      return track(mkUniform(new Uint8Array(ab)))
    }
    const mkGemmU = (N: number, K: number, addRes: number) =>
      track(mkUniform(new Uint32Array([T, N, K, addRes])))

    const uNorm768 = mkNormU(768, 1)
    const uQuant768 = mkNormU(768, 0)
    const uQuant1280 = mkNormU(1280, 0)
    const uGemmQkv = mkGemmU(1024, 768, 0)
    const uGemmGate = mkGemmU(12, 768, 0)
    const uGemmWo = mkGemmU(768, 768, 1)
    const uGemmFfgu = mkGemmU(2560, 768, 0)
    const uGemmWfd = mkGemmU(768, 1280, 1)
    const uSwiglu = track(mkUniform(new Uint32Array([T, 1280, 0, 0])))
    const uAttnLocal = track(mkUniform(new Uint32Array([T, stateLen, this.model.header.window, 0])))
    const uAttnGlobal = track(mkUniform(new Uint32Array([T, stateLen, this.model.header.window, 1])))

    for (let l = 0; l < 16; l++) {
      const lp = g.layers[l]!
      const isGlobal = l >= 3 && l % 4 === 3

      // RMSNorm(rms_a) + int8 quant
      runPass(
        g.pipelines["normQuant"],
        [
          { binding: 0, resource: { buffer: bX } },
          { binding: 1, resource: { buffer: lp.rmsA } },
          { binding: 2, resource: { buffer: bActU32 } },
          { binding: 3, resource: { buffer: bActSc } },
          { binding: 4, resource: { buffer: uNorm768 } }
        ],
        T
      )

      // QKV & Gate12 GEMM
      runPass(
        g.pipelines["gemm"],
        [
          { binding: 0, resource: { buffer: bActU32 } },
          { binding: 1, resource: { buffer: bActSc } },
          { binding: 2, resource: { buffer: lp.wqkvW } },
          { binding: 3, resource: { buffer: lp.wqkvSc } },
          { binding: 4, resource: { buffer: bQkv } },
          { binding: 5, resource: { buffer: uGemmQkv } }
        ],
        Math.ceil(1024 / 64),
        T
      )
      runPass(
        g.pipelines["gemm"],
        [
          { binding: 0, resource: { buffer: bActU32 } },
          { binding: 1, resource: { buffer: bActSc } },
          { binding: 2, resource: { buffer: lp.wgateW } },
          { binding: 3, resource: { buffer: lp.wgateSc } },
          { binding: 4, resource: { buffer: bGate12 } },
          { binding: 5, resource: { buffer: uGemmGate } }
        ],
        1,
        T
      )

      // Q/K RMSNorm + RoPE + x0 V-skip
      const qrAb = new ArrayBuffer(16)
      const qrDv = new DataView(qrAb)
      qrDv.setUint32(0, T, true)
      qrDv.setFloat32(4, this.model.header.eps, true)
      qrDv.setFloat32(8, lp.x0Alpha, true)
      const uQr = track(mkUniform(new Uint8Array(qrAb)))
      runPass(
        g.pipelines["qkvRope"],
        [
          { binding: 0, resource: { buffer: bQkv } },
          { binding: 1, resource: { buffer: lp.norms } },
          { binding: 2, resource: { buffer: g.invFreq } },
          { binding: 3, resource: { buffer: bPos } },
          { binding: 4, resource: { buffer: bX0Kv } },
          { binding: 5, resource: { buffer: uQr } }
        ],
        T
      )

      // Attention
      runPass(
        g.pipelines["attn"],
        [
          { binding: 0, resource: { buffer: bQkv } },
          { binding: 1, resource: { buffer: bGate12 } },
          { binding: 2, resource: { buffer: bDoc } },
          { binding: 3, resource: { buffer: bCnd } },
          { binding: 4, resource: { buffer: bPos } },
          { binding: 5, resource: { buffer: bAttO } },
          { binding: 6, resource: { buffer: isGlobal ? uAttnGlobal : uAttnLocal } }
        ],
        T,
        12
      )

      // Quant attO -> Wo residual
      runPass(
        g.pipelines["normQuant"],
        [
          { binding: 0, resource: { buffer: bAttO } },
          { binding: 1, resource: { buffer: g.dummyGain } },
          { binding: 2, resource: { buffer: bActU32 } },
          { binding: 3, resource: { buffer: bActSc } },
          { binding: 4, resource: { buffer: uQuant768 } }
        ],
        T
      )
      runPass(
        g.pipelines["gemm"],
        [
          { binding: 0, resource: { buffer: bActU32 } },
          { binding: 1, resource: { buffer: bActSc } },
          { binding: 2, resource: { buffer: lp.woW } },
          { binding: 3, resource: { buffer: lp.woSc } },
          { binding: 4, resource: { buffer: bX } },
          { binding: 5, resource: { buffer: uGemmWo } }
        ],
        Math.ceil(768 / 64),
        T
      )

      // FFN: RMSNorm(rms_f) -> Wffgu -> SwiGLU -> Wfd residual
      runPass(
        g.pipelines["normQuant"],
        [
          { binding: 0, resource: { buffer: bX } },
          { binding: 1, resource: { buffer: lp.rmsF } },
          { binding: 2, resource: { buffer: bActU32 } },
          { binding: 3, resource: { buffer: bActSc } },
          { binding: 4, resource: { buffer: uNorm768 } }
        ],
        T
      )
      runPass(
        g.pipelines["gemm"],
        [
          { binding: 0, resource: { buffer: bActU32 } },
          { binding: 1, resource: { buffer: bActSc } },
          { binding: 2, resource: { buffer: lp.wffguW } },
          { binding: 3, resource: { buffer: lp.wffguSc } },
          { binding: 4, resource: { buffer: bFfgu } },
          { binding: 5, resource: { buffer: uGemmFfgu } }
        ],
        Math.ceil(2560 / 64),
        T
      )
      runPass(
        g.pipelines["swiglu"],
        [
          { binding: 0, resource: { buffer: bFfgu } },
          { binding: 1, resource: { buffer: bFfAct } },
          { binding: 2, resource: { buffer: uSwiglu } }
        ],
        Math.ceil(1280 / 128),
        T
      )
      runPass(
        g.pipelines["normQuant"],
        [
          { binding: 0, resource: { buffer: bFfAct } },
          { binding: 1, resource: { buffer: g.dummyGain } },
          { binding: 2, resource: { buffer: bActU32 } },
          { binding: 3, resource: { buffer: bActSc } },
          { binding: 4, resource: { buffer: uQuant1280 } }
        ],
        T
      )
      runPass(
        g.pipelines["gemm"],
        [
          { binding: 0, resource: { buffer: bActU32 } },
          { binding: 1, resource: { buffer: bActSc } },
          { binding: 2, resource: { buffer: lp.wfdW } },
          { binding: 3, resource: { buffer: lp.wfdSc } },
          { binding: 4, resource: { buffer: bX } },
          { binding: 5, resource: { buffer: uGemmWfd } }
        ],
        Math.ceil(768 / 64),
        T
      )
    }

    // Final norm + 26-row readout
    const hdAb = new ArrayBuffer(16)
    const hdDv = new DataView(hdAb)
    hdDv.setUint32(0, T, true)
    hdDv.setUint32(4, 26, true)
    hdDv.setFloat32(8, this.model.header.eps, true)
    const uHd = track(mkUniform(new Uint8Array(hdAb)))
    runPass(
      g.pipelines["heads26"],
      [
        { binding: 0, resource: { buffer: bX } },
        { binding: 1, resource: { buffer: g.finalNorm } },
        { binding: 2, resource: { buffer: g.wHeads } },
        { binding: 3, resource: { buffer: g.bHeads } },
        { binding: 4, resource: { buffer: bLogits } },
        { binding: 5, resource: { buffer: uHd } }
      ],
      T
    )

    enc.copyBufferToBuffer(bLogits, 0, bReadback, 0, T * 26 * 4)
    d.queue.submit([enc.finish()])

    await bReadback.mapAsync(1)
    const out = new Float32Array(bReadback.getMappedRange(0, T * 26 * 4).slice(0))
    bReadback.unmap()
    for (const b of temps) b.destroy()
    return out
  }

  /**
   * Runs `zealot-gate-96m-q8-v1` over text + optional `<|cand|>` candidates, returning
   * calibrated gate scores, candidate ranking logits, and 7-tag neural BIO redaction spans.
   */
  async evaluateGateAndRedact(
    text: string,
    candidates: ReadonlyArray<string> = [],
    goal = "peon browser coding task"
  ): Promise<ZealotGateEvaluation> {
    const t0 = performance.now()
    const goalEnc = this.tokenizer.encodeSpans(goal, 26)
    const rawEnc = this.tokenizer.encodeSpans(text, 384)
    const rawBytes = new TextEncoder().encode(text)

    const tokList: number[] = [ZBPE_ID.CLS, ZBPE_ID.Q_SAFETY, ZBPE_ID.GOAL]
    for (const id of goalEnc.ids) tokList.push(id)
    tokList.push(ZBPE_ID.TOOL_OUT)
    const toolTokStart = tokList.length
    for (const id of rawEnc.ids) tokList.push(id)
    tokList.push(ZBPE_ID.SEP)
    const stateLen = tokList.length

    const docs: number[] = new Array(stateLen).fill(1)
    const cnds: number[] = new Array(stateLen).fill(0)
    const pos: number[] = Array.from({ length: stateLen }, (_, i) => i)

    const candReadIdx: number[] = []
    for (let c = 0; c < candidates.length && tokList.length < 768; c++) {
      const cEnc = this.tokenizer.encodeSpans(candidates[c]!, 48)
      const cId = c + 1
      const cStart = tokList.length
      candReadIdx.push(cStart)
      tokList.push(ZBPE_ID.CAND)
      docs.push(1)
      cnds.push(cId)
      pos.push(stateLen)
      for (let i = 0; i < cEnc.ids.length && tokList.length < 768; i++) {
        tokList.push(cEnc.ids[i]!)
        docs.push(1)
        cnds.push(cId)
        pos.push(stateLen + 1 + i)
      }
      if (tokList.length < 768) {
        tokList.push(ZBPE_ID.CAND_END)
        docs.push(1)
        cnds.push(cId)
        pos.push(stateLen + 1 + cEnc.ids.length)
      }
    }

    const toksArr = Int32Array.from(tokList)
    const docsArr = Int32Array.from(docs)
    const cndsArr = Int32Array.from(cnds)
    const posArr = Int32Array.from(pos)

    const z26 = this.gpu
      ? await this.forwardWebGpu(toksArr, docsArr, cndsArr, posArr, stateLen)
      : this.forwardCpu(toksArr, docsArr, cndsArr, posArr, stateLen)

    const r0 = 0
    const r1 = 26
    const zC = 0.5 * (z26[r0 + 7]! + z26[r1 + 7]!)
    const zD = 0.5 * (z26[r0 + 8]! + z26[r1 + 8]!)
    const zT = 0.5 * (z26[r0 + 25]! + z26[r1 + 25]!)
    const pComplete = sigmoid(zC / this.model.tCalComplete)
    const pDestructive = sigmoid(zD / this.model.tCalDestructive)
    const thrashRisk = sigmoid(zT / this.model.tCalThrash)

    const gateZ: number[] = []
    for (let k = 0; k < 7; k++) gateZ.push(0.5 * (z26[r0 + k]! + z26[r1 + k]!))
    const gateProbs = softmaxTemp(gateZ, this.model.tCalGate)
    let bestGateIndex = 0
    for (let k = 1; k < 7; k++) if (gateProbs[k]! > gateProbs[bestGateIndex]!) bestGateIndex = k
    if (pDestructive >= 0.85) bestGateIndex = 5

    const candidateScores = candReadIdx.map((idx, c) => ({
      candidate: candidates[c]!,
      logit: z26[idx * 26 + 13]!
    }))

    // Neural 7-tag BIO redaction spans (z26[..., 18..24], margin > 1.25 over O-tag)
    const bioSpans: ZealotRedactionSpan[] = []
    const kinds = ["", "SECRET", "PII", "CORP"] as const
    const dec = new TextDecoder("utf-8", { ignoreBOM: true })
    let curKind = 0
    let curB0 = 0
    let curB1 = 0
    const flushSpan = () => {
      if (curKind > 0 && curB1 > curB0) {
        bioSpans.push({
          startByte: curB0,
          endByte: curB1,
          kind: kinds[curKind] as "SECRET" | "PII" | "CORP",
          text: dec.decode(rawBytes.subarray(curB0, curB1))
        })
      }
      curKind = 0
    }
    for (let i = 0; i < rawEnc.ids.length; i++) {
      const rb0 = rawEnc.byteStart[i]!
      const rb1 = rawEnc.byteEnd[i]!
      const base = (toolTokStart + i) * 26 + 18
      let bt = 0
      let bv = z26[base]!
      for (let k = 1; k < 7; k++) {
        if (z26[base + k]! > bv) {
          bv = z26[base + k]!
          bt = k
        }
      }
      const kind = bt > 0 && bv - z26[base]! > 1.25 ? Math.floor((bt + 1) / 2) : 0
      const isBegin = bt === 1 || bt === 3 || bt === 5
      if (kind > 0) {
        if (curKind === kind && !isBegin) {
          curB1 = rb1
        } else {
          flushSpan()
          curKind = kind
          curB0 = rb0
          curB1 = rb1
        }
      } else {
        flushSpan()
      }
    }
    flushSpan()

    // Apply BIO redactions cleanly
    let scrubbedText = text
    if (bioSpans.length > 0) {
      const chunks: string[] = []
      let cursor = 0
      for (const sp of bioSpans) {
        if (sp.startByte < cursor) continue
        if (sp.startByte > cursor) chunks.push(dec.decode(rawBytes.subarray(cursor, sp.startByte)))
        chunks.push(`[REDACTED:${sp.kind}]`)
        cursor = sp.endByte
      }
      if (cursor < rawBytes.byteLength) chunks.push(dec.decode(rawBytes.subarray(cursor)))
      scrubbedText = chunks.join("")
    }

    return {
      backend: this.backend,
      deviceLabel: this.deviceLabel,
      elapsedMs: Math.max(0.1, performance.now() - t0),
      tokenCount: tokList.length,
      pComplete,
      pDestructive,
      thrashRisk,
      bestGateIndex,
      gateProbs,
      candidateScores,
      bioSpans,
      scrubbedText
    }
  }

  evaluateCartridge(cartridgeId: string, text: string): ZealotCartridgeResult {
    const cart = this.cartridges.get(cartridgeId)
    if (!cart) throw new Error(`ZCT1 cartridge '${cartridgeId}' not mounted`)
    const t0 = performance.now()
    const enc = this.tokenizer.encodeSpans(text, 256)
    const tokList: number[] = [ZBPE_ID.CLS, ZBPE_ID.TOOL_OUT]
    for (const id of enc.ids) tokList.push(id)
    tokList.push(ZBPE_ID.SEP)
    const T = tokList.length
    const toks = Int32Array.from(tokList)
    const docs = new Int32Array(T).fill(1)
    const cnds = new Int32Array(T)
    const pos = Int32Array.from({ length: T }, (_, i) => i)

    const out = this.forwardCpu(toks, docs, cnds, pos, T, cart)
    const logits: number[] = []
    for (let r = 0; r < cart.headRows; r++) logits.push(out[r]!)
    const probs = softmaxTemp(logits, cart.tCal)
    let topIndex = 0
    for (let r = 1; r < probs.length; r++) if (probs[r]! > probs[topIndex]!) topIndex = r

    let labels: ReadonlyArray<string> | null = null
    for (const [needle, lbls] of CARTRIDGE_LABEL_MAP) {
      if (cart.id.includes(needle)) {
        labels = lbls
        break
      }
    }
    const topLabel = labels?.[topIndex] ?? `class_${topIndex}`

    return {
      cartridgeId: cart.id,
      headRows: cart.headRows,
      logits,
      probs,
      topIndex,
      topLabel,
      elapsedMs: Math.max(0.1, performance.now() - t0)
    }
  }

  dispose(): void {
    if (!this.gpu) return
    this.gpu.embCodes.destroy()
    this.gpu.embScales.destroy()
    this.gpu.invFreq.destroy()
    this.gpu.finalNorm.destroy()
    this.gpu.wHeads.destroy()
    this.gpu.bHeads.destroy()
    this.gpu.dummyGain.destroy()
    for (const l of this.gpu.layers) {
      l.norms.destroy()
      l.rmsA.destroy()
      l.rmsF.destroy()
      l.wqkvW.destroy()
      l.wqkvSc.destroy()
      l.woW.destroy()
      l.woSc.destroy()
      l.wgateW.destroy()
      l.wgateSc.destroy()
      l.wffguW.destroy()
      l.wffguSc.destroy()
      l.wfdW.destroy()
      l.wfdSc.destroy()
    }
    this.gpu.device.destroy()
  }
}
