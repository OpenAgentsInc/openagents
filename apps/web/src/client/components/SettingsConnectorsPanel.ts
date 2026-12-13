import type { ConnectorAccessMode, ConnectorScope } from "@openagentsinc/shared/scoped-connectors.ts"
import {
  Alert,
  Button,
  ButtonLink,
  Input,
  SegmentedControl,
  Select,
  SettingsRow,
  SettingsSection,
  Textarea
} from "@openagentsinc/ui"
import { Stream } from "effect"
import { Subscription } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  ACCESS_MODE_ITEMS,
  AUTH_TYPE_ITEMS,
  CreateOpenApiCmd,
  DisconnectGitHubTokenCmd,
  DisconnectOAuthCmd,
  effectiveProjects,
  effectiveTeams,
  isAccessMode,
  isAuthType,
  LoadScopeConnectorsCmd,
  OAUTH_PROVIDER_ROWS,
  type OpenApiAuthType,
  PatchMountAccessModeCmd,
  PatchOpenApiAccessModeCmd,
  RemoveOpenApiCmd,
  resolveActiveTarget,
  SaveGitHubTokenCmd,
  SettingsConnectorsMessage,
  SettingsConnectorsModel,
  SettingsConnectorsPanelProps,
  StartOAuthCmd
} from "../commands/settingsConnectorsCommands.ts"

export { SettingsConnectorsPanelProps }

export const SettingsConnectorsPanel = Html.component({
  name: "SettingsConnectorsPanel",
  props: SettingsConnectorsPanelProps,
  model: SettingsConnectorsModel,
  message: SettingsConnectorsMessage,
  restore: false
}).make({
  init: ({ props }) => ({
    scope: "account" as ConnectorScope,
    selectedTeamId: props.activeTeamId ?? props.teams[0]?.id ?? null,
    selectedProjectId: props.projects[0]?.id ?? null,
    loadedKey: null,
    refreshTick: 0,
    loading: false,
    fetchedTeams: [],
    fetchedProjects: [],
    connections: [],
    mounts: [],
    openApiConnectors: [],
    busyProvider: null,
    busyMountId: null,
    authorizeUrl: null,
    authorizeProvider: null,
    error: null,
    formOpen: false,
    submittingForm: false,
    aliasDraft: "",
    specDraft: "",
    accessModeDraft: "approval_gated_write" as ConnectorAccessMode,
    authTypeDraft: "none" as OpenApiAuthType,
    headerNameDraft: "X-API-Key",
    queryParamDraft: "api_key",
    tokenDraft: "",
    usernameDraft: "",
    passwordDraft: "",
    githubConnectedOverride: null,
    githubLoginOverride: null,
    githubToolsCount: 0,
    githubFormOpen: false,
    githubTokenDraft: "",
    savingGithubToken: false,
    disconnectingGithub: false
  }),
  subscriptions: ({ model, props }) => {
    if (typeof window === "undefined") return []
    const { scope, targetId } = resolveActiveTarget(props, model)
    const desiredKey = `${scope}:${targetId ?? "self"}:${model.refreshTick}`
    if (model.loadedKey === desiredKey) return []
    return [
      Subscription.make(
        `settings/connectors-load/${desiredKey}`,
        Stream.make(SettingsConnectorsMessage.RequestedLoad({ key: desiredKey }))
      )
    ]
  },
  update: {
    RequestedLoad: ($, { key }) => {
      const { scope, targetId } = resolveActiveTarget($.props, $.model)
      const fetchScopes =
        ($.props.teams.length === 0 && $.model.fetchedTeams.length === 0) ||
        ($.props.projects.length === 0 && $.model.fetchedProjects.length === 0)
      return $.evolve({ loading: true, loadedKey: key }).run(
        LoadScopeConnectorsCmd.make({ key, scope, targetId, fetchScopes })
      )
    },
    SettledLoad: (
      $,
      {
        key,
        teams,
        projects,
        connections,
        mounts,
        openApiConnectors,
        githubConnected,
        githubLogin,
        githubToolsCount,
        error
      }
    ) =>
      $.model.loadedKey !== key
        ? $
        : $.evolve({
            loading: false,
            ...(teams.length > 0 ? { fetchedTeams: [...teams] } : {}),
            ...(projects.length > 0 ? { fetchedProjects: [...projects] } : {}),
            connections: [...connections],
            mounts: [...mounts],
            openApiConnectors: [...openApiConnectors],
            ...(githubConnected !== null
              ? {
                  githubConnectedOverride: githubConnected,
                  githubLoginOverride: githubLogin,
                  githubToolsCount
                }
              : {}),
            error
          }),
    SelectedScope: ($, { scope }) =>
      $.evolve({
        scope,
        error: null,
        authorizeUrl: null,
        authorizeProvider: null
      }),
    SelectedTeam: ($, { teamId }) =>
      $.evolve({ selectedTeamId: teamId, error: null }),
    SelectedProject: ($, { projectId }) =>
      $.evolve({ selectedProjectId: projectId, error: null }),
    ClickedStartOAuth: ($, { provider }) => {
      const { scope, targetId } = resolveActiveTarget($.props, $.model)
      return $.evolve({
        busyProvider: provider,
        error: null,
        authorizeUrl: null,
        authorizeProvider: null
      }).run(StartOAuthCmd.make({ provider, ownerScope: scope, ownerId: targetId }))
    },
    SettledStartOAuth: ($, { provider, authorizeUrl, error }) =>
      $.evolve({
        busyProvider: null,
        authorizeUrl,
        authorizeProvider: authorizeUrl ? provider : null,
        error
      }),
    ClickedDisconnectOAuth: ($, { connectionId }) =>
      $.evolve({ busyMountId: connectionId, error: null }).run(
        DisconnectOAuthCmd.make({ connectionId })
      ),
    ClickedRemoveOpenApi: ($, { mountId }) =>
      $.evolve({ busyMountId: mountId, error: null }).run(
        RemoveOpenApiCmd.make({ mountId })
      ),
    ChangedOpenApiAccessMode: ($, { mountId, accessMode }) =>
      $.evolve({
        busyMountId: mountId,
        error: null,
        openApiConnectors: $.model.openApiConnectors.map((c) =>
          c.mountId === mountId ? { ...c, accessMode } : c
        )
      }).run(PatchOpenApiAccessModeCmd.make({ mountId, accessMode })),
    ChangedMountAccessMode: ($, { scope, scopeId, mountId, accessMode }) =>
      $.evolve({
        busyMountId: mountId,
        error: null,
        mounts: $.model.mounts.map((m) =>
          m.mountId === mountId ? { ...m, accessMode } : m
        )
      }).run(PatchMountAccessModeCmd.make({ scope, scopeId, mountId, accessMode })),
    SettledMutation: ($, { error }) =>
      $.evolve({
        busyMountId: null,
        error,
        refreshTick: $.model.refreshTick + 1
      }),
    ToggledAddApiForm: ($, { open }) =>
      $.evolve({
        formOpen: open,
        ...(open ? { githubFormOpen: false } : {}),
        error: null
      }),
    ChangedAlias: ($, { value }) => $.evolve({ aliasDraft: value }),
    ChangedSpec: ($, { value }) => $.evolve({ specDraft: value }),
    ChangedAccessModeDraft: ($, { value }) => $.evolve({ accessModeDraft: value }),
    ChangedAuthTypeDraft: ($, { value }) => $.evolve({ authTypeDraft: value }),
    ChangedHeaderName: ($, { value }) => $.evolve({ headerNameDraft: value }),
    ChangedQueryParam: ($, { value }) => $.evolve({ queryParamDraft: value }),
    ChangedToken: ($, { value }) => $.evolve({ tokenDraft: value }),
    ChangedUsername: ($, { value }) => $.evolve({ usernameDraft: value }),
    ChangedPassword: ($, { value }) => $.evolve({ passwordDraft: value }),
    SubmittedAddApi: ($) => {
      const { scope, targetId } = resolveActiveTarget($.props, $.model)
      return $.evolve({ submittingForm: true, error: null }).run(
        CreateOpenApiCmd.make({
          scope,
          scopeId: targetId,
          alias: $.model.aliasDraft,
          specInput: $.model.specDraft,
          accessMode: $.model.accessModeDraft,
          authType: $.model.authTypeDraft,
          headerName: $.model.headerNameDraft,
          queryParam: $.model.queryParamDraft,
          token: $.model.tokenDraft,
          username: $.model.usernameDraft,
          password: $.model.passwordDraft
        })
      )
    },
    SettledAddApi: ($, { ok, error }) =>
      ok
        ? $.evolve({
            submittingForm: false,
            formOpen: false,
            aliasDraft: "",
            specDraft: "",
            tokenDraft: "",
            usernameDraft: "",
            passwordDraft: "",
            error: null,
            refreshTick: $.model.refreshTick + 1
          })
        : $.evolve({
            submittingForm: false,
            error
          }),
    ToggledGitHubTokenForm: ($, { open }) =>
      $.evolve({
        githubFormOpen: open,
        ...(open ? { formOpen: false } : {}),
        error: null
      }),
    ChangedGitHubToken: ($, { value }) => $.evolve({ githubTokenDraft: value }),
    SubmittedGitHubToken: ($) =>
      $.evolve({ savingGithubToken: true, error: null }).run(
        SaveGitHubTokenCmd.make({ token: $.model.githubTokenDraft })
      ),
    SettledSaveGitHubToken: ($, { ok, login, toolsCount, error }) =>
      ok
        ? $.evolve({
            savingGithubToken: false,
            githubFormOpen: false,
            githubTokenDraft: "",
            githubConnectedOverride: true,
            githubLoginOverride: login,
            githubToolsCount: toolsCount,
            error: null
          })
        : $.evolve({
            savingGithubToken: false,
            error
          }),
    ClickedDisconnectGitHub: ($) =>
      $.evolve({ disconnectingGithub: true, error: null }).run(
        DisconnectGitHubTokenCmd.make({})
      ),
    SettledDisconnectGitHub: ($, { ok, error }) =>
      ok
        ? $.evolve({
            disconnectingGithub: false,
            githubFormOpen: false,
            githubTokenDraft: "",
            githubConnectedOverride: false,
            githubLoginOverride: null,
            githubToolsCount: 0,
            error: null
          })
        : $.evolve({
            disconnectingGithub: false,
            error
          })
  },
  view: (h, model) => {
    const props = h.props
    const { scope, targetId } = resolveActiveTarget(props, model)
    const teams = effectiveTeams(props, model)
    const projects = effectiveProjects(props, model)
    const teamOptions = teams.map((t) => ({ value: t.id, label: t.name }))
    const projectOptions = projects.map((p) => ({ value: p.id, label: p.name }))

    const scopeOptions = [
      { value: "account", label: "Personal" },
      ...(teams.length > 0 ? [{ value: "team", label: "Team" }] : []),
      ...(projects.length > 0 ? [{ value: "project", label: "Project" }] : [])
    ]

    const effectiveGithubConnected =
      model.githubConnectedOverride !== null
        ? model.githubConnectedOverride
        : props.githubConnected
    const effectiveGithubLogin =
      model.githubConnectedOverride !== null
        ? model.githubLoginOverride
        : (props.githubLogin ?? null)

    const connectedRows = [
      scope === "account"
        ? SettingsRow(h, {
            key: "connector-github",
            ring: effectiveGithubConnected
              ? { state: "semantic", tone: "ok", size: 12 }
              : { state: "idle", size: 12 },
            pair: {
              primary: "GitHub",
              muted: effectiveGithubConnected
                ? effectiveGithubLogin
                  ? `@${effectiveGithubLogin}`
                  : "Connected"
                : "Disconnected"
            },
            control: h.div.class("flex items-center gap-2").children(
              Button(h, {
                variant: model.githubFormOpen || effectiveGithubConnected ? "ghost" : "outline",
                color: "secondary",
                size: "xs",
                disabled: model.savingGithubToken || model.disconnectingGithub,
                attrs: { "data-testid": "settings-github-token-toggle" },
                onClick: SettingsConnectorsMessage.ToggledGitHubTokenForm({
                  open: !model.githubFormOpen
                }),
                children: model.githubFormOpen
                  ? "Close"
                  : effectiveGithubConnected
                  ? "Update"
                  : "Add token"
              }),
              effectiveGithubConnected
                ? Button(h, {
                    variant: "ghost",
                    color: "secondary",
                    size: "xs",
                    loading: model.disconnectingGithub,
                    disabled: model.disconnectingGithub || model.savingGithubToken,
                    attrs: { "data-testid": "settings-github-disconnect" },
                    onClick: SettingsConnectorsMessage.ClickedDisconnectGitHub(),
                    children: model.disconnectingGithub ? "Removing…" : "Disconnect"
                  })
                : null
            )
          })
        : null,

      ...model.connections.map((conn) => {
        const matchingMount = model.mounts.find((m) => m.connectionId === conn.connectionId) ?? null
        const isOk = conn.status === "connected"
        return SettingsRow(h, {
          key: `oauth-${conn.connectionId}`,
          ring: { state: "semantic", tone: isOk ? "ok" : "alert", size: 12 },
          pair: {
            primary: conn.displayName,
            muted: conn.accountLabel || (isOk ? "Connected" : conn.status)
          },
          control: h.div.class("flex items-center gap-2").children(
            matchingMount && targetId
              ? Select(h, {
                  key: `mount-mode-${matchingMount.mountId}`,
                  props: {
                    value: matchingMount.accessMode,
                    items: [...ACCESS_MODE_ITEMS],
                    size: "xs",
                    variant: "outline",
                    ariaLabel: `${conn.displayName} access`,
                    testId: `connector-mount-access-${matchingMount.mountId}`,
                    disabled: model.busyMountId === matchingMount.mountId
                  },
                  onEmit: {
                    Picked: ({ value }) =>
                      isAccessMode(value)
                        ? SettingsConnectorsMessage.ChangedMountAccessMode({
                            scope,
                            scopeId: targetId,
                            mountId: matchingMount.mountId,
                            accessMode: value
                          })
                        : undefined
                  }
                })
              : null,
            Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "xs",
              disabled: model.busyMountId === conn.connectionId,
              attrs: { "data-testid": `connector-disconnect-${conn.connectionId}` },
              onClick: SettingsConnectorsMessage.ClickedDisconnectOAuth({
                connectionId: conn.connectionId
              }),
              children: "Disconnect"
            })
          )
        })
      }),

      ...model.openApiConnectors.map((api) =>
        SettingsRow(h, {
          key: `openapi-${api.mountId}`,
          ring: api.enabled
            ? { state: "semantic", tone: "ok", size: 12 }
            : { state: "idle", size: 12 },
          pair: {
            primary: api.displayName,
            muted: `${api.toolCount} tools`
          },
          control: h.div.class("flex items-center gap-2").children(
            Select(h, {
              key: `openapi-mode-${api.mountId}`,
              props: {
                value: api.accessMode,
                items: [...ACCESS_MODE_ITEMS],
                size: "xs",
                variant: "outline",
                ariaLabel: `${api.displayName} access`,
                testId: `openapi-access-${api.mountId}`,
                disabled: model.busyMountId === api.mountId
              },
              onEmit: {
                Picked: ({ value }) =>
                  isAccessMode(value)
                    ? SettingsConnectorsMessage.ChangedOpenApiAccessMode({
                        mountId: api.mountId,
                        accessMode: value
                      })
                    : undefined
              }
            }),
            Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "xs",
              disabled: model.busyMountId === api.mountId,
              attrs: { "data-testid": `openapi-remove-${api.mountId}` },
              onClick: SettingsConnectorsMessage.ClickedRemoveOpenApi({ mountId: api.mountId }),
              children: "Remove"
            })
          )
        })
      ),

      scope !== "account" &&
      model.connections.length === 0 &&
      model.openApiConnectors.length === 0 &&
      !model.loading
        ? SettingsRow(h, {
            key: "scope-empty",
            ring: { state: "idle", size: 12 },
            pair: {
              primary: "None",
              muted: scope === "team" ? "Team" : "Project"
            }
          })
        : null
    ]

    const connectedProviders = new Set(
      model.connections.filter((c) => c.status === "connected").map((c) => c.provider)
    )

    return h.div
      .class("oa-settings-stack")
      .attrs({ "data-testid": "settings-connectors-page" })
      .children(
        model.error !== null
          ? Alert(h, {
              color: "danger",
              description: model.error,
              attrs: { "data-testid": "settings-connectors-error" }
            })
          : null,

        model.authorizeUrl !== null
          ? Alert(h, {
              color: "info",
              description: "Finish OAuth.",
              actions: [
                ButtonLink(h, {
                  href: model.authorizeUrl,
                  variant: "outline",
                  color: "secondary",
                  size: "xs",
                  attrs: {
                    target: "_blank",
                    rel: "noopener noreferrer",
                    "data-testid": "settings-connectors-oauth-link"
                  },
                  children: "Open OAuth"
                })
              ]
            })
          : null,

        SettingsSection(h, {
          key: "connectors-scope",
          title: "Scope",
          rows: [
            SettingsRow(h, {
              key: "scope-mode",
              pair: {
                primary: "Target",
                muted:
                  scope === "account"
                    ? "Private"
                    : scope === "team"
                    ? "Shared"
                    : "Scoped"
              },
              control: SegmentedControl(h, {
                value: scope,
                size: "sm",
                ariaLabel: "Connector scope",
                testId: "settings-connectors-scope",
                options: scopeOptions,
                onChange: (next) =>
                  next === "account" || next === "team" || next === "project"
                    ? SettingsConnectorsMessage.SelectedScope({ scope: next })
                    : undefined
              })
            }),
            scope === "team" && teamOptions.length > 0
              ? SettingsRow(h, {
                  key: "scope-team-picker",
                  pair: { primary: "Team", muted: "Shared" },
                  control: Select(h, {
                    key: "scope-team-select",
                    props: {
                      value: targetId,
                      items: teamOptions,
                      size: "xs",
                      variant: "outline",
                      ariaLabel: "Team",
                      testId: "settings-connectors-team-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => SettingsConnectorsMessage.SelectedTeam({ teamId: value })
                    }
                  })
                })
              : null,
            scope === "project" && projectOptions.length > 0
              ? SettingsRow(h, {
                  key: "scope-project-picker",
                  pair: { primary: "Project", muted: "Scoped" },
                  control: Select(h, {
                    key: "scope-project-select",
                    props: {
                      value: targetId,
                      items: projectOptions,
                      size: "xs",
                      variant: "outline",
                      ariaLabel: "Project",
                      testId: "settings-connectors-project-select"
                    },
                    onEmit: {
                      Picked: ({ value }) =>
                        SettingsConnectorsMessage.SelectedProject({ projectId: value })
                    }
                  })
                })
              : null
          ]
        }),

        SettingsSection(h, {
          key: "connectors-connected",
          title: "Connected",
          rows: connectedRows,
          after:
            scope === "account" && model.githubFormOpen
              ? [
                  h.div
                    .class("oa-settings-fields flex flex-col gap-3 pt-2")
                    .attrs({ "data-testid": "settings-github-token-form" })
                    .children(
                      h.label.class("flex flex-col gap-1").children(
                        h.span.class("text-xs text-secondary").children("Token"),
                        Input(h, {
                          name: "githubToken",
                          type: "password",
                          size: "sm",
                          value: model.githubTokenDraft,
                          placeholder: "ghp_…",
                          disabled: model.savingGithubToken,
                          testId: "settings-github-token-input",
                          onInput: (value) => SettingsConnectorsMessage.ChangedGitHubToken({ value })
                        })
                      ),
                      h.div.class("flex items-center gap-2 pt-1").children(
                        Button(h, {
                          variant: "solid",
                          color: "primary",
                          size: "sm",
                          loading: model.savingGithubToken,
                          disabled: model.savingGithubToken,
                          attrs: { "data-testid": "settings-github-token-submit" },
                          onClick: SettingsConnectorsMessage.SubmittedGitHubToken(),
                          children: model.savingGithubToken ? "Saving…" : "Save"
                        }),
                        Button(h, {
                          variant: "ghost",
                          color: "secondary",
                          size: "sm",
                          disabled: model.savingGithubToken,
                          attrs: { "data-testid": "settings-github-token-cancel" },
                          onClick: SettingsConnectorsMessage.ToggledGitHubTokenForm({ open: false }),
                          children: "Cancel"
                        })
                      )
                    )
                ]
              : undefined
        }),

        SettingsSection(h, {
          key: "connectors-openapi",
          title: "Custom APIs",
          rows: [
            SettingsRow(h, {
              key: "openapi-add-row",
              icon: "plug",
              pair: {
                primary: "OpenAPI spec",
                muted: "REST tools"
              },
              control: Button(h, {
                variant: model.formOpen ? "ghost" : "outline",
                color: "secondary",
                size: "xs",
                attrs: { "data-testid": "settings-openapi-add-toggle" },
                onClick: SettingsConnectorsMessage.ToggledAddApiForm({ open: !model.formOpen }),
                children: model.formOpen ? "Close" : "Add API"
              })
            })
          ],
          after: model.formOpen
            ? [
                h.div
                  .class("oa-settings-fields flex flex-col gap-3 pt-2")
                  .attrs({ "data-testid": "settings-openapi-form" })
                  .children(
                    h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
                      h.label.class("flex flex-col gap-1").children(
                        h.span.class("text-xs text-secondary").children("Alias"),
                        Input(h, {
                          name: "alias",
                          size: "sm",
                          value: model.aliasDraft,
                          placeholder: "acme-notes",
                          disabled: model.submittingForm,
                          testId: "settings-openapi-alias",
                          onInput: (value) => SettingsConnectorsMessage.ChangedAlias({ value })
                        })
                      ),
                      h.label.class("flex flex-col gap-1").children(
                        h.span.class("text-xs text-secondary").children("Access"),
                        Select(h, {
                          key: "openapi-draft-access",
                          props: {
                            value: model.accessModeDraft,
                            items: [...ACCESS_MODE_ITEMS],
                            size: "sm",
                            variant: "outline",
                            block: true,
                            ariaLabel: "OpenAPI access mode",
                            testId: "settings-openapi-access",
                            disabled: model.submittingForm
                          },
                          onEmit: {
                            Picked: ({ value }) =>
                              isAccessMode(value)
                                ? SettingsConnectorsMessage.ChangedAccessModeDraft({ value })
                                : undefined
                          }
                        })
                      )
                    ),

                    h.label.class("flex flex-col gap-1").children(
                      h.span.class("text-xs text-secondary").children("Spec"),
                      Textarea(h, {
                        name: "spec",
                        size: "sm",
                        rows: 3,
                        value: model.specDraft,
                        placeholder: "URL or JSON",
                        disabled: model.submittingForm,
                        attrs: { "data-testid": "settings-openapi-spec" },
                        onInput: (value) => SettingsConnectorsMessage.ChangedSpec({ value })
                      })
                    ),

                    h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
                      h.label.class("flex flex-col gap-1").children(
                        h.span.class("text-xs text-secondary").children("Auth"),
                        Select(h, {
                          key: "openapi-draft-auth",
                          props: {
                            value: model.authTypeDraft,
                            items: [...AUTH_TYPE_ITEMS],
                            size: "sm",
                            variant: "outline",
                            block: true,
                            ariaLabel: "OpenAPI auth",
                            testId: "settings-openapi-auth",
                            disabled: model.submittingForm
                          },
                          onEmit: {
                            Picked: ({ value }) =>
                              isAuthType(value)
                                ? SettingsConnectorsMessage.ChangedAuthTypeDraft({ value })
                                : undefined
                          }
                        })
                      ),

                      model.authTypeDraft === "api_key_header"
                        ? h.label.class("flex flex-col gap-1").children(
                            h.span.class("text-xs text-secondary").children("Header"),
                            Input(h, {
                              name: "headerName",
                              size: "sm",
                              value: model.headerNameDraft,
                              placeholder: "X-API-Key",
                              disabled: model.submittingForm,
                              testId: "settings-openapi-header-name",
                              onInput: (value) =>
                                SettingsConnectorsMessage.ChangedHeaderName({ value })
                            })
                          )
                        : model.authTypeDraft === "api_key_query"
                        ? h.label.class("flex flex-col gap-1").children(
                            h.span.class("text-xs text-secondary").children("Query param"),
                            Input(h, {
                              name: "queryParam",
                              size: "sm",
                              value: model.queryParamDraft,
                              placeholder: "api_key",
                              disabled: model.submittingForm,
                              testId: "settings-openapi-query-param",
                              onInput: (value) =>
                                SettingsConnectorsMessage.ChangedQueryParam({ value })
                            })
                          )
                        : null
                    ),

                    model.authTypeDraft === "bearer" ||
                    model.authTypeDraft === "api_key_header" ||
                    model.authTypeDraft === "api_key_query"
                      ? h.label.class("flex flex-col gap-1").children(
                          h.span.class("text-xs text-secondary").children("Token"),
                          Input(h, {
                            name: "token",
                            type: "password",
                            size: "sm",
                            value: model.tokenDraft,
                            placeholder: "Secret",
                            disabled: model.submittingForm,
                            testId: "settings-openapi-token",
                            onInput: (value) => SettingsConnectorsMessage.ChangedToken({ value })
                          })
                        )
                      : null,

                    model.authTypeDraft === "basic"
                      ? h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
                          h.label.class("flex flex-col gap-1").children(
                            h.span.class("text-xs text-secondary").children("Username"),
                            Input(h, {
                              name: "username",
                              size: "sm",
                              value: model.usernameDraft,
                              placeholder: "Username",
                              disabled: model.submittingForm,
                              testId: "settings-openapi-username",
                              onInput: (value) =>
                                SettingsConnectorsMessage.ChangedUsername({ value })
                            })
                          ),
                          h.label.class("flex flex-col gap-1").children(
                            h.span.class("text-xs text-secondary").children("Password"),
                            Input(h, {
                              name: "password",
                              type: "password",
                              size: "sm",
                              value: model.passwordDraft,
                              placeholder: "Password",
                              disabled: model.submittingForm,
                              testId: "settings-openapi-password",
                              onInput: (value) =>
                                SettingsConnectorsMessage.ChangedPassword({ value })
                            })
                          )
                        )
                      : null,

                    h.div.class("flex items-center gap-2 pt-1").children(
                      Button(h, {
                        variant: "solid",
                        color: "primary",
                        size: "sm",
                        loading: model.submittingForm,
                        disabled: model.submittingForm,
                        attrs: { "data-testid": "settings-openapi-submit" },
                        onClick: SettingsConnectorsMessage.SubmittedAddApi(),
                        children: model.submittingForm ? "Saving…" : "Save"
                      }),
                      Button(h, {
                        variant: "ghost",
                        color: "secondary",
                        size: "sm",
                        disabled: model.submittingForm,
                        attrs: { "data-testid": "settings-openapi-cancel" },
                        onClick: SettingsConnectorsMessage.ToggledAddApiForm({ open: false }),
                        children: "Cancel"
                      })
                    )
                  )
              ]
            : undefined
        }),

        SettingsSection(h, {
          key: "connectors-available",
          title: "Available",
          rows: OAUTH_PROVIDER_ROWS.map((entry) => {
            const isConnected = connectedProviders.has(entry.provider)
            const isBusy = model.busyProvider === entry.provider
            return SettingsRow(h, {
              key: `available-${entry.provider}`,
              icon: entry.icon,
              pair: {
                primary: entry.name,
                muted: isConnected ? "Connected" : entry.recommendedScope
              },
              control: Button(h, {
                variant: isConnected ? "ghost" : "outline",
                color: "secondary",
                size: "xs",
                loading: isBusy,
                disabled: isBusy,
                attrs: { "data-testid": `settings-connector-connect-${entry.provider}` },
                onClick: SettingsConnectorsMessage.ClickedStartOAuth({ provider: entry.provider }),
                children: isBusy ? "Connecting…" : isConnected ? "Reconnect" : "Connect"
              })
            })
          })
        })
      )
  }
})
