/**
 * Parts of the project workspace page: the pull request rows and the two
 * sheets (new thread, track a pull request).
 */
import type { Html } from "effect/ui/html"
import type { ProjectLibraryItem, ProjectPullRequest, ProjectRoutine } from "@openagentsinc/shared/teams-projects.ts"
import { Dialog, InspectorCard, MoreMenu, type RingGlyphOptions, Row, RowList } from "@openagentsinc/ui"
import { Button, Input, Switch, Textarea } from "@openagentsinc/ui/primitives"
import { ProjectWorkspacePageMessage, type ProjectWorkspacePageModel } from "./projectWorkspaceSchemas.ts"

type Msg = ProjectWorkspacePageMessage

const pullRing = (pr: ProjectPullRequest): RingGlyphOptions =>
  pr.status === "merged"
    ? { state: "idle", settled: true, label: "Merged" }
    : pr.status === "closed"
    ? { state: "idle", label: "Closed" }
    : pr.status === "approved"
    ? { state: "semantic", tone: "ok", label: "Approved" }
    : pr.ciFailed > 0
    ? { state: "semantic", tone: "alert", label: "Checks failed" }
    : pr.ciInProgress > 0
    ? { state: "working", label: "Checks running" }
    : { state: "active", activeForm: "ring", label: "Open" }

const isOpen = (pr: ProjectPullRequest): boolean => pr.status !== "merged" && pr.status !== "closed"

type Bullets = readonly [] | readonly [string] | readonly [string, string] | readonly [string, string, string]

const pullBullets = (pr: ProjectPullRequest): Bullets => {
  const checks = pr.ciPassed + pr.ciInProgress + pr.ciFailed
  const all = [
    pr.repoSlug,
    pr.additions > 0 || pr.deletions > 0 ? `+${pr.additions} -${pr.deletions}` : null,
    checks > 0
      ? pr.ciFailed > 0
        ? `${pr.ciFailed} of ${checks} checks failed`
        : `${pr.ciPassed} of ${checks} checks passed`
      : null
  ].filter((bullet): bullet is string => bullet !== null)
  return all as unknown as Bullets
}

/**
 * Pull requests as flat rows: a ring for the state, the title and the number.
 * Selecting a row shows its inspector, with `Review` as the one action. Merge
 * and the thread are behind the row's `···`.
 */
export const renderPullRows = (
  h: Html.H<Msg>,
  pullRequests: ReadonlyArray<ProjectPullRequest>,
  inspectedPrId: string | null
) =>
  RowList(h, {
    label: "Pull requests",
    testId: "overview-pr-list",
    children: pullRequests.flatMap((pr) => {
      const inspected = pr.id === inspectedPrId
      return [
        Row(h, {
          key: `pr-row-${pr.id}`,
          size: "settings",
          ring: pullRing(pr),
          pair: { primary: pr.title, muted: `#${pr.prNumber}` },
          selected: inspected,
          onSelect: ProjectWorkspacePageMessage.ToggledInspectedPr({ prId: pr.id }),
          control: MoreMenu(h, {
            key: `pr-more-${pr.id}`,
            label: `More for ${pr.title}`,
            align: "end",
            testId: `pr-more-${pr.id}`,
            items: [
              ...(isOpen(pr) ? [{ value: "merge", label: "Merge", testId: `merge-pr-btn-${pr.id}` }] : []),
              { value: "thread", label: "Thread", testId: `pr-thread-btn-${pr.id}` }
            ],
            onPick: (action) =>
              action === "merge"
                ? ProjectWorkspacePageMessage.ClickedMergePr({ prId: pr.id })
                : action === "thread"
                ? ProjectWorkspacePageMessage.SelectedThread({ conversationId: pr.conversationId })
                : undefined
          }),
          testId: `overview-pr-card-${pr.id}`,
          mainTestId: `overview-pr-row-${pr.id}`
        }),
        inspected
          ? h.div
            .key(`pr-detail-${pr.id}`)
            .class("flex flex-col gap-3 px-2 pb-3 pt-1")
            .attrs({ "data-testid": `pr-inspector-${pr.id}` })
            .children(
              InspectorCard(h, {
                name: `#${pr.prNumber}`,
                ring: pullRing(pr),
                bullets: pullBullets(pr),
                action: {
                  label: "Review",
                  onPress: ProjectWorkspacePageMessage.SelectedPrForReview({ prId: pr.id }),
                  testId: `review-pr-btn-${pr.id}`
                }
              }),
              isOpen(pr)
                ? h.div.class("flex flex-wrap items-center gap-4 px-1").children(
                  Switch(h, {
                    checked: pr.autoFixCi,
                    label: "Fix checks",
                    onCheckedChange: (checked) =>
                      ProjectWorkspacePageMessage.ToggledPrAutoFix({ prId: pr.id, checked })
                  }),
                  Switch(h, {
                    checked: pr.autoMerge,
                    label: "Auto-merge",
                    onCheckedChange: (checked) =>
                      ProjectWorkspacePageMessage.ToggledPrAutoMerge({ prId: pr.id, checked })
                  })
                )
                : null
            )
          : null
      ]
    })
  })

/**
 * Library items as flat rows. Selecting a row opens the item. Pin and delete
 * are behind the row's `···`. A pinned item shows a pin in place of the file.
 */
export const renderLibraryRows = (h: Html.H<Msg>, items: ReadonlyArray<ProjectLibraryItem>) =>
  RowList(h, {
    label: "Library",
    testId: "library-list",
    children: items.map((item) =>
      Row(h, {
        key: `library-row-${item.id}`,
        size: "settings",
        icon: item.pinned ? "pin" : "file-text",
        title: item.title,
        onSelect: ProjectWorkspacePageMessage.OpenedArtifact({ itemId: item.id }),
        control: MoreMenu(h, {
          key: `library-more-${item.id}`,
          label: `More for ${item.title}`,
          align: "end",
          testId: `library-more-${item.id}`,
          items: [
            { value: "pin", label: item.pinned ? "Unpin" : "Pin" },
            { value: "delete", label: "Delete", separatorBefore: true }
          ],
          onPick: (action) =>
            action === "pin"
              ? ProjectWorkspacePageMessage.ClickedTogglePinLib({
                itemId: item.id,
                kind: item.kind,
                title: item.title,
                content: item.content,
                pinned: item.pinned
              })
              : action === "delete"
              ? ProjectWorkspacePageMessage.ClickedDeleteLib({ itemId: item.id })
              : undefined
        }),
        testId: `library-item-${item.id}`,
        mainTestId: `open-artifact-btn-${item.id}`
      })
    )
  })

const routineRing = (routine: ProjectRoutine): RingGlyphOptions =>
  routine.enabled
    ? { state: "semantic", tone: "ok", label: "On" }
    : { state: "idle", label: "Off" }

/**
 * Routines as flat rows: a ring for on or off, the name and the schedule.
 * Selecting a row shows its inspector, with `Run now` as the one action.
 * Turning it on or off and delete are behind the row's `···`.
 */
export const renderRoutineRows = (
  h: Html.H<Msg>,
  routines: ReadonlyArray<ProjectRoutine>,
  inspectedRoutineId: string | null
) =>
  RowList(h, {
    label: "Routines",
    testId: "routine-list",
    children: routines.flatMap((routine) => {
      const inspected = routine.id === inspectedRoutineId
      return [
        Row(h, {
          key: `routine-row-${routine.id}`,
          size: "settings",
          ring: routineRing(routine),
          pair: { primary: routine.name, muted: routine.scheduleLabel },
          selected: inspected,
          onSelect: ProjectWorkspacePageMessage.ToggledInspectedRoutine({ routineId: routine.id }),
          control: MoreMenu(h, {
            key: `routine-more-${routine.id}`,
            label: `More for ${routine.name}`,
            align: "end",
            testId: `routine-more-${routine.id}`,
            items: [
              {
                value: "toggle",
                label: routine.enabled ? "Turn off" : "Turn on",
                testId: `routine-toggle-${routine.id}`
              },
              { value: "delete", label: "Delete", separatorBefore: true }
            ],
            onPick: (action) =>
              action === "toggle"
                ? ProjectWorkspacePageMessage.ToggledRoutineEnabled({
                  routineId: routine.id,
                  enabled: !routine.enabled
                })
                : action === "delete"
                ? ProjectWorkspacePageMessage.ClickedDeleteRoutine({ routineId: routine.id })
                : undefined
          }),
          testId: `routine-card-${routine.id}`,
          mainTestId: `routine-row-${routine.id}`
        }),
        inspected
          ? h.div
            .key(`routine-detail-${routine.id}`)
            .class("flex flex-col gap-2 px-2 pb-3 pt-1")
            .attrs({ "data-testid": `routine-inspector-${routine.id}` })
            .children(
              InspectorCard(h, {
                name: routine.name,
                ring: routineRing(routine),
                bullets: [routine.scheduleLabel, routine.lastStatus],
                action: {
                  label: "Run now",
                  onPress: ProjectWorkspacePageMessage.ClickedRunRoutine({ routineId: routine.id }),
                  testId: `routine-run-btn-${routine.id}`
                }
              }),
              // The whole prompt: the card's summary is one line.
              h.p.class("px-1 text-ui text-secondary whitespace-pre-wrap").children(routine.prompt)
            )
          : null
      ]
    })
  })

/** The advanced view's Context tab as flat rows, then the instructions. */
export const renderContextRows = (
  h: Html.H<Msg>,
  context: {
    readonly environment: string
    readonly repos: string
    readonly openPulls: number
    readonly instructions: string
  }
) =>
  h.div.class("flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3").children(
    RowList(h, {
      label: "Context",
      testId: "advanced-context-list",
      children: [
        Row(h, { key: "ctx-env", pair: { primary: "Environment", muted: context.environment } }),
        Row(h, { key: "ctx-repos", pair: { primary: "Repos", muted: context.repos } }),
        Row(h, { key: "ctx-pulls", pair: { primary: "Open pulls", muted: String(context.openPulls) } }),
        Row(h, {
          key: "ctx-settings",
          icon: "settings",
          label: "Settings",
          onSelect: ProjectWorkspacePageMessage.RequestedOpenSettings(),
          mainTestId: "advanced-context-settings"
        })
      ]
    }),
    h.div.class("flex flex-col gap-1 px-2").children(
      h.span.class("text-ui font-medium text-primary").children("Instructions"),
      h.p
        .class("text-ui text-secondary whitespace-pre-wrap")
        .attrs({ "data-testid": "advanced-context-instructions" })
        .children(context.instructions.length > 0 ? context.instructions : "No instructions")
    )
  )

const sheetActions = (h: Html.H<Msg>, cancel: Msg, submit: Msg, label: string, testId: string) =>
  h.div.class("flex justify-end gap-1.5").children(
    Button(h, { color: "secondary", variant: "ghost", size: "sm", onClick: cancel, children: "Cancel" }),
    Button(h, {
      color: "primary",
      variant: "solid",
      size: "sm",
      attrs: { "data-testid": testId },
      onClick: submit,
      children: label
    })
  )

/** The new thread sheet: a title and what to do. */
export const renderNewThreadSheet = (h: Html.H<Msg>, model: ProjectWorkspacePageModel) =>
  Dialog(h, {
    key: "new-thread-sheet",
    open: model.newThreadOpen,
    onClose: ProjectWorkspacePageMessage.ToggledNewThreadForm(),
    title: "New thread",
    size: "sm",
    testId: "new-thread-sheet",
    children: h.div.class("flex flex-col gap-3 p-4").children(
      Input(h, {
        value: model.newThreadTitle,
        placeholder: "Fix auth redirect",
        size: "sm",
        ariaLabel: "Title",
        testId: "new-thread-title-input",
        onInput: (value) => ProjectWorkspacePageMessage.UpdatedNewThreadTitle({ value })
      }),
      Textarea(h, {
        value: model.newThreadPrompt,
        placeholder: "What should it do?",
        rows: 3,
        size: "sm",
        attrs: { "aria-label": "Task", "data-testid": "new-thread-prompt-input" },
        onInput: (value) => ProjectWorkspacePageMessage.UpdatedNewThreadPrompt({ value })
      }),
      sheetActions(
        h,
        ProjectWorkspacePageMessage.ToggledNewThreadForm(),
        ProjectWorkspacePageMessage.SubmittedNewThread(),
        "Start",
        "new-thread-submit-btn"
      )
    )
  })

/** The sheet that tracks an existing pull request: repository, number, title. */
export const renderTrackPullSheet = (
  h: Html.H<Msg>,
  model: ProjectWorkspacePageModel,
  defaultRepoSlug: string
) =>
  Dialog(h, {
    key: "track-pr-sheet",
    open: model.newPrOpen,
    onClose: ProjectWorkspacePageMessage.ToggledNewPrForm(),
    title: "Track pull request",
    size: "sm",
    testId: "track-pr-sheet",
    children: h.div.class("flex flex-col gap-3 p-4").children(
      Input(h, {
        value: model.newPrRepo,
        placeholder: defaultRepoSlug || "owner/repo",
        size: "sm",
        ariaLabel: "Repository",
        onInput: (value) => ProjectWorkspacePageMessage.UpdatedNewPrRepo({ value })
      }),
      Input(h, {
        value: model.newPrNumber,
        placeholder: "42",
        size: "sm",
        ariaLabel: "Number",
        onInput: (value) => ProjectWorkspacePageMessage.UpdatedNewPrNumber({ value })
      }),
      Input(h, {
        value: model.newPrTitle,
        placeholder: "Fix login",
        size: "sm",
        ariaLabel: "Title",
        onInput: (value) => ProjectWorkspacePageMessage.UpdatedNewPrTitle({ value })
      }),
      sheetActions(
        h,
        ProjectWorkspacePageMessage.ToggledNewPrForm(),
        ProjectWorkspacePageMessage.SubmittedNewPr(),
        "Track",
        "track-pr-submit-btn"
      )
    )
  })
