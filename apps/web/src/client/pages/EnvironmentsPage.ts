import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  type DesktopHostPresence,
  parseDesktopHostTelemetry
} from "@openagentsinc/shared/desktop-host.ts"
import {
  DEFAULT_SANDBOX_IMAGE,
  effectiveEnvironmentTeamId,
  EnvironmentRepo,
  parseRepoSpec,
  SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import { TeamSummary } from "@openagentsinc/shared/teams-projects.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle
} from "@openagentsinc/ui/ai"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Badge,
  Button,
  ButtonLink,
  CopyButton,
  Input,
  SegmentedControl,
  Select
} from "@openagentsinc/ui/primitives"
import {
  EnvironmentsTopologyMap,
  type TopologyNodeStatus,
  type TopologyTargetNode
} from "@openagentsinc/ui/workbench"
import {
  CommandAck,
  DeleteEnvironmentCommand,
  DisconnectGitHubCommand,
  MintDesktopTokenAck,
  MintDesktopTokenCommand,
  RevokeDesktopHostCommand,
  SaveEnvironmentAck,
  SaveEnvironmentCommand
} from "../commands/SessionCommands.ts"
import {
  classifyWorkspaceQueryFailure,
  CloudAccessState,
  DesktopHostsQuery
} from "../queries/WorkspaceQueries.ts"
import {
  renderSwarmReadOnlyMonitor,
  selectSwarmMonitorHosts
} from "../app/views/swarmReadOnlyView.ts"

export const EnvironmentsPageProps = Schema.Struct({
  activeEnvId: Schema.String,
  environments: Schema.Array(SandboxEnvironment),
  cachedRepos: Schema.Array(Schema.String),
  activeTeamId: Schema.optional(Schema.NullOr(Schema.String)),
  activeTeamName: Schema.optional(Schema.NullOr(Schema.String)),
  teams: Schema.optional(Schema.Array(TeamSummary)),
  activeProjectName: Schema.optional(Schema.NullOr(Schema.String)),
  activeProjectRepos: Schema.optional(Schema.Array(EnvironmentRepo)),
  workosEnabled: Schema.optional(Schema.Boolean),
  signedIn: Schema.optional(Schema.Boolean),
  userLabel: Schema.optional(Schema.String),
  githubConnected: Schema.optional(Schema.Boolean),
  githubNeedsReauth: Schema.optional(Schema.Boolean),
  githubLogin: Schema.optional(Schema.NullOr(Schema.String)),
  githubScopes: Schema.optional(Schema.Array(Schema.String)),
  isDesktop: Schema.optional(Schema.Boolean),
  authChecked: Schema.optional(Schema.Boolean),
  cloudState: Schema.optional(CloudAccessState),
  cloudError: Schema.optional(Schema.NullOr(Schema.String))
})
export type EnvironmentsPageProps = typeof EnvironmentsPageProps.Type

export const EnvironmentsPageModel = Schema.Struct({
  viewMode: Schema.Literals(["map", "list"]),
  filterQuery: Schema.String,
  editingId: Schema.NullOr(Schema.String),
  isNew: Schema.Boolean,
  draftName: Schema.String,
  draftTeamId: Schema.NullOr(Schema.String),
  draftRepos: Schema.Array(EnvironmentRepo),
  draftSetup: Schema.String,
  repoInput: Schema.String,
  saving: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  savedNotice: Schema.NullOr(Schema.String),
  desktopRefresh: Schema.Number,
  desktopConnectCommand: Schema.NullOr(Schema.String),
  selectedSwarmHostId: Schema.NullOr(Schema.String),
  expandedSwarmIds: Schema.Array(Schema.String)
})
export type EnvironmentsPageModel = typeof EnvironmentsPageModel.Type

export const EnvironmentsPageMessage = UiSchema.TaggedEnum({
  SelectedViewMode: { mode: Schema.String },
  UpdatedFilterQuery: { value: Schema.String },
  ClearedFilterQuery: {},
  PickedEnvironment: { id: Schema.String },
  StartedEdit: { id: Schema.String },
  StartedNew: {},
  CancelledEdit: {},
  UpdatedName: { value: Schema.String },
  UpdatedTeamScope: { value: Schema.String },
  UpdatedRepoInput: { value: Schema.String },
  AddedRepo: {},
  RemovedRepo: { slug: Schema.String },
  UpdatedSetup: { value: Schema.String },
  ClickedSave: {},
  SettledSave: { result: SaveEnvironmentAck },
  ClickedDelete: { id: Schema.String },
  SettledDelete: { result: CommandAck, id: Schema.String },
  ClickedDisconnectGitHub: {},
  SettledDisconnectGitHub: { result: CommandAck },
  ClickedMintDesktopToken: {},
  SettledMintDesktopToken: { result: MintDesktopTokenAck },
  ClickedRevokeDesktop: { hostId: Schema.String },
  SettledRevokeDesktop: { result: CommandAck },
  ClickedRefreshDesktops: {},
  SelectedSwarmHost: { hostId: Schema.String },
  ToggledSwarmRow: { torrentId: Schema.String },
  ClickedSignIn: {},
  ClickedRetryCloud: {}
})
export type EnvironmentsPageMessage = typeof EnvironmentsPageMessage.Type

export const EnvironmentsPageEmit = UiSchema.TaggedEnum({
  SelectedEnvironment: { id: Schema.String },
  ChangedEnvironments: { selectId: Schema.optional(Schema.String) },
  ChangedAuth: {},
  RequestedSignIn: {},
  RequestedRetry: {}
})
export type EnvironmentsPageEmit = typeof EnvironmentsPageEmit.Type

const PERSONAL_SCOPE_VALUE = "__personal__"

const extractHostCapabilities = (
  host: DesktopHostPresence,
  telemetry: ReturnType<typeof parseDesktopHostTelemetry>
): Array<string> => {
  const caps: Array<string> = []
  const lowerCaps = host.capabilities.map((c) => c.toLowerCase())
  const hasTerminalGrant = host.activeGrants.some((g) => g.rights.includes("terminal"))
  if (
    hasTerminalGrant ||
    lowerCaps.some((c) => c.includes("pty") || c.includes("terminal") || c.includes("exec"))
  ) {
    caps.push("PTY")
  }
  if (
    lowerCaps.some((c) => c.includes("preview") || c.includes("tunnel") || c.includes("http"))
  ) {
    caps.push("Preview")
  }
  if (
    telemetry.localRepos.length > 0 ||
    lowerCaps.some((c) => c.includes("git") || c.includes("repo:"))
  ) {
    caps.push("Git")
  }
  if (telemetry.gpu?.name) {
    caps.push(telemetry.gpu.name)
  }
  if (caps.length === 0 && host.online) {
    caps.push("PTY", "Git")
  }
  return caps
}

const topologyStatusForHost = (host: DesktopHostPresence): TopologyNodeStatus => {
  if (!host.online) return "offline"
  if (
    host.drainState === "draining" ||
    host.drainState === "drained" ||
    host.activeRuns === 0
  ) {
    return "standby"
  }
  return "in_use"
}

export const EnvironmentsPage = Html.component({
  name: "EnvironmentsPage",
  props: EnvironmentsPageProps,
  model: EnvironmentsPageModel,
  message: EnvironmentsPageMessage,
  events: EnvironmentsPageEmit,
  queries: {
    desktopHosts: {
      query: DesktopHostsQuery,
      args: ({ model }) => ({ refresh: 1 + model.desktopRefresh })
    }
  }
}).make({
  init: ($) => ({
    viewMode: "map" as const,
    filterQuery: "",
    editingId: null,
    isNew: false,
    draftName: "",
    draftTeamId: $.props.activeTeamId ?? null,
    draftRepos: [],
    draftSetup: "",
    repoInput: "",
    saving: false,
    error: null,
    savedNotice: null,
    desktopRefresh: 0,
    desktopConnectCommand: null,
    selectedSwarmHostId: null,
    expandedSwarmIds: []
  }),
  update: {
    SelectedViewMode: ($, { mode }) =>
      $.evolve({ viewMode: mode === "list" ? "list" : "map" }),

    UpdatedFilterQuery: ($, { value }) => $.evolve({ filterQuery: value }),

    ClearedFilterQuery: ($) => $.evolve({ filterQuery: "" }),

    PickedEnvironment: ($, { id }) => {
      const target = $.props.environments.find((e) => e.id === id)
      return $.evolve({
        error: null,
        savedNotice: target
          ? `Active environment set to "${target.name}". It will persist across reloads.`
          : "Active environment updated. It will persist across reloads."
      }).emit(EnvironmentsPageEmit.SelectedEnvironment({ id }))
    },

    StartedEdit: ($, { id }) => {
      const target = $.props.environments.find((e) => e.id === id)
      if (!target) return $.model
      const resolvedTeamId = target.builtIn
        ? null
        : (effectiveEnvironmentTeamId(target, $.props.teams) ?? $.props.activeTeamId ?? null)
      return $.evolve({
        editingId: target.id,
        isNew: false,
        draftName: target.name,
        draftTeamId: resolvedTeamId,
        draftRepos: target.repos.map((r) => ({ ...r })),
        draftSetup: target.setupCommand,
        repoInput: "",
        error: null,
        savedNotice: null
      })
    },

    StartedNew: ($) => {
      const activeTeamId = $.props.activeTeamId ?? null
      const defaultName = $.props.activeProjectName
        ? `${$.props.activeProjectName} Environment`
        : $.props.activeTeamName
          ? `${$.props.activeTeamName} Environment`
          : "Custom Workspace"
      const defaultRepos =
        $.props.activeProjectRepos && $.props.activeProjectRepos.length > 0
          ? $.props.activeProjectRepos.map((r) => ({ ...r }))
          : []
      return $.evolve({
        editingId: null,
        isNew: true,
        draftName: defaultName,
        draftTeamId: activeTeamId,
        draftRepos: defaultRepos,
        draftSetup: "",
        repoInput: "",
        error: null,
        savedNotice: null
      })
    },

    CancelledEdit: ($) =>
      $.evolve({
        editingId: null,
        isNew: false,
        repoInput: "",
        error: null,
        savedNotice: null
      }),

    UpdatedName: ($, { value }) => $.evolve({ draftName: value, error: null }),
    UpdatedTeamScope: ($, { value }) =>
      $.evolve({
        draftTeamId: value === PERSONAL_SCOPE_VALUE ? null : value,
        error: null
      }),
    UpdatedRepoInput: ($, { value }) => $.evolve({ repoInput: value, error: null }),
    UpdatedSetup: ($, { value }) => $.evolve({ draftSetup: value, error: null }),

    AddedRepo: ($) => {
      const parsed = parseRepoSpec($.model.repoInput)
      if (!parsed) {
        return $.evolve({
          error: "Enter a GitHub repo like owner/repo, owner/repo@branch, or a github.com URL."
        })
      }
      const lower = parsed.slug.toLowerCase()
      if ($.model.draftRepos.some((r) => r.slug.toLowerCase() === lower)) {
        return $.evolve({ repoInput: "", error: `${parsed.slug} is already in this environment.` })
      }
      if ($.model.draftRepos.length >= 8) {
        return $.evolve({ error: "Maximum 8 repositories per environment." })
      }
      return $.evolve({
        draftRepos: [...$.model.draftRepos, parsed],
        repoInput: "",
        error: null
      })
    },

    RemovedRepo: ($, { slug }) =>
      $.evolve({
        draftRepos: $.model.draftRepos.filter((r) => r.slug !== slug),
        error: null
      }),

    ClickedSave: ($) => {
      const name = $.model.draftName.trim()
      if (name.length === 0) {
        return $.evolve({ error: "Environment name is required." })
      }
      let repos = [...$.model.draftRepos]
      if ($.model.repoInput.trim().length > 0) {
        const extra = parseRepoSpec($.model.repoInput)
        if (!extra) {
          return $.evolve({
            error: "Invalid pending repo spec — use owner/repo or clear the input."
          })
        }
        if (!repos.some((r) => r.slug.toLowerCase() === extra.slug.toLowerCase())) {
          repos = [...repos, extra]
        }
      }
      const editingTarget = $.model.editingId
        ? $.props.environments.find((e) => e.id === $.model.editingId)
        : undefined
      const isBuiltInEdit = Boolean(editingTarget?.builtIn)
      return $.evolve({
        draftRepos: repos,
        repoInput: "",
        saving: true,
        error: null,
        savedNotice: null
      }).run(
        Command.map(
          SaveEnvironmentCommand.make({
            id: $.model.isNew ? undefined : ($.model.editingId ?? undefined),
            ...(isBuiltInEdit ? {} : { teamId: $.model.draftTeamId }),
            name,
            image: DEFAULT_SANDBOX_IMAGE,
            repos,
            setupCommand: $.model.draftSetup.trim()
          }),
          (result) => EnvironmentsPageMessage.SettledSave({ result })
        )
      )
    },

    SettledSave: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ saving: false, error: result.message })
      }
      const staysInScope = ($.model.draftTeamId ?? null) === ($.props.activeTeamId ?? null)
      return $.evolve({
        saving: false,
        editingId: null,
        isNew: false,
        error: null,
        savedNotice: staysInScope
          ? "Environment saved."
          : "Environment saved under its selected team scope."
      }).emit(
        EnvironmentsPageEmit.ChangedEnvironments(staysInScope ? { selectId: result.id } : {})
      )
    },

    ClickedDelete: ($, { id }) =>
      $.evolve({ saving: true, error: null, savedNotice: null }).run(
        Command.map(
          DeleteEnvironmentCommand.make({ id }),
          (result) => EnvironmentsPageMessage.SettledDelete({ result, id })
        )
      ),

    SettledDelete: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ saving: false, error: result.message })
      }
      return $.evolve({
        saving: false,
        editingId: null,
        isNew: false,
        error: null,
        savedNotice: "Environment removed."
      }).emit(EnvironmentsPageEmit.ChangedEnvironments({}))
    },

    ClickedDisconnectGitHub: ($) =>
      $.evolve({ saving: true, error: null, savedNotice: null }).run(
        Command.map(
          DisconnectGitHubCommand.make({}),
          (result) => EnvironmentsPageMessage.SettledDisconnectGitHub({ result })
        )
      ),

    SettledDisconnectGitHub: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ saving: false, error: result.message })
      }
      return $.evolve({
        saving: false,
        error: null,
        savedNotice: "GitHub disconnected."
      }).emit(EnvironmentsPageEmit.ChangedAuth())
    },

    ClickedMintDesktopToken: ($) =>
      $.evolve({ saving: true, error: null, savedNotice: null }).run(
        Command.map(
          MintDesktopTokenCommand.make({}),
          (result) => EnvironmentsPageMessage.SettledMintDesktopToken({ result })
        )
      ),

    SettledMintDesktopToken: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ saving: false, error: result.message })
      }
      return $.evolve({
        saving: false,
        error: null,
        desktopConnectCommand: result.command,
        savedNotice: "Connect command generated."
      })
    },

    ClickedRevokeDesktop: ($, { hostId }) =>
      $.evolve({ saving: true, error: null, savedNotice: null }).run(
        Command.map(
          RevokeDesktopHostCommand.make({ hostId }),
          (result) => EnvironmentsPageMessage.SettledRevokeDesktop({ result })
        )
      ),

    SettledRevokeDesktop: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ saving: false, error: result.message })
      }
      return $.evolve({
        saving: false,
        error: null,
        desktopRefresh: $.model.desktopRefresh + 1,
        savedNotice: "Machine revoked."
      })
    },

    ClickedRefreshDesktops: ($) =>
      $.evolve({ desktopRefresh: $.model.desktopRefresh + 1 }),

    SelectedSwarmHost: ($, { hostId }) =>
      $.evolve({ selectedSwarmHostId: hostId }),

    ToggledSwarmRow: ($, { torrentId }) => {
      const exists = $.model.expandedSwarmIds.includes(torrentId)
      return $.evolve({
        expandedSwarmIds: exists
          ? $.model.expandedSwarmIds.filter((id) => id !== torrentId)
          : [...$.model.expandedSwarmIds, torrentId]
      })
    },

    ClickedSignIn: ($) => $.emit(EnvironmentsPageEmit.RequestedSignIn()),

    ClickedRetryCloud: ($) =>
      $.evolve({ desktopRefresh: $.model.desktopRefresh + 1, error: null }).emit(
        EnvironmentsPageEmit.RequestedRetry()
      )
  },
  view: (h, model) => {
    const props = h.props
    const isEditing = model.isNew || model.editingId !== null
    const editingTarget = model.editingId
      ? props.environments.find((e) => e.id === model.editingId)
      : undefined
    const isEditingBuiltIn = Boolean(editingTarget?.builtIn)
    const teams = props.teams ?? []
    const scopeItems = [
      { value: PERSONAL_SCOPE_VALUE, label: "Personal (only you)" },
      ...teams.map((t) => ({ value: t.id, label: `Team · ${t.name}` }))
    ]
    const desktopHostsRes = h.queries.desktopHosts
    const desktopHostsFailure = AsyncResult.isFailure(desktopHostsRes)
      ? classifyWorkspaceQueryFailure(desktopHostsRes.cause)
      : null
    const desktopData = AsyncResult.isSuccess(desktopHostsRes)
      ? desktopHostsRes.value
      : { hosts: [], audit: [] }
    const showDesktopSignInAlert =
      (props.isDesktop === true && props.authChecked === true && props.signedIn === false) ||
      props.cloudState === "unauthenticated" ||
      desktopHostsFailure?.kind === "unauthenticated"
    const showDesktopOfflineAlert =
      !showDesktopSignInAlert &&
      (props.cloudState === "offline" || desktopHostsFailure?.kind === "offline")

    const activeEnv =
      props.environments.find((e) => e.id === props.activeEnvId) ?? props.environments[0]
    const uniqueRepos = new Set<string>()
    for (const env of props.environments) {
      for (const r of env.repos) {
        uniqueRepos.add(r.slug.toLowerCase())
      }
    }
    const cloudStatus: TopologyNodeStatus = showDesktopOfflineAlert
      ? "offline"
      : showDesktopSignInAlert
        ? "standby"
        : "in_use"
    const cloudTarget: TopologyTargetNode = {
      id: "cloud-run",
      kind: "cloud",
      label: "OpenAgents Cloud Run",
      subtitle: `${props.environments.length} ${props.environments.length === 1 ? "env" : "envs"} · ${uniqueRepos.size} ${uniqueRepos.size === 1 ? "repo" : "repos"}`,
      status: cloudStatus,
      routeLabel: "Cloud Run",
      environmentCount: props.environments.length,
      repoCount: uniqueRepos.size,
      ...(activeEnv ? { activeEnvName: activeEnv.name } : {}),
      capabilities: ["Sandbox", "PTY", "Preview", "Git"],
      workspaceRoots: []
    }
    const hostTargets: Array<TopologyTargetNode> = desktopData.hosts.map((host) => {
      const telemetry = parseDesktopHostTelemetry(host.capabilities)
      const caps = extractHostCapabilities(host, telemetry)
      const status = topologyStatusForHost(host)
      const hostLabel = host.label || host.hostname || host.id.slice(0, 12)
      return {
        id: host.id,
        kind: "desktop" as const,
        label: hostLabel,
        subtitle: host.hostname
          ? `${host.hostname} · ${host.platform}/${host.arch}`
          : `${host.platform}/${host.arch}`,
        status,
        routeLabel:
          status === "in_use"
            ? "Desktop Bridge"
            : status === "standby"
              ? "Standby"
              : "Offline",
        ...(host.hostname ? { hostname: host.hostname } : {}),
        ...(host.platform ? { platform: host.platform } : {}),
        ...(host.arch ? { arch: host.arch } : {}),
        ...(telemetry.localRepos.length > 0 ? { repoCount: telemetry.localRepos.length } : {}),
        capabilities: caps,
        workspaceRoots: [...host.workspaceRoots]
      }
    })
    const topologyTargets: Array<TopologyTargetNode> = [cloudTarget, ...hostTargets]

    const normalizedFilter = model.filterQuery.trim().toLowerCase()
    const filteredEnvironments =
      normalizedFilter.length === 0
        ? props.environments
        : props.environments.filter((env) => {
            const hay = [env.name, ...env.repos.map((r) => `${r.slug}@${r.ref}`)]
              .join(" ")
              .toLowerCase()
            return hay.includes(normalizedFilter)
          })
    const filteredHosts =
      normalizedFilter.length === 0
        ? desktopData.hosts
        : desktopData.hosts.filter((host) => {
            const hay = [
              host.label,
              host.hostname,
              host.platform,
              host.arch,
              ...host.capabilities,
              ...host.workspaceRoots
            ]
              .join(" ")
              .toLowerCase()
            return hay.includes(normalizedFilter)
          })

    return h.main
      .attrs({ "data-testid": "environments-page", "data-view-mode": model.viewMode })
      .class("flex-1 overflow-y-auto px-4 py-6 sm:px-8 sm:py-8")
      .children(
        h.div.class("mx-auto flex w-full max-w-5xl flex-col gap-6").children(
          h.div.class("flex flex-wrap items-center justify-between gap-3").children(
            h.div.class("flex items-baseline gap-2.5").children(
              h.h2.class("text-lg font-semibold text-primary").children("Environments"),
              props.activeTeamId
                ? h.span.class("text-xs text-tertiary").children(
                  props.activeTeamName || props.activeTeamId
                )
                : null
            ),
            isEditing
              ? Button(h, {
                color: "secondary",
                variant: "outline",
                size: "sm",
                onClick: EnvironmentsPageMessage.CancelledEdit(),
                children: [Icon(h, { name: "arrow-left", size: 13 }), h.span("Back")]
              })
              : h.div.class("flex flex-wrap items-center gap-2").children(
                SegmentedControl(h, {
                  key: "environments-view-toggle",
                  value: model.viewMode,
                  size: "sm",
                  ariaLabel: "Environments view",
                  testId: "environments-view-toggle",
                  options: [
                    { value: "map", label: "Map" },
                    { value: "list", label: "List" }
                  ],
                  onChange: (mode) => EnvironmentsPageMessage.SelectedViewMode({ mode })
                }),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "sm",
                  attrs: { "data-testid": "env-new-btn" },
                  onClick: EnvironmentsPageMessage.StartedNew(),
                  children: [Icon(h, { name: "plus", size: 14 }), h.span("New Environment")]
                })
              )
          ),

          model.error !== null
            ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: model.error
            })
            : null,

          model.savedNotice !== null
            ? Alert(h, {
              color: "success",
              variant: "soft",
              description: model.savedNotice
            })
            : null,

          !isEditing && showDesktopSignInAlert
            ? Alert(h, {
              color: "info",
              variant: "soft",
              title: "Local workspace active",
              description:
                "Sign in to sync cloud sandbox environments, remote machines, and GitHub repositories.",
              actions: Button(h, {
                color: "primary",
                variant: "solid",
                size: "xs",
                attrs: { "data-testid": "environments-signin-btn" },
                onClick: EnvironmentsPageMessage.ClickedSignIn(),
                children: "Sign in"
              }),
              attrs: { "data-testid": "environments-signin-alert" }
            })
            : null,

          !isEditing && showDesktopOfflineAlert
            ? Alert(h, {
              color: "warning",
              variant: "soft",
              title: "Cloud environments offline",
              description:
                props.cloudError ||
                desktopHostsFailure?.message ||
                "Unable to reach OpenAgents Cloud. Your local folder environment remains available.",
              actions: Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                attrs: { "data-testid": "environments-retry-btn" },
                onClick: EnvironmentsPageMessage.ClickedRetryCloud(),
                children: "Retry"
              }),
              attrs: { "data-testid": "environments-offline-alert" }
            })
            : null,

          isEditing
            ? h.div
              .class("flex flex-col gap-4 rounded-xl border border-default bg-surface p-5")
              .children(
                h.span.class("text-sm font-medium text-primary").children(
                  model.isNew ? "New Environment" : "Edit Environment"
                ),
                h.div.class("flex flex-col gap-1.5").children(
                  h.span.class("text-xs font-medium text-secondary").children("Name"),
                  Input(h, {
                    value: model.draftName,
                    placeholder: "e.g. My App Workspace",
                    size: "sm",
                    ariaLabel: "Environment name",
                    testId: "env-name-input",
                    onInput: (value) => EnvironmentsPageMessage.UpdatedName({ value })
                  })
                ),
                !isEditingBuiltIn && teams.length > 0
                  ? h.div.class("flex flex-col gap-1.5").children(
                    h.span.class("text-xs font-medium text-secondary").children("Scope"),
                    Select(h, {
                      key: `env-scope-select-${model.editingId ?? "new"}`,
                      props: {
                        value: model.draftTeamId ?? PERSONAL_SCOPE_VALUE,
                        items: scopeItems,
                        size: "sm",
                        block: true,
                        ariaLabel: "Environment scope",
                        testId: "env-scope-select"
                      },
                      onEmit: {
                        Picked: ({ value }) => EnvironmentsPageMessage.UpdatedTeamScope({ value })
                      }
                    })
                  )
                  : null,
                h.div.class("flex flex-col gap-2").children(
                  h.span.class("text-xs font-medium text-secondary").children("Repositories"),
                  model.draftRepos.length === 0
                    ? h.p.class("text-xs text-tertiary").children("No repositories added.")
                    : h.div.class("flex flex-col gap-1.5").children(
                      ...model.draftRepos.map((repo) =>
                        h.div
                          .key(repo.slug)
                          .class(
                            "flex items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-2 text-xs"
                          )
                          .children(
                            h.div.class("flex min-w-0 items-center gap-2").children(
                              Icon(h, { name: "git-branch", size: 13 }),
                              h.span.class("truncate font-mono text-primary").children(
                                `${repo.slug}${repo.ref && repo.ref !== "main" ? `@${repo.ref}` : ""}`
                              )
                            ),
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "2xs",
                              uniform: true,
                              attrs: { "aria-label": `Remove ${repo.slug}` },
                              onClick: EnvironmentsPageMessage.RemovedRepo({ slug: repo.slug }),
                              children: Icon(h, { name: "x", size: 12 })
                            })
                          )
                      )
                    ),
                  h.div.class("flex items-center gap-2").children(
                    h.div.class("flex-1").children(
                      Input(h, {
                        value: model.repoInput,
                        placeholder: "owner/repo or owner/repo@branch",
                        size: "sm",
                        ariaLabel: "Add GitHub repository",
                        testId: "env-repo-input",
                        onInput: (value) => EnvironmentsPageMessage.UpdatedRepoInput({ value }),
                        onKeyDown: ({ key }) =>
                          key === "Enter" ? EnvironmentsPageMessage.AddedRepo() : undefined
                      })
                    ),
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "sm",
                      attrs: { "data-testid": "env-add-repo-btn" },
                      onClick: EnvironmentsPageMessage.AddedRepo(),
                      children: [Icon(h, { name: "plus", size: 13 }), h.span("Add")]
                    })
                  )
                ),
                h.div.class("flex flex-col gap-1.5").children(
                  h.span.class("text-xs font-medium text-secondary").children(
                    "Setup command (optional)"
                  ),
                  Input(h, {
                    value: model.draftSetup,
                    placeholder: "e.g. pnpm install --frozen-lockfile",
                    size: "sm",
                    ariaLabel: "Setup command",
                    testId: "env-setup-input",
                    onInput: (value) => EnvironmentsPageMessage.UpdatedSetup({ value })
                  })
                ),
                h.div.class("flex items-center justify-end gap-2 pt-1").children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "sm",
                    onClick: EnvironmentsPageMessage.CancelledEdit(),
                    children: "Cancel"
                  }),
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "sm",
                    loading: model.saving,
                    attrs: { "data-testid": "env-save-btn" },
                    onClick: EnvironmentsPageMessage.ClickedSave(),
                    children: "Save"
                  })
                )
              )
            : h.div.class("flex flex-col gap-6").children(
              model.viewMode === "map"
                ? EnvironmentsTopologyMap(h, {
                    key: "environments-topology-map",
                    props: {
                      clientLabel: props.isDesktop ? "Desktop App" : "This browser",
                      clientKind: props.isDesktop ? "desktop" : "browser",
                      targets: topologyTargets,
                      filterQuery: model.filterQuery,
                      testId: "environments-topology-map"
                    },
                    onEmit: {
                      ChangedFilter: ({ query }) =>
                        EnvironmentsPageMessage.UpdatedFilterQuery({ value: query }),
                      SelectedTarget: () => undefined
                    }
                  })
                : h.div.class("max-w-xs").children(
                    Input(h, {
                      value: model.filterQuery,
                      size: "xs",
                      variant: "outline",
                      placeholder: "Find a machine or environment...",
                      ariaLabel: "Find a machine or environment",
                      testId: "environments-list-search-input",
                      clearable: true,
                      startAdornment: Icon(h, { name: "search", size: 12 }),
                      onInput: (value) => EnvironmentsPageMessage.UpdatedFilterQuery({ value }),
                      onClear: EnvironmentsPageMessage.ClearedFilterQuery()
                    })
                  ),

              h.div.class("flex flex-col gap-2").children(
                h.h3.class("text-xs font-medium text-secondary").children("Sandbox Environments"),
                filteredEnvironments.length === 0
                  ? h.p.class("text-xs text-tertiary").children(
                      normalizedFilter.length > 0
                        ? `No sandbox environments match "${model.filterQuery.trim()}".`
                        : "No sandbox environments configured."
                    )
                  : null,
                ...filteredEnvironments.map((env) => {
                  const isActive = env.id === props.activeEnvId
                  const repoSummary =
                    env.repos.length > 0
                      ? env.repos
                        .map((r) => (r.ref && r.ref !== "main" ? `${r.slug}@${r.ref}` : r.slug))
                        .join(" · ")
                      : "No repositories"
                  return Item(h, {
                    variant: isActive ? "outline" : "default",
                    attrs: { "data-testid": `env-card-${env.id}` }
                  }).key(env.id).children(
                    ItemMedia(h, { icon: env.repos.length > 0 ? "git-branch" : "folder", size: 15 }),
                    ItemContent(h, [
                      ItemTitle(
                        h,
                        h.div.class("flex flex-wrap items-center gap-2").children(
                          h.span(env.name),
                          isActive
                            ? Badge(h, {
                              color: "success",
                              variant: "soft",
                              size: "sm",
                              pill: true,
                              children: "Active"
                            })
                            : null
                        )
                      ),
                      ItemDescription(
                        h,
                        h.span
                          .class(env.repos.length > 0 ? "font-mono text-tertiary" : "text-tertiary")
                          .children(repoSummary)
                      )
                    ]),
                    ItemActions(h, [
                      !isActive
                        ? Button(h, {
                          color: "primary",
                          variant: "soft",
                          size: "xs",
                          attrs: { "data-testid": `env-use-${env.id}` },
                          onClick: EnvironmentsPageMessage.PickedEnvironment({ id: env.id }),
                          children: "Use"
                        })
                        : null,
                      Button(h, {
                        color: "secondary",
                        variant: "ghost",
                        size: "xs",
                        attrs: { "data-testid": `env-edit-${env.id}` },
                        onClick: EnvironmentsPageMessage.StartedEdit({ id: env.id }),
                        children: "Edit"
                      }),
                      !env.builtIn
                        ? Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "xs",
                          uniform: true,
                          attrs: { "aria-label": `Delete ${env.name}` },
                          onClick: EnvironmentsPageMessage.ClickedDelete({ id: env.id }),
                          children: Icon(h, { name: "trash", size: 13 })
                        })
                        : null
                    ])
                  )
                })
              ),

              h.section
                .attrs({ "data-testid": "connected-desktops-section" })
                .class("flex flex-col gap-2.5")
                .children(
                  h.div.class("flex items-center justify-between gap-2").children(
                    h.h3.class("text-xs font-medium text-secondary").children("Machines"),
                    h.div.class("flex items-center gap-1.5").children(
                      Button(h, {
                        color: "secondary",
                        variant: "ghost",
                        size: "xs",
                        uniform: true,
                        attrs: { "aria-label": "Refresh connected desktops" },
                        onClick: EnvironmentsPageMessage.ClickedRefreshDesktops(),
                        children: Icon(h, { name: "refresh", size: 12 })
                      }),
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        loading: model.saving,
                        attrs: { "data-testid": "desktop-connect-btn" },
                        onClick: EnvironmentsPageMessage.ClickedMintDesktopToken(),
                        children: [Icon(h, { name: "plus", size: 12 }), h.span("Connect")]
                      })
                    )
                  ),
                  model.desktopConnectCommand
                    ? h.div
                      .attrs({ "data-testid": "desktop-connect-command" })
                      .class(
                        "flex items-center justify-between gap-2 rounded-lg border border-subtle bg-surface-secondary px-3 py-2"
                      )
                      .children(
                        h.code
                          .class("min-w-0 flex-1 truncate font-mono text-[11px] text-primary")
                          .children(model.desktopConnectCommand),
                        CopyButton(h, {
                          key: "copy-desktop-cmd",
                          props: {
                            copyValue: model.desktopConnectCommand,
                            size: "xs",
                            variant: "soft",
                            color: "secondary",
                            ariaLabel: "Copy desktop connect command"
                          }
                        })
                      )
                    : null,
                  filteredHosts.length === 0
                    ? h.p.class("text-xs text-tertiary").children(
                      showDesktopSignInAlert
                        ? "Sign in to view and manage remote machines."
                        : showDesktopOfflineAlert
                          ? "Unable to load connected machines while offline."
                          : normalizedFilter.length > 0
                            ? `No machines match "${model.filterQuery.trim()}".`
                            : "No machines connected."
                    )
                    : h.div.class("flex flex-col gap-2").children(
                      ...filteredHosts.map((host) => {
                        const telemetry = parseDesktopHostTelemetry(host.capabilities)
                        const hardware = telemetry.gpu
                          ? telemetry.gpu.vramGb !== undefined
                            ? `${telemetry.gpu.name} (${Math.round(telemetry.gpu.vramGb)}GB)`
                            : telemetry.gpu.name
                          : `${host.platform}/${host.arch}`
                        const repoCount = telemetry.localRepos.length
                        const summary =
                          repoCount > 0
                            ? `${hardware} · ${repoCount} ${repoCount === 1 ? "repo" : "repos"}`
                            : hardware
                        return Item(h, {
                          variant: "default",
                          attrs: { "data-testid": `desktop-host-${host.id}` }
                        }).key(host.id).children(
                          ItemMedia(h, { icon: "terminal", size: 15 }),
                          ItemContent(h, [
                            ItemTitle(
                              h,
                              h.div.class("flex flex-wrap items-center gap-2").children(
                                h.span(host.label || host.hostname || host.id.slice(0, 12)),
                                Badge(h, {
                                  color: host.online ? "success" : "secondary",
                                  variant: "soft",
                                  size: "sm",
                                  pill: true,
                                  children: host.online ? "Online" : "Offline"
                                })
                              )
                            ),
                            ItemDescription(
                              h,
                              h.span
                                .attrs({ "data-testid": `desktop-host-telemetry-${host.id}` })
                                .class("text-tertiary")
                                .children(summary)
                            )
                          ]),
                          ItemActions(h, [
                            Button(h, {
                              color: "danger",
                              variant: "ghost",
                              size: "xs",
                              attrs: { "data-testid": `desktop-revoke-${host.id}` },
                                onClick: EnvironmentsPageMessage.ClickedRevokeDesktop({
                                  hostId: host.id
                                }),
                                children: "Revoke"
                              })
                            ])
                          )
                        })
                      ),
                    (() => {
                      const swarmHosts = selectSwarmMonitorHosts(filteredHosts)
                      if (swarmHosts.length === 0) return null
                      return h.div
                        .class("pt-2")
                        .attrs({ "data-testid": "connected-desktops-swarm-monitor" })
                        .children(
                          renderSwarmReadOnlyMonitor(h, {
                            hosts: swarmHosts,
                            selectedHostId: model.selectedSwarmHostId,
                            expandedIds: model.expandedSwarmIds,
                            onSelectHost: (hostId) =>
                              EnvironmentsPageMessage.SelectedSwarmHost({ hostId }),
                            onToggleRow: (torrentId) =>
                              EnvironmentsPageMessage.ToggledSwarmRow({ torrentId }),
                            onRefresh: () => EnvironmentsPageMessage.ClickedRefreshDesktops()
                          })
                        )
                    })()
                ),

              props.workosEnabled
                ? h.section.class("flex flex-col gap-2.5").children(
                  h.h3.class("text-xs font-medium text-secondary").children("GitHub"),
                  Item(h, { variant: "default", attrs: { "data-testid": "github-pipes-card" } }).children(
                    ItemMedia(h, { icon: "git-branch", size: 15 }),
                    ItemContent(h, [
                      ItemTitle(
                        h,
                        h.div.class("flex flex-wrap items-center gap-2").children(
                          h.span("GitHub"),
                          props.githubConnected
                            ? Badge(h, {
                              color: "success",
                              variant: "soft",
                              size: "sm",
                              pill: true,
                              children: "Connected"
                            })
                            : Badge(h, {
                              color: props.githubNeedsReauth ? "warning" : "secondary",
                              variant: "soft",
                              size: "sm",
                              pill: true,
                              children: props.githubNeedsReauth
                                ? "Reconnect required"
                                : "Not connected"
                            })
                        )
                      )
                    ]),
                    ItemActions(h, [
                      props.githubConnected
                        ? Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "xs",
                          loading: model.saving,
                          onClick: EnvironmentsPageMessage.ClickedDisconnectGitHub(),
                          children: "Disconnect"
                        })
                        : ButtonLink(h, {
                          href: "/api/auth/github/connect?return_to=%2Fenvironments",
                          color: "primary",
                          variant: "solid",
                          size: "xs",
                          attrs: { "data-testid": "connect-github-btn" },
                          children: props.signedIn ? "Connect" : "Sign in & Connect"
                        })
                    ])
                  )
                )
                : null
            )
        )
      )
  }
})
