import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { afterEach, describe, expect, it } from "vitest"
import {
  ChatSession,
  NestedInstructionTracker,
  createDefaultWorkspaceTools,
  type ChatEndpoint,
  type ChatTurnEvent
} from "../src/index.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeTestEndpoint(): ChatEndpoint {
  return {
    provider: "local",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:19999/v1",
    model: "test-model",
    apiKey: "test-key"
  }
}

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const payload = `${chunks.map((c) => `data: ${c}\n\n`).join("")}data: [DONE]\n\n`
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

function makeReadToolCallResponse(callId: string, filePath: string): Response {
  return makeSseResponse([
    JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: "function",
                function: {
                  name: "read",
                  arguments: JSON.stringify({ filePath })
                }
              }
            ]
          }
        }
      ]
    })
  ])
}

function makeFinalTextResponse(text: string): Response {
  return makeSseResponse([JSON.stringify({ choices: [{ delta: { content: text } }] })])
}

function createFixtureRepo(): string {
  const repo = makeTempDir("oa-14783-repo-")
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true })
  fs.mkdirSync(path.join(repo, "apps", "desktop"), { recursive: true })
  fs.mkdirSync(path.join(repo, "packages", "foo"), { recursive: true })
  fs.mkdirSync(path.join(repo, "packages", "foo", ".openagents"), { recursive: true })

  fs.writeFileSync(
    path.join(repo, "AGENTS.md"),
    "# Root Repo Instructions\nROOT_AGENTS_SENTINEL_14783\n",
    "utf8"
  )
  fs.symlinkSync("AGENTS.md", path.join(repo, "CLAUDE.md"))
  fs.writeFileSync(path.join(repo, "README.md"), "# Fixture Repo\n", "utf8")
  fs.writeFileSync(
    path.join(repo, "apps", "desktop", "package.json"),
    JSON.stringify({ name: "@openagentsinc/desktop", version: "1.0.0" }, null, 2) + "\n",
    "utf8"
  )
  fs.writeFileSync(
    path.join(repo, "packages", "foo", "AGENTS.md"),
    "# Foo Nested Instructions\nFOO_NESTED_AGENTS_SENTINEL_14783\n",
    "utf8"
  )
  fs.writeFileSync(
    path.join(repo, "packages", "foo", "gotchas.md"),
    "FOO_NESTED_GOTCHA_SENTINEL_14783\n",
    "utf8"
  )
  fs.writeFileSync(
    path.join(repo, "packages", "foo", "bar.ts"),
    "export const bar = 42\n",
    "utf8"
  )
  fs.writeFileSync(
    path.join(repo, "packages", "foo", "baz.ts"),
    "export const baz = 99\n",
    "utf8"
  )
  return repo
}

async function runSequentialReads(
  session: ChatSession,
  pathsToRead: ReadonlyArray<string>
): Promise<ReadonlyArray<{ readonly role: string; readonly content: string }>> {
  const capturedRequests: Array<{
    readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }>
  }> = []
  let callIdx = 0
  const fetchMock: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      messages: Array<{ role: string; content: string }>
    }
    capturedRequests.push({ messages: body.messages })
    const idx = callIdx
    callIdx += 1
    if (idx < pathsToRead.length) {
      return makeReadToolCallResponse(`call_read_${idx + 1}`, pathsToRead[idx]!)
    }
    return makeFinalTextResponse("Done reading files.")
  }

  const events: Array<ChatTurnEvent> = []
  await Effect.runPromise(
    Stream.runForEach(session.streamTurn("Read requested files", { fetchImpl: fetchMock }), (ev) =>
      Effect.sync(() => {
        events.push(ev)
      })
    )
  )

  expect(capturedRequests).toHaveLength(pathsToRead.length + 1)
  return capturedRequests[capturedRequests.length - 1]!.messages.filter((m) => m.role === "tool")
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #14783 — NestedInstructionTracker self-read deduplication and subagent/bare scoping", () => {
  it("unit: skips self-injection when touching an instruction/gotcha file directly (including symlinks) and marks it seen", () => {
    const repo = createFixtureRepo()
    fs.writeFileSync(
      path.join(repo, "packages", "foo", ".openagents", "instructions.md"),
      "FOO_DOT_OPENAGENTS_INSTR_14783\n",
      "utf8"
    )

    // Root AGENTS.md via symlink CLAUDE.md
    const rootTracker = new NestedInstructionTracker({ cwd: repo })
    const onRootSymlink = rootTracker.recordTouchedPath("CLAUDE.md")
    expect(onRootSymlink.instructions).toHaveLength(0)
    expect(onRootSymlink.formattedBlock).toBe("")
    // Subsequent read in root does not inject root AGENTS.md since it was already read directly
    const onReadme = rootTracker.recordTouchedPath("README.md")
    expect(onReadme.instructions).toHaveLength(0)
    expect(onReadme.formattedBlock).toBe("")

    // Nested AGENTS.md, .openagents/instructions.md, and gotchas.md direct touches
    const nestedTracker = new NestedInstructionTracker({
      cwd: repo,
      initialInstructionPaths: [path.join(repo, "AGENTS.md")]
    })
    const onNestedAgents = nestedTracker.recordTouchedPath("packages/foo/AGENTS.md")
    expect(onNestedAgents.instructions.map((i) => i.relativePath)).not.toContain(
      path.join("packages", "foo", "AGENTS.md")
    )
    // Touching packages/foo/gotchas.md directly does not self-inject gotchas.md
    const gotchaTracker = new NestedInstructionTracker({
      cwd: repo,
      initialInstructionPaths: [
        path.join(repo, "AGENTS.md"),
        path.join(repo, "packages", "foo", "AGENTS.md"),
        path.join(repo, "packages", "foo", ".openagents", "instructions.md")
      ]
    })
    const onGotcha = gotchaTracker.recordTouchedPath("packages/foo/gotchas.md")
    expect(onGotcha.gotchas).toHaveLength(0)
    expect(onGotcha.formattedBlock).toBe("")
    const onSibling = gotchaTracker.recordTouchedPath("packages/foo/bar.ts")
    expect(onSibling.gotchas).toHaveLength(0)
    expect(onSibling.formattedBlock).toBe("")

    // Touching packages/foo/.openagents/instructions.md directly does not self-inject it
    const dotInstrTracker = new NestedInstructionTracker({
      cwd: repo,
      initialInstructionPaths: [
        path.join(repo, "AGENTS.md"),
        path.join(repo, "packages", "foo", "AGENTS.md")
      ],
      initialGotchaPaths: [path.join(repo, "packages", "foo", "gotchas.md")]
    })
    const onDotInstr = dotInstrTracker.recordTouchedPath("packages/foo/.openagents/instructions.md")
    expect(onDotInstr.instructions).toHaveLength(0)
    expect(onDotInstr.formattedBlock).toBe("")
    const onBarAfterDot = dotInstrTracker.recordTouchedPath("packages/foo/bar.ts")
    expect(onBarAfterDot.instructions).toHaveLength(0)
  })

  it("unit: disabled=true suppresses all nested injections and onlyStrictlyBelowCwd=true skips cwd..repoRoot ancestors", () => {
    const repo = createFixtureRepo()
    fs.mkdirSync(path.join(repo, "apps", "desktop", "src"), { recursive: true })
    fs.writeFileSync(
      path.join(repo, "apps", "desktop", "AGENTS.md"),
      "DESKTOP_CWD_AGENTS_14783\n",
      "utf8"
    )
    fs.writeFileSync(
      path.join(repo, "apps", "desktop", "src", "AGENTS.md"),
      "DESKTOP_SRC_SUBDIR_AGENTS_14783\n",
      "utf8"
    )
    fs.writeFileSync(path.join(repo, "apps", "desktop", "src", "main.ts"), "export {}\n", "utf8")

    const disabledTracker = new NestedInstructionTracker({ cwd: repo, disabled: true })
    expect(disabledTracker.isDisabled()).toBe(true)
    const disabledHit = disabledTracker.recordTouchedPath("packages/foo/bar.ts")
    expect(disabledHit.instructions).toHaveLength(0)
    expect(disabledHit.gotchas).toHaveLength(0)
    expect(disabledHit.formattedBlock).toBe("")

    // Subdirectory cwd inside repo: skips both repoRoot/AGENTS.md and apps/desktop/AGENTS.md,
    // while still allowing strictly nested apps/desktop/src/AGENTS.md
    const subCwdTracker = new NestedInstructionTracker({
      cwd: path.join(repo, "apps", "desktop"),
      onlyStrictlyBelowCwd: true
    })
    const onPkg = subCwdTracker.recordTouchedPath("package.json")
    expect(onPkg.instructions).toHaveLength(0)
    expect(onPkg.formattedBlock).toBe("")

    const onMain = subCwdTracker.recordTouchedPath("src/main.ts")
    expect(onMain.instructions).toHaveLength(1)
    expect(onMain.instructions[0]!.content).toContain("DESKTOP_SRC_SUBDIR_AGENTS_14783")
    expect(onMain.formattedBlock).not.toContain("ROOT_AGENTS_SENTINEL_14783")
    expect(onMain.formattedBlock).not.toContain("DESKTOP_CWD_AGENTS_14783")
  })

  it("depth === 0 reading AGENTS.md directly does NOT duplicate it inside <nested_workspace_instructions>", async () => {
    const repo = createFixtureRepo()
    const fakeHome = makeTempDir("oa-14783-home-")
    const memDir = makeTempDir("oa-14783-mem-")

    const session = new ChatSession(
      makeTestEndpoint(),
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      repo,
      undefined,
      {
        homeDir: fakeHome,
        memoryDir: memDir,
        managedInstructionsPath: path.join(fakeHome, "no-managed.md"),
        enableMemoryExtraction: false,
        enableMemoryConsolidation: false,
        enableBackgroundReviews: false,
        decisionSettings: { enabled: false }
      }
    )

    try {
      const toolMessages = await runSequentialReads(session, ["AGENTS.md"])
      expect(toolMessages).toHaveLength(1)
      expect(toolMessages[0]!.content).toContain("ROOT_AGENTS_SENTINEL_14783")
      expect(toolMessages[0]!.content).not.toContain("<nested_workspace_instructions")
      expect(toolMessages[0]!.content.split("ROOT_AGENTS_SENTINEL_14783").length - 1).toBe(1)
    } finally {
      session.disposeLsp()
      await session.disposeTasks()
    }
  })

  it("depth === 0 reading nested packages/foo/AGENTS.md directly does NOT duplicate it, and reading packages/foo/bar.ts afterward does NOT re-inject it", async () => {
    const repo = createFixtureRepo()
    const fakeHome = makeTempDir("oa-14783-home-")
    const memDir = makeTempDir("oa-14783-mem-")

    const session = new ChatSession(
      makeTestEndpoint(),
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      repo,
      undefined,
      {
        homeDir: fakeHome,
        memoryDir: memDir,
        managedInstructionsPath: path.join(fakeHome, "no-managed.md"),
        enableMemoryExtraction: false,
        enableMemoryConsolidation: false,
        enableBackgroundReviews: false,
        decisionSettings: { enabled: false }
      }
    )

    try {
      const toolMessages = await runSequentialReads(session, [
        "packages/foo/AGENTS.md",
        "packages/foo/bar.ts"
      ])
      expect(toolMessages).toHaveLength(2)

      // First read: direct read of packages/foo/AGENTS.md — content appears once, NOT inside <nested_workspace_instructions>
      expect(toolMessages[0]!.content).toContain("FOO_NESTED_AGENTS_SENTINEL_14783")
      expect(toolMessages[0]!.content).not.toContain("<nested_workspace_instructions")
      expect(toolMessages[0]!.content.split("FOO_NESTED_AGENTS_SENTINEL_14783").length - 1).toBe(1)

      // Second read: sibling file in packages/foo/ — AGENTS.md must NOT be re-injected
      expect(toolMessages[1]!.content).toContain("export const bar = 42")
      expect(toolMessages[1]!.content).not.toContain("<nested_workspace_instructions")
      expect(toolMessages[1]!.content).not.toContain("FOO_NESTED_AGENTS_SENTINEL_14783")
    } finally {
      session.disposeLsp()
      await session.disposeTasks()
    }
  })

  it("depth > 0 subagent reading AGENTS.md or apps/desktop/package.json does NOT get root AGENTS.md injected", async () => {
    const repo = createFixtureRepo()
    const fakeHome = makeTempDir("oa-14783-home-")
    const memDir = makeTempDir("oa-14783-mem-")

    const subagentSession = new ChatSession(
      makeTestEndpoint(),
      "You are a focused explore subagent.",
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      repo,
      undefined,
      {
        depth: 1,
        enableSubagents: false,
        enablePlugins: false,
        homeDir: fakeHome,
        memoryDir: memDir,
        managedInstructionsPath: path.join(fakeHome, "no-managed.md"),
        enableMemoryExtraction: false,
        enableMemoryConsolidation: false,
        enableBackgroundReviews: false,
        decisionSettings: { enabled: false }
      }
    )

    try {
      expect(subagentSession.getWorkspaceInstructionFiles()).toHaveLength(0)

      const toolMessages = await runSequentialReads(subagentSession, [
        "apps/desktop/package.json",
        "AGENTS.md",
        "packages/foo/bar.ts"
      ])
      expect(toolMessages).toHaveLength(3)

      // Reading apps/desktop/package.json MUST NOT inject root AGENTS.md
      expect(toolMessages[0]!.content).toContain("@openagentsinc/desktop")
      expect(toolMessages[0]!.content).not.toContain("ROOT_AGENTS_SENTINEL_14783")
      expect(toolMessages[0]!.content).not.toContain("<nested_workspace_instructions")

      // Reading AGENTS.md directly in subagent MUST NOT duplicate it inside <nested_workspace_instructions>
      expect(toolMessages[1]!.content).toContain("ROOT_AGENTS_SENTINEL_14783")
      expect(toolMessages[1]!.content).not.toContain("<nested_workspace_instructions")
      expect(toolMessages[1]!.content.split("ROOT_AGENTS_SENTINEL_14783").length - 1).toBe(1)

      // Truly nested subdirectory instructions strictly below cwd still inject for subagents,
      // without leaking root AGENTS.md
      expect(toolMessages[2]!.content).toContain("FOO_NESTED_AGENTS_SENTINEL_14783")
      expect(toolMessages[2]!.content).toContain("FOO_NESTED_GOTCHA_SENTINEL_14783")
      expect(toolMessages[2]!.content).not.toContain("ROOT_AGENTS_SENTINEL_14783")
    } finally {
      subagentSession.disposeLsp()
      await subagentSession.disposeTasks()
    }
  })

  it("depth === 0 with explicit systemPrompt does NOT inject root AGENTS.md on read or duplicate AGENTS.md", async () => {
    const repo = createFixtureRepo()
    const fakeHome = makeTempDir("oa-14783-home-")
    const memDir = makeTempDir("oa-14783-mem-")

    const customPromptSession = new ChatSession(
      makeTestEndpoint(),
      "Custom explicit system prompt.",
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      repo,
      undefined,
      {
        homeDir: fakeHome,
        memoryDir: memDir,
        managedInstructionsPath: path.join(fakeHome, "no-managed.md"),
        enableMemoryExtraction: false,
        enableMemoryConsolidation: false,
        enableBackgroundReviews: false,
        decisionSettings: { enabled: false }
      }
    )

    try {
      expect(customPromptSession.getWorkspaceInstructionFiles()).toHaveLength(0)

      const toolMessages = await runSequentialReads(customPromptSession, [
        "apps/desktop/package.json",
        "AGENTS.md"
      ])
      expect(toolMessages).toHaveLength(2)

      expect(toolMessages[0]!.content).not.toContain("ROOT_AGENTS_SENTINEL_14783")
      expect(toolMessages[0]!.content).not.toContain("<nested_workspace_instructions")

      expect(toolMessages[1]!.content).toContain("ROOT_AGENTS_SENTINEL_14783")
      expect(toolMessages[1]!.content).not.toContain("<nested_workspace_instructions")
      expect(toolMessages[1]!.content.split("ROOT_AGENTS_SENTINEL_14783").length - 1).toBe(1)
    } finally {
      customPromptSession.disposeLsp()
      await customPromptSession.disposeTasks()
    }
  })

  it("bareIsolation.skipInstructions disables nested instruction and gotcha injection completely", async () => {
    const repo = createFixtureRepo()
    const fakeHome = makeTempDir("oa-14783-home-")
    const memDir = makeTempDir("oa-14783-mem-")

    const bareSession = new ChatSession(
      makeTestEndpoint(),
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      repo,
      undefined,
      {
        bare: true,
        homeDir: fakeHome,
        memoryDir: memDir,
        managedInstructionsPath: path.join(fakeHome, "no-managed.md"),
        enableMemoryExtraction: false,
        enableMemoryConsolidation: false,
        enableBackgroundReviews: false,
        decisionSettings: { enabled: false }
      }
    )

    try {
      expect(bareSession.getBareIsolation().skipInstructions).toBe(true)
      expect(bareSession.getWorkspaceInstructionFiles()).toHaveLength(0)
      expect(bareSession.getNestedInstructionTracker().isDisabled()).toBe(true)

      const toolMessages = await runSequentialReads(bareSession, [
        "apps/desktop/package.json",
        "packages/foo/bar.ts",
        "AGENTS.md"
      ])
      expect(toolMessages).toHaveLength(3)

      expect(toolMessages[0]!.content).not.toContain("ROOT_AGENTS_SENTINEL_14783")
      expect(toolMessages[0]!.content).not.toContain("<nested_workspace_instructions")
      expect(toolMessages[1]!.content).not.toContain("FOO_NESTED_AGENTS_SENTINEL_14783")
      expect(toolMessages[1]!.content).not.toContain("FOO_NESTED_GOTCHA_SENTINEL_14783")
      expect(toolMessages[1]!.content).not.toContain("<nested_workspace_instructions")
      expect(toolMessages[1]!.content).not.toContain("<nested_gotchas")
      expect(toolMessages[2]!.content).toContain("ROOT_AGENTS_SENTINEL_14783")
      expect(toolMessages[2]!.content).not.toContain("<nested_workspace_instructions")
      expect(toolMessages[2]!.content.split("ROOT_AGENTS_SENTINEL_14783").length - 1).toBe(1)
    } finally {
      bareSession.disposeLsp()
      await bareSession.disposeTasks()
    }
  })

  it("depth === 0 reading a file in a subdirectory with nested AGENTS.md still injects it exactly once (no regression)", async () => {
    const repo = createFixtureRepo()
    const fakeHome = makeTempDir("oa-14783-home-")
    const memDir = makeTempDir("oa-14783-mem-")

    const session = new ChatSession(
      makeTestEndpoint(),
      undefined,
      [],
      "local",
      undefined,
      createDefaultWorkspaceTools(),
      repo,
      undefined,
      {
        homeDir: fakeHome,
        memoryDir: memDir,
        managedInstructionsPath: path.join(fakeHome, "no-managed.md"),
        enableMemoryExtraction: false,
        enableMemoryConsolidation: false,
        enableBackgroundReviews: false,
        decisionSettings: { enabled: false }
      }
    )

    try {
      const toolMessages = await runSequentialReads(session, [
        "packages/foo/bar.ts",
        "packages/foo/baz.ts"
      ])
      expect(toolMessages).toHaveLength(2)

      // First read injects nested AGENTS.md and gotchas.md once (and NOT root AGENTS.md)
      expect(toolMessages[0]!.content).toContain("<nested_workspace_instructions")
      expect(toolMessages[0]!.content).toContain("FOO_NESTED_AGENTS_SENTINEL_14783")
      expect(toolMessages[0]!.content).toContain("<nested_gotchas")
      expect(toolMessages[0]!.content).toContain("FOO_NESTED_GOTCHA_SENTINEL_14783")
      expect(toolMessages[0]!.content).not.toContain("ROOT_AGENTS_SENTINEL_14783")

      // Second read in the same subdirectory does NOT re-inject them
      expect(toolMessages[1]!.content).toContain("export const baz = 99")
      expect(toolMessages[1]!.content).not.toContain("<nested_workspace_instructions")
      expect(toolMessages[1]!.content).not.toContain("FOO_NESTED_AGENTS_SENTINEL_14783")
      expect(toolMessages[1]!.content).not.toContain("<nested_gotchas")
    } finally {
      session.disposeLsp()
      await session.disposeTasks()
    }
  })
})
