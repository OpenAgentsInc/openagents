/**
 * Firm reason: 1 (shared @openagentsinc/shared TypeScript/Effect control-plane gate for race-free /goal continuation).
 *
 * Race-Free `/goal` Continuation & Clean-Room `verify` Subagent Gate (#14266).
 * Extracted from `goal-verification.ts` to keep shared verification modules
 * focused and well below the 1,500-line monolith ceiling.
 *
 * Zero Node-only imports so it runs identically across browser bundles, SSR,
 * serverless workers, and Vitest.
 */
import { Schema } from "effect"

export const GoalStatus = Schema.Literals([
  "active",
  "auditing",
  "complete",
  "blocked",
  "budget_limited",
  "failed"
])
export type GoalStatus = typeof GoalStatus.Type

export interface GoalContinuationSnapshot {
  readonly goalStatus: GoalStatus | string | null | undefined
  readonly goalOwnerSessionId: string
  readonly activeSessionId: string
  readonly hasBlockingPendingToolCalls: boolean
  readonly hasPendingApprovals?: boolean | undefined
  readonly hasActiveBackgroundJobs?: boolean | undefined
  readonly assistantReply?: string | undefined
  readonly hasCleanVerifyReceipt?: boolean | undefined
  readonly requireVerifySubagentReceipt?: boolean | undefined
}

export type GoalContinuationDecision =
  | {
      readonly action: "reject_not_active"
      readonly reason: "goal_not_active" | "session_mismatch"
    }
  | {
      readonly action: "defer_pending"
      readonly reason: "pending_tool_calls" | "pending_approvals" | "active_background_jobs"
    }
  | {
      readonly action: "require_verify_subagent"
      readonly prompt: string
    }
  | {
      readonly action: "complete_verified"
    }
  | {
      readonly action: "continue_goal"
      readonly prompt: string
    }

/**
 * Evaluates whether an autonomous `/goal` session may safely inject a continuation turn
 * or honor `[GOAL_COMPLETE]` (#14266):
 * 1. Requires `goalStatus === "active"` and strict `sessionID` ownership (`goalOwnerSessionId === activeSessionId`).
 * 2. Never races in-flight blocking tool calls, pending interactive approvals/questions, or active background jobs.
 * 3. Requires a clean `verify` subagent receipt before honoring `[GOAL_COMPLETE]` when `requireVerifySubagentReceipt !== false`.
 */
export const evaluateGoalContinuation = (
  snapshot: GoalContinuationSnapshot
): GoalContinuationDecision => {
  if (snapshot.goalStatus !== "active") {
    return { action: "reject_not_active", reason: "goal_not_active" }
  }
  const ownerId = snapshot.goalOwnerSessionId.trim()
  const activeId = snapshot.activeSessionId.trim()
  if (!ownerId || !activeId || ownerId !== activeId) {
    return { action: "reject_not_active", reason: "session_mismatch" }
  }
  if (snapshot.hasBlockingPendingToolCalls) {
    return { action: "defer_pending", reason: "pending_tool_calls" }
  }
  if (snapshot.hasPendingApprovals) {
    return { action: "defer_pending", reason: "pending_approvals" }
  }
  if (snapshot.hasActiveBackgroundJobs) {
    return { action: "defer_pending", reason: "active_background_jobs" }
  }
  const reply = snapshot.assistantReply ?? ""
  if (reply.includes("[GOAL_COMPLETE]")) {
    if (snapshot.requireVerifySubagentReceipt !== false && !snapshot.hasCleanVerifyReceipt) {
      return {
        action: "require_verify_subagent",
        prompt:
          '[Goal Verification Gate] Do NOT conclude with `[GOAL_COMPLETE]` without an independent clean-room `verify` subagent receipt. Spawn `subagent` with `agent: "verify"` to independently inspect all modified files and run the real build/test verification suite, wait for its `<background-result kind="subagent">` receipt, and emit `[GOAL_COMPLETE]` only after `verify` confirms PASS.'
      }
    }
    return { action: "complete_verified" }
  }
  return {
    action: "continue_goal",
    prompt:
      "Continue executing the active `/goal` objective. Before emitting `[GOAL_COMPLETE]`, run an independent `verify` subagent check confirming all acceptance criteria pass."
  }
}
