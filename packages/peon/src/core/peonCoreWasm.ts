// Synchronous checked-bounds TypeScript wrapper around freestanding zero-import `peon-core.wasm`.
// Invariants:
//   - 0 WASI imports, 0 JSPI (works on 100% of browsers: Chrome, Safari macOS/iOS, Firefox, Edge).
//   - Re-acquires `new Uint8Array(memory.buffer)` / `new Int32Array(memory.buffer)` on every call
//     and never retains a TypedArray view across an `await` boundary.
//   - Scratch arena resets cleanly after every call via `peon_arena_mark` / `peon_arena_reset`.

const utf8Enc = new TextEncoder()
const utf8Dec = new TextDecoder("utf-8", { fatal: false })

export const ZLL_MODE_SELECT_ACTION = 0 as const
export const ZLL_MODE_FORCED_TOOL = 1 as const
export const ZLL_MODE_FORCE_ANSWER = 2 as const

export const ZLL_ADMIT_INVALID_TOOL = -1 as const
export const ZLL_ADMIT_DUPLICATE_FORCE_ANS = 0 as const
export const ZLL_ADMIT_OK = 1 as const

export const ZLL_STAGE_SELECT_ACTION = 0 as const
export const ZLL_STAGE_TOOL_ARGS = 1 as const
export const ZLL_STAGE_FORCE_ANSWER = 2 as const
export const ZLL_STAGE_VERIFY_DIGEST = 3 as const

export const PEON_REC_RUNAWAY_OK = 0 as const
export const PEON_REC_RUNAWAY_SOFT_CUT = 1 as const
export const PEON_REC_RUNAWAY_HARD_ABORT = 2 as const

export const PEON_REC_ACTION_RETRY = 1 as const
export const PEON_REC_ACTION_NEED_USER = 2 as const
export const PEON_REC_ACTION_CRASH_LOOP = 3 as const

export interface ZllRoundPlan {
  readonly mode: number
  readonly allowedToolMask: number
  readonly forcedToolId: number
  readonly maxGenTokens: number
  readonly compactBudgetChars: number
}

export interface SecretScrubMatch {
  readonly kind: number
  readonly offset: number
  readonly length: number
}

export interface FuzzyRankResult {
  readonly index: number
  readonly score: number
}

export interface GgufHeaderScan {
  readonly status: number
  readonly version: number
  readonly tensorCount: number
  readonly kvCount: number
  readonly artifactKind: number
}

interface PeonCoreExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory
  peon_alloc(bytes: number): number
  peon_arena_mark(): number
  peon_arena_reset(mark: number): void
  peon_zll_reset(): void
  peon_zll_tool_count(): number
  peon_zll_allowed_mask(hasRepoPack: number): number
  peon_zll_tool_is_callable(toolId: number, allowedMask: number): number
  peon_zll_tool_is_mutating(toolId: number): number
  peon_zll_tool_name(toolId: number, outPtr: number, outCap: number): number
  peon_zll_tool_id_from_name(namePtr: number, nameLen: number): number
  peon_zll_tool_schema_json(toolId: number, outPtr: number, outCap: number): number
  peon_zll_plan_round(
    roundIdx: number,
    maxRounds: number,
    maxCtx: number,
    promptEstTokens: number,
    hasRepoPack: number,
    s1RouteClass: number,
    s1ActionId: number,
    s1ActionConfQ15: number,
    out5Ptr: number
  ): number
  peon_zll_admit_tool_call(toolId: number, argsPtr: number, argsLen: number, allowedMask: number): number
  peon_zll_record_tool_outcome(toolId: number, ok: number): number
  peon_zll_wm_set_goal(
    goalPtr: number,
    goalLen: number,
    repoPtr: number,
    repoLen: number,
    roundIdx: number,
    maxRounds: number
  ): number
  peon_zll_wm_upsert_file(
    pathPtr: number,
    pathLen: number,
    startLine: number,
    endLine: number,
    relevanceQ15: number,
    exPtr: number,
    exLen: number
  ): number
  peon_zll_wm_record_digest(
    toolId: number,
    roundIdx: number,
    ok: number,
    labelPtr: number,
    labelLen: number,
    digPtr: number,
    digLen: number
  ): number
  peon_zll_compile_prompt(
    stage: number,
    allowedMask: number,
    targetToolId: number,
    notePtr: number,
    noteLen: number,
    maxPromptBytes: number,
    outPtr: number,
    outCap: number
  ): number
  peon_steer_reset(): number
  peon_steer_push(byteLen: number): bigint
  peon_steer_take(): bigint
  peon_steer_confirm(id: bigint): number
  peon_steer_withdraw(id: bigint): number
  peon_steer_pending_count(): number
  peon_rec_reset(): number
  peon_rec_next_delay_ms(attempt: number, retryAfterMs: number, seed: bigint): number
  peon_rec_record_crash(): number
  peon_rec_record_clean_stop(): number
  peon_rec_check_runaway(streamBytes: number, chunkHash: bigint, isRepeat: number): number
  peon_rec_deadline_check(
    phase: number,
    nowMs: bigint,
    refMs: bigint,
    connectMs: bigint,
    firstRespMs: bigint,
    stallMs: bigint
  ): number
  peon_rec_detect_period(bufPtr: number, len: number, minPeriod: number, maxPeriod: number): number
  peon_is_nullish_str(srcPtr: number, srcLen: number): number
  peon_unwrap_autolink(srcPtr: number, srcLen: number, outPtr: number, outCap: number): number
  peon_escape_control_tags(srcPtr: number, srcLen: number, outPtr: number, outCap: number): number
  peon_escape_s8(srcPtr: number, srcLen: number, outPtr: number, outCap: number): number
  peon_redact_url(srcPtr: number, srcLen: number, outPtr: number, outCap: number): number
  peon_lint_synthesis(srcPtr: number, srcLen: number, failedToolCount: number): number
  peon_secret_scrub_scan(bufPtr: number, bufLen: number, outPtr: number, outLen: number): number
  peon_fuzzy_rank_flat(
    qPtr: number,
    qLen: number,
    blobPtr: number,
    blobLen: number,
    offsPtr: number,
    lensPtr: number,
    count: number,
    caseMode: number,
    limit: number,
    outIdxPtr: number,
    outIdxCap: number,
    outScPtr: number,
    outScCap: number
  ): number
  peon_gguf_scan_header(
    bufPtr: number,
    bufLen: number,
    totalFileBytes: bigint,
    outPtr: number,
    outLen: number
  ): number
  peon_zstd_decompress(srcPtr: number, srcLen: number, maxOut: number): number
  peon_zstd_last_ptr(): number
  peon_zstd_last_len(): number
}

function checkedU8(memory: WebAssembly.Memory, ptr: number, len: number): Uint8Array {
  const buf = memory.buffer
  if (ptr < 0 || len < 0 || ptr + len > buf.byteLength) {
    throw new RangeError(`peon-core.wasm OOB u8 slice: ptr=${ptr} len=${len} cap=${buf.byteLength}`)
  }
  return new Uint8Array(buf, ptr, len)
}

function checkedI32(memory: WebAssembly.Memory, ptr: number, count: number): Int32Array {
  const buf = memory.buffer
  const byteLen = count * 4
  if (ptr < 0 || count < 0 || (ptr & 3) !== 0 || ptr + byteLen > buf.byteLength) {
    throw new RangeError(`peon-core.wasm OOB i32 slice: ptr=${ptr} count=${count} cap=${buf.byteLength}`)
  }
  return new Int32Array(buf, ptr, count)
}

export class PeonCoreWasm {
  readonly wasmBytes: number
  private readonly ex: PeonCoreExports

  private constructor(ex: PeonCoreExports, wasmBytes: number) {
    this.ex = ex
    this.wasmBytes = wasmBytes
    this.ex.peon_zll_reset()
    this.ex.peon_steer_reset()
    this.ex.peon_rec_reset()
  }

  static async fromBytes(bytes: BufferSource): Promise<PeonCoreWasm> {
    const raw =
      bytes instanceof Uint8Array
        ? bytes
        : ArrayBuffer.isView(bytes)
          ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
          : new Uint8Array(bytes)
    const mod = await WebAssembly.compile(raw)
    const imports = WebAssembly.Module.imports(mod)
    if (imports.length !== 0) {
      throw new Error(`peon-core.wasm invariant violated: expected 0 imports, got ${imports.length}`)
    }
    const inst = await WebAssembly.instantiate(mod, {})
    return new PeonCoreWasm(inst.exports as PeonCoreExports, raw.byteLength)
  }

  static async fromUrl(url: string): Promise<PeonCoreWasm> {
    const resp = await fetch(url)
    if (!resp.ok) {
      throw new Error(`Failed to fetch peon-core.wasm from ${url}: HTTP ${resp.status}`)
    }
    const bytes = new Uint8Array(await resp.arrayBuffer())
    return PeonCoreWasm.fromBytes(bytes)
  }

  private withArena<T>(fn: () => T): T {
    const mark = this.ex.peon_arena_mark()
    try {
      return fn()
    } finally {
      this.ex.peon_arena_reset(mark)
    }
  }

  private writeBytes(src: Uint8Array): { readonly ptr: number; readonly len: number } {
    if (src.byteLength === 0) return { ptr: 0, len: 0 }
    const ptr = this.ex.peon_alloc(src.byteLength)
    if (ptr === 0) throw new Error(`peon-core.wasm alloc failed (${src.byteLength} B)`)
    checkedU8(this.ex.memory, ptr, src.byteLength).set(src)
    return { ptr, len: src.byteLength }
  }

  private writeStr(text: string): { readonly ptr: number; readonly len: number } {
    return this.writeBytes(utf8Enc.encode(text))
  }

  // ---- Zeratul Local Loop (17-tool closed enum + External Working Memory) ----

  zllReset(): void {
    this.ex.peon_zll_reset()
  }

  zllToolCount(): number {
    return this.ex.peon_zll_tool_count()
  }

  zllAllowedMask(hasRepoPack: boolean): number {
    return this.ex.peon_zll_allowed_mask(hasRepoPack ? 1 : 0) >>> 0
  }

  zllToolIsCallable(toolId: number, allowedMask: number): boolean {
    return this.ex.peon_zll_tool_is_callable(toolId, allowedMask >>> 0) === 1
  }

  zllToolIsMutating(toolId: number): boolean {
    return this.ex.peon_zll_tool_is_mutating(toolId) === 1
  }

  zllToolName(toolId: number): string {
    return this.withArena(() => {
      const cap = 64
      const outPtr = this.ex.peon_alloc(cap)
      const n = this.ex.peon_zll_tool_name(toolId, outPtr, cap)
      return n > 0 ? utf8Dec.decode(checkedU8(this.ex.memory, outPtr, n).slice()) : ""
    })
  }

  zllToolIdFromName(name: string): number {
    return this.withArena(() => {
      const s = this.writeStr(name)
      return this.ex.peon_zll_tool_id_from_name(s.ptr, s.len)
    })
  }

  zllToolSchemaJson(toolId: number): string {
    return this.withArena(() => {
      const cap = 1024
      const outPtr = this.ex.peon_alloc(cap)
      const n = this.ex.peon_zll_tool_schema_json(toolId, outPtr, cap)
      return n > 0 ? utf8Dec.decode(checkedU8(this.ex.memory, outPtr, n).slice()) : ""
    })
  }

  zllPlanRound(input: {
    readonly roundIdx: number
    readonly maxRounds: number
    readonly maxCtx: number
    readonly promptEstTokens: number
    readonly hasRepoPack: boolean
    readonly s1RouteClass?: number
    readonly s1ActionId?: number
    readonly s1ActionConfQ15?: number
  }): ZllRoundPlan {
    return this.withArena(() => {
      const outPtr = this.ex.peon_alloc(20)
      const rc = this.ex.peon_zll_plan_round(
        input.roundIdx,
        input.maxRounds,
        input.maxCtx,
        input.promptEstTokens,
        input.hasRepoPack ? 1 : 0,
        input.s1RouteClass ?? 0,
        input.s1ActionId ?? 0,
        input.s1ActionConfQ15 ?? 0,
        outPtr
      )
      if (rc !== 0) throw new Error(`peon_zll_plan_round failed: ${rc}`)
      const out = checkedI32(this.ex.memory, outPtr, 5)
      return {
        mode: out[0]!,
        allowedToolMask: out[1]! >>> 0,
        forcedToolId: out[2]!,
        maxGenTokens: out[3]!,
        compactBudgetChars: out[4]!
      }
    })
  }

  zllAdmitToolCall(toolId: number, canonicalArgsJson: string, allowedMask: number): number {
    return this.withArena(() => {
      const a = this.writeStr(canonicalArgsJson)
      return this.ex.peon_zll_admit_tool_call(toolId, a.ptr, a.len, allowedMask >>> 0)
    })
  }

  zllRecordToolOutcome(toolId: number, ok: boolean): boolean {
    return this.ex.peon_zll_record_tool_outcome(toolId, ok ? 1 : 0) === 1
  }

  zllWmSetGoal(goal: string, repoCtx: string, roundIdx: number, maxRounds: number): boolean {
    return this.withArena(() => {
      const g = this.writeStr(goal)
      const r = this.writeStr(repoCtx)
      return this.ex.peon_zll_wm_set_goal(g.ptr, g.len, r.ptr, r.len, roundIdx, maxRounds) === 1
    })
  }

  zllWmUpsertFile(
    path: string,
    startLine: number,
    endLine: number,
    relevanceQ15: number,
    excerpt: string
  ): boolean {
    return this.withArena(() => {
      const p = this.writeStr(path)
      const ex = this.writeStr(excerpt)
      return (
        this.ex.peon_zll_wm_upsert_file(
          p.ptr,
          p.len,
          startLine,
          endLine,
          relevanceQ15,
          ex.ptr,
          ex.len
        ) === 1
      )
    })
  }

  zllWmRecordDigest(
    toolId: number,
    roundIdx: number,
    ok: boolean,
    label: string,
    digest: string
  ): number {
    return this.withArena(() => {
      const lb = this.writeStr(label)
      const dg = this.writeStr(digest)
      return this.ex.peon_zll_wm_record_digest(
        toolId,
        roundIdx,
        ok ? 1 : 0,
        lb.ptr,
        lb.len,
        dg.ptr,
        dg.len
      )
    })
  }

  zllCompilePrompt(input: {
    readonly stage: number
    readonly allowedMask: number
    readonly targetToolId?: number
    readonly extraNote?: string
    readonly maxPromptBytes?: number
  }): string {
    return this.withArena(() => {
      const maxBytes = Math.min(12288, Math.max(128, input.maxPromptBytes ?? 12288))
      const note = this.writeStr(input.extraNote ?? "")
      const outPtr = this.ex.peon_alloc(maxBytes)
      const n = this.ex.peon_zll_compile_prompt(
        input.stage,
        input.allowedMask >>> 0,
        input.targetToolId ?? 0,
        note.ptr,
        note.len,
        maxBytes,
        outPtr,
        maxBytes
      )
      return n > 0 ? utf8Dec.decode(checkedU8(this.ex.memory, outPtr, n).slice()) : ""
    })
  }

  // ---- Mid-Turn Live Steering FIFO ----

  steerReset(): void {
    this.ex.peon_steer_reset()
  }

  steerPush(byteLen: number): number {
    return Number(this.ex.peon_steer_push(byteLen))
  }

  steerTakeAtBoundary(): number {
    return Number(this.ex.peon_steer_take())
  }

  steerConfirm(id: number): boolean {
    return this.ex.peon_steer_confirm(BigInt(id)) === 1
  }

  steerWithdraw(id: number): boolean {
    return this.ex.peon_steer_withdraw(BigInt(id)) === 1
  }

  steerPendingCount(): number {
    return this.ex.peon_steer_pending_count()
  }

  // ---- Recovery & Stream Runaway Guard ----

  recReset(): void {
    this.ex.peon_rec_reset()
  }

  recNextDelayMs(attempt: number, retryAfterMs: number, seed: number | bigint): number {
    return this.ex.peon_rec_next_delay_ms(attempt, retryAfterMs, BigInt(seed))
  }

  recRecordCrash(): number {
    return this.ex.peon_rec_record_crash()
  }

  recRecordCleanStop(): void {
    this.ex.peon_rec_record_clean_stop()
  }

  recCheckRunaway(streamBytes: number, chunkHash: bigint, isRepeat: boolean): number {
    return this.ex.peon_rec_check_runaway(streamBytes, chunkHash, isRepeat ? 1 : 0)
  }

  // ---- Tool Repair & Control-Tag Escaping ----

  isNullishOptionalStr(value: string): boolean {
    return this.withArena(() => {
      const s = this.writeStr(value)
      return this.ex.peon_is_nullish_str(s.ptr, s.len) === 1
    })
  }

  unwrapMarkdownAutolink(value: string): string {
    return this.withArena(() => {
      const s = this.writeStr(value)
      const cap = Math.max(16, s.len)
      const outPtr = this.ex.peon_alloc(cap)
      const n = this.ex.peon_unwrap_autolink(s.ptr, s.len, outPtr, cap)
      return n > 0 ? utf8Dec.decode(checkedU8(this.ex.memory, outPtr, n).slice()) : ""
    })
  }

  escapeControlTags(text: string): string {
    return this.withArena(() => {
      const s = this.writeStr(text)
      if (s.len === 0) return ""
      const outPtr = this.ex.peon_alloc(s.len)
      const n = this.ex.peon_escape_control_tags(s.ptr, s.len, outPtr, s.len)
      return n > 0 ? utf8Dec.decode(checkedU8(this.ex.memory, outPtr, n).slice()) : ""
    })
  }

  escapeS8(text: string): string {
    return this.withArena(() => {
      const s = this.writeStr(text)
      if (s.len === 0) return ""
      const outPtr = this.ex.peon_alloc(s.len)
      const n = this.ex.peon_escape_s8(s.ptr, s.len, outPtr, s.len)
      return n > 0 ? utf8Dec.decode(checkedU8(this.ex.memory, outPtr, n).slice()) : ""
    })
  }

  redactUrl(url: string): string {
    return this.withArena(() => {
      const s = this.writeStr(url)
      const cap = Math.max(32, s.len + 32)
      const outPtr = this.ex.peon_alloc(cap)
      const n = this.ex.peon_redact_url(s.ptr, s.len, outPtr, cap)
      return n > 0 ? utf8Dec.decode(checkedU8(this.ex.memory, outPtr, n).slice()) : "[redacted URL]"
    })
  }

  lintSynthesis(answer: string, failedToolCount: number): {
    readonly flags: number
    readonly emptyBody: boolean
    readonly falseSuccessClaim: boolean
  } {
    return this.withArena(() => {
      const s = this.writeStr(answer)
      const flags = this.ex.peon_lint_synthesis(s.ptr, s.len, Math.max(0, failedToolCount))
      return {
        flags,
        falseSuccessClaim: (flags & 1) !== 0,
        emptyBody: (flags & 2) !== 0
      }
    })
  }

  checkRequestDeadline(
    phase: 0 | 1 | 2,
    nowMs: number,
    refMs: number,
    connectMs = 10_000,
    firstRespMs = 30_000,
    stallMs = 45_000
  ): boolean {
    return (
      this.ex.peon_rec_deadline_check(
        phase,
        BigInt(Math.floor(nowMs)),
        BigInt(Math.floor(refMs)),
        BigInt(connectMs),
        BigInt(firstRespMs),
        BigInt(stallMs)
      ) !== 0
    )
  }

  detectRepetitionPeriod(text: string, minPeriod = 8, maxPeriod = 2048): number {
    return this.withArena(() => {
      const tail = text.length > maxPeriod * 2 + 64 ? text.slice(-(maxPeriod * 2 + 64)) : text
      const s = this.writeStr(tail)
      if (s.len < minPeriod * 2) return 0
      return this.ex.peon_rec_detect_period(s.ptr, s.len, minPeriod, maxPeriod)
    })
  }

  // ---- Secret Scrub, Fuzzy Rank, GGUF Header & Zstd Decompress ----

  scanSecrets(text: string): { readonly clean: boolean; readonly matches: ReadonlyArray<SecretScrubMatch> } {
    return this.withArena(() => {
      const s = this.writeStr(text)
      const outWords = 1 + 64 * 3
      const outPtr = this.ex.peon_alloc(outWords * 4)
      const rc = this.ex.peon_secret_scrub_scan(s.ptr, s.len, outPtr, outWords)
      if (rc < 0) {
        return { clean: false, matches: [] }
      }
      const out = checkedI32(this.ex.memory, outPtr, outWords)
      const count = Math.min(64, Math.max(0, out[0] ?? 0))
      const matches: SecretScrubMatch[] = []
      for (let i = 0; i < count; i++) {
        matches.push({
          kind: out[1 + i * 3]!,
          offset: out[2 + i * 3]!,
          length: out[3 + i * 3]!
        })
      }
      return { clean: count === 0, matches }
    })
  }

  scrubSecrets(text: string): { readonly scrubbed: string; readonly redactedCount: number } {
    const raw = utf8Enc.encode(text)
    const { matches } = this.scanSecrets(text)
    if (matches.length === 0) return { scrubbed: text, redactedCount: 0 }
    const sorted = [...matches].sort((a, b) => a.offset - b.offset)
    const chunks: string[] = []
    let cursor = 0
    for (const m of sorted) {
      if (m.offset < cursor) continue
      if (m.offset > cursor) {
        chunks.push(utf8Dec.decode(raw.subarray(cursor, m.offset)))
      }
      chunks.push("[REDACTED]")
      cursor = Math.min(raw.byteLength, m.offset + m.length)
    }
    if (cursor < raw.byteLength) {
      chunks.push(utf8Dec.decode(raw.subarray(cursor)))
    }
    return { scrubbed: chunks.join(""), redactedCount: matches.length }
  }

  fuzzyRank(
    query: string,
    candidates: ReadonlyArray<string>,
    limit = 20,
    caseMode: 0 | 1 | 2 = 0
  ): ReadonlyArray<FuzzyRankResult> {
    if (candidates.length === 0 || limit <= 0) return []
    return this.withArena(() => {
      const q = this.writeStr(query)
      const encoded = candidates.map((c) => utf8Enc.encode(c))
      let totalBlob = 0
      for (const e of encoded) totalBlob += e.byteLength
      const blob = new Uint8Array(Math.max(1, totalBlob))
      const offs = new Int32Array(candidates.length)
      const lens = new Int32Array(candidates.length)
      let pos = 0
      for (let i = 0; i < encoded.length; i++) {
        const e = encoded[i]!
        offs[i] = pos
        lens[i] = e.byteLength
        blob.set(e, pos)
        pos += e.byteLength
      }
      const b = this.writeBytes(blob)
      const offsPtr = this.ex.peon_alloc(candidates.length * 4)
      checkedI32(this.ex.memory, offsPtr, candidates.length).set(offs)
      const lensPtr = this.ex.peon_alloc(candidates.length * 4)
      checkedI32(this.ex.memory, lensPtr, candidates.length).set(lens)

      const cap = Math.min(limit, candidates.length)
      const outIdxPtr = this.ex.peon_alloc(cap * 4)
      const outScPtr = this.ex.peon_alloc(cap * 4)
      const found = this.ex.peon_fuzzy_rank_flat(
        q.ptr,
        q.len,
        b.ptr,
        totalBlob,
        offsPtr,
        lensPtr,
        candidates.length,
        caseMode,
        cap,
        outIdxPtr,
        cap,
        outScPtr,
        cap
      )
      if (found <= 0) return []
      const idxArr = checkedI32(this.ex.memory, outIdxPtr, found)
      const scArr = checkedI32(this.ex.memory, outScPtr, found)
      const results: FuzzyRankResult[] = []
      for (let i = 0; i < found; i++) {
        results.push({ index: idxArr[i]!, score: scArr[i]! })
      }
      return results
    })
  }

  scanGgufHeader(headerBytes: Uint8Array, totalFileBytes: number | bigint): GgufHeaderScan {
    return this.withArena(() => {
      const b = this.writeBytes(headerBytes)
      const outPtr = this.ex.peon_alloc(8 * 4)
      const status = this.ex.peon_gguf_scan_header(
        b.ptr,
        b.len,
        BigInt(totalFileBytes),
        outPtr,
        8
      )
      const out = checkedI32(this.ex.memory, outPtr, 8)
      return {
        status,
        version: out[1] ?? 0,
        tensorCount: out[2] ?? 0,
        kvCount: out[3] ?? 0,
        artifactKind: out[4] ?? 0
      }
    })
  }

  zstdDecompress(compressed: Uint8Array, maxOutBytes = 64 * 1024 * 1024): Uint8Array {
    return this.withArena(() => {
      const src = this.writeBytes(compressed)
      const rc = this.ex.peon_zstd_decompress(src.ptr, src.len, maxOutBytes)
      if (rc !== 0) {
        throw new Error(`peon_zstd_decompress failed with status ${rc}`)
      }
      const outPtr = this.ex.peon_zstd_last_ptr() >>> 0
      const outLen = this.ex.peon_zstd_last_len()
      if (outLen < 0) {
        throw new Error(`peon_zstd_decompress returned negative length ${outLen}`)
      }
      return checkedU8(this.ex.memory, outPtr, outLen).slice()
    })
  }
}
