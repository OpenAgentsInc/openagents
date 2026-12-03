// Firm reason: 6 (Effect UI Commands for Cloud Sandboxes and Connected Machines in BareApp).
import { Command } from "effect/ui"
import { Effect, Schema } from "effect"
import {
  ensureBuiltInEnvironments,
  EnvironmentRepo,
  type SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import { callBareCloudApi } from "../components/BareTeamsProjects.ts"
import {
  type BareDesktopHostItem,
  parseBareDesktopHostItem,
  parseBareSandboxEnvironment
} from "../components/BareEnvironments.ts"
import { invokeNativeRpc } from "./bridge.ts"
import { BareMsg } from "./msg.ts"

export const fetchBareEnvironmentsCmd = Command.make(
  "openagents/FetchBareEnvironments",
  { args: {} },
  () =>
    Effect.promise<BareMsg>(async () => {
      const [envsRes, hostsRes] = await Promise.all([
        callBareCloudApi(invokeNativeRpc, "GET", "/api/environments"),
        callBareCloudApi(invokeNativeRpc, "GET", "/api/desktop/hosts")
      ])
      const rawEnvs = Array.isArray(envsRes.data?.["environments"])
        ? (envsRes.data?.["environments"] as ReadonlyArray<unknown>)
        : []
      const parsedEnvs = rawEnvs
        .map(parseBareSandboxEnvironment)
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
        .map(parseBareDesktopHostItem)
        .filter((h): h is BareDesktopHostItem => h !== null)
      const error = !envsRes.ok && !hostsRes.ok ? (envsRes.error ?? hostsRes.error) : null
      return BareMsg.EnvDataLoaded({
        environments: [...environments],
        hosts: [...hosts],
        cachedRepos: [...cachedRepos],
        error
      })
    })
)

export const saveBareEnvironmentCmd = Command.make(
  "openagents/SaveBareEnvironment",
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
    Effect.promise<BareMsg>(async () => {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        repos: [...repos],
        setupCommand: setupCommand.trim(),
        ...(id && id.trim().length > 0 ? { id: id.trim() } : {}),
        ...(teamId && teamId.trim().length > 0 ? { teamId: teamId.trim() } : { teamId: null })
      }
      const res = await callBareCloudApi(invokeNativeRpc, "POST", "/api/environments", payload)
      if (!res.ok) {
        return BareMsg.EnvMutationSettled({
          ok: false,
          notice: null,
          error: res.error ?? "Failed to save environment."
        })
      }
      const savedEnv = parseBareSandboxEnvironment(res.data?.["environment"])
      return BareMsg.EnvMutationSettled({
        ok: true,
        notice: id ? "Environment updated." : "Environment created.",
        error: null,
        ...(savedEnv ? { selectEnvId: savedEnv.id } : {})
      })
    })
)

export const deleteBareEnvironmentCmd = Command.make(
  "openagents/DeleteBareEnvironment",
  { args: { envId: Schema.String } },
  ({ envId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await callBareCloudApi(
        invokeNativeRpc,
        "DELETE",
        `/api/environments/${encodeURIComponent(envId)}`
      )
      if (!res.ok) {
        return BareMsg.EnvMutationSettled({
          ok: false,
          notice: null,
          error: res.error ?? "Failed to delete environment."
        })
      }
      return BareMsg.EnvMutationSettled({
        ok: true,
        notice: "Environment deleted.",
        error: null
      })
    })
)

export const mintBareDesktopTokenCmd = Command.make(
  "openagents/MintBareDesktopToken",
  { args: {} },
  () =>
    Effect.promise<BareMsg>(async () => {
      const res = await callBareCloudApi(invokeNativeRpc, "POST", "/api/desktop/token", {})
      const command =
        typeof res.data?.["command"] === "string" && res.data["command"].trim().length > 0
          ? res.data["command"].trim()
          : null
      if (!res.ok || !command) {
        return BareMsg.EnvConnectCommandSettled({
          ok: false,
          command: null,
          error: res.error ?? "Could not generate machine connect command."
        })
      }
      return BareMsg.EnvConnectCommandSettled({
        ok: true,
        command,
        error: null
      })
    })
)

export const revokeBareDesktopHostCmd = Command.make(
  "openagents/RevokeBareDesktopHost",
  { args: { hostId: Schema.String } },
  ({ hostId }) =>
    Effect.promise<BareMsg>(async () => {
      const res = await callBareCloudApi(
        invokeNativeRpc,
        "POST",
        `/api/desktop/hosts/${encodeURIComponent(hostId)}/revoke`,
        {}
      )
      if (!res.ok) {
        return BareMsg.EnvRevokeHostSettled({
          ok: false,
          hostId,
          notice: null,
          error: res.error ?? "Could not revoke connected machine."
        })
      }
      return BareMsg.EnvRevokeHostSettled({
        ok: true,
        hostId,
        notice: "Machine access revoked.",
        error: null
      })
    })
)
