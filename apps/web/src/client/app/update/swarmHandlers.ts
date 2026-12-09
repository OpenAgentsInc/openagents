// Firm reason: 6 (Effect v4 update handlers for the Desktop BitTorrent v1+v2 BEP 52 Swarm Client #14371).
import { isNarrowViewport, syncAvailableModelsWithLocalSnapshot } from "../helpers.ts"
import { appendSwarmThroughputSample, type AppLocalModelSnapshot } from "../schemas.ts"
import {
  copySwarmValueCmd,
  runSwarmAddTransferCmd,
  runSwarmLoadPiratefacePyramidCmd,
  runSwarmPickPublishFilesCmd,
  runSwarmPickTorrentCmd,
  runSwarmRepoInfoCmd,
  runSwarmSearchCmd,
  runSwarmSetDownloadLimitCmd,
  runSwarmSubmitCmd,
  runSwarmTorrentActionCmd
} from "../swarmCommands.ts"
import { defineAppUpdateHandlers } from "./types.ts"

const resolveNextSelectedTorrentId = (
  currentSelected: string | null,
  snapshot: AppLocalModelSnapshot | null
): string | null => {
  const torrents = snapshot?.swarmSeeding?.torrents ?? []
  if (torrents.length === 0) return currentSelected
  if (currentSelected && torrents.some((t) => t.id === currentSelected)) {
    return currentSelected
  }
  return torrents[0]!.id
}

export const swarmHandlers = defineAppUpdateHandlers({
  MeshOpenedView: ($) => {
    const closeAfter = isNarrowViewport()
    return $.evolve({
      activeView: "mesh" as const,
      settingsOpen: false,
      ...(closeAfter ? { sidebarOpen: false } : {})
    })
  },

  SwarmOpenedView: ($, { hostId }) => {
    const selectedTorrentId = resolveNextSelectedTorrentId(
      $.model.swarm.selectedTorrentId,
      $.model.localModel
    )
    const closeAfter = isNarrowViewport()
    const nextHostId =
      hostId && hostId.trim().length > 0 ? hostId.trim() : $.model.swarm.readOnlyHostId
    return $.evolve({
      activeView: "swarm" as const,
      settingsOpen: false,
      ...(closeAfter ? { sidebarOpen: false } : {}),
      swarm: {
        ...$.model.swarm,
        selectedTorrentId,
        readOnlyHostId: nextHostId,
        error: null
      }
    })
  },

  SwarmReadOnlySelectedHost: ($, { hostId }) =>
    $.evolve({
      swarm: {
        ...$.model.swarm,
        readOnlyHostId: hostId
      }
    }),

  SwarmReadOnlyToggledRow: ($, { torrentId }) => {
    const exists = $.model.swarm.readOnlyExpandedIds.includes(torrentId)
    const nextIds = exists
      ? $.model.swarm.readOnlyExpandedIds.filter((id) => id !== torrentId)
      : [...$.model.swarm.readOnlyExpandedIds, torrentId]
    return $.evolve({
      swarm: {
        ...$.model.swarm,
        readOnlyExpandedIds: nextIds
      }
    })
  },

  SwarmToggledBundle: ($, { bundleKey }) => {
    const exists = $.model.swarm.collapsedBundles.includes(bundleKey)
    const nextCollapsed = exists
      ? $.model.swarm.collapsedBundles.filter((k) => k !== bundleKey)
      : [...$.model.swarm.collapsedBundles, bundleKey]
    return $.evolve({
      swarm: {
        ...$.model.swarm,
        collapsedBundles: nextCollapsed
      }
    })
  },

  SwarmFilterTabSelected: ($, { tab }) =>
    $.evolve({ swarm: { ...$.model.swarm, filterTab: tab } }),

  SwarmSearchFilterChanged: ($, { value }) =>
    $.evolve({ swarm: { ...$.model.swarm, searchFilter: value } }),

  SwarmSortColumnClicked: ($, { column }) => {
    const same = $.model.swarm.sortColumn === column
    const sortDir = same ? ($.model.swarm.sortDir === "asc" ? "desc" : "asc") : "desc"
    return $.evolve({
      swarm: { ...$.model.swarm, sortColumn: column, sortDir }
    })
  },

  SwarmSelectedTorrent: ($, { torrentId }) => {
    const same = $.model.swarm.inspectorOpen && $.model.swarm.selectedTorrentId === torrentId
    return $.evolve({
      swarm: { ...$.model.swarm, selectedTorrentId: torrentId, inspectorOpen: !same }
    })
  },

  SwarmClosedInspector: ($) =>
    $.evolve({ swarm: { ...$.model.swarm, inspectorOpen: false } }),

  SwarmToggledDetails: ($, { open }) =>
    $.evolve({ swarm: { ...$.model.swarm, detailsOpen: open } }),

  SwarmToggledAdvanced: ($, { open }) =>
    $.evolve({ swarm: { ...$.model.swarm, advancedOpen: open } }),

  SwarmRewardsSelected: ($, { open }) =>
    $.evolve({ swarm: { ...$.model.swarm, rewardsOpen: open, inspectorOpen: open ? false : $.model.swarm.inspectorOpen } }),

  SwarmGraphChanged: ($, { state }) => {
    const shouldFetchPyramid =
      state.view === "graph" &&
      $.model.swarm.graphMode === "global" &&
      $.model.swarm.pfPyramid === null &&
      !$.model.swarm.pfPyramidLoading
    const tr = $.evolve({
      swarm: {
        ...$.model.swarm,
        rewardsOpen: false,
        graph: state,
        ...(shouldFetchPyramid ? { pfPyramidLoading: true, pfPyramidError: null } : {})
      }
    })
    return shouldFetchPyramid ? tr.run(runSwarmLoadPiratefacePyramidCmd.make()) : tr
  },

  SwarmGraphModeSelected: ($, { mode }) => {
    const shouldFetchPyramid =
      mode === "global" &&
      $.model.swarm.pfPyramid === null &&
      !$.model.swarm.pfPyramidLoading
    const tr = $.evolve({
      swarm: {
        ...$.model.swarm,
        graphMode: mode,
        ...(shouldFetchPyramid ? { pfPyramidLoading: true, pfPyramidError: null } : {})
      }
    })
    return shouldFetchPyramid ? tr.run(runSwarmLoadPiratefacePyramidCmd.make()) : tr
  },

  SwarmPiratefacePyramidRequested: ($) =>
    $.evolve({
      swarm: {
        ...$.model.swarm,
        pfPyramidLoading: true,
        pfPyramidError: null
      }
    }).run(runSwarmLoadPiratefacePyramidCmd.make()),

  SwarmPiratefacePyramidSettled: ($, { error, ok, view }) =>
    $.evolve({
      swarm: {
        ...$.model.swarm,
        pfPyramidLoading: false,
        pfPyramid: ok && view ? view : $.model.swarm.pfPyramid,
        pfPyramidError: ok ? null : error
      }
    }),

  SwarmPiratefacePyramidHovered: ($, { groupId }) =>
    $.evolve({
      swarm: {
        ...$.model.swarm,
        pfPyramidHoveredId: groupId
      }
    }),

  SwarmPiratefacePyramidSelected: ($, { groupId }) => {
    const next = $.model.swarm.pfPyramidSelectedId === groupId ? null : groupId
    return $.evolve({
      swarm: {
        ...$.model.swarm,
        pfPyramidSelectedId: next
      }
    })
  },

  SwarmGraphOpenedTransfer: ($, { torrentId }) =>
    $.evolve({
      swarm: {
        ...$.model.swarm,
        graph: { ...$.model.swarm.graph, selectedId: null, view: "list" as const },
        selectedTorrentId: torrentId,
        inspectorOpen: true
      }
    }),

  SwarmToggledSheetAdvanced: ($, { open }) =>
    $.evolve({ swarm: { ...$.model.swarm, sheetAdvancedOpen: open } }),

  SwarmInspectorTabSelected: ($, { tab }) =>
    $.evolve({ swarm: { ...$.model.swarm, inspectorTab: tab } }),

  SwarmSelectedDownloadLimit: ($, { value }) => {
    const parsed = Number(value)
    const maxDownloadMbps = Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : 0
    return $.evolve({ swarm: { ...$.model.swarm, error: null } }).run(
      runSwarmSetDownloadLimitCmd.make({ maxDownloadMbps })
    )
  },

  SwarmCopiedValue: ($, { key, text }) =>
    $.evolve({ swarm: { ...$.model.swarm, copiedKey: key } }).run(
      copySwarmValueCmd.make({ key, text })
    ),

  SwarmCopiedReset: ($, { key }) =>
    $.model.swarm.copiedKey === key
      ? $.evolve({ swarm: { ...$.model.swarm, copiedKey: null } })
      : $.model,

  SwarmDismissedBanner: ($) =>
    $.evolve({ swarm: { ...$.model.swarm, notice: null, error: null } }),

  SwarmClickedAction: ($, { action, filePath, torrentId }) => {
    const noticeByAction: Record<string, string> = {
      verify: "Checking the file on disk.",
      reannounce: "Asked peers again.",
      reannounceAll: "Asked peers again.",
      detach: "Stopped seeding. The file stays on disk."
    }
    return $.evolve({
      swarm: { ...$.model.swarm, busy: true, error: null, notice: null }
    }).run(
      runSwarmTorrentActionCmd.make({
        action,
        ...(torrentId ? { torrentId } : {}),
        ...(filePath ? { filePath } : {}),
        ...(noticeByAction[action] ? { successNotice: noticeByAction[action] } : {})
      })
    )
  },

  SwarmActionSettled: ($, { error, notice, snapshot }) => {
    const nextLm = snapshot ?? $.model.localModel
    const nextHistory =
      snapshot?.swarmSeeding !== undefined
        ? appendSwarmThroughputSample(
            $.model.swarm.throughputHistory,
            snapshot.swarmSeeding.downloadBytesPerSec ?? 0,
            snapshot.swarmSeeding.uploadBytesPerSec
          )
        : $.model.swarm.throughputHistory
    return $.evolve({
      ...(snapshot !== null
        ? {
            localModel: snapshot,
            availableModels: syncAvailableModelsWithLocalSnapshot(
              $.model.availableModels,
              snapshot,
              $.model.ergoStatus,
              $.model.subqStatus,
              $.model.fireworksStatus
            )
          }
        : {}),
      swarm: {
        ...$.model.swarm,
        busy: false,
        throughputHistory: [...nextHistory],
        selectedTorrentId: resolveNextSelectedTorrentId($.model.swarm.selectedTorrentId, nextLm),
        ...(notice !== null ? { notice } : {}),
        error
      }
    })
  },

  SwarmOpenedModal: ($, { modal }) => {
    const seededFiles = ($.model.localModel?.swarmSeeding?.torrents ?? [])
      .map((t) => t.filePath)
      .filter((p) => p.length > 0 && !p.startsWith("dl:"))
    const defaultPublishFiles =
      modal === "publish" && $.model.swarm.publishSelectedFiles.length === 0 && seededFiles[0]
        ? [seededFiles[0]]
        : [...$.model.swarm.publishSelectedFiles]
    const tr = $.evolve({
      swarm: {
        ...$.model.swarm,
        modal,
        error: null,
        notice: null,
        publishSelectedFiles: defaultPublishFiles,
        ...(modal === "search" && $.model.swarm.pfSearchResult === null
          ? { pfSearching: true }
          : {})
      }
    })
    return modal === "search" && $.model.swarm.pfSearchResult === null
      ? tr.run(
          runSwarmSearchCmd.make({
            query: $.model.swarm.pfQuery || "qwen",
            offline: $.model.swarm.pfOfflineOnly,
            syncIndex: false
          })
        )
      : tr
  },

  SwarmClosedModal: ($) =>
    $.evolve({ swarm: { ...$.model.swarm, modal: "none" } }),

  SwarmPfQueryChanged: ($, { value }) =>
    $.evolve({ swarm: { ...$.model.swarm, pfQuery: value } }),

  SwarmPfToggledOffline: ($, { checked }) =>
    $.evolve({ swarm: { ...$.model.swarm, pfOfflineOnly: checked } }),

  SwarmPfSubmittedSearch: ($, { syncIndex }) =>
    $.evolve({
      swarm: { ...$.model.swarm, pfSearching: true, error: null }
    }).run(
      runSwarmSearchCmd.make({
        query: $.model.swarm.pfQuery.trim(),
        offline: $.model.swarm.pfOfflineOnly,
        syncIndex: syncIndex === true
      })
    ),

  SwarmPfSearchSettled: ($, { result }) =>
    $.evolve({
      swarm: {
        ...$.model.swarm,
        pfSearching: false,
        pfSearchResult: result,
        error: result.ok ? null : (result.error ?? null)
      }
    }),

  SwarmPfClickedInspectRepo: ($, { repoId }) => {
    if ($.model.swarm.pfExpandedRepoId === repoId && $.model.swarm.pfRepoInfo?.repoId === repoId) {
      return $.evolve({
        swarm: { ...$.model.swarm, pfExpandedRepoId: null }
      })
    }
    return $.evolve({
      swarm: {
        ...$.model.swarm,
        pfExpandedRepoId: repoId,
        pfRepoLoading: true,
        pfRepoInfo: null
      }
    }).run(runSwarmRepoInfoCmd.make({ repoId }))
  },

  SwarmPfRepoInfoSettled: ($, { info }) =>
    $.evolve({
      swarm: {
        ...$.model.swarm,
        pfRepoLoading: false,
        pfRepoInfo: info
      }
    }),

  SwarmPfClickedDownload: ($, { displayName, magnet, pathInRepo, repoId, sha256, webseedUrl }) =>
    $.evolve({
      swarm: { ...$.model.swarm, busy: true, error: null, notice: null }
    }).run(
      runSwarmAddTransferCmd.make({
        payloadJson: JSON.stringify({
          repoId,
          ...(magnet ? { magnet } : {}),
          ...(webseedUrl ? { webseedUrl } : {}),
          ...(pathInRepo ? { pathInRepo } : {}),
          ...(sha256 ? { sha256 } : {}),
          ...(displayName ? { displayName } : {})
        })
      })
    ),

  SwarmAddDraftChanged: ($, { field, value }) => {
    const patch =
      field === "magnet"
        ? { addMagnetDraft: value }
        : field === "webseed"
          ? { addWebseedDraft: value }
          : field === "displayName"
            ? { addDisplayNameDraft: value }
            : { addSelectedFilePath: value }
    return $.evolve({ swarm: { ...$.model.swarm, ...patch } })
  },

  SwarmAddClickedPickTorrent: ($) =>
    $.evolve({ swarm: { ...$.model.swarm, busy: true, error: null } }).run(
      runSwarmPickTorrentCmd.make({})
    ),

  SwarmAddPickedTorrentSettled: ($, { canceled, error, inspected, ok }) => {
    if (canceled) {
      return $.evolve({ swarm: { ...$.model.swarm, busy: false } })
    }
    const defaultFile = inspected?.files[0]?.path ?? ""
    return $.evolve({
      swarm: {
        ...$.model.swarm,
        busy: false,
        addInspectedTorrent: ok ? inspected : null,
        addSelectedFilePath: ok ? defaultFile : "",
        addDisplayNameDraft:
          ok && inspected && !$.model.swarm.addDisplayNameDraft
            ? (defaultFile ? (defaultFile.split("/").pop() ?? inspected.name) : inspected.name)
            : $.model.swarm.addDisplayNameDraft,
        error
      }
    })
  },

  SwarmAddSubmittedTransfer: ($) => {
    const s = $.model.swarm
    const inspected = s.addInspectedTorrent
    const selectedFile =
      inspected?.files.find((f) => f.path === s.addSelectedFilePath) ?? inspected?.files[0]
    const payload: Record<string, unknown> = {
      ...(s.addMagnetDraft.trim() ? { magnet: s.addMagnetDraft.trim() } : {}),
      ...(inspected?.torrentPath ? { torrentPath: inspected.torrentPath } : {}),
      ...(s.addWebseedDraft.trim() ? { webseedUrl: s.addWebseedDraft.trim() } : {}),
      ...(selectedFile?.path ? { pathInRepo: selectedFile.path } : {}),
      ...(selectedFile?.bytes ? { expectedBytes: selectedFile.bytes } : {}),
      ...(s.addDisplayNameDraft.trim() ? { displayName: s.addDisplayNameDraft.trim() } : {})
    }
    return $.evolve({ swarm: { ...s, busy: true, error: null } }).run(
      runSwarmAddTransferCmd.make({ payloadJson: JSON.stringify(payload) })
    )
  },

  SwarmAddTransferSettled: ($, { error, id, ok, snapshot }) =>
    $.evolve({
      ...(snapshot !== null
        ? {
            localModel: snapshot,
            availableModels: syncAvailableModelsWithLocalSnapshot(
              $.model.availableModels,
              snapshot,
              $.model.ergoStatus,
              $.model.subqStatus,
              $.model.fireworksStatus
            )
          }
        : {}),
      swarm: {
        ...$.model.swarm,
        busy: false,
        ...(ok
          ? {
              modal: "none" as const,
              filterTab: "all" as const,
              selectedTorrentId: id ?? $.model.swarm.selectedTorrentId,
              addMagnetDraft: "",
              addWebseedDraft: "",
              addDisplayNameDraft: "",
              addInspectedTorrent: null,
              addSelectedFilePath: "",
              notice: "Download started."
            }
          : {}),
        error
      }
    }),

  SwarmPublishDraftChanged: ($, { field, value }) => {
    const patch =
      field === "repo"
        ? { publishRepoDraft: value }
        : field === "quant"
          ? { publishQuantDraft: value }
          : field === "revision"
            ? { publishRevisionDraft: value }
            : { publishLicenseDraft: value }
    return $.evolve({ swarm: { ...$.model.swarm, ...patch } })
  },

  SwarmPublishToggledDirect: ($, { checked }) =>
    $.evolve({ swarm: { ...$.model.swarm, publishDirect: checked } }),

  SwarmPublishToggledSeededFile: ($, { filePath }) => {
    const cur = $.model.swarm.publishSelectedFiles
    const exists = cur.includes(filePath)
    const next = exists ? cur.filter((p) => p !== filePath) : [...cur, filePath]
    return $.evolve({
      swarm: {
        ...$.model.swarm,
        publishSelectedFiles: next,
        publishPreview: null,
        publishResult: null
      }
    })
  },

  SwarmPublishClickedPickFiles: ($) =>
    $.run(runSwarmPickPublishFilesCmd.make({})),

  SwarmPublishPickedFilesSettled: ($, { filePaths }) => {
    if (filePaths.length === 0) return $.model
    const merged = [...new Set([...$.model.swarm.publishSelectedFiles, ...filePaths])]
    return $.evolve({
      swarm: {
        ...$.model.swarm,
        publishSelectedFiles: merged,
        publishPreview: null,
        publishResult: null
      }
    })
  },

  SwarmPublishClickedDryRun: ($) => {
    const s = $.model.swarm
    return $.evolve({
      swarm: { ...s, busy: true, error: null, publishResult: null }
    }).run(
      runSwarmSubmitCmd.make({
        repoId: s.publishRepoDraft.trim(),
        filePaths: [...s.publishSelectedFiles],
        quant: s.publishQuantDraft,
        revision: s.publishRevisionDraft,
        license: s.publishLicenseDraft,
        direct: s.publishDirect,
        dryRun: true
      })
    )
  },

  SwarmPublishClickedSubmitLive: ($) => {
    const s = $.model.swarm
    return $.evolve({
      swarm: { ...s, busy: true, error: null }
    }).run(
      runSwarmSubmitCmd.make({
        repoId: s.publishRepoDraft.trim(),
        filePaths: [...s.publishSelectedFiles],
        quant: s.publishQuantDraft,
        revision: s.publishRevisionDraft,
        license: s.publishLicenseDraft,
        direct: s.publishDirect,
        dryRun: false
      })
    )
  },

  SwarmPublishSettled: ($, { dryRun, error, result, snapshot }) =>
    $.evolve({
      ...(snapshot !== null
        ? {
            localModel: snapshot,
            availableModels: syncAvailableModelsWithLocalSnapshot(
              $.model.availableModels,
              snapshot,
              $.model.ergoStatus,
              $.model.subqStatus,
              $.model.fireworksStatus
            )
          }
        : {}),
      swarm: {
        ...$.model.swarm,
        busy: false,
        ...(dryRun
          ? { publishPreview: result }
          : {
              publishResult: result,
              ...(result?.ok
                ? {
                    notice: `Published ${result.repo}.`
                  }
                : {})
            }),
        error
      }
    })
})
