// Firm reason: 6 (Effect UI state update handlers for Environments & Machines sync in OpenAgentsApp).
import {
  DEFAULT_ENV_ID,
  ensureBuiltInEnvironments
} from "@openagentsinc/shared/environments.ts"
import { persistAppEnvironmentPrefs } from "../environmentsState.ts"
import { isNarrowViewport } from "../helpers.ts"
import { postNativeMessage } from "../bridge.ts"
import {
  fetchAppEnvironmentsCmd,
  probeAppLocalHostCmd
} from "../environmentCommands.ts"
import { RefreshRemoteHostGpuCmd } from "../hostedRemoteGpu.ts"
import { defineAppUpdateHandlers } from "./types.ts"

const syncNativeEnvironmentTarget = (opts: {
  readonly activeEnvId: string
  readonly activeTargetKind: "cloud" | "desktop"
  readonly activeDesktopHostId: string | null
  readonly activeDesktopCwd?: string | null | undefined
  readonly localPairedOrigin?: string | null | undefined
}): void => {
  persistAppEnvironmentPrefs(opts)
  postNativeMessage({
    method: "setEnvironment",
    environmentId: opts.activeEnvId,
    executionTarget: opts.activeTargetKind,
    desktopHostId: opts.activeDesktopHostId ?? "",
    desktopCwd: opts.activeDesktopCwd ?? ""
  })
}

export const environmentsHandlers = defineAppUpdateHandlers({
  EnvOpenedEnvironments: ($) => {
    const closeAfter = isNarrowViewport()
    return $.evolve({
      settingsOpen: false,
      activeView: "chat" as const,
      draft: "List my environments",
      env: {
        ...$.model.env,
        loading: true,
        targetSheetOpen: false,
        error: null,
        notice: null
      },
      ...(closeAfter ? { sidebarOpen: false } : {})
    }).run(fetchAppEnvironmentsCmd.make({}))
  },

  EnvRefreshedAll: ($) =>
    $.evolve({
      env: {
        ...$.model.env,
        loading: true,
        error: null,
        notice: null
      }
    }).run(fetchAppEnvironmentsCmd.make({})),

  EnvDataLoaded: ($, { cachedRepos, environments, error, hosts }) => {
    const normalized = ensureBuiltInEnvironments(environments, 0)
    const activeEnvExists = normalized.some((e) => e.id === $.model.env.activeEnvId)
    const nextActiveEnvId = activeEnvExists
      ? $.model.env.activeEnvId
      : (normalized.find((e) => e.isDefault)?.id ?? DEFAULT_ENV_ID)
    const activeHostStillExists =
      $.model.env.activeDesktopHostId !== null &&
      hosts.some((h) => h.id === $.model.env.activeDesktopHostId)
    const nextTargetKind =
      $.model.env.activeTargetKind === "desktop" && activeHostStillExists
        ? ("desktop" as const)
        : ("cloud" as const)
    const nextDesktopHostId = activeHostStillExists ? $.model.env.activeDesktopHostId : null

    if (
      nextActiveEnvId !== $.model.env.activeEnvId ||
      nextTargetKind !== $.model.env.activeTargetKind ||
      nextDesktopHostId !== $.model.env.activeDesktopHostId
    ) {
      syncNativeEnvironmentTarget({
        activeEnvId: nextActiveEnvId,
        activeTargetKind: nextTargetKind,
        activeDesktopHostId: nextDesktopHostId
      })
    }

    const pickedGpuHost =
      (nextDesktopHostId ? hosts.find((h) => h.id === nextDesktopHostId) : undefined) ??
      hosts.find((h) => h.online) ??
      hosts[0]
    const evolved = $.evolve({
      env: {
        ...$.model.env,
        loaded: true,
        loading: false,
        busy: false,
        error,
        environments: [...normalized],
        hosts: [...hosts],
        cachedRepos: cachedRepos.length > 0 ? [...cachedRepos] : $.model.env.cachedRepos,
        activeEnvId: nextActiveEnvId,
        activeTargetKind: nextTargetKind,
        activeDesktopHostId: nextDesktopHostId
      }
    })
    if (pickedGpuHost && $.model.remoteGpu?.hostId !== pickedGpuHost.id) {
      const hostName = pickedGpuHost.label || pickedGpuHost.hostname || pickedGpuHost.id
      return evolved.run(RefreshRemoteHostGpuCmd.make({ hostId: pickedGpuHost.id, hostName }))
    }
    return evolved
  },

  DesktopHostsLiveSynced: ($, { accountId, hosts }) => {
    if ($.model.authState !== "signed_in" || $.model.authAccountId !== accountId) {
      return $.model
    }
    const activeHostStillExists =
      $.model.env.activeDesktopHostId !== null &&
      hosts.some((h) => h.id === $.model.env.activeDesktopHostId)
    const nextTargetKind =
      $.model.env.activeTargetKind === "desktop" && activeHostStillExists
        ? ("desktop" as const)
        : ("cloud" as const)
    const nextDesktopHostId = activeHostStillExists ? $.model.env.activeDesktopHostId : null
    const pickedGpuHost =
      (nextDesktopHostId ? hosts.find((h) => h.id === nextDesktopHostId) : undefined) ??
      hosts.find((h) => h.online) ??
      hosts[0]
    const evolved = $.evolve({
      env: {
        ...$.model.env,
        hosts: [...hosts],
        activeTargetKind: nextTargetKind,
        activeDesktopHostId: nextDesktopHostId
      }
    })
    if (pickedGpuHost && $.model.remoteGpu?.hostId !== pickedGpuHost.id) {
      const hostName = pickedGpuHost.label || pickedGpuHost.hostname || pickedGpuHost.id
      return evolved.run(RefreshRemoteHostGpuCmd.make({ hostId: pickedGpuHost.id, hostName }))
    }
    return evolved
  },

  EnvPresenceRefreshRequested: ($) => {
    const localOrigin = $.model.env.localPairedOrigin
    if (localOrigin) {
      return $.run(probeAppLocalHostCmd.make({ origin: localOrigin }))
    }
    if ($.model.authState !== "signed_in" || $.model.env.loading) {
      return $.model
    }
    return $.evolve({
      env: { ...$.model.env, loading: true }
    }).run(fetchAppEnvironmentsCmd.make({}))
  },

  EnvLocalHostProbed: ($, { origin, reachable }) => {
    if ($.model.env.localPairedOrigin !== origin) return $.model
    return $.evolve({
      env: { ...$.model.env, localPairedReachable: reachable }
    })
  }
})
