/**
 * `#authority` Coax Smith-Waterman Fuzzy Picker Ranker (`#14966`).
 *
 * Provides zero-import WebAssembly fast-path acceleration (`coax_fuzzy_score`,
 * `coax_fuzzy_match_positions`, `coax_fuzzy_rank_flat`) compiled from
 * `runtime/local/kernels/fuzzy-kernel.coax` (`#authority`, 0 surviving mutants),
 * paired with a bit-exact deterministic TypeScript twin supporting `fzf` extended
 * multi-term syntax (`'exact`, `^prefix`, `suffix$`, `^whole$`, `!neg`, `!'neg-fuzzy`,
 * `!^prefix`, `!suffix$`, `!^whole$`) and `smart` / `sensitive` / `insensitive` case modes.
 *
 * Strictly browser + Node + Bun safe (zero `node:*` imports, zero `Buffer` dependency).
 */

export const FUZZY_NO_MATCH = -1_073_741_824
export const FUZZY_MAX_PATTERN = 64
export const FUZZY_MAX_TEXT = 512
export const FUZZY_MAX_TERMS = 16

const FUZZY_SCORE_MATCH = 16
const FUZZY_SCORE_GAP_START = -3
const FUZZY_SCORE_GAP_EXTEND = -1
const FUZZY_BONUS_PREFIX = 12
const FUZZY_BONUS_PATH_SEP = 10
const FUZZY_BONUS_BOUNDARY = 8
const FUZZY_BONUS_CAMEL = 7
const FUZZY_BONUS_CONSECUTIVE = 6
const FUZZY_BONUS_WHOLE = 8

export type CoaxFuzzyCaseMode = "smart" | "sensitive" | "insensitive"

export interface CoaxFuzzyRankOptions {
  readonly caseMode?: CoaxFuzzyCaseMode | undefined
  readonly limit?: number | undefined
  readonly includePositions?: boolean | undefined
}

export interface CoaxFuzzyRankHit<T = string> {
  readonly index: number
  readonly item: T
  readonly text: string
  readonly score: number
  readonly positions?: ReadonlyArray<number> | undefined
}

export interface CoaxFuzzyFlatRankResult {
  readonly indices: Int32Array
  readonly scores: Int32Array
}

export const FUZZY_KERNEL_WASM_SHA256 = "d095fa64cf05677e5858fafa82c55ddeceaef5e28ff11a8e1442d8de211859ec"
export const FUZZY_KERNEL_WASM_BYTE_LENGTH = 5335

// BEGIN_FUZZY_KERNEL_WASM_BASE64
export const FUZZY_KERNEL_WASM_BASE64 =
  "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"
// END_FUZZY_KERNEL_WASM_BASE64

export interface CoaxFuzzyWasmExports {
  readonly memory: WebAssembly.Memory
  readonly __heap_base: WebAssembly.Global
  readonly coax_fuzzy_score: (
    queryPtr: number,
    queryLen: number,
    textPtr: number,
    textLen: number,
    caseMode: number
  ) => number
  readonly coax_fuzzy_match_positions: (
    queryPtr: number,
    queryLen: number,
    textPtr: number,
    textLen: number,
    caseMode: number,
    outPositionsPtr: number,
    outPositionsCap: number
  ) => number
  readonly coax_fuzzy_rank_flat: (
    queryPtr: number,
    queryLen: number,
    blobPtr: number,
    blobLen: number,
    offsetsPtr: number,
    lengthsPtr: number,
    candidateCount: number,
    caseMode: number,
    limit: number,
    outIndicesPtr: number,
    outIndicesCap: number,
    outScoresPtr: number,
    outScoresCap: number
  ) => number
}

const WASM_PAGE_BYTES = 65_536
const FUZZY_RESET_MEMORY_THRESHOLD_BYTES = 8 * 1024 * 1024
const utf8Encoder = new TextEncoder()

let cachedWasmBytes: Uint8Array | null = null
let cachedModule: WebAssembly.Module | null = null
let cachedExports: CoaxFuzzyWasmExports | null = null
let wasmUnavailable = false

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i) & 0xff
  }
  return out
}

export function encodeCaseMode(mode?: CoaxFuzzyCaseMode): 0 | 1 | 2 {
  if (mode === "sensitive") return 1
  if (mode === "insensitive") return 2
  return 0
}

function asUtf8Bytes(input: string | Uint8Array): Uint8Array {
  return typeof input === "string" ? utf8Encoder.encode(input) : input
}

export function getFuzzyKernelWasmBytes(): Uint8Array {
  if (cachedWasmBytes !== null) {
    return cachedWasmBytes
  }
  cachedWasmBytes = decodeBase64(FUZZY_KERNEL_WASM_BASE64)
  return cachedWasmBytes
}

export function instantiateFuzzyWasmModule(wasmBytes: Uint8Array): CoaxFuzzyWasmExports {
  const mod = new WebAssembly.Module(wasmBytes as BufferSource)
  if (WebAssembly.Module.imports(mod).length !== 0) {
    throw new Error("fuzzy-kernel.wasm must be a standalone zero-import Coax module.")
  }
  const inst = new WebAssembly.Instance(mod)
  return inst.exports as unknown as CoaxFuzzyWasmExports
}

function getFuzzyWasmExports(): CoaxFuzzyWasmExports | null {
  if (wasmUnavailable) {
    return null
  }
  if (cachedExports !== null) {
    return cachedExports
  }
  try {
    if (cachedModule === null) {
      const bytes = getFuzzyKernelWasmBytes()
      const mod = new WebAssembly.Module(bytes as BufferSource)
      if (WebAssembly.Module.imports(mod).length !== 0) {
        throw new Error("fuzzy-kernel.wasm must be a standalone zero-import Coax module.")
      }
      cachedModule = mod
    }
    const inst = new WebAssembly.Instance(cachedModule)
    cachedExports = inst.exports as unknown as CoaxFuzzyWasmExports
    return cachedExports
  } catch {
    wasmUnavailable = true
    return null
  }
}

function ensureWasmBytes(memory: WebAssembly.Memory, neededBytes: number): void {
  const currentBytes = memory.buffer.byteLength
  if (neededBytes > currentBytes) {
    const extraPages = Math.ceil((neededBytes - currentBytes) / WASM_PAGE_BYTES)
    memory.grow(extraPages)
  }
}

function maybeResetCachedExports(exports: CoaxFuzzyWasmExports): void {
  if (exports.memory.buffer.byteLength > FUZZY_RESET_MEMORY_THRESHOLD_BYTES) {
    cachedExports = null
  }
}

export function scoreFuzzyWithCoaxWasm(
  query: string | Uint8Array,
  text: string | Uint8Array,
  caseMode: CoaxFuzzyCaseMode = "smart"
): number {
  const exports = getFuzzyWasmExports()
  if (exports === null) {
    throw new Error("Coax fuzzy WebAssembly module is unavailable in this environment.")
  }
  const qBytes = asUtf8Bytes(query)
  const tBytes = asUtf8Bytes(text)
  const heapBase = Number(exports.__heap_base.value)
  const qPtr = (heapBase + 7) & ~7
  const tPtr = qPtr + qBytes.byteLength
  ensureWasmBytes(exports.memory, tPtr + tBytes.byteLength)

  try {
    if (qBytes.byteLength > 0) {
      new Uint8Array(exports.memory.buffer, qPtr, qBytes.byteLength).set(qBytes)
    }
    if (tBytes.byteLength > 0) {
      new Uint8Array(exports.memory.buffer, tPtr, tBytes.byteLength).set(tBytes)
    }
    return exports.coax_fuzzy_score(
      qPtr,
      qBytes.byteLength,
      tPtr,
      tBytes.byteLength,
      encodeCaseMode(caseMode)
    )
  } finally {
    maybeResetCachedExports(exports)
  }
}

export function matchPositionsFuzzyWithCoaxWasm(
  query: string | Uint8Array,
  text: string | Uint8Array,
  caseMode: CoaxFuzzyCaseMode = "smart",
  maxPositions?: number | undefined
): ReadonlyArray<number> | null {
  const exports = getFuzzyWasmExports()
  if (exports === null) {
    throw new Error("Coax fuzzy WebAssembly module is unavailable in this environment.")
  }
  const qBytes = asUtf8Bytes(query)
  const tBytes = asUtf8Bytes(text)
  const posCap = Math.max(0, maxPositions ?? tBytes.byteLength)
  const heapBase = Number(exports.__heap_base.value)
  const outPtr = (heapBase + 7) & ~7
  const qPtr = outPtr + posCap * 4
  const tPtr = qPtr + qBytes.byteLength
  ensureWasmBytes(exports.memory, tPtr + tBytes.byteLength)

  try {
    if (qBytes.byteLength > 0) {
      new Uint8Array(exports.memory.buffer, qPtr, qBytes.byteLength).set(qBytes)
    }
    if (tBytes.byteLength > 0) {
      new Uint8Array(exports.memory.buffer, tPtr, tBytes.byteLength).set(tBytes)
    }
    const count = exports.coax_fuzzy_match_positions(
      qPtr,
      qBytes.byteLength,
      tPtr,
      tBytes.byteLength,
      encodeCaseMode(caseMode),
      outPtr,
      posCap
    )
    if (count < 0) {
      return null
    }
    const raw = new Int32Array(exports.memory.buffer, outPtr, count)
    return Array.from(raw)
  } finally {
    maybeResetCachedExports(exports)
  }
}

export function rankFuzzyFlatWithCoaxWasm(
  query: string | Uint8Array,
  candidatesBlob: Uint8Array,
  offsets: Int32Array,
  lengths: Int32Array,
  opts?: { readonly caseMode?: CoaxFuzzyCaseMode | undefined; readonly limit?: number | undefined }
): CoaxFuzzyFlatRankResult {
  const exports = getFuzzyWasmExports()
  if (exports === null) {
    throw new Error("Coax fuzzy WebAssembly module is unavailable in this environment.")
  }
  if (offsets.length !== lengths.length) {
    throw new Error("offsets and lengths must have identical length.")
  }
  const nCand = offsets.length
  const cap = Math.max(0, Math.min(nCand, Math.floor(opts?.limit ?? nCand)))
  if (nCand === 0 || cap === 0) {
    return { indices: new Int32Array(0), scores: new Int32Array(0) }
  }

  const qBytes = asUtf8Bytes(query)
  const heapBase = Number(exports.__heap_base.value)
  const offsPtr = (heapBase + 7) & ~7
  const lensPtr = offsPtr + nCand * 4
  const outIdxPtr = lensPtr + nCand * 4
  const outScPtr = outIdxPtr + cap * 4
  const qPtr = outScPtr + cap * 4
  const blobPtr = qPtr + qBytes.byteLength
  ensureWasmBytes(exports.memory, blobPtr + candidatesBlob.byteLength)

  try {
    new Int32Array(exports.memory.buffer, offsPtr, nCand).set(offsets)
    new Int32Array(exports.memory.buffer, lensPtr, nCand).set(lengths)
    if (qBytes.byteLength > 0) {
      new Uint8Array(exports.memory.buffer, qPtr, qBytes.byteLength).set(qBytes)
    }
    if (candidatesBlob.byteLength > 0) {
      new Uint8Array(exports.memory.buffer, blobPtr, candidatesBlob.byteLength).set(candidatesBlob)
    }

    const written = exports.coax_fuzzy_rank_flat(
      qPtr,
      qBytes.byteLength,
      blobPtr,
      candidatesBlob.byteLength,
      offsPtr,
      lensPtr,
      nCand,
      encodeCaseMode(opts?.caseMode),
      cap,
      outIdxPtr,
      cap,
      outScPtr,
      cap
    )
    if (written < 0) {
      throw new Error("Invalid candidate offset/length slice passed to coax_fuzzy_rank_flat.")
    }
    const indices = new Int32Array(exports.memory.buffer, outIdxPtr, written).slice()
    const scores = new Int32Array(exports.memory.buffer, outScPtr, written).slice()
    return { indices, scores }
  } finally {
    maybeResetCachedExports(exports)
  }
}

// ---- Exact 1:1 Reference TypeScript Twin of runtime/local/kernels/fuzzy-kernel.coax ----

type TermKind = "fuzzy" | "exact" | "prefix" | "suffix" | "whole"

interface ParsedTerm {
  readonly kind: TermKind
  readonly negated: boolean
  readonly off: number
  readonly len: number
}

const isUpper = (c: number): boolean => c >= 0x41 && c <= 0x5a
const isLower = (c: number): boolean => c >= 0x61 && c <= 0x7a
const foldByte = (c: number, fold: boolean): number => (fold && isUpper(c) ? c | 0x20 : c)
const leadPenalty = (start: number): number => (start < 8 ? start : 8)

function shouldFoldTerm(term: Uint8Array, caseModeCode: 0 | 1 | 2): boolean {
  if (caseModeCode === 1) return false
  if (caseModeCode === 2) return true
  for (let i = 0; i < term.byteLength; i += 1) {
    if (isUpper(term[i]!)) return false
  }
  return true
}

function charBonus(text: Uint8Array, idx: number): number {
  if (idx === 0) return FUZZY_BONUS_PREFIX
  const prev = text[idx - 1]!
  if (prev === 0x2f || prev === 0x5c) return FUZZY_BONUS_PATH_SEP
  if (
    prev === 0x5f ||
    prev === 0x2d ||
    prev === 0x2e ||
    prev === 0x20 ||
    prev === 0x09 ||
    prev === 0x3a
  ) {
    return FUZZY_BONUS_BOUNDARY
  }
  if (isLower(prev) && isUpper(text[idx]!)) {
    return FUZZY_BONUS_CAMEL
  }
  return 0
}

function sliceEqFolded(
  text: Uint8Array,
  textOff: number,
  pat: Uint8Array,
  fold: boolean
): boolean {
  for (let i = 0; i < pat.byteLength; i += 1) {
    if (foldByte(text[textOff + i]!, fold) !== foldByte(pat[i]!, fold)) return false
  }
  return true
}

function contiguousScore(text: Uint8Array, start: number, spanLen: number): number {
  let score = FUZZY_SCORE_MATCH + 2 * charBonus(text, start) - leadPenalty(start)
  for (let k = 1; k < spanLen; k += 1) {
    const b = charBonus(text, start + k)
    const step = b === 0 ? FUZZY_BONUS_CONSECUTIVE : b
    score += FUZZY_SCORE_MATCH + step
  }
  return score
}

function markRange(mask: Uint8Array, start: number, spanLen: number): void {
  for (let k = 0; k < spanLen; k += 1) {
    mask[start + k] = 1
  }
}

function dpFuzzyReference(
  pat: Uint8Array,
  text: Uint8Array,
  fold: boolean,
  mask: Uint8Array | null
): { readonly matched: boolean; readonly score: number } {
  const m = pat.byteLength
  const n = text.byteLength
  if (m > FUZZY_MAX_PATTERN || m > n) {
    return { matched: false, score: FUZZY_NO_MATCH }
  }

  let p = 0
  for (let j = 0; j < n; j += 1) {
    if (foldByte(text[j]!, fold) === foldByte(pat[p]!, fold)) {
      p += 1
      if (p === m) break
    }
  }
  if (p !== m) {
    return { matched: false, score: FUZZY_NO_MATCH }
  }

  let prevOk = new Uint8Array(n)
  let prevM = new Int32Array(n)
  const bt = mask !== null ? new Int16Array(m * n) : null

  const p0 = foldByte(pat[0]!, fold)
  for (let j = 0; j < n; j += 1) {
    if (foldByte(text[j]!, fold) === p0) {
      prevOk[j] = 1
      prevM[j] = FUZZY_SCORE_MATCH + 2 * charBonus(text, j) - leadPenalty(j)
    }
  }

  for (let i = 1; i < m; i += 1) {
    const currOk = new Uint8Array(n)
    const currM = new Int32Array(n)
    const pi = foldByte(pat[i]!, fold)
    let gapOk = false
    let gapSc = 0
    let gapCol = 0
    const rowBase = i * n

    for (let j = i; j < n; j += 1) {
      if (j > i) {
        const hasOpen = prevOk[j - 2] === 1
        const openSc = prevM[j - 2]! + FUZZY_SCORE_GAP_START
        const extSc = gapSc + FUZZY_SCORE_GAP_EXTEND
        if (hasOpen && (!gapOk || openSc >= extSc)) {
          gapOk = true
          gapSc = openSc
          gapCol = j - 2
        } else if (gapOk) {
          gapSc = extSc
        }
      }

      const hasConsec = prevOk[j - 1] === 1
      if (foldByte(text[j]!, fold) === pi && (hasConsec || gapOk)) {
        const b = charBonus(text, j)
        const cb = b === 0 ? FUZZY_BONUS_CONSECUTIVE : b
        const consecSc = prevM[j - 1]! + FUZZY_SCORE_MATCH + cb
        const fromGap = gapSc + FUZZY_SCORE_MATCH + b
        currOk[j] = 1
        if (hasConsec && (!gapOk || consecSc >= fromGap)) {
          currM[j] = consecSc
          if (bt !== null) bt[rowBase + j] = j - 1
        } else {
          currM[j] = fromGap
          if (bt !== null) bt[rowBase + j] = gapCol
        }
      }
    }

    prevOk = currOk
    prevM = currM
  }

  let bestOk = false
  let bestSc = 0
  let bestJ = 0
  for (let j = 0; j < n; j += 1) {
    if (prevOk[j] === 1 && (!bestOk || prevM[j]! > bestSc)) {
      bestOk = true
      bestSc = prevM[j]!
      bestJ = j
    }
  }

  if (mask !== null && bt !== null) {
    let col = bestJ
    mask[col] = 1
    for (let step = 1; step < m; step += 1) {
      const r = m - step
      col = bt[r * n + col]!
      mask[col] = 1
    }
  }

  return { matched: true, score: bestSc }
}

function evalTermReference(
  term: ParsedTerm,
  query: Uint8Array,
  text: Uint8Array,
  caseModeCode: 0 | 1 | 2,
  mask: Uint8Array | null
): { readonly matched: boolean; readonly score: number } {
  const pat = query.subarray(term.off, term.off + term.len)
  const fold = shouldFoldTerm(pat, caseModeCode)

  if (term.kind === "fuzzy") {
    return dpFuzzyReference(pat, text, fold, mask)
  }

  if (pat.byteLength > text.byteLength) {
    return { matched: false, score: FUZZY_NO_MATCH }
  }

  if (term.kind === "whole") {
    if (pat.byteLength !== text.byteLength || !sliceEqFolded(text, 0, pat, fold)) {
      return { matched: false, score: FUZZY_NO_MATCH }
    }
    if (mask !== null) markRange(mask, 0, pat.byteLength)
    return { matched: true, score: contiguousScore(text, 0, pat.byteLength) + FUZZY_BONUS_WHOLE }
  }

  if (term.kind === "prefix") {
    if (!sliceEqFolded(text, 0, pat, fold)) {
      return { matched: false, score: FUZZY_NO_MATCH }
    }
    if (mask !== null) markRange(mask, 0, pat.byteLength)
    return { matched: true, score: contiguousScore(text, 0, pat.byteLength) }
  }

  if (term.kind === "suffix") {
    const start = text.byteLength - pat.byteLength
    if (!sliceEqFolded(text, start, pat, fold)) {
      return { matched: false, score: FUZZY_NO_MATCH }
    }
    if (mask !== null) markRange(mask, start, pat.byteLength)
    return { matched: true, score: contiguousScore(text, start, pat.byteLength) }
  }

  let bestSc = 0
  let bestAt = -1
  const limit = text.byteLength - pat.byteLength + 1
  for (let at = 0; at < limit; at += 1) {
    if (sliceEqFolded(text, at, pat, fold)) {
      const sc = contiguousScore(text, at, pat.byteLength)
      if (sc > bestSc) {
        bestSc = sc
        bestAt = at
      }
    }
  }
  if (bestAt < 0) {
    return { matched: false, score: FUZZY_NO_MATCH }
  }
  if (mask !== null) markRange(mask, bestAt, pat.byteLength)
  return { matched: true, score: bestSc }
}

function parseTokenReference(query: Uint8Array, tokOff: number, tokEnd: number): ParsedTerm {
  let a = tokOff
  let b = tokEnd
  let neg = false
  if (query[a] === 0x21) {
    neg = true
    a += 1
  }
  if (a < b && query[a] === 0x27) {
    return {
      kind: neg ? "fuzzy" : "exact",
      negated: neg,
      off: a + 1,
      len: b - (a + 1)
    }
  }
  const hasHat = a < b && query[a] === 0x5e
  if (hasHat) a += 1
  const hasDollar = a < b && query[b - 1] === 0x24
  if (hasDollar) b -= 1

  const kind: TermKind =
    hasHat && hasDollar
      ? "whole"
      : hasHat
        ? "prefix"
        : hasDollar
          ? "suffix"
          : neg
            ? "exact"
            : "fuzzy"

  return { kind, negated: neg, off: a, len: b - a }
}

function runQueryReference(
  query: Uint8Array,
  text: Uint8Array,
  caseModeCode: 0 | 1 | 2,
  mask: Uint8Array | null
): { readonly matched: boolean; readonly score: number } {
  if (text.byteLength > FUZZY_MAX_TEXT) {
    return { matched: false, score: FUZZY_NO_MATCH }
  }
  let total = 0
  let termsSeen = 0
  let i = 0
  while (i < query.byteLength) {
    const c = query[i]!
    if (c === 0x20 || c === 0x09) {
      i += 1
      continue
    }
    const start = i
    while (i < query.byteLength && query[i] !== 0x20 && query[i] !== 0x09) {
      i += 1
    }
    termsSeen += 1
    if (termsSeen > FUZZY_MAX_TERMS) {
      return { matched: false, score: FUZZY_NO_MATCH }
    }
    const term = parseTokenReference(query, start, i)
    if (term.len === 0) {
      continue
    }
    if (term.negated) {
      const negEv = evalTermReference(term, query, text, caseModeCode, null)
      if (negEv.matched) {
        return { matched: false, score: FUZZY_NO_MATCH }
      }
    } else {
      const ev = evalTermReference(term, query, text, caseModeCode, mask)
      if (!ev.matched) {
        return { matched: false, score: FUZZY_NO_MATCH }
      }
      total += ev.score
    }
  }
  return { matched: true, score: total }
}

export function scoreFuzzyReferenceTs(
  query: string | Uint8Array,
  text: string | Uint8Array,
  caseMode: CoaxFuzzyCaseMode = "smart"
): number {
  const qBytes = asUtf8Bytes(query)
  const tBytes = asUtf8Bytes(text)
  const ev = runQueryReference(qBytes, tBytes, encodeCaseMode(caseMode), null)
  return ev.matched ? ev.score : FUZZY_NO_MATCH
}

export function matchPositionsFuzzyReferenceTs(
  query: string | Uint8Array,
  text: string | Uint8Array,
  caseMode: CoaxFuzzyCaseMode = "smart",
  maxPositions?: number | undefined
): ReadonlyArray<number> | null {
  const qBytes = asUtf8Bytes(query)
  const tBytes = asUtf8Bytes(text)
  const mask = new Uint8Array(tBytes.byteLength)
  const ev = runQueryReference(qBytes, tBytes, encodeCaseMode(caseMode), mask)
  if (!ev.matched) return null
  const cap = Math.max(0, maxPositions ?? tBytes.byteLength)
  const out: number[] = []
  for (let j = 0; j < tBytes.byteLength && out.length < cap; j += 1) {
    if (mask[j] === 1) out.push(j)
  }
  return out
}

function beatsCandidate(scA: number, lenA: number, scB: number, lenB: number): boolean {
  return scA > scB || (scA === scB && lenA < lenB)
}

export function rankFuzzyFlatReferenceTs(
  query: string | Uint8Array,
  candidatesBlob: Uint8Array,
  offsets: Int32Array,
  lengths: Int32Array,
  opts?: { readonly caseMode?: CoaxFuzzyCaseMode | undefined; readonly limit?: number | undefined }
): CoaxFuzzyFlatRankResult {
  if (offsets.length !== lengths.length) {
    throw new Error("offsets and lengths must have identical length.")
  }
  const nCand = offsets.length
  const cap = Math.max(0, Math.min(nCand, Math.floor(opts?.limit ?? nCand)))
  if (nCand === 0 || cap === 0) {
    return { indices: new Int32Array(0), scores: new Int32Array(0) }
  }

  const qBytes = asUtf8Bytes(query)
  const cm = encodeCaseMode(opts?.caseMode)
  const outIdx = new Int32Array(cap)
  const outSc = new Int32Array(cap)
  let filled = 0

  for (let idx = 0; idx < nCand; idx += 1) {
    const off = offsets[idx]!
    const clen = lengths[idx]!
    if (off < 0 || clen < 0 || off + clen > candidatesBlob.byteLength) {
      throw new Error("Invalid candidate offset/length slice passed to rankFuzzyFlatReferenceTs.")
    }
    const ev = runQueryReference(qBytes, candidatesBlob.subarray(off, off + clen), cm, null)
    if (!ev.matched) continue
    const sc = ev.score

    if (
      filled === cap &&
      !beatsCandidate(sc, clen, outSc[cap - 1]!, lengths[outIdx[cap - 1]!]!)
    ) {
      continue
    }

    let pos = filled < cap ? filled : cap - 1
    if (filled < cap) filled += 1
    while (pos > 0 && beatsCandidate(sc, clen, outSc[pos - 1]!, lengths[outIdx[pos - 1]!]!)) {
      outIdx[pos] = outIdx[pos - 1]!
      outSc[pos] = outSc[pos - 1]!
      pos -= 1
    }
    outIdx[pos] = idx
    outSc[pos] = sc
  }

  return {
    indices: outIdx.subarray(0, filled).slice(),
    scores: outSc.subarray(0, filled).slice()
  }
}

// ---- Universal Public Entrypoints (Wasm Fast-Path + Deterministic TS Fallback) ----

export function coaxFuzzyScore(
  query: string,
  text: string,
  caseMode: CoaxFuzzyCaseMode = "smart"
): number {
  if (getFuzzyWasmExports() !== null) {
    return scoreFuzzyWithCoaxWasm(query, text, caseMode)
  }
  return scoreFuzzyReferenceTs(query, text, caseMode)
}

export function coaxFuzzyMatchPositions(
  query: string,
  text: string,
  caseMode: CoaxFuzzyCaseMode = "smart"
): ReadonlyArray<number> | null {
  if (getFuzzyWasmExports() !== null) {
    return matchPositionsFuzzyWithCoaxWasm(query, text, caseMode)
  }
  return matchPositionsFuzzyReferenceTs(query, text, caseMode)
}

export function packCandidatesUtf8(texts: ReadonlyArray<string>): {
  readonly blob: Uint8Array
  readonly offsets: Int32Array
  readonly lengths: Int32Array
} {
  const n = texts.length
  const offsets = new Int32Array(n)
  const lengths = new Int32Array(n)
  const encoded: Uint8Array[] = new Array(n)
  let total = 0
  for (let i = 0; i < n; i += 1) {
    const bytes = utf8Encoder.encode(texts[i]!)
    encoded[i] = bytes
    offsets[i] = total
    lengths[i] = bytes.byteLength
    total += bytes.byteLength
  }
  const blob = new Uint8Array(total)
  for (let i = 0; i < n; i += 1) {
    blob.set(encoded[i]!, offsets[i]!)
  }
  return { blob, offsets, lengths }
}

export function coaxFuzzyRank<T>(
  query: string,
  items: ReadonlyArray<T>,
  getText: (item: T) => string,
  opts?: CoaxFuzzyRankOptions
): ReadonlyArray<CoaxFuzzyRankHit<T>> {
  if (items.length === 0) return []
  const texts = items.map(getText)
  const { blob, offsets, lengths } = packCandidatesUtf8(texts)
  const useWasm = getFuzzyWasmExports() !== null
  const ranked = useWasm
    ? rankFuzzyFlatWithCoaxWasm(query, blob, offsets, lengths, {
        caseMode: opts?.caseMode,
        limit: opts?.limit
      })
    : rankFuzzyFlatReferenceTs(query, blob, offsets, lengths, {
        caseMode: opts?.caseMode,
        limit: opts?.limit
      })

  const wantPos = opts?.includePositions === true
  const out: Array<CoaxFuzzyRankHit<T>> = new Array(ranked.indices.length)
  for (let r = 0; r < ranked.indices.length; r += 1) {
    const idx = ranked.indices[r]!
    const text = texts[idx]!
    const positions = wantPos
      ? (coaxFuzzyMatchPositions(query, text, opts?.caseMode ?? "smart") ?? [])
      : undefined
    out[r] = {
      index: idx,
      item: items[idx]!,
      text,
      score: ranked.scores[r]!,
      ...(positions !== undefined ? { positions } : {})
    }
  }
  return out
}

export function coaxFuzzyRankStrings(
  query: string,
  candidates: ReadonlyArray<string>,
  opts?: CoaxFuzzyRankOptions
): ReadonlyArray<CoaxFuzzyRankHit<string>> {
  return coaxFuzzyRank(query, candidates, (s) => s, opts)
}
