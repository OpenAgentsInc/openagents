// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 built-in Swarm / Torrent Host-Control MCP tools).
import { sanitizeSwarmSecretText } from "../sidecars/swarmOperations.ts"

export type SwarmControlAction =
  | "pause"
  | "resume"
  | "pauseAll"
  | "resumeAll"
  | "verify"
  | "reannounce"
  | "reannounceAll"
  | "detach"

export interface SwarmStatusInput {
  readonly includePeers?: boolean | undefined
  readonly includeTorrents?: boolean | undefined
}

export interface SwarmInspectTorrentInput {
  readonly query: string
}

export interface SwarmSearchPirateFaceInput {
  readonly query: string
  readonly offline?: boolean | undefined
  readonly syncIndex?: boolean | undefined
}

export interface SwarmGetRepoInfoInput {
  readonly repoId: string
}

export interface SwarmDownloadInput {
  readonly magnet?: string | undefined
  readonly torrentPath?: string | undefined
  readonly repoId?: string | undefined
  readonly webseedUrl?: string | undefined
  readonly displayName?: string | undefined
  readonly pathInRepo?: string | undefined
  readonly sha256?: string | undefined
}

export interface SwarmControlInput {
  readonly action: SwarmControlAction
  readonly torrentId?: string | undefined
  readonly filePath?: string | undefined
}

export interface SwarmSetConfigInput {
  readonly enabled?: boolean | undefined
  readonly maxUploadMbps?: number | undefined
  readonly maxDownloadMbps?: number | undefined
  readonly hfFirst?: boolean | undefined
}

export interface SwarmPublishInput {
  readonly repo: string
  readonly files: ReadonlyArray<string>
  readonly quant?: string | undefined
  readonly revision?: string | undefined
  readonly license?: string | undefined
  readonly direct?: boolean | undefined
  readonly dryRun?: boolean | undefined
}

export interface SwarmHostControlMcpBackend {
  readonly swarmStatus?: ((input: SwarmStatusInput) => Promise<unknown>) | undefined
  readonly swarmInspectTorrent?: ((input: SwarmInspectTorrentInput) => Promise<unknown>) | undefined
  readonly swarmSearchPirateFace?: ((input: SwarmSearchPirateFaceInput) => Promise<unknown>) | undefined
  readonly swarmGetRepoInfo?: ((input: SwarmGetRepoInfoInput) => Promise<unknown>) | undefined
  readonly swarmDownload?: ((input: SwarmDownloadInput) => Promise<unknown>) | undefined
  readonly swarmControl?: ((input: SwarmControlInput) => Promise<unknown>) | undefined
  readonly swarmSetConfig?: ((input: SwarmSetConfigInput) => Promise<unknown>) | undefined
  readonly swarmPublish?: ((input: SwarmPublishInput) => Promise<unknown>) | undefined
  readonly swarmGetGlobalPyramid?: (() => Promise<unknown>) | undefined
}

const SWARM_CONTROL_ACTIONS: ReadonlySet<SwarmControlAction> = new Set([
  "pause",
  "resume",
  "pauseAll",
  "resumeAll",
  "verify",
  "reannounce",
  "reannounceAll",
  "detach"
])

const asStr = (val: unknown): string => (typeof val === "string" ? val : "")
const asStrArray = (val: unknown): Array<string> =>
  Array.isArray(val) ? val.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : []

/**
 * Defense-in-depth redaction for all Swarm MCP tool responses:
 * strips userinfo, `:6970/<passkey>` (plain and URL-encoded), and any `pfct_*` tokens.
 */
export function redactSwarmMcpString(raw: string): string {
  if (!raw) return ""
  return sanitizeSwarmSecretText(raw)
    .replace(
      /(%3A6970)%2F(?!%3Credacted%3E|<redacted>)(?:[^%\s"'&]|%(?!2F|26|3F|23))+(%2F(?:announce|scrape))?/gi,
      (_match, port: string, suffix?: string) => `${port}%2F<redacted>${suffix ?? ""}`
    )
    .replace(
      /(:6970)\/(?!<redacted>(?:\/|$|\s|["'&?#]))[^/\s"'&?#]+(\/(?:announce|scrape))?/gi,
      (_match, port: string, suffix?: string) => `${port}/<redacted>${suffix ?? ""}`
    )
    .replace(/\bpfct_[A-Za-z0-9._~+<=>-]+/gi, "<redacted>")
}

export function redactSwarmMcpPayload<T>(value: T, seen = new WeakSet<object>()): T {
  if (typeof value === "string") {
    return redactSwarmMcpString(value) as unknown as T
  }
  if (value === null || typeof value !== "object") {
    return value
  }
  if (seen.has(value)) {
    return value
  }
  seen.add(value)
  if (Array.isArray(value)) {
    return value.map((item) => redactSwarmMcpPayload(item, seen)) as unknown as T
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = redactSwarmMcpPayload(v, seen)
  }
  return out as T
}

export const SWARM_HOST_CONTROL_MCP_TOOLS: ReadonlyArray<{
  readonly name: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}> = [
  {
    name: "SwarmStatus",
    description:
      "Returns live BEP 52 swarm summary, peer discovery telemetry (NAT/uTP/DHT/LSD/holepunch), redacted trackers, active/seeded torrents, and connected peers.",
    inputSchema: {
      type: "object",
      properties: {
        includePeers: { type: "boolean" },
        includeTorrents: { type: "boolean" }
      },
      additionalProperties: false
    }
  },
  {
    name: "SwarmInspectTorrent",
    description:
      "Returns full telemetry for a single active or seeded torrent matching torrent id, btmh, btih, piecesRoot, displayName, or filePath, along with its connected peers and redacted magnet URI.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" }
      },
      required: ["query"],
      additionalProperties: false
    }
  },
  {
    name: "SwarmSearchPirateFace",
    description:
      "Searches the PirateFace model swarm catalog (online and/or local offline index) for BEP 52 model torrents.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        offline: { type: "boolean" },
        syncIndex: { type: "boolean" }
      },
      required: ["query"],
      additionalProperties: false
    }
  },
  {
    name: "SwarmGetRepoInfo",
    description:
      "Fetches PirateFace repository metadata, available quants/files, seeders/leechers, and redacted magnet/webseed links for an ORG/MODEL repoId.",
    inputSchema: {
      type: "object",
      properties: {
        repoId: { type: "string" }
      },
      required: ["repoId"],
      additionalProperties: false
    }
  },
  {
    name: "SwarmDownload",
    description:
      "Starts a real BEP 52 swarm download into ~/.openagents/models/. If repoId is provided without magnet or torrentPath, resolves PirateFace repo info first.",
    inputSchema: {
      type: "object",
      properties: {
        magnet: { type: "string" },
        torrentPath: { type: "string" },
        repoId: { type: "string" },
        webseedUrl: { type: "string" },
        displayName: { type: "string" },
        pathInRepo: { type: "string" },
        sha256: { type: "string" }
      },
      additionalProperties: false
    }
  },
  {
    name: "SwarmControl",
    description:
      "Executes a live swarm control action (pause, resume, pauseAll, resumeAll, verify, reannounce, reannounceAll, detach) on active transfers and seeded torrents.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "pause",
            "resume",
            "pauseAll",
            "resumeAll",
            "verify",
            "reannounce",
            "reannounceAll",
            "detach"
          ]
        },
        torrentId: { type: "string" },
        filePath: { type: "string" }
      },
      required: ["action"],
      additionalProperties: false
    }
  },
  {
    name: "SwarmSetConfig",
    description:
      "Persists and immediately applies live BEP 52 swarm configuration (enabled, maxUploadMbps, maxDownloadMbps, hfFirst).",
    inputSchema: {
      type: "object",
      properties: {
        enabled: { type: "boolean" },
        maxUploadMbps: { type: "number" },
        maxDownloadMbps: { type: "number" },
        hfFirst: { type: "boolean" }
      },
      additionalProperties: false
    }
  },
  {
    name: "SwarmPublish",
    description:
      "Computes BEP 52 Merkle roots and previews (dryRun=true, default) or publishes (dryRun=false) local model weight files to PirateFace.",
    inputSchema: {
      type: "object",
      properties: {
        repo: { type: "string" },
        files: { type: "array", items: { type: "string" } },
        quant: { type: "string" },
        revision: { type: "string" },
        license: { type: "string" },
        direct: { type: "boolean" },
        dryRun: { type: "boolean" }
      },
      required: ["repo", "files"],
      additionalProperties: false
    }
  },
  {
    name: "SwarmGetGlobalPyramid",
    description:
      "Fetches live PirateFace global swarm pyramid statistics and model category breakdowns.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    }
  }
]

export const SWARM_HOST_CONTROL_TOOL_NAMES: ReadonlySet<string> = new Set(
  SWARM_HOST_CONTROL_MCP_TOOLS.map((t) => t.name)
)

export async function dispatchSwarmHostControlMcpTool(
  backend: SwarmHostControlMcpBackend,
  toolName: string,
  args: Record<string, unknown>
): Promise<unknown> {
  switch (toolName) {
    case "SwarmStatus": {
      if (!backend.swarmStatus) {
        return { ok: false, error: "SwarmStatus is not configured on this host." }
      }
      const res = await backend.swarmStatus({
        ...(typeof args["includePeers"] === "boolean" ? { includePeers: args["includePeers"] } : {}),
        ...(typeof args["includeTorrents"] === "boolean"
          ? { includeTorrents: args["includeTorrents"] }
          : {})
      })
      return redactSwarmMcpPayload(res)
    }
    case "SwarmInspectTorrent": {
      if (!backend.swarmInspectTorrent) {
        return { ok: false, error: "SwarmInspectTorrent is not configured on this host." }
      }
      const query = asStr(args["query"]).trim()
      if (!query || /[\r\n\0]/.test(query)) {
        throw new Error("SwarmInspectTorrent requires a non-empty query without control characters")
      }
      return redactSwarmMcpPayload(await backend.swarmInspectTorrent({ query }))
    }
    case "SwarmSearchPirateFace": {
      if (!backend.swarmSearchPirateFace) {
        return { ok: false, error: "SwarmSearchPirateFace is not configured on this host." }
      }
      const query = asStr(args["query"]).trim()
      if (!query || query.length > 160 || /[\r\n\0]/.test(query)) {
        throw new Error(
          "SwarmSearchPirateFace requires a non-empty query (<= 160 printable characters)"
        )
      }
      return redactSwarmMcpPayload(
        await backend.swarmSearchPirateFace({
          query,
          ...(typeof args["offline"] === "boolean" ? { offline: args["offline"] } : {}),
          ...(typeof args["syncIndex"] === "boolean" ? { syncIndex: args["syncIndex"] } : {})
        })
      )
    }
    case "SwarmGetRepoInfo": {
      if (!backend.swarmGetRepoInfo) {
        return { ok: false, error: "SwarmGetRepoInfo is not configured on this host." }
      }
      const repoId = asStr(args["repoId"]).trim()
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(repoId)) {
        throw new Error("SwarmGetRepoInfo requires repoId in ORG/MODEL format")
      }
      return redactSwarmMcpPayload(await backend.swarmGetRepoInfo({ repoId }))
    }
    case "SwarmDownload": {
      if (!backend.swarmDownload) {
        return { ok: false, error: "SwarmDownload is not configured on this host." }
      }
      const magnet = asStr(args["magnet"]).trim()
      const torrentPath = asStr(args["torrentPath"]).trim()
      const repoId = asStr(args["repoId"]).trim()
      const webseedUrl = asStr(args["webseedUrl"]).trim()
      const displayName = asStr(args["displayName"]).trim()
      const pathInRepo = asStr(args["pathInRepo"]).trim()
      const sha256 = asStr(args["sha256"]).trim().toLowerCase()
      if (!magnet && !torrentPath && !repoId && !webseedUrl) {
        throw new Error(
          "SwarmDownload requires at least one of magnet, torrentPath, repoId, or webseedUrl"
        )
      }
      if (magnet && !magnet.toLowerCase().startsWith("magnet:?")) {
        throw new Error("SwarmDownload magnet must start with magnet:?")
      }
      if (webseedUrl && !/^https?:\/\//i.test(webseedUrl)) {
        throw new Error("SwarmDownload webseedUrl must use https:// or http://")
      }
      if (sha256 && !/^[0-9a-f]{64}$/.test(sha256)) {
        throw new Error("SwarmDownload sha256 must be 64 hex characters")
      }
      if (
        [magnet, torrentPath, repoId, webseedUrl, displayName, pathInRepo].some(
          (v) => v.length > 0 && /[\r\n\0]/.test(v)
        )
      ) {
        throw new Error("SwarmDownload fields must not contain control characters")
      }
      return redactSwarmMcpPayload(
        await backend.swarmDownload({
          ...(magnet ? { magnet } : {}),
          ...(torrentPath ? { torrentPath } : {}),
          ...(repoId ? { repoId } : {}),
          ...(webseedUrl ? { webseedUrl } : {}),
          ...(displayName ? { displayName } : {}),
          ...(pathInRepo ? { pathInRepo } : {}),
          ...(sha256 ? { sha256 } : {})
        })
      )
    }
    case "SwarmControl": {
      if (!backend.swarmControl) {
        return { ok: false, error: "SwarmControl is not configured on this host." }
      }
      const actionRaw = asStr(args["action"]).trim() as SwarmControlAction
      if (!SWARM_CONTROL_ACTIONS.has(actionRaw)) {
        throw new Error(
          "SwarmControl requires action in {pause, resume, pauseAll, resumeAll, verify, reannounce, reannounceAll, detach}"
        )
      }
      const torrentId = asStr(args["torrentId"]).trim()
      const filePath = asStr(args["filePath"]).trim()
      const isGlobal =
        actionRaw === "pauseAll" || actionRaw === "resumeAll" || actionRaw === "reannounceAll"
      if (!isGlobal && !torrentId && !filePath) {
        throw new Error(`SwarmControl action "${actionRaw}" requires torrentId or filePath`)
      }
      if ((torrentId && /[\r\n\0]/.test(torrentId)) || (filePath && /[\r\n\0]/.test(filePath))) {
        throw new Error("SwarmControl target contains invalid control characters")
      }
      return redactSwarmMcpPayload(
        await backend.swarmControl({
          action: actionRaw,
          ...(torrentId ? { torrentId } : {}),
          ...(filePath ? { filePath } : {})
        })
      )
    }
    case "SwarmSetConfig": {
      if (!backend.swarmSetConfig) {
        return { ok: false, error: "SwarmSetConfig is not configured on this host." }
      }
      const enabled = typeof args["enabled"] === "boolean" ? args["enabled"] : undefined
      const hfFirst = typeof args["hfFirst"] === "boolean" ? args["hfFirst"] : undefined
      const rawUp = args["maxUploadMbps"]
      const rawDown = args["maxDownloadMbps"]
      let maxUploadMbps: number | undefined
      if (rawUp !== undefined) {
        if (typeof rawUp !== "number" || !Number.isFinite(rawUp) || rawUp < 0) {
          throw new Error("SwarmSetConfig maxUploadMbps must be a finite number >= 0")
        }
        maxUploadMbps = rawUp
      }
      let maxDownloadMbps: number | undefined
      if (rawDown !== undefined) {
        if (typeof rawDown !== "number" || !Number.isFinite(rawDown) || rawDown < 0) {
          throw new Error("SwarmSetConfig maxDownloadMbps must be a finite number >= 0")
        }
        maxDownloadMbps = rawDown
      }
      return redactSwarmMcpPayload(
        await backend.swarmSetConfig({
          ...(enabled !== undefined ? { enabled } : {}),
          ...(maxUploadMbps !== undefined ? { maxUploadMbps } : {}),
          ...(maxDownloadMbps !== undefined ? { maxDownloadMbps } : {}),
          ...(hfFirst !== undefined ? { hfFirst } : {})
        })
      )
    }
    case "SwarmPublish": {
      if (!backend.swarmPublish) {
        return { ok: false, error: "SwarmPublish is not configured on this host." }
      }
      const repo = asStr(args["repo"]).trim()
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(repo)) {
        throw new Error("SwarmPublish requires repo in ORG/MODEL format")
      }
      const files = asStrArray(args["files"]).map((p) => p.trim())
      if (files.length === 0 || files.length > 16 || files.some((p) => /[\r\n\0]/.test(p))) {
        throw new Error("SwarmPublish requires 1 to 16 valid local file paths")
      }
      const quant = asStr(args["quant"]).trim()
      const revision = asStr(args["revision"]).trim()
      const license = asStr(args["license"]).trim()
      if ([quant, revision, license].some((v) => v.length > 0 && /[\r\n\0]/.test(v))) {
        throw new Error("SwarmPublish metadata fields must not contain control characters")
      }
      const dryRun = args["dryRun"] === false ? false : true
      return redactSwarmMcpPayload(
        await backend.swarmPublish({
          repo,
          files,
          ...(quant ? { quant } : {}),
          ...(revision ? { revision } : {}),
          ...(license ? { license } : {}),
          ...(typeof args["direct"] === "boolean" ? { direct: args["direct"] } : {}),
          dryRun
        })
      )
    }
    case "SwarmGetGlobalPyramid": {
      if (!backend.swarmGetGlobalPyramid) {
        return { ok: false, error: "SwarmGetGlobalPyramid is not configured on this host." }
      }
      return redactSwarmMcpPayload(await backend.swarmGetGlobalPyramid())
    }
    default:
      throw new Error(`Unknown OpenAgents swarm MCP tool: ${toolName}`)
  }
}
