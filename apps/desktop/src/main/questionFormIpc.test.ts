// Firm reason: 6 (Unit tests for Desktop main ideReplyQuestion reply/cancel IPC and pendingQuestions state cleanup)
import { describe, expect, it, vi } from "vitest"
import type { DesktopRuntime } from "./desktopRuntime.ts"
import { handleAuthIdeInvoke } from "./ipc/auth.ts"
import type { IdeInvokeContext } from "./ipc/ipcTypes.ts"

describe("Desktop main ideReplyQuestion IPC", () => {
  it("forwards typed string/number/boolean/array answers, clears pending state, and broadcasts question_resolved", async () => {
    const replyQuestion = vi.fn(async () => true)
    const cancelQuestion = vi.fn(async () => true)
    const pushedEvents: Array<Record<string, unknown>> = []

    const pendingApprovalIds = new Set<string>(["frm_1", "frm_2"])
    const pendingQuestions = new Map([
      [
        "frm_1",
        {
          kind: "question_asked" as const,
          id: "frm_1",
          sessionId: "ses_1",
          title: "Deploy",
          fields: [{ key: "target", type: "string" }]
        }
      ],
      [
        "frm_2",
        {
          kind: "question_asked" as const,
          id: "frm_2",
          sessionId: "ses_1",
          title: "Optional",
          fields: [{ key: "note", type: "string" }]
        }
      ]
    ])

    const rt = {
      engine: { replyQuestion, cancelQuestion },
      pendingApprovalIds,
      pendingQuestions
    } as unknown as DesktopRuntime

    const ctx = {
      ensureRuntime: () => rt,
      pushIdeEventToWeb: (ev: Record<string, unknown>) => pushedEvents.push(ev)
    } as unknown as IdeInvokeContext

    const replyRes = await handleAuthIdeInvoke(ctx, "ideReplyQuestion", {
      id: "frm_1",
      sessionId: "ses_1",
      answer: {
        target: "prod",
        replicas: 3,
        dry_run: true,
        regions: ["us", "eu", 123]
      }
    })

    expect(replyRes).toEqual({ ok: true })
    expect(replyQuestion).toHaveBeenCalledWith(
      "frm_1",
      { target: "prod", replicas: 3, dry_run: true, regions: ["us", "eu"] },
      "ses_1"
    )
    expect(pendingApprovalIds.has("frm_1")).toBe(false)
    expect(pendingQuestions.has("frm_1")).toBe(false)
    expect(pushedEvents).toContainEqual({
      kind: "question_resolved",
      id: "frm_1",
      status: "replied"
    })

    const cancelRes = await handleAuthIdeInvoke(ctx, "ideReplyQuestion", {
      id: "frm_2",
      sessionId: "ses_1",
      cancel: true,
      message: "Dismissed"
    })

    expect(cancelRes).toEqual({ ok: true })
    expect(cancelQuestion).toHaveBeenCalledWith("frm_2", "ses_1", "Dismissed")
    expect(pendingApprovalIds.has("frm_2")).toBe(false)
    expect(pendingQuestions.has("frm_2")).toBe(false)
    expect(pushedEvents).toContainEqual({
      kind: "question_resolved",
      id: "frm_2",
      status: "cancelled"
    })
  })
})
