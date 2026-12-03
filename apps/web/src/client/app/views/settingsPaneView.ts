import { Html } from "effect/ui/html"
import { formatAppVersionLabel } from "@openagentsinc/shared/app-update.ts"
import {
  formatCreditExpiryRemaining,
  formatUsdCredits,
  STARTER_CREDIT_DOLLARS
} from "@openagentsinc/shared/credits.ts"
import { Badge } from "@openagentsinc/ui/primitives"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle
} from "@openagentsinc/ui/ai"
import { Button } from "@openagentsinc/ui/primitives"
import { Icon } from "@openagentsinc/ui/icons"
import { Input } from "@openagentsinc/ui/primitives"
import { Select } from "@openagentsinc/ui/primitives"
import { Switch } from "@openagentsinc/ui/primitives"
import { AppearanceThemeSection } from "@openagentsinc/ui/tokens"
import { formatBareEnvironmentSummary } from "../../components/BareEnvironments.ts"
import { type BareModel, DEFAULT_BARE_MODELS } from "../schemas.ts"
import {
  DEFAULT_ERGO_URL_PLACEHOLDER,
  isFireworksModel,
  isLocalPsionicModel,
  isPsionicErgoLocalModel,
  isPsionicErgoModel,
  isSubqModel
} from "../helpers.ts"
import { BareMsg } from "../msg.ts"
import {
  isElectronLocalModelHost,
  readBakedBuildVersionLabel,
  readNativeInitVersionLabel
} from "../bridge.ts"
import { renderLocalModelsSettingsCard } from "./localModelsView.ts"

export const renderBareSettingsPane = (
  h: Html.H<BareMsg>,
  model: BareModel,
  opts: {
    readonly accountLabel: string
    readonly accountEmail: string | null
    readonly accountInitials: string
  }
) => {
  const isLocalOnly = model.authState === "local_only"
  const activeModelIsLocal = isLocalPsionicModel(model.selectedModel)
  const activeModelIsErgo = isPsionicErgoModel(model.selectedModel)
  const activeModelIsErgoLocal = isPsionicErgoLocalModel(model.selectedModel)
  const activeModelIsSubq = isSubqModel(model.selectedModel)
  const activeModelIsFireworks = isFireworksModel(model.selectedModel)
  const activeModelIsPsionic = activeModelIsLocal || activeModelIsErgo || activeModelIsErgoLocal
  const activeModelBypassesCloudCredits =
    activeModelIsPsionic || activeModelIsSubq || activeModelIsFireworks
  const showLocalModelsCard = isElectronLocalModelHost() && model.localModel !== null
  const showErgoServerCard = isElectronLocalModelHost()
  const showSubqCard = isElectronLocalModelHost()
  const showFireworksCard = isElectronLocalModelHost()
  const showExternalDelegatesCard = isElectronLocalModelHost()
  const credits = model.credits
  const byokOrLocalBadge = activeModelIsSubq
    ? "BYOK (SubQ)"
    : activeModelIsFireworks
      ? "BYOK (Fireworks)"
      : `$0.00 (${activeModelIsErgo || activeModelIsErgoLocal ? "Ergo" : "Local"})`
  const balanceText =
    activeModelBypassesCloudCredits || isLocalOnly
      ? !isLocalOnly && credits.loaded && credits.balanceUsdMicros > 0
        ? `${formatUsdCredits(credits.balanceUsdMicros)} · ${byokOrLocalBadge}`
        : byokOrLocalBadge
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
    !isLocalOnly && credits.loaded && credits.balanceUsdMicros > 0 && credits.nearestExpiryMs !== null
      ? formatCreditExpiryRemaining(credits.nearestExpiryMs)
      : null
  const creditsDescription =
    activeModelIsSubq
      ? "SubQ Savant uses your own SubQ API key directly (https://api.subq.ai/v1) and does not consume OpenAgents cloud credits."
      : activeModelIsFireworks
        ? "DeepSeek V4.1 Flash Ultra-fast runs directly via your Fireworks AI API key at $0.00 OpenAgents cloud credit cost."
      : activeModelIsErgoLocal
        ? "Local Ergo E32 Maya-S runs on your GPU at $0.00 per turn. Cloud credits apply only to OpenAgents Cloud models."
      : activeModelIsErgo
        ? "Amazon Ergo 1.1T runs on your configured Psionic GPU/TPU server at $0.00 OpenAgents cloud credit cost."
        : activeModelIsLocal || isLocalOnly
          ? "Local Inkling 2 Mini runs on your GPU at $0.00 per turn. Cloud credits apply only to OpenAgents Cloud models."
        : !credits.loaded
          ? "Live USD credit balance will appear once synced."
          : credits.balanceUsdMicros > 0
            ? expiryHint
              ? `Available for cloud & desktop inference · ${expiryHint}`
              : "Available for cloud & desktop inference."
            : canClaim
              ? `Connect GitHub to claim $${STARTER_CREDIT_DOLLARS} in starter credits.`
              : "No USD credits currently remaining on this account."

  const modelItems = (model.availableModels.length > 0
    ? model.availableModels
    : DEFAULT_BARE_MODELS
  ).map((m) => ({
    value: m.id,
    label: m.name
  }))

  return h.main
    .key("bare-settings-view")
    .class("oa-bare-settings-scroll")
    .attrs({ "data-testid": "bare-settings-view" })
    .children(
      h.div.class("oa-bare-settings-inner").children(
        h.div.class("flex flex-col gap-1").children(
          h.h2.class("text-lg font-semibold text-primary").children("Settings"),
          h.p
            .class("text-xs text-secondary")
            .children("Manage your account, appearance, credits, default model, and tool approvals.")
        ),

        h.div.class("flex flex-col gap-3").children(
          // 1. Account
          Item(h, { variant: "outline" }).children(
            h.span.class("oa-sidebar-avatar").children(opts.accountInitials),
            ItemContent(h, [
              ItemTitle(h, opts.accountLabel),
              ItemDescription(
                h,
                opts.accountEmail ??
                  (isLocalOnly
                    ? "Offline · Inkling 2 Mini ($0.00)"
                    : "Signed in to OpenAgents")
              )
            ]),
            ItemActions(h, [
              isLocalOnly
                ? Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    attrs: { "data-testid": "bare-settings-signin-btn" },
                    onClick: BareMsg.RequestedSignInFromLocalOnly(),
                    children: [
                      Icon(h, { name: "cloud", size: 12 }),
                      h.span("Sign in for Cloud Models & Sync")
                    ]
                  })
                : Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "bare-settings-signout" },
                    onClick: BareMsg.RequestedLogout(),
                    children: [Icon(h, { name: "log-out", size: 12 }), h.span("Sign out")]
                  })
            ])
          ),

          // 2. Appearance (8 selectable, live-previewable workspace themes)
          AppearanceThemeSection(h, {
            testId: "bare-settings-appearance",
            selectedTheme: model.colorTheme,
            previewTheme: model.previewColorTheme,
            pinnedPreview: model.pinnedPreviewColorTheme,
            onSelectTheme: (themeId) => BareMsg.SettingsSelectedColorTheme({ themeId }),
            onHoverPreviewTheme: (themeId) => BareMsg.SettingsHoveredColorTheme({ themeId }),
            onTogglePinPreviewTheme: (themeId) =>
              BareMsg.SettingsToggledPinPreviewColorTheme({ themeId }),
            onClearPreview: () => BareMsg.SettingsClearedColorThemePreview()
          }),

          // 2b. Workspace — Environments & Machines + Teams (when signed in)
          !isLocalOnly
            ? Item(h, {
                variant: "outline",
                attrs: { "data-testid": "bare-settings-environments" }
              }).children(
                ItemContent(h, [
                  ItemTitle(h, "Environments & Machines"),
                  ItemDescription(h, formatBareEnvironmentSummary(model.env))
                ]),
                ItemActions(h, [
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "bare-settings-environments-btn" },
                    onClick: BareMsg.EnvOpenedEnvironments(),
                    children: [Icon(h, { name: "git-branch", size: 12 }), h.span("Manage")]
                  })
                ])
              )
            : null,

          !isLocalOnly
            ? Item(h, {
                variant: "outline",
                attrs: { "data-testid": "bare-settings-teams" }
              }).children(
                ItemContent(h, [
                  ItemTitle(h, "Teams"),
                  ItemDescription(
                    h,
                    model.tp.teams.filter((t) => t.status !== "archived").length > 0
                      ? `${model.tp.teams.filter((t) => t.status !== "archived").length} active team workspace${model.tp.teams.filter((t) => t.status !== "archived").length === 1 ? "" : "s"}`
                      : "Create or join a team workspace to collaborate on shared projects."
                  )
                ]),
                ItemActions(h, [
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "bare-settings-teams-btn" },
                    onClick: BareMsg.TpOpenedTeams(),
                    children: [Icon(h, { name: "users", size: 12 }), h.span("Manage")]
                  })
                ])
              )
            : null,

          // 2c. GitHub Connection (when signed in)
          !isLocalOnly
            ? Item(h, {
                variant: "outline",
                attrs: { "data-testid": "bare-settings-github" }
              }).children(
                ItemContent(h, [
                  h.div.class("flex items-center gap-2").children(
                    ItemTitle(h, "GitHub"),
                    Badge(h, {
                      color: credits.githubConnected ? "success" : "secondary",
                      variant: "soft",
                      size: "sm",
                      pill: true,
                      attrs: { "data-testid": "bare-settings-github-badge" },
                      children: credits.githubConnected
                        ? credits.githubLogin
                          ? `@${credits.githubLogin}`
                          : "Connected"
                        : "Not connected"
                    })
                  ),
                  ItemDescription(
                    h,
                    credits.githubConnected
                      ? "GitHub is linked for repository access, pull requests, and Cloud Sandboxes."
                      : "Connect GitHub to clone private repositories in Cloud Sandboxes and claim starter credits."
                  )
                ]),
                ItemActions(h, [
                  Button(h, {
                    color: credits.githubConnected ? "secondary" : "primary",
                    variant: credits.githubConnected ? "outline" : "solid",
                    size: "xs",
                    disabled: model.creditsClaimBusy,
                    attrs: { "data-testid": "bare-settings-github-btn" },
                    onClick: BareMsg.CreditsClickedConnectGitHub(),
                    children: credits.githubConnected ? "Reconnect" : "Connect GitHub"
                  })
                ])
              )
            : null,

          // 3. Usage & Credits (USD only)
          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Usage & Credits"),
              ItemDescription(h, creditsDescription)
            ]),
            ItemActions(h, [
              h.span
                .class("font-mono text-sm font-semibold text-primary tabular-nums")
                .attrs({ "data-testid": "bare-settings-credits-amount" })
                .children(balanceText),
              canClaim
                ? Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    attrs: { "data-testid": "bare-settings-claim-btn" },
                    onClick: BareMsg.CreditsClickedOpenClaim(),
                    children: `Claim $${STARTER_CREDIT_DOLLARS}`
                  })
                : null,
              !isLocalOnly
                ? Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: {
                      "data-testid": "bare-settings-credits-refresh",
                      "aria-label": "Refresh credit balance"
                    },
                    onClick: BareMsg.CreditsClickedRefresh(),
                    children: "Refresh"
                  })
                : null
            ])
          ),

          // 3. Default Model
          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Default Model"),
              ItemDescription(h, "Model used for new prompts and edits.")
            ]),
            ItemActions(h, [
              Select(h, {
                key: "bare-settings-model-select",
                props: {
                  value: model.selectedModel,
                  items: modelItems,
                  size: "sm",
                  variant: "outline",
                  ariaLabel: "Default model",
                  testId: "bare-settings-model-select"
                },
                onEmit: {
                  Picked: ({ value }) => BareMsg.SettingsSelectedModel({ model: value })
                }
              })
            ])
          ),

          // 3b. Local Models (Psionic) — strictly Electron-only
          showLocalModelsCard && model.localModel !== null
            ? renderLocalModelsSettingsCard(h, model, model.localModel)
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
                return h.section
                  .key("bare-settings-fireworks")
                  .class("oa-bare-local-card")
                  .attrs({ "data-testid": "bare-settings-fireworks" })
                  .children(
                    h.div.class("oa-bare-local-header").children(
                      h.div.class("flex flex-col gap-0.5 min-w-0").children(
                        h.div.class("flex items-center gap-2").children(
                          h.h3
                            .class("text-sm font-semibold text-primary")
                            .children("Fireworks AI (DeepSeek V4.1 Flash Ultra-fast)"),
                          Badge(h, {
                            color: statusBadge.color,
                            variant: "soft",
                            size: "sm",
                            pill: true,
                            attrs: { "data-testid": "bare-fireworks-status-badge" },
                            children: statusBadge.label
                          })
                        ),
                        h.p
                          .class("text-xs text-secondary")
                          .children(
                            "Stream DeepSeek V4.1 Flash 1017 Ultra-fast (1M ctx) directly through Fireworks AI using your API key."
                          )
                      )
                    ),
                    h.div.class("flex flex-col gap-2 pt-1").children(
                      h.div.class("flex items-center gap-2").children(
                        h.div.class("flex-1 min-w-0").children(
                          Input(h, {
                            value: model.fireworksApiKeyDraft,
                            placeholder: fw?.hasApiKey
                              ? "API key saved — paste a new key to replace"
                              : "fw_...",
                            type: "password",
                            size: "sm",
                            variant: "outline",
                            ariaLabel: "Fireworks AI API key",
                            testId: "bare-fireworks-key-input",
                            onInput: (value) => BareMsg.FireworksApiKeyDraftChanged({ value })
                          })
                        ),
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "sm",
                          disabled:
                            model.fireworksActionBusy || model.fireworksApiKeyDraft.trim().length === 0,
                          attrs: { "data-testid": "bare-fireworks-save-btn" },
                          onClick: BareMsg.FireworksClickedSaveAndTest(),
                          children: model.fireworksActionBusy ? "Testing…" : "Save & Test"
                        }),
                        Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          disabled: model.fireworksActionBusy || !fw?.hasApiKey,
                          attrs: { "data-testid": "bare-fireworks-test-btn" },
                          onClick: BareMsg.FireworksClickedTest(),
                          children: "Test"
                        }),
                        fw?.keySource === "desktop_secret"
                          ? Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "sm",
                              disabled: model.fireworksActionBusy,
                              attrs: { "data-testid": "bare-fireworks-clear-btn" },
                              onClick: BareMsg.FireworksClickedClearApiKey(),
                              children: "Clear"
                            })
                          : null
                      ),
                      connectedMetaParts.length > 0
                        ? h.div
                            .class("text-xs text-secondary")
                            .attrs({ "data-testid": "bare-fireworks-meta" })
                            .children(`Ready: ${connectedMetaParts.join(" · ")}`)
                        : null,
                      errLine
                        ? h.div
                            .class("text-xs text-danger")
                            .attrs({ "data-testid": "bare-fireworks-error" })
                            .children(errLine)
                        : null
                    )
                  )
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
                return h.section
                  .key("bare-settings-ergo-server")
                  .class("oa-bare-local-card")
                  .attrs({ "data-testid": "bare-settings-ergo-server" })
                  .children(
                    h.div.class("oa-bare-local-header").children(
                      h.div.class("flex flex-col gap-0.5 min-w-0").children(
                        h.div.class("flex items-center gap-2").children(
                          h.h3
                            .class("text-sm font-semibold text-primary")
                            .children("Amazon Ergo 1.1T (Psionic Server)"),
                          Badge(h, {
                            color: statusBadge.color,
                            variant: "soft",
                            size: "sm",
                            pill: true,
                            attrs: { "data-testid": "bare-ergo-status-badge" },
                            children: statusBadge.label
                          })
                        ),
                        h.p
                          .class("text-xs text-secondary")
                          .children(
                            "Connect OpenAgents Desktop to a running psionic-ergo-tp16-dspark --serve endpoint (SSH tunnel or remote URL)."
                          )
                      )
                    ),
                    h.div.class("flex flex-col gap-2 pt-1").children(
                      h.div.class("flex items-center gap-2").children(
                        h.div.class("flex-1 min-w-0").children(
                          Input(h, {
                            value: model.ergoUrlDraft,
                            placeholder: DEFAULT_ERGO_URL_PLACEHOLDER,
                            type: "url",
                            size: "sm",
                            variant: "outline",
                            ariaLabel: "Psionic Ergo server URL",
                            testId: "bare-ergo-url-input",
                            onInput: (value) => BareMsg.ErgoUrlDraftChanged({ value })
                          })
                        ),
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "sm",
                          disabled: model.ergoActionBusy,
                          attrs: { "data-testid": "bare-ergo-save-btn" },
                          onClick: BareMsg.ErgoClickedSaveAndTest(),
                          children: model.ergoActionBusy ? "Testing…" : "Save & Test"
                        }),
                        Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          disabled: model.ergoActionBusy || !es?.configured,
                          attrs: { "data-testid": "bare-ergo-test-btn" },
                          onClick: BareMsg.ErgoClickedTest(),
                          children: "Ping"
                        })
                      ),
                      connectedMetaParts.length > 0
                        ? h.div
                            .class("text-xs text-secondary")
                            .attrs({ "data-testid": "bare-ergo-meta" })
                            .children(`Ready: ${connectedMetaParts.join(" · ")}`)
                        : null,
                      errLine
                        ? h.div
                            .class("text-xs text-danger")
                            .attrs({ "data-testid": "bare-ergo-error" })
                            .children(errLine)
                        : null
                    )
                  )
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
                return h.section
                  .key("bare-settings-subq")
                  .class("oa-bare-local-card")
                  .attrs({ "data-testid": "bare-settings-subq" })
                  .children(
                    h.div.class("oa-bare-local-header").children(
                      h.div.class("flex flex-col gap-0.5 min-w-0").children(
                        h.div.class("flex items-center gap-2").children(
                          h.h3
                            .class("text-sm font-semibold text-primary")
                            .children("SubQ Savant (4M Context · BYOK)"),
                          Badge(h, {
                            color: statusBadge.color,
                            variant: "soft",
                            size: "sm",
                            pill: true,
                            attrs: { "data-testid": "bare-subq-status-badge" },
                            children: statusBadge.label
                          })
                        ),
                        h.p
                          .class("text-xs text-secondary")
                          .children(
                            "Connect OpenAgents Desktop directly to SubQ Savant (https://api.subq.ai/v1) using your SubQ API key."
                          )
                      )
                    ),
                    h.div.class("flex flex-col gap-2 pt-1").children(
                      h.div.class("flex items-center gap-2").children(
                        h.div.class("flex-1 min-w-0").children(
                          Input(h, {
                            value: model.subqApiKeyDraft,
                            placeholder: sq?.configured
                              ? "SubQ API key saved (enter new key to replace)"
                              : "Enter SubQ API key (sk-proj-...)",
                            type: "password",
                            size: "sm",
                            variant: "outline",
                            ariaLabel: "SubQ API key",
                            testId: "bare-subq-apikey-input",
                            onInput: (value) => BareMsg.SubqApiKeyDraftChanged({ value })
                          })
                        ),
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "sm",
                          disabled: model.subqActionBusy || model.subqApiKeyDraft.trim().length === 0,
                          attrs: { "data-testid": "bare-subq-save-btn" },
                          onClick: BareMsg.SubqClickedSaveAndTest(),
                          children: model.subqActionBusy ? "Testing…" : "Save & Test"
                        }),
                        Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          disabled: model.subqActionBusy || !sq?.configured,
                          attrs: { "data-testid": "bare-subq-test-btn" },
                          onClick: BareMsg.SubqClickedTest(),
                          children: "Test"
                        }),
                        sq?.configured
                          ? Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "sm",
                              disabled: model.subqActionBusy,
                              attrs: { "data-testid": "bare-subq-clear-btn" },
                              onClick: BareMsg.SubqClickedClearKey(),
                              children: "Clear"
                            })
                          : null
                      ),
                      metaParts.length > 0
                        ? h.div
                            .class("text-xs text-secondary")
                            .attrs({ "data-testid": "bare-subq-meta" })
                            .children(`Ready: ${metaParts.join(" · ")}`)
                        : null,
                      errLine
                        ? h.div
                            .class("text-xs text-danger")
                            .attrs({ "data-testid": "bare-subq-error" })
                            .children(errLine)
                        : null
                    )
                  )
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
                  .key("bare-settings-claude-delegate")
                  .class("oa-bare-local-card")
                  .attrs({ "data-testid": "bare-settings-claude-delegate" })
                  .children(
                    h.div.class("oa-bare-local-header").children(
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
                            attrs: { "data-testid": "bare-claude-delegate-status-badge" },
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
                        testId: "bare-claude-delegate-enable-switch",
                        onCheckedChange: (checked) =>
                          BareMsg.ClaudeDelegateToggledEnabled({ enabled: checked })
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
                          attrs: { "data-testid": "bare-claude-delegate-auth-local" },
                          onClick: BareMsg.ClaudeDelegateAuthModeSelected({ authMode: "local_cli" }),
                          children: "Local CLI login"
                        }),
                        Button(h, {
                          color: authMode === "api_key" ? "primary" : "secondary",
                          variant: authMode === "api_key" ? "solid" : "outline",
                          size: "xs",
                          disabled: model.claudeDelegateActionBusy,
                          attrs: { "data-testid": "bare-claude-delegate-auth-apikey" },
                          onClick: BareMsg.ClaudeDelegateAuthModeSelected({ authMode: "api_key" }),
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
                            attrs: { "data-testid": `bare-claude-delegate-perm-${mode}` },
                            onClick: BareMsg.ClaudeDelegatePermissionModeSelected({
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
                                testId: "bare-claude-delegate-apikey-input",
                                onInput: (value) =>
                                  BareMsg.ClaudeDelegateApiKeyDraftChanged({ value })
                              })
                            ),
                            Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "sm",
                              disabled:
                                model.claudeDelegateActionBusy ||
                                model.claudeDelegateApiKeyDraft.trim().length === 0,
                              attrs: { "data-testid": "bare-claude-delegate-apikey-save" },
                              onClick: BareMsg.ClaudeDelegateClickedSaveApiKey(),
                              children: "Save Key"
                            }),
                            cd?.hasApiKey
                              ? Button(h, {
                                  color: "secondary",
                                  variant: "ghost",
                                  size: "sm",
                                  disabled: model.claudeDelegateActionBusy,
                                  attrs: { "data-testid": "bare-claude-delegate-apikey-clear" },
                                  onClick: BareMsg.ClaudeDelegateClickedClearApiKey(),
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
                            testId: "bare-claude-delegate-binary-input",
                            onInput: (value) =>
                              BareMsg.ClaudeDelegateBinaryPathDraftChanged({ value })
                          })
                        ),
                        h.div.class("w-40").children(
                          Input(h, {
                            value: model.claudeDelegateModelDraft,
                            placeholder: "Model (CLI default)",
                            size: "sm",
                            variant: "outline",
                            ariaLabel: "Claude delegate default model",
                            testId: "bare-claude-delegate-model-input",
                            onInput: (value) => BareMsg.ClaudeDelegateModelDraftChanged({ value })
                          })
                        ),
                        h.div.class("w-24").children(
                          Input(h, {
                            value: model.claudeDelegateMaxBudgetDraft,
                            placeholder: "USD cap",
                            size: "sm",
                            variant: "outline",
                            ariaLabel: "Max budget USD per delegated run",
                            testId: "bare-claude-delegate-budget-input",
                            onInput: (value) => BareMsg.ClaudeDelegateBudgetDraftChanged({ value })
                          })
                        ),
                        Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          disabled: model.claudeDelegateActionBusy,
                          attrs: { "data-testid": "bare-claude-delegate-save-config" },
                          onClick: BareMsg.ClaudeDelegateClickedSaveConfig(),
                          children: "Save"
                        }),
                        Button(h, {
                          color: "primary",
                          variant: "outline",
                          size: "sm",
                          disabled: model.claudeDelegateActionBusy,
                          attrs: { "data-testid": "bare-claude-delegate-test-btn" },
                          onClick: BareMsg.ClaudeDelegateClickedTest(),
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
                          testId: "bare-claude-delegate-worktree-switch",
                          onCheckedChange: (checked) =>
                            BareMsg.ClaudeDelegateToggledWorktreeDefault({
                              worktreeByDefault: checked
                            })
                        })
                      ),
                      metaParts.length > 0
                        ? h.div
                            .class("text-xs text-secondary")
                            .attrs({ "data-testid": "bare-claude-delegate-meta" })
                            .children(`CLI: ${metaParts.join(" · ")}`)
                        : null,
                      errLine
                        ? h.div
                            .class("text-xs text-danger")
                            .attrs({ "data-testid": "bare-claude-delegate-error" })
                            .children(errLine)
                        : null
                    )
                  )
              })()
            : null,

          // 4. Tool Approvals
          Item(h, { variant: "outline" }).children(
            ItemContent(h, [
              ItemTitle(h, "Tool Approvals"),
              ItemDescription(
                h,
                model.interactiveApprovals
                  ? "Ask for confirmation before running shell commands or editing files."
                  : "Run safe workspace tools automatically without interruption."
              )
            ]),
            ItemActions(h, [
              Switch(h, {
                checked: model.interactiveApprovals,
                ariaLabel: "Require tool approvals",
                testId: "bare-settings-approvals-switch",
                onCheckedChange: (checked) =>
                  BareMsg.SettingsToggledApprovals({ enabled: checked })
              })
            ])
          ),

          // 5. About & Updates
          (() => {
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
            const statusText =
              upd === null
                ? `Version ${versionLabel}`
                : upd.status === "checking"
                  ? `Version ${versionLabel} · Checking for updates…`
                  : upd.status === "available"
                    ? `Version ${versionLabel} · Update available (${upd.latestVersion || upd.latestCommit.slice(0, 7)})`
                    : upd.status === "updating"
                      ? `Version ${versionLabel} · ${upd.detail || "Updating…"}`
                      : upd.status === "up_to_date"
                        ? `Version ${versionLabel} · Up to date`
                        : upd.status === "error"
                          ? `Version ${versionLabel} · ${upd.detail || "Update check failed"}`
                          : `Version ${versionLabel}`
            return Item(h, {
              variant: "outline",
              attrs: { "data-testid": "bare-settings-about" }
            }).children(
              ItemContent(h, [
                ItemTitle(h, "About OpenAgents"),
                ItemDescription(h, statusText)
              ]),
              ItemActions(h, [
                upd !== null && upd.status === "available" && upd.canAutoApply
                  ? Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "xs",
                      attrs: { "data-testid": "bare-settings-update-apply-btn" },
                      onClick: BareMsg.RequestedApplyUpdate(),
                      children:
                        upd.autoApplyMode === "external_store" ? "Open TestFlight" : "Update"
                    })
                  : Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "xs",
                      disabled: upd?.status === "checking" || upd?.status === "updating",
                      attrs: { "data-testid": "bare-settings-check-update-btn" },
                      onClick: BareMsg.RequestedCheckForUpdate(),
                      children:
                        upd?.status === "checking" ? "Checking…" : "Check for updates"
                    })
              ])
            )
          })()
        )
      )
    )
}
