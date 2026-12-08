import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import {
  EnvironmentRepo,
  filterEnvironmentsForContext,
  parseRepoSpec,
  repoDirName,
  SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import { ProviderAccountPublic } from "@openagentsinc/shared/provider-accounts.ts"
import {
  ProjectRecord,
  ProjectVisibility,
  ProjectWorkspaceBundle,
  TeamSummary
} from "@openagentsinc/shared/teams-projects.ts"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Button,
  Dialog,
  Input,
  Select,
  Switch,
  Textarea
} from "@openagentsinc/ui/primitives"
import {
  SettingsNote,
  SettingsRow,
  SettingsSection
} from "@openagentsinc/ui/workbench"
import {
  ArchiveProjectCommand,
  CommandAck,
  DeleteProjectCommand,
  SaveProjectAck,
  SaveProjectCommand
} from "../commands/SessionCommands.ts"

export const ProjectSettingsModalProps = Schema.Struct({
  open: Schema.Boolean,
  workspace: ProjectWorkspaceBundle,
  environments: Schema.Array(SandboxEnvironment),
  teams: Schema.optional(Schema.Array(TeamSummary)),
  providerAccounts: Schema.optional(Schema.Array(ProviderAccountPublic)),
  cachedRepos: Schema.Array(Schema.String)
})
export type ProjectSettingsModalProps = typeof ProjectSettingsModalProps.Type

export const ProjectSettingsModalModel = Schema.Struct({
  seededProjectId: Schema.String,
  seededUpdatedMs: Schema.Number,
  draftName: Schema.String,
  draftInstructions: Schema.String,
  draftVisibility: ProjectVisibility,
  draftPaused: Schema.Boolean,
  draftEnvId: Schema.String,
  draftRepos: Schema.Array(EnvironmentRepo),
  repoInput: Schema.String,
  saving: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})
export type ProjectSettingsModalModel = typeof ProjectSettingsModalModel.Type

export const ProjectSettingsModalMessage = UiSchema.TaggedEnum({
  Closed: {},
  UpdatedName: { value: Schema.String },
  UpdatedInstructions: { value: Schema.String },
  UpdatedVisibility: { value: Schema.String },
  ToggledPaused: { checked: Schema.Boolean },
  UpdatedEnvId: { value: Schema.String },
  UpdatedRepoInput: { value: Schema.String },
  AddedRepo: {},
  QuickAddedRepo: { slug: Schema.String },
  RemovedRepo: { slug: Schema.String },
  ClickedSave: {},
  SettledSave: { result: SaveProjectAck },
  ClickedArchive: {},
  ClickedDelete: {},
  SettledArchive: { result: SaveProjectAck },
  SettledDelete: { result: CommandAck }
})
export type ProjectSettingsModalMessage = typeof ProjectSettingsModalMessage.Type

export const ProjectSettingsModalEmit = UiSchema.TaggedEnum({
  Closed: {},
  SavedWorkspace: {},
  DeletedProject: {}
})
export type ProjectSettingsModalEmit = typeof ProjectSettingsModalEmit.Type

const VISIBILITY_ITEMS: ReadonlyArray<{ readonly value: ProjectVisibility; readonly label: string }> = [
  { value: "private", label: "Only you" },
  { value: "team", label: "Team" },
  { value: "public", label: "Anyone with link" }
]

const seedModel = (p: ProjectRecord): ProjectSettingsModalModel => ({
  seededProjectId: p.id,
  seededUpdatedMs: p.updatedAtMs,
  draftName: p.name,
  draftInstructions: p.instructions || p.goal || "",
  draftVisibility: p.visibility ?? (p.teamId ? "team" : "private"),
  draftPaused: p.paused === true,
  draftEnvId: p.defaultEnvironmentId ?? "__default__",
  draftRepos: [...p.repos],
  repoInput: "",
  saving: false,
  error: null,
  notice: null
})

export const ProjectSettingsModal = Html.component({
  name: "ProjectSettingsModal",
  props: ProjectSettingsModalProps,
  model: ProjectSettingsModalModel,
  message: ProjectSettingsModalMessage,
  events: ProjectSettingsModalEmit
}).make({
  init: ($) => seedModel($.props.workspace.project),
  update: {
    Closed: ($) => $.emit(ProjectSettingsModalEmit.Closed()),
    UpdatedName: ($, { value }) => $.evolve({ draftName: value, error: null, notice: null }),
    UpdatedInstructions: ($, { value }) =>
      $.evolve({ draftInstructions: value, error: null, notice: null }),
    UpdatedVisibility: ($, { value }) =>
      value === "private" || value === "team" || value === "public"
        ? $.evolve({ draftVisibility: value, notice: null })
        : $.model,
    ToggledPaused: ($, { checked }) => $.evolve({ draftPaused: checked, notice: null }),
    UpdatedEnvId: ($, { value }) => $.evolve({ draftEnvId: value, notice: null }),
    UpdatedRepoInput: ($, { value }) => $.evolve({ repoInput: value, error: null }),
    AddedRepo: ($) => {
      const parsed = parseRepoSpec($.model.repoInput)
      if (!parsed) {
        return $.evolve({ error: "Enter a GitHub repository in owner/repo format." })
      }
      if ($.model.draftRepos.some((r) => r.slug.toLowerCase() === parsed.slug.toLowerCase())) {
        return $.evolve({ repoInput: "", error: null })
      }
      return $.evolve({
        draftRepos: [
          ...$.model.draftRepos,
          { slug: parsed.slug, ref: parsed.ref, dir: repoDirName(parsed) }
        ],
        repoInput: "",
        error: null
      })
    },
    QuickAddedRepo: ($, { slug }) => {
      const parsed = parseRepoSpec(slug)
      if (!parsed) return $.model
      if ($.model.draftRepos.some((r) => r.slug.toLowerCase() === parsed.slug.toLowerCase())) {
        return $.model
      }
      return $.evolve({
        draftRepos: [
          ...$.model.draftRepos,
          { slug: parsed.slug, ref: parsed.ref, dir: repoDirName(parsed) }
        ],
        error: null
      })
    },
    RemovedRepo: ($, { slug }) =>
      $.evolve({
        draftRepos: $.model.draftRepos.filter((r) => r.slug !== slug)
      }),
    ClickedSave: ($) => {
      const p = $.props.workspace.project
      const name = $.model.draftName.trim()
      if (name.length === 0) {
        return $.evolve({ error: "Project name is required." })
      }
      return $.evolve({ saving: true, error: null, notice: null }).run(
        Command.map(
          SaveProjectCommand.make({
            id: p.id,
            ...(p.teamId ? { teamId: p.teamId } : {}),
            name,
            icon: p.icon || "folder",
            instructions: $.model.draftInstructions,
            githubRepo: $.model.draftRepos[0]?.slug ?? "",
            repos: [...$.model.draftRepos],
            defaultEnvironmentId:
              $.model.draftEnvId !== "__default__" ? $.model.draftEnvId : null,
            visibility: $.model.draftVisibility,
            paused: $.model.draftPaused
          }),
          (result) => ProjectSettingsModalMessage.SettledSave({ result })
        )
      )
    },
    SettledSave: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ saving: false, error: result.message })
        : $.evolve({ saving: false, error: null, notice: "Saved" }).emit(
            ProjectSettingsModalEmit.SavedWorkspace()
          ),
    ClickedArchive: ($) => {
      const p = $.props.workspace.project
      return $.evolve({ saving: true, error: null }).run(
        Command.map(
          ArchiveProjectCommand.make({ id: p.id, archived: !p.archived }),
          (result) => ProjectSettingsModalMessage.SettledArchive({ result })
        )
      )
    },
    SettledArchive: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ saving: false, error: result.message })
        : $.evolve({ saving: false, notice: "Updated" }).emit(
            ProjectSettingsModalEmit.SavedWorkspace()
          ),
    ClickedDelete: ($) =>
      $.evolve({ saving: true, error: null }).run(
        Command.map(
          DeleteProjectCommand.make({ id: $.props.workspace.project.id }),
          (result) => ProjectSettingsModalMessage.SettledDelete({ result })
        )
      ),
    SettledDelete: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ saving: false, error: result.message })
        : $.evolve({ saving: false }).emit(ProjectSettingsModalEmit.DeletedProject())
  },
  view: (h, model) => {
    const props = h.props
    const project = props.workspace.project
    const scopedEnvs = filterEnvironmentsForContext({
      environments: props.environments,
      activeTeamId: project.teamId,
      teams: props.teams,
      includeEnvId: project.defaultEnvironmentId
    })
    const envItems = [
      { value: "__default__", label: "Default" },
      ...scopedEnvs.map((e) => ({ value: e.id, label: e.name }))
    ]
    const quickRepos = props.cachedRepos
      .filter((s) => !model.draftRepos.some((r) => r.slug.toLowerCase() === s.toLowerCase()))
      .slice(0, 6)

    return Dialog(h, {
      key: `project-settings-modal-${project.id}`,
      open: props.open,
      title: "Project settings",
      size: "md",
      testId: "project-settings-modal",
      onClose: ProjectSettingsModalMessage.Closed(),
      children: h.div.class("flex flex-col gap-5 p-4").children(
        model.error ? SettingsNote(h, { text: model.error, tone: "alert" }) : null,
        model.notice ? SettingsNote(h, { text: model.notice, tone: "muted" }) : null,

        SettingsSection(h, {
          title: "General",
          rows: [
            SettingsRow(h, {
              label: "Name",
              control: Input(h, {
                value: model.draftName,
                size: "sm",
                ariaLabel: "Project name",
                testId: "project-settings-name",
                onInput: (value) => ProjectSettingsModalMessage.UpdatedName({ value })
              })
            }),
            SettingsRow(h, {
              label: "Visibility",
              control: Select(h, {
                key: `proj-vis-${project.id}`,
                props: {
                  value: model.draftVisibility,
                  items: [...VISIBILITY_ITEMS],
                  size: "sm",
                  ariaLabel: "Project visibility",
                  testId: "project-settings-visibility"
                },
                onEmit: {
                  Picked: ({ value }) => ProjectSettingsModalMessage.UpdatedVisibility({ value })
                }
              })
            }),
            SettingsRow(h, {
              label: "Paused",
              control: Switch(h, {
                checked: model.draftPaused,
                label: "Pause scheduled tasks",
                testId: "project-settings-paused",
                onCheckedChange: (checked) => ProjectSettingsModalMessage.ToggledPaused({ checked })
              })
            })
          ]
        }),

        h.div.class("flex flex-col gap-1.5").children(
          h.span.class("text-xs font-medium text-secondary").children("Instructions"),
          Textarea(h, {
            value: model.draftInstructions,
            placeholder: "Project context and rules…",
            rows: 5,
            size: "sm",
            attrs: {
              "aria-label": "Project instructions",
              "data-testid": "project-settings-instructions"
            },
            onInput: (value) => ProjectSettingsModalMessage.UpdatedInstructions({ value })
          })
        ),

        SettingsSection(h, {
          title: "Repositories",
          rows: [
            SettingsRow(h, {
              label: "Environment",
              control: Select(h, {
                key: `proj-env-${project.id}`,
                props: {
                  value: model.draftEnvId,
                  items: envItems,
                  size: "sm",
                  ariaLabel: "Default environment",
                  testId: "project-settings-env"
                },
                onEmit: {
                  Picked: ({ value }) => ProjectSettingsModalMessage.UpdatedEnvId({ value })
                }
              })
            }),
            h.div.class("flex flex-col gap-2 pt-1").children(
              model.draftRepos.length > 0
                ? h.div.class("flex flex-wrap gap-1.5").children(
                    ...model.draftRepos.map((r) =>
                      Button(h, {
                        key: r.slug,
                        color: "secondary",
                        variant: "outline",
                        size: "2xs",
                        onClick: ProjectSettingsModalMessage.RemovedRepo({ slug: r.slug }),
                        children: [h.span(r.slug), Icon(h, { name: "x", size: 14 })]
                      })
                    )
                  )
                : null,
              h.div.class("flex items-center gap-2").children(
                h.div.class("flex-1").children(
                  Input(h, {
                    value: model.repoInput,
                    placeholder: "owner/repo",
                    size: "sm",
                    ariaLabel: "Add GitHub repository",
                    testId: "project-settings-repo-input",
                    onInput: (value) => ProjectSettingsModalMessage.UpdatedRepoInput({ value })
                  })
                ),
                Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "sm",
                  onClick: ProjectSettingsModalMessage.AddedRepo(),
                  children: "Add"
                })
              ),
              quickRepos.length > 0
                ? h.div.class("flex flex-wrap gap-1").children(
                    ...quickRepos.map((slug) =>
                      Button(h, {
                        key: `q-${slug}`,
                        color: "secondary",
                        variant: "ghost",
                        size: "2xs",
                        onClick: ProjectSettingsModalMessage.QuickAddedRepo({ slug }),
                        children: `+ ${slug}`
                      })
                    )
                  )
                : null
            )
          ]
        }),

        h.div
          .class("flex items-center justify-between gap-2 border-t border-subtle pt-3")
          .children(
            h.div.class("flex items-center gap-1.5").children(
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "sm",
                disabled: model.saving,
                attrs: { "data-testid": "project-settings-archive-btn" },
                onClick: ProjectSettingsModalMessage.ClickedArchive(),
                children: project.archived ? "Restore" : "Archive"
              }),
              Button(h, {
                color: "danger",
                variant: "outline",
                size: "sm",
                disabled: model.saving,
                loading: model.saving,
                attrs: { "data-testid": "project-settings-delete-btn" },
                onClick: ProjectSettingsModalMessage.ClickedDelete(),
                children: "Delete"
              })
            ),
            Button(h, {
              color: "primary",
              variant: "solid",
              size: "sm",
              loading: model.saving,
              attrs: { "data-testid": "project-settings-save-btn" },
              onClick: ProjectSettingsModalMessage.ClickedSave(),
              children: "Save"
            })
          )
      )
    })
  }
})
