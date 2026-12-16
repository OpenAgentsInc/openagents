import { execFileSync } from "node:child_process"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import {
  ASK_USER_QUESTION_TOOL_NAME,
  createAskUserQuestionTool,
  formatAskUserQuestionSummary,
  validateAskUserQuestionInput,
  type AskUserQuestionRequest,
  type AskUserQuestionResponse
} from "../src/tools/askUserQuestionTool.ts"
import { createModalStackController } from "../src/tui/modalPrimitives.ts"
import {
  SUBMIT_TAB_ID,
  createQuestionModalDescriptor,
  questionHasMarkdownPreview
} from "../src/tui/questionModal.ts"

const SAMPLE_QUESTIONS: AskUserQuestionRequest = {
  questions: [
    {
      header: "Database",
      question: "Which database driver should we use?",
      multiSelect: false,
      options: [
        {
          label: "SQLite",
          description: "Zero-config local embedded database",
          markdown: "```ts\nimport { Database } from 'bun:sqlite'\n```"
        },
        {
          label: "Postgres",
          description: "Full relational server",
          markdown: "```ts\nimport pg from 'pg'\n```"
        }
      ]
    },
    {
      header: "Features",
      question: "Which features should be enabled?",
      multiSelect: true,
      options: [
        { label: "Caching", description: "In-memory LRU cache" },
        { label: "Metrics", description: "Local latency histogram" },
        { label: "Migrations", description: "Auto-run schema migrations" }
      ]
    },
    {
      header: "Notes",
      question: "Any deployment constraints?",
      multiSelect: false,
      options: [
        { label: "Local only", description: "Runs on developer laptop" },
        { label: "Container", description: "Packaged in OCI image" }
      ]
    }
  ]
}

describe("Wave 1H — AskUserQuestion Tool & Tabbed QuestionModal", () => {
  it("validates 1-4 questions, unique labels, >= 2 options and executes ask_user_question tool", async () => {
    expect(validateAskUserQuestionInput({ questions: [] }).ok).toBe(false)
    expect(
      validateAskUserQuestionInput({
        questions: Array.from({ length: 5 }, (_, i) => ({
          header: `Q${i}`,
          question: `Question ${i}?`,
          options: [{ label: "A" }, { label: "B" }]
        }))
      }).ok
    ).toBe(false)
    expect(
      validateAskUserQuestionInput({
        questions: [{ header: "Dup", question: "Pick?", options: [{ label: "Same" }, { label: "same" }] }]
      }).ok
    ).toBe(false)
    expect(
      validateAskUserQuestionInput({
        questions: [{ header: "One", question: "Pick?", options: [{ label: "Only" }] }]
      }).ok
    ).toBe(false)
    expect(validateAskUserQuestionInput(SAMPLE_QUESTIONS).ok).toBe(true)

    const tool = createAskUserQuestionTool({
      onAskUserQuestion: async (req) => ({
        status: "submitted",
        answers: {
          [req.questions[0]!.question]: "SQLite"
        },
        details: [
          {
            question: req.questions[0]!.question,
            header: req.questions[0]!.header,
            selectedLabels: ["SQLite"],
            value: "SQLite"
          }
        ]
      })
    })
    expect(tool.name).toBe(ASK_USER_QUESTION_TOOL_NAME)

    const out = await Effect.runPromise(
      tool.executeRaw(JSON.stringify({ questions: [SAMPLE_QUESTIONS.questions[0]] }), {
        cwd: process.cwd(),
        sessionId: "sess_q",
        agentId: "main"
      })
    )
    expect(out.ok).toBe(true)
    expect(out.preview).toBe("answered 1 question")
    expect(out.content).toContain("SQLite")
    expect(
      formatAskUserQuestionSummary({
        status: "submitted",
        answers: { "Q?": "A" },
        details: [{ header: "H", question: "Q?", selectedLabels: ["A"], value: "A" }]
      })
    ).toBe("H: Q? → A")
  })

  it("handles radio, multi-select Space, 50/50 Markdown PreviewBox, inline Other + Ctrl+G, and Submit tab", async () => {
    const stack = createModalStackController()
    let resolved: AskUserQuestionResponse | undefined

    const { controller, descriptor } = createQuestionModalDescriptor({
      request: SAMPLE_QUESTIONS,
      onOpenInEditor: async (current) => `${current ? `${current} ` : ""}Air-gapped ARM64`,
      onResolve: (resp) => {
        resolved = resp
      }
    })
    stack.push(descriptor)

    // Q1 has Markdown preview (50/50 split)
    expect(questionHasMarkdownPreview(controller.getActiveQuestion()?.question)).toBe(true)
    expect(controller.getHighlightedMarkdownPreview()).toContain("bun:sqlite")

    // Move down to Postgres -> preview updates; press Enter -> selects Postgres & auto-advances to Q2
    stack.dispatchKey({ name: "down", sequence: "", ctrl: false, meta: false, shift: false })
    expect(controller.getHighlightedMarkdownPreview()).toContain("import pg")
    stack.dispatchKey({ name: "return", sequence: "\r", ctrl: false, meta: false, shift: false })
    expect(controller.getState().activeTabId).toBe("q_1")

    // Q2 is multi-select: Space toggles Caching (0), down x2 -> Space toggles Migrations (2), Enter advances to Q3
    expect(questionHasMarkdownPreview(controller.getActiveQuestion()?.question)).toBe(false)
    stack.dispatchKey({ name: "space", sequence: " ", ctrl: false, meta: false, shift: false })
    stack.dispatchKey({ name: "down", sequence: "", ctrl: false, meta: false, shift: false })
    stack.dispatchKey({ name: "down", sequence: "", ctrl: false, meta: false, shift: false })
    stack.dispatchKey({ name: "space", sequence: " ", ctrl: false, meta: false, shift: false })
    expect(controller.getActiveQuestion()?.draft.selectedOptionIndices).toEqual([0, 2])
    stack.dispatchKey({ name: "return", sequence: "\r", ctrl: false, meta: false, shift: false })
    expect(controller.getState().activeTabId).toBe("q_2")

    // Try jumping to Submit before answering Q3 -> redirects back to Q3 with notice
    stack.dispatchKey({ name: "tab", sequence: "\t", ctrl: false, meta: false, shift: false })
    expect(controller.getState().activeTabId).toBe(SUBMIT_TAB_ID)
    stack.dispatchKey({ name: "return", sequence: "\r", ctrl: false, meta: false, shift: false })
    expect(controller.getState().activeTabId).toBe("q_2")
    expect(controller.getState().notice).toContain("Notes")

    // On Q3, move to "Other" (index 2), press Ctrl+G to populate from $EDITOR
    stack.dispatchKey({ name: "down", sequence: "", ctrl: false, meta: false, shift: false })
    stack.dispatchKey({ name: "down", sequence: "", ctrl: false, meta: false, shift: false })
    stack.dispatchKey({ name: "g", sequence: "\x07", ctrl: true, meta: false, shift: false })
    await new Promise((r) => setTimeout(r, 10))
    expect(controller.getActiveQuestion()?.draft.otherSelected).toBe(true)
    expect(controller.getActiveQuestion()?.draft.customText).toBe("Air-gapped ARM64")

    // Navigate to Submit tab and press Enter -> resolves all 3 answers cleanly
    stack.dispatchKey({ name: "tab", sequence: "\t", ctrl: false, meta: false, shift: false })
    expect(controller.getState().activeTabId).toBe(SUBMIT_TAB_ID)
    expect(controller.getState().tabs[3]?.badge).toBe("3/3")
    stack.dispatchKey({ name: "return", sequence: "\r", ctrl: false, meta: false, shift: false })

    expect(stack.isOpen()).toBe(false)
    expect(resolved?.status).toBe("submitted")
    expect(resolved?.answers["Which database driver should we use?"]).toBe("Postgres")
    expect(resolved?.answers["Which features should be enabled?"]).toBe("Caching, Migrations")
    expect(resolved?.answers["Any deployment constraints?"]).toBe("Air-gapped ARM64")
  })

  it("renders TrustDialog, RewindModal, PlanApprovalModal, QuestionModal, and rich ApprovalPanel in OpenTUI createTestRenderer (Bun)", () => {
    const pkgDir = path.resolve(import.meta.dirname, "..")
    const smokeScript = `
      import { BoxRenderable } from "@opentui/core"
      import { createTestRenderer } from "@opentui/core/testing"
      import { DARKLIT_PSIONIC_THEME } from "./src/tui/theme.ts"
      import { ApprovalQueueController, renderApprovalPanel } from "./src/tui/approvalPanel.ts"
      import { createTrustDialogDescriptor, renderTrustDialog } from "./src/tui/trustDialog.ts"
      import { createRewindModalDescriptor, renderRewindModal } from "./src/tui/rewindModal.ts"
      import { createPlanApprovalModalDescriptor, renderPlanApprovalModal } from "./src/tui/planApprovalModal.ts"
      import { createQuestionModalDescriptor, renderQuestionModal } from "./src/tui/questionModal.ts"

      const setup = await createTestRenderer({ width: 110, height: 34 })
      try {
        const { renderer } = setup
        const container = new BoxRenderable(renderer, {
          id: "modal-host",
          width: "100%",
          height: "100%",
          flexDirection: "column",
          backgroundColor: DARKLIT_PSIONIC_THEME.surface.ground
        })
        renderer.root.add(container)

        // 1. TrustDialog
        const trust = createTrustDialogDescriptor({ cwd: process.cwd() })
        renderTrustDialog(renderer, container, DARKLIT_PSIONIC_THEME, trust.controller.getState())
        await setup.renderOnce()
        const trustFrame = setup.captureCharFrame()
        if (!trustFrame.includes("Do you trust the files in this folder?") || !trustFrame.includes("Yes, I trust this folder")) {
          throw new Error("TrustDialog render check failed")
        }

        // 2. RewindModal Step 1 & Step 2
        const rewind = createRewindModalDescriptor({
          items: [
            {
              snapshot: {
                id: "turn-1",
                turn: 1,
                transcriptHeadUuid: null,
                historyLengthBefore: 0,
                turnsBefore: 0,
                promptPreview: "Refactor parser",
                startedAt: new Date().toISOString(),
                committed: true,
                files: {}
              },
              diffStats: {
                targetTurn: 1,
                turnsCount: 1,
                filesChanged: 2,
                addedLines: 14,
                removedLines: 3,
                files: [
                  { filePath: "/tmp/a.ts", displayPath: "src/a.ts", status: "modified", addedLines: 14, removedLines: 3 }
                ],
                summary: "2 files · +14 -3"
              },
              selector: { kind: "turn-id", id: "turn-1", turn: 1 }
            }
          ]
        })
        renderRewindModal(renderer, container, DARKLIT_PSIONIC_THEME, rewind.controller.getState())
        await setup.renderOnce()
        const rewindFrame1 = setup.captureCharFrame()
        if (!rewindFrame1.includes("Refactor parser") || !rewindFrame1.includes("+14")) {
          throw new Error("RewindModal Step 1 render check failed")
        }
        rewind.controller.handleKey({ name: "return", sequence: "\\r", ctrl: false, meta: false, shift: false })
        renderRewindModal(renderer, container, DARKLIT_PSIONIC_THEME, rewind.controller.getState())
        await setup.renderOnce()
        const rewindFrame2 = setup.captureCharFrame()
        if (!rewindFrame2.includes("Restore code and conversation") || !rewindFrame2.includes("Summarize from here")) {
          throw new Error("RewindModal Step 2 render check failed")
        }

        // 3. PlanApprovalModal
        const plan = createPlanApprovalModalDescriptor({
          request: {
            sessionId: "s1",
            planPath: "/tmp/plan.md",
            planContent: "# Migration Plan\\n\\n- Build store\\n- Verify tests",
            allowedPrompts: [{ tool: "bash", prompt: "run vitest" }],
            revisionCount: 0,
            contextUsedPercent: 55
          }
        })
        renderPlanApprovalModal(renderer, container, DARKLIT_PSIONIC_THEME, plan.controller.getState())
        await setup.renderOnce()
        const planFrame = setup.captureCharFrame()
        if (!planFrame.includes("Migration Plan") || !planFrame.includes("55% used") || !planFrame.includes("Ctrl+G")) {
          throw new Error("PlanApprovalModal render check failed")
        }

        // 4. QuestionModal with 50/50 PreviewBox
        const question = createQuestionModalDescriptor({
          request: {
            questions: [
              {
                header: "Storage",
                question: "Pick storage engine?",
                options: [
                  { label: "SQLite", description: "Embedded", markdown: "# SQLite Preview\\nFast local file." },
                  { label: "JSON", description: "Plain files", markdown: "# JSON Preview\\nHuman readable." }
                ]
              }
            ]
          }
        })
        renderQuestionModal(renderer, container, DARKLIT_PSIONIC_THEME, question.controller.getState())
        await setup.renderOnce()
        const questionFrame = setup.captureCharFrame()
        if (!questionFrame.includes("Pick storage engine?") || !questionFrame.includes("SQLite Preview") || !questionFrame.includes("Other")) {
          throw new Error("QuestionModal 50/50 PreviewBox render check failed")
        }

        // 5. Rich ApprovalPanel with AST warning + Ctrl+E explainer + Ctrl+D debug
        const approval = new ApprovalQueueController({ now: () => 5000 })
        void approval.enqueueStructured({
          toolName: "bash",
          summary: "git status && rm -rf dist",
          rawArgs: JSON.stringify({ command: "git status && rm -rf dist" }),
          reason: "destructive check"
        })
        approval.handleKey({ name: "e", ctrl: true })
        approval.handleKey({ name: "d", ctrl: true })
        renderApprovalPanel(renderer, container, DARKLIT_PSIONIC_THEME, approval)
        await setup.renderOnce()
        const approvalFrame = setup.captureCharFrame()
        if (!approvalFrame.includes("Risk Explainer") || !approvalFrame.includes("Permission Debug") || !approvalFrame.includes("rm -rf")) {
          throw new Error("Rich ApprovalPanel render check failed")
        }

        process.stdout.write("W1H_OPENTUI_ALL_5_MODALS_VERIFIED")
      } finally {
        await setup.dispose()
      }
    `
    const out = execFileSync("bun", ["-e", smokeScript], {
      cwd: pkgDir,
      encoding: "utf8",
      timeout: 15_000
    })
    expect(out).toContain("W1H_OPENTUI_ALL_5_MODALS_VERIFIED")
  })
})
