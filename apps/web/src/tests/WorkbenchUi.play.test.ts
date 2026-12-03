// @vitest-environment happy-dom
import { Html } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import { InspectorPane } from "../client/components/InspectorPane.ts"
import {
  WorkspaceDiffQuery,
  WorkspaceFileQuery,
  WorkspaceTreeQuery
} from "../client/queries/WorkspaceQueries.ts"
import {
  dispatchComposerContextChip,
  OAComposer
} from "@openagentsinc/ui/composer/prosemirror"
import {
  DiffPanel,
  FileEditor,
  GitActionsBar,
  middleTruncateFilePath,
  parseUnifiedDiffLines,
  tokenizeCodeLine
} from "@openagentsinc/ui/workbench"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"
import type {
  WorkspaceDiffResponse,
  WorkspaceGitStatus
} from "@openagentsinc/shared/workspace.ts"

const sampleSnapshot: SessionSnapshot = {
  sessionId: "sess_ui_32",
  seq: 2,
  status: "ready",
  activeTurn: 2,
  title: "Workbench UI Test",
  cwd: "/workspace/sess_ui_32",
  model: "google/gemini-4-neon",
  messages: [],
  pendingPermit: null,
  todos: [],
  stats: null,
  lastError: null,
  workerPid: null
}

const sampleGitStatus: WorkspaceGitStatus = {
  cwd: "/workspace/sess_ui_32",
  isGitRepo: true,
  branch: "feat/workbench",
  defaultBranch: "main",
  ahead: 0,
  behind: 0,
  aheadOfDefault: 1,
  clean: false,
  hasWorkingTreeChanges: true,
  hasPrimaryRemote: true,
  isDefaultBranch: false,
  isWorktree: false,
  openPrState: "none",
  branches: [
    { name: "feat/workbench", current: true, isRemote: false, isDefault: false },
    { name: "main", current: false, isRemote: false, isDefault: true }
  ],
  repos: [
    { dir: "web", branch: "feat/workbench", clean: false, fileCount: 2 },
    { dir: "api", branch: "main", clean: true, fileCount: 0 }
  ]
}

const sampleDiff: WorkspaceDiffResponse = {
  cwd: "/workspace/sess_ui_32",
  isGitRepo: true,
  branch: "feat/workbench",
  clean: false,
  diffSource: "uncommitted",
  availableBaseRefs: ["origin/main", "main"],
  commits: [
    {
      sha: "1111111111111111111111111111111111111111",
      shortSha: "1111111",
      subject: "feat: initial workbench",
      authorName: "Chris",
      authoredAtMs: 1700000000000
    }
  ],
  turns: [
    {
      turnId: "trn_1",
      ordinal: 1,
      ref: "refs/openagents/checkpoints/sess_ui_32/trn_1",
      status: "ready",
      capturedAtMs: 1700000001000,
      promptPreview: "Add greeting helper",
      fileCount: 2,
      additions: 4,
      deletions: 1
    }
  ],
  repos: [
    { dir: "web", branch: "feat/workbench", clean: false, fileCount: 2 },
    { dir: "api", branch: "main", clean: true, fileCount: 0 }
  ],
  files: [
    {
      path: "src/greet.ts",
      status: "modified",
      additions: 2,
      deletions: 1,
      patch: [
        "diff --git a/src/greet.ts b/src/greet.ts",
        "--- a/src/greet.ts",
        "+++ b/src/greet.ts",
        "@@ -1,2 +1,3 @@",
        "-export const greet = () => 'hi'",
        "+export const greet = (name: string) => `hello ${name}`",
        "+export const targetNeedle = true"
      ].join("\n")
    },
    {
      path: "src/greet.test.ts",
      status: "modified",
      additions: 1,
      deletions: 0,
      patch: [
        "diff --git a/src/greet.test.ts b/src/greet.test.ts",
        "--- a/src/greet.test.ts",
        "+++ b/src/greet.test.ts",
        "@@ -1,1 +1,2 @@",
        " import { greet } from './greet.ts'",
        "+// targetNeedle in test"
      ].join("\n")
    }
  ],
  rawDiff: "",
  gitStatus: sampleGitStatus
}

describe("Issue #32 Workbench UI Play Tests (DiffPanel, ContextChips, FileEditor, GitActionsBar, Rewind)", () => {
  it.effect("DiffPanel supports 4 sources, split view, hide whitespace, hide tests, multi-repo picker, and mod+f find", () =>
    Effect.gen(function*() {
      const diffQueries: Array<{
        readonly source?: string | undefined
        readonly ignoreWhitespace?: boolean | undefined
        readonly repoDir?: string | undefined
      }> = []

      const testLayer = Layer.mergeAll(
        TestHost.layer(),
        WorkspaceDiffQuery.toLayer((args) => {
          diffQueries.push({
            source: args.source,
            ignoreWhitespace: args.ignoreWhitespace,
            repoDir: args.repoDir
          })
          return Effect.succeed({
            ...sampleDiff,
            diffSource: args.source ?? "uncommitted",
            ignoreWhitespace: args.ignoreWhitespace
          })
        }),
        WorkspaceTreeQuery.toLayer(() =>
          Effect.succeed({ cwd: "/workspace", dir: "", entries: [] })
        ),
        WorkspaceFileQuery.toLayer(({ path }) =>
          Effect.succeed({ path, content: "", truncated: false, bytes: 0, language: "text" })
        )
      )

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(InspectorPane, {
          sessionId: "sess_ui_32",
          activeTab: "diffs",
          snapshot: sampleSnapshot
        })
        yield* TestClock.adjust("50 millis")

        yield* play.expect(Locator.testId("diff-panel")).toExist()
        yield* play.expect(Locator.text("src/greet.ts")).toExist()
        yield* play.expect(Locator.text("src/greet.test.ts")).toExist()
        yield* play.expect(Locator.testId("diff-repo-select")).toExist()

        // Hide test files toggle hides src/greet.test.ts
        yield* play.click(Locator.testId("diff-hide-tests-toggle"))
        yield* play.expect(Locator.text("src/greet.ts")).toExist()
        yield* play.expect(Locator.text("src/greet.test.ts")).toBeAbsent()

        // Un-hide test files
        yield* play.click(Locator.testId("diff-hide-tests-toggle"))
        yield* play.expect(Locator.text("src/greet.test.ts")).toExist()

        // Toggle Unified -> Split layout
        yield* play.click(Locator.testId("diff-layout-toggle"))
        yield* play.expect(Locator.testId("diff-split-view")).toExist()

        // Toggle back to Unified
        yield* play.click(Locator.testId("diff-layout-toggle"))

        // Find across diffs (open find bar + search targetNeedle across 2 files)
        yield* play.click(Locator.testId("diff-find-trigger"))
        yield* play.expect(Locator.testId("diff-find-bar")).toExist()
        yield* play.type(Locator.testId("diff-find-input"), "targetNeedle")
        yield* play.expect(Locator.text("1 / 2")).toExist()
        yield* play.click(Locator.testId("diff-find-next"))
        yield* play.expect(Locator.text("2 / 2")).toExist()

        // Hide whitespace sends ignoreWhitespace: true query
        yield* play.click(Locator.testId("diff-whitespace-toggle"))
        yield* TestClock.adjust("50 millis")
        assert.isTrue(diffQueries.some((q) => q.ignoreWhitespace === true))

        // Switch across all 4 diff sources: Turn, Branch, Commits
        yield* play.click(Locator.testId("diff-source-turn"))
        yield* TestClock.adjust("50 millis")
        assert.isTrue(diffQueries.some((q) => q.source === "turn"))
        yield* play.click(Locator.testId("diff-source-branch"))
        yield* TestClock.adjust("50 millis")
        assert.isTrue(diffQueries.some((q) => q.source === "branch"))
        yield* play.click(Locator.testId("diff-source-commit"))
        yield* TestClock.adjust("50 millis")
        assert.isTrue(diffQueries.some((q) => q.source === "commit"))
      }).pipe(Effect.provide(testLayer))
    })
  )

  it.effect("inline diff line-selection comments emit removable ContextChips into OAComposer and include them in submitted prompts", () =>
    Effect.gen(function*() {
      const submittedPrompts: Array<string> = []

      const Harness = Html.component({
        name: "DiffToComposerHarness",
        props: Schema.Struct({}),
        model: Schema.Struct({ lastSubmitted: Schema.String }),
        message: Schema.TaggedStruct("GotSubmit", { prompt: Schema.String }),
        restore: false
      }).make({
        init: () => ({ lastSubmitted: "" }),
        update: ($, msg) => {
          submittedPrompts.push(msg.prompt)
          return $.evolve({ lastSubmitted: msg.prompt })
        },
        view: (h, model) =>
          h.div.children(
            DiffPanel(h, {
              key: "dp",
              props: { files: [...sampleDiff.files], diffSource: "uncommitted" },
              onEmit: (ev) => {
                if (ev._tag === "AddedReviewComment") {
                  dispatchComposerContextChip(ev.chip)
                }
                return undefined
              }
            }),
            OAComposer(h, {
              key: "comp",
              props: {},
              onEmit: (ev) =>
                ev._tag === "Submitted" ? { _tag: "GotSubmit" as const, prompt: ev.prompt } : undefined
            }),
            h.div.attrs({ "data-testid": "submitted-out" }).children(model.lastSubmitted)
          )
      })

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* TestClock.adjust("50 millis")

        // Click a selectable diff line -> opens inline comment draft box
        yield* play.click(Locator.text("export const targetNeedle = true"))
        yield* play.expect(Locator.testId("diff-comment-draft")).toExist()

        // Enter review comment and submit to composer
        yield* play.type(Locator.testId("diff-comment-input"), "Validate empty name input")
        yield* play.click(Locator.testId("diff-comment-submit"))
        yield* TestClock.adjust("20 millis")

        // Saved annotation appears in diff AND ContextChip appears in OAComposer!
        yield* play.expect(Locator.testId("diff-comment-annotation")).toExist()
        yield* play.expect(Locator.testId("composer-context-chip")).toExist()

        // Type additional instructions and submit composer
        yield* play.type(Locator.testId("oa-composer-textarea"), "Please fix this.")
        yield* play.click(Locator.testId("oa-send-btn"))
        yield* TestClock.adjust("20 millis")

        assert.strictEqual(submittedPrompts.length, 1)
        assert.include(submittedPrompts[0]!, "[Diff Review src/greet.ts:")
        assert.include(submittedPrompts[0]!, "Validate empty name input")
        assert.include(submittedPrompts[0]!, "Please fix this.")
      }).pipe(Effect.provide(TestHost.layer()))
    })
  )

  it.effect("FileEditor supports CSV table preview, JSON preview, Markdown preview, read-only gate, inline edit save, and Desktop Open in Editor", () =>
    Effect.gen(function*() {
      const savedCalls: Array<{ readonly path: string; readonly content: string }> = []
      const openedDesktopPaths: Array<string> = []

      const CsvHost = Html.component({
        name: "CsvHost",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: Schema.TaggedStruct("Noop", {}),
        restore: false
      }).make({
        init: () => ({}),
        update: ($) => $,
        view: (h) =>
          FileEditor(h, {
            key: "csv-ed",
            props: {
              path: "data/metrics.csv",
              content: "name,score\nalpha,98\nbeta,42\n",
              language: "csv",
              bytes: 32,
              truncated: false,
              canEdit: false,
              isDesktop: true
            },
            onEmit: (ev) => {
              if (ev._tag === "RequestedOpenInEditor") {
                openedDesktopPaths.push(ev.path)
              }
              return undefined
            }
          })
      })

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(CsvHost, {})
        yield* play.expect(Locator.testId("file-csv-preview")).toExist()
        yield* play.expect(Locator.testId("file-readonly-badge")).toExist()
        yield* play.expect(Locator.text("alpha")).toExist()
        yield* play.type(Locator.testId("file-table-filter"), "beta")
        yield* play.expect(Locator.text("beta")).toExist()
        yield* play.expect(Locator.text("alpha")).toBeAbsent()
        yield* play.click(Locator.testId("file-open-in-editor"))
        assert.deepStrictEqual(openedDesktopPaths, ["data/metrics.csv"])
      }).pipe(Effect.provide(TestHost.layer()))

      const JsonHost = Html.component({
        name: "JsonHost",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: Schema.TaggedStruct("Noop", {}),
        restore: false
      }).make({
        init: () => ({}),
        update: ($) => $,
        view: (h) =>
          FileEditor(h, {
            key: "json-ed",
            props: {
              path: "config.json",
              content: '{"ok":true}',
              language: "json",
              bytes: 11,
              truncated: false,
              canEdit: true
            },
            onEmit: (ev) => {
              if (ev._tag === "RequestedSave") {
                savedCalls.push({ path: ev.path, content: ev.content })
              }
              return undefined
            }
          })
      })

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(JsonHost, {})
        yield* play.expect(Locator.testId("workspace-file-code")).toExist()
        yield* play.click(Locator.testId("file-mode-preview"))
        yield* play.expect(Locator.testId("file-json-preview")).toExist()
        yield* play.click(Locator.testId("file-mode-edit"))
        yield* play.type(Locator.testId("file-editor-textarea"), '{"ok":false}')
        yield* play.click(Locator.testId("file-editor-save"))
        assert.deepStrictEqual(savedCalls, [{ path: "config.json", content: '{"ok":false}' }])
      }).pipe(Effect.provide(TestHost.layer()))

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(FileEditor, {
          path: "README.md",
          content: "# Hello World\n\nParagraph text",
          language: "markdown",
          bytes: 30,
          truncated: false,
          canEdit: true
        })
        yield* play.expect(Locator.testId("workspace-file-code")).toExist()
        yield* play.click(Locator.testId("file-mode-preview"))
        yield* play.expect(Locator.testId("file-markdown-preview")).toExist()
        yield* play.expect(Locator.text("Hello World")).toExist()
      }).pipe(Effect.provide(TestHost.layer()))
    })
  )

  it.effect("GitActionsBar supports branch switch/create, worktree toggle, stacked commit/push/PR form, text generation, and hook log", () =>
    Effect.gen(function*() {
      const actions: Array<{
        readonly action: string
        readonly branch?: string | undefined
        readonly commitMessage?: string | undefined
      }> = []
      let generatedRequested = 0

      const GitHost = Html.component({
        name: "GitHost",
        props: Schema.Struct({}),
        model: Schema.Struct({}),
        message: Schema.TaggedStruct("Noop", {}),
        restore: false
      }).make({
        init: () => ({}),
        update: ($) => $,
        view: (h) =>
          GitActionsBar(h, {
            key: "git-bar",
            props: {
              status: sampleGitStatus,
              busy: false,
              generatedCommitMessage: "feat: update greet helper",
              generatedPrTitle: "Update greet helper",
              hookLines: [
                { stream: "stdout", text: "pre-commit: ok", hookName: "pre-commit", timestampMs: 1000 }
              ],
              lastPrUrl: "https://github.com/OpenAgentsInc/demo/pull/42",
              lastPrNumber: 42
            },
            onEmit: (ev) => {
              if (ev._tag === "RequestedAction") {
                actions.push({
                  action: ev.request.action,
                  branch: ev.request.branch,
                  commitMessage: ev.request.commitMessage
                })
              } else if (ev._tag === "RequestedGenerateText") {
                generatedRequested += 1
              }
              return undefined
            }
          })
      })

      yield* Effect.gen(function*() {
        const play = yield* HtmlPlay.make(GitHost, {})
        yield* play.expect(Locator.testId("git-actions-bar")).toExist()
        yield* play.expect(Locator.text("pre-commit: ok")).toExist()
        yield* play.expect(Locator.text("PR #42")).toExist()

        // Open branch switcher & create new branch
        yield* play.click(Locator.testId("git-branch-trigger"))
        yield* play.expect(Locator.testId("git-branch-popover")).toExist()
        yield* play.type(Locator.testId("git-create-branch-input"), "feat/new-branch")
        yield* play.click(Locator.testId("git-create-branch-btn"))
        assert.deepStrictEqual(actions[0], {
          action: "create_branch",
          branch: "feat/new-branch",
          commitMessage: undefined
        })

        // Toggle isolated worktree
        yield* play.click(Locator.testId("git-worktree-toggle"))
        assert.strictEqual(actions[1]!.action, "toggle_worktree")

        // Open stacked action menu -> select Commit, push & PR -> click Generate -> submit
        yield* play.click(Locator.testId("git-action-menu-trigger"))
        yield* play.click(Locator.testId("git-action-item-commit_push_pr"))
        yield* play.expect(Locator.testId("git-action-form")).toExist()
        yield* play.click(Locator.testId("git-generate-text-btn"))
        assert.strictEqual(generatedRequested, 1)
        yield* play.click(Locator.testId("git-action-submit-btn"))
        assert.strictEqual(actions[2]!.action, "commit_push_pr")
        assert.strictEqual(actions[2]!.commitMessage, "feat: update greet helper")
      }).pipe(Effect.provide(TestHost.layer()))
    })
  )

  it.effect("InspectorPane Activity Checkpoints supports Rewind conversation-only and revert-files", () =>
    Effect.gen(function*() {
      const rewindRequests: Array<{
        readonly restoreFiles: boolean
        readonly createHandoffFork: boolean
      }> = []
      const prevFetch = globalThis.fetch
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.includes("/checkpoints")) {
          return new Response(
            JSON.stringify({
              sessionId: "sess_ui_32",
              checkpoints: [
                {
                  turnId: "trn_1",
                  ordinal: 1,
                  ref: "refs/openagents/checkpoints/sess_ui_32/trn_1",
                  status: "ready",
                  capturedAtMs: 1700000001000,
                  promptPreview: "Add greeting helper",
                  fileCount: 2,
                  additions: 4,
                  deletions: 1
                }
              ],
              harness: "oa-worker",
              supportsConversationRollback: true,
              supportsPortableHandoffFork: true
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        if (url.includes("/rewind")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            restoreFiles: boolean
            createHandoffFork: boolean
          }
          rewindRequests.push({
            restoreFiles: body.restoreFiles,
            createHandoffFork: body.createHandoffFork
          })
          return new Response(
            JSON.stringify({
              ok: true,
              sessionId: "sess_ui_32",
              mode: body.createHandoffFork ? "handoff_fork" : "rewind",
              targetOrdinal: 1,
              targetTurnId: "trn_1",
              restoredFiles: body.restoreFiles,
              restoredPrompt: "Follow-up prompt",
              rolledBackTurnIds: ["trn_2"]
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        return new Response("{}", { status: 200 })
      }) as typeof fetch

      try {
        const testLayer = Layer.mergeAll(
          TestHost.layer(),
          WorkspaceDiffQuery.toLayer(() => Effect.succeed(sampleDiff)),
          WorkspaceTreeQuery.toLayer(() =>
            Effect.succeed({ cwd: "/workspace", dir: "", entries: [] })
          ),
          WorkspaceFileQuery.toLayer(({ path }) =>
            Effect.succeed({ path, content: "", truncated: false, bytes: 0, language: "text" })
          )
        )

        yield* Effect.gen(function*() {
          const play = yield* HtmlPlay.make(InspectorPane, {
            sessionId: "sess_ui_32",
            activeTab: "activity",
            snapshot: sampleSnapshot
          })
          yield* TestClock.adjust("50 millis")

          yield* play.click(Locator.testId("checkpoints-refresh-btn"))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("checkpoint-row-1")).toExist()
          yield* play.click(Locator.testId("checkpoint-rewind-btn"))
          yield* play.expect(Locator.testId("rewind-confirm-card")).toExist()
          yield* play.expect(Locator.testId("rewind-conv-only-btn")).toExist()
          yield* play.expect(Locator.testId("rewind-with-files-btn")).toExist()
          yield* play.click(Locator.testId("rewind-with-files-btn"))
          yield* TestClock.adjust("50 millis")
          yield* play.expect(Locator.testId("rewind-notice")).toExist()
          assert.deepStrictEqual(rewindRequests, [
            { restoreFiles: true, createHandoffFork: false }
          ])
        }).pipe(Effect.provide(testLayer))
      } finally {
        globalThis.fetch = prevFetch
      }
    })
  )

  it("strips raw git header boilerplate, middle-truncates long file paths preserving basename, and highlights code losslessly", () => {
    const rawPatch = [
      "diff --git a/deploy/sandbox/cloudbuild-canary.yaml b/deploy/sandbox/cloudbuild-canary.yaml",
      "new file mode 100644",
      "old mode 100644",
      "index 0000000..9abcdef 100644",
      "--- a/deploy/sandbox/cloudbuild-canary.yaml",
      "+++ b/deploy/sandbox/cloudbuild-canary.yaml",
      "@@ -1,2 +1,3 @@",
      " steps:",
      "-  # old comment",
      "+  - name: 'gcr.io/cloud-builders/docker' # build step",
      "+  timeout: 600"
    ].join("\n")

    const parsed = parseUnifiedDiffLines(rawPatch)
    assert.isFalse(parsed.some((l) => l.text.startsWith("diff --git")))
    assert.isFalse(parsed.some((l) => l.text.startsWith("index ")))
    assert.isFalse(parsed.some((l) => l.text.startsWith("--- ")))
    assert.isFalse(parsed.some((l) => l.text.startsWith("+++ ")))
    assert.isFalse(parsed.some((l) => l.text.startsWith("new file mode")))
    assert.isFalse(parsed.some((l) => l.text.startsWith("old mode")))
    assert.strictEqual(parsed.filter((l) => l.kind === "hunk").length, 1)
    assert.strictEqual(parsed.filter((l) => l.kind === "add").length, 2)
    assert.strictEqual(parsed.filter((l) => l.kind === "del").length, 1)

    // Middle truncation preserves basename for long paths and leaves short paths intact
    assert.strictEqual(
      middleTruncateFilePath("deploy/sandbox/cloudbuild-canary.yaml"),
      "deploy/…/cloudbuild-canary.yaml"
    )
    assert.strictEqual(
      middleTruncateFilePath("src/styles/variables-semantic.css"),
      "src/styles/variables-semantic.css"
    )
    assert.strictEqual(
      middleTruncateFilePath("packages/deep/nested/dir/super-important-file.tsx", 34),
      "…/super-important-file.tsx"
    )

    // Monochrome syntax tokenizer is lossless and classifies keywords, strings, comments, numbers, types
    const tsLine = `export const limit: number = 42 // "ok" SessionSnapshot`
    const tsTokens = tokenizeCodeLine(tsLine, "src/app.ts")
    assert.strictEqual(tsTokens.map((t) => t.text).join(""), tsLine)
    assert.isTrue(tsTokens.some((t) => t.kind === "keyword" && t.text === "export"))
    assert.isTrue(tsTokens.some((t) => t.kind === "keyword" && t.text === "const"))
    assert.isTrue(tsTokens.some((t) => t.kind === "type" && t.text === "number"))
    assert.isTrue(tsTokens.some((t) => t.kind === "number" && t.text === "42"))
    assert.isTrue(tsTokens.some((t) => t.kind === "comment" && t.text.includes("//")))

    const strLine = `const label: MyType = "hello world"`
    const strTokens = tokenizeCodeLine(strLine, "typescript")
    assert.strictEqual(strTokens.map((t) => t.text).join(""), strLine)
    assert.isTrue(strTokens.some((t) => t.kind === "type" && t.text === "MyType"))
    assert.isTrue(strTokens.some((t) => t.kind === "string" && t.text === '"hello world"'))

    // CSS hex literals must NOT be misclassified as hash comments
    const cssLine = "  --color-surface: #000000;"
    const cssTokens = tokenizeCodeLine(cssLine, "styles.css")
    assert.strictEqual(cssTokens.map((t) => t.text).join(""), cssLine)
    assert.isFalse(cssTokens.some((t) => t.kind === "comment"))
  })

  it.effect("DiffPanel and FileEditor render middle-truncated headers, stripped git boilerplate, and monochrome syntax spans", () =>
    Effect.gen(function*() {
      const longPath = "deploy/sandbox/cloudbuild-canary.yaml"
      const patch = [
        `diff --git a/${longPath} b/${longPath}`,
        "new file mode 100644",
        "index 0000000..1234567",
        `--- a/${longPath}`,
        `+++ b/${longPath}`,
        "@@ -0,0 +1,2 @@",
        "+steps: # canary",
        "+  - name: 'docker'"
      ].join("\n")

      const diffPlay = yield* HtmlPlay.make(DiffPanel, {
        files: [
          {
            path: longPath,
            status: "added",
            additions: 2,
            deletions: 0,
            patch
          }
        ],
        diffSource: "uncommitted"
      })
      yield* TestClock.adjust("20 millis")

      // Middle-truncated header keeps basename visible & strips raw git boilerplate
      yield* diffPlay.expect(Locator.text("deploy/…/cloudbuild-canary.yaml")).toExist()
      yield* diffPlay.expect(Locator.text("diff --git")).toBeAbsent()
      yield* diffPlay.expect(Locator.text("new file mode 100644")).toBeAbsent()
      yield* diffPlay.expect(Locator.text("index 0000000")).toBeAbsent()

      const hasTokenAttr = (node: TestHost.TestNode, tokenKind: string): boolean => {
        if (node._tag !== "Element") return false
        if (node.attrs["data-token"] === tokenKind) return true
        return node.children.some((c) => hasTokenAttr(c, tokenKind))
      }

      const diffRoot = diffPlay.root.get(Locator.testId("diff-panel"))
      assert.isTrue(hasTokenAttr(diffRoot, "keyword"))
      assert.isTrue(hasTokenAttr(diffRoot, "string"))
      assert.isTrue(hasTokenAttr(diffRoot, "comment"))

      // FileEditor Code view also renders monochrome syntax highlighting spans
      const editorPlay = yield* HtmlPlay.make(FileEditor, {
        path: "src/server/worker.ts",
        content: `export const maxRetries: number = 3 // retry cap\nconst msg: WorkerState = "ready"\n`,
        language: "typescript",
        bytes: 84,
        truncated: false,
        canEdit: true
      })
      yield* TestClock.adjust("20 millis")
      const codeNode = editorPlay.root.get(Locator.testId("workspace-file-code"))
      assert.strictEqual(codeNode.attrs?.["data-syntax-highlighted"], "true")
      assert.isTrue(hasTokenAttr(codeNode, "keyword"))
      assert.isTrue(hasTokenAttr(codeNode, "type"))
      assert.isTrue(hasTokenAttr(codeNode, "number"))
      assert.isTrue(hasTokenAttr(codeNode, "string"))
      assert.isTrue(hasTokenAttr(codeNode, "comment"))
    }).pipe(Effect.provide(TestHost.layer()))
  )
})
