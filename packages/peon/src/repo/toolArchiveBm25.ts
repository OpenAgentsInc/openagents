// Lossless Tool-Result Archive + BM25 Search (`read_tool_result`, adapted from vercel-labs/fx).
// Large tool outputs are archived verbatim under `T1`, `T2`, ... while crafted micro-context
// keeps compact digests, letting Peon recall exact snippets without blowing the <=4K context cap.

export interface ArchivedToolOutput {
  readonly id: string
  readonly toolName: string
  readonly label: string
  readonly content: string
  readonly createdMs: number
}

function tokenizeBm25(text: string): ReadonlyArray<string> {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .filter((t) => t.length >= 2)
    .map((t) => (t.length > 4 && t.endsWith("s") ? t.slice(0, -1) : t))
}

export class PeonToolArchiveBm25 {
  private readonly records = new Map<string, ArchivedToolOutput>()
  private readonly termFreqs = new Map<string, Map<string, number>>()
  private readonly docLengths = new Map<string, number>()
  private nextSeq = 1

  record(toolName: string, label: string, content: string, nowMs = Date.now()): string {
    const id = `T${this.nextSeq++}`
    const item: ArchivedToolOutput = { id, toolName, label, content, createdMs: nowMs }
    this.records.set(id, item)
    const toks = tokenizeBm25(`${toolName} ${label} ${content.slice(0, 65_536)}`)
    const tf = new Map<string, number>()
    for (const tok of toks) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1)
    }
    this.termFreqs.set(id, tf)
    this.docLengths.set(id, Math.max(1, toks.length))
    return id
  }

  getById(id: string): ArchivedToolOutput | null {
    return this.records.get(id.trim().toUpperCase()) ?? null
  }

  search(query: string, limit = 5): ReadonlyArray<{ readonly record: ArchivedToolOutput; readonly score: number }> {
    const qTerms = Array.from(new Set(tokenizeBm25(query))).slice(0, 32)
    if (qTerms.length === 0 || this.records.size === 0) return []
    const N = this.records.size
    let totalLen = 0
    for (const len of this.docLengths.values()) totalLen += len
    const avgDl = totalLen / N
    const k1 = 1.5
    const b = 0.75

    const df = new Map<string, number>()
    for (const term of qTerms) {
      let c = 0
      for (const tf of this.termFreqs.values()) {
        if (tf.has(term)) c++
      }
      df.set(term, c)
    }

    const scored: Array<{ readonly record: ArchivedToolOutput; readonly score: number }> = []
    for (const [id, rec] of this.records.entries()) {
      const tfMap = this.termFreqs.get(id)!
      const dl = this.docLengths.get(id) ?? 1
      let score = 0
      for (const term of qTerms) {
        const tf = tfMap.get(term) ?? 0
        if (tf === 0) continue
        const n = df.get(term) ?? 0
        const idf = Math.log((N - n + 0.5) / (n + 0.5) + 1)
        score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (dl / avgDl))))
      }
      if (score > 0) scored.push({ record: rec, score })
    }

    scored.sort((a, b) => b.score - a.score)
    return scored.slice(0, limit)
  }

  size(): number {
    return this.records.size
  }
}
