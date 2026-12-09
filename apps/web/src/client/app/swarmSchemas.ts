// Firm reason: 6 (Effect v4 schemas, snapshot parser helpers, and UI state for the Desktop BitTorrent v1+v2 BEP 52 Swarm Client #14371).
import { Schema } from "effect"
import { SplineGraphState } from "@openagentsinc/ui"
import { PirateFaceSimpleView } from "@openagentsinc/ui/desktop-kit"

export const AppSwarmTorrentState = Schema.Literals([
  "downloading",
  "seeding",
  "verifying",
  "paused",
  "error"
])
export type AppSwarmTorrentState = typeof AppSwarmTorrentState.Type

export const AppSwarmTorrentEdition = Schema.Literals(["v2", "hybrid", "v1"])
export type AppSwarmTorrentEdition = typeof AppSwarmTorrentEdition.Type

export const AppSwarmTorrentHeaderGate = Schema.Literals([
  "admitted",
  "pending",
  "rejected",
  "raw"
])
export type AppSwarmTorrentHeaderGate = typeof AppSwarmTorrentHeaderGate.Type

export const AppSwarmActivePiece = Schema.Struct({
  index: Schema.Number,
  source: Schema.Literals(["swarm", "hf"]),
  receivedBlocks: Schema.Number,
  totalBlocks: Schema.Number
})
export type AppSwarmActivePiece = typeof AppSwarmActivePiece.Type

export const AppSwarmTorrentFileEntry = Schema.Struct({
  path: Schema.String,
  relativePath: Schema.String,
  bytes: Schema.Number,
  sha256: Schema.String,
  piecesRoot: Schema.String,
  verified: Schema.Boolean
})
export type AppSwarmTorrentFileEntry = typeof AppSwarmTorrentFileEntry.Type

export const AppSwarmTorrentRow = Schema.Struct({
  id: Schema.String,
  displayName: Schema.String,
  filePath: Schema.String,
  edition: AppSwarmTorrentEdition,
  totalBytes: Schema.Number,
  verifiedBytes: Schema.Number,
  pieceLength: Schema.Number,
  pieceCount: Schema.Number,
  bitfieldHex: Schema.String,
  activePieces: Schema.Array(AppSwarmActivePiece),
  headerGate: AppSwarmTorrentHeaderGate,
  state: AppSwarmTorrentState,
  downloadBytesPerSec: Schema.Number,
  uploadBytesPerSec: Schema.Number,
  uploadedBytes: Schema.Number,
  swarmBytes: Schema.Number,
  hfBytes: Schema.Number,
  lanBytes: Schema.Number,
  piecesRoot: Schema.String,
  btih: Schema.String,
  btmh: Schema.String,
  sha256: Schema.String,
  magnet: Schema.String,
  seeders: Schema.Number,
  leechers: Schema.Number,
  connectedPeers: Schema.Number,
  lanPeers: Schema.Number,
  error: Schema.String,
  files: Schema.Array(AppSwarmTorrentFileEntry)
})
export type AppSwarmTorrentRow = typeof AppSwarmTorrentRow.Type

export const AppSwarmPeer = Schema.Struct({
  id: Schema.String,
  torrentId: Schema.String,
  endpoint: Schema.String,
  isLan: Schema.Boolean,
  client: Schema.String,
  protocol: Schema.String,
  amChoking: Schema.Boolean,
  amInterested: Schema.Boolean,
  peerChoking: Schema.Boolean,
  peerInterested: Schema.Boolean,
  pipelineDepth: Schema.Number,
  downloadBytesPerSec: Schema.Number,
  uploadBytesPerSec: Schema.Number,
  downloadedBytes: Schema.Number,
  uploadedBytes: Schema.Number
})
export type AppSwarmPeer = typeof AppSwarmPeer.Type

export const AppSwarmTracker = Schema.Struct({
  url: Schema.String,
  tier: Schema.Number,
  protocol: Schema.Literals(["udp", "http", "https"]),
  status: Schema.Literals(["idle", "ok", "announcing", "error", "disabled"]),
  seeders: Schema.Number,
  leechers: Schema.Number,
  completed: Schema.Number,
  intervalSec: Schema.Number,
  lastAnnounceMs: Schema.Number,
  nextAnnounceMs: Schema.Number
})
export type AppSwarmTracker = typeof AppSwarmTracker.Type

export const AppSwarmDiscovery = Schema.Struct({
  lsdEnabled: Schema.Boolean,
  lsdPort: Schema.Number,
  lsdAnnounces: Schema.Number,
  lsdPeerHits: Schema.Number,
  dhtEnabled: Schema.Boolean,
  dhtStatus: Schema.String,
  dhtNodes: Schema.Number,
  dhtPeerHits: Schema.Number,
  pylonEnabled: Schema.optional(Schema.Boolean),
  pylonStatus: Schema.optional(Schema.String),
  pylonRelays: Schema.optional(Schema.Number),
  pylonBeacons: Schema.optional(Schema.Number),
  pylonPeerHits: Schema.optional(Schema.Number),
  natMapped: Schema.optional(Schema.Boolean),
  natProtocol: Schema.optional(Schema.String),
  externalPort: Schema.optional(Schema.Number),
  utpEnabled: Schema.optional(Schema.Boolean),
  holepunchAttempts: Schema.optional(Schema.Number),
  holepunchHits: Schema.optional(Schema.Number)
})
export type AppSwarmDiscovery = typeof AppSwarmDiscovery.Type

export const AppPirateFaceSearchRow = Schema.Struct({
  repoId: Schema.String,
  sizeLabel: Schema.String,
  seeders: Schema.Number,
  btih: Schema.String,
  btmh: Schema.String,
  magnet: Schema.String,
  webseed: Schema.String,
  commit: Schema.String,
  source: Schema.Literals(["pirateface", "offline_index", "both"])
})
export type AppPirateFaceSearchRow = typeof AppPirateFaceSearchRow.Type

export const AppPirateFaceSearchResult = Schema.Struct({
  ok: Schema.Boolean,
  query: Schema.String,
  onlineOutcome: Schema.String,
  offlineEntries: Schema.Number,
  results: Schema.Array(AppPirateFaceSearchRow),
  error: Schema.optional(Schema.String)
})
export type AppPirateFaceSearchResult = typeof AppPirateFaceSearchResult.Type

export const AppPirateFaceRepoFile = Schema.Struct({
  path: Schema.String,
  sha256: Schema.String
})
export type AppPirateFaceRepoFile = typeof AppPirateFaceRepoFile.Type

export const AppPirateFaceRepoInfo = Schema.Struct({
  ok: Schema.Boolean,
  repoId: Schema.String,
  revision: Schema.String,
  btih: Schema.String,
  magnet: Schema.String,
  webseed: Schema.String,
  torrent: Schema.String,
  seeders: Schema.Number,
  leechers: Schema.Number,
  files: Schema.Array(AppPirateFaceRepoFile),
  error: Schema.optional(Schema.String)
})
export type AppPirateFaceRepoInfo = typeof AppPirateFaceRepoInfo.Type

export const AppSwarmInspectTorrentFile = Schema.Struct({
  path: Schema.String,
  bytes: Schema.Number,
  piecesRoot: Schema.String
})

export const AppSwarmInspectTorrentResult = Schema.Struct({
  ok: Schema.Boolean,
  torrentPath: Schema.String,
  name: Schema.String,
  edition: AppSwarmTorrentEdition,
  pieceLength: Schema.Number,
  totalBytes: Schema.Number,
  hasPieceLayers: Schema.Boolean,
  btih: Schema.String,
  btmh: Schema.String,
  files: Schema.Array(AppSwarmInspectTorrentFile)
})
export type AppSwarmInspectTorrentResult = typeof AppSwarmInspectTorrentResult.Type

export const AppSwarmSubmitFileSummary = Schema.Struct({
  path: Schema.String,
  bytes: Schema.Number,
  sha256: Schema.String,
  piecesRoot: Schema.String,
  leaf0Sha256: Schema.String,
  merkleProofDepth: Schema.Number,
  merkleProofVerified: Schema.Boolean
})
export type AppSwarmSubmitFileSummary = typeof AppSwarmSubmitFileSummary.Type

export const AppSwarmSubmitResult = Schema.Struct({
  ok: Schema.Boolean,
  dryRun: Schema.Boolean,
  submitted: Schema.Boolean,
  listingStatus: Schema.String,
  repo: Schema.String,
  revision: Schema.optional(Schema.String),
  license: Schema.optional(Schema.String),
  httpStatus: Schema.optional(Schema.Number),
  challengedBlocks: Schema.optional(Schema.Number),
  blockProofParts: Schema.optional(Schema.Number),
  torrentPath: Schema.String,
  torrentBytes: Schema.Number,
  totalBytes: Schema.Number,
  pieceLength: Schema.Number,
  btih: Schema.String,
  btmh: Schema.String,
  files: Schema.Array(AppSwarmSubmitFileSummary),
  error: Schema.optional(Schema.String)
})
export type AppSwarmSubmitResult = typeof AppSwarmSubmitResult.Type

export const AppSwarmFilterTab = Schema.Literals([
  "all",
  "downloading",
  "seeding",
  "paused",
  "completed"
])
export type AppSwarmFilterTab = typeof AppSwarmFilterTab.Type

export const AppSwarmSortColumn = Schema.Literals([
  "name",
  "size",
  "progress",
  "downSpeed",
  "upSpeed",
  "peers",
  "uploaded",
  "ratio"
])
export type AppSwarmSortColumn = typeof AppSwarmSortColumn.Type

export const AppSwarmSortDir = Schema.Literals(["asc", "desc"])
export type AppSwarmSortDir = typeof AppSwarmSortDir.Type

export const AppSwarmInspectorTab = Schema.Literals([
  "general",
  "peers",
  "trackers",
  "files"
])
export type AppSwarmInspectorTab = typeof AppSwarmInspectorTab.Type

export const AppSwarmModalKind = Schema.Literals([
  "none",
  "search",
  "add",
  "publish"
])
export type AppSwarmModalKind = typeof AppSwarmModalKind.Type

export const AppSwarmGraphMode = Schema.Literals(["global", "local"])
export type AppSwarmGraphMode = typeof AppSwarmGraphMode.Type

export const AppSwarmThroughputSample = Schema.Struct({
  atMs: Schema.Number,
  downBps: Schema.Number,
  upBps: Schema.Number
})
export type AppSwarmThroughputSample = typeof AppSwarmThroughputSample.Type

export const AppSwarmUiState = Schema.Struct({
  filterTab: AppSwarmFilterTab,
  searchFilter: Schema.String,
  sortColumn: AppSwarmSortColumn,
  sortDir: AppSwarmSortDir,
  selectedTorrentId: Schema.NullOr(Schema.String),
  inspectorTab: AppSwarmInspectorTab,
  throughputHistory: Schema.Array(AppSwarmThroughputSample),
  modal: AppSwarmModalKind,
  busy: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  copiedKey: Schema.NullOr(Schema.String),
  pfQuery: Schema.String,
  pfOfflineOnly: Schema.Boolean,
  pfSearching: Schema.Boolean,
  pfSearchResult: Schema.NullOr(AppPirateFaceSearchResult),
  pfExpandedRepoId: Schema.NullOr(Schema.String),
  pfRepoLoading: Schema.Boolean,
  pfRepoInfo: Schema.NullOr(AppPirateFaceRepoInfo),
  addMagnetDraft: Schema.String,
  addWebseedDraft: Schema.String,
  addDisplayNameDraft: Schema.String,
  addInspectedTorrent: Schema.NullOr(AppSwarmInspectTorrentResult),
  addSelectedFilePath: Schema.String,
  publishRepoDraft: Schema.String,
  publishQuantDraft: Schema.String,
  publishRevisionDraft: Schema.String,
  publishLicenseDraft: Schema.String,
  publishDirect: Schema.Boolean,
  publishSelectedFiles: Schema.Array(Schema.String),
  publishPreview: Schema.NullOr(AppSwarmSubmitResult),
  publishResult: Schema.NullOr(AppSwarmSubmitResult),
  readOnlyHostId: Schema.NullOr(Schema.String),
  readOnlyExpandedIds: Schema.Array(Schema.String),
  collapsedBundles: Schema.Array(Schema.String),
  inspectorOpen: Schema.Boolean,
  detailsOpen: Schema.Boolean,
  advancedOpen: Schema.Boolean,
  rewardsOpen: Schema.Boolean,
  sheetAdvancedOpen: Schema.Boolean,
  /** The topology graph. Its `view` is the List / Graph switch. */
  graph: SplineGraphState,
  /** Sub-view within the Graph tab: PirateFace global swarm pyramid vs. local peers topology. */
  graphMode: AppSwarmGraphMode,
  pfPyramid: Schema.NullOr(PirateFaceSimpleView),
  pfPyramidLoading: Schema.Boolean,
  pfPyramidError: Schema.NullOr(Schema.String),
  pfPyramidHoveredId: Schema.NullOr(Schema.String),
  pfPyramidSelectedId: Schema.NullOr(Schema.String)
})
export type AppSwarmUiState = typeof AppSwarmUiState.Type

export const INITIAL_APP_SWARM_UI_STATE: AppSwarmUiState = {
  filterTab: "all",
  searchFilter: "",
  sortColumn: "name",
  sortDir: "asc",
  selectedTorrentId: null,
  inspectorTab: "general",
  throughputHistory: [],
  modal: "none",
  busy: false,
  notice: null,
  error: null,
  copiedKey: null,
  pfQuery: "",
  pfOfflineOnly: false,
  pfSearching: false,
  pfSearchResult: null,
  pfExpandedRepoId: null,
  pfRepoLoading: false,
  pfRepoInfo: null,
  addMagnetDraft: "",
  addWebseedDraft: "",
  addDisplayNameDraft: "",
  addInspectedTorrent: null,
  addSelectedFilePath: "",
  publishRepoDraft: "",
  publishQuantDraft: "",
  publishRevisionDraft: "",
  publishLicenseDraft: "apache-2.0",
  publishDirect: false,
  publishSelectedFiles: [],
  publishPreview: null,
  publishResult: null,
  readOnlyHostId: null,
  readOnlyExpandedIds: [],
  collapsedBundles: [],
  inspectorOpen: false,
  detailsOpen: false,
  advancedOpen: false,
  rewardsOpen: false,
  sheetAdvancedOpen: false,
  graph: { selectedId: null, focusedId: null, view: "list" },
  graphMode: "global",
  pfPyramid: null,
  pfPyramidLoading: false,
  pfPyramidError: null,
  pfPyramidHoveredId: null,
  pfPyramidSelectedId: null
}

export const redactClientTrackerUrl = (rawUrl: string): string => {
  const trimmed = rawUrl.trim()
  if (!trimmed) return ""
  const schemeIdx = trimmed.indexOf("://")
  if (schemeIdx <= 0) return "<redacted>"
  const scheme = trimmed.slice(0, schemeIdx + 3)
  let rest = trimmed.slice(schemeIdx + 3)
  const qIdx = rest.search(/[?#]/)
  if (qIdx >= 0) rest = rest.slice(0, qIdx)
  const slashIdx = rest.indexOf("/")
  let authority = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest
  const urlPath = slashIdx >= 0 ? rest.slice(slashIdx) : ""
  const atIdx = authority.lastIndexOf("@")
  if (atIdx >= 0) authority = authority.slice(atIdx + 1)
  if (!authority) return "<redacted>"
  if (!urlPath || urlPath === "/" || urlPath === "/announce" || urlPath === "/scrape") {
    return `${scheme}${authority}${urlPath}`
  }
  if (urlPath.endsWith("/announce")) return `${scheme}${authority}/<redacted>/announce`
  if (urlPath.endsWith("/scrape")) return `${scheme}${authority}/<redacted>/scrape`
  return `${scheme}${authority}/<redacted>`
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export const parseClientSwarmDiscovery = (raw: unknown): AppSwarmDiscovery | undefined => {
  if (!isRecord(raw)) return undefined
  const rawNatProto =
    typeof raw["natProtocol"] === "string" ? raw["natProtocol"].trim().toLowerCase() : undefined
  const natProtocol = rawNatProto && rawNatProto.length > 0 ? rawNatProto : undefined
  const externalPort =
    typeof raw["externalPort"] === "number" && Number.isFinite(raw["externalPort"])
      ? Math.max(0, Math.trunc(raw["externalPort"]))
      : undefined
  const holepunchAttempts =
    typeof raw["holepunchAttempts"] === "number" && Number.isFinite(raw["holepunchAttempts"])
      ? Math.max(0, Math.trunc(raw["holepunchAttempts"]))
      : undefined
  const holepunchHits =
    typeof raw["holepunchHits"] === "number" && Number.isFinite(raw["holepunchHits"])
      ? Math.max(0, Math.trunc(raw["holepunchHits"]))
      : undefined
  return {
    lsdEnabled: raw["lsdEnabled"] === true,
    lsdPort: Math.max(0, Number(raw["lsdPort"] ?? 0) || 0),
    lsdAnnounces: Math.max(0, Number(raw["lsdAnnounces"] ?? 0) || 0),
    lsdPeerHits: Math.max(0, Number(raw["lsdPeerHits"] ?? 0) || 0),
    dhtEnabled: raw["dhtEnabled"] === true,
    dhtStatus: typeof raw["dhtStatus"] === "string" ? raw["dhtStatus"] : "disabled",
    dhtNodes: Math.max(0, Number(raw["dhtNodes"] ?? 0) || 0),
    dhtPeerHits: Math.max(0, Number(raw["dhtPeerHits"] ?? 0) || 0),
    pylonEnabled: raw["pylonEnabled"] === true,
    pylonStatus: typeof raw["pylonStatus"] === "string" ? raw["pylonStatus"] : "disabled",
    pylonRelays: Math.max(0, Number(raw["pylonRelays"] ?? 0) || 0),
    pylonBeacons: Math.max(0, Number(raw["pylonBeacons"] ?? 0) || 0),
    pylonPeerHits: Math.max(0, Number(raw["pylonPeerHits"] ?? 0) || 0),
    ...(typeof raw["natMapped"] === "boolean" ? { natMapped: raw["natMapped"] } : {}),
    ...(natProtocol !== undefined ? { natProtocol } : {}),
    ...(externalPort !== undefined ? { externalPort } : {}),
    ...(typeof raw["utpEnabled"] === "boolean" ? { utpEnabled: raw["utpEnabled"] } : {}),
    ...(holepunchAttempts !== undefined ? { holepunchAttempts } : {}),
    ...(holepunchHits !== undefined ? { holepunchHits } : {})
  }
}

export const parseClientSwarmTrackers = (raw: unknown): ReadonlyArray<AppSwarmTracker> => {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(isRecord)
    .map((item, idx): AppSwarmTracker | null => {
      const url = redactClientTrackerUrl(typeof item["url"] === "string" ? item["url"] : "")
      if (!url) return null
      const p = item["protocol"]
      const protocol: AppSwarmTracker["protocol"] =
        p === "http" || p === "https" ? p : "udp"
      const s = item["status"]
      const status: AppSwarmTracker["status"] =
        s === "ok" || s === "announcing" || s === "error" || s === "disabled" ? s : "idle"
      return {
        url,
        tier: Math.max(0, Number(item["tier"] ?? idx) || 0),
        protocol,
        status,
        seeders: Math.max(0, Number(item["seeders"] ?? 0) || 0),
        leechers: Math.max(0, Number(item["leechers"] ?? 0) || 0),
        completed: Math.max(0, Number(item["completed"] ?? 0) || 0),
        intervalSec: Math.max(0, Number(item["intervalSec"] ?? 0) || 0),
        lastAnnounceMs: Math.max(0, Number(item["lastAnnounceMs"] ?? 0) || 0),
        nextAnnounceMs: Math.max(0, Number(item["nextAnnounceMs"] ?? 0) || 0)
      }
    })
    .filter((t): t is AppSwarmTracker => t !== null)
}

export const parseClientSwarmPeers = (raw: unknown): ReadonlyArray<AppSwarmPeer> => {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(isRecord)
    .map((item): AppSwarmPeer | null => {
      const endpoint = typeof item["endpoint"] === "string" ? item["endpoint"] : ""
      if (!endpoint) return null
      return {
        id: typeof item["id"] === "string" && item["id"] ? item["id"] : endpoint,
        torrentId: typeof item["torrentId"] === "string" ? item["torrentId"] : "",
        endpoint,
        isLan: item["isLan"] === true,
        client: typeof item["client"] === "string" && item["client"] ? item["client"] : "Unknown",
        protocol:
          typeof item["protocol"] === "string" && item["protocol"]
            ? item["protocol"]
            : "BEP 52 v2",
        amChoking: item["amChoking"] === true,
        amInterested: item["amInterested"] === true,
        peerChoking: item["peerChoking"] === true,
        peerInterested: item["peerInterested"] === true,
        pipelineDepth: Math.max(0, Number(item["pipelineDepth"] ?? 0) || 0),
        downloadBytesPerSec: Math.max(0, Number(item["downloadBytesPerSec"] ?? 0) || 0),
        uploadBytesPerSec: Math.max(0, Number(item["uploadBytesPerSec"] ?? 0) || 0),
        downloadedBytes: Math.max(0, Number(item["downloadedBytes"] ?? 0) || 0),
        uploadedBytes: Math.max(0, Number(item["uploadedBytes"] ?? 0) || 0)
      }
    })
    .filter((p): p is AppSwarmPeer => p !== null)
}

export const parseClientSwarmTorrentRows = (raw: unknown): ReadonlyArray<AppSwarmTorrentRow> => {
  if (!Array.isArray(raw)) return []
  return raw
    .filter(isRecord)
    .map((item): AppSwarmTorrentRow | null => {
      const id = typeof item["id"] === "string" ? item["id"].trim() : ""
      const filePath = typeof item["filePath"] === "string" ? item["filePath"] : ""
      if (!id && !filePath) return null
      const ed = item["edition"]
      const edition: AppSwarmTorrentEdition = ed === "hybrid" || ed === "v1" ? ed : "v2"
      const hg = item["headerGate"]
      const headerGate: AppSwarmTorrentHeaderGate =
        hg === "admitted" || hg === "pending" || hg === "rejected" ? hg : "raw"
      const st = item["state"]
      const state: AppSwarmTorrentState =
        st === "downloading" || st === "verifying" || st === "paused" || st === "error"
          ? st
          : "seeding"
      const activePieces: ReadonlyArray<AppSwarmActivePiece> = Array.isArray(item["activePieces"])
        ? item["activePieces"].filter(isRecord).map((ap) => ({
            index: Math.max(0, Number(ap["index"] ?? 0) || 0),
            source: ap["source"] === "hf" ? ("hf" as const) : ("swarm" as const),
            receivedBlocks: Math.max(0, Number(ap["receivedBlocks"] ?? 0) || 0),
            totalBlocks: Math.max(1, Number(ap["totalBlocks"] ?? 1) || 1)
          }))
        : []
      const files: ReadonlyArray<AppSwarmTorrentFileEntry> = Array.isArray(item["files"])
        ? item["files"].filter(isRecord).map((f) => ({
            path: typeof f["path"] === "string" ? f["path"] : filePath,
            relativePath:
              typeof f["relativePath"] === "string" ? f["relativePath"] : filePath.split("/").pop() ?? "",
            bytes: Math.max(0, Number(f["bytes"] ?? 0) || 0),
            sha256: typeof f["sha256"] === "string" ? f["sha256"] : "",
            piecesRoot: typeof f["piecesRoot"] === "string" ? f["piecesRoot"] : "",
            verified: f["verified"] !== false
          }))
        : []
      const fallbackName = (filePath || id).split(/[\\/]/).pop() ?? (id || "model")
      return {
        id: id || filePath,
        displayName:
          typeof item["displayName"] === "string" && item["displayName"].length > 0
            ? item["displayName"]
            : fallbackName,
        filePath,
        edition,
        totalBytes: Math.max(0, Number(item["totalBytes"] ?? 0) || 0),
        verifiedBytes: Math.max(0, Number(item["verifiedBytes"] ?? 0) || 0),
        pieceLength: Math.max(0, Number(item["pieceLength"] ?? 0) || 0),
        pieceCount: Math.max(0, Number(item["pieceCount"] ?? 0) || 0),
        bitfieldHex: typeof item["bitfieldHex"] === "string" ? item["bitfieldHex"] : "",
        activePieces,
        headerGate,
        state,
        downloadBytesPerSec: Math.max(0, Number(item["downloadBytesPerSec"] ?? 0) || 0),
        uploadBytesPerSec: Math.max(0, Number(item["uploadBytesPerSec"] ?? 0) || 0),
        uploadedBytes: Math.max(0, Number(item["uploadedBytes"] ?? 0) || 0),
        swarmBytes: Math.max(0, Number(item["swarmBytes"] ?? 0) || 0),
        hfBytes: Math.max(0, Number(item["hfBytes"] ?? 0) || 0),
        lanBytes: Math.max(0, Number(item["lanBytes"] ?? 0) || 0),
        piecesRoot: typeof item["piecesRoot"] === "string" ? item["piecesRoot"] : "",
        btih: typeof item["btih"] === "string" ? item["btih"] : "",
        btmh: typeof item["btmh"] === "string" ? item["btmh"] : "",
        sha256: typeof item["sha256"] === "string" ? item["sha256"] : "",
        magnet: typeof item["magnet"] === "string" ? item["magnet"] : "",
        seeders: Math.max(0, Number(item["seeders"] ?? 0) || 0),
        leechers: Math.max(0, Number(item["leechers"] ?? 0) || 0),
        connectedPeers: Math.max(0, Number(item["connectedPeers"] ?? 0) || 0),
        lanPeers: Math.max(0, Number(item["lanPeers"] ?? 0) || 0),
        error: typeof item["error"] === "string" ? item["error"] : "",
        files
      }
    })
    .filter((r): r is AppSwarmTorrentRow => r !== null)
}

export const appendSwarmThroughputSample = (
  prev: ReadonlyArray<AppSwarmThroughputSample>,
  downBps: number,
  upBps: number,
  atMs = Date.now(),
  maxSamples = 48
): ReadonlyArray<AppSwarmThroughputSample> => {
  const sample: AppSwarmThroughputSample = {
    atMs,
    downBps: Math.max(0, Math.round(downBps)),
    upBps: Math.max(0, Math.round(upBps))
  }
  const next = [...prev, sample]
  return next.length > maxSamples ? next.slice(next.length - maxSamples) : next
}
