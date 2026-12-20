import { control, defineStories } from "../library/story.ts"
import {
  DesktopArtifactPane,
  type DesktopArtifactVersion
} from "./DesktopArtifactPane.ts"

const SAMPLE_VERSIONS: ReadonlyArray<DesktopArtifactVersion> = [
  {
    version: 1,
    label: "Initial draft",
    timestamp: "5m ago",
    code: "const ok = false\nexport { ok }",
    previewSummary: "Draft token check.",
    previewHighlights: ["Draft"]
  },
  {
    version: 2,
    label: "Token check",
    timestamp: "2m ago",
    code: "const ok = true\nexport { ok }",
    previewSummary: "Validates session token.",
    previewHighlights: ["Strict", "Typed"]
  }
]

export default defineStories({
  group: "Patterns",
  title: "DesktopArtifactPane",
  tokens: ["--oa-surface-0", "--oa-surface-1", "--oa-ink-primary", "--oa-hairline"],
  args: {
    viewMode: control.select(["preview", "diff", "raw"], "preview"),
    activeVersion: control.select([1, 2], 2),
    copied: control.boolean(false),
    saved: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "520px" }).children(
      DesktopArtifactPane(h, {
        title: "Auth helper",
        filename: "auth.ts",
        language: "ts",
        versions: SAMPLE_VERSIONS,
        activeVersion: args.activeVersion,
        viewMode: args.viewMode,
        copied: args.copied,
        saved: args.saved,
        onSelectVersion: (version) => ctx.set("activeVersion", version === 1 ? 1 : 2),
        onChangeViewMode: (mode) => ctx.set("viewMode", mode),
        onCopy: () => ctx.set("copied", true),
        onSave: () => ctx.set("saved", true),
        onClose: () => ctx.action("CloseArtifact")
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("dk-artifact-pane")).toExist()
    },
    Diff: { args: { viewMode: "diff", activeVersion: 2 } },
    Raw: { args: { viewMode: "raw" } }
  },
  budget: { words: 36 }
})
