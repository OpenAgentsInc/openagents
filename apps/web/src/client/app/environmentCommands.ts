// Firm reason: 6 (Effect UI Commands for Cloud Sandboxes and Connected Machines in OpenAgentsApp).
import { Command } from "effect/ui"
import { Effect, Schema } from "effect"
import {
  ensureBuiltInEnvironments,
  EnvironmentRepo,
  type SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import { callAppCloudApi } from "../components/AppTeamsProjects.ts"
import {
  type AppDesktopHostItem,
  parseAppDesktopHostItem,
  parseAppSandboxEnvironment
} from "../components/AppEnvironments.ts"
import { invokeNativeRpc } from "./bridge.ts"
import { AppMsg } from "./msg.ts"

export const fetchAppEnvironmentsCmd = Command.make(
  "openagents/FetchAppEnvironments",
  { args: {} },
  () =>
    Effect.promise<AppMsg>(async () => {
      const [envsRes, hostsRes] = await Promise.all([
        callAppCloudApi(invokeNativeRpc, "GET", "/api/environments"),
        callAppCloudApi(invokeNativeRpc, "GET", "/api/desktop/hosts")
      ])
      const rawEnvs = Array.isArray(envsRes.data?.["environments"])
        ? (envsRes.data?.["environments"] as ReadonlyArray<unknown>)
        : []
      const parsedEnvs = rawEnvs
        .map(parseAppSandboxEnvironment)
        .filter((e): e is SandboxEnvironment => e !== null)
      const environments = ensureBuiltInEnvironments(parsedEnvs, 0)
      const rawCachedRepos = Array.isArray(envsRes.data?.["cachedRepos"])
        ? (envsRes.data?.["cachedRepos"] as ReadonlyArray<unknown>)
        : []
      const cachedRepos = rawCachedRepos.filter(
        (r): r is string => typeof r === "string" && r.trim().length > 0
      )
      const rawHosts = Array.isArray(hostsRes.data?.["hosts"])
        ? (hostsRes.data?.["hosts"] as ReadonlyArray<unknown>)
        : []
      const hosts = rawHosts
        .map(parseAppDesktopHostItem)
        .filter((h): h is AppDesktopHostItem => h !== null)
      const error = !envsRes.ok && !hostsRes.ok ? (envsRes.error ?? hostsRes.error) : null
      return AppMsg.EnvDataLoaded({
        environments: [...environments],
        hosts: [...hosts],
        cachedRepos: [...cachedRepos],
        error
      })
    })
)

export const saveAppEnvironmentCmd = Command.make(
  "openagents/SaveAppEnvironment",
  {
    args: {
      id: Schema.optional(Schema.String),
      teamId: Schema.NullOr(Schema.String),
      name: Schema.String,
      repos: Schema.Array(EnvironmentRepo),
      setupCommand: Schema.String
    }
  },
  ({ id, name, repos, setupCommand, teamId }) =>
    Effect.promise<AppMsg>(async () => {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        repos: [...repos],
        setupCommand: setupCommand.trim(),
        ...(id && id.trim().length > 0 ? { id: id.trim() } : {}),
        ...(teamId && teamId.trim().length > 0 ? { teamId: teamId.trim() } : { teamId: null })
      }
      const res = await callAppCloudApi(invokeNativeRpc, "POST", "/api/environments", payload)
      if (!res.ok) {
        return AppMsg.EnvMutationSettled({
          ok: false,
          notice: null,
          error: res.error ?? "Failed to save environment."
        })
      }
      const savedEnv = parseAppSandboxEnvironment(res.data?.["environment"])
      return AppMsg.EnvMutationSettled({
        ok: true,
        notice: id ? "Environment updated." : "Environment created.",
        error: null,
        ...(savedEnv ? { selectEnvId: savedEnv.id } : {})
      })
    })
)

export const deleteAppEnvironmentCmd = Command.make(
  "openagents/DeleteAppEnvironment",
  { args: { envId: Schema.String } },
  ({ envId }) =>
    Effect.promise<AppMsg>(async () => {
      const res = await callAppCloudApi(
        invokeNativeRpc,
        "DELETE",
        `/api/environments/${encodeURIComponent(envId)}`
      )
      if (!res.ok) {
        return AppMsg.EnvMutationSettled({
          ok: false,
          notice: null,
          error: res.error ?? "Failed to delete environment."
        })
      }
      return AppMsg.EnvMutationSettled({
        ok: true,
        notice: "Environment deleted.",
        error: null
      })
    })
)

export const mintAppDesktopTokenCmd = Command.make(
  "openagents/MintAppDesktopToken",
  { args: {} },
  () =>
    Effect.promise<AppMsg>(async () => {
      const res = await callAppCloudApi(invokeNativeRpc, "POST", "/api/desktop/token", {})
      const command =
        typeof res.data?.["command"] === "string" && res.data["command"].trim().length > 0
          ? res.data["command"].trim()
          : null
      if (!res.ok || !command) {
        return AppMsg.EnvConnectCommandSettled({
          ok: false,
          command: null,
          error: res.error ?? "Could not generate machine connect command."
        })
      }
      return AppMsg.EnvConnectCommandSettled({
        ok: true,
        command,
        error: null
      })
    })
)

export const revokeAppDesktopHostCmd = Command.make(
  "openagents/RevokeAppDesktopHost",
  { args: { hostId: Schema.String } },
  ({ hostId }) =>
    Effect.promise<AppMsg>(async () => {
      const res = await callAppCloudApi(
        invokeNativeRpc,
        "POST",
        `/api/desktop/hosts/${encodeURIComponent(hostId)}/revoke`,
        {}
      )
      if (!res.ok) {
        return AppMsg.EnvRevokeHostSettled({
          ok: false,
          hostId,
          notice: null,
          error: res.error ?? "Could not revoke connected machine."
        })
      }
      return AppMsg.EnvRevokeHostSettled({
        ok: true,
        hostId,
        notice: "Machine access revoked.",
        error: null
      })
    })
)
