// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path zero-eval declarative matcher & template renderer, #14448 Wave F1)
/**
 * Zero-`eval` Declarative Matcher & Strictly Escaped Template Renderer
 * (`packages/agent/src/q/fastpath/matcher.ts`, `FAST_PATH_RESPONSE_SPEC.md` §3.2 & §5.1).
 */
import type { QFastPathMatcher, QFastPathRenderSpec } from "@openagentsinc/shared/agent-q-fastpath.ts"
import { normalizeFastPathPrompt, type NormalizedFastPathInput } from "./normalizer.ts"

const matchAnchoredSlots = (
  tokens: ReadonlyArray<string>,
  slots: ReadonlyArray<{ readonly anyOf: ReadonlyArray<string>; readonly optional?: boolean | undefined }>
): boolean => {
  // Memoized DP over (slotIndex, tokenIndex) — strictly O(slots * tokens), zero backtracking blowup
  const sLen = slots.length
  const tLen = tokens.length
  const memo = new Map<number, boolean>()

  const dfs = (si: number, ti: number): boolean => {
    if (si === sLen) return ti === tLen
    const key = si * (tLen + 1) + ti
    const cached = memo.get(key)
    if (cached !== undefined) return cached

    const slot = slots[si]!
    let matched = false

    // Try matching one token (or multi-word phrase inside anyOf)
    if (ti < tLen) {
      for (const candidate of slot.anyOf) {
        const parts = candidate.trim().toLowerCase().split(/\s+/).filter(Boolean)
        if (parts.length === 0 || ti + parts.length > tLen) continue
        let eq = true
        for (let k = 0; k < parts.length; k++) {
          if (tokens[ti + k] !== parts[k]) {
            eq = false
            break
          }
        }
        if (eq && dfs(si + 1, ti + parts.length)) {
          matched = true
          break
        }
      }
    }

    // Try skipping if optional
    if (!matched && slot.optional === true) {
      matched = dfs(si + 1, ti)
    }

    memo.set(key, matched)
    return matched
  }

  return dfs(0, 0)
}

const matchIntentBag = (
  tokens: ReadonlyArray<string>,
  allOfGroups: ReadonlyArray<ReadonlyArray<string>>,
  allowedExtraWords: ReadonlyArray<string>,
  maxWords: number
): boolean => {
  if (tokens.length === 0 || tokens.length > maxWords) return false
  const tokenSet = new Set(tokens)

  const permittedVocab = new Set<string>()
  for (const extra of allowedExtraWords) {
    for (const part of extra.trim().toLowerCase().split(/\s+/)) {
      if (part.length > 0) permittedVocab.add(part)
    }
  }

  // Every required group must have at least one member present
  for (const group of allOfGroups) {
    let groupHit = false
    for (const member of group) {
      const parts = member.trim().toLowerCase().split(/\s+/).filter(Boolean)
      for (const p of parts) permittedVocab.add(p)
      if (parts.length === 1) {
        if (tokenSet.has(parts[0]!)) groupHit = true
      } else if (parts.length > 1) {
        for (let i = 0; i <= tokens.length - parts.length; i++) {
          let allEq = true
          for (let k = 0; k < parts.length; k++) {
            if (tokens[i + k] !== parts[k]) {
              allEq = false
              break
            }
          }
          if (allEq) {
            groupHit = true
            break
          }
        }
      }
    }
    if (!groupHit) return false
  }

  // Strict closed-world check: every token in the utterance must belong to required groups or allowedExtraWords
  for (const tok of tokens) {
    if (!permittedVocab.has(tok)) return false
  }
  return true
}

export const evaluateFastPathMatcher = (
  matcher: QFastPathMatcher,
  input: NormalizedFastPathInput
): boolean => {
  if (input.canonicalTokens.length === 0) return false

  switch (matcher.kind) {
    case "exact_phrases": {
      const effectiveInput =
        matcher.allowTypoTolerance === false
          ? normalizeFastPathPrompt(input.raw, { allowTypoTolerance: false })
          : input
      const normalizedSet = new Set(
        matcher.phrases.map((p) => normalizeFastPathPrompt(p, { allowTypoTolerance: false }).normalizedText)
      )
      return normalizedSet.has(effectiveInput.normalizedText)
    }
    case "anchored_slots":
      return matchAnchoredSlots(input.canonicalTokens, matcher.slots)
    case "intent_bag":
      return matchIntentBag(
        input.canonicalTokens,
        matcher.allOfGroups,
        matcher.allowedExtraWords,
        matcher.maxWords
      )
  }
}

/**
 * Deterministic Mustache-lite variable interpolation (`{{var}}`) with zero code evaluation.
 * Missing variables resolve to empty string or trigger `missingVars` reporting when needed.
 */
export const renderFastPathTemplate = (
  renderSpec: QFastPathRenderSpec,
  variables: Readonly<Record<string, string | number | boolean | undefined>>,
  rotationSeed: number
): { readonly text: string; readonly missingVariables: ReadonlyArray<string> } => {
  const variants = renderSpec.variants
  if (variants.length === 0) {
    return { text: "", missingVariables: [] }
  }
  const idx =
    renderSpec.rotation === "deterministic_cycle"
      ? Math.abs(rotationSeed) % variants.length
      : 0
  const template = variants[idx] ?? variants[0]!
  const missing: Array<string> = []
  const rendered = template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, key: string) => {
    const val = variables[key]
    if (val === undefined || val === null || String(val).length === 0) {
      if (!missing.includes(key)) missing.push(key)
      return ""
    }
    return String(val)
  })
  return { text: rendered.trim(), missingVariables: missing }
}
