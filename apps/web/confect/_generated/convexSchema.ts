import { defineSchema as $defineSchema } from "convex/server";
import { Table as $Table } from "@confect/server";

import accountBalances from "./tables/accountBalances";
import accountKeyEpochs from "./tables/accountKeyEpochs";
import accounts from "./tables/accounts";
import agentDeviceCodes from "./tables/agentDeviceCodes";
import agentRuntimes from "./tables/agentRuntimes";
import agentVersions from "./tables/agentVersions";
import agents from "./tables/agents";
import atifTraceUploadChunks from "./tables/atifTraceUploadChunks";
import atifTraceUploads from "./tables/atifTraceUploads";
import atifTraces from "./tables/atifTraces";
import attentionRoutingRules from "./tables/attentionRoutingRules";
import audioTranscripts from "./tables/audioTranscripts";
import authRateLimits from "./tables/authRateLimits";
import briefingItems from "./tables/briefingItems";
import briefingSubscriptions from "./tables/briefingSubscriptions";
import browserSessions from "./tables/browserSessions";
import capabilities from "./tables/capabilities";
import capabilityGrants from "./tables/capabilityGrants";
import cmkConfigurations from "./tables/cmkConfigurations";
import connectorMounts from "./tables/connectorMounts";
import connectorSyncedFiles from "./tables/connectorSyncedFiles";
import contextChunks from "./tables/contextChunks";
import conversations from "./tables/conversations";
import creditGrants from "./tables/creditGrants";
import creditLedger from "./tables/creditLedger";
import deploymentRuns from "./tables/deploymentRuns";
import deployments from "./tables/deployments";
import desktopAudit from "./tables/desktopAudit";
import desktopControlCommands from "./tables/desktopControlCommands";
import desktopExecOps from "./tables/desktopExecOps";
import desktopExecs from "./tables/desktopExecs";
import desktopGrants from "./tables/desktopGrants";
import desktopHosts from "./tables/desktopHosts";
import deviceKeyBundles from "./tables/deviceKeyBundles";
import devices from "./tables/devices";
import disclosurePolicies from "./tables/disclosurePolicies";
import environments from "./tables/environments";
import githubStatus from "./tables/githubStatus";
import githubTokens from "./tables/githubTokens";
import inferenceBatchItems from "./tables/inferenceBatchItems";
import inferenceBatches from "./tables/inferenceBatches";
import interactions from "./tables/interactions";
import managedSessionEvents from "./tables/managedSessionEvents";
import managedSessionResources from "./tables/managedSessionResources";
import managedSessionThreads from "./tables/managedSessionThreads";
import managedSessions from "./tables/managedSessions";
import mcpCredentials from "./tables/mcpCredentials";
import memoryEvents from "./tables/memoryEvents";
import memoryFacts from "./tables/memoryFacts";
import memoryStoreEntries from "./tables/memoryStoreEntries";
import memoryStoreVersions from "./tables/memoryStoreVersions";
import memoryStores from "./tables/memoryStores";
import meshApiKeys from "./tables/meshApiKeys";
import meshEarnPreferences from "./tables/meshEarnPreferences";
import meshForgeJobs from "./tables/meshForgeJobs";
import mobilePushDevices from "./tables/mobilePushDevices";
import mobileThreadActivities from "./tables/mobileThreadActivities";
import notificationDispatches from "./tables/notificationDispatches";
import oauthConnections from "./tables/oauthConnections";
import prFixIterations from "./tables/prFixIterations";
import projectActivity from "./tables/projectActivity";
import projectConnectorOverrides from "./tables/projectConnectorOverrides";
import projectConnectors from "./tables/projectConnectors";
import projectLibraryItems from "./tables/projectLibraryItems";
import projectLibraryRevisions from "./tables/projectLibraryRevisions";
import projectPullRequests from "./tables/projectPullRequests";
import projectRoutines from "./tables/projectRoutines";
import projectWorkflows from "./tables/projectWorkflows";
import projects from "./tables/projects";
import providerAccountSecrets from "./tables/providerAccountSecrets";
import providerAccounts from "./tables/providerAccounts";
import referralStats from "./tables/referralStats";
import revokedSessions from "./tables/revokedSessions";
import routineRuns from "./tables/routineRuns";
import rsiLoops from "./tables/rsiLoops";
import rsiPromotions from "./tables/rsiPromotions";
import skillVersions from "./tables/skillVersions";
import skills from "./tables/skills";
import slackActivityLogs from "./tables/slackActivityLogs";
import slackChannelBindings from "./tables/slackChannelBindings";
import slackThreadSessions from "./tables/slackThreadSessions";
import slackWorkspaces from "./tables/slackWorkspaces";
import streamDeltas from "./tables/streamDeltas";
import swarmRewardEpochs from "./tables/swarmRewardEpochs";
import syncOperations from "./tables/syncOperations";
import teamDocImages from "./tables/teamDocImages";
import teamDocSteps from "./tables/teamDocSteps";
import teamDocs from "./tables/teamDocs";
import teamInvitations from "./tables/teamInvitations";
import teamMembers from "./tables/teamMembers";
import teams from "./tables/teams";
import tenantEncryptionKeys from "./tables/tenantEncryptionKeys";
import turnEvents from "./tables/turnEvents";
import turns from "./tables/turns";
import userProfiles from "./tables/userProfiles";
import vaultCredentials from "./tables/vaultCredentials";
import vaults from "./tables/vaults";
import webhookDeliveries from "./tables/webhookDeliveries";
import webhookEndpoints from "./tables/webhookEndpoints";
import workItems from "./tables/workItems";
import workflowKv from "./tables/workflowKv";
import workflowRuns from "./tables/workflowRuns";
import workflowSignals from "./tables/workflowSignals";
import workspaceFiles from "./tables/workspaceFiles";
import xpIdentityLinks from "./tables/xpIdentityLinks";
import xpVerifiedAwards from "./tables/xpVerifiedAwards";

export default $defineSchema({
  accountBalances: $Table.tableDefinition(accountBalances),
  accountKeyEpochs: $Table.tableDefinition(accountKeyEpochs),
  accounts: $Table.tableDefinition(accounts),
  agentDeviceCodes: $Table.tableDefinition(agentDeviceCodes),
  agentRuntimes: $Table.tableDefinition(agentRuntimes),
  agentVersions: $Table.tableDefinition(agentVersions),
  agents: $Table.tableDefinition(agents),
  atifTraceUploadChunks: $Table.tableDefinition(atifTraceUploadChunks),
  atifTraceUploads: $Table.tableDefinition(atifTraceUploads),
  atifTraces: $Table.tableDefinition(atifTraces),
  attentionRoutingRules: $Table.tableDefinition(attentionRoutingRules),
  audioTranscripts: $Table.tableDefinition(audioTranscripts),
  authRateLimits: $Table.tableDefinition(authRateLimits),
  briefingItems: $Table.tableDefinition(briefingItems),
  briefingSubscriptions: $Table.tableDefinition(briefingSubscriptions),
  browserSessions: $Table.tableDefinition(browserSessions),
  capabilities: $Table.tableDefinition(capabilities),
  capabilityGrants: $Table.tableDefinition(capabilityGrants),
  cmkConfigurations: $Table.tableDefinition(cmkConfigurations),
  connectorMounts: $Table.tableDefinition(connectorMounts),
  connectorSyncedFiles: $Table.tableDefinition(connectorSyncedFiles),
  contextChunks: $Table.tableDefinition(contextChunks),
  conversations: $Table.tableDefinition(conversations),
  creditGrants: $Table.tableDefinition(creditGrants),
  creditLedger: $Table.tableDefinition(creditLedger),
  deploymentRuns: $Table.tableDefinition(deploymentRuns),
  deployments: $Table.tableDefinition(deployments),
  desktopAudit: $Table.tableDefinition(desktopAudit),
  desktopControlCommands: $Table.tableDefinition(desktopControlCommands),
  desktopExecOps: $Table.tableDefinition(desktopExecOps),
  desktopExecs: $Table.tableDefinition(desktopExecs),
  desktopGrants: $Table.tableDefinition(desktopGrants),
  desktopHosts: $Table.tableDefinition(desktopHosts),
  deviceKeyBundles: $Table.tableDefinition(deviceKeyBundles),
  devices: $Table.tableDefinition(devices),
  disclosurePolicies: $Table.tableDefinition(disclosurePolicies),
  environments: $Table.tableDefinition(environments),
  githubStatus: $Table.tableDefinition(githubStatus),
  githubTokens: $Table.tableDefinition(githubTokens),
  inferenceBatchItems: $Table.tableDefinition(inferenceBatchItems),
  inferenceBatches: $Table.tableDefinition(inferenceBatches),
  interactions: $Table.tableDefinition(interactions),
  managedSessionEvents: $Table.tableDefinition(managedSessionEvents),
  managedSessionResources: $Table.tableDefinition(managedSessionResources),
  managedSessionThreads: $Table.tableDefinition(managedSessionThreads),
  managedSessions: $Table.tableDefinition(managedSessions),
  mcpCredentials: $Table.tableDefinition(mcpCredentials),
  memoryEvents: $Table.tableDefinition(memoryEvents),
  memoryFacts: $Table.tableDefinition(memoryFacts),
  memoryStoreEntries: $Table.tableDefinition(memoryStoreEntries),
  memoryStoreVersions: $Table.tableDefinition(memoryStoreVersions),
  memoryStores: $Table.tableDefinition(memoryStores),
  meshApiKeys: $Table.tableDefinition(meshApiKeys),
  meshEarnPreferences: $Table.tableDefinition(meshEarnPreferences),
  meshForgeJobs: $Table.tableDefinition(meshForgeJobs),
  mobilePushDevices: $Table.tableDefinition(mobilePushDevices),
  mobileThreadActivities: $Table.tableDefinition(mobileThreadActivities),
  notificationDispatches: $Table.tableDefinition(notificationDispatches),
  oauthConnections: $Table.tableDefinition(oauthConnections),
  prFixIterations: $Table.tableDefinition(prFixIterations),
  projectActivity: $Table.tableDefinition(projectActivity),
  projectConnectorOverrides: $Table.tableDefinition(projectConnectorOverrides),
  projectConnectors: $Table.tableDefinition(projectConnectors),
  projectLibraryItems: $Table.tableDefinition(projectLibraryItems),
  projectLibraryRevisions: $Table.tableDefinition(projectLibraryRevisions),
  projectPullRequests: $Table.tableDefinition(projectPullRequests),
  projectRoutines: $Table.tableDefinition(projectRoutines),
  projectWorkflows: $Table.tableDefinition(projectWorkflows),
  projects: $Table.tableDefinition(projects),
  providerAccountSecrets: $Table.tableDefinition(providerAccountSecrets),
  providerAccounts: $Table.tableDefinition(providerAccounts),
  referralStats: $Table.tableDefinition(referralStats),
  revokedSessions: $Table.tableDefinition(revokedSessions),
  routineRuns: $Table.tableDefinition(routineRuns),
  rsiLoops: $Table.tableDefinition(rsiLoops),
  rsiPromotions: $Table.tableDefinition(rsiPromotions),
  skillVersions: $Table.tableDefinition(skillVersions),
  skills: $Table.tableDefinition(skills),
  slackActivityLogs: $Table.tableDefinition(slackActivityLogs),
  slackChannelBindings: $Table.tableDefinition(slackChannelBindings),
  slackThreadSessions: $Table.tableDefinition(slackThreadSessions),
  slackWorkspaces: $Table.tableDefinition(slackWorkspaces),
  streamDeltas: $Table.tableDefinition(streamDeltas),
  swarmRewardEpochs: $Table.tableDefinition(swarmRewardEpochs),
  syncOperations: $Table.tableDefinition(syncOperations),
  teamDocImages: $Table.tableDefinition(teamDocImages),
  teamDocSteps: $Table.tableDefinition(teamDocSteps),
  teamDocs: $Table.tableDefinition(teamDocs),
  teamInvitations: $Table.tableDefinition(teamInvitations),
  teamMembers: $Table.tableDefinition(teamMembers),
  teams: $Table.tableDefinition(teams),
  tenantEncryptionKeys: $Table.tableDefinition(tenantEncryptionKeys),
  turnEvents: $Table.tableDefinition(turnEvents),
  turns: $Table.tableDefinition(turns),
  userProfiles: $Table.tableDefinition(userProfiles),
  vaultCredentials: $Table.tableDefinition(vaultCredentials),
  vaults: $Table.tableDefinition(vaults),
  webhookDeliveries: $Table.tableDefinition(webhookDeliveries),
  webhookEndpoints: $Table.tableDefinition(webhookEndpoints),
  workItems: $Table.tableDefinition(workItems),
  workflowKv: $Table.tableDefinition(workflowKv),
  workflowRuns: $Table.tableDefinition(workflowRuns),
  workflowSignals: $Table.tableDefinition(workflowSignals),
  workspaceFiles: $Table.tableDefinition(workspaceFiles),
  xpIdentityLinks: $Table.tableDefinition(xpIdentityLinks),
  xpVerifiedAwards: $Table.tableDefinition(xpVerifiedAwards),
});
