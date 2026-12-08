import { control, defineStories } from "../library/story.ts"
import {
  PirateFaceAddSheet,
  PirateFacePublishSheet,
  PirateFaceSearchSheet,
  type PirateFaceCatalogEntry
} from "./PirateFaceSheets.ts"

const sampleCatalog = (expandedRepo: string): ReadonlyArray<PirateFaceCatalogEntry> => [
  {
    repoId: "Qwen/Qwen4-35B-A3B-GGUF",
    sizeLabel: "36.0 GB",
    seeders: 19,
    expanded: expandedRepo === "Qwen/Qwen4-35B-A3B-GGUF",
    files: [
      { path: "Qwen4-35B-A3B-Q4_K_M.gguf", sizeLabel: "21.4 GB" },
      { path: "Qwen4-35B-A3B-IQ4_NL.gguf", sizeLabel: "19.8 GB" }
    ]
  },
  {
    repoId: "OpenAgents/Inkling-2-Mini-GGUF",
    sizeLabel: "17.6 GB",
    seeders: 11,
    expanded: expandedRepo === "OpenAgents/Inkling-2-Mini-GGUF",
    files: [{ path: "Inkling-2-Mini-IQ4_NL.gguf", sizeLabel: "17.6 GB" }]
  },
  {
    repoId: "nvidia/parakeet-tdt-0.6b-v3-onnx",
    sizeLabel: "2.5 GB",
    seeders: 7,
    expanded: false,
    files: [{ path: "parakeet-tdt-0.6b-v3.onnx", sizeLabel: "2.5 GB" }]
  }
]

const publishSources = [
  { value: "inkling-2-mini", label: "Inkling-2-Mini IQ4_NL (17.6 GB)" },
  { value: "qwen4-35b-a3b", label: "Qwen4-35B-A3B Q4_K_M (36.0 GB)" },
  { value: "parakeet-tdt", label: "Parakeet TDT 0.6B v3 (2.5 GB)" }
]

export default defineStories({
  group: "Patterns",
  title: "PirateFaceSearchSheet",
  covers: ["PirateFaceAddSheet", "PirateFacePublishSheet"],
  spec: "COMPONENT-LIBRARY.md#413-dialog-drawer-sheet",
  status: "stable",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-hairline-subtle",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-sem-ok"
  ],
  args: {
    sheet: control.select(["search", "add", "publish"], "search"),
    advancedOpen: control.boolean(false),
    offlineOnly: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.style({ padding: "24px 16px" }).children(
      args.sheet === "search"
        ? PirateFaceSearchSheet(h, {
            query: "qwen",
            results: sampleCatalog("Qwen/Qwen4-35B-A3B-GGUF"),
            offlineOnly: args.offlineOnly,
            advancedOpen: args.advancedOpen,
            onQueryChange: (val) => ctx.action("Query", val),
            onSearch: ctx.action("Search"),
            onToggleRepo: (repoId) => ctx.action("Inspect", repoId),
            onDownloadRepo: (repoId) => ctx.action("Download", repoId),
            onDownloadFile: (repoId, file) => ctx.action("DownloadFile", `${repoId}/${file}`),
            onToggleOffline: (checked) => ctx.set("offlineOnly", checked),
            onSyncIndex: ctx.action("SyncIndex"),
            onToggleAdvanced: (open) => ctx.set("advancedOpen", open),
            onClose: ctx.action("Close")
          })
        : args.sheet === "add"
          ? PirateFaceAddSheet(h, {
              magnet: "magnet:?xt=urn:btmh:1220d30bc8b84bbc05d88bded31c856bb75260608c24f26e2ef253946a7f351ffa6c&dn=Qwen4-35B-A3B",
              inspectedName: "Qwen4-35B-A3B-Q4_K_M.torrent",
              inspectedSummary: "Hybrid v2 · 36.0 GB · 1 file",
              webseed: "https://pirateface.co/api/ws/Qwen/Qwen4-35B-A3B-GGUF/main/",
              displayName: "Qwen4-35B-A3B Q4_K_M",
              advancedOpen: args.advancedOpen,
              onMagnetChange: (val) => ctx.action("Magnet", val),
              onPickTorrent: ctx.action("PickTorrent"),
              onWebseedChange: (val) => ctx.action("Webseed", val),
              onDisplayNameChange: (val) => ctx.action("Name", val),
              onToggleAdvanced: (open) => ctx.set("advancedOpen", open),
              onCancel: ctx.action("Cancel"),
              onSubmit: ctx.action("AddTransfer")
            })
          : PirateFacePublishSheet(h, {
              repo: "OpenAgents/Inkling-2-Mini-GGUF",
              selectedSource: "inkling-2-mini",
              sources: publishSources,
              receipt: "Dry run verified 17.6 GB across 8,406 pieces.",
              onRepoChange: (val) => ctx.action("Repo", val),
              onSourceChange: (val) => ctx.action("Source", val),
              onDryRun: ctx.action("DryRun"),
              onPublish: ctx.action("Publish"),
              onCancel: ctx.action("Cancel")
            })
    ),
  stories: {
    SearchCatalog: {
      args: { sheet: "search" },
      play: ({ play, Locator }) => play.expect(Locator.testId("pf-search-sheet")).toExist()
    },
    AddTransfer: {
      args: { sheet: "add", advancedOpen: true },
      play: ({ play, Locator }) => play.expect(Locator.testId("pf-add-sheet")).toExist()
    },
    PublishModel: {
      args: { sheet: "publish" },
      play: ({ play, Locator }) => play.expect(Locator.testId("pf-publish-sheet")).toExist()
    }
  }
})
