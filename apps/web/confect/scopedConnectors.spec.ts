import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import connectorMountsTable from "./_generated/tables/connectorMounts";
import connectorSyncedFilesTable from "./_generated/tables/connectorSyncedFiles";
import oauthConnectionsTable from "./_generated/tables/oauthConnections";
import projectConnectorOverridesTable from "./_generated/tables/projectConnectorOverrides";
import {
  ConnectorMountAccessModeSchema,
  ConnectorMountScopeSchema,
  ConnectorMountSyncStatusSchema,
  ConnectorMountVisibilitySchema,
} from "./tables/connectorMounts";
import {
  OAuthConnectionAuthKindSchema,
  OAuthConnectionOwnerScopeSchema,
  OAuthConnectionStatusSchema,
} from "./tables/oauthConnections";

/**
 * Strictly server-internal Confect group for scoped OAuth connections,
 * resource mounts (account / team / project), project overrides, and synced
 * file indexes. ZERO public Convex queries or mutations are exposed.
 */
export default GroupSpec.make()
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getConnectionInternal",
      args: () => ({
        connectionId: Schema.String,
      }),
      returns: () => Schema.NullOr(oauthConnectionsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listConnectionsByOwnerInternal",
      args: () => ({
        ownerScope: OAuthConnectionOwnerScopeSchema,
        ownerId: Schema.String,
      }),
      returns: () => Schema.Array(oauthConnectionsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertConnectionInternal",
      args: () => ({
        connectionId: Schema.String,
        ownerScope: OAuthConnectionOwnerScopeSchema,
        ownerId: Schema.String,
        createdByAccountId: Schema.String,
        provider: Schema.String,
        authKind: OAuthConnectionAuthKindSchema,
        displayName: Schema.String,
        accountLabel: Schema.String,
        externalAccountId: Schema.optional(Schema.String),
        grantedScopes: Schema.Array(Schema.String),
        status: OAuthConnectionStatusSchema,
        tokenEnc: Schema.String,
        keyVersion: Schema.String,
        expiresAtMs: Schema.optional(Schema.Number),
        lastError: Schema.optional(Schema.String),
        connectedMs: Schema.Number,
        updatedMs: Schema.Number,
      }),
      returns: () => oauthConnectionsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "revokeConnectionCascadeInternal",
      args: () => ({
        connectionId: Schema.String,
        updatedMs: Schema.Number,
      }),
      returns: () =>
        Schema.Struct({
          revoked: Schema.Boolean,
          disabledMountCount: Schema.Number,
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "getMountInternal",
      args: () => ({
        mountId: Schema.String,
      }),
      returns: () => Schema.NullOr(connectorMountsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listMountsByTargetInternal",
      args: () => ({
        targetScope: ConnectorMountScopeSchema,
        targetId: Schema.String,
      }),
      returns: () => Schema.Array(connectorMountsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listMountsByConnectionInternal",
      args: () => ({
        connectionId: Schema.String,
      }),
      returns: () => Schema.Array(connectorMountsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertMountInternal",
      args: () => ({
        mountId: Schema.String,
        targetScope: ConnectorMountScopeSchema,
        targetId: Schema.String,
        connectionId: Schema.String,
        provider: Schema.String,
        alias: Schema.String,
        displayName: Schema.String,
        visibility: ConnectorMountVisibilitySchema,
        accessMode: ConnectorMountAccessModeSchema,
        enabled: Schema.Boolean,
        resourceFilterJson: Schema.String,
        syncCursor: Schema.optional(Schema.String),
        syncStatus: Schema.optional(ConnectorMountSyncStatusSchema),
        lastSyncedMs: Schema.optional(Schema.Number),
        syncedFileCount: Schema.optional(Schema.Number),
        syncError: Schema.optional(Schema.String),
        createdByAccountId: Schema.String,
        createdMs: Schema.Number,
        updatedMs: Schema.Number,
      }),
      returns: () => connectorMountsTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "deleteMountInternal",
      args: () => ({
        mountId: Schema.String,
      }),
      returns: () =>
        Schema.Struct({
          deleted: Schema.Boolean,
          purgedSyncedFiles: Schema.Number,
        }),
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listProjectOverridesInternal",
      args: () => ({
        projectId: Schema.String,
      }),
      returns: () => Schema.Array(projectConnectorOverridesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertProjectOverrideInternal",
      args: () => ({
        projectId: Schema.String,
        teamMountId: Schema.String,
        enabled: Schema.Boolean,
        updatedByAccountId: Schema.String,
        updatedMs: Schema.Number,
      }),
      returns: () => projectConnectorOverridesTable.Doc,
    }),
  )
  .addFunction(
    FunctionSpec.internalQuery({
      name: "listSyncedFilesByMountInternal",
      args: () => ({
        mountId: Schema.String,
      }),
      returns: () => Schema.Array(connectorSyncedFilesTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.internalMutation({
      name: "upsertSyncedFilesBatchInternal",
      args: () => ({
        mountId: Schema.String,
        files: Schema.Array(
          Schema.Struct({
            externalFileId: Schema.String,
            parentExternalId: Schema.optional(Schema.String),
            name: Schema.String,
            relativePath: Schema.String,
            mimeType: Schema.String,
            sizeBytes: Schema.optional(Schema.Number),
            modifiedTime: Schema.optional(Schema.String),
            md5Checksum: Schema.optional(Schema.String),
            webViewLink: Schema.optional(Schema.String),
            isFolder: Schema.Boolean,
            contentPreview: Schema.optional(Schema.String),
            deleted: Schema.Boolean,
            syncedMs: Schema.Number,
          }),
        ),
      }),
      returns: () =>
        Schema.Struct({
          upsertedCount: Schema.Number,
        }),
    }),
  );
