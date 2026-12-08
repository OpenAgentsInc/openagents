// Firm reason: 6 (Swarm sheets: find models, add a transfer and publish a model, as shadowless 12px sheets with at most 3 fields before Advanced #14371, Darklit #14433).
import type { View } from "effect/ui"
import { Html } from "effect/ui/html"
import { Advanced, PanelHeader, RingGlyph, Row, RowList } from "@openagentsinc/ui"
import { SwarmEmpty } from "@openagentsinc/ui/desktop-kit"
import { Icon } from "@openagentsinc/ui/icons"
import { Button, Checkbox, Input, Switch } from "@openagentsinc/ui/primitives"
import { formatLocalBytes } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import type { AppModel } from "../schemas.ts"

type Child = View.Input<AppMsg, never>

const renderSheet = (
  h: Html.H<AppMsg>,
  opts: {
    readonly title: string
    readonly testId: string
    readonly body: ReadonlyArray<Child>
    readonly footer?: ReadonlyArray<Child> | undefined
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
      h.div.class("oa-swarm-modal-card").children(
        PanelHeader(h, { title: opts.title, onClose: AppMsg.SwarmClosedModal() }),
        h.div.class("oa-swarm-modal-body").children(...opts.body),
        opts.footer !== undefined && opts.footer.length > 0
          ? h.div.class("oa-swarm-modal-footer").children(...opts.footer)
          : null
      )
    )

const field = (h: Html.H<AppMsg>, label: string, control: Child) =>
  h.label.class("oa-swarm-field").children(
    h.span.class("oa-swarm-field-label").children(label),
    control
  )

const raw = (h: Html.H<AppMsg>, value: string) =>
  h.span.class("oa-swarm-raw font-mono").attrs({ title: value }).children(value)

const errorLine = (h: Html.H<AppMsg>, text: string | null) =>
  text
    ? h.div
        .class("oa-swarm-notice")
        .attrs({ role: "alert", "data-testid": "swarm-sheet-error" })
        .children(RingGlyph(h, { state: "semantic", tone: "alert", label: "Failed" }), h.span(text))
    : null

const sheetAdvanced = (h: Html.H<AppMsg>, model: AppModel, children: ReadonlyArray<Child>) =>
  Advanced(h, {
    key: `swarm-sheet-advanced-${model.swarm.modal}`,
    open: model.swarm.sheetAdvancedOpen,
    onOpenChange: (open) => AppMsg.SwarmToggledSheetAdvanced({ open }),
    testId: "swarm-sheet-advanced",
    children: h.div.class("oa-swarm-details").children(...children)
  })

const renderFindSheet = (h: Html.H<AppMsg>, model: AppModel) => {
  const s = model.swarm
  const rows = s.pfSearchResult?.results ?? []
  return renderSheet(h, {
    title: "Find",
    testId: "swarm-modal-search",
    body: [
      h.form
        .class("oa-swarm-control-row")
        .on("submit", () => AppMsg.SwarmPfSubmittedSearch({ syncIndex: false }), {
          preventDefault: true
        })
        .children(
          h.div.class("flex-1 min-w-0").children(
            Input(h, {
              size: "sm",
              value: s.pfQuery,
              placeholder: "qwen, llama, gguf",
              ariaLabel: "Search models",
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
            loading: s.pfSearching,
            attrs: { "data-testid": "swarm-pf-search-submit" },
            children: "Search"
          })
        ),
      errorLine(h, s.error),
      rows.length === 0 && !s.pfSearching
        ? SwarmEmpty(h, { words: "No results" })
        : RowList(h, {
            label: "Results",
            children: rows.flatMap((row) => {
              const expanded = s.pfExpandedRepoId === row.repoId
              const repoFiles =
                expanded && s.pfRepoInfo?.repoId === row.repoId ? s.pfRepoInfo.files : []
              const fileMagnet = s.pfRepoInfo?.magnet
                ? { magnet: s.pfRepoInfo.magnet }
                : row.magnet
                  ? { magnet: row.magnet }
                  : {}
              return [
                Row(h, {
                  key: `pf-${row.repoId}`,
                  ring:
                    row.seeders > 0
                      ? { state: "semantic", tone: "ok", label: `${row.seeders} seeds` }
                      : { state: "idle", label: "No seeds" },
                  pair: {
                    primary: row.repoId,
                    muted: row.sizeLabel || `${row.seeders} seeds`
                  },
                  size: "settings",
                  selected: expanded,
                  onSelect: AppMsg.SwarmPfClickedInspectRepo({ repoId: row.repoId }),
                  testId: `swarm-pf-result-${row.repoId}`,
                  control: Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    disabled: s.busy,
                    attrs: { "data-testid": `swarm-pf-download-${row.repoId}` },
                    onClick: AppMsg.SwarmPfClickedDownload({
                      repoId: row.repoId,
                      ...(row.magnet ? { magnet: row.magnet } : {}),
                      ...(row.webseed ? { webseedUrl: row.webseed } : {})
                    }),
                    children: "Download"
                  })
                }),
                ...(expanded
                  ? s.pfRepoLoading
                    ? [Row(h, { key: `pf-loading-${row.repoId}`, ring: { state: "working" }, label: "Loading", className: "oa-swarm-row-nested" })]
                    : repoFiles.map((rf) =>
                        Row(h, {
                          key: `pf-file-${rf.path}`,
                          label: rf.path.split("/").pop() ?? rf.path,
                          className: "oa-swarm-row-nested",
                          testId: "swarm-pf-repo-file",
                          control: Button(h, {
                            size: "xs",
                            variant: "ghost",
                            color: "secondary",
                            disabled: s.busy,
                            attrs: { "data-testid": "swarm-pf-download-file-btn" },
                            onClick: AppMsg.SwarmPfClickedDownload({
                              repoId: row.repoId,
                              ...fileMagnet,
                              pathInRepo: rf.path,
                              ...(rf.sha256 ? { sha256: rf.sha256 } : {}),
                              displayName: rf.path.split("/").pop() ?? rf.path
                            }),
                            children: "Download"
                          })
                        })
                      )
                  : [])
              ]
            })
          }),
      sheetAdvanced(h, model, [
        Row(h, {
          label: "Offline only",
          control: Switch(h, {
            checked: s.pfOfflineOnly,
            ariaLabel: "Offline only",
            testId: "swarm-pf-offline-switch",
            onCheckedChange: (checked) => AppMsg.SwarmPfToggledOffline({ checked })
          })
        }),
        Row(h, {
          label: "Offline index",
          control: Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            disabled: s.pfSearching,
            attrs: { "data-testid": "swarm-pf-sync-index-btn" },
            onClick: AppMsg.SwarmPfSubmittedSearch({ syncIndex: true }),
            children: "Sync"
          })
        }),
        s.pfSearchResult
          ? raw(
              h,
              `Online: ${s.pfSearchResult.onlineOutcome} · offline index: ${s.pfSearchResult.offlineEntries} repos`
            )
          : null,
        ...rows.map((row) =>
          raw(
            h,
            `${row.repoId}: ${row.source === "both" ? "PirateFace + offline" : row.source === "offline_index" ? "offline shard" : "PirateFace"}`
          )
        )
      ])
    ]
  })
}

const renderAddSheet = (h: Html.H<AppMsg>, model: AppModel) => {
  const s = model.swarm
  const inspected = s.addInspectedTorrent
  const canStart =
    !s.busy &&
    (s.addMagnetDraft.trim().length > 0 ||
      inspected !== null ||
      s.addWebseedDraft.trim().length > 0)

  return renderSheet(h, {
    title: "Add",
    testId: "swarm-modal-add",
    body: [
      field(
        h,
        "Magnet link",
        Input(h, {
          size: "sm",
          value: s.addMagnetDraft,
          placeholder: "magnet:?xt=…",
          ariaLabel: "Magnet link",
          testId: "swarm-add-magnet-input",
          onInput: (value) => AppMsg.SwarmAddDraftChanged({ field: "magnet", value })
        })
      ),
      Row(h, {
        label: inspected ? inspected.name : "Torrent file",
        ring: inspected ? { state: "semantic", tone: "ok", label: "Ready" } : { state: "idle" },
        testId: "swarm-add-inspected-card",
        control: Button(h, {
          size: "xs",
          variant: "ghost",
          color: "secondary",
          disabled: s.busy,
          attrs: { "data-testid": "swarm-add-pick-torrent-btn" },
          onClick: AppMsg.SwarmAddClickedPickTorrent(),
          children: "Choose file"
        })
      }),
      inspected && inspected.files.length > 1
        ? RowList(h, {
            label: "Files in torrent",
            children: inspected.files.map((f) =>
              Row(h, {
                key: `add-file-${f.path}`,
                pair: { primary: f.path.split("/").pop() ?? f.path, muted: formatLocalBytes(f.bytes) },
                selected: s.addSelectedFilePath === f.path,
                className: "oa-swarm-row-nested",
                onSelect: AppMsg.SwarmAddDraftChanged({ field: "selectedFilePath", value: f.path })
              })
            )
          })
        : null,
      errorLine(h, s.error),
      sheetAdvanced(h, model, [
        field(
          h,
          "Mirror URL",
          Input(h, {
            size: "sm",
            value: s.addWebseedDraft,
            placeholder: "https://…",
            ariaLabel: "Mirror URL",
            testId: "swarm-add-webseed-input",
            onInput: (value) => AppMsg.SwarmAddDraftChanged({ field: "webseed", value })
          })
        ),
        field(
          h,
          "File name",
          Input(h, {
            size: "sm",
            value: s.addDisplayNameDraft,
            placeholder: "model.gguf",
            ariaLabel: "File name",
            testId: "swarm-add-name-input",
            onInput: (value) => AppMsg.SwarmAddDraftChanged({ field: "displayName", value })
          })
        ),
        ...(inspected
          ? [
              raw(h, `${inspected.edition.toUpperCase()} · ${formatLocalBytes(inspected.totalBytes)}`),
              inspected.btmh ? raw(h, `btmh: ${inspected.btmh}`) : null,
              inspected.btih ? raw(h, `btih: ${inspected.btih}`) : null
            ]
          : [])
      ])
    ],
    footer: [
      Button(h, {
        size: "sm",
        variant: "ghost",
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
        children: s.busy ? "Starting" : "Download"
      })
    ]
  })
}

const renderPublishSheet = (h: Html.H<AppMsg>, model: AppModel) => {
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

  return renderSheet(h, {
    title: "Publish",
    testId: "swarm-modal-publish",
    body: [
      field(
        h,
        "Repository",
        Input(h, {
          size: "sm",
          value: s.publishRepoDraft,
          placeholder: "org/model",
          ariaLabel: "Repository",
          testId: "swarm-publish-repo-input",
          onInput: (value) => AppMsg.SwarmPublishDraftChanged({ field: "repo", value })
        })
      ),
      Row(h, {
        label: `${s.publishSelectedFiles.length} ${s.publishSelectedFiles.length === 1 ? "file" : "files"}`,
        control: Button(h, {
          size: "xs",
          variant: "ghost",
          color: "secondary",
          attrs: { "data-testid": "swarm-publish-pick-files-btn" },
          onClick: AppMsg.SwarmPublishClickedPickFiles(),
          children: "Choose files"
        })
      }),
      RowList(h, {
        label: "Files",
        children: [
          ...seededTorrents.map((t) =>
            Row(h, {
              key: `publish-${t.filePath}`,
              className: "oa-swarm-row-nested",
              control: Checkbox(h, {
                key: `publish-seed-${t.id || t.filePath}`,
                checked: s.publishSelectedFiles.includes(t.filePath),
                label: t.displayName,
                onCheckedChange: () => AppMsg.SwarmPublishToggledSeededFile({ filePath: t.filePath })
              })
            })
          ),
          ...s.publishSelectedFiles
            .filter((fp) => !seededTorrents.some((t) => t.filePath === fp))
            .map((fp) =>
              Row(h, {
                key: `publish-picked-${fp}`,
                label: fp.split("/").pop() ?? fp,
                className: "oa-swarm-row-nested",
                control: Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  uniform: true,
                  attrs: { "aria-label": "Remove" },
                  onClick: AppMsg.SwarmPublishToggledSeededFile({ filePath: fp }),
                  children: Icon(h, { name: "x", size: 14 })
                })
              })
            )
        ]
      }),
      preview
        ? h.div
            .class("oa-swarm-raw-block")
            .attrs({ "data-testid": "swarm-publish-preview-card" })
            .children(
              Row(h, {
                ring: preview.files.every((f) => f.merkleProofVerified)
                  ? { state: "semantic", tone: "ok", label: "Ready" }
                  : { state: "semantic", tone: "alert", label: "Failed" },
                pair: { primary: "Preview", muted: formatLocalBytes(preview.totalBytes) }
              }),
              raw(h, `${preview.repo} · hybrid v1+v2`),
              raw(h, `btih (v1): ${preview.btih}`),
              raw(h, `btmh (v2): ${preview.btmh}`),
              raw(
                h,
                `piece_length: ${formatLocalBytes(preview.pieceLength)} · license: ${preview.license ?? (s.publishLicenseDraft || "auto")}`
              ),
              ...preview.files.flatMap((f) => [
                raw(
                  h,
                  `${f.path}: ${f.merkleProofVerified ? `Merkle Proof OK (depth ${f.merkleProofDepth})` : "Merkle Proof Failed"}`
                ),
                raw(h, `sha256: ${f.sha256}`),
                raw(h, `pieces_root: ${f.piecesRoot}`)
              ])
            )
        : null,
      liveRes
        ? h.div
            .class("oa-swarm-notice")
            .attrs({ role: "status", "data-testid": "swarm-publish-result" })
            .children(
              RingGlyph(h, {
                state: "semantic",
                tone: liveRes.ok ? "ok" : "alert",
                label: liveRes.ok ? "Published" : "Failed"
              }),
              h.span(liveRes.ok ? `Published ${liveRes.repo}.` : (liveRes.error ?? "Publishing failed."))
            )
        : null,
      errorLine(h, s.error),
      sheetAdvanced(h, model, [
        field(
          h,
          "Quantization",
          Input(h, {
            size: "sm",
            value: s.publishQuantDraft,
            placeholder: "Q4_K_M",
            ariaLabel: "Quantization",
            testId: "swarm-publish-quant-input",
            onInput: (value) => AppMsg.SwarmPublishDraftChanged({ field: "quant", value })
          })
        ),
        field(
          h,
          "Revision",
          Input(h, {
            size: "sm",
            value: s.publishRevisionDraft,
            placeholder: "main",
            ariaLabel: "Revision",
            testId: "swarm-publish-revision-input",
            onInput: (value) => AppMsg.SwarmPublishDraftChanged({ field: "revision", value })
          })
        ),
        field(
          h,
          "License",
          Input(h, {
            size: "sm",
            value: s.publishLicenseDraft,
            placeholder: "apache-2.0",
            ariaLabel: "License",
            testId: "swarm-publish-license-input",
            onInput: (value) => AppMsg.SwarmPublishDraftChanged({ field: "license", value })
          })
        ),
        Row(h, {
          label: "Skip upstream check",
          control: Switch(h, {
            checked: s.publishDirect,
            ariaLabel: "Skip upstream check",
            testId: "swarm-publish-direct-switch",
            onCheckedChange: (checked) => AppMsg.SwarmPublishToggledDirect({ checked })
          })
        }),
        liveRes?.ok
          ? raw(
              h,
              `${liveRes.listingStatus} · btmh ${liveRes.btmh.slice(0, 16)}… · ${liveRes.challengedBlocks ?? 0} challenged 16 KiB Merkle blocks`
            )
          : null
      ])
    ],
    footer: [
      Button(h, {
        size: "sm",
        variant: "ghost",
        color: "secondary",
        disabled: !canRun,
        attrs: { "data-testid": "swarm-publish-dryrun-btn" },
        onClick: AppMsg.SwarmPublishClickedDryRun(),
        children: s.busy && preview === null ? "Checking" : "Preview"
      }),
      Button(h, {
        size: "sm",
        variant: "solid",
        color: "primary",
        disabled: !canRun,
        attrs: { "data-testid": "swarm-publish-submit-btn" },
        onClick: AppMsg.SwarmPublishClickedSubmitLive(),
        children: s.busy && preview !== null ? "Publishing" : "Publish"
      })
    ]
  })
}

export const renderSwarmActiveModal = (h: Html.H<AppMsg>, model: AppModel) => {
  switch (model.swarm.modal) {
    case "search":
      return renderFindSheet(h, model)
    case "add":
      return renderAddSheet(h, model)
    case "publish":
      return renderPublishSheet(h, model)
    case "none":
      return null
  }
}
