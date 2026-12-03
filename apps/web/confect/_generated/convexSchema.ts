import { defineSchema as $defineSchema } from "convex/server";
import { Table as $Table } from "@confect/server";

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

export default $defineSchema({
  accountBalances: $Table.tableDefinition(accountBalances),
  accounts: $Table.tableDefinition(accounts),
  agentRuntimes: $Table.tableDefinition(agentRuntimes),
  atifTraceUploadChunks: $Table.tableDefinition(atifTraceUploadChunks),
  atifTraceUploads: $Table.tableDefinition(atifTraceUploads),
  atifTraces: $Table.tableDefinition(atifTraces),
  authRateLimits: $Table.tableDefinition(authRateLimits),
  briefingItems: $Table.tableDefinition(briefingItems),
  briefingSubscriptions: $Table.tableDefinition(briefingSubscriptions),
  browserSessions: $Table.tableDefinition(browserSessions),
  connectorMounts: $Table.tableDefinition(connectorMounts),
  connectorSyncedFiles: $Table.tableDefinition(connectorSyncedFiles),
  conversations: $Table.tableDefinition(conversations),
  creditGrants: $Table.tableDefinition(creditGrants),
  creditLedger: $Table.tableDefinition(creditLedger),
  desktopAudit: $Table.tableDefinition(desktopAudit),
  desktopControlCommands: $Table.tableDefinition(desktopControlCommands),
  desktopExecOps: $Table.tableDefinition(desktopExecOps),
  desktopExecs: $Table.tableDefinition(desktopExecs),
  desktopGrants: $Table.tableDefinition(desktopGrants),
  desktopHosts: $Table.tableDefinition(desktopHosts),
  devices: $Table.tableDefinition(devices),
  environments: $Table.tableDefinition(environments),
  githubStatus: $Table.tableDefinition(githubStatus),
  githubTokens: $Table.tableDefinition(githubTokens),
  mcpCredentials: $Table.tableDefinition(mcpCredentials),
  memoryEvents: $Table.tableDefinition(memoryEvents),
  memoryFacts: $Table.tableDefinition(memoryFacts),
  mobilePushDevices: $Table.tableDefinition(mobilePushDevices),
  mobileThreadActivities: $Table.tableDefinition(mobileThreadActivities),
  notificationDispatches: $Table.tableDefinition(notificationDispatches),
  oauthConnections: $Table.tableDefinition(oauthConnections),
  prFixIterations: $Table.tableDefinition(prFixIterations),
  projectActivity: $Table.tableDefinition(projectActivity),
  projectConnectorOverrides: $Table.tableDefinition(projectConnectorOverrides),
  projectConnectors: $Table.tableDefinition(projectConnectors),
  projectLibraryItems: $Table.tableDefinition(projectLibraryItems),
  projectPullRequests: $Table.tableDefinition(projectPullRequests),
  projectRoutines: $Table.tableDefinition(projectRoutines),
  projectWorkflows: $Table.tableDefinition(projectWorkflows),
  projects: $Table.tableDefinition(projects),
  providerAccountSecrets: $Table.tableDefinition(providerAccountSecrets),
  providerAccounts: $Table.tableDefinition(providerAccounts),
  referralStats: $Table.tableDefinition(referralStats),
  revokedSessions: $Table.tableDefinition(revokedSessions),
  routineRuns: $Table.tableDefinition(routineRuns),
  streamDeltas: $Table.tableDefinition(streamDeltas),
  syncOperations: $Table.tableDefinition(syncOperations),
  teamInvitations: $Table.tableDefinition(teamInvitations),
  teamMembers: $Table.tableDefinition(teamMembers),
  teams: $Table.tableDefinition(teams),
  turnEvents: $Table.tableDefinition(turnEvents),
  turns: $Table.tableDefinition(turns),
  webhookDeliveries: $Table.tableDefinition(webhookDeliveries),
  workflowKv: $Table.tableDefinition(workflowKv),
  workflowRuns: $Table.tableDefinition(workflowRuns),
  workflowSignals: $Table.tableDefinition(workflowSignals),
});
