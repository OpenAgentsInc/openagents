// Exact byte-level BPE tokenizer matching `vendor/psionic/psionic/lib/zealot-bpe.coax`
// (`zealot-bpe-32k.zbpe`, 32,768 vocab: 0..255 raw bytes, 256..32,735 merges, 32,736..32,767 special IDs).

export const ZBPE_VOCAB_SIZE = 32768
export const ZBPE_SPECIAL_BASE = 32736
export const ZBPE_MAX_TOKEN_BYTES = 64

export const ZBPE_ID = {
  CLS: 32736,
  SEP: 32737,
  PAD: 32738,
  MASK: 32739,
  GOAL: 32740,
  TURN: 32741,
  USER: 32742,
  MODEL: 32743,
  TOOL_CALL: 32744,
  TOOL_OUT: 32745,
  EXIT_CODE: 32746,
  DIFF: 32747,
  DIAG: 32748,
  FILE: 32749,
  CWD: 32750,
  BUDGET: 32751,
  Q_ROUTE: 32752,
  Q_SAFETY: 32753,
  Q_WATCHDOG: 32754,
  Q_REDACT: 32755,
  Q_RSI: 32756,
  CAND: 32757,
  CAND_END: 32758,
  SEG_STATE: 32759,
  SEG_STATE_END: 32760,
  SEG_USER_ORIG: 32761,
  SEG_CONTEXT: 32762,
  SEG_CANDIDATE: 32763,
  LINE: 32764,
  NO_MATCH: 32765,
  Q_SELECT: 32766,
  Q_SPAN: 32767
} as const

const utf8Enc = new TextEncoder()

function isAsciiAlpha(b: number): boolean {
  return (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || b === 95
}

function isAsciiDigit(b: number): boolean {
  return b >= 48 && b <= 57
}

function foldLower(b: number): number {
  return b >= 65 && b <= 90 ? b + 32 : b
}

function isPunct(b: number): boolean {
  return (
    (b >= 33 && b <= 47) ||
    (b >= 58 && b <= 64) ||
    (b >= 91 && b <= 94) ||
    b === 96 ||
    (b >= 123 && b <= 126)
  )
}

/** Exact port of `zbpe_next_piece` from `vendor/psionic/psionic/lib/zealot-bpe.coax`. */
export function zbpeNextPiece(bytes: Uint8Array, at: number): number {
  const n = bytes.byteLength
  if (at < 0 || at >= n) return n
  const b0 = bytes[at]!

  // 1. ANSI CSI escape sequence
  if (b0 === 27 && at + 1 < n && bytes[at + 1] === 91) {
    let p = at + 2
    const cap = Math.min(at + 16, n)
    while (p < cap && (isAsciiDigit(bytes[p]!) || bytes[p] === 59)) p++
    if (p < cap && bytes[p]! >= 64 && bytes[p]! <= 126) return p + 1
  }

  // 2. Contractions ('s, 't, 'm, 'd, 're, 've, 'll)
  if (b0 === 39 && at + 1 < n) {
    const c1 = foldLower(bytes[at + 1]!)
    if (c1 === 115 || c1 === 116 || c1 === 109 || c1 === 100) return at + 2
    if (at + 2 < n) {
      const c2 = foldLower(bytes[at + 2]!)
      if ((c1 === 114 && c2 === 101) || (c1 === 118 && c2 === 101) || (c1 === 108 && c2 === 108)) {
        return at + 3
      }
    }
  }

  // 3. Individual ASCII digits
  if (isAsciiDigit(b0)) return at + 1

  // 4. Optional single leading space + ASCII identifier run
  if (isAsciiAlpha(b0) || (b0 === 32 && at + 1 < n && isAsciiAlpha(bytes[at + 1]!))) {
    let p = at + 1
    const cap = Math.min(at + ZBPE_MAX_TOKEN_BYTES, n)
    while (p < cap && isAsciiAlpha(bytes[p]!)) p++
    return p
  }

  // 5. Punctuation run
  if (isPunct(b0)) {
    let p = at + 1
    const cap = Math.min(at + 16, n)
    while (p < cap && isPunct(bytes[p]!)) p++
    return p
  }

  // 6. CRLF or horizontal whitespace run
  if (b0 === 13) return at + 1 < n && bytes[at + 1] === 10 ? at + 2 : at + 1
  if (b0 === 32 || b0 === 9) {
    let p = at + 1
    const cap = Math.min(at + 32, n)
    while (p < cap && (bytes[p] === 32 || bytes[p] === 9)) p++
    return p
  }

  // 7. Multi-byte UTF-8 scalar or single raw byte
  if (b0 >= 194 && b0 <= 223 && at + 1 < n && (bytes[at + 1]! & 192) === 128) return at + 2
  if (
    b0 >= 224 &&
    b0 <= 239 &&
    at + 2 < n &&
    (bytes[at + 1]! & 192) === 128 &&
    (bytes[at + 2]! & 192) === 128
  ) {
    return at + 3
  }
  if (
    b0 >= 240 &&
    b0 <= 244 &&
    at + 3 < n &&
    (bytes[at + 1]! & 192) === 128 &&
    (bytes[at + 2]! & 192) === 128 &&
    (bytes[at + 3]! & 192) === 128
  ) {
    return at + 4
  }
  return at + 1
}

export interface ZealotEncodedSpans {
  readonly ids: Int32Array
  readonly byteStart: Int32Array
  readonly byteEnd: Int32Array
}

export class ZealotBpeTokenizer {
  readonly numRules: number
  private readonly htKey = new Uint32Array(131072)
  private readonly htRank = new Int32Array(131072)

  constructor(blob: Uint8Array) {
    if (
      blob.byteLength < 24 ||
      blob[0] !== 0x5a ||
      blob[1] !== 0x42 ||
      blob[2] !== 0x50 ||
      blob[3] !== 0x45
    ) {
      throw new Error("Invalid ZBPE header magic")
    }
    const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)
    const version = dv.getUint32(4, true)
    const vocabSize = dv.getUint32(8, true)
    const numRules = dv.getUint32(12, true)
    if (version !== 1 || vocabSize !== ZBPE_VOCAB_SIZE || numRules > 32480) {
      throw new Error(`Unsupported ZBPE header: v=${version} vocab=${vocabSize} rules=${numRules}`)
    }
    if (blob.byteLength < 24 + numRules * 4) {
      throw new Error("Truncated ZBPE rule payload")
    }
    this.numRules = numRules
    this.htRank.fill(-1)

    for (let r = 0; r < numRules; r++) {
      const off = 24 + r * 4
      const left = dv.getUint16(off, true)
      const right = dv.getUint16(off + 2, true)
      const key = (((left & 0xffff) << 16) | (right & 0xffff)) >>> 0
      let h = Math.imul(key, 2654435761) & 131071
      while (this.htRank[h]! >= 0 && this.htKey[h] !== key) {
        h = (h + 1) & 131071
      }
      if (this.htRank[h]! < 0) {
        this.htKey[h] = key
        this.htRank[h] = r
      }
    }
  }

  private lookupRank(left: number, right: number): number {
    const key = (((left & 0xffff) << 16) | (right & 0xffff)) >>> 0
    let h = Math.imul(key, 2654435761) & 131071
    while (true) {
      const rk = this.htRank[h]!
      if (rk < 0) return -1
      if (this.htKey[h] === key) return rk
      h = (h + 1) & 131071
    }
  }

  /** Injection-safe encoding (untrusted text can never emit special IDs >= 32,736). */
  encodeSpans(text: string, maxTokens = 2048): ZealotEncodedSpans {
    const raw = utf8Enc.encode(text)
    const ids: number[] = []
    const b0: number[] = []
    const b1: number[] = []
    const syms = new Uint16Array(64)
    const sb0 = new Int32Array(64)
    const sb1 = new Int32Array(64)

    let pos = 0
    while (pos < raw.byteLength && ids.length < maxTokens) {
      const nxt = zbpeNextPiece(raw, pos)
      let n = nxt - pos
      if (n <= 0 || n > 64) break
      for (let i = 0; i < n; i++) {
        syms[i] = raw[pos + i]!
        sb0[i] = pos + i
        sb1[i] = pos + i + 1
      }
      while (n >= 2) {
        let bestRk = this.numRules
        let bestP = -1
        for (let i = 0; i < n - 1; i++) {
          const rk = this.lookupRank(syms[i]!, syms[i + 1]!)
          if (rk >= 0 && rk < bestRk) {
            bestRk = rk
            bestP = i
          }
        }
        if (bestP < 0) break
        syms[bestP] = 256 + bestRk
        sb1[bestP] = sb1[bestP + 1]!
        for (let i = bestP + 1; i < n - 1; i++) {
          syms[i] = syms[i + 1]!
          sb0[i] = sb0[i + 1]!
          sb1[i] = sb1[i + 1]!
        }
        n--
      }
      for (let i = 0; i < n && ids.length < maxTokens; i++) {
        ids.push(syms[i]!)
        b0.push(sb0[i]!)
        b1.push(sb1[i]!)
      }
      pos = nxt
    }

    return {
      ids: Int32Array.from(ids),
      byteStart: Int32Array.from(b0),
      byteEnd: Int32Array.from(b1)
    }
  }
}
