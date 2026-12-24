import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type net from "node:net"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it } from "vitest"
import { makeToolCallId } from "../../../packages/agent/src/psionic-engine/contracts.ts"
import {
  collectGitUncommittedDiffsEffect,
  extractLogAndPendingDiffs,
  previewEditApprovalFileDiff
} from "../../../packages/agent/src/server/mobileWorkbenchRoutes.ts"
import { PsionicMobileApp } from "../src/App.ts"
import {
  buildApprovalRuleOption,
  buildPlanMarkdownDownloadMeta,
  buildQuestionAnswersPayload,
  createQuestionCardCollapseState,
  DEFAULT_APPROVAL_ARGS_MAX_HEIGHT_PX,
  engineFileDiffToUnifiedPatch,
  formatCollapsedQuestionBarLabel,
  formatQuestionStepHeader,
  mendStreamingMarkdown,
  middleTruncateTailAnchored,
  parsePlanApprovalMarkdown,
  parseQuestionApprovalSpec,
  toggleQuestionCardCollapsed
} from "../src/workbenchHelpers.ts"

interface MemoryStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
  clear(): void
}

function createMemoryStorage(initial?: Record<string, string>): MemoryStorage {
  const map = new Map<string, string>(Object.entries(initial ?? {}))
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
    clear: () => {
      map.clear()
    }
  }
}

function formatSseFrame(seq: number, type: string, payload: Record<string, unknown>): string {
  return `id: ${seq}\nevent: ${type}\ndata: ${JSON.stringify({ seq, type, ...payload })}\n\n`
}

const origWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")

afterEach(() => {
  if (origWindow) {
    Object.defineProperty(globalThis, "window", origWindow)
  } else {
    delete (globalThis as Record<string, unknown>)["window"]
  }
  if (origLocalStorage) {
    Object.defineProperty(globalThis, "localStorage", origLocalStorage)
  } else {
    delete (globalThis as Record<string, unknown>)["localStorage"]
  }
})

describe("workbenchHelpers syntactic-safe streaming Markdown & diff/approval parsers", () => {
  it("mends unclosed fenced code blocks, inline code, bold, and trailing incomplete markers", () => {
    expect(mendStreamingMarkdown("Here is code:\n```ts\nconst x = 1;", true)).toBe(
      "Here is code:\n```ts\nconst x = 1;\n```"
    )
    expect(mendStreamingMarkdown("Here is code:\n``", true)).toBe("Here is code:")
    expect(mendStreamingMarkdown("Run `pnpm check", true)).toBe("Run `pnpm check`")
    expect(mendStreamingMarkdown("Status is **ready", true)).toBe("Status is **ready**")
    expect(mendStreamingMarkdown("Status is *", true)).toBe("Status is ")
    expect(mendStreamingMarkdown("* bullet item", true)).toBe("* bullet item")
    // Settled turns never mutate raw markdown
    expect(mendStreamingMarkdown("Unclosed `tick", false)).toBe("Unclosed `tick")
  })

  it("handles CommonMark line-start tilde/backtick fences without corrupting closed fences or inline triple-backticks", () => {
    // Challenger 05 Reproducer 1: closed ~~~python block containing **kwargs must NOT get trailing ** appended
    const closedTildeKwargs = "~~~python\ndef run(**kwargs):\n~~~"
    expect(mendStreamingMarkdown(closedTildeKwargs, true)).toBe(closedTildeKwargs)

    // Challenger 05 Reproducer 2: nested ~~~markdown wrapping ```ts ... ``` then trailing **streaming prose
    const nestedFenceWithTrailingBold = [
      "~~~markdown",
      "```ts",
      "const x = 1",
      "```",
      "~~~",
      "**streaming"
    ].join("\n")
    expect(mendStreamingMarkdown(nestedFenceWithTrailingBold, true)).toBe(
      `${nestedFenceWithTrailingBold}**`
    )
    // While still inside the outer ~~~markdown fence after inner ``` closes, closes with ~~~ (not ```)
    const openOuterTilde = ["~~~markdown", "```ts", "const x = 1", "```"].join("\n")
    expect(mendStreamingMarkdown(openOuterTilde, true)).toBe(`${openOuterTilde}\n~~~`)

    // Challenger 05 Reproducer 3: inline `const fence = "```"` inside an open fence does NOT close the fence early
    const inlineTripleTickInsideFence = ['```ts', 'const fence = "```"', "const y = 2"].join("\n")
    expect(mendStreamingMarkdown(inlineTripleTickInsideFence, true)).toBe(
      `${inlineTripleTickInsideFence}\n\`\`\``
    )
    // And inline code span `const fence = "```"` in prose is not misread as an unclosed block fence
    const inlineCodeSpanInProse = 'Use `const fence = "```"` and **bold'
    expect(mendStreamingMarkdown(inlineCodeSpanInProse, true)).toBe(
      'Use `const fence = "```"` and **bold**'
    )
  })

  it("builds valid unified diff patches with Myers word/line hunks", () => {
    const patch = engineFileDiffToUnifiedPatch({
      file: "src/App.ts",
      before: "const a = 1\nconst b = 2\n",
      after: "const a = 1\nconst b = 3\nconst c = 4\n",
      additions: 2,
      deletions: 1,
      status: "modified"
    })
    expect(patch).toContain("@@ -1,3 +1,4 @@")
    expect(patch).toContain("-const b = 2")
    expect(patch).toContain("+const b = 3")
    expect(patch).toContain("+const c = 4")
  })

  it("parses structured multi-question and plan approval payloads", () => {
    const questions = parseQuestionApprovalSpec({
      summary: "2 questions",
      rawArgs: JSON.stringify({
        questions: [
          {
            header: "Database",
            question: "Which storage engine should we target?",
            multiSelect: false,
            options: [
              { label: "SQLite WAL", description: "Embedded local" },
              { label: "Postgres", description: "Hosted cluster" }
            ]
          },
          {
            header: "Targets",
            question: "Which mobile surfaces should run E2E?",
            multiSelect: true,
            options: [{ label: "iOS" }, { label: "Android" }]
          }
        ]
      })
    })
    expect(questions).toHaveLength(2)
    expect(questions[0]?.header).toBe("Database")
    expect(questions[1]?.multiSelect).toBe(true)

    const answers = buildQuestionAnswersPayload(
      "appr_q1",
      questions,
      {
        "appr_q1:0": ["SQLite WAL"],
        "appr_q1:1": ["iOS", "__other__"]
      },
      (idx) => (idx === 1 ? "Tablet landscape" : "")
    )
    expect(answers["Which storage engine should we target?"]).toBe("SQLite WAL")
    expect(answers["Database"]).toBe("SQLite WAL")
    expect(answers["Which mobile surfaces should run E2E?"]).toBe("iOS, Tablet landscape")

    const planMd = parsePlanApprovalMarkdown({
      summary: "Plan",
      rawArgs: JSON.stringify({
        plan: "## Rollout Plan\n\n- Wire streaming Markdown\n- Mount DiffView drawer"
      })
    })
    expect(planMd).toContain("## Rollout Plan")
  })

  it("supports tail-anchored command truncation, workspace rule scope, question collapse, and plan.md export (#15069)", () => {
    const longCommand = `echo start ${"x".repeat(1500)} --danger-target=/tmp/out`
    const trunc = middleTruncateTailAnchored(longCommand, 240, 0.65)
    expect(trunc.truncated).toBe(true)
    expect(trunc.maxHeightPx).toBe(DEFAULT_APPROVAL_ARGS_MAX_HEIGHT_PX)
    expect(trunc.text).toContain("chars omitted")
    expect(trunc.text).toContain("--danger-target=/tmp/out")

    const shortTrunc = middleTruncateTailAnchored("ls -la", 240)
    expect(shortTrunc.truncated).toBe(false)
    expect(shortTrunc.omittedChars).toBe(0)

    const onceRule = buildApprovalRuleOption("bash", JSON.stringify({ command: "pnpm test" }), "once")
    expect(onceRule.label).toBe("Allow once")
    const wsRule = buildApprovalRuleOption("bash", JSON.stringify({ command: "pnpm test" }), "workspace")
    expect(wsRule.label).toBe("Allow in workspace")
    expect(wsRule.rulePattern).toBe("bash:pnpm")

    expect(formatQuestionStepHeader(0, 3)).toBe("1 / 3")
    expect(formatCollapsedQuestionBarLabel(1, 3, 1)).toBe("Question 2 / 3 (1 answered)")
    const qState = createQuestionCardCollapseState({
      currentIndex: 1,
      selectionsByKey: { "q1:0": ["SQLite WAL"] },
      otherTextByIndex: { 1: "Custom" }
    })
    const collapsed = toggleQuestionCardCollapsed(qState)
    expect(collapsed.collapsed).toBe(true)
    expect(collapsed.selectionsByKey["q1:0"]).toEqual(["SQLite WAL"])
    expect(collapsed.otherTextByIndex[1]).toBe("Custom")

    const planMeta = buildPlanMarkdownDownloadMeta("# Plan\n\n- Step 1", "release-plan")
    expect(planMeta.filename).toBe("plan.md")
    expect(planMeta.content).toContain("# Plan")
  })
})

describe("mobileWorkbenchRoutes git + turn + pending approval diff collector", () => {
  it("collects uncommitted git changes, per-turn ToolCallResult fileDiffs, and pending edit previews", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pm-wb-diff-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: tmpDir })
      execFileSync("git", ["config", "user.email", "test@openagents.com"], { cwd: tmpDir })
      execFileSync("git", ["config", "user.name", "OpenAgents Test"], { cwd: tmpDir })

      const trackedPath = path.join(tmpDir, "src", "hello.ts")
      fs.mkdirSync(path.dirname(trackedPath), { recursive: true })
      fs.writeFileSync(trackedPath, "export const greeting = 'hello'\n", "utf8")
      execFileSync("git", ["add", "."], { cwd: tmpDir })
      execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: tmpDir })

      // Modify tracked file and create an untracked file
      fs.writeFileSync(
        trackedPath,
        "export const greeting = 'hello darklit'\nexport const version = 2\n",
        "utf8"
      )
      fs.writeFileSync(path.join(tmpDir, "src", "added.ts"), "export const added = true\n", "utf8")

      const gitDiffs = await Effect.runPromise(collectGitUncommittedDiffsEffect(tmpDir))
      expect(gitDiffs.diffs.length).toBe(2)
      const helloDiff = gitDiffs.diffs.find((d) => d.file === "src/hello.ts")
      const addedDiff = gitDiffs.diffs.find((d) => d.file === "src/added.ts")
      expect(helloDiff?.status).toBe("modified")
      expect(helloDiff?.additions).toBe(2)
      expect(helloDiff?.deletions).toBe(1)
      expect(addedDiff?.status).toBe("added")

      // Preview pending edit approval before applying
      const pendingPreview = previewEditApprovalFileDiff(tmpDir, {
        toolName: "edit",
        rawArgs: JSON.stringify({
          filePath: "src/hello.ts",
          oldString: "export const version = 2",
          newString: "export const version = 3"
        }),
        kind: "permission"
      })
      expect(pendingPreview?.file).toBe("src/hello.ts")
      expect(pendingPreview?.after).toContain("export const version = 3")

      // Extract turn-scoped diffs from sequenced SessionLogEntry events
      const turnDiffs = extractLogAndPendingDiffs({
        cwd: tmpDir,
        entries: [
          {
            seq: 1,
            sessionID: "ses_1",
            timestamp: "2026-12-23T00:00:00Z",
            type: "turn_start",
            turnNumber: 1,
            prompt: "Edit a"
          },
          {
            seq: 2,
            sessionID: "ses_1",
            timestamp: "2026-12-23T00:00:01Z",
            type: "turn_event",
            turnNumber: 1,
            event: {
              _tag: "ToolCallResult",
              id: makeToolCallId("tc_1"),
              name: "edit",
              ok: true,
              preview: "edited",
              fileDiff: {
                file: "src/turn1.ts",
                before: "const t = 1\n",
                after: "const t = 2\n",
                additions: 1,
                deletions: 1,
                status: "modified"
              }
            }
          },
          {
            seq: 3,
            sessionID: "ses_1",
            timestamp: "2026-12-23T00:00:02Z",
            type: "turn_event",
            turnNumber: 2,
            event: {
              _tag: "ToolCallResult",
              id: makeToolCallId("tc_2"),
              name: "write",
              ok: true,
              preview: "wrote",
              fileDiff: {
                file: "src/turn2.ts",
                before: "",
                after: "export const t2 = true\n",
                additions: 1,
                deletions: 0,
                status: "added"
              }
            }
          }
        ],
        pendingApprovals: [],
        scope: "turn",
        requestedTurn: 1,
        fallbackLatestTurn: 2
      })
      expect(turnDiffs).toHaveLength(1)
      expect(turnDiffs[0]?.file).toBe("src/turn1.ts")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("PsionicMobileApp #15037 streaming Markdown, DiffView Drawer, allow-session, question & plan cards", () => {
  it("renders streaming Markdown code blocks with Copy button, opens unified/split DiffView Drawer, and settles allow-session, question, plan & 409 race cards", async () => {
    const settledBodies: Array<{ approvalId: string; body: Record<string, unknown> }> = []
    const diffQueries: Array<string> = []
    let returnConflict409 = false

    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url ?? "/", "http://127.0.0.1")
      const pathname = urlObj.pathname
      res.setHeader("content-type", "application/json")

      if (pathname === "/api/health") {
        res.writeHead(200)
        res.end(JSON.stringify({ ok: true, id: "srv_wb_1" }))
        return
      }
      if (pathname === "/api/session" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            sessions: [
              {
                id: "ses_wb_1",
                title: "Workbench review",
                status: "waiting_approval",
                model: "google/gemini-4-carbon",
                cwd: "/workspace/app",
                updatedAt: "2026-12-23T03:00:00Z",
                turns: 1,
                latestSeq: 5,
                pendingApprovals: [
                  {
                    approvalID: "appr_perm_1",
                    sessionID: "ses_wb_1",
                    toolName: "edit",
                    summary: "src/config.ts",
                    rawArgs: JSON.stringify({
                      filePath: "src/config.ts",
                      oldString: "export const retries = 1",
                      newString: "export const retries = 3\nexport const jitter = true"
                    }),
                    kind: "permission"
                  },
                  {
                    approvalID: "appr_q_1",
                    sessionID: "ses_wb_1",
                    toolName: "ask_user_question",
                    summary: "1 question (Auth)",
                    rawArgs: JSON.stringify({
                      questions: [
                        {
                          header: "Auth",
                          question: "Select token storage:",
                          multiSelect: true,
                          options: [{ label: "Keychain" }, { label: "Keystore" }]
                        }
                      ]
                    }),
                    kind: "question"
                  },
                  {
                    approvalID: "appr_plan_1",
                    sessionID: "ses_wb_1",
                    toolName: "exit_plan_mode",
                    summary: "Execution plan",
                    rawArgs: JSON.stringify({
                      plan: "### Migration Steps\n\n1. Add `daemon_sessions`\n2. Verify WAL fallback"
                    }),
                    kind: "plan"
                  },
                  {
                    approvalID: "appr_race_409",
                    sessionID: "ses_wb_1",
                    toolName: "bash",
                    summary: "pnpm test",
                    rawArgs: JSON.stringify({ command: "pnpm test" }),
                    kind: "permission"
                  }
                ]
              }
            ]
          })
        )
        return
      }
      if (pathname.startsWith("/api/catalog/session")) {
        res.writeHead(200)
        res.end(JSON.stringify({ sessions: [] }))
        return
      }
      if (pathname === "/api/session/ses_wb_1" && req.method === "GET") {
        res.writeHead(200)
        res.end(
          JSON.stringify({
            id: "ses_wb_1",
            title: "Workbench review",
            status: "waiting_approval",
            pendingApprovals: [
              {
                approvalID: "appr_perm_1",
                sessionID: "ses_wb_1",
                toolName: "edit",
                summary: "src/config.ts",
                rawArgs: JSON.stringify({
                  filePath: "src/config.ts",
                  oldString: "export const retries = 1",
                  newString: "export const retries = 3\nexport const jitter = true"
                }),
                kind: "permission"
              },
              {
                approvalID: "appr_q_1",
                sessionID: "ses_wb_1",
                toolName: "ask_user_question",
                summary: "1 question (Auth)",
                rawArgs: JSON.stringify({
                  questions: [
                    {
                      header: "Auth",
                      question: "Select token storage:",
                      multiSelect: true,
                      options: [{ label: "Keychain" }, { label: "Keystore" }]
                    }
                  ]
                }),
                kind: "question"
              },
              {
                approvalID: "appr_plan_1",
                sessionID: "ses_wb_1",
                toolName: "exit_plan_mode",
                summary: "Execution plan",
                rawArgs: JSON.stringify({
                  plan: "### Migration Steps\n\n1. Add `daemon_sessions`\n2. Verify WAL fallback"
                }),
                kind: "plan"
              },
              {
                approvalID: "appr_race_409",
                sessionID: "ses_wb_1",
                toolName: "bash",
                summary: "pnpm test",
                rawArgs: JSON.stringify({ command: "pnpm test" }),
                kind: "permission"
              }
            ]
          })
        )
        return
      }
      if (pathname === "/api/session/ses_wb_1/log" && req.method === "GET") {
        const follow = urlObj.searchParams.get("follow") === "true"
        res.writeHead(200, { "content-type": "text/event-stream" })
        if (!follow) {
          const logBody = [
            formatSseFrame(1, "turn_start", {
              turnNumber: 1,
              prompt: "Audit config and stream code"
            }),
            formatSseFrame(2, "turn_event", {
              turnNumber: 1,
              event: {
                _tag: "ToolCallResult",
                id: "call_edit_1",
                name: "edit",
                ok: true,
                preview: "Updated retry count",
                content: "Applied edit to src/retry.ts",
                fileDiff: {
                  file: "src/retry.ts",
                  before: "export const maxAttempts = 2\n",
                  after: "export const maxAttempts = 5\n",
                  additions: 1,
                  deletions: 1,
                  status: "modified"
                }
              }
            }),
            formatSseFrame(3, "turn_event", {
              turnNumber: 1,
              event: {
                _tag: "Delta",
                turnId: "ses_wb_1:turn_1",
                // Deliberately unclosed fenced code block during in-flight streaming!
                text: "## Live Audit\n\nStreaming **active** snippet:\n\n```ts\nexport const retries = 3;"
              }
            })
          ].join("")
          res.end(logBody)
        } else {
          res.end(": heartbeat\n\n")
        }
        return
      }
      if (pathname === "/api/session/ses_wb_1/diff" && req.method === "GET") {
        const scope = urlObj.searchParams.get("scope") ?? "all"
        diffQueries.push(scope)
        res.writeHead(200)
        res.end(
          JSON.stringify({
            sessionID: "ses_wb_1",
            branch: "main",
            diffs: [
              {
                file: "src/retry.ts",
                before: "export const maxAttempts = 2\n",
                after: "export const maxAttempts = 5\n",
                additions: 1,
                deletions: 1,
                status: "modified"
              },
              ...(scope !== "turn"
                ? [
                    {
                      file: "src/config.ts",
                      before: "export const retries = 1\n",
                      after: "export const retries = 3\nexport const jitter = true\n",
                      additions: 2,
                      deletions: 1,
                      status: "modified"
                    }
                  ]
                : [])
            ]
          })
        )
        return
      }
      const apprMatch = /^\/api\/session\/ses_wb_1\/approval\/([^/]+)$/.exec(pathname)
      if (apprMatch && req.method === "POST") {
        const approvalId = decodeURIComponent(apprMatch[1]!)
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
            string,
            unknown
          >
          settledBodies.push({ approvalId, body: parsed })
          if (approvalId === "appr_race_409" || returnConflict409) {
            res.writeHead(409)
            res.end(
              JSON.stringify({
                _tag: "ApprovalAlreadySettledError",
                approvalID: approvalId,
                message: "Already settled"
              })
            )
            return
          }
          res.writeHead(200)
          res.end(
            JSON.stringify({
              ok: true,
              sessionID: "ses_wb_1",
              approvalID: approvalId,
              decision: parsed["decision"] ?? "allow",
              settledAt: "2026-12-23T03:01:00Z"
            })
          )
        })
        return
      }

      res.writeHead(404)
      res.end(JSON.stringify({ message: "Not found" }))
    })

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", () => resolve())
    })
    const port = (server.address() as net.AddressInfo).port
    const origin = `http://127.0.0.1:${port}`

    try {
      const prePairedHost = [
        {
          hostId: "srv_wb_1",
          displayName: "Studio Mac",
          authority: `127.0.0.1:${port}`,
          platform: "darwin",
          reachability: "connected",
          activeRouteKind: "lan",
          activeUrl: origin,
          rttMs: 2,
          candidateUrls: [{ kind: "lan", url: origin }],
          token: "pss1.wb_test_tok"
        }
      ]
      Object.defineProperty(globalThis, "localStorage", {
        value: createMemoryStorage({
          oa_mobile_dev_hosts: JSON.stringify(prePairedHost)
        }),
        configurable: true
      })
      Object.defineProperty(globalThis, "window", {
        value: {
          innerWidth: 390,
          location: { hash: "", origin: "http://127.0.0.1:5184" }
        },
        configurable: true
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 40)))

          // Open live session from Inbox
          yield* play.expect(Locator.testId("open-attn-ses_wb_1")).toExist()
          yield* play.click(Locator.testId("open-attn-ses_wb_1"))

          // 1. Streaming Markdown renders formatted heading, bold text, and fenced code block with "Copy" button!
          yield* play.expect(Locator.testId("turn-assistant")).toHaveText(/Live Audit/)
          yield* play.expect(Locator.testId("turn-assistant")).toHaveText(/export const retries = 3;/)
          yield* play.expect(Locator.testId("oa-codeblock-copy")).toHaveText(/Copy/)

          // Single solid primary button invariant: only the first active approval card has `data-variant="solid"`!
          yield* play.expect(Locator.attr("data-variant", "solid")).toHaveText("Allow")
          yield* play
            .expect(Locator.testId("approve-allow-session-appr_perm_1"))
            .toHaveText("Allow session")
          yield* play
            .expect(Locator.testId("approve-allow-session-appr_perm_1"))
            .toHaveAttribute("data-variant", "ghost")
          yield* play
            .expect(Locator.testId("composer-send-btn"))
            .toHaveAttribute("data-variant", "ghost")

          // 2. Tap tool diff chip (+1 -1) -> opens DiffView inside bottom Drawer in unified portrait layout (< 600px)
          yield* play.expect(Locator.testId("tool-diff-chip-tool_call_edit_1")).toHaveText("+1 -1")
          yield* play.expect(Locator.testId("thread-diff-chip")).toHaveText("+3 -2")
          yield* play.click(Locator.testId("tool-diff-chip-tool_call_edit_1"))
          yield* play.expect(Locator.testId("diff-drawer")).toHaveText(/Changes/)
          yield* play.expect(Locator.testId("diff-view-0")).toHaveAttribute(
            "data-diff-layout",
            "unified"
          )

          // Switch diff scope inside Drawer -> triggers GET /api/session/:id/diff?scope=turn
          yield* play.click("Turn")
          expect(diffQueries).toContain("turn")
          yield* play.click(Locator.testId("oa-drawer-close-btn"))

          // 3. Tap "Allow session" on permission card -> posts decision: "allow-session"
          yield* play.click(Locator.testId("approve-allow-session-appr_perm_1"))
          expect(settledBodies[0]).toEqual({
            approvalId: "appr_perm_1",
            body: { decision: "allow-session", source: "psionic-mobile" }
          })

          // 4. Structured Question card -> select Keychain + Keystore and Submit -> posts { decision: "allow", answers }
          yield* play.expect(Locator.testId("approval-card-appr_q_1")).toHaveAttribute(
            "data-approval-kind",
            "question"
          )
          yield* play.click(Locator.testId("question-opt-appr_q_1-0-0"))
          yield* play.click(Locator.testId("question-opt-appr_q_1-0-1"))
          yield* play.click(Locator.testId("question-submit-appr_q_1"))
          expect(settledBodies[1]?.approvalId).toBe("appr_q_1")
          expect(settledBodies[1]?.body["decision"]).toBe("allow")
          expect(
            (settledBodies[1]?.body["answers"] as Record<string, unknown>)?.[
              "Select token storage:"
            ]
          ).toBe("Keychain, Keystore")

          // 5. Structured Plan card -> renders Markdown plan preview and Revise posts { decision: "deny" }
          yield* play.expect(Locator.testId("plan-preview-appr_plan_1")).toHaveText(
            /Migration Steps/
          )
          yield* play.expect(Locator.testId("plan-approve-appr_plan_1")).toHaveText("Approve plan")
          yield* play.expect(Locator.testId("plan-revise-appr_plan_1")).toHaveText("Revise")
          yield* play.click(Locator.testId("plan-revise-appr_plan_1"))
          expect(settledBodies[2]).toEqual({
            approvalId: "appr_plan_1",
            body: { decision: "deny", source: "psionic-mobile" }
          })

          // 6. 409 ApprovalAlreadySettledError race-loser -> dismisses cleanly without error-banner!
          yield* play.click(Locator.testId("approve-allow-appr_race_409"))
          yield* play.expect(Locator.testId("approval-card-appr_race_409")).toBeAbsent()
          yield* play.expect(Locator.testId("status-banner")).toHaveText("Handled elsewhere")
          yield* play.expect(Locator.testId("error-banner")).toBeAbsent()
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )

      // Verify landscape/tablet (>= 600px) renders split DiffView inside Drawer!
      Object.defineProperty(globalThis, "window", {
        value: {
          innerWidth: 820,
          location: { hash: "", origin: "http://127.0.0.1:5184" }
        },
        configurable: true
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { initialUiMode: "full" })
          yield* Effect.promise(() => new Promise<void>((r) => setTimeout(r, 40)))
          yield* play.click(Locator.testId("open-attn-ses_wb_1"))
          yield* play.click(Locator.testId("thread-diff-chip"))
          yield* play.expect(Locator.testId("diff-view-0")).toHaveAttribute(
            "data-diff-layout",
            "split"
          )
          yield* play.expect(Locator.testId("diff-split-view")).toExist()
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
