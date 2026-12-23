import { DatabaseSchema as $DatabaseSchema } from "@confect/server";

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

const databaseSchema: $DatabaseSchema.DatabaseSchema<{
  readonly accountBalances: typeof accountBalances;
  readonly accountKeyEpochs: typeof accountKeyEpochs;
  readonly accounts: typeof accounts;
  readonly agentDeviceCodes: typeof agentDeviceCodes;
  readonly agentRegistrations: typeof agentRegistrations;
  readonly agentRuntimes: typeof agentRuntimes;
  readonly atifTraceUploadChunks: typeof atifTraceUploadChunks;
  readonly atifTraceUploads: typeof atifTraceUploads;
  readonly atifTraces: typeof atifTraces;
  readonly authRateLimits: typeof authRateLimits;
  readonly browserSessions: typeof browserSessions;
  readonly cloudMirrorKeyRings: typeof cloudMirrorKeyRings;
  readonly cloudMirroredSessions: typeof cloudMirroredSessions;
  readonly cmkConfigurations: typeof cmkConfigurations;
  readonly conversations: typeof conversations;
  readonly creditGrants: typeof creditGrants;
  readonly creditLedger: typeof creditLedger;
  readonly desktopAudit: typeof desktopAudit;
  readonly desktopControlCommands: typeof desktopControlCommands;
  readonly desktopExecOps: typeof desktopExecOps;
  readonly desktopExecs: typeof desktopExecs;
  readonly desktopGrants: typeof desktopGrants;
  readonly desktopHosts: typeof desktopHosts;
  readonly deviceKeyBundles: typeof deviceKeyBundles;
  readonly devices: typeof devices;
  readonly environments: typeof environments;
  readonly explorerActors: typeof explorerActors;
  readonly explorerAggregateRollups: typeof explorerAggregateRollups;
  readonly explorerIngestionCursors: typeof explorerIngestionCursors;
  readonly explorerRoyaltyLedger: typeof explorerRoyaltyLedger;
  readonly explorerTransactionLegs: typeof explorerTransactionLegs;
  readonly explorerTransactionSealedMeta: typeof explorerTransactionSealedMeta;
  readonly explorerTransactions: typeof explorerTransactions;
  readonly fleetBackendHealth: typeof fleetBackendHealth;
  readonly fleetTcoWakeupState: typeof fleetTcoWakeupState;
  readonly gatewayAutoRecharge: typeof gatewayAutoRecharge;
  readonly gatewayTaskBudgets: typeof gatewayTaskBudgets;
  readonly gatewayUsageReceipts: typeof gatewayUsageReceipts;
  readonly githubStatus: typeof githubStatus;
  readonly githubTokens: typeof githubTokens;
  readonly mcpCredentials: typeof mcpCredentials;
  readonly memoryEvents: typeof memoryEvents;
  readonly memoryFacts: typeof memoryFacts;
  readonly meshApiKeys: typeof meshApiKeys;
  readonly meshCacheAffinities: typeof meshCacheAffinities;
  readonly meshSwarmPylons: typeof meshSwarmPylons;
  readonly playgroundCheckpoints: typeof playgroundCheckpoints;
  readonly prFixIterations: typeof prFixIterations;
  readonly providerAccountSecrets: typeof providerAccountSecrets;
  readonly providerAccounts: typeof providerAccounts;
  readonly publicProjects: typeof publicProjects;
  readonly referralStats: typeof referralStats;
  readonly revokedSessions: typeof revokedSessions;
  readonly sharedSessionSnapshots: typeof sharedSessionSnapshots;
  readonly streamDeltas: typeof streamDeltas;
  readonly syncOperations: typeof syncOperations;
  readonly teamInvitations: typeof teamInvitations;
  readonly teamMembers: typeof teamMembers;
  readonly teams: typeof teams;
  readonly tenantEncryptionKeys: typeof tenantEncryptionKeys;
  readonly turnEvents: typeof turnEvents;
  readonly turns: typeof turns;
  readonly webhookDeliveries: typeof webhookDeliveries;
}> = $DatabaseSchema.make({
  accountBalances,
  accountKeyEpochs,
  accounts,
  agentDeviceCodes,
  agentRegistrations,
  agentRuntimes,
  atifTraceUploadChunks,
  atifTraceUploads,
  atifTraces,
  authRateLimits,
  browserSessions,
  cloudMirrorKeyRings,
  cloudMirroredSessions,
  cmkConfigurations,
  conversations,
  creditGrants,
  creditLedger,
  desktopAudit,
  desktopControlCommands,
  desktopExecOps,
  desktopExecs,
  desktopGrants,
  desktopHosts,
  deviceKeyBundles,
  devices,
  environments,
  explorerActors,
  explorerAggregateRollups,
  explorerIngestionCursors,
  explorerRoyaltyLedger,
  explorerTransactionLegs,
  explorerTransactionSealedMeta,
  explorerTransactions,
  fleetBackendHealth,
  fleetTcoWakeupState,
  gatewayAutoRecharge,
  gatewayTaskBudgets,
  gatewayUsageReceipts,
  githubStatus,
  githubTokens,
  mcpCredentials,
  memoryEvents,
  memoryFacts,
  meshApiKeys,
  meshCacheAffinities,
  meshSwarmPylons,
  playgroundCheckpoints,
  prFixIterations,
  providerAccountSecrets,
  providerAccounts,
  publicProjects,
  referralStats,
  revokedSessions,
  sharedSessionSnapshots,
  streamDeltas,
  syncOperations,
  teamInvitations,
  teamMembers,
  teams,
  tenantEncryptionKeys,
  turnEvents,
  turns,
  webhookDeliveries,
});

export default databaseSchema;
