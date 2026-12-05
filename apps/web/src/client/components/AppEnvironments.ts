// Firm reason: 6 (Unified @effect/ui Environments & Machines view shared by Desktop and Mobile WebViews).
import type { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  DesktopHostSwarmSummary,
  sanitizeDesktopHostSwarmSummary
} from "@openagentsinc/shared/desktop-host.ts"
import {
  builtInEnvironments,
  DEFAULT_ENV_ID,
  DEFAULT_SANDBOX_IMAGE,
  ensureBuiltInEnvironments,
  EnvironmentRepo,
  filterEnvironmentsForContext,
  parseRepoSpec,
  SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import {
  Alert,
  Badge,
  Button,
  CopyButton,
  EmptyMessage,
  Input,
  LoadingIndicator,
  Select,
  Tabs,
  Textarea
} from "@openagentsinc/ui/primitives"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle
} from "@openagentsinc/ui/ai"
import { APP_PERSONAL_TEAM_VALUE, type AppTeamItem } from "./AppTeamsProjects.ts"

export const APP_ENV_PREFS_STORAGE_KEY = "oa.bare.environment.prefs.v1"

export const AppExecutionTargetKind = Schema.Literals(["cloud", "desktop"])
export type AppExecutionTargetKind = typeof AppExecutionTargetKind.Type

export const AppEnvironmentsTab = Schema.Literals(["sandboxes", "machines"])
export type AppEnvironmentsTab = typeof AppEnvironmentsTab.Type

export const AppDesktopHostItem = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  hostname: Schema.String,
  platform: Schema.String,
  arch: Schema.String,
  online: Schema.Boolean,
  lastSeenMs: Schema.Number,
  workspaceRoots: Schema.Array(Schema.String),
  capabilities: Schema.Array(Schema.String),
  activeGrantsCount: Schema.Number,
  swarmSummary: Schema.optional(DesktopHostSwarmSummary)
})
export type AppDesktopHostItem = typeof AppDesktopHostItem.Type

export const AppEnvironmentsState = Schema.Struct({
  loaded: Schema.Boolean,
  loading: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  activeTab: AppEnvironmentsTab,
  activeEnvId: Schema.String,
  activeTargetKind: AppExecutionTargetKind,
  activeDesktopHostId: Schema.NullOr(Schema.String),
  environments: Schema.Array(SandboxEnvironment),
  hosts: Schema.Array(AppDesktopHostItem),
  cachedRepos: Schema.Array(Schema.String),
  connectCommand: Schema.NullOr(Schema.String),
  mintingToken: Schema.Boolean,

  // Create / edit sandbox environment form
  formMode: Schema.Literals(["none", "create", "edit"]),
  editingId: Schema.NullOr(Schema.String),
  draftName: Schema.String,
  draftTeamId: Schema.NullOr(Schema.String),
  draftRepos: Schema.Array(EnvironmentRepo),
  draftSetup: Schema.String,
  repoInput: Schema.String
})
export type AppEnvironmentsState = typeof AppEnvironmentsState.Type

export interface StoredAppEnvironmentPrefs {
  readonly activeEnvId: string
  readonly activeTargetKind: AppExecutionTargetKind
  readonly activeDesktopHostId: string | null
}

export const readStoredAppEnvironmentPrefs = (): StoredAppEnvironmentPrefs => {
  const fallback: StoredAppEnvironmentPrefs = {
    activeEnvId: DEFAULT_ENV_ID,
    activeTargetKind: "cloud",
    activeDesktopHostId: null
  }
  try {
    if (typeof window === "undefined" || !window.localStorage) return fallback
    const raw = window.localStorage.getItem(APP_ENV_PREFS_STORAGE_KEY)
    if (!raw) return fallback
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return fallback
    const rec = parsed as Record<string, unknown>
    const activeEnvId =
      typeof rec["activeEnvId"] === "string" && rec["activeEnvId"].trim().length > 0
        ? rec["activeEnvId"].trim()
        : DEFAULT_ENV_ID
    const activeTargetKind: AppExecutionTargetKind =
      rec["activeTargetKind"] === "desktop" ? "desktop" : "cloud"
    const activeDesktopHostId =
      typeof rec["activeDesktopHostId"] === "string" && rec["activeDesktopHostId"].trim().length > 0
        ? rec["activeDesktopHostId"].trim()
        : null
    return {
      activeEnvId,
      activeTargetKind: activeTargetKind === "desktop" && activeDesktopHostId ? "desktop" : "cloud",
      activeDesktopHostId
    }
  } catch {
    return fallback
  }
}

export const persistAppEnvironmentPrefs = (prefs: StoredAppEnvironmentPrefs): void => {
  try {
    if (typeof window === "undefined" || !window.localStorage) return
    window.localStorage.setItem(APP_ENV_PREFS_STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // ignore storage failures
  }
}

export const makeInitialAppEnvironmentsState = (): AppEnvironmentsState => {
  const stored = readStoredAppEnvironmentPrefs()
  return {
    loaded: false,
    loading: false,
    busy: false,
    error: null,
    notice: null,
    activeTab: "sandboxes",
    activeEnvId: stored.activeEnvId,
    activeTargetKind: stored.activeTargetKind,
    activeDesktopHostId: stored.activeDesktopHostId,
    environments: [...builtInEnvironments(0)],
    hosts: [],
    cachedRepos: [],
    connectCommand: null,
    mintingToken: false,
    formMode: "none",
    editingId: null,
    draftName: "",
    draftTeamId: null,
    draftRepos: [],
    draftSetup: "",
    repoInput: ""
  }
}

const asRecord = (raw: unknown): Record<string, unknown> | null =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null

const str = (rec: Record<string, unknown>, key: string, fallback = ""): string =>
  typeof rec[key] === "string" ? (rec[key] as string) : fallback

const num = (rec: Record<string, unknown>, key: string, fallback = 0): number =>
  typeof rec[key] === "number" && Number.isFinite(rec[key] as number)
    ? (rec[key] as number)
    : fallback

export const parseAppSandboxEnvironment = (raw: unknown): SandboxEnvironment | null => {
  const rec = asRecord(raw)
  if (!rec) return null
  const id = str(rec, "id").trim()
  const name = str(rec, "name").trim()
  if (!id || !name) return null
  const repos: Array<EnvironmentRepo> = []
  if (Array.isArray(rec["repos"])) {
    for (const item of rec["repos"]) {
      if (typeof item === "string") {
        const parsed = parseRepoSpec(item)
        if (parsed) repos.push(parsed)
      } else {
        const r = asRecord(item)
        if (!r) continue
        const slug = str(r, "slug").trim()
        if (!slug) continue
        const ref = str(r, "ref").trim()
        const dir = str(r, "dir").trim()
        repos.push({
          slug,
          ...(ref.length > 0 ? { ref } : {}),
          ...(dir.length > 0 ? { dir } : {})
        })
      }
    }
  }
  const rawTeamId = rec["teamId"]
  const teamId =
    typeof rawTeamId === "string" && rawTeamId.trim().length > 0 ? rawTeamId.trim() : null
  return {
    id,
    ...(teamId !== null ? { teamId } : {}),
    name,
    description: str(rec, "description"),
    image: str(rec, "image", DEFAULT_SANDBOX_IMAGE) || DEFAULT_SANDBOX_IMAGE,
    repos,
    setupCommand: str(rec, "setupCommand"),
    isDefault: rec["isDefault"] === true,
    builtIn: rec["builtIn"] === true,
    updatedAtMs: num(rec, "updatedAtMs", 0)
  }
}

export const parseAppDesktopHostItem = (raw: unknown): AppDesktopHostItem | null => {
  const outer = asRecord(raw)
  if (!outer) return null
  const nestedHost = asRecord(outer["host"])
  const rec = nestedHost ?? outer
  const id = (str(rec, "id") || str(rec, "hostId") || str(rec, "host_pubkey")).trim()
  if (!id) return null
  const hostname = str(rec, "hostname").trim()
  const label = (str(rec, "label") || str(rec, "display_name") || hostname || id.slice(0, 12)).trim()
  const workspaceRoots = Array.isArray(rec["workspaceRoots"])
    ? (rec["workspaceRoots"] as ReadonlyArray<unknown>)
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : []
  const capabilities = Array.isArray(rec["capabilities"])
    ? (rec["capabilities"] as ReadonlyArray<unknown>)
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : []
  const rawActiveGrants = nestedHost ? outer["activeGrants"] : rec["activeGrants"]
  const activeGrantsCount = Array.isArray(rawActiveGrants)
    ? rawActiveGrants.length
    : num(rec, "activeGrantsCount", 0)
  const online = nestedHost ? outer["online"] === true : rec["online"] === true
  const rawSwarm = asRecord(rec["swarmSummary"])
  const swarmSummary = rawSwarm
    ? sanitizeDesktopHostSwarmSummary(rawSwarm as unknown as DesktopHostSwarmSummary)
    : undefined
  return {
    id,
    label,
    hostname,
    platform: str(rec, "platform"),
    arch: str(rec, "arch"),
    online,
    lastSeenMs: num(rec, "lastSeenMs", 0) || num(rec, "last_seen_ms", 0),
    workspaceRoots,
    capabilities,
    activeGrantsCount,
    ...(swarmSummary !== undefined ? { swarmSummary } : {})
  }
}

export const formatAppEnvironmentSummary = (env: AppEnvironmentsState): string => {
  if (env.activeTargetKind === "desktop" && env.activeDesktopHostId) {
    const host = env.hosts.find((h) => h.id === env.activeDesktopHostId)
    if (host) {
      return `Machine · ${host.label}${host.online ? " (online)" : " (offline)"}`
    }
    return "Desktop Machine"
  }
  const active =
    env.environments.find((item) => item.id === env.activeEnvId) ??
    env.environments[0] ??
    null
  const count = env.environments.length
  const onlineHosts = env.hosts.filter((h) => h.online).length
  const parts: Array<string> = [active ? active.name : "Empty Workspace"]
  if (count > 1) parts.push(`${count} sandboxes`)
  if (onlineHosts > 0) parts.push(`${onlineHosts} machine${onlineHosts === 1 ? "" : "s"} online`)
  return parts.join(" · ")
}

export interface AppEnvironmentsHandlers<Msg> {
  readonly onRefresh: () => Msg
  readonly onSelectTab: (tab: AppEnvironmentsTab) => Msg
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
  readonly onRevokeHost: (hostId: string) => Msg
  readonly onOpenHostSwarm?: ((hostId: string) => Msg) | undefined
}

export const renderAppEnvironmentsPane = <Msg>(
  h: Html.H<Msg>,
  state: AppEnvironmentsState,
  opts: {
    readonly activeTeamId: string | null
    readonly teams: ReadonlyArray<AppTeamItem>
    readonly handlers: AppEnvironmentsHandlers<Msg>
  }
) => {
  const { activeTeamId, teams, handlers } = opts
  const normalizedEnvs = ensureBuiltInEnvironments(state.environments, 0)
  const scopedEnvs = filterEnvironmentsForContext({
    environments: normalizedEnvs,
    activeTeamId
  })
  const activeEnv =
    scopedEnvs.find((e) => e.id === state.activeEnvId) ??
    normalizedEnvs.find((e) => e.id === state.activeEnvId) ??
    scopedEnvs[0] ??
    null
  const activeHost =
    state.activeTargetKind === "desktop" && state.activeDesktopHostId
      ? (state.hosts.find((host) => host.id === state.activeDesktopHostId) ?? null)
      : null
  const onlineHostCount = state.hosts.filter((host) => host.online).length
  const activeTeams = teams.filter((t) => t.status !== "archived")
  const scopeItems = [
    { value: APP_PERSONAL_TEAM_VALUE, label: "Personal" },
    ...activeTeams.map((t) => ({ value: t.id, label: `Team: ${t.name}` }))
  ]

  return h.main
    .key("app-environments-view")
    .class("oa-app-settings-scroll")
    .attrs({ "data-testid": "app-environments-view" })
    .children(
      h.div.class("oa-app-settings-inner").children(
        h.div.class("flex flex-wrap items-start justify-between gap-3").children(
          h.div.class("flex flex-col gap-1 min-w-0").children(
            h.h2.class("text-lg font-semibold text-primary").children("Environments & Machines"),
            h.p
              .class("text-xs text-secondary")
              .children(
                "Manage pre-cloned Cloud Sandbox repositories and connected desktop workstations."
              )
          ),
          h.div.class("flex flex-wrap items-center gap-2").children(
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "xs",
              disabled: state.loading || state.busy,
              attrs: { "data-testid": "app-env-refresh-btn" },
              onClick: handlers.onRefresh(),
              children: [
                state.loading
                  ? LoadingIndicator(h, { size: 12, label: "Refreshing" })
                  : Icon(h, { name: "refresh", size: 12 }),
                h.span("Refresh")
              ]
            }),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              disabled: state.busy,
              attrs: { "data-testid": "app-env-new-btn" },
              onClick: handlers.onStartCreate(),
              children: [Icon(h, { name: "plus", size: 12 }), h.span("New Environment")]
            })
          )
        ),

        state.error !== null
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              title: "Environment error",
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
          : null,

        // Active execution target summary
        Item(h, { variant: "outline" }).children(
          ItemContent(h, [
            ItemTitle(
              h,
              activeHost !== null
                ? `Active Target: ${activeHost.label}`
                : `Active Environment: ${activeEnv?.name ?? "Empty Workspace"}`
            ),
            ItemDescription(
              h,
              activeHost !== null
                ? `Cloud sessions route to enrolled machine ${activeHost.hostname || activeHost.label} (${activeHost.online ? "online" : "offline"}).`
                : activeEnv && activeEnv.repos.length > 0
                  ? `Pre-cloned repos: ${activeEnv.repos.map((r) => (r.ref ? `${r.slug}@${r.ref}` : r.slug)).join(", ")}`
                  : "Clean isolated Cloud Sandbox container ready for immediate coding turns."
            )
          ]),
          ItemActions(h, [
            Badge(h, {
              color:
                activeHost !== null
                  ? activeHost.online
                    ? "success"
                    : "warning"
                  : "info",
              variant: "soft",
              size: "sm",
              pill: true,
              attrs: { "data-testid": "app-env-active-badge" },
              children: activeHost !== null ? "Machine" : "Cloud Sandbox"
            }),
            activeHost !== null
              ? Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "xs",
                  attrs: { "data-testid": "app-env-switch-cloud-btn" },
                  onClick: handlers.onSelectEnvironment(activeEnv?.id ?? DEFAULT_ENV_ID),
                  children: "Use Cloud"
                })
              : null
          ])
        ),

        // Editor form (when creating or editing a custom sandbox environment)
        state.formMode !== "none"
          ? h.section
              .key("app-env-form")
              .class("oa-app-local-card")
              .attrs({ "data-testid": "app-env-form" })
              .children(
                h.div.class("flex items-center justify-between gap-2").children(
                  h.h3
                    .class("text-sm font-semibold text-primary")
                    .children(
                      state.formMode === "edit"
                        ? "Edit Sandbox Environment"
                        : "Create Sandbox Environment"
                    ),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    disabled: state.busy,
                    attrs: { "data-testid": "app-env-form-cancel" },
                    onClick: handlers.onCancelForm(),
                    children: "Cancel"
                  })
                ),
                h.div.class("flex flex-col gap-3 pt-1").children(
                  h.div.class("flex flex-col gap-1").children(
                    h.label.class("text-xs font-medium text-secondary").children("Name"),
                    Input(h, {
                      value: state.draftName,
                      placeholder: "e.g. OpenAgents Monorepo",
                      size: "sm",
                      variant: "outline",
                      ariaLabel: "Environment name",
                      testId: "app-env-name-input",
                      onInput: handlers.onChangeName
                    })
                  ),
                  activeTeams.length > 0
                    ? h.div.class("flex flex-col gap-1").children(
                        h.label.class("text-xs font-medium text-secondary").children("Scope"),
                        Select(h, {
                          key: "app-env-scope-select",
                          props: {
                            value: state.draftTeamId ?? APP_PERSONAL_TEAM_VALUE,
                            items: scopeItems,
                            size: "sm",
                            variant: "outline",
                            ariaLabel: "Environment workspace scope",
                            testId: "app-env-scope-select"
                          },
                          onEmit: {
                            Picked: ({ value }) => handlers.onChangeTeamScope(value)
                          }
                        })
                      )
                    : null,
                  h.div.class("flex flex-col gap-1.5").children(
                    h.label
                      .class("text-xs font-medium text-secondary")
                      .children("GitHub Repositories (owner/repo or owner/repo@branch)"),
                    h.div.class("flex items-center gap-2").children(
                      h.div.class("flex-1 min-w-0").children(
                        Input(h, {
                          value: state.repoInput,
                          placeholder: "owner/repo or owner/repo@main",
                          size: "sm",
                          variant: "outline",
                          ariaLabel: "Repository slug",
                          testId: "app-env-repo-input",
                          onInput: handlers.onChangeRepoInput
                        })
                      ),
                      Button(h, {
                        color: "secondary",
                        variant: "outline",
                        size: "sm",
                        disabled: state.busy || state.repoInput.trim().length === 0,
                        attrs: { "data-testid": "app-env-add-repo-btn" },
                        onClick: handlers.onAddRepo(),
                        children: "Add"
                      })
                    ),
                    state.draftRepos.length > 0
                      ? h.div.class("flex flex-wrap gap-1.5 pt-1").children(
                          ...state.draftRepos.map((repo) =>
                            h.span
                              .key(`draft-repo-${repo.slug}`)
                              .class(
                                "inline-flex items-center gap-1 rounded-full border border-subtle bg-surface-secondary px-2 py-0.5 text-xs font-mono text-primary"
                              )
                              .children(
                                h.span(repo.ref ? `${repo.slug}@${repo.ref}` : repo.slug),
                                Button(h, {
                                  color: "secondary",
                                  variant: "ghost",
                                  size: "2xs",
                                  uniform: true,
                                  attrs: {
                                    "aria-label": `Remove ${repo.slug}`,
                                    "data-testid": `app-env-remove-repo-${repo.slug}`
                                  },
                                  onClick: handlers.onRemoveRepo(repo.slug),
                                  children: Icon(h, { name: "x", size: 11 })
                                })
                              )
                          )
                        )
                      : null,
                    state.cachedRepos.length > 0
                      ? h.div.class("flex flex-wrap items-center gap-1.5 pt-1").children(
                          h.span.class("text-xs text-tertiary").children("Cached:"),
                          ...state.cachedRepos
                            .filter((slug) => !state.draftRepos.some((r) => r.slug === slug))
                            .slice(0, 6)
                            .map((slug) =>
                              Button(h, {
                                key: `cached-repo-${slug}`,
                                color: "secondary",
                                variant: "ghost",
                                size: "2xs",
                                attrs: { "data-testid": `app-env-quick-repo-${slug}` },
                                onClick: handlers.onQuickAddRepo(slug),
                                children: `+ ${slug}`
                              })
                            )
                        )
                      : null
                  ),
                  h.div.class("flex flex-col gap-1").children(
                    h.label
                      .class("text-xs font-medium text-secondary")
                      .children("Setup Script (optional)"),
                    Textarea(h, {
                      value: state.draftSetup,
                      placeholder: "e.g. pnpm install",
                      rows: 2,
                      variant: "outline",
                      attrs: {
                        "aria-label": "Environment setup command",
                        "data-testid": "app-env-setup-input"
                      },
                      onInput: handlers.onChangeSetup
                    })
                  ),
                  h.div.class("flex items-center justify-end gap-2 pt-1").children(
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "sm",
                      disabled: state.busy,
                      onClick: handlers.onCancelForm(),
                      children: "Cancel"
                    }),
                    Button(h, {
                      color: "primary",
                      variant: "solid",
                      size: "sm",
                      disabled: state.busy || state.draftName.trim().length === 0,
                      attrs: { "data-testid": "app-env-save-btn" },
                      onClick: handlers.onSaveEnvironment(),
                      children: state.busy ? "Saving…" : "Save Environment"
                    })
                  )
                )
              )
          : null,

        // Tabs: Cloud Sandboxes | Connected Machines
        Tabs(h, {
          key: "app-env-tabs",
          value: state.activeTab,
          testId: "app-env-tabs",
          onSelect: (value) =>
            handlers.onSelectTab(value === "machines" ? "machines" : "sandboxes"),
          tabs: [
            {
              value: "sandboxes",
              label: "Cloud Sandboxes",
              icon: "git-branch",
              badge: scopedEnvs.length,
              panel: () =>
                h.div
                  .key("app-env-sandboxes-list")
                  .class("flex flex-col gap-2.5 pt-3")
                  .attrs({ "data-testid": "app-env-sandboxes-list" })
                  .children(
                    ...scopedEnvs.map((env) => {
                      const isSelected =
                        state.activeTargetKind === "cloud" && state.activeEnvId === env.id
                      const teamLabel = env.teamId
                        ? (teams.find((t) => t.id === env.teamId)?.name ?? "Team")
                        : null
                      return Item(h, {
                        variant: "outline",
                        attrs: {
                          "data-testid": `app-env-item-${env.id}`,
                          "data-selected": isSelected ? "true" : "false"
                        }
                      })
                        .key(`app-env-${env.id}`)
                        .children(
                          ItemContent(h, [
                            h.div.class("flex flex-wrap items-center gap-1.5").children(
                              ItemTitle(h, env.name),
                              isSelected
                                ? Badge(h, {
                                    color: "info",
                                    variant: "soft",
                                    size: "sm",
                                    pill: true,
                                    children: "Active"
                                  })
                                : null,
                              env.builtIn
                                ? Badge(h, {
                                    color: "secondary",
                                    variant: "soft",
                                    size: "sm",
                                    pill: true,
                                    children: "Built-in"
                                  })
                                : teamLabel !== null
                                  ? Badge(h, {
                                      color: "info",
                                      variant: "soft",
                                      size: "sm",
                                      pill: true,
                                      children: teamLabel
                                    })
                                  : null
                            ),
                            ItemDescription(
                              h,
                              env.repos.length > 0
                                ? env.repos
                                    .map((r) => (r.ref ? `${r.slug}@${r.ref}` : r.slug))
                                    .join(" · ")
                                : env.description || `Image: ${env.image}`
                            ),
                            env.setupCommand.trim().length > 0
                              ? h.div
                                  .class("font-mono text-xs text-tertiary truncate pt-0.5")
                                  .children(`$ ${env.setupCommand.trim()}`)
                              : null
                          ]),
                          ItemActions(h, [
                            !isSelected
                              ? Button(h, {
                                  color: "primary",
                                  variant: "soft",
                                  size: "xs",
                                  disabled: state.busy,
                                  attrs: { "data-testid": `app-env-select-${env.id}` },
                                  onClick: handlers.onSelectEnvironment(env.id),
                                  children: "Select"
                                })
                              : null,
                            !env.builtIn
                              ? Button(h, {
                                  color: "secondary",
                                  variant: "outline",
                                  size: "xs",
                                  disabled: state.busy,
                                  attrs: { "data-testid": `app-env-edit-${env.id}` },
                                  onClick: handlers.onStartEdit(env.id),
                                  children: "Edit"
                                })
                              : null,
                            !env.builtIn
                              ? Button(h, {
                                  color: "danger",
                                  variant: "ghost",
                                  size: "xs",
                                  disabled: state.busy,
                                  attrs: { "data-testid": `app-env-delete-${env.id}` },
                                  onClick: handlers.onDeleteEnvironment(env.id),
                                  children: "Delete"
                                })
                              : null
                          ])
                        )
                    })
                  )
            },
            {
              value: "machines",
              label: "Machines",
              icon: "laptop",
              badge: onlineHostCount > 0 ? onlineHostCount : state.hosts.length,
              panel: () =>
                h.div
                  .key("app-env-machines-list")
                  .class("flex flex-col gap-3 pt-3")
                  .attrs({ "data-testid": "app-env-machines-list" })
                  .children(
                    // Connect a new machine card
                    h.section
                      .key("app-env-connect-machine")
                      .class("oa-app-local-card")
                      .attrs({ "data-testid": "app-env-connect-machine" })
                      .children(
                        h.div.class("oa-app-local-header").children(
                          h.div.class("flex flex-col gap-0.5 min-w-0").children(
                            h.h3
                              .class("text-sm font-semibold text-primary")
                              .children("Connect a Desktop Machine"),
                            h.p
                              .class("text-xs text-secondary")
                              .children(
                                "Run this one-line bridge on your Mac or Linux workstation to execute coding turns remotely from iOS or Web."
                              )
                          ),
                          Button(h, {
                            color: "primary",
                            variant: "solid",
                            size: "xs",
                            disabled: state.mintingToken,
                            attrs: { "data-testid": "app-env-mint-token-btn" },
                            onClick: handlers.onMintConnectCommand(),
                            children: state.mintingToken ? "Generating…" : "Generate Command"
                          })
                        ),
                        state.connectCommand !== null
                          ? h.div.class("flex flex-col gap-2 pt-1").children(
                              h.pre
                                .class(
                                  "rounded-md border border-subtle bg-surface p-2.5 text-xs font-mono text-primary overflow-x-auto whitespace-pre-wrap break-all"
                                )
                                .attrs({ "data-testid": "app-env-connect-cmd" })
                                .children(state.connectCommand),
                              h.div.class("flex justify-end").children(
                                CopyButton(h, {
                                  key: "app-env-copy-cmd",
                                  props: {
                                    copyValue: state.connectCommand,
                                    label: "Copy Command",
                                    copiedLabel: "Copied",
                                    size: "xs",
                                    variant: "outline",
                                    color: "secondary",
                                    testId: "app-env-copy-cmd-btn"
                                  }
                                })
                              )
                            )
                          : null
                      ),

                    // Enrolled machines list
                    state.loading && state.hosts.length === 0
                      ? h.div
                          .class("flex items-center justify-center gap-2 py-6 text-xs text-tertiary")
                          .children(
                            LoadingIndicator(h, { size: 14, label: "Loading machines" }),
                            h.span("Loading connected machines…")
                          )
                      : state.hosts.length === 0
                        ? EmptyMessage(h, {
                            icon: "laptop",
                            title: "No connected machines",
                            description:
                              "Generate a connect command above and run it on your Mac or Linux workstation to appear here."
                          })
                        : h.div.class("flex flex-col gap-2.5").children(
                            ...state.hosts.map((host) => {
                              const isActiveHost =
                                state.activeTargetKind === "desktop" &&
                                state.activeDesktopHostId === host.id
                              const metaParts = [
                                [host.platform, host.arch].filter(Boolean).join("/"),
                                host.workspaceRoots.length > 0
                                  ? `${host.workspaceRoots.length} workspace${host.workspaceRoots.length === 1 ? "" : "s"}`
                                  : null,
                                host.activeGrantsCount > 0
                                  ? `${host.activeGrantsCount} grant${host.activeGrantsCount === 1 ? "" : "s"}`
                                  : null
                              ].filter((v): v is string => Boolean(v))
                              return Item(h, {
                                variant: "outline",
                                attrs: {
                                  "data-testid": `app-host-item-${host.id}`,
                                  "data-online": host.online ? "true" : "false"
                                }
                              })
                                .key(`app-host-${host.id}`)
                                .children(
                                  ItemContent(h, [
                                    h.div.class("flex flex-wrap items-center gap-1.5").children(
                                      ItemTitle(h, host.label),
                                      Badge(h, {
                                        color: host.online ? "success" : "secondary",
                                        variant: "soft",
                                        size: "sm",
                                        pill: true,
                                        children: host.online ? "Online" : "Offline"
                                      }),
                                      isActiveHost
                                        ? Badge(h, {
                                            color: "info",
                                            variant: "soft",
                                            size: "sm",
                                            pill: true,
                                            children: "Selected"
                                          })
                                        : null
                                    ),
                                    ItemDescription(
                                      h,
                                      metaParts.length > 0
                                        ? metaParts.join(" · ")
                                        : host.hostname || host.id
                                    ),
                                    host.workspaceRoots.length > 0
                                      ? h.div
                                          .class("font-mono text-xs text-tertiary truncate pt-0.5")
                                          .children(host.workspaceRoots[0] ?? "")
                                      : null
                                  ]),
                                  ItemActions(h, [
                                    host.swarmSummary !== undefined && handlers.onOpenHostSwarm
                                      ? Button(h, {
                                          color: "secondary",
                                          variant: "outline",
                                          size: "xs",
                                          attrs: { "data-testid": `app-host-swarm-${host.id}` },
                                          onClick: handlers.onOpenHostSwarm(host.id),
                                          children: [
                                            Icon(h, { name: "globe", size: 11 }),
                                            h.span("View Swarm")
                                          ]
                                        })
                                      : null,
                                    host.online && !isActiveHost
                                      ? Button(h, {
                                          color: "primary",
                                          variant: "soft",
                                          size: "xs",
                                          disabled: state.busy,
                                          attrs: { "data-testid": `app-host-select-${host.id}` },
                                          onClick: handlers.onSelectDesktopHost(host.id),
                                          children: "Use Machine"
                                        })
                                      : null,
                                    Button(h, {
                                      color: "danger",
                                      variant: "ghost",
                                      size: "xs",
                                      disabled: state.busy,
                                      attrs: { "data-testid": `app-host-revoke-${host.id}` },
                                      onClick: handlers.onRevokeHost(host.id),
                                      children: "Revoke"
                                    })
                                  ])
                                )
                            })
                          )
                  )
            }
          ]
        })
      )
    )
}
