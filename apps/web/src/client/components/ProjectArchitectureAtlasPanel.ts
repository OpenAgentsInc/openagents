/**
 * Darklit Architecture Atlas Panel (`#14559`) — renders live `openagents.arch.render_svg`
 * schematics filterable by tag with interactive "Publish Blueprint" and
 * "Copy prompt for OpenAgents" actions.
 */
import type { Html } from "effect/ui/html"
import { Icon } from "@openagentsinc/ui/icons"
import { Alert, Badge, Button } from "@openagentsinc/ui/primitives"
import type { ArchitectureAtlasSnapshot } from "./projectAutomationsTypes.ts"

export interface ArchitectureAtlasPanelArgs<Msg> {
  readonly architecture: ArchitectureAtlasSnapshot
  readonly tags: ReadonlyArray<string>
  readonly selectedTag: string | null
  readonly publishing: boolean
  readonly publishedPath: string | null
  readonly copiedPrompt: boolean
  readonly onSelectTag: (tag: string | null) => Msg
  readonly onPublishBlueprint: () => Msg
  readonly onCopyPrompt: () => Msg
}

export const renderProjectArchitectureAtlasPanel = <Msg>(
  h: Html.Builder<Msg>,
  args: ArchitectureAtlasPanelArgs<Msg>
) => {
  const {
    architecture,
    tags,
    selectedTag,
    publishing,
    publishedPath,
    copiedPrompt,
    onSelectTag,
    onPublishBlueprint,
    onCopyPrompt
  } = args

  const hasSchematic = architecture.svg.trim().length > 0 && architecture.node_count > 0
  const svgDataUri = hasSchematic
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(architecture.svg)}`
    : ""

  return h.div
    .attrs({ "data-testid": "project-architecture-atlas-panel" })
    .class("flex flex-col gap-2.5")
    .children(
      // Tag filter bar
      h.div
        .attrs({ "data-testid": "arch-tag-filter-bar" })
        .class("flex flex-wrap items-center gap-1")
        .children(
          Button(h, {
            color: selectedTag === null ? "primary" : "secondary",
            variant: selectedTag === null ? "soft" : "ghost",
            size: "2xs",
            attrs: { "data-testid": "arch-tag-filter-all" },
            onClick: onSelectTag(null),
            children: "All"
          }),
          ...tags.map((tag) =>
            Button(h, {
              color: selectedTag === tag ? "primary" : "secondary",
              variant: selectedTag === tag ? "soft" : "ghost",
              size: "2xs",
              attrs: { "data-testid": `arch-tag-filter-${tag}` },
              onClick: onSelectTag(tag),
              children: tag
            })
          )
        ),

      // Interactive action bar
      h.div.class("flex flex-wrap items-center justify-between gap-1.5").children(
        h.div.class("flex items-center gap-1.5 text-xs text-tertiary").children(
          h.span
            .attrs({ "data-testid": "arch-atlas-counts" })
            .children(`${architecture.node_count} nodes · ${architecture.edge_count} edges`)
        ),
        h.div.class("flex flex-wrap items-center gap-1.5").children(
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "2xs",
            disabled: architecture.starter_prompt.trim().length === 0,
            attrs: { "data-testid": "arch-copy-prompt-btn" },
            onClick: onCopyPrompt(),
            children: [
              Icon(h, { name: copiedPrompt ? "check" : "copy", size: 13 }),
              h.span(copiedPrompt ? "Copied prompt" : "Copy prompt for OpenAgents")
            ]
          }),
          Button(h, {
            color: "primary",
            variant: "soft",
            size: "2xs",
            loading: publishing,
            disabled: !hasSchematic,
            attrs: { "data-testid": "arch-publish-blueprint-btn" },
            onClick: onPublishBlueprint(),
            children: [
              Icon(h, { name: "globe", size: 13 }),
              h.span("Publish Blueprint")
            ]
          })
        )
      ),

      publishedPath
        ? Alert(h, {
            color: "success",
            variant: "soft",
            title: "Blueprint published",
            description: publishedPath
          })
        : null,

      publishedPath
        ? h.a
            .attrs({
              href: publishedPath,
              target: "_blank",
              rel: "noreferrer",
              "data-testid": "arch-published-link"
            })
            .class("truncate text-xs text-primary underline")
            .children(publishedPath)
        : null,

      // Live orthogonal SVG schematic preview
      hasSchematic
        ? h.div
            .attrs({ "data-testid": "arch-atlas-svg-frame" })
            .class("flex flex-col gap-2 rounded-lg border border-subtle bg-surface-tertiary p-2")
            .children(
              h.img
                .attrs({
                  src: svgDataUri,
                  alt: architecture.title || "OpenAgents Architecture Schematic",
                  "data-testid": "arch-atlas-svg-img",
                  "data-node-count": String(architecture.node_count),
                  "data-edge-count": String(architecture.edge_count)
                })
                .class("w-full rounded border border-subtle bg-surface-secondary"),
              h.div
                .attrs({ "data-testid": "arch-atlas-nodes" })
                .class("flex flex-wrap gap-1")
                .children(
                  ...architecture.nodes.slice(0, 12).map((node) =>
                    h.div.key(node.id).children(
                      Badge(h, {
                        color: "secondary",
                        variant: "soft",
                        size: "sm",
                        children: `${node.kind}: ${node.label}`
                      })
                    )
                  )
                )
            )
        : h.div
            .attrs({ "data-testid": "arch-atlas-empty" })
            .class("rounded-lg border border-subtle bg-surface-tertiary p-3 text-xs text-tertiary")
            .children(
              selectedTag
                ? `No resources matched tag '${selectedTag}'.`
                : "No substrate resources yet to render an architecture schematic."
            )
    )
}
