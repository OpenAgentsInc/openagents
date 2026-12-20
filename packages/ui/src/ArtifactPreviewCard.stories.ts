import { ArtifactPreviewCard, type ArtifactVersionDescriptor } from "./ArtifactPreviewCard.ts"
import { control, defineStories } from "./library/story.ts"

const buildDarklitSrcDoc = (metric: string): string =>
  `<!doctype html><html><head><style>` +
  `@font-face{font-family:"Psionic Sans";font-style:normal;font-display:swap;font-weight:100 900;src:url("/fonts/PsionicSans-Variable.woff2") format("woff2");}` +
  `@font-face{font-family:"Psionic Mono";font-style:normal;font-display:swap;font-weight:100 900;src:url("/fonts/PsionicMono-Variable.woff2") format("woff2");}` +
  `:root{color-scheme:dark;}body{margin:0;padding:16px;background:rgb(9,9,11);color:rgb(245,245,247);font-family:"Psionic Mono",monospace;font-size:14px;}` +
  `</style></head><body><p style="margin:0">${metric}</p></body></html>`

const sampleVersions: ReadonlyArray<ArtifactVersionDescriptor> = [
  {
    version: 1,
    title: "Latency chart",
    kind: "html",
    language: "html",
    rawSource: "<div class=\"metric\">94ms p95</div>",
    rewrittenSrcDoc: buildDarklitSrcDoc("94ms p95")
  },
  {
    version: 2,
    title: "Latency chart",
    kind: "html",
    language: "html",
    rawSource: "<div class=\"metric\">42ms p95</div>",
    rewrittenSrcDoc: buildDarklitSrcDoc("42ms p95")
  }
]

export default defineStories({
  group: "Patterns",
  title: "ArtifactPreviewCard",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    mode: control.select(["preview", "code"], "preview"),
    selectedVersion: control.select([1, 2], 2)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 560px" }).children(
      ArtifactPreviewCard(h, {
        artifactId: "latency",
        versions: sampleVersions,
        selectedVersion: args.selectedVersion,
        mode: args.mode,
        onModeChange: (mode) => ctx.set("mode", mode),
        onVersionChange: (version) =>
          version === 1 || version === 2 ? ctx.set("selectedVersion", version) : undefined,
        testId: `${ctx.key}-artifact`
      })
    ),
  stories: {
    Default: {},
    CodeView: { args: { mode: "code" } },
    InitialVersion: { args: { selectedVersion: 1 } }
  },
  budget: { words: 25 }
})
