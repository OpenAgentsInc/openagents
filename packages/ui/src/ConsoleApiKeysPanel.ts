import type { Html } from "effect/ui/html"
import {
  API_KEY_EXPIRY_PRESETS,
  type ApiKeyExpiryPreset
} from "@openagentsinc/shared/billing.ts"
import type {
  GatewayPromptCacheMode,
  MeshApiKeySummary,
  MeshPrivacyTier
} from "@openagentsinc/shared/mesh.ts"
import { Alert } from "./Alert.ts"
import { Button, CopyButton } from "./Button.ts"
import { Icon } from "./Icon.ts"
import { Input } from "./Input.ts"
import { RingGlyph } from "./RingGlyph.ts"
import { Select } from "./Select.ts"

/**
 * Reusable Darklit v2 API Keys Management Panel + Create Key Modal (`@openagentsinc/ui`).
 *
 * Covers Search + Workspace + Status filters, full API keys table (Name & prefix,
 * Status ring, Workspace, Expires, Created, Created by, Rotate / Revoke actions),
 * one-time minted secret reveal, and the Create API key modal dialog.
 */

export type ConsoleApiKeyStatusFilter = "active" | "revoked" | "all"

export interface ConsoleApiKeyWorkspaceOption {
  readonly id: string
  readonly name: string
}

export interface ConsoleApiKeysPanelOptions<Msg> {
  readonly baseUrl: string
  readonly keys: ReadonlyArray<MeshApiKeySummary>
  readonly workspaces: ReadonlyArray<ConsoleApiKeyWorkspaceOption>
  readonly searchQuery: string
  readonly workspaceFilter: string
  readonly statusFilter: ConsoleApiKeyStatusFilter

  readonly createModalOpen: boolean
  readonly newKeyName: string
  readonly newKeyExpiry: ApiKeyExpiryPreset
  readonly newKeyWorkspaceId: string
  readonly newKeyMinTier: MeshPrivacyTier
  readonly newKeyCacheMode: GatewayPromptCacheMode
  readonly createAdvancedOpen?: boolean | undefined
  readonly creatingKey?: boolean | undefined
  readonly rotatingKeyId?: string | null | undefined
  readonly revokingKeyId?: string | null | undefined

  readonly newlyMintedKey?: {
    readonly label: string
    readonly secret: string
  } | null | undefined

  readonly notice?: string | null | undefined
  readonly error?: string | null | undefined
  readonly testId?: string | undefined

  readonly onChangeSearch?: ((query: string) => Msg) | undefined
  readonly onChangeWorkspaceFilter?: ((workspaceId: string) => Msg) | undefined
  readonly onChangeStatusFilter?: ((status: ConsoleApiKeyStatusFilter) => Msg) | undefined
  readonly onOpenCreateModal?: Msg | undefined
  readonly onCloseCreateModal?: Msg | undefined
  readonly onChangeNewKeyName?: ((value: string) => Msg) | undefined
  readonly onChangeNewKeyExpiry?: ((preset: ApiKeyExpiryPreset) => Msg) | undefined
  readonly onChangeNewKeyWorkspace?: ((workspaceId: string) => Msg) | undefined
  readonly onChangeNewKeyMinTier?: ((tier: MeshPrivacyTier) => Msg) | undefined
  readonly onChangeNewKeyCacheMode?: ((mode: GatewayPromptCacheMode) => Msg) | undefined
  readonly onToggleCreateAdvanced?: ((open: boolean) => Msg) | undefined
  readonly onSubmitCreateKey?: Msg | undefined
  readonly onDismissMintedKey?: Msg | undefined
  readonly onRotateKey?: ((keyId: string) => Msg) | undefined
  readonly onRevokeKey?: ((keyId: string) => Msg) | undefined
}

const formatShortDate = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return "Never"
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric"
  }).format(new Date(ms))
}

const tierShortLabel = (tier: MeshPrivacyTier): string => {
  switch (tier) {
    case "tee":
      return "TEE"
    case "private":
      return "Private"
    case "bare-metal":
      return "Bare metal"
    case "hardened-os":
      return "Hardened"
    default:
      return "Auto"
  }
}

export const ConsoleApiKeysPanel = <Msg>(
  h: Html.H<Msg>,
  options: ConsoleApiKeysPanelOptions<Msg>
) => {
  const nowMs = Date.now()
  const q = options.searchQuery.trim().toLowerCase()
  const wsNameById = new Map(options.workspaces.map((w) => [w.id, w.name] as const))

  const filtered = options.keys.filter((key) => {
    const expired =
      key.expiresAtMs !== undefined && key.expiresAtMs !== null && nowMs >= key.expiresAtMs
    const isRevoked = key.revokedAtMs !== null || expired
    if (options.statusFilter === "active" && isRevoked) return false
    if (options.statusFilter === "revoked" && !isRevoked) return false
    const keyWsId = key.teamId ?? "personal"
    if (options.workspaceFilter !== "all" && keyWsId !== options.workspaceFilter) return false
    if (q.length > 0) {
      const hay = `${key.label} ${key.prefix} ${key.workspaceName ?? ""} ${key.createdByName ?? ""}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })

  const workspaceFilterItems = [
    { value: "all", label: "Workspaces: All" },
    { value: "personal", label: "Personal" },
    ...options.workspaces
      .filter((w) => w.id !== "personal")
      .map((w) => ({ value: w.id, label: w.name }))
  ]

  const createWorkspaceItems = [
    { value: "personal", label: "Personal" },
    ...options.workspaces
      .filter((w) => w.id !== "personal")
      .map((w) => ({ value: w.id, label: w.name }))
  ]

  return h.div
    .class("oa-console-keys")
    .attrs({ "data-testid": options.testId ?? "console-api-keys-panel" })
    .children(
      options.error !== null && options.error !== undefined && options.error.trim().length > 0
        ? Alert(h, {
            color: "danger",
            title: options.error,
            attrs: { "data-testid": "apikeys-error-alert" }
          })
        : null,
      options.notice !== null && options.notice !== undefined && options.notice.trim().length > 0
        ? Alert(h, {
            color: "success",
            title: options.notice,
            attrs: { "data-testid": "apikeys-notice-alert" }
          })
        : null,

      // Top endpoint & primary action bar
      h.div.class("oa-console-keys-head").children(
        h.div.class("oa-console-endpoint-pill").children(
          Icon(h, { name: "globe", size: 14 }),
          h.span.class("oa-console-muted-meta").children(options.baseUrl),
          CopyButton(h, {
            key: "console-keys-copy-base",
            props: {
              copyValue: options.baseUrl,
              size: "2xs",
              variant: "ghost",
              color: "secondary",
              ariaLabel: "Copy API base URL"
            }
          })
        ),
        Button(h, {
          variant: "solid",
          color: "primary",
          size: "sm",
          attrs: { "data-testid": "apikeys-create-btn" },
          ...(options.onOpenCreateModal !== undefined
            ? { onClick: options.onOpenCreateModal }
            : {}),
          children: [Icon(h, { name: "plus", size: 14 }), h.span("Create key")]
        })
      ),

      // One-time minted secret banner
      options.newlyMintedKey !== null && options.newlyMintedKey !== undefined
        ? h.div
            .class("oa-console-secret-card")
            .attrs({ "data-testid": "apikeys-minted-secret" })
            .children(
              h.div.class("oa-console-card-head").children(
                h.div.class("oa-console-status-cell").children(
                  RingGlyph(h, { state: "semantic", tone: "warn", size: 10, decorative: true }),
                  h.span.class("oa-console-label").children(options.newlyMintedKey.label),
                  h.span.class("oa-console-muted-meta").children("Shown once")
                ),
                h.div.class("oa-console-inline-actions").children(
                  CopyButton(h, {
                    key: "console-keys-copy-minted",
                    props: {
                      copyValue: options.newlyMintedKey.secret,
                      label: "Copy",
                      copiedLabel: "Copied",
                      size: "xs",
                      variant: "outline",
                      color: "secondary",
                      testId: "apikeys-copy-minted"
                    }
                  }),
                  options.onDismissMintedKey !== undefined
                    ? Button(h, {
                        variant: "ghost",
                        color: "secondary",
                        size: "xs",
                        attrs: { "data-testid": "apikeys-dismiss-minted" },
                        onClick: options.onDismissMintedKey,
                        children: "Dismiss"
                      })
                    : null
                )
              ),
              h.code
                .class("oa-console-secret-code")
                .attrs({ "data-testid": "apikeys-minted-secret-value" })
                .children(options.newlyMintedKey.secret)
            )
        : null,

      // Filter bar (Search + Workspaces + Status chips)
      h.div.class("oa-console-filter-bar").attrs({ "data-testid": "apikeys-filter-bar" }).children(
        h.div.class("oa-console-search-wrap").children(
          Input(h, {
            value: options.searchQuery,
            placeholder: "Search keys…",
            ariaLabel: "Search API keys",
            size: "sm",
            testId: "apikeys-search-input",
            ...(options.onChangeSearch !== undefined ? { onInput: options.onChangeSearch } : {})
          })
        ),
        Select(h, {
          key: "apikeys-workspace-filter",
          props: {
            value: options.workspaceFilter,
            size: "sm",
            ariaLabel: "Filter by workspace",
            testId: "apikeys-workspace-filter",
            items: workspaceFilterItems
          },
          onEmit: options.onChangeWorkspaceFilter
            ? { Picked: ({ value }) => options.onChangeWorkspaceFilter!(value) }
            : undefined
        }),
        h.div.class("oa-console-status-chips").children(
          ...(["active", "revoked", "all"] as const).map((st) =>
            Button(h, {
              key: `st-${st}`,
              variant: options.statusFilter === st ? "outline" : "ghost",
              color: "secondary",
              size: "xs",
              attrs: {
                "data-selected": options.statusFilter === st ? "true" : undefined,
                "data-testid": `apikeys-status-${st}`
              },
              ...(options.onChangeStatusFilter !== undefined
                ? { onClick: options.onChangeStatusFilter(st) }
                : {}),
              children: st === "active" ? "Active" : st === "revoked" ? "Revoked" : "All"
            })
          )
        )
      ),

      // Keys table
      filtered.length === 0
        ? h.div.class("oa-console-empty").attrs({ "data-testid": "apikeys-empty" }).children(
            RingGlyph(h, { state: "idle", size: 10, decorative: true }),
            h.span(options.keys.length === 0 ? "No API keys" : "No matching keys")
          )
        : h.div.class("oa-console-table-wrap").children(
            h.table.class("oa-console-table").attrs({ "data-testid": "apikeys-table" }).children(
              h.thead.children(
                h.tr.children(
                  h.th.children("Name"),
                  h.th.children("Status"),
                  h.th.children("Workspace"),
                  h.th.children("Expires"),
                  h.th.children("Created"),
                  h.th.children("Created by"),
                  h.th.children("")
                )
              ),
              h.tbody.children(
                ...filtered.map((key) => {
                  const expired =
                    key.expiresAtMs !== undefined &&
                    key.expiresAtMs !== null &&
                    nowMs >= key.expiresAtMs
                  const revoked = key.revokedAtMs !== null
                  const wsLabel =
                    key.workspaceName ??
                    (key.teamId ? (wsNameById.get(key.teamId) ?? "Workspace") : "Personal")
                  const creator = key.createdByName ?? "Account"
                  return h.tr
                    .key(key.keyId)
                    .class("oa-console-table-row")
                    .attrs({ "data-testid": `apikey-row-${key.keyId}` })
                    .children(
                      h.td.children(
                        h.div.class("oa-console-key-name-cell").children(
                          h.span.class("oa-console-cell-primary").children(key.label),
                          h.span.class("oa-console-key-prefix").children(`${key.prefix}…`)
                        )
                      ),
                      h.td.children(
                        h.span.class("oa-console-status-cell").children(
                          RingGlyph(h, {
                            state: "semantic",
                            tone: revoked ? "alert" : expired ? "warn" : "ok",
                            size: 10,
                            decorative: true
                          }),
                          h.span(revoked ? "Revoked" : expired ? "Expired" : "Active")
                        )
                      ),
                      h.td.class("oa-console-cell-muted").children(
                        `${wsLabel} · ${tierShortLabel(key.minTier)}`
                      ),
                      h.td.class("oa-console-cell-muted").children(
                        formatShortDate(key.expiresAtMs)
                      ),
                      h.td.class("oa-console-cell-muted").children(
                        formatShortDate(key.createdAtMs)
                      ),
                      h.td.children(
                        h.span.class("oa-console-status-cell oa-console-cell-muted").children(
                          RingGlyph(h, { state: "person", size: 10, decorative: true }),
                          h.span(creator)
                        )
                      ),
                      h.td.class("oa-console-cell-actions").children(
                        !revoked && !expired
                          ? h.div.class("oa-console-inline-actions").children(
                              options.onRotateKey !== undefined
                                ? Button(h, {
                                    variant: "ghost",
                                    color: "secondary",
                                    size: "xs",
                                    loading: options.rotatingKeyId === key.keyId,
                                    attrs: { "data-testid": `apikey-rotate-${key.keyId}` },
                                    onClick: options.onRotateKey(key.keyId),
                                    children: "Rotate"
                                  })
                                : null,
                              options.onRevokeKey !== undefined
                                ? Button(h, {
                                    variant: "ghost",
                                    color: "danger",
                                    size: "xs",
                                    loading: options.revokingKeyId === key.keyId,
                                    attrs: { "data-testid": `apikey-revoke-${key.keyId}` },
                                    onClick: options.onRevokeKey(key.keyId),
                                    children: "Revoke"
                                  })
                                : null
                            )
                          : null
                      )
                    )
                })
              )
            )
          ),

      // Create API key modal dialog
      options.createModalOpen
        ? h.div
            .class("oa-console-modal-overlay")
            .attrs({
              role: "dialog",
              "aria-modal": "true",
              "aria-label": "Create API key",
              "data-testid": "apikeys-create-modal"
            })
            .children(
              h.div.class("oa-console-modal").children(
                h.div.class("oa-console-card-head").children(
                  h.h2.class("oa-console-modal-title").children("Create API key"),
                  Button(h, {
                    variant: "ghost",
                    color: "secondary",
                    size: "xs",
                    attrs: {
                      "aria-label": "Close dialog",
                      "data-testid": "apikeys-modal-close"
                    },
                    ...(options.onCloseCreateModal !== undefined
                      ? { onClick: options.onCloseCreateModal }
                      : {}),
                    children: Icon(h, { name: "x", size: 16 })
                  })
                ),
                h.div.class("oa-console-field").children(
                  h.span.class("oa-console-field-label").children("Key name"),
                  Input(h, {
                    value: options.newKeyName,
                    placeholder: "e.g. Production key",
                    ariaLabel: "Key name",
                    size: "sm",
                    testId: "apikeys-modal-name",
                    ...(options.onChangeNewKeyName !== undefined
                      ? { onInput: options.onChangeNewKeyName }
                      : {})
                  })
                ),
                h.div.class("oa-console-field").children(
                  h.span.class("oa-console-field-label").children("Expires"),
                  Select(h, {
                    key: "apikeys-modal-expiry",
                    props: {
                      value: options.newKeyExpiry,
                      size: "sm",
                      block: true,
                      ariaLabel: "Expiration",
                      testId: "apikeys-modal-expiry",
                      items: API_KEY_EXPIRY_PRESETS.map((p) => ({
                        value: p.value,
                        label: p.label
                      }))
                    },
                    onEmit: options.onChangeNewKeyExpiry
                      ? {
                          Picked: ({ value }) =>
                            options.onChangeNewKeyExpiry!(value as ApiKeyExpiryPreset)
                        }
                      : undefined
                  })
                ),
                h.div.class("oa-console-modal-adv").children(
                  Button(h, {
                    variant: "ghost",
                    color: "secondary",
                    size: "xs",
                    attrs: { "data-testid": "apikeys-modal-advanced-toggle" },
                    ...(options.onToggleCreateAdvanced !== undefined
                      ? {
                          onClick: options.onToggleCreateAdvanced(
                            !(options.createAdvancedOpen === true)
                          )
                        }
                      : {}),
                    children: [
                      Icon(h, {
                        name: options.createAdvancedOpen === true ? "chevron-down" : "chevron-right",
                        size: 14
                      }),
                      h.span("Advanced")
                    ]
                  }),
                  options.createAdvancedOpen === true
                    ? h.div.class("oa-console-modal-adv-fields").children(
                        h.div.class("oa-console-field").children(
                          h.span.class("oa-console-field-label").children("Workspace"),
                          Select(h, {
                            key: "apikeys-modal-workspace",
                            props: {
                              value: options.newKeyWorkspaceId,
                              size: "sm",
                              block: true,
                              ariaLabel: "Workspace",
                              testId: "apikeys-modal-workspace",
                              items: createWorkspaceItems
                            },
                            onEmit: options.onChangeNewKeyWorkspace
                              ? { Picked: ({ value }) => options.onChangeNewKeyWorkspace!(value) }
                              : undefined
                          })
                        ),
                        h.div.class("oa-console-field-grid-2").children(
                          h.div.class("oa-console-field").children(
                            h.span.class("oa-console-field-label").children("Privacy tier"),
                            Select(h, {
                              key: "apikeys-modal-tier",
                              props: {
                                value: options.newKeyMinTier,
                                size: "sm",
                                block: true,
                                ariaLabel: "Privacy tier",
                                testId: "apikeys-modal-tier",
                                items: [
                                  { value: "auto", label: "Auto" },
                                  { value: "private", label: "Private" },
                                  { value: "tee", label: "Confidential TEE" }
                                ]
                              },
                              onEmit: options.onChangeNewKeyMinTier
                                ? {
                                    Picked: ({ value }) =>
                                      options.onChangeNewKeyMinTier!(value as MeshPrivacyTier)
                                  }
                                : undefined
                            })
                          ),
                          h.div.class("oa-console-field").children(
                            h.span.class("oa-console-field-label").children("Prompt cache"),
                            Select(h, {
                              key: "apikeys-modal-cache",
                              props: {
                                value: options.newKeyCacheMode,
                                size: "sm",
                                block: true,
                                ariaLabel: "Prompt cache",
                                testId: "apikeys-modal-cache",
                                items: [
                                  { value: "on", label: "On" },
                                  { value: "passthrough", label: "Passthrough" },
                                  { value: "off", label: "Off" },
                                  { value: "require", label: "Require" }
                                ]
                              },
                              onEmit: options.onChangeNewKeyCacheMode
                                ? {
                                    Picked: ({ value }) =>
                                      options.onChangeNewKeyCacheMode!(
                                        value as GatewayPromptCacheMode
                                      )
                                  }
                                : undefined
                            })
                          )
                        )
                      )
                    : null
                ),
                h.div.class("oa-console-sheet-foot").children(
                  Button(h, {
                    variant: "ghost",
                    color: "secondary",
                    size: "sm",
                    ...(options.onCloseCreateModal !== undefined
                      ? { onClick: options.onCloseCreateModal }
                      : {}),
                    children: "Cancel"
                  }),
                  Button(h, {
                    variant: "solid",
                    color: "primary",
                    size: "sm",
                    loading: options.creatingKey === true,
                    disabled:
                      options.creatingKey === true || options.newKeyName.trim().length === 0,
                    attrs: { "data-testid": "apikeys-modal-submit" },
                    ...(options.onSubmitCreateKey !== undefined
                      ? { onClick: options.onSubmitCreateKey }
                      : {}),
                    children: "Create key"
                  })
                )
              )
            )
        : null
    )
}
