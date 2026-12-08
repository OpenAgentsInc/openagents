import { Html } from "effect/ui/html"
import { formatAppVersionLabel } from "@openagentsinc/shared/app-update.ts"
import {
  formatCreditExpiryRemaining,
  formatUsdCredits
} from "@openagentsinc/shared/credits.ts"
import { Button } from "@openagentsinc/ui/primitives"
import { Select } from "@openagentsinc/ui/primitives"
import { Switch } from "@openagentsinc/ui/primitives"
import {
  SettingsNote,
  SettingsRow,
  SettingsSection,
  SettingsShell
} from "@openagentsinc/ui/workbench"
import { isDevWalletUiEnabled } from "@openagentsinc/shared/workspace-flags.ts"
import { DevWalletSettingsPanel } from "../../components/DevWalletSettingsPanel.ts"
import { TailnetInferenceSharingCard } from "../../components/TailnetInferenceSharingCard.ts"
import {
  AccountRow,
  CreditsRow,
  GitHubRow,
  LinkRow,
  SETTINGS_SECTIONS,
  type SettingsSectionId
} from "../../settings/settingsSections.ts"
import { type AppModel, DEFAULT_APP_MODELS } from "../schemas.ts"
import {
  isAgentQModel,
  isFireworksModel,
  isLocalPsionicModel,
  isPsionicErgoLocalModel,
  isPsionicErgoModel,
  isPsionicQwen4Model,
  isSubqModel
} from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import {
  isElectronLocalModelHost,
  readBakedBuildVersionLabel,
  readNativeInitVersionLabel
} from "../bridge.ts"
import { renderProvidersSection } from "./providerSettingsView.ts"
import { renderLocalModelsSettingsCard } from "./localModelsView.ts"
import { selectSwarmMonitorHosts } from "./swarmReadOnlyView.ts"

/** The sections the app pane has data for, in the shared order. */
const APP_PANE_SECTIONS: ReadonlyArray<SettingsSectionId> = ["general", "models", "accounts", "usage"]

/**
 * Settings in the app shell (desktop, phone, embedded web). It renders the
 * shared section list through `SettingsShell` in the stacked layout.
 */
export const renderAppSettingsPane = (
  h: Html.H<AppMsg>,
  model: AppModel,
  opts: {
    readonly accountLabel: string
    readonly accountEmail: string | null
    readonly accountInitials: string
  }
) => {
  const isLocalOnly = model.authState === "local_only"
  const activeModelIsLocal = isLocalPsionicModel(model.selectedModel)
  const activeModelIsQwen4 = isPsionicQwen4Model(model.selectedModel)
  const activeModelIsErgo = isPsionicErgoModel(model.selectedModel)
  const activeModelIsErgoLocal = isPsionicErgoLocalModel(model.selectedModel)
  const activeModelIsSubq = isSubqModel(model.selectedModel)
  const activeModelIsFireworks = isFireworksModel(model.selectedModel)
  const activeModelIsPsionic =
    activeModelIsLocal || activeModelIsQwen4 || activeModelIsErgo || activeModelIsErgoLocal
  const activeModelBypassesCloudCredits =
    activeModelIsPsionic || activeModelIsSubq || activeModelIsFireworks
  const desktopHost = isElectronLocalModelHost()
  const showLocalModelsCard = desktopHost && model.localModel !== null
  const showProvidersSection = desktopHost
  const credits = model.credits
  // Credits are USD. A model that does not spend them says where it runs.
  const creditsSource = activeModelIsSubq
    ? "SubQ key"
    : activeModelIsFireworks
      ? "Fireworks key"
      : activeModelIsErgo || activeModelIsErgoLocal
        ? "Ergo"
        : activeModelBypassesCloudCredits || isLocalOnly
          ? "Local"
          : null
  const hasBalance = !isLocalOnly && credits.loaded && credits.balanceUsdMicros > 0
  const creditsAmount =
    creditsSource !== null
      ? hasBalance
        ? formatUsdCredits(credits.balanceUsdMicros)
        : "$0.00"
      : credits.loaded
        ? formatUsdCredits(credits.balanceUsdMicros)
        : "—"
  const expiryHint =
    hasBalance && credits.nearestExpiryMs !== null
      ? formatCreditExpiryRemaining(credits.nearestExpiryMs)
      : null
  const creditsDetail = creditsSource ?? expiryHint ?? undefined

  const rawModelItems = model.availableModels.length > 0
    ? model.availableModels
    : DEFAULT_APP_MODELS
  const ensuredModelItems = rawModelItems.some((m) => isAgentQModel(m.id))
    ? rawModelItems
    : [DEFAULT_APP_MODELS[0]!, ...rawModelItems]
  const modelItems = ensuredModelItems.map((m) => ({
    value: m.id,
    label: m.name,
    ...(!isAgentQModel(m.id) ? { disabled: true } : {})
  }))

  const activeHost =
    model.env.activeTargetKind === "desktop" && model.env.activeDesktopHostId
      ? (model.env.hosts.find((host) => host.id === model.env.activeDesktopHostId) ?? null)
      : null
  const activeEnvironment =
    model.env.environments.find((item) => item.id === model.env.activeEnvId) ??
    model.env.environments[0] ??
    null
  const environmentValue = activeHost?.label ?? activeEnvironment?.name
  const activeTeams = model.tp.teams.filter((team) => team.status !== "archived").length

  const swarmRow = (() => {
    if (isLocalOnly || desktopHost) return null
    const swarmHosts = selectSwarmMonitorHosts(model.env.hosts)
    if (swarmHosts.length === 0) return null
    return LinkRow(h, {
      key: "settings-row-swarm",
      icon: "globe",
      label: "Swarm",
      value: swarmHosts.length === 1 ? swarmHosts[0]!.label : `${swarmHosts.length} hosts`,
      onOpen: AppMsg.SwarmOpenedView({}),
      hint: { id: "app-settings-hint-swarm", sentence: "Watch model downloads on your machines." },
      testId: "app-settings-swarm-readonly",
      openTestId: "app-settings-swarm-readonly-btn"
    })
  })()

  const aboutRow = (() => {
    const versionLabel =
      model.appVersion ??
      (model.updateState !== null
        ? formatAppVersionLabel({
            version: model.updateState.currentVersion,
            channel: model.updateState.channel,
            commit: model.updateState.currentCommit
          })
        : null) ??
      readNativeInitVersionLabel() ??
      readBakedBuildVersionLabel() ??
      "OpenAgents"
    const upd = model.updateState
    const canApply = upd !== null && upd.status === "available" && upd.canAutoApply
    const value =
      upd === null
        ? versionLabel
        : upd.status === "available"
          ? `${versionLabel} → ${upd.latestVersion || upd.latestCommit.slice(0, 7)}`
          : upd.status === "updating"
            ? upd.detail || versionLabel
            : versionLabel
    return {
      row: SettingsRow(h, {
        key: "settings-row-about",
        ring:
          upd === null
            ? { size: 12 }
            : upd.status === "checking" || upd.status === "updating"
              ? { state: "working", size: 12 }
              : upd.status === "available"
                ? { state: "semantic", tone: "warn", size: 12 }
                : upd.status === "up_to_date"
                  ? { state: "semantic", tone: "ok", size: 12 }
                  : upd.status === "error"
                    ? { state: "semantic", tone: "alert", size: 12 }
                    : { size: 12 },
        pair: { primary: "Version", muted: value },
        testId: "app-settings-about",
        control: canApply
          ? Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              attrs: { "data-testid": "app-settings-update-apply-btn" },
              onClick: AppMsg.RequestedApplyUpdate(),
              children: upd.autoApplyMode === "external_store" ? "Open TestFlight" : "Update"
            })
          : Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              disabled: upd?.status === "checking" || upd?.status === "updating",
              attrs: { "data-testid": "app-settings-check-update-btn" },
              onClick: AppMsg.RequestedCheckForUpdate(),
              children: "Check"
            })
      }),
      error:
        upd !== null && upd.status === "error"
          ? SettingsNote(h, {
              text: upd.detail || "Update check failed.",
              tone: "alert",
              testId: "app-settings-update-error"
            })
          : null
    }
  })()

  const providerCards = [
    // Local models: desktop only.
    // Sharing is the group's last row.
    showLocalModelsCard && model.localModel !== null
      ? renderLocalModelsSettingsCard(h, model, model.localModel, {
          afterRows: TailnetInferenceSharingCard(h, {
            key: "app-settings-tailnet-inference-sharing",
            props: { embedded: true }
          })
        })
      : null,

    // Providers: one row each, the rest in each row's Advanced fold. Desktop only.
    showProvidersSection ? renderProvidersSection(h, model) : null
  ]

  const body = (id: SettingsSectionId) => {
    switch (id) {
      case "general":
        return SettingsSection(h, {
          title: "General",
          testId: "app-settings-general",
          rows: [
            AccountRow(h, {
              label: opts.accountLabel,
              email: opts.accountEmail,
              signedIn: !isLocalOnly,
              onSignIn: AppMsg.RequestedSignInFromLocalOnly(),
              onSignOut: AppMsg.RequestedLogout(),
              signInTestId: "app-settings-signin-btn",
              signOutTestId: "app-settings-signout"
            }),
            LinkRow(h, {
              key: "settings-row-environments",
              icon: "git-branch",
              label: "Environments",
              ...(environmentValue !== undefined ? { value: environmentValue } : {}),
              onOpen: AppMsg.EnvOpenedEnvironments(),
              hint: {
                id: "app-settings-hint-environments",
                sentence: "Sandboxes and machines your agents run on."
              },
              testId: "app-settings-environments",
              openTestId: "app-settings-environments-btn"
            }),
            swarmRow,
            !isLocalOnly
              ? LinkRow(h, {
                  key: "settings-row-teams",
                  icon: "users",
                  label: "Teams",
                  ...(activeTeams > 0 ? { value: String(activeTeams) } : {}),
                  onOpen: AppMsg.TpOpenedTeams(),
                  hint: {
                    id: "app-settings-hint-teams",
                    sentence: "Share projects and agents with other people."
                  },
                  testId: "app-settings-teams",
                  openTestId: "app-settings-teams-btn"
                })
              : null,
            SettingsRow(h, {
              key: "settings-row-approvals",
              icon: "shield",
              label: "Ask before tools",
              hint: {
                id: "app-settings-hint-approvals",
                name: "Approvals",
                sentence: "Ask before running commands or editing files."
              },
              control: Switch(h, {
                checked: model.interactiveApprovals,
                ariaLabel: "Ask before tools",
                testId: "app-settings-approvals-switch",
                onCheckedChange: (checked) => AppMsg.SettingsToggledApprovals({ enabled: checked })
              })
            }),
            aboutRow.row
          ],
          after: [aboutRow.error]
        })
      case "models":
        return [
          SettingsSection(h, {
            title: "Models",
            testId: "app-settings-models",
            rows: [
              SettingsRow(h, {
                key: "settings-row-model",
                icon: "layers",
                label: "Model",
                hint: { id: "app-settings-hint-model", sentence: "The model new threads start with." },
                control: Select(h, {
                  key: "app-settings-model-select",
                  props: {
                    value: model.selectedModel,
                    items: modelItems,
                    size: "sm",
                    variant: "outline",
                    ariaLabel: "Model",
                    testId: "app-settings-model-select"
                  },
                  onEmit: {
                    Picked: ({ value }) => AppMsg.SettingsSelectedModel({ model: value })
                  }
                })
              })
            ]
          }),
          ...providerCards
        ]
      case "accounts":
        return isLocalOnly
          ? null
          : SettingsSection(h, {
              title: "Accounts",
              testId: "app-settings-accounts",
              rows: [
                GitHubRow(h, {
                  connected: credits.githubConnected,
                  login: credits.githubLogin,
                  busy: model.creditsBusy,
                  onConnect: AppMsg.CreditsClickedConnectGitHub(),
                  hintId: "app-settings-hint-github",
                  testId: "app-settings-github",
                  valueTestId: "app-settings-github-badge",
                  connectTestId: "app-settings-github-btn"
                })
              ],
              after: [
                model.creditsError !== null
                  ? SettingsNote(h, {
                      text: model.creditsError,
                      tone: "alert",
                      testId: "app-settings-github-error"
                    })
                  : model.creditsInfo !== null
                    ? SettingsNote(h, {
                        text: model.creditsInfo,
                        testId: "app-settings-github-info"
                      })
                    : null
              ]
            })
      case "usage":
        return SettingsSection(h, {
          title: "Usage",
          testId: "app-settings-usage",
          rows: [
            CreditsRow(h, {
              amount: creditsAmount,
              ...(creditsDetail !== undefined ? { detail: creditsDetail } : {}),
              amountTestId: "app-settings-credits-amount",
              ...(!isLocalOnly
                ? {
                    onRefresh: AppMsg.CreditsClickedRefresh(),
                    refreshTestId: "app-settings-credits-refresh"
                  }
                : {})
            })
          ],
          ...(isDevWalletUiEnabled()
            ? {
                after: [
                  DevWalletSettingsPanel(h, {
                    key: "app-dev-wallet-settings",
                    props: {}
                  })
                ]
              }
            : {})
        })
      default:
        return null
    }
  }

  return SettingsShell(h, {
    layout: "stack",
    // The window header already says Settings.
    titled: false,
    sections: SETTINGS_SECTIONS.filter((section) => APP_PANE_SECTIONS.includes(section.id)),
    body: (section) => body(section.id as SettingsSectionId),
    testId: "app-settings-view"
  }).key("app-settings-view")
}
