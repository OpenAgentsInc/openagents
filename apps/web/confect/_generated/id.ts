import { GenericId } from "@confect/core";
import type { SystemTableNames } from "convex/server";

export type TableNames = "accountBalances" | "accounts" | "agentRuntimes" | "atifTraceUploadChunks" | "atifTraceUploads" | "atifTraces" | "authRateLimits" | "briefingItems" | "briefingSubscriptions" | "browserSessions" | "connectorMounts" | "connectorSyncedFiles" | "conversations" | "creditGrants" | "creditLedger" | "desktopAudit" | "desktopControlCommands" | "desktopExecOps" | "desktopExecs" | "desktopGrants" | "desktopHosts" | "devices" | "environments" | "githubStatus" | "githubTokens" | "mcpCredentials" | "memoryEvents" | "memoryFacts" | "mobilePushDevices" | "mobileThreadActivities" | "notificationDispatches" | "oauthConnections" | "prFixIterations" | "projectActivity" | "projectConnectorOverrides" | "projectConnectors" | "projectLibraryItems" | "projectPullRequests" | "projectRoutines" | "projectWorkflows" | "projects" | "providerAccountSecrets" | "providerAccounts" | "referralStats" | "revokedSessions" | "routineRuns" | "streamDeltas" | "syncOperations" | "teamInvitations" | "teamMembers" | "teams" | "turnEvents" | "turns" | "webhookDeliveries" | "workflowKv" | "workflowRuns" | "workflowSignals";

export type Id<TableName extends TableNames | SystemTableNames> = GenericId.GenericId<TableName>;

export const Id = <const TableName extends TableNames | SystemTableNames>(
  tableName: TableName,
) => GenericId.GenericId(tableName);
