import { Effect, Layer, Option, Schema } from "effect"
import { McpServer, Tool, Toolkit } from "effect/ai"
import {
  BrowsableResourceItem,
  ConnectorAccessMode,
  ConnectorMountRecord,
  ConnectorScope,
  ConnectorSyncMode,
  ConnectorVisibility,
  DriveFileSummary,
  DriveSyncSummary,
  OAuthConnectionPublicRecord,
  ScopedOAuthProviderKind
} from "@openagentsinc/shared/scoped-connectors.ts"
import {
  ScopedConnectorService,
  type ScopedConnectorServiceApi
} from "../server/connectors/ScopedConnectorService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { McpCurrentAccount } from "./OAuthServer.ts"
import { withMcpSpan } from "./Telemetry.ts"

export const SCOPED_CONNECTORS_MCP_TOOL_NAMES = [
  "list_oauth_connections",
  "browse_oauth_resources",
  "mount_scoped_connector",
  "drive_list_mounts",
  "drive_list_files",
  "drive_search_files",
  "drive_get_file_metadata",
  "drive_read_file",
  "drive_create_or_update_file",
  "drive_create_folder",
  "drive_trash_file",
  "drive_sync_now"
] as const

const ListOAuthConnectionsTool = Tool.make("list_oauth_connections", {
  description:
    "List non-secret metadata for connected third-party OAuth accounts (Google Drive, Google Workspace, Slack, Notion, etc.) owned by the caller or a team/project.",
  parameters: Schema.Struct({
    owner_scope: Schema.optional(ConnectorScope),
    owner_id: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    connections: Schema.Array(OAuthConnectionPublicRecord),
    count: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)

const BrowseOAuthResourcesTool = Tool.make("browse_oauth_resources", {
  description:
    "Browse folders and Shared Drives on a connected Google Drive account to pick a rootFolderId to mount on a team or project.",
  parameters: Schema.Struct({
    connection_id: Schema.String,
    parent_id: Schema.optional(Schema.String),
    drive_id: Schema.optional(Schema.String),
    query: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    items: Schema.Array(BrowsableResourceItem),
    count: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)

const MountScopedConnectorTool = Tool.make("mount_scoped_connector", {
  description:
    "Mount a specific Google Drive folder (or other third-party resource) to an account, team (inherited by all projects in that team), or project with explicit visibility (private/team/public) and access_mode (read_write default; read_only required for public).",
  parameters: Schema.Struct({
    target_scope: ConnectorScope,
    target_id: Schema.String,
    connection_id: Schema.String,
    provider: ScopedOAuthProviderKind,
    alias: Schema.String,
    display_name: Schema.optional(Schema.String),
    visibility: Schema.optional(ConnectorVisibility),
    access_mode: Schema.optional(ConnectorAccessMode),
    folder_id: Schema.String,
    folder_name: Schema.optional(Schema.String),
    drive_id: Schema.optional(Schema.String),
    include_subfolders: Schema.optional(Schema.Boolean),
    sync_mode: Schema.optional(ConnectorSyncMode)
  }),
  success: Schema.Struct({
    mount: ConnectorMountRecord
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)

const DriveListMountsTool = Tool.make("drive_list_mounts", {
  description:
    "List resolved Google Drive mounts available to a project (including mounts inherited from the project's team) or directly on a team/account.",
  parameters: Schema.Struct({
    project_id: Schema.optional(Schema.String),
    team_id: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    mounts: Schema.Array(ConnectorMountRecord),
    count: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)

const DriveListFilesTool = Tool.make("drive_list_files", {
  description:
    "List files and subfolders inside a mounted Google Drive folder (enforces server-side folder jail).",
  parameters: Schema.Struct({
    mount_id: Schema.String,
    folder_id: Schema.optional(Schema.String),
    page_token: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    files: Schema.Array(DriveFileSummary),
    nextPageToken: Schema.optional(Schema.String),
    count: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)

const DriveSearchFilesTool = Tool.make("drive_search_files", {
  description:
    "Search files by name or content strictly within a mounted Google Drive folder subtree.",
  parameters: Schema.Struct({
    mount_id: Schema.String,
    query: Schema.String,
    mime_type: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Number)
  }),
  success: Schema.Struct({
    files: Schema.Array(DriveFileSummary),
    count: Schema.Number
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)

const DriveGetFileMetadataTool = Tool.make("drive_get_file_metadata", {
  description: "Fetch metadata for a Google Drive file inside a mounted folder.",
  parameters: Schema.Struct({
    mount_id: Schema.String,
    file_id: Schema.String
  }),
  success: Schema.Struct({
    file: DriveFileSummary
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)

const DriveReadFileExtractionSchema = Schema.Struct({
  format: Schema.String,
  truncated: Schema.Boolean,
  pageCount: Schema.optional(Schema.Number),
  pagesReturned: Schema.optional(Schema.Array(Schema.Number)),
  likelyVisualOrScanned: Schema.optional(Schema.Boolean),
  title: Schema.optional(Schema.String),
  author: Schema.optional(Schema.String),
  hint: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String)
})

const DriveReadFileTool = Tool.make("drive_read_file", {
  description:
    "Read or export a Google Drive file inside a mounted folder. Automatically exports Google Docs/Sheets/Slides to text AND extracts layout-accurate Unicode text + metadata from PDFs (including Chromium/Skia/Figma CID-keyed fonts) and Office documents (DOCX/XLSX/PPTX). Pass `pages` (e.g. \"1-5\") for PDF page ranges, or `include_raw_base64: true` (e.g. with `oa-mcp --save-file <path.pdf>`) to also retrieve raw binary bytes for visual inspection.",
  parameters: Schema.Struct({
    mount_id: Schema.String,
    file_id: Schema.String,
    export_format: Schema.optional(Schema.String),
    pages: Schema.optional(Schema.String),
    include_raw_base64: Schema.optional(Schema.Boolean)
  }),
  success: Schema.Struct({
    file: DriveFileSummary,
    content: Schema.String,
    encoding: Schema.Literals(["utf8", "base64"]),
    contentType: Schema.String,
    byteLength: Schema.Number,
    extractedText: Schema.optional(Schema.String),
    extraction: Schema.optional(DriveReadFileExtractionSchema)
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)

const DriveCreateOrUpdateFileTool = Tool.make("drive_create_or_update_file", {
  description:
    "Create or update a file inside a read-write Google Drive mount and immediately refresh the synced library mirror.",
  parameters: Schema.Struct({
    mount_id: Schema.String,
    parent_folder_id: Schema.optional(Schema.String),
    file_id: Schema.optional(Schema.String),
    name: Schema.String,
    content: Schema.String,
    mime_type: Schema.optional(Schema.String),
    expected_modified_time: Schema.optional(Schema.String)
  }),
  success: Schema.Struct({
    file: DriveFileSummary
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)

const DriveCreateFolderTool = Tool.make("drive_create_folder", {
  description: "Create a subfolder inside a read-write Google Drive mount.",
  parameters: Schema.Struct({
    mount_id: Schema.String,
    parent_folder_id: Schema.optional(Schema.String),
    name: Schema.String
  }),
  success: Schema.Struct({
    folder: DriveFileSummary
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)

const DriveTrashFileTool = Tool.make("drive_trash_file", {
  description:
    "Move a file inside a read-write Google Drive mount to Google Drive Trash (recoverable; never hard-deletes).",
  parameters: Schema.Struct({
    mount_id: Schema.String,
    file_id: Schema.String
  }),
  success: Schema.Struct({
    fileId: Schema.String,
    trashed: Schema.Boolean
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)

const DriveSyncNowTool = Tool.make("drive_sync_now", {
  description:
    "Run an immediate incremental Google Drive sync for a mount so Project Library mirrors the latest folder changes.",
  parameters: Schema.Struct({
    mount_id: Schema.String
  }),
  success: Schema.Struct({
    summary: DriveSyncSummary
  }),
  failure: Schema.String,
  dependencies: [McpCurrentAccount]
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)

export const ScopedConnectorsMcpToolkit = Toolkit.make(
  ListOAuthConnectionsTool,
  BrowseOAuthResourcesTool,
  MountScopedConnectorTool,
  DriveListMountsTool,
  DriveListFilesTool,
  DriveSearchFilesTool,
  DriveGetFileMetadataTool,
  DriveReadFileTool,
  DriveCreateOrUpdateFileTool,
  DriveCreateFolderTool,
  DriveTrashFileTool,
  DriveSyncNowTool
)

export interface ScopedConnectorsToolkitDeps {
  readonly scopedConnectors: ScopedConnectorServiceApi
  readonly teamProjectStoreOpt?: Option.Option<TeamProjectStore["Service"]> | undefined
}

const mapErr = (err: unknown): string =>
  err && typeof err === "object" && "message" in err && typeof err.message === "string"
    ? err.message
    : String(err)

export const makeScopedConnectorsToolkitHandlers = (deps: ScopedConnectorsToolkitDeps) =>
  ScopedConnectorsMcpToolkit.toLayer({
    list_oauth_connections: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const scope = params.owner_scope ?? "account"
        const ownerId = params.owner_id?.trim() || account.accountId
        const connections = yield* deps.scopedConnectors
          .listConnections(scope, ownerId)
          .pipe(Effect.mapError(mapErr))
        return { connections: [...connections], count: connections.length }
      }).pipe(withMcpSpan({ method: "tools/call", target: "list_oauth_connections" })),

    browse_oauth_resources: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const items = yield* deps.scopedConnectors
          .browseResources(account.accountId, params.connection_id, {
            ...(params.parent_id ? { parentId: params.parent_id } : {}),
            ...(params.drive_id ? { driveId: params.drive_id } : {}),
            ...(params.query ? { query: params.query } : {}),
            ...(params.limit !== undefined ? { limit: params.limit } : {})
          })
          .pipe(Effect.mapError(mapErr))
        return { items: [...items], count: items.length }
      }).pipe(withMcpSpan({ method: "tools/call", target: "browse_oauth_resources" })),

    mount_scoped_connector: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const mount = yield* deps.scopedConnectors
          .upsertMount(account.accountId, params.target_scope, params.target_id, {
            connectionId: params.connection_id,
            provider: params.provider,
            alias: params.alias,
            ...(params.display_name ? { displayName: params.display_name } : {}),
            ...(params.visibility ? { visibility: params.visibility } : {}),
            ...(params.access_mode ? { accessMode: params.access_mode } : {}),
            resourceFilter: {
              kind: "google_drive",
              rootFolderId: params.folder_id,
              rootFolderName: params.folder_name ?? params.alias,
              ...(params.drive_id ? { driveId: params.drive_id } : {}),
              includeSubfolders: params.include_subfolders ?? true,
              syncMode: params.sync_mode ?? "bidirectional"
            }
          })
          .pipe(Effect.mapError(mapErr))
        return { mount }
      }).pipe(withMcpSpan({ method: "tools/call", target: "mount_scoped_connector" })),

    drive_list_mounts: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        if (params.project_id && params.project_id.trim().length > 0) {
          let teamId: string | null = params.team_id?.trim() || null
          let teamName: string | undefined = undefined
          if (deps.teamProjectStoreOpt && Option.isSome(deps.teamProjectStoreOpt)) {
            const proj = yield* deps.teamProjectStoreOpt.value
              .getProject(account.accountId, params.project_id.trim())
              .pipe(Effect.catch(() => Effect.succeed(null)))
            if (proj?.teamId) {
              teamId = proj.teamId
              const details = yield* deps.teamProjectStoreOpt.value
                .getTeam(account.accountId, proj.teamId)
                .pipe(Effect.catch(() => Effect.succeed(null)))
              if (details) teamName = details.team.name
            }
          }
          const resolved = yield* deps.scopedConnectors
            .resolveEffectiveProjectConnectors({
              callerAccountId: account.accountId,
              projectId: params.project_id.trim(),
              teamId,
              ...(teamName ? { teamName } : {}),
              isTeamMember: true
            })
            .pipe(Effect.mapError(mapErr))
          const mounts = resolved.effectiveMounts.filter(
            (m) => m.provider === "google_drive" || m.provider === "google_workspace"
          )
          return { mounts, count: mounts.length }
        }
        const scope = params.team_id ? "team" : "account"
        const scopeId = params.team_id?.trim() || account.accountId
        const all = yield* deps.scopedConnectors
          .listMounts(scope, scopeId)
          .pipe(Effect.mapError(mapErr))
        const mounts = all.filter(
          (m) => m.provider === "google_drive" || m.provider === "google_workspace"
        )
        return { mounts, count: mounts.length }
      }).pipe(withMcpSpan({ method: "tools/call", target: "drive_list_mounts" })),

    drive_list_files: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const res = yield* deps.scopedConnectors
          .driveListFiles(account.accountId, params.mount_id, {
            ...(params.folder_id ? { folderId: params.folder_id } : {}),
            ...(params.page_token ? { pageToken: params.page_token } : {}),
            ...(params.limit !== undefined ? { limit: params.limit } : {})
          })
          .pipe(Effect.mapError(mapErr))
        return {
          files: [...res.files],
          ...(res.nextPageToken ? { nextPageToken: res.nextPageToken } : {}),
          count: res.files.length
        }
      }).pipe(withMcpSpan({ method: "tools/call", target: "drive_list_files" })),

    drive_search_files: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const files = yield* deps.scopedConnectors
          .driveSearchFiles(account.accountId, params.mount_id, {
            query: params.query,
            ...(params.mime_type ? { mimeType: params.mime_type } : {}),
            ...(params.limit !== undefined ? { limit: params.limit } : {})
          })
          .pipe(Effect.mapError(mapErr))
        return { files: [...files], count: files.length }
      }).pipe(withMcpSpan({ method: "tools/call", target: "drive_search_files" })),

    drive_get_file_metadata: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const file = yield* deps.scopedConnectors
          .driveGetFileMetadata(account.accountId, params.mount_id, params.file_id)
          .pipe(Effect.mapError(mapErr))
        return { file }
      }).pipe(withMcpSpan({ method: "tools/call", target: "drive_get_file_metadata" })),

    drive_read_file: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.scopedConnectors
          .driveReadFile(account.accountId, params.mount_id, params.file_id, {
            ...(params.export_format ? { exportFormat: params.export_format } : {}),
            ...(params.pages ? { pages: params.pages } : {}),
            ...(params.include_raw_base64 !== undefined
              ? { includeRawBase64: params.include_raw_base64 }
              : {})
          })
          .pipe(Effect.mapError(mapErr))
      }).pipe(withMcpSpan({ method: "tools/call", target: "drive_read_file" })),

    drive_create_or_update_file: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const file = yield* deps.scopedConnectors
          .driveCreateOrUpdateFile(account.accountId, params.mount_id, {
            ...(params.parent_folder_id ? { parentFolderId: params.parent_folder_id } : {}),
            ...(params.file_id ? { fileId: params.file_id } : {}),
            name: params.name,
            content: params.content,
            ...(params.mime_type ? { mimeType: params.mime_type } : {}),
            ...(params.expected_modified_time
              ? { expectedModifiedTime: params.expected_modified_time }
              : {})
          })
          .pipe(Effect.mapError(mapErr))
        return { file }
      }).pipe(withMcpSpan({ method: "tools/call", target: "drive_create_or_update_file" })),

    drive_create_folder: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const folder = yield* deps.scopedConnectors
          .driveCreateFolder(account.accountId, params.mount_id, {
            ...(params.parent_folder_id ? { parentFolderId: params.parent_folder_id } : {}),
            name: params.name
          })
          .pipe(Effect.mapError(mapErr))
        return { folder }
      }).pipe(withMcpSpan({ method: "tools/call", target: "drive_create_folder" })),

    drive_trash_file: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        return yield* deps.scopedConnectors
          .driveTrashFile(account.accountId, params.mount_id, params.file_id)
          .pipe(Effect.mapError(mapErr))
      }).pipe(withMcpSpan({ method: "tools/call", target: "drive_trash_file" })),

    drive_sync_now: (params) =>
      Effect.gen(function*() {
        const account = yield* McpCurrentAccount
        const summary = yield* deps.scopedConnectors
          .driveSyncNow(account.accountId, params.mount_id)
          .pipe(Effect.mapError(mapErr))
        return { summary }
      }).pipe(withMcpSpan({ method: "tools/call", target: "drive_sync_now" }))
  })

export const makeScopedConnectorsControlPlaneRegistrations = () =>
  Layer.unwrap(
    Effect.gen(function*() {
      const scopedConnectorsOpt = yield* Effect.serviceOption(ScopedConnectorService)
      const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
      if (Option.isNone(scopedConnectorsOpt)) {
        return Layer.empty
      }
      const handlers = makeScopedConnectorsToolkitHandlers({
        scopedConnectors: scopedConnectorsOpt.value,
        teamProjectStoreOpt
      })
      return McpServer.toolkit(ScopedConnectorsMcpToolkit).pipe(Layer.provide(handlers))
    })
  )
