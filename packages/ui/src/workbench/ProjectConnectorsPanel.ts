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
import { Icon } from "../icons/index.ts"
import {
  Button,
  Input,
  type MenuActionItem,
  MoreMenu,
  SegmentedControl,
  Switch
} from "../primitives/index.ts"
import type { RingGlyphOptions } from "../RingGlyph.ts"
import { RowList } from "../Row.ts"
import {
  SettingsAdvanced,
  SettingsNote,
  SettingsRow,
  SettingsSection,
  toggleSettingsAdvanced
} from "./SettingsSection.ts"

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
  localError: Schema.NullOr(Schema.String),
  /** The open `Advanced` folds. */
  advancedOpen: Schema.Array(Schema.String)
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
  ClickedToggleToolsExpanded: { connectorId: Schema.String },
  ToggledAdvanced: { id: Schema.String, open: Schema.Boolean }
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
    localError: null,
    advancedOpen: []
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
        return $.evolve({ localError: "Enter a server name." })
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
        return $.evolve({ localError: "Enter a token." })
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
      }),
    ToggledAdvanced: ($, { id, open }) =>
      $.evolve({ advancedOpen: toggleSettingsAdvanced($.model.advancedOpen, id, open) })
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
    const advancedId = `connectors-${props.projectId}`
    const expandedTools = model.expandedToolsConnectorId !== null
      ? toolsByConnector.get(model.expandedToolsConnectorId.toLowerCase()) ?? []
      : []

    const disconnectItem = (id: string): MenuActionItem => ({
      value: "disconnect",
      label: "Disconnect",
      icon: "trash",
      danger: true,
      testId: `connector-disconnect-${id}`
    })

    const connectorRow = (item: ConnectorCardItem) => {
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
      const isBusy = props.busyConnectorId === item.id
      const statusTestId = `connector-status-${item.id}`

      const ring: RingGlyphOptions = isBusy
        ? { state: "working" }
        : isLiveConnected || (mcp === undefined && legacyEnabled)
          ? { state: "semantic", tone: "ok", label: "Connected" }
          : needsOAuth
            ? { state: "semantic", tone: "warn", label: "Needs login" }
            : needsBearer
              ? { state: "semantic", tone: "warn", label: "Needs token" }
              : { label: "Off" }

      const pickMore = (value: string) =>
        value === "disconnect" && mcp !== undefined
          ? ProjectConnectorsPanelMessage.ClickedDisconnectMcpConnector({ connectorId: mcp.id })
          : value === "tools"
            ? ProjectConnectorsPanelMessage.ClickedToggleToolsExpanded({ connectorId: item.id })
            : value === "configure" && mcp !== undefined
              ? ProjectConnectorsPanelMessage.ClickedConfigureConnector({
                id: mcp.id,
                name: mcp.name,
                url: mcp.url,
                authMode: mcp.authMode
              })
              : undefined

      const more = (items: ReadonlyArray<MenuActionItem>) =>
        MoreMenu(h, {
          key: `connector-more-${item.id}`,
          label: `${item.name} actions`,
          align: "end",
          disabled: isBusy,
          testId: `connector-more-${item.id}`,
          items,
          onPick: pickMore
        })

      const ghost = (label: string, testId: string, onClick: ProjectConnectorsPanelMessage) =>
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "xs",
          loading: isBusy,
          attrs: { "data-testid": testId },
          onClick,
          children: label
        })

      const control = mcp !== undefined && needsOAuth
        ? h.span.class("oa-settings-value").children(
          ghost(
            "Log in",
            `connector-authorize-${mcp.id}`,
            ProjectConnectorsPanelMessage.ClickedStartOAuth({ connectorId: mcp.id })
          ),
          more([disconnectItem(mcp.id)])
        )
        : mcp !== undefined && needsBearer
          ? h.span.class("oa-settings-value").children(
            ghost(
              "Add token",
              `connector-configure-${mcp.id}`,
              ProjectConnectorsPanelMessage.ClickedConfigureConnector({
                id: mcp.id,
                name: mcp.name,
                url: mcp.url,
                authMode: mcp.authMode
              })
            ),
            more([disconnectItem(mcp.id)])
          )
          : mcp !== undefined && isLiveConnected
            ? more([
              ...(tools.length > 0
                ? [{
                  value: "tools",
                  label: `${tools.length} ${tools.length === 1 ? "tool" : "tools"}`,
                  icon: "layers" as const,
                  checked: model.expandedToolsConnectorId === item.id,
                  testId: `connector-tools-toggle-${item.id}`
                }]
                : []),
              {
                value: "configure",
                label: "Configure",
                icon: "settings",
                testId: `connector-configure-${mcp.id}`
              },
              disconnectItem(mcp.id)
            ])
            : mcp !== undefined
              ? h.span.class("oa-settings-value").children(
                ghost(
                  "Connect",
                  `connector-toggle-${item.id}`,
                  ProjectConnectorsPanelMessage.ClickedToggleCatalogConnector({ slug: item.id })
                ),
                more([disconnectItem(mcp.id)])
              )
              : item.id === "custom-mcp"
                ? ghost("Add", "connector-toggle-custom-mcp", ProjectConnectorsPanelMessage.ClickedToggleCustomForm())
                : legacyEnabled
                  ? Switch(h, {
                    checked: true,
                    disabled: isBusy,
                    ariaLabel: item.name,
                    testId: `connector-toggle-${item.id}`,
                    onCheckedChange: () =>
                      ProjectConnectorsPanelMessage.ClickedToggleCatalogConnector({ slug: item.id })
                  })
                  : ghost(
                    "Connect",
                    `connector-toggle-${item.id}`,
                    ProjectConnectorsPanelMessage.ClickedToggleCatalogConnector({ slug: item.id })
                  )

      const hintSentence = needsOAuth && challenge !== undefined && challenge.reason.trim().length > 0
        ? challenge.reason
        : item.description

      return SettingsRow(h, {
        key: item.id,
        testId: `connector-card-${item.id}`,
        ring: { ...ring, decorative: false, testId: statusTestId },
        ...(tools.length > 0
          ? { pair: { primary: item.name, muted: `${tools.length} ${tools.length === 1 ? "tool" : "tools"}` } }
          : { title: item.name }),
        ...(hintSentence.trim().length > 0
          ? { hint: { id: `connector-hint-${item.id}`, name: item.name, sentence: hintSentence } }
          : {}),
        control
      })
    }

    const customForm = model.customOpen
      ? h.div
        .attrs({ "data-testid": "custom-mcp-form" })
        .class("oa-settings-fields")
        .children(
          h.div.class("flex items-center justify-between gap-2").children(
            h.span.class("oa-settings-title").children(
              model.customId.trim().length > 0
                ? model.customName || model.customId
                : "Custom server"
            ),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              uniform: true,
              attrs: {
                "aria-label": "Close",
                "data-testid": "custom-mcp-close-btn"
              },
              onClick: ProjectConnectorsPanelMessage.ClickedCancelCustomForm(),
              children: Icon(h, { name: "x", size: 12 })
            })
          ),
          Input(h, {
            value: model.customName,
            placeholder: "Name, like Internal Docs",
            size: "sm",
            ariaLabel: "Server name",
            testId: "custom-mcp-name-input",
            onInput: (value) => ProjectConnectorsPanelMessage.UpdatedCustomName({ value })
          }),
          Input(h, {
            value: model.customUrl,
            placeholder: "https://mcp.example.com/mcp",
            size: "sm",
            invalid: model.localError !== null,
            ariaLabel: "Server URL",
            testId: "custom-mcp-url-input",
            onInput: (value) => ProjectConnectorsPanelMessage.UpdatedCustomUrl({ value })
          }),
          SegmentedControl(h, {
            key: "custom-mcp-auth-seg",
            value: model.customAuthMode,
            size: "sm",
            ariaLabel: "Sign-in method",
            testId: "custom-mcp-auth-seg",
            options: [
              { value: "oauth", label: "Log in" },
              { value: "bearer", label: "Token" },
              { value: "none", label: "None" }
            ],
            onChange: (value) => ProjectConnectorsPanelMessage.PickedCustomAuthMode({ value })
          }),
          model.customAuthMode === "bearer"
            ? Input(h, {
              type: "password",
              value: model.customBearerToken,
              placeholder:
                editingExisting !== undefined && mcpConnectorHasToken(editingExisting)
                  ? "New token"
                  : "Token",
              size: "sm",
              ariaLabel: "Token",
              testId: "custom-mcp-bearer-input",
              attrs: { autocomplete: "new-password" },
              onInput: (value) => ProjectConnectorsPanelMessage.UpdatedCustomBearerToken({ value })
            })
            : null,
          h.div.class("flex items-center justify-end gap-2").children(
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              attrs: { "data-testid": "custom-mcp-cancel-btn" },
              onClick: ProjectConnectorsPanelMessage.ClickedCancelCustomForm(),
              children: "Cancel"
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              attrs: { "data-testid": "custom-mcp-submit-btn" },
              onClick: ProjectConnectorsPanelMessage.SubmittedCustomForm(),
              children: "Save"
            })
          )
        )
      : null

    const toolsList = model.expandedToolsConnectorId !== null && expandedTools.length > 0
      ? h.div
        .attrs({ "data-testid": `connector-tools-list-${model.expandedToolsConnectorId}` })
        .children(
          RowList(h, {
            label: "Tools",
            children: expandedTools.map((tool) =>
              SettingsRow(h, {
                key: tool.qualifiedName,
                testId: `connector-tool-row-${tool.qualifiedName}`,
                icon: "terminal",
                title: tool.qualifiedName,
                ...(tool.description !== undefined && tool.description.length > 0
                  ? {
                    hint: {
                      id: `connector-tool-hint-${tool.qualifiedName}`,
                      name: tool.name,
                      sentence: tool.description
                    }
                  }
                  : {})
              })
            )
          })
        )
      : null

    return h.div
      .attrs({ "data-testid": "project-connectors-panel" })
      .class("flex min-w-0 w-full flex-col gap-3")
      .children(
        h.div.class("flex flex-wrap items-center gap-2").children(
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
          h.div.class("min-w-48 flex-1").children(
            Input(h, {
              value: model.search,
              placeholder: "Search connectors",
              size: "sm",
              clearable: true,
              startAdornment: Icon(h, { name: "search", size: 13 }),
              ariaLabel: "Search connectors",
              testId: "connector-search-input",
              onInput: (value) => ProjectConnectorsPanelMessage.UpdatedSearch({ value }),
              onClear: ProjectConnectorsPanelMessage.UpdatedSearch({ value: "" })
            })
          )
        ),
        activeError !== null
          ? SettingsNote(h, { text: activeError, tone: "alert", testId: "connectors-error-alert" })
          : null,
        props.notice !== null
          ? SettingsNote(h, { text: props.notice, testId: "connectors-notice-alert" })
          : null,
        customForm,
        SettingsSection(h, {
          title: "Connectors",
          hideTitle: true,
          rows: visibleItems.map(connectorRow),
          after: [
            visibleItems.length === 0
              ? SettingsNote(h, {
                text: model.subTab === "yours" ? "No connectors yet." : "No matches."
              })
              : null,
            toolsList,
            SettingsAdvanced(h, {
              id: advancedId,
              openIds: model.advancedOpen,
              onToggle: (id, open) => ProjectConnectorsPanelMessage.ToggledAdvanced({ id, open }),
              rows: [
                SettingsRow(h, {
                  key: "adv-custom",
                  icon: "plus",
                  label: "Custom server",
                  hint: {
                    id: `connectors-hint-custom-${props.projectId}`,
                    sentence: "Add any remote MCP server by URL."
                  },
                  control: Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    attrs: { "data-testid": "connectors-add-custom-btn" },
                    onClick: ProjectConnectorsPanelMessage.ClickedToggleCustomForm(),
                    children: model.customOpen ? "Close" : "Add"
                  })
                }),
                props.mcpConnectors.length > 0
                  ? SettingsRow(h, {
                    key: "adv-refresh",
                    icon: "refresh",
                    label: "Tools",
                    control: Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      loading: props.loadingTools,
                      attrs: { "data-testid": "connectors-refresh-tools-btn" },
                      onClick: ProjectConnectorsPanelMessage.ClickedRefreshTools({}),
                      children: "Refresh"
                    })
                  })
                  : null
              ],
              children: [
                h.div.class("flex flex-wrap gap-1").children(
                  ...CONNECTOR_CATEGORIES.map((cat) =>
                    Button(h, {
                      key: cat,
                      color: "secondary",
                      variant: model.category === cat ? "soft" : "ghost",
                      size: "xs",
                      attrs: {
                        "data-testid": toCategoryTestId(cat),
                        "aria-pressed": model.category === cat ? "true" : "false"
                      },
                      onClick: ProjectConnectorsPanelMessage.PickedCategory({ category: cat }),
                      children: cat
                    })
                  )
                )
              ]
            })
          ]
        })
      )
  }
})
