import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  TasksModalController,
  createTasksModalDescriptor,
  readBoundedTaskOutputTail,
  type TasksModalEntry
} from "../src/tui/tasksModal.ts"
import {
  DiffModalController,
  buildDiffFileEntryFromTexts,
  buildTurnDiffSourcesFromRestoredTurns,
  createDiffModalDescriptor,
  parseGitDiffIntoFileEntries
} from "../src/tui/diffModal.ts"
import {
  CopyPickerController,
  createCopyPickerModalDescriptor,
  extractCopyableEntries,
  extractFencedCodeBlocks
} from "../src/tui/copyPicker.ts"
import {
  createResumePickerModalDescriptor,
  createResumePickerState,
  findSessionBodyMatchSnippet,
  getFilteredResumeSessions,
  loadSessionSearchIndex,
  persistSessionRename,
  reduceResumePickerKey
} from "../src/tui/resumePicker.ts"
import type { ModalKeyInput } from "../src/tui/modalPrimitives.ts"
import { DARKLIT_PSIONIC_THEME } from "../src/tui/theme.ts"
import { makeSessionId, makeToolCallId } from "../src/contracts/ids.ts"
import type { ChatMessage } from "../src/chat/provider.ts"
import type { RestoredSessionTurn, SavedSessionSummary } from "../src/chat/transcript.ts"

function k(
  name: string,
  opts: Partial<Omit<ModalKeyInput, "name">> = {}
): ModalKeyInput {
  return {
    name,
    sequence: opts.sequence ?? (name.length === 1 ? name : ""),
    ctrl: opts.ctrl ?? false,
    meta: opts.meta ?? false,
    shift: opts.shift ?? false
  }
}

const tempDirs: Array<string> = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-w3a-modals-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Wave 3A — /tasks modal (live output tail, scroll & x/k kill confirmation)", () => {
  it("tails live output from disk, scrolls tail, and requires confirmation before killing running tasks", () => {
    const dir = makeTempDir()
    const outFile = path.join(dir, "task-1.log")
    const lines = Array.from({ length: 20 }, (_, i) => `build step ${i + 1}: ok`)
    fs.writeFileSync(outFile, `${lines.join("\n")}\n`, "utf8")

    expect(readBoundedTaskOutputTail(outFile)).toHaveLength(20)

    const entries: ReadonlyArray<TasksModalEntry> = [
      {
        id: "bg-1",
        kind: "local_bash",
        status: "running",
        label: "pnpm test:watch",
        pid: 4242,
        startedAt: 1_000,
        outputFile: outFile
      },
      {
        id: "agent-2",
        kind: "subagent",
        status: "completed",
        label: "Explore codebase",
        startedAt: 1_000,
        finishedAt: 9_000,
        outputLines: ["Scanned 42 files", "Summary complete"]
      }
    ]

    const killed: Array<string> = []
    const { controller, descriptor } = createTasksModalDescriptor({
      entries,
      tailViewportLines: 5,
      nowMs: 12_000,
      onKillTask: (entry) => {
        killed.push(entry.id)
      }
    })

    expect(controller).toBeInstanceOf(TasksModalController)
    expect(controller.getState().tailLines).toHaveLength(20)
    // Auto-followed to bottom (20 - 5 = 15)
    expect(controller.getState().tailScrollOffset).toBe(15)
    expect(controller.getState().followOutput).toBe(true)

    // Scroll tail up via PageUp -> disengages follow
    descriptor.handleKey(k("pageup"))
    expect(controller.getState().tailScrollOffset).toBeLessThan(15)
    expect(controller.getState().followOutput).toBe(false)

    // Toggle detail view with Enter and exit with Esc
    descriptor.handleKey(k("return"))
    expect(controller.getState().viewMode).toBe("detail")
    descriptor.handleKey(k("escape"))
    expect(controller.getState().viewMode).toBe("split")

    // Press `k` to request kill confirmation, then cancel with `n`
    descriptor.handleKey(k("k"))
    expect(controller.getState().pendingKillEntry?.id).toBe("bg-1")
    descriptor.handleKey(k("n"))
    expect(controller.getState().pendingKillEntry).toBeUndefined()
    expect(killed).toEqual([])

    // Press `x` then `y` to confirm kill
    descriptor.handleKey(k("x"))
    expect(controller.getState().pendingKillEntry?.id).toBe("bg-1")
    descriptor.handleKey(k("y"))
    expect(killed).toEqual(["bg-1"])
    expect(controller.getState().killedTaskIds).toEqual(["bg-1"])
    expect(controller.getState().entries[0]?.status).toBe("stopped")

    // Attempting to kill an already-stopped task shows notice without confirmation
    descriptor.handleKey(k("x"))
    expect(controller.getState().pendingKillEntry).toBeUndefined()
    expect(controller.getState().notice).toContain("already stopped")
  })
})

describe("Wave 3A — /diff viewer modal (Myers syntax-tinted diffs, file switching & per-turn tabs)", () => {
  it("parses multi-file git diffs & per-turn diffs, switches files/sources, and scrolls Myers rows", () => {
    const rawGitDiff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 1111111..2222222 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,3 +1,4 @@",
      " export const alpha = 1",
      "-export const beta = 2",
      "+export const beta = 20",
      "+export const gamma = 30",
      " export const done = true",
      "diff --git a/src/b.py b/src/b.py",
      "--- a/src/b.py",
      "+++ b/src/b.py",
      "@@ -1,2 +1,2 @@",
      "-def greet(): return 'hi'",
      "+def greet(): return 'hello'"
    ].join("\n")

    const gitFiles = parseGitDiffIntoFileEntries(rawGitDiff)
    expect(gitFiles).toHaveLength(2)
    expect(gitFiles[0]?.filePath).toBe("src/a.ts")
    expect(gitFiles[0]?.language).toBe("typescript")
    expect(gitFiles[0]?.addedLines).toBe(2)
    expect(gitFiles[0]?.removedLines).toBe(1)
    expect(gitFiles[1]?.filePath).toBe("src/b.py")
    expect(gitFiles[1]?.language).toBe("python")

    const longOld = Array.from({ length: 30 }, (_, i) => `const line${i + 1} = ${i + 1}`).join("\n")
    const longNew = Array.from({ length: 30 }, (_, i) =>
      i === 15 ? `const line${i + 1} = ${i + 100}` : `const line${i + 1} = ${i + 1}`
    ).join("\n")
    const turnFile = buildDiffFileEntryFromTexts("src/long.ts", longOld, longNew, {
      contextLines: 8
    })

    const restoredTurns: ReadonlyArray<RestoredSessionTurn> = [
      {
        turn: 1,
        prompt: "Update constants",
        reasoning: "",
        reply: "Updated.",
        tools: [
          {
            id: makeToolCallId("call-1"),
            name: "edit",
            summary: "edit src/a.ts",
            ok: true,
            preview: "ok",
            durationMs: 12,
            diff: {
              filePath: "src/a.ts",
              toolName: "edit",
              addedLines: 1,
              removedLines: 1,
              summary: "Added 1 line, removed 1 line",
              hunks: [
                {
                  oldStart: 1,
                  oldCount: 2,
                  newStart: 1,
                  newCount: 2,
                  header: "@@ -1,2 +1,2 @@",
                  lines: [
                    { kind: "del", content: "const x = 1", oldLineNumber: 1 },
                    { kind: "add", content: "const x = 2", newLineNumber: 1 }
                  ]
                }
              ]
            }
          }
        ]
      }
    ]
    const turnSources = buildTurnDiffSourcesFromRestoredTurns(restoredTurns)
    expect(turnSources).toHaveLength(1)
    expect(turnSources[0]?.label).toBe("Turn 1")

    const { controller, descriptor } = createDiffModalDescriptor({
      sources: [
        { id: "uncommitted", label: "Uncommitted", kind: "uncommitted", files: [turnFile, ...gitFiles] },
        ...turnSources
      ],
      diffViewportLines: 6
    })

    expect(controller).toBeInstanceOf(DiffModalController)
    expect(controller.getSelectedFile()?.filePath).toBe("src/long.ts")

    // Verify Myers syntax-tinted render plan includes line numbers & word highlight
    const plan = controller.buildSelectedFileRenderPlan(DARKLIT_PSIONIC_THEME)
    expect(plan).toBeDefined()
    expect(plan!.gutterLayout.showLineNumbers).toBe(true)
    expect(plan!.rows.some((r) => r.hasWordHighlight)).toBe(true)

    // Scroll down in diff viewport
    descriptor.handleKey(k("down"))
    descriptor.handleKey(k("pagedown"))
    expect(controller.getState().diffScrollOffset).toBeGreaterThan(0)

    // Switch to next file via Right arrow (resets scroll to 0)
    descriptor.handleKey(k("right"))
    expect(controller.getSelectedFile()?.filePath).toBe("src/a.ts")
    expect(controller.getState().diffScrollOffset).toBe(0)

    // Switch to Turn 1 source via Tab
    descriptor.handleKey(k("tab"))
    expect(controller.getActiveSource().id).toBe("turn-1")
    expect(controller.getSelectedFile()?.filePath).toBe("src/a.ts")
  })
})

describe("Wave 3A — /copy picker modal (responses, fenced code blocks & unified clipboard)", () => {
  it("extracts backtick and tilde fenced blocks with language badges and copies via copyToClipboardUnified", () => {
    const assistantContent = [
      "Here are two snippets:",
      "",
      "```typescript",
      "export function add(a: number, b: number): number {",
      "  return a + b",
      "}",
      "```",
      "",
      "~~~bash",
      "pnpm --dir apps/psionic-code check",
      "~~~"
    ].join("\n")

    const blocks = extractFencedCodeBlocks(assistantContent)
    expect(blocks).toHaveLength(2)
    expect(blocks[0]?.language).toBe("typescript")
    expect(blocks[1]?.language).toBe("bash")

    const messages: ReadonlyArray<ChatMessage> = [
      { role: "user", content: "Show me add and check command" },
      { role: "assistant", content: assistantContent }
    ]
    const entries = extractCopyableEntries(messages)
    expect(entries).toHaveLength(3)
    expect(entries[0]?.kind).toBe("response")
    expect(entries[1]?.kind).toBe("code-block")
    expect(entries[1]?.language).toBe("typescript")
    expect(entries[2]?.kind).toBe("code-block")
    expect(entries[2]?.language).toBe("bash")

    const copiedTexts: Array<string> = []
    let resolved: unknown

    const { controller, descriptor } = createCopyPickerModalDescriptor({
      messages,
      clipboardOptions: {
        env: {},
        platform: "darwin",
        execFileSyncImpl: (_file, _args, opts) => {
          copiedTexts.push(opts.input)
        }
      },
      onResolve: (res) => {
        resolved = res
      }
    })

    expect(controller).toBeInstanceOf(CopyPickerController)

    // Filter to Code Blocks tab (`Tab`) and press `2` to instantly copy bash block
    descriptor.handleKey(k("tab"))
    expect(controller.getState().activeTab).toBe("code")
    expect(controller.getVisibleEntries()).toHaveLength(2)

    const out = descriptor.handleKey(k("2"))
    expect(out.handled && out.close).toBe(true)
    expect(copiedTexts).toEqual(["pnpm --dir apps/psionic-code check"])
    expect(resolved).toMatchObject({
      copied: true,
      entry: { language: "bash" },
      clipboardResult: { ok: true, method: "native" }
    })
  })
})

describe("Wave 3A — Upgraded /resume picker (deep-body search, Ctrl+B, Ctrl+W, Ctrl+R rename)", () => {
  it("searches deep transcript bodies, toggles Ctrl+B branch & Ctrl+W worktree filters, and performs Ctrl+R inline rename", () => {
    const dir = makeTempDir()
    const fileA = path.join(dir, "sess-a.jsonl")
    const fileB = path.join(dir, "sess-b.jsonl")

    fs.writeFileSync(
      fileA,
      [
        JSON.stringify({
          type: "session_start",
          ts: "2026-12-16T10:00:00Z",
          sessionId: "sess-a",
          cwd: "/repo/wt-a",
          gitBranch: "feat/modals"
        }),
        JSON.stringify({
          type: "user_prompt",
          ts: "2026-12-16T10:00:01Z",
          turn: 1,
          prompt: "General cleanup"
        }),
        JSON.stringify({
          type: "assistant_turn",
          ts: "2026-12-16T10:00:05Z",
          turn: 1,
          text: "Implemented MyersDiffSyntaxTinter with zero allocations."
        })
      ].join("\n") + "\n",
      "utf8"
    )
    fs.writeFileSync(
      fileB,
      [
        JSON.stringify({
          type: "session_start",
          ts: "2026-12-16T09:00:00Z",
          sessionId: "sess-b",
          cwd: "/other/project",
          gitBranch: "main"
        }),
        JSON.stringify({
          type: "user_prompt",
          ts: "2026-12-16T09:00:01Z",
          turn: 1,
          prompt: "Build release"
        })
      ].join("\n") + "\n",
      "utf8"
    )

    const sessions: ReadonlyArray<SavedSessionSummary> = [
      {
        sessionId: makeSessionId("sess-a"),
        filePath: fileA,
        cwd: "/repo/wt-a",
        provider: "psionic-pq4a",
        model: "local/pq4a",
        startedAt: "2026-12-16T10:00:00Z",
        updatedAt: "2026-12-16T10:05:00Z",
        turns: 2,
        firstPrompt: "General cleanup",
        totalTokens: 3200
      },
      {
        sessionId: makeSessionId("sess-b"),
        filePath: fileB,
        cwd: "/other/project",
        provider: "psionic-pq4a",
        model: "local/pq4a",
        startedAt: "2026-12-16T09:00:00Z",
        updatedAt: "2026-12-16T09:05:00Z",
        turns: 1,
        firstPrompt: "Build release",
        totalTokens: 1500
      }
    ]

    const idx = loadSessionSearchIndex(sessions)
    expect(idx.branches["sess-a"]).toBe("feat/modals")
    expect(idx.bodies["sess-a"]).toContain("MyersDiffSyntaxTinter")
    expect(findSessionBodyMatchSnippet(idx.bodies["sess-a"], "MyersDiffSyntaxTinter")).toContain(
      "MyersDiffSyntaxTinter"
    )

    let state = createResumePickerState({
      sessions,
      showAllProjects: true,
      currentBranch: "feat/modals",
      currentCwd: "/repo/wt-a",
      currentWorktreeRoot: "/repo",
      sessionBodies: idx.bodies,
      sessionTitles: idx.titles,
      sessionBranches: idx.branches
    })

    // 1. Deep-body search matches `MyersDiffSyntaxTinter` even though firstPrompt is "General cleanup"
    for (const ch of "myersdiff") {
      state = reduceResumePickerKey(state, { name: ch, sequence: ch }, 5).state
    }
    expect(getFilteredResumeSessions(state).map((s) => s.sessionId)).toEqual(["sess-a"])
    state = reduceResumePickerKey(state, { name: "escape" }, 5).state // clear search

    // 2. `Ctrl+B` branch filter toggle
    const branchToggle = reduceResumePickerKey(state, { name: "b", ctrl: true }, 5)
    expect(branchToggle.action).toEqual({ type: "toggle-branch-filter", enabled: true })
    state = branchToggle.state
    expect(getFilteredResumeSessions(state).map((s) => s.sessionId)).toEqual(["sess-a"])
    // Toggle branch filter back off
    state = reduceResumePickerKey(state, { name: "b", ctrl: true }, 5).state
    expect(getFilteredResumeSessions(state)).toHaveLength(2)

    // 3. `Ctrl+W` worktree / all-projects toggle (`all` -> `cwd` -> `worktree` -> `all`)
    const scope1 = reduceResumePickerKey(state, { name: "w", ctrl: true }, 5)
    expect(scope1.action).toEqual({ type: "toggle-worktree-scope", scope: "cwd" })
    expect(getFilteredResumeSessions(scope1.state).map((s) => s.sessionId)).toEqual(["sess-a"])

    const scope2 = reduceResumePickerKey(scope1.state, { name: "w", ctrl: true }, 5)
    expect(scope2.action).toEqual({ type: "toggle-worktree-scope", scope: "worktree" })
    expect(getFilteredResumeSessions(scope2.state).map((s) => s.sessionId)).toEqual(["sess-a"])

    const scope3 = reduceResumePickerKey(scope2.state, { name: "w", ctrl: true }, 5)
    expect(scope3.action).toEqual({ type: "toggle-worktree-scope", scope: "all" })
    expect(getFilteredResumeSessions(scope3.state)).toHaveLength(2)

    // 4. `Ctrl+R` inline session rename + persistence
    const onRenameSpy = vi.fn((session: SavedSessionSummary, title: string) => {
      persistSessionRename(session.filePath, title)
    })
    const { descriptor, getState } = createResumePickerModalDescriptor({
      initialState: scope3.state,
      onRenamePersist: onRenameSpy
    })

    descriptor.handleKey(k("r", { ctrl: true }))
    expect(getState().mode).toBe("rename")
    descriptor.handleKey(k("u", { ctrl: true }))
    for (const ch of "Wave 3A Modals") {
      descriptor.handleKey(k(ch === " " ? "space" : ch, { sequence: ch }))
    }
    descriptor.handleKey(k("return"))

    expect(getState().mode).toBe("list")
    expect(getState().sessionTitles?.["sess-a"]).toBe("Wave 3A Modals")
    expect(onRenameSpy).toHaveBeenCalledTimes(1)

    // Reloading search index picks up persisted rename from JSONL
    const reloaded = loadSessionSearchIndex(sessions)
    expect(reloaded.titles["sess-a"]).toBe("Wave 3A Modals")
  })
})
