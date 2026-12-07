/**
 * Status lines around a thread (docs/design/DESIGN-BIBLE.md, the transition
 * roadmap 4.5 and 4.9): a ring and at most three plain words. Hosts, model
 * servers and sandboxes report their own phase text, which names internal
 * parts. This module turns any such phase into the short line a person reads
 * and keeps the full text for the tooltip.
 */

export const STATUS_LINE_WORDS = 3

const ELLIPSIS = /…|\.{3,}/g

/** Symbols, digits, camelCase and internal names: text a person should not have to read. */
const MACHINE_SYMBOLS = /\d|[_/\\:&(){}<>=#@|~`]|[a-z][A-Z]/
const MACHINE_NAMES =
  /\b(qwen|psionic|ergo|inkling|dspark|mtp|acp|mcp|tbench|terminal-bench|programmatic|prefill\w*|gpu|vram|mmap|shards?|tensors?|kernels?|metal|cuda|hyper-connections?|weights)\b/i
const isMachineTalk = (text: string): boolean =>
  MACHINE_SYMBOLS.test(text) || MACHINE_NAMES.test(text)

const MODEL_LOAD = /\b(gpu|vram|mmap|shards?|tensors?|kernels?|hyper-connections?|weights)\b/i
const MODEL_NAME = /\b(model|qwen\w*|psionic|ergo|inkling)\b/i
const LOAD_VERB = /^(loading|packing|compiling|mapping|warming)\b/i
const START_VERB = /^(prefilling|preparing|booting|initiali[sz]ing|spawning|launching)\b/i
const GERUND = /^[a-z]+ing$/i

/** A phase with its trailing ellipsis and extra spaces removed. */
export const cleanStatusText = (raw: string): string =>
  raw.replace(ELLIPSIS, "").replace(/\s+/g, " ").trim()

/**
 * The line a person reads for a phase: at most three plain words, no ellipsis
 * and no internal names. `Preparing GPU weights…` reads `Loading model`, and
 * `Prefilling prompt…` reads `Starting`.
 */
export const plainStatusLine = (raw: string | null | undefined): string => {
  const clean = cleanStatusText(raw ?? "")
  if (clean.length === 0) return "Working"
  if (MODEL_LOAD.test(clean) || (LOAD_VERB.test(clean) && MODEL_NAME.test(clean))) {
    return "Loading model"
  }
  if (START_VERB.test(clean)) return "Starting"
  const words = clean.split(" ")
  if (words.length <= STATUS_LINE_WORDS && !isMachineTalk(clean)) return clean
  const first = words[0] ?? ""
  if (GERUND.test(first)) {
    return `${first.charAt(0).toUpperCase()}${first.slice(1).toLowerCase()}`
  }
  return "Working"
}

/**
 * The full text behind a status line, for a tooltip and for screen readers.
 * It is `undefined` when it would only repeat the line.
 */
export const statusLineDetail = (
  raw: string | null | undefined,
  detail?: string | null | undefined
): string | undefined => {
  const clean = cleanStatusText(raw ?? "")
  const extra = cleanStatusText(detail ?? "")
  const parts = [clean === plainStatusLine(raw) ? "" : clean, extra].filter(
    (part) => part.length > 0
  )
  return parts.length > 0 ? parts.join(" · ") : undefined
}
