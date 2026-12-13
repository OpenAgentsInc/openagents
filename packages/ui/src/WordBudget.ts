/**
 * Word budgets for Darklit primitives (docs/design/DESIGN-BIBLE.md §4.2).
 *
 * A slot that exceeds its budget still renders. In development the kit warns
 * once per slot and text, so the author sees the overrun where it happens.
 * Component stories check the same budgets in tests.
 */

/** Counts the words in a piece of visible text. Punctuation alone is not a word. */
export const countWords = (text: string): number =>
  text
    .trim()
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word)).length

/** True when `text` fits in `max` words. */
export const withinWordBudget = (text: string, max: number): boolean =>
  countWords(text) <= max

const warned = new Set<string>()

const shouldWarnWordBudget = (): boolean =>
  typeof process !== "undefined" &&
  (process.env?.["NODE_ENV"] === "test" || Boolean(process.env?.["VITEST"]))

/**
 * Warns once in test runs when a Darklit limit is exceeded.
 * Never logs to end-user browser consoles (dynamic user content such as
 * project names should not emit developer budget warnings in the browser).
 * Returns the message so tests can read it.
 */
export const warnDarklitLimit = (component: string, message: string): string => {
  const text = `[@openagentsinc/ui] ${component}: ${message}`
  if (shouldWarnWordBudget() && !warned.has(text)) {
    warned.add(text)
    console.warn(text)
  }
  return text
}

/**
 * Checks a slot against its word budget and warns in development when it is
 * over. Returns whether the text fits.
 */
export const checkWordBudget = (
  component: string,
  slot: string,
  text: string | undefined,
  max: number
): boolean => {
  if (text === undefined) return true
  const words = countWords(text)
  if (words <= max) return true
  warnDarklitLimit(
    component,
    `${slot} has ${words} words, the budget is ${max}: "${text}"`
  )
  return false
}
