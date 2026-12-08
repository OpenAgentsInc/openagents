/**
 * The app's projects list pane and project form. The desktop and mobile app
 * draws them from plain state and callbacks.
 */
import { Html } from "effect/ui/html"
import { Icon } from "@openagentsinc/ui/icons"
import { Advanced, RingGlyph, Row, RowList, type UiSlot } from "@openagentsinc/ui"
import { type ProjectRowItem, ProjectRows } from "@openagentsinc/ui/workbench"
import { Alert, Button, EmptyMessage, Input, Select, Switch, Textarea } from "@openagentsinc/ui/primitives"
import { AppProjectItem, AppProjectWorkspaceData } from "./appProjectData.ts"

/** What the app panes read. The app's teams and projects state satisfies it. */
export interface AppProjectsPaneState {
  readonly loading: boolean
  readonly busy: boolean
  readonly error: string | null
  readonly notice: string | null
  readonly activeTeamId: string | null
  readonly activeProjectId: string | null
  readonly teams: ReadonlyArray<{ readonly id: string; readonly name: string }>
  readonly projects: ReadonlyArray<AppProjectItem>
  readonly cachedRepos: ReadonlyArray<string>
  readonly projectSearch: string
  readonly showArchivedProjects: boolean
  readonly projectFormMode: "none" | "create" | "edit"
  readonly projectDraftName: string
  readonly projectDraftGoal: string
  readonly projectDraftDescription: string
  readonly projectDraftInstructions: string
  readonly projectDraftRepos: ReadonlyArray<string>
  readonly projectRepoInput: string
  readonly projectDraftVisibility: string
  readonly projectDraftPinned: boolean
  readonly projectAdvancedOpen: boolean
  readonly workspaceTab: "coordinator" | "threads" | "settings"
  readonly workspaceLoading: boolean
  readonly workspace: AppProjectWorkspaceData | null
  readonly coordinatorDraft: string
  readonly coordinatorReply: string | null
  readonly threadDraftTitle: string
  readonly threadDraftPrompt: string
  readonly threadFormOpen: boolean
}

export interface AppProjectFormCallbacks<Msg> {
  readonly onChangeName: (value: string) => Msg
  readonly onChangeGoal: (value: string) => Msg
  readonly onChangeDescription: (value: string) => Msg
  readonly onChangeInstructions: (value: string) => Msg
  readonly onChangeRepoInput: (value: string) => Msg
  readonly onAddRepo: () => Msg
  readonly onQuickAddRepo: (slug: string) => Msg
  readonly onRemoveRepo: (slug: string) => Msg
  readonly onChangeVisibility: (value: string) => Msg
  readonly onTogglePinned: (checked: boolean) => Msg
  readonly onToggleAdvanced: (open: boolean) => Msg
  readonly onSaveProject: () => Msg
  readonly onCancelProjectForm: () => Msg
}

export interface AppProjectsCallbacks<Msg> extends AppProjectFormCallbacks<Msg> {
  readonly onRefresh: () => Msg
  readonly onOpenTeams: () => Msg
  readonly onSearchChange: (value: string) => Msg
  readonly onToggleShowArchived: (checked: boolean) => Msg
  readonly onOpenProject: (projectId: string) => Msg
  readonly onStartNewProject: () => Msg
  readonly onStartEditProject: (projectId: string) => Msg
  readonly onToggleArchiveProject: (projectId: string, archived: boolean) => Msg
  readonly onDeleteProject: (projectId: string) => Msg
}

const appField = <Msg>(h: Html.H<Msg>, label: string, control: UiSlot<Msg>) =>
  h.label.class("flex flex-col gap-1.5").children(
    h.span.class("text-xs text-secondary").children(label),
    control
  )

export const appAlerts = <Msg>(h: Html.H<Msg>, state: AppProjectsPaneState) => [
  state.error ? Alert(h, { color: "danger", variant: "soft", description: state.error }) : null,
  state.notice ? Alert(h, { color: "success", variant: "soft", description: state.notice }) : null
]

export const renderAppProjectForm = <Msg>(
  h: Html.H<Msg>,
  state: AppProjectsPaneState,
  cb: AppProjectFormCallbacks<Msg>,
  opts: { readonly submitLabel: string; readonly showCancel: boolean }
) => {
  const quickRepos = state.cachedRepos
    .filter((r) => !state.projectDraftRepos.includes(r))
    .slice(0, 6)
  return h.div
    .class("flex flex-col gap-4")
    .attrs({ "data-testid": "app-project-form" })
    .children(
      appField(
        h,
        "Name",
        Input(h, {
          value: state.projectDraftName,
          placeholder: "Core product",
          size: "sm",
          ariaLabel: "Project name",
          testId: "app-project-name-input",
          onInput: (v) => cb.onChangeName(v)
        })
      ),
      appField(
        h,
        "Goal",
        Input(h, {
          value: state.projectDraftGoal,
          placeholder: "What should this build?",
          size: "sm",
          ariaLabel: "Project goal",
          testId: "app-project-goal-input",
          onInput: (v) => cb.onChangeGoal(v)
        })
      ),
      h.div.class("flex flex-col gap-1.5").children(
        h.span.class("text-xs text-secondary").children("Repos"),
        state.projectDraftRepos.length > 0
          ? RowList(h, {
            label: "Linked repos",
            children: state.projectDraftRepos.map((repo) =>
              Row(h, {
                key: `repo-${repo}`,
                ring: { state: "idle", label: "Linked" },
                label: repo,
                control: Button(h, {
                  size: "2xs",
                  variant: "ghost",
                  color: "secondary",
                  uniform: true,
                  attrs: { "aria-label": `Remove ${repo}` },
                  onClick: cb.onRemoveRepo(repo),
                  children: Icon(h, { name: "x", size: 14 })
                })
              })
            )
          })
          : null,
        h.div.class("flex items-center gap-2").children(
          h.div.class("flex-1").children(
            Input(h, {
              value: state.projectRepoInput,
              placeholder: "owner/repo",
              size: "sm",
              ariaLabel: "Add repository",
              testId: "app-project-repo-input",
              onInput: (v) => cb.onChangeRepoInput(v),
              onKeyDown: (ev) => (ev.key === "Enter" ? cb.onAddRepo() : undefined)
            })
          ),
          Button(h, {
            size: "sm",
            variant: "outline",
            color: "secondary",
            disabled: state.projectRepoInput.trim().length === 0,
            attrs: { "data-testid": "app-project-add-repo-btn" },
            onClick: cb.onAddRepo(),
            children: [Icon(h, { name: "plus", size: 14 }), h.span("Add")]
          })
        ),
        quickRepos.length > 0
          ? h.div.class("flex flex-wrap items-center gap-1.5").children(
            ...quickRepos.map((slug) =>
              Button(h, {
                key: `quick-repo-${slug}`,
                size: "2xs",
                variant: "ghost",
                color: "secondary",
                attrs: { "data-testid": `app-project-quick-repo-${slug}` },
                onClick: cb.onQuickAddRepo(slug),
                children: [Icon(h, { name: "plus", size: 14 }), h.span(slug)]
              })
            )
          )
          : null
      ),
      Advanced(h, {
        key: "app-project-form-advanced",
        open: state.projectAdvancedOpen,
        testId: "app-project-form-advanced",
        onOpenChange: (open) => cb.onToggleAdvanced(open),
        children: h.div.class("flex flex-col gap-4 pt-3").children(
          appField(
            h,
            "Summary",
            Input(h, {
              value: state.projectDraftDescription,
              placeholder: "One line",
              size: "sm",
              ariaLabel: "Project description",
              onInput: (v) => cb.onChangeDescription(v)
            })
          ),
          appField(
            h,
            "Instructions",
            Textarea(h, {
              value: state.projectDraftInstructions,
              placeholder: "Rules for every agent",
              rows: 3,
              size: "sm",
              attrs: { "aria-label": "Project instructions" },
              onInput: (v) => cb.onChangeInstructions(v)
            })
          ),
          h.div.class("flex flex-wrap items-center gap-3").children(
            Select(h, {
              key: "app-project-visibility-select",
              props: {
                value: state.projectDraftVisibility,
                items: [
                  { value: "team", label: "Team" },
                  { value: "private", label: "Private" },
                  { value: "public", label: "Public" }
                ],
                size: "xs",
                variant: "outline",
                ariaLabel: "Project visibility"
              },
              onEmit: {
                Picked: ({ value }) => cb.onChangeVisibility(value)
              }
            }),
            Switch(h, {
              checked: state.projectDraftPinned,
              label: "Pin to top",
              onCheckedChange: (checked) => cb.onTogglePinned(checked)
            })
          )
        )
      }),
      h.div.class("flex items-center justify-end gap-2 pt-1").children(
        opts.showCancel
          ? Button(h, {
            size: "sm",
            variant: "ghost",
            color: "secondary",
            onClick: cb.onCancelProjectForm(),
            children: "Cancel"
          })
          : null,
        Button(h, {
          size: "sm",
          variant: "solid",
          color: "primary",
          loading: state.busy,
          disabled: state.busy || state.projectDraftName.trim().length === 0,
          attrs: { "data-testid": "app-project-save-btn" },
          onClick: cb.onSaveProject(),
          children: opts.submitLabel
        })
      )
    )
}

export const renderAppProjectsPane = <Msg>(
  h: Html.H<Msg>,
  state: AppProjectsPaneState,
  cb: AppProjectsCallbacks<Msg>
) => {
  const activeTeam = state.activeTeamId
    ? state.teams.find((t) => t.id === state.activeTeamId) ?? null
    : null
  const editing = state.projectFormMode !== "none"
  const needle = state.projectSearch.trim().toLowerCase()
  const filtered = state.projects
    .filter((p) => (state.showArchivedProjects ? true : !p.archived))
    .filter((p) => {
      if (!needle) return true
      return (
        p.name.toLowerCase().includes(needle) ||
        p.goal.toLowerCase().includes(needle) ||
        p.description.toLowerCase().includes(needle) ||
        p.repos.some((r) => r.toLowerCase().includes(needle))
      )
    })
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return b.updatedAtMs - a.updatedAtMs
    })
  const items: ReadonlyArray<ProjectRowItem> = filtered.map((project) => ({
    id: project.id,
    name: project.name,
    current: project.id === state.activeProjectId,
    paused: false,
    archived: project.archived,
    repos: project.repos,
    publicHref: null
  }))

  return h.div
    .key("app-projects-view")
    .class("oa-app-settings overflow-y-auto")
    .attrs({ "data-testid": "app-projects-view" })
    .children(
      h.div.class("oa-app-settings-inner flex flex-col gap-4").children(
        h.div.class("flex min-h-9 items-center justify-between gap-3").children(
          h.div.class("flex min-w-0 items-center gap-2").children(
            editing
              ? Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                attrs: { "aria-label": "Back to projects" },
                onClick: cb.onCancelProjectForm(),
                children: Icon(h, { name: "arrow-left", size: 14 })
              })
              : null,
            // The window header names the pane. Only a form names itself here.
            editing
              ? h.h2.class("text-ui font-medium text-primary").children(
                state.projectFormMode === "create" ? "New project" : "Edit project"
              )
              : null,
            editing
              ? null
              : Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                attrs: { "aria-label": "Switch team" },
                onClick: cb.onOpenTeams(),
                children: activeTeam ? activeTeam.name : "Personal"
              })
          ),
          editing
            ? null
            : h.div.class("flex items-center gap-1").children(
              Button(h, {
                size: "sm",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                disabled: state.loading || state.busy,
                attrs: { "aria-label": "Refresh" },
                onClick: cb.onRefresh(),
                children: Icon(h, { name: "refresh", size: 14 })
              }),
              // ui-allow-no-spinner: opens the inline new-project form rather than submitting
              Button(h, {
                size: "sm",
                variant: "solid",
                color: "primary",
                disabled: state.busy,
                attrs: { "data-testid": "app-projects-new-btn" },
                onClick: cb.onStartNewProject(),
                children: [Icon(h, { name: "plus", size: 14 }), h.span("New")]
              })
            )
        ),

        ...appAlerts(h, state),

        editing
          ? renderAppProjectForm(h, state, cb, {
            submitLabel: state.projectFormMode === "create" ? "Create" : "Save",
            showCancel: true
          })
          : h.div.class("flex flex-col gap-4").children(
            h.div.class("flex flex-wrap items-center gap-2").children(
              h.div.class("min-w-40 flex-1").children(
                Input(h, {
                  value: state.projectSearch,
                  placeholder: "Search",
                  size: "xs",
                  startAdornment: Icon(h, { name: "search", size: 14 }),
                  ariaLabel: "Search projects",
                  testId: "app-projects-search-input",
                  onInput: (v) => cb.onSearchChange(v)
                })
              ),
              Switch(h, {
                checked: state.showArchivedProjects,
                label: "Archived",
                onCheckedChange: (checked) => cb.onToggleShowArchived(checked)
              })
            ),
            state.loading && items.length === 0
              ? h.div
                .class("flex items-center justify-center py-12")
                .children(RingGlyph(h, { state: "working", size: 14, label: "Loading projects" }))
              : items.length === 0
              ? EmptyMessage(h, { title: needle ? "No matches" : "No projects" })
              : ProjectRows(h, {
                items,
                testIdPrefix: "app-project-row",
                busy: state.busy,
                onOpen: (projectId) => cb.onOpenProject(projectId),
                onPick: (projectId, action) =>
                  action === "edit"
                    ? cb.onStartEditProject(projectId)
                    : action === "delete"
                    ? cb.onDeleteProject(projectId)
                    : action === "archive" || action === "restore"
                    ? cb.onToggleArchiveProject(projectId, action === "archive")
                    : undefined
              })
          )
      )
    )
}
