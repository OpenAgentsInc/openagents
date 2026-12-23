import { Html } from "effect/ui/html"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import { RingGlyph } from "@openagentsinc/ui"
import { Alert, Button, Dialog, Select } from "@openagentsinc/ui/primitives"
import { hasElectronIdeBridge, isElectronLocalModelHost } from "../bridge.ts"
import { DesktopMobilePairingSection } from "../../components/DesktopMobilePairingSection.ts"
import {
  formatLocalBytes,
  formatLocalEta,
  formatLocalHardwareSummary,
  formatLocalSpeed
} from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import type { AppModel } from "../schemas.ts"
import { APP_PERSONAL_TEAM_VALUE } from "../teamsProjectsState.ts"

export const renderAppSettingsDialog = (h: Html.H<AppMsg>, model: AppModel) => {
  if (!model.settingsOpen) return null

  const isDesktop = isElectronLocalModelHost()
  const isSignedIn = model.authState === "signed_in"
  const activeTeams = model.tp.teams.filter((t) => t.status !== "archived")
  const activeTeam =
    model.tp.activeTeamId !== null
      ? activeTeams.find((t) => t.id === model.tp.activeTeamId) ?? null
      : null
  const workspaceItems = [
    { value: APP_PERSONAL_TEAM_VALUE, label: "Personal" },
    ...activeTeams.map((t) => ({ value: t.id, label: t.name }))
  ]
  const balanceText = formatUsdCredits(Math.max(0, model.credits.balanceUsdMicros))
  const billingLabel = activeTeam !== null ? activeTeam.name : "Credits"

  const lm = model.localModel
  const qwen4Variants = lm ? lm.variants.filter((v) => v.modelFamily === "qwen4-35b-a3b") : []
  const localVariants = qwen4Variants.length > 0 ? qwen4Variants : (lm?.variants ?? [])
  const activeLocalVariantId =
    (qwen4Variants.length > 0 ? lm?.qwen4?.activeVariantId : lm?.activeVariantId) ??
    localVariants[0]?.id ??
    ""
  const activeVariant =
    localVariants.find((v) => v.id === activeLocalVariantId) ?? localVariants[0] ?? null
  const dl = lm?.download ?? null
  const dlMatchesActive =
    dl !== null &&
    activeVariant !== null &&
    dl.variantId !== null &&
    (dl.variantId === activeVariant.id ||
      (activeVariant.modelFamily === "qwen4-35b-a3b" && dl.variantId.startsWith("qwen4-")))
  const isDownloading =
    activeVariant?.state === "downloading" ||
    (dlMatchesActive && dl?.phase === "downloading")
  const isVerifying =
    activeVariant?.state === "verifying" ||
    (dlMatchesActive && dl?.phase === "verifying")
  const isPaused =
    !isDownloading &&
    !isVerifying &&
    (activeVariant?.state === "paused" || (dlMatchesActive && dl?.phase === "paused"))
  const localError = model.localModelError ?? activeVariant?.error ?? lm?.qwen4?.server.error ?? null
  const serverState =
    activeVariant?.modelFamily === "qwen4-35b-a3b"
      ? (lm?.qwen4?.server.state ?? "idle")
      : (lm?.server.state ?? "idle")
  const pct =
    dl !== null && dlMatchesActive
      ? Math.max(0, Math.min(100, Math.round(isVerifying ? dl.verifyPct : dl.pct)))
      : 0

  return Dialog(h, {
    open: model.settingsOpen,
    onClose: AppMsg.ClosedSettings(),
    title: "Settings",
    size: "md",
    testId: "app-settings-dialog",
    children: h.div.class("flex flex-col gap-4").children(
      // 1. Account & Billing (USD credits only)
      h.section
        .class("rounded-lg border border-default bg-surface-secondary p-3 flex flex-col gap-2.5")
        .attrs({ "data-testid": "app-settings-account-section" })
        .children(
          h.div.class("flex items-center justify-between gap-2").children(
            h.div.class("flex flex-col min-w-0").children(
              h.span.class("oa-text-13 font-medium text-primary").children("Account"),
              h.span
                .class("oa-text-12 text-secondary truncate")
                .attrs({ "data-testid": "app-settings-account-identity" })
                .children(
                  isSignedIn
                    ? model.authEmail || model.authLabel || "Signed in"
                    : "Local"
                )
            ),
            isSignedIn
              ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  attrs: { "data-testid": "app-settings-logout-btn" },
                  onClick: AppMsg.RequestedLogout(),
                  children: "Sign out"
                })
              : Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "xs",
                  attrs: { "data-testid": "app-settings-signin-btn" },
                  onClick: AppMsg.RequestedSignInFromLocalOnly(),
                  children: "Log in"
                })
          ),
          isSignedIn && workspaceItems.length > 1
            ? h.div.class("flex items-center justify-between gap-2").children(
                h.span.class("oa-text-12 text-secondary").children("Org"),
                Select(h, {
                  key: "app-settings-workspace-select",
                  props: {
                    value: model.tp.activeTeamId ?? APP_PERSONAL_TEAM_VALUE,
                    items: workspaceItems,
                    size: "sm",
                    variant: "outline",
                    ariaLabel: "Org",
                    testId: "app-settings-workspace-select"
                  },
                  onEmit: {
                    Picked: ({ value }) => AppMsg.TpPickedTeamContext({ value })
                  }
                })
              )
            : null,
          isSignedIn
            ? h.div.class("flex items-center justify-between gap-2").children(
                h.span.class("oa-text-12 text-secondary").children(billingLabel),
                h.span
                  .class("oa-text-13 tabular-nums text-primary")
                  .attrs({ "data-testid": "app-settings-credits-balance" })
                  .children(balanceText)
              )
            : null
        ),

      // 2. Local Models (Desktop only)
      isDesktop
        ? h.section
            .class("rounded-lg border border-default bg-surface-secondary p-3 flex flex-col gap-2.5")
            .attrs({ "data-testid": "app-settings-local-models-section" })
            .children(
              h.div.class("flex items-center justify-between gap-2").children(
                h.div.class("flex items-center gap-2 min-w-0").children(
                  RingGlyph(h, {
                    state:
                      isDownloading || isVerifying || serverState === "starting"
                        ? "working"
                        : activeVariant?.installed
                          ? "semantic"
                          : "idle",
                    ...(activeVariant?.installed && !isDownloading && !isVerifying
                      ? { tone: "ok" as const }
                      : {}),
                    size: 10
                  }),
                  h.span.class("oa-text-13 font-medium text-primary").children("Models")
                ),
                lm?.hardware.probed
                  ? h.span.class("oa-text-12 text-secondary truncate").children(
                      formatLocalHardwareSummary(lm.hardware)
                    )
                  : null
              ),
              localVariants.length > 0
                ? h.div.class("flex items-center justify-between gap-2").children(
                    Select(h, {
                      key: "app-settings-local-variant-select",
                      props: {
                        value: activeLocalVariantId,
                        items: localVariants.map((v) => ({
                          value: v.id,
                          label:
                            v.expectedBytes > 0
                              ? `${v.name} · ${formatLocalBytes(v.expectedBytes)}`
                              : v.name
                        })),
                        size: "sm",
                        variant: "outline",
                        ariaLabel: "Model",
                        testId: "app-settings-local-variant-select"
                      },
                      onEmit: {
                        Picked: ({ value }) => AppMsg.LocalModelSelectedVariant({ variantId: value })
                      }
                    })
                  )
                : null,
              isDownloading || isVerifying || isPaused
                ? h.div
                    .class("oa-text-12 text-secondary flex items-center justify-between gap-2")
                    .attrs({ "data-testid": "app-settings-local-download-status" })
                    .children(
                      h.span(`${pct}%`),
                      h.span(
                        dl !== null && isDownloading && dl.bytesPerSec > 0
                          ? `${formatLocalSpeed(dl.bytesPerSec)}${
                              formatLocalEta(dl.etaSeconds)
                                ? ` · ${formatLocalEta(dl.etaSeconds)}`
                                : ""
                            }`
                          : dl !== null && dl.totalBytes > 0
                            ? `${formatLocalBytes(dl.downloadedBytes)} / ${formatLocalBytes(dl.totalBytes)}`
                            : ""
                      )
                    )
                : null,
              localError
                ? Alert(h, {
                    color: "danger",
                    variant: "soft",
                    description: localError,
                    attrs: { "data-testid": "app-settings-local-error" }
                  })
                : null,
              activeVariant
                ? h.div.class("flex flex-wrap items-center gap-2").children(
                    isDownloading
                      ? Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "xs",
                          attrs: { "data-testid": "app-settings-local-pause-btn" },
                          onClick: AppMsg.LocalModelClickedPause(),
                          children: "Pause"
                        })
                      : isPaused
                        ? Button(h, {
                            color: "primary",
                            variant: "solid",
                            size: "xs",
                            disabled: model.localModelActionBusy,
                            attrs: { "data-testid": "app-settings-local-resume-btn" },
                            onClick: AppMsg.LocalModelClickedResume({ variantId: activeVariant.id }),
                            children: "Resume"
                          })
                        : activeVariant.installed
                          ? serverState === "ready" || serverState === "starting"
                            ? Button(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "xs",
                                disabled: model.localModelActionBusy,
                                attrs: { "data-testid": "app-settings-local-stop-btn" },
                                onClick: AppMsg.LocalModelClickedServerStop(),
                                children: "Stop"
                              })
                            : Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                disabled: model.localModelActionBusy,
                                attrs: { "data-testid": "app-settings-local-start-btn" },
                                onClick: AppMsg.LocalModelClickedServerStart(),
                                children: "Start"
                              })
                          : !activeVariant.isCustom
                            ? Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                disabled:
                                  model.localModelActionBusy || !activeVariant.supportedOnHardware,
                                attrs: { "data-testid": "app-settings-local-download-btn" },
                                onClick: AppMsg.LocalModelClickedDownload({
                                  variantId: activeVariant.id
                                }),
                                children: "Download"
                              })
                            : Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                disabled: model.localModelActionBusy,
                                attrs: { "data-testid": "app-settings-local-import-btn" },
                                onClick: AppMsg.LocalModelClickedImportGguf(),
                                children: "Import"
                              }),
                    isDownloading || isPaused
                      ? Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "xs",
                          disabled: model.localModelActionBusy,
                          attrs: { "data-testid": "app-settings-local-cancel-btn" },
                          onClick: AppMsg.LocalModelClickedCancel(),
                          children: "Cancel"
                        })
                      : null,
                    activeVariant.installed && !isDownloading && !isVerifying
                      ? Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "xs",
                          disabled: model.localModelActionBusy,
                          attrs: { "data-testid": "app-settings-local-delete-btn" },
                          onClick: AppMsg.LocalModelClickedDelete({ variantId: activeVariant.id }),
                          children: "Remove"
                        })
                      : null
                  )
                : null
            )
        : null,

      // 3. Connectors (Desktop MCP)
      isDesktop
        ? (() => {
            const hasLinear = model.mcpConnectors.some(
              (c) => c.catalogId === "linear" || c.name.trim().toLowerCase() === "linear"
            )
            return h.section
              .class("rounded-lg border border-default bg-surface-secondary p-3 flex flex-col gap-2")
              .attrs({ "data-testid": "app-settings-connectors-section" })
              .children(
                h.span.class("oa-text-13 font-medium text-primary").children("Connectors"),
                model.mcpActionError
                  ? Alert(h, {
                      color: "danger",
                      variant: "soft",
                      description: model.mcpActionError,
                      attrs: { "data-testid": "app-settings-mcp-error" }
                    })
                  : null,
                ...model.mcpConnectors.map((c) => {
                  const isConnected = c.enabled && c.needsAuth !== true
                  const needsAuth = c.needsAuth === true
                  return h.div
                    .class("flex items-center justify-between gap-2")
                    .attrs({ "data-testid": `app-settings-mcp-row-${c.name}` })
                    .children(
                      h.div.class("flex items-center gap-2 min-w-0").children(
                        RingGlyph(h, {
                          state: isConnected ? "semantic" : "idle",
                          ...(isConnected ? { tone: "ok" as const } : {}),
                          size: 10
                        }),
                        h.span
                          .class("oa-text-12 text-primary truncate")
                          .children(c.displayName || c.name)
                      ),
                      h.div.class("flex items-center gap-1.5").children(
                        needsAuth
                          ? Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "xs",
                              disabled: model.mcpActionBusy,
                              attrs: { "data-testid": `app-settings-mcp-connect-${c.name}` },
                              onClick: AppMsg.McpConnectRequested({
                                serverId: c.id,
                                catalogId: c.catalogId ?? null
                              }),
                              children: "Connect"
                            })
                          : c.transport !== "stdio"
                            ? Button(h, {
                                color: "secondary",
                                variant: "ghost",
                                size: "xs",
                                disabled: model.mcpActionBusy,
                                attrs: { "data-testid": `app-settings-mcp-reconnect-${c.name}` },
                                onClick: AppMsg.McpConnectRequested({
                                  serverId: c.id,
                                  catalogId: c.catalogId ?? null
                                }),
                                children: "Reconnect"
                              })
                            : null,
                        Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "xs",
                          disabled: model.mcpActionBusy,
                          attrs: { "data-testid": `app-settings-mcp-remove-${c.name}` },
                          onClick: AppMsg.McpRemoveRequested({ serverId: c.id }),
                          children: "Remove"
                        })
                      )
                    )
                }),
                !hasLinear
                  ? h.div
                      .class("flex items-center justify-between gap-2")
                      .attrs({ "data-testid": "app-settings-mcp-row-linear" })
                      .children(
                        h.div.class("flex items-center gap-2 min-w-0").children(
                          RingGlyph(h, { state: "idle", size: 10 }),
                          h.span.class("oa-text-12 text-primary truncate").children("Linear")
                        ),
                        Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "xs",
                          disabled: model.mcpActionBusy,
                          attrs: { "data-testid": "app-settings-mcp-connect-linear" },
                          onClick: AppMsg.McpConnectRequested({
                            serverId: null,
                            catalogId: "linear"
                          }),
                          children: "Connect"
                        })
                      )
                  : null
              )
          })()
        : null,

      // 4. Privacy & App Controls
      h.section
        .class("rounded-lg border border-default bg-surface-secondary p-3 flex flex-col gap-2")
        .attrs({ "data-testid": "app-settings-controls-section" })
        .children(
          h.div.class("flex items-center justify-between gap-2").children(
            h.span.class("oa-text-12 text-secondary").children("Privacy"),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              attrs: { "data-testid": "app-settings-recovery-btn" },
              onClick: AppMsg.OpenedRecoveryModal(),
              children: "Key"
            })
          ),
          h.div.class("flex items-center justify-between gap-2").children(
            h.span.class("oa-text-12 text-secondary").children("Approvals"),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              attrs: { "data-testid": "app-settings-approvals-btn" },
              onClick: AppMsg.SettingsToggledApprovals({
                enabled: !model.interactiveApprovals
              }),
              children: model.interactiveApprovals ? "Ask" : "Auto"
            })
          ),
          isDesktop
            ? h.div.class("flex items-center justify-between gap-2").children(
                h.span.class("oa-text-12 text-secondary").children(model.appVersion || "App"),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  attrs: { "data-testid": "app-settings-check-update-btn" },
                  onClick: AppMsg.RequestedCheckForUpdate(),
                  children: "Update"
                })
              )
            : null
        ),

      hasElectronIdeBridge()
        ? h.section
            .class("rounded-lg border border-default bg-surface-secondary p-3 flex flex-col gap-2")
            .attrs({ "data-testid": "app-settings-mobile-pairing-section" })
            .children(
              DesktopMobilePairingSection(h, {
                key: "app-dialog-mobile-pairing",
                props: {}
              })
            )
        : null
    )
  })
}
