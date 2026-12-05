import { FunctionSpec, GroupSpec } from "@confect/core";
import * as Schema from "effect/Schema";
import { Id } from "./_generated/id";
import desktopAuditTable from "./_generated/tables/desktopAudit";
import desktopExecsTable from "./_generated/tables/desktopExecs";
import desktopGrantsTable from "./_generated/tables/desktopGrants";
import desktopHostsTable from "./_generated/tables/desktopHosts";
import RequireAccount from "./middleware/RequireAccount.spec";
import {
  DesktopHostDrainStateSchema,
  DesktopHostRightSchema,
  DesktopHostSwarmSummarySchema,
  DesktopHostUpdateStatusSchema,
  DesktopRefusalCodeSchema,
} from "./shared/schemas";

export class DesktopRefusalError extends Schema.TaggedError<
  DesktopRefusalError,
  { readonly brand: unique symbol }
>()("DesktopRefusalError", {
  code: DesktopRefusalCodeSchema,
  reason: Schema.String,
}) {}

export const DesktopHostSummarySchema = Schema.Struct({
  host: desktopHostsTable.Doc,
  online: Schema.Boolean,
  activeGrants: Schema.Array(desktopGrantsTable.Doc),
});

export const RevokeHostResultSchema = Schema.Struct({
  hostId: Schema.String,
  epoch: Schema.Number,
  revokedCount: Schema.Number,
});

export default GroupSpec.make()
  .middleware(RequireAccount)
  .addFunction(
    FunctionSpec.publicMutation({
      name: "registerHost",
      args: () => ({
        hostId: Schema.String,
        label: Schema.optional(Schema.String),
        hostname: Schema.optional(Schema.String),
        platform: Schema.optional(Schema.String),
        arch: Schema.optional(Schema.String),
        generation: Schema.optional(Schema.Number),
        workspaceRoots: Schema.Array(Schema.String),
        capabilities: Schema.optional(Schema.Array(Schema.String)),
        daemonVersion: Schema.optional(Schema.String),
        workerVersion: Schema.optional(Schema.String),
        stagedVersion: Schema.optional(Schema.String),
        drainState: Schema.optional(DesktopHostDrainStateSchema),
        diskFreeGb: Schema.optional(Schema.Number),
        uptimeMs: Schema.optional(Schema.Number),
        lastCrashSummary: Schema.optional(Schema.String),
        updateStatus: Schema.optional(DesktopHostUpdateStatusSchema),
        activeRuns: Schema.optional(Schema.Number),
        maxRuns: Schema.optional(Schema.Number),
        swarmSummary: Schema.optional(DesktopHostSwarmSummarySchema),
      }),
      returns: () => desktopHostsTable.Doc,
      error: () => DesktopRefusalError,
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "heartbeatHost",
      args: () => ({
        hostId: Schema.String,
        workspaceRoots: Schema.optional(Schema.Array(Schema.String)),
        capabilities: Schema.optional(Schema.Array(Schema.String)),
        daemonVersion: Schema.optional(Schema.String),
        workerVersion: Schema.optional(Schema.String),
        stagedVersion: Schema.optional(Schema.String),
        drainState: Schema.optional(DesktopHostDrainStateSchema),
        diskFreeGb: Schema.optional(Schema.Number),
        uptimeMs: Schema.optional(Schema.Number),
        lastCrashSummary: Schema.optional(Schema.String),
        updateStatus: Schema.optional(DesktopHostUpdateStatusSchema),
        activeRuns: Schema.optional(Schema.Number),
        maxRuns: Schema.optional(Schema.Number),
        swarmSummary: Schema.optional(DesktopHostSwarmSummarySchema),
      }),
      returns: () => desktopHostsTable.Doc,
      error: () => DesktopRefusalError,
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listHosts",
      returns: () => Schema.Array(DesktopHostSummarySchema),
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "issueGrant",
      args: () => ({
        hostId: Schema.String,
        grantId: Schema.optional(Schema.String),
        rights: Schema.optional(Schema.Array(DesktopHostRightSchema)),
        workspaceRoots: Schema.optional(Schema.Array(Schema.String)),
        ttlSeconds: Schema.optional(Schema.Number),
      }),
      returns: () => desktopGrantsTable.Doc,
      error: () => DesktopRefusalError,
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "revokeHost",
      args: () => ({
        hostId: Schema.String,
        grantId: Schema.optional(Schema.String),
        reason: Schema.optional(Schema.String),
      }),
      returns: () => RevokeHostResultSchema,
      error: () => DesktopRefusalError,
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "enqueueExec",
      args: () => ({
        hostId: Schema.String,
        grantId: Schema.String,
        execId: Schema.optional(Schema.String),
        epoch: Schema.optional(Schema.Number),
        command: Schema.String,
        cwd: Schema.optional(Schema.String),
        timeoutMs: Schema.optional(Schema.Number),
      }),
      returns: () => desktopExecsTable.Doc,
      error: () => DesktopRefusalError,
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "pendingForHost",
      args: () => ({
        hostId: Schema.String,
        limit: Schema.optional(Schema.Number),
      }),
      returns: () => Schema.Array(desktopExecsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "claimExec",
      args: () => ({
        execId: Schema.String,
        claimedBy: Schema.optional(Schema.String),
      }),
      returns: () => desktopExecsTable.Doc,
      error: () => DesktopRefusalError,
    }),
  )
  .addFunction(
    FunctionSpec.publicMutation({
      name: "completeExec",
      args: () => ({
        execId: Schema.String,
        status: Schema.Literals(["completed", "failed", "refused", "timeout"]),
        exitCode: Schema.optional(Schema.NullOr(Schema.Number)),
        signal: Schema.optional(Schema.NullOr(Schema.String)),
        stdout: Schema.optional(Schema.String),
        stdoutStorageId: Schema.optional(Id("_storage")),
        stderr: Schema.optional(Schema.String),
        truncated: Schema.optional(Schema.Boolean),
        durationMs: Schema.optional(Schema.Number),
        refusalCode: Schema.optional(DesktopRefusalCodeSchema),
        error: Schema.optional(Schema.String),
      }),
      returns: () => desktopExecsTable.Doc,
      error: () => DesktopRefusalError,
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "watchExec",
      args: () => ({ execId: Schema.String }),
      returns: () => Schema.NullOr(desktopExecsTable.Doc),
    }),
  )
  .addFunction(
    FunctionSpec.publicQuery({
      name: "listAudit",
      args: () => ({ limit: Schema.optional(Schema.Number) }),
      returns: () => Schema.Array(desktopAuditTable.Doc),
    }),
  );
