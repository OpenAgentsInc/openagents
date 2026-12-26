import { Mount } from "effect/ui"
import { Html } from "effect/ui/html"
import { BlogFigure, BlogTable } from "@openagentsinc/ui"
import tassadarCoalescePost from "../content/blog/frozen-exact-core-tassadar-zeratul-coalesce-3d.json" with { type: "json" }
import {
  AttachCoalesce3dPlayground,
  AttachExecVmPlayground,
  AttachParabolicPlayground
} from "./tassadarPlaygrounds.ts"

export { tassadarCoalescePost }

type InlineSegment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "strong"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | {
      readonly kind: "link"
      readonly text: string
      readonly href: string
      readonly external?: boolean
    }

const renderInlineSegments = <Msg>(
  h: Html.H<Msg>,
  segments: ReadonlyArray<InlineSegment>,
  keyPrefix: string
) =>
  segments.map((seg, idx) => {
    const key = `${keyPrefix}-${idx}`
    if (seg.kind === "text") return seg.text
    if (seg.kind === "strong") return h.strong.key(key).children(seg.text)
    if (seg.kind === "code") return h.code.key(key).children(seg.text)
    return h.a
      .key(key)
      .attrs(
        seg.external === true
          ? { href: seg.href, target: "_blank", rel: "noopener noreferrer" }
          : { href: seg.href }
      )
      .children(seg.text)
  })

export const renderUnifiedArchitectureDiagram = <Msg>(h: Html.H<Msg>) => {
  const { diagram } = tassadarCoalescePost
  return h.svg
    .attrs({
      viewBox: "0 0 640 318",
      role: "img",
      "aria-label": diagram.ariaLabel
    })
    .children(
      h.rect.attrs({
        x: "0",
        y: "0",
        width: "640",
        height: "318",
        fill: "var(--oa-void)"
      }),
      // Column headers
      h.svgText
        .attrs({
          x: "168",
          y: "30",
          "text-anchor": "middle",
          fill: "var(--oa-ink-primary)",
          "font-family": "var(--font-sans)",
          "font-size": "13",
          "font-weight": "500"
        })
        .children(diagram.leftTitle),
      h.svgText
        .attrs({
          x: "472",
          y: "30",
          "text-anchor": "middle",
          fill: "var(--oa-ink-primary)",
          "font-family": "var(--font-sans)",
          "font-size": "13",
          "font-weight": "500"
        })
        .children(diagram.rightTitle),
      // Top band: Learned Neural Interface
      h.rect.attrs({
        x: "24",
        y: "46",
        width: "288",
        height: "62",
        rx: "8",
        fill: "var(--oa-surface-1)",
        stroke: "var(--oa-hairline)",
        "stroke-width": "1"
      }),
      h.circle.attrs({
        cx: "42",
        cy: "66",
        r: "4",
        fill: "none",
        stroke: "var(--oa-sem-info)",
        "stroke-width": "1.5"
      }),
      h.svgText
        .attrs({
          x: "54",
          y: "70",
          fill: "var(--oa-ink-muted)",
          "font-family": "var(--font-sans)",
          "font-size": "12",
          "font-weight": "500"
        })
        .children(diagram.topLabel),
      h.svgText
        .attrs({
          x: "42",
          y: "93",
          fill: "var(--oa-ink-primary)",
          "font-family": "var(--font-sans)",
          "font-size": "12.5",
          "font-weight": "400"
        })
        .children(diagram.leftTop),
      h.rect.attrs({
        x: "328",
        y: "46",
        width: "288",
        height: "62",
        rx: "8",
        fill: "var(--oa-surface-1)",
        stroke: "var(--oa-hairline)",
        "stroke-width": "1"
      }),
      h.circle.attrs({
        cx: "346",
        cy: "66",
        r: "4",
        fill: "none",
        stroke: "var(--oa-sem-info)",
        "stroke-width": "1.5"
      }),
      h.svgText
        .attrs({
          x: "358",
          y: "70",
          fill: "var(--oa-ink-muted)",
          "font-family": "var(--font-sans)",
          "font-size": "12",
          "font-weight": "500"
        })
        .children(diagram.topLabel),
      h.svgText
        .attrs({
          x: "346",
          y: "93",
          fill: "var(--oa-ink-primary)",
          "font-family": "var(--font-sans)",
          "font-size": "12.5",
          "font-weight": "400"
        })
        .children(diagram.rightTop),
      // Connectors top -> mid
      h.line.attrs({
        x1: "168",
        y1: "108",
        x2: "168",
        y2: "132",
        stroke: "var(--oa-hairline-strong)",
        "stroke-width": "1"
      }),
      h.line.attrs({
        x1: "472",
        y1: "108",
        x2: "472",
        y2: "132",
        stroke: "var(--oa-hairline-strong)",
        "stroke-width": "1"
      }),
      // Middle band: #authority Gate & Typed Wire
      h.rect.attrs({
        x: "24",
        y: "132",
        width: "288",
        height: "62",
        rx: "8",
        fill: "var(--oa-surface-2)",
        stroke: "var(--oa-hairline-strong)",
        "stroke-width": "1"
      }),
      h.circle.attrs({
        cx: "42",
        cy: "152",
        r: "4",
        fill: "none",
        stroke: "var(--oa-sem-warn)",
        "stroke-width": "1.5"
      }),
      h.svgText
        .attrs({
          x: "54",
          y: "156",
          fill: "var(--oa-ink-muted)",
          "font-family": "var(--font-sans)",
          "font-size": "12",
          "font-weight": "500"
        })
        .children(diagram.midLabel),
      h.svgText
        .attrs({
          x: "42",
          y: "179",
          fill: "var(--oa-ink-primary)",
          "font-family": "var(--font-sans)",
          "font-size": "12.5",
          "font-weight": "500"
        })
        .children(diagram.leftMid),
      h.rect.attrs({
        x: "328",
        y: "132",
        width: "288",
        height: "62",
        rx: "8",
        fill: "var(--oa-surface-2)",
        stroke: "var(--oa-hairline-strong)",
        "stroke-width": "1"
      }),
      h.circle.attrs({
        cx: "346",
        cy: "152",
        r: "4",
        fill: "none",
        stroke: "var(--oa-sem-warn)",
        "stroke-width": "1.5"
      }),
      h.svgText
        .attrs({
          x: "358",
          y: "156",
          fill: "var(--oa-ink-muted)",
          "font-family": "var(--font-sans)",
          "font-size": "12",
          "font-weight": "500"
        })
        .children(diagram.midLabel),
      h.svgText
        .attrs({
          x: "346",
          y: "179",
          fill: "var(--oa-ink-primary)",
          "font-family": "var(--font-sans)",
          "font-size": "12.5",
          "font-weight": "500"
        })
        .children(diagram.rightMid),
      // Connectors mid -> bottom
      h.line.attrs({
        x1: "168",
        y1: "194",
        x2: "168",
        y2: "218",
        stroke: "var(--oa-hairline-strong)",
        "stroke-width": "1"
      }),
      h.line.attrs({
        x1: "472",
        y1: "194",
        x2: "472",
        y2: "218",
        stroke: "var(--oa-hairline-strong)",
        "stroke-width": "1"
      }),
      // Bottom band: Frozen Exact Core
      h.rect.attrs({
        x: "24",
        y: "218",
        width: "288",
        height: "74",
        rx: "8",
        fill: "var(--oa-surface-1)",
        stroke: "var(--oa-hairline)",
        "stroke-width": "1"
      }),
      h.circle.attrs({
        cx: "42",
        cy: "240",
        r: "4",
        fill: "none",
        stroke: "var(--oa-sem-ok)",
        "stroke-width": "1.5"
      }),
      h.svgText
        .attrs({
          x: "54",
          y: "244",
          fill: "var(--oa-ink-muted)",
          "font-family": "var(--font-sans)",
          "font-size": "12",
          "font-weight": "500"
        })
        .children(diagram.botLabel),
      h.svgText
        .attrs({
          x: "42",
          y: "270",
          fill: "var(--oa-ink-primary)",
          "font-family": "var(--font-sans)",
          "font-size": "12.5",
          "font-weight": "500"
        })
        .children(diagram.leftBot),
      h.rect.attrs({
        x: "328",
        y: "218",
        width: "288",
        height: "74",
        rx: "8",
        fill: "var(--oa-surface-1)",
        stroke: "var(--oa-hairline)",
        "stroke-width": "1"
      }),
      h.circle.attrs({
        cx: "346",
        cy: "240",
        r: "4",
        fill: "none",
        stroke: "var(--oa-sem-ok)",
        "stroke-width": "1.5"
      }),
      h.svgText
        .attrs({
          x: "358",
          y: "244",
          fill: "var(--oa-ink-muted)",
          "font-family": "var(--font-sans)",
          "font-size": "12",
          "font-weight": "500"
        })
        .children(diagram.botLabel),
      h.svgText
        .attrs({
          x: "346",
          y: "270",
          fill: "var(--oa-ink-primary)",
          "font-family": "var(--font-sans)",
          "font-size": "12.5",
          "font-weight": "500"
        })
        .children(diagram.rightBot)
    )
}

export const renderTassadarCoalesceBody = <Msg>(h: Html.H<Msg>) =>
  tassadarCoalescePost.sections.flatMap((section, sIdx) => [
    h.h2.key(`h-${section.id}`).attrs({ id: section.id }).children(section.heading),
    ...section.blocks.map((block, bIdx) => {
      const key = `s${sIdx}-b${bIdx}`
      if (block.kind === "p" && "segments" in block && Array.isArray(block.segments)) {
        return h.p
          .key(key)
          .children(...renderInlineSegments(h, block.segments as ReadonlyArray<InlineSegment>, key))
      }
      if (block.kind === "ul" && "items" in block && Array.isArray(block.items)) {
        return h.ul.key(key).children(
          ...block.items.map((item, iIdx) =>
            h.li
              .key(`${key}-li-${iIdx}`)
              .children(
                h.strong(`${item.lead} `),
                ...renderInlineSegments(
                  h,
                  item.body as ReadonlyArray<InlineSegment>,
                  `${key}-li-${iIdx}`
                )
              )
          )
        )
      }
      if (block.kind === "code" && "code" in block && typeof block.code === "string") {
        const caption =
          "caption" in block && typeof block.caption === "string" ? block.caption : undefined
        return BlogFigure(h, {
          caption,
          testId: `blog-code-${key}`,
          children: h.pre.attrs({ style: "margin: 0; border: 0; border-radius: 0" }).children(
            h.code(block.code)
          )
        })
      }
      if (
        block.kind === "table" &&
        "columns" in block &&
        Array.isArray(block.columns) &&
        "rows" in block &&
        Array.isArray(block.rows)
      ) {
        const columns = block.columns.map((col) => ({
          label: col.label,
          align: "align" in col && col.align === "right" ? ("right" as const) : ("left" as const),
          highlight: "highlight" in col && col.highlight === true
        }))
        return h.div
          .key(key)
          .attrs({ style: "overflow-wrap: normal" })
          .children(
            BlogTable(h, {
              columns,
              rows: block.rows,
              caption:
                "caption" in block && typeof block.caption === "string" ? block.caption : undefined,
              testId:
                "testId" in block && typeof block.testId === "string" ? block.testId : undefined
            })
          )
      }
      if (block.kind === "playground" && "widget" in block && typeof block.widget === "string") {
        const mount =
          block.widget === "parabolic-hull"
            ? AttachParabolicPlayground({})
            : block.widget === "exec-vm"
              ? AttachExecVmPlayground({})
              : AttachCoalesce3dPlayground({})
        return h.div
          .key(`${key}-pg-${block.widget}`)
          .class("oa-pg-host")
          .attrs({ "data-testid": `blog-playground-${block.widget}` })
          .onMount(mount.pipe(Mount.map((never): Msg => never)))
      }
      return null
    })
  ])
