import { GenericId } from "@confect/core";
import type { SystemTableNames } from "convex/server";

export type TableNames = "accountBalances" | "accountKeyEpochs" | "accounts" | "agentDeviceCodes" | "agentRegistrations" | "agentRuntimes" | "atifTraceUploadChunks" | "atifTraceUploads" | "atifTraces" | "authRateLimits" | "browserSessions" | "cloudMirrorKeyRings" | "cloudMirroredSessions" | "cmkConfigurations" | "conversations" | "creditGrants" | "creditLedger" | "desktopAudit" | "desktopControlCommands" | "desktopExecOps" | "desktopExecs" | "desktopGrants" | "desktopHosts" | "deviceKeyBundles" | "devices" | "environments" | "explorerActors" | "explorerAggregateRollups" | "explorerIngestionCursors" | "explorerRoyaltyLedger" | "explorerTransactionLegs" | "explorerTransactionSealedMeta" | "explorerTransactions" | "fleetBackendHealth" | "fleetTcoWakeupState" | "gatewayAutoRecharge" | "gatewayTaskBudgets" | "gatewayUsageReceipts" | "githubStatus" | "githubTokens" | "mcpCredentials" | "memoryEvents" | "memoryFacts" | "meshApiKeys" | "meshCacheAffinities" | "meshSwarmPylons" | "playgroundCheckpoints" | "prFixIterations" | "providerAccountSecrets" | "providerAccounts" | "publicProjects" | "referralStats" | "revokedSessions" | "sharedSessionSnapshots" | "streamDeltas" | "syncOperations" | "teamInvitations" | "teamMembers" | "teams" | "tenantEncryptionKeys" | "turnEvents" | "turns" | "webhookDeliveries";

export type Id<TableName extends TableNames | SystemTableNames> = GenericId.GenericId<TableName>;

export const Id = <const TableName extends TableNames | SystemTableNames>(
  tableName: TableName,
) => GenericId.GenericId(tableName);
