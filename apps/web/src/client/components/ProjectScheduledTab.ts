// Firm reason: 6 (Focused Darklit view helper for the Project Workspace Scheduled tab so ProjectWorkspacePage stays compact and maintainable).
import type { Html } from "effect/ui/html"
import type { ProjectRoutine } from "@openagentsinc/shared/teams-projects.ts"
import { Button, Dialog, Input, Switch, Textarea } from "@openagentsinc/ui/primitives"
import { ProjectAutomationsInspector } from "./ProjectAutomationsInspector.ts"

export interface ProjectScheduledTabProps<Msg> {
  readonly projectId: string
  readonly routines: ReadonlyArray<ProjectRoutine>
  readonly newRoutineOpen: boolean
  readonly newRoutineName: string
  readonly newRoutineSchedule: string
  readonly newRoutinePrompt: string
  readonly onToggleForm: Msg
  readonly onUpdateName: (value: string) => Msg
  readonly onUpdateSchedule: (value: string) => Msg
  readonly onUpdatePrompt: (value: string) => Msg
  readonly onSubmitRoutine: Msg
  readonly onToggleRoutine: (routineId: string, enabled: boolean) => Msg
  readonly onRunRoutine: (routineId: string) => Msg
  readonly onDeleteRoutine: (routineId: string) => Msg
}

export const renderProjectScheduledTab = <Msg>(
  h: Html.H<Msg>,
  props: ProjectScheduledTabProps<Msg>
) =>
  h.div
    .attrs({ "data-testid": "project-scheduled-tab" })
    .class("oa-proj-pane-body px-3.5")
    .children(
      h.div.class("flex items-center justify-between gap-2").children(
        h.span
          .class("text-xs font-medium text-secondary")
          .children("Scheduled tasks"),
        Button(h, {
          color: "secondary",
          variant: "outline",
          size: "2xs",
          attrs: { "data-testid": "scheduled-new-btn" },
          onClick: props.onToggleForm,
          children: props.newRoutineOpen ? "Close" : "+ New"
        })
      ),

      props.newRoutineOpen
        ? h.div
            .class("flex flex-col gap-2 rounded-lg border border-subtle bg-surface-tertiary p-3")
            .children(
              Input(h, {
                value: props.newRoutineName,
                placeholder: "Task name",
                size: "xs",
                ariaLabel: "Scheduled task name",
                onInput: props.onUpdateName
              }),
              Input(h, {
                value: props.newRoutineSchedule,
                placeholder: "Every weekday at 9am",
                size: "xs",
                ariaLabel: "Schedule",
                onInput: props.onUpdateSchedule
              }),
              Textarea(h, {
                value: props.newRoutinePrompt,
                placeholder: "Scheduled prompt",
                rows: 3,
                size: "sm",
                attrs: { "aria-label": "Scheduled prompt" },
                onInput: props.onUpdatePrompt
              }),
              h.div.class("flex justify-end").children(
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "2xs",
                  onClick: props.onSubmitRoutine,
                  children: "Create"
                })
              )
            )
        : null,

      props.routines.length === 0
        ? h.p
            .class("py-6 text-center text-xs text-tertiary")
            .children("None yet.")
        : h.div.class("flex flex-col gap-2").children(
            ...props.routines.map((r) =>
              h.div
                .key(r.id)
                .attrs({ "data-testid": `routine-card-${r.id}` })
                .class("flex flex-col gap-2 rounded-lg border border-subtle bg-surface-tertiary p-3")
                .children(
                  h.div.class("flex items-center justify-between gap-2").children(
                    h.div.class("min-w-0 flex-1").children(
                      h.div
                        .class("truncate text-xs font-medium text-primary")
                        .children(r.name),
                      h.div
                        .class("text-xs text-tertiary")
                        .children(r.scheduleLabel)
                    ),
                    Switch(h, {
                      checked: r.enabled,
                      label: r.enabled ? "On" : "Off",
                      testId: `routine-toggle-${r.id}`,
                      onCheckedChange: (enabled) => props.onToggleRoutine(r.id, enabled)
                    })
                  ),
                  h.div.class("flex items-center gap-1.5").children(
                    Button(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "2xs",
                      attrs: { "data-testid": `routine-run-btn-${r.id}` },
                      onClick: props.onRunRoutine(r.id),
                      children: "Run now"
                    }),
                    Button(h, {
                      color: "danger",
                      variant: "ghost",
                      size: "2xs",
                      attrs: { "data-testid": `routine-delete-btn-${r.id}` },
                      onClick: props.onDeleteRoutine(r.id),
                      children: "Delete"
                    })
                  )
                )
            )
          ),

      ProjectAutomationsInspector(h, {
        key: `project-automations-${props.projectId}`,
        props: { projectId: props.projectId }
      })
    )

export const renderNewThreadDialog = <Msg>(
  h: Html.H<Msg>,
  props: {
    readonly projectId: string
    readonly open: boolean
    readonly title: string
    readonly prompt: string
    readonly onClose: Msg
    readonly onUpdateTitle: (value: string) => Msg
    readonly onUpdatePrompt: (value: string) => Msg
    readonly onSubmit: Msg
  }
) =>
  Dialog(h, {
    key: `new-thread-dialog-${props.projectId}`,
    open: props.open,
    title: "New thread",
    size: "sm",
    testId: "new-thread-sheet",
    onClose: props.onClose,
    children: h.div.class("flex flex-col gap-3 p-4").children(
      Input(h, {
        value: props.title,
        placeholder: "Title",
        size: "sm",
        ariaLabel: "Thread title",
        testId: "new-thread-title-input",
        onInput: props.onUpdateTitle
      }),
      Textarea(h, {
        value: props.prompt,
        placeholder: "What should this thread work on?",
        rows: 4,
        size: "sm",
        attrs: {
          "aria-label": "Thread prompt",
          "data-testid": "new-thread-prompt-input"
        },
        onInput: props.onUpdatePrompt
      }),
      h.div.class("flex justify-end gap-1.5").children(
        Button(h, {
          color: "secondary",
          variant: "ghost",
          size: "sm",
          onClick: props.onClose,
          children: "Cancel"
        }),
        Button(h, {
          color: "primary",
          variant: "solid",
          size: "sm",
          disabled: props.title.trim().length === 0 || props.prompt.trim().length === 0,
          attrs: { "data-testid": "new-thread-submit-btn" },
          onClick: props.onSubmit,
          children: "Start"
        })
      )
    )
  })
