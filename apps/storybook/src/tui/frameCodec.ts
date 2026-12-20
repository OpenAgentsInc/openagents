import type { CapturedFrame } from "@opentui/core"
import type { TuiCapturedFrame, TuiLine, TuiRgba, TuiSpan } from "@openagentsinc/ui"
import { rgbaToTuple } from "./workerTypes.ts"

const sameTuple = (a: TuiRgba, b: TuiRgba): boolean =>
  a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]

const isBlankLine = (line: TuiLine, defaultBg: TuiRgba): boolean =>
  line.spans.every((span) => {
    const bg = span.bg ?? defaultBg
    return span.text.trim().length === 0 && (sameTuple(bg, defaultBg) || bg[3] === 0) && ((span.attrs ?? 0) & 0xff) === 0
  })

export const encodeCapturedFrame = (
  raw: CapturedFrame,
  options?: {
    readonly defaultFg?: TuiRgba | undefined
    readonly defaultBg?: TuiRgba | undefined
    readonly trimBlankBottom?: boolean | undefined
  }
): TuiCapturedFrame => {
  const defaultFg: TuiRgba = options?.defaultFg ?? [242, 244, 248, 255]
  const defaultBg: TuiRgba = options?.defaultBg ?? [0, 0, 0, 255]

  const encodedLines: Array<TuiLine> = raw.lines.map((line) => {
    const merged: Array<TuiSpan> = []
    for (const span of line.spans) {
      const fg = rgbaToTuple(span.fg)
      const bg = rgbaToTuple(span.bg)
      const attrs = span.attributes & 0xff
      const hasCustomFg = !sameTuple(fg, defaultFg)
      const hasCustomBg = bg[3] > 0 && !sameTuple(bg, defaultBg)
      const prev = merged[merged.length - 1]
      const prevFg = prev?.fg ?? defaultFg
      const prevBg = prev?.bg ?? defaultBg
      const prevAttrs = prev?.attrs ?? 0

      if (
        prev !== undefined &&
        sameTuple(prevFg, hasCustomFg ? fg : defaultFg) &&
        sameTuple(prevBg, hasCustomBg ? bg : defaultBg) &&
        prevAttrs === attrs
      ) {
        merged[merged.length - 1] = {
          ...prev,
          text: prev.text + span.text
        }
      } else {
        const nextSpan: TuiSpan = {
          text: span.text,
          ...(hasCustomFg ? { fg } : {}),
          ...(hasCustomBg ? { bg } : {}),
          ...(attrs !== 0 ? { attrs } : {})
        }
        merged.push(nextSpan)
      }
    }

    // Trim trailing unstyled spaces on each row unless custom bg/inverse is active
    const last = merged[merged.length - 1]
    if (last !== undefined && last.bg === undefined && ((last.attrs ?? 0) & 32) === 0) {
      const trimmed = last.text.replace(/ +$/u, "")
      if (trimmed.length === 0 && merged.length === 1) {
        merged[0] = { ...last, text: " ".repeat(Math.min(raw.cols, last.text.length)) }
      } else if (trimmed !== last.text) {
        merged[merged.length - 1] = {
          ...last,
          text: trimmed + " ".repeat(Math.max(0, last.text.length - trimmed.length))
        }
      }
    }

    return { spans: merged }
  })

  if (options?.trimBlankBottom !== false) {
    while (encodedLines.length > 2 && isBlankLine(encodedLines[encodedLines.length - 1]!, defaultBg)) {
      encodedLines.pop()
    }
  }

  return {
    cols: raw.cols,
    rows: encodedLines.length,
    cursor: [raw.cursor[0], raw.cursor[1]],
    defaultFg,
    defaultBg,
    lines: encodedLines
  }
}
