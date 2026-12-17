/**
 * Adapted from anomalyco/opencode (packages/latex & packages/merman, MIT License).
 * Copyright (c) Anomaly
 * SPDX-License-Identifier: MIT
 *
 * Pure zero-dependency Unicode grapheme terminal display-cell width measurer.
 */

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*|[a-zA-Z\d]+(?:;[-a-zA-Z\d/#&.:=?%@~_]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g

const EMOJI_PRESENTATION_RE = /\p{Emoji_Presentation}/u
const EXTENDED_PICTOGRAPHIC_RE = /\p{Extended_Pictographic}/u

function isZeroWidthCodePoint(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x0300 && code <= 0x036f) ||
    (code >= 0x1ab0 && code <= 0x1aff) ||
    (code >= 0x1dc0 && code <= 0x1dff) ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x206f) ||
    (code >= 0x20d0 && code <= 0x20ff) ||
    (code >= 0xfe00 && code <= 0xfe0f) ||
    (code >= 0xfe20 && code <= 0xfe2f) ||
    code === 0xfeff
  )
}

function isFullwidthCodePoint(code: number): boolean {
  return (
    code >= 0x1100 &&
    (code <= 0x115f ||
      code === 0x2329 ||
      code === 0x232a ||
      (code >= 0x2e80 && code <= 0x3247 && code !== 0x303f) ||
      (code >= 0x3250 && code <= 0x4dbf) ||
      (code >= 0x4e00 && code <= 0xa4c6) ||
      (code >= 0xa960 && code <= 0xa97c) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6b) ||
      (code >= 0xff01 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f200 && code <= 0x1f251) ||
      (code >= 0x1f300 && code <= 0x1f64f) ||
      (code >= 0x1f680 && code <= 0x1f6ff) ||
      (code >= 0x1f900 && code <= 0x1faff) ||
      (code >= 0x20000 && code <= 0x3fffd))
  )
}

function measureGraphemeWidth(segment: string): number {
  if (segment.length === 0) return 0
  if (segment.length === 1) {
    const code = segment.charCodeAt(0)
    if (code >= 0x20 && code <= 0x7e) return 1
    if (isZeroWidthCodePoint(code)) return 0
    return isFullwidthCodePoint(code) ? 2 : 1
  }

  // Regional indicator flag pairs, ZWJ emoji sequences, or explicit emoji variation selector
  if (segment.includes("\u200d") || segment.includes("\u20e3")) return 2
  if (segment.includes("\ufe0e")) return 1
  if (segment.includes("\ufe0f") && EXTENDED_PICTOGRAPHIC_RE.test(segment)) return 2
  if (EMOJI_PRESENTATION_RE.test(segment)) return 2

  let width = 0
  for (const ch of segment) {
    const code = ch.codePointAt(0) ?? 0
    if (isZeroWidthCodePoint(code)) continue
    width = Math.max(width, isFullwidthCodePoint(code) ? 2 : 1)
  }
  return width
}

export function measureCellWidth(value: string): number {
  if (value.length === 0) return 0
  if (/^[\x20-\x7e]*$/.test(value)) return value.length
  const clean = value.includes("\u001b") || value.includes("\u009b") ? value.replace(ANSI_ESCAPE_RE, "") : value
  if (clean.length === 0) return 0
  let total = 0
  for (const { segment } of graphemeSegmenter.segment(clean)) {
    total += measureGraphemeWidth(segment)
  }
  return total
}
