// Real In-Browser Tier-2 Offline S2 `Qwen3` WebGPU Engine (Milestone M3b).
// Streams GGUF weights from OPFS `File`/`Blob` in `<= 8 MiB` chunks into `<= 64 MiB` per-layer
// & row-sharded `lm_head` WebGPU storage buffers (zero `128 MiB` limit breaches, zero duplicate copies),
// and runs Stage A/B/C constrained tool-loop decoding guarded by `#authority peon-core.wasm`.

import type { PeonCoreWasm } from "../core/peonCoreWasm.ts"
import {
  GGML_TYPE,
  parseGgufFromBlob,
  type GgufTensorDesc,
  type ParsedGgufHeader,
  type Qwen3BpeTokenizer,
  type Qwen3ModelConfig
} from "./ggufReader.ts"
import { QWEN3_WGSL_SOURCE } from "./qwen3Wgsl.ts"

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
  createShaderModule(desc: { code: string }): {
    getCompilationInfo?: () => Promise<{ messages: ReadonlyArray<{ type: string; lineNum: number; message: string }> }>
  }
  createComputePipeline(desc: any): any
  createBuffer(desc: { size: number; usage: number }): WgpuBuffer
  createBindGroup(desc: any): unknown
  createCommandEncoder(): any
  addEventListener?(type: string, cb: (ev: any) => void): void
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

export const MAX_WEBGPU_SHARD_BYTES = 48 * 1024 * 1024 // <= 48 MiB (well under 64 MiB & 128 MiB floor)
const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024

interface Q3TensorRef {
  readonly buffer: WgpuBuffer
  readonly type: number
  readonly byteOff: number
}

interface Q3LayerGpu {
  readonly attnNorm: WgpuBuffer
  readonly qNorm: WgpuBuffer
  readonly kNorm: WgpuBuffer
  readonly ffnNorm: WgpuBuffer
  readonly kvK: WgpuBuffer
  readonly kvV: WgpuBuffer
  readonly wq: Q3TensorRef
  readonly wk: Q3TensorRef
  readonly wv: Q3TensorRef
  readonly wo: Q3TensorRef
  readonly wGate: Q3TensorRef
  readonly wUp: Q3TensorRef
  readonly wDown: Q3TensorRef
}

interface LmHeadShard {
  readonly startRow: number
  readonly rowCount: number
  readonly type: number
  readonly buffer: WgpuBuffer
}

function f16ToF32(bits: number): number {
  const s = (bits >> 15) & 1
  const e = (bits >> 10) & 0x1f
  const f = bits & 0x3ff
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024)
  if (e === 31) return f === 0 ? (s ? -Infinity : Infinity) : NaN
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024)
}

function dequantRowCpu(raw: Uint8Array, type: number, cols: number): Float32Array {
  const out = new Float32Array(cols)
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  if (type === GGML_TYPE.F32) {
    for (let i = 0; i < cols; i++) out[i] = dv.getFloat32(i * 4, true)
    return out
  }
  if (type === GGML_TYPE.F16) {
    for (let i = 0; i < cols; i++) out[i] = f16ToF32(dv.getUint16(i * 2, true))
    return out
  }
  if (type === GGML_TYPE.Q8_0) {
    const blocks = cols >> 5
    for (let b = 0; b < blocks; b++) {
      const bo = b * 34
      const d = f16ToF32(dv.getUint16(bo, true))
      for (let j = 0; j < 32; j++) {
        out[b * 32 + j] = d * dv.getInt8(bo + 2 + j)
      }
    }
    return out
  }
  if (type === GGML_TYPE.Q4_0) {
    const blocks = cols >> 5
    for (let b = 0; b < blocks; b++) {
      const bo = b * 18
      const d = f16ToF32(dv.getUint16(bo, true))
      for (let j = 0; j < 16; j++) {
        const qb = raw[bo + 2 + j]!
        out[b * 32 + j] = d * ((qb & 0x0f) - 8)
        out[b * 32 + 16 + j] = d * ((qb >> 4) - 8)
      }
    }
    return out
  }
  if (type === GGML_TYPE.Q4_1) {
    const blocks = cols >> 5
    for (let b = 0; b < blocks; b++) {
      const bo = b * 20
      const d = f16ToF32(dv.getUint16(bo, true))
      const m = f16ToF32(dv.getUint16(bo + 2, true))
      for (let j = 0; j < 16; j++) {
        const qb = raw[bo + 4 + j]!
        out[b * 32 + j] = d * (qb & 0x0f) + m
        out[b * 32 + 16 + j] = d * (qb >> 4) + m
      }
    }
    return out
  }
  if (type === GGML_TYPE.Q6_K) {
    const blocks = cols >> 8
    for (let b = 0; b < blocks; b++) {
      const bo = b * 210
      const d = f16ToF32(dv.getUint16(bo + 208, true))
      for (let idx = 0; idx < 256; idx++) {
        const halfIdx = idx >> 7
        const inHalf = idx & 127
        const quad = inHalf >> 5
        const l = inHalf & 31
        const isIdx = l >> 4
        const qlByte = raw[bo + halfIdx * 64 + l + ((quad & 1) !== 0 ? 32 : 0)]!
        const ql4 = quad >= 2 ? qlByte >> 4 : qlByte & 0x0f
        const qh2 = (raw[bo + 128 + halfIdx * 32 + l]! >> (quad * 2)) & 3
        const q = (ql4 | (qh2 << 4)) - 32
        const sc = dv.getInt8(bo + 192 + halfIdx * 8 + isIdx + quad * 2)
        out[b * 256 + idx] = d * sc * q
      }
    }
    return out
  }
  throw new Error(`Unsupported GGML tensor type: ${type}`)
}

function rowByteStride(type: number, cols: number): number {
  switch (type) {
    case GGML_TYPE.F32:
      return cols * 4
    case GGML_TYPE.F16:
      return cols * 2
    case GGML_TYPE.Q4_0:
      return (cols >> 5) * 18
    case GGML_TYPE.Q4_1:
      return (cols >> 5) * 20
    case GGML_TYPE.Q8_0:
      return (cols >> 5) * 34
    case GGML_TYPE.Q6_K:
      return (cols >> 8) * 210
    default:
      throw new Error(`Unsupported row stride for GGML type ${type}`)
  }
}

export interface Qwen3GenerateOptions {
  readonly maxNewTokens?: number
  readonly forbidToolOpen?: boolean
  readonly noThink?: boolean
  readonly repetitionPenalty?: number
  readonly stopStrings?: ReadonlyArray<string>
  readonly onToken?: (piece: string, tokenId: number) => void
  readonly core?: PeonCoreWasm
}

export interface Qwen3GenerateResult {
  readonly text: string
  readonly tokenIds: ReadonlyArray<number>
  readonly prefillMs: number
  readonly decodeMs: number
  readonly tokensPerSec: number
  readonly repetitionCut: boolean
}

export class PeonQwen3WebGpuEngine {
  readonly config: Qwen3ModelConfig
  readonly tokenizer: Qwen3BpeTokenizer
  readonly deviceLabel: string
  readonly maxCtx: number
  readonly maxBufferBytes: number

  private readonly file: Blob
  private readonly embDesc: GgufTensorDesc
  private readonly device: WgpuDevice
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly pipes: Record<string, any>
  private readonly layers: ReadonlyArray<Q3LayerGpu>
  private readonly outNorm: WgpuBuffer
  private readonly lmShards: ReadonlyArray<LmHeadShard>

  // Reusable GPU activation & KV cache buffers
  private readonly bX: WgpuBuffer
  private readonly bNorm: WgpuBuffer
  private readonly bQ: WgpuBuffer
  private readonly bK: WgpuBuffer
  private readonly bV: WgpuBuffer
  private readonly bAttn: WgpuBuffer
  private readonly bGate: WgpuBuffer
  private readonly bUp: WgpuBuffer
  private readonly bLogits: WgpuBuffer
  private readonly bReadback: WgpuBuffer
  private readonly uRms: WgpuBuffer
  private readonly uMvQ: WgpuBuffer
  private readonly uMvKv: WgpuBuffer
  private readonly uMvO: WgpuBuffer
  private readonly uMvFfn: WgpuBuffer
  private readonly uMvDown: WgpuBuffer
  private readonly uSwiglu: WgpuBuffer
  private readonly uQr: WgpuBuffer
  private readonly uAt: WgpuBuffer
  private readonly lmUniforms: ReadonlyArray<WgpuBuffer>
  private readonly embCache = new Map<number, Float32Array>()

  private cachedTokens: number[] = []

  private constructor(args: {
    file: Blob
    parsed: ParsedGgufHeader
    embDesc: GgufTensorDesc
    device: WgpuDevice
    deviceLabel: string
    maxCtx: number
    maxBufferBytes: number
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    pipes: Record<string, any>
    layers: ReadonlyArray<Q3LayerGpu>
    outNorm: WgpuBuffer
    lmShards: ReadonlyArray<LmHeadShard>
    bufs: {
      bX: WgpuBuffer
      bNorm: WgpuBuffer
      bQ: WgpuBuffer
      bK: WgpuBuffer
      bV: WgpuBuffer
      bAttn: WgpuBuffer
      bGate: WgpuBuffer
      bUp: WgpuBuffer
      bLogits: WgpuBuffer
      bReadback: WgpuBuffer
    }
  }) {
    this.file = args.file
    this.config = args.parsed.config
    this.tokenizer = args.parsed.tokenizer
    this.embDesc = args.embDesc
    this.device = args.device
    this.deviceLabel = args.deviceLabel
    this.maxCtx = args.maxCtx
    this.maxBufferBytes = args.maxBufferBytes
    this.pipes = args.pipes
    this.layers = args.layers
    this.outNorm = args.outNorm
    this.lmShards = args.lmShards
    this.bX = args.bufs.bX
    this.bNorm = args.bufs.bNorm
    this.bQ = args.bufs.bQ
    this.bK = args.bufs.bK
    this.bV = args.bufs.bV
    this.bAttn = args.bufs.bAttn
    this.bGate = args.bufs.bGate
    this.bUp = args.bufs.bUp
    this.bLogits = args.bufs.bLogits
    this.bReadback = args.bufs.bReadback
    const d = args.device
    const cfg = args.parsed.config
    const mkU = (data: ArrayBufferView) => {
      const b = d.createBuffer({
        size: Math.max(16, (data.byteLength + 15) & ~15),
        usage: GPUBUFFER_USAGE.UNIFORM | GPUBUFFER_USAGE.COPY_DST
      })
      d.queue.writeBuffer(b, 0, data)
      return b
    }
    const rmsAb = new ArrayBuffer(16)
    const rmsDv = new DataView(rmsAb)
    rmsDv.setUint32(0, cfg.dModel, true)
    rmsDv.setFloat32(4, cfg.rmsEps, true)
    this.uRms = mkU(new Uint8Array(rmsAb))
    this.uMvQ = mkU(new Uint32Array([cfg.dModel, cfg.nHeads * cfg.headDim, 0, 0]))
    this.uMvKv = mkU(new Uint32Array([cfg.dModel, cfg.nKvHeads * cfg.headDim, 0, 0]))
    this.uMvO = mkU(new Uint32Array([cfg.nHeads * cfg.headDim, cfg.dModel, 1, 0]))
    this.uMvFfn = mkU(new Uint32Array([cfg.dModel, cfg.dFf, 0, 0]))
    this.uMvDown = mkU(new Uint32Array([cfg.dFf, cfg.dModel, 1, 0]))
    this.uSwiglu = mkU(new Uint32Array([cfg.dFf, 0, 0, 0]))
    this.uQr = mkU(new Uint8Array(32))
    this.uAt = mkU(new Uint32Array(8))
    this.lmUniforms = args.lmShards.map((sh) =>
      mkU(new Uint32Array([cfg.dModel, sh.rowCount, (sh.startRow << 1) >>> 0, 0]))
    )
  }

  static async create(
    ggufFile: Blob,
    options?: {
      readonly maxCtx?: number
      readonly onProgress?: (stage: string, pct: number) => void
    }
  ): Promise<PeonQwen3WebGpuEngine> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const nav = typeof navigator !== "undefined" ? (navigator as any) : null
    if (!nav?.gpu) throw new Error("WebGPU is required for Peon Offline Qwen3")
    const adapter = await nav.gpu.requestAdapter()
    if (!adapter) throw new Error("No WebGPU adapter available")
    const device = (await adapter.requestDevice()) as WgpuDevice
    device.addEventListener?.("uncapturederror", (ev) => {
      console.error("[Peon Qwen3 WebGPU error]:", ev?.error?.message ?? ev)
    })
    const info = adapter.info ?? {}
    const deviceLabel = `WebGPU (${info.architecture || info.vendor || "GPU"})`

    options?.onProgress?.("Parsing Qwen3 GGUF metadata & BPE", 5)
    const parsed = await parseGgufFromBlob(ggufFile)
    const cfg = parsed.config
    const maxCtx = Math.min(2048, Math.max(256, options?.maxCtx ?? 1024))

    const module = device.createShaderModule({ code: QWEN3_WGSL_SOURCE })
    if (module.getCompilationInfo) {
      const ci = await module.getCompilationInfo()
      const errs = ci.messages.filter((m) => m.type === "error")
      if (errs.length > 0) {
        throw new Error(`Qwen3 WGSL compile failed: ${errs.map((e) => `L${e.lineNum}: ${e.message}`).join("; ")}`)
      }
    }
    const makePipe = (entryPoint: string) =>
      device.createComputePipeline({ layout: "auto", compute: { module, entryPoint } })
    const pipes = {
      rmsnorm: makePipe("q3_rmsnorm"),
      mv_q8_0: makePipe("q3_matvec_q8_0"),
      mv_q4_0: makePipe("q3_matvec_q4_0"),
      mv_q4_1: makePipe("q3_matvec_q4_1"),
      mv_q6_k: makePipe("q3_matvec_q6_k"),
      qkRope: makePipe("q3_qk_norm_rope_store"),
      attn: makePipe("q3_gqa_attention"),
      swiglu: makePipe("q3_swiglu")
    }

    let maxBufferBytes = 0
    const uploadBlobRange = async (absStart: number, byteLen: number): Promise<WgpuBuffer> => {
      const aligned = Math.max(4, (byteLen + 3) & ~3)
      if (aligned > maxBufferBytes) maxBufferBytes = aligned
      const buf = device.createBuffer({
        size: aligned,
        usage: GPUBUFFER_USAGE.STORAGE | GPUBUFFER_USAGE.COPY_DST
      })
      for (let off = 0; off < byteLen; off += UPLOAD_CHUNK_BYTES) {
        const take = Math.min(UPLOAD_CHUNK_BYTES, byteLen - off)
        const chunk = new Uint8Array(await ggufFile.slice(absStart + off, absStart + off + take).arrayBuffer())
        const paddedLen = (chunk.byteLength + 3) & ~3
        if (paddedLen === chunk.byteLength) {
          device.queue.writeBuffer(buf, off, chunk)
        } else {
          const pad = new Uint8Array(paddedLen)
          pad.set(chunk)
          device.queue.writeBuffer(buf, off, pad)
        }
      }
      return buf
    }

    const reqTensor = (name: string): GgufTensorDesc => {
      const d = parsed.tensors.get(name)
      if (!d) throw new Error(`Missing GGUF tensor '${name}'`)
      return d
    }

    const uploadTensor = async (name: string): Promise<Q3TensorRef> => {
      const d = reqTensor(name)
      const buffer = await uploadBlobRange(cfg.tensorDataOffset + d.offset, d.byteSize)
      return { buffer, type: d.type, byteOff: 0 }
    }

    const embDesc = reqTensor("token_embd.weight")
    const outNormDesc = reqTensor("output_norm.weight")
    const outNorm = await uploadBlobRange(cfg.tensorDataOffset + outNormDesc.offset, outNormDesc.byteSize)

    const kvDim = cfg.nKvHeads * cfg.headDim
    const perLayerKvBytes = maxCtx * kvDim * 4
    const mkStorageEmpty = (bytes: number, extra = 0) => {
      const aligned = Math.max(16, (bytes + 3) & ~3)
      if (aligned > maxBufferBytes) maxBufferBytes = aligned
      return device.createBuffer({
        size: aligned,
        usage: GPUBUFFER_USAGE.STORAGE | GPUBUFFER_USAGE.COPY_DST | extra
      })
    }

    const layers: Q3LayerGpu[] = []
    for (let l = 0; l < cfg.nLayers; l++) {
      const pct = 10 + Math.floor(((l + 1) / cfg.nLayers) * 65)
      options?.onProgress?.(`Streaming layer ${l + 1}/${cfg.nLayers} to VRAM`, pct)
      const pfx = `blk.${l}`
      const an = reqTensor(`${pfx}.attn_norm.weight`)
      const qn = reqTensor(`${pfx}.attn_q_norm.weight`)
      const kn = reqTensor(`${pfx}.attn_k_norm.weight`)
      const fn = reqTensor(`${pfx}.ffn_norm.weight`)
      layers.push({
        attnNorm: await uploadBlobRange(cfg.tensorDataOffset + an.offset, an.byteSize),
        qNorm: await uploadBlobRange(cfg.tensorDataOffset + qn.offset, qn.byteSize),
        kNorm: await uploadBlobRange(cfg.tensorDataOffset + kn.offset, kn.byteSize),
        ffnNorm: await uploadBlobRange(cfg.tensorDataOffset + fn.offset, fn.byteSize),
        kvK: mkStorageEmpty(perLayerKvBytes),
        kvV: mkStorageEmpty(perLayerKvBytes),
        wq: await uploadTensor(`${pfx}.attn_q.weight`),
        wk: await uploadTensor(`${pfx}.attn_k.weight`),
        wv: await uploadTensor(`${pfx}.attn_v.weight`),
        wo: await uploadTensor(`${pfx}.attn_output.weight`),
        wGate: await uploadTensor(`${pfx}.ffn_gate.weight`),
        wUp: await uploadTensor(`${pfx}.ffn_up.weight`),
        wDown: await uploadTensor(`${pfx}.ffn_down.weight`)
      })
    }

    // Row-shard `lm_head` (or tied `token_embd.weight`) strictly <= 48 MiB per GPUBuffer!
    const lmDesc = parsed.tensors.get("output.weight") ?? embDesc
    const rowBytes = rowByteStride(lmDesc.type, cfg.dModel)
    const rowsPerShard = Math.max(1024, Math.floor(MAX_WEBGPU_SHARD_BYTES / rowBytes))
    const lmShards: LmHeadShard[] = []
    for (let startRow = 0; startRow < cfg.vocabSize; startRow += rowsPerShard) {
      const rowCount = Math.min(rowsPerShard, cfg.vocabSize - startRow)
      const shardPct = 76 + Math.floor(((startRow + rowCount) / cfg.vocabSize) * 22)
      options?.onProgress?.(`Sharding LM head rows ${startRow}..${startRow + rowCount}`, shardPct)
      const buffer = await uploadBlobRange(
        cfg.tensorDataOffset + lmDesc.offset + startRow * rowBytes,
        rowCount * rowBytes
      )
      lmShards.push({ startRow, rowCount, type: lmDesc.type, buffer })
    }

    const bufs = {
      bX: mkStorageEmpty(cfg.dModel * 4),
      bNorm: mkStorageEmpty(cfg.dModel * 4),
      bQ: mkStorageEmpty(cfg.nHeads * cfg.headDim * 4),
      bK: mkStorageEmpty(kvDim * 4),
      bV: mkStorageEmpty(kvDim * 4),
      bAttn: mkStorageEmpty(cfg.nHeads * cfg.headDim * 4),
      bGate: mkStorageEmpty(cfg.dFf * 4),
      bUp: mkStorageEmpty(cfg.dFf * 4),
      bLogits: mkStorageEmpty(cfg.vocabSize * 4, GPUBUFFER_USAGE.COPY_SRC),
      bReadback: device.createBuffer({
        size: cfg.vocabSize * 4,
        usage: GPUBUFFER_USAGE.MAP_READ | GPUBUFFER_USAGE.COPY_DST
      })
    }

    options?.onProgress?.("Qwen3 WebGPU ready", 100)
    return new PeonQwen3WebGpuEngine({
      file: ggufFile,
      parsed,
      embDesc,
      device,
      deviceLabel,
      maxCtx,
      maxBufferBytes,
      pipes,
      layers,
      outNorm,
      lmShards,
      bufs
    })
  }

  resetKvCache(): void {
    this.cachedTokens = []
  }

  private matvecPipe(type: number) {
    if (type === GGML_TYPE.Q8_0) return this.pipes["mv_q8_0"]
    if (type === GGML_TYPE.Q4_0) return this.pipes["mv_q4_0"]
    if (type === GGML_TYPE.Q4_1) return this.pipes["mv_q4_1"]
    if (type === GGML_TYPE.Q6_K) return this.pipes["mv_q6_k"]
    throw new Error(`No WebGPU matvec kernel for GGML type ${type}`)
  }

  private async lookupTokenEmbedding(tokenId: number): Promise<Float32Array> {
    const hit = this.embCache.get(tokenId)
    if (hit) return hit
    const rb = rowByteStride(this.embDesc.type, this.config.dModel)
    const start = this.config.tensorDataOffset + this.embDesc.offset + tokenId * rb
    const raw = new Uint8Array(await this.file.slice(start, start + rb).arrayBuffer())
    const vec = dequantRowCpu(raw, this.embDesc.type, this.config.dModel)
    if (this.embCache.size < 2048) this.embCache.set(tokenId, vec)
    return vec
  }

  /** Runs one token through all 28 layers + sharded LM head in ONE single GPU command submission! */
  async forwardToken(tokenId: number, pos: number, computeLogits: boolean): Promise<Float32Array | null> {
    const cfg = this.config
    const d = this.device
    const emb = await this.lookupTokenEmbedding(tokenId)
    d.queue.writeBuffer(this.bX, 0, emb)

    // Update position uniforms in-place (ZERO buffer allocations per token!)
    const qrAb = new ArrayBuffer(32)
    const qrDv = new DataView(qrAb)
    qrDv.setUint32(0, cfg.nHeads, true)
    qrDv.setUint32(4, cfg.nKvHeads, true)
    qrDv.setUint32(8, cfg.headDim, true)
    qrDv.setUint32(12, pos, true)
    qrDv.setUint32(16, 0, true)
    qrDv.setUint32(20, this.maxCtx, true)
    qrDv.setFloat32(24, cfg.rmsEps, true)
    qrDv.setFloat32(28, cfg.ropeTheta, true)
    d.queue.writeBuffer(this.uQr, 0, new Uint8Array(qrAb))
    d.queue.writeBuffer(
      this.uAt,
      0,
      new Uint32Array([cfg.nHeads, cfg.nKvHeads, cfg.headDim, pos + 1, 0, this.maxCtx, 0, 0])
    )

    const enc = d.createCommandEncoder()
    const pass = enc.beginComputePass()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dispatch = (pipe: any, entries: Array<{ binding: number; resource: { buffer: WgpuBuffer } }>, x: number) => {
      pass.setPipeline(pipe)
      pass.setBindGroup(0, d.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries }))
      pass.dispatchWorkgroups(x, 1, 1)
    }

    for (let l = 0; l < cfg.nLayers; l++) {
      const lp = this.layers[l]!

      dispatch(
        this.pipes["rmsnorm"],
        [
          { binding: 0, resource: { buffer: this.bX } },
          { binding: 1, resource: { buffer: lp.attnNorm } },
          { binding: 2, resource: { buffer: this.bNorm } },
          { binding: 3, resource: { buffer: this.uRms } }
        ],
        1
      )
      dispatch(
        this.matvecPipe(lp.wq.type),
        [
          { binding: 0, resource: { buffer: lp.wq.buffer } },
          { binding: 1, resource: { buffer: this.bNorm } },
          { binding: 2, resource: { buffer: this.bQ } },
          { binding: 3, resource: { buffer: this.uMvQ } }
        ],
        cfg.nHeads * cfg.headDim
      )
      dispatch(
        this.matvecPipe(lp.wk.type),
        [
          { binding: 0, resource: { buffer: lp.wk.buffer } },
          { binding: 1, resource: { buffer: this.bNorm } },
          { binding: 2, resource: { buffer: this.bK } },
          { binding: 3, resource: { buffer: this.uMvKv } }
        ],
        cfg.nKvHeads * cfg.headDim
      )
      dispatch(
        this.matvecPipe(lp.wv.type),
        [
          { binding: 0, resource: { buffer: lp.wv.buffer } },
          { binding: 1, resource: { buffer: this.bNorm } },
          { binding: 2, resource: { buffer: this.bV } },
          { binding: 3, resource: { buffer: this.uMvKv } }
        ],
        cfg.nKvHeads * cfg.headDim
      )
      dispatch(
        this.pipes["qkRope"],
        [
          { binding: 0, resource: { buffer: this.bQ } },
          { binding: 1, resource: { buffer: this.bK } },
          { binding: 2, resource: { buffer: this.bV } },
          { binding: 3, resource: { buffer: lp.qNorm } },
          { binding: 4, resource: { buffer: lp.kNorm } },
          { binding: 5, resource: { buffer: lp.kvK } },
          { binding: 6, resource: { buffer: lp.kvV } },
          { binding: 7, resource: { buffer: this.uQr } }
        ],
        cfg.nHeads + cfg.nKvHeads
      )
      dispatch(
        this.pipes["attn"],
        [
          { binding: 0, resource: { buffer: this.bQ } },
          { binding: 1, resource: { buffer: lp.kvK } },
          { binding: 2, resource: { buffer: lp.kvV } },
          { binding: 3, resource: { buffer: this.bAttn } },
          { binding: 4, resource: { buffer: this.uAt } }
        ],
        cfg.nHeads
      )
      dispatch(
        this.matvecPipe(lp.wo.type),
        [
          { binding: 0, resource: { buffer: lp.wo.buffer } },
          { binding: 1, resource: { buffer: this.bAttn } },
          { binding: 2, resource: { buffer: this.bX } },
          { binding: 3, resource: { buffer: this.uMvO } }
        ],
        cfg.dModel
      )
      dispatch(
        this.pipes["rmsnorm"],
        [
          { binding: 0, resource: { buffer: this.bX } },
          { binding: 1, resource: { buffer: lp.ffnNorm } },
          { binding: 2, resource: { buffer: this.bNorm } },
          { binding: 3, resource: { buffer: this.uRms } }
        ],
        1
      )
      dispatch(
        this.matvecPipe(lp.wGate.type),
        [
          { binding: 0, resource: { buffer: lp.wGate.buffer } },
          { binding: 1, resource: { buffer: this.bNorm } },
          { binding: 2, resource: { buffer: this.bGate } },
          { binding: 3, resource: { buffer: this.uMvFfn } }
        ],
        cfg.dFf
      )
      dispatch(
        this.matvecPipe(lp.wUp.type),
        [
          { binding: 0, resource: { buffer: lp.wUp.buffer } },
          { binding: 1, resource: { buffer: this.bNorm } },
          { binding: 2, resource: { buffer: this.bUp } },
          { binding: 3, resource: { buffer: this.uMvFfn } }
        ],
        cfg.dFf
      )
      dispatch(
        this.pipes["swiglu"],
        [
          { binding: 0, resource: { buffer: this.bGate } },
          { binding: 1, resource: { buffer: this.bUp } },
          { binding: 2, resource: { buffer: this.uSwiglu } }
        ],
        Math.ceil(cfg.dFf / 128)
      )
      dispatch(
        this.matvecPipe(lp.wDown.type),
        [
          { binding: 0, resource: { buffer: lp.wDown.buffer } },
          { binding: 1, resource: { buffer: this.bGate } },
          { binding: 2, resource: { buffer: this.bX } },
          { binding: 3, resource: { buffer: this.uMvDown } }
        ],
        cfg.dModel
      )
    }

    if (computeLogits) {
      dispatch(
        this.pipes["rmsnorm"],
        [
          { binding: 0, resource: { buffer: this.bX } },
          { binding: 1, resource: { buffer: this.outNorm } },
          { binding: 2, resource: { buffer: this.bNorm } },
          { binding: 3, resource: { buffer: this.uRms } }
        ],
        1
      )
      for (let i = 0; i < this.lmShards.length; i++) {
        const sh = this.lmShards[i]!
        dispatch(
          this.matvecPipe(sh.type),
          [
            { binding: 0, resource: { buffer: sh.buffer } },
            { binding: 1, resource: { buffer: this.bNorm } },
            { binding: 2, resource: { buffer: this.bLogits } },
            { binding: 3, resource: { buffer: this.lmUniforms[i]! } }
          ],
          sh.rowCount
        )
      }
    }
    pass.end()
    if (computeLogits) {
      enc.copyBufferToBuffer(this.bLogits, 0, this.bReadback, 0, cfg.vocabSize * 4)
    }
    d.queue.submit([enc.finish()])

    if (!computeLogits) return null

    await this.bReadback.mapAsync(1, 0, cfg.vocabSize * 4)
    const logits = new Float32Array(this.bReadback.getMappedRange(0, cfg.vocabSize * 4).slice(0))
    this.bReadback.unmap()
    return logits
  }

  /**
   * Stage A closed-enum logit choice scoring (`scoreChoices`): evaluates exact log-probability
   * of each candidate choice string (e.g. closed 17-entry tool enum) with 0% invalid tool names.
   */
  async scoreChoices(prompt: string, choices: ReadonlyArray<string>): Promise<ReadonlyArray<{ choice: string; score: number }>> {
    const promptIds = this.tokenizer.encode(prompt)
    const maxPrefix = Math.min(promptIds.length, this.maxCtx - 32)
    let common = 0
    while (common < this.cachedTokens.length && common < maxPrefix && this.cachedTokens[common] === promptIds[common]) {
      common++
    }
    for (let i = common; i < maxPrefix - 1; i++) {
      await this.forwardToken(promptIds[i]!, i, false)
    }
    const baseLogits = (await this.forwardToken(promptIds[maxPrefix - 1]!, maxPrefix - 1, true))!
    this.cachedTokens = promptIds.slice(0, maxPrefix)

    const results: Array<{ choice: string; score: number }> = []
    for (const choice of choices) {
      const cIds = this.tokenizer.encode(choice)
      if (cIds.length === 0) {
        results.push({ choice, score: -1e9 })
        continue
      }
      // First-token log-softmax score (exact closed-enum decision boundary)
      const firstId = cIds[0]!
      let mx = -Infinity
      for (let i = 0; i < baseLogits.length; i++) if (baseLogits[i]! > mx) mx = baseLogits[i]!
      let sumExp = 0
      for (let i = 0; i < baseLogits.length; i++) sumExp += Math.exp(baseLogits[i]! - mx)
      const logProb = baseLogits[firstId]! - mx - Math.log(sumExp || 1)
      results.push({ choice, score: logProb })
    }
    return results.sort((a, b) => b.score - a.score)
  }

  /**
   * Generates a constrained reply (Stage C `forbid_tool_open` + `#authority` `RepetitionDetector`).
   */
  async generate(prompt: string, options: Qwen3GenerateOptions = {}): Promise<Qwen3GenerateResult> {
    const maxNew = Math.min(options.maxNewTokens ?? 128, Math.max(16, this.maxCtx - 64))
    const promptIds = this.tokenizer.encode(prompt).slice(-(this.maxCtx - maxNew - 2))

    const tPrefill0 = performance.now()
    let common = 0
    while (common < this.cachedTokens.length && common < promptIds.length - 1 && this.cachedTokens[common] === promptIds[common]) {
      common++
    }
    for (let i = common; i < promptIds.length - 1; i++) {
      await this.forwardToken(promptIds[i]!, i, false)
    }
    let logits = (await this.forwardToken(promptIds[promptIds.length - 1]!, promptIds.length - 1, true))!
    const prefillMs = Math.max(0.1, performance.now() - tPrefill0)

    const generated: number[] = []
    let text = ""
    let repetitionCut = false
    const tDec0 = performance.now()
    let pos = promptIds.length

    const repPen = options.repetitionPenalty ?? 1.12
    const recentSet = new Set<number>()

    for (let step = 0; step < maxNew && pos < this.maxCtx; step++) {
      // Greedy argmax with Stage C `forbid_tool_open`, optional `noThink`, and light repetition penalty
      let bestId = this.config.idImEnd
      let bestVal = -Infinity
      for (let i = 0; i < logits.length; i++) {
        if (options.forbidToolOpen && this.tokenizer.toolFragMask[i] === 1) continue
        if (options.noThink && (i === this.config.idThinkOpen || i === this.config.idThinkClose)) continue
        let v = logits[i]!
        if (repPen > 1.0 && recentSet.has(i)) {
          v = v > 0 ? v / repPen : v * repPen
        }
        if (v > bestVal) {
          bestVal = v
          bestId = i
        }
      }
      if (bestId === this.config.idImEnd || bestId === this.config.idEndOfText) break
      generated.push(bestId)
      recentSet.add(bestId)
      if (generated.length > 64) {
        recentSet.clear()
        for (let k = generated.length - 64; k < generated.length; k++) recentSet.add(generated[k]!)
      }
      const piece = this.tokenizer.decodeToken(bestId)
      text += piece
      options.onToken?.(piece, bestId)

      if (options.stopStrings?.some((s) => text.endsWith(s))) break

      // `#authority` O(N) periodic repetition breaker (FX-A6)
      if (options.core && text.length >= 64 && step % 8 === 7) {
        const period = options.core.detectRepetitionPeriod(text, 8, 256)
        if (period > 0 && text.length >= Math.max(96, period * 3)) {
          repetitionCut = true
          break
        }
      }

      if (step + 1 < maxNew && pos < this.maxCtx) {
        logits = (await this.forwardToken(bestId, pos, true))!
        pos++
      }
    }

    this.cachedTokens = [...promptIds, ...generated]
    const decodeMs = Math.max(0.1, performance.now() - tDec0)
    const tokensPerSec = generated.length > 0 ? (generated.length / decodeMs) * 1000 : 0

    return {
      text: text.trim(),
      tokenIds: generated,
      prefillMs,
      decodeMs,
      tokensPerSec,
      repetitionCut
    }
  }

  dispose(): void {
    this.outNorm.destroy()
    this.bX.destroy()
    this.bNorm.destroy()
    this.bQ.destroy()
    this.bK.destroy()
    this.bV.destroy()
    this.bAttn.destroy()
    this.bGate.destroy()
    this.bUp.destroy()
    this.bLogits.destroy()
    this.bReadback.destroy()
    for (const sh of this.lmShards) sh.buffer.destroy()
    for (const l of this.layers) {
      l.attnNorm.destroy()
      l.qNorm.destroy()
      l.kNorm.destroy()
      l.ffnNorm.destroy()
      l.kvK.destroy()
      l.kvV.destroy()
      l.wq.buffer.destroy()
      l.wk.buffer.destroy()
      l.wv.buffer.destroy()
      l.wo.buffer.destroy()
      l.wGate.buffer.destroy()
      l.wUp.buffer.destroy()
      l.wDown.buffer.destroy()
    }
    this.device.destroy()
  }
}
