// Firm reason: 6 (Effect UI state update handlers for Environments & Machines in OpenAgentsApp).
import {
  DEFAULT_ENV_ID,
  ensureBuiltInEnvironments,
  parseRepoSpec
} from "@openagentsinc/shared/environments.ts"
import { parseOpenAgentsDeepLink } from "@openagentsinc/shared/mobile-notifications.ts"
import { APP_PERSONAL_TEAM_VALUE } from "../teamsProjectsState.ts"
import { persistAppEnvironmentPrefs } from "../environmentsState.ts"
import { isNarrowViewport } from "../helpers.ts"
import { postNativeMessage } from "../bridge.ts"
import { hasAnyActiveE2eeSession } from "../../services/E2eeSecurityClient.ts"
import {
  approveAppDesktopPairCodeCmd,
  clearAppLocalPairedHostCmd,
  deleteAppEnvironmentCmd,
  dispatchAppDesktopHostControlCmd,
  fetchAppEnvironmentsCmd,
  fetchAppHostControlAuditCmd,
  handoffAppSessionTargetCmd,
  mintAppDesktopTokenCmd,
  probeAppLocalHostCmd,
  renewAppDesktopHostGrantCmd,
  revokeAppDesktopHostCmd,
  saveAppEnvironmentCmd,
  scanAppPairQrCmd,
  setAppLocalPairedHostCmd,
  shareAppConnectCommandCmd
} from "../environmentCommands.ts"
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

  EnvMapChanged: ($, { map }) => $.evolve({ env: { ...$.model.env, map } }),

  EnvConnectCommandDismissed: ($) => $.evolve({ env: { ...$.model.env, connectCommand: null } }),

  EnvSelectedEnvironment: ($, { envId }) => {
    const nextId = envId.trim() || DEFAULT_ENV_ID
    const envName =
      $.model.env.environments.find((e) => e.id === nextId)?.name ?? "Cloud Sandbox"
    const switchingLiveChat =
      $.model.conversationId.length > 0 &&
      $.model.messages.length > 0 &&
      ($.model.env.activeTargetKind !== "cloud" ||
        $.model.env.activeEnvId !== nextId ||
        $.model.env.localPairedOrigin !== null)
    if (switchingLiveChat) {
      return $.evolve({
        env: {
          ...$.model.env,
          targetSheetOpen: false,
          handoffError: null,
          pendingTargetHandoff: {
            targetKind: "cloud" as const,
            envId: nextId,
            desktopHostId: null,
            label: envName,
            requiresPromoteConsent:
              $.model.env.localPairedOrigin !== null || hasAnyActiveE2eeSession()
          }
        }
      })
    }
    syncNativeEnvironmentTarget({
      activeEnvId: nextId,
      activeTargetKind: "cloud",
      activeDesktopHostId: null,
      activeDesktopCwd: null,
      localPairedOrigin: $.model.env.localPairedOrigin
    })
    return $.evolve({
      env: {
        ...$.model.env,
        activeEnvId: nextId,
        activeTargetKind: "cloud" as const,
        activeDesktopHostId: null,
        activeDesktopCwd: null,
        targetSheetOpen: false,
        error: null,
        notice: `Active environment set to ${envName}.`
      }
    })
  },

  EnvSelectedDesktopHost: ($, { hostId }) => {
    const cleanId = hostId.trim()
    if (!cleanId) return $.model
    const host = $.model.env.hosts.find((h) => h.id === cleanId)
    const hostLabel = host?.label ?? cleanId
    const switchingLiveChat =
      $.model.conversationId.length > 0 &&
      $.model.messages.length > 0 &&
      ($.model.env.activeTargetKind !== "desktop" || $.model.env.activeDesktopHostId !== cleanId)
    if (switchingLiveChat) {
      return $.evolve({
        env: {
          ...$.model.env,
          targetSheetOpen: false,
          handoffError: null,
          pendingTargetHandoff: {
            targetKind: "desktop" as const,
            envId: $.model.env.activeEnvId,
            desktopHostId: cleanId,
            label: hostLabel,
            requiresPromoteConsent: false
          }
        }
      })
    }
    const nextCwd =
      $.model.env.activeDesktopHostId === cleanId
        ? $.model.env.activeDesktopCwd
        : (host?.workspaceRoots[0] ?? null)
    syncNativeEnvironmentTarget({
      activeEnvId: $.model.env.activeEnvId,
      activeTargetKind: "desktop",
      activeDesktopHostId: cleanId,
      activeDesktopCwd: nextCwd,
      localPairedOrigin: $.model.env.localPairedOrigin
    })
    return $.evolve({
      env: {
        ...$.model.env,
        activeTargetKind: "desktop" as const,
        activeDesktopHostId: cleanId,
        activeDesktopCwd: nextCwd,
        targetSheetOpen: false,
        error: null,
        notice: `Cloud sessions will now execute on ${hostLabel}.`
      }
    })
  },

  EnvStartedCreate: ($) =>
    $.evolve({
      env: {
        ...$.model.env,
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
    },

  EnvSharedConnectCommand: ($) => {
    const command = $.model.env.connectCommand
    if (!command) return $.model
    return $.run(shareAppConnectCommandCmd.make({ text: command }))
  },

  EnvOpenedPairSheet: ($, { mode, code, localOrigin }) =>
    $.evolve({
      env: {
        ...$.model.env,
        pairSheetOpen: true,
        targetSheetOpen: false,
        pairMode: mode ?? $.model.env.pairMode,
        pairCodeInput: code !== undefined ? code : $.model.env.pairCodeInput,
        pairLocalOriginInput:
          localOrigin !== undefined ? localOrigin : $.model.env.pairLocalOriginInput,
        error: null,
        notice: null
      }
    }),

  EnvClosedPairSheet: ($) =>
    $.evolve({
      env: {
        ...$.model.env,
        pairSheetOpen: false,
        error: null
      }
    }),

  EnvPairDraftChanged: ($, { field, value }) => {
    const prev = $.model.env
    if (field === "mode") {
      return $.evolve({
        env: { ...prev, pairMode: value === "local" ? ("local" as const) : ("code" as const), error: null }
      })
    }
    if (field === "code") {
      return $.evolve({ env: { ...prev, pairCodeInput: value, error: null } })
    }
    if (field === "origin") {
      return $.evolve({ env: { ...prev, pairLocalOriginInput: value, error: null } })
    }
    return $.evolve({ env: { ...prev, pairLocalTokenInput: value, error: null } })
  },

  EnvSubmittedPairCode: ($) => {
    const digits = $.model.env.pairCodeInput.replace(/[^0-9]/g, "")
    if (digits.length !== 6) {
      return $.evolve({
        env: { ...$.model.env, error: "Enter a 6-digit code." }
      })
    }
    return $.evolve({
      env: { ...$.model.env, busy: true, error: null, notice: null }
    }).run(approveAppDesktopPairCodeCmd.make({ code: digits }))
  },

  EnvRequestedScanPairQr: ($) =>
    $.evolve({
      env: { ...$.model.env, busy: true, error: null, notice: null }
    }).run(scanAppPairQrCmd.make({})),

  EnvScanPairQrSettled: ($, { cancelled, error, ok, value }) => {
    if (!ok || !value) {
      return $.evolve({
        env: {
          ...$.model.env,
          busy: false,
          error: cancelled ? null : (error ?? "Could not scan QR code.")
        }
      })
    }
    const parsed = parseOpenAgentsDeepLink(value)
    if (parsed.kind === "pair") {
      if (parsed.code) {
        const digits = parsed.code.replace(/[^0-9]/g, "")
        if (digits.length === 6) {
          return $.evolve({
            env: {
              ...$.model.env,
              pairMode: "code" as const,
              pairCodeInput: digits,
              ...(parsed.localOrigin ? { pairLocalOriginInput: parsed.localOrigin } : {}),
              busy: true,
              error: null,
              notice: null
            }
          }).run(approveAppDesktopPairCodeCmd.make({ code: digits }))
        }
      }
      if (parsed.localOrigin) {
        return $.evolve({
          env: {
            ...$.model.env,
            pairMode: "local" as const,
            pairLocalOriginInput: parsed.localOrigin,
            busy: true,
            error: null,
            notice: null
          }
        }).run(
          setAppLocalPairedHostCmd.make({
            origin: parsed.localOrigin,
            ...($.model.env.pairLocalTokenInput.trim()
              ? { pairingToken: $.model.env.pairLocalTokenInput.trim() }
              : {})
          })
        )
      }
    }
    const rawDigits = value.replace(/[^0-9]/g, "")
    if (rawDigits.length === 6 && !value.includes("://")) {
      return $.evolve({
        env: {
          ...$.model.env,
          pairMode: "code" as const,
          pairCodeInput: rawDigits,
          busy: true,
          error: null,
          notice: null
        }
      }).run(approveAppDesktopPairCodeCmd.make({ code: rawDigits }))
    }
    if (/^https?:\/\//i.test(value)) {
      return $.evolve({
        env: {
          ...$.model.env,
          pairMode: "local" as const,
          pairLocalOriginInput: value,
          busy: true,
          error: null,
          notice: null
        }
      }).run(
        setAppLocalPairedHostCmd.make({
          origin: value,
          ...($.model.env.pairLocalTokenInput.trim()
            ? { pairingToken: $.model.env.pairLocalTokenInput.trim() }
            : {})
        })
      )
    }
    return $.evolve({
      env: {
        ...$.model.env,
        busy: false,
        error: "Unsupported QR code."
      }
    })
  },

  EnvPairCodeSettled: ($, { error, notice, ok }) => {
    if (!ok) {
      return $.evolve({
        env: { ...$.model.env, busy: false, error: error ?? "Pairing failed.", notice: null }
      })
    }
    return $.evolve({
      env: {
        ...$.model.env,
        busy: false,
        loading: true,
        pairSheetOpen: false,
        pairCodeInput: "",
        error: null,
        notice
      }
    }).run(fetchAppEnvironmentsCmd.make({}))
  },

  EnvSubmittedLocalPair: ($) => {
    const origin = $.model.env.pairLocalOriginInput.trim()
    if (!origin) {
      return $.evolve({
        env: { ...$.model.env, error: "Enter host address." }
      })
    }
    const token = $.model.env.pairLocalTokenInput.trim()
    return $.evolve({
      env: { ...$.model.env, busy: true, error: null, notice: null }
    }).run(
      setAppLocalPairedHostCmd.make({
        origin,
        ...(token.length > 0 ? { pairingToken: token } : {})
      })
    )
  },

  EnvLocalPairSettled: ($, { error, ok, origin }) => {
    if (!ok || !origin) {
      return $.evolve({
        env: { ...$.model.env, busy: false, error: error ?? "Could not pair host.", notice: null }
      })
    }
    syncNativeEnvironmentTarget({
      activeEnvId: $.model.env.activeEnvId,
      activeTargetKind: "desktop",
      activeDesktopHostId: $.model.env.activeDesktopHostId,
      localPairedOrigin: origin
    })
    return $.evolve({
      env: {
        ...$.model.env,
        busy: false,
        pairSheetOpen: false,
        pairLocalOriginInput: origin,
        pairLocalTokenInput: "",
        localPairedOrigin: origin,
        localPairedReachable: true,
        error: null,
        notice: "Paired local host."
      }
    }).run(probeAppLocalHostCmd.make({ origin }))
  },

  EnvClearedLocalPair: ($) => {
    syncNativeEnvironmentTarget({
      activeEnvId: $.model.env.activeEnvId,
      activeTargetKind: $.model.env.activeTargetKind,
      activeDesktopHostId: $.model.env.activeDesktopHostId,
      localPairedOrigin: null
    })
    return $.evolve({
      env: {
        ...$.model.env,
        localPairedOrigin: null,
        localPairedReachable: null,
        pairSheetOpen: false,
        notice: "Local host unpaired."
      }
    }).run(clearAppLocalPairedHostCmd.make({}))
  },

  EnvOpenedTargetSheet: ($) =>
    $.evolve({
      env: { ...$.model.env, targetSheetOpen: true }
    }),

  EnvClosedTargetSheet: ($) =>
    $.evolve({
      env: { ...$.model.env, targetSheetOpen: false }
    }),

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
  },

  EnvSelectedDesktopCwd: ($, { cwd, hostId }) => {
    const cleanHost = hostId.trim()
    const cleanCwd = cwd.trim()
    if (!cleanHost || !cleanCwd) return $.model
    syncNativeEnvironmentTarget({
      activeEnvId: $.model.env.activeEnvId,
      activeTargetKind: "desktop",
      activeDesktopHostId: cleanHost,
      activeDesktopCwd: cleanCwd,
      localPairedOrigin: $.model.env.localPairedOrigin
    })
    return $.evolve({
      env: {
        ...$.model.env,
        activeTargetKind: "desktop" as const,
        activeDesktopHostId: cleanHost,
        activeDesktopCwd: cleanCwd,
        error: null,
        notice: `Workspace folder set to ${cleanCwd}.`
      }
    })
  },

  EnvOpenedManageHost: ($, { hostId }) =>
    $.evolve({
      env: {
        ...$.model.env,
        manageHostId: hostId,
        manageAudit: [],
        manageBusy: false,
        error: null
      }
    }).run(fetchAppHostControlAuditCmd.make({ hostId })),

  EnvClosedManageHost: ($) =>
    $.evolve({
      env: { ...$.model.env, manageHostId: null, manageBusy: false }
    }),

  EnvHostAuditLoaded: ($, { entries, hostId }) => {
    if ($.model.env.manageHostId !== hostId) return $.model
    return $.evolve({
      env: { ...$.model.env, manageAudit: [...entries] }
    })
  },

  EnvRequestedRenewGrant: ($, { hostId }) =>
    $.evolve({
      env: { ...$.model.env, manageBusy: true, error: null, notice: null }
    }).run(renewAppDesktopHostGrantCmd.make({ hostId })),

  EnvRequestedHostControl: ($, { action, hostId }) =>
    $.evolve({
      env: { ...$.model.env, manageBusy: true, error: null, notice: null }
    }).run(dispatchAppDesktopHostControlCmd.make({ hostId, action })),

  EnvHostManageActionSettled: ($, { error, notice, ok }) => {
    if (!ok) {
      return $.evolve({
        env: { ...$.model.env, manageBusy: false, error: error ?? "Action failed.", notice: null }
      })
    }
    const hostId = $.model.env.manageHostId
    const base = $.evolve({
      env: { ...$.model.env, manageBusy: false, loading: true, error: null, notice }
    })
    return hostId
      ? base.run(fetchAppHostControlAuditCmd.make({ hostId }))
      : base.run(fetchAppEnvironmentsCmd.make({}))
  },

  EnvConfirmedTargetHandoff: ($, { mode }) => {
    const pending = $.model.env.pendingTargetHandoff
    if (!pending) return $.model
    const host = pending.desktopHostId
      ? $.model.env.hosts.find((h) => h.id === pending.desktopHostId)
      : undefined
    const nextCwd =
      pending.targetKind === "desktop"
        ? ($.model.env.activeDesktopHostId === pending.desktopHostId
            ? $.model.env.activeDesktopCwd
            : (host?.workspaceRoots[0] ?? null))
        : null
    const nextLocalOrigin = pending.requiresPromoteConsent ? null : $.model.env.localPairedOrigin
    syncNativeEnvironmentTarget({
      activeEnvId: pending.envId,
      activeTargetKind: pending.targetKind,
      activeDesktopHostId: pending.desktopHostId,
      activeDesktopCwd: nextCwd,
      localPairedOrigin: nextLocalOrigin
    })
    if (mode === "future_chats") {
      return $.evolve({
        env: {
          ...$.model.env,
          activeEnvId: pending.envId,
          activeTargetKind: pending.targetKind,
          activeDesktopHostId: pending.desktopHostId,
          activeDesktopCwd: nextCwd,
          localPairedOrigin: nextLocalOrigin,
          pendingTargetHandoff: null,
          handoffBusy: false,
          handoffError: null,
          notice: `New chats will use ${pending.label}.`
        }
      })
    }
    return $.evolve({
      env: {
        ...$.model.env,
        activeEnvId: pending.envId,
        activeTargetKind: pending.targetKind,
        activeDesktopHostId: pending.desktopHostId,
        activeDesktopCwd: nextCwd,
        localPairedOrigin: nextLocalOrigin,
        handoffBusy: true,
        handoffError: null
      }
    }).run(
      handoffAppSessionTargetCmd.make({
        sessionId: $.model.conversationId,
        target: pending.targetKind,
        ...(pending.desktopHostId ? { desktopHostId: pending.desktopHostId } : {}),
        requiresPromoteConsent: pending.requiresPromoteConsent
      })
    )
  },

  EnvDismissedTargetHandoff: ($) =>
    $.evolve({
      env: { ...$.model.env, pendingTargetHandoff: null, handoffBusy: false, handoffError: null }
    }),

  EnvTargetHandoffSettled: ($, { error, notice, ok }) =>
    $.evolve({
      env: {
        ...$.model.env,
        handoffBusy: false,
        pendingTargetHandoff: ok ? null : $.model.env.pendingTargetHandoff,
        handoffError: ok ? null : (error ?? "Target handoff failed."),
        notice: ok ? (notice ?? "Chat handed off.") : null
      }
    })
})
