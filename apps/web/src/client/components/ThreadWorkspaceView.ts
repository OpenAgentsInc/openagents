import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Option, Schema } from "effect"
import {
  DiffReviewCommentChip,
  WorkspaceDiffSourceSchema,
  WorkspaceGenerateGitTextResult,
  WorkspaceGitActionRequest,
  WorkspaceGitActionResult,
  WorkspaceGitHookLine,
  WorkspaceGitStatus,
  WorkspaceWriteFileResponse
} from "@openagentsinc/shared/workspace.ts"
import { dispatchComposerContextChip, dispatchComposerPrefill } from "@openagentsinc/ui/composer/prosemirror"
import { Button, RingGlyph, Row } from "@openagentsinc/ui/primitives"
import { DiffPanel, FileEditor, GitActionsBar } from "@openagentsinc/ui/workbench"
import {
  WorkspaceDiffQuery,
  WorkspaceFileQuery,
  WorkspaceTreeQuery
} from "../queries/WorkspaceQueries.ts"
import { invokeDesktopRpc } from "../services/DesktopBridge.ts"
import { openIdeWorkspaceFile, writeIdeWorkspaceFile } from "../services/IdeWorkspace.ts"
import { fetchSchemaJsonEffect } from "../services/fetchSchemaJson.ts"

/**
 * The Changes and Files views of one thread (docs/design/DESIGN-SYSTEM.md §5.9).
 *
 * Changes is the diff of the thread's workspace with the one git action above
 * it. Files is the workspace as flat rows, then one file. The view dock picks
 * which one shows; this component owns their data.
 */
export const ThreadWorkspaceViewProps = Schema.Struct({
  sessionId: Schema.String,
  view: Schema.Literals(["changes", "files"]),
  canEdit: Schema.optional(Schema.Boolean),
  isDesktop: Schema.optional(Schema.Boolean),
  /**
   * Where the workspace is read from: the cloud API (default), or the host's
   * IDE bridge in the desktop and phone app shell. The bridge shows the
   * uncommitted changes and has no git actions.
   */
  source: Schema.optional(Schema.Literals(["cloud", "ide"]))
})
export type ThreadWorkspaceViewProps = typeof ThreadWorkspaceViewProps.Type

export const ThreadWorkspaceViewEvents = UiSchema.TaggedEnum({
  /** A file was opened from the diff. The dock moves to Files. */
  RequestedFilesView: {}
})
export type ThreadWorkspaceViewEvents = typeof ThreadWorkspaceViewEvents.Type

const ThreadWorkspaceViewModel = Schema.Struct({
  refreshNonce: Schema.Number,
  diffSource: WorkspaceDiffSourceSchema,
  diffBaseRef: Schema.String,
  diffCommitSha: Schema.String,
  diffTurnId: Schema.String,
  diffRepoDir: Schema.String,
  diffIgnoreWhitespace: Schema.Boolean,
  gitStatus: Schema.NullOr(WorkspaceGitStatus),
  gitBusy: Schema.Boolean,
  gitGeneratingText: Schema.Boolean,
  gitGeneratedCommitMessage: Schema.String,
  gitGeneratedPrTitle: Schema.String,
  gitGeneratedPrBody: Schema.String,
  gitHookLines: Schema.Array(WorkspaceGitHookLine),
  gitLastError: Schema.NullOr(Schema.String),
  gitLastPrUrl: Schema.NullOr(Schema.String),
  gitLastPrNumber: Schema.NullOr(Schema.Number),
  dir: Schema.String,
  selectedFile: Schema.NullOr(Schema.String),
  savingFile: Schema.Boolean,
  saveError: Schema.NullOr(Schema.String),
  saveNotice: Schema.NullOr(Schema.String)
})

const ThreadWorkspaceViewMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
  ChangedDiffSource: { source: WorkspaceDiffSourceSchema },
  SelectedDiffBaseRef: { baseRef: Schema.String },
  SelectedDiffCommit: { commitSha: Schema.String },
  SelectedDiffTurn: { turnId: Schema.String },
  SelectedDiffRepo: { repoDir: Schema.String },
  ToggledDiffWhitespace: { ignoreWhitespace: Schema.Boolean },
  AddedDiffComment: { chip: DiffReviewCommentChip },
  OpenedFileFromDiff: { path: Schema.String },
  RequestedGitStatus: {},
  CompletedGitStatus: { status: Schema.NullOr(WorkspaceGitStatus) },
  RequestedGitAction: { request: WorkspaceGitActionRequest },
  CompletedGitAction: { result: WorkspaceGitActionResult },
  RequestedGenerateGitText: {},
  CompletedGenerateGitText: {
    draft: Schema.NullOr(WorkspaceGenerateGitTextResult),
    error: Schema.NullOr(Schema.String)
  },
  OpenedDir: { dir: Schema.String },
  SelectedFile: { path: Schema.NullOr(Schema.String) },
  RequestedSaveFile: { path: Schema.String, content: Schema.String },
  CompletedSaveFile: { ok: Schema.Boolean, message: Schema.String },
  RequestedOpenInEditor: { path: Schema.String },
  CompletedOpenInEditor: { error: Schema.NullOr(Schema.String) },
  ClickedMentionFileLine: { path: Schema.String, line: Schema.Number }
})

const parentDirOf = (dir: string): string => {
  const parts = dir.split("/").filter((part) => part.length > 0)
  parts.pop()
  return parts.join("/")
}

const baseNameOf = (path: string): string => path.split("/").filter((part) => part.length > 0).pop() ?? path

const jsonPost = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  credentials: "same-origin",
  body: JSON.stringify(body)
})

const LoadGitStatusCmd = Command.make(
  "threadWorkspace/LoadGitStatus",
  { args: { sessionId: Schema.String, repoDir: Schema.String, ide: Schema.Boolean }, mode: "switch" },
  ({ sessionId, repoDir, ide }) => {
    // The bridge has no git actions, so there is no status to act on.
    if (ide) return Effect.succeed(ThreadWorkspaceViewMessage.CompletedGitStatus({ status: null }))
    const query = new URLSearchParams()
    if (sessionId.length > 0) query.set("sessionId", sessionId)
    if (repoDir.length > 0) query.set("repoDir", repoDir)
    return fetchSchemaJsonEffect(`/api/workspace/git/status?${query.toString()}`, WorkspaceGitStatus, {
      credentials: "same-origin"
    }).pipe(
      Effect.match({
        onFailure: () => ThreadWorkspaceViewMessage.CompletedGitStatus({ status: null }),
        onSuccess: (status) => ThreadWorkspaceViewMessage.CompletedGitStatus({ status })
      })
    )
  }
)

const decodeHookLine = Schema.decodeUnknownOption(WorkspaceGitHookLine)
const decodeActionResult = Schema.decodeUnknownOption(WorkspaceGitActionResult)

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Runs a git action. The server answers with one result, or streams hook lines and then the result. */
const runGitAction = async (
  sessionId: string,
  request: WorkspaceGitActionRequest
): Promise<WorkspaceGitActionResult> => {
  const failed = (error: string, outputLines: ReadonlyArray<WorkspaceGitHookLine> = []): WorkspaceGitActionResult => ({
    ok: false,
    action: request.action,
    outputLines: [...outputLines],
    error
  })
  const response = await fetch("/api/workspace/git/action", {
    ...jsonPost({ ...request, sessionId }),
    headers: { "content-type": "application/json", accept: "text/event-stream, application/json" }
  })
  const contentType = response.headers.get("content-type") ?? ""
  if (!contentType.includes("text/event-stream") || response.body === null) {
    const body = decodeActionResult(parseJson(await response.text()))
    return Option.isSome(body) ? body.value : failed("Git failed.")
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const lines: Array<WorkspaceGitHookLine> = []
  let result: WorkspaceGitActionResult | null = null
  let buffer = ""
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const frames = buffer.split("\n\n")
    buffer = frames.pop() ?? ""
    for (const frame of frames) {
      let event = "message"
      let data = ""
      for (const row of frame.split("\n")) {
        if (row.startsWith("event:")) event = row.slice(6).trim()
        else if (row.startsWith("data:")) data += row.slice(5).trim()
      }
      if (data.length === 0) continue
      const payload = parseJson(data)
      if (event === "line") {
        const line = decodeHookLine(payload)
        if (Option.isSome(line)) lines.push(line.value)
      } else if (event === "result") {
        const decoded = decodeActionResult(payload)
        if (Option.isSome(decoded)) result = decoded.value
      }
    }
  }
  if (result === null) return failed("Git failed.", lines)
  return result.outputLines.length > 0 ? result : { ...result, outputLines: lines }
}

const RunGitActionCmd = Command.make(
  "threadWorkspace/RunGitAction",
  { args: { sessionId: Schema.String, request: WorkspaceGitActionRequest }, mode: "queue" },
  ({ sessionId, request }) =>
    Effect.promise(() =>
      runGitAction(sessionId, request).catch(
        (error): WorkspaceGitActionResult => ({
          ok: false,
          action: request.action,
          outputLines: [],
          error: error instanceof Error ? error.message : String(error)
        })
      )
    ).pipe(Effect.map((result) => ThreadWorkspaceViewMessage.CompletedGitAction({ result })))
)

const GenerateGitTextCmd = Command.make(
  "threadWorkspace/GenerateGitText",
  { args: { sessionId: Schema.String, repoDir: Schema.String, baseRef: Schema.String }, mode: "switch" },
  ({ sessionId, repoDir, baseRef }) =>
    fetchSchemaJsonEffect("/api/workspace/git/generate-text", WorkspaceGenerateGitTextResult, {
      ...jsonPost({
        sessionId,
        ...(repoDir.length > 0 ? { repoDir } : {}),
        ...(baseRef.length > 0 ? { baseRef } : {})
      })
    }).pipe(
      Effect.match({
        onFailure: (error) =>
          ThreadWorkspaceViewMessage.CompletedGenerateGitText({ draft: null, error: error.message }),
        onSuccess: (draft) => ThreadWorkspaceViewMessage.CompletedGenerateGitText({ draft, error: null })
      })
    )
)

const SaveWorkspaceFileCmd = Command.make(
  "threadWorkspace/SaveFile",
  {
    args: { sessionId: Schema.String, path: Schema.String, content: Schema.String, ide: Schema.Boolean },
    mode: "queue"
  },
  ({ sessionId, path, content, ide }) =>
    ide
      ? Effect.promise(() =>
          writeIdeWorkspaceFile(path, content).then(
            () => ThreadWorkspaceViewMessage.CompletedSaveFile({ ok: true, message: "Saved" }),
            (error) =>
              ThreadWorkspaceViewMessage.CompletedSaveFile({
                ok: false,
                message: error instanceof Error ? error.message : String(error)
              })
          )
        )
      : fetchSchemaJsonEffect("/api/workspace/file", WorkspaceWriteFileResponse, {
      ...jsonPost({ sessionId, path, content }),
      method: "PUT"
    }).pipe(
      Effect.match({
        onFailure: (error) => ThreadWorkspaceViewMessage.CompletedSaveFile({ ok: false, message: error.message }),
        onSuccess: () => ThreadWorkspaceViewMessage.CompletedSaveFile({ ok: true, message: "Saved" })
      })
    )
)

const OpenInDesktopEditorCmd = Command.make(
  "threadWorkspace/OpenInEditor",
  { args: { sessionId: Schema.String, path: Schema.String, ide: Schema.Boolean }, mode: "queue" },
  ({ sessionId, path, ide }) =>
    Effect.promise(() =>
      (ide ? openIdeWorkspaceFile(path) : invokeDesktopRpc("workspace.openInEditor", { sessionId, path })).then(
        () => ThreadWorkspaceViewMessage.CompletedOpenInEditor({ error: null }),
        (error) =>
          ThreadWorkspaceViewMessage.CompletedOpenInEditor({
            error: error instanceof Error ? error.message : String(error)
          })
      )
    )
)

const AddDiffCommentCmd = Command.make(
  "threadWorkspace/AddDiffComment",
  { args: { chip: DiffReviewCommentChip }, mode: "queue" },
  ({ chip }) =>
    Effect.sync(() => {
      dispatchComposerContextChip(chip)
      return Component.noop
    })
)

const MentionFileLineCmd = Command.make(
  "threadWorkspace/MentionFileLine",
  { args: { path: Schema.String, line: Schema.Number }, mode: "queue" },
  ({ path, line }) =>
    Effect.sync(() => {
      dispatchComposerPrefill(`@${path}:L${line} `, true)
      return Component.noop
    })
)

export const ThreadWorkspaceView = Html.component({
  name: "ThreadWorkspaceView",
  props: ThreadWorkspaceViewProps,
  model: ThreadWorkspaceViewModel,
  message: ThreadWorkspaceViewMessage,
  events: ThreadWorkspaceViewEvents,
  restore: false,
  queries: {
    diff: {
      query: WorkspaceDiffQuery,
      dropPrevious: true,
      args: ({ props, model }) =>
        props.view === "changes" && props.sessionId.trim().length > 0
          ? {
              sessionId: props.sessionId,
              refresh: model.refreshNonce,
              ...(model.diffSource !== "uncommitted" ? { source: model.diffSource } : {}),
              ...(model.diffSource === "branch" && model.diffBaseRef ? { baseRef: model.diffBaseRef } : {}),
              ...(model.diffSource === "commit" && model.diffCommitSha
                ? { commitSha: model.diffCommitSha }
                : {}),
              ...(model.diffSource === "turn" && model.diffTurnId ? { turnId: model.diffTurnId } : {}),
              ...(model.diffIgnoreWhitespace ? { ignoreWhitespace: true } : {}),
              ...(model.diffRepoDir ? { repoDir: model.diffRepoDir } : {})
            }
          : undefined
    },
    tree: {
      query: WorkspaceTreeQuery,
      dropPrevious: true,
      args: ({ props, model }) =>
        props.view === "files" && model.selectedFile === null && props.sessionId.trim().length > 0
          ? { sessionId: props.sessionId, dir: model.dir, refresh: model.refreshNonce }
          : undefined
    },
    file: {
      query: WorkspaceFileQuery,
      dropPrevious: true,
      args: ({ props, model }) =>
        props.view === "files" && model.selectedFile !== null && props.sessionId.trim().length > 0
          ? { sessionId: props.sessionId, path: model.selectedFile, refresh: model.refreshNonce }
          : undefined
    }
  }
}).make({
  init: ($) =>
    $.set({
      refreshNonce: 0,
      diffSource: "uncommitted" as const,
      diffBaseRef: "",
      diffCommitSha: "",
      diffTurnId: "",
      diffRepoDir: "",
      diffIgnoreWhitespace: false,
      gitStatus: null,
      gitBusy: false,
      gitGeneratingText: false,
      gitGeneratedCommitMessage: "",
      gitGeneratedPrTitle: "",
      gitGeneratedPrBody: "",
      gitHookLines: [],
      gitLastError: null,
      gitLastPrUrl: null,
      gitLastPrNumber: null,
      dir: "",
      selectedFile: null,
      savingFile: false,
      saveError: null,
      saveNotice: null
    }).run(
      ...($.props.sessionId.trim().length > 0
        ? [LoadGitStatusCmd.make({ sessionId: $.props.sessionId.trim(), repoDir: "", ide: $.props.source === "ide" })]
        : [])
    ),
  update: {
    ClickedRetry: ($) => $.evolve({ refreshNonce: $.model.refreshNonce + 1 }),
    ChangedDiffSource: ($, { source }) => $.evolve({ diffSource: source }),
    SelectedDiffBaseRef: ($, { baseRef }) => $.evolve({ diffBaseRef: baseRef }),
    SelectedDiffCommit: ($, { commitSha }) => $.evolve({ diffCommitSha: commitSha }),
    SelectedDiffTurn: ($, { turnId }) => $.evolve({ diffTurnId: turnId }),
    SelectedDiffRepo: ($, { repoDir }) =>
      $.evolve({ diffRepoDir: repoDir }).run(
        LoadGitStatusCmd.make({ sessionId: $.props.sessionId.trim(), repoDir, ide: $.props.source === "ide" })
      ),
    ToggledDiffWhitespace: ($, { ignoreWhitespace }) =>
      $.evolve({ diffIgnoreWhitespace: ignoreWhitespace }),
    AddedDiffComment: ($, { chip }) => $.run(AddDiffCommentCmd.make({ chip })),
    OpenedFileFromDiff: ($, { path }) =>
      $.evolve({ selectedFile: path, saveError: null, saveNotice: null }).emit(
        ThreadWorkspaceViewEvents.RequestedFilesView()
      ),
    RequestedGitStatus: ($) =>
      $.run(
        LoadGitStatusCmd.make({
          sessionId: $.props.sessionId.trim(),
          repoDir: $.model.diffRepoDir,
          ide: $.props.source === "ide"
        })
      ),
    CompletedGitStatus: ($, { status }) => $.evolve({ gitStatus: status }),
    RequestedGitAction: ($, { request }) =>
      $.evolve({ gitBusy: true, gitLastError: null, gitHookLines: [] }).run(
        RunGitActionCmd.make({
          sessionId: $.props.sessionId.trim(),
          request: {
            ...request,
            ...(request.repoDir === undefined && $.model.diffRepoDir
              ? { repoDir: $.model.diffRepoDir }
              : {})
          }
        })
      ),
    CompletedGitAction: ($, { result }) =>
      $.evolve({
        gitBusy: false,
        gitHookLines: [...result.outputLines],
        gitLastError: result.ok ? null : (result.error ?? "Git failed."),
        ...(result.status !== undefined ? { gitStatus: result.status } : {}),
        ...(result.prUrl !== undefined ? { gitLastPrUrl: result.prUrl } : {}),
        ...(result.prNumber !== undefined ? { gitLastPrNumber: result.prNumber } : {}),
        refreshNonce: $.model.refreshNonce + 1
      }),
    RequestedGenerateGitText: ($) =>
      $.evolve({ gitGeneratingText: true, gitLastError: null }).run(
        GenerateGitTextCmd.make({
          sessionId: $.props.sessionId.trim(),
          repoDir: $.model.diffRepoDir,
          baseRef: $.model.diffBaseRef
        })
      ),
    CompletedGenerateGitText: ($, { draft, error }) =>
      $.evolve({
        gitGeneratingText: false,
        gitLastError: error,
        ...(draft !== null
          ? {
              gitGeneratedCommitMessage: draft.commitMessage,
              gitGeneratedPrTitle: draft.prTitle,
              gitGeneratedPrBody: draft.prBody
            }
          : {})
      }),
    OpenedDir: ($, { dir }) => $.evolve({ dir }),
    SelectedFile: ($, { path }) => $.evolve({ selectedFile: path, saveError: null, saveNotice: null }),
    RequestedSaveFile: ($, { path, content }) =>
      $.evolve({ savingFile: true, saveError: null, saveNotice: null }).run(
        SaveWorkspaceFileCmd.make({
          sessionId: $.props.sessionId.trim(),
          path,
          content,
          ide: $.props.source === "ide"
        })
      ),
    CompletedSaveFile: ($, { ok, message }) =>
      $.evolve({
        savingFile: false,
        saveError: ok ? null : message,
        saveNotice: ok ? message : null,
        ...(ok ? { refreshNonce: $.model.refreshNonce + 1 } : {})
      }),
    RequestedOpenInEditor: ($, { path }) =>
      $.evolve({ saveError: null, saveNotice: null }).run(
        OpenInDesktopEditorCmd.make({
          sessionId: $.props.sessionId.trim(),
          path,
          ide: $.props.source === "ide"
        })
      ),
    CompletedOpenInEditor: ($, { error }) => $.evolve({ saveError: error }),
    ClickedMentionFileLine: ($, { path, line }) => $.run(MentionFileLineCmd.make({ path, line }))
  },
  view: (h, model) => {
    const props = h.props
    const canEdit = props.canEdit !== false

    const skeleton = () =>
      h.div.class("oa-thread-view-skeleton").attrs({ role: "status", "aria-label": "Loading" })

    // An empty or failed view is a ring and one line.
    const note = (tone: "idle" | "alert", text: string, testId: string) =>
      h.div
        .class("oa-thread-view-note")
        .attrs({ role: tone === "alert" ? "alert" : "status", "data-testid": testId })
        .children(
          RingGlyph(
            h,
            tone === "alert"
              ? { state: "semantic", tone: "alert", decorative: true }
              : { state: "idle", decorative: true }
          ),
          h.span(text),
          tone === "alert"
            ? Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                attrs: { "data-testid": `${testId}-retry` },
                onClick: ThreadWorkspaceViewMessage.ClickedRetry(),
                children: "Retry"
              })
            : null
        )

    const renderChanges = () => {
      const diffRes = h.queries.diff
      if (AsyncResult.isFailure(diffRes)) return note("alert", "Changes didn't load.", "thread-changes-error")
      if (!AsyncResult.isSuccess(diffRes)) return skeleton()
      const data = diffRes.value
      if (!data.isGitRepo && data.files.length === 0) {
        return note(
          "idle",
          data.unavailableReason === "sandbox_not_hydrated" ? "Send a prompt first." : "No changes.",
          "thread-changes-empty"
        )
      }
      return [
        model.gitStatus !== null
          ? GitActionsBar(h, {
              key: `git-bar-${props.sessionId}`,
              props: {
                status: model.gitStatus,
                busy: model.gitBusy,
                generatingText: model.gitGeneratingText,
                generatedCommitMessage: model.gitGeneratedCommitMessage,
                generatedPrTitle: model.gitGeneratedPrTitle,
                generatedPrBody: model.gitGeneratedPrBody,
                hookLines: [...model.gitHookLines],
                lastError: model.gitLastError,
                lastPrUrl: model.gitLastPrUrl,
                lastPrNumber: model.gitLastPrNumber,
                canMutate: canEdit
              },
              onEmit: {
                RequestedAction: ({ request }) => ThreadWorkspaceViewMessage.RequestedGitAction({ request }),
                RequestedGenerateText: () => ThreadWorkspaceViewMessage.RequestedGenerateGitText(),
                RequestedRefreshStatus: () => ThreadWorkspaceViewMessage.RequestedGitStatus()
              }
            })
          : null,
        DiffPanel(h, {
          key: `diff-panel-${props.sessionId}`,
          props: {
            files: [...data.files],
            diffSource: data.diffSource ?? model.diffSource,
            // The bridge diffs the uncommitted changes, as they are.
            ...(props.source === "ide"
              ? { sources: ["uncommitted" as const], whitespaceToggle: false }
              : {}),
            branch: data.branch,
            ...(data.baseRef !== undefined
              ? { baseRef: data.baseRef }
              : model.diffBaseRef
                ? { baseRef: model.diffBaseRef }
                : {}),
            ...(data.availableBaseRefs !== undefined
              ? { availableBaseRefs: [...data.availableBaseRefs] }
              : {}),
            ...(data.commitSha !== undefined
              ? { commitSha: data.commitSha }
              : model.diffCommitSha
                ? { commitSha: model.diffCommitSha }
                : {}),
            ...(data.commits !== undefined ? { commits: [...data.commits] } : {}),
            ...(data.turnId !== undefined
              ? { turnId: data.turnId }
              : model.diffTurnId
                ? { turnId: model.diffTurnId }
                : {}),
            ...(data.turns !== undefined ? { turns: [...data.turns] } : {}),
            ...(data.repos !== undefined ? { repos: [...data.repos] } : {}),
            ...(data.activeRepoDir !== undefined
              ? { activeRepoDir: data.activeRepoDir }
              : model.diffRepoDir
                ? { activeRepoDir: model.diffRepoDir }
                : {}),
            ignoreWhitespace: model.diffIgnoreWhitespace,
            ...(data.truncated !== undefined ? { truncated: data.truncated } : {}),
            ...(data.unavailableReason !== undefined
              ? { unavailableReason: data.unavailableReason }
              : {}),
            loading: AsyncResult.isWaiting(diffRes)
          },
          onEmit: {
            ChangedSource: ({ source }) => ThreadWorkspaceViewMessage.ChangedDiffSource({ source }),
            SelectedBaseRef: ({ baseRef }) => ThreadWorkspaceViewMessage.SelectedDiffBaseRef({ baseRef }),
            SelectedCommit: ({ commitSha }) => ThreadWorkspaceViewMessage.SelectedDiffCommit({ commitSha }),
            SelectedTurn: ({ turnId }) => ThreadWorkspaceViewMessage.SelectedDiffTurn({ turnId }),
            SelectedRepo: ({ repoDir }) => ThreadWorkspaceViewMessage.SelectedDiffRepo({ repoDir }),
            ToggledIgnoreWhitespace: ({ ignoreWhitespace }) =>
              ThreadWorkspaceViewMessage.ToggledDiffWhitespace({ ignoreWhitespace }),
            AddedReviewComment: ({ chip }) => ThreadWorkspaceViewMessage.AddedDiffComment({ chip }),
            RequestedOpenFile: ({ path }) => ThreadWorkspaceViewMessage.OpenedFileFromDiff({ path })
          }
        })
      ]
    }

    const renderFile = (path: string) => {
      const fileRes = h.queries.file
      return [
        Row(h, {
          key: "files-back",
          icon: "arrow-left",
          title: baseNameOf(path),
          size: "nav",
          onSelect: ThreadWorkspaceViewMessage.SelectedFile({ path: null }),
          mainTestId: "files-back-btn"
        }),
        AsyncResult.isFailure(fileRes)
          ? note("alert", "The file didn't open.", "thread-file-error")
          : !AsyncResult.isSuccess(fileRes)
            ? skeleton()
            : FileEditor(h, {
                key: `file-editor-${fileRes.value.path}`,
                props: {
                  path: fileRes.value.path,
                  content: fileRes.value.content,
                  language: fileRes.value.language,
                  bytes: fileRes.value.bytes,
                  truncated: fileRes.value.truncated,
                  canEdit,
                  saving: model.savingFile,
                  saveError: model.saveError,
                  saveNotice: model.saveNotice,
                  isDesktop: props.isDesktop === true
                },
                onEmit: {
                  RequestedSave: ({ path: savePath, content }) =>
                    ThreadWorkspaceViewMessage.RequestedSaveFile({ path: savePath, content }),
                  RequestedOpenInEditor: ({ path: openPath }) =>
                    ThreadWorkspaceViewMessage.RequestedOpenInEditor({ path: openPath }),
                  RequestedMentionLine: ({ path: linePath, line }) =>
                    ThreadWorkspaceViewMessage.ClickedMentionFileLine({ path: linePath, line })
                }
              })
      ]
    }

    const renderTree = () => {
      const treeRes = h.queries.tree
      if (AsyncResult.isFailure(treeRes)) return note("alert", "Files didn't load.", "thread-files-error")
      if (!AsyncResult.isSuccess(treeRes)) return skeleton()
      const entries = treeRes.value.entries
      return [
        model.dir.length > 0
          ? Row(h, {
              key: "files-up",
              icon: "arrow-left",
              title: baseNameOf(model.dir),
              size: "nav",
              onSelect: ThreadWorkspaceViewMessage.OpenedDir({ dir: parentDirOf(model.dir) }),
              mainTestId: "files-up-btn"
            })
          : null,
        entries.length === 0
          ? note(
              "idle",
              treeRes.value.unavailableReason === "sandbox_not_hydrated" ? "Send a prompt first." : "No files.",
              "thread-files-empty"
            )
          : h.div.class("oa-thread-view-rows").attrs({ role: "list" }).children(
              ...entries.map((entry) =>
                h.div.key(`${entry.kind}:${entry.path}`).attrs({ role: "listitem" }).children(
                  Row(h, {
                    icon: entry.kind === "dir" ? "folder" : "file-text",
                    title: entry.name,
                    size: "nav",
                    onSelect:
                      entry.kind === "dir"
                        ? ThreadWorkspaceViewMessage.OpenedDir({ dir: entry.path })
                        : ThreadWorkspaceViewMessage.SelectedFile({ path: entry.path }),
                    mainTestId: `ws-entry-${entry.name}`
                  })
                )
              )
            )
      ]
    }

    return h.div
      .class("oa-thread-workspace-view")
      .attrs({ "data-view": props.view, "data-testid": `thread-${props.view}-view` })
      .children(
        props.sessionId.trim().length === 0
          ? note("idle", "Send a prompt first.", "thread-view-empty")
          : props.view === "changes"
            ? renderChanges()
            : model.selectedFile !== null
              ? renderFile(model.selectedFile)
              : renderTree()
      )
  }
})
