// Firm reason: 6 (Effect v4 Command definitions for Desktop BitTorrent v1+v2 BEP 52 Swarm Client actions, PirateFace search, custom transfers, and model publishing #14371).
import { Command } from "effect/ui"
import { Duration, Effect, Schema } from "effect"
import { getAppIdeBridge } from "./bridge.ts"
import { parseLocalModelSnapshot } from "./localModelSnapshotParser.ts"
import { AppMsg } from "./msg.ts"
import type {
  AppPirateFaceRepoInfo,
  AppPirateFaceSearchResult,
  AppPirateFaceSearchRow,
  AppSwarmInspectTorrentResult,
  AppSwarmSubmitFileSummary,
  AppSwarmSubmitResult
} from "./swarmSchemas.ts"

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export const runSwarmTorrentActionCmd = Command.make(
  "openagents/RunSwarmTorrentAction",
  {
    args: {
      action: Schema.String,
      torrentId: Schema.optional(Schema.String),
      filePath: Schema.optional(Schema.String),
      successNotice: Schema.optional(Schema.String)
    }
  },
  ({ action, filePath, successNotice, torrentId }) =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.SwarmActionSettled({
          ok: false,
          snapshot: null,
          notice: null,
          error: "Desktop Swarm bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("localModelSwarmAction", {
          action,
          ...(torrentId ? { torrentId } : {}),
          ...(filePath ? { filePath } : {})
        })
        const ok = res?.["ok"] !== false
        const snapshot = parseLocalModelSnapshot(res)
        const error =
          !ok && typeof res?.["error"] === "string" && res["error"].trim().length > 0
            ? res["error"].trim()
            : ok
              ? null
              : `Swarm action "${action}" failed.`
        return AppMsg.SwarmActionSettled({
          ok,
          snapshot,
          notice: ok && successNotice ? successNotice : null,
          error
        })
      } catch (err) {
        return AppMsg.SwarmActionSettled({
          ok: false,
          snapshot: null,
          notice: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const runSwarmSetDownloadLimitCmd = Command.make(
  "openagents/RunSwarmSetDownloadLimit",
  { args: { maxDownloadMbps: Schema.Number } },
  ({ maxDownloadMbps }) =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.SwarmActionSettled({
          ok: false,
          snapshot: null,
          notice: null,
          error: "Desktop Swarm bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("localModelSetSwarmConfig", {
          maxDownloadMbps
        })
        const ok = res?.["ok"] !== false
        const snapshot = parseLocalModelSnapshot(res)
        const error =
          !ok && typeof res?.["error"] === "string" ? res["error"] : ok ? null : "Failed to update download limit."
        return AppMsg.SwarmActionSettled({ ok, snapshot, notice: null, error })
      } catch (err) {
        return AppMsg.SwarmActionSettled({
          ok: false,
          snapshot: null,
          notice: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const runSwarmSearchCmd = Command.make(
  "openagents/RunSwarmSearch",
  {
    args: {
      query: Schema.String,
      offline: Schema.Boolean,
      syncIndex: Schema.Boolean
    }
  },
  ({ offline, query, syncIndex }) =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.SwarmPfSearchSettled({
          result: {
            ok: false,
            query,
            onlineOutcome: "unavailable",
            offlineEntries: 0,
            results: [],
            error: "Desktop Swarm bridge is not available."
          }
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("localModelSwarmSearch", {
          query,
          offline,
          syncIndex
        })
        const rows: Array<AppPirateFaceSearchRow> = Array.isArray(res?.["results"])
          ? res["results"].filter(isRecord).map((r) => {
              const s = r["source"]
              const source: AppPirateFaceSearchRow["source"] =
                s === "offline_index" || s === "both" ? s : "pirateface"
              return {
                repoId: typeof r["repoId"] === "string" ? r["repoId"] : "",
                sizeLabel: typeof r["sizeLabel"] === "string" ? r["sizeLabel"] : "",
                seeders: Math.max(0, Number(r["seeders"] ?? 0) || 0),
                btih: typeof r["btih"] === "string" ? r["btih"] : "",
                btmh: typeof r["btmh"] === "string" ? r["btmh"] : "",
                magnet: typeof r["magnet"] === "string" ? r["magnet"] : "",
                webseed: typeof r["webseed"] === "string" ? r["webseed"] : "",
                commit: typeof r["commit"] === "string" ? r["commit"] : "",
                source
              }
            })
          : []
        const result: AppPirateFaceSearchResult = {
          ok: res?.["ok"] !== false,
          query: typeof res?.["query"] === "string" ? res["query"] : query,
          onlineOutcome:
            typeof res?.["onlineOutcome"] === "string" ? res["onlineOutcome"] : "ok",
          offlineEntries: Math.max(0, Number(res?.["offlineEntries"] ?? 0) || 0),
          results: rows.filter((r) => r.repoId.length > 0),
          ...(typeof res?.["error"] === "string" && res["error"] ? { error: res["error"] } : {})
        }
        return AppMsg.SwarmPfSearchSettled({ result })
      } catch (err) {
        return AppMsg.SwarmPfSearchSettled({
          result: {
            ok: false,
            query,
            onlineOutcome: "unreachable",
            offlineEntries: 0,
            results: [],
            error: err instanceof Error ? err.message : String(err)
          }
        })
      }
    })
)

export const runSwarmRepoInfoCmd = Command.make(
  "openagents/RunSwarmRepoInfo",
  { args: { repoId: Schema.String } },
  ({ repoId }) =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.SwarmPfRepoInfoSettled({
          info: {
            ok: false,
            repoId,
            revision: "",
            btih: "",
            magnet: "",
            webseed: "",
            torrent: "",
            seeders: 0,
            leechers: 0,
            files: [],
            error: "Desktop Swarm bridge is not available."
          }
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("localModelSwarmRepoInfo", {
          repoId
        })
        const files = Array.isArray(res?.["files"])
          ? res["files"].filter(isRecord).map((f) => ({
              path: typeof f["path"] === "string" ? f["path"] : "",
              sha256: typeof f["sha256"] === "string" ? f["sha256"] : ""
            }))
          : []
        const info: AppPirateFaceRepoInfo = {
          ok: res?.["ok"] === true,
          repoId: typeof res?.["repoId"] === "string" ? res["repoId"] : repoId,
          revision: typeof res?.["revision"] === "string" ? res["revision"] : "",
          btih: typeof res?.["btih"] === "string" ? res["btih"] : "",
          magnet: typeof res?.["magnet"] === "string" ? res["magnet"] : "",
          webseed: typeof res?.["webseed"] === "string" ? res["webseed"] : "",
          torrent: typeof res?.["torrent"] === "string" ? res["torrent"] : "",
          seeders: Math.max(0, Number(res?.["seeders"] ?? 0) || 0),
          leechers: Math.max(0, Number(res?.["leechers"] ?? 0) || 0),
          files: files.filter((f) => f.path.length > 0),
          ...(typeof res?.["error"] === "string" && res["error"] ? { error: res["error"] } : {})
        }
        return AppMsg.SwarmPfRepoInfoSettled({ info })
      } catch (err) {
        return AppMsg.SwarmPfRepoInfoSettled({
          info: {
            ok: false,
            repoId,
            revision: "",
            btih: "",
            magnet: "",
            webseed: "",
            torrent: "",
            seeders: 0,
            leechers: 0,
            files: [],
            error: err instanceof Error ? err.message : String(err)
          }
        })
      }
    })
)

export const runSwarmPickTorrentCmd = Command.make(
  "openagents/RunSwarmPickTorrent",
  {},
  () =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.SwarmAddPickedTorrentSettled({
          ok: false,
          canceled: false,
          inspected: null,
          error: "Desktop Swarm bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("localModelSwarmPickTorrent")
        if (res?.["canceled"] === true) {
          return AppMsg.SwarmAddPickedTorrentSettled({
            ok: false,
            canceled: true,
            inspected: null,
            error: null
          })
        }
        if (res?.["ok"] !== true) {
          return AppMsg.SwarmAddPickedTorrentSettled({
            ok: false,
            canceled: false,
            inspected: null,
            error:
              typeof res?.["error"] === "string"
                ? res["error"]
                : "Could not parse .torrent metainfo."
          })
        }
        const ed = res["edition"]
        const edition = ed === "hybrid" || ed === "v1" ? ed : "v2"
        const files = Array.isArray(res["files"])
          ? res["files"].filter(isRecord).map((f) => ({
              path: typeof f["path"] === "string" ? f["path"] : "",
              bytes: Math.max(0, Number(f["bytes"] ?? 0) || 0),
              piecesRoot: typeof f["piecesRoot"] === "string" ? f["piecesRoot"] : ""
            }))
          : []
        const inspected: AppSwarmInspectTorrentResult = {
          ok: true,
          torrentPath: typeof res["torrentPath"] === "string" ? res["torrentPath"] : "",
          name: typeof res["name"] === "string" ? res["name"] : "torrent",
          edition,
          pieceLength: Math.max(0, Number(res["pieceLength"] ?? 0) || 0),
          totalBytes: Math.max(0, Number(res["totalBytes"] ?? 0) || 0),
          hasPieceLayers: res["hasPieceLayers"] === true,
          btih: typeof res["btih"] === "string" ? res["btih"] : "",
          btmh: typeof res["btmh"] === "string" ? res["btmh"] : "",
          files
        }
        return AppMsg.SwarmAddPickedTorrentSettled({
          ok: true,
          canceled: false,
          inspected,
          error: null
        })
      } catch (err) {
        return AppMsg.SwarmAddPickedTorrentSettled({
          ok: false,
          canceled: false,
          inspected: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const runSwarmAddTransferCmd = Command.make(
  "openagents/RunSwarmAddTransfer",
  { args: { payloadJson: Schema.String } },
  ({ payloadJson }) =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.SwarmAddTransferSettled({
          ok: false,
          id: null,
          snapshot: null,
          error: "Desktop Swarm bridge is not available."
        })
      }
      try {
        const params = JSON.parse(payloadJson) as Record<string, unknown>
        const res = await bridge.invokeIde<Record<string, unknown>>(
          "localModelSwarmAddTransfer",
          params
        )
        const ok = res?.["ok"] === true
        const snapshot = parseLocalModelSnapshot(res)
        return AppMsg.SwarmAddTransferSettled({
          ok,
          id: typeof res?.["id"] === "string" ? res["id"] : null,
          snapshot,
          error:
            !ok && typeof res?.["error"] === "string"
              ? res["error"]
              : ok
                ? null
                : "Could not start swarm transfer."
        })
      } catch (err) {
        return AppMsg.SwarmAddTransferSettled({
          ok: false,
          id: null,
          snapshot: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const runSwarmPickPublishFilesCmd = Command.make(
  "openagents/RunSwarmPickPublishFiles",
  {},
  () =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.SwarmPublishPickedFilesSettled({ filePaths: [] })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>(
          "localModelSwarmPickPublishFiles"
        )
        const filePaths = Array.isArray(res?.["filePaths"])
          ? res["filePaths"].filter((p): p is string => typeof p === "string" && p.length > 0)
          : []
        return AppMsg.SwarmPublishPickedFilesSettled({ filePaths })
      } catch {
        return AppMsg.SwarmPublishPickedFilesSettled({ filePaths: [] })
      }
    })
)

export const runSwarmSubmitCmd = Command.make(
  "openagents/RunSwarmSubmit",
  {
    args: {
      repoId: Schema.String,
      filePaths: Schema.Array(Schema.String),
      quant: Schema.String,
      revision: Schema.String,
      license: Schema.String,
      direct: Schema.Boolean,
      dryRun: Schema.Boolean
    }
  },
  ({ direct, dryRun, filePaths, license, quant, repoId, revision }) =>
    Effect.promise<AppMsg>(async () => {
      const bridge = getAppIdeBridge()
      if (!bridge?.invokeIde) {
        return AppMsg.SwarmPublishSettled({
          dryRun,
          result: null,
          snapshot: null,
          error: "Desktop Swarm bridge is not available."
        })
      }
      try {
        const res = await bridge.invokeIde<Record<string, unknown>>("localModelSwarmSubmit", {
          repoId,
          filePaths: [...filePaths],
          ...(quant.trim() ? { quant: quant.trim() } : {}),
          ...(revision.trim() ? { revision: revision.trim() } : {}),
          ...(license.trim() ? { license: license.trim() } : {}),
          direct,
          dryRun
        })
        const snapshot = parseLocalModelSnapshot(res)
        if (res?.["ok"] !== true) {
          return AppMsg.SwarmPublishSettled({
            dryRun,
            result: null,
            snapshot,
            error:
              typeof res?.["error"] === "string"
                ? res["error"]
                : "Swarm model submission failed."
          })
        }
        const files: Array<AppSwarmSubmitFileSummary> = Array.isArray(res["files"])
          ? res["files"].filter(isRecord).map((f) => ({
              path: typeof f["path"] === "string" ? f["path"] : "",
              bytes: Math.max(0, Number(f["bytes"] ?? 0) || 0),
              sha256: typeof f["sha256"] === "string" ? f["sha256"] : "",
              piecesRoot: typeof f["piecesRoot"] === "string" ? f["piecesRoot"] : "",
              leaf0Sha256: typeof f["leaf0Sha256"] === "string" ? f["leaf0Sha256"] : "",
              merkleProofDepth: Math.max(0, Number(f["merkleProofDepth"] ?? 0) || 0),
              merkleProofVerified: f["merkleProofVerified"] === true
            }))
          : []
        const result: AppSwarmSubmitResult = {
          ok: true,
          dryRun: res["dryRun"] === true,
          submitted: res["submitted"] === true,
          listingStatus:
            typeof res["listingStatus"] === "string" ? res["listingStatus"] : "ok",
          repo: typeof res["repo"] === "string" ? res["repo"] : repoId,
          ...(typeof res["revision"] === "string" ? { revision: res["revision"] } : {}),
          ...(typeof res["license"] === "string" ? { license: res["license"] } : {}),
          ...(typeof res["httpStatus"] === "number" ? { httpStatus: res["httpStatus"] } : {}),
          ...(typeof res["challengedBlocks"] === "number"
            ? { challengedBlocks: res["challengedBlocks"] }
            : {}),
          ...(typeof res["blockProofParts"] === "number"
            ? { blockProofParts: res["blockProofParts"] }
            : {}),
          torrentPath: typeof res["torrentPath"] === "string" ? res["torrentPath"] : "",
          torrentBytes: Math.max(0, Number(res["torrentBytes"] ?? 0) || 0),
          totalBytes: Math.max(0, Number(res["totalBytes"] ?? 0) || 0),
          pieceLength: Math.max(0, Number(res["pieceLength"] ?? 0) || 0),
          btih: typeof res["btih"] === "string" ? res["btih"] : "",
          btmh: typeof res["btmh"] === "string" ? res["btmh"] : "",
          files
        }
        return AppMsg.SwarmPublishSettled({ dryRun, result, snapshot, error: null })
      } catch (err) {
        return AppMsg.SwarmPublishSettled({
          dryRun,
          result: null,
          snapshot: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

export const copySwarmValueCmd = Command.make(
  "openagents/CopySwarmValue",
  { args: { key: Schema.String, text: Schema.String } },
  ({ key, text }) =>
    Effect.promise<AppMsg>(async () => {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text)
        }
      } catch {
        // Ignore clipboard errors in headless browser environments.
      }
      return AppMsg.SwarmCopiedReset({ key })
    }).pipe(Effect.delay(Duration.millis(1600)))
)
