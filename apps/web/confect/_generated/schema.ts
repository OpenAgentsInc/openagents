import { DatabaseSchema as $DatabaseSchema } from "@confect/server";

import accountBalances from "./tables/accountBalances";
import accountKeyEpochs from "./tables/accountKeyEpochs";
import accounts from "./tables/accounts";
import agentDeviceCodes from "./tables/agentDeviceCodes";
import agentRegistrations from "./tables/agentRegistrations";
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
import fleetBackendHealth from "./tables/fleetBackendHealth";
import fleetTcoWakeupState from "./tables/fleetTcoWakeupState";
import gatewayAutoRecharge from "./tables/gatewayAutoRecharge";
import gatewayExperiments from "./tables/gatewayExperiments";
import gatewayFeedback from "./tables/gatewayFeedback";
import gatewayTaskBudgets from "./tables/gatewayTaskBudgets";
import gatewayUsageReceipts from "./tables/gatewayUsageReceipts";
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
import meshCacheAffinities from "./tables/meshCacheAffinities";
import meshEarnPreferences from "./tables/meshEarnPreferences";
import meshForgeJobs from "./tables/meshForgeJobs";
import meshSwarmPylons from "./tables/meshSwarmPylons";
import mobilePushDevices from "./tables/mobilePushDevices";
import mobileThreadActivities from "./tables/mobileThreadActivities";
import notificationDispatches from "./tables/notificationDispatches";
import oauthConnections from "./tables/oauthConnections";
import playgroundCheckpoints from "./tables/playgroundCheckpoints";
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
import pylonSellerEarnings from "./tables/pylonSellerEarnings";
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
import swarmStrikeWithheldCounts from "./tables/swarmStrikeWithheldCounts";
import swarmTurnSettlements from "./tables/swarmTurnSettlements";
import syncOperations from "./tables/syncOperations";
import tassadarRolloutGrants from "./tables/tassadarRolloutGrants";
import tassadarRolloutLeases from "./tables/tassadarRolloutLeases";
import tassadarShardManifests from "./tables/tassadarShardManifests";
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
import xpBlindCanaryEpochs from "./tables/xpBlindCanaryEpochs";
import xpIdentityLinks from "./tables/xpIdentityLinks";
import xpPeerStrikeCooldowns from "./tables/xpPeerStrikeCooldowns";
import xpPendingChallenges from "./tables/xpPendingChallenges";
import xpVerifiedAwards from "./tables/xpVerifiedAwards";

const databaseSchema: $DatabaseSchema.DatabaseSchema<{
  readonly accountBalances: typeof accountBalances;
  readonly accountKeyEpochs: typeof accountKeyEpochs;
  readonly accounts: typeof accounts;
  readonly agentDeviceCodes: typeof agentDeviceCodes;
  readonly agentRegistrations: typeof agentRegistrations;
  readonly agentRuntimes: typeof agentRuntimes;
  readonly agentVersions: typeof agentVersions;
  readonly agents: typeof agents;
  readonly atifTraceUploadChunks: typeof atifTraceUploadChunks;
  readonly atifTraceUploads: typeof atifTraceUploads;
  readonly atifTraces: typeof atifTraces;
  readonly attentionRoutingRules: typeof attentionRoutingRules;
  readonly audioTranscripts: typeof audioTranscripts;
  readonly authRateLimits: typeof authRateLimits;
  readonly briefingItems: typeof briefingItems;
  readonly briefingSubscriptions: typeof briefingSubscriptions;
  readonly browserSessions: typeof browserSessions;
  readonly capabilities: typeof capabilities;
  readonly capabilityGrants: typeof capabilityGrants;
  readonly cmkConfigurations: typeof cmkConfigurations;
  readonly connectorMounts: typeof connectorMounts;
  readonly connectorSyncedFiles: typeof connectorSyncedFiles;
  readonly contextChunks: typeof contextChunks;
  readonly conversations: typeof conversations;
  readonly creditGrants: typeof creditGrants;
  readonly creditLedger: typeof creditLedger;
  readonly deploymentRuns: typeof deploymentRuns;
  readonly deployments: typeof deployments;
  readonly desktopAudit: typeof desktopAudit;
  readonly desktopControlCommands: typeof desktopControlCommands;
  readonly desktopExecOps: typeof desktopExecOps;
  readonly desktopExecs: typeof desktopExecs;
  readonly desktopGrants: typeof desktopGrants;
  readonly desktopHosts: typeof desktopHosts;
  readonly deviceKeyBundles: typeof deviceKeyBundles;
  readonly devices: typeof devices;
  readonly disclosurePolicies: typeof disclosurePolicies;
  readonly environments: typeof environments;
  readonly fleetBackendHealth: typeof fleetBackendHealth;
  readonly fleetTcoWakeupState: typeof fleetTcoWakeupState;
  readonly gatewayAutoRecharge: typeof gatewayAutoRecharge;
  readonly gatewayExperiments: typeof gatewayExperiments;
  readonly gatewayFeedback: typeof gatewayFeedback;
  readonly gatewayTaskBudgets: typeof gatewayTaskBudgets;
  readonly gatewayUsageReceipts: typeof gatewayUsageReceipts;
  readonly githubStatus: typeof githubStatus;
  readonly githubTokens: typeof githubTokens;
  readonly inferenceBatchItems: typeof inferenceBatchItems;
  readonly inferenceBatches: typeof inferenceBatches;
  readonly interactions: typeof interactions;
  readonly managedSessionEvents: typeof managedSessionEvents;
  readonly managedSessionResources: typeof managedSessionResources;
  readonly managedSessionThreads: typeof managedSessionThreads;
  readonly managedSessions: typeof managedSessions;
  readonly mcpCredentials: typeof mcpCredentials;
  readonly memoryEvents: typeof memoryEvents;
  readonly memoryFacts: typeof memoryFacts;
  readonly memoryStoreEntries: typeof memoryStoreEntries;
  readonly memoryStoreVersions: typeof memoryStoreVersions;
  readonly memoryStores: typeof memoryStores;
  readonly meshApiKeys: typeof meshApiKeys;
  readonly meshCacheAffinities: typeof meshCacheAffinities;
  readonly meshEarnPreferences: typeof meshEarnPreferences;
  readonly meshForgeJobs: typeof meshForgeJobs;
  readonly meshSwarmPylons: typeof meshSwarmPylons;
  readonly mobilePushDevices: typeof mobilePushDevices;
  readonly mobileThreadActivities: typeof mobileThreadActivities;
  readonly notificationDispatches: typeof notificationDispatches;
  readonly oauthConnections: typeof oauthConnections;
  readonly playgroundCheckpoints: typeof playgroundCheckpoints;
  readonly prFixIterations: typeof prFixIterations;
  readonly projectActivity: typeof projectActivity;
  readonly projectConnectorOverrides: typeof projectConnectorOverrides;
  readonly projectConnectors: typeof projectConnectors;
  readonly projectLibraryItems: typeof projectLibraryItems;
  readonly projectLibraryRevisions: typeof projectLibraryRevisions;
  readonly projectPullRequests: typeof projectPullRequests;
  readonly projectRoutines: typeof projectRoutines;
  readonly projectWorkflows: typeof projectWorkflows;
  readonly projects: typeof projects;
  readonly providerAccountSecrets: typeof providerAccountSecrets;
  readonly providerAccounts: typeof providerAccounts;
  readonly pylonSellerEarnings: typeof pylonSellerEarnings;
  readonly referralStats: typeof referralStats;
  readonly revokedSessions: typeof revokedSessions;
  readonly routineRuns: typeof routineRuns;
  readonly rsiLoops: typeof rsiLoops;
  readonly rsiPromotions: typeof rsiPromotions;
  readonly skillVersions: typeof skillVersions;
  readonly skills: typeof skills;
  readonly slackActivityLogs: typeof slackActivityLogs;
  readonly slackChannelBindings: typeof slackChannelBindings;
  readonly slackThreadSessions: typeof slackThreadSessions;
  readonly slackWorkspaces: typeof slackWorkspaces;
  readonly streamDeltas: typeof streamDeltas;
  readonly swarmRewardEpochs: typeof swarmRewardEpochs;
  readonly swarmStrikeWithheldCounts: typeof swarmStrikeWithheldCounts;
  readonly swarmTurnSettlements: typeof swarmTurnSettlements;
  readonly syncOperations: typeof syncOperations;
  readonly tassadarRolloutGrants: typeof tassadarRolloutGrants;
  readonly tassadarRolloutLeases: typeof tassadarRolloutLeases;
  readonly tassadarShardManifests: typeof tassadarShardManifests;
  readonly teamDocImages: typeof teamDocImages;
  readonly teamDocSteps: typeof teamDocSteps;
  readonly teamDocs: typeof teamDocs;
  readonly teamInvitations: typeof teamInvitations;
  readonly teamMembers: typeof teamMembers;
  readonly teams: typeof teams;
  readonly tenantEncryptionKeys: typeof tenantEncryptionKeys;
  readonly turnEvents: typeof turnEvents;
  readonly turns: typeof turns;
  readonly userProfiles: typeof userProfiles;
  readonly vaultCredentials: typeof vaultCredentials;
  readonly vaults: typeof vaults;
  readonly webhookDeliveries: typeof webhookDeliveries;
  readonly webhookEndpoints: typeof webhookEndpoints;
  readonly workItems: typeof workItems;
  readonly workflowKv: typeof workflowKv;
  readonly workflowRuns: typeof workflowRuns;
  readonly workflowSignals: typeof workflowSignals;
  readonly workspaceFiles: typeof workspaceFiles;
  readonly xpBlindCanaryEpochs: typeof xpBlindCanaryEpochs;
  readonly xpIdentityLinks: typeof xpIdentityLinks;
  readonly xpPeerStrikeCooldowns: typeof xpPeerStrikeCooldowns;
  readonly xpPendingChallenges: typeof xpPendingChallenges;
  readonly xpVerifiedAwards: typeof xpVerifiedAwards;
}> = $DatabaseSchema.make({
  accountBalances,
  accountKeyEpochs,
  accounts,
  agentDeviceCodes,
  agentRegistrations,
  agentRuntimes,
  agentVersions,
  agents,
  atifTraceUploadChunks,
  atifTraceUploads,
  atifTraces,
  attentionRoutingRules,
  audioTranscripts,
  authRateLimits,
  briefingItems,
  briefingSubscriptions,
  browserSessions,
  capabilities,
  capabilityGrants,
  cmkConfigurations,
  connectorMounts,
  connectorSyncedFiles,
  contextChunks,
  conversations,
  creditGrants,
  creditLedger,
  deploymentRuns,
  deployments,
  desktopAudit,
  desktopControlCommands,
  desktopExecOps,
  desktopExecs,
  desktopGrants,
  desktopHosts,
  deviceKeyBundles,
  devices,
  disclosurePolicies,
  environments,
  fleetBackendHealth,
  fleetTcoWakeupState,
  gatewayAutoRecharge,
  gatewayExperiments,
  gatewayFeedback,
  gatewayTaskBudgets,
  gatewayUsageReceipts,
  githubStatus,
  githubTokens,
  inferenceBatchItems,
  inferenceBatches,
  interactions,
  managedSessionEvents,
  managedSessionResources,
  managedSessionThreads,
  managedSessions,
  mcpCredentials,
  memoryEvents,
  memoryFacts,
  memoryStoreEntries,
  memoryStoreVersions,
  memoryStores,
  meshApiKeys,
  meshCacheAffinities,
  meshEarnPreferences,
  meshForgeJobs,
  meshSwarmPylons,
  mobilePushDevices,
  mobileThreadActivities,
  notificationDispatches,
  oauthConnections,
  playgroundCheckpoints,
  prFixIterations,
  projectActivity,
  projectConnectorOverrides,
  projectConnectors,
  projectLibraryItems,
  projectLibraryRevisions,
  projectPullRequests,
  projectRoutines,
  projectWorkflows,
  projects,
  providerAccountSecrets,
  providerAccounts,
  pylonSellerEarnings,
  referralStats,
  revokedSessions,
  routineRuns,
  rsiLoops,
  rsiPromotions,
  skillVersions,
  skills,
  slackActivityLogs,
  slackChannelBindings,
  slackThreadSessions,
  slackWorkspaces,
  streamDeltas,
  swarmRewardEpochs,
  swarmStrikeWithheldCounts,
  swarmTurnSettlements,
  syncOperations,
  tassadarRolloutGrants,
  tassadarRolloutLeases,
  tassadarShardManifests,
  teamDocImages,
  teamDocSteps,
  teamDocs,
  teamInvitations,
  teamMembers,
  teams,
  tenantEncryptionKeys,
  turnEvents,
  turns,
  userProfiles,
  vaultCredentials,
  vaults,
  webhookDeliveries,
  webhookEndpoints,
  workItems,
  workflowKv,
  workflowRuns,
  workflowSignals,
  workspaceFiles,
  xpBlindCanaryEpochs,
  xpIdentityLinks,
  xpPeerStrikeCooldowns,
  xpPendingChallenges,
  xpVerifiedAwards,
});

export default databaseSchema;
