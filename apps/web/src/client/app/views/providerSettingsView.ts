import { Html } from "effect/ui/html"
import { Button, Input, Switch } from "@openagentsinc/ui/primitives"
import { SettingsNote, SettingsRow, SettingsSection } from "@openagentsinc/ui/workbench"
import { DEFAULT_ERGO_URL_PLACEHOLDER } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import type { AppModel } from "../schemas.ts"
import {
  renderAntigravitySettingsCard,
  renderCentralizedMcpSettingsCard
} from "./antigravityAndMcpSettingsView.ts"
import {
  openProviderFold,
  providerAction,
  providerActionLine,
  providerChoice,
  providerFieldLine,
  ProviderBlock,
  providerRing
} from "./providerRowView.ts"

const formatCtx = (tokens: number): string => {
  const m = tokens / 1_048_576
  return m >= 1
    ? `${Number.isInteger(m) ? m : m.toFixed(1)}M ctx`
    : `${Math.round(tokens / 1024)}K ctx`
}

const renderFireworksProvider = (h: Html.H<AppMsg>, model: AppModel) => {
  const fw = model.fireworksStatus
  const busy = model.fireworksActionBusy
  const errLine = model.fireworksError ?? fw?.error ?? null
  const ring = busy
    ? providerRing("working", "Checking", "app-fireworks-status-badge")
    : fw?.reachable
      ? providerRing("ok", "Connected", "app-fireworks-status-badge")
      : errLine
        ? providerRing("alert", "Failed", "app-fireworks-status-badge")
        : fw?.hasApiKey
          ? providerRing("warn", "Key saved", "app-fireworks-status-badge")
          : providerRing("idle", "Not set up", "app-fireworks-status-badge")
  const meta: Array<string> = []
  if (fw?.reachable) {
    meta.push(fw.wireModel)
    if (fw.maxCtx) meta.push(formatCtx(fw.maxCtx))
    if (fw.latencyMs !== null) meta.push(`${fw.latencyMs}ms`)
    if (fw.keySource === "env") meta.push("FIREWORKS_API_KEY")
    else if (fw.keySource === "opencode_auth") meta.push("OpenCode auth")
  }
  return ProviderBlock(h, model, {
    key: "app-settings-fireworks",
    testId: "app-settings-fireworks",
    name: "Fireworks",
    value: "DeepSeek V4.1",
    ring,
    hint: { id: "app-settings-hint-fireworks", sentence: "Run DeepSeek with your Fireworks key." },
    control: fw?.hasApiKey
      ? providerAction(h, {
          label: errLine ? "Retry" : "Test",
          onClick: AppMsg.FireworksClickedTest(),
          testId: "app-fireworks-test-btn",
          disabled: busy
        })
      : providerAction(h, {
          label: "Set up",
          onClick: openProviderFold("provider-fireworks"),
          testId: "app-fireworks-setup-btn"
        }),
    foldId: "provider-fireworks",
    foldChildren: [
      providerFieldLine(
        h,
        Input(h, {
          value: model.fireworksApiKeyDraft,
          placeholder: fw?.hasApiKey ? "Key saved" : "fw_…",
          type: "password",
          size: "sm",
          variant: "outline",
          ariaLabel: "Fireworks API key",
          testId: "app-fireworks-key-input",
          onInput: (value) => AppMsg.FireworksApiKeyDraftChanged({ value })
        }),
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "sm",
          disabled: busy || model.fireworksApiKeyDraft.trim().length === 0,
          loading: busy,
          attrs: { "data-testid": "app-fireworks-save-btn" },
          onClick: AppMsg.FireworksClickedSaveAndTest(),
          children: busy ? "Testing…" : "Save"
        }),
        fw?.keySource === "desktop_secret"
          ? providerAction(h, {
              label: "Clear",
              onClick: AppMsg.FireworksClickedClearApiKey(),
              testId: "app-fireworks-clear-btn",
              disabled: busy
            })
          : null
      ),
      meta.length > 0
        ? SettingsNote(h, { text: meta.join(" · "), testId: "app-fireworks-meta" })
        : null
    ],
    error: errLine,
    errorTestId: "app-fireworks-error"
  })
}

const renderErgoProvider = (h: Html.H<AppMsg>, model: AppModel) => {
  const es = model.ergoStatus
  const busy = model.ergoActionBusy
  const errLine = model.ergoError ?? es?.error ?? null
  const ring = busy
    ? providerRing("working", "Checking", "app-ergo-status-badge")
    : es?.reachable
      ? providerRing("ok", "Connected", "app-ergo-status-badge")
      : errLine
        ? providerRing("alert", "Failed", "app-ergo-status-badge")
        : es?.configured
          ? providerRing("warn", "Offline", "app-ergo-status-badge")
          : providerRing("idle", "Not set up", "app-ergo-status-badge")
  const meta: Array<string> = []
  if (es?.reachable) {
    if (es.gpus) meta.push(`${es.gpus}× GPU`)
    if (es.backend) meta.push(es.backend)
    if (es.specK) meta.push(`DSpark K=${es.specK}`)
    if (es.maxCtx) meta.push(`${Math.round(es.maxCtx / 1024)}K ctx`)
    if (es.latencyMs !== null) meta.push(`${es.latencyMs}ms`)
  }
  return ProviderBlock(h, model, {
    key: "app-settings-ergo-server",
    testId: "app-settings-ergo-server",
    name: "Ergo",
    value: "1.1T",
    ring,
    hint: { id: "app-settings-hint-ergo", sentence: "Run Ergo on a server you host." },
    control: es?.configured
      ? providerAction(h, {
          label: errLine ? "Retry" : "Test",
          onClick: AppMsg.ErgoClickedTest(),
          testId: "app-ergo-test-btn",
          disabled: busy
        })
      : providerAction(h, {
          label: "Set up",
          onClick: openProviderFold("provider-ergo"),
          testId: "app-ergo-setup-btn"
        }),
    foldId: "provider-ergo",
    foldChildren: [
      providerFieldLine(
        h,
        Input(h, {
          value: model.ergoUrlDraft,
          placeholder: DEFAULT_ERGO_URL_PLACEHOLDER,
          type: "url",
          size: "sm",
          variant: "outline",
          ariaLabel: "Ergo server URL",
          testId: "app-ergo-url-input",
          onInput: (value) => AppMsg.ErgoUrlDraftChanged({ value })
        }),
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "sm",
          disabled: busy,
          loading: busy,
          attrs: { "data-testid": "app-ergo-save-btn" },
          onClick: AppMsg.ErgoClickedSaveAndTest(),
          children: busy ? "Testing…" : "Save"
        })
      ),
      meta.length > 0
        ? SettingsNote(h, { text: meta.join(" · "), testId: "app-ergo-meta" })
        : null
    ],
    error: errLine,
    errorTestId: "app-ergo-error"
  })
}

const renderSubqProvider = (h: Html.H<AppMsg>, model: AppModel) => {
  const sq = model.subqStatus
  const busy = model.subqActionBusy
  const errLine = model.subqError ?? sq?.error ?? null
  const ring = busy
    ? providerRing("working", "Checking", "app-subq-status-badge")
    : sq?.reachable
      ? providerRing("ok", "Connected", "app-subq-status-badge")
      : errLine
        ? providerRing("alert", "Failed", "app-subq-status-badge")
        : sq?.configured
          ? providerRing("warn", "Key saved", "app-subq-status-badge")
          : providerRing("idle", "Not set up", "app-subq-status-badge")
  const meta: Array<string> = []
  if (sq?.reachable) {
    meta.push(sq.model)
    meta.push("4M ctx")
    if (sq.latencyMs !== null) meta.push(`${sq.latencyMs}ms`)
    meta.push("api.subq.ai")
  }
  return ProviderBlock(h, model, {
    key: "app-settings-subq",
    testId: "app-settings-subq",
    name: "SubQ",
    value: "Savant",
    ring,
    hint: { id: "app-settings-hint-subq", sentence: "Run SubQ Savant with your own key." },
    control: sq?.configured
      ? providerAction(h, {
          label: errLine ? "Retry" : "Test",
          onClick: AppMsg.SubqClickedTest(),
          testId: "app-subq-test-btn",
          disabled: busy
        })
      : providerAction(h, {
          label: "Set up",
          onClick: openProviderFold("provider-subq"),
          testId: "app-subq-setup-btn"
        }),
    foldId: "provider-subq",
    foldChildren: [
      providerFieldLine(
        h,
        Input(h, {
          value: model.subqApiKeyDraft,
          placeholder: sq?.configured ? "Key saved" : "sk-proj-…",
          type: "password",
          size: "sm",
          variant: "outline",
          ariaLabel: "SubQ API key",
          testId: "app-subq-apikey-input",
          onInput: (value) => AppMsg.SubqApiKeyDraftChanged({ value })
        }),
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "sm",
          disabled: busy || model.subqApiKeyDraft.trim().length === 0,
          loading: busy,
          attrs: { "data-testid": "app-subq-save-btn" },
          onClick: AppMsg.SubqClickedSaveAndTest(),
          children: busy ? "Testing…" : "Save"
        }),
        sq?.configured
          ? providerAction(h, {
              label: "Clear",
              onClick: AppMsg.SubqClickedClearKey(),
              testId: "app-subq-clear-btn",
              disabled: busy
            })
          : null
      ),
      meta.length > 0
        ? SettingsNote(h, { text: meta.join(" · "), testId: "app-subq-meta" })
        : null
    ],
    error: errLine,
    errorTestId: "app-subq-error"
  })
}

const renderClaudeCodeProvider = (h: Html.H<AppMsg>, model: AppModel) => {
  const cd = model.claudeDelegateStatus
  const busy = model.claudeDelegateActionBusy
  const enabled = cd?.enabled === true
  const authMode = cd?.authMode ?? "local_cli"
  const errLine = model.claudeDelegateError ?? cd?.error ?? null
  const ring = busy
    ? providerRing("working", "Checking", "app-claude-delegate-status-badge")
    : !enabled
      ? providerRing("idle", "Off", "app-claude-delegate-status-badge")
      : errLine
        ? providerRing("alert", "Failed", "app-claude-delegate-status-badge")
        : cd?.ready
          ? providerRing("ok", "Ready", "app-claude-delegate-status-badge")
          : providerRing(
              "warn",
              cd?.binaryPath ? "Needs setup" : "Claude Code not found",
              "app-claude-delegate-status-badge"
            )
  const meta: Array<string> = []
  if (cd?.binaryPath) meta.push(cd.binaryPath)
  if (cd?.detectedVersion) meta.push(`v${cd.detectedVersion}`)
  const activeRuns = cd?.activeRuns ?? 0
  const fieldInput = (options: {
    readonly value: string
    readonly placeholder: string
    readonly ariaLabel: string
    readonly testId: string
    readonly onInput: (value: string) => AppMsg
  }) =>
    h.div.class("w-48").children(
      Input(h, { ...options, size: "sm", variant: "outline" })
    )
  return ProviderBlock(h, model, {
    key: "app-settings-claude-delegate",
    testId: "app-settings-claude-delegate",
    name: "Claude Code",
    value: activeRuns > 0 ? `${activeRuns} running` : null,
    ring,
    hint: {
      id: "app-settings-hint-claude-code",
      sentence: "Hand a task to Claude Code on this machine."
    },
    control: Switch(h, {
      checked: enabled,
      disabled: busy,
      ariaLabel: "Enable Claude Code",
      testId: "app-claude-delegate-enable-switch",
      onCheckedChange: (checked) => AppMsg.ClaudeDelegateToggledEnabled({ enabled: checked })
    }),
    foldId: "provider-claude-code",
    foldRows: [
      SettingsRow(h, {
        key: "claude-code-auth",
        label: "Log in with",
        control: providerChoice(h, {
          value: authMode,
          items: [
            ["local_cli", "Claude login"],
            ["api_key", "API key"]
          ],
          testId: (mode) =>
            mode === "local_cli" ? "app-claude-delegate-auth-local" : "app-claude-delegate-auth-apikey",
          onPick: (mode) => AppMsg.ClaudeDelegateAuthModeSelected({ authMode: mode }),
          disabled: busy
        })
      }),
      SettingsRow(h, {
        key: "claude-code-permissions",
        label: "Permissions",
        control: providerChoice(h, {
          value: model.claudeDelegatePermissionMode,
          items: [
            ["default", "Ask"],
            ["acceptEdits", "Accept edits"],
            ["plan", "Plan only"]
          ],
          testId: (mode) => `app-claude-delegate-perm-${mode}`,
          onPick: (mode) => AppMsg.ClaudeDelegatePermissionModeSelected({ permissionMode: mode }),
          disabled: busy
        })
      }),
      SettingsRow(h, {
        key: "claude-code-worktree",
        label: "Edit in a worktree",
        control: Switch(h, {
          checked: model.claudeDelegateWorktreeByDefault,
          disabled: busy,
          ariaLabel: "Edit in a worktree",
          testId: "app-claude-delegate-worktree-switch",
          onCheckedChange: (checked) =>
            AppMsg.ClaudeDelegateToggledWorktreeDefault({ worktreeByDefault: checked })
        })
      }),
      SettingsRow(h, {
        key: "claude-code-binary",
        label: "Program path",
        control: fieldInput({
          value: model.claudeDelegateBinaryPathDraft,
          placeholder: cd?.binaryPath || "claude",
          ariaLabel: "Claude Code program path",
          testId: "app-claude-delegate-binary-input",
          onInput: (value) => AppMsg.ClaudeDelegateBinaryPathDraftChanged({ value })
        })
      }),
      SettingsRow(h, {
        key: "claude-code-model",
        label: "Model",
        control: fieldInput({
          value: model.claudeDelegateModelDraft,
          placeholder: "Default",
          ariaLabel: "Claude Code model",
          testId: "app-claude-delegate-model-input",
          onInput: (value) => AppMsg.ClaudeDelegateModelDraftChanged({ value })
        })
      }),
      SettingsRow(h, {
        key: "claude-code-budget",
        label: "Max USD per run",
        control: fieldInput({
          value: model.claudeDelegateMaxBudgetDraft,
          placeholder: "5.00",
          ariaLabel: "Max USD per run",
          testId: "app-claude-delegate-budget-input",
          onInput: (value) => AppMsg.ClaudeDelegateBudgetDraftChanged({ value })
        })
      })
    ],
    foldChildren: [
      authMode === "api_key"
        ? providerFieldLine(
            h,
            Input(h, {
              value: model.claudeDelegateApiKeyDraft,
              placeholder: cd?.hasApiKey ? "Key saved" : "sk-ant-…",
              type: "password",
              size: "sm",
              variant: "outline",
              ariaLabel: "Claude API key",
              testId: "app-claude-delegate-apikey-input",
              onInput: (value) => AppMsg.ClaudeDelegateApiKeyDraftChanged({ value })
            }),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "sm",
              disabled: busy || model.claudeDelegateApiKeyDraft.trim().length === 0,
              attrs: { "data-testid": "app-claude-delegate-apikey-save" },
              onClick: AppMsg.ClaudeDelegateClickedSaveApiKey(),
              children: "Save key"
            }),
            cd?.hasApiKey
              ? providerAction(h, {
                  label: "Clear",
                  onClick: AppMsg.ClaudeDelegateClickedClearApiKey(),
                  testId: "app-claude-delegate-apikey-clear",
                  disabled: busy
                })
              : null
          )
        : null,
      providerActionLine(
        h,
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "sm",
          disabled: busy,
          attrs: { "data-testid": "app-claude-delegate-save-config" },
          onClick: AppMsg.ClaudeDelegateClickedSaveConfig(),
          children: "Save"
        }),
        providerAction(h, {
          label: busy ? "Testing…" : "Test",
          onClick: AppMsg.ClaudeDelegateClickedTest(),
          testId: "app-claude-delegate-test-btn",
          disabled: busy
        })
      ),
      meta.length > 0
        ? SettingsNote(h, { text: meta.join(" · "), testId: "app-claude-delegate-meta" })
        : null
    ],
    error: errLine,
    errorKind: "general",
    errorTestId: "app-claude-delegate-error"
  })
}

/**
 * The desktop providers: one row each, the rest in each row's `Advanced`
 * fold (docs/design/2026-12-07-TRANSITION-ROADMAP.md 5.4).
 */
export const renderProvidersSection = (h: Html.H<AppMsg>, model: AppModel) =>
  SettingsSection(h, {
    key: "app-settings-providers",
    title: "Providers",
    testId: "app-settings-providers",
    rows: [],
    after: [
      // One list: a hairline between providers, no gap.
      h.div.children(
        renderFireworksProvider(h, model),
        renderErgoProvider(h, model),
        renderSubqProvider(h, model),
        renderClaudeCodeProvider(h, model),
        renderAntigravitySettingsCard(h, model),
        renderCentralizedMcpSettingsCard(h, model)
      )
    ]
  })
