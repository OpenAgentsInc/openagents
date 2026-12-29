// Streaming GGUF v3 parser + Qwen3 GPT-2 byte-level BPE tokenizer (`FX-D14`-safe).
// Reads only the metadata/tensor-directory prefix from an OPFS `File`/`Blob` (`<= 16 MiB`),
// then streams individual tensor slices in `<= 8 MiB` chunks directly into WebGPU buffers.

export const GGML_TYPE = {
  F32: 0,
  F16: 1,
  Q4_0: 2,
  Q4_1: 3,
  Q8_0: 8,
  Q6_K: 14
} as const

export interface GgufTensorDesc {
  readonly name: string
  readonly dims: ReadonlyArray<number>
  readonly type: number
  readonly offset: number // relative to tensorDataOffset
  readonly byteSize: number
}

export interface Qwen3ModelConfig {
  readonly modelName: string
  readonly nLayers: number
  readonly dModel: number
  readonly dFf: number
  readonly nHeads: number
  readonly nKvHeads: number
  readonly headDim: number
  readonly vocabSize: number
  readonly rmsEps: number
  readonly ropeTheta: number
  readonly alignment: number
  readonly tensorDataOffset: number
  readonly idImStart: number
  readonly idImEnd: number
  readonly idEndOfText: number
  readonly idThinkOpen: number
  readonly idThinkClose: number
  readonly idToolOpen: number
  readonly idToolClose: number
}

export function ggmlTensorByteSize(type: number, dims: ReadonlyArray<number>): number {
  let ne = 1
  for (const d of dims) ne *= d
  switch (type) {
    case GGML_TYPE.F32:
      return ne * 4
    case GGML_TYPE.F16:
      return ne * 2
    case GGML_TYPE.Q4_0:
      return Math.ceil(ne / 32) * 18
    case GGML_TYPE.Q4_1:
      return Math.ceil(ne / 32) * 20
    case GGML_TYPE.Q8_0:
      return Math.ceil(ne / 32) * 34
    case GGML_TYPE.Q6_K:
      return Math.ceil(ne / 256) * 210
    default:
      return ne * 2
  }
}

// ---- GPT-2 Byte-Level BPE Tables (exact match to `pmc_qwen3.c`) ----
const BYTE_TO_CHAR: string[] = new Array(256)
const CHAR_TO_BYTE = new Map<number, number>()
;(() => {
  const direct = new Uint8Array(256)
  for (let b = 33; b <= 126; b++) direct[b] = 1
  for (let b = 161; b <= 172; b++) direct[b] = 1
  for (let b = 174; b <= 255; b++) direct[b] = 1
  let nextCp = 256
  for (let b = 0; b < 256; b++) {
    const cp = direct[b] ? b : nextCp++
    BYTE_TO_CHAR[b] = String.fromCodePoint(cp)
    CHAR_TO_BYTE.set(cp, b)
  }
})()

const utf8Enc = new TextEncoder()
const utf8Dec = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true })

export class Qwen3BpeTokenizer {
  readonly vocab: ReadonlyArray<string>
  readonly tokenToId: Map<string, number>
  readonly mergeRank: Map<string, number>
  readonly decodedBytes: ReadonlyArray<Uint8Array>
  readonly specialIds: ReadonlySet<number>
  readonly toolFragMask: Uint8Array

  constructor(
    vocab: ReadonlyArray<string>,
    merges: ReadonlyArray<string>,
    specialIds: ReadonlyArray<number>,
    idToolOpen: number,
    idToolClose: number
  ) {
    this.vocab = vocab
    this.tokenToId = new Map()
    for (let i = 0; i < vocab.length; i++) {
      this.tokenToId.set(vocab[i]!, i)
    }
    this.mergeRank = new Map()
    for (let i = 0; i < merges.length; i++) {
      this.mergeRank.set(merges[i]!, i)
    }
    this.specialIds = new Set(specialIds)
    this.toolFragMask = new Uint8Array(vocab.length)
    const decoded: Uint8Array[] = new Array(vocab.length)
    for (let i = 0; i < vocab.length; i++) {
      const s = vocab[i]!
      if (this.specialIds.has(i)) {
        const b = utf8Enc.encode(s)
        decoded[i] = b
      } else {
        const out: number[] = []
        for (const ch of s) {
          const cp = ch.codePointAt(0)!
          const mapped = CHAR_TO_BYTE.get(cp)
          if (mapped !== undefined) out.push(mapped)
          else if (cp < 0x80) out.push(cp)
        }
        decoded[i] = Uint8Array.from(out)
      }
      const txt = utf8Dec.decode(decoded[i]!)
      if (i === idToolOpen || i === idToolClose || txt.includes("<tool_call")) {
        this.toolFragMask[i] = 1
      }
    }
    this.decodedBytes = decoded
  }

  encode(text: string): number[] {
    const out: number[] = []
    // Split around exact special tokens (`<|im_start|>`, `<|im_end|>`, `<think>`, `</think>`, `<tool_call>`, `</tool_call>`)
    const specials = [
      "<|im_start|>",
      "<|im_end|>",
      "<|endoftext|>",
      "<think>",
      "</think>",
      "<tool_call>",
      "</tool_call>"
    ]
    let pos = 0
    while (pos < text.length) {
      let nextSpPos = text.length
      let nextSp = ""
      for (const sp of specials) {
        const idx = text.indexOf(sp, pos)
        if (idx >= 0 && idx < nextSpPos) {
          nextSpPos = idx
          nextSp = sp
        }
      }
      if (nextSpPos > pos) {
        this.encodePlain(text.slice(pos, nextSpPos), out)
      }
      if (nextSp) {
        const spId = this.tokenToId.get(nextSp)
        if (spId !== undefined) out.push(spId)
        else this.encodePlain(nextSp, out)
        pos = nextSpPos + nextSp.length
      } else {
        break
      }
    }
    return out
  }

  private encodePlain(text: string, out: number[]): void {
    // Qwen2/Qwen3 pre-tokenizer regex split into manageable pieces
    const pieces =
      text.match(
        /(?:'s|'t|'re|'ve|'m|'ll|'d)|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+/gu
      ) ?? [text]

    for (const piece of pieces) {
      const raw = utf8Enc.encode(piece)
      if (raw.byteLength === 0) continue
      const syms: string[] = []
      for (let i = 0; i < raw.byteLength; i++) syms.push(BYTE_TO_CHAR[raw[i]!]!)
      while (syms.length >= 2) {
        let bestRank = Infinity
        let bestIdx = -1
        for (let i = 0; i < syms.length - 1; i++) {
          const rk = this.mergeRank.get(`${syms[i]!} ${syms[i + 1]!}`)
          if (rk !== undefined && rk < bestRank) {
            bestRank = rk
            bestIdx = i
          }
        }
        if (bestIdx < 0) break
        syms.splice(bestIdx, 2, `${syms[bestIdx]!}${syms[bestIdx + 1]!}`)
      }
      for (const s of syms) {
        const id = this.tokenToId.get(s)
        if (id !== undefined) out.push(id)
      }
    }
  }

  decode(ids: ReadonlyArray<number>): string {
    let total = 0
    const chunks: Uint8Array[] = []
    for (const id of ids) {
      const b = this.decodedBytes[id]
      if (b) {
        chunks.push(b)
        total += b.byteLength
      }
    }
    const merged = new Uint8Array(total)
    let off = 0
    for (const ch of chunks) {
      merged.set(ch, off)
      off += ch.byteLength
    }
    return utf8Dec.decode(merged)
  }

  decodeToken(id: number): string {
    const b = this.decodedBytes[id]
    return b ? utf8Dec.decode(b) : ""
  }
}

export interface ParsedGgufHeader {
  readonly config: Qwen3ModelConfig
  readonly tensors: ReadonlyMap<string, GgufTensorDesc>
  readonly tokenizer: Qwen3BpeTokenizer
}

function scalarSize(vtype: number): number {
  switch (vtype) {
    case 0:
    case 1:
    case 7:
      return 1
    case 2:
    case 3:
      return 2
    case 4:
    case 5:
    case 6:
      return 4
    case 10:
    case 11:
    case 12:
      return 8
    default:
      return 0
  }
}

export async function parseGgufFromBlob(file: Blob): Promise<ParsedGgufHeader> {
  // GGUF v3 metadata + 151k vocab + merges + tensor directory is ~8–14 MiB
  const headerSliceSize = Math.min(file.size, 24 * 1024 * 1024)
  const buf = new Uint8Array(await file.slice(0, headerSliceSize).arrayBuffer())
  return parseGgufHeaderBytes(buf)
}

export function parseGgufHeaderBytes(buf: Uint8Array): ParsedGgufHeader {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let off = 0
  const readU32 = () => {
    const v = dv.getUint32(off, true)
    off += 4
    return v
  }
  const readU64 = () => {
    const v = Number(dv.getBigUint64(off, true))
    off += 8
    return v
  }
  const readF32 = () => {
    const v = dv.getFloat32(off, true)
    off += 4
    return v
  }
  const readStr = () => {
    const len = readU64()
    const s = utf8Dec.decode(buf.subarray(off, off + len))
    off += len
    return s
  }
  const skipVal = (vt: number) => {
    if (vt === 8) {
      readStr()
      return
    }
    if (vt === 9) {
      const at = readU32()
      const an = readU64()
      if (at === 8) {
        for (let i = 0; i < an; i++) readStr()
      } else {
        off += scalarSize(at) * an
      }
      return
    }
    off += scalarSize(vt)
  }

  const magic = readU32()
  const version = readU32()
  if (magic !== 0x46554747 || version < 2) {
    throw new Error(`Invalid GGUF header (magic=0x${magic.toString(16)}, v=${version})`)
  }
  const nTensors = readU64()
  const nKv = readU64()

  let modelName = "Qwen3-0.6B"
  let alignment = 32
  let nLayers = 0
  let dModel = 0
  let dFf = 0
  let nHeads = 0
  let nKvHeads = 0
  let headDim = 0
  let rmsEps = 1e-6
  let ropeTheta = 1_000_000
  let idImEnd = 151645
  let vocab: string[] = []
  let merges: string[] = []

  for (let i = 0; i < nKv; i++) {
    const key = readStr()
    const vt = readU32()
    if (key === "general.name" && vt === 8) {
      modelName = readStr()
    } else if (key === "general.alignment" && vt === 4) {
      alignment = readU32() || 32
    } else if (key.endsWith(".block_count") && vt === 4) {
      nLayers = readU32()
    } else if (key.endsWith(".embedding_length") && vt === 4) {
      dModel = readU32()
    } else if (key.endsWith(".feed_forward_length") && vt === 4) {
      dFf = readU32()
    } else if (key.endsWith(".attention.head_count") && vt === 4) {
      nHeads = readU32()
    } else if (key.endsWith(".attention.head_count_kv") && vt === 4) {
      nKvHeads = readU32()
    } else if (key.endsWith(".attention.key_length") && vt === 4) {
      headDim = readU32()
    } else if (key.endsWith(".rope.freq_base") && vt === 6) {
      ropeTheta = readF32()
    } else if (key.endsWith(".attention.layer_norm_rms_epsilon") && vt === 6) {
      rmsEps = readF32()
    } else if (key === "tokenizer.ggml.eos_token_id" && vt === 4) {
      idImEnd = readU32()
    } else if (key === "tokenizer.ggml.tokens" && vt === 9) {
      const at = readU32()
      const an = readU64()
      if (at !== 8) throw new Error("Expected string array for tokenizer.ggml.tokens")
      vocab = new Array(an)
      for (let j = 0; j < an; j++) vocab[j] = readStr()
    } else if (key === "tokenizer.ggml.merges" && vt === 9) {
      const at = readU32()
      const an = readU64()
      if (at !== 8) throw new Error("Expected string array for tokenizer.ggml.merges")
      merges = new Array(an)
      for (let j = 0; j < an; j++) merges[j] = readStr()
    } else {
      skipVal(vt)
    }
  }

  if (nLayers <= 0 || dModel <= 0 || vocab.length === 0) {
    throw new Error(`Incomplete GGUF model metadata (layers=${nLayers}, dModel=${dModel}, vocab=${vocab.length})`)
  }
  if (headDim <= 0) headDim = Math.floor(dModel / nHeads)

  const tensors = new Map<string, GgufTensorDesc>()
  for (let i = 0; i < nTensors; i++) {
    const name = readStr()
    const nd = readU32()
    const dims: number[] = []
    for (let d = 0; d < nd; d++) dims.push(readU64())
    const type = readU32()
    const offset = readU64()
    tensors.set(name, {
      name,
      dims,
      type,
      offset,
      byteSize: ggmlTensorByteSize(type, dims)
    })
  }

  const tensorDataOffset = Math.ceil(off / alignment) * alignment

  const findTok = (s: string, fallback: number) => {
    const idx = vocab.indexOf(s)
    return idx >= 0 ? idx : fallback
  }
  const idImStart = findTok("<|im_start|>", 151644)
  idImEnd = findTok("<|im_end|>", idImEnd)
  const idEndOfText = findTok("<|endoftext|>", 151643)
  const idThinkOpen = findTok("<think>", 151667)
  const idThinkClose = findTok("</think>", 151668)
  const idToolOpen = findTok("<tool_call>", 151657)
  const idToolClose = findTok("</tool_call>", 151658)

  const tokenizer = new Qwen3BpeTokenizer(
    vocab,
    merges,
    [idImStart, idImEnd, idEndOfText, idThinkOpen, idThinkClose, idToolOpen, idToolClose],
    idToolOpen,
    idToolClose
  )

  return {
    config: {
      modelName,
      nLayers,
      dModel,
      dFf,
      nHeads,
      nKvHeads,
      headDim,
      vocabSize: vocab.length,
      rmsEps,
      ropeTheta,
      alignment,
      tensorDataOffset,
      idImStart,
      idImEnd,
      idEndOfText,
      idThinkOpen,
      idThinkClose,
      idToolOpen,
      idToolClose
    },
    tensors,
    tokenizer
  }
}
