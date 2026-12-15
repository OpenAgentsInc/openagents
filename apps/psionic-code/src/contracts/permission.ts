/**
 * Layer 4 — Permission modes, closed decision-reason union, and bypass-immune rule arbitration.
 *
 * Security invariant: explicit deny rules ALWAYS win, even under `bypassPermissions` or
 * an approving hook.
 */
import * as Schema from "effect/Schema"

export const PermissionMode = Schema.Literals([
  "manual",
  "acceptEdits",
  "plan",
  "dontAsk",
  "auto",
  "bypassPermissions"
])
export type PermissionMode = typeof PermissionMode.Type

export const PermissionBehavior = Schema.Literals(["allow", "deny", "ask"])
export type PermissionBehavior = typeof PermissionBehavior.Type

export const PermissionRule = Schema.Struct({
  toolName: Schema.NonEmptyString,
  behavior: PermissionBehavior,
  source: Schema.Literals([
    "policy",
    "cli",
    "localSettings",
    "projectSettings",
    "userSettings",
    "session"
  ]),
  pattern: Schema.optionalKey(Schema.String)
})
export type PermissionRule = typeof PermissionRule.Type

export const PermissionDecisionReason = Schema.TaggedUnion({
  Rule: { rule: PermissionRule },
  Mode: { mode: PermissionMode },
  Hook: { hookName: Schema.String, detail: Schema.optionalKey(Schema.String) },
  Classifier: { verdict: Schema.String },
  SandboxOverride: { detail: Schema.String },
  WorkingDir: { path: Schema.String },
  SafetyCheck: { check: Schema.String },
  SubcommandResults: { summary: Schema.String },
  AsyncAgent: { agentId: Schema.String },
  PermissionPromptTool: { toolName: Schema.String },
  Other: { detail: Schema.String }
})
export type PermissionDecisionReason = typeof PermissionDecisionReason.Type

export const PermissionDecision = Schema.Struct({
  behavior: PermissionBehavior,
  reason: PermissionDecisionReason
})
export type PermissionDecision = typeof PermissionDecision.Type

export interface PermissionRequest {
  readonly toolName: string
  readonly isReadOnly: boolean
  readonly isFileEdit: boolean
  readonly mode: PermissionMode
  readonly rules: ReadonlyArray<PermissionRule>
}

const ruleMatches = (rule: PermissionRule, toolName: string): boolean => {
  if (rule.toolName === "*") return true
  if (rule.toolName.endsWith("*")) {
    return toolName.startsWith(rule.toolName.slice(0, -1))
  }
  return rule.toolName === toolName
}

/**
 * Evaluate permission rules and mode with fail-closed, bypass-immune precedence:
 * 1. Explicit deny rule (cannot be bypassed by mode or hooks).
 * 2. Explicit ask rule (cannot be silently bypassed by `bypassPermissions`).
 * 3. Explicit allow rule.
 * 4. Mode policy (`bypassPermissions`, `plan`, `acceptEdits`, `dontAsk`, `auto`, `manual`).
 */
export function evaluatePermission(request: PermissionRequest): PermissionDecision {
  const matching = request.rules.filter((rule) => ruleMatches(rule, request.toolName))

  const denyRule = matching.find((rule) => rule.behavior === "deny")
  if (denyRule !== undefined) {
    return {
      behavior: "deny",
      reason: PermissionDecisionReason.cases.Rule.make({ rule: denyRule })
    }
  }

  const askRule = matching.find((rule) => rule.behavior === "ask")
  if (askRule !== undefined) {
    return {
      behavior: "ask",
      reason: PermissionDecisionReason.cases.Rule.make({ rule: askRule })
    }
  }

  const allowRule = matching.find((rule) => rule.behavior === "allow")
  if (allowRule !== undefined) {
    return {
      behavior: "allow",
      reason: PermissionDecisionReason.cases.Rule.make({ rule: allowRule })
    }
  }

  switch (request.mode) {
    case "bypassPermissions":
      return {
        behavior: "allow",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    case "plan":
      return {
        behavior: request.isReadOnly ? "allow" : "deny",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    case "acceptEdits":
      return {
        behavior: request.isReadOnly || request.isFileEdit ? "allow" : "ask",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    case "dontAsk":
      return {
        behavior: request.isReadOnly ? "allow" : "deny",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    case "auto":
      return {
        behavior: request.isReadOnly ? "allow" : "ask",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
    case "manual":
      return {
        behavior: request.isReadOnly ? "allow" : "ask",
        reason: PermissionDecisionReason.cases.Mode.make({ mode: request.mode })
      }
  }
}
