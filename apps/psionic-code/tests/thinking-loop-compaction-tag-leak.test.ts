import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Stream } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildCompactBenchSummary,
  extractActiveUserGoal,
  extractUserSecurityConstraints,
  type CompactableMessage
} from "@openagentsinc/agent/oaHarnessCore.ts"
import { FileStateCache, computeFileContentHash } from "@openagentsinc/agent/tools/fileStateCache.ts"
import {
  collectRecentFilesForRestoration,
  trimSystemPromptForOverflow
} from "../src/chat/compaction.ts"
import {
  buildAbortedTurnHistoryCommit,
  createThinkTagSplitter,
  detectOutputRepetitionLoop,
  detectReasoningRepetitionLoop,
  findTrailingPeriodicRepeat,
  sanitizeStreamedReasoningChunk,
  serializeOpenAiMessages,
  streamChatTurn,
  stripTrailingRepetitionLoop,
  USER_INTERRUPTED_TURN_NOTE,
  type ChatEndpoint
} from "../src/chat/provider.ts"
import {
  ChatSession,
  sanitizeAssistantOutputText
} from "../src/chat/session.ts"
import {
  responseAsksConfirmationForDeferredEdits,
  responseAsksConfirmationToCommitOrPush,
  userPromptForbidsCommitOrPush,
  userPromptRequestsDirectAction,
  workspaceInstructionsRequireAutoCommitPush
} from "../src/chat/turnLoop.ts"
import { stripPromptXmlTags } from "../src/tui/markdown.ts"
import { sanitizeThinkingDisplayContent } from "../src/tui/thinkingBlock.ts"

const tempDirs: Array<string> = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-loop-fix-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

function sseResponse(events: ReadonlyArray<Record<string, unknown>>): Response {
  const body = `${events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join("")}data: [DONE]\n\n`
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const LOCAL_PQ4A: ChatEndpoint = {
  provider: "psionic-pq4a",
  protocol: "openai",
  baseUrl: "http://127.0.0.1:8093/v1",
  model: "local/pq4a"
}

describe("thinking-loop, compaction-goal corruption, and leaked XML tag regression suite", () => {
  it("strips doubled <<think>, variant <thinking>/<thought>, and orphan </think> without leaking into main chat", () => {
    const splitter = createThinkTagSplitter()
    const parts = [
      ...splitter.push("<<th"),
      ...splitter.push("ink>First thought.<think>Nested.</thi"),
      ...splitter.push("nk>Hello "),
      ...splitter.push("</think>"),
      ...splitter.push("<thinking>Hidden second thought</thinking>"),
      ...splitter.push("world"),
      ...splitter.push("<thought>Hidden third</thought>!"),
      ...splitter.flush()
    ]
    const reasoning = parts
      .filter((p) => p.kind === "reasoning")
      .map((p) => p.text)
      .join("")
    const delta = parts
      .filter((p) => p.kind === "delta")
      .map((p) => p.text)
      .join("")

    expect(reasoning).toBe("First thought.Nested.Hidden second thoughtHidden third")
    expect(delta).toBe("Hello world!")
    expect(delta).not.toContain("<")
    expect(delta).not.toContain("thought")
  })

  it("strips leaked urn:\\n<<think> prefixes in streamed reasoning and thinking block display", () => {
    const raw = 'urn:\n<<think>The user is saying "the psi symbol is below the first line".'
    expect(sanitizeStreamedReasoningChunk(raw, true)).toBe(
      'The user is saying "the psi symbol is below the first line".'
    )
    expect(sanitizeThinkingDisplayContent(raw)).toBe(
      'The user is saying "the psi symbol is below the first line".'
    )
  })

  it("detects runaway repetition loops in reasoning and breaks the stream so ChatSession recovers at low effort", async () => {
    const loopSentence =
      "Wait — let me re-read welcomeCard.ts and check git log for the previous emblem layout before making any edits. "
    const loopingReasoning = loopSentence.repeat(12)
    expect(detectReasoningRepetitionLoop(loopingReasoning)).toBe(true)
    expect(detectReasoningRepetitionLoop("Short normal reasoning about welcomeRow.")).toBe(false)

    // 1. Direct streamChatTurn check: aborts early with finishReason=thinking_loop & truncated=true
    const streamChunks = Array.from({ length: 20 }, () => ({
      choices: [{ delta: { reasoning_content: loopSentence }, finish_reason: null }]
    }))
    let doneEvent:
      | {
          readonly truncated?: boolean | undefined
          readonly finishReason?: string | undefined
          readonly reasoning: string
        }
      | undefined
    await Effect.runPromise(
      streamChatTurn(LOCAL_PQ4A, [{ role: "user", content: "fix welcomeRow" }], {
        fetchImpl: async () => sseResponse(streamChunks)
      }).pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            if (ev._tag === "Done") {
              doneEvent = {
                truncated: ev.truncated,
                finishReason: ev.finishReason,
                reasoning: ev.reasoning
              }
            }
          })
        )
      )
    )
    expect(doneEvent?.truncated).toBe(true)
    expect(doneEvent?.finishReason).toBe("thinking_loop")
    expect(doneEvent!.reasoning.length).toBeLessThan(loopSentence.length * 16)

    // 2. End-to-end ChatSession recovery: retries at low effort and strips leaked <summary> wrapper
    const seenEfforts: Array<string | undefined> = []
    let callCount = 0
    const fakeFetch: typeof fetch = async (_url, init) => {
      callCount += 1
      if (typeof init?.body === "string") {
        const parsed = JSON.parse(init.body) as { reasoning_effort?: string }
        seenEfforts.push(parsed.reasoning_effort)
      }
      if (callCount === 1) {
        return sseResponse(streamChunks)
      }
      return sseResponse([
        {
          choices: [
            {
              delta: {
                reasoning_content: "Recovered cleanly.",
                content:
                  "<summary>\nRestored the side-by-side welcomeRow layout in welcomeCard.ts.\n</summary>"
              },
              finish_reason: "stop"
            }
          ]
        }
      ])
    }

    const session = new ChatSession(
      LOCAL_PQ4A,
      "You are a concise coding assistant.",
      [],
      "local",
      undefined,
      undefined,
      process.cwd(),
      undefined,
      { permissionMode: "bypassPermissions", watchSettings: false, reasoningEffort: "high" }
    )

    let finalText = ""
    await Effect.runPromise(
      session.streamTurn("restore welcomeRow", { fetchImpl: fakeFetch }).pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            if (ev._tag === "Done") finalText = ev.text
          })
        )
      )
    )
    expect(callCount).toBe(2)
    expect(seenEfforts[1]).toBe("low")
    expect(finalText).toBe("Restored the side-by-side welcomeRow layout in welcomeCard.ts.")
    expect(finalText).not.toContain("<summary>")
    expect(finalText).not.toContain("</summary>")
  })

  it("sanitizes leaked <summary>, <think>, and compaction XML tags while preserving code fences and inline code", () => {
    const raw = [
      "<summary>",
      "## Done",
      "<think>leaked internal thought</think>",
      "<conversation-checkpoint><summary>stale</summary></conversation-checkpoint>",
      "<post_compaction_restoration mode=\"auto\">file dump</post_compaction_restoration>",
      "Keep `<summary>inline</summary>` and real prose.",
      "```xml",
      "<summary>kept inside fence</summary>",
      "```",
      "</summary>"
    ].join("\n")

    for (const cleaned of [sanitizeAssistantOutputText(raw), stripPromptXmlTags(raw)]) {
      expect(cleaned).toContain("## Done")
      expect(cleaned).toContain("Keep `<summary>inline</summary>` and real prose.")
      expect(cleaned).toContain("<summary>kept inside fence</summary>")
      expect(cleaned).not.toContain("leaked internal thought")
      expect(cleaned).not.toContain("file dump")
      expect(cleaned).not.toContain("<conversation-checkpoint>")
      expect(cleaned).not.toContain("<post_compaction_restoration")
      expect(cleaned.startsWith("## Done")).toBe(true)
      expect(cleaned.endsWith("```")).toBe(true)
      expect(cleaned).not.toMatch(/^<summary>$/m)
      expect(cleaned).not.toMatch(/^<\/summary>$/m)
    }
  })

  it("never overwrites Active User Goal or Security Constraints with synthetic mid-turn ledger or post_compaction_restoration messages", () => {
    const realGoal =
      "find the header welcome card where the psi symbol is under the first line and put it back side-by-side"
    const messages: ReadonlyArray<CompactableMessage> = [
      { role: "user", text: realGoal },
      {
        role: "assistant",
        text: "<mid_turn_compacted_ledger>\nArchived 1 earlier tool round\n</mid_turn_compacted_ledger>"
      },
      {
        role: "user",
        text: "Earlier rounds compacted into the ledger above. Continue directly from the preserved state and recent rounds."
      },
      {
        role: "user",
        text: [
          '<post_compaction_restoration mode="auto">',
          "Working state restored after context compaction:",
          '<restored_files count="1">',
          '<restored_file path="apps/psionic-code/src/tui/chromeHelpers.ts" op="read" offset="540" limit="120">',
          "/** Strictly local diagnostics only. */",
          "export const x = 1",
          "</restored_file>",
          "</restored_files>",
          "</post_compaction_restoration>"
        ].join("\n")
      }
    ]

    expect(extractActiveUserGoal(messages)).toBe(realGoal)
    expect(extractUserSecurityConstraints(messages)).toEqual([])

    const built = buildCompactBenchSummary({
      messages,
      cwd: "/workspace",
      trackedFiles: [],
      trackedCmds: [],
      editEpoch: 0,
      includeMemTrace: false,
      includeWorkingSet: false,
      contextWindowTokens: 32_768
    })
    expect(built.summary).toContain(`## Active User Goal (Immutable)\nCurrent user request:\n${realGoal}`)
    expect(built.summary).not.toContain("Strictly local diagnostics only")
    expect(built.summary).not.toContain("Current user request:\nEarlier rounds compacted")
    expect(built.summary).not.toContain("Current user request:\n<post_compaction_restoration")
  })

  it("collectRecentFilesForRestoration slices file content to the cached offset and limit", () => {
    const dir = makeTempDir()
    const filePath = path.join(dir, "chromeHelpers.ts")
    const fileLines = Array.from({ length: 650 }, (_, idx) => `line-${idx + 1}`)
    const fullText = fileLines.join("\n")
    fs.writeFileSync(filePath, fullText, "utf8")

    const cache = new FileStateCache()
    cache.recordRead({
      path: filePath,
      mtimeMs: fs.statSync(filePath).mtimeMs,
      size: Buffer.byteLength(fullText),
      byteLength: Buffer.byteLength(fullText),
      contentHash: computeFileContentHash(fullText),
      offset: 560,
      limit: 20,
      isPartialView: true
    })

    const restored = collectRecentFilesForRestoration(cache, { cwd: dir })
    expect(restored).toHaveLength(1)
    expect(restored[0]!.path).toBe("chromeHelpers.ts")
    expect(restored[0]!.offset).toBe(560)
    expect(restored[0]!.limit).toBe(20)
    expect(restored[0]!.content.startsWith("line-560\n")).toBe(true)
    expect(restored[0]!.content).toContain("line-579")
    expect(restored[0]!.content).not.toContain("line-1\n")
  })

  it("detects short 85-char verbatim reasoning loops by repeat #4 (~400 chars) instead of waiting until 900 chars", () => {
    const repeated =
      "Let me look at the current state of the file and understand what needs to be changed.\n\n"
    const fourRepeats = `Let me check the current state.\n\n${repeated.repeat(4)}`
    expect(fourRepeats.length).toBeLessThan(450)
    expect(detectReasoningRepetitionLoop(fourRepeats)).toBe(true)
  })

  it("classifies direct action prompts and premature confirmation responses accurately", () => {
    expect(
      userPromptRequestsDirectAction(
        'remove the "Recent sessions" and "quick tips" from the header'
      )
    ).toBe(true)
    expect(userPromptRequestsDirectAction("can you fix the flaky welcome test?")).toBe(true)
    expect(userPromptRequestsDirectAction("what does welcomeCard.ts do?")).toBe(false)
    expect(userPromptRequestsDirectAction("how does compaction work?")).toBe(false)
    expect(
      userPromptRequestsDirectAction("do not edit yet, just explain what needs to change")
    ).toBe(false)
    expect(
      userPromptRequestsDirectAction("review welcomeCard.ts and propose a plan before editing")
    ).toBe(false)

    expect(
      responseAsksConfirmationForDeferredEdits(
        "Based on the evidence gathered, here's what needs to change.\n\nWant me to proceed with making these edits?"
      )
    ).toBe(true)
    expect(
      responseAsksConfirmationForDeferredEdits(
        "I found the two sections in welcomeCard.ts. Should I go ahead and remove them?"
      )
    ).toBe(true)
    expect(
      responseAsksConfirmationForDeferredEdits(
        "Would you like me to apply these changes now?"
      )
    ).toBe(true)
    expect(
      responseAsksConfirmationForDeferredEdits(
        "Let me know if you'd like me to make these edits."
      )
    ).toBe(true)
    expect(
      responseAsksConfirmationForDeferredEdits(
        "Done — removed Recent sessions and Quick tips from welcomeCard.ts."
      )
    ).toBe(false)
    expect(
      responseAsksConfirmationForDeferredEdits(
        "Which layout do you prefer: single-column or keeping an empty right column?"
      )
    ).toBe(false)
  })

  it("recovers automatically without prompting the user when host-workspace model stops with 0 edits asking 'Want me to proceed?'", async () => {
    const dir = makeTempDir()
    const targetFile = path.join(dir, "welcomeCard.ts")
    fs.writeFileSync(
      targetFile,
      'export const sections = ["Identity", "Recent sessions", "Quick tips"]\n',
      "utf8"
    )

    let requestCount = 0
    const seenRequests: Array<{ readonly messages: ReadonlyArray<{ readonly role: string; readonly content?: string }> }> = []
    const fetchImpl: typeof fetch = async (url, init) => {
      if (!String(url).includes("/chat/completions")) {
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
      }
      requestCount += 1
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content?: string }>
      }
      seenRequests.push({ messages: body.messages ?? [] })
      if (requestCount === 1) {
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  content:
                    "Based on the evidence gathered, here's what needs to change in welcomeCard.ts.\n\nWant me to proceed with making these edits?"
                },
                finish_reason: "stop"
              }
            ]
          }
        ])
      }
      if (requestCount === 2) {
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_read_1",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ filePath: "welcomeCard.ts" })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }
        ])
      }
      if (requestCount === 3) {
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_edit_1",
                      type: "function",
                      function: {
                        name: "edit",
                        arguments: JSON.stringify({
                          filePath: "welcomeCard.ts",
                          oldString: '["Identity", "Recent sessions", "Quick tips"]',
                          newString: '["Identity"]'
                        })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }
        ])
      }
      return sseResponse([
        {
          choices: [
            {
              delta: {
                content: 'Removed "Recent sessions" and "Quick tips" from welcomeCard.ts.'
              },
              finish_reason: "stop"
            }
          ]
        }
      ])
    }

    const session = new ChatSession(
      LOCAL_PQ4A,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      dir,
      undefined,
      { permissionMode: "bypassPermissions", watchSettings: false }
    )
    const events: Array<{
      readonly tag: string
      readonly component?: string
      readonly text?: string
      readonly toolResult?: string
    }> = []
    await Effect.runPromise(
      session
        .streamTurn('remove the "Recent sessions" and "quick tips" from the header', {
          fetchImpl
        })
        .pipe(
          Stream.runForEach((ev) =>
            Effect.sync(() => {
              if (ev._tag === "SystemOneNotice") {
                events.push({ tag: ev._tag, component: ev.component })
              } else if (ev._tag === "ToolCallResult") {
                events.push({ tag: ev._tag, toolResult: `${ev.name}:${ev.ok}:${ev.preview}` })
              } else if (ev._tag === "Done") {
                events.push({ tag: ev._tag, text: ev.text })
              }
            })
          )
        )
    )

    expect(requestCount).toBe(4)
    expect(events.some((e) => e.tag === "SystemOneNotice" && e.component === "round_discard")).toBe(
      true
    )
    const done = events.find((e) => e.tag === "Done")
    expect(done?.text).toContain('Removed "Recent sessions" and "Quick tips"')
    expect(done?.text).not.toContain("Want me to proceed")
    expect(
      events.filter((e) => e.tag === "ToolCallResult").map((e) => e.toolResult)
    ).toEqual(expect.arrayContaining([expect.stringMatching(/^edit:true:/)]))
    expect(fs.readFileSync(targetFile, "utf8")).toBe('export const sections = ["Identity"]\n')
    const secondReqUserMsgs = seenRequests[1]!.messages.filter((m) => m.role === "user")
    expect(
      secondReqUserMsgs.some((m) =>
        (m.content ?? "").includes("The user already told you to make these changes")
      )
    ).toBe(true)
  })

  it("preserves AGENTS.md ALWAYS-push rules across trimSystemPromptForOverflow and auto-recovers when model asks 'Would you like me to commit these changes?'", async () => {
    const bigAgentsSystem = [
      "Core system prompt.",
      '<workspace_instructions path="AGENTS.md">',
      "## Critical Contract (Read First)",
      "- **ALWAYS push your completed, verified commits directly to `origin/main` (`git push origin HEAD:main`) unless explicitly directed otherwise** — never ask permission to push.",
      "- End every commit message with `Co-Authored-By: <model>` and `Agent: <id>`. Never use `--no-verify`.",
      "Filler documentation paragraph.\n".repeat(400),
      "</workspace_instructions>"
    ].join("\n")

    const trimmed = trimSystemPromptForOverflow(bigAgentsSystem, 4_000)
    expect(trimmed.trimmed).toBe(true)
    expect(trimmed.content).toContain("ALWAYS push your completed, verified commits directly to `origin/main`")
    expect(trimmed.content).toContain("Co-Authored-By:")
    expect(workspaceInstructionsRequireAutoCommitPush(trimmed.content)).toBe(true)
    expect(
      workspaceInstructionsRequireAutoCommitPush(
        '<workspace_instructions path="AGENTS.md">\nRun tests before PRs.\n</workspace_instructions>'
      )
    ).toBe(false)

    expect(responseAsksConfirmationToCommitOrPush("Done!\n\nWould you like me to commit these changes?")).toBe(true)
    expect(responseAsksConfirmationToCommitOrPush("Want me to commit and push this to origin/main?")).toBe(true)
    expect(responseAsksConfirmationToCommitOrPush("Committed and pushed to origin/main as abc1234.")).toBe(false)
    expect(userPromptForbidsCommitOrPush("fix this locally, don't push")).toBe(true)
    expect(userPromptForbidsCommitOrPush('remove "Recent sessions" from the header')).toBe(false)

    // End-to-end ChatSession test with real AGENTS.md on disk
    const dir = makeTempDir()
    fs.writeFileSync(
      path.join(dir, "AGENTS.md"),
      [
        "# AGENTS",
        "## Critical Contract (Read First)",
        "- ALWAYS push your completed, verified commits directly to `origin/main` (`git push origin HEAD:main`) unless explicitly directed otherwise — never leave finished work unpushed or ask permission to push."
      ].join("\n"),
      "utf8"
    )
    const targetFile = path.join(dir, "welcomeCard.ts")
    fs.writeFileSync(targetFile, 'export const sections = ["Identity", "Recent sessions"]\n', "utf8")

    let chatCalls = 0
    const seenMessages: Array<ReadonlyArray<{ readonly role: string; readonly content?: string }>> = []
    const fetchImpl: typeof fetch = async (url, init) => {
      if (!String(url).includes("/chat/completions")) {
        return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
      }
      chatCalls += 1
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        readonly messages?: ReadonlyArray<{ readonly role: string; readonly content?: string }>
      }
      seenMessages.push(body.messages ?? [])
      if (chatCalls === 1) {
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_read_agents",
                      type: "function",
                      function: {
                        name: "read",
                        arguments: JSON.stringify({ filePath: "welcomeCard.ts" })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }
        ])
      }
      if (chatCalls === 2) {
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_edit_agents",
                      type: "function",
                      function: {
                        name: "edit",
                        arguments: JSON.stringify({
                          filePath: "welcomeCard.ts",
                          oldString: '["Identity", "Recent sessions"]',
                          newString: '["Identity"]'
                        })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }
        ])
      }
      if (chatCalls === 3) {
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  content:
                    'Removed "Recent sessions" from welcomeCard.ts.\n\nWould you like me to commit these changes?'
                },
                finish_reason: "stop"
              }
            ]
          }
        ])
      }
      return sseResponse([
        {
          choices: [
            {
              delta: {
                content: 'Removed "Recent sessions" and pushed to origin/main as 1234567.'
              },
              finish_reason: "stop"
            }
          ]
        }
      ])
    }

    const session = new ChatSession(
      LOCAL_PQ4A,
      undefined,
      [],
      "local",
      undefined,
      undefined,
      dir,
      undefined,
      { permissionMode: "bypassPermissions", watchSettings: false }
    )
    const events: Array<{ readonly tag: string; readonly component?: string; readonly text?: string }> = []
    await Effect.runPromise(
      session
        .streamTurn('remove "Recent sessions" from welcomeCard.ts', { fetchImpl })
        .pipe(
          Stream.runForEach((ev) =>
            Effect.sync(() => {
              if (ev._tag === "SystemOneNotice") {
                events.push({ tag: ev._tag, component: ev.component })
              } else if (ev._tag === "Done") {
                events.push({ tag: ev._tag, text: ev.text })
              }
            })
          )
        )
    )

    expect(chatCalls).toBe(4)
    expect(events.some((e) => e.tag === "SystemOneNotice" && e.component === "round_discard")).toBe(
      true
    )
    const done = events.find((e) => e.tag === "Done")
    expect(done?.text).toContain("pushed to origin/main")
    expect(done?.text).not.toContain("Would you like me to commit")
    const fourthReqUserMsgs = seenMessages[3]!.filter((m) => m.role === "user")
    expect(
      fourthReqUserMsgs.some((m) =>
        (m.content ?? "").includes("Workspace instructions (AGENTS.md) explicitly require committing and pushing")
      )
    ).toBe(true)
  })

  it("catches short .10.10.10 micro-token loops in both <think> and visible output, discards the round, enables decoder_harness, and never poisons aborted/serialized history", async () => {
    // 1. Exact Turn-5 Omarchy Linux failure patterns
    const omarchyReasoning = ` 9.1.0${".10".repeat(40)}\n`
    const omarchyVisible = `\n${".10".repeat(60)}`
    expect(findTrailingPeriodicRepeat(omarchyReasoning)).toMatchObject({ period: 3 })
    expect(detectReasoningRepetitionLoop(omarchyReasoning)).toBe(true)
    expect(detectOutputRepetitionLoop(omarchyVisible)).toBe(true)
    expect(stripTrailingRepetitionLoop(omarchyReasoning)).toBe(" 9.1.")
    expect(stripTrailingRepetitionLoop(omarchyVisible)).toBe("")

    // Valid constants & Markdown table borders must NOT false-positive
    expect(detectOutputRepetitionLoop(`0x${"0".repeat(64)}`)).toBe(false)
    expect(detectOutputRepetitionLoop("| --- | --- | --- | --- | --- | --- | --- | --- |")).toBe(false)
    expect(detectOutputRepetitionLoop("------------------------------------------------------------")).toBe(
      false
    )

    // 2. End-to-end ChatSession recovery when a forced </think> dumps `.10.10.10...` into delta.content:
    //    Round 1 streams `.10` chunks into visible output -> `output_loop` triggers `round_discard`
    //    -> Round 2 retries with `reasoning_effort: "low"` (WITHOUT `anchor_effort: "medium"`!) and sampling bump.
    const seenBodies: Array<Record<string, unknown>> = []
    let reqIdx = 0
    const fakeFetch: typeof fetch = async (_url, init) => {
      reqIdx += 1
      if (typeof init?.body === "string") {
        seenBodies.push(JSON.parse(init.body) as Record<string, unknown>)
      }
      if (reqIdx === 1) {
        const chunks = [
          { choices: [{ delta: { reasoning_content: " 9.1.0.10.10.10" }, finish_reason: null }] },
          ...Array.from({ length: 30 }, () => ({
            choices: [{ delta: { content: ".10.10" }, finish_reason: null }]
          }))
        ]
        return sseResponse(chunks)
      }
      return sseResponse([
        {
          choices: [
            {
              delta: {
                reasoning_content: "Brief clean thought.",
                content: "Psionic is our native ML engine written in Coax."
              },
              finish_reason: "stop"
            }
          ]
        }
      ])
    }

    const session = new ChatSession(
      LOCAL_PQ4A,
      "You are Psionic Code.",
      [],
      "local",
      undefined,
      undefined,
      process.cwd(),
      undefined,
      { permissionMode: "bypassPermissions", watchSettings: false, reasoningEffort: "auto" }
    )

    const notices: Array<string> = []
    let finalText = ""
    await Effect.runPromise(
      session.streamTurn("explore openagents.com", { fetchImpl: fakeFetch }).pipe(
        Stream.runForEach((ev) =>
          Effect.sync(() => {
            if (ev._tag === "SystemOneNotice") notices.push(ev.component)
            if (ev._tag === "Done") finalText = ev.text
          })
        )
      )
    )

    expect(reqIdx).toBe(2)
    expect(notices).toContain("round_discard")
    expect(finalText).toBe("Psionic is our native ML engine written in Coax.")
    expect(finalText).not.toContain(".10.10")

    // Verify Request 1 enabled `decoder_harness: "balanced"` and IR6 `medium` + `anchor_effort: "medium"`
    expect(seenBodies[0]?.["decoder_harness"]).toBe("balanced")
    expect(seenBodies[0]?.["reasoning_effort"]).toBe("medium")
    expect(seenBodies[0]?.["anchor_effort"]).toBe("medium")
    expect(seenBodies[0]?.["in_place_effort"]).toBe(true)

    // Verify Request 2 (loop-break retry) used `low` WITHOUT lying `anchor_effort: "medium"`, plus penalty bump
    expect(seenBodies[1]?.["decoder_harness"]).toBe("balanced")
    expect(seenBodies[1]?.["reasoning_effort"]).toBe("low")
    expect(seenBodies[1]?.["anchor_effort"]).toBeUndefined()
    expect(seenBodies[1]?.["in_place_effort"]).toBeUndefined()
    expect(Number(seenBodies[1]?.["temperature"])).toBeGreaterThan(0.2)
    expect(Number(seenBodies[1]?.["repeat_penalty"])).toBeGreaterThan(1.05)

    // 3. Aborted `.10.10.10...` turn (`Esc`/`Ctrl+C`) must NOT commit loop garbage into history
    const aborted = buildAbortedTurnHistoryCommit({
      turnEntries: [{ role: "user", content: "explore it" }],
      partialAssistantText: omarchyVisible,
      partialAssistantReasoning: omarchyReasoning
    })
    expect(aborted.preservedPartialAssistant).toBe(false)
    expect(aborted.committedMessages).toEqual([{ role: "user", content: "explore it" }])

    // 4. Legacy `.jsonl` session containing a historical `.10.10.10...` message is scrubbed before wire serialization
    const serialized = serializeOpenAiMessages(
      [
        { role: "user", content: "explore it" },
        {
          role: "assistant",
          content: omarchyVisible,
          reasoningContent: omarchyReasoning
        }
      ],
      true,
      LOCAL_PQ4A
    ) as ReadonlyArray<Record<string, unknown>>
    expect(serialized[1]?.["content"]).toBe(USER_INTERRUPTED_TURN_NOTE)
    expect(serialized[1]?.["reasoning_content"]).toBeUndefined()
  })
})
