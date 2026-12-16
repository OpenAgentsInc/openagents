/**
 * Layer 3 — Built-in MCP Resource tools (`list_mcp_resources` & `read_mcp_resource`).
 *
 * Exposes connected MCP servers' `resources/list` and `resources/read` capabilities
 * (including automatic large text/binary blob spill-to-disk) as read-only, concurrency-safe
 * `WorkspaceTool`s ready for Wave 2B `ChatSession` registration.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { McpManager, ReadMcpResourceOptions } from "../mcp/client.ts"
import type { WorkspaceTool } from "./workspaceTools.ts"

export const LIST_MCP_RESOURCES_TOOL_NAME = "list_mcp_resources"
export const READ_MCP_RESOURCE_TOOL_NAME = "read_mcp_resource"

const ListMcpResourcesArgsSchema = Schema.Struct({
  server: Schema.optionalKey(Schema.String)
})
const ListMcpResourcesArgsFromJson = Schema.fromJsonString(ListMcpResourcesArgsSchema)

const ReadMcpResourceArgsSchema = Schema.Struct({
  server: Schema.NonEmptyString,
  uri: Schema.NonEmptyString
})
const ReadMcpResourceArgsFromJson = Schema.fromJsonString(ReadMcpResourceArgsSchema)

export function createListMcpResourcesTool(manager: McpManager): WorkspaceTool {
  return {
    name: LIST_MCP_RESOURCES_TOOL_NAME,
    description:
      "List available resources exposed by connected MCP servers (`resources/list`). Optionally filter to a single server via `{ server }`.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        server: {
          type: "string",
          description:
            "Optional MCP server name to query. When omitted, lists resources across all connected MCP servers."
        }
      },
      required: []
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(ListMcpResourcesArgsSchema)(input ?? {})
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error: "Invalid `list_mcp_resources` arguments. Expected `{ server?: string }`."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(ListMcpResourcesArgsFromJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      const server = decoded.value.server?.trim()
      return server ? `server=${server}` : "all servers"
    },
    executeRaw: (rawArgs) =>
      Effect.tryPromise({
        try: async () => {
          const decoded = Schema.decodeOption(ListMcpResourcesArgsFromJson)(rawArgs.trim() || "{}")
          if (Option.isNone(decoded)) {
            return {
              ok: false,
              preview: "invalid arguments",
              content: "Invalid `list_mcp_resources` arguments. Expected `{ server?: string }`."
            }
          }
          const server = decoded.value.server?.trim() || undefined
          const resources = await manager.listResources(server)
          const servers = [...new Set(resources.map((r) => r.serverName))].sort()
          return {
            ok: true,
            preview: `${resources.length} resource${resources.length === 1 ? "" : "s"}`,
            content: JSON.stringify(
              {
                resources,
                totalCount: resources.length,
                servers
              },
              null,
              2
            )
          }
        },
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(
        Effect.catch((msg) =>
          Effect.succeed({
            ok: false,
            preview: "list_mcp_resources failed",
            content: `Error listing MCP resources: ${msg}`
          })
        )
      )
  }
}

export function createReadMcpResourceTool(
  manager: McpManager,
  options: ReadMcpResourceOptions = {}
): WorkspaceTool {
  return {
    name: READ_MCP_RESOURCE_TOOL_NAME,
    description:
      "Read a specific resource from a connected MCP server (`resources/read`) by `{ server, uri }`. Large text or binary blobs are automatically spilled to a local temp file with path, byte length, and SHA-256 metadata.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        server: {
          type: "string",
          description: "Connected MCP server name."
        },
        uri: {
          type: "string",
          description: "Resource URI to read (as returned by `list_mcp_resources`)."
        }
      },
      required: ["server", "uri"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(ReadMcpResourceArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error: "Invalid `read_mcp_resource` arguments. Expected `{ server: string, uri: string }`."
        }
      }
      if (decoded.value.server.trim().length === 0 || decoded.value.uri.trim().length === 0) {
        return {
          ok: false,
          error: "`read_mcp_resource` requires non-empty `server` and `uri`."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (rawArgs) => {
      const decoded = Schema.decodeOption(ReadMcpResourceArgsFromJson)(rawArgs.trim() || "{}")
      if (Option.isNone(decoded)) return ""
      return `${decoded.value.server}:${decoded.value.uri}`.slice(0, 72)
    },
    executeRaw: (rawArgs) =>
      Effect.tryPromise({
        try: async () => {
          const decoded = Schema.decodeOption(ReadMcpResourceArgsFromJson)(rawArgs.trim() || "{}")
          if (Option.isNone(decoded)) {
            return {
              ok: false,
              preview: "invalid arguments",
              content:
                "Invalid `read_mcp_resource` arguments. Expected `{ server: string, uri: string }`."
            }
          }
          const server = decoded.value.server.trim()
          const uri = decoded.value.uri.trim()
          if (server.length === 0 || uri.length === 0) {
            return {
              ok: false,
              preview: "missing server or uri",
              content: "Error: `read_mcp_resource` requires non-empty `server` and `uri`."
            }
          }
          const result = await manager.readResource(server, uri, options)
          const totalBytes = result.contents.reduce((acc, c) => acc + c.byteLength, 0)
          const spilledCount = result.contents.filter((c) => c.spilledFilePath !== undefined).length
          const preview =
            spilledCount > 0
              ? `${result.contents.length} item${result.contents.length === 1 ? "" : "s"} (${totalBytes}B, ${spilledCount} spilled)`
              : `${result.contents.length} item${result.contents.length === 1 ? "" : "s"} (${totalBytes}B)`
          return {
            ok: true,
            preview,
            content: JSON.stringify(result, null, 2)
          }
        },
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(
        Effect.catch((msg) =>
          Effect.succeed({
            ok: false,
            preview: "read_mcp_resource failed",
            content: `Error reading MCP resource: ${msg}`
          })
        )
      )
  }
}

export function createMcpResourceTools(
  manager: McpManager,
  options: ReadMcpResourceOptions = {}
): ReadonlyArray<WorkspaceTool> {
  return [createListMcpResourcesTool(manager), createReadMcpResourceTool(manager, options)]
}
