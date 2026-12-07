import { Html } from "effect/ui/html"
import { formatAppVersionLabel } from "@openagentsinc/shared/app-update.ts"
import {
  formatCreditExpiryRemaining,
  formatUsdCredits,
  STARTER_CREDIT_DOLLARS
} from "@openagentsinc/shared/credits.ts"
import { Badge } from "@openagentsinc/ui/primitives"
import { Button } from "@openagentsinc/ui/primitives"
import { Input } from "@openagentsinc/ui/primitives"
import { Select } from "@openagentsinc/ui/primitives"
import { Switch } from "@openagentsinc/ui/primitives"
import {
  SettingsNote,
  SettingsProviderEndpointCard,
  SettingsRow,
  SettingsSection,
  SettingsShell
} from "@openagentsinc/ui/workbench"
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
  DEFAULT_ERGO_URL_PLACEHOLDER,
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
import {
  renderAntigravitySettingsCard,
  renderCentralizedMcpSettingsCard
} from "./antigravityAndMcpSettingsView.ts"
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
  const showErgoServerCard = desktopHost
  const showSubqCard = desktopHost
  const showFireworksCard = desktopHost
  const showExternalDelegatesCard = desktopHost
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
  const canClaim =
    !isLocalOnly &&
    !activeModelBypassesCloudCredits &&
    credits.loaded &&
    !credits.starterClaimed &&
    !credits.starterCapReached &&
    credits.balanceUsdMicros <= 0
  const expiryHint =
    hasBalance && credits.nearestExpiryMs !== null
      ? formatCreditExpiryRemaining(credits.nearestExpiryMs)
      : null
  const creditsDetail = creditsSource ?? expiryHint ?? undefined

  const modelItems = (model.availableModels.length > 0
    ? model.availableModels
    : DEFAULT_APP_MODELS
  ).map((m) => ({
    value: m.id,
    label: m.name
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
              variant: "outline",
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
    showLocalModelsCard && model.localModel !== null
      ? renderLocalModelsSettingsCard(h, model, model.localModel)
      : null,

    showLocalModelsCard
      ? TailnetInferenceSharingCard(h, {
          key: "app-settings-tailnet-inference-sharing",
          props: {}
        })
      : null,

    // 3b-i. Fireworks AI (DeepSeek V4.1 Flash Ultra-fast) — Electron-only
    showFireworksCard
      ? (() => {
          const fw = model.fireworksStatus
          const statusBadge: {
            readonly label: string
            readonly color: "secondary" | "success" | "warning" | "danger" | "info"
          } = model.fireworksActionBusy
            ? { label: "Checking…", color: "info" }
            : fw?.reachable
              ? { label: "Connected", color: "success" }
              : fw?.hasApiKey
                ? { label: fw.error ? "Auth Error" : "Saved", color: "warning" }
                : { label: "Not configured", color: "secondary" }
          const connectedMetaParts: Array<string> = []
          if (fw?.reachable) {
            connectedMetaParts.push(fw.wireModel)
            if (fw.maxCtx) {
              const mCtx = fw.maxCtx / 1_048_576
              connectedMetaParts.push(
                mCtx >= 1 ? `${Number.isInteger(mCtx) ? mCtx : mCtx.toFixed(1)}M ctx` : `${Math.round(fw.maxCtx / 1024)}K ctx`
              )
            }
            if (fw.latencyMs !== null) connectedMetaParts.push(`${fw.latencyMs}ms`)
            if (fw.keySource === "env") connectedMetaParts.push("via FIREWORKS_API_KEY")
            else if (fw.keySource === "opencode_auth") connectedMetaParts.push("via OpenCode auth")
          }
          const errLine = model.fireworksError ?? fw?.error ?? null
          return SettingsProviderEndpointCard(h, {
            cardKey: "app-settings-fireworks",
            testId: "app-settings-fireworks",
            title: "Fireworks AI (DeepSeek V4.1 Flash Ultra-fast)",
            description:
              "Stream DeepSeek V4.1 Flash 1017 Ultra-fast (1M ctx) directly through Fireworks AI using your API key.",
            statusLabel: statusBadge.label,
            statusColor: statusBadge.color,
            statusBadgeTestId: "app-fireworks-status-badge",
            inputValue: model.fireworksApiKeyDraft,
            inputPlaceholder: fw?.hasApiKey
              ? "API key saved — paste a new key to replace"
              : "fw_...",
            inputType: "password",
            inputAriaLabel: "Fireworks AI API key",
            inputTestId: "app-fireworks-key-input",
            onInput: (value) => AppMsg.FireworksApiKeyDraftChanged({ value }),
            saveLabel: model.fireworksActionBusy ? "Testing…" : "Save & Test",
            saveDisabled:
              model.fireworksActionBusy || model.fireworksApiKeyDraft.trim().length === 0,
            saveTestId: "app-fireworks-save-btn",
            onSave: AppMsg.FireworksClickedSaveAndTest(),
            testLabel: "Test",
            testDisabled: model.fireworksActionBusy || !fw?.hasApiKey,
            testTestId: "app-fireworks-test-btn",
            onTest: AppMsg.FireworksClickedTest(),
            showClear: fw?.keySource === "desktop_secret",
            clearDisabled: model.fireworksActionBusy,
            clearTestId: "app-fireworks-clear-btn",
            onClear: AppMsg.FireworksClickedClearApiKey(),
            metaText:
              connectedMetaParts.length > 0
                ? `Ready: ${connectedMetaParts.join(" · ")}`
                : null,
            metaTestId: "app-fireworks-meta",
            errorText: errLine,
            errorTestId: "app-fireworks-error"
          })
        })()
      : null,

    // 3b-ii. Amazon Ergo 1.1T (Psionic GPU/TPU Server) — Electron-only
    showErgoServerCard
      ? (() => {
          const es = model.ergoStatus
          const statusBadge: {
            readonly label: string
            readonly color: "secondary" | "success" | "warning" | "danger" | "info"
          } = model.ergoActionBusy
            ? { label: "Checking…", color: "info" }
            : es?.reachable
              ? { label: "Connected", color: "success" }
              : es?.configured
                ? { label: "Offline", color: "warning" }
                : { label: "Not configured", color: "secondary" }
          const connectedMetaParts: Array<string> = []
          if (es?.reachable) {
            if (es.gpus) connectedMetaParts.push(`${es.gpus}× GPU`)
            if (es.backend) connectedMetaParts.push(es.backend)
            if (es.specK) connectedMetaParts.push(`DSpark K=${es.specK}`)
            if (es.maxCtx) connectedMetaParts.push(`${Math.round(es.maxCtx / 1024)}K ctx`)
            if (es.latencyMs !== null) connectedMetaParts.push(`${es.latencyMs}ms`)
          }
          const errLine = model.ergoError ?? es?.error ?? null
          return SettingsProviderEndpointCard(h, {
            cardKey: "app-settings-ergo-server",
            testId: "app-settings-ergo-server",
            title: "Amazon Ergo 1.1T (Psionic Server)",
            description:
              "Connect OpenAgents Desktop to a running psionic-ergo-tp16-dspark --serve endpoint (SSH tunnel or remote URL).",
            statusLabel: statusBadge.label,
            statusColor: statusBadge.color,
            statusBadgeTestId: "app-ergo-status-badge",
            inputValue: model.ergoUrlDraft,
            inputPlaceholder: DEFAULT_ERGO_URL_PLACEHOLDER,
            inputType: "url",
            inputAriaLabel: "Psionic Ergo server URL",
            inputTestId: "app-ergo-url-input",
            onInput: (value) => AppMsg.ErgoUrlDraftChanged({ value }),
            saveLabel: model.ergoActionBusy ? "Testing…" : "Save & Test",
            saveDisabled: model.ergoActionBusy,
            saveTestId: "app-ergo-save-btn",
            onSave: AppMsg.ErgoClickedSaveAndTest(),
            testLabel: "Ping",
            testDisabled: model.ergoActionBusy || !es?.configured,
            testTestId: "app-ergo-test-btn",
            onTest: AppMsg.ErgoClickedTest(),
            metaText:
              connectedMetaParts.length > 0
                ? `Ready: ${connectedMetaParts.join(" · ")}`
                : null,
            metaTestId: "app-ergo-meta",
            errorText: errLine,
            errorTestId: "app-ergo-error"
          })
        })()
      : null,

    // 3b-iii. SubQ Savant (4M Context · BYOK) — Electron-only
    showSubqCard
      ? (() => {
          const sq = model.subqStatus
          const statusBadge: {
            readonly label: string
            readonly color: "secondary" | "success" | "warning" | "danger" | "info"
          } = model.subqActionBusy
            ? { label: "Checking…", color: "info" }
            : sq?.reachable
              ? { label: "Connected", color: "success" }
              : sq?.configured
                ? { label: "API Key Set", color: "info" }
                : { label: "Not configured", color: "secondary" }
          const metaParts: Array<string> = []
          if (sq?.reachable) {
            metaParts.push(sq.model)
            metaParts.push("4M ctx")
            if (sq.latencyMs !== null) metaParts.push(`${sq.latencyMs}ms`)
          }
          const errLine = model.subqError ?? sq?.error ?? null
          return SettingsProviderEndpointCard(h, {
            cardKey: "app-settings-subq",
            testId: "app-settings-subq",
            title: "SubQ Savant (4M Context · BYOK)",
            description:
              "Connect OpenAgents Desktop directly to SubQ Savant (https://api.subq.ai/v1) using your SubQ API key.",
            statusLabel: statusBadge.label,
            statusColor: statusBadge.color,
            statusBadgeTestId: "app-subq-status-badge",
            inputValue: model.subqApiKeyDraft,
            inputPlaceholder: sq?.configured
              ? "SubQ API key saved (enter new key to replace)"
              : "Enter SubQ API key (sk-proj-...)",
            inputType: "password",
            inputAriaLabel: "SubQ API key",
            inputTestId: "app-subq-apikey-input",
            onInput: (value) => AppMsg.SubqApiKeyDraftChanged({ value }),
            saveLabel: model.subqActionBusy ? "Testing…" : "Save & Test",
            saveDisabled:
              model.subqActionBusy || model.subqApiKeyDraft.trim().length === 0,
            saveTestId: "app-subq-save-btn",
            onSave: AppMsg.SubqClickedSaveAndTest(),
            testLabel: "Test",
            testDisabled: model.subqActionBusy || !sq?.configured,
            testTestId: "app-subq-test-btn",
            onTest: AppMsg.SubqClickedTest(),
            showClear: Boolean(sq?.configured),
            clearDisabled: model.subqActionBusy,
            clearTestId: "app-subq-clear-btn",
            onClear: AppMsg.SubqClickedClearKey(),
            metaText: metaParts.length > 0 ? `Ready: ${metaParts.join(" · ")}` : null,
            metaTestId: "app-subq-meta",
            errorText: errLine,
            errorTestId: "app-subq-error"
          })
        })()
      : null,

    // 3c. External Delegates (Claude Code via Agent SDK) — Electron-only, opt-in
    showExternalDelegatesCard
      ? (() => {
          const cd = model.claudeDelegateStatus
          const enabled = cd?.enabled === true
          const authMode = cd?.authMode ?? "local_cli"
          const statusBadge: {
            readonly label: string
            readonly color: "secondary" | "success" | "warning" | "danger" | "info"
          } = model.claudeDelegateActionBusy
            ? { label: "Checking…", color: "info" }
            : !enabled
              ? { label: "Disabled", color: "secondary" }
              : cd?.ready
                ? { label: "Ready", color: "success" }
                : { label: cd?.binaryPath ? "Needs setup" : "CLI missing", color: "warning" }
          const metaParts: Array<string> = []
          if (cd?.binaryPath) metaParts.push(cd.binaryPath)
          if (cd?.detectedVersion) metaParts.push(`v${cd.detectedVersion}`)
          if (cd?.activeRuns && cd.activeRuns > 0) {
            metaParts.push(`${cd.activeRuns} active`)
          }
          const errLine = model.claudeDelegateError ?? cd?.error ?? null
          return h.section
            .key("app-settings-claude-delegate")
            .class("oa-app-local-card")
            .attrs({ "data-testid": "app-settings-claude-delegate" })
            .children(
              h.div.class("oa-app-local-header").children(
                h.div.class("flex flex-col gap-0.5 min-w-0").children(
                  h.div.class("flex items-center gap-2").children(
                    h.h3
                      .class("text-sm font-semibold text-primary")
                      .children("External Delegates — Claude Code (Agent SDK)"),
                    Badge(h, {
                      color: statusBadge.color,
                      variant: "soft",
                      size: "sm",
                      pill: true,
                      attrs: { "data-testid": "app-claude-delegate-status-badge" },
                      children: statusBadge.label
                    })
                  ),
                  h.p
                    .class("text-xs text-secondary")
                    .children(
                      "Opt-in local delegation via your installed `claude` CLI using the Claude Agent SDK. Invocable by OpenAgents (`delegate_claude`) or directly via `/claude` and `@claude`."
                    )
                ),
                Switch(h, {
                  checked: enabled,
                  disabled: model.claudeDelegateActionBusy,
                  ariaLabel: "Enable Claude Code delegate",
                  testId: "app-claude-delegate-enable-switch",
                  onCheckedChange: (checked) =>
                    AppMsg.ClaudeDelegateToggledEnabled({ enabled: checked })
                })
              ),
              h.div.class("flex flex-col gap-2 pt-1").children(
                h.div.class("flex flex-wrap items-center gap-2").children(
                  h.span.class("text-xs text-secondary").children("Auth:"),
                  Button(h, {
                    color: authMode === "local_cli" ? "primary" : "secondary",
                    variant: authMode === "local_cli" ? "solid" : "outline",
                    size: "xs",
                    disabled: model.claudeDelegateActionBusy,
                    attrs: { "data-testid": "app-claude-delegate-auth-local" },
                    onClick: AppMsg.ClaudeDelegateAuthModeSelected({ authMode: "local_cli" }),
                    children: "Local CLI login"
                  }),
                  Button(h, {
                    color: authMode === "api_key" ? "primary" : "secondary",
                    variant: authMode === "api_key" ? "solid" : "outline",
                    size: "xs",
                    disabled: model.claudeDelegateActionBusy,
                    attrs: { "data-testid": "app-claude-delegate-auth-apikey" },
                    onClick: AppMsg.ClaudeDelegateAuthModeSelected({ authMode: "api_key" }),
                    children: "API Key"
                  }),
                  h.span.class("text-xs text-secondary pl-2").children("Permissions:"),
                  ...(
                    [
                      ["default", "Ask"],
                      ["acceptEdits", "Accept edits"],
                      ["plan", "Plan only"]
                    ] as const
                  ).map(([mode, label]) =>
                    Button(h, {
                      key: `cd-perm-${mode}`,
                      color: model.claudeDelegatePermissionMode === mode ? "primary" : "secondary",
                      variant: model.claudeDelegatePermissionMode === mode ? "solid" : "outline",
                      size: "xs",
                      disabled: model.claudeDelegateActionBusy,
                      attrs: { "data-testid": `app-claude-delegate-perm-${mode}` },
                      onClick: AppMsg.ClaudeDelegatePermissionModeSelected({
                        permissionMode: mode
                      }),
                      children: label
                    })
                  )
                ),
                authMode === "api_key"
                  ? h.div.class("flex items-center gap-2").children(
                      h.div.class("flex-1 min-w-0").children(
                        Input(h, {
                          value: model.claudeDelegateApiKeyDraft,
                          placeholder: cd?.hasApiKey
                            ? "API key saved — paste a new key to replace"
                            : "sk-ant-...",
                          type: "password",
                          size: "sm",
                          variant: "outline",
                          ariaLabel: "Claude delegate API key",
                          testId: "app-claude-delegate-apikey-input",
                          onInput: (value) =>
                            AppMsg.ClaudeDelegateApiKeyDraftChanged({ value })
                        })
                      ),
                      Button(h, {
                        color: "primary",
                        variant: "solid",
                        size: "sm",
                        disabled:
                          model.claudeDelegateActionBusy ||
                          model.claudeDelegateApiKeyDraft.trim().length === 0,
                        attrs: { "data-testid": "app-claude-delegate-apikey-save" },
                        onClick: AppMsg.ClaudeDelegateClickedSaveApiKey(),
                        children: "Save Key"
                      }),
                      cd?.hasApiKey
                        ? Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "sm",
                            disabled: model.claudeDelegateActionBusy,
                            attrs: { "data-testid": "app-claude-delegate-apikey-clear" },
                            onClick: AppMsg.ClaudeDelegateClickedClearApiKey(),
                            children: "Clear"
                          })
                        : null
                    )
                  : null,
                h.div.class("flex flex-wrap items-center gap-2").children(
                  h.div.class("flex-1 min-w-[160px]").children(
                    Input(h, {
                      value: model.claudeDelegateBinaryPathDraft,
                      placeholder: cd?.binaryPath || "Auto-detect `claude` in PATH",
                      size: "sm",
                      variant: "outline",
                      ariaLabel: "Claude CLI binary path",
                      testId: "app-claude-delegate-binary-input",
                      onInput: (value) =>
                        AppMsg.ClaudeDelegateBinaryPathDraftChanged({ value })
                    })
                  ),
                  h.div.class("w-40").children(
                    Input(h, {
                      value: model.claudeDelegateModelDraft,
                      placeholder: "Model (CLI default)",
                      size: "sm",
                      variant: "outline",
                      ariaLabel: "Claude delegate default model",
                      testId: "app-claude-delegate-model-input",
                      onInput: (value) => AppMsg.ClaudeDelegateModelDraftChanged({ value })
                    })
                  ),
                  h.div.class("w-24").children(
                    Input(h, {
                      value: model.claudeDelegateMaxBudgetDraft,
                      placeholder: "USD cap",
                      size: "sm",
                      variant: "outline",
                      ariaLabel: "Max budget USD per delegated run",
                      testId: "app-claude-delegate-budget-input",
                      onInput: (value) => AppMsg.ClaudeDelegateBudgetDraftChanged({ value })
                    })
                  ),
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "sm",
                    disabled: model.claudeDelegateActionBusy,
                    attrs: { "data-testid": "app-claude-delegate-save-config" },
                    onClick: AppMsg.ClaudeDelegateClickedSaveConfig(),
                    children: "Save"
                  }),
                  Button(h, {
                    color: "primary",
                    variant: "outline",
                    size: "sm",
                    disabled: model.claudeDelegateActionBusy,
                    attrs: { "data-testid": "app-claude-delegate-test-btn" },
                    onClick: AppMsg.ClaudeDelegateClickedTest(),
                    children: model.claudeDelegateActionBusy ? "Testing…" : "Test Connection"
                  })
                ),
                h.div.class("flex items-center justify-between gap-2 pt-0.5").children(
                  h.span
                    .class("text-xs text-secondary")
                    .children("Isolate delegated edits in a git worktree by default"),
                  Switch(h, {
                    checked: model.claudeDelegateWorktreeByDefault,
                    disabled: model.claudeDelegateActionBusy,
                    ariaLabel: "Isolate Claude delegate edits in git worktree by default",
                    testId: "app-claude-delegate-worktree-switch",
                    onCheckedChange: (checked) =>
                      AppMsg.ClaudeDelegateToggledWorktreeDefault({
                        worktreeByDefault: checked
                      })
                  })
                ),
                metaParts.length > 0
                  ? h.div
                      .class("text-xs text-secondary")
                      .attrs({ "data-testid": "app-claude-delegate-meta" })
                      .children(`CLI: ${metaParts.join(" · ")}`)
                  : null,
                errLine
                  ? h.div
                      .class("text-xs text-danger")
                      .attrs({ "data-testid": "app-claude-delegate-error" })
                      .children(errLine)
                  : null
              )
            )
        })()
      : null,

    // 3d. Google Antigravity (`agy` ACP) & Centralized MCP Manager — Electron-only
    showExternalDelegatesCard ? renderAntigravitySettingsCard(h, model) : null,
    showExternalDelegatesCard ? renderCentralizedMcpSettingsCard(h, model) : null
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
            !isLocalOnly
              ? LinkRow(h, {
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
                })
              : null,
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
                  busy: model.creditsClaimBusy,
                  onConnect: AppMsg.CreditsClickedConnectGitHub(),
                  hintId: "app-settings-hint-github",
                  testId: "app-settings-github",
                  valueTestId: "app-settings-github-badge",
                  connectTestId: "app-settings-github-btn"
                })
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
              ...(canClaim
                ? {
                    onClaim: AppMsg.CreditsClickedOpenClaim(),
                    claimLabel: `Claim $${STARTER_CREDIT_DOLLARS}`,
                    claimTestId: "app-settings-claim-btn"
                  }
                : {}),
              ...(!isLocalOnly
                ? {
                    onRefresh: AppMsg.CreditsClickedRefresh(),
                    refreshTestId: "app-settings-credits-refresh"
                  }
                : {})
            })
          ]
        })
      default:
        return null
    }
  }

  return SettingsShell(h, {
    layout: "stack",
    sections: SETTINGS_SECTIONS.filter((section) => APP_PANE_SECTIONS.includes(section.id)),
    body: (section) => body(section.id as SettingsSectionId),
    testId: "app-settings-view"
  }).key("app-settings-view")
}
