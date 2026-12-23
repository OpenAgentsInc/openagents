import { defineSchema as $defineSchema } from "convex/server";
import { Table as $Table } from "@confect/server";

import accountBalances from "./tables/accountBalances";
import accountKeyEpochs from "./tables/accountKeyEpochs";
import accounts from "./tables/accounts";
import agentDeviceCodes from "./tables/agentDeviceCodes";
import agentRegistrations from "./tables/agentRegistrations";
import agentRuntimes from "./tables/agentRuntimes";
import atifTraceUploadChunks from "./tables/atifTraceUploadChunks";
import atifTraceUploads from "./tables/atifTraceUploads";
import atifTraces from "./tables/atifTraces";
import authRateLimits from "./tables/authRateLimits";
import browserSessions from "./tables/browserSessions";
import cloudMirrorKeyRings from "./tables/cloudMirrorKeyRings";
import cloudMirroredSessions from "./tables/cloudMirroredSessions";
import cmkConfigurations from "./tables/cmkConfigurations";
import conversations from "./tables/conversations";
import creditGrants from "./tables/creditGrants";
import creditLedger from "./tables/creditLedger";
import desktopAudit from "./tables/desktopAudit";
import desktopControlCommands from "./tables/desktopControlCommands";
import desktopExecOps from "./tables/desktopExecOps";
import desktopExecs from "./tables/desktopExecs";
import desktopGrants from "./tables/desktopGrants";
import desktopHosts from "./tables/desktopHosts";
import deviceKeyBundles from "./tables/deviceKeyBundles";
import devices from "./tables/devices";
import environments from "./tables/environments";
import explorerActors from "./tables/explorerActors";
import explorerAggregateRollups from "./tables/explorerAggregateRollups";
import explorerIngestionCursors from "./tables/explorerIngestionCursors";
import explorerRoyaltyLedger from "./tables/explorerRoyaltyLedger";
import explorerTransactionLegs from "./tables/explorerTransactionLegs";
import explorerTransactionSealedMeta from "./tables/explorerTransactionSealedMeta";
import explorerTransactions from "./tables/explorerTransactions";
import fleetBackendHealth from "./tables/fleetBackendHealth";
import fleetTcoWakeupState from "./tables/fleetTcoWakeupState";
import gatewayAutoRecharge from "./tables/gatewayAutoRecharge";
import gatewayTaskBudgets from "./tables/gatewayTaskBudgets";
import gatewayUsageReceipts from "./tables/gatewayUsageReceipts";
import githubStatus from "./tables/githubStatus";
import githubTokens from "./tables/githubTokens";
import mcpCredentials from "./tables/mcpCredentials";
import memoryEvents from "./tables/memoryEvents";
import memoryFacts from "./tables/memoryFacts";
import meshApiKeys from "./tables/meshApiKeys";
import meshCacheAffinities from "./tables/meshCacheAffinities";
import meshSwarmPylons from "./tables/meshSwarmPylons";
import playgroundCheckpoints from "./tables/playgroundCheckpoints";
import prFixIterations from "./tables/prFixIterations";
import providerAccountSecrets from "./tables/providerAccountSecrets";
import providerAccounts from "./tables/providerAccounts";
import publicProjects from "./tables/publicProjects";
import referralStats from "./tables/referralStats";
import revokedSessions from "./tables/revokedSessions";
import sharedSessionSnapshots from "./tables/sharedSessionSnapshots";
import streamDeltas from "./tables/streamDeltas";
import syncOperations from "./tables/syncOperations";
import teamInvitations from "./tables/teamInvitations";
import teamMembers from "./tables/teamMembers";
import teams from "./tables/teams";
import tenantEncryptionKeys from "./tables/tenantEncryptionKeys";
import turnEvents from "./tables/turnEvents";
import turns from "./tables/turns";
import webhookDeliveries from "./tables/webhookDeliveries";

export default $defineSchema({
  accountBalances: $Table.tableDefinition(accountBalances),
  accountKeyEpochs: $Table.tableDefinition(accountKeyEpochs),
  accounts: $Table.tableDefinition(accounts),
  agentDeviceCodes: $Table.tableDefinition(agentDeviceCodes),
  agentRegistrations: $Table.tableDefinition(agentRegistrations),
  agentRuntimes: $Table.tableDefinition(agentRuntimes),
  atifTraceUploadChunks: $Table.tableDefinition(atifTraceUploadChunks),
  atifTraceUploads: $Table.tableDefinition(atifTraceUploads),
  atifTraces: $Table.tableDefinition(atifTraces),
  authRateLimits: $Table.tableDefinition(authRateLimits),
  browserSessions: $Table.tableDefinition(browserSessions),
  cloudMirrorKeyRings: $Table.tableDefinition(cloudMirrorKeyRings),
  cloudMirroredSessions: $Table.tableDefinition(cloudMirroredSessions),
  cmkConfigurations: $Table.tableDefinition(cmkConfigurations),
  conversations: $Table.tableDefinition(conversations),
  creditGrants: $Table.tableDefinition(creditGrants),
  creditLedger: $Table.tableDefinition(creditLedger),
  desktopAudit: $Table.tableDefinition(desktopAudit),
  desktopControlCommands: $Table.tableDefinition(desktopControlCommands),
  desktopExecOps: $Table.tableDefinition(desktopExecOps),
  desktopExecs: $Table.tableDefinition(desktopExecs),
  desktopGrants: $Table.tableDefinition(desktopGrants),
  desktopHosts: $Table.tableDefinition(desktopHosts),
  deviceKeyBundles: $Table.tableDefinition(deviceKeyBundles),
  devices: $Table.tableDefinition(devices),
  environments: $Table.tableDefinition(environments),
  explorerActors: $Table.tableDefinition(explorerActors),
  explorerAggregateRollups: $Table.tableDefinition(explorerAggregateRollups),
  explorerIngestionCursors: $Table.tableDefinition(explorerIngestionCursors),
  explorerRoyaltyLedger: $Table.tableDefinition(explorerRoyaltyLedger),
  explorerTransactionLegs: $Table.tableDefinition(explorerTransactionLegs),
  explorerTransactionSealedMeta: $Table.tableDefinition(explorerTransactionSealedMeta),
  explorerTransactions: $Table.tableDefinition(explorerTransactions),
  fleetBackendHealth: $Table.tableDefinition(fleetBackendHealth),
  fleetTcoWakeupState: $Table.tableDefinition(fleetTcoWakeupState),
  gatewayAutoRecharge: $Table.tableDefinition(gatewayAutoRecharge),
  gatewayTaskBudgets: $Table.tableDefinition(gatewayTaskBudgets),
  gatewayUsageReceipts: $Table.tableDefinition(gatewayUsageReceipts),
  githubStatus: $Table.tableDefinition(githubStatus),
  githubTokens: $Table.tableDefinition(githubTokens),
  mcpCredentials: $Table.tableDefinition(mcpCredentials),
  memoryEvents: $Table.tableDefinition(memoryEvents),
  memoryFacts: $Table.tableDefinition(memoryFacts),
  meshApiKeys: $Table.tableDefinition(meshApiKeys),
  meshCacheAffinities: $Table.tableDefinition(meshCacheAffinities),
  meshSwarmPylons: $Table.tableDefinition(meshSwarmPylons),
  playgroundCheckpoints: $Table.tableDefinition(playgroundCheckpoints),
  prFixIterations: $Table.tableDefinition(prFixIterations),
  providerAccountSecrets: $Table.tableDefinition(providerAccountSecrets),
  providerAccounts: $Table.tableDefinition(providerAccounts),
  publicProjects: $Table.tableDefinition(publicProjects),
  referralStats: $Table.tableDefinition(referralStats),
  revokedSessions: $Table.tableDefinition(revokedSessions),
  sharedSessionSnapshots: $Table.tableDefinition(sharedSessionSnapshots),
  streamDeltas: $Table.tableDefinition(streamDeltas),
  syncOperations: $Table.tableDefinition(syncOperations),
  teamInvitations: $Table.tableDefinition(teamInvitations),
  teamMembers: $Table.tableDefinition(teamMembers),
  teams: $Table.tableDefinition(teams),
  tenantEncryptionKeys: $Table.tableDefinition(tenantEncryptionKeys),
  turnEvents: $Table.tableDefinition(turnEvents),
  turns: $Table.tableDefinition(turns),
  webhookDeliveries: $Table.tableDefinition(webhookDeliveries),
});
