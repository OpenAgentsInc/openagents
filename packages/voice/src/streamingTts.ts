export const DEFAULT_MIN_TTS_SENTENCE_CHARS = 24

export interface StreamingTtsSentenceOptions {
  readonly minSentenceChars?: number | undefined
}

/**
 * Find the earliest valid sentence boundary (`.` / `!` / `?` followed by whitespace or
 * end-of-text when flushing, or `\n`) whose trimmed prefix has length `>= minChars`.
 * Avoids splitting decimal numbers such as `3.14` or `v1.2`.
 */
function findNextSentenceBoundaryIndex(
  buffer: string,
  minChars: number,
  allowEndOfBuffer: boolean
): number {
  for (let i = 0; i < buffer.length; i++) {
    const ch = buffer[i]
    if (ch === "\n") {
      const candidate = buffer.slice(0, i + 1).trim()
      if (candidate.length >= minChars) {
        return i + 1
      }
      continue
    }
    if (ch === "." || ch === "!" || ch === "?") {
      const prev = i > 0 ? buffer[i - 1] : ""
      const next = i + 1 < buffer.length ? buffer[i + 1] : ""
      if (ch === "." && /\d/.test(prev ?? "") && /\d/.test(next ?? "")) {
        continue
      }
      let endIdx = i + 1
      while (endIdx < buffer.length && /[.!?"')\]}]/.test(buffer[endIdx] ?? "")) {
        endIdx += 1
      }
      const hasTrailingBreak =
        endIdx < buffer.length
          ? /\s/.test(buffer[endIdx] ?? "")
          : allowEndOfBuffer
      if (!hasTrailingBreak) continue

      while (endIdx < buffer.length && /[ \t]/.test(buffer[endIdx] ?? "")) {
        endIdx += 1
      }
      const candidate = buffer.slice(0, endIdx).trim()
      if (candidate.length >= minChars) {
        return endIdx
      }
    }
  }
  return -1
}

/**
 * Incremental sentence-boundary buffer for streaming LLM text deltas into low-TTFA TTS.
 * Buffers text deltas until `.` / `!` / `?` / `\n` with `>= 24` chars.
 */
export class StreamingTtsSentenceChunker {
  readonly minSentenceChars: number
  private buffer = ""

  constructor(options?: StreamingTtsSentenceOptions) {
    this.minSentenceChars = Math.max(1, Math.floor(options?.minSentenceChars ?? DEFAULT_MIN_TTS_SENTENCE_CHARS))
  }

  pushDelta(delta: string): ReadonlyArray<string> {
    if (!delta) return []
    this.buffer += delta
    const emitted: Array<string> = []
    while (this.buffer.length > 0) {
      const splitAt = findNextSentenceBoundaryIndex(this.buffer, this.minSentenceChars, false)
      if (splitAt < 0) break
      const sentence = this.buffer.slice(0, splitAt).trim()
      this.buffer = this.buffer.slice(splitAt)
      if (sentence.length > 0) {
        emitted.push(sentence)
      }
    }
    return emitted
  }

  flush(): ReadonlyArray<string> {
    const emitted: Array<string> = []
    while (this.buffer.length > 0) {
      const splitAt = findNextSentenceBoundaryIndex(this.buffer, this.minSentenceChars, true)
      if (splitAt < 0) break
      const sentence = this.buffer.slice(0, splitAt).trim()
      this.buffer = this.buffer.slice(splitAt)
      if (sentence.length > 0) {
        emitted.push(sentence)
      }
    }
    const tail = this.buffer.trim()
    this.buffer = ""
    if (tail.length > 0) {
      emitted.push(tail)
    }
    return emitted
  }

  reset(): void {
    this.buffer = ""
  }

  getPendingText(): string {
    return this.buffer
  }
}

/**
 * Split full or buffered text into sentence chunks (`>= 24` chars at `.` / `!` / `?` / `\n`,
 * coalescing short prefix interjections with the following clause).
 */
export function splitStreamingTtsSentences(
  text: string,
  options?: StreamingTtsSentenceOptions
): ReadonlyArray<string> {
  const chunker = new StreamingTtsSentenceChunker(options)
  return [...chunker.pushDelta(text), ...chunker.flush()]
}

export interface StreamingTtsSynthesizedChunk<T> {
  readonly index: number
  readonly sentence: string
  readonly result: T
}

/**
 * Sentence-pipelined TTS synthesis coordinator:
 * - Synthesizes & delivers sentence `0` (`1st` sentence) immediately for minimal TTFA
 * - Synthesizes sentences `1..N` in parallel (bounded concurrency) while delivering
 *   completed audio chunks strictly in sentence order
 * - Cancels in-flight and queued chunks immediately on `cancel()` / barge-in!
 */
export class StreamingTtsSynthesisQueue<T> {
  private controller = new AbortController()
  private cancelled = false
  private nextIndex = 0
  private nextEmitIndex = 0
  private readonly completed = new Map<number, StreamingTtsSynthesizedChunk<T>>()
  private readonly pendingPromises = new Set<Promise<void>>()

  private readonly options: {
    readonly synthesize: (sentence: string, index: number, signal: AbortSignal) => Promise<T>
    readonly onChunkReady: (chunk: StreamingTtsSynthesizedChunk<T>) => void
    readonly onError?: ((error: unknown, index: number) => void) | undefined
  }

  constructor(options: {
    readonly synthesize: (sentence: string, index: number, signal: AbortSignal) => Promise<T>
    readonly onChunkReady: (chunk: StreamingTtsSynthesizedChunk<T>) => void
    readonly onError?: ((error: unknown, index: number) => void) | undefined
  }) {
    this.options = options
  }

  get signal(): AbortSignal {
    return this.controller.signal
  }

  isCancelled(): boolean {
    return this.cancelled
  }

  enqueueSentence(sentence: string): number {
    const trimmed = sentence.trim()
    if (!trimmed || this.cancelled) return -1
    const idx = this.nextIndex++
    const task = this.options
      .synthesize(trimmed, idx, this.controller.signal)
      .then((result) => {
        if (this.cancelled || this.controller.signal.aborted) return
        this.completed.set(idx, { index: idx, sentence: trimmed, result })
        this.drainOrdered()
      })
      .catch((err) => {
        if (this.cancelled || this.controller.signal.aborted) return
        this.options.onError?.(err, idx)
        this.nextEmitIndex = Math.max(this.nextEmitIndex, idx + 1)
        this.drainOrdered()
      })
      .finally(() => {
        this.pendingPromises.delete(task)
      })
    this.pendingPromises.add(task)
    return idx
  }

  enqueueTextSummaryOrFull(text: string, chunkOptions?: StreamingTtsSentenceOptions): ReadonlyArray<string> {
    const sentences = splitStreamingTtsSentences(text, chunkOptions)
    for (const sentence of sentences) {
      if (this.cancelled) break
      this.enqueueSentence(sentence)
    }
    return sentences
  }

  async drain(): Promise<void> {
    while (this.pendingPromises.size > 0 && !this.cancelled) {
      await Promise.allSettled([...this.pendingPromises])
    }
  }

  cancel(): void {
    if (this.cancelled) return
    this.cancelled = true
    this.completed.clear()
    this.controller.abort(new Error("Streaming TTS cancelled by barge-in"))
  }

  reset(): void {
    this.cancel()
    this.controller = new AbortController()
    this.cancelled = false
    this.nextIndex = 0
    this.nextEmitIndex = 0
    this.completed.clear()
  }

  private drainOrdered(): void {
    while (!this.cancelled && this.completed.has(this.nextEmitIndex)) {
      const ready = this.completed.get(this.nextEmitIndex)!
      this.completed.delete(this.nextEmitIndex)
      this.nextEmitIndex += 1
      this.options.onChunkReady(ready)
    }
  }
}
