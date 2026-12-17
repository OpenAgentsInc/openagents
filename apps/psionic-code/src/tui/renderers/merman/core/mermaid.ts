/**
 * Adapted from anomalyco/opencode (packages/merman, MIT License).
 * Copyright (c) Anomaly
 * SPDX-License-Identifier: MIT
 */

const HTML_NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  AMP: "&",
  lt: "<",
  LT: "<",
  gt: ">",
  GT: ">",
  quot: '"',
  QUOT: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  hellip: "…",
  rarr: "→",
  larr: "←",
  uarr: "↑",
  darr: "↓",
  harr: "↔",
  rArr: "⇒",
  lArr: "⇐",
  hArr: "⇔",
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  ne: "≠",
  equiv: "≡",
  approx: "≈",
  sim: "∼",
  plusmn: "±",
  times: "×",
  divide: "÷",
  minus: "−",
  infin: "∞",
  sum: "∑",
  prod: "∏",
  radic: "√",
  part: "∂",
  nabla: "∇",
  isin: "∈",
  notin: "∉",
  sub: "⊂",
  sup: "⊃",
  sube: "⊆",
  supe: "⊇",
  cap: "∩",
  cup: "∪",
  and: "∧",
  or: "∨",
  not: "¬",
  forall: "∀",
  exist: "∃",
  empty: "∅",
  deg: "°",
  micro: "µ",
  para: "¶",
  sect: "§",
  copy: "©",
  COPY: "©",
  reg: "®",
  REG: "®",
  trade: "™",
  TRADE: "™",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  num: "#",
  semi: ";",
  colon: ":",
  lpar: "(",
  rpar: ")",
  lsqb: "[",
  rsqb: "]",
  lcub: "{",
  rcub: "}",
  verbar: "|",
  bsol: "\\",
  sol: "/",
  ast: "*",
  plus: "+",
  equals: "=",
  commat: "@",
  excl: "!",
  quest: "?",
  percnt: "%",
  Hat: "^",
  lowbar: "_",
  grave: "`",
  tilde: "~"
}

const STRICT_HTML_ENTITY_RE = /&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]*));/g

export function decodeHtmlEntitiesStrict(value: string): string {
  if (!value.includes("&")) return value
  return value.replace(STRICT_HTML_ENTITY_RE, (full, decDigits?: string, hexDigits?: string, named?: string) => {
    if (decDigits !== undefined) {
      const cp = Number.parseInt(decDigits, 10)
      if (Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
        return String.fromCodePoint(cp)
      }
      return full
    }
    if (hexDigits !== undefined) {
      const cp = Number.parseInt(hexDigits, 16)
      if (Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff)) {
        return String.fromCodePoint(cp)
      }
      return full
    }
    if (named !== undefined && Object.prototype.hasOwnProperty.call(HTML_NAMED_ENTITIES, named)) {
      return HTML_NAMED_ENTITIES[named]!
    }
    return full
  })
}

export interface NumberedMermaidLine {
  readonly lineNumber: number
  readonly text: string
}

export function* numberedMermaidLines(content: string): Generator<NumberedMermaidLine> {
  const lines = content.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    yield { lineNumber: index + 1, text: lines[index]!.trim() }
  }
}

export function* meaningfulNumberedMermaidLines(content: string): Generator<NumberedMermaidLine> {
  for (const line of numberedMermaidLines(content)) {
    if (line.text && !line.text.startsWith("%%")) yield line
  }
}

export function firstMeaningfulMermaidLine(content: string): string | undefined {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line && !line.startsWith("%%")) return line
  }
  return undefined
}

export function stripMermaidQuotes(value: string): string {
  const trimmed = value.trim()
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return decodeMermaidText(trimmed.slice(1, -1))
  }
  return decodeMermaidText(trimmed)
}

export function decodeMermaidText(value: string): string {
  return decodeHtmlEntitiesStrict(value)
}
