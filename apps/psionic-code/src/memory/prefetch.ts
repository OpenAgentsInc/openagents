/**
 * Layer 2 — Latency-Hiding Memory Prefetch (`MemoryPrefetchHandle`, #14769).
 *
 * Overlaps relevant-memory scoring/lookup with LLM turn setup and streaming,
 * providing non-blocking `peek()`, bounded `awaitResult(timeoutMs)`, and
 * deterministic `dispose()` / `AbortSignal` cleanup on turn exit.
 */
import type { VerifiedMemoryFact } from "@openagentsinc/agent/verifiedMemory.ts"
import type { PsionicMemoryStore } from "../chat/memoryStore.ts"
import {
  makeMetadataRecordKey,
  readMemoryMetadataMap,
  type MemoryFactMetadataRecord
} from "./extraction.ts"

export interface PrefetchedMemoryEntry {
  readonly fact: VerifiedMemoryFact
  readonly score: number
  readonly metadata?: MemoryFactMetadataRecord | undefined
}

export interface MemoryPrefetchResult {
  readonly ok: boolean
  readonly aborted: boolean
  readonly entries: ReadonlyArray<PrefetchedMemoryEntry>
  readonly formattedBlock: string
  readonly latencyMs: number
}

export interface MemoryPrefetchInput {
  readonly query: string
  readonly memoryStore: PsionicMemoryStore
  readonly memoryDir?: string | undefined
  readonly maxFacts?: number | undefined
  readonly maxBytes?: number | undefined
  readonly signal?: AbortSignal | undefined
  /** Optional async fact loader (for tests or remote recall). Defaults to local store read. */
  readonly loadFactsAsync?:
    | ((signal: AbortSignal) => Promise<ReadonlyArray<VerifiedMemoryFact>>)
    | undefined
}

function tokenizeQuery(raw: string): ReadonlySet<string> {
  const tokens = raw
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, " ")
    .split(/\s+/)
    .filter((tok) => tok.length >= 3)
  return new Set(tokens)
}

function scoreFactRelevance(
  fact: VerifiedMemoryFact,
  queryTokens: ReadonlySet<string>,
  meta: MemoryFactMetadataRecord | undefined
): number {
  const haystack = `${fact.key} ${fact.value}`.toLowerCase()
  let overlap = 0
  for (const tok of queryTokens) {
    if (haystack.includes(tok)) {
      overlap += 1
    }
  }
  const lexicalScore = queryTokens.size > 0 ? overlap / Math.min(queryTokens.size, 8) : 0
  const confidenceBoost = (meta?.confidence ?? 0.5) * 0.25
  const feedbackBoost = meta?.type === "feedback" ? 0.15 : 0
  return lexicalScore + confidenceBoost + feedbackBoost
}

export function formatPrefetchedMemoryBlock(
  entries: ReadonlyArray<PrefetchedMemoryEntry>,
  maxBytes: number = 2_048
): string {
  if (entries.length === 0) return ""
  const cap = Math.max(256, Math.floor(maxBytes))
  const header = "<prefetched_memory>"
  const footer = "\n</prefetched_memory>"
  const lines: Array<string> = [header]
  let used = header.length + footer.length
  for (const entry of entries) {
    const typeTag = entry.metadata?.type ? `/${entry.metadata.type}` : ""
    const line = `- [${entry.fact.scope}${typeTag}] ${entry.fact.key}: ${entry.fact.value}`
    if (used + line.length + 1 > cap) break
    lines.push(line)
    used += line.length + 1
  }
  if (lines.length <= 1) return ""
  return `${lines.join("\n")}${footer}`
}

const EMPTY_PREFETCH_RESULT: MemoryPrefetchResult = {
  ok: true,
  aborted: false,
  entries: [],
  formattedBlock: "",
  latencyMs: 0
}

/**
 * Deterministic handle for an in-flight memory prefetch operation.
 * Always call `dispose()` on turn exit (including error/abort paths) to abort
 * pending async lookups and remove signal listeners.
 */
export class MemoryPrefetchHandle {
  readonly promise: Promise<MemoryPrefetchResult>
  private readonly controller = new AbortController()
  private readonly cleanupFns: Array<() => void> = []
  private settledResult: MemoryPrefetchResult | undefined
  private disposed = false

  constructor(input: MemoryPrefetchInput) {
    const started = Date.now()
    const maxFacts = Math.max(1, Math.floor(input.maxFacts ?? 8))
    const maxBytes = Math.max(256, Math.floor(input.maxBytes ?? 2_048))

    if (input.signal) {
      if (input.signal.aborted) {
        this.controller.abort(input.signal.reason)
      } else {
        const onParentAbort = (): void => {
          this.controller.abort(input.signal?.reason)
        }
        input.signal.addEventListener("abort", onParentAbort, { once: true })
        this.cleanupFns.push(() => {
          input.signal?.removeEventListener("abort", onParentAbort)
        })
      }
    }

    const runLookup = async (): Promise<MemoryPrefetchResult> => {
      if (this.controller.signal.aborted || !input.memoryStore.enabled) {
        return {
          ok: true,
          aborted: this.controller.signal.aborted,
          entries: [],
          formattedBlock: "",
          latencyMs: Date.now() - started
        }
      }

      try {
        const facts = input.loadFactsAsync
          ? await input.loadFactsAsync(this.controller.signal)
          : await Promise.resolve().then(() => input.memoryStore.listActiveFacts())

        if (this.controller.signal.aborted) {
          return {
            ok: true,
            aborted: true,
            entries: [],
            formattedBlock: "",
            latencyMs: Date.now() - started
          }
        }

        if (facts.length === 0) {
          return {
            ok: true,
            aborted: false,
            entries: [],
            formattedBlock: "",
            latencyMs: Date.now() - started
          }
        }

        const memoryDir = input.memoryDir ?? input.memoryStore.memoryDir
        const metadataMap = readMemoryMetadataMap(memoryDir)
        const queryTokens = tokenizeQuery(input.query)

        const ranked: Array<PrefetchedMemoryEntry> = facts
          .map((fact) => {
            const meta = metadataMap[makeMetadataRecordKey(fact.scope, fact.key)]
            return {
              fact,
              score: scoreFactRelevance(fact, queryTokens, meta),
              ...(meta !== undefined ? { metadata: meta } : {})
            }
          })
          .filter((entry) => queryTokens.size === 0 || entry.score > 0.1)
          .sort((a, b) => b.score - a.score)
          .slice(0, maxFacts)

        return {
          ok: true,
          aborted: false,
          entries: ranked,
          formattedBlock: formatPrefetchedMemoryBlock(ranked, maxBytes),
          latencyMs: Date.now() - started
        }
      } catch {
        return {
          ok: false,
          aborted: this.controller.signal.aborted,
          entries: [],
          formattedBlock: "",
          latencyMs: Date.now() - started
        }
      }
    }

    this.promise = runLookup().then((res) => {
      this.settledResult = res
      this.detachListeners()
      return res
    })
  }

  private detachListeners(): void {
    while (this.cleanupFns.length > 0) {
      const fn = this.cleanupFns.pop()
      try {
        fn?.()
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  isSettled(): boolean {
    return this.settledResult !== undefined
  }

  isDisposed(): boolean {
    return this.disposed
  }

  getSignal(): AbortSignal {
    return this.controller.signal
  }

  peek(): MemoryPrefetchResult | undefined {
    return this.settledResult
  }

  async awaitResult(timeoutMs: number = 150): Promise<MemoryPrefetchResult> {
    if (this.settledResult) return this.settledResult
    if (this.disposed || this.controller.signal.aborted) {
      return {
        ...EMPTY_PREFETCH_RESULT,
        aborted: true
      }
    }
    const boundedTimeout = Math.max(1, Math.floor(timeoutMs))
    return new Promise<MemoryPrefetchResult>((resolve) => {
      let finished = false
      const done = (res: MemoryPrefetchResult): void => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        resolve(res)
      }
      const timer = setTimeout(() => {
        done({
          ...EMPTY_PREFETCH_RESULT,
          aborted: this.controller.signal.aborted
        })
      }, boundedTimeout)
      timer.unref?.()
      void this.promise.then(done)
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (!this.controller.signal.aborted) {
      this.controller.abort("MemoryPrefetchHandle disposed")
    }
    this.detachListeners()
  }
}

export function prefetchRelevantMemories(input: MemoryPrefetchInput): MemoryPrefetchHandle {
  return new MemoryPrefetchHandle(input)
}
