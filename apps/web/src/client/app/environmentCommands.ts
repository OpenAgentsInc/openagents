// Firm reason: 6 (Effect UI Commands for Cloud Sandboxes and Connected Machines in OpenAgentsApp).
import { Command } from "effect/ui"
import { Effect, Schema } from "effect"
import {
  ensureBuiltInEnvironments,
  type SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import { callAppCloudApi } from "./teamsProjectsState.ts"
import {
  type AppDesktopHostItem,
  parseAppDesktopHostItem,
  parseAppSandboxEnvironment
} from "./environmentsState.ts"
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

export const probeAppLocalHostCmd = Command.make(
  "openagents/ProbeAppLocalHost",
  { args: { origin: Schema.String } },
  ({ origin }) =>
    Effect.promise<AppMsg>(async () => {
      const clean = origin.trim().replace(/\/+$/, "")
      if (!clean || typeof fetch !== "function") {
        return AppMsg.EnvLocalHostProbed({ origin: clean, reachable: false })
      }
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 3_500)
      try {
        const res = await fetch(`${clean}/health`, {
          method: "GET",
          signal: controller.signal
        })
        return AppMsg.EnvLocalHostProbed({ origin: clean, reachable: res.ok })
      } catch {
        return AppMsg.EnvLocalHostProbed({ origin: clean, reachable: false })
      } finally {
        clearTimeout(timer)
      }
    })
)
