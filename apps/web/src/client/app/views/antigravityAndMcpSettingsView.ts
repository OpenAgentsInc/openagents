// Firm reason: 6 (Approved @openagentsinc/ui Settings rows for Google Antigravity & Centralized Local MCP Server Manager #14345).
import { Html } from "effect/ui/html"
import { RowList } from "@openagentsinc/ui"
import { Button, Input, Switch } from "@openagentsinc/ui/primitives"
import { SettingsRow } from "@openagentsinc/ui/workbench"
import { AppMsg } from "../msg.ts"
import type { AppModel } from "../schemas.ts"
import {
  openProviderFold,
  providerAction,
  providerActionLine,
  providerChoice,
  providerFieldLine,
  ProviderBlock,
  providerRing
} from "./providerRowView.ts"

/** Google Antigravity: one row with its enable switch, the rest under Advanced. */
export const renderAntigravitySettingsCard = (h: Html.H<AppMsg>, model: AppModel) => {
  const agy = model.antigravity
  const st = agy.status
  const enabled = st?.enabled === true
  const installed = st?.installed === true
  const authMode = st?.authMode ?? "oauth_personal"
  const profileMode = st?.profileMode ?? "shared"
  const hasUpdate =
    installed &&
    Boolean(st?.detectedVersion) &&
    Boolean(st?.latestAvailableVersion) &&
    st!.detectedVersion !== st!.latestAvailableVersion
  const errLine = agy.error ?? st?.error ?? null
  const ringTestId = "app-antigravity-status-badge"
  const ring = st?.installInProgress
    ? providerRing("working", "Installing", ringTestId)
    : agy.busy
      ? providerRing("working", "Checking", ringTestId)
      : errLine
        ? providerRing("alert", "Failed", ringTestId)
        : !installed
          ? providerRing("warn", "Not installed", ringTestId)
          : !enabled
            ? providerRing("idle", "Off", ringTestId)
            : !st?.configured
              ? providerRing("warn", "Log in needed", ringTestId)
              : st.ready
                ? providerRing("ok", hasUpdate ? "Ready, update available" : "Ready", ringTestId)
                : providerRing("warn", "Needs setup", ringTestId)

  const installButton = (label: string) =>
    providerAction(h, {
      label: st?.installInProgress ? "Installing…" : label,
      onClick: AppMsg.AntigravityClickedInstallCli(),
      testId: "app-antigravity-install-btn",
      disabled: agy.busy || st?.installInProgress === true
    })

  const fieldInput = (options: {
    readonly value: string
    readonly placeholder: string
    readonly ariaLabel: string
    readonly testId: string
    readonly onInput: (value: string) => AppMsg
  }) =>
    h.div.class("w-48").children(Input(h, { ...options, size: "sm", variant: "outline" }))

  const toggleRow = (options: {
    readonly key: string
    readonly label: string
    readonly checked: boolean
    readonly testId: string
    readonly onChange: (checked: boolean) => AppMsg
  }) =>
    SettingsRow(h, {
      key: options.key,
      label: options.label,
      control: Switch(h, {
        checked: options.checked,
        disabled: agy.busy,
        ariaLabel: options.label,
        testId: options.testId,
        onCheckedChange: options.onChange
      })
    })

  return ProviderBlock(h, model, {
    key: "app-settings-antigravity",
    testId: "app-settings-antigravity",
    name: "Antigravity",
    value: st?.tierName ?? null,
    valueTestId: "app-antigravity-tier-badge",
    ring,
    hint: {
      id: "app-settings-hint-antigravity",
      sentence: "Hand a task to Google Antigravity on this machine."
    },
    // Until it is installed, the one control installs it.
    control: !installed
      ? installButton("Install")
      : Switch(h, {
          checked: enabled,
          disabled: agy.busy,
          ariaLabel: "Enable Antigravity",
          testId: "app-antigravity-enable-switch",
          onCheckedChange: (checked) => AppMsg.AntigravityToggledEnabled({ enabled: checked })
        }),
    foldId: "provider-antigravity",
    foldRows: [
      installed
        ? SettingsRow(h, {
            key: "agy-version",
            pair: { primary: "Version", muted: st?.detectedVersion ?? undefined },
            control: installButton(
              hasUpdate ? `Update to ${st!.latestAvailableVersion}` : "Reinstall"
            )
          })
        : null,
      SettingsRow(h, {
        key: "agy-auth",
        label: "Log in with",
        control: providerChoice(h, {
          value: authMode,
          items: [
            ["oauth_personal", "Google"],
            ["oauth_business", "Gemini Enterprise"],
            ["vertex_adc", "Vertex AI"],
            ["api_key", "API key"]
          ],
          testId: (am) => `app-antigravity-auth-${am}`,
          onPick: (am) => AppMsg.AntigravityAuthModeSelected({ authMode: am }),
          disabled: agy.busy
        })
      }),
      authMode === "oauth_personal" || authMode === "oauth_business"
        ? SettingsRow(h, {
            key: "agy-login",
            label: "Google account",
            control: h.span.class("flex items-center gap-1").children(
              providerAction(h, {
                label: st?.loginInProgress ? "Waiting…" : "Log in",
                onClick: AppMsg.AntigravityClickedStartLogin(),
                testId: "app-antigravity-login-btn",
                disabled: agy.busy || !installed
              }),
              st?.loginInProgress
                ? providerAction(h, {
                    label: "Cancel",
                    onClick: AppMsg.AntigravityClickedCancelLogin(),
                    testId: "app-antigravity-cancel-login-btn"
                  })
                : null
            )
          })
        : null,
      SettingsRow(h, {
        key: "agy-profile",
        label: "Profile",
        control: providerChoice(h, {
          value: profileMode,
          items: [
            ["shared", "Shared"],
            ["isolated", "Isolated"]
          ],
          testId: (pm) => `app-antigravity-profile-${pm}`,
          onPick: (pm) => AppMsg.AntigravityProfileModeSelected({ profileMode: pm }),
          disabled: agy.busy
        })
      }),
      SettingsRow(h, {
        key: "agy-mode",
        label: "Mode",
        control: providerChoice(h, {
          value: agy.executionMode,
          items: [
            ["default", "Ask"],
            ["accept-edits", "Accept edits"],
            ["auto", "Auto"],
            ["plan", "Plan"]
          ],
          testId: (em) => `app-antigravity-mode-${em}`,
          onPick: (em) => AppMsg.AntigravityExecutionModeSelected({ executionMode: em }),
          disabled: agy.busy
        })
      }),
      SettingsRow(h, {
        key: "agy-effort",
        label: "Effort",
        control: providerChoice(h, {
          value: agy.effort,
          items: [
            ["", "Default"],
            ["low", "Low"],
            ["medium", "Medium"],
            ["high", "High"],
            ["max", "Max"]
          ],
          testId: (ef) => `app-antigravity-effort-${ef || "default"}`,
          onPick: (ef) => AppMsg.AntigravityEffortSelected({ effort: ef }),
          disabled: agy.busy
        })
      }),
      SettingsRow(h, {
        key: "agy-binary",
        label: "Program path",
        control: fieldInput({
          value: agy.binaryPathDraft,
          placeholder: st?.binaryPath || "agy",
          ariaLabel: "Antigravity program path",
          testId: "app-antigravity-binary-input",
          onInput: (value) => AppMsg.AntigravityDraftChanged({ field: "binaryPath", value })
        })
      }),
      SettingsRow(h, {
        key: "agy-model",
        label: "Model",
        control: fieldInput({
          value: agy.modelDraft,
          placeholder: "Default",
          ariaLabel: "Antigravity model",
          testId: "app-antigravity-model-input",
          onInput: (value) => AppMsg.AntigravityDraftChanged({ field: "model", value })
        })
      }),
      toggleRow({
        key: "agy-sandbox",
        label: "Run in a sandbox",
        checked: agy.enableSandbox,
        testId: "app-antigravity-sandbox-switch",
        onChange: (checked) => AppMsg.AntigravityToggledSandbox({ enableSandbox: checked })
      }),
      toggleRow({
        key: "agy-mcp",
        label: "Share MCP servers",
        checked: agy.shareMcpServers,
        testId: "app-antigravity-mcp-switch",
        onChange: (checked) => AppMsg.AntigravityToggledShareMcp({ shareMcpServers: checked })
      }),
      toggleRow({
        key: "agy-worktree",
        label: "Edit in a worktree",
        checked: agy.worktreeByDefault,
        testId: "app-antigravity-worktree-switch",
        onChange: (checked) =>
          AppMsg.AntigravityToggledWorktreeDefault({ worktreeByDefault: checked })
      }),
      toggleRow({
        key: "agy-autoresume",
        label: "Resume after limit resets",
        checked: agy.autoResumeAfterUsageLimit,
        testId: "app-antigravity-autoresume-switch",
        onChange: (checked) =>
          AppMsg.AntigravityToggledAutoResume({ autoResumeAfterUsageLimit: checked })
      })
    ],
    foldChildren: [
      // The code-paste fallback when the browser redirect does not finish.
      st?.awaitingAuthCodePaste || st?.loginInProgress
        ? providerFieldLine(
            h,
            Input(h, {
              value: agy.authCodeDraft,
              placeholder: "Paste the Google code",
              size: "sm",
              variant: "outline",
              ariaLabel: "Google authorization code",
              testId: "app-antigravity-auth-code-input",
              onInput: (value) => AppMsg.AntigravityDraftChanged({ field: "authCode", value })
            }),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "sm",
              disabled: agy.busy || agy.authCodeDraft.trim().length === 0,
              attrs: { "data-testid": "app-antigravity-auth-code-submit" },
              onClick: AppMsg.AntigravityClickedSubmitLoginCode(),
              children: "Submit code"
            })
          )
        : null,
      authMode === "api_key"
        ? providerFieldLine(
            h,
            Input(h, {
              value: agy.apiKeyDraft,
              placeholder: st?.hasApiKey ? "Key saved" : "AIza…",
              type: "password",
              size: "sm",
              variant: "outline",
              ariaLabel: "Gemini API key",
              testId: "app-antigravity-apikey-input",
              onInput: (value) => AppMsg.AntigravityDraftChanged({ field: "apiKey", value })
            }),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "sm",
              disabled: agy.busy || agy.apiKeyDraft.trim().length === 0,
              attrs: { "data-testid": "app-antigravity-apikey-save" },
              onClick: AppMsg.AntigravityClickedSaveApiKey(),
              children: "Save key"
            }),
            st?.hasApiKey
              ? providerAction(h, {
                  label: "Clear",
                  onClick: AppMsg.AntigravityClickedClearApiKey(),
                  testId: "app-antigravity-apikey-clear",
                  disabled: agy.busy
                })
              : null
          )
        : null,
      authMode === "vertex_adc"
        ? h.div.class("flex flex-wrap items-center gap-2").children(
            h.div.class("min-w-[160px] flex-1").children(
              Input(h, {
                value: agy.gcpProjectDraft,
                placeholder: "my-project",
                size: "sm",
                variant: "outline",
                ariaLabel: "Google Cloud project ID",
                testId: "app-antigravity-gcp-project-input",
                onInput: (value) => AppMsg.AntigravityDraftChanged({ field: "gcpProject", value })
              })
            ),
            h.div.class("w-36").children(
              Input(h, {
                value: agy.gcpLocationDraft,
                placeholder: "us-central1",
                size: "sm",
                variant: "outline",
                ariaLabel: "Google Cloud location",
                testId: "app-antigravity-gcp-location-input",
                onInput: (value) =>
                  AppMsg.AntigravityDraftChanged({ field: "gcpLocation", value })
              })
            )
          )
        : null,
      st && st.quotaBuckets.length > 0
        ? RowList(h, {
            label: "Usage",
            testId: "app-antigravity-quota-list",
            children: st.quotaBuckets.map((b, idx) =>
              SettingsRow(h, {
                key: `qb-${idx}-${b.bucketName}-${b.window}`,
                pair: { primary: b.modelGroup, muted: b.window },
                control: h.span
                  .class("oa-inline-pair-muted")
                  .children(`${Math.round(b.usedPercent)}% used`)
              })
            )
          })
        : null,
      providerActionLine(
        h,
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "sm",
          disabled: agy.busy,
          attrs: { "data-testid": "app-antigravity-save-config" },
          onClick: AppMsg.AntigravityClickedSaveConfig(),
          children: "Save"
        }),
        providerAction(h, {
          label: agy.busy ? "Testing…" : "Test",
          onClick: AppMsg.AntigravityClickedTest(),
          testId: "app-antigravity-test-btn",
          disabled: agy.busy
        })
      )
    ],
    error: errLine,
    errorKind: "general",
    errorTestId: "app-antigravity-error"
  })
}

/** MCP servers: one row with the count, the list and the add form under Advanced. */
export const renderCentralizedMcpSettingsCard = (h: Html.H<AppMsg>, model: AppModel) => {
  const mcp = model.mcp
  const snap = mcp.snapshot
  const servers = snap?.servers ?? []
  const excludedSet = new Set(snap?.excludedServerIds ?? [])
  const catalog = snap?.catalog ?? []
  const installedCatalogIds = new Set(
    servers.map((s) => s.catalogId).filter((x): x is string => x !== null)
  )
  const ringTestId = "app-mcp-status-ring"
  const ring = mcp.busy
    ? providerRing("working", "Working", ringTestId)
    : mcp.error
      ? providerRing("alert", "Failed", ringTestId)
      : servers.length > 0
        ? providerRing("ok", "Ready", ringTestId)
        : providerRing("idle", "None added", ringTestId)

  return ProviderBlock(h, model, {
    key: "app-settings-mcp",
    testId: "app-settings-mcp",
    name: "MCP",
    value: servers.length === 1 ? "1 server" : `${servers.length} servers`,
    valueTestId: "app-mcp-count-badge",
    ring,
    hint: {
      id: "app-settings-hint-mcp",
      name: "MCP servers",
      sentence: "Tools you add once, shared by every agent here."
    },
    control: providerAction(h, {
      label: "Add",
      onClick: openProviderFold("provider-mcp"),
      testId: "app-mcp-setup-btn"
    }),
    foldId: "provider-mcp",
    foldRows: [
      catalog.length > 0
        ? SettingsRow(h, {
            key: "mcp-catalog",
            label: "Suggested",
            testId: "app-mcp-catalog-row",
            control: h.span.class("flex flex-wrap items-center justify-end gap-1").children(
              ...catalog.map((c) => {
                const added = installedCatalogIds.has(c.catalogId)
                return Button(h, {
                  key: `mcp-cat-${c.catalogId}`,
                  color: "secondary",
                  variant: added ? "ghost" : "outline",
                  size: "xs",
                  disabled: mcp.busy || added,
                  attrs: { "data-testid": `app-mcp-catalog-add-${c.catalogId}` },
                  onClick: AppMsg.McpClickedAddCatalog({ catalogId: c.catalogId }),
                  children: c.displayName
                })
              })
            )
          })
        : null
    ],
    foldChildren: [
      servers.length > 0
        ? RowList(h, {
            label: "MCP servers",
            testId: "app-mcp-server-list",
            children: servers.map((srv) =>
              SettingsRow(h, {
                key: `mcp-srv-${srv.id}`,
                testId: `app-mcp-server-row-${srv.name}`,
                pair: {
                  primary: srv.displayName,
                  muted: srv.hasAccessToken ? `${srv.transport}, logged in` : srv.transport
                },
                control: h.span.class("flex items-center gap-1").children(
                  srv.supportsOAuth && !srv.hasAccessToken
                    ? providerAction(h, {
                        label: "Log in",
                        onClick: AppMsg.McpClickedStartOAuth({ serverId: srv.id }),
                        testId: `app-mcp-oauth-btn-${srv.name}`,
                        disabled: mcp.busy,
                        loading: mcp.busy
                      })
                    : null,
                  Switch(h, {
                    checked: srv.enabled && !excludedSet.has(srv.id),
                    disabled: mcp.busy,
                    ariaLabel: `Use ${srv.displayName} in this repository`,
                    testId: `app-mcp-repo-switch-${srv.name}`,
                    onCheckedChange: (checked) =>
                      AppMsg.McpToggledRepoServer({ serverId: srv.id, enabled: checked })
                  }),
                  providerAction(h, {
                    label: "Remove",
                    onClick: AppMsg.McpClickedRemoveServer({ serverId: srv.id }),
                    testId: `app-mcp-remove-btn-${srv.name}`,
                    disabled: mcp.busy
                  })
                )
              })
            )
          })
        : null,
      h.div.class("flex flex-wrap items-center gap-2").children(
        providerChoice(h, {
          value: mcp.customTransport,
          items: [
            ["http", "HTTP"],
            ["sse", "SSE"],
            ["stdio", "Command"]
          ],
          testId: (tr) => `app-mcp-transport-${tr}`,
          onPick: (tr) => AppMsg.McpCustomTransportSelected({ transport: tr }),
          disabled: mcp.busy
        }),
        h.div.class("w-32").children(
          Input(h, {
            value: mcp.customNameDraft,
            placeholder: "docs",
            size: "sm",
            variant: "outline",
            ariaLabel: "MCP server name",
            testId: "app-mcp-custom-name-input",
            onInput: (value) => AppMsg.McpCustomDraftChanged({ field: "name", value })
          })
        ),
        h.div.class("min-w-[180px] flex-1").children(
          Input(h, {
            value: mcp.customTargetDraft,
            placeholder:
              mcp.customTransport === "stdio" ? "npx -y my-mcp-server" : "https://mcp.example.com",
            size: "sm",
            variant: "outline",
            ariaLabel: "MCP server command or URL",
            testId: "app-mcp-custom-target-input",
            onInput: (value) => AppMsg.McpCustomDraftChanged({ field: "target", value })
          })
        ),
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "sm",
          disabled: mcp.busy,
          loading: mcp.busy,
          attrs: { "data-testid": "app-mcp-custom-add-btn" },
          onClick: AppMsg.McpClickedAddCustom(),
          children: "Add server"
        })
      )
    ],
    error: mcp.error,
    errorKind: "general",
    errorTestId: "app-mcp-error"
  })
}
