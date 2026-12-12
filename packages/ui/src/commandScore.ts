/**
 * Memoized fuzzy/abbreviation scoring engine ported from `dip/cmdk` (`cmdk@1.1.1`).
 *
 * Returns a score in `[0, 1]`: `1` for an exact continuous match, `0` for no match.
 * Favors contiguous runs, space/hyphen word-boundary jumps, punctuation word jumps,
 * exact case, and fewer skipped characters; tolerates adjacent transpositions with a
 * strong penalty.
 */

const SCORE_CONTINUE_MATCH = 1
const SCORE_SPACE_WORD_JUMP = 0.9
const SCORE_NON_SPACE_WORD_JUMP = 0.8
const SCORE_CHARACTER_JUMP = 0.17
const SCORE_TRANSPOSITION = 0.1

const PENALTY_SKIPPED = 0.999
const PENALTY_CASE_MISMATCH = 0.9999
const PENALTY_NOT_COMPLETE = 0.99

const IS_GAP_REGEXP = /[\\/_+.#"@[\]({&]/
const COUNT_GAPS_REGEXP = /[\\/_+.#"@[\]({&]/g
const IS_SPACE_REGEXP = /[\s-]/
const COUNT_SPACE_REGEXP = /[\s-]/g

function formatInput(input: string): string {
  return input.toLowerCase().replace(COUNT_SPACE_REGEXP, " ")
}

function commandScoreInner(
  target: string,
  abbreviation: string,
  lowerTarget: string,
  lowerAbbreviation: string,
  stringIndex: number,
  abbreviationIndex: number,
  memoizedResults: Map<string, number>
): number {
  if (abbreviationIndex === abbreviation.length) {
    if (stringIndex === target.length) {
      return SCORE_CONTINUE_MATCH
    }
    return PENALTY_NOT_COMPLETE
  }

  const memoizeKey = `${stringIndex},${abbreviationIndex}`
  const cached = memoizedResults.get(memoizeKey)
  if (cached !== undefined) {
    return cached
  }

  const abbreviationChar = lowerAbbreviation.charAt(abbreviationIndex)
  let index = lowerTarget.indexOf(abbreviationChar, stringIndex)
  let highScore = 0

  while (index >= 0) {
    let score = commandScoreInner(
      target,
      abbreviation,
      lowerTarget,
      lowerAbbreviation,
      index + 1,
      abbreviationIndex + 1,
      memoizedResults
    )

    if (score > highScore) {
      if (index === stringIndex) {
        score *= SCORE_CONTINUE_MATCH
      } else if (IS_GAP_REGEXP.test(target.charAt(index - 1))) {
        score *= SCORE_NON_SPACE_WORD_JUMP
        const wordBreaks = target.slice(stringIndex, index - 1).match(COUNT_GAPS_REGEXP)
        if (wordBreaks && stringIndex > 0) {
          score *= Math.pow(PENALTY_SKIPPED, wordBreaks.length)
        }
      } else if (IS_SPACE_REGEXP.test(target.charAt(index - 1))) {
        score *= SCORE_SPACE_WORD_JUMP
        const spaceBreaks = target.slice(stringIndex, index - 1).match(COUNT_SPACE_REGEXP)
        if (spaceBreaks && stringIndex > 0) {
          score *= Math.pow(PENALTY_SKIPPED, spaceBreaks.length)
        }
      } else {
        score *= SCORE_CHARACTER_JUMP
        if (stringIndex > 0) {
          score *= Math.pow(PENALTY_SKIPPED, index - stringIndex)
        }
      }

      if (target.charAt(index) !== abbreviation.charAt(abbreviationIndex)) {
        score *= PENALTY_CASE_MISMATCH
      }
    }

    if (
      (score < SCORE_TRANSPOSITION &&
        lowerTarget.charAt(index - 1) === lowerAbbreviation.charAt(abbreviationIndex + 1)) ||
      (lowerAbbreviation.charAt(abbreviationIndex + 1) === lowerAbbreviation.charAt(abbreviationIndex) &&
        lowerTarget.charAt(index - 1) !== lowerAbbreviation.charAt(abbreviationIndex))
    ) {
      const transposedScore = commandScoreInner(
        target,
        abbreviation,
        lowerTarget,
        lowerAbbreviation,
        index + 1,
        abbreviationIndex + 2,
        memoizedResults
      )

      if (transposedScore * SCORE_TRANSPOSITION > score) {
        score = transposedScore * SCORE_TRANSPOSITION
      }
    }

    if (score > highScore) {
      highScore = score
    }

    index = lowerTarget.indexOf(abbreviationChar, index + 1)
  }

  memoizedResults.set(memoizeKey, highScore)
  return highScore
}

/**
 * Scores how well `query` matches `value` (plus optional `keywords` aliases).
 * Returns a number in `[0, 1]`, where `0` means no match and `1` is an exact match.
 */
export const commandScore = (
  value: string,
  query: string,
  keywords?: ReadonlyArray<string> | undefined
): number => {
  const trimmedValue = value.trim()
  const trimmedQuery = query.trim()
  if (trimmedQuery.length === 0) {
    return trimmedValue.length > 0 || (keywords !== undefined && keywords.some((k) => k.trim().length > 0))
      ? 1
      : 0
  }

  const trimmedAliases =
    keywords !== undefined && keywords.length > 0
      ? keywords.map((k) => k.trim()).filter((k) => k.length > 0)
      : []

  const combined =
    trimmedAliases.length > 0
      ? trimmedValue.length > 0
        ? `${trimmedValue} ${trimmedAliases.join(" ")}`
        : trimmedAliases.join(" ")
      : trimmedValue

  if (combined.length === 0) return 0

  return commandScoreInner(
    combined,
    trimmedQuery,
    formatInput(combined),
    formatInput(trimmedQuery),
    0,
    0,
    new Map<string, number>()
  )
}

export type CommandFilter = (
  value: string,
  search: string,
  keywords?: ReadonlyArray<string> | undefined
) => number

/**
 * Default command filter matching `cmdk`'s `defaultFilter` signature.
 */
export const defaultCommandFilter: CommandFilter = (value, search, keywords) =>
  commandScore(value, search, keywords)
