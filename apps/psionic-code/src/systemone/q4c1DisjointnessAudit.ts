/**
 * Anti-LARP 6-Word Content N-Gram Disjointness Scanner (`CALE-13`) & Ch. 247 Blindness Firewall (`#15091`).
 * Scans BOTH donor/training prompts AND teacher response bodies against held-out evaluation prompts & reference solutions.
 */

export interface DonorCorpusTraceItem {
  readonly id: string
  readonly prompt: string
  readonly teacherResponse?: string | undefined
}

export interface HeldOutEvalSuiteItem {
  readonly id: string
  readonly prompt: string
  readonly referenceSolution?: string | undefined
}

export interface SixGramOverlapAuditReport {
  readonly passed: boolean
  readonly promptOverlaps: number
  readonly responseOverlaps: number
  readonly leaks: ReadonlyArray<{
    readonly donorId: string
    readonly evalId: string
    readonly field: "prompt" | "teacherResponse"
    readonly sixGram: string
  }>
}

const HEX64_NONZERO_LOWER_RE = /^(?!0{64}$)[0-9a-f]{64}$/
const CH247_FORBIDDEN_SPLIT_RE =
  /tb41[_./\-\s]*(?:confirm|vault)|tb2[_./\-\s]*vault10(?:[_./\-\s]*holdout)?/i

export function isNonZeroLowerHex64(value: unknown): value is string {
  return typeof value === "string" && HEX64_NONZERO_LOWER_RE.test(value)
}

export function extractSixWordContentShingles(text: string): ReadonlySet<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0)
  const out = new Set<string>()
  if (words.length < 6) return out
  for (let i = 0; i <= words.length - 6; i += 1) {
    out.add(
      `${words[i]} ${words[i + 1]} ${words[i + 2]} ${words[i + 3]} ${words[i + 4]} ${words[i + 5]}`
    )
  }
  return out
}

/**
 * Scans BOTH donor/training prompts AND teacher response bodies (`CALE-13`) for 6-word
 * content n-gram overlap against held-out eval prompts & reference solutions.
 */
export function auditPromptAndResponseSixGramDisjointness(
  donorTraces: ReadonlyArray<DonorCorpusTraceItem>,
  heldOutEvalSuite: ReadonlyArray<HeldOutEvalSuiteItem>
): SixGramOverlapAuditReport {
  const evalShingles = new Map<string, string>()
  for (const item of heldOutEvalSuite) {
    for (const s of extractSixWordContentShingles(item.prompt)) {
      if (!evalShingles.has(s)) evalShingles.set(s, item.id)
    }
    if (item.referenceSolution) {
      for (const s of extractSixWordContentShingles(item.referenceSolution)) {
        if (!evalShingles.has(s)) evalShingles.set(s, item.id)
      }
    }
  }

  let promptOverlaps = 0
  let responseOverlaps = 0
  const leaks: Array<{
    readonly donorId: string
    readonly evalId: string
    readonly field: "prompt" | "teacherResponse"
    readonly sixGram: string
  }> = []

  for (const donor of donorTraces) {
    for (const s of extractSixWordContentShingles(donor.prompt)) {
      const evalId = evalShingles.get(s)
      if (evalId !== undefined) {
        promptOverlaps += 1
        if (leaks.length < 16) leaks.push({ donorId: donor.id, evalId, field: "prompt", sixGram: s })
      }
    }
    if (donor.teacherResponse !== undefined) {
      for (const s of extractSixWordContentShingles(donor.teacherResponse)) {
        const evalId = evalShingles.get(s)
        if (evalId !== undefined) {
          responseOverlaps += 1
          if (leaks.length < 16) {
            leaks.push({ donorId: donor.id, evalId, field: "teacherResponse", sixGram: s })
          }
        }
      }
    }
  }

  return {
    passed: promptOverlaps === 0 && responseOverlaps === 0,
    promptOverlaps,
    responseOverlaps,
    leaks
  }
}

function decodePercentVariants(raw: string): ReadonlyArray<string> {
  const variants: Array<string> = [raw]
  if (!raw.includes("%")) return variants
  let cur = raw
  for (let pass = 0; pass < 4; pass += 1) {
    let next = cur
    try {
      next = decodeURIComponent(cur)
    } catch {
      next = cur.replace(/%([0-9A-Fa-f]{2})/g, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16))
      )
    }
    if (next === cur) break
    variants.push(next)
    cur = next
  }
  return variants
}

/**
 * Iteratively scans arbitrary nested metadata, split identifiers, paths, and replay frames
 * (with `WeakSet` cycle protection and multi-pass percent-decoding, zero depth cutoff)
 * for any `Ch. 247` confirm/vault split token BEFORE any filesystem read occurs.
 */
export function checkCh247Blindness(
  value: unknown,
  _legacyDepth: number = 0
): {
  readonly clean: boolean
  readonly offendingFragment?: string | undefined
} {
  const visited = new WeakSet<object>()
  const stack: Array<unknown> = [value]
  while (stack.length > 0) {
    const cur = stack.pop()
    if (cur === null || cur === undefined || typeof cur === "number" || typeof cur === "boolean") {
      continue
    }
    if (typeof cur === "string") {
      for (const candidate of decodePercentVariants(cur)) {
        const match = CH247_FORBIDDEN_SPLIT_RE.exec(candidate)
        if (match) return { clean: false, offendingFragment: match[0] }
      }
      continue
    }
    if (typeof cur === "object") {
      if (visited.has(cur)) continue
      visited.add(cur)
      if (Array.isArray(cur)) {
        for (let i = cur.length - 1; i >= 0; i -= 1) stack.push(cur[i])
      } else {
        for (const [k, v] of Object.entries(cur as Record<string, unknown>)) {
          stack.push(v)
          stack.push(k)
        }
      }
    }
  }
  return { clean: true }
}
