/**
 * OWUI-04 Clean-Room Primitive: Cache-Preserving BM25 Deferred Tool Discovery
 *
 * Keeps the provider `tools[]` array invariant across turns (preserving KV-cache prefix)
 * by exposing static gateway tools (`search_tools` + `call_tool`) backed by NFKC +
 * camelCase-splitting Okapi BM25 + raw token overlap ranking.
 */

export interface DeferredToolSpec {
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, unknown>>
  readonly readOnly?: boolean | undefined
}

export interface RankedDeferredTool {
  readonly tool: DeferredToolSpec
  readonly score: number
  readonly exactMatch: boolean
}

export function tokenizeToolText(raw: string): Array<string> {
  const nfkc = raw.normalize("NFKC")
  const splitCamel = nfkc.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
  return splitCamel
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 2)
}

export function rankDeferredTools(
  query: string,
  catalog: ReadonlyArray<DeferredToolSpec>,
  limit = 5
): ReadonlyArray<RankedDeferredTool> {
  const trimmed = query.trim().toLowerCase()
  if (trimmed.length === 0 || catalog.length === 0) {
    return catalog.slice(0, limit).map((tool) => ({ tool, score: 0, exactMatch: false }))
  }

  // Exact name match always short-circuits to top
  const exact = catalog.find((t) => t.name.toLowerCase() === trimmed)
  if (exact) {
    return [{ tool: exact, score: 1_000, exactMatch: true }]
  }

  const queryTokens = tokenizeToolText(trimmed)
  if (queryTokens.length === 0) return []

  const docTokens = catalog.map((tool) =>
    tokenizeToolText(`${tool.name} ${tool.name} ${tool.description} ${Object.keys(tool.parameters).join(" ")}`)
  )
  const avgDocLen =
    docTokens.reduce((acc, d) => acc + d.length, 0) / Math.max(1, docTokens.length)

  const docFreq = new Map<string, number>()
  for (const tokens of docTokens) {
    for (const uniq of new Set(tokens)) {
      docFreq.set(uniq, (docFreq.get(uniq) ?? 0) + 1)
    }
  }

  const N = catalog.length
  const k1 = 1.5
  const b = 0.75

  const ranked = catalog.map((tool, idx) => {
    const tokens = docTokens[idx]!
    const tf = new Map<string, number>()
    for (const tok of tokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1)
    }
    let bm25 = 0
    let overlap = 0
    for (const q of queryTokens) {
      const f = tf.get(q) ?? 0
      if (f > 0) {
        overlap += 1
        const df = docFreq.get(q) ?? 0
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
        bm25 += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (tokens.length / Math.max(1, avgDocLen)))))
      } else if (tool.name.toLowerCase().includes(q)) {
        overlap += 0.5
      }
    }
    return {
      tool,
      score: Math.max(0, bm25) + overlap,
      exactMatch: false
    }
  })

  return ranked
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
    .slice(0, Math.max(1, Math.min(20, limit)))
}
