import { GenericId } from "@confect/core";
import type { SystemTableNames } from "convex/server";

export type TableNames = "accountBalances" | "accounts" | "agentRuntimes" | "agentVersions" | "agents" | "atifTraceUploadChunks" | "atifTraceUploads" | "atifTraces" | "authRateLimits" | "briefingItems" | "briefingSubscriptions" | "browserSessions" | "capabilities" | "capabilityGrants" | "connectorMounts" | "connectorSyncedFiles" | "contextChunks" | "conversations" | "creditGrants" | "creditLedger" | "deploymentRuns" | "deployments" | "desktopAudit" | "desktopControlCommands" | "desktopExecOps" | "desktopExecs" | "desktopGrants" | "desktopHosts" | "devices" | "disclosurePolicies" | "environments" | "githubStatus" | "githubTokens" | "inferenceBatchItems" | "inferenceBatches" | "interactions" | "managedSessionEvents" | "managedSessionResources" | "managedSessionThreads" | "managedSessions" | "mcpCredentials" | "memoryEvents" | "memoryFacts" | "memoryStoreEntries" | "memoryStoreVersions" | "memoryStores" | "mobilePushDevices" | "mobileThreadActivities" | "notificationDispatches" | "oauthConnections" | "prFixIterations" | "projectActivity" | "projectConnectorOverrides" | "projectConnectors" | "projectLibraryItems" | "projectLibraryRevisions" | "projectPullRequests" | "projectRoutines" | "projectWorkflows" | "projects" | "providerAccountSecrets" | "providerAccounts" | "referralStats" | "revokedSessions" | "routineRuns" | "skillVersions" | "skills" | "streamDeltas" | "syncOperations" | "teamInvitations" | "teamMembers" | "teams" | "turnEvents" | "turns" | "userProfiles" | "vaultCredentials" | "vaults" | "webhookDeliveries" | "webhookEndpoints" | "workItems" | "workflowKv" | "workflowRuns" | "workflowSignals" | "workspaceFiles";

export type Id<TableName extends TableNames | SystemTableNames> = GenericId.GenericId<TableName>;

export const Id = <const TableName extends TableNames | SystemTableNames>(
  tableName: TableName,
) => GenericId.GenericId(tableName);
