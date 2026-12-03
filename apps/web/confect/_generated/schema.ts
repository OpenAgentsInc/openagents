import { DatabaseSchema as $DatabaseSchema } from "@confect/server";

import accountBalances from "./tables/accountBalances";
import accounts from "./tables/accounts";
import agentRuntimes from "./tables/agentRuntimes";
import atifTraceUploadChunks from "./tables/atifTraceUploadChunks";
import atifTraceUploads from "./tables/atifTraceUploads";
import atifTraces from "./tables/atifTraces";
import authRateLimits from "./tables/authRateLimits";
import briefingItems from "./tables/briefingItems";
import briefingSubscriptions from "./tables/briefingSubscriptions";
import browserSessions from "./tables/browserSessions";
import connectorMounts from "./tables/connectorMounts";
import connectorSyncedFiles from "./tables/connectorSyncedFiles";
import conversations from "./tables/conversations";
import creditGrants from "./tables/creditGrants";
import creditLedger from "./tables/creditLedger";
import desktopAudit from "./tables/desktopAudit";
import desktopControlCommands from "./tables/desktopControlCommands";
import desktopExecOps from "./tables/desktopExecOps";
import desktopExecs from "./tables/desktopExecs";
import desktopGrants from "./tables/desktopGrants";
import desktopHosts from "./tables/desktopHosts";
import devices from "./tables/devices";
import environments from "./tables/environments";
import githubStatus from "./tables/githubStatus";
import githubTokens from "./tables/githubTokens";
import mcpCredentials from "./tables/mcpCredentials";
import memoryEvents from "./tables/memoryEvents";
import memoryFacts from "./tables/memoryFacts";
import mobilePushDevices from "./tables/mobilePushDevices";
import mobileThreadActivities from "./tables/mobileThreadActivities";
import notificationDispatches from "./tables/notificationDispatches";
import oauthConnections from "./tables/oauthConnections";
import prFixIterations from "./tables/prFixIterations";
import projectActivity from "./tables/projectActivity";
import projectConnectorOverrides from "./tables/projectConnectorOverrides";
import projectConnectors from "./tables/projectConnectors";
import projectLibraryItems from "./tables/projectLibraryItems";
import projectPullRequests from "./tables/projectPullRequests";
import projectRoutines from "./tables/projectRoutines";
import projectWorkflows from "./tables/projectWorkflows";
import projects from "./tables/projects";
import providerAccountSecrets from "./tables/providerAccountSecrets";
import providerAccounts from "./tables/providerAccounts";
import referralStats from "./tables/referralStats";
import revokedSessions from "./tables/revokedSessions";
import routineRuns from "./tables/routineRuns";
import streamDeltas from "./tables/streamDeltas";
import syncOperations from "./tables/syncOperations";
import teamInvitations from "./tables/teamInvitations";
import teamMembers from "./tables/teamMembers";
import teams from "./tables/teams";
import turnEvents from "./tables/turnEvents";
import turns from "./tables/turns";
import webhookDeliveries from "./tables/webhookDeliveries";
import workflowKv from "./tables/workflowKv";
import workflowRuns from "./tables/workflowRuns";
import workflowSignals from "./tables/workflowSignals";

const databaseSchema: $DatabaseSchema.DatabaseSchema<{
  readonly accountBalances: typeof accountBalances;
  readonly accounts: typeof accounts;
  readonly agentRuntimes: typeof agentRuntimes;
  readonly atifTraceUploadChunks: typeof atifTraceUploadChunks;
  readonly atifTraceUploads: typeof atifTraceUploads;
  readonly atifTraces: typeof atifTraces;
  readonly authRateLimits: typeof authRateLimits;
  readonly briefingItems: typeof briefingItems;
  readonly briefingSubscriptions: typeof briefingSubscriptions;
  readonly browserSessions: typeof browserSessions;
  readonly connectorMounts: typeof connectorMounts;
  readonly connectorSyncedFiles: typeof connectorSyncedFiles;
  readonly conversations: typeof conversations;
  readonly creditGrants: typeof creditGrants;
  readonly creditLedger: typeof creditLedger;
  readonly desktopAudit: typeof desktopAudit;
  readonly desktopControlCommands: typeof desktopControlCommands;
  readonly desktopExecOps: typeof desktopExecOps;
  readonly desktopExecs: typeof desktopExecs;
  readonly desktopGrants: typeof desktopGrants;
  readonly desktopHosts: typeof desktopHosts;
  readonly devices: typeof devices;
  readonly environments: typeof environments;
  readonly githubStatus: typeof githubStatus;
  readonly githubTokens: typeof githubTokens;
  readonly mcpCredentials: typeof mcpCredentials;
  readonly memoryEvents: typeof memoryEvents;
  readonly memoryFacts: typeof memoryFacts;
  readonly mobilePushDevices: typeof mobilePushDevices;
  readonly mobileThreadActivities: typeof mobileThreadActivities;
  readonly notificationDispatches: typeof notificationDispatches;
  readonly oauthConnections: typeof oauthConnections;
  readonly prFixIterations: typeof prFixIterations;
  readonly projectActivity: typeof projectActivity;
  readonly projectConnectorOverrides: typeof projectConnectorOverrides;
  readonly projectConnectors: typeof projectConnectors;
  readonly projectLibraryItems: typeof projectLibraryItems;
  readonly projectPullRequests: typeof projectPullRequests;
  readonly projectRoutines: typeof projectRoutines;
  readonly projectWorkflows: typeof projectWorkflows;
  readonly projects: typeof projects;
  readonly providerAccountSecrets: typeof providerAccountSecrets;
  readonly providerAccounts: typeof providerAccounts;
  readonly referralStats: typeof referralStats;
  readonly revokedSessions: typeof revokedSessions;
  readonly routineRuns: typeof routineRuns;
  readonly streamDeltas: typeof streamDeltas;
  readonly syncOperations: typeof syncOperations;
  readonly teamInvitations: typeof teamInvitations;
  readonly teamMembers: typeof teamMembers;
  readonly teams: typeof teams;
  readonly turnEvents: typeof turnEvents;
  readonly turns: typeof turns;
  readonly webhookDeliveries: typeof webhookDeliveries;
  readonly workflowKv: typeof workflowKv;
  readonly workflowRuns: typeof workflowRuns;
  readonly workflowSignals: typeof workflowSignals;
}> = $DatabaseSchema.make({
  accountBalances,
  accounts,
  agentRuntimes,
  atifTraceUploadChunks,
  atifTraceUploads,
  atifTraces,
  authRateLimits,
  briefingItems,
  briefingSubscriptions,
  browserSessions,
  connectorMounts,
  connectorSyncedFiles,
  conversations,
  creditGrants,
  creditLedger,
  desktopAudit,
  desktopControlCommands,
  desktopExecOps,
  desktopExecs,
  desktopGrants,
  desktopHosts,
  devices,
  environments,
  githubStatus,
  githubTokens,
  mcpCredentials,
  memoryEvents,
  memoryFacts,
  mobilePushDevices,
  mobileThreadActivities,
  notificationDispatches,
  oauthConnections,
  prFixIterations,
  projectActivity,
  projectConnectorOverrides,
  projectConnectors,
  projectLibraryItems,
  projectPullRequests,
  projectRoutines,
  projectWorkflows,
  projects,
  providerAccountSecrets,
  providerAccounts,
  referralStats,
  revokedSessions,
  routineRuns,
  streamDeltas,
  syncOperations,
  teamInvitations,
  teamMembers,
  teams,
  turnEvents,
  turns,
  webhookDeliveries,
  workflowKv,
  workflowRuns,
  workflowSignals,
});

export default databaseSchema;
