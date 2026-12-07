// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, it } from "@effect/vitest"
import { afterAll, beforeAll } from "vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { ThreadWorkspaceView } from "../client/components/ThreadWorkspaceView.ts"
import {
  WorkspaceDiffQuery,
  WorkspaceFileQuery,
  WorkspaceTreeQuery
} from "../client/queries/WorkspaceQueries.ts"

const layer = Layer.mergeAll(
  WorkspaceDiffQuery.toLayer(() =>
    Effect.succeed({
      cwd: "/workspace",
      isGitRepo: true,
      branch: "ink-ladder",
      clean: false,
      files: [
        {
          path: "src/greet.ts",
          status: "modified" as const,
          additions: 1,
          deletions: 1,
          patch: "@@ -1,1 +1,1 @@\n-export const greet = 1\n+export const greet = 2"
        }
      ],
      rawDiff: ""
    })
  ),
  WorkspaceTreeQuery.toLayer(({ dir }) =>
    Effect.succeed({
      cwd: "/workspace",
      dir,
      entries: dir === ""
        ? [
          { name: "src", path: "src", kind: "dir" as const, size: 0 },
          { name: "README.md", path: "README.md", kind: "file" as const, size: 12 }
        ]
        : [{ name: "greet.ts", path: "src/greet.ts", kind: "file" as const, size: 24 }]
    })
  ),
  WorkspaceFileQuery.toLayer(({ path }) =>
    Effect.succeed({
      path,
      content: "export const greet = 2\n",
      truncated: false,
      bytes: 23,
      language: "typescript"
    })
  ),
  TestHost.layer()
)

describe("ThreadWorkspaceView", () => {
  // The git status call has no server here. The view shows the diff without the git bar.
  const realFetch = globalThis.fetch
  beforeAll(() => {
    globalThis.fetch = () => Promise.reject(new Error("offline"))
  })
  afterAll(() => {
    globalThis.fetch = realFetch
  })

  it.effect("Changes shows the diff of the thread's workspace", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(ThreadWorkspaceView, { sessionId: "sess_1", view: "changes" })
      yield* TestClock.adjust("50 millis")
      yield* play.expect(Locator.testId("thread-changes-view")).toExist()
      yield* play.expect(Locator.testId("diff-panel")).toExist()
      yield* play.expect(Locator.text("src/greet.ts")).toExist()
    }).pipe(Effect.provide(layer)))

  it.effect("Files lists the workspace, opens a folder, then a file, and goes back", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(ThreadWorkspaceView, { sessionId: "sess_1", view: "files" })
      yield* TestClock.adjust("50 millis")
      yield* play.expect(Locator.testId("ws-entry-README.md")).toExist()

      yield* play.click(Locator.testId("ws-entry-src"))
      yield* TestClock.adjust("50 millis")
      yield* play.expect(Locator.testId("ws-entry-greet.ts")).toExist()
      yield* play.expect(Locator.testId("files-up-btn")).toExist()

      yield* play.click(Locator.testId("ws-entry-greet.ts"))
      yield* TestClock.adjust("50 millis")
      yield* play.expect(Locator.testId("file-mode-code")).toExist()

      yield* play.click(Locator.testId("files-back-btn"))
      yield* TestClock.adjust("50 millis")
      yield* play.expect(Locator.testId("ws-entry-greet.ts")).toExist()
    }).pipe(Effect.provide(layer)))

  it.effect("says one line when there is no thread yet", () =>
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(ThreadWorkspaceView, { sessionId: "", view: "files" })
      yield* play.expect(Locator.testId("thread-view-empty")).toHaveText("Send a prompt first.")
    }).pipe(Effect.provide(layer)))
})
