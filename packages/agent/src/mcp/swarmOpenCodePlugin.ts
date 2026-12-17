// Firm reason: 6 (OpenCode Effect plugin exposing all 9 Swarm/Torrent Host-Control MCP tools directly to every Desktop chat session — Agent Q, Gemini, Claude, OpenRouter).
import { Plugin, Tool } from "../engine/pluginContract.ts"
import { Effect, Schema } from "effect"
import {
  dispatchHostControlMcpTool,
  type HostControlMcpBackend
} from "./hostControlMcpTools.ts"

export interface SwarmOpenCodePluginOptions {
  readonly backend: HostControlMcpBackend
  readonly resolveCwd?: (() => string) | undefined
}

const runSwarmTool = (
  options: SwarmOpenCodePluginOptions,
  mcpName: string,
  input: Record<string, unknown>
) =>
  Effect.tryPromise({
    try: async () => {
      const result = await dispatchHostControlMcpTool(
        options.backend,
        mcpName,
        input,
        options.resolveCwd?.() ?? process.cwd()
      )
      return {
        content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }]
      }
    },
    catch: (err) =>
      new Tool.Error({
        message: err instanceof Error ? err.message : String(err)
      })
  })

/**
 * OpenCode Effect plugin registering all 9 Swarm / PirateFace BitTorrent tools
 * directly into every Desktop chat session via `extraPlugins`.
 */
export const createSwarmOpenCodePlugin = (
  options: SwarmOpenCodePluginOptions
): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.desktop.swarm-tools",
    effect: (ctx) =>
      Effect.gen(function* () {
        yield* ctx.tool.transform((editor) => {
          const defs: ReadonlyArray<Tool.Info<any, any>> = [
            {
              name: "swarm_status",
              description:
                "Get live OpenAgents BitTorrent / PirateFace swarm status: seeding/downloading counts, connected peers, seeders, leechers, upload/download speeds, NAT/uTP/DHT/holepunch telemetry, redacted trackers, and active torrents.",
              input: Schema.Struct({
                includePeers: Schema.optionalKey(Schema.Boolean),
                includeTorrents: Schema.optionalKey(Schema.Boolean)
              }),
              execute: (input: Record<string, unknown>) =>
                runSwarmTool(options, "SwarmStatus", input)
            },
            {
              name: "swarm_inspect_torrent",
              description:
                "Inspect a single active local torrent by displayName, torrent id, btmh, btih, piecesRoot, or filePath, returning piece progress, Merkle status, connected peers, trackers, and redacted magnet.",
              input: Schema.Struct({
                query: Schema.String
              }),
              execute: (input: Record<string, unknown>) =>
                runSwarmTool(options, "SwarmInspectTorrent", input)
            },
            {
              name: "swarm_search_pirateface",
              description:
                "Search PirateFace's open-weight AI model torrent catalog by model/repo name or keyword.",
              input: Schema.Struct({
                query: Schema.String,
                offline: Schema.optionalKey(Schema.Boolean),
                syncIndex: Schema.optionalKey(Schema.Boolean)
              }),
              execute: (input: Record<string, unknown>) =>
                runSwarmTool(options, "SwarmSearchPirateFace", input)
            },
            {
              name: "swarm_get_repo_info",
              description:
                "Fetch PirateFace repository metadata (quants, files, SHA-256 hashes, seeder/leecher counts, magnets) for a repoId such as 'unsloth/Qwen3.5-0.8B-GGUF'.",
              input: Schema.Struct({
                repoId: Schema.String
              }),
              execute: (input: Record<string, unknown>) =>
                runSwarmTool(options, "SwarmGetRepoInfo", input)
            },
            {
              name: "swarm_download",
              description:
                "Start a real BEP 52 BitTorrent model download into ~/.openagents/models/ from a magnet URI, local .torrent path, PirateFace repoId, or webseed URL.",
              input: Schema.Struct({
                magnet: Schema.optionalKey(Schema.String),
                torrentPath: Schema.optionalKey(Schema.String),
                repoId: Schema.optionalKey(Schema.String),
                webseedUrl: Schema.optionalKey(Schema.String),
                displayName: Schema.optionalKey(Schema.String),
                pathInRepo: Schema.optionalKey(Schema.String),
                sha256: Schema.optionalKey(Schema.String)
              }),
              execute: (input: Record<string, unknown>) =>
                runSwarmTool(options, "SwarmDownload", input)
            },
            {
              name: "swarm_control",
              description:
                "Control local swarm torrents: pause, resume, pauseAll, resumeAll, verify, reannounce, reannounceAll, or detach.",
              input: Schema.Struct({
                action: Schema.Literals([
                  "pause",
                  "resume",
                  "pauseAll",
                  "resumeAll",
                  "verify",
                  "reannounce",
                  "reannounceAll",
                  "detach"
                ] as const),
                torrentId: Schema.optionalKey(Schema.String),
                filePath: Schema.optionalKey(Schema.String)
              }),
              execute: (input: Record<string, unknown>) =>
                runSwarmTool(options, "SwarmControl", input)
            },
            {
              name: "swarm_set_config",
              description:
                "Update live swarm seeding configuration (enabled, maxUploadMbps, maxDownloadMbps, hfFirst).",
              input: Schema.Struct({
                enabled: Schema.optionalKey(Schema.Boolean),
                maxUploadMbps: Schema.optionalKey(Schema.Number),
                maxDownloadMbps: Schema.optionalKey(Schema.Number),
                hfFirst: Schema.optionalKey(Schema.Boolean)
              }),
              execute: (input: Record<string, unknown>) =>
                runSwarmTool(options, "SwarmSetConfig", input)
            },
            {
              name: "swarm_publish",
              description:
                "Preview (dryRun: true default) or submit local model files to PirateFace as a verified BEP 52 community torrent.",
              input: Schema.Struct({
                repo: Schema.String,
                files: Schema.Array(Schema.String),
                quant: Schema.optionalKey(Schema.String),
                revision: Schema.optionalKey(Schema.String),
                license: Schema.optionalKey(Schema.String),
                direct: Schema.optionalKey(Schema.Boolean),
                dryRun: Schema.optionalKey(Schema.Boolean)
              }),
              execute: (input: Record<string, unknown>) =>
                runSwarmTool(options, "SwarmPublish", input)
            },
            {
              name: "swarm_get_global_pyramid",
              description:
                "Fetch live PirateFace global swarm pyramid statistics, peer counts, and model categories.",
              input: Schema.Struct({}),
              execute: (input: Record<string, unknown>) =>
                runSwarmTool(options, "SwarmGetGlobalPyramid", input)
            }
          ]

          for (const tool of defs) {
            if (!editor.get(tool.name)) {
              editor.add({
                ...tool,
                options: { ...tool.options, namespace: "swarm" }
              })
            }
          }
        })
      })
  })
