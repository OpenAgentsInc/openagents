/**
 * Layer 2 — Agent permission modes (`auto`, `plan`, `ask`) & approval policy
 * matching old Coder (`approvals.coax`), Claude Code (`Shift+Tab`), and OpenCode.
 */
import * as Match from "effect/Match"
import * as Schema from "effect/Schema"

export const AgentPermissionMode = Schema.Literals(["auto", "plan", "ask"])
export type AgentPermissionMode = typeof AgentPermissionMode.Type

export type ToolApprovalDecision = "allow" | "allow-session" | "deny"

export interface ToolApprovalRequest {
  readonly toolName: string
  readonly summary: string
  readonly rawArgs: string
}

export type ToolApprovalHandler = (request: ToolApprovalRequest) => Promise<ToolApprovalDecision>

export function nextPermissionMode(current: AgentPermissionMode): AgentPermissionMode {
  return Match.value(current).pipe(
    Match.when("auto", () => "plan" as const),
    Match.when("plan", () => "ask" as const),
    Match.when("ask", () => "auto" as const),
    Match.exhaustive
  )
}

export function formatPermissionModeLabel(mode: AgentPermissionMode): string {
  return Match.value(mode).pipe(
    Match.when("auto", () => "auto"),
    Match.when("plan", () => "plan (read-only)"),
    Match.when("ask", () => "ask before edits"),
    Match.exhaustive
  )
}

export function isMutatingToolName(name: string, readOnly: boolean): boolean {
  if (readOnly) return false
  return name === "write" || name === "edit" || name === "bash" || name.startsWith("mcp__")
}
