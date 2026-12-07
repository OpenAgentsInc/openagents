// Firm reason: 6 (Approved @openagentsinc/ui Settings cards for Google Antigravity & Centralized Local MCP Server Manager #14345).
import { Icon } from "@openagentsinc/ui/icons"
import { Html } from "effect/ui/html"
import { Badge, Button, Input, Switch } from "@openagentsinc/ui/primitives"
import { AppMsg } from "../msg.ts"
import type { AppModel } from "../schemas.ts"

export const renderAntigravitySettingsCard = (h: Html.H<AppMsg>, model: AppModel) => {
  const agy = model.antigravity
  const st = agy.status
  const enabled = st?.enabled === true
  const authMode = st?.authMode ?? "oauth_personal"
  const profileMode = st?.profileMode ?? "shared"
  const hasUpdate =
    Boolean(st?.installed) &&
    Boolean(st?.detectedVersion) &&
    Boolean(st?.latestAvailableVersion) &&
    st!.detectedVersion !== st!.latestAvailableVersion

  const statusBadge: {
    readonly label: string
    readonly color: "secondary" | "success" | "warning" | "danger" | "info"
  } = st?.installInProgress || agy.busy
    ? { label: st?.installInProgress ? "Installing…" : "Checking…", color: "info" }
    : !st?.installed
      ? { label: "Not installed", color: "warning" }
      : !enabled
        ? {
            label: st.detectedVersion ? `Installed · v${st.detectedVersion}` : "Disabled",
            color: "secondary"
          }
        : !st.configured
          ? { label: "Login required", color: "warning" }
          : hasUpdate
            ? { label: `Update available (${st.latestAvailableVersion})`, color: "info" }
            : st.ready
              ? {
                  label: st.detectedVersion ? `Ready · v${st.detectedVersion}` : "Ready",
                  color: "success"
                }
              : { label: "Needs setup", color: "warning" }

  const errLine = agy.error ?? st?.error ?? null

  return h.section
    .key("app-settings-antigravity")
    .class("oa-app-local-card")
    .attrs({ "data-testid": "app-settings-antigravity" })
    .children(
      h.div.class("oa-app-local-header").children(
        h.div.class("flex flex-col gap-0.5 min-w-0").children(
          h.div.class("flex flex-wrap items-center gap-2").children(
            h.h3
              .class("text-sm font-semibold text-primary")
              .children("Google Antigravity (ACP Coding Agent)"),
            Badge(h, {
              color: statusBadge.color,
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "app-antigravity-status-badge" },
              children: statusBadge.label
            }),
            st?.tierName
              ? Badge(h, {
                  color: "info",
                  variant: "outline",
                  size: "sm",
                  pill: true,
                  attrs: { "data-testid": "app-antigravity-tier-badge" },
                  children: st.tierName
                })
              : null
          ),
          h.p
            .class("text-xs text-secondary")
            .children(
              "Run Google Antigravity (`agy`) locally via Agent Client Protocol (`--process-per-session`), invoke `delegate_antigravity`, or run directly via `/agy` and `@agy`."
            )
        ),
        Switch(h, {
          checked: enabled,
          disabled: agy.busy,
          ariaLabel: "Enable Google Antigravity",
          testId: "app-antigravity-enable-switch",
          onCheckedChange: (checked) => AppMsg.AntigravityToggledEnabled({ enabled: checked })
        })
      ),
      h.div.class("flex flex-col gap-2 pt-1").children(
        // CLI Install / Update & Google Sign-in Bar
        h.div.class("flex flex-wrap items-center gap-2").children(
          Button(h, {
            color: !st?.installed || hasUpdate ? "primary" : "secondary",
            variant: !st?.installed || hasUpdate ? "solid" : "outline",
            size: "xs",
            disabled: agy.busy || st?.installInProgress === true,
            attrs: { "data-testid": "app-antigravity-install-btn" },
            onClick: AppMsg.AntigravityClickedInstallCli(),
            children: st?.installInProgress
              ? "Installing…"
              : !st?.installed
                ? "Install Antigravity CLI"
                : hasUpdate
                  ? `Update CLI (${st.latestAvailableVersion})`
                  : "Reinstall / Check CLI"
          }),
          authMode === "oauth_personal" || authMode === "oauth_business"
            ? Button(h, {
                color: "primary",
                variant: "outline",
                size: "xs",
                disabled: agy.busy || !st?.installed,
                attrs: { "data-testid": "app-antigravity-login-btn" },
                onClick: AppMsg.AntigravityClickedStartLogin(),
                children: st?.loginInProgress ? "Waiting for Google login…" : "Log in with Google"
              })
            : null,
          st?.loginInProgress
            ? Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                attrs: { "data-testid": "app-antigravity-cancel-login-btn" },
                onClick: AppMsg.AntigravityClickedCancelLogin(),
                children: "Cancel login"
              })
            : null,
          h.span.class("text-xs text-secondary pl-1").children("Profile:"),
          ...(
            [
              ["shared", "Shared (~/.gemini)"],
              ["isolated", "Isolated"]
            ] as const
          ).map(([pm, label]) =>
            Button(h, {
              key: `agy-prof-${pm}`,
              color: profileMode === pm ? "primary" : "secondary",
              variant: profileMode === pm ? "solid" : "outline",
              size: "xs",
              disabled: agy.busy,
              attrs: { "data-testid": `app-antigravity-profile-${pm}` },
              onClick: AppMsg.AntigravityProfileModeSelected({ profileMode: pm }),
              children: label
            })
          )
        ),

        // Auth Mode Switcher
        h.div.class("flex flex-wrap items-center gap-2").children(
          h.span.class("text-xs text-secondary").children("Auth:"),
          ...(
            [
              ["oauth_personal", "Google Account"],
              ["oauth_business", "Gemini Enterprise"],
              ["vertex_adc", "Vertex AI"],
              ["api_key", "API Key"]
            ] as const
          ).map(([am, label]) =>
            Button(h, {
              key: `agy-auth-${am}`,
              color: authMode === am ? "primary" : "secondary",
              variant: authMode === am ? "solid" : "outline",
              size: "xs",
              disabled: agy.busy,
              attrs: { "data-testid": `app-antigravity-auth-${am}` },
              onClick: AppMsg.AntigravityAuthModeSelected({ authMode: am }),
              children: label
            })
          )
        ),

        // OAuth Code-Paste Fallback when headless / callback port blocked
        st?.awaitingAuthCodePaste || st?.loginInProgress
          ? h.div.class("flex items-center gap-2").children(
              h.div.class("flex-1 min-w-0").children(
                Input(h, {
                  value: agy.authCodeDraft,
                  placeholder: "Paste Google authorization code if browser redirect did not complete",
                  size: "sm",
                  variant: "outline",
                  ariaLabel: "Google Antigravity authorization code",
                  testId: "app-antigravity-auth-code-input",
                  onInput: (value) =>
                    AppMsg.AntigravityDraftChanged({ field: "authCode", value })
                })
              ),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "sm",
                disabled: agy.busy || agy.authCodeDraft.trim().length === 0,
                attrs: { "data-testid": "app-antigravity-auth-code-submit" },
                onClick: AppMsg.AntigravityClickedSubmitLoginCode(),
                children: "Submit Code"
              })
            )
          : null,

        // API Key Mode Input
        authMode === "api_key"
          ? h.div.class("flex items-center gap-2").children(
              h.div.class("flex-1 min-w-0").children(
                Input(h, {
                  value: agy.apiKeyDraft,
                  placeholder: st?.hasApiKey
                    ? "Gemini API key saved — enter a new key to replace"
                    : "AIzaSy...",
                  type: "password",
                  size: "sm",
                  variant: "outline",
                  ariaLabel: "Antigravity Gemini API key",
                  testId: "app-antigravity-apikey-input",
                  onInput: (value) =>
                    AppMsg.AntigravityDraftChanged({ field: "apiKey", value })
                })
              ),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "sm",
                disabled: agy.busy || agy.apiKeyDraft.trim().length === 0,
                attrs: { "data-testid": "app-antigravity-apikey-save" },
                onClick: AppMsg.AntigravityClickedSaveApiKey(),
                children: "Save Key"
              }),
              st?.hasApiKey
                ? Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "sm",
                    disabled: agy.busy,
                    attrs: { "data-testid": "app-antigravity-apikey-clear" },
                    onClick: AppMsg.AntigravityClickedClearApiKey(),
                    children: "Clear"
                  })
                : null
            )
          : null,

        // Vertex AI Project & Location Inputs
        authMode === "vertex_adc"
          ? h.div.class("flex flex-wrap items-center gap-2").children(
              h.div.class("flex-1 min-w-[160px]").children(
                Input(h, {
                  value: agy.gcpProjectDraft,
                  placeholder: "GOOGLE_CLOUD_PROJECT",
                  size: "sm",
                  variant: "outline",
                  ariaLabel: "Google Cloud Project ID",
                  testId: "app-antigravity-gcp-project-input",
                  onInput: (value) =>
                    AppMsg.AntigravityDraftChanged({ field: "gcpProject", value })
                })
              ),
              h.div.class("w-36").children(
                Input(h, {
                  value: agy.gcpLocationDraft,
                  placeholder: "global / us-central1",
                  size: "sm",
                  variant: "outline",
                  ariaLabel: "Google Cloud Location",
                  testId: "app-antigravity-gcp-location-input",
                  onInput: (value) =>
                    AppMsg.AntigravityDraftChanged({ field: "gcpLocation", value })
                })
              )
            )
          : null,

        // Execution Mode & Effort Selectors
        h.div.class("flex flex-wrap items-center gap-2").children(
          h.span.class("text-xs text-secondary").children("Mode:"),
          ...(
            [
              ["default", "Ask"],
              ["accept-edits", "Accept edits"],
              ["auto", "Auto"],
              ["plan", "Plan"]
            ] as const
          ).map(([em, label]) =>
            Button(h, {
              key: `agy-mode-${em}`,
              color: agy.executionMode === em ? "primary" : "secondary",
              variant: agy.executionMode === em ? "solid" : "outline",
              size: "xs",
              disabled: agy.busy,
              attrs: { "data-testid": `app-antigravity-mode-${em}` },
              onClick: AppMsg.AntigravityExecutionModeSelected({ executionMode: em }),
              children: label
            })
          ),
          h.span.class("text-xs text-secondary pl-2").children("Effort:"),
          ...(
            [
              ["", "Default"],
              ["low", "Low"],
              ["medium", "Medium"],
              ["high", "High"],
              ["max", "Max"]
            ] as const
          ).map(([ef, label]) =>
            Button(h, {
              key: `agy-effort-${ef || "default"}`,
              color: agy.effort === ef ? "primary" : "secondary",
              variant: agy.effort === ef ? "solid" : "outline",
              size: "xs",
              disabled: agy.busy,
              attrs: { "data-testid": `app-antigravity-effort-${ef || "default"}` },
              onClick: AppMsg.AntigravityEffortSelected({ effort: ef }),
              children: label
            })
          )
        ),

        // Binary Override, Model Override, Save & Test
        h.div.class("flex flex-wrap items-center gap-2").children(
          h.div.class("flex-1 min-w-[160px]").children(
            Input(h, {
              value: agy.binaryPathDraft,
              placeholder: st?.binaryPath || "Managed `~/.openagents/runtimes/antigravity` or PATH",
              size: "sm",
              variant: "outline",
              ariaLabel: "Antigravity CLI binary path",
              testId: "app-antigravity-binary-input",
              onInput: (value) =>
                AppMsg.AntigravityDraftChanged({ field: "binaryPath", value })
            })
          ),
          h.div.class("w-44").children(
            Input(h, {
              value: agy.modelDraft,
              placeholder: "Model (CLI default)",
              size: "sm",
              variant: "outline",
              ariaLabel: "Antigravity default model",
              testId: "app-antigravity-model-input",
              onInput: (value) => AppMsg.AntigravityDraftChanged({ field: "model", value })
            })
          ),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            disabled: agy.busy,
            attrs: { "data-testid": "app-antigravity-save-config" },
            onClick: AppMsg.AntigravityClickedSaveConfig(),
            children: "Save"
          }),
          Button(h, {
            color: "primary",
            variant: "outline",
            size: "sm",
            disabled: agy.busy,
            attrs: { "data-testid": "app-antigravity-test-btn" },
            onClick: AppMsg.AntigravityClickedTest(),
            children: agy.busy ? "Testing…" : "Test Connection"
          })
        ),

        // Live Quota Buckets (`5h` & `weekly`)
        st && st.quotaBuckets.length > 0
          ? h.div
              .class("flex flex-col gap-1 pt-0.5")
              .attrs({ "data-testid": "app-antigravity-quota-list" })
              .children(
                ...st.quotaBuckets.map((b, idx) =>
                  h.div
                    .key(`qb-${idx}-${b.bucketName}-${b.window}`)
                    .class("flex items-center justify-between gap-2 text-xs text-secondary")
                    .children(
                      h.span.children(`${b.modelGroup} (${b.window})`),
                      h.span
                        .class("font-mono")
                        .children(`${Math.round(b.usedPercent)}% used`)
                    )
                )
              )
          : null,

        // Safety, MCP Fan-out, Worktree & Auto-Resume Switches
        h.div.class("flex items-center justify-between gap-2 pt-0.5").children(
          h.span
            .class("text-xs text-secondary")
            .children("Run Antigravity subprocesses inside Seatbelt / Landlock OS sandbox"),
          Switch(h, {
            checked: agy.enableSandbox,
            disabled: agy.busy,
            ariaLabel: "Enable Antigravity OS sandbox",
            testId: "app-antigravity-sandbox-switch",
            onCheckedChange: (checked) =>
              AppMsg.AntigravityToggledSandbox({ enableSandbox: checked })
          })
        ),
        h.div.class("flex items-center justify-between gap-2").children(
          h.span
            .class("text-xs text-secondary")
            .children("Share centralized OpenAgents & workspace MCP servers (`httpMcp`)"),
          Switch(h, {
            checked: agy.shareMcpServers,
            disabled: agy.busy,
            ariaLabel: "Share centralized MCP servers with Antigravity",
            testId: "app-antigravity-mcp-switch",
            onCheckedChange: (checked) =>
              AppMsg.AntigravityToggledShareMcp({ shareMcpServers: checked })
          })
        ),
        h.div.class("flex items-center justify-between gap-2").children(
          h.span
            .class("text-xs text-secondary")
            .children("Isolate delegated edits in a git worktree by default"),
          Switch(h, {
            checked: agy.worktreeByDefault,
            disabled: agy.busy,
            ariaLabel: "Isolate Antigravity edits in git worktree by default",
            testId: "app-antigravity-worktree-switch",
            onCheckedChange: (checked) =>
              AppMsg.AntigravityToggledWorktreeDefault({ worktreeByDefault: checked })
          })
        ),
        h.div.class("flex items-center justify-between gap-2").children(
          h.span
            .class("text-xs text-secondary")
            .children("Auto-resume paused turns when 5-hour or weekly quota resets"),
          Switch(h, {
            checked: agy.autoResumeAfterUsageLimit,
            disabled: agy.busy,
            ariaLabel: "Auto-resume Antigravity turns after quota reset",
            testId: "app-antigravity-autoresume-switch",
            onCheckedChange: (checked) =>
              AppMsg.AntigravityToggledAutoResume({ autoResumeAfterUsageLimit: checked })
          })
        ),

        errLine
          ? h.div
              .class("text-xs text-danger")
              .attrs({ "data-testid": "app-antigravity-error" })
              .children(errLine)
          : null
      )
    )
}

export const renderCentralizedMcpSettingsCard = (h: Html.H<AppMsg>, model: AppModel) => {
  const mcp = model.mcp
  const snap = mcp.snapshot
  const servers = snap?.servers ?? []
  const excludedSet = new Set(snap?.excludedServerIds ?? [])
  const catalog = snap?.catalog ?? []
  const installedCatalogIds = new Set(
    servers.map((s) => s.catalogId).filter((x): x is string => x !== null)
  )

  return h.section
    .key("app-settings-mcp")
    .class("oa-app-local-card")
    .attrs({ "data-testid": "app-settings-mcp" })
    .children(
      h.div.class("oa-app-local-header").children(
        h.div.class("flex flex-col gap-0.5 min-w-0").children(
          h.div.class("flex items-center gap-2").children(
            h.h3
              .class("text-sm font-semibold text-primary")
              .children("MCP Servers (Workspace & Multi-Agent)"),
            Badge(h, {
              color: servers.length > 0 ? "success" : "secondary",
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "app-mcp-count-badge" },
              children: `${servers.length} configured`
            })
          ),
          h.p
            .class("text-xs text-secondary")
            .children(
              "Add local or OAuth MCP servers once and share them across OpenAgents, Antigravity, and Claude Code with per-repository toggles."
            )
        )
      ),
      h.div.class("flex flex-col gap-2 pt-1").children(
        // Recommended Catalog
        catalog.length > 0
          ? h.div
              .class("flex flex-wrap items-center gap-1.5")
              .attrs({ "data-testid": "app-mcp-catalog-row" })
              .children(
                h.span.class("text-xs text-secondary").children("Recommended:"),
                ...catalog.map((c) => {
                  const added = installedCatalogIds.has(c.catalogId)
                  return Button(h, {
                    key: `mcp-cat-${c.catalogId}`,
                    color: added ? "secondary" : "primary",
                    variant: added ? "ghost" : "outline",
                    size: "xs",
                    disabled: mcp.busy || added,
                    attrs: { "data-testid": `app-mcp-catalog-add-${c.catalogId}` },
                    onClick: AppMsg.McpClickedAddCatalog({ catalogId: c.catalogId }),
                    children: added
                      ? [Icon(h, { name: "check", size: 12 }), h.span(c.displayName)]
                      : [Icon(h, { name: "plus", size: 12 }), h.span(c.displayName)]
                  })
                })
              )
          : null,

        // Configured Servers with Per-Repository Toggle & OAuth Connect
        servers.length > 0
          ? h.div
              .class("flex flex-col gap-1.5 pt-0.5")
              .attrs({ "data-testid": "app-mcp-server-list" })
              .children(
                ...servers.map((srv) => {
                  const enabledForRepo = srv.enabled && !excludedSet.has(srv.id)
                  return h.div
                    .key(`mcp-srv-${srv.id}`)
                    .class("flex flex-wrap items-center justify-between gap-2 py-1")
                    .attrs({ "data-testid": `app-mcp-server-row-${srv.name}` })
                    .children(
                      h.div.class("flex items-center gap-2 min-w-0").children(
                        h.span
                          .class("text-xs font-medium text-primary")
                          .children(srv.displayName),
                        Badge(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          children: srv.transport
                        }),
                        srv.hasAccessToken
                          ? Badge(h, {
                              color: "success",
                              variant: "soft",
                              size: "sm",
                              children: "Logged in"
                            })
                          : null
                      ),
                      h.div.class("flex items-center gap-2").children(
                        srv.supportsOAuth && !srv.hasAccessToken
                          ? Button(h, {
                              color: "primary",
                              variant: "outline",
                              size: "xs",
                              disabled: mcp.busy,
                              attrs: { "data-testid": `app-mcp-oauth-btn-${srv.name}` },
                              onClick: AppMsg.McpClickedStartOAuth({ serverId: srv.id }),
                              children: "Connect OAuth"
                            })
                          : null,
                        Switch(h, {
                          checked: enabledForRepo,
                          disabled: mcp.busy,
                          ariaLabel: `Enable ${srv.displayName} for current repository`,
                          testId: `app-mcp-repo-switch-${srv.name}`,
                          onCheckedChange: (checked) =>
                            AppMsg.McpToggledRepoServer({ serverId: srv.id, enabled: checked })
                        }),
                        Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "xs",
                          disabled: mcp.busy,
                          attrs: { "data-testid": `app-mcp-remove-btn-${srv.name}` },
                          onClick: AppMsg.McpClickedRemoveServer({ serverId: srv.id }),
                          children: "Remove"
                        })
                      )
                    )
                })
              )
          : null,

        // Add Custom MCP Server Form
        h.div.class("flex flex-wrap items-center gap-2 pt-1").children(
          ...(
            [
              ["http", "HTTP"],
              ["sse", "SSE"],
              ["stdio", "Stdio"]
            ] as const
          ).map(([tr, label]) =>
            Button(h, {
              key: `mcp-tr-${tr}`,
              color: mcp.customTransport === tr ? "primary" : "secondary",
              variant: mcp.customTransport === tr ? "solid" : "outline",
              size: "xs",
              disabled: mcp.busy,
              attrs: { "data-testid": `app-mcp-transport-${tr}` },
              onClick: AppMsg.McpCustomTransportSelected({ transport: tr }),
              children: label
            })
          ),
          h.div.class("w-32").children(
            Input(h, {
              value: mcp.customNameDraft,
              placeholder: "Server name",
              size: "sm",
              variant: "outline",
              ariaLabel: "Custom MCP server name",
              testId: "app-mcp-custom-name-input",
              onInput: (value) => AppMsg.McpCustomDraftChanged({ field: "name", value })
            })
          ),
          h.div.class("flex-1 min-w-[180px]").children(
            Input(h, {
              value: mcp.customTargetDraft,
              placeholder:
                mcp.customTransport === "stdio"
                  ? "npx -y @modelcontextprotocol/server-..."
                  : "https://mcp.example.com/mcp",
              size: "sm",
              variant: "outline",
              ariaLabel: "Custom MCP server command or URL",
              testId: "app-mcp-custom-target-input",
              onInput: (value) => AppMsg.McpCustomDraftChanged({ field: "target", value })
            })
          ),
          Button(h, {
            color: "primary",
            variant: "outline",
            size: "sm",
            disabled: mcp.busy,
            attrs: { "data-testid": "app-mcp-custom-add-btn" },
            onClick: AppMsg.McpClickedAddCustom(),
            children: "Add Server"
          })
        ),

        mcp.error
          ? h.div
              .class("text-xs text-danger")
              .attrs({ "data-testid": "app-mcp-error" })
              .children(mcp.error)
          : null
      )
    )
}
