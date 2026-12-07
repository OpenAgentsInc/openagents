import type { Html } from "effect/ui/html"
import { Icon } from "../Icon.ts"
import { DesktopButton, DesktopDiffIndicator } from "./DesktopPrimitives.ts"
import { primitiveButton, primitiveSelect } from "../primitives/ControlPrimitives.ts"

export type DesktopArtifactViewMode = "preview" | "diff" | "raw"

export interface DesktopArtifactVersion {
  readonly version: number
  readonly label: string
  readonly timestamp: string
  readonly code: string
  readonly previewSummary: string
  readonly previewHighlights: ReadonlyArray<string>
}

export interface DesktopArtifactPaneOptions<Msg> {
  readonly title: string
  readonly filename: string
  readonly language: string
  readonly versions: ReadonlyArray<DesktopArtifactVersion>
  readonly activeVersion: number
  readonly viewMode: DesktopArtifactViewMode
  readonly copied: boolean
  readonly saved: boolean
  readonly onSelectVersion: (version: number) => Msg
  readonly onChangeViewMode: (mode: DesktopArtifactViewMode) => Msg
  readonly onCopy: () => Msg
  readonly onSave: () => Msg
  readonly onClose?: (() => Msg) | undefined
}

interface SimpleDiffLine {
  readonly kind: "ctx" | "add" | "del" | "hunk"
  readonly oldNum: number | null
  readonly newNum: number | null
  readonly text: string
}

const computeLineDiff = (prevCode: string, nextCode: string): {
  readonly lines: ReadonlyArray<SimpleDiffLine>
  readonly added: number
  readonly removed: number
} => {
  const prev = prevCode.split("\n")
  const next = nextCode.split("\n")
  const lines: Array<SimpleDiffLine> = [
    { kind: "hunk", oldNum: null, newNum: null, text: `@@ -1,${prev.length} +1,${next.length} @@` }
  ]
  let added = 0
  let removed = 0
  let i = 0
  let j = 0
  while (i < prev.length || j < next.length) {
    const a = prev[i]
    const b = next[j]
    if (a !== undefined && b !== undefined && a === b) {
      lines.push({ kind: "ctx", oldNum: i + 1, newNum: j + 1, text: a })
      i += 1
      j += 1
    } else if (b !== undefined && a !== undefined && next[j + 1] === a) {
      lines.push({ kind: "add", oldNum: null, newNum: j + 1, text: b })
      added += 1
      j += 1
    } else if (a !== undefined && b !== undefined && prev[i + 1] === b) {
      lines.push({ kind: "del", oldNum: i + 1, newNum: null, text: a })
      removed += 1
      i += 1
    } else {
      if (a !== undefined) {
        lines.push({ kind: "del", oldNum: i + 1, newNum: null, text: a })
        removed += 1
        i += 1
      }
      if (b !== undefined) {
        lines.push({ kind: "add", oldNum: null, newNum: j + 1, text: b })
        added += 1
        j += 1
      }
    }
  }
  return { lines, added, removed }
}

const VIEW_MODES: ReadonlyArray<{ readonly id: DesktopArtifactViewMode; readonly label: string }> = [
  { id: "preview", label: "Preview" },
  { id: "diff", label: "Diff" },
  { id: "raw", label: "Raw" }
]

export const DesktopArtifactPane = <Msg>(
  h: Html.H<Msg>,
  options: DesktopArtifactPaneOptions<Msg>
) => {
  const currentIdx = Math.max(
    0,
    options.versions.findIndex((v) => v.version === options.activeVersion)
  )
  const current = options.versions[currentIdx] ?? options.versions[0]!
  const previous = currentIdx > 0 ? options.versions[currentIdx - 1]! : current
  const diff = computeLineDiff(previous.code, current.code)
  const rawLines = current.code.split("\n")

  return h.section
    .class("dk-epitaxy-pane")
    .attrs({ "data-testid": "dk-artifact-pane", "data-view-mode": options.viewMode })
    .children(
      h.header.class("dk-pane-strip").children(
        h.div.class("flex items-center gap-2 min-w-0").children(
          Icon(h, { name: "file-code", size: 15 }),
          h.div.class("min-w-0").children(
            h.div.class("text-xs font-semibold truncate").children(options.title),
            h.div.class("text-[11px] font-mono opacity-70 truncate").children(
              `${options.filename} · ${options.language}`
            )
          )
        ),
        h.div.class("flex flex-wrap items-center gap-2").children(
          primitiveSelect(h)
            .class("dk-select dk-focus-ring")
            .attrs({
              "aria-label": "Artifact version",
              "data-testid": "dk-artifact-version-select"
            })
            .value(String(current.version))
            .on("change", ({ value }) => {
              const parsed = Number(value)
              return Number.isFinite(parsed) ? options.onSelectVersion(parsed) : undefined
            })
            .children(
              options.versions.map((v) =>
                h.option
                  .key(`ver-${v.version}`)
                  .attrs({ value: String(v.version) })
                  .children(`v${v.version} — ${v.label}`)
              )
            ),
          h.div
            .class("dk-segmented")
            .attrs({ role: "radiogroup", "aria-label": "Artifact view mode" })
            .children(
              VIEW_MODES.map((m) =>
                primitiveButton(h)
                  .key(`art-mode-${m.id}`)
                  .class("dk-focus-ring")
                  .attrs({
                    type: "button",
                    role: "radio",
                    "aria-checked": options.viewMode === m.id ? "true" : "false",
                    "data-testid": `dk-artifact-mode-${m.id}`
                  })
                  .on("click", () => options.onChangeViewMode(m.id))
                  .children(m.label)
              )
            ),
          DesktopButton(h, {
            variant: "secondary",
            size: "sm",
            testId: "dk-artifact-copy",
            onClick: options.onCopy,
            children: [
              Icon(h, { name: options.copied ? "check" : "copy", size: 12 }),
              h.span(options.copied ? "Copied" : "Copy")
            ]
          }),
          DesktopButton(h, {
            variant: "secondary",
            size: "sm",
            testId: "dk-artifact-save",
            onClick: options.onSave,
            children: [
              Icon(h, { name: options.saved ? "check" : "save", size: 12 }),
              h.span(options.saved ? "Saved" : "Save")
            ]
          }),
          options.onClose !== undefined
            ? DesktopButton(h, {
                variant: "ghost",
                size: "sm",
                iconOnly: true,
                ariaLabel: "Close artifact",
                testId: "dk-artifact-close",
                onClick: options.onClose,
                children: Icon(h, { name: "x", size: 14 })
              })
            : null
        )
      ),
      h.div.children(
        options.viewMode === "preview"
          ? h.div.key("art-preview").class("p-5 flex flex-col gap-3").children(
              h.div.class("flex items-center justify-between gap-2").children(
                h.span.class("dk-badge dk-badge--accent").children(`Live Preview · v${current.version}`),
                h.span.class("text-[11px] opacity-65").children(current.timestamp)
              ),
              h.div.class("dk-surface-card flex flex-col gap-2").children(
                h.div.class("text-sm font-semibold").children(current.label),
                h.p.class("text-xs opacity-80").children(current.previewSummary),
                h.div.class("flex flex-wrap gap-1.5 pt-1").children(
                  current.previewHighlights.map((item, idx) =>
                    h.span.key(`hl-${idx}`).class("dk-badge dk-badge--success").children(item)
                  )
                )
              )
            )
          : options.viewMode === "diff"
            ? h.div.key("art-diff").children(
                h.div.class("dk-diff-stats").children(
                  currentIdx === 0
                    ? h.span(`Initial revision v${current.version}`)
                    : h.span
                        .class("inline-flex items-center gap-1")
                        .attr("aria-label", `Comparing v${previous.version} to v${current.version}`)
                        .children(
                          `Comparing v${previous.version}`,
                          Icon(h, { name: "arrow-right", size: 14 }),
                          `v${current.version}`
                        ),
                  DesktopDiffIndicator(h, diff.added, diff.removed, "dk-artifact-diff-stats")
                ),
                h.div.class("dk-diff-table").attrs({ "data-testid": "dk-artifact-diff-table" }).children(
                  diff.lines.map((line, idx) =>
                    h.div
                      .key(`diff-${idx}`)
                      .class(
                        line.kind === "add"
                          ? "dk-diff-row dk-diff-row--add"
                          : line.kind === "del"
                            ? "dk-diff-row dk-diff-row--del"
                            : line.kind === "hunk"
                              ? "dk-diff-row dk-diff-row--hunk"
                              : "dk-diff-row"
                      )
                      .children(
                        h.span.class("dk-diff-gutter").children(line.oldNum !== null ? String(line.oldNum) : ""),
                        h.span.class("dk-diff-gutter").children(line.newNum !== null ? String(line.newNum) : ""),
                        h.span.class("dk-diff-sign").children(
                          line.kind === "add" ? "+" : line.kind === "del" ? "-" : line.kind === "hunk" ? "@" : " "
                        ),
                        h.span.children(line.text)
                      )
                  )
                )
              )
            : h.div.key("art-raw").class("dk-diff-table py-2").attrs({ "data-testid": "dk-artifact-raw" }).children(
                rawLines.map((line, idx) =>
                  h.div.key(`raw-${idx}`).class("dk-diff-row").children(
                    h.span.class("dk-diff-gutter").children(String(idx + 1)),
                    h.span.class("dk-diff-gutter").children(""),
                    h.span.class("dk-diff-sign").children(""),
                    h.span.children(line)
                  )
                )
              )
      )
    )
}
