// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Sandboxed Artifact Preview Card (`Preview | Code` switcher + `v1..vN` version selector, #14271).
 *
 * Never injects raw LLM HTML/scripts into the main `OpenAgentsApp` DOM: interactive previews always
 * mount inside a strictly sandboxed `<iframe sandbox="allow-scripts">` backed by `oa-artifact://`
 * on Electron Desktop (or an isolated `srcdoc` with `connect-src 'none'` on Web).
 */
import type { Html } from "effect/ui/html"
import { CodeBlock } from "./CodeBlock.ts"
import { SegmentedControl } from "./SegmentedControl.ts"

export type ArtifactViewMode = "preview" | "code"

export interface ArtifactVersionDescriptor {
  readonly version: number
  readonly title: string
  readonly kind: "html" | "svg" | "mermaid" | "markdown" | "code"
  readonly language?: string | undefined
  readonly rawSource: string
  /** Isolated `oa-artifact://preview/<id>?v=<version>` URL on Electron Desktop. */
  readonly previewUrl?: string | undefined
  /** Rewritten CSP-locked HTML document fallback when not using custom protocol URL. */
  readonly rewrittenSrcDoc?: string | undefined
}

export interface ArtifactPreviewCardOptions<Msg> {
  readonly artifactId: string
  readonly versions: ReadonlyArray<ArtifactVersionDescriptor>
  readonly selectedVersion: number
  readonly mode: ArtifactViewMode
  readonly onModeChange: (mode: ArtifactViewMode) => Msg | undefined
  readonly onVersionChange: (version: number) => Msg | undefined
  readonly testId?: string | undefined
}

export const ArtifactPreviewCard = <Msg>(
  h: Html.H<Msg>,
  options: ArtifactPreviewCardOptions<Msg>
) => {
  const active =
    options.versions.find((v) => v.version === options.selectedVersion) ??
    options.versions[options.versions.length - 1]
  const baseTestId = options.testId ?? `oa-artifact-card-${options.artifactId}`

  return h.section
    .class("oa-artifact-card")
    .attrs({ "data-testid": baseTestId })
    .children(
      h.header.class("oa-artifact-card-header").children(
        h.span.class("oa-artifact-card-title").children(active?.title ?? options.artifactId),
        h.div.class("oa-artifact-card-controls").children(
          options.versions.length > 1
            ? SegmentedControl(h, {
                key: `${baseTestId}-ver`,
                value: `v${String(active?.version ?? 1)}`,
                ariaLabel: "Artifact version selector",
                size: "sm",
                testId: `${baseTestId}-version`,
                options: options.versions.map((v) => ({
                  value: `v${String(v.version)}`,
                  label: `v${String(v.version)}`
                })),
                onChange: (val) => {
                  const parsed = Number.parseInt(val.replace(/^v/i, ""), 10)
                  return Number.isFinite(parsed) ? options.onVersionChange(parsed) : undefined
                }
              })
            : h.span.class("oa-artifact-version-badge").children(`v${String(active?.version ?? 1)}`),
          SegmentedControl(h, {
            key: `${baseTestId}-mode`,
            value: options.mode,
            ariaLabel: "Artifact display mode",
            size: "sm",
            testId: `${baseTestId}-mode`,
            options: [
              { value: "preview", label: "Preview" },
              { value: "code", label: "Code" }
            ],
            onChange: (val) =>
              val === "preview" || val === "code" ? options.onModeChange(val) : undefined
          })
        )
      ),
      options.mode === "code"
        ? CodeBlock(h, {
            code: active?.rawSource ?? "",
            language: active?.language ?? active?.kind ?? "html",
            keyPrefix: `${baseTestId}-code`,
            testId: `${baseTestId}-code-view`
          })
        : h.iframe.class("oa-artifact-iframe").attrs({
            title: active?.title ?? "Artifact Preview",
            sandbox: "allow-scripts",
            referrerpolicy: "no-referrer",
            ...(active?.previewUrl
              ? { src: active.previewUrl }
              : { srcdoc: active?.rewrittenSrcDoc ?? "" }),
            "data-testid": `${baseTestId}-iframe`
          })
    )
}
