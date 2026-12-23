import { GroupSpec, Spec } from "@confect/core";
import accounts from "../accounts.spec";
import agentDeviceAuth from "../agentDeviceAuth.spec";
import agentRegistrations from "../agentRegistrations.spec";
import agentRuntimes from "../agentRuntimes.spec";
import analytics from "../analytics.spec";
import authRateLimits from "../authRateLimits.spec";
import browserSessions from "../browserSessions.spec";
import cloudMirror from "../cloudMirror.spec";
import conversations from "../conversations.spec";
import desktop from "../desktop.spec";
import e2eeDevices from "../e2eeDevices.spec";
import encryptionKeys from "../encryptionKeys.spec";
import environments from "../environments.spec";
import events from "../events.spec";
import explorer from "../explorer.spec";
import gateway from "../gateway.spec";
import github from "../github.spec";
import maintenance from "../maintenance.spec";
import mcpCredentials from "../mcpCredentials.spec";
import memory from "../memory.spec";
import mesh from "../mesh.spec";
import providerAccounts from "../providerAccounts.spec";
import publicProjects from "../publicProjects.spec";
import shares from "../shares.spec";
import snapshots from "../snapshots.spec";
import sync from "../sync.spec";
import teams from "../teams.spec";
import traces from "../traces.spec";
import turns from "../turns.spec";
import webhookState from "../webhookState.spec";

const spec: Spec.Spec<{
  readonly accounts: GroupSpec.NamedAt<typeof accounts, "accounts">;
  readonly agentDeviceAuth: GroupSpec.NamedAt<typeof agentDeviceAuth, "agentDeviceAuth">;
  readonly agentRegistrations: GroupSpec.NamedAt<typeof agentRegistrations, "agentRegistrations">;
  readonly agentRuntimes: GroupSpec.NamedAt<typeof agentRuntimes, "agentRuntimes">;
  readonly analytics: GroupSpec.NamedAt<typeof analytics, "analytics">;
  readonly authRateLimits: GroupSpec.NamedAt<typeof authRateLimits, "authRateLimits">;
  readonly browserSessions: GroupSpec.NamedAt<typeof browserSessions, "browserSessions">;
  readonly cloudMirror: GroupSpec.NamedAt<typeof cloudMirror, "cloudMirror">;
  readonly conversations: GroupSpec.NamedAt<typeof conversations, "conversations">;
  readonly desktop: GroupSpec.NamedAt<typeof desktop, "desktop">;
  readonly e2eeDevices: GroupSpec.NamedAt<typeof e2eeDevices, "e2eeDevices">;
  readonly encryptionKeys: GroupSpec.NamedAt<typeof encryptionKeys, "encryptionKeys">;
  readonly environments: GroupSpec.NamedAt<typeof environments, "environments">;
  readonly events: GroupSpec.NamedAt<typeof events, "events">;
  readonly explorer: GroupSpec.NamedAt<typeof explorer, "explorer">;
  readonly gateway: GroupSpec.NamedAt<typeof gateway, "gateway">;
  readonly github: GroupSpec.NamedAt<typeof github, "github">;
  readonly maintenance: GroupSpec.NamedAt<typeof maintenance, "maintenance">;
  readonly mcpCredentials: GroupSpec.NamedAt<typeof mcpCredentials, "mcpCredentials">;
  readonly memory: GroupSpec.NamedAt<typeof memory, "memory">;
  readonly mesh: GroupSpec.NamedAt<typeof mesh, "mesh">;
  readonly providerAccounts: GroupSpec.NamedAt<typeof providerAccounts, "providerAccounts">;
  readonly publicProjects: GroupSpec.NamedAt<typeof publicProjects, "publicProjects">;
  readonly shares: GroupSpec.NamedAt<typeof shares, "shares">;
  readonly snapshots: GroupSpec.NamedAt<typeof snapshots, "snapshots">;
  readonly sync: GroupSpec.NamedAt<typeof sync, "sync">;
  readonly teams: GroupSpec.NamedAt<typeof teams, "teams">;
  readonly traces: GroupSpec.NamedAt<typeof traces, "traces">;
  readonly turns: GroupSpec.NamedAt<typeof turns, "turns">;
  readonly webhookState: GroupSpec.NamedAt<typeof webhookState, "webhookState">;
}> = Spec.fromGroups({
  ["accounts"]: accounts,
  ["agentDeviceAuth"]: agentDeviceAuth,
  ["agentRegistrations"]: agentRegistrations,
  ["agentRuntimes"]: agentRuntimes,
  ["analytics"]: analytics,
  ["authRateLimits"]: authRateLimits,
  ["browserSessions"]: browserSessions,
  ["cloudMirror"]: cloudMirror,
  ["conversations"]: conversations,
  ["desktop"]: desktop,
  ["e2eeDevices"]: e2eeDevices,
  ["encryptionKeys"]: encryptionKeys,
  ["environments"]: environments,
  ["events"]: events,
  ["explorer"]: explorer,
  ["gateway"]: gateway,
  ["github"]: github,
  ["maintenance"]: maintenance,
  ["mcpCredentials"]: mcpCredentials,
  ["memory"]: memory,
  ["mesh"]: mesh,
  ["providerAccounts"]: providerAccounts,
  ["publicProjects"]: publicProjects,
  ["shares"]: shares,
  ["snapshots"]: snapshots,
  ["sync"]: sync,
  ["teams"]: teams,
  ["traces"]: traces,
  ["turns"]: turns,
  ["webhookState"]: webhookState,
}) as typeof spec;

export default spec;
