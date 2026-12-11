/**
 * Read-only editorial article layout derived from `DocPage` (`@openagentsinc/ui/docs`).
 *
 * Uses a spacious 3-column reading grid (quiet left back-link rail, centered
 * 640px editorial column, empty right breathing room) with a minimal top bar
 * (date + optional Share action), display title, optional hero visual, airy
 * prose/bullets, and hairline data tables.
 */
import type { Html } from "effect/ui/html"
import { Icon } from "../Icon.ts"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import type { UiSlot } from "../types.ts"

export interface BlogPageOptions<Msg, R = never> {
  readonly title: string
  readonly lead?: string | undefined
  readonly category?: string | undefined
  readonly ring?: RingGlyphOptions | undefined
  readonly date?: string | undefined
  readonly author?: string | undefined
  readonly readingTime?: string | undefined
  readonly backHref?: string | undefined
  readonly backLabel?: string | undefined
  readonly onShare?: Msg | undefined
  readonly shareLabel?: string | undefined
  readonly shared?: boolean | undefined
  readonly header?: UiSlot<Msg, R> | undefined
  readonly hero?: UiSlot<Msg, R> | undefined
  readonly footer?: UiSlot<Msg, R> | undefined
  readonly testId?: string | undefined
  readonly children: UiSlot<Msg, R>
}

export const BlogPage = <Msg, R = never>(h: Html.H<Msg>, options: BlogPageOptions<Msg, R>) => {
  const metaItems: Array<UiSlot<Msg, R>> = []
  if (options.category !== undefined && options.category.length > 0) {
    metaItems.push(
      h.span.class("oa-blog-category").children(
        options.ring !== undefined ? RingGlyph(h, { ...options.ring, size: 10 }) : null,
        h.span(options.category)
      )
    )
  }
  if (options.date !== undefined && options.date.length > 0) {
    metaItems.push(h.time.class("oa-blog-meta-item").children(options.date))
  }
  if (options.author !== undefined && options.author.length > 0) {
    metaItems.push(h.span.class("oa-blog-meta-item").children(options.author))
  }
  if (options.readingTime !== undefined && options.readingTime.length > 0) {
    metaItems.push(h.span.class("oa-blog-meta-item").children(options.readingTime))
  }

  const shareButton =
    options.onShare !== undefined
      ? h.button
          .class("oa-blog-share")
          .attrs({
            type: "button",
            "data-shared": options.shared === true ? "true" : undefined,
            "data-testid": "blog-share-button"
          })
          .on("click", options.onShare)
          .children(
            Icon(h, { name: options.shared === true ? "check" : "copy", size: 14 }),
            options.shareLabel !== undefined ? h.span(options.shareLabel) : null
          )
      : null

  const hasMetaBar = metaItems.length > 0 || shareButton !== null

  return h.div
    .class("oa-doc-page oa-blog-page")
    .attrs({ "data-testid": options.testId ?? "blog-page" })
    .children(
      options.header !== undefined ? options.header : null,
      h.div.class("oa-blog-shell").children(
        h.aside.class("oa-blog-rail").children(
          options.backHref !== undefined
            ? h.a
                .class("oa-blog-back")
                .attrs({ href: options.backHref, "data-testid": "blog-back-link" })
                .children(
                  Icon(h, { name: "chevron-left", size: 14 }),
                  h.span(options.backLabel ?? "Blog")
                )
            : null
        ),
        h.article.class("oa-blog-column").children(
          h.header.class("oa-blog-header").children(
            hasMetaBar
              ? h.div.class("oa-blog-meta-bar").children(
                  h.div.class("oa-blog-meta").attrs({ "data-testid": "blog-meta" }).children(...metaItems),
                  shareButton
                )
              : null,
            h.h1
              .class("oa-doc-title oa-blog-title")
              .attrs({ "data-testid": "blog-title" })
              .children(options.title),
            options.lead !== undefined && options.lead.length > 0
              ? h.p.class("oa-blog-lead").attrs({ "data-testid": "blog-lead" }).children(options.lead)
              : null
          ),
          options.hero !== undefined ? h.div.class("oa-blog-hero").children(options.hero) : null,
          h.div
            .class("oa-doc-content oa-blog-content")
            .attrs({ "data-static": "true", "data-testid": "blog-content" })
            .children(options.children)
        ),
        h.div.class("oa-blog-spacer").attrs({ "aria-hidden": "true" })
      ),
      options.footer !== undefined ? options.footer : null
    )
}

export interface BlogFigureOptions<Msg, R = never> {
  readonly caption?: string | undefined
  readonly testId?: string | undefined
  readonly children: UiSlot<Msg, R>
}

/** Framed editorial diagram or media block with an optional quiet caption below. */
export const BlogFigure = <Msg, R = never>(h: Html.H<Msg>, options: BlogFigureOptions<Msg, R>) =>
  h.figure
    .class("oa-blog-figure")
    .attrs({ "data-testid": options.testId })
    .children(
      h.div.class("oa-blog-figure-frame").children(options.children),
      options.caption !== undefined && options.caption.length > 0
        ? h.figcaption.class("oa-blog-figure-caption").children(options.caption)
        : null
    )

export interface BlogTableColumn {
  readonly label: string
  readonly align?: "left" | "right" | undefined
  readonly highlight?: boolean | undefined
}

export interface BlogTableOptions {
  readonly columns: ReadonlyArray<BlogTableColumn>
  readonly rows: ReadonlyArray<ReadonlyArray<string>>
  readonly caption?: string | undefined
  readonly testId?: string | undefined
}

/** Airy hairline data table for editorial benchmarks and specifications. */
export const BlogTable = <Msg>(h: Html.H<Msg>, options: BlogTableOptions) =>
  h.div
    .class("oa-blog-table-wrap")
    .attrs({ "data-testid": options.testId })
    .children(
      h.table.class("oa-blog-table").children(
        options.caption !== undefined ? h.caption.class("sr-only").children(options.caption) : null,
        h.thead.children(
          h.tr.children(
            ...options.columns.map((col, idx) =>
              h.th
                .key(String(idx))
                .attrs({
                  scope: "col",
                  "data-align": col.align ?? "left",
                  "data-highlight": col.highlight === true ? "true" : undefined
                })
                .children(col.label)
            )
          )
        ),
        h.tbody.children(
          ...options.rows.map((row, rowIdx) =>
            h.tr.key(String(rowIdx)).children(
              ...row.map((cell, colIdx) => {
                const col = options.columns[colIdx]
                return h.td
                  .key(String(colIdx))
                  .attrs({
                    "data-align": col?.align ?? "left",
                    "data-highlight": col?.highlight === true ? "true" : undefined
                  })
                  .children(cell)
              })
            )
          )
        )
      )
    )
