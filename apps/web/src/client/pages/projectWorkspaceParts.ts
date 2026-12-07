/**
 * Parts of the project workspace page: the pull request rows and the two
 * sheets (new thread, track a pull request).
 */
import type { Html } from "effect/ui/html"
import type { ProjectPullRequest } from "@openagentsinc/shared/teams-projects.ts"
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
    children: h.div.class("flex flex-col gap-3").children(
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
    children: h.div.class("flex flex-col gap-3").children(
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
