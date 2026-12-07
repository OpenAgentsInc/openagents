// Firm reason: 6 (Focused @effect/ui update handlers for Google Antigravity & centralized MCP settings #14345).
import { toggleSettingsAdvanced } from "@openagentsinc/ui/workbench"
import type { AppAntigravityPrefsSnapshot, AppAntigravityUiState } from "../antigravityAndMcpSchemas.ts"
import {
  cancelAntigravityLoginCmd,
  clearAntigravityApiKeyCmd,
  installAntigravityCliCmd,
  mcpAddCatalogServerCmd,
  mcpRemoveServerCmd,
  mcpSetRepoEnabledCmd,
  mcpStartOAuthCmd,
  mcpUpsertCustomServerCmd,
  saveAntigravityApiKeyCmd,
  saveAntigravityDelegateConfigCmd,
  startAntigravityLoginCmd,
  submitAntigravityLoginCodeCmd,
  testAntigravityDelegateCmd
} from "../delegateCommands.ts"
import { defineAppUpdateHandlers } from "./types.ts"

function applyAgyPrefsToUi(
  prev: AppAntigravityUiState,
  prefs?: AppAntigravityPrefsSnapshot | null
): AppAntigravityUiState {
  if (!prefs) return prev
  return {
    ...prev,
    binaryPathDraft: prefs.binaryPath,
    modelDraft: prefs.model,
    effort: prefs.effort,
    executionMode: prefs.executionMode,
    enableSandbox: prefs.enableSandbox,
    gcpProjectDraft: prefs.gcpProject,
    gcpLocationDraft: prefs.gcpLocation,
    shareMcpServers: prefs.shareMcpServers,
    worktreeByDefault: prefs.worktreeByDefault,
    autoResumeAfterUsageLimit: prefs.autoResumeAfterUsageLimit,
    disableTelemetry: prefs.disableTelemetry
  }
}

export const antigravityAndMcpHandlers = defineAppUpdateHandlers({
  AntigravityStatusReceived: ($, { status, prefs }) =>
    $.evolve({
      antigravity: {
        ...applyAgyPrefsToUi($.model.antigravity, prefs),
        status,
        error: status.error
      }
    }),

  AntigravityToggledEnabled: ($, { enabled }) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, busy: true, error: null }
    }).run(saveAntigravityDelegateConfigCmd.make({ enabled })),

  AntigravityAuthModeSelected: ($, { authMode }) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, busy: true, error: null }
    }).run(saveAntigravityDelegateConfigCmd.make({ authMode })),

  AntigravityProfileModeSelected: ($, { profileMode }) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, busy: true, error: null }
    }).run(saveAntigravityDelegateConfigCmd.make({ profileMode })),

  AntigravityExecutionModeSelected: ($, { executionMode }) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, executionMode, busy: true, error: null }
    }).run(saveAntigravityDelegateConfigCmd.make({ executionMode })),

  AntigravityEffortSelected: ($, { effort }) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, effort, busy: true, error: null }
    }).run(saveAntigravityDelegateConfigCmd.make({ effort })),

  AntigravityToggledSandbox: ($, { enableSandbox }) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, enableSandbox, busy: true, error: null }
    }).run(saveAntigravityDelegateConfigCmd.make({ enableSandbox })),

  AntigravityToggledShareMcp: ($, { shareMcpServers }) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, shareMcpServers, busy: true, error: null }
    }).run(saveAntigravityDelegateConfigCmd.make({ shareMcpServers })),

  AntigravityToggledWorktreeDefault: ($, { worktreeByDefault }) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, worktreeByDefault, busy: true, error: null }
    }).run(saveAntigravityDelegateConfigCmd.make({ worktreeByDefault })),

  AntigravityToggledAutoResume: ($, { autoResumeAfterUsageLimit }) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, autoResumeAfterUsageLimit, busy: true, error: null }
    }).run(saveAntigravityDelegateConfigCmd.make({ autoResumeAfterUsageLimit })),

  AntigravityDraftChanged: ($, { field, value }) => {
    const cur = $.model.antigravity
    const next: AppAntigravityUiState =
      field === "binaryPath"
        ? { ...cur, binaryPathDraft: value, error: null }
        : field === "model"
          ? { ...cur, modelDraft: value, error: null }
          : field === "gcpProject"
            ? { ...cur, gcpProjectDraft: value, error: null }
            : field === "gcpLocation"
              ? { ...cur, gcpLocationDraft: value, error: null }
              : field === "apiKey"
                ? { ...cur, apiKeyDraft: value, error: null }
                : { ...cur, authCodeDraft: value, error: null }
    return $.evolve({ antigravity: next })
  },

  AntigravityClickedInstallCli: ($) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, busy: true, error: null }
    }).run(installAntigravityCliCmd.make()),

  AntigravityClickedStartLogin: ($) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, busy: true, error: null }
    }).run(startAntigravityLoginCmd.make()),

  AntigravityClickedSubmitLoginCode: ($) => {
    const code = $.model.antigravity.authCodeDraft.trim()
    if (!code) return $.model
    return $.evolve({
      antigravity: { ...$.model.antigravity, busy: true, error: null }
    }).run(submitAntigravityLoginCodeCmd.make({ code }))
  },

  AntigravityClickedCancelLogin: ($) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, busy: true, authorizeUrl: null, error: null }
    }).run(cancelAntigravityLoginCmd.make()),

  AntigravityClickedSaveConfig: ($) => {
    const a = $.model.antigravity
    return $.evolve({
      antigravity: { ...a, busy: true, error: null }
    }).run(
      saveAntigravityDelegateConfigCmd.make({
        binaryPath: a.binaryPathDraft.trim(),
        model: a.modelDraft.trim(),
        effort: a.effort,
        executionMode: a.executionMode,
        enableSandbox: a.enableSandbox,
        gcpProject: a.gcpProjectDraft.trim(),
        gcpLocation: a.gcpLocationDraft.trim() || "global",
        shareMcpServers: a.shareMcpServers,
        worktreeByDefault: a.worktreeByDefault,
        autoResumeAfterUsageLimit: a.autoResumeAfterUsageLimit,
        disableTelemetry: a.disableTelemetry
      })
    )
  },

  AntigravityClickedSaveApiKey: ($) => {
    const apiKey = $.model.antigravity.apiKeyDraft.trim()
    if (!apiKey) return $.model
    return $.evolve({
      antigravity: { ...$.model.antigravity, busy: true, error: null }
    }).run(saveAntigravityApiKeyCmd.make({ apiKey }))
  },

  AntigravityClickedClearApiKey: ($) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, busy: true, error: null }
    }).run(clearAntigravityApiKeyCmd.make()),

  AntigravityClickedTest: ($) =>
    $.evolve({
      antigravity: { ...$.model.antigravity, busy: true, error: null }
    }).run(testAntigravityDelegateCmd.make()),

  AntigravityActionSettled: (
    $,
    { status, prefs, authorizeUrl, clearApiKeyDraft, clearAuthCodeDraft, error }
  ) => {
    const base = applyAgyPrefsToUi($.model.antigravity, prefs)
    return $.evolve({
      antigravity: {
        ...base,
        busy: false,
        error,
        ...(status !== null ? { status } : {}),
        ...(authorizeUrl !== undefined ? { authorizeUrl } : {}),
        ...(clearApiKeyDraft ? { apiKeyDraft: "" } : {}),
        ...(clearAuthCodeDraft ? { authCodeDraft: "" } : {})
      }
    })
  },

  RequestedOpenAntigravitySettings: ($) => {
    if (typeof document !== "undefined") {
      queueMicrotask(() => {
        const el = document.querySelector<HTMLElement>('[data-testid="app-settings-antigravity"]')
        if (el && typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ behavior: "smooth", block: "nearest" })
        }
      })
    }
    return $.evolve({
      settingsOpen: true,
      settingsAdvancedOpen: toggleSettingsAdvanced($.model.settingsAdvancedOpen, "provider-antigravity", true),
      attachmentError: null
    })
  },

  McpStateReceived: ($, { snapshot }) =>
    $.evolve({
      mcp: {
        ...$.model.mcp,
        snapshot,
        error: null
      }
    }),

  McpClickedAddCatalog: ($, { catalogId }) =>
    $.evolve({
      mcp: { ...$.model.mcp, busy: true, error: null }
    }).run(mcpAddCatalogServerCmd.make({ catalogId })),

  McpCustomTransportSelected: ($, { transport }) =>
    $.evolve({
      mcp: { ...$.model.mcp, customTransport: transport, error: null }
    }),

  McpCustomDraftChanged: ($, { field, value }) => {
    const cur = $.model.mcp
    return $.evolve({
      mcp:
        field === "name"
          ? { ...cur, customNameDraft: value, error: null }
          : field === "target"
            ? { ...cur, customTargetDraft: value, error: null }
            : { ...cur, customTokenDraft: value, error: null }
    })
  },

  McpClickedAddCustom: ($) => {
    const name = $.model.mcp.customNameDraft.trim()
    const target = $.model.mcp.customTargetDraft.trim()
    if (!name || !target) {
      return $.evolve({
        mcp: { ...$.model.mcp, error: "Enter both a server name and command/URL." }
      })
    }
    const tok = $.model.mcp.customTokenDraft.trim()
    return $.evolve({
      mcp: { ...$.model.mcp, busy: true, error: null }
    }).run(
      mcpUpsertCustomServerCmd.make({
        name,
        transport: $.model.mcp.customTransport,
        target,
        ...(tok ? { accessToken: tok } : {})
      })
    )
  },

  McpClickedRemoveServer: ($, { serverId }) =>
    $.evolve({
      mcp: { ...$.model.mcp, busy: true, error: null }
    }).run(mcpRemoveServerCmd.make({ serverId })),

  McpToggledRepoServer: ($, { serverId, enabled }) =>
    $.evolve({
      mcp: { ...$.model.mcp, busy: true, error: null }
    }).run(
      mcpSetRepoEnabledCmd.make({
        serverId,
        enabled,
        repoRoot: $.model.cwd || $.model.mcp.snapshot?.repoRoot || ""
      })
    ),

  McpClickedStartOAuth: ($, { serverId }) =>
    $.evolve({
      mcp: { ...$.model.mcp, busy: true, error: null }
    }).run(mcpStartOAuthCmd.make({ serverId })),

  McpActionSettled: ($, { snapshot, clearCustomForm, error }) =>
    $.evolve({
      mcp: {
        ...$.model.mcp,
        busy: false,
        error,
        ...(snapshot !== null ? { snapshot } : {}),
        ...(clearCustomForm
          ? { customNameDraft: "", customTargetDraft: "", customTokenDraft: "" }
          : {})
      }
    })
})
