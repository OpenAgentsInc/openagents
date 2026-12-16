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

export function permissionModeRank(mode: AgentPermissionMode): number {
  return Match.value(mode).pipe(
    Match.when("auto", () => 0),
    Match.when("ask", () => 1),
    Match.when("plan", () => 2),
    Match.exhaustive
  )
}

/**
 * Enforces a strict security floor: a child session can only be equal to or MORE restrictive
 * than its parent (`plan` > `ask` > `auto`), never silently escalating toward `auto`.
 */
export function enforcePermissionFloor(
  floor: AgentPermissionMode,
  requested?: AgentPermissionMode
): AgentPermissionMode {
  if (requested === undefined) return floor
  return permissionModeRank(requested) >= permissionModeRank(floor) ? requested : floor
}

export function isMutatingToolName(name: string, readOnly: boolean): boolean {
  if (readOnly) return false
  return name === "write" || name === "edit" || name === "bash" || name.startsWith("mcp__")
}
