/**
 * The app's project workspace pane: one project's coordinator, threads and
 * settings, from plain state and callbacks.
 */
import { Html } from "effect/ui/html"
import { type ProjectThreadSummary } from "@openagentsinc/shared/teams-projects.ts"
import { Icon } from "@openagentsinc/ui/icons"
import { RingGlyph, type RingGlyphOptions, Row, RowList, WordSwitcher } from "@openagentsinc/ui"
import { ProjectTriage } from "@openagentsinc/ui/workbench"
import { Alert, Button, Dialog, EmptyMessage, Input, Textarea } from "@openagentsinc/ui/primitives"
import { graphFitWidth, narrowViewport, sheetError } from "../components/graphPage.ts"
import { AppProjectThreadItem } from "./appProjectData.ts"
import { type AppProjectFormCallbacks, type AppProjectsPaneState, appAlerts, renderAppProjectForm } from "./appProjectsPane.ts"

export interface AppProjectWorkspaceCallbacks<Msg> extends AppProjectFormCallbacks<Msg> {
  readonly onToggleArchiveProject: (projectId: string, archived: boolean) => Msg
  readonly onDeleteProject: (projectId: string) => Msg
  readonly onBackToProjects: () => Msg
  readonly onRefreshWorkspace: () => Msg
  readonly onSelectTab: (tab: "coordinator" | "threads" | "settings") => Msg
  readonly onOpenConversation: (conversationId: string) => Msg
  readonly onChangeCoordinatorDraft: (value: string) => Msg
  readonly onSendCoordinatorMessage: () => Msg
  readonly onChangeThreadTitle: (value: string) => Msg
  readonly onChangeThreadPrompt: (value: string) => Msg
  readonly onSpawnThread: () => Msg
  readonly onToggleThreadForm: (open: boolean) => Msg
}

const toTriageState = (thread: AppProjectThreadItem): ProjectThreadSummary["triageState"] =>
  thread.triageState === "waiting_on_user" ||
    thread.triageState === "ready_for_review" ||
    thread.triageState === "working" ||
    thread.triageState === "resolved"
    ? thread.triageState
    : thread.status === "running"
    ? "working"
    : "idle"

/** An app thread in the shape the shared triage list draws. */
const toThreadSummary = (projectId: string, thread: AppProjectThreadItem): ProjectThreadSummary => ({
  conversationId: thread.conversationId,
  projectId,
  teamId: null,
  title: thread.title,
  branchName: thread.branchName,
  executionTarget: "cloud",
  desktopHostId: null,
  triageState: toTriageState(thread),
  triageSummary: "",
  blockedQuestion: thread.pendingQuestion.trim().length > 0 ? thread.pendingQuestion : null,
  progressDone: 0,
  progressTotal: 0,
  model: thread.model,
  effort: "medium",
  artifactCount: 0,
  unread: false,
  prs: [],
  createdAtMs: thread.updatedAtMs,
  updatedAtMs: thread.updatedAtMs
})

const statRow = <Msg>(h: Html.H<Msg>, name: string, count: number, ring: RingGlyphOptions) =>
  Row(h, {
    key: `stat-${name}`,
    ring,
    pair: { primary: name, muted: String(count) }
  })

export const renderAppProjectWorkspacePane = <Msg>(
  h: Html.H<Msg>,
  state: AppProjectsPaneState,
  cb: AppProjectWorkspaceCallbacks<Msg>
) => {
  const ws = state.workspace
  const fallbackProject = state.activeProjectId
    ? state.projects.find((p) => p.id === state.activeProjectId) ?? null
    : null
  const project = ws?.project ?? fallbackProject

  if (!project) {
    return h.div
      .key("app-project-ws-empty")
      .class("oa-app-settings overflow-y-auto")
      .children(
        h.div.class("oa-app-settings-inner flex flex-col items-center gap-4").children(
          state.workspaceLoading
            ? h.div
              .class("flex items-center justify-center py-12")
              .children(RingGlyph(h, { state: "working", size: 14, label: "Loading project" }))
            : EmptyMessage(h, { title: "Project not found" }),
          Button(h, {
            size: "sm",
            variant: "outline",
            color: "secondary",
            onClick: cb.onBackToProjects(),
            children: "Projects"
          })
        )
      )
  }

  const coordConvId = ws?.coordinatorConversationId || project.coordinatorConversationId || ""
  const threads = (ws?.threads ?? []).map((thread) => toThreadSummary(project.id, thread))

  const coordinator = () =>
    h.div.class("flex flex-col gap-4").children(
      ws
        ? RowList(h, {
          label: "Threads by state",
          children: [
            statRow(h, "Threads", ws.totalThreads, { state: "idle", settled: true }),
            statRow(h, "Working", ws.workingThreads, { state: "working" }),
            statRow(h, "Waiting", ws.waitingThreads, { state: "semantic", tone: "warn" }),
            statRow(h, "Review", ws.reviewThreads, { state: "semantic", tone: "ok" })
          ]
        })
        : null,
      h.div.class("flex flex-col gap-2").children(
        Textarea(h, {
          value: state.coordinatorDraft,
          placeholder: "Ask the coordinator",
          rows: 3,
          size: "sm",
          attrs: { "aria-label": "Message the coordinator", "data-testid": "app-coordinator-input" },
          onInput: (v) => cb.onChangeCoordinatorDraft(v)
        }),
        h.div.class("flex items-center justify-end").children(
          Button(h, {
            size: "sm",
            variant: "solid",
            color: "primary",
            loading: state.busy,
            disabled: state.busy || state.coordinatorDraft.trim().length === 0,
            attrs: { "data-testid": "app-coordinator-send-btn" },
            onClick: cb.onSendCoordinatorMessage(),
            children: "Send"
          })
        )
      ),
      state.coordinatorReply
        ? Alert(h, { color: "info", variant: "soft", description: state.coordinatorReply })
        : null
    )

  const threadsView = () =>
    state.workspaceLoading && threads.length === 0
      ? h.div
        .class("flex items-center justify-center py-8")
        .children(RingGlyph(h, { state: "working", size: 14, label: "Loading threads" }))
      : threads.length === 0
      ? EmptyMessage(h, { title: "No threads" })
      : ProjectTriage(h, {
        key: `app-project-triage-${project.id}`,
        props: {
          projectName: project.name,
          threads,
          readOnly: true,
          compact: narrowViewport(),
          fitWidth: graphFitWidth(32),
          rowTestIdPrefix: "app-project-thread"
        },
        onEmit: {
          SelectedThread: ({ conversationId }) => cb.onOpenConversation(conversationId),
          SubmittedQuickAnswer: () => undefined,
          ClickedMergePr: () => undefined,
          RequestedSettleThread: () => undefined,
          RequestedSnoozeThread: () => undefined,
          RequestedUnsnoozeThread: () => undefined
        }
      })

  // The new-thread form waits in a sheet behind the one `+`.
  const threadSheet = () =>
    Dialog(h, {
      key: `app-project-thread-sheet-${project.id}`,
      open: state.threadFormOpen,
      onClose: cb.onToggleThreadForm(false),
      title: "New thread",
      size: "sm",
      testId: "app-project-thread-sheet",
      children: h.div.class("flex flex-col gap-3 p-4").children(
        sheetError(h, state.error, "app-project-thread-error"),
        Input(h, {
          value: state.threadDraftTitle,
          placeholder: "Title",
          size: "sm",
          ariaLabel: "Thread title",
          testId: "app-project-thread-title",
          onInput: (v) => cb.onChangeThreadTitle(v)
        }),
        Textarea(h, {
          value: state.threadDraftPrompt,
          placeholder: "Describe the task",
          rows: 3,
          size: "sm",
          attrs: { "aria-label": "Thread task", "data-testid": "app-project-thread-prompt" },
          onInput: (v) => cb.onChangeThreadPrompt(v)
        }),
        h.div.class("flex justify-end gap-1.5").children(
          Button(h, {
            size: "sm",
            variant: "ghost",
            color: "secondary",
            onClick: cb.onToggleThreadForm(false),
            children: "Cancel"
          }),
          Button(h, {
            size: "sm",
            variant: "solid",
            color: "primary",
            loading: state.busy,
            disabled:
              state.busy ||
              (state.threadDraftTitle.trim().length === 0 &&
                state.threadDraftPrompt.trim().length === 0),
            attrs: { "data-testid": "app-project-thread-spawn-btn" },
            onClick: cb.onSpawnThread(),
            children: "Start"
          })
        )
      )
    })

  const settings = () =>
    h.div.class("flex flex-col gap-6").children(
      renderAppProjectForm(h, state, cb, { submitLabel: "Save", showCancel: false }),
      h.div.class("flex items-center gap-2").children(
        Button(h, {
          size: "sm",
          variant: "outline",
          color: "secondary",
          disabled: state.busy,
          onClick: cb.onToggleArchiveProject(project.id, !project.archived),
          children: project.archived ? "Restore" : "Archive"
        }),
        Button(h, {
          size: "sm",
          variant: "outline",
          color: "danger",
          disabled: state.busy,
          onClick: cb.onDeleteProject(project.id),
          children: "Delete"
        })
      )
    )

  return h.div
    .key(`app-project-ws-${project.id}`)
    .class("oa-app-settings overflow-y-auto")
    .attrs({ "data-testid": "app-project-workspace-view" })
    .children(
      h.div.class("oa-app-settings-inner flex flex-col gap-4").children(
        // The window header names the project and its `···` goes back to
        // Projects. This row is the tabs and the pane's own actions.
        h.div.class("flex min-h-9 flex-wrap items-center justify-between gap-x-3 gap-y-1").children(
          WordSwitcher(h, {
            key: `app-project-tabs-${project.id}`,
            label: "Project view",
            words: [
              { value: "coordinator", word: "Coordinator" },
              { value: "threads", word: "Threads" },
              { value: "settings", word: "Settings" }
            ],
            value: state.workspaceTab,
            onSelect: (tab) => cb.onSelectTab(tab),
            testId: "app-project-tabs"
          }),
          h.div.class("flex items-center gap-1").children(
            state.workspaceTab === "threads"
              ? Button(h, {
                size: "sm",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                disabled: state.busy,
                attrs: { "aria-label": "New thread", "data-testid": "app-project-thread-new" },
                onClick: cb.onToggleThreadForm(true),
                children: Icon(h, { name: "plus", size: 14 })
              })
              : null,
            coordConvId.length > 0
              ? Button(h, {
                size: "sm",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                attrs: { "aria-label": "Open chat", "data-testid": "app-project-open-coord-chat" },
                onClick: cb.onOpenConversation(coordConvId),
                children: Icon(h, { name: "message-square", size: 14 })
              })
              : null,
            Button(h, {
              size: "sm",
              variant: "ghost",
              color: "secondary",
              uniform: true,
              disabled: state.workspaceLoading || state.busy,
              attrs: { "aria-label": "Refresh" },
              onClick: cb.onRefreshWorkspace(),
              children: Icon(h, { name: "refresh", size: 14 })
            })
          )
        ),

        ...appAlerts(h, state),

        state.workspaceTab === "threads"
          ? threadsView()
          : state.workspaceTab === "settings"
          ? settings()
          : coordinator(),
        threadSheet()
      )
    )
}
