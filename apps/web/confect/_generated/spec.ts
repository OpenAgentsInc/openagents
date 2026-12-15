import { GroupSpec, Spec } from "@confect/core";
import accounts from "../accounts.spec";
import agentDeviceAuth from "../agentDeviceAuth.spec";
import agentRegistrations from "../agentRegistrations.spec";
import agentRuntimes from "../agentRuntimes.spec";
import analytics from "../analytics.spec";
import audioTranscripts from "../audioTranscripts.spec";
import authRateLimits from "../authRateLimits.spec";
import briefings from "../briefings.spec";
import browserSessions from "../browserSessions.spec";
import capabilitiesAndVaults from "../capabilitiesAndVaults.spec";
import contextStores from "../contextStores.spec";
import conversations from "../conversations.spec";
import desktop from "../desktop.spec";
import e2eeDevices from "../e2eeDevices.spec";
import encryptionKeys from "../encryptionKeys.spec";
import environments from "../environments.spec";
import events from "../events.spec";
import gateway from "../gateway.spec";
import github from "../github.spec";
import maintenance from "../maintenance.spec";
import managedAgents from "../managedAgents.spec";
import mcpCredentials from "../mcpCredentials.spec";
import memory from "../memory.spec";
import mesh from "../mesh.spec";
import notifications from "../notifications.spec";
import platformApi from "../platformApi.spec";
import projectPrimitives from "../projectPrimitives.spec";
import projectWorkspace from "../projectWorkspace.spec";
import projects from "../projects.spec";
import providerAccounts from "../providerAccounts.spec";
import rsi from "../rsi.spec";
import scopedConnectors from "../scopedConnectors.spec";
import slackAgent from "../slackAgent.spec";
import snapshots from "../snapshots.spec";
import swarmXp from "../swarmXp.spec";
import sync from "../sync.spec";
import teamDocs from "../teamDocs.spec";
import teams from "../teams.spec";
import traces from "../traces.spec";
import turns from "../turns.spec";
import webhookState from "../webhookState.spec";
import workflows from "../workflows.spec";

const spec: Spec.Spec<{
  readonly accounts: GroupSpec.NamedAt<typeof accounts, "accounts">;
  readonly agentDeviceAuth: GroupSpec.NamedAt<typeof agentDeviceAuth, "agentDeviceAuth">;
  readonly agentRegistrations: GroupSpec.NamedAt<typeof agentRegistrations, "agentRegistrations">;
  readonly agentRuntimes: GroupSpec.NamedAt<typeof agentRuntimes, "agentRuntimes">;
  readonly analytics: GroupSpec.NamedAt<typeof analytics, "analytics">;
  readonly audioTranscripts: GroupSpec.NamedAt<typeof audioTranscripts, "audioTranscripts">;
  readonly authRateLimits: GroupSpec.NamedAt<typeof authRateLimits, "authRateLimits">;
  readonly briefings: GroupSpec.NamedAt<typeof briefings, "briefings">;
  readonly browserSessions: GroupSpec.NamedAt<typeof browserSessions, "browserSessions">;
  readonly capabilitiesAndVaults: GroupSpec.NamedAt<typeof capabilitiesAndVaults, "capabilitiesAndVaults">;
  readonly contextStores: GroupSpec.NamedAt<typeof contextStores, "contextStores">;
  readonly conversations: GroupSpec.NamedAt<typeof conversations, "conversations">;
  readonly desktop: GroupSpec.NamedAt<typeof desktop, "desktop">;
  readonly e2eeDevices: GroupSpec.NamedAt<typeof e2eeDevices, "e2eeDevices">;
  readonly encryptionKeys: GroupSpec.NamedAt<typeof encryptionKeys, "encryptionKeys">;
  readonly environments: GroupSpec.NamedAt<typeof environments, "environments">;
  readonly events: GroupSpec.NamedAt<typeof events, "events">;
  readonly gateway: GroupSpec.NamedAt<typeof gateway, "gateway">;
  readonly github: GroupSpec.NamedAt<typeof github, "github">;
  readonly maintenance: GroupSpec.NamedAt<typeof maintenance, "maintenance">;
  readonly managedAgents: GroupSpec.NamedAt<typeof managedAgents, "managedAgents">;
  readonly mcpCredentials: GroupSpec.NamedAt<typeof mcpCredentials, "mcpCredentials">;
  readonly memory: GroupSpec.NamedAt<typeof memory, "memory">;
  readonly mesh: GroupSpec.NamedAt<typeof mesh, "mesh">;
  readonly notifications: GroupSpec.NamedAt<typeof notifications, "notifications">;
  readonly platformApi: GroupSpec.NamedAt<typeof platformApi, "platformApi">;
  readonly projectPrimitives: GroupSpec.NamedAt<typeof projectPrimitives, "projectPrimitives">;
  readonly projectWorkspace: GroupSpec.NamedAt<typeof projectWorkspace, "projectWorkspace">;
  readonly projects: GroupSpec.NamedAt<typeof projects, "projects">;
  readonly providerAccounts: GroupSpec.NamedAt<typeof providerAccounts, "providerAccounts">;
  readonly rsi: GroupSpec.NamedAt<typeof rsi, "rsi">;
  readonly scopedConnectors: GroupSpec.NamedAt<typeof scopedConnectors, "scopedConnectors">;
  readonly slackAgent: GroupSpec.NamedAt<typeof slackAgent, "slackAgent">;
  readonly snapshots: GroupSpec.NamedAt<typeof snapshots, "snapshots">;
  readonly swarmXp: GroupSpec.NamedAt<typeof swarmXp, "swarmXp">;
  readonly sync: GroupSpec.NamedAt<typeof sync, "sync">;
  readonly teamDocs: GroupSpec.NamedAt<typeof teamDocs, "teamDocs">;
  readonly teams: GroupSpec.NamedAt<typeof teams, "teams">;
  readonly traces: GroupSpec.NamedAt<typeof traces, "traces">;
  readonly turns: GroupSpec.NamedAt<typeof turns, "turns">;
  readonly webhookState: GroupSpec.NamedAt<typeof webhookState, "webhookState">;
  readonly workflows: GroupSpec.NamedAt<typeof workflows, "workflows">;
}> = Spec.fromGroups({
  ["accounts"]: accounts,
  ["agentDeviceAuth"]: agentDeviceAuth,
  ["agentRegistrations"]: agentRegistrations,
  ["agentRuntimes"]: agentRuntimes,
  ["analytics"]: analytics,
  ["audioTranscripts"]: audioTranscripts,
  ["authRateLimits"]: authRateLimits,
  ["briefings"]: briefings,
  ["browserSessions"]: browserSessions,
  ["capabilitiesAndVaults"]: capabilitiesAndVaults,
  ["contextStores"]: contextStores,
  ["conversations"]: conversations,
  ["desktop"]: desktop,
  ["e2eeDevices"]: e2eeDevices,
  ["encryptionKeys"]: encryptionKeys,
  ["environments"]: environments,
  ["events"]: events,
  ["gateway"]: gateway,
  ["github"]: github,
  ["maintenance"]: maintenance,
  ["managedAgents"]: managedAgents,
  ["mcpCredentials"]: mcpCredentials,
  ["memory"]: memory,
  ["mesh"]: mesh,
  ["notifications"]: notifications,
  ["platformApi"]: platformApi,
  ["projectPrimitives"]: projectPrimitives,
  ["projectWorkspace"]: projectWorkspace,
  ["projects"]: projects,
  ["providerAccounts"]: providerAccounts,
  ["rsi"]: rsi,
  ["scopedConnectors"]: scopedConnectors,
  ["slackAgent"]: slackAgent,
  ["snapshots"]: snapshots,
  ["swarmXp"]: swarmXp,
  ["sync"]: sync,
  ["teamDocs"]: teamDocs,
  ["teams"]: teams,
  ["traces"]: traces,
  ["turns"]: turns,
  ["webhookState"]: webhookState,
  ["workflows"]: workflows,
}) as typeof spec;

export default spec;
