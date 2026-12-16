import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Effect from "effect/Effect"
import { describe, expect, it } from "vitest"
import {
  PlanStore,
  extractPlanTitle,
  isPlanFilePath
} from "../src/chat/planStore.ts"
import {
  ENTER_PLAN_MODE_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  createPlanTools,
  type PlanApprovalDecision
} from "../src/tools/planTools.ts"
import { createModalStackController } from "../src/tui/modalPrimitives.ts"
import {
  createPlanApprovalModalDescriptor
} from "../src/tui/planApprovalModal.ts"

describe("Wave 1H — PlanStore, Plan Tools & PlanApprovalModal", () => {
  it("persists per-session plan markdown + sidecar metadata and matches active plan path", () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1h-planstore-"))
    try {
      const store = new PlanStore({ sessionId: "sess_alpha", homeDir: tmpHome })
      expect(store.isActive()).toBe(false)

      const entered = store.enterPlanMode({
        title: "Auth Migration",
        previousPermissionMode: "ask"
      })
      expect(entered.active).toBe(true)
      expect(entered.status).toBe("drafting")
      expect(fs.existsSync(entered.planPath)).toBe(true)
      expect(isPlanFilePath(entered.planPath, store.getPlanPath())).toBe(true)
      expect(isPlanFilePath(path.join(tmpHome, "other.md"), store.getPlanPath())).toBe(false)

      store.writePlan("# Auth Migration v2\n\n- Step 1: Add token store\n- Step 2: Tests\n", {
        allowedPrompts: [{ tool: "bash", prompt: "run vitest" }]
      })
      expect(store.getState().title).toBe("Auth Migration v2")
      expect(extractPlanTitle("## Subheading\nBody")).toBe("Subheading")

      // External edit on disk -> reloadFromDisk picks it up
      fs.writeFileSync(store.getPlanPath(), "# Auth Migration v3\n\nEdited in $EDITOR\n", "utf8")
      const reloaded = store.reloadFromDisk()
      expect(reloaded.title).toBe("Auth Migration v3")
      expect(reloaded.content).toContain("Edited in $EDITOR")

      // Attachment state compatibility with src/chat/attachments.ts
      const attach = store.toAttachmentPlanModeState()
      expect(attach.active).toBe(true)
      expect(attach.planPath).toBe(store.getPlanPath())
      expect(attach.summary).toContain("Auth Migration v3")

      // Rehydrating a fresh PlanStore for the same session restores full state
      const restored = new PlanStore({ sessionId: "sess_alpha", homeDir: tmpHome })
      expect(restored.isActive()).toBe(true)
      expect(restored.getState().previousPermissionMode).toBe("ask")
      expect(restored.getState().allowedPrompts).toEqual([{ tool: "bash", prompt: "run vitest" }])

      // Revision & approval transitions
      restored.rejectPlan("Add rollback section")
      expect(restored.isActive()).toBe(true)
      expect(restored.getState().revisionCount).toBe(1)
      expect(restored.getState().lastFeedback).toBe("Add rollback section")

      restored.approvePlan()
      expect(restored.isActive()).toBe(false)
      expect(restored.getState().status).toBe("approved")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("executes enter_plan_mode and exit_plan_mode tools through revision feedback and final approval", async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-w1h-plantools-"))
    try {
      const planStore = new PlanStore({ sessionId: "sess_tools", homeDir: tmpHome })
      let enteredCalled = false
      let approvedDecision: PlanApprovalDecision | undefined
      let approvalAttempt = 0

      const [enterTool, exitTool] = createPlanTools({
        planStore,
        getPermissionMode: () => "ask",
        getContextUsedPercent: () => 42,
        onEnterPlanMode: () => {
          enteredCalled = true
        },
        onPlanApprovalRequest: async (req) => {
          approvalAttempt += 1
          if (approvalAttempt === 1) {
            expect(req.contextUsedPercent).toBe(42)
            return {
              approved: false,
              option: "feedback",
              clearContext: false,
              feedback: "Add migration rollback steps"
            }
          }
          return {
            approved: true,
            option: "clear-context-auto-accept",
            clearContext: true,
            nextPermissionMode: "acceptEdits",
            updatedPlanContent: `${req.planContent}\n<!-- reviewed in $EDITOR -->\n`
          }
        },
        onPlanApproved: (decision) => {
          approvedDecision = decision
        }
      })

      expect(enterTool?.name).toBe(ENTER_PLAN_MODE_TOOL_NAME)
      expect(exitTool?.name).toBe(EXIT_PLAN_MODE_TOOL_NAME)

      const enterOut = await Effect.runPromise(
        enterTool!.executeRaw(JSON.stringify({ title: "Refactor Router", reason: "Multi-file change" }), {
          cwd: tmpHome,
          sessionId: "sess_tools",
          agentId: "main"
        })
      )
      expect(enterOut.ok).toBe(true)
      expect(enteredCalled).toBe(true)
      expect(planStore.isActive()).toBe(true)

      // Empty plan exits with error
      planStore.writePlan("   ")
      const emptyOut = await Effect.runPromise(
        exitTool!.executeRaw("{}", { cwd: tmpHome, sessionId: "sess_tools", agentId: "main" })
      )
      expect(emptyOut.ok).toBe(false)
      expect(emptyOut.content).toContain("no plan content found")

      // First exit with inline plan -> revision feedback keeps plan mode active
      const revOut = await Effect.runPromise(
        exitTool!.executeRaw(
          JSON.stringify({
            plan: "# Refactor Router\n\n1. Split routes\n",
            allowedPrompts: [{ tool: "bash", prompt: "run tests" }]
          }),
          { cwd: tmpHome, sessionId: "sess_tools", agentId: "main" }
        )
      )
      expect(revOut.ok).toBe(false)
      expect(revOut.content).toContain("Add migration rollback steps")
      expect(planStore.isActive()).toBe(true)

      // Second exit -> approved with clearContext & updatedPlanContent
      const okOut = await Effect.runPromise(
        exitTool!.executeRaw(
          JSON.stringify({
            plan: "# Refactor Router\n\n1. Split routes\n2. Rollback plan\n"
          }),
          { cwd: tmpHome, sessionId: "sess_tools", agentId: "main" }
        )
      )
      expect(okOut.ok).toBe(true)
      expect(planStore.isActive()).toBe(false)
      expect(planStore.getState().status).toBe("approved")
      expect(planStore.readPlanFromDisk()).toContain("reviewed in $EDITOR")
      expect(approvedDecision?.clearContext).toBe(true)
      expect(approvedDecision?.nextPermissionMode).toBe("acceptEdits")
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it("scrolls Markdown, live-reloads via Ctrl+G $EDITOR, supports Shift+Tab and feedback in PlanApprovalModal", async () => {
    const longPlan = Array.from({ length: 40 }, (_, i) => `- Step ${i + 1}: implement module ${i + 1}`).join(
      "\n"
    )
    let editorInvocations = 0

    const { controller, descriptor } = createPlanApprovalModalDescriptor({
      request: {
        sessionId: "s-modal",
        planPath: "/tmp/demo-plan.md",
        planContent: `# Implementation Plan\n\n${longPlan}`,
        title: "Implementation Plan",
        allowedPrompts: [{ tool: "bash", prompt: "run pnpm check" }],
        revisionCount: 0,
        contextUsedPercent: 68
      },
      viewportLines: 10,
      onOpenInEditor: async (_planPath, current) => {
        editorInvocations += 1
        return `${current}\n- Step 41: added in $EDITOR`
      }
    })

    // First option label shows context %
    expect(controller.getState().choices[0]?.label).toContain("68% used")

    // Scroll down & back up
    controller.handleKey({ name: "pagedown", sequence: "", ctrl: false, meta: false, shift: false })
    expect(controller.getState().scrollOffset).toBeGreaterThan(0)
    controller.handleKey({ name: "end", sequence: "", ctrl: false, meta: false, shift: false })
    expect(controller.getState().scrollOffset).toBe(
      controller.getState().planLines.length - controller.getState().viewportLines
    )
    controller.handleKey({ name: "home", sequence: "", ctrl: false, meta: false, shift: false })
    expect(controller.getState().scrollOffset).toBe(0)

    // Ctrl+G triggers async $EDITOR live reload without closing modal
    controller.handleKey({ name: "g", sequence: "\x07", ctrl: true, meta: false, shift: false })
    await new Promise((r) => setTimeout(r, 10))
    expect(editorInvocations).toBe(1)
    expect(controller.getState().planContent).toContain("Step 41: added in $EDITOR")
    expect(controller.getState().editorReloadCount).toBe(1)

    // Feedback mode (`4`), type feedback, Enter resolves feedback decision
    const stack = createModalStackController()
    let captured: PlanApprovalDecision | undefined
    stack.push({
      ...descriptor,
      onClose: (res) => {
        captured = res
      }
    })
    stack.dispatchKey({ name: "4", sequence: "4", ctrl: false, meta: false, shift: false })
    expect(controller.getState().feedbackMode).toBe(true)
    for (const ch of "split phase 2") {
      stack.dispatchKey({ name: ch, sequence: ch, ctrl: false, meta: false, shift: false })
    }
    stack.dispatchKey({ name: "return", sequence: "\r", ctrl: false, meta: false, shift: false })
    expect(stack.isOpen()).toBe(false)
    expect(captured?.approved).toBe(false)
    expect(captured?.option).toBe("feedback")
    expect(captured?.feedback).toBe("split phase 2")
    expect(captured?.updatedPlanContent).toContain("Step 41: added in $EDITOR")

    // Shift+Tab fast-accept resolves keep-context-auto-accept immediately
    const { descriptor: fastDesc } = createPlanApprovalModalDescriptor({
      request: {
        sessionId: "s-fast",
        planPath: "/tmp/fast.md",
        planContent: "# Quick Plan\n- Go",
        allowedPrompts: [],
        revisionCount: 0
      }
    })
    const fastRes = fastDesc.handleKey({
      name: "tab",
      sequence: "\x1b[Z",
      ctrl: false,
      meta: false,
      shift: true
    })
    expect(fastRes.handled && fastRes.close).toBe(true)
    if (fastRes.handled && fastRes.close) {
      expect(fastRes.result?.approved).toBe(true)
      expect(fastRes.result?.option).toBe("keep-context-auto-accept")
      expect(fastRes.result?.nextPermissionMode).toBe("acceptEdits")
    }
  })
})
