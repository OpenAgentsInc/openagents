import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  CONNECTOR_CATALOG,
  CONNECTOR_CATEGORIES,
  findConnectorCatalogEntry,
  mcpConnectorHasToken,
  ProjectMcpAuthChallenge,
  ProjectMcpAuthMode,
  ProjectMcpConnectorSummary,
  ProjectMcpToolSummary,
  validateMcpEndpointUrl,
  type ConnectorCatalogEntry
} from "@openagentsinc/shared/project-connectors.ts"
import { ProjectConnector } from "@openagentsinc/shared/teams-projects.ts"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  EmptyMessage,
  Input,
  SegmentedControl
} from "@openagentsinc/ui/primitives"

export const ProjectConnectorsPanelProps = Schema.Struct({
  projectId: Schema.String,
  legacyConnectors: Schema.Array(ProjectConnector),
  mcpConnectors: Schema.Array(ProjectMcpConnectorSummary),
  mcpTools: Schema.Array(ProjectMcpToolSummary),
  authChallenges: Schema.Array(ProjectMcpAuthChallenge),
  loadingTools: Schema.Boolean,
  busyConnectorId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})
export type ProjectConnectorsPanelProps = typeof ProjectConnectorsPanelProps.Type

export const ProjectConnectorsPanelModel = Schema.Struct({
  subTab: Schema.Literals(["yours", "discover"]),
  search: Schema.String,
  category: Schema.String,
  customOpen: Schema.Boolean,
  customId: Schema.String,
  customName: Schema.String,
  customUrl: Schema.String,
  customAuthMode: ProjectMcpAuthMode,
  customBearerToken: Schema.String,
  expandedToolsConnectorId: Schema.NullOr(Schema.String),
  localError: Schema.NullOr(Schema.String)
})
export type ProjectConnectorsPanelModel = typeof ProjectConnectorsPanelModel.Type

export const ProjectConnectorsPanelMessage = UiSchema.TaggedEnum({
  PickedSubTab: { value: Schema.String },
  UpdatedSearch: { value: Schema.String },
  PickedCategory: { category: Schema.String },
  ClickedToggleCustomForm: {},
  ClickedConfigureConnector: {
    id: Schema.String,
    name: Schema.String,
    url: Schema.String,
    authMode: ProjectMcpAuthMode
  },
  ClickedCancelCustomForm: {},
  UpdatedCustomName: { value: Schema.String },
  UpdatedCustomUrl: { value: Schema.String },
  PickedCustomAuthMode: { value: Schema.String },
  UpdatedCustomBearerToken: { value: Schema.String },
  SubmittedCustomForm: {},
  ClickedToggleCatalogConnector: { slug: Schema.String },
  ClickedDisconnectMcpConnector: { connectorId: Schema.String },
  ClickedStartOAuth: { connectorId: Schema.String },
  ClickedRefreshTools: { connectorId: Schema.optional(Schema.String) },
  ClickedToggleToolsExpanded: { connectorId: Schema.String }
})
export type ProjectConnectorsPanelMessage = typeof ProjectConnectorsPanelMessage.Type

export const ProjectConnectorsPanelEvents = UiSchema.TaggedEnum({
  RequestedUpsertMcpConnector: {
    id: Schema.optional(Schema.String),
    name: Schema.String,
    url: Schema.String,
    enabled: Schema.Boolean,
    authMode: ProjectMcpAuthMode,
    bearerToken: Schema.optional(Schema.String),
    scopes: Schema.optional(Schema.Array(Schema.String))
  },
  RequestedDeleteMcpConnector: {
    connectorId: Schema.String
  },
  RequestedStartOAuth: {
    connectorId: Schema.String,
    scopes: Schema.optional(Schema.Array(Schema.String))
  },
  RequestedRefreshTools: {
    connectorId: Schema.optional(Schema.String)
  },
  RequestedToggleLegacyConnector: {
    slug: Schema.String,
    enabled: Schema.Boolean,
    name: Schema.String,
    category: Schema.String,
    description: Schema.String
  }
})
export type ProjectConnectorsPanelEvents = typeof ProjectConnectorsPanelEvents.Type

const toAuthMode = (value: string): ProjectMcpAuthMode =>
  value === "bearer" || value === "none" ? value : "oauth"

const toCategoryTestId = (category: string): string =>
  `connector-category-${category.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`

interface ConnectorCardItem {
  readonly id: string
  readonly name: string
  readonly category: string
  readonly description: string
  readonly isCustom: boolean
  readonly catalog: ConnectorCatalogEntry | undefined
  readonly mcp: ProjectMcpConnectorSummary | undefined
  readonly legacy: ProjectConnector | undefined
}

const matchesFilter = (
  item: ConnectorCardItem,
  searchQuery: string,
  category: string
): boolean => {
  if (category !== "All") {
    const categoryMatches = item.isCustom
      ? category === "Engineering"
      : item.category === category
    if (!categoryMatches) return false
  }
  if (searchQuery.length === 0) return true
  const haystack = `${item.id} ${item.name} ${item.category} ${item.description} ${item.mcp?.url ?? ""}`.toLowerCase()
  return haystack.includes(searchQuery)
}

export const ProjectConnectorsPanel = Html.component({
  name: "ProjectConnectorsPanel",
  props: ProjectConnectorsPanelProps,
  model: ProjectConnectorsPanelModel,
  message: ProjectConnectorsPanelMessage,
  events: ProjectConnectorsPanelEvents,
  restore: (model) => ({ ...model, customBearerToken: "" })
}).make({
  init: () => ({
    subTab: "discover" as const,
    search: "",
    category: "All",
    customOpen: false,
    customId: "",
    customName: "",
    customUrl: "",
    customAuthMode: "oauth" as const,
    customBearerToken: "",
    expandedToolsConnectorId: null,
    localError: null
  }),
  update: {
    PickedSubTab: ($, { value }) =>
      $.evolve({
        subTab: value === "yours" ? ("yours" as const) : ("discover" as const)
      }),
    UpdatedSearch: ($, { value }) => $.evolve({ search: value }),
    PickedCategory: ($, { category }) => $.evolve({ category }),
    ClickedToggleCustomForm: ($) =>
      $.model.customOpen
        ? $.evolve({
          customOpen: false,
          customId: "",
          customName: "",
          customUrl: "",
          customAuthMode: "oauth" as const,
          customBearerToken: "",
          localError: null
        })
        : $.evolve({
          customOpen: true,
          customId: "",
          customName: "",
          customUrl: "",
          customAuthMode: "oauth" as const,
          customBearerToken: "",
          localError: null
        }),
    ClickedConfigureConnector: ($, { authMode, id, name, url }) =>
      $.evolve({
        customOpen: true,
        customId: id,
        customName: name,
        customUrl: url,
        customAuthMode: authMode,
        customBearerToken: "",
        localError: null
      }),
    ClickedCancelCustomForm: ($) =>
      $.evolve({
        customOpen: false,
        customId: "",
        customName: "",
        customUrl: "",
        customAuthMode: "oauth" as const,
        customBearerToken: "",
        localError: null
      }),
    UpdatedCustomName: ($, { value }) => $.evolve({ customName: value, localError: null }),
    UpdatedCustomUrl: ($, { value }) => $.evolve({ customUrl: value, localError: null }),
    PickedCustomAuthMode: ($, { value }) =>
      $.evolve({
        customAuthMode: toAuthMode(value),
        customBearerToken: value === "bearer" ? $.model.customBearerToken : "",
        localError: null
      }),
    UpdatedCustomBearerToken: ($, { value }) =>
      $.evolve({ customBearerToken: value, localError: null }),
    SubmittedCustomForm: ($) => {
      const name = $.model.customName.trim()
      if (name.length === 0) {
        return $.evolve({ localError: "Server name is required." })
      }
      const urlCheck = validateMcpEndpointUrl($.model.customUrl)
      if (!urlCheck.ok) {
        return $.evolve({ localError: urlCheck.error })
      }
      const trimmedId = $.model.customId.trim()
      const existing = trimmedId.length > 0
        ? $.props.mcpConnectors.find((c) => c.id.toLowerCase() === trimmedId.toLowerCase())
        : undefined
      const bearerToken = $.model.customAuthMode === "bearer"
        ? $.model.customBearerToken.trim()
        : ""
      if (
        $.model.customAuthMode === "bearer" &&
        bearerToken.length === 0 &&
        !(existing !== undefined && mcpConnectorHasToken(existing))
      ) {
        return $.evolve({ localError: "Bearer token is required for Bearer authentication." })
      }

      const catalog = trimmedId.length > 0 ? findConnectorCatalogEntry(trimmedId) : undefined
      const scopes = existing?.scopes && existing.scopes.length > 0
        ? [...existing.scopes]
        : catalog?.defaultScopes && catalog.defaultScopes.length > 0
          ? [...catalog.defaultScopes]
          : undefined

      return $.evolve({
        customOpen: false,
        customId: "",
        customName: "",
        customUrl: "",
        customAuthMode: "oauth" as const,
        customBearerToken: "",
        localError: null
      }).emit(
        ProjectConnectorsPanelEvents.RequestedUpsertMcpConnector({
          ...(trimmedId.length > 0 ? { id: trimmedId } : {}),
          name,
          url: urlCheck.url,
          enabled: true,
          authMode: $.model.customAuthMode,
          ...(bearerToken.length > 0 ? { bearerToken } : {}),
          ...(scopes !== undefined ? { scopes } : {})
        })
      )
    },
    ClickedToggleCatalogConnector: ($, { slug }) => {
      const lowerSlug = slug.toLowerCase()
      const existingMcp = $.props.mcpConnectors.find((c) => c.id.toLowerCase() === lowerSlug)
      if (existingMcp !== undefined && !existingMcp.enabled) {
        return $.emit(
          ProjectConnectorsPanelEvents.RequestedUpsertMcpConnector({
            id: existingMcp.id,
            name: existingMcp.name,
            url: existingMcp.url,
            enabled: true,
            authMode: existingMcp.authMode,
            ...(existingMcp.scopes && existingMcp.scopes.length > 0
              ? { scopes: [...existingMcp.scopes] }
              : {})
          })
        )
      }

      const entry = findConnectorCatalogEntry(slug)
      if (!entry) return $.model
      if (entry.slug === "custom-mcp") {
        return $.evolve({
          customOpen: true,
          customId: "",
          customName: "",
          customUrl: "",
          customAuthMode: "oauth" as const,
          customBearerToken: "",
          localError: null
        })
      }

      const legacy = $.props.legacyConnectors.find(
        (c) => c.connectorSlug.toLowerCase() === lowerSlug
      )
      const nextEnabled = !(legacy?.enabled === true)
      const legacyEvent = ProjectConnectorsPanelEvents.RequestedToggleLegacyConnector({
        slug: entry.slug,
        enabled: nextEnabled,
        name: entry.name,
        category: entry.category,
        description: entry.description
      })

      if (nextEnabled && entry.defaultMcpUrl !== undefined) {
        const upsertEvent = ProjectConnectorsPanelEvents.RequestedUpsertMcpConnector({
          id: entry.slug,
          name: entry.name,
          url: entry.defaultMcpUrl,
          enabled: true,
          authMode: entry.defaultAuthMode ?? "oauth",
          ...(entry.defaultScopes && entry.defaultScopes.length > 0
            ? { scopes: [...entry.defaultScopes] }
            : {})
        })
        return $.emit(legacyEvent, upsertEvent)
      }

      if (nextEnabled && entry.defaultMcpUrl === undefined) {
        return $.evolve({
          customOpen: true,
          customId: entry.slug,
          customName: entry.name,
          customUrl: "",
          customAuthMode: entry.defaultAuthMode ?? "bearer",
          customBearerToken: "",
          localError: null
        }).emit(legacyEvent)
      }

      return $.emit(legacyEvent)
    },
    ClickedDisconnectMcpConnector: ($, { connectorId }) =>
      $.evolve({
        expandedToolsConnectorId:
          $.model.expandedToolsConnectorId === connectorId
            ? null
            : $.model.expandedToolsConnectorId
      }).emit(ProjectConnectorsPanelEvents.RequestedDeleteMcpConnector({ connectorId })),
    ClickedStartOAuth: ($, { connectorId }) => {
      const lower = connectorId.toLowerCase()
      const mcp = $.props.mcpConnectors.find((c) => c.id.toLowerCase() === lower)
      const catalog = findConnectorCatalogEntry(connectorId)
      const scopes = mcp?.scopes && mcp.scopes.length > 0
        ? [...mcp.scopes]
        : catalog?.defaultScopes && catalog.defaultScopes.length > 0
          ? [...catalog.defaultScopes]
          : undefined
      return $.emit(
        ProjectConnectorsPanelEvents.RequestedStartOAuth({
          connectorId,
          ...(scopes !== undefined ? { scopes } : {})
        })
      )
    },
    ClickedRefreshTools: ($, { connectorId }) =>
      $.emit(
        ProjectConnectorsPanelEvents.RequestedRefreshTools(
          connectorId !== undefined ? { connectorId } : {}
        )
      ),
    ClickedToggleToolsExpanded: ($, { connectorId }) =>
      $.evolve({
        expandedToolsConnectorId:
          $.model.expandedToolsConnectorId === connectorId ? null : connectorId
      })
  },
  view: (h, model) => {
    const props = h.props
    const mcpById = new Map<string, ProjectMcpConnectorSummary>()
    for (const c of props.mcpConnectors) {
      mcpById.set(c.id.toLowerCase(), c)
    }

    const legacyBySlug = new Map<string, ProjectConnector>()
    for (const c of props.legacyConnectors) {
      legacyBySlug.set(c.connectorSlug.toLowerCase(), c)
    }

    const toolsByConnector = new Map<string, Array<ProjectMcpToolSummary>>()
    for (const tool of props.mcpTools) {
      const key = tool.connectorId.toLowerCase()
      const existing = toolsByConnector.get(key)
      if (existing) {
        existing.push(tool)
      } else {
        toolsByConnector.set(key, [tool])
      }
    }

    const challengeByConnector = new Map<string, ProjectMcpAuthChallenge>()
    for (const ch of props.authChallenges) {
      challengeByConnector.set(ch.connectorId.toLowerCase(), ch)
    }

    const catalogSlugSet = new Set(CONNECTOR_CATALOG.map((c) => c.slug.toLowerCase()))
    const customItems: Array<ConnectorCardItem> = props.mcpConnectors
      .filter((c) => !catalogSlugSet.has(c.id.toLowerCase()))
      .map((mcp) => ({
        id: mcp.id,
        name: mcp.name,
        category: "Custom MCP",
        description: mcp.url,
        isCustom: true,
        catalog: undefined,
        mcp,
        legacy: undefined
      }))

    const catalogItems: Array<ConnectorCardItem> = CONNECTOR_CATALOG.map((entry) => ({
      id: entry.slug,
      name: entry.name,
      category: entry.category,
      description: entry.description,
      isCustom: false,
      catalog: entry,
      mcp: mcpById.get(entry.slug.toLowerCase()),
      legacy: legacyBySlug.get(entry.slug.toLowerCase())
    }))

    const searchQuery = model.search.trim().toLowerCase()
    const allItems = [...customItems, ...catalogItems]
    const visibleItems = allItems.filter((item) => {
      if (model.subTab === "yours") {
        const isYours = item.mcp !== undefined || item.legacy?.enabled === true
        if (!isYours) return false
      }
      return matchesFilter(item, searchQuery, model.category)
    })

    const editingExisting = model.customId.trim().length > 0
      ? mcpById.get(model.customId.trim().toLowerCase())
      : undefined
    const activeError = model.localError ?? props.error

    return h.div
      .attrs({ "data-testid": "project-connectors-panel" })
      .class("flex min-w-0 w-full flex-col gap-3")
      .children(
        // Top control bar: Yours | Discover + Refresh + Custom MCP
        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          SegmentedControl(h, {
            key: "connectors-sub-seg",
            value: model.subTab,
            size: "sm",
            ariaLabel: "Connectors view",
            testId: "connectors-sub-seg",
            options: [
              { value: "yours", label: "Yours" },
              { value: "discover", label: "Discover" }
            ],
            onChange: (value) => ProjectConnectorsPanelMessage.PickedSubTab({ value })
          }),
          h.div.class("flex items-center gap-1.5").children(
            props.mcpConnectors.length > 0
              ? Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                loading: props.loadingTools,
                attrs: {
                  "data-testid": "connectors-refresh-tools-btn",
                  "aria-label": "Refresh MCP tools"
                },
                onClick: ProjectConnectorsPanelMessage.ClickedRefreshTools({}),
                children: [Icon(h, { name: "refresh", size: 12 }), h.span("Refresh")]
              })
              : null,
            Button(h, {
              color: "secondary",
              variant: model.customOpen ? "soft" : "outline",
              size: "2xs",
              attrs: { "data-testid": "connectors-add-custom-btn" },
              onClick: ProjectConnectorsPanelMessage.ClickedToggleCustomForm(),
              children: [Icon(h, { name: "plus", size: 12 }), h.span("Custom MCP")]
            })
          )
        ),

        // Inline Error / Notice alerts
        activeError !== null
          ? Alert(h, {
            color: "danger",
            variant: "soft",
            description: activeError,
            attrs: { "data-testid": "connectors-error-alert" }
          })
          : null,
        props.notice !== null
          ? Alert(h, {
            color: "success",
            variant: "soft",
            description: props.notice,
            attrs: { "data-testid": "connectors-notice-alert" }
          })
          : null,

        // Inline Custom MCP / Configure Endpoint Form
        model.customOpen
          ? h.div
            .attrs({ "data-testid": "custom-mcp-form" })
            .class("flex flex-col gap-2.5 rounded-xl border border-default bg-surface p-3")
            .children(
              h.div.class("flex items-center justify-between gap-2").children(
                h.span.class("text-xs font-medium text-primary").children(
                  model.customId.trim().length > 0
                    ? `Configure ${model.customName || model.customId}`
                    : "Add Custom MCP Server"
                ),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "2xs",
                  uniform: true,
                  attrs: {
                    "aria-label": "Close MCP form",
                    "data-testid": "custom-mcp-close-btn"
                  },
                  onClick: ProjectConnectorsPanelMessage.ClickedCancelCustomForm(),
                  children: Icon(h, { name: "x", size: 12 })
                })
              ),
              h.div.class("flex flex-col gap-2").children(
                Input(h, {
                  value: model.customName,
                  placeholder: "Server name (e.g. Sentry, Internal Docs)",
                  size: "sm",
                  ariaLabel: "MCP server name",
                  testId: "custom-mcp-name-input",
                  onInput: (value) => ProjectConnectorsPanelMessage.UpdatedCustomName({ value })
                }),
                Input(h, {
                  value: model.customUrl,
                  placeholder: "https://mcp.example.com/mcp",
                  size: "sm",
                  invalid: model.localError !== null,
                  ariaLabel: "HTTPS MCP URL",
                  testId: "custom-mcp-url-input",
                  onInput: (value) => ProjectConnectorsPanelMessage.UpdatedCustomUrl({ value })
                }),
                h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                  h.span.class("text-[11px] text-secondary").children("Authentication"),
                  SegmentedControl(h, {
                    key: "custom-mcp-auth-seg",
                    value: model.customAuthMode,
                    size: "sm",
                    ariaLabel: "MCP authentication mode",
                    testId: "custom-mcp-auth-seg",
                    options: [
                      { value: "oauth", label: "OAuth 2.1" },
                      { value: "bearer", label: "Bearer" },
                      { value: "none", label: "None" }
                    ],
                    onChange: (value) =>
                      ProjectConnectorsPanelMessage.PickedCustomAuthMode({ value })
                  })
                ),
                model.customAuthMode === "bearer"
                  ? Input(h, {
                    type: "password",
                    value: model.customBearerToken,
                    placeholder:
                      editingExisting !== undefined && mcpConnectorHasToken(editingExisting)
                        ? "Enter new bearer token to replace saved token"
                        : "Bearer token",
                    size: "sm",
                    ariaLabel: "Bearer token",
                    testId: "custom-mcp-bearer-input",
                    attrs: { autocomplete: "new-password" },
                    onInput: (value) =>
                      ProjectConnectorsPanelMessage.UpdatedCustomBearerToken({ value })
                  })
                  : null
              ),
              h.div.class("flex items-center justify-end gap-1.5 pt-0.5").children(
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "2xs",
                  attrs: { "data-testid": "custom-mcp-cancel-btn" },
                  onClick: ProjectConnectorsPanelMessage.ClickedCancelCustomForm(),
                  children: "Cancel"
                }),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "2xs",
                  attrs: { "data-testid": "custom-mcp-submit-btn" },
                  onClick: ProjectConnectorsPanelMessage.SubmittedCustomForm(),
                  children: "Save connector"
                })
              )
            )
          : null,

        // Search input
        Input(h, {
          value: model.search,
          placeholder: "Search connectors (Sentry, Linear, Stripe, Vercel…)",
          size: "sm",
          clearable: true,
          startAdornment: Icon(h, { name: "search", size: 13 }),
          ariaLabel: "Search connectors",
          testId: "connector-search-input",
          onInput: (value) => ProjectConnectorsPanelMessage.UpdatedSearch({ value }),
          onClear: ProjectConnectorsPanelMessage.UpdatedSearch({ value: "" })
        }),

        // Category pills
        h.div.class("flex flex-wrap gap-1").children(
          ...CONNECTOR_CATEGORIES.map((cat) =>
            Button(h, {
              key: cat,
              color: model.category === cat ? "primary" : "secondary",
              variant: model.category === cat ? "soft" : "ghost",
              size: "2xs",
              pill: true,
              attrs: { "data-testid": toCategoryTestId(cat) },
              onClick: ProjectConnectorsPanelMessage.PickedCategory({ category: cat }),
              children: cat
            })
          )
        ),

        // Connector cards or empty state
        visibleItems.length === 0
          ? EmptyMessage(h, {
            icon: "layers",
            title:
              model.subTab === "yours"
                ? "No connectors enabled yet"
                : "No matching connectors",
            description:
              model.subTab === "yours"
                ? "Switch to Discover to connect Sentry, GitHub, Linear, Stripe, or custom MCP servers."
                : "Try a different keyword or category."
          })
          : h.div.class("flex flex-col gap-2").children(
            ...visibleItems.map((item) => {
              const mcp = item.mcp
              const legacyEnabled = item.legacy?.enabled === true
              const hasCreds = mcp !== undefined ? mcpConnectorHasToken(mcp) : false
              const challenge = challengeByConnector.get(item.id.toLowerCase())
              const needsOAuth =
                mcp !== undefined &&
                mcp.enabled &&
                ((mcp.authMode === "oauth" && !hasCreds) || challenge !== undefined)
              const needsBearer =
                mcp !== undefined &&
                mcp.enabled &&
                mcp.authMode === "bearer" &&
                !hasCreds
              const isLiveConnected =
                mcp !== undefined &&
                mcp.enabled &&
                !needsOAuth &&
                !needsBearer &&
                (mcp.authMode === "none" || hasCreds)
              const tools = toolsByConnector.get(item.id.toLowerCase()) ?? []
              const isExpanded = model.expandedToolsConnectorId === item.id
              const isBusy = props.busyConnectorId === item.id

              return h.div
                .key(item.id)
                .attrs({ "data-testid": `connector-card-${item.id}` })
                .class("flex flex-col gap-2 rounded-xl border border-subtle bg-surface p-3")
                .children(
                  h.div.class("flex items-start justify-between gap-2.5").children(
                    h.div.class("flex min-w-0 flex-1 flex-col gap-0.5").children(
                      h.div.class("flex flex-wrap items-center gap-1.5").children(
                        h.span.class("text-xs font-medium text-primary").children(item.name),
                        Badge(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          children: item.category
                        }),
                        isLiveConnected
                          ? Badge(h, {
                            color: "success",
                            variant: "soft",
                            size: "sm",
                            attrs: { "data-testid": `connector-status-${item.id}` },
                            children: "Connected"
                          })
                          : needsOAuth
                            ? Badge(h, {
                              color: "warning",
                              variant: "soft",
                              size: "sm",
                              attrs: { "data-testid": `connector-status-${item.id}` },
                              children: "Authorization required"
                            })
                            : needsBearer
                              ? Badge(h, {
                                color: "warning",
                                variant: "soft",
                                size: "sm",
                                attrs: { "data-testid": `connector-status-${item.id}` },
                                children: "Token required"
                              })
                              : null
                      ),
                      h.span.class("text-[11px] text-secondary").children(item.description),
                      challenge !== undefined && challenge.reason.trim().length > 0
                        ? h.span
                          .attrs({ "data-testid": `connector-challenge-reason-${item.id}` })
                          .class("text-[11px] text-tertiary")
                          .children(challenge.reason)
                        : null
                    ),

                    h.div.class("flex shrink-0 items-center gap-1.5").children(
                      tools.length > 0
                        ? Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "2xs",
                          attrs: {
                            "data-testid": `connector-tools-toggle-${item.id}`,
                            "aria-expanded": isExpanded ? "true" : "false"
                          },
                          onClick: ProjectConnectorsPanelMessage.ClickedToggleToolsExpanded({
                            connectorId: item.id
                          }),
                          children: [
                            h.span(`${tools.length} ${tools.length === 1 ? "tool" : "tools"}`),
                            Icon(h, {
                              name: isExpanded ? "chevron-up" : "chevron-down",
                              size: 12
                            })
                          ]
                        })
                        : null,

                      mcp !== undefined && needsOAuth
                        ? [
                          Button(h, {
                            color: "primary",
                            variant: "solid",
                            size: "2xs",
                            loading: isBusy,
                            attrs: { "data-testid": `connector-authorize-${mcp.id}` },
                            onClick: ProjectConnectorsPanelMessage.ClickedStartOAuth({
                              connectorId: mcp.id
                            }),
                            children: "Authorize"
                          }),
                          Button(h, {
                            color: "secondary",
                            variant: "ghost",
                            size: "2xs",
                            disabled: isBusy,
                            attrs: { "data-testid": `connector-disconnect-${mcp.id}` },
                            onClick: ProjectConnectorsPanelMessage.ClickedDisconnectMcpConnector({
                              connectorId: mcp.id
                            }),
                            children: "Disconnect"
                          })
                        ]
                        : mcp !== undefined && needsBearer
                          ? [
                            Button(h, {
                              color: "primary",
                              variant: "outline",
                              size: "2xs",
                              disabled: isBusy,
                              attrs: { "data-testid": `connector-configure-${mcp.id}` },
                              onClick: ProjectConnectorsPanelMessage.ClickedConfigureConnector({
                                id: mcp.id,
                                name: mcp.name,
                                url: mcp.url,
                                authMode: mcp.authMode
                              }),
                              children: "Configure"
                            }),
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "2xs",
                              disabled: isBusy,
                              attrs: { "data-testid": `connector-disconnect-${mcp.id}` },
                              onClick: ProjectConnectorsPanelMessage.ClickedDisconnectMcpConnector({
                                connectorId: mcp.id
                              }),
                              children: "Disconnect"
                            })
                          ]
                          : mcp !== undefined && isLiveConnected
                            ? [
                              Button(h, {
                                color: "secondary",
                                variant: "ghost",
                                size: "2xs",
                                uniform: true,
                                disabled: isBusy,
                                attrs: {
                                  "data-testid": `connector-configure-${mcp.id}`,
                                  "aria-label": `Configure ${item.name}`
                                },
                                onClick: ProjectConnectorsPanelMessage.ClickedConfigureConnector({
                                  id: mcp.id,
                                  name: mcp.name,
                                  url: mcp.url,
                                  authMode: mcp.authMode
                                }),
                                children: Icon(h, { name: "settings", size: 12 })
                              }),
                              Button(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "2xs",
                                loading: isBusy,
                                attrs: { "data-testid": `connector-disconnect-${mcp.id}` },
                                onClick: ProjectConnectorsPanelMessage.ClickedDisconnectMcpConnector({
                                  connectorId: mcp.id
                                }),
                                children: "Disconnect"
                              })
                            ]
                            : mcp !== undefined
                              ? [
                                Button(h, {
                                  color: "secondary",
                                  variant: "outline",
                                  size: "2xs",
                                  loading: isBusy,
                                  attrs: { "data-testid": `connector-toggle-${item.id}` },
                                  onClick: ProjectConnectorsPanelMessage.ClickedToggleCatalogConnector({
                                    slug: item.id
                                  }),
                                  children: "Connect"
                                }),
                                Button(h, {
                                  color: "secondary",
                                  variant: "ghost",
                                  size: "2xs",
                                  disabled: isBusy,
                                  attrs: { "data-testid": `connector-disconnect-${mcp.id}` },
                                  onClick: ProjectConnectorsPanelMessage.ClickedDisconnectMcpConnector({
                                    connectorId: mcp.id
                                  }),
                                  children: "Disconnect"
                                })
                              ]
                              : item.id === "custom-mcp"
                                ? Button(h, {
                                  color: "secondary",
                                  variant: "outline",
                                  size: "2xs",
                                  attrs: { "data-testid": "connector-toggle-custom-mcp" },
                                  onClick: ProjectConnectorsPanelMessage.ClickedToggleCustomForm(),
                                  children: "Configure"
                                })
                                : Button(h, {
                                  color: legacyEnabled ? "success" : "secondary",
                                  variant: legacyEnabled ? "soft" : "outline",
                                  size: "2xs",
                                  loading: isBusy,
                                  attrs: { "data-testid": `connector-toggle-${item.id}` },
                                  onClick: ProjectConnectorsPanelMessage.ClickedToggleCatalogConnector({
                                    slug: item.id
                                  }),
                                  children: legacyEnabled ? "Connected" : "Connect"
                                })
                    )
                  ),

                  // Discovered MCP tools drawer
                  isExpanded && tools.length > 0
                    ? h.div
                      .attrs({ "data-testid": `connector-tools-list-${item.id}` })
                      .class("flex flex-col gap-1.5 border-t border-subtle pt-2")
                      .children(
                        ...tools.map((tool) =>
                          h.div
                            .key(tool.qualifiedName)
                            .attrs({ "data-testid": `connector-tool-row-${tool.qualifiedName}` })
                            .class("flex flex-col gap-0.5 rounded-lg bg-surface-secondary px-2.5 py-1.5")
                            .children(
                              h.code
                                .class("font-mono text-[11px] font-medium text-primary")
                                .children(tool.qualifiedName),
                              tool.description !== undefined && tool.description.length > 0
                                ? h.span
                                  .class("text-[11px] text-secondary")
                                  .children(tool.description)
                                : null
                            )
                        )
                      )
                    : null
                )
            })
          )
      )
  }
})
