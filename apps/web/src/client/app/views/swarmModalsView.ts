// Firm reason: 6 (PirateFace Search, Add Magnet/.torrent, and Publish Local Model modal dialogs for the Desktop BEP 52 Swarm Client #14371).
import type { View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Icon } from "@openagentsinc/ui/icons"
import { Alert, Badge, Button, Checkbox, EmptyMessage, Input, Switch } from "@openagentsinc/ui/primitives"
import { formatLocalBytes } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import type { AppModel } from "../schemas.ts"

const renderModalShell = (
  h: Html.H<AppMsg>,
  opts: {
    readonly title: string
    readonly subtitle: string
    readonly testId: string
    readonly body: ReadonlyArray<View.Input<AppMsg, never>>
    readonly footer: ReadonlyArray<View.Input<AppMsg, never>>
  }
) =>
  h.div
    .class("oa-swarm-modal-backdrop")
    .attrs({
      role: "dialog",
      "aria-modal": "true",
      "aria-label": opts.title,
      "data-testid": opts.testId
    })
    .children(
      h.div
        .class("absolute inset-0")
        .attrs({ "aria-hidden": "true" })
        .on("click", () => AppMsg.SwarmClosedModal()),
      h.div.class("oa-swarm-modal-card relative z-10").children(
        h.div.class("oa-swarm-modal-header").children(
          h.div.class("flex flex-col gap-0.5 min-w-0").children(
            h.h2.class("text-sm font-semibold text-primary").children(opts.title),
            h.p.class("text-xs text-tertiary").children(opts.subtitle)
          ),
          Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            attrs: {
              "aria-label": "Close modal",
              "data-testid": "swarm-modal-close-btn"
            },
            onClick: AppMsg.SwarmClosedModal(),
            children: Icon(h, { name: "x", size: 14 })
          })
        ),
        h.div.class("oa-swarm-modal-body").children(...opts.body),
        h.div.class("oa-swarm-modal-footer").children(...opts.footer)
      )
    )

const renderPirateFaceSearchModal = (h: Html.H<AppMsg>, model: AppModel) => {
  const s = model.swarm
  const rows = s.pfSearchResult?.results ?? []
  return renderModalShell(h, {
    title: "Search PirateFace Swarm & Offline Index",
    subtitle:
      "Query pirateface.co BEP 52 model torrents and local sharded magnet index mirrors (~/.openagents/torrents/index/shards).",
    testId: "swarm-modal-search",
    body: [
      h.form
        .class("flex items-center gap-2 flex-wrap")
        .on("submit", () => AppMsg.SwarmPfSubmittedSearch({ syncIndex: false }), {
          preventDefault: true
        })
        .children(
          h.div.class("flex-1 min-w-[220px]").children(
            Input(h, {
              size: "sm",
              value: s.pfQuery,
              placeholder: "Search models (e.g. qwen, llama, deepseek, mistral, gguf)…",
              ariaLabel: "PirateFace search query",
              testId: "swarm-pf-search-input",
              onInput: (value) => AppMsg.SwarmPfQueryChanged({ value })
            })
          ),
          Button(h, {
            type: "submit",
            size: "sm",
            variant: "solid",
            color: "primary",
            disabled: s.pfSearching,
            attrs: { "data-testid": "swarm-pf-search-submit" },
            children: [
              Icon(h, { name: s.pfSearching ? "loader" : "search", size: 13 }),
              h.span(s.pfSearching ? "Searching…" : "Search")
            ]
          }),
          Button(h, {
            size: "sm",
            variant: "outline",
            color: "secondary",
            disabled: s.pfSearching,
            attrs: { "data-testid": "swarm-pf-sync-index-btn" },
            onClick: AppMsg.SwarmPfSubmittedSearch({ syncIndex: true }),
            children: [
              Icon(h, { name: "refresh", size: 13 }),
              h.span("Sync Offline Index")
            ]
          })
        ),
      h.div.class("flex items-center justify-between gap-3 flex-wrap text-xs text-tertiary").children(
        h.div.class("flex items-center gap-2").children(
          Switch(h, {
            checked: s.pfOfflineOnly,
            ariaLabel: "Search offline index shards only",
            testId: "swarm-pf-offline-switch",
            onCheckedChange: (checked) => AppMsg.SwarmPfToggledOffline({ checked })
          }),
          h.span("Offline index shards only")
        ),
        s.pfSearchResult
          ? h.span.class("font-mono").children(
              `Online: ${s.pfSearchResult.onlineOutcome} · Offline index: ${s.pfSearchResult.offlineEntries} repos`
            )
          : null
      ),
      s.error
        ? Alert(h, {
            color: "danger",
            variant: "soft",
            title: "Search error",
            description: s.error
          })
        : null,
      rows.length === 0 && !s.pfSearching
        ? EmptyMessage(h, {
            icon: "globe",
            title: "No matching swarms found",
            description: "Enter a Hugging Face org or model name above and press Search."
          })
        : h.div.class("flex flex-col gap-2").children(
            ...rows.map((row) => {
              const isExpanded = s.pfExpandedRepoId === row.repoId
              const repoFiles =
                isExpanded && s.pfRepoInfo?.repoId === row.repoId ? s.pfRepoInfo.files : []
              return h.div
                .key(row.repoId)
                .class("rounded-md border border-subtle p-2.5 flex flex-col gap-2")
                .attrs({ "data-testid": "swarm-pf-result-row" })
                .children(
                  h.div.class("flex items-center justify-between gap-2 flex-wrap").children(
                    h.div.class("flex items-center gap-2 min-w-0 flex-wrap").children(
                      h.span.class("font-mono text-xs font-semibold text-primary").children(row.repoId),
                      row.sizeLabel
                        ? Badge(h, {
                            size: "sm",
                            variant: "soft",
                            color: "secondary",
                            children: row.sizeLabel
                          })
                        : null,
                      Badge(h, {
                        size: "sm",
                        variant: "soft",
                        color: row.seeders > 0 ? "success" : "secondary",
                        pill: true,
                        children: `${row.seeders} seed${row.seeders === 1 ? "" : "s"}`
                      }),
                      Badge(h, {
                        size: "sm",
                        variant: "outline",
                        color: row.source === "offline_index" ? "info" : "secondary",
                        children:
                          row.source === "both"
                            ? "PirateFace + Offline"
                            : row.source === "offline_index"
                              ? "Offline Shard"
                              : "PirateFace"
                      })
                    ),
                    h.div.class("flex items-center gap-1.5 shrink-0").children(
                      Button(h, {
                        size: "xs",
                        variant: "outline",
                        color: "secondary",
                        attrs: { "data-testid": `swarm-pf-inspect-${row.repoId}` },
                        onClick: AppMsg.SwarmPfClickedInspectRepo({ repoId: row.repoId }),
                        children: isExpanded ? "Hide Files" : "Files"
                      }),
                      Button(h, {
                        size: "xs",
                        variant: "solid",
                        color: "primary",
                        disabled: s.busy,
                        attrs: { "data-testid": `swarm-pf-download-${row.repoId}` },
                        onClick: AppMsg.SwarmPfClickedDownload({
                          repoId: row.repoId,
                          ...(row.magnet ? { magnet: row.magnet } : {}),
                          ...(row.webseed ? { webseedUrl: row.webseed } : {})
                        }),
                        children: [
                          Icon(h, { name: "download", size: 12 }),
                          h.span("Swarm Download")
                        ]
                      })
                    )
                  ),
                  isExpanded
                    ? h.div
                        .class("border-t border-subtle pt-2 flex flex-col gap-1.5")
                        .attrs({ "data-testid": "swarm-pf-repo-files" })
                        .children(
                          s.pfRepoLoading
                            ? h.span.class("text-xs text-tertiary").children("Loading repository files…")
                            : repoFiles.length === 0
                              ? h.span
                                  .class("text-xs text-tertiary")
                                  .children("No individual file manifest returned; use Swarm Download above.")
                              : h.div.class("flex flex-col gap-1").children(
                                  ...repoFiles.map((rf) =>
                                    h.div
                                      .key(rf.path)
                                      .class(
                                        "flex items-center justify-between gap-2 py-1 px-2 rounded bg-black/20 text-xs font-mono"
                                      )
                                      .children(
                                        h.span.class("truncate text-primary").children(rf.path),
                                        Button(h, {
                                          size: "xs",
                                          variant: "outline",
                                          color: "primary",
                                          disabled: s.busy,
                                          attrs: { "data-testid": "swarm-pf-download-file-btn" },
                                          onClick: AppMsg.SwarmPfClickedDownload({
                                            repoId: row.repoId,
                                            ...(s.pfRepoInfo?.magnet
                                              ? { magnet: s.pfRepoInfo.magnet }
                                              : row.magnet
                                                ? { magnet: row.magnet }
                                                : {}),
                                            pathInRepo: rf.path,
                                            ...(rf.sha256 ? { sha256: rf.sha256 } : {}),
                                            displayName: rf.path.split("/").pop() ?? rf.path
                                          }),
                                          children: "Download File"
                                        })
                                      )
                                  )
                                )
                        )
                    : null
                )
            })
          )
    ],
    footer: [
      Button(h, {
        size: "sm",
        variant: "outline",
        color: "secondary",
        onClick: AppMsg.SwarmClosedModal(),
        children: "Close"
      })
    ]
  })
}

const renderAddTransferModal = (h: Html.H<AppMsg>, model: AppModel) => {
  const s = model.swarm
  const inspected = s.addInspectedTorrent
  const canStart =
    !s.busy &&
    (s.addMagnetDraft.trim().length > 0 ||
      inspected !== null ||
      s.addWebseedDraft.trim().length > 0)

  return renderModalShell(h, {
    title: "Add Magnet URI or .torrent File",
    subtitle:
      "Download BEP 52 v2 / hybrid checkpoints directly into ~/.openagents/models/swarm/ and auto-seed read-only on completion.",
    testId: "swarm-modal-add",
    body: [
      h.div.class("flex items-center justify-between gap-2 flex-wrap").children(
        h.div.class("flex flex-col gap-0.5").children(
          h.span.class("text-xs font-medium text-primary").children("BitTorrent Metainfo (.torrent)"),
          h.span
            .class("text-xs text-tertiary")
            .children("Supports pure BEP 52 v2, hybrid v1+v2, and PirateFace external .torrent files.")
        ),
        Button(h, {
          size: "xs",
          variant: "outline",
          color: "primary",
          disabled: s.busy,
          attrs: { "data-testid": "swarm-add-pick-torrent-btn" },
          onClick: AppMsg.SwarmAddClickedPickTorrent(),
          children: [
            Icon(h, { name: "folder", size: 12 }),
            h.span("Choose .torrent File…")
          ]
        })
      ),
      inspected
        ? h.div
            .class("rounded-md border border-subtle p-2.5 flex flex-col gap-1.5 text-xs font-mono")
            .attrs({ "data-testid": "swarm-add-inspected-card" })
            .children(
              h.div.class("flex items-center justify-between gap-2 flex-wrap").children(
                h.span.class("text-primary font-semibold").children(inspected.name),
                Badge(h, {
                  size: "sm",
                  variant: "soft",
                  color: "success",
                  pill: true,
                  children: `${inspected.edition.toUpperCase()} · ${formatLocalBytes(inspected.totalBytes)}`
                })
              ),
              inspected.btmh
                ? h.span.class("text-tertiary truncate").children(`btmh: ${inspected.btmh}`)
                : null,
              inspected.btih
                ? h.span.class("text-tertiary truncate").children(`btih: ${inspected.btih}`)
                : null,
              inspected.files.length > 1
                ? h.div.class("flex flex-col gap-1 pt-1").children(
                    h.span.class("text-secondary").children("Select file in torrent:"),
                    ...inspected.files.map((f) =>
                      Button(h, {
                        size: "xs",
                        variant: s.addSelectedFilePath === f.path ? "soft" : "ghost",
                        color: s.addSelectedFilePath === f.path ? "primary" : "secondary",
                        className: "justify-start text-xs",
                        onClick: () =>
                          AppMsg.SwarmAddDraftChanged({
                            field: "selectedFilePath",
                            value: f.path
                          }),
                        children: [
                          h.span.class("truncate").children(f.path),
                          h.span.class("text-tertiary").children(`(${formatLocalBytes(f.bytes)})`)
                        ]
                      })
                    )
                  )
                : null
            )
        : null,
      h.div.class("flex flex-col gap-1").children(
        h.span.class("text-xs font-medium text-primary").children("Magnet URI (urn:btmh / urn:btih)"),
        Input(h, {
          size: "sm",
          value: s.addMagnetDraft,
          placeholder: "magnet:?xt=urn:btmh:1220...&dn=Model.gguf&tr=udp%3A%2F%2Ftracker.pirateface.co...",
          ariaLabel: "Magnet URI",
          testId: "swarm-add-magnet-input",
          onInput: (value) => AppMsg.SwarmAddDraftChanged({ field: "magnet", value })
        })
      ),
      h.div.class("flex flex-col gap-1").children(
        h.span
          .class("text-xs font-medium text-primary")
          .children("Optional HTTPS WebSeed / Hugging Face Fallback URL"),
        Input(h, {
          size: "sm",
          value: s.addWebseedDraft,
          placeholder: "https://huggingface.co/org/model/resolve/main/model.gguf",
          ariaLabel: "Optional HTTPS WebSeed fallback URL",
          testId: "swarm-add-webseed-input",
          onInput: (value) => AppMsg.SwarmAddDraftChanged({ field: "webseed", value })
        })
      ),
      h.div.class("flex flex-col gap-1").children(
        h.span.class("text-xs font-medium text-primary").children("Output File Name (Optional)"),
        Input(h, {
          size: "sm",
          value: s.addDisplayNameDraft,
          placeholder: "Auto-detected from .torrent / magnet dn=",
          ariaLabel: "Output file name",
          testId: "swarm-add-name-input",
          onInput: (value) => AppMsg.SwarmAddDraftChanged({ field: "displayName", value })
        })
      ),
      s.error
        ? Alert(h, {
            color: "danger",
            variant: "soft",
            title: "Cannot add transfer",
            description: s.error
          })
        : null
    ],
    footer: [
      Button(h, {
        size: "sm",
        variant: "outline",
        color: "secondary",
        onClick: AppMsg.SwarmClosedModal(),
        children: "Cancel"
      }),
      Button(h, {
        size: "sm",
        variant: "solid",
        color: "primary",
        disabled: !canStart,
        attrs: { "data-testid": "swarm-add-submit-btn" },
        onClick: AppMsg.SwarmAddSubmittedTransfer(),
        children: [
          Icon(h, { name: "download", size: 13 }),
          h.span(s.busy ? "Starting…" : "Start Swarm Download")
        ]
      })
    ]
  })
}

const renderPublishModal = (h: Html.H<AppMsg>, model: AppModel) => {
  const s = model.swarm
  const seededTorrents = (model.localModel?.swarmSeeding?.torrents ?? []).filter(
    (t) => t.filePath && !t.id.startsWith("dl:")
  )
  const preview = s.publishPreview
  const liveRes = s.publishResult
  const canRun =
    !s.busy &&
    s.publishRepoDraft.trim().includes("/") &&
    s.publishSelectedFiles.length > 0

  return renderModalShell(h, {
    title: "Publish Local Model to PirateFace Swarm",
    subtitle:
      "Builds canonical BEP 52 hybrid v1+v2 metainfo + 16 KiB Merkle proofs (O_RDONLY) via openagents-swarm submit.",
    testId: "swarm-modal-publish",
    body: [
      h.div.class("grid grid-cols-1 sm:grid-cols-2 gap-2.5").children(
        h.div.class("flex flex-col gap-1").children(
          h.span.class("text-xs font-medium text-primary").children("Repository ID (ORG/MODEL)"),
          Input(h, {
            size: "sm",
            value: s.publishRepoDraft,
            placeholder: "e.g. ggml-org/Inkling-2-Mini-GGUF",
            ariaLabel: "Publish repository ID",
            testId: "swarm-publish-repo-input",
            onInput: (value) => AppMsg.SwarmPublishDraftChanged({ field: "repo", value })
          })
        ),
        h.div.class("flex flex-col gap-1").children(
          h.span.class("text-xs font-medium text-primary").children("Quantization Tag (Optional)"),
          Input(h, {
            size: "sm",
            value: s.publishQuantDraft,
            placeholder: "e.g. Q4_K_M, IQ4_NL, BF16",
            ariaLabel: "Publish quantization tag",
            testId: "swarm-publish-quant-input",
            onInput: (value) => AppMsg.SwarmPublishDraftChanged({ field: "quant", value })
          })
        ),
        h.div.class("flex flex-col gap-1").children(
          h.span.class("text-xs font-medium text-primary").children("HF Revision / Commit (Optional)"),
          Input(h, {
            size: "sm",
            value: s.publishRevisionDraft,
            placeholder: "main or 40-char commit SHA",
            ariaLabel: "Publish revision",
            testId: "swarm-publish-revision-input",
            onInput: (value) => AppMsg.SwarmPublishDraftChanged({ field: "revision", value })
          })
        ),
        h.div.class("flex flex-col gap-1").children(
          h.span.class("text-xs font-medium text-primary").children("SPDX License"),
          Input(h, {
            size: "sm",
            value: s.publishLicenseDraft,
            placeholder: "apache-2.0",
            ariaLabel: "Publish license",
            testId: "swarm-publish-license-input",
            onInput: (value) => AppMsg.SwarmPublishDraftChanged({ field: "license", value })
          })
        )
      ),
      h.div.class("flex items-center justify-between gap-2 flex-wrap").children(
        h.div.class("flex items-center gap-2 text-xs text-secondary").children(
          Switch(h, {
            checked: s.publishDirect,
            ariaLabel: "Direct community publish without Hugging Face LFS cross-check",
            testId: "swarm-publish-direct-switch",
            onCheckedChange: (checked) => AppMsg.SwarmPublishToggledDirect({ checked })
          }),
          h.span("Direct publish (--direct, skip Hugging Face LFS upstream requirement)")
        ),
        Button(h, {
          size: "xs",
          variant: "outline",
          color: "secondary",
          attrs: { "data-testid": "swarm-publish-pick-files-btn" },
          onClick: AppMsg.SwarmPublishClickedPickFiles(),
          children: [
            Icon(h, { name: "folder-plus", size: 12 }),
            h.span("Choose Weight Files…")
          ]
        })
      ),
      h.div.class("flex flex-col gap-1.5").children(
        h.span
          .class("text-xs font-medium text-primary")
          .children(`Selected Weight Files (${s.publishSelectedFiles.length})`),
        seededTorrents.length > 0
          ? h.div
              .class("max-h-36 overflow-auto rounded-md border border-subtle p-2 flex flex-col gap-1.5")
              .children(
                ...seededTorrents.map((t) => {
                  const checked = s.publishSelectedFiles.includes(t.filePath)
                  return h.div
                    .key(t.filePath)
                    .class("flex items-center justify-between gap-2 text-xs")
                    .children(
                      Checkbox(h, {
                        key: `publish-seed-${t.id || t.filePath}`,
                        checked,
                        label: t.displayName,
                        onCheckedChange: () =>
                          AppMsg.SwarmPublishToggledSeededFile({ filePath: t.filePath })
                      }),
                      h.span
                        .class("font-mono text-tertiary shrink-0")
                        .children(formatLocalBytes(t.totalBytes))
                    )
                })
              )
          : null,
        ...s.publishSelectedFiles
          .filter((fp) => !seededTorrents.some((t) => t.filePath === fp))
          .map((fp) =>
            h.div
              .key(fp)
              .class("flex items-center justify-between gap-2 text-xs font-mono px-2 py-1 rounded border border-subtle")
              .children(
                h.span.class("truncate text-primary").children(fp),
                Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  onClick: AppMsg.SwarmPublishToggledSeededFile({ filePath: fp }),
                  children: "Remove"
                })
              )
          )
      ),
      preview
        ? h.div
            .class("rounded-md border border-subtle p-3 flex flex-col gap-2 text-xs font-mono")
            .attrs({ "data-testid": "swarm-publish-preview-card" })
            .children(
              h.div.class("flex items-center justify-between gap-2 flex-wrap").children(
                h.span.class("font-semibold text-primary").children(`Dry-Run Preview · ${preview.repo}`),
                Badge(h, {
                  size: "sm",
                  variant: "soft",
                  color: "success",
                  pill: true,
                  children: `Hybrid v1+v2 · ${formatLocalBytes(preview.totalBytes)}`
                })
              ),
              h.div.class("text-tertiary flex flex-col gap-0.5").children(
                h.span.class("truncate").children(`btih (v1): ${preview.btih}`),
                h.span.class("truncate").children(`btmh (v2): ${preview.btmh}`),
                h.span(
                  `piece_length: ${formatLocalBytes(preview.pieceLength)} · license: ${preview.license ?? (s.publishLicenseDraft || "auto")}`
                )
              ),
              ...preview.files.map((f) =>
                h.div
                  .key(f.path)
                  .class("rounded bg-black/25 p-2 flex flex-col gap-0.5")
                  .children(
                    h.div.class("flex items-center justify-between gap-2").children(
                      h.span.class("text-primary font-medium").children(f.path),
                      Badge(h, {
                        size: "sm",
                        variant: "soft",
                        color: f.merkleProofVerified ? "success" : "danger",
                        children: f.merkleProofVerified
                          ? `Merkle Proof OK (depth ${f.merkleProofDepth}) · LFS SHA-256 Ready`
                          : "Merkle Proof Failed"
                      })
                    ),
                    h.span.class("text-tertiary truncate").children(`sha256:      ${f.sha256}`),
                    h.span.class("text-tertiary truncate").children(`pieces_root: ${f.piecesRoot}`)
                  )
              )
            )
        : null,
      liveRes
        ? Alert(h, {
            color: liveRes.ok ? "success" : "danger",
            variant: "soft",
            title: liveRes.ok
              ? `Published ${liveRes.repo} (${liveRes.listingStatus})`
              : "Publish failed",
            description: liveRes.ok
              ? `btmh ${liveRes.btmh.slice(0, 16)}… · ${liveRes.challengedBlocks ?? 0} challenged 16 KiB Merkle blocks verified.`
              : (liveRes.error ?? "Submission failed.")
          })
        : null,
      s.error
        ? Alert(h, {
            color: "danger",
            variant: "soft",
            title: "Publish error",
            description: s.error
          })
        : null
    ],
    footer: [
      Button(h, {
        size: "sm",
        variant: "outline",
        color: "secondary",
        onClick: AppMsg.SwarmClosedModal(),
        children: "Close"
      }),
      Button(h, {
        size: "sm",
        variant: "outline",
        color: "primary",
        disabled: !canRun,
        attrs: { "data-testid": "swarm-publish-dryrun-btn" },
        onClick: AppMsg.SwarmPublishClickedDryRun(),
        children: s.busy && preview === null ? "Hashing BEP 52…" : "Preview Dry Run"
      }),
      Button(h, {
        size: "sm",
        variant: "solid",
        color: "primary",
        disabled: !canRun,
        attrs: { "data-testid": "swarm-publish-submit-btn" },
        onClick: AppMsg.SwarmPublishClickedSubmitLive(),
        children: [
          Icon(h, { name: "upload", size: 13 }),
          h.span(s.busy && preview !== null ? "Publishing…" : "Publish Live")
        ]
      })
    ]
  })
}

export const renderSwarmActiveModal = (h: Html.H<AppMsg>, model: AppModel) => {
  switch (model.swarm.modal) {
    case "search":
      return renderPirateFaceSearchModal(h, model)
    case "add":
      return renderAddTransferModal(h, model)
    case "publish":
      return renderPublishModal(h, model)
    case "none":
      return null
  }
}
