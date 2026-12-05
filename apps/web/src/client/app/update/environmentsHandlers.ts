// Firm reason: 6 (Effect UI state update handlers for Environments & Machines in OpenAgentsApp).
import {
  DEFAULT_ENV_ID,
  ensureBuiltInEnvironments,
  parseRepoSpec
} from "@openagentsinc/shared/environments.ts"
import { applyColorTheme } from "@openagentsinc/ui/tokens"
import { APP_PERSONAL_TEAM_VALUE } from "../../components/AppTeamsProjects.ts"
import { persistAppEnvironmentPrefs } from "../../components/AppEnvironments.ts"
import { isNarrowViewport } from "../helpers.ts"
import { postNativeMessage, previewDesktopIdeTheme } from "../bridge.ts"
import {
  deleteAppEnvironmentCmd,
  fetchAppEnvironmentsCmd,
  mintAppDesktopTokenCmd,
  revokeAppDesktopHostCmd,
  saveAppEnvironmentCmd
} from "../environmentCommands.ts"
import { defineAppUpdateHandlers } from "./types.ts"

const syncNativeEnvironmentTarget = (opts: {
  readonly activeEnvId: string
  readonly activeTargetKind: "cloud" | "desktop"
  readonly activeDesktopHostId: string | null
}): void => {
  persistAppEnvironmentPrefs(opts)
  postNativeMessage({
    method: "setEnvironment",
    environmentId: opts.activeEnvId,
    executionTarget: opts.activeTargetKind,
    desktopHostId: opts.activeDesktopHostId ?? ""
  })
}

export const environmentsHandlers = defineAppUpdateHandlers({
  EnvOpenedEnvironments: ($) => {
    if ($.model.previewColorTheme !== null || $.model.pinnedPreviewColorTheme) {
      applyColorTheme($.model.colorTheme, { persist: false })
      previewDesktopIdeTheme($.model.colorTheme)
    }
    const closeAfter = isNarrowViewport()
    return $.evolve({
      settingsOpen: false,
      activeView: "environments" as const,
      previewColorTheme: null,
      pinnedPreviewColorTheme: false,
      env: {
        ...$.model.env,
        loading: true,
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

    return $.evolve({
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
    return $.evolve({
      env: {
        ...$.model.env,
        hosts: [...hosts],
        activeTargetKind: nextTargetKind,
        activeDesktopHostId: nextDesktopHostId
      }
    })
  },

  EnvTabSelected: ($, { tab }) =>
    $.evolve({
      env: {
        ...$.model.env,
        activeTab: tab,
        error: null
      }
    }),

  EnvSelectedEnvironment: ($, { envId }) => {
    const nextId = envId.trim() || DEFAULT_ENV_ID
    syncNativeEnvironmentTarget({
      activeEnvId: nextId,
      activeTargetKind: "cloud",
      activeDesktopHostId: null
    })
    const envName =
      $.model.env.environments.find((e) => e.id === nextId)?.name ?? "Cloud Sandbox"
    return $.evolve({
      env: {
        ...$.model.env,
        activeEnvId: nextId,
        activeTargetKind: "cloud" as const,
        activeDesktopHostId: null,
        error: null,
        notice: `Active environment set to ${envName}.`
      }
    })
  },

  EnvSelectedDesktopHost: ($, { hostId }) => {
    const cleanId = hostId.trim()
    if (!cleanId) return $.model
    syncNativeEnvironmentTarget({
      activeEnvId: $.model.env.activeEnvId,
      activeTargetKind: "desktop",
      activeDesktopHostId: cleanId
    })
    const hostLabel = $.model.env.hosts.find((h) => h.id === cleanId)?.label ?? cleanId
    return $.evolve({
      env: {
        ...$.model.env,
        activeTargetKind: "desktop" as const,
        activeDesktopHostId: cleanId,
        error: null,
        notice: `Cloud sessions will now execute on ${hostLabel}.`
      }
    })
  },

  EnvStartedCreate: ($) =>
    $.evolve({
      env: {
        ...$.model.env,
        activeTab: "sandboxes" as const,
        formMode: "create" as const,
        editingId: null,
        draftName: "",
        draftTeamId: $.model.tp.activeTeamId,
        draftRepos: [],
        draftSetup: "",
        repoInput: "",
        error: null,
        notice: null
      }
    }),

  EnvStartedEdit: ($, { envId }) => {
    const target = $.model.env.environments.find((e) => e.id === envId) ?? null
    if (!target || target.builtIn) return $.model
    return $.evolve({
      env: {
        ...$.model.env,
        activeTab: "sandboxes" as const,
        formMode: "edit" as const,
        editingId: target.id,
        draftName: target.name,
        draftTeamId: target.teamId ?? null,
        draftRepos: [...target.repos],
        draftSetup: target.setupCommand,
        repoInput: "",
        error: null,
        notice: null
      }
    })
  },

  EnvCancelledForm: ($) =>
    $.evolve({
      env: {
        ...$.model.env,
        formMode: "none" as const,
        editingId: null,
        repoInput: "",
        error: null
      }
    }),

  EnvDraftChanged: ($, { field, value }) => {
    const prev = $.model.env
    if (field === "name") {
      return $.evolve({ env: { ...prev, draftName: value } })
    }
    if (field === "teamScope") {
      return $.evolve({
        env: {
          ...prev,
          draftTeamId: value === APP_PERSONAL_TEAM_VALUE ? null : value
        }
      })
    }
    if (field === "repoInput") {
      return $.evolve({ env: { ...prev, repoInput: value } })
    }
    return $.evolve({ env: { ...prev, draftSetup: value } })
  },

  EnvRepoAdded: ($, { slug }) => {
    const raw = (slug ?? $.model.env.repoInput).trim()
    if (!raw) return $.model
    const parsed = parseRepoSpec(raw)
    if (!parsed) {
      return $.evolve({
        env: {
          ...$.model.env,
          error: "Enter a valid GitHub repo such as owner/repo or owner/repo@branch."
        }
      })
    }
    const exists = $.model.env.draftRepos.some(
      (r) => r.slug.toLowerCase() === parsed.slug.toLowerCase()
    )
    return $.evolve({
      env: {
        ...$.model.env,
        draftRepos: exists ? $.model.env.draftRepos : [...$.model.env.draftRepos, parsed],
        repoInput: slug === undefined ? "" : $.model.env.repoInput,
        error: null
      }
    })
  },

  EnvRepoRemoved: ($, { slug }) =>
    $.evolve({
      env: {
        ...$.model.env,
        draftRepos: $.model.env.draftRepos.filter((r) => r.slug !== slug)
      }
    }),

  EnvSavedEnvironment: ($) => {
    const name = $.model.env.draftName.trim()
    if (!name) {
      return $.evolve({
        env: { ...$.model.env, error: "Environment name is required." }
      })
    }
    return $.evolve({
      env: { ...$.model.env, busy: true, error: null, notice: null }
    }).run(
      saveAppEnvironmentCmd.make({
        ...( $.model.env.formMode === "edit" && $.model.env.editingId
          ? { id: $.model.env.editingId }
          : {} ),
        teamId: $.model.env.draftTeamId,
        name,
        repos: [...$.model.env.draftRepos],
        setupCommand: $.model.env.draftSetup
      })
    )
  },

  EnvDeletedEnvironment: ($, { envId }) => {
    const target = $.model.env.environments.find((e) => e.id === envId) ?? null
    if (!target || target.builtIn) return $.model
    return $.evolve({
      env: { ...$.model.env, busy: true, error: null, notice: null }
    }).run(deleteAppEnvironmentCmd.make({ envId }))
  },

  EnvMutationSettled: ($, { error, notice, ok, selectEnvId }) => {
    if (!ok) {
      return $.evolve({
        env: {
          ...$.model.env,
          busy: false,
          error: error ?? "Environment action failed.",
          notice: null
        }
      })
    }
    const nextActiveEnvId = selectEnvId ?? $.model.env.activeEnvId
    if (selectEnvId) {
      syncNativeEnvironmentTarget({
        activeEnvId: nextActiveEnvId,
        activeTargetKind: "cloud",
        activeDesktopHostId: null
      })
    }
    return $.evolve({
      env: {
        ...$.model.env,
        busy: false,
        loading: true,
        formMode: "none" as const,
        editingId: null,
        repoInput: "",
        activeEnvId: nextActiveEnvId,
        ...(selectEnvId
          ? { activeTargetKind: "cloud" as const, activeDesktopHostId: null }
          : {}),
        error: null,
        notice
      }
    }).run(fetchAppEnvironmentsCmd.make({}))
  },

  EnvMintConnectCommand: ($) =>
    $.evolve({
      env: {
        ...$.model.env,
        mintingToken: true,
        error: null
      }
    }).run(mintAppDesktopTokenCmd.make({})),

  EnvConnectCommandSettled: ($, { command, error, ok }) =>
    $.evolve({
      env: {
        ...$.model.env,
        mintingToken: false,
        connectCommand: ok ? command : $.model.env.connectCommand,
        error: ok ? null : (error ?? "Could not generate machine connect command.")
      }
    }),

  EnvRevokedHost: ($, { hostId }) =>
    $.evolve({
      env: { ...$.model.env, busy: true, error: null, notice: null }
    }).run(revokeAppDesktopHostCmd.make({ hostId })),

  EnvRevokeHostSettled: ($, { error, hostId, notice, ok }) => {
    if (!ok) {
      return $.evolve({
        env: {
          ...$.model.env,
          busy: false,
          error: error ?? "Could not revoke connected machine.",
          notice: null
        }
      })
    }
    const wasSelected = $.model.env.activeDesktopHostId === hostId
    if (wasSelected) {
      syncNativeEnvironmentTarget({
        activeEnvId: $.model.env.activeEnvId,
        activeTargetKind: "cloud",
        activeDesktopHostId: null
      })
    }
    return $.evolve({
      env: {
        ...$.model.env,
        busy: false,
        loading: true,
        ...(wasSelected
          ? { activeTargetKind: "cloud" as const, activeDesktopHostId: null }
          : {}),
        error: null,
        notice
      }
    }).run(fetchAppEnvironmentsCmd.make({}))
  }
})
