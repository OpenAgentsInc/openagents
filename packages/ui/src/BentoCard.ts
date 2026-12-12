import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"
import { RingGlyph, type RingGlyphOptions } from "./RingGlyph.ts"
import type { UiSlot } from "./types.ts"
import { checkWordBudget } from "./WordBudget.ts"

/**
 * Darklit Bento card and composable visual stage primitives
 * (inspired by asymmetric bento mosaics, built on Darklit v2 tokens:
 * `#000000` void, surface tiers, 1px hairlines, 8/12/20px radii, zero shadows).
 */

export type BentoCardTone = "surface-1" | "surface-0" | "void"
export type BentoMediaPosition = "top" | "bottom" | "inset"
export type BentoCardAlign = "start" | "center"
export type BentoCardPadding = "compact" | "default" | "spacious"
export type BentoCardCorners =
  | "default"
  | "tl"
  | "tr"
  | "bl"
  | "br"
  | "left"
  | "right"
  | "top"
  | "bottom"
  | "all"

export type BentoColSpan = 1 | 2 | 3 | 4 | 6
export type BentoRowSpan = 1 | 2
export type BentoTone = "ok" | "alert" | "info" | "warn"

export interface BentoCardMetric {
  /** Tabular primary value, e.g. `14 ms` or `99.98%`. */
  readonly value: string
  /** Optional delta or qualifier, e.g. `-18%` or `p95`. */
  readonly delta?: string | undefined
  readonly tone?: BentoTone | undefined
}

export interface BentoCardAction<Msg> {
  /** At most 3 words: `Inspect`, `Open logs`, `View API`. */
  readonly label: string
  readonly href?: string | undefined
  readonly onPress?: Msg | undefined
  readonly testId?: string | undefined
}

export interface BentoCardOptions<Msg, R = never> {
  readonly key?: string | undefined
  /** Card title. At most 4 words. */
  readonly title?: string | undefined
  /** Optional muted category label above the title. At most 4 words, never uppercase. */
  readonly eyebrow?: string | undefined
  /** Optional concise supporting line. At most 16 words. */
  readonly summary?: string | undefined
  /** Optional 16px outline icon beside the eyebrow or title. */
  readonly icon?: IconName | undefined
  /** Optional Darklit status ring beside the eyebrow or title. */
  readonly ring?: RingGlyphOptions | undefined
  /** Optional tabular metric block. */
  readonly metric?: BentoCardMetric | undefined
  /** Optional single subtle action link or button. */
  readonly action?: BentoCardAction<Msg> | undefined
  /** Optional visual preview stage (code window, device frame, sparkline, cluster, feed, image). */
  readonly media?: UiSlot<Msg, R> | undefined
  /** Places the media stage above copy, below copy, or full-bleed inside the card. */
  readonly mediaPosition?: BentoMediaPosition | undefined
  /** Copy alignment inside the card header. */
  readonly align?: BentoCardAlign | undefined
  /** Surface tier. Defaults to `surface-1`. */
  readonly tone?: BentoCardTone | undefined
  /** Outer mosaic corner rounding (`20px` outer corners, `8px` inner seams). */
  readonly corners?: BentoCardCorners | undefined
  /** Desktop column span when placed inside `BentoGrid`. */
  readonly colSpan?: BentoColSpan | undefined
  /** Desktop row span when placed inside `BentoGrid`. */
  readonly rowSpan?: BentoRowSpan | undefined
  /** Interior padding density. Defaults to `default`. */
  readonly padding?: BentoCardPadding | undefined
  /** Highlight hover border and surface when clickable. */
  readonly interactive?: boolean | undefined
  /** Selected visual emphasis using strong hairline. */
  readonly selected?: boolean | undefined
  /** Makes the whole card trigger a message on click. */
  readonly onPress?: Msg | undefined
  /** Makes the whole card navigate to a URL. */
  readonly href?: string | undefined
  /** Optional footer row below content. */
  readonly footer?: UiSlot<Msg, R> | undefined
  /** Optional custom body children below the header. */
  readonly children?: UiSlot<Msg, R> | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

export const BENTO_EYEBROW_WORDS = 4
export const BENTO_TITLE_WORDS = 4
export const BENTO_SUMMARY_WORDS = 16
export const BENTO_ACTION_WORDS = 3

export const BentoCard = <Msg, R = never>(h: Html.H<Msg>, options: BentoCardOptions<Msg, R>) => {
  checkWordBudget("BentoCard", "eyebrow", options.eyebrow, BENTO_EYEBROW_WORDS)
  checkWordBudget("BentoCard", "title", options.title, BENTO_TITLE_WORDS)
  checkWordBudget("BentoCard", "summary", options.summary, BENTO_SUMMARY_WORDS)
  checkWordBudget("BentoCard", "action", options.action?.label, BENTO_ACTION_WORDS)

  const tone: BentoCardTone = options.tone ?? "surface-1"
  const mediaPosition: BentoMediaPosition = options.mediaPosition ?? "bottom"
  const align: BentoCardAlign = options.align ?? "start"
  const padding: BentoCardPadding = options.padding ?? "default"
  const corners: BentoCardCorners = options.corners ?? "default"
  const interactive = options.interactive === true || options.onPress !== undefined || options.href !== undefined

  const hasHeaderMeta = options.ring !== undefined || options.icon !== undefined || options.eyebrow !== undefined
  const hasCopy =
    hasHeaderMeta ||
    options.title !== undefined ||
    options.summary !== undefined ||
    options.metric !== undefined ||
    options.action !== undefined

  const actionNode = options.action !== undefined
    ? options.action.href !== undefined
      ? h.a
        .class("oa-bento-card-action")
        .attrs({
          href: options.action.href,
          "data-testid": options.action.testId
        })
        .children(
          h.span(options.action.label),
          Icon(h, { name: "arrow-up-right", size: 14 })
        )
      : (() => {
        const btn = h.button
          .class("oa-bento-card-action")
          .attrs({
            type: "button",
            "data-testid": options.action.testId
          })
          .children(
            h.span(options.action.label),
            Icon(h, { name: "chevron-right", size: 14 })
          )
        return options.action.onPress !== undefined ? btn.on("click", options.action.onPress) : btn
      })()
    : null

  const copyNode = hasCopy
    ? h.div.class("oa-bento-card-body").children(
      hasHeaderMeta
        ? h.div.class("oa-bento-card-meta").children(
          options.ring !== undefined ? RingGlyph(h, options.ring) : null,
          options.icon !== undefined ? Icon(h, { name: options.icon, size: 16, className: "oa-bento-card-icon" }) : null,
          options.eyebrow !== undefined ? h.span.class("oa-bento-card-eyebrow").children(options.eyebrow) : null
        )
        : null,
      options.title !== undefined ? h.h3.class("oa-bento-card-title").children(options.title) : null,
      options.metric !== undefined
        ? h.div.class("oa-bento-card-metric").children(
          h.span.class("oa-bento-card-metric-value").children(options.metric.value),
          options.metric.delta !== undefined
            ? h.span
              .class("oa-bento-card-metric-delta")
              .attrs({ "data-tone": options.metric.tone })
              .children(options.metric.delta)
            : null
        )
        : null,
      options.summary !== undefined ? h.p.class("oa-bento-card-summary").children(options.summary) : null,
      actionNode
    )
    : null

  const mediaNode = options.media !== undefined && options.media !== null
    ? h.div.class("oa-bento-card-media").attrs({ "data-position": mediaPosition }).children(options.media)
    : null

  const contentChildren: Array<UiSlot<Msg, R>> =
    mediaPosition === "top"
      ? [mediaNode, copyNode, options.children ?? null]
      : [copyNode, mediaNode, options.children ?? null]

  if (options.footer !== undefined && options.footer !== null) {
    contentChildren.push(h.div.class("oa-bento-card-footer").children(options.footer))
  }

  const attrs = {
    "data-tone": tone,
    "data-media-position": mediaNode !== null ? mediaPosition : undefined,
    "data-align": align,
    "data-padding": padding,
    "data-corners": corners !== "default" ? corners : undefined,
    "data-col-span": options.colSpan !== undefined ? String(options.colSpan) : undefined,
    "data-row-span": options.rowSpan !== undefined ? String(options.rowSpan) : undefined,
    "data-interactive": interactive ? "true" : undefined,
    "data-selected": options.selected ? "true" : undefined,
    "data-testid": options.testId
  }

  const className = options.className ? `oa-bento-card ${options.className}` : "oa-bento-card"

  if (options.href !== undefined) {
    const link = h.a
      .class(className)
      .attrs({ ...attrs, href: options.href })
      .children(...contentChildren)
    return options.key !== undefined ? link.key(options.key) : link
  }

  if (options.onPress !== undefined) {
    const button = h.button
      .class(className)
      .attrs({ ...attrs, type: "button", "aria-pressed": options.selected ? "true" : undefined })
      .on("click", options.onPress)
      .children(...contentChildren)
    return options.key !== undefined ? button.key(options.key) : button
  }

  const article = h.article
    .class(className)
    .attrs(attrs)
    .children(...contentChildren)
  return options.key !== undefined ? article.key(options.key) : article
}

// ---------------------------------------------------------------------------
// Composable Darklit Bento Visual Stage Primitives
// ---------------------------------------------------------------------------

export interface BentoCodeWindowTab {
  readonly name: string
  readonly active?: boolean | undefined
}

export interface BentoCodeWindowOptions {
  /** File tabs rendered across the top rail of the frame. */
  readonly tabs: ReadonlyArray<BentoCodeWindowTab>
  /** Code lines shown inside the window. */
  readonly lines: ReadonlyArray<string>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Framed dark code window for bento API/developer cards.
 * Uses `--text-code` strictly inside the code surface, with 1px hairlines and no shadow.
 */
export const BentoCodeWindow = <Msg>(h: Html.H<Msg>, options: BentoCodeWindowOptions) =>
  h.div
    .class(options.className ? `oa-bento-code-window ${options.className}` : "oa-bento-code-window")
    .attrs({ "data-testid": options.testId, "data-words": "skip" })
    .children(
      h.div.class("oa-bento-code-tabs").children(
        ...options.tabs.map((tab, index) =>
          h.span
            .key(`tab-${index}`)
            .class("oa-bento-code-tab")
            .attrs({ "data-active": tab.active ? "true" : undefined })
            .children(tab.name)
        )
      ),
      h.pre.class("oa-bento-code-pre").children(
        h.code.class("oa-bento-code-body").children(
          ...options.lines.map((line, index) =>
            h.span.key(`line-${index}`).class("oa-bento-code-line").children(
              h.span.class("oa-bento-code-num").attrs({ "aria-hidden": "true" }).children(String(index + 1)),
              h.span.class("oa-bento-code-text").children(line)
            )
          )
        )
      )
    )

export interface BentoDeviceRow {
  readonly label: string
  readonly value: string
  readonly ring?: RingGlyphOptions | undefined
}

export interface BentoDeviceFrameOptions {
  /** Top bar label inside the vertical viewport frame. */
  readonly header: string
  /** Optional status ring in the top bar. */
  readonly ring?: RingGlyphOptions | undefined
  /** Rows displayed inside the vertical frame. */
  readonly rows: ReadonlyArray<BentoDeviceRow>
  /** Optional prompt placeholder bar at the bottom of the frame. */
  readonly footerLabel?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Tall vertical mobile viewport frame for bento cards (e.g. left column of a 3-column bento).
 */
export const BentoDeviceFrame = <Msg>(h: Html.H<Msg>, options: BentoDeviceFrameOptions) =>
  h.div
    .class(options.className ? `oa-bento-device ${options.className}` : "oa-bento-device")
    .attrs({ "data-testid": options.testId, "data-words": "skip" })
    .children(
      h.div.class("oa-bento-device-bezel").children(
        h.div.class("oa-bento-device-notch").attrs({ "aria-hidden": "true" }),
        h.div.class("oa-bento-device-bar").children(
          RingGlyph(h, options.ring ?? { state: "working" }),
          h.span.class("oa-bento-device-header").children(options.header)
        ),
        h.ul.class("oa-bento-device-rows").children(
          ...options.rows.map((row, index) =>
            h.li.key(`row-${index}`).class("oa-bento-device-row").children(
              RingGlyph(h, row.ring ?? { state: "idle" }),
              h.span.class("oa-bento-device-label").children(row.label),
              h.span.class("oa-bento-device-value").children(row.value)
            )
          )
        ),
        options.footerLabel !== undefined
          ? h.div.class("oa-bento-device-composer").children(
            h.span.class("oa-bento-device-placeholder").children(options.footerLabel),
            Icon(h, { name: "arrow-up", size: 14 })
          )
          : null
      )
    )

export interface BentoMetricSparkOptions {
  /** Normalized data points (0..100) rendered as a crisp hairline stroke curve or bars. */
  readonly points: ReadonlyArray<number>
  /** Visual style: `line` stroke or vertical `bars`. Defaults to `line`. */
  readonly kind?: "line" | "bars" | undefined
  /** Optional semantic accent on the active stroke or terminal dot. */
  readonly tone?: BentoTone | undefined
  /** Optional compact axis labels. */
  readonly labels?: ReadonlyArray<string> | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

const buildSparkPath = (points: ReadonlyArray<number>, width: number, height: number, pad: number): string => {
  if (points.length === 0) return ""
  const innerW = width - pad * 2
  const innerH = height - pad * 2
  const max = Math.max(...points, 1)
  const min = Math.min(...points, 0)
  const range = Math.max(max - min, 1)
  return points
    .map((value, idx) => {
      const x = points.length === 1 ? width / 2 : pad + (idx / (points.length - 1)) * innerW
      const y = pad + innerH - ((value - min) / range) * innerH
      return `${idx === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`
    })
    .join(" ")
}

/**
 * Minimal stroke sparkline or hairline bar meter for performance and telemetry bento cards.
 */
export const BentoMetricSpark = <Msg>(h: Html.H<Msg>, options: BentoMetricSparkOptions) => {
  const kind = options.kind ?? "line"
  const width = 260
  const height = 84
  const pad = 8
  const points = options.points.length > 0 ? options.points : [24, 38, 34, 58, 66, 82, 92]
  const max = Math.max(...points, 1)
  const min = Math.min(...points, 0)
  const range = Math.max(max - min, 1)
  const lastVal = points[points.length - 1] ?? 0
  const lastX = points.length === 1 ? width / 2 : width - pad
  const lastY = pad + (height - pad * 2) - ((lastVal - min) / range) * (height - pad * 2)

  return h.div
    .class(options.className ? `oa-bento-spark ${options.className}` : "oa-bento-spark")
    .attrs({ "data-tone": options.tone, "data-testid": options.testId, "data-words": "skip" })
    .children(
      kind === "bars"
        ? h.div.class("oa-bento-spark-bars").attrs({ "aria-hidden": "true" }).children(
          ...points.map((value, index) => {
            const pct = Math.max(12, Math.min(100, Math.round((value / max) * 100)))
            const isPeak = index === points.length - 1
            return h.span
              .key(`bar-${index}`)
              .class("oa-bento-spark-bar")
              .attrs({ "data-peak": isPeak ? "true" : undefined })
              .style({ height: `${pct}%` })
          })
        )
        : h.svg
          .class("oa-bento-spark-svg")
          .attrs({
            viewBox: `0 0 ${width} ${height}`,
            fill: "none",
            "aria-hidden": "true"
          })
          .children(
            h.line.class("oa-bento-spark-grid").attrs({ x1: String(pad), y1: String(height / 2), x2: String(width - pad), y2: String(height / 2) }),
            h.line.class("oa-bento-spark-grid").attrs({ x1: String(pad), y1: String(height - pad), x2: String(width - pad), y2: String(height - pad) }),
            h.path.class("oa-bento-spark-line").attrs({ d: buildSparkPath(points, width, height, pad) }),
            h.circle.class("oa-bento-spark-dot").attrs({ cx: lastX.toFixed(1), cy: lastY.toFixed(1), r: "3.5" })
          ),
      options.labels !== undefined && options.labels.length > 0
        ? h.div.class("oa-bento-spark-labels").children(
          ...options.labels.map((label, index) =>
            h.span.key(`lbl-${index}`).class("oa-bento-spark-label").children(label)
          )
        )
        : null
    )
}

export interface BentoNodeItem {
  readonly label: string
  readonly icon?: IconName | undefined
  readonly ring?: RingGlyphOptions | undefined
}

export interface BentoNodeClusterOptions {
  /** Center hub icon. Defaults to `openagents`. */
  readonly centerIcon?: IconName | undefined
  /** Satellite nodes placed around the concentric rings (up to 6). */
  readonly nodes: ReadonlyArray<BentoNodeItem>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Concentric hairline ring and node cluster for security, integrations, or network bento cards.
 */
export const BentoNodeCluster = <Msg>(h: Html.H<Msg>, options: BentoNodeClusterOptions) => {
  const nodes = options.nodes.slice(0, 6)
  return h.div
    .class(options.className ? `oa-bento-cluster ${options.className}` : "oa-bento-cluster")
    .attrs({ "data-testid": options.testId, "data-words": "skip" })
    .children(
      h.div.class("oa-bento-cluster-orbit").attrs({ "data-orbit": "outer", "aria-hidden": "true" }),
      h.div.class("oa-bento-cluster-orbit").attrs({ "data-orbit": "inner", "aria-hidden": "true" }),
      h.div.class("oa-bento-cluster-hub").children(
        Icon(h, { name: options.centerIcon ?? "openagents", size: 20 })
      ),
      h.ul.class("oa-bento-cluster-nodes").children(
        ...nodes.map((node, index) =>
          h.li
            .key(`node-${index}`)
            .class("oa-bento-cluster-node")
            .attrs({ "data-slot": String(index) })
            .children(
              node.ring !== undefined
                ? RingGlyph(h, node.ring)
                : node.icon !== undefined
                  ? Icon(h, { name: node.icon, size: 14 })
                  : RingGlyph(h, { state: "idle" }),
              h.span.class("oa-bento-cluster-label").children(node.label)
            )
        )
      )
    )
}

export interface BentoFeedItem {
  readonly label: string
  readonly detail: string
  readonly meta?: string | undefined
  readonly ring?: RingGlyphOptions | undefined
}

export interface BentoFeedPreviewOptions {
  /** Compact feed rows rendered inside a framed surface. */
  readonly items: ReadonlyArray<BentoFeedItem>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Compact hairline-divided feed preview for release, deploy, and activity bento cards.
 */
export const BentoFeedPreview = <Msg>(h: Html.H<Msg>, options: BentoFeedPreviewOptions) =>
  h.ul
    .class(options.className ? `oa-bento-feed ${options.className}` : "oa-bento-feed")
    .attrs({ "data-testid": options.testId, "data-words": "skip" })
    .children(
      ...options.items.map((item, index) =>
        h.li.key(`feed-${index}`).class("oa-bento-feed-item").children(
          RingGlyph(h, item.ring ?? { state: "idle" }),
          h.span.class("oa-bento-feed-pair").children(
            h.span.class("oa-bento-feed-label").children(item.label),
            h.span.class("oa-bento-feed-detail").children(item.detail)
          ),
          item.meta !== undefined
            ? h.span.class("oa-bento-feed-meta").children(item.meta)
            : null
        )
      )
    )
