import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"

/**
 * Bitflags matching `@opentui/core` `TextAttributes` (`attributes & 0xff`).
 */
export const TuiTextAttr = {
  NONE: 0,
  BOLD: 1,
  DIM: 2,
  ITALIC: 4,
  UNDERLINE: 8,
  BLINK: 16,
  INVERSE: 32,
  HIDDEN: 64,
  STRIKETHROUGH: 128
} as const

export const TuiRgbaSchema = Schema.Tuple([
  Schema.Number,
  Schema.Number,
  Schema.Number,
  Schema.Number
])
export type TuiRgba = typeof TuiRgbaSchema.Type

export const TuiSpanSchema = Schema.Struct({
  text: Schema.String,
  fg: Schema.optional(TuiRgbaSchema),
  bg: Schema.optional(TuiRgbaSchema),
  attrs: Schema.optional(Schema.Number),
  width: Schema.optional(Schema.Number),
  href: Schema.optional(Schema.String)
})
export type TuiSpan = typeof TuiSpanSchema.Type

export const TuiLineSchema = Schema.Struct({
  spans: Schema.Array(TuiSpanSchema)
})
export type TuiLine = typeof TuiLineSchema.Type

export const TuiCapturedFrameSchema = Schema.Struct({
  cols: Schema.Number,
  rows: Schema.Number,
  cursor: Schema.optional(Schema.Tuple([Schema.Number, Schema.Number])),
  defaultFg: Schema.optional(TuiRgbaSchema),
  defaultBg: Schema.optional(TuiRgbaSchema),
  lines: Schema.Array(TuiLineSchema)
})
export type TuiCapturedFrame = typeof TuiCapturedFrameSchema.Type

const DEFAULT_FG: TuiRgba = [242, 244, 248, 255]
const DEFAULT_BG: TuiRgba = [0, 0, 0, 255]

export const formatTuiRgbaCss = (rgba: TuiRgba | undefined): string | undefined => {
  if (rgba === undefined) return undefined
  const [r, g, b, a] = rgba
  if (a <= 0) return "transparent"
  if (a >= 255) return `rgb(${r}, ${g}, ${b})`
  return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`
}

const sameRgba = (a: TuiRgba, b: TuiRgba): boolean =>
  a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]

export const computeTuiSpanStyle = (
  span: TuiSpan,
  defaultFg: TuiRgba = DEFAULT_FG,
  defaultBg: TuiRgba = DEFAULT_BG
): string | undefined => {
  const attrs = (span.attrs ?? 0) & 0xff
  const inverse = (attrs & TuiTextAttr.INVERSE) !== 0
  const rawFg = span.fg ?? defaultFg
  const rawBg = span.bg ?? defaultBg
  const fg = inverse ? (rawBg[3] > 0 ? rawBg : defaultBg) : rawFg
  const bg = inverse ? rawFg : rawBg

  const parts: Array<string> = []
  if (!sameRgba(fg, defaultFg) || inverse) {
    const fgCss = formatTuiRgbaCss(fg)
    if (fgCss !== undefined) parts.push(`color:${fgCss}`)
  }
  if ((bg[3] > 0 && !sameRgba(bg, defaultBg)) || inverse) {
    const bgCss = formatTuiRgbaCss(bg)
    if (bgCss !== undefined && bgCss !== "transparent") {
      parts.push(`background-color:${bgCss}`)
    }
  }
  if ((attrs & TuiTextAttr.BOLD) !== 0) {
    parts.push("font-weight:600")
  }
  if ((attrs & TuiTextAttr.DIM) !== 0) {
    parts.push("opacity:0.62")
  }
  if ((attrs & TuiTextAttr.ITALIC) !== 0) {
    parts.push("font-style:italic")
  }
  const decorations: Array<string> = []
  if ((attrs & TuiTextAttr.UNDERLINE) !== 0) decorations.push("underline")
  if ((attrs & TuiTextAttr.STRIKETHROUGH) !== 0) decorations.push("line-through")
  if (decorations.length > 0) {
    parts.push(`text-decoration:${decorations.join(" ")}`)
  }
  if ((attrs & TuiTextAttr.HIDDEN) !== 0) {
    parts.push("visibility:hidden")
  }
  return parts.length > 0 ? parts.join(";") : undefined
}

const splitSpanAtCursor = (
  spans: ReadonlyArray<TuiSpan>,
  cursorCol: number
): ReadonlyArray<{ readonly span: TuiSpan; readonly isCursor: boolean }> => {
  if (cursorCol < 0) {
    return spans.map((span) => ({ span, isCursor: false }))
  }
  const result: Array<{ readonly span: TuiSpan; readonly isCursor: boolean }> = []
  let colOffset = 0
  let placed = false

  for (const span of spans) {
    const chars = Array.from(span.text)
    const spanLen = chars.length
    if (!placed && cursorCol >= colOffset && cursorCol < colOffset + spanLen) {
      const idx = cursorCol - colOffset
      const before = chars.slice(0, idx).join("")
      const at = chars[idx] ?? " "
      const after = chars.slice(idx + 1).join("")
      if (before.length > 0) {
        result.push({ span: { ...span, text: before }, isCursor: false })
      }
      result.push({ span: { ...span, text: at }, isCursor: true })
      if (after.length > 0) {
        result.push({ span: { ...span, text: after }, isCursor: false })
      }
      placed = true
    } else {
      result.push({ span, isCursor: false })
    }
    colOffset += spanLen
  }

  return result
}

export interface TuiKeyPayload {
  readonly key: string
  readonly code: string
  readonly ctrl: boolean
  readonly alt: boolean
  readonly shift: boolean
  readonly meta: boolean
}

export interface TuiRowClickPayload {
  readonly row: number
  readonly button: number
}

export interface TuiFrameViewOptions<Msg> {
  readonly frame: TuiCapturedFrame
  readonly title?: string | undefined
  readonly modeLabel?: string | undefined
  readonly themeLabel?: string | undefined
  readonly showHeader?: boolean | undefined
  readonly showCursor?: boolean | undefined
  readonly interactive?: boolean | undefined
  readonly focused?: boolean | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
  readonly onKeyDown?: ((payload: TuiKeyPayload) => Msg | undefined) | undefined
  readonly onFocusChange?: ((focused: boolean) => Msg | undefined) | undefined
  readonly onRowClick?: ((payload: TuiRowClickPayload) => Msg | undefined) | undefined
}

export const TuiFrameView = <Msg>(h: Html.H<Msg>, options: TuiFrameViewOptions<Msg>) => {
  const { frame } = options
  const defaultFg = frame.defaultFg ?? DEFAULT_FG
  const defaultBg = frame.defaultBg ?? DEFAULT_BG
  const showHeader = options.showHeader !== false
  const showCursor = options.showCursor === true
  const interactive = options.interactive === true
  const cursorCol = showCursor && frame.cursor ? frame.cursor[0] : -1
  const cursorRow = showCursor && frame.cursor ? frame.cursor[1] : -1

  const screenStyleParts: Array<string> = [`--oa-tui-cols:${frame.cols}`, `--oa-tui-rows:${frame.rows}`]
  const bgCss = formatTuiRgbaCss(defaultBg)
  const fgCss = formatTuiRgbaCss(defaultFg)
  if (bgCss !== undefined) screenStyleParts.push(`background-color:${bgCss}`)
  if (fgCss !== undefined) screenStyleParts.push(`color:${fgCss}`)

  let screenEl = h.pre
    .class("oa-tui-frame-screen")
    .attrs({
      "data-words": "skip",
      "data-testid": options.testId ? `${options.testId}-screen` : "oa-tui-frame-screen",
      "data-cols": String(frame.cols),
      "data-rows": String(frame.rows),
      "data-interactive": interactive ? "true" : undefined,
      "data-focused": options.focused ? "true" : undefined,
      tabindex: interactive ? "0" : undefined,
      role: interactive ? "application" : "region",
      "aria-label": options.title ?? "Terminal frame",
      style: screenStyleParts.join(";")
    })

  if (interactive && options.onKeyDown !== undefined) {
    const onKeyDown = options.onKeyDown
    screenEl = screenEl.on(
      "keydown",
      (ev) => {
        if (ev.composing) return undefined
        return onKeyDown({
          key: ev.key,
          code: ev.code,
          ctrl: ev.ctrl,
          alt: ev.alt,
          shift: ev.shift,
          meta: ev.meta
        })
      },
      { preventDefault: true }
    )
  }

  if (interactive && options.onFocusChange !== undefined) {
    const onFocusChange = options.onFocusChange
    screenEl = screenEl
      .on("focus", () => onFocusChange(true))
      .on("blur", () => onFocusChange(false))
  }

  const rows = frame.lines.map((line, rowIndex) => {
    const pieces =
      rowIndex === cursorRow ? splitSpanAtCursor(line.spans, cursorCol) : line.spans.map((span) => ({ span, isCursor: false }))

    let rowEl = h.span
      .class("oa-tui-frame-row")
      .attrs({ "data-row": String(rowIndex) })

    if (interactive && options.onRowClick !== undefined) {
      const onRowClick = options.onRowClick
      rowEl = rowEl.on("click", (ev) => onRowClick({ row: rowIndex, button: ev.button }))
    }

    return rowEl.children(
      ...pieces.map(({ span, isCursor }) => {
        const style = computeTuiSpanStyle(span, defaultFg, defaultBg)
        if (span.href) {
          return h.a
            .attrs({
              href: span.href,
              target: "_blank",
              rel: "noopener noreferrer",
              style
            })
            .class(isCursor ? "oa-tui-frame-cursor" : "")
            .children(span.text)
        }
        if (isCursor) {
          return h.span.class("oa-tui-frame-cursor").attrs({ style }).children(span.text)
        }
        return style !== undefined ? h.span.attrs({ style }).children(span.text) : span.text
      }),
      rowIndex < frame.lines.length - 1 ? "\n" : ""
    )
  })

  const dimsText = `${frame.cols}x${frame.rows}`

  return h.div
    .class(options.className ? `oa-tui-frame ${options.className}` : "oa-tui-frame")
    .attrs({
      "data-testid": options.testId ?? "oa-tui-frame",
      "data-focused": options.focused ? "true" : undefined
    })
    .children(
      showHeader
        ? h.div.class("oa-tui-frame-header").children(
            h.span.class("oa-tui-frame-title").children(options.title ?? "Terminal"),
            h.div
              .class("oa-tui-frame-meta")
              .attrs({ "data-words": "skip" })
              .children(
                options.themeLabel
                  ? h.span.class("oa-tui-frame-chip").children(options.themeLabel)
                  : null,
                h.span.class("oa-tui-frame-chip").children(dimsText),
                options.modeLabel
                  ? h.span
                      .class("oa-tui-frame-chip")
                      .attrs({ "data-live": options.modeLabel.toLowerCase().includes("live") ? "true" : undefined })
                      .children(options.modeLabel)
                  : null
              )
          )
        : null,
      screenEl.children(...rows)
    )
}

export const TuiFrameProps = Schema.Struct({
  frame: TuiCapturedFrameSchema,
  title: Schema.optional(Schema.String),
  modeLabel: Schema.optional(Schema.String),
  themeLabel: Schema.optional(Schema.String),
  showHeader: Schema.optional(Schema.Boolean),
  showCursor: Schema.optional(Schema.Boolean),
  interactive: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})
export type TuiFrameProps = typeof TuiFrameProps.Type

const TuiFrameModel = Schema.Struct({
  focused: Schema.Boolean,
  lastKey: Schema.NullOr(Schema.String)
})

const TuiFrameMessage = UiSchema.TaggedEnum({
  FocusChanged: { focused: Schema.Boolean },
  KeyPressed: {
    key: Schema.String,
    code: Schema.String,
    ctrl: Schema.Boolean,
    alt: Schema.Boolean,
    shift: Schema.Boolean,
    meta: Schema.Boolean
  },
  RowClicked: {
    row: Schema.Number,
    button: Schema.Number
  }
})

export const TuiFrameEvents = UiSchema.TaggedEnum({
  KeyInput: {
    key: Schema.String,
    code: Schema.String,
    ctrl: Schema.Boolean,
    alt: Schema.Boolean,
    shift: Schema.Boolean,
    meta: Schema.Boolean
  },
  RowClick: {
    row: Schema.Number,
    button: Schema.Number
  }
})
export type TuiFrameEvents = typeof TuiFrameEvents.Type

export const TuiFrame = Html.component({
  name: "TuiFrame",
  props: TuiFrameProps,
  model: TuiFrameModel,
  message: TuiFrameMessage,
  events: TuiFrameEvents,
  restore: false
}).make({
  init: () => ({ focused: false, lastKey: null }),
  update: {
    FocusChanged: ($, { focused }) => $.evolve({ focused }),
    KeyPressed: ($, payload) =>
      $.evolve({ lastKey: payload.key }).emit(TuiFrameEvents.KeyInput(payload)),
    RowClicked: ($, payload) => $.set($.model).emit(TuiFrameEvents.RowClick(payload))
  },
  view: (h, model) =>
    TuiFrameView(h, {
      frame: h.props.frame,
      title: h.props.title,
      modeLabel: h.props.modeLabel,
      themeLabel: h.props.themeLabel,
      showHeader: h.props.showHeader,
      showCursor: h.props.showCursor,
      interactive: h.props.interactive,
      focused: model.focused,
      testId: h.props.testId,
      onFocusChange: (focused) => TuiFrameMessage.FocusChanged({ focused }),
      onKeyDown: (payload) => TuiFrameMessage.KeyPressed(payload),
      onRowClick: (payload) => TuiFrameMessage.RowClicked(payload)
    })
})
