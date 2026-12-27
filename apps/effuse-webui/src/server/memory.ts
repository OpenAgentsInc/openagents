/**
 * OWUI-A10 Clean-Room Primitive: 4-Tier Path-Hierarchical Memory Neighborhood Recall (`_path_rank`)
 *
 * Separates memories by `scope` ("account" | "folder") and `kind` ("user" | "context")
 * organized under `/`-delimited paths, assembling bounded character budgets for:
 *   1. User Memory
 *   2. Folder Memory
 *   3. Path Neighborhood (exact -> child -> parent -> sibling via `pathRank`)
 *   4. Keyword/Token Context matches
 */
import type { MemoryItem } from "../shared/schemas.ts"

export interface MemoryRecallResult {
  readonly userMemories: ReadonlyArray<MemoryItem>
  readonly folderMemories: ReadonlyArray<MemoryItem>
  readonly neighborhoodMemories: ReadonlyArray<MemoryItem>
  readonly keywordMemories: ReadonlyArray<MemoryItem>
  readonly formattedContext: string
}

function splitSegments(p: string): ReadonlyArray<string> {
  return p
    .trim()
    .toLowerCase()
    .split("/")
    .filter((s) => s.length > 0)
}

/**
 * Ranks path closeness between a query path and a candidate memory path:
 * - 100: exact match
 * - 80: direct child / descendant
 * - 65: ancestor / parent
 * - 50: sibling (shared parent)
 * - 25 * commonPrefixDepth: partial prefix overlap
 * - 0: disjoint
 */
export function pathRank(queryPath: string, candidatePath: string): number {
  const q = splitSegments(queryPath)
  const c = splitSegments(candidatePath)
  if (q.length === 0 || c.length === 0) return 0
  let common = 0
  const minLen = Math.min(q.length, c.length)
  while (common < minLen && q[common] === c[common]) {
    common++
  }
  if (common === 0) return 0
  if (q.length === c.length && common === q.length) return 100
  if (common === q.length && c.length > q.length) return 80 - Math.min(10, c.length - q.length)
  if (common === c.length && q.length > c.length) return 65 - Math.min(10, q.length - c.length)
  if (q.length === c.length && common === q.length - 1) return 50
  return Math.min(45, common * 20)
}

function tokenizeQuery(query: string): ReadonlySet<string> {
  const normalized = query.normalize("NFKC").toLowerCase()
  const parts = normalized.split(/[^a-z0-9/_-]+/).filter((t) => t.length >= 2)
  return new Set(parts)
}

function takeWithinBudget(
  items: ReadonlyArray<MemoryItem>,
  seen: Set<string>,
  budgetChars: number
): Array<MemoryItem> {
  const out: Array<MemoryItem> = []
  let used = 0
  for (const item of items) {
    if (seen.has(item.id)) continue
    const lineLen = item.path.length + item.content.length + 6
    if (used + lineLen > budgetChars && out.length > 0) break
    seen.add(item.id)
    out.push(item)
    used += lineLen
  }
  return out
}

export function recallHierarchicalMemories(
  allMemories: ReadonlyArray<MemoryItem>,
  options: {
    readonly query: string
    readonly focusPath?: string | undefined
    readonly tierCharBudget?: number | undefined
  }
): MemoryRecallResult {
  const budget = options.tierCharBudget ?? 2_000
  const seen = new Set<string>()

  const userMemories = takeWithinBudget(
    allMemories.filter((m) => m.scope === "account" && m.kind === "user"),
    seen,
    budget
  )

  const folderMemories = takeWithinBudget(
    allMemories.filter((m) => m.scope === "folder"),
    seen,
    budget
  )

  const focusPath =
    options.focusPath ??
    (/(\/[a-zA-Z0-9._/-]+)/.exec(options.query)?.[1] ?? "/workspace")

  const neighborhoodRanked = allMemories
    .map((m) => ({ item: m, rank: pathRank(focusPath, m.path) }))
    .filter((entry) => entry.rank > 0)
    .sort((a, b) => b.rank - a.rank || b.item.updatedAtIso.localeCompare(a.item.updatedAtIso))
    .map((entry) => entry.item)

  const neighborhoodMemories = takeWithinBudget(neighborhoodRanked, seen, budget)

  const queryTokens = tokenizeQuery(options.query)
  const keywordRanked = allMemories
    .map((m) => {
      const hay = `${m.path} ${m.content}`.normalize("NFKC").toLowerCase()
      let score = 0
      for (const tok of queryTokens) {
        if (hay.includes(tok)) score += 1
      }
      return { item: m, score }
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item)

  const keywordMemories = takeWithinBudget(keywordRanked, seen, budget)

  const sections: Array<string> = []
  const formatTier = (title: string, rows: ReadonlyArray<MemoryItem>): void => {
    if (rows.length === 0) return
    sections.push(`## ${title}\n${rows.map((r) => `- [${r.path}] ${r.content}`).join("\n")}`)
  }
  formatTier("User Memory", userMemories)
  formatTier("Folder Memory", folderMemories)
  formatTier(`Neighborhood (${focusPath})`, neighborhoodMemories)
  formatTier("Related Context", keywordMemories)

  return {
    userMemories,
    folderMemories,
    neighborhoodMemories,
    keywordMemories,
    formattedContext: sections.join("\n\n")
  }
}
