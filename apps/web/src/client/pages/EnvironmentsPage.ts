// The Environments map (docs/design/DESIGN-SYSTEM.md §5.4, roadmap 3.4 and 6.2).
//
// One view for the web page (`EnvironmentsPage`) and the app pane
// (`renderAppEnvironmentsPane`): you at the centre, machines, sandboxes and
// GitHub as ring nodes. Every action is in a node's inspector: one state
// button, the rest behind `···`, internals in `Details`. Creating and editing
// happen in a sheet.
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
  ensureBuiltInEnvironments,
  EnvironmentRepo,
  filterEnvironmentsForContext,
  parseRepoSpec,
  SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import { TeamSummary } from "@openagentsinc/shared/teams-projects.ts"
import { Icon } from "@openagentsinc/ui/icons"
import { isMobileHost } from "../services/MobileBridge.ts"
import { renderMobilePairingSheet } from "../app/views/mobilePairingSheetView.ts"
import {
  formatGrantExpiryLabel,
  formatHostTransportLabel,
  renderMobileHostManageSheet
} from "../app/views/mobileHostManageSheetView.ts"
import {
  Alert,
  Button,
  CopyButton,
  Dialog,
  Input,
  Menu,
  Select
} from "@openagentsinc/ui/primitives"
import {
  EnvironmentsTopologyMap,
  TOPOLOGY_MAP_INITIAL_STATE,
  type TopologyItem,
  TopologyMapState
} from "@openagentsinc/ui/workbench"
import { Advanced, type UiSlot } from "@openagentsinc/ui"
import type { AppEnvironmentsState } from "../app/environmentsState.ts"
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
import { APP_PERSONAL_TEAM_VALUE, type AppTeamItem } from "../app/teamsProjectsState.ts"
import { count, graphFitWidth, mapPage, narrowViewport } from "../components/graphPage.ts"

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

const repoLabel = (repo: EnvironmentRepo): string =>
  repo.ref && repo.ref !== "main" ? `${repo.slug}@${repo.ref}` : repo.slug

const sandboxNodeId = (id: string): string => `env:${id}`
const machineNodeId = (id: string): string => `host:${id}`
const GITHUB_NODE_ID = "github"

type Facts = TopologyItem<never>["facts"]
const facts = (list: ReadonlyArray<string | null>): Facts => {
  const kept = list.filter((item): item is string => item !== null).slice(0, 4)
  return kept as unknown as Facts
}

interface SandboxItemOptions<Msg> {
  readonly env: SandboxEnvironment
  readonly inUse: boolean
  /** The team it belongs to, or `Personal`. Null when there are no teams. */
  readonly scope: string | null
  readonly busy: boolean
  readonly prefix: string
  readonly onUse: Msg
  readonly onEdit?: Msg | undefined
  readonly onDelete?: Msg | undefined
}

const sandboxItem = <Msg>(options: SandboxItemOptions<Msg>): TopologyItem<Msg> => {
  const env = options.env
  const setup = env.setupCommand.trim()
  return {
    id: sandboxNodeId(env.id),
    kind: "sandbox",
    label: env.name,
    status: options.inUse ? "current" : "stopped",
    stateLabel: options.inUse ? "In use" : "Ready",
    facts: facts([
      env.repos.length > 0 ? count(env.repos.length, "repository", "repositories") : "No repositories",
      options.scope,
      env.builtIn ? "Built in" : null
    ]),
    action: options.inUse
      ? { label: "In use", done: true, disabled: true }
      : { label: "Use", onPress: options.onUse, disabled: options.busy },
    menu: [
      ...(options.onEdit !== undefined
        ? [{ value: "edit", label: "Edit", testId: `${options.prefix}-edit-${env.id}`, onPick: options.onEdit }]
        : []),
      ...(options.onDelete !== undefined
        ? [{
          value: "delete",
          label: "Delete",
          danger: true,
          disabled: options.busy,
          testId: `${options.prefix}-delete-${env.id}`,
          onPick: options.onDelete
        }]
        : [])
    ],
    details: [
      ...(env.repos.length > 0
        ? [{ label: "Repositories", value: env.repos.map(repoLabel).join(", ") }]
        : []),
      ...(setup.length > 0 ? [{ label: "Setup", value: setup }] : []),
      ...(env.description.trim().length > 0 ? [{ label: "About", value: env.description.trim() }] : [])
    ]
  }
}

interface MachineItemOptions<Msg> {
  readonly id: string
  readonly label: string
  readonly online: boolean
  readonly tasks: number
  readonly inUse: boolean
  readonly facts: ReadonlyArray<string | null>
  readonly details: ReadonlyArray<{ readonly label: string; readonly value: string }>
  readonly busy: boolean
  readonly onUse?: Msg | undefined
  readonly onManage?: Msg | undefined
  readonly onSwarm?: Msg | undefined
  readonly onRevoke: Msg
  readonly testIds: { readonly use: string; readonly manage?: string; readonly swarm: string; readonly revoke: string }
}

const machineItem = <Msg>(options: MachineItemOptions<Msg>): TopologyItem<Msg> => ({
  id: machineNodeId(options.id),
  kind: "machine",
  label: options.label,
  status: options.inUse ? "current" : options.online ? "running" : "stopped",
  stateLabel: options.inUse
    ? "In use"
    : !options.online
    ? "Offline"
    : options.tasks > 0
    ? "Running"
    : "Online",
  facts: facts(options.facts),
  action: options.inUse
    ? { label: "In use", done: true, disabled: true }
    : options.onUse !== undefined && options.online
    ? { label: "Use", onPress: options.onUse, disabled: options.busy }
    : undefined,
  menu: [
    ...(options.onManage !== undefined
      ? [{ value: "manage", label: "Manage", testId: options.testIds.manage ?? `${options.id}-manage`, onPick: options.onManage }]
      : []),
    ...(options.onSwarm !== undefined
      ? [{ value: "swarm", label: "Swarm", testId: options.testIds.swarm, onPick: options.onSwarm }]
      : []),
    {
      value: "revoke",
      label: "Revoke",
      danger: true,
      disabled: options.busy,
      testId: options.testIds.revoke,
      onPick: options.onRevoke
    }
  ],
  details: options.details
})

/** What a machine can do, in plain words. */
const machineAbilities = (capabilities: ReadonlyArray<string>, hasRepos: boolean, terminalGrant: boolean): string => {
  const lower = capabilities.map((capability) => capability.toLowerCase())
  const has = (...parts: ReadonlyArray<string>) => lower.some((c) => parts.some((part) => c.includes(part)))
  const out: Array<string> = []
  if (terminalGrant || has("pty", "terminal", "exec")) out.push("Terminal")
  if (has("preview", "tunnel", "http")) out.push("Preview")
  if (hasRepos || has("git", "repo:")) out.push("Git")
  return out.join(", ")
}

interface AddMenuOptions<Msg> {
  readonly key: string
  readonly prefix: string
  readonly busy: boolean
  readonly onNewSandbox: Msg
  readonly onConnectMachine: Msg
  readonly onPairMachine?: Msg | undefined
  readonly onRefresh: Msg
  readonly machineTestId: string
}

/** The `+` in the corner of the map. */
const addMenu = <Msg>(h: Html.H<Msg>, options: AddMenuOptions<Msg>): UiSlot<Msg> =>
  Menu(h, {
    key: options.key,
    props: {
      triggerLabel: "Add",
      iconOnly: true,
      triggerIcon: "plus",
      triggerVariant: "outline",
      triggerSize: "sm",
      align: "end",
      disabled: options.busy,
      testId: `${options.prefix}-add`,
      items: [
        { value: "sandbox", label: "Sandbox", icon: "box", testId: `${options.prefix}-new-btn` },
        { value: "machine", label: "Machine", icon: "laptop", testId: options.machineTestId },
        ...(options.onPairMachine !== undefined
          ? [{ value: "pair", label: "Pair", icon: "key" as const, testId: `${options.prefix}-pair-btn` }]
          : []),
        { value: "refresh", label: "Refresh", icon: "refresh", separatorBefore: true, testId: `${options.prefix}-refresh-btn` }
      ]
    },
    onEmit: {
      Picked: ({ value }) =>
        value === "sandbox"
          ? options.onNewSandbox
          : value === "machine"
          ? options.onConnectMachine
          : value === "pair" && options.onPairMachine !== undefined
          ? options.onPairMachine
          : options.onRefresh
    }
  })

interface EnvironmentSheetOptions<Msg> {
  readonly key: string
  readonly prefix: string
  readonly open: boolean
  readonly isNew: boolean
  readonly name: string
  readonly repos: ReadonlyArray<EnvironmentRepo>
  readonly repoInput: string
  readonly setup: string
  /** Null hides the scope: a built-in sandbox, or no teams. */
  readonly scope: { readonly value: string; readonly items: ReadonlyArray<{ readonly value: string; readonly label: string }> } | null
  readonly cachedRepos: ReadonlyArray<string>
  readonly saving: boolean
  readonly error: string | null
  readonly advancedOpen: boolean
  readonly onAdvancedOpen: (open: boolean) => Msg
  readonly onClose: Msg
  readonly onName: (value: string) => Msg
  readonly onRepoInput: (value: string) => Msg
  readonly onAddRepo: Msg
  readonly onQuickAddRepo?: ((slug: string) => Msg) | undefined
  readonly onRemoveRepo: (slug: string) => Msg
  readonly onSetup: (value: string) => Msg
  readonly onScope: (value: string) => Msg
  readonly onSave: Msg
}

/** The sheet that creates or edits a sandbox: a name and its repositories, then `Advanced`. */
const environmentSheet = <Msg>(h: Html.H<Msg>, options: EnvironmentSheetOptions<Msg>): UiSlot<Msg> => {
  const p = options.prefix
  const quick = options.onQuickAddRepo
  const cached = options.cachedRepos
    .filter((slug) => !options.repos.some((repo) => repo.slug === slug))
    .slice(0, 6)
  return Dialog(h, {
    key: options.key,
    open: options.open,
    onClose: options.onClose,
    title: options.isNew ? "New sandbox" : "Edit sandbox",
    size: "sm",
    testId: `${p}-form`,
    children: h.div.class("flex flex-col gap-4").children(
      options.error !== null
        ? Alert(h, {
          color: "danger",
          variant: "soft",
          description: options.error,
          attrs: { "data-testid": `${p}-form-error` }
        })
        : null,
      h.label.class("flex flex-col gap-1.5").children(
        h.span.class("text-xs text-secondary").children("Name"),
        Input(h, {
          value: options.name,
          placeholder: "Website",
          size: "sm",
          ariaLabel: "Name",
          testId: `${p}-name-input`,
          onInput: options.onName
        })
      ),
      h.div.class("flex flex-col gap-1.5").children(
        h.span.class("text-xs text-secondary").children("Repositories"),
        ...options.repos.map((repo) =>
          h.div
            .key(repo.slug)
            .class("flex items-center justify-between gap-2 text-xs")
            .children(
              h.span.class("min-w-0 truncate text-primary").children(repoLabel(repo)),
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                uniform: true,
                attrs: {
                  "aria-label": `Remove ${repo.slug}`,
                  "data-testid": `${p}-remove-repo-${repo.slug}`
                },
                onClick: options.onRemoveRepo(repo.slug),
                children: Icon(h, { name: "x", size: 14 })
              })
            )
        ),
        h.div.class("flex items-center gap-2").children(
          h.div.class("min-w-0 flex-1").children(
            Input(h, {
              value: options.repoInput,
              placeholder: "owner/repo",
              size: "sm",
              ariaLabel: "Repository",
              testId: `${p}-repo-input`,
              onInput: options.onRepoInput,
              onKeyDown: ({ key }) => (key === "Enter" ? options.onAddRepo : undefined)
            })
          ),
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            attrs: { "data-testid": `${p}-add-repo-btn` },
            onClick: options.onAddRepo,
            children: "Add"
          })
        )
      ),
      Advanced(h, {
        key: `${options.key}-advanced`,
        open: options.advancedOpen,
        onOpenChange: options.onAdvancedOpen,
        testId: `${p}-advanced`,
        children: h.div.class("flex flex-col gap-4 pt-2").children(
          options.scope !== null
            ? h.div.class("flex flex-col gap-1.5").children(
              h.span.class("text-xs text-secondary").children("Team"),
              Select(h, {
                key: `${options.key}-scope`,
                props: {
                  value: options.scope.value,
                  items: [...options.scope.items],
                  size: "sm",
                  block: true,
                  ariaLabel: "Team",
                  testId: `${p}-scope-select`
                },
                onEmit: { Picked: ({ value }) => options.onScope(value) }
              })
            )
            : null,
          h.label.class("flex flex-col gap-1.5").children(
            h.span.class("text-xs text-secondary").children("Setup command"),
            Input(h, {
              value: options.setup,
              placeholder: "pnpm install",
              size: "sm",
              ariaLabel: "Setup command",
              testId: `${p}-setup-input`,
              onInput: options.onSetup
            })
          ),
          quick !== undefined && cached.length > 0
            ? h.div.class("flex flex-wrap items-center gap-1.5").children(
              ...cached.map((slug) =>
                Button(h, {
                  key: `cached-repo-${slug}`,
                  color: "secondary",
                  variant: "ghost",
                  size: "2xs",
                  attrs: { "data-testid": `${p}-quick-repo-${slug}` },
                  onClick: quick(slug),
                  children: [Icon(h, { name: "plus", size: 14 }), h.span(slug)]
                })
              )
            )
            : null
        )
      }),
      Button(h, {
        color: "primary",
        variant: "solid",
        size: "sm",
        block: true,
        loading: options.saving,
        disabled: options.saving || options.name.trim().length === 0,
        attrs: { "data-testid": `${p}-save-btn` },
        onClick: options.onSave,
        children: "Save"
      })
    )
  })
}

/** The sheet that shows the command a new machine runs to connect. */
const connectSheet = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly key: string
    readonly command: string | null
    readonly onClose: Msg
    readonly onShare?: Msg | undefined
    readonly testId: string
  }
): UiSlot<Msg> =>
  Dialog(h, {
    key: options.key,
    open: options.command !== null,
    onClose: options.onClose,
    title: "Connect machine",
    description: "Run this on the machine.",
    size: "md",
    testId: `${options.testId}-sheet`,
    children: h.div.class("flex flex-col gap-3").children(
      h.pre
        .class("overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-subtle p-3 font-mono text-xs text-primary")
        .attrs({ "data-testid": options.testId })
        .children(options.command ?? ""),
      options.command !== null
        ? h.div.class("flex items-center gap-2").children(
          CopyButton(h, {
            key: `${options.key}-copy`,
            props: {
              copyValue: options.command,
              label: "Copy",
              copiedLabel: "Copied",
              size: "sm",
              variant: "outline",
              color: "secondary",
              testId: `${options.testId}-copy`
            }
          }),
          options.onShare !== undefined
            ? Button(h, {
              size: "sm",
              variant: "outline",
              color: "secondary",
              attrs: { "data-testid": `${options.testId}-share` },
              onClick: options.onShare,
              children: "Share"
            })
            : null
        )
        : null
    )
  })

// ---------------------------------------------------------------------------
// The app pane (desktop and mobile shells)
// ---------------------------------------------------------------------------

export interface AppEnvironmentsHandlers<Msg> {
  readonly onRefresh: () => Msg
  readonly onMapChanged: (map: TopologyMapState) => Msg
  readonly onSelectEnvironment: (envId: string) => Msg
  readonly onSelectDesktopHost: (hostId: string) => Msg
  readonly onStartCreate: () => Msg
  readonly onStartEdit: (envId: string) => Msg
  readonly onCancelForm: () => Msg
  readonly onChangeName: (value: string) => Msg
  readonly onChangeTeamScope: (value: string) => Msg
  readonly onChangeRepoInput: (value: string) => Msg
  readonly onAddRepo: () => Msg
  readonly onQuickAddRepo: (slug: string) => Msg
  readonly onRemoveRepo: (slug: string) => Msg
  readonly onChangeSetup: (value: string) => Msg
  readonly onSaveEnvironment: () => Msg
  readonly onDeleteEnvironment: (envId: string) => Msg
  readonly onMintConnectCommand: () => Msg
  readonly onDismissConnectCommand: () => Msg
  readonly onShareConnectCommand?: (() => Msg) | undefined
  readonly onOpenPairSheet?: (() => Msg) | undefined
  readonly onClosePairSheet?: (() => Msg) | undefined
  readonly onPairModeChanged?: ((mode: "code" | "local") => Msg) | undefined
  readonly onPairCodeChanged?: ((value: string) => Msg) | undefined
  readonly onSubmitPairCode?: (() => Msg) | undefined
  readonly onPairLocalOriginChanged?: ((value: string) => Msg) | undefined
  readonly onPairLocalTokenChanged?: ((value: string) => Msg) | undefined
  readonly onSubmitLocalPair?: (() => Msg) | undefined
  readonly onClearLocalPair?: (() => Msg) | undefined
  readonly onScanPairQr?: (() => Msg) | undefined
  readonly onRevokeHost: (hostId: string) => Msg
  readonly onOpenHostSwarm?: ((hostId: string) => Msg) | undefined
  readonly onManageHost?: ((hostId: string) => Msg) | undefined
  readonly onCloseManageHost?: (() => Msg) | undefined
  readonly onSelectDesktopCwd?: ((hostId: string, cwd: string) => Msg) | undefined
  readonly onRenewHostGrant?: ((hostId: string) => Msg) | undefined
  readonly onHostControl?: ((hostId: string, action: "drain" | "resume" | "logs") => Msg) | undefined
}

export const renderAppEnvironmentsPane = <Msg>(
  h: Html.H<Msg>,
  state: AppEnvironmentsState,
  opts: {
    readonly activeTeamId: string | null
    readonly teams: ReadonlyArray<AppTeamItem>
    readonly handlers: AppEnvironmentsHandlers<Msg>
  }
): UiSlot<Msg> => {
  const { activeTeamId, teams, handlers } = opts
  const p = "app-env"
  const normalizedEnvs = ensureBuiltInEnvironments(state.environments, 0)
  const scopedEnvs = filterEnvironmentsForContext({ environments: normalizedEnvs, activeTeamId })
  const activeTeams = teams.filter((team) => team.status !== "archived")
  const machineInUse = state.activeTargetKind === "desktop" && state.activeDesktopHostId !== null
  const busy = state.busy
  const items: ReadonlyArray<TopologyItem<Msg>> = [
    ...state.hosts.map((host) => {
      const telemetry = parseDesktopHostTelemetry(host.capabilities)
      const transport = formatHostTransportLabel(host)
      const grantExp = formatGrantExpiryLabel(host.nearestGrantExpiresAtMs)
      const draining = host.drainState === "draining" || host.drainState === "drained"
      const tasks = draining ? 0 : (host.activeRuns ?? 0)
      const activeCwd =
        machineInUse && state.activeDesktopHostId === host.id ? state.activeDesktopCwd : null
      return machineItem<Msg>({
        id: host.id,
        label: host.label,
        online: host.online,
        tasks,
        inUse: machineInUse && state.activeDesktopHostId === host.id,
        facts: [
          telemetry.gpu
            ? telemetry.gpu.vramGb !== undefined
              ? `${telemetry.gpu.name}, ${Math.round(telemetry.gpu.vramGb)} GB`
              : telemetry.gpu.name
            : null,
          transport,
          draining ? "Draining" : null,
          host.workspaceRoots.length > 0 ? count(host.workspaceRoots.length, "folder", "folders") : null
        ],
        details: [
          ...(host.hostname ? [{ label: "Address", value: host.hostname }] : []),
          ...([host.platform, host.arch].some(Boolean)
            ? [{ label: "System", value: [host.platform, host.arch].filter(Boolean).join(", ") }]
            : []),
          ...(transport ? [{ label: "Transport", value: transport }] : []),
          ...(activeCwd ? [{ label: "Folder", value: activeCwd }] : []),
          ...(host.workspaceRoots.length > 0 ? [{ label: "Folders", value: host.workspaceRoots.join(", ") }] : []),
          ...(host.activeGrantsCount > 0
            ? [{ label: "Grants", value: grantExp ? `${host.activeGrantsCount} (${grantExp})` : String(host.activeGrantsCount) }]
            : [])
        ],
        busy,
        onUse: handlers.onSelectDesktopHost(host.id),
        onManage: handlers.onManageHost?.(host.id),
        onSwarm: host.swarmSummary !== undefined && handlers.onOpenHostSwarm
          ? handlers.onOpenHostSwarm(host.id)
          : undefined,
        onRevoke: handlers.onRevokeHost(host.id),
        testIds: {
          use: `app-host-select-${host.id}`,
          manage: `app-host-manage-${host.id}`,
          swarm: `app-host-swarm-${host.id}`,
          revoke: `app-host-revoke-${host.id}`
        }
      })
    }),
    ...scopedEnvs.map((env) =>
      sandboxItem<Msg>({
        env,
        inUse: !machineInUse && state.activeEnvId === env.id,
        scope: activeTeams.length === 0
          ? null
          : env.teamId
          ? (teams.find((team) => team.id === env.teamId)?.name ?? "Team")
          : "Personal",
        busy,
        prefix: p,
        onUse: handlers.onSelectEnvironment(env.id),
        onEdit: env.builtIn ? undefined : handlers.onStartEdit(env.id),
        onDelete: env.builtIn ? undefined : handlers.onDeleteEnvironment(env.id)
      })
    )
  ]

  return mapPage(h, {
    testId: "app-environments-view",
    view: state.map.graph.view,
    status: [
      state.error !== null
        ? Alert(h, {
          color: "danger",
          variant: "soft",
          description: state.error,
          attrs: { "data-testid": "app-env-error" }
        })
        : null,
      state.notice !== null
        ? Alert(h, {
          color: "success",
          variant: "soft",
          description: state.notice,
          attrs: { "data-testid": "app-env-notice" }
        })
        : null
    ],
    map: EnvironmentsTopologyMap(h, {
      key: "app-env-map",
      items,
      state: state.map,
      onState: handlers.onMapChanged,
      compact: narrowViewport(),
      fitWidth: graphFitWidth(),
      corner: addMenu(h, {
        key: "app-env-add",
        prefix: p,
        busy: busy || state.mintingToken,
        onNewSandbox: handlers.onStartCreate(),
        onConnectMachine: handlers.onMintConnectCommand(),
        ...(handlers.onOpenPairSheet ? { onPairMachine: handlers.onOpenPairSheet() } : {}),
        onRefresh: handlers.onRefresh(),
        machineTestId: "app-env-mint-token-btn"
      }),
      testId: "app-env-map"
    }),
    sheets: [
      environmentSheet(h, {
        key: "app-env-form",
        prefix: p,
        open: state.formMode !== "none",
        isNew: state.formMode !== "edit",
        name: state.draftName,
        repos: state.draftRepos,
        repoInput: state.repoInput,
        setup: state.draftSetup,
        scope: activeTeams.length > 0
          ? {
            value: state.draftTeamId ?? APP_PERSONAL_TEAM_VALUE,
            items: [
              { value: APP_PERSONAL_TEAM_VALUE, label: "Personal" },
              ...activeTeams.map((team) => ({ value: team.id, label: team.name }))
            ]
          }
          : null,
        cachedRepos: state.cachedRepos,
        saving: busy,
        error: null,
        advancedOpen: state.map.detailsOpen,
        onAdvancedOpen: (open) => handlers.onMapChanged({ ...state.map, detailsOpen: open }),
        onClose: handlers.onCancelForm(),
        onName: handlers.onChangeName,
        onRepoInput: handlers.onChangeRepoInput,
        onAddRepo: handlers.onAddRepo(),
        onQuickAddRepo: handlers.onQuickAddRepo,
        onRemoveRepo: handlers.onRemoveRepo,
        onSetup: handlers.onChangeSetup,
        onScope: handlers.onChangeTeamScope,
        onSave: handlers.onSaveEnvironment()
      }),
      connectSheet(h, {
        key: "app-env-connect",
        command: state.connectCommand,
        onClose: handlers.onDismissConnectCommand(),
        ...(isMobileHost() && handlers.onShareConnectCommand
          ? { onShare: handlers.onShareConnectCommand() }
          : {}),
        testId: "app-env-connect-cmd"
      }),
      handlers.onClosePairSheet &&
      handlers.onPairModeChanged &&
      handlers.onPairCodeChanged &&
      handlers.onSubmitPairCode &&
      handlers.onPairLocalOriginChanged &&
      handlers.onPairLocalTokenChanged &&
      handlers.onSubmitLocalPair &&
      handlers.onClearLocalPair
        ? renderMobilePairingSheet(h, state, {
          onClose: handlers.onClosePairSheet,
          onChangeMode: handlers.onPairModeChanged,
          onChangeCode: handlers.onPairCodeChanged,
          onSubmitCode: handlers.onSubmitPairCode,
          onChangeLocalOrigin: handlers.onPairLocalOriginChanged,
          onChangeLocalToken: handlers.onPairLocalTokenChanged,
          onSubmitLocalPair: handlers.onSubmitLocalPair,
          onClearLocalPair: handlers.onClearLocalPair,
          ...(isMobileHost() && handlers.onScanPairQr
            ? { onScanQr: handlers.onScanPairQr }
            : {})
        })
        : null,
      handlers.onCloseManageHost &&
      handlers.onSelectDesktopCwd &&
      handlers.onRenewHostGrant &&
      handlers.onHostControl
        ? renderMobileHostManageSheet(h, state, {
          onClose: handlers.onCloseManageHost,
          onSelectCwd: handlers.onSelectDesktopCwd,
          onRenewGrant: handlers.onRenewHostGrant,
          onControl: handlers.onHostControl
        })
        : null
    ]
  })
}

// ---------------------------------------------------------------------------
// The web page
// ---------------------------------------------------------------------------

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
  map: TopologyMapState,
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
  swarmOpen: Schema.Boolean,
  selectedSwarmHostId: Schema.NullOr(Schema.String),
  expandedSwarmIds: Schema.Array(Schema.String)
})
export type EnvironmentsPageModel = typeof EnvironmentsPageModel.Type

export const EnvironmentsPageMessage = UiSchema.TaggedEnum({
  ChangedMap: { map: TopologyMapState },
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
  DismissedConnectCommand: {},
  ClickedRevokeDesktop: { hostId: Schema.String },
  SettledRevokeDesktop: { result: CommandAck },
  ClickedRefreshDesktops: {},
  SelectedSwarmHost: { hostId: Schema.String },
  ClosedSwarm: {},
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
    map: TOPOLOGY_MAP_INITIAL_STATE,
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
    swarmOpen: false,
    selectedSwarmHostId: null,
    expandedSwarmIds: []
  }),
  update: {
    ChangedMap: ($, { map }) => $.evolve({ map }),

    PickedEnvironment: ($, { id }) => {
      const target = $.props.environments.find((e) => e.id === id)
      return $.evolve({
        error: null,
        savedNotice: target ? `Now using ${target.name}.` : "Sandbox changed."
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
        ? $.props.activeProjectName
        : $.props.activeTeamName
          ? $.props.activeTeamName
          : ""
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
          error: "Use owner/repo or a GitHub link."
        })
      }
      const lower = parsed.slug.toLowerCase()
      if ($.model.draftRepos.some((r) => r.slug.toLowerCase() === lower)) {
        return $.evolve({ repoInput: "", error: `${parsed.slug} is already added.` })
      }
      if ($.model.draftRepos.length >= 8) {
        return $.evolve({ error: "A sandbox holds 8 repositories." })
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
        return $.evolve({ error: "Add a name." })
      }
      let repos = [...$.model.draftRepos]
      if ($.model.repoInput.trim().length > 0) {
        const extra = parseRepoSpec($.model.repoInput)
        if (!extra) {
          return $.evolve({
            error: "Use owner/repo, or clear the box."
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
        savedNotice: staysInScope ? "Sandbox saved." : "Saved to that team."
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
        savedNotice: "Sandbox removed."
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
        desktopConnectCommand: result.command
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

    DismissedConnectCommand: ($) => $.evolve({ desktopConnectCommand: null }),

    SelectedSwarmHost: ($, { hostId }) =>
      $.evolve({ selectedSwarmHostId: hostId, swarmOpen: true }),

    ClosedSwarm: ($) => $.evolve({ swarmOpen: false }),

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
    const p = "env"
    const isEditing = model.isNew || model.editingId !== null
    const editingTarget = model.editingId
      ? props.environments.find((e) => e.id === model.editingId)
      : undefined
    const teams = props.teams ?? []
    const desktopHostsRes = h.queries.desktopHosts
    const desktopHostsFailure = AsyncResult.isFailure(desktopHostsRes)
      ? classifyWorkspaceQueryFailure(desktopHostsRes.cause)
      : null
    const desktopData = AsyncResult.isSuccess(desktopHostsRes)
      ? desktopHostsRes.value
      : { hosts: [], audit: [] }
    const needsLogin =
      (props.isDesktop === true && props.authChecked === true && props.signedIn === false) ||
      props.cloudState === "unauthenticated" ||
      desktopHostsFailure?.kind === "unauthenticated"
    const offline = !needsLogin && (props.cloudState === "offline" || desktopHostsFailure?.kind === "offline")
    const swarmHosts = selectSwarmMonitorHosts(desktopData.hosts)
    const scopeName = (env: SandboxEnvironment): string | null => {
      if (teams.length === 0) return null
      const teamId = env.builtIn ? null : (effectiveEnvironmentTeamId(env, teams) ?? null)
      return teamId === null ? "Personal" : (teams.find((team) => team.id === teamId)?.name ?? "Team")
    }

    const items: ReadonlyArray<TopologyItem<EnvironmentsPageMessage>> = [
      ...desktopData.hosts.map((host: DesktopHostPresence) => {
        const telemetry = parseDesktopHostTelemetry(host.capabilities)
        const abilities = machineAbilities(
          host.capabilities,
          telemetry.localRepos.length > 0,
          host.activeGrants.some((grant) => grant.rights.includes("terminal"))
        )
        const draining = host.drainState === "draining" || host.drainState === "drained"
        const tasks = draining ? 0 : (host.activeRuns ?? 0)
        return machineItem<EnvironmentsPageMessage>({
          id: host.id,
          label: host.label || host.hostname || "Machine",
          online: host.online,
          tasks,
          inUse: false,
          facts: [
            telemetry.gpu
              ? telemetry.gpu.vramGb !== undefined
                ? `${telemetry.gpu.name}, ${Math.round(telemetry.gpu.vramGb)} GB`
                : telemetry.gpu.name
              : null,
            telemetry.localRepos.length > 0
              ? count(telemetry.localRepos.length, "repository", "repositories")
              : null,
            host.online && tasks > 0 ? count(tasks, "task running", "tasks running") : null
          ],
          details: [
            ...(host.hostname ? [{ label: "Address", value: host.hostname }] : []),
            { label: "System", value: [host.platform, host.arch].filter(Boolean).join(", ") },
            ...(abilities.length > 0 ? [{ label: "Can run", value: abilities }] : []),
            ...(host.workspaceRoots.length > 0
              ? [{ label: "Folders", value: host.workspaceRoots.slice(0, 4).join(", ") }]
              : [])
          ],
          busy: model.saving,
          onSwarm: swarmHosts.some((swarmHost) => swarmHost.id === host.id)
            ? EnvironmentsPageMessage.SelectedSwarmHost({ hostId: host.id })
            : undefined,
          onRevoke: EnvironmentsPageMessage.ClickedRevokeDesktop({ hostId: host.id }),
          testIds: {
            use: `desktop-use-${host.id}`,
            swarm: `desktop-swarm-${host.id}`,
            revoke: `desktop-revoke-${host.id}`
          }
        })
      }),
      ...props.environments.map((env) =>
        sandboxItem<EnvironmentsPageMessage>({
          env,
          inUse: env.id === props.activeEnvId,
          scope: scopeName(env),
          busy: model.saving,
          prefix: p,
          onUse: EnvironmentsPageMessage.PickedEnvironment({ id: env.id }),
          onEdit: EnvironmentsPageMessage.StartedEdit({ id: env.id }),
          onDelete: env.builtIn ? undefined : EnvironmentsPageMessage.ClickedDelete({ id: env.id })
        })
      ),
      ...(props.workosEnabled
        ? [{
          id: GITHUB_NODE_ID,
          kind: "account" as const,
          label: "GitHub",
          status: props.githubConnected
            ? ("running" as const)
            : props.githubNeedsReauth
            ? ("waiting" as const)
            : ("stopped" as const),
          stateLabel: props.githubConnected
            ? "Connected"
            : props.githubNeedsReauth
            ? "Reconnect"
            : "Not connected",
          facts: facts([props.githubConnected && props.githubLogin ? `@${props.githubLogin}` : null]),
          ...(props.githubConnected
            ? {
              action: { label: "Connected", done: true, disabled: true },
              menu: [{
                value: "disconnect",
                label: "Disconnect",
                disabled: model.saving,
                testId: "github-disconnect-btn",
                onPick: EnvironmentsPageMessage.ClickedDisconnectGitHub()
              }]
            }
            : {
              link: {
                label: "Connect",
                href: "/api/auth/github/connect?return_to=%2Fenvironments",
                testId: "connect-github-btn"
              }
            }),
          details: (props.githubScopes ?? []).length > 0
            ? [{ label: "Access", value: (props.githubScopes ?? []).join(", ") }]
            : []
        } satisfies TopologyItem<EnvironmentsPageMessage>]
        : [])
    ]

    return mapPage(h, {
      testId: "environments-page",
      view: model.map.graph.view,
      status: [
        model.error !== null && !isEditing
          ? Alert(h, { color: "danger", variant: "soft", description: model.error })
          : null,
        model.savedNotice !== null
          ? Alert(h, { color: "success", variant: "soft", description: model.savedNotice })
          : null,
        needsLogin
          ? Alert(h, {
            color: "info",
            variant: "soft",
            description: "Log in to see your machines.",
            actions: Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              attrs: { "data-testid": "environments-signin-btn" },
              onClick: EnvironmentsPageMessage.ClickedSignIn(),
              children: "Log in"
            }),
            attrs: { "data-testid": "environments-signin-alert" }
          })
          : null,
        offline
          ? Alert(h, {
            color: "warning",
            variant: "soft",
            description: props.cloudError ||
              desktopHostsFailure?.message ||
              "Can't reach OpenAgents. Your local folder still works.",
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
          : null
      ],
      map: EnvironmentsTopologyMap(h, {
        key: "environments-map",
        items,
        state: model.map,
        onState: (map) => EnvironmentsPageMessage.ChangedMap({ map }),
        compact: narrowViewport(),
      fitWidth: graphFitWidth(),
        corner: addMenu(h, {
          key: "environments-add",
          prefix: p,
          busy: model.saving,
          onNewSandbox: EnvironmentsPageMessage.StartedNew(),
          onConnectMachine: EnvironmentsPageMessage.ClickedMintDesktopToken(),
          onRefresh: EnvironmentsPageMessage.ClickedRefreshDesktops(),
          machineTestId: "desktop-connect-btn"
        }),
        testId: "environments-map"
      }),
      sheets: [
        environmentSheet(h, {
          key: `environment-sheet-${model.editingId ?? "new"}`,
          prefix: p,
          open: isEditing,
          isNew: model.isNew,
          name: model.draftName,
          repos: model.draftRepos,
          repoInput: model.repoInput,
          setup: model.draftSetup,
          scope: !editingTarget?.builtIn && teams.length > 0
            ? {
              value: model.draftTeamId ?? PERSONAL_SCOPE_VALUE,
              items: [
                { value: PERSONAL_SCOPE_VALUE, label: "Personal" },
                ...teams.map((team) => ({ value: team.id, label: team.name }))
              ]
            }
            : null,
          cachedRepos: [],
          saving: model.saving,
          error: model.error,
          advancedOpen: model.map.detailsOpen,
          onAdvancedOpen: (open) =>
            EnvironmentsPageMessage.ChangedMap({ map: { ...model.map, detailsOpen: open } }),
          onClose: EnvironmentsPageMessage.CancelledEdit(),
          onName: (value) => EnvironmentsPageMessage.UpdatedName({ value }),
          onRepoInput: (value) => EnvironmentsPageMessage.UpdatedRepoInput({ value }),
          onAddRepo: EnvironmentsPageMessage.AddedRepo(),
          onRemoveRepo: (slug) => EnvironmentsPageMessage.RemovedRepo({ slug }),
          onSetup: (value) => EnvironmentsPageMessage.UpdatedSetup({ value }),
          onScope: (value) => EnvironmentsPageMessage.UpdatedTeamScope({ value }),
          onSave: EnvironmentsPageMessage.ClickedSave()
        }),
        connectSheet(h, {
          key: "environments-connect",
          command: model.desktopConnectCommand,
          onClose: EnvironmentsPageMessage.DismissedConnectCommand(),
          testId: "desktop-connect-command"
        }),
        Dialog(h, {
          key: "environments-swarm",
          open: model.swarmOpen && swarmHosts.length > 0,
          onClose: EnvironmentsPageMessage.ClosedSwarm(),
          title: "Swarm",
          size: "lg",
          testId: "connected-desktops-swarm-monitor",
          children: renderSwarmReadOnlyMonitor(h, {
            hosts: swarmHosts,
            selectedHostId: model.selectedSwarmHostId,
            expandedIds: model.expandedSwarmIds,
            onSelectHost: (hostId) => EnvironmentsPageMessage.SelectedSwarmHost({ hostId }),
            onToggleRow: (torrentId) => EnvironmentsPageMessage.ToggledSwarmRow({ torrentId }),
            onRefresh: () => EnvironmentsPageMessage.ClickedRefreshDesktops()
          })
        })
      ]
    })
  }
})
